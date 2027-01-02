'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ArrowLeft, ChevronLeft, ChevronRight, Globe } from '@/components/SeemplifyIcons';

import { BusyMark } from '@/components/BusyMark';
import { fieldClass } from '@/components/payTemplates/draft';
import { useUserContext } from '@/lib/hooks';
import { formatPayrollMoney } from '@/lib/payrollMoney';
import { getGroupOverview, GroupCompany, GroupFigures, GroupStage, toPayRunError } from '@/lib/payGroup';
import { MONTHS, STATUS_LABELS } from '@/lib/payRuns';
import { countryName } from '@/lib/payTemplates';

const STAGE_LABELS: Record<GroupStage, string> = {
  not_started: 'Not started', in_progress: 'In progress', waiting_approval: 'Waiting for approval', approved: 'Approved', paid: 'Paid',
};
const STAGE_TONES: Record<GroupStage, string> = {
  not_started: 'text-zinc-400', in_progress: 'text-amber-300', waiting_approval: 'text-amber-300', approved: 'text-emerald-300', paid: 'text-emerald-300',
};
const FIGURES: Array<[keyof GroupFigures, string]> = [['gross', 'Gross'], ['tax', 'Tax'], ['net', 'Net pay'], ['employerCost', 'Employer cost']];

const people = (count: number) => `${count} ${count === 1 ? 'employee' : 'employees'}`;
const list = new Intl.ListFormat('en', { type: 'conjunction' });
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const linkClass = 'font-medium text-amber-300 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400';
const iconButton = 'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-zinc-600 text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400';

function CompanyRow({ company }: { company: GroupCompany }) {
  return (
    <tr className="grid grid-cols-2 gap-x-4 gap-y-2 bg-zinc-950 p-4 lg:table-row">
      <th scope="row" className="col-span-2 text-left font-normal lg:table-cell lg:px-4 lg:py-3">
        <span className="block break-words font-medium text-zinc-100">{company.companyName || 'No company chosen'}</span>
        <span className="block text-xs text-zinc-400">{people(company.employees)} · {company.currency}</span>
      </th>
      <td className="col-span-2 lg:table-cell lg:px-4 lg:py-3">
        <span className={`block text-sm font-medium ${STAGE_TONES[company.stage]}`}>{STAGE_LABELS[company.stage]}</span>
        {company.runs.map((run) => (
          <Link key={run.id} href={`/admin/runs/${run.id}`} className={`${linkClass} mr-3 inline-flex min-h-10 items-center text-xs lg:min-h-8`}>
            {run.runNumber}{company.runs.length > 1 ? `: ${run.label}, ${STATUS_LABELS[run.status].toLowerCase()}` : ''}
          </Link>
        ))}
      </td>
      {FIGURES.map(([key, label]) => (
        <td key={key} className="lg:table-cell lg:px-4 lg:py-3 lg:text-right">
          <span className="block text-xs text-zinc-400 lg:hidden">{label}</span>
          {company.totals
            ? <span className="whitespace-nowrap font-mono text-sm tabular-nums text-zinc-100">{formatPayrollMoney(company.totals[key], company.currency)}</span>
            : <span className="text-zinc-400"><span aria-hidden="true">–</span><span className="sr-only">Not calculated</span></span>}
        </td>
      ))}
    </tr>
  );
}

