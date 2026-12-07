/**
 * SS-16 phase 4: pay template runs against a real single-node replica set
 * (mongodb-memory-server): HTTP -> router -> service -> MongoDB.
 *
 * - both approval presets end to end ("HR approves", "HR reviews, Finance
 *   approves"), a custom two-approver level, level-role checks and
 *   separation of duties;
 * - every state transition, and every transition a state refuses;
 * - blocking errors (no approved bank account), submit only once the
 *   blocked employee is excluded;
 * - fixture A locked to the kobo: PAYE 142,250.00, net 765,250.00,
 *   employer cost 1,120,000.00;
 * - lock immutability: a locked run refuses every write, a template edit
 *   after approval leaves the payslips as they were;
 * - the change against the last locked run (new starter, input changed,
 *   one-off line, leaver) and cumulative tax from the locked January;
 * - races: double submit, approve vs reject, two final approvals: exactly
 *   one wins, payslips written once;
 * - stale and YTD checks, retraction, one live run per template and month;
 * - the write deadline (a frozen database: 503, nothing commits later).
 *
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const payTemplatesRouter = require('../../routes/payTemplates');
const paySetupRouter = require('../../routes/paySetup');
const payRunsRouter = require('../../routes/payRuns');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');

jest.setTimeout(300000);

const ORG_A = 'org-rs-pay-runs-a';
const ORG_B = 'org-rs-pay-runs-b';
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
  finA2: financeUser('fin-a2', 'Finance A2'),
  hrB: { id: 'hr-b', sub: 'hr-b', name: 'HR B', currentOrganization: { id: ORG_B, role: 'hr_manager' } },
};
const INPUTS = (basic, extra = {}) => ({
  basic, housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001', ...extra,
});
const FIXTURE_A_INPUTS = INPUTS('500000.00');
const EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', joined: '2024-03-01', bank: true, inputs: FIXTURE_A_INPUTS },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', joined: '2023-01-09', bank: true, inputs: INPUTS('400000.00') },
  { userId: 'syn-user-03', employeeId: 'SYN-003', name: 'Chidi Testcase', joined: '2022-06-15', bank: false, inputs: INPUTS('350000.00') },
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
  await mongoose.connect(replSet.getUri('payroll_pay_runs_rs_test'));
  await Promise.all([
    PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PayrollApprovalPolicy.init(),
  ]);

  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs'], payTemplateWriteDeadline); // as in server.js
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user'] || 'hrA'];
    req.session = { user: JSON.parse(JSON.stringify(user)) };
    next();
  });
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  app.use('/api/payroll/pay-runs', payRunsRouter);
  app.use('/api/payroll', require('../../routes/payroll')); // the salary-profile run routes (B1)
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
    'paysetupchanges', 'payrollruns', 'payrollapprovalpolicies', 'payrollsequences']) {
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
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json, text, elapsed: Date.now() - started };
}

async function createTemplate(name) {
  const response = await call('POST', '/pay-templates', { body: { starter: 'ng-standard', ...(name ? { name } : {}) } });
  expect(response.status).toBe(201);
  return response.body.template;
}

const BANK = { isPrimary: true, accountName: 'Synthetic Account', accountNumber: '0000000001', bankName: 'Example Test Bank', isVerified: true };

async function seed(employees = EMPLOYEES, organizationId = ORG_A) {
  await PayrollProfile.insertMany(employees.map((employee) => ({
    userId: employee.userId,
    organizationId,
    basicSalary: 0,
    status: 'active',
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId, dateOfJoining: new Date(employee.joined) },
    bankAccounts: employee.bank ? [{ ...BANK, accountNumber: `00000000${employee.employeeId.slice(-2)}` }] : [],
  })));
}

async function setUp({ employees = EMPLOYEES } = {}) {
  await seed(employees);
  const template = await createTemplate();
  for (const employee of employees) {
    const assigned = await call('PUT', `/pay-setup/employees/${employee.userId}`, { body: { templateId: template.id, payInputs: employee.inputs, expectedRevision: 0 } });
    expect(assigned.status).toBe(200);
  }
  return template;
}

const run = (id, user = 'hrA') => call('GET', `/pay-runs/${id}`, { user });
const act = (id, action, body, user = 'hrA') => call('POST', `/pay-runs/${id}/${action}`, { user, body });

async function createRun(template, { year = 2026, month = 1, user = 'hrA' } = {}) {
  const created = await call('POST', '/pay-runs', { user, body: { year, month, templateIds: [template.id] } });
  expect(created.status).toBe(201);
  return created.body;
}

/** January run calculated, the employee without a bank account excluded. */
async function calculatedRun(template, options = {}) {
  const created = await createRun(template, options);
  const calculated = await act(created.id, 'calculate', { expectedRevision: created.revision, excludedUserIds: options.excluded || ['syn-user-03'], runInputs: options.runInputs });
  expect(calculated.status).toBe(200);
  return calculated.body;
}

async function submittedRun(template, options = {}) {
  const calculated = await calculatedRun(template, options);
  const submitted = await act(calculated.id, 'submit', { expectedRevision: calculated.revision }, options.submitter || 'hrA');
  expect(submitted.status).toBe(200);
  return submitted.body;
}

async function usePolicy(body) {
  const current = await call('GET', '/pay-runs/approval-policy');
  const saved = await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { ...body, expectedRevision: current.body.policy.revision } });
  expect(saved.status).toBe(200);
  return saved.body.policy;
}

/** Approve with whatever revision the run has now. */
async function approve(id, user, comment) {
  const current = await run(id, user);
  return act(id, 'approve', { expectedRevision: current.body.revision, ...(comment ? { comment } : {}) }, user);
}

const rowOf = (body, userId) => body.rows.find((row) => row.userId === userId);

// ---------------------------------------------------------------------------
// "HR approves" (the default)
// ---------------------------------------------------------------------------

