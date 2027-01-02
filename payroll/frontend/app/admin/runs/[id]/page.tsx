'use client';

import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AlertTriangle, ArrowLeft, Calculator, RefreshCw, Send, Trash2 } from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import { fieldClass } from '@/components/payTemplates/draft';
import ApprovalPanel from '@/components/payRuns/ApprovalPanel';
import LegacyRunDetail from '@/components/payRuns/LegacyRunDetail';
import RunGrid from '@/components/payRuns/RunGrid';
import RunOutputsPanel from '@/components/payRuns/RunOutputsPanel';
import { usePayRun } from '@/components/payRuns/usePayRun';
import { useUserContext } from '@/lib/hooks';
import { useLeaveGuard } from '@/lib/leaveGuard';
import { formatPayrollMoney } from '@/lib/payrollMoney';
import { STATUS_LABELS, STATUS_TONES } from '@/lib/payRuns';
import { BusyMark } from '@/components/BusyMark';

/** After approval the run has files to download and can be marked paid (phase 5). */
const OUTPUT_STATUSES = ['approved', 'exported', 'paid'];

/**
 * A pay template run (SS-16 phase 4, spec 10 item 3): the grid, run inputs,
 * exclusions, recalculation, submit, the approval levels and, once approved,
 * the bank and remittance files and mark paid (phase 5). Runs created
 * from salary profiles (legal employers) still open the earlier screen.
 */
