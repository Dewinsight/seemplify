/**
 * Role-Based Access Control (RBAC) Middleware for Payroll
 * 
 * Roles and Permissions based on payroll-specific requirements:
 * 
 * 1. EMPLOYEE (Member)
 *    - View own payslips
 *    - View own compensation history
 *    - View own tax documents
 * 
 * 2. TEAM_LEAD
 *    - Everything Employee can do
 *    - View team's compensation (read-only)
 *    - Initiate bonus requests for team members
 *    - View team members' payslip summaries (not full payslips)
 * 
 * 3. LINE_MANAGER
 *    - Everything Team Lead can do
 *    - View team's compensation details
 *    - Request salary revisions for direct reports
 *    - Request overtime for direct reports
 *    - Approve bonus requests from direct reports
 * 
 * 4. HR_ADMIN: whoever runs payroll (owner, HR manager, or a person the owner
 *    gave the payroll administrator role). An organization admin is not one of
 *    them: they manage payroll settings (requirePayrollSettings) and see no pay.
 *    - Full access to all payroll data
 *    - Manage payroll runs
 *    - Configure salary grades
 *    - View all compensation (including sensitive data)
 *    - Admin-level reports
 */

// Use centralized OIDC config for userinfo validation when available
let getUserInfoFromOIDC = null;
try {
  const oidcConfig = require('../config/oidc');
  getUserInfoFromOIDC = oidcConfig.getUserInfo;
} catch (e) {
  // OIDC config not available, will use axios fallback
}

const axios = require('axios');
const { getIdentityProviderIssuerUrl } = require('../config/identityProvider');

// Validate Bearer token by calling IdP userinfo endpoint
const getUserInfoFromIdP = async (accessToken) => {
  // Try using OIDC client first (more reliable)
  if (getUserInfoFromOIDC) {
    try {
      return await getUserInfoFromOIDC(accessToken);
    } catch (oidcError) {
      console.warn('OIDC userinfo failed, falling back to axios:', oidcError.message);
    }
  }

  // Fallback to direct axios call
  const idpUrl = getIdentityProviderIssuerUrl('http://localhost:4000');
  const response = await axios.get(`${idpUrl}/oidc/userinfo`, {
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });
  return response.data;
};

// Permission definitions (Payroll-specific)
const PERMISSIONS = {
  // Payslip Permissions
  'payslip:view:own': ['employee', 'team_lead', 'line_manager', 'hr_admin'],
  'payslip:download:own': ['employee', 'team_lead', 'line_manager', 'hr_admin'],
  'payslip:view:team_summary': ['team_lead', 'line_manager', 'hr_admin'],
  'payslip:view:team_full': ['line_manager', 'hr_admin'],
  'payslip:view:all': ['hr_admin'],

  // Compensation Permissions
  'compensation:view:own': ['employee', 'team_lead', 'line_manager', 'hr_admin'],
  'compensation:view:team_summary': ['team_lead', 'line_manager', 'hr_admin'],
  'compensation:view:team_full': ['line_manager', 'hr_admin'],
  'compensation:manage:own': ['line_manager', 'hr_admin'],
  'compensation:manage:team': ['line_manager', 'hr_admin'],
  'compensation:manage:all': ['hr_admin'],

  // Bonus Request Permissions
  'bonus:request:team': ['team_lead', 'line_manager', 'hr_admin'],
  'bonus:approve:team': ['line_manager', 'hr_admin'],
  'bonus:view:all': ['hr_admin'],

  // Salary Revision Permissions
  'salary:propose:team': ['line_manager', 'hr_admin'],
  'salary:approve:team': ['hr_admin'],
  'salary:view:all': ['hr_admin'],

  // Overtime Permissions
  'overtime:request:team': ['line_manager', 'hr_admin'],
  'overtime:approve:team': ['hr_admin'],

  // Payroll Run Permissions
  'payrollrun:view': ['line_manager', 'hr_admin'],
  'payrollrun:manage': ['hr_admin'],
  'payrollrun:execute': ['hr_admin'],
  'payrollrun:approve': ['hr_admin'],

  // Tax Configuration Permissions
  'tax:configure': ['hr_admin'],
  'tax:view:all': ['hr_admin'],

  // Salary Grade Permissions
  'salarygrade:view': ['line_manager', 'hr_admin'],
  'salarygrade:manage': ['hr_admin'],
  'salarygrade:delete': ['hr_admin'],

  // Reports Permissions
  'report:view:team': ['line_manager', 'hr_admin'],
  'report:view:all': ['hr_admin'],
  'report:export': ['hr_admin'],

  // Admin Permissions
  'admin:settings': ['hr_admin'],
  'admin:reports': ['hr_admin'],
};

