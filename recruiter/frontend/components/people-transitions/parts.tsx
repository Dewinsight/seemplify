"use client";

import { useId, type ReactNode } from "react";
import { BusyMark } from "@/components/BusyMark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Plus, Trash2 } from "@/components/SeemplifyIcons";
import type { AssetStatus, TransitionAsset } from "@/services/employeeTransitionService";

export const selectClass = "h-10 w-full rounded-lg border border-suite-line-strong bg-suite-surface px-3 text-sm text-suite-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export function Field({ label, help, error, required, children, className = "" }: {
  label: string; help?: string; error?: string; required?: boolean; className?: string; children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-suite-ink">
        {label}{required ? null : <span className="font-normal text-suite-muted"> (optional)</span>}
      </label>
      {children(id)}
      {error ? <p id={`${id}-note`} className="mt-1.5 text-xs text-suite-danger">{error}</p> : help && <p id={`${id}-note`} className="mt-1.5 text-xs text-suite-muted">{help}</p>}
    </div>
  );
}

export function Section({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-suite-line bg-suite-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-suite-line px-5 py-4">
        <div>
          <h2 className="text-lg font-semibold text-suite-ink">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-suite-muted">{description}</p>}
        </div>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-suite-muted">{label}</dt>
          <dd className="mt-0.5 break-words text-sm font-medium text-suite-ink">{value || "Not recorded"}</dd>
        </div>
      ))}
    </dl>
  );
}

const tones = {
  plain: "border-suite-line bg-suite-surface-muted text-suite-ink",
  positive: "border-suite-positive/40 bg-suite-positive-soft text-suite-positive",
  warning: "border-suite-warning/40 bg-suite-warning-soft text-suite-warning",
  danger: "border-suite-danger/40 bg-suite-danger-soft text-suite-danger",
};

export function Notice({ tone = "plain", children }: { tone?: keyof typeof tones; children: ReactNode }) {
  return <div role={tone === "danger" ? "alert" : "status"} className={`rounded-lg border px-4 py-3 text-sm ${tones[tone]}`}>{children}</div>;
}

export function LoadingLine({ children }: { children: ReactNode }) {
  return <div role="status" className="flex items-center gap-3 p-6 text-sm text-suite-muted"><BusyMark />{children}</div>;
}

const assetStatuses: Array<[AssetStatus, string]> = [["outstanding", "Not returned"], ["returned", "Returned"], ["written_off", "Written off"]];

export function AssetEditor({ assets, onChange, disabled }: { assets: TransitionAsset[]; onChange: (assets: TransitionAsset[]) => void; disabled?: boolean }) {
  const edit = (index: number, patch: Partial<TransitionAsset>) => onChange(assets.map((asset, i) => (i === index ? { ...asset, ...patch } : asset)));
  return (
    <div className="space-y-3">
      {assets.length === 0 && <p className="text-sm text-suite-muted">Nothing listed. Add anything the person must give back, such as a laptop or ID card.</p>}
      {assets.map((asset, index) => (
        <fieldset key={index} disabled={disabled} className="grid gap-3 rounded-lg border border-suite-line p-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_0.9fr_1.4fr_auto] lg:items-end">
          <legend className="sr-only">Item {index + 1}</legend>
          <Field label="Item" required>{(id) => <Input id={id} value={asset.name} maxLength={160} placeholder="Laptop" onChange={(event) => edit(index, { name: event.target.value })} />}</Field>
          <Field label="Serial or tag">{(id) => <Input id={id} value={asset.reference || ""} maxLength={120} onChange={(event) => edit(index, { reference: event.target.value })} />}</Field>
          <Field label="Status" required>{(id) => (
            <select id={id} className={selectClass} value={asset.status} onChange={(event) => edit(index, { status: event.target.value as AssetStatus })}>
              {assetStatuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}</Field>
          <Field label="Notes" required={asset.status === "written_off"}>{(id) => <Input id={id} value={asset.notes || ""} maxLength={1000} onChange={(event) => edit(index, { notes: event.target.value })} />}</Field>
          {!disabled && <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${asset.name || `item ${index + 1}`}`} onClick={() => onChange(assets.filter((_, i) => i !== index))}><Trash2 /></Button>}
        </fieldset>
      ))}
      {!disabled && <Button type="button" variant="outline" onClick={() => onChange([...assets, { name: "", reference: "", status: "outstanding", notes: "" }])}><Plus />Add item</Button>}
    </div>
  );
}
