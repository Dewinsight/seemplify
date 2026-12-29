// Requests to hire, from the first draft to a filled role. Every change checks
// the state and revision it started from, so two people cannot decide twice.
const mongoose = require('mongoose');
const Department = require('../models/Department');
const { HiringForm } = require('../models/HiringForm');
const HiringRequest = require('../models/HiringRequest');
const Job = require('../models/Job');
const Notification = require('../models/Notification');
const User = require('../models/User');
const emailService = require('./emailService');
const files = require('./onboardingFormFiles');
const { listEmployees } = require('./employeeRecordsClient');
const { LIMITS, carryOver, checkAnswers, fieldsOf } = require('./hiringFormDefinition');
const { currentForm } = require('./hiringFormService');
const { usersWithPermission } = require('./transitionAccess');
const { escapeHtml } = require('../utils/emailHtmlSanitizer');

const refuse = (statusCode, message, code, details) => Object.assign(new Error(message), { statusCode, code, details });
const EDITABLE = ['draft', 'changes_requested'];
const OPEN = ['in_review', 'changes_requested', 'approved', 'on_hold', 'job_open'];
const day = (value) => new Date(value).toISOString().slice(0, 10);
const reference = (request) => (request.number ? `HR-${String(request.number).padStart(4, '0')}` : '');
const isRequester = (request, access) => String(request.requestedBy) === String(access.user._id);
const isNamed = (step, access) => Boolean(access.user.idpSubject) && step.people.some((person) => person.subject === access.user.idpSubject);
const pendingStep = (request) => request.approvals.find((step) => step.status === 'pending');

/** Current employees and departments, as Identity has them today. */
async function directory(organization) {
  const { employees = [], departments = [] } = await listEmployees(organization);
  return {
    employees,
    people: new Map(employees.map((person) => [String(person.userId), { id: String(person.userId), name: person.name }])),
    departments: new Map(departments.map((department) => [String(department.id), { id: String(department.id), name: department.name }])),
    contact: (person) => ({ id: String(person.userId), subject: person.idpSubject, name: person.name, email: person.email })
  };
}
const employeeOf = (book, access) => book.employees.find((person) => person.idpSubject && person.idpSubject === access.user.idpSubject);

// ---------------------------------------------------------------- who decides

/** Turns the form's approval steps into the people who will decide this request. */
function planApprovals({ form, book, access }) {
  const me = employeeOf(book, access);
  const byId = new Map(book.employees.map((person) => [String(person.userId), person]));
  const steps = form.approvalSteps.map((step) => {
    const planned = { stepId: step.id, name: step.name, approver: step.approver, people: [], status: 'waiting' };
    if (step.approver === 'line_manager') {
      const manager = me?.managerId && byId.get(String(me.managerId));
      if (!manager || manager === me) return { ...planned, status: 'skipped', notes: `No line manager is recorded for ${access.name}.` };
      planned.people = [book.contact(manager)];
    }
    if (step.approver === 'people') {
      planned.people = step.people.map((id) => byId.get(String(id))).filter((person) => person && person !== me).map(book.contact);
      if (!planned.people.length) Object.assign(planned, { approver: 'reviewers', notes: 'Nobody named for this step can decide this request, so HR decides.' });
    }
    return planned;
  });
  // Skipping every step must never approve a request.
  if (steps.every((step) => step.status === 'skipped')) steps.push({ stepId: 'hr_fallback', name: 'HR', approver: 'reviewers', people: [], status: 'waiting' });
  steps.find((step) => step.status === 'waiting').status = 'pending';
  return steps;
}

/** Nobody decides their own request, unless no one else in the company can. */
async function decisionRight(request, access) {
  const step = request.status === 'in_review' && pendingStep(request);
  if (!step || !(step.approver === 'reviewers' ? access.canReview : isNamed(step, access))) return null;
  if (!isRequester(request, access)) return { step, ownRequest: false };
  if (step.approver !== 'reviewers') return null;
  const reviewers = await usersWithPermission(request.organization, 'review_hiring_requests');
  return reviewers.length === 1 ? { step, ownRequest: true } : null;
}

const mayRead = (request, access) => isRequester(request, access) || (request.status !== 'draft'
  && (access.canView || request.approvals.some((step) => step.status !== 'waiting' && isNamed(step, access))));

// -------------------------------------------------------------- notifications

