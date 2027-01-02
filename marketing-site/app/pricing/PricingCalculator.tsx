'use client'

import Link from 'next/link'
import { useState } from 'react'
import { idpUrl } from '@/app/site-config'
import RequestDemoLink from '@/components/RequestDemoLink'
import { MAX_COUNTRIES, MAX_EMPLOYEES, aiHiringPlans, creditPacks, creditUses, estimate, formatMoney, inCurrency, plans, pricesIn, type CurrencyCode } from './plans'
import styles from './page.module.css'

const readCount = (value: string, max: number) => {
  const count = Number(value)
  return Number.isInteger(count) && count >= 1 && count <= max ? count : null
}

interface PricingCalculatorProps {
  /** From the visitor's country. They can change it. */
  initialCurrency: CurrencyCode
  nairaPerDollar: number | null
}

export default function PricingCalculator({ initialCurrency, nairaPerDollar }: PricingCalculatorProps) {
  const [registered, setRegistered] = useState<CurrencyCode>(initialCurrency)
  const [employeesText, setEmployeesText] = useState('40')
  const [countriesText, setCountriesText] = useState('1')

  const employees = readCount(employeesText, MAX_EMPLOYEES)
  const countries = readCount(countriesText, MAX_COUNTRIES)
  const currency: CurrencyCode = registered === 'USD' && nairaPerDollar ? 'USD' : 'NGN'
  const results = plans.map((plan) => {
    const price = pricesIn(plan, currency, nairaPerDollar)
    return { plan, price, result: employees && countries ? estimate(plan, price, currency, employees, countries) : null }
  })
  const lowest = results.reduce<(typeof results)[number] | null>((best, item) => {
    if (!item.result?.fits) return best
    return best?.result?.fits && best.result.total <= item.result.total ? best : item
  }, null)

  /** Identity remembers these, so the plan page is filled in after they join. */
  const signupUrl = (planName: string) => {
    const choice = new URLSearchParams({ plan: planName.toLowerCase() })
    if (employees) choice.set('staff', String(employees))
    if (countries) choice.set('countries', String(countries))
    if (registered === 'NGN') choice.set('country', 'NG')
    return idpUrl(`/signup?${choice}`)
  }

  return (
    <>
      <form className={styles.calculator} aria-label="Work out your price" onSubmit={(event) => event.preventDefault()}>
        <div className={styles.field}>
          <label htmlFor="price-employees">Number of employees</label>
          <input
            id="price-employees"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_EMPLOYEES}
            step={1}
            value={employeesText}
            onChange={(event) => setEmployeesText(event.target.value)}
            aria-invalid={employees === null}
            aria-describedby="price-employees-help"
          />
          <p id="price-employees-help">{employees === null ? 'Enter a whole number, 1 or more.' : 'In every company and country.'}</p>
        </div>
        <div className={styles.field}>
          <label htmlFor="price-countries">Countries you operate in</label>
          <input
            id="price-countries"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_COUNTRIES}
            step={1}
            value={countriesText}
            onChange={(event) => setCountriesText(event.target.value)}
            aria-invalid={countries === null}
            aria-describedby="price-countries-help"
          />
          <p id="price-countries-help">{countries === null ? `Enter a whole number from 1 to ${MAX_COUNTRIES}.` : 'Where you pay people.'}</p>
        </div>
        <div className={styles.field}>
          <label htmlFor="price-registered">Where your company is registered</label>
          <select
            id="price-registered"
            value={registered}
            onChange={(event) => setRegistered(event.target.value as CurrencyCode)}
            aria-describedby="price-registered-help"
          >
            <option value="NGN">Nigeria</option>
            <option value="USD">Another country</option>
          </select>
          <p id="price-registered-help">
            {registered === 'NGN'
              ? 'You pay in naira.'
              : currency === 'USD'
                ? 'You pay in US dollars.'
                : 'You pay in US dollars. We cannot show dollar prices right now, so these are in naira.'}
          </p>
        </div>
      </form>

      <p className="sr-only" role="status">
        {lowest?.result?.fits
          ? `${lowest.plan.name} has the lowest price for these numbers: ${formatMoney(lowest.result.total, currency)} a month.`
          : ''}
      </p>

      <ul className={styles.plans}>
        {results.map(({ plan, price, result }) => (
          <li key={plan.name} className={styles.plan} data-lowest={lowest?.plan === plan || undefined}>
            <div className={styles.planName}>
              <h2>{plan.name}</h2>
              {lowest?.plan === plan ? <span>Lowest price for you</span> : null}
            </div>
            <p className={styles.planDescription}>{plan.description}</p>

            <div className={styles.price}>
              <p><strong>{formatMoney(price.base, currency)}</strong> a month</p>
              <p>plus <b>{formatMoney(price.perEmployee, currency)}</b> for each employee</p>
            </div>

            <div className={styles.total}>
              {result?.fits ? (
                <>
                  <h3>You would pay</h3>
                  <p><strong>{formatMoney(result.total, currency)}</strong> a month</p>
                  <small>{result.explanation}</small>
                </>
              ) : (
                <>
                  <p className={styles.noFit}>{result ? 'Not for these numbers' : 'Enter your numbers'}</p>
                  <small>{result ? result.reason : 'Your price will show here.'}</small>
                </>
              )}
            </div>

            <dl className={styles.rates}>
              <div><dt>Employees</dt><dd>{plan.employees === null ? 'No limit' : `Up to ${plan.employees}`}</dd></div>
              <div><dt>Companies</dt><dd>{plan.companies ?? 'No limit'}</dd></div>
              <div>
                <dt>Countries</dt>
                <dd>{plan.countries}{price.extraCountry ? `, then ${formatMoney(price.extraCountry, currency)} each` : ''}</dd>
              </div>
            </dl>
            <p className={styles.apps}>{plan.apps}</p>

            {plan.name === 'Group' ? (
              <RequestDemoLink trackingLabel="pricing-group-demo">Talk to us about Group</RequestDemoLink>
            ) : (
              <Link
                href={signupUrl(plan.name)}
                className="marketing-button marketing-button--primary"
                data-track-cta={`pricing-${plan.name.toLowerCase()}-trial`}
              >
                Start free trial
              </Link>
            )}
          </li>
        ))}
      </ul>

      <section className={styles.hiring} aria-labelledby="ai-hiring-heading">
        <h2 id="ai-hiring-heading">Add AI hiring to any plan</h2>
        <p>Every plan has Recruiter for your jobs and candidates. Add AI credits when you want AI to read CVs, write questions and interview people.</p>
        <ul className={styles.plans}>
          {aiHiringPlans.map((plan) => (
            <li key={plan.name} className={styles.plan}>
              <h3 className={styles.hiringName}>{plan.name}</h3>
              <div className={styles.price}>
                <p><strong>{formatMoney(inCurrency(plan.naira, currency, nairaPerDollar), currency)}</strong> a month</p>
                <p><b>{plan.credits.toLocaleString('en-NG')}</b> AI credits each month</p>
              </div>
            </li>
          ))}
        </ul>
        <div className={styles.credits}>
          <table>
            <caption>What credits are used for</caption>
            <thead><tr><th scope="col">AI does this</th><th scope="col">Credits</th></tr></thead>
            <tbody>{creditUses.map((item) => <tr key={item.use}><th scope="row">{item.use}</th><td>{item.credits}</td></tr>)}</tbody>
          </table>
          <table>
            <caption>Need more? Buy credits that last 12 months</caption>
            <thead><tr><th scope="col">Credits</th><th scope="col">Price</th></tr></thead>
            <tbody>
              {creditPacks.map((pack) => (
                <tr key={pack.credits}>
                  <th scope="row">{pack.credits.toLocaleString('en-NG')}</th>
                  <td>{formatMoney(inCurrency(pack.naira, currency, nairaPerDollar), currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
