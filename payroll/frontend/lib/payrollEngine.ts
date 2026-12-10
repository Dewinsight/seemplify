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
  /** Employees on the migrated templates. */
  employees: number;
  /** Employees whose pay was checked against their last locked legacy payslip. */
  checked: number;
  matched: number;
  mismatched: number;
  /** Employees with no payslip in that period: not checked. */
  notCheckedCount: number;
  notChecked: Array<{ userId: string; name: string }>;
  /** No locked legacy run at all: nothing could be checked. */
  noHistory: boolean;
  /** The owner must confirm the switch for what was not checked. */
  needsConfirmation: boolean;
  ok: boolean;
  reason: string | null;
  unverifiedTemplates: Array<{ name: string; reason: string }>;
  results: ReconciliationRow[];
  resultsTruncated: boolean;
  /** HR sees the counts only; the per-employee rows are the owner's. */
  detailHidden: boolean;
  at: string | null;
  by: string | null;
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
  /** Employees whose stored inputs took a salary-profile change made after apply (delta review NB1). */
  refreshed: number;
  /** Salary-profile changes the templates cannot carry, accepted by this apply (delta review S-2). */
  accepted: Array<{ userId: string; name: string; notes: string[] }>;
  acceptedCount: number;
  cannotAssign: Array<{ userId: string; name: string; errors: Array<{ message: string }> }>;
  cannotAssignCount: number;
  remaining: number;
};

/** 'dry_run' only in old history: a dry run no longer records anything. */
export type HistoryAction = 'dry_run' | 'apply' | 'reconcile' | 'abort' | 'switch';
export type HistoryEntry = { action: HistoryAction; at: string; byName: string | null; outcome: string };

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
    lastApply: ApplySummary | null;
    reconciliation: Reconciliation | null;
    lastAbort: { at: string; unassigned: number } | null;
  };
  checks: { inFlight: InFlight; employeesWithoutTemplate: number; blockers: Blocker[] };
  canSwitch: boolean;
  /** Required: the switch needs the owner's confirmation for what reconcile could not check. */
  confirmation: { required: boolean; message: string | null };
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
  if (error instanceof EngineAnswerError) {
    return { status: 0, code: error.code, message: error.message, blockers: [], runs: [] };
  }
  const response = (error as { response?: { status?: number; data?: Record<string, unknown> } })?.response;
  const data = response?.data || {};
  const timedOut = !response && (error as { code?: string })?.code === 'ECONNABORTED';
  return {
    status: response?.status || 0,
    code: String(data.code || (timedOut ? 'TIMED_OUT' : 'NETWORK_ERROR')),
    message: String(data.error || (timedOut ? TIMED_OUT : fallback)),
    blockers: list(data.blockers, messageItem),
    runs: list(data.runs, (run) => ({ runNumber: textOrNull(run.runNumber), status: text(run.status, 'unknown') })),
  };
}

// ---------------------------------------------------------------------------
// Reading the answers (review S5): every body is checked before the page
// uses it. A missing list becomes empty, a missing count 0; a body that is
// not what this page expects at all is refused with a plain message, so a
// partial answer never crashes the page.
// ---------------------------------------------------------------------------

export const UNREADABLE_ANSWER = 'The server sent an answer this page cannot read. Reload the page; if it happens again, contact support.';

/** Thrown when an answer cannot be read; toEngineError turns it into a plain message. */
export class EngineAnswerError extends Error {
  readonly code = 'UNREADABLE_ANSWER';
  constructor() {
    super(UNREADABLE_ANSWER);
    this.name = 'EngineAnswerError';
  }
}

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const rec = (value: unknown): Raw => (isObject(value) ? value : {});
const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : fallback);
const textOrNull = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const numOrNull = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const flag = (value: unknown) => value === true;
const list = <T>(value: unknown, item: (raw: Raw) => T | null): T[] => (Array.isArray(value)
  ? value.filter(isObject).map(item).filter((entry): entry is T => entry !== null)
  : []);
/** A money amount as the server's exact string, or undefined. */
const money = (value: unknown) => (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value) ? value : undefined);

function period(value: unknown) {
  const raw = rec(value);
  const year = numOrNull(raw.year);
  const month = numOrNull(raw.month);
  return year !== null && month !== null && month >= 1 && month <= 12 ? { year, month } : null;
}

const messageItem = (raw: Raw) => (text(raw.message) ? { code: text(raw.code, 'UNKNOWN'), message: text(raw.message) } : null);

function figures(value: unknown): Figures {
  const raw = rec(value);
  return { gross: money(raw.gross), net: money(raw.net) || '', paye: money(raw.paye) || '', employerCost: money(raw.employerCost) || '' };
}

function inFlight(value: unknown): InFlight {
  const raw = rec(value);
  return {
    runs: list(raw.runs, (run) => (text(run.runId) ? {
      runId: text(run.runId), runNumber: textOrNull(run.runNumber), period: period(run.period) || { year: 0, month: 1 }, status: text(run.status, 'unknown'),
    } : null)),
    cycles: list(raw.cycles, (cycle) => (text(cycle.cycleId) ? { cycleId: text(cycle.cycleId), status: text(cycle.status, 'unknown') } : null)),
  };
}

