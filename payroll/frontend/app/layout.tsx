'use client';

import { ProductMark } from '@/components/ProductMark';
import { useState, useEffect, useLayoutEffect } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import Script from 'next/script';
import { useUserContext, useOrganizations } from '@/lib/hooks';
import { authApi, handleAuthCallback } from '@/lib/api';
import { resolveIdpUrl } from '@/lib/runtimeConfig';
import { exitPayrollToHub } from '@/lib/productExit';
import PageGuide from '@/components/PageGuide';
import OpenPage from '@/components/OpenPage';
import ThemePreferenceMenu from '@/components/ThemePreferenceMenu';
import { applyThemePreference, readThemePreference } from '@/lib/theme-sync';
import AttendancePresenceReporter from '@/components/AttendancePresenceReporter';
import './globals.css';
import "../design-system/suite.css";
import { isCountryPayrollPage, isPayrollSettingsPage } from '@/lib/payrollAccess';
import {
  LayoutGrid,
  FileText,
  Users,
  Clock,
  Calculator,
  Settings,
  Menu,
  X,
  ChevronDown,
  Building2,
  DollarSign,
  BarChart3,
  CheckCircle,
  Check,
  Wallet,
  Landmark,
  History,
  Coins,
  ChevronRight,
  Contact,
  FileStack,
  ArrowRightLeft,
  Globe,
} from '@/components/SeemplifyIcons';

function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

interface NavItem {
  name: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string | number;
}

interface NavDropdown {
  name: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavItem[];
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  const {
    user,
    roleDisplay,
    isHRAdmin,
    isPayrollFinance,
    canRunPayroll,
    payrollCountries,
    canOpenPayrollAdmin,
    canConfigurePayroll,
    organization,
    isLoading: contextLoading
  } = useUserContext();

  const {
    organizations,
    isLoading: orgsLoading,
  } = useOrganizations();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [mobileExpandedDropdown, setMobileExpandedDropdown] = useState<string | null>(null);

  useLayoutEffect(() => {
    applyThemePreference(readThemePreference());
  }, []);

  useEffect(() => {
    handleAuthCallback();
  }, []);

  useEffect(() => {
    setOpenDropdown(null);
    setMobileExpandedDropdown(null);
    setOrgMenuOpen(false);
    setUserMenuOpen(false);
  }, [pathname]);

  const userName = user?.name || 'User';
  const userEmail = user?.email || '';

  const orgName = organization?.name ||
    (Array.isArray(organizations) && organizations.length > 1
      ? organizations.find((o: any) => o.isCurrent)?.name || organizations[0]?.name
      : 'Organization');

  const handleSwitchOrganization = async (orgId: string) => {
    if (switchingOrg) return;
    try {
      setSwitchingOrg(true);
      setOrgMenuOpen(false);
      const response = await authApi.switchOrganization(orgId);
      if (response?.success) {
        console.log('Organization switched to:', response.organization?.name);
        window.location.reload();
      } else {
        throw new Error(response?.error || 'Failed to switch organization');
      }
    } catch (error) {
      console.error('Failed to switch organization:', error);
      setSwitchingOrg(false);
    }
  };

  const isLoginPage = pathname === '/login';
  const hubUrl = resolveIdpUrl();
  const handleHubExit = (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void exitPayrollToHub(hubUrl);
  };
  const hasOrganizations = Array.isArray(organizations) && organizations.length > 0;
  const showNoOrganizations = !contextLoading && !orgsLoading && user && !hasOrganizations;

  if (isLoginPage) {
    return (
      <html lang="en" suppressHydrationWarning>
        <body className="payroll-login-shell">
          <OpenPage />
          {children}
        </body>
      </html>
    );
  }

  if (showNoOrganizations) {
    return (
      <html lang="en" suppressHydrationWarning>
        <body className="payroll-app-shell bg-[rgb(var(--background-start-rgb))]">
          <Script src={`${hubUrl.replace(/\/$/, '')}/js/seemplify-browser-realtime.js?v=1`} strategy="afterInteractive" />
          <div className="min-h-screen flex items-center justify-center px-4 py-16">
            <div className="w-full max-w-xl rounded-2xl border border-zinc-700/50 bg-zinc-900/90 p-8 text-center shadow-2xl">
              <div className="mx-auto mb-6 h-16 w-16 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center">
                <Building2 className="h-8 w-8 text-amber-400" />
              </div>
              <h1 className="text-2xl font-semibold text-white">No organizations yet</h1>
              <p className="mt-3 text-sm text-zinc-400">
                To use Payroll Management, you need to belong to an organization.
              </p>
              <p className="mt-1 text-sm text-zinc-500">
                Return to the hub to join or create one.
              </p>
              <a
                href={hubUrl}
                onClick={handleHubExit}
                className="mt-6 inline-flex items-center gap-2 rounded-lg bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white shadow-lg transition-all hover:scale-105 focus:outline-none focus:ring-2 focus:ring-amber-500/50"
              >
                <LayoutGrid className="h-4 w-4" />
                Return to Hub
              </a>
            </div>
          </div>
        </body>
      </html>
    );
  }

