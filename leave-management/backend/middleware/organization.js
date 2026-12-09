const {
  authorizeLeaveDecision,
  centralLeavePermissions,
  hasCentralMatrix,
} = require('../services/leaveDecisionAuthority');
const { fetchOrganizationDirectory } = require('../services/rosterService');

function getOrganizationTeams(userinfo = {}, organizationId) {
  return (userinfo.teams || []).filter(team => team.organizationId === organizationId);
}

function getDepartmentHeadScope(userinfo = {}, organizationId) {
  const organization = (userinfo.organizations || []).find(org => org.id === organizationId);
  const headedDepartments = Array.isArray(organization?.departmentHeadPermissions)
    ? organization.departmentHeadPermissions.map((department) => String(department.id)).filter(Boolean)
    : [];

  if (headedDepartments.length === 0) {
    return {
      headedDepartmentIds: [],
      directReports: [],
      teams: [],
    };
  }

  const scopedTeams = getOrganizationTeams(userinfo, organizationId).filter(team =>
    team.departmentId && headedDepartments.includes(String(team.departmentId))
  );

  const directReports = new Set();
  scopedTeams.forEach((team) => {
    (team.directReports || []).forEach((id) => directReports.add(String(id)));
    (team.directReportAccountIds || []).forEach((id) => directReports.add(String(id)));
  });

  return {
    headedDepartmentIds: headedDepartments,
    directReports: Array.from(directReports),
    teams: scopedTeams,
  };
}

// Middleware to require and validate organization selection

const requireOrganization = async (req, res, next) => {
  try {
    // Get organization from various sources (in priority order)
    const orgId =
      req.query.orgId ||
      req.body.organizationId ||
      req.session?.currentOrganizationId ||
      req.user?.userinfo?.currentOrganization?.id ||
      req.user?.currentOrganization?.id;

    if (!orgId) {
      return res.status(400).json({
        error: 'Organization required. Please select an organization.',
        code: 'ORG_REQUIRED',
      });
    }

    // CRITICAL: Verify user belongs to this organization (from OIDC claims)
    // Get organizations from userinfo (from IdP) or directly from user object
    const userOrgs = req.user?.userinfo?.organizations || req.user?.organizations || [];
    
    if (userOrgs.length === 0) {
      console.warn('⚠️ User has no organizations from IdP:', req.user?.email || 'unknown');
      return res.status(400).json({
        error: 'No organizations found. Please ensure you are a member of an organization in the Identity Provider.',
        code: 'NO_ORGANIZATIONS',
      });
    }
    
    const userOrg = userOrgs.find(org => org.id === orgId);

    if (!userOrg) {
      return res.status(403).json({
        error: 'Access denied: You are not a member of this organization',
        code: 'ORG_ACCESS_DENIED',
      });
    }

    // Store validated organization info in request
    req.organizationId = orgId;
    req.organizationRole = userOrg.role;
    req.organizationName = userOrg.name;
    // The central matrix is detected from permissionsByApp itself. Identity
    // removes the leave-management key for a member whose app access excludes
    // Leave, so a matrix without it means no Leave permissions (never the
    // legacy role fallback, which would re-grant what Identity withheld).
    req.hasCentralAuthorization = hasCentralMatrix(userOrg);
    req.organizationPermissions = req.hasCentralAuthorization
      ? (centralLeavePermissions(userOrg) || [])
      : (userOrg.appPermissions?.['leave-management'] || []);
    req.organizationPermissionScopes = userOrg.authorization?.permissionScopesByApp?.['leave-management'] || {};
    req.teamPermissionRows = Array.isArray(userOrg.teamPermissions) ? userOrg.teamPermissions : [];
    req.teamPermissions = req.teamPermissionRows.flatMap(row => row.permissions || []);
    req.departmentHeadPermissions = Array.isArray(userOrg.departmentHeadPermissions) ? userOrg.departmentHeadPermissions : [];
    req.departmentHeadScope = getDepartmentHeadScope(req.user?.userinfo || req.user, orgId);

    // Persist selection in session
    if (req.session) {
      req.session.currentOrganizationId = orgId;
    }

    next();
  } catch (error) {
    console.error('Organization middleware error:', error);
    return res.status(500).json({
      error: 'Organization validation error',
      code: 'ORG_ERROR',
    });
  }
};

