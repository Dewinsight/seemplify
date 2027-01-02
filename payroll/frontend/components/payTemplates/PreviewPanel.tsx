'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Calculator, RotateCcw } from '@/components/SeemplifyIcons';

import {
  EditablePayTemplate,
  formatMoneyString,
  hasNoMinorUnit,
  KIND_LABELS,
  MONTH_NAMES,
  paidByMonth,
  previewPayTemplate,
  PreviewLine,
  PreviewResult,
  SAMPLE_EMPLOYEE_INPUTS,
  toApiError,
} from '@/lib/payTemplates';
import { KIND_MARKER } from './ComponentsTable';
import { fieldClass } from './draft';
import { orderInputsByLines, plainMessage } from './editing';
import { BusyMark } from '@/components/BusyMark';

type PreviewPanelProps = {
  templateId: string;
  payload: EditablePayTemplate;
};

/** The Nigerian sample has every field the Nigeria starter asks for; elsewhere, just a basic salary. */
const sampleFor = (template: EditablePayTemplate): Record<string, string> => (template.countryCode === 'NG' || (!template.countryCode && template.currency === 'NGN')
  ? { ...SAMPLE_EMPLOYEE_INPUTS }
  : { basic: hasNoMinorUnit(template.currency) ? '500000' : '5000.00' });

