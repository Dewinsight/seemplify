"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import NewHireOnboardingWizard from "@/components/people-transitions/new-hire-wizard";
import { ArrowLeft } from "@/components/SeemplifyIcons";
import { EmployeeChangeForm } from "@/components/people-transitions/employee-change-form";
import { LoadingLine, Notice } from "@/components/people-transitions/parts";
import { useTransitionAccess } from "@/components/people-transitions/use-transition-access";
import { Button } from "@/components/ui/button";
import { EMPLOYEE_PROCESSES, PROCESS_LABELS, type EmployeeProcessType } from "@/services/employeeTransitionService";

const choices: Array<{ value: "onboarding" | EmployeeProcessType; who: string; description: string }> = [
  { value: "onboarding", who: "For new hires", description: "Someone accepted an offer. Collect their details and documents, then make them an employee." },
  { value: "promotion", who: "For employees", description: "Give someone a new job title, and a new team if they need one." },
  { value: "transfer", who: "For employees", description: "Move someone to another team, department or line manager." },
  { value: "exit", who: "For employees", description: "Someone is leaving. Record why and when, get company property back and end their access." },
  { value: "retirement", who: "For employees", description: "Someone is retiring. Plan the date, the handover and their benefits." },
];

export default function StartTransitionPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { access, error } = useTransitionAccess();
  // Links from Recruiter name candidates, and candidates can only be onboarded.
  const namesCandidates = ["candidateId", "candidateIds", "candidateListId"].some((key) => params.get(key));
  const process = params.get("process") || (namesCandidates ? "onboarding" : "");
  const isEmployeeProcess = EMPLOYEE_PROCESSES.includes(process as EmployeeProcessType);
  const back = () => router.push(pathname);

  if (access?.canManage && process === "onboarding") return <NewHireOnboardingWizard onBack={back} />;
  const visible = choices.filter((choice) => access?.canManage || choice.value !== "onboarding");

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 lg:px-8">
      <Button asChild variant="ghost" className="-ml-3 mb-2"><Link href="/people-transitions"><ArrowLeft />People transitions</Link></Button>
      <h1 className="text-2xl font-semibold text-suite-ink">{isEmployeeProcess ? `Request ${process === "exit" ? "an" : "a"} ${PROCESS_LABELS[process].toLowerCase()}` : "Start a process"}</h1>
      <p className="mb-6 mt-1 text-sm text-suite-muted">{isEmployeeProcess ? "HR approves this before anything changes." : "What is happening to this person?"}</p>
      {error ? <Notice tone="danger">{error}</Notice>
        : !access ? <LoadingLine>Checking what you can start</LoadingLine>
        : !access.canRequest ? <Notice>Only HR and line managers can start these processes. Speak to HR if something about your own job is changing.</Notice>
        : isEmployeeProcess ? <EmployeeChangeForm key={process} processType={process as EmployeeProcessType} canManage={access.canManage} seesPay={Boolean(access.pay && access.pay !== "none")} onBack={back} />
        : (
          <ul className="divide-y divide-suite-line rounded-lg border border-suite-line bg-suite-surface">
            {visible.map((choice) => (
              <li key={choice.value}>
                <Link href={`${pathname}?process=${choice.value}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-4 hover:bg-suite-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                  <span className="min-w-0"><span className="block font-semibold text-suite-ink">{PROCESS_LABELS[choice.value]}</span><span className="mt-0.5 block text-sm text-suite-muted">{choice.description}</span></span>
                  <span className="text-xs text-suite-muted">{choice.who}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
