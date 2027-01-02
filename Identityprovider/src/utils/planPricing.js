/**
 * What a plan costs.
 *
 * Amounts are stored in hundredths of the currency (kobo, cents). A plan is
 * either one flat price, or a price per employee with a monthly minimum. A
 * per-employee plan has one price row per currency: a row lists the billing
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
 * country and the number of employees.
 */
export function quotePlan(plan, { countryCode, employees, countries, billingCycle = 'monthly' } = {}) {
  const yearly = billingCycle === 'yearly'
  if (!isPerEmployee(plan)) {
    return {
      model: 'flat',
      billingCycle: yearly ? 'yearly' : 'monthly',
      currency: plan.pricing.currency,
      amount: yearly ? plan.pricing.yearly : plan.pricing.monthly,
      employees: null,
      perEmployee: null,
      minimum: null,
      minimumApplies: false,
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
  const price = priceForCountry(plan, countryCode)
  if (!price) throw new PlanPricingError('This plan has no price for that country yet. Contact us for one.', 'NO_PRICE')

  const countryCount = readCountryCount(plan, price, countries)
  const extraCountries = countryCount ? countryCount - plan.limits.maxCountries : 0
  const monthly = Math.max(price.perEmployee * count, price.minimum) + extraCountries * (price.extraCountry || 0)
  return {
    model: 'per_employee',
    billingCycle: yearly ? 'yearly' : 'monthly',
    currency: price.currency,
    amount: yearly ? yearOf(monthly, plan.pricing.yearlyDiscount) : monthly,
    employees: count,
    perEmployee: price.perEmployee,
    minimum: price.minimum,
    yearlyDiscount: yearly ? plan.pricing.yearlyDiscount || 0 : 0,
    minimumApplies: price.perEmployee * count < price.minimum,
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
    if (!['flat', 'per_employee'].includes(input.model)) throw new PlanPricingError('Choose one price or a price per employee.')
    pricing.model = input.model
  }
  if (input.prices !== undefined) pricing.prices = readPrices(input.prices, new Set(countries))
  if (pricing.model === 'per_employee' && !pricing.prices?.length) {
    throw new PlanPricingError('Add at least one price per employee.')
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
      perEmployee: wholeAmount(row?.perEmployee, 'The price per employee'),
      minimum: wholeAmount(row?.minimum, 'The monthly minimum'),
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

/** "₦2,500 per employee": for lists, where no country or head count is known. */
export function describePrice(plan, billingCycle = 'monthly') {
  if (isPerEmployee(plan)) {
    const rows = plan.pricing.prices || []
    if (!rows.length) return 'No price yet'
    return rows.map(row => formatMoney(
      billingCycle === 'yearly' ? yearOf(row.perEmployee, plan.pricing.yearlyDiscount) : row.perEmployee,
      row.currency
    )).join(' or ') + ' per employee'
  }
  const amount = billingCycle === 'yearly' ? plan.pricing.yearly : plan.pricing.monthly
  return amount === 0 ? 'Free' : formatMoney(amount, plan.pricing.currency)
}

/** The same quote with the sentences the screens show. */
export function describeQuote(quote) {
  const period = quote.billingCycle === 'yearly' ? 'year' : 'month'
  const extra = !quote.extraCountries
    ? ''
    : ` Plus ${quote.extraCountries} extra ${quote.extraCountries === 1 ? 'country' : 'countries'} at ${formatMoney(quote.extraCountry, quote.currency)} each a month.`
  const discount = quote.yearlyDiscount ? ` Less ${quote.yearlyDiscount}% for paying yearly.` : ''
  return {
    ...quote,
    period,
    formattedAmount: quote.amount === 0 ? 'Free' : formatMoney(quote.amount, quote.currency),
    explanation: quote.model !== 'per_employee'
      ? ''
      : quote.minimumApplies
        ? `The plan price of ${formatMoney(quote.minimum, quote.currency)} covers ${quote.employees} ${quote.employees === 1 ? 'employee' : 'employees'}.${extra}${discount}`
        : `${quote.employees} ${quote.employees === 1 ? 'employee' : 'employees'} at ${formatMoney(quote.perEmployee, quote.currency)} each a month.${extra}${discount}`
  }
}

/**
 * A plan card for one visitor. `total` needs a number of employees; without one
 * the card shows the price per employee and the minimum.
 */
export function planPriceCard(plan, { countryCode, employees } = {}) {
  if (!isPerEmployee(plan)) return null
  const price = priceForCountry(plan, countryCode)
  if (!price) return { unavailable: 'No price for this country yet. Contact us for one.' }
  const card = {
    perEmployee: formatMoney(price.perEmployee, price.currency),
    minimum: price.minimum ? formatMoney(price.minimum, price.currency) : '',
    extraCountry: isSet(price.extraCountry) && isSet(plan.limits?.maxCountries) ? formatMoney(price.extraCountry, price.currency) : '',
    yearlyDiscount: plan.pricing.yearlyDiscount || 0
  }
  if (!readEmployeeCount(employees)) return card
  try {
    return { ...card, total: describeQuote(quotePlan(plan, { countryCode, employees })) }
  } catch (error) {
    if (error instanceof PlanPricingError) return { ...card, notice: error.message }
    throw error
  }
}
