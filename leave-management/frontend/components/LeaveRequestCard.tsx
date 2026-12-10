'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { isValid, parseISO } from 'date-fns';
import { LeaveRequest, LeaveStatus } from '@/types';
import { cn, describeApprovalRoute, formatDate, getLeaveTypeLabel, getStatusLabel, pluralize } from '@/lib/utils';
import { ArrowUpRight, Ban, Building2, CalendarDays, Check, CheckCircle2, ChevronDown, Hourglass, UserCheck, Users as UsersIcon, X, XCircle } from 'lucide-react';

interface LeaveRequestCardProps {
  request: LeaveRequest;
  showUser?: boolean;
  showActions?: boolean;
  compact?: boolean;
  onApprove?: (id: string) => void;
  onReject?: (id: string) => void;
}

// Each status gets its own token, icon and word, so it never relies on color alone.
const STATUS_TONE: Record<LeaveStatus, { tone: string; Icon: typeof Hourglass }> = {
  pending: { tone: 'var(--suite-warning)', Icon: Hourglass },
  approved: { tone: 'var(--suite-positive)', Icon: CheckCircle2 },
  rejected: { tone: 'var(--suite-danger)', Icon: XCircle },
  cancelled: { tone: 'var(--suite-muted)', Icon: Ban },
};

const ROUTE_RULE_LABEL: Record<string, string> = {
  line_manager: 'Line manager',
  parent_team_manager: 'Manager of the team above',
  department_head: 'Department head',
  hr: 'HR',
};

const ASSIGNMENT_LABEL: Record<string, string> = {
  line_manager: 'Line manager',
  team_lead: 'Team lead',
  organization: 'Organization role',
};

const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-[var(--suite-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--suite-surface)]';
const pressable = 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:active:scale-[0.97]';

// Measure before paint on the client so the reason toggle never shifts the layout; useEffect on the server.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** True for a parseable date. Legacy records can miss dates, and date-fns throws on invalid ones. */
function isValidDate(value?: string | Date | null): value is string | Date {
  if (!value) return false;
  return isValid(typeof value === 'string' ? parseISO(value) : value);
}

/** formatDate that returns null instead of throwing on a missing or invalid date. */
function safeFormatDate(value: string | Date | null | undefined, pattern: string): string | null {
  return isValidDate(value) ? formatDate(value, pattern) : null;
}

/** "Dec 17 – 22, 2026", "Nov 30 – Dec 4, 2026", or one date for a single day. */
function formatLeaveRange(startDate?: string, endDate?: string) {
  const hasStart = isValidDate(startDate);
  const hasEnd = isValidDate(endDate);
  if (!hasStart && !hasEnd) return 'Dates not set';
  if (!hasStart || !hasEnd) return formatDate((hasStart ? startDate : endDate) as string, 'EEE, MMM d, yyyy');
  const start = formatDate(startDate, 'yyyy-MM-dd');
  const end = formatDate(endDate, 'yyyy-MM-dd');
  if (start === end) return formatDate(startDate, 'EEE, MMM d, yyyy');
  if (start.slice(0, 4) !== end.slice(0, 4)) return `${formatDate(startDate, 'MMM d, yyyy')} – ${formatDate(endDate, 'MMM d, yyyy')}`;
  if (start.slice(0, 7) === end.slice(0, 7)) return `${formatDate(startDate, 'MMM d')} – ${formatDate(endDate, 'd, yyyy')}`;
  return `${formatDate(startDate, 'MMM d')} – ${formatDate(endDate, 'MMM d, yyyy')}`;
}

