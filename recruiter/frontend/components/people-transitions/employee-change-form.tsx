"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Search } from "@/components/SeemplifyIcons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  EXIT_TYPE_LABELS, PROCESS_LABELS, formatMoney, getCurrentPay, getEmployeeOptions, requestEmployeeChange,
  type CurrentPay, type EmployeeOptions, type EmployeeProcessType, type TransitionAsset, type TransitionError,
} from "@/services/employeeTransitionService";
import { AssetEditor, Facts, Field, LoadingLine, Notice, Section, selectClass } from "./parts";

const EXIT_TYPES = ["resignation", "dismissal", "redundancy", "end_of_contract", "death", "other"] as const;
const PAGE = 50;

export function EmployeeChangeForm({ processType, canManage, seesPay = false, onBack }: { processType: EmployeeProcessType; canManage: boolean; seesPay?: boolean; onBack: () => void }) {
  const router = useRouter();
  const leaving = processType === "exit" || processType === "retirement";
  const label = PROCESS_LABELS[processType];
  const [options, setOptions] = useState<EmployeeOptions | null>(null);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [form, setForm] = useState({
    exitType: "", finalWorkingDay: "", forwardingEmail: "", forwardingPhone: "", forwardingAddress: "",
    designation: "", teamId: "", effectiveAt: "", reason: "", notes: "", proposedSalary: "",
  });
  const [pay, setPay] = useState<{ data?: CurrentPay | null; error?: string } | null>(null);
  const [assets, setAssets] = useState<TransitionAsset[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; transitionId?: string } | null>(null);

  useEffect(() => {
    getEmployeeOptions().then(setOptions).catch((failure) => setLoadError(failure.message));
  }, []);

  const asksForPay = processType === "promotion" && seesPay;
  useEffect(() => {
    setPay(null);
    setForm((current) => ({ ...current, proposedSalary: "" }));
    if (!asksForPay || !employeeId) return;
    let stale = false;
    getCurrentPay(employeeId)
      .then((data) => { if (!stale) setPay({ data }); })
      .catch((failure) => { if (!stale) setPay({ error: failure.message }); });
    return () => { stale = true; };
  }, [asksForPay, employeeId]);

  const employee = options?.employees.find((item) => item.userId === employeeId);
  const matches = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (options?.employees || []).filter((item) => {
      const text = [item.name, item.email, item.employeeId, item.designation, item.departmentName].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [options, search]);
  const team = options?.teams.find((item) => item.id === form.teamId);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!employee) return;
    setSaving(true);
    setError(null);
    try {
      const { reason, notes } = form;
      const created = await requestEmployeeChange({
        processType, employeeId: employee.userId, reason, notes,
        ...(leaving
          ? {
              exitType: form.exitType, finalWorkingDay: form.finalWorkingDay, forwardingEmail: form.forwardingEmail,
              forwardingPhone: form.forwardingPhone, forwardingAddress: form.forwardingAddress, assets: assets.filter((asset) => asset.name.trim()),
            }
          : { designation: form.designation, teamId: form.teamId, effectiveAt: form.effectiveAt, ...(form.proposedSalary ? { proposedSalary: form.proposedSalary } : {}) }),
      });
      toast.success(`${label} request sent for approval`);
      router.push(`/people-transitions/changes/${created._id}`);
    } catch (failure) {
      const problem = failure as TransitionError;
      setError({ message: problem.message, transitionId: problem.transitionId });
      setSaving(false);
    }
  }

  if (loadError) return <Notice tone="danger">{loadError}</Notice>;
  if (!options) return <Section title="Employee"><LoadingLine>Loading employees</LoadingLine></Section>;

  return (
    <form onSubmit={submit} className="space-y-6">
      <Section
        title="Employee"
        description={canManage ? "Active employees from your company's people records." : "Active employees who report to you."}
        action={employee && <Button type="button" variant="outline" onClick={() => setEmployeeId("")}>Choose someone else</Button>}
      >
        {employee ? (
          <Facts items={[
            ["Name", employee.name], ["Employee ID", employee.employeeId], ["Email", employee.email],
            ["Department", employee.departmentName], ["Job title", employee.designation], ["Line manager", employee.managerName],
          ]} />
        ) : options.employees.length === 0 ? (
          <p className="text-sm text-suite-muted">
            {canManage ? "There are no other active employees yet. People appear here once their onboarding is finished." : "Nobody reports to you yet. HR sets reporting lines through teams in Seemplify."}
          </p>
        ) : (
          <>
            <Field label="Find an employee" required>{(id) => (
              <div className="relative max-w-md">
                <Search className="absolute left-3 top-3 h-4 w-4 text-suite-subtle" />
                <Input id={id} className="pl-9" value={search} placeholder="Name, email, job title or department" onChange={(event) => setSearch(event.target.value)} />
              </div>
            )}</Field>
            <ul className="mt-3 max-h-80 divide-y divide-suite-line overflow-y-auto rounded-lg border border-suite-line">
              {matches.slice(0, PAGE).map((item) => (
                <li key={item.userId}>
                  <button type="button" onClick={() => setEmployeeId(item.userId)} className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-suite-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="min-w-0"><span className="block text-sm font-medium text-suite-ink">{item.name}</span><span className="block text-xs text-suite-muted">{item.email}</span></span>
                    <span className="text-xs text-suite-muted">{[item.designation, item.departmentName].filter(Boolean).join(", ")}</span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && <li className="px-4 py-6 text-sm text-suite-muted">No employee matches &ldquo;{search}&rdquo;.</li>}
            </ul>
            {matches.length > PAGE && <p className="mt-2 text-xs text-suite-muted">Showing {PAGE} of {matches.length}. Search to narrow the list.</p>}
          </>
        )}
      </Section>

      {employee && leaving && (
        <>
          <Section title={processType === "exit" ? "Leaving details" : "Retirement details"}>
            <div className="grid gap-5 sm:grid-cols-2">
              {processType === "exit" && <Field label="Why are they leaving?" required>{(id) => (
                <select id={id} required className={selectClass} value={form.exitType} onChange={set("exitType")}>
                  <option value="">Choose one</option>
                  {EXIT_TYPES.map((value) => <option key={value} value={value}>{EXIT_TYPE_LABELS[value]}</option>)}
                </select>
              )}</Field>}
              <Field label={processType === "exit" ? "Final working day" : "Retirement date"} required help="Seemplify access ends at the end of this day.">{(id) => <Input id={id} required type="date" value={form.finalWorkingDay} onChange={set("finalWorkingDay")} />}</Field>
              <Field label="Reason or background" className="sm:col-span-2">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={form.reason} onChange={set("reason")} />}</Field>
            </div>
          </Section>
          <Section title="How to reach them afterwards" description="Used for final pay, tax documents and references.">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Forwarding email">{(id) => <Input id={id} type="email" maxLength={254} value={form.forwardingEmail} onChange={set("forwardingEmail")} />}</Field>
              <Field label="Forwarding phone">{(id) => <Input id={id} type="tel" maxLength={40} value={form.forwardingPhone} onChange={set("forwardingPhone")} />}</Field>
              <Field label="Forwarding address" className="sm:col-span-2">{(id) => <Textarea id={id} rows={2} maxLength={500} value={form.forwardingAddress} onChange={set("forwardingAddress")} />}</Field>
            </div>
          </Section>
          <Section title="Company property" description="You can add to this and mark items returned later.">
            <AssetEditor assets={assets} onChange={setAssets} />
          </Section>
        </>
      )}

      {employee && !leaving && (
        <Section title={processType === "promotion" ? "New position" : "New team"} description="Nothing changes until HR approves and the effective date arrives.">
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="New job title" required={processType === "promotion"} help={employee.designation ? `Now: ${employee.designation}` : "No job title is recorded yet."}>{(id) => <Input id={id} required={processType === "promotion"} maxLength={120} value={form.designation} onChange={set("designation")} />}</Field>
            <Field label="New team" required={processType === "transfer"} help={`Now: ${employee.teams?.map((item) => item.name).join(", ") || "no team"}.${options.teams.some((item) => !employee.teams?.some((current) => current.id === item.id)) ? "" : " There is no other team yet. Add one under Teams on the Seemplify home page first."}`}>{(id) => (
              <select id={id} required={processType === "transfer"} className={selectClass} value={form.teamId} onChange={set("teamId")}>
                <option value="">{processType === "transfer" ? "Choose a team" : "Stay in the same team"}</option>
                {options.teams.filter((item) => !employee.teams?.some((current) => current.id === item.id)).map((item) => {
                  const department = options.departments.find((entry) => entry.id === item.departmentId)?.name;
                  return <option key={item.id} value={item.id}>{department ? `${item.name} (${department})` : item.name}</option>;
                })}
              </select>
            )}</Field>
            {team && <div className="sm:col-span-2"><Facts items={[
              ["New department", options.departments.find((item) => item.id === team.departmentId)?.name], ["New line manager", team.managerName],
            ]} /></div>}
            <Field label="Effective date" required>{(id) => <Input id={id} required type="date" value={form.effectiveAt} onChange={set("effectiveAt")} />}</Field>
            <Field label="Reason" className="sm:col-span-2">{(id) => <Textarea id={id} rows={3} maxLength={2000} value={form.reason} onChange={set("reason")} />}</Field>
          </div>
        </Section>
      )}

      {employee && asksForPay && (
        <Section title="Salary" description="Optional. Payroll keeps and approves pay, so the new salary goes to whoever runs payroll once this promotion is approved. Only people with pay access see the amounts.">
          {!pay ? <LoadingLine>Getting the current salary</LoadingLine>
            : pay.error ? <Notice tone="warning">{pay.error} You can still send the promotion without a salary.</Notice>
            : pay.data?.amount == null ? <Notice>{employee.name} has no salary in Payroll yet. Set it there first if this promotion changes their pay.</Notice>
            : (
              <div className="grid gap-5 sm:grid-cols-2">
                <Facts items={[["Current monthly basic salary", formatMoney(pay.data.amount, pay.data.currency)]]} />
                <Field label={`New monthly basic salary (${pay.data.currency})`} help="Leave empty to keep the current salary. Allowances do not change.">{(id) => (
                  <Input id={id} type="number" inputMode="decimal" min="0.01" step="0.01" value={form.proposedSalary} onChange={set("proposedSalary")} />
                )}</Field>
              </div>
            )}
        </Section>
      )}

      {employee && <Field label="Note for the approver">{(id) => <Textarea id={id} rows={2} maxLength={2000} value={form.notes} onChange={set("notes")} />}</Field>}
      {error && <Notice tone="danger">{error.message}{error.transitionId && <> <Link className="font-medium underline" href={`/people-transitions/changes/${error.transitionId}`}>Open the existing request</Link></>}</Notice>}
      <div className="flex flex-wrap justify-between gap-3">
        <Button type="button" variant="outline" onClick={onBack}>Choose another process</Button>
        {employee && <Button type="submit" busy={saving}>Send for approval</Button>}
      </div>
    </form>
  );
}
