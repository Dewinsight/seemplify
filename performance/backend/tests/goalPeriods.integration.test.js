const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const GoalPeriod = require('../models/GoalPeriod');
const OKR = require('../models/OKR');
const { Scorecard } = require('../models/Scorecard');
const { addNextYear, changeStartMonth, keepCurrent, planStartMonth } = require('../services/goalPeriodService');

const ORG = 'org-a';
const hr = { userId: 'hr', name: 'Ada' };
const at = text => new Date(`${text}T09:00:00.000Z`);
const day = date => date.toISOString().slice(0, 10);
const list = async (org = ORG, query = {}) => (await GoalPeriod.find({ organizationId: org, status: { $ne: 'archived' }, ...query }).sort({ startDate: 1, type: -1 }).lean());
const years = async org => (await list(org, { type: 'fiscal_year' })).map(row => [row.name, day(row.startDate), day(row.endDate), row.status]);
const useIn = async name => { const row = await GoalPeriod.findOne({ organizationId: ORG, name }); await OKR.collection.insertOne({ organizationId: ORG, periodId: row._id, period: row.name }); return row; };

let mongo, app;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await GoalPeriod.init();
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const permissions = req.get('x-actor') === 'hr' ? ['goal_period:view', 'goal_period:manage', 'scorecard:view:all'] : ['goal_period:view', 'scorecard:view:own'];
    const organization = { id: req.get('x-org') || ORG, name: 'Example', role: req.get('x-actor') === 'hr' ? 'hr_manager' : 'staff', authorization: { permissionsByApp: { 'performance-management': permissions } } };
    req.session = { user: { id: req.get('x-actor'), sub: req.get('x-actor'), name: 'x', currentOrganization: organization, organizations: [organization] } };
    next();
  });
  app.use('/goal-periods', require('../routes/goalPeriods'));
  app.use('/scorecards', require('../routes/scorecards'));
});
beforeEach(() => Promise.all([GoalPeriod, OKR, Scorecard].map(model => model.collection.deleteMany({}))));
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

test('there is always this year and the next, and a new year adds exactly one more', async () => {
  await keepCurrent(ORG, at('2026-12-29'));
  expect(await years()).toEqual([['Fiscal Year 2026', '2026-01-01', '2026-12-31', 'open'], ['Fiscal Year 2027', '2027-01-01', '2027-12-31', 'upcoming']]);
  const before = await list();
  expect(before).toHaveLength(10);

  await keepCurrent(ORG, at('2026-12-30'));
  expect(await list()).toEqual(before);

  await Promise.all([1, 2, 3].map(() => keepCurrent(ORG, at('2027-01-01'))));
  expect((await years()).map(([name, , , status]) => [name, status])).toEqual([['Fiscal Year 2026', 'open'], ['Fiscal Year 2027', 'open'], ['Fiscal Year 2028', 'upcoming']]);
  const after = await list();
  expect(after).toHaveLength(15);
  expect(after.find(row => row.name === 'FY2027 Q1').status).toBe('open');
  expect(after.find(row => row.name === 'FY2027 Q2').status).toBe('upcoming');
  for (const row of before) expect(after.find(item => String(item._id) === String(row._id))).toMatchObject({ name: row.name, startDate: row.startDate, endDate: row.endDate });
});

test('years missed while nobody signed in are filled in, with the same settings', async () => {
  await keepCurrent(ORG, at('2026-05-01'));
  await GoalPeriod.updateMany({ organizationId: ORG, type: 'fiscal_quarter' }, { $set: { checkInCadence: 'weekly', 'settings.requiresManagerApproval': false } });
  await keepCurrent(ORG, at('2029-05-01'));
  expect((await years()).map(([name]) => name)).toEqual(['Fiscal Year 2026', 'Fiscal Year 2027', 'Fiscal Year 2028', 'Fiscal Year 2029', 'Fiscal Year 2030']);
  const quarter = await GoalPeriod.findOne({ organizationId: ORG, code: 'FY2030-Q3' }).lean();
  expect([quarter.checkInCadence, quarter.settings.requiresManagerApproval, day(quarter.planningStartDate), day(quarter.planningEndDate)]).toEqual(['weekly', false, '2030-06-01', '2030-07-08']);
});

test('a closed period stays closed, and custom periods are left alone', async () => {
  await keepCurrent(ORG, at('2026-05-01'));
  await GoalPeriod.updateOne({ organizationId: ORG, code: 'FY2027-Q1' }, { $set: { status: 'closed' } });
  await keepCurrent(ORG, at('2027-02-01'));
  expect((await GoalPeriod.findOne({ code: 'FY2027-Q1' })).status).toBe('closed');

  await GoalPeriod.create({ organizationId: 'org-c', name: 'Season', code: 'SEASON', startDate: '2026-01-01', endDate: '2026-06-30', status: 'open' });
  await keepCurrent('org-c', at('2026-05-01'));
  expect((await list('org-c')).map(row => row.name)).toEqual(['Season']);
});

