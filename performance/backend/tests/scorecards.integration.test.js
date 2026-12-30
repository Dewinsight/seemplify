const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../services/performanceDirectoryService', () => ({ loadPerformanceDirectory: jest.fn() }));
jest.mock('../services/outboxService', () => ({ publishDomainEvent: jest.fn().mockResolvedValue({}) }));
const { loadPerformanceDirectory } = require('../services/performanceDirectoryService');
const { publishDomainEvent } = require('../services/outboxService');
const GoalPeriod = require('../models/GoalPeriod');
const { Scorecard, ScorecardTemplate, ScorecardEvent } = require('../models/Scorecard');
const { buildGoalSnapshots } = require('../services/appraisalGoalSnapshotService');

const ORG = 'org-a';
const OWN = ['scorecard:view:own', 'scorecard:update:own'];
const TEAM = [...OWN, 'scorecard:view:team', 'scorecard:manage:team'];
const ALL = [...TEAM, 'scorecard:view:all', 'scorecard:manage:all'];
const PEOPLE = {
  hr: { permissions: ALL, team: null }, boss: { permissions: TEAM, team: 'sales', leads: true }, staff: { permissions: OWN, team: 'sales' },
  other: { permissions: OWN, team: 'ops' }, opsboss: { permissions: TEAM, team: 'ops', leads: true }, nobody: { permissions: [], team: 'sales' }, foreign: { permissions: ALL, org: 'org-b' }
};
const team = id => ({ id, name: id, departmentId: `${id}-dept`, departmentName: `${id} department`, role: 'member' });
const person = id => ({ userId: id, name: id, email: `${id}@example.test`, teams: PEOPLE[id].team ? [{ ...team(PEOPLE[id].team), role: PEOPLE[id].leads ? 'line_manager' : 'member' }] : [] });

let mongo, app, period;
const call = (method, path, actor, body) => {
  const pending = request(app)[method](`/scorecards${path}`).set('x-actor', actor);
  return body ? pending.send(body) : pending;
};
const ok = async (pending, status = 200) => { const response = await pending; expect([response.status, response.body.error]).toEqual([status, undefined]); return response.body.data; };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Scorecard.init(), ScorecardTemplate.init()]);
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.get('x-actor');
    const organization = { id: PEOPLE[id].org || ORG, name: 'Example', authorization: { permissionsByApp: { 'performance-management': PEOPLE[id].permissions } } };
    req.session = { user: { id, sub: id, name: id, currentOrganization: organization, organizations: [organization] } };
    next();
  });
  app.use('/scorecards', require('../routes/scorecards'));
});
beforeEach(async () => {
  await Promise.all([Scorecard, ScorecardTemplate, ScorecardEvent, GoalPeriod].map(model => model.deleteMany({})));
  period = await GoalPeriod.create({ organizationId: ORG, name: 'FY2026', code: 'FY2026', startDate: '2026-01-01', endDate: '2026-12-31', status: 'open' });
  publishDomainEvent.mockClear();
  // Stands in for Identity: managers get their own team, HR gets everyone.
  loadPerformanceDirectory.mockImplementation(async req => {
    const id = req.session.user.id;
    const mine = Object.keys(PEOPLE).filter(key => !PEOPLE[key].org && (id === 'hr' && req.query.scope !== 'managed' ? true : key === id || (PEOPLE[id].leads && PEOPLE[key].team === PEOPLE[id].team)));
    return { members: mine.map(person), teams: id === 'hr' && req.query.scope !== 'managed' ? ['sales', 'ops'].map(team) : PEOPLE[id].leads ? [team(PEOPLE[id].team)] : [] };
  });
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

const make = (actor, ownerId, extra = {}) => call('post', '', actor, { level: 'individual', ownerId, periodId: period._id, ...extra });
async function ready(actor = 'boss', ownerId = 'staff', extra) {
  const card = await ok(make(actor, ownerId, extra), 201);
  const objectives = card.objectives.map(row => ({ ...row, measures: row.measures.map(item => ({ ...item, target: 100 })) }));
  return ok(call('put', `/${card.id}`, actor, { revision: card.revision, objectives }));
}
const start = async (...args) => { const card = await ready(...args); return ok(call('post', `/${card.id}/start`, args[0] || 'boss', {})); };
const results = (card, values) => ({ updates: card.objectives.flatMap(row => row.measures).map((measure, index) => ({ measureId: measure._id, actual: values[index] })) });

test('a full year: create, start, record, close, read back', async () => {
  let card = await ok(make('boss', 'staff'), 201);
  expect(card.problems.length).toBeGreaterThan(0);
  const early = await call('post', `/${card.id}/start`, 'boss', {});
  expect([early.status, early.body.errors.length > 0]).toEqual([422, true]);
  await Scorecard.deleteMany({});

  card = await start();
  expect(publishDomainEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'scorecard.started', recipients: [expect.objectContaining({ userId: 'staff' })] }));
  await ok(call('post', `/${card.id}/progress`, 'staff', { ...results(card, [100, 80, 60]), note: 'Third quarter' }));
  const tooSoon = await call('post', `/${card.id}/finalise`, 'boss', {});
  expect([tooSoon.status, tooSoon.body.errors]).toEqual([422, ['"Planned training completed" has no result.']]);
  await ok(call('post', `/${card.id}/progress`, 'boss', results(card, [100, 80, 60, 40])));
  const final = await ok(call('post', `/${card.id}/finalise`, 'boss', { comment: 'Good year' }));
  expect(final).toMatchObject({ status: 'finalised', score: 70, coverage: 100, grade: 'Meets expectations', finalised: { comment: 'Good year' } });
  expect((await call('post', `/${card.id}/progress`, 'boss', results(card, [1]))).status).toBe(409);

  const mine = await ok(call('get', '?view=mine', 'staff'));
  expect(mine.map(row => row.score)).toEqual([70]);
  const history = await ok(call('get', `/${card.id}/history`, 'staff'));
  expect(history.map(row => row.type)).toEqual(['finalised', 'progress', 'progress', 'started', 'changed', 'created']);
  expect((await call('post', `/${card.id}/reopen`, 'boss', { reason: 'Mistake' })).status).toBe(403);
  expect((await call('post', `/${card.id}/reopen`, 'hr', {})).status).toBe(422);
  expect((await ok(call('post', `/${card.id}/reopen`, 'hr', { reason: 'Late figures' }))).status).toBe('active');
});

