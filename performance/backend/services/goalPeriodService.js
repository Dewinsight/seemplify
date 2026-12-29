'use strict';
// How performance years are built and kept going. Goals and scorecards share them.
const GoalPeriod = require('../models/GoalPeriod');
const OKR = require('../models/OKR');
const { Scorecard } = require('../models/Scorecard');

const DAY = 24 * 60 * 60 * 1000;
const SYSTEM = Object.freeze({ userId: 'system', name: 'Seemplify', role: 'system' });
const FISCAL = ['fiscal_year', 'fiscal_quarter'];
const BRIDGE = 'BRIDGE-';
const MAX_YEARS_AHEAD = 5;
const monthStart = (year, month) => new Date(Date.UTC(year, month - 1, 1));
const addMonths = (date, months) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
const statusAt = (start, end, now) => (end < now ? 'closed' : start <= now ? 'open' : 'upcoming');
const problem = (status, message) => Object.assign(new Error(message), { status });
const monthName = date => new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' }).format(date);

/** The first day of the year that contains `now`, for a year starting in `month`. */
function currentYearStart(month, now) {
  const start = monthStart(now.getUTCFullYear(), month);
  return start <= now ? start : monthStart(now.getUTCFullYear() - 1, month);
}

/** One performance year and its quarters, ready to save. The year is named after the calendar year it starts in. */
function yearDefinitions({ organizationId, start, now = new Date(), actor = SYSTEM, quarters = true, leadDays = 30, graceDays = 7, shared = {}, quarterShared = {} }) {
  const fiscalYear = start.getUTCFullYear();
  const fiscalYearStartMonth = start.getUTCMonth() + 1;
  const end = new Date(addMonths(start, 12).getTime() - 1);
  const common = { organizationId, fiscalYear, fiscalYearStartMonth, checkInCadence: 'monthly', timezone: 'UTC', ...shared, createdBy: actor, updatedBy: actor };
  const rows = [{ ...common, name: `Fiscal Year ${fiscalYear}`, code: `FY${fiscalYear}`, type: 'fiscal_year', startDate: start, endDate: end, planningStartDate: null, planningEndDate: null, status: statusAt(start, end, now) }];
  for (let quarter = 1; quarters && quarter <= 4; quarter += 1) {
    const from = addMonths(start, (quarter - 1) * 3);
    const to = new Date(addMonths(from, 3).getTime() - 1);
    rows.push({
      ...common, ...quarterShared, name: `FY${fiscalYear} Q${quarter}`, code: `FY${fiscalYear}-Q${quarter}`, type: 'fiscal_quarter', fiscalQuarter: quarter, startDate: from, endDate: to,
      planningStartDate: new Date(from.getTime() - leadDays * DAY), planningEndDate: new Date(from.getTime() + graceDays * DAY), status: statusAt(from, to, now)
    });
  }
  return rows;
}

/** Saves only the periods whose code is not taken, and copes with two people arriving at once. */
async function addMissing(organizationId, definitions) {
  const taken = new Set((await GoalPeriod.find({ organizationId, code: { $in: definitions.map(row => row.code) } }).select('code').lean()).map(row => row.code));
  const missing = definitions.filter(row => !taken.has(row.code));
  if (!missing.length) return [];
  try {
    return await GoalPeriod.insertMany(missing, { ordered: false });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return error.insertedDocs || [];
  }
}

const latestYear = organizationId => GoalPeriod.findOne({ organizationId, type: 'fiscal_year', status: { $ne: 'archived' } }).sort({ startDate: -1 }).lean();

