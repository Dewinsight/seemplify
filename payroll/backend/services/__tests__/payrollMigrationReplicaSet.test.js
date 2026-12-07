/**
 * SS-16 phase 6: legacy salary-profile payroll -> Pay Templates, against a
 * real single-node replica set: HTTP -> routes/payrollEngine.js ->
 * PayrollMigrationService -> MongoDB.
 *
 * Fixtures (synthetic data only):
 * - TYPICAL: three Nigerian employees on the NG-2026-NTA pack with a paid
 *   legacy February run, plus a leaver. Payslip amounts come from the legacy
 *   tax engine itself (TaxJurisdictionService.calculate).
 * - IN_FLIGHT: the same, plus an unfinished legacy March run.
 * - MISMATCH: the same, but one payslip's PAYE is one kobo off.
 *
 * Covers: the dry run writes nothing but its report; apply is idempotent and
 * resumable (--limit); reconciliation to the kobo and every mismatch named;
 * the switch needs an owner, a confirmed revision and a clean reconciliation,
 * is refused for unfinished legacy runs, a stale reconciliation and a
 * mismatch, and exactly one of two concurrent switches wins; abort undoes an
 * applied migration and the next attempt gets new templates; after the switch
 * the legacy run routes answer 409 PAYROLL_ENGINE_TEMPLATES; historical
 * legacy runs and payslips are byte-for-byte unchanged; the retired tax
 * certification routes are gone; finance and HR cannot run owner steps.
 */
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
const TaxJurisdictionConfig = require('../../models/TaxJurisdictionConfig');
const taxJurisdictionService = require('../TaxJurisdictionService');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');

jest.setTimeout(300000);

const ORG_T = 'org-rs-migrate-typical';
const ORG_F = 'org-rs-migrate-inflight';
const ORG_M = 'org-rs-migrate-mismatch';
const NG = taxJurisdictionService.seedDefinitions.find((seed) => seed.countryCode === 'NG');

const STAFF = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'];
const FINANCE = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];
const member = (sub, org, role) => ({ id: sub, sub, name: sub, currentOrganization: { id: org, role } });
const USERS = {
  ownerT: member('owner-t', ORG_T, 'owner'),
  ownerF: member('owner-f', ORG_F, 'owner'),
  ownerM: member('owner-m', ORG_M, 'owner'),
  hrT: member('hr-t', ORG_T, 'hr_manager'),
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

let replSet;
let server;
let baseUrl;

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
  const db = mongoose.connection.db;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
    'paysetupchanges', 'payrollruns', 'payrollcycles', 'payrollenginesettings']) {
    await db.collection(name).deleteMany({});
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

const round = (value) => Math.round(value * 100) / 100;

/** What the legacy engine paid this employee, from TaxJurisdictionService itself. */
async function legacyFigures(employee) {
  const pensionable = employee.basic + (employee.housing || 0) + (employee.transport || 0);
  const gross = pensionable;
  const result = await taxJurisdictionService.calculate({
    taxConfig: { jurisdictionCode: 'NG', employeeTaxInputs: { annualRentPaid: employee.rent || 0 } },
    versionDefinition: NG.version,
    configDefinition: NG,
    grossPay: gross,
    taxableIncome: gross,
    basicSalary: employee.basic,
    payFrequency: 'monthly',
    paymentDate: '2026-02-27',
    statutoryContributions: { pensionOptIn: true },
    statutoryBases: { pensionablePay: pensionable, socialSecurityPay: gross, insurablePay: gross },
  });
  const comps = result.statutoryContributions.components;
  const pensionEe = comps.filter((item) => item.payer !== 'employer').reduce((sum, item) => sum + item.amount, 0);
  const pensionEr = comps.filter((item) => item.payer === 'employer').reduce((sum, item) => sum + item.amount, 0);
  const paye = result.incomeTax.taxAmount;
  return { gross, pensionEe, pensionEr, paye, net: round(gross - pensionEe - paye) };
}

function profileDoc(organizationId, employee) {
  return {
    userId: employee.userId,
    organizationId,
    basicSalary: employee.basic,
    currency: 'NGN',
    status: employee.status || 'active',
    isActive: employee.status !== 'terminated',
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.userId.toUpperCase(), dateOfJoining: new Date('2024-01-08') },
    allowances: [
      ...(employee.housing ? [{ type: 'hra', name: 'Housing', amount: employee.housing, isActive: true }] : []),
      ...(employee.transport ? [{ type: 'transport', name: 'Transport', amount: employee.transport, isActive: true }] : []),
    ],
    recurringDeductions: [],
    taxConfig: { jurisdictionCode: 'NG', taxId: 'TEST-TIN-0001', employeeTaxInputs: { annualRentPaid: employee.rent || 0 } },
    statutoryContributions: { pensionOptIn: true, pensionAccountNumber: 'PEN000000000001' },
    bankAccounts: [{ isPrimary: true, accountName: 'Synthetic Account', accountNumber: '0000000001', bankName: 'Example Test Bank', isVerified: true }],
    paySetupRevision: 0,
    createdAt: new Date('2024-01-08'),
  };
}

