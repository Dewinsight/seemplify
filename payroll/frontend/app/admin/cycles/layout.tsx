import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout (QA ph6: whole-page axe).
export const metadata: Metadata = { title: 'Payroll cycles · Seemplify Payroll' };

export default function PayrollCyclesLayout({ children }: { children: React.ReactNode }) {
  return children;
}
