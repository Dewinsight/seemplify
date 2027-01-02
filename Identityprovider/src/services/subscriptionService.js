import mongoose from 'mongoose'
import Plan from '../models/Plan.js'
import Subscription from '../models/Subscription.js'
import SubscriptionRequest from '../models/SubscriptionRequest.js'
import { Organization } from '../models/Organization.js'
import { Account } from '../models/Account.js'
import { emailService } from './emailService.js'
import { planRequestEmail, planRequestRecipients } from './planRequestEmail.js'
import {
  buildDefaultTrialPlanData,
  DEFAULT_TRIAL_APP_NAMES,
  DEFAULT_TRIAL_PLAN_DAYS,
  DEFAULT_TRIAL_PLAN_NAME,
  DEFAULT_TRIAL_PLAN_SLUG
} from '../config/defaultTrialPlan.js'
import { createEmptyPlanFeatures } from '../config/planFeatures.js'
import { createEmptyPlanLimits } from '../config/planLimits.js'
import { PlanPricingError, hasPriceRows, normalizeCountryCode, quotePlan, readEmployeeCount } from '../utils/planPricing.js'
import { withCurrentPrices } from './planExchangeRates.js'
import { listCountries } from './geographyService.js'

const EMPTY_EFFECTIVE_FEATURES = Object.freeze(createEmptyPlanFeatures())

const cloneEmptyEffectiveFeatures = () => ({ ...EMPTY_EFFECTIVE_FEATURES })

/** Where an organization is billed: what it told us, else its head office. */
export const billingCountryOf = (organization) => normalizeCountryCode(organization?.billingCountry) ||
  normalizeCountryCode((organization?.branches || []).find(branch => branch.isHeadOffice)?.countryCode)

const activeMemberCount = (organization) => organization.members.filter(member => member.status === 'active').length

const hasActiveSubscriptionAccess = (subscription) => {
  if (!subscription || subscription.status !== 'active' || !subscription.endDate) {
    return false
  }

  return new Date(subscription.endDate).getTime() >= Date.now()
}

/**
 * Subscription Service
 *
 * Handles all subscription-related business logic including:
 * - Subscription requests
 * - Subscription creation and management
 * - Plan management
 * - Notifications
 * - Access control
 */
class SubscriptionService {
  constructor() {
    this.gracePeriodDays = 7 // Days of grace after expiration
  }

  // ========================================
  // PLAN OPERATIONS
  // ========================================

  /**
   * Get all active public plans
   */
  async getPublicPlans() {
    return Plan.findPublicPlans()
  }

  /**
   * Get all plans (for admin)
   */
  async getAllPlans() {
    return Plan.find().sort({ displayOrder: 1, createdAt: -1 })
  }

  /**
   * Get plan by ID
   */
  async getPlanById(planId) {
    return Plan.findById(planId)
  }

  /**
   * Get plan by slug
   */
  async getPlanBySlug(slug) {
    return Plan.findBySlug(slug)
  }

  /**
   * Create a new plan
   */
  async createPlan(planData, createdBy) {
    const plan = new Plan({
      ...planData,
      pricing: await withCurrentPrices(planData.pricing),
      createdBy
    })
    return plan.save()
  }

  /**
   * Update a plan
   */
  async updatePlan(planId, planData, updatedBy) {
    const plan = await Plan.findById(planId)
    if (!plan) {
      throw new Error('Plan not found')
    }

    const { pricing, limits, ...rest } = planData
    // Only the prices and limits that were sent change; the others stay.
    if (pricing) plan.set('pricing', await withCurrentPrices({ ...plan.pricing.toObject(), ...pricing }))
    if (limits) plan.set('limits', { ...plan.limits.toObject(), ...limits })
    Object.assign(plan, rest, { updatedBy })
    return plan.save()
  }

  /**
   * Deactivate a plan (soft delete)
   */
  async deactivatePlan(planId) {
    const plan = await Plan.findById(planId)
    if (!plan) {
      throw new Error('Plan not found')
    }

    plan.isActive = false
    return plan.save()
  }

  /**
   * Ensure the default free trial plan exists and matches the current defaults.
   */
  async ensureDefaultTrialPlan() {
    const planData = buildDefaultTrialPlanData()
    const plan = await Plan.findOne({ slug: planData.slug })

    if (!plan) return new Plan(planData).save()

    plan.name = planData.name
    plan.slug = planData.slug
    plan.description = planData.description
    plan.pricing = planData.pricing
    plan.limits = planData.limits
    plan.bankFiles = planData.bankFiles
    plan.aiCredits = planData.aiCredits
    plan.support = planData.support
    plan.hideHubCards = planData.hideHubCards
    plan.showComingSoonCards = planData.showComingSoonCards
    plan.features = planData.features
    plan.isActive = planData.isActive
    plan.isPublic = planData.isPublic
    plan.isRequestable = planData.isRequestable !== false
    plan.isFeatured = planData.isFeatured
    plan.isTrial = planData.isTrial
    plan.trialDays = planData.trialDays
    plan.displayOrder = planData.displayOrder
    plan.badgeText = planData.badgeText
    plan.color = planData.color

    return plan.save()
  }

  /**
   * What this organization pays on a plan. A per-employee plan needs the
   * country the company is registered in and at least today's number of staff.
   */
  priceForOrganization(plan, organization, { billingCycle, employees, countries, billingCountry }) {
    if (!hasPriceRows(plan)) {
      return { ...quotePlan(plan, { billingCycle }), billingCountry: null }
    }
    const country = billingCountry ? normalizeCountryCode(billingCountry) : billingCountryOf(organization)
    if (!country || !listCountries().some(item => item.code === country)) {
      throw new PlanPricingError('Choose the country your company is registered in.', 'BILLING_COUNTRY_REQUIRED')
    }
    const count = readEmployeeCount(employees)
    const staff = activeMemberCount(organization)
    if (count && count < staff) {
      throw new PlanPricingError(`You have ${staff} active staff in Seemplify. Enter ${staff} or more.`, 'TOO_FEW_EMPLOYEES')
    }
    return { ...quotePlan(plan, { countryCode: country, employees: count, countries, billingCycle }), billingCountry: country }
  }

