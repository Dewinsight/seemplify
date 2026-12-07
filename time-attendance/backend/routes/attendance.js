const express = require('express');
const router = express.Router();
const { requireAuth, requireOrganization, isHRAdmin, isLineManager, isDepartmentHead, getDepartmentHeadScope } = require('../middleware/auth');
const { TimeEntry, Timesheet, AttendancePolicy, EmployeeRoster, LeaveSnapshot } = require('../models');
const emailService = require('../services/emailService');
const { generateTeamAttendanceTableExcel } = require('../services/teamAttendanceTableExportService');
const { subDays } = require('date-fns');
const {
    SESSION_PAIRING_WINDOW_MS,
    buildSessions,
    getPeriodBounds,
    localDayBounds,
} = require('../services/timeCalculationService');
const {
    DEFAULT_TIMEZONE,
    classifyCurrentOpenSession,
    listRecentMissedClockOuts,
    localDateKey,
    policyTimeZone,
} = require('../services/missedClockOutService');

const MANAGER_ROLES = ['line_manager', 'team_lead'];

// Apply auth middleware
router.use(requireAuth);
router.use(requireOrganization);

// Get dashboard statistics
router.get('/dashboard', async (req, res) => {
    try {
        const userId = req.user.id;
        const organizationId = req.organizationId;
        const now = new Date();

        const policy = await AttendancePolicy.findOne({ organizationId }).lean();
        const todayBounds = localDayBounds(now, policyTimeZone(policy));
        const currentLeave = await LeaveSnapshot.findOne({
            organizationId,
            userId,
            status: 'approved',
            startAt: { $lte: todayBounds.end },
            endAt: { $gte: todayBounds.start },
        }).sort({ startAt: 1 }).lean();

        // Get clock status
        const clockStatus = await TimeEntry.getCurrentStatus(userId, organizationId);
        const breakStatus = await TimeEntry.isOnBreak(userId, organizationId);
        // A clock-in left open from an earlier day is a missed clock-out, not
        // a session that is still running today.
        if (clockStatus.isClockedIn) {
            const classification = await classifyCurrentOpenSession(clockStatus.lastEntry, policy || {}, userId, organizationId, now);
            if (classification.requiresResolution) {
                clockStatus.isClockedIn = false;
                breakStatus.onBreak = false;
            }
        }

        // Only the employee's current live session accrues time until now. A
        // clock-in left open from an earlier day, or flagged as a missed
        // clock-out, counts zero hours until the real end time is reported.
        const timezone = policyTimeZone(policy);
        const liveOptions = {
            activeClockInId: clockStatus.isClockedIn ? String(clockStatus.lastEntry._id) : null,
            now,
            timezone,
        };

        // Current week in the organisation's timezone (Monday start). Entries
        // are loaded with a pairing window either side so a session crossing
        // local midnight or the week boundary is paired first, then assigned
        // to the org-local day (and week) of its clock-in.
        const { start: weekStart, end: weekEnd } = getPeriodBounds(now, 'weekly', timezone);
        const weekEntries = await TimeEntry.find({
            userId,
            organizationId,
            timestamp: {
                $gte: new Date(weekStart.getTime() - SESSION_PAIRING_WINDOW_MS),
                $lte: new Date(weekEnd.getTime() + SESSION_PAIRING_WINDOW_MS),
            },
        }).sort({ timestamp: 1 }).lean();

        const weekStats = calculateWeekStats(weekEntries, { ...liveOptions, weekStart, weekEnd });
        // Today = sessions whose clock-in falls on today's org-local date.
        const todayStats = calculateDayStats(weekEntries, { ...liveOptions, dateKey: localDateKey(now, timezone) });

        // Get current timesheet
        const currentTimesheet = await Timesheet.findOne({
            userId,
            organizationId,
            startDate: { $lte: new Date() },
            endDate: { $gte: new Date() },
        });

        // Get pending approvals count (for managers)
        let pendingApprovalsCount = 0;
        if (isHRAdmin(req) || isLineManager(req) || isDepartmentHead(req)) {
            pendingApprovalsCount = await Timesheet.countDocuments({
                organizationId,
                status: 'submitted',
                ...((isLineManager(req) || isDepartmentHead(req)) && !isHRAdmin(req)
                    ? (isDepartmentHead(req)
                        ? { userId: { $in: getDepartmentHeadScope(req).directReports } }
                        : { 'assignedApprover.userId': userId })
                    : {}
                ),
            });
        }

        res.json({
            clock: {
                isClockedIn: clockStatus.isClockedIn,
                isOnBreak: breakStatus.onBreak,
                clockInTime: clockStatus.lastEntry?.timestamp,
            },
            today: todayStats,
            week: weekStats,
            currentTimesheet: currentTimesheet ? {
                id: currentTimesheet._id,
                status: currentTimesheet.status,
                weekNumber: currentTimesheet.weekNumber,
                summary: currentTimesheet.summary,
            } : null,
            attendanceStatus: currentLeave
                ? (clockStatus.isClockedIn ? 'working_on_leave' : 'on_leave')
                : (clockStatus.isClockedIn ? 'working' : 'off_clock'),
            leave: currentLeave ? buildLeaveWindow(currentLeave, { includeTypeName: true }) : null,
            pendingApprovals: pendingApprovalsCount,
        });
    } catch (error) {
        console.error('Get dashboard error:', error);
        res.status(500).json({ error: 'Failed to get dashboard data' });
    }
});

