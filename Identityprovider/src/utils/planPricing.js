/**
 * What a plan costs.
 *
 * Amounts are stored in hundredths of the currency (kobo, cents). A plan has
 * one of three models:
 *   flat          one price in one currency
 *   fixed         a plan price, in several currencies
 *   per_employee  a plan price plus a price for each employee, in several currencies
 * The last two have one price row per currency: a row lists the billing
 * countries it is for, and the row without countries is for everywhere else.
 * A row with an extraCountry price sells more Payroll countries than the plan
 * includes (limits.maxCountries), each for that amount a month.
 */
export const MAX_PRICED_EMPLOYEES = 1000000
export const MAX_COUNTRIES = 249

export class PlanPricingError extends Error {
  constructor(message, code = 'PLAN_PRICING_INVALID') {
    super(message)
    this.name = 'PlanPricingError'
    this.code = code
  }
}

const isPerEmployee = plan => plan?.pricing?.model === 'per_employee'
/** True when the plan has price rows, so the billing country decides the currency. */
export const hasPriceRows = plan => ['fixed', 'per_employee'].includes(plan?.pricing?.model)
const isSet = value => value !== null && value !== undefined

/** True when a company can pay for more countries than the plan includes. */
export const sellsExtraCountries = plan => isPerEmployee(plan) && isSet(plan.limits?.maxCountries) &&
  (plan.pricing.prices || []).some(price => isSet(price.extraCountry))

export function formatMoney(amount, currency) {
  const value = (Number(amount) || 0) / 100
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency,
    // Whole prices read better without ".00".
    trailingZeroDisplay: 'stripIfInteger'
  }).format(value)
}

export function normalizeCountryCode(value) {
  const code = String(value ?? '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(code) ? code : ''
}

/** The price row for a billing country: its own row, or the one for everywhere else. */
export function priceForCountry(plan, countryCode) {
  const prices = plan?.pricing?.prices || []
  const country = normalizeCountryCode(countryCode)
  return (country && prices.find(price => (price.countries || []).includes(country))) ||
    prices.find(price => !(price.countries || []).length) ||
    null
}

/** A whole number of employees, or null when the value is not one. */
export function readEmployeeCount(value) {
  const count = typeof value === 'string' && value.trim() ? Number(value) : value
  return Number.isSafeInteger(count) && count >= 1 && count <= MAX_PRICED_EMPLOYEES ? count : null
}

/** How many Payroll countries are paid for. Null when the plan does not sell extra ones. */
function readCountryCount(plan, price, value) {
  if (!sellsExtraCountries(plan)) return null
  const included = plan.limits.maxCountries
  if (!isSet(value) || value === '') return included
  const count = Number(value)
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_COUNTRIES) {
    throw new PlanPricingError('Enter how many countries you pay staff in, as a whole number.', 'COUNTRIES_INVALID')
  }
  if (count > included && !isSet(price.extraCountry)) {
    throw new PlanPricingError(`${plan.name} covers ${included} countries. Contact us for more.`, 'TOO_MANY_COUNTRIES')
  }
  return Math.max(count, included)
}

const yearOf = (monthly, discount) => Math.round(monthly * 12 * (100 - (Number(discount) || 0)) / 100)

/**
 * The price an organization pays for one billing cycle. Flat plans ignore the
 * country and the number of employees. An add-on is priced in the currency of
 * the plan it is added to, so `currency` comes before the country.
 */
