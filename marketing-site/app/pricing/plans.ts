/**
 * The plans shown on the pricing page. Prices are in naira. Dollar prices are
 * the same prices at the day's exchange rate, which Identity gives us.
 *
 * Keep these the same as Identity's plans (Identityprovider/src/config/
 * standardPlans.js and the admin plans page), which set what customers pay.
 */
export type CurrencyCode = 'NGN' | 'USD'

interface Price {
  /** The plan price, a month. */
  base: number
  /** Added for each employee, a month. */
  perEmployee: number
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
    naira: { base: 30000, perEmployee: 1500 },
    employees: 50,
    companies: 1,
    countries: 1,
    apps: 'Payroll, Leave, Time & Attendance, Recruiter and Workspace',
    groupView: 'Not needed',
    countryAccess: false,
    support: 'Email',
  },
  {
    name: 'Growth',
    description: 'For a growing business with up to 3 companies in one country.',
    naira: { base: 100000, perEmployee: 2500 },
    employees: null,
    companies: 3,
    countries: 1,
    apps: 'Everything in Starter, plus Performance and Experience',
    groupView: 'Across companies',
    countryAccess: false,
    support: 'Priority',
  },
  {
    name: 'Group',
    description: 'For groups that pay people in several companies and countries.',
    naira: { base: 400000, perEmployee: 3500, extraCountry: 150000 },
    employees: null,
    companies: null,
    countries: 3,
    apps: 'Every app',
    groupView: 'Across companies and countries',
    countryAccess: true,
    support: 'A named contact, and help setting up',
  },
]

/** AI hiring is added to any plan. The same prices are in Identity's AI_HIRING_PLANS. */
export interface AiHiringPlan {
  name: string
  naira: number
  credits: number
}

export const aiHiringPlans: AiHiringPlan[] = [
  { name: 'Start', naira: 50000, credits: 300 },
  { name: 'Hire', naira: 150000, credits: 1500 },
  { name: 'Scale', naira: 400000, credits: 4000 },
]

export const creditUses = [
  { use: 'Read and score one CV', credits: '1' },
  { use: 'Write a job post or a set of interview questions', credits: '1' },
  { use: 'Match 10 candidates to a job', credits: '2' },
  { use: 'Review a recorded interview', credits: '2' },
  { use: 'A 30-minute AI interview, only if it is completed', credits: '30' },
]

export const creditPacks = [
  { credits: 500, naira: 50000 },
  { credits: 2000, naira: 180000 },
  { credits: 10000, naira: 800000 },
]

export const inCurrency = (naira: number, currency: CurrencyCode, nairaPerDollar: number | null) =>
  currency === 'USD' && nairaPerDollar ? toDollars(naira, nairaPerDollar) : naira

/** Cents below $10, whole dollars from there. Identity rounds the same way. */
const toDollars = (naira: number, nairaPerDollar: number) => {
  const cents = (naira * 100) / nairaPerDollar
  return cents >= 1000 ? Math.round(cents / 100) : Math.round(cents) / 100
}

/** A plan's prices in one currency. Dollars need the exchange rate. */
export function pricesIn(plan: Plan, currency: CurrencyCode, nairaPerDollar: number | null): Price {
  const { base, perEmployee, extraCountry } = plan.naira
  if (currency === 'NGN' || !nairaPerDollar) return plan.naira
  return {
    base: toDollars(base, nairaPerDollar),
    perEmployee: toDollars(perEmployee, nairaPerDollar),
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
    total: price.base + forPeople + extra,
    explanation: [
      `${formatMoney(price.base, currency)} plan price, plus ${people} at ${formatMoney(price.perEmployee, currency)} each.`,
      extraCountries
        ? `Plus ${extraCountries} extra ${extraCountries === 1 ? 'country' : 'countries'} at ${formatMoney(price.extraCountry ?? 0, currency)} each.`
        : '',
    ].filter(Boolean).join(' '),
  }
}
