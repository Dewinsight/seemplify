/**
 * SS-16 phase 6: legacy salary-profile payroll -> Pay Templates, against a
 * real single-node replica set: HTTP -> routes/payrollEngine.js ->
 * PayrollMigrationService -> MongoDB.
 *
 * Every legacy run here is made the way the app makes it (e2e/
 * legacyLifecycle.js): POST /runs, submit, approve by the owner, finalize,
 * ending at 'exported' with the payslips the legacy engine really writes. No
 * run or payslip is inserted by hand. Synthetic data only.
 *
 * Fixtures:
 * - TYPICAL: three Nigerian employees on the NG pack, a finalized February
 *   run, and a leaver.
 * - IN_FLIGHT: the same, plus a March run left at 'calculated'.
 * - MISMATCH: the same, but one employee got a raise after February, so the
 *   templates (made from today's setup) do not give February's pay.
 *
 * Covers the review of dc813849: B1 (a finalized run is finished, and the
 * switch succeeds after a real lifecycle), B2 (apply changes no legacy run,
 * partial apply included; template runs refuse migrated templates), B3
 * (reconciliation uses the stored inputs: basic 0 for hourly pay, a wrong
 * deduction rate and an input edited after reconciling all fail), S1 (a
 * legacy run and a switch at the same moment never both win), S2 (no
 * history: the owner confirms), S3 (every employee checked; employees with
 * no payslip are confirmed), S4 (no retraction of history after the switch),
 * N3, N9 and the dry run writing nothing.
 */
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../../models/PayTemplate');
const PayTemplateVersion = require('../../models/PayTemplateVersion');
const PayrollProfile = require('../../models/PayrollProfile');
const PayrollRun = require('../../models/PayrollRun');
const Payslip = require('../../models/Payslip');
const PaySetupChange = require('../../models/PaySetupChange');
const PayTemplateAssignmentGuard = require('../../models/PayTemplateAssignmentGuard');
const PayrollEngineSetting = require('../../models/PayrollEngineSetting');
const PayrollCycle = require('../../models/PayrollCycle');
const TaxJurisdictionConfig = require('../../models/TaxJurisdictionConfig');
const taxJurisdictionService = require('../TaxJurisdictionService');
const paySetupService = require('../PaySetupService');
const payRunService = require('../PayRunService');
const { createLegacyRun } = require('../payrollEngine');
const { IN_FLIGHT_LEGACY_RUN_STATUSES } = require('../legacyPayrollMapping');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const legacy = require('../../e2e/legacyLifecycle');

jest.setTimeout(300000);

const ORG_T = 'org-rs-migrate-typical';
const ORG_F = 'org-rs-migrate-inflight';
const ORG_M = 'org-rs-migrate-mismatch';
const ORG_X = 'org-rs-migrate-extra';

const STAFF = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'];
const FINANCE = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];
const member = (sub, org, role) => ({ id: sub, sub, name: sub, currentOrganization: { id: org, role } });
const USERS = {
  ownerT: member('owner-t', ORG_T, 'owner'),
  ownerF: member('owner-f', ORG_F, 'owner'),
  ownerM: member('owner-m', ORG_M, 'owner'),
  ownerX: member('owner-x', ORG_X, 'owner'),
  hrT: member('hr-t', ORG_T, 'hr_manager'),
  // An HR session that can sync to Identity (a synthetic token; Identity calls are stubbed).
  hrTidp: { ...member('hr-t', ORG_T, 'hr_manager'), accessToken: 'synthetic-test-access-token' },
  adminT: member('admin-t', ORG_T, 'admin'),
  finT: {
    id: 'fin-t', sub: 'fin-t', name: 'Finance T',
    currentOrganization: { id: ORG_T, role: 'staff', authorization: { roleKeys: ['employee', 'payroll_finance'], permissionsByApp: { 'payroll-management': [...STAFF, ...FINANCE] } } },
  },
};

const EMPLOYEES = [
  { userId: 'syn-mig-01', name: 'Ada Fixture', basic: 500000, housing: 300000, transport: 200000, rent: 1200000 },
  { userId: 'syn-mig-02', name: 'Bayo Sample', basic: 250000, housing: 120000, transport: 80000, rent: 600000 },
  { userId: 'syn-mig-03', name: 'Chidi Testcase', basic: 70000 },
];
const LEAVER = { userId: 'syn-mig-99', name: 'Dayo Left', basic: 300000, status: 'terminated' };
const FEB = { year: 2026, month: 2, paymentDate: '2026-02-25' };
const MAR = { year: 2026, month: 3, paymentDate: '2026-03-25' };

let replSet;
let server;
let baseUrl;
let seededCollections;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri('payroll_migration_rs_test'));
  await Promise.all([
    PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PaySetupChange.init(), PayrollEngineSetting.init(), TaxJurisdictionConfig.init(),
  ]);
  await taxJurisdictionService.seedGlobalDefaults();
  seededCollections = new Set((await mongoose.connection.db.listCollections().toArray()).map((item) => item.name).filter((name) => name === 'taxjurisdictionconfigs'));

  const app = express();
  app.use(express.json());
  app.use(['/api/payroll/engine', '/api/payroll/pay-setup', '/api/payroll/pay-templates'], payTemplateWriteDeadline); // as in server.js
  app.use((req, _res, next) => {
    req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user'] || 'ownerT'])) };
    next();
  });
  app.use('/api/payroll/engine', require('../../routes/payrollEngine'));
  app.use('/api/payroll/tax', require('../../routes/tax'));
  app.use('/api/payroll', require('../../routes/payrollCycles'));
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
  // Everything but the global tax packs, so every test starts from no payroll at all.
  const { db } = mongoose.connection;
  for (const { name } of await db.listCollections().toArray()) {
    if (!seededCollections.has(name)) await db.collection(name).deleteMany({});
  }
});
afterEach(() => jest.restoreAllMocks());

async function call(method, route, { user = 'ownerT', body } = {}) {
  const headers = { 'x-test-user': user };
  let payload;
  if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json, text };
}

/** Profiles and a finalized February legacy run; optionally an unfinished March run, or a raise after February. */
async function seedOrg(organizationId, { inFlight = false, raiseAfterFebruary = false, employees = EMPLOYEES, workInputs } = {}) {
  await legacy.seedProfiles(organizationId, [...employees, LEAVER]);
  const february = await legacy.legacyRun(organizationId, { ...FEB, workInputs });
  expect(february.status).toBe('exported');
  let march = null;
  if (inFlight) march = await legacy.legacyRun(organizationId, { ...MAR, workInputs, stopAt: 'calculated' });
  if (raiseAfterFebruary) {
    // A raise after the last run: today's setup no longer gives February's pay.
    await PayrollProfile.updateOne({ organizationId, userId: 'syn-mig-01', 'allowances.type': 'transport' }, { $set: { 'allowances.$.amount': 200100 } });
  }
  return { runId: february.runId, inFlightRunId: march?.runId || null };
}

async function historical(organizationId) {
  const { db } = mongoose.connection;
  return {
    runs: await db.collection('payrollruns').find({ organizationId, engine: { $ne: 'templates' } }).sort({ _id: 1 }).toArray(),
    payslips: await db.collection('payslips').find({ organizationId, templateRef: { $exists: false } }).sort({ _id: 1 }).toArray(),
  };
}

