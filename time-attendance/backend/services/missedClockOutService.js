const { formatInTimeZone, zonedTimeToUtc } = require('date-fns-tz');
const { normalizeTimeZone } = require('./timeCalculationService');

/**
 * Missed clock-out handling (SS-1).
 *
 * An open clock-in from an earlier local day must never be closed "now" and
 * must never add hours to today. This module decides when an open session is
 * stale and validates the end time an employee reports for it.
 *
 * Rule (in the organisation's attendance-policy timezone):
 *   1. Clock-in on today's local date            -> normal session.
 *   2. Published schedule covers the clock-in    -> normal only while it sits
 *      inside a scheduled shift (clock-in from the early window up to shift
 *      end) and "now" is no later than shift end + SCHEDULED_SHIFT_OVERRUN_HOURS.
 *      Otherwise it needs resolution.
 *   3. No published schedule                     -> normal while the session is
 *      no longer than the maximum plausible shift length (the auto clock-out
 *      threshold, default 10h, used even when auto clock-out is switched off).
 *      Longer sessions need resolution.
 */

const DEFAULT_MAX_SHIFT_HOURS = 10;
const SCHEDULED_SHIFT_OVERRUN_HOURS = 4;
const DEFAULT_EARLY_CLOCK_IN_MINUTES = 60;
const UNRESOLVED_LOOKBACK_DAYS = 14;

const HOUR_MS = 60 * 60 * 1000;

