"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "@/components/SeemplifyIcons";
import { HiringRequestForm } from "@/components/hiring/request-form";
import { LoadingLine, Notice } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { getHiringForm, getHiringOptions, type FormSection, type HiringOptions } from "@/services/hiringService";

export default function RequestForHirePage() {
  const router = useRouter();
  const [ready, setReady] = useState<{ form: { version: number; sections: FormSection[]; approvalSteps: Array<{ name: string }> }; options: HiringOptions } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([getHiringForm(), getHiringOptions()]).then(([form, options]) => setReady({ form, options })).catch((failure) => setError(failure.message));
  }, []);
  return (
    <div className="mx-auto max-w-4xl px-4 py-6 lg:px-8">
      <Button asChild variant="ghost" className="-ml-3 mb-2"><Link href="/hiring"><ArrowLeft />Hiring needs</Link></Button>
      <h1 className="text-2xl font-semibold text-suite-ink">Request for hire</h1>
      <p className="mb-6 mt-1 text-sm text-suite-muted">{ready ? `Say who you need and why. It goes to: ${ready.form.approvalSteps.map((step) => step.name).join(", then ")}.` : "Say who you need and why."}</p>
      {error ? <Notice tone="danger">{error}</Notice> : ready ? <HiringRequestForm {...ready} onCancel={() => router.push("/hiring")} /> : <LoadingLine>Loading the form</LoadingLine>}
    </div>
  );
}
