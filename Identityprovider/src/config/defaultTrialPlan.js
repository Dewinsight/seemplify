import { getHubApps } from './hubApps.js'
import { PLAN_FEATURE_KEYS } from './planFeatures.js'

export const DEFAULT_TRIAL_PLAN_NAME = 'Free Trial'
export const DEFAULT_TRIAL_PLAN_DAYS = 7
// The earlier trial, without limits, is the plan 'free-trial'. This is a plan of
// its own, so organizations already on that one keep what they have.
export const DEFAULT_TRIAL_PLAN_SLUG = 'free-trial-7'

const DEFAULT_TRIAL_CORE_APP_NAMES = [
  'Simple Evaluation',
  'Simple LMS'
]

export const DEFAULT_TRIAL_APP_NAMES = Array.from(
  new Set([
    ...DEFAULT_TRIAL_CORE_APP_NAMES,
    ...getHubApps().map(app => app.name).filter(Boolean)
  ])
)

export function buildDefaultTrialPlanData() {
  return {
    name: `${DEFAULT_TRIAL_PLAN_NAME} (7 days)`,
    slug: DEFAULT_TRIAL_PLAN_SLUG,
    description: '7 days free with every Seemplify app, for up to 25 staff, 2 companies and 2 countries. AI hiring is not included.',
    pricing: {
      monthly: 0,
      yearly: 0,
      yearlyDiscount: 0,
      currency: 'NGN'
    },
    limits: {
      maxMembers: 25,
      maxTeams: null,
      maxStorage: null,
      maxSystemCourses: null,
      maxCompanies: 2,
      maxCountries: 2
    },
    bankFiles: 'preview',
    aiCredits: 0,
    support: 'Email',
    hideHubCards: [],
    showComingSoonCards: [],
    features: Object.fromEntries(PLAN_FEATURE_KEYS.map(key => [key, true])),
    isActive: true,
    isPublic: false,
    isRequestable: false,
    isFeatured: false,
    isTrial: true,
    trialDays: DEFAULT_TRIAL_PLAN_DAYS,
    displayOrder: 0,
    badgeText: 'Default Trial',
    color: '#22c55e'
  }
}
