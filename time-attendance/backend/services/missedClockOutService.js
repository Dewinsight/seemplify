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

// The policy's longest normal shift (the same limit used for long-shift
// exceptions and auto clock-out). A clock-in open longer than this, started on
// an earlier day, is a missed clock-out; shorter overnight shifts are not.
function maxShiftHours(policy = {}) {
    return Number(policy?.clockSettings?.autoClockOut?.afterHours || 10);
}

function isStaleClockIn(entry, { policy, timezone = 'UTC', now = new Date() } = {}) {
    if (!entry || entry.entryType !== 'clock_in') return false;
    const startedAt = new Date(entry.timestamp);
    return startedAt < localDayBounds(now, timezone).start
        && now - startedAt > maxShiftHours(policy) * 60 * 60 * 1000;
}

// Most recent clock-in that never got a clock-out: either still open and
// stale, or followed by a later clock-in. Entries must be clock_in/clock_out
// sorted oldest first.
function findUnclosedClockIn(entries = [], { policy, timezone = 'UTC', now = new Date() } = {}) {
    const todayStart = localDayBounds(now, timezone).start;
    let open = null;
    let unclosed = null;
    for (const entry of entries) {
        if (entry.entryType === 'clock_in') {
            if (open && new Date(open.timestamp) < todayStart) unclosed = open;
            open = entry;
        } else if (entry.entryType === 'clock_out') {
            open = null;
        }
    }
    if (isStaleClockIn(open, { policy, timezone, now })) unclosed = open;
    return unclosed;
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
function summarizeMissedClockOut({ unclosedClockIn, openException, pendingException, completedException, timezone = 'UTC' }) {
    let missed = null;

    if (unclosedClockIn) {
        // A clock-in from an earlier day that was never closed.
        missed = { date: localDateKey(unclosedClockIn.timestamp, timezone), clockInAt: new Date(unclosedClockIn.timestamp).toISOString(), source: 'open_session' };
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
    findUnclosedClockIn,
    isStaleClockIn,
    maxShiftHours,
    localDateKey,
    summarizeMissedClockOut,
};
