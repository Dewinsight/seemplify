import Link from 'next/link'
import type { ReactNode } from 'react'
import { ArrowRight } from '@/components/SeemplifyIcons'

interface SuiteCardProps {
  href: string
  name: string
  description: string
  status?: string
  icon: ReactNode
}

/** One app in the home page grid. The whole card is the link. */
export default function SuiteCard({ href, name, description, status, icon }: SuiteCardProps) {
  return (
    <Link href={href} className="marketing-suite-card">
      <div className="marketing-suite-card__topline">
        {icon}
        {status ? <span>{status}</span> : null}
      </div>
      <h3>{name}</h3>
      <p>{description}</p>
      <span className="marketing-suite-card__link">
        Explore {name} <ArrowRight aria-hidden="true" size={15} />
      </span>
    </Link>
  )
}