/** The year after `latest`, with the same start month, quarters and settings. */
async function followingYear(latest, now, actor) {
  const { organizationId } = latest;
  const sample = await GoalPeriod.findOne({ organizationId, type: 'fiscal_quarter', fiscalYear: latest.fiscalYear }).lean();
  const carried = ({ checkInCadence, checkInIntervalDays, timezone, settings }) => ({ checkInCadence, ...(checkInIntervalDays ? { checkInIntervalDays } : {}), timezone, settings });
  return yearDefinitions({
    organizationId, now, actor, start: addMonths(latest.startDate, 12), quarters: Boolean(sample), shared: carried(latest), quarterShared: sample ? carried(sample) : {},
    ...(sample?.planningStartDate ? { leadDays: Math.round((sample.startDate - sample.planningStartDate) / DAY) } : {}),
    ...(sample?.planningEndDate ? { graceDays: Math.round((sample.planningEndDate - sample.startDate) / DAY) } : {})
  });
}

/**
 * Keeps this year and the next one in place, and opens periods whose first day
 * has come. Never edits dates, reopens a closed period or removes one. An
 * organization that made only its own custom periods is left with those.
 */
async function keepCurrent(organizationId, now = new Date()) {
  if (!organizationId) return;
  try {
    await GoalPeriod.updateMany({ organizationId, status: 'upcoming', startDate: { $lte: now } }, { $set: { status: 'open' } });
    let latest = await latestYear(organizationId);
    if (!latest) {
      const known = await GoalPeriod.find({ organizationId }).select('type').lean();
      // A year someone archived on purpose is not brought back.
      if (known.length && (known.some(row => row.type === 'fiscal_year') || !known.some(row => row.type === 'fiscal_quarter'))) return;
      await addMissing(organizationId, yearDefinitions({ organizationId, start: currentYearStart(1, now), now }));
      latest = await latestYear(organizationId);
    }
    for (let guard = 0; latest && latest.startDate <= now && guard < 20; guard += 1) {
      const rows = await followingYear(latest, now, SYSTEM);
      await addMissing(organizationId, rows);
      latest = rows[0];
    }
  } catch (error) {
    // Reading goals and scorecards must still work if this cannot run.
    console.error('Could not bring performance periods up to date:', error.message);
  }
}

async function addNextYear(organizationId, actor, now = new Date()) {
  await keepCurrent(organizationId, now);
  const latest = await latestYear(organizationId);
  if (!latest) return addMissing(organizationId, yearDefinitions({ organizationId, start: currentYearStart(1, now), now, actor }));
  if (latest.startDate.getUTCFullYear() - now.getUTCFullYear() >= MAX_YEARS_AHEAD) throw problem(409, `You can plan up to ${MAX_YEARS_AHEAD} years ahead.`);
  const created = await addMissing(organizationId, await followingYear(latest, now, actor));
  if (!created.length) throw problem(409, 'That year already exists.');
  return created;
}

async function usedIds(organizationId, periods) {
  const [goals, labels, cards] = await Promise.all([
    OKR.distinct('periodId', { organizationId }), OKR.distinct('period', { organizationId }), Scorecard.distinct('periodId', { organizationId })
  ]);
  const ids = new Set([...goals, ...cards].filter(Boolean).map(String));
  const names = new Set(labels);
  return new Set(periods.filter(row => ids.has(String(row._id)) || names.has(row.name) || names.has(row.code)).map(row => String(row._id)));
}

/**
 * Works out a new start month without saving. Years that have ended or hold
 * goals or scorecards keep their dates. Unused years after them move. Months
 * left between the two become one bridging period.
 */
