// People Transitions end to end: real routes and database, with a small
// stand-in for Seemplify Identity.
const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET ||= 'people-transitions-test';
process.env.REDIS_ENABLED = 'false';
process.env.INTERNAL_SERVICE_SECRET = 'synthetic';
const stub = (path, exports) => { require.cache[require.resolve(path)] = { id: path, filename: path, loaded: true, exports }; };
stub('../middleware/authMiddleware', (req, _res, next) => { req.user = { id: req.get('x-user'), email: req.get('x-email') }; next(); });
const membership = require('../middleware/organizationMiddleware');
stub('../middleware/organizationMiddleware', { ...membership, requireOrganization: (req, _res, next) => { req.user.currentOrganization = new mongoose.Types.ObjectId(req.get('x-company')); next(); } });
const emails = [];
const emailService = require('../services/emailService');
emailService.sendEmail = async (message) => { emails.push(message); return { sent: true }; };
const storage = require('../services/onboardingStorageService');
const uploads = [];
storage.uploadBuffer = async (buffer, options) => { uploads.push(options); return { url: 'https://files.example.test/secret', provider: 'cloudinary', mimeType: options.mimeType, bytes: buffer.length }; };
storage.downloadBuffer = async () => Buffer.from('synthetic picture');

const Candidate = require('../models/Candidate');
const CandidateOnboarding = require('../models/CandidateOnboarding');
const Notification = require('../models/Notification');
const Organization = require('../models/Organization');
const OnboardingEnvelope = require('../models/OnboardingEnvelope');
const OnboardingWorkflowItem = require('../models/OnboardingWorkflowItem');
const User = require('../models/User');
const id = () => new mongoose.Types.ObjectId();

let mongo; let server; let base; let identityServer; let identity;
let org; let otherOrg; let people;
let payrollApp;