/** In the app and by email. A failed message never undoes what happened. */
async function notify(request, organization, { people = [], users = [], title, message }) {
  try {
    const subjects = people.map((person) => person.subject).filter(Boolean);
    const found = subjects.length ? await User.find({ idpSubject: { $in: subjects } }).select('email') : [];
    const recipients = new Map([...users, ...found].map((user) => [String(user._id), user]));
    const actionUrl = `/hiring/${request._id}`;
    if (recipients.size) {
      await Notification.insertMany([...recipients.keys()].map((user) => ({
        user, type: 'hiring_request', title: title.slice(0, 200), message: message.slice(0, 500), actionUrl, actionText: 'Open',
        data: { organizationId: request.organization, hiringRequestId: request._id }
      })));
    }
    const link = `${String(process.env.FRONTEND_URL || '').replace(/\/$/, '')}${actionUrl}`;
    const addresses = new Set([...people, ...recipients.values()].map((person) => person.email).filter(Boolean));
    const sent = await Promise.allSettled([...addresses].map((to) => emailService.sendEmail({
      to, subject: title, organizationName: organization.name,
      text: `${message}\n\nOpen the request: ${link}`,
      html: `<p>${escapeHtml(message)}</p><p><a href="${escapeHtml(link)}">Open the request</a></p>`
    })));
    if (sent.some((result) => result.status === 'rejected')) console.warn('Some hiring request emails were not sent.');
  } catch (error) {
    console.error('Hiring request notification failed:', error.message);
  }
}
async function askNextApprover(request, organization) {
  const step = pendingStep(request);
  if (!step) return;
  const users = step.approver === 'reviewers' ? (await usersWithPermission(request.organization, 'review_hiring_requests')).filter((user) => String(user._id) !== String(request.requestedBy)) : [];
  await notify(request, organization, { people: step.people, users, title: `Hiring request to review: ${request.title}`, message: `${request.requester.name} asked to hire for ${request.title}. Your decision is needed (${step.name}).` });
}
const tellRequester = async (request, organization, title, message) => notify(request, organization, { users: [await User.findById(request.requestedBy).select('email')].filter(Boolean), title, message });

// --------------------------------------------------------------------- saving

const entry = (access, action, extra = {}) => ({ action, actor: access.user._id, actorName: access.name, at: new Date(), ...extra });

/** Saves only if nobody changed the request since it was read. */
async function change(request, from, { set = {}, unset, history }) {
  const updated = await HiringRequest.findOneAndUpdate(
    { _id: request._id, organization: request.organization, revision: request.revision, status: { $in: from } },
    { $set: set, ...(unset && { $unset: unset }), $inc: { revision: 1 }, ...(history && { $push: { history } }) },
    { new: true, runValidators: true }
  ).select('+files');
  if (!updated) throw refuse(409, 'This request just changed. Reload the page and try again.', 'HIRING_REQUEST_CHANGED');
  return updated;
}

const formFor = (request) => HiringForm.findOne({ _id: request.form, organization: request.organization });
const invalid = (errors) => refuse(400, 'Check the highlighted answers.', 'HIRING_ANSWERS_INVALID', errors);
const summary = (values) => ({ title: values.job_title || '', departmentName: values.department?.name || '', openings: values.openings || 1, priority: typeof values.priority === 'string' ? values.priority : '' });

async function saveDraft({ request, organization, access, answers, formVersion }) {
  // A returned request keeps the form it was filled in on. A draft always uses the published one.
  const form = request?.status === 'changes_requested' ? await formFor(request) : await currentForm(organization._id);
  if (formVersion !== undefined && Number(formVersion) !== form.version) throw refuse(409, 'HR changed this form while you were filling it in. Reload the page: answers that still fit are kept.', 'HIRING_FORM_CHANGED');
  const { values, errors } = checkAnswers(form, answers, { ...await directory(organization) });
  // Dates that have passed or half-typed answers must not stop someone saving; sending checks them again.
  if (Object.keys(errors).length) throw invalid(errors);
  const set = { form: form._id, formVersion: form.version, answers: values, ...summary(values) };
  if (request) return change(request, EDITABLE, { set });
  return HiringRequest.create({
    organization: organization._id, requestedBy: access.user._id, requester: { subject: access.user.idpSubject, name: access.name, email: access.user.email },
    ...set, history: [entry(access, 'created')]
  });
}

