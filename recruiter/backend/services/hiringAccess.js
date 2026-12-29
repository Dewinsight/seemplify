// Who may do what with hiring requests. Identity decides; this reads the
// permissions it issued.
const User = require('../models/User');
const { organizationOf } = require('./transitionAccess');

async function hiringAccess(req) {
  if (req.hiringAccess) return req.hiringAccess;
  const user = await User.findById(req.user.id);
  const can = (permission) => Boolean(user && user.hasOrganizationPermission(organizationOf(req), permission));
  const canReview = can('review_hiring_requests');
  const named = [user?.profile?.firstName, user?.profile?.lastName].filter(Boolean).join(' ');
  req.hiringAccess = {
    user,
    name: named || user?.profile?.displayName || user?.email || 'Someone',
    canRequest: can('request_hire'),
    canReview,
    canView: canReview || can('view_hiring_requests'),
    canManageForm: can('manage_hiring_form'),
    canCreateJobs: can('manage_jobs') && (canReview || can('view_hiring_requests'))
  };
  return req.hiringAccess;
}

module.exports = { hiringAccess };
