'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';

import { DraftComponent, fieldClass, parseBandLimit } from './draft';
import type { NewContribution } from './editing';

type AddContributionFormProps = {
  earnings: DraftComponent[];
  onAdd: (contribution: NewContribution) => void;
  onCancel: () => void;
};

/** Pension, social security, health: a percentage of pay, without writing a formula. */
export default function AddContributionForm({ earnings, onAdd, onCancel }: AddContributionFormProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  const percentRef = useRef<HTMLInputElement>(null);
  const ceilingRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [paidBy, setPaidBy] = useState<NewContribution['paidBy']>('employee');
  const [percent, setPercent] = useState('');
  const [of, setOf] = useState('gross');
  const [ceiling, setCeiling] = useState('');
  const [beforeTax, setBeforeTax] = useState(false);
  const [payee, setPayee] = useState('');
  const [error, setError] = useState<{ field: 'name' | 'percent' | 'ceiling'; message: string } | null>(null);

  useEffect(() => { nameRef.current?.focus(); }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const rate = Number(percent);
    const limit = parseBandLimit(ceiling);
    if (!name.trim()) {
      setError({ field: 'name', message: 'Enter a name, for example Pension.' });
      nameRef.current?.focus();
    } else if (!percent.trim() || !(rate > 0 && rate <= 100)) {
      setError({ field: 'percent', message: 'Enter a percentage above 0, up to 100.' });
      percentRef.current?.focus();
    } else if (!limit.ok) {
      setError({ field: 'ceiling', message: 'Enter an amount, or leave it blank.' });
      ceilingRef.current?.focus();
    } else {
      onAdd({ name, paidBy, percent: rate, of, ceiling: limit.value, beforeTax, payee });
    }
  };
  const errorFor = (field: string) => (error?.field === field ? <span id={`add-contribution-${field}`} className="mt-1 block text-xs text-red-300">{error.message}</span> : null);
  const invalid = (field: string) => ({ 'aria-invalid': error?.field === field, 'aria-describedby': error?.field === field ? `add-contribution-${field}` : undefined });

  return (
    <form onSubmit={submit} noValidate aria-label="Add a percentage contribution" className="border-b border-zinc-800 bg-zinc-950/40 px-5 py-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm text-zinc-300">
          Name
          <input ref={nameRef} value={name} onChange={(event) => { setName(event.target.value); setError(null); }} placeholder="Pension" {...invalid('name')} className={`${fieldClass} mt-1`} />
          {errorFor('name')}
        </label>
        <label className="text-sm text-zinc-300">
          Who pays it
          <select value={paidBy} onChange={(event) => setPaidBy(event.target.value as NewContribution['paidBy'])} className={`${fieldClass} mt-1`}>
            <option value="employee">The employee, from their pay</option>
            <option value="employer">The company, on top of pay</option>
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          Paid to (optional)
          <input value={payee} onChange={(event) => setPayee(event.target.value)} placeholder="Pension fund" className={`${fieldClass} mt-1`} />
        </label>
        <label className="text-sm text-zinc-300">
          Percentage
          <input ref={percentRef} inputMode="decimal" value={percent} onChange={(event) => { setPercent(event.target.value.replace(/[^\d.]/g, '')); setError(null); }} placeholder="6" {...invalid('percent')} className={`${fieldClass} mt-1 text-right font-mono tabular-nums`} />
          {errorFor('percent')}
        </label>
        <label className="text-sm text-zinc-300">
          Of which pay
          <select value={of} onChange={(event) => setOf(event.target.value)} className={`${fieldClass} mt-1`}>
            <option value="gross">All pay</option>
            <option value="gross_taxable">All taxable pay</option>
            {earnings.map((line) => <option key={line._key} value={line.code}>{line.name || line.code} only</option>)}
          </select>
        </label>
        <label className="text-sm text-zinc-300">
          Only on pay up to (optional)
          <input ref={ceilingRef} inputMode="decimal" value={ceiling} onChange={(event) => { setCeiling(event.target.value); setError(null); }} placeholder="No limit" {...invalid('ceiling')} className={`${fieldClass} mt-1 text-right font-mono tabular-nums`} />
          {errorFor('ceiling') || <span className="mt-1 block text-xs text-zinc-400">Per pay period.</span>}
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" className="inline-flex min-h-10 items-center rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">Add contribution</button>
        <button type="button" onClick={onCancel} className="inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium text-zinc-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Cancel</button>
        {paidBy === 'employee' ? (
          <label className="inline-flex min-h-10 items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={beforeTax} onChange={(event) => setBeforeTax(event.target.checked)} className="h-6 w-6 accent-amber-500" /> Take it off before tax is worked out
          </label>
        ) : null}
      </div>
    </form>
  );
}
