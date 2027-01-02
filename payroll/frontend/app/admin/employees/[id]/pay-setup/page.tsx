'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AlertTriangle, ArrowLeft, ChevronDown, FileUp, RefreshCw, Save, UserMinus } from '@/components/SeemplifyIcons';

import ConfirmDialog from '@/components/payTemplates/ConfirmDialog';
import { fieldClass } from '@/components/payTemplates/draft';
import EmployeePreviewPanel from '@/components/paySetup/EmployeePreviewPanel';
import PaySetupHistory from '@/components/paySetup/PaySetupHistory';
import PayInputFields, { payInputId } from '@/components/paySetup/PayInputFields';
import { useStaffPage } from '@/lib/hooks';
import { useLeaveGuard } from '@/lib/leaveGuard';
import { FieldError, getPayTemplate, listPayTemplates, paidByMonth, PayTemplate, PayTemplateSummary } from '@/lib/payTemplates';
import {
  getPaySetupEmployee, OpeningYtdDraft, PaySetupEmployee, savePaySetupEmployee, STATE_LABELS, STATE_TONES,
  toPaySetupError, unassignPaySetupEmployee,
} from '@/lib/paySetup';
import { BusyMark } from '@/components/BusyMark';

const LEAVE_WARNING = 'You have unsaved changes to this employee’s pay setup. Leave without saving?';
const EMPTY_OPENING: OpeningYtdDraft = { taxYear: '', periods: '', taxable: '', tax: '' };
const OPENING_FIELDS: Array<{ key: keyof OpeningYtdDraft; label: string; hint: string; money?: boolean }> = [
  { key: 'taxYear', label: 'Tax year', hint: 'For example 2026' },
  { key: 'periods', label: 'Months already paid', hint: 'By the previous employer this tax year, 0 to 11' },
  { key: 'taxable', label: 'Taxable pay to date', hint: 'From the previous employer', money: true },
  { key: 'tax', label: 'Tax paid to date', hint: 'From the previous employer', money: true },
];

type FormState = { templateId: string; values: Record<string, string>; opening: OpeningYtdDraft };
type Status =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'failed'; message: string };

function formFrom(setup: PaySetupEmployee): FormState {
  const opening = setup.openingYtd;
  return {
    templateId: setup.assignment?.templateId || '',
    values: Object.fromEntries(Object.entries(setup.payInputs || {}).map(([key, value]) => [key, String(value ?? '')])),
    opening: opening ? { taxYear: String(opening.taxYear), periods: String(opening.periods), taxable: opening.taxable, tax: opening.tax } : { ...EMPTY_OPENING },
  };
}

function openingPayload(opening: OpeningYtdDraft): OpeningYtdDraft | null {
  return Object.values(opening).every((value) => value.trim() === '') ? null : opening;
}

/** The request body for the form: only the chosen template's employee inputs. */
function payloadOf(form: FormState, template: PayTemplate | undefined) {
  const keys = (template?.inputs || []).filter((input) => input.scope === 'employee').map((input) => input.key);
  return {
    templateId: form.templateId,
    payInputs: Object.fromEntries(keys.map((key) => [key, form.values[key] ?? ''])),
    openingYtd: openingPayload(form.opening),
  };
}

const NO_PROFILE = 'This employee has no payroll profile yet. Set up their payroll profile first.';