/** Pay per employee on one legacy run's payslips. */
async function payOf(runId) {
  const slips = await Payslip.find({ payrollRunId: runId }).lean();
  return Object.fromEntries(slips.map((slip) => [slip.userId, {
    gross: slip.earningsSummary?.grossPay, net: slip.netPay, paye: (slip.deductions || []).filter((item) => item.type === 'income_tax').reduce((sum, item) => sum + item.amount, 0),
  }]));
}

const status = (user = 'ownerT') => call('GET', '/engine', { user });
const step = (name, user = 'ownerT', body = {}) => call('POST', `/engine/migration/${name}`, { user, body });
const switchNow = async (user = 'ownerT', revision, extra = {}) => {
  const expectedRevision = revision ?? (await status(user)).body.revision;
  return call('POST', '/engine/switch', { user, body: { confirm: true, expectedRevision, ...extra } });
};
const hrActor = (organizationId) => ({ userId: `hr-${organizationId}`, name: 'HR', organizationId });

/** The body the employee editor sends on save (frontend/app/admin/employees/[id]/page.tsx), from a GET of the profile. */
function editorPayload(profile, overrides = {}) {
  const { jurisdictionVersionId, versionId, ...taxConfig } = profile.taxConfig || {};
  const number = (value) => Number(value || 0);
  return {
    employerEntityId: profile.employerEntityId || null,
    taxAssignment: { ...profile.taxAssignment, effectiveFrom: profile.taxAssignment?.effectiveFrom || null },
    basicSalary: Number(profile.basicSalary),
    currency: profile.currency,
    workTerms: {
      ...profile.workTerms,
      rate: number(profile.workTerms?.rate),
      standardHoursPerWeek: number(profile.workTerms?.standardHoursPerWeek),
      standardHoursPerDay: number(profile.workTerms?.standardHoursPerDay),
      contractAmount: number(profile.workTerms?.contractAmount),
      contractStartDate: profile.workTerms?.contractStartDate || null,
      contractEndDate: profile.workTerms?.contractEndDate || null,
    },
    isActive: profile.isActive,
    allowances: profile.allowances,
    benefitItems: profile.benefitItems,
    payrollFlags: profile.payrollFlags,
    taxConfig: {
      ...taxConfig,
      calculationMode: 'configured',
      employeeTaxInputs: taxConfig.employeeTaxInputs || {},
      taxValidation: taxConfig.taxValidation || { status: 'unknown', messages: [] },
      dependents: number(taxConfig.dependents),
      additionalWithholding: number(taxConfig.additionalWithholding),
      flatTaxRate: number(taxConfig.flatTaxRate),
      manualTaxFreeAllowance: number(taxConfig.manualTaxFreeAllowance),
      otherIncome: number(taxConfig.otherIncome),
      deductionsAdjustment: number(taxConfig.deductionsAdjustment),
      taxCredits: number(taxConfig.taxCredits),
      socialSecurityRate: taxConfig.jurisdictionCode === 'NG' ? 0 : number(taxConfig.socialSecurityRate),
      socialSecurityCap: taxConfig.jurisdictionCode === 'NG' ? 0 : number(taxConfig.socialSecurityCap),
      multipleJobs: !!taxConfig.multipleJobs,
      customBrackets: taxConfig.customBrackets || [],
    },
    employeeInfo: { ...profile.employeeInfo },
    statutoryContributions: {
      ...profile.statutoryContributions,
      pensionAccountNumber: String(profile.statutoryContributions?.pensionAccountNumber || '').trim(),
      pensionContributionPercent: number(profile.statutoryContributions?.pensionContributionPercent),
      employerPensionPercent: number(profile.statutoryContributions?.employerPensionPercent),
    },
    bankAccounts: profile.bankAccounts,
    recurringDeductions: profile.recurringDeductions,
    ...overrides,
  };
}

/** Every document and index of the database, hashed per collection. */
async function databaseFingerprint() {
  const { db } = mongoose.connection;
  const out = {};
  for (const { name } of (await db.listCollections().toArray()).sort((a, b) => a.name.localeCompare(b.name))) {
    const docs = await db.collection(name).find({}).sort({ _id: 1 }).toArray();
    const indexes = await db.collection(name).indexes();
    out[name] = crypto.createHash('sha256').update(JSON.stringify({ docs, indexes })).digest('hex');
  }
  return out;
}

