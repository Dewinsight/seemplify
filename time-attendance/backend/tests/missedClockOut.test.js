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

const { TimeEntry, Timesheet, AttendancePolicy, EmployeeRoster, Shift, SchedulePublication } = require('../models');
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
    jest.spyOn(AttendancePolicy, 'findOne').mockImplementation(async () => policy);
    jest.spyOn(Shift, 'find').mockImplementation(() => query(() => shifts));
    jest.spyOn(SchedulePublication, 'findOne').mockImplementation(() => query(() => publication));
    jest.spyOn(Timesheet, 'findOne').mockImplementation(() => query(() => null));
    jest.spyOn(Timesheet, 'findOrCreateCurrentWeek').mockImplementation(async () => null);
    jest.spyOn(EmployeeRoster, 'findOne').mockImplementation(() => query(() => null));
}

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

function call(method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const req = { method, url, body, headers: {}, query: {}, on: () => {} };
        const res = {
            statusCode: 200,
            headers: {},
            status(code) { this.statusCode = code; return this; },
            setHeader(name, value) { this.headers[name] = value; },
            json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
        };
        clockRouter.handle(req, res, error => (error ? reject(error) : reject(new Error(`No route for ${method} ${url}`))));
    });
}

const clockEntries = type => store.filter(doc => doc.entryType === type);

beforeEach(() => {
    jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'performance', 'hrtime'],
    });
    store = [];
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

    test('records the reported end time with a missed clock-out flag', async () => {
        const clockIn = seed('clock_in', '2026-11-19T08:00:00Z');
        at('2026-11-20T07:30:00Z');

        const response = await call('POST', '/out', { endTime: '2026-11-19T16:30:00Z', note: 'Forgot to clock out' });

        expect(response.status).toBe(200);
        expect(response.body.hoursWorked).toBe(8.5);
        const [clockOut] = clockEntries('clock_out');
        expect(clockOut.timestamp.toISOString()).toBe('2026-11-19T16:30:00.000Z');
        expect(clockOut).toMatchObject({ endSource: 'employee_reported', missedClockOut: true });
        expect(clockOut.endReportedAt.toISOString()).toBe('2026-11-20T07:30:00.000Z');
        expect(clockIn.missedClockOut).toBe(true);

        const status = await call('GET', '/status');
        expect(status.body).toMatchObject({ isClockedIn: false, pendingMissedClockOut: null });
        expect(status.body.timeWorked.minutes).toBe(0);
    });

    test('closes an open break at the reported end time, not now', async () => {
        seed('clock_in', '2026-11-19T08:00:00Z');
        seed('break_start', '2026-11-19T15:00:00Z');
        at('2026-11-20T07:30:00Z');

        const response = await call('POST', '/out', { endTime: '2026-11-19T16:00:00Z' });

        expect(response.status).toBe(200);
        const [breakEnd] = clockEntries('break_end');
        expect(breakEnd.timestamp.toISOString()).toBe('2026-11-19T16:00:00.000Z');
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
        expect(saved.status).toBe(200);
        expect(clockEntries('clock_out')[0]).toMatchObject({ endSource: 'employee_reported', missedClockOut: true });

        const again = await call('POST', `/missed-clock-out/${yesterday._id}`, { endTime: '2026-11-19T17:30:00Z' });
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('ALREADY_CLOCKED_OUT');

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

        expect(response.status).toBe(200);
        expect(clockEntries('clock_out')[0].timestamp.toISOString()).toBe(expected);
        expect(response.body.missedClockOut.timezone).toBe(timezone);
    });

    test('an explicit UTC instant is still taken as given', async () => {
        policy = { ...policy, timezone: 'America/New_York' };
        seed('clock_in', '2026-11-19T06:00:00Z');
        at('2026-11-20T23:00:00Z');

        await call('POST', '/out', { endTime: '2026-11-19T17:30:00.000Z' });

        expect(clockEntries('clock_out')[0].timestamp.toISOString()).toBe('2026-11-19T17:30:00.000Z');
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
