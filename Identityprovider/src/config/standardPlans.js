/**
 * The plans Seemplify sells, as first published by scripts/publish-plans.mjs.
 * Once published they are edited on the admin plans page, not here.
 *
 * Companies registered in Nigeria pay in naira and everyone else in US
 * dollars, at the naira price and the day's exchange rate. More currencies can be added to a plan on the admin plans page.
 */
import { createEmptyPlanFeatures } from './planFeatures.js'

const apps = keys => {
  const features = createEmptyPlanFeatures()
  for (const key of keys) {
    if (!(key in features)) throw new Error(`Unknown app: ${key}`)
    features[key] = true
  }
  return features
}
const everyApp = () => apps(Object.keys(createEmptyPlanFeatures()))

// Recruiter is in every plan. Its AI is bought with one of AI_HIRING_PLANS.
const STARTER_APPS = ['payrollManagement', 'leaveManagement', 'timeAttendance', 'workspace', 'recruiter']
const GROWTH_APPS = [...STARTER_APPS, 'performanceManagement', 'experienceManagement']

const hundredths = amount => (amount === undefined ? null : amount * 100)
const prices = ({ base, perEmployee = 0, extraCountry }) => [
  { currency: 'NGN', countries: ['NG'], base: hundredths(base), perEmployee: hundredths(perEmployee), extraCountry: hundredths(extraCountry) },
  // Filled in when the plan is saved, then each day.
  { currency: 'USD', countries: [], followsCurrency: 'NGN' }
]
const pricing = amounts => ({ model: 'per_employee', currency: 'NGN', prices: prices(amounts) })
const limits = ({ maxMembers = null, maxCompanies = null, maxCountries = null }) => ({
  maxMembers, maxCompanies, maxCountries, maxTeams: null, maxStorage: null, maxSystemCourses: null
})

export const STANDARD_PLANS = Object.freeze([
  {
    name: 'Starter', slug: 'starter', displayOrder: 1,
    description: 'For one company in one country, with up to 50 staff.',
    pricing: pricing({ base: 30000, perEmployee: 1500 }),
    limits: limits({ maxMembers: 50, maxCompanies: 1, maxCountries: 1 }),
    features: apps(STARTER_APPS),
    aiCredits: 0,
    support: 'Email'
  },
  {
    name: 'Growth', slug: 'growth', displayOrder: 2,
    description: 'For growing businesses with up to 3 companies in one country.',
    pricing: pricing({ base: 100000, perEmployee: 2500 }),
    limits: limits({ maxCompanies: 3, maxCountries: 1 }),
    features: apps(GROWTH_APPS),
    aiCredits: 0,
    support: 'Priority'
  },
  {
    name: 'Group', slug: 'group', displayOrder: 3,
    description: 'For groups that pay staff in several companies and countries.',
    pricing: pricing({ base: 400000, perEmployee: 3500, extraCountry: 150000 }),
    limits: limits({ maxCountries: 3 }),
    features: everyApp(),
    aiCredits: 0,
    support: 'Named contact and setup help'
  }
])

const aiHiring = (name, displayOrder, base, aiCredits) => ({
  name: `AI Hiring ${name}`, slug: `ai-hiring-${name.toLowerCase()}`, displayOrder, aiCredits,
  product: 'ai_hiring',
  description: `${aiCredits.toLocaleString('en-NG')} AI credits a month in Recruiter.`,
  pricing: { model: 'fixed', currency: 'NGN', prices: prices({ base }) },
  limits: limits({}),
  features: apps(['recruiter'])
})

export const AI_HIRING_PLANS = Object.freeze([
  aiHiring('Start', 11, 50000, 300),
  aiHiring('Hire', 12, 150000, 1500),
  aiHiring('Scale', 13, 400000, 4000)
])

export const PLANS_ON_SALE = Object.freeze([...STANDARD_PLANS, ...AI_HIRING_PLANS])
