// Starts a People Transition for a new hire and invites them to do their part
// in the candidate portal.
const crypto = require('crypto');
const CandidateAccount = require('../models/CandidateAccount');
const CandidateOnboarding = require('../models/CandidateOnboarding');
const OnboardingTemplate = require('../models/OnboardingTemplate');
const { listEmployees } = require('./employeeRecordsClient');
const { OPEN_STATUSES, isNewHire } = require('./newHireService');
const { logOnboardingEvent } = require('./onboardingAuditService');
const onboardingEmailService = require('./onboardingEmailService');
const { createPeopleTransitionNotifications, initializeDefaultWorkflow, processCopy } = require('./onboardingWorkflowService');

const INVITE_DAYS = 7;
// These begin from an employee record. See employeeTransitionService.
const EMPLOYEE_PROCESSES = ['exit', 'retirement', 'promotion', 'transfer'];

const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });
const nameOf = (candidate) => `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || candidate.email;

async function assertMayStart({ candidate, organization, processType }) {
  if (EMPLOYEE_PROCESSES.includes(processType)) {
    throw refuse(400, `${processCopy(processType).label} starts from an employee, not a candidate.`, 'EMPLOYEE_REQUIRED');
  }
  if (!await isNewHire(candidate)) {
    throw refuse(409, `${nameOf(candidate)} has not accepted an offer yet. Record the accepted offer first.`, 'NOT_A_NEW_HIRE');
  }
  if (processType !== 'onboarding') return;
  const open = await CandidateOnboarding.findOne({
    organization: organization._id, candidate: candidate._id, processType: 'onboarding', status: { $in: OPEN_STATUSES }
  }).select('_id').lean();
  if (open) {
    throw Object.assign(refuse(409, `${nameOf(candidate)} is already being onboarded.`, 'ONBOARDING_EXISTS'), { transitionId: String(open._id) });
  }
  if (!organization.idpOrganizationId) return;
  // Identity refuses duplicates itself when the person is activated; checking
  // here only saves HR the work, so an outage must not stop onboarding.
  const directory = await listEmployees(organization).catch((error) => {
    console.error('Employee check before onboarding skipped:', error.message);
    return null;
  });
  const email = String(candidate.email || '').toLowerCase();
  if (directory?.employees?.some((employee) => String(employee.email || '').toLowerCase() === email)) {
    throw refuse(409, `${nameOf(candidate)} is already an employee.`, 'ALREADY_EMPLOYEE');
  }
}

async function candidateAccountFor(candidate, organization) {
  let account = await CandidateAccount.findOne({ email: candidate.email });
  if (!account) {
    account = new CandidateAccount({
      email: candidate.email,
      profile: { firstName: candidate.firstName, lastName: candidate.lastName, phone: candidate.phone },
      status: 'invited'
    });
  }
  account.linkCandidate(candidate._id, organization._id);
  await account.save();
  return account;
}

/**
 * Sends the portal link. Someone without a password gets a one-time sign-up
 * link that expires; only its hash is stored. Others get a sign-in link.
 */
async function sendInvitation({ onboarding, candidate, account, organization, req }) {
  const next = `/transitions/${onboarding._id}`;
  let path = `/login?email=${encodeURIComponent(candidate.email || '')}&next=${encodeURIComponent(next)}`;
  if (account.status === 'invited') {
    const token = crypto.randomBytes(32).toString('base64url');
    onboarding.inviteTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    onboarding.inviteTokenExpiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
    path = `/signup?token=${encodeURIComponent(token)}`;
  }
  let emailed = true;
  const url = await onboardingEmailService.sendCandidateInvite({ candidate, organization, onboarding, portalPath: path, request: req })
    .catch((error) => {
      console.error('Onboarding invitation email failed:', error.message);
      emailed = false;
      return onboardingEmailService.candidatePortalUrl(path, { organization, request: req });
    });
  onboarding.portalInviteUrl = url;
  await onboarding.save();
  return { url, emailed };
}

async function startCandidateTransition({ candidate, organization, processType = 'onboarding', userId, req, options = {}, afterCreate }) {
  await assertMayStart({ candidate, organization, processType });
  const copy = processCopy(processType);
  const typeFilter = processType === 'onboarding' ? { $in: ['onboarding', null] } : String(processType);
  const template = options.templateId
    ? await OnboardingTemplate.findOne({ _id: String(options.templateId), organization: organization._id, processType: typeFilter, status: 'active' })
    : null;
  const account = await candidateAccountFor(candidate, organization);
  const onboarding = await CandidateOnboarding.create({
    organization: organization._id,
    candidate: candidate._id,
    candidateAccount: account._id,
    job: candidate.jobAppliedFor,
    processType,
    template: template?._id,
    templateSnapshot: template ? {
      _id: template._id,
      name: template.name,
      processType: template.processType || processType,
      version: template.version,
      documents: template.documents,
      formTemplates: template.formTemplates,
      workflowItems: template.workflowItems,
      reminderRules: template.reminderRules,
      completionActions: template.completionActions,
      capturedAt: new Date()
    } : undefined,
    title: options.title || `${nameOf(candidate)} ${copy.label.toLowerCase()}`,
    notes: options.notes || '',
    startedBy: userId,
    employment: {
      role: 'staff',
      designation: options.designation || candidate.position || undefined,
      startAt: options.startDate || candidate.offer?.startDate || undefined
    }
  });

  if (afterCreate) await afterCreate(onboarding);
  else {
    await initializeDefaultWorkflow({ onboarding, candidate, userId, req, packetTemplate: template, candidateForm: options.candidateForm });
  }
  const invitation = await sendInvitation({ onboarding, candidate, account, organization, req });

  await logOnboardingEvent({
    req, organization: organization._id, onboarding: onboarding._id, candidate: candidate._id,
    actorType: 'user', actorUser: userId, actorEmail: req?.user?.email,
    action: `${processType}_started`,
    metadata: { inviteEmail: candidate.email, processType, emailed: invitation.emailed }
  });
  await createPeopleTransitionNotifications({
    organization: organization._id, onboarding, candidate,
    notificationType: 'people_transition_started',
    title: `${copy.label} started`,
    message: `${nameOf(candidate)} has been invited to complete their ${copy.label.toLowerCase()}.`,
    actorUserId: userId
  });
  return { onboarding, invitation };
}

async function resendInvitation({ onboarding, organization, req }) {
  if (!onboarding.candidate) throw refuse(409, 'This process has no portal invitation.', 'NO_INVITATION');
  if (!OPEN_STATUSES.includes(onboarding.status)) throw refuse(409, 'This process is finished, so there is nothing to invite them to.', 'TRANSITION_CLOSED');
  const account = await candidateAccountFor(onboarding.candidate, organization);
  onboarding.candidateAccount = account._id;
  const invitation = await sendInvitation({ onboarding, candidate: onboarding.candidate, account, organization, req });
  await logOnboardingEvent({
    req, organization: organization._id, onboarding: onboarding._id, candidate: onboarding.candidate._id,
    actorType: 'user', actorUser: req.user.id, actorEmail: req.user.email, action: 'invitation_resent', metadata: { emailed: invitation.emailed }
  });
  return invitation;
}

module.exports = { EMPLOYEE_PROCESSES, resendInvitation, startCandidateTransition };