async function submit({ request, organization, access, formVersion }) {
  if (!EDITABLE.includes(request.status)) throw refuse(409, 'This request has already been sent.', 'HIRING_REQUEST_CHANGED');
  const form = request.status === 'changes_requested' ? await formFor(request) : await currentForm(organization._id);
  if (request.formVersion !== form.version || (formVersion !== undefined && Number(formVersion) !== form.version)) throw refuse(409, 'HR changed this form while you were filling it in. Reload the page: answers that still fit are kept.', 'HIRING_FORM_CHANGED');
  const book = await directory(organization);
  const { values, errors } = checkAnswers(form, request.answers, { complete: true, files: request.files, ...book });
  if (Object.keys(errors).length) throw invalid(errors);

  const me = employeeOf(book, access);
  const now = new Date();
  const again = request.status === 'changes_requested';
  const hrDate = fieldsOf(form, 'hr').some((item) => item.id === 'hr_date_received' && item.type === 'date');
  const set = {
    status: 'in_review', answers: values, ...summary(values), submittedAt: now, approvals: planApprovals({ form, book, access }),
    requester: { id: me ? String(me.userId) : '', subject: access.user.idpSubject, name: me?.name || access.name, email: access.user.email },
    ...(hrDate && !request.hrAnswers?.hr_date_received && { hrAnswers: { ...request.hrAnswers, hr_date_received: day(now) } })
  };
  let sent;
  for (let attempt = 0; !sent; attempt += 1) {
    if (!request.number) set.number = ((await HiringRequest.findOne({ organization: organization._id, number: { $exists: true } }).sort({ number: -1 }).select('number').lean())?.number || 0) + 1;
    try {
      sent = await change(request, EDITABLE, { set, history: entry(access, again ? 'sent_again' : 'sent') });
    } catch (error) { if (error.code !== 11000 || attempt >= 8) throw error; }
  }
  await askNextApprover(sent, organization);
  return sent;
}

// ------------------------------------------------------------------ decisions

async function decide({ request, organization, access, decision, notes }) {
  const right = await decisionRight(request, access);
  if (!right) throw refuse(403, isRequester(request, access) ? 'Someone else has to decide your request.' : 'This request is not waiting for your decision.', 'NOT_YOUR_DECISION');
  const reason = String(notes || '').trim().slice(0, 2000);
  if (decision !== 'approve' && !reason) throw refuse(400, decision === 'reject' ? 'Say why you are rejecting this request.' : 'Say what needs to change.', 'REASON_REQUIRED');

  const approvals = request.approvals.map((step) => step.toObject());
  const at = approvals.findIndex((step) => step.stepId === right.step.stepId);
  Object.assign(approvals[at], {
    status: { approve: 'approved', reject: 'rejected', return: 'returned' }[decision],
    decidedBy: access.user._id, decidedByName: access.name, decidedAt: new Date(), ownRequest: right.ownRequest, notes: reason
  });
  let status = { approve: 'approved', reject: 'rejected', return: 'changes_requested' }[decision];
  const next = decision === 'approve' && approvals.find((step) => step.status === 'waiting');
  if (next) { next.status = 'pending'; status = 'in_review'; }

  const action = { approve: 'step_approved', reject: 'rejected', return: 'returned' }[decision];
  const updated = await change(request, ['in_review'], {
    set: { approvals, status, ...(status === 'rejected' && { closedAt: new Date() }) },
    history: entry(access, action, { detail: right.step.name, notes: reason })
  });
  if (next) await askNextApprover(updated, organization);
  else if (!right.ownRequest) {
    const words = { approved: ['approved', 'HR can now open the job.'], rejected: ['not approved', `Reason: ${reason}`], changes_requested: ['returned to you', `What to change: ${reason}`] }[status];
    await tellRequester(updated, organization, `Hiring request ${words[0]}: ${updated.title}`, `Your request to hire for ${updated.title} was ${words[0]}. ${words[1]}`);
  }
  return updated;
}

/** What may be done to a request after it was sent, besides deciding it. */
const MOVES = {
  cancel: { from: OPEN, needsReason: true, action: 'cancelled', word: 'cancelled', to: () => ({ status: 'cancelled', closedAt: new Date() }) },
  hold: { from: ['in_review', 'approved', 'job_open'], needsReason: true, action: 'put_on_hold', word: 'put on hold', to: (request) => ({ status: 'on_hold', heldFrom: request.status }) },
  resume: { from: ['on_hold'], action: 'resumed', word: 'resumed', to: (request) => ({ status: request.heldFrom }) },
  fill: { from: ['approved', 'job_open'], action: 'filled', word: 'marked as filled', to: () => ({ status: 'filled', closedAt: new Date() }) }
};
const mayMove = (request, access, name) => MOVES[name].from.includes(request.status)
  && (access.canReview || (name === 'cancel' && isRequester(request, access) && ['in_review', 'changes_requested'].includes(request.status)));

