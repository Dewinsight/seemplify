/**
 * SS-16 phase 4 "done when": a Payroll finance approver cannot change pay.
 *
 * Generated from the routers themselves: every non-GET route of every payroll
 * router server.js mounts is called as the finance approver (the Identity
 * preset on a staff member) and must answer 403, except the short list of
 * own-data routes below, which every employee may use for themselves. A new
 * write route that forgets its role check fails here.
 *
 * Pay runs (/api/payroll/pay-runs) are not in it: finance may approve and
 * reject there, and payRunsRoute.test.js covers that router per role.
 * No database: a route that got past its role check would fail fast on the
 * buffered model call instead of answering 403. Synthetic data only.
 */
const express = require('express');
const mongoose = require('mongoose');

jest.mock('../compensationPolicyService', () => ({
  ...jest.requireActual('../compensationPolicyService'),
  getOrCreateCompensationPolicy: async () => ({ approverRoles: ['hr_admin', 'line_manager'], requireReasonForBonus: false }),
}));
const CompensationRequest = require('../../models/CompensationRequest');

const ORG = 'org-synthetic-finance-matrix';
const STAFF_BASELINE = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'];
const FINANCE_PERMISSIONS = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];
const FINANCE = {
  sub: 'u-finance', id: 'u-finance', name: 'Finance',
  currentOrganization: {
    id: ORG, role: 'staff',
    authorization: { roleKeys: ['employee', 'payroll_finance'], permissionsByApp: { 'payroll-management': [...STAFF_BASELINE, ...FINANCE_PERMISSIONS] } },
  },
};

// Mounted as in server.js.
const MOUNTS = [
  ['/api/payroll/employer-entities', '../../routes/employer-entities'],
  ['/api/payroll/pay-templates', '../../routes/payTemplates'],
  ['/api/payroll/pay-setup', '../../routes/paySetup'],
  ['/api/payroll', '../../routes/payrollCycles'],
  ['/api/payroll', '../../routes/payroll'],
  ['/api/compensation', '../../routes/compensation'],
  ['/api/payroll/banking', '../../routes/banking'],
  ['/api/payroll/dependents', '../../routes/dependents'],
  ['/api/payroll/reports', '../../routes/reports'],
  ['/api/payroll/pay-reports', '../../routes/payReports'], // read only (SS-16 phase 5)
  ['/api/payroll/salary-grades', '../../routes/salary-grades'],
  ['/api/payroll/currencies', '../../routes/currencies'],
  ['/api/payroll/tax', '../../routes/tax'],
];

/**
 * Routes any signed-in employee uses for their own data. They are not HR
 * writes, so finance gets what every employee gets. Keep this list short and
 * explain each entry.
 */
const OWN_DATA = new Map([
  // Their own bank account change request (HR approves it) and withdrawing it.
  ['POST /api/payroll/banking/requests', 'own bank change request'],
  ['DELETE /api/payroll/banking/requests/:id', 'scoped to { userId: the caller }'],
  // Their own dependents (tax reliefs need HR review before they count).
  ['POST /api/payroll/dependents/', 'own dependents'],
  ['PUT /api/payroll/dependents/:id', 'own dependents'],
  ['DELETE /api/payroll/dependents/:id', 'own dependents'],
  ['POST /api/payroll/dependents/declare-none', 'own dependents'],
  // A tax certification review by a reviewer the version names (the service
  // checks the assignment); it changes no pay.
  ['POST /api/payroll/tax/jurisdictions/:id/versions/:versionId/reviews', 'assigned tax reviewers only'],
]);

/** Routes that decide inside the handler: a body and data that reach that check. */
const SETUP = {
  // Raise a pay request for someone else: only HR and their line manager may.
  'POST /api/compensation/request': { body: { userId: 'syn-user-01', type: 'bonus', amount: 100000, effectiveDate: '2026-01-31', reason: 'x' } },
  // Decide someone's pay request: HR admins (or the policy's overtime approvers).
  'POST /api/compensation/:id/action': {
    body: { action: 'approve' },
    mock: () => jest.spyOn(CompensationRequest, 'findOne').mockResolvedValue({ _id: SAMPLE_ID, status: 'pending', type: 'salary_change', userId: 'syn-user-01' }),
  },
};

const SAMPLE_ID = '0123456789abcdef01234567';
const fill = (path) => path.replace(/:userId/g, 'syn-user-01').replace(/:[A-Za-z]+/g, SAMPLE_ID);

function writeRoutes() {
  const routes = [];
  for (const [base, file] of MOUNTS) {
    const router = require(file);
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      for (const method of Object.keys(layer.route.methods)) {
        if (method === 'get' || method === '_all') continue;
        for (const path of paths) routes.push({ method: method.toUpperCase(), route: `${base}${path}`, url: `${base}${fill(path)}` });
      }
    }
  }
  return routes;
}

const ROUTES = writeRoutes();
let server;
let baseUrl;

beforeAll(async () => {
  mongoose.set('bufferTimeoutMS', 300);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(FINANCE)) }; next(); });
  for (const [base, file] of MOUNTS) app.use(base, require(file));
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => res.status(500).json({ error: 'reached the handler' }));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

test('the matrix found the payroll write routes', () => {
  expect(ROUTES.length).toBeGreaterThan(60);
  for (const expected of ['POST /api/payroll/runs/:id/approve', 'POST /api/payroll/runs/:id/recalculate', 'PUT /api/payroll/profiles/:userId',
    'POST /api/payroll/pay-templates/', 'PUT /api/payroll/pay-setup/employees/:userId']) {
    expect(ROUTES.map((item) => `${item.method} ${item.route}`)).toContain(expected);
  }
});

afterEach(() => jest.restoreAllMocks());

test.each(ROUTES.filter((item) => !OWN_DATA.has(`${item.method} ${item.route}`)).map((item) => [`${item.method} ${item.route}`, item]))(
  'finance approver gets 403: %s',
  async (name, item) => {
    const setup = SETUP[name] || {};
    if (setup.mock) setup.mock();
    const response = await fetch(`${baseUrl}${item.url}`, { method: item.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(setup.body || {}) });
    expect(response.status).toBe(403);
  },
);

test('every own-data exception is still a route (no stale allow-list)', () => {
  const names = ROUTES.map((item) => `${item.method} ${item.route}`);
  for (const name of OWN_DATA.keys()) expect(names).toContain(name);
});
