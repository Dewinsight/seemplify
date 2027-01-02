'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, ChevronRight, UserMinus } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { formatPayrollNumber } from '@/lib/payrollMoney';
import { PayRun, PayRunRow } from '@/lib/payRuns';
import { useUserContext } from '@/lib/hooks';
import type { PayRunController } from './usePayRun';

/**
 * The run grid (spec 7.1): one row per employee, one column per component
 * shown on payslips, the totals, and the change against the last locked run
 * with its reasons. HR includes or excludes people and edits run inputs
 * (bonus, arrears, one-off deduction) here; the run is recalculated on demand.
 */

const REASON_TONES: Record<string, string> = {
  new_starter: 'border-emerald-500/50 text-emerald-300',
  leaver: 'border-red-500/50 text-red-300',
  input_changed: 'border-blue-500/50 text-blue-300',
  one_off_line: 'border-amber-500/60 text-amber-300',
  template_changed: 'border-blue-500/50 text-blue-300',
  no_previous_run: 'border-zinc-600 text-zinc-400',
};

const money = (value: string | null | undefined) => (value === null || value === undefined ? '—' : formatPayrollNumber(value));

function signed(value: string) {
  const amount = Number(value);
  if (amount === 0) return '0.00';
  return `${amount > 0 ? '+' : '−'}${formatPayrollNumber(Math.abs(amount))}`;
}

const cell = 'whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums';

