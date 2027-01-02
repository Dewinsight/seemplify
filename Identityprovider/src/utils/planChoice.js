import { MAX_COUNTRIES, normalizeCountryCode, readEmployeeCount } from './planPricing.js'

/**
 * The plan and numbers someone picked on the website before they had an
 * account. They only fill in forms later: the price is always worked out again.
 */
export const PLAN_CHOICE_FIELDS = ['plan', 'staff', 'countries', 'country']

const text = (value) => (typeof value === 'string' ? value.trim() : '')

export function readPlanChoice(source = {}) {
  const planSlug = text(source.plan)
  const countries = Number(text(source.countries))
  const choice = {
    planSlug: /^[a-z0-9-]{1,60}$/.test(planSlug) ? planSlug : null,
    employees: readEmployeeCount(text(source.staff)),
    countries: Number.isSafeInteger(countries) && countries >= 1 && countries <= MAX_COUNTRIES ? countries : null,
    billingCountry: normalizeCountryCode(text(source.country)) || null
  }
  return Object.values(choice).some(Boolean) ? choice : null
}

/** The same choice as form fields and link parameters, without the empty ones. */
export function planChoiceParams(choice) {
  return Object.fromEntries(Object.entries({
    plan: choice?.planSlug,
    staff: choice?.employees,
    countries: choice?.countries,
    country: choice?.billingCountry
  }).filter(([, value]) => value).map(([key, value]) => [key, String(value)]))
}
