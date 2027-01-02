/**
 * Puts the plans in src/config/standardPlans.js on sale.
 *
 *   node scripts/publish-plans.mjs            what it would do; saves nothing
 *   node scripts/publish-plans.mjs --apply    do it, on a database on this computer
 *   node scripts/publish-plans.mjs --apply --live    do it on any other database
 *
 * Plans on sale today are taken off the plans page and kept, so organizations
 * on them keep their apps, limits, price and end date. One whose name a new
 * plan needs is renamed. A new plan that is already there is left alone, so
 * running this again never undoes a change made on the admin plans page.
 */
import { pathToFileURL } from 'node:url'
import { STANDARD_PLANS } from '../src/config/standardPlans.js'
import { formatMoney } from '../src/utils/planPricing.js'
import { applyExchangeRates } from '../src/services/planExchangeRates.js'

/** True only for a database on this computer. Anything unclear is not. */
export function isLocalDatabase(uri) {
  const hosts = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(String(uri || ''))?.[1]
  return Boolean(hosts) && hosts.split(',').every(host => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host))
}

const isStandard = plan => plan.pricing?.model === 'per_employee' && STANDARD_PLANS.some(standard => standard.slug === plan.slug)

export async function publishPlans(Plan, { apply = false, rates, log = console.log } = {}) {
  // Worked out first, so a missing exchange rate stops this before anything is saved.
  const standards = STANDARD_PLANS.map(plan => ({ ...plan, pricing: { ...plan.pricing, prices: applyExchangeRates(plan.pricing.prices, rates) } }))
  const existing = await Plan.find()
  const published = new Set(existing.filter(isStandard).map(plan => plan.slug))
  const taken = new Set(existing.flatMap(plan => [plan.name, plan.slug]))

  // First make room: names and slugs are unique.
  for (const plan of existing) {
    if (isStandard(plan)) continue
    const clashes = STANDARD_PLANS.some(standard => standard.slug === plan.slug || standard.name === plan.name)
    if (!clashes && !(plan.isPublic && plan.isActive)) continue
    const before = plan.name
    if (clashes) {
      let number = 1
      const suffix = () => (number === 1 ? '' : ` ${number}`)
      while (taken.has(`${before} (earlier${suffix()})`) || taken.has(`${plan.slug}-earlier${suffix().replace(' ', '-')}`)) number += 1
      plan.name = `${before} (earlier${suffix()})`
      plan.slug = `${plan.slug}-earlier${suffix().replace(' ', '-')}`
    }
    plan.isPublic = false
    plan.isRequestable = false
    log(`Take "${before}" off the plans page${clashes ? ` and rename it "${plan.name}"` : ''}. Organizations on it keep it.`)
    if (apply) await plan.save()
  }

  for (const standard of standards) {
    if (published.has(standard.slug)) {
      log(`"${standard.name}" is already there. Not changed.`)
      continue
    }
    log(`Put "${standard.name}" on sale: ${standard.pricing.prices.map(price => `${formatMoney(price.perEmployee, price.currency)} per employee, from ${formatMoney(price.minimum, price.currency)}`).join(' or ')}.`)
    if (apply) await new Plan({ ...standard, isActive: true, isPublic: true, isRequestable: true, isTrial: false }).save()
  }
  log(apply ? 'Done.' : 'Nothing was saved. Add --apply to save.')
}

async function main() {
  const apply = process.argv.includes('--apply')
  await import('dotenv/config')
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI
  if (!uri) throw new Error('MONGO_URI is not set.')
  if (apply && !isLocalDatabase(uri) && !process.argv.includes('--live')) {
    throw new Error('This is not a database on this computer. Add --live if you mean it.')
  }
  const { default: mongoose } = await import('mongoose')
  const { default: Plan } = await import('../src/models/Plan.js')
  await mongoose.connect(uri)
  try {
    const { refreshPlanPrices, fetchExchangeRates } = await import('../src/services/planExchangeRates.js')
    const rates = apply ? (await refreshPlanPrices()).table : await fetchExchangeRates()
    await publishPlans(Plan, { apply, rates })
  } finally {
    await mongoose.disconnect()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
