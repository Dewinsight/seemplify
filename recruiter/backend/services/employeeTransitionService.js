// Exits, retirements, promotions and transfers.
//
//   request -> awaiting_approval -> in_progress -> completed
//                               \-> rejected       \-> cancelled
//
// Everyone here is an active employee in Seemplify Identity. The facts about
// them come from Identity when the request is made, never from the browser,
// and Identity makes the change once HR approves.
const CandidateOnboarding = require('../models/CandidateOnboarding');
const OnboardingAuditEvent = require('../models/OnboardingAuditEvent');
const { withActorNames } = require('./transitionActorNames');
const OnboardingWorkflowItem = require('../models/OnboardingWorkflowItem');
const User = require('../models/User');
const records = require('./employeeRecordsClient');
const identity = require('./idpMembershipLifecycleService');
const payroll = require('./payrollPayClient');
const { logOnboardingEvent } = require('./onboardingAuditService');
const { createPeopleTransitionNotifications, processCopy, serializeWorkflowItem, updateProgress } = require('./onboardingWorkflowService');
const { usersWithPermission } = require('./transitionAccess');

const LEAVING = ['exit', 'retirement'];
const MOVING = ['promotion', 'transfer'];
const TYPES = [...LEAVING, ...MOVING];
const EXIT_TYPES = ['resignation', 'dismissal', 'redundancy', 'end_of_contract', 'death', 'other'];
const ASSET_STATUSES = ['outstanding', 'returned', 'written_off'];
const DAY_MS = 24 * 60 * 60 * 1000;

const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });
const clean = (value, limit) => String(value ?? '').trim().slice(0, limit);
const idOf = (value) => String(value?._id || value || '');

function dateFrom(value, label) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw refuse(400, `${label} is needed.`, 'INVALID_DATE');
  return date;
}

/** Access ends when the final working day does, not when it begins. */
function endOfDay(value, label) {
  const date = dateFrom(value, label);
  date.setUTCHours(23, 59, 59, 0);
  return date;
}

function normalizeAssets(assets) {
  return (Array.isArray(assets) ? assets : [])
    .map((asset) => ({
      name: clean(asset?.name, 160),
      reference: clean(asset?.reference, 120),
      status: ASSET_STATUSES.includes(asset?.status) ? asset.status : 'outstanding',
      notes: clean(asset?.notes, 1000)
    }))
    .filter((asset) => asset.name)
    .slice(0, 50);
}

function exitDetailsFrom(body, processType) {
  const exitType = processType === 'retirement' ? 'retirement' : body.exitType;
  if (processType === 'exit' && !EXIT_TYPES.includes(exitType)) throw refuse(400, 'Choose why the person is leaving.', 'EXIT_TYPE_REQUIRED');
  const email = clean(body.forwardingEmail, 254);
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw refuse(400, 'The forwarding email is not a valid address.', 'INVALID_EMAIL');
  return {
    exitType,
    reason: clean(body.reason, 2000),
    finalWorkingDay: endOfDay(body.finalWorkingDay, processType === 'retirement' ? 'The retirement date' : 'The final working day'),
    forwardingEmail: email,
    forwardingPhone: clean(body.forwardingPhone, 40),
    forwardingAddress: clean(body.forwardingAddress, 500)
  };
}

const positionOf = (employee) => ({
  designation: employee.designation || '',
  departmentId: employee.departmentId || null,
  departmentName: employee.departmentName || '',
  teamId: employee.teams?.[0]?.id || null,
  teamName: employee.teams?.[0]?.name || '',
  managerId: employee.managerId || null,
  managerName: employee.managerName || ''
});

