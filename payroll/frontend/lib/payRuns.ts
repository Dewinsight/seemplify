import api from '@/lib/api';
import { FieldError, toApiError } from '@/lib/payTemplates';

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
};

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
  period: { year: number; month: number; label: string; startDate: string; endDate: string; paymentDate: string };
  templates: Array<{ id: string; name: string; version: number; currency: string }>;
  totals: PayRunTotals;
  createdBy: string;
  createdAt: string;
  calculatedAt: string | null;
  submittedBy: string | null;
  submittedByName: string | null;
  submittedAt: string | null;
  approvedAt: string | null;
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

export async function createPayRun(body: { year: number; month: number; paymentDate?: string; templateIds: string[] }) {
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

export async function retractPayRun(id: string, comment: string) {
  return asRun((await api.post(`${BASE}/${encodeURIComponent(id)}/retract`, { comment })).data);
}

export async function getApprovalPolicy() {
  const data = (await api.get(`${BASE}/approval-policy`)).data as ApprovalPolicyResponse | null;
  if (!data || !data.policy || !Array.isArray(data.policy.levels) || !Array.isArray(data.presets) || !Array.isArray(data.roles)) unexpectedAnswer();
  return data;
}

export async function saveApprovalPolicy(body: { preset?: string; levels?: ApprovalLevel[]; requireSeparationOfDuties?: boolean; expectedRevision: number }) {
  return (await api.put(`${BASE}/approval-policy`, body)).data as { policy: ApprovalPolicy };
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