describe('typical legacy organisation (finalized February run)', () => {
  test('the real legacy lifecycle ends at exported, with the payslips the legacy engine writes', async () => {
    const { runId } = await seedOrg(ORG_T);
    const run = await PayrollRun.findById(runId).lean();
    expect(run.status).toBe('exported');
    const slips = await Payslip.find({ payrollRunId: runId }).lean();
    expect(slips.map((slip) => slip.userId).sort()).toEqual(EMPLOYEES.map((employee) => employee.userId));
    const ada = slips.find((slip) => slip.userId === 'syn-mig-01');
    expect(ada).toMatchObject({ status: 'exported', netPay: 775500, earningsSummary: expect.objectContaining({ grossPay: 1000000 }) });
    expect(ada.deductions.find((item) => item.type === 'pension')).toMatchObject({ amount: 80000, metadata: expect.objectContaining({ source: 'seeded_rule' }) });
    expect(ada.employerContributions.find((item) => item.type === 'pension_match')).toMatchObject({ amount: 100000 });
  });

  test('dry run reports the plan and reconciles, and writes nothing at all', async () => {
    await seedOrg(ORG_T);
    const before = await databaseFingerprint();

    const initial = await status();
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ engine: 'legacy', canSwitch: false, migration: { status: 'not_started' }, actor: { canManage: true } });

    const dry = await step('dry-run');
    expect(dry.status).toBe(200);
    const { report } = dry.body;
    expect(report.summary).toMatchObject({ profiles: 4, templates: 1, toAssign: 3, cannotAssign: 0, skipped: 1, inFlightRuns: 0, reconciliationOk: true });
    expect(report.lastLegacyPeriod).toEqual({ year: 2026, month: 2, runs: 1 });
    expect(report.reconciliation).toMatchObject({ employees: 3, checked: 3, matched: 3, mismatched: 0, notCheckedCount: 0, ok: true, needsConfirmation: false });
    const ada = report.reconciliation.results.find((row) => row.userId === 'syn-mig-01');
    expect(ada.legacy).toEqual({ gross: '1000000.00', net: '775500.00', paye: '144500.00', employerCost: '1100000.00' });
    expect(ada.template).toEqual(ada.legacy);
    // Sensitive inputs are never in the report, and no bank account number anywhere.
    const text = JSON.stringify(report);
    expect(text).not.toContain('0000000001');
    expect(text).not.toContain('PEN000000000001');
    expect(text).not.toContain('TEST-TIN-0001');

    // Not a single write: every collection and index is as it was. (The setting
    // document exists already: the guarded February run insert made it, on
    // legacy, with no migration history.)
    expect(await databaseFingerprint()).toEqual(before);
    expect(await PayrollEngineSetting.findOne({ organizationId: ORG_T }).lean()).toMatchObject({ engine: 'legacy', legacyWriteSeq: 1, history: [], migration: { status: 'not_started' } });
  });

  test('B1: apply, reconcile and switch succeed after a finalized legacy run; legacy writes then refuse; history is untouched', async () => {
    const { runId } = await seedOrg(ORG_T);
    const before = await historical(ORG_T);

    const applied = await step('apply');
    expect(applied.status).toBe(200);
    expect(applied.body.result).toMatchObject({ templatesCreated: 1, assigned: 3, remaining: 0, cannotAssign: [] });
    const template = await PayTemplate.findOne({ organizationId: ORG_T }).lean();
    expect(template.migrationSourceKey).toMatch(/^legacy-1-[a-f0-9]{24}$/);
    const assigned = await PayrollProfile.find({ organizationId: ORG_T, 'payTemplate.templateId': template._id }).lean();
    expect(assigned.map((profile) => profile.userId).sort()).toEqual(EMPLOYEES.map((employee) => employee.userId));
    expect(assigned.find((profile) => profile.userId === 'syn-mig-01').payInputs).toMatchObject({ basic: '500000.00', housing: '300000.00', annual_rent: '1200000.00' });
    const leaver = await PayrollProfile.findOne({ organizationId: ORG_T, userId: LEAVER.userId }).lean();
    expect(leaver.payTemplate?.templateId).toBeFalsy();
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_T, source: 'legacy_migration' })).toBe(3);

    let view = await status();
    expect(view.body).toMatchObject({ canSwitch: false, migration: { status: 'applied', assignedCount: 3 } });
    expect(view.body.checks.blockers.map((blocker) => blocker.code)).toEqual(['NOT_RECONCILED']);
    // The finalized February run is finished: it is not an unfinished legacy run.
    expect(view.body.checks.inFlight.runs).toEqual([]);

    const reconciled = await step('reconcile');
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.reconciliation).toMatchObject({ ok: true, employees: 3, checked: 3, matched: 3, mismatched: 0, needsConfirmation: false });

    view = await status();
    expect(view.body).toMatchObject({ canSwitch: true, migration: { status: 'reconciled' }, confirmation: { required: false } });

    expect((await call('POST', '/engine/switch', { body: { expectedRevision: view.body.revision } })).body.code).toBe('PAYROLL_SWITCH_CONFIRM_REQUIRED');
    expect((await call('POST', '/engine/switch', { body: { confirm: true } })).body.code).toBe('PAYROLL_SWITCH_REVISION_REQUIRED');
    const stale = await switchNow('ownerT', view.body.revision - 1);
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'PAYROLL_SWITCH_STALE', currentRevision: view.body.revision });

    const switched = await switchNow('ownerT', view.body.revision);
    expect(switched.status).toBe(200);
    expect(switched.body.result).toMatchObject({ engine: 'templates', switchedBy: 'owner-t' });

    view = await status();
    expect(view.body).toMatchObject({ engine: 'templates', canSwitch: false, switchedByName: 'owner-t', migration: { status: 'switched' } });
    expect(view.body.history.map((entry) => entry.action)).toEqual(['switch', 'reconcile', 'apply']);

    // The legacy engine is closed for this organisation...
    const newRun = await call('POST', '/runs', { user: 'hrT', body: { year: 2026, month: 3 } });
    expect(newRun.status).toBe(409);
    expect(newRun.body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
    const newCycle = await call('POST', '/cycles', { user: 'hrT', body: { year: 2026, month: 3 } });
    expect(newCycle.status).toBe(409);
    expect(newCycle.body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
    // QA N4: a run or cycle that does not exist is 404, before the engine check.
    const madeUp = '0123456789abcdef01234567';
    for (const route of [`/runs/${madeUp}/finalize`, `/runs/${madeUp}/submit-for-approval`, `/cycles/${madeUp}/submit`]) {
      expect((await call('POST', route, { user: 'hrT', body: {} })).status).toBe(404);
    }
    // The real February run still answers the engine's 409.
    expect((await call('POST', `/runs/${runId}/finalize`, { user: 'hrT', body: {} })).body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
    // S4: finished history cannot be retracted after the switch.
    const retract = await call('POST', `/runs/${runId}/retract`, { user: 'ownerT', body: { comments: 'no' } });
    expect(retract.status).toBe(409);
    expect(retract.body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
    // ...the migration steps refuse, and the switch is one-way.
    expect((await step('apply')).body.code).toBe('PAYROLL_ENGINE_ALREADY_TEMPLATES');
    expect((await step('abort')).body.code).toBe('PAYROLL_ENGINE_ALREADY_TEMPLATES');
    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['ALREADY_TEMPLATES']);

    // ...and historical legacy runs and payslips still read, byte for byte as they were.
    expect(await historical(ORG_T)).toEqual(before);
    expect((await call('GET', '/runs', { user: 'hrT' })).status).toBe(200);
    // Now the migrated template runs.
    await expect(payRunService.createRun(ORG_T, { ...MAR, templateIds: [String(template._id)] }, hrActor(ORG_T))).resolves.toMatchObject({ status: 'draft' });
  });

  test('B2: after apply and before the switch, a legacy run pays every employee exactly as before apply', async () => {
    const { runId } = await seedOrg(ORG_T);
    const february = await payOf(runId);
    expect((await step('apply')).body.result).toMatchObject({ assigned: 3, remaining: 0 });

    const march = await legacy.legacyRun(ORG_T, { ...MAR, stopAt: 'calculated' });
    expect(await payOf(march.runId)).toEqual(february);
    const run = await PayrollRun.findById(march.runId).lean();
    expect(run.employees.map((row) => row.userId).sort()).toEqual(EMPLOYEES.map((employee) => employee.userId));
    expect(run.errors || []).toEqual([]);

    // A template run may not use a migrated template before the switch: it would pay them twice.
    const template = await PayTemplate.findOne({ organizationId: ORG_T }).lean();
    await expect(payRunService.createRun(ORG_T, { ...MAR, templateIds: [String(template._id)] }, hrActor(ORG_T)))
      .rejects.toMatchObject({ statusCode: 409, code: 'PAY_TEMPLATE_MIGRATION_PENDING' });
  });

  test('B2: a partial apply does not split the organisation between engines', async () => {
    const { runId } = await seedOrg(ORG_T);
    const february = await payOf(runId);
    expect((await step('apply', 'ownerT', { limit: 1 })).body.result).toMatchObject({ assigned: 1, remaining: 2 });
    const march = await legacy.legacyRun(ORG_T, { ...MAR, stopAt: 'calculated' });
    expect(await payOf(march.runId)).toEqual(february);
  });

  test('apply is idempotent and resumable in batches', async () => {
    await seedOrg(ORG_T);
    const first = await step('apply', 'ownerT', { limit: 1 });
    expect(first.body.result).toMatchObject({ templatesCreated: 1, assigned: 1, remaining: 2 });
    const second = await step('apply', 'ownerT', { limit: 1 });
    expect(second.body.result).toMatchObject({ templatesCreated: 0, templatesReused: 1, assigned: 1, remaining: 1 });
    const third = await step('apply');
    expect(third.body.result).toMatchObject({ assigned: 1, remaining: 0 });
    const again = await step('apply');
    expect(again.status).toBe(200);
    expect(again.body.result).toMatchObject({ templatesCreated: 0, assigned: 0, remaining: 0 });
    expect(await PayTemplate.countDocuments({ organizationId: ORG_T })).toBe(1);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_T, source: 'legacy_migration' })).toBe(3);
    // Resumable from the data even when the setting document lost track (a step died before its last write).
    await PayrollEngineSetting.updateOne({ organizationId: ORG_T }, { $set: { 'migration.templates': [], 'migration.assignedUserIds': [] } });
    expect((await status()).body.migration).toMatchObject({ assignedCount: 3, templates: [expect.objectContaining({ version: 1 })] });
  });

  test('a template edited after the reconciliation makes it stale; a fresh reconciliation clears it', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    // An HR edit saves a new version (the model blocks raw updates, so bump it underneath).
    await mongoose.connection.db.collection('paytemplates').updateOne({ organizationId: ORG_T }, { $inc: { version: 1 } });
    const blocked = await switchNow();
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('PAYROLL_SWITCH_BLOCKED');
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);
    await step('reconcile');
    expect((await switchNow()).status).toBe(200);
  });

  test('B3: an input HR edits after the reconciliation makes it stale, and the next reconciliation catches the difference', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);
    const profile = await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-02' }).lean();
    await paySetupService.saveEmployee(ORG_T, 'syn-mig-02', {
      templateId: String(profile.payTemplate.templateId), expectedRevision: profile.paySetupRevision,
      payInputs: { ...paySetupService._internal.plainInputs(profile.payInputs), housing: '125000.00' },
    }, hrActor(ORG_T));
    const blocked = await switchNow();
    expect(blocked.status).toBe(409);
    expect(blocked.body.blockers).toEqual([expect.objectContaining({ code: 'RECONCILIATION_STALE', message: expect.stringContaining('pay setup') })]);
    const again = (await step('reconcile')).body.reconciliation;
    expect(again).toMatchObject({ ok: false, mismatched: 1 });
    expect(again.results[0]).toMatchObject({ userId: 'syn-mig-02', ok: false });
    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['NOT_RECONCILED']);
  });

  test('two switches at once: exactly one wins, one history entry', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    const { revision } = (await status()).body;
    const results = await Promise.all([switchNow('ownerT', revision), switchNow('ownerT', revision), switchNow('ownerT', revision)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409, 409]);
    for (const loser of results.filter((result) => result.status === 409)) expect(loser.body.code).toMatch(/^PAYROLL_SWITCH_(STALE|BLOCKED)$/);
    const setting = await PayrollEngineSetting.findOne({ organizationId: ORG_T }).lean();
    expect(setting.history.filter((entry) => entry.action === 'switch')).toHaveLength(1);
    expect(setting.revision).toBe(revision + 1);
  });

  test('two applies at once: one runs, the other is told a step is running', async () => {
    await seedOrg(ORG_T);
    const results = await Promise.all([step('apply'), step('apply')]);
    const codes = results.map((result) => (result.status === 200 ? 'ok' : result.body.code)).sort();
    expect(codes[codes.length - 1]).toBe('ok');
    for (const code of codes) expect(['ok', 'PAYROLL_MIGRATION_BUSY']).toContain(code);
    expect(await PayTemplate.countDocuments({ organizationId: ORG_T })).toBe(1);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_T, source: 'legacy_migration' })).toBe(3);
  });

  test('only the owner runs steps; HR sees counts but no pay amounts; a system administrator and finance read nothing', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    const owner = await status('ownerT');
    expect(owner.body.migration.reconciliation.results).toHaveLength(3);
    for (const user of ['hrT']) {
      const read = await status(user);
      expect(read.status).toBe(200);
      expect(read.body.actor.canManage).toBe(false);
      // N9: counts only, no per-employee rows or amounts.
      expect(read.body.migration.reconciliation).toMatchObject({ ok: true, checked: 3, matched: 3, results: [], detailHidden: true });
      expect(read.text).not.toContain('775500');
      expect(read.text).not.toContain('Ada Fixture');
      for (const name of ['dry-run', 'apply', 'reconcile', 'abort']) {
        const refused = await step(name, user);
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('ORGANIZATION_OWNER_REQUIRED');
      }
      expect((await switchNow(user, 0)).body.code).toBe('ORGANIZATION_OWNER_REQUIRED');
    }
    for (const user of ['adminT', 'finT']) {
      const refused = await status(user);
      expect(refused.status).toBe(403);
      expect(refused.text).not.toContain('syn-mig');
      for (const name of ['dry-run', 'apply', 'reconcile', 'abort']) expect((await step(name, user)).status).toBe(403);
    }
    expect((await step('apply', 'finT')).status).toBe(403);
  });

  test('steps are scoped to the caller\'s organisation', async () => {
    await seedOrg(ORG_T);
    await seedOrg(ORG_M);
    await step('apply', 'ownerT');
    expect(await PayTemplate.countDocuments({ organizationId: ORG_M })).toBe(0);
    expect(await PayrollProfile.countDocuments({ organizationId: ORG_M, 'payTemplate.templateId': { $exists: true, $ne: null } })).toBe(0);
    expect((await status('ownerM')).body.migration.status).toBe('not_started');
  });
});

