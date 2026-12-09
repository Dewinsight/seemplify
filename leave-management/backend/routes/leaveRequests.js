const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');

const { LeaveRequest, LeaveBalance, LeavePolicy } = require('../models');
const {
  requireAuth,
  requireOrganization,
  requireLeavePermission,
  canApproveLeaveForUser,
  requireApprovalPermission,
  createLeaveRequestLimiter,
  approvalLimiter,
  asyncHandler,
  AppError,
} = require('../middleware');
const {
  calculateLeaveDays,
  isRangeTooLong,
  MAX_RANGE_DAYS,
  calculateLeaveDayBreakdown,
  validateLeaveDates,
  findApprover,
} = require('../services/leaveCalculations');
const {
  toApprovalRouteRecord,
  listEmployeesWithoutLineManager,
  resolveHrRecipients,
} = require('../services/approvalRouting');
const { isOrganizationHr, isLeaveHrApprover, subjectsUnderAuthority } = require('../services/leaveDecisionAuthority');
const {
  logAudit,
  logLeaveRequestCreated,
  logLeaveRequestApproved,
  logLeaveRequestRejected,
  logLeaveRequestCancelled,
} = require('../services/auditService');
const emailService = require('../services/emailService');
const { queueLeaveEvent } = require('../services/attendanceIntegrationService');
const { normalizeLeaveTypeKey } = require('../services/leaveEntitlementService');
const { fetchOrganizationDirectory, fetchOrganizationRoster } = require('../services/rosterService');
const { findHolidayOvercharges, CHARGED_STATUSES } = require('../services/holidayOverchargeService');
const { findRelieverLeave, listColleagues, relieverRequirement, resolveReliever } = require('../services/relieverService');
const { buildCalendarAnalytics, daysInRange } = require('../services/calendarAnalyticsService');
// Module object (not destructured) so tests can force the standalone path.
const persistence = require('../services/leaveRequestPersistence');

const { persistLeaveRequestAndBalance, runWithTransactionFallback } = persistence;

// Apply auth and org middleware to all routes
router.use(requireAuth);
router.use(requireOrganization);

// Employees the signed-in user manages (teams and teams below them, plus
// departments they head), from the Identity directory; falls back to the
// direct reports in their own signed team claims if Identity is unavailable.
async function decisionScope(req, userinfo) {
  try {
    const directory = await fetchOrganizationDirectory(req.organizationId);
    return subjectsUnderAuthority({ actorId: req.user.id, userinfo, organizationId: req.organizationId, directory });
  } catch (error) {
    console.warn('Approval queue: Identity directory unavailable, using signed team claims only:', error.message);
    const subjects = new Set();
    for (const team of userinfo?.teams || []) {
      if (team.organizationId !== req.organizationId || !['line_manager', 'team_lead'].includes(team.role)) continue;
      (team.directReports || []).forEach((id) => { if (String(id) !== String(req.user.id)) subjects.add(String(id)); });
    }
    return subjects;
  }
}

function collectLineManagerRecipients(userinfo, organizationId, teamId, requesterId) {
  const teams = (userinfo?.teams || []).filter(team => {
    const orgMatch = team.organizationId === organizationId;
    const teamMatch = teamId ? team.id === teamId : true;
    return orgMatch && teamMatch;
  });

  const recipientsByEmail = new Map();

  for (const team of teams) {
    const email = String(team.managerEmail || '').trim();
    if (!email) continue;

    const managerId = team.managerId ? String(team.managerId) : null;
    if (managerId && managerId === String(requesterId)) continue;

    const key = email.toLowerCase();
    if (recipientsByEmail.has(key)) continue;

    recipientsByEmail.set(key, {
      userId: managerId,
      userName: team.managerName || 'Line Manager',
      userEmail: email,
      teamId: team.id || null,
      teamName: team.name || null,
      assignmentType: 'line_manager',
    });
  }

  return Array.from(recipientsByEmail.values());
}

async function runPostSaveEffect(label, leaveRequest, effect) {
  try {
    await effect();
  } catch (error) {
    // Request id, message and stack only: no requester name or email in logs.
    console.error(`Leave request ${leaveRequest._id} saved but ${label} failed:`, error?.stack || error?.message);
  }
}

// Get all leave requests for current user
router.get('/', asyncHandler(async (req, res) => {
  const { status, leaveType, startDate, endDate, page = 1, limit = 20 } = req.query;

  const query = {
    userId: req.user.id,
    organizationId: req.organizationId,
  };

  if (status) query.status = status;
  if (leaveType) query.leaveType = leaveType;
  if (startDate) query.startDate = { $gte: new Date(startDate) };
  if (endDate) query.endDate = { $lte: new Date(endDate) };

  const skip = (parseInt(page) - 1) * parseInt(limit);

  const [requests, total] = await Promise.all([
    LeaveRequest.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit)),
    LeaveRequest.countDocuments(query),
  ]);

  res.json({
    requests,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit)),
    },
  });
}));