/**
 * Get user's effective role from session
 * Priority: HR Admin > Line Manager > Team Lead > Employee
 */
function getUserRole(user) {
  if (!user) return null;

  // Check organization role for HR admin (use CURRENT org, not first org)
  const currentOrg =
    user.currentOrganization ||
    user.userinfo?.current_organization ||
    user.userinfo?.currentOrganization;

  const currentOrgId = currentOrg?.id;
  const orgRole =
    currentOrg?.role ||
    user.organizationRole ||
    (currentOrgId && Array.isArray(user.organizations)
      ? user.organizations.find(o => o.id === currentOrgId)?.role
      : null) ||
    user.userinfo?.organizations?.[0]?.role;

  // The IdP's payroll permissions decide when they are present. Without them
  // (a token from before the permission matrix) the organization role does,
  // and it never makes an organization admin a payroll administrator.
  const central = claimedPermissions(user);
  if (central ? managesPayroll(central) : (orgRole === 'hr_manager' || orgRole === 'owner')) {
    return 'hr_admin';
  }

  // Check team roles from IdP claims
  const teams = user.idpTeams || user.teams || user.userinfo?.teams || [];
  
  // Check if user is a line manager in any team
  const isLineManager = teams.some(t => 
    t.role === 'line_manager' || 
    (t.isManager && t.role === 'line_manager')
  );
  if (isLineManager) return 'line_manager';

  // Check if user is a team lead in any team
  const isTeamLead = teams.some(t => t.role === 'team_lead');
  if (isTeamLead) return 'team_lead';

  // Default to employee
  return 'employee';
}

/**
 * Get user's direct reports from IdP claims
 */
function getDirectReports(user) {
  if (!user) return [];

  const teams = user.idpTeams || user.teams || user.userinfo?.teams || [];
  const teamPermissions = user.idpTeamPermissions || user.userinfo?.team_permissions || [];
  
  const directReportIds = new Set();

  // Get from teams where user is line_manager
  teams.forEach(team => {
    if ((team.role === 'line_manager' || team.isManager) && team.directReports) {
      team.directReports.forEach(id => directReportIds.add(id));
    }
  });

  // Get from team_permissions
  teamPermissions.forEach(tp => {
    if (tp.direct_reports) {
      tp.direct_reports.forEach(id => directReportIds.add(id));
    }
  });

  return Array.from(directReportIds);
}

/**
 * Get user's managed teams
 */
function getManagedTeams(user) {
  if (!user) return [];

  const teams = user.idpTeams || user.teams || user.userinfo?.teams || [];
  
  return teams.filter(t => 
    t.role === 'line_manager' || 
    t.role === 'team_lead' ||
    t.isManager
  );
}

/**
 * Get user's current organization
 */
function getCurrentOrganization(user) {
  if (!user) return null;

  return user.currentOrganization || 
         user.userinfo?.current_organization ||
         (user.organizations && user.organizations[0]);
}

/**
 * Check if user has a specific permission
 */
function claimedOrganization(user) {
  const current = getCurrentOrganization(user);
  const currentId = current?.id || current?._id?.toString?.();
  return (user.organizations || user.userinfo?.organizations || []).find((item) =>
    !currentId || String(item.id || item._id) === String(currentId)
  ) || current;
}

