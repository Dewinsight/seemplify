import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout (QA r1).
export const metadata: Metadata = { title: 'Run payroll · Seemplify Payroll' };

export default function RunPayrollLayout({ children }: { children: React.ReactNode }) {
  return children;
}
