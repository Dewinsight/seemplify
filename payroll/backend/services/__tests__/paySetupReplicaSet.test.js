/**
 * SS-16 phase 3: employee pay setup against a real single-node replica set
 * (mongodb-memory-server): HTTP -> router -> service -> MongoDB.
 *
 * - assignment, inputs validation, opening YTD, unassign, bulk, org scoping;
 * - CSV import: preview, all-or-nothing commit, idempotent re-import,
 *   row-numbered errors, stale preview, the injection-safe error report;
 * - the 10-employee synthetic fixture, with fixture A previewing exactly
 *   PAYE 142,250.00, net 765,250.00, employer cost 1,120,000.00;
 * - the phase 2 write deadline (a frozen database: 503, nothing commits later);
 * - review item N2: assignment raced against template delete, both ways,
 *   many rounds, with zero inconsistent outcomes (and a control showing the
 *   same races DO break without the guard).
 *
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const Payslip = require('../../models/Payslip');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const PaySetupChange = require('../../models/PaySetupChange');
const payTemplatesRouter = require('../../routes/payTemplates');
const paySetupRouter = require('../../routes/paySetup');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const payTemplateService = require('../PayTemplateService');
const paySetupService = require('../PaySetupService');

jest.setTimeout(300000);

const ORG_A = 'org-rs-pay-setup-a';
const ORG_B = 'org-rs-pay-setup-b';
const USERS = {
  hrA: { id: 'hr-a', sub: 'hr-a', name: 'HR A', currentOrganization: { id: ORG_A, role: 'hr_manager' } },
  hrB: { id: 'hr-b', sub: 'hr-b', name: 'HR B', currentOrganization: { id: ORG_B, role: 'hr_manager' } },
};
const FIXTURE_DIR = path.join(__dirname, 'fixtures');
const SYNTHETIC = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'pay-setup-synthetic-employees.json'), 'utf8')).employees;
const FIXTURE_CSV = fs.readFileSync(path.join(FIXTURE_DIR, 'pay-setup-10-synthetic.csv'), 'utf8');
const FIXTURE_A_INPUTS = {
  basic: '500000.00', housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001',
};

let replSet;
let server;
let baseUrl;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ args: ['--setParameter', 'enableTestCommands=1'] }],
  });
  await mongoose.connect(replSet.getUri('payroll_pay_setup_rs_test'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init()]);

  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup'], payTemplateWriteDeadline); // as in server.js
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user'] || 'hrA'];
    req.session = { user: JSON.parse(JSON.stringify(user)) };
    next();
  });
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

beforeEach(async () => {
  const db = mongoose.connection.db;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips', 'paysetupchanges']) {
    await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

async function call(method, route, { user = 'hrA', body, csv } = {}) {
  const headers = { 'x-test-user': user };
  let payload;
  if (csv !== undefined) { headers['content-type'] = 'text/csv'; payload = csv; }
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const started = Date.now();
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json, text, headers: response.headers, elapsed: Date.now() - started };
}

async function createTemplate(user = 'hrA', name) {
  const response = await call('POST', '/pay-templates', { user, body: { starter: 'ng-standard', ...(name ? { name } : {}) } });
  expect(response.status).toBe(201);
  return response.body.template;
}

async function seedEmployees(organizationId = ORG_A, employees = SYNTHETIC) {
  await PayrollProfile.insertMany(employees.map((employee) => ({
    userId: employee.userId,
    organizationId,
    basicSalary: 0,
    status: employee.status || 'active',
    employeeInfo: {
      name: employee.name, email: employee.email, employeeId: employee.employeeId, dateOfJoining: new Date(employee.dateOfJoining),
    },
  })));
}

const profileOf = (userId, organizationId = ORG_A) => PayrollProfile.findOne({ userId, organizationId }).lean();
const assignFixtureA = (templateId, extra = {}) => call('PUT', '/pay-setup/employees/syn-user-01', {
  body: { templateId, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0, ...extra },
});

// ---------------------------------------------------------------------------
// Single employee
// ---------------------------------------------------------------------------

describe('pay setup on a replica set: one employee', () => {
  test('assign fixture A: stored as exact strings, version pinned, revision bumped, guard written', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ action: 'assign', changed: true, revision: 1, state: 'ready', template: { id: template.id, version: 1 } });
    const stored = await profileOf('syn-user-01');
    expect(stored.payTemplate).toMatchObject({ version: 1, assignedBy: 'hr-a' });
    expect(String(stored.payTemplate.templateId)).toBe(template.id);
    expect(stored.payInputs).toEqual(FIXTURE_A_INPUTS);
    expect(stored.paySetupRevision).toBe(1);
    expect(await PayTemplateAssignmentGuard.findById(template.id).lean()).toMatchObject({ organizationId: ORG_A, writes: 1, lastWriteKind: 'assign' });

    // Saving the same thing again changes nothing.
    const again = await assignFixtureA(template.id, { expectedRevision: 1 });
    expect(again.body).toMatchObject({ changed: false, action: 'unchanged', revision: 1 });
  });

  test('a stale form is a 409 and writes nothing', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    const stale = await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, basic: '1.00' } });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAY_SETUP_CONFLICT', currentRevision: 1 });
    expect((await profileOf('syn-user-01')).payInputs.basic).toBe('500000.00');
  });

  test('invalid inputs are a 400 naming each input, and nothing is stored', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const response = await assignFixtureA(template.id, { payInputs: { basic: 'lots', state_of_residence: 'Atlantis', bonus: '1' } });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('PAY_SETUP_INVALID');
    const byInput = Object.fromEntries(response.body.fieldErrors.map((error) => [error.input, error.code]));
    expect(byInput).toMatchObject({ basic: 'INVALID_MONEY', housing: 'REQUIRED', transport: 'REQUIRED', state_of_residence: 'INVALID_OPTION', bonus: 'RUN_SCOPE_INPUT' });
    const stored = await profileOf('syn-user-01');
    expect(stored.payTemplate?.templateId).toBeUndefined();
    expect(stored.paySetupRevision || 0).toBe(0);
  });

  test('opening YTD: saved, validated, cleared', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const opening = { taxYear: 2026, periods: 6, taxable: '5325000', tax: '853500.00' };
    const saved = await assignFixtureA(template.id, { openingYtd: opening });
    expect(saved.body.openingYtd).toEqual({ taxYear: 2026, periods: 6, taxable: '5325000.00', tax: '853500.00' });
    const bad = await assignFixtureA(template.id, { expectedRevision: 1, openingYtd: { ...opening, tax: '9999999' } });
    expect(bad.status).toBe(400);
    expect(bad.body.fieldErrors[0]).toMatchObject({ path: 'openingYtd.tax', code: 'TAX_ABOVE_TAXABLE' });
    const cleared = await assignFixtureA(template.id, { expectedRevision: 1, openingYtd: null });
    expect(cleared.body.openingYtd).toBeNull();
    expect((await profileOf('syn-user-01')).openingYtd).toBeUndefined();
  });

  test('unassign keeps the inputs; the template can then be deleted, and not before', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await assignFixtureA(template.id);
    const blocked = await call('DELETE', `/pay-templates/${template.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'PAY_TEMPLATE_ASSIGNED', assignedCount: 1 });
    expect((await call('GET', `/pay-templates/${template.id}`)).body.template.employeesAssigned).toBe(1);

    const unassigned = await call('DELETE', '/pay-setup/employees/syn-user-01/template?expectedRevision=1');
    expect(unassigned.body).toMatchObject({ action: 'unassign', revision: 2, assignment: null });
    const stored = await profileOf('syn-user-01');
    expect(stored.payTemplate).toBeUndefined();
    expect(stored.payInputs.basic).toBe('500000.00');
    expect((await call('DELETE', `/pay-templates/${template.id}`)).body).toMatchObject({ action: 'deleted' });
  });

  test('an archived template cannot be assigned', async () => {
    await seedEmployees();
    const template = await createTemplate();
    // A locked payslip makes DELETE archive instead (spec 11).
    await Payslip.collection.insertOne({ organizationId: ORG_A, templateRef: { templateId: new mongoose.Types.ObjectId(template.id) }, status: 'approved' });
    expect((await call('DELETE', `/pay-templates/${template.id}`)).body).toMatchObject({ action: 'archived' });
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(400);
    expect(response.body.fieldErrors[0].code).toBe('PAY_TEMPLATE_ARCHIVED');
  });

  test('the list shows template and readiness, never input values', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await assignFixtureA(template.id);
    await call('PUT', '/pay-setup/employees/syn-user-02', { body: { templateId: template.id, payInputs: { basic: '1.00' }, expectedRevision: 0 } }); // 400
    const { body } = await call('GET', '/pay-setup/employees');
    const ada = body.employees.find((employee) => employee.userId === 'syn-user-01');
    expect(ada).toMatchObject({ state: 'ready', template: { id: template.id, name: 'Nigeria – Standard staff' }, employeeId: 'SYN-001' });
    expect(body.employees.find((employee) => employee.userId === 'syn-user-02').state).toBe('unassigned');
    expect(JSON.stringify(body)).not.toMatch(/TEST-TIN|PEN0000|500000/);
  });

  test('a template edit marks assigned employees for review until saved again', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await assignFixtureA(template.id);
    expect((await call('PUT', `/pay-templates/${template.id}`, { body: { expectedVersion: 1, name: 'Renamed' } })).status).toBe(200);
    const employee = await call('GET', '/pay-setup/employees/syn-user-01');
    expect(employee.body).toMatchObject({ state: 'review', checkedAgainstVersion: 1, template: { version: 2 } });
    const resaved = await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 1 } });
    expect(resaved.body).toMatchObject({ action: 'update', state: 'ready', assignment: { version: 2 } });
  });

  test('organization scoping: another organization sees 404 for employees and templates, and writes nothing', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await call('GET', '/pay-setup/employees/syn-user-01', { user: 'hrB' })).status).toBe(404);
    expect((await call('GET', '/pay-setup/employees', { user: 'hrB' })).body.employees).toEqual([]);
    // Org B's employee, org A's template.
    await seedEmployees(ORG_B, [SYNTHETIC[1]]);
    const crossTemplate = await call('PUT', '/pay-setup/employees/syn-user-02', { user: 'hrB', body: { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 } });
    expect(crossTemplate.status).toBe(404);
    expect(crossTemplate.body.code).toBe('PAY_TEMPLATE_NOT_FOUND');
    expect(await PayTemplateAssignmentGuard.countDocuments({ organizationId: ORG_B })).toBe(0);
    // Org A cannot touch org B's employee either (same userId exists in both orgs).
    const templateB = await createTemplate('hrB');
    expect((await call('PUT', '/pay-setup/employees/syn-user-02', { user: 'hrA', body: { templateId: templateB.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 } })).status).toBe(404);
    expect((await profileOf('syn-user-02', ORG_B)).payTemplate).toBeUndefined();
    expect((await call('POST', '/pay-setup/employees/syn-user-01/preview', { user: 'hrB', body: {} })).status).toBe(404);
    expect((await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}`, { user: 'hrB' })).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Bulk
// ---------------------------------------------------------------------------

describe('pay setup on a replica set: bulk assign and unassign', () => {
  test('bulk assign is all or nothing, then moves everyone and keeps their inputs', async () => {
    await seedEmployees();
    const first = await createTemplate('hrA', 'First');
    const second = await createTemplate('hrA', 'Second');
    await assignFixtureA(first.id);
    const refused = await call('POST', '/pay-setup/bulk-assign', { body: { templateId: second.id, userIds: ['syn-user-01', 'syn-user-02', 'nobody'] } });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('PAY_SETUP_BULK_INVALID');
    expect(refused.body.employees.map((employee) => employee.userId).sort()).toEqual(['nobody', 'syn-user-02']);
    expect(String((await profileOf('syn-user-01')).payTemplate.templateId)).toBe(first.id); // nobody moved

    const moved = await call('POST', '/pay-setup/bulk-assign', { body: { templateId: second.id, userIds: ['syn-user-01'] } });
    expect(moved.body.summary).toMatchObject({ total: 1, assign: 1 });
    const stored = await profileOf('syn-user-01');
    expect(String(stored.payTemplate.templateId)).toBe(second.id);
    expect(stored.payInputs).toEqual(FIXTURE_A_INPUTS);

    const unassigned = await call('POST', '/pay-setup/bulk-unassign', { body: { userIds: ['syn-user-01', 'syn-user-02'] } });
    expect(unassigned.body.summary).toMatchObject({ unassign: 1, unchanged: 1 });
    expect((await profileOf('syn-user-01')).payTemplate).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------

async function preview(csv, user = 'hrA') {
  return call('POST', '/pay-setup/import/preview', { user, csv });
}
async function commit(csv, planHash, user = 'hrA') {
  return call('POST', `/pay-setup/import/commit?planHash=${planHash}`, { user, csv });
}

describe('pay setup on a replica set: CSV import', () => {
  test('10 synthetic employees are assigned the Nigeria starter via CSV; fixture A previews exactly', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const previewed = await preview(FIXTURE_CSV);
    expect(previewed.status).toBe(200);
    expect(previewed.body).toMatchObject({ canCommit: true, summary: { total: 10, assign: 10, invalid: 0 } });
    expect(previewed.body.rows.map((row) => row.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // Preview writes nothing.
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(0);

    const committed = await commit(FIXTURE_CSV, previewed.body.planHash);
    expect(committed.status).toBe(200);
    expect(committed.body.summary).toMatchObject({ total: 10, assign: 10 });
    const list = (await call('GET', '/pay-setup/employees')).body.employees;
    expect(list).toHaveLength(10);
    expect(list.every((employee) => employee.template?.id === template.id && employee.state === 'ready')).toBe(true);
    expect((await call('GET', `/pay-templates/${template.id}`)).body.template.employeesAssigned).toBe(10);

    // Thousands separators were normalised; opening YTD stored for the joiner.
    expect((await profileOf('syn-user-05')).payInputs.basic).toBe('1200000.00');
    expect((await profileOf('syn-user-10')).openingYtd).toEqual({ taxYear: 2026, periods: 6, taxable: '5325000.00', tax: '853500.00' });

    // Fixture A (spec 6.1), to the kobo.
    const a = await call('POST', '/pay-setup/employees/syn-user-01/preview', { body: { period: { year: 2026, month: 1 } } });
    expect(a.body.valid).toBe(true);
    expect(a.body.totals).toMatchObject({ gross: '1000000.00', tax: '142250.00', net: '765250.00', employerCost: '1120000.00' });
    expect(a.body.lines.find((line) => line.code === 'paye').amount).toBe('142250.00');
    // Default period: the first month of the current tax year.
    const defaulted = await call('POST', '/pay-setup/employees/syn-user-01/preview', { body: {} });
    expect(defaulted.body.period.month).toBe(1);
    // Fixtures C and D.
    const c = await call('POST', '/pay-setup/employees/syn-user-02/preview', { body: { period: { year: 2026, month: 1 } } });
    expect(c.body.totals).toMatchObject({ tax: '3425.00', net: '86075.00' });
    const d = await call('POST', '/pay-setup/employees/syn-user-03/preview', { body: { period: { year: 2026, month: 1 } } });
    expect(d.body.totals).toMatchObject({ tax: '0.00', net: '62650.00' });
    // Fixture E: July joiner with opening YTD from a previous employer.
    const e = await call('POST', '/pay-setup/employees/syn-user-10/preview', { body: { period: { year: 2026, month: 7 } } });
    expect(e.body.totals.tax).toBe('142250.00');
  });

  test('re-importing the same file is idempotent: every row unchanged, nothing written', async () => {
    await seedEmployees();
    await createTemplate();
    const first = await preview(FIXTURE_CSV);
    await commit(FIXTURE_CSV, first.body.planHash);
    const revisions = (await PayrollProfile.find({ organizationId: ORG_A }).lean()).map((profile) => [profile.userId, profile.paySetupRevision]);

    const again = await preview(FIXTURE_CSV);
    expect(again.body.summary).toMatchObject({ unchanged: 10, assign: 0, update: 0 });
    const recommitted = await commit(FIXTURE_CSV, again.body.planHash);
    expect(recommitted.status).toBe(200);
    expect(recommitted.body.summary.unchanged).toBe(10);
    expect((await PayrollProfile.find({ organizationId: ORG_A }).lean()).map((profile) => [profile.userId, profile.paySetupRevision])).toEqual(revisions);
  });

  test('the downloaded file (sensitive values left blank) re-imports without erasing them', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const first = await preview(FIXTURE_CSV);
    await commit(FIXTURE_CSV, first.body.planHash);
    const download = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=assigned`);
    expect(download.status).toBe(200);
    expect(download.text).not.toMatch(/TEST-TIN|PEN0000/);
    expect(download.text).toContain('500000.00');
    const again = await preview(download.text);
    expect(again.body.summary).toMatchObject({ total: 10, unchanged: 10 });
    expect((await profileOf('syn-user-01')).payInputs.tax_id).toBe('TEST-TIN-0001');
  });

  test('all or nothing: one bad row blocks the whole file, with row-numbered errors', async () => {
    await seedEmployees();
    await createTemplate();
    const lines = FIXTURE_CSV.trim().split(/\r?\n/);
    lines[4] = lines[4].replace(',350000.00,', ',three hundred,'); // SYN-004, spreadsheet row 5
    lines[7] = lines[7].replace('SYN-007', 'SYN-404'); // row 8: unknown employee
    lines.push(lines[1]); // row 12: SYN-001 again
    const bad = `${lines.join('\r\n')}\r\n`;
    const previewed = await preview(bad);
    expect(previewed.body.canCommit).toBe(false);
    const errorsByRow = Object.fromEntries(previewed.body.rows.filter((row) => row.errors.length).map((row) => [row.row, row.errors.map((error) => `${error.column}:${error.code}`)]));
    expect(errorsByRow).toEqual({
      2: ['employee_id:DUPLICATE_EMPLOYEE'],
      5: ['basic:INVALID_MONEY'],
      8: ['employee_id:UNKNOWN_EMPLOYEE'],
      12: ['employee_id:DUPLICATE_EMPLOYEE'],
    });
    const refused = await commit(bad, previewed.body.planHash);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'PAY_IMPORT_INVALID' });
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(0);
  });

  test('a commit that no longer matches the preview is a 409 and writes nothing', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const previewed = await preview(FIXTURE_CSV);
    // Someone gives SYN-001 a different salary between preview and commit.
    await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, basic: '600000.00' } });
    const stale = await commit(FIXTURE_CSV, previewed.body.planHash);
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('PAY_IMPORT_STALE');
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(1);
    expect((await commit(FIXTURE_CSV, 'f'.repeat(64))).status).toBe(409);
    expect((await commit(FIXTURE_CSV, 'not-a-hash')).status).toBe(400);
  });

  test('file-level problems: unknown or run-scope columns, unknown template, other organization', async () => {
    await seedEmployees();
    await createTemplate();
    const unknownColumn = await preview('employee_id,template,salary\nSYN-001,Nigeria – Standard staff,1\n');
    expect(unknownColumn).toMatchObject({ status: 400, body: { code: 'CSV_UNKNOWN_COLUMNS', columns: ['salary'] } });
    const runColumn = await preview('employee_id,template,bonus\nSYN-001,Nigeria – Standard staff,1\n');
    expect(runColumn.body.error).toMatch(/each payroll run/);
    const unknownTemplate = await preview('employee_id,template\nSYN-001,No Such Template\n');
    expect(unknownTemplate.body.rows[0].errors[0]).toMatchObject({ column: 'template', code: 'UNKNOWN_TEMPLATE' });
    // Org B has no employees and no templates: org A's names mean nothing there.
    const otherOrg = await preview(FIXTURE_CSV, 'hrB');
    expect(otherOrg.status).toBe(200);
    expect(otherOrg.body.summary.invalid).toBe(10);
    expect(otherOrg.body.rows[0].errors.map((error) => error.code).sort()).toEqual(['UNKNOWN_EMPLOYEE', 'UNKNOWN_TEMPLATE']);
    // An employee ID and an email that belong to different employees.
    const mismatch = await preview('employee_id,email,template\nSYN-001,bayo.sample@example.test,Nigeria – Standard staff\n');
    expect(mismatch.body.rows[0].errors[0]).toMatchObject({ column: 'email', code: 'EMPLOYEE_MISMATCH' });
    // Email alone is enough when the employee ID cell is blank.
    const byEmail = await preview('employee_id,email,template\n,ada.fixture@example.test,Nigeria – Standard staff\n');
    expect(byEmail.body.rows[0].employee.userId).toBe('syn-user-01');
  });

  test('the error report is safe to open in a spreadsheet', async () => {
    await seedEmployees();
    await createTemplate();
    const hostile = 'employee_id,template,basic\n"=HYPERLINK(""http://example.test"")",Nigeria – Standard staff,@SUM(1)\n-1+2,Nigeria – Standard staff,1\n';
    const report = await call('POST', '/pay-setup/import/errors', { csv: hostile });
    expect(report.status).toBe(200);
    const lines = report.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('row,employee,column,problem');
    for (const line of lines.slice(1)) {
      for (const cell of line.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((part) => part.replace(/,$/, '').replace(/^"|"$/g, ''))) {
        expect(cell).not.toMatch(/^[=+\-@\t\r]/);
      }
    }
    expect(report.text).toContain("'=HYPERLINK");
    expect(report.text).toContain("'-1+2");
    expect(lines.length).toBeGreaterThanOrEqual(3);
  });
});

// ---------------------------------------------------------------------------
// The phase 2 write deadline (a frozen database)
// ---------------------------------------------------------------------------

describe('pay setup on a replica set: a database that stops answering', () => {
  const LIMIT_MS = 1500;
  const BLOCK_MS = 4000;
  let previousBufferTimeout;
  const freeze = (command, mode = { times: 1 }) => mongoose.connection.db.admin().command({
    configureFailPoint: 'failCommand',
    mode,
    data: { failCommands: [command], blockConnection: true, blockTimeMS: BLOCK_MS },
  });
  const thaw = () => mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
  const settle = () => new Promise((resolve) => { setTimeout(resolve, BLOCK_MS + 1500); });

  beforeEach(() => {
    previousBufferTimeout = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', LIMIT_MS);
  });
  afterEach(async () => {
    mongoose.set('bufferTimeoutMS', previousBufferTimeout);
    await thaw();
  });

  test('frozen mid-assignment (the profile write): 503 "not saved" in time, and nothing commits after', async () => {
    await seedEmployees();
    const template = await createTemplate();
    // Updates: the guard touch in the transaction (1), then the profile (2).
    await freeze('update', { skip: 1 });
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('PAY_TEMPLATE_UNAVAILABLE');
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await thaw();
    await settle();
    const stored = await profileOf('syn-user-01');
    expect(stored.payTemplate).toBeUndefined();
    expect(stored.paySetupRevision || 0).toBe(0);
    expect((await assignFixtureA(template.id)).status).toBe(200); // and it works afterwards
  });

  test('frozen mid-import (the bulk write): 503 "nothing was imported", and nothing commits after', async () => {
    await seedEmployees();
    await createTemplate();
    const previewed = await preview(FIXTURE_CSV);
    await freeze('update', { skip: 1 }); // the guard touch, then the profiles bulk write
    const response = await commit(FIXTURE_CSV, previewed.body.planHash);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/nothing was imported/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await thaw();
    await settle();
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(0);
  });

  test('frozen before any write (the template read): 503 "not saved", nothing stored', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await freeze('find');
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    await thaw();
    await settle();
    expect((await profileOf('syn-user-01')).payTemplate).toBeUndefined();
  });

  test('frozen after the commit was sent: 503 in time, and it says the outcome is unconfirmed', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await freeze('commitTransaction');
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/could not confirm/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
  });
});

// ---------------------------------------------------------------------------
// Review item N2: assignment vs template delete
// ---------------------------------------------------------------------------

describe('N2: a template delete and an assignment can never both commit', () => {
  const ROUNDS = Number(process.env.PAY_SETUP_RACE_ROUNDS || 40);
  const actor = { userId: 'hr-a', organizationId: ORG_A };
  const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  }

  async function freshRound(index) {
    const template = await payTemplateService.create(ORG_A, { starter: 'ng-standard', name: `Race ${index}` }, actor);
    const userId = `race-user-${index}`;
    await PayrollProfile.create({
      userId, organizationId: ORG_A, basicSalary: 0,
      employeeInfo: { name: `Race Employee ${index}`, employeeId: `RACE-${index}`, email: `race${index}@example.test`, dateOfJoining: new Date('2024-01-01') },
    });
    return { template, userId };
  }

  const assignVariants = {
    single: ({ template, userId }) => paySetupService.saveEmployee(ORG_A, userId, { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 }, actor),
    bulk: async ({ template, userId }) => {
      await PayrollProfile.updateOne({ userId, organizationId: ORG_A }, { $set: { payInputs: FIXTURE_A_INPUTS } });
      return paySetupService.bulkAssign(ORG_A, { templateId: template.id, userIds: [userId] }, actor);
    },
    import: async ({ template, index }) => {
      const header = 'employee_id,template,basic,housing,transport,state_of_residence';
      const csv = `${header}\nRACE-${index},${template.name},500000.00,300000.00,200000.00,LA\n`;
      const planned = await paySetupService.importPreview(ORG_A, csv);
      return paySetupService.importCommit(ORG_A, csv, { planHash: planned.planHash }, actor);
    },
  };

  /** The invariant: never a deleted template with an employee still on it, and outcomes agree with the data. */
  async function outcome({ template, userId }, assign, remove) {
    const exists = Boolean(await PayTemplate.exists({ _id: template.id }));
    const profile = await PayrollProfile.findOne({ userId, organizationId: ORG_A }).lean();
    const assigned = String(profile.payTemplate?.templateId || '') === template.id;
    const deleted = remove.status === 'fulfilled' && remove.value.action === 'deleted';
    const assignedOk = assign.status === 'fulfilled';
    const problems = [];
    if (!exists && assigned) problems.push('employee assigned to a deleted template');
    if (deleted && assignedOk) problems.push('both the delete and the assignment reported success');
    if (deleted && exists) problems.push('delete reported success but the template exists');
    if (assignedOk && !assigned) problems.push('assignment reported success but is not stored');
    if (remove.status === 'rejected' && !['PAY_TEMPLATE_ASSIGNED'].includes(remove.reason?.code)) problems.push(`delete failed unexpectedly: ${remove.reason?.code || remove.reason}`);
    if (assign.status === 'rejected' && !['PAY_TEMPLATE_NOT_FOUND', 'PAY_IMPORT_INVALID', 'PAY_IMPORT_STALE'].includes(assign.reason?.code)) problems.push(`assignment failed unexpectedly: ${assign.reason?.code || assign.reason}`);
    return { problems, deleted, assignedOk, exists, assigned };
  }

  /**
   * Forced interleaving. `first` runs until it is inside its transaction with
   * every read done, right before commit, and is held there. Then `second`
   * starts and the hold is released once `second` has hit the guard (or has
   * finished, which is the broken case the control test shows).
   */
  async function interleave({ first, guarded = true, variant = 'single' }) {
    const round = await freshRound(`${first}-${variant}-${guarded}-${Math.random().toString(16).slice(2, 8)}`);
    round.index = round.userId.replace('race-user-', '');
    const hold = deferred();
    const reachedHold = deferred();
    const secondHitGuard = deferred();
    const originalTouch = PayTemplateAssignmentGuard.touch.bind(PayTemplateAssignmentGuard);
    const secondKind = first === 'delete' ? 'assign' : 'delete';
    const second = { touches: 0, conflicts: 0 };
    jest.spyOn(PayTemplateAssignmentGuard, 'touch').mockImplementation(async (args, session) => {
      const isSecond = secondKind === 'delete' ? args.kind === 'delete' : args.kind !== 'delete';
      if (isSecond) second.touches += 1;
      if (!guarded) {
        if (isSecond) secondHitGuard.resolve();
        return { acknowledged: true }; // the control: no guard write at all
      }
      try {
        return await originalTouch(args, session);
      } catch (error) {
        // Only a real write conflict on the guard counts as meeting it.
        if (isSecond && (error?.code === 112 || error?.code === 11000 || error?.codeName === 'WriteConflict')) {
          second.conflicts += 1;
          secondHitGuard.resolve();
        }
        throw error;
      }
    });
    // Hold points: the delete right after it removed the template (before its
    // commit); an assignment right before its profile write.
    if (first === 'delete') {
      const originalPurge = PayTemplateVersion.purgeForHardDeletedTemplate.bind(PayTemplateVersion);
      jest.spyOn(PayTemplateVersion, 'purgeForHardDeletedTemplate').mockImplementation(async (...args) => {
        reachedHold.resolve();
        await hold.promise;
        return originalPurge(...args);
      });
    } else {
      for (const method of ['updateOne', 'bulkWrite']) {
        const original = PayrollProfile[method].bind(PayrollProfile);
        jest.spyOn(PayrollProfile, method).mockImplementation((...args) => {
          const options = args[method === 'updateOne' ? 2 : 1];
          if (!options?.session) return original(...args);
          reachedHold.resolve();
          return hold.promise.then(() => original(...args));
        });
      }
    }

    const runAssign = () => assignVariants[variant]({ ...round, index: round.index });
    const runDelete = () => payTemplateService.remove(ORG_A, round.template.id, actor);
    const firstRun = (first === 'delete' ? runDelete : runAssign)();
    const firstSettled = firstRun.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
    await reachedHold.promise;
    const secondRun = (first === 'delete' ? runAssign : runDelete)();
    const secondSettled = secondRun.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
    // Release once the second has met the guard, or has finished (no guard to meet).
    const releasedBy = await Promise.race([
      secondHitGuard.promise.then(() => 'guard'),
      secondSettled.then(() => 'settled'),
      delay(8000).then(() => 'timeout'),
    ]);
    if (!guarded) await Promise.race([secondSettled, delay(8000)]);
    hold.resolve();
    const [a, b] = await Promise.all([firstSettled, secondSettled]);
    jest.restoreAllMocks();
    const [assign, remove] = first === 'delete' ? [b, a] : [a, b];
    return { ...(await outcome(round, assign, remove)), releasedBy, second };
  }

  /** Review test gap 2: the second really met the guard (a write conflict), then retried. */
  function expectMetTheGuard(result, { retouched = true } = {}) {
    expect(result.releasedBy).toBe('guard');
    expect(result.second.conflicts).toBeGreaterThanOrEqual(1);
    // It retried: touched the guard again (an import retry that finds its
    // template gone has nothing left to touch, so it is checked by outcome only).
    if (retouched) expect(result.second.touches).toBeGreaterThanOrEqual(2);
  }

  test.each(['single', 'bulk', 'import'])('delete first, %s assignment second: the assignment retries and finds the template gone', async (variant) => {
    const result = await interleave({ first: 'delete', variant });
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ deleted: true, assignedOk: false, exists: false, assigned: false });
    expectMetTheGuard(result, { retouched: variant !== 'import' });
  });

  test.each(['single', 'bulk', 'import'])('%s assignment first, delete second: the delete retries, counts the employee and refuses', async (variant) => {
    const result = await interleave({ first: 'assign', variant });
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ deleted: false, assignedOk: true, exists: true, assigned: true });
    expectMetTheGuard(result);
  });

  test('control: without the guard write, the same interleavings DO leave an employee on a deleted template', async () => {
    const deleteFirst = await interleave({ first: 'delete', guarded: false });
    const assignFirst = await interleave({ first: 'assign', guarded: false });
    expect(deleteFirst.problems).toContain('employee assigned to a deleted template');
    expect(assignFirst.problems).toContain('employee assigned to a deleted template');
  });

  test(`free-running races, both start orders, ${ROUNDS} rounds: 0 inconsistent outcomes`, async () => {
    const variants = Object.keys(assignVariants);
    const tally = { rounds: 0, inconsistent: 0, deleteWon: 0, assignWon: 0, details: [] };
    for (let index = 0; index < ROUNDS; index += 1) {
      const round = await freshRound(`free-${index}`);
      const variant = variants[index % variants.length];
      const assignFirst = index % 2 === 0;
      const jitter = Math.floor(Math.random() * 6);
      const runAssign = async () => { if (!assignFirst) await delay(jitter); return assignVariants[variant]({ ...round, index: `free-${index}` }); };
      const runDelete = async () => { if (assignFirst) await delay(jitter); return payTemplateService.remove(ORG_A, round.template.id, actor); };
      const [assign, remove] = await Promise.allSettled([runAssign(), runDelete()]);
      const result = await outcome(round, assign, remove);
      tally.rounds += 1;
      if (result.problems.length > 0) {
        tally.inconsistent += 1;
        tally.details.push({ index, variant, problems: result.problems });
      }
      if (result.deleted) tally.deleteWon += 1;
      if (result.assignedOk) tally.assignWon += 1;
    }
    console.log('[N2 race]', JSON.stringify({ ...tally, details: tally.details.slice(0, 5) }));
    expect(tally.details).toEqual([]);
    expect(tally.inconsistent).toBe(0);
    expect(tally.rounds).toBe(ROUNDS);
  });
});

