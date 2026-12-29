"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const statusClass: Record<string, string> = {
  draft: "border-slate-200 bg-slate-50 text-slate-700",
  awaiting_approval: "border-suite-warning/40 bg-suite-warning-soft text-suite-warning",
  ready_to_provision: "border-suite-warning/40 bg-suite-warning-soft text-suite-warning",
  provisioned: "border-suite-positive/40 bg-suite-positive-soft text-suite-positive",
  pending: "border-amber-200 bg-amber-50 text-amber-700",
  in_progress: "border-blue-200 bg-blue-50 text-blue-700",
  not_started: "border-slate-200 bg-slate-50 text-slate-700",
  sent: "border-blue-200 bg-blue-50 text-blue-700",
  viewed: "border-cyan-200 bg-cyan-50 text-cyan-700",
  partially_signed: "border-violet-200 bg-violet-50 text-violet-700",
  ready: "border-emerald-200 bg-emerald-50 text-emerald-700",
  signed: "border-emerald-200 bg-emerald-50 text-emerald-700",
  completed: "border-green-200 bg-green-50 text-green-700",
  submitted: "border-blue-200 bg-blue-50 text-blue-700",
  under_review: "border-amber-200 bg-amber-50 text-amber-700",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-700",
  rejected: "border-rose-200 bg-rose-50 text-rose-700",
  blocked: "border-amber-200 bg-amber-50 text-amber-700",
  skipped: "border-slate-200 bg-slate-50 text-slate-700",
  failed: "border-rose-200 bg-rose-50 text-rose-700",
  voided: "border-rose-200 bg-rose-50 text-rose-700",
  cancelled: "border-rose-200 bg-rose-50 text-rose-700",
  archived: "border-zinc-200 bg-zinc-50 text-zinc-700",
};

// Where the stored word would puzzle a reader.
const statusLabel: Record<string, string> = {
  ready_to_provision: "Ready to activate",
  provisioned: "Employee",
  blocked: "Waiting for an earlier step",
};

function labelFor(value: string) {
  const words = value.replace(/_/g, " ");
  return statusLabel[value] || words.charAt(0).toUpperCase() + words.slice(1);
}

export function OnboardingStatusBadge({ status, className }: { status?: string; className?: string }) {
  const value = status || "draft";
  return (
    <Badge variant="outline" className={cn(statusClass[value] || statusClass.draft, className)}>
      {labelFor(value)}
    </Badge>
  );
}
