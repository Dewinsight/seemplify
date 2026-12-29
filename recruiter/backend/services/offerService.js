// The offer is the line between recruitment and employment. Recording that it
// was accepted turns the candidate into a new hire and starts onboarding.
const Job = require('../models/Job');
const { startCandidateTransition } = require('./candidateTransitionStartService');

const CANDIDATE_STATUS = { sent: 'Offered', accepted: 'Hired', declined: 'Rejected' };
const JOB_STATUS = { sent: 'offered', accepted: 'hired', declined: 'rejected' };
const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });

async function recordOffer({ candidate, organization, status, startDate, startOnboarding = true, mayOnboard = false, userId, req }) {
  if (!CANDIDATE_STATUS[status]) throw refuse(400, 'Choose sent, accepted or declined.', 'INVALID_OFFER_STATUS');
  if (candidate.employment?.idpAccountId) throw refuse(409, 'This person is already an employee.', 'ALREADY_EMPLOYEE');
  const start = startDate ? new Date(startDate) : undefined;
  if (start && Number.isNaN(start.getTime())) throw refuse(400, 'The start date is not a valid date.', 'INVALID_START_DATE');

  const now = new Date();
  candidate.offer = {
    ...(candidate.offer?.toObject?.() || {}),
    status,
    sentAt: candidate.offer?.sentAt || now,
    decidedAt: status === 'sent' ? undefined : now,
    startDate: start || candidate.offer?.startDate,
    recordedBy: userId
  };
  candidate.status = CANDIDATE_STATUS[status];
  // Older candidates can lack details that are required today.
  await candidate.save({ validateModifiedOnly: true });
  if (candidate.jobAppliedFor) {
    const jobStatus = JOB_STATUS[status];
    await Job.updateOne(
      { _id: candidate.jobAppliedFor, organization: organization._id, 'applicants.candidate': candidate._id },
      {
        $set: { 'applicants.$.status': jobStatus },
        $push: { 'applicants.$.statusHistory': { status: jobStatus, changedBy: userId, changedAt: now, notes: `Offer ${status}` } }
      }
    );
  }

  // Someone who recruits but does not run onboarding can record the answer;
  // the person then waits for HR in the list of new hires.
  if (status !== 'accepted' || !startOnboarding || !mayOnboard) return { candidate, onboarding: null, invitation: null };
  try {
    return { candidate, ...await startCandidateTransition({ candidate, organization, userId, req, options: { startDate: candidate.offer.startDate } }) };
  } catch (error) {
    if (error.code === 'ONBOARDING_EXISTS') return { candidate, onboarding: { _id: error.transitionId }, invitation: null };
    throw error;
  }
}

module.exports = { recordOffer };
