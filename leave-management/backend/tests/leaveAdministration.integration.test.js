const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const leaveBalanceRoutes = require('../routes/leaveBalances');
const leaveRequestRoutes = require('../routes/leaveRequests');
const leaveTypeRoutes = require('../routes/leaveTypes');
const { errorHandler } = require('../middleware/errorHandler');
const emailService = require('../services/emailService');
const {
  AuditLog,
  IntegrationDelivery,
  LeaveBalance,
  LeaveEntitlementAdjustment,
  LeavePolicy,
  LeaveRequest,
} = require('../models');

jest.setTimeout(120_000);

describe('leave administration API', () => {
  let replSet;
  let app;
  const originalFetch = global.fetch;

  test('parallel first sign-ins reuse one organization policy without overwriting administrator settings', async () => {
    const policies = await Promise.all(Array.from({length:12},()=>LeavePolicy.findOrCreate('incident-race','Race test')));
    expect(new Set(policies.map(p=>String(p._id))).size).toBe(1);
    expect(await LeavePolicy.countDocuments({organizationId:'incident-race'})).toBe(1);
    await LeavePolicy.updateOne({organizationId:'incident-race'},{$set:{annualLeaveDays:27}});
    expect((await LeavePolicy.findOrCreate('incident-race','Changed name')).annualLeaveDays).toBe(27);
  });

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.LEAVE_IDP_SERVICE_SECRET = 'integration-secret';
    process.env.IDP_INTERNAL_API_URL = 'http://idp.test';
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    await mongoose.connect(replSet.getUri());
    await Promise.all([
      AuditLog.init(),
      LeaveBalance.init(),
      LeaveEntitlementAdjustment.init(),
      LeavePolicy.init(),
      LeaveRequest.init(),
    ]);

    global.fetch = jest.fn(async (_url, options) => {
      const { organizationId } = JSON.parse(options.body);
      const memberships = organizationId === 'org-a'
        ? [
          { userId: 'account-a', idpSubject: 'employee-a', name: 'Employee A', email: 'a@example.com', role: 'staff', status: 'active', teamIds: ['team-a'] },
          { userId: 'account-x', idpSubject: 'employee-x', name: 'Employee X', email: 'x@example.com', role: 'staff', status: 'active', teamIds: ['team-a'] },
        ]
        : [{ userId: 'account-b', idpSubject: 'employee-b', name: 'Employee B', email: 'b@example.com', role: 'staff', status: 'active', teamIds: ['team-b'] }];
      return { ok: true, json: async () => ({ schemaVersion: '1.0', organizationId, memberships }) };
    });

    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const organizationId = String(req.get('x-test-organization') || 'org-a');
      const employeeRequest = req.get('x-test-user') === 'employee';
      const adminId = String(req.get('x-test-admin-id') || `admin-${organizationId}`);
      const testUser = {
        id: employeeRequest ? 'employee-a' : adminId,
        name: employeeRequest ? 'Employee A' : `Admin ${organizationId}`,
        email: employeeRequest ? 'a@example.com' : `admin-${organizationId}@example.com`,
        organizations: [{ id: organizationId, name: organizationId, role: employeeRequest ? 'staff' : 'admin', appPermissions: { 'leave-management': employeeRequest ? ['request_leave'] : ['*'] } }],
        // Mirrors the IdP team claim: `role` is the requester's own team role.
        teams: req.get('x-test-team-role') ? [{
          id: 'team-a', name: 'Operations', organizationId, role: req.get('x-test-team-role'),
          isManager: false, managerId: 'manager-a', managerName: 'Manager A', hierarchyPath: [],
        }] : [],
        currentOrganization: { id: organizationId, name: organizationId },
      };
      req.session = { currentOrganizationId: organizationId, user: testUser };
      req.user = testUser;
      next();
    });
    app.use('/api/leave-types', leaveTypeRoutes);
    app.use('/api/leave-balances', leaveBalanceRoutes);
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
    await Promise.all([
      LeavePolicy.findOrCreate('org-a', 'Organization A'),
      LeavePolicy.findOrCreate('org-b', 'Organization B'),
    ]);
  });

  test('creates a custom type only in the active tenant and records an audit event', async () => {
    const response = await request(app)
      .post('/api/leave-types')
      .set('x-test-organization', 'org-a')
      .send({ name: 'Study Leave', defaultDays: 80, maxConsecutiveDays: 60, paid: true, requiresApproval: true });

    expect(response.status).toBe(201);
    expect(response.body.leaveType).toMatchObject({
      key: 'study-leave',
      name: 'Study Leave',
      defaultDays: 80,
      maxConsecutiveDays: 60,
      effectiveMaxConsecutiveDays: 60,
    });
    const [policyA, policyB, logs] = await Promise.all([
      LeavePolicy.findOne({ organizationId: 'org-a' }),
      LeavePolicy.findOne({ organizationId: 'org-b' }),
      AuditLog.find({ organizationId: 'org-a', action: 'leave_type_created' }),
    ]);
    expect(policyA.leaveTypes.some((item) => item.key === 'study-leave')).toBe(true);
    expect(policyB.leaveTypes.some((item) => item.key === 'study-leave')).toBe(false);
    expect(logs).toHaveLength(1);
  });

  test('adds, deducts, and resets an entitlement with employee-visible immutable audit history', async () => {
    await request(app)
      .post('/api/leave-types')
      .set('x-test-organization', 'org-a')
      .send({ name: 'Study Leave', defaultDays: 8, paid: true });

    const response = await request(app)
      .patch('/api/leave-balances/user/employee-a/entitlements/study-leave')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026, operation: 'add', delta: 2, reason: 'Approved examination period', expectedVersion: 0 });

    expect(response.status).toBe(200);
    const entitlement = response.body.balance.entitlements.find((item) => item.leaveTypeKey === 'study-leave');
    expect(entitlement).toMatchObject({ total: 10, policyDefault: 8, source: 'override' });
    const deductResponse = await request(app)
      .patch('/api/leave-balances/user/employee-a/entitlements/study-leave')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026, operation: 'deduct', delta: -1, reason: 'Corrected allocation', expectedVersion: 1 });
    expect(deductResponse.status).toBe(200);
    expect(deductResponse.body.balance.entitlements.find((item) => item.leaveTypeKey === 'study-leave').total).toBe(9);

    const resetResponse = await request(app)
      .patch('/api/leave-balances/user/employee-a/entitlements/study-leave')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026, operation: 'reset', resetToPolicy: true, reason: 'Return to standard policy', expectedVersion: 2 });
    expect(resetResponse.status).toBe(200);
    expect(resetResponse.body.balance.entitlements.find((item) => item.leaveTypeKey === 'study-leave')).toMatchObject({
      total: 8, source: 'policy', policyDefault: 8,
    });

    const employeeHistory = await request(app)
      .get('/api/leave-balances/me/history?year=2026')
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');
    expect(employeeHistory.status).toBe(200);
    expect(employeeHistory.body.adjustments.map((item) => item.operation)).toEqual(['reset', 'deduct', 'add']);

    const [balance, adjustments, logs] = await Promise.all([
      LeaveBalance.findOne({ organizationId: 'org-a', userId: 'employee-a', year: 2026 }),
      LeaveEntitlementAdjustment.find({ organizationId: 'org-a', userId: 'employee-a' }).sort({ _id: 1 }),
      AuditLog.find({ organizationId: 'org-a', action: 'leave_entitlement_adjusted' }).sort({ _id: 1 }),
    ]);
    expect(balance.getEntitlement('study-leave')).toMatchObject({ total: 8, source: 'policy' });
    expect(adjustments).toHaveLength(3);
    expect(adjustments.map((item) => item.operation)).toEqual(['add', 'deduct', 'reset']);
    expect(adjustments[0]).toMatchObject({ previousTotal: 8, newTotal: 10, delta: 2, reason: 'Approved examination period' });
    expect(logs).toHaveLength(3);
    expect(logs.map((item) => item.metadata.operation)).toEqual(['add', 'deduct', 'reset']);
    expect(logs[0].metadata.targetUserId).toBe('employee-a');
  });

  test('repeats entitlement transactions without sharing parallel session operations', async () => {
    const createTypeResponse = await request(app)
      .post('/api/leave-types')
      .set('x-test-organization', 'org-a')
      .send({ name: 'Repeated Study Leave', defaultDays: 8, paid: true });
    expect(createTypeResponse.status).toBe(201);

    for (let round = 0; round < 5; round += 1) {
      const startingVersion = round * 3;
      const addResponse = await request(app)
        .patch('/api/leave-balances/user/employee-a/entitlements/repeated-study-leave')
        .set('x-test-organization', 'org-a')
        .set('x-test-admin-id', `transaction-regression-${round + 1}`)
        .send({
          year: 2026,
          operation: 'add',
          delta: 2,
          reason: `Repeated transaction round ${round + 1}`,
          expectedVersion: startingVersion,
        });
      expect(addResponse.status).toBe(200);

      const deductResponse = await request(app)
        .patch('/api/leave-balances/user/employee-a/entitlements/repeated-study-leave')
        .set('x-test-organization', 'org-a')
        .set('x-test-admin-id', `transaction-regression-${round + 1}`)
        .send({
          year: 2026,
          operation: 'deduct',
          delta: -1,
          reason: `Repeated correction round ${round + 1}`,
          expectedVersion: startingVersion + 1,
        });
      expect(deductResponse.status).toBe(200);

      const resetResponse = await request(app)
        .patch('/api/leave-balances/user/employee-a/entitlements/repeated-study-leave')
        .set('x-test-organization', 'org-a')
        .set('x-test-admin-id', `transaction-regression-${round + 1}`)
        .send({
          year: 2026,
          operation: 'reset',
          resetToPolicy: true,
          reason: `Repeated reset round ${round + 1}`,
          expectedVersion: startingVersion + 2,
        });
      expect(resetResponse.status).toBe(200);
      expect(resetResponse.body.balance.version).toBe(startingVersion + 3);
      expect(resetResponse.body.balance.entitlements.find(
        (item) => item.leaveTypeKey === 'repeated-study-leave',
      )).toMatchObject({ total: 8, source: 'policy', policyDefault: 8 });
    }

    const adjustments = await LeaveEntitlementAdjustment.find({
      organizationId: 'org-a',
      userId: 'employee-a',
      leaveTypeKey: 'repeated-study-leave',
    });
    expect(adjustments).toHaveLength(15);
  });

  test('records bulk balance initialization in the organization audit log', async () => {
    const response = await request(app)
      .post('/api/leave-balances/initialize')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026 });

    expect(response.status).toBe(200);
    expect(response.body.results).toMatchObject({ created: 2, existing: 0, errors: [] });
    const log = await AuditLog.findOne({ organizationId: 'org-a', action: 'leave_balances_initialized' });
    expect(log).toMatchObject({ performedBy: 'admin-org-a', resourceId: 'org-a:2026' });
    expect(log.metadata).toMatchObject({ year: 2026, created: 2, existing: 0 });
  });

  test('keeps the employee calendar private and exposes workforce coverage only to administrators', async () => {
    await LeaveRequest.create([
      {
        userId: 'employee-a', userEmail: 'a@example.com', userName: 'Employee A',
        organizationId: 'org-a', organizationName: 'Organization A', teamId: 'team-a', teamName: 'Operations',
        leaveType: 'annual', leaveTypeName: 'Annual Leave', startDate: '2026-08-10', endDate: '2026-08-12',
        numberOfDays: 3, status: 'approved',
      },
      {
        userId: 'employee-x', userEmail: 'x@example.com', userName: 'Employee X',
        organizationId: 'org-a', organizationName: 'Organization A', teamId: 'team-a', teamName: 'Operations',
        leaveType: 'sick', leaveTypeName: 'Sick Leave', startDate: '2026-08-11', endDate: '2026-08-11',
        numberOfDays: 1, status: 'pending',
      },
    ]);

    const personal = await request(app)
      .get('/api/leave-requests/calendar?startDate=2026-08-01&endDate=2026-08-31')
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');
    expect(personal.status).toBe(200);
    expect(personal.body.requests).toHaveLength(1);
    expect(personal.body.requests[0].userId).toBe('employee-a');

    const denied = await request(app)
      .get('/api/leave-requests/calendar/organization?startDate=2026-08-01&endDate=2026-08-31')
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');
    expect(denied.status).toBe(403);

    const management = await request(app)
      .get('/api/leave-requests/calendar/organization?startDate=2026-08-01&endDate=2026-08-31')
      .set('x-test-organization', 'org-a');
    expect(management.status).toBe(200);
    expect(management.body.requests).toHaveLength(2);
    expect(management.body.summary).toMatchObject({
      totalWorkforce: 2,
      peopleOnApprovedLeave: 1,
      workforcePercentOnLeaveInPeriod: 50,
      pendingRequests: 1,
      peakAwayCount: 1,
      peakAwayPercent: 50,
    });
  });

  // A Monday-to-Friday week at least 30 days ahead, so the create route never
  // rejects it as a past date whenever the suite runs.
  function futureWorkWeek() {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() + 30);
    while (start.getUTCDay() !== 1) start.setUTCDate(start.getUTCDate() + 1);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 4);
    const day = (date) => date.toISOString().slice(0, 10);
    return { startDate: day(start), endDate: day(end), year: start.getUTCFullYear() };
  }

  test('SS-15: a team lead can submit annual leave routed to their line manager', async () => {
    const week = futureWorkWeek();
    // The team's manager must be an active member in the Identity directory.
    const rosterFetch = global.fetch;
    global.fetch = jest.fn(async (url, options) => {
      const response = await rosterFetch(url, options);
      const snapshot = await response.json();
      snapshot.memberships.push({ userId: 'account-m', idpSubject: 'manager-a', name: 'Manager A', email: 'manager@example.com', role: 'staff', status: 'active', teamIds: ['team-a'] });
      return { ok: true, json: async () => snapshot };
    });
    let response;
    try {
      response = await request(app)
        .post('/api/leave-requests')
        .set('x-test-organization', 'org-a')
        .set('x-test-user', 'employee')
        .set('x-test-team-role', 'team_lead')
        .send({ leaveType: 'annual', startDate: week.startDate, endDate: week.endDate, reason: '' });
    } finally {
      global.fetch = rosterFetch;
    }

    expect(response.status).toBe(201);
    expect(response.body.request.assignedApprover).toMatchObject({
      userId: 'manager-a',
      assignmentType: 'line_manager',
    });
    const balance = await LeaveBalance.findOne({ organizationId: 'org-a', userId: 'employee-a', year: week.year });
    expect(balance.getEntitlement('annual').pending).toBe(response.body.request.numberOfDays);
  });

  test('SS-15: a failing attendance outbox write does not fail a stored auto-approved request', async () => {
    const week = futureWorkWeek();
    const typeResponse = await request(app)
      .post('/api/leave-types')
      .set('x-test-organization', 'org-a')
      .send({ name: 'Wellness Day', defaultDays: 10, paid: true, requiresApproval: false });
    expect(typeResponse.status).toBe(201);

    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const outboxWrite = jest.spyOn(IntegrationDelivery, 'findOneAndUpdate')
      .mockRejectedValue(new Error('outbox unavailable'));
    let response;
    try {
      response = await request(app)
        .post('/api/leave-requests')
        .set('x-test-organization', 'org-a')
        .set('x-test-user', 'employee')
        .send({ leaveType: 'wellness-day', startDate: week.startDate, endDate: week.endDate });
      expect(outboxWrite).toHaveBeenCalled();
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('attendance event failed'),
        expect.anything(),
      );
    } finally {
      outboxWrite.mockRestore();
      consoleError.mockRestore();
    }

    expect(response.status).toBe(201);
    expect(response.body.request.status).toBe('approved');
    const stored = await LeaveRequest.find({ organizationId: 'org-a', userId: 'employee-a' });
    expect(stored).toHaveLength(1);
    expect(stored[0].status).toBe('approved');
    const balance = await LeaveBalance.findOne({ organizationId: 'org-a', userId: 'employee-a', year: week.year });
    expect(balance.getEntitlement('wellness-day')).toMatchObject({
      pending: 0,
      used: stored[0].numberOfDays,
    });
  });

  test('SS-15: a failing post-save notification does not turn a stored request into an error', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const confirmation = jest.spyOn(emailService, 'sendLeaveRequestCreatedConfirmation')
      .mockRejectedValue(new Error('mail transport down'));
    try {
      const week = futureWorkWeek();
      const response = await request(app)
        .post('/api/leave-requests')
        .set('x-test-organization', 'org-a')
        .set('x-test-user', 'employee')
        .send({ leaveType: 'annual', startDate: week.startDate, endDate: week.endDate });

      expect(response.status).toBe(201);
      expect(await LeaveRequest.countDocuments({ organizationId: 'org-a', userId: 'employee-a' })).toBe(1);
      expect(confirmation).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('confirmation email failed'),
        expect.anything(),
      );
    } finally {
      confirmation.mockRestore();
      consoleError.mockRestore();
    }
  });

  test('rejects cross-organization targets and changes without a reason', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const crossTenant = await request(app)
      .patch('/api/leave-balances/user/employee-b/entitlements/annual')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026, delta: 2, reason: 'Should be denied' });
    expect(crossTenant.status).toBe(404);
    expect(crossTenant.body.code).toBe('MEMBER_NOT_FOUND');

    const missingReason = await request(app)
      .patch('/api/leave-balances/user/employee-a/entitlements/annual')
      .set('x-test-organization', 'org-a')
      .send({ year: 2026, delta: 2 });
    expect(missingReason.status).toBe(400);
    expect(missingReason.body.code).toBe('REASON_REQUIRED');
    expect(await LeaveEntitlementAdjustment.countDocuments()).toBe(0);
    consoleError.mockRestore();
  });
});