function startIdentity() {
  identity = { calls: [], down: false, changeStatus: 'applied', employees: [] };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => (identity.down ? res.status(503).json({ error: 'Identity is down' }) : next()));
  app.post('/api/internal/v1/employees/directory', (req, res) => {
    const wanted = req.body.subjectIds;
    res.json({
      employees: identity.employees.filter((person) => person.organizationId === req.body.organizationId && (!wanted || wanted.includes(person.userId))),
      departments: [{ id: 'd-eng', name: 'Engineering' }, { id: 'd-sales', name: 'Sales' }],
      teams: [{ id: 'team-eng', name: 'Platform', departmentId: 'd-eng', managerId: 'lead', managerName: 'Lena Lead' }, { id: 'team-sales', name: 'Field Sales', departmentId: 'd-sales', managerId: 'smgr', managerName: 'Sid Manager' }]
    });
  });
  app.post('/api/internal/v1/employees/employment-change', (req, res) => { identity.calls.push(['change', req.body]); res.json({ status: identity.changeStatus }); });
  app.post('/api/internal/v1/employees/employment-change/cancel', (req, res) => { identity.calls.push(['cancel-change', req.body]); res.json({ status: 'cancelled' }); });
  app.post('/api/internal/v1/memberships/:operation', (req, res) => {
    identity.calls.push([req.params.operation, req.body]);
    const later = req.params.operation === 'deactivate' && new Date(req.body.effectiveAt) > new Date();
    res.json({ status: later ? 'scheduled' : 'completed', account: { userId: 'new-account' } });
  });
  // Payroll, on the same stand-in server.
  app.post('/api/integrations/v1/people-transitions/current-pay', (req, res) => res.json({ pay: payrollApp.pay }));
  app.post('/api/integrations/v1/people-transitions/salary-change/:operation?', (req, res) => {
    if (payrollApp.down) return res.status(503).json({ error: 'Payroll is down' });
    payrollApp.calls.push([req.params.operation || 'request', req.body, req.get('x-service-id')]);
    return res.json({ request: { status: payrollApp.status } });
  });
  identityServer = app.listen(0);
  process.env.IDP_INTERNAL_API_URL = process.env.PAYROLL_INTERNAL_API_URL = `http://127.0.0.1:${identityServer.address().port}`;
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  startIdentity();
  const app = express();
  app.use(express.json());
  app.use('/transitions', require('../routes/employeeTransitions'));
  app.use('/transitions', require('../routes/onboarding'));
  app.use('/portal', require('../routes/candidatePortal'));
  app.use('/webhook', require('../routes/idpLifecycleWebhook'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  for (const each of [server, identityServer]) { each?.closeAllConnections(); each?.close(); }
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  emails.length = 0;
  [org, otherOrg] = [id(), id()];
  await Organization.collection.insertMany([
    { _id: org, name: 'Synthetic Ltd', idpOrganizationId: 'idp-org', isActive: true, members: [] },
    { _id: otherOrg, name: 'Other Ltd', idpOrganizationId: 'idp-other', isActive: true, members: [] }
  ]);
  const permissions = {
    hr: ['manage_people_transitions', 'request_employee_changes', 'manage_candidates'], hr2: ['manage_people_transitions', 'request_employee_changes', 'manage_candidates'],
    recruiter: ['manage_candidates'], lead: ['request_employee_changes'], staff: ['view_candidates'], stranger: ['manage_people_transitions', 'request_employee_changes']
  };
  payrollApp = { calls: [], down: false, status: 'pending', pay: { amount: 500000, currency: 'NGN' } };
  const payAccess = { hr: 'all', lead: 'team' };
  people = {};
  for (const [key, idpPermissions] of Object.entries(permissions)) {
    const user = { _id: id(), email: `${key}@example.test`, idpSubject: `sub-${key}`, profile: { firstName: key }, organizationMemberships: [{ organization: key === 'stranger' ? otherOrg : org, isActive: true, role: 'staff', idpPermissions, idpPayAccess: payAccess[key] || 'none' }] };
    await User.collection.insertOne(user);
    people[key] = user;
  }
  const employee = (key, name, managerId, teamId, organizationId = 'idp-org') => ({
    userId: key, idpSubject: `sub-${key}`, name, email: `${key}@example.test`, employeeId: `E-${key}`, designation: 'Engineer', role: 'staff', status: 'active', organizationId,
    departmentId: 'd-eng', departmentName: 'Engineering', teams: teamId ? [{ id: teamId, name: 'Platform' }] : [], managerId, managerName: managerId ? 'Lena Lead' : ''
  });
  Object.assign(identity, { calls: [], down: false, changeStatus: 'applied', employees: [
    employee('ada', 'Ada Obi', 'lead', 'team-eng'), employee('lead', 'Lena Lead', null, 'team-eng'), employee('smgr', 'Sid Manager', null, null),
    employee('hr', 'Hana HR', null, null), employee('zed', 'Zed Other', null, null, 'idp-other')
  ] });
});

async function call(who, method, path, body, company = who === 'stranger' ? otherOrg : org) {
  const response = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', 'x-user': String(people[who]._id), 'x-email': people[who].email, 'x-company': String(company) },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const addCandidate = (fields = {}) => Candidate.create({
  organization: org, firstName: 'Cora', lastName: 'New', email: `c${Math.random().toString(36).slice(2)}@example.test`, phone: '0800', position: 'Designer',
  experience: '0-2', education: 'bachelor', status: 'Interviewing', createdBy: people.hr._id, ...fields
});
const tomorrow = () => new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const exitRequest = (extra = {}) => ({ processType: 'exit', employeeId: 'ada', exitType: 'resignation', reason: 'New role', finalWorkingDay: tomorrow(), forwardingEmail: 'ada@home.test', assets: [{ name: 'Laptop', reference: 'LT-9' }], ...extra });

