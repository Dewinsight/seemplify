// SS-2 review: route-level tests against a real MongoDB replica set, the real
// clock and exceptions routes, and Identity-style permissions.
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

jest.setTimeout(120000); // the in-memory replica set takes a while to start

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const TIME = 'time-attendance';

function orgClaim(id, permissions, scope) {
    return {
        id, name: id, role: 'staff',
        appPermissions: { [TIME]: permissions },
        authorization: { permissionsByApp: { [TIME]: permissions }, permissionScopesByApp: { [TIME]: Object.fromEntries(permissions.map((p) => [p, scope])) } },
    };
}
const EMPLOYEE_PERMS = ['employee.view', 'corrections.request'];
const MANAGER_PERMS = ['employee.view', 'corrections.request', 'management.view', 'team.view', 'timesheets.approve', 'corrections.review'];
const PEOPLE = {
    kemi: {
        id: 'emp-1', name: 'Kemi Adeyemi', email: 'kemi@example.com', organizations: [orgClaim(ORG, EMPLOYEE_PERMS, 'self')],
        teams: [{ id: 'team-1', organizationId: ORG, role: 'member', managerId: 'mgr-1', managerName: 'Ada Okafor' }],
    },
    // No line manager in Identity, although the synced roster below still names one.
    sade: { id: 'emp-2', name: 'Sade Bello', email: 'sade@example.com', organizations: [orgClaim(ORG, EMPLOYEE_PERMS, 'self')], teams: [] },
    ada: {
        id: 'mgr-1', name: 'Ada Okafor', email: 'ada@example.com', organizations: [orgClaim(ORG, MANAGER_PERMS, 'reports')],
        teams: [{ id: 'team-1', organizationId: ORG, role: 'line_manager', directReports: ['emp-1'] }],
    },
    bola: { id: 'mgr-2', name: 'Bola Ade', email: 'bola@example.com', organizations: [orgClaim(ORG, MANAGER_PERMS, 'reports')], teams: [] },
    tunde: { id: 'mgr-3', name: 'Tunde Bello', email: 'tunde@example.com', organizations: [orgClaim(OTHER_ORG, MANAGER_PERMS, 'organization')], teams: [] },
};

jest.mock('../middleware/auth', () => ({
    ...jest.requireActual('../middleware/auth'),
    requireAuth: (req, _res, next) => next(),
    requireOrganization: (req, _res, next) => {
        req.organizationId = req.user.organizations[0].id;
        req.organizationName = req.organizationId;
        next();
    },
}));
jest.mock('../services/attendanceEventService', () => ({ publish: jest.fn(), subscribe: jest.fn(() => () => {}) }));

const { TimeEntry, Timesheet, AttendancePolicy, AttendanceException, EmployeeRoster } = require('../models');
const clockRouter = require('../routes/clock');
const exceptionsRouter = require('../routes/exceptions');

let replSet;
let app;
let server;
let baseUrl;
// Calls the running test app with Node's fetch; returns { status, body }.
async function api(method, path, user, body) {
    const response = await fetch(baseUrl + path, { method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json().catch(() => ({})) };
}

beforeAll(async () => {
    // Generous start-up time: under a full parallel test run mongod can take longer than the 10s default.
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60000 }] });
    await mongoose.connect(replSet.getUri());
    await Promise.all([TimeEntry.init(), Timesheet.init(), AttendanceException.init(), AttendancePolicy.init(), EmployeeRoster.init()]);
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = PEOPLE[req.get('x-test-user') || 'kemi']; next(); });
    app.use('/clock', clockRouter);
    app.use('/exceptions', exceptionsRouter);
    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    if (!process.env.SHOW_ERRORS) jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await replSet.stop();
});

beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
    const policy = await AttendancePolicy.getOrCreateDefault(ORG, ORG, 'system');
    policy.timezone = 'Africa/Lagos';
    await policy.save();
    await EmployeeRoster.create({ organizationId: ORG, userId: 'emp-1', name: 'Kemi Adeyemi', email: 'kemi@example.com', status: 'active', managerId: 'mgr-1' });
    await EmployeeRoster.create({ organizationId: ORG, userId: 'mgr-1', name: 'Ada Okafor', email: 'ada@example.com', status: 'active' });
});

const entry = (entryType, timestamp, extra = {}) => TimeEntry.create({
    userId: 'emp-1', userEmail: 'kemi@example.com', userName: 'Kemi Adeyemi', organizationId: ORG, organizationName: ORG,
    entryType, timestamp: new Date(timestamp), source: 'web', ...extra,
});
const sendFix = (clockInId, endTime, note = 'Forgot to clock out') => api('POST', `/clock/missed-clock-out/${clockInId}`, 'kemi', { endTime, note });
const review = (id, user, accepted = true) => api('POST', `/exceptions/${id}/review`, user, { accepted, note: accepted ? 'Confirmed' : 'Not right' });
const pendingFix = () => AttendanceException.findOne({ userId: 'emp-1', type: 'missed_clock_out', status: 'correction_requested' });
const clockOuts = () => TimeEntry.find({ userId: 'emp-1', entryType: 'clock_out' }).lean();

describe('SS-2 review 1: the fix uses its own exception', () => {
    test('a system no_clock_out exception for that day is left alone, and approval adds only the clock-out', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        const timesheet = await Timesheet.findOrCreateCurrentPeriod('emp-1', ORG, { email: 'kemi@example.com', name: 'Kemi Adeyemi' }, { timezone: 'Africa/Lagos' }, new Date('2026-11-19T12:00:00Z'));
        const system = await AttendanceException.create({
            organizationId: ORG, userId: 'emp-1', timesheetId: timesheet._id, timesheetVersion: 1,
            occurrenceDate: new Date('2026-11-19T00:00:00Z'), type: 'no_clock_out', ruleKey: 'attendance.no_clock_out',
            description: 'Missing clock out', fingerprint: 'system-no-clock-out-1', source: 'system', status: 'open',
        });

        const sent = await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        expect(sent.status).toBe(201);

        const untouched = await AttendanceException.findById(system._id).lean();
        expect(untouched.status).toBe('open');
        expect(untouched.correctionRequest?.decision).toBeUndefined();
        const fix = await pendingFix();
        expect(fix.calculation.missedClockOutEntryId).toBe(String(clockIn._id));

        const status = await api('GET', '/clock/status', 'kemi');
        expect(status.body.missedClockOutApproval.pending).toEqual({ date: '2026-11-19', reviewer: 'Ada Okafor' });

        const approved = await review(fix._id, 'ada');
        expect(approved.status).toBe(200);
        const outs = await clockOuts();
        expect(outs).toHaveLength(1);
        expect(outs[0]).toMatchObject({ endSource: 'employee_reported' });
        expect(await TimeEntry.countDocuments({ 'correction.state': 'superseded' })).toBe(0);
    });

    test('a different correction already pending for that day is not overwritten', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        const timesheet = await Timesheet.findOrCreateCurrentPeriod('emp-1', ORG, { email: 'kemi@example.com', name: 'Kemi Adeyemi' }, { timezone: 'Africa/Lagos' }, new Date('2026-11-19T12:00:00Z'));
        const other = await AttendanceException.create({
            organizationId: ORG, userId: 'emp-1', timesheetId: timesheet._id, timesheetVersion: 1,
            occurrenceDate: new Date('2026-11-19T00:00:00Z'), type: 'late_arrival', ruleKey: 'attendance.late_arrival',
            fingerprint: 'other-1', source: 'employee', status: 'correction_requested',
            correctionRequest: { explanation: 'Bus was late', decision: 'pending', requestedChanges: { workDate: '2026-11-19' } },
        });

        const sent = await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        expect(sent.status).toBe(409);
        expect((await AttendanceException.findById(other._id).lean()).correctionRequest.explanation).toBe('Bus was late');
    });
});

