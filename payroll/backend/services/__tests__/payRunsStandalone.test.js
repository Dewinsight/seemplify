/**
 * SS-16 phase 4 review S2 and S6: pay runs on a STANDALONE mongod (no replica
 * set, so no transactions: the local development path).
 *
 * - S2: two final approvals at once: exactly one wins, and the loser never
 *   deletes the winner's payslips (the run is claimed before any payslip is
 *   written; a cleanup removes only its own attempt's).
 * - S6 / D1: once the deadline has passed, nothing more is written: every
 *   write (sequence, run, claim, payslips) checks it right before it is sent.
 *
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const { describeActor } = require('../payRunAccess');
const PayrollSequence = require('../../models/PayrollSequence');
const payTemplatesRouter = require('../../routes/payTemplates');
const paySetupRouter = require('../../routes/paySetup');
const payRunsRouter = require('../../routes/payRuns');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const payRunService = require('../PayRunService');

jest.setTimeout(300000);

const ORG = 'org-standalone-pay-runs';
const USERS = {
  hr: { id: 'hr-s', sub: 'hr-s', name: 'HR', currentOrganization: { id: ORG, role: 'hr_manager' } },
  hr2: { id: 'hr-s2', sub: 'hr-s2', name: 'HR Two', currentOrganization: { id: ORG, role: 'hr_manager' } },
  owner: { id: 'owner-s', sub: 'owner-s', name: 'Owner', currentOrganization: { id: ORG, role: 'owner' } },
};
const INPUTS = (basic) => ({
  basic, housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001',
});
const EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', inputs: INPUTS('500000.00') },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', inputs: INPUTS('400000.00') },
];

let mongod;
let server;
let baseUrl;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' } });
  await mongoose.connect(mongod.getUri('payroll_pay_runs_standalone_test'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PayrollApprovalPolicy.init()]);
  expect(await PayTemplate.supportsTransactions(PayTemplate.db)).toBe(false);

  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs'], payTemplateWriteDeadline);
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user'] || 'hr'])) }; next(); });
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  app.use('/api/payroll/pay-runs', payRunsRouter);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  const { db } = mongoose.connection;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
    'paysetupchanges', 'payrollruns', 'payrollapprovalpolicies', 'payrollsequences']) {
    await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

async function call(method, route, { user = 'hr', body } = {}) {
  const headers = { 'x-test-user': user };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json };
}

/** Two employees on the standard template, a January run submitted ("HR approves"). */
async function submittedJanuary() {
  await PayrollProfile.insertMany(EMPLOYEES.map((employee) => ({
    userId: employee.userId, organizationId: ORG, basicSalary: 0, status: 'active',
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId, dateOfJoining: new Date('2024-03-01') },
    bankAccounts: [{ isPrimary: true, accountName: 'Synthetic Account', accountNumber: `00000000${employee.employeeId.slice(-2)}`, bankName: 'GT Bank', branchCode: '058', isVerified: true }],
  })));
  const template = (await call('POST', '/pay-templates', { body: { starter: 'ng-standard' } })).body.template;
  for (const employee of EMPLOYEES) {
    expect((await call('PUT', `/pay-setup/employees/${employee.userId}`, { body: { templateId: template.id, payInputs: employee.inputs, expectedRevision: 0 } })).status).toBe(200);
  }
  const created = await call('POST', '/pay-runs', { body: { year: 2026, month: 1, templateIds: [template.id] } });
  expect(created.status).toBe(201);
  expect((await call('GET', `/pay-runs/${created.body.id}`)).body).toMatchObject({ status: 'draft', assignedEmployees: EMPLOYEES.length, totals: { employees: 0 } });
  const calculated = await call('POST', `/pay-runs/${created.body.id}/calculate`, { body: { expectedRevision: 0 } });
  expect(calculated.status).toBe(200);
  const submitted = await call('POST', `/pay-runs/${created.body.id}/submit`, { body: { expectedRevision: calculated.body.revision } });
  expect(submitted.status).toBe(200);
  return { template, run: submitted.body };
}

