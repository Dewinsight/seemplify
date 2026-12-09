/**
 * Who may approve or reject a leave request (SS-6, QA round 1).
 *
 * Allowed, in this order, and never for the requester themselves:
 *   1. the request's routed approver (approvalRoute.approverId, or
 *      assignedApprover.userId on requests created before SS-6);
 *   2. someone with management authority over the requester under the shared
 *      Seemplify manager rule: an active line_manager / team_lead of one of the
 *      requester's teams or of any team above it, or the head of the
 *      requester's department (or of a department above it);
 *   3. HR: Seemplify Identity `members.manage` in this organization AND the
 *      Leave `approve_all_leaves` permission from the central matrix (legacy
 *      tokens without the matrix: owner, admin, hr_manager). HR may decide
 *      for anyone in the organization except themselves.
 *
 * When Identity issues the central permission matrix it stays authoritative:
 * without Leave `approve_leaves` / `approve_all_leaves` nobody passes.
 *
 * Every input is Identity data: the actor's OIDC claims and the Identity
 * directory (reconcile payload) Leave already syncs. Leave owns none of it.
 */

const APPROVER_ROLES = new Set(['line_manager', 'team_lead']);

function organizationClaim(userinfo, organizationId) {
  return (userinfo?.organizations || []).find(
    (org) => String(org.id || org._id) === String(organizationId)
  ) || null;
}

/**
 * Does Identity's central permission matrix exist for this organization?
 * Detected from `authorization.permissionsByApp` itself, never from the
 * Leave key: Identity deletes the `leave-management` key for a member whose
 * app access excludes Leave (Identityprovider accessControlService
 * resolveOrganizationAuthorization), so a matrix without that key is an
 * authoritative "no Leave access", not a legacy token.
 */
function hasCentralMatrix(org) {
  const byApp = org?.authorization?.permissionsByApp;
  return Boolean(byApp) && typeof byApp === 'object' && !Array.isArray(byApp);
}

/** Leave permissions from the matrix ([] when Leave is excluded); null only for legacy tokens. */
function centralLeavePermissions(org) {
  if (!hasCentralMatrix(org)) return null;
  const permissions = org.authorization.permissionsByApp['leave-management'];
  return Array.isArray(permissions) ? permissions : [];
}

function hasLeaveAppAccess(org) {
  return !hasCentralMatrix(org) ||
    Object.prototype.hasOwnProperty.call(org.authorization.permissionsByApp, 'leave-management');
}

function identityPermissions(org) {
  return [
    ...(org?.authorization?.permissionsByApp?.identity || []),
    ...(Array.isArray(org?.permissions) ? org.permissions : []),
  ];
}

/**
 * HR for Leave's HR views (reporting lines): Identity members.manage. Legacy
 * tokens with no permission matrix at all: owner/admin/hr_manager. A matrix
 * that excludes Leave is never HR here.
 */
function isOrganizationHr(userinfo, organizationId) {
  const org = organizationClaim(userinfo, organizationId);
  if (!org) return false;
  if (!hasLeaveAppAccess(org)) return false;
  if (identityPermissions(org).includes('members.manage')) return true;
  if (hasCentralMatrix(org)) return false;
  return ['owner', 'admin', 'hr_manager'].includes(org.role);
}

/**
 * HR who may decide (and see) every pending request in the organization.
 *
 * With the central permission matrix this needs both the HR identity
 * (Identity `members.manage`) and the explicit organization-wide Leave
 * permission `approve_all_leaves`; members.manage alone no longer decides
 * leave. Built-in Identity roles: hr_manager, admin and owner hold both.
 * A matrix without a Leave key (Leave excluded for this member) is denied.
 * Only tokens with no permission matrix at all keep the role fallback.
 */
function isLeaveHrApprover(userinfo, organizationId) {
  const org = organizationClaim(userinfo, organizationId);
  if (!org) return false;
  const central = centralLeavePermissions(org);
  if (central !== null) {
    return identityPermissions(org).includes('members.manage') && central.includes('approve_all_leaves');
  }
  return isOrganizationHr(userinfo, organizationId);
}

