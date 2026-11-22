const { format } = require('date-fns');
const { utcToZonedTime } = require('date-fns-tz');
const { localDayBounds } = require('./timeCalculationService');

// How long the "your attendance is complete" confirmation stays on the clock screen.
const COMPLETED_NOTICE_DAYS = 7;

function localDateKey(date, timezone = 'UTC') {
    return format(utcToZonedTime(new Date(date), timezone || 'UTC'), 'yyyy-MM-dd');
}

function utcDateKey(date) {
    return new Date(date).toISOString().slice(0, 10);
}

// Worked hours for corrected times: clock-in to clock-out, minus any break.
function correctionHours(changes = {}) {
    const span = (start, end) => (start && end ? Math.max(0, new Date(end) - new Date(start)) : 0);
    const milliseconds = span(changes.clockIn, changes.clockOut) - span(changes.breakStart, changes.breakEnd);
    return Math.round((Math.max(0, milliseconds) / 3600000) * 100) / 100;
}

function correctionDate(exception) {
    return exception.correctionRequest?.requestedChanges?.workDate || utcDateKey(exception.occurrenceDate);
}

/**
 * Works out what the clock screen should tell the employee about a missed
 * clock-out (SS-2):
 * - missed: a past day has a clock-in with no clock-out ("Fix it")
 * - pending: a fix was sent and is waiting for the manager
 * - completed: a fix was approved recently ("attendance is complete")
 */
function summarizeMissedClockOut({ clockStatus, openException, pendingException, completedException, timezone = 'UTC', now = new Date() }) {
    let missed = null;
    const lastEntry = clockStatus?.lastEntry;
    const todayStart = localDayBounds(now, timezone).start;

    if (clockStatus?.isClockedIn && lastEntry?.entryType === 'clock_in' && new Date(lastEntry.timestamp) < todayStart) {
        // Still clocked in from an earlier day.
        missed = { date: localDateKey(lastEntry.timestamp, timezone), clockInAt: new Date(lastEntry.timestamp).toISOString(), source: 'open_session' };
    } else if (openException) {
        missed = { date: utcDateKey(openException.occurrenceDate), exceptionId: String(openException._id), source: 'exception' };
    }

    const pending = pendingException ? { date: correctionDate(pendingException) } : null;
    // A fix already waiting for approval replaces the "Fix it" prompt for that day.
    if (missed && pending && missed.date === pending.date) missed = null;

    const completed = completedException
        ? {
            date: correctionDate(completedException),
            hours: correctionHours(completedException.correctionRequest?.requestedChanges),
            approvedBy: completedException.correctionRequest?.reviewedByName || null,
        }
        : null;

    return { missed, pending, completed };
}

module.exports = {
    COMPLETED_NOTICE_DAYS,
    correctionHours,
    localDateKey,
    summarizeMissedClockOut,
};