describe('S1: a legacy run and the switch at the same moment', () => {
  test('a legacy run being created holds the switch off; the switch then sees it and refuses', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    const { revision } = (await status()).body;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let entered;
    const insideWrite = new Promise((resolve) => { entered = resolve; });
    // The insert the routes make, held open inside its transaction until the switch has started.
    const creating = createLegacyRun(ORG_T, async (session) => {
      entered();
      await gate;
      const [run] = await PayrollRun.create([{
        runNumber: 'RACE-2026-03', organizationId: ORG_T, status: 'calculating',
        payPeriod: { type: 'monthly', year: 2026, month: 3, startDate: new Date('2026-03-01'), endDate: new Date('2026-03-31'), paymentDate: new Date('2026-03-25') },
        createdBy: 'hr-t',
      }], { session });
      return run;
    });
    await insideWrite;
    const switching = switchNow('ownerT', revision);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    release();
    const [created, switched] = await Promise.all([creating, switching]);
    expect(created.status).toBe('calculating');
    expect(switched.status).toBe(409);
    expect(switched.body.blockers.map((blocker) => blocker.code)).toContain('LEGACY_IN_FLIGHT');
    expect((await PayrollEngineSetting.findOne({ organizationId: ORG_T }).lean()).engine).toBe('legacy');
  });

  test('racing POST /runs against the switch: never both, and no unfinished legacy run survives a switch', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    const { revision } = (await status()).body;
    const entityId = await legacy.employerOf(ORG_T);
    const [run, switched] = await legacy.withoutLeaveService(() => Promise.all([
      call('POST', '/runs', { user: 'hrT', body: { ...MAR, employerEntityId: String(entityId) } }),
      switchNow('ownerT', revision),
    ]));
    expect([run.status, switched.status]).not.toEqual([201, 200]);
    const setting = await PayrollEngineSetting.findOne({ organizationId: ORG_T }).lean();
    if (setting.engine === 'templates') {
      expect(run.body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
      expect(await PayrollRun.countDocuments({ organizationId: ORG_T, engine: { $ne: 'templates' }, status: { $in: IN_FLIGHT_LEGACY_RUN_STATUSES } })).toBe(0);
    } else {
      expect(run.status).toBe(201);
      expect(switched.status).toBe(409);
    }
  });

  test('after the switch, a new legacy run is refused in its own write and nothing is inserted', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    expect((await switchNow()).status).toBe(200);
    const runs = await PayrollRun.countDocuments({ organizationId: ORG_T });
    await expect(createLegacyRun(ORG_T, (session) => PayrollRun.create([{ runNumber: 'LATE', organizationId: ORG_T, status: 'calculating', payPeriod: { type: 'monthly', year: 2026, month: 4, startDate: new Date('2026-04-01'), endDate: new Date('2026-04-30') } }], { session })))
      .rejects.toMatchObject({ code: 'PAYROLL_ENGINE_TEMPLATES' });
    expect(await PayrollRun.countDocuments({ organizationId: ORG_T })).toBe(runs);
  });
});

