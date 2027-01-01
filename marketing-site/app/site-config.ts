export const siteConfig = {
  name: 'Seemplify',
  shortName: 'Seemplify',
  url: (process.env.NEXT_PUBLIC_SITE_URL || 'https://seemplifyai.com').replace(/\/$/, ''),
  idpBaseUrl: (process.env.NEXT_PUBLIC_IDP_BASE_URL || 'https://auth.seemplifyai.com').replace(/\/$/, ''),
  title: 'HR software for hiring, people and payroll | Seemplify',
  description:
    'Hire, manage and pay your people in one place. Seemplify brings recruiting, onboarding, leave, time, performance, payroll, surveys and learning together.',
  ogImage: '/opengraph-image',
  /** Goes to one inbox, which passes each message on to the rest of the team. */
  contactEmail: 'mayowa.olutuyo+hello@aiinnigeria.com',
  /** Google Calendar booking page where people choose a time for their demo. */
  demoBookingUrl: 'https://calendar.app.google/SyENMz3BqhJEbD2VA',
  keywords: [
    'people operations platform',
    'AI recruiting software',
    'employee onboarding software',
    'leave management software',
    'performance management software',
    'time and attendance software',
    'payroll operations software',
    'employee experience platform',
    'learning management software',
    'HR software Africa',
  ],
} as const

export const akwaIbomConfig = {
  name: 'Akwa Ibom State',
  shortName: 'AKS',
  url: 'https://akwaibom.aiinnigeria.com',
  idpBaseUrl: 'https://akwa.aiinnigeria.com',
  appUrl: 'https://ibom.aiinnigeria.com',
  title: 'Akwa Ibom State — Human Resource Management Portal',
  description: 'Official Akwa Ibom State government Human Resource Management Portal. Fair, transparent public-sector hiring.',
  ogImage: '/opengraph-image',
  contactEmail: 'recruitment@akwaibomstate.gov.ng',
  keywords: ['Akwa Ibom', 'Human Resource Management', 'Recruitment', 'State Government', 'Nigeria'],
} as const

export function getSiteConfig(host?: string) {
  if (host && (host.includes('akwaibom.aiinnigeria.com') || host.includes('akwaibom'))) {
    return akwaIbomConfig
  }
  return siteConfig
}

export function absoluteUrl(path = '/', host?: string) {
  const config = getSiteConfig(host)
  return new URL(path, `${config.url}/`).toString()
}

export function idpUrl(path = '/', host?: string) {
  const config = getSiteConfig(host)
  return new URL(path, `${config.idpBaseUrl}/`).toString()
}
