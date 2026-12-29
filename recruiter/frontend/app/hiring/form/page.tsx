"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowLeft } from "@/components/SeemplifyIcons";
import { ApprovalEditor, QuestionsEditor } from "@/components/hiring/form-editor";
import { Question, QuestionGrid } from "@/components/hiring/questions";
import { Field, LoadingLine, Notice, Section } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { formatDay } from "@/services/employeeTransitionService";
import {
  discardFormDraft, getFormSettings, getFormVersion, getHiringOptions, publishForm, restoreDefaultForm, saveFormDraft,
  type Answers, type FormDefinition, type FormSettings, type HiringOptions,
} from "@/services/hiringService";

const TABS = [["questions", "Questions"], ["approvals", "Approvals"], ["preview", "Preview"], ["history", "Versions and history"]] as const;
const EVENTS: Record<string, string> = { draft_saved: "Draft saved", draft_discarded: "Draft discarded", default_restored: "Draft reset to the default form", published: "Published" };
const definitionOf = ({ sections, approvalSteps }: FormDefinition): FormDefinition => ({ sections, approvalSteps });
type Ask = "publish" | "default" | "discard";

export default function HiringFormPage() {
  const [settings, setSettings] = useState<FormSettings | null>(null);
  const [options, setOptions] = useState<HiringOptions | null>(null);
  const [form, setForm] = useState<FormDefinition | null>(null);
  const [edited, setEdited] = useState(false);
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("questions");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [loadError, setLoadError] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [note, setNote] = useState("");
  const [trial, setTrial] = useState<Answers>({});
  const unsaved = useRef(false);
  unsaved.current = edited;

  const load = useCallback(async () => {
    const next = await getFormSettings();
    setSettings(next);
    setForm(definitionOf(next.draft || next.published));
    setEdited(false);
  }, []);
  useEffect(() => {
    Promise.all([load(), getHiringOptions().then(setOptions)]).catch((error) => setLoadError(error.message));
    const warn = (event: BeforeUnloadEvent) => { if (unsaved.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [load]);

  const change = (next: FormDefinition) => { setForm(next); setEdited(true); };
  async function run(name: string, action: () => Promise<unknown>, done: string) {
    setBusy(name);
    setProblem("");
    try {
      await action();
      await load();
      setAsk(null);
      setNote("");
      toast.success(done);
    } catch (error) { setProblem((error as Error).message); } finally { setBusy(""); }
  }

  const page = "mx-auto max-w-5xl px-4 py-6 lg:px-8";
  const back = <Button asChild variant="ghost" className="-ml-3 mb-2"><Link href="/hiring"><ArrowLeft />Hiring needs</Link></Button>;
  if (loadError) return <div className={page}>{back}<Notice tone="danger">{loadError}</Notice></div>;
  if (!settings || !form || !options) return <div className={page}>{back}<LoadingLine>Loading the form</LoadingLine></div>;

  const { draft, published } = settings;
  const save = () => saveFormDraft(form, draft?.revision);
  const publish = () => run("publish", async () => {
    const ready = edited || !draft ? await save() : draft;
    // If publishing is refused, the draft just saved is still the one to edit.
    setSettings({ ...settings, draft: ready });
    setEdited(false);
    await publishForm(ready.revision, note);
  }, "The new form is live");
  const asks: Record<Ask, { title: string; text: string; action: string; stay: string; go: () => void }> = {
    publish: { title: "Publish this form?", text: "New requests use it from now on. Requests already sent keep the version they were filled in on.", action: "Publish form", stay: "Not yet", go: publish },
    default: { title: "Go back to the default form?", text: "Your draft is replaced by Seemplify's default form. Nothing changes for others until you publish it.", action: "Use the default form", stay: "Keep my draft", go: () => run("default", () => restoreDefaultForm(draft?.revision), "Draft reset to the default form") },
    discard: { title: "Discard this draft?", text: `Your unpublished changes are removed. Version ${published.version} stays live.`, action: "Discard draft", stay: "Keep my draft", go: () => (draft ? run("discard", discardFormDraft, "Draft discarded") : run("discard", async () => {}, "Changes discarded")) },
  };

  return (
    <div className={page}>
      {back}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-suite-ink">Hiring request form</h1>
          <p className="mt-1 text-sm text-suite-muted">
            Version {published.version} is live.{" "}
            {edited ? "You have changes that are not saved." : draft ? `Draft last saved by ${draft.updatedBy || "someone"} on ${formatDay(draft.updatedAt)}. It is not live yet.` : "Your changes stay in a draft until you publish."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(draft || edited) && <Button variant="ghost" onClick={() => { setProblem(""); setAsk("discard"); }}>Discard draft</Button>}
          <Button variant="outline" busy={busy === "save"} disabled={!edited || Boolean(busy)} onClick={() => run("save", save, "Draft saved")}>Save draft</Button>
          <Button disabled={(!edited && !draft) || Boolean(busy)} onClick={() => { setProblem(""); setAsk("publish"); }}>Publish</Button>
        </div>
      </div>
      {problem && !ask && <div className="mb-4"><Notice tone="danger">{problem}</Notice></div>}

      <div role="tablist" aria-label="Parts of the form" className="mb-6 flex flex-wrap gap-1 border-b border-suite-line">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`-mb-px min-h-10 border-b-2 px-3 text-sm font-medium ${tab === key ? "border-[var(--suite-accent)] text-suite-ink" : "border-transparent text-suite-muted hover:text-suite-ink"}`}>{label}</button>
        ))}
      </div>

      {tab === "questions" && (
        <>
          <QuestionsEditor sections={form.sections} published={settings.usedFieldIds} onChange={(sections) => change({ ...form, sections })} />
          <Button className="mt-6" variant="ghost" onClick={() => { setProblem(""); setAsk("default"); }}>Go back to the default form</Button>
        </>
      )}
      {tab === "approvals" && <ApprovalEditor steps={form.approvalSteps} employees={options.employees} onChange={(approvalSteps) => change({ ...form, approvalSteps })} />}
      {tab === "preview" && (
        <div className="space-y-6">
          <Notice>This is what people will see. Try it out: nothing here is saved or sent.</Notice>
          {form.sections.map((section) => (
            <Section key={section.id} title={section.title || "Untitled section"} description={section.audience === "hr" ? `Only HR sees this part. ${section.description || ""}` : section.description}>
              <QuestionGrid fields={section.fields}>{(field) => <Question field={field} options={options} value={trial[field.id]} onChange={(value) => setTrial((current) => ({ ...current, [field.id]: value }))} />}</QuestionGrid>
            </Section>
          ))}
        </div>
      )}
      {tab === "history" && (
        <div className="space-y-6">
          <Section title="Published versions" description="Requests are always shown on the version they were filled in on.">
            <ul className="divide-y divide-suite-line">
              {settings.versions.map((item) => (
                <li key={item.version} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 text-sm"><span className="font-medium text-suite-ink">Version {item.version}{item.current && " (live)"}</span><span className="block text-suite-muted">{item.publishedBy}, {formatDay(item.publishedAt)}{item.note && `. ${item.note}`}</span></div>
                  <Button size="sm" variant="outline" busy={busy === `v${item.version}`} onClick={async () => {
                    setBusy(`v${item.version}`);
                    try { change(definitionOf(await getFormVersion(item.version))); setTab("questions"); toast.success(`Version ${item.version} copied into your draft`); } catch (error) { setProblem((error as Error).message); } finally { setBusy(""); }
                  }}>Copy into my draft</Button>
                </li>
              ))}
            </ul>
          </Section>
          <Section title="Changes">
            {settings.events.length === 0 ? <p className="text-sm text-suite-muted">Nobody has changed the form yet.</p> : (
              <ul className="space-y-4 text-sm">
                {settings.events.map((event, index) => (
                  <li key={index}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4"><span className="font-medium text-suite-ink">{EVENTS[event.action]}{event.version ? ` version ${event.version}` : ""}</span><span className="text-xs text-suite-muted">{event.actorName}, {new Date(event.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</span></div>
                    {event.note && <p className="text-suite-muted">{event.note}</p>}
                    {event.changes.length > 0 && <ul className="mt-1 list-disc pl-5 text-suite-muted">{event.changes.map((line) => <li key={line}>{line}</li>)}</ul>}
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}

      <Dialog open={Boolean(ask)} onOpenChange={(open) => { if (!open && !busy) setAsk(null); }}>
        {ask && (
          <DialogContent>
            <DialogHeader><DialogTitle>{asks[ask].title}</DialogTitle><DialogDescription>{asks[ask].text}</DialogDescription></DialogHeader>
            {ask === "publish" && <Field className="my-4" label="What changed">{(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />}</Field>}
            {problem && <div className="my-4"><Notice tone="danger">{problem}</Notice></div>}
            <DialogFooter className="mt-4 gap-2"><Button variant="outline" disabled={Boolean(busy)} onClick={() => setAsk(null)}>{asks[ask].stay}</Button><Button variant={ask === "publish" ? "default" : "destructive"} busy={Boolean(busy)} onClick={asks[ask].go}>{asks[ask].action}</Button></DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
