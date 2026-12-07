import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout (QA M6).
export const metadata: Metadata = { title: 'Payroll reports · Seemplify Payroll' };

export default function PayrollReportsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