export function normalizeReconciliation(value: unknown): Reconciliation {
  if (!isObject(value)) throw new EngineAnswerError();
  const raw = value;
  return {
    period: period(raw.period),
    employees: count(raw.employees),
    checked: count(raw.checked),
    matched: count(raw.matched),
    mismatched: count(raw.mismatched),
    notCheckedCount: count(raw.notCheckedCount),
    notChecked: list(raw.notChecked, (row) => ({ userId: text(row.userId), name: text(row.name, text(row.userId, 'Unnamed employee')) })),
    noHistory: flag(raw.noHistory),
    needsConfirmation: flag(raw.needsConfirmation),
    ok: flag(raw.ok),
    reason: textOrNull(raw.reason),
    unverifiedTemplates: list(raw.unverifiedTemplates, (row) => ({ name: text(row.name, 'Unnamed template'), reason: text(row.reason) })),
    results: list(raw.results, (row) => ({
      userId: text(row.userId),
      name: text(row.name, text(row.userId, 'Unnamed employee')),
      period: period(row.period) || { year: 0, month: 1 },
      ok: flag(row.ok),
      legacy: figures(row.legacy),
      template: figures(row.template),
      differences: list(row.differences, (diff) => ({
        field: text(diff.field), label: text(diff.label, text(diff.field)), legacy: money(diff.legacy), template: money(diff.template),
        difference: money(diff.difference), message: textOrNull(diff.message) || undefined,
      })),
      notes: list(row.notes, messageItem),
    })),
    resultsTruncated: flag(raw.resultsTruncated),
    detailHidden: flag(raw.detailHidden),
    at: textOrNull(raw.at),
    by: textOrNull(raw.by),
  };
}

export function normalizeReport(value: unknown): DryRunReport {
  if (!isObject(value) || !isObject(value.summary)) throw new EngineAnswerError();
  const summary = value.summary;
  const last = rec(value.lastLegacyPeriod);
  const lastPeriod = period(last);
  return {
    generatedAt: text(value.generatedAt),
    generatedBy: textOrNull(value.generatedBy),
    summary: {
      profiles: count(summary.profiles), templates: count(summary.templates), toAssign: count(summary.toAssign),
      cannotAssign: count(summary.cannotAssign), alreadyOnTemplate: count(summary.alreadyOnTemplate), skipped: count(summary.skipped),
      unmappedItems: count(summary.unmappedItems), inFlightRuns: count(summary.inFlightRuns), inFlightCycles: count(summary.inFlightCycles),
      reconciliationOk: flag(summary.reconciliationOk),
    },
    lastLegacyPeriod: lastPeriod ? { ...lastPeriod, runs: count(last.runs) } : null,
    inFlight: inFlight(value.inFlight),
    templates: list(value.templates, (template) => {
      const source = isObject(template.source) ? template.source : null;
      return {
        sourceKey: text(template.sourceKey),
        name: text(template.name, 'Unnamed template'),
        currency: text(template.currency),
        countryCode: textOrNull(template.countryCode),
        employees: count(template.employees),
        templateId: textOrNull(template.templateId),
        templateVersion: numOrNull(template.templateVersion),
        source: source ? { label: textOrNull(source.label) || undefined, versionLabel: textOrNull(source.versionLabel) || undefined } : null,
        components: list(template.components, (component) => {
          const tax = isObject(component.tax) ? component.tax : null;
          return {
            code: text(component.code), name: text(component.name, text(component.code)), kind: text(component.kind),
            formula: textOrNull(component.formula) || undefined,
            tax: tax ? { taxableFormula: text(tax.taxableFormula), method: text(tax.method) } : undefined,
          };
        }),
        unmapped: list(template.unmapped, messageItem),
        notes: Array.isArray(template.notes) ? template.notes.filter((note): note is string => typeof note === 'string') : [],
      };
    }),
    employees: list(value.employees, (row) => {
      const action = (['assign', 'invalid', 'already_on_template', 'skipped'] as const).find((known) => known === row.action);
      if (!action) return null;
      return {
        userId: text(row.userId),
        name: text(row.name, text(row.userId, 'Unnamed employee')),
        employeeId: textOrNull(row.employeeId),
        action,
        reason: textOrNull(row.reason) || undefined,
        template: textOrNull(row.template) || undefined,
        unmapped: list(row.unmapped, messageItem),
        errors: list(row.errors, messageItem),
      };
    }),
    employeesTruncated: flag(value.employeesTruncated),
    reconciliation: normalizeReconciliation(value.reconciliation),
  };
}

const STEP_ACTIONS: HistoryAction[] = ['dry_run', 'apply', 'reconcile', 'abort', 'switch'];
const MIGRATION_STATUSES: MigrationStatus[] = ['not_started', 'applied', 'reconciled', 'mismatch', 'aborted', 'switched'];

