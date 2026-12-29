import mongoose from 'mongoose'
import { Organization } from '../models/Organization.js'
import { Team } from '../models/Team.js'
import { authorizationHasPermission, resolveOrganizationAuthorization } from './accessControlService.js'

const PEOPLE_ACCOUNT_FIELDS = 'sub email profile.name profile.picture profile.personalInfo.phoneNumbers'

function statusError(status, message) {
  return Object.assign(new Error(message), { status })
}

// Loads the data the People directory needs and decides whether the caller is
// HR. HR = the caller's resolved Identity permission `members.manage` (owner,
// admin, hr_manager by default; custom access policies are honoured).
export async function loadPeopleDirectoryContext(orgId, user) {
  if (!mongoose.isValidObjectId(orgId)) throw statusError(404, 'Organization not found')
  const organization = await Organization.findById(orgId).populate('members.account', PEOPLE_ACCOUNT_FIELDS)
  if (!organization) throw statusError(404, 'Organization not found')

  const actorId = String(user?._id || '')
  const member = organization.members.find(entry =>
    entry.status === 'active' && String(entry.account?._id || entry.account) === actorId)
  if (!member) throw statusError(403, 'Not a member of this organization')

  const authorization = await resolveOrganizationAuthorization({ account: user, organization, member })
  const teams = await Team.find({ organization: orgId })
    .select('organization name parentTeam department manager members')
    .lean()

  return {
    organization,
    teams,
    isHr: authorizationHasPermission(authorization, 'identity', 'members.manage'),
    permissionsByApp: authorization?.permissionsByApp || {}
  }
}
