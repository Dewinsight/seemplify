// Hiring needs end to end: real routes and database, with a small stand-in for
// Seemplify Identity's employee directory.
const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET ||= 'hiring-test';
process.env.REDIS_ENABLED = 'false';
process.env.INTERNAL_SERVICE_SECRET = 'synthetic';
const stub = (path, exports) => { require.cache[require.resolve(path)] = { id: path, filename: path, loaded: true, exports }; };
stub('../middleware/authMiddleware', (req, _res, next) => { req.user = { id: req.get('x-user') }; next(); });
const membership = require('../middleware/organizationMiddleware');
stub('../middleware/organizationMiddleware', { ...membership, requireOrganization: (req, _res, next) => { req.user.currentOrganization = new mongoose.Types.ObjectId(req.get('x-company')); next(); } });
const credits = require('../services/creditsService');
let charged = 0;
credits.checkSufficientCredits = async () => ({ allowed: true, cost: 1, remaining: 10 });
credits.consumeCredits = async () => { charged += 1; };
require('../services/embeddingService').createJobEmbedding = async () => {};
const emails = [];
require('../services/emailService').sendEmail = async (message) => { emails.push(message); return {}; };
const storage = require('../services/onboardingStorageService');
storage.uploadBuffer = async (buffer, options) => ({ url: 'https://files.example.test/secret', provider: 'cloudinary', mimeType: options.mimeType, bytes: buffer.length });
storage.downloadBuffer = async () => Buffer.from('%PDF synthetic');

const { HiringForm, HiringFormEvent } = require('../models/HiringForm');
const HiringRequest = require('../models/HiringRequest');
const Department = require('../models/Department');
const Job = require('../models/Job');
const Notification = require('../models/Notification');
const Organization = require('../models/Organization');
const User = require('../models/User');
const { checkAnswers, defaultDefinition, fieldsOf } = require('../services/hiringFormDefinition');
const id = () => new mongoose.Types.ObjectId();