async function move({ request, organization, access, name, notes }) {
  const step = MOVES[name];
  if (!mayMove(request, access, name)) throw refuse(step.from.includes(request.status) ? 403 : 409, step.from.includes(request.status) ? 'Only HR can do this.' : 'This cannot be done at this stage.', 'NOT_ALLOWED');
  const reason = String(notes || '').trim().slice(0, 2000);
  if (step.needsReason && !reason) throw refuse(400, 'Give a reason.', 'REASON_REQUIRED');
  const updated = await change(request, step.from, { set: step.to(request), history: entry(access, step.action, { notes: reason }) });
  if (!isRequester(request, access)) await tellRequester(updated, organization, `Hiring request ${step.word}: ${updated.title}`, `Your request to hire for ${updated.title} was ${step.word}.${reason ? ` ${reason}` : ''}`);
  return updated;
}

async function saveHrAnswers({ request, organization, access, answers }) {
  if (!access.canReview) throw refuse(403, 'Only HR can fill in this part.', 'NOT_ALLOWED');
  const { values, errors } = checkAnswers(await formFor(request), answers, { audience: 'hr', ...await directory(organization) });
  if (Object.keys(errors).length) throw invalid(errors);
  return change(request, [...OPEN, 'filled'], { set: { hrAnswers: values }, history: entry(access, 'hr_details_saved') });
}

// ---------------------------------------------------------------------- files

async function fileField(request, access, fieldId) {
  if (!isRequester(request, access) || !EDITABLE.includes(request.status)) throw refuse(403, 'You cannot change files on this request.', 'NOT_ALLOWED');
  const form = request.status === 'draft' ? await currentForm(request.organization) : await formFor(request);
  const item = fieldsOf(form, 'requester').find((candidate) => candidate.id === fieldId && candidate.type === 'file');
  if (!item) throw refuse(404, 'This question is not on the form.');
  return item;
}
const filesOf = (request, fieldId) => (request.files && Object.hasOwn(request.files, fieldId) ? request.files[fieldId] : []);

async function addFile({ request, access, fieldId, file }) {
  const item = await fileField(request, access, fieldId);
  if (!file) throw refuse(400, 'Choose a file.');
  const kept = filesOf(request, fieldId);
  const most = item.validation.maxFiles || LIMITS.files;
  if (kept.length >= most) throw refuse(400, `You can add up to ${most} file${most === 1 ? '' : 's'} here.`);
  const stored = await files.store(file, item, 'hiring/requests');
  return change(request, EDITABLE, { set: { [`files.${fieldId}`]: [...kept, stored] } });
}
async function removeFile({ request, access, fieldId, index }) {
  await fileField(request, access, fieldId);
  const kept = filesOf(request, fieldId);
  if (!kept[index]) throw refuse(404, 'File not found');
  return change(request, EDITABLE, { set: { [`files.${fieldId}`]: kept.filter((_file, at) => at !== index) } });
}

// ------------------------------------------------------------------- the job

const PRIORITIES = { urgent: 'urgent', high: 'high', normal: 'medium', medium: 'medium', low: 'low' };
const joined = (parts) => parts.filter(([, value]) => value).map(([heading, value]) => (heading ? `${heading}\n${value}` : value)).join('\n\n');

/** The job an approved request becomes. Nothing already answered is asked again. */
function jobFrom(request, form) {
  const answers = request.answers || {};
  const pay = fieldsOf(form).find((item) => item.id === 'compensation' && item.type === 'currency');
  const amount = pay && answers.compensation;
  const string = (id) => (typeof answers[id] === 'string' ? answers[id] : '');
  return {
    title: answers.job_title, departmentName: answers.department?.name, type: answers.employment_type, openings: answers.openings,
    priority: PRIORITIES[string('priority').toLowerCase()] || 'medium',
    startDate: string('start_date') || undefined,
    // The business justification is internal, so it is never copied to the job.
    description: `${answers.job_title} in ${answers.department?.name}.`,
    requirements: joined([['', string('must_have')], ['Nice to have', string('nice_to_have')]]),
    responsibilities: string('key_outputs'),
    skills: string('tools').replace(/\s*\n\s*/g, ', '), benefits: string('other_benefits'),
    ...(amount && { salary: { min: amount.min ?? amount, max: amount.max ?? amount, currency: pay.currency, period: pay.period } })
  };
}

