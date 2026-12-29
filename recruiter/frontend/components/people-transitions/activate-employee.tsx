"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { activateEmployee, getEmployeeOptions, type EmployeeOptions } from "@/services/employeeTransitionService";
import { Field, Notice, selectClass } from "./parts";

/** The step that turns a new hire into an employee. HR confirms the job facts first. */
export function ActivateEmployee({ onboardingId, name, employment, jobTitle, onDone }: {
  onboardingId: string; name: string; jobTitle?: string; onDone: () => void;
  employment?: { designation?: string; employeeId?: string; departmentId?: string; startAt?: string };
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [departments, setDepartments] = useState<EmployeeOptions["departments"]>([]);
  const [form, setForm] = useState({
    designation: employment?.designation || jobTitle || "", employeeId: employment?.employeeId || "",
    departmentId: employment?.departmentId || "", startAt: employment?.startAt?.slice(0, 10) || "",
  });
  useEffect(() => {
    if (open) getEmployeeOptions().then((options) => setDepartments(options.departments)).catch((failure) => setError(failure.message));
  }, [open]);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function activate() {
    setSaving(true);
    setError("");
    try {
      const result = await activateEmployee(onboardingId, Object.fromEntries(Object.entries(form).filter(([, value]) => value.trim())));
      if (result.integration?.activationEmailSent === false) toast.warning(`${name} is now an employee, but their welcome email was not sent. They can choose "Forgot password" to sign in`);
      else toast.success(`${name} is now an employee`);
      setOpen(false);
      onDone();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Make them an employee</Button>
      <Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
        <DialogContent className="people-transitions-theme">
          <DialogHeader>
            <DialogTitle>Make {name} an employee?</DialogTitle>
            <DialogDescription>This creates their Seemplify account with staff access and adds them to People. Set their team there to give them a line manager.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Job title" required>{(id) => <Input id={id} maxLength={120} value={form.designation} onChange={set("designation")} />}</Field>
            <Field label="Employee ID">{(id) => <Input id={id} maxLength={60} value={form.employeeId} onChange={set("employeeId")} />}</Field>
            <Field label="Department">{(id) => (
              <select id={id} className={selectClass} value={form.departmentId} onChange={set("departmentId")}>
                <option value="">Decide later</option>
                {departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
              </select>
            )}</Field>
            <Field label="Start date">{(id) => <Input id={id} type="date" value={form.startAt} onChange={set("startAt")} />}</Field>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setOpen(false)}>Not yet</Button>
            <Button busy={saving} disabled={!form.designation.trim()} onClick={activate}>Make them an employee</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
