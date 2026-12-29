'use client';

import { Download } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { PayReportColumn, PayReportKey, REPORT_DESCRIPTIONS } from '@/lib/payReports';
import { PayReportsController, usePayReports } from './usePayReports';
import { BusyMark } from '@/components/BusyMark';

/**
 * Spec 9 reports on the Reports page. Pickers come from the API (locked runs
 * and employees of this organization); the rows come from the API capped at
 * 2,000 on screen, and the CSV/XLSX download always has every row.
 */

const REPORT_TITLES: Record<PayReportKey, string> = {
  payments: 'Payments',
  'component-totals': 'Component totals',
  'employee-history': 'Employee pay history',
  'annual-tax': 'Annual tax summary',
  'run-comparison': 'Run comparison',
};

const KEYS = Object.keys(REPORT_TITLES) as PayReportKey[];

const amount = new Intl.NumberFormat('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Display only: the API's exact decimal string, with thousands separators. */
function money(value: unknown) {
  if (value === '' || value === null || value === undefined) return '';
  const number = Number(value);
  return Number.isFinite(number) ? amount.format(number) : String(value);
}

function cell(column: PayReportColumn, value: unknown) {
  if (column.type === 'money') return money(value);
  if (value === null || value === undefined) return '';
  return String(value);
}

function years() {
  const now = new Date().getFullYear();
  return Array.from({ length: 6 }, (_, index) => String(now - index));
}

const labelClass = 'block text-sm font-medium text-zinc-200';

function Filters({ controller }: { controller: PayReportsController }) {
  const { key, filters, setFilter, options, report } = controller;
  const field = (name: string, label: string, input: JSX.Element) => (
    <div className="min-w-0">
      <label htmlFor={`report-${name}`} className={labelClass}>{label}</label>
      <div className="mt-1.5">{input}</div>
    </div>
  );
  const select = (name: string, choices: Array<{ value: string; label: string }>, blank: string) => (
    <select id={`report-${name}`} value={filters[name] ?? ''} onChange={(event) => setFilter(name, event.target.value)} className={fieldClass}>
      <option value="">{blank}</option>
      {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
    </select>
  );
  const month = (name: string, label: string) => field(name, label, (
    <input id={`report-${name}`} type="month" value={filters[name] ?? ''} onChange={(event) => setFilter(name, event.target.value)} className={fieldClass} />
  ));
  const year = (name: string, label: string) => field(name, label, select(name, years().map((value) => ({ value, label: value })), 'This year'));
  const runs = (options?.runs || []).map((run) => ({ value: run.id, label: `${run.label}${run.engine === 'legacy' ? ' (salary profiles)' : ''}` }));

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {key === 'payments' ? (
        <>
          {month('from', 'From')}
          {month('to', 'To')}
          {field('status', 'Run status', select('status', [
            { value: 'approved', label: 'Approved' }, { value: 'exported', label: 'Exported' }, { value: 'paid', label: 'Paid' },
            { value: 'processing_payment', label: 'Paying (salary-profile runs)' }, { value: 'partially_paid', label: 'Partly paid (salary-profile runs)' },
          ], 'Any approved run'))}
        </>
      ) : null}
      {key === 'component-totals' ? (
        <>
          {month('from', 'From')}
          {month('to', 'To')}
          {field('component', 'Component', select('component', report?.options?.components || [], 'All components'))}
          {field('payee', 'Payee', select('payee', report?.options?.payees || [], 'All payees'))}
        </>
      ) : null}
      {key === 'employee-history' ? (
        <>
          {field('employee', 'Employee', select('employee', (options?.employees || []).map((person) => ({ value: person.userId, label: person.employeeId ? `${person.name} (${person.employeeId})` : person.name })), 'Choose an employee'))}
          {year('year', 'Year')}
        </>
      ) : null}
      {key === 'annual-tax' ? year('taxYear', 'Tax year') : null}
      {key === 'run-comparison' ? (
        <>
          {field('runA', 'Run A (earlier)', select('runA', runs, 'Choose a run'))}
          {field('runB', 'Run B (later)', select('runB', runs, 'Choose a run'))}
        </>
      ) : null}
    </div>
  );
}

export default function PayReportsPanel() {
  const controller = usePayReports();
  const { key, choose, report, loading, refreshing, loadError, missing, downloading, downloadError, download, optionsError } = controller;

  return (
    <section aria-labelledby="pay-reports-title" className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5" data-testid="pay-reports">
      <div>
        <h2 id="pay-reports-title" className="text-lg font-semibold text-zinc-100">Payroll run reports</h2>
        <p className="mt-0.5 text-sm text-zinc-400">From approved, exported and paid runs, pay template and salary-profile runs alike.</p>
      </div>

      <div role="group" aria-label="Report" className="flex flex-wrap gap-2">
        {KEYS.map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={key === item}
            onClick={() => choose(item)}
            className={`min-h-11 rounded-lg border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
              key === item ? 'border-amber-500/60 bg-amber-500/15 text-amber-200' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500 hover:text-zinc-100'
            }`}
          >
            {REPORT_TITLES[item]}
          </button>
        ))}
      </div>
      <p className="text-sm text-zinc-400">{REPORT_DESCRIPTIONS[key]}</p>

      {optionsError ? <p role="alert" className="text-sm text-red-300">{optionsError}</p> : null}
      <Filters controller={controller} />

      <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-4">
        {(['csv', 'xlsx'] as const).map((format) => (
          <button
            key={format}
            type="button"
            onClick={() => void download(format)}
            disabled={Boolean(missing)}
            aria-disabled={Boolean(downloading) || Boolean(missing)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-progress"
          >
            {downloading === format ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
            Download {format.toUpperCase()}
          </button>
        ))}
        <span role="status" aria-live="polite" className="text-sm text-zinc-400">
          {refreshing ? 'Updating…' : report ? `${report.rowCount} ${report.rowCount === 1 ? 'row' : 'rows'}` : ''}
        </span>
      </div>
      {downloadError ? <p role="alert" className="text-sm text-red-300">{downloadError}</p> : null}

      {missing ? (
        <p className="rounded-lg border border-dashed border-zinc-700 px-4 py-6 text-center text-sm text-zinc-400">{missing}</p>
      ) : loading && !report ? (
        <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading the report</p>
      ) : loadError ? (
        <p role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">{loadError.message}</p>
      ) : report ? (
        <>
          {report.summary?.length ? (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {report.summary.map((item) => (
                <div key={item.label} className="rounded-lg border border-zinc-800 px-3 py-2">
                  <dt className="text-xs uppercase tracking-wide text-zinc-400">{item.label}</dt>
                  <dd className="mt-0.5 break-words font-mono text-sm tabular-nums text-zinc-100">{item.money ? money(item.value) : item.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {report.rows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-zinc-700 px-4 py-6 text-center text-sm text-zinc-400">Nothing matches these filters.</p>
          ) : (
            <div className="max-h-[32rem] overflow-auto rounded-lg border border-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" role="region" tabIndex={0} aria-label={`${report.title} table`}>
              <table className="w-full text-sm" data-testid="pay-report-table">
                <caption className="sr-only">{report.title}</caption>
                <thead className="sticky top-0 bg-zinc-900 text-left text-xs uppercase tracking-wide text-zinc-400">
                  <tr>
                    {report.columns.map((column) => (
                      <th key={column.key} scope="col" className={`whitespace-nowrap px-3 py-2 font-medium ${column.type === 'money' || column.type === 'number' ? 'text-right' : ''}`}>{column.header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {report.rows.map((row, index) => (
                    <tr key={index} className="hover:bg-zinc-800/30">
                      {report.columns.map((column) => (
                        <td key={column.key} className={`whitespace-nowrap px-3 py-1.5 ${column.type === 'money' || column.type === 'number' ? 'text-right font-mono tabular-nums text-zinc-100' : 'text-zinc-300'}`}>
                          {cell(column, row[column.key])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.truncated ? <p className="text-xs text-zinc-400">Showing the first {report.rows.length} of {report.rowCount} rows. The download has them all.</p> : null}
        </>
      ) : null}
    </section>
  );
}
