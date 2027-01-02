'use client';

import { InputHTMLAttributes, useId, useState } from 'react';
import { flushSync } from 'react-dom';
import { Plus, Trash2 } from '@/components/SeemplifyIcons';

import { PERIODS_PER_YEAR } from '@/lib/payTemplates';
import type { FieldError, PayFrequency, TaxBand, TaxConfig, TaxMethod } from '@/lib/payTemplates';
import { BAND_LIMIT_MESSAGE, DraftComponent, fieldClass, focusFirstOf, iconButtonClass, monoFieldClass, parseBandLimit } from './draft';
import { parseTaxable, taxableFormula } from './editing';

type TaxEditorProps = {
  component: DraftComponent;
  /** The other pay lines, to tick what comes off before tax. */
  lines: DraftComponent[];
  payFrequency: PayFrequency;
  errors: FieldError[];
  onChange: (tax: TaxConfig) => void;
};


/**
 * Keeps the text being typed ("17." on the way to "17.5") while the parent
 * holds a number. Shows the parent's value whenever the two disagree.
 */
function RateInput({ value, onValue, ...props }: { value: number; onValue: (value: number) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [text, setText] = useState(String(value));
  const parsed = Number(text);
  const shown = text !== '' && Number.isFinite(parsed) && parsed === value ? text : String(value);
  return (
    <input
      {...props}
      inputMode="decimal"
      value={shown}
      onChange={(event) => {
        const next = event.target.value.replace(/[^\d.]/g, '');
        setText(next);
        onValue(Number(next) || 0);
      }}
    />
  );
}

const grouped = (value: number | null) => (value === null ? '' : String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ','));

