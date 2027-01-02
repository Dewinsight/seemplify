/**
 * The plans Seemplify sells, as first published by scripts/publish-plans.mjs.
 * Once published they are edited on the admin plans page, not here.
 *
 * Companies registered in Nigeria pay in naira and everyone else in US
 * dollars. More currencies can be added to a plan on the admin plans page.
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

const STARTER_APPS = ['payrollManagement', 'leaveManagement', 'timeAttendance', 'workspace']
const GROWTH_APPS = [...STARTER_APPS, 'recruiter', 'performanceManagement', 'experienceManagement']

const hundredths = amount => (amount === undefined ? null : amount * 100)
const price = (currency, countries, { perEmployee, minimum, extraCountry }) => ({
  currency, countries, perEmployee: hundredths(perEmployee), minimum: hundredths(minimum), extraCountry: hundredths(extraCountry)
})
const pricing = ({ naira, dollars }) => ({
  model: 'per_employee',
  currency: 'NGN',
  prices: [price('NGN', ['NG'], naira), price('USD', [], dollars)]
})
const limits = ({ maxMembers = null, maxCompanies = null, maxCountries = null }) => ({
  maxMembers, maxCompanies, maxCountries, maxTeams: null, maxStorage: null, maxSystemCourses: null
})

export const STANDARD_PLANS = Object.freeze([
  {
    name: 'Starter', slug: 'starter', displayOrder: 1,
    description: 'For one company in one country, with up to 50 staff.',
    pricing: pricing({ naira: { perEmployee: 2500, minimum: 75000 }, dollars: { perEmployee: 4, minimum: 120 } }),
    limits: limits({ maxMembers: 50, maxCompanies: 1, maxCountries: 1 }),
    features: apps(STARTER_APPS),
    support: 'Email'
  },
  {
    name: 'Growth', slug: 'growth', displayOrder: 2,
    description: 'For growing businesses with up to 3 companies in one country.',
    pricing: pricing({ naira: { perEmployee: 4000, minimum: 200000 }, dollars: { perEmployee: 7, minimum: 350 } }),
    limits: limits({ maxCompanies: 3, maxCountries: 1 }),
    features: apps(GROWTH_APPS),
    support: 'Priority'
  },
  {
    name: 'Group', slug: 'group', displayOrder: 3,
    description: 'For groups that pay staff in several companies and countries.',
    pricing: pricing({
      naira: { perEmployee: 5000, minimum: 1000000, extraCountry: 150000 },
      dollars: { perEmployee: 10, minimum: 2000, extraCountry: 300 }
    }),
    limits: limits({ maxCountries: 3 }),
    features: everyApp(),
    support: 'Named contact and setup help'
  }
])