export default function RunGrid({ run, controller }: { run: PayRun; controller: PayRunController }) {
  const [open, setOpen] = useState<string | null>(null);
  const { payrollCountries } = useUserContext();
  const editable = run.actions.canEdit;
  const defsFor = (row: PayRunRow) => run.runInputDefs.find((item) => item.templateId === row.templateId)?.inputs || [];
  const hasInputs = run.runInputDefs.some((item) => item.inputs.length > 0);
  const totalColumns = run.columns.length + 8 + (editable ? 1 : 0);

  if (run.rows.length === 0) {
    const assigned = run.status === 'draft' ? run.assignedEmployees : 0;
    return (
      <p className="rounded-xl border border-dashed border-zinc-700 px-4 py-8 text-center text-sm text-zinc-400" data-testid="run-empty">
        {assigned === 0 ? (
          <>
            No active employees are assigned to these pay templates.{' '}
            {!editable ? null : payrollCountries ? <><Link href="/admin/staff-pay?show=unassigned" className="font-medium text-amber-300 underline underline-offset-2">Open Staff pay</Link>, give each person a template, then come back and calculate.</> : <><Link href="/admin/employees" className="font-medium text-amber-300 underline underline-offset-2">Open All Employees</Link>, tick their names and choose the template, then come back and calculate.</>}
          </>
        ) : assigned === undefined ? 'Calculate the run to see everyone assigned to its templates.'
          : `${assigned} ${assigned === 1 ? 'employee is' : 'employees are'} assigned. Select Calculate to see their pay.`}
      </p>
    );
  }

  return (
    <div
      role="region"
      aria-label="Employee pay table"
      tabIndex={0}
      className="relative overflow-x-auto rounded-xl border border-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
    >
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">Pay for each employee in {run.period.label}, in {run.totals.currency}. Scroll sideways for more columns.</caption>
        <thead className="bg-zinc-900/80 text-xs uppercase tracking-wide text-zinc-400">
          <tr>
            <th scope="col" className="sticky left-0 z-10 min-w-[12rem] bg-zinc-900 px-3 py-2.5 text-left font-medium">Employee</th>
            {run.columns.map((column) => (
              <th key={column.code} scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-medium">{column.name}</th>
            ))}
            <th scope="col" className="whitespace-nowrap border-l border-zinc-800 px-3 py-2.5 text-right font-medium">Gross</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-medium">Deductions</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-medium">Tax</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-zinc-200">Net pay</th>
            <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-right font-medium">Employer cost</th>
            <th scope="col" className="whitespace-nowrap border-l border-zinc-800 px-3 py-2.5 text-right font-medium">Change</th>
            <th scope="col" className="min-w-[10rem] px-3 py-2.5 text-left font-medium">Why</th>
            {editable ? <th scope="col" className="px-3 py-2.5 text-center font-medium">In run</th> : null}
          </tr>
        </thead>
        <tbody>
          {run.rows.map((row) => {
            const isExcluded = row.status !== 'leaver' && controller.excluded.includes(row.userId);
            const defs = defsFor(row);
            const expanded = open === row.userId;
            const panelId = `run-inputs-${row.userId}`;
            const muted = isExcluded || row.status === 'leaver';
            return (
              <Fragment key={row.userId}>
                <tr data-testid={`run-row-${row.userId}`} className={`border-t border-zinc-800 ${muted ? 'text-zinc-400' : 'text-zinc-200'} ${row.status === 'blocked' && !isExcluded ? 'bg-red-950/20' : ''}`}>
                  <th scope="row" className="sticky left-0 z-10 bg-zinc-950 px-3 py-2.5 text-left font-normal">
                    <div className="flex items-start gap-1.5">
                      {editable && hasInputs && row.status !== 'leaver' && defs.length > 0 ? (
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-controls={panelId}
                          onClick={() => setOpen(expanded ? null : row.userId)}
                          className="-ml-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                        >
                          {expanded ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                          <span className="sr-only">Run inputs for {row.name}</span>
                        </button>
                      ) : null}
                      <span className="min-w-0">
                        <span className={`block font-medium ${muted ? '' : 'text-zinc-100'}`}>{row.name}</span>
                        <span className="block font-mono text-xs text-zinc-400">{row.employeeId}</span>
                        {row.status === 'blocked' ? (
                          <span className="mt-1 block space-y-0.5">
                            {row.blockers.map((blocker) => (
                              <span key={blocker.code + (blocker.input || '')} className="flex items-start gap-1 text-xs text-red-300">
                                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />{blocker.message}
                              </span>
                            ))}
                          </span>
                        ) : null}
                        {isExcluded ? <span className="mt-1 inline-flex items-center gap-1 text-xs text-zinc-400"><UserMinus className="h-3 w-3" aria-hidden="true" />Excluded from this run</span> : null}
                      </span>
                    </div>
                  </th>
                  {run.columns.map((column) => <td key={column.code} className={cell}>{row.amounts[column.code] === undefined ? '—' : money(row.amounts[column.code])}</td>)}
                  <td className={`${cell} border-l border-zinc-800`}>{money(row.totals?.gross)}</td>
                  <td className={cell}>{money(row.totals?.deductions)}</td>
                  <td className={cell} data-testid={`run-tax-${row.userId}`}>{money(row.totals?.tax)}</td>
                  <td className={`${cell} font-semibold ${muted ? '' : 'text-zinc-100'}`} data-testid={`run-net-${row.userId}`}>{money(row.totals?.net)}</td>
                  <td className={cell} data-testid={`run-cost-${row.userId}`}>{money(row.totals?.employerCost)}</td>
                  <td className={`${cell} border-l border-zinc-800`}>{row.delta?.netChange != null ? signed(row.delta.netChange) : '—'}</td>
                  <td className="px-3 py-2.5">
                    <span className="flex flex-wrap gap-1">
                      {(row.delta?.reasons || []).map((reason) => (
                        <span key={reason.code} className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-xs ${REASON_TONES[reason.code] || REASON_TONES.no_previous_run}`}>{reason.label}</span>
                      ))}
                    </span>
                  </td>
                  {editable ? (
                    <td className="px-3 py-2.5 text-center">
                      {row.status === 'leaver' ? null : (
                        <input
                          type="checkbox"
                          checked={!isExcluded}
                          onChange={() => controller.toggleExcluded(row.userId)}
                          aria-label={`Include ${row.name} in this run`}
                          className="h-4 w-4 accent-amber-500"
                        />
                      )}
                    </td>
                  ) : null}
                </tr>
                {expanded ? (
                  <tr className="border-t border-zinc-800/60 bg-zinc-900/40">
                    <td colSpan={totalColumns} className="px-3 py-3">
                      <div id={panelId} className="sticky left-0 max-w-[min(100%,48rem)]">
                        <p className="text-xs text-zinc-400">This month only, for {row.name}. Leave blank for none. Recalculate to see the effect.</p>
                        <div className="mt-2 grid gap-3 sm:grid-cols-3">
                          {defs.map((def) => {
                            const id = `run-input-${row.userId}-${def.key}`;
                            const error = controller.fieldErrors[`runInputs.${row.userId}.${def.key}`];
                            return (
                              <div key={def.key}>
                                <label htmlFor={id} className="text-xs font-medium text-zinc-300">{def.label} ({run.totals.currency})</label>
                                <input
                                  id={id}
                                  inputMode="decimal"
                                  autoComplete="off"
                                  value={controller.inputValue(row.userId, def.key)}
                                  onChange={(event) => controller.setInput(row.userId, def.key, event.target.value)}
                                  aria-invalid={Boolean(error)}
                                  aria-describedby={error ? `${id}-error` : undefined}
                                  className={`${fieldClass} mt-1 min-h-10 font-mono`}
                                  placeholder="0.00"
                                />
                                {error ? <p id={`${id}-error`} className="mt-1 text-xs text-red-300">{error}</p> : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
        <tfoot className="border-t-2 border-zinc-700 bg-zinc-900/60 text-zinc-100">
          <tr>
            <th scope="row" className="sticky left-0 z-10 bg-zinc-900 px-3 py-2.5 text-left font-semibold">
              Total · {run.totals.included} included
            </th>
            {run.columns.map((column) => <td key={column.code} />)}
            <td className={`${cell} border-l border-zinc-800 font-semibold`}>{money(run.totals.gross)}</td>
            <td className={`${cell} font-semibold`}>{money(run.totals.deductionsExTax)}</td>
            <td className={`${cell} font-semibold`} data-testid="run-total-tax">{money(run.totals.tax)}</td>
            <td className={`${cell} font-semibold`} data-testid="run-total-net">{money(run.totals.net)}</td>
            <td className={`${cell} font-semibold`} data-testid="run-total-cost">{money(run.totals.employerCost)}</td>
            <td colSpan={2 + (editable ? 1 : 0)} className="border-l border-zinc-800" />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