async function planStartMonth(organizationId, month, now = new Date()) {
  if (!Number.isInteger(month) || month < 1 || month > 12) throw problem(400, 'Choose a month.');
  const all = await GoalPeriod.find({ organizationId, $or: [{ type: { $in: FISCAL } }, { code: new RegExp(`^${BRIDGE}`) }] }).lean();
  const live = all.filter(row => row.status !== 'archived');
  const used = await usedIds(organizationId, all);
  const groups = [...live.reduce((map, row) => {
    const key = row.type === 'custom' ? row.code : `FY${row.fiscalYear}`;
    return map.set(key, [...(map.get(key) || []), row]);
  }, new Map()).values()].map(rows => ({
    rows, name: (rows.find(row => row.type !== 'fiscal_quarter') || rows[0]).name, start: new Date(Math.min(...rows.map(row => row.startDate))), end: new Date(Math.max(...rows.map(row => row.endDate))),
    fixed: rows.some(row => used.has(String(row._id)))
  })).sort((a, b) => a.start - b.start);
  const ends = groups.filter(group => group.fixed || group.end < now).map(group => group.end.getTime());
  const covered = ends.length ? new Date(Math.max(...ends)) : null;
  const movable = covered ? groups.filter(group => group.start > covered) : groups;

  let start = currentYearStart(month, now);
  let bridge = null;
  if (covered) {
    let from = new Date(covered.getTime() + 1);
    // Some end dates were saved at midnight or mid-month; begin on a clean month.
    if (from.getUTCDate() > 1) from = addMonths(from, 1);
    start = monthStart(from.getUTCFullYear(), month);
    if (start < from) start = monthStart(from.getUTCFullYear() + 1, month);
    const to = new Date(start.getTime() - 1);
    if (start > from && to >= now) {
      const [first, last] = [monthName(from), monthName(to)];
      bridge = {
        organizationId, name: `${first === last ? first : `${first} to ${last}`} ${to.getUTCFullYear()}`, code: `${BRIDGE}${from.toISOString().slice(0, 7)}`, type: 'custom',
        startDate: from, endDate: to, planningStartDate: null, planningEndDate: null, status: statusAt(from, to, now), checkInCadence: 'monthly', timezone: 'UTC'
      };
    }
  }
  const sample = live.filter(row => row.type === 'fiscal_quarter').sort((a, b) => b.startDate - a.startDate)[0];
  const shared = sample ? { settings: sample.settings, checkInCadence: sample.checkInCadence, timezone: sample.timezone } : {};
  const years = [];
  do {
    years.push(yearDefinitions({ organizationId, start, now, shared, quarters: Boolean(sample) || !live.length }));
    start = addMonths(start, 12);
  } while (years.at(-1)[0].startDate <= now);
  return { all, movable, bridge, years, kept: groups.filter(group => !movable.includes(group)), definitions: [...(bridge ? [bridge] : []), ...years.flat()] };
}

const brief = ({ name, startDate, endDate }) => ({ name, startDate, endDate });
const describePlan = plan => ({
  kept: plan.kept.filter(group => group.end >= new Date()).map(group => brief({ name: group.name, startDate: group.start, endDate: group.end })),
  bridge: plan.bridge ? brief(plan.bridge) : null, years: plan.years.map(([year]) => brief(year))
});

async function changeStartMonth(organizationId, month, actor, now = new Date()) {
  const plan = await planStartMonth(organizationId, month, now);
  const byCode = new Map(plan.all.map(row => [row.code, row]));
  const codes = new Set(plan.definitions.map(row => row.code));
  const leftover = plan.movable.flatMap(group => group.rows).filter(row => !codes.has(row.code));
  if (leftover.length) await GoalPeriod.updateMany({ organizationId, _id: { $in: leftover.map(row => row._id) } }, { $set: { status: 'archived', updatedBy: actor } });
  for (const row of plan.definitions.filter(item => byCode.has(item.code))) {
    await GoalPeriod.updateOne({ organizationId, _id: byCode.get(row.code)._id }, { $set: { ...row, createdBy: byCode.get(row.code).createdBy || actor, updatedBy: actor } });
  }
  await addMissing(organizationId, plan.definitions.map(row => ({ ...row, createdBy: actor, updatedBy: actor })));
  return describePlan(plan);
}

module.exports = { addMissing, addNextYear, changeStartMonth, currentYearStart, describePlan, keepCurrent, planStartMonth, problem, yearDefinitions };
