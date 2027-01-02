import api from '@/lib/api';
import { FieldError, PreviewLine, PreviewTotals, toApiError } from '@/lib/payTemplates';

/**
 * Employee pay setup API client (SS-16 phase 3): assigning a pay template,
 * the employee's template inputs, opening year-to-date, and CSV import.
 * Money arrives and is sent as exact decimal strings; never do float math on it.
 */

export type PaySetupState = 'unassigned' | 'ready' | 'incomplete' | 'review' | 'archived_template' | 'missing_template';

export type PaySetupTemplateRef = {
  id: string;
  name: string;
  status: 'active' | 'archived';
  version: number;
  currency: string;
  countryCode: string | null;
};

export type PaySetupEmployeeInfo = {
  userId: string;
  name: string;
  email: string;
  employeeId: string;
  department: string;
  dateOfJoining: string | null;
  status: string;
};

export type PaySetupSummary = PaySetupEmployeeInfo & {
  template: PaySetupTemplateRef | null;
  assignedAt: string | null;
  hasOpeningYtd: boolean;
  state: PaySetupState;
  missingRequired?: string[];
  checkedAgainstVersion?: number | null;
};

export type OpeningYtd = { taxYear: number; periods: number; taxable: string; tax: string };

export type PaySetupEmployee = {
  employee: PaySetupEmployeeInfo;
  revision: number;
  template: PaySetupTemplateRef | null;
  assignment: { templateId: string; version: number | null; assignedAt: string | null; assignedBy: string | null } | null;
  payInputs: Record<string, string | number>;
  openingYtd: OpeningYtd | null;
  issues: FieldError[];
  state: PaySetupState;
  missingRequired?: string[];
  checkedAgainstVersion?: number | null;
  changed?: boolean;
  action?: 'assign' | 'update' | 'unchanged' | 'unassign';
};

export type OpeningYtdDraft = { taxYear: string; periods: string; taxable: string; tax: string };

export type EmployeePreview = {
  template: PaySetupTemplateRef;
  period: { year: number; month: number };
  valid: boolean;
  lines: PreviewLine[];
  totals: PreviewTotals | null;
  warnings: FieldError[];
  errors: FieldError[];
};

export type ImportAction = 'assign' | 'update' | 'unchanged' | 'invalid';

export type ImportRowError = { column: string; code: string; message: string };

export type ImportRow = {
  row: number;
  employee: PaySetupEmployeeInfo | null;
  employeeLabel: string;
  template: PaySetupTemplateRef | null;
  action: ImportAction;
  changes: string[];
  errors: ImportRowError[];
};

export type ImportSummary = { total: number; assign: number; update: number; unchanged: number; invalid: number };

export type ImportPreview = {
  fileHash: string;
  planHash: string;
  canCommit: boolean;
  summary: ImportSummary;
  rows: ImportRow[];
};

export type ImportResult = { fileHash: string; summary: ImportSummary; rows: ImportRow[] };

export type PaySetupApiError = ReturnType<typeof toApiError> & {
  rows?: ImportRow[];
  summary?: ImportSummary;
  currentRevision?: number | null;
  row?: number;
  employees?: BulkAssignEmployee[];
};

/** Same as the pay template editor: the API answers a write within ~10 s, this only catches an unreachable API. */
const WRITE_TIMEOUT_MS = 20000;
export const IMPORT_MAX_BYTES = 1024 * 1024;
export const IMPORT_MAX_ROWS = 1000;

const BASE = '/payroll/pay-setup';
const CSV_HEADERS = { 'Content-Type': 'text/csv' };

export function toPaySetupError(error: unknown, fallback: string): PaySetupApiError {
  const base = toApiError(error, fallback);
  const data = (error as { response?: { data?: Record<string, unknown> } })?.response?.data || {};
  return {
    ...base,
    rows: Array.isArray(data.rows) ? (data.rows as ImportRow[]) : undefined,
    summary: data.summary && typeof data.summary === 'object' ? (data.summary as ImportSummary) : undefined,
    currentRevision: typeof data.currentRevision === 'number' ? data.currentRevision : undefined,
    row: typeof data.row === 'number' ? data.row : undefined,
    employees: Array.isArray(data.employees) ? (data.employees as BulkAssignEmployee[]) : undefined,
  };
}

export async function listPaySetupEmployees() {
  const response = await api.get(`${BASE}/employees`);
  return (response.data?.employees || []) as PaySetupSummary[];
}

export async function getPaySetupEmployee(userId: string) {
  const response = await api.get(`${BASE}/employees/${encodeURIComponent(userId)}`);
  return response.data as PaySetupEmployee;
}