// Get pending approvals for current user (as approver)
router.get('/approvals',
  requireLeavePermission('approve_leaves'),
  asyncHandler(async (req, res) => {
    const { page = 1, limit = 20 } = req.query;

    const userinfo = req.user?.userinfo || req.user;
    const query = {
      organizationId: req.organizationId,
      status: 'pending',
    };

    // SS-6: the queue follows the same rule as approve/reject
    // (services/leaveDecisionAuthority.js), so nobody sees a request they
    // cannot act on, and never their own. HR (members.manage +
    // approve_all_leaves) sees every pending request in the organization,
    // including ones routed to HR or with no approver at all (older requests
    // included): a query-time fallback, so nothing pending can hang unseen.
    query.userId = { $ne: req.user.id };
    if (!isLeaveHrApprover(userinfo, req.organizationId)) {
      const scope = await decisionScope(req, userinfo);
      query.$or = [
        { 'approvalRoute.approverId': req.user.id },
        { 'assignedApprover.userId': req.user.id },
      ];
      if (scope.size > 0) query.$or.push({ userId: { $in: Array.from(scope) } });
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [requests, total] = await Promise.all([
      LeaveRequest.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      LeaveRequest.countDocuments(query),
    ]);

    res.json({
      requests,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  })
);

// Get team leave requests (for managers/admins)
router.get('/team',
  requireLeavePermission('view_team_leaves'),
  asyncHandler(async (req, res) => {
    const { status, startDate, endDate, page = 1, limit = 20 } = req.query;

    const userinfo = req.user?.userinfo || req.user;
    const query = {
      organizationId: req.organizationId,
    };

    // If not full access, filter to team members
    if (!req.hasFullAccess && (req.hasCentralAuthorization || (req.organizationRole !== 'admin' && req.organizationRole !== 'hr_manager'))) {
      if (req.hasDepartmentHeadAccess) {
        query.userId = { $in: req.scopedEmployeeIds || [] };
      } else {
      const userTeams = (userinfo.teams || []).filter(
        t => t.organizationId === req.organizationId && 
             (t.role === 'line_manager' || t.role === 'team_lead' || t.isManager)
      );
      
      const directReports = new Set();
      for (const team of userTeams) {
        if (team.directReports && Array.isArray(team.directReports)) {
          team.directReports.forEach(id => directReports.add(id));
        }
      }

      for (const subject of await decisionScope(req, userinfo)) directReports.add(subject);
      query.$or = [
        { 'approvalRoute.approverId': req.user.id },
        { 'assignedApprover.userId': req.user.id },
      ];
      if (directReports.size > 0) {
        query.$or.push({ userId: { $in: Array.from(directReports) } });
      }
      }
    }

    if (status) query.status = status;
    if (startDate) query.startDate = { $gte: new Date(startDate) };
    if (endDate) query.endDate = { $lte: new Date(endDate) };

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [requests, total] = await Promise.all([
      LeaveRequest.find(query)
        .sort({ startDate: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      LeaveRequest.countDocuments(query),
    ]);

    res.json({
      requests,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  })
);

// Get all leave requests for admin/HR manager (with team filtering)
router.get('/all',
  requireLeavePermission('view_all_leaves'),
  asyncHandler(async (req, res) => {
    const { status, leaveType, startDate, endDate, teamId, userId, page = 1, limit = 50 } = req.query;

    const query = {
      organizationId: req.organizationId,
    };

    // Only admins and HR managers can use this endpoint
    if (!req.hasFullAccess && (req.hasCentralAuthorization || (req.organizationRole !== 'admin' && req.organizationRole !== 'hr_manager'))) {
      return res.status(403).json({
        error: 'Admin or HR Manager role required',
        code: 'PERMISSION_DENIED',
      });
    }

    if (status) query.status = status;
    if (leaveType) query.leaveType = leaveType;
    if (teamId) query.teamId = teamId;
    if (userId) query.userId = userId;
    if (startDate) query.startDate = { $gte: new Date(startDate) };
    if (endDate) query.endDate = { $lte: new Date(endDate) };

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [requests, total] = await Promise.all([
      LeaveRequest.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      LeaveRequest.countDocuments(query),
    ]);

    res.json({
      requests,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  })
);

// Management calendar: organization requests plus workforce coverage analytics.
router.get('/calendar/organization', requireLeavePermission('view_all_leaves'), asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate) {
    throw new AppError('startDate and endDate are required', 400, 'INVALID_PARAMS');
  }
  try {
    daysInRange(startDate, endDate);
  } catch (error) {
    throw new AppError(error.message, 400, 'INVALID_DATE_RANGE');
  }

  const [rawRequests, roster] = await Promise.all([
    LeaveRequest.find({
      organizationId: req.organizationId,
      status: { $in: ['pending', 'approved'] },
      startDate: { $lte: new Date(endDate) },
      endDate: { $gte: new Date(startDate) },
    }).select('userId userName userEmail leaveType leaveTypeName startDate endDate numberOfDays status teamId teamName reason assignedApprover approvedBy createdAt timezone').sort({ startDate: 1 }).lean(),
    fetchOrganizationRoster(req.organizationId),
  ]);
  const rosterByUserId = new Map(roster.map((member) => [String(member.userId), member]));
  const requests = rawRequests.map((request) => {
    const member = rosterByUserId.get(String(request.userId));
    const teamIds = new Set(member?.teamIds || []);
    for (const assignment of member?.teamAssignments || []) {
      if (assignment?.teamId) teamIds.add(String(assignment.teamId));
    }
    if (request.teamId) teamIds.add(String(request.teamId));
    return { ...request, teamIds: Array.from(teamIds) };
  });

  res.json({
    requests,
    ...buildCalendarAnalytics({ startDate, endDate, roster, requests }),
  });
}));

// Personal calendar: only the signed-in employee's active leave requests.
router.get('/calendar', asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  if (!startDate || !endDate) {
    throw new AppError('startDate and endDate are required', 400, 'INVALID_PARAMS');
  }

  const query = {
    organizationId: req.organizationId,
    userId: req.user.id,
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: new Date(endDate) },
    endDate: { $gte: new Date(startDate) },
  };

  const requests = await LeaveRequest.find(query)
    .select('userId userName userEmail leaveType leaveTypeName startDate endDate numberOfDays status teamName reason assignedApprover approvedBy createdAt timezone')
    .sort({ startDate: 1 });

  res.json({ requests });
}));

// SS-6: who will approve the signed-in employee's next request.
// Uses exactly the same resolver as POST / so the preview cannot disagree
// with the routing stored on submission.
router.get('/approval-route', asyncHandler(async (req, res) => {
  const userinfo = req.user?.userinfo || req.user;
  const teamId = req.query.teamId ? String(req.query.teamId) : null;
  const assignment = await findApprover(req.user.id, req.organizationId, userinfo, teamId);
  res.json({ route: toApprovalRouteRecord(assignment.route) });
}));

// HR: Seemplify Identity members.manage in this organization (legacy tokens
// without the central permission matrix: owner/admin/hr_manager). Same
// definition as approval decisions (services/leaveDecisionAuthority.js).
function hasOrganizationHrAccess(req) {
  return isOrganizationHr(req.user?.userinfo || req.user, req.organizationId);
}

// SS-6: HR-only list of employees whose requests do not reach a line manager.
router.get('/reporting-lines/no-line-manager',
  requireLeavePermission('view_all_leaves'),
  asyncHandler(async (req, res) => {
    if (!hasOrganizationHrAccess(req)) {
      return res.status(403).json({
        error: 'HR or organization administrator access required',
        code: 'PERMISSION_DENIED',
      });
    }

    let directory;
    try {
      directory = await fetchOrganizationDirectory(req.organizationId);
    } catch (error) {
      throw new AppError('Seemplify Identity is unavailable. Try again shortly.', 503, 'IDP_UNAVAILABLE');
    }

    const employees = listEmployeesWithoutLineManager(directory);
    res.json({
      organizationId: req.organizationId,
      totalMembers: directory.memberships.length,
      employees,
    });
  })
);
// Preview how many days a request would deduct, using the organization's
// working days, timezone and holidays (SS-3).
router.get('/preview', asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  if (!startDate || !endDate) {
    throw new AppError('startDate and endDate are required', 400, 'INVALID_PARAMS');
  }
  if (Number.isNaN(new Date(startDate).getTime()) || Number.isNaN(new Date(endDate).getTime())) {
    throw new AppError('startDate and endDate must be valid dates', 400, 'INVALID_PARAMS');
  }
  if (new Date(startDate) > new Date(endDate)) {
    throw new AppError('Start date must be before or equal to end date', 400, 'INVALID_PARAMS');
  }
  if (isRangeTooLong(startDate, endDate)) {
    throw new AppError(`Leave dates can span at most ${MAX_RANGE_DAYS} days`, 400, 'RANGE_TOO_LONG');
  }

  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
  const { numberOfDays, excludedHolidays } = calculateLeaveDayBreakdown(startDate, endDate, policy);

  res.json({ numberOfDays, excludedHolidays });
}));

// List charged requests that included a holiday and were deducted too many
// days, so HR can correct balances (SS-3).
router.get('/holiday-overcharges', requireLeavePermission('manage_leaves'), asyncHandler(async (req, res) => {
  const year = req.query.year ? Number(req.query.year) : new Date().getUTCFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new AppError('year must be between 2000 and 2100', 400, 'INVALID_PARAMS');
  }
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
  const requests = await LeaveRequest.find({
    organizationId: req.organizationId,
    status: { $in: CHARGED_STATUSES },
    startDate: { $gte: new Date(Date.UTC(year, 0, 1)), $lt: new Date(Date.UTC(year + 1, 0, 1)) },
  })
    .select('userId userName userEmail leaveType leaveTypeName startDate endDate numberOfDays status')
    .sort({ startDate: -1 })
    .lean();

  const overcharges = findHolidayOvercharges(requests, policy);
  res.json({
    year,
    overcharges,
    totalOverchargedDays: overcharges.reduce((sum, item) => sum + item.overchargedDays, 0),
  });
}));

