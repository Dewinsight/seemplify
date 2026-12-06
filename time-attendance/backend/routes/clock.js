const express = require('express');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const router = express.Router();
const {
    requireAuth,
    requireOrganization,
    isHRAdmin,
    isLineManager,
    isDepartmentHead,
    getDepartmentHeadScope,
} = require('../middleware/auth');
const { TimeEntry, Timesheet, AttendancePolicy, EmployeeRoster, Shift, SchedulePublication, AttendanceException } = require('../models');
const { resolveCorrectionReviewers, notifyCorrectionRequested } = require('./exceptions');
const crypto = require('crypto');
const geofenceService = require('../services/geofenceService');
const { enrichLocationWithAddress } = require('../services/geocodingService');
const { startOfWeek, endOfWeek, getISOWeek, getYear } = require('date-fns');
const { evaluateClockIn, evaluateLocationPolicy, buildPolicySummary } = require('../services/attendanceRulesService');
const attendanceEvents = require('../services/attendanceEventService');
const { buildSessions, localDayBounds } = require('../services/timeCalculationService');
const {
    UNRESOLVED_LOOKBACK_DAYS,
    classifyCurrentOpenSession,
    classifyOpenSession,
    localDateKey,
    missedClockOutApprovalSummary,
    policyTimeZone,
    reviewerLabel,
    summarizeMissedSession,
    validateReportedEndTime,
} = require('../services/missedClockOutService');
const {
    getLockedPeriodDisposition,
    ensureVersionedAdjustment,
} = require('../services/lockedPeriodAdjustmentService');

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

function rateLimitExceeded(_req, res, _next, options) {
    res.status(options.statusCode).json({
        error: 'Too many missed clock-out requests. Please wait a few minutes and try again.',
        code: 'RATE_LIMITED',
    });
}

// Reporting a missed clock-out end time is a rare, manual action. Limit it per
// user (falling back to the client IP, the library's default key, before a
// user is known) so the route cannot be used to hammer the database.
function createMissedClockOutLimiter(options = {}) {
    return rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: 30,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`),
        handler: rateLimitExceeded,
        ...options,
    });
}

// Generous per-IP limit that runs before authentication (which may call the
// Identity Provider) for the same route.
function createMissedClockOutPreAuthLimiter(options = {}) {
    return rateLimit({
        windowMs: RATE_LIMIT_WINDOW_MS,
        limit: 300,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        handler: rateLimitExceeded,
        ...options,
    });
}

const missedClockOutLimiter = createMissedClockOutLimiter();
router.use('/missed-clock-out', createMissedClockOutPreAuthLimiter());

// Apply auth middleware to all clock routes
router.use(requireAuth);
router.use(requireOrganization);

function localTimeText(value, timezone) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).format(new Date(value));
}

async function policyForPublishedShift(policyDocument, userId, organizationId, now = new Date()) {
    const policy = policyDocument?.toObject ? policyDocument.toObject() : { ...(policyDocument || {}) };
    if (policy.schedulingSettings?.usePublishedShiftsAsAttendanceSchedule === false) return policy;
    const bounds = localDayBounds(now, policyTimeZone(policy));
    const [shifts, publication] = await Promise.all([
        Shift.find({
            organizationId,
            userId,
            status: { $in: ['published', 'completed'] },
            startAt: { $lte: bounds.end },
            endAt: { $gt: bounds.start },
        }).sort({ startAt: 1 }).lean(),
        SchedulePublication.findOne({
            organizationId,
            periodStart: { $lte: bounds.end },
            periodEnd: { $gt: bounds.start },
        }).lean(),
    ]);
    if (!publication) return policy;
    const shift = shifts.find(item => new Date(item.startAt) <= now && new Date(item.endAt) > now)
        || shifts.find(item => new Date(item.startAt) > now)
        || shifts[shifts.length - 1];
    if (!shift) {
        return {
            ...policy,
            workSchedule: { ...policy.workSchedule, workDays: [] },
        };
    }
    const timezone = shift.timezone || policyTimeZone(policy);
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'short' }).format(now);
    const dayOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
    return {
        ...policy,
        timezone,
        workSchedule: {
            ...policy.workSchedule,
            type: 'fixed',
            workDays: [dayOfWeek],
            defaultShift: {
                ...(policy.workSchedule?.defaultShift || {}),
                startTime: localTimeText(shift.startAt, timezone),
                endTime: localTimeText(shift.endAt, timezone),
                breakDuration: shift.breakMinutes,
                scheduledShiftId: String(shift._id),
                startAt: shift.startAt,
                endAt: shift.endAt,
            },
        },
    };
}

// Authenticated event stream used by the hub for near-instant cross-app updates.
router.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: ready\ndata: ${JSON.stringify({ connected: true })}\n\n`);
    const unsubscribe = attendanceEvents.subscribe(req.user.id, req.organizationId, res);
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 20000);
    req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
    });
});

function hasCoordinates(location) {
    return Number.isFinite(Number(location?.latitude)) && Number.isFinite(Number(location?.longitude));
}

async function validateClockLocation(location, organizationId, action, suppliedPolicy = null) {
    const policy = suppliedPolicy || await AttendancePolicy.getOrCreateDefault(organizationId);
    const rule = evaluateLocationPolicy(policy, {
        hasLocation: hasCoordinates(location),
        accuracy: location?.accuracy,
    });
    if (!rule.allowed) {
        const accuracyError = rule.code === 'LOCATION_ACCURACY_TOO_LOW';
        return {
            ok: false,
            status: 400,
            error: accuracyError
                ? `Location accuracy must be within ${rule.maximumAccuracyMeters}m to record attendance`
                : 'Location is required by your organization attendance policy',
            code: rule.code,
        };
    }
    if (!rule.shouldValidate) return { ok: true, verified: rule.enabled ? false : undefined, policy, warnings: rule.warnings };

    const validation = await geofenceService.validateLocation(Number(location.latitude), Number(location.longitude), organizationId);
    if (!validation.isValid && rule.enforced) {
        return { ok: false, status: 403, error: `${action} is not allowed from this location`, code: 'OUTSIDE_GEOFENCE', details: validation };
    }
    const warnings = validation.isValid ? rule.warnings : [...rule.warnings, validation.reason || 'Location was outside the configured geofence.'];
    return { ok: true, verified: validation.isValid, validation, policy, warnings };
}

async function ensureAttendanceEligible(userId, organizationId) {
    const roster = await EmployeeRoster.findOne({ organizationId, userId }).lean();
    if (!roster) return { allowed: true, reason: 'legacy_roster_pending' };
    if (roster.status === 'inactive') return { allowed: false, code: 'EMPLOYMENT_INACTIVE', error: 'Your organization membership is inactive' };
    if (roster.effectiveExitAt && new Date(roster.effectiveExitAt) <= new Date()) {
        return { allowed: false, code: 'EMPLOYMENT_ENDED', error: 'Attendance recording ended at your effective exit time' };
    }
    return { allowed: true, roster };
}