// ---------------------------------------------------------------------------
// Phase 3 review (da5a1a36): fixes S1-S6, N-1, N-2, N-4, N-7, N-8
// ---------------------------------------------------------------------------

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const ACTOR = { userId: 'hr-a', organizationId: ORG_A };

/** The starter plus a plain text input and a number input (non-sensitive), for round trips. */
async function createTemplateWithTextAndNumber(name = 'Round trip') {
  const created = await createTemplate('hrA', name);
  const full = (await call('GET', `/pay-templates/${created.id}`)).body.template;
  const inputs = [
    ...full.inputs,
    { key: 'phone_ref', label: 'Phone reference', type: 'text', scope: 'employee', required: false, sensitive: false },
    { key: 'adjust_count', label: 'Adjustment count', type: 'number', scope: 'employee', required: false, sensitive: false },
  ];
  const updated = await call('PUT', `/pay-templates/${created.id}`, { body: { inputs, expectedVersion: full.version } });
  expect(updated.status).toBe(200);
  return updated.body.template;
}

/** A small template with only a basic salary input. */
async function createBasicOnlyTemplate(name = 'Basic only') {
  return payTemplateService.create(ORG_A, {
    name,
    countryCode: 'NG',
    currency: 'NGN',
    payFrequency: 'monthly',
    taxYear: { startMonth: 1 },
    inputs: [{ key: 'basic', label: 'Basic salary', type: 'money', scope: 'employee', required: true, sensitive: false }],
    components: [{ code: 'basic', name: 'Basic salary', kind: 'earning', formula: 'basic', taxable: true, showOnPayslip: true, rounding: { unit: 0.01, mode: 'half_up' }, sortOrder: 10, active: true }],
  }, ACTOR);
}

