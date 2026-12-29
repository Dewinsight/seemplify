import type { JobSummary } from '@/services/jobService'

export type JobSort = 'newest' | 'oldest' | 'title' | 'applications'
export type JobFilters = { search: string; status: string; department: string; location: string; sort: JobSort }

export const STATUS_NAMES: Record<string, string> = { active: 'Active', paused: 'Paused', draft: 'Draft', closed: 'Closed', archived: 'Archived' }

const time = (job: JobSummary) => new Date(job.createdAt || 0).getTime()
const ORDER: Record<JobSort, (left: JobSummary, right: JobSummary) => number> = {
  newest: (left, right) => time(right) - time(left),
  oldest: (left, right) => time(left) - time(right),
  title: (left, right) => left.title.localeCompare(right.title),
  applications: (left, right) => right.applicantCount - left.applicantCount || time(right) - time(left),
}

/** Search, department and location first, so the counts beside each status match what is listed. */
export function narrowJobs(jobs: JobSummary[], { search, department, location }: JobFilters) {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return jobs.filter((job) => {
    if (department && job.department?.name !== department) return false
    if (location && job.location !== location) return false
    const text = [job.title, job.department?.name, job.location, job.type].filter(Boolean).join(' ').toLowerCase()
    return words.every((word) => text.includes(word))
  })
}

export function listJobs(jobs: JobSummary[], filters: JobFilters) {
  return narrowJobs(jobs, filters)
    .filter((job) => !filters.status || job.status === filters.status)
    .sort(ORDER[filters.sort])
}

/** A cell that starts like a formula gets a quote, so a spreadsheet shows it instead of running it. */
const cell = (value: unknown) => {
  const text = String(value ?? '')
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`
}

export function jobsCsv(jobs: JobSummary[], countName: string) {
  const day = (value?: string) => (value ? new Date(value).toISOString().slice(0, 10) : '')
  return [
    ['Title', 'Department', 'Location', 'Type', 'Status', 'Public', countName, 'Posted', 'Deadline'],
    ...jobs.map((job) => [job.title, job.department?.name, job.location, job.type, STATUS_NAMES[job.status] || job.status, job.isPublic ? 'Yes' : 'No', job.applicantCount, day(job.createdAt), day(job.applicationDeadline)]),
  ].map((row) => row.map(cell).join(',')).join('\r\n')
}
