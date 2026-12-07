import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout (QA M7).
export const metadata: Metadata = { title: 'Payroll workflow · Seemplify Payroll' };

export default function PayrollWorkflowLayout({ children }: { children: React.ReactNode }) {
  return children;
}
