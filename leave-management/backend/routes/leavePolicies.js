const express = require('express');
const mongoose = require('mongoose');
const { parse } = require('csv-parse/sync');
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
const { deliverPendingAttendanceEvents, queueAttendanceEvent } = require('../services/attendanceIntegrationService');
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
      'accrualMethod',
      'accrualDay',
      'notifyApproversOnRequest',
      'notifyRequesterOnDecision',
      'relieverRequirement',
      'reminderDaysBeforeLeave',
      'customSettings',
    ];

    // Holidays change only through the /holidays routes, which apply the clash
    // rules, write an audit entry per change and refuse a lost race with 409.
    // Replacing the whole list here would skip all of that and could drop a
    // holiday another admin just added.
    if (updates.holidays !== undefined || updates.holidayCalendar !== undefined) {
      throw new AppError(
        'Public holidays can’t be changed here. Use the /leave-policies/holidays routes.',
        400,
        'USE_HOLIDAY_ROUTES'
      );
    }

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
// Holidays are UTC calendar dates stored at UTC midnight. Day counts read
// them through createHolidayMatcher: a yearly holiday (isRecurring) matches
// the same month and day every year, a one-off holiday only its own date.
//
// Rules when HR adds or edits a holiday:
//  - Two one-off holidays on the same date are duplicates.
//  - A one-off holiday on a month and day that already repeats every year is
//    a duplicate: that date is already a holiday.
//  - Two yearly holidays on the same month and day are duplicates.
//  - A yearly holiday on a month and day that has one-off holidays (in any
//    year) is refused with ONE_OFF_CONFLICT and the list of those one-offs.
//    Sending replaceOneOffs: true replaces them with the yearly holiday.
//  - A yearly holiday cannot fall on 29 February: it would apply only in
//    leap years. Add it for that year only instead.

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
// A full timestamp must name its zone (Z or ±hh:mm). Without one, Date reads
// it in the server's local time, which can move the holiday by a day.
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const MAX_HOLIDAY_NAME_LENGTH = 100;

function holidayDateKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

const monthDay = (dateKey) => dateKey.slice(5);
const isLeapYear = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

// Parses YYYY-MM-DD as a UTC calendar date. Full ISO timestamps with a zone
// (from older clients) keep their UTC calendar day. Anything else is refused.
// Returns a Date at UTC midnight.
function parseHolidayDate(value) {
  if (typeof value !== 'string') {
    throw new AppError('Enter the holiday date as YYYY-MM-DD', 400, 'VALIDATION_ERROR');
  }
  const text = value.trim();
  const match = DATE_ONLY.exec(text);
  if (match) {
    const [, year, month, day] = match.map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      throw new AppError('Enter a real calendar date', 400, 'VALIDATION_ERROR');
    }
    return date;
  }
  const key = ISO_WITH_ZONE.test(text) ? holidayDateKey(text) : null;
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

function assertNotYearlyLeapDay(dateKey, isRecurring) {
  if (isRecurring && monthDay(dateKey) === '02-29') {
    throw new AppError(
      'A holiday on 29 February can’t repeat every year, because most years have no 29 February. Turn off “Repeat every year” and add it for each leap year instead',
      400,
      'LEAP_DAY_NOT_YEARLY'
    );
  }
}

// The holiday that already makes this exact date a holiday, if any.
function findCoveringHoliday(holidays, dateKey, excludeId) {
  return (holidays || []).find((holiday) => {
    if (excludeId && String(holiday._id) === String(excludeId)) return false;
    const existingKey = holidayDateKey(holiday.date);
    if (!existingKey) return false;
    return holiday.isRecurring ? monthDay(existingKey) === monthDay(dateKey) : existingKey === dateKey;
  }) || null;
}

