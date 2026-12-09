/**
 * SS-6 QA round 1: who may approve or reject a leave request.
 * Pure-function checks of services/leaveDecisionAuthority.js.
 */
const { authorizeLeaveDecision, isOrganizationHr, isLeaveHrApprover, subjectsUnderAuthority } = require('../leaveDecisionAuthority');

const ORG = 'org-1';

const directory = {
  memberships: ['ceo', 'eng', 'lead', 'tl', 'dev', 'sid', 'sam', 'olu', 'dee', 'hr'].map((key) => ({
    userId: `sub-${key}`,
    accountId: `acc-${key}`,
    name: key,
    email: `${key}@example.com`,
    departmentId: ['olu', 'dee'].includes(key) ? 'ops' : null,
  })),
  teams: [
    { id: 'company', parentTeamId: null, managerId: 'acc-ceo', memberSubjects: ['sub-ceo'], approverRoles: [{ subject: 'sub-ceo', role: 'line_manager' }] },
    { id: 'engineering', parentTeamId: 'company', managerId: 'acc-eng', memberSubjects: ['sub-eng'], approverRoles: [{ subject: 'sub-eng', role: 'line_manager' }] },
    {
      id: 'web', parentTeamId: 'engineering', managerId: 'acc-lead', memberSubjects: ['sub-lead', 'sub-tl', 'sub-dev'],
      approverRoles: [{ subject: 'sub-lead', role: 'line_manager' }, { subject: 'sub-tl', role: 'team_lead' }],
    },
    { id: 'sales', parentTeamId: null, managerId: 'acc-sid', memberSubjects: ['sub-sid', 'sub-sam'], approverRoles: [{ subject: 'sub-sid', role: 'line_manager' }] },
    { id: 'opsfloor', parentTeamId: null, managerId: null, departmentId: 'ops', memberSubjects: ['sub-olu'], approverRoles: [] },
  ],
  departments: [
    { id: 'company-dept', parentDepartmentId: null, headAccountId: 'acc-ceo' },
    { id: 'ops', parentDepartmentId: 'company-dept', headAccountId: 'acc-dee' },
  ],
};

function claims(key, extra = {}) {
  return {
    organizations: [{ id: ORG, role: extra.role || 'staff', ...extra.org }],
    teams: extra.teams || [],
  };
}

function decide(actor, requester, { userinfo = claims(actor), request = null, dir = directory } = {}) {
  return authorizeLeaveDecision({
    actorId: `sub-${actor}`,
    userinfo,
    organizationId: ORG,
    requesterId: `sub-${requester}`,
    request,
    directory: dir,
  });
}

