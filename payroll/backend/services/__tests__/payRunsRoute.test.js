/**
 * SS-16 phase 4: pay run API permissions per role (spec 8 / 13), with the
 * real router and RBAC middleware and a mocked service (no database). The
 * database behaviour is in payRunsReplicaSet.test.js. Synthetic data only.
 *
 * Also the phase 4 "done when": a Payroll finance approver cannot edit
 * salaries. Every profile, pay input, pay template, salary grade and run
 * write answers 403 to them, through the real routers.
 */
const express = require('express');

const payRunsRouter = require('../../routes/payRuns');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const payRunService = require('../PayRunService');
const policyService = require('../PayRunApprovalPolicyService');
const { describeActor } = require('../payRunAccess');

const ORG = 'org-synthetic-pay-runs';
const FINANCE_PERMISSIONS = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];
// What a staff member gets from the IdP for payroll, plus the finance preset.
const STAFF_BASELINE = ['payslip:view:own', 'payslip:download:own', 'compensation:view:own'];
const org = (role, extra = {}) => ({ currentOrganization: { id: ORG, role, ...extra } });
const central = (permissions, roleKeys = []) => ({ authorization: { roleKeys, permissionsByApp: { 'payroll-management': permissions } } });

const USERS = {
  owner: { sub: 'u-owner', name: 'Owner', ...org('owner') },
  // System administration does not include pay: with or without central claims.
  admin: { sub: 'u-admin', name: 'Admin', ...org('admin') },
  central_admin: { sub: 'u-admin-c', name: 'Admin', ...org('admin', central([...STAFF_BASELINE, 'tax:configure', 'admin:settings'], ['organization_admin'])) },
  // An admin the owner made payroll administrator: prepares and pays, does not approve.
  payroll_admin: { sub: 'u-admin-p', name: 'Payroll admin', ...org('admin', central([...STAFF_BASELINE, 'admin:settings', 'compensation:manage:all', 'payrollrun:view', 'payrollrun:manage', 'payrollrun:execute', 'payslip:view:all'], ['organization_admin', 'payroll_administrator'])) },
  hr_manager: { sub: 'u-hr', name: 'HR', ...org('hr_manager') },
  central_hr: { sub: 'u-central-hr', ...org('staff', central(['admin:settings', 'compensation:manage:all', 'payrollrun:manage'])) },
  // The Identity preset "Payroll finance approver" on a staff member.
  finance_approver: { sub: 'u-finance', name: 'Finance', ...org('staff', central([...STAFF_BASELINE, ...FINANCE_PERMISSIONS], ['employee', 'payroll_finance'])) },
  // Finance permissions without the preset role key: may view and approve levels open to their org role only.
  finance_permissions_only: { sub: 'u-fin-perm', ...org('staff', central([...STAFF_BASELINE, ...FINANCE_PERMISSIONS], ['employee'])) },
  // An IdP line manager: payrollrun:view but not payslip:view:all.
  central_line_manager: { sub: 'u-clm', ...org('staff', central([...STAFF_BASELINE, 'payrollrun:view', 'report:view:team'], ['employee', 'line_manager'])) },
  // HR limited to some countries holds these for those countries only; a limit without them opens nothing.
  country_without_rights: { sub: 'u-country', ...org('hr_manager', { authorization: { roleKeys: [], permissionsByApp: { 'payroll-management': STAFF_BASELINE }, payrollByCountry: { countries: ['RW'], permissions: [] } } }) },
  line_manager: { sub: 'u-lm', ...org('member'), teams: [{ id: 't1', role: 'line_manager' }] },
  employee: { sub: 'u-emp', ...org('member') },
  employee_central: { sub: 'u-emp-c', ...org('staff', central(STAFF_BASELINE, ['employee'])) },
};

const HR = ['owner', 'payroll_admin', 'hr_manager', 'central_hr'];
const VIEWERS = [...HR, 'finance_approver', 'finance_permissions_only'];
const APPROVERS = ['owner', 'hr_manager', 'finance_approver', 'finance_permissions_only'];
const ORG_ADMINS = ['owner', 'admin', 'central_admin', 'payroll_admin'];
const ALL = Object.keys(USERS);