describe('pay runs on a replica set: "HR approves" (the default)', () => {
  test('create, calculate, block, exclude, submit, approve: fixture A locked to the kobo', async () => {
    const template = await setUp();

    const created = await createRun(template);
    expect(created).toMatchObject({ status: 'draft', revision: 0, period: { year: 2026, month: 1, label: 'January 2026' }, templates: [{ id: template.id, version: 1 }] });
    expect(created.actions).toMatchObject({ canEdit: true, canSubmit: false, canCancel: true, canApprove: false });

    // Calculate everyone: the employee with no approved bank account is blocked.
    const first = await act(created.id, 'calculate', { expectedRevision: 0 });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ status: 'calculated', revision: 1 });
    expect(first.body.columns.map((column) => column.code)).toEqual(expect.arrayContaining(['basic', 'housing', 'transport', 'pension_ee', 'nhf', 'paye']));
    expect(first.body.columns.map((column) => column.code)).not.toContain('rent_relief'); // info lines are not columns
    const ada = rowOf(first.body, 'syn-user-01');
    expect(ada).toMatchObject({ status: 'ok', excluded: false, totals: { gross: '1000000.00', tax: '142250.00', net: '765250.00', employerCost: '1120000.00' } });
    expect(ada.amounts.paye).toBe('142250.00');
    expect(ada.delta.reasons.map((reason) => reason.code)).toEqual(['no_previous_run']);
    const chidi = rowOf(first.body, 'syn-user-03');
    expect(chidi.status).toBe('blocked');
    expect(chidi.blockers.map((blocker) => blocker.code)).toEqual(['NO_APPROVED_BANK_ACCOUNT']);
    expect(first.body.totals).toMatchObject({ employees: 3, included: 2, blocked: 1 });

    // Submit refuses while a blocked employee is included, and names them.
    const blocked = await act(created.id, 'submit', { expectedRevision: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'PAY_RUN_BLOCKED', employees: [{ userId: 'syn-user-03' }] });
    expect((await run(created.id)).body.status).toBe('calculated');

    // Exclude them explicitly, then submit.
    const excluded = await act(created.id, 'calculate', { expectedRevision: 1, excludedUserIds: ['syn-user-03'] });
    expect(excluded.body).toMatchObject({ revision: 2, totals: { included: 2, excluded: 1, blocked: 0 } });
    expect(rowOf(excluded.body, 'syn-user-03').excluded).toBe(true);
    const submitted = await act(created.id, 'submit', { expectedRevision: 2, comment: 'January payroll' });
    expect(submitted.status).toBe(200);
    expect(submitted.body).toMatchObject({ status: 'pending_approval', revision: 3, submittedBy: 'hr-a', approval: { preset: 'hr_approves', currentLevel: 0 } });

    // A finance approver is not on the HR level.
    const finance = await approve(created.id, 'finA');
    expect(finance.status).toBe(403);
    expect(finance.body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');

    // "HR approves" has no separation of duties: the submitter may approve.
    const approved = await approve(created.id, 'hrA', 'Checked');
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'approved', approval: { levels: [{ state: 'approved' }] } });
    expect(approved.body.history.map((entry) => entry.action)).toEqual(['submitted', 'approved']);

    // Payslips: the included employees only, with the exact lines and version.
    const slips = await Payslip.find({ organizationId: ORG_A, payrollRunId: created.id }).lean();
    expect(slips.map((slip) => slip.userId).sort()).toEqual(['syn-user-01', 'syn-user-02']);
    const slip = slips.find((item) => item.userId === 'syn-user-01');
    expect(slip).toMatchObject({ earningsSummary: { grossPay: 1000000 }, netPay: 765250, totalEmployerContributions: 120000, templateRef: { version: 1 } });
    expect(String(slip.templateRef.templateId)).toBe(template.id);
    expect(slip.lines.find((line) => line.code === 'paye')).toMatchObject({ amount: 142250, amountMinor: 14225000 });
    expect(slip.taxBreakdown).toMatchObject({ taxAmount: 142250, calculationMode: 'pay_template', yearToDateTax: 142250 });
    expect(slip.deductionsSummary.taxDeductions).toBe(142250);
    expect(slip.earnings.map((line) => line.type || line.code)).toEqual(expect.arrayContaining(['basic']));
    expect(slip.deductions.length).toBeGreaterThan(0);
    const runDoc = await PayrollRun.findById(created.id).lean();
    expect(runDoc.employees.find((row) => row.userId === 'syn-user-03')).toMatchObject({ status: 'skipped', errorMessage: 'Excluded from this run' });
  });

  test('a locked run refuses every write, and a later template edit leaves its payslips unchanged', async () => {
    const template = await setUp();
    const submitted = await submittedRun(template);
    const approved = await approve(submitted.id, 'hrA2');
    expect(approved.body.status).toBe('approved');
    const revision = approved.body.revision;
    const before = await Payslip.find({ payrollRunId: submitted.id }).sort({ userId: 1 }).lean();

    for (const [action, body] of [
      ['calculate', { expectedRevision: revision }],
      ['submit', { expectedRevision: revision }],
      ['cancel', { expectedRevision: revision }],
      ['approve', { expectedRevision: revision }],
      ['reject', { expectedRevision: revision, comment: 'Too late' }],
    ]) {
      const response = await act(submitted.id, action, body, action === 'approve' || action === 'reject' ? 'hrA2' : 'hrA');
      expect([action, response.status]).toEqual([action, 409]);
      expect(['PAY_RUN_LOCKED', 'PAY_RUN_STATUS']).toContain(response.body.code);
    }

    // Edit the template (a new version) and change the employee's inputs.
    expect((await call('PUT', `/pay-templates/${template.id}`, { body: { expectedVersion: 1, name: 'Renamed after January' } })).status).toBe(200);
    const profile = await PayrollProfile.findOne({ organizationId: ORG_A, userId: 'syn-user-01' }).lean();
    expect((await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: template.id, payInputs: INPUTS('600000.00'), expectedRevision: profile.paySetupRevision } })).status).toBe(200);

    const after = await Payslip.find({ payrollRunId: submitted.id }).sort({ userId: 1 }).lean();
    expect(after.map(({ updatedAt, ...rest }) => rest)).toEqual(before.map(({ updatedAt, ...rest }) => rest));
    expect(after[0].templateRef.version).toBe(1);
    const locked = await run(submitted.id);
    expect(locked.body.templates[0]).toMatchObject({ version: 1 });
    expect(rowOf(locked.body, 'syn-user-01').totals.net).toBe('765250.00');
  });

  test('cancel a draft or calculated run, which frees the month for a new one', async () => {
    const template = await setUp();
    const created = await createRun(template);
    const duplicate = await call('POST', '/pay-runs', { body: { year: 2026, month: 1, templateIds: [template.id] } });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ code: 'PAY_RUN_EXISTS', runId: created.id });

    const cancelled = await act(created.id, 'cancel', { expectedRevision: 0 });
    expect(cancelled.body).toMatchObject({ status: 'cancelled', actions: { canEdit: false, canCancel: false } });
    expect((await act(created.id, 'calculate', { expectedRevision: 1 })).body.code).toBe('PAY_RUN_STATUS');
    const again = await createRun(template);
    expect(again.id).not.toBe(created.id);

    const calculated = await act(again.id, 'calculate', { expectedRevision: 0 });
    expect((await act(again.id, 'cancel', { expectedRevision: calculated.body.revision })).body.status).toBe('cancelled');
  });

  test('stale revision, stale pay setup, nobody included, and a pending run cannot be edited', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    const stale = await act(calculated.id, 'submit', { expectedRevision: calculated.revision - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAY_RUN_CONFLICT', currentRevision: calculated.revision });

    // An input changed after the calculation: recalculate first.
    const profile = await PayrollProfile.findOne({ organizationId: ORG_A, userId: 'syn-user-02' }).lean();
    expect((await call('PUT', '/pay-setup/employees/syn-user-02', { body: { templateId: template.id, payInputs: INPUTS('410000.00'), expectedRevision: profile.paySetupRevision } })).status).toBe(200);
    const changed = await act(calculated.id, 'submit', { expectedRevision: calculated.revision });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: 'PAY_RUN_STALE', employees: [{ userId: 'syn-user-02' }] });

    // Everyone excluded: nothing to submit.
    const empty = await act(calculated.id, 'calculate', { expectedRevision: calculated.revision, excludedUserIds: EMPLOYEES.map((employee) => employee.userId) });
    expect((await act(calculated.id, 'submit', { expectedRevision: empty.body.revision })).body.code).toBe('PAY_RUN_EMPTY');

    const recalculated = await act(calculated.id, 'calculate', { expectedRevision: empty.body.revision, excludedUserIds: ['syn-user-03'] });
    const submitted = await act(calculated.id, 'submit', { expectedRevision: recalculated.body.revision });
    expect(submitted.status).toBe(200);
    for (const action of ['calculate', 'cancel']) {
      const response = await act(calculated.id, action, { expectedRevision: submitted.body.revision });
      expect(response.body.code).toBe('PAY_RUN_STATUS');
    }
    expect((await act(calculated.id, 'submit', { expectedRevision: submitted.body.revision })).body.code).toBe('PAY_RUN_STATUS');
  });

  test('run inputs: validated per template, saved per employee, and a one-off line', async () => {
    const template = await setUp();
    const created = await createRun(template);
    const wrong = await act(created.id, 'calculate', { expectedRevision: 0, runInputs: { 'syn-user-01': { bonus: 'lots', basic: '1.00', nope: '1' } } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.fieldErrors.map((error) => error.code).sort()).toEqual(['EMPLOYEE_SCOPE_INPUT', 'INVALID_MONEY', 'UNKNOWN_INPUT'].sort());
    expect((await run(created.id)).body.status).toBe('draft');

    const calculated = await act(created.id, 'calculate', { expectedRevision: 0, runInputs: { 'syn-user-01': { bonus: '100000.00', other_deduction: '5000.00' } } });
    expect(calculated.status).toBe(200);
    const ada = rowOf(calculated.body, 'syn-user-01');
    expect(ada.amounts).toMatchObject({ bonus: '100000.00', other_deduction: '5000.00' });
    expect(ada.totals.gross).toBe('1100000.00');
    expect(ada.delta.reasons.map((reason) => reason.code)).toEqual(['no_previous_run', 'one_off_line']);
    expect(ada.runInputs).toEqual({ bonus: '100000.00', other_deduction: '5000.00' });

    const fetched = (await run(created.id)).body;
    const definitions = fetched.runInputDefs[0].inputs.map((input) => input.key);
    expect(definitions).toEqual(['bonus', 'arrears', 'other_deduction']);
    // QA r1 #2: calculate answers with the same input definitions as GET, so the toggles stay.
    expect(calculated.body.runInputDefs).toEqual(fetched.runInputDefs);

    // Clearing an employee's inputs removes the one-off line (a recalculation: same shape).
    const cleared = await act(created.id, 'calculate', { expectedRevision: calculated.body.revision, runInputs: { 'syn-user-01': {} } });
    expect(rowOf(cleared.body, 'syn-user-01').totals.net).toBe('765250.00');
    expect(cleared.body.runInputDefs).toEqual(fetched.runInputDefs);

  });
});