describe('review S2-S6: CSV round trip, Excel files, reassignment, large organizations', () => {
  test('S3: download -> re-import changes nothing, with +phone-like text and a negative number', async () => {
    await seedEmployees();
    const template = await createTemplateWithTextAndNumber();
    const saved = await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, phone_ref: '+2348012345678', adjust_count: '-5' } });
    expect(saved.status).toBe(200);
    const file = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=assigned`);
    expect(file.status).toBe(200);
    expect(file.text).toContain("'+2348012345678"); // still guarded for the spreadsheet
    expect(file.text).toContain("'-5");
    const previewed = await preview(file.text);
    expect(previewed.status).toBe(200);
    expect(previewed.body.summary).toMatchObject({ total: 1, unchanged: 1, invalid: 0, update: 0 });
    const stored = await profileOf('syn-user-01');
    expect(stored.payInputs.phone_ref).toBe('+2348012345678');
    expect(stored.payInputs.adjust_count).toBe(-5);
  });

  test('S2: a file re-saved by Excel (en-dash mangled) still imports by its template_id', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const file = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=none`);
    const header = file.text.replace(/^﻿/, '').split('\r\n')[0];
    expect(header.split(',')).toContain('template_id');
    // What a browser decoding a Windows-1252 file as UTF-8 would hand over: U+FFFD for the dash.
    const mangled = 'Nigeria � Standard staff';
    const columns = header.split(',');
    const row = columns.map((column) => ({
      employee_id: 'SYN-001', template: mangled, template_id: template.id, basic: '500000.00', housing: '300000.00',
      transport: '200000.00', state_of_residence: 'LA',
    }[column] ?? '')).join(',');
    const previewed = await preview(`${header}\n${row}\n`);
    expect(previewed.body.summary).toMatchObject({ assign: 1, invalid: 0 });
    // Without the id, the mangled name is a row error naming the template column.
    const byName = await preview(`employee_id,template,basic,housing,transport,state_of_residence\nSYN-001,${mangled},500000.00,300000.00,200000.00,LA\n`);
    expect(byName.body.rows[0].errors[0]).toMatchObject({ column: 'template', code: 'UNKNOWN_TEMPLATE' });
    // An unknown id is named as such.
    const wrongId = await preview(`employee_id,template_id,basic,housing,transport,state_of_residence\nSYN-001,${'0'.repeat(24)},1,1,1,LA\n`);
    expect(wrongId.body.rows[0].errors[0]).toMatchObject({ column: 'template_id', code: 'UNKNOWN_TEMPLATE' });
  });

  test('S5: rows of only commas at the end (Excel) do not block the import', async () => {
    await seedEmployees();
    await createTemplate();
    const withBlankRows = `${FIXTURE_CSV}${',,,,,,,,,,,,,,,,,,\r\n'.repeat(3)},\r\n`;
    const previewed = await preview(withBlankRows);
    expect(previewed.body.summary).toMatchObject({ total: 10, invalid: 0 });
    expect((await commit(withBlankRows, previewed.body.planHash)).status).toBe(200);
  });

  test('S4: A -> B -> A keeps every input, single and bulk', async () => {
    await seedEmployees();
    const templateA = await createTemplate();
    const templateB = await createBasicOnlyTemplate();
    expect((await assignFixtureA(templateA.id)).status).toBe(200);
    const toB = await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: String(templateB._id || templateB.id), payInputs: { basic: '450000.00' }, expectedRevision: 1 } });
    expect(toB.status).toBe(200);
    expect(toB.body.state).toBe('ready');
    let stored = await profileOf('syn-user-01');
    expect(stored.payInputs).toMatchObject({ ...FIXTURE_A_INPUTS, basic: '450000.00' }); // A's other inputs kept
    const backToA = await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: templateA.id, expectedRevision: 2 } });
    expect(backToA.status).toBe(200);
    expect(backToA.body.state).toBe('ready');
    stored = await profileOf('syn-user-01');
    expect(stored.payInputs).toMatchObject({ ...FIXTURE_A_INPUTS, basic: '450000.00' });

    // Bulk: the same, both ways.
    const bulkToB = await call('POST', '/pay-setup/bulk-assign', { body: { templateId: String(templateB._id || templateB.id), userIds: ['syn-user-01'] } });
    expect(bulkToB.status).toBe(200);
    const bulkToA = await call('POST', '/pay-setup/bulk-assign', { body: { templateId: templateA.id, userIds: ['syn-user-01'] } });
    expect(bulkToA.status).toBe(200);
    expect(bulkToA.body.summary).toMatchObject({ assign: 1, invalid: 0 });
    expect((await call('GET', '/pay-setup/employees/syn-user-01')).body.state).toBe('ready');
    // The preview of B ignores A's inputs (the engine sees only the template's own).
    const onB = await call('POST', '/pay-setup/employees/syn-user-01/preview', { body: { templateId: String(templateB._id || templateB.id) } });
    expect(onB.status).toBe(200);
  });

  test('S6: the unassigned and assigned files filter before the 1,000-row limit, and say when capped', async () => {
    const template = await createTemplate();
    const templateId = new mongoose.Types.ObjectId(template.id);
    const many = [];
    for (let index = 0; index < 1060; index += 1) {
      many.push({
        userId: `bulk-${index}`, organizationId: ORG_A, basicSalary: 0, status: 'active',
        employeeInfo: { name: `Assigned ${String(index).padStart(4, '0')}`, employeeId: `BULK-${index}`, email: `bulk${index}@example.test` },
        payTemplate: { templateId, version: 1, assignedAt: new Date() },
      });
    }
    for (let index = 0; index < 40; index += 1) {
      many.push({
        userId: `late-${index}`, organizationId: ORG_A, basicSalary: 0, status: 'active',
        employeeInfo: { name: `Zed Unassigned ${String(index).padStart(2, '0')}`, employeeId: `LATE-${index}`, email: `late${index}@example.test` },
      });
    }
    await PayrollProfile.insertMany(many);
    const lines = (text) => text.replace(/^﻿/, '').trim().split('\r\n').length - 1;
    const unassigned = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=unassigned`);
    expect(lines(unassigned.text)).toBe(40); // every one of them, though they sort after 1,060 others
    expect(unassigned.headers.get('x-pay-setup-rows-capped')).toBeNull();
    const assigned = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=assigned`);
    expect(lines(assigned.text)).toBe(1000);
    expect(assigned.headers.get('x-pay-setup-rows-capped')).toBe('1000');
    expect(assigned.text).not.toContain('Zed Unassigned');
    expect(assigned.headers.get('cache-control')).toBe('no-store');
  });

  test('N-7: someone on an archived template can still have their inputs corrected; nobody new can be given it', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    await PayrollProfile.updateOne({ userId: 'syn-user-01', organizationId: ORG_A }, { $unset: { payTemplate: '' } });
    await Payslip.collection.insertOne({ organizationId: ORG_A, templateRef: { templateId: new mongoose.Types.ObjectId(template.id) }, status: 'approved' });
    expect((await call('DELETE', `/pay-templates/${template.id}`)).body.action).toBe('archived');
    await PayrollProfile.updateOne({ userId: 'syn-user-01', organizationId: ORG_A }, { $set: { 'payTemplate.templateId': new mongoose.Types.ObjectId(template.id), 'payTemplate.version': 1 } });
    const revision = (await profileOf('syn-user-01')).paySetupRevision;
    const corrected = await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: template.id, payInputs: { ...FIXTURE_A_INPUTS, basic: '510000.00' }, expectedRevision: revision } });
    expect(corrected.status).toBe(200);
    const someoneNew = await call('PUT', '/pay-setup/employees/syn-user-02', { body: { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 } });
    expect(someoneNew.status).toBe(400);
    expect(someoneNew.body.fieldErrors[0].code).toBe('PAY_TEMPLATE_ARCHIVED');
  });

  test('N-4: an HR edit to an employee after the preview makes the import stale', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const previewed = await preview(FIXTURE_CSV);
    // Another HR user assigns row 1's employee the same template meanwhile.
    expect((await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, basic: '1.00' } })).status).toBe(200);
    const committed = await commit(FIXTURE_CSV, previewed.body.planHash);
    expect(committed.status).toBe(409);
    expect(committed.body.code).toBe('PAY_IMPORT_STALE');
    expect((await profileOf('syn-user-01')).payInputs.basic).toBe('1.00');
  });

  test('N-11: pay setup answers are never cached', async () => {
    await seedEmployees();
    for (const route of ['/pay-setup/employees', '/pay-setup/employees/syn-user-01']) {
      expect((await call('GET', route)).headers.get('cache-control')).toBe('no-store');
    }
  });
});

