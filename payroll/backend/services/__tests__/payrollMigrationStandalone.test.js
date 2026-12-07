/**
 * SS-16 phase 6 on a STANDALONE mongod (no replica set, no transactions: the
 * local development path).
 *
 * - The whole migration (dry run, apply, reconcile, switch) works here too.
 * - The write deadline: once it has passed, the step writes nothing more.
 *   Each case stalls the database at one read and checks that no later write
 *   went out (no template, no assignment, no history entry, no switch).
 *
 * Synthetic data only. Binary version follows MONGOMS_VERSION (default 8.0.28).
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PaySetupChange = require('../../models/PaySetupChange');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const PayrollEngineSetting = require('../../models/PayrollEngineSetting');
const TaxJurisdictionConfig = require('../../models/TaxJurisdictionConfig');
const taxJurisdictionService = require('../TaxJurisdictionService');
const migration = require('../PayrollMigrationService');

jest.setTimeout(300000);

const ORG = 'org-standalone-migration';
const OWNER = Object.freeze({ userId: 'owner-s', name: 'Owner S', organizationId: ORG, isHRAdmin: true, orgRole: 'owner', isOwner: true });

let mongod;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' } });
  await mongoose.connect(mongod.getUri('payroll_migration_standalone_test'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PaySetupChange.init(), PayrollEngineSetting.init(), TaxJurisdictionConfig.init()]);
  expect(await PayTemplate.supportsTransactions(PayTemplate.db)).toBe(false);
  await taxJurisdictionService.seedGlobalDefaults();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  const { db } = mongoose.connection;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
    'paysetupchanges', 'payrollruns', 'payrollenginesettings']) {
    await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

/** One employee on the NG pack, and a paid February legacy run whose payslip the legacy engine produced (see the replica-set suite). */
async function seed() {
  const { db } = mongoose.connection;
  await db.collection('payrollprofiles').insertOne({
    userId: 'syn-sa-01', organizationId: ORG, basicSalary: 500000, currency: 'NGN', status: 'active', isActive: true,
    employeeInfo: { name: 'Ada Fixture', email: 'syn-sa-01@example.test', employeeId: 'SYN-SA-01' },
    allowances: [{ type: 'hra', name: 'Housing', amount: 300000, isActive: true }, { type: 'transport', name: 'Transport', amount: 200000, isActive: true }],
    recurringDeductions: [],
    taxConfig: { jurisdictionCode: 'NG', employeeTaxInputs: { annualRentPaid: 1200000 } },
    statutoryContributions: { pensionOptIn: true },
    paySetupRevision: 0,
  });
  const runId = new mongoose.Types.ObjectId();
  await db.collection('payrollruns').insertOne({ _id: runId, organizationId: ORG, runNumber: 'SA-2026-02', status: 'paid', payPeriod: { year: 2026, month: 2 }, createdAt: new Date('2026-02-25') });
  await db.collection('payslips').insertOne({
    organizationId: ORG, userId: 'syn-sa-01', payrollRunId: runId, payslipNumber: 'PS-SA-1', status: 'paid', currency: 'NGN',
    payPeriod: { year: 2026, month: 2 },
    earnings: [{ type: 'basic', name: 'Basic Salary', amount: 500000, taxable: true }, { type: 'hra', name: 'Housing', amount: 300000, taxable: true }, { type: 'transport', name: 'Transport', amount: 200000, taxable: true }],
    deductions: [{ type: 'pension', name: 'Employee Pension Contribution', amount: 80000, metadata: { source: 'statutory', liabilityCode: 'NG_PENSION_EMPLOYEE' } }, { type: 'income_tax', name: 'Income Tax', amount: 144500 }],
    employerContributions: [{ type: 'pension_match', name: 'Employer Pension Contribution', amount: 100000 }],
    earningsSummary: { grossPay: 1000000 }, netPay: 775500, createdAt: new Date('2026-02-27'),
  });
}

/** A deadline that passes the moment `model.method` is called for the `nth` time, as if the database stalled there. */
function deadlineThatExpiresOn(model, method, nth = 1) {
  const deadline = PayTemplate.createWriteDeadline(PayTemplate.db);
  let expired = false;
  const original = deadline.expired.bind(deadline);
  deadline.expired = () => expired || original();
  const real = model[method];
  let calls = 0;
  deadline.stalled = jest.spyOn(model, method).mockImplementation(function stalled(...args) {
    calls += 1;
    if (calls === nth) expired = true;
    return real.apply(this, args);
  });
  return deadline;
}

