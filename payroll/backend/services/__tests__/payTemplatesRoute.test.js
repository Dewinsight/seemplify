/**
 * Pay Templates API integration tests (SS-16 phase 2).
 *
 * Real Express router, real RBAC middleware, real PayTemplate model with its
 * validation, content hash and versioning middleware. Only the database is
 * replaced: an in-memory store sits under the Mongoose collection and query
 * calls. Synthetic data only.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const Payslip = require('../../models/Payslip');
const PayrollRun = require('../../models/PayrollRun');
const router = require('../../routes/payTemplates');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const { PayTemplateWriteBypassError, BLOCKED_STATICS } = require('../payTemplateWriteGuard');
const payTemplateService = require('../PayTemplateService');

const ORG_A = 'org-synthetic-a';
const ORG_B = 'org-synthetic-b';

// Fixture A (spec 6.1), synthetic employee.
const FIXTURE_A = Object.freeze({
  inputs: {
    basic: '500000.00',
    housing: '300000.00',
    transport: '200000.00',
    annual_rent: '1200000.00',
    state_of_residence: 'LA',
    tax_id: 'TEST-TIN-0001',
    pfa: 'Example PFA',
    rsa_pin: 'PEN000000000001',
  },
  period: { year: 2026, month: 1 },
});

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------

const clone = (value) => JSON.parse(JSON.stringify(value));

function matches(doc, filter) {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = key.split('.').reduce((value, part) => (value == null ? undefined : value[part]), doc);
    if (expected && typeof expected === 'object' && !(expected instanceof mongoose.Types.ObjectId)) {
      if ('$in' in expected) return expected.$in.map(String).includes(String(actual));
      if ('$ne' in expected) return String(actual) !== String(expected.$ne);
    }
    return String(actual) === String(expected);
  });
}

function setPath(target, dotted, value) {
  const parts = dotted.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (node[part] == null) node[part] = /^\d+$/.test(part) ? [] : {};
    node = node[part];
  }
  node[parts[parts.length - 1]] = value;
}

function unsetPath(target, dotted) {
  const parts = dotted.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) {
    if (node == null) return;
    node = node[part];
  }
  if (node) delete node[parts[parts.length - 1]];
}

function queryChain(resolveLean, hydrate) {
  const chain = {
    sort: (spec) => { chain.sortSpec = spec; return chain; },
    select: () => chain,
    session: () => chain,
    setOptions: () => chain,
    lean: () => Promise.resolve(resolveLean(chain.sortSpec)),
    exec: () => Promise.resolve(hydrate(resolveLean(chain.sortSpec))),
    then: (onFulfilled, onRejected) => Promise.resolve(hydrate(resolveLean(chain.sortSpec))).then(onFulfilled, onRejected),
  };
  return chain;
}

function sortBy(rows, spec) {
  if (!spec) return rows;
  const [[key, direction]] = Object.entries(spec);
  return [...rows].sort((left, right) => (left[key] > right[key] ? 1 : left[key] < right[key] ? -1 : 0) * (direction < 0 ? -1 : 1));
}

function installStore() {
  const store = { templates: new Map(), versions: [], writes: { templates: 0, versions: 0 } };

  jest.spyOn(PayTemplate.collection, 'insertOne').mockImplementation(async (doc) => {
    store.writes.templates += 1;
    store.templates.set(String(doc._id), clone({ ...doc, __v: doc.__v ?? 0 }));
    return { acknowledged: true, insertedId: doc._id };
  });
  jest.spyOn(PayTemplate.collection, 'updateOne').mockImplementation(async (where, update) => {
    store.writes.templates += 1;
    const stored = store.templates.get(String(where._id));
    if (!stored || (where.__v !== undefined && where.__v !== stored.__v)) {
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    for (const [key, value] of Object.entries(update.$set || {})) setPath(stored, key, clone(value));
    for (const key of Object.keys(update.$unset || {})) unsetPath(stored, key);
    for (const [key, value] of Object.entries(update.$inc || {})) setPath(stored, key, (stored[key] || 0) + value);
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  jest.spyOn(PayTemplate.collection, 'deleteOne').mockImplementation(async (where) => {
    store.writes.templates += 1;
    const existed = store.templates.delete(String(where._id));
    return { acknowledged: true, deletedCount: existed ? 1 : 0 };
  });
  const hydrateTemplate = (plain) => (plain ? PayTemplate.hydrate(clone(plain)) : null);
  jest.spyOn(PayTemplate, 'findOne').mockImplementation((filter) => queryChain(
    () => [...store.templates.values()].find((doc) => matches(doc, filter)) || null,
    hydrateTemplate,
  ));
  jest.spyOn(PayTemplate, 'find').mockImplementation((filter) => queryChain(
    (sort) => sortBy([...store.templates.values()].filter((doc) => matches(doc, filter)), sort).map(clone),
    (rows) => rows.map(hydrateTemplate),
  ));

  jest.spyOn(PayTemplateVersion.collection, 'insertOne').mockImplementation(async (doc) => {
    store.writes.versions += 1;
    const plain = clone(doc);
    if (store.versions.some((v) => v.templateId === plain.templateId && v.version === plain.version)) {
      const error = new Error('E11000 duplicate key');
      error.code = 11000;
      error.keyPattern = { templateId: 1, version: 1 };
      throw error;
    }
    store.versions.push(plain);
    return { acknowledged: true, insertedId: doc._id };
  });
  jest.spyOn(PayTemplateVersion.collection, 'deleteMany').mockImplementation(async (filter) => {
    store.writes.versions += 1;
    const before = store.versions.length;
    store.versions = store.versions.filter((doc) => !matches(doc, filter));
    return { acknowledged: true, deletedCount: before - store.versions.length };
  });
  const versionRows = (filter, sort) => sortBy(store.versions.filter((doc) => matches(doc, filter)), sort || { version: -1 })
    .sort((left, right) => right.version - left.version);
  jest.spyOn(PayTemplateVersion, 'findOne').mockImplementation((filter) => queryChain(
    (sort) => versionRows(filter, sort)[0] || null,
    (row) => row,
  ));
  jest.spyOn(PayTemplateVersion, 'find').mockImplementation((filter) => queryChain(
    (sort) => versionRows(filter, sort).map(clone),
    (rows) => rows,
  ));

  // Usage lookups default to "unused, unassigned". Phase 3 added the real
  // PayrollProfile.payTemplate path, so the assignment count always runs.
  jest.spyOn(PayrollProfile, 'aggregate').mockImplementation(() => {
    const aggregate = { session: () => aggregate, then: (resolve, reject) => Promise.resolve([]).then(resolve, reject) };
    return aggregate;
  });
  store.lockedPayslipFor = new Set();
  store.lockedRunFor = new Set();
  jest.spyOn(Payslip, 'exists').mockImplementation((filter) => queryChain(
    () => (store.lockedPayslipFor.has(String(filter['templateRef.templateId'])) && filter.organizationId === store.lockedOrg ? { _id: 'payslip-1' } : null),
    (row) => row,
  ));
  jest.spyOn(PayrollRun, 'exists').mockImplementation((filter) => queryChain(
    () => (store.lockedRunFor.has(String(filter['payTemplateRefs.templateId'])) && filter.organizationId === store.lockedOrg ? { _id: 'run-1' } : null),
    (row) => row,
  ));
  return store;
}

// Phase 3 adds PayrollProfile.payTemplate.templateId. Simulate it being present.
function simulateAssignments(countsByTemplateId) {
  const realPath = PayrollProfile.schema.path.bind(PayrollProfile.schema);
  jest.spyOn(PayrollProfile.schema, 'path').mockImplementation((name, ...rest) => (
    name === payTemplateService.ASSIGNMENT_PATH && rest.length === 0 ? { path: name } : realPath(name, ...rest)
  ));
  // Like Mongoose's Aggregate: chainable .session(), then awaited.
  jest.spyOn(PayrollProfile, 'aggregate').mockImplementation((pipeline) => {
    const ids = pipeline[0].$match[payTemplateService.ASSIGNMENT_PATH].$in.map(String);
    const rows = Promise.resolve(ids.filter((id) => countsByTemplateId[id]).map((id) => ({ _id: id, count: countsByTemplateId[id] })));
    const aggregate = { session: () => aggregate, then: (resolve, reject) => rows.then(resolve, reject) };
    return aggregate;
  });
}

// ---------------------------------------------------------------------------
// HTTP harness
// ---------------------------------------------------------------------------

const USERS = {
  hrA: { id: 'user-hr-a', sub: 'user-hr-a', name: 'HR A', currentOrganization: { id: ORG_A, role: 'hr_manager' } },
  hrB: { id: 'user-hr-b', sub: 'user-hr-b', name: 'HR B', currentOrganization: { id: ORG_B, role: 'hr_manager' } },
  employeeA: { id: 'user-emp-a', sub: 'user-emp-a', name: 'Employee A', currentOrganization: { id: ORG_A, role: 'member' } },
};

let server;
let baseUrl;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // As in server.js: the write deadline starts before anything else that reads the database.
  app.use('/api/payroll/pay-templates', payTemplateWriteDeadline);
  // Stands in for middleware stuck on a frozen database (session store, claims refresh).
  app.use((req, _res, next) => {
    const stallMS = Number(req.headers['x-test-stall-ms'] || 0);
    if (stallMS > 0) setTimeout(next, stallMS); else next();
  });
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user']];
    req.session = user ? { user: clone(user) } : {};
    next();
  });
  app.use('/api/payroll/pay-templates', router);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll/pay-templates`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(method, route, { user = 'hrA', body, stallMS } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(user ? { 'x-test-user': user } : {}),
      ...(stallMS ? { 'x-test-stall-ms': String(stallMS) } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function createFromStarter(user = 'hrA', name) {
  const response = await call('POST', '/', { user, body: { starter: 'ng-standard', ...(name ? { name } : {}) } });
  expect(response.status).toBe(201);
  return response.body.template;
}

let store;
let consoleError;
beforeEach(() => {
  // No database here: say what the (fake) deployment supports, since the model
  // refuses to guess while the connection is closed.
  PayTemplate.setTransactionSupportForTesting(PayTemplate.db, false);
  store = installStore();
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  PayTemplate.setTransactionSupportForTesting(PayTemplate.db, undefined);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Pay Templates API: create, read, list, update, clone', () => {
  test('creates the Nigeria template from the starter as version 1', async () => {
    const template = await createFromStarter();
    expect(template).toMatchObject({
      organizationId: ORG_A, name: 'Nigeria – Standard staff', countryCode: 'NG', currency: 'NGN',
      status: 'active', version: 1, employeesAssigned: 0, createdBy: 'user-hr-a',
    });
    expect(template.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(template.components.map((component) => component.code)).toContain('paye');
    expect(store.versions).toHaveLength(1);
  });

  test('creates a blank template', async () => {
    const response = await call('POST', '/', { body: { starter: 'blank', name: 'Contractors' } });
    expect(response.status).toBe(201);
    expect(response.body.template).toMatchObject({ name: 'Contractors', version: 1, components: [], inputs: [] });
  });

  test('lists templates with name, country, version and employees assigned', async () => {
    const template = await createFromStarter();
    const response = await call('GET', '/');
    expect(response.status).toBe(200);
    expect(response.body.templates).toEqual([expect.objectContaining({
      id: template.id, name: 'Nigeria – Standard staff', countryCode: 'NG', version: 1, employeesAssigned: 0,
    })]);
  });

  test('employees assigned is counted from PayrollProfile once that field exists', async () => {
    const template = await createFromStarter();
    simulateAssignments({ [template.id]: 4 });
    const response = await call('GET', '/');
    expect(response.body.templates[0].employeesAssigned).toBe(4);
  });

  test('gets one template and lists starters', async () => {
    const template = await createFromStarter();
    const one = await call('GET', `/${template.id}`);
    expect(one.status).toBe(200);
    expect(one.body.template.id).toBe(template.id);
    const starters = await call('GET', '/starters');
    expect(starters.body.starters).toEqual([
      expect.objectContaining({ key: 'ng-standard', countryCode: 'NG' }),
      expect.objectContaining({ key: 'ng-contract', countryCode: 'NG' }),
      expect.objectContaining({ key: 'simple', countryCode: null }),
    ]);
    expect(starters.body.starters[0].disclaimer).toMatch(/responsible for confirming rates/);
  });

  test('update saves through save(): version bumps and a new snapshot is written', async () => {
    const template = await createFromStarter();
    const components = template.components.map((component) => (
      component.code === 'nhf' ? { ...component, formula: 'basic * 0.03' } : component
    ));
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components } });
    expect(response.status).toBe(200);
    expect(response.body.changed).toBe(true);
    expect(response.body.template.version).toBe(2);
    expect(response.body.template.contentHash).not.toBe(template.contentHash);
    expect(response.body.template.updatedBy).toBe('user-hr-a');
    expect(store.versions.map((version) => version.version)).toEqual([1, 2]);

    const versions = await call('GET', `/${template.id}/versions`);
    expect(versions.status).toBe(200);
    expect(versions.body.versions.map((version) => [version.version, version.current])).toEqual([[2, true], [1, false]]);
  });

  test('reordering components rewrites sortOrder and keeps the order', async () => {
    const template = await createFromStarter();
    const components = [...template.components];
    const [itf] = components.splice(components.findIndex((component) => component.code === 'itf'), 1);
    components.unshift(itf);
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components } });
    expect(response.status).toBe(200);
    expect(response.body.template.components[0]).toMatchObject({ code: 'itf', sortOrder: 10 });
  });

  test('saving unchanged content does not make a new version', async () => {
    const template = await createFromStarter();
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components: template.components, inputs: template.inputs } });
    expect(response.status).toBe(200);
    expect(response.body.changed).toBe(false);
    expect(response.body.template.version).toBe(1);
    expect(store.versions).toHaveLength(1);
  });

  test('clone makes an independent template at version 1', async () => {
    const template = await createFromStarter();
    const response = await call('POST', `/${template.id}/clone`, { body: {} });
    expect(response.status).toBe(201);
    expect(response.body.template).toMatchObject({ name: 'Nigeria – Standard staff (copy)', version: 1 });
    expect(response.body.template.id).not.toBe(template.id);
    expect(response.body.template.contentHash).toBe(template.contentHash);
  });

  test('server-owned fields in the body are ignored', async () => {
    const response = await call('POST', '/', { body: { starter: 'ng-standard', organizationId: ORG_B, status: 'archived', version: 99 } });
    expect(response.status).toBe(201);
    expect(response.body.template).toMatchObject({ organizationId: ORG_A, status: 'active', version: 1 });
  });
});

describe('Pay Templates API: preview', () => {
  test('create from starter, then preview fixture A gives the exact fixture numbers', async () => {
    const template = await createFromStarter();
    const response = await call('POST', `/${template.id}/preview`, { body: FIXTURE_A });
    expect(response.status).toBe(200);
    const { totals, lines, valid } = response.body;
    expect(valid).toBe(true);
    expect(totals).toMatchObject({
      gross: '1000000.00', tax: '142250.00', net: '765250.00', employerCost: '1120000.00',
    });
    expect(totals.minor).toMatchObject({ tax: 14225000, net: 76525000, employerCost: 112000000 });
    const byCode = Object.fromEntries(lines.map((line) => [line.code, line]));
    expect(byCode.pension_ee.amount).toBe('80000.00');
    expect(byCode.nhf.amount).toBe('12500.00');
    expect(byCode.rent_relief.amount).toBe('20000.00');
    expect(byCode.paye).toMatchObject({ amount: '142250.00', amountMinor: 14225000, base: '887500.00' });
    expect(byCode.pension_er.amount).toBe('100000.00');
    expect(byCode.nsitf.amount).toBe('10000.00');
    expect(byCode.itf.amount).toBe('10000.00');
    expect(byCode.paye.trace).toBeTruthy();
    expect(byCode.pension_ee.trace.formula).toBe('(basic + housing + transport) * 0.08');
  });

  test('money in the response is never a float', async () => {
    const template = await createFromStarter();
    const { body } = await call('POST', `/${template.id}/preview`, { body: FIXTURE_A });
    for (const line of body.lines) {
      expect(typeof line.amount).toBe('string');
      expect(Number.isInteger(line.amountMinor)).toBe(true);
    }
    for (const [key, value] of Object.entries(body.totals)) {
      if (['currency', 'period', 'minor'].includes(key)) continue;
      expect(typeof value).toBe('string');
    }
  });

  test('preview does not persist anything, even with an unsaved template body', async () => {
    const template = await createFromStarter();
    const writesBefore = { ...store.writes };
    const versionsBefore = store.versions.length;
    const edited = template.components.map((component) => (
      component.code === 'nhf' ? { ...component, formula: 'basic * 0.05' } : component
    ));
    const response = await call('POST', `/${template.id}/preview`, {
      body: { ...FIXTURE_A, template: { ...template, components: edited } },
    });
    expect(response.status).toBe(200);
    expect(response.body.source).toBe('unsaved');
    expect(response.body.lines.find((line) => line.code === 'nhf').amount).toBe('25000.00');
    expect(store.writes).toEqual(writesBefore);
    expect(store.versions).toHaveLength(versionsBefore);
    const reloaded = await call('GET', `/${template.id}`);
    expect(reloaded.body.template.version).toBe(1);
    expect(reloaded.body.template.components.find((component) => component.code === 'nhf').formula).toBe('basic * 0.025');
  });

  test('preview of a never-saved template works without an id', async () => {
    const template = await createFromStarter();
    const writesBefore = { ...store.writes };
    const response = await call('POST', '/preview', { body: { ...FIXTURE_A, template } });
    expect(response.status).toBe(200);
    expect(response.body.totals.net).toBe('765250.00');
    expect(store.writes).toEqual(writesBefore);
  });

  test('preview returns blocking errors and warnings with paths', async () => {
    const template = await createFromStarter();
    const response = await call('POST', `/${template.id}/preview`, {
      body: { ...FIXTURE_A, runInputs: { other_deduction: '2000000.00' } },
    });
    expect(response.status).toBe(200);
    expect(response.body.valid).toBe(false);
    expect(response.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'NEGATIVE_NET' })]));

    const missing = await call('POST', `/${template.id}/preview`, { body: { inputs: { basic: '100000' }, period: FIXTURE_A.period } });
    expect(missing.body.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'MISSING_REQUIRED_INPUT', path: 'inputs.housing', input: 'housing' }),
    ]));
  });
});

describe('Pay Templates API: validation and conflicts', () => {
  test('an unknown identifier in a formula is a 400 with the component path', async () => {
    const template = await createFromStarter();
    const components = template.components.map((component) => (
      component.code === 'nhf' ? { ...component, formula: 'basic * nhf_rate' } : component
    ));
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components } });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('PAY_TEMPLATE_INVALID');
    expect(response.body.fieldErrors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'components.nhf', component: 'nhf', message: expect.stringMatching(/nhf_rate/) }),
    ]));
    expect(store.versions).toHaveLength(1);
  });

  test('a dependency cycle and a parse error are 400s naming the component', async () => {
    const template = await createFromStarter();
    const cyclic = template.components.map((component) => (
      component.code === 'pension_ee' ? { ...component, formula: 'nhf * 2' }
        : component.code === 'nhf' ? { ...component, formula: 'pension_ee * 2' } : component
    ));
    const cycle = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components: cyclic } });
    expect(cycle.status).toBe(400);
    expect(cycle.body.fieldErrors.some((error) => error.code === 'CYCLE')).toBe(true);

    const broken = template.components.map((component) => (
      component.code === 'nhf' ? { ...component, formula: 'basic * (0.025' } : component
    ));
    const parse = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, components: broken } });
    expect(parse.status).toBe(400);
    expect(parse.body.fieldErrors[0]).toMatchObject({ path: 'components.nhf', component: 'nhf' });
  });

  test('mongoose schema errors come back with code-based paths', () => {
    const doc = new PayTemplate({ organizationId: ORG_A, name: 'x', currency: 'NGN', components: [{ code: 'basic', name: 'Basic', kind: 'bogus', formula: '1' }] });
    const error = doc.validateSync();
    const fieldErrors = payTemplateService._internal.fieldErrorsFromMongoose(error, doc);
    expect(fieldErrors).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'components.basic.kind', component: 'basic' })]));
  });

  test('missing expectedVersion is a 400 with a field path', async () => {
    const template = await createFromStarter();
    const response = await call('PUT', `/${template.id}`, { body: { name: 'Renamed' } });
    expect(response.status).toBe(400);
    expect(response.body.fieldErrors).toEqual([expect.objectContaining({ path: 'expectedVersion' })]);
  });

  test('a stale expectedVersion is a 409 with the current version', async () => {
    const template = await createFromStarter();
    const first = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Edited once' } });
    expect(first.status).toBe(200);
    const stale = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Edited from an old tab' } });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAY_TEMPLATE_CONFLICT', currentVersion: 2 });
  });

  test('a concurrent write caught by the model (PayTemplateConflictError) is a 409', async () => {
    const template = await createFromStarter();
    // Another writer changed the stored document between our read and our save.
    const realFindOne = PayTemplate.findOne.getMockImplementation();
    let reads = 0;
    PayTemplate.findOne.mockImplementation((filter) => {
      reads += 1;
      if (reads === 2) store.templates.get(template.id).__v += 1;
      return realFindOne(filter);
    });
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Racing edit' } });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PAY_TEMPLATE_CONFLICT');
    // QA r1 #3: every conflict tells the editor which version to reload to.
    expect(response.body.currentVersion).toBe(store.templates.get(template.id).version);
    expect(store.versions).toHaveLength(1);
  });

  test.each([
    ['components', null], ['components', 'basic'], ['components', { basic: 1 }],
    ['inputs', null], ['inputs', 42],
  ])('PUT with %s = %p is a 400 and makes no version (QA r1 minor)', async (field, value) => {
    const template = await createFromStarter();
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, [field]: value } });
    expect(response.status).toBe(400);
    expect(response.body.fieldErrors).toEqual([expect.objectContaining({ path: field, code: 'NOT_A_LIST' })]);
    expect(store.versions).toHaveLength(1);
    expect(store.templates.get(template.id)[field].length).toBeGreaterThan(0);
  });

  test('an empty list is still allowed: it removes them all', async () => {
    const blank = await call('POST', '/', { body: { starter: 'blank' } });
    const response = await call('PUT', `/${blank.body.template.id}`, { body: { expectedVersion: 1, inputs: [], components: [] } });
    expect(response.status).toBe(200);
  });

  test.each([['', 'empty'], ['   ', 'blank']])('a %s name is a friendly field error on name (QA r1 #8: %s)', async (name) => {
    const template = await createFromStarter();
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name } });
    expect(response.status).toBe(400);
    expect(response.body.fieldErrors).toEqual([expect.objectContaining({ path: 'name', field: 'name', message: 'Enter a name for this template.' })]);
    expect(JSON.stringify(response.body)).not.toMatch(/Path `/);
  });

  test('Mongoose validator messages are rewritten for HR', () => {
    const doc = new PayTemplate({ organizationId: ORG_A, currency: 'naira', components: [] });
    const fieldErrors = payTemplateService._internal.fieldErrorsFromMongoose(doc.validateSync(), doc);
    expect(fieldErrors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'name', field: 'name', message: 'Enter a name for this template.' }),
      expect.objectContaining({ path: 'currency', message: 'Enter a 3-letter currency code, for example NGN.' }),
    ]));
    expect(fieldErrors.some((error) => /Path `/.test(error.message))).toBe(false);
  });

  test('QA r2: a save that loses to a delete is a 404, never a 409 with currentVersion null', async () => {
    const template = await createFromStarter();
    // The template is deleted between our read and our save.
    const realFindOne = PayTemplate.findOne.getMockImplementation();
    let reads = 0;
    PayTemplate.findOne.mockImplementation((filter) => {
      reads += 1;
      if (reads === 2) store.templates.delete(template.id);
      return realFindOne(filter);
    });
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Edit after delete' } });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_NOT_FOUND', error: expect.stringMatching(/deleted while you were editing/) });
    expect(response.body).not.toHaveProperty('currentVersion');
  });

  test('QA r2: every 409 from the API carries currentVersion as a number', async () => {
    const template = await createFromStarter();
    const stale = await call('PUT', `/${template.id}`, { body: { expectedVersion: 7, name: 'Stale' } });
    simulateAssignments({ [template.id]: 1 });
    const blocked = await call('DELETE', `/${template.id}`);
    for (const response of [stale, blocked]) {
      expect(response.status).toBe(409);
      expect(typeof response.body.currentVersion).toBe('number');
    }
  });

  test('QA r2: a query that timed out waiting for the database is a 503, not a 500', async () => {
    const template = await createFromStarter();
    const timedOut = Object.assign(new Error('Operation `paytemplateversions.insertOne()` buffering timed out after 10000ms'), { name: 'MongooseError' });
    PayTemplateVersion.collection.insertOne.mockRejectedValueOnce(timedOut);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Edit during an outage' } });
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('PAY_TEMPLATE_UNAVAILABLE');
  });

  test('a database that cannot confirm the save is a 503 with a reload hint, not a 409', async () => {
    const template = await createFromStarter();
    const unknown = Object.assign(new Error('commit result unknown'), { name: 'MongoNetworkError', errorLabels: ['UnknownTransactionCommitResult'] });
    PayTemplate.collection.updateOne.mockRejectedValueOnce(unknown);
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Edit during an outage' } });
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_UNAVAILABLE', error: expect.stringMatching(/Reload the template/) });
  });
});

describe('Pay Templates API: delete, archive, blocked', () => {
  test('never used: hard-deletes the template and its versions', async () => {
    const template = await createFromStarter();
    await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Second version' } });
    expect(store.versions).toHaveLength(2);

    const check = await call('GET', `/${template.id}/delete-check`);
    expect(check.body).toMatchObject({ action: 'delete', assignedCount: 0 });

    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ action: 'deleted', id: template.id });
    expect(store.templates.size).toBe(0);
    expect(store.versions).toHaveLength(0);
    expect((await call('GET', `/${template.id}`)).status).toBe(404);
  });

  test('used by a locked payslip: archives, keeps versions, hides from the list', async () => {
    const template = await createFromStarter();
    store.lockedPayslipFor.add(template.id);
    store.lockedOrg = ORG_A;

    const check = await call('GET', `/${template.id}/delete-check`);
    expect(check.body.action).toBe('archive');

    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ action: 'archived', id: template.id });
    expect(store.templates.get(template.id).status).toBe('archived');
    expect(store.templates.get(template.id).version).toBe(1); // status-only change: no new version
    expect(store.versions).toHaveLength(1);

    expect((await call('GET', '/')).body.templates).toEqual([]);
    const all = await call('GET', '/?includeArchived=true');
    expect(all.body.templates).toEqual([expect.objectContaining({ id: template.id, status: 'archived' })]);

    const edit = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'x' } });
    expect(edit.status).toBe(409);
    expect(edit.body.code).toBe('PAY_TEMPLATE_ARCHIVED');
    // QA r2: every 409 carries the stored version as a number.
    expect(edit.body.currentVersion).toBe(1);
  });

  test('used by a locked run: archives', async () => {
    const template = await createFromStarter();
    store.lockedRunFor.add(template.id);
    store.lockedOrg = ORG_A;
    const response = await call('DELETE', `/${template.id}`);
    expect(response.body.action).toBe('archived');
  });

  test('the locked-usage check filters on the phase 4 fields and locked statuses', async () => {
    const template = await createFromStarter();
    await call('DELETE', `/${template.id}`);
    const [payslipFilter] = Payslip.exists.mock.calls[0];
    expect(payslipFilter).toMatchObject({ organizationId: ORG_A, status: { $in: payTemplateService.LOCKED_PAYSLIP_STATUSES } });
    expect(String(payslipFilter['templateRef.templateId'])).toBe(template.id);
    expect(payTemplateService.LOCKED_PAYSLIP_STATUSES).not.toContain('draft');
    const [runFilter] = PayrollRun.exists.mock.calls[0];
    expect(String(runFilter['payTemplateRefs.templateId'])).toBe(template.id);
  });

  test('blocked with 409 and the count while employees are assigned', async () => {
    const template = await createFromStarter();
    simulateAssignments({ [template.id]: 3 });
    const check = await call('GET', `/${template.id}/delete-check`);
    expect(check.body).toMatchObject({ action: 'blocked', assignedCount: 3 });

    const response = await call('DELETE', `/${template.id}`);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'PAY_TEMPLATE_ASSIGNED', assignedCount: 3, currentVersion: 1 });
    expect(response.body.error).toMatch(/3 employees/);
    expect(store.templates.has(template.id)).toBe(true);
  });
});

describe('Pay Templates API: org isolation and permissions', () => {
  test('another organization cannot see, edit, preview, clone or delete the template', async () => {
    const template = await createFromStarter('hrA');
    expect((await call('GET', '/', { user: 'hrB' })).body.templates).toEqual([]);
    for (const [method, route, body] of [
      ['GET', `/${template.id}`],
      ['PUT', `/${template.id}`, { expectedVersion: 1, name: 'Hijack' }],
      ['POST', `/${template.id}/preview`, FIXTURE_A],
      ['POST', `/${template.id}/preview`, { ...FIXTURE_A, template }],
      ['POST', `/${template.id}/clone`, {}],
      ['GET', `/${template.id}/versions`],
      ['GET', `/${template.id}/delete-check`],
      ['DELETE', `/${template.id}`],
    ]) {
      const response = await call(method, route, { user: 'hrB', body });
      expect([method, route, response.status]).toEqual([method, route, 404]);
    }
    expect(store.templates.get(template.id).name).toBe('Nigeria – Standard staff');
  });

  test('a malformed id is a 404, not a 500', async () => {
    expect((await call('GET', '/not-an-id')).status).toBe(404);
  });

  test('non-HR users are denied (403) and anonymous users are 401', async () => {
    const template = await createFromStarter('hrA');
    for (const [method, route] of [['GET', '/'], ['POST', '/'], ['GET', `/${template.id}`], ['DELETE', `/${template.id}`], ['POST', `/${template.id}/preview`]]) {
      const response = await call(method, route, { user: 'employeeA', body: method === 'POST' ? {} : undefined });
      expect([method, route, response.status, response.body.code]).toEqual([method, route, 403, 'HR_ADMIN_REQUIRED']);
    }
    expect((await call('GET', '/', { user: null })).status).toBe(401);
    expect(store.templates.size).toBe(1);
  });
});

describe('PayTemplate write guard (bypass methods cannot skip versioning)', () => {
  test.each(BLOCKED_STATICS)('PayTemplate.%s throws PayTemplateWriteBypassError', (method) => {
    expect(() => PayTemplate[method]({ organizationId: ORG_A }, { $set: { name: 'x' } })).toThrow(PayTemplateWriteBypassError);
  });

  test('the guard is installed by the model itself, and the services module is a re-export', () => {
    jest.isolateModules(() => {
      const isolated = require('../../models/PayTemplate');
      expect(isolated.writeGuard.isPayTemplateWriteGuardInstalled(isolated)).toBe(true);
    });
    expect(require('../payTemplateWriteGuard')).toBe(PayTemplate.writeGuard);
  });

  test('document.updateOne throws, and nothing reaches the collection', async () => {
    const template = await createFromStarter();
    const writes = store.writes.templates;
    const doc = await PayTemplate.findOne({ _id: template.id, organizationId: ORG_A });
    expect(() => doc.updateOne({ $set: { name: 'x' } })).toThrow(/blocked/);
    expect(store.writes.templates).toBe(writes);
  });

  test.each(['updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace'])(
    'a query-level %s started from PayTemplate.where() is blocked too (QA r1 minor)',
    async (op) => {
      const query = PayTemplate.where({ organizationId: ORG_A })[op]({}, op.includes('Replace') || op === 'replaceOne' ? { name: 'x' } : { $set: { name: 'x' } });
      await expect(query.exec()).rejects.toMatchObject({ code: 'PAY_TEMPLATE_WRITE_BYPASS' });
    },
  );

  test('save() still works with the guard on', async () => {
    const template = await createFromStarter();
    const doc = await PayTemplate.findOne({ _id: template.id, organizationId: ORG_A });
    doc.name = 'Saved normally';
    await doc.save();
    expect(doc.version).toBe(2);
  });

  test('routes and services never call a bypass method on PayTemplate', () => {
    const files = [
      path.join(__dirname, '../../routes/payTemplates.js'),
      path.join(__dirname, '../PayTemplateService.js'),
    ];
    const pattern = new RegExp(`PayTemplate\\.(${BLOCKED_STATICS.join('|')})\\(`);
    for (const file of files) expect([file, pattern.test(fs.readFileSync(file, 'utf8'))]).toEqual([file, false]);
  });
});

// QA r3 #2: with a frozen database, a write can hang in middleware that reads
// MongoDB (session store, claims refresh) before it reaches this router. The
// deadline starts when the request arrives, so HR still gets a 503 in time,
// and the write, arriving late, refuses instead of saving.
describe('Pay Templates API: the write deadline counts from when the request arrives (QA r3)', () => {
  const LIMIT_MS = 300;
  let previousBufferTimeout;
  beforeEach(() => {
    previousBufferTimeout = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', LIMIT_MS);
  });
  afterEach(() => mongoose.set('bufferTimeoutMS', previousBufferTimeout));
  const settle = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  test('a save stuck before the router: 503 "not saved" at the limit, and nothing is written when it gets through', async () => {
    const template = await createFromStarter();
    const writesBefore = { ...store.writes };
    const started = Date.now();
    // Stalled for 6x the limit; the 503 must come well before the stall ends
    // (under 5x leaves room for a cold first run: QA r1 saw 924 ms against 900).
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'Late edit' }, stallMS: LIMIT_MS * 6 });
    const elapsed = Date.now() - started;
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: 'PAY_TEMPLATE_UNAVAILABLE', error: expect.stringMatching(/not saved/) });
    expect(elapsed).toBeLessThan(LIMIT_MS * 5);
    await settle(LIMIT_MS * 7); // the stalled request now reaches the service
    expect(store.writes).toEqual(writesBefore);
    expect(store.templates.get(template.id)).toMatchObject({ name: template.name, version: 1 });
  });

  test('a delete stuck before the router: 503 "nothing was deleted", and the template stays', async () => {
    const template = await createFromStarter();
    const response = await call('DELETE', `/${template.id}`, { stallMS: LIMIT_MS * 3 });
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was deleted/);
    await settle(LIMIT_MS * 4);
    expect(store.templates.has(template.id)).toBe(true);
  });

  test('reads and previews are not bounded by it', async () => {
    const template = await createFromStarter();
    expect((await call('GET', `/${template.id}`, { stallMS: LIMIT_MS * 2 })).status).toBe(200);
    expect((await call('POST', `/${template.id}/preview`, { body: { inputs: {} }, stallMS: LIMIT_MS * 2 })).status).not.toBe(503);
  });

  test('a write that answers in time is unaffected', async () => {
    const template = await createFromStarter();
    const response = await call('PUT', `/${template.id}`, { body: { expectedVersion: 1, name: 'In time' } });
    expect(response.status).toBe(200);
    expect(response.body.template.version).toBe(2);
  });
});