export default function PayRunPage() {
  const params = useParams<{ id: string }>();
  const controller = usePayRun(params.id);
  const { run, isLoading, loadError, busy, notice, dirty } = controller;
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [submitNote, setSubmitNote] = useState('');
  const { canRunPayroll } = useUserContext();
  // Finance approvers have no payroll history screen: back to their queue.
  const back = canRunPayroll ? { href: '/admin/runs', label: 'Payroll history' } : { href: '/admin/payroll-approvals', label: 'Payroll approvals' };
  useLeaveGuard(dirty, 'You changed run inputs or who is in the run without recalculating. Leave anyway?');

  if (loadError?.code === 'PAY_RUN_LEGACY') return <LegacyRunDetail params={params} />;

  if (isLoading || (!run && !loadError)) {
    return <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading the payroll run</p>;
  }
  if (!run) {
    return (
      <div role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">
        {loadError?.status === 404 ? 'This payroll run does not exist, or it belongs to another organization.' : loadError?.message}
        <div className="mt-2"><Link href={back.href} className="font-medium underline underline-offset-2">Back to {back.label.toLowerCase()}</Link></div>
      </div>
    );
  }

  const { actions, totals } = run;
  const blockedIncluded = run.rows.filter((row) => row.status === 'blocked' && !controller.excluded.includes(row.userId));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await controller.submit(submitNote.trim())) setSubmitNote('');
  }

  return (
    <>
      <div className="mb-6">
        <Link href={back.href} className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {back.label}
        </Link>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">Payroll run <span className="font-mono normal-case">{run.runNumber}</span></p>
            <h1 className="mt-1 text-2xl font-semibold text-zinc-100">{run.period.label}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-400">
              <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_TONES[run.status]}`} data-testid="run-status">{STATUS_LABELS[run.status]}</span>
              {run.company ? <span>{run.company.name}</span> : null}
              <span>{run.templates.map((template) => `${template.name} v${template.version}`).join(', ')}</span>
              <span>· Pay date {new Date(run.period.paymentDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</span>
              {dirty ? <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">Not recalculated</span> : null}
            </p>
          </div>
          {actions.canEdit || actions.canCancel ? (
            <div className="flex flex-wrap gap-2">
              {actions.canCancel ? (
                <button type="button" onClick={() => setConfirmCancel(true)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-red-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                  <Trash2 className="h-4 w-4" aria-hidden="true" /> Cancel run
                </button>
              ) : null}
              {actions.canEdit ? (
                <button
                  type="button"
                  onClick={() => void controller.calculate()}
                  aria-disabled={Boolean(busy)}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-lg px-5 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress aria-disabled:opacity-80 ${
                    run.status === 'draft' || dirty ? 'bg-amber-500 text-zinc-950 hover:bg-amber-400' : 'border border-zinc-600 text-zinc-200 hover:border-zinc-400'
                  }`}
                >
                  {busy === 'calculate' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Calculator className="h-4 w-4" aria-hidden="true" />}
                  {run.status === 'draft' ? 'Calculate' : 'Recalculate'}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <div role="status" aria-live="polite" className={notice?.kind === 'success' ? 'mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200' : 'sr-only'}>
        {notice?.kind === 'success' ? notice.message : ''}
      </div>
      {notice && notice.kind !== 'success' ? (
        <div role="alert" className={`mb-5 rounded-lg border px-4 py-3 text-sm ${notice.kind === 'conflict' ? 'border-amber-500/50 pt-tone-warning bg-amber-950/30 text-amber-100' : 'border-red-500/40 pt-tone-error bg-red-950/30 text-red-100'}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{notice.message}</p>
            {notice.kind === 'conflict' ? (
              <button type="button" onClick={() => void controller.reload()} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-amber-400/60 px-3 font-medium hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reload
              </button>
            ) : null}
          </div>
          {notice.kind === 'blocked' ? (
            <ul className="mt-2 list-disc space-y-0.5 pl-6 text-xs">
              {notice.employees.map((employee) => (
                <li key={employee.userId}><span className="font-medium">{employee.name || employee.userId}</span>: {(employee.blockers || []).map((blocker) => blocker.message).join(' ')}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {run.status === 'draft' ? null : <dl className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {[
          ['Employees', `${totals.included} of ${totals.employees}`, 'run-summary-included'],
          ['Gross', formatPayrollMoney(totals.gross, totals.currency), 'run-summary-gross'],
          ['Tax', formatPayrollMoney(totals.tax, totals.currency), 'run-summary-tax'],
          ['Net pay', formatPayrollMoney(totals.net, totals.currency), 'run-summary-net'],
          ['Employer cost', formatPayrollMoney(totals.employerCost, totals.currency), 'run-summary-cost'],
          ['Blocked', String(totals.blocked), 'run-summary-blocked'],
        ].map(([label, value, testId]) => (
          <div key={label} className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3">
            <dt className="text-xs uppercase tracking-wide text-zinc-400">{label}</dt>
            <dd className={`mt-1 font-mono text-base tabular-nums ${label === 'Blocked' && totals.blocked > 0 ? 'text-red-300' : 'text-zinc-100'}`} data-testid={testId}>{value}</dd>
          </div>
        ))}
      </dl>}

      {OUTPUT_STATUSES.includes(run.status) && (actions.canDownload || actions.canMarkPaid || run.status === 'paid') ? <RunOutputsPanel run={run} /> : null}

      <div className="grid gap-6 2xl:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-labelledby="run-grid-title" className="min-w-0 space-y-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <h2 id="run-grid-title" className="text-base font-semibold text-zinc-100">Employees</h2>
            <p className="text-xs text-zinc-400">Amounts in {totals.currency}. Change is against each employee’s last approved payslip.</p>
          </div>
          <RunGrid run={run} controller={controller} />

          {actions.canSubmit || (actions.canEdit && run.status === 'calculated') ? (
            <form onSubmit={submit} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
              <h2 className="text-base font-semibold text-zinc-100">Send for approval</h2>
              {dirty ? (
                <p className="mt-1 text-sm text-amber-300">Recalculate first: your changes are not in the figures yet.</p>
              ) : blockedIncluded.length > 0 ? (
                <p className="mt-1 text-sm text-red-300">
                  {blockedIncluded.length} {blockedIncluded.length === 1 ? 'employee has' : 'employees have'} a blocking error. Fix it and recalculate, or untick them under “In run” and recalculate.
                </p>
              ) : (
                <p className="mt-1 text-sm text-zinc-400">{totals.included} {totals.included === 1 ? 'employee' : 'employees'}, net {formatPayrollMoney(totals.net, totals.currency)}. Approvers see exactly these figures.</p>
              )}
              <label htmlFor="submit-note" className="mt-3 block text-sm font-medium text-zinc-200">Note for approvers <span className="font-normal text-zinc-400">(optional)</span></label>
              <textarea id="submit-note" value={submitNote} onChange={(event) => setSubmitNote(event.target.value)} rows={2} maxLength={1000} className={`${fieldClass} mt-1.5`} />
              <button
                type="submit"
                aria-disabled={Boolean(busy) || dirty || blockedIncluded.length > 0}
                disabled={dirty || blockedIncluded.length > 0}
                className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-progress"
              >
                {busy === 'submit' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />} Submit for approval
              </button>
            </form>
          ) : null}
        </section>

        <ApprovalPanel run={run} controller={controller} />
      </div>

      <ConfirmDialog
        open={confirmCancel}
        title={`Cancel the ${run.period.label} run?`}
        confirmLabel="Cancel run"
        cancelLabel="Keep it"
        busy={busy === 'cancel'}
        onConfirm={async () => { if (await controller.cancel()) setConfirmCancel(false); }}
        onClose={() => setConfirmCancel(false)}
      >
        Nothing is paid. The month becomes free for a new run with these templates.
      </ConfirmDialog>
    </>
  );
}
