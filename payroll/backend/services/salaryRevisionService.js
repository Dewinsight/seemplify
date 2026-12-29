'use strict';

/**
 * Salary changes (CompensationRequest type `salary_revision`).
 *
 *   pending -> approved (waiting for its effective date) -> processed
 *
 * Applying one changes the pay the next run reads: the "Basic salary" input of
 * an employee on a pay template, or the basic salary of an older salary
 * profile. Applying twice changes nothing the second time.
 */
const CompensationRequest = require('../models/CompensationRequest');
const PayTemplate = require('../models/PayTemplate');
const PayrollProfile = require('../models/PayrollProfile');
const paySetupService = require('./PaySetupService');

const BASIC = 'basic';

const refuse = (statusCode, message, code) => Object.assign(new Error(message), { statusCode, code });
const money = (value) => Number(value).toFixed(2);

async function profileFor(organizationId, userIds) {
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map(String);
  return PayrollProfile.findOne({ organizationId, userId: { $in: ids } });
}

/** Where this employee's basic salary is kept. */
async function salarySource(profile) {
  const templateId = profile.payTemplate?.templateId;
  if (!templateId) return { kind: 'profile', amount: Number(profile.basicSalary || 0), currency: profile.currency || '' };
  const template = await PayTemplate.findOne({ _id: templateId, organizationId: profile.organizationId }).lean();
  const input = (template?.inputs || []).find((item) => item.key === BASIC && item.scope === 'employee' && item.type === 'money');
  if (!input) return { kind: 'unsupported', amount: null, currency: template?.currency || '' };
  return { kind: 'template', template, amount: Number(profile.payInputs?.[BASIC] || 0), currency: template.currency };
}

async function currentPay(organizationId, userIds) {
  const profile = await profileFor(organizationId, userIds);
  if (!profile) return null;
  const { kind, amount, currency } = await salarySource(profile);
  return { userId: profile.userId, amount: kind === 'unsupported' ? null : amount, currency };
}

/** Refuses a change that could never be applied, before anyone approves it. */
async function assertApplicable(request) {
  if (!(Number(request.amount) > 0)) throw refuse(400, 'Enter the new monthly basic salary, above zero.', 'SALARY_AMOUNT_REQUIRED');
  const profile = await profileFor(request.organizationId, request.userId);
  if (!profile) throw refuse(409, 'This employee is not set up in Payroll yet. Set them up, then approve the change.', 'PAYROLL_PROFILE_MISSING');
  const source = await salarySource(profile);
  if (source.kind === 'unsupported') {
    throw refuse(409, 'This employee’s pay template has no “Basic salary” value. Change their pay on their pay setup page instead.', 'BASIC_SALARY_INPUT_MISSING');
  }
  if (source.currency && request.currency && source.currency !== request.currency) {
    throw refuse(409, `This change is in ${request.currency}, but the employee is paid in ${source.currency}.`, 'SALARY_CURRENCY_MISMATCH');
  }
  return { profile, source };
}

async function apply(request, { actorId = '', actorName = '', note = '' } = {}) {
  const { profile, source } = await assertApplicable(request);
  const newSalary = Number(request.amount);
  if (source.kind === 'template') {
    const setup = await paySetupService.getEmployee(request.organizationId, profile.userId);
    const keys = new Set((source.template.inputs || []).filter((item) => item.scope === 'employee').map((item) => item.key));
    const inputs = Object.fromEntries(Object.entries(setup.payInputs).filter(([key]) => keys.has(key)));
    await paySetupService.saveEmployee(request.organizationId, profile.userId, {
      templateId: String(source.template._id),
      expectedRevision: setup.revision,
      payInputs: { ...inputs, [BASIC]: money(newSalary) },
    }, { userId: actorId }, { source: 'salary_revision' });
  } else if (!(profile.salaryHistory || []).some((entry) => String(entry.linkedRequestId || '') === String(request._id))) {
    const previousSalary = Number(profile.basicSalary || 0);
    profile.salaryHistory.push({
      effectiveDate: request.effectiveDate || new Date(),
      previousSalary,
      newSalary,
      changeReason: request.metadata?.processType === 'promotion' ? 'promotion' : 'other',
      changePercentage: previousSalary > 0 ? Number((((newSalary - previousSalary) / previousSalary) * 100).toFixed(2)) : 0,
      approvedBy: actorId,
      approvedByName: actorName,
      notes: note || 'Approved salary revision',
      linkedRequestId: request._id,
    });
    profile.basicSalary = newSalary;
    profile.lastModifiedBy = actorId;
    await profile.save();
  }
  request.status = 'processed';
  request.processedAt = new Date();
  request.processingError = undefined;
  return request;
}

const isDue = (request, now = new Date()) => new Date(request.effectiveDate) <= now;

/** Applies approved changes whose date has come, oldest first. */
async function applyDue({ organizationId, now = new Date() } = {}) {
  const due = await CompensationRequest.find({
    ...(organizationId ? { organizationId } : {}),
    type: 'salary_revision', status: 'approved', effectiveDate: { $lte: now },
  }).sort({ effectiveDate: 1, createdAt: 1 }).limit(500);
  const result = { applied: 0, failed: 0 };
  for (const request of due) {
    const approval = [...(request.approvals || [])].reverse().find((entry) => entry.status === 'approved');
    try {
      await apply(request, { actorId: approval?.approverId, actorName: approval?.approverName, note: approval?.comment });
      await request.save();
      result.applied += 1;
    } catch (error) {
      result.failed += 1;
      await CompensationRequest.updateOne({ _id: request._id, status: 'approved' }, { $set: { processingError: error.statusCode ? error.message : 'The change could not be applied. It will be tried again.' } });
      if (!error.statusCode) console.error('A due salary change was not applied:', error.message);
    }
  }
  return result;
}

/** Approved changes that reach into a pay period and are not in anyone's pay yet. */
async function unappliedFor(organizationId, userIds, periodEnd, session = null) {
  const rows = await CompensationRequest.find({
    organizationId, userId: { $in: userIds }, type: 'salary_revision', status: 'approved', effectiveDate: { $lte: periodEnd },
  }).select('userId effectiveDate').session(session).lean();
  return new Map(rows.map((row) => [row.userId, row]));
}

module.exports = { apply, applyDue, assertApplicable, currentPay, isDue, profileFor, unappliedFor };
