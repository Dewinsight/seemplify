const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const leaveBalanceRoutes = require('../routes/leaveBalances');
const leaveRequestRoutes = require('../routes/leaveRequests');
const leaveTypeRoutes = require('../routes/leaveTypes');
const { errorHandler } = require('../middleware/errorHandler');
const { createLeaveRequestLimiter } = require('../middleware/rateLimiter');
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
    // Each test starts with a fresh hourly create limit, like it starts with an empty database.
    createLeaveRequestLimiter.resetKey('employee-a-create-leave');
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

  test('previews the days a request would deduct, leaving out this tenant\'s yearly holidays', async () => {
    await LeavePolicy.updateOne({ organizationId: 'org-a' }, {
      $set: {
        timezone: 'Africa/Lagos',
        holidays: [
          { name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true },
          { name: 'Boxing Day', date: new Date('2025-12-26T00:00:00Z'), isRecurring: true },
        ],
      },
    });

    // Mon 21 - Fri 25 Dec 2026: Christmas falls on Friday, Boxing Day on Saturday
    const preview = await request(app)
      .get('/api/leave-requests/preview')
      .query({ startDate: '2026-12-21', endDate: '2026-12-25' })
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');

    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({
      numberOfDays: 4,
      excludedHolidays: [{ name: 'Christmas Day', date: '2026-12-25' }],
    });

    // Another organization's holidays are not applied
    const otherTenant = await request(app)
      .get('/api/leave-requests/preview')
      .query({ startDate: '2026-12-21', endDate: '2026-12-25' })
      .set('x-test-organization', 'org-b');

    expect(otherTenant.status).toBe(200);
    expect(otherTenant.body).toEqual({ numberOfDays: 5, excludedHolidays: [] });
  });

  test('lists requests charged for a holiday for this tenant only, and only for leave managers', async () => {
    const holidays = [{ name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true }];
    await LeavePolicy.updateMany({}, { $set: { timezone: 'Africa/Lagos', holidays } });
    const base = {
      userId: 'employee-a', userName: 'Employee A', userEmail: 'a@example.com',
      leaveType: 'annual', leaveTypeName: 'Annual Leave',
      startDate: new Date('2026-12-21T00:00:00Z'), endDate: new Date('2026-12-25T00:00:00Z'),
      reason: 'Holiday', timezone: 'Africa/Lagos',
    };
    await LeaveRequest.collection.insertMany([
      { ...base, organizationId: 'org-a', numberOfDays: 5, status: 'approved' },
      { ...base, organizationId: 'org-a', numberOfDays: 4, status: 'approved' },
      { ...base, organizationId: 'org-a', numberOfDays: 5, status: 'rejected' },
      { ...base, organizationId: 'org-b', numberOfDays: 5, status: 'approved' },
    ]);

    const response = await request(app)
      .get('/api/leave-requests/holiday-overcharges')
      .set('x-test-organization', 'org-a');

    expect(response.status).toBe(200);
    expect(response.body.totalOverchargedDays).toBe(1);
    expect(response.body.overcharges).toHaveLength(1);
    expect(response.body.overcharges[0]).toMatchObject({
      userName: 'Employee A',
      status: 'approved',
      chargedDays: 5,
      correctDays: 4,
      overchargedDays: 1,
      excludedHolidays: [{ name: 'Christmas Day', date: '2026-12-25' }],
    });

    const employee = await request(app)
      .get('/api/leave-requests/holiday-overcharges')
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee');
    expect(employee.status).toBe(403);
  });

  test('rejects a preview with missing or reversed dates', async () => {
    const missing = await request(app)
      .get('/api/leave-requests/preview')
      .query({ startDate: '2026-12-21' })
      .set('x-test-organization', 'org-a');
    expect(missing.status).toBe(400);

    const reversed = await request(app)
      .get('/api/leave-requests/preview')
      .query({ startDate: '2026-12-25', endDate: '2026-12-21' })
      .set('x-test-organization', 'org-a');
    expect(reversed.status).toBe(400);
  });
  describe('SS-3 review: range limit, recount at approval, holiday corrections', () => {
    const christmas = [{ name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true }];

    // A request saved before the fix: Mon 21 - Fri 25 Dec 2026 charged 5 days instead of 4.
    async function seedOverchargedRequest(status) {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { timezone: 'Africa/Lagos', holidays: christmas } });
      const balance = await LeaveBalance.findOrCreate('employee-a', 'a@example.com', 'Employee A', 'org-a', 2026);
      const annual = balance.getEntitlement('annual');
      if (status === 'pending') annual.pending += 5; else annual.used += 5;
      await balance.save();
      const inserted = await LeaveRequest.collection.insertOne({
        organizationId: 'org-a', userId: 'employee-a', userName: 'Employee A', userEmail: 'a@example.com',
        leaveType: 'annual', leaveTypeName: 'Annual Leave', reason: 'Family visit', timezone: 'Africa/Lagos',
        startDate: new Date('2026-12-21T00:00:00Z'), endDate: new Date('2026-12-25T00:00:00Z'),
        numberOfDays: 5, status, auditLog: [], createdAt: new Date(), updatedAt: new Date(),
      });
      return String(inserted.insertedId);
    }
    const annualBalance = async () => (await LeaveBalance.findOne({ organizationId: 'org-a', userId: 'employee-a', year: 2026 }))
      .getEntitlement('annual');

    test('rejects a preview or a request spanning more than 366 days, before counting', async () => {
      const preview = await request(app).get('/api/leave-requests/preview')
        .query({ startDate: '1000-01-01', endDate: '9999-12-31' })
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(preview.status).toBe(400);
      expect(preview.body.code).toBe('RANGE_TOO_LONG');

      const create = await request(app).post('/api/leave-requests')
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee')
        .send({ leaveType: 'annual', startDate: '2099-01-01', endDate: '2101-01-01' });
      expect(create.status).toBe(400);
      expect(create.body.code).toBe('RANGE_TOO_LONG');
    });

    test('approving a pending request recounts its days and fixes the balance', async () => {
      const id = await seedOverchargedRequest('pending');
      const approve = await request(app).post(`/api/leave-requests/${id}/approve`)
        .set('x-test-organization', 'org-a').send({ comment: 'Approved' });
      expect(approve.status).toBe(200);

      const saved = await LeaveRequest.findById(id);
      expect(saved.numberOfDays).toBe(4);
      const annual = await annualBalance();
      expect(annual.used).toBe(4);
      expect(annual.pending).toBe(0);
    });

    test('correcting an approved request gives the days back once and clears it from the list', async () => {
      const id = await seedOverchargedRequest('approved');
      const listed = await request(app).get('/api/leave-requests/holiday-overcharges').query({ year: 2026 }).set('x-test-organization', 'org-a');
      expect(listed.body.overcharges.map((item) => item.requestId)).toEqual([id]);

      const correct = await request(app).post(`/api/leave-requests/${id}/holiday-correction`).set('x-test-organization', 'org-a');
      expect(correct.status).toBe(200);
      expect(correct.body).toMatchObject({ previousDays: 5, numberOfDays: 4, daysReturned: 1 });
      expect((await annualBalance()).used).toBe(4);

      const again = await request(app).post(`/api/leave-requests/${id}/holiday-correction`).set('x-test-organization', 'org-a');
      expect(again.status).toBe(409);
      expect((await annualBalance()).used).toBe(4);

      const after = await request(app).get('/api/leave-requests/holiday-overcharges').query({ year: 2026 }).set('x-test-organization', 'org-a');
      expect(after.body.overcharges).toEqual([]);
      const audit = await AuditLog.findOne({ organizationId: 'org-a', action: 'leave_request_updated', resourceId: id });
      expect(audit?.details).toMatch(/5 to 4/);
    });

    test('correcting is for leave managers only', async () => {
      const id = await seedOverchargedRequest('approved');
      const employee = await request(app).post(`/api/leave-requests/${id}/holiday-correction`)
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(employee.status).toBe(403);
    });

    test('lists holiday overcharges for one year at a time', async () => {
      await seedOverchargedRequest('approved');
      const other = await request(app).get('/api/leave-requests/holiday-overcharges').query({ year: 2025 }).set('x-test-organization', 'org-a');
      expect(other.status).toBe(200);
      expect(other.body.overcharges).toEqual([]);
    });
  });
  describe('SS-3 review 2: approval rule, long stored ranges, concurrent corrections', () => {
    async function seedRequest({ status = 'pending', days = 5, start = '2026-12-21', end = '2026-12-25', holidays = [] } = {}) {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { timezone: 'Africa/Lagos', holidays } });
      const balance = await LeaveBalance.findOrCreate('employee-a', 'a@example.com', 'Employee A', 'org-a', new Date(start).getUTCFullYear());
      const annual = balance.getEntitlement('annual');
      if (status === 'pending') annual.pending += days; else annual.used += days;
      await balance.save();
      const inserted = await LeaveRequest.collection.insertOne({
        organizationId: 'org-a', userId: 'employee-a', userName: 'Employee A', userEmail: 'a@example.com',
        leaveType: 'annual', leaveTypeName: 'Annual Leave', reason: 'Trip', timezone: 'Africa/Lagos',
        startDate: new Date(`${start}T00:00:00Z`), endDate: new Date(`${end}T00:00:00Z`),
        numberOfDays: days, status, auditLog: [], createdAt: new Date(), updatedAt: new Date(),
      });
      return String(inserted.insertedId);
    }
    const christmas = [{ name: 'Christmas Day', date: new Date('2025-12-25T00:00:00Z'), isRecurring: true }];

    test('approval does not lower a charge for a non-holiday reason (working days changed)', async () => {
      const id = await seedRequest({ days: 5, start: '2026-12-14', end: '2026-12-18' }); // Mon-Fri, no holiday
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { workingDays: [1, 2, 3, 4] } });
      const approve = await request(app).post(`/api/leave-requests/${id}/approve`).set('x-test-organization', 'org-a').send({ comment: 'ok' });
      expect(approve.status).toBe(200);
      expect((await LeaveRequest.findById(id)).numberOfDays).toBe(5);
    });

    test('a stored request longer than 366 days does not break the list or its approval', async () => {
      const id = await seedRequest({ days: 300, start: '2026-01-05', end: '2027-03-01', holidays: christmas });
      const list = await request(app).get('/api/leave-requests/holiday-overcharges').query({ year: 2026 }).set('x-test-organization', 'org-a');
      expect(list.status).toBe(200);
      const approve = await request(app).post(`/api/leave-requests/${id}/approve`).set('x-test-organization', 'org-a').send({ comment: 'ok' });
      expect(approve.status).not.toBe(500);
    });

    test('a write conflict on Correct returns 409, not 500', async () => {
      const id = await seedRequest({ status: 'approved', holidays: christmas });
      const conflict = Object.assign(new Error('WriteConflict'), { code: 112, codeName: 'WriteConflict', errorLabels: ['TransientTransactionError'] });
      jest.spyOn(LeaveBalance.prototype, 'save').mockRejectedValueOnce(conflict);
      const correct = await request(app).post(`/api/leave-requests/${id}/holiday-correction`).set('x-test-organization', 'org-a');
      expect(correct.status).toBe(409);
      expect((await LeaveRequest.findById(id)).numberOfDays).toBe(5);
    });

    test('without transactions, a failed balance save leaves the request unchanged', async () => {
      const id = await seedRequest({ status: 'approved', holidays: christmas });
      jest.spyOn(mongoose, 'startSession').mockResolvedValueOnce({
        startTransaction() { throw Object.assign(new Error('Transaction numbers are only allowed on a replica set member or mongos'), { code: 20 }); },
        inTransaction: () => false, abortTransaction: async () => {}, endSession: async () => {},
      });
      jest.spyOn(LeaveBalance.prototype, 'save').mockRejectedValueOnce(new Error('disk full'));
      const correct = await request(app).post(`/api/leave-requests/${id}/holiday-correction`).set('x-test-organization', 'org-a');
      expect(correct.status).toBe(500);
      const saved = await LeaveRequest.findById(id);
      expect(saved.numberOfDays).toBe(5);
      expect(saved.auditLog.some((entry) => /Holiday correction/.test(entry.details || ''))).toBe(false);
    });
  });

  describe('SS-5: relievers on leave requests', () => {
    const emailService = require('../services/emailService');
    let assigned;
    let updated;

    beforeEach(() => {
      assigned = jest.spyOn(emailService, 'sendRelieverAssigned').mockResolvedValue({ success: true });
      updated = jest.spyOn(emailService, 'sendRelieverUpdate').mockResolvedValue({ success: true });
    });
    afterEach(() => jest.restoreAllMocks());

    const requestLeave = (body) => request(app)
      .post('/api/leave-requests')
      .set('x-test-organization', 'org-a')
      .set('x-test-user', 'employee')
      .send({ leaveType: 'annual', startDate: '2099-03-02', endDate: '2099-03-04', ...body });

    test('lists colleagues by name only, without the employee themself', async () => {
      const response = await request(app).get('/api/leave-requests/relievers')
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ requirement: 'optional', colleagues: [{ userId: 'employee-x', name: 'Employee X' }] });
    });

    test('saves the reliever and handover note, and emails the reliever', async () => {
      const response = await requestLeave({ relieverUserId: 'employee-x', handoverNote: 'Client calls on Tuesday' });
      expect(response.status).toBe(201);
      expect(response.body.request.reliever).toEqual({ userId: 'employee-x', userName: 'Employee X', userEmail: 'x@example.com' });
      expect(response.body.request.handoverNote).toBe('Client calls on Tuesday');
      expect(assigned).toHaveBeenCalledTimes(1);
      expect(assigned.mock.calls[0][0].userName).toBe('Employee A');
    });

    test('rejects a reliever who is not an active colleague, or the employee themself', async () => {
      expect((await requestLeave({ relieverUserId: 'employee-b' })).body.code).toBe('RELIEVER_INVALID');
      expect((await requestLeave({ relieverUserId: 'employee-a' })).body.code).toBe('RELIEVER_INVALID');
      expect(assigned).not.toHaveBeenCalled();
    });

    test('requires a reliever when HR makes it required, and ignores it when HR turns it off', async () => {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { relieverRequirement: 'required' } });
      const missing = await requestLeave({});
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('RELIEVER_REQUIRED');

      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { relieverRequirement: 'off' } });
      const off = await requestLeave({ relieverUserId: 'employee-x', handoverNote: 'ignored' });
      expect(off.status).toBe(201);
      expect(off.body.request.reliever?.userId).toBeUndefined();
      expect(off.body.request.handoverNote).toBeUndefined();
      expect(assigned).not.toHaveBeenCalled();
    });

    test('tells the reliever when the leave is approved or cancelled', async () => {
      const first = await requestLeave({ relieverUserId: 'employee-x' });
      const approve = await request(app).post(`/api/leave-requests/${first.body.request._id}/approve`)
        .set('x-test-organization', 'org-a').send({ comment: 'Approved' });
      expect(approve.status).toBe(200);
      expect(updated).toHaveBeenLastCalledWith(expect.anything(), 'approved');

      const second = await requestLeave({ relieverUserId: 'employee-x', startDate: '2099-04-06', endDate: '2099-04-07' });
      const cancel = await request(app).delete(`/api/leave-requests/${second.body.request._id}`)
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee').send({ reason: 'Plans changed' });
      expect(cancel.status).toBe(200);
      expect(updated).toHaveBeenLastCalledWith(expect.anything(), 'cancelled');
    });

    test('shows whether the reliever is on leave during the dates, without leave details', async () => {
      await LeaveRequest.collection.insertOne({
        organizationId: 'org-a', userId: 'employee-x', userName: 'Employee X', userEmail: 'x@example.com',
        leaveType: 'sick', reason: 'Private', startDate: new Date('2099-03-03T00:00:00Z'), endDate: new Date('2099-03-05T00:00:00Z'),
        numberOfDays: 3, status: 'approved',
      });
      const busy = await request(app).get('/api/leave-requests/relievers/employee-x/leave')
        .query({ startDate: '2099-03-02', endDate: '2099-03-04' })
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(busy.status).toBe(200);
      expect(busy.body).toEqual({ onLeave: true });

      const free = await request(app).get('/api/leave-requests/relievers/employee-x/leave')
        .query({ startDate: '2099-03-09', endDate: '2099-03-10' })
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(free.body).toEqual({ onLeave: false });
    });
  });
  describe('SS-5 self-review: privacy, Identity unavailable, no colleagues', () => {
    afterEach(() => jest.restoreAllMocks());

    test('the reliever check says only yes or no, never the colleague\'s leave dates', async () => {
      await LeaveRequest.collection.insertOne({
        organizationId: 'org-a', userId: 'employee-x', userName: 'Employee X', userEmail: 'x@example.com',
        leaveType: 'sick', reason: 'Private', startDate: new Date('2099-03-03T00:00:00Z'), endDate: new Date('2099-03-05T00:00:00Z'),
        numberOfDays: 3, status: 'approved',
      });
      const response = await request(app).get('/api/leave-requests/relievers/employee-x/leave')
        .query({ startDate: '2099-03-02', endDate: '2099-03-04' })
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ onLeave: true });
    });

    test('when Identity is unavailable the reliever list says so instead of failing', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('connect ECONNREFUSED'));
      const response = await request(app).get('/api/leave-requests/relievers')
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee');
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ requirement: 'optional', colleagues: [], unavailable: true });
    });

    test('a required reliever is not enforced when the employee has no colleagues to choose', async () => {
      await LeavePolicy.updateOne({ organizationId: 'org-a' }, { $set: { relieverRequirement: 'required' } });
      jest.spyOn(global, 'fetch').mockImplementation(async (_url, options) => ({
        ok: true,
        json: async () => ({
          schemaVersion: '1.0',
          organizationId: JSON.parse(options.body).organizationId,
          memberships: [{ userId: 'account-a', idpSubject: 'employee-a', name: 'Employee A', email: 'a@example.com', role: 'staff', status: 'active', teamIds: ['team-a'] }],
        }),
      }));
      const create = await request(app).post('/api/leave-requests')
        .set('x-test-organization', 'org-a').set('x-test-user', 'employee')
        .send({ leaveType: 'annual', startDate: '2099-03-02', endDate: '2099-03-04' });
      expect(create.status).toBe(201);
    });
  });
});
