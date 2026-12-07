'use client';

import { useRef, useState } from 'react';
import useSWR from 'swr';

import {
  approvePayRun, calculatePayRun, cancelPayRun, getPayRun, PayRun, PayRunApiError, rejectPayRun, retractPayRun,
  submitPayRun, toPayRunError,
} from '@/lib/payRuns';

export type RunBusy = 'calculate' | 'submit' | 'approve' | 'reject' | 'cancel' | 'retract' | null;

export type RunNotice =
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'blocked'; message: string; employees: NonNullable<PayRunApiError['employees']> }
  | { kind: 'invalid'; message: string };

type Drafts = Record<string, Record<string, string>>;

/** Refusals that name the employees concerned: shown as a list under the message. */
const LISTS_EMPLOYEES = new Set(['PAY_RUN_BLOCKED', 'PAY_RUN_STALE', 'PAY_RUN_EMPLOYEE_ALREADY_PAID', 'PAY_RUN_EARLIER_PERIOD_OPEN', 'PAY_RUN_LATER_PERIOD_LOCKED']);

const sameSet = (left: string[], right: string[]) => left.length === right.length && left.every((item) => right.includes(item));

/**
 * The run page's state: the run from the API, the unsaved run inputs and
 * exclusions, and every action. Components read this and render; they never
 * call the API themselves.
 */
export function usePayRun(id: string) {
  const { data: run, error, isLoading, mutate } = useSWR<PayRun, unknown>(['pay-run', id], () => getPayRun(id), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [drafts, setDrafts] = useState<Drafts>({});
  const [draftExcluded, setDraftExcluded] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<RunBusy>(null);
  const [notice, setNotice] = useState<RunNotice | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const savedExcluded = (run?.rows || []).filter((row) => row.excluded).map((row) => row.userId);
  const excluded = draftExcluded ?? savedExcluded;
  const dirty = Object.keys(drafts).length > 0 || !sameSet(excluded, savedExcluded);
  const loadError = error ? toPayRunError(error, 'The payroll run could not be loaded.') : null;

  function inputValue(userId: string, key: string) {
    const draft = drafts[userId];
    if (draft && key in draft) return draft[key];
    const saved = run?.rows.find((row) => row.userId === userId)?.runInputs?.[key];
    return saved === undefined || saved === null ? '' : String(saved);
  }

  function setInput(userId: string, key: string, value: string) {
    setDrafts((current) => {
      const saved = run?.rows.find((row) => row.userId === userId)?.runInputs || {};
      const base = current[userId] || Object.fromEntries(Object.entries(saved).map(([name, item]) => [name, String(item ?? '')]));
      return { ...current, [userId]: { ...base, [key]: value } };
    });
  }

  function toggleExcluded(userId: string) {
    setDraftExcluded(excluded.includes(userId) ? excluded.filter((item) => item !== userId) : [...excluded, userId]);
  }

  function discard() {
    setDrafts({});
    setDraftExcluded(null);
    setFieldErrors({});
  }

  // One action at a time, decided synchronously: a second click (or Enter)
  // before React re-renders must not send a second request (review N2).
  const inFlight = useRef(false);

  async function perform(kind: Exclude<RunBusy, null>, work: (current: PayRun) => Promise<PayRun>, success: (next: PayRun) => string) {
    if (!run || inFlight.current) return false;
    inFlight.current = true;
    setBusy(kind);
    setNotice(null);
    try {
      const next = await work(run);
      await mutate(next, { revalidate: false });
      discard();
      setNotice({ kind: 'success', message: success(next) });
      return true;
    } catch (caught) {
      const failure = toPayRunError(caught, 'That did not work. Try again.');
      if (failure.code === 'PAY_RUN_CONFLICT') {
        setNotice({ kind: 'conflict', message: 'Someone else changed this run while you had it open. Reload it to see the latest version.' });
      } else if (failure.employees?.length && LISTS_EMPLOYEES.has(failure.code || '')) {
        setNotice({
          kind: 'blocked',
          message: failure.message,
          employees: failure.employees.map((employee) => ({
            ...employee,
            blockers: employee.blockers ?? (employee.message ? [{ code: employee.code || failure.code || '', message: employee.message }] : []),
          })),
        });
      } else if (failure.status === 400 && failure.fieldErrors.length > 0) {
        setFieldErrors(Object.fromEntries(failure.fieldErrors.map((item) => [item.path, item.message])));
        setNotice({ kind: 'invalid', message: failure.message });
      } else {
        setNotice({ kind: 'error', message: failure.message });
        // Delta review N-a: a bank file made since this page loaded; reload
        // the run so the retract form shows the "not uploaded" confirmation.
        if (failure.code === 'PAY_RUN_RETRACT_EXPORTED') void mutate();
      }
      return false;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const calculate = () => perform('calculate', (current) => calculatePayRun(id, {
    expectedRevision: current.revision,
    ...(Object.keys(drafts).length > 0 ? { runInputs: drafts } : {}),
    excludedUserIds: excluded,
  }), (next) => `Calculated ${next.totals.employees} ${next.totals.employees === 1 ? 'employee' : 'employees'}.`);

  const submit = (comment: string) => perform('submit', (current) => submitPayRun(id, { expectedRevision: current.revision, comment }),
    () => 'Sent for approval.');

  const approve = (comment: string) => perform('approve', (current) => approvePayRun(id, { expectedRevision: current.revision, comment }),
    (next) => (next.status === 'approved' ? 'Approved. The payslips are locked.' : 'Approved. The run moves to the next level.'));

  const reject = (comment: string) => perform('reject', (current) => rejectPayRun(id, { expectedRevision: current.revision, comment }),
    () => 'Sent back to HR with your comment.');

  const cancel = () => perform('cancel', (current) => cancelPayRun(id, { expectedRevision: current.revision }), () => 'Run cancelled.');

  const retract = (comment: string, bankFileNotUploaded = false) => perform('retract', () => retractPayRun(id, comment, bankFileNotUploaded),
    (next) => `Run retracted. ${next.retraction?.deletedPayslips ?? 0} payslips removed.`);

  async function reload() {
    discard();
    setNotice(null);
    await mutate();
  }

  return {
    run, isLoading, loadError, busy, notice, fieldErrors, dirty, excluded,
    inputValue, setInput, toggleExcluded, discard, reload,
    calculate, submit, approve, reject, cancel, retract,
    dismissNotice: () => setNotice(null),
  };
}

export type PayRunController = ReturnType<typeof usePayRun>;