// HR corrects one request charged for a holiday: the request's day count and the
// balance change together, once, with an audit entry, and the request drops off
// the Holiday corrections list (SS-3 review).
router.post('/:id/holiday-correction', requireLeavePermission('manage_leaves'), asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Leave request not found', 404, 'REQUEST_NOT_FOUND');
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);

  const { result } = await runWithTransactionFallback(async (session) => {
    let requestQuery = LeaveRequest.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (session) requestQuery = requestQuery.session(session);
    const leaveRequest = await requestQuery;
    if (!leaveRequest) throw new AppError('Leave request not found', 404, 'REQUEST_NOT_FOUND');
    if (!CHARGED_STATUSES.includes(leaveRequest.status)) {
      throw new AppError('Only pending or approved requests can be corrected', 409, 'NOTHING_TO_CORRECT');
    }

    const [correction] = findHolidayOvercharges([leaveRequest], policy);
    if (!correction) throw new AppError('This request is already charged correctly', 409, 'NOTHING_TO_CORRECT');

    let balanceQuery = LeaveBalance.findOne({
      userId: leaveRequest.userId,
      organizationId: leaveRequest.organizationId,
      year: new Date(leaveRequest.startDate).getFullYear(),
    });
    if (session) balanceQuery = balanceQuery.session(session);
    const balance = await balanceQuery;
    if (!balance) throw new AppError('Leave balance not found', 404, 'BALANCE_NOT_FOUND');

    if (leaveRequest.status === 'approved') balance.restoreBalance(leaveRequest.leaveType, correction.overchargedDays);
    else balance.releaseReservation(leaveRequest.leaveType, correction.overchargedDays);

    const details = `Holiday correction: ${correction.chargedDays} to ${correction.correctDays} days `
      + `(${correction.excludedHolidays.map((holiday) => holiday.name || holiday.date).join(', ')})`;
    const previousDays = leaveRequest.numberOfDays;
    leaveRequest.numberOfDays = correction.correctDays;
    leaveRequest.addAuditLog('updated', req.user.id, req.user.name, details);
    await leaveRequest.save({ session });
    try {
      await balance.save({ session });
    } catch (error) {
      // Without a transaction, undo the request change so it is never corrected
      // without its balance. A transaction rolls both back on its own.
      if (!session) {
        leaveRequest.numberOfDays = previousDays;
        leaveRequest.auditLog.pop();
        await leaveRequest.save();
      }
      throw error;
    }
    return { leaveRequest, correction, details };
  }).catch((error) => {
    // Two people correcting the same request at once: the second one loses.
    if (error?.code === 112 || error?.codeName === 'WriteConflict' || error?.errorLabels?.includes?.('TransientTransactionError')) {
      throw new AppError('This request was just corrected by someone else', 409, 'NOTHING_TO_CORRECT');
    }
    throw error;
  });

  await logAudit({
    action: 'leave_request_updated',
    resourceType: 'LeaveRequest',
    resourceId: String(result.leaveRequest._id),
    organizationId: req.organizationId,
    performedBy: req.user.id,
    performedByName: req.user.name,
    performedByEmail: req.user.email,
    details: `${result.details} for ${result.leaveRequest.userName || result.leaveRequest.userEmail}`,
    req,
  });

  res.json({
    requestId: String(result.leaveRequest._id),
    previousDays: result.correction.chargedDays,
    numberOfDays: result.correction.correctDays,
    daysReturned: result.correction.overchargedDays,
  });
}));

