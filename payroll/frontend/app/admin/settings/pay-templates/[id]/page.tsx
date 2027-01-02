'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import useSWR from 'swr';
import { AlertTriangle, ArrowLeft, Copy, RefreshCw, Save } from '@/components/SeemplifyIcons';

import ComponentsTable from '@/components/payTemplates/ComponentsTable';
import HistoryPanel from '@/components/payTemplates/HistoryPanel';
import InputsTable from '@/components/payTemplates/InputsTable';
import PreviewPanel from '@/components/payTemplates/PreviewPanel';
import TaxYearFields from '@/components/payTemplates/TaxYearFields';
import { clientProblems, Draft, draftFromTemplate, draftToPayload, fieldClass, groupErrors, hasInvalidBandText } from '@/components/payTemplates/draft';
import { orderInputsByLines, payUnusedAmount, plainMessage, unusedAmounts } from '@/components/payTemplates/editing';
import { useLeaveGuard } from '@/lib/leaveGuard';
import {
  clonePayTemplate, countryName, FieldError, FREQUENCY_LABELS, getPayTemplate, listCompanies, markRulesChecked, PayFrequency, PayTemplate, toApiError, updatePayTemplate,
} from '@/lib/payTemplates';
import { BusyMark } from '@/components/BusyMark';

const TEMPLATE_GONE_MESSAGE = 'This pay template was deleted while you were editing it, so your changes were not saved.';
const LEAVE_WARNING = 'You have unsaved changes to this pay template. Leave without saving?';
// "Make an editable copy" leaves the copy's id here, so the copy's editor can say where HR is and move focus.
const COPY_ARRIVAL_KEY = 'payTemplates.copyArrival';

// How HR got to this editor, when it is worth announcing: "Reload template" or "Make an editable copy".
type Arrival = 'reloaded' | 'copied' | null;

const NIGERIA_NOTE = 'The Nigeria starting point is based on the Nigeria Tax Act 2025 and common statutory rates.';
const RESPONSIBILITY_NOTE = 'Your organisation is responsible for the tax rules and rates in this template. If you are unsure, ask your tax adviser.';

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'gone'; message: string };

