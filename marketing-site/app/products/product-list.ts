/** Every app, in the order the site shows them. The menu, the footer and the home page all read this list. */
export const productList = [
  { slug: 'recruiter', name: 'Recruiter', description: 'Post jobs, review candidates, run interviews and record who you hire.' },
  { slug: 'people-transitions', name: 'People Transitions', description: 'Guide people through joining, leaving and retiring, with tasks and documents.' },
  { slug: 'leave', name: 'Leave Management', description: 'Request time off, check balances and approve leave.' },
  { slug: 'performance', name: 'Performance Management', description: 'Set goals, give feedback and run appraisals.', status: 'Beta' },
  { slug: 'time-attendance', name: 'Time & Attendance', description: 'Clock in, track hours and approve timesheets.', status: 'New' },
  { slug: 'payroll', name: 'Payroll', description: 'Prepare, check and approve pay, then share payslips.', status: 'Beta' },
  { slug: 'experience-management', name: 'Experience Management', description: 'Survey your people and customers, then act on what they say.' },
  { slug: 'learning', name: 'Learning', description: 'Create courses, run live classes and track who has finished.' },
] as const satisfies ReadonlyArray<{ slug: string; name: string; description: string; status?: 'Beta' | 'New' }>

export type ProductSlug = (typeof productList)[number]['slug']
export const productHref = (slug: string) => `/products/${slug}`
/** The app's logo, copied from the design system. */
export const appLogo = (slug: ProductSlug) => `/images/apps/${slug}.svg`