// Colleagues an employee can name as their reliever, and whether HR has made
// it off, optional or required (SS-5). Only ids and names are shared.
router.get('/relievers', asyncHandler(async (req, res) => {
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
  const requirement = relieverRequirement(policy);
  if (requirement === 'off') return res.json({ requirement, colleagues: [] });
  try {
    const roster = await fetchOrganizationRoster(req.organizationId);
    res.json({ requirement, colleagues: listColleagues(roster, req.user.id) });
  } catch (error) {
    // Identity unavailable: say so, so the form can explain instead of hiding the picker.
    res.json({ requirement, colleagues: [], unavailable: true });
  }
}));

// Whether a chosen reliever is already on leave during the dates (SS-5).
router.get('/relievers/:userId/leave', asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;
  if (!startDate || !endDate || Number.isNaN(new Date(startDate).getTime()) || Number.isNaN(new Date(endDate).getTime())) {
    throw new AppError('startDate and endDate must be valid dates', 400, 'INVALID_PARAMS');
  }
  const periods = await findRelieverLeave(LeaveRequest, req.organizationId, req.params.userId, startDate, endDate);
  // Only yes or no: a colleague's leave dates are not shared.
  res.json({ onLeave: periods.length > 0 });
}));

// Get single leave request
router.get('/:id', asyncHandler(async (req, res) => {
  const request = await LeaveRequest.findById(req.params.id);

  if (!request) {
    throw new AppError('Leave request not found', 404, 'NOT_FOUND');
  }

  // Verify organization match
  if (request.organizationId !== req.organizationId) {
    throw new AppError('Access denied', 403, 'ACCESS_DENIED');
  }

  const userinfo = req.user?.userinfo || req.user;
  let directory = null;
  try {
    directory = await fetchOrganizationDirectory(req.organizationId);
  } catch (error) {
    console.warn('Leave request view: Identity directory unavailable, using signed claims only:', error.message);
  }
  // SS-6: one rule for approve, reject and the buttons shown here.
  const decision = await canApproveLeaveForUser(req.user.id, request.userId, request.organizationId, userinfo, {
    request,
    directory,
  });

  // Verify access (own request, view permission, or someone who may decide it)
  if (request.userId !== req.user.id && !decision.canApprove) {
    // Check if user has permission to view others' requests
    const centrallyScopedIds = new Set((req.teamPermissionRows || [])
      .flatMap((row) => row.directReports || row.directReportAccountIds || [])
      .map(String));
    const centralCanView = req.hasCentralAuthorization && (
      req.organizationPermissions?.includes('view_all_leaves') ||
      ((req.organizationPermissions?.includes('view_team_leaves') ||
        req.organizationPermissions?.includes('view_direct_reports_leaves')) &&
        centrallyScopedIds.has(String(request.userId)))
    );
    const hasPermission = req.hasFullAccess || centralCanView ||
      (!req.hasCentralAuthorization && (
        req.organizationRole === 'admin' ||
        req.organizationRole === 'hr_manager' ||
        // Team/department viewers only see people they manage (previously
        // any team permission exposed every request in the organization).
        ((req.hasDepartmentHeadAccess || req.teamPermissions?.includes('view_team_leaves')) &&
          (centrallyScopedIds.has(String(request.userId)) ||
            (req.departmentHeadScope?.directReports || []).map(String).includes(String(request.userId))))
      ));

    if (!hasPermission) {
      throw new AppError('Access denied', 403, 'ACCESS_DENIED');
    }
  }

  const canDecide = request.status === 'pending' && Boolean(decision.canApprove);
  res.json({
    request,
    permissions: {
      canApprove: canDecide,
      canReject: canDecide,
    },
  });
}));