/** Department and line manager follow the team, which is where Identity keeps them. */
function positionChangeFrom(body, { employee, teams, departments, processType }) {
  const current = positionOf(employee);
  const designation = clean(body.designation, 120);
  const teamId = clean(body.teamId, 40);
  const team = teamId ? teams.find((item) => item.id === teamId) : null;
  if (teamId && !team) throw refuse(400, 'Choose a team in this organization.', 'TEAM_NOT_FOUND');
  const changesTitle = Boolean(designation) && designation !== current.designation;
  const changesTeam = Boolean(team) && team.id !== current.teamId;
  if (processType === 'promotion' && !changesTitle) throw refuse(400, 'A promotion needs a new job title.', 'DESIGNATION_REQUIRED');
  if (processType === 'transfer' && !changesTeam) throw refuse(400, 'A transfer needs a different team.', 'TEAM_REQUIRED');
  return {
    current,
    proposed: {
      designation: changesTitle ? designation : current.designation,
      teamId: changesTeam ? team.id : current.teamId,
      teamName: changesTeam ? team.name : current.teamName,
      departmentId: changesTeam ? team.departmentId : current.departmentId,
      departmentName: changesTeam ? departments.find((item) => item.id === team.departmentId)?.name || '' : current.departmentName,
      managerId: changesTeam ? team.managerId : current.managerId,
      managerName: changesTeam ? team.managerName : current.managerName,
      changesTitle,
      changesTeam
    },
    reason: clean(body.reason, 2000),
    effectiveAt: dateFrom(body.effectiveAt, 'The effective date')
  };
}

const payIds = (employee) => [employee.idpSubject, employee.userId].filter(Boolean).map(String);

/** Current basic salary, for someone who may see this employee's pay. */
async function currentPayFor({ organization, access, employeeId }) {
  if (access.pay === 'none') throw refuse(403, 'You do not have access to pay.', 'PAY_ACCESS_REQUIRED');
  const { employees } = await eligibleEmployees({ organization, access: { ...access, canManage: access.canManage && access.pay === 'all' } });
  const employee = employees.find((item) => item.userId === String(employeeId || ''));
  if (!employee) throw refuse(404, 'Choose an active employee you are allowed to manage.', 'EMPLOYEE_NOT_ELIGIBLE');
  return { employee, pay: await payroll.currentPay(organization, payIds(employee)) };
}

async function salaryChangeFrom(body, { organization, access }) {
  if (body.proposedSalary === undefined || body.proposedSalary === null || body.proposedSalary === '') return undefined;
  const proposed = Math.round(Number(body.proposedSalary) * 100) / 100;
  if (!(proposed > 0) || proposed > 1e12) throw refuse(400, 'Enter the new monthly basic salary as a number above zero.', 'INVALID_SALARY');
  const { employee, pay } = await currentPayFor({ organization, access, employeeId: body.employeeId });
  if (pay?.amount == null) throw refuse(409, `${employee.name} is not set up in Payroll yet, so a new salary cannot be proposed. Leave the salary empty, or set them up first.`, 'PAYROLL_PROFILE_MISSING');
  if (pay.amount === proposed) throw refuse(400, 'The new salary is the same as the current one.', 'SALARY_UNCHANGED');
  return { employeeIds: payIds(employee), current: pay.amount, proposed, currency: pay.currency };
}

/** Employees this person may start a change for: HR all, a line manager their own reports. */
async function eligibleEmployees({ organization, access }) {
  const directory = await records.listEmployees(organization);
  const me = directory.employees.find((employee) => employee.idpSubject && employee.idpSubject === access.user.idpSubject);
  const employees = directory.employees.filter((employee) => {
    if (employee.userId === me?.userId) return false;
    return access.canManage || Boolean(me && employee.managerId === me.userId);
  });
  return { ...directory, employees };
}

const auditFor = (transition, req, action, metadata = {}) => logOnboardingEvent({
  req, organization: transition.organization, onboarding: transition._id,
  actorType: 'user', actorUser: req?.user?.id, actorEmail: req?.user?.email, action, metadata
});

const notify = (transition, { title, message, userIds, priority = 'medium', type = 'people_transition_action', actorUserId }) => createPeopleTransitionNotifications({
  organization: transition.organization,
  onboarding: transition,
  candidate: { firstName: transition.subject?.name, email: transition.subject?.email },
  notificationType: type, title, message, priority, userIds, actorUserId
});

