import test from 'node:test'
import assert from 'node:assert/strict'
import { isLocalDatabase } from '../scripts/publish-plans.mjs'
import { buildDefaultTrialPlanData } from '../src/config/defaultTrialPlan.js'
import { AI_HIRING_PLANS, PLANS_ON_SALE, STANDARD_PLANS } from '../src/config/standardPlans.js'
import { createEmptyPlanLimits, readPlanLimits } from '../src/config/planLimits.js'
import { PLAN_FEATURES } from '../src/config/planFeatures.js'
import Plan from '../src/models/Plan.js'
import Subscription from '../src/models/Subscription.js'
import { describePrice, describeQuote, planPriceCard, quotePlan, readEmployeeCount, readPlanPricing, sellsExtraCountries } from '../src/utils/planPricing.js'
import { applyExchangeRates, convertAmount, exchangeRate, fetchExchangeRates } from '../src/services/planExchangeRates.js'
import { planRequestRecipients } from '../src/services/planRequestEmail.js'
import { listCountries } from '../src/services/geographyService.js'

const countries = listCountries().map(country => country.code)
// $1 buys ₦1,250, so ₦2,500 is $2.
const table = { rates: { USD: 1, NGN: 1250, KES: 125 } }
const standard = slug => {
  const plan = PLANS_ON_SALE.find(item => item.slug === slug)
  return new Plan({ ...plan, pricing: { ...plan.pricing, prices: applyExchangeRates(plan.pricing.prices, table) } })
}
const starter = standard('starter')

test('a company pays the plan price plus a price per employee, in the currency of its billing country', () => {
  assert.deepEqual(pick(quotePlan(starter, { countryCode: 'NG', employees: 40 })), { currency: 'NGN', amount: 9000000 })
  assert.deepEqual(pick(quotePlan(starter, { countryCode: 'ng', employees: '40' })), { currency: 'NGN', amount: 9000000 })
  assert.deepEqual(pick(quotePlan(starter, { countryCode: 'RW', employees: 40 })), { currency: 'USD', amount: 7200 })
  assert.deepEqual(pick(quotePlan(starter, { employees: 40 })), { currency: 'USD', amount: 7200 })
  assert.equal(quotePlan(starter, { countryCode: 'NG', employees: 1 }).amount, 3150000)
  assert.equal(describeQuote(quotePlan(starter, { countryCode: 'NG', employees: 1 })).explanation, '₦30,000 plan price, plus 1 employee at ₦1,500 each, a month.')
})

test('a year is twelve months less the yearly discount', () => {
  const plan = standard('growth')
  assert.equal(quotePlan(plan, { countryCode: 'NG', employees: 100, billingCycle: 'yearly' }).amount, 420000000)
  plan.pricing.yearlyDiscount = 15
  assert.equal(quotePlan(plan, { countryCode: 'NG', employees: 100, billingCycle: 'yearly' }).amount, 357000000)
})

test('a number of employees the plan does not cover, or that is not a number, has no price', () => {
  assert.throws(() => quotePlan(starter, { countryCode: 'NG', employees: 51 }), { code: 'TOO_MANY_EMPLOYEES' })
  for (const employees of [undefined, '', 0, -2, 1.5, '12abc', NaN, 1e9, [5]]) {
    assert.equal(readEmployeeCount(employees), null, String(employees))
    assert.throws(() => quotePlan(starter, { countryCode: 'NG', employees }), { code: 'EMPLOYEES_REQUIRED' })
  }
})

test('plans saved before this keep one flat price and no new limits', () => {
  const old = new Plan({ name: 'Old', slug: 'old', pricing: { monthly: 200000000, yearly: 2000000000, currency: 'NGN' }, limits: { maxMembers: 10 } })
  assert.equal(old.pricing.model, 'flat')
  assert.equal(old.bankFiles, 'full')
  assert.deepEqual([old.limits.maxCompanies, old.limits.maxCountries], [null, null])
  assert.equal(quotePlan(old, { countryCode: 'GB', employees: 9999 }).amount, 200000000)
  assert.equal(quotePlan(old, { billingCycle: 'yearly' }).currency, 'NGN')
  assert.equal(old.formattedMonthlyPrice, '₦2,000,000')
  assert.equal(planPriceCard(old, { employees: 5 }), null)
  assert.equal(new Plan({ name: 'F', slug: 'f' }).formattedMonthlyPrice, 'Free')
})

