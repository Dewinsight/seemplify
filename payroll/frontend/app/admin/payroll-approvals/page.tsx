'use client';

import PayRunList from '@/components/payRuns/PayRunList';

/**
 * Payroll approvals (SS-16 phase 4, spec 10 item 4): runs waiting for
 * approval, with the ones whose current level you can approve marked. HR and
 * Payroll finance approvers both land here; the run page shows exactly what
 * each of them may do.
 */
export default function PayrollApprovalsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <div>
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-400">Payroll</p>
        <h1 className="mt-1 text-2xl font-semibold text-zinc-100">Payroll approvals</h1>
        <p className="mt-1 text-sm text-zinc-400">Open a run to check each employee’s pay and the change since last month, then approve it or send it back with a comment.</p>
      </div>
      <PayRunList
        status="pending_approval"
        title="Waiting for approval"
        titleId="pending-runs-title"
        emptyText="Nothing is waiting for approval."
      />
      <PayRunList
        status="approved,exported,processing_payment,paid,partially_paid"
        title="Recently approved"
        titleId="approved-runs-title"
        emptyText="No approved runs yet."
      />
    </div>
  );
}