export function quotePlan(plan, { countryCode, currency, employees, countries, billingCycle = 'monthly' } = {}) {
  const yearly = billingCycle === 'yearly'
  if (!hasPriceRows(plan)) {
    return {
      model: 'flat',
      billingCycle: yearly ? 'yearly' : 'monthly',
      currency: plan.pricing.currency,
      amount: yearly ? plan.pricing.yearly : plan.pricing.monthly,
      employees: null,
      perEmployee: null,
      base: null,
      countries: null,
      extraCountries: 0
    }
  }

  const price = currency
    ? plan.pricing.prices.find(item => item.currency === currency)
    : priceForCountry(plan, countryCode)
  if (!price) throw new PlanPricingError('This plan has no price for that country yet. Contact us for one.', 'NO_PRICE')
  const yearlyDiscount = yearly ? plan.pricing.yearlyDiscount || 0 : 0
  if (!isPerEmployee(plan)) {
    return {
      model: 'fixed',
      billingCycle: yearly ? 'yearly' : 'monthly',
      currency: price.currency,
      amount: yearly ? yearOf(price.base, yearlyDiscount) : price.base,
      employees: null,
      perEmployee: null,
      base: price.base,
      yearlyDiscount,
      countries: null,
      extraCountries: 0
    }
  }

  const count = readEmployeeCount(employees)
  if (!count) throw new PlanPricingError('Enter how many employees you have, as a whole number.', 'EMPLOYEES_REQUIRED')
  const maxMembers = plan.limits?.maxMembers
  if (maxMembers !== null && maxMembers !== undefined && count > maxMembers) {
    throw new PlanPricingError(`${plan.name} covers up to ${maxMembers} employees. Choose a larger plan.`, 'TOO_MANY_EMPLOYEES')
  }

  const countryCount = readCountryCount(plan, price, countries)
  const extraCountries = countryCount ? countryCount - plan.limits.maxCountries : 0
  const monthly = price.base + price.perEmployee * count + extraCountries * (price.extraCountry || 0)
  return {
    model: 'per_employee',
    billingCycle: yearly ? 'yearly' : 'monthly',
    currency: price.currency,
    amount: yearly ? yearOf(monthly, yearlyDiscount) : monthly,
    employees: count,
    perEmployee: price.perEmployee,
    base: price.base,
    yearlyDiscount,
    countries: countryCount,
    extraCountries,
    extraCountry: price.extraCountry ?? null
  }
}

const wholeAmount = (value, label) => {
  const amount = Number(value ?? 0)
  if (!Number.isSafeInteger(amount) || amount < 0) throw new PlanPricingError(`${label} must be a whole number, 0 or more.`)
  return amount
}

const currencyCode = value => {
  const code = String(value ?? '').trim().toUpperCase()
  if (!Intl.supportedValuesOf('currency').includes(code)) throw new PlanPricingError(`"${code}" is not a currency code.`)
  return code
}

/**
 * Pricing from the admin screen. Only what was sent is returned, so saving one
 * part never wipes another.
 */
export function readPlanPricing(input, { countries }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PlanPricingError('Pricing is missing.')
  const pricing = {}
  if (input.monthly !== undefined) pricing.monthly = wholeAmount(input.monthly, 'The monthly price')
  if (input.yearly !== undefined) pricing.yearly = wholeAmount(input.yearly, 'The yearly price')
  if (input.currency !== undefined) pricing.currency = currencyCode(input.currency)
  if (input.yearlyDiscount !== undefined) {
    const discount = Number(input.yearlyDiscount || 0)
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new PlanPricingError('The yearly discount must be from 0 to 100.')
    pricing.yearlyDiscount = discount
  }
  if (input.model !== undefined) {
    if (!['flat', 'fixed', 'per_employee'].includes(input.model)) throw new PlanPricingError('Choose how this plan is priced.')
    pricing.model = input.model
  }
  if (input.prices !== undefined) pricing.prices = readPrices(input.prices, new Set(countries))
  if (hasPriceRows({ pricing }) && !pricing.prices?.length) {
    throw new PlanPricingError('Add at least one price.')
  }
  return pricing
}

