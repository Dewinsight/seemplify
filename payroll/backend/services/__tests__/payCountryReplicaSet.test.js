/**
 * HR who works on some countries only, and the page that shows every country,
 * against a real single-node replica set: HTTP -> router -> service -> MongoDB.
 *
 * Identity sends the limit as `authorization.payrollByCountry` and takes the
 * organization-wide rights out of `permissionsByApp`. Every test here that
 * matters is a refusal: what belongs to another country reads as not found.
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const ExchangeRate = require('../../models/ExchangeRate');
const OrganizationCurrencyPolicy = require('../../models/OrganizationCurrencyPolicy');
const PayrollEmployerEntity = require('../../models/PayrollEmployerEntity');
const PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');

jest.setTimeout(300000);

const ORG = 'org-rs-country';
const HR_PERMISSIONS = ['compensation:manage:all', 'payrollrun:manage', 'payrollrun:view', 'payrollrun:approve', 'payrollrun:execute', 'payslip:view:all', 'report:view:all', 'report:export'];
const limited = (sub, countries, permissions = HR_PERMISSIONS) => ({
  id: sub, sub, name: `Name of ${sub}`,
  currentOrganization: {
    id: ORG, role: 'hr_manager',
    authorization: { roleKeys: ['hr_manager'], permissionsByApp: { 'payroll-management': ['payslip:view:own'] }, payrollByCountry: { countries, permissions } },
  },
});
const USERS = {
  group: { id: 'group', sub: 'group', name: 'Group HR', currentOrganization: { id: ORG, role: 'hr_manager' } },
  rwanda: limited('rwanda', ['RW']),
  nowhere: limited('nowhere', []),
  viewer: limited('viewer', ['RW'], ['payrollrun:view', 'payslip:view:all']),
};

let replSet;
let server;
let baseUrl;
let world;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri('payroll_country_rs_test'));
  await Promise.all([PayTemplate, PayTemplateVersion, PayrollProfile, PayTemplateAssignmentGuard, PayrollRun, Payslip, PayrollApprovalPolicy, PayrollEmployerEntity, ExchangeRate, OrganizationCurrencyPolicy].map((model) => model.init()));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user'] || 'group'])) }; next(); });
  app.use('/api/payroll/employer-entities', require('../../routes/employer-entities'));
  app.use('/api/payroll/pay-templates', require('../../routes/payTemplates'));
  app.use('/api/payroll/pay-setup', require('../../routes/paySetup'));
  app.use('/api/payroll/pay-runs', require('../../routes/payRuns'));
  app.use('/api/payroll/pay-reports', require('../../routes/payReports'));
  app.use('/api/payroll/engine', require('../../routes/payrollEngine'));
  app.use('/api/payroll', require('../../routes/payroll'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll`;
  await build();
});
afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

async function call(method, route, body, user = 'group', type = 'application/json') {
  const response = await fetch(`${baseUrl}${route}`, {
    method, headers: { 'x-test-user': user, ...(body ? { 'content-type': type } : {}) }, body: body ? (type === 'application/json' ? JSON.stringify(body) : body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, body: json, text };
}
async function ok(method, route, body, user, type) {
  const response = await call(method, route, body, user, type);
  if (response.status >= 300) throw new Error(`${method} ${route}: ${response.status} ${response.text}`);
  return response.body ?? response.text;
}

async function country(name, countryCode, currency, people) {
  const company = (await ok('POST', '/pay-templates/companies', { name, countryCode, currency })).company;
  const template = (await ok('POST', '/pay-templates', { starter: 'simple', name: `${name} staff`, employerEntityId: company.id })).template;
  for (const [userId, basic] of people) {
    await PayrollProfile.create({
      userId, organizationId: ORG, basicSalary: 0, status: 'active',
      employeeInfo: { name: `Person ${userId}`, email: `${userId}@example.test`, employeeId: userId, dateOfJoining: new Date('2024-01-08') },
      bankAccounts: [{
        isPrimary: true, isVerified: true, accountName: 'Synthetic Account',
        ...(countryCode === 'NG' ? { accountNumber: '0000000001', bankName: 'Access Bank' } : { accountNumber: '4001-TEST-0001', bankName: 'Example Bank', swiftCode: 'EXMPRWRW' }),
      }],
    });
    await ok('PUT', `/pay-setup/employees/${userId}`, { templateId: template.id, payInputs: { basic }, expectedRevision: 0 });
  }
  return { company, template };
}
async function run(template, month, until) {
  let current = await ok('POST', '/pay-runs', { year: 2026, month, templateIds: [template.id] });
  if (until === 'draft') return current;
  current = await ok('POST', `/pay-runs/${current.id}/calculate`, { expectedRevision: current.revision });
  if (until === 'calculated') return current;
  current = await ok('POST', `/pay-runs/${current.id}/submit`, { expectedRevision: current.revision });
  return ok('POST', `/pay-runs/${current.id}/approve`, { expectedRevision: current.revision });
}

/** Rwanda approved, Nigeria calculated, UK not started; one person on no template. */
async function build() {
  const rwanda = await country('Example Rwanda Ltd', 'RW', 'RWF', [['rw-1', '500000'], ['rw-2', '300000']]);
  const nigeria = await country('Example Nigeria Ltd', 'NG', 'NGN', [['ng-1', '400000']]);
  const uk = await country('Example UK Ltd', 'GB', 'GBP', [['gb-1', '3000']]);
  const person = (userId, more) => PayrollProfile.create({ userId, organizationId: ORG, basicSalary: 0, status: 'active', employeeInfo: { name: `Person ${userId}`, email: `${userId}@example.test`, employeeId: userId }, ...more });
  await person('new-rw', { taxAssignment: { workCountryCode: 'RW' } });
  await person('new-unknown');
  const rwandaRun = await run(rwanda.template, 3, 'approved');
  const nigeriaRun = await run(nigeria.template, 3, 'calculated');
  const nigeriaOld = await run(nigeria.template, 2, 'approved');
  world = { rwanda, nigeria, uk, rwandaRun, nigeriaRun, nigeriaOld };
}

