'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ArrowLeft, FileUp, Search } from '@/components/SeemplifyIcons';

import { BusyMark } from '@/components/BusyMark';
import { fieldClass } from '@/components/payTemplates/draft';
import { listPaySetupEmployees, PaySetupSummary, STATE_LABELS, toPaySetupError } from '@/lib/paySetup';
import { countryName } from '@/lib/payTemplates';

type Show = 'all' | 'unassigned' | 'attention' | 'ready';
const SHOW: Array<[Show, string]> = [['all', 'Everyone'], ['unassigned', 'No pay template'], ['attention', 'Needs attention'], ['ready', 'Ready']];
const PAGE = 50;

const matches = (person: PaySetupSummary, show: Show) => (
  show === 'all' || (show === 'attention' ? !['ready', 'unassigned'].includes(person.state) : person.state === show));

/** Who is paid by which pay template, and who still needs one. */
export default function StaffPayPage() {
  const { data, error, isLoading, mutate } = useSWR('pay-setup:employees', listPaySetupEmployees, { dedupingInterval: 0 });
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    const asked = new URLSearchParams(window.location.search).get('show');
    if (SHOW.some(([key]) => key === asked)) setShow(asked as Show);
  }, []);

  const found = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (data || []).filter((person) => matches(person, show)
      && (!words || [person.name, person.email, person.employeeId, person.department, person.template?.name].some((value) => value?.toLowerCase().includes(words))));
  }, [data, query, show]);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link href="/dashboard" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Dashboard
          </Link>
          <h1 className="text-2xl font-semibold text-zinc-100">Staff pay</h1>
          <p className="mt-1 max-w-2xl text-sm text-zinc-400">Choose each person’s pay template and enter their pay. Only people marked Ready can be paid in a run.</p>
        </div>
        <Link href="/admin/employees/pay-import" className="inline-flex min-h-11 shrink-0 items-center gap-2 self-start rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 sm:self-auto">
          <FileUp className="h-4 w-4" aria-hidden="true" /> Import from CSV
        </Link>
      </div>

      {error ? (
        <div role="alert" className="rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100">
          {toPaySetupError(error, 'Staff could not be loaded.').message}{' '}
          <button type="button" onClick={() => void mutate()} className="font-medium underline underline-offset-2">Try again</button>
        </div>
      ) : isLoading || !data ? (
        <p role="status" className="flex items-center gap-2 text-sm text-zinc-400"><BusyMark className="h-4 w-4" aria-hidden="true" /> Loading staff</p>
      ) : data.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-700 px-4 py-10 text-center text-sm text-zinc-400">No staff yet. People show here once they are added to your organisation and their country is known.</p>
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_14rem]">
            <div>
              <label htmlFor="staff-search" className="text-sm font-medium text-zinc-200">Search</label>
              <div className="relative mt-1.5">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                <input id="staff-search" type="search" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} placeholder="Name, email, employee ID or template" className={`${fieldClass} min-h-11 !pl-9`} />
              </div>
            </div>
            <div>
              <label htmlFor="staff-show" className="text-sm font-medium text-zinc-200">Show</label>
              <select id="staff-show" value={show} onChange={(event) => { setShow(event.target.value as Show); setLimit(PAGE); }} className={`${fieldClass} mt-1.5 min-h-11`}>
                {SHOW.map(([key, label]) => <option key={key} value={key}>{label} ({data.filter((person) => matches(person, key)).length})</option>)}
              </select>
            </div>
          </div>
          <p role="status" className="mb-3 text-sm text-zinc-400">{found.length} of {data.length} {data.length === 1 ? 'person' : 'people'}</p>
          {found.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-700 px-4 py-10 text-center text-sm text-zinc-400">Nobody matches. Change the search or show everyone.</p>
          ) : (
            <ul className="divide-y divide-zinc-800 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
              {found.slice(0, limit).map((person) => (
                <li key={person.userId} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium text-zinc-100">{person.name || person.email || person.userId}</p>
                    <p className="break-words text-xs text-zinc-400">{[person.employeeId, person.department].filter(Boolean).join(' · ') || person.email}</p>
                  </div>
                  <div className="min-w-0 sm:w-72">
                    <p className="break-words text-sm text-zinc-200">{person.template ? person.template.name : 'No pay template'}</p>
                    <p className="text-xs text-zinc-400">
                      {person.template ? [person.template.countryCode ? countryName(person.template.countryCode) : '', person.template.currency].filter(Boolean).join(' · ') : 'Not paid in any run'}
                      {person.state !== 'unassigned' ? <span className={person.state === 'ready' ? 'text-emerald-300' : 'text-amber-300'}> · {STATE_LABELS[person.state]}</span> : null}
                    </p>
                  </div>
                  <Link href={`/admin/employees/${encodeURIComponent(person.userId)}/pay-setup`} aria-label={`${person.template ? 'Edit pay' : 'Set up pay'} for ${person.name || person.email || person.userId}`} className="inline-flex min-h-10 shrink-0 items-center justify-center self-start rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 sm:w-32 sm:self-auto">
                    {person.template ? 'Edit pay' : 'Set up pay'}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {found.length > limit ? (
            <button type="button" onClick={() => setLimit((current) => current + PAGE)} className="mt-4 inline-flex min-h-11 items-center rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-200 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
              Show {Math.min(PAGE, found.length - limit)} more
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
