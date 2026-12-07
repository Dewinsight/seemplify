import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout.
export const metadata: Metadata = { title: 'Import pay setup · Seemplify Payroll' };

export default function PayImportLayout({ children }: { children: React.ReactNode }) {
  return children;
}
