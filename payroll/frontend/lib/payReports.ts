import api from '@/lib/api';
import { DownloadedFile } from '@/lib/payRuns';

/**
 * Pay template reports (SS-16 phase 5, spec 9): Payments, Component totals,
 * Employee pay history, Annual tax summary and Run comparison. Each reads
 * locked payslips of both engines, so legacy runs appear as they always did.
 * Money arrives as exact decimal strings ("765250.00"); never add it up here.
 */

export type PayReportKey = 'payments' | 'component-totals' | 'employee-history' | 'annual-tax' | 'run-comparison';

export type PayReportColumn = { header: string; key: string; type: 'text' | 'string' | 'number' | 'money' };

export type PayReport = {
  key: PayReportKey;
  title: string;
  columns: PayReportColumn[];
  rows: Array<Record<string, string | number | null>>;
  rowCount: number;
  truncated: boolean;
  summary?: Array<{ label: string; value: string; money?: boolean }>;
  options?: { components?: Array<{ value: string; label: string }>; payees?: Array<{ value: string; label: string }> };
};

export type PayReportOptions = {
  reports: Array<{ key: PayReportKey; title: string }>;
  runs: Array<{ id: string; runNumber: string; engine: 'templates' | 'legacy'; status: string; label: string }>;
  employees: Array<{ userId: string; name: string; employeeId: string }>;
};

export type PayReportFilters = Record<string, string>;

const BASE = '/payroll/pay-reports';

function clean(filters: PayReportFilters) {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== '' && value !== undefined && value !== null));
}

export async function getPayReportOptions() {
  const data = (await api.get(`${BASE}/options`)).data as PayReportOptions | null;
  if (!data || !Array.isArray(data.reports) || !Array.isArray(data.runs) || !Array.isArray(data.employees)) {
    throw Object.assign(new Error('Unexpected answer'), { response: { status: 502, data: { error: 'Payroll answered in a way this page does not understand. Reload the page.' } } });
  }
  return data;
}

export async function getPayReport(key: PayReportKey, filters: PayReportFilters) {
  const data = (await api.get(`${BASE}/${key}`, { params: clean(filters) })).data as PayReport | null;
  if (!data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) {
    throw Object.assign(new Error('Unexpected answer'), { response: { status: 502, data: { error: 'Payroll answered in a way this page does not understand. Reload the page.' } } });
  }
  return data;
}

export async function downloadPayReport(key: PayReportKey, filters: PayReportFilters, format: 'csv' | 'xlsx'): Promise<DownloadedFile> {
  try {
    const response = await api.get(`${BASE}/${key}`, { params: { ...clean(filters), format }, responseType: 'blob' });
    const disposition = String(response.headers?.['content-disposition'] || '');
    return { blob: response.data as Blob, filename: /filename="([^"]+)"/.exec(disposition)?.[1] || `${key}.${format}` };
  } catch (error) {
    const response = (error as { response?: { data?: unknown } })?.response;
    if (response && typeof Blob !== 'undefined' && response.data instanceof Blob) {
      try { response.data = JSON.parse(await response.data.text()); } catch { response.data = {}; }
    }
    throw error;
  }
}

/** What each report needs before it can run, and its filters' defaults. */
export function defaultFilters(key: PayReportKey, now = new Date()): PayReportFilters {
  const year = String(now.getFullYear());
  switch (key) {
    case 'payments': return { from: `${year}-01`, to: `${year}-12`, status: '' };
    case 'component-totals': return { from: `${year}-01`, to: `${year}-12`, component: '', payee: '' };
    case 'employee-history': return { employee: '', year };
    case 'annual-tax': return { taxYear: year };
    case 'run-comparison': return { runA: '', runB: '' };
    default: return {};
  }
}

export function missingFilter(key: PayReportKey, filters: PayReportFilters): string | null {
  if (key === 'employee-history' && !filters.employee) return 'Choose an employee to see their pay history.';
  if (key === 'run-comparison' && (!filters.runA || !filters.runB)) return 'Choose two runs to compare.';
  if (key === 'run-comparison' && filters.runA === filters.runB) return 'Choose two different runs.';
  return null;
}

export const REPORT_DESCRIPTIONS: Record<PayReportKey, string> = {
  payments: 'Each employee’s net pay per run, the bank file it went in, and the paid date and bank reference.',
  'component-totals': 'Totals per pay line (basic, allowances, tax, pension and so on) over a range of months, by payee.',
  'employee-history': 'Every pay line of one employee, month by month, for a year.',
  'annual-tax': 'Gross, taxable pay and tax withheld per employee for a calendar year, month by month.',
  'run-comparison': 'Two runs side by side: each employee’s gross, tax and net, and what changed.',
};