function TraceView({ line }: { line: PreviewLine }) {
  if (!line.trace) return null;
  const trace = line.trace as Record<string, unknown>;
  const values = (trace.values || trace.taxableValues) as Record<string, string> | undefined;
  const rows = Object.entries(trace).filter(([key, value]) => (
    !['values', 'taxableValues', 'rounding', 'exemptValues'].includes(key) && value !== null && typeof value !== 'object'
  ));
  return (
    <div className="mt-2 space-y-2 rounded-md bg-zinc-950 px-3 py-2 font-mono text-[11px] leading-5 text-zinc-300">
      {values && Object.keys(values).length ? (
        <p><span className="text-zinc-400">with </span>{Object.entries(values).map(([key, value]) => `${key} = ${value}`).join(', ')}</p>
      ) : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3">
        {rows.map(([key, value]) => (
          <div key={key} className="contents"><dt className="text-zinc-400">{key}</dt><dd className="break-all">{String(value)}</dd></div>
        ))}
      </dl>
    </div>
  );
}

export default function PreviewPanel({ templateId, payload }: PreviewPanelProps) {
  const [inputs, setInputs] = useState<Record<string, string>>(() => sampleFor(payload));
  const [period, setPeriod] = useState({ year: new Date().getFullYear(), month: 1 });
  const [paymentDate, setPaymentDate] = useState('');
  const byMonth = paidByMonth(payload);
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState('');

  const templateKey = useMemo(() => JSON.stringify(payload), [payload]);
  const inputKey = JSON.stringify({ inputs, period: byMonth ? period : paymentDate ? { paymentDate } : undefined });

  // Recalculate on the server (the external system) shortly after edits stop.
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const template = JSON.parse(templateKey) as EditablePayTemplate;
        const { inputs: values, period: when } = JSON.parse(inputKey) as { inputs: Record<string, string>; period?: { year: number; month: number } | { paymentDate: string } };
        const employeeKeys = new Set(template.inputs.filter((input) => input.scope === 'employee').map((input) => input.key));
        const employeeInputs: Record<string, string> = {};
        const runInputs: Record<string, string> = {};
        for (const [key, value] of Object.entries(values)) {
          if (value === '') continue;
          if (employeeKeys.has(key)) employeeInputs[key] = value; else runInputs[key] = value;
        }
        const next = await previewPayTemplate(templateId, { template, inputs: employeeInputs, runInputs, period: when }, controller.signal);
        setResult(next);
        setRequestError('');
      } catch (error) {
        if (controller.signal.aborted) return;
        setRequestError(toApiError(error, 'The preview could not be calculated.').message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [templateId, templateKey, inputKey]);

  const currency = result?.totals?.currency || payload.currency;
  const visibleInputs = orderInputsByLines(payload.inputs, payload.components).filter((input) => input.type !== 'date');

  return (
    <aside aria-labelledby="preview-heading" className="rounded-xl border border-amber-500/30 bg-zinc-900/70 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto">
      <div className="flex items-start justify-between gap-3 border-b border-zinc-800 px-5 py-4">
        <div>
          <h2 id="preview-heading" className="flex items-center gap-2 text-base font-semibold text-zinc-100">
            <Calculator className="h-4 w-4 text-amber-400" aria-hidden="true" /> Preview pay
          </h2>
          <p className="mt-1 text-xs text-zinc-400">Try sample figures, including unsaved edits. Nothing is saved.</p>
        </div>
        {loading ? <BusyMark className="mt-1 h-4 w-4 text-amber-400" aria-hidden="true" /> : null}
      </div>


      <div className="px-5 py-4">
        {/* One short sentence for screen readers instead of re-reading every total on each edit. */}
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {!loading && result?.totals ? `Net pay ${formatMoneyString(result.totals.net, currency)}. Tax ${formatMoneyString(result.totals.tax)}.${result.errors.length ? ` ${result.errors.length} ${result.errors.length === 1 ? 'problem' : 'problems'} to fix.` : ''}` : ''}
        </p>
        {requestError ? <p role="alert" className="rounded-md border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-sm text-red-200">{requestError}</p> : null}
        {result?.totals ? (
          <div>
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-zinc-800 bg-zinc-800 text-sm">
              {([
                ['Gross pay', result.totals.gross],
                ['Deductions', result.totals.deductions],
                ['Tax', result.totals.tax],
                ['Employer cost', result.totals.employerCost],
              ] as const).map(([label, value]) => (
                <div key={label} className="bg-zinc-950 px-3 py-2.5">
                  <dt className="text-xs text-zinc-400">{label}</dt>
                  <dd className="mt-0.5 text-right font-mono tabular-nums text-zinc-100">{formatMoneyString(value)}</dd>
                </div>
              ))}
              <div className="col-span-2 bg-amber-500/10 px-3 py-3">
                <dt className="text-xs font-medium uppercase tracking-wide text-amber-300">Net pay</dt>
                <dd className="mt-0.5 text-right font-mono text-2xl font-semibold tabular-nums text-amber-200">{formatMoneyString(result.totals.net, currency)}</dd>
              </div>
            </dl>
          </div>
        ) : null}

        {result && (result.errors.length || result.warnings.length) ? (
          <div className="mt-4 space-y-2">
            {result.errors.length ? (
              <div className="rounded-md border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-sm text-red-200">
                <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> This pay can’t be run yet</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{result.errors.map((error) => <li key={`${error.code}-${error.message}`}>{plainMessage(error, payload.components)}</li>)}</ul>
              </div>
            ) : null}
            {result.warnings.length ? (
              <div className="rounded-md border border-amber-500/40 pt-tone-warning bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
                <p className="font-medium">Check these</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{result.warnings.map((warning) => <li key={`${warning.code}-${warning.message}`}>{warning.message}</li>)}</ul>
              </div>
            ) : null}
          </div>
        ) : null}

        {result?.lines.length ? (
          <table className="mt-4 w-full text-sm">
            <caption className="sr-only">Every pay line for the sample employee</caption>
            <thead className="sr-only"><tr><th scope="col">Line</th><th scope="col">Amount</th></tr></thead>
            <tbody>
              {result.lines.map((line) => (
                <tr key={line.code} className="border-t border-zinc-800/70 align-top first:border-t-0">
                  <td className="py-2 pr-2" colSpan={1}>
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-start gap-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${KIND_MARKER[line.kind]}`} aria-hidden="true" />
                        <span>
                          <span className="text-zinc-100">{line.name}</span>
                          <span className="block text-[11px] text-zinc-400">{KIND_LABELS[line.kind]}{line.base !== null ? ` · on ${formatMoneyString(line.base)}` : ''} · <span className="underline decoration-dotted group-open:no-underline">how it’s worked out</span></span>
                        </span>
                      </summary>
                      <TraceView line={line} />
                    </details>
                  </td>
                  <td className={`py-2 text-right font-mono tabular-nums ${line.kind === 'info' ? 'text-zinc-400' : 'text-zinc-100'}`}>
                    {(line.kind === 'deduction' || line.kind === 'tax') && line.amountMinor !== 0 ? '−' : ''}{formatMoneyString(line.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
      <form className="border-t border-zinc-800 px-5 py-4" onSubmit={(event) => event.preventDefault()} aria-label="Sample employee">
        <h3 className="mb-3 text-sm font-medium text-zinc-200">Sample employee</h3>
        <div className="grid grid-cols-2 gap-3">
          {byMonth ? <><label className="text-xs text-zinc-400">Month
            <select value={period.month} onChange={(event) => setPeriod({ ...period, month: Number(event.target.value) })} className={`${fieldClass} mt-1`}>
              {MONTH_NAMES.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
            </select>
          </label>
          <label className="text-xs text-zinc-400">Year
            <input inputMode="numeric" value={period.year} onChange={(event) => setPeriod({ ...period, year: Number(event.target.value.replace(/\D/g, '')) || period.year })} className={`${fieldClass} mt-1 font-mono`} />
          </label></> : (
            <label className="col-span-2 text-xs text-zinc-400">Payment date
              <input type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} className={`${fieldClass} mt-1`} />
              <span className="mt-1 block">Leave blank for the first pay period of the tax year.</span>
            </label>
          )}
          {visibleInputs.map((input) => (
            <label key={input.key} className="text-xs text-zinc-400">
              {input.label || input.key}{input.scope === 'run' ? <span className="text-zinc-400"> (this run)</span> : null}
              {input.type === 'select' ? (
                <select value={inputs[input.key] ?? ''} onChange={(event) => setInputs({ ...inputs, [input.key]: event.target.value })} className={`${fieldClass} mt-1`}>
                  <option value="">Not set</option>
                  {(input.options || []).map((option) => <option key={option.value} value={option.value}>{option.label || option.value}</option>)}
                </select>
              ) : (
                <input
                  inputMode={input.type === 'money' || input.type === 'number' ? 'decimal' : undefined}
                  value={inputs[input.key] ?? ''}
                  onChange={(event) => setInputs({ ...inputs, [input.key]: event.target.value })}
                  placeholder={input.type === 'money' ? '0.00' : ''}
                  className={`${fieldClass} mt-1 ${input.type === 'money' || input.type === 'number' ? 'text-right font-mono tabular-nums' : ''}`}
                />
              )}
            </label>
          ))}
        </div>
        <button type="button" onClick={() => { setInputs(sampleFor(payload)); setPeriod({ ...period, month: 1 }); setPaymentDate(''); }} className="mt-3 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-amber-300 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Use the sample employee
        </button>
      </form>
    </aside>
  );
}
