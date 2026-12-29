'use strict';

/**
 * Approval policy for pay template runs (SS-16 phase 4, build spec section 8).
 *
 * One policy per organization, stored as a PayrollApprovalPolicy with
 * appliesTo 'template_runs' (the legacy cycle policies are left alone).
 * Until an administrator saves one, the organization uses the "HR approves"
 * preset (spec: the default for new organizations); nothing is written.
 *
 * Levels run in order. Each names who may approve it (any of HR manager,
 * Finance approver, Admin/Owner) and how many different people must approve
 * it before the run moves on. Separation of duties: the person who submitted
 * the run cannot approve it, and nobody approves two levels of one submission.
 *
 * A run takes a snapshot of the policy when it is submitted, so editing the
 * policy never changes a run that is already waiting for approval.
 */

const PayrollApprovalPolicy = require('../models/PayrollApprovalPolicy');
const { LEVEL_ROLES } = require('./payRunAccess');

const POLICY_NAME = 'Pay template runs';
const MAX_LEVELS = 3;
const MAX_MINIMUM_APPROVALS = 5;
const ROLE_LABELS = Object.freeze({
  hr_manager: 'HR manager',
  payroll_finance: 'Finance approver',
  admin: 'Admin with payroll access',
  owner: 'Owner',
});

const PRESETS = Object.freeze({
  hr_approves: Object.freeze({
    key: 'hr_approves',
    label: 'HR approves',
    requireSeparationOfDuties: false,
    levels: [{ name: 'HR approval', roles: ['hr_manager', 'admin', 'owner'], minimumApprovals: 1 }],
  }),
  hr_reviews_finance_approves: Object.freeze({
    key: 'hr_reviews_finance_approves',
    label: 'HR reviews, Finance approves',
    requireSeparationOfDuties: true,
    levels: [
      { name: 'HR review', roles: ['hr_manager', 'admin', 'owner'], minimumApprovals: 1 },
      { name: 'Finance approval', roles: ['payroll_finance'], minimumApprovals: 1 },
    ],
  }),
});
const DEFAULT_PRESET = 'hr_approves';

class PayRunPolicyError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'PayRunPolicyError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, details);
  }
}

function presetPolicy(key) {
  const preset = PRESETS[key];
  return {
    id: null,
    preset: preset.key,
    name: POLICY_NAME,
    requireSeparationOfDuties: preset.requireSeparationOfDuties,
    levels: preset.levels.map((level) => ({ ...level, roles: [...level.roles] })),
    revision: 0,
    stored: false,
    updatedAt: null,
    updatedBy: null,
  };
}

function serialize(doc) {
  if (!doc) return presetPolicy(DEFAULT_PRESET);
  return {
    id: String(doc._id),
    preset: doc.preset || 'custom',
    name: doc.name,
    requireSeparationOfDuties: doc.requireSeparationOfDuties !== false,
    levels: (doc.levels || []).map((level) => ({
      name: level.name,
      roles: [...(level.roles || [])],
      minimumApprovals: level.minimumApprovals || 1,
    })),
    revision: doc.revision || 0,
    stored: true,
    updatedAt: doc.updatedAt || null,
    updatedBy: doc.updatedBy || null,
  };
}

/** The policy a run submitted now would follow. `session` reads inside a transaction. */
async function getPolicy(organizationId, session = null) {
  const doc = await PayrollApprovalPolicy.findOne({ organizationId, appliesTo: 'template_runs' }).session(session).lean();
  return serialize(doc);
}

function fieldError(path, code, message) {
  return { path, field: path, code, message };
}

/**
 * Validate a policy body: either { preset } or { levels, requireSeparationOfDuties }.
 * Returns the normalised { preset, levels, requireSeparationOfDuties }.
 */