  // One menu for everyone. A role adds groups to it; nothing has to be switched on.
  // This decides what is shown. The API checks the role again on every request.
  const ownItems: NavItem[] = [
    { name: 'My payslips', href: '/payslips', icon: FileText },
    { name: 'My requests', href: '/requests', icon: Clock },
    { name: 'Bank account', href: '/banking', icon: Landmark },
    { name: 'Dependents', href: '/dependents', icon: Users },
  ];

  // Someone who opens an administration address their role does not include gets
  // a plain explanation instead of an empty page and a failed request.
  const adminPageRefused = Boolean(user) && !contextLoading && pathname.startsWith('/admin')
    && !(isPayrollSettingsPage(pathname) ? canConfigurePayroll || (canOpenPayrollAdmin && !payrollCountries)
      : canOpenPayrollAdmin && (!payrollCountries || isCountryPayrollPage(pathname, canRunPayroll)));

  // Payroll finance approvers review and approve runs; nothing else of admin.
  const financeItems: NavItem[] = isPayrollFinance && !canRunPayroll ? [
    { name: 'Payroll approvals', href: '/admin/payroll-approvals', icon: CheckCircle },
    { name: 'Payroll by country', href: '/admin/group', icon: Globe },
    { name: 'Payroll reports', href: '/admin/reports', icon: BarChart3 },
  ] : [];

  // An organization admin sets payroll up without seeing anyone's pay.
  const settingsItems: NavItem[] = [
    { name: 'Legal Employers (legacy)', href: '/admin/settings/employer-entities', icon: Building2 },
    { name: 'Approvals and files', href: '/admin/settings/payroll-workflow', icon: CheckCircle },
    { name: 'Tax Rules (legacy)', href: '/admin/settings/tax', icon: Calculator },
    { name: 'Currencies', href: '/admin/currencies', icon: Coins },
  ];

  const adminDropdowns: NavDropdown[] = [
    {
      name: 'Payroll',
      icon: Wallet,
      items: [
        { name: 'Payroll by country', href: '/admin/group', icon: Globe },
        { name: 'Run Payroll', href: '/admin/run', icon: Calculator },
        { name: 'Payroll History', href: '/admin/runs', icon: History },
        { name: 'Payroll approvals', href: '/admin/payroll-approvals', icon: CheckCircle },
        { name: 'Pay change approvals', href: '/admin/approvals', icon: CheckCircle },
        { name: 'Bank changes', href: '/admin/banking-approvals', icon: Landmark },
      ],
    },
    {
      name: 'Employees',
      icon: Users,
      items: [
        { name: 'All Employees', href: '/admin/employees', icon: Users },
        { name: 'Staff pay', href: '/admin/staff-pay', icon: Wallet },
        { name: 'Setup Queue', href: '/admin/employees?setup=pending', icon: CheckCircle },
      ],
    },
    {
      name: 'Reports',
      icon: BarChart3,
      items: [
        { name: 'Analytics', href: '/admin/analytics', icon: BarChart3 },
        { name: 'Reports', href: '/admin/reports', icon: FileText },
      ],
    },
    {
      name: 'Settings',
      icon: Settings,
      items: [
        { name: 'Companies', href: '/admin/settings/companies', icon: Building2 },
        { name: 'Pay Templates', href: '/admin/settings/pay-templates', icon: FileStack },
        { name: 'Move to Pay templates', href: '/admin/settings/payroll-engine', icon: ArrowRightLeft },
        ...settingsItems,
      ],
    },
  ];

  // HR of some countries: only the pages that show one country at a time.
  const roleDropdowns = isHRAdmin ? adminDropdowns : adminDropdowns
    .map((group) => ({ ...group, items: group.items.filter((item) => isCountryPayrollPage(item.href, canRunPayroll)) }))
    .filter((group) => group.items.length > 0);

  const isItemActive = (item: NavItem) => {
    const itemPath = item.href.split('?')[0];
    return pathname === itemPath || pathname.startsWith(`${itemPath}/`);
  };

