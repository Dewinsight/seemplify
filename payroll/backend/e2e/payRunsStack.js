/**
 * LOCAL E2E ONLY (synthetic data). The API for frontend/e2e-payruns: the real
 * pay template, pay setup, pay run and pay report routers, the write deadline, a
 * single-node in-memory replica set, and a STUB IDENTITY SESSION in place of
 * Seemplify Identity. Each synthetic bearer token is one person:
 *
 *   synthetic-hr       HR manager (submits)
 *   synthetic-hr2      second HR manager (HR review level)
 *   synthetic-owner    organization owner (changes the approval policy)
 *   synthetic-hr-rw    HR for Rwanda only, as Identity sends it: payrollByCountry
 *   synthetic-finance  staff member with the Identity "Payroll finance
 *                      approver" preset: roleKeys payroll_finance and the
 *                      five payroll permissions, as the IdP would sign them
 *
 * Never point this at a real database and never run it in production: it
 * trusts any "Bearer synthetic-*" token.
 *
 *   node e2e/payRunsStack.js        # listens on 127.0.0.1:5006
 *   POST /api/__e2e__/reset         # empty database + 3 synthetic employees
 *   POST /api/__e2e__/reset-legacy  # SS-16 phase 6: an organisation still on the
 *                                   # legacy engine. Salary profiles, then a
 *                                   # February run made through the real legacy
 *                                   # routes (calculate, submit, approve,
 *                                   # finalize: exported, with the payslips the
 *                                   # legacy code writes; e2e/legacyLifecycle.js).
 *                                   # body { inFlight: true } adds a March run
 *                                   # left calculated (it blocks the switch);
 *                                   # { mismatch: true } gives Ada a raise after
 *                                   # February (transport 200,000 -> 200,100),
 *                                   # so her stored setup no longer matches;
 *                                   # { noHistory: true } makes no legacy run at
 *                                   # all (the owner must confirm the switch)
 *   POST /api/__e2e__/rate-history  # replaces the exchange rates with body
 *                                   # { days } daily syncs of every currency,
 *                                   # as the nightly sync leaves them
 */
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../models/PayTemplate');
const PayTemplateVersion = require('../models/PayTemplateVersion');
const PayrollProfile = require('../models/PayrollProfile');
const PayrollRun = require('../models/PayrollRun');
const Payslip = require('../models/Payslip');
const PayrollApprovalPolicy = require('../models/PayrollApprovalPolicy');
const PayTemplateAssignmentGuard = require('../models/PayTemplateAssignmentGuard');
const PaySetupChange = require('../models/PaySetupChange');
const payTemplatesRouter = require('../routes/payTemplates');
const paySetupRouter = require('../routes/paySetup');
const payRunsRouter = require('../routes/payRuns');
const payReportsRouter = require('../routes/payReports');
const PayrollOutputSettings = require('../models/PayrollOutputSettings');
const PayrollEngineSetting = require('../models/PayrollEngineSetting');
const TaxJurisdictionConfig = require('../models/TaxJurisdictionConfig');
const taxJurisdictionService = require('../services/TaxJurisdictionService');
const payrollEngineRouter = require('../routes/payrollEngine');
const currenciesRouter = require('../routes/currencies');
const ExchangeRate = require('../models/ExchangeRate');
const currencyService = require('../services/CurrencyService');
const payTemplateWriteDeadline = require('../middleware/payTemplateWriteDeadline');
const legacy = require('./legacyLifecycle');

const PORT = Number(process.env.E2E_API_PORT || 5006);
const WEB_ORIGINS = new Set(['http://127.0.0.1:5007', 'http://localhost:5007']);
const ORG_ID = 'org-e2e-pay-runs';
const ORG_NAME = 'Synthetic Nigeria Ltd';
const FINANCE_PERMISSIONS = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own',
  'payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];

const PEOPLE = {
  'synthetic-hr': { sub: 'synthetic-hr-e2e', name: 'Synthetic HR', email: 'hr@example.test', role: 'hr_manager' },
  'synthetic-hr2': { sub: 'synthetic-hr2-e2e', name: 'Synthetic Reviewer', email: 'reviewer@example.test', role: 'hr_manager' },
  'synthetic-owner': { sub: 'synthetic-owner-e2e', name: 'Synthetic Owner', email: 'owner@example.test', role: 'owner' },
  'synthetic-hr-rw': {
    sub: 'synthetic-hr-rw-e2e', name: 'Synthetic Rwanda HR', email: 'rwanda-hr@example.test', role: 'hr_manager',
    authorization: {
      roleKeys: ['hr_manager'],
      permissionsByApp: { 'payroll-management': ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'] },
      payrollByCountry: { countries: ['RW'], permissions: [...FINANCE_PERMISSIONS, 'compensation:manage:all', 'payrollrun:manage', 'payrollrun:execute'] },
    },
  },
  'synthetic-finance': {
    sub: 'synthetic-finance-e2e', name: 'Synthetic Finance', email: 'finance@example.test', role: 'staff',
    authorization: { roleKeys: ['employee', 'payroll_finance'], permissionsByApp: { 'payroll-management': FINANCE_PERMISSIONS } },
  },
};

const EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', joined: '2024-03-01', bank: true },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', joined: '2023-01-09', bank: true },
  { userId: 'syn-user-03', employeeId: 'SYN-003', name: 'Chidi Testcase', joined: '2022-06-15', bank: false },
];

