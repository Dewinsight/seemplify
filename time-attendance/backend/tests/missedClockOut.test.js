/**
 * SS-1: clocking out (or in) the morning after a forgotten clock-out must not
 * carry yesterday's session into today.
 *
 * The clock router is exercised end to end against an in-memory TimeEntry
 * store. Real mongoose documents and the real model statics are used; only
 * the database calls are replaced.
 */
jest.mock('../middleware/auth', () => ({
    requireAuth: (req, _res, next) => {
        req.user = { id: 'employee-1', email: 'employee@example.com', name: 'Alex Morgan', teams: [] };
        next();
    },
    requireOrganization: (req, _res, next) => {
        req.organizationId = 'org-1';
        req.organizationName = 'Example Org';
        next();
    },
    isHRAdmin: () => false,
    isLineManager: () => false,
    isDepartmentHead: () => false,
    getDepartmentHeadScope: () => ({ directReports: [] }),
}));
jest.mock('../services/attendanceEventService', () => ({ publish: jest.fn(), subscribe: jest.fn(() => () => {}) }));
// SS-2: the reported end time becomes a correction for the manager. The real
// correction flow is covered by its own tests; here it is recorded in memory.
const mockCorrections = [];
jest.mock('../routes/exceptions', () => ({
    resolveCorrectionReviewers: jest.fn(async () => ({ recipients: [], reason: 'Organization correction queue', fallbackLabel: 'HR' })),
    notifyCorrectionRequested: jest.fn(async () => {}),
}));

const { TimeEntry, Timesheet, AttendancePolicy, EmployeeRoster, Shift, SchedulePublication, LeaveSnapshot, AttendanceException } = require('../models');
const clockRouter = require('../routes/clock');
const { buildSessions, calculatePeriod, getPeriodBounds } = require('../services/timeCalculationService');

const LAGOS = 'Africa/Lagos'; // UTC+1, no DST

let store;
let shifts;
let publication;
let policy;

function matches(doc, query) {
    return Object.entries(query).every(([key, condition]) => {
        const value = doc[key];
        if (key === '_id') return String(value) === String(condition);
        if (condition && typeof condition === 'object' && !(condition instanceof Date)) {
            if (condition.$in) return condition.$in.includes(value);
            const time = new Date(value).getTime();
            if (condition.$gte !== undefined && !(time >= new Date(condition.$gte).getTime())) return false;
            if (condition.$gt !== undefined && !(time > new Date(condition.$gt).getTime())) return false;
            if (condition.$lte !== undefined && !(time <= new Date(condition.$lte).getTime())) return false;
            if (condition.$lt !== undefined && !(time < new Date(condition.$lt).getTime())) return false;
            return true;
        }
        return value === condition;
    });
}

function query(resolve) {
    let sortSpec = null;
    let lean = false;
    const chain = {
        sort(spec) { sortSpec = spec; return chain; },
        lean() { lean = true; return chain; },
        limit() { return chain; },
        select() { return chain; },
        then(onFulfilled, onRejected) {
            return Promise.resolve().then(() => {
                let result = resolve();
                const direction = sortSpec ? Object.values(sortSpec)[0] : 0;
                const field = sortSpec ? Object.keys(sortSpec)[0] : null;
                if (Array.isArray(result) && field) {
                    result = [...result].sort((a, b) => (new Date(a[field]) - new Date(b[field])) * direction);
                }
                const toPlain = doc => (lean && doc?.toObject ? doc.toObject() : doc);
                return Array.isArray(result) ? result.map(toPlain) : toPlain(result);
            }).then(onFulfilled, onRejected);
        },
    };
    return chain;
}

function sortedMatches(criteria, direction) {
    return store
        .filter(doc => matches(doc, criteria))
        .sort((a, b) => (new Date(a.timestamp) - new Date(b.timestamp)) * direction);
}

