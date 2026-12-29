import type { Metadata } from 'next'

import { PublicJobDetails } from '@/components/public-jobs/PublicJobDetails'
import { placeText, type PublicJob } from '@/lib/public-jobs'

type Props = { params: Promise<{ jobId: string }> }

/** Gives a shared link the job's own title and summary in WhatsApp, LinkedIn and email. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { jobId } = await params
  const server = process.env.BACKEND_URL || process.env.NEXT_PUBLIC_API_BASE_URL || 'https://api.seemplifyai.com'
  try {
    const response = await fetch(`${server}/api/jobs/public/${encodeURIComponent(jobId)}?countView=false`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return { title: 'Job not available' }
    const job: PublicJob = await response.json()
    const title = job.organization?.name ? `${job.title} at ${job.organization.name}` : job.title
    const summary = (job.description || '').replace(/\s+/g, ' ').trim()
    const description = [`${placeText(job)}. ${job.type}.`, summary].filter(Boolean).join(' ').slice(0, 200)
    return { title, description, openGraph: { title, description, type: 'website' }, twitter: { card: 'summary', title, description } }
  } catch {
    return {} // The page still opens; it only keeps the general title.
  }
}

export default async function PublicJobPage({ params }: Props) {
  const { jobId } = await params
  return <PublicJobDetails jobId={jobId} />
}