function applySummary(value: unknown): ApplySummary | null {
  if (!isObject(value)) return null;
  const cannotAssign = list(value.cannotAssign, (row) => ({
    userId: text(row.userId), name: text(row.name, text(row.userId, 'Unnamed employee')), errors: list(row.errors, messageItem),
  }));
  return {
    at: text(value.at),
    by: textOrNull(value.by),
    templatesCreated: count(value.templatesCreated),
    templatesReused: count(value.templatesReused),
    assigned: count(value.assigned),
    alreadyOnTemplate: count(value.alreadyOnTemplate),
    refreshed: count(value.refreshed),
    accepted: list(value.accepted, (row) => ({
      userId: text(row.userId), name: text(row.name, text(row.userId, 'Unnamed employee')),
      notes: Array.isArray(row.notes) ? row.notes.filter((note): note is string => typeof note === 'string') : [],
    })),
    acceptedCount: count(value.acceptedCount),
    cannotAssign,
    cannotAssignCount: typeof value.cannotAssignCount === 'number' ? count(value.cannotAssignCount) : cannotAssign.length,
    remaining: count(value.remaining),
  };
}

export function normalizeStatus(value: unknown): EngineStatus {
  if (!isObject(value) || (value.engine !== 'legacy' && value.engine !== 'templates')) throw new EngineAnswerError();
  const migration = rec(value.migration);
  const checks = rec(value.checks);
  const confirmation = rec(value.confirmation);
  const lastAbort = isObject(migration.lastAbort) ? { at: text(migration.lastAbort.at), unassigned: count(migration.lastAbort.unassigned) } : null;
  return {
    engine: value.engine,
    revision: count(value.revision),
    switchedAt: textOrNull(value.switchedAt),
    switchedByName: textOrNull(value.switchedByName),
    stepRunning: textOrNull(value.stepRunning),
    migration: {
      status: MIGRATION_STATUSES.find((known) => known === migration.status) || 'not_started',
      attempt: Math.max(1, count(migration.attempt)),
      templates: list(migration.templates, (template) => (text(template.templateId) ? {
        templateId: text(template.templateId), name: text(template.name, 'Unnamed template'), version: count(template.version), status: text(template.status),
      } : null)),
      assignedCount: count(migration.assignedCount),
      lastApply: applySummary(migration.lastApply),
      reconciliation: isObject(migration.reconciliation) ? normalizeReconciliation(migration.reconciliation) : null,
      lastAbort,
    },
    checks: {
      inFlight: inFlight(checks.inFlight),
      employeesWithoutTemplate: count(checks.employeesWithoutTemplate),
      blockers: list(checks.blockers, messageItem),
    },
    canSwitch: flag(value.canSwitch),
    confirmation: { required: flag(confirmation.required), message: textOrNull(confirmation.message) },
    history: list(value.history, (entry) => {
      const action = STEP_ACTIONS.find((known) => known === entry.action);
      return action ? { action, at: text(entry.at), byName: textOrNull(entry.byName) || textOrNull(entry.by), outcome: text(entry.outcome) } : null;
    }),
    actor: { canManage: flag(rec(value.actor).canManage) },
  };
}

const BASE = '/payroll/engine';

export async function getEngineStatus() {
  const response = await api.get(BASE);
  return normalizeStatus(response.data);
}

/** Writes nothing on the server: the report lives only on this page. */
export async function runDryRun() {
  const response = await api.post(`${BASE}/migration/dry-run`, {});
  return normalizeReport(rec(response.data).report);
}

export async function applyMigration() {
  const response = await api.post(`${BASE}/migration/apply`, {});
  const result = applySummary(rec(response.data).result);
  if (!result) throw new EngineAnswerError();
  return result;
}

export async function reconcileMigration() {
  const response = await api.post(`${BASE}/migration/reconcile`, {});
  return normalizeReconciliation(rec(response.data).reconciliation);
}

export async function abortMigration() {
  const response = await api.post(`${BASE}/migration/abort`, {});
  const result = rec(response.data).result;
  if (!isObject(result)) throw new EngineAnswerError();
  return { unassigned: count(result.unassigned) };
}

/** `confirmUnreconciled`: the owner confirmed what reconcile could not check (status.confirmation). */
export async function switchEngine(expectedRevision: number, confirmUnreconciled = false) {
  const response = await api.post(`${BASE}/switch`, { confirm: true, expectedRevision, ...(confirmUnreconciled ? { confirmUnreconciled: true } : {}) });
  const result = rec(response.data).result;
  if (!isObject(result) || result.engine !== 'templates') throw new EngineAnswerError();
  return { engine: result.engine as PayrollEngine, switchedAt: text(result.switchedAt), revision: count(result.revision) };
}

export const MIGRATION_STATUS_LABELS: Record<MigrationStatus, string> = {
  not_started: 'Not started',
  applied: 'Applied, not reconciled',
  reconciled: 'Reconciled',
  mismatch: 'Does not reconcile',
  aborted: 'Undone',
  switched: 'Switched',
};

export const HISTORY_LABELS: Record<HistoryAction, string> = {
  dry_run: 'Dry run',
  apply: 'Applied',
  reconcile: 'Reconciled',
  abort: 'Undone',
  switch: 'Switched to Pay templates',
};
