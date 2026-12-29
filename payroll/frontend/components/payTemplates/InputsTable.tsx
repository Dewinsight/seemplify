'use client';

import { Fragment, useState } from 'react';
import { flushSync } from 'react-dom';
import { Plus, Trash2 } from '@/components/SeemplifyIcons';

import type { FieldError, InputScope, InputType, SelectOption } from '@/lib/payTemplates';
import { DraftInput, fieldClass, focusFirstOf, iconButtonClass, monoFieldClass, newKey } from './draft';

type InputsTableProps = {
  inputs: DraftInput[];
  errorsByInput: Map<string, FieldError[]>;
  onChange: (inputs: DraftInput[]) => void;
  /** Archived: nothing inside can take focus, so the scrolling area itself does, to scroll it with the keyboard. */
  readOnly?: boolean;
};

const TYPE_LABELS: Record<InputType, string> = {
  money: 'Amount', number: 'Number', text: 'Text', select: 'Choice', date: 'Date',
};

const SHORT_LIST = 6;
const ADD_INPUT_ID = 'pay-template-add-input';
const removeId = (key?: string) => (key ? `${key}-remove` : null);

export default function InputsTable({ inputs, errorsByInput, onChange, readOnly = false }: InputsTableProps) {
  // Long lists (the starter's 37 states) start folded; short and new ones open.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(
    inputs.filter((input) => input.type === 'select' && (input.options || []).length <= SHORT_LIST).map((input) => input._key),
  ));
  const toggle = (key: string, open: boolean) => setExpanded((current) => {
    const next = new Set(current);
    if (open) next.add(key); else next.delete(key);
    return next;
  });
  const update = (key: string, patch: Partial<DraftInput>) => {
    onChange(inputs.map((input) => (input._key === key ? { ...input, ...patch } : input)));
  };
  const remove = (key: string) => {
    const index = inputs.findIndex((input) => input._key === key);
    flushSync(() => onChange(inputs.filter((input) => input._key !== key)));
    focusFirstOf([removeId(inputs[index + 1]?._key), removeId(inputs[index - 1]?._key), ADD_INPUT_ID]);
  };
  // A Choice input needs its list of choices; other types must not carry one.
  const changeType = (input: DraftInput, type: InputType) => {
    if (type === 'select') toggle(input._key, true);
    update(input._key, {
      type,
      options: type === 'select' ? (input.options?.length ? input.options : [{ value: '', label: '' }]) : undefined,
    });
  };
  const setOptions = (input: DraftInput, options: SelectOption[]) => update(input._key, { options });
  const add = () => onChange([...inputs, {
    _key: newKey('in'), key: `new_input_${inputs.length + 1}`, label: 'New input', type: 'money', scope: 'employee', required: false, sensitive: false,
  }]);

  return (
    <section aria-labelledby="inputs-heading" className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="flex flex-col gap-2 border-b border-zinc-800 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="inputs-heading" className="text-base font-semibold text-zinc-100">Inputs</h2>
          <p className="mt-1 text-sm text-zinc-400">Values HR enters. <em className="not-italic text-zinc-300">Per employee</em> are set once on the employee; <em className="not-italic text-zinc-300">per run</em> are entered each month, like a bonus.</p>
        </div>
        <button id={ADD_INPUT_ID} type="button" onClick={add} disabled={readOnly} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-zinc-700 px-3 text-sm font-medium text-zinc-200 hover:border-amber-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add input
        </button>
      </div>
      {/* A size container, so a choices editor can match the visible width. */}
      <div className="relative overflow-x-auto [container-type:inline-size] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400" {...(readOnly ? { tabIndex: 0, role: 'region', 'aria-label': 'Inputs table' } : {})}>
        {/* Read-only: controls disabled inside the scroll region (see ComponentsTable). */}
        <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
        <table className="w-full min-w-[880px] text-left text-sm">
          <caption className="sr-only">Template inputs</caption>
          <thead className="text-xs uppercase tracking-wide text-zinc-400">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">Key</th>
              <th scope="col" className="px-4 py-2 font-medium">Label</th>
              <th scope="col" className="px-4 py-2 font-medium">Type</th>
              <th scope="col" className="px-4 py-2 font-medium">Entered</th>
              <th scope="col" className="px-4 py-2 text-center font-medium">Required</th>
              <th scope="col" className="px-4 py-2 text-center font-medium">Hide in lists</th>
              <th scope="col" className="w-12 px-3 py-2 font-medium sm:sticky sm:right-0 sm:z-[1] sm:border-l border-zinc-800 bg-zinc-950"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/80">
            {inputs.map((input) => {
              const errors = errorsByInput.get(input.key) || [];
              const errorId = `${input._key}-error`;
              const rowLabel = input.label || input.key;
              const options = input.options || [];
              return (
                <Fragment key={input._key}>
                <tr className="align-top">
                  <td className="px-4 py-2.5">
                    <input
                      value={input.key}
                      onChange={(event) => update(input._key, { key: event.target.value })}
                      aria-label={`Key for ${rowLabel}`}
                      aria-invalid={errors.length > 0}
                      aria-describedby={errors.length ? errorId : undefined}
                      spellCheck={false}
                      className={monoFieldClass}
                    />
                    {errors.length ? <ul id={errorId} className="mt-1 space-y-0.5 text-xs text-red-300">{errors.map((error) => <li key={error.message}>{error.message}</li>)}</ul> : null}
                  </td>
                  <td className="px-4 py-2.5">
                    <input value={input.label || ''} onChange={(event) => update(input._key, { label: event.target.value })} aria-label={`Label for ${input.key}`} className={fieldClass} />
                  </td>
                  <td className="min-w-[9rem] px-4 py-2.5">
                    <select value={input.type} onChange={(event) => changeType(input, event.target.value as InputType)} aria-label={`Type for ${rowLabel}`} className={fieldClass}>
                      {(Object.keys(TYPE_LABELS) as InputType[]).map((type) => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
                    </select>
                  </td>
                  <td className="min-w-[10.5rem] px-4 py-2.5">
                    <select value={input.scope} onChange={(event) => update(input._key, { scope: event.target.value as InputScope })} aria-label={`When ${rowLabel} is entered`} className={fieldClass}>
                      <option value="employee">Per employee</option>
                      <option value="run">Per run</option>
                    </select>
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <input type="checkbox" checked={Boolean(input.required)} onChange={(event) => update(input._key, { required: event.target.checked })} aria-label={`${rowLabel} is required`} className="h-6 w-6 accent-amber-500" />
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <input type="checkbox" checked={Boolean(input.sensitive)} onChange={(event) => update(input._key, { sensitive: event.target.checked })} aria-label={`Hide ${rowLabel} in lists`} className="h-6 w-6 accent-amber-500" />
                  </td>
                  <td className="px-3 py-2.5 text-right sm:sticky sm:right-0 sm:z-[1] sm:border-l border-zinc-800 bg-zinc-950">
                    <button id={removeId(input._key) || undefined} type="button" onClick={() => remove(input._key)} aria-label={`Remove input ${rowLabel}`} className={iconButtonClass}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
                {input.type === 'select' ? (
                  <tr>
                    <td colSpan={7} className="px-4 pb-4 pt-0">
                      <ChoicesEditor
                        id={`${input._key}-choices`}
                        rowLabel={rowLabel}
                        options={options}
                        open={expanded.has(input._key) || errors.length > 0}
                        onToggle={(open) => toggle(input._key, open)}
                        onChange={(next) => setOptions(input, next)}
                      />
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
    </section>
  );
}

type ChoicesEditorProps = {
  id: string;
  rowLabel: string;
  options: SelectOption[];
  open: boolean;
  onToggle: (open: boolean) => void;
  onChange: (options: SelectOption[]) => void;
};

function ChoicesEditor({ id, rowLabel, options, open, onToggle, onChange }: ChoicesEditorProps) {
  const setAt = (index: number, patch: Partial<SelectOption>) => onChange(options.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const addId = `${id}-add`;
  const removeChoiceId = (index: number) => `${id}-remove-${index}`;
  // The next choice moves up into this index; else the one before; else Add choice.
  const removeAt = (index: number) => {
    flushSync(() => onChange(options.filter((_, i) => i !== index)));
    focusFirstOf([index < options.length - 1 ? removeChoiceId(index) : null, index > 0 ? removeChoiceId(index - 1) : null, addId]);
  };
  const summary = options.length === 0 ? 'No choices yet'
    : `${options.length} ${options.length === 1 ? 'choice' : 'choices'}: ${options.slice(0, 4).map((option) => option.label || option.value || '(no value)').join(', ')}${options.length > 4 ? ', …' : ''}`;
  return (
    // Pinned to the visible part of the scrolling table and no wider than it,
    // so on a phone the choices never scroll sideways with the table.
    <div className="sticky left-4 w-[calc(100cqw-2rem)] max-w-3xl rounded-lg border border-zinc-800 bg-zinc-950/40 px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-300"><span className="font-medium">Choices for {rowLabel}.</span> <span className="text-zinc-400">{summary}</span></p>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => onToggle(!open)} className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-amber-300 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          {open ? 'Hide choices' : 'Edit choices'}
        </button>
      </div>
      <div id={id} hidden={!open}>
        <p className="mt-1 text-xs text-zinc-400">HR picks a label. Formulas use the value.</p>
        {options.length ? (
          <ul className="mt-2 space-y-3 sm:space-y-2">
            {options.map((option, index) => (
              <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-zinc-800/80 pb-3 last:border-b-0 last:pb-0 sm:grid-cols-[minmax(0,10rem)_minmax(0,16rem)_auto] sm:border-b-0 sm:pb-0">
                <input
                  value={option.value}
                  onChange={(event) => setAt(index, { value: event.target.value })}
                  aria-label={`Choice ${index + 1} value for ${rowLabel}`}
                  placeholder="value"
                  spellCheck={false}
                  className={`${monoFieldClass} col-start-1 row-start-1`}
                />
                <input
                  value={option.label || ''}
                  onChange={(event) => setAt(index, { label: event.target.value })}
                  aria-label={`Choice ${index + 1} label for ${rowLabel}`}
                  placeholder="Label HR sees"
                  className={`${fieldClass} col-start-1 row-start-2 sm:col-start-2 sm:row-start-1`}
                />
                <button id={removeChoiceId(index)} type="button" onClick={() => removeAt(index)} aria-label={`Remove choice ${index + 1} from ${rowLabel}`} className={`${iconButtonClass} col-start-2 row-span-2 row-start-1 sm:col-start-3 sm:row-span-1`}>
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <button id={addId} type="button" onClick={() => onChange([...options, { value: '', label: '' }])} className="mb-1 mt-3 inline-flex min-h-10 items-center gap-2 rounded-lg border border-zinc-700 px-3 text-sm font-medium text-zinc-200 hover:border-amber-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add choice
        </button>
      </div>
    </div>
  );
}