test('candidates never appear as employees or new hires until an offer is accepted', async () => {
  const candidate = await addCandidate();
  await addCandidate({ status: 'Offered', offer: { status: 'sent' } });
  await addCandidate({ status: 'Hired', source: 'People Transition' });
  assert.deepEqual((await call('hr', 'GET', '/transitions/new-hires')).body.data, []);
  const employees = (await call('hr', 'GET', '/transitions/employees')).body.data.employees.map((person) => person.userId);
  assert.deepEqual(employees.sort(), ['ada', 'lead', 'smgr'], 'no candidates, no one from another company, not HR themselves');

  for (const processType of ['exit', 'retirement', 'promotion', 'transfer']) {
    const refused = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/start`, { processType });
    assert.deepEqual([refused.status, refused.body.code], [400, 'EMPLOYEE_REQUIRED'], processType);
  }
  const early = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/start`, { processType: 'onboarding' });
  assert.deepEqual([early.status, early.body.code], [409, 'NOT_A_NEW_HIRE']);
  assert.equal(await CandidateOnboarding.countDocuments(), 0);
});

test('an accepted offer starts self-service onboarding, through to an active employee', async () => {
  const candidate = await addCandidate({ status: 'Offered' });
  const offer = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted', startDate: '2027-02-01' });
  assert.equal(offer.status, 200, JSON.stringify(offer.body));
  const { onboardingId } = offer.body.data;
  assert.ok(onboardingId);
  assert.equal(emails.length, 1);
  const token = /signup\?token=([\w-]+)/.exec(emails[0].text)[1];
  const stored = await CandidateOnboarding.findById(onboardingId).select('+inviteTokenHash');
  assert.ok(stored.inviteTokenHash && stored.inviteTokenHash !== token, 'only a hash is stored');
  assert.ok(stored.inviteTokenExpiresAt > new Date());

  const again = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/start`, { processType: 'onboarding' });
  assert.deepEqual([again.status, again.body.code, again.body.transitionId], [409, 'ONBOARDING_EXISTS', onboardingId]);

  // No document was sent, so no step asks for one (BUG-05).
  const steps = await OnboardingWorkflowItem.find({ onboarding: onboardingId }).lean();
  assert.deepEqual(steps.map((step) => step.type).sort(), ['approval', 'form', 'handoff']);

  const portal = async (method, path, body, bearer) => {
    const response = await fetch(`${base}/portal${path}`, { method, headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const accepted = await portal('POST', '/auth/accept-invite', { token, password: 'synthetic-pass-1' });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal((await portal('POST', '/auth/accept-invite', { token, password: 'synthetic-pass-2' })).status, 400, 'the link works once');
  const bearer = accepted.body.token || accepted.body.accessToken;
  const mine = (await portal('GET', '/transitions', null, bearer)).body.data[0];
  const form = mine.forms[0];
  assert.ok(form.templateSnapshot.fields.some((field) => field.key === 'passportPhotograph' && field.required));

  const values = Object.fromEntries(form.templateSnapshot.fields.filter((field) => !['file', 'image'].includes(field.type)).map((field) => [field.key, field.options?.[0] || (field.type === 'date' ? '1995-01-01' : field.type === 'number' ? '0' : field.type === 'email' ? 'cora@home.test' : 'Synthetic')]));
  const incomplete = await portal('POST', `/forms/${form._id}/submit`, { values }, bearer);
  assert.equal(incomplete.status, 400);
  assert.match(incomplete.body.msg + (incomplete.body.error || ''), /Passport photograph is required/);
  for (const key of ['passportPhotograph', 'identityDocument']) {
    const data = new FormData();
    data.set('fieldKey', key);
    data.set('file', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'photo.png');
    const uploaded = await fetch(`${base}/portal/forms/${form._id}/files`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: data });
    assert.equal(uploaded.status, 201, await uploaded.text());
  }
  const disguised = new FormData();
  disguised.set('fieldKey', 'identityDocument');
  disguised.set('file', new Blob(['<script>'], { type: 'application/pdf' }), 'card.pdf');
  assert.equal((await fetch(`${base}/portal/forms/${form._id}/files`, { method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: disguised })).status, 400);
  assert.ok(uploads.length && uploads.every((upload) => upload.isPrivate));

  // Saved bank details are not shown again, and stay saved when left blank.
  assert.equal((await portal('POST', `/forms/${form._id}/save`, { values }, bearer)).status, 200);
  const blanked = { ...values, bankAccountNumber: '', taxId: '' };
  assert.equal((await portal('POST', `/forms/${form._id}/submit`, { values: { ...blanked, bankCountry: 'Atlantis' } }, bearer)).status, 400);
  const submitted = await portal('POST', `/forms/${form._id}/submit`, { values: blanked }, bearer);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));

  assert.ok(!JSON.stringify(submitted.body).includes('files.example.test'), 'pages never learn where a file is stored');
  assert.equal(submitted.body.data.values.find((value) => value.key === 'bankAccountNumber').valuePreview, '•••• etic');
  const photo = `/form-submissions/${form._id}/files/passportPhotograph/0`;
  const opened = await fetch(`${base}/transitions${photo}`, { headers: { 'x-user': String(people.hr._id), 'x-company': String(org) } });
  assert.deepEqual([opened.status, opened.headers.get('content-type'), opened.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
  assert.equal((await call('staff', 'GET', `/transitions${photo}`)).status, 403);
  assert.equal((await call('stranger', 'GET', `/transitions${photo}`)).status, 404);
  assert.equal((await portal('DELETE', `/forms/${form._id}/files/passportPhotograph/0`, undefined, bearer)).status, 409, 'locked after submission');

  const early = await call('hr', 'POST', `/transitions/${onboardingId}/identity-actions/provision`, {});
  assert.equal(early.status, 409, 'HR reviews before activating');
  assert.equal((await call('hr', 'PATCH', `/transitions/form-submissions/${form._id}/review`, { decision: 'approved' })).status, 200);
  assert.equal((await CandidateOnboarding.findById(onboardingId)).status, 'ready_to_provision');
  const activated = await call('hr', 'POST', `/transitions/${onboardingId}/identity-actions/provision`, {});
  assert.equal(activated.status, 200, JSON.stringify(activated.body));
  const employee = await Candidate.findById(candidate._id);
  assert.deepEqual([employee.status, employee.employment.idpAccountId, String(employee.employment.onboarding)], ['Hired', 'new-account', onboardingId]);
  assert.deepEqual((await call('hr', 'GET', '/transitions/new-hires?includeStarted=true')).body.data, [], 'an employee is no longer a new hire');
  assert.equal((await call('hr', 'POST', `/transitions/${onboardingId}/identity-actions/provision`, { confirmOverride: true })).status, 409);
  assert.equal((await call('hr', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'declined' })).status, 409);
});

test('an existing employee is not onboarded a second time', async () => {
  const candidate = await addCandidate({ email: 'ada@example.test' });
  const offer = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted' });
  assert.deepEqual([offer.status, offer.body.code], [409, 'ALREADY_EMPLOYEE']);
});

test('a recruiter records the accepted offer and HR starts onboarding; an expired link can be sent again', async () => {
  const candidate = await addCandidate({ status: 'Offered' });
  const offer = await call('recruiter', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted' });
  assert.deepEqual([offer.status, offer.body.data.onboardingId, offer.body.data.waitingForHr], [200, null, true]);
  assert.equal((await call('staff', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted' })).status, 403);
  assert.equal((await call('stranger', 'POST', `/transitions/candidates/${candidate._id}/start`, {})).status, 404);
  assert.deepEqual((await call('hr', 'GET', '/transitions/new-hires')).body.data.map((row) => String(row._id)), [String(candidate._id)]);
  const started = await call('hr', 'POST', `/transitions/candidates/${candidate._id}/start`, { processType: 'onboarding' });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const onboarding = started.body.data._id;
  const oldToken = /token=([\w-]+)/.exec(started.body.inviteUrl)[1];
  await CandidateOnboarding.updateOne({ _id: onboarding }, { $set: { inviteTokenExpiresAt: new Date(0) } });
  const accept = (token) => fetch(`${base}/portal/auth/accept-invite`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'synthetic-pass-1' }) });
  assert.equal((await accept(oldToken)).status, 400);
  const resent = await call('hr', 'POST', `/transitions/${onboarding}/invitation`);
  assert.equal(resent.status, 200);
  assert.equal((await accept(/token=([\w-]+)/.exec(resent.body.data.url)[1])).status, 200);
});

test('an exit is requested, approved by someone else, cleared and completed', async () => {
  const requested = await call('hr', 'POST', '/transitions/employee-changes', exitRequest());
  assert.equal(requested.status, 201, JSON.stringify(requested.body));
  const change = requested.body.data;
  assert.deepEqual([change.subject.name, change.subject.employeeId, change.subject.snapshot.departmentName, change.subject.snapshot.designation], ['Ada Obi', 'E-ada', 'Engineering', 'Engineer']);
  assert.equal(change.status, 'awaiting_approval');
  assert.equal(identity.calls.length, 0, 'nothing happens before approval');
  assert.equal((await call('hr', 'POST', '/transitions/employee-changes', exitRequest())).body.code, 'TRANSITION_EXISTS');

  const path = `/transitions/employee-changes/${change._id}`;
  assert.equal((await call('hr', 'POST', `${path}/decision`, { decision: 'approve' })).body.code, 'APPROVER_NOT_ALLOWED');
  const approved = await call('hr2', 'POST', `${path}/decision`, { decision: 'approve' });
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.data.status, 'in_progress');
  const [operation, body] = identity.calls[0];
  assert.deepEqual([operation, body.idpAccountId, body.processType], ['deactivate', 'ada', 'exit']);
  assert.equal(body.effectiveAt, `${tomorrow()}T23:59:59.000Z`, 'access lasts through the final day');
  assert.equal(approved.body.data.workflowItems.find((item) => item.title === 'Manager handover').ownerUser, String(people.lead._id));
  assert.equal((await call('hr2', 'POST', `${path}/decision`, { decision: 'approve' })).body.code, 'ALREADY_DECIDED');

  const item = (title) => approved.body.data.workflowItems.find((entry) => entry.title === title);
  const finish = (who, title) => call(who, 'PATCH', `/transitions/${change._id}/workflow-items/${item(title)._id}`, { status: 'completed' });
  assert.equal((await finish('hr', 'Asset clearance')).body.code, 'ASSETS_OUTSTANDING');
  assert.equal((await finish('lead', 'Final pay')).status, 403, 'a manager completes only their own task');
  assert.equal((await finish('lead', 'Manager handover')).status, 200);
  for (const title of ['Final pay', 'Accounts and access outside Seemplify']) assert.equal((await finish('hr', title)).status, 200);
  assert.equal((await call('hr', 'PUT', `${path}/assets`, { assets: [{ name: 'Laptop', reference: 'LT-9', status: 'written_off' }] })).body.code, 'NOTE_REQUIRED');
  const cleared = await call('hr', 'PUT', `${path}/assets`, { assets: [{ name: 'Laptop', reference: 'LT-9', status: 'returned', notes: 'Good condition' }] });
  assert.equal(cleared.body.data.status, 'in_progress', 'still employed until the final day');

  const crypto = require('node:crypto');
  process.env.IDP_WEBHOOK_SECRET = 'webhook-secret';
  const event = { event: 'organization.member.deactivated', eventId: 'e1', organizationId: 'idp-org', occurredAt: new Date().toISOString(), data: { userId: 'ada', transitionId: change._id } };
  const signature = crypto.createHmac('sha256', 'webhook-secret').update(JSON.stringify(event)).digest('hex');
  const hook = await fetch(`${base}/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-idp-signature': `sha256=${signature}` }, body: JSON.stringify(event) });
  assert.equal(hook.status, 202);
  const done = (await call('hr', 'GET', path)).body.data;
  assert.equal(done.status, 'completed');
  assert.ok(done.events.some((entry) => entry.action === 'exit_approved'), 'history is kept');
});