// Create leave request
router.post('/',
  createLeaveRequestLimiter,
  asyncHandler(async (req, res) => {
    const { startDate, endDate, reason, teamId } = req.body;
    const leaveType = normalizeLeaveTypeKey(req.body.leaveType);

    // Validate required fields
    if (!leaveType || !startDate || !endDate) {
      throw new AppError('leaveType, startDate, and endDate are required', 400, 'VALIDATION_ERROR');
    }

    // Get policy for validation
    const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
    const leaveTypeDefinition = policy.getLeaveType(leaveType);
    if (!leaveTypeDefinition) {
      throw new AppError('This leave type is not available for requests', 400, 'LEAVE_TYPE_NOT_AVAILABLE');
    }

    if (isRangeTooLong(startDate, endDate)) {
      throw new AppError(`Leave dates can span at most ${MAX_RANGE_DAYS} days`, 400, 'RANGE_TOO_LONG');
    }

    // Validate dates
    const validation = validateLeaveDates(startDate, endDate, policy, {
      maxConsecutiveDays: leaveTypeDefinition.effectiveMaxConsecutiveDays,
      leaveTypeName: leaveTypeDefinition.name,
    });
    if (!validation.isValid) {
      throw new AppError(validation.errors.join(', '), 400, 'VALIDATION_ERROR');
    }

    const numberOfDays = validation.numberOfDays;

    // Get or create balance
    const balance = await LeaveBalance.findOrCreate(
      req.user.id,
      req.user.email,
      req.user.name,
      req.organizationId,
      new Date(startDate).getFullYear()
    );

    // Check balance
    const balanceCheck = balance.hasBalance(leaveType, numberOfDays);
    if (!balanceCheck.hasBalance) {
      throw new AppError(balanceCheck.reason, 400, 'INSUFFICIENT_BALANCE');
    }

    // Check for overlapping requests
    const overlaps = await LeaveRequest.findOverlapping(
      req.user.id,
      req.organizationId,
      new Date(startDate),
      new Date(endDate)
    );

    if (overlaps.length > 0) {
      throw new AppError(
        'Leave request overlaps with existing request(s)',
        400,
        'OVERLAP_ERROR'
      );
    }

    // Reliever (SS-5): checked against the policy and the organization roster
    const needsRoster = relieverRequirement(policy) !== 'off'
      && (req.body.relieverUserId || relieverRequirement(policy) === 'required');
    let relieverRoster = [];
    if (needsRoster) {
      try {
        relieverRoster = await fetchOrganizationRoster(req.organizationId);
      } catch (error) {
        throw new AppError('We could not check your colleagues right now. Try again shortly.', 503, 'IDP_UNAVAILABLE');
      }
    }
    const relieverCheck = resolveReliever({
      policy,
      roster: relieverRoster,
      relieverUserId: req.body.relieverUserId,
      requesterId: req.user.id,
    });
    if (relieverCheck.error) {
      throw new AppError(relieverCheck.error, 400, relieverCheck.code);
    }


    // Find approver: line manager → manager of the team above → HR (SS-6).
    // The preview endpoint (GET /approval-route) uses the same resolver.
    const userinfo = req.user?.userinfo || req.user;
    // One Identity directory read for both routing and HR notification.
    let directory = null;
    try {
      directory = await fetchOrganizationDirectory(req.organizationId);
    } catch (error) {
      console.warn('Leave request: Identity directory unavailable, routing from OIDC team claims only:', error.message);
    }
    const approverAssignment = await findApprover(
      req.user.id,
      req.organizationId,
      userinfo,
      teamId,
      { directory }
    );
    const approvalRoute = toApprovalRouteRecord(approverAssignment.route);

    // Get user's team info
    const userTeam = (userinfo.teams || []).find(
      t => t.organizationId === req.organizationId &&
           (teamId ? t.id === teamId : true)
    ) || (approverAssignment.route.startTeam
      ? { id: approverAssignment.route.startTeam.id, name: approverAssignment.route.startTeam.name }
      : null);

    // Create leave request
    const leaveRequest = new LeaveRequest({
      userId: req.user.id,
      userEmail: req.user.email,
      userName: req.user.name,
      organizationId: req.organizationId,
      organizationName: req.organizationName,
      teamId: userTeam?.id,
      teamName: userTeam?.name,
      teamHierarchyPath: userTeam?.hierarchyPath || [],
      leaveType,
      leaveTypeName: leaveTypeDefinition.name,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      numberOfDays,
      reason,
      reliever: relieverCheck.reliever || undefined,
      handoverNote: relieverCheck.reliever ? String(req.body.handoverNote || '').trim().slice(0, 1000) || undefined : undefined,
      timezone: policy.timezone,
      status: policy.requiresApprovalForType(leaveType) ? 'pending' : 'approved',
      assignedApprover: approverAssignment.approverId ? {
        userId: approverAssignment.approverId,
        userName: approverAssignment.approverName,
        userEmail: approverAssignment.approverEmail,
        teamId: approverAssignment.teamId,
        assignedAt: new Date(),
        assignmentType: approverAssignment.assignmentType,
      } : null,
      approvalRoute,
    });

    // Add audit log
    leaveRequest.addAuditLog(
      'created',
      req.user.id,
      req.user.name,
      `Leave request created, assigned to ${approvalRoute.label} (${approvalRoute.rule})`
    );

    // Reserve balance for pending request
    balance.reserveBalance(leaveType, numberOfDays);
    if (leaveRequest.status === 'approved') balance.useBalance(leaveType, numberOfDays);

    // Use a transaction on replica sets and a compensating write on the
    // standalone MongoDB topology used by the production core stack.
    await persistLeaveRequestAndBalance(leaveRequest, balance);

    // The request is stored from here on: side effects are logged, never surfaced as a failure.
    await runPostSaveEffect('audit log', leaveRequest, () => logLeaveRequestCreated(leaveRequest, req.user, req));
    if (leaveRequest.status === 'approved') {
      await runPostSaveEffect('attendance event', leaveRequest, () => queueLeaveEvent(leaveRequest, 'leave.approved'));
    }

    // Email notifications
    if (policy.notifyApproversOnRequest && leaveRequest.status === 'pending') {
      const lineManagerRecipients = collectLineManagerRecipients(
        userinfo,
        req.organizationId,
        teamId,
        req.user.id
      );

      const recipientsByEmail = new Map(
        lineManagerRecipients.map(recipient => [
          String(recipient.userEmail).toLowerCase(),
          recipient,
        ])
      );

      // Keep assigned approver coverage as fallback/additional recipient.
      if (leaveRequest.assignedApprover?.userEmail) {
        const approverEmailKey = String(leaveRequest.assignedApprover.userEmail).toLowerCase();
        if (!recipientsByEmail.has(approverEmailKey)) {
          recipientsByEmail.set(approverEmailKey, {
            userId: leaveRequest.assignedApprover.userId,
            userName: leaveRequest.assignedApprover.userName,
            userEmail: leaveRequest.assignedApprover.userEmail,
            teamId: leaveRequest.assignedApprover.teamId,
            assignmentType: leaveRequest.assignedApprover.assignmentType,
          });
        }
      }

      // HR is always told, in addition to the line manager, so a request with
      // no line manager (route `hr`) never hangs unseen. Requester's own
      // organization only; never the requester.
      const hrRecipients = resolveHrRecipients(directory, req.user.id);
      for (const recipient of hrRecipients) {
        const key = String(recipient.userEmail).toLowerCase();
        if (!recipientsByEmail.has(key)) recipientsByEmail.set(key, recipient);
      }
      if (hrRecipients.length === 0) {
        // Request id and reason only (no names or emails in logs). The request
        // is still in HR's approvals queue, but nobody in HR was emailed.
        const level = approvalRoute.rule === 'hr' ? 'error' : 'warn';
        console[level](`Leave request ${leaveRequest._id} (route ${approvalRoute.rule}): no HR recipient to email`
          + ` (${directory ? 'no active HR, admin or owner with an email' : 'Identity directory unavailable'}).`);
      }

      const recipients = Array.from(recipientsByEmail.values());
      if (recipients.length > 0) {
        await Promise.allSettled(
          recipients.map(recipient =>
            emailService.sendLeaveRequestSubmittedToRecipient(leaveRequest, recipient)
          )
        );
      }
    }
    await runPostSaveEffect('confirmation email', leaveRequest, () => emailService.sendLeaveRequestCreatedConfirmation(leaveRequest));
    if (leaveRequest.reliever?.userEmail) await runPostSaveEffect('reliever email', leaveRequest, () => emailService.sendRelieverAssigned(leaveRequest));

    res.status(201).json({
      success: true,
      request: leaveRequest,
    });
  })
);

