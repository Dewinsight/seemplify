const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();

const { LeavePolicy } = require('../models');
const {
  requireAuth,
  requireOrganization,
  requireLeavePermission,
  asyncHandler,
  AppError,
} = require('../middleware');
const { logLeavePolicyUpdated, logPublicHolidayChanged } = require('../services/auditService');
const { queueAttendanceEvent } = require('../services/attendanceIntegrationService');
const { getPolicyLeaveTypes, LEGACY_POLICY_FIELDS } = require('../services/leaveEntitlementService');
const {
  MIN_PRESET_YEAR,
  MAX_PRESET_YEAR,
  buildNigeriaHolidays,
  isSupportedPresetYear,
} = require('../services/holidayPresets');

// Apply auth and org middleware to all routes
router.use(requireAuth);
router.use(requireOrganization);

// Get current organization's leave policy
router.get('/', asyncHandler(async (req, res) => {
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
  const serializedPolicy = policy.toObject();
  const requestRulesByKey = new Map(
    getPolicyLeaveTypes(policy, { includeInactive: true })
      .map((definition) => [definition.key, definition])
  );
  serializedPolicy.leaveTypes = serializedPolicy.leaveTypes.map((definition) => ({
    ...definition,
    ...requestRulesByKey.get(definition.key),
  }));
  res.json({ policy: serializedPolicy });
}));

// Get default policy values
router.get('/defaults', asyncHandler(async (req, res) => {
  const defaults = LeavePolicy.getDefaultPolicy();
  res.json({ defaults });
}));

// Update organization's leave policy (admin only)
router.put('/',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const updates = req.body;

    // Fields that can be updated
    const allowedFields = [
      'annualLeaveDays',
      'sickLeaveDays',
      'personalLeaveDays',
      'maternityLeaveDays',
      'paternityLeaveDays',
      'unpaidLeaveDays',
      'requiresApproval',
      'approvalRoles',
      'autoApproveTypes',
      'maxConsecutiveDays',
      'advanceNoticeDays',
      'minLeaveDays',
      'carryOverAllowed',
      'maxCarryOverDays',
      'carryOverExpiryMonths',
      'timezone',
      'workingDays',
      'holidays',
      'holidayCalendar',
      'accrualMethod',
      'accrualDay',
      'notifyApproversOnRequest',
      'notifyRequesterOnDecision',
      'reminderDaysBeforeLeave',
      'customSettings',
    ];

    const policy = await LeavePolicy.findOne({ organizationId: req.organizationId });

    if (!policy) {
      throw new AppError('Leave policy not found', 404, 'NOT_FOUND');
    }

    const previousPolicy = policy.toObject();

    // Apply allowed updates
    for (const field of allowedFields) {
      if (updates[field] !== undefined) {
        policy[field] = updates[field];
      }
    }

    // Keep the canonical definitions aligned while legacy policy fields are
    // still accepted during migration.
    for (const [key, legacyField] of Object.entries(LEGACY_POLICY_FIELDS)) {
      if (updates[legacyField] === undefined) continue;
      const definition = policy.leaveTypes.find((item) => item.key === key);
      if (definition) {
        definition.defaultDays = Math.max(0, Number(updates[legacyField]));
        definition.updatedAt = new Date();
        definition.updatedBy = req.user.id;
      }
    }

    policy.updatedBy = req.user.id;
    await policy.save();
    if (updates.holidays !== undefined || updates.holidayCalendar !== undefined) {
      await queueAttendanceEvent('holiday.calendar.updated', {
        organizationId: req.organizationId,
        holidayId: 'calendar',
        calendar: policy.holidayCalendar,
        holidays: policy.holidays.map(holiday => ({ holidayId: holiday._id, name: holiday.name, date: holiday.date, isRecurring: holiday.isRecurring })),
        updatedAt: policy.updatedAt,
      });
    }

    // Log audit
    await logLeavePolicyUpdated(policy, req.user, req, previousPolicy);

    res.json({
      success: true,
      policy,
    });
  })
);

// --- Public holidays -------------------------------------------------------
//
// Holidays are UTC calendar dates stored at UTC midnight. A yearly holiday
// (isRecurring) matches the same month and day every year, so it clashes with
// any holiday on that month and day; two one-off holidays clash only on the
// same date. Day counts read these through createHolidayMatcher.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_HOLIDAY_NAME_LENGTH = 100;

function holidayDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

// Parses YYYY-MM-DD as a UTC calendar date. Full ISO timestamps from older
// clients keep their UTC calendar day. Returns a Date at UTC midnight.
function parseHolidayDate(value) {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    throw new AppError('Enter the holiday date as YYYY-MM-DD', 400, 'VALIDATION_ERROR');
  }
  const text = typeof value === 'string' ? value.trim() : '';
  const match = DATE_ONLY.exec(text);
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new AppError('Enter a real calendar date', 400, 'VALIDATION_ERROR');
    }
    return date;
  }
  const key = holidayDateKey(value);
  if (!key) throw new AppError('Enter the holiday date as YYYY-MM-DD', 400, 'VALIDATION_ERROR');
  return new Date(`${key}T00:00:00.000Z`);
}

function parseHolidayName(value, { required }) {
  if (value === undefined || value === null) {
    if (required) throw new AppError('Enter a holiday name', 400, 'VALIDATION_ERROR');
    return undefined;
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError('Enter a holiday name', 400, 'VALIDATION_ERROR');
  }
  const name = value.trim();
  if (name.length > MAX_HOLIDAY_NAME_LENGTH) {
    throw new AppError(`Keep the holiday name to ${MAX_HOLIDAY_NAME_LENGTH} characters or fewer`, 400, 'VALIDATION_ERROR');
  }
  return name;
}

function parseOptionalBoolean(value, field) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new AppError(`${field} must be true or false`, 400, 'VALIDATION_ERROR');
  }
  return value;
}

// Returns the existing holiday that the candidate would clash with, if any.
function findClashingHoliday(holidays, { dateKey, isRecurring }, excludeId) {
  return (holidays || []).find((holiday) => {
    if (excludeId && String(holiday._id) === String(excludeId)) return false;
    const existingKey = holidayDateKey(holiday.date);
    if (!existingKey) return false;
    if (isRecurring || holiday.isRecurring) return existingKey.slice(5) === dateKey.slice(5);
    return existingKey === dateKey;
  }) || null;
}

function clashMessage(clash) {
  const label = clash.name ? `"${clash.name}"` : 'another holiday';
  return clash.isRecurring
    ? `This date clashes with ${label}, which repeats every year on ${holidayDateKey(clash.date).slice(5)}`
    : `This date clashes with ${label} on ${holidayDateKey(clash.date)}`;
}

function serializeHoliday(holiday) {
  return {
    id: holiday._id ? holiday._id.toString() : undefined,
    name: holiday.name || '',
    date: holidayDateKey(holiday.date),
    isRecurring: Boolean(holiday.isRecurring),
    needsConfirmation: Boolean(holiday.needsConfirmation),
  };
}

function attendanceHolidayPayload(organizationId, holiday, status, updatedAt) {
  return {
    organizationId,
    holidayId: holiday._id.toString(),
    name: holiday.name,
    date: holiday.date,
    isRecurring: holiday.isRecurring,
    status,
    updatedAt,
  };
}

async function loadPolicyForHolidays(req) {
  const policy = await LeavePolicy.findOne({ organizationId: req.organizationId });
  if (!policy) throw new AppError('Leave policy not found', 404, 'NOT_FOUND');
  return policy;
}

function findHolidayById(policy, holidayId) {
  if (!mongoose.isValidObjectId(holidayId)) return null;
  return policy.holidays.id(holidayId) || null;
}

// Add holiday to policy
router.post('/holidays',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const { date } = req.body;

    if (!date) {
      throw new AppError('Holiday date is required', 400, 'VALIDATION_ERROR');
    }

    const holidayDate = parseHolidayDate(date);
    // Older clients sent no name; keep their default.
    const name = req.body.name === undefined || req.body.name === null || req.body.name === ''
      ? 'Holiday'
      : parseHolidayName(req.body.name, { required: true });
    const isRecurring = parseOptionalBoolean(req.body.isRecurring, 'isRecurring') || false;

    const policy = await loadPolicyForHolidays(req);
    const clash = findClashingHoliday(policy.holidays, { dateKey: holidayDateKey(holidayDate), isRecurring });
    if (clash) {
      throw new AppError(clashMessage(clash), 400, 'DUPLICATE_HOLIDAY');
    }

    policy.holidays.push({ date: holidayDate, name, isRecurring, needsConfirmation: false });
    policy.updatedBy = req.user.id;
    await policy.save();

    const addedHoliday = policy.holidays[policy.holidays.length - 1];
    await queueAttendanceEvent('holiday.updated',
      attendanceHolidayPayload(req.organizationId, addedHoliday, 'active', policy.updatedAt));
    await logPublicHolidayChanged({
      action: 'public_holiday_created',
      policy,
      holiday: addedHoliday,
      user: req.user,
      req,
      details: `Added public holiday ${addedHoliday.name} (${holidayDateKey(addedHoliday.date)}${addedHoliday.isRecurring ? ', every year' : ''})`,
    });

    res.status(201).json({
      success: true,
      holiday: serializeHoliday(addedHoliday),
      policy,
    });
  })
);

