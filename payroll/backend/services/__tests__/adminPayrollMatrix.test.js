/**
 * An organization admin does not get payroll data with the admin role
 * (product feedback BUG-06, IMP-06; Identity access policy v9).
 *
 * Generated from the routers: every route of every payroll router is called
 * as an admin and must answer 403, except the settings and own-data routes
 * listed here. A new route that forgets its check, or is not listed, fails.
 *
 * No database: a route that got past its check fails fast on the buffered
 * model call instead of answering 403. Synthetic data only.
 */
const express = require('express');
const mongoose = require('mongoose');
const Payslip = require('../../models/Payslip');

const ORG = 'org-synthetic-admin-matrix';
const PERMISSIONS = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own', 'tax:configure', 'admin:settings'];
const org = (role, permissions) => ({
  id: ORG, role, ...(permissions ? { authorization: { roleKeys: [], permissionsByApp: { 'payroll-management': permissions } } } : {}),
});
const USERS = {
  // As the Identity policy signs it, and a session from before the permission matrix.
  admin: { sub: 'u-admin', id: 'u-admin', name: 'Admin', currentOrganization: org('admin', PERMISSIONS) },
  admin_without_claims: { sub: 'u-admin', id: 'u-admin', name: 'Admin', currentOrganization: org('admin') },
  employee: { sub: 'u-emp', id: 'u-emp', name: 'Employee', currentOrganization: org('staff', PERMISSIONS.slice(0, 3)) },
  hr: { sub: 'u-hr', id: 'u-hr', name: 'HR', currentOrganization: org('hr_manager') },
};

const MOUNTS = [
  ['/api/payroll/employer-entities', '../../routes/employer-entities'],
  ['/api/payroll/pay-templates', '../../routes/payTemplates'],
  ['/api/payroll/pay-setup', '../../routes/paySetup'],
  ['/api/payroll/pay-runs', '../../routes/payRuns'],
  ['/api/payroll', '../../routes/payrollCycles'],
  ['/api/payroll', '../../routes/payroll'],
  ['/api/compensation', '../../routes/compensation'],
  ['/api/payroll/banking', '../../routes/banking'],
  ['/api/payroll/dependents', '../../routes/dependents'],
  ['/api/payroll/reports', '../../routes/reports'],
  ['/api/payroll/pay-reports', '../../routes/payReports'],
  ['/api/payroll/salary-grades', '../../routes/salary-grades'],
  ['/api/payroll/currencies', '../../routes/currencies'],
  ['/api/payroll/tax', '../../routes/tax'],
  ['/api/payroll/engine', '../../routes/payrollEngine'],
];

/** Settings an admin manages. None returns anyone's pay. */
const SETTINGS = [
  /^\S+ \/api\/payroll\/(employer-entities|currencies|tax)(\/|$)/,
  /^\S+ \/api\/payroll\/(approval-policies|accounting-contacts)(\/|$)/,
  /^(GET|PUT) \/api\/payroll\/pay-runs\/(approval-policy|output-settings)$/,
  /^(GET|PUT) \/api\/compensation\/policy$/,
];
/** What every employee may open for themselves. */
const OWN_DATA = new Set([
  'GET /api/payroll/profile/me', 'GET /api/payroll/dashboard-stats', 'GET /api/payroll/my-payslips',
  'GET /api/payroll/my-payslips/:id', 'GET /api/payroll/my-ytd',
  'GET /api/payroll/payslips/:id/pdf', // own payslip only: tested below
  'GET /api/payroll/banking/me', 'POST /api/payroll/banking/requests', 'DELETE /api/payroll/banking/requests/:id',
  'GET /api/payroll/dependents/me', 'POST /api/payroll/dependents/', 'PUT /api/payroll/dependents/:id',
  'DELETE /api/payroll/dependents/:id', 'POST /api/payroll/dependents/declare-none',
  'GET /api/compensation/team', // own requests and direct reports only: tested below
  // Opened by a one-time link in an email, not by a session.
  'GET /api/payroll/accounting-deliveries/:id/download',
]);

const SAMPLE_ID = '0123456789abcdef01234567';
const fill = (path) => path.replace(/:userId/g, 'syn-user-01').replace(/:[A-Za-z]+/g, SAMPLE_ID);