function installFakes() {
    jest.spyOn(TimeEntry, 'find').mockImplementation(criteria => query(() => store.filter(doc => matches(doc, criteria))));
    jest.spyOn(TimeEntry, 'findOne').mockImplementation(criteria => {
        let direction = -1;
        let lean = false;
        const chain = {
            sort(spec) { direction = Object.values(spec)[0]; return chain; },
            lean() { lean = true; return chain; },
            then(onFulfilled, onRejected) {
                return Promise.resolve()
                    .then(() => sortedMatches(criteria, direction)[0] || null)
                    .then(doc => (lean && doc ? doc.toObject() : doc))
                    .then(onFulfilled, onRejected);
            },
        };
        return chain;
    });
    jest.spyOn(TimeEntry.prototype, 'save').mockImplementation(function save() {
        if (!store.includes(this)) store.push(this);
        return Promise.resolve(this);
    });
    jest.spyOn(AttendancePolicy, 'getOrCreateDefault').mockImplementation(async () => policy);
    jest.spyOn(AttendancePolicy, 'findOne').mockImplementation(() => query(() => policy));
    jest.spyOn(LeaveSnapshot, 'findOne').mockImplementation(() => query(() => null));
    jest.spyOn(Shift, 'find').mockImplementation(() => query(() => shifts));
    jest.spyOn(SchedulePublication, 'findOne').mockImplementation(() => query(() => publication));
    jest.spyOn(Timesheet, 'findOne').mockImplementation(() => query(() => null));
    jest.spyOn(Timesheet, 'findOrCreateCurrentWeek').mockImplementation(async () => null);
    jest.spyOn(EmployeeRoster, 'findOne').mockImplementation(() => query(() => null));
    jest.spyOn(Timesheet, 'findOrCreateCurrentPeriod').mockImplementation(async () => ({ _id: 'timesheet-1' }));
    // In-memory missed clock-out fixes (the review route has its own database tests).
    jest.spyOn(AttendanceException.prototype, 'save').mockImplementation(function save() {
        if (!mockCorrections.includes(this)) mockCorrections.push(this);
        return Promise.resolve(this);
    });
    const decisionMatches = (item, wanted) => (wanted && typeof wanted === 'object' && wanted.$in ? wanted.$in.includes(item.correctionRequest?.decision) : item.correctionRequest?.decision === wanted);
    jest.spyOn(AttendanceException, 'distinct').mockImplementation(async () => mockCorrections
        .filter(item => item.status === 'correction_requested')
        .map(item => item.correctionRequest.requestedChanges.clockIn));
    jest.spyOn(AttendanceException, 'exists').mockImplementation(async criteria => mockCorrections.some(item => {
        if (criteria['correctionRequest.requestedChanges.clockIn']) {
            return decisionMatches(item, criteria['correctionRequest.decision'])
                && item.correctionRequest.requestedChanges.clockIn.getTime() === new Date(criteria['correctionRequest.requestedChanges.clockIn']).getTime();
        }
        // Another correction pending for the same day.
        return item.status === 'correction_requested'
            && item.occurrenceDate >= criteria.occurrenceDate.$gte && item.occurrenceDate < criteria.occurrenceDate.$lt
            && item.calculation?.missedClockOutEntryId !== criteria['calculation.missedClockOutEntryId'].$ne;
    }));
    jest.spyOn(AttendanceException, 'find').mockImplementation(criteria => query(() => mockCorrections.filter(item => item.status === criteria.status
        && decisionMatches(item, criteria['correctionRequest.decision']))));
    jest.spyOn(AttendanceException, 'findOne').mockImplementation(criteria => query(() => mockCorrections.find(item => {
        if (criteria['calculation.missedClockOutEntryId']) {
            return item.calculation?.missedClockOutEntryId === criteria['calculation.missedClockOutEntryId'] && criteria.status.$in.includes(item.status);
        }
        return decisionMatches(item, criteria['correctionRequest.decision']);
    }) || null));
}
const pendingCorrection = () => mockCorrections.find(item => item.correctionRequest.decision === 'pending');

function seed(entryType, timestamp, extra = {}) {
    const doc = new TimeEntry({
        userId: 'employee-1',
        userEmail: 'employee@example.com',
        userName: 'Alex Morgan',
        organizationId: 'org-1',
        entryType,
        timestamp: new Date(timestamp),
        ...extra,
    });
    store.push(doc);
    return doc;
}

function at(iso) {
    jest.setSystemTime(new Date(iso));
}

function call(method, url, body = {}, router = clockRouter) {
    // The server requires a reason with a reported end time (SS-2 review 6).
    if (body.endTime && body.note === undefined) body = { ...body, note: 'Forgot to clock out' };
    return new Promise((resolve, reject) => {
        const req = { method, url, body, headers: {}, query: {}, ip: '127.0.0.1', app: { get: () => false }, on: () => {} };
        const res = {
            statusCode: 200,
            headers: {},
            status(code) { this.statusCode = code; return this; },
            setHeader(name, value) { this.headers[name] = value; },
            append(name, value) { this.headers[name] = value; return this; },
            json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
        };
        router.handle(req, res, error => (error ? reject(error) : reject(new Error(`No route for ${method} ${url}`))));
    });
}

const clockEntries = type => store.filter(doc => doc.entryType === type);

beforeEach(() => {
    jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'],
    });
    store = [];
    mockCorrections.length = 0;
    shifts = [];
    publication = null;
    policy = {
        timezone: LAGOS,
        workSchedule: { type: 'flexible', workDays: [0, 1, 2, 3, 4, 5, 6] },
        clockSettings: { nonWorkingDayClockIn: 'allow', autoClockOut: { enabled: false, afterHours: 10, warningMinutesBefore: 30 } },
        geofencing: { enabled: false },
        schedulingSettings: {},
    };
    installFakes();
    jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
});

