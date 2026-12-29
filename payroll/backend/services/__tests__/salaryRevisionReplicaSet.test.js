/**
 * Salary changes from request to payslip figures, against a real MongoDB:
 * promotions ask over a signed call, payroll approves, and the new pay starts
 * on its own date. Synthetic data only.
 */
const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const CompensationRequest = require('../../models/CompensationRequest');
const PaySetupChange = require('../../models/PaySetupChange');
const PayrollProfile = require('../../models/PayrollProfile');
const paySetupService = require('../PaySetupService');
const payTemplateService = require('../PayTemplateService');
const payRunService = require('../PayRunService');
const salaryRevisions = require('../salaryRevisionService');

jest.setTimeout(120000);
jest.mock('../emailService', () => ({ emailService: { sendApprovalNotification: jest.fn().mockResolvedValue() } }));

const ORG = 'org-salary-change';
const OTHER = 'org-salary-change-other';
const SECRET = 'test-secret';
const DAY = 24 * 60 * 60 * 1000;
const member = (id, role) => ({ id, sub: id, name: id, currentOrganization: { id: ORG, role } });
const USERS = {
  hr: member('hr', 'hr_manager'),
  admin: member('admin', 'admin'),
  staff: member('ada', 'staff'),
  hrOther: { ...member('hr-other', 'hr_manager'), currentOrganization: { id: OTHER, role: 'hr_manager' } },
};
const INPUTS = {
  basic: '500000.00', housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001',
};

let database;
let server;
let base;
let template;

beforeAll(async () => {
  process.env.PEOPLE_TRANSITIONS_SERVICE_SECRET = SECRET;
  database = await MongoMemoryReplSet.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' }, replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(database.getUri('payroll_salary_change_test'));
  await Promise.all([CompensationRequest.init(), PayrollProfile.init()]);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: USERS[req.headers['x-test-user']] }; next(); });
  app.use('/integration', require('../../routes/peopleTransitionsIntegration'));
  app.use('/compensation', require('../../routes/compensation'));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  delete process.env.PEOPLE_TRANSITIONS_SERVICE_SECRET;
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await database?.stop();
});
beforeEach(async () => {
  for (const { name } of await mongoose.connection.db.listCollections().toArray()) await mongoose.connection.db.collection(name).deleteMany({});
  template = await payTemplateService.create(ORG, { starter: 'ng-standard' }, { userId: 'hr' });
  await PayrollProfile.create([
    { organizationId: ORG, userId: 'ada', employeeInfo: { name: 'Ada' }, currency: 'NGN' },
    { organizationId: ORG, userId: 'old', employeeInfo: { name: 'Old' }, currency: 'NGN', basicSalary: 1000 },
    { organizationId: OTHER, userId: 'eve', employeeInfo: { name: 'Eve' }, currency: 'NGN', basicSalary: 9000 },
  ]);
  await paySetupService.saveEmployee(ORG, 'ada', { templateId: String(template.id || template._id), payInputs: INPUTS, expectedRevision: 0 }, { userId: 'hr' });
});

