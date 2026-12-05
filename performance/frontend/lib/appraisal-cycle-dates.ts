/**
 * Appraisal cycle date rules (SS-7) — browser mirror.
 *
 * The server (`backend/services/appraisalCycleDateRules.js`) is the authority.
 * This mirror gives instant feedback and computes defaults. The backend test
 * `test/appraisal-cycle-date-rules.test.js` runs both modules against the same
 * cases, so keep them identical. Type annotations only (no enums or other
 * runtime TypeScript) so Node can load this file directly in tests.
 */

export type StepKey = 'goalSetting' | 'selfAssessment' | 'managerReview' | 'calibration' | 'finalReview';
export type StepDates = { startDate: string; endDate: string };
export type CycleDateInput = {
    periodStart?: string | Date | null;
    periodEnd?: string | Date | null;
    phases?: Partial<Record<StepKey, Partial<{ startDate: string | Date | null; endDate: string | Date | null }>>> | null;
    responseDeadlines?: { selfAssessmentDue?: string | Date | null; managerReviewDue?: string | Date | null } | null;
};
export type CycleDateError = {
    field: string;
    code: string;
    message: string;
    step?: StepKey;
    dates: Record<string, string>;
};

export const STEP_ORDER: StepKey[] = ['goalSetting', 'selfAssessment', 'managerReview', 'calibration', 'finalReview'];

export const STEP_LABELS: Record<StepKey, string> = {
    goalSetting: 'Goal setting',
    selfAssessment: 'Self-assessment',
    managerReview: 'Manager review',
    calibration: 'Calibration',
    finalReview: 'Final review'
};

export const STEP_LENGTH_DAYS: Record<StepKey, number> = {
    goalSetting: 14,
    selfAssessment: 14,
    managerReview: 14,
    calibration: 7,
    finalReview: 7
};

const PERIOD_MONTHS_BY_CYCLE_TYPE: Record<string, number> = {
    annual: 12,
    'semi-annual': 6,
    quarterly: 3,
    probation: 3,
    project: 3,
    adhoc: 3
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** '' when no date, null when not a real date, otherwise 'YYYY-MM-DD' (UTC calendar day). */
export function toDay(value: unknown): string | null {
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
        return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? text : null;
    }
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function dayToDate(day: string): Date {
    const match = DAY_PATTERN.exec(day) as RegExpExecArray;
    return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function addDays(day: string, days: number): string {
    const date = dayToDate(day);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

export function addMonths(day: string, months: number): string {
    const date = dayToDate(day);
    const targetMonth = date.getUTCMonth() + months;
    const target = new Date(Date.UTC(date.getUTCFullYear(), targetMonth, 1));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
    return target.toISOString().slice(0, 10);
}

/** '2026-12-15' -> '15 Dec 2026'. Fixed format so server and browser agree. */
export function formatDay(day: string | null | undefined): string {
    const match = DAY_PATTERN.exec(day || '');
    if (!match) return String(day || '');
    return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

function lowerFirst(text: string): string {
    return text.charAt(0).toLowerCase() + text.slice(1);
}

function stepField(step: StepKey, edge: 'startDate' | 'endDate'): string {
    return `phases.${step}.${edge}`;
}

/** Collect every date problem at once. */
export function validateCycleDates(input: CycleDateInput = {}): CycleDateError[] {
    const errors: CycleDateError[] = [];
    const push = (error: Omit<CycleDateError, 'dates'> & { dates?: Record<string, string> }) => errors.push({ ...error, dates: error.dates || {} });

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
    if (periodValid && (periodEnd as string) < (periodStart as string)) {
        periodValid = false;
        push({
            field: 'periodEnd',
            code: 'PERIOD_END_BEFORE_START',
            message: `The review period ends ${formatDay(periodEnd)}, before it starts on ${formatDay(periodStart)}. End the review period on or after ${formatDay(periodStart)}.`,
            dates: { periodStart: periodStart as string, periodEnd: periodEnd as string, suggested: periodStart as string }
        });
    }

    let previous: { step: StepKey; start: string; end: string } | null = null;
    const scheduled: Partial<Record<StepKey, { start: string; end: string }>> = {};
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
        const startDay = start as string;
        const endDay = end as string;
        scheduled[step] = { start: startDay, end: endDay };

        const parallelResponseWindows = step === 'managerReview' && previous !== null && previous.step === 'selfAssessment'
            && !!input.responseDeadlines && startDay >= previous.start;
        if (previous && startDay < previous.end && !parallelResponseWindows) {
            const previousLabel = STEP_LABELS[previous.step];
            push({
                field: stepField(step, 'startDate'),
                code: 'STEP_OVERLAP',
                step,
                message: `${label} starts ${formatDay(startDay)}, but ${lowerFirst(previousLabel)} runs until ${formatDay(previous.end)}. Steps cannot overlap. Start ${lowerFirst(label)} on or after ${formatDay(addDays(previous.end, 1))}.`,
                dates: { startDate: startDay, previousStep: previous.step, previousEnd: previous.end, suggested: addDays(previous.end, 1) }
            });
        }
        previous = { step, start: startDay, end: endDay };
    }

    const self = scheduled.selfAssessment;
    if (periodValid && self && (periodEnd as string) > self.start) {
        push({
            field: stepField('selfAssessment', 'startDate'),
            code: 'SELF_ASSESSMENT_BEFORE_PERIOD_END',
            step: 'selfAssessment',
            message: `Self-assessment starts ${formatDay(self.start)}, but the review period ends ${formatDay(periodEnd)}. Start self-assessment on or after ${formatDay(addDays(periodEnd as string, 1))}.`,
            dates: { startDate: self.start, periodEnd: periodEnd as string, suggested: addDays(periodEnd as string, 1) }
        });
    }

    return errors;
}

/** Today's UTC calendar day. */
export function todayDay(now: Date | string | number = new Date()): string {
    return toDay(now instanceof Date ? now : new Date(now)) as string;
}

/** Default review period: the months before today, ending yesterday, so self-assessment can open today. */
export function deriveDefaultPeriod(today: string = todayDay(), cycleType = 'annual'): { periodStart: string; periodEnd: string } {
    const day = toDay(today) || todayDay();
    const months = PERIOD_MONTHS_BY_CYCLE_TYPE[cycleType] || 12;
    return { periodStart: addMonths(day, -months), periodEnd: addDays(day, -1) };
}

/** Suggested step dates that pass every rule for the given review period. */
export function suggestStepDates(period: { periodStart?: string | null; periodEnd?: string | null } = {}, today: string = todayDay()): Record<StepKey, StepDates> {
    const day = toDay(today) || todayDay();
    const periodStart = toDay(period.periodStart);
    const periodEnd = toDay(period.periodEnd);
    const phases = {} as Record<StepKey, StepDates>;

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
export function deriveDefaultCycleDates(today: string = todayDay(), cycleType = 'annual') {
    const period = deriveDefaultPeriod(today, cycleType);
    return { ...period, phases: suggestStepDates(period, today) };
}