// Checks a holiday HR wants to save against the others. Returns
// { duplicate } for a true duplicate, { oneOffConflicts } when a yearly
// holiday would overlap one-off holidays on the same month and day, or {}.
function checkHolidayClash(holidays, { dateKey, isRecurring }, excludeId) {
  const others = (holidays || []).filter((holiday) =>
    !(excludeId && String(holiday._id) === String(excludeId)) && holidayDateKey(holiday.date));
  if (!isRecurring) {
    const duplicate = findCoveringHoliday(others, dateKey);
    return duplicate ? { duplicate } : {};
  }
  const sameMonthDay = others.filter((holiday) => monthDay(holidayDateKey(holiday.date)) === monthDay(dateKey));
  const duplicate = sameMonthDay.find((holiday) => holiday.isRecurring);
  if (duplicate) return { duplicate };
  return sameMonthDay.length > 0 ? { oneOffConflicts: sameMonthDay } : {};
}

function formatLongDate(dateKey, { withYear = true } = {}) {
  return new Date(`${dateKey}T00:00:00.000Z`).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC',
  });
}

function duplicateMessage(existing) {
  const key = holidayDateKey(existing.date);
  const label = existing.name ? existing.name : 'Another holiday';
  return existing.isRecurring
    ? `${label} is already a holiday on ${formatLongDate(key, { withYear: false })} every year`
    : `${label} is already a holiday on ${formatLongDate(key)}`;
}

function oneOffConflictMessage(conflicts) {
  const listed = conflicts
    .map((holiday) => `${holiday.name || 'Holiday'} (${formatLongDate(holidayDateKey(holiday.date))})`)
    .join(', ');
  return conflicts.length === 1
    ? `${listed} is already set for that year only. Replace it with a holiday that repeats every year?`
    : `${listed} are already set for their years only. Replace them with a holiday that repeats every year?`;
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

function findHolidayById(policy, holidayId) {
  if (!mongoose.isValidObjectId(holidayId)) return null;
  return policy.holidays.id(holidayId) || null;
}

const plainHoliday = (holiday) => ({ ...holiday.toObject(), _id: holiday._id });

// Two admins can change holidays at the same time. Each change reads the
// policy, checks for clashes, then saves. Without a guard both saves would
// pass and the second could add a duplicate. Every holiday save below:
//  - runs in a transaction, so the policy change, its audit entry and its
//    Time & Attendance outbox rows are saved together or not at all, and
//  - calls increment(), so the save matches only the policy version it read.
// If the policy changed in between, the save fails and the request gets a 409
// POLICY_CHANGED. Nothing is saved, so the client can reload and try again.
const POLICY_CHANGED_MESSAGE = 'Someone else changed the public holidays while you were saving. Nothing was saved. Reload the list and try again.';

function isConcurrentPolicyChange(error) {
  return error?.name === 'VersionError'
    || error?.code === 112 // WriteConflict
    || Boolean(error?.hasErrorLabel?.('TransientTransactionError'));
}

// Loads the policy in a transaction and runs change(policy, session). change
// saves with savePolicy and writes its audit entry and outbox rows with the
// same session. When change returns null (it already sent a refusal) nothing
// is committed. Returns { policy, result } after a commit, or null. After a
// commit the outbox rows are sent in the background.
//
// Transactions need MongoDB to run as a replica set (production does; see
// .env.example). On a standalone server every holiday change fails.
async function changeHolidays(req, change) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const policy = await LeavePolicy.findOne({ organizationId: req.organizationId }).session(session);
    if (!policy) throw new AppError('Leave policy not found', 404, 'NOT_FOUND');
    const result = await change(policy, session);
    if (result === null) {
      await session.abortTransaction();
      return null;
    }
    await session.commitTransaction();
    deliverPendingAttendanceEvents().catch((error) => console.error('Holiday delivery error:', error));
    return { policy, result };
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction().catch(() => {});
    }
    if (isConcurrentPolicyChange(error)) {
      throw new AppError(POLICY_CHANGED_MESSAGE, 409, 'POLICY_CHANGED');
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

async function savePolicy(req, policy, session) {
  policy.updatedBy = req.user.id;
  policy.increment();
  await policy.save({ session });
}

// Applies the clash rules. Returns the one-off holidays to replace (removed
// from the policy, not yet saved), or sends the refusal and returns null.
function resolveClash(res, policy, candidate, excludeId, replaceOneOffs) {
  const { duplicate, oneOffConflicts } = checkHolidayClash(policy.holidays, candidate, excludeId);
  if (duplicate) {
    throw new AppError(duplicateMessage(duplicate), 400, 'DUPLICATE_HOLIDAY');
  }
  if (!oneOffConflicts) return [];
  if (!replaceOneOffs) {
    res.status(409).json({
      error: oneOffConflictMessage(oneOffConflicts),
      code: 'ONE_OFF_CONFLICT',
      conflicts: oneOffConflicts.map(serializeHoliday),
    });
    return null;
  }
  const replaced = oneOffConflicts.map(plainHoliday);
  replaced.forEach((holiday) => policy.holidays.pull(holiday._id));
  return replaced;
}

// Queues outbox rows inside the transaction (after savePolicy, so updatedAt is set).
async function queueHolidayEvent(req, policy, session, event, holiday) {
  const status = event === 'holiday.cancelled' ? 'cancelled' : 'active';
  await queueAttendanceEvent(event,
    attendanceHolidayPayload(req.organizationId, holiday, status, policy.updatedAt), undefined, { session });
}

async function announceReplacedHolidays(req, policy, session, replaced) {
  for (const holiday of replaced) {
    await queueHolidayEvent(req, policy, session, 'holiday.cancelled', holiday);
  }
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
    const replaceOneOffs = parseOptionalBoolean(req.body.replaceOneOffs, 'replaceOneOffs') || false;
    const dateKey = holidayDateKey(holidayDate);
    assertNotYearlyLeapDay(dateKey, isRecurring);

    const saved = await changeHolidays(req, async (policy, session) => {
      const replaced = resolveClash(res, policy, { dateKey, isRecurring }, null, replaceOneOffs);
      if (!replaced) return null;

      policy.holidays.push({ date: holidayDate, name, isRecurring, needsConfirmation: false });
      await savePolicy(req, policy, session);

      const addedHoliday = policy.holidays[policy.holidays.length - 1];
      await announceReplacedHolidays(req, policy, session, replaced);
      await queueHolidayEvent(req, policy, session, 'holiday.updated', addedHoliday);
      await logPublicHolidayChanged({
        action: 'public_holiday_created',
        policy,
        holiday: addedHoliday,
        user: req.user,
        req,
        session,
        details: `Added public holiday ${addedHoliday.name} (${dateKey}${addedHoliday.isRecurring ? ', every year' : ''})`
          + (replaced.length ? `, replacing ${replaced.length} one-off holiday(s)` : ''),
        metadata: replaced.length ? { replaced: replaced.map(serializeHoliday) } : undefined,
      });
      return { addedHoliday, replaced };
    });
    if (!saved) return;

    const { policy, result: { addedHoliday, replaced } } = saved;

    res.status(201).json({
      success: true,
      holiday: serializeHoliday(addedHoliday),
      replaced: replaced.map(serializeHoliday),
      policy,
    });
  })
);

