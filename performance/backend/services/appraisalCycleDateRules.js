'use strict';

/**
 * Appraisal cycle date rules (SS-7).
 *
 * The server is the authority. `frontend/lib/appraisal-cycle-dates.ts` mirrors
 * this module for instant feedback; `test/appraisal-cycle-date-rules.test.js`
 * runs both against the same cases so they cannot drift.
 *
 * Business rules (unchanged by SS-7):
 *  - The review period needs a start and an end, and must not end before it starts.
 *  - Each scheduled step needs both dates, and must not end before it starts.
 *  - Steps run in order (goal setting, self-assessment, manager review,
 *    calibration, final review) and a step may not start before the previous
 *    scheduled step ends. Manager review may run alongside self-assessment only
 *    when explicit response deadlines are set.
 *  - The review period must end before self-assessment opens, so goal
 *    evidence has a stable cutoff.
 *  - Explicit response deadlines need the manager deadline after the employee one.
 *
 * All comparisons use calendar days (YYYY-MM-DD, UTC), never local datetimes.
 */

const STEP_ORDER = ['goalSetting', 'selfAssessment', 'managerReview', 'calibration', 'finalReview'];

const STEP_LABELS = {
  goalSetting: 'Goal setting',
  selfAssessment: 'Self-assessment',
  managerReview: 'Manager review',
  calibration: 'Calibration',
  finalReview: 'Final review'
};

// Suggested length of each step, in days, when HR asks for suggested dates.
const STEP_LENGTH_DAYS = {
  goalSetting: 14,
  selfAssessment: 14,
  managerReview: 14,
  calibration: 7,
  finalReview: 7
};