async function requestTransition({ organization, access, body, req }) {
  const processType = String(body.processType || '');
  if (!TYPES.includes(processType)) throw refuse(400, 'Choose exit, retirement, promotion or transfer.', 'INVALID_PROCESS');
  const { employees, teams, departments } = await eligibleEmployees({ organization, access });
  const employee = employees.find((item) => item.userId === String(body.employeeId || ''));
  if (!employee) throw refuse(404, 'Choose an active employee you are allowed to manage.', 'EMPLOYEE_NOT_ELIGIBLE');

  const leaving = LEAVING.includes(processType);
  const details = leaving
    ? { exitDetails: exitDetailsFrom(body, processType), assets: normalizeAssets(body.assets) }
    : { positionChange: positionChangeFrom(body, { employee, teams, departments, processType }) };
  if (processType === 'promotion') details.salaryChange = await salaryChangeFrom(body, { organization, access });

  const open = await CandidateOnboarding.findOne({
    organization: organization._id,
    'subject.idpAccountId': employee.userId,
    // Someone who is leaving is not also promoted, and nobody leaves twice.
    processType: { $in: leaving ? TYPES : [...LEAVING, processType] },
    status: { $in: ['awaiting_approval', 'pending', 'in_progress', 'ready_to_provision', 'failed'] }
  }).select('processType').lean();
  if (open) {
    throw Object.assign(
      refuse(409, `${employee.name} already has an open ${processCopy(open.processType).label.toLowerCase()} request.`, 'TRANSITION_EXISTS'),
      { transitionId: String(open._id) }
    );
  }

  const copy = processCopy(processType);
  const transition = await CandidateOnboarding.create({
    organization: organization._id,
    subject: {
      type: 'idp_member',
      idpAccountId: employee.userId,
      email: employee.email,
      name: employee.name,
      employeeId: employee.employeeId,
      snapshot: { ...positionOf(employee), role: employee.role, joinedAt: employee.joinedAt, managerSubject: employees.find((item) => item.userId === employee.managerId)?.idpSubject || '' }
    },
    processType,
    status: 'awaiting_approval',
    title: `${employee.name}: ${copy.label.toLowerCase()}`,
    notes: clean(body.notes, 2000),
    startedBy: access.user._id,
    decision: { status: 'pending' },
    ...details
  });
  await auditFor(transition, req, `${processType}_requested`, { employee: employee.userId, ...(leaving ? { finalWorkingDay: details.exitDetails.finalWorkingDay } : { proposed: details.positionChange.proposed }) });
  const approvers = await approversFor(transition);
  await notify(transition, {
    title: `${copy.label} waiting for approval`,
    message: `A ${copy.label.toLowerCase()} request for ${employee.name} needs a decision.`,
    userIds: approvers.map((user) => user._id),
    priority: 'high'
  });
  return transition;
}

/** HR staff who may decide: not the employee, and not the person who asked. */
async function approversFor(transition) {
  const managers = await usersWithPermission(transition.organization);
  const subjectEmail = String(transition.subject?.email || '').toLowerCase();
  const eligible = managers.filter((user) => String(user.email || '').toLowerCase() !== subjectEmail);
  const others = eligible.filter((user) => idOf(user) !== idOf(transition.startedBy));
  // A company with a single HR person must still be able to work.
  return others.length ? others : eligible;
}

