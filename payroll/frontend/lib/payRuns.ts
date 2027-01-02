import api from '@/lib/api';
import { FieldError, PayFrequency, toApiError } from '@/lib/payTemplates';

/**
 * Pay template runs API client (SS-16 phase 4): the run grid, run inputs,
 * submit, multi-level approval, and the approval policy. Money arrives as
 * exact decimal strings; format it for display only, never add it up here.
 */

export type PayRunStatus =
  | 'draft' | 'calculated' | 'pending_approval' | 'approved' | 'exported'
  | 'processing_payment' | 'paid' | 'partially_paid' | 'cancelled' | 'failed';

export type LevelRole = 'hr_manager' | 'payroll_finance' | 'admin' | 'owner';

export type PayRunActions = {
  canEdit: boolean;
  canSubmit: boolean;
  canCancel: boolean;
  canApprove: boolean;
  canReject: boolean;
  approveBlockedReason: string | null;
  canRetract: boolean;
  /** Phase 5: the run's files (approved, exported or paid; report:export). */
  canDownload?: boolean;
  /** Making the bank file logs an export: approved or exported runs only. */
  canExportBankFile?: boolean;
  canMarkPaid?: boolean;
  /** A paid run whose payslips were not all marked (delta review S-b); outputs.payslips.unpaid says how many. */
  canFinishMarkPaid?: boolean;
  canEmailPayslips?: boolean;
};

export type BankExportEntry = {
  exportId: string;
  format: string;
  fileType: 'csv' | 'xlsx' | null;
  fileSha256: string;
  rowCount: number;
  total: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
};

export type RunPayment = { paidAt: string | null; paidBy: string | null; paidByName: string | null; reference: string };

export type ApprovalLevelState = {
  name: string;
  roles: LevelRole[];
  roleLabels: string[];
  minimumApprovals: number;
  approvals: Array<{ by: string; name: string; at: string; comment: string }>;
  state: 'approved' | 'current' | 'waiting';
};

export type PayRunTotals = {
  currency: string;
  employees: number;
  included: number;
  excluded: number;
  blocked: number;
  gross: string;
  deductions: string;
  /** Deductions other than tax (the grid's Deductions column). */
  deductionsExTax: string;
  tax: string;
  net: string;
  employerCost: string;
};

export type PayRunHeader = {
  id: string;
  runNumber: string;
  status: PayRunStatus;
  revision: number;
  /** The company that pays this run; null when its templates are not linked to one. */
  company?: { id: string; name: string; countryCode: string | null } | null;
  period: { type?: PayFrequency; year: number; month: number; label: string; startDate: string; endDate: string; paymentDate: string };
  templates: Array<{ id: string; name: string; version: number; currency: string }>;
  totals: PayRunTotals;
  /** Only on a draft: how many people the run will pay once calculated. */
  assignedEmployees?: number;
  createdBy: string;
  createdAt: string;
  calculatedAt: string | null;
  submittedBy: string | null;
  submittedByName: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
  exportedAt?: string | null;
  payment?: RunPayment | null;
  bankExports?: BankExportEntry[];
  approval: {
    name: string;
    preset: string;
    requireSeparationOfDuties: boolean;
    currentLevel: number | null;
    levels: ApprovalLevelState[];
  } | null;
  actions: PayRunActions;
  awaitingYou?: boolean;
};

export type RunIssue = { code: string; message: string; component?: string; input?: string };

export type DeltaReason = { code: 'new_starter' | 'leaver' | 'input_changed' | 'one_off_line' | 'template_changed' | 'no_previous_run' | string; label: string };

export type PayRunRow = {
  userId: string;
  name: string;
  employeeId: string;
  templateId: string | null;
  templateVersion: number | null;
  status: 'ok' | 'blocked' | 'leaver';
  excluded: boolean;
  blockers: RunIssue[];
  warnings: RunIssue[];
  amounts: Record<string, string>;
  totals: { gross: string; deductions: string; tax: string; net: string; employerCost: string } | null;
  runInputs: Record<string, string>;
  delta: { previousNet: string | null; netChange: string | null; reasons: DeltaReason[] } | null;
};

export type RunInputDef = { key: string; label: string; type: string; required: boolean };

export type PayRunHistoryEntry = {
  action: 'submitted' | 'approved' | 'rejected' | 'cancelled' | string;
  by: string;
  name: string;
  role: string;
  level: number;
  levelName: string;
  comment: string;
  at: string;
  submission: number | null;
};