// Edit a holiday's name, date or yearly setting. Saving an edit confirms the
// date, which clears needsConfirmation unless the request sets it.
//
// The list shows a yearly holiday in the year being viewed, so clients send
// that year back. When a yearly holiday stays yearly on the same month and
// day, its saved date is kept: only a real date change moves it.
router.put('/holidays/:holidayId',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const name = parseHolidayName(req.body.name, { required: false });
    const holidayDate = req.body.date === undefined ? undefined : parseHolidayDate(req.body.date);
    const isRecurring = parseOptionalBoolean(req.body.isRecurring, 'isRecurring');
    const needsConfirmation = parseOptionalBoolean(req.body.needsConfirmation, 'needsConfirmation');
    const replaceOneOffs = parseOptionalBoolean(req.body.replaceOneOffs, 'replaceOneOffs') || false;

    const saved = await changeHolidays(req, async (policy, session) => {
      const holiday = findHolidayById(policy, req.params.holidayId);
      if (!holiday) throw new AppError('Holiday not found', 404, 'NOT_FOUND');

      const previousState = holiday.toObject();
      const nextRecurring = isRecurring === undefined ? Boolean(holiday.isRecurring) : isRecurring;
      const keepsYearlyDay = holidayDate && holiday.isRecurring && nextRecurring
        && monthDay(holidayDateKey(holidayDate)) === monthDay(holidayDateKey(holiday.date));
      const nextDate = holidayDate && !keepsYearlyDay ? holidayDate : holiday.date;
      const dateKey = holidayDateKey(nextDate);
      assertNotYearlyLeapDay(dateKey, nextRecurring);
      const replaced = resolveClash(res, policy, { dateKey, isRecurring: nextRecurring }, holiday._id, replaceOneOffs);
      if (!replaced) return null;

      if (name !== undefined) holiday.name = name;
      holiday.date = nextDate;
      holiday.isRecurring = nextRecurring;
      holiday.needsConfirmation = needsConfirmation === undefined ? false : needsConfirmation;
      await savePolicy(req, policy, session);
      await announceReplacedHolidays(req, policy, session, replaced);
      await queueHolidayEvent(req, policy, session, 'holiday.updated', holiday);

      await logPublicHolidayChanged({
        action: 'public_holiday_updated',
        policy,
        holiday,
        user: req.user,
        req,
        session,
        previousState,
        details: `Updated public holiday ${holiday.name} (${dateKey}${holiday.isRecurring ? ', every year' : ''})`
          + (replaced.length ? `, replacing ${replaced.length} one-off holiday(s)` : ''),
        metadata: replaced.length ? { replaced: replaced.map(serializeHoliday) } : undefined,
      });
      return { holiday, replaced };
    });
    if (!saved) return;

    const { policy, result: { holiday, replaced } } = saved;

    res.json({
      success: true,
      holiday: serializeHoliday(holiday),
      replaced: replaced.map(serializeHoliday),
      policy,
    });
  })
);