// ---------------------------------------------------------------------------
// "HR reviews, Finance approves"
// ---------------------------------------------------------------------------

describe('pay runs on a replica set: "HR reviews, Finance approves"', () => {
  test('two levels, level roles and separation of duties end to end', async () => {
    const template = await setUp();
    const policy = await usePolicy({ preset: 'hr_reviews_finance_approves' });
    expect(policy).toMatchObject({ preset: 'hr_reviews_finance_approves', requireSeparationOfDuties: true, revision: 1, stored: true });

    const submitted = await submittedRun(template);
    expect(submitted.approval.levels.map((level) => [level.name, level.state])).toEqual([['HR review', 'current'], ['Finance approval', 'waiting']]);

    // The submitter cannot review their own run; finance is not the HR level.
    expect((await approve(submitted.id, 'hrA')).body.code).toBe('PAY_RUN_SEPARATION_OF_DUTIES');
    expect((await approve(submitted.id, 'finA')).body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
    const forFinance = await run(submitted.id, 'finA');
    expect(forFinance.status).toBe(200);
    expect(forFinance.body.actions).toMatchObject({ canApprove: false, canEdit: false, canSubmit: false });
    expect(forFinance.body.actions.approveBlockedReason).toMatch(/HR review/);

    const reviewed = await approve(submitted.id, 'hrA2', 'Inputs look right');
    expect(reviewed.status).toBe(200);
    expect(reviewed.body).toMatchObject({ status: 'pending_approval', approval: { currentLevel: 1 } });
    expect(await Payslip.countDocuments({ payrollRunId: submitted.id })).toBe(0);

    // The HR reviewer is not a finance approver, and an owner is not either.
    expect((await approve(submitted.id, 'hrA2')).body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
    expect((await approve(submitted.id, 'ownerA')).body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');

    // The approvals queue shows the run to finance now.
    const queue = await call('GET', '/pay-runs?status=pending_approval', { user: 'finA' });
    expect(queue.body.runs).toEqual([expect.objectContaining({ id: submitted.id, awaitingYou: true })]);
    expect((await call('GET', '/pay-runs?status=pending_approval', { user: 'hrA2' })).body.runs[0].awaitingYou).toBe(false);

    const approved = await approve(submitted.id, 'finA', 'Funds available');
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('approved');
    expect(approved.body.history.map((entry) => [entry.action, entry.levelName, entry.by])).toEqual([
      ['submitted', '', 'hr-a'], ['approved', 'HR review', 'hr-a2'], ['approved', 'Finance approval', 'fin-a'],
    ]);
    expect(await Payslip.countDocuments({ payrollRunId: submitted.id })).toBe(2);
  });

  test('reject at either level returns the run to calculated, needs a comment, and resubmission starts over', async () => {
    const template = await setUp();
    await usePolicy({ preset: 'hr_reviews_finance_approves' });
    const submitted = await submittedRun(template);

    // Reject at level 1 (HR review): a comment is required.
    const noComment = await act(submitted.id, 'reject', { expectedRevision: submitted.revision }, 'hrA2');
    expect(noComment.status).toBe(400);
    expect((await run(submitted.id)).body.status).toBe('pending_approval');
    // Finance cannot reject the HR level.
    expect((await act(submitted.id, 'reject', { expectedRevision: submitted.revision, comment: 'No' }, 'finA')).body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
    const rejected = await act(submitted.id, 'reject', { expectedRevision: submitted.revision, comment: 'Bayo’s housing is wrong' }, 'hrA2');
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ status: 'calculated', actions: { canEdit: true, canSubmit: true } });
    expect(rejected.body.history.at(-1)).toMatchObject({ action: 'rejected', levelName: 'HR review', comment: 'Bayo’s housing is wrong' });

    // Resubmit, pass HR review, and reject at the finance level.
    const second = await act(submitted.id, 'submit', { expectedRevision: rejected.body.revision });
    expect(second.status).toBe(200);
    expect(second.body.approval.levels[0].approvals).toEqual([]); // the earlier submission's approvals do not count
    expect((await approve(submitted.id, 'hrA2')).body.approval.currentLevel).toBe(1);
    const financeRejects = await act(submitted.id, 'reject', { expectedRevision: (await run(submitted.id)).body.revision, comment: 'Wait for the bonus figures' }, 'finA');
    expect(financeRejects.body).toMatchObject({ status: 'calculated' });
    expect(financeRejects.body.history.at(-1)).toMatchObject({ action: 'rejected', levelName: 'Finance approval', submission: 2 });

    // A third submission needs both levels again.
    const third = await act(submitted.id, 'submit', { expectedRevision: financeRejects.body.revision });
    expect(third.body.approval.currentLevel).toBe(0);
    expect((await approve(submitted.id, 'finA')).body.code).toBe('PAY_RUN_LEVEL_ROLE_REQUIRED');
    // The same HR reviewer may review a new submission.
    expect((await approve(submitted.id, 'hrA2')).status).toBe(200);
    expect((await approve(submitted.id, 'finA')).body.status).toBe('approved');
  });

  test('a policy change does not touch a run already waiting: it keeps its snapshot', async () => {
    const template = await setUp();
    await usePolicy({ preset: 'hr_reviews_finance_approves' });
    const submitted = await submittedRun(template);
    await usePolicy({ preset: 'hr_approves' });
    expect((await approve(submitted.id, 'hrA2')).body).toMatchObject({ status: 'pending_approval', approval: { currentLevel: 1 } });
    expect((await approve(submitted.id, 'finA')).body.status).toBe('approved');
  });
});

describe('pay runs on a replica set: custom levels and the policy itself', () => {
  test('minimum approvals 2: two different people, the same person twice is refused', async () => {
    const template = await setUp();
    const policy = await usePolicy({
      requireSeparationOfDuties: true,
      levels: [{ name: 'Two HR signatures', roles: ['hr_manager', 'owner'], minimumApprovals: 2 }],
    });
    expect(policy.preset).toBe('custom');
    const submitted = await submittedRun(template);
    const first = await approve(submitted.id, 'hrA2');
    expect(first.body).toMatchObject({ status: 'pending_approval', approval: { currentLevel: 0 } });
    expect((await approve(submitted.id, 'hrA2')).body.code).toBe('PAY_RUN_ALREADY_APPROVED');
    expect((await approve(submitted.id, 'hrA')).body.code).toBe('PAY_RUN_SEPARATION_OF_DUTIES');
    const second = await approve(submitted.id, 'ownerA');
    expect(second.body.status).toBe('approved');
  });

  test('only an owner or admin saves the policy; a stale revision is a 409; bad levels are 400', async () => {
    expect((await call('PUT', '/pay-runs/approval-policy', { user: 'hrA', body: { preset: 'hr_approves', expectedRevision: 0 } })).status).toBe(403);
    expect((await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { preset: 'hr_reviews_finance_approves', expectedRevision: 0 } })).status).toBe(200);
    const stale = await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { preset: 'hr_approves', expectedRevision: 0 } });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAY_RUN_POLICY_CONFLICT', currentRevision: 1 });
    const invalid = await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { levels: [{ name: '', roles: ['ceo'], minimumApprovals: 9 }], expectedRevision: 1 } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.fieldErrors.map((error) => error.code).sort()).toEqual(['MINIMUM_APPROVALS', 'NAME_REQUIRED', 'UNKNOWN_ROLE']);
    expect(await PayrollApprovalPolicy.countDocuments({ organizationId: ORG_A, appliesTo: 'template_runs' })).toBe(1);
    // The legacy cycle policies are a different list.
    expect(await PayrollApprovalPolicy.countDocuments({ organizationId: ORG_A, appliesTo: { $ne: 'template_runs' } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The next month: change against the locked run, cumulative tax, leavers
// ---------------------------------------------------------------------------

describe('pay runs on a replica set: February after a locked January', () => {
  test('input changed, one-off line, leaver, and the tax carries on from January', async () => {
    const template = await setUp();
    const january = await submittedRun(template);
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');

    // Bayo's basic changes; Chidi (never paid) has their bank account approved; Ada gets a bonus.
    const bayo = await PayrollProfile.findOne({ organizationId: ORG_A, userId: 'syn-user-02' }).lean();
    expect((await call('PUT', '/pay-setup/employees/syn-user-02', { body: { templateId: template.id, payInputs: INPUTS('450000.00'), expectedRevision: bayo.paySetupRevision } })).status).toBe(200);
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-03' }, { $set: { bankAccounts: [{ ...BANK, accountNumber: '0000000003' }] } });

    const february = await calculatedRun(template, { month: 2, excluded: [], runInputs: { 'syn-user-01': { bonus: '50000.00' } } });
    const reasons = (userId) => rowOf(february, userId).delta.reasons.map((reason) => reason.code);
    expect(reasons('syn-user-01')).toEqual(['one_off_line']);
    expect(reasons('syn-user-02')).toEqual(['input_changed']);
    expect(reasons('syn-user-03')).toEqual(['no_previous_run']);
    expect(rowOf(february, 'syn-user-01').delta.previousNet).toBe('765250.00');
    expect(rowOf(february, 'syn-user-03').status).toBe('ok');

    // Same pay as January for Ada without the bonus: the same PAYE (cumulative).
    const plain = await act(february.id, 'calculate', { expectedRevision: february.revision, runInputs: { 'syn-user-01': {} } });
    expect(rowOf(plain.body, 'syn-user-01').totals).toMatchObject({ tax: '142250.00', net: '765250.00' });
    expect(rowOf(plain.body, 'syn-user-01').delta.netChange).toBe('0.00');

    // A leaver: Bayo leaves before February is approved.
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-02' }, { $set: { status: 'terminated' } });
    const withLeaver = await act(february.id, 'calculate', { expectedRevision: plain.body.revision });
    const leaver = rowOf(withLeaver.body, 'syn-user-02');
    expect(leaver).toMatchObject({ status: 'leaver', totals: null });
    expect(leaver.delta.reasons.map((reason) => reason.code)).toEqual(['leaver']);
    expect(withLeaver.body.totals).toMatchObject({ employees: 2, included: 2 });
    const submitted = await act(february.id, 'submit', { expectedRevision: withLeaver.body.revision });
    expect((await approve(submitted.body.id, 'hrA2')).body.status).toBe('approved');
    expect((await Payslip.find({ payrollRunId: february.id }).lean()).map((slip) => slip.userId).sort()).toEqual(['syn-user-01', 'syn-user-03']);
  });

  test('retracting January makes February stale at submit, and at approval (YTD changed)', async () => {
    const template = await setUp();
    const january = await submittedRun(template);
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');

    // Only an owner or admin retracts, with a comment.
    expect((await act(january.id, 'retract', { comment: 'Wrong month' }, 'hrA')).status).toBe(403);
    expect((await act(january.id, 'retract', {}, 'ownerA')).status).toBe(400);

    const february = await submittedRun(template, { month: 2 });
    const retracted = await act(january.id, 'retract', { comment: 'Retracted for a correction' }, 'ownerA');
    expect(retracted.status).toBe(200);
    expect(retracted.body).toMatchObject({ status: 'cancelled', retraction: { deletedPayslips: 2 } });
    expect(await Payslip.countDocuments({ payrollRunId: january.id })).toBe(0);

    // February was calculated with January's YTD: approving it now is refused.
    const refused = await approve(february.id, 'hrA2');
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('PAY_RUN_YTD_CHANGED');
    expect(await Payslip.countDocuments({ payrollRunId: february.id })).toBe(0);
    const rejected = await act(february.id, 'reject', { expectedRevision: (await run(february.id)).body.revision, comment: 'Recalculate after the January retraction' }, 'hrA2');
    expect(rejected.body.status).toBe('calculated');
    expect((await act(february.id, 'submit', { expectedRevision: rejected.body.revision })).body.code).toBe('PAY_RUN_STALE');

    // January can be run again: the retraction freed the month.
    const again = await createRun(template, { month: 1 });
    expect(again.status).toBe('draft');
  });
});

// ---------------------------------------------------------------------------
// Races: exactly one transition wins
// ---------------------------------------------------------------------------

describe('pay runs on a replica set: concurrent actions never both apply', () => {
  test('double submit', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    const results = await Promise.all([0, 1].map(() => act(calculated.id, 'submit', { expectedRevision: calculated.revision })));
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const stored = await PayrollRun.findById(calculated.id).lean();
    expect(stored.approvals.filter((entry) => entry.action === 'submitted')).toHaveLength(1);
    expect(stored.submission).toBe(1);
  });

  test('approve vs reject at the last level: one wins, payslips only if the approval won', async () => {
    for (let round = 0; round < 4; round += 1) {
      const db = mongoose.connection.db;
      for (const name of ['payrollprofiles', 'paytemplates', 'paytemplateversions', 'payslips', 'payrollruns', 'paytemplateassignmentguards']) await db.collection(name).deleteMany({});
      const template = await setUp();
      const submitted = await submittedRun(template);
      const [approved, rejected] = await Promise.all([
        act(submitted.id, 'approve', { expectedRevision: submitted.revision }, 'hrA2'),
        act(submitted.id, 'reject', { expectedRevision: submitted.revision, comment: 'Race' }, 'ownerA'),
      ]);
      expect([approved.status, rejected.status].sort()).toEqual([200, 409]);
      const stored = await PayrollRun.findById(submitted.id).lean();
      const slips = await Payslip.countDocuments({ payrollRunId: submitted.id });
      if (approved.status === 200) expect([stored.status, slips]).toEqual(['approved', 2]);
      else expect([stored.status, slips]).toEqual(['calculated', 0]);
    }
  });

  test('two finance approvers at the last level: one lock, payslips written once', async () => {
    const template = await setUp();
    await usePolicy({ preset: 'hr_reviews_finance_approves' });
    const submitted = await submittedRun(template);
    await approve(submitted.id, 'hrA2');
    const revision = (await run(submitted.id)).body.revision;
    const results = await Promise.all(['finA', 'finA2'].map((user) => act(submitted.id, 'approve', { expectedRevision: revision }, user)));
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await Payslip.countDocuments({ payrollRunId: submitted.id })).toBe(2);
    const stored = await PayrollRun.findById(submitted.id).lean();
    expect(stored.status).toBe('approved');
    expect(stored.approvals.filter((entry) => entry.action === 'approved')).toHaveLength(2);
  });

  test('two runs of different templates cannot pay one employee twice in a month', async () => {
    await seed();
    const first = await createTemplate('Template one');
    const second = await createTemplate('Template two');
    expect((await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: first.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 0 } })).status).toBe(200);
    const one = await calculatedRun(first, { excluded: [] });
    // Ada moves to the second template and is calculated in a second run.
    expect((await call('PUT', '/pay-setup/employees/syn-user-01', { body: { templateId: second.id, payInputs: FIXTURE_A_INPUTS, expectedRevision: 1 } })).status).toBe(200);
    const two = await calculatedRun(second, { excluded: [] });
    expect(rowOf(two, 'syn-user-01').blockers.map((blocker) => blocker.code)).toEqual(['ALREADY_IN_RUN']);
    expect(one.rows.map((row) => row.userId)).toEqual(['syn-user-01']);
  });
});