describe('clock-out the next morning', () => {
    test('asks for the real end time instead of closing yesterday at now', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z'); // 09:00 Lagos, Thu
        at('2026-11-20T07:30:00Z'); // 08:30 Lagos, Fri

        const response = await call('POST', '/out', {});

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('MISSED_CLOCK_OUT_END_TIME_REQUIRED');
        expect(response.body.missedClockOut).toMatchObject({ localDate: '2026-11-19', timezone: LAGOS });
        expect(clockEntries('clock_out')).toHaveLength(0);
    });

    test.each([
        ['before the clock-in', '2026-11-19T07:00:00Z', 'END_TIME_BEFORE_CLOCK_IN'],
        ['in the future', '2026-11-20T09:00:00Z', 'END_TIME_IN_FUTURE'],
        ['not a date', 'yesterday evening', 'INVALID_END_TIME'],
        ['inside a recorded break', '2026-11-19T12:15:00Z', 'END_TIME_OVERLAPS_LATER_ENTRY'],
    ])('rejects an end time %s', async (_label, endTime, code) => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        seed('break_start', '2026-11-19T12:00:00Z');
        seed('break_end', '2026-11-19T12:30:00Z');
        at('2026-11-20T07:30:00Z');

        const response = await call('POST', '/out', { endTime });

        expect(response.status).toBe(400);
        expect(response.body.code).toBe(code);
        expect(clockEntries('clock_out')).toHaveLength(0);
    });

    test('sends the reported end time to the manager; nothing counts until approved (SS-2)', async () => {
        const clockIn = seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T07:30:00Z');

        const response = await call('POST', '/out', { endTime: '2026-11-19T16:30:00Z', note: 'Forgot to clock out' });

        expect(response.status).toBe(201);
        expect(response.body).toMatchObject({ awaitingApproval: true });
        expect(clockEntries('clock_out')).toHaveLength(0);
        expect(pendingCorrection()).toMatchObject({ type: 'missed_clock_out' });
        expect(pendingCorrection().correctionRequest.explanation).toBe('Forgot to clock out');
        expect(pendingCorrection().correctionRequest.requestedChanges).toMatchObject({ workDate: '2026-11-19' });
        expect(pendingCorrection().correctionRequest.requestedChanges.clockIn.toISOString()).toBe('2026-11-19T08:00:00.000Z');
        expect(pendingCorrection().correctionRequest.requestedChanges.clockOut.toISOString()).toBe('2026-11-19T16:30:00.000Z');
        expect(clockIn.missedClockOut).toBe(true);

        const status = await call('GET', '/status');
        expect(status.body).toMatchObject({ isClockedIn: false, pendingMissedClockOut: null });
        expect(status.body.timeWorked.minutes).toBe(0);
        expect(status.body.missedClockOutApproval.pending).toEqual({ date: '2026-11-19', reviewer: 'HR' });
    });

    test('closes an open break at the reported end time, not now', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        seed('break_start', '2026-11-19T15:00:00Z');
        at('2026-11-20T07:30:00Z');

        const response = await call('POST', '/out', { endTime: '2026-11-19T16:00:00Z' });

        expect(response.status).toBe(201);
        // Nothing is written until the manager approves; the break is closed then.
        expect(clockEntries('break_end')).toHaveLength(0);
        expect(pendingCorrection().correctionRequest.requestedChanges.clockOut.toISOString()).toBe('2026-11-19T16:00:00.000Z');
    });
});

describe('clock-in the next morning', () => {
    test('flags yesterday as a missed clock-out and starts a fresh session dated today', async () => {
        const yesterday = seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T08:00:00Z'); // 09:00 Lagos

        const response = await call('POST', '/in', {});

        expect(response.status).toBe(200);
        expect(response.body.missedClockOut).toMatchObject({ localDate: '2026-11-19' });
        expect(yesterday.missedClockOut).toBe(true);
        expect(yesterday.missedClockOutFlaggedAt.toISOString()).toBe('2026-11-20T08:00:00.000Z');
        expect(clockEntries('clock_out')).toHaveLength(0); // nothing was closed at "now"
        const today = clockEntries('clock_in').find(doc => doc !== yesterday);
        expect(today.timestamp.toISOString()).toBe('2026-11-20T08:00:00.000Z');
        expect(today.missedClockOut).toBeUndefined();

        at('2026-11-20T09:00:00Z');
        const status = await call('GET', '/status');
        expect(status.body.isClockedIn).toBe(true);
        expect(status.body.timeWorked.minutes).toBe(60);
        expect(status.body.unresolvedMissedClockOuts).toEqual([
            expect.objectContaining({ entryId: String(yesterday._id), localDate: '2026-11-19' }),
        ]);
    });

    test('a flagged session can be completed later without overlapping today', async () => {
        const yesterday = seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true });
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T10:00:00Z');

        const overlap = await call('POST', `/missed-clock-out/${yesterday._id}`, { endTime: '2026-11-20T08:30:00Z' });
        expect(overlap.status).toBe(400);
        expect(overlap.body.code).toBe('END_TIME_OVERLAPS_LATER_ENTRY');

        const saved = await call('POST', `/missed-clock-out/${yesterday._id}`, { endTime: '2026-11-19T17:00:00Z' });
        expect(saved.status).toBe(201);
        expect(pendingCorrection().correctionRequest.requestedChanges.clockOut.toISOString()).toBe('2026-11-19T17:00:00.000Z');

        const again = await call('POST', `/missed-clock-out/${yesterday._id}`, { endTime: '2026-11-19T17:30:00Z' });
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('MISSED_CLOCK_OUT_AWAITING_APPROVAL');
        expect(mockCorrections).toHaveLength(1);

        const status = await call('GET', '/status');
        expect(status.body.unresolvedMissedClockOuts).toEqual([]);
        expect(status.body.isClockedIn).toBe(true);
    });

    test('a break cannot be started on a session left open from an earlier day', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T08:00:00Z');

        const response = await call('POST', '/break/start', {});

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('MISSED_CLOCK_OUT_PENDING');
    });
});

describe("today's totals", () => {
    test("yesterday's open clock-in adds nothing to today", async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T09:00:00Z'); // 10:00 Lagos

        const status = await call('GET', '/status');

        expect(status.body.isClockedIn).toBe(false);
        expect(status.body.timeWorked.minutes).toBe(0);
        expect(status.body.pendingMissedClockOut).toMatchObject({ localDate: '2026-11-19', timezone: LAGOS });
    });

    test('timesheet days give the flagged session zero hours and only count today on today', () => {
        const entries = [
            { _id: 'a', entryType: 'clock_in', timestamp: new Date('2026-11-19T08:00:00Z'), missedClockOut: true },
            { _id: 'b', entryType: 'clock_in', timestamp: new Date('2026-11-20T08:00:00Z') },
            { _id: 'c', entryType: 'clock_out', timestamp: new Date('2026-11-20T16:00:00Z') },
        ];
        const period = getPeriodBounds(new Date('2026-11-20T12:00:00Z'), 'weekly', LAGOS);
        const result = calculatePeriod(entries, period, { timezone: LAGOS, workSchedule: { type: 'flexible' } });
        const day = key => result.dailyEntries.find(item => item.date.toISOString() === new Date(`${key}T00:00:00+01:00`).toISOString());

        expect(day('2026-11-19')).toMatchObject({ totalMinutes: 0, status: 'partial' });
        expect(day('2026-11-19').exceptions).toEqual([
            expect.objectContaining({ type: 'no_clock_out', description: expect.stringMatching(/^Missed clock-out/) }),
        ]);
        expect(day('2026-11-20')).toMatchObject({ totalMinutes: 480, status: 'present' });
    });

    test('a reported end time is counted on its own day and flagged for review', () => {
        const { sessions } = buildSessions([
            { entryType: 'clock_in', timestamp: new Date('2026-11-19T08:00:00Z'), missedClockOut: true },
            { entryType: 'clock_out', timestamp: new Date('2026-11-19T16:30:00Z'), missedClockOut: true, endSource: 'employee_reported' },
        ]);
        expect(sessions).toHaveLength(1);
        expect(sessions[0].exceptions).toEqual([expect.objectContaining({ type: 'missed_clock_out' })]);
    });
});