const UNAVAILABLE = { statusCode: 503, code: 'PAY_TEMPLATE_UNAVAILABLE' };
const setting = () => PayrollEngineSetting.findOne({ organizationId: ORG }).lean();

test('the whole migration works without transactions', async () => {
  await seed();
  const report = await migration.dryRun(ORG, OWNER);
  expect(report.summary).toMatchObject({ toAssign: 1, reconciliationOk: true });
  expect(await migration.apply(ORG, OWNER)).toMatchObject({ assigned: 1, templatesCreated: 1 });
  expect(await migration.reconcile(ORG, OWNER)).toMatchObject({ ok: true, matched: 1 });
  const { revision } = await setting();
  expect(await migration.switchEngine(ORG, OWNER, { confirm: true, expectedRevision: revision })).toMatchObject({ engine: 'templates' });
  expect((await setting()).engine).toBe('templates');
});

describe('a deadline that has passed: nothing more is written', () => {
  test('apply stalls reading the profiles: no template, no assignment, no history', async () => {
    await seed();
    const deadline = deadlineThatExpiresOn(PayrollProfile, 'find', 1);
    await expect(migration.apply(ORG, OWNER, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    expect(deadline.stalled).toHaveBeenCalled();
    expect(await PayTemplate.countDocuments({ organizationId: ORG })).toBe(0);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG })).toBe(0);
    const after = await setting();
    expect(after.history).toEqual([]);
    expect(after.migration.status).toBe('not_started');
    // The lease was taken before the stall and is left to lapse (no write after the deadline).
    expect(after.lease?.op).toBe('apply');
  });

  test('apply stalls inside the assignment batch: the template exists, nobody is assigned, no history', async () => {
    await seed();
    // 1st find: the plan; 2nd find: the batch's fresh read inside the write.
    const deadline = deadlineThatExpiresOn(PayrollProfile, 'find', 2);
    await expect(migration.apply(ORG, OWNER, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    expect(await PayTemplate.countDocuments({ organizationId: ORG })).toBe(1);
    expect(await PayrollProfile.countDocuments({ organizationId: ORG, 'payTemplate.templateId': { $exists: true, $ne: null } })).toBe(0);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG })).toBe(0);
    expect((await setting()).history).toEqual([]);
    // Rerun after the lease lapses: the template made before the stall is reused, not duplicated.
    await PayrollEngineSetting.updateOne({ organizationId: ORG }, { $set: { lease: null } });
    expect(await migration.apply(ORG, OWNER)).toMatchObject({ templatesCreated: 0, templatesReused: 1, assigned: 1 });
  });

  test('reconcile stalls reading the payslips: no result is stored', async () => {
    await seed();
    await migration.apply(ORG, OWNER);
    const before = await setting();
    const deadline = deadlineThatExpiresOn(Payslip, 'find', 1);
    await expect(migration.reconcile(ORG, OWNER, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    const after = await setting();
    expect(after.migration.status).toBe('applied');
    expect(after.migration.reconciliation).toBeFalsy();
    expect(after.history).toHaveLength(before.history.length);
  });

  test('the switch stalls reading the checks: the organisation stays on legacy', async () => {
    await seed();
    await migration.apply(ORG, OWNER);
    await migration.reconcile(ORG, OWNER);
    const { revision } = await setting();
    const deadline = deadlineThatExpiresOn(PayrollProfile, 'countDocuments', 1);
    await expect(migration.switchEngine(ORG, OWNER, { confirm: true, expectedRevision: revision }, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    const after = await setting();
    expect(after).toMatchObject({ engine: 'legacy', revision, migration: { status: 'reconciled' } });
    expect(after.history.some((entry) => entry.action === 'switch')).toBe(false);
  });

  test('a dry run that stalls stores no report', async () => {
    await seed();
    const deadline = deadlineThatExpiresOn(Payslip, 'find', 1);
    await expect(migration.dryRun(ORG, OWNER, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    const after = await setting();
    expect(after.migration.lastDryRun).toBeFalsy();
    expect(after.history).toEqual([]);
  });
});