async function createLeavingTasks(transition, organization) {
  const existing = await OnboardingWorkflowItem.countDocuments({ onboarding: transition._id });
  if (existing) return;
  const managerSubject = transition.subject?.snapshot?.managerSubject;
  const manager = managerSubject
    ? await User.findOne({ idpSubject: managerSubject, organizationMemberships: { $elemMatch: { organization: organization._id, isActive: true } } }).select('_id')
    : null;
  const finalDay = transition.exitDetails.finalWorkingDay;
  const tasks = [
    { title: 'Manager handover', description: 'Agree who takes over the work, and what must be handed on.', target: 'manager_handover', ownerUser: manager?._id, before: 1 },
    { title: 'Asset clearance', description: 'Record what came back. This closes by itself when nothing is outstanding.', target: 'asset_return', before: 0, assets: true },
    { title: 'Accounts and access outside Seemplify', description: 'Remove access to email, devices and other systems. Seemplify access ends by itself.', target: 'it_access_removal', before: 0 },
    transition.processType === 'retirement'
      ? { title: 'Benefits and final pay', description: 'Settle pension, benefits and final pay in Payroll.', target: 'payroll_finalization', before: 0 }
      : { title: 'Final pay', description: 'Settle final pay and deductions in Payroll.', target: 'payroll_finalization', before: 0 }
  ];
  const items = await OnboardingWorkflowItem.insertMany(tasks.map((task, index) => ({
    organization: organization._id,
    onboarding: transition._id,
    type: 'task',
    title: task.title,
    description: task.description,
    status: task.assets && !transition.assets.length ? 'skipped' : 'pending',
    ownerType: 'user',
    ownerUser: task.ownerUser,
    required: true,
    sourceType: 'manual',
    order: (index + 1) * 10,
    dueAt: new Date(finalDay.getTime() - task.before * DAY_MS),
    metadata: { handoffTarget: task.target }
  })));
  transition.workflowItems = items.map((item) => item._id);
  await transition.save();
  if (manager) {
    await notify(transition, {
      title: 'Handover needed',
      message: `${transition.subject.name} is leaving. Please complete the handover by ${items[0].dueAt.toISOString().slice(0, 10)}.`,
      userIds: [manager._id], type: 'people_transition_task_assigned'
    });
  }
}

const changeKey = (transition) => `people-transition:${transition._id}:position`;

/** Asks Identity to make the approved change. Safe to repeat. */
async function applyApprovedChange({ transition, organization, actorId }) {
  if (LEAVING.includes(transition.processType)) {
    transition.identityAction = { mode: 'scheduled_at', action: 'deactivate', status: 'pending', effectiveAt: transition.exitDetails.finalWorkingDay };
    transition.employment.lastWorkingAt = transition.exitDetails.finalWorkingDay;
    await identity.performIdentityAction({
      transition, organization, action: 'deactivate', actorId,
      reason: `${transition.processType}_approved`
    });
    return;
  }
  const { proposed, effectiveAt } = transition.positionChange;
  const request = {
    employeeId: transition.subject.idpAccountId,
    type: transition.processType,
    effectiveAt,
    changes: {
      ...(proposed.changesTitle ? { designation: proposed.designation } : {}),
      ...(proposed.changesTeam ? { teamId: proposed.teamId } : {})
    },
    reason: transition.positionChange.reason,
    transitionId: idOf(transition),
    idempotencyKey: changeKey(transition)
  };
  transition.identityAction = { mode: 'scheduled_at', status: 'pending', effectiveAt, idempotencyKey: request.idempotencyKey, lastAttemptAt: new Date() };
  await transition.save();
  try {
    const change = await records.requestEmploymentChange(organization, request);
    if (change.status === 'applied') {
      transition.identityAction.status = 'completed';
      transition.identityAction.completedAt = change.appliedAt || new Date();
    }
    transition.identityAction.lastError = '';
    await transition.save();
  } catch (error) {
    transition.identityAction.status = 'failed';
    transition.identityAction.lastError = error.message;
    await transition.save();
    throw error;
  }
  await sendSalaryChange({ transition, organization });
}

/** Hands the approved salary to Payroll, where someone who runs pay approves it. Safe to repeat. */
async function sendSalaryChange({ transition, organization }) {
  const salary = transition.salaryChange;
  if (!salary || !['pending', 'failed'].includes(salary.status)) return;
  const requester = await User.findById(transition.startedBy).select('idpSubject email profile').lean();
  try {
    await payroll.requestSalaryChange(organization, {
      transitionId: idOf(transition), processType: transition.processType, userIds: salary.employeeIds,
      amount: salary.proposed, currency: salary.currency, effectiveDate: transition.positionChange.effectiveAt,
      reason: transition.positionChange.reason,
      requester: { id: requester?.idpSubject, name: requester?.profile?.displayName || requester?.email }
    });
    salary.status = 'sent';
    salary.lastError = '';
    await transition.save();
  } catch (error) {
    salary.status = 'failed';
    salary.lastError = error.message;
    await transition.save();
    throw Object.assign(error, { payroll: true });
  }
}