// ---------------------------------------------------------------------------
// Scope, and the phase 2 write deadline
// ---------------------------------------------------------------------------

describe('pay runs on a replica set: the salary-profile run routes refuse template runs', () => {
  const LEGACY = [
    ['POST', 'recalculate', {}],
    ['PUT', 'work-inputs', { employees: [] }],
    ['POST', 'submit-for-approval', {}],
    ['POST', 'approve', { comments: 'legacy approve' }],
    ['POST', 'finalize', {}],
    ['POST', 'process-payment', {}],
  ];

  test('every legacy write answers 409 PAY_RUN_TEMPLATE_ENGINE and changes nothing, in every state', async () => {
    const template = await setUp();
    await usePolicy({ preset: 'hr_reviews_finance_approves' });
    const calculated = await calculatedRun(template);
    const check = async (id, user) => {
      const before = await PayrollRun.findById(id).lean();
      for (const [method, action, body] of LEGACY) {
        const response = await call(method, `/runs/${id}/${action}`, { user, body });
        expect({ action, status: response.status, code: response.body?.code }).toEqual({ action, status: 409, code: 'PAY_RUN_TEMPLATE_ENGINE' });
      }
      const after = await PayrollRun.findById(id).lean();
      expect({ status: after.status, revision: after.revision, approvals: after.approval?.approvals?.length ?? 0 })
        .toEqual({ status: before.status, revision: before.revision, approvals: before.approval?.approvals?.length ?? 0 });
    };
    await check(calculated.id, 'hrA');
    await check(calculated.id, 'ownerA'); // the org admin override of the legacy approve does not apply
    const submitted = await act(calculated.id, 'submit', { expectedRevision: calculated.revision });
    expect(submitted.status).toBe(200);
    await check(calculated.id, 'ownerA');
    expect(await Payslip.countDocuments({ payrollRunId: calculated.id })).toBe(0);

    // The pay run API still works on it afterwards.
    expect((await approve(calculated.id, 'hrA2')).status).toBe(200);
    expect((await approve(calculated.id, 'finA')).body.status).toBe('approved');
    await check(calculated.id, 'ownerA');
    expect(await Payslip.countDocuments({ payrollRunId: calculated.id })).toBe(2);

    // Not a run id: 400 on every legacy write, never a CastError 500 (QA r1).
    // (not-a-run-id is 12 characters, which isValidObjectId would accept.)
    for (const id of ['bad-id', 'not-a-run-id']) {
      for (const [method, action, body] of [...LEGACY, ['POST', 'retract', { comments: 'x' }]]) {
        const response = await call(method, `/runs/${id}/${action}`, { user: 'ownerA', body });
        expect({ id, action, status: response.status, code: response.body?.code }).toEqual({ id, action, status: 400, code: 'INVALID_RUN_ID' });
      }
    }
  });

  test('finance approvers cannot use the legacy routes at all (403 before the engine check)', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    for (const [method, action, body] of LEGACY) {
      expect((await call(method, `/runs/${calculated.id}/${action}`, { user: 'finA', body })).status).toBe(403);
    }
  });
});

