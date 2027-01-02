// Plans priced per employee, end to end against a real MongoDB. Set
// IDP_TEST_MONGODB_URI to a throwaway database to run it; skipped otherwise.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import { publishPlans } from '../scripts/publish-plans.mjs'
import { applyExchangeRates } from '../src/services/planExchangeRates.js'
import { PLANS_ON_SALE } from '../src/config/standardPlans.js'

const uri = process.env.IDP_TEST_MONGODB_URI
const options = { skip: uri ? false : 'IDP_TEST_MONGODB_URI is not set' }
const PORT = '4997'
const base = `http://127.0.0.1:${PORT}`
let m, plans, owner, admin
let number = 0

// The rate service answers from here: $1 is ₦1,250 until a test changes it.
let nairaRate = 1250
const realFetch = globalThis.fetch
globalThis.fetch = (url, init) => (/currency-api/.test(String(url))
  ? Promise.resolve(nairaRate ? Response.json({ date: '2027-01-02', usd: { usd: 1, ngn: nairaRate } }) : new Response('', { status: 503 }))
  : realFetch(url, init))
const rates = { rates: { USD: 1, NGN: 1250 } }

before(async () => {
  if (!uri) return
  const { MAIL_API_TOKEN: _unused, ...environment } = process.env
  process.env = {
    ...environment, MONGO_URI: `${uri}/plan-subscriptions-${process.pid}`, ISSUER_URL: base, PORT,
    OIDC_COOKIE_SECRET: 'x'.repeat(32), SESSION_SECRET: 'y'.repeat(32), INTERNAL_SERVICE_SECRET: 'local-test-secret', IDP_WEBHOOK_OUTBOX_ENABLED: 'true'
  }
  await import('../src/index.js')
  const [{ Account }, { Organization }, { OrganizationInvite }, { default: Plan }, { default: Subscription }, { default: SubscriptionRequest }, { subscriptionService }, adapter] = await Promise.all([
    import('../src/models/Account.js'), import('../src/models/Organization.js'), import('../src/models/OrganizationInvite.js'), import('../src/models/Plan.js'),
    import('../src/models/Subscription.js'), import('../src/models/SubscriptionRequest.js'), import('../src/services/subscriptionService.js'), import('../src/adapter/mongoAdapter.js')
  ])
  m = { Account, Organization, OrganizationInvite, Plan, Subscription, SubscriptionRequest, subscriptionService, Adapter: adapter.MongoAdapter }
  for (let tries = 0; tries < 50 && !await fetch(base, { redirect: 'manual' }).catch(() => null); tries += 1) await new Promise(resolve => setTimeout(resolve, 200))
  await mongoose.connection.asPromise()
  const features = { payrollManagement: true }
  plans = Object.fromEntries((await Plan.create([
    ...PLANS_ON_SALE.map(plan => ({ ...plan, pricing: { ...plan.pricing, prices: applyExchangeRates(plan.pricing.prices, rates) } })),
    { name: 'Old flat', slug: 'old-flat', pricing: { monthly: 200000000, yearly: 2000000000, currency: 'NGN' }, limits: { maxMembers: 1 }, features }
  ])).map(plan => [plan.slug, plan]))
  owner = await person('owner')
  admin = await person('admin', { isSystemAdmin: true, passwordHash: await bcrypt.hash('test-only', 4) })
})
after(async () => {
  if (!uri) return
  await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
  setTimeout(() => process.exit(), 1000)
})

async function person(name, extra = {}) {
  const account = await m.Account.create({ sub: `sub-${name}`, email: `${name}@example.test`, emailVerified: true, profile: { name }, ...extra })
  await new m.Adapter('Session').upsert(`session-${name}`, { accountId: account.sub, uid: `uid-${name}` }, 3600)
  return { account, cookie: `_session=session-${name}` }
}
async function organization({ staff = 1, ...extra } = {}) {
  number += 1
  const others = Array.from({ length: staff - 1 }, () => ({ account: new mongoose.Types.ObjectId(), role: 'staff', status: 'active' }))
  return m.Organization.create({
    name: `Synthetic ${number}`, slug: `synthetic-${number}`, owner: owner.account._id,
    members: [{ account: owner.account._id, role: 'owner', status: 'active' }, ...others, { account: new mongoose.Types.ObjectId(), role: 'staff', status: 'inactive' }], ...extra
  })
}
async function call(method, path, body, who = owner) {
  const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie: who?.cookie || '' }, body: body && JSON.stringify(body) })
  // Keep the web session, as a browser does.
  for (const cookie of who ? response.headers.getSetCookie() : []) {
    const pair = cookie.split(';')[0]
    who.cookie = [...who.cookie.split('; ').filter(item => item.split('=')[0] !== pair.split('=')[0]), pair].join('; ')
  }
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* a page */ }
  return { status: response.status, body: json, text }
}
const contactInfo = { name: 'Olu Owner', email: 'owner@example.test', phone: '+234 800 000 0000' }
const request = (org, slug, extra) => call('POST', `/api/organizations/${org._id}/subscription/request`, { planId: plans[slug]._id, billingCycle: 'monthly', contactInfo, ...extra })

