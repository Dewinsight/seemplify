/**
 * Pay Templates API against a real single-node replica set
 * (mongodb-memory-server), so the 409 mapping and the transactional hard
 * delete are proven end to end: HTTP -> router -> service -> model -> MongoDB.
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const Payslip = require('../../models/Payslip');
const PayrollEmployerEntity = require('../../models/PayrollEmployerEntity');
const router = require('../../routes/payTemplates');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const payTemplateService = require('../PayTemplateService');

jest.setTimeout(180000);

const ORG = 'org-rs-synthetic';
const USER = { id: 'hr-rs-1', sub: 'hr-rs-1', name: 'HR RS', currentOrganization: { id: ORG, role: 'hr_manager' } };

let replSet;
let server;
let baseUrl;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    // failCommand fail points (the frozen-database tests) need test commands.
    instanceOpts: [{ args: ['--setParameter', 'enableTestCommands=1'] }],
  });
  await mongoose.connect(replSet.getUri('payroll_paytemplate_route_rs_test'));
  await PayTemplate.init();
  await PayTemplateVersion.init();

  const app = express();
  app.use(express.json());
  app.use('/api/payroll/pay-templates', payTemplateWriteDeadline); // as in server.js
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(USER)) }; next(); });
  app.use('/api/payroll/pay-templates', router);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll/pay-templates`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

afterEach(() => jest.restoreAllMocks());

async function call(method, route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function createFromStarter() {
  const response = await call('POST', '/', { starter: 'ng-standard' });
  expect(response.status).toBe(201);
  return response.body.template;
}

const versionsOf = (id) => PayTemplateVersion.find({ templateId: id }).sort({ version: 1 }).lean();

describe('Pay Templates API on a replica set: conflicts', () => {
  test('a stale expectedVersion is a 409 and writes nothing', async () => {
    const template = await createFromStarter();
    expect((await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'First edit' })).status).toBe(200);
    const stale = await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Old tab' });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', currentVersion: 2 });
    expect((await versionsOf(template.id)).map((version) => version.version)).toEqual([1, 2]);
  });

  test('a save the model refuses mid-transaction (interleaved editors) is a 409, with no orphaned snapshot', async () => {
    const template = await createFromStarter();
    // Hold editor A inside its transaction, right before it writes its
    // snapshot, until editor B has saved and committed.
    const originalCreate = PayTemplateVersion.create.bind(PayTemplateVersion);
    let releaseA;
    const gate = new Promise((resolve) => { releaseA = resolve; });
    let reachedGate;
    const aAtGate = new Promise((resolve) => { reachedGate = resolve; });
    let calls = 0;
    jest.spyOn(PayTemplateVersion, 'create').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 1) { reachedGate(); await gate; }
      return originalCreate(...args);
    });

    const editA = call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Editor A' });
    await aAtGate;
    const editB = await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Editor B' });
    releaseA();
    const resultA = await editA;

    expect(editB.status).toBe(200);
    expect(editB.body.template.version).toBe(2);
    expect(resultA.status).toBe(409);
    expect(resultA.body).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', currentVersion: 2 });

    const stored = await PayTemplate.findById(template.id).lean();
    const versions = await versionsOf(template.id);
    expect(stored.name).toBe('Editor B');
    expect(versions.map((version) => version.version)).toEqual([1, 2]);
    expect(versions[1].contentHash).toBe(stored.contentHash);
  });

  test('concurrent PUTs with the same expectedVersion: exactly one wins', async () => {
    const template = await createFromStarter();
    const results = await Promise.all(['A', 'B', 'C'].map((who) => call('PUT', `/${template.id}`, { expectedVersion: 1, name: `Editor ${who}` })));
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual([200, 409, 409]);
    // QA r1 #3: the losers also say which version to reload to.
    for (const loser of results.filter((result) => result.status === 409)) {
      expect(loser.body).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', currentVersion: 2 });
    }
    const stored = await PayTemplate.findById(template.id).lean();
    const versions = await versionsOf(template.id);
    expect(versions).toHaveLength(2);
    expect(versions[1].contentHash).toBe(stored.contentHash);
  });
});

describe('Pay Templates API on a replica set: delete rules', () => {
  test('never used: template and all versions are hard-deleted together', async () => {
    const template = await createFromStarter();
    await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Second version' });
    expect(await versionsOf(template.id)).toHaveLength(2);

    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body.action).toBe('deleted');
    expect(await PayTemplate.findById(template.id).lean()).toBeNull();
    expect(await versionsOf(template.id)).toHaveLength(0);
    expect((await call('DELETE', `/${template.id}`)).status).toBe(404);
  });

  test('the hard delete is one transaction: a failed version purge rolls the template delete back', async () => {
    const template = await createFromStarter();
    jest.spyOn(PayTemplateVersion, 'purgeForHardDeletedTemplate').mockRejectedValueOnce(new Error('simulated purge failure'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(500);
    expect(await PayTemplate.findById(template.id).lean()).not.toBeNull();
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('used by a locked payslip: archived, versions kept', async () => {
    const template = await createFromStarter();
    // Synthetic phase 4 payslip, written raw because phase 4 adds templateRef.
    await Payslip.collection.insertOne({
      organizationId: ORG, payslipNumber: 'SYN-PAID-1', status: 'paid', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
    });
    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body.action).toBe('archived');
    const stored = await PayTemplate.findById(template.id).lean();
    expect(stored.status).toBe('archived');
    expect(stored.version).toBe(1);
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('a draft payslip does not count as locked', async () => {
    const template = await createFromStarter();
    await Payslip.collection.insertOne({
      organizationId: ORG, payslipNumber: 'SYN-DRAFT-1', status: 'draft', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
    });
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('deleted');
  });

  test('blocked with 409 and the count while employees are assigned (phase 3 field simulated)', async () => {
    const template = await createFromStarter();
    const realPath = PayrollProfile.schema.path.bind(PayrollProfile.schema);
    jest.spyOn(PayrollProfile.schema, 'path').mockImplementation((name, ...rest) => (
      name === payTemplateService.ASSIGNMENT_PATH && rest.length === 0 ? { path: name } : realPath(name, ...rest)
    ));
    await PayrollProfile.collection.insertMany([1, 2].map((n) => ({
      organizationId: ORG, userId: `synthetic-employee-${n}`, payTemplate: { templateId: new mongoose.Types.ObjectId(template.id) },
    })));
    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_ASSIGNED', assignedCount: 2 });
    expect(await PayTemplate.findById(template.id).lean()).not.toBeNull();
    expect((await call('GET', '/')).body.templates.find((item) => item.id === template.id).employeesAssigned).toBe(2);
  });

  test('version history cannot be purged while its template exists', async () => {
    const template = await createFromStarter();
    await expect(PayTemplateVersion.purgeForHardDeletedTemplate({ organizationId: ORG, templateId: template.id }))
      .rejects.toThrow(/only be purged after its template is hard-deleted/);
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('the write guard holds on a live connection, and save() still works', async () => {
    const template = await createFromStarter();
    expect(() => PayTemplate.updateOne({ _id: template.id }, { $set: { name: 'bypass' } })).toThrow(/blocked/);
    expect(() => PayTemplate.findOneAndUpdate({ _id: template.id }, { $set: { name: 'bypass' } })).toThrow(/blocked/);
    const doc = await PayTemplate.findById(template.id);
    doc.name = 'Through save';
    await doc.save();
    const stored = await PayTemplate.findById(template.id).lean();
    expect(stored).toMatchObject({ name: 'Through save', version: 2 });
    expect(await versionsOf(template.id)).toHaveLength(2);
  });
});

// QA r3 #2: a server that stops answering while the driver still reports
// "connected" (docker pause). failCommand with blockConnection holds one
// command on the server for blockTimeMS, like a frozen process would.
describe('Pay Templates API on a replica set: a database that stops answering', () => {
  const LIMIT_MS = 1500;
  const BLOCK_MS = 4000;
  let previousBufferTimeout;

  const freeze = (command) => mongoose.connection.db.admin().command({
    configureFailPoint: 'failCommand',
    mode: { times: 1 },
    data: { failCommands: [command], blockConnection: true, blockTimeMS: BLOCK_MS },
  });
  const thaw = () => mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
  const settle = () => new Promise((resolve) => { setTimeout(resolve, BLOCK_MS + 1500); });
  const timed = async (work) => {
    const started = Date.now();
    const result = await work();
    return { ...result, elapsed: Date.now() - started };
  };

  beforeEach(() => {
    previousBufferTimeout = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', LIMIT_MS);
  });
  afterEach(async () => {
    mongoose.set('bufferTimeoutMS', previousBufferTimeout);
    await thaw();
  });

  test('frozen mid-save: 503 within the limit, and nothing is committed when the server comes back', async () => {
    const template = await createFromStarter();
    await freeze('insert'); // the version snapshot, inside the save's transaction
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Frozen edit' }));
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE' });
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);

    await settle(); // the held insert runs now; the save must abort, not commit
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ name: template.name, version: 1 });
    expect((await versionsOf(template.id)).map((version) => version.version)).toEqual([1]);
    // And the template still saves normally afterwards.
    expect((await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'After thaw' })).status).toBe(200);
  });

  test('frozen before the request (the load hangs): 503 within the limit, nothing stored', async () => {
    const template = await createFromStarter();
    await freeze('find');
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Frozen load' }));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await settle();
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ version: 1 });
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('frozen after the commit was sent: 503 in time, and it says the outcome is unconfirmed', async () => {
    const template = await createFromStarter();
    await freeze('commitTransaction');
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Commit in flight' }));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/could not confirm|Reload/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await settle();
    // The commit had already reached the server, so it may land: HR is told to reload, not that it failed.
    const stored = await PayTemplate.findById(template.id).lean();
    expect((await versionsOf(template.id)).map((version) => version.version)).toEqual(stored.version === 2 ? [1, 2] : [1]);
  });

  test('frozen mid hard delete: 503 within the limit, and the template and its versions are kept', async () => {
    const template = await createFromStarter();
    await freeze('delete');
    const response = await timed(() => call('DELETE', `/${template.id}`));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was deleted/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await settle();
    expect(await PayTemplate.findById(template.id).lean()).not.toBeNull();
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  // Code review B1: a status-only save (the archive) runs in our own
  // transaction under the deadline, so a freeze after it is sent cannot
  // archive the template once the 503 has said nothing was deleted.
  test('frozen mid-archive: 503 "nothing was deleted" within the limit, and the template stays active after unpause', async () => {
    const template = await createFromStarter();
    await Payslip.collection.insertOne({
      organizationId: ORG, payslipNumber: 'SYN-PAID-FREEZE', status: 'paid', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
    });
    await freeze('update'); // the archive's template update
    const response = await timed(() => call('DELETE', `/${template.id}`));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was deleted/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await settle(); // the held update runs now; its transaction must abort, not commit
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ status: 'active', version: 1 });
    // A delete afterwards archives normally.
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('archived');
  });

  // Code review S1: the assignment count is read before the write, so a stall
  // there says "not saved" truthfully and nothing is written.
  test('the assignment count stalls on the way to a save: 503 "not saved", and nothing is stored', async () => {
    const template = await createFromStarter();
    const realPath = PayrollProfile.schema.path.bind(PayrollProfile.schema);
    jest.spyOn(PayrollProfile.schema, 'path').mockImplementation((name, ...rest) => (
      name === payTemplateService.ASSIGNMENT_PATH && rest.length === 0 ? { path: name } : realPath(name, ...rest)
    ));
    await freeze('aggregate');
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Count stalls' }));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await settle();
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ name: template.name, version: 1 });
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  // Review N1: libuv can run the deadline timer a few ms before Date.now()
  // reaches the deadline. Hold the clock 1 ms short of the next request's
  // deadline, so only the timer can say the time is up: the write held by
  // the freeze must still abort, never commit after the 503.
  // The Date.now() clamp is process-wide (driver, Express, Jest) until
  // restoreClock(), so never assert elapsed time in these tests: with the
  // clock held it would pass trivially.
  const realNow = Date.now.bind(Date);
  let restoreClock = () => {};
  const clockStopsJustShortOfNextDeadline = () => {
    let ceiling = null;
    const create = PayTemplate.createWriteDeadline;
    const createSpy = jest.spyOn(PayTemplate, 'createWriteDeadline').mockImplementationOnce((...args) => {
      const deadline = create(...args);
      ceiling = deadline.at - 1;
      return deadline;
    });
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => (ceiling === null ? realNow() : Math.min(realNow(), ceiling)));
    restoreClock = () => { nowSpy.mockRestore(); createSpy.mockRestore(); restoreClock = () => {}; };
    return { deadline: () => createSpy.mock.results[0]?.value, clockAtCeiling: () => ceiling !== null && Date.now() === ceiling };
  };
  afterEach(() => restoreClock());

  test('N1: the timer fires while the clock is still short of the deadline, mid-save: "not saved", and nothing commits', async () => {
    const template = await createFromStarter();
    const clock = clockStopsJustShortOfNextDeadline();
    await freeze('insert'); // the version snapshot, inside the save's transaction
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Timer before clock' }));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    // The race really happened: the clock never reached the deadline, only the timer said so.
    expect(clock.clockAtCeiling()).toBe(true);
    expect(clock.deadline().timedOut).toBe(true);
    expect(clock.deadline().expired()).toBe(true);

    await settle(); // the held insert runs now, with the clock still short: the commit step must abort
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ name: template.name, version: 1 });
    expect((await versionsOf(template.id)).map((version) => version.version)).toEqual([1]);
    restoreClock();
    expect((await call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'After thaw' })).status).toBe(200);
  });

  test('N1: the same race mid-archive: "nothing was deleted", and the template stays active', async () => {
    const template = await createFromStarter();
    await Payslip.collection.insertOne({
      organizationId: ORG, payslipNumber: 'SYN-PAID-N1', status: 'paid', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
    });
    const clock = clockStopsJustShortOfNextDeadline();
    await freeze('update'); // the archive's template update
    const response = await timed(() => call('DELETE', `/${template.id}`));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was deleted/);
    expect(clock.clockAtCeiling()).toBe(true);
    expect(clock.deadline().timedOut).toBe(true);

    await settle();
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ status: 'active', version: 1 });
    restoreClock();
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('archived');
  });

  test('N1: the same race mid hard delete: "nothing was deleted", and the template and its versions are kept', async () => {
    const template = await createFromStarter();
    const clock = clockStopsJustShortOfNextDeadline();
    await freeze('delete');
    const response = await timed(() => call('DELETE', `/${template.id}`));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was deleted/);
    expect(clock.clockAtCeiling()).toBe(true);
    expect(clock.deadline().timedOut).toBe(true);

    await settle();
    expect(await PayTemplate.findById(template.id).lean()).not.toBeNull();
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('N1: with the commit already sent, the same race says the outcome could not be confirmed', async () => {
    const template = await createFromStarter();
    const clock = clockStopsJustShortOfNextDeadline();
    await freeze('commitTransaction');
    const response = await timed(() => call('PUT', `/${template.id}`, { expectedVersion: 1, name: 'Commit in flight N1' }));
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/could not confirm/);
    expect(response.body.error).not.toMatch(/not saved/);
    expect(clock.clockAtCeiling()).toBe(true);
    expect(clock.deadline().phase).toBe('committing');
    await settle();
    restoreClock();
    // The commit had really gone out (and the clamp did not stop it): "could
    // not confirm" was the honest answer, and the change landed.
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ name: 'Commit in flight N1', version: 2 });
    expect((await versionsOf(template.id)).map((version) => version.version)).toEqual([1, 2]);
  });
});

describe('Pay Templates on a replica set: deadline edges (code review B1, S1)', () => {
  test('a status-only save whose deadline already passed writes nothing', async () => {
    const created = await createFromStarter();
    const doc = await PayTemplate.findById(created.id);
    doc.status = 'archived';
    const expired = PayTemplate.createWriteDeadline(PayTemplate.db, 0);
    await expect(doc.saveWithin(expired)).rejects.toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', outcome: 'not_saved' });
    // Through save() too (a deadline set on the document by saveWithin's caller).
    doc.$locals.payTemplateDeadline = PayTemplate.createWriteDeadline(PayTemplate.db, 0);
    await expect(doc.save()).rejects.toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE' });
    delete doc.$locals.payTemplateDeadline;
    expect(await PayTemplate.findById(created.id).lean()).toMatchObject({ status: 'active', version: 1 });
  });

  test('a status-only save runs in its own transaction and makes no new version', async () => {
    const created = await createFromStarter();
    const doc = await PayTemplate.findById(created.id);
    doc.status = 'archived';
    const deadline = PayTemplate.createWriteDeadline(PayTemplate.db, 5000);
    await doc.saveWithin(deadline);
    expect(deadline.phase).toBe('done');
    expect(await PayTemplate.findById(created.id).lean()).toMatchObject({ status: 'archived', version: 1 });
    expect(await versionsOf(created.id)).toHaveLength(1);
  });

  test('a timeout after the commit never says "not saved"', () => {
    const deadline = PayTemplate.createWriteDeadline(PayTemplate.db, 0);
    deadline.phase = 'done';
    expect(deadline.timeoutError()).toMatchObject({ outcome: 'unknown' });
    expect(payTemplateService.unavailableError(deadline.timeoutError()).message).toMatch(/could not confirm/);
  });
});

describe('Pay Templates API on a replica set: employer, delete re-check, cross-org, versions', () => {
  const OTHER_ORG = 'org-rs-other-synthetic';
  const entity = (organizationId, code) => PayrollEmployerEntity.collection.insertOne({
    organizationId, code, legalName: `Synthetic ${code} Ltd`, countryCode: 'NG', jurisdictionCode: 'NG', defaultCurrency: 'NGN', status: 'active',
  }).then((result) => String(result.insertedId));

  // Code review S2.
  test('employerEntityId must be a legal employer of the same organisation', async () => {
    const template = await createFromStarter();
    const foreign = await entity(OTHER_ORG, 'FOREIGN1');
    const rejected = await call('PUT', `/${template.id}`, { expectedVersion: 1, employerEntityId: foreign });
    expect(rejected.status).toBe(400);
    expect(rejected.body.fieldErrors).toEqual([expect.objectContaining({ field: 'employerEntityId' })]);
    expect((await call('PUT', `/${template.id}`, { expectedVersion: 1, employerEntityId: 'not-an-id' })).status).toBe(400);
    expect((await call('POST', '/', { starter: 'ng-standard', employerEntityId: foreign })).status).toBe(400);
    expect(await versionsOf(template.id)).toHaveLength(1);

    const own = await entity(ORG, 'OWN1');
    const accepted = await call('PUT', `/${template.id}`, { expectedVersion: 1, employerEntityId: own });
    expect(accepted.status).toBe(200);
    expect(accepted.body.template.employerEntityId).toBe(own);
    const cleared = await call('PUT', `/${template.id}`, { expectedVersion: 2, employerEntityId: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.template.employerEntityId).toBeNull();
  });

  // Code review S3: the rules read before the delete can be stale by the time
  // it runs, so they are checked again inside its transaction.
  test('a locked payslip written after the delete plan was read: archived instead of deleted', async () => {
    const template = await createFromStarter();
    const realStart = mongoose.connection.startSession.bind(mongoose.connection);
    jest.spyOn(mongoose.connection, 'startSession').mockImplementationOnce(async (...args) => {
      await Payslip.collection.insertOne({
        organizationId: ORG, payslipNumber: 'SYN-RACE-1', status: 'approved', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
      });
      return realStart(...args);
    });
    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body.action).toBe('archived');
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ status: 'archived' });
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('an employee assigned after the delete plan was read: 409, nothing deleted', async () => {
    const template = await createFromStarter();
    const realPath = PayrollProfile.schema.path.bind(PayrollProfile.schema);
    jest.spyOn(PayrollProfile.schema, 'path').mockImplementation((name, ...rest) => (
      name === payTemplateService.ASSIGNMENT_PATH && rest.length === 0 ? { path: name } : realPath(name, ...rest)
    ));
    const realStart = mongoose.connection.startSession.bind(mongoose.connection);
    jest.spyOn(mongoose.connection, 'startSession').mockImplementationOnce(async (...args) => {
      await PayrollProfile.collection.insertOne({
        organizationId: ORG, userId: 'synthetic-employee-race', payTemplate: { templateId: new mongoose.Types.ObjectId(template.id) },
      });
      return realStart(...args);
    });
    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_ASSIGNED', assignedCount: 1 });
    expect(response.body).not.toHaveProperty('stopsDelete');
    expect(await PayTemplate.findById(template.id).lean()).toMatchObject({ status: 'active' });
    expect(await versionsOf(template.id)).toHaveLength(1);
  });

  test('an archived template no locked payroll uses any more is deleted for good (spec section 11)', async () => {
    const template = await createFromStarter();
    const { insertedId } = await Payslip.collection.insertOne({
      organizationId: ORG, payslipNumber: 'SYN-RETRACTED-1', status: 'paid', templateRef: { templateId: new mongoose.Types.ObjectId(template.id), version: 1 },
    });
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('archived');
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('archived'); // still used: stays archived
    await Payslip.collection.updateOne({ _id: insertedId }, { $set: { status: 'draft' } });
    expect((await call('DELETE', `/${template.id}`)).body.action).toBe('deleted');
    expect(await PayTemplate.findById(template.id).lean()).toBeNull();
    expect(await versionsOf(template.id)).toHaveLength(0);
  });

  test('another organisation\'s template: PUT and DELETE are 404 and change nothing (real Mongoose)', async () => {
    const foreign = new PayTemplate({
      organizationId: OTHER_ORG, name: 'Other org template', currency: 'NGN', inputs: [], components: [], status: 'active',
    });
    await foreign.save();
    const id = String(foreign._id);
    const put = await call('PUT', `/${id}`, { expectedVersion: 1, name: 'Cross-org edit' });
    expect(put.status).toBe(404);
    expect(put.body.code).toBe('PAY_TEMPLATE_NOT_FOUND');
    const del = await call('DELETE', `/${id}`);
    expect(del.status).toBe(404);
    expect(await PayTemplate.findById(id).lean()).toMatchObject({ organizationId: OTHER_ORG, name: 'Other org template', status: 'active', version: 1 });
    expect(await PayTemplateVersion.countDocuments({ templateId: foreign._id })).toBe(1);
  });

  test('expectedVersion must be a whole number: 400, not a 409 or a coerced match', async () => {
    const template = await createFromStarter();
    for (const expectedVersion of ['abc', true, 1.5, -1, {}, '']) {
      const response = await call('PUT', `/${template.id}`, { expectedVersion, name: 'Bad version' });
      expect([expectedVersion, response.status]).toEqual([expectedVersion, 400]);
      expect(response.body.fieldErrors).toEqual([expect.objectContaining({ field: 'expectedVersion' })]);
    }
    expect((await call('PUT', `/${template.id}`, { expectedVersion: '1', name: 'String version' })).status).toBe(200);
    expect(await versionsOf(template.id)).toHaveLength(2);
  });
});
