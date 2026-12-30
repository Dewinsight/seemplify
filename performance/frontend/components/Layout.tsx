'use client';

import { ProductMark } from '@/components/ProductMark';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useRoles } from '@/lib/workScope';
import { useThemeMode } from '@/context/ThemeContext';
import {
  TrendingUp,
  Target,
  FileText,
  Users,
  Settings,
  Menu,
  X,
  ChevronDown,
  Building2,
  LayoutGrid,
  MessageSquare,
  CalendarDays,
  Sprout,
  ListChecks,
  ClipboardCheck,
  UserRound,
  BriefcaseBusiness,
  ShieldCheck,
  BarChart3,
  HeartHandshake,
  Award,
  FolderKanban,
  Gauge,
  GitBranch,
  Contact,
  Lightbulb,
} from '@/components/SeemplifyIcons';
import { useUserContext, useCurrentTeam } from '@/lib/hooks';
import { authApi } from '@/lib/api';
import { exitPerformanceToHub } from '@/lib/productExit';
import PageGuide from './PageGuide';
import ThemePreferenceMenu from './ThemePreferenceMenu';
import { ActionCentreBell } from './ActionCentre';

type NavItem = {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  section: 'main' | 'mine' | 'team' | 'insights' | 'growth' | 'administration';
};

