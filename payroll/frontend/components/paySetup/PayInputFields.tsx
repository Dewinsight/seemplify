'use client';

import { EyeOff } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import type { FieldError, InputDef } from '@/lib/payTemplates';

type PayInputFieldsProps = {
  inputs: InputDef[];
  values: Record<string, string>;
  errors: Map<string, FieldError>;
  currency: string;
  disabled?: boolean;
  onChange: (key: string, value: string) => void;
};

export function payInputId(key: string) {
  return `pay-input-${key}`;
}

/**
 * The employee's template inputs, generated from the template's
 * employee-scope InputDefs (spec 4.1 / 10.2). Run-scope inputs (bonus,
 * arrears) are entered on each payroll run, so they are not here.
 * Values stay strings: money is never turned into a float in the browser.
 */
export default function PayInputFields({ inputs, values, errors, currency, disabled = false, onChange }: PayInputFieldsProps) {
  if (inputs.length === 0) {
    return <p className="text-sm text-zinc-400">This template has no inputs to fill in for each employee.</p>;
  }
  return (
    <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
      {inputs.map((input) => {
        const id = payInputId(input.key);
        const error = errors.get(input.key);
        const hintId = `${id}-hint`;
        const errorId = `${id}-error`;
        const hasDefault = input.defaultValue !== undefined && input.defaultValue !== null && String(input.defaultValue) !== '';
        const required = Boolean(input.required) && !hasDefault;
        const hint = input.type === 'money'
          ? `Amount in ${currency} per month, for example 250000.00`
          : input.type === 'date' ? 'Date' : hasDefault ? `Leave blank to use ${String(input.defaultValue)}` : '';
        const describedBy = [hint || input.sensitive ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined;
        const common = {
          id,
          name: input.key,
          value: values[input.key] ?? '',
          disabled,
          required,
          'aria-invalid': Boolean(error),
          'aria-describedby': describedBy,
        } as const;
        return (
          <div key={input.key} className="min-w-0">
            <label htmlFor={id} className="flex items-center gap-1.5 text-sm font-medium text-zinc-200">
              {input.label || input.key}
              {required ? <span aria-hidden="true" className="text-amber-300">*</span> : null}
              {required ? <span className="sr-only">(required)</span> : null}
            </label>
            {input.type === 'select' ? (
              <select {...common} onChange={(event) => onChange(input.key, event.target.value)} className={`${fieldClass} mt-1.5 min-h-11`}>
                <option value="">{required ? 'Choose…' : 'None'}</option>
                {(input.options || []).map((option) => <option key={option.value} value={option.value}>{option.label || option.value}</option>)}
              </select>
            ) : input.type === 'money' ? (
              <div className="relative mt-1.5">
                <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center font-mono text-xs text-zinc-400">{currency}</span>
                <input
                  {...common}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  onChange={(event) => onChange(input.key, event.target.value)}
                  className={`${fieldClass} min-h-11 pl-12 text-right font-mono tabular-nums`}
                />
              </div>
            ) : (
              <input
                {...common}
                type={input.type === 'date' ? 'date' : 'text'}
                inputMode={input.type === 'number' ? 'decimal' : undefined}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => onChange(input.key, event.target.value)}
                className={`${fieldClass} mt-1.5 min-h-11 ${input.type === 'number' ? 'text-right font-mono tabular-nums' : ''}`}
              />
            )}
            {hint || input.sensitive ? (
              <p id={hintId} className="mt-1 flex items-center gap-1 text-xs text-zinc-400">
                {input.sensitive ? <><EyeOff className="h-3 w-3 shrink-0" aria-hidden="true" /> Hidden in lists and exports.{hint ? ' ' : ''}</> : null}
                {hint}
              </p>
            ) : null}
            {error ? <p id={errorId} className="mt-1 text-sm text-red-300">{error.message}</p> : null}
          </div>
        );
      })}
    </div>
  );
}
