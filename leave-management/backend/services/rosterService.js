const crypto = require('crypto');

function idpEndpoint() {
  return String(process.env.IDP_INTERNAL_API_URL || process.env.IDP_ISSUER_URL || 'http://localhost:4000')
    .replace(/\/$/, '');
}

function signingSecret() {
  return process.env.INTERNAL_SERVICE_SECRET || process.env.LEAVE_IDP_SERVICE_SECRET || '';
}

function normalizeMembership(membership) {
  const userId = String(membership.idpSubject || membership.userId || membership.subjectId || '');
  return {
    userId,
    accountId: String(membership.userId || membership.subjectId || ''),
    email: String(membership.email || ''),
    name: String(membership.name || membership.email || 'Organization member'),
    role: String(membership.role || 'staff'),
    employeeId: membership.employeeId || null,
    departmentId: membership.departmentId || null,
    teamIds: Array.isArray(membership.teamIds) ? membership.teamIds.map(String) : [],
    teamAssignments: Array.isArray(membership.teamAssignments) ? membership.teamAssignments : [],
    managerId: membership.managerId ? String(membership.managerId) : null,
    status: String(membership.status || 'active'),
    // Identity Organization.members[].appAccess: { mode: 'all' | 'selected', appIds }.
    appAccess: normalizeAppAccess(membership.appAccess),
  };
}

function normalizeAppAccess(appAccess) {
  const mode = String(appAccess?.mode || 'all').toLowerCase() === 'selected' ? 'selected' : 'all';
  return {
    mode,
    appIds: mode === 'selected' && Array.isArray(appAccess?.appIds) ? appAccess.appIds.map(String) : [],
  };
}

/** False only when Identity limits the member to selected apps that exclude Leave. */
function memberHasLeaveAccess(member) {
  return member?.appAccess?.mode !== 'selected' || (member.appAccess.appIds || []).includes('leave-management');
}

function normalizeDirectoryTeam(team) {
  const id = String(team.id || team.teamId || team._id || '');
  return {
    id,
    name: String(team.name || 'Team'),
    // parentTeamId and managerId come straight from Seemplify Identity's
    // reconciliation payload (Team.parentTeam / Team.manager). managerId is an
    // Identity account id; memberSubjects are OIDC subjects.
    parentTeamId: team.parentTeamId ? String(team.parentTeamId) : null,
    managerId: team.managerId ? String(team.managerId) : null,
    departmentId: team.departmentId ? String(team.departmentId) : null,
    memberSubjects: Array.isArray(team.members)
      ? team.members
        .filter((member) => !member.status || member.status === 'active')
        .map((member) => String(member.idpSubject || member.subjectId || ''))
        .filter(Boolean)
      : [],
    // Active members holding an approval role in this team (Identity
    // Team.members[].role), keyed by OIDC subject.
    approverRoles: Array.isArray(team.members)
      ? team.members
        .filter((member) => (!member.status || member.status === 'active') &&
          ['line_manager', 'team_lead'].includes(member.role))
        .map((member) => ({ subject: String(member.idpSubject || member.subjectId || ''), role: member.role }))
        .filter((member) => member.subject)
      : [],
  };
}

function normalizeDirectoryDepartment(department) {
  const id = String(department.id || department._id || '');
  return {
    id,
    name: String(department.name || 'Department'),
    parentDepartmentId: department.parentDepartmentId ? String(department.parentDepartmentId) : null,
    // Identity account id of Organization.departments[].headAccount.
    headAccountId: department.headAccountId ? String(department.headAccountId) : null,
  };
}

async function fetchOrganizationDirectory(organizationId) {
  const body = { organizationId };
  const serialized = JSON.stringify(body);
  const timestamp = new Date().toISOString();
  const secret = signingSecret();
  if (!secret && process.env.NODE_ENV === 'production') {
    throw new Error('Leave Management to Identity Provider service authentication is not configured');
  }

  const signature = secret
    ? crypto.createHmac('sha256', secret).update(`${timestamp}.${serialized}`).digest('hex')
    : '';
  const response = await fetch(`${idpEndpoint()}/api/internal/v1/memberships/reconcile`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-service-id': 'leave-management',
      'x-service-timestamp': timestamp,
      'x-service-signature': signature ? `sha256=${signature}` : '',
    },
    body: serialized,
    signal: AbortSignal.timeout(Number(process.env.IDP_RECONCILIATION_TIMEOUT_MS || 30000)),
  });

  if (!response.ok) {
    throw new Error(`Identity Provider roster request failed with HTTP ${response.status}`);
  }
  const snapshot = await response.json();
  if (!Array.isArray(snapshot.memberships)) {
    throw new Error('Identity Provider roster response did not contain memberships');
  }

  return {
    memberships: snapshot.memberships
      .map(normalizeMembership)
      .filter((membership) => membership.userId && ['active', 'scheduled_exit'].includes(membership.status)),
    teams: Array.isArray(snapshot.teams)
      ? snapshot.teams.map(normalizeDirectoryTeam).filter((team) => team.id)
      : [],
    // Present only once Identity's reconcile payload includes departments.
    departments: Array.isArray(snapshot.departments)
      ? snapshot.departments.map(normalizeDirectoryDepartment).filter((department) => department.id)
      : null,
  };
}

async function fetchOrganizationRoster(organizationId) {
  const directory = await fetchOrganizationDirectory(organizationId);
  return directory.memberships;
}

async function findRosterMember(organizationId, userId) {
  const roster = await fetchOrganizationRoster(organizationId);
  return roster.find((member) => member.userId === String(userId) || member.accountId === String(userId)) || null;
}

module.exports = {
  fetchOrganizationDirectory,
  fetchOrganizationRoster,
  normalizeDirectoryTeam,
  normalizeDirectoryDepartment,
  findRosterMember,
  normalizeMembership,
  memberHasLeaveAccess,
};
