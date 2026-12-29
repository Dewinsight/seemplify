"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Plus, Search } from "@/components/SeemplifyIcons";
import { HiringStatus } from "@/components/hiring/status";
import { LoadingLine, Notice, selectClass } from "@/components/people-transitions/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDay } from "@/services/employeeTransitionService";
import { STATUS, getHiringAccess, listHiringRequests, type HiringAccess, type HiringList } from "@/services/hiringService";

type Scope = "mine" | "review" | "all";
const TABS: Array<[Scope, string]> = [["review", "Waiting for you"], ["mine", "Your requests"], ["all", "All requests"]];
const EMPTY: Record<Scope, [string, string]> = {
  review: ["Nothing is waiting for you", "Requests that need your decision appear here."],
  mine: ["You have not requested a hire yet", "Start with Request for hire. You can save a draft and come back to it."],
  all: ["No requests yet", "Requests from line managers and HR appear here once they are sent."],
};

export default function HiringNeedsPage() {
  const [access, setAccess] = useState<HiringAccess | null>(null);
  const [list, setList] = useState<HiringList | null>(null);
  const [scope, setScope] = useState<Scope | null>(null);
  const [filters, setFilters] = useState({ search: "", status: "", page: 1 });
  const [error, setError] = useState("");

  useEffect(() => {
    // Open on what needs doing: decisions first, then your own, then everything.
    Promise.all([getHiringAccess(), listHiringRequests({ scope: "mine" })]).then(([mayDo, { counts }]) => {
      setAccess(mayDo);
      setScope(counts.review ? "review" : counts.mine || !mayDo.canView ? "mine" : "all");
    }).catch((failure) => setError(failure.message));
  }, []);
  useEffect(() => {
    if (!scope) return;
    let stale = false;
    const wait = setTimeout(() => {
      listHiringRequests({ scope, ...filters }).then((next) => { if (!stale) { setList(next); setError(""); } }).catch((failure) => { if (!stale) setError(failure.message); });
    }, filters.search ? 250 : 0);
    return () => { stale = true; clearTimeout(wait); };
  }, [scope, filters]);

  const filtered = Boolean(filters.search || filters.status);
  const pages = list ? Math.ceil(list.total / list.pageSize) : 1;
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 lg:px-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-suite-ink">Hiring needs</h1>
          <p className="mt-1 text-sm text-suite-muted">Requests to hire, from the first ask to a filled role.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {access?.canManageForm && <Button asChild variant="outline"><Link href="/hiring/form">Edit the form</Link></Button>}
          {access?.canRequest && <Button asChild><Link href="/hiring/new"><Plus />Request for hire</Link></Button>}
        </div>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {!scope || !list ? !error && <LoadingLine>Loading hiring needs</LoadingLine> : (
        <>
          <div role="tablist" aria-label="Which requests" className="mb-4 flex flex-wrap gap-1 border-b border-suite-line">
            {TABS.filter(([key]) => list.counts[key] !== null).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={scope === key} onClick={() => { setScope(key); setFilters({ search: "", status: "", page: 1 }); }}
                className={`-mb-px min-h-10 border-b-2 px-3 text-sm font-medium ${scope === key ? "border-[var(--suite-accent)] text-suite-ink" : "border-transparent text-suite-muted hover:text-suite-ink"}`}>
                {label} <span className="text-suite-muted">{list.counts[key]}</span>
              </button>
            ))}
          </div>
          {(filtered || list.total > 0) && (
            <div className="mb-4 flex flex-wrap gap-3">
              <div className="relative min-w-60 flex-1 sm:max-w-sm">
                <Search className="absolute left-3 top-3 h-4 w-4 text-suite-subtle" />
                <Input aria-label="Search hiring needs" className="pl-9" placeholder="Job title, department, person or number" value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value, page: 1 })} />
              </div>
              {scope !== "review" && (
                <select aria-label="Status" className={`${selectClass} sm:w-52`} value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value, page: 1 })}>
                  <option value="">Every status</option>
                  {Object.entries(STATUS).filter(([key]) => scope === "mine" || key !== "draft").map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}
                </select>
              )}
            </div>
          )}
          {list.requests.length === 0 ? (
            <div className="rounded-lg border border-suite-line bg-suite-surface px-5 py-10 text-center">
              <p className="font-medium text-suite-ink">{filtered ? "Nothing matches" : EMPTY[scope][0]}</p>
              <p className="mt-1 text-sm text-suite-muted">{filtered ? "Try another word or status." : scope === "mine" && !access?.canRequest ? "Line managers and HR can request a hire. Speak to them if your team needs someone." : EMPTY[scope][1]}</p>
            </div>
          ) : (
            <ul className="divide-y divide-suite-line rounded-lg border border-suite-line bg-suite-surface">
              {list.requests.map((request) => (
                <li key={request.id}>
                  <Link href={`/hiring/${request.id}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 hover:bg-suite-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-suite-ink">{request.title || "Untitled draft"}{(request.openings || 1) > 1 && <span className="font-normal text-suite-muted"> ({request.openings} people)</span>}</span>
                      <span className="mt-0.5 block text-sm text-suite-muted">{[request.reference, request.departmentName, scope !== "mine" && request.requesterName, request.submittedAt ? `sent ${formatDay(request.submittedAt)}` : `started ${formatDay(request.createdAt)}`].filter(Boolean).join(", ")}</span>
                    </span>
                    <span className="flex items-center gap-3 text-sm text-suite-muted">
                      {request.priority && ["in_review", "approved"].includes(request.status) && <span>{request.priority}</span>}
                      {request.waitingFor && request.status === "in_review" && scope !== "review" && <span>With {request.waitingFor}</span>}
                      <HiringStatus status={request.status} /><ChevronRight className="h-4 w-4" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between gap-3 text-sm text-suite-muted">
              <span>Page {list.page} of {pages}, {list.total} requests</span>
              <span className="flex gap-2">
                <Button variant="outline" disabled={list.page <= 1} onClick={() => setFilters({ ...filters, page: list.page - 1 })}>Previous</Button>
                <Button variant="outline" disabled={list.page >= pages} onClick={() => setFilters({ ...filters, page: list.page + 1 })}>Next</Button>
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
