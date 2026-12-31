import type { SeemplifyIcon } from '@/components/SeemplifyIcons'
import {
  BarChart3,
  CalendarDays,
  GraduationCap,
  KeyRound,
  MapPin,
  MessageSquareText,
  Mic2,
  ScanSearch,
  ShieldCheck,
  Target,
  UserRoundCheck,
  WalletCards,
} from '@/components/SeemplifyIcons'
import styles from '../LandingEffects.module.css'

// Every line is something one of the apps does.
const CAPABILITIES: Array<[string, SeemplifyIcon]> = [
  ['Read and match CVs', ScanSearch],
  ['AI interviews', Mic2],
  ['Onboarding tasks', UserRoundCheck],
  ['Leave balances and approvals', CalendarDays],
  ['Goals and appraisals', Target],
  ['Clock in at work', MapPin],
  ['Pay runs with approvals', WalletCards],
  ['Courses and certificates', GraduationCap],
  ['One sign-in', KeyRound],
  ['Roles and permissions', ShieldCheck],
  ['Hiring requests', MessageSquareText],
  ['Employee surveys', BarChart3],
]

export default function CapabilityBand() {
  return (
    <section className={styles.band} aria-labelledby="capability-band-heading">
      <div className="marketing-container">
        <h2 id="capability-band-heading" className={styles.bandKicker}>What you can do in Seemplify</h2>
        <ul className={styles.bandList}>
          {CAPABILITIES.map(([label, Icon]) => (
            <li key={label}>
              <Icon aria-hidden="true" size={16} />
              {label}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