function PaySetupEditor({ setup, templates, initialTemplate, onReload }: {
  setup: PaySetupEmployee;
  templates: PayTemplateSummary[];
  initialTemplate: PayTemplate | null;
  onReload: () => void;
}) {
  const userId = setup.employee.userId;
  const staffPage = useStaffPage();
  const [form, setForm] = useState<FormState>(() => formFrom(setup));
  const [revision, setRevision] = useState(setup.revision);
  const [assigned, setAssigned] = useState(setup);
  const [baseline, setBaseline] = useState(() => JSON.stringify(payloadOf(formFrom(setup), initialTemplate || undefined)));
  const [details, setDetails] = useState<Record<string, PayTemplate>>(() => (initialTemplate ? { [initialTemplate.id]: initialTemplate } : {}));
  const [loadingTemplate, setLoadingTemplate] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [openingShown, setOpeningShown] = useState(() => Boolean(setup.openingYtd));
  const [confirmUnassign, setConfirmUnassign] = useState(false);
  const [unassigning, setUnassigning] = useState(false);
  const [problemsShownAt, setProblemsShownAt] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Set synchronously, so a fast double click never sends a second write
  // (review S8: `saving` from state is stale until the next render).
  const writing = useRef(false);

  const template = form.templateId ? details[form.templateId] : undefined;
  const payload = useMemo(() => payloadOf(form, template), [form, template]);
  const dirty = JSON.stringify(payload) !== baseline;
  const saving = status.kind === 'saving';
  const employeeInputs = useMemo(() => (template?.inputs || []).filter((input) => input.scope === 'employee'), [template]);
  const inputErrors = useMemo(() => new Map(fieldErrors.filter((error) => error.input).map((error) => [error.input as string, error])), [fieldErrors]);
  const openingErrors = useMemo(() => new Map(fieldErrors.filter((error) => error.path.startsWith('openingYtd.')).map((error) => [error.path.split('.')[1], error])), [fieldErrors]);
  const templateError = fieldErrors.find((error) => error.path === 'templateId');
  // Active templates, plus the employee's current one even if it was archived since.
  const choices = useMemo(() => {
    const list = templates.filter((item) => item.status === 'active');
    if (assigned.template && !list.some((item) => item.id === assigned.template?.id)) {
      list.push({ ...assigned.template, employeesAssigned: 0, componentCount: 0, updatedAt: null } as PayTemplateSummary);
    }
    return list;
  }, [templates, assigned.template]);

  useLeaveGuard(dirty, LEAVE_WARNING);

  // Focus the error summary after the render that shows it.
  useEffect(() => {
    if (problemsShownAt > 0) summaryRef.current?.focus();
  }, [problemsShownAt]);

  const chooseTemplate = async (templateId: string) => {
    setForm((current) => ({ ...current, templateId }));
    setFieldErrors([]);
    if (!templateId || details[templateId]) return;
    setLoadingTemplate(true);
    try {
      const loaded = await getPayTemplate(templateId);
      setDetails((current) => ({ ...current, [templateId]: loaded }));
    } catch (error) {
      setStatus({ kind: 'failed', message: toPaySetupError(error, 'That pay template could not be loaded.').message });
    } finally {
      setLoadingTemplate(false);
    }
  };

  const setValue = (key: string, value: string) => setForm((current) => ({ ...current, values: { ...current.values, [key]: value } }));
  const weekly = (template?.payFrequency || 'monthly') !== 'monthly';
  const setOpening = (key: keyof OpeningYtdDraft, value: string) => setForm((current) => ({ ...current, opening: { ...current.opening, [key]: value } }));

  const errorLabel = (error: FieldError) => {
    if (error.input) return employeeInputs.find((input) => input.key === error.input)?.label || error.input;
    if (error.path.startsWith('openingYtd.')) return `Opening year-to-date: ${OPENING_FIELDS.find((field) => field.key === error.path.split('.')[1])?.label || ''}`;
    if (error.path === 'templateId') return 'Pay template';
    return 'Pay setup';
  };
  const errorTarget = (error: FieldError) => {
    if (error.input) return payInputId(error.input);
    if (error.path.startsWith('openingYtd.')) return `opening-${error.path.split('.')[1]}`;
    if (error.path === 'templateId') return 'pay-template';
    return undefined;
  };

  const showProblems = (problems: FieldError[]) => {
    setFieldErrors(problems);
    if (problems.some((error) => error.path.startsWith('openingYtd.'))) setOpeningShown(true);
    setStatus({ kind: 'invalid', message: `Not saved. Fix ${problems.length === 1 ? 'the problem' : `the ${problems.length} problems`} below, then save again.` });
    setProblemsShownAt((count) => count + 1);
  };

  const save = async () => {
    if (writing.current) return;
    if (!form.templateId) {
      showProblems([{ path: 'templateId', field: 'templateId', code: 'REQUIRED', message: 'Choose a pay template.' }]);
      return;
    }
    writing.current = true;
    setStatus({ kind: 'saving' });
    try {
      const result = await savePaySetupEmployee(userId, { ...payload, expectedRevision: revision });
      const next = formFrom(result);
      setForm(next);
      setRevision(result.revision);
      setAssigned(result);
      setBaseline(JSON.stringify(payloadOf(next, template)));
      setFieldErrors([]);
      setStatus({
        kind: 'saved',
        message: result.changed
          ? `Saved. ${setup.employee.name || 'This employee'} is on “${result.template?.name}”, version ${result.assignment?.version}.`
          : 'No changes to save.',
      });
    } catch (error) {
      const apiError = toPaySetupError(error, 'The pay setup could not be saved.');
      if (apiError.status === 400 && apiError.fieldErrors.length > 0) showProblems(apiError.fieldErrors);
      else if (apiError.status === 404 && apiError.code === 'PAY_TEMPLATE_NOT_FOUND') showProblems(apiError.fieldErrors.length ? apiError.fieldErrors : [{ path: 'templateId', code: 'NOT_FOUND', message: apiError.message }]);
      else if (apiError.status === 409) setStatus({ kind: 'conflict', message: apiError.message });
      else setStatus({ kind: 'failed', message: apiError.message });
    } finally {
      writing.current = false;
    }
  };

  // Reloading replaces the form with the saved copy: ask first if that loses edits (review N-10).
  const reload = () => {
    if (dirty && !window.confirm(LEAVE_WARNING)) return;
    onReload();
  };

  const unassign = async () => {
    if (writing.current) return;
    writing.current = true;
    setUnassigning(true);
    try {
      const result = await unassignPaySetupEmployee(userId, revision);
      const next = formFrom(result);
      setForm(next);
      setRevision(result.revision);
      setAssigned(result);
      setBaseline(JSON.stringify(payloadOf(next, undefined)));
      setFieldErrors([]);
      setStatus({ kind: 'saved', message: 'Pay template removed. Their inputs are kept in case you assign a template again.' });
      setConfirmUnassign(false);
      headingRef.current?.focus();
    } catch (error) {
      const apiError = toPaySetupError(error, 'The pay template could not be removed.');
      setConfirmUnassign(false);
      setStatus(apiError.status === 409 ? { kind: 'conflict', message: apiError.message } : { kind: 'failed', message: apiError.message });
    } finally {
      writing.current = false;
      setUnassigning(false);
    }
  };

  const state = assigned.state;
  const currency = template?.currency || assigned.template?.currency || 'NGN';
  const runInputs = (template?.inputs || []).filter((input) => input.scope === 'run');

  return (
    <>
      <div className="mb-6">
        <Link href={staffPage.href} className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> {staffPage.label}
        </Link>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">Pay setup</p>
            <h1 ref={headingRef} tabIndex={-1} className="mt-1 break-words text-2xl font-semibold text-zinc-100 focus:outline-none">{setup.employee.name || setup.employee.email || 'Employee'}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-400">
              {setup.employee.employeeId ? <span className="font-mono">{setup.employee.employeeId}</span> : null}
              {setup.employee.email ? <span className="break-all">{setup.employee.email}</span> : null}
              <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATE_TONES[state]}`}>{STATE_LABELS[state]}</span>
              {dirty ? <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">Unsaved changes</span> : null}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/employees/pay-import" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
              <FileUp className="h-4 w-4" aria-hidden="true" /> Import from CSV
            </Link>
            <button
              type="button"
              onClick={() => void save()}
              aria-disabled={saving}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress aria-disabled:opacity-80"
            >
              {saving ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              Save pay setup
            </button>
          </div>
        </div>
      </div>

      <div role="status" aria-live="polite" className={status.kind === 'saved' ? 'mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200' : 'sr-only'}>
        {status.kind === 'saved' ? status.message : ''}
      </div>
      {status.kind === 'conflict' ? (
        <div role="alert" className="mb-5 flex flex-col gap-3 rounded-lg border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-4 py-3 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{status.message}</p>
          <button type="button" onClick={reload} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-amber-400/60 px-3 font-medium text-amber-100 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reload
          </button>
        </div>
      ) : null}
      {status.kind === 'failed' ? <div role="alert" className="mb-5 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-200">{status.message}</div> : null}
      {status.kind === 'invalid' ? (
        <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="pay-setup-errors-title" className="mb-5 rounded-lg border border-red-500/50 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
          <p id="pay-setup-errors-title" className="font-medium">{status.message}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
            {fieldErrors.map((error) => {
              const target = errorTarget(error);
              return (
                <li key={`${error.path}-${error.message}`}>
                  {target ? <a href={`#${target}`} className="font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">{errorLabel(error)}</a> : <span className="font-medium">{errorLabel(error)}</span>}: {error.message}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {state === 'review' && !dirty ? (
        <p className="mb-5 rounded-lg border border-blue-500/40 bg-blue-950/20 px-4 py-3 text-sm text-blue-300">
          “{assigned.template?.name}” changed since these inputs were checked (version {assigned.checkedAgainstVersion}; now {assigned.template?.version}). Check them and save to confirm.
        </p>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <section aria-labelledby="template-section-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
            <h2 id="template-section-title" className="text-base font-semibold text-zinc-100">Pay template</h2>
            <p className="mt-1 text-sm text-zinc-400">The template decides which pay lines, deductions and taxes apply to this employee.</p>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <label htmlFor="pay-template" className="text-sm font-medium text-zinc-200">Template</label>
                <select
                  id="pay-template"
                  value={form.templateId}
                  onChange={(event) => void chooseTemplate(event.target.value)}
                  aria-invalid={Boolean(templateError)}
                  aria-describedby={templateError ? 'pay-template-error' : undefined}
                  className={`${fieldClass} mt-1.5 min-h-11`}
                >
                  <option value="">Choose a pay template…</option>
                  {choices.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}{item.status === 'archived' ? ' (archived)' : ''}</option>
                  ))}
                </select>
                {templateError ? <p id="pay-template-error" className="mt-1 text-sm text-red-300">{templateError.message}</p> : null}
                {choices.length === 0 ? (
                  <p className="mt-2 text-sm text-zinc-400">
                    No pay templates yet. <Link href="/admin/settings/pay-templates" className="font-medium text-amber-300 underline underline-offset-4">Create one</Link>.
                  </p>
                ) : null}
              </div>
              {assigned.assignment ? (
                <button type="button" onClick={() => setConfirmUnassign(true)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-3 text-sm font-medium text-zinc-200 hover:border-red-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                  <UserMinus className="h-4 w-4" aria-hidden="true" /> Remove template
                </button>
              ) : null}
            </div>
          </section>

          <section aria-labelledby="inputs-section-title" aria-busy={loadingTemplate} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
            <h2 id="inputs-section-title" className="text-base font-semibold text-zinc-100">Pay inputs</h2>
            <p className="mt-1 text-sm text-zinc-400">
              Set once for this employee. <span aria-hidden="true" className="text-amber-300">*</span> marks a required input.
              {runInputs.length > 0 ? ` ${runInputs.map((input) => input.label || input.key).join(', ')} are entered on each payroll run instead.` : ''}
            </p>
            <div className="mt-4">
              {!form.templateId ? (
                <p className="text-sm text-zinc-400">Choose a pay template first.</p>
              ) : loadingTemplate || !template ? (
                <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading the template’s inputs</p>
              ) : (
                <PayInputFields inputs={employeeInputs} values={form.values} errors={inputErrors} currency={currency} onChange={setValue} />
              )}
            </div>
          </section>

          <section aria-labelledby="opening-section-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
            <h2 id="opening-section-title" className="text-base font-semibold text-zinc-100">
              <button
                type="button"
                aria-expanded={openingShown}
                aria-controls="opening-fields"
                onClick={() => setOpeningShown((shown) => !shown)}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <span>
                  Opening year-to-date
                  <span className="mt-0.5 block text-sm font-normal text-zinc-400">Only for someone who joined this tax year from another employer.</span>
                </span>
                <ChevronDown className={`h-5 w-5 shrink-0 text-zinc-400 transition-transform duration-200 motion-reduce:transition-none ${openingShown ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            </h2>
            <div id="opening-fields" hidden={!openingShown} className="mt-4">
              <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
                {OPENING_FIELDS.map((field) => {
                  const error = openingErrors.get(field.key);
                  const id = `opening-${field.key}`;
                  return (
                    <div key={field.key}>
                      <label htmlFor={id} className="text-sm font-medium text-zinc-200">{weekly && field.key === 'periods' ? 'Pay periods already paid' : field.label}</label>
                      <input
                        id={id}
                        type="text"
                        inputMode={field.money ? 'decimal' : 'numeric'}
                        autoComplete="off"
                        value={form.opening[field.key]}
                        onChange={(event) => setOpening(field.key, event.target.value)}
                        aria-invalid={Boolean(error)}
                        aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
                        className={`${fieldClass} mt-1.5 min-h-11 ${field.money ? 'text-right font-mono tabular-nums' : 'font-mono'}`}
                      />
                      <p id={`${id}-hint`} className="mt-1 text-xs text-zinc-400">{weekly && field.key === 'periods' ? 'By the previous employer this tax year' : field.hint}</p>
                      {error ? <p id={`${id}-error`} className="mt-1 text-sm text-red-300">{error.message}</p> : null}
                    </div>
                  );
                })}
              </div>
              {Object.values(form.opening).some((value) => value !== '') ? (
                <button type="button" onClick={() => setForm((current) => ({ ...current, opening: { ...EMPTY_OPENING } }))} className="mt-4 inline-flex min-h-10 items-center rounded-md px-2 text-sm font-medium text-zinc-300 underline underline-offset-4 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                  Clear opening figures
                </button>
              ) : null}
            </div>
          </section>

          <PaySetupHistory userId={userId} revision={revision} />
        </div>

        <EmployeePreviewPanel
          // A template with another tax year start begins on its own first month (review N-9).
          key={template?.taxYear?.startMonth || 1}
          userId={userId}
          templateId={template ? form.templateId : ''}
          payInputs={payload.payInputs}
          openingYtd={payload.openingYtd}
          taxYearStartMonth={template?.taxYear?.startMonth || 1}
          byPaymentDate={Boolean(template) && !paidByMonth(template || {})}
        />
      </div>

      <ConfirmDialog
        open={confirmUnassign}
        busy={unassigning}
        onClose={() => setConfirmUnassign(false)}
        onConfirm={() => void unassign()}
        title={`Remove “${assigned.template?.name || 'the pay template'}”?`}
        confirmLabel="Remove template"
        cancelLabel="Keep it"
      >
        <p>{setup.employee.name || 'This employee'} won’t be included in payroll runs for this template until you assign one again.</p>
        <p>Their inputs are kept, so assigning a template again restores them.</p>
        {dirty ? <p className="font-medium">Your unsaved changes on this page will be discarded.</p> : null}
      </ConfirmDialog>
    </>
  );
}

export default function EmployeePaySetupPage() {
  const params = useParams<{ id: string }>();
  const userId = params?.id ? decodeURIComponent(params.id) : '';
  const staffPage = useStaffPage();
  const [data, setData] = useState<{ setup: PaySetupEmployee; templates: PayTemplateSummary[]; template: PayTemplate | null } | null>(null);
  const [loadCount, setLoadCount] = useState(0);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!userId) return;
    setError('');
    try {
      const [setup, templates] = await Promise.all([getPaySetupEmployee(userId), listPayTemplates(true)]);
      const templateId = setup.assignment?.templateId;
      const template = templateId ? await getPayTemplate(templateId).catch(() => null) : null;
      setData({ setup, templates, template });
      setLoadCount((count) => count + 1);
    } catch (loadError) {
      const apiError = toPaySetupError(loadError, 'This employee’s pay setup could not be loaded.');
      setError(apiError.status === 404 ? NO_PROFILE : apiError.message);
    }
  }, [userId]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-200 sm:px-6">
      <div className="mx-auto max-w-6xl">
        {error ? (
          <div>
            <Link href={staffPage.href} className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> {staffPage.label}</Link>
            <h1 className="mb-3 text-2xl font-semibold text-zinc-100">Pay setup</h1>
            <div role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 p-4 text-sm text-red-200">{error === NO_PROFILE && staffPage.href === '/admin/staff-pay' ? 'This person is not in a country you work on, or has no payroll profile yet.' : error}</div>
          </div>
        ) : !data ? (
          <div className="flex min-h-64 items-center justify-center" role="status">
            <BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" />
            <span className="sr-only">Loading pay setup</span>
          </div>
        ) : (
          // A reload remounts the editor, so local edits reset to the server copy.
          <PaySetupEditor key={`${userId}:${loadCount}`} setup={data.setup} templates={data.templates} initialTemplate={data.template} onReload={() => void load()} />
        )}
      </div>
    </div>
  );
}