test('an approved exit can be cancelled before the final day, and a rejection needs a reason', async () => {
  const change = (await call('hr', 'POST', '/transitions/employee-changes', exitRequest())).body.data;
  const path = `/transitions/employee-changes/${change._id}`;
  assert.equal((await call('hr2', 'POST', `${path}/decision`, { decision: 'reject' })).body.code, 'REASON_REQUIRED');
  await call('hr2', 'POST', `${path}/decision`, { decision: 'approve' });
  const cancelled = await call('hr', 'POST', `${path}/cancel`, { reason: 'Changed their mind' });
  assert.equal(cancelled.body.data.status, 'cancelled', JSON.stringify(cancelled.body));
  const [first, second] = identity.calls;
  assert.deepEqual([first[0], second[0]], ['deactivate', 'reactivate']);
  assert.notEqual(first[1].idempotencyKey, second[1].idempotencyKey);

  const next = (await call('hr', 'POST', '/transitions/employee-changes', exitRequest())).body.data;
  const rejected = await call('hr2', 'POST', `/transitions/employee-changes/${next._id}/decision`, { decision: 'reject', notes: 'Not agreed yet' });
  assert.deepEqual([rejected.body.data.status, rejected.body.data.decision.notes], ['rejected', 'Not agreed yet']);
});