test('a plan card shows a total only when there is one', () => {
  assert.equal(planPriceCard(starter, { countryCode: 'NG' }).total, undefined)
  assert.equal(planPriceCard(starter, { countryCode: 'NG', employees: 40 }).total.formattedAmount, '₦90,000')
  assert.match(planPriceCard(starter, { countryCode: 'NG', employees: 60 }).notice, /up to 50 employees/)
  assert.match(describePrice(starter), /^₦30,000 \+ ₦1,500 per employee or .*24 \+ .*1\.20 per employee$/)
})

test('admin prices are checked, and only what was sent is returned', () => {
  const read = input => readPlanPricing(input, { countries })
  const naira = { currency: 'ngn', base: 0, perEmployee: 250000, countries: ['ng'] }
  const dollars = { currency: 'USD', base: 12000, perEmployee: 400, countries: [] }
  assert.deepEqual(read({ monthly: 5 }), { monthly: 5 })
  assert.deepEqual(read({ model: 'per_employee', prices: [naira, dollars] }).prices[0], { currency: 'NGN', followsCurrency: null, base: 0, perEmployee: 250000, extraCountry: null, countries: ['NG'] })
  assert.throws(() => read({ model: 'per_employee', prices: [] }), /at least one price/)
  assert.throws(() => read({ model: 'per_employee', prices: [naira] }), /exactly one price/)
  assert.throws(() => read({ prices: [dollars, { ...dollars, currency: 'EUR' }] }), /exactly one price/)
  assert.throws(() => read({ prices: [naira, { ...naira, currency: 'EUR' }, dollars] }), /NG has two prices/)
  assert.throws(() => read({ prices: [{ ...dollars, currency: 'XX1' }] }), /not a currency/)
  assert.throws(() => read({ prices: [{ ...naira, countries: ['ZZ'] }, dollars] }), /not a country/)
  for (const perEmployee of [-1, 1.5, 'x']) assert.throws(() => read({ prices: [{ ...dollars, perEmployee }] }), /whole number/)
  const following = { currency: 'USD', followsCurrency: 'ngn', countries: [] }
  assert.equal(read({ prices: [naira, following] }).prices[1].followsCurrency, 'NGN')
  assert.throws(() => read({ prices: [naira, { ...following, followsCurrency: 'EUR' }] }), /can only follow a currency/)
  assert.throws(() => read({ prices: [naira, { ...following, followsCurrency: 'USD' }] }), /can only follow a currency/)
  assert.throws(() => read({ yearlyDiscount: 101 }), /0 to 100/)
  assert.throws(() => read({ model: 'free' }))
})

test('every limit goes through the same list', async () => {
  assert.deepEqual(readPlanLimits({ maxCompanies: '3', maxCountries: '', other: 1 }), { maxCompanies: 3, maxCountries: null })
  assert.throws(() => readPlanLimits({ maxCompanies: -1 }), /maxCompanies must be a non-negative number/)
  // Payroll is not limited further while a lapsed plan is in its grace days.
  assert.equal(createEmptyPlanLimits().maxCompanies, null)
  const subscription = new Subscription({ plan: starter, customLimits: { maxCompanies: 4 } })
  subscription.populate = async () => subscription
  const limits = await subscription.getEffectiveLimits()
  assert.deepEqual([limits.maxMembers, limits.maxCompanies, limits.maxCountries], [50, 4, 1])
})

test('the plans on sale are the agreed ones', () => {
  const row = slug => {
    const plan = standard(slug)
    const naira = plan.pricing.prices.find(price => price.countries.includes('NG'))
    return [naira.base / 100, naira.perEmployee / 100, naira.extraCountry && naira.extraCountry / 100, plan.limits.maxMembers, plan.limits.maxCompanies, plan.limits.maxCountries, plan.support]
  }
  assert.deepEqual(row('starter'), [30000, 1500, null, 50, 1, 1, 'Email'])
  assert.deepEqual(row('growth'), [100000, 2500, null, null, 3, 1, 'Priority'])
  assert.deepEqual(row('group'), [400000, 3500, 150000, null, null, 3, 'Named contact and setup help'])
  const starterApps = ['Leave Management', 'Payroll Management', 'Recruiter', 'Time & Attendance', 'Workspace']
  assert.deepEqual(standard('starter').featureList.sort(), starterApps)
  assert.deepEqual(standard('growth').featureList.sort(), [...starterApps, 'Experience Management', 'Performance Management'].sort())
  assert.equal(standard('group').featureList.length, PLAN_FEATURES.length)
})

