"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Paperclip, X } from "@/components/SeemplifyIcons";
import { Field, selectClass } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { formatDay } from "@/services/employeeTransitionService";
import type { Answer, Answers, FormField, FormSection, HiringOptions, Named, StoredFile } from "@/services/hiringService";

const PERIODS = { hourly: "an hour", monthly: "a month", annually: "a year" };
const SHOWN = 50;
const isNamed = (value: Answer): value is Named => Boolean(value && typeof value === "object" && "id" in value);

/** Answers as the inputs hold them: people and departments by id, numbers as typed. */
export function toInput(sections: FormSection[], answers: Answers): Answers {
  const input: Answers = {};
  for (const { id, automatic } of sections.flatMap((section) => section.fields)) {
    const value = answers[id];
    if (automatic || value === undefined || value === null) continue;
    input[id] = Array.isArray(value) ? (value as Array<string | Named>).map((item) => (typeof item === "string" ? item : item.id)) : isNamed(value) ? value.id : value;
  }
  return input;
}

/** Leaves out empty answers and anything Seemplify fills in. */
export function toAnswers(sections: FormSection[], input: Answers): Answers {
  const answers: Answers = {};
  for (const { id, type, automatic } of sections.flatMap((section) => section.fields)) {
    const value = input[id];
    if (automatic || type === "file" || value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    answers[id] = value;
  }
  return answers;
}

const money = (value: unknown) => (value === undefined || value === "" ? "" : Number(value).toLocaleString());

export function answerText(field: FormField, value: Answer): string {
  if (value === undefined || value === null || value === "") return "";
  if (field.type === "date") return formatDay(String(value));
  if (field.type === "checkbox") return value ? "Yes" : "No";
  if (field.type === "currency") {
    const amount = typeof value === "object" && "min" in value ? `${money(value.min)} to ${money(value.max)}` : money(value);
    return `${field.currency} ${amount} ${PERIODS[field.period || "monthly"]}`;
  }
  if (Array.isArray(value)) return (value as Array<string | Named>).map((item) => (typeof item === "string" ? item : item.name)).join(", ");
  return isNamed(value) ? value.name : String(value);
}

/** Search a long list by typing. Used for employees and departments. */
export function Picker({ id, items, value, onChange, multiple = false, placeholder, disabled, invalid }: {
  id?: string; items: Array<Named & { detail?: string }>; value: string[]; onChange: (value: string[]) => void; multiple?: boolean; placeholder: string; disabled?: boolean; invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const matches = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => words.every((word) => `${item.name} ${item.detail || ""}`.toLowerCase().includes(word)));
  }, [items, search]);
  const chosen = value.map((key) => items.find((item) => item.id === key)?.name || "No longer available");
  const pick = (key: string) => {
    if (!multiple) { onChange([key]); setOpen(false); return; }
    onChange(value.includes(key) ? value.filter((item) => item !== key) : [...value, key]);
  };
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); setSearch(""); }}>
      <PopoverTrigger asChild>
        <button id={id} type="button" role="combobox" aria-expanded={open} aria-invalid={invalid} disabled={disabled} className={`${selectClass} flex min-h-10 items-center justify-between gap-2 text-left ${multiple ? "h-auto py-2" : ""}`}>
          <span className={chosen.length ? "min-w-0 break-words" : "text-suite-subtle"}>{chosen.length ? chosen.join(", ") : placeholder}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-suite-muted" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0">
        <Command shouldFilter={false}>
          <CommandInput value={search} onValueChange={setSearch} placeholder="Type a name" />
          <CommandList>
            {matches.slice(0, SHOWN).map((item) => (
              <CommandItem key={item.id} value={item.id} onSelect={() => pick(item.id)} className="flex items-center justify-between gap-3">
                <span className="min-w-0"><span className="block truncate">{item.name}</span>{item.detail && <span className="block truncate text-xs text-suite-muted">{item.detail}</span>}</span>
                {value.includes(item.id) && <Check className="h-4 w-4 shrink-0" />}
              </CommandItem>
            ))}
            {matches.length === 0 && <p className="px-3 py-4 text-sm text-suite-muted">{items.length ? "Nothing matches." : "Nobody is listed yet."}</p>}
            {matches.length > SHOWN && <p className="px-3 py-2 text-xs text-suite-muted">Showing {SHOWN} of {matches.length}. Type to narrow the list.</p>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function Choices({ field, value, error, onChange, disabled }: { field: FormField; value: Answer; error?: string; onChange: (value: Answer) => void; disabled?: boolean }) {
  const name = useId();
  const many = field.type === "multi_select";
  const chosen = many ? (value as string[] | undefined) || [] : [];
  return (
    <fieldset disabled={disabled} aria-invalid={Boolean(error)} aria-describedby={error || field.help ? `${name}-note` : undefined}>
      <legend className="mb-1.5 text-sm font-medium text-suite-ink">{field.label || "Untitled question"}{!field.required && <span className="font-normal text-suite-muted"> (optional)</span>}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {field.options?.map((option) => (
          <label key={option} className="flex min-h-9 items-center gap-2 text-sm text-suite-ink">
            <input type={many ? "checkbox" : "radio"} name={name} className="h-4 w-4 accent-[var(--suite-accent)]" checked={many ? chosen.includes(option) : value === option}
              onChange={() => onChange(many ? (chosen.includes(option) ? chosen.filter((item) => item !== option) : [...chosen, option]) : option)} />
            {option}
          </label>
        ))}
      </div>
      {!many && !field.required && Boolean(value) && <button type="button" className="text-xs text-suite-muted underline" onClick={() => onChange(undefined)}>Clear choice</button>}
      {(error || field.help) && <p id={`${name}-note`} className={`mt-1 text-xs ${error ? "text-suite-danger" : "text-suite-muted"}`}>{error || field.help}</p>}
    </fieldset>
  );
}

export interface QuestionProps {
  field: FormField; value: Answer; onChange: (value: Answer) => void; options: HiringOptions; error?: string; disabled?: boolean;
  files?: StoredFile[]; onAddFile?: (file: File) => void; onRemoveFile?: (index: number) => void; fileBusy?: boolean;
}

/** One question of the form, whatever kind it is. */
export function Question({ field, value, onChange, options, error, disabled, files = [], onAddFile, onRemoveFile, fileBusy }: QuestionProps) {
  const chooser = useRef<HTMLInputElement>(null);
  const people = useMemo(() => options.employees.map((person) => ({ id: person.id, name: person.name, detail: [person.designation, person.departmentName].filter(Boolean).join(", ") })), [options.employees]);
  if (field.type === "radio" || field.type === "multi_select") return <Choices {...{ field, value, error, onChange, disabled }} />;
  if (field.type === "checkbox") return (
    <div>
      <label className="flex min-h-10 items-center gap-2 text-sm font-medium text-suite-ink">
        <input type="checkbox" className="h-4 w-4 accent-[var(--suite-accent)]" checked={value === true} disabled={disabled} aria-invalid={Boolean(error)} onChange={(event) => onChange(event.target.checked)} />
        {field.label || "Untitled question"}{!field.required && <span className="font-normal text-suite-muted">(optional)</span>}
      </label>
      {(error || field.help) && <p className={`text-xs ${error ? "text-suite-danger" : "text-suite-muted"}`}>{error || field.help}</p>}
    </div>
  );
  const rules = field.validation;
  const range = (typeof value === "object" && value && "min" in (value as object) || typeof value === "object" && value && "max" in (value as object) ? value : {}) as { min?: string; max?: string };
  return (
    <Field label={field.label || "Untitled question"} help={field.help} error={error} required={field.required || field.automatic}>
      {(id) => {
        const common = { id, disabled, "aria-invalid": Boolean(error), "aria-describedby": error || field.help ? `${id}-note` : undefined };
        const text = { ...common, value: String(value ?? ""), placeholder: field.placeholder, onChange: (event: { target: { value: string } }) => onChange(event.target.value) };
        if (field.automatic) return <Input id={id} disabled value={field.id === "requested_by" ? options.me?.name || "You" : formatDay(new Date().toISOString())} readOnly />;
        if (field.type === "long_text") return <Textarea {...text} rows={3} maxLength={rules.maxLength || 10000} />;
        if (field.type === "short_text") return <Input {...text} maxLength={rules.maxLength || 300} type={rules.format === "email" ? "email" : rules.format === "phone" ? "tel" : "text"} />;
        if (field.type === "number") return <Input {...text} type="number" inputMode="decimal" min={rules.min} max={rules.max} step={rules.integer ? 1 : "any"} />;
        if (field.type === "date") return <Input {...text} type="date" min={rules.notPast ? new Date().toISOString().slice(0, 10) : undefined} />;
        if (field.type === "dropdown") return (
          <select {...common} className={selectClass} value={String(value ?? "")} onChange={(event) => onChange(event.target.value)}>
            <option value="">Choose one</option>{field.options?.map((option) => <option key={option}>{option}</option>)}
          </select>
        );
        if (field.type === "currency") return field.range ? (
          <div className="flex flex-wrap items-center gap-2 text-sm text-suite-muted">
            <span>{field.currency}</span>
            <Input {...common} className="w-36 flex-1" inputMode="decimal" aria-label={`${field.label}: lowest`} placeholder="Lowest" value={String(range.min ?? "")} onChange={(event) => onChange({ ...range, min: event.target.value })} />
            <span>to</span>
            <Input disabled={disabled} aria-invalid={Boolean(error)} className="w-36 flex-1" inputMode="decimal" aria-label={`${field.label}: highest`} placeholder="Highest" value={String(range.max ?? "")} onChange={(event) => onChange({ ...range, max: event.target.value })} />
            <span>{PERIODS[field.period || "monthly"]}</span>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-suite-muted"><span>{field.currency}</span><Input {...text} inputMode="decimal" /><span className="shrink-0">{PERIODS[field.period || "monthly"]}</span></div>
        );
        if (field.type === "file") return (
          <div className="space-y-2">
            {files.map((file) => (
              <div key={file.index} className="flex items-center justify-between gap-2 rounded-lg border border-suite-line px-3 py-1.5 text-sm">
                <span className="flex min-w-0 items-center gap-2"><Paperclip className="h-4 w-4 shrink-0" /><span className="truncate">{file.originalName}</span></span>
                {onRemoveFile && !disabled && <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${file.originalName}`} onClick={() => onRemoveFile(file.index)}><X /></Button>}
              </div>
            ))}
            <input ref={chooser} type="file" className="sr-only" tabIndex={-1} aria-hidden accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onAddFile?.(file); }} />
            {files.length < (rules.maxFiles || 5) && <Button {...common} type="button" variant="outline" busy={fileBusy} disabled={disabled || !onAddFile} onClick={() => chooser.current?.click()}><Paperclip />Add a file</Button>}
            <p className="text-xs text-suite-muted">PDF, Word, JPG, PNG or WebP, up to 10 MB.</p>
          </div>
        );
        const department = field.type === "department";
        const chosen = Array.isArray(value) ? value as string[] : value ? [String(value)] : [];
        return (
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1"><Picker id={id} items={department ? options.departments : people} value={chosen} multiple={field.multiple} invalid={Boolean(error)} disabled={disabled}
              placeholder={department ? "Choose a department" : field.multiple ? "Choose people" : "Choose a person"} onChange={(next) => onChange(field.multiple ? next : next[0])} /></div>
            {!field.required && chosen.length > 0 && !disabled && <Button type="button" variant="ghost" size="icon" aria-label={`Clear ${field.label}`} onClick={() => onChange(undefined)}><X /></Button>}
          </div>
        );
      }}
    </Field>
  );
}

const WIDE = ["long_text", "multi_select", "file", "currency", "radio"];
/** A section's questions, two to a row where they are short. */
export function QuestionGrid({ fields, children }: { fields: FormField[]; children: (field: FormField) => React.ReactNode }) {
  return <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">{fields.map((field) => <div key={field.id} data-question={field.id} className={WIDE.includes(field.type) ? "sm:col-span-2" : ""}>{children(field)}</div>)}</div>;
}
