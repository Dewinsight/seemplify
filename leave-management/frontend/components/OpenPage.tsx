'use client';

import { QuickLink } from '@/components/QuickLink';

// The portal's Quick Access may open these pages directly.
const pages = {
  'request-leave': '/leave-requests/new',
  'approve-leave': '/approvals',
};

export default function OpenPage() {
  return <QuickLink appId="leave-management" portalUrl={process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000'} pages={pages} />;
}