describe('leave decision authority', () => {
  test('nobody decides their own request, HR included', () => {
    expect(decide('lead', 'lead')).toMatchObject({ allowed: false, reason: 'self_approval_not_allowed' });
    expect(decide('hr', 'hr', { userinfo: claims('hr', { role: 'hr_manager' }) }).allowed).toBe(false);
  });

  test('the line manager of the requester\'s team may decide', () => {
    expect(decide('lead', 'dev')).toMatchObject({ allowed: true, reason: 'team_manager', roleType: 'line_manager' });
  });

  test('a manager of any team above may decide', () => {
    expect(decide('eng', 'dev')).toMatchObject({ allowed: true, reason: 'parent_team_manager' });
    expect(decide('ceo', 'dev')).toMatchObject({ allowed: true, reason: 'parent_team_manager' });
  });

  test('a line manager of an unrelated team may not', () => {
    expect(decide('sid', 'dev')).toMatchObject({ allowed: false, reason: 'no_authority_over_requester' });
  });

  test('a team lead may decide for members but not for their own line manager', () => {
    expect(decide('tl', 'dev').allowed).toBe(true);
    expect(decide('tl', 'lead').allowed).toBe(false);
  });

  test('a department head (and the head of a department above) may decide', () => {
    expect(decide('dee', 'olu')).toMatchObject({ allowed: true, reason: 'department_head' });
    expect(decide('ceo', 'olu')).toMatchObject({ allowed: true, reason: 'department_head' });
  });

  test('a department head from claims alone, when Identity sends no departments', () => {
    const userinfo = claims('dee', { org: { departmentHeadPermissions: [{ id: 'ops' }] } });
    expect(decide('dee', 'olu', { userinfo, dir: { ...directory, departments: null } })).toMatchObject({ allowed: true, reason: 'department_head' });
  });

  test('the routed approver may decide, from approvalRoute or a legacy assignedApprover', () => {
    expect(decide('sid', 'dev', { request: { approvalRoute: { rule: 'parent_team_manager', approverId: 'sub-sid' } } }).allowed).toBe(true);
    expect(decide('sid', 'dev', { request: { assignedApprover: { userId: 'sub-sid' } } }).allowed).toBe(true);
  });

  test('HR is Identity members.manage; Leave approve_all_leaves alone is not HR', () => {
    const hr = claims('hr', { org: { permissions: ['members.manage'], authorization: { permissionsByApp: { 'leave-management': ['approve_all_leaves'] } } } });
    expect(decide('hr', 'dev', { userinfo: hr })).toMatchObject({ allowed: true, reason: 'organization_hr' });
    expect(isOrganizationHr(hr, ORG)).toBe(true);
    const staff = claims('sam', { org: { authorization: { permissionsByApp: { 'leave-management': ['approve_all_leaves', 'approve_leaves'], identity: ['members.view'] } } } });
    expect(decide('sam', 'dev', { userinfo: staff }).allowed).toBe(false);
    expect(isOrganizationHr(staff, ORG)).toBe(false);
  });

  test('Leave HR needs members.manage and approve_all_leaves together under the central matrix', () => {
    const both = claims('hr', { org: { permissions: ['members.manage'], authorization: { permissionsByApp: { 'leave-management': ['approve_all_leaves'] } } } });
    const manageOnly = claims('hr', { org: { permissions: ['members.manage'], authorization: { permissionsByApp: { 'leave-management': ['approve_leaves'] } } } });
    const approveAllOnly = claims('hr', { org: { authorization: { permissionsByApp: { 'leave-management': ['approve_all_leaves'], identity: [] } } } });
    expect(isLeaveHrApprover(both, ORG)).toBe(true);
    expect(isLeaveHrApprover(manageOnly, ORG)).toBe(false);
    expect(isLeaveHrApprover(approveAllOnly, ORG)).toBe(false);
    expect(decide('hr', 'dev', { userinfo: manageOnly })).toMatchObject({ allowed: false, reason: 'no_authority_over_requester' });
    // Tokens with no permission matrix at all (pre-matrix) keep the role fallback.
    expect(isLeaveHrApprover(claims('hr', { role: 'hr_manager' }), ORG)).toBe(true);
    expect(isLeaveHrApprover(claims('sam'), ORG)).toBe(false);
    // Another organization's claims never count.
    expect(isLeaveHrApprover(both, 'org-2')).toBe(false);
  });

  test('a matrix without a Leave key (Leave excluded by Identity) is never HR and never decides', () => {
    const excluded = claims('hr', {
      role: 'hr_manager',
      org: { permissions: ['members.manage'], authorization: { permissionsByApp: { identity: ['members.manage'], 'payroll-management': ['payrollrun:view'] } } },
    });
    expect(isLeaveHrApprover(excluded, ORG)).toBe(false);
    expect(isOrganizationHr(excluded, ORG)).toBe(false);
    expect(decide('hr', 'dev', { userinfo: excluded })).toMatchObject({ allowed: false, reason: 'idp_permission_denied' });
    // Even as the routed approver or a manager over the requester.
    const excludedLead = claims('lead', { org: { authorization: { permissionsByApp: { identity: [] } } } });
    expect(decide('lead', 'dev', { userinfo: excludedLead, request: { approvalRoute: { approverId: 'sub-lead' } } }).allowed).toBe(false);
  });

  test('Identity central permissions stay authoritative', () => {
    const noApprove = claims('lead', { org: { authorization: { permissionsByApp: { 'leave-management': ['request_leaves'] } } } });
    expect(decide('lead', 'dev', { userinfo: noApprove })).toMatchObject({ allowed: false, reason: 'idp_permission_denied' });
  });

  test('without the Identity directory, only the actor\'s own signed team claims count', () => {
    const userinfo = claims('lead', { teams: [{ id: 'web', organizationId: ORG, role: 'line_manager', directReports: ['sub-dev', 'sub-tl'] }] });
    expect(decide('lead', 'dev', { userinfo, dir: null }).allowed).toBe(true);
    const sid = claims('sid', { teams: [{ id: 'sales', organizationId: ORG, role: 'line_manager', directReports: ['sub-sam'], managerId: 'sub-sid' }] });
    expect(decide('sid', 'dev', { userinfo: sid, dir: null }).allowed).toBe(false);
  });

  test('approval queue scope matches the decision rule', () => {
    const scope = subjectsUnderAuthority({ actorId: 'sub-eng', userinfo: claims('eng'), organizationId: ORG, directory });
    expect(Array.from(scope).sort()).toEqual(['sub-dev', 'sub-lead', 'sub-tl']);
    const deeScope = subjectsUnderAuthority({ actorId: 'sub-dee', userinfo: claims('dee'), organizationId: ORG, directory });
    expect(Array.from(deeScope)).toEqual(['sub-olu']);
  });
});
