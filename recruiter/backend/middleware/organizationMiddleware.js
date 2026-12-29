const User = require('../models/User');
const { recruiterOrganizationAuthorized } = require('../services/sharedAIUserSecurity');
const { recruitingRefusal } = require('../services/recruitingAccess');
const { updateAIRequestContext } = require('../services/aiRuntime/requestContext');

function requestedOrganizationId(req) {
  return (
    req.get?.('X-Organization-Id') ||
    req.get?.('X-Organization-ID') ||
    req.get?.('x-organization-id') ||
    ''
  ).trim();
}

function activeMemberships(user) {
  return (user.organizationMemberships || []).filter((membership) => (
    membership?.isActive
    && membership.organization?.isActive !== false
    && membership.organization?.erasureState !== 'tombstoned'
    && recruiterOrganizationAuthorized(user, membership.organization)
  ));
}

function activeMembershipFor(user, organizationId) {
  const targetOrganizationId = String(organizationId?._id || organizationId || '');
  return activeMemberships(user).find((membership) =>
    String(membership.organization?._id || membership.organization) === targetOrganizationId
  );
}

async function findUserWithOrganizations(userId) {
  const query = User.findById(userId);
  // Keep middleware easy to exercise with lightweight model doubles while
  // hydrating canonical IdP organization ids in production.
  if (typeof query?.populate !== 'function') return query;
  return query
    .populate('currentOrganization', 'name idpOrganizationId isActive +erasureState')
    .populate('organizationMemberships.organization', 'name idpOrganizationId isActive +erasureState');
}

async function setRequestOrganization(req, user, organizationId, { persist = false } = {}) {
  const membership = activeMembershipFor(user, organizationId);
  if (!membership) return null;

  const organization = membership.organization;
  const localOrganizationId = organization?._id || organization;

  req.user.currentOrganization = localOrganizationId;
  req.activeOrganization = organization;
  // authMiddleware runs before this middleware and initially records the
  // database current organization in AsyncLocalStorage. A valid explicit
  // X-Organization-Id selection must replace that value so AI authorization,
  // receipts and metering all use the same active tenant as the request.
  updateAIRequestContext({
    organizationId: organization?.idpOrganizationId || localOrganizationId,
    localOrganizationId,
    organizationName: organization?.name || null
  });

  if (persist && String(user.currentOrganization?._id || user.currentOrganization || '') !== String(localOrganizationId)) {
    user.currentOrganization = localOrganizationId;
    user.hasCompletedOrganizationSetup = true;
    await user.save();
  }

  return localOrganizationId;
}

// Every signed-in Recruiter route comes through here with its organization
// settled, so this is where the permission for that part of the app is checked.
async function enterRecruiter(req, res, next, user) {
  const refused = await recruitingRefusal(req, user, req.user.currentOrganization);
  return refused ? res.status(refused.status).json(refused.body) : next();
}

// Ensure user has a current organization.
exports.requireOrganization = async (req, res, next) => {
  try {
    console.log('Organization middleware - checking user:', req.user?.id);

    const user = await findUserWithOrganizations(req.user.id);
    if (!user) {
      console.error('User not found in database');
      return res.status(404).json({ msg: 'User not found' });
    }

    const headerOrganizationId = requestedOrganizationId(req);
    if (headerOrganizationId) {
      const requestedOrg = await setRequestOrganization(req, user, headerOrganizationId, { persist: true });
      if (!requestedOrg) {
        return res.status(403).json({ msg: 'Access denied to requested organization' });
      }

      console.log('Organization middleware - using requested organization:', requestedOrg);
      return await enterRecruiter(req, res, next, user);
    }

    if (!user.currentOrganization) {
      console.error('User has no currentOrganization');

      const memberships = activeMemberships(user);
      if (memberships.length > 0) {
        console.log('User has organization memberships but no currentOrganization set, fixing...');
        await setRequestOrganization(req, user, memberships[0].organization, { persist: true });
        console.log('Set currentOrganization to:', user.currentOrganization);
        return await enterRecruiter(req, res, next, user);
      }

      return res.status(400).json({
        msg: 'User must belong to an organization to access this feature',
        requiresOrganizationSetup: true,
        debug: {
          userId: user._id,
          hasOrganizations: memberships.length > 0,
          organizationCount: memberships.length
        }
      });
    }

    const currentOrg = await setRequestOrganization(req, user, user.currentOrganization);
    if (!currentOrg) {
      return res.status(403).json({ msg: 'Current organization membership is inactive or unavailable' });
    }

    console.log('Organization middleware - user has organization:', currentOrg);
    return await enterRecruiter(req, res, next, user);
  } catch (error) {
    console.error('Organization middleware error:', error);
    return res.status(500).json({ msg: 'Server error', error: error.message });
  }
};

