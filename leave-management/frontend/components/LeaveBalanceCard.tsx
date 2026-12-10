'use client';

import { LeaveBalance } from '@/types';
import { getLeaveTypeLabel, pluralize } from '@/lib/utils';

interface LeaveBalanceCardProps { balance: LeaveBalance; }

const pct = (part: number, total: number) => (total > 0 ? Math.max(0, Math.min(100, (part / total) * 100)) : 0);

export default function LeaveBalanceCard({ balance }: LeaveBalanceCardProps) {
  const entitlements = (balance.entitlements || []).filter((item) => item.active);
  return (
    <div className="suite-panel overflow-hidden border">
      {entitlements.length > 0 && (
        <ul>
          {entitlements.map((item) => {
            const name = getLeaveTypeLabel(item.leaveTypeKey, item.leaveTypeName);
            const available = item.available ?? item.remaining - item.pending;
            const usedWidth = pct(item.used, item.total);
            const pendingWidth = Math.min(100 - usedWidth, pct(item.pending, item.total));
            // Low: a fifth or less left of a real allowance. Word + color, never color alone.
            const low = item.total > 0 && available <= item.total * 0.2;
            const summary = item.total > 0
              ? `${available} of ${item.total} ${pluralize(item.total, 'day')} left`
              : 'No days allocated';
            return (
              <li key={item.leaveTypeKey} className="border-b px-5 py-4 last:border-b-0" style={{ borderColor: 'var(--suite-line)' }}>
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold" style={{ color: 'var(--suite-ink)' }}>{name}</p>
                    <p className="mt-0.5 text-xs tabular-nums" style={{ color: 'var(--suite-muted)' }}>
                      {item.used} used · {item.pending} pending
                      {item.source === 'override' && <span title={item.overrideReason || undefined}> · Adjusted</span>}
                    </p>
                  </div>
                  <p className="shrink-0 text-right tabular-nums">
                    {item.total > 0 ? (
                      <>
                        <span className="text-xl font-semibold tracking-[-0.02em]" style={{ color: 'var(--suite-ink)' }}>{available}</span>
                        <span className="text-sm" style={{ color: 'var(--suite-muted)' }}> / {item.total} {pluralize(item.total, 'day')}</span>
                      </>
                    ) : (
                      <span className="text-sm" style={{ color: 'var(--suite-muted)' }}>No days allocated</span>
                    )}
                    {low && (
                      <span className="block text-xs font-semibold" style={{ color: 'color-mix(in srgb, var(--suite-warning) 78%, var(--suite-ink))' }}>
                        {available <= 0 ? 'None left' : 'Running low'}
                      </span>
                    )}
                  </p>
                </div>
                {item.total > 0 && (
                  <div
                    role="img"
                    aria-label={`${name}: ${summary}, ${item.used} used, ${item.pending} pending`}
                    className="mt-3 flex h-1.5 overflow-hidden rounded-full"
                    style={{ background: 'var(--suite-surface-muted)' }}
                  >
                    <span className="h-full" style={{ width: `${usedWidth}%`, background: 'var(--suite-accent)' }} />
                    <span
                      className="h-full"
                      style={{
                        width: `${pendingWidth}%`,
                        background: 'repeating-linear-gradient(135deg, color-mix(in srgb, var(--suite-accent) 55%, transparent) 0 3px, color-mix(in srgb, var(--suite-accent) 25%, transparent) 3px 6px)',
                      }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {entitlements.length === 0 && (
        <p className="px-5 py-8 text-sm" style={{ color: 'var(--suite-muted)' }}>No leave allowances are set up for you yet. Ask HR to add them.</p>
      )}
    </div>
  );
}

interface BalanceSummaryProps {
  summary: { totalAvailable: number; totalUsed: number; totalPending: number; byType: Record<string, unknown>; };
}

export function BalanceSummary({ summary }: BalanceSummaryProps) {
  const metrics = [
    { label: 'Available', value: summary.totalAvailable, note: 'Ready to request', tone: 'var(--suite-positive)' },
    { label: 'Used this year', value: summary.totalUsed, note: 'Approved time off', tone: 'var(--suite-muted)' },
    { label: 'Pending', value: summary.totalPending, note: 'Awaiting a decision', tone: 'var(--suite-warning)' },
  ];
  return (
    <div className="suite-metrics lg:grid-cols-3">
      {metrics.map((metric) => (
        <div key={metric.label} className="suite-metric">
          <p className="suite-label">{metric.label}</p>
          <p className="suite-metric-value tabular-nums">{metric.value} {pluralize(metric.value, 'day')}</p>
          <p className="mt-1 text-xs" style={{ color: metric.tone }}>{metric.note}</p>
        </div>
      ))}
    </div>
  );
}