const overview = (user, month = 3) => ok('GET', `/pay-reports/group-overview?year=2026&month=${month}`, undefined, user);

describe('every country on one page', () => {
  test('each company in its own currency, with how far along it is', async () => {
    const view = await overview('group');
    expect(view.period).toEqual({ year: 2026, month: 3, label: 'March 2026' });
    expect(view.countries.map((item) => [item.countryCode, item.employees])).toEqual([['NG', 1], ['RW', 2], ['GB', 1]]);
    const row = (code) => view.countries.find((item) => item.countryCode === code).companies[0];
    expect(row('RW')).toMatchObject({ companyName: 'Example Rwanda Ltd', currency: 'RWF', stage: 'approved', totals: { gross: '800000.00' }, runs: [{ id: world.rwandaRun.id, status: 'approved' }] });
    expect(row('NG')).toMatchObject({ currency: 'NGN', stage: 'in_progress', totals: { gross: '400000.00' } });
    expect(row('GB')).toMatchObject({ currency: 'GBP', stage: 'not_started', totals: null, runs: [] });
    expect(view.withoutTemplate).toBe(2);
    expect(view.limitedTo).toBeNull();
  });

  test('the group total is converted; a currency with no rate is named, not counted as zero', async () => {
    await OrganizationCurrencyPolicy.deleteMany({ organizationId: ORG });
    await OrganizationCurrencyPolicy.updateOne({ organizationId: ORG }, { $set: { reportingCurrency: 'USD', functionalCurrency: 'USD' } }, { upsert: true });
    expect((await overview('group')).group).toMatchObject({ currency: 'USD', totals: null, missingRates: ['NGN', 'RWF'] });
    await ExchangeRate.create({ organizationId: ORG, baseCurrency: 'USD', targetCurrency: 'RWF', rate: 1000, effectiveDate: new Date('2026-01-01'), source: 'manual', createdBy: 'group' });
    const first = await overview('group');
    expect(first.group).toMatchObject({ currency: 'USD', missingRates: ['NGN'], rateDate: '2026-03-31', employees: 4, totals: { gross: '800.00' } });
    await ExchangeRate.create({ organizationId: ORG, baseCurrency: 'USD', targetCurrency: 'NGN', rate: 1600, effectiveDate: new Date('2026-01-01'), source: 'manual', createdBy: 'group' });
    const second = await overview('group');
    expect(second.group).toMatchObject({ missingRates: [], totals: { gross: '1050.00' } });
  });

  test('a cancelled run and another month do not count; a wrong month is refused', async () => {
    const draft = await run(world.uk.template, 5, 'draft');
    const withDraft = (await overview('group', 5)).countries.find((item) => item.countryCode === 'GB').companies[0];
    expect(withDraft).toMatchObject({ stage: 'in_progress', totals: null });
    await ok('POST', `/pay-runs/${draft.id}/cancel`, { expectedRevision: draft.revision });
    expect((await overview('group', 5)).countries.find((item) => item.countryCode === 'GB').companies[0]).toMatchObject({ stage: 'not_started', runs: [] });
    expect((await call('GET', '/pay-reports/group-overview?year=2026&month=13')).status).toBe(400);
  });
});

