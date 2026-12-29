'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Wallet, X } from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import { fieldClass } from '@/components/payTemplates/draft';
import { listPayTemplates, PayTemplateSummary } from '@/lib/payTemplates';
import { BulkAssignEmployee, bulkAssignPaySetup, toPaySetupError } from '@/lib/paySetup';
import { BusyMark } from '@/components/BusyMark';

type BulkAssignBarProps = {
  /** userId -> display name, for the employees currently selected. */
  selected: Map<string, string>;
  /** Selected employees the list's filters hide right now: not moved (delta review N-b). */
  hiddenCount?: number;
  onClear: () => void;
  /** After a successful move: refresh the list's template column. */
  onAssigned: () => void;
};

type Outcome =
  | { kind: 'done'; message: string }
  | { kind: 'refused'; message: string; employees: Array<BulkAssignEmployee & { label: string }> }
  | { kind: 'failed'; message: string }
  | null;

/** The API's limit per request (PaySetupService MAX_BULK_EMPLOYEES). */
export const MAX_BULK_ASSIGN = 1000;

/**
 * Bulk assign (spec 10.2): move the selected employees to one pay template,
 * all or nothing. Their stored inputs are kept, so an employee whose inputs
 * don't fit the template (a required input missing) stops the whole move and
 * is listed by name; fix them on their pay setup page or by CSV import.
 */
export default function BulkAssignBar({ selected, hiddenCount = 0, onClear, onAssigned }: BulkAssignBarProps) {
  const [templates, setTemplates] = useState<PayTemplateSummary[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const inFlight = useRef(false);
  const count = selected.size;

  // The active templates, once (an external system).
  useEffect(() => {
    let ignore = false;
    listPayTemplates(false)
      .then((list) => {
        if (ignore) return;
        const active = list.filter((item) => item.status === 'active');
        setTemplates(active);
        setTemplateId((current) => current || active[0]?.id || '');
      })
      .catch((error) => { if (!ignore) setLoadError(toPaySetupError(error, 'Pay templates could not be loaded.').message); });
    return () => { ignore = true; };
  }, []);

  const template = templates?.find((item) => item.id === templateId);
  const tooMany = count > MAX_BULK_ASSIGN;
  const canAssign = Boolean(templateId) && count > 0 && !tooMany;

  const assign = async () => {
    if (inFlight.current || !canAssign) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await bulkAssignPaySetup(templateId, Array.from(selected.keys()));
      const moved = result.summary.assign + result.summary.update;
      setOutcome({
        kind: 'done',
        message: `${moved} ${moved === 1 ? 'employee is' : 'employees are'} now on “${result.template.name}”.${result.summary.unchanged ? ` ${result.summary.unchanged} already were.` : ''}`,
      });
      setConfirming(false);
      onAssigned();
    } catch (error) {
      const apiError = toPaySetupError(error, 'The employees could not be moved.');
      setConfirming(false);
      if (apiError.employees && apiError.employees.length > 0) {
        setOutcome({
          kind: 'refused',
          message: apiError.message,
          employees: apiError.employees.map((employee) => ({ ...employee, label: selected.get(employee.userId) || employee.name || employee.userId })),
        });
      } else {
        setOutcome({ kind: 'failed', message: apiError.message });
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (count === 0 && hiddenCount === 0 && !outcome) return null;

  return (
    <section aria-labelledby="bulk-assign-title" className="sticky bottom-4 z-20 mx-auto mb-6 max-w-6xl rounded-xl border border-amber-500/30 bg-zinc-900 p-4 shadow-xl shadow-black/30">
      <h2 id="bulk-assign-title" className="sr-only">Assign a pay template to the selected employees</h2>
      {outcome ? (
        <div role={outcome.kind === 'done' ? 'status' : 'alert'} className={`mb-3 rounded-lg border px-3 py-2 text-sm ${outcome.kind === 'done' ? 'border-emerald-500/40 pt-tone-success bg-emerald-950/30 text-emerald-200' : 'border-red-500/40 pt-tone-error bg-red-950/30 text-red-200'}`}>
          <div className="flex items-start justify-between gap-3">
            <p className="flex items-start gap-2">{outcome.kind === 'done' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : null}{outcome.message}</p>
            <button type="button" onClick={() => setOutcome(null)} className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" aria-label="Dismiss">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {outcome.kind === 'refused' ? (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
              {outcome.employees.map((employee) => (
                <li key={employee.userId}>
                  <Link href={`/admin/employees/${encodeURIComponent(employee.userId)}/pay-setup`} className="font-medium underline underline-offset-2">{employee.label}</Link>: {employee.errors.map((item) => item.message).join(' ')}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {hiddenCount > 0 ? (
        <p className="mb-2 text-xs text-zinc-400">
          {hiddenCount} selected {hiddenCount === 1 ? 'employee is' : 'employees are'} hidden by the filters and won’t be moved.
        </p>
      ) : null}
      {tooMany ? (
        <p role="alert" className="mb-2 text-xs text-red-300">
          Move at most {MAX_BULK_ASSIGN.toLocaleString()} employees at a time. Narrow the filters or unselect {count - MAX_BULK_ASSIGN}.
        </p>
      ) : null}
      {count > 0 || hiddenCount > 0 ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <p className="flex min-h-11 items-center gap-2 text-sm font-medium text-zinc-100" aria-live="polite">
            <Wallet className="h-4 w-4 text-amber-300" aria-hidden="true" /> {count} selected
          </p>
          <div className="min-w-0 flex-1">
            <label htmlFor="bulk-template" className="text-xs text-zinc-400">Pay template</label>
            <select id="bulk-template" value={templateId} onChange={(event) => setTemplateId(event.target.value)} disabled={!templates} className={`${fieldClass} mt-1 min-h-11`}>
              {!templates ? <option value="">{loadError || 'Loading…'}</option> : null}
              {(templates || []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-disabled={!canAssign}
              disabled={!canAssign}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Assign template
            </button>
            <button type="button" onClick={onClear} className="inline-flex min-h-11 items-center rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
              Clear
            </button>
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        busy={busy}
        tone="neutral"
        onClose={() => { if (!busy) setConfirming(false); }}
        onConfirm={() => void assign()}
        title={`Move ${count} ${count === 1 ? 'employee' : 'employees'} to “${template?.name || 'this template'}”?`}
        confirmLabel={busy ? 'Moving…' : 'Assign template'}
        cancelLabel="Cancel"
      >
        <p>Their pay inputs are kept, including any this template does not use.</p>
        <p>If anyone is missing a required input, nobody is moved and you’ll see who needs fixing.</p>
        {busy ? <p className="flex items-center gap-2"><BusyMark className="h-4 w-4" aria-hidden="true" /> Moving employees…</p> : null}
      </ConfirmDialog>
    </section>
  );
}