// Removes the holiday that findHoliday(policy) returns, if any, and responds.
async function removeHolidayAndRespond(req, res, findHoliday) {
  const { policy } = await changeHolidays(req, async (policy, session) => {
    const match = findHoliday(policy);
    // Keep a plain copy: the subdocument is detached once pulled.
    const removed = match ? plainHoliday(match) : null;
    // An older client's delete by date that matches nothing changes nothing:
    // no save, so no version bump that could make another admin's save fail.
    if (!removed) return { removed };
    policy.holidays.pull(removed._id);
    await savePolicy(req, policy, session);
    await queueHolidayEvent(req, policy, session, 'holiday.cancelled', removed);
    await logPublicHolidayChanged({
      action: 'public_holiday_deleted',
      policy,
      holiday: removed,
      user: req.user,
      req,
      session,
      previousState: removed,
      details: `Deleted public holiday ${removed.name} (${holidayDateKey(removed.date)})`,
    });
    return { removed };
  });

  res.json({
    success: true,
    policy,
  });
}

// Remove a holiday by id
router.delete('/holidays/:holidayId',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    await removeHolidayAndRespond(req, res, (policy) => {
      const holiday = findHolidayById(policy, req.params.holidayId);
      if (!holiday) throw new AppError('Holiday not found', 404, 'NOT_FOUND');
      return holiday;
    });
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

    const dateKey = holidayDateKey(parseHolidayDate(date));
    await removeHolidayAndRespond(req, res, (policy) =>
      policy.holidays.find((holiday) => holidayDateKey(holiday.date) === dateKey));
  })
);

const normalizeName = (name) => String(name || '').toLowerCase().replace(/[^a-z]/g, '');