function readPrices(input, knownCountries) {
  if (!Array.isArray(input)) throw new PlanPricingError('Prices must be a list.')
  const taken = new Set()
  const prices = input.map(row => {
    const countries = [...new Set((Array.isArray(row?.countries) ? row.countries : []).map(value => String(value).trim().toUpperCase()).filter(Boolean))]
    for (const country of countries) {
      if (!knownCountries.has(country)) throw new PlanPricingError(`"${country}" is not a country code.`)
      if (taken.has(country)) throw new PlanPricingError(`${country} has two prices. Keep one.`)
      taken.add(country)
    }
    const followsCurrency = row?.followsCurrency ? currencyCode(row.followsCurrency) : null
    return {
      currency: currencyCode(row?.currency),
      followsCurrency,
      // A row that follows another is filled in when the plan is saved.
      base: wholeAmount(row?.base, 'The plan price'),
      perEmployee: wholeAmount(row?.perEmployee, 'The price per employee'),
      extraCountry: isSet(row?.extraCountry) && row.extraCountry !== '' ? wholeAmount(row.extraCountry, 'The price for an extra country') : null,
      countries
    }
  })
  if (prices.length && prices.filter(price => !price.countries.length).length !== 1) {
    throw new PlanPricingError('Leave the countries empty on exactly one price. It is used everywhere else.')
  }
  for (const price of prices.filter(item => item.followsCurrency)) {
    const sources = prices.filter(item => item.currency === price.followsCurrency && !item.followsCurrency)
    if (price.currency === price.followsCurrency || sources.length !== 1) {
      throw new PlanPricingError(`The ${price.currency} price can only follow a currency that has its own amounts on this plan.`)
    }
  }
  return prices
}

/** "₦30,000 + ₦1,500 per employee": for lists, where no country or head count is known. */
export function describePrice(plan, billingCycle = 'monthly') {
  const yearly = billingCycle === 'yearly'
  if (hasPriceRows(plan)) {
    const rows = plan.pricing.prices || []
    if (!rows.length) return 'No price yet'
    return rows.map(row => {
      const money = amount => formatMoney(yearly ? yearOf(amount, plan.pricing.yearlyDiscount) : amount, row.currency)
      return isPerEmployee(plan) ? `${money(row.base)} + ${money(row.perEmployee)} per employee` : money(row.base)
    }).join(' or ')
  }
  const amount = yearly ? plan.pricing.yearly : plan.pricing.monthly
  return amount === 0 ? 'Free' : formatMoney(amount, plan.pricing.currency)
}

/** The same quote with the sentences the screens show. */
export function describeQuote(quote) {
  const period = quote.billingCycle === 'yearly' ? 'year' : 'month'
  const extra = !quote.extraCountries
    ? ''
    : ` Plus ${quote.extraCountries} extra ${quote.extraCountries === 1 ? 'country' : 'countries'} at ${formatMoney(quote.extraCountry, quote.currency)} each.`
  const discount = quote.yearlyDiscount ? ` Less ${quote.yearlyDiscount}% for paying yearly.` : ''
  return {
    ...quote,
    period,
    formattedAmount: quote.amount === 0 ? 'Free' : formatMoney(quote.amount, quote.currency),
    explanation: quote.model !== 'per_employee'
      ? ''
      : `${formatMoney(quote.base, quote.currency)} plan price, plus ${quote.employees} ${quote.employees === 1 ? 'employee' : 'employees'} at ${formatMoney(quote.perEmployee, quote.currency)} each, a month.${extra}${discount}`
  }
}

/**
 * A plan card for one visitor. `total` needs a number of employees; without one
 * the card shows the plan price and the price per employee.
 */
export function planPriceCard(plan, { countryCode, employees } = {}) {
  if (!hasPriceRows(plan)) return null
  const price = priceForCountry(plan, countryCode)
  if (!price) return { unavailable: 'No price for this country yet. Contact us for one.' }
  const card = {
    base: formatMoney(price.base, price.currency),
    perEmployee: isPerEmployee(plan) ? formatMoney(price.perEmployee, price.currency) : '',
    extraCountry: isSet(price.extraCountry) && isSet(plan.limits?.maxCountries) ? formatMoney(price.extraCountry, price.currency) : '',
    yearlyDiscount: plan.pricing.yearlyDiscount || 0
  }
  if (!isPerEmployee(plan) || !readEmployeeCount(employees)) return card
  try {
    return { ...card, total: describeQuote(quotePlan(plan, { countryCode, employees })) }
  } catch (error) {
    if (error instanceof PlanPricingError) return { ...card, notice: error.message }
    throw error
  }
}
