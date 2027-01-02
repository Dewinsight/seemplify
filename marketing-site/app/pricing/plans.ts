/**
 * The plans shown on the pricing page. Prices are in naira. Dollar prices are
 * the same prices at the day's exchange rate, which Identity gives us.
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
  naira: Price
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
    naira: { perEmployee: 2500, minimum: 75000 },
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
    naira: { perEmployee: 4000, minimum: 200000 },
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
    naira: { perEmployee: 5000, minimum: 1000000, extraCountry: 150000 },
    employees: null,
    companies: null,
    countries: 3,
    apps: 'Every app',
    groupView: 'Across companies and countries',
    countryAccess: true,
    support: 'A named contact, and help setting up',
  },
]

/** Cents below $10, whole dollars from there. Identity rounds the same way. */
const toDollars = (naira: number, nairaPerDollar: number) => {
  const cents = (naira * 100) / nairaPerDollar
  return cents >= 1000 ? Math.round(cents / 100) : Math.round(cents) / 100
}

/** A plan's prices in one currency. Dollars need the exchange rate. */
export function pricesIn(plan: Plan, currency: CurrencyCode, nairaPerDollar: number | null): Price {
  const { perEmployee, minimum, extraCountry } = plan.naira
  if (currency === 'NGN' || !nairaPerDollar) return plan.naira
  return {
    perEmployee: toDollars(perEmployee, nairaPerDollar),
    minimum: toDollars(minimum, nairaPerDollar),
    extraCountry: extraCountry === undefined ? undefined : toDollars(extraCountry, nairaPerDollar),
  }
}

export const MAX_EMPLOYEES = 1000000
export const MAX_COUNTRIES = 249

export function formatMoney(amount: number, currency: CurrencyCode) {
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

export type Estimate =
  | { fits: true; total: number; explanation: string }
  | { fits: false; reason: string }

/** What a plan costs a month, or why it does not cover these numbers. */
export function estimate(plan: Plan, price: Price, currency: CurrencyCode, employees: number, countries: number): Estimate {
  if (plan.employees !== null && employees > plan.employees) {
    return { fits: false, reason: `Covers up to ${plan.employees} employees.` }
  }
  const extraCountries = Math.max(0, countries - plan.countries)
  if (extraCountries && price.extraCountry === undefined) {
    return { fits: false, reason: `Covers ${plan.countries === 1 ? 'one country' : `${plan.countries} countries`}.` }
  }

  // In cents, so $1.80 for 40 people is exactly $72.
  const forPeople = (Math.round(price.perEmployee * 100) * employees) / 100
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