describe('organisation with an unfinished legacy run', () => {
  test('reconciles, but the switch is refused until the run is finalized; the new period then needs a fresh reconciliation', async () => {
    const { inFlightRunId } = await seedOrg(ORG_F, { inFlight: true });
    const dry = await step('dry-run', 'ownerF');
    expect(dry.body.report.summary.inFlightRuns).toBe(1);
    expect(dry.body.report.inFlight.runs[0]).toMatchObject({ status: 'calculated', period: { year: 2026, month: 3 } });

    await step('apply', 'ownerF');
    expect((await step('reconcile', 'ownerF')).body.reconciliation.ok).toBe(true);
    const view = await status('ownerF');
    expect(view.body.canSwitch).toBe(false);
    expect(view.body.checks.blockers.map((blocker) => blocker.code)).toEqual(['LEGACY_IN_FLIGHT']);
    expect(view.body.checks.blockers[0].message).toContain('Finalize or retract it first.');

    const blocked = await switchNow('ownerF');
    expect(blocked.status).toBe(409);
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['LEGACY_IN_FLIGHT']);
    expect((await PayrollEngineSetting.findOne({ organizationId: ORG_F }).lean()).engine).toBe('legacy');

    // HR finishes March the legacy way (the migration never touches the run): it is now the last locked period.
    const hr = await legacy.legacyApp(ORG_F);
    try {
      expect((await hr.call('POST', `/runs/${inFlightRunId}/submit-for-approval`, 'hr', {})).status).toBe(200);
      expect((await hr.call('POST', `/runs/${inFlightRunId}/approve`, 'owner', {})).status).toBe(200);
      expect((await hr.call('POST', `/runs/${inFlightRunId}/finalize`, 'hr', {})).status).toBe(200);
    } finally {
      await hr.close();
    }
    expect((await switchNow('ownerF')).body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);
    const again = await step('reconcile', 'ownerF');
    expect(again.body.reconciliation).toMatchObject({ ok: true, period: expect.objectContaining({ month: 3 }), checked: 3 });
    expect((await switchNow('ownerF')).status).toBe(200);
  });
});

describe('organisation whose reconciliation does not match', () => {
  test('every difference is reported, the switch is refused, and abort undoes the migration', async () => {
    await seedOrg(ORG_M, { raiseAfterFebruary: true });
    const before = await historical(ORG_M);
    const dry = await step('dry-run', 'ownerM');
    expect(dry.body.report.summary.reconciliationOk).toBe(false);

    await step('apply', 'ownerM');
    const reconciled = await step('reconcile', 'ownerM');
    expect(reconciled.status).toBe(200);
    const { reconciliation } = reconciled.body;
    expect(reconciliation).toMatchObject({ ok: false, checked: 3, matched: 2, mismatched: 1 });
    // Every difference first.
    const different = reconciliation.results[0];
    expect(different).toMatchObject({ userId: 'syn-mig-01', ok: false, legacy: expect.objectContaining({ net: '775500.00', gross: '1000000.00' }) });
    expect(different.template.gross).toBe('1000100.00');
    expect(different.differences.map((item) => item.field)).toEqual(expect.arrayContaining(['net', 'paye', 'employerCost']));

    const view = await status('ownerM');
    expect(view.body).toMatchObject({ canSwitch: false, migration: { status: 'mismatch' } });
    const blocked = await switchNow('ownerM');
    expect(blocked.status).toBe(409);
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['NOT_RECONCILED']);

    // Abort: employees come off, the never-used template is deleted, the next attempt gets new keys.
    const aborted = await step('abort', 'ownerM');
    expect(aborted.status).toBe(200);
    expect(aborted.body.result).toMatchObject({ unassigned: 3, templates: [expect.objectContaining({ outcome: 'deleted' })] });
    expect(await PayrollProfile.countDocuments({ organizationId: ORG_M, 'payTemplate.templateId': { $exists: true, $ne: null } })).toBe(0);
    expect(await PayTemplate.countDocuments({ organizationId: ORG_M })).toBe(0);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_M, source: 'legacy_migration_abort' })).toBe(3);
    const after = await status('ownerM');
    expect(after.body.migration).toMatchObject({ status: 'aborted', attempt: 2, assignedCount: 0 });
    expect((await step('reconcile', 'ownerM')).body.code).toBe('PAYROLL_MIGRATION_NOT_APPLIED');

    await step('apply', 'ownerM');
    expect((await PayTemplate.findOne({ organizationId: ORG_M }).lean()).migrationSourceKey).toMatch(/^legacy-2-/);
    expect(await historical(ORG_M)).toEqual(before);
  });

  test('abort keeps an employee HR moved to another template themselves', async () => {
    await seedOrg(ORG_M, { raiseAfterFebruary: true });
    await step('apply', 'ownerM');
    const other = await PayTemplate.create({
      organizationId: ORG_M, name: 'Hand made', status: 'active', version: 1, currency: 'NGN',
      inputs: [{ key: 'basic', label: 'Basic', type: 'money', scope: 'employee', required: true }],
      components: [{ code: 'basic', name: 'Basic', kind: 'earning', formula: 'basic', taxable: true, pensionable: true, order: 1 }],
    });
    await PayrollProfile.updateOne({ organizationId: ORG_M, userId: 'syn-mig-02' }, { $set: { 'payTemplate.templateId': other._id } });
    const aborted = await step('abort', 'ownerM');
    expect(aborted.body.result.unassigned).toBe(2);
    expect(String((await PayrollProfile.findOne({ organizationId: ORG_M, userId: 'syn-mig-02' }).lean()).payTemplate.templateId)).toBe(String(other._id));
  });
});

describe('B3: reconciliation runs the inputs apply stored', () => {
  test('an hourly employee stored with basic 0 does not reconcile', async () => {
    const hourly = { userId: 'syn-mig-04', name: 'Efe Hourly', basic: 0, workTerms: { payBasis: 'hourly', rate: 2500 } };
    await seedOrg(ORG_X, { employees: [...EMPLOYEES, hourly], workInputs: [{ userId: hourly.userId, employeeName: hourly.name, regularHours: 160 }] });
    const slip = await Payslip.findOne({ organizationId: ORG_X, userId: hourly.userId }).lean();
    expect(slip.earningsSummary.grossPay).toBeGreaterThan(0);
    await step('apply', 'ownerX');
    expect((await PayrollProfile.findOne({ organizationId: ORG_X, userId: hourly.userId }).lean()).payInputs).toMatchObject({ basic: '0.00' });
    const { reconciliation } = (await step('reconcile', 'ownerX')).body;
    expect(reconciliation).toMatchObject({ ok: false, checked: 4, mismatched: 1 });
    expect(reconciliation.results[0]).toMatchObject({ userId: hourly.userId, ok: false });
    expect(reconciliation.results[0].differences.map((item) => item.field)).toContain('net');
  });

  test('a percentage deduction reconciles at its rate, and a wrong stored rate does not', async () => {
    const coop = { type: 'cooperative', name: 'Cooperative', isPercentage: true, percentage: 2, amount: 0, isActive: true };
    const employees = EMPLOYEES.map((employee) => (employee.userId === 'syn-mig-01' ? { ...employee, deductions: [coop] } : employee));
    await seedOrg(ORG_X, { employees });
    await step('apply', 'ownerX');
    const ada = await PayrollProfile.findOne({ organizationId: ORG_X, userId: 'syn-mig-01' }).lean();
    expect(ada.payInputs).toMatchObject({ ded_cooperative_rate: 2 });
    expect((await step('reconcile', 'ownerX')).body.reconciliation).toMatchObject({ ok: true, checked: 3 });

    await paySetupService.saveEmployee(ORG_X, 'syn-mig-01', {
      templateId: String(ada.payTemplate.templateId), expectedRevision: ada.paySetupRevision,
      payInputs: { ...paySetupService._internal.plainInputs(ada.payInputs), ded_cooperative_rate: 3 },
    }, hrActor(ORG_X));
    const { reconciliation } = (await step('reconcile', 'ownerX')).body;
    expect(reconciliation).toMatchObject({ ok: false, mismatched: 1 });
    expect(reconciliation.results[0]).toMatchObject({ userId: 'syn-mig-01', ok: false });
  });
});

