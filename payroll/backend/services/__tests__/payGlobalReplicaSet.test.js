/**
 * Several companies in several countries, against a real single-node replica
 * set: HTTP -> router -> service -> MongoDB.
 *
 * - companies in any country, kept apart between organisations;
 * - Rwanda end to end: rules typed in by the organisation, whole francs, a
 *   non-Nigerian bank account, payslips in the company's name, the bank file;
 * - one run is one company; tax paid in one country never counts in another;
 * - weekly pay: overlap, two payslips in one month, order, retraction, the
 *   database that has not been prepared for it;
 * - a tax year that starts on 6 April.
 *
 * Synthetic people and accounts only.
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PayrollEmployerEntity = require('../../models/PayrollEmployerEntity');
const PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const { enableWeeklyPay } = require('../../scripts/enableWeeklyPay');

jest.setTimeout(300000);

const ORG_A = 'org-rs-global-a';
const ORG_B = 'org-rs-global-b';
const hr = (sub, id) => ({ id: sub, sub, name: `Name of ${sub}`, currentOrganization: { id, role: 'hr_manager' } });
const USERS = {
  hrA: hr('hr-a', ORG_A),
  hrB: hr('hr-b', ORG_B),
  ownerA: { id: 'owner-a', sub: 'owner-a', name: 'Owner A', currentOrganization: { id: ORG_A, role: 'owner' } },
  staffA: { id: 'staff-a', sub: 'staff-a', name: 'Staff A', currentOrganization: { id: ORG_A, role: 'staff' } },
};

let replSet;
let server;
let baseUrl;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri('payroll_global_rs_test'));
  await Promise.all([PayTemplate, PayTemplateVersion, PayrollProfile, PayTemplateAssignmentGuard, PayrollRun, Payslip, PayrollApprovalPolicy, PayrollEmployerEntity].map((model) => model.init()));
  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs'], payTemplateWriteDeadline);
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user'] || 'hrA'])) }; next(); });
  app.use('/api/payroll/pay-templates', require('../../routes/payTemplates'));
  app.use('/api/payroll/pay-setup', require('../../routes/paySetup'));
  app.use('/api/payroll/pay-runs', require('../../routes/payRuns'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll`;
});
afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});
beforeEach(async () => {
  for (const { name } of await mongoose.connection.db.listCollections().toArray()) await mongoose.connection.db.collection(name).deleteMany({});
});

async function call(method, route, body, user = 'hrA') {
  const response = await fetch(`${baseUrl}${route}`, {
    method, headers: { 'x-test-user': user, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, body: json, text };
}
async function ok(method, route, body, user) {
  const response = await call(method, route, body, user);
  if (response.status >= 300) throw new Error(`${method} ${route}: ${response.status} ${response.text}`);
  return response.body;
}

const addCompany = async (name, countryCode, currency, user) => (await ok('POST', '/pay-templates/companies', { name, countryCode, currency }, user)).company;
const addTemplate = async (body, user) => (await ok('POST', '/pay-templates', { starter: 'simple', ...body }, user)).template;

/** The general starter with a country's own bands typed in. */
async function withBands(template, bands, method = 'annualized') {
  const components = template.components.map((line) => (line.kind === 'tax' ? { ...line, tax: { ...line.tax, bands, method } } : line));
  return (await ok('PUT', `/pay-templates/${template.id}`, { expectedVersion: template.version, components })).template;
}
const RWANDA_BANDS = [{ upTo: 720000, rate: 0 }, { upTo: 1200000, rate: 10 }, { upTo: 2400000, rate: 20 }, { upTo: null, rate: 30 }];

const ACCOUNT = { isPrimary: true, isVerified: true, accountName: 'Synthetic Account' };
const KIGALI_ACCOUNT = { ...ACCOUNT, accountNumber: '4001-TEST-0001', bankName: 'Example Bank Kigali', swiftCode: 'EXMPRWRW' };
const LAGOS_ACCOUNT = { ...ACCOUNT, accountNumber: '0000000001', bankName: 'Access Bank' };

async function addPerson(userId, template, payInputs, account = KIGALI_ACCOUNT) {
  await PayrollProfile.create({
    userId, organizationId: ORG_A, basicSalary: 0, status: 'active',
    employeeInfo: { name: `Person ${userId}`, email: `${userId}@example.test`, employeeId: userId, dateOfJoining: new Date('2024-01-08') },
    bankAccounts: [account],
  });
  await assign(userId, template, payInputs, 0);
}
const assign = (userId, template, payInputs, expectedRevision) => ok('PUT', `/pay-setup/employees/${userId}`, { templateId: template.id, payInputs, expectedRevision });