/** The 503 after a guarded write went out: "may or may not have been saved" (review N1). */
const UNCONFIRMED_503 = { statusCode: 503, code: 'PAY_TEMPLATE_UNAVAILABLE', cause: { outcome: 'unknown' } };

/** A deadline that passes the moment `model.method` is called, as if the database stalled there. */
function deadlineThatExpiresOn(model, method) {
  const deadline = PayTemplate.createWriteDeadline(PayTemplate.db);
  let expired = false;
  const original = deadline.expired.bind(deadline);
  deadline.expired = () => expired || original();
  const real = model[method];
  deadline.stalled = jest.spyOn(model, method).mockImplementation(function stalled(...args) { expired = true; return real.apply(this, args); });
  return deadline;
}

describe('pay runs on a standalone server', () => {
  test('S2: two final approvals at once, five times over: one wins, payslips written once and never removed by the loser', async () => {
    for (let round = 0; round < 5; round += 1) {
      await mongoose.connection.db.collection('payrollruns').deleteMany({});
      await mongoose.connection.db.collection('payslips').deleteMany({});
      if (round === 0) await submittedJanuary();
      else {
        const template = await PayTemplate.findOne({ organizationId: ORG }).lean();
        const created = await call('POST', '/pay-runs', { body: { year: 2026, month: 1, templateIds: [String(template._id)] } });
        const calculated = await call('POST', `/pay-runs/${created.body.id}/calculate`, { body: { expectedRevision: 0 } });
        expect((await call('POST', `/pay-runs/${created.body.id}/submit`, { body: { expectedRevision: calculated.body.revision } })).status).toBe(200);
      }
      const run = await PayrollRun.findOne({ organizationId: ORG }).lean();
      const results = await Promise.all(['hr2', 'owner'].map((user) => call('POST', `/pay-runs/${run._id}/approve`, { user, body: { expectedRevision: run.revision } })));
      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
      const after = await PayrollRun.findById(run._id).lean();
      expect(after.status).toBe('approved');
      expect(await Payslip.countDocuments({ payrollRunId: run._id })).toBe(2);
      expect(after.employees.every((employee) => employee.payslipId)).toBe(true);
    }
  });

  test('S2: a lock that fails after claiming the run removes only its own payslips and leaves the run waiting', async () => {
    const { run } = await submittedJanuary();
    jest.spyOn(Payslip, 'insertMany').mockImplementationOnce(async function partial(docs, options) {
      await Payslip.collection.insertOne(Payslip.hydrate(docs[0]).toObject());
      throw Object.assign(new Error('synthetic failure after the first payslip'), { code: 'SYNTHETIC' });
    });
    const failed = await call('POST', `/pay-runs/${run.id}/approve`, { user: 'hr2', body: { expectedRevision: run.revision } });
    expect(failed.status).toBe(500);
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(0);
    const after = await PayrollRun.findById(run.id).lean();
    expect(after.status).toBe('pending_approval');
    // The claim moved the revision on: the next approval reloads and succeeds.
    const retried = await call('POST', `/pay-runs/${run.id}/approve`, { user: 'hr2', body: { expectedRevision: after.revision } });
    expect(retried.status).toBe(200);
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(2);
  });

  test('S6: a deadline passed during the reads of a new run writes nothing, not even the run number', async () => {
    const { template } = await submittedJanuary();
    const sequencesBefore = await mongoose.connection.db.collection('payrollsequences').find().toArray();
    const deadline = deadlineThatExpiresOn(PayTemplate, 'find');
    await expect(payRunService.createRun(ORG, { year: 2026, month: 2, templateIds: [template.id] }, { userId: 'hr-s', name: 'HR' }, { deadline })).rejects.toMatchObject({ statusCode: 503, code: 'PAY_TEMPLATE_UNAVAILABLE', cause: { outcome: 'not_saved' } });
    expect(deadline.stalled).toHaveBeenCalled();
    expect(await mongoose.connection.db.collection('payrollsequences').find().toArray()).toEqual(sequencesBefore);
    expect(await PayrollRun.countDocuments({ 'payPeriod.month': 2 })).toBe(0);
  });

  test('S6: a deadline passed during the reads of the final approval writes nothing: no claim, no payslip number, no payslip', async () => {
    const { run } = await submittedJanuary();
    const before = await PayrollRun.findById(run.id).lean();
    const sequencesBefore = await mongoose.connection.db.collection('payrollsequences').find().toArray();
    const deadline = deadlineThatExpiresOn(PayTemplateVersion, 'find');
    await expect(payRunService.approveRun(ORG, run.id, { expectedRevision: run.revision }, describeActor({ session: { user: USERS.hr2 } }), { deadline })).rejects.toMatchObject({ statusCode: 503, code: 'PAY_TEMPLATE_UNAVAILABLE', cause: { outcome: 'not_saved' } });
    expect(deadline.stalled).toHaveBeenCalled();
    expect(await mongoose.connection.db.collection('payrollsequences').find().toArray()).toEqual(sequencesBefore);
    const after = await PayrollRun.findById(run.id).lean();
    expect({ status: after.status, revision: after.revision, lockAttempt: after.lockAttempt }).toEqual({ status: before.status, revision: before.revision, lockAttempt: before.lockAttempt });
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(0);
  });

  // The actor the route builds from the session, so the approval policy accepts it.
  const hr2 = describeActor({ session: { user: USERS.hr2 } });

  test('D1: a deadline that passes during the run number write: the run itself is not created', async () => {
    const { template } = await submittedJanuary();
    const deadline = deadlineThatExpiresOn(PayrollSequence, 'findOneAndUpdate');
    await expect(payRunService.createRun(ORG, { year: 2026, month: 2, templateIds: [template.id] }, { userId: 'hr-s', name: 'HR' }, { deadline })).rejects.toMatchObject(UNCONFIRMED_503);
    expect(deadline.stalled).toHaveBeenCalledTimes(1);
    expect(await PayrollRun.countDocuments({ 'payPeriod.month': 2 })).toBe(0);
  });

  test('D1: a deadline that passes during the final approval claim: no payslip number, no payslip', async () => {
    const { run } = await submittedJanuary();
    const sequencesBefore = await mongoose.connection.db.collection('payrollsequences').find().toArray();
    const deadline = deadlineThatExpiresOn(PayrollRun, 'findOneAndUpdate');
    await expect(payRunService.approveRun(ORG, run.id, { expectedRevision: run.revision }, hr2, { deadline })).rejects.toMatchObject(UNCONFIRMED_503);
    expect(deadline.stalled).toHaveBeenCalledTimes(1);
    // The claim went out (it was the stalled write), and nothing after it did.
    const claimed = await PayrollRun.findById(run.id).lean();
    expect(claimed.lockAttempt).toEqual(expect.any(String));
    expect(claimed.revision).toBe(run.revision + 1);
    expect(await mongoose.connection.db.collection('payrollsequences').find().toArray()).toEqual(sequencesBefore);
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(0);
    expect((await PayrollRun.findById(run.id).lean()).status).toBe('pending_approval');
  });

  test('D1: a deadline that passes during the payslip number write: no payslip, the run still waits', async () => {
    const { run } = await submittedJanuary();
    const deadline = deadlineThatExpiresOn(PayrollSequence, 'findOneAndUpdate');
    await expect(payRunService.approveRun(ORG, run.id, { expectedRevision: run.revision }, hr2, { deadline })).rejects.toMatchObject(UNCONFIRMED_503);
    expect(deadline.stalled).toHaveBeenCalledTimes(1);
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(0);
    expect((await PayrollRun.findById(run.id).lean()).status).toBe('pending_approval');
  });

  test('N-C: a lock whose own transition fails removes exactly its payslips, not ones another attempt wrote', async () => {
    const { run } = await submittedJanuary();
    const foreign = { _id: new mongoose.Types.ObjectId(), organizationId: ORG, payrollRunId: new mongoose.Types.ObjectId(run.id), userId: 'someone-else', payPeriod: { year: 2026, month: 1 }, status: 'approved' };
    await mongoose.connection.db.collection('payslips').insertOne(foreign);
    const realUpdate = PayrollRun.findOneAndUpdate.bind(PayrollRun);
    let calls = 0;
    jest.spyOn(PayrollRun, 'findOneAndUpdate').mockImplementation((...args) => {
      calls += 1;
      // The claim succeeds; the final transition finds the run moved on.
      if (calls === 2) return { lean: async () => null };
      return realUpdate(...args);
    });
    const failed = await call('POST', `/pay-runs/${run.id}/approve`, { user: 'hr2', body: { expectedRevision: run.revision } });
    expect(failed.status).toBe(409);
    const left = await mongoose.connection.db.collection('payslips').find({ payrollRunId: new mongoose.Types.ObjectId(run.id) }).toArray();
    expect(left.map((slip) => String(slip._id))).toEqual([String(foreign._id)]);
  });

  test('review S1: a cleanup whose run read outlasts the deadline deletes nothing once the deadline has passed', async () => {
    const { run } = await submittedJanuary();
    const deadline = PayTemplate.createWriteDeadline(PayTemplate.db);
    let expired = false;
    let transitionFailed = false;
    const original = deadline.expired.bind(deadline);
    deadline.expired = () => expired || original();
    const realUpdate = PayrollRun.findOneAndUpdate.bind(PayrollRun);
    let calls = 0;
    jest.spyOn(PayrollRun, 'findOneAndUpdate').mockImplementation((...args) => {
      calls += 1;
      // The claim succeeds; the final transition finds the run moved on, so the cleanup runs.
      if (calls === 2) { transitionFailed = true; return { lean: async () => null }; }
      return realUpdate(...args);
    });
    const realFindOne = PayrollRun.findOne;
    let readsAfterFailure = 0;
    const cleanupRead = jest.spyOn(PayrollRun, 'findOne').mockImplementation(function stalled(...args) {
      // First read: transition() loads the run for the conflict answer. Second:
      // the cleanup's run read, which stalls past the deadline.
      if (transitionFailed) { readsAfterFailure += 1; if (readsAfterFailure === 2) expired = true; }
      return realFindOne.apply(this, args);
    });
    const deleteMany = jest.spyOn(Payslip, 'deleteMany');
    await expect(payRunService.approveRun(ORG, run.id, { expectedRevision: run.revision }, describeActor({ session: { user: USERS.hr2 } }), { deadline }))
      .rejects.toMatchObject({ statusCode: 409 });
    expect(transitionFailed).toBe(true);
    expect(cleanupRead).toHaveBeenCalled();
    expect(readsAfterFailure).toBe(2);
    expect(deleteMany).not.toHaveBeenCalled();
    // Left for the manual repair the N2 note describes; never deleted after the answer went out.
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(2);
  });
});