describe('HR for Rwanda only', () => {
  test('sees Rwanda and nothing about the others', async () => {
    const view = await overview('rwanda');
    expect(view.countries.map((item) => item.countryCode)).toEqual(['RW']);
    expect(view).toMatchObject({ limitedTo: ['RW'], withoutTemplate: 1, group: { employees: 2, missingRates: [], currency: 'RWF', converted: false, totals: { gross: '800000.00' } } });
    expect(JSON.stringify(view)).not.toMatch(/Nigeria|UK|NGN|GBP/);

    const templates = (await ok('GET', '/pay-templates', undefined, 'rwanda')).templates;
    expect(templates.map((item) => item.id)).toEqual([world.rwanda.template.id]);
    expect((await ok('GET', '/pay-templates/companies', undefined, 'rwanda')).companies.map((item) => item.id)).toEqual([world.rwanda.company.id]);
    expect((await ok('GET', '/pay-setup/employees', undefined, 'rwanda')).employees.map((item) => item.userId).sort()).toEqual(['new-rw', 'rw-1', 'rw-2']);
    const runs = await ok('GET', '/pay-runs', undefined, 'rwanda');
    expect((runs.runs || runs).map((item) => item.id)).toEqual([world.rwandaRun.id]);
  });

  test('another country reads as not found, to look at or to change', async () => {
    const template = `/pay-templates/${world.nigeria.template.id}`;
    const attempts = [
      ['GET', template],
      ['PUT', template, { expectedVersion: world.nigeria.template.version, name: 'Changed' }],
      ['PUT', `/pay-templates/companies/${world.nigeria.company.id}`, { name: 'Changed' }],
      ['GET', '/pay-setup/employees/ng-1'],
      ['PUT', '/pay-setup/employees/ng-1', { templateId: world.rwanda.template.id, payInputs: { basic: '1' }, expectedRevision: 1 }],
      ['PUT', '/pay-setup/employees/rw-1', { templateId: world.nigeria.template.id, payInputs: { basic: '1' }, expectedRevision: 1 }],
      ['GET', `/pay-runs/${world.nigeriaRun.id}`],
      ['POST', `/pay-runs/${world.nigeriaRun.id}/submit`, { expectedRevision: world.nigeriaRun.revision }],
      ['POST', `/pay-runs/${world.nigeriaRun.id}/cancel`, { expectedRevision: world.nigeriaRun.revision }],
      ['POST', '/pay-runs', { year: 2026, month: 6, templateIds: [world.nigeria.template.id] }],
      ['POST', '/pay-runs', { year: 2026, month: 6, templateIds: [world.rwanda.template.id, world.nigeria.template.id] }],
    ];
    for (const [method, route, body] of attempts) {
      const answer = await call(method, route, body, 'rwanda');
      expect([method, route, answer.status]).toEqual([method, route, 404]);
      expect(answer.text).not.toMatch(/Nigeria/);
    }
    expect((await PayTemplate.findById(world.nigeria.template.id)).name).toBe('Example Nigeria Ltd staff');
    expect((await PayrollRun.findById(world.nigeriaRun.id)).status).toBe('calculated');
    expect(await PayrollRun.countDocuments({ 'payPeriod.month': 6 })).toBe(0);
  });

  test('cannot add or move anything to another country', async () => {
    expect((await call('POST', '/pay-templates/companies', { name: 'Mine in Kenya', countryCode: 'KE', currency: 'KES' }, 'rwanda')).status).toBe(403);
    expect((await call('PUT', `/pay-templates/companies/${world.rwanda.company.id}`, { countryCode: 'KE' }, 'rwanda')).status).toBe(403);
    expect((await call('POST', '/pay-templates', { starter: 'simple', name: 'X', employerEntityId: world.nigeria.company.id }, 'rwanda')).status).toBe(400);
    expect((await call('POST', '/pay-templates', { starter: 'simple', name: 'X', countryCode: 'NG', currency: 'NGN' }, 'rwanda')).status).toBe(400);
    expect(await PayrollEmployerEntity.countDocuments({ organizationId: ORG, countryCode: 'KE' })).toBe(0);
  });

  test('reports hold Rwanda only, on screen and as a file', async () => {
    const options = await ok('GET', '/pay-reports/options', undefined, 'rwanda');
    expect(options.runs.map((item) => item.id)).toEqual([world.rwandaRun.id]);
    expect(options.employees.map((item) => item.userId).sort()).toEqual(['rw-1', 'rw-2']);
    const range = 'from=2026-01&to=2026-12';
    for (const route of [`payments?${range}`, `component-totals?${range}`, 'annual-tax?taxYear=2026']) {
      const mine = await ok('GET', `/pay-reports/${route}`, undefined, 'rwanda');
      expect(mine.rows.length).toBeGreaterThan(0);
      expect(new Set(mine.rows.map((row) => row.currency))).toEqual(new Set(['RWF']));
      expect((await call('GET', `/pay-reports/${route}&format=csv`, undefined, 'rwanda')).text).not.toMatch(/ng-1|NGN/);
    }
    expect((await ok('GET', '/pay-reports/employee-history?employee=ng-1&year=2026', undefined, 'rwanda')).rows).toEqual([]);
    expect((await call('GET', `/pay-reports/run-comparison?runA=${world.rwandaRun.id}&runB=${world.nigeriaOld.id}`, undefined, 'rwanda')).status).toBe(404);
  });

  test('an import naming someone elsewhere, or a template elsewhere, saves nothing', async () => {
    const file = (rows) => `employee_id,template,basic\r\n${rows.join('\r\n')}\r\n`;
    for (const rows of [['ng-1,Example Rwanda Ltd staff,1000'], ['rw-1,Example Nigeria Ltd staff,1000']]) {
      const preview = await call('POST', '/pay-setup/import/preview', file(rows), 'rwanda', 'text/csv');
      if (preview.status === 200) expect(preview.body.canCommit).toBe(false);
      else expect(preview.status).toBeGreaterThanOrEqual(400);
      expect(preview.text).not.toMatch(/Person ng-1/);
    }
  });

  test('can do the whole job in Rwanda', async () => {
    let mine = await ok('POST', '/pay-runs', { year: 2026, month: 4, templateIds: [world.rwanda.template.id] }, 'rwanda');
    mine = await ok('POST', `/pay-runs/${mine.id}/calculate`, { expectedRevision: mine.revision }, 'rwanda');
    expect(mine.totals).toMatchObject({ currency: 'RWF', gross: '800000.00' });
    await ok('POST', '/pay-templates/companies', { name: 'Second Rwanda Ltd', countryCode: 'RW', currency: 'RWF' }, 'rwanda');
  });
});

