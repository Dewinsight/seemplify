/**
 * Leave approval routing (SS-6).
 *
 * One resolver decides who approves a leave request. It is used by the
 * "This request will go to …" preview and by request submission, so the
 * preview can never disagree with the stored routing.
 *
 * Chain: the employee's line manager → the manager of the team above (walking
 * up parent teams) → the head of the employee's department (walking up parent
 * departments) → HR. The requester is never routed to themselves (a team's
 * line manager submitting leave goes to the team above).
 *
 * Data sources (all from Seemplify Identity; Leave does not own any of it):
 * - Identity reconciliation payload (POST /api/internal/v1/memberships/reconcile):
 *   memberships[] (normalised: userId = OIDC subject, accountId = Identity
 *   account id, name, email) and teams[] (id, name, parentTeamId, managerId =
 *   Identity account id of the member holding the team's line_manager role,
 *   member subjects).
 * - OIDC `teams` claims of the signed-in requester (id, name, parentTeamId,
 *   managerId = OIDC subject, managerName). Used to find the requester's own
 *   teams and as a fallback when the directory cannot be loaded.
 */

const MAX_HIERARCHY_DEPTH = 10;

const ROUTE_RULES = Object.freeze({
  LINE_MANAGER: 'line_manager',
  PARENT_TEAM_MANAGER: 'parent_team_manager',
  DEPARTMENT_HEAD: 'department_head',
  HR: 'hr',
});

const NO_LINE_MANAGER_REASONS = Object.freeze({
  NO_TEAM: 'no_team',
  TEAM_HAS_NO_LINE_MANAGER: 'team_has_no_line_manager',
  MANAGES_OWN_TEAM: 'manages_own_team',
});

function idString(value) {
  if (value === undefined || value === null || value === '') return null;
  return String(value);
}

function indexMembers(memberships = []) {
  const byAnyId = new Map();
  for (const member of memberships) {
    if (member.userId) byAnyId.set(String(member.userId), member);
    if (member.accountId) byAnyId.set(String(member.accountId), member);
  }
  return byAnyId;
}

/**
 * Merge Identity directory teams and the requester's claim teams into one
 * id → team map. Directory data wins; claims only fill gaps.
 */
function indexTeams(directoryTeams = [], claimTeams = []) {
  const byId = new Map();
  for (const team of directoryTeams) {
    const id = idString(team.id);
    if (!id) continue;
    byId.set(id, {
      id,
      name: team.name || null,
      parentTeamId: idString(team.parentTeamId),
      managerRef: idString(team.managerId),
      managerName: null,
      memberSubjects: (team.memberSubjects || []).map(String),
      source: 'directory',
    });
  }
  for (const team of claimTeams) {
    const id = idString(team.id);
    if (!id) continue;
    const existing = byId.get(id);
    if (existing) {
      existing.name = existing.name || team.name || null;
      existing.parentTeamId = existing.parentTeamId || idString(team.parentTeamId);
      continue;
    }
    byId.set(id, {
      id,
      name: team.name || null,
      parentTeamId: idString(team.parentTeamId),
      managerRef: idString(team.managerId),
      managerName: team.managerName || null,
      memberSubjects: [],
      source: 'claims',
    });
  }
  return byId;
}

function findRequesterTeams({ requesterId, requesterMember, teamsById, claimTeams, teamId }) {
  const requesterIds = new Set([String(requesterId)]);
  if (requesterMember?.userId) requesterIds.add(String(requesterMember.userId));

  const ordered = [];
  const seen = new Set();
  const add = (id) => {
    const key = idString(id);
    if (!key || seen.has(key) || !teamsById.has(key)) return;
    seen.add(key);
    ordered.push(teamsById.get(key));
  };

  // Claims first (they reflect the employee's own view of their teams), then
  // any further directory teams the employee is an active member of.
  claimTeams.forEach((team) => add(team.id));
  for (const team of teamsById.values()) {
    if (team.memberSubjects.some((subject) => requesterIds.has(subject))) add(team.id);
  }

  // A requested team narrows the start point, but only to a team the employee
  // actually belongs to: it can never be used to pick an arbitrary approver.
  const requestedTeamId = idString(teamId);
  if (requestedTeamId) {
    const requested = ordered.filter((team) => team.id === requestedTeamId);
    if (requested.length > 0) return requested;
  }
  return ordered;
}

