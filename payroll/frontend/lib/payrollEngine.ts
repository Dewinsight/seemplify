import api from '@/lib/api';

/**
 * Payroll engine and the move to Pay templates (SS-16 phase 6), mounted at
 * /api/payroll/engine. Every step is the organisation owner's; HR can read
 * the status. Money arrives as exact decimal strings: display only.
 */

export type PayrollEngine = 'legacy' | 'templates';
export type MigrationStatus = 'not_started' | 'applied' | 'reconciled' | 'mismatch' | 'aborted' | 'switched';
export type MigrationStep = 'dry-run' | 'apply' | 'reconcile' | 'abort' | 'switch';

export type Blocker = { code: string; message: string };
export type UnmappedItem = { code: string; message: string };

export type Figures = { gross?: string; net: string; paye: string; employerCost: string };
export type Difference = { field: string; label: string; legacy?: string; template?: string; difference?: string; message?: string };

export type ReconciliationRow = {
  userId: string;
  name: string;
  period: { year: number; month: number };
  ok: boolean;
  legacy: Figures;
  template: Figures;
  differences: Difference[];
  notes: UnmappedItem[];
};

export type Reconciliation = {
  period: { year: number; month: number } | null;
  sampled: number;
  matched: number;
  mismatched: number;
  ok: boolean;
  reason: string | null;
  unverifiedTemplates: Array<{ name: string; reason: string }>;
  results: ReconciliationRow[];
  at?: string;
  by?: string | null;
};

export type ReportTemplate = {
  sourceKey: string;
  name: string;
  currency: string;
  countryCode: string | null;
  employees: number;
  templateId: string | null;
  templateVersion: number | null;
  source: { label?: string; versionLabel?: string } | null;
  components: Array<{ code: string; name: string; kind: string; formula?: string; tax?: { taxableFormula: string; method: string } }>;
  unmapped: UnmappedItem[];
  notes: string[];
};

export type ReportEmployee = {
  userId: string;
  name: string;
  employeeId: string | null;
  action: 'assign' | 'invalid' | 'already_on_template' | 'skipped';
  reason?: string;
  template?: string;
  inputs?: Record<string, string | number>;
  unmapped?: UnmappedItem[];
  errors?: Array<{ code: string; message: string }>;
};

export type InFlight = {
  runs: Array<{ runId: string; runNumber: string | null; period: { year: number; month: number }; status: string }>;
  cycles: Array<{ cycleId: string; status: string }>;
};

export type DryRunReport = {
  generatedAt: string;
  generatedBy: string | null;
  summary: {
    profiles: number; templates: number; toAssign: number; cannotAssign: number; alreadyOnTemplate: number;
    skipped: number; unmappedItems: number; inFlightRuns: number; inFlightCycles: number; reconciliationOk: boolean;
  };
  lastLegacyPeriod: { year: number; month: number; runs: number } | null;
  inFlight: InFlight;
  templates: ReportTemplate[];
  employees: ReportEmployee[];
  employeesTruncated: boolean;
  reconciliation: Reconciliation;
};

export type ApplySummary = {
  at: string;
  by: string | null;
  templatesCreated: number;
  templatesReused: number;
  assigned: number;
  alreadyOnTemplate: number;
  cannotAssign: Array<{ userId: string; name: string; errors: Array<{ message: string }> }>;
  remaining: number;
};

export type HistoryEntry = { action: 'dry_run' | 'apply' | 'reconcile' | 'abort' | 'switch'; at: string; byName?: string; by?: string; outcome: string };

export type EngineStatus = {
  engine: PayrollEngine;
  revision: number;
  switchedAt: string | null;
  switchedByName: string | null;
  stepRunning: string | null;
  migration: {
    status: MigrationStatus;
    attempt: number;
    templates: Array<{ templateId: string; name: string; version: number; status: string }>;
    assignedCount: number;
    lastDryRun: DryRunReport | null;
    lastApply: ApplySummary | null;
    reconciliation: Reconciliation | null;
    lastAbort: { at: string; unassigned: number } | null;
  };
  checks: { inFlight: InFlight; employeesWithoutTemplate: number; blockers: Blocker[] };
  canSwitch: boolean;
  history: HistoryEntry[];
  actor: { canManage: boolean };
};

export type EngineApiError = {
  status: number;
  code: string;
  message: string;
  blockers: Blocker[];
  runs: Array<{ runNumber: string | null; status: string }>;
};

const TIMED_OUT = 'The server took too long to answer. Reload the page to see what was saved.';

export function toEngineError(error: unknown, fallback: string): EngineApiError {
  const response = (error as { response?: { status?: number; data?: Record<string, unknown> } })?.response;
  const data = response?.data || {};
  const timedOut = !response && (error as { code?: string })?.code === 'ECONNABORTED';
  return {
    status: response?.status || 0,
    code: String(data.code || (timedOut ? 'TIMED_OUT' : 'NETWORK_ERROR')),
    message: String(data.error || (timedOut ? TIMED_OUT : fallback)),
    blockers: Array.isArray(data.blockers) ? (data.blockers as Blocker[]) : [],
    runs: Array.isArray(data.runs) ? (data.runs as EngineApiError['runs']) : [],
  };
}

const BASE = '/payroll/engine';

export async function getEngineStatus() {
  const response = await api.get(BASE);
  return response.data as EngineStatus;
}

export async function runDryRun() {
  const response = await api.post(`${BASE}/migration/dry-run`, {});
  return response.data.report as DryRunReport;
}

export async function applyMigration() {
  const response = await api.post(`${BASE}/migration/apply`, {});
  return response.data.result as ApplySummary;
}

export async function reconcileMigration() {
  const response = await api.post(`${BASE}/migration/reconcile`, {});
  return response.data.reconciliation as Reconciliation;
}

export async function abortMigration() {
  const response = await api.post(`${BASE}/migration/abort`, {});
  return response.data.result as { unassigned: number; templates: Array<{ name: string; outcome: string }> };
}

export async function switchEngine(expectedRevision: number) {
  const response = await api.post(`${BASE}/switch`, { confirm: true, expectedRevision });
  return response.data.result as { engine: PayrollEngine; switchedAt: string; revision: number };
}

export const MIGRATION_STATUS_LABELS: Record<MigrationStatus, string> = {
  not_started: 'Not started',
  applied: 'Applied, not reconciled',
  reconciled: 'Reconciled',
  mismatch: 'Does not reconcile',
  aborted: 'Undone',
  switched: 'Switched',
};

export const HISTORY_LABELS: Record<HistoryEntry['action'], string> = {
  dry_run: 'Dry run',
  apply: 'Applied',
  reconcile: 'Reconciled',
  abort: 'Undone',
  switch: 'Switched to Pay templates',
};
