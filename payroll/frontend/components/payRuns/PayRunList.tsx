'use client';

import Link from 'next/link';
import useSWR from 'swr';
import { ChevronRight } from '@/components/SeemplifyIcons';

import { formatPayrollMoney } from '@/lib/payrollMoney';
import { listPayRuns, PayRunHeader, STATUS_LABELS, STATUS_TONES, toPayRunError } from '@/lib/payRuns';
import { BusyMark } from '@/components/BusyMark';

/**
 * Pay template runs as a list of links: payroll history, and the approvals
 * queue (status filter, "Waiting for you" from the API's awaitingYou).
 */
export default function PayRunList({ status, emptyText, title, titleId }: { status?: string; emptyText: string; title: string; titleId: string }) {
  const { data, error, isLoading, mutate } = useSWR<PayRunHeader[]>(['pay-runs', status || 'all'], () => listPayRuns({ status }), { revalidateOnFocus: true });

  return (
    <section aria-labelledby={titleId} className="space-y-3">
      <h2 id={titleId} className="text-base font-semibold text-zinc-100">{title}</h2>
      {isLoading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading payroll runs</p>
      ) : error ? (
        <div role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">
          {toPayRunError(error, 'Payroll runs could not be loaded.').message}{' '}
          <button type="button" onClick={() => void mutate()} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      ) : !data || data.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-700 px-4 py-6 text-sm text-zinc-400">{emptyText}</p>
      ) : (
        <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
          {data.map((run) => {
            const current = run.approval && run.approval.currentLevel !== null ? run.approval.levels[run.approval.currentLevel] : null;
            return (
              <li key={run.id}>
                <Link
                  href={`/admin/runs/${run.id}`}
                  data-testid={`pay-run-link-${run.id}`}
                  className="group flex min-h-16 items-center gap-4 px-4 py-3 hover:bg-zinc-800/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400 sm:px-5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-zinc-100">{run.period.label}</span>
                      <span className="font-mono text-xs text-zinc-400">{run.runNumber}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_TONES[run.status]}`}>{STATUS_LABELS[run.status]}</span>
                      {run.awaitingYou ? <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-semibold text-zinc-950">Waiting for you</span> : null}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-zinc-400">
                      {run.company ? `${run.company.name} · ` : ''}{run.templates.map((template) => template.name).join(', ')}
                      {current ? ` · ${current.name} (${current.roleLabels.join(' or ')})` : ''}
                    </span>
                  </span>
                  <span className="hidden text-right sm:block">
                    <span className="block font-mono text-sm tabular-nums text-zinc-100">{formatPayrollMoney(run.totals.net, run.totals.currency)}</span>
                    <span className="block text-xs text-zinc-400">net · {run.totals.included} {run.totals.included === 1 ? 'employee' : 'employees'}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500 group-hover:text-amber-300" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
