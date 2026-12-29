// A new hire is a candidate whose offer was accepted and who is not an
// employee yet. Nobody else can be onboarded.
const Candidate = require('../models/Candidate');
const PeopleTransition = require('../models/CandidateOnboarding');
const { searchPattern } = require('../utils/searchPattern');

const OPEN_STATUSES = ['draft', 'pending', 'in_progress', 'ready_to_provision', 'failed'];
// Records made so that an existing employee could use the candidate portal.
// They were never applicants. candidateSearchService leaves them out as well.
const EMPLOYEE_SHADOW_SOURCES = ['People Transition', 'Payroll People Transition'];
const NOT_A_SHADOW = { source: { $nin: EMPLOYEE_SHADOW_SOURCES } };

function newHireFilter(organizationId) {
  return {
    organization: organizationId,
    ...NOT_A_SHADOW,
    deletionState: { $ne: 'tombstoned' },
    'employment.idpAccountId': { $in: [null, ''] },
    status: { $nin: ['Rejected', 'Exited', 'Retired'] },
    $or: [{ 'offer.status': 'accepted' }, { status: 'Hired', 'offer.status': { $nin: ['sent', 'declined'] } }]
  };
}

async function isNewHire(candidate) {
  return Boolean(await Candidate.exists({ ...newHireFilter(candidate.organization), _id: candidate._id }));
}

/** New hires with the onboarding each one already has, if any. */
async function listNewHires(organizationId, { search = '', includeStarted = false, limit = 100 } = {}) {
  const filter = { $and: [newHireFilter(organizationId)] };
  if (search) {
    const pattern = searchPattern(search);
    filter.$and.push({ $or: ['firstName', 'lastName', 'email', 'position'].map((field) => ({ [field]: pattern })) });
  }
  const candidates = await Candidate.find(filter)
    .select('firstName lastName email phone position status offer jobAppliedFor')
    .populate('jobAppliedFor', 'title department')
    .sort({ 'offer.decidedAt': -1, _id: -1 }).limit(500).lean();
  const onboardings = await PeopleTransition.find({
    organization: organizationId,
    candidate: { $in: candidates.map((candidate) => candidate._id) },
    processType: { $in: ['onboarding', null] },
    status: { $nin: ['cancelled', 'rejected'] }
  }).select('candidate status').sort({ createdAt: -1 }).lean();
  const started = new Map(onboardings.map((row) => [String(row.candidate), { id: row._id, status: row.status }]));
  return candidates
    .map((candidate) => ({ ...candidate, onboarding: started.get(String(candidate._id)) || null }))
    // Someone with a finished onboarding already became an employee.
    .filter((candidate) => includeStarted ? !['completed', 'provisioned'].includes(candidate.onboarding?.status) : !candidate.onboarding)
    .slice(0, limit);
}

module.exports = { EMPLOYEE_SHADOW_SOURCES, NOT_A_SHADOW, OPEN_STATUSES, isNewHire, listNewHires, newHireFilter };