describe('SS-2 review 2: approval is claimed once', () => {
    test('two approvals at the same time write exactly one clock-out', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        const fix = await pendingFix();

        const results = await Promise.all([review(fix._id, 'ada'), review(fix._id, 'ada')]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        expect(await clockOuts()).toHaveLength(1);
    });

    test('an approval and a rejection at the same time agree with what was written', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        const fix = await pendingFix();

        await Promise.all([review(fix._id, 'ada', true), review(fix._id, 'ada', false)]);
        const saved = await AttendanceException.findById(fix._id).lean();
        const outs = await clockOuts();
        expect(saved.correctionRequest.decision === 'accepted').toBe(outs.length === 1);
        expect(outs.length).toBeLessThanOrEqual(1);
    });
});

describe('SS-2 review 3: overnight across a period end, and over 24 hours', () => {
    test('a Sunday night clock-in fixed with a Monday morning end is accepted', async () => {
        const clockIn = await entry('clock_in', '2026-11-22T21:00:00Z', { missedClockOut: true }); // Sun 22:00 Lagos
        const sent = await sendFix(clockIn._id, '2026-11-23T05:00:00Z'); // Mon 06:00 Lagos, next weekly period
        expect(sent.status).toBe(201);
    });

    test('over 24 hours is refused with a code, and nothing is flagged or created', async () => {
        const clockIn = await entry('clock_in', '2026-11-24T07:00:00Z');
        await entry('clock_in', '2026-11-26T07:00:00Z');
        await TimeEntry.updateOne({ _id: clockIn._id }, { $set: { missedClockOut: true } });
        const before = await AttendanceException.countDocuments();

        const sent = await sendFix(clockIn._id, '2026-11-25T09:00:00Z'); // 26 hours
        expect(sent.status).toBe(400);
        expect(sent.body.code).toBe('MISSED_CLOCK_OUT_TOO_LONG');
        expect(await AttendanceException.countDocuments()).toBe(before);
    });
});

describe('SS-2 review 5: the real review route', () => {
    let fix;
    beforeEach(async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        fix = await pendingFix();
    });

    test('the employee cannot approve their own fix', async () => {
        expect((await review(fix._id, 'kemi')).status).toBe(403);
        expect(await clockOuts()).toHaveLength(0);
    });

    test('a manager without Kemi in their reports gets 403', async () => {
        expect((await review(fix._id, 'bola')).status).toBe(403);
    });

    test('a manager in another organization gets 404', async () => {
        expect((await review(fix._id, 'tunde')).status).toBe(404);
    });

    test('a rejection stores the decision and writes nothing', async () => {
        const rejected = await review(fix._id, 'ada', false);
        expect(rejected.status).toBe(200);
        const saved = await AttendanceException.findById(fix._id).lean();
        expect(saved).toMatchObject({ status: 'open', correctionRequest: expect.objectContaining({ decision: 'rejected', reviewedByName: 'Ada Okafor' }) });
        expect(await clockOuts()).toHaveLength(0);
    });
});