function claimedPermissions(user) {
  if (!user) return null;
  const organization = claimedOrganization(user);
  const permissionsByApp = organization?.authorization?.permissionsByApp || organization?.appPermissions;
  if (!permissionsByApp || !Object.prototype.hasOwnProperty.call(permissionsByApp, 'payroll-management')) return null;
  return new Set(permissionsByApp['payroll-management'] || []);
}

/**
 * Payroll for some countries only: { countries, permissions }, or null.
 * Identity takes the organization-wide payroll permissions out of such a
 * person's matrix and sends them here with their countries. Every guard in
 * this file reads the matrix, so they refuse; only the pay template routes
 * read this, and they filter by country (services/payCountryScope.js).
 */
function countryGrant(user) {
  const grant = user ? claimedOrganization(user)?.authorization?.payrollByCountry : null;
  if (!grant) return null;
  const countries = (Array.isArray(grant.countries) ? grant.countries : []).filter((code) => /^[A-Z]{2}$/.test(code));
  return { countries, permissions: new Set(countries.length && Array.isArray(grant.permissions) ? grant.permissions : []) };
}

/** Reads and changes everyone's pay: what "HR admin" means in payroll. */
function managesPayroll(centralPermissions) {
  return centralPermissions.has('compensation:manage:all') && centralPermissions.has('payrollrun:manage');
}

/** May run payroll and see everyone's pay (the check behind requireHRAdmin). */
function canManagePayroll(user) {
  return getUserRole(user) === 'hr_admin';
}

/**
 * May change payroll settings: tax setup, employer entities, currencies,
 * approval rules, file layouts. None of these shows anyone's pay.
 */
function canConfigurePayroll(user) {
  if (!user) return false;
  const central = claimedPermissions(user);
  if (central) return central.has('admin:settings');
  const role = getCurrentOrganization(user)?.role || user.organizationRole;
  return ['owner', 'admin', 'hr_manager'].includes(role);
}

function hasPermission(role, permission, user = null) {
  const centralPermissions = claimedPermissions(user);
  if (centralPermissions) return centralPermissions.has(permission);
  const allowedRoles = PERMISSIONS[permission];
  if (!allowedRoles) return false;
  return allowedRoles.includes(role);
}

/**
 * Check if user can access a specific user's data
 */
function canAccessUserData(requestingUser, targetUserId) {
  const role = getUserRole(requestingUser);
  const centralPermissions = claimedPermissions(requestingUser);
  
  // Organization-wide payroll access is authoritative when supplied by IdP.
  if (
    centralPermissions?.has('compensation:manage:all') ||
    centralPermissions?.has('payslip:view:all') ||
    (!centralPermissions && role === 'hr_admin')
  ) return true;
  
  // Can always access own data
  if (requestingUser.id === targetUserId || requestingUser.sub === targetUserId) {
    return true;
  }
  
  // Line managers can access direct reports
  if (
    centralPermissions?.has('compensation:view:team_full') ||
    centralPermissions?.has('payslip:view:team_full') ||
    (!centralPermissions && role === 'line_manager')
  ) {
    const directReports = getDirectReports(requestingUser);
    return directReports.includes(targetUserId);
  }
  
  return false;
}

/**
 * Middleware: Require authentication
 * Supports both session-based auth and Bearer token validation via IdP
 */