test('a company that has used nothing yet can move its year straight away', async () => {
  await keepCurrent(ORG, at('2026-12-29'));
  await changeStartMonth(ORG, 4, hr, at('2026-12-29'));
  expect(await years()).toEqual([['Fiscal Year 2026', '2026-04-01', '2027-03-31', 'open'], ['Fiscal Year 2027', '2027-04-01', '2028-03-31', 'upcoming']]);
  expect((await list()).filter(row => row.type === 'fiscal_quarter').map(row => [row.name, day(row.startDate)]).slice(0, 4)).toEqual([['FY2026 Q1', '2026-04-01'], ['FY2026 Q2', '2026-07-01'], ['FY2026 Q3', '2026-10-01'], ['FY2026 Q4', '2027-01-01']]);
  await keepCurrent(ORG, at('2027-04-01'));
  expect((await years()).at(-1).slice(0, 3)).toEqual(['Fiscal Year 2028', '2028-04-01', '2029-03-31']);
});

test('a year in use keeps its dates, and the months in between are covered', async () => {
  await keepCurrent(ORG, at('2026-12-29'));
  const goalPeriod = await useIn('FY2026 Q4');
  const plan = await planStartMonth(ORG, 4, at('2026-12-29'));
  expect(plan.bridge.name).toBe('Jan to Mar 2027');
  expect((await years())[1][1]).toBe('2027-01-01');

  await changeStartMonth(ORG, 4, hr, at('2026-12-29'));
  expect((await years()).map(row => row.slice(0, 3))).toEqual([['Fiscal Year 2026', '2026-01-01', '2026-12-31'], ['Fiscal Year 2027', '2027-04-01', '2028-03-31']]);
  expect(await GoalPeriod.findById(goalPeriod._id).lean()).toMatchObject({ startDate: goalPeriod.startDate, endDate: goalPeriod.endDate });
  expect((await list(ORG, { type: 'custom' })).map(row => [row.name, day(row.startDate), day(row.endDate)])).toEqual([['Jan to Mar 2027', '2027-01-01', '2027-03-31']]);

  // Changing back removes the bridge from the list; nothing overlaps.
  await changeStartMonth(ORG, 1, hr, at('2026-12-29'));
  expect((await years()).map(row => row[1])).toEqual(['2026-01-01', '2027-01-01']);
  expect(await list(ORG, { type: 'custom' })).toEqual([]);
});

test('an unused year that no longer fits is put away, and a scorecard counts as use', async () => {
  await keepCurrent(ORG, at('2026-12-29'));
  await changeStartMonth(ORG, 4, hr, at('2026-12-29'));
  const quarter = await GoalPeriod.findOne({ code: 'FY2026-Q3' });
  await Scorecard.collection.insertOne({ organizationId: ORG, periodId: quarter._id });
  await changeStartMonth(ORG, 1, hr, at('2026-12-29'));
  expect((await years()).map(row => row.slice(0, 2))).toEqual([['Fiscal Year 2026', '2026-04-01'], ['Fiscal Year 2028', '2028-01-01']]);
  expect((await list(ORG, { type: 'custom' })).map(row => row.name)).toEqual(['Apr to Dec 2027']);
  expect((await GoalPeriod.findOne({ code: 'FY2027' })).status).toBe('archived');
});

test('HR can plan further ahead, up to a limit', async () => {
  await keepCurrent(ORG, at('2026-12-29'));
  for (const year of [2028, 2029, 2030, 2031]) expect((await addNextYear(ORG, hr, at('2026-12-29')))[0].name).toBe(`Fiscal Year ${year}`);
  await expect(addNextYear(ORG, hr, at('2026-12-29'))).rejects.toMatchObject({ status: 409 });
});

test('opening goals or scorecards is enough, each company has its own, and only HR can change them', async () => {
  const send = (method, path, actor, body = {}, org = ORG) => request(app)[method](path).set('x-actor', actor).set('x-org', org).send(body);
  const setup = await send('get', '/scorecards/setup', 'staff');
  expect([setup.status, setup.body.data.periods.length]).toEqual([200, 10]);
  expect(setup.body.data.periods[0]).toMatchObject({ type: expect.any(String), fiscalYear: expect.any(Number) });
  expect(await list('org-b')).toEqual([]);
  expect((await send('get', '/goal-periods?includePast=true', 'staff', {}, 'org-b')).body.count).toBe(10);

  for (const [path, body] of [['/goal-periods/next-year', {}], ['/goal-periods/start-month', { startMonth: 4 }], ['/goal-periods/start-month', { startMonth: 4, preview: true }]]) expect((await send('post', path, 'staff', body)).status).toBe(403);
  const untouched = await list();
  const preview = await send('post', '/goal-periods/start-month', 'hr', { startMonth: 7, preview: true });
  expect([preview.status, preview.body.data.years.length > 0]).toEqual([200, true]);
  expect(await list()).toEqual(untouched);
  expect((await send('post', '/goal-periods/start-month', 'hr', { startMonth: 13 })).status).toBe(400);
  expect((await send('post', '/goal-periods/start-month', 'hr', { startMonth: 7 })).status).toBe(200);
  expect((await years())[0][1].slice(5)).toBe('07-01');
  expect((await years('org-b'))[0][1].slice(5)).toBe('01-01');
  expect((await send('post', '/goal-periods/next-year', 'hr')).status).toBe(200);
  expect(await years()).toHaveLength(3);
});

test('list filters are plain values, not database conditions', async () => {
  const count = async query => (await request(app).get(`/goal-periods?includePast=true${query}`).set('x-actor', 'staff')).body.count;
  expect(await count('')).toBe(10);
  expect(await count('&type=fiscal_year')).toBe(2);
  expect(await count('&type=fiscal_year&status=upcoming')).toBe(1);
  expect(await count('&type[$ne]=custom')).not.toBe(10);
  expect(await count('&status[$ne]=closed')).not.toBe(10);
});
