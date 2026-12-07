'use client';

import { useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';

import {
  downloadPayslipsZip, downloadRegister, downloadRemittance, DownloadedFile, EmailResult, emailRunPayslips, exportBankFile,
  FileType, getRunOutputs, markRunPaid, PayRun, PayRunApiError, RunOutputs, saveDownload, toPayRunError,
} from '@/lib/payRuns';

export type OutputBusy = 'bank' | 'remittance' | 'register' | 'payslips' | 'paid' | 'email' | null;

export type OutputNotice =
  | { kind: 'success'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'blocked'; message: string; employees: NonNullable<PayRunApiError['employees']> }
  | { kind: 'invalid'; message: string };

/**
 * The outputs of an approved run (SS-16 phase 5): the bank file, remittance
 * schedules, register, payslip PDFs, payslip email and mark paid. Like
 * usePayRun, components read this and render; they never call the API.
 *
 * One action at a time, decided synchronously (an in-flight ref, not state):
 * a double click must not make two bank exports or two mark-paid requests.
 * The server is still the real guard (conditional transitions); this only
 * saves a pointless second request.
 */
export function useRunOutputs(run: PayRun) {
  const { mutate: mutateKey } = useSWRConfig();
  const canDownload = Boolean(run.actions.canDownload);
  const outputsKey = canDownload ? ['pay-run-outputs', run.id, run.revision] : null;
  const { data: outputs, error, isLoading, mutate } = useSWR<RunOutputs, unknown>(outputsKey, () => getRunOutputs(run.id), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [busy, setBusy] = useState<OutputBusy>(null);
  const [notice, setNotice] = useState<OutputNotice | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [emailResult, setEmailResult] = useState<EmailResult | null>(null);
  const inFlight = useRef(false);
  const loadError = error ? toPayRunError(error, 'The run’s files could not be loaded.') : null;

  /** The run page reads ['pay-run', id]: refresh it (status, revision, export log). */
  const refreshRun = (next?: PayRun) => mutateKey(['pay-run', run.id], next, next ? { revalidate: false } : undefined);

  async function perform<T>(kind: Exclude<OutputBusy, null>, work: () => Promise<T>, after: (result: T) => Promise<string> | string) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(kind);
    setNotice(null);
    setFieldErrors({});
    try {
      const result = await work();
      setNotice({ kind: 'success', message: await after(result) });
      return true;
    } catch (caught) {
      const failure = toPayRunError(caught, 'That did not work. Try again.');
      if (failure.code === 'PAY_RUN_CONFLICT') {
        setNotice({ kind: 'conflict', message: 'Someone else changed this run while you had it open. Reload it to see the latest version.' });
      } else if ((failure.code === 'PAY_RUN_BANK_ACCOUNTS' || failure.code === 'PAY_RUN_MANUAL_PAYMENTS') && failure.employees?.length) {
        setNotice({ kind: 'blocked', message: failure.message, employees: failure.employees });
        void mutate();
      } else if (failure.code === 'PAY_RUN_REEXPORT_CONFIRM' || failure.code === 'PAY_RUN_FORMAT_UNVERIFIED') {
        // The page asks before sending these; the server saying so means the page was out of date.
        setNotice({ kind: 'error', message: failure.message });
        void Promise.all([refreshRun(), mutate()]);
      } else if (failure.status === 400 && failure.fieldErrors.length > 0) {
        setFieldErrors(Object.fromEntries(failure.fieldErrors.map((item) => [item.path, item.message])));
        setNotice({ kind: 'invalid', message: failure.message });
      } else {
        setNotice({ kind: 'error', message: failure.message });
        // A run that moved on (paid elsewhere) shows its new state.
        if (failure.status === 409) void refreshRun();
      }
      return false;
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  const download = (kind: 'remittance' | 'register' | 'payslips', request: () => Promise<DownloadedFile>) =>
    perform(kind, request, (file) => {
      saveDownload(file);
      return `Downloaded ${file.filename}.`;
    });

  /**
   * confirmReexport: the person saw the earlier export and confirmed it was
   * not uploaded (review S2). acknowledgeManualPayments: they will pay the
   * employees left out of the file another way (review N5).
   */
  const exportBank = (format: string, fileType: FileType, flags: { confirmReexport?: boolean; acknowledgeManualPayments?: boolean } = {}) => perform('bank',
    () => exportBankFile(run.id, { expectedRevision: run.revision, format, fileType, ...flags }),
    async (file) => {
      saveDownload(file);
      await refreshRun();
      return `Downloaded ${file.filename}${file.exportId ? ` (export ${file.exportId})` : ''}. Upload it in your bank, then mark the run paid once the payments go out.`;
    });

  const markPaid = (paidAt: string, paymentReference: string) => perform('paid',
    () => markRunPaid(run.id, { expectedRevision: run.revision, paidAt, ...(paymentReference ? { paymentReference } : {}) }),
    async ({ run: next, alreadyPaid }) => {
      await Promise.all([refreshRun(next), mutate()]);
      return alreadyPaid
        ? 'This run was already marked paid. Its payslips are now all shown as paid.'
        : 'Marked paid. The payslips show as paid and the run is now read-only.';
    });

  const emailPayslips = () => perform('email', () => emailRunPayslips(run.id), async (result) => {
    setEmailResult(result);
    await mutate();
    const parts = [`${result.sent} sent`];
    if (result.alreadySent) parts.push(`${result.alreadySent} already sent before`);
    if (result.noEmail) parts.push(`${result.noEmail} without an email address`);
    if (result.failed) parts.push(`${result.failed} failed`);
    if (result.inProgress) parts.push(`${result.inProgress} being sent by someone else`);
    return `Payslip emails: ${parts.join(', ')}.${result.remaining > 0 ? ` ${result.remaining} still to send: press Email payslips again.` : ''}`;
  });

  async function reload() {
    setNotice(null);
    setFieldErrors({});
    await Promise.all([refreshRun(), mutate()]);
  }

  return {
    outputs, isLoading, loadError, busy, notice, fieldErrors, emailResult,
    exportBank,
    downloadRemittance: (fileType: FileType, payee?: string) => download('remittance', () => downloadRemittance(run.id, fileType, payee)),
    downloadRegister: (fileType: FileType) => download('register', () => downloadRegister(run.id, fileType)),
    downloadPayslips: () => download('payslips', () => downloadPayslipsZip(run.id)),
    markPaid, emailPayslips, reload,
    clearFieldError: (path: string) => setFieldErrors((current) => {
      if (!(path in current)) return current;
      const next = { ...current };
      delete next[path];
      return next;
    }),
  };
}

export type RunOutputsController = ReturnType<typeof useRunOutputs>;