describe('review N-8: an archive and an assignment can never both commit', () => {
  function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  }
  const settle = (promise) => promise.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));

  async function lockedTemplate() {
    await seedEmployees();
    const template = await createTemplate();
    await Payslip.collection.insertOne({ organizationId: ORG_A, templateRef: { templateId: new mongoose.Types.ObjectId(template.id) }, status: 'approved' });
    return template;
  }

  test('assignment first (held before its write): the archive meets the guard, retries, sees the employee and refuses', async () => {
    const template = await lockedTemplate();
    const hold = deferred();
    const reachedHold = deferred();
    const archiveHitGuard = deferred();
    const original = PayrollProfile.updateOne.bind(PayrollProfile);
    jest.spyOn(PayrollProfile, 'updateOne').mockImplementation((...args) => {
      if (!args[2]?.session) return original(...args);
      reachedHold.resolve();
      return hold.promise.then(() => original(...args));
    });
    const originalTouch = PayTemplateAssignmentGuard.touch.bind(PayTemplateAssignmentGuard);
    jest.spyOn(PayTemplateAssignmentGuard, 'touch').mockImplementation(async (args, session) => {
      try { return await originalTouch(args, session); } catch (error) {
        if (args.kind === 'archive' && error?.code === 112) archiveHitGuard.resolve();
        throw error;
      }
    });
    const assigning = settle(paySetupService.saveEmployee(ORG_A, 'syn-user-01', { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 }, ACTOR));
    await reachedHold.promise;
    const archiving = settle(payTemplateService.remove(ORG_A, template.id, ACTOR));
    const releasedBy = await Promise.race([archiveHitGuard.promise.then(() => 'guard'), wait(8000).then(() => 'timeout')]);
    hold.resolve();
    const [assign, archive] = await Promise.all([assigning, archiving]);
    jest.restoreAllMocks();
    expect(releasedBy).toBe('guard');
    expect(assign.status).toBe('fulfilled');
    expect(archive.status).toBe('rejected');
    expect(archive.reason.code).toBe('PAY_TEMPLATE_ASSIGNED');
    expect((await PayTemplate.findById(template.id).lean()).status).toBe('active');
    expect(String((await profileOf('syn-user-01')).payTemplate.templateId)).toBe(template.id);
  });

  test('archive first (held after its guard write): the assignment meets the guard, retries and is refused', async () => {
    const template = await lockedTemplate();
    const hold = deferred();
    const reachedHold = deferred();
    const assignHitGuard = deferred();
    const originalTouch = PayTemplateAssignmentGuard.touch.bind(PayTemplateAssignmentGuard);
    jest.spyOn(PayTemplateAssignmentGuard, 'touch').mockImplementation(async (args, session) => {
      if (args.kind === 'archive') {
        const result = await originalTouch(args, session);
        reachedHold.resolve();
        await hold.promise;
        return result;
      }
      try { return await originalTouch(args, session); } catch (error) {
        if (error?.code === 112) assignHitGuard.resolve();
        throw error;
      }
    });
    const archiving = settle(payTemplateService.remove(ORG_A, template.id, ACTOR));
    await reachedHold.promise;
    const assigning = settle(paySetupService.saveEmployee(ORG_A, 'syn-user-01', { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 }, ACTOR));
    const releasedBy = await Promise.race([assignHitGuard.promise.then(() => 'guard'), wait(8000).then(() => 'timeout')]);
    hold.resolve();
    const [archive, assign] = await Promise.all([archiving, assigning]);
    jest.restoreAllMocks();
    expect(releasedBy).toBe('guard');
    expect(archive).toMatchObject({ status: 'fulfilled', value: { action: 'archived' } });
    expect(assign.status).toBe('rejected');
    expect(assign.reason.fieldErrors[0].code).toBe('PAY_TEMPLATE_ARCHIVED');
    expect((await profileOf('syn-user-01')).payTemplate).toBeUndefined();
  });
});