describe('SS-2 review 4, 6, 7', () => {
    test('the fix goes to the line manager from Identity claims, and the reply names them', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        const sent = await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        expect(sent.status).toBe(201);
        expect(sent.body.message).toMatch(/sent to Ada Okafor/);
        const fix = await pendingFix();
        expect(fix.correctionRequest.reviewRouting.recipients.map((r) => r.userId)).toEqual(['mgr-1']);
        const status = await api('GET', '/clock/status', 'kemi');
        expect(status.body.missedClockOutApproval.pending).toEqual({ date: '2026-11-19', reviewer: 'Ada Okafor' });
    });

    test('without a line manager in Identity, the roster manager is not used and HR is named', async () => {
        await EmployeeRoster.create({ organizationId: ORG, userId: 'emp-2', name: 'Sade Bello', email: 'sade@example.com', status: 'active', managerId: 'mgr-1' });
        const clockIn = await TimeEntry.create({ userId: 'emp-2', userEmail: 'sade@example.com', userName: 'Sade Bello', organizationId: ORG, organizationName: ORG, entryType: 'clock_in', timestamp: new Date('2026-11-19T07:00:00Z'), source: 'web', missedClockOut: true });
        const sent = await api('POST', `/clock/missed-clock-out/${clockIn._id}`, 'sade', { endTime: '2026-11-19T16:00:00Z', note: 'Forgot to clock out' });
        expect(sent.status).toBe(201);
        expect(sent.body.message).toMatch(/sent to HR/);
        const fix = await AttendanceException.findOne({ userId: 'emp-2', type: 'missed_clock_out' }).lean();
        expect(fix.correctionRequest.reviewRouting.recipients.map((r) => r.userId)).not.toContain('mgr-1');
    });

    test('the server requires a reason of 5 to 500 characters', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        const short = await sendFix(clockIn._id, '2026-11-19T16:00:00Z', 'ok');
        expect(short.status).toBe(400);
        expect(short.body.code).toBe('MISSED_CLOCK_OUT_REASON_REQUIRED');
        const long = await sendFix(clockIn._id, '2026-11-19T16:00:00Z', 'x'.repeat(501));
        expect(long.body.code).toBe('MISSED_CLOCK_OUT_REASON_TOO_LONG');
        expect(await AttendanceException.countDocuments()).toBe(0);
    });

    test('after a rejection the employee sees why, and can send a new fix', async () => {
        // A recent day, inside SS-1's 14-day window for unresolved missed clock-outs.
        const day = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const clockIn = await entry('clock_in', `${day}T07:00:00Z`, { missedClockOut: true });
        await sendFix(clockIn._id, `${day}T16:00:00Z`);
        await review((await pendingFix())._id, 'ada', false);
        const status = await api('GET', '/clock/status', 'kemi');
        expect(status.body.missedClockOutApproval.rejected).toEqual({ date: day, note: 'Not right', reviewedBy: 'Ada Okafor' });
        expect(status.body.unresolvedMissedClockOuts.map((item) => item.localDate)).toContain(day);
        expect((await sendFix(clockIn._id, `${day}T17:00:00Z`, 'Left at 6pm')).status).toBe(201);
    });
});

describe('SS-2 review 11, 12', () => {
    test('every pending fix is listed, newest first', async () => {
        const first = await entry('clock_in', '2026-11-18T07:00:00Z', { missedClockOut: true });
        const second = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        expect((await sendFix(first._id, '2026-11-18T16:00:00Z')).status).toBe(201);
        expect((await sendFix(second._id, '2026-11-19T16:00:00Z')).status).toBe(201);
        const status = await api('GET', '/clock/status', 'kemi');
        expect(status.body.missedClockOutApproval.pendingList).toEqual([
            { date: '2026-11-19', reviewer: 'Ada Okafor' },
            { date: '2026-11-18', reviewer: 'Ada Okafor' },
        ]);
        expect(status.body.missedClockOutApproval.pending).toEqual({ date: '2026-11-19', reviewer: 'Ada Okafor' });
    });

    test('a fix overtaken by later time tells the manager what happened, and writes nothing', async () => {
        const clockIn = await entry('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        await sendFix(clockIn._id, '2026-11-19T16:00:00Z');
        await entry('clock_in', '2026-11-19T15:00:00Z');
        const approved = await review((await pendingFix())._id, 'ada');
        expect(approved.status).toBe(409);
        expect(approved.body.code).toBe('END_TIME_OVERLAPS_LATER_ENTRY');
        expect(approved.body.error).toMatch(/^Kemi Adeyemi has since recorded time/);
        expect(await clockOuts()).toHaveLength(0);
        expect((await pendingFix()).correctionRequest.decision).toBe('pending');
    });
});