function previewHolidayImport({ year, csv }, existingHolidays) {
  if (!isSupportedPresetYear(year)) {
    throw new AppError(`Choose a year between ${MIN_PRESET_YEAR} and ${MAX_PRESET_YEAR}`, 400, 'VALIDATION_ERROR');
  }
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > 64 * 1024) {
    throw new AppError('Choose a CSV file up to 64 KB', 400, 'VALIDATION_ERROR');
  }

  let records;
  try {
    records = parse(csv, {
      bom: true,
      info: true,
      record_delimiter: ['\r\n', '\n', '\r'],
      relax_column_count: true,
      skip_empty_lines: true,
      trim: true,
    });
  } catch (error) {
    const location = Number.isInteger(error.lines) ? ` near line ${error.lines}` : '';
    throw new AppError(`Check the CSV formatting${location} and try again`, 400, 'INVALID_HOLIDAY_CSV');
  }

  const [header, ...data] = records;
  if (header?.record.length !== 2 || header.record.join(',').toLowerCase() !== 'date,name') {
    throw new AppError('Use the CSV column headers date,name in that order', 400, 'INVALID_HOLIDAY_CSV');
  }
  if (!data.length || data.length > 366) {
    throw new AppError('Include between 1 and 366 holiday rows', 400, 'INVALID_HOLIDAY_CSV');
  }

  const seenDates = new Set();
  return data.map(({ record, info }) => {
    const [date = '', name = ''] = record;
    const row = { line: info.lines, date, name, errors: [] };
    if (record.length !== 2) {
      row.errors.push('Enter two columns: date and name');
      return row;
    }

    let dateKey;
    try {
      if (!DATE_ONLY.test(date)) throw new AppError('Enter the date as YYYY-MM-DD', 400, 'VALIDATION_ERROR');
      dateKey = holidayDateKey(parseHolidayDate(date));
      if (!dateKey.startsWith(`${year}-`)) row.errors.push(`Enter a date in ${year}`);
    } catch (error) {
      row.errors.push(error.message);
    }
    try {
      row.name = parseHolidayName(name, { required: true });
    } catch (error) {
      row.errors.push(error.message);
    }

    if (row.errors.length === 0) {
      const existing = findCoveringHoliday(existingHolidays, dateKey);
      if (existing) row.errors.push(duplicateMessage(existing));
      if (seenDates.has(dateKey)) row.errors.push('This date already appears in the CSV');
      seenDates.add(dateKey);
    }
    return row;
  });
}

router.post('/holidays/import/preview',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const policy = await LeavePolicy.findOne({ organizationId: req.organizationId });
    if (!policy) throw new AppError('Leave policy not found', 404, 'NOT_FOUND');
    res.json({ rows: previewHolidayImport(req.body, policy.holidays) });
  })
);

router.post('/holidays/import',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    // Same guard as the other holiday changes: the import, its attendance
    // events and its audit entry are saved together, and a concurrent change
    // gets a 409 POLICY_CHANGED.
    const { result } = await changeHolidays(req, async (policy, session) => {
      const rows = previewHolidayImport(req.body, policy.holidays);
      if (rows.some((row) => row.errors.length)) return { rows };

      const added = rows.map(({ date, name }) => {
        policy.holidays.push({ date: parseHolidayDate(date), name, isRecurring: false, needsConfirmation: false });
        return policy.holidays[policy.holidays.length - 1];
      });
      await savePolicy(req, policy, session);

      for (const holiday of added) {
        await queueHolidayEvent(req, policy, session, 'holiday.updated', holiday);
      }
      await logPublicHolidayChanged({
        action: 'public_holidays_imported',
        policy,
        holiday: null,
        user: req.user,
        req,
        session,
        details: `Imported ${added.length} public holiday(s) for ${req.body.year}`,
        metadata: { year: req.body.year, added: added.map(serializeHoliday) },
      });
      return { added };
    });

    if (result.rows) {
      return res.status(422).json({ error: 'Correct the highlighted rows before saving', rows: result.rows });
    }
    const { added } = result;
    res.status(201).json({ added: added.map(serializeHoliday) });
  })
);