function directoryIndex(directory) {
  if (!directory || !Array.isArray(directory.memberships)) return null;
  const memberBySubject = new Map();
  for (const member of directory.memberships) {
    if (member.userId) memberBySubject.set(String(member.userId), member);
  }
  const teams = directory.teams || [];
  const teamById = new Map(teams.map((team) => [String(team.id), team]));
  const childrenByTeam = new Map();
  for (const team of teams) {
    if (!team.parentTeamId) continue;
    const key = String(team.parentTeamId);
    if (!childrenByTeam.has(key)) childrenByTeam.set(key, []);
    childrenByTeam.get(key).push(team);
  }
  const departments = Array.isArray(directory.departments) ? directory.departments : [];
  const childrenByDepartment = new Map();
  for (const department of departments) {
    if (!department.parentDepartmentId) continue;
    const key = String(department.parentDepartmentId);
    if (!childrenByDepartment.has(key)) childrenByDepartment.set(key, []);
    childrenByDepartment.get(key).push(department);
  }
  return { memberBySubject, teams, teamById, childrenByTeam, departments, childrenByDepartment };
}

function descendants(rootIds, childrenOf) {
  const seen = new Set();
  const queue = [...rootIds].map(String);
  while (queue.length > 0 && seen.size < 10_000) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const child of childrenOf.get(id) || []) queue.push(String(child.id));
  }
  return seen;
}

function teamsOf(subject, index) {
  return index.teams.filter((team) => (team.memberSubjects || []).includes(String(subject)));
}

function approverRoleIn(team, subject, accountId) {
  const entry = (team.approverRoles || []).find((item) => item.subject === String(subject));
  if (entry) return entry.role;
  if (accountId && team.managerId && String(team.managerId) === String(accountId)) return 'line_manager';
  return null;
}

/**
 * Teams the actor manages directly, and every team they cover (those teams
 * plus all teams below them), with the actor's role in the managing team.
 */
function managedTeamCoverage(actorSubject, index) {
  const actor = index.memberBySubject.get(String(actorSubject));
  const accountId = actor?.accountId || null;
  const coverage = new Map(); // teamId -> { role, rootTeamId }
  for (const team of index.teams) {
    const role = approverRoleIn(team, actorSubject, accountId);
    if (!role) continue;
    for (const id of descendants([team.id], index.childrenByTeam)) {
      const existing = coverage.get(id);
      if (!existing || (existing.role !== 'line_manager' && role === 'line_manager')) {
        coverage.set(id, { role, rootTeamId: String(team.id) });
      }
    }
  }
  return coverage;
}

function headedDepartmentCoverage(actorSubject, userinfo, organizationId, index) {
  const org = organizationClaim(userinfo, organizationId);
  const roots = new Set((org?.departmentHeadPermissions || []).map((department) => String(department.id)).filter(Boolean));
  const actor = index?.memberBySubject.get(String(actorSubject));
  if (index && actor?.accountId) {
    for (const department of index.departments) {
      if (department.headAccountId && String(department.headAccountId) === String(actor.accountId)) roots.add(String(department.id));
    }
  }
  return index ? descendants(roots, index.childrenByDepartment) : roots;
}

function requesterDepartments(requesterSubject, index) {
  const ids = new Set();
  const member = index.memberBySubject.get(String(requesterSubject));
  if (member?.departmentId) ids.add(String(member.departmentId));
  for (const team of teamsOf(requesterSubject, index)) {
    if (team.departmentId) ids.add(String(team.departmentId));
  }
  return ids;
}

/**
 * Management authority of `actor` over `requester` from the Identity
 * directory. A team lead does not gain authority over their own team's line
 * manager through that team (no approving your boss).
 */
