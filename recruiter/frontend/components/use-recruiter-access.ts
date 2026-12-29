"use client";

import { useEffect, useState } from "react";
import { useOrganization } from "@/context/OrganizationContext";
import { apiRequest } from "@/services/apiConfig";

export type RecruiterArea = "dashboard" | "hiring" | "candidates" | "jobs" | "interviews";
export type RecruiterAccess = Record<RecruiterArea, boolean>;

let saved: { organizationId: string; request: Promise<RecruiterAccess> } | null = null;

function load(organizationId: string) {
  if (saved?.organizationId === organizationId) return saved.request;
  const request = apiRequest("/api/hiring/access").then(async (response) => {
    const body = await response.json();
    if (!response.ok) throw new Error(body.msg || "We could not check your access.");
    const { recruiter, canRequest, canView } = body.data ?? body;
    return {
      dashboard: recruiter.candidates && recruiter.jobs,
      hiring: canRequest || canView,
      candidates: recruiter.candidates,
      jobs: recruiter.jobs,
      interviews: recruiter.interviews,
    };
  });
  saved = { organizationId, request };
  request.catch(() => { saved = null; });
  return request;
}

/** Which parts of Recruiter to show. `null` while it loads. The server checks again on every request. */
export function useRecruiterAccess(enabled = true) {
  const { currentOrganization } = useOrganization();
  const organizationId = String(currentOrganization?._id || "");
  const [result, setResult] = useState<{ organizationId: string; access: RecruiterAccess | null; error: string } | null>(null);
  useEffect(() => {
    if (!enabled || !organizationId) return;
    let current = true;
    load(organizationId)
      .then((access) => current && setResult({ organizationId, access, error: "" }))
      .catch((failure) => current && setResult({ organizationId, access: null, error: failure.message }));
    return () => { current = false; };
  }, [enabled, organizationId]);
  const settled = result?.organizationId === organizationId ? result : null;
  return { access: settled?.access ?? null, error: settled?.error ?? "" };
}