/** Finishes a transition once the change is made and all the work is done. */
async function completeWhenReady(transition, { req } = {}) {
  if (transition.decision?.status !== 'approved' || transition.status !== 'in_progress') return transition;
  if (transition.identityAction?.status !== 'completed' || transition.identityAction.action === 'reactivate') return transition;
  if (transition.assets.some((asset) => asset.status === 'outstanding')) return transition;
  const waiting = await OnboardingWorkflowItem.exists({ onboarding: transition._id, required: { $ne: false }, status: { $nin: ['completed', 'skipped'] } });
  if (waiting) return transition;
  const unsent = await CandidateOnboarding.exists({ _id: transition._id, 'salaryChange.status': { $in: ['pending', 'failed'] } });
  if (unsent) return transition;
  transition.status = 'completed';
  transition.completedAt = new Date();
  await transition.save();
  const copy = processCopy(transition.processType);
  await logOnboardingEvent({
    req, organization: transition.organization, onboarding: transition._id, actorType: 'system', action: `${transition.processType}_completed`
  });
  await notify(transition, {
    title: `${copy.label} completed`,
    message: `${transition.subject.name}'s ${copy.label.toLowerCase()} is complete.`,
    type: 'people_transition_completed',
    userIds: [transition.startedBy]
  });
  return transition;
}

async function decide({ transition, organization, access, approve, notes, req }) {
  if (transition.decision?.status !== 'pending' || transition.status !== 'awaiting_approval') {
    throw refuse(409, 'This request has already been decided.', 'ALREADY_DECIDED');
  }
  const approvers = await approversFor(transition);
  const me = idOf(access.user);
  if (!approvers.some((user) => idOf(user) === me)) {
    throw refuse(403, idOf(transition.startedBy) === me
      ? 'Someone else in HR needs to decide on a request you made.'
      : 'You cannot decide on your own employment.', 'APPROVER_NOT_ALLOWED');
  }
  if (!approve && !clean(notes, 2000)) throw refuse(400, 'Give a reason, so the person who asked knows why.', 'REASON_REQUIRED');

  // Only one decision can win when two approvers click at once.
  const claimed = await CandidateOnboarding.findOneAndUpdate(
    { _id: transition._id, status: 'awaiting_approval', 'decision.status': 'pending' },
    { $set: {
      status: approve ? 'in_progress' : 'rejected',
      decision: {
        status: approve ? 'approved' : 'rejected', decidedBy: access.user._id, decidedAt: new Date(), notes: clean(notes, 2000),
        ...(idOf(transition.startedBy) === me ? { soleApprover: true } : {})
      }
    } },
    { new: true }
  ).select('+salaryChange');
  if (!claimed) throw refuse(409, 'This request has already been decided.', 'ALREADY_DECIDED');
  const copy = processCopy(claimed.processType);
  await auditFor(claimed, req, `${claimed.processType}_${approve ? 'approved' : 'rejected'}`, { notes: claimed.decision.notes, soleApprover: claimed.decision.soleApprover || false });
  await notify(claimed, {
    title: `${copy.label} ${approve ? 'approved' : 'not approved'}`,
    message: approve
      ? `The ${copy.label.toLowerCase()} request for ${claimed.subject.name} was approved.`
      : `The ${copy.label.toLowerCase()} request for ${claimed.subject.name} was not approved: ${claimed.decision.notes}`,
    userIds: [claimed.startedBy]
  });
  if (!approve) return { transition: claimed, warning: '' };
  if (LEAVING.includes(claimed.processType)) await createLeavingTasks(claimed, organization);
  return carryOut({ transition: claimed, organization, access, req });
}

/** The approval stands even when Identity cannot be reached; HR can try again. */
async function carryOut({ transition, organization, access, req }) {
  let warning = '';
  try {
    await applyApprovedChange({ transition, organization, actorId: access.user._id });
  } catch (error) {
    console.error('Approved employee change was not carried out:', error.message);
    warning = error.payroll
      ? `Approved, but the new salary did not reach Payroll: ${error.message}`
      : `Approved, but the employee record was not updated: ${error.message}`;
    await auditFor(transition, req, error.payroll ? 'salary_not_sent_to_payroll' : 'employee_record_update_failed', { error: error.message });
  }
  await updateProgress(transition._id);
  return { transition: await completeWhenReady(transition, { req }), warning };
}