let mongo; let server; let base; let identityServer; let employees; let org; let otherOrg; let people;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([HiringForm.init(), HiringRequest.init(), Job.init()]);
  const identity = express();
  identity.use(express.json());
  identity.post('/api/internal/v1/employees/directory', (req, res) => res.json({
    employees: employees.filter((person) => person.organizationId === req.body.organizationId), teams: [],
    departments: req.body.organizationId === 'idp-org' ? [{ id: 'd-eng', name: 'Engineering' }, { id: 'd-sales', name: 'Sales' }] : [{ id: 'd-x', name: 'Elsewhere' }]
  }));
  identityServer = identity.listen(0);
  process.env.IDP_INTERNAL_API_URL = `http://127.0.0.1:${identityServer.address().port}`;
  const app = express();
  app.use(express.json());
  app.use('/hiring', require('../routes/hiring'));
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/hiring`;
});
after(async () => {
  for (const each of [server, identityServer]) { each?.closeAllConnections(); each?.close(); }
  await mongoose.disconnect();
  await mongo?.stop();
});

const HR = ['request_hire', 'view_hiring_requests', 'review_hiring_requests', 'manage_hiring_form', 'manage_jobs'];
beforeEach(async () => {
  await Promise.all([HiringForm, HiringFormEvent, HiringRequest, Department, Job, Notification, Organization, User].map((model) => model.deleteMany({})));
  emails.length = 0; charged = 0;
  [org, otherOrg] = [id(), id()];
  await Organization.collection.insertMany([
    { _id: org, name: 'Synthetic Ltd', idpOrganizationId: 'idp-org', isActive: true, members: [] },
    { _id: otherOrg, name: 'Other Ltd', idpOrganizationId: 'idp-other', isActive: true, members: [] }
  ]);
  const permissions = {
    hr: HR, hr2: HR, lead: ['request_hire', 'manage_jobs'], boss: ['request_hire'], director: ['view_jobs'], recruiter: ['view_hiring_requests', 'manage_jobs'], staff: ['view_jobs', 'manage_jobs'], stranger: HR
  };
  people = {};
  for (const [key, idpPermissions] of Object.entries(permissions)) {
    people[key] = { _id: id(), email: `${key}@example.test`, idpSubject: `sub-${key}`, profile: { firstName: key }, organizationMemberships: [{ organization: key === 'stranger' ? otherOrg : org, isActive: true, role: 'staff', idpPermissions }] };
    await User.collection.insertOne(people[key]);
  }
  const employee = (key, managerId = null, organizationId = 'idp-org') => ({ userId: key, idpSubject: `sub-${key}`, name: `${key} person`, email: `${key}@example.test`, designation: 'Engineer', departmentId: 'd-eng', departmentName: 'Engineering', managerId, organizationId });
  employees = [employee('hr'), employee('hr2'), employee('lead', 'boss'), employee('boss'), employee('director'), employee('staff', 'lead'), employee('recruiter'), employee('stranger', null, 'idp-other')];
});

async function call(who, method, path, body, company = who === 'stranger' ? otherOrg : org) {
  const form = body instanceof FormData;
  const response = await fetch(base + path, {
    method, headers: { ...(!form && { 'content-type': 'application/json' }), 'x-user': String(people[who]._id), 'x-company': String(company) }, body: form ? body : body && JSON.stringify(body)
  });
  const text = await response.text();
  let parsed = null; try { parsed = JSON.parse(text); } catch { /* a file */ }
  return { status: response.status, body: parsed, data: parsed?.data, text, headers: response.headers };
}
const future = () => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
const complete = (extra = {}) => ({
  department: 'd-eng', reports_to: 'lead', priority: 'Urgent', job_title: 'Data Analyst', employment_type: 'Full-time', openings: 2, start_date: future(),
  reason_for_hire: 'Expansion', business_justification: 'Internal reason nobody outside should read.', must_have: 'SQL', key_outputs: 'Weekly report', tools: 'Excel\nPower BI',
  compensation: { min: '250,000', max: 350000 }, pay_structure: 'Salary', ...extra
});
async function send(who = 'lead', extra) {
  const draft = await call(who, 'POST', '/requests', { answers: complete(extra) });
  assert.equal(draft.status, 201, draft.text);
  const sent = await call(who, 'POST', `/requests/${draft.data.id}/submit`, {});
  assert.equal(sent.status, 200, sent.text);
  return sent.data;
}
/** Publishes a changed form: `edit` receives the current definition. */
async function publish(edit, who = 'hr') {
  const { data: { published } } = await call(who, 'GET', '/form/settings');
  const definition = { sections: published.sections, approvalSteps: published.approvalSteps };
  edit(definition);
  const draft = await call(who, 'PUT', '/form/draft', definition);
  assert.equal(draft.status, 200, draft.text);
  const done = await call(who, 'POST', '/form/publish', { revision: draft.data.revision });
  assert.equal(done.status, 200, done.text);
  return done.data;
}
const section = (definition, key) => definition.sections.find((item) => item.id === key);

test('a request goes from Quick Access to approval, a job without retyping, and filled', async () => {
  const blank = await call('lead', 'GET', '/form');
  assert.equal(blank.data.version, 1);
  assert.deepEqual(blank.data.sections.map((item) => item.id), ['request_details', 'position', 'justification', 'requirements', 'budget'], 'the HR part is not shown to the person asking');

  const sent = await send();
  assert.deepEqual([sent.reference, sent.status, sent.answers.department.name, sent.answers.requested_by.name], ['HR-0001', 'in_review', 'Engineering', 'lead person']);
  assert.equal(sent.hrAnswers, undefined);
  assert.deepEqual(emails.map((mail) => mail.to).sort(), ['hr2@example.test', 'hr@example.test']);
  assert.equal(await Notification.countDocuments({ type: 'hiring_request', user: people.hr._id }), 1);

  assert.equal((await call('lead', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' })).status, 403, 'not their own');
  const approved = await call('hr', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' });
  assert.deepEqual([approved.data.status, approved.data.approvals[0].decidedByName], ['approved', 'hr']);
  assert.equal(emails.at(-1).to, 'lead@example.test');

  assert.equal((await call('lead', 'POST', `/requests/${sent.id}/job`, {})).status, 403);
  const incomplete = await call('hr', 'POST', `/requests/${sent.id}/job`, { location: 'Lagos' });
  assert.deepEqual([incomplete.status, Object.keys(incomplete.body.fields)], [400, ['level', 'experience', 'education']]);
  const details = { location: 'Lagos', level: 'Mid', experience: '1-3', education: 'Bachelor', includePay: true };
  const [one, two] = await Promise.all([call('hr', 'POST', `/requests/${sent.id}/job`, details), call('hr2', 'POST', `/requests/${sent.id}/job`, details)]);
  assert.deepEqual([one.status, two.status].sort(), [201, 409], one.text + two.text);
  const job = await Job.findOne({ hiringRequest: sent.id }).populate('department').lean();
  assert.equal(await Job.countDocuments(), 1);
  assert.deepEqual([job.title, job.department.name, job.type, job.openings, job.priority, job.status, job.requirements, job.responsibilities, job.skills], ['Data Analyst', 'Engineering', 'Full-time', 2, 'urgent', 'draft', 'SQL', 'Weekly report', 'Excel, Power BI']);
  assert.deepEqual(job.salary, { min: 250000, max: 350000, currency: 'NGN', period: 'monthly' });
  assert.ok(!JSON.stringify(job).includes('Internal reason'), 'the justification stays internal');
  assert.equal(charged, 1);
  assert.match((await Notification.findOne({ type: 'job_created' }).lean()).message, /in Engineering$/);

  await Job.updateOne({ _id: job._id }, { $push: { applicants: { candidate: id(), status: 'hired' } } });
  const tracked = await call('lead', 'GET', `/requests/${sent.id}`);
  assert.deepEqual([tracked.data.status, tracked.data.job.hired, tracked.data.job.openings, tracked.data.can.createJob], ['job_open', 1, 2, false]);
  assert.equal((await call('lead', 'POST', `/requests/${sent.id}/fill`, {})).status, 403);
  const filled = await call('hr', 'POST', `/requests/${sent.id}/fill`, {});
  assert.deepEqual([filled.data.status, Boolean(filled.data.closedAt)], ['filled', true]);
  assert.deepEqual(filled.data.history.map((item) => item.action).reverse(), ['created', 'sent', 'step_approved', 'job_created', 'filled']);
});

test('answers are checked against the published form on the server', async () => {
  const refused = async (extra, field) => {
    const draft = await call('lead', 'POST', '/requests', { answers: complete(extra) });
    assert.deepEqual([draft.status, Object.keys(draft.body.fields || {})], [400, [field]], draft.text);
  };
  await refused({ department: 'd-x' }, 'department');
  await refused({ reports_to: 'stranger' }, 'reports_to');
  await refused({ priority: 'Whenever' }, 'priority');
  await refused({ openings: 1.5 }, 'openings');
  await refused({ openings: 0 }, 'openings');
  await refused({ start_date: '2020-01-01' }, 'start_date');
  await refused({ start_date: '2027-02-31' }, 'start_date');
  await refused({ compensation: { min: 500, max: 100 } }, 'compensation');
  await refused({ compensation: { min: 500 } }, 'compensation');
  await refused({ made_up: 'x' }, 'made_up');
  await refused({ requested_by: 'boss' }, 'requested_by');
  await refused({ hr_sourcing: 'x' }, 'hr_sourcing');

  const partial = await call('lead', 'POST', '/requests', { answers: { job_title: 'Data Analyst' } });
  assert.equal(partial.status, 201, 'a draft can be incomplete');
  const early = await call('lead', 'POST', `/requests/${partial.data.id}/submit`, {});
  assert.equal(early.status, 400);
  assert.ok(early.body.fields.business_justification && !early.body.fields.job_title && !early.body.fields.nice_to_have);
  assert.equal(await Notification.countDocuments(), 0);
});

test('each organization has its own form', async () => {
  await publish((form) => { section(form, 'position').title = 'The job'; });
  assert.equal(section((await call('lead', 'GET', '/form')).data, 'position').title, 'The job');
  const other = (await call('stranger', 'GET', '/form')).data;
  assert.deepEqual([other.version, section(other, 'position').title], [1, 'Position']);
});

test('changing the form never changes a request already sent', async () => {
  const before = await send();
  const version = await publish((form) => {
    const requirements = section(form, 'requirements');
    requirements.fields = requirements.fields.filter((item) => item.id !== 'must_have').reverse();
    section(form, 'position').fields.find((item) => item.id === 'job_title').label = 'Role name';
    section(form, 'budget').fields.push({ id: 'cost_centre', type: 'short_text', label: 'Cost centre', required: true });
  });
  assert.equal(version.version, 2);
  const old = (await call('hr', 'GET', `/requests/${before.id}`)).data;
  assert.equal(old.form.version, 1);
  assert.equal(old.answers.must_have, 'SQL');
  assert.equal(section(old.form, 'position').fields.find((item) => item.id === 'job_title').label, 'Job title');

  const draft = await call('lead', 'POST', '/requests', { answers: complete({ must_have: undefined }) });
  assert.equal(draft.data.form.version, 2);
  const missing = await call('lead', 'POST', `/requests/${draft.data.id}/submit`, {});
  assert.deepEqual(missing.body.fields, { cost_centre: 'This is required.' });

  const { data: settings } = await call('hr', 'GET', '/form/settings');
  assert.deepEqual(settings.versions.map((item) => [item.version, item.current]), [[2, true], [1, false]]);
  const changes = settings.events[0].changes.join('\n');
  for (const line of ['Added "Cost centre" to Budget', 'Removed "Must-have skills and experience"', 'Renamed "Job title" to "Role name"', 'Changed the order of questions']) assert.ok(changes.includes(line), `${line}\n${changes}`);
});

test('a draft started before the form changed is moved to the new form, keeping what fits', async () => {
  const draft = (await call('lead', 'POST', '/requests', { answers: complete() })).data;
  await publish((form) => { section(form, 'request_details').fields.find((item) => item.id === 'priority').options = ['Now', 'Later']; });
  const stale = await call('lead', 'POST', `/requests/${draft.id}/submit`, { formVersion: 1 });
  assert.deepEqual([stale.status, stale.body.code], [409, 'HIRING_FORM_CHANGED']);
  const reopened = (await call('lead', 'GET', `/requests/${draft.id}`)).data;
  assert.deepEqual([reopened.form.version, reopened.formUpdated, reopened.answers.job_title, reopened.answers.priority], [2, true, 'Data Analyst', undefined]);
  const saved = await call('lead', 'PUT', `/requests/${draft.id}`, { formVersion: 2, answers: complete({ priority: 'Now' }) });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await call('lead', 'POST', `/requests/${draft.id}/submit`, { formVersion: 2 })).status, 200);
});

test('the form keeps what the system needs, and old field ids keep their meaning', async () => {
  const save = async (edit) => {
    const definition = JSON.parse(JSON.stringify(defaultDefinition()));
    edit(definition);
    const result = await call('hr', 'PUT', '/form/draft', definition);
    return [result.status, result.body.msg];
  };
  const fields = (form, key) => section(form, key).fields;
  assert.equal((await save((form) => { fields(form, 'position').splice(0, 1); }))[0], 400, 'job title cannot be removed');
  assert.equal((await save((form) => { section(form, 'position').audience = 'hr'; }))[0], 400, 'nor hidden from the requester');
  assert.equal((await save((form) => { fields(form, 'position')[0].type = 'number'; }))[0], 400, 'nor become a number');
  assert.match((await save((form) => { fields(form, 'requirements')[0].type = 'number'; }))[1] || '', /cannot change once/);
  assert.equal((await save((form) => { fields(form, 'budget').push({ id: 'job_title', type: 'short_text', label: 'Again' }); }))[0], 400);
  assert.equal((await save((form) => { fields(form, 'budget').push({ id: '$where', type: 'short_text', label: 'x' }); }))[0], 400);
  assert.equal((await save((form) => { fields(form, 'budget').push({ id: 'odd', type: 'script', label: 'x' }); }))[0], 400);
  assert.equal((await save((form) => { form.approvalSteps = []; }))[0], 400, 'somebody must approve');

  const optional = JSON.parse(JSON.stringify(defaultDefinition()));
  section(optional, 'position').fields[0].required = false;
  const draft = await call('hr', 'PUT', '/form/draft', optional);
  assert.equal(section(draft.data, 'position').fields[0].required, true, 'and it stays required');

  const publishEmpty = await call('hr', 'PUT', '/form/draft', { ...optional, revision: 1, sections: [...optional.sections, { id: 'empty', title: 'Empty', fields: [] }] });
  assert.equal(publishEmpty.status, 200, 'a draft may be unfinished');
  assert.equal((await call('hr', 'POST', '/form/publish', { revision: 2 })).status, 400);
  assert.equal((await call('hr2', 'PUT', '/form/draft', { ...optional, revision: 1 })).body.code, 'HIRING_FORM_CHANGED');
  const restored = await call('hr', 'POST', '/form/draft/default', { revision: 2 });
  assert.deepEqual(restored.data.sections, JSON.parse(JSON.stringify(defaultDefinition().sections)));
  assert.equal((await call('lead', 'GET', '/form')).data.version, 1, 'nothing is live until it is published');
  assert.equal((await call('hr', 'DELETE', '/form/draft')).status, 200);
  assert.deepEqual((await HiringFormEvent.find().sort({ createdAt: 1 }).lean()).map((event) => event.action), ['draft_saved', 'draft_saved', 'default_restored', 'draft_discarded']);
});

test('several approval steps are decided in order, by the right people', async () => {
  await publish((form) => {
    form.approvalSteps = [{ id: 'manager', name: 'Line manager', approver: 'line_manager' }, { id: 'hr_lead', name: 'HR lead', approver: 'reviewers' }, { id: 'director', name: 'Director', approver: 'people', people: ['director'] }];
  });
  const sent = await send();
  assert.deepEqual(sent.approvals.map((step) => [step.name, step.status]), [['Line manager', 'pending'], ['HR lead', 'waiting'], ['Director', 'waiting']]);
  const decide = (who, decision, notes) => call(who, 'POST', `/requests/${sent.id}/decision`, { decision, notes });
  assert.equal((await decide('hr', 'approve')).status, 403, 'not HR\'s turn');
  assert.equal((await call('director', 'GET', `/requests/${sent.id}`)).status, 404, 'not the director\'s business yet');
  assert.equal((await call('boss', 'GET', '/requests?scope=review')).data.total, 1);
  assert.equal((await decide('boss', 'approve')).status, 200);
  assert.equal((await decide('boss', 'approve')).status, 403, 'only once');
  const [first, second] = await Promise.all([decide('hr', 'approve'), decide('hr2', 'approve')]);
  assert.equal([first.status, second.status].filter((status) => status === 200).length, 1, 'two people cannot decide one step');
  assert.equal(emails.at(-1).to, 'director@example.test');
  assert.equal((await decide('director', 'reject')).body.code, 'REASON_REQUIRED');
  const rejected = await decide('director', 'reject', 'No budget');
  assert.deepEqual([rejected.data.status, rejected.data.approvals[2].notes], ['rejected', 'No budget']);
  assert.match(emails.at(-1).text, /No budget/);
  assert.equal((await call('hr', 'POST', `/requests/${sent.id}/job`, { location: 'Lagos', level: 'Mid', experience: '1-3', education: 'Bachelor' })).status, 409);
  // Without a line manager the step is skipped, never the approval.
  assert.deepEqual((await send('boss')).approvals.map((step) => step.status), ['skipped', 'pending', 'waiting']);
});

test('a returned request is corrected and sent again on the same form', async () => {
  const sent = await send();
  await call('hr', 'POST', `/requests/${sent.id}/decision`, { decision: 'return', notes: 'Add the tools' });
  await publish((form) => { section(form, 'budget').title = 'Money'; });
  const returned = (await call('lead', 'GET', `/requests/${sent.id}`)).data;
  assert.deepEqual([returned.status, returned.can.edit, returned.form.version], ['changes_requested', true, 1]);
  assert.equal((await call('boss', 'PUT', `/requests/${sent.id}`, { answers: complete() })).status, 404);
  assert.equal((await call('hr', 'PUT', `/requests/${sent.id}`, { answers: complete() })).status, 403, 'HR does not rewrite someone\'s request');
  await call('lead', 'PUT', `/requests/${sent.id}`, { answers: complete({ tools: 'Tableau' }) });
  const again = (await call('lead', 'POST', `/requests/${sent.id}/submit`, {})).data;
  assert.deepEqual([again.status, again.reference, again.approvals[0].status, again.answers.tools], ['in_review', 'HR-0001', 'pending', 'Tableau']);
  assert.equal((await call('lead', 'PUT', `/requests/${sent.id}`, { answers: complete() })).status, 409, 'not while it is being reviewed');
});

test('nobody approves their own request unless they are the only person who can', async () => {
  const sent = await send('hr');
  assert.deepEqual([(await call('hr', 'GET', `/requests/${sent.id}`)).data.can.decide, (await call('hr', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' })).status], [false, 403]);
  await User.updateOne({ _id: people.hr2._id }, { $set: { 'organizationMemberships.0.isActive': false } });
  const own = await call('hr', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' });
  assert.deepEqual([own.status, own.data.approvals[0].ownRequest], [200, true]);
});

test('people see only the requests they should, in their own organization', async () => {
  const sent = await send();
  const draft = (await call('lead', 'POST', '/requests', { answers: { job_title: 'Private draft' } })).data;
  assert.equal((await call('hr', 'GET', `/requests/${draft.id}`)).status, 404, 'drafts are private');
  for (const who of ['staff', 'boss', 'stranger']) {
    assert.equal((await call(who, 'GET', `/requests/${sent.id}`)).status, 404, who);
    assert.equal((await call(who, 'GET', '/requests?scope=mine')).data.total, 0, who);
  }
  assert.equal((await call('staff', 'GET', '/requests?scope=all')).status, 403);
  assert.equal((await call('stranger', 'GET', '/requests?scope=all')).data.total, 0);
  assert.equal((await call('stranger', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' })).status, 404);
  for (const path of ['/form', '/options']) assert.equal((await call('staff', 'GET', path)).status, 403, path);
  assert.equal((await call('staff', 'POST', '/requests', { answers: complete() })).status, 403);
  for (const [method, path] of [['GET', '/form/settings'], ['PUT', '/form/draft'], ['POST', '/form/publish'], ['GET', '/form/versions/1']]) assert.equal((await call('lead', method, path, method === 'GET' ? undefined : {})).status, 403, path);

  const seen = await call('recruiter', 'GET', '/requests?scope=all&search=analyst');
  assert.deepEqual([seen.data.total, seen.data.requests[0].reference], [1, 'HR-0001']);
  assert.equal((await call('recruiter', 'GET', '/requests?scope=all&search=hr-0001')).data.total, 1);
  assert.equal((await call('recruiter', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' })).status, 403);
  assert.equal((await call('recruiter', 'PUT', `/requests/${sent.id}/hr`, { answers: {} })).status, 403);
});

test('HR completes its own part, which the requester never sees', async () => {
  const sent = await send();
  const saved = await call('hr', 'PUT', `/requests/${sent.id}/hr`, { answers: { hr_interview_panel: ['boss', 'director'], hr_assessment: 'Case study' } });
  assert.deepEqual(saved.data.hrAnswers.hr_interview_panel.map((person) => person.name), ['boss person', 'director person']);
  assert.equal((await call('hr', 'PUT', `/requests/${sent.id}/hr`, { answers: { job_title: 'Changed' } })).status, 400);
  const own = await call('lead', 'GET', `/requests/${sent.id}`);
  assert.ok(!own.text.includes('Case study') && !own.text.includes('hr_details_saved') && !own.text.includes('hr_use'));
});

test('hold, resume and cancel need the right person and a reason', async () => {
  const sent = await send();
  const act = (who, name, notes) => call(who, 'POST', `/requests/${sent.id}/${name}`, { notes });
  assert.equal((await act('lead', 'hold', 'x')).status, 403);
  assert.equal((await act('hr', 'hold')).status, 400);
  assert.equal((await act('hr', 'hold', 'Budget freeze')).data.status, 'on_hold');
  assert.equal((await call('hr', 'POST', `/requests/${sent.id}/decision`, { decision: 'approve' })).status, 403);
  assert.equal((await act('hr', 'resume')).data.status, 'in_review');
  assert.equal((await act('lead', 'cancel', 'Not needed')).data.status, 'cancelled');
  assert.equal((await act('hr', 'cancel', 'Again')).status, 409);
});

test('files are private, checked, and only for people who may read the request', async () => {
  await publish((form) => { section(form, 'justification').fields.push({ id: 'org_chart', type: 'file', label: 'Org chart', required: true, validation: { maxFiles: 1 } }); });
  const draft = (await call('lead', 'POST', '/requests', { answers: complete() })).data;
  assert.deepEqual((await call('lead', 'POST', `/requests/${draft.id}/submit`, {})).body.fields, { org_chart: 'Add a file.' });
  const file = (content, type, name = 'chart.pdf') => { const form = new FormData(); form.append('file', new Blob([content], { type }), name); return form; };
  const path = `/requests/${draft.id}/files/org_chart`;
  assert.equal((await call('lead', 'POST', path, file('<script>', 'application/pdf'))).status, 400, 'not really a PDF');
  assert.equal((await call('lead', 'POST', `/requests/${draft.id}/files/job_title`, file('%PDF-1', 'application/pdf'))).status, 404);
  assert.equal((await call('boss', 'POST', path, file('%PDF-1', 'application/pdf'))).status, 404);
  const added = await call('lead', 'POST', path, file('%PDF-1', 'application/pdf'));
  assert.deepEqual(added.data?.files.org_chart, [{ index: 0, originalName: 'chart.pdf', mimeType: 'application/pdf', bytes: 6 }], added.text);
  assert.ok(!added.text.includes('files.example.test'));
  assert.equal((await call('lead', 'POST', path, file('%PDF-2', 'application/pdf'))).status, 400, 'one file only');
  assert.equal((await call('lead', 'POST', `/requests/${draft.id}/submit`, {})).status, 200);
  assert.equal((await call('hr', 'GET', `${path}/0`)).headers.get('cache-control'), 'private, no-store');
  assert.equal((await call('staff', 'GET', `${path}/0`)).status, 404);
  assert.equal((await call('stranger', 'GET', `${path}/0`)).status, 404);
  assert.equal((await call('lead', 'DELETE', `${path}/0`)).status, 403, 'not after sending');
});

test('requests sent at the same moment get different numbers', async () => {
  const drafts = await Promise.all(Array.from({ length: 5 }, () => call('lead', 'POST', '/requests', { answers: complete() })));
  const sent = await Promise.all(drafts.map((draft) => call('lead', 'POST', `/requests/${draft.data.id}/submit`, {})));
  assert.deepEqual(sent.map((item) => item.data?.reference).sort(), ['HR-0001', 'HR-0002', 'HR-0003', 'HR-0004', 'HR-0005'], sent.map((item) => item.text).join('\n').slice(0, 500));
});

test('every kind of question reads and refuses answers correctly', () => {
  const definition = { sections: [{ id: 's', audience: 'requester', fields: [
    { id: 'a', type: 'multi_select', options: ['x', 'y', 'z'], validation: {} }, { id: 'b', type: 'checkbox', required: true, validation: {} },
    { id: 'c', type: 'short_text', validation: { format: 'email' } }, { id: 'd', type: 'currency', range: false, validation: { max: 10 } },
    { id: 'e', type: 'long_text', validation: { minLength: 5, maxLength: 8 } }, { id: 'f', type: 'dropdown', options: ['1'], validation: {} }
  ] }] };
  const check = (answers) => checkAnswers(definition, answers, { complete: true });
  assert.deepEqual(check({ a: ['z', 'x'], b: true, c: 'a@b.test', d: '7.5', e: 'enough', f: '1' }), { values: { a: ['x', 'z'], b: true, c: 'a@b.test', d: 7.5, e: 'enough', f: '1' }, errors: {} });
  assert.deepEqual(Object.keys(check({ a: ['q'], b: false, c: 'nope', d: 11, e: 'abc', f: 1 }).errors), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(Object.keys(check(JSON.parse('{"__proto__":{"b":true},"b":true,"constructor":1}')).errors).length, 1);
  assert.equal(new Set(fieldsOf(defaultDefinition()).map((item) => item.type)).size, 9);
});