function toDate(value) {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function policyTimeZone(policy) {
    return normalizeTimeZone(policy?.timezone || 'UTC');
}

function localDateKey(value, timeZone) {
    return formatInTimeZone(new Date(value), normalizeTimeZone(timeZone), 'yyyy-MM-dd');
}

function maxShiftHours(policy) {
    const configured = Number(policy?.clockSettings?.autoClockOut?.afterHours);
    return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX_SHIFT_HOURS;
}

function earlyClockInMinutes(policy) {
    const configured = Number(policy?.clockSettings?.earliestClockInMinutes);
    return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_EARLY_CLOCK_IN_MINUTES;
}

function findCoveringShift(clockInAt, shifts, policy) {
    const early = earlyClockInMinutes(policy) * 60 * 1000;
    return (shifts || []).find(shift => {
        const start = toDate(shift?.startAt);
        const end = toDate(shift?.endAt);
        if (!start || !end) return false;
        return start.getTime() - early <= clockInAt.getTime() && clockInAt < end;
    }) || null;
}

/**
 * Decide whether an open clock-in can be closed normally or needs the
 * missed clock-out flow.
 */
function classifyOpenSession({ clockIn, now = new Date(), policy = {}, shifts = [], schedulePublished = false }) {
    const clockInAt = toDate(clockIn?.timestamp);
    const at = toDate(now) || new Date();
    const timezone = policyTimeZone(policy);
    const limitHours = maxShiftHours(policy);
    const base = {
        timezone,
        maxShiftHours: limitHours,
        clockInDate: clockInAt ? localDateKey(clockInAt, timezone) : null,
        today: localDateKey(at, timezone),
    };
    if (!clockInAt) return { ...base, requiresResolution: false, reason: 'unknown_clock_in' };
    if (base.clockInDate >= base.today) return { ...base, requiresResolution: false, reason: 'same_day' };

    if (schedulePublished) {
        const shift = findCoveringShift(clockInAt, shifts, policy);
        if (shift && at.getTime() <= new Date(shift.endAt).getTime() + SCHEDULED_SHIFT_OVERRUN_HOURS * HOUR_MS) {
            return { ...base, requiresResolution: false, reason: 'scheduled_shift', shiftId: shift._id ? String(shift._id) : undefined };
        }
        return { ...base, requiresResolution: true, reason: 'earlier_day_outside_scheduled_shift' };
    }

    const elapsedHours = (at - clockInAt) / HOUR_MS;
    if (elapsedHours <= limitHours) {
        return { ...base, requiresResolution: false, reason: 'within_max_shift_length' };
    }
    return { ...base, requiresResolution: true, reason: 'earlier_day_beyond_max_shift_length' };
}

// "2026-11-19T17:30" (no zone or offset) is wall-clock time as typed in the
// end-time picker. It is read in the organisation's attendance timezone, never
// in the browser's or the server's zone.
const WALL_CLOCK_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/;

function parseReportedEndTime(value, timeZone) {
    if (typeof value === 'string' && WALL_CLOCK_PATTERN.test(value.trim())) {
        return toDate(zonedTimeToUtc(value.trim(), normalizeTimeZone(timeZone)));
    }
    return toDate(value);
}

/**
 * Validate the end time an employee reports for a missed clock-out.
 * `laterEntries` are every entry recorded after the clock-in (any type).
 * `timezone` is the organisation timezone used for wall-clock input.
 */
function validateReportedEndTime({ value, clockIn, now = new Date(), laterEntries = [], timezone = 'UTC' }) {
    if (value === undefined || value === null || value === '') {
        return { ok: false, status: 409, code: 'MISSED_CLOCK_OUT_END_TIME_REQUIRED', error: 'Enter the time you actually stopped working.' };
    }
    const endTime = parseReportedEndTime(value, timezone);
    if (!endTime) return { ok: false, status: 400, code: 'INVALID_END_TIME', error: 'The end time is not a valid date and time.' };
    const clockInAt = toDate(clockIn?.timestamp);
    if (!clockInAt || endTime <= clockInAt) {
        return { ok: false, status: 400, code: 'END_TIME_BEFORE_CLOCK_IN', error: 'The end time must be after you clocked in.' };
    }
    if (endTime > (toDate(now) || new Date())) {
        return { ok: false, status: 400, code: 'END_TIME_IN_FUTURE', error: 'The end time cannot be in the future.' };
    }
    const ordered = [...(laterEntries || [])]
        .filter(entry => toDate(entry?.timestamp) && new Date(entry.timestamp) > clockInAt)
        .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    const nextClockIn = ordered.find(entry => entry.entryType === 'clock_in');
    const sessionEntries = nextClockIn
        ? ordered.filter(entry => new Date(entry.timestamp) < new Date(nextClockIn.timestamp))
        : ordered;
    if (sessionEntries.some(entry => entry.entryType === 'clock_out')) {
        return { ok: false, status: 409, code: 'ALREADY_CLOCKED_OUT', error: 'This session already has a clock-out.' };
    }
    if (nextClockIn && endTime > new Date(nextClockIn.timestamp)) {
        return { ok: false, status: 400, code: 'END_TIME_OVERLAPS_LATER_ENTRY', error: 'The end time must be before your next clock-in.' };
    }
    const lastSessionEntry = sessionEntries[sessionEntries.length - 1];
    if (lastSessionEntry && endTime <= new Date(lastSessionEntry.timestamp)) {
        return { ok: false, status: 400, code: 'END_TIME_OVERLAPS_LATER_ENTRY', error: 'The end time must be after the breaks recorded in that session.' };
    }
    const openBreak = [...sessionEntries].reverse().find(entry => ['break_start', 'break_end'].includes(entry.entryType));
    return { ok: true, endTime, openBreak: openBreak?.entryType === 'break_start' ? openBreak : null, nextClockIn: nextClockIn || null };
}

/**
 * classifyOpenSession plus the published schedule lookup. Only queries the
 * schedule when the clock-in is from an earlier local day.
 */
async function classifyCurrentOpenSession(clockInEntry, policy, userId, organizationId, now = new Date()) {
    const quick = classifyOpenSession({ clockIn: clockInEntry, now, policy });
    if (quick.reason === 'same_day' || quick.reason === 'unknown_clock_in') return quick;
    if (policy?.schedulingSettings?.usePublishedShiftsAsAttendanceSchedule === false) return quick;

    const { Shift, SchedulePublication } = require('../models');
    const clockInAt = new Date(clockInEntry.timestamp);
    const [publication, shifts] = await Promise.all([
        SchedulePublication.findOne({
            organizationId,
            periodStart: { $lte: clockInAt },
            periodEnd: { $gt: clockInAt },
        }).lean(),
        Shift.find({
            organizationId,
            userId,
            status: { $in: ['published', 'completed'] },
            startAt: { $lte: new Date(clockInAt.getTime() + 24 * HOUR_MS) },
            endAt: { $gt: clockInAt },
        }).sort({ startAt: 1 }).lean(),
    ]);
    return classifyOpenSession({
        clockIn: clockInEntry,
        now,
        policy,
        shifts: shifts || [],
        schedulePublished: Boolean(publication),
    });
}

/** Clock-in entries flagged as missed clock-outs are no longer the active session. */
function isActiveClockIn(entry) {
    return entry?.entryType === 'clock_in' && !entry.missedClockOut;
}

function summarizeMissedSession(clockIn, classification, latestAllowed) {
    return {
        entryId: clockIn?._id ? String(clockIn._id) : undefined,
        clockInAt: clockIn?.timestamp,
        localDate: classification?.clockInDate,
        timezone: classification?.timezone,
        latestAllowed: latestAllowed || undefined,
        reason: classification?.reason,
    };
}

module.exports = {
    DEFAULT_MAX_SHIFT_HOURS,
    SCHEDULED_SHIFT_OVERRUN_HOURS,
    UNRESOLVED_LOOKBACK_DAYS,
    classifyCurrentOpenSession,
    classifyOpenSession,
    findCoveringShift,
    isActiveClockIn,
    localDateKey,
    maxShiftHours,
    parseReportedEndTime,
    policyTimeZone,
    summarizeMissedSession,
    validateReportedEndTime,
};