describe('S2 and S3: what reconciliation cannot check is confirmed by the owner', () => {
  test('S2: no locked legacy run at all is an explicit "nothing to check" the owner confirms', async () => {
    await legacy.seedProfiles(ORG_X, EMPLOYEES);
    await step('apply', 'ownerX');
    const { reconciliation } = (await step('reconcile', 'ownerX')).body;
    expect(reconciliation).toMatchObject({ noHistory: true, ok: true, needsConfirmation: true, checked: 0, notCheckedCount: 3, period: null });
    const view = await status('ownerX');
    expect(view.body).toMatchObject({ canSwitch: true, confirmation: { required: true, message: expect.stringContaining('no locked legacy payroll run') } });

    const refused = await switchNow('ownerX');
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('PAYROLL_SWITCH_CONFIRM_UNRECONCILED');
    expect((await PayrollEngineSetting.findOne({ organizationId: ORG_X }).lean()).engine).toBe('legacy');

    const switched = await switchNow('ownerX', undefined, { confirmUnreconciled: true });
    expect(switched.status).toBe(200);
    const entry = (await PayrollEngineSetting.findOne({ organizationId: ORG_X }).lean()).history.find((item) => item.action === 'switch');
    expect(entry.detail).toMatchObject({ confirmedUnreconciled: true, noHistory: true });
  });

  test('S3: every employee is checked; one who joined after the last run is reported and confirmed', async () => {
    await seedOrg(ORG_X);
    await legacy.seedProfiles(ORG_X, [{ userId: 'syn-mig-05', name: 'Funmi Newjoiner', basic: 400000, housing: 100000 }]);
    await step('apply', 'ownerX');
    const { reconciliation } = (await step('reconcile', 'ownerX')).body;
    expect(reconciliation).toMatchObject({ ok: true, employees: 4, checked: 3, matched: 3, notCheckedCount: 1, needsConfirmation: true });
    expect(reconciliation.notChecked).toEqual([expect.objectContaining({ userId: 'syn-mig-05' })]);
    expect((await switchNow('ownerX')).body.code).toBe('PAYROLL_SWITCH_CONFIRM_UNRECONCILED');
    expect((await switchNow('ownerX', undefined, { confirmUnreconciled: true })).status).toBe(200);
  });
});

test('the retired tax certification routes are gone; the tax screens that stay still answer', async () => {
  for (const [method, route] of [
    ['POST', '/tax/jurisdictions/x/reviewers'],
    ['POST', '/tax/jurisdictions/x/reviewers/y/revoke'],
    ['GET', '/tax/jurisdictions/x/versions/y/review-context'],
    ['POST', '/tax/jurisdictions/x/versions/y/reviews'],
    ['POST', '/tax/jurisdictions/x/versions/y/automated-review'],
    ['POST', '/tax/jurisdictions/x/publish'],
    // Delta review NN4: new tax pack drafts could never be published.
    ['POST', '/tax/jurisdictions'],
    ['POST', '/tax/jurisdictions/x/versions'],
  ]) {
    expect((await call(method, route, { user: 'ownerT', body: method === 'POST' ? {} : undefined })).status).toBe(404);
  }
  expect((await call('GET', '/tax/jurisdictions', { user: 'ownerT' })).status).toBe(200);
});

describe('delta review NB1: a salary-profile change between apply and the switch is not lost', () => {
  const basicOf = async (userId) => (await PayrollProfile.findOne({ organizationId: ORG_T, userId }).lean()).payInputs.basic;
  const driftOf = (reconciliation, userId) => (reconciliation.results.find((row) => row.userId === userId)?.differences || [])
    .filter((difference) => difference.field.startsWith('input.'));

  test('a profile PUT after reconcile makes the switch refuse; apply again brings it over; a new legacy run then reconciles and switches', async () => {
    await seedOrg(ORG_T);
    expect((await step('apply')).status).toBe(200);
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);

    const put = await call('PUT', '/profiles/syn-mig-02', { user: 'hrT', body: { basicSalary: 260000 } });
    expect([put.status, put.body?.error]).toEqual([200, undefined]);
    // The pay setup revision did not move, yet the switch sees the change.
    const blocked = await switchNow();
    expect(blocked.status).toBe(409);
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);

    const again = (await step('reconcile')).body.reconciliation;
    expect(again.ok).toBe(false);
    expect(driftOf(again, 'syn-mig-02')).toEqual([expect.objectContaining({
      field: 'input.basic', legacy: '260000.00', template: '250000.00', message: expect.stringContaining('Apply again'),
    })]);
    expect((await switchNow()).status).toBe(409);
    expect(await basicOf('syn-mig-02')).toBe('250000.00');

    // Apply again: the stored input takes the new salary, recorded as a migration change.
    const refreshed = await step('apply');
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.result).toMatchObject({ assigned: 0, refreshed: 1, remaining: 0 });
    expect(await basicOf('syn-mig-02')).toBe('260000.00');
    const record = await PaySetupChange.findOne({ organizationId: ORG_T, userId: 'syn-mig-02', source: 'legacy_migration', action: 'update' }).lean();
    // Keyed HMACs (delta review N-2): not the value, and not an unkeyed digest a guess could be checked against.
    expect(record.legacySource).toMatchObject({ keyId: expect.stringMatching(/^[a-f0-9]{16}$/), view: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(JSON.stringify(record.legacySource)).not.toContain('260000');
    const unkeyed = crypto.createHash('sha256').update('syn-mig-02|input|basic|"260000.00"').digest('hex').slice(0, 32);
    expect(record.legacySource.inputs.basic).toMatch(/^[a-f0-9]{32}$/);
    expect(record.legacySource.inputs.basic).not.toBe(unkeyed);
    expect((await step('apply')).body.result).toMatchObject({ refreshed: 0 });

    // The last locked run predates the raise, so it no longer matches; the next legacy run does.
    const older = (await step('reconcile')).body.reconciliation;
    expect(older).toMatchObject({ ok: false, mismatched: 1 });
    // N-5 / N-e: the row says why the older payslip no longer matches.
    expect(older.results.find((row) => row.userId === 'syn-mig-02').notes).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'REFRESHED_AFTER_PAYSLIP' })]));
    expect((await legacy.legacyRun(ORG_T, MAR)).status).toBe('exported');
    const reconciled = (await step('reconcile')).body.reconciliation;
    expect(reconciled).toMatchObject({ ok: true, mismatched: 0 });
    expect((await switchNow()).status).toBe(200);
  });

  test('an approved compensation revision after reconcile makes the switch refuse until applied again', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);
    // What routes/compensation.js does when a salary revision is approved: basicSalary only.
    const profile = await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-03' });
    profile.salaryHistory = profile.salaryHistory || [];
    profile.salaryHistory.push({ effectiveDate: new Date(), previousSalary: 70000, newSalary: 72000, changeReason: 'other', changePercentage: 2.86, approvedBy: 'owner-t', notes: 'Approved salary revision' });
    profile.basicSalary = 72000;
    await profile.save();

    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);
    const again = (await step('reconcile')).body.reconciliation;
    expect(again.ok).toBe(false);
    expect(driftOf(again, 'syn-mig-03')).toEqual([expect.objectContaining({ field: 'input.basic', legacy: '72000.00' })]);
    expect((await switchNow()).status).toBe(409);
    expect((await step('apply')).body.result).toMatchObject({ refreshed: 1 });
    expect(await basicOf('syn-mig-03')).toBe('72000.00');
    expect(driftOf((await step('reconcile')).body.reconciliation, 'syn-mig-03')).toEqual([]);
  });

  test('an input HR also changed in Pay setup is not overwritten; it stays listed for HR', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    const profile = await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-02' }).lean();
    await paySetupService.saveEmployee(ORG_T, 'syn-mig-02', {
      templateId: String(profile.payTemplate.templateId), expectedRevision: profile.paySetupRevision,
      payInputs: { ...paySetupService._internal.plainInputs(profile.payInputs), basic: '255000.00' },
    }, hrActor(ORG_T));
    expect((await call('PUT', '/profiles/syn-mig-02', { user: 'hrT', body: { basicSalary: 260000 } })).status).toBe(200);

    expect((await step('apply')).body.result).toMatchObject({ refreshed: 0 });
    expect(await basicOf('syn-mig-02')).toBe('255000.00');
    const again = (await step('reconcile')).body.reconciliation;
    expect(driftOf(again, 'syn-mig-02')).toEqual([expect.objectContaining({ field: 'input.basic', message: expect.stringContaining('Set it in Pay setup') })]);
    expect(again.ok).toBe(false);
  });
});