test('a request carries the price the server worked out, and approval keeps it', options, async () => {
  const org = await organization({ staff: 3 })
  const sent = await request(org, 'starter', { employees: 40, billingCountry: 'NG', priceAtRequest: 1, currency: 'USD' })
  assert.equal(sent.status, 201, sent.text)
  const saved = await m.SubscriptionRequest.findById(sent.body.request.id)
  assert.deepEqual([saved.priceAtRequest, saved.currency, saved.employees, saved.billingCountry], [9000000, 'NGN', 40, 'NG'])
  assert.equal((await m.Organization.findById(org._id)).billingCountry, 'NG')

  // A later price change does not reach what was already agreed.
  await m.Plan.updateOne({ slug: 'starter', 'pricing.prices.currency': 'NGN' }, { $set: { 'pricing.prices.$.perEmployee': 999999 } })
  await m.subscriptionService.approveRequest(saved._id, admin.account._id)
  await m.Plan.updateOne({ slug: 'starter', 'pricing.prices.currency': 'NGN' }, { $set: { 'pricing.prices.$.perEmployee': 150000 } })
  const stored = await m.Subscription.findOne({ organization: org._id })
  assert.deepEqual([stored.priceAtPurchase, stored.currency, stored.employees, stored.billingCountry], [9000000, 'NGN', 40, 'NG'])

  const verify = await call('GET', `/api/organizations/${org._id}/subscription/verify`)
  assert.deepEqual([verify.body.limits.maxCompanies, verify.body.limits.maxCountries, verify.body.bankFiles], [1, 1, 'full'])
})

test('the sales inbox and every administrator hear about a request, even when one address fails', options, async () => {
  const { emailService } = await import('../src/services/emailService.js')
  const original = emailService.sendEmail
  const sent = []
  emailService.sendEmail = async message => {
    if (message.to === admin.account.email) throw new Error('mailbox full')
    sent.push(message)
  }
  try {
    const org = await organization({ staff: 2, billingCountry: 'NG', name: 'Ada & <b>Sons</b>' })
    const made = await request(org, 'starter', { employees: 40, aiHiringPlanId: plans['ai-hiring-start']._id, message: '<img src=x>' })
    assert.equal(made.status, 201, made.text)
    assert.deepEqual(sent.map(message => message.to), ['mayowa.olutuyo+hello@aiinnigeria.com'])
    const [{ subject, text, html }] = sent
    assert.equal(subject, 'Plan request: Ada & <b>Sons</b>, Starter')
    for (const line of ['Plan: Starter', 'AI hiring: AI Hiring Start', 'Employees: 40', 'Price: ₦140,000 a month', 'Phone: +234 800 000 0000', `/admin/requests/${made.body.request.id}`]) assert.ok(text.includes(line), line)
    assert.ok(html.includes('₦140,000 a month') && html.includes('Ada &amp; &lt;b&gt;Sons'))
    assert.doesNotMatch(html, /<img|<b>/)
    assert.equal((await m.SubscriptionRequest.findById(made.body.request.id)).adminNotificationSent, true)

    emailService.sendEmail = async () => { throw new Error('down') }
    const other = await request(await organization({ billingCountry: 'NG' }), 'starter', { employees: 5 })
    assert.equal(other.status, 201, 'the request is kept when no email can be sent')
    assert.equal((await m.SubscriptionRequest.findById(other.body.request.id)).adminNotificationSent, false)
  } finally {
    emailService.sendEmail = original
  }
})

test('a request needs a real country and at least today’s staff', options, async () => {
  const org = await organization({ staff: 3 })
  const cases = [
    [{ employees: 10 }, 'BILLING_COUNTRY_REQUIRED'], [{ employees: 10, billingCountry: 'ZZ' }, 'BILLING_COUNTRY_REQUIRED'],
    [{ employees: 2, billingCountry: 'RW' }, 'TOO_FEW_EMPLOYEES'], [{ billingCountry: 'RW' }, 'EMPLOYEES_REQUIRED'], [{ employees: 51, billingCountry: 'RW' }, 'TOO_MANY_EMPLOYEES']
  ]
  for (const [extra, code] of cases) {
    const refused = await request(org, 'starter', extra)
    assert.deepEqual([refused.status, refused.body.code], [400, code])
  }
  for (const email of ['x', 'a@b', 'a@@b.co', 'a b@c.co', 'a@.co', 'a@b.', { $ne: null }]) {
    const refused = await request(org, 'starter', { employees: 10, billingCountry: 'RW', contactInfo: { ...contactInfo, email } })
    assert.deepEqual([refused.status, refused.body.error], [400, 'Invalid email format'])
  }
  // A lookup sent in place of the plan id finds nothing.
  assert.notEqual((await request(org, 'starter', { planId: { $ne: null }, employees: 10, billingCountry: 'RW' })).status, 201)
  assert.equal(await m.SubscriptionRequest.countDocuments({ organization: org._id }), 0)
})