describe('legitimate overnight shifts', () => {
    test('a night shift within the maximum shift length closes normally without a schedule', async () => {
        seed('clock_in', '2026-11-19T21:00:00Z'); // 22:00 Lagos
        at('2026-11-20T05:00:00Z'); // 06:00 Lagos next day

        const response = await call('POST', '/out', {});

        expect(response.status).toBe(200);
        expect(response.body.hoursWorked).toBe(8);
        const [clockOut] = clockEntries('clock_out');
        expect(clockOut.endSource).toBeUndefined();
        expect(clockOut.timestamp.toISOString()).toBe('2026-11-20T05:00:00.000Z');
    });

    test('a scheduled overnight shift longer than the threshold still closes normally', async () => {
        publication = { _id: 'pub-1', periodStart: new Date('2026-11-16T00:00:00Z'), periodEnd: new Date('2026-11-23T00:00:00Z') };
        shifts = [{ _id: 'shift-1', startAt: new Date('2026-11-19T19:00:00Z'), endAt: new Date('2026-11-20T07:00:00Z') }];
        seed('clock_in', '2026-11-19T18:50:00Z'); // 19:50 Lagos
        at('2026-11-20T07:20:00Z'); // 12.5h later, 08:20 Lagos

        const response = await call('POST', '/out', {});

        expect(response.status).toBe(200);
        expect(clockEntries('clock_out')[0].endSource).toBeUndefined();
    });

    test('with a published schedule, an earlier-day session outside any shift needs an end time', async () => {
        publication = { _id: 'pub-1', periodStart: new Date('2026-11-16T00:00:00Z'), periodEnd: new Date('2026-11-23T00:00:00Z') };
        shifts = [];
        seed('clock_in', '2026-11-19T21:00:00Z');
        at('2026-11-20T05:00:00Z');

        const response = await call('POST', '/out', {});

        expect(response.status).toBe(409);
        expect(response.body.code).toBe('MISSED_CLOCK_OUT_END_TIME_REQUIRED');
    });
});

describe('timezone boundary', () => {
    test('a 23:30 local clock-in is still an active session just after local midnight', async () => {
        seed('clock_in', '2026-11-19T22:30:00Z'); // 23:30 Lagos
        at('2026-11-19T23:15:00Z'); // 00:15 Lagos on the next local day

        const status = await call('GET', '/status');

        expect(status.body.isClockedIn).toBe(true);
        expect(status.body.pendingMissedClockOut).toBeNull();
        expect(status.body.timeWorked.minutes).toBe(15); // only the part after local midnight
    });

    test('the earlier-day check uses the organisation timezone, not server UTC', async () => {
        // 23:30 UTC on 19 Nov is 00:30 on 20 Nov in Lagos: the same local day as "now".
        seed('clock_in', '2026-11-19T23:30:00Z');
        at('2026-11-20T12:00:00Z'); // 12.5h later

        const lagos = await call('POST', '/break/start', {});
        expect(lagos.status).toBe(200);

        store = [];
        policy = { ...policy, timezone: 'UTC' };
        seed('clock_in', '2026-11-19T23:30:00Z');
        const utc = await call('POST', '/break/start', {});
        expect(utc.status).toBe(409);
        expect(utc.body.code).toBe('MISSED_CLOCK_OUT_PENDING');
    });
});

describe('end time typed in the picker (no zone)', () => {
    // The wall-clock value is read in the organisation timezone. The same
    // input gives different instants for different org zones, so neither the
    // browser's nor the server's own zone can be what is used.
    test.each([
        [LAGOS, '2026-11-19T17:30', '2026-11-19T16:30:00.000Z'],
        ['America/New_York', '2026-11-19T17:30', '2026-11-19T22:30:00.000Z'],
        ['Asia/Tokyo', '2026-11-19T17:30:00', '2026-11-19T08:30:00.000Z'],
    ])('is interpreted in the org timezone %s', async (timezone, endTime, expected) => {
        policy = { ...policy, timezone };
        seed('clock_in', '2026-11-19T06:00:00Z');
        at('2026-11-20T23:00:00Z');

        const response = await call('POST', '/out', { endTime });

        expect(response.status).toBe(201);
        expect(pendingCorrection().correctionRequest.requestedChanges.clockOut.toISOString()).toBe(expected);
        expect(response.body.missedClockOut.timezone).toBe(timezone);
    });

    test('an explicit UTC instant is still taken as given', async () => {
        policy = { ...policy, timezone: 'America/New_York' };
        seed('clock_in', '2026-11-19T06:00:00Z');
        at('2026-11-20T23:00:00Z');

        await call('POST', '/out', { endTime: '2026-11-19T17:30:00.000Z' });

        expect(pendingCorrection().correctionRequest.requestedChanges.clockOut.toISOString()).toBe('2026-11-19T17:30:00.000Z');
    });

    test('status tells the client which timezone the picker uses', async () => {
        policy = { ...policy, timezone: 'America/New_York' };
        seed('clock_in', '2026-11-19T12:00:00Z');
        at('2026-11-20T15:00:00Z');

        const status = await call('GET', '/status');

        expect(status.body.pendingMissedClockOut).toMatchObject({ timezone: 'America/New_York', localDate: '2026-11-19' });
    });
});

