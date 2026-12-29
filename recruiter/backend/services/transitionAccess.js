// Who may work with People Transitions. Identity decides; these helpers read
// the permissions it issued.
const User = require('../models/User');

const MANAGE = 'manage_people_transitions';
const REQUEST = 'request_employee_changes';

/** Pay access comes from the Payroll permissions Identity issued. Without them: none. */
function payAccessFrom(payrollPermissions) {
  const held = new Set(Array.isArray(payrollPermissions) ? payrollPermissions : []);
  if (held.has('compensation:manage:all')) return 'all';
  return held.has('salary:propose:team') ? 'team' : 'none';
}

const organizationOf = (req) => req.activeOrganization?._id || req.activeOrganization || req.user.currentOrganization;

async function transitionAccess(req) {
  if (req.transitionAccess) return req.transitionAccess;
  const user = await User.findById(req.user.id);
  const can = (permission) => Boolean(user && user.hasOrganizationPermission(organizationOf(req), permission));
  const canManage = can(MANAGE);
  const membership = user?.organizationMemberships.find((item) => item.isActive && String(item.organization?._id || item.organization) === String(organizationOf(req)?._id || organizationOf(req)));
  req.transitionAccess = { user, canManage, canRequest: canManage || can(REQUEST), pay: membership?.idpPayAccess || 'none' };
  return req.transitionAccess;
}

const guard = (allowed, message) => async (req, res, next) => {
  try {
    if (allowed(await transitionAccess(req))) return next();
    return res.status(403).json({ msg: message, code: 'PEOPLE_TRANSITIONS_ACCESS_REQUIRED' });
  } catch (error) {
    console.error('People transition permission check failed:', error);
    return res.status(500).json({ msg: 'Could not check your access' });
  }
};

const requireTransitionManager = guard((access) => access.canManage, 'People Transitions is for HR. Ask HR if you need something changed.');
const requireTransitionRequester = guard((access) => access.canRequest, 'Only HR and line managers can request employee changes.');

/** Active members of an organization who hold a permission. */
async function usersWithPermission(organizationId, permission = MANAGE) {
  const users = await User.find({
    organizationMemberships: { $elemMatch: { organization: organizationId, isActive: true } }
  }).select('email idpSubject organizationMemberships');
  return users.filter((user) => user.hasOrganizationPermission(organizationId, permission));
}

module.exports = { MANAGE, REQUEST, organizationOf, payAccessFrom, requireTransitionManager, requireTransitionRequester, transitionAccess, usersWithPermission };
