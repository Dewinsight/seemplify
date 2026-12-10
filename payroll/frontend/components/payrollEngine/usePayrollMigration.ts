'use client';

import { useRef, useState } from 'react';
import useSWR from 'swr';

import {
  abortMigration, applyMigration, Blocker, DryRunReport, EngineApiError, EngineStatus, getEngineStatus, MigrationStep,
  reconcileMigration, runDryRun, switchEngine, toEngineError,
} from '@/lib/payrollEngine';

export type MigrationNotice =
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'blocked'; message: string; blockers: Blocker[] };

/**
 * The owner's move to Pay templates (SS-16 phase 6). Components read this
 * and render; they never call the API.
 *
 * One step at a time, decided synchronously (an in-flight ref): a double
 * click must not send two applies. The server is the real guard (a lease per
 * organisation, a conditional switch on the revision); this saves a pointless
 * request and keeps the buttons honest.
 *
 * The dry run writes nothing on the server (review N1), so its report lives
 * here, in the page, until the page is left or the migration moves on.
 */
export function usePayrollMigration() {
  const { data: status, error, isLoading, mutate } = useSWR<EngineStatus, unknown>(['payroll-engine'], getEngineStatus, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [busy, setBusy] = useState<MigrationStep | null>(null);
  const [notice, setNotice] = useState<MigrationNotice | null>(null);
  const [report, setReport] = useState<DryRunReport | null>(null);
  const inFlight = useRef(false);
  const loadError: EngineApiError | null = error ? toEngineError(error, 'The migration status could not be loaded.') : null;

  async function perform<T>(step: MigrationStep, work: () => Promise<T>, describe: (result: T) => string) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(step);
    setNotice(null);
    try {
      const result = await work();
      setNotice({ kind: 'success', message: describe(result) });
      return true;
    } catch (caught) {
      const failure = toEngineError(caught, 'That step did not finish. Reload the page to see what was saved, then try again.');
      setNotice(failure.blockers.length > 0
        ? { kind: 'blocked', message: failure.message, blockers: failure.blockers }
        : { kind: 'error', message: failure.message });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(null);
      // Whatever happened, show what the server now holds (a 503 may have saved part of a step).
      await mutate();
    }
  }

  const dryRun = () => perform('dry-run', async () => {
    const result = await runDryRun();
    setReport(result);
    return result;
  }, (result) => {
    const { summary, reconciliation } = result;
    if (!summary.reconciliationOk) return 'Dry run finished. Nothing was saved. Check the items below before you apply.';
    const moves = `Dry run finished: ${summary.toAssign} employees would move to ${summary.templates} template${summary.templates === 1 ? '' : 's'}`;
    if (reconciliation.noHistory) return `${moves}. There is no locked legacy run to check them against. Nothing was saved.`;
    return `${moves}, and the result matches the last legacy run. Nothing was saved.`;
  });

  const apply = () => perform('apply', applyMigration, (result) => {
    const refreshed = result.refreshed > 0
      ? ` Brought salary profile changes over for ${result.refreshed} employee${result.refreshed === 1 ? '' : 's'}.`
      : '';
    const accepted = result.acceptedCount > 0
      ? ` Accepted salary profile changes the templates cannot carry for ${result.acceptedCount} employee${result.acceptedCount === 1 ? '' : 's'}: ${result.accepted.map((row) => row.name).join(', ')}${result.acceptedCount > result.accepted.length ? ' and others' : ''}. Check their pay setup.`
      : '';
    return result.remaining > 0
      ? `Moved ${result.assigned} employees.${refreshed}${accepted} ${result.remaining} are left: apply again to continue.`
      : `Templates ready and ${result.assigned} employees moved.${refreshed}${accepted} Reconcile next.`;
  });

  const reconcile = () => perform('reconcile', reconcileMigration, (result) => {
    if (!result.ok) return `${result.mismatched} of ${result.checked} employees checked do not match. See the differences below.`;
    if (result.noHistory) return 'There is no locked legacy run to check against. You will be asked to confirm the templates yourself before switching.';
    if (result.notCheckedCount > 0) return `Reconciled: ${result.matched} of ${result.checked} employees checked match to the kobo. ${result.notCheckedCount} could not be checked (no legacy payslip).`;
    return `Reconciled: all ${result.checked} employees match the last legacy run to the kobo.`;
  });

  const abort = () => perform('abort', async () => {
    const result = await abortMigration();
    setReport(null);
    return result;
  }, (result) => `Migration undone: ${result.unassigned} employees taken off the migrated templates. Legacy payroll runs on as before.`);

  /** `confirmUnreconciled`: the owner ticked the box for what reconcile could not check. */
  const switchToTemplates = (confirmUnreconciled = false) => {
    if (!status) return Promise.resolve(false);
    return perform('switch', () => switchEngine(status.revision, confirmUnreconciled), () => 'Payroll now runs on Pay templates. Legacy payroll history stays readable.');
  };

  return {
    status,
    loadError,
    isLoading,
    busy,
    notice,
    report,
    dismissNotice: () => setNotice(null),
    reload: () => mutate(),
    dryRun,
    apply,
    reconcile,
    abort,
    switchToTemplates,
  };
}

export type PayrollMigrationController = ReturnType<typeof usePayrollMigration>;
