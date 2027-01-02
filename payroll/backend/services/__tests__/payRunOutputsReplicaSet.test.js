/**
 * SS-16 phase 5 against a real single-node replica set: HTTP -> router ->
 * service -> MongoDB, for what an approved pay template run produces.
 *
 * - bank file (CSV byte for byte, XLSX cell types) from fixture A, the export
 *   log, approved -> exported, re-export, double click / concurrent exports;
 * - refusal when an included employee has no valid approved account, or the
 *   account changed after approval;
 * - remittance schedules reconcile to the run totals to the kobo;
 * - mark paid (HR, the final-level finance approver; not a finance approver
 *   on a one-level policy), concurrent marks, paid runs read-only;
 * - payslips: PDF ZIP, the employee's own payslips and PDF, email once;
 * - roles: finance downloads but never reaches a pay write; staff refused;
 *   another organization's run is a 404, never a file;
 * - the write deadline: a frozen database gives 503 and nothing commits;
 * - the spec 9 reports, legacy payslips included unchanged.
 *
 * Synthetic data only. Run on its own: npx jest --config jest.replicaset.config.js --runInBand <this file>.
 */
const express = require('express');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const PayrollOutputSettings = require('../../models/PayrollOutputSettings');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const mailClient = require('../mailClient');
const { readZip } = require('../payOutputFiles');

jest.setTimeout(300000);

const ORG_A = 'org-rs-pay-outputs-a';
const ORG_B = 'org-rs-pay-outputs-b';
const STAFF = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'];
const FINANCE = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];
const financeUser = (sub, name) => ({
  id: sub, sub, name,
  currentOrganization: { id: ORG_A, role: 'staff', authorization: { roleKeys: ['employee', 'payroll_finance'], permissionsByApp: { 'payroll-management': [...STAFF, ...FINANCE] } } },
});
const USERS = {
  hrA: { id: 'hr-a', sub: 'hr-a', name: 'HR A', currentOrganization: { id: ORG_A, role: 'hr_manager' } },
  hrA2: { id: 'hr-a2', sub: 'hr-a2', name: 'HR A2', currentOrganization: { id: ORG_A, role: 'hr_manager' } },
  ownerA: { id: 'owner-a', sub: 'owner-a', name: 'Owner A', currentOrganization: { id: ORG_A, role: 'owner' } },
  finA: financeUser('fin-a', 'Finance A'),
  staffA: { id: 'syn-user-01', sub: 'syn-user-01', name: 'Ada Fixture', currentOrganization: { id: ORG_A, role: 'staff', authorization: { roleKeys: ['employee'], permissionsByApp: { 'payroll-management': STAFF } } } },
  managerA: { id: 'mgr-a', sub: 'mgr-a', name: 'Manager A', currentOrganization: { id: ORG_A, role: 'line_manager' } },
  hrB: { id: 'hr-b', sub: 'hr-b', name: 'HR B', currentOrganization: { id: ORG_B, role: 'hr_manager' } },
};
const INPUTS = (basic, extra = {}) => ({
  basic, housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001', nhf_number: 'NHF-SYN-0001', ...extra,
});
const EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', joined: '2024-03-01', account: '0012345678', inputs: INPUTS('500000.00') },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', joined: '2023-01-09', account: '0000000042', inputs: INPUTS('400000.00', { state_of_residence: 'OG', tax_id: 'TEST-TIN-0002', pfa: 'Example PFA Two', rsa_pin: 'PEN000000000002' }) },
  { userId: 'syn-user-03', employeeId: 'SYN-003', name: 'Chidi Testcase', joined: '2022-06-15', account: null, inputs: INPUTS('350000.00') },
];

let replSet;
let server;
let baseUrl;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ args: ['--setParameter', 'enableTestCommands=1'] }],
  });
  await mongoose.connect(replSet.getUri('payroll_pay_outputs_rs_test'));
  await Promise.all([
    PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PayrollApprovalPolicy.init(), PayrollOutputSettings.init(),
  ]);
  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs'], payTemplateWriteDeadline);
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user'] || 'hrA'];
    req.session = { user: JSON.parse(JSON.stringify(user)) };
    next();
  });
  app.use('/api/payroll/pay-templates', require('../../routes/payTemplates'));
  app.use('/api/payroll/pay-setup', require('../../routes/paySetup'));
  app.use('/api/payroll/pay-runs', require('../../routes/payRuns'));
  app.use('/api/payroll/pay-reports', require('../../routes/payReports'));
  app.use('/api/payroll', require('../../routes/payroll'));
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
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
    'paysetupchanges', 'payrollruns', 'payrollapprovalpolicies', 'payrollsequences', 'payrolloutputsettings']) {
    await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

async function call(method, route, { user = 'hrA', body } = {}) {
  const headers = { 'x-test-user': user };
  let payload;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const started = Date.now();
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json = null;
  try { json = JSON.parse(bytes.toString('utf8')); } catch (error) { json = null; }
  return { status: response.status, body: json, bytes, headers: response.headers, elapsed: Date.now() - started };
}

const BANK = (accountNumber) => ({ isPrimary: true, accountName: 'Synthetic Account', accountNumber, bankName: 'GT Bank', branchCode: '058', isVerified: true });

async function seed(employees = EMPLOYEES, organizationId = ORG_A) {
  await PayrollProfile.insertMany(employees.map((employee) => ({
    userId: employee.userId,
    organizationId,
    basicSalary: 0,
    status: 'active',
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId, dateOfJoining: new Date(employee.joined) },
    bankAccounts: employee.account ? [BANK(employee.account)] : [],
  })));
}

async function setUp({ employees = EMPLOYEES } = {}) {
  await seed(employees);
  const created = await call('POST', '/pay-templates', { body: { starter: 'ng-standard' } });
  expect(created.status).toBe(201);
  const template = created.body.template;
  for (const employee of employees) {
    const assigned = await call('PUT', `/pay-setup/employees/${employee.userId}`, { body: { templateId: template.id, payInputs: employee.inputs, expectedRevision: 0 } });
    expect(assigned.status).toBe(200);
  }
  return template;
}

const getRun = (id, user = 'hrA') => call('GET', `/pay-runs/${id}`, { user });
const act = (id, action, body, user = 'hrA') => call('POST', `/pay-runs/${id}/${action}`, { user, body });

async function usePolicy(preset) {
  const current = await call('GET', '/pay-runs/approval-policy');
  const saved = await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { preset, expectedRevision: current.body.policy.revision } });
  expect(saved.status).toBe(200);
}