// Load the Nigeria federal public holidays for a year. Safe to run again.
// A preset date is skipped when that exact date is already a holiday (a
// yearly holiday on that month and day, or a one-off on that date). An
// estimated Eid is also skipped when a holiday with its name is already in
// that year: HR has usually moved it to the announced day. It never changes
// HR's own holidays: a fixed holiday that would clash with one-off holidays in
// other years is added for this year only.
router.post('/holidays/presets/ng',
  requireLeavePermission('manage_policies'),
  asyncHandler(async (req, res) => {
    const year = Number(req.body.year);
    if (!isSupportedPresetYear(year)) {
      throw new AppError(`Choose a year between ${MIN_PRESET_YEAR} and ${MAX_PRESET_YEAR}`, 400, 'VALIDATION_ERROR');
    }

    const { holidays: presetHolidays, missingEid } = buildNigeriaHolidays(year);

    const { policy, result: { added, addedThisYearOnly, skipped, manualEntryRequired } } = await changeHolidays(req, async (policy, session) => {
      const added = [];
      const addedThisYearOnly = [];
      const skipped = [];
      const inYear = (holiday) => holiday.isRecurring || holidayDateKey(holiday.date)?.startsWith(`${year}-`);
      const existingByName = new Map(policy.holidays.filter(inYear)
        .map((holiday) => [normalizeName(holiday.name), holiday]));
      for (const candidate of presetHolidays) {
        const covering = findCoveringHoliday(policy.holidays, candidate.date)
          || (candidate.needsConfirmation ? existingByName.get(normalizeName(candidate.name)) : null);
        if (covering) {
          skipped.push({
            name: candidate.name,
            date: candidate.date,
            isRecurring: candidate.isRecurring,
            existingHoliday: serializeHoliday(covering),
          });
          continue;
        }
        let isRecurring = candidate.isRecurring;
        let conflicts = [];
        if (isRecurring) {
          conflicts = checkHolidayClash(policy.holidays, { dateKey: candidate.date, isRecurring: true }).oneOffConflicts || [];
          if (conflicts.length > 0) isRecurring = false;
        }
        policy.holidays.push({
          name: candidate.name,
          date: new Date(`${candidate.date}T00:00:00.000Z`),
          isRecurring,
          needsConfirmation: candidate.needsConfirmation,
        });
        const holiday = policy.holidays[policy.holidays.length - 1];
        added.push(holiday);
        if (conflicts.length > 0) {
          addedThisYearOnly.push({ holiday, conflicts: conflicts.map(serializeHoliday) });
        }
      }

      // Eid holidays without a known date stay on the to-do list until HR has
      // added a holiday with that name in this year.
      const namesThisYear = new Set(policy.holidays.filter(inYear).map((holiday) => normalizeName(holiday.name)));
      const manualEntryRequired = missingEid.filter((name) => !namesThisYear.has(normalizeName(name)));

      const calendarWasEmpty = !policy.holidayCalendar;
      if (calendarWasEmpty) policy.holidayCalendar = 'NG';

      if (added.length > 0 || calendarWasEmpty) {
        await savePolicy(req, policy, session);
      }
      for (const holiday of added) {
        await queueHolidayEvent(req, policy, session, 'holiday.updated', holiday);
      }
      if (added.length > 0) {
        await logPublicHolidayChanged({
          action: 'public_holidays_preset_applied',
          policy,
          holiday: null,
          user: req.user,
          req,
          session,
          details: `Added ${added.length} Nigeria public holiday(s) for ${year}`,
          metadata: {
            preset: 'NG',
            year,
            added: added.map(serializeHoliday),
            addedThisYearOnly: addedThisYearOnly.map(({ holiday }) => holiday._id.toString()),
            skipped: skipped.map(({ name, date }) => ({ name, date })),
            manualEntryRequired,
          },
        });
      }
      return { added, addedThisYearOnly, skipped, manualEntryRequired };
    });

    res.json({
      success: true,
      year,
      calendar: policy.holidayCalendar,
      added: added.map(serializeHoliday),
      addedThisYearOnly: addedThisYearOnly.map(({ holiday, conflicts }) => ({
        holiday: serializeHoliday(holiday),
        conflicts,
      })),
      skipped,
      manualEntryRequired,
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
      // Day counts match yearly holidays by month and day, so a yearly
      // 29 February (only possible in older data) has no date in other years.
      return !(holidayDate.getUTCMonth() === 1 && holidayDate.getUTCDate() === 29 && !isLeapYear(year));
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
      // The date as saved. A yearly holiday's `date` is moved into the
      // requested year; storedDate keeps the year it was saved with.
      storedDate: holidayDateKey(h.date),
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
