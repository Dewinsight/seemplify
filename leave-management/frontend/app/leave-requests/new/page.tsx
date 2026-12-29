'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2 } from '@/components/SeemplifyIcons';

import Layout from '@/components/Layout';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/AuthContext';
import { leaveBalancesApi, leavePoliciesApi, leaveRequestsApi } from '@/lib/api';
import { describeApprovalRoute, getLeaveTypeLabel } from '@/lib/utils';
import { ApprovalRoute, LeaveBalance, LeavePolicy } from '@/types';

export default function NewLeaveRequestPage() {
  const router = useRouter();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  const [balance, setBalance] = useState<LeaveBalance | null>(null);
  const [policy, setPolicy] = useState<LeavePolicy | null>(null);
  const [leaveType, setLeaveType] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [teamId, setTeamId] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [approvalRoute, setApprovalRoute] = useState<ApprovalRoute | null>(null);
  const [routeLoading, setRouteLoading] = useState(true);
  const [routeError, setRouteError] = useState('');
  const [dayPreview, setDayPreview] = useState<{ numberOfDays: number; excludedHolidays: { name: string; date: string }[] } | null>(null);
  const [relieverRequirement, setRelieverRequirement] = useState<'off' | 'optional' | 'required'>('off');
  const [colleagues, setColleagues] = useState<{ userId: string; name: string }[]>([]);
  const [relieverUserId, setRelieverUserId] = useState('');
  const [handoverNote, setHandoverNote] = useState('');
  const [relieverOnLeave, setRelieverOnLeave] = useState(false);
  const [relieversUnavailable, setRelieversUnavailable] = useState(false);
  // Required only when there is a colleague to choose (matches the server rule).
  const relieverRequired = relieverRequirement === 'required' && colleagues.length > 0;

  const teams = useMemo(() => (user?.teams || []).filter(
    (team) => team.organizationId === user?.currentOrganization?.id
  ), [user]);
  const leaveTypes = useMemo(() => (policy?.leaveTypes || [])
    .filter((definition) => definition.active)
    .sort((left, right) => left.order - right.order), [policy]);
  const selectedEntitlement = balance?.entitlements?.find((entry) => entry.leaveTypeKey === leaveType);
  const selectedLeaveType = leaveTypes.find((definition) => definition.key === leaveType);

  useEffect(() => {
    if (!authLoading && !isAuthenticated) router.push('/login');
  }, [authLoading, isAuthenticated, router]);

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    Promise.all([leaveBalancesApi.getMyBalance(), leavePoliciesApi.get()])
      .then(([balanceResponse, policyResponse]) => {
        if (cancelled) return;
        setBalance(balanceResponse.balance);
        setPolicy(policyResponse.policy);
        const first = (policyResponse.policy.leaveTypes || []).find((definition: { active: boolean }) => definition.active);
        setLeaveType(first?.key || '');
        if (teams.length === 1) setTeamId(teams[0].id);
      })
      .catch((requestError) => setError(requestError.response?.data?.error || 'Unable to load leave options.'))
      .finally(() => setLoading(false));
    // Reliever options (SS-5); the form still works if they cannot be loaded.
    leaveRequestsApi.getRelievers()
      .then((response) => {
        if (cancelled) return;
        setRelieverRequirement(response.requirement);
        setColleagues(response.colleagues || []);
        setRelieversUnavailable(Boolean(response.unavailable));
      })
      .catch(() => { if (!cancelled) setRelieverRequirement('off'); });
    return () => { cancelled = true; };
  }, [isAuthenticated, teams]);

  // SS-6: show who will approve before submitting. The backend resolves this
  // with the same function it uses on submission.
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    setRouteLoading(true);
    setRouteError('');
    leaveRequestsApi.getApprovalRoute(teamId || undefined)
      .then((response) => { if (!cancelled) setApprovalRoute(response.route || null); })
      .catch(() => { if (!cancelled) { setApprovalRoute(null); setRouteError('We could not check who will approve this request right now.'); } })
      .finally(() => { if (!cancelled) setRouteLoading(false); });
    return () => { cancelled = true; };
  }, [isAuthenticated, teamId]);

  const routeDescription = describeApprovalRoute(approvalRoute);
  // Show how many days will be deducted, with the organization's holidays left out.
  useEffect(() => {
    setDayPreview(null);
    if (!isAuthenticated || !startDate || !endDate || startDate > endDate) return;
    let cancelled = false;
    leaveRequestsApi.preview({ startDate, endDate })
      .then((preview) => { if (!cancelled) setDayPreview(preview); })
      .catch(() => { if (!cancelled) setDayPreview(null); });
    return () => { cancelled = true; };
  }, [isAuthenticated, startDate, endDate]);
  // Warn when the chosen reliever is already on leave during these dates.
  useEffect(() => {
    setRelieverOnLeave(false);
    if (!relieverUserId || !startDate || !endDate || startDate > endDate) return;
    let cancelled = false;
    leaveRequestsApi.getRelieverLeave(relieverUserId, { startDate, endDate })
      .then((response) => { if (!cancelled) setRelieverOnLeave(response.onLeave); })
      .catch(() => { if (!cancelled) setRelieverOnLeave(false); });
    return () => { cancelled = true; };
  }, [relieverUserId, startDate, endDate]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (!leaveType || !startDate || !endDate) {
      setError('Choose a leave type and both dates.');
      return;
    }
    if (relieverRequired && !relieverUserId) {
      setError('Choose a colleague to cover for you while you are away.');
      return;
    }
    setSubmitting(true);
    try {
      await leaveRequestsApi.create({
        leaveType, startDate, endDate, reason, teamId: teamId || undefined,
        relieverUserId: relieverUserId || undefined,
        handoverNote: relieverUserId ? handoverNote : undefined,
      });
      setSubmitted(true);
      window.setTimeout(() => router.push('/leave-requests'), 1200);
    } catch (requestError: any) {
      setError(requestError.response?.data?.error || 'Unable to submit this leave request.');
    } finally {
      setSubmitting(false);
    }
  }

  if (authLoading || loading) {
    return <Layout><div className="py-16 text-center text-sm text-muted-foreground">Loading your leave options…</div></Layout>;
  }

  if (submitted) {
    return (
      <Layout>
        <div className="mx-auto max-w-xl rounded-lg border border-border bg-card p-8 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
          <h1 className="mt-4 text-xl font-semibold">Leave request submitted</h1>
          <p className="mt-2 text-sm text-muted-foreground">You can follow its approval status from My Requests.</p>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <Link href="/leave-requests" className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" /> My requests
          </Link>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">Request leave</h1>
          <p className="mt-1 text-sm text-muted-foreground">Select from the leave types configured for your organization.</p>
        </div>

        <form onSubmit={handleSubmit} className="rounded-lg border border-border bg-card p-6">
          <div className="grid gap-5 md:grid-cols-2">
            <label className="md:col-span-2">
              <span className="text-sm font-medium">Leave type</span>
              <select
                value={leaveType}
                onChange={(event) => setLeaveType(event.target.value)}
                className="mt-2 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                disabled={leaveTypes.length === 0}
              >
                {leaveTypes.map((definition) => {
                  const entitlement = balance?.entitlements?.find((entry) => entry.leaveTypeKey === definition.key);
                  return (
                    <option key={definition.key} value={definition.key}>
                      {definition.name} · {entitlement?.available ?? definition.defaultDays} days available
                    </option>
                  );
                })}
              </select>
            </label>

            <label>
              <span className="text-sm font-medium">Start date</span>
              <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="mt-2 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" />
            </label>
            <label>
              <span className="text-sm font-medium">End date</span>
              <input type="date" min={startDate || undefined} value={endDate} onChange={(event) => setEndDate(event.target.value)} className="mt-2 h-10 w-full rounded-md border border-input bg-background px-3 text-sm" />
            </label>

            {teams.length > 1 && (
              <label className="md:col-span-2">
                <span className="text-sm font-medium">Team</span>
                <select value={teamId} onChange={(event) => setTeamId(event.target.value)} className="mt-2 h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="">Choose your team</option>
                  {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                </select>
              </label>
            )}

            {relieverRequirement !== 'off' && (
              <>
                <label className="md:col-span-2">
                  <span className="text-sm font-medium">Reliever {!relieverRequired && <span className="font-normal text-muted-foreground">(optional)</span>}</span>
                  <select value={relieverUserId} onChange={(event) => setRelieverUserId(event.target.value)} required={relieverRequired} className="mt-2 h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                    <option value="">{relieverRequired ? 'Choose who will cover for you' : 'No reliever'}</option>
                    {colleagues.map((colleague) => <option key={colleague.userId} value={colleague.userId}>{colleague.name}</option>)}
                  </select>
                  {relieversUnavailable && <p role="alert" className="mt-2 text-sm text-amber-700">We could not load your colleagues right now. Try again shortly.</p>}
                  {relieverOnLeave && <p role="alert" className="mt-2 text-sm text-amber-700">This colleague is also on leave during some of these dates.</p>}
                </label>
                {relieverUserId && (
                  <label className="md:col-span-2">
                    <span className="text-sm font-medium">Handover note <span className="font-normal text-muted-foreground">(optional)</span></span>
                    <textarea value={handoverNote} onChange={(event) => setHandoverNote(event.target.value)} rows={3} maxLength={1000} className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" placeholder="What should your reliever know or take care of?" />
                  </label>
                )}
              </>
            )}

            <label className="md:col-span-2">
              <span className="text-sm font-medium">Reason <span className="font-normal text-muted-foreground">(optional)</span></span>
              <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={4} maxLength={1000} className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" placeholder="Add useful context for your approver." />
            </label>
          </div>

          {dayPreview && (
            <div className="mt-5 rounded-md border border-border bg-muted/30 px-4 py-3 text-sm" aria-live="polite">
              <span className="font-medium">{dayPreview.numberOfDays} working {dayPreview.numberOfDays === 1 ? 'day' : 'days'}</span>
              {dayPreview.excludedHolidays.length > 0 && (
                <span className="text-muted-foreground"> (excludes: {dayPreview.excludedHolidays.map((holiday) => holiday.name || holiday.date).join(', ')})</span>
              )}
            </div>
          )}
          {selectedEntitlement && (
            <div className="mt-5 rounded-md border border-border bg-muted/30 px-4 py-3 text-sm">
              <span className="font-medium">{getLeaveTypeLabel(leaveType, selectedEntitlement.leaveTypeName)}</span>
              <span className="text-muted-foreground"> · {selectedEntitlement.used} used · {selectedEntitlement.pending} pending · {selectedEntitlement.available} available</span>
              {selectedLeaveType?.effectiveMaxConsecutiveDays && <span className="text-muted-foreground"> · up to {selectedLeaveType.effectiveMaxConsecutiveDays} working days per request</span>}
            </div>
          )}
          <div className="mt-5 rounded-md border border-border bg-muted/30 px-4 py-3 text-sm" data-testid="approval-route-preview" aria-live="polite">
            {routeLoading ? (
              <span className="text-muted-foreground">Checking who will approve this request…</span>
            ) : routeDescription ? (
              <>
                <span>This request will go to <span className="font-semibold">{routeDescription.approver}</span>.</span>
                <span className="block text-xs text-muted-foreground">{routeDescription.how}</span>
              </>
            ) : (
              <span className="text-muted-foreground">{routeError || 'This request will go to HR.'}</span>
            )}
          </div>
          {leaveTypes.length === 0 && <p className="mt-4 text-sm text-amber-700">Your organization has no active leave types. Contact an administrator.</p>}
          {error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}

          <div className="mt-6 flex justify-end gap-3">
            <Button type="button" variant="outline" onClick={() => router.back()}>Cancel</Button>
            <Button type="submit" disabled={submitting || leaveTypes.length === 0}>{submitting ? 'Submitting…' : 'Submit request'}</Button>
          </div>
        </form>
      </div>
    </Layout>
  );
}
