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
 * history.scrollRestoration is 'manual'; it goes back to 'auto' when the
 * guard is gone or HR really leaves. Always 'auto', never "what it was": the
 * mode is kept per history entry, so after a reload with unsaved edits the
 * entry already reports 'manual' (QA r4). Nothing else in the app sets it, so
 * a 'manual' seen with no guard on is ours and is put back to 'auto'.
 *
 * Stale guard entries: reloading with unsaved edits, or leaving through a link
 * with unsaved edits, leaves a guard entry behind. Arriving on one (the reload
 * itself, or Back from the next page) drops it, so Back needs one press.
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
// Work waiting for the pending drop to finish (a guard that turned on again).
let afterDrop: (() => void) | null = null;
// If the drop's popstate never comes (the browser dropped the traversal), stop waiting.
const DROP_WAIT_MS = 1000;
function holdScroll() {
  window.history.scrollRestoration = 'manual';
}

function releaseScroll() {
  window.history.scrollRestoration = 'auto';
}

function onGuardEntry() {
  const state = window.history.state as Record<string, unknown> | null;
  return Boolean(state && state[GUARD_ENTRY]);
}

// Arrived on a guard entry left behind with no guard on: a reload with unsaved
// edits (this module is evaluated before hydration), or Back onto it after
// leaving through a link. Next replaces history.state while it renders, which
// drops our mark, so it is read now and on popstate (registered before Next's
// own listener), and the page drops the entry when it mounts.
let landedOnGuardEntryPath: string | null = null;
if (typeof window !== 'undefined') {
  if (onGuardEntry()) landedOnGuardEntryPath = window.location.pathname;
  // Ours, left over from a guard in an earlier page load.
  if (!landedOnGuardEntryPath && window.history.scrollRestoration === 'manual') releaseScroll();
  window.addEventListener('popstate', () => {
    if (activeGuard || dropPending) return;
    landedOnGuardEntryPath = onGuardEntry() ? window.location.pathname : null;
    if (!landedOnGuardEntryPath && window.history.scrollRestoration === 'manual') releaseScroll();
  });
}

/** Pop the guard entry we are on, without the page moving or a guard taking it for Back. */
function dropGuardEntry() {
  if (dropPending) return;
  dropPending = true;
  holdScroll();
  // Registered before any new guard's listener, so it runs first.
  let fallback = 0;
  const finish = () => {
    window.clearTimeout(fallback);
    droppingGuardEntry = false;
    dropPending = false;
    const next = afterDrop;
    afterDrop = null;
    if (next) next();
    else if (!activeGuard) releaseScroll();
  };
  const markDrop = () => {
    window.removeEventListener('popstate', markDrop);
    droppingGuardEntry = true;
    window.setTimeout(finish, 0);
  };
  window.addEventListener('popstate', markDrop);
  fallback = window.setTimeout(() => {
    window.removeEventListener('popstate', markDrop);
    finish();
  }, DROP_WAIT_MS);
  window.history.back();
}

/**
 * Run `work` once no drop is pending (code review S4). A guard that turns on
 * in the same tick as the previous one turned off (clean, then dirty again)
 * must not push its entry while the drop's history.back() is still queued:
 * the push lands under the traversal, the drop's popstate is swallowed, and
 * the next Back leaves without asking. Returns a cancel function.
 */
function whenNoDropPending(work: () => void): () => void {
  if (!dropPending) {
    work();
    return () => {};
  }
  afterDrop = work;
  return () => {
    if (afterDrop === work) afterDrop = null;
  };
}

/** True when there is nothing to lose, or HR agreed to leave. Call before navigating in code. */
export function confirmLeave(): boolean {
  if (!activeGuard || activeGuard.leaving) return true;
  if (!window.confirm(activeGuard.message)) return false;
  activeGuard.leaving = true;
  return true;
}

export function useLeaveGuard(active: boolean, message: string) {
  // Landed on a stale guard entry (see above): nothing is unsaved now, so drop
  // it and the next Back needs one press.
  useEffect(() => {
    if (activeGuard || landedOnGuardEntryPath !== window.location.pathname) return;
    landedOnGuardEntryPath = null;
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

    const cancelStart = whenNoDropPending(() => {
      holdScroll();
      pushGuardEntry();
    });
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('click', onClick, true);
    return () => {
      cancelStart();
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