  /**
   * The AI hiring that goes with a plan. `wanted` is a plan id, '' for none, or
   * undefined to keep what the organization has now.
   */
  async aiHiringFor(wanted, current, { currency, billingCycle }) {
    const kept = current?.aiHiring?.plan?._id?.toString()
    const id = wanted === undefined ? kept : wanted ? String(wanted) : null
    if (!id) return null
    const plan = mongoose.isValidObjectId(id) ? await Plan.findById(id) : null
    // One taken off sale stays with the organizations that already have it.
    const onSale = plan?.isActive && plan.isPublic && plan.isRequestable !== false
    if (plan?.product !== 'ai_hiring' || (!onSale && id !== kept)) {
      throw new PlanPricingError('That AI hiring plan is not available. Choose another one.', 'AI_HIRING_NOT_AVAILABLE')
    }
    return {
      plan,
      price: quotePlan(plan, { currency, billingCycle }).amount,
      startedAt: id === kept ? current.aiHiring.startedAt : null
    }
  }

  /** AI hiring is added to a paid plan that is running; it has no apps of its own to sell. */
  assertTakesAiHiring(subscription) {
    if (!hasActiveSubscriptionAccess(subscription) || !subscription.plan || subscription.plan.isTrial) {
      throw new PlanPricingError('Choose a plan first. You can add AI hiring on the same form.', 'PLAN_REQUIRED')
    }
  }

  /** Puts AI hiring on a running plan, in place of any it had. The end date stays. */
  async addAiHiring(subscription, { plan, price }) {
    subscription.priceAtPurchase += price - (subscription.aiHiring?.price || 0)
    subscription.aiHiring = { plan: plan._id, price, startedAt: new Date() }
    await subscription.save()
    return subscription
  }

  /** Compared by monthly price in the same currency, else by the order plans are shown in. */
  isUpgrade(plan, current, terms) {
    const monthly = (amount, cycle) => (cycle === 'yearly' ? amount / 12 : amount)
    if (terms.model === 'flat' && current.plan.pricing.model !== 'per_employee') {
      return plan.pricing.monthly > current.plan.pricing.monthly
    }
    if (terms.currency === current.currency) {
      return monthly(terms.amount, terms.billingCycle) > monthly(current.priceAtPurchase, current.billingCycle)
    }
    return (plan.displayOrder || 0) > (current.plan.displayOrder || 0)
  }

  async rememberBillingCountry(organization, { billingCountry }) {
    if (!billingCountry || organization.billingCountry === billingCountry) return
    await Organization.updateOne({ _id: organization._id }, { $set: { billingCountry } })
  }

  // ========================================
  // SUBSCRIPTION REQUEST OPERATIONS
  // ========================================

  /**
   * Create a subscription request
   */
  async createSubscriptionRequest(data, requestedBy) {
    const { organizationId, billingCycle, contactInfo, message, employees, countries, billingCountry, aiHiringPlanId } = data
    const planId = String(data.planId)

    // Validate organization
    const organization = await Organization.findById(organizationId)
    if (!organization) {
      throw new Error('Organization not found')
    }

    // Check if user is member of organization
    const isMember = organization.isMember(requestedBy._id)
    if (!isMember) {
      throw new Error('You must be a member of this organization')
    }

    // Validate plan
    const plan = await Plan.findById(planId)
    if (!plan || !plan.isActive || !plan.isPublic) {
      throw new Error('Plan not found or unavailable')
    }
    if (plan.isRequestable === false) {
      throw new Error('Plan is not requestable')
    }

    // Check for existing pending request
    const existingRequest = await SubscriptionRequest.findOne({
      organization: organizationId,
      status: 'pending',
      expiresAt: { $gte: new Date() }
    })
    if (existingRequest) {
      throw new Error('You already have a pending subscription request')
    }

    const activeSubscription = await Subscription.findActiveForOrg(organizationId)
    let terms
    let aiHiring
    let requestType = 'new'

    if (plan.product === 'ai_hiring') {
      this.assertTakesAiHiring(activeSubscription)
      if (activeSubscription.aiHiring?.plan?._id.toString() === planId) {
        throw new PlanPricingError('You already have this AI hiring plan.', 'AI_HIRING_ALREADY_ADDED')
      }
      // Billed with the plan it is added to, so it takes that plan's currency and cycle.
      terms = quotePlan(plan, { currency: activeSubscription.currency, billingCycle: activeSubscription.billingCycle })
      terms.billingCountry = activeSubscription.billingCountry
      aiHiring = { plan, price: terms.amount }
      requestType = 'add_on'
    } else {
      terms = this.priceForOrganization(plan, organization, { billingCycle, employees, countries, billingCountry })
      aiHiring = await this.aiHiringFor(aiHiringPlanId, activeSubscription, terms)
      if (aiHiring) terms.amount += aiHiring.price
      if (activeSubscription) {
        // Compare plans to determine if upgrade/downgrade/renewal
        if (activeSubscription.plan._id.toString() === planId) {
          requestType = 'renewal'
        } else if (this.isUpgrade(plan, activeSubscription, terms)) {
          requestType = 'upgrade'
        } else {
          requestType = 'downgrade'
        }
      }
    }

    // Create request
    const request = new SubscriptionRequest({
      organization: organizationId,
      plan: planId,
      requestedBy: requestedBy._id,
      billingCycle: terms.billingCycle,
      requestType,
      currentSubscription: activeSubscription?._id || null,
      contactInfo,
      message,
      priceAtRequest: terms.amount,
      currency: terms.currency,
      employees: terms.employees,
      countries: terms.countries,
      billingCountry: terms.billingCountry,
      aiHiring: aiHiring ? { plan: aiHiring.plan._id, price: aiHiring.price } : undefined
    })

    await request.save()
    await this.rememberBillingCountry(organization, terms)

    // Send notification to admins
    await this.notifyAdminsOfNewRequest(request)

    return request
  }