  // Staff see their own pages directly. HR has more to show, so those move into "My pay".
  const directItems: NavItem[] = [
    { name: 'Home', href: '/dashboard', icon: LayoutGrid },
    ...(canRunPayroll ? [] : [...ownItems, ...financeItems]),
  ];
  const menuGroups: NavDropdown[] = canRunPayroll
    ? [...roleDropdowns, { name: 'My pay', icon: Wallet, items: ownItems }]
    : canConfigurePayroll ? [{ name: 'Settings', icon: Settings, items: settingsItems }] : [];

  const isDropdownActive = (dropdown: NavDropdown) => dropdown.items.some(isItemActive);

  const showOrgSwitcher = Array.isArray(organizations) && organizations.length > 1;

  return (
    <html lang="en" suppressHydrationWarning>
      <body className="payroll-app-shell bg-[rgb(var(--background-start-rgb))]">
        <OpenPage />
        <Script src={`${hubUrl.replace(/\/$/, '')}/js/seemplify-browser-realtime.js?v=1`} strategy="afterInteractive" />

        <>
          <AttendancePresenceReporter />
          <div className="min-h-screen">
            <nav className="fixed top-0 left-0 right-0 z-50 border-b border-zinc-800/60 bg-zinc-950">
              <div className="mx-auto px-4 lg:px-8">
                <div className="flex h-16 items-center justify-between">
                  <Link href="https://seemplifyai.com" aria-label="Payroll by Seemplify" className="flex items-center gap-3 group">
                    <ProductMark size={34} />
                    <div className="hidden whitespace-nowrap sm:block">
                      <div className="text-sm font-semibold text-white">Payroll</div>{' '}
                      <div className="text-xs text-zinc-400">by Seemplify</div>
                    </div>
                  </Link>

                  <div className="hidden lg:flex items-center gap-1">
                    {directItems.map((item) => (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={isItemActive(item) ? 'page' : undefined}
                        className={cn(
                          'flex items-center gap-2 whitespace-nowrap px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200',
                          isItemActive(item)
                            ? 'bg-zinc-800/80 text-white'
                            : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                        )}
                      >
                        <item.icon className="hidden h-4 w-4 shrink-0 2xl:block" />
                        {item.name}
                      </Link>
                    ))}

                    {menuGroups.map((dropdown) => {
                      const isOpen = openDropdown === dropdown.name;
                      const isActive = isDropdownActive(dropdown);
                      return (
                        <div key={dropdown.name} className="relative">
                          <button
                            onClick={() => {
                              setOrgMenuOpen(false);
                              setUserMenuOpen(false);
                              setOpenDropdown(isOpen ? null : dropdown.name);
                            }}
                            className={cn(
                              'flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200',
                              isActive || isOpen
                                ? 'bg-zinc-800/80 text-white'
                                : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                            )}
                          >
                            <dropdown.icon className="hidden h-4 w-4 shrink-0 2xl:block" />
                            {dropdown.name}
                            <ChevronDown className={cn(
                              'h-3.5 w-3.5 transition-transform duration-200',
                              isOpen && 'rotate-180'
                            )} />
                          </button>
                          {isOpen && (
                            <>
                              <div
                                className="fixed inset-x-0 bottom-0 top-16 z-40"
                                onClick={() => setOpenDropdown(null)}
                              />
                              <div className="payroll-popover absolute left-0 top-11 z-50 w-52">
                                {dropdown.items.map((item) => {
                                  const itemActive = isItemActive(item);
                                  return (
                                    <Link
                                      key={item.href}
                                      href={item.href}
                                      onClick={() => setOpenDropdown(null)}
                                      className={cn('payroll-popover-item', itemActive && 'is-active')}
                                    >
                                      <item.icon className="h-4 w-4" />
                                      {item.name}
                                    </Link>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                    {/* SS-9: Identity owns the People directory; one click away for everyone. */}
                    <a
                      href={`${hubUrl}/people`}
                      className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200 text-zinc-400 hover:text-white hover:bg-zinc-800/50"
                    >
                      <Contact className="hidden h-4 w-4 shrink-0 2xl:block" />
                      People
                    </a>
                  </div>

                  <div className="flex items-center gap-3">
                    <ThemePreferenceMenu />
                    {showOrgSwitcher && (
                      <div className="hidden md:block relative">
                        <button
                          onClick={() => {
                            setOpenDropdown(null);
                            setUserMenuOpen(false);
                            setOrgMenuOpen(!orgMenuOpen);
                          }}
                          className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-800/70 transition-colors"
                        >
                          <Building2 className="h-4 w-4" />
                          <span className="max-w-[120px] truncate">{orgName}</span>
                          <ChevronDown className="h-4 w-4 text-zinc-500" />
                        </button>
                        {orgMenuOpen && (
                          <>
                            <div
                              className="fixed inset-x-0 bottom-0 top-16 z-40"
                              onClick={() => setOrgMenuOpen(false)}
                            />
                            <div className="payroll-popover absolute right-0 top-12 z-50 w-64">
                              {organizations.map((org: any) => (
                                <button
                                  key={org.id}
                                  onClick={() => !org.isCurrent && handleSwitchOrganization(org.id)}
                                  disabled={org.isCurrent || switchingOrg}
                                  className={cn('payroll-popover-item px-4 py-3', org.isCurrent && 'is-active cursor-default')}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate">{org.name}</span>
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs text-zinc-500 flex-shrink-0">{org.role}</span>
                                      {org.isCurrent && <Check className="h-4 w-4 text-green-500" />}
                                    </div>
                                  </div>
                                </button>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    <div className="relative">
                      <button
                        onClick={() => {
                          setOpenDropdown(null);
                          setOrgMenuOpen(false);
                          setUserMenuOpen(!userMenuOpen);
                        }}
                        aria-expanded={userMenuOpen}
                        className="flex items-center gap-2 rounded-lg hover:bg-zinc-800/50 p-2 transition-colors"
                      >
                        <span className="sr-only lg:hidden">Account menu</span>
                        <div className="user-mark" aria-hidden="true">{userName.charAt(0)}</div>
                        <div className="hidden lg:block text-left">
                          <div className="text-sm font-medium text-white truncate max-w-[120px]">{userName}</div>
                          <div className="text-xs text-zinc-400 truncate max-w-[120px]">{userEmail}</div>
                        </div>
                        <ChevronDown className="hidden lg:block h-4 w-4 text-zinc-500" />
                      </button>
                      {userMenuOpen && (
                        <>
                          <div
                            className="fixed inset-x-0 bottom-0 top-16 z-40"
                            onClick={() => setUserMenuOpen(false)}
                          />
                          <div className="payroll-popover absolute right-0 top-14 z-50 w-56">
                            <div className="payroll-popover-header p-3">
                              <div className="payroll-dialog-title truncate text-sm font-medium">{userName}</div>
                              <div className="payroll-dialog-copy truncate text-xs">{userEmail}</div>
                              {roleDisplay && (
                                <div className="mt-1">
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-medium">
                                    {roleDisplay}
                                  </span>
                                </div>
                              )}
                            </div>
                            <div className="py-2">
                            <a
                                href={hubUrl}
                                onClick={(event) => { setUserMenuOpen(false); handleHubExit(event); }}
                                className="payroll-popover-item px-4 py-2"
                              >
                                <LayoutGrid className="h-4 w-4" />
                                Back to App Hub
                              </a>
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    <button
                      className="lg:hidden p-2 rounded-lg hover:bg-zinc-800/50 transition-colors"
                      onClick={() => setMobileOpen(true)}
                      aria-label="Open menu"
                    >
                      <Menu className="h-5 w-5 text-zinc-300" />
                    </button>
                  </div>
                </div>
              </div>
            </nav>

            {mobileOpen && (
              <>
                <div
                  className="payroll-overlay lg:hidden"
                  onClick={() => setMobileOpen(false)}
                />
                <div className="payroll-mobile-drawer fixed inset-y-0 right-0 z-[51] w-80 max-w-[85vw] overflow-y-auto lg:hidden">
                  <div className="p-4">
                    <div className="flex items-center justify-between mb-6">
                      <div className="flex items-center gap-2">
                        <ProductMark size={36} />
                        <div>
                          <div className="text-sm font-semibold text-white">Payroll</div>
                          <div className="text-xs text-zinc-400">by Seemplify</div>
                        </div>
                      </div>
                      <button
                        className="p-2 rounded-lg hover:bg-zinc-800/50 transition-colors"
                        onClick={() => setMobileOpen(false)}
                        aria-label="Close menu"
                      >
                        <X className="h-5 w-5 text-zinc-400" />
                      </button>
                    </div>

                    <ThemePreferenceMenu mobile />

                    {showOrgSwitcher && (
                      <div className="mb-6">
                        <button
                          onClick={() => setOrgMenuOpen(!orgMenuOpen)}
                          className="w-full flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2.5 text-sm"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Building2 className="h-4 w-4 text-zinc-400 flex-shrink-0" />
                            <span className="text-zinc-200 truncate">{orgName}</span>
                          </div>
                          <ChevronDown className="h-4 w-4 text-zinc-500" />
                        </button>
                        {orgMenuOpen && (
                          <div className="payroll-popover mt-2">
                            {organizations.map((org: any) => (
                              <button
                                key={org.id}
                                onClick={() => {
                                  if (!org.isCurrent) {
                                    handleSwitchOrganization(org.id);
                                    setMobileOpen(false);
                                  }
                                }}
                                disabled={org.isCurrent || switchingOrg}
                                className={cn('payroll-popover-item px-3 py-2.5', org.isCurrent && 'is-active cursor-default')}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="truncate">{org.name}</span>
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs text-zinc-500">{org.role}</span>
                                    {org.isCurrent && <Check className="h-4 w-4 text-green-500" />}
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div role="navigation" aria-label="Menu" className="space-y-1">
                      <div className="text-xs font-semibold text-zinc-500 px-2 mb-2">Navigation</div>

                      {directItems.map((item) => (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        aria-current={isItemActive(item) ? 'page' : undefined}
                        className={cn(
                          'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                          isItemActive(item)
                            ? 'bg-zinc-800/80 text-white'
                            : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                        )}
                      >
                        <item.icon className="h-4 w-4" />
                        {item.name}
                      </Link>
                    ))}

                      {menuGroups.map((dropdown) => {
                        const isExpanded = mobileExpandedDropdown === dropdown.name;
                        const isActive = isDropdownActive(dropdown);
                        return (
                          <div key={dropdown.name}>
                            <button
                              onClick={() => setMobileExpandedDropdown(isExpanded ? null : dropdown.name)}
                              aria-expanded={isExpanded}
                              className={cn(
                                'w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                                isActive || isExpanded
                                  ? 'bg-zinc-800/80 text-white'
                                  : 'text-zinc-400 hover:text-white hover:bg-zinc-800/50'
                              )}
                            >
                              <div className="flex items-center gap-3">
                                <dropdown.icon className="h-4 w-4" />
                                {dropdown.name}
                              </div>
                              <ChevronRight className={cn(
                                'h-4 w-4 transition-transform duration-200',
                                isExpanded && 'rotate-90'
                              )} />
                            </button>
                            {isExpanded && (
                              <div className="mt-1 ml-4 pl-4 border-l border-zinc-800 space-y-1">
                                {dropdown.items.map((item) => {
                                  const itemActive = isItemActive(item);
                                  return (
                                    <Link
                                      key={item.href}
                                      href={item.href}
                                      onClick={() => setMobileOpen(false)}
                                      className={cn(
                                        'flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                                        itemActive
                                          ? 'bg-zinc-800/60 text-white'
                                          : 'text-zinc-500 hover:text-white hover:bg-zinc-800/40'
                                      )}
                                    >
                                      <item.icon className="h-4 w-4" />
                                      {item.name}
                                    </Link>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <a
                        href={`${hubUrl}/people`}
                        onClick={() => setMobileOpen(false)}
                        className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-zinc-400 hover:text-white hover:bg-zinc-800/50"
                      >
                        <Contact className="h-4 w-4" />
                        People
                      </a>
                    </div>
                  </div>
                </div>
              </>
            )}

            <main className="min-h-screen bg-[var(--suite-canvas)] pt-16 transition-colors duration-150">
              <div className="mx-auto px-4 py-8 lg:px-8 max-w-7xl">
                {adminPageRefused ? (
                  <section className="suite-card mx-auto mt-10 max-w-xl" aria-labelledby="no-access-title">
                    <h1 id="no-access-title" className="suite-card-title">{payrollCountries ? 'This page covers every country' : 'This page is for people who run payroll'}</h1>
                    <p className="suite-card-copy mt-2">
                      {payrollCountries
                        ? `Your payroll access in ${orgName} is for some countries only. If you need this page, ask the organization owner to remove that limit.`
                        : `Your role in ${orgName} covers your own pay. If you need to run payroll or see other people's pay, ask the organization owner for the payroll administrator role.`}
                    </p>
                    {payrollCountries ? <Link href="/admin/group" className="suite-button">Payroll by country</Link> : <Link href="/dashboard" className="suite-button">Go to your pay</Link>}
                  </section>
                ) : children}
              </div>
            </main>
            <PageGuide />
          </div>
        </>
      </body>
    </html>
  );
}
