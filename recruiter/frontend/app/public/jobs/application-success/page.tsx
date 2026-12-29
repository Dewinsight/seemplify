'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'

import { PublicJobsShell } from '@/components/public-jobs/PublicJobsShell'
import { Button } from '@/components/ui/button'
import { SENT_APPLICATION_KEY, type SentApplication } from '@/lib/public-jobs'

function ApplicationSent() {
  const jobTitle = useSearchParams().get('jobTitle')
  // The person's email stays in this tab. It is never put in the address.
  const [sent, setSent] = useState<SentApplication | null>(null)
  useEffect(() => {
    try { setSent(JSON.parse(sessionStorage.getItem(SENT_APPLICATION_KEY) || 'null')) } catch { /* the page reads well without it */ }
  }, [])
  const company = sent?.companyName

  return (
    <PublicJobsShell>
      <div className="max-w-xl">
        <h1 className="text-[1.5rem] font-semibold sm:text-[1.875rem]">Application sent</h1>
        <p className="mt-3">
          {jobTitle ? <>Your application for <strong className="font-semibold">{jobTitle}</strong></> : 'Your application'}
          {company ? ` has reached ${company}.` : ' has reached the employer.'}
        </p>
        <h2 className="mt-8 text-lg font-semibold">What happens next</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 marker:text-suite-subtle">
          <li>We will send a confirmation {sent?.email ? <>to <span className="break-all font-medium">{sent.email}</span></> : 'by email'}. Check your spam folder if you do not see it.</li>
          <li>{company || 'The employer'} will contact you by email or phone if they want to take your application further.</li>
        </ul>
        <Button asChild variant="outline" className="mt-8">
          <Link href={sent?.companyId ? `/public/jobs?company=${sent.companyId}` : '/public/jobs'}>See other jobs</Link>
        </Button>
      </div>
    </PublicJobsShell>
  )
}

export default function ApplicationSuccessPage() {
  return <Suspense fallback={<PublicJobsShell><h1 className="text-[1.5rem] font-semibold sm:text-[1.875rem]">Application sent</h1></PublicJobsShell>}><ApplicationSent /></Suspense>
}
