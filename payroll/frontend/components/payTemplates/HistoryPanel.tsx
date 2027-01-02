'use client';

import useSWR from 'swr';

import { listTemplateVersions } from '@/lib/payTemplates';

/** Who changed this template's rules, what they changed and when. `version` refreshes it after a save. */
export default function HistoryPanel({ templateId, version }: { templateId: string; version: number }) {
  const { data, error } = useSWR(['pay-templates:versions', templateId, version], () => listTemplateVersions(templateId));
  return (
    <section aria-labelledby="history-heading" className="rounded-xl border border-zinc-800 bg-zinc-900/40">
      <div className="border-b border-zinc-800 px-5 py-4">
        <h2 id="history-heading" className="text-base font-semibold text-zinc-100">Change history</h2>
        <p className="mt-1 text-sm text-zinc-400">Each save makes a new version. Payslips keep the version they were paid with.</p>
      </div>
      {error ? <p role="alert" className="px-5 py-4 text-sm text-red-300">The history could not be loaded. Reload the page to try again.</p> : null}
      <ol className="max-h-96 divide-y divide-zinc-800 overflow-y-auto" tabIndex={0} aria-label="Saved versions">
        {(data || []).map((item) => (
          <li key={item.version} className="grid gap-1 px-5 py-3 text-sm sm:grid-cols-[5rem_1fr_auto] sm:gap-4">
            <span className="font-mono tabular-nums text-zinc-400">v{item.version}</span>
            <span className="text-zinc-200">{item.changes.join(' · ')}</span>
            <span className="text-xs text-zinc-400 sm:text-right">
              {item.createdByName || 'Name not recorded'}
              {item.createdAt ? <><br /><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</time></> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
