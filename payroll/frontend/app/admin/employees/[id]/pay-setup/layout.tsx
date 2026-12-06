import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout.
export const metadata: Metadata = { title: 'Pay setup · Seemplify Payroll' };

export default function PaySetupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
