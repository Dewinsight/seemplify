const mongoose = require('mongoose');
const User = require('../models/User');
const InterviewStage = require('../models/InterviewStage');
const {
  organizationOwnsCandidate,
  organizationOwnsInterview,
  organizationOwnsJob
} = require('../utils/organizationResourceScope');

const NAMES = { interview: 'Interview', job: 'Job', candidate: 'Candidate', stage: 'Stage', member: 'User' };

const CHECKS = {
  interview: organizationOwnsInterview,
  job: organizationOwnsJob,
  candidate: organizationOwnsCandidate,
  stage: async (id, organizationId) => {
    const stage = await InterviewStage.findById(id).select('jobId').lean();
    return organizationOwnsJob(stage?.jobId, organizationId);
  },
  member: async (id, organizationId) => Boolean(await User.exists({
    _id: id,
    organizationMemberships: { $elemMatch: { organization: organizationId, isActive: true } }
  }))
};

/**
 * Refuses a request that names a record belonging to another company. Goes after
 * requireOrganization. `pick` returns the ids the request names; empty ones are
 * left for the handler to validate. Another company's record gets the same answer
 * as one that does not exist, so ids cannot be probed.
 */
const ownRecord = (kind, pick) => async (req, res, next) => {
  try {
    const picked = pick(req);
    const ids = [...new Set((Array.isArray(picked) ? picked : [picked]).filter(Boolean).map(String))];
    const owned = await Promise.all(ids.map((id) => (
      mongoose.isObjectIdOrHexString(id) && CHECKS[kind](id, req.user.currentOrganization)
    )));
    if (owned.every(Boolean)) return next();
    const message = `${NAMES[kind]} not found`;
    return res.status(404).json({ success: false, error: message, message, msg: message });
  } catch (error) {
    return next(error);
  }
};

module.exports = ownRecord;
