"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "@/components/SeemplifyIcons";
import { Field, Notice, Section, selectClass } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ApprovalStep, FieldType, FormField, FormSection, HiringOptions } from "@/services/hiringService";
import { Picker } from "./questions";

const TYPES: Record<FieldType, string> = {
  short_text: "Short text", long_text: "Long text", number: "Number", currency: "Money", date: "Date", dropdown: "Dropdown", radio: "One choice", multi_select: "Several choices",
  checkbox: "Tick box", file: "File upload", employee: "Employee", department: "Department",
};
const CHOICES: FieldType[] = ["dropdown", "radio", "multi_select"];
const TYPED: FieldType[] = ["short_text", "long_text", "number"];
const newId = (kind: string) => `${kind}_${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => (byte % 36).toString(36)).join("")}`;
const swap = <T,>(list: T[], index: number, by: number) => { const next = [...list]; [next[index], next[index + by]] = [next[index + by], next[index]]; return next; };
const replace = <T,>(list: T[], index: number, value: T) => list.map((item, at) => (at === index ? value : item));
const number = (value: string) => (value === "" ? undefined : Number(value));

function Order({ what, first, last, onMove }: { what: string; first: boolean; last: boolean; onMove: (by: number) => void }) {
  return (
    <span className="flex shrink-0">
      <Button type="button" variant="ghost" size="icon" disabled={first} aria-label={`Move ${what} up`} onClick={() => onMove(-1)}><ArrowUp /></Button>
      <Button type="button" variant="ghost" size="icon" disabled={last} aria-label={`Move ${what} down`} onClick={() => onMove(1)}><ArrowDown /></Button>
    </span>
  );
}

export function QuestionsEditor({ sections, published, onChange }: { sections: FormSection[]; published: string[]; onChange: (sections: FormSection[]) => void }) {
  const [open, setOpen] = useState("");
  const update = (index: number, section: FormSection) => onChange(replace(sections, index, section));
  function moveTo(from: number, field: FormField, target: string) {
    onChange(sections.map((section, at) => (at === from ? { ...section, fields: section.fields.filter((item) => item.id !== field.id) } : section.id === target ? { ...section, fields: [...section.fields, field] } : section)));
  }
  function add(index: number) {
    const field: FormField = { id: newId("f"), type: "short_text", label: "", required: false, validation: {} };
    update(index, { ...sections[index], fields: [...sections[index].fields, field] });
    setOpen(field.id);
  }
  return (
    <div className="space-y-6">
      {sections.map((section, index) => {
        const name = section.title || "this section";
        const needed = section.fields.some((field) => field.critical || field.automatic);
        return (
          <section key={section.id} aria-label={name} className="rounded-lg border border-suite-line bg-suite-surface">
            <div className="border-b border-suite-line px-5 py-4">
              <div className="flex items-end gap-2">
                <Field className="min-w-0 flex-1" label="Section title" required>{(id) => <Input id={id} maxLength={120} value={section.title} onChange={(event) => update(index, { ...section, title: event.target.value })} />}</Field>
                <Order what={name} first={index === 0} last={index === sections.length - 1} onMove={(by) => onChange(swap(sections, index, by))} />
                <Button type="button" variant="ghost" size="icon" disabled={needed} title={needed ? "This section holds questions Seemplify needs. Move them first." : undefined} aria-label={`Remove ${name}`} onClick={() => onChange(sections.filter((_, at) => at !== index))}><Trash2 /></Button>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_14rem]">
                <Field label="Description">{(id) => <Input id={id} maxLength={500} value={section.description || ""} onChange={(event) => update(index, { ...section, description: event.target.value })} />}</Field>
                <Field label="Who fills it in" required>{(id) => <select id={id} className={selectClass} disabled={needed} value={section.audience} onChange={(event) => update(index, { ...section, audience: event.target.value as FormSection["audience"] })}><option value="requester">The person asking</option><option value="hr">Only HR</option></select>}</Field>
              </div>
            </div>
            <ul className="divide-y divide-suite-line">
              {section.fields.map((field, at) => (
                <li key={field.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium text-suite-ink">{field.label || "New question"}</span>
                      <span className="text-xs text-suite-muted">{[TYPES[field.type], field.required ? "required" : "optional", field.automatic && "filled in automatically", field.critical && "needed by Seemplify"].filter(Boolean).join(", ")}</span>
                    </span>
                    <Button type="button" variant="outline" size="sm" aria-expanded={open === field.id} onClick={() => setOpen(open === field.id ? "" : field.id)}>{open === field.id ? "Close" : "Edit"}</Button>
                    <Order what={field.label || "question"} first={at === 0} last={at === section.fields.length - 1} onMove={(by) => update(index, { ...section, fields: swap(section.fields, at, by) })} />
                    <Button type="button" variant="ghost" size="icon" disabled={field.critical || field.automatic} title={field.critical || field.automatic ? "Seemplify needs this question, so it stays." : undefined} aria-label={`Remove ${field.label || "question"}`} onClick={() => update(index, { ...section, fields: section.fields.filter((item) => item.id !== field.id) })}><Trash2 /></Button>
                  </div>
                  {open === field.id && (
                    <FieldEditor field={field} typeLocked={Boolean(field.critical || field.automatic) || published.includes(field.id)} onChange={(next) => update(index, { ...section, fields: replace(section.fields, at, next) })}
                      section={section.id} sections={sections.filter((item) => item.audience === "requester" || !(field.critical || field.automatic))} onSection={(target) => moveTo(index, field, target)} />
                  )}
                </li>
              ))}
              {section.fields.length === 0 && <li className="px-5 py-4 text-sm text-suite-muted">No questions yet. A section needs at least one before you can publish.</li>}
            </ul>
            <div className="border-t border-suite-line px-5 py-3"><Button type="button" variant="ghost" className="-ml-3" onClick={() => add(index)}><Plus />Add a question</Button></div>
          </section>
        );
      })}
      <Button type="button" variant="outline" onClick={() => onChange([...sections, { id: newId("s"), title: "", description: "", audience: "requester", fields: [] }])}><Plus />Add a section</Button>
    </div>
  );
}