// Made-up people in Rwanda and the UK (e2e-payruns/global-payroll.spec.ts).
const GLOBAL_EMPLOYEES = [
  { userId: 'syn-rw-01', employeeId: 'SYN-RW-1', name: 'Keza Fixture', country: 'RW', joined: '2024-03-01', account: { accountName: 'Synthetic Account', accountNumber: '4001-TEST-0001', bankName: 'Example Bank Kigali', swiftCode: 'EXMPRWRW' } },
  { userId: 'syn-rw-02', employeeId: 'SYN-RW-2', name: 'Manzi Sample', country: 'RW', joined: '2024-05-06', account: { accountName: 'Synthetic Account', accountNumber: '4001-TEST-0002', bankName: 'Example Bank Kigali', swiftCode: 'EXMPRWRW' } },
  { userId: 'syn-gb-01', employeeId: 'SYN-GB-1', name: 'Robin Testcase', country: 'GB', joined: '2024-06-03', account: { accountName: 'Synthetic Account', accountNumber: '00000001', branchCode: '00-00-00', bankName: 'Example Bank London' } },
];

if (process.env.NODE_ENV === 'production') {
  console.error('payRunsStack is a local E2E harness and refuses to run with NODE_ENV=production.');
  process.exit(1);
}

// The migration's signing key for this run only: random, in memory, never written anywhere.
if (!process.env.PAYROLL_MIGRATION_HMAC_SECRET && !process.env.PAYROLL_MIGRATION_HMAC_SECRET_FILE) {
  process.env.PAYROLL_MIGRATION_HMAC_SECRET = require('crypto').randomBytes(32).toString('hex');
}

function organizationOf(person) {
  return { id: ORG_ID, name: ORG_NAME, role: person.role, isCurrent: true, ...(person.authorization ? { authorization: person.authorization } : {}) };
}

function sessionUser(person) {
  return {
    id: person.sub, sub: person.sub, name: person.name, email: person.email,
    organizations: [organizationOf(person)],
    currentOrganization: organizationOf(person),
    teams: [],
  };
}

/** Everything but the global tax packs (seeded once at start). */
async function clearAll() {
  const { db } = mongoose.connection;
  for (const { name } of await db.listCollections().toArray()) {
    if (name === 'taxjurisdictionconfigs') await db.collection(name).deleteMany({ organizationId: ORG_ID });
    else if (!name.startsWith('system.')) await db.collection(name).deleteMany({});
  }
}

async function reset({ staff = EMPLOYEES } = {}) {
  await clearAll();
  await PayrollProfile.insertMany(staff.map((employee) => ({
    userId: employee.userId,
    organizationId: ORG_ID,
    basicSalary: 0,
    status: 'active',
    ...(employee.country ? { taxAssignment: { workCountryCode: employee.country } } : {}),
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId, dateOfJoining: new Date(employee.joined) },
    bankAccounts: employee.account ? [{ isPrimary: true, isVerified: true, ...employee.account }] : employee.bank ? [{ isPrimary: true, accountName: 'Synthetic Account', accountNumber: `00000000${employee.employeeId.slice(-2)}`, bankName: 'Access Bank', branchCode: '044', isVerified: true }] : [],
  })));
}

const LEGACY_EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', basic: 500000, housing: 300000, transport: 200000, rent: 1200000 },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', basic: 250000, housing: 120000, transport: 80000, rent: 600000 },
  { userId: 'syn-user-03', employeeId: 'SYN-003', name: 'Chidi Testcase', basic: 70000, housing: 0, transport: 0, rent: 0 },
];
/**
 * The same organisation, still on the legacy engine, with a February run made
 * and finalized through the real legacy routes (review: no hand-made runs).
 */
async function resetLegacy({ inFlight = false, mismatch = false, noHistory = false } = {}) {
  await clearAll();
  await legacy.seedProfiles(ORG_ID, LEGACY_EMPLOYEES);
  if (noHistory) return;
  const february = await legacy.legacyRun(ORG_ID, { year: 2026, month: 2, paymentDate: '2026-02-27' });
  if (february.status !== 'exported') throw new Error(`The February legacy run ended ${february.status}, not exported.`);
  if (mismatch) {
    // A raise after February: the setup the migration stores no longer gives February's pay.
    await mongoose.connection.db.collection('payrollprofiles').updateOne(
      { organizationId: ORG_ID, userId: LEGACY_EMPLOYEES[0].userId, 'allowances.type': 'transport' },
      { $set: { 'allowances.$.amount': LEGACY_EMPLOYEES[0].transport + 100 } },
    );
  }
  if (inFlight) await legacy.legacyRun(ORG_ID, { year: 2026, month: 3, paymentDate: '2026-03-27', stopAt: 'calculated' });
}