async function payslipDoc(organizationId, runId, employee, { payeOffset = 0 } = {}) {
  const figures = await legacyFigures(employee);
  const paye = round(figures.paye + payeOffset);
  return {
    organizationId,
    userId: employee.userId,
    payrollRunId: runId,
    payslipNumber: `PS-${organizationId}-2026-02-${employee.userId}`,
    status: 'paid',
    currency: 'NGN',
    payPeriod: { year: 2026, month: 2 },
    employeeSnapshot: { name: employee.name },
    earnings: [
      { type: 'basic', name: 'Basic Salary', amount: employee.basic, taxable: true },
      ...(employee.housing ? [{ type: 'hra', name: 'Housing', amount: employee.housing, taxable: true }] : []),
      ...(employee.transport ? [{ type: 'transport', name: 'Transport', amount: employee.transport, taxable: true }] : []),
    ],
    deductions: [
      { type: 'pension', name: 'Employee Pension Contribution', amount: figures.pensionEe, metadata: { source: 'statutory', liabilityCode: 'NG_PENSION_EMPLOYEE' } },
      { type: 'income_tax', name: 'Income Tax', amount: paye },
    ],
    employerContributions: [{ type: 'pension_match', name: 'Employer Pension Contribution', amount: figures.pensionEr }],
    earningsSummary: { grossPay: figures.gross },
    netPay: round(figures.gross - figures.pensionEe - paye),
    createdAt: new Date('2026-02-27T10:00:00Z'),
  };
}

/** Profiles, the paid February legacy run and its payslips. */
async function seedOrg(organizationId, { mismatch = false, inFlight = false } = {}) {
  const db = mongoose.connection.db;
  await db.collection('payrollprofiles').insertMany([...EMPLOYEES, LEAVER].map((employee) => profileDoc(organizationId, employee)));
  const runId = new mongoose.Types.ObjectId();
  await db.collection('payrollruns').insertOne({
    _id: runId, organizationId, runNumber: `${organizationId}-2026-02`, status: 'paid',
    payPeriod: { year: 2026, month: 2 }, currency: 'NGN', createdAt: new Date('2026-02-25T10:00:00Z'),
  });
  const slips = [];
  for (const [index, employee] of EMPLOYEES.entries()) {
    slips.push(await payslipDoc(organizationId, runId, employee, { payeOffset: mismatch && index === 0 ? 0.01 : 0 }));
  }
  await db.collection('payslips').insertMany(slips);
  let inFlightRunId = null;
  if (inFlight) {
    inFlightRunId = new mongoose.Types.ObjectId();
    await db.collection('payrollruns').insertOne({
      _id: inFlightRunId, organizationId, runNumber: `${organizationId}-2026-03`, status: 'calculated',
      payPeriod: { year: 2026, month: 3 }, currency: 'NGN', createdAt: new Date('2026-03-20T10:00:00Z'),
    });
  }
  return { runId, inFlightRunId };
}

async function historical(organizationId) {
  const db = mongoose.connection.db;
  return {
    runs: await db.collection('payrollruns').find({ organizationId }).sort({ _id: 1 }).toArray(),
    payslips: await db.collection('payslips').find({ organizationId }).sort({ _id: 1 }).toArray(),
  };
}

const status = (user = 'ownerT') => call('GET', '/engine', { user });
const step = (name, user = 'ownerT', body = {}) => call('POST', `/engine/migration/${name}`, { user, body });
const switchNow = async (user = 'ownerT', revision) => {
  const expectedRevision = revision ?? (await status(user)).body.revision;
  return call('POST', '/engine/switch', { user, body: { confirm: true, expectedRevision } });
};