const requireAuth = async (req, res, next) => {
  try {
    // 1. Check for session-based authentication first
    if (req.session?.user) {
      req.userRole = getUserRole(req.session.user);
      req.directReports = getDirectReports(req.session.user);
      req.managedTeams = getManagedTeams(req.session.user);
      req.currentOrganization = getCurrentOrganization(req.session.user);
      return next();
    }

    // 2. Check for Bearer token in Authorization header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const accessToken = authHeader.substring(7);

      try {
        // Verify token with Identity Provider
        const userinfo = await getUserInfoFromIdP(accessToken);

        // Create session user from userinfo
        req.session.user = {
          id: userinfo.sub,
          sub: userinfo.sub,
          email: userinfo.email,
          name: userinfo.name,
          organizations: userinfo.organizations || [],
          teams: userinfo.teams || [],
          idpTeams: userinfo.teams || [],
          currentOrganization: userinfo.current_organization || userinfo.currentOrganization,
          userinfo,
          accessToken,
        };

        // Attach role and permissions
        req.userRole = getUserRole(req.session.user);
        req.directReports = getDirectReports(req.session.user);
        req.managedTeams = getManagedTeams(req.session.user);
        req.currentOrganization = getCurrentOrganization(req.session.user);

        return next();
      } catch (tokenError) {
        console.error('Token verification failed:', tokenError.message);
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired access token',
          code: 'INVALID_TOKEN'
        });
      }
    }

    // No authentication found
    return res.status(401).json({
      success: false,
      error: 'Authentication required',
      code: 'AUTH_REQUIRED'
    });
  } catch (error) {
    console.error('Auth middleware error:', error);
    return res.status(500).json({
      success: false,
      error: 'Authentication error',
      code: 'AUTH_ERROR'
    });
  }
};

/**
 * Middleware: Require specific permission
 */
const requirePermission = (permission) => {
  return (req, res, next) => requireAuth(req, res, () => {
    if (!req.session?.user) return; // requireAuth already responded

    const role = getUserRole(req.session.user);
    
    if (!hasPermission(role, permission, req.session.user)) {
      return res.status(403).json({
        success: false,
        error: `Permission denied: ${permission}`,
        code: 'PERMISSION_DENIED',
        requiredPermission: permission,
        userRole: role
      });
    }

    req.userRole = role;
    req.directReports = getDirectReports(req.session.user);
    req.managedTeams = getManagedTeams(req.session.user);
    req.currentOrganization = getCurrentOrganization(req.session.user);
    
    next();
  });
};

/**
 * Middleware: Require one of multiple permissions
 */
const requireAnyPermission = (...permissions) => {
  return (req, res, next) => requireAuth(req, res, () => {
    if (!req.session?.user) return; // requireAuth already responded

    const role = getUserRole(req.session.user);
    const hasAny = permissions.some(p => hasPermission(role, p, req.session.user));
    
    if (!hasAny) {
      return res.status(403).json({
        success: false,
        error: 'Permission denied',
        code: 'PERMISSION_DENIED',
        requiredPermissions: permissions,
        userRole: role
      });
    }

    req.userRole = role;
    req.directReports = getDirectReports(req.session.user);
    req.managedTeams = getManagedTeams(req.session.user);
    req.currentOrganization = getCurrentOrganization(req.session.user);
    
    next();
  });
};

/**
 * Middleware: Require access to target user's data
 */
const requireUserAccess = (getUserId) => {
  return (req, res, next) => requireAuth(req, res, () => {
    if (!req.session?.user) return; // requireAuth already responded

    const targetUserId = typeof getUserId === 'function' 
      ? getUserId(req) 
      : req.params[getUserId] || req.params.userId;

    if (!canAccessUserData(req.session.user, targetUserId)) {
      return res.status(403).json({
        success: false,
        error: 'Access denied to this user\'s data',
        code: 'USER_ACCESS_DENIED'
      });
    }

    req.userRole = getUserRole(req.session.user);
    req.targetUserId = targetUserId;
    
    next();
  });
};

/**
 * Middleware: Require HR Admin role
 */
const requireHRAdmin = (req, res, next) => requireAuth(req, res, () => {
  if (!req.session?.user) return; // requireAuth already responded

  const role = getUserRole(req.session.user);

  if (!canManagePayroll(req.session.user)) {
    return res.status(403).json({
      success: false,
      error: 'HR Admin access required',
      code: 'HR_ADMIN_REQUIRED',
      userRole: role
    });
  }

  req.userRole = role;
  req.directReports = getDirectReports(req.session.user);
  req.managedTeams = getManagedTeams(req.session.user);
  req.currentOrganization = getCurrentOrganization(req.session.user);
  next();
});