/** A January run approved ("HR approves" unless the policy says otherwise), Chidi (no account) excluded. */
async function approvedRun(template, { year = 2026, month = 1, approvers = ['hrA'] } = {}) {
  const created = await call('POST', '/pay-runs', { body: { year, month, templateIds: [template.id] } });
  expect(created.status).toBe(201);
  const calculated = await act(created.body.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'] });
  expect(calculated.status).toBe(200);
  const submitted = await act(created.body.id, 'submit', { expectedRevision: calculated.body.revision });
  expect(submitted.status).toBe(200);
  let current = submitted.body;
  for (const approver of approvers) {
    const approved = await act(created.body.id, 'approve', { expectedRevision: current.revision }, approver);
    expect(approved.status).toBe(200);
    current = approved.body;
  }
  expect(current.status).toBe('approved');
  return current;
}

const bankFile = (id, body, user = 'hrA') => act(id, 'bank-file', body, user);

// ---------------------------------------------------------------------------
// Bank file
// ---------------------------------------------------------------------------

describe('bank upload file', () => {
  test('fixture A: CSV byte for byte, logged, first export moves the run to exported, re-export logged', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    expect(run.actions).toMatchObject({ canDownload: true, canExportBankFile: true, canMarkPaid: true, canEmailPayslips: true });

    // Not before approval: a draft run has no files.
    const outputs = await call('GET', `/pay-runs/${run.id}/outputs`);
    expect(outputs.status).toBe(200);
    expect(outputs.body.bankFile).toMatchObject({ rowCount: 2, total: '1457110.00', ready: true, problems: [], narration: 'Salary Jan 2026' });

    const first = await bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' });
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toMatch(/text\/csv/);
    expect(first.headers.get('content-disposition')).toMatch(/attachment; filename="bank-standard_ng-PR-2026-01-001-2026-01-PR-2026-01-001-B01\.csv"/);
    expect(first.bytes.toString('utf8')).toBe([
      'S/N,Beneficiary Name,Account Number,Bank Code,Bank Name,Amount,Narration',
      '1,Synthetic Account,0012345678,058,GT Bank,765250.00,Salary Jan 2026',
      '2,Synthetic Account,0000000042,058,GT Bank,691860.00,Salary Jan 2026',
      '',
    ].join('\r\n'));
    const sha = require('crypto').createHash('sha256').update(first.bytes).digest('hex');
    expect(first.headers.get('x-file-sha256')).toBe(sha);

    const afterFirst = await getRun(run.id);
    expect(afterFirst.body).toMatchObject({ status: 'exported', revision: run.revision + 1 });
    expect(afterFirst.body.bankExports).toEqual([expect.objectContaining({ exportId: 'PR-2026-01-001-B01', format: 'standard_ng', fileType: 'csv', fileSha256: sha, rowCount: 2, total: '1457110.00', createdBy: 'hr-a' })]);

    // Review N9: the export is in the run's history.
    expect(afterFirst.body.history.filter((entry) => entry.action === 'exported')).toEqual([expect.objectContaining({ by: 'hr-a', comment: expect.stringContaining('PR-2026-01-001-B01') })]);
    // Review S4: where each payment went, frozen (last 4 digits only).
    const frozen = (await PayrollRun.findById(run.id).lean()).bankExports[0].payees;
    expect(frozen).toEqual([
      { userId: 'syn-user-01', bankCode: '058', bankName: 'GT Bank', accountLast4: '5678', amountMinor: 76525000 },
      { userId: 'syn-user-02', bankCode: '058', bankName: 'GT Bank', accountLast4: '0042', amountMinor: 69186000 },
    ]);

    // Review B1: the unverified Kuda layout is refused, nothing logged.
    const kuda = await bankFile(run.id, { expectedRevision: afterFirst.body.revision, fileType: 'csv', format: 'kuda_business', confirmReexport: true });
    expect(kuda.status).toBe(409);
    expect(kuda.body).toMatchObject({ code: 'PAY_RUN_FORMAT_UNVERIFIED', format: 'kuda_business' });

    // Review S2: a second file needs an explicit confirmation, naming the first.
    const unconfirmed = await bankFile(run.id, { expectedRevision: afterFirst.body.revision, fileType: 'xlsx' });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body).toMatchObject({ code: 'PAY_RUN_REEXPORT_CONFIRM', lastExport: { exportId: 'PR-2026-01-001-B01', rowCount: 2, total: '1457110.00', createdByName: expect.any(String) } });
    expect((await call('GET', `/pay-runs/${run.id}/outputs`)).body.bankFile.lastExport).toMatchObject({ exportId: 'PR-2026-01-001-B01' });

    // Re-export (XLSX this time), confirmed: allowed and logged, the run stays exported.
    const second = await bankFile(run.id, { expectedRevision: afterFirst.body.revision, fileType: 'xlsx', confirmReexport: true });
    expect(second.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(second.bytes);
    const row = workbook.worksheets[0].getRow(2);
    expect(row.getCell(3)).toMatchObject({ type: ExcelJS.ValueType.String, value: '0012345678' });
    expect(row.getCell(6)).toMatchObject({ type: ExcelJS.ValueType.Number, value: 765250 });
    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored.status).toBe('exported');
    expect(stored.bankExports.map((entry) => [entry.exportId, entry.fileType, entry.totalMinor, entry.reexportConfirmed])).toEqual([['PR-2026-01-001-B01', 'csv', 145711000, false], ['PR-2026-01-001-B02', 'xlsx', 145711000, true]]);
    expect(stored.approvals.filter((entry) => entry.action === 'exported').map((entry) => entry.comments)).toEqual([
      expect.stringContaining('PR-2026-01-001-B01'), expect.stringContaining('re-export confirmed after PR-2026-01-001-B01'),
    ]);
  });

  test('double click / two people at once: exactly one export is logged, the other is told to reload', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const results = await Promise.all([
      bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' }),
      bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' }, 'finA'),
      bankFile(run.id, { expectedRevision: run.revision, fileType: 'xlsx' }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409, 409]);
    expect(results.filter((result) => result.status === 409).every((result) => result.body.code === 'PAY_RUN_CONFLICT')).toBe(true);
    expect((await PayrollRun.findById(run.id).lean()).bankExports).toHaveLength(1);
  });

  test('refused, with names, when an included employee has no valid account; and when the account changed after approval', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    // A different (valid) account than the one approvers saw.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.accountNumber': '0099999999' } });
    let refused = await bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_BANK_ACCOUNTS', employees: [{ userId: 'syn-user-01', code: 'ACCOUNT_CHANGED_SINCE_APPROVAL' }] });
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.accountNumber': '0012345678' } });

    // Review B2: only the routing code changes (to another real bank, with a
    // matching name), number untouched: the file would pay another bank, so
    // the payout hash catches it.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.branchCode': '044', 'bankAccounts.0.bankName': 'Access Bank' } });
    refused = await bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' });
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_BANK_ACCOUNTS', employees: [{ userId: 'syn-user-01', code: 'ACCOUNT_CHANGED_SINCE_APPROVAL' }] });
    // Only the code, the name left as it was: refused as well.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.bankName': 'GT Bank' } });
    refused = await bankFile(run.id, { expectedRevision: run.revision, fileType: 'csv' });
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_BANK_ACCOUNTS', employees: [{ userId: 'syn-user-01' }] });
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.branchCode': '058' } });

    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored).toMatchObject({ status: 'approved', revision: run.revision });
    expect(stored.bankExports || []).toHaveLength(0);
  });

  test('a bank without a CBN code: that payment is left out and named; the export needs HR to say they will pay it another way', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    // Bayo's bank has no CBN code (a fintech bank, say) when he is approved.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-02' }, { $set: { 'bankAccounts.0.bankName': 'Example Microfinance Bank', 'bankAccounts.0.branchCode': '' } });
    const fresh = await approvedRun(template, { month: 2 });
    const outputs = await call('GET', `/pay-runs/${fresh.id}/outputs`);
    expect(outputs.body.bankFile).toMatchObject({ rowCount: 1, total: '765250.00', ready: true, manualTotal: '691860.00', manual: [{ userId: 'syn-user-02', code: 'UNKNOWN_BANK_CODE', amount: '691860.00' }] });
    const refused = await bankFile(fresh.id, { expectedRevision: fresh.revision, fileType: 'csv' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_MANUAL_PAYMENTS', employees: [{ userId: 'syn-user-02', amount: '691860.00' }] });
    const file = await bankFile(fresh.id, { expectedRevision: fresh.revision, fileType: 'csv', acknowledgeManualPayments: true });
    expect(file.status).toBe(200);
    expect(file.bytes.toString('utf8').trim().split('\r\n')).toHaveLength(2);
    const stored = await PayrollRun.findById(fresh.id).lean();
    expect(stored.bankExports[0]).toMatchObject({ rowCount: 1, totalMinor: 76525000, manualCount: 1, manualTotalMinor: 69186000 });
    expect(stored.approvals.find((entry) => entry.action === 'exported').comments).toMatch(/1 paid another way/);
    expect(stored.bankExports[0].manualUserIds).toEqual(['syn-user-02']);
    // Delta review N-b: the Payments report does not name the file on Bayo's row.
    const report = (await call('GET', '/pay-reports/payments?from=2026-02&to=2026-02')).body.rows;
    expect(report.find((row) => row.employee === 'Bayo Sample')).toMatchObject({ accountSource: 'Paid another way (current account)', bankFile: '' });
    expect(report.find((row) => row.employee === 'Ada Fixture').bankFile).toMatch(/^PR-2026-02-\d+-B01/);
    // The January run was approved with the old bank: the changed bank is a changed payout.
    const changed = await bankFile(run.id, { expectedRevision: run.revision, acknowledgeManualPayments: true });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: 'PAY_RUN_BANK_ACCOUNTS', employees: [{ userId: 'syn-user-02', code: 'ACCOUNT_CHANGED_SINCE_APPROVAL' }] });
  });

  test('before approval there is nothing to download; the narration prefix is the organization\'s', async () => {
    const template = await setUp();
    const created = await call('POST', '/pay-runs', { body: { year: 2026, month: 1, templateIds: [template.id] } });
    expect((await call('GET', `/pay-runs/${created.body.id}/outputs`)).body.code).toBe('PAY_RUN_NOT_APPROVED');
    expect((await bankFile(created.body.id, { expectedRevision: 0 })).body.code).toBe('PAY_RUN_STATUS');

    expect((await call('PUT', '/pay-runs/output-settings', { body: { bankNarrationPrefix: 'Staff pay', expectedRevision: 0 } })).status).toBe(403); // HR, not owner
    expect((await call('PUT', '/pay-runs/output-settings', { user: 'ownerA', body: { bankNarrationPrefix: '=cmd', expectedRevision: 0 } })).status).toBe(400);
    // Review B1: a layout pending verification cannot be the default.
    const kuda = await call('PUT', '/pay-runs/output-settings', { user: 'ownerA', body: { defaultBankFormat: 'kuda_business', expectedRevision: 0 } });
    expect(kuda.status).toBe(400);
    expect(kuda.body.fieldErrors[0]).toMatchObject({ path: 'defaultBankFormat', code: 'FORMAT_UNVERIFIED' });
    // One stored before this rule falls back to the standard layout.
    await PayrollOutputSettings.create({ organizationId: ORG_B, defaultBankFormat: 'kuda_business', revision: 1 });
    expect((await call('GET', '/pay-runs/output-settings', { user: 'hrB' })).body.settings.defaultBankFormat).toBe('standard_ng');
    const saved = await call('PUT', '/pay-runs/output-settings', { user: 'ownerA', body: { bankNarrationPrefix: 'Staff pay', expectedRevision: 0 } });
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toMatchObject({ bankNarrationPrefix: 'Staff pay', revision: 1, narrationExample: 'Staff pay Jan 2026' });
    expect((await call('PUT', '/pay-runs/output-settings', { user: 'ownerA', body: { bankNarrationPrefix: 'Pay', expectedRevision: 0 } })).body.code).toBe('PAY_RUN_SETTINGS_CONFLICT');
    const run = await approvedRun(template, { month: 2 });
    const file = await bankFile(run.id, { expectedRevision: run.revision });
    expect(file.bytes.toString('utf8').split('\r\n')[1].endsWith(',Staff pay Feb 2026')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Remittance schedules, register, payslips
// ---------------------------------------------------------------------------

describe('remittance, register and payslips', () => {
  test('schedules reconcile to the run totals to the kobo; files per payee and a summary', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const outputs = await call('GET', `/pay-runs/${run.id}/outputs`);
    const { remittance } = outputs.body;
    expect(remittance.reconciliation.matches).toBe(true);
    // PAYE: Ada 142,250.00 (fixture A) + Bayo; equals the run's tax total.
    expect(remittance.reconciliation.tax.scheduled).toBe(run.totals.tax);
    expect(remittance.reconciliation.tax.run).toBe(run.totals.tax);
    const ada = run.rows.find((row) => row.userId === 'syn-user-01');
    expect(ada.totals).toMatchObject({ tax: '142250.00', net: '765250.00', employerCost: '1120000.00' });
    const payees = Object.fromEntries(remittance.payees.map((group) => [group.payee, group.total]));
    expect(payees).toMatchObject({ 'Lagos State IRS': '142250.00', 'Example PFA One': '180000.00', NSITF: '19000.00', ITF: '19000.00', 'Federal Mortgage Bank (NHF)': '22500.00' });
    // Remitted employer costs = the run's employer cost minus its gross.
    const employerRemitted = remittance.components.filter((component) => component.kind === 'employer_cost').reduce((sum, component) => sum + Math.round(Number(component.total) * 100), 0);
    expect(employerRemitted).toBe(Math.round(Number(run.totals.employerCost) * 100) - Math.round(Number(run.totals.gross) * 100));

    const zip = await call('GET', `/pay-runs/${run.id}/remittance?fileType=csv`);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    const files = readZip(zip.bytes);
    expect(files[0].name).toMatch(/summary\.csv$/);
    expect(files.length).toBe(remittance.payees.length + 1);
    const lagos = await call('GET', `/pay-runs/${run.id}/remittance?fileType=csv&payee=${encodeURIComponent('Lagos State IRS')}`);
    expect(lagos.bytes.toString('utf8')).toBe('Period,Payee,Component,Employee,Employee ID,Base,Amount\r\nJanuary 2026,Lagos State IRS,PAYE tax,Ada Fixture,TEST-TIN-0001,887500.00,142250.00\r\n');
    expect((await call('GET', `/pay-runs/${run.id}/remittance?payee=Nobody`)).status).toBe(404);
    const xlsx = await call('GET', `/pay-runs/${run.id}/remittance?fileType=xlsx`);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx.bytes);
    expect(workbook.worksheets.map((sheet) => sheet.name)[0]).toBe('Summary');

    const register = await call('GET', `/pay-runs/${run.id}/register?fileType=csv`);
    expect(register.status).toBe(200);
    expect(register.bytes.toString('utf8')).toMatch(/\r\nAda Fixture,SYN-001,PS-2026-01-\d{4},500000\.00/);
  });

  test('payslips: a ZIP of PDFs; the employee sees and downloads their own; email goes once per payslip', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const zip = await call('GET', `/pay-runs/${run.id}/payslips.zip`);
    expect(zip.status).toBe(200);
    const pdfs = readZip(zip.bytes);
    expect(pdfs).toHaveLength(2);
    expect(pdfs.every((file) => file.data.slice(0, 4).toString() === '%PDF' && file.crcOk)).toBe(true);

    // Self-service: the employee's own payslips page and PDF.
    const mine = await call('GET', '/my-payslips', { user: 'staffA' });
    expect(mine.status).toBe(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ userId: 'syn-user-01', netPay: 765250, status: 'approved' });
    const pdf = await call('GET', `/payslips/${mine.body[0]._id}/pdf`, { user: 'staffA' });
    expect(pdf.status).toBe(200);
    expect(pdf.bytes.slice(0, 4).toString()).toBe('%PDF');
    const other = await Payslip.findOne({ payrollRunId: run.id, userId: 'syn-user-02' }).lean();
    expect((await call('GET', `/payslips/${other._id}/pdf`, { user: 'staffA' })).status).toBe(403);

    // Email: not configured -> 409, nothing claimed.
    jest.spyOn(mailClient, 'isConfigured').mockReturnValue(false);
    expect((await act(run.id, 'payslips/email', {})).body.code).toBe('MAIL_NOT_CONFIGURED');
    expect(await Payslip.countDocuments({ payrollRunId: run.id, emailDelivery: { $exists: true } })).toBe(0);

    // Configured: two calls at once send each payslip exactly once.
    jest.spyOn(mailClient, 'isConfigured').mockReturnValue(true);
    const sent = [];
    jest.spyOn(mailClient, 'sendMail').mockImplementation(async (message) => {
      sent.push(message);
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      return { status: 'accepted', messageId: `msg-${sent.length}` };
    });
    const [a, b] = await Promise.all([act(run.id, 'payslips/email', {}), act(run.id, 'payslips/email', {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.sent + b.body.sent).toBe(2);
    expect(sent.map((message) => message.idempotencyKey).sort()).toEqual((await Payslip.find({ payrollRunId: run.id }).lean()).map((slip) => `payslip-email:${slip._id}`).sort());
    expect(sent[0].html).not.toMatch(/<script/);
    const again = await act(run.id, 'payslips/email', {});
    expect(again.body).toMatchObject({ sent: 0, alreadySent: 2 });
    expect(sent).toHaveLength(2);
    // Finance cannot send (HR only).
    expect((await act(run.id, 'payslips/email', {}, 'finA')).status).toBe(403);
  });

  test('a failed send is recorded and retried later with the same key', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    jest.spyOn(mailClient, 'isConfigured').mockReturnValue(true);
    const keys = [];
    let fail = true;
    jest.spyOn(mailClient, 'sendMail').mockImplementation(async (message) => {
      keys.push(message.idempotencyKey);
      if (fail && message.to === 'syn-user-02@example.test') throw Object.assign(new Error('down'), { code: 'mail_request_failed' });
      return { status: 'accepted', messageId: 'm' };
    });
    const first = await act(run.id, 'payslips/email', {});
    expect(first.body).toMatchObject({ sent: 1, failed: 1 });
    fail = false;
    const second = await act(run.id, 'payslips/email', {});
    expect(second.body).toMatchObject({ sent: 1, alreadySent: 1 });
    const bayo = await Payslip.findOne({ payrollRunId: run.id, userId: 'syn-user-02' }).lean();
    expect(bayo.emailDelivery).toMatchObject({ status: 'sent', attempts: 2 });
    expect(keys.filter((key) => key === `payslip-email:${bayo._id}`)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Mark paid
// ---------------------------------------------------------------------------

describe('mark paid', () => {
  test('HR marks paid: run, employees and payslips paid; the run is read-only from then on', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const exported = await bankFile(run.id, { expectedRevision: run.revision });
    const revision = Number(exported.headers.get('x-run-revision'));
    expect((await act(run.id, 'mark-paid', { expectedRevision: revision, paidAt: '2999-01-01' })).body.fieldErrors[0].code).toBe('IN_FUTURE');
    expect((await act(run.id, 'mark-paid', { expectedRevision: revision, paidAt: '2025-12-31' })).body.fieldErrors[0].code).toBe('BEFORE_PERIOD');
    expect((await act(run.id, 'mark-paid', { expectedRevision: revision, paidAt: '2026-01-31', paymentReference: '=1+1' })).status).toBe(400);
    const paid = await act(run.id, 'mark-paid', { expectedRevision: revision, paidAt: '2026-01-31', paymentReference: 'KUDA-SYN-0001' });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ status: 'paid', payment: { paidBy: 'hr-a', reference: 'KUDA-SYN-0001' } });
    expect(paid.body.actions).toMatchObject({ canMarkPaid: false, canExportBankFile: false, canRetract: false, canDownload: true });
    const slips = await Payslip.find({ payrollRunId: run.id }).lean();
    expect(slips.every((slip) => slip.status === 'paid' && slip.paymentDetails.bankReference === 'KUDA-SYN-0001')).toBe(true);
    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored.employees.filter((row) => row.status === 'paid').map((row) => row.userId).sort()).toEqual(['syn-user-01', 'syn-user-02']);
    expect(stored.employees.find((row) => row.userId === 'syn-user-03').status).toBe('skipped');
    expect(new Date(stored.paidAt).toISOString().slice(0, 10)).toBe('2026-01-31');

    // Read-only: no export, no second mark, no retract, no recalculation.
    expect((await bankFile(run.id, { expectedRevision: paid.body.revision })).body.code).toBe('PAY_RUN_PAID');
    // Review S1: marking a paid run again is a success (it finishes any payslips left), not an error.
    const again = await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-02-02' });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: 'paid', alreadyPaid: true, revision: paid.body.revision, payment: { reference: 'KUDA-SYN-0001' } });
    expect((await act(run.id, 'retract', { comment: 'x' }, 'ownerA')).body.code).toBe('PAY_RUN_PAID');
    expect((await act(run.id, 'calculate', { expectedRevision: paid.body.revision })).body.code).toBe('PAY_RUN_LOCKED');
    // Downloads still work, and the employee still sees the (now paid) payslip.
    expect((await call('GET', `/pay-runs/${run.id}/register`)).status).toBe(200);
    expect((await call('GET', '/my-payslips', { user: 'staffA' })).body[0].status).toBe('paid');
  });

  test('concurrent marks: one wins; a late one is told it is already paid (or to reload); payslips updated once', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const results = await Promise.all([
      act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31', paymentReference: 'A' }),
      act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-30', paymentReference: 'B' }, 'hrA2'),
    ]);
    // The one that marked it; the other either lost the race (409 conflict)
    // or arrived after it and was answered "already paid" (review S1).
    const winners = results.filter((result) => result.status === 200 && !result.body.alreadyPaid);
    expect(winners).toHaveLength(1);
    const winner = winners[0].body.payment.reference;
    for (const other of results.filter((result) => result !== winners[0])) {
      if (other.status === 200) expect(other.body).toMatchObject({ alreadyPaid: true, payment: { reference: winner } });
      else expect(other.body.code).toBe('PAY_RUN_CONFLICT');
    }
    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored.paymentReference).toBe(winner);
    expect((await Payslip.find({ payrollRunId: run.id }).lean()).every((slip) => slip.paymentDetails.bankReference === winner)).toBe(true);
    expect(stored.approvals.filter((entry) => entry.action === 'paid')).toHaveLength(1);
  });

  test('"HR reviews, Finance approves": the finance approver (final level) may mark paid and download, but not write pay', async () => {
    const template = await setUp();
    await usePolicy('hr_reviews_finance_approves');
    const run = await approvedRun(template, { approvers: ['hrA2', 'finA'] });
    const asFinance = await getRun(run.id, 'finA');
    expect(asFinance.body.actions).toMatchObject({ canDownload: true, canExportBankFile: true, canMarkPaid: true, canEmailPayslips: false, canEdit: false });
    expect((await call('GET', `/pay-runs/${run.id}/remittance`, { user: 'finA' })).status).toBe(200);
    expect((await call('GET', `/pay-runs/${run.id}/payslips.zip`, { user: 'finA' })).status).toBe(200);
    const exported = await bankFile(run.id, { expectedRevision: run.revision }, 'finA');
    expect(exported.status).toBe(200);
    // Pay writes stay closed to finance.
    for (const [method, route, body] of [
      ['POST', `/pay-runs/${run.id}/calculate`, { expectedRevision: 0 }],
      ['POST', '/pay-runs', { year: 2026, month: 3, templateIds: [template.id] }],
      ['PUT', '/pay-runs/output-settings', { bankNarrationPrefix: 'X', expectedRevision: 0 }],
      ['PUT', `/pay-setup/employees/syn-user-01`, { templateId: template.id, payInputs: INPUTS('1.00'), expectedRevision: 1 }],
      ['POST', `/pay-runs/${run.id}/retract`, { comment: 'x' }],
    ]) {
      expect([method, route, (await call(method, route, { user: 'finA', body })).status]).toEqual([method, route, 403]);
    }
    const paid = await act(run.id, 'mark-paid', { expectedRevision: Number(exported.headers.get('x-run-revision')), paidAt: '2026-01-31' }, 'finA');
    expect(paid.status).toBe(200);
    expect(paid.body.payment).toMatchObject({ paidBy: 'fin-a', paidByName: 'Finance A' });
  });

  test('a finance approver on a one-level "HR approves" policy may download but not mark paid; staff and managers get nothing', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const finance = await getRun(run.id, 'finA');
    expect(finance.body.actions).toMatchObject({ canDownload: true, canMarkPaid: false });
    expect((await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' }, 'finA')).body.code).toBe('PAY_RUN_MARK_PAID_REQUIRED');
    for (const user of ['staffA', 'managerA']) {
      expect((await call('GET', `/pay-runs/${run.id}/outputs`, { user })).status).toBe(403);
      expect((await call('GET', `/pay-runs/${run.id}/register`, { user })).status).toBe(403);
      expect((await bankFile(run.id, { expectedRevision: run.revision }, user)).status).toBe(403);
      expect((await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' }, user)).status).toBe(403);
      expect((await call('GET', '/pay-reports/payments', { user })).status).toBe(403);
    }
    expect((await PayrollRun.findById(run.id).lean()).status).toBe('approved');
  });
});

// ---------------------------------------------------------------------------
// Organizations, legacy routes, the write deadline
// ---------------------------------------------------------------------------

describe('scope and the write deadline', () => {
  test('another organization\'s run is a 404 for every download and write, never a file', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    for (const [method, route, body] of [
      ['GET', `/pay-runs/${run.id}/outputs`],
      ['GET', `/pay-runs/${run.id}/remittance`],
      ['GET', `/pay-runs/${run.id}/register`],
      ['GET', `/pay-runs/${run.id}/payslips.zip`],
      ['POST', `/pay-runs/${run.id}/bank-file`, { expectedRevision: run.revision }],
      ['POST', `/pay-runs/${run.id}/mark-paid`, { expectedRevision: run.revision, paidAt: '2026-01-31' }],
      ['POST', `/pay-runs/${run.id}/payslips/email`, {}],
    ]) {
      const response = await call(method, route, { user: 'hrB', body });
      expect([route, response.status]).toEqual([route, 404]);
      expect(response.headers.get('content-type')).toMatch(/json/);
    }
    const comparison = await call('GET', `/pay-reports/run-comparison?runA=${run.id}&runB=${new mongoose.Types.ObjectId()}`, { user: 'hrB' });
    expect(comparison.status).toBe(404);
    expect((await call('GET', '/pay-reports/payments?from=2026-01&to=2026-12', { user: 'hrB' })).body.rows).toEqual([]);
    expect((await PayrollRun.findById(run.id).lean()).bankExports || []).toHaveLength(0);
  });

  test('the legacy payment route still refuses template runs', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const response = await call('POST', `/runs/${run.id}/process-payment`, { body: {} });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PAY_RUN_TEMPLATE_ENGINE');
  });

  describe('a database that stops answering', () => {
    const LIMIT_MS = 1500;
    const BLOCK_MS = 4000;
    let previousBufferTimeout;
    const freeze = (command, mode = { times: 1 }) => mongoose.connection.db.admin().command({
      configureFailPoint: 'failCommand', mode, data: { failCommands: [command], blockConnection: true, blockTimeMS: BLOCK_MS },
    });
    const thaw = () => mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
    const settle = () => new Promise((resolve) => { setTimeout(resolve, BLOCK_MS + 1500); });

    beforeEach(() => { previousBufferTimeout = mongoose.get('bufferTimeoutMS'); mongoose.set('bufferTimeoutMS', LIMIT_MS); });
    afterEach(async () => { mongoose.set('bufferTimeoutMS', previousBufferTimeout); await thaw(); });

    test('bank export frozen on the log write: 503, no log, run still approved', async () => {
      const template = await setUp();
      const run = await approvedRun(template);
      await freeze('findAndModify');
      const response = await bankFile(run.id, { expectedRevision: run.revision });
      expect(response.status).toBe(503);
      expect(response.body.code).toBe('PAY_TEMPLATE_UNAVAILABLE');
      expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
      await thaw();
      await settle();
      const stored = await PayrollRun.findById(run.id).lean();
      expect(stored).toMatchObject({ status: 'approved', revision: run.revision });
      expect(stored.bankExports || []).toHaveLength(0);
    });

    test('mark paid frozen on the payslip update: 503, nothing paid', async () => {
      const template = await setUp();
      const run = await approvedRun(template);
      await freeze('update');
      const response = await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' });
      expect(response.status).toBe(503);
      await thaw();
      await settle();
      expect(await PayrollRun.findById(run.id).lean()).toMatchObject({ status: 'approved', revision: run.revision });
      expect(await Payslip.countDocuments({ payrollRunId: run.id, status: 'paid' })).toBe(0);
      expect((await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' })).status).toBe(200);
    });

    test('email: a send that outlasts the deadline stops the batch in time; the payslip is resent later with the same key, never twice by us', async () => {
      const template = await setUp();
      const run = await approvedRun(template);
      jest.spyOn(mailClient, 'isConfigured').mockReturnValue(true);
      const keys = [];
      let hang = true;
      jest.spyOn(mailClient, 'sendMail').mockImplementation((message) => {
        keys.push(message.idempotencyKey);
        return hang ? new Promise(() => {}) : Promise.resolve({ messageId: 'm' });
      });
      const response = await act(run.id, 'payslips/email', {});
      expect(response.status).toBe(200);
      expect(response.elapsed).toBeLessThan(LIMIT_MS);
      expect(response.body).toMatchObject({ sent: 0, remaining: 2 });
      expect(keys).toHaveLength(1);
      // Freshly claimed: a call right away does not send it again.
      hang = false;
      const soon = await act(run.id, 'payslips/email', {});
      expect(soon.body.inProgress).toBe(1);
      // After the claim goes stale it is retried with the same key (the mail API dedupes).
      await Payslip.updateMany({ payrollRunId: run.id, 'emailDelivery.status': 'sending' }, { $set: { 'emailDelivery.claimedAt': new Date(Date.now() - 3 * 60 * 1000) } });
      const later = await act(run.id, 'payslips/email', {});
      expect(later.body.sent).toBe(1);
      expect(new Set(keys).size).toBe(2);
      expect(keys.filter((key) => key === keys[0])).toHaveLength(2);
    });
  });
});

// ---------------------------------------------------------------------------
// Spec 9 reports
// ---------------------------------------------------------------------------

describe('reports', () => {
  /** A legacy run and payslip for December 2025, as the old engine stored them. */
  async function legacyPayslip() {
    const run = await PayrollRun.create({
      runNumber: 'PR-2025-12-LEG', organizationId: ORG_A, status: 'paid', paidAt: new Date('2025-12-30'),
      payPeriod: { type: 'monthly', month: 12, year: 2025, startDate: new Date('2025-12-01'), endDate: new Date('2025-12-31'), paymentDate: new Date('2025-12-31') },
      createdBy: 'hr-a', paymentBatch: { bankReference: 'LEGACY-REF-1' },
    });
    await Payslip.create({
      payslipNumber: 'PS-2025-12-LEG1', payrollRunId: run._id, userId: 'syn-user-01', organizationId: ORG_A,
      payPeriod: { ...run.payPeriod.toObject() },
      employeeSnapshot: { name: 'Ada Fixture', employeeId: 'SYN-001' },
      earnings: [{ type: 'basic', name: 'Basic salary', amount: 900000 }],
      earningsSummary: { grossPay: 900000 },
      deductions: [{ type: 'income_tax', name: 'PAYE', amount: 120000 }, { type: 'pension', name: 'Pension', amount: 72000, metadata: { liabilityCode: 'pension_ee', remittanceAuthority: 'Example PFA One' } }],
      taxBreakdown: { grossTaxableIncome: 900000, netTaxableIncome: 800000, taxAmount: 120000 },
      netPay: 708000, currency: 'NGN', status: 'paid',
    });
    return run;
  }

  test('payments, component totals, annual tax, employee history and run comparison; legacy runs unchanged', async () => {
    const template = await setUp();
    const legacy = await legacyPayslip();
    const january = await approvedRun(template);
    // February: Bayo gets a bonus.
    const febCreated = await call('POST', '/pay-runs', { body: { year: 2026, month: 2, templateIds: [template.id] } });
    const febCalc = await act(febCreated.body.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'], runInputs: { 'syn-user-02': { bonus: '100000.00' } } });
    const febSub = await act(febCreated.body.id, 'submit', { expectedRevision: febCalc.body.revision });
    const february = (await act(febCreated.body.id, 'approve', { expectedRevision: febSub.body.revision })).body;
    expect(february.status).toBe('approved');
    await bankFile(january.id, { expectedRevision: january.revision });

    const payments = await call('GET', '/pay-reports/payments?from=2025-12&to=2026-02', { user: 'finA' });
    expect(payments.status).toBe(200);
    expect(payments.body.rows).toHaveLength(5);
    const legacyRow = payments.body.rows.find((row) => row.run === 'PR-2025-12-LEG');
    expect(legacyRow).toMatchObject({ engine: 'Legacy', net: '708000.00', paidAt: '2025-12-30', reference: 'LEGACY-REF-1', account: '****5678' });
    expect(payments.body.rows.find((row) => row.run === january.runNumber && row.employee === 'Ada Fixture')).toMatchObject({ net: '765250.00', bank: 'GT Bank', bankFile: `${january.runNumber}-B01 (standard_ng, csv)`, runStatus: 'exported' });
    expect((await call('GET', '/pay-reports/payments?from=2026-01&to=2026-02&status=exported')).body.rows).toHaveLength(2);

    const paye = await call('GET', '/pay-reports/component-totals?from=2026-01&to=2026-02&component=paye&payee=LA');
    expect(paye.body.rows.map((row) => [row.period, row.amount])).toEqual([['Jan 2026', '142250.00'], ['Feb 2026', '142250.00']]);
    const pension = await call('GET', '/pay-reports/component-totals?from=2025-12&to=2025-12&component=pension_ee');
    expect(pension.body.rows).toEqual([expect.objectContaining({ period: 'Dec 2025', payee: 'Example PFA One', amount: '72000.00' })]); // legacy, as stored

    const tax = await call('GET', '/pay-reports/annual-tax?taxYear=2026');
    const ada = tax.body.rows.find((row) => row.employee === 'Ada Fixture');
    expect(ada).toMatchObject({ taxId: 'TEST-TIN-0001', gross: '2000000.00', taxable: '1775000.00', reliefs: '225000.00', m1: '142250.00', m2: '142250.00', m3: '0.00', total: '284500.00' });
    const legacyTax = await call('GET', '/pay-reports/annual-tax?taxYear=2025');
    expect(legacyTax.body.rows).toEqual([expect.objectContaining({ employee: 'Ada Fixture', gross: '900000.00', taxable: '800000.00', m12: '120000.00', total: '120000.00' })]);

    const history = await call('GET', '/pay-reports/employee-history?employee=syn-user-01&year=2026');
    expect(history.body.months).toEqual([
      { period: 'Jan 2026', gross: '1000000.00', net: '765250.00', tax: '142250.00' },
      { period: 'Feb 2026', gross: '1000000.00', net: '765250.00', tax: '142250.00' },
    ]);
    expect(history.body.rows.filter((row) => row.component === 'Net pay')).toHaveLength(2);

    const comparison = await call('GET', `/pay-reports/run-comparison?runA=${january.id}&runB=${february.id}`);
    const bayo = comparison.body.rows.filter((row) => row.employee === 'Bayo Sample');
    expect(bayo.find((row) => row.code === 'bonus')).toMatchObject({ runA: '0.00', runB: '100000.00', change: '100000.00', reason: 'One-off line' });
    expect(comparison.body.rows.some((row) => row.employee === 'Ada Fixture')).toBe(false);
    const legacyVsJan = await call('GET', `/pay-reports/run-comparison?runA=${legacy._id}&runB=${january.id}`);
    expect(legacyVsJan.status).toBe(200);
    expect(legacyVsJan.body.rows.find((row) => row.employee === 'Bayo Sample' && row.code === 'net')).toMatchObject({ reason: 'New starter' });

    // Downloads: finance may (report:export); the file matches the table.
    const csv = await call('GET', '/pay-reports/component-totals?from=2026-01&to=2026-02&component=paye&payee=LA&format=csv', { user: 'finA' });
    expect(csv.bytes.toString('utf8')).toBe('\uFEFFMonth,Component,Code,Kind,Payee,Employees,Amount,Currency\r\nJan 2026,PAYE tax,paye,tax,Lagos State IRS,1,142250.00,NGN\r\nFeb 2026,PAYE tax,paye,tax,Lagos State IRS,1,142250.00,NGN\r\n');
    const xlsx = await call('GET', '/pay-reports/payments?from=2026-01&to=2026-02&format=xlsx');
    expect(xlsx.headers.get('content-type')).toMatch(/spreadsheetml/);
    expect((await call('GET', '/pay-reports/payments?from=2026-03&to=2026-01')).status).toBe(400);
    expect((await call('GET', '/pay-reports/nope')).status).toBe(404);
    const options = await call('GET', '/pay-reports/options', { user: 'finA' });
    expect(options.body.runs.map((run) => run.runNumber)).toEqual(expect.arrayContaining(['PR-2025-12-LEG', january.runNumber, february.runNumber]));
    expect(options.body.employees.map((person) => person.userId).sort()).toEqual(['syn-user-01', 'syn-user-02']);
  });
});

// ---------------------------------------------------------------------------
// Review of d661abb9: paying twice, repair, reports of legacy states
// ---------------------------------------------------------------------------

describe('review fixes', () => {
  test('QA M1: an account the bank file would refuse blocks the run at calculate, before approval', async () => {
    const template = await setUp();
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.accountNumber': '001234567' } });
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-02' }, { $set: { 'bankAccounts.0.bankName': 'Access Bank' } }); // code 058 is GTBank
    const created = await call('POST', '/pay-runs', { body: { year: 2026, month: 1, templateIds: [template.id] } });
    const calculated = await act(created.body.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'] });
    expect(calculated.status).toBe(200);
    const codes = (userId) => calculated.body.rows.find((row) => row.userId === userId).blockers.map((blocker) => blocker.code);
    expect(codes('syn-user-01')).toEqual(['INVALID_ACCOUNT_NUMBER']);
    expect(codes('syn-user-02')).toEqual(['BANK_CODE_NAME_MISMATCH']);
    const submitted = await act(created.body.id, 'submit', { expectedRevision: calculated.body.revision });
    expect(submitted.status).toBe(409);
    expect(submitted.body.code).toBe('PAY_RUN_BLOCKED');
  });

  test('S2: retracting a run whose bank file was made needs "not uploaded", which is recorded', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const exported = await bankFile(run.id, { expectedRevision: run.revision });
    expect(exported.status).toBe(200);
    const refused = await act(run.id, 'retract', { comment: 'Wrong bonus' }, 'ownerA');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_RETRACT_EXPORTED', exports: ['PR-2026-01-001-B01'] });
    expect((await PayrollRun.findById(run.id).lean()).status).toBe('exported');
    const retracted = await act(run.id, 'retract', { comment: 'Wrong bonus', bankFileNotUploaded: true }, 'ownerA');
    expect(retracted.status).toBe(200);
    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored.status).toBe('cancelled');
    expect(JSON.stringify(stored)).toContain('Bank file PR-2026-01-001-B01 confirmed not uploaded by');
  });

  test('delta S-a: a bank file made between the "not uploaded" check and the claim refuses the retraction', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    const retraction = require('../PayrollRetractionService');
    const original = retraction.retractRun.bind(retraction);
    let exportedInGap = null;
    jest.spyOn(retraction, 'retractRun').mockImplementation(async (args) => {
      // The guard in PayRunService.retractRun has passed (no exports yet);
      // HR's export commits now, before the retraction reads and claims.
      exportedInGap = await bankFile(run.id, { expectedRevision: run.revision });
      return original(args);
    });
    const refused = await act(run.id, 'retract', { comment: 'Wrong bonus' }, 'ownerA');
    expect(exportedInGap.status).toBe(200);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'PAY_RUN_RETRACT_EXPORTED', exports: ['PR-2026-01-001-B01'] });
    const stored = await PayrollRun.findById(run.id).lean();
    expect(stored.status).toBe('exported');
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBeGreaterThan(0);
    // With the confirmation it goes through, and the file is named.
    jest.restoreAllMocks();
    const retracted = await act(run.id, 'retract', { comment: 'Wrong bonus', bankFileNotUploaded: true }, 'ownerA');
    expect(retracted.status).toBe(200);
    expect(JSON.stringify(await PayrollRun.findById(run.id).lean())).toContain('Bank file PR-2026-01-001-B01 confirmed not uploaded by');
  });

  test('S1: a run left paid with unpaid payslips is finished by marking it paid again', async () => {
    const template = await setUp();
    const run = await approvedRun(template);
    // As a deadline between the two writes leaves it on a standalone server.
    await PayrollRun.updateOne({ _id: run.id }, { $set: { status: 'paid', paidAt: new Date('2026-01-31'), paymentReference: 'SYN-REF-9' }, $inc: { revision: 1 } });
    expect((await Payslip.find({ payrollRunId: run.id }).lean()).every((slip) => slip.status === 'approved')).toBe(true);
    // A retry with the old revision (the answer was lost) still repairs.
    const repaired = await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' });
    expect(repaired.status).toBe(200);
    expect(repaired.body).toMatchObject({ status: 'paid', alreadyPaid: true });
    const slips = await Payslip.find({ payrollRunId: run.id }).lean();
    expect(slips.every((slip) => slip.status === 'paid' && slip.paymentDetails.bankReference === 'SYN-REF-9')).toBe(true);
    expect(new Date(slips[0].paymentDetails.paymentDate).toISOString().slice(0, 10)).toBe('2026-01-31');
    // Staff still cannot.
    expect((await act(run.id, 'mark-paid', { expectedRevision: run.revision, paidAt: '2026-01-31' }, 'staffA')).status).toBe(403);
  });

  test('N3: today in Lagos is not "in the future" just after midnight', () => {
    const { readPaidAt } = require('../PayRunOutputService')._internal;
    const run = { payPeriod: { startDate: new Date('2026-01-01') } };
    // 23:30 UTC on 31 January is 00:30 on 1 February in Lagos.
    expect(readPaidAt({ paidAt: '2026-02-01' }, run, new Date('2026-01-31T23:30:00Z')).errors).toEqual([]);
    expect(readPaidAt({ paidAt: '2026-02-03' }, run, new Date('2026-01-31T23:30:00Z')).errors[0].code).toBe('IN_FUTURE');
    // Delta review N-d: tomorrow in Lagos is refused at any hour (11:00 Lagos here).
    expect(readPaidAt({ paidAt: '2026-02-02' }, run, new Date('2026-02-01T10:00:00Z')).errors[0].code).toBe('IN_FUTURE');
    expect(readPaidAt({ paidAt: '2026-02-01' }, run, new Date('2026-02-01T22:59:00Z')).errors).toEqual([]);
    expect(readPaidAt({ paidAt: '2026-02-02' }, run, new Date('2026-02-01T22:59:00Z')).errors[0].code).toBe('IN_FUTURE');
  });

  test('S3 + S4: legacy runs part-paid or in payment are reported; Payments shows the account the file paid', async () => {
    const template = await setUp();
    const legacy = await PayrollRun.create({
      runNumber: 'PR-2025-11-LEG', organizationId: ORG_A, status: 'partially_paid',
      payPeriod: { type: 'monthly', month: 11, year: 2025, startDate: new Date('2025-11-01'), endDate: new Date('2025-11-30'), paymentDate: new Date('2025-11-30') },
      createdBy: 'hr-a',
    });
    for (const [userId, status, net] of [['syn-user-01', 'processing', 500000], ['syn-user-02', 'disputed', 400000], ['syn-user-03', 'revised', 1]]) {
      await Payslip.create({
        payslipNumber: `PS-2025-11-${userId}`, payrollRunId: legacy._id, userId, organizationId: ORG_A,
        payPeriod: { ...legacy.payPeriod.toObject() }, employeeSnapshot: { name: userId, employeeId: userId },
        earnings: [{ type: 'basic', name: 'Basic salary', amount: net }], earningsSummary: { grossPay: net },
        taxBreakdown: { netTaxableIncome: net, taxAmount: 0 }, netPay: net, currency: 'NGN', status,
      });
    }
    const legacyRows = (await call('GET', '/pay-reports/payments?from=2025-11&to=2025-11')).body.rows;
    // Delta review N-e: revised payslips count, as in the legacy analytics.
    expect(legacyRows.map((row) => [row.employee, row.runStatus, row.net]).sort()).toEqual([
      ['syn-user-01', 'partially_paid', '500000.00'], ['syn-user-02', 'partially_paid', '400000.00'], ['syn-user-03', 'partially_paid', '1.00'],
    ]);
    expect((await call('GET', '/pay-reports/annual-tax?taxYear=2025')).body.rows).toHaveLength(3);

    const run = await approvedRun(template);
    await bankFile(run.id, { expectedRevision: run.revision });
    // Ada moves bank after the file went out.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'bankAccounts.0.accountNumber': '0099991111', 'bankAccounts.0.bankName': 'Access Bank', 'bankAccounts.0.branchCode': '044' } });
    const rows = (await call('GET', '/pay-reports/payments?from=2026-01&to=2026-01')).body.rows;
    expect(rows.find((row) => row.employee === 'Ada Fixture')).toMatchObject({ bank: 'GT Bank', account: '****5678', accountSource: 'PR-2026-01-001-B01'.replace(/^/, 'Bank file ') });
  });

  test('N7: run comparison only compares approved runs', async () => {
    const template = await setUp();
    const approved = await approvedRun(template);
    const draft = await call('POST', '/pay-runs', { body: { year: 2026, month: 2, templateIds: [template.id] } });
    expect((await call('GET', `/pay-reports/run-comparison?runA=${approved.id}&runB=${draft.body.id}`)).status).toBe(404);
  });
});
