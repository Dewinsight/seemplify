// Reliever rules for leave requests (SS-5). The organization's leave policy
// decides whether a reliever is off, optional or required.

const RELIEVER_REQUIREMENTS = ['off', 'optional', 'required'];

function relieverRequirement(policy = {}) {
  return RELIEVER_REQUIREMENTS.includes(policy.relieverRequirement) ? policy.relieverRequirement : 'optional';
}

// Colleagues an employee can pick: active members of the organization, not themselves.
// Only id and name are shared with the employee.
function listColleagues(roster = [], requesterId) {
  return roster
    .filter((member) => member.userId && member.userId !== String(requesterId) && member.accountId !== String(requesterId))
    .map((member) => ({ userId: member.userId, name: member.name }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Checks the chosen reliever against the policy and roster.
 * Returns { reliever } (null when none is needed) or { error, code }.
 */
function resolveReliever({ policy, roster = [], relieverUserId, requesterId }) {
  const requirement = relieverRequirement(policy);
  const chosen = String(relieverUserId || '').trim();

  if (requirement === 'off' || !chosen) {
    // Required only when there is someone to choose (not for a one-person team or org).
    if (requirement === 'required' && listColleagues(roster, requesterId).length > 0) {
      return { error: 'Choose a colleague to cover for you while you are away', code: 'RELIEVER_REQUIRED' };
    }
    return { reliever: null };
  }
  if (chosen === String(requesterId)) {
    return { error: 'You cannot choose yourself as your reliever', code: 'RELIEVER_INVALID' };
  }
  const member = roster.find((item) => item.userId === chosen);
  if (!member) {
    return { error: 'The chosen reliever is not an active colleague in your organization', code: 'RELIEVER_INVALID' };
  }
  return { reliever: { userId: member.userId, userName: member.name, userEmail: member.email } };
}

// Leave the reliever already has (pending or approved) that overlaps the dates.
// Only the dates are returned, never the leave type or reason.
async function findRelieverLeave(LeaveRequest, organizationId, relieverId, startDate, endDate) {
  const overlaps = await LeaveRequest.find({
    organizationId,
    userId: String(relieverId),
    status: { $in: ['pending', 'approved'] },
    startDate: { $lte: new Date(endDate) },
    endDate: { $gte: new Date(startDate) },
  }).select('startDate endDate status').sort({ startDate: 1 }).lean();
  return overlaps.map((item) => ({ startDate: item.startDate, endDate: item.endDate, status: item.status }));
}

module.exports = {
  RELIEVER_REQUIREMENTS,
  findRelieverLeave,
  listColleagues,
  relieverRequirement,
  resolveReliever,
};