test('a head office country is used when the company has not said where it is billed', options, async () => {
  const org = await organization({ staff: 2, branches: [{ name: 'Accra', isHeadOffice: true, countryCode: 'GH' }] })
  assert.equal((await request(org, 'growth', { employees: 100 })).status, 201)
  const saved = await m.SubscriptionRequest.findOne({ organization: org._id })
  assert.deepEqual([saved.currency, saved.priceAtRequest, saved.billingCountry], ['USD', 28000, 'GH'])
})

test('a flat plan is requested and priced exactly as before', options, async () => {
  const org = await organization()
  assert.equal((await request(org, 'old-flat', { employees: 500, billingCountry: 'GB' })).status, 201)
  const saved = await m.SubscriptionRequest.findOne({ organization: org._id })
  assert.deepEqual([saved.priceAtRequest, saved.currency, saved.employees, saved.billingCountry], [200000000, 'NGN', null, null])
})

test('moving from a flat plan to a dearer one is an upgrade, and back is a downgrade', options, async () => {
  const org = await organization({ staff: 2, billingCountry: 'NG' })
  await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans['old-flat']._id, billingCycle: 'yearly' }, admin.account._id)
  await request(org, 'group', { employees: 1000 })
  assert.equal((await m.SubscriptionRequest.findOne({ organization: org._id })).requestType, 'upgrade')
  await m.SubscriptionRequest.deleteMany({ organization: org._id })
  await request(org, 'starter', { employees: 40 })
  assert.equal((await m.SubscriptionRequest.findOne({ organization: org._id })).requestType, 'downgrade')
})

test('assigning a plan by hand counts the staff, and a refusal leaves the current plan alone', options, async () => {
  const org = await organization({ staff: 4, billingCountry: 'KE' })
  const body = { organizationId: org._id, planId: plans['growth']._id, billingCycle: 'monthly' }
  await call('POST', '/api/admin/subscriptions', body)
  assert.equal(await m.Subscription.countDocuments({ organization: org._id }), 0, 'only system administrators assign plans')
  const made = await m.subscriptionService.createSubscriptionDirectly(body, admin.account._id)
  assert.deepEqual([made.employees, made.currency, made.priceAtPurchase], [4, 'USD', 8800])
  await assert.rejects(m.subscriptionService.createSubscriptionDirectly({ ...body, planId: plans['starter']._id, employees: 80 }, admin.account._id), { code: 'TOO_MANY_EMPLOYEES' })
  assert.equal((await m.Subscription.findById(made._id)).status, 'active')
})

test('saving one part of a plan keeps its other prices and limits', options, async () => {
  const plan = await m.Plan.create({ name: 'Edit me', slug: 'edit-me', pricing: { monthly: 5, yearly: 50, yearlyDiscount: 10, currency: 'USD' }, limits: { maxStorage: 7, maxCompanies: 2 } })
  const saved = await m.subscriptionService.updatePlan(plan._id, { pricing: { monthly: 6 }, limits: { maxCompanies: 3 } }, admin.account._id)
  assert.deepEqual([saved.pricing.monthly, saved.pricing.yearly, saved.pricing.yearlyDiscount, saved.pricing.currency], [6, 50, 10, 'USD'])
  assert.deepEqual([saved.limits.maxStorage, saved.limits.maxCompanies], [7, 3])
})

test('a full plan refuses another person; older flat plans invite as before', options, async () => {
  const org = await organization({ staff: 3, billingCountry: 'NG' })
  const assign = slug => m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans[slug]._id, billingCycle: 'monthly', customLimits: slug === 'old-flat' ? undefined : { maxMembers: 4 } }, admin.account._id)
  await assign('starter')
  await m.subscriptionService.assertRoomForInvitation(org)
  await assert.rejects(m.subscriptionService.assertRoomForInvitation(org, 1), { code: 'PLAN_STAFF_LIMIT', statusCode: 409 })

  // Two people were invited while there was one place. The second cannot join.
  const people = await Promise.all(['late-a', 'late-b'].map(name => person(name)))
  const invites = await Promise.all(people.map(({ account }) => m.OrganizationInvite.create({
    organization: org._id, department: new mongoose.Types.ObjectId(), email: account.email, role: 'staff', tokenHash: `hash-${account.sub}`, invitedBy: owner.account._id, expiresAt: new Date(Date.now() + 86400000)
  })))
  const first = await call('POST', `/api/invitations/accept/${invites[0]._id}`, {}, people[0])
  assert.equal(first.status, 200, first.text)
  const second = await call('POST', `/api/invitations/accept/${invites[1]._id}`, {}, people[1])
  assert.equal(second.status, 400)
  assert.match(second.body.error, /covers 4 staff/)
  assert.equal((await m.OrganizationInvite.findById(invites[1]._id)).status, 'pending')

  await assign('old-flat')
  await m.subscriptionService.assertRoomForInvitation(await m.Organization.findById(org._id), 50)
})

