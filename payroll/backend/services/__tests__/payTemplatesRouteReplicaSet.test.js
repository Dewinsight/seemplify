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
const router = require('../../routes/payTemplates');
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
  });
  await mongoose.connect(replSet.getUri('payroll_paytemplate_route_rs_test'));
  await PayTemplate.init();
  await PayTemplateVersion.init();

  const app = express();
  app.use(express.json());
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