export type PayRun = PayRunHeader & {
  columns: Array<{ code: string; name: string; kind: 'earning' | 'deduction' | 'tax' | 'employer_cost' | string }>;
  runInputDefs: Array<{ templateId: string; templateName: string; inputs: RunInputDef[] }>;
  rows: PayRunRow[];
  history: PayRunHistoryEntry[];
  retraction?: { deletedPayslips: number; alreadyRetracted: boolean };
};

export type ApprovalLevel = { name: string; roles: LevelRole[]; minimumApprovals: number };

export type ApprovalPolicy = {
  id: string | null;
  preset: 'hr_approves' | 'hr_reviews_finance_approves' | 'custom';
  name: string;
  requireSeparationOfDuties: boolean;
  levels: ApprovalLevel[];
  revision: number;
  stored: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type ApprovalPreset = { key: 'hr_approves' | 'hr_reviews_finance_approves'; label: string; requireSeparationOfDuties: boolean; levels: ApprovalLevel[] };

export type ApprovalPolicyResponse = {
  policy: ApprovalPolicy;
  presets: ApprovalPreset[];
  roles: Array<{ value: LevelRole; label: string }>;
  canEdit: boolean;
};

export type PayRunApiError = ReturnType<typeof toApiError> & {
  employees?: Array<{ userId: string; name?: string; blockers?: RunIssue[]; code?: string; message?: string }>;
  currentRevision?: number;
  runId?: string | null;
  runStatus?: string;
  lastExport?: LastExport;
};

export function toPayRunError(error: unknown, fallback: string): PayRunApiError {
  const base = toApiError(error, fallback);
  const data = (error as { response?: { data?: Record<string, unknown> } })?.response?.data || {};
  return {
    ...base,
    employees: Array.isArray(data.employees) ? (data.employees as PayRunApiError['employees']) : undefined,
    currentRevision: typeof data.currentRevision === 'number' ? data.currentRevision : undefined,
    runId: typeof data.runId === 'string' ? data.runId : undefined,
    runStatus: typeof data.status === 'string' ? data.status : undefined,
    lastExport: isObject(data.lastExport) ? (data.lastExport as LastExport) : undefined,
  };
}

const BASE = '/payroll/pay-runs';

/**
 * A body that is not what the pay-runs API sends (a proxy page, an old or
 * mocked backend) becomes an ordinary API error, so the page shows a message
 * instead of crashing on a missing field (delta review of 13f404a9, tax E2E).
 */
function unexpectedAnswer(): never {
  throw Object.assign(new Error('Unexpected answer'), {
    response: { status: 502, data: { code: 'PAY_RUN_BAD_RESPONSE', error: 'Payroll answered in a way this page does not understand. Reload the page; if it keeps happening, contact support.' } },
  });
}

function asRun(data: unknown): PayRun {
  const run = data as Partial<PayRun> | null;
  if (!run || typeof run !== 'object' || typeof run.status !== 'string' || !Array.isArray(run.rows) || !Array.isArray(run.runInputDefs)) unexpectedAnswer();
  return run as PayRun;
}

export async function listPayRuns(options: { status?: string; limit?: number } = {}) {
  const response = await api.get(BASE, { params: { ...(options.status ? { status: options.status } : {}), ...(options.limit ? { limit: options.limit } : {}) } });
  return (response.data?.runs || []) as PayRunHeader[];
}

export async function getPayRun(id: string) {
  return asRun((await api.get(`${BASE}/${encodeURIComponent(id)}`)).data);
}

export async function createPayRun(body: { payFrequency?: PayFrequency; year?: number; month?: number; startDate?: string; paymentDate?: string; templateIds: string[] }) {
  return asRun((await api.post(BASE, body)).data);
}

export async function calculatePayRun(id: string, body: { expectedRevision: number; runInputs?: Record<string, Record<string, string>>; excludedUserIds?: string[] }) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/calculate`, body)).data);
}

type Decision = { expectedRevision: number; comment?: string };

export async function submitPayRun(id: string, body: Decision) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/submit`, body)).data);
}

export async function approvePayRun(id: string, body: Decision) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/approve`, body)).data);
}

export async function rejectPayRun(id: string, body: Decision & { comment: string }) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/reject`, body)).data);
}

export async function cancelPayRun(id: string, body: Decision) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/cancel`, body)).data);
}

/** bankFileNotUploaded: required once a bank file was made (review S2); recorded with the retraction. */
export async function retractPayRun(id: string, comment: string, bankFileNotUploaded = false) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/retract`, { comment, ...(bankFileNotUploaded ? { bankFileNotUploaded: true } : {}) })).data);
}