function initials(name?: string) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Who the request waits on (or went to), in one line. Null when the API sent nothing. */
function describeApprover(request: LeaveRequest, perspective: 'self' | 'other'): { name: string; role?: string; hint?: string } | null {
  if (request.approvalRoute) {
    const route = describeApprovalRoute(request.approvalRoute, perspective);
    if (!route) return null;
    if (request.approvalRoute.rule === 'hr') return { name: 'HR', role: 'Routed to HR', hint: route.how };
    return { name: route.approver, role: ROUTE_RULE_LABEL[request.approvalRoute.rule], hint: route.how };
  }
  if (request.assignedApprover) {
    const { userName, userEmail, assignmentType } = request.assignedApprover;
    const name = userName || userEmail;
    if (!name) return null;
    return { name, role: assignmentType ? ASSIGNMENT_LABEL[assignmentType] || 'Organization role' : undefined };
  }
  return null;
}

export function LeaveStatusBadge({ status }: { status: LeaveStatus }) {
  const { tone, Icon } = STATUS_TONE[status] || STATUS_TONE.cancelled;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold leading-none"
      style={{
        color: `color-mix(in srgb, ${tone} 78%, var(--suite-ink))`,
        background: `color-mix(in srgb, ${tone} 10%, var(--suite-surface))`,
        borderColor: `color-mix(in srgb, ${tone} 32%, transparent)`,
      }}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {getStatusLabel(status)}
    </span>
  );
}

