'use client';

import { ReactNode, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowLeft, CheckCircle2, RefreshCw, ShieldAlert } from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import {
  BlockerList, card, DryRunReportView, formatWhen, HistoryList, ReconciliationView,
} from '@/components/payrollEngine/MigrationPanels';
import { usePayrollMigration } from '@/components/payrollEngine/usePayrollMigration';
import { MIGRATION_STATUS_LABELS, MigrationStep } from '@/lib/payrollEngine';
import { BusyMark } from '@/components/BusyMark';

/**
 * Move to Pay templates (SS-16 phase 6, build spec 11): the organisation
 * owner previews the migration (dry run), applies it, reconciles it against
 * the last locked legacy run to the kobo, and then switches payroll to Pay
 * templates. The switch is one-way; until then the migration can be undone.
 *
 * Who may act comes from the API (status.actor.canManage: the owner, per
 * Seemplify Identity); HR sees the same page read-only.
 */

const buttonBase = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50';
// Disabled: the neutral look, not a faded amber that still reads as "go" (QA ph6 N3).
const primaryButton = `${buttonBase} bg-amber-500 font-semibold text-zinc-950 hover:bg-amber-400 disabled:border disabled:border-zinc-700 disabled:bg-zinc-900 disabled:font-medium disabled:text-zinc-400 disabled:opacity-100 disabled:hover:bg-zinc-900`;
const secondaryButton = `${buttonBase} border border-zinc-600 text-zinc-200 hover:border-zinc-400 hover:text-zinc-100`;
const dangerButton = `${buttonBase} border border-red-500/40 text-red-200 hover:border-red-400 hover:text-red-100`;

type StepState = 'done' | 'current' | 'waiting' | 'problem';

