/**
 * Every limit a plan can set. null means unlimited.
 * `withoutPlan` is what an organization has when no plan is active.
 */
export const PLAN_LIMITS = Object.freeze([
  Object.freeze({ key: 'maxMembers', label: 'Staff', withoutPlan: 0 }),
  Object.freeze({ key: 'maxTeams', label: 'Teams', withoutPlan: 0 }),
  Object.freeze({ key: 'maxStorage', label: 'Storage (GB)', withoutPlan: 0 }),
  Object.freeze({ key: 'maxSystemCourses', label: 'System courses', withoutPlan: null }),
  // Payroll checks these two when someone adds a company.
  Object.freeze({ key: 'maxCompanies', label: 'Companies in Payroll', withoutPlan: null }),
  Object.freeze({ key: 'maxCountries', label: 'Countries in Payroll', withoutPlan: null })
])

export const PLAN_LIMIT_KEYS = Object.freeze(PLAN_LIMITS.map(limit => limit.key))

export const createEmptyPlanLimits = () => Object.fromEntries(
  PLAN_LIMITS.map(limit => [limit.key, limit.withoutPlan])
)

/** Limits from a form or API call. Keys that were not sent are left out; empty means unlimited. */
export function readPlanLimits(input, prefix = '') {
  if (!input || typeof input !== 'object') return {}

  const limits = {}
  for (const key of PLAN_LIMIT_KEYS) {
    const value = input[key]
    if (value === undefined) continue
    if (value === null || value === '') {
      limits[key] = null
      continue
    }
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`${prefix}${key} must be a non-negative number or null`)
    }
    limits[key] = Math.floor(parsed)
  }
  return limits
}