  /**
   * Get pending requests (for admin)
   */
  async getPendingRequests() {
    return SubscriptionRequest.findPending()
  }

  /**
   * Get all requests (for admin)
   */
  async getAllRequests(filters = {}) {
    const query = {}

    if (filters.status) {
      query.status = filters.status
    }

    if (filters.organizationId) {
      query.organization = filters.organizationId
    }

    return SubscriptionRequest.find(query)
      .sort({ createdAt: -1 })
      .populate(['organization', 'plan', 'requestedBy', 'processedBy'])
  }

  /**
   * Get request by ID
   */
  async getRequestById(requestId) {
    return SubscriptionRequest.findById(requestId)
      .populate(['organization', 'plan', 'aiHiring.plan', 'requestedBy', 'processedBy', 'currentSubscription'])
  }

  /**
   * Approve a subscription request
   */
  async approveRequest(requestId, adminId, options = {}) {
    const { notes, customStartDate, customEndDate, customLimits, customFeatures } = options

    const request = await this.getRequestById(requestId)
    if (!request) {
      throw new Error('Request not found')
    }

    if (request.status !== 'pending') {
      throw new Error('Request is not pending')
    }

    if (request.isExpired) {
      throw new Error('Request has expired')
    }

    if (request.requestType === 'add_on') {
      const current = await Subscription.findActiveForOrg(request.organization._id)
      this.assertTakesAiHiring(current)
      if (current._id.toString() !== request.currentSubscription?._id.toString()) {
        throw new PlanPricingError('The plan has changed since this was asked for. Reject it and ask the customer to send it again.', 'PLAN_CHANGED')
      }
      const subscription = await this.addAiHiring(current, { plan: request.plan, price: request.priceAtRequest })
      await request.approve(adminId, notes, subscription._id)
      await this.notifyUserOfApproval(request, subscription)
      return { request, subscription }
    }

    // Calculate subscription dates
    const startDate = customStartDate || new Date()
    let endDate

    if (customEndDate) {
      endDate = new Date(customEndDate)
    } else {
      const duration = request.billingCycle === 'yearly' ? 365 : 30
      endDate = new Date(startDate.getTime() + duration * 24 * 60 * 60 * 1000)
    }

    const gracePeriodEnd = new Date(endDate.getTime() + this.gracePeriodDays * 24 * 60 * 60 * 1000)

    // Expire previous subscription if exists
    if (request.currentSubscription) {
      const previousSub = await Subscription.findById(request.currentSubscription)
      if (previousSub) {
        previousSub.status = 'expired'
        previousSub.endDate = new Date()
        await previousSub.save()
      }
    }

    const previousHiring = request.currentSubscription?.aiHiring
    const keepsHiring = request.aiHiring?.plan && previousHiring?.plan?.toString() === request.aiHiring.plan._id.toString()

    // Create new subscription
    const subscription = new Subscription({
      organization: request.organization._id,
      plan: request.plan._id,
      billingCycle: request.billingCycle,
      priceAtPurchase: request.priceAtRequest,
      currency: request.currency,
      employees: request.employees,
      countries: request.countries,
      billingCountry: request.billingCountry,
      aiHiring: request.aiHiring?.plan
        // The credit month carries on when the same AI hiring is renewed.
        ? { plan: request.aiHiring.plan._id, price: request.aiHiring.price, startedAt: keepsHiring ? previousHiring.startedAt : startDate }
        : undefined,
      status: 'active',
      startDate,
      endDate,
      gracePeriodEnd,
      approvedBy: adminId,
      approvedAt: new Date(),
      notes,
      previousSubscription: request.currentSubscription,
      upgradeFromPlan: request.requestType === 'upgrade' ? request.currentSubscription?.plan : null,
      downgradeFromPlan: request.requestType === 'downgrade' ? request.currentSubscription?.plan : null,
      originatingRequest: request._id,
      customLimits,
      customFeatures
    })

    await subscription.save()

    // Update request
    await request.approve(adminId, notes, subscription._id)

    // Update organization subscription cache
    const organization = await Organization.findById(request.organization._id)
    await organization.updateSubscriptionCache(subscription)

    // Send notification to requester
    await this.notifyUserOfApproval(request, subscription)

    return { request, subscription }
  }

  /**
   * Reject a subscription request
   */
  async rejectRequest(requestId, adminId, reason, notes) {
    const request = await this.getRequestById(requestId)
    if (!request) {
      throw new Error('Request not found')
    }

    if (request.status !== 'pending') {
      throw new Error('Request is not pending')
    }

    await request.reject(adminId, reason, notes)

    // Send notification to requester
    await this.notifyUserOfRejection(request, reason)

    return request
  }

  /**
   * Cancel a subscription request (by user)
   */
  async cancelRequest(requestId, userId) {
    const request = await SubscriptionRequest.findById(requestId)
    if (!request) {
      throw new Error('Request not found')
    }

    if (request.requestedBy.toString() !== userId.toString()) {
      throw new Error('You can only cancel your own requests')
    }

    return request.cancel()
  }

  // ========================================
  // SUBSCRIPTION OPERATIONS
  // ========================================

  /**
   * Get subscription for organization
   */
  async getSubscriptionForOrg(organizationId) {
    const subscription = await Subscription.findActiveForOrg(organizationId)

    // Repair records created by the former extension behaviour, which moved an
    // expired subscription's end date into the future without reactivating it.
    // This makes the fix effective for already-renewed organizations as soon as
    // their subscription is read, without granting access to cancelled or
    // suspended subscriptions.
    if (
      subscription?.status === 'expired' &&
      subscription.endDate &&
      new Date(subscription.endDate).getTime() >= Date.now()
    ) {
      subscription.status = 'active'
      subscription.accessRemovalEmailSent = false
      await subscription.save()

      const organization = await Organization.findById(organizationId)
      if (organization) {
        await organization.updateSubscriptionCache(subscription)
      }
    }

    return subscription
  }

