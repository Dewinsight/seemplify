'use client';

import { AlertTriangle, CheckCircle2, CircleSlash, XCircle } from '@/components/SeemplifyIcons';

import {
  Blocker, DryRunReport, HISTORY_LABELS, HistoryEntry, InFlight, Reconciliation,
} from '@/lib/payrollEngine';

/**
 * The read-only parts of the "Move to Pay templates" page (SS-16 phase 6):
 * the dry-run report, the reconciliation, what blocks the switch, and the
 * history. Prop-driven, no API calls. Amounts are the server's exact strings,
 * grouped for reading and never added up here.
 */

export const card = 'min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "775500.00" -> "775,500.00", "-0.01" stays "-0.01". Display only. */
export function grouped(value?: string | null) {
  if (value === undefined || value === null || value === '') return '—';
  const [whole, fraction] = String(value).split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = whole.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${digits}${fraction !== undefined ? `.${fraction}` : ''}`;
}

export const periodLabel = (period?: { year: number; month: number } | null) => (period ? `${MONTHS[period.month - 1]} ${period.year}` : 'none');

export function formatWhen(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function BlockerList({ blockers }: { blockers: Blocker[] }) {
  if (blockers.length === 0) return null;
  return (
    <ul className="mt-3 space-y-2" aria-label="What blocks the switch">
      {blockers.map((blocker, index) => (
        <li key={`${blocker.code}-${index}`} className="flex items-start gap-2 text-sm text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="min-w-0 break-words">{blocker.message}</span>
        </li>
      ))}
    </ul>
  );
}

function Stat({ label, value, tone = 'neutral' }: { label: string; value: number | string; tone?: 'neutral' | 'warn' | 'good' }) {
  const color = tone === 'warn' ? 'text-amber-300' : tone === 'good' ? 'text-emerald-300' : 'text-zinc-100';
  return (
    <div className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2.5">
      <dt className="text-xs uppercase tracking-wide text-zinc-400">{label}</dt>
      <dd className={`mt-0.5 font-mono text-lg tabular-nums ${color}`}>{value}</dd>
    </div>
  );
}

export function InFlightList({ inFlight }: { inFlight: InFlight }) {
  const total = inFlight.runs.length + inFlight.cycles.length;
  if (total === 0) return null;
  return (
    <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
      <p className="font-medium text-amber-100">Unfinished legacy payroll ({total}). Finalize or retract it before switching.</p>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-amber-100/80">
        {inFlight.runs.map((run, index) => <li key={`run-${index}`} className="min-w-0 break-words">Run {run.runNumber || run.runId}: {periodLabel(run.period)}, {run.status.replaceAll('_', ' ')}</li>)}
        {inFlight.cycles.map((cycle, index) => <li key={`cycle-${index}`} className="min-w-0 break-words">Cycle {cycle.cycleId}: {cycle.status.replaceAll('_', ' ')}</li>)}
      </ul>
    </div>
  );
}

export function DryRunReportView({ report }: { report: DryRunReport }) {
  const { summary } = report;
  const attention = report.employees.filter((row) => row.action === 'invalid' || (row.unmapped || []).length > 0);
  return (
    <section className={card} aria-labelledby="dry-run-report">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 id="dry-run-report" className="text-base font-semibold text-zinc-100">Dry-run report</h2>
        <p className="text-xs text-zinc-400">{formatWhen(report.generatedAt)}{report.generatedBy ? ` by ${report.generatedBy}` : ''}. Nothing was saved; this report stays on this page only.</p>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Employees to move" value={summary.toAssign} />
        <Stat label="Templates" value={summary.templates} />
        <Stat label="Cannot move" value={summary.cannotAssign} tone={summary.cannotAssign > 0 ? 'warn' : 'neutral'} />
        <Stat label="Not carried over" value={summary.unmappedItems} tone={summary.unmappedItems > 0 ? 'warn' : 'neutral'} />
      </dl>
      <p className="mt-3 text-sm text-zinc-400">
        {summary.alreadyOnTemplate} already on a template, {summary.skipped} left or inactive (not moved).
        {' '}Last locked legacy run: {report.lastLegacyPeriod ? periodLabel(report.lastLegacyPeriod) : 'none'}.
      </p>
      <InFlightList inFlight={report.inFlight} />

      {report.templates.map((template, index) => (
        <details key={template.sourceKey || `template-${index}`} className="group mt-4 rounded-lg border border-zinc-800 bg-zinc-950/30">
          <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <span className="min-w-0 break-words font-medium text-zinc-100">{template.name}</span>
            <span className="text-xs text-zinc-400">{template.employees} employees · {template.currency}{template.templateId ? ` · made (v${template.templateVersion})` : ''}</span>
          </summary>
          <div className="border-t border-zinc-800 px-3 pb-3">
            <p className="mt-2 text-xs text-zinc-400">From legacy rules: {template.source?.label || 'none'}{template.source?.versionLabel ? `, ${template.source.versionLabel}` : ''}.</p>
            <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label={`Pay lines of ${template.name}`}>
              <table className="w-full min-w-[32rem] text-sm">
                <thead><tr className="text-left text-xs uppercase tracking-wide text-zinc-400"><th scope="col" className="py-2 pr-3 font-medium">Line</th><th scope="col" className="py-2 pr-3 font-medium">Kind</th><th scope="col" className="py-2 font-medium">Formula</th></tr></thead>
                <tbody className="divide-y divide-zinc-800">
                  {template.components.map((component, index) => (
                    <tr key={`${component.code}-${index}`}>
                      <td className="py-2 pr-3 text-zinc-200">{component.name} <span className="font-mono text-xs text-zinc-400">{component.code}</span></td>
                      <td className="py-2 pr-3 text-zinc-400">{component.kind}</td>
                      <td className="break-words py-2 font-mono text-xs text-zinc-300">{component.tax ? `tax on ${component.tax.taxableFormula} (${component.tax.method})` : component.formula}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {[...template.unmapped.map((item) => `Not carried over: ${item.message}`), ...template.notes.map((note) => `Note: ${note}`)].map((line, index) => (
              <p key={index} className="mt-2 break-words text-xs text-amber-200/90">{line}</p>
            ))}
          </div>
        </details>
      ))}

      {attention.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-sm font-medium text-zinc-200">Employees that need a look ({attention.length})</h3>
          <ul className="mt-2 space-y-2 text-sm">
            {attention.map((row, index) => (
              <li key={`${row.userId}-${index}`} className="min-w-0 rounded-lg border border-zinc-800 px-3 py-2">
                <p className="break-words font-medium text-zinc-100">{row.name}{row.employeeId ? <span className="text-zinc-400"> · {row.employeeId}</span> : null}</p>
                <ul className="mt-1 list-disc pl-5 text-xs text-zinc-400">
                  {[...(row.errors || []).map((error) => error.message), ...(row.unmapped || []).map((item) => item.message)].map((message, messageIndex) => <li key={messageIndex} className="break-words">{message}</li>)}
                </ul>
              </li>
            ))}
          </ul>
          {report.employeesTruncated ? <p className="mt-2 text-xs text-zinc-400">The list is shortened. The command-line report has every employee.</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function reconciliationSummary(reconciliation: Reconciliation) {
  if (reconciliation.noHistory) return reconciliation.reason || 'There is no locked legacy payroll run to check against, so nothing could be checked.';
  const against = `Against the last locked legacy run (${periodLabel(reconciliation.period)})`;
  const checked = `${reconciliation.checked} of ${reconciliation.employees} employees checked`;
  return `${against}: ${checked}; ${reconciliation.matched} match net pay, PAYE and employer cost to the kobo${reconciliation.mismatched > 0 ? `, ${reconciliation.mismatched} do not` : ''}.`;
}

export function ReconciliationView({ reconciliation, title = 'Reconciliation' }: { reconciliation: Reconciliation; title?: string }) {
  const different = reconciliation.results.filter((row) => !row.ok);
  const Icon = reconciliation.ok ? CheckCircle2 : reconciliation.checked === 0 ? CircleSlash : XCircle;
  return (
    <section className={card} aria-labelledby="reconciliation-title">
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${reconciliation.ok ? 'text-emerald-400' : 'text-red-400'}`} aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="reconciliation-title" className="text-base font-semibold text-zinc-100">{title}</h2>
          <p className="mt-1 break-words text-sm text-zinc-400" data-testid="reconciliation-summary">{reconciliationSummary(reconciliation)}</p>
          <p className={`mt-1 text-sm font-medium ${reconciliation.ok ? 'text-emerald-300' : 'text-red-300'}`}>
            {!reconciliation.ok ? 'Does not reconcile: the organisation cannot switch yet.'
              : reconciliation.needsConfirmation ? 'Reconciles for everyone checked. The owner confirms the rest when switching.' : 'Reconciles.'}
          </p>
        </div>
      </div>
      {reconciliation.unverifiedTemplates.length > 0 ? (
        <ul className="mt-3 list-disc space-y-1 pl-6 text-sm text-amber-200/90">
          {reconciliation.unverifiedTemplates.map((template, index) => <li key={index} className="min-w-0 break-words">Not checked: {template.name}. {template.reason}</li>)}
        </ul>
      ) : null}
      {reconciliation.notCheckedCount > 0 ? (
        <div className="mt-3 text-sm text-amber-200/90">
          <p>{reconciliation.notCheckedCount} {reconciliation.notCheckedCount === 1 ? 'employee has' : 'employees have'} no payslip in that legacy run, so their pay was not checked.</p>
          {reconciliation.notChecked.length > 0 ? (
            <ul className="mt-1 list-disc space-y-0.5 pl-6">
              {reconciliation.notChecked.map((row, index) => <li key={`${row.userId}-${index}`} className="min-w-0 break-words">{row.name}</li>)}
            </ul>
          ) : null}
          {reconciliation.notChecked.length > 0 && reconciliation.notChecked.length < reconciliation.notCheckedCount ? <p className="mt-1 text-xs text-zinc-400">The list is shortened.</p> : null}
        </div>
      ) : null}
      {reconciliation.detailHidden ? <p className="mt-3 text-xs text-zinc-400">Per-employee amounts are shown to the organisation owner only.</p> : null}
      {different.length > 0 ? (
        <div className="mt-4 overflow-x-auto rounded-md" tabIndex={0} role="region" aria-label="Differences from the legacy run">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">Employees whose pay differs from the legacy run</caption>
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-zinc-400">
                <th scope="col" className="py-2 pr-3 font-medium">Employee</th>
                <th scope="col" className="py-2 pr-3 font-medium">What</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Legacy</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Template</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Difference</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {different.flatMap((row, rowIndex) => row.differences.map((diff, index) => (
                <tr key={`${rowIndex}-${index}`}>
                  <td className="break-words py-2 pr-3 text-zinc-200">
                    {index === 0 ? row.name : ''}
                    {index === 0 ? row.notes.filter((note) => note.code === 'REFRESHED_AFTER_PAYSLIP').map((note) => (
                      <span key={note.code} className="mt-1 block text-xs text-zinc-400">{note.message}</span>
                    )) : null}
                  </td>
                  <td className="py-2 pr-3 text-zinc-400">{diff.label}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">{grouped(diff.legacy)}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">{grouped(diff.template)}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-red-300">{diff.difference ? grouped(diff.difference) : diff.message}</td>
                </tr>
              )))}
            </tbody>
          </table>
          {reconciliation.resultsTruncated ? <p className="mt-2 text-xs text-zinc-400">The list is shortened. The command-line report has every employee.</p> : null}
        </div>
      ) : null}
    </section>
  );
}

export function HistoryList({ history }: { history: HistoryEntry[] }) {
  if (history.length === 0) return null;
  return (
    <section className={card} aria-labelledby="migration-history">
      <h2 id="migration-history" className="text-base font-semibold text-zinc-100">History</h2>
      <ol className="mt-3 space-y-2 text-sm">
        {history.map((entry, index) => (
          <li key={index} className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
            <span className="text-zinc-200">{HISTORY_LABELS[entry.action]} <span className="text-zinc-400">· {entry.outcome.replaceAll('_', ' ')}</span></span>
            <span className="text-xs text-zinc-400">{formatWhen(entry.at)}{entry.byName ? ` · ${entry.byName}` : ''}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
