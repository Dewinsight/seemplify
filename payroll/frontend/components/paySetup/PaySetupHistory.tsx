'use client';

import useSWR from 'swr';
import { History } from '@/components/SeemplifyIcons';

import api from '@/lib/api';
import { toPaySetupError } from '@/lib/paySetup';
import { BusyMark } from '@/components/BusyMark';

/**
 * Who changed this employee's pay setup, when, and what (review item N-13).
 * The API masks sensitive inputs (tax ID, RSA PIN, ...) as "changed".
 * `revision` refetches the list after each save.
 */

type Change = { field: string; label: string; before: string | null; after: string | null; sensitive?: boolean };
type Entry = {
  id: string;
  revision: number;
  source: 'employee' | 'unassign' | 'bulk_assign' | 'bulk_unassign' | 'import' | 'salary_revision' | 'legacy_migration' | 'legacy_migration_abort';
  action: 'assign' | 'update' | 'unassign';
  template: { id: string; name: string; version: number } | null;
  changes: Change[];
  actorId: string | null;
  at: string;
};

const SOURCE_LABELS: Record<Entry['source'], string> = {
  employee: 'Edited here',
  unassign: 'Template removed',
  bulk_assign: 'Bulk assign',
  bulk_unassign: 'Bulk remove',
  import: 'CSV import',
  salary_revision: 'Approved salary change',
  legacy_migration: 'Moved from salary profile',
  legacy_migration_abort: 'Migration undone',
};
const ACTION_LABELS: Record<Entry['action'], string> = { assign: 'Assigned', update: 'Updated', unassign: 'Removed' };

const show = (value: string | null | undefined) => (value === null || value === undefined || value === '' ? 'none' : value);

export default function PaySetupHistory({ userId, revision }: { userId: string; revision: number }) {
  const { data, error, isLoading } = useSWR<{ changes: Entry[] }>(['pay-setup-history', userId, revision], async () => (
    (await api.get(`/payroll/pay-setup/employees/${encodeURIComponent(userId)}/history`)).data
  ), { revalidateOnFocus: false });

  return (
    <section aria-labelledby="pay-setup-history-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
      <h2 id="pay-setup-history-title" className="flex items-center gap-2 text-base font-semibold text-zinc-100">
        <History className="h-4 w-4 text-zinc-400" aria-hidden="true" /> Change history
      </h2>
      <p className="mt-1 text-sm text-zinc-400">Every change to this employee’s template and pay inputs. Sensitive values are not shown.</p>
      <div className="mt-4">
        {isLoading ? (
          <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading history</p>
        ) : error ? (
          <p role="alert" className="text-sm text-red-300">{toPaySetupError(error, 'The history could not be loaded.').message}</p>
        ) : !data?.changes.length ? (
          <p className="text-sm text-zinc-400">No changes recorded yet.</p>
        ) : (
          <ol className="space-y-4" data-testid="pay-setup-history">
            {data.changes.map((entry) => (
              <li key={entry.id} className="border-l-2 border-zinc-700 pl-3">
                <p className="text-sm text-zinc-100">
                  <span className="font-medium">{ACTION_LABELS[entry.action]}</span>
                  {entry.template ? <> · {entry.template.name} v{entry.template.version}</> : null}
                </p>
                <p className="text-xs text-zinc-400">
                  {new Date(entry.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  {' · '}{SOURCE_LABELS[entry.source]}{entry.actorId ? ` · by ${entry.actorId}` : ''}
                </p>
                {entry.changes.length > 0 ? (
                  <ul className="mt-1.5 space-y-0.5 text-xs text-zinc-300">
                    {entry.changes.map((change) => (
                      <li key={change.field} className="break-words">
                        <span className="text-zinc-400">{change.label}:</span>{' '}
                        {change.sensitive ? 'changed' : <><span className="font-mono">{show(change.before)}</span> → <span className="font-mono text-zinc-100">{show(change.after)}</span></>}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