function FieldEditor({ field, typeLocked, section, sections, onChange, onSection }: { field: FormField; typeLocked: boolean; section: string; sections: FormSection[]; onChange: (field: FormField) => void; onSection: (id: string) => void }) {
  const [options, setOptions] = useState((field.options || []).join("\n"));
  const rules = field.validation;
  const rule = (patch: FormField["validation"]) => onChange({ ...field, validation: { ...rules, ...patch } });
  function setType(type: FieldType) {
    onChange({ ...field, type, validation: {}, options: CHOICES.includes(type) ? field.options || [] : undefined, multiple: undefined, range: type === "currency" ? false : undefined, currency: type === "currency" ? "NGN" : undefined, period: type === "currency" ? "monthly" : undefined });
  }
  const tick = (label: string, checked: boolean, set: (value: boolean) => void, disabled = false) => (
    <label className="flex min-h-10 items-center gap-2 text-sm text-suite-ink"><input type="checkbox" className="h-4 w-4 accent-[var(--suite-accent)]" checked={checked} disabled={disabled} onChange={(event) => set(event.target.checked)} />{label}</label>
  );
  const limit = (label: string, key: "min" | "max" | "minLength" | "maxLength" | "maxFiles", extra = {}) => (
    <Field label={label}>{(id) => <Input id={id} type="number" value={rules[key] ?? ""} onChange={(event) => rule({ [key]: number(event.target.value) })} {...extra} />}</Field>
  );
  return (
    <div className="mt-3 grid gap-4 rounded-lg bg-suite-surface-muted p-4 sm:grid-cols-2">
      <Field label="Question" required>{(id) => <Input id={id} autoFocus={!field.label} maxLength={160} value={field.label} onChange={(event) => onChange({ ...field, label: event.target.value })} />}</Field>
      <Field label="Answer type" required help={typeLocked ? "This cannot change, because earlier requests used it." : undefined}>{(id) => (
        <select id={id} className={selectClass} disabled={typeLocked} value={field.type} onChange={(event) => setType(event.target.value as FieldType)}>{Object.entries(TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      )}</Field>
      <Field label="Help text" className="sm:col-span-2">{(id) => <Input id={id} maxLength={500} value={field.help || ""} onChange={(event) => onChange({ ...field, help: event.target.value })} />}</Field>
      {TYPED.includes(field.type) && <Field label="Example answer" help="Shown in grey until someone types.">{(id) => <Input id={id} maxLength={160} value={field.placeholder || ""} onChange={(event) => onChange({ ...field, placeholder: event.target.value })} />}</Field>}
      <Field label="Section" required>{(id) => <select id={id} className={selectClass} value={section} onChange={(event) => onSection(event.target.value)}>{sections.map((item) => <option key={item.id} value={item.id}>{item.title || "Untitled section"}</option>)}</select>}</Field>
      {field.options && <Field label="Options" required className="sm:col-span-2" help="One on each line.">{(id) => <Textarea id={id} rows={5} value={options} onChange={(event) => { setOptions(event.target.value); onChange({ ...field, options: event.target.value.split("\n").map((option) => option.trim()).filter(Boolean) }); }} />}</Field>}
      {(field.type === "short_text" || field.type === "long_text") && <>{limit("Fewest characters", "minLength", { min: 0 })}{limit("Most characters", "maxLength", { min: 1 })}</>}
      {field.type === "short_text" && <Field label="Must be">{(id) => <select id={id} className={selectClass} value={rules.format || ""} onChange={(event) => rule({ format: event.target.value as "" })}><option value="">Any text</option><option value="email">An email address</option><option value="phone">A phone number</option><option value="url">A web address</option></select>}</Field>}
      {(field.type === "number" || field.type === "currency") && <>{limit("Lowest allowed", "min")}{limit("Highest allowed", "max")}</>}
      {field.type === "currency" && <>
        <Field label="Currency" required help="Three letters, such as NGN.">{(id) => <Input id={id} maxLength={3} value={field.currency || ""} onChange={(event) => onChange({ ...field, currency: event.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} />}</Field>
        <Field label="Paid" required>{(id) => <select id={id} className={selectClass} value={field.period} onChange={(event) => onChange({ ...field, period: event.target.value as FormField["period"] })}><option value="hourly">By the hour</option><option value="monthly">By the month</option><option value="annually">By the year</option></select>}</Field>
      </>}
      {field.type === "file" && limit("Most files", "maxFiles", { min: 1, max: 5 })}
      <div className="flex flex-wrap gap-x-6 sm:col-span-2">
        {tick("Must be answered", field.required, (required) => onChange({ ...field, required }), Boolean(field.critical || field.automatic))}
        {field.type === "number" && tick("Whole numbers only", Boolean(rules.integer), (integer) => rule({ integer }))}
        {field.type === "date" && !field.automatic && tick("Today or later", Boolean(rules.notPast), (notPast) => rule({ notPast }))}
        {field.type === "currency" && tick("Ask for a lowest and highest amount", Boolean(field.range), (range) => onChange({ ...field, range }), typeLocked)}
        {field.type === "employee" && !field.automatic && tick("Allow several people", Boolean(field.multiple), (multiple) => onChange({ ...field, multiple }), typeLocked)}
      </div>
    </div>
  );
}

export function ApprovalEditor({ steps, employees, onChange }: { steps: ApprovalStep[]; employees: HiringOptions["employees"]; onChange: (steps: ApprovalStep[]) => void }) {
  const people = employees.map((person) => ({ id: person.id, name: person.name, detail: [person.designation, person.departmentName].filter(Boolean).join(", ") }));
  const update = (index: number, patch: Partial<ApprovalStep>) => onChange(replace(steps, index, { ...steps[index], ...patch }));
  return (
    <Section title="Who approves a request" description="In this order. The person asking signs by sending it, and never decides their own request.">
      <ol className="space-y-4">
        {steps.map((step, index) => (
          <li key={step.id} className="rounded-lg border border-suite-line p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`Step ${index + 1} name`} required>{(id) => <Input id={id} maxLength={80} placeholder="Director" value={step.name} onChange={(event) => update(index, { name: event.target.value })} />}</Field>
              <Field label="Who decides" required>{(id) => (
                <select id={id} className={selectClass} value={step.approver} onChange={(event) => update(index, { approver: event.target.value as ApprovalStep["approver"], people: [] })}>
                  <option value="reviewers">Anyone in HR who reviews hiring requests</option><option value="line_manager">The requester&rsquo;s line manager</option><option value="people">People you name</option>
                </select>
              )}</Field>
              {step.approver === "people" && <Field className="sm:col-span-2" label="People" required help="Any one of them can decide.">{(id) => <Picker id={id} multiple items={people} value={step.people} placeholder="Choose people" onChange={(chosen) => update(index, { people: chosen })} />}</Field>}
              {step.approver === "line_manager" && <p className="text-xs text-suite-muted sm:col-span-2">Skipped when no line manager is recorded. If every step is skipped, HR decides.</p>}
            </div>
            <div className="mt-2 flex justify-end">
              <Order what={step.name || `step ${index + 1}`} first={index === 0} last={index === steps.length - 1} onMove={(by) => onChange(swap(steps, index, by))} />
              <Button type="button" variant="ghost" size="icon" disabled={steps.length === 1} aria-label={`Remove ${step.name || `step ${index + 1}`}`} onClick={() => onChange(steps.filter((_, at) => at !== index))}><Trash2 /></Button>
            </div>
          </li>
        ))}
      </ol>
      {steps.length < 6 ? <Button type="button" variant="outline" className="mt-4" onClick={() => onChange([...steps, { id: newId("step"), name: "", approver: "reviewers", people: [] }])}><Plus />Add a step</Button> : <div className="mt-4"><Notice>Six steps is the most a request can have.</Notice></div>}
    </Section>
  );
}