const ENDPOINTS = [
  { method: 'GET', path: '/', service: 'listRuns', allowed: VIEWERS, code: 'PAY_RUN_VIEW_REQUIRED', result: [] },
  { method: 'GET', path: '/run-1', service: 'getRun', allowed: VIEWERS, code: 'PAY_RUN_VIEW_REQUIRED', result: {} },
  { method: 'POST', path: '/', service: 'createRun', allowed: HR, code: 'HR_ADMIN_REQUIRED', body: { year: 2026, month: 1, templateIds: ['x'] }, result: {}, status: 201 },
  { method: 'POST', path: '/run-1/calculate', service: 'calculateRun', allowed: HR, code: 'HR_ADMIN_REQUIRED', body: { expectedRevision: 0, runInputs: { 'syn-user-01': { bonus: '1.00' } } }, result: {} },
  { method: 'POST', path: '/run-1/submit', service: 'submitRun', allowed: HR, code: 'HR_ADMIN_REQUIRED', body: { expectedRevision: 1 }, result: {} },
  { method: 'POST', path: '/run-1/cancel', service: 'cancelRun', allowed: HR, code: 'HR_ADMIN_REQUIRED', body: { expectedRevision: 1 }, result: {} },
  { method: 'POST', path: '/run-1/approve', service: 'approveRun', allowed: APPROVERS, code: 'PAY_RUN_APPROVER_REQUIRED', body: { expectedRevision: 2 }, result: {} },
  { method: 'POST', path: '/run-1/reject', service: 'rejectRun', allowed: APPROVERS, code: 'PAY_RUN_APPROVER_REQUIRED', body: { expectedRevision: 2, comment: 'x' }, result: {} },
  { method: 'POST', path: '/run-1/retract', service: 'retractRun', allowed: ['owner', 'payroll_admin'], code: null, body: { comment: 'x' }, result: {} },
];