/** One rate per currency per day: each is closed by the next day's, none is deleted. */
async function seedRateHistory(days) {
  const DAY = 24 * 60 * 60 * 1000;
  const today = new Date().setUTCHours(0, 0, 0, 0);
  const codes = currencyService.getSupportedCurrencyCodes().filter((code) => code !== 'USD');
  const rows = [];
  for (let age = days - 1; age >= 0; age -= 1) {
    const effectiveDate = new Date(today - age * DAY);
    codes.forEach((code, index) => rows.push({
      organizationId: ORG_ID, baseCurrency: 'USD', targetCurrency: code, rate: index + 1 + age / 1000, effectiveDate,
      ...(age > 0 ? { expiresAt: new Date(effectiveDate.getTime() + DAY - 1) } : {}),
      source: 'api', createdByName: 'System', isActive: true,
    }));
  }
  await ExchangeRate.deleteMany({ organizationId: ORG_ID });
  await ExchangeRate.insertMany(rows, { ordered: false });
  return rows.length;
}

async function main() {
  const replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri('payroll_pay_runs_e2e'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init(),
    PayrollRun.init(), Payslip.init(), PayrollApprovalPolicy.init(), PaySetupChange.init(), PayrollOutputSettings.init(),
    PayrollEngineSetting.init(), TaxJurisdictionConfig.init()]);
  await taxJurisdictionService.seedGlobalDefaults();
  await reset();

  const app = express();
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && WEB_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      // Phase 5 downloads: the file name and the export log headers (as server.js).
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Id, X-File-Sha256, X-Run-Revision');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });
  app.get('/api/__e2e__/health', (_req, res) => res.json({ ok: true }));
  app.post('/api/__e2e__/reset', async (_req, res, next) => {
    try { await reset(); res.json({ ok: true }); } catch (error) { next(error); }
  });
  app.post('/api/__e2e__/reset-global', async (_req, res, next) => {
    try { await reset({ staff: GLOBAL_EMPLOYEES }); res.json({ ok: true }); } catch (error) { next(error); }
  });
  app.post('/api/__e2e__/reset-legacy', express.json(), async (req, res, next) => {
    try { await resetLegacy({ inFlight: req.body?.inFlight === true, mismatch: req.body?.mismatch === true, noHistory: req.body?.noHistory === true }); res.json({ ok: true }); } catch (error) { next(error); }
  });

  app.post('/api/__e2e__/rate-history', express.json(), async (req, res, next) => {
    try { res.json({ rates: await seedRateHistory(Number(req.body?.days)) }); } catch (error) { next(error); }
  });

  // Stub Identity session (stands in for the OIDC session in server.js).
  app.use('/api', (req, res, next) => {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/, '');
    const person = PEOPLE[token];
    if (!person) return res.status(401).json({ error: 'Sign in' });
    req.session = { user: sessionUser(person) };
    return next();
  });

  app.get('/api/auth/me', (req, res) => res.json({
    user: req.session.user,
    currentOrganizationId: ORG_ID,
    currentOrganization: req.session.user.currentOrganization,
  }));
  // Small stand-ins for the other screens the pages touch.
  const hrOnly = (req, res, next) => (['owner', 'admin', 'hr_manager'].includes(req.session.user.currentOrganization.role)
    && !req.session.user.currentOrganization.authorization?.payrollByCountry ? next() : res.status(403).json({ error: 'HR Admin access required' }));
  app.get('/api/payroll/runs', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/cycles', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/approval-policies', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/accounting-contacts', hrOnly, (_req, res) => res.json([]));
  app.get('/api/compensation/policy', (_req, res) => res.json(null));
  app.get('/api/compensation/approvals', (_req, res) => res.json({ requests: [] }));
  app.get('/api/dashboard/summary', (_req, res) => res.json({}));

  // The real thing, mounted as server.js mounts it.
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs', '/api/payroll/engine'], payTemplateWriteDeadline);
  app.use(express.json());
  app.use('/api/payroll/employer-entities', require('../routes/employer-entities'));
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  app.use('/api/payroll/pay-runs', payRunsRouter);
  app.use('/api/payroll/pay-reports', payReportsRouter);
  app.use('/api/payroll/engine', payrollEngineRouter);
  app.use('/api/currencies', currenciesRouter);
  app.use('/api/payroll/currencies', currenciesRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not in the pay runs E2E harness' }));
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => {
    console.error('[pay-runs e2e]', error);
    res.status(500).json({ error: 'E2E harness error' });
  });

  const servers = [app.listen(PORT, '127.0.0.1', () => console.log(`pay runs E2E API on http://127.0.0.1:${PORT}/api`))];
  const ipv6 = app.listen(PORT, '::1');
  ipv6.on('error', (error) => console.warn('[pay-runs e2e] no IPv6 loopback:', error.code));
  servers.push(ipv6);
  const stop = async () => {
    servers.forEach((server) => server.close());
    await mongoose.disconnect();
    await replSet.stop();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
