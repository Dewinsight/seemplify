'use client';

import { FormEvent, useState } from 'react';
import useSWR from 'swr';
import { Plus, Save, Trash2 } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import {
  ApprovalLevel, ApprovalPolicyResponse, getApprovalPolicy, LevelRole, saveApprovalPolicy, toPayRunError,
} from '@/lib/payRuns';
import { BusyMark } from '@/components/BusyMark';

/**
 * Who approves pay template runs (SS-16 phase 4, spec 8). Two presets, or
 * custom levels: per level the roles that may approve (HR manager, Finance
 * approver, Admin/Owner) and how many people must. Owners and admins change
 * it; HR can read it. Runs already submitted keep the policy they were
 * submitted under.
 */

type Draft = { preset: 'hr_approves' | 'hr_reviews_finance_approves' | 'custom'; levels: ApprovalLevel[]; requireSeparationOfDuties: boolean };

const ROLE_CHOICES: Array<{ key: string; label: string; roles: LevelRole[] }> = [
  { key: 'hr', label: 'HR manager', roles: ['hr_manager'] },
  { key: 'finance', label: 'Finance approver', roles: ['payroll_finance'] },
  { key: 'admins', label: 'Admin/Owner', roles: ['admin', 'owner'] },
];

const PRESET_TEXT: Record<string, string> = {
  hr_approves: 'One step: an HR manager, admin or owner approves. Good for small teams; the person who submits may approve.',
  hr_reviews_finance_approves: 'HR reviews, then a Payroll finance approver approves. Nobody approves their own run or two steps. Finance approvers are assigned in Identity (role “Payroll finance approver”).',
};

