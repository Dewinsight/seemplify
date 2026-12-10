'use client';

import Link from 'next/link';
import useSWR from 'swr';

import { EngineStatus, getEngineStatus } from '@/lib/payrollEngine';

/**
 * On the legacy run and cycle screens: says so when the organisation has
 * switched to Pay templates (SS-16 phase 6). The server refuses new legacy
 * runs then (409 PAYROLL_ENGINE_TEMPLATES); this tells people why, before
 * they try. Says nothing while loading, on an error, or on legacy.
 */
/**
 * True once the organisation has switched to Pay templates (review N6): the
 * legacy screens hide or disable what would start a new legacy run. False
 * while loading or on an error; the server refuses such runs anyway.
 */
export function useOnPayTemplates() {
  const { data } = useSWR<EngineStatus, unknown>(['payroll-engine'], getEngineStatus, { revalidateOnFocus: false, shouldRetryOnError: false });
  return data?.engine === 'templates';
}

export default function LegacyEngineNotice() {
  const onTemplates = useOnPayTemplates();
  if (!onTemplates) return null;
  return (
    <div role="note" data-testid="legacy-engine-notice" className="mt-4 border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
      This organisation runs payroll on Pay templates, so new runs cannot be started here. Past runs stay readable.{' '}
      <Link href="/admin/runs" className="font-medium underline underline-offset-2">Go to payroll runs</Link>
    </div>
  );
}
