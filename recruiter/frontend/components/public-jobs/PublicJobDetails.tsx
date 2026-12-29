'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

import { BusyMark } from '@/components/BusyMark'
import { PublicJobsShell } from '@/components/public-jobs/PublicJobsShell'
import { ArrowLeft } from '@/components/SeemplifyIcons'
import { Button } from '@/components/ui/button'
import { PublicJobApplicationForm } from '@/components/ui/public-job-application-form'
import { closingText, dateText, departmentName, experienceText, listBlocks, payText, placeText, postedText, type PublicJob } from '@/lib/public-jobs'
import { apiRequest } from '@/services/apiConfig'

function ListSection({ title, text }: { title: string; text?: string }) {
  const blocks = listBlocks(text)
  if (!blocks.length) return null
  return (
    <section>
      <h2 className="text-lg font-semibold">{title}</h2>
      {blocks.map((block, index) => (
        <div key={index} className="mt-3">
          {block.heading && <h3 className="mb-1.5 text-sm font-semibold">{block.heading}</h3>}
          {block.items.length > 0 && (
            <ul className="list-disc space-y-1.5 pl-5 marker:text-suite-subtle">
              {block.items.map((item, position) => <li key={position}>{item}</li>)}
            </ul>
          )}
        </div>
      ))}
    </section>
  )
}

export function PublicJobDetails({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<PublicJob | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [applying, setApplying] = useState(false)

  useEffect(() => {
    const stop = new AbortController()
    setState('loading')
    apiRequest(`/api/jobs/public/${encodeURIComponent(jobId)}`, { skipAuth: true, signal: stop.signal })
      .then(async (response) => {
        if (response.status === 404) return null
        if (!response.ok) throw new Error(`The job could not be loaded (${response.status})`)
        return response.json()
      })
      .then((data) => { if (!stop.signal.aborted) { setJob(data); setState(data ? 'ready' : 'missing') } })
      .catch((error) => { if (!stop.signal.aborted) { console.error(error); setState('failed') } })
    return () => stop.abort()
  }, [jobId, attempt])

  if (state !== 'ready' || !job) {
    return (
      <PublicJobsShell>
        {state === 'loading' ? (
          <p role="status" className="flex items-center gap-2 text-sm text-suite-muted"><BusyMark className="h-4 w-4" />Loading this job</p>
        ) : state === 'missing' ? (
          <div className="max-w-xl">
            <h1 className="text-[1.5rem] font-semibold">This job is no longer open</h1>
            <p className="mt-2 text-suite-muted">The employer has closed it or taken it down.</p>
            <Button asChild className="mt-5"><Link href="/public/jobs">See open jobs</Link></Button>
          </div>
        ) : (
          <div role="alert" className="max-w-xl">
            <h1 className="text-[1.5rem] font-semibold">We could not load this job</h1>
            <p className="mt-2 text-suite-muted">Check your connection, then try again.</p>
            <Button variant="outline" className="mt-5" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>
          </div>
        )}
      </PublicJobsShell>
    )
  }

  const open = job.acceptsApplications !== false
  const company = job.organization?.name
  const skills = (job.skills || '').split(',').map((skill) => skill.trim()).filter(Boolean)
  const facts = [
    ['Pay', payText(job.salary)],
    ['Location', placeText(job)],
    ['Job type', job.type],
    ['Department', departmentName(job)],
    ['Level', job.level],
    ['Experience', experienceText(job.experience)],
    ['Education', job.education],
    ['Openings', job.openings && job.openings > 1 ? String(job.openings) : ''],
    ['Apply by', job.applicationDeadline ? dateText(job.applicationDeadline) : ''],
  ].filter(([, value]) => value)

  return (
    <PublicJobsShell>
      <Link
        href={job.organization?._id ? `/public/jobs?company=${job.organization._id}` : '/public/jobs'}
        className="inline-flex min-h-10 items-center gap-2 text-sm text-suite-muted hover:text-suite-ink"
      >
        <ArrowLeft className="h-4 w-4" />
        {company ? `All jobs at ${company}` : 'All jobs'}
      </Link>

      <header className="mt-3 flex items-start gap-4">
        {job.organization?.logo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={job.organization.logo} alt="" className="h-14 w-14 shrink-0 rounded-lg border border-suite-line bg-suite-surface object-contain" />
        )}
        <div className="min-w-0">
          {company && <p className="text-sm font-medium">{company}{job.organization?.industry && <span className="font-normal text-suite-muted"> · {job.organization.industry}</span>}</p>}
          <h1 className="mt-1 text-[1.5rem] font-semibold sm:text-[1.875rem]">{job.title}</h1>
          <p className="mt-1.5 text-sm text-suite-muted">{[postedText(job.createdAt), open ? closingText(job.applicationDeadline) : ''].filter(Boolean).join(' · ')}</p>
        </div>
      </header>

      <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-12">
        <aside aria-label="Job summary" className="lg:order-2">
          <div className="rounded-lg border border-suite-line bg-suite-surface p-5 lg:sticky lg:top-6">
            {open ? (
              <Button size="lg" className="w-full" onClick={() => setApplying(true)}>Apply for this job</Button>
            ) : (
              <div>
                <p className="font-semibold">Applications have closed</p>
                <p className="mt-1 text-sm text-suite-muted">
                  {job.applicationStatus === 'closed' && job.applicationDeadline
                    ? `The last day to apply was ${dateText(job.applicationDeadline)}.`
                    : 'This job has all the applications it can take.'}
                </p>
              </div>
            )}
            {open && <p className="mt-2 text-center text-xs text-suite-muted">You need your CV. You do not need an account.</p>}
            <dl className="mt-5 divide-y divide-suite-line border-t border-suite-line text-sm">
              {facts.map(([name, value]) => (
                <div key={name} className="flex justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-suite-muted">{name}</dt>
                  <dd className="suite-numbers text-right font-medium">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </aside>

        <article className="max-w-[70ch] space-y-8 text-[0.9375rem] leading-relaxed">
          {job.description && (
            <section>
              <h2 className="text-lg font-semibold">About the job</h2>
              {job.description.split('\n').filter((line) => line.trim()).map((line, index) => <p key={index} className="mt-3">{line}</p>)}
            </section>
          )}
          <ListSection title="What you will do" text={job.responsibilities} />
          <ListSection title="What you need" text={job.requirements} />
          {skills.length > 0 && (
            <section>
              <h2 className="text-lg font-semibold">Skills</h2>
              <p className="mt-3">{skills.join(', ')}</p>
            </section>
          )}
          <ListSection title="Benefits" text={job.benefits} />
          {open && (
            <div className="border-t border-suite-line pt-6 lg:hidden">
              <Button size="lg" className="w-full sm:w-auto" onClick={() => setApplying(true)}>Apply for this job</Button>
            </div>
          )}
        </article>
      </div>

      {applying && <PublicJobApplicationForm jobId={job._id} jobTitle={job.title} companyName={company} companyId={job.organization?._id} onClose={() => setApplying(false)} />}
    </PublicJobsShell>
  )
}
