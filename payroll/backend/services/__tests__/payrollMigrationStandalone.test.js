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
const { createLegacyRun } = require('../payrollEngine');
const legacy = require('../../e2e/legacyLifecycle');

jest.setTimeout(300000);

const ORG = 'org-standalone-migration';
const OWNER = Object.freeze({ userId: 'owner-s', name: 'Owner S', organizationId: ORG, isHRAdmin: true, orgRole: 'owner', isOwner: true });

let mongod;
let history;

beforeAll(async () => {
  // The legacy finalize needs transactions: the history is made through the
  // real routes on a throwaway replica set, then copied here unchanged.
  history = await legacy.replicaSetHistory(async () => {
    await taxJurisdictionService.seedGlobalDefaults();
    await legacy.seedProfiles(ORG, [{ userId: 'syn-sa-01', name: 'Ada Fixture', basic: 500000, housing: 300000, transport: 200000, rent: 1200000 }]);
    expect((await legacy.legacyRun(ORG, { year: 2026, month: 2, paymentDate: '2026-02-25' })).status).toBe('exported');
  });
  mongod = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, instance: { launchTimeout: 60000 } });
  await mongoose.connect(mongod.getUri('payroll_migration_standalone_test'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PaySetupChange.init(), PayrollEngineSetting.init(), TaxJurisdictionConfig.init()]);
  expect(await PayTemplate.supportsTransactions(PayTemplate.db)).toBe(false);
  await mongoose.connection.db.collection('taxjurisdictionconfigs').insertMany(history.taxjurisdictionconfigs.docs);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

beforeEach(async () => {
  const { db } = mongoose.connection;
  for (const { name } of await db.listCollections().toArray()) {
    if (name !== 'taxjurisdictionconfigs') await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

/** One employee on the NG pack and a February legacy run made through the real routes, finalized (exported). */
async function seed() {
  await legacy.restoreHistory(history, { except: ['taxjurisdictionconfigs'] });
  const february = await PayrollRun.findOne({ organizationId: ORG }).lean();
  expect(february.status).toBe('exported');
  expect(await Payslip.countDocuments({ payrollRunId: february._id })).toBe(1);
  return { runId: String(february._id), status: february.status };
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

  test('a dry run writes nothing, whether it stalls or finishes', async () => {
    await seed();
    // The February legacy run made this document (its guarded insert, review S1); the dry run leaves it as it is.
    const before = await setting();
    expect(before).toMatchObject({ engine: 'legacy', legacyWriteSeq: 1, history: [] });
    const deadline = deadlineThatExpiresOn(Payslip, 'find', 1);
    await expect(migration.dryRun(ORG, OWNER, { deadline })).rejects.toMatchObject(UNAVAILABLE);
    jest.restoreAllMocks();
    expect((await migration.dryRun(ORG, OWNER)).summary).toMatchObject({ toAssign: 1, reconciliationOk: true });
    expect(await setting()).toEqual(before);
  });
});

describe('S1 without transactions: a legacy run that lost the race with the switch', () => {
  test('is cancelled and refused when the switch committed while it was inserted', async () => {
    await seed();
    await migration.apply(ORG, OWNER);
    await migration.reconcile(ORG, OWNER);
    let raced = null;
    await expect(createLegacyRun(ORG, async () => {
      // The switch commits after the engine check, just before this insert.
      const { revision } = await setting();
      await migration.switchEngine(ORG, OWNER, { confirm: true, expectedRevision: revision });
      raced = await PayrollRun.create({
        runNumber: 'RACE-SA', organizationId: ORG, status: 'calculating',
        payPeriod: { type: 'monthly', year: 2026, month: 3, startDate: new Date('2026-03-01'), endDate: new Date('2026-03-31'), paymentDate: new Date('2026-03-25') },
        createdBy: 'hr-s',
      });
      return raced;
    })).rejects.toMatchObject({ code: 'PAYROLL_ENGINE_TEMPLATES' });
    expect((await PayrollRun.findById(raced._id).lean()).status).toBe('cancelled');
    expect((await setting()).engine).toBe('templates');
  });
});