describe('manager team view', () => {
    const { buildTeamMemberRow, getMissedClockOutMap } = require('../routes/attendance')._test;

    test('an employee whose only open session is from an earlier day is not shown as working', async () => {
        const stale = seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T09:00:00Z');

        const map = await getMissedClockOutMap('org-1', ['employee-1'], new Map([['employee-1', stale.toObject()]]), policy);
        const row = buildTeamMemberRow({
            userId: 'employee-1',
            seed: null,
            todayEntries: [],
            latestEntry: stale.toObject(),
            latestTimesheet: null,
            missedClockOut: map.get('employee-1') || null,
        });

        expect(row).toMatchObject({ status: 'not_clocked_in', hasActiveSession: false });
        expect(row.missedClockOut).toMatchObject({ localDate: '2026-11-19' });
    });

    test('a stale session on break is not shown as on break', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        const onBreak = seed('break_start', '2026-11-19T12:00:00Z');
        at('2026-11-20T09:00:00Z');

        const map = await getMissedClockOutMap('org-1', ['employee-1'], new Map([['employee-1', onBreak.toObject()]]), policy);

        expect(map.get('employee-1')).toMatchObject({ localDate: '2026-11-19' });
    });

    test('a same-day session and a legitimate night shift still show as working', async () => {
        const today = seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');
        let map = await getMissedClockOutMap('org-1', ['employee-1'], new Map([['employee-1', today.toObject()]]), policy);
        expect(map.size).toBe(0);

        store = [];
        const night = seed('clock_in', '2026-11-19T21:00:00Z');
        at('2026-11-20T04:00:00Z');
        map = await getMissedClockOutMap('org-1', ['employee-1'], new Map([['employee-1', night.toObject()]]), policy);
        expect(map.size).toBe(0);
        const row = buildTeamMemberRow({ userId: 'employee-1', seed: null, todayEntries: [], latestEntry: night.toObject(), latestTimesheet: null });
        expect(row.status).toBe('working');
    });
});

describe('dashboard day and week totals (QA F1)', () => {
    const attendanceRouter = require('../routes/attendance');
    const { calculateDayStats, calculateWeekStats } = attendanceRouter._test;
    const dashboard = () => call('GET', '/dashboard', {}, attendanceRouter);

    test('a session left open from an earlier day adds nothing to the week or the average', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z'); // Thu 09:00 Lagos, never closed
        at('2026-11-20T09:00:00Z'); // Fri 10:00 Lagos

        const response = await dashboard();

        expect(response.status).toBe(200);
        expect(response.body.clock.isClockedIn).toBe(false);
        expect(response.body.week).toMatchObject({ totalHours: 0, averageHoursPerDay: 0, daysWorked: 0 });
        expect(response.body.today.minutesWorked).toBe(0);
    });

    test('after clocking in today the flagged day still counts 0h and only today accrues', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true, missedClockOutFlaggedAt: new Date('2026-11-20T08:00:00Z') });
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');

        const response = await dashboard();

        expect(response.body.clock.isClockedIn).toBe(true);
        expect(response.body.week).toMatchObject({ totalHours: 1, daysWorked: 1, averageHoursPerDay: 1 });
        expect(response.body.today.minutesWorked).toBe(60);
    });

    test('once the end time is reported the reported duration counts', async () => {
        seed('clock_in', '2026-11-19T07:00:00Z', { missedClockOut: true });
        seed('break_start', '2026-11-19T11:00:00Z');
        seed('break_end', '2026-11-19T11:30:00Z');
        seed('clock_out', '2026-11-19T16:30:00Z', { missedClockOut: true, endSource: 'employee_reported', endReportedAt: new Date('2026-11-20T08:00:00Z') });
        at('2026-11-20T09:00:00Z');

        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 9, daysWorked: 1 });
    });

    test('today\'s live session (including a live break) still counts until now', () => {
        const entries = [
            { _id: 'live', entryType: 'clock_in', timestamp: new Date('2026-11-20T08:00:00Z') },
            { entryType: 'break_start', timestamp: new Date('2026-11-20T10:00:00Z') },
        ];
        const stats = calculateDayStats(entries, { activeClockInId: 'live', now: new Date('2026-11-20T10:30:00Z') });
        expect(stats).toMatchObject({ minutesWorked: 120, breakMinutes: 30 });
        expect(calculateDayStats(entries, { activeClockInId: null, now: new Date('2026-11-20T10:30:00Z') }).minutesWorked).toBe(0);
    });

    test('week days are grouped in the organisation timezone', () => {
        // 23:30Z on the 19th is 00:30 on the 20th in Lagos: same local day as the 20th's work.
        const stats = calculateWeekStats([
            { entryType: 'clock_in', timestamp: new Date('2026-11-19T23:30:00Z') },
            { entryType: 'clock_out', timestamp: new Date('2026-11-20T01:30:00Z') },
            { entryType: 'clock_in', timestamp: new Date('2026-11-20T08:00:00Z') },
            { entryType: 'clock_out', timestamp: new Date('2026-11-20T10:00:00Z') },
        ], { timezone: LAGOS });
        expect(stats).toMatchObject({ totalHours: 4, daysWorked: 1 });
    });
});

