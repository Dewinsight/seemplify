const express = require('express');
const multer = require('multer');
const authMiddleware = require('../middleware/authMiddleware');
const { requireOrganization } = require('../middleware/organizationMiddleware');
const { createSessionLimiter } = require('../middleware/requestLimits');
const { requireCredits, deductCredits } = require('../middleware/creditsMiddleware');
const Organization = require('../models/Organization');
const files = require('../services/onboardingFormFiles');
const forms = require('../services/hiringFormService');
const service = require('../services/hiringRequestService');
const { defaultDefinition } = require('../services/hiringFormDefinition');
const { recruiterView } = require('../services/recruitingAccess');
const { hiringAccess } = require('../services/hiringAccess');
const { organizationOf } = require('../services/transitionAccess');

// Hiring needs, mounted at /api/hiring:
//   GET    /access                              what the signed-in person may do
//   GET    /form                                the published form
//   GET    /options                             employees and departments to choose from
//   GET    /form/settings                       draft, versions and history of the form
//   GET    /form/versions/:version
//   PUT    /form/draft                          save changes without publishing them
//   POST   /form/draft/default                  start again from the default form
//   DELETE /form/draft
//   POST   /form/publish
//   GET    /requests   POST /requests
//   GET    /requests/:id   PUT   DELETE         answers, while the requester may edit
//   POST   /requests/:id/submit
//   POST   /requests/:id/decision               approve, reject or return
//   POST   /requests/:id/cancel|hold|resume|fill
//   PUT    /requests/:id/hr                     the part only HR fills in
//   POST   /requests/:id/files/:fieldId   GET|DELETE /requests/:id/files/:fieldId/:index
//   GET    /requests/:id/job   POST /requests/:id/job
const router = express.Router();
router.use(createSessionLimiter(), authMiddleware, requireOrganization);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });

const answer = (handler) => async (req, res) => {
  try {
    const access = await hiringAccess(req);
    if (!access.user) throw refuse(401, 'Sign in again.');
    const organization = await Organization.findById(organizationOf(req)).select('name idpOrganizationId');
    if (!organization) throw refuse(404, 'Organization not found');
    const result = await handler({ req, res, access, organization, organizationId: organization._id });
    if (!res.headersSent) res.status(result?.httpStatus || 200).json(result?.httpStatus ? result.body : { data: result ?? null });
  } catch (error) {
    const status = error.statusCode || (['ValidationError', 'CastError'].includes(error.name) ? 400 : 500);
    if (status >= 500) console.error('Hiring request failed:', error);
    res.status(status).json({ msg: error.statusCode ? error.message : 'Something went wrong. Please try again.', code: error.code, fields: error.details });
  }
};
const only = (permission, message) => (handler) => answer((context) => {
  if (!context.access[permission]) throw refuse(403, message, 'HIRING_ACCESS_REQUIRED');
  return handler(context);
});
const asFormManager = only('canManageForm', 'Only people who manage the hiring form can do this.');
const asRequester = only('canRequest', 'Your role cannot request a hire. Ask your line manager or HR.');
/** Loads the request, or answers 404 when this person may not see it. */
const onRequest = (handler) => answer(async (context) => handler({ ...context, request: await service.find({ ...context, id: context.req.params.id }) }));
const shown = async (request, context) => service.describe(request, context);

router.get('/access', answer(async ({ access, organizationId }) => {
  const { canRequest, canView, canReview, canManageForm, canCreateJobs } = access;
  return { canRequest, canView, canReview, canManageForm, canCreateJobs, recruiter: recruiterView(access.user, organizationId) };
}));

const formView = (form) => form && { version: form.version, revision: form.revision, status: form.status, sections: form.sections, approvalSteps: form.approvalSteps, note: form.note, publishedAt: form.publishedAt, updatedAt: form.updatedAt, updatedBy: form.updatedBy?.name, publishedBy: form.publishedBy?.name };

router.get('/form', asRequester(async ({ organizationId }) => {
  const form = await forms.currentForm(organizationId);
  // Which HR questions exist, and who is named to decide, is not the requester's business.
  return { version: form.version, sections: form.sections.filter((section) => section.audience !== 'hr'), approvalSteps: form.approvalSteps.map(({ id, name }) => ({ id, name })) };
}));

router.get('/options', answer(async ({ access, organization }) => {
  if (!access.canRequest && !access.canReview && !access.canManageForm) throw refuse(403, 'You cannot use this list.', 'HIRING_ACCESS_REQUIRED');
  const { employees, departments } = await service.directory(organization);
  const me = employees.find((person) => person.idpSubject && person.idpSubject === access.user.idpSubject);
  return {
    employees: employees.map((person) => ({ id: String(person.userId), name: person.name, designation: person.designation || '', departmentName: person.departmentName || '' })),
    departments: [...departments.values()],
    me: me ? { id: String(me.userId), name: me.name, departmentId: me.departmentId || '', departmentName: me.departmentName || '' } : null
  };
}));