describe('pay runs on a replica set: lock-time checks (review S1, S3, S4)', () => {
  const blockerCodes = (body, userId) => rowOf(body, userId).blockers.map((blocker) => blocker.code);

  test('S1: a later month is blocked while an earlier month of the tax year is open, and refused at submit and at final approval', async () => {
    const template = await setUp();
    // January calculated (open): February's employees are blocked.
    const january = await calculatedRun(template, { month: 1 });
    const february = await createRun(template, { month: 2 });
    const calculated = await act(february.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'] });
    expect(calculated.status).toBe(200);
    expect(blockerCodes(calculated.body, 'syn-user-01')).toContain('EARLIER_PERIOD_OPEN');
    expect(rowOf(calculated.body, 'syn-user-01').blockers.find((blocker) => blocker.code === 'EARLIER_PERIOD_OPEN').message).toMatch(/January 2026/);
    expect((await act(february.id, 'submit', { expectedRevision: calculated.body.revision })).body.code).toBe('PAY_RUN_BLOCKED');

    // January approved: February recalculates clean, with January in its YTD.
    expect((await act(january.id, 'submit', { expectedRevision: january.revision })).status).toBe(200);
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
    const again = await act(february.id, 'calculate', { expectedRevision: calculated.body.revision });
    expect(blockerCodes(again.body, 'syn-user-01')).toEqual([]);
  });

  test('S1: an earlier month opened after the later one was calculated stops its submit and its final approval', async () => {
    const template = await setUp();
    const january = await createRun(template, { month: 1 }); // draft: not open yet
    const february = await calculatedRun(template, { month: 2 });
    expect(rowOf(february, 'syn-user-01').status).toBe('ok');
    const janCalculated = await act(january.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'] });
    expect(janCalculated.status).toBe(200);
    const refused = await act(february.id, 'submit', { expectedRevision: february.revision });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('PAY_RUN_EARLIER_PERIOD_OPEN');
    expect(refused.body.employees.map((employee) => employee.userId).sort()).toEqual(['syn-user-01', 'syn-user-02']);

    // Cancel January, submit February; reopen January meanwhile: the final approval refuses.
    expect((await act(january.id, 'cancel', { expectedRevision: janCalculated.body.revision })).status).toBe(200);
    expect((await act(february.id, 'submit', { expectedRevision: february.revision })).status).toBe(200);
    const january2 = await calculatedRun(template, { month: 1 });
    expect(january2.status).toBe('calculated');
    const locked = await approve(february.id, 'hrA2');
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('PAY_RUN_EARLIER_PERIOD_OPEN');
    expect(await Payslip.countDocuments({ payrollRunId: february.id })).toBe(0);
    expect((await run(february.id)).body.status).toBe('pending_approval');
  });

  test('S1: an earlier month cannot be calculated clean or approved once a later month is locked', async () => {
    const template = await setUp();
    const january = await createRun(template, { month: 1 });
    const february = await submittedRun(template, { month: 2 });
    expect((await approve(february.id, 'hrA2')).body.status).toBe('approved');
    const calculated = await act(january.id, 'calculate', { expectedRevision: 0, excludedUserIds: ['syn-user-03'] });
    expect(blockerCodes(calculated.body, 'syn-user-01')).toContain('LATER_PERIOD_LOCKED');
    expect((await act(january.id, 'submit', { expectedRevision: calculated.body.revision })).body.code).toBe('PAY_RUN_BLOCKED');
  });

  test('S3: a payslip for the same month from another run (a legacy one) stops the submit and the final approval', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    const legacy = { organizationId: ORG_A, userId: 'syn-user-02', payPeriod: { year: 2026, month: 1 }, status: 'approved', payrollRunId: new mongoose.Types.ObjectId() };
    const { insertedId } = await mongoose.connection.db.collection('payslips').insertOne({ ...legacy });
    const refused = await act(calculated.id, 'submit', { expectedRevision: calculated.revision });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('PAY_RUN_EMPLOYEE_ALREADY_PAID');
    expect(refused.body.employees).toEqual([{ userId: 'syn-user-02', name: 'Bayo Sample' }]);

    await mongoose.connection.db.collection('payslips').deleteOne({ _id: insertedId });
    expect((await act(calculated.id, 'submit', { expectedRevision: calculated.revision })).status).toBe(200);
    await mongoose.connection.db.collection('payslips').insertOne({ ...legacy });
    const locked = await approve(calculated.id, 'hrA2');
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('PAY_RUN_EMPLOYEE_ALREADY_PAID');
    expect(await Payslip.countDocuments({ payrollRunId: calculated.id })).toBe(0);
  });

  test('S4: a bank account or joining date change after the calculation makes the run stale at submit and at final approval', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'employeeInfo.dateOfJoining': new Date('2026-01-15') } });
    const stale = await act(calculated.id, 'submit', { expectedRevision: calculated.revision });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('PAY_RUN_STALE');
    expect(stale.body.employees.map((employee) => employee.userId)).toEqual(['syn-user-01']);

    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { 'employeeInfo.dateOfJoining': new Date('2024-03-01') } });
    expect((await act(calculated.id, 'submit', { expectedRevision: calculated.revision })).status).toBe(200);
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-02' }, { $set: { 'bankAccounts.0.isVerified': false } });
    const locked = await approve(calculated.id, 'hrA2');
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('PAY_RUN_STALE');
    expect(locked.body.employees.map((employee) => employee.userId)).toEqual(['syn-user-02']);
    expect(await Payslip.countDocuments({ payrollRunId: calculated.id })).toBe(0);
  });
  test('D2: a salary-profile run for a locked template month pays nobody twice', async () => {
    const employerEntityService = require('../PayrollEmployerEntityService');
    const organizationCurrencyService = require('../OrganizationCurrencyService');
    const PayrollEngineService = require('../PayrollEngineService');
    const engine = new PayrollEngineService();
    jest.spyOn(employerEntityService, 'assertRunEntity').mockResolvedValue({ entity: null, readiness: null });
    jest.spyOn(employerEntityService, 'assertProfileAssignment').mockImplementation(() => {});
    jest.spyOn(organizationCurrencyService, 'assertPaymentCurrency').mockResolvedValue(undefined);

    const template = await setUp();
    const january = await submittedRun(template, { month: 1 });
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
    // Bayo comes off the template after January locked; both still carry a
    // salary-profile basic and the "include in next run" flag (migrated data).
    expect((await call('DELETE', '/pay-setup/employees/syn-user-02/template?expectedRevision=1')).status).toBe(200);
    const entityId = new mongoose.Types.ObjectId();
    await PayrollProfile.updateMany({ organizationId: ORG_A, userId: { $in: ['syn-user-01', 'syn-user-02'] } }, {
      $set: { employerEntityId: entityId, basicSalary: 400000, isActive: true, 'payrollFlags.includeInNextRun': true, payFrequency: 'monthly' },
    });
    const legacy = await PayrollRun.create({
      organizationId: ORG_A, employerEntityId: entityId, runNumber: 'PR-LEGACY-D2', status: 'draft', createdBy: 'hr-a',
      payPeriod: { type: 'monthly', year: 2026, month: 1, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31'), paymentDate: new Date('2026-01-31') },
    });
    await engine.calculateRun(legacy._id, ORG_A);
    const calculated = await PayrollRun.findById(legacy._id).lean();
    const employees = (calculated.employees || []).map((row) => ({ userId: row.userId, status: row.status }));
    // Ada is still on the template: not in the legacy run at all.
    expect(employees.find((row) => row.userId === 'syn-user-01')).toBeUndefined();
    // Bayo was paid for January by the template run: an error, no payslip.
    expect(employees.find((row) => row.userId === 'syn-user-02')).toEqual({ userId: 'syn-user-02', status: 'error' });
    expect((calculated.errors || []).find((error) => error.userId === 'syn-user-02')?.errorType).toBe('ALREADY_PAID_THIS_PERIOD');
    expect(await Payslip.countDocuments({ payrollRunId: legacy._id })).toBe(0);
    expect(await Payslip.countDocuments({ organizationId: ORG_A, 'payPeriod.year': 2026, 'payPeriod.month': 1 })).toBe(2);
  });

  test('D3: an earlier month cannot be retracted while a later month of the tax year is locked; the legacy route refuses template runs outright', async () => {
    const template = await setUp();
    const january = await submittedRun(template, { month: 1 });
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
    const february = await submittedRun(template, { month: 2 });
    expect((await approve(february.id, 'hrA2')).body.status).toBe('approved');

    const viaPayRuns = await act(january.id, 'retract', { comment: 'Wrong January figures' }, 'ownerA');
    expect(viaPayRuns.status).toBe(409);
    expect(viaPayRuns.body.code).toBe('PAY_RUN_LATER_PERIOD_LOCKED');
    expect(viaPayRuns.body.error).toMatch(/February 2026/);
    expect(viaPayRuns.body.employees.map((employee) => employee.userId).sort()).toEqual(['syn-user-01', 'syn-user-02']);
    // The legacy route does not retract template runs at all (QA r1 #3).
    const viaLegacy = await call('POST', `/runs/${january.id}/retract`, { user: 'ownerA', body: { comments: 'Wrong January figures' } });
    expect(viaLegacy.status).toBe(409);
    expect(viaLegacy.body.code).toBe('PAY_RUN_TEMPLATE_ENGINE');
    expect((await run(january.id)).body.status).toBe('approved');
    expect(await Payslip.countDocuments({ payrollRunId: january.id })).toBe(2);

    // Later month first, then the earlier one.
    expect((await act(february.id, 'retract', { comment: 'Redo February' }, 'ownerA')).status).toBe(200);
    expect((await act(january.id, 'retract', { comment: 'Redo January' }, 'ownerA')).status).toBe(200);
    expect(await Payslip.countDocuments({ payrollRunId: { $in: [january.id, february.id] } })).toBe(0);
  });

  test('R1: retracting January while February locks: never both, and February never counts a January that is gone (8 rounds)', async () => {
    const outcomes = new Set();
    // Template runs retract through pay-runs only; the legacy route refuses
    // them before anything is read (QA r1 #3, tested below).
    const retract = (_round, id) => act(id, 'retract', { comment: 'Redo January' }, 'ownerA');
    for (let round = 0; round < 8; round += 1) {
      for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
        'paysetupchanges', 'payrollruns', 'payrollapprovalpolicies', 'payrollsequences']) {
        await mongoose.connection.db.collection(name).deleteMany({});
      }
      const template = await setUp();
      const january = await submittedRun(template, { month: 1 });
      expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
      const february = await submittedRun(template, { month: 2 });
      const [retracted, locked] = await Promise.all([
        retract(round, january.id),
        act(february.id, 'approve', { expectedRevision: february.revision }, 'hrA2'),
      ]);
      outcomes.add(`${retracted.status}/${locked.status}`);
      expect([retracted.status, locked.status]).not.toEqual([200, 200]);
      const januaryAfter = await PayrollRun.findById(january.id).lean();
      const februaryAfter = await PayrollRun.findById(february.id).lean();
      if (februaryAfter.status === 'approved') {
        // February counted January: January must still be there, payslips and all.
        expect(retracted.body.code).toBe('PAY_RUN_LATER_PERIOD_LOCKED');
        expect(januaryAfter.status).toBe('approved');
        expect(await Payslip.countDocuments({ payrollRunId: january.id })).toBe(2);
        // February's tax took January's into its year to date.
        const ada = februaryAfter.templateResults.find((row) => row.userId === 'syn-user-01');
        expect(ada.ytdBeforeMinor).toMatchObject({ tax: 14225000, periods: 1 });
      } else {
        expect(januaryAfter.status).toBe('cancelled');
        expect(['PAY_RUN_YTD_CHANGED', 'PAY_RUN_CONFLICT']).toContain(locked.body.code);
        expect(await Payslip.countDocuments({ payrollRunId: february.id })).toBe(0);
      }
    }
    // Both orders can win; what matters is that one always loses. Logged so a
    // run shows which orders and routes were actually exercised (review N-d).
    console.info('R1 race outcomes (retract/lock):', [...outcomes].sort().join(', '));
    expect([...outcomes].every((outcome) => outcome !== '200/200')).toBe(true);
  });

  test('QA r1 #3: the legacy retract refuses template runs and changes nothing; pay-runs retract moves the revision', async () => {
    const template = await setUp();
    const january = await submittedRun(template, { month: 1 });
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
    const before = await PayrollRun.findById(january.id).lean();

    // No comment, no later month: the route that used to cancel it.
    for (const body of [{}, { comments: 'Legacy retract' }]) {
      const legacy = await call('POST', `/runs/${january.id}/retract`, { user: 'ownerA', body });
      expect(legacy.status).toBe(409);
      expect(legacy.body.code).toBe('PAY_RUN_TEMPLATE_ENGINE');
    }
    // The service itself refuses too, so the cycle retract path cannot either.
    const retractionService = require('../PayrollRetractionService'); // the shared instance the cycle service uses
    await expect(retractionService.retractRun({ runId: january.id, organizationId: ORG_A, adminId: 'owner-a', adminName: 'Owner', comments: 'x' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'PAY_RUN_TEMPLATE_ENGINE' });
    const unchanged = await PayrollRun.findById(january.id).lean();
    expect(unchanged.status).toBe('approved');
    expect(unchanged.revision).toBe(before.revision);
    expect(await Payslip.countDocuments({ payrollRunId: january.id })).toBe(2);

    // A calculated template run: refused too, still calculated.
    const february = await createRun(template, { month: 2 });
    const calculated = await act(february.id, 'calculate', { expectedRevision: 0 });
    expect(calculated.status).toBe(200);
    const legacyCalculated = await call('POST', `/runs/${february.id}/retract`, { user: 'ownerA', body: { comments: 'Legacy retract' } });
    expect(legacyCalculated.status).toBe(409);
    expect(legacyCalculated.body.code).toBe('PAY_RUN_TEMPLATE_ENGINE');
    expect((await PayrollRun.findById(february.id).lean()).status).toBe('calculated');

    // The pay-runs route still retracts it, with a comment, and the revision moves on.
    const retracted = await act(january.id, 'retract', { comment: 'Retracted for a correction' }, 'ownerA');
    expect(retracted.status).toBe(200);
    expect(retracted.body.status).toBe('cancelled');
    expect(retracted.body.revision).toBeGreaterThan(before.revision);
    expect(await Payslip.countDocuments({ payrollRunId: january.id })).toBe(0);
  });

  test('N3: an employee who moved to another template is not a leaver; one who left is', async () => {
    const template = await setUp();
    const other = await createTemplate('Synthetic Contractors');
    const january = await submittedRun(template, { month: 1 });
    expect((await approve(january.id, 'hrA2')).body.status).toBe('approved');
    const moved = await call('PUT', '/pay-setup/employees/syn-user-02', { body: { templateId: other.id, payInputs: EMPLOYEES[1].inputs, expectedRevision: 1 } });
    expect(moved.status).toBe(200);
    await PayrollProfile.updateOne({ organizationId: ORG_A, userId: 'syn-user-01' }, { $set: { status: 'terminated' } });
    const february = await createRun(template, { month: 2 });
    const calculated = await act(february.id, 'calculate', { expectedRevision: 0 });
    expect(calculated.status).toBe(200);
    const leavers = calculated.body.rows.filter((row) => row.status === 'leaver').map((row) => row.userId);
    expect(leavers).toEqual(['syn-user-01']);
  });
});