describe('delta review of 95c3c831: what counts as a salary-profile change', () => {
  const differencesOf = (reconciliation, userId) => (reconciliation.results.find((row) => row.userId === userId)?.differences || []);

  test('S-1: opening an employee\'s salary profile after reconcile does not make it stale', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);
    const before = await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-01' }).lean();
    expect((await call('GET', '/profiles/syn-mig-01', { user: 'hrT' })).status).toBe(200);
    // The view saved the profile (validation metadata), which pays nothing.
    const after = await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-01' }).lean();
    expect(JSON.stringify(after.taxConfig)).not.toBe(JSON.stringify(before.taxConfig));
    expect((await switchNow()).status).toBe(200);
  });

  test('S-2: a pension opt-out after reconcile blocks the switch until apply again accepts it', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);
    expect((await call('PUT', '/profiles/syn-mig-01', { user: 'hrT', body: { statutoryContributions: { pensionOptIn: false } } })).status).toBe(200);
    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);

    const again = (await step('reconcile')).body.reconciliation;
    expect(again.ok).toBe(false);
    expect(differencesOf(again, 'syn-mig-01')).toEqual([expect.objectContaining({ field: 'note.PENSION_OPT_OUT', message: expect.stringContaining('apply again to accept') })]);
    expect((await switchNow()).status).toBe(409);

    const applied = (await step('apply')).body.result;
    expect(applied).toMatchObject({ refreshed: 0, acceptedCount: 1, accepted: [expect.objectContaining({ userId: 'syn-mig-01', notes: [expect.stringContaining('Pension opt-out')] })] });
    // S-C: HR sees the count only, no names or notes. A system administrator sees nothing.
    const { lastApply } = (await status('hrT')).body.migration;
    expect(lastApply).toMatchObject({ acceptedCount: 1, accepted: [], detailHidden: true });
    expect(JSON.stringify(lastApply)).not.toMatch(/Pension|syn-mig-01/);
    expect((await status('adminT')).status).toBe(403);
    expect((await status('ownerT')).body.migration.lastApply.accepted).toHaveLength(1);
    expect((await step('reconcile')).body.reconciliation.ok).toBe(true);
    expect((await switchNow()).status).toBe(200);
  });

  test('S-2: a pay-frequency change after apply blocks the switch', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    expect((await call('PUT', '/profiles/syn-mig-03', { user: 'hrT', body: { payFrequency: 'weekly' } })).status).toBe(200);
    const reconciliation = (await step('reconcile')).body.reconciliation;
    expect(reconciliation.ok).toBe(false);
    expect(differencesOf(reconciliation, 'syn-mig-03')).toEqual([expect.objectContaining({ field: 'note.PAY_FREQUENCY' })]);
    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['NOT_RECONCILED']);
  });

  test('N-1 and N-4: the switch writes the migrated profiles; after it, salary-profile pay changes are refused and other edits still save', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    expect((await switchNow()).status).toBe(200);
    const migrated = await PayrollProfile.find({ organizationId: ORG_T, 'payTemplate.templateId': { $exists: true } }).lean();
    expect(migrated.length).toBe(3);
    expect(migrated.every((profile) => profile.payTemplate.engineSwitchedAt instanceof Date)).toBe(true);

    // S-A: what the employee editor sends (frontend/app/admin/employees/[id]/page.tsx), built from a GET.
    const loaded = (await call('GET', '/profiles/syn-mig-02', { user: 'hrT' })).body;
    const bankOnly = editorPayload(loaded, {
      bankAccounts: [{ ...loaded.bankAccounts[0], accountNumber: '0000000002', branchCode: '998' }],
    });
    const saved = await call('PUT', '/profiles/syn-mig-02', { user: 'hrT', body: bankOnly });
    expect([saved.status, saved.body?.code]).toEqual([200, undefined]);
    expect((await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-02' }).lean()).bankAccounts[0].accountNumber).toBe('0000000002');

    const raise = await call('PUT', '/profiles/syn-mig-02', { user: 'hrT', body: editorPayload(loaded, { basicSalary: 260000 }) });
    expect(raise.status).toBe(409);
    expect(raise.body.code).toBe('PAYROLL_PROFILE_PAY_ON_TEMPLATES');
    expect((await PayrollProfile.findOne({ organizationId: ORG_T, userId: 'syn-mig-02' }).lean()).basicSalary).toBe(250000);

    // S-D: a refused save makes no Identity call; an accepted one does.
    const identity = jest.spyOn(require('axios'), 'put').mockResolvedValue({ data: {} });
    const idpProfileSync = { name: 'Bayo Sample', taxInfo: { taxId: 'SYN-TIN-0002' } };
    const refused = await call('PUT', '/profiles/syn-mig-02', { user: 'hrTidp', body: editorPayload(loaded, { basicSalary: 260000, idpProfileSync }) });
    expect(refused.status).toBe(409);
    expect(identity).not.toHaveBeenCalled();
    // A tax ID sent only to Identity is a pay change too (the template's tax_id input).
    expect((await call('PUT', '/profiles/syn-mig-02', { user: 'hrTidp', body: editorPayload(loaded, { idpProfileSync }) })).status).toBe(409);
    expect(identity).not.toHaveBeenCalled();
    const accepted = await call('PUT', '/profiles/syn-mig-02', { user: 'hrTidp', body: editorPayload(loaded, { notes: 'Synthetic note', idpProfileSync: { name: 'Bayo Sample' } }) });
    expect(accepted.status).toBe(200);
    expect(identity).toHaveBeenCalledTimes(1);
  });

  test('S-B: an organisation that never switched (no engine setting) still saves salary-profile pay', async () => {
    await legacy.seedProfiles(ORG_X, [{ userId: 'syn-x-01', name: 'Eko Newhire', basic: 0 }]);
    expect(await PayrollEngineSetting.countDocuments({ organizationId: ORG_X })).toBe(0);
    const first = await call('PUT', '/profiles/syn-x-01', { user: 'ownerX', body: { basicSalary: 180000 } });
    expect([first.status, first.body?.code]).toEqual([200, undefined]);
    expect((await PayrollProfile.findOne({ organizationId: ORG_X, userId: 'syn-x-01' }).lean()).basicSalary).toBe(180000);
  });

  test('N-b: a missing signing key reaches the owner as a 503 with its own message', async () => {
    const migrationService = require('../PayrollMigrationService');
    jest.spyOn(migrationService, 'reconcile').mockRejectedValue(new migrationService.PayrollMigrationError(503, 'PAYROLL_MIGRATION_KEY_MISSING', 'Payroll migration is not set up on this server. Ask your administrator to provision it.'));
    const answer = await step('reconcile');
    expect(answer.status).toBe(503);
    expect(answer.body).toMatchObject({ code: 'PAYROLL_MIGRATION_KEY_MISSING', error: expect.stringContaining('Ask your administrator') });
  });

  test('N-f: renaming an allowance or a benefit is not a pay change; adding one is', () => {
    const mapping = require('../legacyPayrollMapping');
    const base = {
      userId: 'syn-f', basicSalary: 100000,
      allowances: [{ type: 'other', name: 'Meal card', amount: 5000, paymentKind: 'non_cash' }],
      benefitItems: [{ name: 'Gym' }],
    };
    const renamed = { ...base, allowances: [{ ...base.allowances[0], name: 'Lunch card' }], benefitItems: [{ name: 'Fitness' }] };
    const added = { ...base, benefitItems: [{ name: 'Gym' }, { name: 'Car' }] };
    const view = (profile) => JSON.stringify((({ values, notes }) => ({ values, notes }))(mapping.payView(profile)));
    expect(view(renamed)).toBe(view(base));
    expect(view(added)).not.toBe(view(base));
  });

  test('N-2: the signing key comes from its secret file or variable, and production refuses to run without one', () => {
    const { migrationKey, MIGRATION_KEY_NAME } = require('../PayrollMigrationService')._internal;
    expect(MIGRATION_KEY_NAME).toBe('PAYROLL_MIGRATION_HMAC_SECRET');
    expect(() => migrationKey({ NODE_ENV: 'production' })).toThrow(expect.objectContaining({ code: 'PAYROLL_MIGRATION_KEY_MISSING', statusCode: 503 }));
    expect(() => migrationKey({ NODE_ENV: 'production', PAYROLL_MIGRATION_HMAC_SECRET: 'short' })).toThrow(expect.objectContaining({ code: 'PAYROLL_MIGRATION_KEY_INVALID' }));
    const synthetic = crypto.randomBytes(24).toString('hex');
    expect(migrationKey({ NODE_ENV: 'production', PAYROLL_MIGRATION_HMAC_SECRET: synthetic })).toBe(synthetic);
    // An unreadable key file is the same 503 (N-a), not a 500.
    expect(() => migrationKey({ NODE_ENV: 'production', PAYROLL_MIGRATION_HMAC_SECRET_FILE: 'Z:/no/such/secret-file' })).toThrow(expect.objectContaining({ code: 'PAYROLL_MIGRATION_KEY_MISSING', statusCode: 503 }));
    // N-d: without a key, only development and tests run, on one fixed dev-only key; staging or an unset NODE_ENV refuses.
    expect(migrationKey({ NODE_ENV: 'test' })).toBe(migrationKey({ NODE_ENV: 'development' }));
    expect(migrationKey({ NODE_ENV: 'test' })).toMatch(/^[a-f0-9]{64}$/);
    for (const NODE_ENV of ['staging', undefined]) {
      expect(() => migrationKey({ NODE_ENV })).toThrow(expect.objectContaining({ code: 'PAYROLL_MIGRATION_KEY_MISSING' }));
    }
  });
});

