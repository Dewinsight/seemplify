import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout.
export const metadata: Metadata = { title: 'Move to Pay templates · Seemplify Payroll' };

export default function PayrollEngineLayout({ children }: { children: React.ReactNode }) {
  return children;
}