test('extra countries on Group are priced, kept and passed to Payroll', options, async () => {
  const org = await organization({ staff: 2, billingCountry: 'NG' })
  const sent = await request(org, 'group', { employees: 400, countries: 5 })
  assert.equal(sent.status, 201, sent.text)
  const saved = await m.SubscriptionRequest.findById(sent.body.request.id)
  assert.deepEqual([saved.priceAtRequest, saved.countries], [210000000, 5])
  await m.subscriptionService.approveRequest(saved._id, admin.account._id)
  assert.equal((await m.Subscription.findOne({ organization: org._id })).countries, 5)
  assert.equal((await call('GET', `/api/organizations/${org._id}/subscription/verify`)).body.limits.maxCountries, 5)
  const made = await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans.group._id, billingCycle: 'monthly', employees: 400, countries: '4' }, admin.account._id)
  assert.deepEqual([made.priceAtPurchase, made.countries], [195000000, 4])
  const quote = await call('GET', '/api/plans/group/quote?country=NG&staff=400&countries=5', null, null)
  assert.equal(quote.body.quote.amount, 210000000)
})

test('AI hiring is asked for with a plan, or added to one that is running', options, async () => {
  const org = await organization({ staff: 2, billingCountry: 'NG' })
  const hiring = async () => (await call('GET', `/api/organizations/${org._id}/subscription/verify`)).body.aiHiring
  const approve = async sent => { assert.equal(sent.status, 201, sent.text); return m.subscriptionService.approveRequest(sent.body.request.id, admin.account._id) }
  const current = () => m.Subscription.findActiveForOrg(org._id)

  // Not on its own, and not on the free trial.
  assert.equal((await request(org, 'ai-hiring-start')).body.code, 'PLAN_REQUIRED')
  await m.subscriptionService.assignDefaultTrialToOrganization(org._id)
  assert.deepEqual([(await hiring()).monthlyCredits, (await request(org, 'ai-hiring-start')).body.code], [0, 'PLAN_REQUIRED'])
  for (const aiHiringPlanId of ['x', { $ne: null }, String(plans.growth._id)]) {
    assert.equal((await request(org, 'starter', { employees: 40, aiHiringPlanId })).body.code, 'AI_HIRING_NOT_AVAILABLE')
  }

  // Together: one price, one end date.
  const quote = await call('GET', '/api/plans/starter/quote?country=NG&staff=40&ai=ai-hiring-start', null, null)
  assert.deepEqual([quote.body.quote.amount, quote.body.quote.formattedAmount], [14000000, '₦140,000'])
  assert.match(quote.body.quote.explanation, /Plus AI Hiring Start: ₦50,000 a month\.$/)
  assert.equal((await call('GET', '/api/plans/starter/quote?country=NG&staff=40&ai=growth', null, null)).status, 404)
  await approve(await request(org, 'starter', { employees: 40, aiHiringPlanId: plans['ai-hiring-start']._id }))
  assert.equal((await current()).priceAtPurchase, 14000000)
  assert.deepEqual([(await hiring()).plan, (await hiring()).monthlyCredits], ['ai-hiring-start', 300])
  assert.equal((await request(org, 'ai-hiring-start')).body.code, 'AI_HIRING_ALREADY_ADDED')

  // Changed while the plan runs: the plan and its dates stay.
  const before = await current()
  const added = await request(org, 'ai-hiring-hire', { billingCycle: 'yearly' })
  const saved = await m.SubscriptionRequest.findById(added.body.request.id)
  assert.deepEqual([saved.requestType, saved.priceAtRequest, saved.billingCycle], ['add_on', 15000000, 'monthly'])
  await approve(added)
  const after = await current()
  assert.deepEqual([String(after._id), after.endDate, after.priceAtPurchase, after.aiHiring.plan.slug], [String(before._id), before.endDate, 24000000, 'ai-hiring-hire'])
  assert.equal(await m.Subscription.countDocuments({ organization: org._id, status: 'active' }), 1)

  // A renewal keeps it, and its credit month, unless the company says no.
  await approve(await request(org, 'starter', { employees: 40 }))
  const renewed = await current()
  assert.deepEqual([renewed.priceAtPurchase, renewed.aiHiring.startedAt], [24000000, after.aiHiring.startedAt])
  await approve(await request(org, 'starter', { employees: 40, aiHiringPlanId: '' }))
  assert.deepEqual([(await current()).priceAtPurchase, (await hiring()).monthlyCredits], [9000000, 0])

  // Given by an administrator, it joins the plan instead of replacing it.
  const given = await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans['ai-hiring-scale']._id, billingCycle: 'monthly' }, admin.account._id)
  assert.deepEqual([given.plan.slug, given.priceAtPurchase], ['starter', 49000000])

  // A request approved after the plan changed is refused.
  const late = await request(org, 'ai-hiring-start')
  await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans.growth._id, billingCycle: 'monthly' }, admin.account._id)
  await assert.rejects(m.subscriptionService.approveRequest(late.body.request.id, admin.account._id), { code: 'PLAN_CHANGED' })
})

