/**
 * SS-16 phase 3: pay setup API permissions per role (spec 8 / 13) for every
 * endpoint, plus request-shape handling. Real router and RBAC middleware; the
 * service is replaced, so no database is needed. The database behaviour is
 * covered by paySetupReplicaSet.test.js. Synthetic data only.
 */
const express = require('express');

const router = require('../../routes/paySetup');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');
const paySetupService = require('../PaySetupService');

const ORG = 'org-synthetic-roles';
const org = (role, extra = {}) => ({ currentOrganization: { id: ORG, role, ...extra } });
const FINANCE_PERMISSIONS = ['payrollrun:view', 'payrollrun:approve', 'payslip:view:all', 'report:view:all', 'report:export'];

const USERS = {
  owner: { sub: 'u-owner', ...org('owner') },
  admin: { sub: 'u-admin', ...org('admin') },
  hr_manager: { sub: 'u-hr', ...org('hr_manager') },
  // Central (IdP) permissions decide when the org claims carry them.
  central_hr: { sub: 'u-central-hr', ...org('member', { authorization: { permissionsByApp: { 'payroll-management': ['admin:settings', 'compensation:manage:all', 'payrollrun:manage'] } } }) },
  finance_approver: { sub: 'u-finance', ...org('member', { authorization: { permissionsByApp: { 'payroll-management': FINANCE_PERMISSIONS } } }) },
  // An hr_manager org role whose central permissions do not include payroll management is refused too.
  hr_without_settings: { sub: 'u-hr-limited', ...org('hr_manager', { authorization: { permissionsByApp: { 'payroll-management': FINANCE_PERMISSIONS } } }) },
  country_without_rights: { sub: 'u-country', ...org('hr_manager', { authorization: { permissionsByApp: { 'payroll-management': [] }, payrollByCountry: { countries: ['RW'], permissions: FINANCE_PERMISSIONS } } }) },
  line_manager: { sub: 'u-lm', ...org('member'), teams: [{ id: 't1', role: 'line_manager' }] },
  team_lead: { sub: 'u-tl', ...org('member'), teams: [{ id: 't1', role: 'team_lead' }] },
  employee: { sub: 'u-emp', ...org('member') },
};
const ALLOWED = ['owner', 'hr_manager', 'central_hr'];
const DENIED = ['admin', 'finance_approver', 'hr_without_settings', 'country_without_rights', 'line_manager', 'team_lead', 'employee'];

const CSV = 'employee_id,template\nSYN-001,Nigeria – Standard staff\n';
const ENDPOINTS = [
  { method: 'GET', path: '/employees', service: 'listEmployees', result: { employees: [] } },
  { method: 'GET', path: '/employees/syn-user-01', service: 'getEmployee', result: {} },
  { method: 'GET', path: '/employees/syn-user-01/history', service: 'employeeHistory', result: { changes: [] } },
  { method: 'PUT', path: '/employees/syn-user-01', service: 'saveEmployee', body: { templateId: 'x', expectedRevision: 0 }, result: {} },
  { method: 'DELETE', path: '/employees/syn-user-01/template?expectedRevision=0', service: 'unassignEmployee', result: {} },
  { method: 'POST', path: '/employees/syn-user-01/preview', service: 'previewEmployee', body: {}, result: {} },
  { method: 'POST', path: '/bulk-assign', service: 'bulkAssign', body: { templateId: 'x', userIds: ['a'] }, result: {} },
  { method: 'POST', path: '/bulk-unassign', service: 'bulkUnassign', body: { userIds: ['a'] }, result: {} },
  { method: 'GET', path: '/import/template.csv?templateId=x', service: 'importTemplateFile', result: { filename: 'f.csv', content: 'a\r\n' } },
  { method: 'POST', path: '/import/preview', service: 'importPreview', csv: CSV, result: {} },
  { method: 'POST', path: '/import/commit?planHash=abc', service: 'importCommit', csv: CSV, result: {} },
  { method: 'POST', path: '/import/errors', service: 'importErrorReport', csv: CSV, result: 'row,employee,column,problem\r\n' },
];

