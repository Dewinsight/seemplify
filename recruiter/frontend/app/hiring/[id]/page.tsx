"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Paperclip } from "@/components/SeemplifyIcons";
import { OpenJobDialog } from "@/components/hiring/open-job-dialog";
import { Question, QuestionGrid, answerText, toAnswers, toInput } from "@/components/hiring/questions";
import { HiringRequestForm } from "@/components/hiring/request-form";
import { HiringStatus } from "@/components/hiring/status";
import { Facts, Field, LoadingLine, Notice, Section } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { formatDay } from "@/services/employeeTransitionService";
import {
  STATUS, decideHiringRequest, deleteHiringRequest, getHiringOptions, getHiringRequest, moveHiringRequest, openRequestFile, saveHrAnswers,
  type Answers, type FormSection, type HiringError, type HiringOptions, type HiringRequest,
} from "@/services/hiringService";

type Ask = "approve" | "return" | "reject" | "hold" | "resume" | "cancel" | "fill" | "delete";
const ASKS: Record<Ask, { title: string; text: string; action: string; stay: string; done: string; reason?: "required" | "optional"; danger?: boolean }> = {
  approve: { title: "Approve this request?", text: "It moves to the next approval, or to HR to open the job if yours is the last.", action: "Approve request", stay: "Not yet", done: "Approved", reason: "optional" },
  return: { title: "Send it back for changes?", text: "The person who asked can correct it and send it again. Approvals start over.", action: "Send back", stay: "Keep it", done: "Sent back", reason: "required" },
  reject: { title: "Reject this request?", text: "The person who asked sees your reason. A rejected request cannot be reopened.", action: "Reject request", stay: "Keep it open", done: "Rejected", reason: "required", danger: true },
  hold: { title: "Put this request on hold?", text: "Nothing happens to it until HR resumes it. The person who asked is told why.", action: "Put on hold", stay: "Leave it", done: "Put on hold", reason: "required" },
  resume: { title: "Resume this request?", text: "It carries on from where it stopped.", action: "Resume request", stay: "Leave it on hold", done: "Resumed", reason: "optional" },
  cancel: { title: "Cancel this request?", text: "It stays in the history but cannot be reopened. A job that is already open is not closed for you.", action: "Cancel request", stay: "Keep it", done: "Cancelled", reason: "required", danger: true },
  fill: { title: "Mark this need as filled?", text: "Do this when everyone has been hired. It closes the request.", action: "Mark as filled", stay: "Not yet", done: "Marked as filled", reason: "optional" },
  delete: { title: "Delete this draft?", text: "Your answers and files are removed. Nobody else has seen this draft.", action: "Delete draft", stay: "Keep draft", done: "Draft deleted", danger: true },
};
const HISTORY: Record<string, string> = {
  created: "Draft started", sent: "Sent for approval", sent_again: "Corrected and sent again", step_approved: "Approved", rejected: "Rejected", returned: "Sent back for changes",
  put_on_hold: "Put on hold", resumed: "Resumed", cancelled: "Cancelled", filled: "Marked as filled", job_created: "Job opened", hr_details_saved: "HR details updated",
};
const STEP: Record<string, string> = { waiting: "Not reached yet", pending: "Waiting for a decision", approved: "Approved", rejected: "Rejected", returned: "Sent back", skipped: "Skipped" };
const when = (value?: string) => (value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

export default function HiringRequestPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [request, setRequest] = useState<HiringRequest | null>(null);
  const [options, setOptions] = useState<HiringOptions | null>(null);
  const [loadError, setLoadError] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [openingJob, setOpeningJob] = useState(false);

  const load = useCallback(() => getHiringRequest(id).then(setRequest).catch((error) => setLoadError(error.message)), [id]);
  useEffect(() => { void load(); }, [load]);
  const needsOptions = Boolean(request?.can.edit || request?.can.editHr);
  useEffect(() => { if (needsOptions) getHiringOptions().then(setOptions).catch((error) => setLoadError(error.message)); }, [needsOptions]);

  async function answer() {
    if (!ask) return;
    setBusy(true);
    setProblem("");
    try {
      if (ask === "delete") {
        await deleteHiringRequest(id);
        router.push("/hiring");
      } else {
        setRequest(ask === "approve" || ask === "return" || ask === "reject" ? await decideHiringRequest(id, ask, notes) : await moveHiringRequest(id, ask, notes));
      }
      toast.success(ASKS[ask].done);
      setAsk(null);
      setNotes("");
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const openFile = async (fieldId: string, index: number) => {
    try {
      const url = URL.createObjectURL(await openRequestFile(id, fieldId, index));
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) { toast.error((error as Error).message); }
  };

  const back = <Button asChild variant="ghost" className="-ml-3 mb-2"><Link href="/hiring"><ArrowLeft />Hiring needs</Link></Button>;
  if (loadError) return <div className="mx-auto max-w-4xl px-4 py-6 lg:px-8">{back}<Notice tone="danger">{loadError}</Notice></div>;
  if (!request || (needsOptions && !options)) return <div className="mx-auto max-w-4xl px-4 py-6 lg:px-8">{back}<LoadingLine>Loading the request</LoadingLine></div>;

  const { can, job } = request;
  const lastReason = request.approvals.find((step) => ["rejected", "returned"].includes(step.status));
  const waiting = request.approvals.find((step) => step.status === "pending");
  const heldNote = ["on_hold", "cancelled"].includes(request.status) ? request.history.find((item) => item.action === (request.status === "on_hold" ? "put_on_hold" : "cancelled")) : null;
  const button = (name: Ask, label: string, variant: "default" | "outline" | "ghost" = "outline") => <Button key={name} variant={variant} onClick={() => { setProblem(""); setNotes(""); setAsk(name); }}>{label}</Button>;
  const requesterSections = request.form.sections.filter((section) => section.audience !== "hr");
  const hrSection = request.form.sections.filter((section) => section.audience === "hr");

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6 lg:px-8">
      <div>
        {back}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-semibold text-suite-ink">{request.title || "Untitled draft"}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-suite-muted">
              <HiringStatus status={request.status} />
              <span>{[request.reference, request.departmentName].filter(Boolean).join(", ")}</span>
              {request.submittedAt && <span>Requested by {request.requester.name} on {formatDay(request.submittedAt)}</span>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {can.remove && button("delete", "Delete draft")}
            {can.cancel && button("cancel", "Cancel request", "ghost")}
            {can.hold && !can.decide && button("hold", "Put on hold")}
            {can.resume && button("resume", "Resume request", "default")}
            {can.decide && <>{button("reject", "Reject")}{button("return", "Send back")}{button("approve", "Approve request", "default")}</>}
            {can.fill && request.status === "job_open" && button("fill", "Mark as filled", job && job.hired >= job.openings ? "default" : "outline")}
            {can.createJob && <Button onClick={() => setOpeningJob(true)}>Open a job</Button>}
          </div>
        </div>
      </div>

      {request.formUpdated && can.edit && <Notice tone="warning">HR changed this form after you started. Answers that still fit are kept. Check the rest before you send it.</Notice>}
      {request.status === "changes_requested" && lastReason && <Notice tone="warning">{lastReason.decidedByName} asked for changes: {lastReason.notes}</Notice>}
      {request.status === "rejected" && lastReason && <Notice tone="danger">Rejected by {lastReason.decidedByName} on {when(lastReason.decidedAt)}: {lastReason.notes}</Notice>}
      {heldNote && <Notice>{STATUS[request.status].label} by {heldNote.actorName} on {when(heldNote.at)}: {heldNote.notes}</Notice>}
      {can.decideOwn && <Notice tone="warning">This is your own request. You can decide it because nobody else in your company reviews hiring requests. The history will say so.</Notice>}
      {request.status === "in_review" && !can.decide && waiting && <Notice>Waiting for {waiting.people.length ? waiting.people.join(" or ") : "HR"} to decide.</Notice>}
      {request.status === "approved" && !can.createJob && <Notice tone="positive">Approved. HR opens the job next.</Notice>}
      {request.status === "approved" && can.createJob && <Notice tone="positive">Approved. Open a job to start recruiting. The answers below are carried over.</Notice>}

      {job && (
        <Section title="Recruitment" action={can.openJob && <Button asChild variant="outline"><Link href={`/jobs/${job.id}`}>Open the job</Link></Button>}>
          <Facts items={[["Job", job.title], ["Job status", job.status.charAt(0).toUpperCase() + job.status.slice(1)], ["Applicants", String(job.applicants)], ["Hired", `${job.hired} of ${job.openings}`]]} />
          {request.status === "job_open" && job.hired >= job.openings && <p className="mt-4 text-sm text-suite-muted">Everyone has been hired. {can.fill ? "Mark the need as filled to close it." : "HR can now close this request."}</p>}
        </Section>
      )}

      {can.edit && options ? (
        <HiringRequestForm key={request.form.version} form={request.form} options={options} request={request} onSaved={setRequest} onCancel={() => router.push("/hiring")} />
      ) : (
        <>
          {requesterSections.map((section) => <AnswerSection key={section.id} section={section} request={request} answers={request.answers} onOpenFile={openFile} />)}
        </>
      )}

      {request.approvals.length > 0 && (
        <Section title="Approvals">
          <ol className="divide-y divide-suite-line">
            {request.approvals.map((step) => (
              <li key={step.stepId} className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
                  <span className="font-medium text-suite-ink">{step.name}</span>
                  <span className="text-suite-muted">{step.decidedAt ? `${STEP[step.status]} by ${step.decidedByName}, ${when(step.decidedAt)}` : STEP[step.status]}</span>
                </div>
                <p className="mt-0.5 text-sm text-suite-muted">
                  {step.decidedAt ? step.notes : [step.people.join(" or ") || (step.approver === "reviewers" ? "Anyone in HR who reviews hiring requests" : ""), step.notes].filter(Boolean).join(". ")}
                  {step.ownRequest && " Decided by the person who asked, as the only reviewer."}
                </p>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {hrSection.map((section) => (can.editHr && options
        ? <HrSection key={section.id} section={section} request={request} options={options} onSaved={setRequest} />
        : <AnswerSection key={section.id} section={section} request={request} answers={request.hrAnswers || {}} onOpenFile={openFile} />))}

      <Section title="History">
        <ul className="space-y-3 text-sm">
          {request.history.map((item, index) => (
            <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <span className="min-w-0 text-suite-ink">{HISTORY[item.action] || item.action}{item.detail && <span className="text-suite-muted"> ({item.detail})</span>}{item.notes && <span className="block text-suite-muted">{item.notes}</span>}</span>
              <span className="text-xs text-suite-muted">{item.actorName}, {when(item.at)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-suite-muted">Filled in on version {request.form.version} of the form.</p>
      </Section>

      <Dialog open={Boolean(ask)} onOpenChange={(open) => { if (!open && !busy) setAsk(null); }}>
        {ask && (
          <DialogContent>
            <DialogHeader><DialogTitle>{ASKS[ask].title}</DialogTitle><DialogDescription>{ASKS[ask].text}</DialogDescription></DialogHeader>
            {ASKS[ask].reason && <Field className="my-4" label={ASKS[ask].reason === "required" ? "Reason" : "Note"} required={ASKS[ask].reason === "required"}>{(field) => <Textarea id={field} rows={3} maxLength={2000} value={notes} onChange={(event) => setNotes(event.target.value)} />}</Field>}
            {problem && <div className="my-4"><Notice tone="danger">{problem}</Notice></div>}
            <DialogFooter className="mt-4 gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setAsk(null)}>{ASKS[ask].stay}</Button>
              <Button variant={ASKS[ask].danger ? "destructive" : "default"} busy={busy} disabled={ASKS[ask].reason === "required" && !notes.trim()} onClick={answer}>{ASKS[ask].action}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      {openingJob && <OpenJobDialog requestId={id} onClose={() => setOpeningJob(false)} onOpened={(next) => { setRequest(next); setOpeningJob(false); toast.success("Job opened as a draft"); }} />}
    </div>
  );
}

function AnswerSection({ section, request, answers, onOpenFile }: { section: FormSection; request: HiringRequest; answers: Answers; onOpenFile: (fieldId: string, index: number) => void }) {
  return (
    <Section title={section.title} description={section.audience === "hr" ? section.description : undefined}>
      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {section.fields.map((field) => {
          const files = request.files[field.id] || [];
          return (
            <div key={field.id} className={`min-w-0 ${field.type === "long_text" ? "sm:col-span-2" : ""}`}>
              <dt className="text-xs text-suite-muted">{field.label}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm text-suite-ink">
                {field.type === "file" && files.length
                  ? files.map((file) => <Button key={file.index} type="button" variant="outline" size="sm" className="mr-2 mt-1 max-w-full" onClick={() => onOpenFile(field.id, file.index)}><Paperclip /><span className="truncate">{file.originalName}</span></Button>)
                  : answerText(field, answers[field.id]) || <span className="text-suite-muted">Not given</span>}
              </dd>
            </div>
          );
        })}
      </dl>
    </Section>
  );
}

function HrSection({ section, request, options, onSaved }: { section: FormSection; request: HiringRequest; options: HiringOptions; onSaved: (request: HiringRequest) => void }) {
  const [input, setInput] = useState<Answers>(() => toInput([section], request.hrAnswers || {}));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setProblem("");
    try {
      const others = request.form.sections.filter((item) => item.audience === "hr" && item.id !== section.id);
      onSaved(await saveHrAnswers(request.id, { ...toAnswers(others, toInput(others, request.hrAnswers || {})), ...toAnswers([section], input) }));
      setErrors({});
      toast.success("HR details saved");
    } catch (error) {
      setProblem((error as Error).message);
      setErrors((error as HiringError).fields || {});
    } finally { setBusy(false); }
  }
  return (
    <Section title={section.title} description={section.description} action={<Button type="button" variant="outline" busy={busy} onClick={save}>Save HR details</Button>}>
      {problem && <div className="mb-4"><Notice tone="danger">{problem}</Notice></div>}
      <QuestionGrid fields={section.fields}>{(field) => <Question field={field} value={input[field.id]} options={options} error={errors[field.id]} onChange={(value) => setInput((current) => ({ ...current, [field.id]: value }))} />}</QuestionGrid>
    </Section>
  );
}