function makeManagerResolver({ membersByAnyId, hasDirectory }) {
  return function resolveManager(team) {
    if (!team?.managerRef) return null;
    const member = membersByAnyId.get(team.managerRef);
    if (member) {
      return {
        userId: String(member.userId),
        accountId: member.accountId ? String(member.accountId) : null,
        name: member.name || member.email || null,
        email: member.email || null,
      };
    }
    // With a directory loaded, a manager missing from the active roster is no
    // longer an active member and must not receive approvals.
    if (hasDirectory) return null;
    if (team.source !== 'claims') return null;
    return { userId: team.managerRef, accountId: null, name: team.managerName || null, email: null };
  };
}

/**
 * Resolve the approval route for one requester.
 *
 * @param {object} input
 * @param {string} input.requesterId   OIDC subject of the employee submitting.
 * @param {string} input.organizationId
 * @param {object[]} [input.claimTeams]   OIDC teams claims (any organization).
 * @param {{memberships: object[], teams: object[]}|null} [input.directory]
 * @param {string} [input.teamId]      Optional team the employee chose.
 * @returns {{
 *   rule: 'line_manager'|'parent_team_manager'|'hr',
 *   approver: {userId: string, name: string|null, email: string|null}|null,
 *   team: {id: string, name: string|null}|null,
 *   startTeam: {id: string, name: string|null}|null,
 *   levelsUp: number,
 *   noLineManagerReason: string|null,
 *   cycleDetected: boolean,
 *   directoryAvailable: boolean,
 * }}
 */