async function calculate(period, templates) {
  const run = await ok('POST', '/pay-runs', { ...period, templateIds: templates.map((template) => template.id) });
  return ok('POST', `/pay-runs/${run.id}/calculate`, { expectedRevision: run.revision });
}
async function approve(run) {
  const submitted = await ok('POST', `/pay-runs/${run.id}/submit`, { expectedRevision: run.revision });
  return ok('POST', `/pay-runs/${run.id}/approve`, { expectedRevision: submitted.revision });
}
const month = (year, value) => ({ year, month: value });
const week = (startDate, more = {}) => ({ payFrequency: 'weekly', startDate, ...more });

describe('companies', () => {
  test('any country and currency; another organisation never sees or changes them; staff have no access', async () => {
    const rwanda = await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    await addCompany('Example Peru SAC', 'PE', 'PEN');
    expect(rwanda).toMatchObject({ name: 'Example Rwanda Ltd', countryCode: 'RW', currency: 'RWF', status: 'active', templates: 0, employees: 0 });
    expect((await ok('GET', '/pay-templates/companies')).companies.map((company) => company.countryCode)).toEqual(['PE', 'RW']);
    expect((await ok('GET', '/pay-templates/companies', undefined, 'hrB')).companies).toEqual([]);
    expect((await call('PUT', `/pay-templates/companies/${rwanda.id}`, { name: 'Taken' }, 'hrB')).status).toBe(404);
    expect((await call('POST', '/pay-templates', { starter: 'simple', employerEntityId: rwanda.id }, 'hrB')).status).toBe(400);
    for (const [method, body] of [['GET'], ['POST', { name: 'X', countryCode: 'RW', currency: 'RWF' }]]) {
      expect((await call(method, '/pay-templates/companies', body, 'staffA')).status).toBe(403);
    }
  });

  test('bad or repeated details are refused by field', async () => {
    const bad = await call('POST', '/pay-templates/companies', { name: ' ', countryCode: 'ZZ', currency: 'XYZ' });
    expect(bad.status).toBe(400);
    expect(bad.body.fieldErrors.map((error) => error.field)).toEqual(['name', 'countryCode', 'currency']);
    await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    const again = await call('POST', '/pay-templates/companies', { name: 'example rwanda ltd', countryCode: 'RW', currency: 'RWF' });
    expect(again.body.fieldErrors[0]).toMatchObject({ field: 'name', code: 'DUPLICATE' });
  });

  test('a template takes its company’s country and currency, whole units where there are no cents; the country is then fixed', async () => {
    const company = await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    const template = await addTemplate({ name: 'Rwanda staff', employerEntityId: company.id, countryCode: 'NG' });
    expect(template).toMatchObject({ countryCode: 'RW', currency: 'RWF', company: { name: 'Example Rwanda Ltd' }, rulesCheckDue: false });
    expect(template.components.every((line) => line.rounding.unit === 1)).toBe(true);
    expect((await call('PUT', `/pay-templates/companies/${company.id}`, { countryCode: 'KE' })).body.code).toBe('PAY_COMPANY_COUNTRY_IN_USE');
    expect((await call('PUT', `/pay-templates/companies/${company.id}`, { status: 'inactive' })).body.code).toBe('PAY_COMPANY_IN_USE');
    expect((await call('POST', '/pay-templates', { starter: 'ng-standard', employerEntityId: company.id })).body.fieldErrors[0].code).toBe('STARTER_OTHER_COUNTRY');
  });

  test('the history says who changed what; the yearly reminder clears without a new version', async () => {
    let template = await addTemplate({ name: 'Rules' });
    template = await withBands(template, RWANDA_BANDS);
    const { versions } = await ok('GET', `/pay-templates/${template.id}/versions`);
    expect(versions.map((version) => [version.version, version.createdByName, version.changes])).toEqual([
      [2, 'Name of hr-a', ['Income tax: tax bands changed']], [1, 'Name of hr-a', ['Created']],
    ]);
    await PayTemplate.collection.updateOne({ _id: new mongoose.Types.ObjectId(template.id) }, { $set: { rulesChangedAt: new Date('2020-05-01'), createdAt: new Date('2020-05-01') } });
    expect((await ok('GET', `/pay-templates/${template.id}`)).template.rulesCheckDue).toBe(true);
    await ok('POST', `/pay-templates/${template.id}/rules-checked`, {});
    expect((await ok('GET', `/pay-templates/${template.id}`)).template).toMatchObject({ rulesCheckDue: false, version: 2 });
    expect((await call('POST', `/pay-templates/${template.id}/rules-checked`, {}, 'hrB')).status).toBe(404);
  });
});