// Idempotency keys come from the JSON body: only a bounded plain string is
// accepted, so an operator object such as {"$ne": null} can never reach a
// query (H-2).
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function readIdempotencyKey(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new AppError('idempotencyKey must be 8-128 letters, digits, ".", "_", ":" or "-"', 400, 'INVALID_IDEMPOTENCY_KEY');
  }
  return value;
}

function auditEntry(action, req, details) {
  return { action, performedBy: req.user.id, performedByName: req.user.name, performedAt: new Date(), details };
}

// Another writer changed the same document inside a transaction.
function isWriteConflict(error) {
  return error?.code === 112 || error?.codeName === 'WriteConflict';
}

function isTransientTransactionError(error) {
  return (typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('TransientTransactionError'))
    || (Array.isArray(error?.errorLabels) && error.errorLabels.includes('TransientTransactionError'));
}

const ALREADY_DECIDED_MESSAGE = 'This request was already decided by someone else. Reload to see its status.';

/**
 * Move a request from one status to the next exactly once (M-1, N-M1).
 *
 * The status change is one conditional findOneAndUpdate on {_id,
 * organizationId, status: fromStatus, numberOfDays, ...extraFilter}: when
 * the line manager, HR and the requester act at the same moment only one
 * update matches, and only that caller touches the balance. numberOfDays in
 * the filter makes a change computed from a stale charge (for example a
 * holiday correction that committed in between) fail instead of applying
 * twice. On a replica set the claim and the balance share a transaction. On
 * standalone MongoDB (no transactions) a failed balance write puts the
 * request back, guarded on this change's own marker so it can never undo
 * someone else's.
 */
