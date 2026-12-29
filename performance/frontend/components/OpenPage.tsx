'use client';

import { QuickLink } from '@/components/QuickLink';

// The portal's Quick Access may open these pages directly.
// 'my-performance' is the dashboard itself, where everyone lands.
const pages = {
  'review-performance': '/appraisals',
};

export default function OpenPage() {
  return <QuickLink appId="performance-management" portalUrl={process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000'} pages={pages} />;
}
