'use strict';

/**
 * Pay periods and tax years for Pay Templates: one place for the date maths
 * that runs, tax, retraction and reports share.
 *
 * - Monthly pay is named by its calendar month. Weekly and two-weekly pay is
 *   named by its dates; `year` and `month` are then those of the payment date,
 *   so month-by-month reports count it in the month it was paid.
 * - A tax year starts on a month and a day (1 April, 6 April, 1 July). When it
 *   starts on the 1st and pay is monthly, the pay month decides the tax
 *   month. Otherwise the payment date does.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);

const FREQUENCIES = Object.freeze({
  monthly: Object.freeze({ key: 'monthly', periods: 12, days: null }),
  'bi-weekly': Object.freeze({ key: 'bi-weekly', periods: 26, days: 14 }),
  weekly: Object.freeze({ key: 'weekly', periods: 52, days: 7 }),
});
const PAY_FREQUENCIES = Object.freeze(Object.keys(FREQUENCIES));
const WEEK_BASED = Object.freeze(['weekly', 'bi-weekly']);
/** Every month has a 28th, so a tax year never starts on a day that does not exist. */
const MAX_START_DAY = 28;

const frequencyOf = (payPeriod) => (WEEK_BASED.includes(payPeriod?.type) ? payPeriod.type : 'monthly');
const isWeekBased = (payPeriod) => frequencyOf(payPeriod) !== 'monthly';
const periodsPerYear = (frequency) => (FREQUENCIES[frequency] || FREQUENCIES.monthly).periods;

function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "2026-01-09" as a UTC date, or null. Rejects days that do not exist (2026-02-30). */
function parseDay(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? null : date;
}

const dayText = (date) => toDate(date).toISOString().slice(0, 10);
const startDayOf = (taxYear) => Number(taxYear?.startDay) || 1;
const startMonthOf = (taxYear) => Number(taxYear?.startMonth) || 1;

/** The tax year (named by the calendar year it starts in) that holds this date. */
function taxYearOfDate(date, taxYear) {
  const month = date.getUTCMonth() + 1;
  const startMonth = startMonthOf(taxYear);
  const started = month > startMonth || (month === startMonth && date.getUTCDate() >= startDayOf(taxYear));
  return started ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
}

/** { taxYear, index }: index 1 is the first pay period of the tax year. */
function taxPositionOfDate(date, { payFrequency = 'monthly', taxYear } = {}) {
  const year = taxYearOfDate(date, taxYear);
  const days = FREQUENCIES[payFrequency]?.days;
  if (days) {
    const start = Date.UTC(year, startMonthOf(taxYear) - 1, startDayOf(taxYear));
    const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    // A tax year is 52 weeks and a day or two, so a 53rd week (27th fortnight) can happen.
    return { taxYear: year, index: Math.floor((day - start) / (days * DAY_MS)) + 1 };
  }
  const month = date.getUTCMonth() + 1 - (date.getUTCDate() < startDayOf(taxYear) ? 1 : 0);
  return { taxYear: year, index: ((month - startMonthOf(taxYear) + 12) % 12) + 1 };
}

/** The date that decides the tax period: the payment date, else the last day of the period. */
function taxDateOf(period) {
  return toDate(period?.paymentDate) || toDate(period?.endDate)
    || new Date(Date.UTC(Number(period?.year), Number(period?.month), 0));
}

const byCalendarMonth = (frequency, taxYear) => frequency === 'monthly' && startDayOf(taxYear) === 1;

/** Where a pay period falls in the template's tax year. */
function taxPosition(period, { payFrequency = 'monthly', taxYear } = {}) {
  if (!byCalendarMonth(payFrequency, taxYear)) return taxPositionOfDate(taxDateOf(period), { payFrequency, taxYear });
  const year = Number(period.year);
  const month = Number(period.month);
  const startMonth = startMonthOf(taxYear);
  return { taxYear: month >= startMonth ? year : year - 1, index: ((month - startMonth + 12) % 12) + 1 };
}

