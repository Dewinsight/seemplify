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
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips']) {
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
  return { status: response.status, body: json, text, elapsed: Date.now() - started };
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
    // Updates: guard ensure (1), guard touch in the transaction (2), profile (3).
    await freeze('update', { skip: 2 });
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
    await freeze('update', { skip: 2 }); // guard ensure, guard touch, then the profiles bulk write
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
    jest.spyOn(PayTemplateAssignmentGuard, 'touch').mockImplementation(async (args, session) => {
      const isSecond = secondKind === 'delete' ? args.kind === 'delete' : args.kind !== 'delete';
      if (!guarded) {
        if (isSecond) secondHitGuard.resolve();
        return { acknowledged: true }; // the control: no guard write at all
      }
      try {
        return await originalTouch(args, session);
      } catch (error) {
        if (isSecond) secondHitGuard.resolve();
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
    await Promise.race([secondHitGuard.promise, secondSettled, delay(8000)]);
    if (!guarded) await Promise.race([secondSettled, delay(8000)]);
    hold.resolve();
    const [a, b] = await Promise.all([firstSettled, secondSettled]);
    jest.restoreAllMocks();
    const [assign, remove] = first === 'delete' ? [b, a] : [a, b];
    return outcome(round, assign, remove);
  }

  test.each(['single', 'bulk', 'import'])('delete first, %s assignment second: the assignment retries and finds the template gone', async (variant) => {
    const result = await interleave({ first: 'delete', variant });
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ deleted: true, assignedOk: false, exists: false, assigned: false });
  });

  test.each(['single', 'bulk', 'import'])('%s assignment first, delete second: the delete retries, counts the employee and refuses', async (variant) => {
    const result = await interleave({ first: 'assign', variant });
    expect(result.problems).toEqual([]);
    expect(result).toMatchObject({ deleted: false, assignedOk: true, exists: true, assigned: true });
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