test('people outside the reporting line and other organizations see nothing', async () => {
  const card = await start();
  for (const actor of ['other', 'opsboss', 'nobody', 'foreign']) {
    for (const [method, path, body] of [['get', ''], ['get', '/history'], ['put', '', {}], ['post', '/progress', results(card, [100])], ['post', '/finalise', {}], ['delete', '']]) {
      expect([actor, path, (await call(method, `/${card.id}${path}`, actor, body)).status]).toEqual([actor, path, 404]);
    }
  }
  expect(await ok(call('get', '?view=team', 'opsboss'))).toEqual([]);
  expect(await ok(call('get', '?view=organization', 'opsboss'))).toEqual([]);
  expect(await ok(call('get', '?view=organization', 'foreign'))).toEqual([]);
  expect((await call('get', '?view=team', 'other')).status).toBe(403);
  expect((await call('get', '?view=mine', 'nobody')).status).toBe(403);
  expect((await make('boss', 'other')).status).toBe(403);
  expect((await make('staff', 'other')).status).toBe(403);
  expect((await make('foreign', 'staff')).status).toBe(403);
});

test('someone cannot set, rate or close their own scorecard', async () => {
  expect((await make('boss', 'boss')).status).toBe(403);
  expect((await make('hr', 'hr')).status).toBe(403);
  const draft = await ready('hr', 'boss');
  expect((await call('get', `/${draft.id}`, 'boss')).status).toBe(404);
  const card = await ok(call('post', `/${draft.id}/start`, 'hr', {}));
  expect((await ok(call('get', `/${card.id}`, 'boss'))).can).toMatchObject({ edit: false, finalise: false, rate: false, record: true });
  expect((await call('put', `/${card.id}`, 'boss', { reason: 'x', objectives: [] })).status).toBe(403);
  expect((await call('post', `/${card.id}/finalise`, 'boss', {})).status).toBe(403);
  const measureId = card.objectives[0].measures[0]._id;
  expect((await call('post', `/${card.id}/progress`, 'boss', { updates: [{ measureId, notApplicable: 'Skip it' }] })).status).toBe(403);
  await Scorecard.updateOne({ _id: card.id }, { $set: { 'objectives.0.measures.0.unitType': 'rating' } });
  expect((await call('post', `/${card.id}/progress`, 'boss', { updates: [{ measureId, actual: 5 }] })).status).toBe(403);
  expect((await call('post', `/${card.id}/progress`, 'hr', { updates: [{ measureId, actual: 9 }] })).status).toBe(422);
  await ok(call('post', `/${card.id}/progress`, 'hr', { updates: [{ measureId, actual: 5 }] }));
});

test('someone who leaves the team is out of the manager’s reach at once', async () => {
  const card = await start();
  loadPerformanceDirectory.mockResolvedValue({ members: [person('boss')], teams: [team('sales')] });
  expect((await call('get', `/${card.id}`, 'boss')).status).toBe(404);
});

