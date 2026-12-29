'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';

/* Opens one page of this product from the portal's Quick Access.
 * Source: design-system/react/QuickLink.tsx.
 *
 * The portal sends people to /go/<page>. This remembers which page, hands over
 * to the portal's normal launch so sign-in works as it always does, and opens
 * the page once the person lands on the dashboard. The page must be one of
 * `pages`, so an address can never choose where someone ends up. */

const STORE = 'seemplify_quick_link';
const LANDING = '/dashboard';
const VALID_FOR = 2 * 60 * 1000;
const SETTLED_AFTER = 2500;

/** Whether a shortcut is still opening. A page that sends people elsewhere waits for it. */
export function quickLinkPending() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
    return Boolean(saved) && Date.now() - saved.at < VALID_FOR;
  } catch {
    return false;
  }
}

interface QuickLinkOptions {
  appId: string;
  portalUrl: string;
  pages: Record<string, string>;
}

export function useQuickLink({ appId, portalUrl, pages }: QuickLinkOptions) {
  const pathname = usePathname() ?? '';
  const router = useRouter();

  useEffect(() => {
    let settled: number | undefined;
    try {
      const key = /^\/go\/([a-z-]+)\/?$/.exec(pathname)?.[1];
      const saved = JSON.parse(sessionStorage.getItem(STORE) ?? 'null');
      const page = saved && Object.hasOwn(pages, saved.key) ? pages[saved.key] : undefined;
      if (key) {
        if (Object.hasOwn(pages, key)) sessionStorage.setItem(STORE, JSON.stringify({ key, at: Date.now(), tries: 0 }));
        else sessionStorage.removeItem(STORE);
      } else if (pathname === LANDING) {
        // Signing in can land on the dashboard twice, so one more try is
        // allowed. No more than that: a page may send someone back on purpose.
        if (page && saved.tries < 2 && Date.now() - saved.at < VALID_FOR) {
          sessionStorage.setItem(STORE, JSON.stringify({ ...saved, tries: saved.tries + 1 }));
          router.replace(page);
        } else sessionStorage.removeItem(STORE);
      } else if (page && pathname === page.split('?')[0]) {
        settled = window.setTimeout(() => sessionStorage.removeItem(STORE), SETTLED_AFTER);
      }
    } catch {
      // Storage is blocked: the person still signs in, and starts at the dashboard.
    }
    if (pathname.startsWith('/go/')) window.location.replace(`${portalUrl.replace(/\/$/, '')}/launch/${appId}`);
    return () => window.clearTimeout(settled);
  }, [appId, pages, pathname, portalUrl, router]);
}

export function QuickLink(options: QuickLinkOptions) {
  useQuickLink(options);
  return null;
}
