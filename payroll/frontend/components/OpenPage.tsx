'use client';

import { QuickLink } from '@/components/QuickLink';
import { resolveIdpUrl } from '@/lib/runtimeConfig';

// The portal's Quick Access may open these pages directly.
const pages = {
  'payslips': '/payslips',
  'run-payroll': '/admin/run',
};

export default function OpenPage() {
  return <QuickLink appId="payroll-management" portalUrl={resolveIdpUrl()} pages={pages} />;
}
