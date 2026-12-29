'use client';

import { QuickLink } from '@/components/QuickLink';
import { getIdpBaseUrl } from '@/utils/env';

// The portal's Quick Access may open these pages directly.
const pages = {
  'request-hire': '/hiring/new',
  'hiring-requests': '/hiring',
  'recruitment': '/jobs',
  'start-onboarding': '/people-transitions/new?process=onboarding',
};

export default function OpenPage() {
  return <QuickLink appId="smarthr" portalUrl={getIdpBaseUrl()} pages={pages} />;
}
