const { format, addDays, differenceInDays, isWeekend, parseISO } = require('date-fns');
const { utcToZonedTime, zonedTimeToUtc } = require('date-fns-tz');
const { resolveApprovalRoute } = require('./approvalRouting');
const { fetchOrganizationDirectory } = require('./rosterService');

/**
 * Holiday dates are stored as calendar dates (UTC midnight), so read them in
 * UTC. Reading them in the server's local timezone can shift them by a day.
 */
function toHolidayDateKey(holiday) {
  const raw = holiday && holiday.date !== undefined ? holiday.date : holiday;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/**
 * Returns a function that finds the holiday on a 'yyyy-MM-dd' date.
 * Holidays marked isRecurring match the same month and day in every year;
 * other holidays match only their exact date.
 */
function createHolidayMatcher(holidays = []) {
  const exact = new Map();
  const yearly = new Map();
  for (const holiday of holidays || []) {
    const key = toHolidayDateKey(holiday);
    if (!key) continue;
    if (holiday && holiday.isRecurring) {
      if (!yearly.has(key.slice(5))) yearly.set(key.slice(5), holiday);
    } else if (!exact.has(key)) {
      exact.set(key, holiday);
    }
  }
  return (dateStr) => exact.get(dateStr) || yearly.get(dateStr.slice(5)) || null;
}

/**
 * The calendar day a leave date means, as local midnight. A date without a time
 * ('2026-12-21', stored as UTC midnight) is that day everywhere; converting it
 * would move it to the day before west of UTC. Other values are real moments.
 */
function toCalendarDay(value, timezone) {
  const date = new Date(value);
  const dateOnly = !Number.isNaN(date.getTime()) && date.getTime() % (24 * 60 * 60 * 1000) === 0;
  const day = dateOnly
    ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
    : utcToZonedTime(typeof value === 'string' ? parseISO(value) : date, timezone);
  day.setHours(0, 0, 0, 0);
  return day;
}

/**
 * Calculate the number of working days between two dates
 * Excludes weekends and holidays
 */
// Longest date range counted day by day. Leave requests and previews are
// capped here so a huge range cannot block the server (SS-3 review).
const MAX_RANGE_DAYS = 366;

function isRangeTooLong(startDate, endDate) {
  const start = typeof startDate === 'string' ? parseISO(startDate) : new Date(startDate);
  const end = typeof endDate === 'string' ? parseISO(endDate) : new Date(endDate);
  return (end - start) / (24 * 60 * 60 * 1000) > MAX_RANGE_DAYS;
}

function calculateLeaveDays(startDate, endDate, policy = {}) {
  return calculateLeaveDayBreakdown(startDate, endDate, policy).numberOfDays;
}

/**
 * Same count as calculateLeaveDays, plus the holidays that were left out
 * because they fall on a working day: { numberOfDays, excludedHolidays }.
 */
function calculateLeaveDayBreakdown(startDate, endDate, policy = {}) {
  if (isRangeTooLong(startDate, endDate)) {
    throw new RangeError(`Leave ranges are limited to ${MAX_RANGE_DAYS} days`);
  }
  const {
    timezone = 'UTC',
    holidays = [],
    workingDays = [1, 2, 3, 4, 5], // Monday to Friday
  } = policy;

  const start = toCalendarDay(startDate, timezone);
  const end = toCalendarDay(endDate, timezone);

  let days = 0;
  let current = new Date(start);
  const excludedHolidays = [];

  const findHoliday = createHolidayMatcher(holidays);

  while (current <= end) {
    const dayOfWeek = current.getDay();
    const dateStr = format(current, 'yyyy-MM-dd');

    // Check if working day
    if (workingDays.includes(dayOfWeek)) {
      const holiday = findHoliday(dateStr);
      if (holiday) {
        excludedHolidays.push({ name: holiday.name || '', date: dateStr });
      } else {
        days++;
      }
    }

    current = addDays(current, 1);
  }

  return { numberOfDays: days, excludedHolidays };
}

/**
 * Validate leave request dates
 */
function validateLeaveDates(startDate, endDate, policy = {}, options = {}) {
  const {
    timezone = 'UTC',
    advanceNoticeDays = 0,
    maxConsecutiveDays,
    holidays = [],
    workingDays = [1, 2, 3, 4, 5],
  } = policy;

  const errors = [];

  const start = toCalendarDay(startDate, timezone);
  const end = toCalendarDay(endDate, timezone);
  const now = utcToZonedTime(new Date(), timezone);

  // Check date order
  if (start > end) {
    errors.push('Start date must be before or equal to end date');
  }

  // Check start date is not in the past
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const startDay = start;

  if (startDay < today) {
    errors.push('Start date cannot be in the past');
  }

  // Check advance notice (only if policy requires it)
  if (advanceNoticeDays > 0) {
    const daysUntilStart = differenceInDays(startDay, today);
    if (daysUntilStart < advanceNoticeDays) {
      errors.push(`Leave must be requested at least ${advanceNoticeDays} days in advance`);
    }
  }
  // If advanceNoticeDays is 0, no advance notice is required

  // Calculate leave days
  const days = calculateLeaveDays(startDate, endDate, { timezone, holidays, workingDays });

  const requestLimit = Object.prototype.hasOwnProperty.call(options, 'maxConsecutiveDays')
    ? options.maxConsecutiveDays
    : maxConsecutiveDays;

  // Check the selected leave type's request limit. Ordinary leave types inherit
  // the organization limit; protected/family leave can use a larger entitlement.
  if (requestLimit && days > requestLimit) {
    const subject = options.leaveTypeName ? `${options.leaveTypeName} requests` : 'Leave requests';
    errors.push(`${subject} can include up to ${requestLimit} consecutive working days`);
  }

  return {
    isValid: errors.length === 0,
    errors,
    numberOfDays: days,
  };
}

/**
 * Find the approver for a leave request.
 *
 * Delegates to the single SS-6 resolver (services/approvalRouting.js):
 * line manager → manager of the team above (walking up) → HR, never the
 * requester. The same call backs the "who will approve" preview and request
 * submission.
 *
 * `options.directory` may be passed to reuse an already-loaded Identity
 * directory (tests, batch use). When omitted the directory is loaded from
 * Seemplify Identity; if that fails, routing degrades to the requester's OIDC
 * team claims only.
 */
async function findApprover(userId, organizationId, userinfo, specificTeamId = null, options = {}) {
  let directory = options.directory;
  if (directory === undefined) {
    try {
      directory = await fetchOrganizationDirectory(organizationId);
    } catch (error) {
      console.warn('Approval routing: Identity directory unavailable, using OIDC team claims only:', error.message);
      directory = null;
    }
  }

  const route = resolveApprovalRoute({
    requesterId: userId,
    organizationId,
    claimTeams: userinfo?.teams || [],
    directory,
    teamId: specificTeamId,
  });

  return {
    approverId: route.approver?.userId || undefined,
    approverName: route.approver?.name || undefined,
    approverEmail: route.approver?.email || undefined,
    teamId: route.team?.id || undefined,
    teamName: route.team?.name || undefined,
    // Always one of the LeaveRequest.assignedApprover.assignmentType values.
    assignmentType: route.rule,
    route,
  };
}

/**
 * Get holidays for a date range
 */
/**
 * Returns one entry per holiday date inside the range, including yearly
 * repeats: { name, date: 'yyyy-MM-dd', isRecurring }.
 */
function getHolidaysInRange(startDate, endDate, holidays = []) {
  const start = typeof startDate === 'string' ? parseISO(startDate) : new Date(startDate);
  const end = typeof endDate === 'string' ? parseISO(endDate) : new Date(endDate);
  const findHoliday = createHolidayMatcher(holidays);
  const found = [];

  for (let current = new Date(start); current <= end; current = addDays(current, 1)) {
    const dateStr = format(current, 'yyyy-MM-dd');
    const holiday = findHoliday(dateStr);
    if (holiday) {
      found.push({ name: holiday.name || '', date: dateStr, isRecurring: Boolean(holiday.isRecurring) });
    }
  }
  return found;
}

/**
 * Format date for display
 */
function formatDateForDisplay(date, timezone = 'UTC') {
  const zonedDate = utcToZonedTime(new Date(date), timezone);
  return format(zonedDate, 'MMM dd, yyyy');
}

/**
 * Format date range for display
 */
function formatDateRangeForDisplay(startDate, endDate, timezone = 'UTC') {
  const start = formatDateForDisplay(startDate, timezone);
  const end = formatDateForDisplay(endDate, timezone);

  if (start === end) {
    return start;
  }

  return `${start} - ${end}`;
}

module.exports = {
  calculateLeaveDays,
  calculateLeaveDayBreakdown,
  isRangeTooLong,
  MAX_RANGE_DAYS,
  validateLeaveDates,
  findApprover,
  getHolidaysInRange,
  createHolidayMatcher,
  formatDateForDisplay,
  formatDateRangeForDisplay,
};
