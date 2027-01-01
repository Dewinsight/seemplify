const express = require('express');
const mongoose = require('mongoose');
const authMiddleware = require('../middleware/authMiddleware');
const { requireOrganization } = require('../middleware/organizationMiddleware');
const { createSessionLimiter } = require('../middleware/requestLimits');
const Candidate = require('../models/Candidate');
const CandidateOnboarding = require('../models/CandidateOnboarding');
const Organization = require('../models/Organization');
const OnboardingWorkflowItem = require('../models/OnboardingWorkflowItem');
const service = require('../services/employeeTransitionService');
const { resendInvitation } = require('../services/candidateTransitionStartService');
const { listNewHires } = require('../services/newHireService');
const { recordOffer } = require('../services/offerService');
const { organizationOf, requireTransitionManager, requireTransitionRequester, transitionAccess } = require('../services/transitionAccess');

// People Transitions for employees and new hires, mounted ahead of the older
// /api/people-transitions routes:
//   GET   /access                          what the signed-in person may do
//   GET   /employees                       who a change can be requested for
//   GET   /employees/:id/pay               current salary, for people with pay access
//   GET   /new-hires                       accepted offers waiting for onboarding
//   POST  /candidates/:id/offer            record an offer as sent, accepted or declined
//   POST  /:id/invitation                  send a new-hire invitation again
//   GET   /employee-changes                exits, retirements, promotions, transfers
//   POST  /employee-changes                ask for one
//   GET   /employee-changes/:id
//   POST  /employee-changes/:id/decision   approve or reject
//   PUT   /employee-changes/:id/assets     asset clearance
//   POST  /employee-changes/:id/retry
//   POST  /employee-changes/:id/cancel
const router = express.Router();
router.use(createSessionLimiter(), authMiddleware, requireOrganization);

const answer = (handler) => async (req, res) => {
  try {
    const access = await transitionAccess(req);
    // The audit trail names who acted; the session only carries their id.
    req.user.email = req.user.email || access.user.email;
    const organization = await Organization.findById(organizationOf(req));
    if (!organization) return res.status(404).json({ msg: 'Organization not found' });
    const { status = 200, ...body } = await handler({ req, access, organization });
    return res.status(status).json(body);
  } catch (error) {
    const status = error.statusCode || (error.name === 'ValidationError' ? 400 : 500);
    if (status >= 500) console.error('People transition request failed:', error);
    return res.status(status).json({
      msg: error.statusCode ? error.message : 'Something went wrong. Please try again.',
      code: error.code, transitionId: error.transitionId
    });
  }
};
const notFound = (message) => Object.assign(new Error(message), { statusCode: 404 });
const validId = (id) => mongoose.isValidObjectId(id);

/** HR sees every change; a line manager the ones they asked for, or have a task in. */
async function findChange({ req, access, organization }) {
  const transition = validId(req.params.id) && await CandidateOnboarding.findOne({
    _id: req.params.id,
    organization: organization._id,
    'decision.status': { $exists: true },
  }).select('+salaryChange');
  const mayRead = transition && (access.canManage || String(transition.startedBy) === String(access.user._id)
    || await OnboardingWorkflowItem.exists({ onboarding: transition._id, ownerUser: access.user._id }));
  if (!mayRead) throw notFound('This request was not found.');
  return transition;
}

router.get('/access', answer(async ({ access }) => ({ data: { canManage: access.canManage, canRequest: access.canRequest, pay: access.pay } })));

router.get('/employees', requireTransitionRequester, answer(async ({ access, organization }) => {
  const { employees, teams, departments } = await service.eligibleEmployees({ organization, access });
  return { data: { employees, teams, departments } };
}));

router.get('/employees/:id/pay', requireTransitionRequester, answer(async ({ req, access, organization }) => {
  const { pay } = await service.currentPayFor({ organization, access, employeeId: req.params.id });
  return { data: pay && { amount: pay.amount, currency: pay.currency } };
}));