async function claimTransition(leaveRequest, req, {
  fromStatus = 'pending',
  extraFilter = {},
  conflictMessage = ALREADY_DECIDED_MESSAGE,
  set,
  unsetOnUndo,
  auditEntries,
  applyToBalance,
}) {
  const decidedAt = set.decidedAt;
  const claimFilter = {
    _id: leaveRequest._id,
    organizationId: req.organizationId,
    status: fromStatus,
    numberOfDays: leaveRequest.numberOfDays,
    ...extraFilter,
  };
  const update = { $set: { ...set.fields, updatedAt: decidedAt }, $push: { auditLog: { $each: auditEntries } } };
  const balanceFilter = {
    userId: leaveRequest.userId,
    organizationId: leaveRequest.organizationId,
    year: new Date(leaveRequest.startDate).getFullYear(),
  };

  let outcome;
  try {
    outcome = await persistence.runWithTransactionFallback(async (session) => {
      const claimed = await LeaveRequest.findOneAndUpdate(claimFilter, update, { new: true, session: session || undefined });
      if (!claimed) throw new AppError(conflictMessage, 409, 'ALREADY_DECIDED');
      try {
        let balanceQuery = LeaveBalance.findOne(balanceFilter);
        if (session) balanceQuery = balanceQuery.session(session);
        const balance = await balanceQuery;
        const balanceChanged = applyToBalance(balance, claimed);
        if (balanceChanged) await balance.save(session ? { session } : undefined);
      } catch (error) {
        if (!session) {
          // Standalone: undo only our own claim, then surface the error.
          try {
            await LeaveRequest.updateOne(
              { _id: leaveRequest._id, status: set.fields.status, [set.markerPath]: set.markerValue },
              {
                $set: { status: fromStatus, numberOfDays: leaveRequest.numberOfDays, updatedAt: new Date() },
                $unset: unsetOnUndo,
                $pull: { auditLog: { performedAt: decidedAt, performedBy: req.user.id } },
              }
            );
          } catch (undoError) {
            error.undoError = undoError;
            // N-L1: the request keeps its new status but the balance was not
            // changed. Record it (ids and messages only) so it can be repaired.
            console.error(
              'Leave request ' + leaveRequest._id + ': status set to ' + set.fields.status
              + ' but the balance update failed and the undo also failed; request and balance disagree.',
              { balanceError: error?.message, undoError: undoError?.message }
            );
          }
        }
        throw error;
      }
      return claimed;
    });
  } catch (error) {
    if (error?.code === 11000 && /approvalIdempotencyKey/.test(String(error?.message))) {
      throw new AppError('This idempotency key was already used for another request.', 409, 'IDEMPOTENCY_KEY_REUSED');
    }
    // N-L3: a write conflict means someone else changed the request (their
    // transaction may not have committed yet, so do not re-read to decide).
    if (isWriteConflict(error)) throw new AppError(conflictMessage, 409, 'ALREADY_DECIDED');
    if (isTransientTransactionError(error)) {
      // Any other transient error (step-down, network) aborted our
      // transaction: say "try again" unless the request has since moved on.
      const current = await LeaveRequest.findById(leaveRequest._id).select('status numberOfDays').lean().catch(() => null);
      const unchanged = current && current.status === fromStatus && current.numberOfDays === leaveRequest.numberOfDays;
      if (unchanged) {
        throw new AppError('Leave could not save this change just now. Nothing was changed; try again.', 503, 'TRY_AGAIN');
      }
      throw new AppError(conflictMessage, 409, 'ALREADY_DECIDED');
    }
    throw error;
  }
  return outcome.result;
}

// Approve leave request
router.post('/:id/approve',
  approvalLimiter,
  requireApprovalPermission,
  asyncHandler(async (req, res) => {
    const { comment } = req.body;
    const idempotencyKey = readIdempotencyKey(req.body.idempotencyKey);
    const leaveRequest = req.leaveRequest; // Set by requireApprovalPermission middleware
    const approvalContext = req.approvalContext;

    // A retry of this approver's own approval of this request (same key)
    // returns the stored result. Scoped to request, organization and
    // approver; the key is compared with $eq.
    if (idempotencyKey) {
      const existing = await LeaveRequest.findOne({
        _id: { $eq: leaveRequest._id },
        organizationId: { $eq: req.organizationId },
        approvalIdempotencyKey: { $eq: idempotencyKey },
        'approvedBy.userId': { $eq: String(req.user.id) },
      });
      if (existing) {
        return res.json({ success: true, message: 'Already approved', request: existing });
      }
    }

    if (leaveRequest.status !== 'pending') {
      throw new AppError(
        `Cannot approve request with status: ${leaveRequest.status}`,
        400,
        'INVALID_STATUS'
      );
    }

    const approvalPolicy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
    // Same rule as the Correct action: lower the charge only when a holiday
    // caused the difference (SS-3 review). Other differences, such as a change of
    // working days, are left for HR to decide.
    const [holidayCorrection] = findHolidayOvercharges([leaveRequest], approvalPolicy);
    const approvedDays = holidayCorrection ? holidayCorrection.correctDays : leaveRequest.numberOfDays;
    const decidedAt = new Date();
    const approvedBy = {
      userId: req.user.id,
      userName: req.user.name,
      userEmail: req.user.email,
      approvedAt: decidedAt,
      comment,
      approvalType: approvalContext.reason === 'department_head' || approvalContext.roleType === 'department_head'
        ? 'department_head'
        : ['direct_report', 'team_manager', 'parent_team_manager', 'assigned_approver'].includes(approvalContext.reason)
          ? (approvalContext.roleType === 'team_lead' ? 'team_lead' : 'line_manager')
          : 'organization_role',
    };
    const auditEntries = [];
    if (holidayCorrection) {
      auditEntries.push(auditEntry('updated', req,
        `Holiday correction at approval: ${holidayCorrection.chargedDays} to ${holidayCorrection.correctDays} days `
        + `(${holidayCorrection.excludedHolidays.map((holiday) => holiday.name || holiday.date).join(', ')})`));
    }
    auditEntries.push(auditEntry('approved', req, `Approved by ${req.user.name} (${approvalContext.reason})`));
    auditEntries.forEach((entry) => { entry.performedAt = decidedAt; });

    const approvedRequest = await claimTransition(leaveRequest, req, {
      set: {
        decidedAt,
        markerPath: 'approvedBy.approvedAt',
        markerValue: decidedAt,
        fields: {
          status: 'approved',
          approvedBy,
          numberOfDays: approvedDays,
          ...(idempotencyKey ? { approvalIdempotencyKey: idempotencyKey } : {}),
        },
      },
      unsetOnUndo: { approvedBy: '', approvalIdempotencyKey: '' },
      auditEntries,
      applyToBalance: (balance, claimed) => {
        if (!balance) throw new AppError('Leave balance not found', 404, 'BALANCE_NOT_FOUND');
        if (holidayCorrection) balance.releaseReservation(claimed.leaveType, holidayCorrection.overchargedDays);
        // Move from pending to used, once: only the caller that won the claim gets here.
        balance.useBalance(claimed.leaveType, claimed.numberOfDays);
        return true;
      },
    });

    // Log audit
    await logLeaveRequestApproved(approvedRequest, req.user, req, comment);
    await queueLeaveEvent(approvedRequest, 'leave.updated');

    // Email notifications
    const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
    if (policy.notifyRequesterOnDecision) {
      await emailService.sendLeaveRequestApproved(approvedRequest);
    }
    if (approvedRequest.reliever?.userEmail) await emailService.sendRelieverUpdate(approvedRequest, 'approved');

    res.json({
      success: true,
      request: approvedRequest,
    });
  })
);