async function departmentFor(organization, name, userId) {
  const query = { organization: organization._id, name };
  const found = await Department.findOne(query).collation({ locale: 'en', strength: 2 });
  if (found) { if (!found.isActive) { found.isActive = true; await found.save(); } return found; }
  try { return await Department.create({ ...query, createdBy: userId }); } catch (error) {
    if (error.code === 11000) return Department.findOne(query);
    throw error;
  }
}

async function openJob({ request, organization, access, details = {} }) {
  if (!access.canCreateJobs) throw refuse(403, 'You need permission to manage jobs.', 'NOT_ALLOWED');
  if (request.status !== 'approved') throw refuse(409, request.job ? 'This request already has a job.' : 'Only an approved request can become a job.', 'NOT_APPROVED');
  const base = jobFrom(request, await formFor(request));
  const from = (key, max = 10000) => String(details[key] ?? base[key] ?? '').trim().slice(0, max);
  const data = { ...base, ...Object.fromEntries(['location', 'level', 'experience', 'education'].map((key) => [key, from(key, 200)])), ...Object.fromEntries(['description', 'requirements', 'responsibilities'].map((key) => [key, from(key)])) };
  const errors = {};
  for (const key of ['location', 'level', 'experience', 'education', 'description', 'requirements', 'responsibilities']) if (!data[key]) errors[key] = 'This is required.';
  if (Object.keys(errors).length) throw invalid(errors);
  if (details.includePay !== true) delete data.salary;
  const { departmentName, ...fields } = data;
  let job;
  try {
    job = await Job.create({
      ...fields, department: (await departmentFor(organization, departmentName, access.user._id))._id, organization: organization._id,
      status: 'draft', remote: details.remote === true, createdBy: access.user._id, hiringRequest: request._id, uploadMetadata: { source: 'manual' }
    });
  } catch (error) {
    // The job was made by an earlier try that stopped before this request was updated.
    job = error.code === 11000 && await Job.findOne({ hiringRequest: request._id, organization: organization._id });
    if (!job) throw error;
  }
  const updated = await change(request, ['approved'], { set: { status: 'job_open', job: job._id }, history: entry(access, 'job_created', { detail: job.title }) });
  if (!isRequester(request, access)) await tellRequester(updated, organization, `Recruitment started: ${updated.title}`, `HR opened a job for ${updated.title}. You can follow it on your request.`);
  return { request: updated, job };
}

async function jobProgress(request) {
  if (!request.job) return null;
  const [job] = await Job.aggregate([
    { $match: { _id: request.job, organization: request.organization } },
    { $project: { title: 1, status: 1, openings: 1, applicants: { $size: { $ifNull: ['$applicants', []] } }, hired: { $size: { $filter: { input: { $ifNull: ['$applicants', []] }, cond: { $eq: ['$$this.status', 'hired'] } } } } } }
  ]);
  return job ? { id: job._id, title: job.title, status: job.status, openings: job.openings, applicants: job.applicants, hired: job.hired } : null;
}

// -------------------------------------------------------------------- reading