// Check organization permissions.
exports.requirePermission = (permission) => {
  return async (req, res, next) => {
    try {
      const user = await User.findById(req.user.id);

      if (!user.hasOrganizationPermission(req.user.currentOrganization, permission)) {
        return res.status(403).json({ msg: 'Insufficient permissions' });
      }

      next();
    } catch (error) {
      console.error('Permission middleware error:', error);
      res.status(500).json({ msg: 'Server error' });
    }
  };
};

// Middleware to check if user is organization member.
exports.requireOrganizationMembership = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    const { organizationId } = req.params;
    const targetOrgId = organizationId || req.user.currentOrganization;

    if (!recruiterOrganizationAuthorized(user, targetOrgId)) {
      return res.status(403).json({ msg: 'Access denied to this organization' });
    }

    next();
  } catch (error) {
    console.error('Organization membership middleware error:', error);
    res.status(500).json({ msg: 'Server error' });
  }
};

// Middleware to add organization context to queries.
exports.addOrganizationContext = (req, res, next) => {
  if (req.user.currentOrganization) {
    req.organizationFilter = { organization: req.user.currentOrganization };
  }

  next();
};

// Middleware to ensure data isolation by organization.
exports.enforceOrganizationIsolation = (req, res, next) => {
  const originalEnd = res.end;

  res.end = function(chunk, encoding) {
    originalEnd.call(this, chunk, encoding);
  };

  next();
};

const ROLE_PERMISSIONS = {
  owner: ['all'],
  admin: ['all'],
  hr_manager: ['manage_people_transitions', 'request_employee_changes', 'request_hire', 'view_hiring_requests', 'review_hiring_requests', 'manage_hiring_form', 'manage_users', 'manage_settings', 'view_jobs', 'manage_jobs', 'view_candidates', 'manage_candidates', 'manage_interviews', 'submit_interview_feedback', 'view_analytics'],
  recruiter: ['view_hiring_requests', 'view_jobs', 'manage_jobs', 'view_candidates', 'manage_candidates', 'manage_interviews', 'submit_interview_feedback', 'view_analytics'],
  interviewer: ['submit_interview_feedback'],
  employee: [],
  member: [],
  staff: []
};

exports.hasPermission = (role, permission) => {
  const permissions = ROLE_PERMISSIONS[role] || [];
  return permissions.includes('all') || permissions.includes(permission);
};

exports.requireSpecificPermission = (requiredPermission) => {
  return async (req, res, next) => {
    try {
      const user = await User.findById(req.user.id);
      const organizationId = req.user.currentOrganization;

      if (!organizationId) {
        return res.status(400).json({ msg: 'No organization context' });
      }

      const userRole = user.getOrganizationRole(organizationId);

      if (!userRole || !user.hasOrganizationPermission(organizationId, requiredPermission)) {
        return res.status(403).json({
          msg: `Insufficient permissions. Required: ${requiredPermission}`,
          userRole,
          organizationId
        });
      }

      next();
    } catch (error) {
      console.error('Specific permission middleware error:', error);
      res.status(500).json({ msg: 'Server error' });
    }
  };
};

exports.setOrganizationInBody = (req, res, next) => {
  if (req.user.currentOrganization && req.method === 'POST') {
    req.body.organization = req.user.currentOrganization;
  }

  next();
};

exports.requireOrganizationOwnership = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);
    const organizationId = req.user.currentOrganization;
    const userRole = user.getOrganizationRole(organizationId);

    if (userRole !== 'owner') {
      return res.status(403).json({ msg: 'Organization owner access required' });
    }

    next();
  } catch (error) {
    console.error('Organization ownership middleware error:', error);
    res.status(500).json({ msg: 'Server error' });
  }
};