test('a promotion updates the employee record on approval; a planned one waits', async () => {
  const promote = (extra = {}) => call('lead', 'POST', '/transitions/employee-changes', { processType: 'promotion', employeeId: 'ada', designation: 'Senior Engineer', teamId: 'team-sales', effectiveAt: yesterday(), reason: 'Great year', ...extra });
  assert.equal((await promote({ designation: 'Engineer' })).body.code, 'DESIGNATION_REQUIRED');
  assert.equal((await promote({ teamId: 'someone-elses-team' })).body.code, 'TEAM_NOT_FOUND');
  const change = (await promote()).body.data;
  assert.deepEqual([change.positionChange.current.managerName, change.positionChange.proposed.managerName, change.positionChange.proposed.departmentName], ['Lena Lead', 'Sid Manager', 'Sales']);
  assert.equal(change.can.decide, false);
  assert.equal((await call('lead', 'POST', `/transitions/employee-changes/${change._id}/decision`, { decision: 'approve' })).status, 403);
  const approved = await call('hr', 'POST', `/transitions/employee-changes/${change._id}/decision`, { decision: 'approve' });
  assert.equal(approved.body.data.status, 'completed', JSON.stringify(approved.body));
  assert.deepEqual(identity.calls[0][1].changes, { designation: 'Senior Engineer', teamId: 'team-sales' });

  identity.changeStatus = 'scheduled';
  const planned = (await promote({ effectiveAt: tomorrow() })).body.data;
  const waiting = await call('hr', 'POST', `/transitions/employee-changes/${planned._id}/decision`, { decision: 'approve' });
  assert.equal(waiting.body.data.status, 'in_progress');
  await call('hr', 'POST', `/transitions/employee-changes/${planned._id}/cancel`, {});
  assert.equal(identity.calls.at(-1)[0], 'cancel-change');
});