const PERIOD_MONTHS_BY_CYCLE_TYPE = {
  annual: 12,
  'semi-annual': 6,
  quarterly: 3,
  probation: 3,
  project: 3,
  adhoc: 3
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Normalise any date input to a calendar day.
 * Returns '' when no date was given, null when the value is not a real date,
 * otherwise 'YYYY-MM-DD' (UTC calendar day).
 */
function toDay(value) {
  if (value === undefined || value === null || value === '') return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const text = String(value).trim();
  if (!text) return '';
  const match = DAY_PATTERN.exec(text);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    // Rejects impossible days such as 2026-02-30.
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? text : null;
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function dayToDate(day) {
  const match = DAY_PATTERN.exec(day);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function addDays(day, days) {
  const date = dayToDate(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addMonths(day, months) {
  const date = dayToDate(day);
  const targetMonth = date.getUTCMonth() + months;
  const target = new Date(Date.UTC(date.getUTCFullYear(), targetMonth, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target.toISOString().slice(0, 10);
}

/** '2026-12-15' -> '15 Dec 2026'. Fixed format so server and browser agree. */
function formatDay(day) {
  const match = DAY_PATTERN.exec(day || '');
  if (!match) return String(day || '');
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function lowerFirst(text) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function stepField(step, edge) {
  return `phases.${step}.${edge}`;
}

/**
 * Collect every date problem at once.
 * @returns {Array<{field: string, code: string, message: string, step?: string, dates: Record<string,string>}>}
 */
function validateCycleDates(input = {}) {
  const errors = [];
  const push = (error) => errors.push({ ...error, dates: error.dates || {} });

  if (input.responseDeadlines) {
    const selfDue = toDay(input.responseDeadlines.selfAssessmentDue);
    const managerDue = toDay(input.responseDeadlines.managerReviewDue);
    if (!selfDue || !managerDue) {
      push({
        field: !selfDue ? 'responseDeadlines.selfAssessmentDue' : 'responseDeadlines.managerReviewDue',
        code: 'RESPONSE_DEADLINE_MISSING',
        message: 'Set both the employee and the manager response deadlines, using the date picker.'
      });
    } else if (managerDue <= selfDue) {
      push({
        field: 'responseDeadlines.managerReviewDue',
        code: 'RESPONSE_DEADLINE_ORDER',
        message: `The manager response deadline is ${formatDay(managerDue)}, but employees respond until ${formatDay(selfDue)}. Set the manager deadline on or after ${formatDay(addDays(selfDue, 1))}.`,
        dates: { selfAssessmentDue: selfDue, managerReviewDue: managerDue, suggested: addDays(selfDue, 1) }
      });
    }
  }

  const periodStart = toDay(input.periodStart);
  const periodEnd = toDay(input.periodEnd);
  let periodValid = true;
  if (!periodStart) {
    periodValid = false;
    push({
      field: 'periodStart',
      code: periodStart === null ? 'PERIOD_START_INVALID' : 'PERIOD_START_REQUIRED',
      message: periodStart === null
        ? 'The review period start is not a real date. Choose one with the date picker.'
        : 'Choose the date the review period starts.'
    });
  }
  if (!periodEnd) {
    periodValid = false;
    push({
      field: 'periodEnd',
      code: periodEnd === null ? 'PERIOD_END_INVALID' : 'PERIOD_END_REQUIRED',
      message: periodEnd === null
        ? 'The review period end is not a real date. Choose one with the date picker.'
        : 'Choose the date the review period ends.'
    });
  }
  if (periodValid && periodEnd < periodStart) {
    periodValid = false;
    push({
      field: 'periodEnd',
      code: 'PERIOD_END_BEFORE_START',
      message: `The review period ends ${formatDay(periodEnd)}, before it starts on ${formatDay(periodStart)}. End the review period on or after ${formatDay(periodStart)}.`,
      dates: { periodStart, periodEnd, suggested: periodStart }
    });
  }

  let previous = null;
  const scheduled = {};
  for (const step of STEP_ORDER) {
    const phase = input.phases && input.phases[step];
    const start = toDay(phase && phase.startDate);
    const end = toDay(phase && phase.endDate);
    const label = STEP_LABELS[step];
    if (start === '' && end === '') continue;

    let valid = true;
    if (start === null || end === null) {
      valid = false;
      push({
        field: stepField(step, start === null ? 'startDate' : 'endDate'),
        code: 'STEP_DATE_INVALID',
        step,
        message: `${label} ${start === null ? 'start' : 'end'} is not a real date. Choose one with the date picker.`
      });
    } else if (!start || !end) {
      valid = false;
      push({
        field: stepField(step, !start ? 'startDate' : 'endDate'),
        code: !start ? 'STEP_START_REQUIRED' : 'STEP_END_REQUIRED',
        step,
        message: !start
          ? `${label} ends ${formatDay(end)} but has no start date. Add a start date on or before ${formatDay(end)}, or clear the end date to leave ${lowerFirst(label)} unscheduled.`
          : `${label} starts ${formatDay(start)} but has no end date. Add an end date on or after ${formatDay(start)}, or clear the start date to leave ${lowerFirst(label)} unscheduled.`,
        dates: !start ? { endDate: end } : { startDate: start }
      });
    } else if (end < start) {
      valid = false;
      push({
        field: stepField(step, 'endDate'),
        code: 'STEP_END_BEFORE_START',
        step,
        message: `${label} ends ${formatDay(end)}, before it starts on ${formatDay(start)}. End ${lowerFirst(label)} on or after ${formatDay(start)}.`,
        dates: { startDate: start, endDate: end, suggested: start }
      });
    }
    if (!valid) continue;
    scheduled[step] = { start, end };

    // Explicit response deadlines let reviewers work on early submissions.
    const parallelResponseWindows = step === 'managerReview' && previous && previous.step === 'selfAssessment'
      && input.responseDeadlines && start >= previous.start;
    if (previous && start < previous.end && !parallelResponseWindows) {
      const previousLabel = STEP_LABELS[previous.step];
      push({
        field: stepField(step, 'startDate'),
        code: 'STEP_OVERLAP',
        step,
        message: `${label} starts ${formatDay(start)}, but ${lowerFirst(previousLabel)} runs until ${formatDay(previous.end)}. Steps cannot overlap. Start ${lowerFirst(label)} on or after ${formatDay(addDays(previous.end, 1))}.`,
        dates: { startDate: start, previousStep: previous.step, previousEnd: previous.end, suggested: addDays(previous.end, 1) }
      });
    }
    previous = { step, start, end };
  }

  const self = scheduled.selfAssessment;
  if (periodValid && self && periodEnd > self.start) {
    push({
      field: stepField('selfAssessment', 'startDate'),
      code: 'SELF_ASSESSMENT_BEFORE_PERIOD_END',
      step: 'selfAssessment',
      message: `Self-assessment starts ${formatDay(self.start)}, but the review period ends ${formatDay(periodEnd)}. Start self-assessment on or after ${formatDay(addDays(periodEnd, 1))}.`,
      dates: { startDate: self.start, periodEnd, suggested: addDays(periodEnd, 1) }
    });
  }

  return errors;
}

/** Today's UTC calendar day. */
function todayDay(now = new Date()) {
  return toDay(now instanceof Date ? now : new Date(now));
}

/**
 * Default review period for a new cycle: the months before today, ending
 * yesterday, so self-assessment can open today without breaking any rule.
 */
function deriveDefaultPeriod(today = todayDay(), cycleType = 'annual') {
  const day = toDay(today) || todayDay();
  const months = PERIOD_MONTHS_BY_CYCLE_TYPE[cycleType] || 12;
  return { periodStart: addMonths(day, -months), periodEnd: addDays(day, -1) };
}

/**
 * Suggested step dates that pass every rule for the given review period:
 * goal setting at the start of the period, then each later step back to back
 * (no shared days), starting the day after the period ends or today, whichever is later.
 */
function suggestStepDates(period = {}, today = todayDay()) {
  const day = toDay(today) || todayDay();
  const periodStart = toDay(period.periodStart);
  const periodEnd = toDay(period.periodEnd);
  const phases = {};

  if (periodStart) {
    let goalEnd = addDays(periodStart, STEP_LENGTH_DAYS.goalSetting - 1);
    if (periodEnd && periodEnd >= periodStart && goalEnd > periodEnd) goalEnd = periodEnd;
    phases.goalSetting = { startDate: periodStart, endDate: goalEnd };
  } else {
    phases.goalSetting = { startDate: '', endDate: '' };
  }

  let cursor = periodEnd && addDays(periodEnd, 1) > day ? addDays(periodEnd, 1) : day;
  if (phases.goalSetting.endDate && cursor <= phases.goalSetting.endDate) cursor = addDays(phases.goalSetting.endDate, 1);
  for (const step of STEP_ORDER.slice(1)) {
    const end = addDays(cursor, STEP_LENGTH_DAYS[step] - 1);
    phases[step] = { startDate: cursor, endDate: end };
    cursor = addDays(end, 1);
  }
  return phases;
}

/** Full default cycle dates (period + every step) derived from today. */
function deriveDefaultCycleDates(today = todayDay(), cycleType = 'annual') {
  const period = deriveDefaultPeriod(today, cycleType);
  return { ...period, phases: suggestStepDates(period, today) };
}

module.exports = {
  STEP_ORDER,
  STEP_LABELS,
  STEP_LENGTH_DAYS,
  toDay,
  addDays,
  addMonths,
  formatDay,
  todayDay,
  validateCycleDates,
  deriveDefaultPeriod,
  suggestStepDates,
  deriveDefaultCycleDates
};