describe('pay runs on a replica set: organization scope', () => {
  test('another organization cannot read or act on the run', async () => {
    const template = await setUp();
    const calculated = await calculatedRun(template);
    expect((await run(calculated.id, 'hrB')).status).toBe(404);
    expect((await act(calculated.id, 'submit', { expectedRevision: calculated.revision }, 'hrB')).status).toBe(404);
    expect((await call('GET', '/pay-runs', { user: 'hrB' })).body.runs).toEqual([]);
    expect((await call('POST', '/pay-runs', { user: 'hrB', body: { year: 2026, month: 1, templateIds: [template.id] } })).status).toBe(404);
  });
});

describe('pay runs on a replica set: a database that stops answering', () => {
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

  test('frozen on the payslip insert of the final approval: 503 "not saved", no payslip and the run still waits', async () => {
    const template = await setUp();
    const submitted = await submittedRun(template);
    await freeze('insert');
    const response = await act(submitted.id, 'approve', { expectedRevision: submitted.revision }, 'hrA2');
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('PAY_TEMPLATE_UNAVAILABLE');
    expect(response.body.error).toMatch(/was not changed/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + 1000);
    await thaw();
    await settle();
    expect(await Payslip.countDocuments({ payrollRunId: submitted.id })).toBe(0);
    const stored = await PayrollRun.findById(submitted.id).lean();
    expect(stored).toMatchObject({ status: 'pending_approval', revision: submitted.revision });
    expect((await act(submitted.id, 'approve', { expectedRevision: submitted.revision }, 'hrA2')).body.status).toBe('approved');
  });

  test('frozen on the calculation write: 503, and the run stays a draft', async () => {
    const template = await setUp();
    const created = await createRun(template);
    await freeze('findAndModify', { skip: 0, times: 1 });
    const response = await act(created.id, 'calculate', { expectedRevision: 0 });
    expect(response.status).toBe(503);
    await thaw();
    await settle();
    expect(await PayrollRun.findById(created.id).lean()).toMatchObject({ status: 'draft', revision: 0 });
  });

  test('review S-1: the write commits and the input-definition read after it freezes: still 200 with the saved run', async () => {
    const template = await setUp();
    const created = await createRun(template);
    // Only the post-write lookup selects 'inputs name'; it never answers.
    const realFind = PayTemplate.find;
    const stalledReads = [];
    jest.spyOn(PayTemplate, 'find').mockImplementation(function find(...args) {
      const query = realFind.apply(this, args);
      const realSelect = query.select.bind(query);
      query.select = (fields) => {
        if (fields !== 'inputs name') return realSelect(fields);
        stalledReads.push(fields);
        return { lean: () => new Promise(() => {}) };
      };
      return query;
    });
    const response = await act(created.id, 'calculate', { expectedRevision: 0 });
    expect(stalledReads).toHaveLength(1);
    expect(response.status).toBe(200);
    expect(response.elapsed).toBeLessThan(LIMIT_MS);
    expect(response.body).toMatchObject({ status: 'calculated', revision: 1, runInputDefs: [] });
    expect(rowOf(response.body, 'syn-user-01').totals.net).toBe('765250.00');
    jest.restoreAllMocks();
    // Saved, and the next GET has the definitions.
    const fetched = await run(created.id);
    expect(fetched.body).toMatchObject({ status: 'calculated', revision: 1 });
    expect(fetched.body.runInputDefs[0].inputs.length).toBeGreaterThan(0);
  });

  test('frozen policy save: 503 and no policy', async () => {
    await freeze('insert');
    const response = await call('PUT', '/pay-runs/approval-policy', { user: 'ownerA', body: { preset: 'hr_reviews_finance_approves', expectedRevision: 0 } });
    expect(response.status).toBe(503);
    await thaw();
    await settle();
    expect(await PayrollApprovalPolicy.countDocuments({ appliesTo: 'template_runs' })).toBe(0);
  });
});