async function findLockedTimesheetAt(userId, organizationId, timestamp = new Date()) {
    return Timesheet.findOne({
        userId,
        organizationId,
        startDate: { $lte: timestamp },
        endDate: { $gte: timestamp },
        status: { $in: ['approved', 'locked', 'payroll_pending', 'payroll_exported'] },
    }).sort({ version: -1, updatedAt: -1 });
}

function protectedPeriodMetadata(timesheet, reason) {
    if (!timesheet) return undefined;
    return {
        sourceTimesheetId: timesheet._id,
        sourceTimesheetStatus: timesheet.status,
        sourceTimesheetVersion: timesheet.version || 1,
        state: 'pending',
        reason,
        recordedAt: new Date(),
    };
}

async function completeProtectedPeriodAdjustment({ entry, timesheet, disposition, req, action }) {
    if (!disposition.requiresAdjustment || !timesheet) return null;
    try {
        const result = await ensureVersionedAdjustment({
            sourceTimesheet: timesheet,
            entry,
            actor: { userId: req.user.id, userName: req.user.name },
            action,
            reason: disposition.reason,
        });
        entry.protectedPeriodAdjustment.state = 'version_created';
        entry.protectedPeriodAdjustment.adjustmentTimesheetId = result.adjustment._id;
        await entry.save();
        return {
            required: true,
            state: 'version_created',
            timesheetId: result.adjustment._id,
            version: result.adjustment.version,
            created: result.created,
        };
    } catch (error) {
        // Ending attendance is safety-critical. The terminal event is already
        // durable and must remain successful even if correction creation needs
        // a later retry or manager review.
        console.error('Protected-period adjustment creation failed:', error);
        return {
            required: true,
            state: 'pending_manager_review',
            sourceTimesheetId: timesheet._id,
        };
    }
}

const DAY_MS = 24 * 60 * 60 * 1000;
// How long the "attendance complete" confirmation stays on the clock screen (SS-2).
const COMPLETED_NOTICE_DAYS = 7;

async function findUnresolvedMissedClockOuts(userId, organizationId, timezone, now = new Date()) {
    const flagged = await TimeEntry.find({
        userId,
        organizationId,
        entryType: 'clock_in',
        missedClockOut: true,
        timestamp: { $gte: new Date(now.getTime() - UNRESOLVED_LOOKBACK_DAYS * DAY_MS) },
    }).sort({ timestamp: -1 }).lean();
    const pendingClockIns = new Set((await AttendanceException.distinct('correctionRequest.requestedChanges.clockIn', {
        organizationId,
        userId,
        type: 'missed_clock_out',
        status: 'correction_requested',
    })).map((value) => new Date(value).getTime()));
    const unresolved = [];
    for (const clockIn of flagged) {
        const next = await TimeEntry.findOne({
            userId,
            organizationId,
            entryType: { $in: ['clock_in', 'clock_out'] },
            timestamp: { $gt: clockIn.timestamp },
        }).sort({ timestamp: 1 }).lean();
        // A flagged clock-in with nothing after it (for example a rejected fix) still needs an end time.
        if (next?.entryType === 'clock_out') continue;
        // A fix already sent to the manager for this clock-in is no longer asked for again (SS-2).
        if (pendingClockIns.has(new Date(clockIn.timestamp).getTime())) continue;
        unresolved.push({
            entryId: String(clockIn._id),
            clockInAt: clockIn.timestamp,
            localDate: localDateKey(clockIn.timestamp, timezone),
            timezone,
            latestAllowed: next?.timestamp || now,
        });
    }
    return unresolved;
}

function pendingCorrectionFor(userId, organizationId, clockInAt) {
    return AttendanceException.exists({
        organizationId,
        userId,
        type: 'missed_clock_out',
        status: 'correction_requested',
        'correctionRequest.decision': { $in: ['pending', 'applying'] },
        'correctionRequest.requestedChanges.clockIn': new Date(clockInAt),
    });
}

// SS-2: the clock screen's "awaiting approval" and "attendance complete" lines.
async function missedClockOutApproval(userId, organizationId, now = new Date()) {
    const filter = { organizationId, userId, type: 'missed_clock_out', 'correctionRequest.requestedChanges.clockOut': { $exists: true } };
    const [pendingExceptions, completedException, rejectedException] = await Promise.all([
        AttendanceException.find({ ...filter, status: 'correction_requested', 'correctionRequest.decision': 'pending' })
            .sort({ 'correctionRequest.requestedAt': -1 }).limit(14).lean(),
        AttendanceException.findOne({
            ...filter,
            'correctionRequest.decision': 'accepted',
            'correctionRequest.reviewedAt': { $gte: new Date(now.getTime() - COMPLETED_NOTICE_DAYS * DAY_MS) },
        }).sort({ 'correctionRequest.reviewedAt': -1 }).lean(),
        AttendanceException.findOne({
            ...filter,
            status: 'open',
            'correctionRequest.decision': 'rejected',
            'correctionRequest.reviewedAt': { $gte: new Date(now.getTime() - COMPLETED_NOTICE_DAYS * DAY_MS) },
        }).sort({ 'correctionRequest.reviewedAt': -1 }).lean(),
    ]);
    // Hours of the approved day from its real entries, so breaks are left out.
    let completedHours;
    if (completedException) {
        const { clockIn, clockOut } = completedException.correctionRequest.requestedChanges;
        const entries = await TimeEntry.find({ userId, organizationId, timestamp: { $gte: new Date(clockIn), $lte: new Date(clockOut) } })
            .sort({ timestamp: 1 }).lean();
        let breakMs = 0;
        let breakStart = null;
        for (const entry of entries) {
            if (entry.entryType === 'break_start') breakStart = new Date(entry.timestamp);
            else if (entry.entryType === 'break_end' && breakStart) { breakMs += new Date(entry.timestamp) - breakStart; breakStart = null; }
        }
        completedHours = Math.round(((new Date(clockOut) - new Date(clockIn) - breakMs) / 3600000) * 100) / 100;
    }
    return missedClockOutApprovalSummary({ pendingExceptions, completedException, completedHours, rejectedException });
}

