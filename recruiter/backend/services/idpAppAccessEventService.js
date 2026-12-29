'use strict';

const User = require('../models/User');
const Organization = require('../models/Organization');
const sessionService = require('./sessionService');

function id(value) {
  return String(value?._id || value || '').trim();
}

async function applyMemberAppAccessChanged(data = {}, dependencies = {}) {
  const organizationId = id(data.organizationId);
  const subject = String(data.subject || '').trim();
  const email = String(data.email || '').trim().toLowerCase();
  if (!organizationId || (!subject && !email)) {
    const error = new TypeError('The app-access webhook is missing its organization or identity payload.');
    error.code = 'IDP_APP_ACCESS_EVENT_INVALID';
    throw error;
  }

  const findOrganization = dependencies.findOrganization || ((value) => (
    Organization.findOne({ idpOrganizationId: value }).select('_id').lean()
  ));
  const findUser = dependencies.findUser || (({ subject: stableSubject, email: verifiedEmail }) => (
    User.findOne(stableSubject
      ? { idpSubject: stableSubject }
      : { email: verifiedEmail })
  ));
  const revokeSessions = dependencies.revokeSessions || ((userId, reason) => (
    sessionService.revokeSessionsForUser(userId, reason)
  ));

  const [organization, user] = await Promise.all([
    findOrganization(organizationId),
    findUser({ subject, email })
  ]);
  if (!organization || !user) return { applied: false, reason: 'local_identity_unresolved' };

  const localOrganizationId = id(organization);
  // Entitlement webhooks are invalidation signals, never grants. A replayed
  // old "grant" can therefore only keep the user signed out. Fresh OIDC
  // claims rebuild the exact organization authorization on their next login.
  const authorized = new Set((user.recruiterAuthorizedOrganizations || []).map(id).filter(Boolean));
  authorized.delete(localOrganizationId);

  user.recruiterAuthorizedOrganizations = [...authorized];
  user.recruiterAppAccessSyncedAt = new Date();
  if (id(user.currentOrganization) === localOrganizationId) {
    user.currentOrganization = null;
    user.hasCompletedOrganizationSetup = false;
  }
  await user.save();
  await revokeSessions(user._id || user.id, 'idp_app_access_changed');

  return {
    applied: true,
    allowed: false,
    revoked: true,
    userId: id(user),
    organizationId: localOrganizationId
  };
}

async function applyMemberRemoved(data = {}, dependencies = {}) {
  const organizationId = id(data.organizationId);
  const subject = String(data.subject || data.userId || '').trim();
  const email = String(data.email || '').trim().toLowerCase();
  if (!organizationId || (!subject && !email)) {
    const error = new TypeError('The member-removal webhook is missing its organization or stable identity.');
    error.code = 'IDP_MEMBER_REMOVED_EVENT_INVALID';
    throw error;
  }
  const findOrganization = dependencies.findOrganization || ((value) => (
    Organization.findOne({ idpOrganizationId: value }).select('_id').lean()
  ));
  const findUser = dependencies.findUser || ((identity) => (
    User.findOne(identity.subject ? { idpSubject: identity.subject } : { email: identity.email })
  ));
  const revokeSessions = dependencies.revokeSessions || ((userId, reason) => (
    sessionService.revokeSessionsForUser(userId, reason)
  ));
  const [organization, user] = await Promise.all([
    findOrganization(organizationId),
    findUser({ subject, email })
  ]);
  if (!organization || !user) return { applied: false, reason: 'local_identity_unresolved' };

  const localOrganizationId = id(organization);
  for (const membership of user.organizationMemberships || []) {
    if (id(membership.organization) === localOrganizationId) membership.isActive = false;
  }
  user.recruiterAuthorizedOrganizations = (user.recruiterAuthorizedOrganizations || [])
    .filter(value => id(value) !== localOrganizationId);
  user.recruiterAppAccessSyncedAt = new Date();
  if (id(user.currentOrganization) === localOrganizationId) {
    user.currentOrganization = null;
    user.hasCompletedOrganizationSetup = false;
  }
  await user.save();
  await revokeSessions(user._id || user.id, 'idp_organization_membership_removed');
  return { applied: true, revoked: true, userId: id(user), organizationId: localOrganizationId };
}

async function applyIdentityClaimsChanged(data = {}, dependencies = {}) {
  const subject = String(data.subject || data.userId || '').trim();
  const email = String(data.email || '').trim().toLowerCase();
  if (!subject && !email) {
    const error = new TypeError('The claims-change webhook is missing its stable identity.');
    error.code = 'IDP_CLAIMS_CHANGED_EVENT_INVALID';
    throw error;
  }
  const findUser = dependencies.findUser || ((identity) => (
    User.findOne(identity.subject ? { idpSubject: identity.subject } : { email: identity.email })
  ));
  const revokeSessions = dependencies.revokeSessions || ((userId, reason) => (
    sessionService.revokeSessionsForUser(userId, reason)
  ));
  const user = await findUser({ subject, email });
  if (!user) return { applied: false, reason: 'local_identity_unresolved' };
  await revokeSessions(user._id || user.id, 'idp_authorization_claims_changed');
  return { applied: true, revoked: true, userId: id(user) };
}

const RECRUITER_APP_IDS = new Set(['smarthr', 'identity', 'payroll-management']);

/**
 * Roles or permissions changed in Identity. Recruiter keeps a copy from the
 * last sign-in, so the people affected sign in again and get the new one.
 */
async function applyAccessControlUpdated(data = {}, dependencies = {}) {
  if (Array.isArray(data.appIds) && !data.appIds.some((appId) => RECRUITER_APP_IDS.has(String(appId)))) {
    return { applied: false, reason: 'no_recruiter_permission_changed' };
  }
  const subject = String(data.subject || '').trim();
  if (data.scope === 'member' && subject) return applyIdentityClaimsChanged({ subject }, dependencies);
  const findOrganization = dependencies.findOrganization || ((value) => (
    Organization.findOne({ idpOrganizationId: value }).select('_id').lean()
  ));
  const findMembers = dependencies.findMembers || ((organizationId) => (
    User.find({ organizationMemberships: { $elemMatch: { organization: organizationId, isActive: true } } }).select('_id').lean()
  ));
  const revokeSessions = dependencies.revokeSessions || ((userId, reason) => (
    sessionService.revokeSessionsForUser(userId, reason)
  ));
  const organization = await findOrganization(id(data.organizationId));
  if (!organization) return { applied: false, reason: 'local_organization_unresolved' };
  const members = await findMembers(organization._id);
  for (const member of members) await revokeSessions(member._id, 'idp_access_control_updated');
  return { applied: true, revoked: members.length, organizationId: id(organization) };
}

module.exports = { applyAccessControlUpdated, applyMemberAppAccessChanged, applyMemberRemoved, applyIdentityClaimsChanged };