export async function savePaySetupEmployee(
  userId: string,
  body: { templateId: string; payInputs: Record<string, string>; openingYtd: OpeningYtdDraft | null; expectedRevision: number },
) {
  const response = await api.put(`${BASE}/employees/${encodeURIComponent(userId)}`, body, { timeout: WRITE_TIMEOUT_MS });
  return response.data as PaySetupEmployee;
}

export async function unassignPaySetupEmployee(userId: string, expectedRevision: number) {
  const response = await api.delete(`${BASE}/employees/${encodeURIComponent(userId)}/template`, {
    params: { expectedRevision },
    timeout: WRITE_TIMEOUT_MS,
  });
  return response.data as PaySetupEmployee;
}

export async function previewPaySetupEmployee(
  userId: string,
  body: { templateId: string; payInputs: Record<string, string>; openingYtd: OpeningYtdDraft | null; period?: { year: number; month: number; paymentDate?: string } },
  signal?: AbortSignal,
) {
  const response = await api.post(`${BASE}/employees/${encodeURIComponent(userId)}/preview`, body, { signal });
  return response.data as EmployeePreview;
}

export type TemplateFileScope = 'all' | 'unassigned' | 'assigned' | 'none';

/** A failed blob request carries its JSON error body as a Blob: read it so the message reaches HR. */
async function withJsonError<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    const response = (error as { response?: { data?: unknown } })?.response;
    if (response && typeof Blob !== 'undefined' && response.data instanceof Blob) {
      try { response.data = JSON.parse(await response.data.text()); } catch { response.data = {}; }
    }
    throw error;
  }
}

export async function downloadImportTemplate(templateId: string, employees: TemplateFileScope) {
  const response = await withJsonError(api.get(`${BASE}/import/template.csv`, { params: { templateId, employees }, responseType: 'blob' }));
  const disposition = String(response.headers?.['content-disposition'] || '');
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || 'pay-setup.csv';
  // More employees matched than one file holds: the first IMPORT_MAX_ROWS by name are in it.
  const capped = Boolean(response.headers?.['x-pay-setup-rows-capped']);
  return { blob: response.data as Blob, filename, capped };
}

/**
 * Read a chosen CSV file as text. Files saved by Excel on Windows ("CSV
 * (Comma delimited)") are Windows-1252, not UTF-8: the starter template's
 * en-dash and accented names would otherwise arrive as U+FFFD. Valid UTF-8 is
 * read as UTF-8 (a BOM is dropped); anything else as Windows-1252.
 */
export async function readCsvFile(file: Blob): Promise<{ text: string; encoding: 'utf-8' | 'windows-1252' }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}

export type BulkAssignEmployee = { userId: string; name?: string; action: 'assign' | 'update' | 'unchanged' | 'invalid'; errors: Array<{ code: string; message: string }> };
export type BulkAssignResult = {
  template: PaySetupTemplateRef;
  summary: { total: number; assign: number; update: number; unchanged: number; invalid: number };
  employees: BulkAssignEmployee[];
};

/** Move employees to a template, all or nothing. Their stored inputs are kept. */
export async function bulkAssignPaySetup(templateId: string, userIds: string[]) {
  const response = await api.post(`${BASE}/bulk-assign`, { templateId, userIds }, { timeout: WRITE_TIMEOUT_MS });
  return response.data as BulkAssignResult;
}

export async function previewImport(csv: string) {
  const response = await api.post(`${BASE}/import/preview`, csv, { headers: CSV_HEADERS });
  return response.data as ImportPreview;
}

export async function commitImport(csv: string, planHash: string) {
  const response = await api.post(`${BASE}/import/commit`, csv, { headers: CSV_HEADERS, params: { planHash }, timeout: WRITE_TIMEOUT_MS });
  return response.data as ImportResult;
}

export async function downloadImportErrors(csv: string) {
  const response = await withJsonError(api.post(`${BASE}/import/errors`, csv, { headers: CSV_HEADERS, responseType: 'blob' }));
  return response.data as Blob;
}

/** Hand a Blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const STATE_LABELS: Record<PaySetupState, string> = {
  unassigned: 'No pay template',
  ready: 'Ready',
  incomplete: 'Inputs missing',
  review: 'Review inputs',
  archived_template: 'Template archived',
  missing_template: 'Template missing',
};

/** Tone per state, for badges (classes already have light-theme overrides in globals.css). */
export const STATE_TONES: Record<PaySetupState, string> = {
  unassigned: 'border-zinc-600 text-zinc-300',
  ready: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  incomplete: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  review: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  archived_template: 'border-red-500/40 bg-red-500/10 text-red-300',
  missing_template: 'border-red-500/40 bg-red-500/10 text-red-300',
};
