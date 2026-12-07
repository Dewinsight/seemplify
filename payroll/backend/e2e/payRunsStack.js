/**
 * LOCAL E2E ONLY (synthetic data). The API for frontend/e2e-payruns: the real
 * pay template, pay setup, pay run and pay report routers, the write deadline, a
 * single-node in-memory replica set, and a STUB IDENTITY SESSION in place of
 * Seemplify Identity. Each synthetic bearer token is one person:
 *
 *   synthetic-hr       HR manager (submits)
 *   synthetic-hr2      second HR manager (HR review level)
 *   synthetic-owner    organization owner (changes the approval policy)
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
 *                                   # legacy engine (salary profiles, NG tax
 *                                   # rules, a paid February legacy run whose
 *                                   # payslips the legacy tax engine produced);
 *                                   # body { inFlight: true } adds an unfinished
 *                                   # March run that blocks the switch,
 *                                   # { mismatch: true } puts one payslip's
 *                                   # PAYE one kobo off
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
const payTemplateWriteDeadline = require('../middleware/payTemplateWriteDeadline');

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

if (process.env.NODE_ENV === 'production') {
  console.error('payRunsStack is a local E2E harness and refuses to run with NODE_ENV=production.');
  process.exit(1);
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

async function reset() {
  const { db } = mongoose.connection;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips',
    'payrollruns', 'payrollapprovalpolicies', 'payrollsequences', 'paysetupchanges', 'payrolloutputsettings', 'payrollenginesettings']) {
    await db.collection(name).deleteMany({});
  }
  await PayrollProfile.insertMany(EMPLOYEES.map((employee) => ({
    userId: employee.userId,
    organizationId: ORG_ID,
    basicSalary: 0,
    status: 'active',
    employeeInfo: { name: employee.name, email: `${employee.userId}@example.test`, employeeId: employee.employeeId, dateOfJoining: new Date(employee.joined) },
    bankAccounts: employee.bank ? [{ isPrimary: true, accountName: 'Synthetic Account', accountNumber: `00000000${employee.employeeId.slice(-2)}`, bankName: 'Access Bank', branchCode: '044', isVerified: true }] : [],
  })));
}

const LEGACY_EMPLOYEES = [
  { userId: 'syn-user-01', employeeId: 'SYN-001', name: 'Ada Fixture', basic: 500000, housing: 300000, transport: 200000, rent: 1200000 },
  { userId: 'syn-user-02', employeeId: 'SYN-002', name: 'Bayo Sample', basic: 250000, housing: 120000, transport: 80000, rent: 600000 },
  { userId: 'syn-user-03', employeeId: 'SYN-003', name: 'Chidi Testcase', basic: 70000, housing: 0, transport: 0, rent: 0 },
];
const round2 = (value) => Math.round(value * 100) / 100;

/** The same organisation, still on the legacy engine, with a paid February run. */
async function resetLegacy({ inFlight = false, mismatch = false } = {}) {
  await reset();
  const { db } = mongoose.connection;
  const ng = taxJurisdictionService.seedDefinitions.find((seed) => seed.countryCode === 'NG');
  for (const employee of LEGACY_EMPLOYEES) {
    await db.collection('payrollprofiles').updateOne({ organizationId: ORG_ID, userId: employee.userId }, { $set: {
      basicSalary: employee.basic, currency: 'NGN', isActive: true,
      allowances: [
        ...(employee.housing ? [{ type: 'hra', name: 'Housing', amount: employee.housing, isActive: true }] : []),
        ...(employee.transport ? [{ type: 'transport', name: 'Transport', amount: employee.transport, isActive: true }] : []),
      ],
      recurringDeductions: [],
      taxConfig: { jurisdictionCode: 'NG', taxId: 'TEST-TIN-0001', employeeTaxInputs: { annualRentPaid: employee.rent } },
      statutoryContributions: { pensionOptIn: true, pensionAccountNumber: 'PEN000000000001' },
    } });
  }
  const runId = new mongoose.Types.ObjectId();
  await db.collection('payrollruns').insertOne({ _id: runId, organizationId: ORG_ID, runNumber: 'LEGACY-2026-02', status: 'paid', payPeriod: { year: 2026, month: 2 }, currency: 'NGN', createdAt: new Date('2026-02-25T10:00:00Z') });
  for (const employee of LEGACY_EMPLOYEES) {
    const gross = employee.basic + employee.housing + employee.transport;
    const result = await taxJurisdictionService.calculate({
      taxConfig: { jurisdictionCode: 'NG', employeeTaxInputs: { annualRentPaid: employee.rent } },
      versionDefinition: ng.version, configDefinition: ng, grossPay: gross, taxableIncome: gross, basicSalary: employee.basic,
      payFrequency: 'monthly', paymentDate: '2026-02-27', statutoryContributions: { pensionOptIn: true },
      statutoryBases: { pensionablePay: gross, socialSecurityPay: gross, insurablePay: gross },
    });
    const parts = result.statutoryContributions.components;
    const ee = parts.filter((item) => item.payer !== 'employer').reduce((sum, item) => sum + item.amount, 0);
    const er = parts.filter((item) => item.payer === 'employer').reduce((sum, item) => sum + item.amount, 0);
    // mismatch: the first payslip's PAYE one kobo off, as if the legacy run had been adjusted by hand.
    const paye = round2(result.incomeTax.taxAmount + (mismatch && employee === LEGACY_EMPLOYEES[0] ? 0.01 : 0));
    await db.collection('payslips').insertOne({
      organizationId: ORG_ID, userId: employee.userId, payrollRunId: runId, payslipNumber: `LEGACY-2026-02-${employee.employeeId}`,
      status: 'paid', currency: 'NGN', payPeriod: { year: 2026, month: 2 }, employeeSnapshot: { name: employee.name },
      earnings: [
        { type: 'basic', name: 'Basic Salary', amount: employee.basic, taxable: true },
        ...(employee.housing ? [{ type: 'hra', name: 'Housing', amount: employee.housing, taxable: true }] : []),
        ...(employee.transport ? [{ type: 'transport', name: 'Transport', amount: employee.transport, taxable: true }] : []),
      ],
      deductions: [
        { type: 'pension', name: 'Employee Pension Contribution', amount: ee, metadata: { source: 'statutory', liabilityCode: 'NG_PENSION_EMPLOYEE' } },
        { type: 'income_tax', name: 'Income Tax', amount: paye },
      ],
      employerContributions: [{ type: 'pension_match', name: 'Employer Pension Contribution', amount: er }],
      earningsSummary: { grossPay: gross }, netPay: round2(gross - ee - paye), createdAt: new Date('2026-02-27T10:00:00Z'),
    });
  }
  if (inFlight) {
    await db.collection('payrollruns').insertOne({ organizationId: ORG_ID, runNumber: 'LEGACY-2026-03', status: 'calculated', payPeriod: { year: 2026, month: 3 }, currency: 'NGN', createdAt: new Date('2026-03-20T10:00:00Z') });
  }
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
  app.post('/api/__e2e__/reset-legacy', express.json(), async (req, res, next) => {
    try { await resetLegacy({ inFlight: req.body?.inFlight === true, mismatch: req.body?.mismatch === true }); res.json({ ok: true }); } catch (error) { next(error); }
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
  const hrOnly = (req, res, next) => (['owner', 'admin', 'hr_manager'].includes(req.session.user.currentOrganization.role) ? next() : res.status(403).json({ error: 'HR Admin access required' }));
  app.get('/api/payroll/runs', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/cycles', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/approval-policies', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/accounting-contacts', hrOnly, (_req, res) => res.json([]));
  app.get('/api/payroll/employer-entities', hrOnly, (_req, res) => res.json({ entities: [] }));
  app.get('/api/compensation/policy', (_req, res) => res.json(null));
  app.get('/api/compensation/approvals', (_req, res) => res.json({ requests: [] }));
  app.get('/api/dashboard/summary', (_req, res) => res.json({}));

  // The real thing, mounted as server.js mounts it.
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup', '/api/payroll/pay-runs', '/api/payroll/engine'], payTemplateWriteDeadline);
  app.use(express.json());
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  app.use('/api/payroll/pay-runs', payRunsRouter);
  app.use('/api/payroll/pay-reports', payReportsRouter);
  app.use('/api/payroll/engine', payrollEngineRouter);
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
