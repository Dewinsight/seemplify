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
};

// Identity Team documents (manager = account holding the line_manager role).
const TEAMS = [
  { id: 'company', parent: null, manager: 'ceo', members: { ceo: 'line_manager', hr: 'member', staff: 'member' } },
  { id: 'engineering', parent: 'company', manager: 'eng', members: { eng: 'line_manager' } },
  { id: 'web', parent: 'engineering', manager: 'lead', members: { lead: 'line_manager', tl: 'team_lead', dev: 'member' } },
  { id: 'platform', parent: 'engineering', manager: null, members: { plat: 'member' } },
  { id: 'mobile', parent: 'platform', manager: null, members: { mob: 'member' } },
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
      teamIds: TEAMS.filter((team) => team.members[key]).map((team) => team.id),
    })),
    teams: TEAMS.map((team) => ({
      id: team.id,
      teamId: team.id,
      name: `${team.id} team`,
      parentTeamId: team.parent,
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

    global.fetch = jest.fn(async (url) => {
      if (!String(url).endsWith('/api/internal/v1/memberships/reconcile')) {
        throw new Error(`Unexpected fetch ${url}`);
      }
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

  describe('employees with no line manager (HR only)', () => {
    const path = '/api/leave-requests/reporting-lines/no-line-manager';

    test('HR sees each employee without a line manager with a fix instruction', async () => {
      const response = await request(app).get(path).set('x-test-user', 'hr');
      expect(response.status).toBe(200);
      const ids = response.body.employees.map((row) => row.userId).sort();
      expect(ids).toEqual(['sub-ceo', 'sub-eng', 'sub-lead', 'sub-loner', 'sub-mob', 'sub-plat'].sort());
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
