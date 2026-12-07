'use client';

import { useRef, useState } from 'react';
import useSWR from 'swr';

import {
  abortMigration, applyMigration, Blocker, EngineApiError, EngineStatus, getEngineStatus, MigrationStep,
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
 */
export function usePayrollMigration() {
  const { data: status, error, isLoading, mutate } = useSWR<EngineStatus, unknown>(['payroll-engine'], getEngineStatus, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [busy, setBusy] = useState<MigrationStep | null>(null);
  const [notice, setNotice] = useState<MigrationNotice | null>(null);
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

  const dryRun = () => perform('dry-run', runDryRun, (report) => (report.summary.reconciliationOk
    ? `Dry run finished: ${report.summary.toAssign} employees would move to ${report.summary.templates} template${report.summary.templates === 1 ? '' : 's'}, and the result matches the last legacy run. Nothing was changed.`
    : 'Dry run finished. Nothing was changed. Check the items below before you apply.'));

  const apply = () => perform('apply', applyMigration, (result) => (result.remaining > 0
    ? `Moved ${result.assigned} employees. ${result.remaining} are left: apply again to continue.`
    : `Templates ready and ${result.assigned} employees moved. Reconcile next.`));

  const reconcile = () => perform('reconcile', reconcileMigration, (result) => (result.ok
    ? `Reconciled: all ${result.sampled} employees match the last legacy run to the kobo.`
    : `${result.mismatched} of ${result.sampled} employees do not match. See the differences below.`));

  const abort = () => perform('abort', abortMigration, (result) => `Migration undone: ${result.unassigned} employees taken off the migrated templates. Legacy payroll carries on as before.`);

  const switchToTemplates = () => {
    if (!status) return Promise.resolve(false);
    return perform('switch', () => switchEngine(status.revision), () => 'Payroll now runs on Pay templates. Legacy payroll history stays readable.');
  };

  return {
    status,
    loadError,
    isLoading,
    busy,
    notice,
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
