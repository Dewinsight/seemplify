'use client';

import { FormEvent, useState } from 'react';
import useSWR from 'swr';
import { Save } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { getOutputSettings, OutputSettings, saveOutputSettings, toPayRunError } from '@/lib/payRuns';
import { BusyMark } from '@/components/BusyMark';

/**
 * Bank file settings (SS-16 phase 5, spec 7.2): the narration prefix ("Salary"
 * in "Salary Jan 2026", at most 30 characters in all) and the default layout.
 * Owners and admins change them; HR reads them.
 */

const PREFIX_PATTERN = /^[A-Za-z][A-Za-z0-9 &./()-]*$/;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function example(prefix: string) {
  const now = new Date();
  return `${prefix.trim() || 'Salary'} ${MONTH_SHORT[now.getMonth()]} ${now.getFullYear()}`;
}

export default function PayRunOutputSettingsSection() {
  const { data, error, isLoading, mutate } = useSWR<{ settings: OutputSettings; canEdit: boolean }>('pay-run-output-settings', getOutputSettings, { revalidateOnFocus: false });
  const [prefix, setPrefix] = useState<string | null>(null);
  const [format, setFormat] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error' | 'conflict'; message: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  if (isLoading) return <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading bank file settings</p>;
  if (error || !data) return <p role="alert" className="text-sm text-red-300">{toPayRunError(error, 'Bank file settings could not be loaded.').message}</p>;

  const { settings, canEdit } = data;
  const currentPrefix = prefix ?? settings.bankNarrationPrefix;
  const currentFormat = format ?? settings.defaultBankFormat;
  const dirty = currentPrefix !== settings.bankNarrationPrefix || currentFormat !== settings.defaultBankFormat;
  const prefixProblem = !currentPrefix.trim()
    ? 'Enter a narration prefix.'
    : currentPrefix.trim().length > settings.narrationPrefixMax
      ? `Keep it to ${settings.narrationPrefixMax} characters, so the narration fits the bank’s 30.`
      : !PREFIX_PATTERN.test(currentPrefix.trim()) ? 'Start with a letter; use letters, digits, spaces and & . / ( ) -.' : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (prefixProblem) { setErrors({ bankNarrationPrefix: prefixProblem }); return; }
    setSaving(true);
    setStatus(null);
    setErrors({});
    try {
      const saved = await saveOutputSettings({ bankNarrationPrefix: currentPrefix.trim(), defaultBankFormat: currentFormat, expectedRevision: settings.revision });
      await mutate({ settings: saved.settings, canEdit }, { revalidate: false });
      setPrefix(null);
      setFormat(null);
      setStatus({ kind: 'saved', message: 'Bank file settings saved. New bank files use them.' });
    } catch (caught) {
      const failure = toPayRunError(caught, 'The settings could not be saved.');
      if (failure.code === 'PAY_RUN_SETTINGS_CONFLICT') {
        setStatus({ kind: 'conflict', message: 'Someone else changed these settings. Reload to see theirs.' });
      } else {
        setErrors(Object.fromEntries(failure.fieldErrors.map((item) => [item.path, item.message])));
        setStatus({ kind: 'error', message: failure.message });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="bank-file-settings-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
      <h2 id="bank-file-settings-title" className="text-lg font-semibold text-zinc-100">Bank file</h2>
      <p className="mt-1 text-sm text-zinc-400">Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank.</p>
      <form onSubmit={save} noValidate className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <label htmlFor="narration-prefix" className="text-sm font-medium text-zinc-200">Narration prefix</label>
          <input
            id="narration-prefix" type="text" value={currentPrefix} disabled={!canEdit} maxLength={settings.narrationPrefixMax + 5} autoComplete="off"
            onChange={(event) => { setPrefix(event.target.value); setErrors({}); setStatus(null); }}
            aria-invalid={Boolean(errors.bankNarrationPrefix)}
            aria-describedby={`narration-prefix-help${errors.bankNarrationPrefix ? ' narration-prefix-error' : ''}`}
            className={`${fieldClass} mt-1.5`}
          />
          <p id="narration-prefix-help" className="mt-1 text-xs text-zinc-400">Employees see <span className="font-mono text-zinc-300">{example(currentPrefix)}</span> on their bank statement.</p>
          {errors.bankNarrationPrefix ? <p id="narration-prefix-error" className="mt-1 text-sm text-red-300">{errors.bankNarrationPrefix}</p> : null}
        </div>
        <div>
          <label htmlFor="default-bank-format" className="text-sm font-medium text-zinc-200">Default layout</label>
          <select id="default-bank-format" value={currentFormat} disabled={!canEdit} onChange={(event) => { setFormat(event.target.value); setStatus(null); }} className={`${fieldClass} mt-1.5`}>
            {settings.formats.map((item) => <option key={item.key} value={item.key} disabled={!item.verified}>{item.label}</option>)}
          </select>
          <p className="mt-1 text-xs text-zinc-400">Whoever downloads the bank file can pick another verified layout. A layout pending verification cannot be used until the bank’s own template is checked and a test upload is accepted.</p>
        </div>
        {canEdit ? (
          <div className="md:col-span-2 flex flex-wrap items-center gap-3">
            <button type="submit" disabled={!dirty} aria-disabled={saving || !dirty} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-progress">
              {saving ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} Save bank file settings
            </button>
            {status?.kind === 'conflict' ? (
              <button type="button" onClick={() => { setPrefix(null); setFormat(null); setStatus(null); void mutate(); }} className="inline-flex min-h-11 items-center rounded-lg border border-amber-400/60 px-3 text-sm font-medium text-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">Reload</button>
            ) : null}
          </div>
        ) : (
          <p className="md:col-span-2 text-sm text-zinc-400">An owner or admin can change these.</p>
        )}
      </form>
      <p role="status" aria-live="polite" className={status ? `mt-3 text-sm ${status.kind === 'saved' ? 'text-emerald-300' : status.kind === 'conflict' ? 'text-amber-300' : 'text-red-300'}` : 'sr-only'}>
        {status?.message ?? ''}
      </p>
    </section>
  );
}
