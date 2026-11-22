'use client';

import { useEffect, useState } from 'react';

import { leaveRequestsApi } from '@/lib/api';
import { formatDate, getLeaveTypeLabel } from '@/lib/utils';

type Overcharges = Awaited<ReturnType<typeof leaveRequestsApi.getHolidayOvercharges>>;

export default function HolidayCorrectionsPanel() {
  const [data, setData] = useState<Overcharges | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    leaveRequestsApi.getHolidayOvercharges()
      .then(setData)
      .catch((requestError) => setError(requestError.response?.data?.error || 'Unable to load holiday corrections.'))
      .finally(() => setLoading(false));
  }, []);

  const rows = data?.overcharges || [];

  return (
    <section aria-labelledby="holiday-corrections-title" className="space-y-5">
      <div>
        <h2 id="holiday-corrections-title" className="text-lg font-semibold">Holiday corrections</h2>
        <p className="mt-1 text-sm text-muted-foreground">Pending and approved requests that were charged for a public holiday. Correct each balance from the People tab.</p>
      </div>
      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!loading && rows.length > 0 && (
        <div className="rounded-md border border-border bg-muted/30 px-4 py-3 text-sm">
          <span className="font-medium">{rows.length} {rows.length === 1 ? 'request' : 'requests'}</span>
          <span className="text-muted-foreground"> · {data?.totalOverchargedDays} {data?.totalOverchargedDays === 1 ? 'day' : 'days'} to give back</span>
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-border bg-card"><table className="w-full text-left text-sm"><thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground"><tr><th className="px-4 py-3">Employee</th><th className="px-4 py-3">Leave</th><th className="px-4 py-3">Dates</th><th className="px-4 py-3">Holidays</th><th className="px-4 py-3">Charged</th><th className="px-4 py-3">Should be</th><th className="px-4 py-3">To give back</th></tr></thead><tbody className="divide-y divide-border">{rows.map((row) => <tr key={row.requestId}><td className="px-4 py-4"><div className="font-medium">{row.userName || row.userEmail || row.userId}</div>{row.userName && row.userEmail && <div className="text-xs text-muted-foreground">{row.userEmail}</div>}</td><td className="px-4 py-4">{getLeaveTypeLabel(row.leaveType, row.leaveTypeName)}<div className="text-xs capitalize text-muted-foreground">{row.status}</div></td><td className="whitespace-nowrap px-4 py-4 text-muted-foreground">{formatDate(row.startDate, 'MMM d, yyyy')} – {formatDate(row.endDate, 'MMM d, yyyy')}</td><td className="px-4 py-4 text-muted-foreground">{row.excludedHolidays.map((holiday) => holiday.name || holiday.date).join(', ')}</td><td className="px-4 py-4">{row.chargedDays}</td><td className="px-4 py-4">{row.correctDays}</td><td className="px-4 py-4 font-medium">{row.overchargedDays}</td></tr>)}{!loading && !error && rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">No requests were charged for a public holiday.</td></tr>}{loading && <tr><td colSpan={7} className="px-4 py-10 text-center text-muted-foreground">Checking requests…</td></tr>}</tbody></table></div>
    </section>
  );
}