function TemplateEditor({ template, arrival, onReload }: { template: PayTemplate; arrival: Arrival; onReload: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(() => draftFromTemplate(template));
  const [baseline, setBaseline] = useState(() => JSON.stringify(draftToPayload(draftFromTemplate(template))));
  const [version, setVersion] = useState(template.version);
  const [fieldErrors, setFieldErrors] = useState<FieldError[]>([]);
  const [saveState, setSaveState] = useState<SaveState>(() => {
    if (arrival === 'reloaded') return { kind: 'saved', message: `Reloaded. You’re now editing version ${template.version}.` };
    if (arrival === 'copied') return { kind: 'saved', message: `Copy made. You’re now editing “${template.name}”.` };
    return { kind: 'idle' };
  });
  const [copying, setCopying] = useState(false);
  const [rulesDue, setRulesDue] = useState(template.rulesCheckDue);
  const [confirmingRules, setConfirmingRules] = useState(false);
  const { data: companies } = useSWR('pay-templates:companies', listCompanies);
  const [problemsShownAt, setProblemsShownAt] = useState(0);
  const summaryRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const saving = saveState.kind === 'saving';

  const payload = useMemo(() => draftToPayload(draft), [draft]);
  const dirty = JSON.stringify(payload) !== baseline || hasInvalidBandText(draft);
  const grouped = useMemo(() => groupErrors(fieldErrors), [fieldErrors]);
  const unused = useMemo(() => unusedAmounts(draft), [draft]);
  const archived = template.status === 'archived';
  const nameError = grouped.general.find((error) => error.path === 'name');
  const currencyError = grouped.general.find((error) => error.path === 'currency');

  // Tab close, in-app links and Back all ask first.
  // Not once the template is gone: there is nothing left to save to.
  useLeaveGuard(dirty && !archived && saveState.kind !== 'gone', LEAVE_WARNING);

  // "Reload template" remounts this editor and "Make an editable copy" opens
  // a new one. Put focus somewhere visible and useful (the name field)
  // instead of letting it fall to the page body.
  useEffect(() => {
    if (arrival) nameRef.current?.focus();
  }, [arrival]);

  // Name the pay line, input or field HR sees, not the API path.
  const errorLabel = (error: FieldError) => {
    if (error.component) return `Pay line “${draft.components.find((item) => item.code === error.component)?.name || error.component}”`;
    if (error.input) return `Input “${draft.inputs.find((item) => item.key === error.input)?.label || error.input}”`;
    if (error.path === 'name') return 'Template name';
    if (error.path === 'currency') return 'Currency';
    if (error.path === 'employerEntityId') return 'Company';
    return 'Template';
  };

  const showProblems = (problems: FieldError[]) => {
    setFieldErrors(problems);
    setSaveState({ kind: 'invalid', message: `Not saved. Fix ${problems.length === 1 ? 'the problem' : `the ${problems.length} problems`} below, then save again.` });
    setProblemsShownAt((count) => count + 1);
  };

  // Focus the error summary once it is on the page: after the render that
  // shows it, however slow that render is (a requestAnimationFrame could run
  // first under CPU load, before the summary existed).
  useEffect(() => {
    if (problemsShownAt > 0) summaryRef.current?.focus();
  }, [problemsShownAt]);

  const confirmRules = async () => {
    if (confirmingRules) return;
    setConfirmingRules(true);
    try {
      await markRulesChecked(template.id);
      setRulesDue(false);
      setSaveState({ kind: 'saved', message: 'Thanks. We’ll remind you again next tax year.' });
    } catch (confirmError) {
      setSaveState({ kind: 'failed', message: toApiError(confirmError, 'That could not be saved. Try again.').message });
    } finally {
      setConfirmingRules(false);
    }
  };

  // The company decides the country, and the currency it pays in.
  const chooseCompany = (companyId: string) => {
    const company = companies?.find((item) => item.id === companyId);
    setDraft({
      ...draft,
      employerEntityId: company?.id || null,
      ...(company ? { countryCode: company.countryCode, currency: company.currency } : {}),
    });
  };
  const companyChoices = (companies || []).filter((company) => company.status === 'active' || company.id === draft.employerEntityId);

  const makeCopy = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const copy = await clonePayTemplate(template.id);
      window.sessionStorage.setItem(COPY_ARRIVAL_KEY, copy.id);
      router.push(`/admin/settings/pay-templates/${copy.id}`);
    } catch (copyError) {
      setSaveState({ kind: 'failed', message: toApiError(copyError, 'The template could not be copied.').message });
      setCopying(false);
    }
  };

  const save = async () => {
    // aria-disabled (not disabled) while saving, so focus stays on the button.
    if (saving || archived) return;
    const problems = clientProblems(draft);
    if (problems.length > 0) {
      showProblems(problems);
      return;
    }
    setSaveState({ kind: 'saving' });
    try {
      const result = await updatePayTemplate(template.id, version, payload);
      setVersion(result.template.version);
      if (result.changed) setRulesDue(false);
      setBaseline(JSON.stringify(payload));
      setFieldErrors([]);
      setSaveState({ kind: 'saved', message: result.changed ? `Saved as version ${result.template.version}.` : 'No changes to save.' });
    } catch (error) {
      const apiError = toApiError(error, 'The template could not be saved.');
      if (apiError.code === 'PAY_TEMPLATE_INVALID') {
        showProblems(apiError.fieldErrors);
      } else if (apiError.status === 409) {
        setSaveState({ kind: 'conflict', message: apiError.code === 'PAY_TEMPLATE_ARCHIVED'
          ? apiError.message
          : 'Someone else saved this template while you were editing. Reload it to see their changes, then make your edit again.' });
      } else if (apiError.status === 404) {
        // Deleted before or during the save: same message either way.
        setSaveState({ kind: 'gone', message: TEMPLATE_GONE_MESSAGE });
      } else {
        setSaveState({ kind: 'failed', message: apiError.message });
      }
    }
  };

  return (
    <>
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 flex-1">
          <Link href="/admin/settings/pay-templates" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Pay templates
          </Link>
          <label htmlFor="template-name" className="block text-xs font-medium uppercase tracking-wide text-zinc-400">Template name</label>
          <input
            id="template-name"
            ref={nameRef}
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            disabled={archived}
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'template-name-error' : undefined}
            className="pt-field mt-1 aria-[invalid=true]:border-red-400 w-full max-w-xl rounded-none border-0 border-b border-zinc-500 bg-transparent px-0 text-2xl font-semibold text-zinc-100 hover:border-zinc-300 focus-visible:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60"
          />
          {nameError ? <p id="template-name-error" className="mt-1 text-sm text-red-300">{nameError.message}</p> : null}
          <p className="mt-1 text-sm text-zinc-400">
            <span className="font-mono tabular-nums">v{version}</span> · {countryName(draft.countryCode) || 'No country'} · paid {FREQUENCY_LABELS[draft.payFrequency].toLowerCase()} in {draft.currency} · {template.employeesAssigned} {template.employeesAssigned === 1 ? 'employee' : 'employees'}
            {dirty ? <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-300">Unsaved changes</span> : null}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* A company's template is paid in the company's currency. */}
          {draft.employerEntityId ? null : <label className="text-xs text-zinc-400">
            Currency
            <input value={draft.currency} onChange={(event) => setDraft({ ...draft, currency: event.target.value.toUpperCase().slice(0, 3) })} disabled={archived} className={`${fieldClass} mt-1 max-w-20 font-mono uppercase`} aria-invalid={Boolean(currencyError)} aria-describedby={currencyError ? 'currency-hint currency-error' : 'currency-hint'} />
            <span id="currency-hint" className="sr-only">Three-letter currency code, for example NGN</span>
            {currencyError ? <span id="currency-error" className="sr-only">{currencyError.message}</span> : null}
          </label>}
          <button
            type="button"
            onClick={() => void save()}
            disabled={archived}
            aria-disabled={saving}
            className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-60 aria-disabled:cursor-progress aria-disabled:opacity-80"
          >
            {saving ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            Save template
          </button>
        </div>
      </div>

      <p className="mb-5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-sm text-zinc-300">{draft.countryCode === 'NG' ? `${NIGERIA_NOTE} ` : ''}{RESPONSIBILITY_NOTE}</p>
      {rulesDue && !archived ? (
        <div className="mb-5 flex flex-col gap-3 rounded-lg border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-4 py-3 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <p>A new tax year has started. Check that these tax bands and rates are still right. You can still run payroll.</p>
          <button type="button" onClick={() => void confirmRules()} aria-disabled={confirmingRules} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-amber-400/60 px-3 font-medium hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:opacity-60">I’ve checked them</button>
        </div>
      ) : null}
      {archived ? (
        <div className="mb-5 flex flex-col gap-3 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-300 sm:flex-row sm:items-center sm:justify-between">
          <p>This template is archived because approved payslips used it, so it can’t be edited. To make changes, make a copy and edit that.</p>
          <button type="button" onClick={() => void makeCopy()} aria-disabled={copying} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-zinc-500 px-3 font-medium text-zinc-100 hover:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 aria-disabled:opacity-60">
            {copying ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />} Make an editable copy
          </button>
        </div>
      ) : null}

      <div role="status" aria-live="polite" className={saveState.kind === 'saved' ? 'mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200' : 'sr-only'}>
        {saveState.kind === 'saved' ? saveState.message : ''}
      </div>
      {saveState.kind === 'conflict' ? (
        <div role="alert" className="mb-5 flex flex-col gap-3 rounded-lg border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-4 py-3 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{saveState.message}</p>
          <button type="button" onClick={onReload} className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg border border-amber-400/60 px-3 font-medium text-amber-100 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reload template
          </button>
        </div>
      ) : null}
      {saveState.kind === 'failed' ? <div role="alert" className="mb-5 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-200">{saveState.message}</div> : null}
      {saveState.kind === 'gone' ? (
        <div role="alert" className="mb-5 flex flex-col gap-2 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-200 sm:flex-row sm:items-center sm:justify-between">
          <p>{saveState.message}</p>
          <Link href="/admin/settings/pay-templates" className="inline-flex min-h-10 shrink-0 items-center rounded-md px-2 font-medium text-red-100 underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">Back to Pay templates</Link>
        </div>
      ) : null}
      {saveState.kind === 'invalid' ? (
        <div ref={summaryRef} tabIndex={-1} role="alert" aria-labelledby="error-summary-title" className="mb-5 rounded-lg border border-red-500/50 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
          <p id="error-summary-title" className="font-medium">{saveState.message}</p>
          <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
            {fieldErrors.map((error) => <li key={`${error.path}-${error.message}`}><span className="font-medium">{errorLabel(error)}</span>: {plainMessage(error, draft.components)}</li>)}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <fieldset className="min-w-0 space-y-6">
          <legend className="sr-only">Template details</legend>
          <section aria-label="Company and pay period" className="grid gap-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 md:grid-cols-3">
            <label className="text-sm text-zinc-300">
              Company
              <select value={draft.employerEntityId || ''} onChange={(event) => chooseCompany(event.target.value)} disabled={archived || !companies} className={`${fieldClass} mt-1 min-h-11`}>
                <option value="">Not linked to a company</option>
                {companyChoices.map((company) => <option key={company.id} value={company.id}>{company.name} ({countryName(company.countryCode)})</option>)}
              </select>
              <Link href="/admin/settings/companies" className="mt-1 inline-block text-xs text-amber-300 underline underline-offset-4">Manage companies</Link>
            </label>
            <label className="text-sm text-zinc-300">
              How often people are paid
              <select value={draft.payFrequency} onChange={(event) => setDraft({ ...draft, payFrequency: event.target.value as PayFrequency })} disabled={archived} className={`${fieldClass} mt-1 min-h-11`}>
                {(Object.keys(FREQUENCY_LABELS) as PayFrequency[]).map((key) => <option key={key} value={key}>{FREQUENCY_LABELS[key]}</option>)}
              </select>
            </label>
            <TaxYearFields value={draft.taxYear} onChange={(taxYear) => setDraft({ ...draft, taxYear })} disabled={archived} />
          </section>
          <ComponentsTable
            components={draft.components}
            inputs={draft.inputs}
            currency={draft.currency}
            payFrequency={draft.payFrequency}
            errorsByComponent={grouped.byComponent}
            onChange={(components) => setDraft((current) => ({ ...current, components, inputs: orderInputsByLines(current.inputs, components) }))}
            onRowsChange={(rows) => setDraft((current) => ({ ...current, ...rows }))}
            readOnly={archived}
          />
          {unused.length && !archived ? (
            <section aria-labelledby="unused-amounts-heading" className="rounded-xl border border-amber-500/40 pt-tone-warning bg-amber-950/20 px-5 py-4 text-sm text-amber-100">
              <h2 id="unused-amounts-heading" className="font-semibold">Not counted in anyone’s pay</h2>
              <p className="mt-1">HR can fill these in, but no pay line uses them, so they don’t reach gross pay.</p>
              <ul className="mt-3 space-y-2">
                {unused.map((input) => (
                  <li key={input._key} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{input.label || input.key}</span>
                    {draft.components.some((component) => component.code === input.key) ? (
                      <span className="text-xs">Use <code className="font-mono">{input.key}</code> in its pay line’s formula.</span>
                    ) : (
                      <button type="button" onClick={() => setDraft((current) => ({ ...current, ...payUnusedAmount(current, input._key) }))} aria-label={`Add ${input.label || input.key} to pay`} className="inline-flex min-h-9 items-center rounded-md border border-amber-400/60 px-3 text-xs font-medium hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">Add to pay</button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <InputsTable
            inputs={draft.inputs}
            errorsByInput={grouped.byInput}
            onChange={(inputs) => setDraft((current) => ({ ...current, inputs }))}
            readOnly={archived}
          />
          <HistoryPanel templateId={template.id} version={version} />
        </fieldset>
        <PreviewPanel templateId={template.id} payload={payload} />
      </div>
    </>
  );
}

export default function PayTemplateEditorPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [template, setTemplate] = useState<PayTemplate | null>(null);
  const [loadCount, setLoadCount] = useState(0);
  // Set only by "Reload template" or on arriving from "Make an editable copy",
  // never cleared by a plain load (which React may run twice in development),
  // so the editor knows to announce and move focus.
  const [arrival, setArrival] = useState<Arrival>(null);
  const [error, setError] = useState('');

  const load = useCallback(async ({ reload = false } = {}) => {
    if (!id) return;
    setError('');
    try {
      setTemplate(await getPayTemplate(id));
      if (reload) {
        setArrival('reloaded');
      } else if (window.sessionStorage.getItem(COPY_ARRIVAL_KEY) === id) {
        window.sessionStorage.removeItem(COPY_ARRIVAL_KEY);
        setArrival('copied');
      }
      setLoadCount((count) => count + 1);
    } catch (loadError) {
      const apiError = toApiError(loadError, 'This pay template could not be loaded.');
      setError(apiError.status === 404 ? 'This pay template doesn’t exist, or it was deleted.' : apiError.message);
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  return (
    <main className="min-h-screen bg-zinc-950 px-6 py-8 text-zinc-200">
      <div className="mx-auto max-w-[1440px]">
        {error ? (
          <div>
            <Link href="/admin/settings/pay-templates" className="mb-4 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300"><ArrowLeft className="h-4 w-4" aria-hidden="true" /> Pay templates</Link>
            <div role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 p-4 text-sm text-red-200">{error}</div>
          </div>
        ) : !template ? (
          <div className="flex min-h-64 items-center justify-center" role="status">
            <BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" />
            <span className="sr-only">Loading pay template</span>
          </div>
        ) : (
          // A reload remounts the editor, so local edits reset to the server copy.
          <TemplateEditor key={`${template.id}:${loadCount}`} template={template} arrival={arrival} onReload={() => void load({ reload: true })} />
        )}
      </div>
    </main>
  );
}