describe('sessions crossing org-local midnight (QA round 2)', () => {
    const attendanceRouter = require('../routes/attendance');
    const { calculateWeekStats } = attendanceRouter._test;
    const { calculatePeriod: periodCalc, getPeriodBounds: periodBounds } = require('../services/timeCalculationService');
    const { zonedTimeToUtc } = require('date-fns-tz');
    const dashboard = () => call('GET', '/dashboard', {}, attendanceRouter);
    // Wall-clock time in a zone -> ISO instant.
    const local = (wallClock, zone) => zonedTimeToUtc(wallClock, zone).toISOString();
    const ZONES = [LAGOS, 'Asia/Tokyo'];

    test.each(ZONES)('%s: a closed 22:00 -> 06:00 shift counts 8h on its clock-in day', async (zone) => {
        policy = { ...policy, timezone: zone };
        seed('clock_in', local('2026-11-18T22:00', zone)); // Wed
        seed('clock_out', local('2026-11-19T06:00', zone)); // Thu
        at(local('2026-11-20T10:00', zone)); // Fri

        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 8, daysWorked: 1, averageHoursPerDay: 8 });
    });

    test.each(ZONES)('%s: a reported end at 00:30 the next day counts 14.5h (Fri 10:00 -> Sat 00:30)', async (zone) => {
        policy = { ...policy, timezone: zone };
        seed('clock_in', local('2026-11-20T10:00', zone), { missedClockOut: true });
        seed('clock_out', local('2026-11-21T00:30', zone), {
            missedClockOut: true,
            endSource: 'employee_reported',
            endReportedAt: new Date(local('2026-11-21T09:00', zone)),
        });
        at(local('2026-11-21T09:05', zone)); // Sat

        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 14.5, daysWorked: 1 });
        expect(response.body.today.minutesWorked).toBe(0); // counted on Friday, its clock-in day
    });

    test.each(ZONES)('%s: a night shift closed with a normal clock-out keeps its hours', async (zone) => {
        policy = { ...policy, timezone: zone };
        seed('clock_in', local('2026-11-19T21:00', zone)); // Thu
        at(local('2026-11-20T06:50', zone)); // Fri, 9h50m later: within the max shift length

        const out = await call('POST', '/out', {});
        expect(out.status).toBe(200);
        expect(clockEntries('clock_out')[0].endSource).toBeUndefined();

        at(local('2026-11-20T09:00', zone));
        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 9.83, daysWorked: 1 });
    });

    test.each(ZONES)('%s: a Sun -> Mon session belongs to the week of its clock-in, never both', (zone) => {
        const entries = [
            { entryType: 'clock_in', timestamp: new Date(local('2026-11-22T22:00', zone)) }, // Sun
            { entryType: 'clock_out', timestamp: new Date(local('2026-11-23T06:00', zone)) }, // Mon
        ];
        const lastWeek = periodBounds(new Date(local('2026-11-20T12:00', zone)), 'weekly', zone);
        const thisWeek = periodBounds(new Date(local('2026-11-23T12:00', zone)), 'weekly', zone);

        expect(calculateWeekStats(entries, { timezone: zone, weekStart: lastWeek.start, weekEnd: lastWeek.end }))
            .toMatchObject({ totalHours: 8, daysWorked: 1 });
        expect(calculateWeekStats(entries, { timezone: zone, weekStart: thisWeek.start, weekEnd: thisWeek.end }))
            .toMatchObject({ totalHours: 0, daysWorked: 0 });

        // Timesheets use the same pairing: with the boundary window loaded,
        // Sunday gets the full 8h and Monday has no orphan clock-out.
        const policyForCalc = { timezone: zone, workSchedule: { type: 'flexible', workDays: [0, 1, 2, 3, 4, 5, 6] } };
        const last = periodCalc(entries, lastWeek, policyForCalc);
        const sunday = last.dailyEntries.find(day => day.exceptions && formatKey(day.date, zone) === '2026-11-22');
        expect(sunday).toMatchObject({ totalMinutes: 480, status: 'present' });
        const next = periodCalc(entries, thisWeek, policyForCalc);
        const monday = next.dailyEntries.find(day => formatKey(day.date, zone) === '2026-11-23');
        expect(monday.totalMinutes).toBe(0);
        expect(monday.exceptions.map(item => item.type)).not.toContain('orphan_event');
    });

    test.each(ZONES)('%s: the dashboard loads entries across the week boundary', async (zone) => {
        policy = { ...policy, timezone: zone };
        seed('clock_in', local('2026-11-22T22:00', zone)); // Sun, last week
        seed('clock_out', local('2026-11-23T06:00', zone)); // Mon
        seed('clock_in', local('2026-11-23T09:00', zone)); // Mon
        seed('clock_out', local('2026-11-23T10:00', zone));
        at(local('2026-11-23T12:00', zone));

        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 1, daysWorked: 1 });
        const findCall = TimeEntry.find.mock.calls.find(([criteria]) => criteria?.timestamp?.$gte && !criteria.entryType);
        const weekStart = periodBounds(new Date(local('2026-11-23T12:00', zone)), 'weekly', zone).start;
        expect(new Date(findCall[0].timestamp.$gte).getTime()).toBeLessThan(weekStart.getTime());
    });

    test('the dashboard week starts on the org-local Monday, not the server Monday', async () => {
        policy = { ...policy, timezone: 'Asia/Tokyo' };
        // Mon 00:05-00:25 in Tokyo is still Sunday in UTC and Lagos.
        seed('clock_in', local('2026-11-23T00:05', 'Asia/Tokyo'));
        seed('clock_out', local('2026-11-23T00:25', 'Asia/Tokyo'));
        at(local('2026-11-23T00:30', 'Asia/Tokyo'));

        const response = await dashboard();

        expect(response.body.week).toMatchObject({ totalHours: 0.33, daysWorked: 1 });
        expect(response.body.today.minutesWorked).toBe(20);
    });

    function formatKey(date, zone) {
        return require('date-fns-tz').formatInTimeZone(new Date(date), zone, 'yyyy-MM-dd');
    }
});