test('changing a started scorecard needs a reason, keeps results and is written down', async () => {
  let card = await start();
  await ok(call('post', `/${card.id}/progress`, 'staff', results(card, [50])));
  card = await ok(call('get', `/${card.id}`, 'boss'));
  const objectives = structuredClone(card.objectives);
  objectives[0].measures[0].target = 200;
  objectives[0].measures[0].actual = 200;
  expect((await call('put', `/${card.id}`, 'boss', { objectives })).status).toBe(422);
  const saved = await ok(call('put', `/${card.id}`, 'boss', { objectives, reason: 'Budget doubled', revision: card.revision }));
  expect(saved.objectives[0].measures[0]).toMatchObject({ actual: 50, target: 200 });
  expect(saved.score).toBe(25);
  expect((await call('put', `/${card.id}`, 'boss', { objectives, reason: 'Again', revision: card.revision })).status).toBe(409);
  const [latest] = await ok(call('get', `/${card.id}/history`, 'boss'));
  expect(latest).toMatchObject({ note: 'Budget doubled', details: { changes: ['"Revenue against plan": target 100 to 200'] } });
});

test('a changed template leaves existing scorecards alone, and organizations are independent', async () => {
  const card = await ready();
  const [template] = await ok(call('get', '/templates', 'hr'));
  expect((await call('put', `/templates/${template._id}`, 'boss', template)).status).toBe(403);
  expect((await call('put', `/templates/${template._id}`, 'foreign', template)).status).toBe(404);
  const perspectives = [{ key: 'financial', name: 'Money', weight: 100 }];
  const changed = await ok(call('put', `/templates/${template._id}`, 'hr', { ...template, perspectives }));
  expect([changed.version, changed.starters.length]).toEqual([2, 1]);
  expect((await call('put', `/templates/${template._id}`, 'hr', { ...template, perspectives })).status).toBe(409);
  expect((await ok(call('get', `/${card.id}`, 'boss'))).perspectiveSetup).toHaveLength(4);
  await Scorecard.deleteMany({});
  expect((await ok(make('boss', 'staff'), 201)).perspectiveSetup.map(row => row.name)).toEqual(['Money']);
  expect((await ok(call('get', '/templates', 'foreign')))[0].perspectives).toHaveLength(4);
  expect((await ok(call('put', `/templates/${template._id}`, 'hr', { restoreDefault: true }))).perspectives).toHaveLength(4);
  expect((await call('post', '/templates', 'hr', { name: 'Bad', perspectives: [{ name: 'A', weight: 10 }] })).status).toBe(422);
});

