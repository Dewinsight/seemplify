'use client';

import { FormEvent, useId, useState } from 'react';
import { Check, CircleDot, Circle, RotateCcw, Undo2 } from '@/components/SeemplifyIcons';

import { fieldClass } from '@/components/payTemplates/draft';
import { PayRun } from '@/lib/payRuns';
import type { PayRunController } from './usePayRun';
import { BusyMark } from '@/components/BusyMark';

/**
 * Approval levels, the decision form and the run's history (spec 8). What a
 * person may do comes from the API (run.actions): the level's roles and
 * separation of duties are checked there, never guessed here.
 */

const ACTION_LABELS: Record<string, string> = {
  submitted: 'Submitted for approval',
  approved: 'Approved',
  rejected: 'Sent back',
  cancelled: 'Cancelled',
  retracted: 'Retracted',
  revised: 'Revised',
  finalized: 'Finalized',
  exported: 'Bank file made',
  paid: 'Marked paid',
};

function when(value: string | null | undefined) {
  if (!value) return '';
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function ApprovalPanel({ run, controller }: { run: PayRun; controller: PayRunController }) {
  const [comment, setComment] = useState('');
  const [missingComment, setMissingComment] = useState(false);
  const [retracting, setRetracting] = useState(false);
  // Review S2: once a bank file was made, retracting says it was not uploaded.
  const exports = run.bankExports || [];
  const [notUploaded, setNotUploaded] = useState(false);
  const [missingNotUploaded, setMissingNotUploaded] = useState(false);
  const commentId = useId();
  const { actions } = run;
  const deciding = actions.canApprove || actions.canReject;

  async function decide(kind: 'approve' | 'reject', event?: FormEvent) {
    event?.preventDefault();
    if (kind === 'reject' && !comment.trim()) {
      setMissingComment(true);
      document.getElementById(commentId)?.focus();
      return;
    }
    setMissingComment(false);
    const done = kind === 'approve' ? await controller.approve(comment.trim()) : await controller.reject(comment.trim());
    if (done) setComment('');
  }

  async function retract(event: FormEvent) {
    event.preventDefault();
    if (!comment.trim()) {
      setMissingComment(true);
      document.getElementById(commentId)?.focus();
      return;
    }
    if (exports.length > 0 && !notUploaded) {
      setMissingNotUploaded(true);
      document.getElementById(`${commentId}-not-uploaded`)?.focus();
      return;
    }
    if (await controller.retract(comment.trim(), exports.length > 0 && notUploaded)) { setComment(''); setRetracting(false); setNotUploaded(false); }
  }

  const levels = run.approval?.levels || [];

  return (
    <aside aria-labelledby="approval-title" className="space-y-5 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 sm:p-5">
      <div>
        <h2 id="approval-title" className="text-base font-semibold text-zinc-100">Approval</h2>
        {run.approval ? (
          <p className="mt-1 text-sm text-zinc-400">
            {run.approval.preset === 'hr_approves' ? 'HR approves' : run.approval.preset === 'hr_reviews_finance_approves' ? 'HR reviews, Finance approves' : 'Custom levels'}
            {run.approval.requireSeparationOfDuties ? '. The person who submits cannot approve, and nobody approves two levels.' : '.'}
          </p>
        ) : (
          <p className="mt-1 text-sm text-zinc-400">When HR submits the run, it follows your organization’s approval settings.</p>
        )}
      </div>

      {levels.length > 0 ? (
        <ol className="space-y-3" aria-label="Approval levels">
          {levels.map((level, index) => (
            <li key={`${level.name}-${index}`} className="flex gap-3">
              <span aria-hidden="true" className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                level.state === 'approved' ? 'border-emerald-500/60 text-emerald-300' : level.state === 'current' ? 'border-amber-400 text-amber-300' : 'border-zinc-700 text-zinc-400'
              }`}>
                {level.state === 'approved' ? <Check className="h-3.5 w-3.5" /> : level.state === 'current' ? <CircleDot className="h-3.5 w-3.5" /> : <Circle className="h-3 w-3" />}
              </span>
              <div className="min-w-0 text-sm">
                <p className="font-medium text-zinc-100">
                  {index + 1}. {level.name}
                  <span className="sr-only">: {level.state === 'approved' ? 'approved' : level.state === 'current' ? 'waiting now' : 'not reached yet'}</span>
                </p>
                <p className="text-xs text-zinc-400">
                  {level.roleLabels.join(' or ')}
                  {level.minimumApprovals > 1 ? ` · ${level.approvals.length} of ${level.minimumApprovals} approvals` : ''}
                </p>
                {level.approvals.map((approval) => (
                  <p key={`${approval.by}-${approval.at}`} className="mt-0.5 text-xs text-emerald-300">
                    {approval.name || 'Approved'} · {when(approval.at)}{approval.comment ? ` · “${approval.comment}”` : ''}
                  </p>
                ))}
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      {run.status === 'pending_approval' && !deciding && actions.approveBlockedReason ? (
        <p className="rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-300">{actions.approveBlockedReason}</p>
      ) : null}

      {deciding || (actions.canRetract && retracting) ? (
        <form onSubmit={(event) => (retracting ? retract(event) : decide('approve', event))} noValidate className="space-y-3">
          <div>
            <label htmlFor={commentId} className="text-sm font-medium text-zinc-200">
              Comment {retracting ? '(required)' : <span className="font-normal text-zinc-400">(required to send back)</span>}
            </label>
            <textarea
              id={commentId}
              value={comment}
              onChange={(event) => { setComment(event.target.value); if (event.target.value.trim()) setMissingComment(false); }}
              rows={3}
              maxLength={1000}
              aria-invalid={missingComment}
              aria-describedby={missingComment ? `${commentId}-error` : undefined}
              className={`${fieldClass} mt-1.5`}
            />
            {missingComment ? <p id={`${commentId}-error`} className="mt-1 text-sm text-red-300">{retracting ? 'Say why the run is retracted.' : 'Tell HR what needs to change before you send it back.'}</p> : null}
          </div>
          {retracting && exports.length > 0 ? (
            <div className="rounded-lg border border-amber-500/50 pt-tone-warning bg-amber-950/30 px-3 py-2.5 text-sm text-amber-100">
              <p>A bank file was made for this run ({exports.map((entry) => entry.exportId).join(', ')}). If it was uploaded to the bank, retracting and running again pays everyone twice.</p>
              <label className="mt-2 flex min-h-11 items-start gap-2.5">
                <input
                  id={`${commentId}-not-uploaded`} type="checkbox" checked={notUploaded}
                  onChange={(event) => { setNotUploaded(event.target.checked); if (event.target.checked) setMissingNotUploaded(false); }}
                  aria-invalid={missingNotUploaded} aria-describedby={missingNotUploaded ? `${commentId}-not-uploaded-error` : undefined}
                  className="mt-1 h-4 w-4 accent-amber-500"
                />
                <span>The bank file was not uploaded to the bank. This is recorded with the retraction.</span>
              </label>
              {missingNotUploaded ? <p id={`${commentId}-not-uploaded-error`} className="mt-1 font-medium text-red-300">Confirm the bank file was not uploaded, or keep the run.</p> : null}
            </div>
          ) : null}
          {retracting ? (
            <div className="flex flex-wrap gap-2">
              <button type="submit" aria-disabled={Boolean(controller.busy)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-red-500/60 px-4 text-sm font-semibold text-red-200 hover:bg-red-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
                {controller.busy === 'retract' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Undo2 className="h-4 w-4" aria-hidden="true" />} Retract run
              </button>
              <button type="button" onClick={() => { setRetracting(false); setMissingComment(false); setMissingNotUploaded(false); setNotUploaded(false); }} className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-zinc-300 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Keep it</button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {actions.canApprove ? (
                <button type="submit" aria-disabled={Boolean(controller.busy)} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress aria-disabled:opacity-80">
                  {controller.busy === 'approve' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                  Approve {levels[run.approval?.currentLevel ?? 0]?.name ? `“${levels[run.approval?.currentLevel ?? 0].name}”` : ''}
                </button>
              ) : null}
              {actions.canReject ? (
                <button type="button" onClick={() => void decide('reject')} aria-disabled={Boolean(controller.busy)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-red-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
                  {controller.busy === 'reject' ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />} Send back to HR
                </button>
              ) : null}
            </div>
          )}
        </form>
      ) : null}

      {actions.canRetract && !retracting ? (
        <div className="border-t border-zinc-800 pt-4">
          <p className="text-sm text-zinc-400">Found a mistake before paying? Retracting removes these payslips and frees the month. Corrections otherwise go in next month’s arrears or one-off deduction.</p>
          <button type="button" onClick={() => setRetracting(true)} className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-red-400 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <Undo2 className="h-4 w-4" aria-hidden="true" /> Retract this run
          </button>
        </div>
      ) : null}

      {run.history.length > 0 ? (
        <div className="border-t border-zinc-800 pt-4">
          <h3 className="text-sm font-semibold text-zinc-200">History</h3>
          <ol className="mt-2 space-y-2 text-sm">
            {[...run.history].reverse().map((entry, index) => (
              <li key={`${entry.action}-${entry.at}-${index}`} className="text-zinc-300">
                <span className={entry.action === 'rejected' ? 'font-medium text-red-300' : entry.action === 'approved' || entry.action === 'paid' ? 'font-medium text-emerald-300' : 'font-medium text-zinc-100'}>
                  {ACTION_LABELS[entry.action] || entry.action}
                </span>
                {entry.levelName ? ` at ${entry.levelName}` : ''}
                <span className="block text-xs text-zinc-400">{entry.name || entry.by} · {when(entry.at)}</span>
                {entry.comment ? <span className="mt-0.5 block whitespace-pre-wrap break-words text-xs text-zinc-300">“{entry.comment}”</span> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </aside>
  );
}