describe('review S1, N-1, N-2: the write deadline on every pay setup write', () => {
  const LIMIT_MS = 1500;
  const BLOCK_MS = 4000;
  let previousBufferTimeout;
  const freeze = (command, mode = { times: 1 }) => mongoose.connection.db.admin().command({
    configureFailPoint: 'failCommand',
    mode,
    data: { failCommands: [command], blockConnection: true, blockTimeMS: BLOCK_MS },
  });
  const thaw = () => mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
  const settleDb = () => wait(BLOCK_MS + 1500);

  beforeEach(() => {
    previousBufferTimeout = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', LIMIT_MS);
  });
  afterEach(async () => {
    mongoose.set('bufferTimeoutMS', previousBufferTimeout);
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, undefined);
    await thaw();
  });

  test('frozen on the guard write (the first write in the transaction): 503 "not saved", no guard, no change', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await freeze('update');
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await thaw();
    await settleDb();
    expect(await PayTemplateAssignmentGuard.countDocuments({ _id: new mongoose.Types.ObjectId(template.id) })).toBe(0);
    expect((await profileOf('syn-user-01')).payTemplate).toBeUndefined();
  });

  test('frozen opening YTD save: 503 "not saved", and the figures never land', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await freeze('update', { skip: 1 });
    const response = await assignFixtureA(template.id, { openingYtd: { taxYear: 2026, periods: 6, taxable: '5325000.00', tax: '853500.00' } });
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    await thaw();
    await settleDb();
    expect((await profileOf('syn-user-01')).openingYtd).toBeUndefined();
  });

  test('frozen unassign: 503 says the template was not removed (not "nothing was deleted"), and it stays', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    await freeze('update');
    const response = await call('DELETE', '/pay-setup/employees/syn-user-01/template?expectedRevision=1');
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/pay template was not removed/);
    expect(response.body.error).not.toMatch(/deleted/);
    await thaw();
    await settleDb();
    const stored = await profileOf('syn-user-01');
    expect(String(stored.payTemplate.templateId)).toBe(template.id);
    expect(stored.paySetupRevision).toBe(1);
  });

  test('frozen bulk assign and bulk unassign: 503 in time, nobody changes', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await PayrollProfile.updateMany({ organizationId: ORG_A }, { $set: { payInputs: FIXTURE_A_INPUTS } });
    const userIds = SYNTHETIC.slice(0, 3).map((employee) => employee.userId);
    await freeze('update', { skip: 1 }); // the guard touch, then the profiles bulk write
    const assigning = await call('POST', '/pay-setup/bulk-assign', { body: { templateId: template.id, userIds } });
    expect(assigning.status).toBe(503);
    expect(assigning.body.error).toMatch(/nobody was moved/);
    expect(assigning.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await thaw();
    await settleDb();
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(0);

    expect((await call('POST', '/pay-setup/bulk-assign', { body: { templateId: template.id, userIds } })).status).toBe(200);
    await freeze('update');
    const unassigning = await call('POST', '/pay-setup/bulk-unassign', { body: { userIds } });
    expect(unassigning.status).toBe(503);
    expect(unassigning.body.error).toMatch(/pay template was not removed/);
    await thaw();
    await settleDb();
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(3);
  });

  test('S1 standalone: a slow transaction check outlasts the deadline, so nothing is sent and the 503 says "not saved"', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const updates = jest.spyOn(PayrollProfile, 'updateOne');
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, wait(LIMIT_MS + 600).then(() => false));
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await wait(1500); // the answer arrives; the work would carry on without the re-check
    expect(updates).not.toHaveBeenCalled();
    expect((await profileOf('syn-user-01')).payTemplate).toBeUndefined();
  });

  test('S1 standalone: assign, bulk and import still work without transactions', async () => {
    await seedEmployees();
    const template = await createTemplate();
    PayTemplate.setTransactionSupportForTesting(PayTemplate.db, false);
    expect((await assignFixtureA(template.id)).status).toBe(200);
    expect((await call('POST', '/pay-setup/bulk-unassign', { body: { userIds: ['syn-user-01'] } })).status).toBe(200);
    const previewed = await preview(FIXTURE_CSV);
    expect((await commit(FIXTURE_CSV, previewed.body.planHash)).status).toBe(200);
    expect(await PayrollProfile.countDocuments({ 'payTemplate.templateId': { $exists: true } })).toBe(10);
  });

  test('N-2: the database fails before anything is sent: 503 says "not saved", not "could not confirm"', async () => {
    await seedEmployees();
    const template = await createTemplate();
    jest.spyOn(PayTemplate, 'startSessionWithin').mockRejectedValue(Object.assign(new Error('connection closed'), { name: 'MongoNetworkError' }));
    const response = await assignFixtureA(template.id);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.body.error).not.toMatch(/could not confirm/i);
  });

  test.each([
    ['import commit (e332cf61)', 'importCommit', () => commit(FIXTURE_CSV, 'a'.repeat(64)), /nothing was imported/],
    ['unassign', 'unassignEmployee', () => call('DELETE', '/pay-setup/employees/syn-user-01/template?expectedRevision=0'), /pay template was not removed/],
    ['bulk assign', 'bulkAssign', () => call('POST', '/pay-setup/bulk-assign', { body: { templateId: 'x', userIds: ['a'] } }), /nobody was moved/],
    ['save', 'saveEmployee', () => call('PUT', '/pay-setup/employees/syn-user-01', { body: {} }), /your change was not saved/],
  ])('N-1: when the shared timer answers, the %s 503 is worded for that operation', async (_label, method, request, message) => {
    jest.spyOn(paySetupService, method).mockImplementation(() => new Promise(() => {}));
    const response = await request();
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(message);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
  });
});