// SS-2: the reported end time goes to the employee's manager as a correction.
// The day stays a missed clock-out, counting no hours, until it is approved.
// SS-2 review 4: route to the line manager named in the employee's Identity
// team claims, the same source that approval permission uses. Without one,
// the assigned approver or the HR / attendance admin queue gets the fix; the
// synced-roster manager is not used, so nobody is notified who then gets 403.
async function resolveMissedClockOutReviewers(req, timesheet) {
    const team = (req.user.teams || []).find((item) => String(item.organizationId) === String(req.organizationId)
        && item.managerId && String(item.managerId) !== String(req.user.id));
    if (team) {
        const name = team.managerName || 'Line manager';
        return {
            recipients: [{ userId: String(team.managerId), userName: name, userEmail: team.managerEmail, roleLabel: 'Line manager' }],
            fallbackLabel: `${name} (Line manager)`,
            reason: 'Employee line manager',
        };
    }
    return resolveCorrectionReviewers(req, timesheet, { skipRosterManager: true });
}

// SS-2: the reported end time goes to the employee's manager for approval.
// Everything is checked before anything is written (SS-2 review 3), and the
// fix has its own exception keyed to the clock-in (SS-2 review 1).
const MAX_MISSED_SESSION_MS = 24 * 60 * 60 * 1000;

