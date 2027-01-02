'use client';

import { FormEvent, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { AlertTriangle, ArrowRight, Calculator, FileStack, History } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { FREQUENCY_LABELS, listPayTemplates, PayTemplateSummary } from '@/lib/payTemplates';
import { createPayRun, MONTHS, toPayRunError } from '@/lib/payRuns';
import { useUserContext } from '@/lib/hooks';
import { BusyMark } from '@/components/BusyMark';

/**
 * Run payroll (SS-16 phase 4, spec 10 item 3): choose the month and the pay
 * templates, and a draft run is created. Calculating, run inputs and
 * approval happen on the run page. Payroll for salary profiles (legal
 * employers) is still at /admin/run/legacy.
 */

type Problem = { message: string; runId?: string | null; field?: string };

function lastDayOf(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
/** Monday of this week, where a weekly run usually starts. */
function thisMonday() {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return isoDay(today - ((new Date(today).getUTCDay() + 6) % 7) * DAY_MS);
}
const lastDayFrom = (start: string, days: number) => (start ? isoDay(new Date(`${start}T00:00:00Z`).getTime() + (days - 1) * DAY_MS) : '');
const longDate = (day: string) => (day ? new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');

const MIXED_MESSAGE = 'These templates are for different companies, currencies or pay frequencies. Run them separately.';
/** Templates that can share a run: same company, currency and pay frequency. */
const groupKey = (template: PayTemplateSummary) => [template.employerEntityId || '', template.countryCode || 'NG', template.currency, template.payFrequency].join('|');

export default function RunPayrollPage() {
  const router = useRouter();
  // Only HR creates runs (the API refuses everyone else, by the same rule as
  // canRunPayroll). A finance approver reaching this page gets a pointer to
  // their queue, not a form (QA r1); nothing shows until the role is known (N-1).
  const { canManagePayroll, canRunPayroll, isPayrollFinance, isLoading: userLoading } = useUserContext();
  const today = useMemo(() => new Date(), []);
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [paymentDate, setPaymentDate] = useState(() => lastDayOf(today.getFullYear(), today.getMonth() + 1));
  const [paymentTouched, setPaymentTouched] = useState(false);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const problemRef = useRef<HTMLDivElement>(null);

  const { data: templates, error: loadError, isLoading } = useSWR<PayTemplateSummary[]>('pay-templates:active', () => listPayTemplates(false));
  const active = useMemo(() => (templates || []).filter((template) => template.status === 'active'), [templates]);
  // Until the user picks, every template with employees that can share a run with the first one is chosen.
  const staffed = active.filter((template) => (template.employeesAssigned || 0) > 0);
  const selected = chosen ?? staffed.filter((template) => groupKey(template) === groupKey(staffed[0])).map((template) => template.id);
  const picked = active.filter((template) => selected.includes(template.id));
  const mixed = new Set(picked.map(groupKey)).size > 1;
  const payFrequency = picked[0]?.payFrequency || 'monthly';
  const periodDays = payFrequency === 'weekly' ? 7 : payFrequency === 'bi-weekly' ? 14 : 0;
  const [startDate, setStartDate] = useState(thisMonday);
  const endDate = periodDays ? lastDayFrom(startDate, periodDays) : '';
  // Weekly pay is paid on the period's last day unless HR says otherwise.
  const paidOn = periodDays && !paymentTouched ? endDate : paymentDate;

  function changePeriod(nextYear: number, nextMonth: number) {
    setYear(nextYear);
    setMonth(nextMonth);
    if (!paymentTouched) setPaymentDate(lastDayOf(nextYear, nextMonth));
  }

  function toggle(id: string) {
    setChosen((current) => {
      const base = current ?? selected;
      return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (selected.length === 0) {
      setProblem({ message: 'Choose at least one pay template.', field: 'templates' });
      requestAnimationFrame(() => problemRef.current?.focus());
      return;
    }
    if (mixed) {
      setProblem({ message: MIXED_MESSAGE, field: 'templates' });
      requestAnimationFrame(() => problemRef.current?.focus());
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      const run = await createPayRun({
        payFrequency, paymentDate: paidOn, templateIds: selected, ...(periodDays ? { startDate } : { year, month }),
      });
      router.push(`/admin/runs/${run.id}`);
    } catch (error) {
      const failure = toPayRunError(error, 'The run could not be created.');
      setProblem({ message: failure.fieldErrors[0]?.message || failure.message, runId: failure.code === 'PAY_RUN_EXISTS' ? failure.runId : null });
      setBusy(false);
      requestAnimationFrame(() => problemRef.current?.focus());
    }
  }

  const years = [today.getFullYear() - 1, today.getFullYear(), today.getFullYear() + 1];

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">Payroll</p>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-100">Run payroll</h1>
          <p className="mt-1 text-sm text-zinc-400">Pick the pay templates and the pay period. You can check every employee’s pay, add bonuses and one-off deductions, and send it for approval on the next page.</p>
        </div>
        <Link href="/admin/runs" className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <History className="h-4 w-4" aria-hidden="true" /> Payroll history
        </Link>
      </div>

      {problem ? (
        <div ref={problemRef} tabIndex={-1} role="alert" className="mb-5 flex items-start gap-2 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p>
            {problem.message}
            {problem.runId ? <> <Link href={`/admin/runs/${problem.runId}`} className="font-medium underline underline-offset-2">Open that run</Link>.</> : null}
          </p>
        </div>
      ) : null}

      {userLoading ? null : !canRunPayroll ? (
        <p role="status" className="rounded-lg border border-zinc-700 bg-zinc-900/60 px-4 py-3 text-sm text-zinc-200">
          Only HR can start a payroll run.{' '}
          {isPayrollFinance ? <Link href="/admin/payroll-approvals" className="font-medium text-amber-300 underline underline-offset-2">Open Payroll approvals</Link> : null}
        </p>
      ) : (
      <form onSubmit={submit} noValidate className="space-y-6">
        <section aria-labelledby="period-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
          <h2 id="period-title" className="text-base font-semibold text-zinc-100">Pay period</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            {periodDays ? (
              <div className="sm:col-span-2">
                <label htmlFor="run-start" className="text-sm font-medium text-zinc-200">First day of the pay period</label>
                <input id="run-start" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} aria-describedby="run-start-hint" className={`${fieldClass} mt-1.5 min-h-11`} />
                <p id="run-start-hint" className="mt-1 text-xs text-zinc-400">{endDate ? `${payFrequency === 'weekly' ? 'One week' : 'Two weeks'}, ending ${longDate(endDate)}.` : 'Choose a date.'}</p>
              </div>
            ) : <><div>
              <label htmlFor="run-month" className="text-sm font-medium text-zinc-200">Month</label>
              <select id="run-month" value={month} onChange={(event) => changePeriod(year, Number(event.target.value))} className={`${fieldClass} mt-1.5 min-h-11`}>
                {MONTHS.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="run-year" className="text-sm font-medium text-zinc-200">Year</label>
              <select id="run-year" value={year} onChange={(event) => changePeriod(Number(event.target.value), month)} className={`${fieldClass} mt-1.5 min-h-11`}>
                {years.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </div></>}
            <div>
              <label htmlFor="run-payment-date" className="text-sm font-medium text-zinc-200">Payment date</label>
              <input
                id="run-payment-date"
                type="date"
                value={paidOn}
                onChange={(event) => { setPaymentTouched(true); setPaymentDate(event.target.value); }}
                className={`${fieldClass} mt-1.5 min-h-11`}
              />
            </div>
          </div>
        </section>

        <fieldset aria-describedby="templates-hint" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
          <legend className="sr-only">Pay templates</legend>
          <h2 aria-hidden="true" className="text-base font-semibold text-zinc-100">Pay templates</h2>
          <p id="templates-hint" className="mt-1 text-sm text-zinc-400">Everyone assigned to a chosen template is in the run. One run is for one company.</p>
          <div className="mt-4" aria-busy={isLoading}>
            {isLoading ? (
              <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading pay templates</p>
            ) : loadError ? (
              <p role="alert" className="text-sm text-red-300">{toPayRunError(loadError, 'Pay templates could not be loaded.').message}</p>
            ) : active.length === 0 ? (
              <p className="text-sm text-zinc-400">
                No active pay templates. <Link href="/admin/settings/pay-templates" className="font-medium text-amber-300 underline underline-offset-4">Create one</Link>, then assign employees to it.
              </p>
            ) : (
              <ul className="space-y-2">
                {active.map((template) => {
                  const id = `run-template-${template.id}`;
                  const people = template.employeesAssigned || 0;
                  return (
                    <li key={template.id}>
                      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-zinc-800 px-3 py-2 hover:border-zinc-600">
                        <input id={id} type="checkbox" checked={selected.includes(template.id)} onChange={() => toggle(template.id)} className="h-4 w-4 accent-amber-500" />
                        <FileStack className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium text-zinc-100">{template.name}</span>
                          <span className="block text-xs text-zinc-400">{template.company ? `${template.company.name} · ` : ''}{template.currency} · {FREQUENCY_LABELS[template.payFrequency].toLowerCase()} · version {template.version} · {people} {people === 1 ? 'employee' : 'employees'}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {mixed ? <p role="status" className="mt-3 text-sm text-amber-300">{MIXED_MESSAGE}</p> : null}
          </div>
        </fieldset>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          {canManagePayroll ? <Link href="/admin/run/legacy" className="text-sm text-zinc-400 underline underline-offset-4 hover:text-amber-300">Salary-profile payroll (legal employers)</Link> : <span />}
          <button
            type="submit"
            aria-disabled={busy}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress aria-disabled:opacity-80"
          >
            {busy ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Calculator className="h-4 w-4" aria-hidden="true" />}
            {periodDays ? `Create run to ${longDate(endDate) || 'choose dates'}` : `Create ${MONTHS[month - 1]} ${year} run`}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </form>
      )}
    </div>
  );
}
