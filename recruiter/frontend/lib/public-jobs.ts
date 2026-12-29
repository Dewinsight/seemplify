export type PublicJob = {
  _id: string
  title: string
  department?: { _id: string; name: string } | string | null
  location: string
  type: string
  level: string
  description?: string
  requirements?: string
  responsibilities?: string
  skills?: string
  experience?: string
  education?: string
  salary?: { min?: number; max?: number; currency?: string; period?: string }
  benefits?: string
  remote?: boolean
  openings?: number
  applicationDeadline?: string
  createdAt: string
  acceptsApplications?: boolean
  applicationStatus?: 'accepting' | 'full' | 'closed'
  organization?: { _id: string; name: string; logo?: string; industry?: string; website?: string } | null
}

const SYMBOLS: Record<string, string> = { NGN: '₦', USD: '$', EUR: '€', GBP: '£' }
const PERIODS: Record<string, string> = { hourly: 'an hour', monthly: 'a month', annually: 'a year' }

export function payText(salary: PublicJob['salary']): string {
  if (!salary || (!salary.min && !salary.max)) return ''
  const currency = salary.currency || ''
  const money = (value: number) => `${SYMBOLS[currency] || (currency ? `${currency} ` : '')}${value.toLocaleString('en')}`
  const period = PERIODS[salary.period || ''] ? ` ${PERIODS[salary.period || '']}` : ''
  if (salary.min && salary.max && salary.min !== salary.max) return `${money(salary.min)} to ${money(salary.max)}${period}`
  if (salary.min && !salary.max) return `From ${money(salary.min)}${period}`
  if (!salary.min && salary.max) return `Up to ${money(salary.max)}${period}`
  return `${money(salary.min as number)}${period}`
}

/** Deadlines are saved as a date only, so they are read in UTC to keep the same day everywhere. */
export const dateText = (value: string) =>
  new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export function closingText(deadline?: string, now = Date.now()): string {
  if (!deadline) return ''
  const day = 24 * 60 * 60 * 1000
  const daysLeft = Math.floor(new Date(deadline).getTime() / day) - Math.floor(now / day)
  if (Number.isNaN(daysLeft)) return ''
  if (daysLeft < 0) return `Closed ${dateText(deadline)}`
  if (daysLeft === 0) return 'Closes today'
  if (daysLeft === 1) return 'Closes tomorrow'
  if (daysLeft <= 7) return `Closes in ${daysLeft} days`
  return `Closes ${dateText(deadline)}`
}

export function postedText(createdAt: string, now = Date.now()): string {
  const days = Math.floor((now - new Date(createdAt).getTime()) / (24 * 60 * 60 * 1000))
  if (Number.isNaN(days)) return ''
  if (days <= 0) return 'Posted today'
  if (days === 1) return 'Posted yesterday'
  if (days < 30) return `Posted ${days} days ago`
  return `Posted ${dateText(createdAt)}`
}

export function experienceText(value?: string): string {
  const text = (value || '').trim()
  if (/^\d+\s*[-–]\s*\d+$/.test(text)) return `${text.replace(/\s*[-–]\s*/, ' to ')} years`
  if (/^\d+\s*\+$/.test(text)) return `${text.replace(/\s*\+$/, '')} years or more`
  return text
}

export const departmentName = (job: PublicJob) =>
  typeof job.department === 'string' ? job.department : job.department?.name || ''

export const placeText = (job: PublicJob) => (job.remote ? `${job.location} (remote)` : job.location)

export type TextBlock = { heading: string; items: string[] }

/** Employers type lists as plain lines. A line that ends in a colon starts a new group. */
export function listBlocks(text?: string): TextBlock[] {
  const blocks: TextBlock[] = []
  for (const raw of (text || '').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (/:$/.test(line) && !/^[•\-*]\s/.test(line)) {
      blocks.push({ heading: line.replace(/:$/, ''), items: [] })
      continue
    }
    if (!blocks.length) blocks.push({ heading: '', items: [] })
    blocks[blocks.length - 1].items.push(line.replace(/^[•\-*]\s*/, ''))
  }
  return blocks
}

export const SENT_APPLICATION_KEY = 'seemplify_sent_application'
export type SentApplication = { email: string; companyName?: string; companyId?: string }
