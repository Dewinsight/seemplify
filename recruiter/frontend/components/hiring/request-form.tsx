"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Notice, Section } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import {
  addRequestFile, removeRequestFile, saveHiringRequest, submitHiringRequest,
  type Answer, type Answers, type FormSection, type HiringError, type HiringOptions, type HiringRequest,
} from "@/services/hiringService";
import { Question, QuestionGrid, toAnswers, toInput } from "./questions";

/** Fills in a request to hire: a new one, a draft, or one that came back for changes. */
export function HiringRequestForm({ form, options, request: opened, onSaved, onCancel }: {
  form: { version: number; sections: FormSection[] }; options: HiringOptions; request?: HiringRequest; onSaved?: (request: HiringRequest) => void; onCancel: () => void;
}) {
  const router = useRouter();
  const [request, setRequest] = useState(opened);
  const [input, setInput] = useState<Answers>(() => (opened ? toInput(form.sections, opened.answers)
    : { ...(options.me?.departmentId && options.departments.some((item) => item.id === options.me?.departmentId) ? { department: options.me.departmentId } : {}), ...(options.me ? { reports_to: options.me.id } : {}) }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState("");
  const edited = useRef(false);
  const root = useRef<HTMLFormElement>(null);
  const returned = request?.status === "changes_requested";

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (edited.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  function change(id: string, value: Answer) {
    edited.current = true;
    setInput((current) => ({ ...current, [id]: value }));
    setErrors(({ [id]: _fixed, ...rest }) => rest);
  }
  async function save() {
    const saved = await saveHiringRequest(request?.id || null, toAnswers(form.sections, input), form.version);
    edited.current = false;
    setRequest(saved);
    // Reloading the page now opens this draft instead of an empty form.
    if (!request) window.history.replaceState(null, "", `/hiring/${saved.id}`);
    return saved;
  }
  async function run(name: string, action: () => Promise<void>) {
    setBusy(name);
    setProblem("");
    setErrors({});
    try {
      await action();
    } catch (failure) {
      const { message, fields } = failure as HiringError;
      setProblem(message);
      setErrors(fields || {});
      const first = form.sections.flatMap((section) => section.fields).find((field) => fields?.[field.id]);
      const target = first && root.current?.querySelector<HTMLElement>(`[data-question="${first.id}"]`);
      if (target) { target.scrollIntoView({ block: "center" }); target.querySelector<HTMLElement>("input:not([type=file]), textarea, select, button")?.focus({ preventScroll: true }); }
    } finally {
      setBusy("");
    }
  }
  const saveDraft = () => run("save", async () => { const saved = await save(); toast.success("Draft saved"); onSaved?.(saved); });
  const send = () => run("send", async () => {
    const saved = await save();
    const sent = await submitHiringRequest(saved.id, form.version);
    toast.success(`${sent.reference} sent for approval`);
    if (onSaved) onSaved(sent); else router.push(`/hiring/${sent.id}`);
  });
  const files = (fieldId: string, action: (id: string) => Promise<HiringRequest>) => run(fieldId, async () => setRequest(await action((request || await save()).id)));

  return (
    <form ref={root} noValidate className="space-y-6" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      {form.sections.filter((section) => section.audience !== "hr").map((section) => (
        <Section key={section.id} title={section.title} description={section.description}>
          <QuestionGrid fields={section.fields}>{(field) => (
            <Question field={field} value={input[field.id]} options={options} error={errors[field.id]} disabled={busy === "send"} onChange={(value) => change(field.id, value)}
              files={request?.files[field.id]} fileBusy={busy === field.id}
              onAddFile={(file) => files(field.id, (id) => addRequestFile(id, field.id, file))} onRemoveFile={(index) => files(field.id, (id) => removeRequestFile(id, field.id, index))} />
          )}</QuestionGrid>
        </Section>
      ))}
      {problem && <Notice tone="danger">{problem}</Notice>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="ghost" onClick={onCancel}>Back to hiring needs</Button>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" busy={busy === "save"} disabled={Boolean(busy)} onClick={saveDraft}>{returned ? "Save for later" : "Save draft"}</Button>
          <Button type="submit" busy={busy === "send"} disabled={Boolean(busy)}>{returned ? "Send again" : "Send for approval"}</Button>
        </div>
      </div>
    </form>
  );
}