function Step({ number, title, state, children, action }: { number: number; title: string; state: StepState; children: ReactNode; action?: ReactNode }) {
  const tone = {
    done: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    current: 'border-amber-500/60 bg-amber-500/10 text-amber-300',
    waiting: 'border-zinc-700 bg-zinc-900 text-zinc-400',
    problem: 'border-red-500/50 bg-red-500/10 text-red-300',
  }[state];
  const stateLabel = { done: 'Done', current: 'Next', waiting: 'Not yet', problem: 'Needs attention' }[state];
  return (
    <li className={`${card} flex flex-col gap-3 sm:flex-row sm:items-start`}>
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border font-mono text-sm ${tone}`} aria-hidden="true">
        {state === 'done' ? <CheckCircle2 className="h-4 w-4" /> : number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-semibold text-zinc-100">{title} <span className="sr-only">({stateLabel})</span></h3>
        <div className="mt-1 text-sm text-zinc-400">{children}</div>
      </div>
      {action ? <div className="flex shrink-0 flex-wrap gap-2 sm:justify-end">{action}</div> : null}
    </li>
  );
}

const BUSY_LABEL: Record<MigrationStep, string> = {
  'dry-run': 'Running dry run…', apply: 'Applying…', reconcile: 'Reconciling…', abort: 'Undoing…', switch: 'Switching…',
};

export default function PayrollEnginePage() {
  const migration = usePayrollMigration();
  const { status, loadError, isLoading, busy, notice } = migration;
  const [confirm, setConfirm] = useState<'switch' | 'abort' | null>(null);
  const [unreconciledConfirmed, setUnreconciledConfirmed] = useState(false);

  if (isLoading) {
    return (
      <div className="flex min-h-[360px] items-center justify-center" aria-label="Loading the migration status">
        <BusyMark className="h-7 w-7 text-amber-500" aria-hidden="true" />
      </div>
    );
  }

  if (loadError || !status) {
    const forbidden = loadError?.status === 403;
    return (
      <div className="mx-auto w-full max-w-3xl">
        <div role="alert" className={`${card} flex items-start gap-3`}>
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-400" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-zinc-100">{forbidden ? 'Only HR administrators can open this page' : 'The migration status could not be loaded'}</h1>
            <p className="mt-1 text-sm text-zinc-400">{loadError?.message}</p>
            {!forbidden ? <button type="button" className={`${secondaryButton} mt-3`} onClick={() => migration.reload()}><RefreshCw className="h-4 w-4" aria-hidden="true" />Try again</button> : null}
          </div>
        </div>
      </div>
    );
  }

  const m = status.migration;
  const canManage = status.actor.canManage;
  const onTemplates = status.engine === 'templates';
  const applied = ['applied', 'reconciled', 'mismatch'].includes(m.status);
  // The dry run saves nothing (its report lives on this page), so after a reload
  // the owner runs it again before a first apply.
  const report = migration.report;
  const dryRunDone = Boolean(report) || applied;
  const disabled = Boolean(busy) || Boolean(status.stepRunning);
  const blockers = status.checks.blockers;
  const confirmation = status.confirmation;
  const openSwitch = () => { setUnreconciledConfirmed(false); setConfirm('switch'); };
  const stepButton = (step: MigrationStep, label: string, onClick: () => void, className = secondaryButton, extraDisabled = false) => (
    <button type="button" className={className} onClick={onClick} disabled={!canManage || disabled || extraDisabled} aria-busy={busy === step}>
      {busy === step ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : null}
      {busy === step ? BUSY_LABEL[step] : label}
    </button>
  );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 text-zinc-200">
      <div>
        <Link href="/admin/settings/pay-templates" className="mb-2 inline-flex min-h-11 items-center gap-1 text-sm text-zinc-400 transition-colors hover:text-amber-400">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />Pay templates
        </Link>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-zinc-100 sm:text-3xl">Move to Pay templates</h1>
            <p className="mt-1 max-w-2xl text-sm text-zinc-400">
              Turn your salary profiles and tax rules into pay templates, check the result against your last paid legacy run to the kobo, then switch payroll over.
              Past legacy runs and payslips are never changed.
            </p>
          </div>
          <p className="shrink-0 text-sm">
            <span className="text-zinc-400">Engine: </span>
            <span data-testid="engine-badge" className={`rounded-md border px-2 py-1 font-medium ${onTemplates ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200' : 'border-zinc-700 bg-zinc-900 text-zinc-200'}`}>
              {onTemplates ? 'Pay templates' : 'Legacy'}
            </span>
          </p>
        </div>
      </div>

      {notice ? (
        <div role={notice.kind === 'success' ? 'status' : 'alert'} className={`${card} ${notice.kind === 'success' ? 'border-emerald-500/30' : 'border-red-500/40'}`}>
          <p className={`flex items-start gap-2 text-sm font-medium ${notice.kind === 'success' ? 'text-emerald-200' : 'text-red-200'}`}>
            {notice.kind === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
            <span className="min-w-0 break-words">{notice.message}</span>
          </p>
          {notice.kind === 'blocked' ? <BlockerList blockers={notice.blockers} /> : null}
        </div>
      ) : null}

      {onTemplates ? (
        <section className={`${card} border-emerald-500/30`} aria-labelledby="switched-title">
          <h2 id="switched-title" className="flex items-center gap-2 text-base font-semibold text-emerald-200">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />Payroll runs on Pay templates
          </h2>
          <p className="mt-1 text-sm text-zinc-400">
            {status.switchedAt ? `Switched ${formatWhen(status.switchedAt)}${status.switchedByName ? ` by ${status.switchedByName}` : ''}. ` : ''}
            New pay runs are made in <Link href="/admin/runs" className="text-amber-300 underline underline-offset-2">Payroll runs</Link>. Legacy runs and payslips stay readable.
          </p>
        </section>
      ) : (
        <>
          {!canManage ? (
            <p role="note" className={`${card} text-sm text-zinc-300`}>
              Only the organisation owner can run these steps. You can follow progress here.
            </p>
          ) : null}
          {status.stepRunning ? (
            <p role="status" className={`${card} flex items-center gap-2 text-sm text-amber-200`}>
              <BusyMark className="h-4 w-4" aria-hidden="true" />A step ({status.stepRunning}) is running. Reload in a moment.
            </p>
          ) : null}

          <ol className="space-y-3" aria-label="Migration steps">
            <Step number={1} title="Dry run" state={dryRunDone ? 'done' : 'current'}
              action={stepButton('dry-run', dryRunDone ? 'Run again' : 'Run dry run', migration.dryRun, dryRunDone ? secondaryButton : primaryButton)}>
              Shows the templates and employee setups the migration would make, and checks them against your last legacy run. Saves nothing: the report appears on this page only.
            </Step>
            <Step number={2} title="Apply" state={applied ? (m.lastApply && m.lastApply.remaining > 0 ? 'current' : 'done') : dryRunDone ? 'current' : 'waiting'}
              action={stepButton('apply', applied ? 'Apply again' : 'Apply', migration.apply, applied ? secondaryButton : primaryButton, !dryRunDone && !applied)}>
              Makes the templates and moves employees onto them ({m.assignedCount} moved so far). Legacy payroll keeps working until you switch. Safe to run again.
              {m.lastApply && m.lastApply.remaining > 0 ? <span className="mt-1 block text-amber-200">{m.lastApply.remaining} employees are still to move: apply again.</span> : null}
              {m.lastApply && m.lastApply.cannotAssignCount > 0 ? <span className="mt-1 block text-amber-200">{m.lastApply.cannotAssignCount} employees could not be moved. Fix their setup in Pay setup.</span> : null}
            </Step>
            <Step number={3} title="Reconcile" state={m.status === 'reconciled' ? 'done' : m.status === 'mismatch' ? 'problem' : applied ? 'current' : 'waiting'}
              action={stepButton('reconcile', m.reconciliation ? 'Reconcile again' : 'Reconcile', migration.reconcile, m.status === 'applied' ? primaryButton : secondaryButton, !applied)}>
              Runs each template on the stored setup of every moved employee and compares net pay, PAYE and employer cost with their last locked legacy payslip, to the kobo. Every difference is listed. Reconcile again after any change in Pay setup.
            </Step>
            <Step number={4} title="Switch payroll to Pay templates" state={status.canSwitch ? 'current' : 'waiting'}
              action={stepButton('switch', 'Switch…', openSwitch, primaryButton, !status.canSwitch)}>
              One-way. After the switch, new payroll is run only from Pay templates; the legacy run screens stop making runs.
              <BlockerList blockers={blockers} />
              {status.canSwitch && confirmation.required && confirmation.message ? (
                <span className="mt-2 block break-words text-amber-200">{confirmation.message}</span>
              ) : null}
            </Step>
          </ol>

          {applied && canManage ? (
            <div className="flex flex-col gap-2 rounded-xl border border-zinc-800 p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm text-zinc-400">Not ready? Undo takes employees off the migrated templates and removes the templates. Legacy pay runs are calculated from the salary profiles as before, with or without the migration.</p>
              {stepButton('abort', 'Undo migration…', () => setConfirm('abort'), dangerButton)}
            </div>
          ) : null}
        </>
      )}

      <p className="text-xs text-zinc-400">Migration status: {MIGRATION_STATUS_LABELS[m.status]}{m.attempt > 1 ? ` (attempt ${m.attempt})` : ''}.</p>

      {m.reconciliation ? <ReconciliationView reconciliation={m.reconciliation} /> : null}
      {report && !onTemplates && !applied ? <DryRunReportView report={report} /> : null}
      {report && !m.reconciliation && !onTemplates && !applied ? <ReconciliationView reconciliation={report.reconciliation} title="Reconciliation preview" /> : null}
      <HistoryList history={status.history} />

      <ConfirmDialog
        open={confirm === 'switch'}
        title="Switch payroll to Pay templates?"
        confirmLabel="Switch payroll"
        cancelLabel="Not yet"
        tone="neutral"
        busy={busy === 'switch'}
        confirmDisabled={confirmation.required && !unreconciledConfirmed}
        onClose={() => setConfirm(null)}
        onConfirm={async () => { await migration.switchToTemplates(confirmation.required && unreconciledConfirmed); setConfirm(null); }}
      >
        <p>This cannot be undone. From now on payroll is run from Pay templates only, and the legacy run screens will not start new runs.</p>
        <p className="mt-2">
          {m.reconciliation && !m.reconciliation.noHistory
            ? `The reconciliation checked ${m.reconciliation.checked} of ${m.reconciliation.employees} employees, and ${m.reconciliation.matched} match to the kobo. `
            : ''}
          Past legacy runs and payslips stay as they are.
        </p>
        {confirmation.required ? (
          <label className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-amber-100">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0 accent-amber-500"
              checked={unreconciledConfirmed}
              onChange={(event) => setUnreconciledConfirmed(event.target.checked)}
              data-testid="confirm-unreconciled"
            />
            <span className="min-w-0 break-words">
              <span className="block">{confirmation.message || 'Some pay could not be checked against a legacy payslip.'}</span>
              <span className="mt-1 block font-medium">I have checked the pay that could not be reconciled.</span>
            </span>
          </label>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'abort'}
        title="Undo the migration?"
        confirmLabel="Undo migration"
        cancelLabel="Keep it"
        busy={busy === 'abort'}
        onClose={() => setConfirm(null)}
        onConfirm={async () => { await migration.abort(); setConfirm(null); }}
      >
        <p>{m.assignedCount} employees come off the migrated templates, and templates no payslip used are deleted. Employees HR moved to another template stay where they are. You can run the migration again afterwards.</p>
      </ConfirmDialog>
    </div>
  );
}
