import express from 'express'
import { createPublicPageLimiter } from '../middleware/accountRateLimits.js'
import { subscriptionService } from '../services/subscriptionService.js'
import { exchangeRate, getExchangeRateTable } from '../services/planExchangeRates.js'
import { PlanPricingError, describeQuote, formatMoney, quotePlan } from '../utils/planPricing.js'

const router = express.Router()
const plansLimiter = createPublicPageLimiter()

/**
 * Public Plans API Routes
 * These routes are publicly accessible (no authentication required)
 * Used by organizations to view available plans
 */

/**
 * GET /api/plans
 * Get all active public plans
 */
router.get('/', plansLimiter, async (req, res) => {
  try {
    const plans = await subscriptionService.getPublicPlans()

    // Format for public consumption
    const formattedPlans = plans.map(plan => ({
      id: plan._id,
      name: plan.name,
      slug: plan.slug,
      product: plan.product,
      aiCredits: plan.aiCredits,
      description: plan.description,
      pricing: {
        monthly: plan.pricing.monthly,
        yearly: plan.pricing.yearly,
        yearlyDiscount: plan.pricing.yearlyDiscount,
        currency: plan.pricing.currency,
        model: plan.pricing.model,
        prices: plan.pricing.prices,
        formattedMonthly: plan.formattedMonthlyPrice,
        formattedYearly: plan.formattedYearlyPrice
      },
      limits: plan.limits,
      features: plan.features,
      featureList: plan.featureList,
      isFeatured: plan.isFeatured,
      isRequestable: plan.isRequestable !== false,
      badgeText: plan.badgeText,
      color: plan.color,
      isTrial: plan.isTrial,
      trialDays: plan.isTrial ? plan.trialDays : null
    }))

    res.json({ plans: formattedPlans })
  } catch (error) {
    console.error('Error fetching public plans:', error)
    res.status(500).json({ error: 'Failed to fetch plans' })
  }
})

/**
 * GET /api/plans/exchange-rate
 * The naira rate that dollar prices follow, for the website's pricing page
 */
router.get('/exchange-rate', plansLimiter, async (_req, res) => {
  try {
    const table = await getExchangeRateTable()
    const rate = exchangeRate(table, 'USD', 'NGN')
    if (!rate) return res.status(503).json({ error: 'There is no exchange rate yet' })
    res.set('Cache-Control', 'public, max-age=300')
    res.json({ from: 'USD', to: 'NGN', rate, publishedAt: table.publishedAt })
  } catch (error) {
    console.error('Error reading the exchange rate:', error)
    res.status(500).json({ error: 'Failed to read the exchange rate' })
  }
})

/**
 * GET /api/plans/:slug/quote?country=NG&staff=40&countries=4&cycle=monthly&ai=ai-hiring-start
 * The price for one company, worked out the same way as the request itself
 */
router.get('/:slug/quote', plansLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store')
  try {
    const plan = await subscriptionService.getPlanBySlug(req.params.slug)
    if (!plan || !plan.isActive || !plan.isPublic) {
      return res.status(404).json({ error: 'Plan not found' })
    }
    const quote = describeQuote(quotePlan(plan, {
      countryCode: req.query.country,
      employees: req.query.staff,
      countries: req.query.countries,
      billingCycle: req.query.cycle
    }))
    if (!req.query.ai) return res.json({ quote })

    const hiring = await subscriptionService.getPlanBySlug(String(req.query.ai))
    if (hiring?.product !== 'ai_hiring' || !hiring.isActive || !hiring.isPublic) {
      return res.status(404).json({ error: 'Plan not found' })
    }
    const added = quotePlan(hiring, { currency: quote.currency, billingCycle: quote.billingCycle })
    const amount = quote.amount + added.amount
    res.json({
      quote: {
        ...quote,
        amount,
        formattedAmount: formatMoney(amount, quote.currency),
        explanation: `${quote.explanation} Plus ${hiring.name}: ${formatMoney(added.amount, quote.currency)} a ${quote.period}.`.trim()
      }
    })
  } catch (error) {
    if (error instanceof PlanPricingError) {
      return res.status(400).json({ error: error.message, code: error.code })
    }
    console.error('Error pricing plan:', error)
    res.status(500).json({ error: 'Failed to price this plan' })
  }
})

/**
 * GET /api/plans/:slug
 * Get a specific plan by slug
 */
router.get('/:slug', plansLimiter, async (req, res) => {
  try {
    const plan = await subscriptionService.getPlanBySlug(req.params.slug)

    if (!plan || !plan.isActive || !plan.isPublic) {
      return res.status(404).json({ error: 'Plan not found' })
    }

    res.json({
      plan: {
        id: plan._id,
        name: plan.name,
        slug: plan.slug,
        product: plan.product,
        aiCredits: plan.aiCredits,
        description: plan.description,
        pricing: {
          monthly: plan.pricing.monthly,
          yearly: plan.pricing.yearly,
          yearlyDiscount: plan.pricing.yearlyDiscount,
          currency: plan.pricing.currency,
          model: plan.pricing.model,
          prices: plan.pricing.prices,
          formattedMonthly: plan.formattedMonthlyPrice,
          formattedYearly: plan.formattedYearlyPrice
        },
        limits: plan.limits,
        features: plan.features,
        featureList: plan.featureList,
        isFeatured: plan.isFeatured,
        isRequestable: plan.isRequestable !== false,
        badgeText: plan.badgeText,
        color: plan.color,
        isTrial: plan.isTrial,
        trialDays: plan.isTrial ? plan.trialDays : null
      }
    })
  } catch (error) {
    console.error('Error fetching plan:', error)
    res.status(500).json({ error: 'Failed to fetch plan' })
  }
})

export default router