// Edit a holiday's name, date or yearly setting. Saving an edit confirms the
// date, which clears needsConfirmation unless the request sets it.
router.put('/holidays/:holidayId',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const name = parseHolidayName(req.body.name, { required: false });
    const holidayDate = req.body.date === undefined ? undefined : parseHolidayDate(req.body.date);
    const isRecurring = parseOptionalBoolean(req.body.isRecurring, 'isRecurring');
    const needsConfirmation = parseOptionalBoolean(req.body.needsConfirmation, 'needsConfirmation');

    const policy = await loadPolicyForHolidays(req);
    const holiday = findHolidayById(policy, req.params.holidayId);
    if (!holiday) throw new AppError('Holiday not found', 404, 'NOT_FOUND');

    const previousState = holiday.toObject();
    const nextDate = holidayDate || holiday.date;
    const nextRecurring = isRecurring === undefined ? Boolean(holiday.isRecurring) : isRecurring;
    const clash = findClashingHoliday(
      policy.holidays,
      { dateKey: holidayDateKey(nextDate), isRecurring: nextRecurring },
      holiday._id
    );
    if (clash) {
      throw new AppError(clashMessage(clash), 400, 'DUPLICATE_HOLIDAY');
    }

    if (name !== undefined) holiday.name = name;
    holiday.date = nextDate;
    holiday.isRecurring = nextRecurring;
    holiday.needsConfirmation = needsConfirmation === undefined ? false : needsConfirmation;
    policy.updatedBy = req.user.id;
    await policy.save();

    await queueAttendanceEvent('holiday.updated',
      attendanceHolidayPayload(req.organizationId, holiday, 'active', policy.updatedAt));
    await logPublicHolidayChanged({
      action: 'public_holiday_updated',
      policy,
      holiday,
      user: req.user,
      req,
      previousState,
      details: `Updated public holiday ${holiday.name} (${holidayDateKey(holiday.date)}${holiday.isRecurring ? ', every year' : ''})`,
    });

    res.json({
      success: true,
      holiday: serializeHoliday(holiday),
      policy,
    });
  })
);

async function removeHolidayAndRespond(req, res, policy, removedHoliday) {
  if (removedHoliday) {
    policy.holidays.pull(removedHoliday._id);
  }
  policy.updatedBy = req.user.id;
  await policy.save();

  if (removedHoliday) {
    await queueAttendanceEvent('holiday.cancelled',
      attendanceHolidayPayload(req.organizationId, removedHoliday, 'cancelled', policy.updatedAt));
    await logPublicHolidayChanged({
      action: 'public_holiday_deleted',
      policy,
      holiday: removedHoliday,
      user: req.user,
      req,
      previousState: removedHoliday,
      details: `Deleted public holiday ${removedHoliday.name} (${holidayDateKey(removedHoliday.date)})`,
    });
  }

  res.json({
    success: true,
    policy,
  });
}

// Remove a holiday by id
router.delete('/holidays/:holidayId',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const policy = await loadPolicyForHolidays(req);
    const holiday = findHolidayById(policy, req.params.holidayId);
    if (!holiday) throw new AppError('Holiday not found', 404, 'NOT_FOUND');
    // Keep a plain copy: the subdocument is detached once pulled.
    const removed = { ...holiday.toObject(), _id: holiday._id };
    await removeHolidayAndRespond(req, res, policy, removed);
  })
);

// Remove holiday from policy by date (older clients)
router.delete('/holidays',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const { date } = req.body;

    if (!date) {
      throw new AppError('Holiday date is required', 400, 'VALIDATION_ERROR');
    }

    const policy = await loadPolicyForHolidays(req);
    const dateKey = holidayDateKey(parseHolidayDate(date));
    const match = policy.holidays.find((holiday) => holidayDateKey(holiday.date) === dateKey);
    const removed = match ? { ...match.toObject(), _id: match._id } : null;
    await removeHolidayAndRespond(req, res, policy, removed);
  })
);

