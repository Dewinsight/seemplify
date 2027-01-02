'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, Calculator } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { formatMoneyString, KIND_LABELS, MONTH_NAMES as MONTHS } from '@/lib/payTemplates';
import { EmployeePreview, OpeningYtdDraft, previewPaySetupEmployee, toPaySetupError } from '@/lib/paySetup';
import { BusyMark } from '@/components/BusyMark';

type EmployeePreviewPanelProps = {
  userId: string;
  templateId: string;
  payInputs: Record<string, string>;
  openingYtd: OpeningYtdDraft | null;
  taxYearStartMonth: number;
  /** Weekly pay, or a tax year that starts mid-month, goes by payment date. */
  byPaymentDate?: boolean;
};

const TOTAL_ROWS: Array<{ key: 'gross' | 'deductions' | 'tax' | 'net' | 'employerCost'; label: string; strong?: boolean }> = [
  { key: 'gross', label: 'Gross pay' },
  { key: 'deductions', label: 'Deductions' },
  { key: 'tax', label: 'Tax' },
  { key: 'net', label: 'Net pay', strong: true },
  { key: 'employerCost', label: 'Employer cost' },
];

/**
 * What this employee's pay would be for one month, from the form as it is
 * now (saved or not). The server runs the same engine payroll uses. Never
 * saves anything. Payslips already approved this year are counted from
 * phase 4 (runs); until then month 1 of the tax year shows a regular month.
 */
export default function EmployeePreviewPanel({ userId, templateId, payInputs, openingYtd, taxYearStartMonth, byPaymentDate = false }: EmployeePreviewPanelProps) {
  const [period, setPeriod] = useState(() => ({ year: new Date().getFullYear(), month: taxYearStartMonth }));
  const [paymentDate, setPaymentDate] = useState('');
  const [result, setResult] = useState<EmployeePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState('');
  const requestKey = JSON.stringify({ userId, templateId, payInputs, openingYtd, period: byPaymentDate ? (paymentDate ? { ...period, paymentDate } : undefined) : period });

  // Recalculate on the server (an external system) shortly after edits stop;
  // an older answer can never land after a newer one (abort + cleanup).
  useEffect(() => {
    const body = JSON.parse(requestKey) as { userId: string; templateId: string; payInputs: Record<string, string>; openingYtd: OpeningYtdDraft | null; period?: { year: number; month: number; paymentDate?: string } };
    if (!body.templateId) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const preview = await previewPaySetupEmployee(body.userId, {
          templateId: body.templateId, payInputs: body.payInputs, openingYtd: body.openingYtd, period: body.period,
        }, controller.signal);
        setResult(preview);
        setRequestError('');
      } catch (error) {
        if (controller.signal.aborted) return;
        setRequestError(toPaySetupError(error, 'The preview could not be calculated.').message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 400);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [requestKey]);

  // An aborted request leaves `loading` set; without a template nothing is
  // loading, so the spinner never sticks (review N-9).
  const busy = loading && Boolean(templateId);
  const currency = result?.template.currency || '';
  const visibleLines = (result?.lines || []).filter((line) => line.kind !== 'earning' || line.amountMinor !== 0);
  const years = [period.year - 1, period.year, period.year + 1];

  return (
    <section aria-labelledby="pay-preview-title" className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 xl:sticky xl:top-6">
      <div className="flex items-center justify-between gap-3">
        <h2 id="pay-preview-title" className="flex items-center gap-2 text-base font-semibold text-zinc-100">
          <Calculator className="h-4 w-4 text-amber-300" aria-hidden="true" /> Pay preview
        </h2>
        {busy ? <BusyMark className="h-4 w-4 text-zinc-400" aria-label="Calculating" /> : null}
      </div>
      {byPaymentDate ? (
        <label className="mt-3 block text-xs text-zinc-400">
          Payment date
          <input type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} className={`${fieldClass} mt-1 min-h-11`} />
          <span className="mt-1 block">Leave blank for the first pay period of the tax year.</span>
        </label>
      ) : <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="text-xs text-zinc-400">
          Month
          <select value={period.month} onChange={(event) => setPeriod({ ...period, month: Number(event.target.value) })} className={`${fieldClass} mt-1 min-h-11`}>
            {MONTHS.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
          </select>
        </label>
        <label className="text-xs text-zinc-400">
          Year
          <select value={period.year} onChange={(event) => setPeriod({ ...period, year: Number(event.target.value) })} className={`${fieldClass} mt-1 min-h-11`}>
            {years.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </label>
      </div>}
      <p className="mt-2 text-xs text-zinc-400">Uses the form as it is now, saved or not. Payslips from earlier runs this year are not counted yet.</p>

      {!templateId ? <p className="mt-4 text-sm text-zinc-400">Choose a pay template to see a preview.</p> : null}
      {requestError ? <p role="alert" className="mt-4 rounded-md border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-sm text-red-200">{requestError}</p> : null}

      {templateId && result ? (
        <div aria-live="polite" aria-busy={busy} className={busy ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
          {result.errors.length > 0 ? (
            <div className="mt-4 rounded-md border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-3 py-2 text-sm text-amber-100">
              <p className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4" aria-hidden="true" /> Can’t calculate yet</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {result.errors.map((error) => <li key={`${error.path}-${error.message}`}>{error.message}</li>)}
              </ul>
            </div>
          ) : null}
          {result.totals ? (
            <dl className="mt-4 divide-y divide-zinc-800 rounded-lg border border-zinc-800">
              {TOTAL_ROWS.map((row) => (
                <div key={row.key} className={`flex items-baseline justify-between gap-3 px-3 py-2 ${row.strong ? 'bg-zinc-900' : ''}`}>
                  <dt className={row.strong ? 'text-sm font-semibold text-zinc-100' : 'text-sm text-zinc-400'}>{row.label}</dt>
                  <dd data-testid={`preview-total-${row.key}`} className={`font-mono tabular-nums ${row.strong ? 'text-base font-semibold text-zinc-100' : 'text-sm text-zinc-200'}`}>
                    {formatMoneyString(result.totals?.[row.key], currency)}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {visibleLines.length > 0 ? (
            <details className="mt-3 group">
              <summary className="flex min-h-11 cursor-pointer items-center rounded-md px-1 text-sm font-medium text-zinc-300 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                Every line ({visibleLines.length})
              </summary>
              <table className="mt-1 w-full text-sm">
                <caption className="sr-only">Pay lines for {byPaymentDate ? 'this pay period' : `${MONTHS[period.month - 1]} ${period.year}`}</caption>
                <thead className="sr-only"><tr><th scope="col">Line</th><th scope="col">Amount</th></tr></thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {visibleLines.map((line) => (
                    <tr key={line.code}>
                      <th scope="row" className="py-1.5 pr-2 text-left font-normal text-zinc-300">
                        {line.name}<span className="ml-1.5 text-xs text-zinc-400">{KIND_LABELS[line.kind]}</span>
                      </th>
                      <td className="py-1.5 text-right font-mono tabular-nums text-zinc-200">{formatMoneyString(line.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