describe('Rwanda, with rules the organisation typed in', () => {
  test('calculate, approve, payslip and bank file', async () => {
    const company = await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    const template = await withBands(await addTemplate({ name: 'Rwanda staff', employerEntityId: company.id }), RWANDA_BANDS);
    await addPerson('rw-1', template, { basic: '500000', other_allowance: '100000' });
    const run = await calculate(month(2026, 1), [template]);
    // 40,000 x 10% + 100,000 x 20% + 400,000 x 30%
    expect(run.rows[0]).toMatchObject({ status: 'ok', totals: { gross: '600000.00', tax: '144000.00', net: '456000.00' } });
    expect(run).toMatchObject({ totals: { currency: 'RWF' }, company: { name: 'Example Rwanda Ltd', countryCode: 'RW' } });
    const approved = await approve(run);

    const slip = await Payslip.findOne({ payrollRunId: run.id }).lean();
    expect(slip).toMatchObject({ currency: 'RWF', netPay: 456000, employerEntitySnapshot: { legalName: 'Example Rwanda Ltd', countryCode: 'RW' }, templateRef: { countryCode: 'RW' } });
    expect(String(slip.employerEntityId)).toBe(company.id);

    const nigerian = await call('POST', `/pay-runs/${run.id}/bank-file`, { expectedRevision: approved.revision, fileType: 'csv', format: 'standard_ng' });
    expect(nigerian.status).toBe(400);
    const file = await call('POST', `/pay-runs/${run.id}/bank-file`, { expectedRevision: approved.revision, fileType: 'csv' });
    expect(file.status).toBe(200);
    const [header, row] = file.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(header).toContain('SWIFT/BIC');
    expect(row).toContain('4001-TEST-0001');
    expect(row).toContain('EXMPRWRW');
    expect(row).toMatch(/RWF,456000\.00/);
  });

  test('an account changed after the calculation is caught before approval', async () => {
    const company = await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    const template = await addTemplate({ name: 'Rwanda staff', employerEntityId: company.id });
    await addPerson('rw-1', template, { basic: '500000' });
    const run = await calculate(month(2026, 1), [template]);
    await PayrollProfile.collection.updateOne({ userId: 'rw-1' }, { $set: { 'bankAccounts.0.swiftCode': 'OTHERRWX' } });
    const submitted = await call('POST', `/pay-runs/${run.id}/submit`, { expectedRevision: run.revision });
    expect(submitted.status).toBe(409);
  });

  test('two companies cannot share a run, and a template moved to another company stops its draft', async () => {
    const first = await addCompany('Kigali One Ltd', 'RW', 'RWF');
    const second = await addCompany('Kigali Two Ltd', 'RW', 'RWF');
    const one = await addTemplate({ name: 'One', employerEntityId: first.id });
    const two = await addTemplate({ name: 'Two', employerEntityId: second.id });
    const mixed = await call('POST', '/pay-runs', { ...month(2026, 1), templateIds: [one.id, two.id] });
    expect([mixed.status, mixed.body.fieldErrors[0].code]).toEqual([400, 'MIXED_COMPANY']);

    await addPerson('rw-1', one, { basic: '500000' });
    const run = await calculate(month(2026, 1), [one]);
    await ok('PUT', `/pay-templates/${one.id}`, { expectedVersion: 1, employerEntityId: second.id });
    const again = await call('POST', `/pay-runs/${run.id}/calculate`, { expectedRevision: run.revision });
    expect([again.status, again.body.code]).toEqual([409, 'PAY_RUN_TEMPLATES_CHANGED']);
  });

  test('someone who moves country mid-year does not bring the first country’s tax with them', async () => {
    const kigali = await addCompany('Example Rwanda Ltd', 'RW', 'RWF');
    const kampala = await addCompany('Example Uganda Ltd', 'UG', 'RWF'); // the same currency, so only the country tells them apart
    const bands = [{ upTo: 1200000, rate: 0 }, { upTo: null, rate: 10 }];
    const first = await withBands(await addTemplate({ name: 'Rwanda', employerEntityId: kigali.id }), bands, 'cumulative');
    const second = await withBands(await addTemplate({ name: 'Uganda', employerEntityId: kampala.id }), bands, 'cumulative');
    await addPerson('mover', first, { basic: '900000' });
    await approve(await calculate(month(2026, 1), [first]));
    await assign('mover', second, { basic: '150000' }, 1);
    const february = await calculate(month(2026, 2), [second]);
    // Alone: 150,000 against two months of limit (200,000) is no tax. With Rwanda's pay it would be 5,000 or more.
    expect(february.rows[0].totals.tax).toBe('0.00');
  });
});