  /**
   * Get all subscriptions for organization
   */
  async getAllSubscriptionsForOrg(organizationId) {
    return Subscription.findAllForOrg(organizationId)
  }

  /**
   * Get subscription by ID
   */
  async getSubscriptionById(subscriptionId) {
    return Subscription.findById(subscriptionId).populate(['plan', 'organization', 'approvedBy'])
  }

  /**
   * Get all subscriptions (for admin)
   */
  async getAllSubscriptions(filters = {}) {
    const query = {}

    if (filters.status) {
      query.status = filters.status
    }

    if (filters.organizationId) {
      query.organization = filters.organizationId
    }

    if (filters.planId) {
      query.plan = filters.planId
    }

    return Subscription.find(query)
      .sort({ createdAt: -1 })
      .populate(['plan', 'organization'])
  }

  /**
   * Create subscription directly (admin bypass)
   */
  async createSubscriptionDirectly(data, adminId) {
    const {
      organizationId,
      planId,
      billingCycle,
      startDate,
      endDate,
      customLimits,
      customFeatures,
      notes,
      employees,
      countries,
      billingCountry,
      aiHiringPlanId
    } = data

    const organization = await Organization.findById(organizationId)
    if (!organization) {
      throw new Error('Organization not found')
    }

    const plan = await Plan.findById(planId)
    if (!plan) {
      throw new Error('Plan not found')
    }

    const existingSubscription = await Subscription.findActiveForOrg(organizationId)
    if (plan.product === 'ai_hiring') {
      this.assertTakesAiHiring(existingSubscription)
      const { currency, billingCycle: cycle } = existingSubscription
      return this.addAiHiring(existingSubscription, { plan, price: quotePlan(plan, { currency, billingCycle: cycle }).amount })
    }

    // Priced before the current subscription is ended, so a refusal changes nothing.
    const terms = this.priceForOrganization(plan, organization, {
      billingCycle,
      employees: employees || activeMemberCount(organization),
      countries,
      billingCountry
    })

    const aiHiring = await this.aiHiringFor(aiHiringPlanId, existingSubscription, terms)
    if (aiHiring) terms.amount += aiHiring.price

    if (existingSubscription) {
      // Expire it
      existingSubscription.status = 'expired'
      existingSubscription.endDate = new Date()
      await existingSubscription.save()
    }

    const start = startDate ? new Date(startDate) : new Date()
    let end

    if (endDate) {
      end = new Date(endDate)
    } else {
      const duration = billingCycle === 'yearly' ? 365 : 30
      end = new Date(start.getTime() + duration * 24 * 60 * 60 * 1000)
    }

    const gracePeriodEnd = new Date(end.getTime() + this.gracePeriodDays * 24 * 60 * 60 * 1000)

    const subscription = new Subscription({
      organization: organizationId,
      plan: planId,
      billingCycle,
      priceAtPurchase: terms.amount,
      currency: terms.currency,
      employees: terms.employees,
      countries: terms.countries,
      billingCountry: terms.billingCountry,
      aiHiring: aiHiring ? { plan: aiHiring.plan._id, price: aiHiring.price, startedAt: aiHiring.startedAt || start } : undefined,
      status: 'active',
      startDate: start,
      endDate: end,
      gracePeriodEnd,
      approvedBy: adminId,
      approvedAt: new Date(),
      notes,
      previousSubscription: existingSubscription?._id,
      customLimits,
      customFeatures
    })

    await subscription.save()
    await this.rememberBillingCountry(organization, terms)

    // Update organization
    await organization.updateSubscriptionCache(subscription)

    return subscription
  }

  /**
   * Assign the default free trial plan to a newly created organization.
   */
  async assignDefaultTrialToOrganization(organizationId, approvedBy = null) {
    const organization = await Organization.findById(organizationId)
    if (!organization) {
      throw new Error('Organization not found')
    }

    const existingSubscription = await Subscription.findActiveForOrg(organizationId)
    if (existingSubscription) {
      return existingSubscription
    }

    const plan = await this.ensureDefaultTrialPlan()
    const startDate = new Date()
    const endDate = new Date(startDate.getTime() + ((plan.trialDays || DEFAULT_TRIAL_PLAN_DAYS) * 24 * 60 * 60 * 1000))

    const subscription = new Subscription({
      organization: organizationId,
      plan: plan._id,
      billingCycle: 'monthly',
      priceAtPurchase: 0,
      currency: plan.pricing?.currency || 'NGN',
      status: 'active',
      startDate,
      endDate,
      gracePeriodEnd: endDate,
      approvedBy,
      approvedAt: new Date(),
      notes: `Automatically assigned ${DEFAULT_TRIAL_PLAN_NAME} on organization creation.`
    })

    await subscription.save()
    await organization.updateSubscriptionCache(subscription)

    return Subscription.findById(subscription._id).populate('plan')
  }

  /**
   * Build the user-facing summary for the default free trial assignment.
   */
  buildDefaultTrialWelcomePayload({ organizationName, subscription }) {
    const trialDays = Number(subscription?.plan?.trialDays || DEFAULT_TRIAL_PLAN_DAYS)

    return {
      organizationName,
      planName: subscription?.plan?.name || DEFAULT_TRIAL_PLAN_NAME,
      planSlug: subscription?.plan?.slug || DEFAULT_TRIAL_PLAN_SLUG,
      trialDays,
      expiresAt: subscription?.endDate || null,
      accessSummary: 'Every app is open to you during the trial:',
      accessibleApps: [...DEFAULT_TRIAL_APP_NAMES],
      headline: `${organizationName} is ready`,
      subheadline: `Your free trial lasts ${trialDays} day${trialDays === 1 ? '' : 's'}.`
    }
  }

