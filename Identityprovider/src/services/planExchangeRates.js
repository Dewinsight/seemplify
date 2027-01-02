/**
 * Keeps plan prices that follow another currency at today's exchange rate.
 *
 * A price row with `followsCurrency: 'NGN'` takes its amounts from the plan's
 * naira row. The amounts are saved on the plan, so the plans page, the quote
 * and the request all read the same number. Subscriptions and requests keep
 * the price they were made with.
 *
 * Rates are the daily ones from github.com/fawazahmed0/exchange-api. They are in
 * the public domain, so pages that show these prices need no credit line.
 */
import Plan from '../models/Plan.js'
import ExchangeRateTable from '../models/ExchangeRateTable.js'
import { PlanPricingError } from '../utils/planPricing.js'

// The second address is the same table on another network.
const SOURCE_URLS = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
  'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json'
]
const BASE = 'USD'
const REFRESH_MS = 6 * 60 * 60 * 1000
// A bigger move than this in one step is more likely a bad feed than a real one.
const LARGEST_CHANGE = 0.5

let timer = null

async function readRates(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } })
  const body = response.ok ? await response.json() : null
  const publishedAt = new Date(`${body?.date}T00:00:00Z`)
  const rates = Object.fromEntries(Object.entries(body?.usd || {})
    .filter(([code, rate]) => /^[a-z]{3}$/.test(code) && Number.isFinite(rate) && rate > 0)
    .map(([code, rate]) => [code.toUpperCase(), rate]))
  if (rates.USD !== 1 || !rates.NGN || Number.isNaN(publishedAt.getTime())) throw new Error('The exchange rates could not be read.')
  return { rates, publishedAt }
}

export async function fetchExchangeRates({ fetchImpl = fetch, now = new Date() } = {}) {
  let failure
  for (const url of SOURCE_URLS) {
    try {
      return { ...await readRates(url, fetchImpl), fetchedAt: now }
    } catch (error) {
      failure = error
    }
  }
  throw failure
}

const rateOf = (table, code) => (table?.rates instanceof Map ? table.rates.get(code) : table?.rates?.[code]) || null

/** How much of `to` one unit of `from` buys, or null when it is not known. */
export function exchangeRate(table, from, to) {
  const [source, target] = [rateOf(table, from), rateOf(table, to)]
  return source && target ? target / source : null
}

/** Hundredths in, hundredths out. From 10 up, prices are whole: "$54", not "$54.01". */
export function convertAmount(amount, rate) {
  const converted = amount * rate
  return converted >= 1000 ? Math.round(converted / 100) * 100 : Math.round(converted)
}

/** The same prices with every following row worked out again. */
export function applyExchangeRates(prices, table) {
  return prices.map(price => {
    if (!price.followsCurrency) return price
    const source = prices.find(item => item.currency === price.followsCurrency && !item.followsCurrency)
    const rate = source && exchangeRate(table, source.currency, price.currency)
    if (!rate) throw new PlanPricingError(`There is no exchange rate for ${price.currency} right now. Try again later, or enter its amounts.`, 'NO_EXCHANGE_RATE')
    return {
      ...price,
      base: convertAmount(source.base, rate),
      perEmployee: convertAmount(source.perEmployee, rate),
      extraCountry: source.extraCountry === null || source.extraCountry === undefined ? null : convertAmount(source.extraCountry, rate)
    }
  })
}

export const getExchangeRateTable = () => ExchangeRateTable.findById(BASE).lean()

const follows = prices => (prices || []).some(price => price.followsCurrency)

/** For saving a plan: fills in the rows that follow another currency. */
export async function withCurrentPrices(pricing) {
  if (!follows(pricing?.prices)) return pricing
  return { ...pricing, prices: applyExchangeRates(pricing.prices, await getExchangeRateTable()) }
}

function tooBigAChange(before, after) {
  const [old, next] = [rateOf(before, 'NGN'), rateOf(after, 'NGN')]
  return Boolean(old) && Math.abs(next - old) / old > LARGEST_CHANGE
}

/** Gets today's rates and updates every plan that follows them. On failure the last prices stay. */
export async function refreshPlanPrices({ fetchImpl, PlanModel = Plan } = {}) {
  const before = await getExchangeRateTable()
  const table = await fetchExchangeRates({ fetchImpl })
  if (tooBigAChange(before, table)) {
    throw new Error('The naira rate moved by more than half since last time. Plan prices were not changed.')
  }
  await ExchangeRateTable.replaceOne({ _id: BASE }, table, { upsert: true })

  let changed = 0
  for (const plan of await PlanModel.find({ 'pricing.prices.followsCurrency': { $type: 'string' } })) {
    const current = plan.pricing.prices.map(price => price.toObject())
    const next = applyExchangeRates(current, table)
    if (JSON.stringify(next) === JSON.stringify(current)) continue
    // Only when nobody edited the plan meanwhile; the next run picks it up.
    const saved = await PlanModel.updateOne({ _id: plan._id, updatedAt: plan.updatedAt }, { $set: { 'pricing.prices': next } })
    changed += saved.modifiedCount
  }
  return { table, changed }
}

export function startPlanPriceUpdates() {
  if (timer) return
  const run = () => refreshPlanPrices().catch(error => console.error('Plan prices were not updated:', error.message))
  timer = setInterval(run, REFRESH_MS)
  timer.unref()
  run()
}