let server;
let baseUrl;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/payroll/pay-runs', payTemplateWriteDeadline);
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user']];
    req.session = user ? { user: JSON.parse(JSON.stringify(user)) } : {};
    next();
  });
  app.use('/api/payroll/pay-runs', payRunsRouter);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll/pay-runs`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let calls;
beforeEach(() => {
  calls = [];
  for (const endpoint of ENDPOINTS) {
    jest.spyOn(payRunService, endpoint.service).mockImplementation(async (...args) => {
      calls.push({ service: endpoint.service, args });
      return endpoint.result;
    });
  }
  jest.spyOn(policyService, 'getPolicy').mockImplementation(async () => policyService.presetPolicy('hr_approves'));
  jest.spyOn(policyService, 'savePolicy').mockImplementation(async (...args) => { calls.push({ service: 'savePolicy', args }); return {}; });
});
afterEach(() => jest.restoreAllMocks());

async function call(method, path, user, body, { base = baseUrl, csv = null } = {}) {
  const headers = { ...(user ? { 'x-test-user': user } : {}) };
  let payload;
  if (csv) { headers['content-type'] = 'text/csv'; payload = csv; }
  else if (body) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const response = await fetch(`${base}${path}`, { method, headers, body: payload });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json, headers: response.headers };
}

describe.each(ENDPOINTS)('$method $path', (endpoint) => {
  test.each(endpoint.allowed)('%s is allowed, scoped to their organization', async (user) => {
    const response = await call(endpoint.method, endpoint.path, user, endpoint.body);
    expect(response.status).toBe(endpoint.status || 200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0]).toBe(ORG);
  });

  test.each(ALL.filter((user) => !endpoint.allowed.includes(user)))('%s gets 403 and the service is never called', async (user) => {
    const response = await call(endpoint.method, endpoint.path, user, endpoint.body);
    expect(response.status).toBe(403);
    if (endpoint.code) expect(response.body.code).toBe(endpoint.code);
    expect(calls).toHaveLength(0);
  });

  test('no session gets 401', async () => {
    expect((await call(endpoint.method, endpoint.path, null, endpoint.body)).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe('approval settings', () => {
  test.each([...new Set([...HR, ...ORG_ADMINS])])('%s can read the policy', async (user) => {
    const response = await call('GET', '/approval-policy', user);
    expect(response.status).toBe(200);
    expect(response.body.policy).toMatchObject({ preset: 'hr_approves', stored: false });
    expect(response.body.presets.map((preset) => preset.key)).toEqual(['hr_approves', 'hr_reviews_finance_approves']);
    expect(response.body.canEdit).toBe(ORG_ADMINS.includes(user));
  });

  test.each(ALL.filter((user) => !HR.includes(user) && !ORG_ADMINS.includes(user)))('%s cannot read the policy', async (user) => {
    expect((await call('GET', '/approval-policy', user)).status).toBe(403);
  });

  test.each(ALL)('only an owner or admin can change it (%s)', async (user) => {
    const response = await call('PUT', '/approval-policy', user, { preset: 'hr_reviews_finance_approves', expectedRevision: 0 });
    expect(response.status).toBe(ORG_ADMINS.includes(user) ? 200 : 403);
    expect(calls.filter((entry) => entry.service === 'savePolicy')).toHaveLength(ORG_ADMINS.includes(user) ? 1 : 0);
  });
});

describe('actor roles come from Identity claims only', () => {
  const actorOf = (user) => describeActor({ session: { user: JSON.parse(JSON.stringify(USERS[user])) }, currentOrganization: { id: ORG } });

  test('the finance preset is the payroll_finance level role, and nothing HR', () => {
    expect(actorOf('finance_approver')).toMatchObject({ isFinance: true, isHRAdmin: false, canApprove: true, canView: true, roles: ['payroll_finance'] });
  });
  test('finance permissions without the preset role key do not make a finance approver', () => {
    expect(actorOf('finance_permissions_only')).toMatchObject({ isFinance: false, roles: [] });
  });
  test('a payroll_finance role key without payrollrun:approve does not approve anything', () => {
    const user = { sub: 'u-x', ...org('staff', central([...STAFF_BASELINE, 'payrollrun:view', 'payslip:view:all'], ['payroll_finance'])) };
    expect(describeActor({ session: { user }, currentOrganization: { id: ORG } })).toMatchObject({ isFinance: false, canApprove: false, roles: [] });
  });
  test('HR roles: hr_manager for every HR admin; admin and owner add their org role', () => {
    expect(actorOf('hr_manager').roles).toEqual(['hr_manager']);
    expect(actorOf('central_hr').roles).toEqual(['hr_manager']);
    expect(actorOf('admin')).toMatchObject({ roles: [], isHRAdmin: false, canView: false, canConfigure: true });
    expect(actorOf('central_admin')).toMatchObject({ roles: [], isHRAdmin: false, canView: false, canConfigure: true });
    expect(actorOf('payroll_admin')).toMatchObject({ roles: ['hr_manager', 'admin'], canApprove: false, canExecute: true });
    expect(actorOf('owner')).toMatchObject({ roles: ['hr_manager', 'owner'], isOrganizationAdmin: true });
  });
  test('the role key of another organization does not count', () => {
    const user = {
      sub: 'u-y',
      currentOrganization: { id: ORG, role: 'staff', authorization: { roleKeys: ['employee'], permissionsByApp: { 'payroll-management': FINANCE_PERMISSIONS } } },
      organizations: [{ id: 'other-org', role: 'staff', authorization: { roleKeys: ['payroll_finance'] } }],
      roles: ['payroll_finance'],
      userinfo: { current_organization: { id: 'other-org' } },
    };
    expect(describeActor({ session: { user }, currentOrganization: { id: ORG } }).isFinance).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Done when (spec 12, phase 4): a finance user cannot edit salaries.
// ---------------------------------------------------------------------------

describe('a Payroll finance approver cannot change pay: 403 on every salary, input and template write', () => {
  let financeServer;
  let financeBase;
  const routers = {
    '/api/payroll': require('../../routes/payroll'),
    '/api/payroll/pay-setup': require('../../routes/paySetup'),
    '/api/payroll/pay-templates': require('../../routes/payTemplates'),
    '/api/payroll/salary-grades': require('../../routes/salary-grades'),
    '/api/compensation': require('../../routes/compensation'),
  };
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.session = { user: JSON.parse(JSON.stringify(USERS[req.headers['x-test-user']])) };
      next();
    });
    for (const [path, router] of Object.entries(routers)) app.use(path, router);
    await new Promise((resolve) => { financeServer = app.listen(0, '127.0.0.1', resolve); });
    financeBase = `http://127.0.0.1:${financeServer.address().port}`;
  });
  afterAll(async () => { await new Promise((resolve) => financeServer.close(resolve)); });

  const WRITES = [
    ['PUT', '/api/payroll/profiles/syn-user-01', { basicSalary: 9999999 }],
    ['POST', '/api/payroll/profiles', {}],
    ['POST', '/api/payroll/profiles/syn-user-01/tax-preview', {}],
    ['POST', '/api/payroll/profiles/sync-from-idp', {}],
    ['PUT', '/api/payroll/pay-setup/employees/syn-user-01', { templateId: 'x', payInputs: { basic: '9999999.00' }, expectedRevision: 0 }],
    ['DELETE', '/api/payroll/pay-setup/employees/syn-user-01/template?expectedRevision=0', null],
    ['POST', '/api/payroll/pay-setup/bulk-assign', { templateId: 'x', userIds: ['syn-user-01'] }],
    ['POST', '/api/payroll/pay-setup/bulk-unassign', { userIds: ['syn-user-01'] }],
    ['POST', '/api/payroll/pay-setup/import/commit?planHash=abc', null, 'employee_id,basic\nSYN-001,9999999\n'],
    ['POST', '/api/payroll/pay-templates', { starter: 'ng-standard' }],
    ['PUT', '/api/payroll/pay-templates/0123456789abcdef01234567', { name: 'x' }],
    ['POST', '/api/payroll/pay-templates/0123456789abcdef01234567/clone', {}],
    ['DELETE', '/api/payroll/pay-templates/0123456789abcdef01234567', null],
    ['POST', '/api/payroll/salary-grades', { name: 'x' }],
    ['PUT', '/api/payroll/salary-grades/0123456789abcdef01234567', { name: 'x' }],
    ['DELETE', '/api/payroll/salary-grades/0123456789abcdef01234567', null],
    ['PUT', '/api/compensation/policy', {}],
    ['POST', '/api/payroll/runs', {}],
    ['POST', '/api/payroll/runs/0123456789abcdef01234567/approve', {}],
  ];

  // Rows have three or four values: take them as one array, or jest reads a
  // fourth parameter as a done callback and waits for it.
  test.each(WRITES.map((row) => [row[0], row[1], row]))('%s %s', async (_method, _path, [method, path, body, csv]) => {
    const response = await call(method, path, 'finance_approver', body, { base: financeBase, csv });
    expect(response.status).toBe(403);
  });

  test('the same finance user still reads their own payslips (not a blanket lockout)', async () => {
    const Payslip = require('../../models/Payslip');
    const find = jest.spyOn(Payslip, 'find').mockReturnValue({ populate: () => ({ sort: () => ({ limit: async () => [] }) }) });
    const response = await call('GET', '/api/payroll/my-payslips', 'finance_approver', null, { base: financeBase });
    expect(response.status).toBe(200);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-finance', organizationId: ORG }));
    // /payslips (all employees) is an HR screen: finance reviews runs through /pay-runs instead.
    expect((await call('GET', '/api/payroll/payslips', 'finance_approver', null, { base: financeBase })).status).toBe(403);
  });
});