export default function PayRunPolicySection() {
  const { data, error, isLoading, mutate } = useSWR<ApprovalPolicyResponse>('pay-run-policy', getApprovalPolicy, { revalidateOnFocus: false });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [status, setStatus] = useState<{ kind: 'saved' | 'error' | 'conflict'; message: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  if (isLoading) return <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading approval settings</p>;
  if (error || !data) return <p role="alert" className="text-sm text-red-300">{toPayRunError(error, 'Approval settings could not be loaded.').message}</p>;

  const { policy, presets, canEdit } = data;
  const current: Draft = draft ?? { preset: policy.preset, levels: policy.levels, requireSeparationOfDuties: policy.requireSeparationOfDuties };
  const dirty = draft !== null;

  function choosePreset(key: Draft['preset']) {
    setErrors({});
    if (key === 'custom') { setDraft({ ...current, preset: 'custom' }); return; }
    const preset = presets.find((item) => item.key === key);
    if (preset) setDraft({ preset: preset.key, levels: preset.levels.map((level) => ({ ...level, roles: [...level.roles] })), requireSeparationOfDuties: preset.requireSeparationOfDuties });
  }

  function updateLevel(index: number, change: Partial<ApprovalLevel>) {
    setDraft({ ...current, preset: 'custom', levels: current.levels.map((level, at) => (at === index ? { ...level, ...change } : level)) });
  }

  function toggleRole(index: number, roles: LevelRole[]) {
    const level = current.levels[index];
    const has = roles.every((role) => level.roles.includes(role));
    updateLevel(index, { roles: has ? level.roles.filter((role) => !roles.includes(role)) : [...level.roles, ...roles.filter((role) => !level.roles.includes(role))] });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!dirty || saving) return;
    setSaving(true);
    setStatus(null);
    setErrors({});
    try {
      const body = current.preset === 'custom'
        ? { levels: current.levels, requireSeparationOfDuties: current.requireSeparationOfDuties, expectedRevision: policy.revision }
        : { preset: current.preset, expectedRevision: policy.revision };
      const saved = await saveApprovalPolicy(body);
      await mutate({ ...data!, policy: saved.policy }, { revalidate: false });
      setDraft(null);
      setStatus({ kind: 'saved', message: 'Approval settings saved. They apply to runs submitted from now on.' });
    } catch (caught) {
      const failure = toPayRunError(caught, 'The approval settings could not be saved.');
      if (failure.code === 'PAY_RUN_POLICY_CONFLICT') setStatus({ kind: 'conflict', message: 'Someone else changed these settings. Reload them and apply your change again.' });
      else {
        setErrors(Object.fromEntries(failure.fieldErrors.map((item) => [item.path, item.message])));
        setStatus({ kind: 'error', message: failure.message });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="pay-run-policy-title" className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
      <h2 id="pay-run-policy-title" className="text-base font-semibold text-zinc-100">Pay template runs: who approves</h2>
      <p className="mt-1 text-sm text-zinc-400">
        {canEdit ? 'Choose how a payroll run is approved before payslips are locked.' : 'Only an organization owner or admin can change this.'}
        {!policy.stored ? ' Your organization uses the default, “HR approves”.' : ''}
      </p>

      <div role="status" aria-live="polite" className={status?.kind === 'saved' ? 'mt-3 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 px-3 py-2 text-sm text-emerald-200' : 'sr-only'}>
        {status?.kind === 'saved' ? status.message : ''}
      </div>
      {status && status.kind !== 'saved' ? (
        <div role="alert" className="mt-3 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-sm text-red-100">
          {status.message}
          {status.kind === 'conflict' ? <button type="button" onClick={() => { setDraft(null); setStatus(null); void mutate(); }} className="ml-2 font-medium underline underline-offset-2">Reload</button> : null}
        </div>
      ) : null}

      <form onSubmit={save} className="mt-4 space-y-4">
        <fieldset disabled={!canEdit}>
          <legend className="text-sm font-medium text-zinc-200">Approval</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {[...presets.map((preset) => ({ key: preset.key, label: preset.label })), { key: 'custom' as const, label: 'Custom levels' }].map((option) => (
              <label key={option.key} className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${current.preset === option.key ? 'border-amber-400 text-zinc-100' : 'border-zinc-700 text-zinc-300 hover:border-zinc-500'}`}>
                <input type="radio" name="pay-run-preset" value={option.key} checked={current.preset === option.key} onChange={() => choosePreset(option.key)} className="mt-0.5 accent-amber-500" />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
          {PRESET_TEXT[current.preset] ? <p className="mt-2 text-sm text-zinc-400">{PRESET_TEXT[current.preset]}</p> : null}
        </fieldset>

        <ol className="space-y-3" aria-label="Approval levels">
          {current.levels.map((level, index) => {
            const base = `levels.${index}`;
            return (
              <li key={index} className="rounded-lg border border-zinc-800 p-3">
                <fieldset disabled={!canEdit} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end">
                  <legend className="sr-only">Level {index + 1}</legend>
                  <div>
                    <label htmlFor={`level-name-${index}`} className="text-xs font-medium text-zinc-300">Level {index + 1} name</label>
                    <input id={`level-name-${index}`} value={level.name} maxLength={60} onChange={(event) => updateLevel(index, { name: event.target.value })} aria-invalid={Boolean(errors[`${base}.name`])} className={`${fieldClass} mt-1 min-h-10`} />
                    {errors[`${base}.name`] ? <p className="mt-1 text-xs text-red-300">{errors[`${base}.name`]}</p> : null}
                  </div>
                  <div>
                    <label htmlFor={`level-min-${index}`} className="text-xs font-medium text-zinc-300">Approvals needed</label>
                    <select id={`level-min-${index}`} value={level.minimumApprovals} onChange={(event) => updateLevel(index, { minimumApprovals: Number(event.target.value) })} className={`${fieldClass} mt-1 min-h-10`}>
                      {[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{count}</option>)}
                    </select>
                  </div>
                  {current.levels.length > 1 ? (
                    <button type="button" onClick={() => setDraft({ ...current, preset: 'custom', levels: current.levels.filter((_, at) => at !== index) })} className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-sm text-zinc-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                      <Trash2 className="h-4 w-4" aria-hidden="true" /><span className="sr-only">Remove level {index + 1}</span>
                    </button>
                  ) : <span />}
                  <div className="sm:col-span-3">
                    <p id={`level-roles-${index}`} className="text-xs font-medium text-zinc-300">Who approves</p>
                    <div role="group" aria-labelledby={`level-roles-${index}`} className="mt-1 flex flex-wrap gap-3">
                      {ROLE_CHOICES.map((choice) => (
                        <label key={choice.key} className="inline-flex min-h-10 items-center gap-2 text-sm text-zinc-200">
                          <input type="checkbox" checked={choice.roles.every((role) => level.roles.includes(role))} onChange={() => toggleRole(index, choice.roles)} className="h-4 w-4 accent-amber-500" />
                          {choice.label}
                        </label>
                      ))}
                    </div>
                    {errors[`${base}.roles`] ? <p className="mt-1 text-xs text-red-300">{errors[`${base}.roles`]}</p> : null}
                  </div>
                </fieldset>
              </li>
            );
          })}
        </ol>

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-3">
            {current.levels.length < 3 ? (
              <button type="button" onClick={() => setDraft({ ...current, preset: 'custom', levels: [...current.levels, { name: `Level ${current.levels.length + 1}`, roles: ['payroll_finance'], minimumApprovals: 1 }] })} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                <Plus className="h-4 w-4" aria-hidden="true" /> Add level
              </button>
            ) : null}
            <label className="inline-flex min-h-11 items-center gap-2 text-sm text-zinc-200">
              <input type="checkbox" checked={current.requireSeparationOfDuties} onChange={(event) => setDraft({ ...current, preset: 'custom', requireSeparationOfDuties: event.target.checked })} className="h-4 w-4 accent-amber-500" />
              Separation of duties (the submitter cannot approve; nobody approves two levels)
            </label>
            <button type="submit" aria-disabled={!dirty || saving} className="ml-auto inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-not-allowed aria-disabled:opacity-60">
              {saving ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />} Save approval settings
            </button>
          </div>
        ) : null}
      </form>
    </section>
  );
}
