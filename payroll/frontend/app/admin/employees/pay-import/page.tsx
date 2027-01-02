'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, FileUp, RefreshCw, Upload } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { useStaffPage } from '@/lib/hooks';
import { useLeaveGuard } from '@/lib/leaveGuard';
import { listPayTemplates, PayTemplateSummary } from '@/lib/payTemplates';
import {
  commitImport,
  downloadImportErrors,
  downloadImportTemplate,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  ImportAction,
  ImportPreview,
  ImportResult,
  ImportRow,
  previewImport,
  readCsvFile,
  saveBlob,
  TemplateFileScope,
  toPaySetupError,
} from '@/lib/paySetup';
import { BusyMark } from '@/components/BusyMark';

const LEAVE_WARNING = 'This file is checked but not imported yet. Leave without importing it?';

type Step =
  | { kind: 'choose' }
  | { kind: 'review'; fileName: string; csv: string; preview: ImportPreview }
  | { kind: 'done'; fileName: string; result: ImportResult };

type Notice = { tone: 'error' | 'warning'; message: string; stale?: boolean } | null;

const ACTION_LABELS: Record<ImportAction, string> = {
  assign: 'Assign',
  update: 'Update',
  unchanged: 'No change',
  invalid: 'Needs fixing',
};
const ACTION_TONES: Record<ImportAction, string> = {
  assign: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  update: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  unchanged: 'border-zinc-600 text-zinc-300',
  invalid: 'border-red-500/40 bg-red-500/10 text-red-300',
};
const SCOPES: Array<{ value: TemplateFileScope; label: string }> = [
  { value: 'unassigned', label: 'Employees with no pay template' },
  { value: 'all', label: 'All active employees' },
  { value: 'assigned', label: 'Employees already on this template' },
  { value: 'none', label: 'Headers only' },
];

const buttonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400';
const primaryClass = `${buttonClass} bg-amber-500 font-semibold text-zinc-950 hover:bg-amber-400 aria-disabled:cursor-not-allowed aria-disabled:opacity-60`;
const secondaryClass = `${buttonClass} border border-zinc-600 text-zinc-200 hover:border-zinc-400`;

/** "payInputs.basic" -> "basic", "openingYtd" -> "opening year-to-date": what HR sees as columns. */
function changeLabel(change: string) {
  if (change === 'openingYtd') return 'opening year-to-date';
  return change.replace(/^payInputs\./, '');
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

function SummaryCounts({ summary }: { summary: ImportPreview['summary'] }) {
  const items: Array<{ key: ImportAction; count: number }> = [
    { key: 'assign', count: summary.assign },
    { key: 'update', count: summary.update },
    { key: 'unchanged', count: summary.unchanged },
    { key: 'invalid', count: summary.invalid },
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map((item) => (
        <div key={item.key} className={`rounded-lg border px-3 py-2 ${item.count > 0 ? ACTION_TONES[item.key] : 'border-zinc-800 text-zinc-400'}`}>
          <dt className="text-xs">{ACTION_LABELS[item.key]}</dt>
          <dd data-testid={`import-count-${item.key}`} className="font-mono text-lg font-semibold tabular-nums">{item.count}</dd>
        </div>
      ))}
    </dl>
  );
}

