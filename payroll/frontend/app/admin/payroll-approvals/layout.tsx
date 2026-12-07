import type { Metadata } from 'next';

// The page is a client component, so its title lives in this segment layout (QA r1).
export const metadata: Metadata = { title: 'Payroll approvals · Seemplify Payroll' };

export default function PayrollApprovalsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