test('objectives cascade downwards, linked, without results or hidden numbers', async () => {
  let top = await ok(call('post', '', 'hr', { level: 'organization', ownerId: ORG, periodId: period._id }), 201);
  const objectives = top.objectives.map(row => ({ ...row, measures: row.measures.map(item => ({ ...item, target: 90 })) }));
  await ok(call('put', `/${top.id}`, 'hr', { objectives }));
  top = await ok(call('post', `/${top.id}/start`, 'hr', {}));
  await ok(call('post', `/${top.id}/progress`, 'hr', results(top, [45])));

  expect((await call('get', `/${top.id}`, 'boss')).status).toBe(404);
  const [offered] = await ok(call('get', `/parents?periodId=${period._id}`, 'boss'));
  expect(JSON.stringify(offered)).not.toMatch(/target|actual|score"/);
  expect((await call('get', `/parents?periodId=${period._id}`, 'staff')).status).toBe(403);

  const objectiveIds = [top.objectives[0]._id];
  expect((await call('post', `/${top.id}/cascade`, 'boss', { objectiveIds, targets: [{ level: 'individual', ownerId: 'other' }] })).status).toBe(403);
  const byManager = await ok(call('post', `/${top.id}/cascade`, 'boss', { objectiveIds, targets: [{ level: 'team', ownerId: 'sales' }, { level: 'individual', ownerId: 'staff' }] }), 201);
  expect(byManager.created).toHaveLength(2);
  const child = await ok(call('get', `/${byManager.created[1].id}`, 'boss'));
  expect(child.objectives).toHaveLength(1);
  expect(child.objectives[0]).toMatchObject({ parentObjectiveId: objectiveIds[0], weight: 100 });
  expect(child.objectives[0].measures[0]).toMatchObject({ target: null, actual: null });
  expect(child.parent).toBeNull();

  const again = await ok(call('post', `/${top.id}/cascade`, 'hr', { objectiveIds, targets: [{ level: 'individual', ownerId: 'staff' }, { level: 'team', ownerId: 'ops' }] }), 201);
  expect([again.created.length, again.skipped.map(row => row.name)]).toEqual([1, ['staff']]);
  expect((await ok(call('get', `/${again.created[0].id}`, 'hr'))).objectives[0].measures[0].target).toBe(90);
  expect((await ok(call('get', `/${top.id}`, 'hr'))).children).toHaveLength(3);
  expect((await call('post', `/${top.id}/cascade`, 'hr', { objectiveIds, targets: [{ level: 'organization', ownerId: ORG }] })).status).toBe(422);
});

test('the report adds up, stays inside the viewer’s reach and exports safely', async () => {
  const a = await start();
  await ok(call('post', `/${a.id}/progress`, 'boss', results(a, [100, 100, 100, 100])));
  const b = await start('opsboss', 'other');
  await ok(call('post', `/${b.id}/progress`, 'opsboss', results(b, [50, 50, 50, 50])));
  const all = await ok(call('get', `/report?periodId=${period._id}`, 'hr'));
  expect(all).toMatchObject({ people: 2, scored: 2, average: 75, status: { active: 2, finalised: 0 } });
  expect(all.perspectives.map(row => row.average)).toEqual([75, 75, 75, 75]);
  expect(all.departments.map(row => [row.name, row.average])).toEqual([['ops department', 50], ['sales department', 100]]);
  expect(all.grades).toEqual([{ label: 'Outstanding', count: 1 }, { label: 'Needs improvement', count: 1 }]);
  const mine = await ok(call('get', `/report?periodId=${period._id}`, 'boss'));
  expect([mine.people, mine.average, mine.rows.map(row => row.owner.name)]).toEqual([1, 100, ['staff']]);
  expect((await call('get', `/report?periodId=${period._id}`, 'staff')).status).toBe(403);
  await Scorecard.updateOne({ _id: a.id }, { $set: { 'owner.name': '=HYPERLINK("x")' } });
  const csv = await call('get', `/report?periodId=${period._id}&format=csv`, 'hr');
  expect(csv.headers['content-type']).toMatch(/text\/csv/);
  expect(csv.text).toContain('"\'=HYPERLINK(""x"")"');
});

test('one scorecard for each person and period, and only drafts can be deleted', async () => {
  const card = await start();
  expect((await make('hr', 'staff')).status).toBe(409);
  expect((await call('delete', `/${card.id}`, 'boss')).status).toBe(409);
  await period.updateOne({ status: 'closed' });
  expect((await make('opsboss', 'other')).status).toBe(422);
});

test('an appraisal uses the scorecard only when the organization chose it', async () => {
  const cycle = { periodStart: new Date('2026-01-01'), periodEnd: new Date('2026-12-31'), okrWeight: 50 };
  const evidence = async employeeId => (await buildGoalSnapshots({ organizationId: ORG, employeeId, cycle })).evidenceSummary;
  const plainCard = await start();
  await ok(call('post', `/${plainCard.id}/progress`, 'boss', results(plainCard, [80, 80, 80, 80])));
  expect(await evidence('staff')).toMatchObject({ rated: false, score: null });

  const [template] = await ok(call('get', '/templates', 'hr'));
  await ok(call('put', `/templates/${template._id}`, 'hr', { ...template, feedsAppraisal: true }));
  const card = await start('opsboss', 'other');
  expect(await evidence('other')).toMatchObject({ rated: false });
  await ok(call('post', `/${card.id}/progress`, 'opsboss', results(card, [100])));
  // One of four parts at full marks: a full score so far, but not a result yet.
  expect(await ok(call('get', `/${card.id}`, 'opsboss'))).toMatchObject({ score: 100, coverage: 25 });
  expect(await evidence('other')).toMatchObject({ rated: false, score: null });
  const complete = await ok(call('post', `/${card.id}/progress`, 'opsboss', results(card, [80, 80, 80, 80])));
  expect(await evidence('other')).toMatchObject({ rated: false });
  await ok(call('post', `/${card.id}/finalise`, 'opsboss', { revision: complete.revision }));
  expect(await evidence('other')).toMatchObject({ rated: true, score: 80, okrWeight: 50, unavailableReason: null, scorecard: { id: card.id, score: 80, coverage: 100 } });
  expect(await evidence('staff')).toMatchObject({ rated: false });
});

test('saving without the objectives list keeps the objectives', async () => {
  const card = await ready();
  const kept = await ok(call('put', `/${card.id}`, 'boss', { revision: card.revision }));
  expect(kept.objectives.map(row => [row._id, row.measures.length])).toEqual(card.objectives.map(row => [row._id, row.measures.length]));
  const cleared = await ok(call('put', `/${card.id}`, 'boss', { revision: kept.revision, objectives: [] }));
  expect(cleared.objectives).toEqual([]);
});
