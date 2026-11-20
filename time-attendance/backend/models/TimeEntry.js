const mongoose = require('mongoose');
const Schema = mongoose.Schema;

/**
 * TimeEntry Model
 * 
 * Represents a single clock event (clock in, clock out, break start, break end).
 * Multiple TimeEntry records form a complete work day.
 */
const TimeEntrySchema = new Schema({
    // User Identification (from IdP)
    userId: {
        type: String,
        required: true,
        index: true
    },
    userEmail: {
        type: String,
        required: true
    },
    userName: {
        type: String
    },

    // Organization (from IdP)
    organizationId: {
        type: String,
        required: true,
        index: true
    },
    organizationName: {
        type: String
    },

    // Team (from IdP)
    teamId: {
        type: String
    },
    teamName: {
        type: String
    },

    workMode: { type: String, enum: ['office', 'remote', 'client_site', 'other'], default: 'office' },
    locationId: String,
    jobCode: String,
    activityCode: String,
    costCentreCode: String,

    // Entry Type
    entryType: {
        type: String,
        enum: ['clock_in', 'clock_out', 'break_start', 'break_end'],
        required: true,
        index: true,
    },

    // Timestamp
    timestamp: {
        type: Date,
        required: true,
        default: Date.now,
        index: true,
    },

    // User's timezone at time of entry
    timezone: {
        type: String,
        default: 'UTC'
    },

    // Location Data (for GPS geofencing)
    location: {
        latitude: Number,
        longitude: Number,
        address: String,         // Short address (e.g., "123 Main St, Downtown")
        area: String,            // Suburb/neighbourhood
        city: String,            // City/town
        state: String,           // State/region
        country: String,         // Country
        displayName: String,     // Full address from geocoding
        accuracy: Number,        // GPS accuracy in meters
        verified: {
            type: Boolean,
            default: false
        },
    },

    // Source of the entry
    source: {
        type: String,
        enum: ['web', 'hub', 'mobile', 'kiosk', 'manual', 'import', 'auto'],
        default: 'web',
    },

    // Optional note from employee
    note: {
        type: String,
        maxlength: 500
    },

    // Manual entry or modification tracking
    isManualEntry: {
        type: Boolean,
        default: false
    },

    modifiedBy: {
        userId: String,
        userName: String,
        modifiedAt: Date,
        reason: String,
    },

    // Approved correction requests never erase original punches. Replaced
    // punches are retained as superseded audit evidence and excluded from
    // normal attendance calculations.
    correction: {
        state: { type: String, enum: ['active', 'superseded'] },
        exceptionId: { type: Schema.Types.ObjectId, ref: 'AttendanceException', index: true },
        replacesEntryIds: [{ type: Schema.Types.ObjectId, ref: 'TimeEntry' }],
        supersededAt: Date,
        supersededBy: String,
        supersededByName: String,
        reason: String,
        appliedAt: Date,
    },

    // Auto clock-out state (stored on the originating clock_in entry)
    autoClockOut: {
        warningSentAt: Date,
        warningEmailMessageId: String,
        manualReminderSentAt: Date,
        manualReminderEmailMessageId: String,
        manualReminderSentBy: String,
        autoClockedOutAt: Date,
        autoClockOutEntryId: {
            type: Schema.Types.ObjectId,
            ref: 'TimeEntry',
        },
    },

    // Missed clock-out (SS-1). Set on a clock_in when the employee did not
    // clock out before a later local day, and on the clock_out the employee
    // reported afterwards. Legacy entries simply omit these fields.
    missedClockOut: { type: Boolean },
    missedClockOutFlaggedAt: Date,
    endSource: { type: String, enum: ['employee_reported'] },
    endReportedAt: Date,

    // Link to timesheet if aggregated
    timesheetId: {
        type: Schema.Types.ObjectId,
        ref: 'Timesheet',
    },

    // Terminal events are always allowed so an employee cannot be trapped in
    // an active session. If the source period is protected, this links the
    // event to the automatically created correction version.
    protectedPeriodAdjustment: {
        sourceTimesheetId: { type: Schema.Types.ObjectId, ref: 'Timesheet' },
        sourceTimesheetStatus: String,
        sourceTimesheetVersion: Number,
        adjustmentTimesheetId: { type: Schema.Types.ObjectId, ref: 'Timesheet' },
        state: { type: String, enum: ['pending', 'version_created'] },
        reason: String,
        recordedAt: Date,
    },

    // Metadata
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    },
}, {
    timestamps: true,
});

TimeEntrySchema.pre(/^find/, function excludeSupersededCorrections(next) {
    if (!this.getOptions().includeSuperseded && this.getQuery()?.['correction.state'] === undefined) {
        this.where({ 'correction.state': { $ne: 'superseded' } });
    }
    next();
});

// Compound indexes for common queries
TimeEntrySchema.index({ userId: 1, organizationId: 1, timestamp: -1 });
TimeEntrySchema.index({ organizationId: 1, entryType: 1, timestamp: -1 });
TimeEntrySchema.index({ userId: 1, entryType: 1, timestamp: -1 });

// Pre-save middleware
TimeEntrySchema.pre('save', function (next) {
    this.updatedAt = new Date();
    next();
});

// Instance method to get paired entry (clock_in -> clock_out, break_start -> break_end)
TimeEntrySchema.methods.getPairedEntryType = function () {
    const pairMap = {
        'clock_in': 'clock_out',
        'clock_out': 'clock_in',
        'break_start': 'break_end',
        'break_end': 'break_start',
    };
    return pairMap[this.entryType];
};

// Static method to get today's entries for a user
TimeEntrySchema.statics.getTodayEntries = async function (userId, organizationId, timezone = 'UTC', now = new Date()) {
    const { localDayBounds } = require('../services/timeCalculationService');
    const { start: todayStart, end: todayEnd } = localDayBounds(now, timezone);

    return this.find({
        userId,
        organizationId,
        timestamp: { $gte: todayStart, $lte: todayEnd },
    }).sort({ timestamp: 1 });
};

// Static method to get current status (clocked in or out). A clock_in that
// was flagged as a missed clock-out is no longer the active session.
TimeEntrySchema.statics.getCurrentStatus = async function (userId, organizationId) {
    const { isActiveClockIn } = require('../services/missedClockOutService');
    const lastEntry = await this.findOne({
        userId,
        organizationId,
        entryType: { $in: ['clock_in', 'clock_out'] },
    }).sort({ timestamp: -1 });

    if (!lastEntry) {
        return { isClockedIn: false, lastEntry: null };
    }

    return {
        isClockedIn: isActiveClockIn(lastEntry),
        lastEntry,
    };
};

// Static method to check if user is on break. Only breaks inside the current
// open session count, so a break left open in an abandoned session cannot
// make a later session look like it is on break.
TimeEntrySchema.statics.isOnBreak = async function (userId, organizationId) {
    const { isClockedIn, lastEntry: clockEntry } = await this.getCurrentStatus(userId, organizationId);
    if (!isClockedIn) {
        return { onBreak: false, lastBreakEntry: null };
    }

    const lastBreakEntry = await this.findOne({
        userId,
        organizationId,
        entryType: { $in: ['break_start', 'break_end'] },
        timestamp: { $gte: clockEntry.timestamp },
    }).sort({ timestamp: -1 });

    if (!lastBreakEntry) {
        return { onBreak: false, lastBreakEntry: null };
    }

    return {
        onBreak: lastBreakEntry.entryType === 'break_start',
        lastBreakEntry,
    };
};

module.exports = mongoose.model('TimeEntry', TimeEntrySchema);
