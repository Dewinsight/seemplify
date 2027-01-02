'use client';

import { FormEvent, useId, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Landmark,
  Mail,
  RefreshCw,
  ShieldAlert,
} from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import { fieldClass } from '@/components/payTemplates/draft';
import { formatPayrollMoney } from '@/lib/payrollMoney';
import { FileType, PayRun } from '@/lib/payRuns';
import { RunOutputsController, useRunOutputs } from './useRunOutputs';
import { BusyMark } from '@/components/BusyMark';

/**
 * What happens after approval (SS-16 phase 5, spec 7.2-7.5 and 10 item 5):
 * the bank upload file, remittance schedules, the register, payslip PDFs and
 * email, mark paid, and the export log. Seemplify prepares the files; the
 * payments themselves are made from the organization's bank.
 *
 * What a person may do comes from the API (run.actions): report:export for
 * the files, run-execute or the final approval level for mark paid, HR for
 * email. Nothing here guesses a permission.
 */

const buttonBase = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 aria-disabled:cursor-progress disabled:cursor-not-allowed disabled:opacity-50';
const primaryButton = `${buttonBase} bg-amber-500 font-semibold text-zinc-950 hover:bg-amber-400`;
const secondaryButton = `${buttonBase} border border-zinc-600 text-zinc-200 hover:border-zinc-400 hover:text-zinc-100`;
// min-w-0: grid items and fieldsets default to min-content width; without it a long label widens the page on a phone (QA-B2).
const card = 'min-w-0 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5';

/** Today in Lagos, YYYY-MM-DD: the day the server checks the paid date against (delta review N-d). */
function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function when(value: string | null | undefined) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function day(value: string | null | undefined) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function Spinner({ on, icon: Icon }: { on: boolean; icon: typeof Download }) {
  return on ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Icon className="h-4 w-4" aria-hidden="true" />;
}