// ---------------------------------------------------------------------------
// Phase 3 QA round 1 (da5a1a36): F1, F2, F3, F5 and the save-wording nit
// ---------------------------------------------------------------------------

describe('QA round 1: CSV round trip, one parser for preview and save, messages', () => {
  const previewOne = (userId, body) => call('POST', `/pay-setup/employees/${userId}/preview`, { body });

  test('F1: a template called "+ Interns" and an employee id "-RT-1" survive download -> re-import', async () => {
    await seedEmployees(ORG_A, [{ userId: 'syn-rt-1', name: 'Round Trip', email: 'round.trip@example.test', employeeId: '-RT-1', dateOfJoining: '2024-01-15' }]);
    const template = await createTemplate('hrA', '+ Interns');
    const saved = await call('PUT', '/pay-setup/employees/syn-rt-1', { body: { templateId: template.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 } });
    expect(saved.status).toBe(200);
    const file = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=assigned`);
    expect(file.status).toBe(200);
    expect(file.text).toContain("'+ Interns"); // guarded for the spreadsheet
    expect(file.text).toContain("'-RT-1");
    const withId = await preview(file.text);
    expect(withId.body.summary).toMatchObject({ total: 1, unchanged: 1, invalid: 0 });
    // By name alone too (template_id column taken out): the guard quote is stripped, so the name matches.
    const lines = file.text.replace(/^﻿/, '').trim().split('\r\n').map((line) => line.split(','));
    const idColumn = lines[0].indexOf('template_id');
    expect(idColumn).toBeGreaterThan(-1);
    const byName = lines.map((cells) => cells.filter((_cell, index) => index !== idColumn).join(',')).join('\r\n');
    const named = await preview(`${byName}\r\n`);
    expect(named.body.summary).toMatchObject({ total: 1, unchanged: 1, invalid: 0 });
    expect((await profileOf('syn-rt-1')).payInputs.basic).toBe('500000.00');
  });

  test('F2: "1,200,000.00" previews exactly as it saves', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const plain = await previewOne('syn-user-01', { templateId: template.id, payInputs: FIXTURE_A_INPUTS });
    expect(plain.status).toBe(200);
    expect(plain.body.valid).toBe(true);
    const grouped = await previewOne('syn-user-01', { templateId: template.id, payInputs: { ...FIXTURE_A_INPUTS, annual_rent: '1,200,000.00' } });
    expect(grouped.body.errors).toEqual([]);
    expect(grouped.body.totals).toEqual(plain.body.totals);
    const saved = await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, annual_rent: '1,200,000.00' } });
    expect(saved.status).toBe(200);
    expect((await profileOf('syn-user-01')).payInputs.annual_rent).toBe('1200000.00');
  });

  test.each([
    ['3 decimal places', '1200000.005'],
    ['a negative amount', '-5'],
  ])('F3: %s is an error in the preview, with the field label, as save refuses it', async (_name, value) => {
    await seedEmployees();
    const template = await createTemplate();
    const label = template.inputs?.find((input) => input.key === 'annual_rent')?.label
      || (await call('GET', `/pay-templates/${template.id}`)).body.template.inputs.find((input) => input.key === 'annual_rent').label;
    const previewed = await previewOne('syn-user-01', { templateId: template.id, payInputs: { ...FIXTURE_A_INPUTS, annual_rent: value } });
    expect(previewed.status).toBe(200);
    expect(previewed.body.valid).toBe(false);
    expect(previewed.body.totals).toBeNull();
    expect(previewed.body.errors).toHaveLength(1);
    expect(previewed.body.errors[0]).toMatchObject({ code: 'INVALID_MONEY' });
    expect(previewed.body.errors[0].message).toContain(label);
    expect(previewed.body.errors[0].message).not.toContain('"annual_rent"');
    const saved = await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, annual_rent: value } });
    expect(saved.status).toBe(400);
    expect(saved.body.fieldErrors.map((error) => error.code)).toEqual(['INVALID_MONEY']);
  });

  test('F2: a missing required input is named by its label in the preview', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const { basic, ...rest } = FIXTURE_A_INPUTS;
    expect(basic).toBeTruthy();
    const previewed = await previewOne('syn-user-01', { templateId: template.id, payInputs: rest });
    expect(previewed.body.valid).toBe(false);
    expect(previewed.body.errors[0]).toMatchObject({ code: 'REQUIRED' });
    expect(previewed.body.errors[0].message).not.toMatch(/"basic"/);
  });

  test('F5: an unknown template name says the template_id column works too', async () => {
    await seedEmployees();
    await createTemplate();
    const byName = await preview('employee_id,template,basic,housing,transport,state_of_residence\nSYN-001,Nigeria � Standard staff,500000.00,300000.00,200000.00,LA\n');
    expect(byName.body.rows[0].errors[0]).toMatchObject({ column: 'template', code: 'UNKNOWN_TEMPLATE' });
    expect(byName.body.rows[0].errors[0].message).toContain('template_id');
  });

  test('nit: a single pay setup save that could not be confirmed says to reload the employee, not a template', () => {
    const { unavailable } = paySetupService._internal;
    const unknown = unavailable(new Error('stalled'), 'paySetup', { phase: 'unconfirmed' });
    expect(unknown.message).toMatch(/employee’s pay setup/);
    expect(unknown.message).not.toMatch(/Reload the template/);
    expect(unavailable(new Error('stalled'), 'assign', { phase: 'unconfirmed' }).message).toMatch(/employee list/);
    expect(unavailable(new Error('stalled'), 'paySetup', { phase: 'before-write' }).message).toMatch(/not saved/);
  });
});

// ---------------------------------------------------------------------------
// Phase 3 delta review (c6146d14): D1, D2, N-a, N-d, N-h
// ---------------------------------------------------------------------------

describe('delta review: template column vs template_id, guards, archived names, reserved keys', () => {
  /** The downloaded file's header and first data row, as cell arrays (the synthetic values have no commas). */
  async function downloadedRow(templateId) {
    const file = await call('GET', `/pay-setup/import/template.csv?templateId=${templateId}&employees=assigned`);
    expect(file.status).toBe(200);
    const [header, row] = file.text.replace(/^﻿/, '').trim().split('\r\n').map((line) => line.split(','));
    return { header, row };
  }
  const toCsv = (header, row) => `${header.join(',')}\r\n${row.join(',')}\r\n`;

  test('D1: a template name edited to another template, with the old template_id, is a TEMPLATE_MISMATCH row error', async () => {
    await seedEmployees();
    const standard = await createTemplate();
    await createBasicOnlyTemplate('Contractors');
    expect((await assignFixtureA(standard.id)).status).toBe(200);
    const { header, row } = await downloadedRow(standard.id);
    const templateColumn = header.indexOf('template');
    const idColumn = header.indexOf('template_id');
    expect(row[idColumn]).toBe(standard.id);

    // HR renames the template cell to move the employee, and leaves the id.
    const moved = [...row];
    moved[templateColumn] = 'Contractors';
    const mismatch = await preview(toCsv(header, moved));
    expect(mismatch.body.summary).toMatchObject({ invalid: 1 });
    expect(mismatch.body.rows[0].errors).toEqual([expect.objectContaining({ column: 'template', code: 'TEMPLATE_MISMATCH' })]);
    expect(mismatch.body.rows[0].errors[0].message).toMatch(/clear template_id/);

    // Clearing template_id moves them by name.
    const cleared = await preview('employee_id,template,template_id,basic\r\nSYN-001,Contractors,,500000.00\r\n');
    expect(cleared.body.summary).toMatchObject({ assign: 1, invalid: 0 });
    expect(cleared.body.rows[0].template.name).toBe('Contractors');

    // A name that matches nothing (Excel mangled the dash) still follows the id; the same name in other case is fine.
    for (const name of ['Nigeria � Standard staff', 'NIGERIA – STANDARD STAFF']) {
      const kept = [...row];
      kept[templateColumn] = name;
      const previewed = await preview(toCsv(header, kept));
      expect(previewed.body.summary).toMatchObject({ unchanged: 1, invalid: 0 });
    }
  });

  test('D2: a stored value that already starts with \'+ survives download -> re-import', async () => {
    await seedEmployees();
    const template = await createTemplateWithTextAndNumber();
    expect((await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, phone_ref: "'+44 ext 3" } })).status).toBe(200);
    const file = await call('GET', `/pay-setup/import/template.csv?templateId=${template.id}&employees=assigned`);
    expect(file.text).toContain("''+44 ext 3");
    const previewed = await preview(file.text);
    expect(previewed.body.summary).toMatchObject({ total: 1, unchanged: 1, invalid: 0 });
    expect((await profileOf('syn-user-01')).payInputs.phone_ref).toBe("'+44 ext 3");
  });

  test('N-h: an archived template named in the template column follows N-7, like its id', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    await PayrollProfile.updateOne({ userId: 'syn-user-01', organizationId: ORG_A }, { $unset: { payTemplate: '' } });
    await Payslip.collection.insertOne({ organizationId: ORG_A, templateRef: { templateId: new mongoose.Types.ObjectId(template.id) }, status: 'approved' });
    expect((await call('DELETE', `/pay-templates/${template.id}`)).body.action).toBe('archived');
    await PayrollProfile.updateOne({ userId: 'syn-user-01', organizationId: ORG_A }, { $set: { 'payTemplate.templateId': new mongoose.Types.ObjectId(template.id), 'payTemplate.version': 1 } });
    const csvText = [
      'employee_id,template,basic,housing,transport,annual_rent,state_of_residence',
      'SYN-001,Nigeria – Standard staff,510000.00,300000.00,200000.00,1200000.00,LA',
      'SYN-002,Nigeria – Standard staff,100000.00,0.00,0.00,,OY',
    ].join('\r\n');
    const previewed = await preview(`${csvText}\r\n`);
    const [already, someoneNew] = previewed.body.rows;
    expect(already.errors.map((error) => error.code)).not.toContain('PAY_TEMPLATE_ARCHIVED');
    expect(someoneNew.errors).toEqual(expect.arrayContaining([expect.objectContaining({ column: 'template', code: 'PAY_TEMPLATE_ARCHIVED' })]));
  });

  test('N-a: an archive whose first guard insert loses a duplicate-key race retries instead of a 503', async () => {
    await seedEmployees();
    const template = await createTemplate();
    await Payslip.collection.insertOne({ organizationId: ORG_A, templateRef: { templateId: new mongoose.Types.ObjectId(template.id) }, status: 'approved' });
    const originalTouch = PayTemplateAssignmentGuard.touch.bind(PayTemplateAssignmentGuard);
    let archiveTouches = 0;
    jest.spyOn(PayTemplateAssignmentGuard, 'touch').mockImplementation(async (args, session) => {
      if (args.kind === 'archive') {
        archiveTouches += 1;
        if (archiveTouches === 1) {
          const duplicate = Object.assign(new Error('E11000 duplicate key error collection: paytemplateassignmentguards'), { code: 11000 });
          throw duplicate;
        }
      }
      return originalTouch(args, session);
    });
    const response = await call('DELETE', `/pay-templates/${template.id}`);
    expect(response.status).toBe(200);
    expect(response.body.action).toBe('archived');
    expect(archiveTouches).toBeGreaterThanOrEqual(2);
  });

  test('N-d: the pre-deploy check finds stored templates whose input keys are now reserved', async () => {
    const { checkDatabase, COLLECTION } = require('../../scripts/checkReservedPayTemplateInputKeys');
    expect(COLLECTION).toBe(PayTemplate.collection.collectionName);
    const uri = replSet.getUri('payroll_pay_setup_rs_test');
    const template = await createTemplate();
    expect(await checkDatabase(uri)).toEqual([]);
    // A template saved before phase 3 could have an input called "email" (raw write: validation would refuse it now).
    await PayTemplate.collection.updateOne({ _id: new mongoose.Types.ObjectId(template.id) }, { $push: { inputs: { key: 'email', label: 'Email', type: 'text', scope: 'employee' } } });
    expect(await checkDatabase(uri)).toEqual([
      expect.objectContaining({ templateId: template.id, organizationId: ORG_A, keys: ['email'] }),
    ]);
  });

  test('S1 (delta 2): the pre-deploy check is read-only: an empty database gets no collection and no index', async () => {
    const { checkDatabase } = require('../../scripts/checkReservedPayTemplateInputKeys');
    const name = 'payroll_reserved_key_check_empty';
    const empty = mongoose.connection.getClient().db(name);
    await empty.dropDatabase();
    expect(await checkDatabase(replSet.getUri(name))).toEqual([]);
    expect(await empty.listCollections().toArray()).toEqual([]);
    const databases = (await mongoose.connection.db.admin().listDatabases()).databases.map((database) => database.name);
    expect(databases).not.toContain(name);
  });
});

// ---------------------------------------------------------------------------
// SS-16 phase 4, N-13: audit history of pay setup changes
// ---------------------------------------------------------------------------

describe('N-13: every pay setup change is recorded with who, what and when', () => {
  const history = (userId = 'syn-user-01', user = 'hrA') => call('GET', `/pay-setup/employees/${userId}/history`, { user });

  test('single save, update, opening YTD, unassign: one record each, newest first, sensitive values never stored', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    const raise = await assignFixtureA(template.id, { expectedRevision: 1, payInputs: { ...FIXTURE_A_INPUTS, basic: '550000.00', tax_id: 'TEST-TIN-0002' } });
    expect(raise.status).toBe(200);
    const opening = await assignFixtureA(template.id, { expectedRevision: 2, payInputs: { ...FIXTURE_A_INPUTS, basic: '550000.00', tax_id: 'TEST-TIN-0002' }, openingYtd: { taxYear: 2026, periods: 6, taxable: '5325000.00', tax: '853500.00' } });
    expect(opening.status).toBe(200);
    // An unchanged save writes no record.
    expect((await assignFixtureA(template.id, { expectedRevision: 3, payInputs: { ...FIXTURE_A_INPUTS, basic: '550000.00', tax_id: 'TEST-TIN-0002' } })).body.changed).toBe(false);
    expect((await call('DELETE', '/pay-setup/employees/syn-user-01/template?expectedRevision=3')).status).toBe(200);

    const response = await history();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { changes } = response.body;
    expect(changes.map((change) => [change.revision, change.source, change.action])).toEqual([
      [4, 'unassign', 'unassign'], [3, 'employee', 'update'], [2, 'employee', 'update'], [1, 'employee', 'assign'],
    ]);
    expect(changes.every((change) => change.actorId === 'hr-a' && change.at)).toBe(true);

    const assign = changes[3];
    expect(assign.template).toMatchObject({ id: template.id, version: 1 });
    expect(assign.changes.find((change) => change.field === 'template')).toMatchObject({ before: null, after: template.id });
    expect(assign.changes.find((change) => change.field === 'payInputs.basic')).toMatchObject({ label: 'Basic salary', before: null, after: '500000.00', sensitive: false });

    const raised = changes[2].changes;
    expect(raised.map((change) => change.field).sort()).toEqual(['payInputs.basic', 'payInputs.tax_id']);
    expect(raised.find((change) => change.field === 'payInputs.basic')).toMatchObject({ before: '500000.00', after: '550000.00' });
    expect(raised.find((change) => change.field === 'payInputs.tax_id')).toEqual(expect.objectContaining({ sensitive: true, before: null, after: null }));
    // No stored record anywhere holds a tax ID value.
    const raw = JSON.stringify(await PaySetupChange.find({}).lean());
    expect(raw).not.toMatch(/TEST-TIN-000/);

    expect(changes[1].changes).toEqual([expect.objectContaining({ field: 'openingYtd', before: null, after: expect.objectContaining({ periods: 6, taxable: '5325000.00' }) })]);
    expect(changes[0].changes).toEqual([expect.objectContaining({ field: 'template', before: template.id, after: null })]);
  });

  test('a refused save (409 or 400) leaves no record', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    expect((await assignFixtureA(template.id, { payInputs: { ...FIXTURE_A_INPUTS, basic: '1.00' } })).status).toBe(409);
    expect((await assignFixtureA(template.id, { expectedRevision: 1, payInputs: { ...FIXTURE_A_INPUTS, basic: 'abc' } })).status).toBe(400);
    expect(await PaySetupChange.countDocuments({})).toBe(1);
  });

  test('bulk assign, bulk unassign and CSV import each write one record per changed employee', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const previewed = await preview(FIXTURE_CSV);
    expect((await commit(FIXTURE_CSV, previewed.body.planHash)).status).toBe(200);
    expect(await PaySetupChange.countDocuments({ source: 'import' })).toBe(10);
    // Re-importing the same file changes nothing and records nothing.
    const again = await preview(FIXTURE_CSV);
    expect((await commit(FIXTURE_CSV, again.body.planHash)).status).toBe(200);
    expect(await PaySetupChange.countDocuments({})).toBe(10);

    const userIds = SYNTHETIC.slice(0, 3).map((employee) => employee.userId);
    expect((await call('POST', '/pay-setup/bulk-unassign', { body: { userIds } })).status).toBe(200);
    expect(await PaySetupChange.countDocuments({ source: 'bulk_unassign', action: 'unassign' })).toBe(3);
    expect((await call('POST', '/pay-setup/bulk-assign', { body: { templateId: template.id, userIds } })).status).toBe(200);
    const moved = await PaySetupChange.find({ source: 'bulk_assign' }).lean();
    expect(moved).toHaveLength(3);
    expect(moved.every((record) => String(record.templateId) === template.id && record.changes.some((change) => change.field === 'template'))).toBe(true);
  });

  test('records are append-only and another organization cannot read them', async () => {
    await seedEmployees();
    const template = await createTemplate();
    expect((await assignFixtureA(template.id)).status).toBe(200);
    await expect(PaySetupChange.updateOne({}, { $set: { actorId: 'x' } })).rejects.toThrow(/append-only/);
    await expect(PaySetupChange.deleteMany({})).rejects.toThrow(/append-only/);
    expect((await history('syn-user-01', 'hrB')).status).toBe(404);
  });

  test('a database that freezes on the history write: 503 "not saved", and neither the change nor its record commits', async () => {
    await seedEmployees();
    const template = await createTemplate();
    const previous = mongoose.get('bufferTimeoutMS');
    mongoose.set('bufferTimeoutMS', 1500);
    try {
      await mongoose.connection.db.admin().command({
        configureFailPoint: 'failCommand', mode: { times: 1 },
        data: { failCommands: ['insert'], blockConnection: true, blockTimeMS: 4000 },
      });
      const response = await assignFixtureA(template.id);
      expect(response.status).toBe(503);
      expect(response.body.error).toMatch(/not saved/);
    } finally {
      mongoose.set('bufferTimeoutMS', previous);
      await mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
    }
    await new Promise((resolve) => { setTimeout(resolve, 5500); });
    expect((await profileOf('syn-user-01')).paySetupRevision || 0).toBe(0);
    expect(await PaySetupChange.countDocuments({})).toBe(0);
  });
});
