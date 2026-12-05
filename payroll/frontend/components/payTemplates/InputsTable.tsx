'use client';

import { Plus, Trash2 } from 'lucide-react';

import type { FieldError, InputScope, InputType } from '@/lib/payTemplates';
import { DraftInput, fieldClass, iconButtonClass, monoFieldClass, newKey } from './draft';

type InputsTableProps = {
  inputs: DraftInput[];
  errorsByInput: Map<string, FieldError[]>;
  onChange: (inputs: DraftInput[]) => void;
};

const TYPE_LABELS: Record<InputType, string> = {
  money: 'Amount', number: 'Number', text: 'Text', select: 'Choice', date: 'Date',
};

export default function InputsTable({ inputs, errorsByInput, onChange }: InputsTableProps) {
  const update = (key: string, patch: Partial<DraftInput>) => {
    onChange(inputs.map((input) => (input._key === key ? { ...input, ...patch } : input)));
  };
  const remove = (key: string) => onChange(inputs.filter((input) => input._key !== key));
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
        <button type="button" onClick={add} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-zinc-700 px-3 text-sm font-medium text-zinc-200 hover:border-amber-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <Plus className="h-4 w-4" aria-hidden="true" /> Add input
        </button>
      </div>
      <div className="overflow-x-auto">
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
              <th scope="col" className="px-4 py-2 font-medium"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/80">
            {inputs.map((input) => {
              const errors = errorsByInput.get(input.key) || [];
              const errorId = `${input._key}-error`;
              const rowLabel = input.label || input.key;
              return (
                <tr key={input._key} className="align-top">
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
                  <td className="px-4 py-2.5">
                    <select value={input.type} onChange={(event) => update(input._key, { type: event.target.value as InputType })} aria-label={`Type for ${rowLabel}`} className={fieldClass}>
                      {(Object.keys(TYPE_LABELS) as InputType[]).map((type) => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}
                    </select>
                    {input.type === 'select' ? <p className="mt-1 text-xs text-zinc-400">{(input.options || []).length} choices</p> : null}
                  </td>
                  <td className="px-4 py-2.5">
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
                  <td className="px-4 py-2.5 text-right">
                    <button type="button" onClick={() => remove(input._key)} aria-label={`Remove input ${rowLabel}`} className={iconButtonClass}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
