/**
 * LOCAL E2E ONLY (synthetic data). The API for frontend/e2e-paysetup:
 * the real pay template and pay setup routers, the phase 2 write deadline,
 * a single-node in-memory replica set (so writes run in transactions as in
 * production), and a synthetic HR session in place of Seemplify Identity.
 *
 * The other endpoints the employees list calls (/auth/me, /payroll/idp/*,
 * /payroll/profiles) are small synthetic stand-ins. Never point this at a
 * real database and never run it in production: it trusts any
 * "Bearer synthetic-*" token.
 *
 *   node e2e/paySetupStack.js            # listens on 127.0.0.1:5006
 *   POST /api/__e2e__/reset              # empty database + 10 synthetic employees
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PayTemplate = require('../models/PayTemplate');
const PayTemplateVersion = require('../models/PayTemplateVersion');
const PayrollProfile = require('../models/PayrollProfile');
const PayTemplateAssignmentGuard = require('../models/PayTemplateAssignmentGuard');
const payTemplatesRouter = require('../routes/payTemplates');
const paySetupRouter = require('../routes/paySetup');
const payTemplateWriteDeadline = require('../middleware/payTemplateWriteDeadline');

const PORT = Number(process.env.E2E_API_PORT || 5006);
const WEB_ORIGINS = new Set(['http://127.0.0.1:5007', 'http://localhost:5007']);
const ORG = { id: 'org-e2e-pay-setup', name: 'Synthetic Nigeria Ltd', role: 'hr_manager', isCurrent: true };
const HR_USER = { id: 'synthetic-hr-e2e', sub: 'synthetic-hr-e2e', name: 'Synthetic HR', email: 'hr@example.test' };
const SYNTHETIC = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'services', '__tests__', 'fixtures', 'pay-setup-synthetic-employees.json'), 'utf8',
)).employees;

if (process.env.NODE_ENV === 'production') {
  console.error('paySetupStack is a local E2E harness and refuses to run with NODE_ENV=production.');
  process.exit(1);
}

async function reset() {
  const { db } = mongoose.connection;
  for (const name of ['paytemplates', 'paytemplateversions', 'payrollprofiles', 'paytemplateassignmentguards', 'payslips']) {
    await db.collection(name).deleteMany({});
  }
  await PayrollProfile.insertMany(SYNTHETIC.map((employee) => ({
    userId: employee.userId,
    organizationId: ORG.id,
    basicSalary: 0,
    status: 'active',
    employeeInfo: {
      name: employee.name, email: employee.email, employeeId: employee.employeeId, dateOfJoining: new Date(employee.dateOfJoining),
    },
  })));
}

async function main() {
  const replSet = await MongoMemoryReplSet.create({
    binary: { version: process.env.MONGOMS_VERSION || '8.0.28' },
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await mongoose.connect(replSet.getUri('payroll_pay_setup_e2e'));
  await Promise.all([PayTemplate.init(), PayTemplateVersion.init(), PayrollProfile.init(), PayTemplateAssignmentGuard.init()]);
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
      res.setHeader('Access-Control-Expose-Headers', 'content-disposition, x-pay-setup-rows-capped');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  });
  app.get('/api/__e2e__/health', (_req, res) => res.json({ ok: true }));
  app.post('/api/__e2e__/reset', async (_req, res, next) => {
    try { await reset(); res.json({ ok: true }); } catch (error) { next(error); }
  });

  // Synthetic session (stands in for the OIDC session in server.js).
  app.use('/api', (req, res, next) => {
    if (!/^Bearer synthetic-/.test(req.headers.authorization || '')) return res.status(401).json({ error: 'Sign in' });
    req.session = { user: { ...HR_USER, currentOrganization: { id: ORG.id, role: ORG.role } } };
    return next();
  });

  app.get('/api/auth/me', (_req, res) => res.json({
    user: { ...HR_USER, organizations: [ORG], teams: [] },
    currentOrganizationId: ORG.id,
    currentOrganization: ORG,
  }));
  app.get('/api/payroll/idp/members', (_req, res) => res.json({
    syncAvailable: true,
    members: SYNTHETIC.map((employee) => ({
      id: employee.userId, sub: employee.userId, name: employee.name, email: employee.email, employeeId: employee.employeeId,
      role: 'employee', onboardingStatus: 'completed',
    })),
  }));
  app.get('/api/payroll/idp/teams', (_req, res) => res.json({ syncAvailable: true, teams: [] }));
  app.get('/api/payroll/profiles', async (_req, res, next) => {
    try {
      const profiles = await PayrollProfile.find({ organizationId: ORG.id }).select('-payInputs -openingYtd').lean();
      res.json({ profiles });
    } catch (error) { next(error); }
  });

  // The real thing, mounted as server.js mounts it.
  app.use(['/api/payroll/pay-templates', '/api/payroll/pay-setup'], payTemplateWriteDeadline);
  app.use(express.json());
  app.use('/api/payroll/pay-templates', payTemplatesRouter);
  app.use('/api/payroll/pay-setup', paySetupRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not in the pay setup E2E harness' }));
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => {
    console.error('[pay-setup e2e]', error);
    res.status(500).json({ error: 'E2E harness error' });
  });

  // Loopback only, on both stacks: the browser resolves "localhost" (the
  // frontend's default API host) to ::1 first.
  const servers = [app.listen(PORT, '127.0.0.1', () => console.log(`pay setup E2E API on http://127.0.0.1:${PORT}/api`))];
  const ipv6 = app.listen(PORT, '::1');
  ipv6.on('error', (error) => console.warn('[pay-setup e2e] no IPv6 loopback:', error.code));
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
