/**
 * SS-6: leave requests reach the employee's line manager.
 *
 * API-level checks against an in-memory MongoDB and a fake Seemplify Identity
 * reconciliation endpoint shaped like Identityprovider's
 * POST /api/internal/v1/memberships/reconcile response.
 */
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

jest.mock('../services/emailService', () => ({
  sendLeaveRequestSubmittedToRecipient: jest.fn(async () => ({ success: true })),
  sendLeaveRequestCreatedConfirmation: jest.fn(async () => ({ success: true })),
  sendLeaveRequestApproved: jest.fn(async () => ({ success: true })),
  sendLeaveRequestRejected: jest.fn(async () => ({ success: true })),
  sendLeaveRequestCancelled: jest.fn(async () => ({ success: true })),
  sendLeaveRequestCancelledToApprover: jest.fn(async () => ({ success: true })),
}));
jest.mock('../services/attendanceIntegrationService', () => ({
  queueLeaveEvent: jest.fn(async () => undefined),
}));

const leaveRequestRoutes = require('../routes/leaveRequests');
const { errorHandler } = require('../middleware/errorHandler');
const { AuditLog, LeaveBalance, LeavePolicy, LeaveRequest } = require('../models');

jest.setTimeout(120_000);

const ORG = 'org-ss6';

// Identity people: account id `acc-<key>`, OIDC subject `sub-<key>`.
const PEOPLE = {
  ceo: 'Chief Executive',
  eng: 'Engineering Head',
  lead: 'Web Line Manager',
  tl: 'Web Team Lead',
  dev: 'Web Developer',
  plat: 'Platform Engineer',
  mob: 'Mobile Engineer',
  loner: 'No Team Person',
  hr: 'HR Manager',
  staff: 'Plain Staff',
  sid: 'Sid Sales',
  sam: 'Sam Sales',
  olu: 'Olu Operations',
  dee: 'Dee Head of Operations',
};

// Department membership (Identity Organization.members[].department).
const MEMBER_DEPARTMENT = { olu: 'ops', dee: 'ops' };
// Identity Organization.departments (head = headAccount).
const DEPARTMENTS = [{ id: 'ops', name: 'Operations', parent: null, head: 'dee' }];
// Whether the fake Identity includes departments[] in the reconcile payload.
let includeDepartments = true;
// Fake Identity outage, and which organizations the reconcile call was made for.
let identityDown = false;
const reconcileOrgIds = [];
const OTHER_ORG_ID = 'org-other';

// A second organization with its own HR, to prove HR emails never cross tenants.
function otherOrgSnapshot() {
  return {
    schemaVersion: '1.0',
    organizationId: OTHER_ORG_ID,
    memberships: ['otherhr', 'mob'].map((key) => ({
      userId: `acc-${key}`, subjectId: `acc-${key}`, idpSubject: `sub-${key}`,
      email: `${key}@example.com`, name: key, role: key === 'otherhr' ? 'hr_manager' : 'staff', status: 'active', teamIds: [],
    })),
    teams: [],
  };
}

// Identity Team documents (manager = account holding the line_manager role).
const TEAMS = [
  { id: 'company', parent: null, manager: 'ceo', members: { ceo: 'line_manager', hr: 'member', staff: 'member' } },
  { id: 'engineering', parent: 'company', manager: 'eng', members: { eng: 'line_manager' } },
  { id: 'web', parent: 'engineering', manager: 'lead', members: { lead: 'line_manager', tl: 'team_lead', dev: 'member' } },
  { id: 'platform', parent: 'engineering', manager: null, members: { plat: 'member' } },
  { id: 'mobile', parent: 'platform', manager: null, members: { mob: 'member' } },
  { id: 'sales', parent: null, manager: 'sid', members: { sid: 'line_manager', sam: 'member' } },
  { id: 'opsfloor', parent: null, manager: null, department: 'ops', members: { olu: 'member' } },
];

function reconcileSnapshot() {
  return {
    schemaVersion: '1.0',
    organizationId: ORG,
    memberships: Object.entries(PEOPLE).map(([key, name]) => ({
      userId: `acc-${key}`,
      subjectId: `acc-${key}`,
      idpSubject: `sub-${key}`,
      email: `${key}@example.com`,
      name,
      role: key === 'hr' ? 'hr_manager' : 'staff',
      status: 'active',
      departmentId: MEMBER_DEPARTMENT[key] || null,
      teamIds: TEAMS.filter((team) => team.members[key]).map((team) => team.id),
    })),
    ...(includeDepartments === 'empty' ? { departments: [] } : {}),
    ...(includeDepartments === true ? {
      departments: DEPARTMENTS.map((department) => ({
        id: department.id,
        name: department.name,
        parentDepartmentId: department.parent,
        headAccountId: department.head ? `acc-${department.head}` : null,
      })),
    } : {}),
    teams: TEAMS.map((team) => ({
      id: team.id,
      teamId: team.id,
      name: `${team.id} team`,
      parentTeamId: team.parent,
      departmentId: team.department || null,
      managerId: team.manager ? `acc-${team.manager}` : null,
      members: Object.entries(team.members).map(([key, role]) => ({
        idpSubject: `sub-${key}`,
        subjectId: `sub-${key}`,
        email: `${key}@example.com`,
        role,
        status: 'active',
      })),
    })),
  };
}

// OIDC `teams` claims as Identity issues them for one person.
function teamClaims(key) {
  return TEAMS.filter((team) => team.members[key]).map((team) => {
    const role = team.members[key];
    const hasApprovalRole = role === 'line_manager' || role === 'team_lead';
    return {
      id: team.id,
      name: `${team.id} team`,
      organizationId: ORG,
      parentTeamId: team.parent,
      role,
      isManager: team.manager === key,
      managerId: team.manager ? `sub-${team.manager}` : null,
      managerName: team.manager ? PEOPLE[team.manager] : null,
      directReports: hasApprovalRole
        ? Object.keys(team.members).filter((other) => other !== key).map((other) => `sub-${other}`)
        : [],
    };
  });
}

