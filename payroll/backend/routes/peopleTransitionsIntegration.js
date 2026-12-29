const express = require('express');
const CompensationRequest = require('../models/CompensationRequest');
const { requireServiceSignature } = require('../middleware/serviceSignature');
const salaryRevisions = require('../services/salaryRevisionService');

/**
 * Pay on promotions, called by People Transitions (Recruiter) after it has
 * checked who is asking. Pay itself is kept, approved and applied here.
 *   POST /current-pay            { organizationId, userIds }
 *   POST /salary-change          one pending salary change per transition
 *   POST /salary-change/status   { organizationId, transitionId }
 *   POST /salary-change/cancel   { organizationId, transitionId }
 */
const router = express.Router();
router.use(requireServiceSignature({
  secret: () => process.env.PEOPLE_TRANSITIONS_SERVICE_SECRET || process.env.INTERNAL_SERVICE_SECRET || '',
  services: ['recruiter'],
}));

const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });
const text = (value, limit = 200) => String(value ?? '').trim().slice(0, limit);
const view = (request) => ({
  id: String(request._id), status: request.status, effectiveDate: request.effectiveDate,
  processedAt: request.processedAt || null, problem: request.processingError || '',
});

const answer = (handler) => async (req, res) => {
  try {
    const organizationId = text(req.body?.organizationId, 64);
    if (!organizationId) throw refuse(400, 'organizationId is required');
    res.set('Cache-Control', 'no-store');
    return res.json(await handler(req.body, organizationId));
  } catch (error) {
    if (!error.statusCode) console.error('People Transitions pay request failed:', error);
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Payroll could not complete the request', code: error.code });
  }
};
const userIdsOf = (body) => (Array.isArray(body.userIds) ? body.userIds : []).map((id) => text(id)).filter(Boolean).slice(0, 5);
const referenceOf = (body) => {
  const id = text(body.transitionId, 64);
  if (!id) throw refuse(400, 'transitionId is required');
  return `people-transition:${id}`;
};

router.post('/current-pay', answer(async (body, organizationId) => ({
  pay: await salaryRevisions.currentPay(organizationId, userIdsOf(body))
})));

router.post('/salary-change', answer(async (body, organizationId) => {
  const externalReference = referenceOf(body);
  const existing = await CompensationRequest.findOne({ organizationId, externalReference });
  if (existing) return { request: view(existing) };
  const profile = await salaryRevisions.profileFor(organizationId, userIdsOf(body));
  if (!profile) throw refuse(409, 'This employee is not set up in Payroll yet.', 'PAYROLL_PROFILE_MISSING');
  const effectiveDate = new Date(body.effectiveDate);
  if (Number.isNaN(effectiveDate.getTime())) throw refuse(400, 'A valid effective date is required');
  const draft = {
    type: 'salary_revision', organizationId, externalReference,
    userId: profile.userId, userName: profile.employeeInfo?.name || '',
    requesterId: text(body.requester?.id) || 'people-transitions', requesterName: text(body.requester?.name), requesterRole: 'people_transitions',
    amount: Number(body.amount), currency: text(body.currency, 3).toUpperCase(), effectiveDate, reason: text(body.reason, 2000),
    metadata: { source: 'people_transitions', processType: text(body.processType, 40), transitionId: text(body.transitionId, 64) },
  };
  await salaryRevisions.assertApplicable(draft);
  try {
    return { request: view(await CompensationRequest.create(draft)) };
  } catch (error) {
    if (error.code !== 11000) throw error;
    return { request: view(await CompensationRequest.findOne({ organizationId, externalReference })) };
  }
}));

router.post('/salary-change/status', answer(async (body, organizationId) => {
  const request = await CompensationRequest.findOne({ organizationId, externalReference: referenceOf(body) });
  return { request: request ? view(request) : null };
}));

router.post('/salary-change/cancel', answer(async (body, organizationId) => {
  const externalReference = referenceOf(body);
  const request = await CompensationRequest.findOneAndUpdate(
    { organizationId, externalReference, status: { $in: ['pending', 'approved'] } }, { $set: { status: 'cancelled' } }, { new: true }
  ) || await CompensationRequest.findOne({ organizationId, externalReference });
  if (request && request.status === 'processed') throw refuse(409, 'The new salary is already in this employee’s pay.', 'SALARY_ALREADY_APPLIED');
  return { request: request ? view(request) : null };
}));

module.exports = router;
