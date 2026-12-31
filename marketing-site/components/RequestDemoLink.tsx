import type { ReactNode } from 'react'
import { siteConfig } from '@/app/site-config'

interface RequestDemoLinkProps {
  children?: ReactNode
  className?: string
  trackingLabel?: string
}

/** Opens the Google Calendar booking page, which asks for the person's details and a time. */
export default function RequestDemoLink({
  children = 'Request a demo',
  className = 'marketing-button marketing-button--secondary',
  trackingLabel = 'book-demo',
}: RequestDemoLinkProps) {
  return (
    <a
      href={siteConfig.demoBookingUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      data-track-cta={trackingLabel}
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

/** For people who want a demo but cannot find a time that works. */
export function DemoEmailNote({ className }: { className?: string }) {
  return (
    <p className={['marketing-demo-note', className].filter(Boolean).join(' ')}>
      No demo time that suits you? <a href={`mailto:${siteConfig.contactEmail}`}>Email us</a>.
    </p>
  )
}