/** The tax year of a stored pay period, by a template's tax-year start. */
function taxYearOf(payPeriod, taxYear) {
  return taxPosition(payPeriod, { payFrequency: frequencyOf(payPeriod), taxYear }).taxYear;
}

/** The first day of a tax year. */
const taxYearStart = (year, taxYear) => new Date(Date.UTC(year, startMonthOf(taxYear) - 1, startDayOf(taxYear)));

/** When a pay period ends, for ordering periods of any length. */
function endTime(payPeriod) {
  if (isWeekBased(payPeriod)) {
    const end = toDate(payPeriod.endDate);
    if (end) return end.getTime();
  }
  return Date.UTC(Number(payPeriod.year), Number(payPeriod.month), 1) - 1;
}
const comparePeriods = (left, right) => endTime(left) - endTime(right);

/** "2026-01", or "2026-01-09" (the last day) for weekly and two-weekly pay. */
function periodKey(payPeriod) {
  if (isWeekBased(payPeriod)) return dayText(payPeriod.endDate);
  return `${payPeriod.year}-${String(payPeriod.month).padStart(2, '0')}`;
}

const longDay = (value) => { const date = toDate(value); return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`; };

/** "January 2026", "Week ending 9 January 2026" or "Two weeks ending 9 January 2026". */
function periodLabel(payPeriod) {
  const type = frequencyOf(payPeriod);
  if (type === 'weekly') return `Week ending ${longDay(payPeriod.endDate)}`;
  if (type === 'bi-weekly') return `Two weeks ending ${longDay(payPeriod.endDate)}`;
  return `${MONTHS[payPeriod.month - 1]} ${payPeriod.year}`;
}

/**
 * Keys that two runs of one template can never share: the month, or every day
 * of a week-based period. With the unique index on them, overlapping weeks are
 * refused just like the same month twice.
 */
function claimKeys(templateId, payPeriod) {
  if (!isWeekBased(payPeriod)) return [`${templateId}:${periodKey(payPeriod)}`];
  const keys = [];
  for (let time = toDate(payPeriod.startDate).getTime(); time <= toDate(payPeriod.endDate).getTime(); time += DAY_MS) {
    keys.push(`${templateId}:${new Date(time).toISOString().slice(0, 10)}`);
  }
  return keys;
}

/** Mongo conditions ($or) matching any stored pay period that shares a day with this one. */
function overlapConditions(payPeriod) {
  const weekly = (start, end) => ({
    'payPeriod.type': { $in: WEEK_BASED }, 'payPeriod.startDate': { $lte: end }, 'payPeriod.endDate': { $gte: start },
  });
  const wholeMonth = (year, month) => ({ 'payPeriod.type': { $nin: WEEK_BASED }, 'payPeriod.year': year, 'payPeriod.month': month });
  if (!isWeekBased(payPeriod)) {
    const { year, month } = payPeriod;
    return [wholeMonth(year, month), weekly(new Date(Date.UTC(year, month - 1, 1)), new Date(Date.UTC(year, month, 1) - 1))];
  }
  const start = toDate(payPeriod.startDate);
  const end = toDate(payPeriod.endDate);
  const conditions = [weekly(start, end), wholeMonth(start.getUTCFullYear(), start.getUTCMonth() + 1)];
  if (start.getUTCMonth() !== end.getUTCMonth()) conditions.push(wholeMonth(end.getUTCFullYear(), end.getUTCMonth() + 1));
  return conditions;
}

module.exports = {
  DAY_MS, MONTHS, FREQUENCIES, PAY_FREQUENCIES, MAX_START_DAY,
  frequencyOf, isWeekBased, periodsPerYear, parseDay, toDate, dayText,
  taxYearOfDate, taxPositionOfDate, taxPosition, taxYearOf, taxYearStart, startDayOf, startMonthOf,
  endTime, comparePeriods, periodKey, periodLabel, claimKeys, overlapConditions,
};