type NavGroup = {
  section: Exclude<NavItem['section'], 'main'>;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

type OrganizationOption = {
  id: string;
  name?: string;
  role?: string;
};

type TeamOption = {
  id: string;
  name?: string;
  organizationId?: string;
  role?: string;
};

function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

const IDP_PEOPLE_URL = `${process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000'}/people`;

const NAV_GROUPS: NavGroup[] = [
  { section: 'mine', label: 'My work', icon: UserRound },
  { section: 'team', label: 'Team', icon: Users },
  { section: 'administration', label: 'Administration', icon: ShieldCheck },
  { section: 'insights', label: 'Insights', icon: BarChart3 },
  { section: 'growth', label: 'Growth', icon: Sprout },
];

export default function Layout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { user: authUser, currentOrganization: authCurrentOrg, switchOrganization, isLoading: authLoading } = useAuth();
  const {
    user,
    isManager,
    isHRAdmin,
    teams,
    currentTeam: contextCurrentTeam,
    features,
    isLoading: contextLoading,
    isError: contextError,
  } = useUserContext();
  const { currentTeam, mutate: mutateCurrentTeam } = useCurrentTeam();
  const { leadsTeam } = useRoles();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [orgDropdownOpen, setOrgDropdownOpen] = useState(false);
  const [userDropdownOpen, setUserDropdownOpen] = useState(false);
  const [openNavGroup, setOpenNavGroup] = useState<NavGroup['section'] | null>(null);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const [switchingTeam, setSwitchingTeam] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const mobilePanelRef = useRef<HTMLDivElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);
  const closeShellMenus = useCallback(() => {
    setOpenNavGroup(null);
    setOrgDropdownOpen(false);
    setUserDropdownOpen(false);
  }, []);

  useEffect(() => {
    if (!openNavGroup && !orgDropdownOpen && !userDropdownOpen) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.hasAttribute('data-shell-trigger')) menuTriggerRef.current = active;
    const frame = requestAnimationFrame(() => {
      shellRef.current?.querySelector<HTMLElement>('[data-shell-menu] a[href], [data-shell-menu] button:not([disabled])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [openNavGroup, orgDropdownOpen, userDropdownOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const desktop = window.matchMedia('(min-width: 1024px)');
    if (desktop.matches) {
      const closeFrame = requestAnimationFrame(() => setMobileOpen(false));
      return () => cancelAnimationFrame(closeFrame);
    }
    const closeOnDesktop = (event: MediaQueryListEvent) => { if (event.matches) setMobileOpen(false); };
    desktop.addEventListener('change', closeOnDesktop);
    const previousOverflow = document.body.style.overflow;
    const trigger = mobileTriggerRef.current;
    document.body.style.overflow = 'hidden';
    const frame = requestAnimationFrame(() => mobilePanelRef.current?.querySelector<HTMLButtonElement>('button')?.focus());
    return () => {
      cancelAnimationFrame(frame);
      desktop.removeEventListener('change', closeOnDesktop);
      document.body.style.overflow = previousOverflow;
      trigger?.focus();
    };
  }, [mobileOpen]);

  function handleShellKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (mobileOpen && mobilePanelRef.current) {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); setMobileOpen(false); return;
      }
      if (event.key === 'Tab') {
        const items = Array.from(mobilePanelRef.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]):not([tabindex="-1"]),[tabindex="0"]')).filter(item => item.getClientRects().length > 0);
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && target === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && target === last) { event.preventDefault(); first?.focus(); }
      }
      return;
    }
    const menu = target.closest<HTMLElement>('[data-shell-menu]');
    if (!menu && target.hasAttribute('data-shell-trigger') && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      if (target.getAttribute('aria-expanded') !== 'true') target.click();
      else shellRef.current?.querySelector<HTMLElement>('[data-shell-menu] a[href], [data-shell-menu] button:not([disabled])')?.focus();
      return;
    }
    if (!menu) return;
    if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); closeShellMenus(); menuTriggerRef.current?.focus(); return;
    }
    const items = Array.from(menu.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'));
    const index = items.indexOf(target);
    let next: number;
    if (event.key === 'ArrowDown') next = (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault(); items[next]?.focus();
  }


  // Get current team (from hook or context)
  const activeCurrentTeam = currentTeam || contextCurrentTeam;

  // Get organizations from auth user - includes IDP data
  const orgs = (authUser?.idpOrganizations || authUser?.organizations || []) as OrganizationOption[];

  // Current organization from AuthContext (synced with IDP)
  const currentOrganization = authCurrentOrg || orgs.find((organization) => organization.id === authCurrentOrg?.id) || orgs[0];
  const showOrgSwitcher = orgs.length > 1;

  // Filter teams by current organization
  const orgTeams = (teams as TeamOption[]).filter((team) => {
    const orgId = authCurrentOrg?.id || authCurrentOrg?._id?.toString() || authCurrentOrg;
    return team.organizationId === orgId;
  });
  const rolloutVisibilityReady = !contextLoading && !contextError;

  // One menu for everyone, built from the person's role. Their own work comes
  // first; team and organization areas appear only when the role allows them.
  const navigation: NavItem[] = useMemo(() => {
    const appraisalsEnabled = rolloutVisibilityReady && features.canonicalAppraisals !== false;
    const continuousEnabled = rolloutVisibilityReady && features.continuousPerformance !== false;
    const supportPlansEnabled = continuousEnabled && features.performanceSupportPlans !== false;
    const recognitionEnabled = continuousEnabled && features.recognition !== false;
    const projectFeedbackEnabled = continuousEnabled && features.projectFeedback !== false;
    const managerPracticeEnabled = continuousEnabled && features.managerPracticeInsights !== false;
    const talentPlanningEnabled = appraisalsEnabled && features.talentPlanning !== false;
    const competencyEnabled = rolloutVisibilityReady && features.competencyAssessments === true;
    const hasRoleGroups = leadsTeam || isHRAdmin;
    const own = hasRoleGroups ? 'mine' as const : 'main' as const;
    const competencySection = isHRAdmin ? 'administration' as const : leadsTeam ? 'team' as const : 'growth' as const;

    return [
      { name: 'Dashboard', href: '/dashboard', icon: TrendingUp, section: 'main' },
      { name: 'My OKRs', href: '/okrs?view=my', icon: Target, section: own },
      { name: 'My Scorecard', href: '/scorecards?view=mine', icon: BarChart3, section: own },
      ...(appraisalsEnabled ? [{ name: 'My Appraisals', href: '/appraisals?view=personal', icon: FileText, section: own }] : []),
      ...(leadsTeam ? [
        { name: 'Team Members', href: '/team?view=team', icon: Users, section: 'team' as const },
        { name: 'Team OKRs', href: '/okrs?view=team', icon: Target, section: 'team' as const },
        ...(isHRAdmin ? [] : [{ name: 'Team Scorecards', href: '/scorecards?view=team', icon: BarChart3, section: 'team' as const }]),
        ...(appraisalsEnabled ? [{ name: 'Team Appraisals', href: '/appraisals?view=team', icon: FileText, section: 'team' as const }] : []),
        ...(supportPlansEnabled ? [{ name: 'Team Support Plans', href: '/support-plans?view=team', icon: HeartHandshake, section: 'team' as const }] : []),
      ] : []),
      ...(isHRAdmin ? [
        { name: 'Overview', href: '/admin', icon: ShieldCheck, section: 'administration' as const },
        { name: 'People & teams', href: '/team?view=organization', icon: Users, section: 'administration' as const },
        { name: 'Organization OKRs', href: '/okrs?view=organization', icon: Target, section: 'administration' as const },
        { name: 'Scorecards', href: '/scorecards?view=organization', icon: BarChart3, section: 'administration' as const },
        { name: 'Periods', href: '/periods', icon: CalendarDays, section: 'administration' as const },
        ...(appraisalsEnabled ? [
          { name: 'Appraisals', href: '/appraisals?view=organization', icon: FileText, section: 'administration' as const },
          { name: 'Cycles', href: '/competency/cycles', icon: Settings, section: 'administration' as const },
          { name: 'Calibration', href: '/admin/calibration', icon: ClipboardCheck, section: 'administration' as const },
          { name: 'Reports', href: '/admin/reports', icon: BarChart3, section: 'administration' as const },
        ] : []),
        ...(supportPlansEnabled ? [{ name: 'Support Reviews', href: '/support-plans?view=hr_review', icon: HeartHandshake, section: 'administration' as const }] : []),
      ] : []),
      ...(competencyEnabled || isHRAdmin ? [{ name: 'Competency assessments', href: '/competency', icon: ListChecks, section: competencySection }] : []),
      ...(hasRoleGroups ? [
        { name: 'Analytics', href: '/analytics', icon: TrendingUp, section: 'insights' as const },
        ...(talentPlanningEnabled ? [{ name: 'Talent Planning', href: '/talent', icon: GitBranch, section: 'insights' as const }] : []),
        ...(managerPracticeEnabled && leadsTeam ? [{ name: 'Coaching', href: '/coaching', icon: Gauge, section: 'insights' as const }] : []),
      ] : []),
      ...(continuousEnabled ? [
        { name: 'Feedback', href: '/feedback', icon: MessageSquare, section: 'growth' as const },
        { name: '1:1s', href: '/one-on-ones', icon: CalendarDays, section: 'growth' as const },
        { name: 'Check-ins', href: '/check-ins', icon: ClipboardCheck, section: 'growth' as const },
        { name: 'Development', href: '/development', icon: Sprout, section: 'growth' as const },
        ...(supportPlansEnabled ? [{ name: 'Support Plans', href: '/support-plans?view=mine', icon: HeartHandshake, section: 'growth' as const }] : []),
        ...(recognitionEnabled ? [{ name: 'Recognition', href: '/recognition', icon: Award, section: 'growth' as const }] : []),
        ...(projectFeedbackEnabled ? [{ name: 'Project Feedback', href: '/project-feedback', icon: FolderKanban, section: 'growth' as const }] : []),
      ] : []),
      // SS-9: Identity owns the People directory; one click away for everyone.
      { name: 'People', href: IDP_PEOPLE_URL, icon: Contact, section: 'main' },
    ];
  }, [features.canonicalAppraisals, features.competencyAssessments, features.continuousPerformance, features.managerPracticeInsights, features.performanceSupportPlans, features.projectFeedback, features.recognition, features.talentPlanning, isHRAdmin, leadsTeam, rolloutVisibilityReady]);

  const visibleNavGroups = NAV_GROUPS.filter((group) => navigation.some((item) => item.section === group.section));

  // Several items can open the same page with a different view. The one whose
  // view is in the address is current; without a view it is the first of them.
  const activeHref = useMemo(() => {
    const view = searchParams.get('view');
    const pathOf = (item: NavItem) => item.href.split('?')[0];
    const samePage = navigation.filter((item) => pathOf(item) === pathname);
    if (samePage.length > 0) {
      return (samePage.find((item) => view && item.href.endsWith(`view=${view}`)) || samePage[0]).href;
    }
    const parents = navigation.filter((item) => pathOf(item) !== '/dashboard' && pathname.startsWith(`${pathOf(item)}/`));
    const longest = Math.max(0, ...parents.map((item) => pathOf(item).length));
    const closest = parents.filter((item) => pathOf(item).length === longest);
    // A single record may be the person's own or someone else's, so nothing is
    // marked when more than one item could be its parent.
    return closest.length === 1 ? closest[0].href : '';
  }, [navigation, pathname, searchParams]);
  const isNavItemActive = (item: NavItem) => item.href === activeHref;

  // Handle organization switch
  const handleSwitchOrganization = async (orgId: string) => {
    if (switchingOrg) return;
    setSwitchingOrg(true);
    setOrgDropdownOpen(false);
    try {
      await switchOrganization(orgId);
      // Reset team when switching org (teams are org-specific)
      if (mutateCurrentTeam) {
        mutateCurrentTeam();
      }
    } catch (error) {
      console.error('Failed to switch organization:', error);
      setSwitchingOrg(false);
    }
  };

  // Handle team switch (within current organization)
  const handleSwitchTeam = async (teamId: string) => {
    if (switchingTeam) return;
    setSwitchingTeam(true);
    try {
      await authApi.switchTeam(teamId);
      // Refresh current team data
      if (mutateCurrentTeam) {
        mutateCurrentTeam();
      }
      // Refresh user context to get updated team info
      window.location.reload(); // Simple reload to refresh all data
    } catch (error) {
      console.error('Failed to switch team:', error);
      setSwitchingTeam(false);
    }
  };

  const { mode } = useThemeMode();
  const isDarkMode = mode === 'dark';
  const hubUrl = process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000';
  const handleHubExit = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void exitPerformanceToHub(hubUrl);
  };
  const showNoOrganizations = !authLoading && !!authUser && orgs.length === 0;

  if (showNoOrganizations) {
    return (
      <div className={cn(
        "performance-shell",
        isDarkMode ? "bg-[var(--suite-canvas)]" : "bg-[var(--suite-canvas)]"
      )}>
        <div className="relative mx-auto px-4 py-16 lg:px-8 max-w-3xl">
          <div className={cn(
            "rounded-2xl border p-8 text-center shadow-2xl",
            isDarkMode
              ? "bg-[var(--suite-surface)] border-zinc-700/50"
              : "bg-white border-gray-200"
          )}>
            <div className={cn(
              "mx-auto mb-6 h-16 w-16 rounded-2xl flex items-center justify-center",
              isDarkMode
                ? "bg-zinc-800/70 text-blue-300"
                : "bg-blue-50 text-blue-700"
            )}>
              <Building2 className="h-8 w-8" />
            </div>
            <h1 className={cn(
              "text-2xl font-semibold",
              isDarkMode ? "text-white" : "text-gray-900"
            )}>
              No organizations yet
            </h1>
            <p className={cn(
              "mt-3 text-sm",
              isDarkMode ? "text-zinc-400" : "text-gray-600"
            )}>
              To use Performance Management, you need to belong to an organization.
            </p>
            <p className={cn(
              "mt-1 text-sm",
              isDarkMode ? "text-zinc-500" : "text-gray-500"
            )}>
              Return to the hub to join or create one.
            </p>
            <a
              href={hubUrl}
              onClick={handleHubExit}
              className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[var(--suite-accent)] px-4 py-2.5 text-sm font-semibold text-[var(--suite-action-ink)] transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/50"
            >
              <LayoutGrid className="h-4 w-4" />
              Return to Hub
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={shellRef} onKeyDown={handleShellKeyDown} onBlurCapture={(event) => {
      const menu = (event.target as HTMLElement).closest('[data-shell-menu]');
      if (menu && !menu.contains(event.relatedTarget as Node | null)) closeShellMenus();
    }} className={cn(
      "performance-shell",
        isDarkMode ? "bg-[var(--suite-canvas)]" : "bg-[var(--suite-canvas)]"
    )}>
      <a href="#performance-main" className="performance-skip-link">Skip to content</a>
      {/* Background Noise */}

      {/* Top Navbar */}
      <nav aria-label="Performance navigation" data-testid="performance-header" inert={mobileOpen} className="performance-chrome fixed top-0 left-0 right-0 z-50 border-b">
        <div className="mx-auto max-w-[100rem] px-4 lg:px-6">
          <div className="flex h-16 items-center justify-between gap-4">
            {/* Logo */}
            <Link href="https://seemplifyai.com" aria-label="Performance Management by Seemplify" className="flex shrink-0 items-center gap-2.5 group">
              <ProductMark size={34} />
              <div className="hidden sm:block lg:hidden xl:block">
                <div className={cn(
                  "whitespace-nowrap text-sm font-semibold leading-tight transition-colors",
                  isDarkMode ? "text-white" : "text-gray-900"
                )}>Performance Management</div>
                <div className={cn(
                  "text-xs leading-tight transition-colors",
                  isDarkMode ? "text-zinc-400" : "text-gray-500"
                )}>by Seemplify</div>
              </div>
            </Link>

            {/* Desktop Navigation */}
            <div className="hidden min-w-0 items-center gap-0.5 lg:flex" aria-label="Primary navigation" data-testid="desktop-primary-navigation">
              {navigation.filter((item) => item.section === 'main' && item.name !== 'People').map((item) => {
                const active = isNavItemActive(item);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={isNavItemActive(item) ? 'page' : undefined}
                    className={cn(
                      'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium transition-colors duration-150',
                      active
                        ? isDarkMode
                          ? 'bg-zinc-800/80 text-white'
                          : 'bg-gray-100 text-gray-900'
                        : isDarkMode
                          ? 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                    )}
                  >
                    <item.icon className="h-4 w-4" />
                    {item.name}
                    {item.badge && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--suite-accent)] text-[var(--suite-action-ink)]">
                        {item.badge}
                      </span>
                    )}
                  </Link>
                );
              })}
              {visibleNavGroups.map((group) => {
                const items = navigation.filter((item) => item.section === group.section);
                const groupActive = items.some(isNavItemActive);
                const groupOpen = openNavGroup === group.section;
                const GroupIcon = group.icon;
                return (
                  <div className="relative" key={group.section}>
                  <button
                    type="button"
                    data-shell-trigger
                    onClick={() => { const next = openNavGroup === group.section ? null : group.section; closeShellMenus(); setOpenNavGroup(next); }}
                    className={cn(
                      'relative z-50 flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
                      groupActive
                        ? isDarkMode ? 'bg-zinc-800/80 text-white' : 'bg-gray-100 text-gray-900'
                        : isDarkMode ? 'text-zinc-400 hover:text-white hover:bg-zinc-800/50' : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                    )}
                    aria-expanded={groupOpen}
                    aria-haspopup="menu"
                  >
                    <GroupIcon className="h-4 w-4" />
                    {group.label}
                    <ChevronDown className="h-4 w-4" />
                  </button>
                  {groupOpen && (
                    <>
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-hidden="true"
                        className="fixed inset-0 z-40 cursor-default"
                        onClick={() => setOpenNavGroup(null)}
                      />
                      <div
                        className={cn(
                          'absolute left-0 top-11 z-50 w-56 overflow-hidden rounded-lg border py-1 shadow-lg',
                          isDarkMode ? 'border-zinc-800 bg-zinc-950' : 'border-gray-200 bg-white'
                        )}
                        role="menu"
                        data-shell-menu
                        aria-label={`${group.label} navigation`}
                      >
                        {items.map((item) => (
                          <Link
                            key={item.href}
                            href={item.href}
                    aria-current={isNavItemActive(item) ? 'page' : undefined}
                            onClick={() => setOpenNavGroup(null)}
                            className={cn(
                              'flex items-center gap-2 px-3 py-2.5 text-sm transition-colors',
                              isNavItemActive(item)
                                ? isDarkMode ? 'bg-zinc-900 text-white' : 'bg-gray-100 text-gray-900'
                                : isDarkMode ? 'text-zinc-300 hover:bg-zinc-900' : 'text-gray-700 hover:bg-gray-50'
                            )}
                            role="menuitem"
                          >
                            <item.icon className="h-4 w-4" />
                            {item.name}
                          </Link>
                        ))}
                      </div>
                    </>
                  )}
                  </div>
                );
              })}
              {navigation.filter((item) => item.name === 'People').map((item) => {
                const active = isNavItemActive(item);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={isNavItemActive(item) ? 'page' : undefined}
                    className={cn(
                      'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-medium transition-colors duration-150',
                      active
                        ? isDarkMode
                          ? 'bg-zinc-800/80 text-white'
                          : 'bg-gray-100 text-gray-900'
                        : isDarkMode
                          ? 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                          : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                    )}
                  >
                    <item.icon className="h-4 w-4" />
                    {item.name}
                    {item.badge && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--suite-accent)] text-[var(--suite-action-ink)]">
                        {item.badge}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>

            {/* Right Side Actions */}
            <div className="flex shrink-0 items-center gap-2" data-testid="desktop-header-actions">
              {rolloutVisibilityReady && features.notifications !== false && <ActionCentreBell />}
              <ThemePreferenceMenu />

              {/* Organization & Team Switcher */}
              <div className="relative hidden min-[1500px]:block">
                <button
                  data-shell-trigger
                  aria-label="Organization and team"
                  aria-haspopup="menu"
                  aria-expanded={orgDropdownOpen}
                  onClick={() => { const next = !orgDropdownOpen; closeShellMenus(); setOrgDropdownOpen(next); }}
                  className={cn(
                    "flex items-center gap-2 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-sm transition-colors",
                    isDarkMode
                      ? "border-zinc-800 bg-zinc-900/50 text-zinc-300 hover:bg-zinc-800/70"
                      : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                  )}
                >
                  <Building2 className="h-4 w-4" />
                  <div className="flex flex-col items-start">
                    <span className="max-w-[108px] truncate text-xs font-medium">{currentOrganization?.name || 'Organization'}</span>
                    {activeCurrentTeam && (
                      <span className={cn("max-w-[108px] truncate text-[10px]", isDarkMode ? "text-zinc-500" : "text-gray-500")}>
                        {activeCurrentTeam.name || 'Team'}
                      </span>
                    )}
                  </div>
                  <ChevronDown className={cn("h-4 w-4", isDarkMode ? "text-zinc-500" : "text-gray-400")} />
                </button>
                {orgDropdownOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setOrgDropdownOpen(false)}
                    />
                    <div role="menu" data-shell-menu aria-label="Organization and team" className={cn(
                      "performance-menu absolute right-0 top-12 w-72 max-w-[calc(100vw-2rem)] rounded-xl border overflow-hidden z-50",
                      isDarkMode
                        ? "border-white/[0.08] bg-zinc-950"
                        : "border-gray-200 bg-white"
                    )}>
                      {/* Current Organization Header */}
                      <div className={cn(
                        "px-4 py-3 border-b",
                        isDarkMode ? "border-zinc-800/60 bg-zinc-900/50" : "border-gray-100 bg-gray-50"
                      )}>
                        <div className="flex items-center gap-2">
                          <Building2 className={cn("h-4 w-4", isDarkMode ? "text-blue-400" : "text-blue-700")} />
                          <span className={cn("text-sm font-semibold", isDarkMode ? "text-white" : "text-gray-900")}>
                            {currentOrganization?.name || 'Organization'}
                          </span>
                        </div>
                        {showOrgSwitcher && (
                          <span className={cn("text-xs mt-1 block", isDarkMode ? "text-zinc-500" : "text-gray-500")}>
                            {orgs.length} organizations available
                          </span>
                        )}
                      </div>

                      {/* Teams Section */}
                      <div className={cn("py-2", isDarkMode ? "border-b border-zinc-800/60" : "border-b border-gray-100")}>
                        <div className={cn("px-4 py-1 text-xs font-medium uppercase tracking-wider", isDarkMode ? "text-zinc-500" : "text-gray-400")}>
                          Teams
                        </div>
                        {orgTeams.length > 0 ? (
                          orgTeams.map((team) => {
                            const isCurrentTeam = team.id === activeCurrentTeam?.id;
                            return (
                              <button
                                key={team.id}
                                onClick={() => !isCurrentTeam && handleSwitchTeam(team.id)}
                                disabled={switchingTeam || isCurrentTeam}
                                className={cn(
                                  'w-full text-left px-4 py-2 text-sm transition-colors flex items-center justify-between',
                                  isDarkMode
                                    ? cn('hover:bg-zinc-800/70', isCurrentTeam && 'bg-zinc-800/70')
                                    : cn('hover:bg-gray-50', isCurrentTeam && 'bg-gray-100'),
                                  isCurrentTeam && 'cursor-default',
                                  switchingTeam && 'opacity-50 cursor-wait'
                                )}
                              >
                                <div className="flex items-center gap-2">
                                  <Users className="h-3.5 w-3.5" />
                                  <span className={cn("truncate", isDarkMode ? "text-zinc-200" : "text-gray-900")}>{team.name}</span>
                                </div>
                                <span className={cn("text-xs", isDarkMode ? "text-zinc-500" : "text-gray-500")}>
                                  {isCurrentTeam ? '✓' : team.role}
                                </span>
                              </button>
                            );
                          })
                        ) : (
                          <div className={cn("px-4 py-4 text-center", isDarkMode ? "text-zinc-500" : "text-gray-500")}>
                            <Users className="h-8 w-8 mx-auto mb-2 opacity-50" />
                            <p className="text-sm mb-2">No teams yet</p>
                            <a
                              href={`${hubUrl}/teams`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={cn(
                                "inline-flex items-center gap-1 text-xs font-medium px-3 py-1.5 rounded-lg transition-colors",
                                isDarkMode
                                  ? "bg-blue-500/20 text-blue-300 hover:bg-blue-500/30"
                                  : "bg-blue-100 text-blue-700 hover:bg-blue-200"
                              )}
                              onClick={() => setOrgDropdownOpen(false)}
                            >
                              Create First Team →
                            </a>
                          </div>
                        )}
                      </div>

                      {/* Switch Organization (if multiple orgs) */}
                      {showOrgSwitcher && (
                        <div className="py-2">
                          <div className={cn("px-4 py-1 text-xs font-medium uppercase tracking-wider", isDarkMode ? "text-zinc-500" : "text-gray-400")}>
                            Switch Organization
                          </div>
                          {orgs.filter((organization) => organization.id !== currentOrganization?.id).map((org) => (
                            <button
                              key={org.id}
                              onClick={() => handleSwitchOrganization(org.id)}
                              disabled={switchingOrg}
                              className={cn(
                                'w-full text-left px-4 py-2 text-sm transition-colors flex items-center justify-between',
                                isDarkMode ? 'hover:bg-zinc-800/70' : 'hover:bg-gray-50',
                                switchingOrg && 'opacity-50 cursor-wait'
                              )}
                            >
                              <div className="flex items-center gap-2">
                                <Building2 className="h-3.5 w-3.5" />
                                <span className={cn("truncate", isDarkMode ? "text-zinc-200" : "text-gray-900")}>{org.name}</span>
                              </div>
                              <span className={cn("text-xs", isDarkMode ? "text-zinc-500" : "text-gray-500")}>{org.role}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* User Menu */}
              <div className="relative">
                <button
                  data-shell-trigger
                  aria-label="Account menu"
                  aria-haspopup="menu"
                  aria-expanded={userDropdownOpen}
                  onClick={() => { const next = !userDropdownOpen; closeShellMenus(); setUserDropdownOpen(next); }}
                  className={cn(
                    "flex min-w-0 items-center gap-2 rounded-lg p-1.5 transition-colors",
                    isDarkMode ? "hover:bg-zinc-800/50" : "hover:bg-gray-100"
                  )}
                >
                  <div className="user-mark" aria-hidden="true">{user?.name?.charAt(0) || 'U'}</div>
                  <div className="hidden max-w-[132px] text-left min-[1900px]:block">
                    <div className={cn(
                      "truncate text-sm font-medium",
                      isDarkMode ? "text-white" : "text-gray-900"
                    )}>{user?.name || 'User'}</div>
                    <div className={cn(
                      "truncate text-xs",
                      isDarkMode ? "text-zinc-500" : "text-gray-500"
                    )}>{user?.email}</div>
                  </div>
                  <ChevronDown className={cn("hidden lg:block h-4 w-4", isDarkMode ? "text-zinc-500" : "text-gray-400")} />
                </button>
                {userDropdownOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setUserDropdownOpen(false)}
                    />
                    <div role="menu" data-shell-menu aria-label="Account" className={cn(
                      "performance-menu absolute right-0 top-14 w-56 max-w-[calc(100vw-2rem)] rounded-xl border overflow-hidden z-50",
                      isDarkMode ? "border-white/[0.08] bg-zinc-950" : "border-gray-200 bg-white"
                    )}>
                      <div className={cn(
                        "p-3 border-b",
                        isDarkMode ? "border-zinc-800/60" : "border-gray-100"
                      )}>
                        <div className={cn(
                          "text-sm font-medium truncate",
                          isDarkMode ? "text-white" : "text-gray-900"
                        )}>{user?.name || 'User'}</div>
                        <div className={cn(
                          "text-xs truncate",
                          isDarkMode ? "text-zinc-500" : "text-gray-500"
                        )}>{user?.email}</div>
                      </div>
                      <div className="py-2">
                        {rolloutVisibilityReady && features.notifications !== false && (
                          <Link
                            href="/action-centre"
                            className={cn(
                              "block px-4 py-2 text-sm transition-colors",
                              isDarkMode ? "text-zinc-300 hover:bg-zinc-800/70" : "text-gray-700 hover:bg-gray-50"
                            )}
                            onClick={() => setUserDropdownOpen(false)}
                          >
                            <ListChecks className="h-4 w-4 inline mr-2" />
                            Action centre
                          </Link>
                        )}
                        <Link
                          href="/ai-account"
                          className={cn(
                            "block px-4 py-2 text-sm transition-colors",
                            isDarkMode ? "text-zinc-300 hover:bg-zinc-800/70" : "text-gray-700 hover:bg-gray-50"
                          )}
                          onClick={() => setUserDropdownOpen(false)}
                        >
                          <Lightbulb className="h-4 w-4 inline mr-2" />
                          ChatGPT account
                        </Link>
                        {leadsTeam && (
                          <Link
                            href="/team?view=team"
                            className={cn(
                              "block px-4 py-2 text-sm transition-colors",
                              isDarkMode ? "text-zinc-300 hover:bg-zinc-800/70" : "text-gray-700 hover:bg-gray-50"
                            )}
                            onClick={() => setUserDropdownOpen(false)}
                          >
                            <Users className="h-4 w-4 inline mr-2" />
                            My Team
                          </Link>
                        )}
                        {isHRAdmin && (
                          <Link
                            href="/admin"
                            className={cn(
                              "block px-4 py-2 text-sm transition-colors",
                              isDarkMode ? "text-zinc-300 hover:bg-zinc-800/70" : "text-gray-700 hover:bg-gray-50"
                            )}
                            onClick={() => setUserDropdownOpen(false)}
                          >
                            <Settings className="h-4 w-4 inline mr-2" />
                            Admin Panel
                          </Link>
                        )}
                        <a
                          href={hubUrl}
                          onClick={(event) => { setUserDropdownOpen(false); handleHubExit(event); }}
                          className={cn(
                            "w-full text-left px-4 py-2 text-sm transition-colors flex items-center gap-2",
                            isDarkMode ? "text-zinc-300 hover:bg-zinc-800/70" : "text-gray-700 hover:bg-gray-50"
                          )}
                        >
                          <LayoutGrid className="h-4 w-4" />
                          Back to App Hub
                        </a>
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Mobile Menu Button */}
              <button
                className={cn(
                  "lg:hidden p-2 rounded-lg transition-colors",
                  isDarkMode ? "hover:bg-zinc-800/50" : "hover:bg-gray-100"
                )}
                ref={mobileTriggerRef}
                aria-expanded={mobileOpen}
                aria-controls="performance-mobile-navigation"
                onClick={() => { closeShellMenus(); setMobileOpen(true); }}
                aria-label="Open menu"
              >
                <Menu className={cn("h-5 w-5", isDarkMode ? "text-zinc-300" : "text-gray-600")} />
              </button>
            </div>
          </div>
        </div>
      </nav>

      {/* Mobile Slide-out Menu */}
      {mobileOpen && (
        <>
          <div
            className="fixed inset-0 bg-black/60 z-50 lg:hidden"
            onClick={() => setMobileOpen(false)}
          />
          <div ref={mobilePanelRef} id="performance-mobile-navigation" role="dialog" aria-modal="true" aria-label="Navigation" className={cn(
            "performance-mobile-panel fixed inset-y-0 right-0 w-80 max-w-[85vw] border-l z-50 lg:hidden overflow-y-auto",
            isDarkMode ? "bg-zinc-950 border-zinc-800/60" : "bg-white border-gray-200"
          )}>
            <div className="p-4">
              <div className="flex items-center justify-between mb-6">
                <div className="flex items-center gap-2">
                  <ProductMark size={36} />
                  <div>
                    <div className={cn(
                      "text-sm font-semibold",
                      isDarkMode ? "text-white" : "text-gray-900"
                    )}>Performance</div>
                    <div className={cn(
                      "text-xs",
                      isDarkMode ? "text-zinc-400" : "text-gray-500"
                    )}>by Seemplify</div>
                  </div>
                </div>
                <button
                  className={cn(
                    "p-2 rounded-lg transition-colors",
                    isDarkMode ? "hover:bg-zinc-800/50" : "hover:bg-gray-100"
                  )}
                  onClick={() => setMobileOpen(false)}
                  aria-label="Close menu"
                >
                  <X className={cn("h-5 w-5", isDarkMode ? "text-zinc-400" : "text-gray-500")} />
                </button>
              </div>

              <ThemePreferenceMenu mobile />

              {/* Mobile Organization Switcher */}
              {showOrgSwitcher && (
                <div className="mb-6">
                  <button
                    onClick={() => setOrgDropdownOpen(!orgDropdownOpen)}
                    className={cn(
                      "w-full flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm",
                      isDarkMode
                        ? "border-zinc-800 bg-zinc-900/50"
                        : "border-gray-200 bg-gray-50"
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Building2 className={cn("h-4 w-4 flex-shrink-0", isDarkMode ? "text-zinc-400" : "text-gray-500")} />
                      <span className={cn("truncate", isDarkMode ? "text-zinc-200" : "text-gray-900")}>{currentOrganization?.name || 'Select'}</span>
                    </div>
                    <ChevronDown className={cn("h-4 w-4", isDarkMode ? "text-zinc-500" : "text-gray-400")} />
                  </button>
                  {orgDropdownOpen && (
                    <div className={cn(
                      "mt-2 rounded-lg border overflow-hidden",
                      isDarkMode ? "border-white/[0.08] bg-zinc-950" : "border-gray-200 bg-white"
                    )}>
                      {orgs.map((org) => {
                        const isCurrentOrg = org.id === currentOrganization?.id;
                        return (
                          <button
                            key={org.id}
                            onClick={() => {
                              if (!isCurrentOrg) {
                                handleSwitchOrganization(org.id);
                              }
                              setMobileOpen(false);
                            }}
                            disabled={switchingOrg || isCurrentOrg}
                            className={cn(
                              'w-full text-left px-3 py-2.5 text-sm transition-colors',
                              isDarkMode
                                ? cn('hover:bg-zinc-800/70', isCurrentOrg && 'bg-zinc-800/70')
                                : cn('hover:bg-gray-50', isCurrentOrg && 'bg-gray-100'),
                              isCurrentOrg && 'cursor-default',
                              switchingOrg && 'opacity-50 cursor-wait'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className={cn("truncate", isDarkMode ? "text-zinc-200" : "text-gray-900")}>{org.name}</span>
                              <span className={cn("text-xs", isDarkMode ? "text-zinc-500" : "text-gray-500")}>
                                {isCurrentOrg ? '✓ Current' : org.role}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Mobile Navigation */}
              <div className="mb-6 space-y-1">
                <div className={cn(
                  "text-xs font-semibold px-2 mb-2",
                  isDarkMode ? "text-zinc-500" : "text-gray-500"
                )}>Navigation</div>
                {navigation.filter((item) => item.section === 'main').map((item) => {
                  const active = isNavItemActive(item);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                    aria-current={isNavItemActive(item) ? 'page' : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                        active
                          ? isDarkMode
                            ? 'bg-zinc-800/80 text-white'
                            : 'bg-gray-100 text-gray-900'
                          : isDarkMode
                            ? 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                            : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                      )}
                    >
                      <item.icon className="h-4 w-4" />
                      {item.name}
                      {item.badge && (
                        <span className="ml-auto text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--suite-accent)] text-[var(--suite-action-ink)]">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
                {visibleNavGroups.map((group) => (
                  <div key={group.section} className="pt-4 first:pt-0">
                    <div className={cn('mb-1 px-3 text-xs font-semibold', isDarkMode ? 'text-zinc-500' : 'text-gray-500')}>
                      {group.label}
                    </div>
                    {navigation.filter((item) => item.section === group.section).map((item) => {
                      const active = isNavItemActive(item);
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                    aria-current={isNavItemActive(item) ? 'page' : undefined}
                          onClick={() => setMobileOpen(false)}
                          className={cn(
                            'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                            active
                              ? isDarkMode
                                ? 'bg-zinc-800/80 text-white'
                                : 'bg-gray-100 text-gray-900'
                              : isDarkMode
                                ? 'text-zinc-400 hover:bg-zinc-800/50 hover:text-white'
                                : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                          )}
                        >
                          <item.icon className="h-4 w-4" />
                          {item.name}
                        </Link>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Main Content */}
      <main id="performance-main" tabIndex={-1} inert={mobileOpen} className="performance-main">
        <div className="performance-content">
          <PageGuide />
          {children}
        </div>
      </main>
    </div>
  );
}