// Get team attendance table dataset (for line managers/admins)
router.get('/team', async (req, res) => {
    try {
        const selectedTeamId = req.query.teamId ? String(req.query.teamId) : null;
        const { rows, summary } = await getTeamAttendanceRows(req, selectedTeamId);

        res.json({
            team: rows,
            summary,
        });
    } catch (error) {
        console.error('Get team attendance error:', error);
        res.status(500).json({ error: 'Failed to get team attendance' });
    }
});

// Export team attendance table as Excel
router.get('/team/export', async (req, res) => {
    try {
        const selectedTeamId = req.query.teamId ? String(req.query.teamId) : null;
        const statusFilter = req.query.status ? String(req.query.status) : 'all';
        const searchQuery = req.query.q ? String(req.query.q).trim() : '';

        const { rows, scopeName } = await getTeamAttendanceRows(req, selectedTeamId);
        const filteredRows = filterTeamRows(rows, { statusFilter, searchQuery });
        const filteredSummary = buildTeamSummary(filteredRows);

        const { buffer, filename } = await generateTeamAttendanceTableExcel({
            organizationName: req.organizationName,
            managerName: req.user.name || req.user.email || req.user.id,
            teamScopeName: scopeName,
            rows: filteredRows,
            summary: filteredSummary,
            statusFilter,
            searchQuery,
        });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.send(buffer);
    } catch (error) {
        if (error?.status) {
            return res.status(error.status).json({ error: error.message || 'Export failed' });
        }

        console.error('Export team attendance error:', error);
        res.status(500).json({ error: 'Failed to export team attendance' });
    }
});

// Send a manual clock-out reminder to a team member with an active session
router.post('/team/:userId/notify-clock-out', async (req, res) => {
    try {
        const organizationId = req.organizationId;
        const targetUserId = req.params.userId;
        const managerUserId = req.user.id;
        const managerName = req.user.name || req.user.email || req.user.id;

        if (!isHRAdmin(req) && !isLineManager(req)) {
            return res.status(403).json({ error: 'Manager access required' });
        }

        if (!isHRAdmin(req) && !canManagerAccessUser(req, targetUserId, organizationId)) {
            return res.status(403).json({ error: 'Access denied to this team member' });
        }

        const activeClockIn = await getActiveClockInEntry(organizationId, targetUserId);
        if (!activeClockIn) {
            return res.status(400).json({ error: 'This team member is not currently clocked in' });
        }

        const recentManualReminderAt = activeClockIn.autoClockOut?.manualReminderSentAt
            ? new Date(activeClockIn.autoClockOut.manualReminderSentAt)
            : null;
        const now = new Date();
        if (recentManualReminderAt && (now - recentManualReminderAt) < 5 * 60 * 1000) {
            return res.status(429).json({
                error: 'A reminder was sent recently. Please wait a few minutes before sending another one.',
            });
        }

        const policy = await AttendancePolicy.findOne({ organizationId }).lean();
        const thresholdHours = Math.max(
            1,
            Number(policy?.clockSettings?.autoClockOut?.afterHours) || 10
        );
        const maxWarningMinutes = Math.max(1, Math.floor(thresholdHours * 60) - 1);
        const configuredWarning = Number(policy?.clockSettings?.autoClockOut?.warningMinutesBefore) || 30;
        const warningMinutes = Math.max(1, Math.min(configuredWarning, maxWarningMinutes));

        const sendResult = await emailService.sendAutoClockOutWarning(
            {
                userName: activeClockIn.userName,
                deadlineAt: new Date(activeClockIn.timestamp.getTime() + thresholdHours * 60 * 60 * 1000),
                warningMinutes,
                thresholdHours,
            },
            activeClockIn.userEmail
        );

        if (!sendResult.success) {
            return res.status(500).json({
                error: sendResult.reason || sendResult.error || 'Failed to send reminder email',
            });
        }

        activeClockIn.autoClockOut = {
            ...(activeClockIn.autoClockOut || {}),
            warningSentAt: now,
            warningEmailMessageId: sendResult.messageId || activeClockIn.autoClockOut?.warningEmailMessageId || null,
            manualReminderSentAt: now,
            manualReminderEmailMessageId: sendResult.messageId || null,
            manualReminderSentBy: managerUserId,
        };
        await activeClockIn.save();

        res.json({
            success: true,
            message: `Clock-out reminder sent to ${activeClockIn.userName || activeClockIn.userEmail}`,
            userId: targetUserId,
            userEmail: activeClockIn.userEmail,
            sentBy: managerName,
            sentAt: now.toISOString(),
        });
    } catch (error) {
        console.error('Send clock-out reminder error:', error);
        res.status(500).json({ error: 'Failed to send clock-out reminder' });
    }
});