test('the pages offer AI hiring with a plan, and on its own only to a company with one', options, async () => {
  const org = await organization({ billingCountry: 'NG' })
  await m.Account.updateOne({ _id: owner.account._id }, { currentOrganization: org._id })
  const visitor = await call('GET', '/plans?country=NG', null, null)
  for (const text of ['Add AI hiring', 'AI Hiring Hire', '₦150,000', '1,500</strong> AI credits']) assert.ok(visitor.text.includes(text), text)
  assert.match((await call('GET', `/request-plan/${plans.starter._id}`)).text, /id="aiHiring"/)
  assert.match((await call('GET', `/request-plan/${plans['ai-hiring-hire']._id}`)).text, /Choose a plan first/)

  await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans.starter._id, billingCycle: 'monthly', employees: 40 }, admin.account._id)
  const page = await call('GET', `/request-plan/${plans['ai-hiring-hire']._id}`)
  assert.match(page.text, /₦150,000/)
  assert.doesNotMatch(page.text, /id="employees"|id="aiHiring"/)
  await m.subscriptionService.createSubscriptionDirectly({ organizationId: org._id, planId: plans['ai-hiring-hire']._id, billingCycle: 'monthly' }, admin.account._id)
  assert.match((await call('GET', '/subscription')).text, /AI Hiring Hire, 1,500 AI credits a month/)
  assert.match((await call('GET', '/plans')).text, /You have this/)
  assert.match((await call('GET', `/request-plan/${plans['ai-hiring-scale']._id}`)).text, /This replaces AI Hiring Hire\./)
})

test('a new company starts the trial with limits; one on the earlier trial keeps it', options, async () => {
  const old = await m.Plan.create({ name: 'Free Trial', slug: 'free-trial', isTrial: true, trialDays: 7, isPublic: false, limits: {} })
  const org = await organization()
  const trial = await m.subscriptionService.assignDefaultTrialToOrganization(org._id)
  assert.equal(Math.round((trial.endDate - trial.startDate) / 86400000), 7)
  assert.deepEqual([trial.plan.slug, trial.plan.limits.maxMembers, trial.plan.bankFiles], ['free-trial-7', 25, 'preview'])
  const kept = await m.Plan.findById(old._id)
  assert.deepEqual([kept.trialDays, kept.limits.maxMembers, kept.bankFiles], [7, null, 'full'])
})

test('the plan page and request page list every app and the support given', options, async () => {
  const page = await call('GET', '/plans?country=NG', null, null)
  for (const text of ['Time &amp; Attendance', 'Workspace', 'Experience Management', 'Named contact and setup help', 'then ₦150,000 each']) assert.ok(page.text.includes(text) || page.text.includes(text.replace('&amp;', '&#38;')), text)
  const org = await organization({ billingCountry: 'NG' })
  await m.Account.updateOne({ _id: owner.account._id }, { currentOrganization: org._id })
  const group = await call('GET', `/request-plan/${plans.group._id}`)
  assert.match(group.text, /Countries you pay staff in/)
  const starter = await call('GET', `/request-plan/${plans.starter._id}`)
  assert.equal(starter.status, 200)
  assert.doesNotMatch(starter.text, /Countries you pay staff in/)
  assert.equal((await call('GET', '/subscription')).status, 200)
})