function resolveApprovalRoute({ requesterId, organizationId, claimTeams = [], directory = null, teamId = null }) {
  const orgClaimTeams = (claimTeams || []).filter(
    (team) => !organizationId || !team.organizationId || String(team.organizationId) === String(organizationId)
  );
  const hasDirectory = Boolean(directory && Array.isArray(directory.memberships));
  const membersByAnyId = indexMembers(hasDirectory ? directory.memberships : []);
  const teamsById = indexTeams(hasDirectory ? directory.teams || [] : [], orgClaimTeams);
  const requesterMember = membersByAnyId.get(String(requesterId)) || null;
  const requesterKeys = new Set([String(requesterId)]);
  if (requesterMember?.userId) requesterKeys.add(String(requesterMember.userId));
  if (requesterMember?.accountId) requesterKeys.add(String(requesterMember.accountId));

  const resolveManager = makeManagerResolver({ membersByAnyId, hasDirectory });
  const isRequester = (manager) => requesterKeys.has(manager.userId) ||
    Boolean(manager.accountId && requesterKeys.has(manager.accountId));

  const startTeams = findRequesterTeams({
    requesterId,
    requesterMember,
    teamsById,
    claimTeams: orgClaimTeams,
    teamId,
  });
  const startTeam = startTeams[0] ? { id: startTeams[0].id, name: startTeams[0].name } : null;
  const base = {
    startTeam,
    cycleDetected: false,
    directoryAvailable: hasDirectory,
  };

  // 1. Line manager of the employee's own team(s).
  let managesOwnTeam = false;
  for (const team of startTeams) {
    const manager = resolveManager(team);
    if (!manager) continue;
    if (isRequester(manager)) {
      managesOwnTeam = true;
      continue;
    }
    return {
      ...base,
      rule: ROUTE_RULES.LINE_MANAGER,
      approver: { userId: manager.userId, name: manager.name, email: manager.email },
      team: { id: team.id, name: team.name },
      levelsUp: 0,
      noLineManagerReason: null,
    };
  }

  const noLineManagerReason = startTeams.length === 0
    ? NO_LINE_MANAGER_REASONS.NO_TEAM
    : managesOwnTeam
      ? NO_LINE_MANAGER_REASONS.MANAGES_OWN_TEAM
      : NO_LINE_MANAGER_REASONS.TEAM_HAS_NO_LINE_MANAGER;

  // 2. Walk up the team hierarchy, one level at a time, until a manager who is
  //    not the requester is found. Guard against cycles and runaway depth.
  const visited = new Set(startTeams.map((team) => team.id));
  let frontier = startTeams;
  let cycleDetected = false;
  for (let depth = 1; depth <= MAX_HIERARCHY_DEPTH && frontier.length > 0; depth += 1) {
    const next = [];
    for (const team of frontier) {
      const parentId = team.parentTeamId;
      if (!parentId) continue;
      if (visited.has(parentId)) {
        cycleDetected = true;
        continue;
      }
      visited.add(parentId);
      const parent = teamsById.get(parentId);
      if (parent) next.push(parent);
    }
    for (const parent of next) {
      const manager = resolveManager(parent);
      if (!manager || isRequester(manager)) continue;
      return {
        ...base,
        cycleDetected,
        rule: ROUTE_RULES.PARENT_TEAM_MANAGER,
        approver: { userId: manager.userId, name: manager.name, email: manager.email },
        team: { id: parent.id, name: parent.name },
        levelsUp: depth,
        noLineManagerReason,
      };
    }
    frontier = next;
  }

  // 3. Head of the employee's department, walking up parent departments.
  //    Needs Identity's departments (id, parentDepartmentId, headAccountId).
  const departments = hasDirectory && Array.isArray(directory.departments) ? directory.departments : [];
  if (departments.length > 0) {
    const departmentById = new Map(departments.map((department) => [String(department.id), department]));
    const startDepartments = [];
    const addDepartment = (id) => {
      const key = idString(id);
      if (key && departmentById.has(key) && !startDepartments.includes(key)) startDepartments.push(key);
    };
    addDepartment(requesterMember?.departmentId);
    for (const team of startTeams) addDepartment(directoryTeamDepartment(directory, team.id));
    const seenDepartments = new Set();
    for (const startId of startDepartments) {
      let current = departmentById.get(startId);
      for (let depth = 0; current && depth <= MAX_HIERARCHY_DEPTH; depth += 1) {
        if (seenDepartments.has(String(current.id))) { cycleDetected = cycleDetected || depth > 0; break; }
        seenDepartments.add(String(current.id));
        const head = current.headAccountId ? membersByAnyId.get(String(current.headAccountId)) : null;
        if (head && !requesterKeys.has(String(head.userId)) && !(head.accountId && requesterKeys.has(String(head.accountId)))) {
          return {
            ...base,
            cycleDetected,
            rule: ROUTE_RULES.DEPARTMENT_HEAD,
            approver: { userId: String(head.userId), name: head.name || head.email || null, email: head.email || null },
            team: null,
            department: { id: String(current.id), name: current.name || null },
            levelsUp: depth,
            noLineManagerReason,
          };
        }
        current = current.parentDepartmentId ? departmentById.get(String(current.parentDepartmentId)) : null;
      }
    }
  }

  // 4. Nobody in the reporting line: HR (any organization approver).
  return {
    ...base,
    cycleDetected,
    rule: ROUTE_RULES.HR,
    approver: null,
    team: null,
    levelsUp: 0,
    noLineManagerReason,
  };
}

function directoryTeamDepartment(directory, teamId) {
  const team = (directory?.teams || []).find((item) => String(item.id) === String(teamId));
  return team?.departmentId || null;
}

function describeRoute(route) {
  if (!route) return null;
  if (route.rule === ROUTE_RULES.HR) return 'HR';
  return route.approver?.name || route.approver?.email || 'your manager';
}

/**
 * Shape stored on LeaveRequest.approvalRoute and returned by the preview API.
 */
function toApprovalRouteRecord(route, resolvedAt = new Date()) {
  return {
    rule: route.rule,
    approverId: route.approver?.userId || null,
    approverName: route.approver?.name || null,
    approverEmail: route.approver?.email || null,
    teamId: route.team?.id || null,
    teamName: route.team?.name || null,
    departmentId: route.department?.id || null,
    departmentName: route.department?.name || null,
    startTeamId: route.startTeam?.id || null,
    startTeamName: route.startTeam?.name || null,
    levelsUp: route.levelsUp || 0,
    noLineManagerReason: route.noLineManagerReason || null,
    label: describeRoute(route),
    resolvedAt,
  };
}

const FIX_INSTRUCTIONS = Object.freeze({
  [NO_LINE_MANAGER_REASONS.NO_TEAM]:
    'Add this employee to a team in Seemplify Identity (Members → Structure), and make sure that team has a member with the Line manager role.',
  [NO_LINE_MANAGER_REASONS.TEAM_HAS_NO_LINE_MANAGER]:
    'Open the team in Seemplify Identity (Members → Structure) and give one member the Line manager role.',
  [NO_LINE_MANAGER_REASONS.MANAGES_OWN_TEAM]:
    'This employee is the line manager of their own team. Set a parent team with a line manager in Seemplify Identity (Members → Structure) so their requests go to the team above.',
});