async function post(path, body, headers = {}) {
  const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
function signed(operation, body, { service = 'recruiter', secret = SECRET, at = new Date() } = {}) {
  const timestamp = at.toISOString();
  const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${JSON.stringify(body)}`).digest('hex');
  return post(`/integration/${operation}`, body, { 'x-service-id': service, 'x-service-timestamp': timestamp, 'x-service-signature': `sha256=${signature}` });
}
const change = (extra = {}) => ({
  organizationId: ORG, userIds: ['unknown-id', 'ada'], transitionId: 't1', processType: 'promotion', amount: 650000, currency: 'NGN',
  effectiveDate: new Date(Date.now() - DAY).toISOString(), reason: 'Promoted', requester: { id: 'chidi', name: 'Chidi' }, ...extra,
});
const decide = (user, id, action = 'approve') => post(`/compensation/${id}/action`, { action }, { 'x-test-user': user });
const basicOf = async (userId = 'ada') => (await PayrollProfile.findOne({ organizationId: ORG, userId }).lean()).payInputs.basic;

test('only a correctly signed call from People Transitions is accepted', async () => {
  const body = { organizationId: ORG, userIds: ['ada'] };
  expect((await signed('current-pay', body)).body.pay).toEqual({ userId: 'ada', amount: 500000, currency: 'NGN' });
  expect((await post('/integration/current-pay', body)).status).toBe(403);
  expect((await signed('current-pay', body, { secret: 'wrong' })).status).toBe(401);
  expect((await signed('current-pay', body, { service: 'leave' })).status).toBe(403);
  expect((await signed('current-pay', body, { at: new Date(Date.now() - 10 * 60 * 1000) })).status).toBe(401);
  // Another organization's employee is never found.
  expect((await signed('current-pay', { organizationId: ORG, userIds: ['eve'] })).body.pay).toBeNull();
});

test('a promotion makes one request; approving it changes the pay template value and nothing else', async () => {
  const first = await signed('salary-change', change());
  const again = await signed('salary-change', change({ amount: 999999 }));
  expect(first.body.request).toMatchObject({ status: 'pending' });
  expect(again.body.request.id).toBe(first.body.request.id);
  expect(await basicOf()).toBe('500000.00');

  const { id } = first.body.request;
  expect((await decide('staff', id)).status).toBe(403);
  expect((await decide('admin', id)).status).toBe(403);
  expect((await decide('hrOther', id)).status).toBe(404);
  expect((await decide('hr', id)).body.status).toBe('processed');

  const profile = await PayrollProfile.findOne({ organizationId: ORG, userId: 'ada' }).lean();
  expect(profile.payInputs).toMatchObject({ ...INPUTS, basic: '650000.00' });
  const record = await PaySetupChange.findOne({ source: 'salary_revision' }).lean();
  expect(record.changes).toEqual([expect.objectContaining({ field: 'payInputs.basic', before: '500000.00', after: '650000.00' })]);
  expect((await signed('salary-change/cancel', { organizationId: ORG, transitionId: 't1' })).status).toBe(409);
});

test('a future change waits for its date, is flagged on a run it falls in, and is applied once', async () => {
  const now = new Date();
  const soon = new Date(now.getTime() + DAY);
  const { body } = await signed('salary-change', change({ effectiveDate: soon.toISOString() }));
  expect((await decide('hr', body.request.id)).body.status).toBe('approved');
  expect(await basicOf()).toBe('500000.00');

  const run = await payRunService.createRun(ORG, { year: soon.getUTCFullYear(), month: soon.getUTCMonth() + 1, paymentDate: soon.toISOString().slice(0, 10), templateIds: [String(template.id || template._id)] }, { userId: 'hr' });
  const calculated = await payRunService.calculateRun(ORG, run.id, { expectedRevision: run.revision }, { userId: 'hr' });
  expect(JSON.stringify(calculated)).toContain('SALARY_CHANGE_NOT_INCLUDED');

  expect(await salaryRevisions.applyDue({ now: new Date(soon.getTime() + 1000) })).toEqual({ applied: 1, failed: 0 });
  expect(await salaryRevisions.applyDue({ now: new Date(soon.getTime() + 1000) })).toEqual({ applied: 0, failed: 0 });
  expect(await basicOf()).toBe('650000.00');
  const after = await payRunService.calculateRun(ORG, run.id, { expectedRevision: calculated.revision }, { userId: 'hr' });
  expect(JSON.stringify(after)).not.toContain('SALARY_CHANGE_NOT_INCLUDED');
});

test('a cancelled change is never applied', async () => {
  const { body } = await signed('salary-change', change({ effectiveDate: new Date(Date.now() + DAY).toISOString() }));
  await decide('hr', body.request.id);
  expect((await signed('salary-change/cancel', { organizationId: ORG, transitionId: 't1' })).body.request.status).toBe('cancelled');
  expect(await salaryRevisions.applyDue({ now: new Date(Date.now() + 2 * DAY) })).toEqual({ applied: 0, failed: 0 });
  expect(await basicOf()).toBe('500000.00');
});

test('older salary profiles keep a salary history, and a wrong request is refused', async () => {
  const { body } = await signed('salary-change', change({ userIds: ['old'], amount: 1500 }));
  await decide('hr', body.request.id);
  const profile = await PayrollProfile.findOne({ organizationId: ORG, userId: 'old' }).lean();
  expect(profile.basicSalary).toBe(1500);
  expect(profile.salaryHistory).toEqual([expect.objectContaining({ previousSalary: 1000, newSalary: 1500, changeReason: 'promotion' })]);

  expect((await signed('salary-change', change({ transitionId: 't2', currency: 'USD' }))).body.code).toBe('SALARY_CURRENCY_MISMATCH');
  expect((await signed('salary-change', change({ transitionId: 't2', amount: 0 }))).status).toBe(400);
  expect((await signed('salary-change', change({ transitionId: 't2', userIds: ['eve'] }))).body.code).toBe('PAYROLL_PROFILE_MISSING');
});

test('nobody approves their own raise', async () => {
  await PayrollProfile.create({ organizationId: ORG, userId: 'hr', employeeInfo: { name: 'HR' }, currency: 'NGN', basicSalary: 100 });
  const { body } = await signed('salary-change', change({ userIds: ['hr'], amount: 200 }));
  expect((await decide('hr', body.request.id)).body.code).toBe('OWN_SALARY_CHANGE');
});