export default function TaxEditor({ component, lines, payFrequency, errors, onChange }: TaxEditorProps) {
  const id = useId();
  const tax: TaxConfig = component.tax || { taxableFormula: '', bands: [], method: 'cumulative' };
  const label = component.name || component.code;
  const errorId = `${id}-errors`;
  // Bands are stored per year. Many countries publish them per month, so HR can type them that way.
  const [limitsPer, setLimitsPer] = useState<'year' | 'period'>('year');
  const perLimit = limitsPer === 'year' ? 1 : PERIODS_PER_YEAR[payFrequency];
  const periodWord = payFrequency === 'monthly' ? 'month' : payFrequency === 'weekly' ? 'week' : 'two weeks';
  const toShown = (value: number | null) => (value === null ? null : Math.round((value / perLimit) * 100) / 100);
  const [writing, setWriting] = useState(false);
  const simple = writing ? null : parseTaxable(tax.taxableFormula);
  const reliefs = lines.filter((line) => line.code && (line.kind === 'deduction' || line.kind === 'info'));
  const readable = simple !== null && simple.less.every((code) => reliefs.some((line) => line.code === code));
  const set = (patch: Partial<TaxConfig>) => onChange({ ...tax, ...patch });
  const setBand = (index: number, patch: Partial<TaxBand>) => set({ bands: tax.bands.map((band, i) => (i === index ? { ...band, ...patch } : band)) });
  const removeBandId = (index: number) => `${id}-remove-band-${index}`;
  const removeBand = (index: number) => {
    const count = tax.bands.length;
    flushSync(() => set({ bands: tax.bands.filter((_, i) => i !== index) }));
    focusFirstOf([index < count - 1 ? removeBandId(index) : null, index > 0 ? removeBandId(index - 1) : null, `${id}-add-band`]);
  };
  const addBand = () => {
    const bands = [...tax.bands];
    const last = bands[bands.length - 1];
    // A new band goes before the open-ended top band.
    if (last && last.upTo === null) bands.splice(bands.length - 1, 0, { upTo: 0, rate: last.rate });
    else bands.push({ upTo: null, rate: 0 });
    set({ bands });
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="border-t border-zinc-800 px-5 py-5">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-amber-400" aria-hidden="true" />
        <h3 id={`${id}-heading`} className="text-sm font-semibold text-zinc-100">Tax: {label}</h3>
        <span className="font-mono text-xs text-zinc-400">{component.code}</span>
      </div>
      {errors.length ? (
        <ul id={errorId} className="mt-2 space-y-0.5 rounded-md border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-xs text-red-200">
          {errors.map((error) => <li key={`${error.code}-${error.message}`}>{error.message}</li>)}
        </ul>
      ) : null}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {simple && readable ? (
          <fieldset className="text-sm text-zinc-300">
            <legend>Pay that is taxed</legend>
            <select aria-label={`Pay that is taxed for ${label}`} value={simple.base} onChange={(event) => set({ taxableFormula: taxableFormula({ ...simple, base: event.target.value as 'gross' | 'gross_taxable' }) })} className={`${fieldClass} mt-1`}>
              <option value="gross_taxable">Pay lines ticked as taxable</option>
              <option value="gross">All pay</option>
            </select>
            {reliefs.length ? <p className="mt-3 text-xs text-zinc-400">Take these off before working out tax:</p> : null}
            <div className="mt-1 flex flex-wrap gap-x-5">
              {reliefs.map((line) => (
                <label key={line._key} className="inline-flex min-h-10 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={simple.less.includes(line.code)}
                    onChange={(event) => set({ taxableFormula: taxableFormula({ ...simple, less: event.target.checked ? [...simple.less, line.code] : simple.less.filter((code) => code !== line.code) }) })}
                    className="h-6 w-6 accent-amber-500"
                  />
                  {line.name || line.code}
                </label>
              ))}
            </div>
            <button type="button" onClick={() => setWriting(true)} className="min-h-10 text-xs font-medium text-amber-300 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Write a formula instead</button>
          </fieldset>
        ) : <label className="text-sm text-zinc-300">
          Pay that is taxed
          <input
            value={tax.taxableFormula}
            onChange={(event) => set({ taxableFormula: event.target.value })}
            aria-invalid={errors.length > 0}
            aria-describedby={errors.length ? errorId : undefined}
            spellCheck={false}
            className={`${monoFieldClass} mt-1`}
          />
          <span className="mt-1 block text-xs text-zinc-400">Gross pay, less what comes off before tax, such as pension and rent relief. Example: <code className="font-mono">gross - pension_ee - rent_relief</code>.</span>
        </label>}
        <label className="text-sm text-zinc-300">
          Who pays no tax
          <input
            value={tax.exemptWhenFormula || ''}
            onChange={(event) => set({ exemptWhenFormula: event.target.value })}
            placeholder="Leave blank if no one is exempt"
            spellCheck={false}
            className={`${monoFieldClass} mt-1`}
          />
          <span className="mt-1 block text-xs text-zinc-400">Staff who match this pay no tax. <code className="font-mono">gross * 12 &lt;= 840000</code> means anyone paid 840,000 a year or less.</span>
        </label>
        <fieldset className="text-sm text-zinc-300">
          <legend>How tax is worked out each time people are paid</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {([
              ['cumulative', 'Across the year', 'Counts pay and tax so far this year, so a one-off bonus is not over-taxed.'],
              ['annualized', 'Each pay period on its own', 'Treats every pay period as if the whole year were the same. A one-off bonus is taxed more.'],
            ] as [TaxMethod, string, string][]).map(([value, title, hint]) => (
              <label key={value} className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2.5 ${tax.method === value ? 'border-amber-500/70 bg-amber-500/10' : 'border-zinc-700'}`}>
                <input type="radio" name={`${id}-method`} value={value} checked={tax.method === value} onChange={() => set({ method: value })} className="mt-1 h-6 w-6 shrink-0 accent-amber-500" />
                <span><span className="block font-medium text-zinc-100">{title}</span><span className="block text-xs text-zinc-400">{hint}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        {tax.method === 'cumulative' ? (
          <label className="flex items-start gap-3 self-end text-sm text-zinc-300">
            <input type="checkbox" checked={Boolean(tax.allowRefund)} onChange={(event) => set({ allowRefund: event.target.checked })} className="mt-0.5 h-6 w-6 shrink-0 accent-amber-500" />
            <span>Give tax back when too much was taken<span className="block text-xs text-zinc-400">If this is off, tax for that pay period is 0 and later ones even it out.</span></span>
          </label>
        ) : null}
      </div>

      <div className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h4 className="text-sm font-medium text-zinc-200">Tax bands</h4>
          <label className="ml-auto flex items-center gap-2 text-xs text-zinc-400">
            Limits are for
            <select value={limitsPer} onChange={(event) => { set({ bands: tax.bands.map((band) => (band.draftText !== undefined && parseBandLimit(band.draftText).ok ? { ...band, draftText: undefined } : band)) }); setLimitsPer(event.target.value as 'year' | 'period'); }} aria-label={`Tax band limits for ${label} are for`} className={`${fieldClass} min-h-10 w-auto`}>
              <option value="year">a year</option>
              <option value="period">{payFrequency === 'bi-weekly' ? 'two weeks' : `a ${periodWord}`}</option>
            </select>
          </label>
          <button id={`${id}-add-band`} type="button" onClick={addBand} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:border-amber-500/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add band
          </button>
        </div>
        {/* On a phone each band is two lines, so the limit has room for its digits. */}
        <table className="mt-2 block w-full max-w-xl text-left text-sm sm:table">
          <caption className="sr-only">Tax bands for {label}</caption>
          <thead className="block text-xs uppercase tracking-wide text-zinc-400 sm:table-header-group">
            <tr className="grid grid-cols-[minmax(0,1fr)_5rem_2.5rem] sm:table-row">
              <th scope="col" className="hidden py-2 pr-3 font-medium sm:table-cell">Band</th>
              <th scope="col" className="py-2 pr-3 font-medium">Up to</th>
              <th scope="col" className="py-2 pr-3 font-medium">Rate %</th>
              <th scope="col" className="py-2"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className="block divide-y divide-zinc-800/80 sm:table-row-group">
            {tax.bands.map((band, index) => {
              const from = index === 0 ? 0 : tax.bands[index - 1].upTo;
              // While the typed text isn't a number, keep it on screen (with an
              // error) instead of quietly turning the band into "No limit".
              const invalid = band.draftText !== undefined && !parseBandLimit(band.draftText).ok;
              const limitErrorId = `${id}-band-${index}-error`;
              return (
                <tr key={index} className="grid grid-cols-[minmax(0,1fr)_5rem_2.5rem] align-top sm:table-row">
                  <td className="col-span-3 pr-3 pt-3 font-mono text-xs tabular-nums text-zinc-400 sm:py-2 sm:pt-4">{index + 1}. from {grouped(toShown(from)) || '0'}</td>
                  <td className="py-2 pr-3">
                    <input
                      inputMode="decimal"
                      value={band.draftText ?? grouped(toShown(band.upTo))}
                      onChange={(event) => {
                        const parsed = parseBandLimit(event.target.value);
                        setBand(index, parsed.ok
                          ? { upTo: parsed.value === null ? null : Math.round(parsed.value * perLimit * 100) / 100, draftText: event.target.value }
                          : { draftText: event.target.value });
                      }}
                      onBlur={() => {
                        // Tidy a valid limit back to "1,200,000"; leave an invalid one for HR to fix.
                        if (band.draftText !== undefined && parseBandLimit(band.draftText).ok) setBand(index, { draftText: undefined });
                      }}
                      placeholder="No limit"
                      aria-label={`Band ${index + 1} upper limit, for ${limitsPer === 'year' ? 'a year' : payFrequency === 'bi-weekly' ? 'two weeks' : `a ${periodWord}`}. Leave blank for no limit.`}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? limitErrorId : undefined}
                      className={`${monoFieldClass} text-right tabular-nums`}
                    />
                    {invalid ? <p id={limitErrorId} className="mt-1 max-w-[16rem] text-xs text-red-300">{BAND_LIMIT_MESSAGE}</p> : null}
                  </td>
                  <td className="py-2 pr-3">
                    <RateInput
                      value={band.rate}
                      onValue={(rate) => setBand(index, { rate })}
                      aria-label={`Band ${index + 1} rate in percent`}
                      className={`${fieldClass} max-w-24 text-right font-mono tabular-nums`}
                    />
                  </td>
                  <td className="py-2 text-right">
                    <button id={removeBandId(index)} type="button" onClick={() => removeBand(index)} disabled={tax.bands.length <= 1} aria-label={`Remove band ${index + 1}`} className={iconButtonClass}>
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