function managementAuthority({ actorId, requesterId, userinfo, organizationId, index }) {
  if (index) {
    const coverage = managedTeamCoverage(actorId, index);
    const requester = index.memberBySubject.get(String(requesterId));
    for (const team of teamsOf(requesterId, index)) {
      const covered = coverage.get(String(team.id));
      if (!covered) continue;
      const requesterRole = approverRoleIn(team, requesterId, requester?.accountId);
      const isActorsOwnTeam = covered.rootTeamId === String(team.id);
      if (isActorsOwnTeam && requesterRole === 'line_manager' && covered.role !== 'line_manager') continue;
      if (isActorsOwnTeam && requesterRole && covered.role === requesterRole && covered.role !== 'line_manager') continue;
      return { allowed: true, reason: covered.rootTeamId === String(team.id) ? 'team_manager' : 'parent_team_manager', roleType: covered.role, teamId: String(team.id) };
    }
    const departments = headedDepartmentCoverage(actorId, userinfo, organizationId, index);
    if (departments.size > 0) {
      for (const departmentId of requesterDepartments(requesterId, index)) {
        if (departments.has(departmentId)) {
          return { allowed: true, reason: 'department_head', roleType: 'department_head', departmentId };
        }
      }
    }
    return null;
  }

  // Identity directory unavailable: fall back to the actor's own signed team
  // claims, which list the members of teams where they hold an approval role.
  for (const team of userinfo?.teams || []) {
    if (String(team.organizationId) !== String(organizationId) || !APPROVER_ROLES.has(team.role)) continue;
    const reports = [...(team.directReports || []), ...(team.directReportAccountIds || [])].map(String);
    if (reports.includes(String(requesterId)) && !(team.role === 'team_lead' && team.managerId && String(team.managerId) === String(requesterId))) {
      return { allowed: true, reason: 'team_manager', roleType: team.role, teamId: String(team.id) };
    }
  }
  return null;
}

/**
 * @returns {{allowed: boolean, reason: string, roleType?: string}}
 */
function authorizeLeaveDecision({ actorId, userinfo, organizationId, requesterId, request = null, directory = null }) {
  if (!actorId || !requesterId) return { allowed: false, reason: 'unknown_actor' };
  if (String(actorId) === String(requesterId)) {
    return { allowed: false, reason: 'self_approval_not_allowed' };
  }

  const org = organizationClaim(userinfo, organizationId);
  if (!org) return { allowed: false, reason: 'not_an_organization_member' };

  const central = centralLeavePermissions(org);
  if (central !== null && !central.includes('approve_leaves') && !central.includes('approve_all_leaves')) {
    return { allowed: false, reason: 'idp_permission_denied', roleType: 'idp' };
  }

  const routedApproverId = request?.approvalRoute?.approverId || request?.assignedApprover?.userId || null;
  if (routedApproverId && String(routedApproverId) === String(actorId)) {
    const rule = request?.approvalRoute?.rule || request?.assignedApprover?.assignmentType;
    return {
      allowed: true,
      reason: 'assigned_approver',
      roleType: ['parent_team_manager', 'department_head'].includes(rule) ? rule : 'line_manager',
    };
  }

  const index = directoryIndex(directory);
  const authority = managementAuthority({ actorId, requesterId, userinfo, organizationId, index });
  if (authority) return authority;

  if (isLeaveHrApprover(userinfo, organizationId)) {
    return { allowed: true, reason: 'organization_hr', roleType: 'hr' };
  }

  return { allowed: false, reason: 'no_authority_over_requester' };
}

/**
 * Everyone the actor manages (covered teams' members and the members of the
 * departments they head), for approval queues. Excludes the actor.
 */
function subjectsUnderAuthority({ actorId, userinfo, organizationId, directory }) {
  const index = directoryIndex(directory);
  const subjects = new Set();
  if (!index) return subjects;
  for (const member of index.memberBySubject.values()) {
    const subject = String(member.userId);
    if (subject === String(actorId)) continue;
    if (managementAuthority({ actorId, requesterId: subject, userinfo, organizationId, index })) subjects.add(subject);
  }
  return subjects;
}

module.exports = {
  authorizeLeaveDecision,
  centralLeavePermissions,
  hasCentralMatrix,
  hasLeaveAppAccess,
  isOrganizationHr,
  isLeaveHrApprover,
  subjectsUnderAuthority,
};