describe('manager view of flagged and reported missed clock-outs (QA F2)', () => {
    const { listRecentMissedClockOuts } = require('../services/missedClockOutService');
    const { buildTeamMemberRow } = require('../routes/attendance')._test;

    test('a flagged session awaiting its end time is listed for an employee who is working today', async () => {
        const flagged = seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true, missedClockOutFlaggedAt: new Date('2026-11-20T08:00:00Z') });
        const today = seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');

        const map = await listRecentMissedClockOuts('org-1', ['employee-1'], { timezone: LAGOS });
        const row = buildTeamMemberRow({
            userId: 'employee-1',
            seed: null,
            todayEntries: [today.toObject()],
            latestEntry: today.toObject(),
            latestTimesheet: null,
            missedClockOuts: map.get('employee-1'),
        });

        expect(row.status).toBe('working');
        expect(row.missedClockOuts).toEqual([
            expect.objectContaining({ entryId: String(flagged._id), state: 'awaiting_end_time', localDate: '2026-11-19', timezone: LAGOS }),
        ]);
    });

    test('an employee-reported end time is labelled with when it was reported', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true });
        seed('clock_out', '2026-11-19T16:30:00Z', { missedClockOut: true, endSource: 'employee_reported', endReportedAt: new Date('2026-11-20T07:30:00Z') });
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');

        const map = await listRecentMissedClockOuts('org-1', ['employee-1'], { timezone: LAGOS });
        const [item] = map.get('employee-1');

        expect(item).toMatchObject({ state: 'employee_reported', localDate: '2026-11-19' });
        expect(new Date(item.endTime).toISOString()).toBe('2026-11-19T16:30:00.000Z');
        expect(new Date(item.reportedAt).toISOString()).toBe('2026-11-20T07:30:00.000Z');
    });

    test('a flagged session closed by someone else is shown as corrected', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true });
        seed('clock_out', '2026-11-19T17:00:00Z', { source: 'manual', isManualEntry: true });
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');

        const map = await listRecentMissedClockOuts('org-1', ['employee-1'], { timezone: LAGOS });

        expect(map.get('employee-1')).toEqual([expect.objectContaining({ state: 'corrected' })]);
    });

    test('the session still open from an earlier day is listed too, and drives the status', () => {
        const stale = { entryType: 'clock_in', timestamp: new Date('2026-11-19T08:00:00Z') };
        const row = buildTeamMemberRow({
            userId: 'employee-1',
            seed: null,
            todayEntries: [],
            latestEntry: stale,
            latestTimesheet: null,
            missedClockOut: { clockInAt: stale.timestamp, localDate: '2026-11-19' },
            missedClockOuts: [],
        });
        expect(row.status).toBe('not_clocked_in');
        expect(row.missedClockOuts).toEqual([expect.objectContaining({ state: 'open', localDate: '2026-11-19' })]);
    });

    test('employees without missed clock-outs get an empty list', async () => {
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T09:00:00Z');
        const map = await listRecentMissedClockOuts('org-1', ['employee-1'], { timezone: LAGOS });
        expect(map.size).toBe(0);
    });
});

describe('organisation timezone fallback (QA F3)', () => {
    const { classifyOpenSession, policyTimeZone } = require('../services/missedClockOutService');

    test('a policy without a timezone uses Africa/Lagos, not UTC', () => {
        expect(policyTimeZone({})).toBe('Africa/Lagos');
        expect(policyTimeZone(null)).toBe('Africa/Lagos');
        // 23:30Z on the 19th is 00:30 on the 20th in Lagos: same local day as now.
        const result = classifyOpenSession({
            clockIn: { timestamp: new Date('2026-11-19T23:30:00Z') },
            now: new Date('2026-11-20T12:00:00Z'),
            policy: {},
        });
        expect(result).toMatchObject({ timezone: 'Africa/Lagos', requiresResolution: false, reason: 'same_day' });
    });
});

describe('first-time policy creation race (optional)', () => {
    test('a duplicate-key error returns the policy the other request created', async () => {
        AttendancePolicy.getOrCreateDefault.mockRestore();
        AttendancePolicy.findOne.mockRestore();
        const winner = new AttendancePolicy({ organizationId: 'org-race', timezone: LAGOS });
        const findOne = jest.spyOn(AttendancePolicy, 'findOne')
            .mockResolvedValueOnce(null)
            .mockResolvedValue(winner);
        jest.spyOn(AttendancePolicy.prototype, 'save').mockRejectedValue(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));
        jest.spyOn(AttendancePolicy, 'updateOne').mockResolvedValue({});

        await expect(AttendancePolicy.getOrCreateDefault('org-race', 'Race Org', 'employee-1')).resolves.toBe(winner);
        expect(findOne).toHaveBeenCalledTimes(2);
    });

    test('other save errors are still thrown', async () => {
        AttendancePolicy.getOrCreateDefault.mockRestore();
        AttendancePolicy.findOne.mockRestore();
        jest.spyOn(AttendancePolicy, 'findOne').mockResolvedValue(null);
        jest.spyOn(AttendancePolicy.prototype, 'save').mockRejectedValue(new Error('database down'));

        await expect(AttendancePolicy.getOrCreateDefault('org-race')).rejects.toThrow('database down');
    });
});

