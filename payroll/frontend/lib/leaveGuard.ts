'use client';

import { useEffect } from 'react';

/**
 * One shared "unsaved changes" guard for the payroll app.
 *
 * A page with unsaved edits turns it on with useLeaveGuard(active, message).
 * It then asks before HR leaves by:
 * - closing or reloading the tab (beforeunload, the browser's own prompt),
 * - following an in-app link (caught in the capture phase, before Next's Link),
 * - pressing Back (a guard history entry; see below),
 * - any code that navigates by itself, which calls confirmLeave() first
 *   (for example the header's "Personal View" switch in app/layout.tsx).
 *
 * Next's App Router (14.0) has no route-change event to cancel, so Back is
 * handled with a guard entry: while the page is dirty, one extra history entry
 * for the same URL sits on top. Back pops it (the URL does not change, so Next
 * keeps the page as it is) and we ask. Stay puts the guard entry back; Leave
 * goes back once more, for real. When the page is clean again the guard entry
 * is removed, so Back works in one press.
 *
 * Scroll: popping a same-URL entry makes the browser restore the scroll
 * position saved when that entry was left, which jumps the page (QA r3: Save
 * scrolled back to where editing started). While a guard entry exists,
 * history.scrollRestoration is 'manual'; it goes back to what it was when the
 * guard is gone or HR really leaves.
 *
 * Known limit: jumping back two or more entries at once (the long-press Back
 * menu) cannot be cancelled with the History API, so it leaves without asking.
 */

type Guard = { message: string; leaving: boolean };

// Marks our guard entries in history.state, next to Next's own state.
const GUARD_ENTRY = '__payrollLeaveGuard';

let activeGuard: Guard | null = null;
// Set while the popstate of a dropped guard entry is being dispatched, so a
// guard that turned on again in the meantime does not take it for HR's Back.
let droppingGuardEntry = false;
// A drop was asked for and its popstate has not arrived yet.
let dropPending = false;
let savedScrollRestoration: ScrollRestoration | null = null;

function holdScroll() {
  if (savedScrollRestoration === null) savedScrollRestoration = window.history.scrollRestoration;
  window.history.scrollRestoration = 'manual';
}

function releaseScroll() {
  if (savedScrollRestoration === null) return;
  window.history.scrollRestoration = savedScrollRestoration;
  savedScrollRestoration = null;
}

function onGuardEntry() {
  const state = window.history.state as Record<string, unknown> | null;
  return Boolean(state && state[GUARD_ENTRY]);
}

// A reload keeps the history entry, so a reload with unsaved edits leaves us
// on a guard entry. Next replaces history.state while it hydrates, which drops
// our mark, so read it now: this module is evaluated before hydration.
let reloadedOnGuardEntryPath: string | null = typeof window !== 'undefined' && onGuardEntry() ? window.location.pathname : null;

/** Pop the guard entry we are on, without the page moving or a guard taking it for Back. */
function dropGuardEntry() {
  if (dropPending) return;
  dropPending = true;
  holdScroll();
  // Registered before any new guard's listener, so it runs first.
  const markDrop = () => {
    window.removeEventListener('popstate', markDrop);
    droppingGuardEntry = true;
    window.setTimeout(() => {
      droppingGuardEntry = false;
      dropPending = false;
      if (!activeGuard) releaseScroll();
    }, 0);
  };
  window.addEventListener('popstate', markDrop);
  window.history.back();
}

/** True when there is nothing to lose, or HR agreed to leave. Call before navigating in code. */
export function confirmLeave(): boolean {
  if (!activeGuard || activeGuard.leaving) return true;
  if (!window.confirm(activeGuard.message)) return false;
  activeGuard.leaving = true;
  return true;
}

export function useLeaveGuard(active: boolean, message: string) {
  // Reloaded onto a guard entry (HR reloaded with unsaved edits and chose to
  // leave): nothing is unsaved now, so drop it and the next Back needs one press.
  useEffect(() => {
    if (activeGuard || reloadedOnGuardEntryPath !== window.location.pathname) return;
    reloadedOnGuardEntryPath = null;
    dropGuardEntry();
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    const guard: Guard = { message, leaving: false };
    activeGuard = guard;
    const guardPath = window.location.pathname;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (guard.leaving) return;
      event.preventDefault();
      event.returnValue = '';
    };

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === guardPath) return;
      if (!confirmLeave()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    // A copy of Next's state (so Next restores this page if it is popped) plus our mark.
    const pushGuardEntry = () => {
      const state = window.history.state as Record<string, unknown> | null;
      window.history.pushState(state ? { ...state, [GUARD_ENTRY]: true } : state, '', window.location.href);
    };

    const leave = () => {
      guard.leaving = true;
      releaseScroll();
    };

    const onPopState = () => {
      if (droppingGuardEntry) return;
      if (guard.leaving) return;
      // Jumped several entries at once (history menu): already gone, nothing to keep.
      if (window.location.pathname !== guardPath) {
        leave();
        return;
      }
      if (window.confirm(message)) {
        leave();
        window.history.back();
      } else {
        pushGuardEntry();
      }
    };

    holdScroll();
    pushGuardEntry();
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('click', onClick, true);
      if (activeGuard === guard) activeGuard = null;
      // Clean again (saved, or edits undone) while still on the page: drop the
      // guard entry so Back needs one press, keeping the page where it is.
      // Not when leaving: we are elsewhere.
      if (!guard.leaving && window.location.pathname === guardPath) {
        dropGuardEntry();
      } else {
        releaseScroll();
      }
    };
  }, [active, message]);
}