function testUser(key, overrides = {}) {
  const orgRole = overrides.orgRole || (key === 'hr' ? 'hr_manager' : 'staff');
  const organization = {
    id: ORG,
    name: 'SS6 Org',
    role: orgRole,
    appPermissions: { 'leave-management': overrides.appPermissions || [] },
    // Identity's getTeamPermissions(): line managers / team leads get manager
    // leave grants scoped to their team's direct reports.
    teamPermissions: teamClaims(key)
      .filter((team) => team.role === 'line_manager' || team.role === 'team_lead')
      .map((team) => ({
        teamId: team.id,
        role: team.role,
        permissions: ['approve_leaves', 'view_team_leaves', 'view_direct_reports_leaves'],
        directReports: team.directReports,
      })),
    // Identity claim: departments this person heads.
    departmentHeadPermissions: DEPARTMENTS.filter((department) => department.head === key).map((department) => ({
      id: department.id,
      name: department.name,
      permissions: ['approve_leaves', 'view_team_leaves', 'view_direct_reports_leaves'],
    })),
    ...(overrides.identityPermissions ? { permissions: overrides.identityPermissions } : {}),
    ...(overrides.authorization ? { authorization: overrides.authorization } : {}),
  };
  return {
    id: `sub-${key}`,
    name: PEOPLE[key] || key,
    email: `${key}@example.com`,
    organizations: [organization],
    teams: teamClaims(key),
    currentOrganization: { id: ORG, name: 'SS6 Org' },
  };
}

const NEXT_YEAR = new Date().getFullYear() + 1;
// Each person gets their own working days so requests never overlap.
const DATES = {
  dev: [`${NEXT_YEAR}-03-01`, `${NEXT_YEAR}-03-01`],
  plat: [`${NEXT_YEAR}-03-08`, `${NEXT_YEAR}-03-08`],
  mob: [`${NEXT_YEAR}-03-15`, `${NEXT_YEAR}-03-15`],
  tl: [`${NEXT_YEAR}-03-22`, `${NEXT_YEAR}-03-22`],
  lead: [`${NEXT_YEAR}-04-05`, `${NEXT_YEAR}-04-05`],
  ceo: [`${NEXT_YEAR}-04-12`, `${NEXT_YEAR}-04-12`],
  loner: [`${NEXT_YEAR}-04-19`, `${NEXT_YEAR}-04-19`],
  olu: [`${NEXT_YEAR}-04-26`, `${NEXT_YEAR}-04-26`],
  hr: [`${NEXT_YEAR}-05-03`, `${NEXT_YEAR}-05-03`],
  sid: [`${NEXT_YEAR}-05-10`, `${NEXT_YEAR}-05-10`],
};