async function retry({ transition, organization, access, req }) {
  if (transition.decision?.status !== 'approved' || (transition.identityAction?.status !== 'failed' && transition.salaryChange?.status !== 'failed')) {
    throw refuse(409, 'There is nothing to try again.', 'NOTHING_TO_RETRY');
  }
  return carryOut({ transition, organization, access, req });
}

async function updateAssets({ transition, assets, access, req }) {
  if (!LEAVING.includes(transition.processType)) throw refuse(409, 'Only an exit or retirement has assets to clear.', 'NO_ASSETS');
  if (!['awaiting_approval', 'in_progress'].includes(transition.status)) throw refuse(409, 'This process is finished.', 'TRANSITION_CLOSED');
  const next = normalizeAssets(assets);
  const unexplained = next.find((asset) => asset.status === 'written_off' && !asset.notes);
  if (unexplained) throw refuse(400, `Say why ${unexplained.name} is written off.`, 'NOTE_REQUIRED');
  const before = new Map(transition.assets.map((asset) => [`${asset.name}|${asset.reference || ''}`, asset]));
  transition.assets = next.map((asset) => {
    if (asset.status === 'outstanding') return asset;
    const previous = before.get(`${asset.name}|${asset.reference}`);
    const same = previous?.status === asset.status;
    return { ...asset, settledAt: same ? previous.settledAt : new Date(), settledBy: same ? previous.settledBy : access.user._id };
  });
  await transition.save();
  const outstanding = transition.assets.filter((asset) => asset.status === 'outstanding').length;
  await OnboardingWorkflowItem.updateOne(
    { onboarding: transition._id, 'metadata.handoffTarget': 'asset_return' },
    outstanding
      ? { $set: { status: 'pending' }, $unset: { completedAt: 1, completedBy: 1 } }
      : { $set: { status: 'completed', completedAt: new Date(), completedBy: access.user._id } }
  );
  await auditFor(transition, req, 'assets_updated', { total: transition.assets.length, outstanding });
  await updateProgress(transition._id);
  return completeWhenReady(transition, { req });
}

async function cancel({ transition, organization, access, reason, req }) {
  if (!['awaiting_approval', 'in_progress'].includes(transition.status)) throw refuse(409, 'This process is already finished.', 'TRANSITION_CLOSED');
  if (!access.canManage && idOf(transition.startedBy) !== idOf(access.user)) throw refuse(403, 'Only HR or the person who asked can cancel this.', 'HR_REQUIRED');
  if (!access.canManage && transition.status !== 'awaiting_approval') throw refuse(403, 'Only HR can stop an approved change.', 'HR_REQUIRED');
  if (transition.identityAction?.status === 'completed') {
    throw refuse(409, 'The employee record has already changed. Make a new request to change it again.', 'ALREADY_APPLIED');
  }
  // Payroll first: it refuses when the new salary is already in pay.
  if (transition.salaryChange) {
    if (transition.salaryChange.status === 'sent') await payroll.cancelSalaryChange(organization, idOf(transition));
    transition.salaryChange.status = 'cancelled';
  }
  if (transition.decision?.status === 'approved' && transition.identityAction?.status === 'pending') {
    if (LEAVING.includes(transition.processType)) {
      await identity.performIdentityAction({ transition, organization, action: 'reactivate', actorId: access.user._id, reason: `${transition.processType}_cancelled` });
    } else {
      await records.cancelEmploymentChange(organization, changeKey(transition));
    }
  }
  transition.status = 'cancelled';
  transition.cancelledAt = new Date();
  if (transition.identityAction) transition.identityAction.status = 'cancelled';
  await transition.save();
  await OnboardingWorkflowItem.updateMany({ onboarding: transition._id, status: { $nin: ['completed', 'skipped'] } }, { $set: { status: 'skipped' } });
  await auditFor(transition, req, `${transition.processType}_cancelled`, { reason: clean(reason, 2000) });
  return transition;
}

