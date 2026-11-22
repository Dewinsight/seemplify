const Timesheet = require('../models/Timesheet');
const {
    correctionHours,
    findUnclosedClockIn,
    isStaleClockIn,
    localDateKey,
    maxShiftHours,
    summarizeMissedClockOut,
} = require('../services/missedClockOutService');

// Sunday 22 Nov 2026, 11:00 in Lagos (UTC+1)
const now = new Date('2026-11-22T10:00:00Z');
const timezone = 'Africa/Lagos';
const policy = {};
const clockIn = (timestamp) => ({ entryType: 'clock_in', timestamp: new Date(timestamp) });
const clockOut = (timestamp) => ({ entryType: 'clock_out', timestamp: new Date(timestamp) });
const correction = (overrides = {}) => ({
    _id: 'exception-1',
    occurrenceDate: new Date('2026-11-20T00:00:00Z'),
    correctionRequest: {
        requestedChanges: {
            workDate: '2026-11-20',
            clockIn: new Date('2026-11-20T07:30:00Z'),
            clockOut: new Date('2026-11-20T16:00:00Z'),
        },
        reviewedByName: 'Ngozi Bello',
        ...overrides,
    },
});

describe('SS-2: which clock-ins count as a missed clock-out', () => {
    test('uses the policy maximum shift, 10 hours by default', () => {
        expect(maxShiftHours({})).toBe(10);
        expect(maxShiftHours({ clockSettings: { autoClockOut: { afterHours: 12 } } })).toBe(12);
    });

    test('a clock-in from Friday still open on Sunday is a missed clock-out', () => {
        expect(isStaleClockIn(clockIn('2026-11-20T07:30:00Z'), { policy, timezone, now })).toBe(true);
    });

    test('a night shift that started last night is not a missed clock-out', () => {
        // Clocked in Sat 21 Nov 22:00 Lagos; at 06:00 Sunday it has been open 8 hours
        const sixAm = new Date('2026-11-22T05:00:00Z');
        expect(isStaleClockIn(clockIn('2026-11-21T21:00:00Z'), { policy, timezone, now: sixAm })).toBe(false);
    });

    test('a clock-in from this morning is not a missed clock-out', () => {
        expect(isStaleClockIn(clockIn('2026-11-22T07:00:00Z'), { policy, timezone, now })).toBe(false);
    });

    test('a clock-out is never stale', () => {
        expect(isStaleClockIn(clockOut('2026-11-20T16:00:00Z'), { policy, timezone, now })).toBe(false);
    });
});

describe('SS-2: finding the day to fix', () => {
    test('finds a stale open clock-in', () => {
        const friday = clockIn('2026-11-20T07:30:00Z');
        expect(findUnclosedClockIn([friday], { policy, timezone, now })).toBe(friday);
    });

    test('still finds the missed day after the employee clocks in today', () => {
        const friday = clockIn('2026-11-20T07:30:00Z');
        const today = clockIn('2026-11-22T07:00:00Z');
        expect(findUnclosedClockIn([friday, today], { policy, timezone, now })).toBe(friday);
    });

    test('finds nothing when every clock-in was closed', () => {
        const entries = [clockIn('2026-11-20T07:30:00Z'), clockOut('2026-11-20T16:00:00Z'), clockIn('2026-11-22T07:00:00Z')];
        expect(findUnclosedClockIn(entries, { policy, timezone, now })).toBeNull();
    });

    test('finds nothing for an ongoing night shift', () => {
        const sixAm = new Date('2026-11-22T05:00:00Z');
        expect(findUnclosedClockIn([clockIn('2026-11-21T21:00:00Z')], { policy, timezone, now: sixAm })).toBeNull();
    });
});

describe('SS-2: what the clock screen shows', () => {
    test('shows "Fix it" for the missed day', () => {
        expect(summarizeMissedClockOut({ unclosedClockIn: clockIn('2026-11-20T07:30:00Z'), timezone })).toEqual({
            missed: { date: '2026-11-20', clockInAt: '2026-11-20T07:30:00.000Z', source: 'open_session' },
            pending: null,
            completed: null,
        });
    });

    test('uses the organization timezone for the date', () => {
        // 23:30 UTC on Sat 21 Nov is 00:30 on Sun 22 Nov in Lagos
        expect(summarizeMissedClockOut({ unclosedClockIn: clockIn('2026-11-21T23:30:00Z'), timezone }).missed.date).toBe('2026-11-22');
        expect(summarizeMissedClockOut({ unclosedClockIn: clockIn('2026-11-21T23:30:00Z'), timezone: 'UTC' }).missed.date).toBe('2026-11-21');
    });

    test('flags an open missed clock-out exception when no clock-in is open', () => {
        const openException = { _id: 'exception-9', occurrenceDate: new Date('2026-11-18T00:00:00Z') };
        expect(summarizeMissedClockOut({ openException, timezone }).missed).toEqual({
            date: '2026-11-18', exceptionId: 'exception-9', source: 'exception',
        });
    });

    test('shows "awaiting approval" instead of "Fix it" once a fix is sent for that day', () => {
        const summary = summarizeMissedClockOut({
            unclosedClockIn: clockIn('2026-11-20T07:30:00Z'),
            pendingException: correction({ decision: 'pending' }),
            timezone,
        });
        expect(summary.missed).toBeNull();
        expect(summary.pending).toEqual({ date: '2026-11-20' });
    });

    test('keeps "Fix it" for a different day than the pending fix', () => {
        const summary = summarizeMissedClockOut({
            unclosedClockIn: clockIn('2026-11-21T07:30:00Z'),
            pendingException: correction({ decision: 'pending' }),
            timezone,
        });
        expect(summary.missed).toMatchObject({ date: '2026-11-21' });
        expect(summary.pending).toEqual({ date: '2026-11-20' });
    });

    test('reports the approved day, its hours and who approved it', () => {
        const summary = summarizeMissedClockOut({ completedException: correction({ decision: 'accepted' }), timezone });
        expect(summary.completed).toEqual({ date: '2026-11-20', hours: 8.5, approvedBy: 'Ngozi Bello' });
    });
});

describe('correctionHours', () => {
    test('counts clock-in to clock-out minus the break', () => {
        expect(correctionHours({
            clockIn: '2026-11-20T08:00:00Z', clockOut: '2026-11-20T17:00:00Z',
            breakStart: '2026-11-20T12:00:00Z', breakEnd: '2026-11-20T12:30:00Z',
        })).toBe(8.5);
    });

    test('returns 0 when times are missing', () => {
        expect(correctionHours({})).toBe(0);
    });
});

describe('localDateKey', () => {
    test('formats a moment as the local calendar date', () => {
        expect(localDateKey('2026-11-21T23:30:00Z', 'Africa/Lagos')).toBe('2026-11-22');
        expect(localDateKey('2026-11-21T23:30:00Z', 'UTC')).toBe('2026-11-21');
    });
});

describe('timesheet audit log', () => {
    test('accepts the correction_applied entry written when a manager approves a correction', () => {
        const timesheet = new Timesheet({
            organizationId: 'org-1', userId: 'employee-1', userEmail: 'employee@example.com', userName: 'Employee One',
            startDate: new Date('2026-11-16T00:00:00Z'), endDate: new Date('2026-11-22T00:00:00Z'),
            weekNumber: 47, year: 2026,
        });
        timesheet.addAuditLog('correction_applied', 'manager-1', 'Ngozi Bello', 'Confirmed', '2026-11-20');
        const error = timesheet.validateSync();
        expect(error?.errors?.['auditLog.0.action']).toBeUndefined();
    });
});