// Load the Nigeria federal public holidays for a year. Safe to run again:
// holidays that clash with existing ones are skipped, not duplicated.
router.post('/holidays/presets/ng',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const year = Number(req.body.year);
    if (!isSupportedPresetYear(year)) {
      throw new AppError(`Choose a year between ${MIN_PRESET_YEAR} and ${MAX_PRESET_YEAR}`, 400, 'VALIDATION_ERROR');
    }

    const { holidays: presetHolidays, missingEid } = buildNigeriaHolidays(year);
    const policy = await loadPolicyForHolidays(req);

    const added = [];
    const skipped = [];
    for (const candidate of presetHolidays) {
      const clash = findClashingHoliday(policy.holidays, { dateKey: candidate.date, isRecurring: candidate.isRecurring });
      if (clash) {
        skipped.push({
          name: candidate.name,
          date: candidate.date,
          isRecurring: candidate.isRecurring,
          existingHoliday: serializeHoliday(clash),
        });
        continue;
      }
      policy.holidays.push({
        name: candidate.name,
        date: new Date(`${candidate.date}T00:00:00.000Z`),
        isRecurring: candidate.isRecurring,
        needsConfirmation: candidate.needsConfirmation,
      });
      added.push(policy.holidays[policy.holidays.length - 1]);
    }

    const calendarWasEmpty = !policy.holidayCalendar;
    if (calendarWasEmpty) policy.holidayCalendar = 'NG';

    if (added.length > 0 || calendarWasEmpty) {
      policy.updatedBy = req.user.id;
      await policy.save();
    }

    for (const holiday of added) {
      await queueAttendanceEvent('holiday.updated',
        attendanceHolidayPayload(req.organizationId, holiday, 'active', policy.updatedAt));
    }
    if (added.length > 0) {
      await logPublicHolidayChanged({
        action: 'public_holidays_preset_applied',
        policy,
        holiday: null,
        user: req.user,
        req,
        details: `Added ${added.length} Nigeria public holiday(s) for ${year}`,
        metadata: {
          preset: 'NG',
          year,
          added: added.map(serializeHoliday),
          skipped: skipped.map(({ name, date }) => ({ name, date })),
          missingEid,
        },
      });
    }

    res.json({
      success: true,
      year,
      calendar: policy.holidayCalendar,
      added: added.map(serializeHoliday),
      skipped,
      manualEntryRequired: missingEid,
    });
  })
);

// Get holidays for a specific year (UTC calendar years)
router.get('/holidays', asyncHandler(async (req, res) => {
  const year = parseInt(req.query.year) || new Date().getUTCFullYear();

  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);

  // Filter holidays for the requested year
  const yearHolidays = policy.holidays.filter(h => {
    const holidayDate = new Date(h.date);
    if (h.isRecurring) {
      return true; // Recurring holidays apply to all years
    }
    return holidayDate.getUTCFullYear() === year;
  }).map(h => {
    const holidayDate = new Date(h.date);
    if (h.isRecurring) {
      // Adjust to requested year
      holidayDate.setUTCFullYear(year);
    }
    return {
      id: h._id.toString(),
      date: holidayDate,
      name: h.name,
      isRecurring: h.isRecurring,
      needsConfirmation: Boolean(h.needsConfirmation),
    };
  });

  // Sort by date
  yearHolidays.sort((a, b) => new Date(a.date) - new Date(b.date));

  res.json({
    year,
    holidayCalendar: policy.holidayCalendar || null,
    holidays: yearHolidays,
  });
}));

// Get leave entitlements
router.get('/entitlements', asyncHandler(async (req, res) => {
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);

  const leaveTypes = getPolicyLeaveTypes(policy);
  const entitlements = Object.fromEntries(leaveTypes.map((definition) => [definition.key, definition.defaultDays]));

  res.json({
    entitlements,
    leaveTypes,
    requiresApproval: policy.requiresApproval,
    autoApproveTypes: policy.autoApproveTypes,
    maxConsecutiveDays: policy.maxConsecutiveDays,
    advanceNoticeDays: policy.advanceNoticeDays,
  });
}));

module.exports = router;