// Check if user has specific permission for leave management
const requireLeavePermission = (permission) => {
  return async (req, res, next) => {
    try {
      // Ensure organization is validated first
      if (!req.organizationId) {
        return res.status(400).json({
          error: 'Organization context required',
          code: 'ORG_REQUIRED',
        });
      }

      const permissions = req.organizationPermissions || [];
      const teamPermissions = req.teamPermissions || [];
      const role = req.organizationRole;
      const hasDepartmentHeadAccess = (req.departmentHeadPermissions || []).length > 0;

      // Once the IdP emits the versioned permission matrix it is authoritative.
      // Do not let legacy role fallbacks re-grant a permission explicitly
      // removed by an organization or member override.
      if (req.hasCentralAuthorization) {
        const organizationWideEquivalent = {
          approve_leaves: 'approve_all_leaves',
          view_team_leaves: 'view_all_leaves',
          view_direct_reports_leaves: 'view_all_leaves',
        }[permission];
        const hasOrganizationWideEquivalent = Boolean(
          organizationWideEquivalent && permissions.includes(organizationWideEquivalent)
        );
        if (!permissions.includes(permission) && !hasOrganizationWideEquivalent) {
          return res.status(403).json({
            error: `Permission '${permission}' is not assigned by Seemplify Identity.`,
            code: 'PERMISSION_DENIED',
          });
        }

        const permissionScope = hasOrganizationWideEquivalent
          ? 'organization'
          : (req.organizationPermissionScopes?.[permission] || 'organization');
        if (['team', 'reports'].includes(permissionScope)) {
          req.hasTeamPermission = true;
          req.scopedEmployeeIds = req.teamPermissionRows.flatMap(row => row.directReports || row.directReportAccountIds || []);
          if (hasDepartmentHeadAccess) {
            req.hasDepartmentHeadAccess = true;
            req.scopedEmployeeIds = Array.from(new Set([
              ...(req.scopedEmployeeIds || []),
              ...(req.departmentHeadScope.directReports || []),
            ]));
          }
        } else if (permissionScope === 'department') {
          req.hasDepartmentHeadAccess = hasDepartmentHeadAccess;
          req.scopedEmployeeIds = req.departmentHeadScope.directReports || [];
        } else if (permissionScope === 'organization') {
          req.hasFullAccess = true;
        }
        return next();
      }

      // Owner has all permissions
      if (role === 'owner' || permissions.includes('*')) {
        req.hasFullAccess = true;
        return next();
      }

      // Admin has most permissions
      if (role === 'admin') {
        const adminPermissions = ['manage_leaves', 'approve_leaves', 'view_all_leaves', 'manage_policies'];
        if (adminPermissions.includes(permission)) {
          return next();
        }
      }

      // HR Manager has leave-specific permissions
      if (role === 'hr_manager') {
        const hrPermissions = ['approve_leaves', 'view_all_leaves'];
        if (hrPermissions.includes(permission)) {
          return next();
        }
      }

      // Check explicit organization permissions
      if (permissions.includes(permission)) {
        return next();
      }

      // Check team-based permissions (line_manager role)
      if (teamPermissions.includes(permission)) {
        req.hasTeamPermission = true;
        req.scopedEmployeeIds = req.teamPermissionRows.flatMap(row => row.directReports || row.directReportAccountIds || []);
        return next();
      }

      if (hasDepartmentHeadAccess && ['approve_leaves', 'view_team_leaves', 'view_direct_reports_leaves'].includes(permission)) {
        req.hasDepartmentHeadAccess = true;
        req.scopedEmployeeIds = req.departmentHeadScope.directReports || [];
        return next();
      }

      // Default permissions for all members
      const defaultPermissions = ['view_own_leaves', 'request_leaves'];
      if (defaultPermissions.includes(permission)) {
        return next();
      }

      return res.status(403).json({
        error: `Permission '${permission}' required. Check your organization role or line_manager role in team.`,
        code: 'PERMISSION_DENIED',
      });
    } catch (error) {
      console.error('Permission middleware error:', error);
      return res.status(500).json({
        error: 'Permission validation error',
        code: 'PERMISSION_ERROR',
      });
    }
  };
};

// Can `approverId` approve or reject `requesterId`'s leave request?
// SS-6: one rule for approve, reject, the detail view's buttons and queues
// (services/leaveDecisionAuthority.js): the routed approver, a manager or
// department head over the requester (from the Identity directory), or HR
// (Identity members.manage). Never the requester. The old claim-based checks
// read the requester's teams from the approver's own claims, which let any
// line manager approve any request, including their own.
const canApproveLeaveForUser = async (approverId, requesterId, organizationId, userinfo, options = {}) => {
  let directory = options.directory;
  if (directory === undefined) {
    try {
      directory = await fetchOrganizationDirectory(organizationId);
    } catch (error) {
      console.warn('Approval check: Identity directory unavailable, using signed team claims only:', error.message);
      directory = null;
    }
  }
  const decision = authorizeLeaveDecision({
    actorId: approverId,
    userinfo,
    organizationId,
    requesterId,
    request: options.request || {
      assignedApprover: options.assignedApproverId ? { userId: options.assignedApproverId, assignmentType: options.assignmentType } : null,
    },
    directory,
  });
  return { ...decision, canApprove: decision.allowed };
};

// Middleware to verify approval permission for specific leave request
const requireApprovalPermission = async (req, res, next) => {
  try {
    const { LeaveRequest } = require('../models');

    const requestId = req.params.id;
    if (!requestId) {
      return res.status(400).json({
        error: 'Leave request ID required',
        code: 'REQUEST_ID_REQUIRED',
      });
    }

    const leaveRequest = await LeaveRequest.findById(requestId);
    if (!leaveRequest) {
      return res.status(404).json({
        error: 'Leave request not found',
        code: 'REQUEST_NOT_FOUND',
      });
    }

    // Verify organization match
    if (leaveRequest.organizationId !== req.organizationId) {
      return res.status(403).json({
        error: 'Leave request belongs to different organization',
        code: 'ORG_MISMATCH',
      });
    }

    // Check approval permission
    const userinfo = req.user?.userinfo || req.user;
    const approvalCheck = await canApproveLeaveForUser(
      req.user.id,
      leaveRequest.userId,
      leaveRequest.organizationId,
      userinfo,
      { request: leaveRequest }
    );

    if (!approvalCheck.canApprove) {
      return res.status(403).json({
        error: approvalCheck.reason === 'self_approval_not_allowed'
          ? 'You cannot approve or reject your own leave request.'
          : `Cannot decide this request: ${approvalCheck.reason}. Only the assigned approver, a manager or department head over the employee, or HR can.`,
        code: 'APPROVAL_DENIED',
      });
    }

    // Store approval context for use in route handler
    req.leaveRequest = leaveRequest;
    req.approvalContext = approvalCheck;

    next();
  } catch (error) {
    console.error('Approval permission middleware error:', error);
    return res.status(500).json({
      error: 'Approval permission validation error',
      code: 'APPROVAL_ERROR',
    });
  }
};

module.exports = {
  requireOrganization,
  requireLeavePermission,
  canApproveLeaveForUser,
  requireApprovalPermission,
};