describe('legacy entries without the new fields', () => {
    test('a same-day session still clocks out normally', async () => {
        seed('clock_in', '2026-11-20T08:00:00Z');
        at('2026-11-20T16:00:00Z');

        const response = await call('POST', '/out', {});

        expect(response.status).toBe(200);
        expect(response.body.hoursWorked).toBe(8);
        expect(clockEntries('clock_out')[0].missedClockOut).toBeUndefined();
    });

    test('unflagged incomplete sessions keep their original exceptions and totals', () => {
        const { sessions } = buildSessions([
            { entryType: 'clock_in', timestamp: new Date('2026-11-18T08:00:00Z') },
            { entryType: 'clock_in', timestamp: new Date('2026-11-19T08:00:00Z') },
            { entryType: 'clock_out', timestamp: new Date('2026-11-19T16:00:00Z') },
            { entryType: 'clock_in', timestamp: new Date('2026-11-20T08:00:00Z') },
        ]);
        expect(sessions.map(session => session.exceptions.map(item => [item.type, item.description]))).toEqual([
            [['duplicate_session', 'A new clock-in occurred before the previous session ended']],
            [],
            [['no_clock_out', 'Missing clock out']],
        ]);
    });

    test('getCurrentStatus treats an unflagged clock-in as the open session', async () => {
        seed('clock_in', '2026-11-20T08:00:00Z');
        await expect(TimeEntry.getCurrentStatus('employee-1', 'org-1')).resolves.toMatchObject({ isClockedIn: true });
    });
});

describe('SS-2: manager approval of a missed clock-out', () => {
    test('approval adds only the reported clock-out, closing an open break; other days are untouched', async () => {
        const thursday = seed('clock_in', '2026-11-19T08:00:00Z', { missedClockOut: true }); // flagged by SS-1 when Friday's clock-in happened
        seed('break_start', '2026-11-19T15:00:00Z');
        const friday = seed('clock_in', '2026-11-20T07:00:00Z');
        at('2026-11-20T09:00:00Z');
        const sent = await call('POST', `/missed-clock-out/${thursday._id}`, { endTime: '2026-11-19T16:00:00Z', note: 'Left after my break' });
        expect(sent.status).toBe(201);
        const before = store.length;

        const correction = pendingCorrection();
        const applied = await clockRouter.applyApprovedMissedClockOut({ ...correction.toObject(), userId: 'employee-1', organizationId: 'org-1', userEmail: 'employee@example.com', userName: 'Alex Morgan' });

        expect(applied.entryIds).toHaveLength(1);
        expect(store.length).toBe(before + 2); // one clock_out, one break_end
        const [clockOut] = clockEntries('clock_out');
        expect(clockOut.timestamp.toISOString()).toBe('2026-11-19T16:00:00.000Z');
        expect(clockOut).toMatchObject({ endSource: 'employee_reported', missedClockOut: true, note: 'Left after my break' });
        expect(clockEntries('break_end')[0].timestamp.toISOString()).toBe('2026-11-19T16:00:00.000Z');
        expect(store.includes(friday)).toBe(true);
        expect(friday.timestamp.toISOString()).toBe('2026-11-20T07:00:00.000Z');
    });

    test('a rejected fix brings the Fix it prompt back for that day', async () => {
        const clockIn = seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T07:30:00Z');
        await call('POST', '/out', { endTime: '2026-11-19T16:30:00Z', note: 'Left at 5:30' });
        expect(clockIn.missedClockOut).toBe(true);

        // As the review route does on rejection.
        const rejected = pendingCorrection();
        rejected.correctionRequest.decision = 'rejected';
        rejected.status = 'open';
        const status = await call('GET', '/status');
        expect(status.body.unresolvedMissedClockOuts).toEqual([
            expect.objectContaining({ entryId: String(clockIn._id), localDate: '2026-11-19' }),
        ]);
        expect(status.body.missedClockOutApproval.pending).toBeNull();

        const resend = await call('POST', `/missed-clock-out/${clockIn._id}`, { endTime: '2026-11-19T17:00:00Z', note: 'Left at 6pm' });
        expect(resend.status).toBe(201);
    });

    test('an approved fix shows the completed day, its hours and the approver', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        seed('break_start', '2026-11-19T12:00:00Z');
        seed('break_end', '2026-11-19T12:30:00Z');
        at('2026-11-20T07:30:00Z');
        await call('POST', '/out', { endTime: '2026-11-19T17:00:00Z', note: 'Forgot to clock out' });

        const correction = pendingCorrection();
        await clockRouter.applyApprovedMissedClockOut({ ...correction.toObject(), userId: 'employee-1', organizationId: 'org-1', userEmail: 'employee@example.com', userName: 'Alex Morgan' });
        correction.correctionRequest.decision = 'accepted';
        correction.correctionRequest.reviewedByName = 'Ngozi Bello';
        correction.correctionRequest.reviewedAt = new Date('2026-11-20T09:00:00Z');

        const status = await call('GET', '/status');
        expect(status.body.missedClockOutApproval).toEqual({
            pending: null,
            pendingList: [],
            rejected: null,
            completed: { date: '2026-11-19', hours: 8.5, approvedBy: 'Ngozi Bello' },
        });
    });
});