test('a promotion can carry a new salary, seen only with pay access and approved in Payroll', async () => {
  const promote = (who, extra = {}) => call(who, 'POST', '/transitions/employee-changes', { processType: 'promotion', employeeId: 'ada', designation: 'Senior Engineer', effectiveAt: yesterday(), proposedSalary: '650000', ...extra });
  assert.deepEqual((await call('lead', 'GET', '/transitions/employees/ada/pay')).body.data, { amount: 500000, currency: 'NGN' });
  assert.equal((await call('lead', 'GET', '/transitions/employees/smgr/pay')).status, 404, 'not their report');
  assert.equal((await call('hr2', 'GET', '/transitions/employees/ada/pay')).status, 403, 'HR without pay access');
  assert.equal((await call('staff', 'GET', '/transitions/employees/ada/pay')).status, 403);
  assert.equal((await promote('hr2')).body.code, 'PAY_ACCESS_REQUIRED');
  assert.equal((await promote('lead', { proposedSalary: '-5' })).status, 400);
  assert.equal((await promote('lead', { proposedSalary: '500000' })).body.code, 'SALARY_UNCHANGED');

  const { body: { data } } = await promote('lead');
  assert.deepEqual([data.pay.current, data.pay.proposed, data.pay.status, data.salaryChange], [500000, 650000, 'pending', undefined]);
  const seen = JSON.stringify((await call('hr2', 'GET', `/transitions/employee-changes/${data._id}`)).body);
  assert.ok(!/650000|500000/.test(seen), 'no amounts without pay access');
  for (const path of ['/transitions/employee-changes', '/transitions', `/transitions/${data._id}`]) {
    assert.ok(!/650000/.test(JSON.stringify((await call('hr2', 'GET', path)).body)), path);
  }
  assert.deepEqual(payrollApp.calls, [], 'nothing reaches Payroll before approval');

  payrollApp.down = true;
  const approved = (await call('hr2', 'POST', `/transitions/employee-changes/${data._id}/decision`, { decision: 'approve' })).body;
  assert.match(approved.warning, /salary did not reach Payroll/);
  assert.equal(approved.data.identityAction.status, 'completed', 'the promotion itself went through');
  assert.equal(approved.data.status, 'in_progress');
  payrollApp.down = false;
  const retried = (await call('hr2', 'POST', `/transitions/employee-changes/${data._id}/retry`)).body;
  assert.deepEqual([retried.warning, retried.data.status, retried.data.pay], ['', 'completed', { hidden: true, status: 'sent' }]);
  const [[, sent, service]] = payrollApp.calls;
  assert.deepEqual([sent.organizationId, sent.amount, sent.currency, sent.userIds, sent.transitionId, sent.requester.id, service], ['idp-org', 650000, 'NGN', ['sub-ada', 'ada'], data._id, 'sub-lead', 'recruiter']);
  assert.equal((await call('hr', 'GET', `/transitions/employee-changes/${data._id}`)).body.data.pay.inPayroll.status, 'pending');
});