describe('weekly pay and mid-month tax years', () => {
  async function weeklyTeam() {
    const company = await addCompany('Example UK Ltd', 'GB', 'GBP');
    const template = await withBands(await addTemplate({ name: 'Weekly staff', employerEntityId: company.id, payFrequency: 'weekly', taxYear: { startMonth: 4, startDay: 6 } }),
      [{ upTo: 5200, rate: 0 }, { upTo: null, rate: 20 }], 'cumulative');
    await addPerson('gb-1', template, { basic: '300.00' });
    return template;
  }

  test('weeks of one month are each paid once; overlap is refused; tax starts again on 6 April', async () => {
    const template = await weeklyTeam();
    const before = await calculate(week('2026-03-30', { paymentDate: '2026-04-03' }), [template]);
    expect(before.period).toMatchObject({ type: 'weekly', label: 'Week ending 5 April 2026' });
    await approve(before);
    const overlap = await call('POST', '/pay-runs', { ...week('2026-04-04'), templateIds: [template.id] });
    expect([overlap.status, overlap.body.code]).toEqual([409, 'PAY_RUN_EXISTS']);

    const first = await calculate(week('2026-04-06'), [template]);
    expect(first.rows[0].totals.tax).toBe('40.00'); // week 1: (300 - 100) x 20%
    await approve(first);
    const second = await calculate(week('2026-04-13'), [template]);
    expect(second.rows[0].totals.tax).toBe('40.00'); // week 2: (600 - 200) x 20% - 40
    await approve(second);
    expect(await Payslip.countDocuments({ userId: 'gb-1', 'payPeriod.year': 2026, 'payPeriod.month': 4 })).toBe(3);

    // Weeks lock and come off in order, like months.
    const early = await call('POST', `/pay-runs/${first.id}/retract`, { comment: 'Wrong hours' }, 'ownerA');
    expect(early.status).toBe(409);
    expect((await call('POST', `/pay-runs/${second.id}/retract`, { comment: 'Wrong hours' }, 'ownerA')).status).toBe(200);
  });

  test('the period must fit the template', async () => {
    const template = await weeklyTeam();
    const monthly = await call('POST', '/pay-runs', { ...month(2026, 4), templateIds: [template.id] });
    expect(monthly.body.fieldErrors[0].code).toBe('WRONG_FREQUENCY');
    expect((await call('POST', '/pay-runs', { ...week('2026-02-30'), templateIds: [template.id] })).body.fieldErrors[0].field).toBe('startDate');
  });

  test('a database from before weekly pay refuses it clearly until the script has run; monthly still works', async () => {
    const template = await weeklyTeam();
    await Payslip.collection.dropIndex('template_payslip_period_unique_v2');
    await Payslip.collection.createIndex({ organizationId: 1, userId: 1, 'payPeriod.year': 1, 'payPeriod.month': 1 },
      { unique: true, name: 'template_payslip_period_unique', partialFilterExpression: { 'templateRef.templateId': { $exists: true } } });
    const body = { ...week('2026-04-06'), templateIds: [template.id] };
    expect((await call('POST', '/pay-runs', body)).body.code).toBe('WEEKLY_PAY_NOT_READY');
    const monthly = await addTemplate({ name: 'Monthly' });
    expect((await call('POST', '/pay-runs', { ...month(2026, 4), templateIds: [monthly.id] })).status).toBe(201);

    expect(await enableWeeklyPay()).toEqual({ applied: false, create: true, drop: true });
    expect((await call('POST', '/pay-runs', body)).status).toBe(409);
    await enableWeeklyPay({ apply: true });
    const names = (await Payslip.collection.indexes()).map((index) => index.name);
    expect(names).toContain('template_payslip_period_unique_v2');
    expect(names).not.toContain('template_payslip_period_unique');
    expect((await call('POST', '/pay-runs', body)).status).toBe(201);
    expect(await enableWeeklyPay({ apply: true })).toEqual({ applied: true, create: false, drop: false });
  });

  test('Nigerian rules on accounts stay as they were', async () => {
    const template = await addTemplate({ name: 'Lagos', countryCode: 'NG' });
    await addPerson('ng-1', template, { basic: '100000' }, LAGOS_ACCOUNT);
    await addPerson('ng-2', template, { basic: '100000' }, { ...LAGOS_ACCOUNT, accountNumber: '4001-TEST' });
    const run = await calculate(month(2026, 1), [template]);
    expect(run.rows.map((row) => [row.userId, row.status])).toEqual([['ng-1', 'ok'], ['ng-2', 'blocked']]);
  });
});