  /**
   * Extend subscription
   */
  async extendSubscription(subscriptionId, days, adminId, notes) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }

    // Add notes about extension
    subscription.notes = (subscription.notes ? subscription.notes + '\n' : '') +
      `Extended by ${days} days on ${new Date().toISOString()}: ${notes || 'Admin extension'}`

    await subscription.extend(days)

    // Update organization cache
    const organization = await Organization.findById(subscription.organization)
    await organization.updateSubscriptionCache(subscription)

    return subscription
  }

  /**
   * Expire a subscription immediately and start the grace period from now.
   */
  async expireSubscription(subscriptionId, adminId, reason) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }
    if (subscription.status === 'cancelled') {
      throw new Error('Cancelled subscriptions cannot be expired')
    }
    if (subscription.status === 'expired') {
      throw new Error('Subscription is already expired')
    }

    const auditNote = `Manually expired on ${new Date().toISOString()} by admin`
    subscription.notes = (subscription.notes ? subscription.notes + '\n' : '') + `${auditNote}${reason ? `: ${reason}` : ''}`

    await subscription.expire(this.gracePeriodDays)

    const organization = await Organization.findById(subscription.organization)
    if (organization) {
      await organization.updateSubscriptionCache(subscription)
    }

    await this.notifyOrgOfExpiry(subscription)

    return subscription
  }

  /**
   * Cancel subscription
   */
  async cancelSubscription(subscriptionId, reason, cancelledBy) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }

    await subscription.cancel(reason, cancelledBy)

    // Update organization cache
    const organization = await Organization.findById(subscription.organization)
    await organization.updateSubscriptionCache(null)

    return subscription
  }

  /**
   * Suspend subscription
   */
  async suspendSubscription(subscriptionId, reason) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }

    await subscription.suspend(reason)

    // Update organization cache
    const organization = await Organization.findById(subscription.organization)
    await organization.updateSubscriptionCache(subscription)

    return subscription
  }

  /**
   * Reactivate subscription
   */
  async reactivateSubscription(subscriptionId) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }

    await subscription.reactivate()

    // Update organization cache
    const organization = await Organization.findById(subscription.organization)
    await organization.updateSubscriptionCache(subscription)

    return subscription
  }

  /**
   * Update subscription custom limits/features
   */
  async updateSubscriptionCustomizations(subscriptionId, customLimits, customFeatures, notes) {
    const subscription = await Subscription.findById(subscriptionId)
    if (!subscription) {
      throw new Error('Subscription not found')
    }

    if (customLimits) {
      subscription.customLimits = { ...subscription.customLimits?.toObject(), ...customLimits }
    }

    if (customFeatures) {
      subscription.customFeatures = { ...subscription.customFeatures?.toObject(), ...customFeatures }
    }

    if (notes) {
      subscription.notes = (subscription.notes ? subscription.notes + '\n' : '') + notes
    }

    return subscription.save()
  }

  // ========================================
  // ACCESS CONTROL
  // ========================================

  /**
   * Check if organization can access an app
   */
  async canAccessApp(organizationId, appKey) {
    const subscription = await this.getSubscriptionForOrg(organizationId)
    if (!hasActiveSubscriptionAccess(subscription)) return false

    return subscription.canAccessApp(appKey)
  }

  /**
   * Check if organization can add more members
   */
  async canAddMembers(organizationId, currentMemberCount) {
    const subscription = await this.getSubscriptionForOrg(organizationId)
    if (!hasActiveSubscriptionAccess(subscription)) return false

    return subscription.canAddMembers(currentMemberCount)
  }

  /**
   * Refuse one more person when the plan is full. Invitations were never
   * limited on the older flat plans, so those keep working as before.
   * `waiting` is the number of invitations already sent and not answered.
   */
  async assertRoomForInvitation(organization, waiting = 0) {
    const subscription = await this.getSubscriptionForOrg(organization._id)
    if (!hasActiveSubscriptionAccess(subscription)) return
    const plan = subscription.plan
    if (!plan || (plan.pricing.model !== 'per_employee' && !plan.isTrial)) return
    const { maxMembers } = await subscription.getEffectiveLimits()
    if (maxMembers === null || activeMemberCount(organization) + waiting < maxMembers) return
    const error = new Error(`Your plan covers ${maxMembers} staff, and every place is taken${waiting ? ' or waiting on an invitation' : ''}. Choose a larger plan to add more.`)
    error.code = 'PLAN_STAFF_LIMIT'
    error.statusCode = 409
    throw error
  }

  /**
   * Get organization's effective features
   */
  async getEffectiveFeatures(organizationId) {
    const subscription = await this.getSubscriptionForOrg(organizationId)
    if (!hasActiveSubscriptionAccess(subscription)) {
      return cloneEmptyEffectiveFeatures()
    }

    return subscription.getEffectiveFeatures()
  }

  /** AI credits a month for Recruiter: null when the plan does not say, 0 without an active plan. */
  async getAiHiring(organizationId) {
    const subscription = await this.getSubscriptionForOrg(organizationId)
    const aiHiring = subscription ? await subscription.getAiHiring() : null
    return aiHiring && !hasActiveSubscriptionAccess(subscription) ? { ...aiHiring, monthlyCredits: 0 } : aiHiring
  }

  /**
   * Get organization's effective limits
   */
  async getEffectiveLimits(organizationId) {
    const subscription = await this.getSubscriptionForOrg(organizationId)
    if (!hasActiveSubscriptionAccess(subscription)) {
      return createEmptyPlanLimits()
    }

    return subscription.getEffectiveLimits()
  }

  // ========================================
  // LIFECYCLE MANAGEMENT
  // ========================================

  /**
   * Process expired subscriptions
   * Should be run daily via cron job
   */
  async processExpiredSubscriptions() {
    const expired = await Subscription.findExpiredNeedingUpdate()

    for (const subscription of expired) {
      subscription.status = 'expired'
      await subscription.save()

      const organization = await Organization.findById(subscription.organization)
      await organization.updateSubscriptionCache(subscription)

      // Send expiry notification
      await this.notifyOrgOfExpiry(subscription)
    }

    return expired.length
  }

  /**
   * Process subscriptions past grace period
   * Should be run daily via cron job
   */
  async processGracePeriodEnd() {
    const pastGrace = await Subscription.findPastGracePeriod()
    let processed = 0

    for (const subscription of pastGrace) {
      const organization = await Organization.findById(subscription.organization)
      // Deleted organizations can leave historical subscriptions behind.
      // Preserve those records without blocking cleanup for existing tenants.
      if (!organization) {
        console.warn('[SUBSCRIPTION] Skipped grace-period cleanup for a missing organization')
        continue
      }
      await organization.updateSubscriptionCache(null) // Clear subscription

      // Send final access removal notification
      await this.notifyOrgOfAccessRemoval(subscription)

      // Mark email as sent to prevent duplicate notifications
      subscription.accessRemovalEmailSent = true
      await subscription.save()
      processed += 1
    }

    return processed
  }

  /**
   * Send renewal reminders
   * Should be run daily via cron job
   */
  async sendRenewalReminders() {
    const reminders = [
      { days: 7, field: 'renewalReminder7DaysSent' },
      { days: 3, field: 'renewalReminder3DaysSent' },
      { days: 1, field: 'renewalReminder1DaySent' }
    ]

    let sentCount = 0

    for (const { days, field } of reminders) {
      const subscriptions = await Subscription.findExpiringSoon(days)

      for (const subscription of subscriptions) {
        if (!subscription[field]) {
          await this.sendRenewalReminderEmail(subscription, days)
          subscription[field] = true
          await subscription.save()
          sentCount++
        }
      }
    }

    return sentCount
  }

  /**
   * Expire old pending requests
   * Should be run daily via cron job
   */
  async expireOldRequests() {
    const expiredRequests = await SubscriptionRequest.findExpiredPending()

    for (const request of expiredRequests) {
      await request.markExpired()
    }

    return expiredRequests.length
  }

  // ========================================
  // NOTIFICATIONS
  // ========================================

  /**
   * Tell the sales inbox and every administrator about a new request. One
   * address that fails does not stop the others.
   */
  async notifyAdminsOfNewRequest(request) {
    try {
      await request.populate(['organization', 'plan', 'aiHiring.plan', 'requestedBy'])
      const message = planRequestEmail(request, process.env.ISSUER_URL || 'http://localhost:4000')
      const recipients = planRequestRecipients(await Account.findSystemAdmins())
      const results = await Promise.allSettled(recipients.map(to => emailService.sendEmail({ to, ...message })))
      const failed = results.filter(result => result.status === 'rejected')
      if (failed.length) console.error(`Plan request ${request._id}: ${failed.length} of ${results.length} emails were not sent:`, failed[0].reason?.message)
      if (failed.length < results.length) await request.markAdminNotified()
    } catch (error) {
      console.error('Failed to notify admins of new request:', error)
    }
  }

  /**
   * Notify user of request approval
   */
  async notifyUserOfApproval(request, subscription) {
    try {
      await request.populate('requestedBy')

      await this.sendApprovalNotificationEmail(
        request.contactInfo.email,
        request.contactInfo.name,
        request,
        subscription
      )

      await request.markUserNotified()
    } catch (error) {
      console.error('Failed to notify user of approval:', error)
    }
  }

  /**
   * Notify user of request rejection
   */
  async notifyUserOfRejection(request, reason) {
    try {
      await this.sendRejectionNotificationEmail(
        request.contactInfo.email,
        request.contactInfo.name,
        request,
        reason
      )

      await request.markUserNotified()
    } catch (error) {
      console.error('Failed to notify user of rejection:', error)
    }
  }

  /**
   * Notify organization of subscription expiry
   */
  async notifyOrgOfExpiry(subscription) {
    try {
      await subscription.populate(['organization', 'plan'])

      const recipients = await this.getSubscriptionNotificationRecipients(subscription.organization)
      for (const recipient of recipients) {
        await this.sendExpiryNotificationEmail(recipient.email, subscription)
      }
    } catch (error) {
      console.error('Failed to notify org of expiry:', error)
    }
  }

  /**
   * Notify organization of access removal
   */
  async notifyOrgOfAccessRemoval(subscription) {
    try {
      await subscription.populate(['organization', 'plan'])

      const recipients = await this.getSubscriptionNotificationRecipients(subscription.organization)
      for (const recipient of recipients) {
        await this.sendAccessRemovalEmail(recipient.email, subscription)
      }
    } catch (error) {
      console.error('Failed to notify org of access removal:', error)
    }
  }

  async getSubscriptionNotificationRecipients(organizationInput) {
    const organizationId = organizationInput?._id || organizationInput
    if (!organizationId) return []

    const organization = organizationInput?.members
      ? organizationInput
      : await Organization.findById(organizationId)
        .select('owner members')
        .lean()

    if (!organization) return []

    const recipientIds = new Set()
    if (organization.owner) {
      recipientIds.add(String(organization.owner))
    }

    for (const member of organization.members || []) {
      if (member?.status !== 'active') continue
      if (!['owner', 'admin'].includes(member.role)) continue
      if (member.account) {
        recipientIds.add(String(member.account))
      }
    }

    if (recipientIds.size === 0) return []

    const recipients = await Account.find({
      _id: { $in: Array.from(recipientIds) }
    })
      .select('email profile.name')
      .lean()

    return recipients.filter(recipient => String(recipient?.email || '').trim())
  }

  // ========================================
  // EMAIL TEMPLATES
  // ========================================

  async sendApprovalNotificationEmail(toEmail, name, request, subscription) {
    const displayName = name || toEmail.split('@')[0]

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5;">
        <div style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 40px 24px; text-align: center;">
            <div style="width: 80px; height: 80px; background: rgba(255,255,255,0.2); border-radius: 50%; margin: 0 auto 16px; display: flex; align-items: center; justify-content: center; font-size: 40px;">
              ✓
            </div>
            <h1 style="margin: 0; color: white; font-size: 24px; font-weight: 700;">Subscription Approved!</h1>
          </div>

          <div style="padding: 40px 24px; color: #333;">
            <p style="font-size: 18px; margin: 0 0 16px;">Hello ${displayName},</p>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 0 0 24px;">
              Great news! Your subscription request has been approved. Your organization now has access to the selected plan.
            </p>

            <div style="background: #f9fafb; border-radius: 8px; padding: 20px; margin: 24px 0;">
              <h3 style="margin: 0 0 16px; color: #333;">Subscription Details</h3>
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 8px 0; color: #666;">Plan:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${request.plan.name}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #666;">Start Date:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${new Date(subscription.startDate).toLocaleDateString()}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #666;">End Date:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${new Date(subscription.endDate).toLocaleDateString()}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #666;">Billing Cycle:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${subscription.billingCycle}</td>
                </tr>
              </table>
            </div>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 24px 0;">
              You can now access all the features included in your plan. Log in to your account to get started!
            </p>
          </div>

          <div style="background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 12px; color: #999;">
              Thank you for choosing AIIN Identity
            </p>
          </div>
        </div>
      </body>
      </html>
    `

    return emailService.sendEmail({
      to: toEmail,
      subject: 'Your Subscription Request Has Been Approved!',
      html: htmlContent
    })
  }

  async sendRejectionNotificationEmail(toEmail, name, request, reason) {
    const displayName = name || toEmail.split('@')[0]

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5;">
        <div style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <div style="background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); padding: 40px 24px; text-align: center;">
            <h1 style="margin: 0; color: white; font-size: 24px; font-weight: 700;">Subscription Request Update</h1>
          </div>

          <div style="padding: 40px 24px; color: #333;">
            <p style="font-size: 18px; margin: 0 0 16px;">Hello ${displayName},</p>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 0 0 24px;">
              We have reviewed your subscription request for the <strong>${request.plan.name}</strong> plan.
              Unfortunately, we are unable to approve it at this time.
            </p>

            ${reason ? `<div style="background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 16px; margin: 24px 0;">
              <p style="margin: 0; font-size: 14px; color: #991b1b;">
                <strong>Reason:</strong><br>
                ${reason}
              </p>
            </div>` : ''}

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 24px 0;">
              If you have any questions or would like to discuss this further, please contact our support team.
            </p>
          </div>

          <div style="background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 12px; color: #999;">
              AIIN Identity
            </p>
          </div>
        </div>
      </body>
      </html>
    `

    return emailService.sendEmail({
      to: toEmail,
      subject: 'Update on Your Subscription Request',
      html: htmlContent
    })
  }

  async sendRenewalReminderEmail(subscription, daysRemaining) {
    await subscription.populate(['organization', 'plan'])
    const identityProviderUrl = process.env.ISSUER_URL || process.env.ISSUER_BASE_URL || 'http://localhost:4000'
    const requestPlanUrl = `${identityProviderUrl}/plans`
    const graceEndsAt = subscription.gracePeriodEnd
      ? new Date(subscription.gracePeriodEnd).toLocaleDateString()
      : null
    const recipients = await this.getSubscriptionNotificationRecipients(subscription.organization)
    if (recipients.length === 0) return

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5;">
        <div style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <div style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); padding: 40px 24px; text-align: center;">
            <h1 style="margin: 0; color: white; font-size: 24px; font-weight: 700;">Subscription Renewal Reminder</h1>
          </div>

          <div style="padding: 40px 24px; color: #333;">
            <p style="font-size: 18px; margin: 0 0 16px;">Hello,</p>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 0 0 24px;">
              The <strong>${subscription.plan.name}</strong> plan for <strong>${subscription.organization.name}</strong> will expire in <strong>${daysRemaining} day${daysRemaining > 1 ? 's' : ''}</strong>.
            </p>

            <div style="background: #f9fafb; border-radius: 8px; padding: 20px; margin: 24px 0;">
              <h3 style="margin: 0 0 16px; color: #333;">Current Plan Details</h3>
              <table style="width: 100%; border-collapse: collapse;">
                <tr>
                  <td style="padding: 8px 0; color: #666;">Plan:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${subscription.plan.name}</td>
                </tr>
                <tr>
                  <td style="padding: 8px 0; color: #666;">Expires:</td>
                  <td style="padding: 8px 0; font-weight: 600;">${new Date(subscription.endDate).toLocaleDateString()}</td>
                </tr>
              </table>
            </div>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 24px 0;">
              Request the next plan before the expiry date to avoid access being locked in the IDP and connected apps.
            </p>

            <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 16px; margin: 24px 0;">
              <p style="margin: 0; font-size: 14px; color: #1d4ed8;">
                <strong>After expiry:</strong> users in this organization will see an access lock screen as soon as they log in.
                ${graceEndsAt ? `Data remains preserved until ${graceEndsAt} while you request a replacement plan.` : 'Data remains preserved while you request a replacement plan.'}
              </p>
            </div>

            <div style="text-align: center; margin: 32px 0 8px;">
              <a href="${requestPlanUrl}" style="display: inline-block; background: linear-gradient(135deg, #18181b 0%, #334155 100%); color: white; padding: 14px 32px; border-radius: 999px; text-decoration: none; font-weight: 600; font-size: 16px;">
                Review & Request Plans
              </a>
            </div>
          </div>

          <div style="background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 12px; color: #999;">
              AIIN Identity
            </p>
          </div>
        </div>
      </body>
      </html>
    `

    for (const recipient of recipients) {
      await emailService.sendEmail({
        to: recipient.email,
        subject: `Plan Expiry Reminder - ${daysRemaining} day${daysRemaining > 1 ? 's' : ''} remaining`,
        html: htmlContent
      })
    }
  }

  async sendExpiryNotificationEmail(toEmail, subscription) {
    const identityProviderUrl = process.env.ISSUER_URL || process.env.ISSUER_BASE_URL || 'http://localhost:4000'
    const requestPlanUrl = `${identityProviderUrl}/plans`
    const graceEndsAt = subscription.gracePeriodEnd
      ? new Date(subscription.gracePeriodEnd).toLocaleDateString()
      : null
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5;">
        <div style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <div style="background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); padding: 40px 24px; text-align: center;">
            <h1 style="margin: 0; color: white; font-size: 24px; font-weight: 700;">Subscription Expired</h1>
          </div>

          <div style="padding: 40px 24px; color: #333;">
            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 0 0 24px;">
              The <strong>${subscription.plan?.name || 'current'}</strong> plan for <strong>${subscription.organization.name}</strong> has expired.
            </p>

            <div style="background: #fef3c7; border: 1px solid #fbbf24; border-radius: 8px; padding: 16px; margin: 24px 0;">
              <p style="margin: 0; font-size: 14px; color: #92400e;">
                <strong>Access is now locked:</strong> members in this organization can no longer use IDP apps until another plan is approved.
                ${graceEndsAt ? `Data will remain preserved until ${graceEndsAt}.` : `Data will remain preserved during the ${this.gracePeriodDays}-day grace period.`}
              </p>
            </div>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 24px 0;">
              To restore access, request another plan as soon as possible.
            </p>

            <div style="text-align: center; margin: 32px 0 8px;">
              <a href="${requestPlanUrl}" style="display: inline-block; background: linear-gradient(135deg, #18181b 0%, #334155 100%); color: white; padding: 14px 32px; border-radius: 999px; text-decoration: none; font-weight: 600; font-size: 16px;">
                Request Another Plan
              </a>
            </div>
          </div>

          <div style="background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 12px; color: #999;">
              AIIN Identity
            </p>
          </div>
        </div>
      </body>
      </html>
    `

    return emailService.sendEmail({
      to: toEmail,
      subject: 'Your Plan Has Expired',
      html: htmlContent
    })
  }

  async sendAccessRemovalEmail(toEmail, subscription) {
    const identityProviderUrl = process.env.ISSUER_URL || process.env.ISSUER_BASE_URL || 'http://localhost:4000'
    const requestPlanUrl = `${identityProviderUrl}/plans`
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
      </head>
      <body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f5f5f5;">
        <div style="max-width: 600px; margin: 40px auto; background: white; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0,0,0,0.1);">
          <div style="background: linear-gradient(135deg, #6b7280 0%, #4b5563 100%); padding: 40px 24px; text-align: center;">
            <h1 style="margin: 0; color: white; font-size: 24px; font-weight: 700;">Access Removed</h1>
          </div>

          <div style="padding: 40px 24px; color: #333;">
            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 0 0 24px;">
              The grace period for <strong>${subscription.organization.name}</strong> has ended.
              Access to premium features has been disabled.
            </p>

            <p style="font-size: 16px; line-height: 1.6; color: #666; margin: 24px 0;">
              Your data is still preserved. To restore access, request another plan for the organization.
            </p>

            <div style="text-align: center; margin: 32px 0 8px;">
              <a href="${requestPlanUrl}" style="display: inline-block; background: linear-gradient(135deg, #18181b 0%, #334155 100%); color: white; padding: 14px 32px; border-radius: 999px; text-decoration: none; font-weight: 600; font-size: 16px;">
                View Requestable Plans
              </a>
            </div>
          </div>

          <div style="background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb;">
            <p style="margin: 0; font-size: 12px; color: #999;">
              AIIN Identity
            </p>
          </div>
        </div>
      </body>
      </html>
    `

    return emailService.sendEmail({
      to: toEmail,
      subject: 'Subscription Access Has Been Removed',
      html: htmlContent
    })
  }

  // ========================================
  // STATISTICS
  // ========================================

  /**
   * Get subscription statistics for admin dashboard
   */
  async getStats() {
    const [
      totalOrganizations,
      orgsWithSubscription,
      orgsWithoutSubscription,
      activeSubscriptions,
      expiredSubscriptions,
      requestStats,
      planStats
    ] = await Promise.all([
      Organization.countDocuments(),
      Organization.countDocuments({ subscriptionStatus: { $in: ['active', 'grace_period'] } }),
      Organization.countDocuments({ $or: [{ subscriptionStatus: 'none' }, { subscriptionStatus: { $exists: false } }] }),
      Subscription.countDocuments({ status: 'active' }),
      Subscription.countDocuments({ status: 'expired' }),
      SubscriptionRequest.getStats(),
      this.getPlanStats()
    ])

    return {
      organizations: {
        total: totalOrganizations,
        withSubscription: orgsWithSubscription,
        withoutSubscription: orgsWithoutSubscription
      },
      subscriptions: {
        active: activeSubscriptions,
        expired: expiredSubscriptions
      },
      requests: requestStats,
      plans: planStats
    }
  }

  async getPlanStats() {
    const plans = await Plan.find()
    const stats = []

    for (const plan of plans) {
      const activeCount = await Subscription.countDocuments({
        plan: plan._id,
        status: 'active'
      })

      stats.push({
        id: plan._id,
        name: plan.name,
        activeSubscriptions: activeCount,
        isActive: plan.isActive,
        isPublic: plan.isPublic
      })
    }

    return stats
  }
}

export const subscriptionService = new SubscriptionService()
export default subscriptionService