router.get('/form/settings', asFormManager(async ({ organizationId }) => {
  const { published, draft, versions, events, usedFieldIds } = await forms.settings(organizationId);
  return {
    published: formView(published), draft: formView(draft), usedFieldIds,
    versions: versions.map((item) => ({ version: item.version, current: item.version === published.version, note: item.note, publishedAt: item.publishedAt, publishedBy: item.publishedBy?.name })),
    events: events.map((event) => ({ action: event.action, version: event.version, changes: event.changes, note: event.note, actorName: event.actor?.name, at: event.createdAt }))
  };
}));
router.get('/form/default', asFormManager(async () => defaultDefinition()));
router.get('/form/versions/:version', asFormManager(async ({ req, organizationId }) => {
  const form = await forms.versionOf(organizationId, req.params.version);
  if (!form) throw refuse(404, 'This version was not found.');
  return formView(form);
}));
router.put('/form/draft', asFormManager(async ({ req, organizationId, access }) => formView(await forms.saveDraft({ organizationId, access, input: req.body, revision: req.body?.revision }))));
router.post('/form/draft/default', asFormManager(async ({ req, organizationId, access }) => formView(await forms.restoreDefault({ organizationId, access, revision: req.body?.revision }))));
router.delete('/form/draft', asFormManager(async ({ organizationId, access }) => { await forms.discardDraft({ organizationId, access }); return null; }));
router.post('/form/publish', asFormManager(async ({ req, organization, organizationId, access }) => {
  const { people } = await service.directory(organization);
  return formView(await forms.publish({ organizationId, access, people, revision: req.body?.revision, note: req.body?.note }));
}));

router.get('/requests', answer(({ req, organizationId, access }) => service.list({ organizationId, access, scope: req.query.scope, status: req.query.status, search: req.query.search, page: req.query.page })));
router.post('/requests', asRequester(async (context) => {
  const { answers, formVersion } = context.req.body || {};
  return { httpStatus: 201, body: { data: await shown(await service.saveDraft({ ...context, answers, formVersion }), context) } };
}));
router.get('/requests/:id', onRequest((context) => shown(context.request, context)));

const asOwner = (handler) => onRequest((context) => {
  if (String(context.request.requestedBy) !== String(context.access.user._id)) throw refuse(403, 'Only the person who asked can change these answers.', 'NOT_ALLOWED');
  if (!context.access.canRequest) throw refuse(403, 'Your role cannot request a hire. Ask your line manager or HR.', 'HIRING_ACCESS_REQUIRED');
  return handler(context);
});
router.put('/requests/:id', asOwner(async (context) => shown(await service.saveDraft({ ...context, answers: context.req.body?.answers, formVersion: context.req.body?.formVersion }), context)));
router.delete('/requests/:id', asOwner(async (context) => { await service.remove(context); return null; }));
router.post('/requests/:id/submit', asOwner(async (context) => shown(await service.submit({ ...context, formVersion: context.req.body?.formVersion }), context)));

router.post('/requests/:id/decision', onRequest(async (context) => {
  const { decision, notes } = context.req.body || {};
  if (!['approve', 'reject', 'return'].includes(decision)) throw refuse(400, 'Choose approve, reject or return.');
  return shown(await service.decide({ ...context, decision, notes }), context);
}));
for (const name of Object.keys(service.MOVES)) {
  router.post(`/requests/:id/${name}`, onRequest(async (context) => shown(await service.move({ ...context, name, notes: context.req.body?.notes }), context)));
}
router.put('/requests/:id/hr', onRequest(async (context) => shown(await service.saveHrAnswers({ ...context, answers: context.req.body?.answers }), context)));

const takeFile = (req, res, next) => upload.single('file')(req, res, (error) => (error
  ? res.status(400).json({ msg: error.code === 'LIMIT_FILE_SIZE' ? 'Files can be up to 10 MB.' : 'This file could not be uploaded.' }) : next()));
router.post('/requests/:id/files/:fieldId', takeFile, asOwner(async (context) => shown(await service.addFile({ ...context, fieldId: context.req.params.fieldId, file: context.req.file }), context)));
router.delete('/requests/:id/files/:fieldId/:index', asOwner(async (context) => shown(await service.removeFile({ ...context, fieldId: context.req.params.fieldId, index: Number(context.req.params.index) }), context)));
router.get('/requests/:id/files/:fieldId/:index', onRequest(({ req, res, request }) => files.send(service.filesOf(request, req.params.fieldId)[Number(req.params.index)], res)));

router.get('/requests/:id/job', onRequest(async ({ request, access }) => {
  if (!access.canCreateJobs) throw refuse(403, 'You need permission to manage jobs.', 'NOT_ALLOWED');
  if (request.status !== 'approved') throw refuse(409, 'Only an approved request can become a job.', 'NOT_APPROVED');
  return service.jobFrom(request, await service.formFor(request));
}));
router.post('/requests/:id/job', requireCredits('createJob', 'job'), deductCredits, onRequest(async (context) => {
  const { request, job } = await service.openJob({ ...context, details: context.req.body || {} });
  // Required here so that reading hiring requests does not load the job tooling.
  await require('../controllers/jobController').announceNewJob(job, context.access.user._id);
  return { httpStatus: 201, body: { data: await shown(request, context), job: { _id: job._id, title: job.title } } };
}));

module.exports = router;
