"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { TourProvider, useTour, type StepType } from "@reactour/tour"

import { BusyMark } from "@/components/BusyMark"
import { Bot, Download, Edit, Eye, Link2, MoreHorizontal, Plus, Search, Trash2 } from "@/components/SeemplifyIcons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { StatusToggle } from "@/components/ui/status-toggle"
import { toast } from "@/components/ui/use-toast"
import { useFeatureFlags } from "@/context/FeatureFlagsContext"
import { useOrganization } from "@/context/OrganizationContext"
import { useJobWorkspace } from "@/hooks/use-job-workspace"
import { copyLink } from "@/lib/copy-link"
import { jobsCsv, listJobs, narrowJobs, STATUS_NAMES, type JobFilters, type JobSort } from "@/lib/job-list"
import { closingText, dateText } from "@/lib/public-jobs"
import { bulkDeleteJobs, getJobSummaries, type JobSummary } from "@/services/jobService"

const NO_FILTERS: JobFilters = { search: "", status: "", department: "", location: "", sort: "newest" }
const PAGE = 50
const names = (values: (string | undefined)[]) => [...new Set(values.filter((value): value is string => Boolean(value)))].sort((left, right) => left.localeCompare(right))

function FilterSelect({ label, all, value, options, onChange }: {
  label: string
  all?: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  return (
    <Select value={value || "all"} onValueChange={(next) => onChange(next === "all" ? "" : next)}>
      <SelectTrigger aria-label={label} className="h-10 w-full border-suite-line-strong bg-suite-surface md:w-44">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {all && <SelectItem value="all">{all}</SelectItem>}
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function JobsList() {
  const workspace = useJobWorkspace()
  const { currentOrganization } = useOrganization()
  const { isFeatureEnabled } = useFeatureFlags()
  const { setCurrentStep, setIsOpen } = useTour()

  const noun = workspace.assessment ? "assessment" : "job"
  const count = (total: number) => `${total} ${noun}${total === 1 ? "" : "s"}`
  const peopleName = workspace.assessment ? "Employees" : "Applications"

  const [jobs, setJobs] = useState<JobSummary[]>([])
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading")
  const [filters, setFilters] = useState<JobFilters>(NO_FILTERS)
  const [shown, setShown] = useState(PAGE)
  const [picked, setPicked] = useState<string[]>([])
  const [toDelete, setToDelete] = useState<JobSummary[]>([])
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setState("loading")
    try {
      setJobs(await getJobSummaries(workspace.workflowType))
      setState("ready")
    } catch (error) {
      console.error("Jobs could not be loaded:", error)
      setState("failed")
    }
  }, [workspace.workflowType])

  useEffect(() => { void load() }, [load, currentOrganization?._id])

  const change = (next: Partial<JobFilters>) => { setFilters((now) => ({ ...now, ...next })); setShown(PAGE) }
  const narrowed = narrowJobs(jobs, filters)
  const listed = listJobs(jobs, filters)
  const visible = listed.slice(0, shown)
  // Only what is on screen can be acted on, so a filter never leaves a hidden job selected.
  const selected = visible.filter((job) => picked.includes(job._id))
  const filtering = Boolean(filters.search.trim() || filters.status || filters.department || filters.location)
  const statuses = ["active", "paused", "draft", "closed", "archived"].filter((status) =>
    ["active", "paused", "draft", "closed"].includes(status) || jobs.some((job) => job.status === status))

  // Staff assessments are never listed publicly, so that workspace has no careers page.
  const careersPath = !workspace.assessment && currentOrganization?._id ? `/public/jobs?company=${currentOrganization._id}` : null

  const copyPublicLink = (job: JobSummary) => copyLink(`/public/jobs/${job._id}`, {
    title: "Public link copied",
    note: job.status === "active" ? `Anyone with it can apply for ${job.title}.` : `It will work once this ${noun} is active.`,
  })

  const download = () => {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([`\uFEFF${jobsCsv(selected, peopleName)}`], { type: "text/csv;charset=utf-8" }))
    link.download = `${noun}s.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

  const confirmDelete = async () => {
    setDeleting(true)
    try {
      const result = await bulkDeleteJobs(toDelete.map((job) => job._id))
      const gone = new Set(result.results.filter((item) => item.success).map((item) => item.id))
      setJobs((now) => now.filter((job) => !gone.has(job._id)))
      setPicked((now) => now.filter((id) => !gone.has(id)))
      setToDelete([])
      if (gone.size) toast({ title: `${count(gone.size)} deleted` })
      if (result.failed) toast({ title: `${count(result.failed)} could not be deleted`, description: "Refresh the page, then try again.", variant: "destructive" })
    } catch (error) {
      console.error("Delete failed:", error)
      toast({ title: `Nothing was deleted`, description: "Check your connection, then try again.", variant: "destructive" })
    } finally {
      setDeleting(false)
    }
  }

  const peopleAffected = toDelete.reduce((total, job) => total + job.applicantCount, 0)
  const columns = "md:grid-cols-[1.25rem_minmax(0,1fr)_8rem_6.5rem_12rem_2.5rem]"

  return (
    <div className="min-h-screen bg-suite-canvas px-4 py-6 text-suite-ink sm:px-6 lg:px-8 lg:py-8">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <h1 className="text-[1.5rem] font-semibold">{workspace.assessment ? "Employee assessments" : "Jobs"}</h1>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" className="hidden md:inline-flex" onClick={() => { setCurrentStep(0); setIsOpen(true) }}>Take a tour</Button>
            {careersPath && (
              <Button variant="outline" className="flex-1 md:flex-none" onClick={() => copyLink(careersPath, {
                title: "Careers page link copied",
                note: jobs.some((job) => job.isPublic && job.status === "active")
                  ? `It shows every public job at ${currentOrganization?.name}.`
                  : "Only jobs you make public appear there.",
              })}>
                <Link2 />
                Copy careers page link
              </Button>
            )}
            <Button asChild className="flex-1 md:flex-none" data-tutorial="create-job-btn">
              <Link href={workspace.path("/jobs/new")}><Plus />{workspace.assessment ? "New assessment" : "Post a job"}</Link>
            </Button>
          </div>
        </div>

        <div className="mt-6 space-y-3" data-tutorial="search-filter-section">
          <div role="group" aria-label="Status" className="flex flex-wrap gap-1">
            {["", ...statuses].map((status) => {
              const total = status ? narrowed.filter((job) => job.status === status).length : narrowed.length
              const chosen = filters.status === status
              return (
                <Button key={status || "all"} variant="ghost" aria-pressed={chosen} onClick={() => change({ status })}
                  className={chosen ? "bg-suite-accent-soft text-suite-accent hover:bg-suite-accent-soft hover:text-suite-accent" : "text-suite-muted"}>
                  {status ? STATUS_NAMES[status] : "All"}
                  {state === "ready" && <span className="suite-numbers">{total}</span>}
                </Button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 md:flex">
            <div className="relative col-span-2 md:min-w-0 md:flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-suite-subtle" />
              <Input
                type="search"
                aria-label={`Search ${noun}s`}
                placeholder="Title, department or location"
                value={filters.search}
                onChange={(event) => change({ search: event.target.value })}
                className="h-10 border-suite-line-strong bg-suite-surface pl-9 [&&&]:!pl-9"
              />
            </div>
            <FilterSelect label="Department" all="All departments" value={filters.department} onChange={(department) => change({ department })}
              options={names(jobs.map((job) => job.department?.name)).map((name) => ({ value: name, label: name }))} />
            <FilterSelect label="Location" all="All locations" value={filters.location} onChange={(location) => change({ location })}
              options={names(jobs.map((job) => job.location)).map((name) => ({ value: name, label: name }))} />
            <div className="col-span-2">
              <FilterSelect label="Sort by" value={filters.sort} onChange={(sort) => change({ sort: sort as JobSort })}
                options={[{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }, { value: "title", label: "Title, A to Z" }, { value: "applications", label: `Most ${peopleName.toLowerCase()}` }]} />
            </div>
          </div>
        </div>

        <div className="mt-5" data-tutorial="jobs-table">
          {state === "loading" ? (
            <p role="status" className="flex min-h-24 items-center gap-2 text-sm text-suite-muted"><BusyMark className="h-4 w-4" />Loading {noun}s</p>
          ) : state === "failed" ? (
            <div role="alert" className="rounded-lg border border-suite-line bg-suite-surface px-5 py-8">
              <p className="font-semibold">We could not load your {noun}s</p>
              <p className="mt-1 text-sm text-suite-muted">Check your connection, then try again.</p>
              <Button variant="outline" className="mt-4" onClick={() => void load()}>Try again</Button>
            </div>
          ) : !listed.length ? (
            <div className="rounded-lg border border-suite-line bg-suite-surface px-5 py-8">
              {filtering ? (
                <>
                  <p className="font-semibold">No {noun}s match</p>
                  <p className="mt-1 text-sm text-suite-muted">Try another word, or remove a filter.</p>
                  <Button variant="outline" className="mt-4" onClick={() => change({ ...NO_FILTERS, sort: filters.sort })}>Show all {noun}s</Button>
                </>
              ) : (
                <>
                  <p className="font-semibold">No {noun}s yet</p>
                  <p className="mt-1 text-sm text-suite-muted">
                    {workspace.assessment ? "Assessments you create appear here, with the employees taking part." : "Jobs you post appear here, with the number of people who applied."}
                  </p>
                  <Button asChild className="mt-4"><Link href={workspace.path("/jobs/new")}><Plus />{workspace.assessment ? "New assessment" : "Post a job"}</Link></Button>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-suite-line bg-suite-surface">
                <div className={`grid min-h-12 grid-cols-[1.25rem_minmax(0,1fr)] items-center gap-x-3 border-b border-suite-line px-4 text-[0.8125rem] font-medium text-suite-muted ${selected.length ? "" : columns}`}>
                  <Checkbox
                    aria-label={`Select all ${noun}s shown`}
                    checked={selected.length === visible.length ? true : selected.length ? "indeterminate" : false}
                    onCheckedChange={(on) => setPicked(on === true ? visible.map((job) => job._id) : [])}
                  />
                  {selected.length ? (
                    <div className="flex flex-wrap items-center gap-x-2 py-1">
                      <span role="status" className="mr-auto text-suite-ink">{selected.length} selected</span>
                      <Button variant="ghost" onClick={download}><Download />Download list</Button>
                      <Button variant="ghost" className="text-suite-danger hover:text-suite-danger" onClick={() => setToDelete(selected)}><Trash2 />Delete</Button>
                    </div>
                  ) : (
                    <>
                      <span className="md:hidden">Select all</span>
                      <span className="hidden md:block">{workspace.assessment ? "Assessment" : "Job"}</span>
                      <span className="hidden md:block">Status</span>
                      <span className="hidden text-right md:block">{peopleName}</span>
                      <span className="hidden md:block md:pl-6">Posted</span>
                    </>
                  )}
                </div>
                <ul className="divide-y divide-suite-line">
                  {visible.map((job) => {
                    const details = [job.department?.name, job.remote ? `${job.location} (remote)` : job.location, job.type].filter(Boolean).join(" · ")
                    const deadline = job.status === "closed" ? "" : closingText(job.applicationDeadline)
                    return (
                      <li key={job._id} className={`grid grid-cols-[1.25rem_minmax(0,1fr)_2.5rem] items-start gap-x-3 gap-y-2 px-4 py-3 hover:bg-suite-surface-muted md:items-center ${columns}`}>
                        <Checkbox
                          className="mt-1 md:mt-0"
                          aria-label={`Select ${job.title}`}
                          checked={picked.includes(job._id)}
                          onCheckedChange={(on) => setPicked((now) => (on === true ? [...now, job._id] : now.filter((id) => id !== job._id)))}
                        />
                        <div className="min-w-0">
                          <Link href={`${workspace.basePath}/${job._id}`} className="font-medium hover:text-suite-accent">{job.title}</Link>
                          <p className="text-[0.8125rem] text-suite-muted">{details}</p>
                        </div>
                        <div className="col-start-2 row-start-2 md:col-start-auto md:row-start-auto">
                          {job.status === "active" || job.status === "paused" ? (
                            <StatusToggle key={job.status} jobId={job._id} currentStatus={job.status}
                              onStatusChange={(status) => setJobs((now) => now.map((item) => (item._id === job._id ? { ...item, status } : item)))} />
                          ) : <span className="text-sm text-suite-muted">{STATUS_NAMES[job.status] || job.status}</span>}
                        </div>
                        <p className="suite-numbers col-start-2 text-sm md:col-start-auto md:text-right" data-tutorial="applications-count">
                          {job.applicantCount}<span className="md:sr-only"> {peopleName.toLowerCase().replace(/s$/, job.applicantCount === 1 ? "" : "s")}</span>
                        </p>
                        <p className="col-start-2 text-[0.8125rem] text-suite-muted md:col-start-auto md:pl-6">
                          {/* A phone shows one date: the deadline when there is one. */}
                          <span className={deadline ? "hidden md:block" : ""}><span className="md:hidden">Posted </span>{dateText(job.createdAt)}</span>
                          {deadline && <span className="md:block">{deadline}</span>}
                        </p>
                        <div className="col-start-3 row-start-1 md:col-start-auto md:row-start-auto">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label={`Actions for ${job.title}`} data-tutorial="job-actions"><MoreHorizontal /></Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem asChild><Link href={`${workspace.basePath}/${job._id}`}><Eye className="h-4 w-4" />View details</Link></DropdownMenuItem>
                              <DropdownMenuItem asChild><Link href={`${workspace.basePath}/${job._id}/edit`}><Edit className="h-4 w-4" />Edit {noun}</Link></DropdownMenuItem>
                              {isFeatureEnabled("aiInterviews") && (
                                <DropdownMenuItem asChild><Link href={`/ai-interviews?jobId=${job._id}`}><Bot className="h-4 w-4" />Create AI interview</Link></DropdownMenuItem>
                              )}
                              {job.isPublic && <DropdownMenuItem onClick={() => copyPublicLink(job)}><Link2 className="h-4 w-4" />Copy public link</DropdownMenuItem>}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem className="text-suite-danger focus:text-suite-danger" onClick={() => setToDelete([job])}><Trash2 className="h-4 w-4" />Delete {noun}</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
              <div className="mt-3 flex min-h-10 flex-wrap items-center justify-between gap-3 text-sm text-suite-muted">
                <p role="status">{visible.length < listed.length ? `Showing ${visible.length} of ${count(listed.length)}` : count(listed.length)}</p>
                {visible.length < listed.length && <Button variant="outline" onClick={() => setShown((now) => now + PAGE)}>Show more</Button>}
              </div>
            </>
          )}
        </div>
      </div>

      <Dialog open={toDelete.length > 0} onOpenChange={(open) => { if (!open && !deleting) setToDelete([]) }}>
        <DialogContent className="grid w-[calc(100%-2rem)] max-w-md rounded-xl bg-suite-surface" showCloseButton={!deleting}>
          <DialogHeader className="pr-6 text-left">
            <DialogTitle>{toDelete.length === 1 ? `Delete ${toDelete[0].title}?` : `Delete ${count(toDelete.length)}?`}</DialogTitle>
            <DialogDescription>
              {peopleAffected > 0
                ? `This also removes the hiring stages and notes for ${peopleAffected} ${peopleAffected === 1 ? "person" : "people"}. `
                : ""}
              You cannot undo this.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button variant="outline" disabled={deleting} onClick={() => setToDelete([])}>Keep {toDelete.length === 1 ? "it" : "them"}</Button>
            <Button variant="destructive" busy={deleting} onClick={confirmDelete}>Delete {toDelete.length === 1 ? noun : count(toDelete.length)}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default function JobsPage() {
  const workspace = useJobWorkspace()
  const steps: StepType[] = [
    { selector: "[data-tutorial='jobs-table']", content: workspace.copy("Every job is listed here, with its status, how many people applied and when it closes."), position: "top" },
    { selector: "[data-tutorial='create-job-btn']", content: workspace.copy("Start here to post a job."), position: "bottom" },
    { selector: "[data-tutorial='search-filter-section']", content: "Search, filter and sort the list here. The numbers show how many are in each status.", position: "bottom" },
    { selector: "[data-tutorial='applications-count']", content: workspace.copy("This is how many people applied. Open the job to see them."), position: "top" },
    { selector: "[data-tutorial='job-actions']", content: workspace.copy("Open this menu to edit the job, copy its public link or delete it."), position: "left" },
  ]
  return (
    <TourProvider
      steps={steps}
      scrollSmooth
      onClickMask={() => {}}
      styles={{
        popover: (base) => ({ ...base, zIndex: 2147483000, pointerEvents: "auto", maxWidth: 420 }),
        maskWrapper: (base) => ({ ...base, zIndex: 2147482000 }),
        maskArea: (base) => ({ ...base, pointerEvents: "none" }),
      }}
    >
      <JobsList />
    </TourProvider>
  )
}