export async function getApprovalPolicy() {
  const data = (await api.get(`${BASE}/approval-policy`)).data as ApprovalPolicyResponse | null;
  if (!data || !data.policy || !Array.isArray(data.policy.levels) || !Array.isArray(data.presets) || !Array.isArray(data.roles)) unexpectedAnswer();
  return data;
}

export async function saveApprovalPolicy(body: { preset?: string; levels?: ApprovalLevel[]; requireSeparationOfDuties?: boolean; expectedRevision: number }) {
  return (await api.put(`${BASE}/approval-policy`, body)).data as { policy: ApprovalPolicy };
}

// --- phase 5: outputs of an approved run ------------------------------------

export type FileType = 'csv' | 'xlsx';

export type BankFormat = { key: string; label: string; verified: boolean; columns: string[]; note: string | null };

export type OutputSettings = {
  bankNarrationPrefix: string;
  defaultBankFormat: string;
  revision: number;
  narrationExample: string;
  narrationPrefixMax: number;
  formats: BankFormat[];
  updatedAt: string | null;
};

export type BankFileProblem = { userId: string; name: string; code: string; message: string };

export type ManualPayment = BankFileProblem & { amount: string };

export type LastExport = { exportId: string; createdAt: string; createdByName: string; rowCount: number; total: string };

export type RunOutputs = {
  runId: string;
  status: PayRunStatus;
  revision: number;
  settings: OutputSettings;
  bankFile: {
    /** The plan shows the payments but does not give the file (free trial). */
    previewOnly?: boolean;
    rowCount: number;
    total: string;
    narration: string;
    problems: BankFileProblem[];
    skipped: Array<{ userId: string; name: string; reason: string }>;
    /** Left out of the file (bank without a CBN code): paid another way, acknowledged at export. */
    manual: ManualPayment[];
    manualTotal: string;
    ready: boolean;
    lastExport: LastExport | null;
  };
  remittance: {
    payees: Array<{ payee: string; unassigned: boolean; rowCount: number; total: string; components: Array<{ code: string; total: string }> }>;
    components: Array<{ code: string; name: string; kind: string; total: string }>;
    total: string;
    reconciliation: {
      matches: boolean;
      components: Array<{ code: string; name: string; scheduled: string; run: string; matches: boolean }>;
      tax: { scheduled: string; run: string | null; matches: boolean };
    };
  };
  payslips: {
    count: number;
    /** Payslips of a paid run not yet shown as paid. */
    unpaid: number;
    email: { total: number; sent: number; sending: number; failed: number; noEmail: number; notSent: number };
    mailConfigured: boolean;
  };
  exports: BankExportEntry[];
};

export type EmailResult = { sent: number; alreadySent: number; inProgress: number; noEmail: number; failed: number; remaining: number; total: number };

export type DownloadedFile = { blob: Blob; filename: string };

/** A failed blob request carries its JSON error body as a Blob: read it so the message reaches the page. */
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

function fileOf(response: { data: unknown; headers?: Record<string, unknown> }, fallback: string): DownloadedFile {
  const disposition = String(response.headers?.['content-disposition'] || '');
  return { blob: response.data as Blob, filename: /filename="([^"]+)"/.exec(disposition)?.[1] || fallback };
}

const runPath = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Review S5: every part of the answer the panel reads, checked before it
 * renders; a partial body (a proxy, an older backend) is an ordinary error.
 */
function isRunOutputs(data: unknown): data is RunOutputs {
  if (!isObject(data)) return false;
  const { settings, bankFile, remittance, payslips, exports } = data as Record<string, unknown>;
  if (!isObject(settings) || !Array.isArray(settings.formats) || typeof settings.defaultBankFormat !== 'string') return false;
  if (!isObject(bankFile) || !Array.isArray(bankFile.problems) || !Array.isArray(bankFile.skipped) || typeof bankFile.ready !== 'boolean') return false;
  if (!isObject(remittance) || !Array.isArray(remittance.payees) || !isObject(remittance.reconciliation)) return false;
  if (!isObject(payslips) || !isObject(payslips.email) || typeof payslips.count !== 'number') return false;
  return Array.isArray(exports);
}

