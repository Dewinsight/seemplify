"use client";

import { useEffect, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { BusyMark } from "@/components/BusyMark";
import { quickLinkPending } from "@/components/QuickLink";
import { Button } from "@/components/ui/button";
import { useRecruiterAccess, type RecruiterAccess, type RecruiterArea } from "@/components/use-recruiter-access";
import { getIdpBaseUrl } from "@/utils/env";

const AREAS: Array<[string, RecruiterArea]> = [
  ["/dashboard", "dashboard"],
  ["/analytics", "dashboard"],
  ["/assistant", "candidates"],
  ["/candidates", "candidates"],
  ["/bulk-upload", "candidates"],
  ["/cv-processing", "candidates"],
  ["/employee-assessments", "candidates"],
  ["/ai-interviews", "candidates"],
  ["/jobs", "jobs"],
  ["/interviews", "interviews"],
  ["/calendar", "interviews"],
];

const areaFor = (pathname: string) => AREAS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1];

/** Where someone without the Recruiter dashboard starts. */
const startPage = (access: RecruiterAccess) => (access.interviews ? "/calendar" : "/people-transitions");

export function RecruiterAreaGate({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const area = areaFor(pathname);
  const { access, error } = useRecruiterAccess(Boolean(area));
  const elsewhere = area === "dashboard" && pathname === "/dashboard" && access && !access.dashboard ? startPage(access) : "";

  useEffect(() => {
    if (!elsewhere) return;
    // Signing in passes through the dashboard on the way to a Quick Access
    // page, so let that finish first.
    let timer: number | undefined;
    const move = () => {
      if (quickLinkPending()) timer = window.setTimeout(move, 300);
      else router.replace(elsewhere);
    };
    move();
    return () => window.clearTimeout(timer);
  }, [elsewhere, router]);

  // The server refuses anything this person may not see, so a failed check
  // shows the page and its own error instead of blocking everyone.
  if (!area || error || access?.[area]) return <>{children}</>;
  if (!access || elsewhere) {
    return (
      <div role="status" className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground">
        <BusyMark className="mr-2 h-4 w-4" />
        Opening the page…
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-16 text-center sm:px-6">
      <h1 className="text-2xl font-semibold text-foreground">This part of Recruiter is not open to you</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Your role does not include it. If you need it, ask an administrator or HR to open it for you.
      </p>
      <Button asChild variant="outline" className="mt-6">
        <a href={getIdpBaseUrl()}>Go to your apps</a>
      </Button>
    </div>
  );
}
