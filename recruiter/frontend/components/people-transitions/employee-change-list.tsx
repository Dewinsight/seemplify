"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { OnboardingStatusBadge } from "@/components/onboarding/status-badge";
import { Button } from "@/components/ui/button";
import { PROCESS_LABELS, formatDay, getEmployeeChanges, type EmployeeChange } from "@/services/employeeTransitionService";
import { LoadingLine, Notice } from "./parts";

/** The requests a line manager has made. */
export function EmployeeChangeList() {
  const [changes, setChanges] = useState<EmployeeChange[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { getEmployeeChanges().then(setChanges).catch((failure) => setError(failure.message)); }, []);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-suite-ink">People transitions</h1>
          <p className="mt-1 text-sm text-suite-muted">Promotions, transfers, exits and retirements you asked for. HR approves each one.</p>
        </div>
        <Button asChild><Link href="/people-transitions/new">Request a change</Link></Button>
      </div>
      {error ? <Notice tone="danger">{error}</Notice> : !changes ? <LoadingLine>Loading your requests</LoadingLine> : changes.length === 0 ? (
        <div className="rounded-lg border border-suite-line bg-suite-surface px-5 py-10 text-center">
          <p className="font-medium text-suite-ink">You have not asked for a change yet</p>
          <p className="mt-1 text-sm text-suite-muted">Requests for people who report to you appear here with HR&rsquo;s decision.</p>
        </div>
      ) : (
        <ul className="divide-y divide-suite-line rounded-lg border border-suite-line bg-suite-surface">
          {changes.map((change) => (
            <li key={change._id}>
              <Link href={`/people-transitions/changes/${change._id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-suite-surface-muted">
                <span><span className="block font-medium text-suite-ink">{change.subject.name}</span><span className="text-sm text-suite-muted">{PROCESS_LABELS[change.processType]}, {formatDay(change.exitDetails?.finalWorkingDay || change.positionChange?.effectiveAt)}</span></span>
                <OnboardingStatusBadge status={change.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
