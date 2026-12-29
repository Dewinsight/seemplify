import type { ReactNode } from 'react'
import Link from 'next/link'

import { ProductMark } from '@/components/ProductMark'

/** The frame around every page an applicant sees. */
export function PublicJobsShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-suite-canvas text-suite-ink">
      <header className="border-b border-suite-line bg-suite-surface">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Link href="/public/jobs" className="flex min-h-10 items-center gap-2.5 font-semibold">
            <ProductMark size={28} />
            Seemplify jobs
          </Link>
          <Link href="/login" className="flex min-h-10 items-center text-sm text-suite-muted hover:text-suite-ink">
            Employer sign in
          </Link>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">{children}</main>
      <footer className="border-t border-suite-line">
        <nav aria-label="Legal" className="mx-auto flex w-full max-w-6xl flex-wrap gap-x-6 px-4 py-4 text-sm text-suite-muted sm:px-6">
          {[['Terms', '/terms'], ['Privacy', '/privacy'], ['Cookies', '/cookies']].map(([label, href]) => (
            <Link key={href} href={href} className="flex min-h-10 items-center hover:text-suite-ink">{label}</Link>
          ))}
        </nav>
      </footer>
    </div>
  )
}