describe('delta review NN1 and NN6: cycles', () => {
  const cycleDoc = (organizationId, status, key) => ({
    organizationId, cycleNumber: `PC-2026-02-${key}`, idempotencyKey: `seed-${key}`, status, createdBy: 'hr-t',
    payPeriod: { type: 'monthly', year: 2026, month: 2, startDate: new Date('2026-02-01'), endDate: new Date('2026-02-28'), paymentDate: new Date('2026-02-25') },
    childRuns: [],
  });

  test('NN1: after the switch, creating a cycle is refused in its own write and nothing is inserted', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    expect((await switchNow()).status).toBe(200);
    const cycles = require('../PayrollCycleService');
    // Past the route's engine check, straight to the write.
    jest.spyOn(cycles, 'preflight').mockResolvedValue({
      ready: true, period: cycleDoc(ORG_T, 'calculating', 'x').payPeriod, reportingCurrency: 'NGN',
      entities: [{ employerEntityId: await legacy.employerOf(ORG_T), currency: 'NGN' }],
    });
    jest.spyOn(cycles, 'getPolicy').mockResolvedValue({ _id: new mongoose.Types.ObjectId(), approvalRequired: false, levels: [] });
    const calculate = jest.spyOn(cycles, 'calculatePending').mockResolvedValue(undefined);
    await expect(cycles.create({ year: 2026, month: 3, idempotencyKey: 'nn1-after-switch' }, { organizationId: ORG_T, userId: 'hr-t', name: 'HR' }))
      .rejects.toMatchObject({ code: 'PAYROLL_ENGINE_TEMPLATES' });
    expect(calculate).not.toHaveBeenCalled();
    expect(await PayrollCycle.countDocuments({ organizationId: ORG_T })).toBe(0);
  });

  test('NN6: after the switch a finished cycle cannot be retracted, and another organisation\'s cycle is 404 on every cycle action', async () => {
    await seedOrg(ORG_T);
    await step('apply');
    await step('reconcile');
    expect((await switchNow()).status).toBe(200);
    const { insertedId: released } = await PayrollCycle.collection.insertOne(cycleDoc(ORG_T, 'released', '001'));
    const { insertedId: foreign } = await PayrollCycle.collection.insertOne(cycleDoc(ORG_X, 'partially_failed', '002'));

    const retract = await call('POST', `/cycles/${released}/retract`, { user: 'ownerT', body: { comments: 'no' } });
    expect(retract.status).toBe(409);
    expect(retract.body.code).toBe('PAYROLL_ENGINE_TEMPLATES');
    expect((await PayrollCycle.findById(released).lean()).status).toBe('released');

    for (const action of ['recalculate-failed', 'approve-and-release', 'submit']) {
      const answer = await call('POST', `/cycles/${foreign}/${action}`, { user: 'hrT', body: {} });
      expect([action, answer.status]).toEqual([action, 404]);
    }
    expect((await PayrollCycle.findById(foreign).lean()).status).toBe('partially_failed');
  });
});