test('dollar prices are the naira prices at the exchange rate', () => {
  const dollars = slug => {
    const { base, perEmployee, extraCountry } = standard(slug).pricing.prices.find(price => price.currency === 'USD')
    return [base, perEmployee, extraCountry]
  }
  assert.deepEqual(dollars('starter'), [2400, 120, null])
  assert.deepEqual(dollars('growth'), [8000, 200, null])
  assert.deepEqual(dollars('group'), [32000, 280, 12000])
  assert.equal(exchangeRate(table, 'USD', 'NGN'), 1250)
  assert.equal(exchangeRate(table, 'NGN', 'KES'), 0.1)
  // Cents below $10, whole dollars from there.
  assert.equal(convertAmount(250000, 1 / 1388.621653), 180)
  assert.equal(convertAmount(7500000, 1 / 1388.621653), 5400)
  assert.throws(() => applyExchangeRates(STANDARD_PLANS[0].pricing.prices, null), { code: 'NO_EXCHANGE_RATE' })
  // Prices entered by hand are left alone.
  const own = [{ currency: 'USD', base: 1, perEmployee: 999, countries: [] }]
  assert.deepEqual(applyExchangeRates(own, null), own)
})

test('only a complete answer from the rate service is used', async () => {
  const answer = (body, ok = true) => fetchExchangeRates({ fetchImpl: async () => ({ ok, json: async () => body }) })
  const good = { date: '2027-01-02', usd: { usd: 1, ngn: 1388.62, bad: -1, '1inch': 2, '$where': 1 } }
  const read = await answer(good)
  assert.deepEqual(read.rates, { USD: 1, NGN: 1388.62 })
  assert.equal(read.publishedAt.toISOString(), '2027-01-02T00:00:00.000Z')
  await assert.rejects(answer(good, false))
  for (const bad of [null, { ...good, date: 'soon' }, { date: good.date }, { ...good, usd: { usd: 1 } }, { ...good, usd: { usd: 2, ngn: 1388 } }, { ...good, usd: { usd: 1, ngn: 0 } }]) await assert.rejects(answer(bad))
  // The second address is used when the first does not answer.
  let calls = 0
  const second = await fetchExchangeRates({ fetchImpl: async () => { calls += 1; if (calls === 1) throw new Error('offline'); return { ok: true, json: async () => good } } })
  assert.deepEqual([calls, second.rates.NGN], [2, 1388.62])
})

test('Group includes 3 countries and charges for each one after that', () => {
  const group = standard('group')
  const naira = (employees, countryCount, billingCycle) => quotePlan(group, { countryCode: 'NG', employees, countries: countryCount, billingCycle })
  assert.equal(naira(400).amount, 180000000)
  assert.equal(naira(400, 1).amount, 180000000)
  assert.equal(naira(400, '3').amount, 180000000)
  assert.equal(naira(400, 5).amount, 210000000)
  assert.equal(naira(10, 4).amount, 58500000)
  assert.equal(naira(400, 5, 'yearly').amount, 2520000000)
  assert.match(describeQuote(naira(400, 5)).explanation, /^₦400,000 plan price, plus 400 employees at ₦3,500 each, a month\. Plus 2 extra countries at ₦150,000 each\.$/)
  for (const bad of [0, -1, 1.5, 'x', 250]) assert.throws(() => naira(400, bad), { code: 'COUNTRIES_INVALID' })
  assert.equal(planPriceCard(group, { countryCode: 'NG' }).extraCountry, '₦150,000')
  // Starter does not sell them, so the number is ignored.
  assert.equal(sellsExtraCountries(starter), false)
  assert.equal(quotePlan(starter, { countryCode: 'NG', employees: 40, countries: 9 }).countries, null)
  group.pricing.prices[0].extraCountry = null
  assert.throws(() => naira(400, 4), { code: 'TOO_MANY_COUNTRIES' })
})