function weekday(dateString) {
  // Shift weekend dates to the following Monday so the request has working days.
  const date = new Date(`${dateString}T00:00:00Z`);
  const day = date.getUTCDay();
  if (day === 6) date.setUTCDate(date.getUTCDate() + 2);
  if (day === 0) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

describe('SS-6 leave approval routing API', () => {
  let replSet;
  let app;
  const originalFetch = global.fetch;
  const users = new Map();

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.LEAVE_IDP_SERVICE_SECRET = 'integration-secret';
    process.env.IDP_INTERNAL_API_URL = 'http://idp.test';
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    await mongoose.connect(replSet.getUri());
    await Promise.all([AuditLog.init(), LeaveBalance.init(), LeavePolicy.init(), LeaveRequest.init()]);

    global.fetch = jest.fn(async (url, options = {}) => {
      if (!String(url).endsWith('/api/internal/v1/memberships/reconcile')) {
        throw new Error(`Unexpected fetch ${url}`);
      }
      if (identityDown) throw new Error('Identity unavailable (test)');
      const { organizationId } = JSON.parse(options.body || '{}');
      reconcileOrgIds.push(organizationId);
      if (organizationId === OTHER_ORG_ID) return { ok: true, json: async () => otherOrgSnapshot() };
      return { ok: true, json: async () => reconcileSnapshot() };
    });

    for (const key of Object.keys(PEOPLE)) users.set(key, testUser(key));
    users.set('admin', { ...testUser('staff', { orgRole: 'admin', appPermissions: ['*'] }), id: 'sub-admin', name: 'Org Admin', email: 'admin@example.com' });
    users.set('team-scoped-viewer', testUser('staff', {
      authorization: {
        permissionsByApp: { 'leave-management': ['view_all_leaves', 'request_leaves'] },
        permissionScopesByApp: { 'leave-management': { view_all_leaves: 'team' } },
      },
    }));
    // Identity's current default `employee` policy: every staff member gets
    // org-wide Leave approve/HR permissions, but not Identity members.manage.
    const orgWideLeave = ['request_leaves', 'approve_leaves', 'approve_all_leaves', 'view_all_leaves', 'manage_leaves'];
    const orgScopes = Object.fromEntries(orgWideLeave.map((permission) => [permission, 'organization']));
    users.set('default-staff', testUser('sam', {
      identityPermissions: ['organization.view', 'members.view'],
      authorization: {
        permissionsByApp: { 'leave-management': orgWideLeave, identity: ['organization.view', 'members.view'] },
        permissionScopesByApp: { 'leave-management': orgScopes },
      },
    }));
    // HR under central authorization: Identity members.manage.
    users.set('central-hr', testUser('hr', {
      identityPermissions: ['members.view', 'members.manage'],
      authorization: {
        permissionsByApp: { 'leave-management': orgWideLeave, identity: ['members.view', 'members.manage'] },
        permissionScopesByApp: { 'leave-management': orgScopes },
      },
    }));
    // A line manager whose Identity policy no longer grants Leave approval.
    users.set('lead-without-approve', testUser('lead', {
      authorization: { permissionsByApp: { 'leave-management': ['request_leaves'] }, permissionScopesByApp: {} },
    }));

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const user = users.get(String(req.get('x-test-user') || 'dev'));
      req.session = { currentOrganizationId: ORG, user };
      req.user = user;
      next();
    });
    app.use('/api/leave-requests', leaveRequestRoutes);
    app.use(errorHandler);
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    await mongoose.disconnect();
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await replSet.stop();
    consoleWarn.mockRestore();
  });

  beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({})));
    await LeavePolicy.findOrCreate(ORG, 'SS6 Org');
    includeDepartments = true;
    identityDown = false;
    reconcileOrgIds.length = 0;
  });

  async function submit(key) {
    const [startDate, endDate] = DATES[key].map(weekday);
    return request(app)
      .post('/api/leave-requests')
      .set('x-test-user', key)
      .send({ leaveType: 'annual', startDate, endDate, reason: 'SS-6 routing test' });
  }

  async function preview(key) {
    return request(app).get('/api/leave-requests/approval-route').set('x-test-user', key);
  }

  test.each([
    ['dev', 'line_manager', 'sub-lead', 'Web Line Manager'],
    ['tl', 'line_manager', 'sub-lead', 'Web Line Manager'],
    ['plat', 'parent_team_manager', 'sub-eng', 'Engineering Head'],
    ['mob', 'parent_team_manager', 'sub-eng', 'Engineering Head'],
    ['lead', 'parent_team_manager', 'sub-eng', 'Engineering Head'],
    ['olu', 'department_head', 'sub-dee', 'Dee Head of Operations'],
    ['ceo', 'hr', null, 'HR'],
    ['loner', 'hr', null, 'HR'],
  ])('%s: preview says "%s" and the submitted request is routed identically', async (key, rule, approverId, label) => {
    const previewResponse = await preview(key);
    expect(previewResponse.status).toBe(200);
    expect(previewResponse.body.route).toMatchObject({ rule, approverId, label });

    const submitResponse = await submit(key);
    expect(submitResponse.status).toBe(201);
    const stored = await LeaveRequest.findById(submitResponse.body.request._id).lean();
    expect(stored.approvalRoute).toMatchObject({
      rule: previewResponse.body.route.rule,
      approverId: previewResponse.body.route.approverId,
      approverName: previewResponse.body.route.approverName,
      teamId: previewResponse.body.route.teamId,
      label: previewResponse.body.route.label,
    });
    if (approverId) {
      expect(stored.assignedApprover).toMatchObject({ userId: approverId, userEmail: `${approverId.slice(4)}@example.com`, assignmentType: rule });
    } else {
      expect(stored.assignedApprover).toBeFalsy();
    }
    expect(stored.assignedApprover?.userId).not.toBe(`sub-${key}`);
  });

  test('team leads can submit leave (previously rejected by the assignmentType enum)', async () => {
    const response = await submit('tl');
    expect(response.status).toBe(201);
    expect(response.body.request.assignedApprover).toMatchObject({ userId: 'sub-lead', assignmentType: 'line_manager' });
  });

  test('the manager of the team above can see and approve a request escalated to them', async () => {
    const created = await submit('plat');
    expect(created.status).toBe(201);

    const approvals = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'eng');
    expect(approvals.status).toBe(200);
    expect(approvals.body.requests.map((item) => item._id)).toContain(created.body.request._id);

    const approved = await request(app)
      .post(`/api/leave-requests/${created.body.request._id}/approve`)
      .set('x-test-user', 'eng')
      .send({ comment: 'Enjoy' });
    expect(approved.status).toBe(200);
    expect(approved.body.request.status).toBe('approved');
  });

  test('a request created before SS-6 (no approvalRoute) still renders and can be approved', async () => {
    const [startDate] = DATES.dev.map(weekday);
    await LeaveBalance.findOrCreate('sub-dev', 'dev@example.com', 'Web Developer', ORG, NEXT_YEAR);
    const balance = await LeaveBalance.findOne({ userId: 'sub-dev', organizationId: ORG, year: NEXT_YEAR });
    balance.reserveBalance('annual', 1);
    await balance.save();
    const { insertedId } = await LeaveRequest.collection.insertOne({
      userId: 'sub-dev',
      userEmail: 'dev@example.com',
      userName: 'Web Developer',
      organizationId: ORG,
      leaveType: 'annual',
      startDate: new Date(startDate),
      endDate: new Date(startDate),
      numberOfDays: 1,
      status: 'pending',
      assignedApprover: null,
      auditLog: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const mine = await request(app).get('/api/leave-requests').set('x-test-user', 'dev');
    expect(mine.status).toBe(200);
    expect(mine.body.requests[0].approvalRoute).toBeUndefined();

    const detail = await request(app).get(`/api/leave-requests/${insertedId}`).set('x-test-user', 'dev');
    expect(detail.status).toBe(200);
    expect(detail.body.request.approvalRoute).toBeUndefined();

    const approved = await request(app)
      .post(`/api/leave-requests/${insertedId}/approve`)
      .set('x-test-user', 'admin')
      .send({});
    expect(approved.status).toBe(200);
  });

  describe('who may approve, reject and view (QA round 1)', () => {
    const decide = (id, user, action = 'approve') => request(app)
      .post(`/api/leave-requests/${id}/${action}`)
      .set('x-test-user', user)
      .send(action === 'reject' ? { reason: 'Coverage needed' } : { comment: 'ok' });
    const view = (id, user) => request(app).get(`/api/leave-requests/${id}`).set('x-test-user', user);

    test('a line manager of an unrelated team cannot approve, reject or view (Sid vs Ada)', async () => {
      const created = await submit('dev');
      const id = created.body.request._id;
      expect((await decide(id, 'sid')).status).toBe(403);
      expect((await decide(id, 'sid', 'reject')).status).toBe(403);
      expect((await view(id, 'sid')).status).toBe(403);
      expect((await LeaveRequest.findById(id)).status).toBe('pending');
    });

    test('a line manager cannot approve or reject their own request (Lena)', async () => {
      const created = await submit('lead');
      const id = created.body.request._id;
      const approve = await decide(id, 'lead');
      expect(approve.status).toBe(403);
      expect(approve.body.error).toMatch(/your own/);
      expect((await decide(id, 'lead', 'reject')).status).toBe(403);
      const own = await view(id, 'lead');
      expect(own.status).toBe(200);
      expect(own.body.permissions).toEqual({ canApprove: false, canReject: false });
    });

    test('HR cannot approve their own request either', async () => {
      const created = await submit('hr');
      expect(created.status).toBe(201);
      expect((await decide(created.body.request._id, 'hr')).status).toBe(403);
      expect((await decide(created.body.request._id, 'central-hr')).status).toBe(403);
    });

    test('a team lead cannot approve their own line manager through that team', async () => {
      const created = await submit('lead');
      expect((await decide(created.body.request._id, 'tl')).status).toBe(403);
    });

    test('the routed approver can open the request and sees the decision buttons (Lena / Ian)', async () => {
      const created = await submit('plat');
      const detail = await view(created.body.request._id, 'eng');
      expect(detail.status).toBe(200);
      expect(detail.body.permissions).toEqual({ canApprove: true, canReject: true });
    });

    test('the routed approver can reject (Mongo transaction path on a replica set)', async () => {
      const created = await submit('plat');
      const rejected = await decide(created.body.request._id, 'eng', 'reject');
      expect(rejected.status).toBe(200);
      expect(rejected.body.request.status).toBe('rejected');
      const balance = await LeaveBalance.findOne({ userId: 'sub-plat', organizationId: ORG });
      expect(balance.entitlements.find((entry) => entry.leaveTypeKey === 'annual').pending).toBe(0);
    });

    test('a manager of a team above the requester can approve without being the routed approver', async () => {
      const created = await submit('dev'); // routed to lead; eng manages engineering, above web
      expect((await decide(created.body.request._id, 'eng')).status).toBe(200);
    });

    test('department head fallback: routed to Dee, in her queue, viewable and approvable (Olu)', async () => {
      const created = await submit('olu');
      expect(created.body.request.approvalRoute).toMatchObject({ rule: 'department_head', approverId: 'sub-dee', departmentName: 'Operations' });
      const queue = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'dee');
      expect(queue.status).toBe(200);
      expect(queue.body.requests.map((item) => item._id)).toContain(created.body.request._id);
      expect((await view(created.body.request._id, 'dee')).status).toBe(200);
      expect((await decide(created.body.request._id, 'dee')).status).toBe(200);
      expect((await LeaveRequest.findById(created.body.request._id)).approvedBy.approvalType).toBe('department_head');
    });

    test.each([
      ['missing', false],
      ['empty', 'empty'],
    ])('older Identity (departments %s): department-head step is skipped, routes to HR, no error', async (_label, mode) => {
      includeDepartments = mode;
      const shown = await preview('olu');
      expect(shown.status).toBe(200);
      expect(shown.body.route.rule).toBe('hr');
      const created = await submit('olu');
      expect(created.status).toBe(201);
      expect(created.body.request.approvalRoute.rule).toBe('hr');
      // Requests with a line manager are unaffected.
      expect((await submit('dev')).body.request.approvalRoute).toMatchObject({ rule: 'line_manager', approverId: 'sub-lead' });
    });

    test('department head keeps authority when Identity sends no departments (claims only)', async () => {
      includeDepartments = false;
      const created = await submit('olu');
      expect(created.body.request.approvalRoute.rule).toBe('hr');
      const queue = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'dee');
      expect(queue.body.requests.map((item) => item._id)).toContain(created.body.request._id);
      expect((await decide(created.body.request._id, 'dee')).status).toBe(200);
    });

    test('Identity default staff permissions (approve_all_leaves) do not make someone an approver or HR', async () => {
      const created = await submit('dev');
      expect((await decide(created.body.request._id, 'default-staff')).status).toBe(403);
      expect((await decide(created.body.request._id, 'default-staff', 'reject')).status).toBe(403);
      const report = await request(app).get('/api/leave-requests/reporting-lines/no-line-manager').set('x-test-user', 'default-staff');
      expect(report.status).toBe(403);
    });

    test('HR (Identity members.manage) can approve someone else', async () => {
      const created = await submit('dev');
      expect((await decide(created.body.request._id, 'central-hr')).status).toBe(200);
    });

    test('Identity stays authoritative: a manager without Leave approve permission is refused', async () => {
      const created = await submit('dev');
      expect((await decide(created.body.request._id, 'lead-without-approve')).status).toBe(403);
    });

    test('an approver queue lists only requests they can act on, never their own', async () => {
      const devRequest = await submit('dev');
      const leadRequest = await submit('lead');
      const queue = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'lead');
      const ids = queue.body.requests.map((item) => item._id);
      expect(ids).toContain(devRequest.body.request._id);
      expect(ids).not.toContain(leadRequest.body.request._id);
      const sidQueue = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'sid');
      expect(sidQueue.body.requests.map((item) => item._id)).not.toContain(devRequest.body.request._id);
    });

    describe('requests created before SS-6 (no approvalRoute, no assignedApprover)', () => {
      async function legacyRequest(key) {
        const [startDate] = DATES[key].map(weekday);
        await LeaveBalance.findOrCreate(`sub-${key}`, `${key}@example.com`, PEOPLE[key], ORG, NEXT_YEAR);
        const balance = await LeaveBalance.findOne({ userId: `sub-${key}`, organizationId: ORG, year: NEXT_YEAR });
        balance.reserveBalance('annual', 1);
        await balance.save();
        const { insertedId } = await LeaveRequest.collection.insertOne({
          userId: `sub-${key}`, userEmail: `${key}@example.com`, userName: PEOPLE[key], organizationId: ORG,
          leaveType: 'annual', startDate: new Date(startDate), endDate: new Date(startDate), numberOfDays: 1,
          status: 'pending', assignedApprover: null, auditLog: [], createdAt: new Date(), updatedAt: new Date(),
        });
        return String(insertedId);
      }

      test('unrelated line manager and the requester are refused; the real manager may decide', async () => {
        const id = await legacyRequest('dev');
        expect((await decide(id, 'sid')).status).toBe(403);
        expect((await decide(id, 'dev')).status).toBe(403);
        expect((await view(id, 'lead')).body.permissions).toEqual({ canApprove: true, canReject: true });
        expect((await decide(id, 'lead', 'reject')).status).toBe(200);
      });

      test('a department head may decide a legacy request from their department', async () => {
        const id = await legacyRequest('olu');
        expect((await decide(id, 'dee')).status).toBe(200);
      });
    });
  });

  describe('HR always receives requests; approval needs the Identity permission', () => {
    const emailService = require('../services/emailService');
    const OTHER_ORG = 'org-other';
    const decide = (id, user, action = 'approve', query = {}) => request(app)
      .post(`/api/leave-requests/${id}/${action}`)
      .query(query)
      .set('x-test-user', user)
      .send(action === 'reject' ? { reason: 'Coverage needed' } : { comment: 'ok' });
    const queue = (user, query = {}) => request(app)
      .get('/api/leave-requests/approvals')
      .query(query)
      .set('x-test-user', user);
    const queueIds = async (user) => {
      const response = await queue(user);
      expect(response.status).toBe(200);
      return response.body.requests.map((item) => item._id);
    };
    const notified = () => emailService.sendLeaveRequestSubmittedToRecipient.mock.calls
      .map(([, recipient]) => recipient.userEmail)
      .sort();

    beforeAll(() => {
      // members.manage without the organization-wide approve_all_leaves: not
      // Leave HR, so neither the whole queue nor anyone's request.
      users.set('hr-without-approve-all', testUser('hr', {
        identityPermissions: ['members.view', 'members.manage'],
        authorization: {
          permissionsByApp: { 'leave-management': ['request_leaves', 'approve_leaves'], identity: ['members.view', 'members.manage'] },
          permissionScopesByApp: { 'leave-management': { approve_leaves: 'reports' } },
        },
      }));
      // HR of a different organization, with every Leave permission there.
      const foreign = testUser('hr', {
        identityPermissions: ['members.view', 'members.manage'],
        authorization: {
          permissionsByApp: { 'leave-management': ['request_leaves', 'approve_leaves', 'approve_all_leaves', 'view_all_leaves'], identity: ['members.manage'] },
          permissionScopesByApp: { 'leave-management': { approve_all_leaves: 'organization', view_all_leaves: 'organization' } },
        },
      });
      users.set('other-org-hr', {
        ...foreign,
        id: 'sub-foreign-hr',
        email: 'foreign-hr@example.com',
        organizations: foreign.organizations.map((org) => ({ ...org, id: OTHER_ORG, name: 'Other Org' })),
        teams: [],
        currentOrganization: { id: OTHER_ORG, name: 'Other Org' },
      });
    });

    beforeEach(() => {
      emailService.sendLeaveRequestSubmittedToRecipient.mockClear();
    });

    test('with a line manager: the line manager and HR are both emailed and both see it', async () => {
      const created = await submit('dev');
      expect(created.status).toBe(201);
      expect(notified()).toEqual(['hr@example.com', 'lead@example.com']);
      expect(await queueIds('lead')).toContain(created.body.request._id);
      expect(await queueIds('central-hr')).toContain(created.body.request._id);
    });

    test('without a line manager: HR is emailed, sees it and can approve it (not stuck)', async () => {
      const created = await submit('loner');
      expect(created.status).toBe(201);
      expect(created.body.request.approvalRoute).toMatchObject({ rule: 'hr', approverId: null });
      expect(notified()).toEqual(['hr@example.com']);
      expect(await queueIds('central-hr')).toContain(created.body.request._id);
      const approved = await decide(created.body.request._id, 'central-hr');
      expect(approved.status).toBe(200);
      expect(approved.body.request.status).toBe('approved');
    });

    test('HR is never emailed about their own request', async () => {
      const created = await submit('hr');
      expect(created.status).toBe(201);
      expect(notified()).not.toContain('hr@example.com');
    });

    test('without the approve permission: 403 on the list, approve and reject, even as the routed line manager', async () => {
      // tl (not dev): dev already uses most of the 10/hour create limit in this suite.
      const created = await submit('tl');
      expect(created.status).toBe(201);
      expect(created.body.request.approvalRoute.approverId).toBe('sub-lead');
      expect((await queue('lead-without-approve')).status).toBe(403);
      expect((await decide(created.body.request._id, 'lead-without-approve')).status).toBe(403);
      expect((await decide(created.body.request._id, 'lead-without-approve', 'reject')).status).toBe(403);
      expect((await LeaveRequest.findById(created.body.request._id)).status).toBe('pending');
    });

    test('members.manage without approve_all_leaves is not HR: no org-wide queue, no decision', async () => {
      const created = await submit('loner');
      expect(await queueIds('hr-without-approve-all')).not.toContain(created.body.request._id);
      expect((await decide(created.body.request._id, 'hr-without-approve-all')).status).toBe(403);
      expect((await decide(created.body.request._id, 'hr-without-approve-all', 'reject')).status).toBe(403);
    });

    test('self-approval is denied for HR on approve and reject, and their own request is not in their queue', async () => {
      const created = await submit('hr');
      expect((await decide(created.body.request._id, 'central-hr')).status).toBe(403);
      expect((await decide(created.body.request._id, 'central-hr', 'reject')).status).toBe(403);
      expect(await queueIds('central-hr')).not.toContain(created.body.request._id);
    });

    test('HR of another organization cannot see, approve or reject', async () => {
      const created = await submit('loner');
      const id = created.body.request._id;
      // Pointing at this organization: not a member.
      expect((await queue('other-org-hr', { orgId: ORG })).status).toBe(403);
      expect((await decide(id, 'other-org-hr', 'approve', { orgId: ORG })).status).toBe(403);
      // Inside their own organization: the request belongs elsewhere.
      const ownQueue = await queue('other-org-hr', { orgId: OTHER_ORG });
      expect(ownQueue.status).toBe(200);
      expect(ownQueue.body.requests.map((item) => item._id)).not.toContain(id);
      const approve = await decide(id, 'other-org-hr', 'approve', { orgId: OTHER_ORG });
      expect(approve.status).toBe(403);
      expect(approve.body.code).toBe('ORG_MISMATCH');
      expect((await decide(id, 'other-org-hr', 'reject', { orgId: OTHER_ORG })).status).toBe(403);
      expect((await LeaveRequest.findById(id)).status).toBe('pending');
    });

    test('an older pending request with no approver at all shows in the HR queue (query-time, no migration)', async () => {
      const [startDate] = DATES.loner.map(weekday);
      const { insertedId } = await LeaveRequest.collection.insertOne({
        userId: 'sub-loner', userEmail: 'loner@example.com', userName: PEOPLE.loner, organizationId: ORG,
        leaveType: 'annual', startDate: new Date(startDate), endDate: new Date(startDate), numberOfDays: 1,
        status: 'pending', assignedApprover: null, auditLog: [], createdAt: new Date(), updatedAt: new Date(),
      });
      expect(await queueIds('central-hr')).toContain(String(insertedId));
    });
  });

  describe('review fixes: Leave excluded by Identity, idempotency, decision races, email scoping', () => {
    const emailService = require('../services/emailService');
    const persistence = require('../services/leaveRequestPersistence');
    const approve = (id, user, body = {}) => request(app)
      .post(`/api/leave-requests/${id}/approve`).set('x-test-user', user).send({ comment: 'ok', ...body });
    const reject = (id, user) => request(app)
      .post(`/api/leave-requests/${id}/reject`).set('x-test-user', user).send({ reason: 'Coverage needed' });
    const view = (id, user) => request(app).get(`/api/leave-requests/${id}`).set('x-test-user', user);

    // A pending request with its reservation, without going through the create
    // route (keeps these tests clear of the 10/hour create limiter).
    async function seedPending(key, approvalRoute) {
      const [startDate] = DATES[key].map(weekday);
      const balance = await LeaveBalance.findOrCreate(`sub-${key}`, `${key}@example.com`, PEOPLE[key], ORG, NEXT_YEAR);
      balance.reserveBalance('annual', 1);
      await balance.save();
      const created = await LeaveRequest.create({
        userId: `sub-${key}`, userEmail: `${key}@example.com`, userName: PEOPLE[key], organizationId: ORG,
        organizationName: 'SS6 Org', leaveType: 'annual', leaveTypeName: 'Annual', startDate: new Date(startDate),
        endDate: new Date(startDate), numberOfDays: 1, status: 'pending', approvalRoute,
      });
      return String(created._id);
    }
    async function annual(key) {
      const balance = await LeaveBalance.findOne({ userId: `sub-${key}`, organizationId: ORG, year: NEXT_YEAR });
      const entitlement = balance.getEntitlement('annual');
      return { used: Number(entitlement.used), pending: Number(entitlement.pending) };
    }

    beforeAll(() => {
      // H-1: hr_manager with members.manage whose Identity app access excludes
      // Leave in this organization: the matrix exists but has no Leave key.
      users.set('leave-excluded-hr', testUser('hr', {
        identityPermissions: ['members.view', 'members.manage'],
        authorization: {
          permissionsByApp: { identity: ['members.view', 'members.manage'], 'payroll-management': ['payrollrun:view'] },
          permissionScopesByApp: {},
        },
      }));
      const twoOrgs = testUser('mob');
      users.set('mob-two-orgs', {
        ...twoOrgs,
        organizations: [...twoOrgs.organizations, { id: OTHER_ORG_ID, name: 'Other Org', role: 'staff' }],
      });
    });

    // Spies created by these tests only (the module-level emailService mocks stay).
    const spies = [];
    const spy = (object, method) => {
      const created = jest.spyOn(object, method);
      spies.push(created);
      return created;
    };
    afterEach(() => {
      while (spies.length > 0) spies.pop().mockRestore();
    });

    describe('H-1: a permission matrix without a Leave key is no Leave access', () => {
      test('the excluded hr_manager gets 403 on the queue, approve, reject and view', async () => {
        const id = await seedPending('loner', { rule: 'hr', approverId: null, label: 'HR' });
        expect((await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'leave-excluded-hr')).status).toBe(403);
        expect((await approve(id, 'leave-excluded-hr')).status).toBe(403);
        expect((await reject(id, 'leave-excluded-hr')).status).toBe(403);
        expect((await view(id, 'leave-excluded-hr')).status).toBe(403);
        expect((await request(app).get('/api/leave-requests/reporting-lines/no-line-manager').set('x-test-user', 'leave-excluded-hr')).status).toBe(403);
        expect((await LeaveRequest.findById(id)).status).toBe('pending');
      });
    });

    describe('GET /:id decision buttons follow the same rule', () => {
      test('HR with both permissions sees them; the others are refused', async () => {
        const id = await seedPending('loner', { rule: 'hr', approverId: null, label: 'HR' });
        expect((await view(id, 'central-hr')).body.permissions).toEqual({ canApprove: true, canReject: true });
        expect((await view(id, 'hr-without-approve-all')).status).toBe(403);
        expect((await view(id, 'other-org-hr')).status).toBe(403);
        expect((await view(id, 'lead-without-approve')).status).toBe(403);
      });
    });

    describe('H-2: idempotency keys', () => {
      test('an operator object is refused and never returns another request', async () => {
        const otherId = await seedPending('olu', { rule: 'department_head', approverId: 'sub-dee' });
        expect((await approve(otherId, 'dee', { idempotencyKey: 'approval-key-olu-0001' })).status).toBe(200);
        const id = await seedPending('loner', { rule: 'hr', approverId: null, label: 'HR' });
        for (const idempotencyKey of [{ $ne: null }, { $gt: '' }, ['approval-key-olu-0001'], 12345678, 'short', 'x'.repeat(129)]) {
          const response = await approve(id, 'central-hr', { idempotencyKey });
          expect(response.status).toBe(400);
          expect(response.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
          expect(JSON.stringify(response.body)).not.toContain(otherId);
        }
        expect((await LeaveRequest.findById(id)).status).toBe('pending');
      });

      test('a key from another request is not replayed as "Already approved"', async () => {
        const first = await seedPending('olu', { rule: 'department_head', approverId: 'sub-dee' });
        expect((await approve(first, 'dee', { idempotencyKey: 'approval-key-replay-01' })).status).toBe(200);
        const second = await seedPending('loner', { rule: 'hr', approverId: null, label: 'HR' });
        const replay = await approve(second, 'central-hr', { idempotencyKey: 'approval-key-replay-01' });
        expect(replay.body.message).not.toBe('Already approved');
        expect(JSON.stringify(replay.body)).not.toContain(first);
        expect(replay.status).toBe(409);
        expect(replay.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
        expect((await LeaveRequest.findById(second)).status).toBe('pending');
        expect(await annual('loner')).toEqual({ used: 0, pending: 1 });
      });

      test('the same approver retrying the same key on the same request gets the stored result, charged once', async () => {
        const id = await seedPending('loner', { rule: 'hr', approverId: null, label: 'HR' });
        expect((await approve(id, 'central-hr', { idempotencyKey: 'approval-key-retry-01' })).status).toBe(200);
        const retry = await approve(id, 'central-hr', { idempotencyKey: 'approval-key-retry-01' });
        expect(retry.status).toBe(200);
        expect(retry.body.message).toBe('Already approved');
        expect(retry.body.request._id).toBe(id);
        expect(await annual('loner')).toEqual({ used: 1, pending: 0 });
        // Another approver presenting that key is not served the stored result.
        const other = await approve(id, 'admin', { idempotencyKey: 'approval-key-retry-01' });
        expect(other.status).toBe(400);
        expect(other.body.code).toBe('INVALID_STATUS');
      });
    });

    describe('M-1: only one decision wins, and the balance changes once', () => {
      const forceStandalone = () => spy(persistence, 'runWithTransactionFallback')
        .mockImplementation(async (operation) => ({ mode: 'standalone', result: await operation(null) }));

      test.each([['replica-set transaction', false], ['standalone MongoDB', true]])('approve vs approve (%s)', async (_label, standalone) => {
        if (standalone) forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        const responses = await Promise.all([approve(id, 'eng'), approve(id, 'central-hr')]);
        const statuses = responses.map((response) => response.status).sort();
        expect(statuses.filter((status) => status === 200)).toHaveLength(1);
        expect(statuses.filter((status) => status !== 200).every((status) => [400, 409].includes(status))).toBe(true);
        expect(await annual('plat')).toEqual({ used: 1, pending: 0 });
        const stored = await LeaveRequest.findById(id).lean();
        expect(stored.status).toBe('approved');
        expect(stored.auditLog.filter((entry) => entry.action === 'approved')).toHaveLength(1);
      });

      test.each([['replica-set transaction', false], ['standalone MongoDB', true]])('approve vs reject (%s)', async (_label, standalone) => {
        if (standalone) forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        const [approved, rejected] = await Promise.all([approve(id, 'eng'), reject(id, 'central-hr')]);
        expect([approved.status, rejected.status].filter((status) => status === 200)).toHaveLength(1);
        const stored = await LeaveRequest.findById(id).lean();
        const balance = await annual('plat');
        if (approved.status === 200) {
          expect(stored.status).toBe('approved');
          expect(stored.rejectedBy?.userId).toBeUndefined();
          expect(balance).toEqual({ used: 1, pending: 0 });
        } else {
          expect(stored.status).toBe('rejected');
          expect(stored.approvedBy?.userId).toBeUndefined();
          expect(balance).toEqual({ used: 0, pending: 0 });
        }
      });

      const cancel = (id, user) => request(app)
        .delete(`/api/leave-requests/${id}`).set('x-test-user', user).send({ reason: 'Plans changed' });

      test.each([['replica-set transaction', false], ['standalone MongoDB', true]])('requester cancel vs approve (%s): one wins, balance consistent', async (_label, standalone) => {
        if (standalone) forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        const [cancelled, approved] = await Promise.all([cancel(id, 'plat'), approve(id, 'eng')]);
        expect([cancelled.status, approved.status].filter((status) => status === 200)).toHaveLength(1);
        const stored = await LeaveRequest.findById(id).lean();
        const balance = await annual('plat');
        if (approved.status === 200) {
          expect(stored.status).toBe('approved');
          expect(stored.cancelledBy?.userId).toBeUndefined();
          expect(balance).toEqual({ used: 1, pending: 0 });
        } else {
          expect(stored.status).toBe('cancelled');
          expect(stored.approvedBy?.userId).toBeUndefined();
          expect(balance).toEqual({ used: 0, pending: 0 });
        }
      });

      test('cancel after approval wins only against that same approval, and restores the days once (standalone)', async () => {
        forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        expect((await approve(id, 'eng')).status).toBe(200);
        expect(await annual('plat')).toEqual({ used: 1, pending: 0 });
        const responses = await Promise.all([cancel(id, 'plat'), cancel(id, 'plat')]);
        expect(responses.filter((response) => response.status === 200)).toHaveLength(1);
        expect((await LeaveRequest.findById(id)).status).toBe('cancelled');
        expect(await annual('plat')).toEqual({ used: 0, pending: 0 });
      });

      test('N-L2: a decision computed from a stale charge is refused (numberOfDays changed in between)', async () => {
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        const original = LeaveRequest.findById.bind(LeaveRequest);
        // The approver loads the request; a holiday correction then commits before the claim.
        spy(LeaveRequest, 'findById').mockImplementationOnce((...args) => {
          const query = original(...args);
          return query.then(async (doc) => {
            await LeaveRequest.collection.updateOne({ _id: doc._id }, { $set: { numberOfDays: 0.5 } });
            return doc;
          });
        });
        const response = await approve(id, 'eng');
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('ALREADY_DECIDED');
        const stored = await LeaveRequest.findById(id).lean();
        expect(stored.status).toBe('pending');
        expect(await annual('plat')).toEqual({ used: 0, pending: 1 });
      });

      test('N-L3: a transient transaction error leaves the request as it was and says try again (503), not "already decided"', async () => {
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        spy(persistence, 'runWithTransactionFallback').mockImplementation(async () => {
          const error = new Error('not primary (test)');
          error.errorLabels = ['TransientTransactionError'];
          throw error;
        });
        const response = await approve(id, 'eng');
        expect(response.status).toBe(503);
        expect(response.body.code).toBe('TRY_AGAIN');
        expect((await LeaveRequest.findById(id)).status).toBe('pending');
      });

      test('N-L1: standalone, balance and undo both fail: the disagreement is logged at error level', async () => {
        forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        await LeaveBalance.deleteMany({ userId: 'sub-plat' });
        spy(LeaveRequest, 'updateOne').mockRejectedValue(new Error('connection lost (test)'));
        const consoleError = spy(console, 'error').mockImplementation(() => {});
        const response = await approve(id, 'eng');
        expect(response.status).toBe(404);
        const logged = consoleError.mock.calls.map((args) => String(args[0]));
        expect(logged.some((line) => line.includes(id) && line.includes('request and balance disagree'))).toBe(true);
        expect(JSON.stringify(consoleError.mock.calls)).not.toContain('@example.com');
      });

      test('standalone: when the balance write fails, the claim is undone and the request stays pending', async () => {
        forceStandalone();
        const id = await seedPending('plat', { rule: 'parent_team_manager', approverId: 'sub-eng' });
        await LeaveBalance.deleteMany({ userId: 'sub-plat' });
        const response = await approve(id, 'eng');
        expect(response.status).toBe(404);
        const stored = await LeaveRequest.findById(id).lean();
        expect(stored.status).toBe('pending');
        expect(stored.approvedBy?.userId).toBeUndefined();
        expect(stored.auditLog.filter((entry) => entry.action === 'approved')).toHaveLength(0);
      });
    });

    describe('HR email scoping and Identity outages', () => {
      beforeEach(() => emailService.sendLeaveRequestSubmittedToRecipient.mockClear());

      test('a requester in two organizations: only the selected organization\'s HR is emailed', async () => {
        const created = await request(app).post('/api/leave-requests').set('x-test-user', 'mob-two-orgs').send({
          leaveType: 'annual', startDate: weekday(DATES.mob[0]), endDate: weekday(DATES.mob[1]), reason: 'Two orgs',
        });
        expect(created.status).toBe(201);
        const emailed = emailService.sendLeaveRequestSubmittedToRecipient.mock.calls.map(([, recipient]) => recipient.userEmail);
        expect(emailed).toContain('hr@example.com');
        expect(emailed).not.toContain('otherhr@example.com');
        expect(reconcileOrgIds.length).toBeGreaterThan(0);
        expect(new Set(reconcileOrgIds)).toEqual(new Set([ORG]));
      });

      test('Identity down: the request is saved and in the HR queue, and the missing HR email is logged as an error', async () => {
        identityDown = true;
        const consoleError = spy(console, 'error').mockImplementation(() => {});
        spy(console, 'warn').mockImplementation(() => {});
        const created = await submit('ceo');
        expect(created.status).toBe(201);
        expect(created.body.request.approvalRoute.rule).toBe('hr');
        expect(emailService.sendLeaveRequestSubmittedToRecipient.mock.calls.map(([, recipient]) => recipient.userEmail))
          .not.toContain('hr@example.com');
        const logged = consoleError.mock.calls.map((args) => String(args[0]));
        expect(logged.some((line) => line.includes(created.body.request._id) && line.includes('no HR recipient'))).toBe(true);
        expect(logged.join(' ')).not.toContain('@example.com');
        identityDown = false;
        const queue = await request(app).get('/api/leave-requests/approvals').set('x-test-user', 'central-hr');
        expect(queue.body.requests.map((item) => item._id)).toContain(created.body.request._id);
      });
    });
  });

  describe('employees with no line manager (HR only)', () => {
    const path = '/api/leave-requests/reporting-lines/no-line-manager';

    test('HR sees each employee without a line manager with a fix instruction', async () => {
      const response = await request(app).get(path).set('x-test-user', 'hr');
      expect(response.status).toBe(200);
      const ids = response.body.employees.map((row) => row.userId).sort();
      expect(ids).toEqual(['sub-ceo', 'sub-dee', 'sub-eng', 'sub-lead', 'sub-loner', 'sub-mob', 'sub-olu', 'sub-plat', 'sub-sid'].sort());
      const plat = response.body.employees.find((row) => row.userId === 'sub-plat');
      expect(plat).toMatchObject({
        reason: 'team_has_no_line_manager',
        currentRoute: { rule: 'parent_team_manager', approverName: 'Engineering Head' },
      });
      expect(plat.fixInstruction).toMatch(/Seemplify Identity/);
    });

    test('organization admins can see it too', async () => {
      const response = await request(app).get(path).set('x-test-user', 'admin');
      expect(response.status).toBe(200);
    });

    test('ordinary employees are refused server-side', async () => {
      const response = await request(app).get(path).set('x-test-user', 'dev');
      expect(response.status).toBe(403);
    });

    test('a line manager is refused server-side', async () => {
      const response = await request(app).get(path).set('x-test-user', 'lead');
      expect(response.status).toBe(403);
    });

    test('a team-scoped Identity permission is not enough', async () => {
      const response = await request(app).get(path).set('x-test-user', 'team-scoped-viewer');
      expect(response.status).toBe(403);
    });
  });
});
