'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';

import { fieldClass } from './draft';
import type { NewAmount } from './editing';

type AddAmountFormProps = {
  onAdd: (amount: NewAmount) => void;
  onCancel: () => void;
};

/** One question set for an allowance or deduction; the input and the pay line are both made from it. */
export default function AddAmountForm({ onAdd, onCancel }: AddAmountFormProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<NewAmount['kind']>('earning');
  const [scope, setScope] = useState<NewAmount['scope']>('employee');
  const [taxable, setTaxable] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => { nameRef.current?.focus(); }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setError('Enter a name, for example Lunch allowance.');
      nameRef.current?.focus();
      return;
    }
    onAdd({ name, kind, scope, taxable });
  };

  return (
    <form onSubmit={submit} aria-label="Add an allowance or deduction" className="border-b border-zinc-800 bg-zinc-950/40 px-5 py-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm text-zinc-300">
          Name
          <input ref={nameRef} value={name} onChange={(event) => { setName(event.target.value); setError(''); }} placeholder="Lunch allowance" aria-invalid={Boolean(error)} aria-describedby={error ? 'add-amount-error' : undefined} className={`${fieldClass} mt-1`} />
          {error ? <span id="add-amount-error" className="mt-1 block text-xs text-red-300">{error}</span> : null}
        </label>
        <label className="text-sm text-zinc-300">
          What it does
          <select value={kind} onChange={(event) => setKind(event.target.value as NewAmount['kind'])} className={`${fieldClass} mt-1`}>
            <option value="earning">Adds to pay</option>
            <option value="deduction">Takes from pay</option>
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          When HR enters it
          <select value={scope} onChange={(event) => setScope(event.target.value as NewAmount['scope'])} className={`${fieldClass} mt-1`}>
            <option value="employee">Once for each employee</option>
            <option value="run">Every payroll run</option>
          </select>
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" className="inline-flex min-h-10 items-center rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">Add to template</button>
        <button type="button" onClick={onCancel} className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium text-zinc-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Cancel</button>
        {kind === 'earning' ? (
          <label className="inline-flex min-h-10 items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={taxable} onChange={(event) => setTaxable(event.target.checked)} className="h-6 w-6 accent-amber-500" /> Taxable
          </label>
        ) : null}
      </div>
    </form>
  );
}