// Get detailed attendance information for a single team member
router.get('/team/:userId', async (req, res) => {
    try {
        const organizationId = req.organizationId;
        const targetUserId = req.params.userId;

        if (!isHRAdmin(req) && !isLineManager(req)) {
            return res.status(403).json({ error: 'Manager access required' });
        }

        if (!isHRAdmin(req) && !canManagerAccessUser(req, targetUserId, organizationId)) {
            return res.status(403).json({ error: 'Access denied to this team member' });
        }

        const policy = await AttendancePolicy.findOne({ organizationId }).lean();
        const todayBounds = localDayBounds(new Date(), policyTimeZone(policy));
        const [todayEntries, recentEntries, latestTimesheet, currentLeave] = await Promise.all([
            TimeEntry.find({
                organizationId,
                userId: targetUserId,
                timestamp: { $gte: todayBounds.start, $lte: todayBounds.end },
            }).sort({ timestamp: 1 }).lean(),
            TimeEntry.find({
                organizationId,
                userId: targetUserId,
            }).sort({ timestamp: -1 }).limit(50).lean(),
            Timesheet.findOne({
                organizationId,
                userId: targetUserId,
            }).sort({ startDate: -1 }).lean(),
            LeaveSnapshot.findOne({
                organizationId,
                userId: targetUserId,
                status: 'approved',
                startAt: { $lte: todayBounds.end },
                endAt: { $gte: todayBounds.start },
            }).sort({ startAt: 1 }).lean(),
        ]);

        const managerTeam = getManagedTeams(req, organizationId).find(team =>
            Array.isArray(team.directReports) && team.directReports.includes(targetUserId)
        );

        const missedClockOutMap = await getMissedClockOutMap(
            organizationId,
            [targetUserId],
            new Map([[targetUserId, recentEntries[0] || null]]),
            policy,
        );
        const recentMissedClockOuts = await listRecentMissedClockOuts(organizationId, [targetUserId], {
            timezone: policyTimeZone(policy),
        });
        const member = buildTeamMemberRow({
            missedClockOut: missedClockOutMap.get(targetUserId) || null,
            missedClockOuts: recentMissedClockOuts.get(String(targetUserId)) || [],
            userId: targetUserId,
            seed: managerTeam
                ? {
                    userId: targetUserId,
                    teamId: managerTeam.id || null,
                    teamName: managerTeam.name || null,
                }
                : null,
            todayEntries,
            latestEntry: recentEntries[0] || null,
            latestTimesheet,
            currentLeave,
        });

        const todaySummary = calculateTodayMemberStats(todayEntries);

        res.json({
            member,
            todaySummary: {
                workedMinutes: todaySummary.workedMinutes,
                workedHours: todaySummary.workedHours,
                breakMinutes: todaySummary.breakMinutes,
                activeClockInAt: todaySummary.activeClockIn?.timestamp || null,
                latestClockOutAt: todaySummary.latestClockOut?.timestamp || null,
            },
            todayEntries,
            recentEntries,
        });
    } catch (error) {
        console.error('Get team member detail error:', error);
        res.status(500).json({ error: 'Failed to get team member detail' });
    }
});