/**
 * SS-16 phase 5 on a standalone server: the bank file log and mark paid are
 * writes too. Two at once: one wins. A deadline that has passed: nothing
 * more is written (every write right after beforeWrite()).
 */
describe('phase 5 outputs on a standalone server', () => {
  const outputService = require('../PayRunOutputService');
  const hrActor = () => describeActor({ session: { user: USERS.hr } });

  async function approvedJanuary() {
    const { run } = await submittedJanuary();
    const approved = await call('POST', `/pay-runs/${run.id}/approve`, { user: 'hr2', body: { expectedRevision: run.revision } });
    expect(approved.status).toBe(200);
    return approved.body;
  }

  test('two exports and two marks at once: one of each wins; payslips paid once', async () => {
    const run = await approvedJanuary();
    const exports = await Promise.all([0, 1].map(() => call('POST', `/pay-runs/${run.id}/bank-file`, { body: { expectedRevision: run.revision, fileType: 'csv' } })));
    expect(exports.map((result) => result.status).sort()).toEqual([200, 409]);
    const exported = await PayrollRun.findById(run.id).lean();
    expect(exported).toMatchObject({ status: 'exported', revision: run.revision + 1 });
    expect(exported.bankExports).toHaveLength(1);
    const update = jest.spyOn(Payslip, 'updateMany');
    const marks = await Promise.all(['hr', 'hr2'].map((user) => call('POST', `/pay-runs/${run.id}/mark-paid`, { user, body: { expectedRevision: exported.revision, paidAt: '2026-01-31' } })));
    expect(marks.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(await Payslip.countDocuments({ payrollRunId: run.id, status: 'paid' })).toBe(2);
  });

  test('a deadline passed during the bank file reads writes no export log', async () => {
    const run = await approvedJanuary();
    const deadline = deadlineThatExpiresOn(PayrollProfile, 'find');
    await expect(outputService.exportBankFile(ORG, run.id, { expectedRevision: run.revision }, hrActor(), { deadline }))
      .rejects.toMatchObject({ statusCode: 503, code: 'PAY_TEMPLATE_UNAVAILABLE', cause: { outcome: 'not_saved' } });
    expect(deadline.stalled).toHaveBeenCalled();
    const after = await PayrollRun.findById(run.id).lean();
    expect(after).toMatchObject({ status: 'approved', revision: run.revision });
    expect(after.bankExports || []).toHaveLength(0);
  });

  test('a deadline that passes during the paid write of the run: the payslips are not touched after it; marking paid again finishes them (review S1)', async () => {
    const run = await approvedJanuary();
    const deadline = deadlineThatExpiresOn(PayrollRun, 'findOneAndUpdate');
    const update = jest.spyOn(Payslip, 'updateMany');
    await expect(outputService.markPaid(ORG, run.id, { expectedRevision: run.revision, paidAt: '2026-01-31' }, hrActor(), { deadline }))
      .rejects.toMatchObject(UNCONFIRMED_503);
    expect(deadline.stalled).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(await Payslip.countDocuments({ payrollRunId: run.id, status: 'paid' })).toBe(0);
    // The run's write did land: paid, its payslips not. A retry (same old
    // revision, as after a lost answer) finishes them and answers 200.
    update.mockRestore();
    deadline.stalled.mockRestore();
    expect((await PayrollRun.findById(run.id).lean()).status).toBe('paid');
    // What a reloaded page sees (delta review S-b): the repair is offered.
    const reloaded = await call('GET', `/pay-runs/${run.id}`);
    expect(reloaded.body.actions).toMatchObject({ canMarkPaid: false, canFinishMarkPaid: true });
    expect((await call('GET', `/pay-runs/${run.id}/outputs`)).body.payslips).toMatchObject({ count: 2, unpaid: 2 });
    const retry = await call('POST', `/pay-runs/${run.id}/mark-paid`, { body: { expectedRevision: reloaded.body.revision, paidAt: '2026-01-31' } });
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ status: 'paid', alreadyPaid: true });
    expect(await Payslip.countDocuments({ payrollRunId: run.id, status: { $ne: 'paid' } })).toBe(0);
    expect((await call('GET', `/pay-runs/${run.id}/outputs`)).body.payslips).toMatchObject({ count: 2, unpaid: 0 });
  });

  test('delta S-a: retraction needs a transaction, so on a standalone server it is refused and changes nothing (no race to lose)', async () => {
    const run = await approvedJanuary();
    const exported = await call('POST', `/pay-runs/${run.id}/bank-file`, { body: { expectedRevision: run.revision, fileType: 'csv' } });
    expect(exported.status).toBe(200);
    const before = await PayrollRun.findById(run.id).lean();
    const slips = await Payslip.countDocuments({ payrollRunId: run.id });
    // Without the confirmation: the guard refuses first.
    const unconfirmed = await call('POST', `/pay-runs/${run.id}/retract`, { user: 'owner', body: { comment: 'Wrong bonus' } });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.code).toBe('PAY_RUN_RETRACT_EXPORTED');
    // With it: no transaction on a standalone server, so nothing happens.
    const confirmed = await call('POST', `/pay-runs/${run.id}/retract`, { user: 'owner', body: { comment: 'Wrong bonus', bankFileNotUploaded: true } });
    expect(confirmed.status).toBeGreaterThanOrEqual(400);
    const after = await PayrollRun.findById(run.id).lean();
    expect(after).toMatchObject({ status: 'exported', revision: before.revision });
    expect(after.bankExports).toHaveLength(1);
    expect(await Payslip.countDocuments({ payrollRunId: run.id })).toBe(slips);
  });
});

