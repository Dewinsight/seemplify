const { calculateLeaveDayBreakdown, isRangeTooLong } = require('./leaveCalculations');

// Statuses that are still charged against an employee's balance.
const CHARGED_STATUSES = ['pending', 'approved'];

/**
 * Recounts each request with the organization's current working days,
 * timezone and holidays, and returns the ones that were charged more days
 * than they should have been (SS-3). Only the policy decides the count, so
 * every tenant gets its own rules.
 */
function findHolidayOvercharges(requests = [], policy = {}) {
  const rules = {
    timezone: policy.timezone || 'UTC',
    holidays: policy.holidays || [],
    workingDays: policy.workingDays && policy.workingDays.length ? policy.workingDays : undefined,
  };

  return requests
    .filter((request) => CHARGED_STATUSES.includes(request.status))
    // Requests stored before the 366-day cap are skipped, never counted day by day.
    .filter((request) => !isRangeTooLong(request.startDate, request.endDate))
    .map((request) => {
      const { numberOfDays, excludedHolidays } = calculateLeaveDayBreakdown(request.startDate, request.endDate, rules);
      const charged = Number(request.numberOfDays) || 0;
      return {
        requestId: String(request._id),
        userId: request.userId,
        userName: request.userName,
        userEmail: request.userEmail,
        leaveType: request.leaveType,
        leaveTypeName: request.leaveTypeName,
        startDate: request.startDate,
        endDate: request.endDate,
        status: request.status,
        chargedDays: charged,
        correctDays: numberOfDays,
        overchargedDays: charged - numberOfDays,
        excludedHolidays,
      };
    })
    .filter((item) => item.overchargedDays > 0 && item.excludedHolidays.length > 0);
}

module.exports = { findHolidayOvercharges, CHARGED_STATUSES };