/** Every country and company for one month. HR of some countries sees theirs. */
export default function PayrollByCountryPage() {
  const today = new Date();
  const [period, setPeriod] = useState({ year: today.getFullYear(), month: today.getMonth() + 1 });
  const { canManagePayroll, canRunPayroll } = useUserContext();
  const { data, error, isLoading, mutate } = useSWR(['pay-group', period.year, period.month], () => getGroupOverview(period), { keepPreviousData: true, dedupingInterval: 0 });
  const stale = Boolean(data) && (data?.period.year !== period.year || data?.period.month !== period.month);
  const move = (months: number) => setPeriod(({ year, month }) => {
    const index = year * 12 + month - 1 + months;
    return { year: Math.floor(index / 12), month: (index % 12) + 1 };
  });
  const years = Array.from({ length: 7 }, (_, index) => today.getFullYear() + 1 - index);
  if (!years.includes(period.year)) years.push(period.year);
  const calculated = data?.countries.some((country) => country.companies.some((company) => company.totals));

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <Link href="/dashboard" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Dashboard
          </Link>
          <h1 className="text-2xl font-semibold text-zinc-100">Payroll by country</h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-400">
            {data?.limitedTo
              ? `Your companies in ${list.format(data.limitedTo.map((code) => countryName(code)))}, and how far along each payroll is.`
              : 'Every company you pay from, and how far along each payroll is. Open a run to check it or get its bank file.'}
          </p>
        </div>
        <div role="group" aria-label="Month to show" className="flex items-end gap-2">
          <button type="button" onClick={() => move(-1)} aria-label="Previous month" className={iconButton}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
          <div>
            <label htmlFor="group-month" className="sr-only">Month</label>
            <select id="group-month" value={period.month} onChange={(event) => setPeriod((current) => ({ ...current, month: Number(event.target.value) }))} className={`${fieldClass} min-h-11`}>
              {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="group-year" className="sr-only">Year</label>
            <select id="group-year" value={period.year} onChange={(event) => setPeriod((current) => ({ ...current, year: Number(event.target.value) }))} className={`${fieldClass} min-h-11`}>
              {years.map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </div>
          <button type="button" onClick={() => move(1)} aria-label="Next month" className={iconButton}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="mb-5 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">
          {toPayRunError(error, 'Payroll by country could not be loaded.').message}{' '}
          <button type="button" onClick={() => void mutate()} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      ) : null}
      {isLoading || stale ? <p role="status" className="mb-4 flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading {MONTHS[period.month - 1]} {period.year}</p> : null}

      {data && !stale && !error ? (data.countries.length === 0 ? (
        <section className="rounded-xl border border-dashed border-zinc-700 bg-zinc-900/40 px-6 py-12 text-center">
          <Globe className="mx-auto h-8 w-8 text-zinc-400" aria-hidden="true" />
          <h2 className="mt-3 text-base font-semibold text-zinc-100">No companies yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-zinc-400">Each company you add shows here with its country, its staff and its payroll for the month.</p>
          {canRunPayroll ? <Link href="/admin/settings/companies" className="mt-5 inline-flex min-h-11 items-center rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">Add a company</Link> : null}
        </section>
      ) : (
        <>
          <section aria-labelledby="group-total-title" className="mb-6 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
            <h2 id="group-total-title" className="text-base font-semibold text-zinc-100">Total for {data.period.label}</h2>
            <p className="mt-0.5 text-sm text-zinc-400">
              {people(data.group.employees)} in {data.countries.length} {data.countries.length === 1 ? 'country' : 'countries'}.
              {!calculated ? ' No payroll is calculated for this month yet.' : data.group.totals && data.group.converted ? ` Shown in ${data.group.currency} at the exchange rates for ${longDay(data.group.rateDate)}.` : ''}
            </p>
            {data.group.totals ? (
              <dl className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
                {FIGURES.map(([key, label]) => (
                  <div key={key}>
                    <dt className="text-sm text-zinc-400">{label}</dt>
                    <dd data-testid={`group-${key}`} className="mt-0.5 break-words font-mono text-base font-semibold sm:text-lg tabular-nums text-zinc-100">{formatPayrollMoney(data.group.totals?.[key], data.group.currency)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {data.group.missingRates.length > 0 ? (
              <p role="note" className="mt-4 rounded-lg border border-amber-500/40 pt-tone-warning bg-amber-950/30 px-4 py-3 text-sm text-amber-100">
                {data.group.totals ? 'This total leaves out pay in' : 'There is no total yet for pay in'} {list.format(data.group.missingRates)}: there is no exchange rate to {data.group.currency}.{' '}
                {canManagePayroll ? <Link href="/admin/currencies" className="font-medium underline underline-offset-2">Add the rate</Link> : 'Ask HR for the whole group to add it under Currencies.'}
              </p>
            ) : null}
          </section>

          <div className="overflow-x-auto rounded-xl border border-zinc-800">
            <table className="block w-full text-left text-sm lg:table">
              <caption className="sr-only">Payroll for {data.period.label} by country and company</caption>
              <thead className="hidden bg-zinc-900 text-zinc-400 lg:table-header-group">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Company</th>
                  <th scope="col" className="px-4 py-3 font-medium">Payroll</th>
                  {FIGURES.map(([key, label]) => <th key={key} scope="col" className="px-4 py-3 text-right font-medium">{label}</th>)}
                </tr>
              </thead>
              {data.countries.map((country) => (
                <tbody key={country.countryCode || 'none'} className="block divide-y divide-zinc-800 border-t border-zinc-800 first:border-t-0 lg:table-row-group">
                  <tr className="block bg-zinc-900/60 lg:table-row">
                    <th scope="rowgroup" colSpan={6} className="block px-4 py-2.5 text-left text-sm font-semibold text-zinc-100 lg:table-cell">
                      {country.countryCode ? countryName(country.countryCode) : 'No country chosen'}
                      <span className="ml-2 font-normal text-zinc-400">{people(country.employees)}</span>
                    </th>
                  </tr>
                  {country.companies.map((company) => <CompanyRow key={`${company.companyId}-${company.currency}`} company={company} />)}
                </tbody>
              ))}
            </table>
          </div>

          {data.withoutTemplate > 0 ? (
            <p className="mt-4 text-sm text-zinc-400">
              {people(data.withoutTemplate)} {data.withoutTemplate === 1 ? 'has' : 'have'} no pay template, so no payroll here includes them.{' '}
              {canRunPayroll ? <Link href="/admin/staff-pay?show=unassigned" className={linkClass}>See who</Link> : null}
            </p>
          ) : null}
          {data.salaryProfileRuns > 0 ? (
            <p className="mt-2 text-sm text-zinc-400">
              {data.salaryProfileRuns} salary-profile {data.salaryProfileRuns === 1 ? 'run' : 'runs'} this month {data.salaryProfileRuns === 1 ? 'is' : 'are'} not in these totals. <Link href="/admin/runs" className={linkClass}>Payroll history</Link>
            </p>
          ) : null}
        </>
      )) : null}
    </div>
  );
}