test('cancelling a planned promotion also withdraws its salary', async () => {
  identity.changeStatus = 'scheduled';
  const { body: { data } } = await call('lead', 'POST', '/transitions/employee-changes', { processType: 'promotion', employeeId: 'ada', designation: 'Lead Engineer', effectiveAt: tomorrow(), proposedSalary: 700000 });
  await call('hr', 'POST', `/transitions/employee-changes/${data._id}/decision`, { decision: 'approve' });
  assert.equal((await call('hr', 'POST', `/transitions/employee-changes/${data._id}/cancel`, { reason: 'Postponed' })).body.data.pay.status, 'cancelled');
  assert.deepEqual(payrollApp.calls.map(([operation]) => operation).filter((name) => name !== 'status'), ['request', 'cancel']);
});

test('when Identity is down the approval stands and HR can try again', async () => {
  const change = (await call('lead', 'POST', '/transitions/employee-changes', { processType: 'transfer', employeeId: 'ada', teamId: 'team-sales', effectiveAt: yesterday() })).body.data;
  identity.down = true;
  const approved = await call('hr', 'POST', `/transitions/employee-changes/${change._id}/decision`, { decision: 'approve' });
  assert.equal(approved.status, 200);
  assert.match(approved.body.warning, /not updated/);
  assert.deepEqual([approved.body.data.status, approved.body.data.identityAction.status], ['in_progress', 'failed']);
  identity.down = false;
  assert.equal((await call('hr', 'POST', `/transitions/employee-changes/${change._id}/retry`)).body.data.status, 'completed');
});

