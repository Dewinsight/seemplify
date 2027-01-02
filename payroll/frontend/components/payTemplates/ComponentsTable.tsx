'use client';

import { Fragment, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, Plus, Trash2 } from '@/components/SeemplifyIcons';

import { ComponentKind, FieldError, hasNoMinorUnit, KIND_LABELS, PayFrequency, Remittance } from '@/lib/payTemplates';
import { Draft, DraftComponent, DraftInput, fieldClass, focusFirstOf, iconButtonClass, monoFieldClass, newKey } from './draft';
import AddAmountForm from './AddAmountForm';
import AddContributionForm from './AddContributionForm';
import ConfirmDialog from './ConfirmDialog';
import { addAmount, addContribution, giveLineAnInput, linesUsing, needsAmountInput, NewAmount, NewContribution, plainMessage, removeLine } from './editing';
import TaxEditor from './TaxEditor';

const ADD_LINE_ID = 'pay-template-add-line';
const ADD_AMOUNT_ID = 'pay-template-add-amount';
const ADD_CONTRIBUTION_ID = 'pay-template-add-contribution';
const removeLineId = (key?: string) => (key ? `${key}-remove` : null);

type ComponentsTableProps = {
  components: DraftComponent[];
  inputs: DraftInput[];
  currency: string;
  payFrequency: PayFrequency;
  errorsByComponent: Map<string, FieldError[]>;
  onChange: (components: DraftComponent[]) => void;
  /** For edits that touch a pay line and its input together. */
  onRowsChange: (rows: Pick<Draft, 'inputs' | 'components'>) => void;
  /** Archived: nothing inside can take focus, so the scrolling area itself does, to scroll it with the keyboard. */
  readOnly?: boolean;
};

/** Colour marker per kind; text label always shown too, so colour is never the only cue. */
export const KIND_MARKER: Record<ComponentKind, string> = {
  earning: 'bg-emerald-400',
  deduction: 'bg-sky-400',
  tax: 'bg-amber-400',
  employer_cost: 'bg-violet-400',
  info: 'bg-zinc-500',
};

const DEFAULT_TAX = {
  taxableFormula: 'gross',
  bands: [{ upTo: null, rate: 0 }],
  method: 'cumulative' as const,
  exemptWhenFormula: '',
  allowRefund: false,
};