async function requestMissedClockOutApproval({ req, clockIn, validation, note, timezone }) {
    const userId = req.user.id;
    const organizationId = req.organizationId;
    if (validation.endTime - new Date(clockIn.timestamp) > MAX_MISSED_SESSION_MS) {
        return { status: 400, code: 'MISSED_CLOCK_OUT_TOO_LONG', error: 'A work session cannot be longer than 24 hours. Ask your manager to correct this day.' };
    }
    const workDate = localDateKey(clockIn.timestamp, timezone);
    const dayStart = new Date(`${workDate}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);

    // Another correction already waiting for this day is never overwritten.
    const otherPending = await AttendanceException.exists({
        organizationId,
        userId,
        occurrenceDate: { $gte: dayStart, $lt: dayEnd },
        status: 'correction_requested',
        'calculation.missedClockOutEntryId': { $ne: String(clockIn._id) },
    });
    if (otherPending) {
        return { status: 409, code: 'CORRECTION_ALREADY_PENDING', error: 'Another correction for this day is already waiting for your manager.' };
    }

    const storedPolicy = await AttendancePolicy.getOrCreateDefault(organizationId, req.organizationName, userId);
    // The period of the clock-in; the reported end may fall in the next period.
    const timesheet = await Timesheet.findOrCreateCurrentPeriod(userId, organizationId, {
        email: req.user.email,
        name: req.user.name,
        organizationName: req.organizationName,
    }, storedPolicy, new Date(clockIn.timestamp));

    const explanation = String(note || '').trim();
    let exception = await AttendanceException.findOne({
        organizationId,
        userId,
        type: 'missed_clock_out',
        'calculation.missedClockOutEntryId': String(clockIn._id),
        status: { $in: ['open', 'correction_requested'] },
    });
    if (exception?.status === 'correction_requested') {
        return { status: 409, code: 'MISSED_CLOCK_OUT_AWAITING_APPROVAL', error: 'Your fix for this day is already waiting for your manager.' };
    }
    if (!exception) {
        exception = new AttendanceException({
            organizationId,
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            timesheetId: timesheet._id,
            timesheetVersion: timesheet.version || 1,
            occurrenceDate: dayStart,
            type: 'missed_clock_out',
            ruleKey: 'employee.missed_clock_out',
            description: 'The employee reported when they stopped working after a missed clock-out.',
            source: 'employee',
            approvalBlocking: false,
            fingerprint: crypto.createHash('sha256').update(['missed_clock_out', organizationId, userId, String(clockIn._id)].join('|')).digest('hex'),
            calculation: { missedClockOutEntryId: String(clockIn._id) },
            raisedBy: { userId, userName: req.user.name, userEmail: req.user.email, raisedAt: new Date() },
            auditLog: [],
        });
    }

    const routing = await resolveMissedClockOutReviewers(req, timesheet);
    exception.status = 'correction_requested';
    exception.correctionRequest = {
        explanation,
        requestedAt: new Date(),
        requestedBy: { userId, userName: req.user.name, userEmail: req.user.email },
        evidence: [],
        requestedChanges: { workDate, timezone, clockIn: new Date(clockIn.timestamp), clockOut: validation.endTime },
        reviewRouting: { ...routing, routedAt: new Date() },
        decision: 'pending',
    };
    exception.auditLog.push({ action: 'correction_requested', actorId: userId, actorName: req.user.name, details: explanation });
    try {
        await exception.save();
    } catch (error) {
        if (error?.code === 11000) {
            return { status: 409, code: 'MISSED_CLOCK_OUT_AWAITING_APPROVAL', error: 'Your fix for this day is already waiting for your manager.' };
        }
        throw error;
    }

    // Flag the day only once the request exists.
    if (!clockIn.missedClockOut) {
        clockIn.missedClockOut = true;
        clockIn.missedClockOutFlaggedAt = new Date();
        await clockIn.save();
    }
    await notifyCorrectionRequested(req, exception, timesheet, routing);
    return { exception, routing };
}
async function recordReportedClockOut({ req, clockIn, validation, note }) {
    const userId = req.user.id;
    const organizationId = req.organizationId;
    const reportedAt = new Date();
    const lockedTimesheet = await findLockedTimesheetAt(userId, organizationId, clockIn.timestamp);
    const lockDisposition = getLockedPeriodDisposition('clock_out', lockedTimesheet);
    const source = req.user.authSurface === 'hub' ? 'hub' : 'web';

    if (validation.openBreak) {
        const breakEndEntry = new TimeEntry({
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            organizationId,
            organizationName: req.organizationName,
            entryType: 'break_end',
            timestamp: validation.endTime,
            source: 'auto',
            note: 'Break ended at the reported clock-out time',
        });
        await breakEndEntry.save();
        attendanceEvents.publish(userId, organizationId, { type: 'break_end', entryId: breakEndEntry._id, at: breakEndEntry.timestamp });
    }

    const entry = new TimeEntry({
        userId,
        userEmail: req.user.email,
        userName: req.user.name,
        organizationId,
        organizationName: req.organizationName,
        teamId: clockIn.teamId,
        teamName: clockIn.teamName,
        entryType: 'clock_out',
        timestamp: validation.endTime,
        timezone: req.body.timezone || clockIn.timezone || 'UTC',
        source,
        note,
        workMode: clockIn.workMode,
        locationId: clockIn.locationId,
        jobCode: clockIn.jobCode,
        activityCode: clockIn.activityCode,
        costCentreCode: clockIn.costCentreCode,
        missedClockOut: true,
        endSource: 'employee_reported',
        endReportedAt: reportedAt,
        timesheetId: lockedTimesheet?._id,
        protectedPeriodAdjustment: protectedPeriodMetadata(lockedTimesheet, lockDisposition.reason),
    });
    await entry.save();
    attendanceEvents.publish(userId, organizationId, { type: 'clock_out', entryId: entry._id, at: entry.timestamp });

    if (!clockIn.missedClockOut) {
        clockIn.missedClockOut = true;
        clockIn.missedClockOutFlaggedAt = reportedAt;
        await clockIn.save();
    }

    const adjustment = await completeProtectedPeriodAdjustment({
        entry,
        timesheet: lockedTimesheet,
        disposition: lockDisposition,
        req,
        action: 'clock_out',
    });

    const hoursWorked = (new Date(entry.timestamp) - new Date(clockIn.timestamp)) / (1000 * 60 * 60);
    return { entry, adjustment, hoursWorked: parseFloat(hoursWorked.toFixed(2)) };
}

// SS-2: when the manager approves, add the employee's reported clock-out with
// SS-1's own recorder (one clock_out, and a break_end if a break was open).
// What the reviewer sees when a reported end time can no longer be applied (SS-2 review 12).
function reviewerMessage(code, name) {
    const who = name || 'The employee';
    switch (code) {
    case 'END_TIME_OVERLAPS_LATER_ENTRY':
        return `${who} has since recorded time before the reported end time. Reject this fix and ask them to send it again.`;
    case 'ALREADY_CLOCKED_OUT':
        return `${who} already has a clock-out for this session, so there is nothing to approve.`;
    case 'END_TIME_IN_FUTURE':
        return 'The reported end time is in the future, so it cannot be approved yet.';
    default:
        return `The reported end time can no longer be applied. Reject this fix and ask ${name || 'the employee'} to send it again.`;
    }
}

async function applyApprovedMissedClockOut(exception) {
    const clockIn = await TimeEntry.findOne({
        _id: exception.calculation?.missedClockOutEntryId,
        userId: exception.userId,
        organizationId: exception.organizationId,
        entryType: 'clock_in',
    });
    if (!clockIn) return { status: 409, error: 'The missed clock-in for this fix no longer exists' };
    const reportedEndAt = new Date(exception.correctionRequest.requestedChanges.clockOut);
    // Already written by an earlier attempt that failed before saving the decision: finish it.
    const alreadyApplied = await TimeEntry.findOne({
        userId: exception.userId,
        organizationId: exception.organizationId,
        entryType: 'clock_out',
        endSource: 'employee_reported',
        timestamp: reportedEndAt,
    });
    if (alreadyApplied) return { entryIds: [alreadyApplied._id] };
    const storedPolicy = await AttendancePolicy.getOrCreateDefault(exception.organizationId, undefined, exception.userId);
    const timezone = policyTimeZone(storedPolicy);
    const laterEntries = await TimeEntry.find({
        userId: exception.userId,
        organizationId: exception.organizationId,
        timestamp: { $gt: clockIn.timestamp },
    }).sort({ timestamp: 1 }).lean();
    const reportedEnd = new Date(exception.correctionRequest.requestedChanges.clockOut).toISOString();
    const validation = validateReportedEndTime({ value: reportedEnd, clockIn, now: new Date(), laterEntries, timezone });
    if (!validation.ok) return { status: 409, code: validation.code, error: reviewerMessage(validation.code, exception.userName) };
    const employeeReq = {
        user: { id: exception.userId, email: exception.userEmail, name: exception.userName, authSurface: 'web' },
        organizationId: exception.organizationId,
        organizationName: clockIn.organizationName,
        body: { timezone },
    };
    const result = await recordReportedClockOut({ req: employeeReq, clockIn, validation, note: exception.correctionRequest.explanation });
    return { entryIds: [result.entry._id] };
}

function missedClockOutMessage(summary) {
    return `You did not clock out on ${summary.localDate}. Enter the time you actually stopped working.`;
}

// Records the end time an employee reports for a missed clock-out. The
// session is never closed at "now"; the clock-out is stored at the reported
// time and flagged so managers and HR see it in timesheets and exceptions.
async function resolveMissedClockOut({ req, res, clockIn, classification }) {
    const userId = req.user.id;
    const organizationId = req.organizationId;
    const { endTime, note } = req.body || {};
    // Same rule as the form: a short reason for the reviewer (SS-2 review 6).
    const reason = String(note || '').trim();
    if (endTime && reason.length < 5) {
        return res.status(400).json({ error: 'Add a short reason for your manager (at least 5 characters).', code: 'MISSED_CLOCK_OUT_REASON_REQUIRED' });
    }
    if (endTime && reason.length > 500) {
        return res.status(400).json({ error: 'Keep the reason under 500 characters.', code: 'MISSED_CLOCK_OUT_REASON_TOO_LONG' });
    }
    const now = new Date();
    const laterEntries = await TimeEntry.find({
        userId,
        organizationId,
        timestamp: { $gt: clockIn.timestamp },
    }).sort({ timestamp: 1 }).lean();
    // One fix per missed clock-out while the manager decides (SS-2).
    if (await pendingCorrectionFor(userId, organizationId, clockIn.timestamp)) {
        return res.status(409).json({
            error: 'Your fix for this day is already waiting for your manager.',
            code: 'MISSED_CLOCK_OUT_AWAITING_APPROVAL',
        });
    }
    const validation = validateReportedEndTime({ value: endTime, clockIn, now, laterEntries, timezone: classification?.timezone });
    const summary = summarizeMissedSession(clockIn, classification, validation.nextClockIn?.timestamp || now);
    if (!validation.ok) {
        return res.status(validation.status).json({
            error: validation.code === 'MISSED_CLOCK_OUT_END_TIME_REQUIRED' ? missedClockOutMessage(summary) : validation.error,
            code: validation.code,
            missedClockOut: summary,
        });
    }

    const result = await requestMissedClockOutApproval({
        req,
        clockIn,
        validation,
        note,
        timezone: classification?.timezone || summary.timezone || 'UTC',
    });
    if (result.error) return res.status(result.status).json({ error: result.error, code: result.code });
    return res.status(201).json({
        success: true,
        awaitingApproval: true,
        missedClockOut: { ...summary, endTime: validation.endTime },
        routing: result.routing,
        message: `Your clock-out time for ${summary.localDate} was sent to ${reviewerLabel(result.exception)} for approval.`,
    });
}

async function missedClockOutPending(clockInEntry, req) {
    const storedPolicy = await AttendancePolicy.getOrCreateDefault(req.organizationId, req.organizationName, req.user.id);
    const classification = await classifyCurrentOpenSession(clockInEntry, storedPolicy, req.user.id, req.organizationId);
    if (!classification.requiresResolution) return null;
    const summary = summarizeMissedSession(clockInEntry, classification, new Date());
    return { error: missedClockOutMessage(summary), code: 'MISSED_CLOCK_OUT_PENDING', missedClockOut: summary };
}

// Get current clock status
router.get('/status', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;

        // Get current clock status
        const clockStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        const breakStatus = await TimeEntry.isOnBreak(userId, organizationId);

        // Get today's entries
        const storedPolicy = await AttendancePolicy.getOrCreateDefault(organizationId, req.organizationName, userId);
        const policy = await policyForPublishedShift(storedPolicy, userId, organizationId);

        // An open clock-in from an earlier day is a missed clock-out, not an
        // active session: it must never add hours to today.
        let pendingMissedClockOut = null;
        let hasActiveSession = clockStatus.isClockedIn;
        if (clockStatus.isClockedIn) {
            const classification = await classifyCurrentOpenSession(clockStatus.lastEntry, storedPolicy, userId, organizationId);
            if (classification.requiresResolution) {
                hasActiveSession = false;
                pendingMissedClockOut = summarizeMissedSession(clockStatus.lastEntry, classification, new Date());
            }
        }
        const unresolvedMissedClockOuts = await findUnresolvedMissedClockOuts(
            userId,
            organizationId,
            policyTimeZone(storedPolicy),
        );
        const todayEntries = await TimeEntry.getTodayEntries(userId, organizationId, policyTimeZone(policy));

        // Pair every session and break exactly once. The bounded lookback lets
        // overnight sessions be clipped to the employee's current local day.
        const { start: todayStart, end: todayEnd } = localDayBounds(new Date(), policyTimeZone(policy));
        const lookbackStart = new Date(todayStart.getTime() - (48 * 60 * 60 * 1000));
        const calculationEntries = await TimeEntry.find({
            userId,
            organizationId,
            timestamp: { $gte: lookbackStart, $lte: todayEnd },
        }).sort({ timestamp: 1 }).lean();
        const now = new Date(Math.min(Date.now(), todayEnd.getTime()));
        const currentlyOnBreak = Boolean(
            hasActiveSession
            && breakStatus.onBreak
            && new Date(breakStatus.lastBreakEntry.timestamp) > new Date(clockStatus.lastEntry.timestamp)
        );
        if (hasActiveSession) {
            if (currentlyOnBreak) calculationEntries.push({ entryType: 'break_end', timestamp: now, source: 'calculation' });
            calculationEntries.push({ entryType: 'clock_out', timestamp: now, source: 'calculation' });
        }
        const { sessions } = buildSessions(calculationEntries);
        let timeWorkedMinutes = 0;
        let breakMinutes = 0;
        for (const session of sessions) {
            if (!session.clockIn || !session.clockOut) continue;
            const sessionStart = new Date(Math.max(new Date(session.clockIn.timestamp).getTime(), todayStart.getTime()));
            const sessionEnd = new Date(Math.min(new Date(session.clockOut.timestamp).getTime(), todayEnd.getTime()));
            if (sessionEnd <= sessionStart) continue;
            let sessionBreakMinutes = 0;
            for (const pairedBreak of session.breaks) {
                const breakStart = Math.max(new Date(pairedBreak.start.timestamp).getTime(), sessionStart.getTime());
                const breakEnd = Math.min(new Date(pairedBreak.end.timestamp).getTime(), sessionEnd.getTime());
                if (breakEnd > breakStart) sessionBreakMinutes += (breakEnd - breakStart) / 60000;
            }
            breakMinutes += sessionBreakMinutes;
            timeWorkedMinutes += ((sessionEnd - sessionStart) / 60000) - sessionBreakMinutes;
        }

        res.json({
            isClockedIn: hasActiveSession,
            isOnBreak: currentlyOnBreak,
            pendingMissedClockOut,
            unresolvedMissedClockOuts,
            missedClockOutApproval: await missedClockOutApproval(userId, organizationId),
            lastClockEntry: clockStatus.lastEntry,
            lastBreakEntry: breakStatus.lastBreakEntry,
            todayEntries,
            timeWorked: {
                minutes: Math.round(timeWorkedMinutes),
                seconds: Math.max(0, Math.round(timeWorkedMinutes * 60)),
                hours: parseFloat((timeWorkedMinutes / 60).toFixed(2)),
                formatted: formatDuration(timeWorkedMinutes),
            },
            breakTime: {
                minutes: Math.round(breakMinutes),
                formatted: formatDuration(breakMinutes),
            },
            policy: buildPolicySummary(policy),
        });
    } catch (error) {
        console.error('Get clock status error:', error);
        res.status(500).json({ error: 'Failed to get clock status' });
    }
});

// Clock In
router.post('/in', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { note, location, workMode = 'office', locationId, jobCode, activityCode, costCentreCode } = req.body;
        if (!['office', 'remote', 'client_site', 'other'].includes(workMode)) return res.status(400).json({ error: 'Invalid work mode' });

        const eligibility = await ensureAttendanceEligible(userId, organizationId);
        if (!eligibility.allowed) return res.status(403).json(eligibility);

        const lockedTimesheet = await findLockedTimesheetAt(userId, organizationId);
        const lockDisposition = getLockedPeriodDisposition('clock_in', lockedTimesheet);

        const storedPolicy = await AttendancePolicy.getOrCreateDefault(organizationId, req.organizationName, userId);
        const policy = await policyForPublishedShift(storedPolicy, userId, organizationId);
        if (policy.clockSettings?.requireNote && !String(note || '').trim()) {
            return res.status(400).json({ error: 'A note is required to clock in', code: 'NOTE_REQUIRED' });
        }
        const ruleResult = evaluateClockIn(policy, {
            now: new Date(),
            hasLocation: location?.latitude != null && location?.longitude != null,
        });
        if (!ruleResult.allowed) {
            const messages = {
                NON_WORKING_DAY: 'Clock-in is not allowed on a non-working day',
                CLOCK_IN_TOO_EARLY: 'Clock-in is not open yet',
                CLOCK_IN_WINDOW_CLOSED: 'The clock-in window has closed',
                LOCATION_REQUIRED: 'Your location is required by the attendance policy',
            };
            return res.status(403).json({ error: messages[ruleResult.code] || 'Clock-in is not allowed', code: ruleResult.code });
        }

        console.log('🕐 Clock in attempt:', { userId, organizationId, email: req.user.email });

        // Check if already clocked in
        const currentStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        console.log('📊 Current status:', currentStatus);
        let missedSession = null;
        if (currentStatus.isClockedIn) {
            const classification = await classifyCurrentOpenSession(currentStatus.lastEntry, storedPolicy, userId, organizationId);
            if (!classification.requiresResolution) {
                return res.status(400).json({
                    error: 'Already clocked in',
                    code: 'ALREADY_CLOCKED_IN',
                    lastEntry: currentStatus.lastEntry,
                });
            }
            missedSession = { entry: currentStatus.lastEntry, classification };
        }

        const locationCheck = await validateClockLocation(location, organizationId, 'Clock-in', policy);
        if (!locationCheck.ok) return res.status(locationCheck.status).json(locationCheck);

        const locationVerified = locationCheck.verified;

        // Get user's team info
        const userTeam = req.user.teams?.find(t => t.organizationId === organizationId);

        // Enrich location with address (reverse geocoding)
        let enrichedLocation = null;
        if (hasCoordinates(location)) {
            enrichedLocation = await enrichLocationWithAddress({
                ...location,
                verified: locationVerified,
            });
            console.log('📍 Location enriched:', enrichedLocation?.address || 'No address found');
        }

        // Create clock in entry
        const entry = new TimeEntry({
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            organizationId,
            organizationName: req.organizationName,
            teamId: userTeam?.id,
            teamName: userTeam?.name,
            entryType: 'clock_in',
            timestamp: new Date(),
            timezone: req.body.timezone || 'UTC',
            source: req.user.authSurface === 'hub' ? 'hub' : 'web',
            note,
            location: enrichedLocation,
            workMode,
            locationId,
            jobCode,
            activityCode,
            costCentreCode,
            timesheetId: lockedTimesheet?._id,
            protectedPeriodAdjustment: protectedPeriodMetadata(lockedTimesheet, lockDisposition.reason),
        });

        // The earlier session is flagged, never closed at "now". It counts zero
        // hours until someone records the real end time.
        let missedClockOut = null;
        if (missedSession) {
            missedSession.entry.missedClockOut = true;
            missedSession.entry.missedClockOutFlaggedAt = new Date();
            await missedSession.entry.save();
            missedClockOut = summarizeMissedSession(missedSession.entry, missedSession.classification, entry.timestamp);
        }

        await entry.save();
        attendanceEvents.publish(userId, organizationId, { type: 'clock_in', entryId: entry._id, at: entry.timestamp });

        const adjustment = await completeProtectedPeriodAdjustment({
            entry,
            timesheet: lockedTimesheet,
            disposition: lockDisposition,
            req,
            action: 'clock_in',
        });

        if (!lockedTimesheet) {
            await Timesheet.findOrCreateCurrentWeek(userId, organizationId, {
                email: req.user.email,
                name: req.user.name,
                organizationName: req.organizationName,
                teamId: userTeam?.id,
                teamName: userTeam?.name,
            }, policy);
        }

        const baseMessage = adjustment
            ? 'Clocked in successfully. A correction version was created without changing the protected timesheet.'
            : 'Clocked in successfully';
        res.json({
            success: true,
            entry,
            adjustment,
            missedClockOut,
            message: missedClockOut
                ? `${baseMessage.replace(/\.$/, '')}. Your session from ${missedClockOut.localDate} was marked as a missed clock-out.`
                : baseMessage,
            warnings: [...ruleResult.warnings, ...(locationCheck.warnings || [])],
        });
    } catch (error) {
        console.error('Clock in error:', error);
        res.status(500).json({ error: 'Failed to clock in' });
    }
});

// Clock Out
router.post('/out', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { note, location } = req.body;

        // Check if clocked in
        const currentStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        if (!currentStatus.isClockedIn) {
            return res.status(400).json({
                error: 'Not clocked in',
                code: 'NOT_CLOCKED_IN',
            });
        }

        // An open clock-in from an earlier day is never closed at "now": the
        // employee must tell us when they actually stopped working.
        const storedPolicy = await AttendancePolicy.getOrCreateDefault(organizationId, req.organizationName, userId);
        const classification = await classifyCurrentOpenSession(currentStatus.lastEntry, storedPolicy, userId, organizationId);
        if (classification.requiresResolution) {
            return await resolveMissedClockOut({ req, res, clockIn: currentStatus.lastEntry, classification });
        }

        const lockedTimesheet = await findLockedTimesheetAt(
            userId,
            organizationId,
            currentStatus.lastEntry.timestamp
        );
        const lockDisposition = getLockedPeriodDisposition('clock_out', lockedTimesheet);

        const locationCheck = await validateClockLocation(location, organizationId, 'Clock-out', storedPolicy);
        if (!locationCheck.ok) return res.status(locationCheck.status).json(locationCheck);

        // End any active break first
        const breakStatus = await TimeEntry.isOnBreak(userId, organizationId);
        if (breakStatus.onBreak) {
            const breakEndEntry = new TimeEntry({
                userId,
                userEmail: req.user.email,
                userName: req.user.name,
                organizationId,
                organizationName: req.organizationName,
                entryType: 'break_end',
                timestamp: new Date(),
                source: 'auto',
                note: 'Auto-ended break on clock out',
            });
            await breakEndEntry.save();
            attendanceEvents.publish(userId, organizationId, { type: 'break_end', entryId: breakEndEntry._id, at: breakEndEntry.timestamp });
        }

        const locationVerified = locationCheck.verified;

        // Enrich location with address (reverse geocoding)
        let enrichedLocation = null;
        if (hasCoordinates(location)) {
            enrichedLocation = await enrichLocationWithAddress({
                ...location,
                verified: locationVerified,
            });
            console.log('📍 Clock-out location enriched:', enrichedLocation?.address || 'No address found');
        }

        // Create clock out entry
        const entry = new TimeEntry({
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            organizationId,
            organizationName: req.organizationName,
            entryType: 'clock_out',
            timestamp: new Date(),
            timezone: req.body.timezone || 'UTC',
            source: req.user.authSurface === 'hub' ? 'hub' : 'web',
            note,
            location: enrichedLocation,
            workMode: currentStatus.lastEntry.workMode,
            locationId: currentStatus.lastEntry.locationId,
            jobCode: currentStatus.lastEntry.jobCode,
            activityCode: currentStatus.lastEntry.activityCode,
            costCentreCode: currentStatus.lastEntry.costCentreCode,
            timesheetId: lockedTimesheet?._id,
            protectedPeriodAdjustment: protectedPeriodMetadata(lockedTimesheet, lockDisposition.reason),
        });

        await entry.save();
        attendanceEvents.publish(userId, organizationId, { type: 'clock_out', entryId: entry._id, at: entry.timestamp });

        const adjustment = await completeProtectedPeriodAdjustment({
            entry,
            timesheet: lockedTimesheet,
            disposition: lockDisposition,
            req,
            action: 'clock_out',
        });

        // Calculate hours worked for this session
        const clockInEntry = currentStatus.lastEntry;
        const hoursWorked = (entry.timestamp - clockInEntry.timestamp) / (1000 * 60 * 60);

        res.json({
            success: true,
            entry,
            hoursWorked: parseFloat(hoursWorked.toFixed(2)),
            adjustment,
            warnings: locationCheck.warnings || [],
            message: adjustment
                ? 'Clocked out successfully. A correction version was created without changing the protected timesheet.'
                : 'Clocked out successfully',
        });
    } catch (error) {
        console.error('Clock out error:', error);
        res.status(500).json({ error: 'Failed to clock out' });
    }
});

// Record the real end time of a missed clock-out: either the still-open
// session from an earlier day, or a session that was flagged when the
// employee clocked in on a later day.
router.post('/missed-clock-out/:entryId', missedClockOutLimiter, async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { entryId } = req.params;
        if (!mongoose.isValidObjectId(entryId)) return res.status(400).json({ error: 'Invalid entry', code: 'INVALID_ENTRY' });
        const clockIn = await TimeEntry.findOne({ _id: entryId, userId, organizationId, entryType: 'clock_in' });
        if (!clockIn) return res.status(404).json({ error: 'Clock-in not found', code: 'ENTRY_NOT_FOUND' });

        const storedPolicy = await AttendancePolicy.getOrCreateDefault(organizationId, req.organizationName, userId);
        let classification = classifyOpenSession({ clockIn, policy: storedPolicy });
        if (!clockIn.missedClockOut) {
            const currentStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
            const isCurrent = currentStatus.isClockedIn && String(currentStatus.lastEntry._id) === String(clockIn._id);
            if (isCurrent) classification = await classifyCurrentOpenSession(clockIn, storedPolicy, userId, organizationId);
            if (!isCurrent || !classification.requiresResolution) {
                return res.status(409).json({
                    error: 'This session is not a missed clock-out. Use the normal clock-out instead.',
                    code: 'NOT_A_MISSED_CLOCK_OUT',
                });
            }
        }
        return await resolveMissedClockOut({ req, res, clockIn, classification });
    } catch (error) {
        console.error('Missed clock-out error:', error);
        res.status(500).json({ error: 'Failed to record the missed clock-out' });
    }
});

// Start Break
router.post('/break/start', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { note } = req.body;

        // Must be clocked in
        const clockStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        if (!clockStatus.isClockedIn) {
            return res.status(400).json({
                error: 'Must be clocked in to start break',
                code: 'NOT_CLOCKED_IN',
            });
        }
        const pending = await missedClockOutPending(clockStatus.lastEntry, req);
        if (pending) return res.status(409).json(pending);

        const lockedTimesheet = await findLockedTimesheetAt(userId, organizationId);
        const lockDisposition = getLockedPeriodDisposition('break_start', lockedTimesheet);

        // Check if already on break
        const breakStatus = await TimeEntry.isOnBreak(userId, organizationId);
        if (breakStatus.onBreak) {
            return res.status(400).json({
                error: 'Already on break',
                code: 'ALREADY_ON_BREAK',
            });
        }

        const entry = new TimeEntry({
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            organizationId,
            organizationName: req.organizationName,
            entryType: 'break_start',
            timestamp: new Date(),
            source: req.user.authSurface === 'hub' ? 'hub' : 'web',
            note,
            timesheetId: lockedTimesheet?._id,
            protectedPeriodAdjustment: protectedPeriodMetadata(lockedTimesheet, lockDisposition.reason),
        });

        await entry.save();
        attendanceEvents.publish(userId, organizationId, { type: 'break_start', entryId: entry._id, at: entry.timestamp });

        const adjustment = await completeProtectedPeriodAdjustment({
            entry,
            timesheet: lockedTimesheet,
            disposition: lockDisposition,
            req,
            action: 'break_start',
        });

        res.json({
            success: true,
            entry,
            adjustment,
            message: adjustment
                ? 'Break started. A correction version was created without changing the protected timesheet.'
                : 'Break started',
        });
    } catch (error) {
        console.error('Start break error:', error);
        res.status(500).json({ error: 'Failed to start break' });
    }
});

// End Break
router.post('/break/end', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { note } = req.body;

        // Check if on break
        const breakStatus = await TimeEntry.isOnBreak(userId, organizationId);
        if (!breakStatus.onBreak) {
            return res.status(400).json({
                error: 'Not on break',
                code: 'NOT_ON_BREAK',
            });
        }
        const clockStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        const pending = await missedClockOutPending(clockStatus.lastEntry, req);
        if (pending) return res.status(409).json(pending);

        const lockedTimesheet = await findLockedTimesheetAt(
            userId,
            organizationId,
            breakStatus.lastBreakEntry.timestamp
        );
        const lockDisposition = getLockedPeriodDisposition('break_end', lockedTimesheet);

        const entry = new TimeEntry({
            userId,
            userEmail: req.user.email,
            userName: req.user.name,
            organizationId,
            organizationName: req.organizationName,
            entryType: 'break_end',
            timestamp: new Date(),
            source: req.user.authSurface === 'hub' ? 'hub' : 'web',
            note,
            timesheetId: lockedTimesheet?._id,
            protectedPeriodAdjustment: protectedPeriodMetadata(lockedTimesheet, lockDisposition.reason),
        });

        await entry.save();
        attendanceEvents.publish(userId, organizationId, { type: 'break_end', entryId: entry._id, at: entry.timestamp });

        const adjustment = await completeProtectedPeriodAdjustment({
            entry,
            timesheet: lockedTimesheet,
            disposition: lockDisposition,
            req,
            action: 'break_end',
        });

        // Calculate break duration
        const breakStart = breakStatus.lastBreakEntry.timestamp;
        const breakDuration = (entry.timestamp - breakStart) / (1000 * 60);

        res.json({
            success: true,
            entry,
            breakDuration: Math.round(breakDuration),
            adjustment,
            message: adjustment
                ? 'Break ended. A correction version was created without changing the protected timesheet.'
                : 'Break ended',
        });
    } catch (error) {
        console.error('End break error:', error);
        res.status(500).json({ error: 'Failed to end break' });
    }
});

// Get time entries for a date range
router.get('/entries', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { startDate, endDate } = req.query;

        const query = { userId, organizationId };

        if (startDate || endDate) {
            query.timestamp = {};
            if (startDate) query.timestamp.$gte = new Date(startDate);
            if (endDate) query.timestamp.$lte = new Date(endDate);
        }

        const entries = await TimeEntry.find(query).sort({ timestamp: -1 }).limit(100);

        res.json({ entries });
    } catch (error) {
        console.error('Get entries error:', error);
        res.status(500).json({ error: 'Failed to get entries' });
    }
});

// Manual Time Entry (for corrections or when GPS/system fails)
router.post('/manual', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const { entryType, timestamp, note, targetUserId } = req.body;

        console.log('✏️  Manual entry attempt:', { userId, entryType, timestamp });

        // 1. Validate entry type
        const validTypes = ['clock_in', 'clock_out', 'break_start', 'break_end'];
        if (!validTypes.includes(entryType)) {
            return res.status(400).json({ error: 'Invalid entry type' });
        }

        // 2. Validate timestamp
        if (!timestamp) {
            return res.status(400).json({ error: 'Timestamp is required' });
        }

        const entryTimestamp = new Date(timestamp);
        if (isNaN(entryTimestamp.getTime())) {
            return res.status(400).json({ error: 'Invalid timestamp format' });
        }

        // Cannot add future entries
        if (entryTimestamp > new Date()) {
            return res.status(400).json({ 
                error: 'Cannot add future entries',
                code: 'FUTURE_ENTRY'
            });
        }

        // 3. Require explanation note (min 10 characters)
        if (!note || note.trim().length < 10) {
            return res.status(400).json({ 
                error: 'Explanation note required (minimum 10 characters)',
                code: 'NOTE_REQUIRED'
            });
        }

        // 4. Check authorization
        const { AttendancePolicy } = require('../models');
        const policy = await AttendancePolicy.findOne({ organizationId });
        
        // Check if user is HR admin or manager
        const isAdmin = isHRAdmin(req);
        const isManager = isLineManager(req) || isDepartmentHead(req);
        const canManualEntry = policy?.clockSettings?.allowManualEntry || false;

        // Determine target user
        let targetUser = userId;
        let targetUserEmail = req.user.email;
        let targetUserName = req.user.name;

        if (targetUserId && targetUserId !== userId) {
            // Trying to add entry for someone else - must be admin or manager
            if (!isAdmin && !isManager) {
                return res.status(403).json({ 
                    error: 'Only HR admins and managers can add entries for other users',
                    code: 'INSUFFICIENT_PERMISSIONS'
                });
            }
            if (!isAdmin && isDepartmentHead(req) && !getDepartmentHeadScope(req).directReports.includes(String(targetUserId))) {
                return res.status(403).json({
                    error: 'The selected employee is outside your management scope',
                    code: 'OUTSIDE_MANAGER_SCOPE',
                });
            }
            
            targetUser = targetUserId;
            // Note: We don't have full user details for targetUserId
            // In a real system, we'd fetch from IdP or user cache
            targetUserEmail = `user-${targetUserId}@unknown`;
            targetUserName = `User ${targetUserId}`;
        } else {
            // Adding entry for self - check if policy allows it
            if (!canManualEntry && !isAdmin && !isManager) {
                return res.status(403).json({ 
                    error: 'Manual time entry is not allowed',
                    code: 'MANUAL_ENTRY_DISABLED'
                });
            }
        }

        const lockedTimesheet = await Timesheet.findOne({
            userId: targetUser,
            organizationId,
            startDate: { $lte: entryTimestamp },
            endDate: { $gte: entryTimestamp },
            status: { $in: ['submitted', 'approved', 'locked', 'payroll_pending', 'payroll_exported'] },
        }).select('_id status');
        if (lockedTimesheet) {
            return res.status(409).json({
                error: 'This period is locked. Create a timesheet adjustment instead.',
                code: 'TIMESHEET_LOCKED',
                timesheetId: lockedTimesheet._id,
                status: lockedTimesheet.status,
            });
        }

        // 5. Get user's team info
        const userTeam = req.user.teams?.find(t => t.organizationId === organizationId);

        // 6. Create manual entry
        const entry = new TimeEntry({
            userId: targetUser,
            userEmail: targetUserEmail,
            userName: targetUserName,
            organizationId,
            organizationName: req.organizationName,
            teamId: userTeam?.id,
            teamName: userTeam?.name,
            entryType,
            timestamp: entryTimestamp,
            timezone: req.body.timezone || 'UTC',
            source: 'manual',
            note,
            isManualEntry: true,
            modifiedBy: {
                userId,
                userName: req.user.name,
                modifiedAt: new Date(),
                reason: note,
            },
        });

        await entry.save();

        console.log('✅ Manual entry created:', { userId: targetUser, entryType, timestamp });

        // Find or create the timesheet for the week containing this entry
        // and refresh it so the manual entry appears
        try {
            const entryDate = new Date(entryTimestamp);
            const weekStart = startOfWeek(entryDate, { weekStartsOn: 1 }); // Monday
            const weekEnd = endOfWeek(entryDate, { weekStartsOn: 1 });
            const weekNumber = getISOWeek(entryDate);
            const year = getYear(entryDate);

            // Find existing timesheet for this week
            let timesheet = await Timesheet.findOne({
                userId: targetUser,
                organizationId,
                year,
                weekNumber,
            });

            // If no timesheet exists, create one
            if (!timesheet) {
                const dailyEntries = [];
                const currentDate = new Date(weekStart);

                while (currentDate <= weekEnd) {
                    dailyEntries.push({
                        date: new Date(currentDate),
                        dayOfWeek: currentDate.getDay(),
                        status: currentDate.getDay() === 0 || currentDate.getDay() === 6 ? 'weekend' : 'absent',
                    });
                    currentDate.setDate(currentDate.getDate() + 1);
                }

                timesheet = new Timesheet({
                    userId: targetUser,
                    userEmail: targetUserEmail,
                    userName: targetUserName,
                    organizationId,
                    organizationName: req.organizationName,
                    teamId: userTeam?.id,
                    teamName: userTeam?.name,
                    periodType: 'weekly',
                    startDate: weekStart,
                    endDate: weekEnd,
                    weekNumber,
                    year,
                    dailyEntries,
                    summary: {},
                });

                timesheet.addAuditLog('created', userId, req.user.name, null, 'Created for manual entry');
                await timesheet.save();
            }

            // Import and call refreshTimesheetEntries
            const { refreshTimesheetEntries } = require('./timesheets');
            await refreshTimesheetEntries(timesheet);

            console.log('✅ Timesheet refreshed with manual entry');
        } catch (timesheetError) {
            // Log but don't fail - the entry was created successfully
            console.warn('⚠️  Could not refresh timesheet:', timesheetError.message);
        }

        res.json({
            success: true,
            entry,
            message: 'Manual time entry created successfully',
            timesheetUpdated: true,
        });
    } catch (error) {
        console.error('Manual entry error:', error);
        res.status(500).json({ error: 'Failed to create manual entry' });
    }
});

// Helper function to format duration
function formatDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}`;
}

module.exports = router;
module.exports.applyApprovedMissedClockOut = applyApprovedMissedClockOut;
module.exports._test = { missedClockOutLimiter, createMissedClockOutLimiter, createMissedClockOutPreAuthLimiter, findUnresolvedMissedClockOuts };