let server;
let baseUrl;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/payroll/pay-setup', payTemplateWriteDeadline);
  app.use((req, _res, next) => {
    const user = USERS[req.headers['x-test-user']];
    req.session = user ? { user: JSON.parse(JSON.stringify(user)) } : {};
    next();
  });
  app.use('/api/payroll/pay-setup', router);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payroll/pay-setup`;
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

let calls;
beforeEach(() => {
  calls = [];
  for (const endpoint of ENDPOINTS) {
    jest.spyOn(paySetupService, endpoint.service).mockImplementation(async (...args) => {
      calls.push({ service: endpoint.service, args });
      return endpoint.result;
    });
  }
});
afterEach(() => jest.restoreAllMocks());

async function call(endpoint, user, overrides = {}) {
  const headers = { ...(user ? { 'x-test-user': user } : {}) };
  let body;
  if (overrides.raw !== undefined) {
    headers['content-type'] = overrides.contentType || 'text/csv';
    body = overrides.raw;
  } else if (endpoint.csv !== undefined) {
    headers['content-type'] = 'text/csv';
    body = endpoint.csv;
  } else if (endpoint.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(endpoint.body);
  }
  const response = await fetch(`${baseUrl}${endpoint.path}`, { method: endpoint.method, headers, body });
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = bytes.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch (error) { json = null; }
  return { status: response.status, body: json, text, bytes, headers: response.headers };
}

describe.each(ENDPOINTS)('$method $path', (endpoint) => {
  test.each(ALLOWED)('%s is allowed and the call is scoped to their organization', async (user) => {
    const response = await call(endpoint, user);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0]).toBe(ORG);
  });

  test.each(DENIED)('%s gets 403 and the service is never called', async (user) => {
    const response = await call(endpoint, user);
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('HR_ADMIN_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  test('no session and no token gets 401', async () => {
    const response = await call(endpoint, null);
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe('request handling', () => {
  const preview = ENDPOINTS.find((endpoint) => endpoint.service === 'importPreview');
  const commit = ENDPOINTS.find((endpoint) => endpoint.service === 'importCommit');

  test('the CSV body reaches the service as text, and commit passes planHash and the actor', async () => {
    await call(preview, 'hr_manager');
    expect(calls[0].args[1]).toBe(CSV);
    calls.length = 0;
    await call(commit, 'hr_manager');
    expect(calls[0].args[2]).toEqual({ planHash: 'abc', scope: null });
    expect(calls[0].args[3]).toMatchObject({ organizationId: ORG, userId: 'u-hr' });
    expect(calls[0].args[4].deadline).toBeDefined(); // the request's write deadline
  });

  test('JSON instead of CSV is a 415', async () => {
    const response = await call(preview, 'hr_manager', { raw: JSON.stringify({ csv: CSV }), contentType: 'application/json' });
    expect(response.status).toBe(415);
    expect(response.body.code).toBe('CSV_CONTENT_TYPE');
  });

  test('a body over 1 MB is a 413 before the service runs', async () => {
    const response = await call(preview, 'hr_manager', { raw: `employee_id,template\n${'x'.repeat(1024 * 1024 + 10)}` });
    expect(response.status).toBe(413);
    expect(response.body.code).toBe('CSV_TOO_LARGE');
    expect(calls).toHaveLength(0);
  });

  test('CSV downloads are attachments, not cached, not sniffed, with a UTF-8 BOM', async () => {
    const response = await call(ENDPOINTS.find((endpoint) => endpoint.service === 'importTemplateFile'), 'hr_manager');
    expect(response.headers.get('content-type')).toMatch(/text\/csv/);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="f.csv"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect([...response.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // fetch().text() would strip it
  });

  test('service errors keep their status and code; unexpected ones are a generic 500', async () => {
    const save = ENDPOINTS.find((endpoint) => endpoint.service === 'saveEmployee');
    paySetupService.saveEmployee.mockRejectedValueOnce(new paySetupService.PaySetupError(409, 'PAY_SETUP_CONFLICT', 'changed', { currentRevision: 3 }));
    expect(await call(save, 'hr_manager')).toMatchObject({ status: 409, body: { code: 'PAY_SETUP_CONFLICT', currentRevision: 3 } });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    paySetupService.saveEmployee.mockRejectedValueOnce(new Error('internal detail'));
    const failed = await call(save, 'hr_manager');
    expect(failed.status).toBe(500);
    expect(failed.body.error).toBe('Pay setup request failed.');
  });

  test('a user with no organization gets 403 ORGANIZATION_REQUIRED', async () => {
    USERS.no_org = { sub: 'u-none', organizations: [], organizationRole: 'hr_manager' };
    const response = await call(ENDPOINTS[0], 'no_org');
    delete USERS.no_org;
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('ORGANIZATION_REQUIRED');
  });
});
