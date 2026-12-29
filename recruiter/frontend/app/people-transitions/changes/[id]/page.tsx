"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight } from "@/components/SeemplifyIcons";
import { OnboardingStatusBadge } from "@/components/onboarding/status-badge";
import { AssetEditor, Facts, Field, LoadingLine, Notice, Section } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  EXIT_TYPE_LABELS, PROCESS_LABELS, cancelEmployeeChange, decideEmployeeChange, formatDay, formatMoney, getEmployeeChange,
  retryEmployeeChange, updateEmployeeAssets, type EmployeeChange, type TransitionAsset,
} from "@/services/employeeTransitionService";
import { updatePeopleTransitionWorkflowItem } from "@/services/onboardingService";

type Question = "approve" | "reject" | "cancel";
type Outcome = Promise<{ data: EmployeeChange; warning?: string }>;

const sentence = (value: string) => {
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const when = (value?: string) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

/** Payroll decides on pay separately, so say where the salary has got to. */
function payrollProgress({ pay, status, positionChange }: EmployeeChange) {
  if (!pay || pay.status === "cancelled" || status === "cancelled") return "Not sent";
  if (status === "rejected") return "Not sent, because the promotion was rejected";
  if (pay.status === "failed") return "Not received yet";
  if (pay.status === "pending") return "Sent when the promotion is approved";
  if (!pay.inPayroll) return "Sent. Its progress cannot be read right now";
  return {
    pending: "Waiting for approval in Payroll",
    approved: pay.inPayroll.problem || `Approved. Pay changes on ${formatDay(positionChange?.effectiveAt)}`,
    processed: "In their pay",
    rejected: "Rejected in Payroll. The salary stays as it was",
    cancelled: "Cancelled",
  }[pay.inPayroll.status] || "Sent";
}

export default function EmployeeChangePage() {
  const { id } = useParams<{ id: string }>();
  const [change, setChange] = useState<EmployeeChange | null>(null);
  const [assets, setAssets] = useState<TransitionAsset[]>([]);
  const [assetsEdited, setAssetsEdited] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState("");
  const [question, setQuestion] = useState<Question | null>(null);
  const [notes, setNotes] = useState("");

  const show = useCallback((next: EmployeeChange) => {
    setChange(next);
    setAssets((next.assets || []).map(({ name, reference, status, notes: note }) => ({ name, reference, status, notes: note })));
    setAssetsEdited(false);
  }, []);
  const load = useCallback(() => getEmployeeChange(id).then(show).catch((error) => setLoadError(error.message)), [id, show]);
  useEffect(() => { load(); }, [load]);

  async function run(name: string, action: () => Outcome, done: string) {
    setBusy(name);
    setActionError("");
    try {
      const { data, warning } = await action();
      show(data);
      setQuestion(null);
      setNotes("");
      if (warning) setActionError(warning);
      else toast.success(done);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function finishTask(itemId: string) {
    setBusy(itemId);
    setActionError("");
    try {
      await updatePeopleTransitionWorkflowItem(id, itemId, { status: "completed" });
      await load();
      toast.success("Task marked as done");
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (loadError) return <div className="mx-auto max-w-5xl px-4 py-8"><Notice tone="danger">{loadError}</Notice></div>;
  if (!change) return <div className="mx-auto max-w-5xl px-4 py-8"><LoadingLine>Loading the request</LoadingLine></div>;

  const label = PROCESS_LABELS[change.processType];
  const leaving = Boolean(change.exitDetails) && ["exit", "retirement"].includes(change.processType);
  // Left out by the server for someone who only has a task here.
  const fullDetails = Boolean(change.decision);
  const { current, proposed } = change.positionChange || {};
  const payNotSent = change.pay?.status === "failed" && change.status === "in_progress";
  const failed = change.identityAction?.status === "failed" && change.decision?.status === "approved";
  const planned = change.identityAction?.status === "pending" && change.decision?.status === "approved";
  const canEditAssets = Boolean(change.can?.manage) && ["awaiting_approval", "in_progress"].includes(change.status);
  const questions: Record<Question, { title: string; text: string; action: string; stay: string }> = {
    approve: {
      title: `Approve ${change.subject.name}'s ${label.toLowerCase()}?`,
      text: leaving
        ? `Their Seemplify access ends after ${formatDay(change.exitDetails?.finalWorkingDay)}. Handover, property, access and final pay tasks are created now.`
        : `Their employee record changes on ${formatDay(change.positionChange?.effectiveAt)}. The current position stays in their history.`,
      action: `Approve ${label.toLowerCase()}`, stay: "Not yet",
    },
    reject: { title: `Reject this ${label.toLowerCase()}?`, text: "The person who asked will see your reason. Nothing changes on the employee record.", action: "Reject request", stay: "Keep it open" },
    cancel: { title: `Cancel this ${label.toLowerCase()}?`, text: "The employee record stays as it is now. The request is kept in the history.", action: `Cancel ${label.toLowerCase()}`, stay: "Keep it" },
  };
  const asked = question && questions[question];
  const answer = () => question && run(question, () => (question === "cancel" ? cancelEmployeeChange(id, notes) : decideEmployeeChange(id, question, notes)), {
    approve: `${label} approved`, reject: `${label} rejected`, cancel: `${label} cancelled`,
  }[question]);

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 lg:px-8">
      <div>
        <Button asChild variant="ghost" className="-ml-3"><Link href="/people-transitions"><ArrowLeft />People transitions</Link></Button>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-suite-ink">{change.subject.name}: {label.toLowerCase()}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-suite-muted">
              <OnboardingStatusBadge status={change.status} />
              <span>Requested by {change.requestedByName || "someone who has left"} on {when(change.createdAt)}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {change.can?.cancel && <Button variant="outline" onClick={() => setQuestion("cancel")}>Cancel {label.toLowerCase()}</Button>}
            {change.can?.decide && <><Button variant="outline" onClick={() => setQuestion("reject")}>Reject</Button><Button onClick={() => setQuestion("approve")}>Approve {label.toLowerCase()}</Button></>}
          </div>
        </div>
      </div>

      {actionError && !question && <Notice tone="danger">{actionError}</Notice>}
      {change.status === "awaiting_approval" && !change.can?.decide && <Notice>Waiting for someone in HR to decide. Nothing has changed yet.</Notice>}
      {change.decision?.status === "rejected" && <Notice tone="danger">Rejected by {change.decidedByName || "HR"} on {when(change.decision.decidedAt)}: {change.decision.notes}</Notice>}
      {change.decision?.status === "approved" && change.status !== "cancelled" && !failed && (
        <Notice tone="positive">
          Approved by {change.decidedByName || "HR"} on {when(change.decision.decidedAt)}{change.decision.soleApprover ? ", who also made the request as the only person in HR" : ""}.{" "}
          {planned
            ? leaving ? `Access ends after ${formatDay(change.exitDetails?.finalWorkingDay)}.` : `The record changes on ${formatDay(change.positionChange?.effectiveAt)}.`
            : change.identityAction?.status === "completed" ? "The employee record has been updated." : ""}
        </Notice>
      )}
      {failed && (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>Approved, but the employee record was not updated. {change.can?.manage ? change.identityAction?.lastError : "HR can try again."}</span>
            {change.can?.manage && <Button size="sm" variant="outline" busy={busy === "retry"} onClick={() => run("retry", () => retryEmployeeChange(id), "Employee record updated")}>Try again</Button>}
          </div>
        </Notice>
      )}

      {payNotSent && !failed && (
        <Notice tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>The new salary has not reached Payroll. {change.can?.manage ? change.pay?.lastError : "HR can try again."}</span>
            {change.can?.manage && <Button size="sm" variant="outline" busy={busy === "retry"} onClick={() => run("retry", () => retryEmployeeChange(id), "Salary sent to Payroll")}>Try again</Button>}
          </div>
        </Notice>
      )}

      <Section title="Employee" description="As recorded when the request was made.">
        <Facts items={[
          ["Name", change.subject.name], ["Employee ID", change.subject.employeeId], ["Email", change.subject.email],
          ["Department", change.subject.snapshot?.departmentName], ["Job title", change.subject.snapshot?.designation], ["Line manager", change.subject.snapshot?.managerName],
        ]} />
      </Section>

      {leaving && change.exitDetails && !fullDetails && <Notice>Their final working day is {formatDay(change.exitDetails.finalWorkingDay)}. You see this because a task here is yours.</Notice>}
      {leaving && change.exitDetails && fullDetails && (
        <Section title={change.processType === "exit" ? "Leaving details" : "Retirement details"}>
          <Facts items={[
            ...(change.processType === "exit" ? [["Why they are leaving", EXIT_TYPE_LABELS[change.exitDetails.exitType || "other"]] as [string, string]] : []),
            [change.processType === "exit" ? "Final working day" : "Retirement date", formatDay(change.exitDetails.finalWorkingDay)],
            ["Forwarding email", change.exitDetails.forwardingEmail], ["Forwarding phone", change.exitDetails.forwardingPhone],
            ["Forwarding address", change.exitDetails.forwardingAddress], ["Reason or background", change.exitDetails.reason],
          ]} />
        </Section>
      )}

      {!leaving && change.positionChange && (
        <Section title="Position" description={`Takes effect on ${formatDay(change.positionChange.effectiveAt)}.`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead><tr className="border-b border-suite-line text-[0.8125rem] text-suite-muted"><th className="py-2 pr-4 font-medium"><span className="sr-only">Detail</span></th><th className="py-2 pr-4 font-medium">{change.identityAction?.status === "completed" ? "Before" : "Now"}</th><th className="py-2 font-medium">{change.identityAction?.status === "completed" ? "After" : "Proposed"}</th></tr></thead>
              <tbody className="divide-y divide-suite-line">
                {([["Job title", "designation"], ["Team", "teamName"], ["Department", "departmentName"], ["Line manager", "managerName"]] as const).map(([name, key]) => {
                  const changed = (current?.[key] || "") !== (proposed?.[key] || "");
                  return (
                    <tr key={key}>
                      <th scope="row" className="py-3 pr-4 font-normal text-suite-muted">{name}</th>
                      <td className="py-3 pr-4">{current?.[key] || "Not recorded"}</td>
                      <td className={`py-3 ${changed ? "font-semibold" : "text-suite-muted"}`}>{changed ? <span className="inline-flex items-center gap-2"><ArrowRight className="h-4 w-4" />{proposed?.[key] || "None"}</span> : "No change"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {change.positionChange.reason && <p className="mt-4 max-w-prose text-sm text-suite-ink"><span className="text-suite-muted">Reason: </span>{change.positionChange.reason}</p>}
        </Section>
      )}

      {change.pay && (
        <Section title="Salary" description={change.pay.hidden ? undefined : "Visible only to people with pay access."}>
          {change.pay.hidden ? <p className="text-sm text-suite-muted">This promotion includes a salary change. The amounts are visible to people with pay access.</p> : (
            <Facts items={[
              ["Monthly basic salary when requested", formatMoney(change.pay.current, change.pay.currency)],
              ["Proposed monthly basic salary", formatMoney(change.pay.proposed, change.pay.currency)],
              ["In Payroll", payrollProgress(change)],
            ]} />
          )}
        </Section>
      )}

      {change.notes && <Section title="Note for the approver"><p className="max-w-prose whitespace-pre-wrap text-sm">{change.notes}</p></Section>}

      {leaving && fullDetails && (
        <Section
          title="Company property"
          description={canEditAssets ? "The process stays open until every item is returned or written off." : undefined}
          action={canEditAssets && assetsEdited && <Button busy={busy === "assets"} onClick={() => run("assets", () => updateEmployeeAssets(id, assets.filter((asset) => asset.name.trim())), "Property saved")}>Save property</Button>}
        >
          <AssetEditor assets={assets} disabled={!canEditAssets} onChange={(next) => { setAssets(next); setAssetsEdited(true); }} />
        </Section>
      )}

      {Boolean(change.workflowItems?.length) && (
        <Section title="Tasks">
          <ul className="-my-3 divide-y divide-suite-line">
            {change.workflowItems?.map((item) => {
              const isAssets = item.metadata?.handoffTarget === "asset_return";
              const open = !["completed", "skipped"].includes(item.status);
              return (
                <li key={item._id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{item.title}</p>
                    <p className="text-xs text-suite-muted">{[item.description, item.dueAt && `Due ${formatDay(item.dueAt)}`, item.ownerName && `For ${item.ownerName}`].filter(Boolean).join(" ")}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <OnboardingStatusBadge status={item.status} />
                    {open && !isAssets && (change.can?.manage || item.mine) && change.status === "in_progress" && <Button size="sm" variant="outline" busy={busy === item._id} onClick={() => finishTask(item._id)}>Mark as done</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>
      )}

      {Boolean(change.events?.length) && (
        <Section title="History">
          <ol className="space-y-3">
            {change.events?.map((event) => <li key={event._id} className="flex flex-wrap justify-between gap-2 text-sm"><span>{sentence(event.action)}</span><span className="text-xs text-suite-muted">{event.actorName || event.actorEmail || "Seemplify"}, {when(event.createdAt)}</span></li>)}
          </ol>
        </Section>
      )}

      <Dialog open={Boolean(question)} onOpenChange={(open) => { if (!open && !busy) { setQuestion(null); setNotes(""); setActionError(""); } }}>
        {asked && (
          <DialogContent className="people-transitions-theme">
            <DialogHeader><DialogTitle>{asked.title}</DialogTitle><DialogDescription>{asked.text}</DialogDescription></DialogHeader>
            <Field label={question === "approve" ? "Note" : "Reason"} required={question === "reject"}>{(fieldId) => <Textarea id={fieldId} rows={3} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} />}</Field>
            {actionError && <Notice tone="danger">{actionError}</Notice>}
            <DialogFooter>
              <Button variant="outline" disabled={Boolean(busy)} onClick={() => { setQuestion(null); setNotes(""); setActionError(""); }}>{asked.stay}</Button>
              <Button variant={question === "approve" ? "default" : "destructive"} busy={busy === question} disabled={question === "reject" && !notes.trim()} onClick={answer}>{asked.action}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