test('the extra countries paid for become the limit, unless an administrator set one', async () => {
  const limitOf = async extra => {
    const subscription = new Subscription({ plan: standard('group'), ...extra })
    subscription.populate = async () => subscription
    return (await subscription.getEffectiveLimits()).maxCountries
  }
  assert.equal(await limitOf({}), 3)
  assert.equal(await limitOf({ countries: 3 }), 3)
  assert.equal(await limitOf({ countries: 5 }), 5)
  assert.equal(await limitOf({ countries: 5, customLimits: { maxCountries: 8 } }), 8)
})

test('a new company gets 7 days with every app, within the trial limits', () => {
  const trial = new Plan(buildDefaultTrialPlanData())
  assert.deepEqual([trial.trialDays, trial.bankFiles, trial.support, trial.formattedMonthlyPrice], [7, 'preview', 'Email', 'Free'])
  assert.deepEqual([trial.limits.maxMembers, trial.limits.maxCompanies, trial.limits.maxCountries], [25, 2, 2])
  assert.equal(trial.featureList.length, PLAN_FEATURES.length)
  // The earlier trial keeps its own plan, so nobody already on it is changed.
  assert.notEqual(trial.slug, 'free-trial')
  assert.notEqual(trial.name, 'Free Trial')
})

test('AI hiring has one price a month, in the currency of the plan it is added to', () => {
  const row = plan => [plan.slug, plan.pricing.prices[0].base / 100, plan.aiCredits, plan.product]
  assert.deepEqual(AI_HIRING_PLANS.map(row), [['ai-hiring-start', 50000, 300, 'ai_hiring'], ['ai-hiring-hire', 150000, 1500, 'ai_hiring'], ['ai-hiring-scale', 400000, 4000, 'ai_hiring']])
  const hire = standard('ai-hiring-hire')
  assert.deepEqual(pick(quotePlan(hire, { currency: 'NGN' })), { currency: 'NGN', amount: 15000000 })
  // No number of employees is needed, and a yearly plan takes a yearly price.
  assert.deepEqual(pick(quotePlan(hire, { currency: 'USD', billingCycle: 'yearly' })), { currency: 'USD', amount: 144000 })
  assert.throws(() => quotePlan(hire, { currency: 'EUR' }), { code: 'NO_PRICE' })
  assert.match(hire.formattedMonthlyPrice, /^₦150,000 or .*120$/)
})

test('every plan opens Recruiter, and only AI hiring gives AI credits', async () => {
  const credits = async extra => {
    const subscription = new Subscription({ startDate: new Date('2027-01-01'), ...extra })
    subscription.populate = async () => subscription
    return subscription.getAiHiring()
  }
  for (const plan of STANDARD_PLANS) {
    assert.equal(standard(plan.slug).features.recruiter, true, plan.slug)
    assert.equal((await credits({ plan: standard(plan.slug) })).monthlyCredits, 0, plan.slug)
  }
  assert.equal((await credits({ plan: new Plan(buildDefaultTrialPlanData()) })).monthlyCredits, 0, 'the free trial')
  const startedAt = new Date('2027-01-15')
  assert.deepEqual(await credits({ plan: starter, aiHiring: { plan: standard('ai-hiring-start'), price: 5000000, startedAt } }),
    { plan: 'ai-hiring-start', planName: 'AI Hiring Start', monthlyCredits: 300, startedAt })
  // A plan from before this says nothing, so Recruiter keeps what the company has.
  assert.equal(await credits({ plan: new Plan({ name: 'Old', slug: 'old' }) }), null)
})

test('each person hears about a plan request once', () => {
  assert.deepEqual(planRequestRecipients([{ email: 'A@x.test' }, { email: 'a@x.test' }, { email: '' }, {}], 'sales@x.test'), ['sales@x.test', 'a@x.test'])
})

test('only a database on this computer counts as local', () => {
  for (const uri of ['mongodb://127.0.0.1:27017/x', 'mongodb://localhost/x', 'mongodb://me:pw@localhost:27017/x']) assert.equal(isLocalDatabase(uri), true, uri)
  for (const uri of ['', undefined, 'mongodb+srv://localhost/x', 'mongodb://db.example.test/x', 'mongodb://localhost,db.example.test/x', 'mongodb://localhost.example.test/x']) assert.equal(isLocalDatabase(uri), false, String(uri))
})

const pick = ({ currency, amount }) => ({ currency, amount })