const ROUTES = MOUNTS.flatMap(([base, file]) => require(file).stack
  .filter((layer) => layer.route)
  .flatMap((layer) => [].concat(layer.route.path).flatMap((path) => Object.keys(layer.route.methods)
    .filter((method) => method !== '_all')
    .map((method) => ({ name: `${method.toUpperCase()} ${base}${path}`, method: method.toUpperCase(), url: `${base}${fill(path)}` })))));
const isSettings = (name) => SETTINGS.some((pattern) => pattern.test(name));

let server;
let baseUrl;
beforeAll(async () => {
  mongoose.set('bufferTimeoutMS', 200);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user']])) }; next(); });
  for (const [base, file] of MOUNTS) app.use(base, require(file));
  // eslint-disable-next-line no-unused-vars
  app.use((error, _req, res, _next) => res.status(500).json({ error: 'reached the handler' }));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

const COMPENSATION_BODY = { userId: 'syn-user-01', type: 'bonus', amount: 1, effectiveDate: '2026-01-31', reason: 'x', action: 'approve' };
const call = (method, url, user) => fetch(`${baseUrl}${url}`, {
  method,
  headers: { 'content-type': 'application/json', 'x-test-user': user },
  body: ['GET', 'DELETE'].includes(method) ? undefined : JSON.stringify(COMPENSATION_BODY),
});

test('the matrix found the payroll routes', () => {
  expect(ROUTES.length).toBeGreaterThan(120);
});

// These two decide after loading data: covered by financeWriteMatrix and the compensation tests.
const NEEDS_DATA = new Set(['POST /api/compensation/:id/action', 'POST /api/compensation/request', 'GET /api/compensation/approvals']);

describe.each(['admin', 'admin_without_claims'])('%s', (user) => {
  test.each(ROUTES.filter((item) => !isSettings(item.name) && !OWN_DATA.has(item.name) && !NEEDS_DATA.has(item.name)).map((item) => [item.name, item]))(
    'gets 403: %s', async (_name, item) => {
      expect((await call(item.method, item.url, user)).status).toBe(403);
    });

  test('keeps payroll settings', async () => {
    for (const url of ['/api/payroll/tax/jurisdictions', '/api/payroll/approval-policies', '/api/payroll/pay-runs/approval-policy', '/api/payroll/employer-entities']) {
      expect((await call('GET', url, user)).status).not.toBe(403);
    }
  });
});

test.each(ROUTES.filter((item) => isSettings(item.name)
  // Every employee reads the currency list and rates, and the overtime rules they claim under.
  && !/^GET \/api\/payroll\/currencies\/(rates|convert|history)?$/.test(item.name)
  && item.name !== 'GET /api/compensation/policy').map((item) => [item.name, item]))(
  'an employee gets 403 on settings: %s', async (_name, item) => {
    expect((await call(item.method, item.url, 'employee')).status).toBe(403);
  });

describe('payslip PDF', () => {
  const payslip = (userId, status = 'approved') => jest.spyOn(Payslip, 'findOne')
    .mockReturnValue({ populate: async () => ({ _id: SAMPLE_ID, userId, status, payslipNumber: 'SYN-1', payPeriod: { month: 1, year: 2026 } }) });
  afterEach(() => { Payslip.findOne.mockRestore?.(); });
  const url = `/api/payroll/payslips/${SAMPLE_ID}/pdf`;

  test.each(['admin', 'admin_without_claims', 'employee'])('%s cannot download someone else\'s', async (user) => {
    payslip('syn-user-01');
    expect((await call('GET', url, user)).status).toBe(403);
  });
  test('an employee downloads their own once it is approved, not while it is a draft', async () => {
    payslip('u-emp', 'draft');
    expect((await call('GET', url, 'employee')).status).toBe(404);
    payslip('u-emp');
    expect([403, 404]).not.toContain((await call('GET', url, 'employee')).status);
  });
  test('HR downloads any', async () => {
    payslip('syn-user-01');
    expect([403, 404]).not.toContain((await call('GET', url, 'hr')).status);
  });
});

test('an admin sees only their own pay requests', async () => {
  const CompensationRequest = require('../../models/CompensationRequest');
  const find = jest.spyOn(CompensationRequest, 'find').mockReturnValue({ sort: async () => [] });
  expect((await call('GET', '/api/compensation/team', 'admin')).status).toBe(200);
  expect(find).toHaveBeenCalledWith({ organizationId: ORG, $or: [{ userId: { $in: [] } }, { requesterId: 'u-admin' }] });
});