/**
 * Every active employee whose requests would not reach a line manager, with
 * where their requests go instead and how to fix it in Seemplify Identity.
 */
function listEmployeesWithoutLineManager(directory) {
  const memberships = directory?.memberships || [];
  const teamNameById = new Map((directory?.teams || []).map((team) => [String(team.id), team.name]));
  const rows = [];
  for (const member of memberships) {
    const route = resolveApprovalRoute({ requesterId: member.userId, directory });
    if (route.rule === ROUTE_RULES.LINE_MANAGER) continue;
    const teamIds = new Set((member.teamIds || []).map(String));
    for (const team of directory?.teams || []) {
      if ((team.memberSubjects || []).includes(String(member.userId))) teamIds.add(String(team.id));
    }
    rows.push({
      userId: member.userId,
      accountId: member.accountId || null,
      name: member.name,
      email: member.email,
      teams: Array.from(teamIds).map((id) => ({ id, name: teamNameById.get(id) || null })),
      reason: route.noLineManagerReason,
      fixInstruction: FIX_INSTRUCTIONS[route.noLineManagerReason] || FIX_INSTRUCTIONS[NO_LINE_MANAGER_REASONS.TEAM_HAS_NO_LINE_MANAGER],
      currentRoute: toApprovalRouteRecord(route),
    });
  }
  return rows.sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')));
}

const { memberHasLeaveAccess } = require('./rosterService');

const HR_ROLES = Object.freeze(['hr_manager']);
const HR_FALLBACK_ROLES = Object.freeze(['admin', 'owner']);

/**
 * Who in HR is told about a new pending request (every request, whatever
 * its route, so a request with no line manager never goes unseen).
 *
 * From the Identity directory of the requester's own organization (the
 * reconcile payload is fetched per organization, so nobody outside it can be
 * returned): active members whose organization role is `hr_manager`; if the
 * organization has none, its `admin` and `owner` members. Never the
 * requester, never a member whose Identity app access excludes Leave, and
 * only members with an email address.
 *
 * The directory carries organization roles, not the permission matrix, so a
 * custom Identity role holding `approve_all_leaves` without the hr_manager
 * role sees the HR queue but is not emailed, and an hr_manager, admin or
 * owner whose Leave permissions were narrowed by an override is still
 * emailed. Built-in hr_manager/admin/owner roles hold members.manage and
 * approve_all_leaves, so by default every recipient can decide. Choosing by
 * permission needs Identity to add effective Leave permissions to the
 * reconcile payload (follow-up).
 */
function resolveHrRecipients(directory, requesterId) {
  const memberships = Array.isArray(directory?.memberships) ? directory.memberships : [];
  const requester = String(requesterId);
  const eligible = memberships.filter((member) =>
    member.email &&
    String(member.userId) !== requester &&
    String(member.accountId || '') !== requester &&
    memberHasLeaveAccess(member) &&
    (!member.status || ['active', 'scheduled_exit'].includes(member.status))
  );
  const pick = (roles) => eligible.filter((member) => roles.includes(member.role));
  const chosen = pick(HR_ROLES).length > 0 ? pick(HR_ROLES) : pick(HR_FALLBACK_ROLES);
  const byEmail = new Map();
  for (const member of chosen) {
    const key = String(member.email).trim().toLowerCase();
    if (!key || byEmail.has(key)) continue;
    byEmail.set(key, {
      userId: String(member.userId),
      userName: member.name || 'HR',
      userEmail: String(member.email).trim(),
      teamId: null,
      assignmentType: ROUTE_RULES.HR,
    });
  }
  return Array.from(byEmail.values());
}

module.exports = {
  MAX_HIERARCHY_DEPTH,
  ROUTE_RULES,
  NO_LINE_MANAGER_REASONS,
  FIX_INSTRUCTIONS,
  resolveApprovalRoute,
  describeRoute,
  toApprovalRouteRecord,
  listEmployeesWithoutLineManager,
  resolveHrRecipients,
};
