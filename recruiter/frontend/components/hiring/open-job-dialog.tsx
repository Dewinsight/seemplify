"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Field, LoadingLine, Notice, selectClass } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getJobDraft, openJobFromRequest, type HiringError, type HiringRequest, type JobDraft } from "@/services/hiringService";

// The same choices as the job form.
const CHOICES = {
  level: ["Entry", "Mid", "Senior", "Lead", "Executive"],
  experience: ["0-1", "1-3", "3-5", "5-10", "10+"],
  education: ["High School", "Associate", "Bachelor", "Master", "PhD", "Professional Certificate"],
};
const PERIODS: Record<string, string> = { hourly: "an hour", monthly: "a month", annually: "a year" };

/** Asks only for what a job needs and the request did not cover. */
export function OpenJobDialog({ requestId, onClose, onOpened }: { requestId: string; onClose: () => void; onOpened: (request: HiringRequest) => void }) {
  const [draft, setDraft] = useState<JobDraft | null>(null);
  const [values, setValues] = useState({ location: "", level: "", experience: "", education: "", description: "", requirements: "", responsibilities: "" });
  const [remote, setRemote] = useState(false);
  const [includePay, setIncludePay] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    getJobDraft(requestId).then((next) => {
      setDraft(next);
      setValues((current) => ({ ...current, description: next.description, requirements: next.requirements, responsibilities: next.responsibilities }));
    }).catch((error) => setProblem(error.message));
  }, [requestId]);
  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => { setValues((current) => ({ ...current, [key]: event.target.value })); setErrors(({ [key]: _fixed, ...rest }) => rest); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      onOpened(await openJobFromRequest(requestId, { ...values, remote, includePay }));
    } catch (error) {
      setProblem((error as Error).message);
      setErrors((error as HiringError).fields || {});
      setBusy(false);
    }
  }
  const select = (key: keyof typeof CHOICES, label: string) => (
    <Field label={label} required error={errors[key]}>{(id) => (
      <select id={id} className={selectClass} value={values[key]} aria-invalid={Boolean(errors[key])} onChange={set(key)}><option value="">Choose one</option>{CHOICES[key].map((option) => <option key={option}>{option}</option>)}</select>
    )}</Field>
  );
  const long = (key: "description" | "requirements" | "responsibilities", label: string, help?: string) => (
    <Field className="sm:col-span-2" label={label} required help={help} error={errors[key]}>{(id) => <Textarea id={id} rows={4} maxLength={10000} value={values[key]} aria-invalid={Boolean(errors[key])} onChange={set(key)} />}</Field>
  );
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Open a job for this request?</DialogTitle>
          <DialogDescription>{draft ? `${draft.title} in ${draft.departmentName}. ` : ""}The job starts as a draft, so nobody outside sees it until you publish it.</DialogDescription>
        </DialogHeader>
        {!draft ? <div className="mt-4">{problem ? <Notice tone="danger">{problem}</Notice> : <LoadingLine>Preparing the job</LoadingLine>}</div> : (
          <form noValidate onSubmit={submit} className="mt-5 space-y-5">
            <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
              <Field label="Location" required error={errors.location}>{(id) => <Input id={id} maxLength={200} placeholder="Lagos" value={values.location} aria-invalid={Boolean(errors.location)} onChange={set("location")} />}</Field>
              {select("level", "Level")}
              {select("experience", "Years of experience")}
              {select("education", "Education")}
              {long("description", "Job description", "Applicants read this. The business justification is not copied here.")}
              {long("requirements", "Requirements")}
              {long("responsibilities", "Responsibilities")}
            </div>
            <div className="space-y-1">
              <label className="flex min-h-10 items-center gap-2 text-sm text-suite-ink"><input type="checkbox" className="h-4 w-4 accent-[var(--suite-accent)]" checked={remote} onChange={(event) => setRemote(event.target.checked)} />People can work remotely</label>
              {draft.salary && <label className="flex min-h-10 items-center gap-2 text-sm text-suite-ink"><input type="checkbox" className="h-4 w-4 accent-[var(--suite-accent)]" checked={includePay} onChange={(event) => setIncludePay(event.target.checked)} />Put the pay range on the job: {draft.salary.currency} {draft.salary.min.toLocaleString()} to {draft.salary.max.toLocaleString()} {PERIODS[draft.salary.period]}</label>}
            </div>
            {problem && <Notice tone="danger">{problem}</Notice>}
            <DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Not yet</Button><Button type="submit" busy={busy}>Open the job</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
