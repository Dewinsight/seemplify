import type { Metadata } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { absoluteUrl, idpUrl, siteConfig } from '@/app/site-config'
import MarketingPageShell from '@/components/MarketingPageShell'
import RequestDemoLink, { DemoEmailNote } from '@/components/RequestDemoLink'
import PricingCalculator from './PricingCalculator'
import { getNairaPerDollar } from './exchange-rate'
import { formatMoney, plans, pricesIn } from './plans'
import styles from './page.module.css'

const description = 'See what Seemplify costs for your number of employees and countries. Try every app free for 7 days.'

export const metadata: Metadata = {
  title: 'Pricing',
  description,
  alternates: { canonical: '/pricing' },
  openGraph: {
    title: `Pricing | ${siteConfig.name}`,
    description,
    type: 'website',
    url: absoluteUrl('/pricing'),
    siteName: siteConfig.name,
    images: [siteConfig.ogImage],
  },
}

type Plan = (typeof plans)[number]
interface Row {
  label: string
  trial: string
  value: (plan: Plan) => string
}

function comparisonRows(nairaPerDollar: number | null): Row[] {
  const inBoth = (plan: Plan, part: 'perEmployee' | 'minimum' | 'extraCountry') => {
    const naira = formatMoney(plan.naira[part] ?? 0, 'NGN')
    return nairaPerDollar ? `${naira} or ${formatMoney(pricesIn(plan, 'USD', nairaPerDollar)[part] ?? 0, 'USD')}` : naira
  }
  return [
    { label: 'Price per employee, a month', trial: 'Free', value: (plan) => inBoth(plan, 'perEmployee') },
    { label: 'Plan price from, a month', trial: 'Free for 7 days', value: (plan) => inBoth(plan, 'minimum') },
    { label: 'Employees', trial: 'Up to 25', value: (plan) => (plan.employees === null ? 'No limit' : `Up to ${plan.employees}`) },
    { label: 'Companies', trial: '2', value: (plan) => String(plan.companies ?? 'No limit') },
    { label: 'Countries', trial: '2', value: (plan) => (plan.naira.extraCountry ? `${plan.countries}, then ${inBoth(plan, 'extraCountry')} each a month` : String(plan.countries)) },
    { label: 'Apps', trial: 'Every app', value: (plan) => plan.apps },
    { label: 'One payroll view for group HR', trial: 'Yes', value: (plan) => plan.groupView },
    { label: 'Limit HR access by country', trial: 'Yes', value: (plan) => (plan.countryAccess ? 'Yes' : 'Not needed') },
    { label: 'Payroll bank files', trial: 'Preview only', value: () => 'Yes' },
    { label: 'Support', trial: 'Email', value: (plan) => plan.support },
  ]
}

const questions = [
  {
    question: 'How is my price worked out?',
    answer: 'We multiply your number of employees by the price for each one. If that comes to less than the plan price, you pay the plan price. On Group, each country after the third adds a fixed amount.',
  },
  {
    question: 'Which currency do I pay in?',
    answer: 'Companies registered in Nigeria pay in naira. Everyone else pays in US dollars, at our naira price and the day’s exchange rate. Once you start a plan, your price stays the same until you renew. A group pays in the currency of the company that pays the bill.',
  },
  {
    question: 'What happens when my free trial ends?',
    answer: 'You choose a plan to keep using Seemplify. The trial is free, and we do not ask for a card to start it.',
  },
  {
    question: 'How do I choose a plan?',
    answer: 'Start a free trial, then ask for the plan you want from your Subscription page. We check it with you before it starts.',
  },
]

export default async function PricingPage() {
  const [requestHeaders, nairaPerDollar] = await Promise.all([headers(), getNairaPerDollar()])
  // Cloudflare adds the visitor's country.
  const initialCurrency = requestHeaders.get('cf-ipcountry') === 'NG' ? 'NGN' : 'USD'
  const rows = comparisonRows(nairaPerDollar)

  return (
    <MarketingPageShell>
      <section className={`marketing-container ${styles.intro}`}>
        <h1>Pay for the people you have.</h1>
        <p>Enter your numbers to see what each plan costs. Every plan starts with 7 days free, with every app.</p>
      </section>

      <section className="marketing-container" aria-label="Plans and prices">
        <PricingCalculator initialCurrency={initialCurrency} nairaPerDollar={nairaPerDollar} />
      </section>

      <section className={`marketing-container ${styles.section}`}>
        <h2 id="compare-heading">Compare plans</h2>
        <div className={styles.tableScroll} role="region" aria-labelledby="compare-heading" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <td />
                <th scope="col">Free trial</th>
                {plans.map((plan) => <th key={plan.name} scope="col">{plan.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td>{row.trial}</td>
                  {plans.map((plan) => <td key={plan.name}>{row.value(plan)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`marketing-container ${styles.section} ${styles.questions}`}>
        <h2>Questions about price</h2>
        <dl>
          {questions.map((item) => (
            <div key={item.question}>
              <dt>{item.question}</dt>
              <dd>{item.answer}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="marketing-final-cta">
        <div className="marketing-container marketing-final-cta__inner">
          <div><h2>Try it before you pay.</h2><p>Use every app free for 7 days, or ask us to show you around.</p><DemoEmailNote /></div>
          <div>
            <Link href={idpUrl('/signup')} className="marketing-button marketing-button--primary" data-track-cta="pricing-start-free-trial">
              Start free trial
            </Link>
            <RequestDemoLink trackingLabel="pricing-book-demo">Request a demo</RequestDemoLink>
          </div>
        </div>
      </section>
    </MarketingPageShell>
  )
}
