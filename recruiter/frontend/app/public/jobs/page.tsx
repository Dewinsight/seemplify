'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'

import { BusyMark } from '@/components/BusyMark'
import { PublicJobsShell } from '@/components/public-jobs/PublicJobsShell'
import { ChevronLeft, ChevronRight, Filter, Search, X } from '@/components/SeemplifyIcons'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { closingText, departmentName, payText, placeText, postedText, type PublicJob } from '@/lib/public-jobs'
import { apiRequest } from '@/services/apiConfig'

type Choices = { locations: string[]; departments: string[]; types: string[]; companies: { _id: string; name: string }[] }
type Results = { jobs: PublicJob[]; pagination: { total: number; page: number; pages: number }; filters: Choices }

const LISTS = ['location', 'department', 'type', 'company'] as const
const FILTERS = [...LISTS, 'remote'] as const

function FilterGroup({ title, name, choices, chosen, onToggle }: {
  title: string
  name: string
  choices: { value: string; label: string }[]
  chosen: string[]
  onToggle: (value: string) => void
}) {
  if (!choices.length) return null
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold">{title}</legend>
      <div className="max-h-64 overflow-y-auto">
        {choices.map(({ value, label }, index) => {
          const id = `${name}-${index}`
          return (
            <div key={value} className="flex min-h-10 items-center gap-2.5">
              <Checkbox id={id} checked={chosen.includes(value)} onCheckedChange={() => onToggle(value)} />
              <label htmlFor={id} className="flex-1 cursor-pointer py-2 text-sm">{label}</label>
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}

function JobRow({ job, showCompany }: { job: PublicJob; showCompany: boolean }) {
  const pay = payText(job.salary)
  const details = [placeText(job), job.type, departmentName(job)].filter(Boolean)
  return (
    <li className="relative px-4 py-4 hover:bg-suite-surface-muted sm:px-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">
            <Link href={`/public/jobs/${job._id}`} className="after:absolute after:inset-0 hover:text-suite-accent">{job.title}</Link>
          </h2>
          {showCompany && job.organization?.name && <p className="text-sm">{job.organization.name}</p>}
          <p className="text-sm text-suite-muted">{details.join(' · ')}</p>
        </div>
        <div className="shrink-0 text-sm sm:text-right">
          {pay && <p className="suite-numbers font-medium">{pay}</p>}
          <p className="text-suite-muted">
            {job.applicationStatus === 'full' ? 'Not taking more applications' : closingText(job.applicationDeadline) || postedText(job.createdAt)}
          </p>
        </div>
      </div>
    </li>
  )
}

function PublicJobs() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const query = params.toString()

  const [results, setResults] = useState<Results | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [typed, setTyped] = useState(params.get('search') || '')

  /** The address holds the search and filters, so a filtered list can be shared or bookmarked. */
  const change = useCallback((edit: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search)
    next.delete('page')
    edit(next)
    const text = next.toString()
    router.replace(text ? `${pathname}?${text}` : pathname, { scroll: false })
  }, [pathname, router])

  useEffect(() => {
    const wanted = new URLSearchParams()
    const now = new URLSearchParams(query)
    // The [] says each value is whole: "Lagos, Nigeria" is one place.
    LISTS.forEach((name) => now.getAll(name).forEach((value) => wanted.append(`${name}[]`, value)))
    ;['search', 'remote', 'page'].forEach((name) => { if (now.get(name)) wanted.set(name, now.get(name) as string) })

    const stop = new AbortController()
    setState('loading')
    apiRequest(`/api/jobs/public?${wanted}`, { skipAuth: true, signal: stop.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Jobs could not be loaded (${response.status})`)
        return response.json()
      })
      .then((data) => { if (!stop.signal.aborted) { setResults(data); setState('ready') } })
      .catch((error) => { if (!stop.signal.aborted) { console.error(error); setState('failed') } })
    return () => stop.abort()
  }, [query, attempt])

  useEffect(() => {
    const text = typed.trim()
    if (text === (new URLSearchParams(window.location.search).get('search') || '')) return
    const timer = setTimeout(() => change((next) => { if (text) next.set('search', text); else next.delete('search') }), 400)
    return () => clearTimeout(timer)
  }, [typed, change])

  const toggle = (name: string, value: string) => change((next) => {
    const values = next.getAll(name)
    next.delete(name)
    ;(values.includes(value) ? values.filter((item) => item !== value) : [...values, value]).forEach((item) => next.append(name, item))
  })
  const clearFilters = () => change((next) => FILTERS.forEach((name) => next.delete(name)))
  const clearAll = () => { setTyped(''); change((next) => ['search', ...FILTERS].forEach((name) => next.delete(name))) }
  const goToPage = (page: number) => {
    change((next) => { if (page > 1) next.set('page', String(page)) })
    window.scrollTo({ top: 0 })
  }

  const chosen = {
    location: params.getAll('location'),
    department: params.getAll('department'),
    type: params.getAll('type'),
    company: params.getAll('company'),
  }
  const remote = params.get('remote') === 'true'
  const filterCount = LISTS.reduce((sum, name) => sum + chosen[name].length, remote ? 1 : 0)
  const choices = results?.filters
  const company = chosen.company.length === 1 ? choices?.companies.find((item) => item._id === chosen.company[0])?.name : undefined
  // One company has nothing to choose between, unless a shared link already picked it.
  const showCompanies = (choices?.companies.length || 0) > 1 || chosen.company.length > 0
  const total = results?.pagination.total ?? 0
  const page = results?.pagination.page ?? 1
  const pages = results?.pagination.pages ?? 0
  const plain = (values: string[] = []) => values.map((value) => ({ value, label: value }))

  return (
    <PublicJobsShell>
      <h1 className="text-[1.5rem] font-semibold sm:text-[1.875rem]">{company ? `Jobs at ${company}` : 'Open jobs'}</h1>

      <div className="mt-5 max-w-2xl">
        <label htmlFor="job-search" className="mb-1.5 block text-sm font-medium">Search</label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-suite-subtle" />
          <Input
            id="job-search"
            type="search"
            placeholder="Job title or skill"
            value={typed}
            maxLength={200}
            onChange={(event) => setTyped(event.target.value)}
            className="h-11 border-suite-line-strong bg-suite-surface pl-9 [&&&]:!pl-9"
          />
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
        <aside aria-label="Filters">
          <Button
            variant="outline"
            className="w-full bg-suite-surface lg:hidden"
            aria-expanded={filtersOpen}
            aria-controls="job-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            {filtersOpen ? <X /> : <Filter />}
            {filtersOpen ? 'Hide filters' : filterCount ? `Filters (${filterCount})` : 'Filters'}
          </Button>
          <div id="job-filters" className={`${filtersOpen ? 'mt-4 block' : 'hidden'} space-y-6 lg:mt-0 lg:block`}>
            <div className="flex min-h-10 items-center gap-2.5">
              <Checkbox
                id="remote-only"
                checked={remote}
                onCheckedChange={(on) => change((next) => { if (on === true) next.set('remote', 'true'); else next.delete('remote') })}
              />
              <label htmlFor="remote-only" className="flex-1 cursor-pointer py-2 text-sm">Remote jobs only</label>
            </div>
            <FilterGroup title="Location" name="location" choices={plain(choices?.locations)} chosen={chosen.location} onToggle={(value) => toggle('location', value)} />
            <FilterGroup title="Department" name="department" choices={plain(choices?.departments)} chosen={chosen.department} onToggle={(value) => toggle('department', value)} />
            <FilterGroup title="Job type" name="type" choices={plain(choices?.types)} chosen={chosen.type} onToggle={(value) => toggle('type', value)} />
            {showCompanies && (
              <FilterGroup
                title="Company"
                name="company"
                choices={(choices?.companies || []).map((item) => ({ value: item._id, label: item.name }))}
                chosen={chosen.company}
                onToggle={(value) => toggle('company', value)}
              />
            )}
          </div>
        </aside>

        <section aria-label="Jobs" aria-busy={state === 'loading'}>
          <div className="mb-3 flex min-h-10 flex-wrap items-center justify-between gap-x-4">
            <p role="status" className="text-sm text-suite-muted">
              {state === 'loading' ? (
                <span className="inline-flex items-center gap-2"><BusyMark className="h-4 w-4" />Loading jobs</span>
              ) : state === 'ready' ? `${total} ${total === 1 ? 'job' : 'jobs'}` : ''}
            </p>
            {filterCount > 0 && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear filters</Button>}
          </div>

          {state === 'failed' ? (
            <div role="alert" className="rounded-lg border border-suite-line bg-suite-surface px-5 py-8">
              <p className="font-semibold">We could not load the jobs</p>
              <p className="mt-1 text-sm text-suite-muted">Check your connection, then try again.</p>
              <Button variant="outline" className="mt-4" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>
            </div>
          ) : results && results.jobs.length > 0 ? (
            <ul className={`divide-y divide-suite-line overflow-hidden rounded-lg border border-suite-line bg-suite-surface ${state === 'loading' ? 'opacity-60' : ''}`}>
              {results.jobs.map((job) => <JobRow key={job._id} job={job} showCompany={!company} />)}
            </ul>
          ) : state === 'ready' ? (
            <div className="rounded-lg border border-suite-line bg-suite-surface px-5 py-8">
              {filterCount > chosen.company.length || params.get('search') ? (
                <>
                  <p className="font-semibold">No jobs match</p>
                  <p className="mt-1 text-sm text-suite-muted">Try another word, or remove a filter.</p>
                  <Button variant="outline" className="mt-4" onClick={clearAll}>Show all jobs</Button>
                </>
              ) : (
                <>
                  <p className="font-semibold">No open jobs right now</p>
                  <p className="mt-1 text-sm text-suite-muted">New jobs appear here as soon as an employer posts them.</p>
                </>
              )}
            </div>
          ) : null}

          {pages > 1 && state !== 'failed' && (
            <nav aria-label="Pages" className="mt-6 flex items-center justify-between gap-4">
              <Button variant="outline" disabled={page <= 1} onClick={() => goToPage(page - 1)}><ChevronLeft />Previous</Button>
              <p className="text-sm text-suite-muted">Page {page} of {pages}</p>
              <Button variant="outline" disabled={page >= pages} onClick={() => goToPage(page + 1)}>Next<ChevronRight /></Button>
            </nav>
          )}
        </section>
      </div>
    </PublicJobsShell>
  )
}

export default function PublicJobsPage() {
  return <Suspense fallback={<PublicJobsShell><h1 className="text-[1.5rem] font-semibold sm:text-[1.875rem]">Open jobs</h1></PublicJobsShell>}><PublicJobs /></Suspense>
}