async function describe(request, { access }) {
  const mine = isRequester(request, access);
  const canEdit = mine && EDITABLE.includes(request.status);
  const stored = await formFor(request);
  const form = request.status === 'draft' ? await currentForm(request.organization) : stored;
  const right = await decisionRight(request, access);
  const automatic = request.submittedAt ? { requested_by: { id: request.requester.id, name: request.requester.name }, requested_on: day(request.submittedAt) } : {};
  const shownFiles = {};
  for (const item of fieldsOf(form)) if (item.type === 'file') shownFiles[item.id] = filesOf(request, item.id).map(files.publicFile);
  const can = {
    edit: canEdit, remove: mine && request.status === 'draft', decide: Boolean(right), decideOwn: Boolean(right?.ownRequest),
    editHr: access.canReview && [...OPEN, 'filled'].includes(request.status), createJob: access.canCreateJobs && request.status === 'approved',
    openJob: access.canCreateJobs,
    ...Object.fromEntries(Object.keys(MOVES).map((name) => [name, mayMove(request, access, name)]))
  };
  return {
    id: request._id, reference: reference(request), status: request.status, heldFrom: request.heldFrom, title: request.title, departmentName: request.departmentName,
    openings: request.openings, priority: request.priority, revision: request.revision, createdAt: request.createdAt, submittedAt: request.submittedAt, closedAt: request.closedAt,
    requester: { name: request.requester.name, email: request.requester.email }, isMine: mine,
    form: { version: form.version, sections: form.sections.filter((section) => section.audience !== 'hr' || access.canView) },
    formUpdated: form.version !== request.formVersion,
    answers: { ...(form.version === request.formVersion ? request.answers : carryOver(form, request.answers)), ...automatic },
    ...(access.canView && { hrAnswers: request.hrAnswers || {} }),
    files: shownFiles,
    approvals: request.approvals.map((step) => ({
      stepId: step.stepId, name: step.name, approver: step.approver, people: step.people.map((person) => person.name), status: step.status,
      decidedByName: step.decidedByName, decidedAt: step.decidedAt, ownRequest: step.ownRequest, notes: step.notes
    })),
    history: request.history.filter((item) => access.canView || item.action !== 'hr_details_saved').map(({ action, detail, notes, actorName, at }) => ({ action, detail, notes, actorName, at })).reverse(),
    job: await jobProgress(request), can
  };
}

const scopes = (access) => {
  const waiting = [...(access.canReview ? [{ approver: 'reviewers' }] : []), ...(access.user.idpSubject ? [{ 'people.subject': access.user.idpSubject }] : [])];
  return {
    mine: { requestedBy: access.user._id },
    review: waiting.length ? { status: 'in_review', approvals: { $elemMatch: { status: 'pending', $or: waiting } } } : null,
    all: access.canView ? { status: { $ne: 'draft' } } : null
  };
};

const PAGE = 50;
async function list({ organizationId, access, scope = 'mine', status, search, page = 1 }) {
  const available = scopes(access);
  if (!Object.hasOwn(available, scope) || !available[scope]) throw refuse(403, 'Only HR can see every hiring request.', 'NOT_ALLOWED');
  const and = [available[scope]];
  if (HiringRequest.STATUSES.includes(status)) and.push({ status });
  const words = String(search || '').trim().slice(0, 100);
  if (words) {
    const like = new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const number = /^(?:hr-?)?0*(\d{1,9})$/i.exec(words);
    and.push({ $or: [{ title: like }, { departmentName: like }, { 'requester.name': like }, ...(number ? [{ number: Number(number[1]) }] : [])] });
  }
  const query = { organization: organizationId, $and: and };
  const current = Math.max(1, Number.parseInt(page, 10) || 1);
  const [rows, total, ...counts] = await Promise.all([
    HiringRequest.find(query).select('number status title departmentName openings priority requester.name submittedAt createdAt updatedAt approvals.name approvals.status').sort({ createdAt: -1 }).skip((current - 1) * PAGE).limit(PAGE).lean(),
    HiringRequest.countDocuments(query),
    ...['mine', 'review', 'all'].map((name) => (available[name] ? HiringRequest.countDocuments({ organization: organizationId, ...available[name] }) : null))
  ]);
  return {
    requests: rows.map((row) => ({
      id: row._id, reference: reference(row), status: row.status, title: row.title, departmentName: row.departmentName, openings: row.openings, priority: row.priority,
      requesterName: row.requester?.name, submittedAt: row.submittedAt, createdAt: row.createdAt, waitingFor: row.approvals?.find((step) => step.status === 'pending')?.name || ''
    })),
    total, page: current, pageSize: PAGE, counts: { mine: counts[0], review: counts[1], all: counts[2] }
  };
}

async function find({ organizationId, access, id }) {
  const request = mongoose.isValidObjectId(id) && await HiringRequest.findOne({ _id: id, organization: organizationId }).select('+files');
  if (!request || !mayRead(request, access)) throw refuse(404, 'This hiring request was not found.');
  return request;
}

async function remove({ request, access }) {
  if (!isRequester(request, access) || request.status !== 'draft') throw refuse(403, 'Only your own drafts can be deleted.', 'NOT_ALLOWED');
  await HiringRequest.deleteOne({ _id: request._id, status: 'draft' });
}

module.exports = { MOVES, addFile, decide, describe, directory, filesOf, find, jobFrom, list, move, openJob, remove, removeFile, saveDraft, saveHrAnswers, submit, formFor };