export async function getRunOutputs(id: string) {
  const data = (await api.get(`${runPath(id)}/outputs`)).data as unknown;
  if (!isRunOutputs(data)) unexpectedAnswer();
  // Older answers (before the review) have no manual list or last export.
  return { ...data, payslips: { ...data.payslips, unpaid: typeof data.payslips.unpaid === 'number' ? data.payslips.unpaid : 0 }, bankFile: { ...data.bankFile, manual: Array.isArray(data.bankFile.manual) ? data.bankFile.manual : [], manualTotal: data.bankFile.manualTotal || '0.00', lastExport: data.bankFile.lastExport ?? null } };
}

/** Make (and log) the bank file. The first export moves the run to Exported. */
export async function exportBankFile(id: string, body: { expectedRevision: number; format: string; fileType: FileType; confirmReexport?: boolean; acknowledgeManualPayments?: boolean }) {
  const response = await withJsonError(api.post(`${runPath(id)}/bank-file`, body, { responseType: 'blob' }));
  const revision = Number(response.headers?.['x-run-revision']);
  return {
    ...fileOf(response, `bank-file.${body.fileType}`),
    exportId: String(response.headers?.['x-export-id'] || ''),
    revision: Number.isFinite(revision) ? revision : null,
  };
}

export async function downloadRemittance(id: string, fileType: FileType, payee?: string) {
  const response = await withJsonError(api.get(`${runPath(id)}/remittance`, { params: { fileType, ...(payee ? { payee } : {}) }, responseType: 'blob' }));
  return fileOf(response, `remittance.${payee && fileType === 'csv' ? 'csv' : fileType === 'csv' ? 'zip' : 'xlsx'}`);
}

export async function downloadRegister(id: string, fileType: FileType) {
  const response = await withJsonError(api.get(`${runPath(id)}/register`, { params: { fileType }, responseType: 'blob' }));
  return fileOf(response, `payroll-register.${fileType}`);
}

export async function downloadPayslipsZip(id: string) {
  const response = await withJsonError(api.get(`${runPath(id)}/payslips.zip`, { responseType: 'blob' }));
  return fileOf(response, 'payslips.zip');
}

export async function markRunPaid(id: string, body: { expectedRevision: number; paidAt: string; paymentReference?: string }) {
  const data = (await api.post(`${runPath(id)}/mark-paid`, body)).data as (PayRun & { alreadyPaid?: boolean }) | null;
  return { run: asRun(data), alreadyPaid: Boolean(data?.alreadyPaid) };
}

export async function emailRunPayslips(id: string) {
  const data = (await api.post(`${runPath(id)}/payslips/email`, {})).data as unknown;
  if (!isObject(data) || typeof data.sent !== 'number' || typeof data.total !== 'number') unexpectedAnswer();
  return data as EmailResult;
}

export async function getOutputSettings() {
  const data = (await api.get(`${BASE}/output-settings`)).data as { settings: OutputSettings; canEdit: boolean } | null;
  if (!data || !data.settings || !Array.isArray(data.settings.formats)) unexpectedAnswer();
  return data;
}

export async function saveOutputSettings(body: { bankNarrationPrefix?: string; defaultBankFormat?: string; expectedRevision: number }) {
  const data = (await api.put(`${BASE}/output-settings`, body)).data as unknown;
  if (!isObject(data) || !isObject(data.settings) || !Array.isArray(data.settings.formats)) unexpectedAnswer();
  return data as { settings: OutputSettings };
}

/** Hand a Blob to the browser as a download. */
export function saveDownload({ blob, filename }: DownloadedFile) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const STATUS_LABELS: Record<PayRunStatus, string> = {
  draft: 'Draft',
  calculated: 'Calculated',
  pending_approval: 'Waiting for approval',
  approved: 'Approved',
  exported: 'Exported',
  processing_payment: 'Paying',
  paid: 'Paid',
  partially_paid: 'Partly paid',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

/** Tones use the theme's mapped classes (light and dark). */
export const STATUS_TONES: Record<PayRunStatus, string> = {
  draft: 'border-zinc-600 text-zinc-300',
  calculated: 'border-blue-500/50 text-blue-300',
  pending_approval: 'border-amber-500/60 text-amber-300',
  approved: 'border-emerald-500/50 text-emerald-300',
  exported: 'border-emerald-500/50 text-emerald-300',
  processing_payment: 'border-emerald-500/50 text-emerald-300',
  paid: 'border-emerald-500/50 text-emerald-300',
  partially_paid: 'border-amber-500/60 text-amber-300',
  cancelled: 'border-zinc-600 text-zinc-400',
  failed: 'border-red-500/50 text-red-300',
};

export const LOCKED_STATUSES: PayRunStatus[] = ['approved', 'exported', 'processing_payment', 'paid', 'partially_paid'];

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type { FieldError };