/**
 * Identity applies planned promotions by itself and says so with a webhook. If
 * that message was lost, opening the record catches up.
 */
async function catchUp({ transition, organization }) {
  const due = transition.status === 'in_progress' && MOVING.includes(transition.processType)
    && transition.identityAction?.status === 'pending' && new Date(transition.identityAction.effectiveAt) <= new Date();
  if (!due) return transition;
  await applyApprovedChange({ transition, organization }).catch((error) => console.error('Could not check a planned change:', error.message));
  return completeWhenReady(transition);
}

/** Amounts for people with pay access. Everyone else learns only that pay is part of this. */
async function describePay(transition, { access, organization }) {
  const salary = transition.salaryChange;
  if (!salary) return undefined;
  const { status, lastError } = salary;
  const allowed = access.pay === 'all' || (access.pay === 'team' && idOf(transition.startedBy) === idOf(access.user));
  if (!allowed) return { hidden: true, status };
  // Payroll decides, so ask it. The page still opens when it cannot answer.
  const inPayroll = status === 'sent' ? await payroll.salaryChangeStatus(organization, idOf(transition)).catch(() => null) : null;
  return { current: salary.current, proposed: salary.proposed, currency: salary.currency, status, lastError, inPayroll };
}

async function describe(transition, { access, organization }) {
  const [items, events, people, approvers] = await Promise.all([
    OnboardingWorkflowItem.find({ onboarding: transition._id }).populate('ownerUser', 'email profile').sort({ order: 1 }),
    access.canManage ? OnboardingAuditEvent.find({ onboarding: transition._id }).sort({ createdAt: -1 }).limit(50).lean().then(withActorNames) : [],
    User.find({ _id: { $in: [transition.startedBy, transition.decision?.decidedBy].filter(Boolean) } }).select('email profile').lean(),
    transition.status === 'awaiting_approval' ? approversFor(transition) : []
  ]);
  const nameFor = (id) => {
    const person = people.find((item) => idOf(item) === idOf(id));
    return person ? `${person.profile?.firstName || ''} ${person.profile?.lastName || ''}`.trim() || person.profile?.displayName || person.email : '';
  };
  const raw = transition.toObject();
  delete raw.payrollSnapshot;
  delete raw.salaryChange;
  // Someone who only has a task here sees who, when, and that task: not why the
  // person is leaving or how to reach them.
  const helperOnly = !access.canManage && idOf(transition.startedBy) !== idOf(access.user);
  if (helperOnly) {
    for (const key of ['notes', 'assets', 'decision', 'positionChange', 'identityAction']) delete raw[key];
    raw.exitDetails = { finalWorkingDay: transition.exitDetails?.finalWorkingDay };
  }
  const visibleItems = helperOnly ? items.filter((item) => idOf(item.ownerUser) === idOf(access.user)) : items;
  return {
    ...raw,
    ...(helperOnly ? {} : { pay: await describePay(transition, { access, organization }) }),
    requestedByName: nameFor(transition.startedBy),
    decidedByName: nameFor(transition.decision?.decidedBy),
    workflowItems: visibleItems.map((item) => ({ ...serializeWorkflowItem(item), mine: idOf(item.ownerUser) === idOf(access.user) })),
    events: events.map(({ _id, action, actorName, actorEmail, actorType, createdAt }) => ({ _id, action, actorName, actorEmail, actorType, createdAt })),
    can: {
      decide: access.canManage && approvers.some((user) => idOf(user) === idOf(access.user)),
      manage: access.canManage,
      cancel: transition.identityAction?.status !== 'completed'
        && !helperOnly && (transition.status === 'awaiting_approval' || (access.canManage && transition.status === 'in_progress'))
    }
  };
}

module.exports = {
  EXIT_TYPES, LEAVING, MOVING, TYPES, cancel, catchUp, completeWhenReady, currentPayFor, decide, describe,
  eligibleEmployees, requestTransition, retry, updateAssets
};