describe('typical legacy organisation', () => {
  test('dry run reports the plan and reconciles, and writes nothing but its report', async () => {
    await seedOrg(ORG_T);
    const before = await historical(ORG_T);
    const profilesBefore = await mongoose.connection.db.collection('payrollprofiles').find({ organizationId: ORG_T }).sort({ userId: 1 }).toArray();

    const initial = await status();
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({ engine: 'legacy', canSwitch: false, migration: { status: 'not_started' }, actor: { canManage: true } });

    const dry = await step('dry-run');
    expect(dry.status).toBe(200);
    const { report } = dry.body;
    expect(report.summary).toMatchObject({ profiles: 4, templates: 1, toAssign: 3, cannotAssign: 0, skipped: 1, inFlightRuns: 0, reconciliationOk: true });
    expect(report.lastLegacyPeriod).toEqual({ year: 2026, month: 2, runs: 1 });
    expect(report.reconciliation).toMatchObject({ sampled: 3, matched: 3, mismatched: 0, ok: true });
    const ada = report.reconciliation.results.find((row) => row.userId === 'syn-mig-01');
    expect(ada.legacy).toEqual({ gross: '1000000.00', net: '775500.00', paye: '144500.00', employerCost: '1100000.00' });
    expect(ada.template).toEqual(ada.legacy);
    // Sensitive inputs are never in the report, and no bank account number anywhere.
    const text = JSON.stringify(report);
    expect(text).not.toContain('0000000001');
    expect(text).not.toContain('PEN000000000001');
    expect(text).not.toContain('TEST-TIN-0001');

    expect(await PayTemplate.countDocuments({ organizationId: ORG_T })).toBe(0);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_T })).toBe(0);
    expect(await mongoose.connection.db.collection('payrollprofiles').find({ organizationId: ORG_T }).sort({ userId: 1 }).toArray()).toEqual(profilesBefore);
    expect(await historical(ORG_T)).toEqual(before);
    const setting = await PayrollEngineSetting.findOne({ organizationId: ORG_T }).lean();
    expect(setting).toMatchObject({ engine: 'legacy', migration: { status: 'not_started' } });
    expect(setting.history.map((entry) => entry.action)).toEqual(['dry_run']);
  });

  test('apply, reconcile, switch: legacy routes then refuse with PAYROLL_ENGINE_TEMPLATES; history is untouched', async () => {
    await seedOrg(ORG_T);
    const before = await historical(ORG_T);

    const applied = await step('apply');
    expect(applied.status).toBe(200);
    expect(applied.body.result).toMatchObject({ templatesCreated: 1, assigned: 3, remaining: 0, cannotAssign: [] });
    const template = await PayTemplate.findOne({ organizationId: ORG_T }).lean();
    expect(template.migrationSourceKey).toMatch(/^legacy-1-[a-f0-9]{24}$/);
    const assigned = await PayrollProfile.find({ organizationId: ORG_T, 'payTemplate.templateId': template._id }).lean();
    expect(assigned.map((profile) => profile.userId).sort()).toEqual(EMPLOYEES.map((employee) => employee.userId));
    expect(assigned.find((profile) => profile.userId === 'syn-mig-01').payInputs).toMatchObject({ basic: '500000.00', housing: '300000.00', annual_rent: '1200000.00' });
    // The leaver stays as they were; legacy salary fields are kept (history reads them).
    const leaver = await PayrollProfile.findOne({ organizationId: ORG_T, userId: LEAVER.userId }).lean();
    expect(leaver.payTemplate?.templateId).toBeFalsy();
    expect(assigned.find((profile) => profile.userId === 'syn-mig-01').basicSalary).toBe(500000);
    expect(await PaySetupChange.countDocuments({ organizationId: ORG_T, source: 'legacy_migration' })).toBe(3);

    let view = await status();
    expect(view.body).toMatchObject({ canSwitch: false, migration: { status: 'applied', assignedCount: 3 } });
    expect(view.body.checks.blockers.map((blocker) => blocker.code)).toEqual(['NOT_RECONCILED']);

    const reconciled = await step('reconcile');
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.reconciliation).toMatchObject({ ok: true, sampled: 3, matched: 3, mismatched: 0 });

    view = await status();
    expect(view.body).toMatchObject({ canSwitch: true, migration: { status: 'reconciled' } });

    // Confirmation and revision are required.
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
    // ...the migration steps refuse, and the switch is one-way.
    expect((await step('apply')).body.code).toBe('PAYROLL_ENGINE_ALREADY_TEMPLATES');
    expect((await step('abort')).body.code).toBe('PAYROLL_ENGINE_ALREADY_TEMPLATES');
    expect((await switchNow()).body.blockers.map((blocker) => blocker.code)).toEqual(['ALREADY_TEMPLATES']);

    // ...and historical legacy runs and payslips still read, byte for byte as they were.
    expect(await historical(ORG_T)).toEqual(before);
    const history = await call('GET', '/runs', { user: 'hrT' });
    expect(history.status).toBe(200);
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

  test('only the owner runs steps; HR and admin read the status, finance reads nothing', async () => {
    await seedOrg(ORG_T);
    for (const user of ['hrT', 'adminT']) {
      const read = await status(user);
      expect(read.status).toBe(200);
      expect(read.body.actor.canManage).toBe(false);
      for (const name of ['dry-run', 'apply', 'reconcile', 'abort']) {
        const refused = await step(name, user);
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('ORGANIZATION_OWNER_REQUIRED');
      }
      expect((await switchNow(user, 0)).body.code).toBe('ORGANIZATION_OWNER_REQUIRED');
    }
    const finance = await status('finT');
    expect(finance.status).toBe(403);
    expect((await step('apply', 'finT')).status).toBe(403);
    expect(await PayrollEngineSetting.countDocuments({})).toBe(0);
    expect(finance.text).not.toContain('syn-mig');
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

describe('organisation with an unfinished legacy run', () => {
  test('reconciles, but the switch is refused until the run is finished or cancelled', async () => {
    const { inFlightRunId } = await seedOrg(ORG_F, { inFlight: true });
    const dry = await step('dry-run', 'ownerF');
    expect(dry.body.report.summary.inFlightRuns).toBe(1);
    expect(dry.body.report.inFlight.runs[0]).toMatchObject({ status: 'calculated', period: { year: 2026, month: 3 } });

    await step('apply', 'ownerF');
    expect((await step('reconcile', 'ownerF')).body.reconciliation.ok).toBe(true);
    const view = await status('ownerF');
    expect(view.body.canSwitch).toBe(false);
    expect(view.body.checks.blockers.map((blocker) => blocker.code)).toEqual(['LEGACY_IN_FLIGHT']);

    const blocked = await switchNow('ownerF');
    expect(blocked.status).toBe(409);
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['LEGACY_IN_FLIGHT']);
    expect((await PayrollEngineSetting.findOne({ organizationId: ORG_F }).lean()).engine).toBe('legacy');

    // HR cancels the March run (a legacy action: the migration never touches it).
    await mongoose.connection.db.collection('payrollruns').updateOne({ _id: inFlightRunId }, { $set: { status: 'cancelled' } });
    expect((await switchNow('ownerF')).status).toBe(200);
  });

  test('a legacy run locked after the reconciliation makes it stale', async () => {
    const { inFlightRunId } = await seedOrg(ORG_F, { inFlight: true });
    await step('apply', 'ownerF');
    await step('reconcile', 'ownerF');
    await mongoose.connection.db.collection('payrollruns').updateOne({ _id: inFlightRunId }, { $set: { status: 'paid' } });
    const blocked = await switchNow('ownerF');
    expect(blocked.body.blockers.map((blocker) => blocker.code)).toEqual(['RECONCILIATION_STALE']);
  });
});

describe('organisation whose reconciliation does not match', () => {
  test('every difference is reported, the switch is refused, and abort undoes the migration', async () => {
    await seedOrg(ORG_M, { mismatch: true });
    const before = await historical(ORG_M);
    const dry = await step('dry-run', 'ownerM');
    expect(dry.body.report.summary.reconciliationOk).toBe(false);

    await step('apply', 'ownerM');
    const reconciled = await step('reconcile', 'ownerM');
    expect(reconciled.status).toBe(200);
    const { reconciliation } = reconciled.body;
    expect(reconciliation).toMatchObject({ ok: false, sampled: 3, matched: 2, mismatched: 1 });
    const different = reconciliation.results.find((row) => !row.ok);
    expect(different.userId).toBe('syn-mig-01');
    expect(different.differences).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'paye', legacy: '144500.01', template: '144500.00', difference: '-0.01' }),
      expect.objectContaining({ field: 'net', legacy: '775499.99', template: '775500.00', difference: '0.01' }),
    ]));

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
    await seedOrg(ORG_M, { mismatch: true });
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

test('the retired tax certification routes are gone; the tax screens that stay still answer', async () => {
  for (const [method, route] of [
    ['POST', '/tax/jurisdictions/x/reviewers'],
    ['POST', '/tax/jurisdictions/x/reviewers/y/revoke'],
    ['GET', '/tax/jurisdictions/x/versions/y/review-context'],
    ['POST', '/tax/jurisdictions/x/versions/y/reviews'],
    ['POST', '/tax/jurisdictions/x/versions/y/automated-review'],
    ['POST', '/tax/jurisdictions/x/publish'],
  ]) {
    expect((await call(method, route, { user: 'ownerT', body: method === 'POST' ? {} : undefined })).status).toBe(404);
  }
  expect((await call('GET', '/tax/jurisdictions', { user: 'ownerT' })).status).toBe(200);
});
