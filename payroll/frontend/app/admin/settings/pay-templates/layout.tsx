import type { Metadata } from 'next';

// The pages are client components, so their titles live in these segment layouts.
export const metadata: Metadata = { title: 'Pay templates · Seemplify Payroll' };

export default function PayTemplatesLayout({ children }: { children: React.ReactNode }) {
  return children;
}