function RowsTable({ rows, caption }: { rows: ImportRow[]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-800" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full min-w-[640px] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-zinc-900 text-left text-xs uppercase tracking-wide text-zinc-400">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Row</th>
            <th scope="col" className="px-3 py-2 font-medium">Employee</th>
            <th scope="col" className="px-3 py-2 font-medium">Template</th>
            <th scope="col" className="px-3 py-2 font-medium">Result</th>
            <th scope="col" className="px-3 py-2 font-medium">Details</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {rows.map((row) => (
            <tr key={row.row} data-testid={`import-row-${row.row}`} className={row.action === 'invalid' ? 'bg-red-950/10' : undefined}>
              <td className="px-3 py-2 font-mono tabular-nums text-zinc-400">{row.row}</td>
              <td className="px-3 py-2 text-zinc-200">
                {row.employee ? (
                  <>
                    <span className="block">{row.employee.name || row.employee.email}</span>
                    <span className="block font-mono text-xs text-zinc-400">{row.employee.employeeId}</span>
                  </>
                ) : <span className="text-zinc-400">{row.employeeLabel || 'Unknown'}</span>}
              </td>
              <td className="px-3 py-2 text-zinc-300">{row.template?.name || '—'}</td>
              <td className="px-3 py-2">
                <span className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${ACTION_TONES[row.action]}`}>{ACTION_LABELS[row.action]}</span>
              </td>
              <td className="px-3 py-2 text-xs">
                {row.errors.length > 0 ? (
                  <ul className="space-y-0.5 text-red-300">
                    {row.errors.map((error) => (
                      <li key={`${error.column}-${error.code}-${error.message}`}>
                        {error.column ? <span className="font-mono">{error.column}</span> : null}{error.column ? ': ' : ''}{error.message}
                      </li>
                    ))}
                  </ul>
                ) : row.changes.length > 0 ? (
                  <span className="text-zinc-400">Changes {row.changes.map(changeLabel).join(', ')}</span>
                ) : <span className="text-zinc-400">Already up to date</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Bulk pay setup from a CSV (spec 10.3): download a file for a template,
 * fill it in, check it (nothing saved), then import every row or none.
 * The import is bound to the checked plan, so if anything changed in
 * between the server refuses it and HR checks the file again.
 */
const WAIT_MESSAGE = 'Wait for the current step to finish, then choose the file again.';

export default function PayImportPage() {
  const staffPage = useStaffPage();
  const [step, setStep] = useState<Step>({ kind: 'choose' });
  const [templates, setTemplates] = useState<PayTemplateSummary[] | null>(null);
  const [templatesError, setTemplatesError] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [scope, setScope] = useState<TemplateFileScope>('unassigned');
  const [downloading, setDownloading] = useState(false);
  const [busy, setBusy] = useState<'' | 'checking' | 'importing' | 'report'>('');
  const [notice, setNotice] = useState<Notice>(null);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useLeaveGuard(step.kind === 'review', LEAVE_WARNING);

  // Move focus to the new step's heading after the render that shows it.
  useEffect(() => {
    if (step.kind !== 'choose') headingRef.current?.focus();
  }, [step.kind]);

  // Load the template list once (an external system).
  useEffect(() => {
    let ignore = false;
    listPayTemplates(false)
      .then((list) => {
        if (ignore) return;
        const active = list.filter((item) => item.status === 'active');
        setTemplates(active);
        setTemplateId((current) => current || active[0]?.id || '');
      })
      .catch((error) => { if (!ignore) setTemplatesError(toPaySetupError(error, 'Pay templates could not be loaded.').message); });
    return () => { ignore = true; };
  }, []);

  const visibleRows = useMemo(() => {
    if (step.kind !== 'review') return [];
    return problemsOnly ? step.preview.rows.filter((row) => row.action === 'invalid') : step.preview.rows;
  }, [step, problemsOnly]);

  // One request at a time, decided synchronously: a fast double click must
  // never send a second check or import (review S8; state updates too late).
  // Returns false when it refused because something else was running.
  const inFlight = useRef(false);
  const runOnce = async (kind: 'checking' | 'importing' | 'report', work: () => Promise<void>) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(kind);
    try {
      await work();
    } finally {
      inFlight.current = false;
      setBusy('');
    }
    return true;
  };

  // The template download has its own guard: checking a file while it runs
  // is fine and must not be dropped (delta review N-e).
  const downloadInFlight = useRef(false);
  const download = async () => {
    if (downloadInFlight.current || !templateId) return;
    downloadInFlight.current = true;
    setDownloading(true);
    setNotice(null);
    try {
      const { blob, filename, capped } = await downloadImportTemplate(templateId, scope);
      saveBlob(blob, filename);
      if (capped) {
        setNotice({ tone: 'warning', message: `More than ${IMPORT_MAX_ROWS} employees match, so the file has the first ${IMPORT_MAX_ROWS} by name. Import it, then download again for the rest.` });
      }
    } catch (error) {
      setNotice({ tone: 'error', message: toPaySetupError(error, 'The CSV file could not be downloaded.').message });
    } finally {
      downloadInFlight.current = false;
      setDownloading(false);
    }
  };

  const check = (fileName: string, csv: string) => runOnce('checking', async () => {
    setNotice(null);
    try {
      const preview = await previewImport(csv);
      setProblemsOnly(preview.summary.invalid > 0);
      setStep({ kind: 'review', fileName, csv, preview });
      // A "wait" shown while this check ran is out of date now (delta review nit 3).
      setNotice((current) => (current?.message === WAIT_MESSAGE ? null : current));
    } catch (error) {
      setNotice({ tone: 'error', message: toPaySetupError(error, 'The file could not be checked.').message });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  });

  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') {
      setNotice({ tone: 'error', message: 'Choose a .csv file. In a spreadsheet app, use “Save as” and pick CSV.' });
      return;
    }
    if (file.size > IMPORT_MAX_BYTES) {
      setNotice({ tone: 'error', message: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files can be up to 1 MB (${IMPORT_MAX_ROWS} employees); split it into smaller files.` });
      return;
    }
    // Excel on Windows saves Windows-1252, not UTF-8 (review S2).
    const { text } = await readCsvFile(file);
    if (!(await check(file.name, text))) {
      // Another check or import is still running: say so, and let the same file be chosen again.
      if (fileRef.current) fileRef.current.value = '';
      setNotice({ tone: 'warning', message: WAIT_MESSAGE });
    }
  };

  const importAll = () => runOnce('importing', async () => {
    if (step.kind !== 'review') return;
    if (!step.preview.canCommit) {
      setNotice({ tone: 'error', message: `Fix ${plural(step.preview.summary.invalid, 'row')} in your file, then choose it again. Nothing has been imported.` });
      return;
    }
    setNotice(null);
    try {
      const result = await commitImport(step.csv, step.preview.planHash);
      setStep({ kind: 'done', fileName: step.fileName, result });
    } catch (error) {
      const apiError = toPaySetupError(error, 'The file could not be imported.');
      if (apiError.status === 409) {
        setNotice({ tone: 'warning', message: apiError.message, stale: true });
      } else if (apiError.status === 400 && apiError.rows && apiError.summary) {
        setStep({ ...step, preview: { ...step.preview, canCommit: false, rows: apiError.rows, summary: apiError.summary } });
        setProblemsOnly(true);
        setNotice({ tone: 'error', message: apiError.message });
      } else {
        setNotice({ tone: 'error', message: apiError.message });
      }
    }
  });

  const downloadReport = () => runOnce('report', async () => {
    if (step.kind !== 'review') return;
    try {
      saveBlob(await downloadImportErrors(step.csv), `${step.fileName.replace(/\.csv$/i, '')}-problems.csv`);
    } catch (error) {
      setNotice({ tone: 'error', message: toPaySetupError(error, 'The problem report could not be downloaded.').message });
    }
  });

  const startOver = () => {
    setStep({ kind: 'choose' });
    setNotice(null);
  };

  const noticeBox = notice ? (
    <div role="alert" className={`mb-5 flex flex-col gap-3 rounded-lg border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between ${notice.tone === 'error' ? 'border-red-500/40 pt-tone-error bg-red-950/30 text-red-200' : 'border-amber-500/50 pt-tone-warning bg-amber-950/30 text-amber-100'}`}>
      <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{notice.message}</p>
      {notice.stale && step.kind === 'review' ? (
        <button type="button" onClick={() => void check(step.fileName, step.csv)} className={`${secondaryClass} shrink-0 border-amber-400/60 text-amber-100`}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" /> Check again
        </button>
      ) : null}
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-200 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link href={staffPage.href} className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {staffPage.label}
        </Link>
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">Pay setup</p>
        <h1 className="mt-1 text-2xl font-semibold text-zinc-100">Import pay setup from CSV</h1>
        <p className="mt-1 max-w-2xl text-sm text-zinc-400">
          Assign pay templates and fill in employee inputs for many people at once. Every row is imported, or none are.
        </p>

        <ol aria-label="Import steps" className="mt-6 mb-6 flex flex-wrap gap-2 text-xs">
          {(['choose', 'review', 'done'] as const).map((kind, index) => {
            const current = step.kind === kind;
            const label = ['Choose a file', 'Check', 'Imported'][index];
            return (
              <li key={kind} aria-current={current ? 'step' : undefined} className={`rounded-full border px-3 py-1 ${current ? 'border-amber-400/60 bg-amber-500/10 font-medium text-amber-300' : 'border-zinc-700 text-zinc-400'}`}>
                {index + 1}. {label}
              </li>
            );
          })}
        </ol>

        {noticeBox}

        {step.kind === 'choose' ? (
          <div className="grid gap-6 lg:grid-cols-2">
            <section aria-labelledby="download-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
              <h2 id="download-title" className="text-base font-semibold text-zinc-100">1. Get the CSV file</h2>
              <p className="mt-1 text-sm text-zinc-400">It has a column for each of the template’s inputs and, if you like, one row per employee ready to fill in.</p>
              {templatesError ? <p role="alert" className="mt-4 text-sm text-red-300">{templatesError}</p> : null}
              {templates && templates.length === 0 ? (
                <p className="mt-4 text-sm text-zinc-400">
                  No active pay templates yet. <Link href="/admin/settings/pay-templates" className="font-medium text-amber-300 underline underline-offset-4">Create one</Link>.
                </p>
              ) : (
                <div className="mt-4 space-y-4">
                  <div>
                    <label htmlFor="import-template" className="text-sm font-medium text-zinc-200">Pay template</label>
                    <select id="import-template" value={templateId} onChange={(event) => setTemplateId(event.target.value)} disabled={!templates} className={`${fieldClass} mt-1.5 min-h-11`}>
                      {!templates ? <option value="">Loading…</option> : null}
                      {(templates || []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="import-scope" className="text-sm font-medium text-zinc-200">Rows to include</label>
                    <select id="import-scope" value={scope} onChange={(event) => setScope(event.target.value as TemplateFileScope)} className={`${fieldClass} mt-1.5 min-h-11`}>
                      {SCOPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </div>
                  <button type="button" onClick={() => void download()} aria-disabled={!templateId || downloading} className={`${secondaryClass} aria-disabled:cursor-not-allowed aria-disabled:opacity-60`}>
                    {downloading ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                    Download CSV
                  </button>
                  <p className="text-xs text-zinc-400">Sensitive inputs, like tax IDs, are left blank in the file. A blank cell keeps what is saved.</p>
                </div>
              )}
            </section>

            <section aria-labelledby="upload-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
              <h2 id="upload-title" className="text-base font-semibold text-zinc-100">2. Choose your filled-in file</h2>
              <p className="mt-1 text-sm text-zinc-400">We check every row first and show you what will change. Nothing is saved until you import.</p>
              <input
                ref={fileRef}
                id="import-file"
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                aria-describedby="import-file-hint"
                disabled={busy !== ''}
                onChange={(event) => void chooseFile(event.target.files?.[0])}
              />
              <label
                htmlFor="import-file"
                className="mt-4 flex min-h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-600 px-4 py-6 text-center text-sm text-zinc-300 transition-colors hover:border-amber-400/70 hover:text-amber-200 [input:focus-visible+&]:ring-2 [input:focus-visible+&]:ring-amber-400"
              >
                {busy === 'checking' ? <BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" /> : <Upload className="h-6 w-6 text-zinc-400" aria-hidden="true" />}
                <span className="font-medium">{busy === 'checking' ? 'Checking the file…' : 'Choose a CSV file'}</span>
              </label>
              <p id="import-file-hint" className="mt-2 text-xs text-zinc-400">Up to 1 MB and {IMPORT_MAX_ROWS} employees. Employees are matched by employee ID, or by email when the ID is blank.</p>
            </section>
          </div>
        ) : null}

        {step.kind === 'review' ? (
          <section aria-labelledby="review-title" aria-busy={busy === 'checking'}>
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0">
                <h2 id="review-title" ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-zinc-100 focus:outline-none">Check {step.fileName}</h2>
                <p className="mt-1 text-sm text-zinc-400">
                  {step.preview.canCommit
                    ? `${plural(step.preview.summary.total, 'row')} checked. Nothing is saved yet.`
                    : `${plural(step.preview.summary.invalid, 'row needs', 'rows need')} fixing. Fix them in your file and choose it again; nothing will be imported until every row is right.`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={startOver} className={secondaryClass}>
                  <FileUp className="h-4 w-4" aria-hidden="true" /> Choose another file
                </button>
                {step.preview.summary.invalid > 0 ? (
                  <button type="button" onClick={() => void downloadReport()} aria-disabled={busy !== ''} className={secondaryClass}>
                    {busy === 'report' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                    Download problems
                  </button>
                ) : null}
                <button type="button" onClick={() => void importAll()} aria-disabled={!step.preview.canCommit || busy !== ''} className={primaryClass}>
                  {busy === 'importing' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <CheckCircle2 className="h-4 w-4" aria-hidden="true" />}
                  {step.preview.canCommit ? `Import ${plural(step.preview.summary.assign + step.preview.summary.update, 'change')}` : 'Import'}
                </button>
              </div>
            </div>
            <SummaryCounts summary={step.preview.summary} />
            {step.preview.summary.invalid > 0 ? (
              <div className="mt-4 flex items-center gap-2">
                <input id="problems-only" type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} className="h-4 w-4 accent-amber-500" />
                <label htmlFor="problems-only" className="text-sm text-zinc-300">Show only rows that need fixing</label>
              </div>
            ) : null}
            <div className="mt-4">
              <RowsTable rows={visibleRows} caption={`Rows in ${step.fileName}`} />
            </div>
          </section>
        ) : null}

        {step.kind === 'done' ? (
          <section aria-labelledby="done-title">
            <div role="status" className="mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">
              <h2 id="done-title" ref={headingRef} tabIndex={-1} className="flex items-center gap-2 text-base font-semibold focus:outline-none">
                <CheckCircle2 className="h-5 w-5" aria-hidden="true" /> Imported {step.fileName}
              </h2>
              <p className="mt-1">
                {plural(step.result.summary.assign, 'employee')} assigned, {plural(step.result.summary.update, 'employee')} updated, {step.result.summary.unchanged} already up to date.
              </p>
            </div>
            <SummaryCounts summary={step.result.summary} />
            <div className="mt-4">
              <RowsTable rows={step.result.rows} caption={`Imported rows from ${step.fileName}`} />
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <Link href={staffPage.href} className={primaryClass}>Back to employees</Link>
              <button type="button" onClick={startOver} className={secondaryClass}>
                <FileUp className="h-4 w-4" aria-hidden="true" /> Import another file
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