// Get attendance summary for a period
router.get('/summary', async (req, res) => {
    try {
        const organizationId = req.organizationId;
        let { startDate, endDate, period = 'month', userId } = req.query;

        // Default to current user if not specified
        if (!userId) {
            userId = req.user.id;
        } else if (userId !== req.user.id) {
            // If requesting for another user, check permissions
            if (!isHRAdmin(req) && !isLineManager(req)) {
                return res.status(403).json({ error: 'Access denied' });
            }

            if (!isHRAdmin(req) && !canManagerAccessUser(req, userId, organizationId)) {
                return res.status(403).json({ error: 'Access denied to this team member' });
            }
        }

        let start, end;
        if (startDate && endDate) {
            start = new Date(startDate);
            end = new Date(endDate);
        } else {
            // Default to last 30 days
            end = new Date();
            start = subDays(end, 30);
        }

        const timesheets = await Timesheet.find({
            userId,
            organizationId,
            startDate: { $gte: start },
            endDate: { $lte: end },
        }).sort({ startDate: -1 });

        // Aggregate stats
        let totalHours = 0;
        let regularHours = 0;
        let overtimeHours = 0;
        let daysWorked = 0;
        let daysOnLeave = 0;
        let lateDays = 0;

        for (const ts of timesheets) {
            if (ts.summary) {
                totalHours += ts.summary.totalHours || 0;
                regularHours += ts.summary.regularHours || 0;
                overtimeHours += ts.summary.overtimeHours || 0;
                daysWorked += ts.summary.daysWorked || 0;
                daysOnLeave += ts.summary.daysOnLeave || 0;
                lateDays += ts.summary.lateDays || 0;
            }
        }

        res.json({
            period: { start, end },
            summary: {
                totalHours: parseFloat(totalHours.toFixed(2)),
                regularHours: parseFloat(regularHours.toFixed(2)),
                overtimeHours: parseFloat(overtimeHours.toFixed(2)),
                daysWorked,
                daysOnLeave,
                lateDays,
                timesheetCount: timesheets.length,
            },
            timesheets: timesheets.map(ts => ({
                id: ts._id,
                weekNumber: ts.weekNumber,
                year: ts.year,
                status: ts.status,
                summary: ts.summary,
            })),
        });
    } catch (error) {
        console.error('Get attendance summary error:', error);
        res.status(500).json({ error: 'Failed to get attendance summary' });
    }
});

function getManagedTeams(req, organizationId) {
    const directManagedTeams = (req.user.teams || []).filter(team =>
        team.organizationId === organizationId &&
        MANAGER_ROLES.includes(team.role)
    );
    const departmentTeams = isDepartmentHead(req)
        ? getDepartmentHeadScope(req).scopedTeams
        : [];

    return Array.from(new Map(
        [...directManagedTeams, ...departmentTeams]
            .filter(Boolean)
            .map(team => [String(team.id), team])
    ).values());
}

function buildEmptyTeamSummary() {
    return {
        total: 0,
        working: 0,
        onBreak: 0,
        clockedOut: 0,
        notClockedIn: 0,
        onLeave: 0,
        leaveConflicts: 0,
    };
}

function buildTeamSummary(rows) {
    return {
        total: rows.length,
        working: rows.filter(row => row.status === 'working').length,
        onBreak: rows.filter(row => row.status === 'on_break').length,
        clockedOut: rows.filter(row => row.status === 'clocked_out' || row.status === 'not_clocked_in').length,
        notClockedIn: rows.filter(row => row.status === 'not_clocked_in').length,
        onLeave: rows.filter(row => row.status === 'on_leave').length,
        leaveConflicts: rows.filter(row => row.leaveConflict).length,
    };
}