/**
 * Middleware: runs payroll, for every country or for some. req.payCountries
 * is null for every country, else the list; the route must apply it.
 */
const requirePayrollHR = (req, res, next) => requireAuth(req, res, () => {
  if (!req.session?.user) return undefined; // requireAuth already responded
  const grant = countryGrant(req.session.user);
  if (!grant) {
    req.payCountries = null;
    return requireHRAdmin(req, res, next);
  }
  if (!managesPayroll(grant.permissions)) {
    return res.status(403).json({ success: false, error: 'HR Admin access required', code: 'HR_ADMIN_REQUIRED', userRole: req.userRole });
  }
  req.payCountries = grant.countries;
  return next();
});

/**
 * Middleware: Require access to payroll settings (not to anyone's pay)
 */
const requirePayrollSettings = (req, res, next) => requireAuth(req, res, () => {
  if (!req.session?.user) return; // requireAuth already responded
  if (!canConfigurePayroll(req.session.user)) {
    return res.status(403).json({
      success: false,
      error: 'You do not have access to payroll settings.',
      code: 'PAYROLL_SETTINGS_REQUIRED'
    });
  }
  next();
});

/**
 * Middleware: Require Line Manager role or higher
 */
const requireManager = (req, res, next) => requireAuth(req, res, () => {
  if (!req.session?.user) return; // requireAuth already responded

  const role = getUserRole(req.session.user);
  
  const centralPermissions = claimedPermissions(req.session.user);
  const allowed = centralPermissions
    ? ['compensation:view:team_full', 'report:view:team', 'compensation:manage:team']
      .some((permission) => centralPermissions.has(permission))
    : role === 'line_manager' || role === 'hr_admin';

  if (!allowed) {
    return res.status(403).json({
      success: false,
      error: 'Manager access required',
      code: 'MANAGER_REQUIRED',
      userRole: role
    });
  }

  req.userRole = role;
  req.directReports = getDirectReports(req.session.user);
  req.managedTeams = getManagedTeams(req.session.user);
  req.currentOrganization = getCurrentOrganization(req.session.user);
  
  next();
});

/**
 * Middleware: Require Team Lead role or higher
 */
const requireTeamLead = (req, res, next) => requireAuth(req, res, () => {
  if (!req.session?.user) return; // requireAuth already responded

  const role = getUserRole(req.session.user);
  
  const centralPermissions = claimedPermissions(req.session.user);
  const allowed = centralPermissions
    ? ['compensation:view:team_summary', 'bonus:request:team', 'report:view:team']
      .some((permission) => centralPermissions.has(permission))
    : role === 'team_lead' || role === 'line_manager' || role === 'hr_admin';

  if (!allowed) {
    return res.status(403).json({
      success: false,
      error: 'Team Lead access required',
      code: 'TEAM_LEAD_REQUIRED',
      userRole: role
    });
  }

  req.userRole = role;
  req.directReports = getDirectReports(req.session.user);
  req.managedTeams = getManagedTeams(req.session.user);
  req.currentOrganization = getCurrentOrganization(req.session.user);
  
  next();
});

module.exports = {
  PERMISSIONS,
  getUserRole,
  getDirectReports,
  getManagedTeams,
  getCurrentOrganization,
  claimedPermissions,
  countryGrant,
  managesPayroll,
  hasPermission,
  canAccessUserData,
  requireAuth,
  requirePermission,
  requireAnyPermission,
  requireUserAccess,
  requireHRAdmin,
  requirePayrollHR,
  requirePayrollSettings,
  canManagePayroll,
  canConfigurePayroll,
  requireManager,
  requireTeamLead
};