export default function ComponentsTable({ components, inputs, currency, payFrequency, errorsByComponent, onChange, onRowsChange, readOnly = false }: ComponentsTableProps) {
  const moveButtons = useRef(new Map<string, HTMLButtonElement>());
  const [announcement, setAnnouncement] = useState('');
  const [adding, setAdding] = useState<'amount' | 'contribution' | null>(null);
  const unit = hasNoMinorUnit(currency) ? 1 : 0.01;
  const [pendingRemoval, setPendingRemoval] = useState<DraftComponent | null>(null);
  const inputKeys = inputs.map((input) => input.key);
  const usedBy = pendingRemoval ? linesUsing({ inputs, components }, pendingRemoval.code) : [];

  const update = (key: string, patch: Partial<DraftComponent>) => {
    onChange(components.map((component) => (component._key === key ? { ...component, ...patch } : component)));
  };

  const changeKind = (component: DraftComponent, kind: ComponentKind) => {
    const patch: Partial<DraftComponent> = { kind };
    if (kind === 'tax' && !component.tax) patch.tax = { ...DEFAULT_TAX, bands: DEFAULT_TAX.bands.map((band) => ({ ...band })) };
    if (kind === 'earning' && component.taxable === undefined) patch.taxable = true;
    if (kind !== 'tax' && !component.formula) patch.formula = '0';
    update(component._key, patch);
  };

  // Keyboard-first reorder: the moved row's button keeps focus, and the new
  // position is announced to screen readers.
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= components.length) return;
    const next = [...components];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    flushSync(() => onChange(next));
    const edge = target === 0 ? 'down' : target === next.length - 1 ? 'up' : direction < 0 ? 'up' : 'down';
    moveButtons.current.get(`${item._key}:${edge}`)?.focus();
    setAnnouncement(`${item.name || item.code} moved to position ${target + 1} of ${next.length}.`);
  };

  const remove = (component: DraftComponent) => {
    const index = components.findIndex((item) => item._key === component._key);
    flushSync(() => { setPendingRemoval(null); onRowsChange(removeLine({ inputs, components }, component._key)); });
    focusFirstOf([removeLineId(components[index + 1]?._key), removeLineId(components[index - 1]?._key), ADD_LINE_ID]);
    setAnnouncement(`${component.name || component.code} removed. Save to keep this change.`);
  };

  // Formulas that use the line would stop working, so say which ones first.
  const askRemove = (component: DraftComponent) => {
    if (linesUsing({ inputs, components }, component.code).length > 0) setPendingRemoval(component);
    else remove(component);
  };

  const closeAdd = () => {
    const opener = adding === 'contribution' ? ADD_CONTRIBUTION_ID : ADD_AMOUNT_ID;
    flushSync(() => setAdding(null));
    focusFirstOf([opener]);
  };

  const submitAmount = (amount: NewAmount) => {
    const { code: _code, ...rows } = addAmount({ inputs, components }, { ...amount, unit });
    onRowsChange(rows);
    closeAdd();
    setAnnouncement(`${amount.name.trim()} added. It has its own field for each employee or run. Save to keep it.`);
  };

  const submitContribution = (contribution: NewContribution) => {
    const { code: _code, ...rows } = addContribution({ inputs, components }, { ...contribution, unit });
    onRowsChange(rows);
    closeAdd();
    setAnnouncement(`${contribution.name.trim()} added. Save to keep it.`);
  };

  const add = () => {
    onChange([...components, {
      _key: newKey('cmp'), code: `new_line_${components.length + 1}`, name: 'New pay line', kind: 'earning', formula: '0',
      taxable: true, showOnPayslip: true, rounding: { unit, mode: 'half_up' }, active: true,
    }]);
  };

  const setRemittance = (component: DraftComponent, patch: Partial<Remittance> | null) => {
    if (patch === null) { update(component._key, { remittance: undefined }); return; }
    const current = component.remittance || { payee: 'fixed' as const, value: '' };
    update(component._key, { remittance: { ...current, ...patch } });
  };

  const registerMove = (key: string) => (node: HTMLButtonElement | null) => {
    if (node) moveButtons.current.set(key, node); else moveButtons.current.delete(key);
  };

  return (
    <section aria-labelledby="components-heading" className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-col gap-3 border-b border-zinc-800 px-5 py-4">
        <div>
          <h2 id="components-heading" className="text-base font-semibold text-zinc-100">Pay lines</h2>
          <p className="mt-1 text-sm text-zinc-400">Shown on payslips in this order. For an amount you type for staff, such as lunch, choose <span className="text-zinc-200">Add allowance or deduction</span>. For a percentage of pay, such as pension, choose <span className="text-zinc-200">Add contribution</span>. Anything else can be a formula line, for example <code className="rounded bg-zinc-800 px-1 font-mono text-zinc-200">basic * 0.08</code>.</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
        <button id={ADD_AMOUNT_ID} type="button" onClick={() => setAdding('amount')} disabled={readOnly} aria-expanded={adding === 'amount'} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-amber-500/60 px-3 text-sm font-medium text-amber-200 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add allowance or deduction
        </button>
        <button id={ADD_CONTRIBUTION_ID} type="button" onClick={() => setAdding('contribution')} disabled={readOnly} aria-expanded={adding === 'contribution'} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-amber-500/60 px-3 text-sm font-medium text-amber-200 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add contribution
        </button>
        <button id={ADD_LINE_ID} type="button" onClick={add} disabled={readOnly} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-zinc-700 px-3 text-sm font-medium text-zinc-200 hover:border-amber-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add formula line
        </button>
        </div>
      </div>
      {adding === 'amount' && !readOnly ? <AddAmountForm onAdd={submitAmount} onCancel={closeAdd} /> : null}
      {adding === 'contribution' && !readOnly ? <AddContributionForm earnings={components.filter((component) => component.kind === 'earning' && component.code)} onAdd={submitContribution} onCancel={closeAdd} /> : null}
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>
      <div className="relative overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400" {...(readOnly ? { tabIndex: 0, role: 'region', 'aria-label': 'Pay lines table' } : {})}>
        {/* Read-only (archived): the controls are disabled here, inside the
            scroll region, so the region itself is not in a disabled fieldset
            (axe scrollable-region-focusable, code review nit). */}
        <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
        <table className="w-full min-w-[1040px] text-left text-sm">
          <caption className="sr-only">Pay lines, in payslip order</caption>
          <thead className="text-xs uppercase tracking-wide text-zinc-400">
            <tr>
              <th scope="col" className="w-24 px-3 py-2 font-medium">Order</th>
              <th scope="col" className="px-3 py-2 font-medium">Line</th>
              <th scope="col" className="w-40 px-3 py-2 font-medium">Kind</th>
              <th scope="col" className="px-3 py-2 font-medium">Formula</th>
              <th scope="col" className="w-28 px-3 py-2 font-medium">Round to</th>
              <th scope="col" className="w-20 px-3 py-2 text-center font-medium">Taxable</th>
              <th scope="col" className="w-24 px-3 py-2 text-center font-medium">On payslip</th>
              <th scope="col" className="w-12 px-3 py-2 sm:sticky sm:right-0 sm:z-[1] sm:border-l border-zinc-800 bg-zinc-950"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {components.map((component, index) => {
              const errors = errorsByComponent.get(component.code) || [];
              const errorId = `${component._key}-errors`;
              const label = component.name || component.code;
              const remittance = component.remittance;
              return (
                <Fragment key={component._key}>
                  <tr className={`border-t border-zinc-800/80 align-top ${errors.length ? 'pt-tone-error bg-red-950/20' : ''}`}>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1">
                        <span className="w-6 text-right font-mono text-xs tabular-nums text-zinc-400" aria-hidden="true">{index + 1}</span>
                        <button type="button" ref={registerMove(`${component._key}:up`)} onClick={() => move(index, -1)} disabled={index === 0} aria-label={`Move ${label} up`} className={iconButtonClass}>
                          <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button type="button" ref={registerMove(`${component._key}:down`)} onClick={() => move(index, 1)} disabled={index === components.length - 1} aria-label={`Move ${label} down`} className={iconButtonClass}>
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-start gap-2">
                        <span className={`mt-3 h-2 w-2 shrink-0 rounded-full ${KIND_MARKER[component.kind]}`} aria-hidden="true" />
                        <div className="grid w-full gap-1.5">
                          <input value={component.name} onChange={(event) => update(component._key, { name: event.target.value })} aria-label={`Name of pay line ${index + 1}`} className={fieldClass} />
                          <input value={component.code} onChange={(event) => update(component._key, { code: event.target.value })} aria-label={`Code for ${label}`} spellCheck={false} className={`${monoFieldClass} text-xs`} />
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <select value={component.kind} onChange={(event) => changeKind(component, event.target.value as ComponentKind)} aria-label={`Kind for ${label}`} className={fieldClass}>
                        {(Object.keys(KIND_LABELS) as ComponentKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
                      </select>
                    </td>
                    <td className="px-3 py-2.5">
                      {component.kind === 'tax' ? (
                        <p className="py-2 text-xs text-zinc-400">Set up in the tax section below.</p>
                      ) : (
                        <input
                          value={component.formula || ''}
                          onChange={(event) => update(component._key, { formula: event.target.value })}
                          aria-label={`Formula for ${label}`}
                          aria-invalid={errors.length > 0}
                          aria-describedby={errors.length ? errorId : undefined}
                          spellCheck={false}
                          className={monoFieldClass}
                        />
                      )}
                      {errors.length ? (
                        <ul id={errorId} className="mt-1.5 space-y-0.5 text-xs text-red-300">
                          {errors.map((error) => <li key={`${error.code}-${error.message}`}>{plainMessage(error, components)}</li>)}
                        </ul>
                      ) : null}
                      {needsAmountInput(component, inputs) ? (
                        <button type="button" onClick={() => { onRowsChange(giveLineAnInput({ inputs, components }, component._key)); setAnnouncement(`${label} now has a field for HR to fill in for each employee.`); }} aria-label={`Let HR enter the amount for ${label}`} className="mt-1.5 inline-flex min-h-9 items-center rounded-md border border-amber-500/60 px-2.5 text-xs font-medium text-amber-200 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                          Let HR enter this amount
                        </button>
                      ) : null}
                    </td>
                    <td className="px-3 py-2.5">
                      <select value={String(component.rounding?.unit ?? 0.01)} onChange={(event) => update(component._key, { rounding: { unit: Number(event.target.value) as 0.01 | 1, mode: 'half_up' } })} aria-label={`Rounding for ${label}`} className={fieldClass}>
                        <option value="0.01">2 decimals</option>
                        <option value="1">Whole units</option>
                      </select>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      {component.kind === 'earning' ? (
                        <input type="checkbox" checked={component.taxable !== false} onChange={(event) => update(component._key, { taxable: event.target.checked })} aria-label={`${label} is taxable`} className="mt-2 h-6 w-6 accent-amber-500" />
                      ) : <span className="mt-2 inline-block text-zinc-400" aria-label="Not applicable">—</span>}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <input type="checkbox" checked={component.showOnPayslip !== false} onChange={(event) => update(component._key, { showOnPayslip: event.target.checked })} aria-label={`Show ${label} on payslip`} className="mt-2 h-6 w-6 accent-amber-500" />
                    </td>
                    <td className="px-3 py-2.5 text-right sm:sticky sm:right-0 sm:z-[1] sm:border-l border-zinc-800 bg-zinc-950">
                      <button id={removeLineId(component._key) || undefined} type="button" onClick={() => askRemove(component)} aria-label={`Remove pay line ${label}`} className={iconButtonClass}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                  {component.kind !== 'earning' && component.kind !== 'info' ? (
                    <tr className="align-top">
                      <td />
                      <td colSpan={7} className="px-3 pb-3">
                        <fieldset className="flex flex-wrap items-end gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2.5">
                          <legend className="sr-only">Who receives {label}</legend>
                          <label className="text-xs text-zinc-400">
                            Paid to
                            <select
                              value={remittance ? remittance.payee : 'none'}
                              onChange={(event) => setRemittance(component, event.target.value === 'none' ? null : { payee: event.target.value as Remittance['payee'] })}
                              className={`${fieldClass} mt-1 w-48`}
                            >
                              <option value="none">Not remitted</option>
                              <option value="fixed">A named body</option>
                              <option value="employee_input">Named on the employee</option>
                            </select>
                          </label>
                          {remittance ? (
                            <>
                              <label className="text-xs text-zinc-400">
                                {remittance.payee === 'fixed' ? 'Body name' : 'Input that names it'}
                                {remittance.payee === 'fixed' ? (
                                  <input value={remittance.value} onChange={(event) => setRemittance(component, { value: event.target.value })} placeholder="For example, NSITF" className={`${fieldClass} mt-1 w-56`} />
                                ) : (
                                  <select value={remittance.value} onChange={(event) => setRemittance(component, { value: event.target.value })} className={`${fieldClass} mt-1 w-56`}>
                                    <option value="">Choose an input</option>
                                    {inputKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                                  </select>
                                )}
                              </label>
                              <label className="text-xs text-zinc-400">
                                Employee’s ID with them
                                <select value={remittance.employeeIdInput || ''} onChange={(event) => setRemittance(component, { employeeIdInput: event.target.value || undefined })} className={`${fieldClass} mt-1 w-48`}>
                                  <option value="">None</option>
                                  {inputKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              </label>
                            </>
                          ) : null}
                        </fieldset>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        </fieldset>
      </div>
      <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
        {components.filter((component) => component.kind === 'tax').map((component) => (
          <TaxEditor
            key={component._key}
            component={component}
            lines={components}
            payFrequency={payFrequency}
            errors={errorsByComponent.get(component.code) || []}
            onChange={(tax) => update(component._key, { tax })}
          />
        ))}
      </fieldset>
      <ConfirmDialog
        open={Boolean(pendingRemoval)}
        onClose={() => setPendingRemoval(null)}
        onConfirm={() => { if (pendingRemoval) remove(pendingRemoval); }}
        title={`Remove “${pendingRemoval?.name || pendingRemoval?.code || ''}”?`}
        confirmLabel="Remove line"
        cancelLabel="Keep line"
      >
        <p>{usedBy.map((item) => item.name || item.code).join(', ')} {usedBy.length === 1 ? 'uses' : 'use'} this line in a formula. Removing it takes it out of {usedBy.length === 1 ? 'that formula' : 'those formulas'} too.</p>
        <p>Nothing changes for staff until you save the template.</p>
      </ConfirmDialog>
    </section>
  );
}
