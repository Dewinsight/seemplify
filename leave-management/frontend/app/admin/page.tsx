'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { CalendarCheck, CalendarDays, CalendarHeart, ClipboardCheck, GitBranch, History, Settings2, Users } from '@/components/SeemplifyIcons';

import Layout from '@/components/Layout';
import HolidayCorrectionsPanel from '@/components/admin/HolidayCorrectionsPanel';
import LeaveAuditPanel from '@/components/admin/LeaveAuditPanel';
import LeaveTypesPanel from '@/components/admin/LeaveTypesPanel';
import RelieverSettingCard from '@/components/admin/RelieverSettingCard';
import PeopleEntitlementsPanel from '@/components/admin/PeopleEntitlementsPanel';
import PublicHolidaysPanel from '@/components/admin/PublicHolidaysPanel';
import ReportingLinesPanel from '@/components/admin/ReportingLinesPanel';
import WorkforceCalendarPanel from '@/components/admin/WorkforceCalendarPanel';
import { useAuth } from '@/context/AuthContext';
import { canApproveLeave, cn, hasLeaveHrAccess } from '@/lib/utils';

type AdminTab = 'leave-types' | 'people' | 'calendar' | 'public-holidays' | 'holiday-corrections' | 'audit' | 'reporting-lines';
const tabs: Array<{ id: AdminTab; label: string; icon: typeof Settings2; hrOnly?: boolean }> = [
  { id: 'leave-types', label: 'Leave types', icon: Settings2 },
  { id: 'people', label: 'People', icon: Users },
  { id: 'calendar', label: 'Workforce calendar', icon: CalendarDays },
  { id: 'public-holidays', label: 'Public holidays', icon: CalendarHeart },
  { id: 'holiday-corrections', label: 'Holiday corrections', icon: CalendarCheck },
  { id: 'audit', label: 'Audit history', icon: History },
  { id: 'reporting-lines', label: 'No line manager', icon: GitBranch, hrOnly: true },
];

function LeaveAdminContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { currentOrganization, isAuthenticated, isLoading } = useAuth();
  const requestedTab = searchParams.get('tab') as AdminTab | null;
  const permissions = currentOrganization?.appPermissions?.['leave-management'] || [];
  const isAdmin = currentOrganization?.role === 'owner' || currentOrganization?.role === 'admin' || permissions.includes('*') || permissions.includes('manage_policies') || permissions.includes('manage_leaves');
  // SS-6: HR managers may open the reporting-lines tab only. The API enforces
  // HR-only access server-side; this just decides what to show.
  const isHr = isAdmin || hasLeaveHrAccess(currentOrganization);
  const allowed = isAdmin || isHr;
  // Holiday corrections needs manage_leaves on the server, so only show it to those who have it.
  const canManageLeaves = currentOrganization?.role === 'owner' || currentOrganization?.role === 'admin' || permissions.includes('*') || permissions.includes('manage_leaves');
  // Public holidays needs manage_policies on the server.
  const canManagePolicies = currentOrganization?.role === 'owner' || currentOrganization?.role === 'admin' || permissions.includes('*') || permissions.includes('manage_policies');
  const visibleTabs = tabs.filter((item) => (isAdmin || item.hrOnly)
    && (item.id !== 'holiday-corrections' || canManageLeaves)
    && (item.id !== 'public-holidays' || canManagePolicies));
  // Worked out on every render: on the first render the organization (and so
  // most tabs) may not be loaded yet, so a tab picked then would stick to the
  // wrong one and ignore ?tab= on reload or deep links.
  const [chosenTab, setChosenTab] = useState<AdminTab | null>(null);
  const preferredTab = chosenTab ?? requestedTab;
  const activeTab = visibleTabs.some((item) => item.id === preferredTab) ? preferredTab! : visibleTabs[0]?.id;

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.push('/login');
    else if (!isLoading && currentOrganization && !allowed) router.push('/dashboard');
  }, [allowed, currentOrganization, isAuthenticated, isLoading, router]);

  function selectTab(next: AdminTab) {
    setChosenTab(next);
    router.replace(`/admin?tab=${next}`, { scroll: false });
  }

  if (isLoading || !allowed) return <Layout><div className="py-16 text-center text-sm text-muted-foreground">Checking administrator access…</div></Layout>;

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-2xl font-semibold tracking-tight">Leave administration</h1><p className="mt-1 text-sm text-muted-foreground">Configure organization defaults, manage employee exceptions, and review every change.</p></div>{canApproveLeave(currentOrganization) && <Link href="/approvals" className="inline-flex h-10 items-center gap-2 rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"><ClipboardCheck className="h-4 w-4" /> Review leave requests</Link>}</div>
        <div className="border-b border-border" role="tablist" aria-label="Leave administration sections"><div className="flex gap-6 overflow-x-auto">{visibleTabs.map((item) => <button key={item.id} role="tab" aria-selected={activeTab === item.id} onClick={() => selectTab(item.id)} className={cn('flex items-center gap-2 border-b-2 px-1 py-3 text-sm font-medium', activeTab === item.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}><item.icon className="h-4 w-4" />{item.label}</button>)}</div></div>
        {activeTab === 'leave-types' && <><RelieverSettingCard /><LeaveTypesPanel /></>}
        {activeTab === 'people' && <PeopleEntitlementsPanel />}
        {activeTab === 'calendar' && <WorkforceCalendarPanel />}
        {activeTab === 'public-holidays' && <PublicHolidaysPanel onOpenHolidayCorrections={canManageLeaves ? () => selectTab('holiday-corrections') : undefined} />}
        {activeTab === 'holiday-corrections' && <HolidayCorrectionsPanel />}
        {activeTab === 'audit' && <LeaveAuditPanel />}
        {activeTab === 'reporting-lines' && <ReportingLinesPanel />}
      </div>
    </Layout>
  );
}

// Reading the address query needs a Suspense boundary when the page is built ahead of time.
export default function LeaveAdminPage() {
  return (
    <Suspense fallback={null}>
      <LeaveAdminContent />
    </Suspense>
  );
}