function normalizePolicy(body = {}) {
  const errors = [];
  if (body.preset !== undefined && body.preset !== 'custom') {
    if (!PRESETS[body.preset]) {
      throw new PayRunPolicyError(400, 'PAY_RUN_POLICY_INVALID', 'Choose one of the approval presets.', {
        fieldErrors: [fieldError('preset', 'UNKNOWN_PRESET', 'Choose “HR approves” or “HR reviews, Finance approves”.')],
      });
    }
    const preset = presetPolicy(body.preset);
    return { preset: preset.preset, levels: preset.levels, requireSeparationOfDuties: preset.requireSeparationOfDuties };
  }
  const levels = Array.isArray(body.levels) ? body.levels : null;
  if (!levels || levels.length < 1 || levels.length > MAX_LEVELS) {
    errors.push(fieldError('levels', 'LEVEL_COUNT', `Add between 1 and ${MAX_LEVELS} approval levels.`));
  }
  const normalised = (levels || []).slice(0, MAX_LEVELS).map((level, index) => {
    const path = `levels.${index}`;
    const name = typeof level?.name === 'string' ? level.name.trim() : '';
    if (!name || name.length > 60) errors.push(fieldError(`${path}.name`, 'NAME_REQUIRED', `Give level ${index + 1} a name of up to 60 characters.`));
    const roles = Array.isArray(level?.roles) ? [...new Set(level.roles.map(String))] : [];
    if (roles.length === 0) errors.push(fieldError(`${path}.roles`, 'ROLES_REQUIRED', `Choose who approves level ${index + 1}.`));
    const unknown = roles.filter((role) => !LEVEL_ROLES.includes(role));
    if (unknown.length > 0) errors.push(fieldError(`${path}.roles`, 'UNKNOWN_ROLE', `Level ${index + 1} names a role payroll does not know: ${unknown.join(', ')}.`));
    const minimum = Number(level?.minimumApprovals ?? 1);
    if (!Number.isInteger(minimum) || minimum < 1 || minimum > MAX_MINIMUM_APPROVALS) {
      errors.push(fieldError(`${path}.minimumApprovals`, 'MINIMUM_APPROVALS', `Level ${index + 1} needs between 1 and ${MAX_MINIMUM_APPROVALS} approvals.`));
    }
    // Admin and Owner go together in the UI ("Admin/Owner").
    const ordered = LEVEL_ROLES.filter((role) => roles.includes(role));
    return { name, roles: ordered, minimumApprovals: minimum };
  });
  if (body.requireSeparationOfDuties !== undefined && typeof body.requireSeparationOfDuties !== 'boolean') {
    errors.push(fieldError('requireSeparationOfDuties', 'NOT_A_BOOLEAN', 'Separation of duties must be on or off.'));
  }
  if (errors.length > 0) {
    throw new PayRunPolicyError(400, 'PAY_RUN_POLICY_INVALID', 'Some approval settings need attention.', { fieldErrors: errors });
  }
  const requireSeparationOfDuties = body.requireSeparationOfDuties !== false;
  // A body that matches a preset exactly is that preset.
  const matching = Object.values(PRESETS).find((preset) => preset.requireSeparationOfDuties === requireSeparationOfDuties
    && JSON.stringify(preset.levels) === JSON.stringify(normalised));
  return { preset: matching ? matching.key : 'custom', levels: normalised, requireSeparationOfDuties };
}

/**
 * Save the organization's policy. `expectedRevision` must match (409
 * PAY_RUN_POLICY_CONFLICT otherwise). `writer(work)` runs the write under the
 * request's write deadline (PayRunService passes its transaction helper).
 */
async function savePolicy(organizationId, body = {}, actor = {}, writer) {
  const expectedRevision = Number(body.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new PayRunPolicyError(400, 'PAY_RUN_POLICY_INVALID', 'Reload the approval settings and save again.', {
      fieldErrors: [fieldError('expectedRevision', 'REQUIRED', 'expectedRevision is required.')],
    });
  }
  const policy = normalizePolicy(body);
  return writer(async (session, beforeWrite) => {
    const current = await PayrollApprovalPolicy.findOne({ organizationId, appliesTo: 'template_runs' }).session(session).lean();
    const currentRevision = current?.revision || 0;
    if (currentRevision !== expectedRevision) {
      throw new PayRunPolicyError(409, 'PAY_RUN_POLICY_CONFLICT', 'Someone else changed the approval settings. Reload them and apply your change again.', { currentRevision });
    }
    const set = {
      name: POLICY_NAME,
      preset: policy.preset,
      levels: policy.levels,
      requireSeparationOfDuties: policy.requireSeparationOfDuties,
      approvalRequired: true,
      active: true,
      updatedBy: actor.userId || null,
    };
    beforeWrite();
    let saved;
    if (current) {
      saved = await PayrollApprovalPolicy.findOneAndUpdate(
        { _id: current._id, organizationId, appliesTo: 'template_runs', revision: currentRevision },
        { $set: set, $inc: { revision: 1 } },
        { new: true, runValidators: true, session },
      ).lean();
    } else {
      try {
        [saved] = await PayrollApprovalPolicy.create([{
          ...set, organizationId, appliesTo: 'template_runs', employerEntityId: null, isDefault: false, revision: 1, createdBy: actor.userId || null,
        }], { session });
        saved = saved.toObject();
      } catch (error) {
        if (error?.code === 11000) saved = null; // created by someone else meanwhile
        else throw error;
      }
    }
    if (!saved) {
      throw new PayRunPolicyError(409, 'PAY_RUN_POLICY_CONFLICT', 'Someone else changed the approval settings. Reload them and apply your change again.', { currentRevision: null });
    }
    return serialize(saved);
  });
}

/** What a run stores at submission. */
function snapshotOf(policy) {
  return {
    policyId: policy.id || null,
    name: policy.name,
    preset: policy.preset,
    requireSeparationOfDuties: policy.requireSeparationOfDuties,
    levels: policy.levels.map((level) => ({ name: level.name, roles: [...level.roles], minimumApprovals: level.minimumApprovals })),
  };
}

module.exports = {
  getPolicy,
  savePolicy,
  normalizePolicy,
  snapshotOf,
  presetPolicy,
  PRESETS,
  DEFAULT_PRESET,
  ROLE_LABELS,
  PayRunPolicyError,
};
