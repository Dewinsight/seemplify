/**
 * The plans shown on the pricing page.
 *
 * Keep these the same as Identity's plans (Identityprovider/src/config/
 * standardPlans.js and the admin plans page), which set what customers pay.
 */
export type CurrencyCode = 'NGN' | 'USD'

interface Price {
  /** For each employee, a month. */
  perEmployee: number
  /** The least a company pays, a month. */
  minimum: number
  /** For each country above the ones included, a month. */
  extraCountry?: number
}

export interface Plan {
  name: string
  description: string
  prices: Record<CurrencyCode, Price>
  /** null means no limit. */
  employees: number | null
  companies: number | null
  countries: number
  apps: string
  groupView: string
  countryAccess: boolean
  support: string
}

export const plans: Plan[] = [
  {
    name: 'Starter',
    description: 'For one company in one country.',
    prices: { NGN: { perEmployee: 2500, minimum: 75000 }, USD: { perEmployee: 4, minimum: 120 } },
    employees: 50,
    companies: 1,
    countries: 1,
    apps: 'Payroll, Leave, Time & Attendance and Workspace',
    groupView: 'Not needed',
    countryAccess: false,
    support: 'Email',
  },
  {
    name: 'Growth',
    description: 'For a growing business with up to 3 companies in one country.',
    prices: { NGN: { perEmployee: 4000, minimum: 200000 }, USD: { perEmployee: 7, minimum: 350 } },
    employees: null,
    companies: 3,
    countries: 1,
    apps: 'Everything in Starter, plus Recruiter, Performance and Experience',
    groupView: 'Across companies',
    countryAccess: false,
    support: 'Priority',
  },
  {
    name: 'Group',
    description: 'For groups that pay people in several companies and countries.',
    prices: {
      NGN: { perEmployee: 5000, minimum: 1000000, extraCountry: 150000 },
      USD: { perEmployee: 10, minimum: 2000, extraCountry: 300 },
    },
    employees: null,
    companies: null,
    countries: 3,
    apps: 'Every app',
    groupView: 'Across companies and countries',
    countryAccess: true,
    support: 'A named contact, and help setting up',
  },
]

export const MAX_EMPLOYEES = 1000000
export const MAX_COUNTRIES = 249

export function formatMoney(amount: number, currency: CurrencyCode) {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    maximumFractionDigits: 0,
  }).format(amount)
}

export type Estimate =
  | { fits: true; total: number; explanation: string }
  | { fits: false; reason: string }

/** What a plan costs a month, or why it does not cover these numbers. */
export function estimate(plan: Plan, currency: CurrencyCode, employees: number, countries: number): Estimate {
  const price = plan.prices[currency]
  if (plan.employees !== null && employees > plan.employees) {
    return { fits: false, reason: `Covers up to ${plan.employees} employees.` }
  }
  const extraCountries = Math.max(0, countries - plan.countries)
  if (extraCountries && price.extraCountry === undefined) {
    return { fits: false, reason: `Covers ${plan.countries === 1 ? 'one country' : `${plan.countries} countries`}.` }
  }

  const forPeople = price.perEmployee * employees
  const people = `${employees.toLocaleString('en-NG')} ${employees === 1 ? 'employee' : 'employees'}`
  const extra = extraCountries * (price.extraCountry ?? 0)
  return {
    fits: true,
    total: Math.max(forPeople, price.minimum) + extra,
    explanation: [
      forPeople < price.minimum
        ? `The plan price, which covers ${people}.`
        : `${people} at ${formatMoney(price.perEmployee, currency)} each.`,
      extraCountries
        ? `Plus ${extraCountries} extra ${extraCountries === 1 ? 'country' : 'countries'} at ${formatMoney(price.extraCountry ?? 0, currency)} each.`
        : '',
    ].filter(Boolean).join(' '),
  }
}
