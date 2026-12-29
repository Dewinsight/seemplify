'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Copy, Eye, FileStack, Pencil, Plus, Trash2 } from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import {
  checkPayTemplateDelete,
  clonePayTemplate,
  createPayTemplate,
  deletePayTemplate,
  DeletePlan,
  listPayTemplates,
  PayTemplateSummary,
  toApiError,
} from '@/lib/payTemplates';
import { BusyMark } from '@/components/BusyMark';

type PendingDelete = { template: PayTemplateSummary; plan: DeletePlan };

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

export default function PayTemplatesPage() {
  const router = useRouter();
  const [templates, setTemplates] = useState<PayTemplateSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Only the latest list request may fill the table: toggling "Show archived"
  // quickly must not let a slower, older answer land last (code review nit).
  const latestLoad = useRef(0);
  const load = useCallback(async () => {
    const request = ++latestLoad.current;
    setError('');
    try {
      const list = await listPayTemplates(showArchived);
      if (request === latestLoad.current) setTemplates(list);
    } catch (loadError) {
      if (request === latestLoad.current) setError(toApiError(loadError, 'Pay templates could not be loaded.').message);
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, [showArchived]);

  useEffect(() => { void load(); }, [load]);

  const createFromStarter = async (starter = 'ng-standard') => {
    if (creating) return;
    setCreating(true);
    setError('');
    try {
      const template = await createPayTemplate({ starter });
      router.push(`/admin/settings/pay-templates/${template.id}`);
    } catch (createError) {
      setError(toApiError(createError, 'The template could not be created.').message);
      setCreating(false);
    }
  };

  const cloneTemplate = async (template: PayTemplateSummary) => {
    if (busyId) return;
    setBusyId(template.id);
    setError('');
    setNotice('');
    try {
      const copy = await clonePayTemplate(template.id);
      setNotice(`Made a copy called “${copy.name}”.`);
      await load();
    } catch (cloneError) {
      setError(toApiError(cloneError, 'The template could not be copied.').message);
    } finally {
      setBusyId('');
    }
  };

  const askDelete = async (template: PayTemplateSummary) => {
    if (busyId) return;
    setBusyId(template.id);
    setError('');
    setNotice('');
    try {
      setPendingDelete({ template, plan: await checkPayTemplateDelete(template.id) });
    } catch (checkError) {
      setError(toApiError(checkError, 'We could not check whether this template can be deleted.').message);
    } finally {
      setBusyId('');
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const result = await deletePayTemplate(pendingDelete.template.id);
      setNotice(result.action === 'archived'
        ? `“${pendingDelete.template.name}” is archived. Approved payslips that used it are unchanged.`
        : `“${pendingDelete.template.name}” is deleted.`);
      setPendingDelete(null);
      await load();
      // The row that opened the dialog is gone; give focus a stable home.
      headingRef.current?.focus();
    } catch (deleteError) {
      const apiError = toApiError(deleteError, 'The template could not be deleted.');
      if (apiError.code === 'PAY_TEMPLATE_ASSIGNED') {
        setPendingDelete({ ...pendingDelete, plan: { ...pendingDelete.plan, action: 'blocked', assignedCount: apiError.assignedCount || 0 } });
      } else {
        setPendingDelete(null);
        setError(apiError.message);
      }
    } finally {
      setDeleting(false);
    }
  };

  const plan = pendingDelete?.plan;
  const name = pendingDelete?.template.name || '';

  return (
    <main className="min-h-screen bg-zinc-950 px-6 py-8 text-zinc-200">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <Link href="/dashboard" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Dashboard
            </Link>
            <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold text-zinc-100 focus:outline-none">Pay templates</h1>
            <p className="mt-1 max-w-3xl text-sm text-zinc-400">
              A pay template lists what employees earn, what is deducted and how tax is worked out. Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank.
            </p>
          </div>
          {templates.length > 0 ? <div className="flex shrink-0 flex-wrap gap-2"><button
            type="button"
            onClick={() => void createFromStarter('ng-contract')}
            disabled={creating}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-100 hover:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> New for contract staff
          </button><button
            type="button"
            onClick={() => void createFromStarter()}
            disabled={creating}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-60"
          >
            {creating ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
            New from Nigeria starter
          </button></div> : null}
        </div>

        {error ? <div role="alert" className="mb-5 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 p-4 text-sm text-red-200">{error}</div> : null}
        <div role="status" aria-live="polite" className={notice ? 'mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 p-4 text-sm text-emerald-200' : 'sr-only'}>{notice}</div>

        {loading ? (
          <div className="flex min-h-48 items-center justify-center" role="status">
            <BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" />
            <span className="sr-only">Loading pay templates</span>
          </div>
        ) : templates.length === 0 && !showArchived ? (
          <section className="rounded-xl border border-dashed border-zinc-700 bg-zinc-900/40 px-6 py-12 text-center">
            <FileStack className="mx-auto h-8 w-8 text-zinc-400" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-zinc-100">No pay templates yet</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-zinc-400">
              Start from the Nigeria starter. It already has PAYE, pension, NHF, NSITF and ITF set up, and you can change any rate before you use it.
            </p>
            <button
              type="button"
              onClick={() => void createFromStarter()}
              disabled={creating}
              className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> New from Nigeria starter
            </button>
            <p className="mt-4 text-sm text-zinc-400">
              Paying contract staff?{' '}
              <button type="button" onClick={() => void createFromStarter('ng-contract')} disabled={creating} className="min-h-9 font-medium text-amber-300 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Start from the contract staff template</button>
            </p>
          </section>
        ) : (
          <>
          <div className="mb-3 flex justify-end">
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} className="h-6 w-6 accent-amber-500" />
              Show archived templates
            </label>
          </div>
          <div className="relative overflow-x-auto rounded-xl border border-zinc-800">
            <table className="w-full min-w-[720px] text-left text-sm">
              <caption className="sr-only">Pay templates</caption>
              <thead className="bg-zinc-900 text-zinc-400">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Template</th>
                  <th scope="col" className="px-4 py-3 font-medium">Country</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Employees</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Version</th>
                  <th scope="col" className="px-4 py-3 font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {templates.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-zinc-400">No pay templates, active or archived.</td></tr>
                ) : null}
                {templates.map((template) => {
                  const isArchived = template.status === 'archived';
                  return (
                  <tr key={template.id} className="bg-zinc-950 hover:bg-zinc-900/60">
                    <td className="px-4 py-4">
                      <Link href={`/admin/settings/pay-templates/${template.id}`} className="font-medium text-zinc-100 underline-offset-4 hover:text-amber-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                        {template.name}
                      </Link>
                      {isArchived ? <span className="ml-2 rounded-full border border-zinc-600 px-2 py-0.5 text-xs font-medium text-zinc-300">Archived</span> : null}
                      <p className="mt-1 text-xs text-zinc-400">{plural(template.componentCount, 'pay line', 'pay lines')} · {template.currency}</p>
                    </td>
                    <td className="px-4 py-4">{template.countryCode || '—'}</td>
                    <td className="px-4 py-4 text-right font-mono tabular-nums">{template.employeesAssigned}</td>
                    <td className="px-4 py-4 text-right font-mono tabular-nums">v{template.version}</td>
                    <td className="px-4 py-4">
                      <div className="flex flex-wrap justify-end gap-2">
                        <Link href={`/admin/settings/pay-templates/${template.id}`} aria-label={`${isArchived ? 'View' : 'Edit'} ${template.name}`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:border-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                          {isArchived ? <Eye className="h-3.5 w-3.5" aria-hidden="true" /> : <Pencil className="h-3.5 w-3.5" aria-hidden="true" />} {isArchived ? 'View' : 'Edit'}
                        </Link>
                        <button type="button" aria-disabled={busyId === template.id} onClick={() => void cloneTemplate(template)} aria-label={`Copy ${template.name}`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:border-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 aria-disabled:opacity-60">
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy
                        </button>
                        {isArchived ? null : <button type="button" aria-disabled={busyId === template.id} onClick={() => void askDelete(template)} aria-label={`Delete ${template.name}`} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-red-500/40 px-3 text-xs font-medium text-red-300 hover:bg-red-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 aria-disabled:opacity-60">
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                        </button>}
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        busy={deleting}
        onClose={() => setPendingDelete(null)}
        onConfirm={plan?.action === 'blocked' ? undefined : () => void confirmDelete()}
        title={plan?.action === 'blocked' ? `“${name}” can’t be deleted yet`
          : plan?.action === 'archive' ? `Archive “${name}”?` : `Delete “${name}”?`}
        confirmLabel={plan?.action === 'archive' ? 'Archive template' : 'Delete template'}
        cancelLabel={plan?.action === 'blocked' ? 'Close' : 'Keep template'}
      >
        {plan?.action === 'blocked' ? (
          <p>{plural(plan.assignedCount, 'employee is', 'employees are')} on this template. Move them to another template, then delete it.</p>
        ) : plan?.action === 'archive' ? (
          <>
            <p>Approved payslips used this template, so Seemplify keeps it to protect those records.</p>
            <p>It will move out of this list (tick “Show archived templates” to see it again) and can’t be given to employees. Those payslips won’t change.</p>
          </>
        ) : (
          <>
            <p>No approved payslip has used this template, so it will be removed for good, with all its saved versions.</p>
            <p className="font-medium text-zinc-100">This can’t be undone.</p>
          </>
        )}
      </ConfirmDialog>
    </main>
  );
}