test('publishing keeps customers on the plan they have, and is safe to run twice', options, async () => {
  const Shop = mongoose.connection.model('ShopPlan', m.Plan.schema, 'shop_plans')
  await Shop.init()
  await assert.rejects(publishPlans(Shop, { apply: true, log: () => {} }), { code: 'NO_EXCHANGE_RATE' })
  assert.equal(await Shop.countDocuments(), 0)
  const [starter] = await Shop.create([
    { name: 'Starter', slug: 'starter', pricing: { monthly: 200000000, yearly: 2000000000 } },
    { name: 'Partners', slug: 'partners' }, { name: 'Private deal', slug: 'private-deal', isPublic: false }
  ])
  const log = () => {}
  await publishPlans(Shop, { rates, log })
  assert.equal(await Shop.countDocuments({ name: 'Starter', 'pricing.model': 'flat', isPublic: true }), 1, 'a dry run saves nothing')
  assert.equal(await Shop.countDocuments(), 3)

  await publishPlans(Shop, { apply: true, rates, log })
  assert.deepEqual((await Shop.findPublicPlans()).map(plan => plan.name), ['Starter', 'Growth', 'Group', 'AI Hiring Start', 'AI Hiring Hire', 'AI Hiring Scale'])
  const old = await Shop.findById(starter._id)
  assert.deepEqual([old.name, old.slug, old.isActive, old.isPublic, old.isRequestable, old.pricing.monthly], ['Starter (earlier)', 'starter-earlier', true, false, false, 200000000])
  assert.equal((await Shop.findOne({ slug: 'private-deal' })).name, 'Private deal')

  await Shop.updateOne({ slug: 'growth' }, { 'limits.maxCompanies': 4, isPublic: false })
  await publishPlans(Shop, { apply: true, rates, log })
  assert.equal(await Shop.countDocuments(), 9)
  const growth = await Shop.findOne({ slug: 'growth' })
  assert.deepEqual([growth.limits.maxCompanies, growth.isPublic], [4, false])
})

test('the quote matches the request, and private plans have none', options, async () => {
  const quote = await call('GET', '/api/plans/starter/quote?country=NG&staff=40', null, null)
  assert.deepEqual([quote.status, quote.body.quote.amount, quote.body.quote.formattedAmount], [200, 9000000, '₦90,000'])
  assert.equal((await call('GET', '/api/plans/starter/quote?country=NG&staff=900', null, null)).status, 400)
  await m.Plan.updateOne({ slug: 'group' }, { isPublic: false })
  assert.equal((await call('GET', '/api/plans/group/quote?country=NG&staff=40', null, null)).status, 404)
  await m.Plan.updateOne({ slug: 'group' }, { isPublic: true })
})

test('the plans page opens for visitors, with and without a country', options, async () => {
  const visitor = await call('GET', '/plans', null, null)
  assert.equal(visitor.status, 200)
  assert.match(visitor.text, /US\$24</, 'dollars when the country is not known')
  const nigeria = await call('GET', '/plans?country=NG&staff=40', null, null)
  assert.match(nigeria.text, /₦90,000 a month for you/)
  const odd = await call('GET', '/plans?country=%3Cscript%3E&staff=abc', null, null)
  assert.equal(odd.status, 200)
  assert.doesNotMatch(odd.text, /<script>&employees/)
})