// Reject leave request
router.post('/:id/reject',
  approvalLimiter,
  requireApprovalPermission,
  asyncHandler(async (req, res) => {
    const { reason } = req.body;
    const leaveRequest = req.leaveRequest;

    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      throw new AppError('Rejection reason is required', 400, 'REASON_REQUIRED');
    }

    if (leaveRequest.status !== 'pending') {
      throw new AppError(
        `Cannot reject request with status: ${leaveRequest.status}`,
        400,
        'INVALID_STATUS'
      );
    }

    const decidedAt = new Date();
    const rejectedRequest = await claimTransition(leaveRequest, req, {
      set: {
        decidedAt,
        markerPath: 'rejectedBy.rejectedAt',
        markerValue: decidedAt,
        fields: {
          status: 'rejected',
          rejectedBy: {
            userId: req.user.id,
            userName: req.user.name,
            userEmail: req.user.email,
            rejectedAt: decidedAt,
            rejectionReason: reason,
          },
        },
      },
      unsetOnUndo: { rejectedBy: '' },
      auditEntries: [{ ...auditEntry('rejected', req, `Rejected: ${reason}`), performedAt: decidedAt }],
      applyToBalance: (balance, claimed) => {
        // Release the reservation once: only the caller that won the claim gets here.
        if (!balance) return false;
        balance.releaseReservation(claimed.leaveType, claimed.numberOfDays);
        return true;
      },
    });

    // Log audit
    await logLeaveRequestRejected(rejectedRequest, req.user, req, reason);

    // Email notifications
    const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
    if (policy.notifyRequesterOnDecision) {
      await emailService.sendLeaveRequestRejected(rejectedRequest);
    }
    if (rejectedRequest.reliever?.userEmail) await emailService.sendRelieverUpdate(rejectedRequest, 'rejected');

    res.json({
      success: true,
      request: rejectedRequest,
    });
  })
);

// Cancel leave request
router.delete('/:id', asyncHandler(async (req, res) => {
  const { reason } = req.body;

  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new AppError('Leave request not found', 404, 'NOT_FOUND');
  }
  const leaveRequest = await LeaveRequest.findById(req.params.id);

  if (!leaveRequest) {
    throw new AppError('Leave request not found', 404, 'NOT_FOUND');
  }

  if (leaveRequest.organizationId !== req.organizationId) {
    throw new AppError('Access denied', 403, 'ACCESS_DENIED');
  }

  // Check if user can cancel
  const canCancel = leaveRequest.canBeCancelled(req.user.id);
  if (!canCancel.allowed) {
    throw new AppError(canCancel.reason, 403, 'CANCEL_NOT_ALLOWED');
  }

  const previousStatus = leaveRequest.status;
  const decidedAt = new Date();
  // N-M1: the same conditional claim as approve/reject. The cancel only wins
  // if the request is still in the status the requester saw (and, for an
  // approved request, still the same approval), so it can never overwrite an
  // approval or rejection made at the same moment, and the balance changes once.
  const cancelledRequest = await claimTransition(leaveRequest, req, {
    fromStatus: previousStatus,
    extraFilter: {
      userId: String(req.user.id),
      ...(previousStatus === 'approved' ? { 'approvedBy.approvedAt': leaveRequest.approvedBy?.approvedAt } : {}),
    },
    conflictMessage: 'This request changed while you were cancelling it. Reload to see its status.',
    set: {
      decidedAt,
      markerPath: 'cancelledBy.cancelledAt',
      markerValue: decidedAt,
      fields: {
        status: 'cancelled',
        cancelledBy: {
          userId: req.user.id,
          userName: req.user.name,
          cancelledAt: decidedAt,
          cancellationReason: reason,
        },
      },
    },
    unsetOnUndo: { cancelledBy: '' },
    auditEntries: [{ ...auditEntry('cancelled', req, reason || 'Cancelled by requester'), performedAt: decidedAt }],
    applyToBalance: (balance, claimed) => {
      if (!balance) return false;
      if (previousStatus === 'pending') {
        // Release reservation
        balance.releaseReservation(claimed.leaveType, claimed.numberOfDays);
      } else if (previousStatus === 'approved') {
        // Restore used balance
        balance.restoreBalance(claimed.leaveType, claimed.numberOfDays);
      }
      return true;
    },
  });

  // Log audit
  await logLeaveRequestCancelled(cancelledRequest, req.user, req, reason);
  await queueLeaveEvent(cancelledRequest, 'leave.cancelled');

  // Email notifications
  const policy = await LeavePolicy.findOrCreate(req.organizationId, req.organizationName);
  if (policy.notifyApproversOnRequest && cancelledRequest.assignedApprover?.userEmail) {
    await emailService.sendLeaveRequestCancelled(cancelledRequest);
  }
  if (cancelledRequest.reliever?.userEmail) await emailService.sendRelieverUpdate(cancelledRequest, 'cancelled');

  res.json({
    success: true,
    request: cancelledRequest,
  });
}));

module.exports = router;