function filterTeamRows(rows, { statusFilter = 'all', searchQuery = '' } = {}) {
    const allowedStatuses = new Set(['working', 'on_break', 'clocked_out', 'not_clocked_in', 'on_leave']);
    const normalizedStatus = String(statusFilter || 'all').toLowerCase();
    const normalizedQuery = String(searchQuery || '').trim().toLowerCase();

    return rows.filter((row) => {
        const statusMatch = normalizedStatus === 'all'
            ? true
            : (allowedStatuses.has(normalizedStatus) && row.status === normalizedStatus);

        if (!statusMatch) return false;
        if (!normalizedQuery) return true;

        const haystack = [
            row.userName,
            row.userEmail,
            row.teamName,
            row.status === 'on_leave' ? 'on leave' : row.status,
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

        return haystack.includes(normalizedQuery);
    });
}

async function getTeamAttendanceRows(req, selectedTeamId = null) {
    const organizationId = req.organizationId;
    if (!isHRAdmin(req) && !isLineManager(req)) {
        const error = new Error('Manager access required');
        error.status = 403;
        throw error;
    }

    const managedTeams = getManagedTeams(req, organizationId);
    if (!isHRAdmin(req) && managedTeams.length === 0) {
        return {
            rows: [],
            summary: buildEmptyTeamSummary(),
            scopeName: selectedTeamId || 'All Managed Teams',
        };
    }

    if (selectedTeamId && !isHRAdmin(req)) {
        const hasAccess = managedTeams.some(team => team.id === selectedTeamId);
        if (!hasAccess) {
            const error = new Error('Access denied to this team');
            error.status = 403;
            throw error;
        }
    }

    const scopedTeams = selectedTeamId
        ? managedTeams.filter(team => team.id === selectedTeamId)
        : managedTeams;

    const scopeName = selectedTeamId
        ? (scopedTeams[0]?.name || 'Selected Team')
        : 'All Managed Teams';

    const memberSeed = getManagedUserSeed(scopedTeams);
    if (isHRAdmin(req)) {
        const rosterQuery = {
            organizationId,
            status: { $in: ['active', 'scheduled_exit'] },
        };
        if (selectedTeamId) rosterQuery.teamIds = selectedTeamId;
        const rosterMembers = await EmployeeRoster.find(rosterQuery)
            .select('userId name email teamIds teamAssignments')
            .limit(5000)
            .lean();
        for (const member of rosterMembers) {
            const teamAssignment = (member.teamAssignments || []).find(item => !selectedTeamId || String(item.teamId) === selectedTeamId);
            memberSeed.set(String(member.userId), {
                userId: String(member.userId),
                userName: member.name || null,
                userEmail: member.email || null,
                teamId: teamAssignment?.teamId || member.teamIds?.[0] || null,
                teamName: teamAssignment?.name || null,
            });
        }
    }
    let targetUserIds = Array.from(memberSeed.keys());

    const policy = await AttendancePolicy.findOne({ organizationId }).lean();
    const todayBounds = localDayBounds(new Date(), policyTimeZone(policy));
    const todayStart = todayBounds.start;
    const todayEnd = todayBounds.end;
    const todayQuery = {
        organizationId,
        timestamp: { $gte: todayStart, $lte: todayEnd },
    };

    if (selectedTeamId) {
        todayQuery.teamId = selectedTeamId;
    }

    if (targetUserIds.length > 0) {
        todayQuery.userId = { $in: targetUserIds };
    } else if (!isHRAdmin(req)) {
        return {
            rows: [],
            summary: buildEmptyTeamSummary(),
            scopeName,
        };
    }

    const todayEntries = await TimeEntry.find(todayQuery)
        .sort({ userId: 1, timestamp: 1 })
        .lean();

    // HR admin fallback: when direct reports are unavailable in claims, derive users from activity.
    if (isHRAdmin(req) && targetUserIds.length === 0) {
        for (const entry of todayEntries) {
            if (!memberSeed.has(entry.userId)) {
                memberSeed.set(entry.userId, {
                    userId: entry.userId,
                    teamId: entry.teamId || null,
                    teamName: entry.teamName || null,
                });
            }
        }
        targetUserIds = Array.from(memberSeed.keys());
    }

    if (targetUserIds.length === 0) {
        return {
            rows: [],
            summary: buildEmptyTeamSummary(),
            scopeName,
        };
    }

    const [latestEntryMap, latestTimesheetMap, currentLeaveMap] = await Promise.all([
        getLatestEntryMap(organizationId, targetUserIds),
        getLatestTimesheetMap(organizationId, targetUserIds),
        getCurrentLeaveMap(organizationId, targetUserIds, todayStart, todayEnd),
    ]);

    const [missedClockOutMap, recentMissedClockOutMap] = await Promise.all([
        getMissedClockOutMap(organizationId, targetUserIds, latestEntryMap, policy),
        listRecentMissedClockOuts(organizationId, targetUserIds, { timezone: policyTimeZone(policy) }),
    ]);
    const entriesByUser = getEntriesByUser(todayEntries);
    const rows = buildTeamRows({
        targetUserIds,
        memberSeed,
        entriesByUser,
        latestEntryMap,
        latestTimesheetMap,
        currentLeaveMap,
        missedClockOutMap,
        recentMissedClockOutMap,
    });

    return {
        rows,
        summary: buildTeamSummary(rows),
        scopeName,
    };
}

function getManagedUserSeed(teams) {
    const seed = new Map();

    for (const team of teams) {
        const reports = Array.isArray(team.directReports) ? team.directReports : [];

        for (const userId of reports) {
            if (!seed.has(userId)) {
                seed.set(userId, {
                    userId,
                    teamId: team.id || null,
                    teamName: team.name || null,
                });
            }
        }
    }

    return seed;
}

function canManagerAccessUser(req, userId, organizationId) {
    if (isHRAdmin(req)) {
        return true;
    }

    const managedTeams = getManagedTeams(req, organizationId);
    return managedTeams.some(team =>
        Array.isArray(team.directReports) && team.directReports.includes(userId)
    );
}

async function getActiveClockInEntry(organizationId, userId) {
    const latestClockIn = await TimeEntry.findOne({
        organizationId,
        userId,
        entryType: 'clock_in',
    }).sort({ timestamp: -1 });

    if (!latestClockIn) {
        return null;
    }

    const clockOutAfter = await TimeEntry.findOne({
        organizationId,
        userId,
        entryType: 'clock_out',
        timestamp: { $gt: latestClockIn.timestamp },
    })
        .select('_id timestamp')
        .lean();

    if (clockOutAfter) {
        return null;
    }

    return latestClockIn;
}

function getEntriesByUser(entries) {
    const entriesByUser = new Map();

    for (const entry of entries) {
        if (!entriesByUser.has(entry.userId)) {
            entriesByUser.set(entry.userId, []);
        }
        entriesByUser.get(entry.userId).push(entry);
    }

    return entriesByUser;
}

async function getLatestEntryMap(organizationId, userIds) {
    if (!userIds.length) {
        return new Map();
    }

    const latestEntries = await TimeEntry.aggregate([
        {
            $match: {
                organizationId,
                userId: { $in: userIds },
            },
        },
        { $sort: { timestamp: -1 } },
        {
            $group: {
                _id: '$userId',
                entry: { $first: '$$ROOT' },
            },
        },
    ]);

    return new Map(latestEntries.map(item => [item._id, item.entry]));
}

async function getLatestTimesheetMap(organizationId, userIds) {
    if (!userIds.length) {
        return new Map();
    }

    const latestTimesheets = await Timesheet.aggregate([
        {
            $match: {
                organizationId,
                userId: { $in: userIds },
            },
        },
        { $sort: { startDate: -1 } },
        {
            $group: {
                _id: '$userId',
                timesheet: {
                    $first: {
                        userName: '$userName',
                        userEmail: '$userEmail',
                        teamId: '$teamId',
                        teamName: '$teamName',
                    },
                },
            },
        },
    ]);

    return new Map(latestTimesheets.map(item => [item._id, item.timesheet]));
}

// Employees whose only open session is from an earlier day (a missed
// clock-out) are not working today. Only users whose latest entry looks live
// are checked, so this costs one lookup per apparently working employee.
async function getMissedClockOutMap(organizationId, userIds, latestEntryMap, policy, now = new Date()) {
    const result = new Map();
    for (const userId of userIds) {
        const latest = latestEntryMap.get(userId);
        if (!['working', 'on_break'].includes(deriveStatusFromEntry(latest))) continue;
        const openClockIn = latest.entryType === 'clock_in'
            ? latest
            : await TimeEntry.findOne({
                organizationId,
                userId,
                entryType: { $in: ['clock_in', 'clock_out'] },
                timestamp: { $lte: latest.timestamp },
            }).sort({ timestamp: -1 }).lean();
        if (openClockIn?.entryType !== 'clock_in' || openClockIn.missedClockOut) continue;
        const classification = await classifyCurrentOpenSession(openClockIn, policy || {}, userId, organizationId, now);
        if (classification.requiresResolution) {
            result.set(userId, { clockInAt: openClockIn.timestamp, localDate: classification.clockInDate });
        }
    }
    return result;
}

function buildTeamRows({ targetUserIds, memberSeed, entriesByUser, latestEntryMap, latestTimesheetMap, currentLeaveMap, missedClockOutMap, recentMissedClockOutMap }) {
    const rows = targetUserIds.map(userId => {
        const todayEntries = entriesByUser.get(userId) || [];
        return buildTeamMemberRow({
            userId,
            seed: memberSeed.get(userId),
            todayEntries,
            latestEntry: latestEntryMap.get(userId) || null,
            latestTimesheet: latestTimesheetMap.get(userId) || null,
            currentLeave: currentLeaveMap?.get(userId) || null,
            missedClockOut: missedClockOutMap?.get(userId) || null,
            missedClockOuts: recentMissedClockOutMap?.get(String(userId)) || [],
        });
    });

    const statusOrder = {
        working: 0,
        on_break: 1,
        on_leave: 2,
        clocked_out: 3,
        not_clocked_in: 4,
    };

    return rows.sort((a, b) => {
        const statusDiff = (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
        if (statusDiff !== 0) return statusDiff;

        return (a.userName || '').localeCompare(b.userName || '');
    });
}

function buildTeamMemberRow({ userId, seed, todayEntries, latestEntry, latestTimesheet, currentLeave = null, missedClockOut = null, missedClockOuts = [] }) {
    const todayStats = calculateTodayMemberStats(todayEntries || []);
    const latestReference = latestEntry || todayStats.lastEntryToday || null;

    const userName =
        latestReference?.userName ||
        latestTimesheet?.userName ||
        seed?.userName ||
        `User ${String(userId).slice(0, 8)}`;

    const userEmail =
        latestReference?.userEmail ||
        latestTimesheet?.userEmail ||
        seed?.userEmail ||
        null;

    const teamId =
        seed?.teamId ||
        latestReference?.teamId ||
        latestTimesheet?.teamId ||
        null;

    const teamName =
        seed?.teamName ||
        latestReference?.teamName ||
        latestTimesheet?.teamName ||
        null;

    // A session left open from an earlier day is a missed clock-out, not work today.
    const liveStatus = missedClockOut ? 'not_clocked_in' : deriveStatusFromEntry(latestReference);
    const hasLiveAttendance = liveStatus === 'working' || liveStatus === 'on_break';

    return {
        userId,
        userName,
        userEmail,
        teamId,
        teamName,
        status: currentLeave && !hasLiveAttendance ? 'on_leave' : liveStatus,
        leave: currentLeave ? buildLeaveWindow(currentLeave) : null,
        leaveConflict: Boolean(currentLeave && hasLiveAttendance),
        clockInAt: todayStats.latestClockIn?.timestamp || null,
        clockOutAt: todayStats.latestClockOut?.timestamp || null,
        clockInLocation: todayStats.latestClockIn?.location || null,
        clockOutLocation: todayStats.latestClockOut?.location || null,
        workedMinutesToday: todayStats.workedMinutes,
        workedHoursToday: todayStats.workedHours,
        breakMinutesToday: todayStats.breakMinutes,
        hasActiveSession: !missedClockOut && Boolean(todayStats.activeClockIn),
        // The session still open from an earlier day (drives the status above).
        missedClockOut: missedClockOut || null,
        // Every recent missed clock-out for manager review: still open,
        // flagged and awaiting an end time, or employee-reported.
        missedClockOuts: [
            ...(missedClockOuts || []),
            ...(missedClockOut ? [{ ...missedClockOut, state: 'open' }] : []),
        ],
        lastActivity: latestReference?.timestamp || null,
        lastActivityType: latestReference?.entryType || null,
    };
}

async function getCurrentLeaveMap(organizationId, userIds, start, end) {
    if (!userIds.length) return new Map();
    const leaves = await LeaveSnapshot.find({
        organizationId,
        userId: { $in: userIds },
        status: 'approved',
        startAt: { $lte: end },
        endAt: { $gte: start },
    }).sort({ startAt: 1 }).lean();
    const result = new Map();
    for (const leave of leaves) {
        if (!result.has(String(leave.userId))) result.set(String(leave.userId), leave);
    }
    return result;
}

function buildLeaveWindow(leave, { includeTypeName = false } = {}) {
    if (!leave) return null;
    return {
        startAt: leave.startAt,
        endAt: leave.endAt,
        allDay: leave.allDay !== false,
        ...(includeTypeName ? { type: leave.type || null, typeName: leave.typeName || null } : {}),
    };
}

function calculateTodayMemberStats(entries) {
    if (!entries || entries.length === 0) {
        return {
            workedMinutes: 0,
            workedHours: 0,
            breakMinutes: 0,
            latestClockIn: null,
            latestClockOut: null,
            activeClockIn: null,
            lastEntryToday: null,
        };
    }

    const sortedEntries = [...entries].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    let activeClockIn = null;
    let latestClockIn = null;
    let latestClockOut = null;
    let breakStart = null;
    let totalMinutes = 0;
    let breakMinutes = 0;

    for (const entry of sortedEntries) {
        switch (entry.entryType) {
            case 'clock_in':
                activeClockIn = entry;
                latestClockIn = entry;
                breakStart = null;
                break;
            case 'break_start':
                if (activeClockIn) {
                    breakStart = new Date(entry.timestamp);
                }
                break;
            case 'break_end':
                if (breakStart) {
                    breakMinutes += (new Date(entry.timestamp) - breakStart) / (1000 * 60);
                    breakStart = null;
                }
                break;
            case 'clock_out':
                if (activeClockIn) {
                    totalMinutes += (new Date(entry.timestamp) - new Date(activeClockIn.timestamp)) / (1000 * 60);
                    activeClockIn = null;
                }
                latestClockOut = entry;
                breakStart = null;
                break;
            default:
                break;
        }
    }

    const now = Date.now();

    if (activeClockIn) {
        totalMinutes += (now - new Date(activeClockIn.timestamp).getTime()) / (1000 * 60);
    }

    if (breakStart) {
        breakMinutes += (now - breakStart.getTime()) / (1000 * 60);
    }

    const workedMinutes = Math.max(0, totalMinutes - breakMinutes);

    return {
        workedMinutes: Math.round(workedMinutes),
        workedHours: parseFloat((workedMinutes / 60).toFixed(2)),
        breakMinutes: Math.round(breakMinutes),
        latestClockIn,
        latestClockOut,
        activeClockIn,
        lastEntryToday: sortedEntries[sortedEntries.length - 1] || null,
    };
}

function deriveStatusFromEntry(entry) {
    if (!entry) return 'not_clocked_in';

    if (entry.entryType === 'break_start') return 'on_break';
    if (entry.entryType === 'clock_in' || entry.entryType === 'break_end') return 'working';
    if (entry.entryType === 'clock_out') return 'clocked_out';

    return 'clocked_out';
}

// Day and week totals for the dashboard.
//
// Clock-ins are paired with clock-outs across the whole loaded range first
// (buildSessions, the same pairing the timesheet calculation uses), and each
// session is then assigned to the org-local day of its clock-in. A session
// crossing local midnight therefore counts in full on its clock-in day.
//
// An unclosed session only accrues time until now when it is the employee's
// current live session (activeClockInId). Sessions left open from an earlier
// day, or flagged as missed clock-outs, count zero until an end time is
// recorded; a reported end time counts like any other clock-out.
function summarizeSessions(entries, { activeClockInId = null, now = new Date(), timezone = DEFAULT_TIMEZONE } = {}) {
    const nowMs = new Date(now).getTime();
    const { sessions } = buildSessions(entries || []);
    return sessions.map(session => {
        const clockInAt = new Date(session.clockIn.timestamp);
        const isLive = !session.clockOut
            && !session.clockIn.missedClockOut
            && Boolean(activeClockInId)
            && session.clockIn._id !== undefined
            && String(session.clockIn._id) === String(activeClockInId);
        let workMinutes = 0;
        let breakMinutes = 0;
        if (session.clockOut || isLive) {
            const endMs = session.clockOut ? new Date(session.clockOut.timestamp).getTime() : nowMs;
            for (const pause of session.breaks) {
                breakMinutes += Math.max(0, (new Date(pause.end.timestamp) - new Date(pause.start.timestamp)) / 60000);
            }
            if (isLive && session.openBreak) {
                breakMinutes += Math.max(0, (nowMs - new Date(session.openBreak.timestamp).getTime()) / 60000);
            }
            workMinutes = Math.max(0, (endMs - clockInAt.getTime()) / 60000 - breakMinutes);
        }
        return { clockInAt, dateKey: localDateKey(clockInAt, timezone), workMinutes, breakMinutes };
    });
}

function calculateDayStats(entries, { activeClockInId = null, now = new Date(), timezone = DEFAULT_TIMEZONE, dateKey = null } = {}) {
    let workMinutes = 0;
    let breakMinutes = 0;
    for (const session of summarizeSessions(entries, { activeClockInId, now, timezone })) {
        if (dateKey && session.dateKey !== dateKey) continue;
        workMinutes += session.workMinutes;
        breakMinutes += session.breakMinutes;
    }

    return {
        hoursWorked: parseFloat((workMinutes / 60).toFixed(2)),
        minutesWorked: Math.round(workMinutes),
        breakMinutes: Math.round(breakMinutes),
        formatted: formatDuration(workMinutes),
    };
}

function calculateWeekStats(entries, {
    activeClockInId = null,
    now = new Date(),
    timezone = DEFAULT_TIMEZONE,
    weekStart = null,
    weekEnd = null,
} = {}) {
    const minutesByDay = new Map();
    for (const session of summarizeSessions(entries, { activeClockInId, now, timezone })) {
        // A session belongs to the week its clock-in falls in.
        if (weekStart && session.clockInAt < new Date(weekStart)) continue;
        if (weekEnd && session.clockInAt > new Date(weekEnd)) continue;
        minutesByDay.set(session.dateKey, (minutesByDay.get(session.dateKey) || 0) + session.workMinutes);
    }

    let totalHours = 0;
    let daysWorked = 0;
    for (const minutes of minutesByDay.values()) {
        const hours = parseFloat((minutes / 60).toFixed(2));
        totalHours += hours;
        if (hours > 0) daysWorked++;
    }

    return {
        totalHours: parseFloat(totalHours.toFixed(2)),
        daysWorked,
        averageHoursPerDay: daysWorked > 0 ? parseFloat((totalHours / daysWorked).toFixed(2)) : 0,
    };
}

// Helper function to format duration
function formatDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    return `${hours}h ${mins}m`;
}

module.exports = router;
module.exports._test = { buildLeaveWindow, buildTeamMemberRow, buildTeamSummary, getMissedClockOutMap, calculateDayStats, calculateWeekStats };