test('a chosen plan is kept through sign-in, sign-up and creating an organization', options, async () => {
  const plan = `/request-plan/${plans.starter._id}?country=KE&staff=40`
  const go = async (path, cookie = '') => {
    const response = await realFetch(base + path, { redirect: 'manual', headers: { cookie } })
    return { location: response.headers.get('location'), text: await response.text() }
  }
  const encoded = encodeURIComponent(plan)
  assert.ok((await go('/plans?country=KE&staff=40')).text.includes('href="/request-plan/'))

  // Signed out: sign in, or create an account, and come back.
  const signIn = (await go(plan)).location
  assert.equal(signIn, `/login?return_to=${encoded}`)
  const login = (await go(signIn)).text
  assert.ok(login.includes(`href="/signup?return_to=${encoded}"`))
  assert.match((await go(`/signup?return_to=${encoded}`)).text, /name="return_to" value="\/request-plan\//)
  const signUp = await realFetch(`${base}/signup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'New Person', email: 'new-person@example.test', password: 'test-only-1', confirmPassword: 'test-only-1', return_to: plan }) })
  const verify = signUp.headers.get('location')
  assert.match(verify, /^\/verify-email\//)
  assert.equal(new URL(verify, base).searchParams.get('return_to'), plan)
  assert.ok((await go(verify)).text.includes(`signInUrl = "/login?return_to=${encoded}"`))

  // Signed in without an organization: create one first, then come back.
  const newcomer = await person('newcomer')
  const organizations = (await go(plan, newcomer.cookie)).location
  assert.equal(new URL(organizations, base).searchParams.get('return_to'), plan)
  const page = await call('GET', organizations, null, newcomer)
  assert.match(page.text, /data-next="\/request-plan\/[^"]+" data-open="true"/)
  assert.match((await call('GET', '/organizations?return_to=https://elsewhere.test', null, newcomer)).text, /data-next="\/" data-open="false"/)
  assert.doesNotMatch((await go('/verify-email/x?return_to=https://elsewhere.test')).text, /elsewhere/)
})

test('a company named at sign-up is ready, on its trial, once the email is confirmed', options, async () => {
  const { otpService } = await import('../src/services/otpService.js')
  const join = async (email, fields = {}) => {
    const who = { cookie: '' }
    const keep = response => { for (const cookie of response.headers.getSetCookie()) who.cookie = [who.cookie, cookie.split(';')[0]].filter(Boolean).join('; ') }
    const response = await realFetch(`${base}/signup`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Ada', email, password: 'test-only-1', confirmPassword: 'test-only-1', ...fields }) })
    keep(response)
    const account = await m.Account.findOne({ email })
    const confirm = async (cookie = who.cookie, body = {}) => {
      if (!(await m.Account.findOne({ email })).emailVerified) otpService.storeOTP(account.sub, '123456', 'email_verification')
      const result = await realFetch(`${base}/verify-email`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ accountId: account.sub, code: '123456', ...body }) })
      if (cookie) keep(result)
      return { status: result.status, cookies: result.headers.getSetCookie(), body: await result.json() }
    }
    return { who, account, confirm, location: response.headers.get('location') }
  }
  const owned = account => m.Organization.find({ owner: account._id })

  const ada = await join('ada@example.test', { companyName: ' Ada Foods ', plan: 'growth', staff: '120', countries: '2', country: 'NG' })
  assert.equal((await owned(ada.account)).length, 0, 'nothing before the email is confirmed')
  const wrong = await realFetch(`${base}/verify-email`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: ada.who.cookie }, body: JSON.stringify({ accountId: ada.account.sub, code: '000000' }) })
  assert.equal(wrong.status, 400)
  assert.equal((await owned(ada.account)).length, 0)
  const confirmed = await ada.confirm()
  assert.deepEqual([confirmed.status, confirmed.body.next, confirmed.body.trialWelcome.organizationName], [200, '/', 'Ada Foods'])
  const [organization] = await owned(ada.account)
  const trial = await m.Subscription.findOne({ organization: organization._id }).populate('plan')
  assert.deepEqual([trial.status, trial.plan.isTrial, trial.plan.trialDays], ['active', true, 7])
  const saved = await m.Account.findById(ada.account._id)
  assert.equal(String(saved.currentOrganization), String(organization._id))
  assert.equal(saved.signupOrganization, undefined)

  // Signed in already, and the numbers from the website are filled in.
  const plansPage = await call('GET', '/plans', null, ada.who)
  assert.match(plansPage.text, /You chose this plan/)
  assert.match(plansPage.text, /₦400,000 a month for you/)
  const form = await call('GET', `/request-plan/${plans.group._id}`, null, ada.who)
  assert.match(form.text, /name="employees"[^>]*value="120"/)
  const home = await call('GET', '/', null, ada.who)
  assert.equal(home.status, 200)
  assert.doesNotMatch(home.text, /Plan expiry reminder/, 'no expiry warning on the first day')
  await m.Subscription.updateOne({ _id: trial._id }, { endDate: new Date(Date.now() + 2.5 * 86400000) })
  assert.match((await call('GET', '/', null, ada.who)).text, /Plan expiry reminder/)
  assert.doesNotMatch(home.text, /id="profileCompletionWizard"/, 'an owner is not stopped to fill in a profile')

  // Confirming again neither signs anyone in nor makes a second company.
  const again = await ada.confirm('')
  assert.deepEqual([again.body.next, again.cookies.some(cookie => cookie.startsWith('_session='))], [undefined, false])
  assert.equal((await owned(ada.account)).length, 1)

  // The code typed in another browser confirms the email but does not sign in there.
  const ben = await join('ben@example.test', { companyName: 'Ben Ltd' })
  const elsewhere = await ben.confirm('')
  assert.deepEqual([elsewhere.body.next, elsewhere.cookies.some(cookie => cookie.startsWith('_session='))], ['/login', false])
  assert.equal((await owned(ben.account)).length, 1)

  // No company: no organization, and the home page asks for one. Odd values are dropped.
  const eve = await join('eve@example.test', { plan: '<b>', staff: '-4', country: 'zzz' })
  assert.equal((await eve.confirm(undefined, { return_to: 'https://elsewhere.test' })).body.next, '/')
  assert.equal((await owned(eve.account)).length, 0)
  assert.match((await call('GET', '/', null, eve.who)).text, /Create your organization to start your free trial/)

  // Mistakes keep what was chosen. Invited people are not asked for a company.
  const long = await join('long@example.test', { companyName: 'x'.repeat(101), plan: 'starter', staff: '40' })
  assert.equal(long.location, '/signup?plan=starter&staff=40&error=company_too_long')
  const invited = await (await realFetch(`${base}/signup?return_to=${encodeURIComponent('/invitations/accept/confirm?token=x')}`)).text()
  assert.doesNotMatch(invited, /name="companyName"/)
})

test('staff still fill in their profile first', options, async () => {
  const worker = await person('worker')
  const org = await organization()
  await m.Organization.updateOne({ _id: org._id }, { $push: { members: { account: worker.account._id, role: 'staff', status: 'active' } } })
  await m.Account.updateOne({ _id: worker.account._id }, { currentOrganization: org._id, organizations: [{ organization: org._id, role: 'staff', isActive: true }] })
  assert.match((await call('GET', '/', null, worker)).text, /id="profileCompletionWizard"/)
})

test('dollar prices follow the naira rate; agreed prices and plans without it do not', options, async () => {
  const { refreshPlanPrices } = await import('../src/services/planExchangeRates.js')
  const dollars = async slug => (await m.Plan.findOne({ slug })).pricing.prices.find(price => price.currency === 'USD').perEmployee
  const org = await organization({ billingCountry: 'KE' })
  await request(org, 'starter', { employees: 40 })
  const before = (await m.Plan.findOne({ slug: 'old-flat' })).updatedAt

  nairaRate = 1000
  assert.equal((await refreshPlanPrices()).changed, 6)
  assert.equal(await dollars('starter'), 150)
  assert.equal((await call('GET', '/api/plans/starter/quote?country=KE&staff=40', null, null)).body.quote.amount, 9000)
  assert.equal((await call('GET', '/api/plans/starter/quote?country=NG&staff=40', null, null)).body.quote.amount, 9000000)
  assert.equal((await m.SubscriptionRequest.findOne({ organization: org._id })).priceAtRequest, 7200, 'an agreed price stays')
  assert.deepEqual((await m.Plan.findOne({ slug: 'old-flat' })).updatedAt, before)
  const shown = await call('GET', '/api/plans/exchange-rate', null, null)
  assert.deepEqual([shown.status, shown.body.rate], [200, 1000])
  assert.equal((await refreshPlanPrices()).changed, 0, 'nothing to change twice')

  // No answer, or one that cannot be right: yesterday's prices stay.
  for (const bad of [0, 10, 90000]) {
    nairaRate = bad
    await assert.rejects(refreshPlanPrices())
    assert.equal(await dollars('starter'), 150)
  }
  nairaRate = 1250
  await refreshPlanPrices()
})

test('visitors see the currency of the country they are in, until they choose', options, async () => {
  const visit = async (path, country) => (await realFetch(base + path, { headers: country ? { 'cf-ipcountry': country } : {} })).text()
  assert.match(await visit('/plans', 'NG'), /₦30,000</)
  const abroad = await visit('/plans', 'GB')
  assert.match(abroad, /US\$24</)
  assert.match(await visit('/plans?country=NG', 'GB'), /₦30,000</)
  assert.match(await visit('/plans', 'XX'), /US\$24</)
})

test('administrators open the plan pages and save a price per employee', options, async () => {
  const login = await fetch(`${base}/admin/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'email=admin%40example.test&password=test-only' })
  admin.cookie = login.headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ')
  const page = await call('GET', '/admin/plans', null, admin)
  assert.equal(page.status, 200)
  assert.match(page.text, /plus a price per employee/)
  const assign = await call('GET', '/admin/subscriptions', null, admin)
  assert.equal(assign.status, 200)
  assert.match(assign.text, /Country the company is registered in/)

  const plan = { name: 'From admin', slug: 'from-admin', limits: { maxCompanies: '2' }, pricing: { model: 'per_employee', prices: [{ currency: 'KES', base: 0, perEmployee: 30000, countries: [] }] } }
  const saved = await call('POST', '/api/admin/plans', plan, admin)
  assert.equal(saved.status, 201, saved.text)
  assert.deepEqual([saved.body.plan.pricing.prices[0].currency, saved.body.plan.limits.maxCompanies], ['KES', 2])
  const followed = await call('POST', '/api/admin/plans', { name: 'Follows', slug: 'follows', isPublic: false, pricing: { model: 'per_employee', prices: [{ currency: 'NGN', base: 0, perEmployee: 100000, countries: ['NG'] }, { currency: 'USD', followsCurrency: 'NGN', countries: [] }] } }, admin)
  assert.equal(followed.status, 201, followed.text)
  assert.equal(followed.body.plan.pricing.prices[1].perEmployee, 80)
  const refused = await call('PUT', `/api/admin/plans/${saved.body.plan._id}`, { pricing: { model: 'per_employee', prices: [] } }, admin)
  assert.deepEqual([refused.status, refused.body.error], [400, 'Add at least one price.'])
  const edited = await call('PUT', `/api/admin/plans/${saved.body.plan._id}`, { bankFiles: 'preview' }, admin)
  assert.deepEqual([edited.body.plan.bankFiles, edited.body.plan.pricing.prices.length], ['preview', 1])
})