/** CSV or XLSX, as a radio group so the choice is one tab stop and arrow keys move it. */
function FileTypeChoice({ name, value, onChange, label }: { name: string; value: FileType; onChange: (next: FileType) => void; label: string }) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium text-zinc-200">{label}</legend>
      <div className="mt-1.5 inline-flex rounded-lg border border-zinc-700 p-0.5">
        {(['csv', 'xlsx'] as const).map((type) => (
          <label key={type} className={`relative inline-flex min-h-10 min-w-16 cursor-pointer items-center justify-center rounded-md px-3 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-amber-400 ${
            value === type ? 'bg-amber-500 text-zinc-950' : 'text-zinc-300 hover:text-zinc-100'
          }`}>
            <input type="radio" name={name} value={type} checked={value === type} onChange={() => onChange(type)} className="sr-only" />
            {type.toUpperCase()}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Steps({ run }: { run: PayRun }) {
  const exported = run.status === 'exported' || run.status === 'paid' || (run.bankExports?.length || 0) > 0;
  const paid = run.status === 'paid';
  const steps = [
    { label: 'Download the bank file', done: exported },
    { label: 'Upload it and pay from your bank', done: paid },
    { label: 'Mark the run paid', done: paid },
  ];
  const current = steps.findIndex((step) => !step.done);
  return (
    <ol className="grid gap-2 sm:grid-cols-3" aria-label="After approval">
      {steps.map((step, index) => (
        <li key={step.label} className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm ${
          step.done ? 'border-emerald-500/40 text-emerald-200' : index === current ? 'border-amber-400/60 text-zinc-100' : 'border-zinc-800 text-zinc-400'
        }`}>
          <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
            step.done ? 'border-emerald-500/60 text-emerald-300' : index === current ? 'border-amber-400 text-amber-300' : 'border-zinc-700'
          }`}>
            {step.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
          </span>
          <span>{step.label}<span className="sr-only">{step.done ? ': done' : index === current ? ': next' : ': later'}</span></span>
        </li>
      ))}
    </ol>
  );
}

function Notice({ controller }: { controller: RunOutputsController }) {
  const { notice } = controller;
  return (
    <>
      <div role="status" aria-live="polite" className={notice?.kind === 'success' ? 'rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200' : 'sr-only'}>
        {notice?.kind === 'success' ? notice.message : ''}
      </div>
      {notice && notice.kind !== 'success' ? (
        <div role="alert" className={`rounded-lg border px-4 py-3 text-sm ${notice.kind === 'conflict' ? 'border-amber-500/50 pt-tone-warning bg-amber-950/30 text-amber-100' : 'border-red-500/40 pt-tone-error bg-red-950/30 text-red-100'}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{notice.message}</p>
            {notice.kind === 'conflict' ? (
              <button type="button" onClick={() => void controller.reload()} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-amber-400/60 px-3 font-medium hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
                <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reload
              </button>
            ) : null}
          </div>
          {notice.kind === 'blocked' ? (
            <ul className="mt-2 list-disc space-y-0.5 pl-6 text-xs">
              {notice.employees.map((employee) => (
                <li key={`${employee.userId}-${employee.code}`}><span className="font-medium">{employee.name || employee.userId}</span>: {employee.message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function BankFileCard({ run, controller }: { run: PayRun; controller: RunOutputsController }) {
  const { outputs, busy } = controller;
  const [format, setFormat] = useState<string | null>(null);
  const [fileType, setFileType] = useState<FileType>('csv');
  const [manualAcknowledged, setManualAcknowledged] = useState(false);
  const [missingAcknowledgement, setMissingAcknowledgement] = useState(false);
  const [confirmingReexport, setConfirmingReexport] = useState(false);
  const acknowledgeId = useId();
  if (!outputs) return null;
  const { bankFile, settings } = outputs;
  // Review B1: a layout pending verification is shown, never chosen.
  const usable = settings.formats.filter((item) => item.verified);
  const chosen = format ?? settings.defaultBankFormat;
  const layout = usable.find((item) => item.key === chosen) || usable[0];
  const previewOnly = Boolean(bankFile.previewOnly);
  const canExport = Boolean(run.actions.canExportBankFile) && !previewOnly;
  const currency = run.totals.currency;
  const previous = bankFile.lastExport;
  const manual = bankFile.manual;

  function download() {
    if (!layout) return;
    if (manual.length > 0 && !manualAcknowledged) {
      setMissingAcknowledgement(true);
      document.getElementById(acknowledgeId)?.focus();
      return;
    }
    // Review S2: a second file for the run is asked about first.
    if (previous) { setConfirmingReexport(true); return; }
    void controller.exportBank(layout.key, fileType, { acknowledgeManualPayments: manual.length > 0 });
  }

  return (
    <section aria-labelledby="bank-file-title" className={card}>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300"><Landmark className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h3 id="bank-file-title" className="text-base font-semibold text-zinc-100">Bank upload file</h3>
          <p className="mt-0.5 text-sm text-zinc-400">One payment per employee with net pay, for your bank’s bulk transfer upload.</p>
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-xs uppercase tracking-wide text-zinc-400">Payments</dt><dd className="mt-0.5 font-mono tabular-nums text-zinc-100" data-testid="bank-file-rows">{bankFile.rowCount}</dd></div>
        <div><dt className="text-xs uppercase tracking-wide text-zinc-400">Total</dt><dd className="mt-0.5 font-mono tabular-nums text-zinc-100" data-testid="bank-file-total">{formatPayrollMoney(bankFile.total, currency)}</dd></div>
        <div className="col-span-2 sm:col-span-1"><dt className="text-xs uppercase tracking-wide text-zinc-400">Narration</dt><dd className="mt-0.5 break-words font-mono text-zinc-100">{bankFile.narration}</dd></div>
      </dl>

      {manual.length > 0 ? (
        <div className="mt-4 rounded-lg border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-3 py-2.5 text-sm text-amber-100" data-testid="bank-file-manual">
          <p className="flex items-start gap-2 font-medium"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Not in the file: {manual.length} {manual.length === 1 ? 'payment' : 'payments'}, {formatPayrollMoney(bankFile.manualTotal, currency)}. {manual.length === 1 ? 'Their bank has' : 'Their banks have'} no CBN code, so pay {manual.length === 1 ? 'it' : 'them'} another way.
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-6 text-xs">
            {manual.map((item) => <li key={item.userId}><span className="font-medium">{item.name}</span>: {formatPayrollMoney(item.amount, currency)}. {item.message}</li>)}
          </ul>
        </div>
      ) : null}

      {bankFile.skipped.length > 0 ? (
        <p className="mt-3 text-xs text-zinc-400">Left out with no net pay: {bankFile.skipped.map((item) => item.name).join(', ')}.</p>
      ) : null}

      {bankFile.problems.length > 0 ? (
        <div className="mt-4 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2.5 text-sm text-red-100" data-testid="bank-file-problems">
          <p className="flex items-start gap-2 font-medium"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {bankFile.problems.length} {bankFile.problems.length === 1 ? 'employee needs' : 'employees need'} a valid approved bank account before the file can be made.
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-6 text-xs">
            {bankFile.problems.map((problem) => <li key={`${problem.userId}-${problem.code}`}><span className="font-medium">{problem.name}</span>: {problem.message}</li>)}
          </ul>
        </div>
      ) : null}

      {previewOnly && run.status !== 'paid' ? (
        <p className="mt-4 border-t border-zinc-800 pt-4 text-sm text-zinc-300">Bank files can be downloaded on a paid plan. On the free trial you can check every payment here first.</p>
      ) : null}

      {canExport ? (
        <div className="mt-4 space-y-4 border-t border-zinc-800 pt-4">
          <fieldset className="min-w-0">
            <legend className="text-sm font-medium text-zinc-200">Layout</legend>
            <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
              {settings.formats.map((item) => (
                <label key={item.key} className={`flex min-h-11 items-start gap-2.5 rounded-lg border px-3 py-2 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-amber-400 ${
                  !item.verified ? 'cursor-not-allowed border-dashed border-zinc-700 text-zinc-400'
                    : layout?.key === item.key ? 'cursor-pointer border-amber-400/70 bg-amber-500/5 text-zinc-100' : 'cursor-pointer border-zinc-700 text-zinc-300 hover:border-zinc-500'
                }`}>
                  <input
                    type="radio" name="bank-format" value={item.key} checked={item.verified && layout?.key === item.key} disabled={!item.verified}
                    onChange={() => setFormat(item.key)} aria-describedby={!item.verified ? `bank-format-${item.key}-note` : undefined}
                    className="mt-1 accent-amber-500"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">{item.label.replace(/\s*\(pending verification\)$/i, '')}</span>
                    {!item.verified ? <span className="mt-0.5 inline-block rounded-full border border-amber-500/60 px-2 py-0.5 text-xs font-medium text-amber-300">Pending verification</span> : null}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {settings.formats.filter((item) => !item.verified).map((item) => (
            <p key={item.key} id={`bank-format-${item.key}-note`} className="flex items-start gap-2 text-xs text-zinc-400" data-testid="bank-format-unverified">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />{item.note}
            </p>
          ))}
          {manual.length > 0 ? (
            <div>
              <label className="flex min-h-11 items-start gap-2.5 text-sm text-zinc-200">
                <input
                  id={acknowledgeId} type="checkbox" checked={manualAcknowledged}
                  onChange={(event) => { setManualAcknowledged(event.target.checked); if (event.target.checked) setMissingAcknowledgement(false); }}
                  aria-invalid={missingAcknowledgement} aria-describedby={missingAcknowledgement ? `${acknowledgeId}-error` : undefined}
                  className="mt-1 h-4 w-4 accent-amber-500"
                />
                <span>I will pay the {manual.length} {manual.length === 1 ? 'payment' : 'payments'} not in this file another way.</span>
              </label>
              {missingAcknowledgement ? <p id={`${acknowledgeId}-error`} className="text-sm text-red-300">Tick this to make the file without {manual.length === 1 ? 'that payment' : 'those payments'}.</p> : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-end gap-4">
            <FileTypeChoice name="bank-file-type" label="File" value={fileType} onChange={setFileType} />
            <button
              type="button"
              onClick={download}
              disabled={!bankFile.ready || !layout}
              aria-disabled={Boolean(busy) || !bankFile.ready || !layout}
              className={previous ? secondaryButton : primaryButton}
            >
              <Spinner on={busy === 'bank'} icon={Download} /> {previous ? 'Make another bank file' : 'Download bank file'}
            </button>
          </div>
          {previous ? (
            <p className="break-words text-sm text-amber-200" data-testid="bank-file-previous">
              Already made: {previous.exportId} by {previous.createdByName || 'someone'} on {when(previous.createdAt)}, {previous.rowCount} payments, {formatPayrollMoney(previous.total, currency)}. Upload only one file to the bank.
            </p>
          ) : (
            <p className="text-xs text-zinc-400">Each download is logged below. The first one marks the run as exported.</p>
          )}
          <ConfirmDialog
            open={confirmingReexport}
            title="Make a second bank file?"
            confirmLabel="Make another file"
            cancelLabel="Keep the earlier one"
            busy={busy === 'bank'}
            onConfirm={async () => {
              if (!layout) return;
              await controller.exportBank(layout.key, fileType, { confirmReexport: true, acknowledgeManualPayments: manual.length > 0 });
              setConfirmingReexport(false);
            }}
            onClose={() => setConfirmingReexport(false)}
          >
            {previous ? <>
              {previous.exportId} was made by {previous.createdByName || 'someone'} on {when(previous.createdAt)}: {previous.rowCount} payments, {formatPayrollMoney(previous.total, currency)}.
              {' '}If it was uploaded to the bank, uploading this one as well pays everyone twice. Only go on if the earlier file was not, and will not be, uploaded. This is recorded in the run’s history.
            </> : null}
          </ConfirmDialog>
        </div>
      ) : run.status === 'paid' ? (
        <p className="mt-4 border-t border-zinc-800 pt-4 text-sm text-zinc-400">This run is paid, so no new bank file can be made. Earlier exports are listed in the export log.</p>
      ) : null}
    </section>
  );
}

function RemittanceCard({ run, controller }: { run: PayRun; controller: RunOutputsController }) {
  const { outputs, busy } = controller;
  const [fileType, setFileType] = useState<FileType>('csv');
  if (!outputs) return null;
  const { remittance } = outputs;
  const currency = run.totals.currency;
  const reconciles = remittance.reconciliation.matches;

  return (
    <section aria-labelledby="remittance-title" className={card}>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-500/15 text-blue-300"><Banknote className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h3 id="remittance-title" className="text-base font-semibold text-zinc-100">Remittance schedules</h3>
          <p className="mt-0.5 text-sm text-zinc-400">Tax, pension and other deductions grouped by who you pay them to.</p>
        </div>
      </div>

      <p className={`mt-4 flex items-start gap-2 text-sm ${reconciles ? 'text-emerald-300' : 'text-red-300'}`} data-testid="remittance-reconciliation">
        {reconciles ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
        {reconciles ? 'The schedules match the run totals exactly.' : 'The schedules do not match the run totals. Do not file them; contact support.'}
      </p>

      {remittance.payees.length === 0 ? (
        <p className="mt-3 text-sm text-zinc-400">This run has no lines marked for remittance.</p>
      ) : (
        <div className="relative mt-3 overflow-x-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" role="region" aria-label="Remittance by payee" tabIndex={0}>
          <table className="w-full min-w-[420px] text-sm">
            <caption className="sr-only">Remittance by payee</caption>
            <thead className="text-left text-xs uppercase tracking-wide text-zinc-400">
              <tr><th scope="col" className="py-2 pr-3 font-medium">Payee</th><th scope="col" className="px-3 py-2 text-right font-medium">Lines</th><th scope="col" className="px-3 py-2 text-right font-medium">Amount</th><th scope="col" className="py-2 pl-3 text-right font-medium"><span className="sr-only">Download</span></th></tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {remittance.payees.map((group) => (
                <tr key={group.payee}>
                  <th scope="row" className="py-2 pr-3 text-left font-medium text-zinc-100">
                    {group.payee}
                    {group.unassigned ? <span className="ml-2 rounded-full border border-amber-500/60 px-2 py-0.5 text-xs font-medium text-amber-300">No payee set</span> : null}
                  </th>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">{group.rowCount}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-100">{formatPayrollMoney(group.total, currency)}</td>
                  <td className="py-1 pl-3 text-right">
                    <button type="button" onClick={() => void controller.downloadRemittance(fileType, group.payee)} aria-disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm text-amber-300 hover:text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                      <Download className="h-4 w-4" aria-hidden="true" /> {fileType.toUpperCase()}<span className="sr-only"> for {group.payee}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-zinc-700">
                <th scope="row" className="py-2 pr-3 text-left font-medium text-zinc-300">Total</th>
                <td />
                <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-zinc-100" data-testid="remittance-total">{formatPayrollMoney(remittance.total, currency)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {remittance.payees.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-end gap-4 border-t border-zinc-800 pt-4">
          <FileTypeChoice name="remittance-file-type" label="File" value={fileType} onChange={setFileType} />
          <button type="button" onClick={() => void controller.downloadRemittance(fileType)} aria-disabled={Boolean(busy)} className={secondaryButton}>
            <Spinner on={busy === 'remittance'} icon={Download} /> All schedules {fileType === 'csv' ? '(ZIP of CSVs)' : '(one workbook)'}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function OtherFilesCard({ controller, run }: { controller: RunOutputsController; run: PayRun }) {
  const { outputs, busy } = controller;
  if (!outputs) return null;
  const email = outputs.payslips.email;
  return (
    <section aria-labelledby="other-files-title" className={card}>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-300"><FileSpreadsheet className="h-5 w-5" /></span>
        <div className="min-w-0">
          <h3 id="other-files-title" className="text-base font-semibold text-zinc-100">Register and payslips</h3>
          <p className="mt-0.5 text-sm text-zinc-400">{outputs.payslips.count} {outputs.payslips.count === 1 ? 'payslip' : 'payslips'}. Employees also see theirs under My payslips.</p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void controller.downloadRegister('csv')} aria-disabled={Boolean(busy)} className={secondaryButton}>
          <Spinner on={busy === 'register'} icon={FileSpreadsheet} /> Payroll register CSV
        </button>
        <button type="button" onClick={() => void controller.downloadRegister('xlsx')} aria-disabled={Boolean(busy)} className={secondaryButton}>
          <FileSpreadsheet className="h-4 w-4" aria-hidden="true" /> Register XLSX
        </button>
        <button type="button" onClick={() => void controller.downloadPayslips()} aria-disabled={Boolean(busy)} className={secondaryButton}>
          <Spinner on={busy === 'payslips'} icon={FileText} /> Payslip PDFs (ZIP)
        </button>
      </div>

      {run.actions.canEmailPayslips ? (
        <div className="mt-4 border-t border-zinc-800 pt-4">
          <p className="text-sm text-zinc-300" data-testid="payslip-email-counts">
            Email: {email.sent} of {email.total} sent{email.failed ? `, ${email.failed} failed` : ''}{email.noEmail ? `, ${email.noEmail} without an email address` : ''}.
          </p>
          {outputs.payslips.mailConfigured ? (
            <button type="button" onClick={() => void controller.emailPayslips()} aria-disabled={Boolean(busy)} disabled={email.sent === email.total && email.total > 0} className={`${secondaryButton} mt-2`}>
              <Spinner on={busy === 'email'} icon={Mail} /> {email.sent > 0 ? 'Email the rest' : 'Email payslips'}
            </button>
          ) : (
            <p className="mt-1 text-sm text-zinc-400">Email is not set up for this payroll server, so payslips are not emailed. Employees can still open them under My payslips.</p>
          )}
          <p className="mt-1.5 text-xs text-zinc-400">Each employee gets one email with a link to their payslip. Pressing again never sends twice.</p>
        </div>
      ) : null}
    </section>
  );
}

function MarkPaidCard({ run, controller }: { run: PayRun; controller: RunOutputsController }) {
  const { busy, fieldErrors } = controller;
  const [paidAt, setPaidAt] = useState(localToday);
  const [reference, setReference] = useState('');
  const [confirming, setConfirming] = useState(false);
  const dateId = useId();
  const referenceId = useId();
  const currency = run.totals.currency;

  if (run.status === 'paid' && run.payment) {
    const payment = run.payment;
    const unpaid = controller.outputs?.payslips.unpaid ?? 0;
    return (
      <section aria-labelledby="paid-title" className={`${card} border-emerald-500/40`}>
        <h3 id="paid-title" className="flex items-center gap-2 text-base font-semibold text-emerald-200"><CheckCircle2 className="h-5 w-5" aria-hidden="true" /> Paid</h3>
        <p className="mt-1 text-sm text-zinc-300" data-testid="run-paid-summary">
          Paid on {day(run.payment.paidAt)}{run.payment.paidByName ? `, marked by ${run.payment.paidByName}` : ''}.
          {run.payment.reference ? <> Bank reference <span className="font-mono">{run.payment.reference}</span>.</> : null}
        </p>
        <p className="mt-1 text-xs text-zinc-400">The run and its payslips are read-only. The files above can still be downloaded.</p>
        {run.actions.canFinishMarkPaid && unpaid > 0 ? (
          // Delta review S-b: the run was marked paid but some payslips were not (the connection dropped between the two). Finishing is safe to repeat.
          <div className="mt-3 rounded-lg border border-amber-500/50 bg-amber-950/20 p-3" data-testid="finish-mark-paid">
            <p className="text-sm text-amber-100">{unpaid} {unpaid === 1 ? 'payslip still shows' : 'payslips still show'} as not paid. Finish marking them paid with the same date and reference.</p>
            <button
              type="button"
              onClick={() => { void controller.markPaid(String(payment.paidAt || '').slice(0, 10), payment.reference || ''); }}
              aria-disabled={controller.busy !== null}
              className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress"
            >
              <Spinner on={controller.busy === 'paid'} icon={CheckCircle2} /> Finish marking paid
            </button>
          </div>
        ) : null}
      </section>
    );
  }
  if (!run.actions.canMarkPaid) return null;

  function open(event: FormEvent) {
    event.preventDefault();
    setConfirming(true);
  }

  return (
    <section aria-labelledby="mark-paid-title" className={card}>
      <h3 id="mark-paid-title" className="text-base font-semibold text-zinc-100">Mark paid</h3>
      <p className="mt-0.5 text-sm text-zinc-400">Do this after the payments have gone out from your bank. Seemplify does not move money.</p>
      <form onSubmit={open} noValidate className="mt-4 grid gap-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
        <div>
          <label htmlFor={dateId} className="text-sm font-medium text-zinc-200">Paid on</label>
          <input
            id={dateId} type="date" required value={paidAt} max={localToday()} min={run.period.startDate?.slice(0, 10)}
            onChange={(event) => { setPaidAt(event.target.value); controller.clearFieldError('paidAt'); }}
            aria-invalid={Boolean(fieldErrors.paidAt)} aria-describedby={fieldErrors.paidAt ? `${dateId}-error` : undefined}
            className={`${fieldClass} mt-1.5`}
          />
          {fieldErrors.paidAt ? <p id={`${dateId}-error`} className="mt-1 text-sm text-red-300">{fieldErrors.paidAt}</p> : null}
        </div>
        <div>
          <label htmlFor={referenceId} className="text-sm font-medium text-zinc-200">Bank reference <span className="font-normal text-zinc-400">(optional)</span></label>
          <input
            id={referenceId} type="text" value={reference} maxLength={100} autoComplete="off" spellCheck={false}
            onChange={(event) => { setReference(event.target.value); controller.clearFieldError('paymentReference'); }}
            aria-invalid={Boolean(fieldErrors.paymentReference)} aria-describedby={fieldErrors.paymentReference ? `${referenceId}-error` : undefined}
            className={`${fieldClass} mt-1.5 font-mono`}
          />
          {fieldErrors.paymentReference ? <p id={`${referenceId}-error`} className="mt-1 text-sm text-red-300">{fieldErrors.paymentReference}</p> : null}
        </div>
        <button type="submit" disabled={!paidAt} aria-disabled={Boolean(busy) || !paidAt} className={primaryButton}>
          <Check className="h-4 w-4" aria-hidden="true" /> Mark paid
        </button>
      </form>

      <ConfirmDialog
        open={confirming}
        title={`Mark the ${run.period.label} run paid?`}
        confirmLabel="Mark paid"
        cancelLabel="Not yet"
        tone="neutral"
        busy={busy === 'paid'}
        onConfirm={async () => { await controller.markPaid(paidAt, reference.trim()); setConfirming(false); }}
        onClose={() => setConfirming(false)}
      >
        {run.totals.included} {run.totals.included === 1 ? 'employee' : 'employees'}, net {formatPayrollMoney(run.totals.net, currency)}, paid on {day(paidAt)}.
        The run and its payslips become read-only. Only confirm once your bank has made the payments.
      </ConfirmDialog>
    </section>
  );
}

function ExportLog({ run }: { run: PayRun }) {
  const entries = run.bankExports || [];
  return (
    <section aria-labelledby="export-log-title" className={card}>
      <h3 id="export-log-title" className="text-base font-semibold text-zinc-100">Export log</h3>
      {entries.length === 0 ? (
        <p className="mt-1 text-sm text-zinc-400">No bank file has been downloaded for this run yet.</p>
      ) : (
        <div className="relative mt-3 overflow-x-auto rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" role="region" aria-label="Export log table" tabIndex={0}>
          <table className="w-full min-w-[640px] text-sm" data-testid="export-log">
            <caption className="sr-only">Bank file exports, newest first</caption>
            <thead className="text-left text-xs uppercase tracking-wide text-zinc-400">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Export</th>
                <th scope="col" className="px-3 py-2 font-medium">Layout</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Payments</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">Total</th>
                <th scope="col" className="px-3 py-2 font-medium">By</th>
                <th scope="col" className="py-2 pl-3 font-medium">When</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {entries.map((entry) => (
                <tr key={entry.exportId}>
                  <th scope="row" className="py-2 pr-3 text-left font-mono font-medium text-zinc-100">
                    {entry.exportId}
                    {entry.fileSha256 ? <span className="block text-xs font-normal text-zinc-400" title={`SHA-256 ${entry.fileSha256}`}>sha256 {entry.fileSha256.slice(0, 12)}…</span> : null}
                  </th>
                  <td className="px-3 py-2 text-zinc-300">{entry.format === 'kuda_business' ? 'Kuda Business' : 'Standard'}{entry.fileType ? ` · ${entry.fileType.toUpperCase()}` : ''}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">{entry.rowCount}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-100">{formatPayrollMoney(entry.total, run.totals.currency)}</td>
                  <td className="px-3 py-2 text-zinc-300">{entry.createdByName || entry.createdBy}</td>
                  <td className="py-2 pl-3 text-zinc-300">{when(entry.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function RunOutputsPanel({ run }: { run: PayRun }) {
  const controller = useRunOutputs(run);
  const { outputs, isLoading, loadError } = controller;
  const canDownload = Boolean(run.actions.canDownload);

  return (
    <section aria-labelledby="run-outputs-title" className="mb-6 space-y-4" data-testid="run-outputs">
      <div className="flex flex-col gap-1">
        <h2 id="run-outputs-title" className="text-base font-semibold text-zinc-100">Pay and files</h2>
        <p className="text-sm text-zinc-400">Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank.</p>
      </div>
      <Steps run={run} />
      <Notice controller={controller} />

      {canDownload ? (
        isLoading && !outputs ? (
          <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Preparing the run’s files</p>
        ) : loadError && !outputs ? (
          <p role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">{loadError.message}</p>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
            <BankFileCard run={run} controller={controller} />
            <RemittanceCard run={run} controller={controller} />
            <OtherFilesCard run={run} controller={controller} />
            <MarkPaidCard run={run} controller={controller} />
          </div>
        )
      ) : (
        <MarkPaidCard run={run} controller={controller} />
      )}
      {canDownload || (run.bankExports?.length || 0) > 0 ? <ExportLog run={run} /> : null}
    </section>
  );
}