test('access: managers reach their own reports, staff and other companies reach nothing', async () => {
  assert.deepEqual((await call('lead', 'GET', '/transitions/employees')).body.data.employees.map((person) => person.userId), ['ada']);
  assert.equal((await call('lead', 'POST', '/transitions/employee-changes', exitRequest({ employeeId: 'smgr' }))).body.code, 'EMPLOYEE_NOT_ELIGIBLE');
  assert.equal((await call('hr', 'POST', '/transitions/employee-changes', exitRequest({ employeeId: 'zed' }))).body.code, 'EMPLOYEE_NOT_ELIGIBLE');
  const change = (await call('hr', 'POST', '/transitions/employee-changes', exitRequest())).body.data;
  const candidate = await addCandidate({ status: 'Offered' });
  const { onboardingId } = (await call('hr', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted' })).body.data;

  for (const path of ['/employees', '/new-hires', '/employee-changes', `/employee-changes/${change._id}`, '/', '/dashboard', '/analytics', '/templates', '/documents', `/${onboardingId}`]) {
    assert.equal((await call('staff', 'GET', `/transitions${path}`)).status, 403, path);
  }
  for (const path of [`/employee-changes/${change._id}`, '/', '/dashboard', `/${onboardingId}`, '/new-hires']) {
    assert.ok([403, 404].includes((await call('lead', 'GET', `/transitions${path}`)).status), path);
  }
  for (const path of [`/employee-changes/${change._id}`, `/${onboardingId}`]) assert.equal((await call('stranger', 'GET', `/transitions${path}`)).status, 404, path);
  assert.equal((await call('stranger', 'POST', `/transitions/employee-changes/${change._id}/decision`, { decision: 'approve' })).status, 404);
  assert.equal((await call('staff', 'GET', '/transitions/envelopes/my-documents')).status, 200, 'everyone keeps the documents they must sign');
  assert.deepEqual((await call('staff', 'GET', '/transitions/tasks?owner=all')).body.data, [], 'only their own tasks');
  const told = await Notification.distinct('user');
  assert.deepEqual(told.map(String).sort(), [people.hr._id, people.hr2._id].map(String).sort(), 'only HR is told');

  // Once approved, the line manager has a handover to do, and sees only that.
  await call('hr2', 'POST', `/transitions/employee-changes/${change._id}/decision`, { decision: 'approve' });
  const handover = await call('lead', 'GET', `/transitions/employee-changes/${change._id}`);
  assert.equal(handover.status, 200);
  assert.deepEqual(handover.body.data.workflowItems.map((item) => [item.title, item.mine]), [['Manager handover', true]]);
  assert.deepEqual(Object.keys(handover.body.data.exitDetails), ['finalWorkingDay']);
  assert.ok(!/New role|ada@home\.test|LT-9/.test(JSON.stringify(handover.body)), 'no reason, address or property');
  assert.equal((await call('lead', 'POST', `/transitions/employee-changes/${change._id}/cancel`, {})).status, 403);
  assert.equal((await call('lead', 'PATCH', `/transitions/${change._id}/workflow-items/${handover.body.data.workflowItems[0]._id}`, { status: 'completed' })).status, 200);
});

test('a document step appears when a document is sent, and old empty steps stop blocking', async () => {
  const { attachEnvelopeToWorkflow } = require('../services/onboardingWorkflowService');
  const candidate = await addCandidate({ status: 'Offered' });
  const { onboardingId } = (await call('hr', 'POST', `/transitions/candidates/${candidate._id}/offer`, { status: 'accepted' })).body.data;
  const envelope = id();
  await attachEnvelopeToWorkflow({ onboardingId, envelopeId: envelope });
  const step = await OnboardingWorkflowItem.findOne({ onboarding: onboardingId, type: 'document' }).lean();
  assert.deepEqual([String(step.sourceId), step.status], [String(envelope), 'pending']);

  await OnboardingWorkflowItem.updateOne({ _id: step._id }, { $unset: { sourceId: 1 } });
  await OnboardingEnvelope.deleteMany({});
  assert.equal((await call('hr', 'GET', `/transitions/${onboardingId}`)).status, 200);
  assert.equal((await OnboardingWorkflowItem.findById(step._id)).status, 'skipped');
});