router.get('/new-hires', requireTransitionManager, answer(async ({ req, organization }) => ({
  data: await listNewHires(organization._id, { search: req.query.search, includeStarted: req.query.includeStarted === 'true' })
})));

router.post('/candidates/:id/offer', answer(async ({ req, access, organization }) => {
  if (!access.user.hasOrganizationPermission(organization._id, 'manage_candidates')) {
    throw Object.assign(new Error('You need permission to manage candidates.'), { statusCode: 403 });
  }
  const candidate = validId(req.params.id) && await Candidate.findOne({ _id: req.params.id, organization: organization._id, deletionState: { $ne: 'tombstoned' } });
  if (!candidate) throw notFound('Candidate not found');
  const { onboarding, invitation } = await recordOffer({
    candidate, organization, status: req.body.status, startDate: req.body.startDate,
    startOnboarding: req.body.startOnboarding !== false, mayOnboard: access.canManage, userId: req.user.id, req
  });
  return {
    data: {
      offer: candidate.offer, status: candidate.status, onboardingId: onboarding?._id || null,
      emailed: invitation?.emailed ?? null, waitingForHr: req.body.status === 'accepted' && !access.canManage
    }
  };
}));

router.get('/employee-changes', requireTransitionRequester, answer(async ({ req, access, organization }) => {
  const query = { organization: organization._id, 'decision.status': { $exists: true }, ...(access.canManage ? {} : { startedBy: access.user._id }) };
  if (service.TYPES.includes(req.query.processType)) query.processType = String(req.query.processType);
  if (req.query.status) query.status = String(req.query.status);
  const data = await CandidateOnboarding.find(query)
    .select('subject processType status decision exitDetails.finalWorkingDay positionChange.effectiveAt progress createdAt')
    .sort({ createdAt: -1 }).limit(200).lean();
  return { data };
}));

router.post('/employee-changes', requireTransitionRequester, answer(async ({ req, access, organization }) => {
  const transition = await service.requestTransition({ organization, access, body: req.body || {}, req });
  return { status: 201, data: await service.describe(transition, { access, organization }) };
}));

router.get('/employee-changes/:id', requireTransitionRequester, answer(async (context) => {
  const transition = await service.catchUp({ transition: await findChange(context), organization: context.organization });
  return { data: await service.describe(transition, context) };
}));

router.post('/employee-changes/:id/decision', requireTransitionManager, answer(async (context) => {
  const { decision, notes } = context.req.body || {};
  if (!['approve', 'reject'].includes(decision)) throw Object.assign(new Error('Choose approve or reject.'), { statusCode: 400 });
  const { transition, warning } = await service.decide({ ...context, transition: await findChange(context), approve: decision === 'approve', notes });
  return { data: await service.describe(transition, context), warning };
}));

router.put('/employee-changes/:id/assets', requireTransitionManager, answer(async (context) => {
  const transition = await service.updateAssets({ ...context, transition: await findChange(context), assets: context.req.body?.assets });
  return { data: await service.describe(transition, context) };
}));

router.post('/employee-changes/:id/retry', requireTransitionManager, answer(async (context) => {
  const { transition, warning } = await service.retry({ ...context, transition: await findChange(context) });
  return { data: await service.describe(transition, context), warning };
}));

router.post('/employee-changes/:id/cancel', requireTransitionRequester, answer(async (context) => {
  const transition = await service.cancel({ ...context, transition: await findChange(context), reason: context.req.body?.reason });
  return { data: await service.describe(transition, context) };
}));

router.post('/:id/invitation', requireTransitionManager, answer(async ({ req, organization }) => {
  const onboarding = validId(req.params.id) && await CandidateOnboarding.findOne({ _id: req.params.id, organization: organization._id }).populate('candidate');
  if (!onboarding) throw notFound('This process was not found.');
  const invitation = await resendInvitation({ onboarding, organization, req });
  return { data: { url: invitation.url, emailed: invitation.emailed, expiresAt: onboarding.inviteTokenExpiresAt || null } };
}));

module.exports = router;
