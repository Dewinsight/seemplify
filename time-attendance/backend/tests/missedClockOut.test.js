const Timesheet = require('../models/Timesheet');
const { correctionHours, localDateKey, summarizeMissedClockOut } = require('../services/missedClockOutService');

// Sunday 22 Nov 2026, 11:00 in Lagos (UTC+1)
const now = new Date('2026-11-22T10:00:00Z');
const timezone = 'Africa/Lagos';
const clockedIn = (timestamp) => ({ isClockedIn: true, lastEntry: { entryType: 'clock_in', timestamp: new Date(timestamp) } });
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

describe('SS-2: missed clock-out on the clock screen', () => {
    test('flags a clock-in from an earlier day that was never closed', () => {
        // Clocked in Fri 20 Nov 08:30 Lagos time, still open on Sunday
        expect(summarizeMissedClockOut({ clockStatus: clockedIn('2026-11-20T07:30:00Z'), timezone, now })).toEqual({
            missed: { date: '2026-11-20', clockInAt: '2026-11-20T07:30:00.000Z', source: 'open_session' },
            pending: null,
            completed: null,
        });
    });

    test('does not flag someone who clocked in today', () => {
        // Sun 22 Nov 08:00 Lagos time
        expect(summarizeMissedClockOut({ clockStatus: clockedIn('2026-11-22T07:00:00Z'), timezone, now }).missed).toBeNull();
    });

    test('uses the organization timezone to decide what "today" is', () => {
        // 23:30 UTC on Sat 21 Nov is 00:30 on Sun 22 Nov in Lagos: that is today, not a missed day
        expect(summarizeMissedClockOut({ clockStatus: clockedIn('2026-11-21T23:30:00Z'), timezone, now }).missed).toBeNull();
        // The same moment is still Saturday in UTC, so it is a missed day there
        expect(summarizeMissedClockOut({ clockStatus: clockedIn('2026-11-21T23:30:00Z'), timezone: 'UTC', now }).missed)
            .toMatchObject({ date: '2026-11-21' });
    });

    test('flags an open missed clock-out exception when not clocked in', () => {
        const openException = { _id: 'exception-9', occurrenceDate: new Date('2026-11-18T00:00:00Z') };
        expect(summarizeMissedClockOut({ clockStatus: { isClockedIn: false }, openException, timezone, now }).missed).toEqual({
            date: '2026-11-18', exceptionId: 'exception-9', source: 'exception',
        });
    });

    test('shows "awaiting approval" instead of "Fix it" once a fix is sent for that day', () => {
        const summary = summarizeMissedClockOut({
            clockStatus: clockedIn('2026-11-20T07:30:00Z'),
            pendingException: correction({ decision: 'pending' }),
            timezone,
            now,
        });
        expect(summary.missed).toBeNull();
        expect(summary.pending).toEqual({ date: '2026-11-20' });
    });

    test('keeps "Fix it" for a different day than the pending fix', () => {
        const summary = summarizeMissedClockOut({
            clockStatus: clockedIn('2026-11-21T07:30:00Z'),
            pendingException: correction({ decision: 'pending' }),
            timezone,
            now,
        });
        expect(summary.missed).toMatchObject({ date: '2026-11-21' });
        expect(summary.pending).toEqual({ date: '2026-11-20' });
    });

    test('reports the approved day, its hours and who approved it', () => {
        const summary = summarizeMissedClockOut({ clockStatus: { isClockedIn: false }, completedException: correction({ decision: 'accepted' }), timezone, now });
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
