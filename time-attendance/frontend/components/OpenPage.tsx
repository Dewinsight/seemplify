'use client';

import { QuickLink } from '@/components/QuickLink';
import { getIdpUrl } from '@/lib/env';

// The portal's Quick Access may open these pages directly.
const pages = {
  'my-attendance': '/entries',
  'team-attendance': '/team',
};

export default function OpenPage() {
  return <QuickLink appId="time-attendance" portalUrl={getIdpUrl()} pages={pages} />;
}