/** Clamped reason (2 lines, 1 when compact) with a toggle that appears only when the text is cut off. */
function LeaveReason({ text, compact }: { text: string; compact: boolean }) {
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  // The clamp depends on the rendered width, so measure it (and re-measure on resize).
  useIsomorphicLayoutEffect(() => {
    const node = ref.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight - node.clientHeight > 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div className={compact ? 'mt-2' : 'mt-4'}>
      <p
        id={id}
        ref={ref}
        className={cn('whitespace-pre-line text-sm leading-6', !expanded && (compact ? 'line-clamp-1' : 'line-clamp-2'))}
        style={{ color: 'var(--suite-muted)' }}
      >
        {text}
      </p>
      {(overflows || expanded) && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
          className={cn('mt-1 inline-flex items-center gap-1 rounded text-xs font-semibold', focusRing)}
          style={{ color: 'var(--suite-accent)' }}
        >
          {expanded ? 'Show less' : 'Show full reason'}
          <ChevronDown className={cn('h-3.5 w-3.5 motion-safe:transition-transform motion-safe:duration-200', expanded && 'rotate-180')} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default function LeaveRequestCard({
  request,
  showUser = false,
  showActions = false,
  compact = false,
  onApprove,
  onReject,
}: LeaveRequestCardProps) {
  const titleId = useId();
  const leaveType = getLeaveTypeLabel(request.leaveType, request.leaveTypeName);
  // Matches the detail page: the requester reads "You…", an approver reads "They…".
  const approver = describeApprover(request, showUser ? 'other' : 'self');
  const { tone } = STATUS_TONE[request.status] || STATUS_TONE.cancelled;
  const canAct = showActions && request.status === 'pending' && Boolean(onApprove || onReject);
  const who = request.userName || request.userEmail || 'this person';
  const team = request.teamHierarchyPath && request.teamHierarchyPath.length > 0 ? request.teamHierarchyPath.join(' / ') : request.teamName;
  const showDecision = !compact && request.status !== 'pending';
  const detailsLabel = `${leaveType.toLowerCase()} request${showUser ? ` from ${who}` : ''}`;

  return (
    <article
      aria-labelledby={titleId}
      className={cn('relative', compact ? 'border-b px-5 py-4 last:border-b-0' : 'suite-panel overflow-hidden border p-5 sm:p-6')}
      style={{ borderColor: 'var(--suite-line)', '--tone': tone } as CSSProperties}
    >
      {/* Status rail: a quiet second cue next to the badge, never the only one. */}
      <span
        aria-hidden="true"
        className={cn('absolute left-0 w-[3px]', compact ? 'inset-y-4 rounded-r-full' : 'inset-y-0')}
        style={{ background: 'var(--tone)', opacity: request.status === 'cancelled' ? 0.45 : 0.85 }}
      />

      {/* 1. Who and what, with the status pinned top-right. */}
      <header className="flex items-start justify-between gap-3">
        {showUser ? (
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-sm font-semibold"
              style={{ background: 'var(--suite-accent-soft)', color: 'color-mix(in srgb, var(--suite-accent) 72%, var(--suite-ink))', borderColor: 'color-mix(in srgb, var(--suite-accent) 24%, transparent)' }}
            >
              {initials(request.userName || request.userEmail)}
            </span>
            <div className="min-w-0">
              <h3 id={titleId} className="truncate text-[15px] font-semibold leading-5" style={{ color: 'var(--suite-ink)' }}>
                {request.userName || request.userEmail}
              </h3>
              <p className="truncate text-sm" style={{ color: 'var(--suite-muted)' }}>
                {leaveType}
                {request.userName && request.userEmail && <span className="hidden sm:inline"> · {request.userEmail}</span>}
              </p>
            </div>
          </div>
        ) : (
          <h3 id={titleId} className="min-w-0 truncate text-[15px] font-semibold leading-6" style={{ color: 'var(--suite-ink)' }}>
            {leaveType}
          </h3>
        )}
        <LeaveStatusBadge status={request.status} />
      </header>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
        <div className="min-w-0 flex-1">
          {/* 2. When, and for how long. */}
          <p className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', showUser ? 'mt-3' : 'mt-1.5')}>
            <span className="inline-flex items-center gap-2 text-sm font-medium tabular-nums" style={{ color: 'var(--suite-ink)' }}>
              <CalendarDays className="h-4 w-4 shrink-0" style={{ color: 'var(--suite-muted)' }} aria-hidden="true" />
              <time dateTime={isValidDate(request.startDate) ? request.startDate : undefined}>{formatLeaveRange(request.startDate, request.endDate)}</time>
            </span>
            <span
              className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums"
              style={{ background: 'var(--suite-surface-muted)', color: 'var(--suite-ink)' }}
            >
              {request.numberOfDays} {pluralize(request.numberOfDays, 'day')}
            </span>
          </p>

          {request.reason && <LeaveReason text={request.reason} compact={compact} />}

          {/* 3. Who decides, who covers. */}
          {(approver || request.reliever?.userName || (team && !compact)) && (
            <dl className={cn('grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-1.5 text-sm leading-6', compact ? 'mt-3' : 'mt-4')}>
              {approver && (
                <>
                  <dt className="inline-flex items-center gap-1.5 whitespace-nowrap" style={{ color: 'var(--suite-muted)' }}>
                    <UserCheck className="h-4 w-4 shrink-0 self-center" aria-hidden="true" />
                    {/* Once decided, the note below names who decided; this row is only where it was routed. */}
                    {request.status === 'pending' ? 'Waiting on' : 'Routed to'}
                  </dt>
                  <dd className="min-w-0" title={approver.hint}>
                    <span className="font-medium" style={{ color: 'var(--suite-ink)' }}>{approver.name}</span>
                    {approver.role && approver.role !== approver.name && <span style={{ color: 'var(--suite-muted)' }}> · {approver.role}</span>}
                    {approver.name === 'HR' && approver.hint && !compact && (
                      <span className="mt-0.5 block text-xs leading-5" style={{ color: 'var(--suite-muted)' }}>{approver.hint}</span>
                    )}
                  </dd>
                </>
              )}
              {request.reliever?.userName && (
                <>
                  <dt className="inline-flex items-center gap-1.5 whitespace-nowrap" style={{ color: 'var(--suite-muted)' }}>
                    <UsersIcon className="h-4 w-4 shrink-0 self-center" aria-hidden="true" />
                    Reliever
                  </dt>
                  <dd className="min-w-0 font-medium" style={{ color: 'var(--suite-ink)' }}>{request.reliever.userName}</dd>
                </>
              )}
              {team && !compact && (
                <>
                  <dt className="inline-flex items-center gap-1.5 whitespace-nowrap" style={{ color: 'var(--suite-muted)' }}>
                    <Building2 className="h-4 w-4 shrink-0 self-center" aria-hidden="true" />
                    Team
                  </dt>
                  <dd className="min-w-0 truncate" style={{ color: 'var(--suite-ink)' }}>{team}</dd>
                </>
              )}
            </dl>
          )}

          {showDecision && <DecisionNote request={request} />}
        </div>

        {/* 4. What you can do. */}
        <div className={cn('flex shrink-0 gap-2', canAct ? 'flex-col-reverse sm:flex-col sm:items-end' : 'sm:self-end')}>
          <Link
            href={`/leave-requests/${request._id}`}
            className={cn('inline-flex min-h-[36px] items-center gap-1 self-start rounded-md text-sm font-semibold sm:self-end', focusRing)}
            style={{ color: 'var(--suite-accent)' }}
          >
            View details<span className="sr-only"> of the {detailsLabel}</span>
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </Link>

          {canAct && (
            <div className="grid grid-cols-2 gap-2 sm:flex">
              {onApprove && (
                <button
                  type="button"
                  onClick={() => onApprove(request._id)}
                  aria-label={`Approve ${who}'s ${leaveType.toLowerCase()}`}
                  className={cn('suite-button h-10 sm:h-9', pressable, focusRing)}
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  Approve
                </button>
              )}
              {onReject && (
                <button
                  type="button"
                  onClick={() => onReject(request._id)}
                  aria-label={`Reject ${who}'s ${leaveType.toLowerCase()}`}
                  className={cn('suite-button-secondary h-10 sm:h-9', pressable, focusRing)}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  Reject
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

/** "Approved by Grace Bello on Oct 28, 2026", dropping the name or the date when the record lacks it. */
function DecisionLine({ verb, name, at }: { verb: string; name?: string | null; at?: string | null }) {
  const who = name?.trim();
  const when = safeFormatDate(at, 'MMM d, yyyy');
  let tail: ReactNode = null;
  if (when) tail = <> on <time dateTime={at as string}>{when}</time></>;
  return (
    <>
      {verb}
      {who && <> by <span className="font-semibold" style={{ color: 'var(--suite-ink)' }}>{who}</span></>}
      {tail}
    </>
  );
}

/** Who decided and when, for requests that are no longer pending. */
function DecisionNote({ request }: { request: LeaveRequest }) {
  const line = 'mt-4 border-t pt-3 text-xs leading-5';
  if (request.status === 'approved' && request.approvedBy) {
    return (
      <p className={line} style={{ borderColor: 'var(--suite-line)', color: 'var(--suite-muted)' }}>
        <DecisionLine verb="Approved" name={request.approvedBy.userName} at={request.approvedBy.approvedAt} />
      </p>
    );
  }
  if (request.status === 'rejected' && request.rejectedBy) {
    return (
      <div
        className="mt-4 rounded-lg border px-3.5 py-3 text-xs leading-5"
        style={{ borderColor: 'color-mix(in srgb, var(--suite-danger) 28%, transparent)', background: 'color-mix(in srgb, var(--suite-danger) 6%, var(--suite-surface))', color: 'var(--suite-muted)' }}
      >
        <p><DecisionLine verb="Rejected" name={request.rejectedBy.userName} at={request.rejectedBy.rejectedAt} /></p>
        {request.rejectedBy.rejectionReason && (
          <p className="mt-1 text-sm" style={{ color: 'var(--suite-ink)' }}>{request.rejectedBy.rejectionReason}</p>
        )}
      </div>
    );
  }
  if (request.status === 'cancelled' && request.cancelledBy) {
    return (
      <p className={line} style={{ borderColor: 'var(--suite-line)', color: 'var(--suite-muted)' }}>
        <DecisionLine verb="Cancelled" name={request.cancelledBy.userName} at={request.cancelledBy.cancelledAt} />
        {request.cancelledBy.cancellationReason && <> · {request.cancelledBy.cancellationReason}</>}
      </p>
    );
  }
  return null;
}
