import { Account } from '../models/Account.js'
import { Organization } from '../models/Organization.js'
import { Team } from '../models/Team.js'
import { seedDefaultOrganizationTeams } from './organizationStructureService.js'
import { subscriptionService } from './subscriptionService.js'

export const ORGANIZATION_NAME_MAX_LENGTH = 100

/**
 * Create an organization with its owner, default teams and free trial, and make
 * it the owner's current organization. If a step fails, nothing is left behind.
 * The caller clears the owner's cached claims.
 */
export async function createOrganizationWithTrial({ owner, name, description, planChoice = null }) {
  const organization = await Organization.create({
    name: name.trim(),
    description: description?.trim(),
    owner: owner._id,
    planChoice,
    members: [{
      account: owner._id,
      role: 'owner',
      appAccess: { mode: 'all', appIds: [] },
      joinedAt: new Date(),
      status: 'active'
    }]
  })

  let subscription
  try {
    await seedDefaultOrganizationTeams(organization)
    subscription = await subscriptionService.assignDefaultTrialToOrganization(organization._id, owner._id)
  } catch (error) {
    await Team.deleteMany({ organization: organization._id }).catch(() => {})
    await Organization.findByIdAndDelete(organization._id).catch(() => {})
    throw error
  }

  await Account.updateOne({ _id: owner._id }, {
    $push: {
      organizations: {
        organization: organization._id,
        role: 'owner',
        appAccess: { mode: 'all', appIds: [] },
        joinedAt: new Date(),
        isActive: true
      }
    },
    // updatedAt also tells other processes that cached claims are old.
    $set: { currentOrganization: organization._id, updatedAt: new Date() }
  })

  return {
    organization,
    subscription,
    trialWelcome: subscriptionService.buildDefaultTrialWelcomePayload({ organizationName: organization.name, subscription })
  }
}

/**
 * Create the organization someone named while signing up, once their email is
 * confirmed. Returns null when there is none. The name is taken off the account
 * first, so confirming twice cannot create two.
 */
export async function createSignupOrganization(accountId) {
  const before = await Account.findOneAndUpdate(
    { _id: accountId, emailVerified: true, 'signupOrganization.name': { $type: 'string' } },
    { $unset: { signupOrganization: 1 } }
  )
  if (!before) return null
  const { name, planChoice } = before.signupOrganization
  return createOrganizationWithTrial({ owner: before, name, planChoice: planChoice?.toObject?.() || planChoice || null })
}