describe('the rest of payroll stays shut for someone limited to some countries', () => {
  test('older payroll pages, approval rules and the engine switch refuse', async () => {
    for (const [method, route, body] of [
      ['GET', '/runs'], ['GET', '/profiles'], ['GET', '/profiles/ng-1'], ['GET', '/payslips'], ['GET', '/admin/overview'], ['GET', '/idp/members'],
      ['GET', '/analytics/summary'], ['GET', '/employer-entities'], ['GET', '/engine'], ['GET', `/runs/${world.nigeriaOld.id}/payslips`],
      ['POST', '/runs', { month: 6, year: 2026 }], ['PUT', '/pay-runs/approval-policy', { levels: [] }], ['PUT', '/pay-runs/output-settings', {}],
    ]) {
      const answer = await call(method, route, body, 'rwanda');
      expect([method, route, answer.status]).toEqual([method, route, 403]);
    }
  });

  test('a payslip or a file from another country cannot be opened by its address', async () => {
    const payslip = await Payslip.findOne({ organizationId: ORG, userId: 'ng-1' });
    expect([403, 404]).toContain((await call('GET', `/payslips/${payslip._id}/pdf`, undefined, 'rwanda')).status);
    expect([403, 404]).toContain((await call('GET', `/my-payslips/${payslip._id}`, undefined, 'rwanda')).status);
    for (const file of ['outputs', 'register', 'remittance', 'payslips.zip']) {
      expect([file, (await call('GET', `/pay-runs/${world.nigeriaOld.id}/${file}`, undefined, 'rwanda')).status]).toEqual([file, 404]);
      expect([file, (await call('GET', `/pay-runs/${world.rwandaRun.id}/${file}?format=csv`, undefined, 'rwanda')).status]).toEqual([file, 200]);
    }
  });

  test('a limit with no countries opens nothing, and a viewer changes nothing', async () => {
    for (const route of ['/pay-templates', '/pay-setup/employees', '/pay-runs', '/pay-reports/options', '/pay-reports/group-overview']) {
      expect([route, (await call('GET', route, undefined, 'nowhere')).status]).toEqual([route, 403]);
    }
    expect((await ok('GET', '/pay-reports/group-overview?year=2026&month=3', undefined, 'viewer')).countries.map((item) => item.countryCode)).toEqual(['RW']);
    expect((await call('GET', '/pay-templates', undefined, 'viewer')).status).toBe(403);
    expect((await call('POST', '/pay-runs', { year: 2026, month: 7, templateIds: [world.rwanda.template.id] }, 'viewer')).status).toBe(403);
    expect((await call('GET', '/pay-reports/payments?format=csv', undefined, 'viewer')).status).toBe(403);
  });
});

describe('two currencies in one report', () => {
  test('have a total each, never one sum', async () => {
    const report = await ok('GET', '/pay-reports/payments?from=2026-01&to=2026-12');
    expect(report.summary.filter((item) => item.money).map((item) => item.label)).toEqual(['Net pay (NGN)', 'Net pay (RWF)']);
  });
});

describe('exchange rates in use', () => {
  test('one rate for each pair now, plus those that start later; older ones stay in history', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = new Date('2026-06-10T12:00:00Z');
    const rate = (age, value) => ({ organizationId: 'org-rates', baseCurrency: 'USD', targetCurrency: 'NGN', rate: value, effectiveDate: new Date(now - age * day), source: 'manual', createdBy: 'x' });
    await ExchangeRate.insertMany([rate(3, 1500), rate(2, 1510), rate(1, 1520), rate(-5, 1600), { ...rate(1, 12), targetCurrency: 'GHS' }]);
    const active = await ExchangeRate.getActiveRates('org-rates', null, now);
    expect(active.map((item) => [item.targetCurrency, item.rate])).toEqual([['GHS', 12], ['NGN', 1600], ['NGN', 1520]]);
    expect(await ExchangeRate.countDocuments({ organizationId: 'org-rates' })).toBe(5);
  });
});
