'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import api, { authApi, handleAuthCallback } from '@/lib/api';
import { formatPayrollMoney } from '@/lib/payrollMoney';
import { listPaySetupEmployees, PaySetupSummary, STATE_LABELS } from '@/lib/paySetup';
import BulkAssignBar from '@/components/paySetup/BulkAssignBar';
import Link from 'next/link';
import { ExternalLink, FileUp, Search, X } from '@/components/SeemplifyIcons';
import { BusyMark } from '@/components/BusyMark';
import { canManagePayroll, canRunPayroll } from '@/lib/payrollAccess';

type IdpMember = {
    id: string;
    sub?: string;
    email?: string;
    name?: string;
    employeeId?: string;
    designation?: string;
    departmentId?: string;
    departmentName?: string;
    role?: string;
    teamId?: string;
    teamName?: string;
    team?: { id?: string; name?: string };
    teams?: Array<{ id?: string; name?: string; role?: string }>;
    teamIds?: string[];
    teamNames?: string[];
    onboardingStatus?: string;
    onboardingStatusSource?: string;
    onboardingLatestAssignmentId?: string | null;
    peopleTransition?: {
        subjectId: string;
        status: string;
        processType?: string | null;
        transitionId?: string | null;
        activeTransitionCount?: number;
        pendingTaskCount?: number;
        dueAt?: string | null;
        deepLink?: string;
    } | null;
};

type EmployeeRow = {
    userId: string;
    member?: IdpMember;
    profile?: any;
};

type EmployeeIssue = 'onboarding' | 'profile' | 'setup' | null;
const AUTO_EXCLUSION_REASONS = [
    'Automatically excluded from payroll until onboarding is completed.',
    'Automatically excluded from payroll until a payroll profile is created.',
    'Automatically excluded from payroll until payroll configuration is prepared.',
    'Automatically excluded from payroll until payroll setup is completed.',
];
const AUTOMATIC_PAYROLL_SETUP_PREFIX = 'Automatic payroll setup:';
const MANUAL_PAYROLL_EXCLUSION_REASON = 'Excluded from payroll run by payroll admin.';
const PREVIEW_ONLY_PAYROLL_SETUP_REASON = 'Automatic payroll setup: The selected country tax pack is preview only.';

function resolveTeamName(row: EmployeeRow): string {
    const profileTeam = String(row.profile?.employeeInfo?.teamName || '').trim();
    if (profileTeam && profileTeam.toLowerCase() !== 'unassigned') return profileTeam;

    const member = row.member;
    const directTeamName = String(member?.teamName || member?.team?.name || '').trim();
    if (directTeamName && directTeamName.toLowerCase() !== 'unassigned') return directTeamName;

    if (Array.isArray(member?.teamNames)) {
        const firstNamedTeam = member.teamNames.find((name) => String(name || '').trim());
        if (firstNamedTeam) return String(firstNamedTeam).trim();
    }

    if (Array.isArray(member?.teams)) {
        const firstNamedTeam = member.teams.find((team) => String(team?.name || '').trim());
        if (firstNamedTeam?.name) return String(firstNamedTeam.name).trim();
    }

    return 'Unassigned';
}

function resolveDepartmentName(row: EmployeeRow): string {
    const profileDepartment = String(row.profile?.employeeInfo?.department || '').trim();
    if (profileDepartment && profileDepartment.toLowerCase() !== 'unassigned') return profileDepartment;

    const memberDepartment = String(row.member?.departmentName || '').trim();
    if (memberDepartment) return memberDepartment;

    return 'Unassigned';
}

function resolveOnboardingStatus(row: EmployeeRow): string {
    const transition = row.member?.peopleTransition;
    if (transition?.processType === 'onboarding' && transition.status) {
        return String(transition.status).trim().toLowerCase();
    }
    return row.profile ? 'completed' : 'not_started';
}

/** Why onboarding blocks this person. Without People Transitions we cannot say it has not started. */
function getOnboardingLabel(row: EmployeeRow, transitionsAvailable: boolean): string {
    if (!transitionsAvailable && !row.member?.peopleTransition) return 'Onboarding not checked';
    const status = resolveOnboardingStatus(row);
    if (status === 'not_started') return 'Onboarding not started';
    if (status === 'cancelled') return 'Onboarding cancelled';
    return 'Onboarding in progress';
}

function isOnboardingComplete(row: EmployeeRow): boolean {
    return ['completed', 'provisioned'].includes(resolveOnboardingStatus(row));
}

function hasActiveOnboardingTransition(row: EmployeeRow): boolean {
    const transition = row.member?.peopleTransition;
    return transition?.processType === 'onboarding'
        && !['completed', 'cancelled', 'provisioned', 'not_started'].includes(String(transition.status || '').toLowerCase());
}

function getPeopleTransitionUrl(row: EmployeeRow): string {
    return String(row.member?.peopleTransition?.deepLink || '').trim();
}

function getManualPayrollSetupUrl(row: EmployeeRow): string {
    return row.profile
        ? `/admin/employees/${row.userId}`
        : `/admin/employees/configure/${row.userId}`;
}

function getEmployeeName(row: EmployeeRow): string {
    return row.profile?.employeeInfo?.name || row.member?.name || 'Unknown';
}

function getEmployeeEmail(row: EmployeeRow): string {
    return row.profile?.employeeInfo?.email || row.member?.email || '';
}

function resolveEmployeeId(row: EmployeeRow): string {
    return String(row.profile?.employeeInfo?.employeeId || row.member?.employeeId || '').trim();
}

function getMemberAccountId(row: EmployeeRow): string {
    return String(row.member?.id || row.member?.sub || row.userId || '').trim();
}

function needsPayrollProfile(row: EmployeeRow): boolean {
    return !row.profile;
}

function needsPayrollSetup(row: EmployeeRow): boolean {
    return !needsPayrollProfile(row) && (!row.profile?.basicSalary || Number(row.profile.basicSalary) === 0);
}

function getPrimaryEmployeeIssue(row: EmployeeRow): EmployeeIssue {
    if (!isOnboardingComplete(row)) return 'onboarding';
    if (needsPayrollProfile(row)) return 'profile';
    if (needsPayrollSetup(row)) return 'setup';
    return null;
}

function shouldForceExcludeFromPayroll(row: EmployeeRow): boolean {
    return getPrimaryEmployeeIssue(row) !== null;
}

function getAutoExclusionReason(row: EmployeeRow): string {
    const issue = getPrimaryEmployeeIssue(row);
    if (issue === 'onboarding') {
        return 'Automatically excluded from payroll until onboarding is completed.';
    }
    if (issue === 'profile') {
        return 'Automatically excluded from payroll until payroll configuration is prepared.';
    }
    if (issue === 'setup') {
        return 'Automatically excluded from payroll until payroll setup is completed.';
    }
    return '';
}

function isAutoExclusionReason(reason: string): boolean {
    return AUTO_EXCLUSION_REASONS.includes(String(reason || '').trim());
}

function isPreviewOnlyPayrollSetupReason(reason: string): boolean {
    return String(reason || '').trim() === PREVIEW_ONLY_PAYROLL_SETUP_REASON;
}

function isManuallyExcludedFromPayroll(row: EmployeeRow): boolean {
    const flags = row.profile?.payrollFlags || {};
    if (flags.excludeFromNextRun === true) return true;
    return flags.excludeFromNextRun === undefined
        && flags.includeInNextRun === false
        && String(flags.reviewReason || '').trim() === MANUAL_PAYROLL_EXCLUSION_REASON;
}

function getAutomaticPayrollExclusionReason(row: EmployeeRow): string {
    const flags = row.profile?.payrollFlags || {};
    const reason = String(flags.reviewReason || '').trim();
    if (isPreviewOnlyPayrollSetupReason(reason)) return '';
    if (flags.includeInNextRun === false
        && !isManuallyExcludedFromPayroll(row)
        && (flags.requiresReview === true
            || isAutoExclusionReason(reason)
            || reason.startsWith(AUTOMATIC_PAYROLL_SETUP_PREFIX))) {
        return reason || 'Complete the required payroll setup before including this employee.';
    }
    return '';
}

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-suite-accent';
const secondaryButton = `inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-suite-line-strong bg-suite-surface px-3.5 font-medium text-suite-ink transition-colors hover:bg-suite-surface-muted ${focusRing}`;
const fieldStyle = `h-10 rounded-md border border-suite-line-strong bg-suite-surface px-3 text-suite-ink placeholder:text-suite-subtle ${focusRing}`;
const rowGrid = 'gap-x-5 px-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1.05fr)_minmax(0,1.2fr)_minmax(0,1.25fr)_7rem] lg:items-center';
const statusBase = 'inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium';
const statusStyle = {
    neutral: `${statusBase} bg-suite-surface-muted text-suite-muted`,
    positive: `${statusBase} bg-suite-positive-soft text-suite-positive`,
    warning: `${statusBase} bg-suite-warning-soft text-suite-warning`,
    danger: `${statusBase} bg-suite-danger-soft text-suite-danger`,
};

/** The column name, shown on phones and read aloud everywhere. */
function CellLabel({ children }: { children: string }) {
    return <span className="block text-[13px] text-suite-muted lg:sr-only">{children}</span>;
}

function EmployeesContent() {
    const router = useRouter();
    const searchParams = useSearchParams();
    const [loading, setLoading] = useState(true);
    const [employees, setEmployees] = useState<EmployeeRow[]>([]);
    const [searchQuery, setSearchQuery] = useState('');
    const [teamFilter, setTeamFilter] = useState<string>('all');
    const [departmentFilter, setDepartmentFilter] = useState<string>('all');
    const [statusFilter, setStatusFilter] = useState<'all' | 'needs_setup' | 'configured'>(
        searchParams.get('setup') === 'pending' ? 'needs_setup' : 'all'
    );
    const [transitionsAvailable, setTransitionsAvailable] = useState(true);
    const [actionError, setActionError] = useState('');
    const [resolutionError, setResolutionError] = useState('');
    const [onboardingActionBusy, setOnboardingActionBusy] = useState(false);
    const [excludeBusyUserId, setExcludeBusyUserId] = useState('');
    const [autoExcludingUsers, setAutoExcludingUsers] = useState<string[]>([]);
    const [autoIncludingUsers, setAutoIncludingUsers] = useState<string[]>([]);
    const [resolutionUserId, setResolutionUserId] = useState('');
    const [syncNotice, setSyncNotice] = useState('');
    const [staffListAvailable, setStaffListAvailable] = useState(true);
    const [pageError, setPageError] = useState('');
    // SS-16 phase 3: which pay template each employee is on (no input values).
    const [paySetupByUserId, setPaySetupByUserId] = useState<Map<string, PaySetupSummary>>(() => new Map());
    // Employees chosen for a bulk template assignment (spec 10.2).
    const [selectedForPay, setSelectedForPay] = useState<Set<string>>(() => new Set());
    const refreshPaySetup = () => {
        listPaySetupEmployees()
            .then((setups) => setPaySetupByUserId(new Map(setups.map((setup) => [String(setup.userId), setup]))))
            .catch(() => { /* the list keeps what it showed */ });
    };
    const toggleSelectedForPay = (userId: string, selected: boolean) => {
        setSelectedForPay((current) => {
            const next = new Set(current);
            if (selected) next.add(userId); else next.delete(userId);
            return next;
        });
    };

    useEffect(() => {
        if (searchParams.get('setup') === 'pending') {
            setStatusFilter('needs_setup');
        }
    }, [searchParams]);

    useEffect(() => {
        handleAuthCallback();

        const fetchEmployees = async () => {
            try {
                const me = await authApi.getMe();
                const currentOrgId = me.currentOrganizationId;
                const currentOrg =
                    me.user?.organizations?.find((organization: any) => organization.id === currentOrgId)
                    || me.user?.organizations?.[0];

                if (!canManagePayroll(currentOrg)) {
                    router.push(canRunPayroll(currentOrg) ? '/admin/staff-pay' : '/dashboard');
                    return;
                }

                const [idpResult, profilesResult, paySetupResult] = await Promise.allSettled([
                    api.get('/payroll/idp/members'),
                    api.get('/payroll/profiles', { params: { limit: 1000 } }),
                    api.get('/payroll/pay-setup/employees'),
                ]);
                const paySetups: PaySetupSummary[] = paySetupResult.status === 'fulfilled' && Array.isArray(paySetupResult.value.data?.employees)
                    ? paySetupResult.value.data.employees
                    : [];
                setPaySetupByUserId(new Map(paySetups.map((setup) => [String(setup.userId), setup])));
                const notices: string[] = [];

                if (idpResult.status !== 'fulfilled' && profilesResult.status !== 'fulfilled') {
                    throw idpResult.reason || profilesResult.reason;
                }

                const idpPayload = idpResult.status === 'fulfilled' ? idpResult.value.data : null;
                const members: IdpMember[] = Array.isArray(idpPayload?.members) ? idpPayload.members : [];
                const profiles: any[] = profilesResult.status === 'fulfilled' && Array.isArray(profilesResult.value.data?.profiles)
                    ? profilesResult.value.data.profiles
                    : [];

                if (idpResult.status !== 'fulfilled') {
                    notices.push('The staff list cannot be reached right now. You are seeing people who already have pay details.');
                } else if (idpPayload?.syncAvailable === false) {
                    notices.push('The staff list cannot be reached right now, so some people may be missing. Sign out and in again if this continues.');
                }
                if (idpPayload?.transitionSyncAvailable === false) {
                    notices.push('Onboarding progress cannot be checked right now. You can still enter pay details yourself.');
                }

                if (profilesResult.status !== 'fulfilled') {
                    notices.push('Pay details could not be loaded, so everyone shows as needing setup. Refresh the page to try again.');
                }

                const profileByUserId = new Map<string, any>();
                profiles.forEach((profile) => {
                    if (profile?.userId) profileByUserId.set(String(profile.userId), profile);
                });

                const rows: EmployeeRow[] = members
                    .map((member) => {
                        const userId = String(member?.sub || member?.id || '').trim();
                        return {
                            userId,
                            member,
                            profile: userId ? profileByUserId.get(userId) : undefined,
                        };
                    })
                    .filter((row) => !!row.userId);

                const seen = new Set(rows.map((row) => row.userId));
                // IDP is the employee directory. Only use profile-only rows as
                // a temporary read-only fallback when the IDP roster itself is
                // unavailable; never present a stale payroll overlay as a new
                // employee while the authoritative roster is healthy.
                if (idpResult.status !== 'fulfilled' || idpPayload?.syncAvailable === false) {
                    profiles.forEach((profile) => {
                        const userId = String(profile?.userId || '').trim();
                        if (userId && !seen.has(userId)) {
                            rows.push({ userId, profile });
                            seen.add(userId);
                        }
                    });
                }

                rows.sort((left, right) => getEmployeeName(left).localeCompare(getEmployeeName(right)));

                setEmployees(rows);
                setSyncNotice(Array.from(new Set(notices.filter(Boolean))).join(' '));
                setPageError('');
                setStaffListAvailable(idpResult.status === 'fulfilled' && idpPayload?.syncAvailable !== false);
                setTransitionsAvailable(idpPayload?.transitionSyncAvailable !== false);
            } catch (error: any) {
                console.error('Failed to fetch employees:', error);
                setPageError(error?.response?.data?.error || error?.message || 'Failed to load employees');
                if (error?.response?.status === 401) {
                    router.push('/login');
                    return;
                }
            } finally {
                setLoading(false);
            }
        };

        fetchEmployees();
    }, [router]);

    const availableTeams = useMemo(() => {
        const values = new Set<string>();
        employees.forEach((row) => values.add(resolveTeamName(row)));
        return Array.from(values).sort((left, right) => left.localeCompare(right));
    }, [employees]);

    const availableDepartments = useMemo(() => {
        const values = new Set<string>();
        employees.forEach((row) => values.add(resolveDepartmentName(row)));
        return Array.from(values).sort((left, right) => left.localeCompare(right));
    }, [employees]);

    const filteredEmployees = useMemo(() => {
        return employees.filter((row) => {
            const profile = row.profile;
            const member = row.member;
            const teamName = resolveTeamName(row);
            const departmentName = resolveDepartmentName(row);
            const onboardingComplete = isOnboardingComplete(row);

            const needsPayrollProfile = !profile;
            const needsSetup = !needsPayrollProfile && (!profile?.basicSalary || Number(profile.basicSalary) === 0);

            const name = String(profile?.employeeInfo?.name || member?.name || '').toLowerCase();
            const email = String(profile?.employeeInfo?.email || member?.email || '').toLowerCase();
            const employeeId = resolveEmployeeId(row).toLowerCase();
            const department = String(departmentName || '').toLowerCase();
            const designation = String(profile?.employeeInfo?.designation || member?.designation || '').toLowerCase();
            const team = String(teamName || '').toLowerCase();

            const query = searchQuery.toLowerCase().trim();
            const searchMatch = !query ||
                name.includes(query) ||
                email.includes(query) ||
                employeeId.includes(query) ||
                department.includes(query) ||
                designation.includes(query) ||
                team.includes(query);

            const teamMatch = teamFilter === 'all' || teamName === teamFilter;
            const departmentMatch = departmentFilter === 'all' || departmentName === departmentFilter;

            let statusMatch = true;
            if (statusFilter === 'needs_setup') {
                statusMatch = !onboardingComplete || needsPayrollProfile || needsSetup;
            } else if (statusFilter === 'configured') {
                statusMatch = onboardingComplete && !needsPayrollProfile && !needsSetup;
            }

            return searchMatch && teamMatch && departmentMatch && statusMatch;
        });
    }, [departmentFilter, employees, searchQuery, statusFilter, teamFilter]);

    // Selected employees for a bulk move, in one pass: those the filters show
    // (moved) and how many are hidden (not moved). Delta review N-b, nit 4.
    const bulkSelection = useMemo(() => {
        const shown = new Map<string, string>();
        if (selectedForPay.size === 0) return { shown, hidden: 0 };
        const visible = new Set(filteredEmployees.map((row) => row.userId));
        let hidden = 0;
        for (const row of employees) {
            if (!selectedForPay.has(row.userId)) continue;
            if (visible.has(row.userId)) shown.set(row.userId, getEmployeeName(row));
            else hidden += 1;
        }
        return { shown, hidden };
    }, [employees, filteredEmployees, selectedForPay]);

    const resolutionRow = useMemo(
        () => employees.find((row) => row.userId === resolutionUserId) || null,
        [employees, resolutionUserId]
    );
    const resolutionIssue = resolutionRow ? getPrimaryEmployeeIssue(resolutionRow) : null;

    const updateEmployeeRow = (userId: string, updater: (row: EmployeeRow) => EmployeeRow) => {
        setEmployees((current) => current.map((row) => (
            row.userId === userId ? updater(row) : row
        )));
    };

    useEffect(() => {
        const candidates = employees.filter((row) => {
            if (!row.profile) return false;
            if (!shouldForceExcludeFromPayroll(row)) return false;
            if (row.profile?.payrollFlags?.includeInNextRun === false) return false;
            if (autoExcludingUsers.includes(row.userId)) return false;
            return true;
        });

        if (!candidates.length) {
            return;
        }

        const candidateIds = candidates.map((row) => row.userId);
        setAutoExcludingUsers((current) => Array.from(new Set([...current, ...candidateIds])));

        candidates.forEach((row) => {
            updateEmployeeRow(row.userId, (currentRow) => ({
                ...currentRow,
                profile: currentRow.profile ? {
                    ...currentRow.profile,
                    payrollFlags: {
                        ...(currentRow.profile.payrollFlags || {}),
                        includeInNextRun: false,
                        excludeFromNextRun: false,
                        requiresReview: true,
                        reviewReason: getAutoExclusionReason(currentRow),
                    }
                } : currentRow.profile
            }));
        });

        (async () => {
            await Promise.allSettled(candidates.map(async (row) => {
                try {
                    await api.put(`/payroll/profiles/${row.userId}`, {
                        payrollFlags: {
                            ...(row.profile?.payrollFlags || {}),
                            includeInNextRun: false,
                            excludeFromNextRun: false,
                            requiresReview: true,
                            reviewReason: getAutoExclusionReason(row),
                        }
                    });
                } catch (error) {
                    console.error(`Failed to auto-exclude ${row.userId} from payroll:`, error);
                } finally {
                    setAutoExcludingUsers((current) => current.filter((userId) => userId !== row.userId));
                }
            }));
        })();
    }, [autoExcludingUsers, employees]);

    useEffect(() => {
        const candidates = employees.filter((row) => {
            if (!row.profile) return false;
            if (shouldForceExcludeFromPayroll(row)) return false;
            if (isManuallyExcludedFromPayroll(row)) return false;
            if (row.profile?.payrollFlags?.includeInNextRun !== false) return false;
            if (row.profile?.payrollFlags?.requiresReview !== true) return false;
            const reviewReason = row.profile?.payrollFlags?.reviewReason || '';
            if (!isAutoExclusionReason(reviewReason) && !isPreviewOnlyPayrollSetupReason(reviewReason)) return false;
            if (autoIncludingUsers.includes(row.userId)) return false;
            return true;
        });

        if (!candidates.length) {
            return;
        }

        const candidateIds = candidates.map((row) => row.userId);
        setAutoIncludingUsers((current) => Array.from(new Set([...current, ...candidateIds])));

        candidates.forEach((row) => {
            updateEmployeeRow(row.userId, (currentRow) => ({
                ...currentRow,
                profile: currentRow.profile ? {
                    ...currentRow.profile,
                    payrollFlags: {
                        ...(currentRow.profile.payrollFlags || {}),
                        includeInNextRun: true,
                        excludeFromNextRun: false,
                        requiresReview: false,
                        reviewReason: '',
                    }
                } : currentRow.profile
            }));
        });

        (async () => {
            await Promise.allSettled(candidates.map(async (row) => {
                try {
                    await api.put(`/payroll/profiles/${row.userId}`, {
                        payrollFlags: {
                            ...(row.profile?.payrollFlags || {}),
                            includeInNextRun: true,
                            excludeFromNextRun: false,
                            requiresReview: false,
                            reviewReason: '',
                        }
                    });
                } catch (error) {
                    console.error(`Failed to re-include ${row.userId} in payroll:`, error);
                } finally {
                    setAutoIncludingUsers((current) => current.filter((userId) => userId !== row.userId));
                }
            }));
        })();
    }, [autoIncludingUsers, employees]);

    const handleExcludeForPayroll = async (row: EmployeeRow, excluded: boolean) => {
        if (!row.profile) return;

        const nextFlags = {
            ...(row.profile?.payrollFlags || {}),
            includeInNextRun: !excluded,
            excludeFromNextRun: excluded,
            requiresReview: false,
            reviewReason: excluded ? MANUAL_PAYROLL_EXCLUSION_REASON : '',
        };

        setActionError('');
        setExcludeBusyUserId(row.userId);
        updateEmployeeRow(row.userId, (currentRow) => ({
            ...currentRow,
            profile: currentRow.profile ? {
                ...currentRow.profile,
                payrollFlags: nextFlags,
            } : currentRow.profile
        }));

        try {
            const response = await api.put(`/payroll/profiles/${row.userId}`, {
                payrollFlags: nextFlags,
            });
            const savedProfile = response.data?.profile || response.data;
            if (savedProfile?.payrollFlags) {
                updateEmployeeRow(row.userId, (currentRow) => ({
                    ...currentRow,
                    profile: {
                        ...(currentRow.profile || {}),
                        ...savedProfile,
                    },
                }));
            }
        } catch (error: any) {
            updateEmployeeRow(row.userId, (currentRow) => ({
                ...currentRow,
                profile: currentRow.profile ? {
                    ...currentRow.profile,
                    payrollFlags: {
                        ...(row.profile?.payrollFlags || {})
                    },
                } : currentRow.profile
            }));
            console.error('Failed to update payroll exclusion:', error);
            setActionError(`${getEmployeeName(row)} was not updated. Try again.`);
        } finally {
            setExcludeBusyUserId('');
        }
    };

    const handleSendOnboarding = async (targetRow: EmployeeRow | null = null) => {
        const row = targetRow || resolutionRow;
        if (!row || !row.member) return;

        const memberId = getMemberAccountId(row);
        if (!memberId) return;
        const isReminder = hasActiveOnboardingTransition(row);

        setResolutionError('');
        setOnboardingActionBusy(true);
        try {
            let createdTransition: any = null;
            if (isReminder) {
                await api.post(`/payroll/idp/onboarding/members/${memberId}/reminder`);
            } else {
                const result = await api.post('/payroll/idp/onboarding/assign', {
                    memberId,
                    email: row.member.email,
                    name: row.member.name,
                    employeeId: row.member.employeeId,
                    designation: row.member.designation,
                    departmentId: row.member.departmentId,
                    departmentName: row.member.departmentName,
                    role: row.member.role,
                });
                createdTransition = result.data;
            }

            if (!isReminder) {
                updateEmployeeRow(row.userId, (currentRow) => ({
                    ...currentRow,
                    member: currentRow.member ? {
                        ...currentRow.member,
                        peopleTransition: {
                            subjectId: memberId,
                            status: String(createdTransition?.status || 'pending'),
                            processType: 'onboarding',
                            transitionId: createdTransition?.transitionId || null,
                            activeTransitionCount: 1,
                            pendingTaskCount: 1,
                            dueAt: null,
                            deepLink: createdTransition?.deepLink || '',
                        }
                    } : currentRow.member
                }));
            }
            if (resolutionUserId === row.userId) {
                setResolutionUserId('');
            }
        } catch (error: any) {
            console.error('Failed to contact People Transitions:', error);
            setResolutionError(isReminder
                ? 'The reminder was not sent. Try again in a few minutes.'
                : 'The request was not sent. Try again in a few minutes, or enter the details manually.');
        } finally {
            setOnboardingActionBusy(false);
        }
    };

    const openResolutionModal = (row: EmployeeRow) => {
        setResolutionError('');
        setResolutionUserId(row.userId);
    };

    if (loading) {
        return (
            <div role="status" className="flex min-h-screen items-center justify-center gap-3 bg-suite-canvas text-sm text-suite-muted">
                <BusyMark className="h-8 w-8 text-suite-accent" />
                Loading employees
            </div>
        );
    }

    const setupCount = employees.filter((row) => getPrimaryEmployeeIssue(row) !== null).length;
    const statusTabs: Array<{ id: 'all' | 'needs_setup' | 'configured'; label: string; count: number }> = [
        { id: 'all', label: 'All', count: employees.length },
        { id: 'needs_setup', label: 'Needs setup', count: setupCount },
        { id: 'configured', label: 'Ready', count: employees.length - setupCount },
    ];
    const filtersActive = !!searchQuery.trim() || teamFilter !== 'all' || departmentFilter !== 'all' || statusFilter !== 'all';
    const clearFilters = () => {
        setSearchQuery('');
        setTeamFilter('all');
        setDepartmentFilter('all');
        setStatusFilter('all');
    };
    const selectable = filteredEmployees.filter((row) => !!row.profile).map((row) => row.userId);
    const allShownSelected = selectable.length > 0 && selectable.every((userId) => selectedForPay.has(userId));

    return (
        <div className="min-h-screen bg-suite-canvas px-4 pb-20 pt-6 text-sm text-suite-ink sm:px-8 sm:pt-8">
            <header className="mx-auto mb-6 flex max-w-6xl flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-suite-ink">Employees</h1>
                    <p className="mt-1 text-suite-muted">
                        {pageError || !employees.length
                            ? 'Pay details for everyone in your organisation.'
                            : setupCount
                                ? `${setupCount} of ${employees.length} ${setupCount === 1 ? 'needs' : 'need'} setup before they can be paid.`
                                : `All ${employees.length} are ready to be paid.`}
                    </p>
                </div>
                <Link href="/admin/employees/pay-import" className={`${secondaryButton} self-start`}>
                    <FileUp className="h-4 w-4" aria-hidden="true" />
                    Import pay setup
                </Link>
            </header>

            {syncNotice && !pageError && (
                <div role="status" className="mx-auto mb-5 max-w-6xl rounded-lg border border-suite-line-strong bg-suite-surface-muted px-4 py-3 text-suite-ink">
                    {syncNotice}
                </div>
            )}

            {actionError && (
                <div role="alert" className="mx-auto mb-5 flex max-w-6xl items-start justify-between gap-3 rounded-lg border border-suite-danger bg-suite-danger-soft px-4 py-3 text-suite-ink">
                    <span>{actionError}</span>
                    <button type="button" onClick={() => setActionError('')} aria-label="Dismiss" className="rounded-md p-1 text-suite-muted hover:text-suite-ink">
                        <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                </div>
            )}

            {resolutionRow && resolutionIssue && (
                <div className="payroll-dialog-shell" role="presentation">
                    <div className="payroll-dialog max-w-lg" role="dialog" aria-modal="true" aria-labelledby="employee-resolution-title">
                        <div className="payroll-dialog-header flex items-start justify-between gap-4 px-6 py-5">
                            <div className="min-w-0">
                                <h2 id="employee-resolution-title" className="payroll-dialog-title text-lg font-semibold">{getEmployeeName(resolutionRow)}</h2>
                                <p className="payroll-dialog-copy mt-1 truncate text-sm">
                                    {[resolveEmployeeId(resolutionRow), getEmployeeEmail(resolutionRow) || 'No email address'].filter(Boolean).join(', ')}
                                </p>
                            </div>
                            <button type="button" onClick={() => setResolutionUserId('')} className="payroll-dialog-close" aria-label="Close">
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </div>
                        <div className="px-6 py-5">
                            <p className="payroll-dialog-copy text-sm leading-6">
                                {resolutionIssue === 'onboarding' && (hasActiveOnboardingTransition(resolutionRow)
                                    ? 'They have started onboarding but have not finished. Send a reminder, or enter their pay details yourself.'
                                    : 'We need their bank, tax and personal details before they can be paid. Ask them for the details, or enter them yourself.')}
                                {resolutionIssue === 'profile' && 'They have finished onboarding. Add their salary, tax, bank and employer details to include them in payroll.'}
                                {resolutionIssue === 'setup' && 'Their pay details are started, but the salary is missing. Finish them to include this person in payroll.'}
                            </p>
                            {resolutionError && <p role="alert" className="mt-4 rounded-lg border border-suite-danger bg-suite-danger-soft px-3 py-2 text-sm text-suite-ink">{resolutionError}</p>}
                            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                                {resolutionIssue === 'onboarding' && (
                                    <>
                                        <button type="button" onClick={() => handleSendOnboarding(resolutionRow)} disabled={onboardingActionBusy} className="payroll-button-primary">
                                            {onboardingActionBusy && <BusyMark className="h-4 w-4" />}
                                            {hasActiveOnboardingTransition(resolutionRow) ? 'Send reminder' : 'Request details'}
                                        </button>
                                        <Link href={getManualPayrollSetupUrl(resolutionRow)} className="payroll-button-secondary">Enter manually</Link>
                                    </>
                                )}
                                {resolutionIssue !== 'onboarding' && (
                                    <Link href={getManualPayrollSetupUrl(resolutionRow)} className="payroll-button-primary">
                                        {resolutionIssue === 'profile' ? 'Set up pay' : 'Finish setup'}
                                    </Link>
                                )}
                                {getPeopleTransitionUrl(resolutionRow) && (
                                    <a href={getPeopleTransitionUrl(resolutionRow)} target="_blank" rel="noreferrer" className="payroll-button-secondary">
                                        Open People Transition
                                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                                    </a>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {pageError ? (
                <div role="alert" className="mx-auto max-w-6xl rounded-lg border border-suite-line bg-suite-surface px-6 py-12 text-center">
                    <h2 className="text-lg font-semibold text-suite-ink">Employees could not be loaded</h2>
                    <p className="mx-auto mt-1 max-w-md text-suite-muted">Nothing was changed. Check your connection, then try again.</p>
                    <button type="button" onClick={() => window.location.reload()} className={`${secondaryButton} mt-5`}>Try again</button>
                </div>
            ) : (
                <section aria-label="Employees" className="mx-auto mb-6 max-w-6xl rounded-lg border border-suite-line bg-suite-surface">
                    <div className="flex flex-col gap-3 border-b border-suite-line p-3 lg:flex-row lg:items-center">
                        <div role="group" aria-label="Setup status" className="flex gap-1">
                            {statusTabs.map((tab) => (
                                <button
                                    key={tab.id}
                                    type="button"
                                    aria-pressed={statusFilter === tab.id}
                                    onClick={() => setStatusFilter(tab.id)}
                                    className={`inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-md px-3 font-medium transition-colors ${focusRing} ${statusFilter === tab.id ? 'bg-suite-accent-soft text-suite-accent' : 'text-suite-muted hover:bg-suite-surface-muted hover:text-suite-ink'}`}
                                >
                                    {tab.label} <span className="suite-numbers font-normal">{tab.count}</span>
                                </button>
                            ))}
                        </div>
                        <div className="relative min-w-0 flex-1">
                            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-suite-subtle" aria-hidden="true" />
                            <input
                                type="search"
                                aria-label="Search employees"
                                placeholder="Search by name, ID or team"
                                className={`${fieldStyle} w-full pl-9`}
                                value={searchQuery}
                                onChange={(event) => setSearchQuery(event.target.value)}
                            />
                        </div>
                        <div className="grid grid-cols-2 gap-2 lg:flex">
                            <select aria-label="Department" value={departmentFilter} onChange={(event) => setDepartmentFilter(event.target.value)} className={`${fieldStyle} min-w-0 lg:w-44`}>
                                <option value="all">All departments</option>
                                {availableDepartments.map((department) => <option key={department} value={department}>{department}</option>)}
                            </select>
                            <select aria-label="Team" value={teamFilter} onChange={(event) => setTeamFilter(event.target.value)} className={`${fieldStyle} min-w-0 lg:w-36`}>
                                <option value="all">All teams</option>
                                {availableTeams.map((team) => <option key={team} value={team}>{team}</option>)}
                            </select>
                        </div>
                    </div>

                    {selectable.length > 0 && (
                        <div className="border-b border-suite-line px-4">
                            <button
                                type="button"
                                onClick={() => setSelectedForPay((current) => {
                                    const next = new Set(current);
                                    selectable.forEach((userId) => (allShownSelected ? next.delete(userId) : next.add(userId)));
                                    return next;
                                })}
                                className={`inline-flex min-h-10 items-center rounded-md font-medium text-suite-accent hover:underline ${focusRing}`}
                            >
                                {allShownSelected ? 'Unselect all shown' : `Select all ${selectable.length} shown for a pay template`}
                            </button>
                        </div>
                    )}

                    {filteredEmployees.length > 0 && (
                        <div aria-hidden="true" className={`${rowGrid} hidden border-b border-suite-line-strong py-2.5 text-[13px] font-medium text-suite-muted lg:grid`}>
                            <span>Employee</span><span>Team</span><span className="text-right">Monthly pay</span><span>Pay template</span><span>Next payroll</span><span />
                        </div>
                    )}

                    <ul>
                        {filteredEmployees.map((row) => {
                            const employee = row.profile;
                            const member = row.member;
                            const name = getEmployeeName(row);
                            const hasProfile = !!employee;
                            const issue = getPrimaryEmployeeIssue(row);
                            const transitionType = String(member?.peopleTransition?.processType || '').toLowerCase();
                            const hasActivePayrollCloseout = ['exit', 'retirement'].includes(transitionType)
                                && !['completed', 'cancelled'].includes(String(member?.peopleTransition?.status || '').toLowerCase());
                            const closeoutLabel = transitionType === 'exit' ? 'Exit' : 'Retirement';
                            const teamName = resolveTeamName(row);
                            const departmentName = resolveDepartmentName(row);
                            const details = [employee?.employeeInfo?.designation || member?.designation, resolveEmployeeId(row)].filter(Boolean).join(', ');
                            const currency = employee?.currency || 'USD';
                            const basicSalary = Number(employee?.basicSalary || 0);
                            const grossMonthlySalary = Number(employee?.grossMonthlySalary || (basicSalary + Number(employee?.totalAllowances || 0)));
                            const automaticExclusionReason = getAutomaticPayrollExclusionReason(row);
                            const manuallyExcluded = isManuallyExcludedFromPayroll(row);
                            const paySetup = paySetupByUserId.get(row.userId);
                            const blockedReason = issue === 'onboarding' ? getOnboardingLabel(row, transitionsAvailable)
                                : issue === 'profile' ? 'Pay details not added'
                                    : issue === 'setup' ? 'Salary missing'
                                        : automaticExclusionReason.replace(AUTOMATIC_PAYROLL_SETUP_PREFIX, '').trim();

                            return (
                                <li key={row.userId} data-testid={`employee-${row.userId}`} className={`${rowGrid} grid grid-cols-2 gap-y-3 border-b border-suite-line py-4 last:border-b-0 lg:py-3`}>
                                    <div className="col-span-2 flex min-w-0 items-center gap-3 lg:col-span-1">
                                        {hasProfile && (
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${name} for a pay template`}
                                                checked={selectedForPay.has(row.userId)}
                                                onChange={(event) => toggleSelectedForPay(row.userId, event.target.checked)}
                                                className="h-4 w-4 shrink-0 accent-[var(--suite-accent)]"
                                            />
                                        )}
                                        <div className="user-mark user-mark--other" aria-hidden="true">{name.charAt(0) || 'U'}</div>
                                        <div className="min-w-0">
                                            <h2 className="truncate text-sm font-semibold text-suite-ink">{name}</h2>
                                            {details && <p className="truncate text-[13px] text-suite-muted">{details}</p>}
                                            <div className="flex flex-wrap gap-1 empty:hidden [&>*]:mt-1">
                                                {employee?.isActive === false && <span className={statusStyle.neutral}>Inactive</span>}
                                                {employee?.payrollFlags?.holdPayment && <span className={statusStyle.danger}>Payment on hold</span>}
                                                {hasActivePayrollCloseout && <span className={statusStyle.warning}>{closeoutLabel} pending</span>}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="min-w-0">
                                        <CellLabel>Team</CellLabel>
                                        {teamName === 'Unassigned' && departmentName === 'Unassigned'
                                            ? <span className="text-suite-muted">No team</span>
                                            : <>
                                                <span className="block truncate">{teamName === 'Unassigned' ? 'No team' : teamName}</span>
                                                {departmentName !== 'Unassigned' && <span className="block truncate text-[13px] text-suite-muted">{departmentName}</span>}
                                            </>}
                                    </div>

                                    <div className="suite-numbers lg:text-right">
                                        <CellLabel>Monthly pay</CellLabel>
                                        {basicSalary ? (
                                            <>
                                                <span className="block font-medium">{formatPayrollMoney(grossMonthlySalary, currency)}</span>
                                                <span className="block text-[13px] text-suite-muted">Basic {formatPayrollMoney(basicSalary, currency)}</span>
                                            </>
                                        ) : <span className="text-suite-muted">Not set</span>}
                                    </div>

                                    <div className="min-w-0" data-testid={`pay-setup-${row.userId}`}>
                                        <CellLabel>Pay template</CellLabel>
                                        {hasProfile ? (
                                            <Link
                                                href={`/admin/employees/${encodeURIComponent(row.userId)}/pay-setup`}
                                                className={`inline-flex min-h-9 max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md hover:underline ${focusRing}`}
                                            >
                                                {/* One hidden name that starts with the visible text (WCAG 2.5.3, QA F4, delta N-c):
                                                    "Assign pay template for Ada …" or "Nigeria – Standard staff, Ready: pay setup for Ada …".
                                                    The visible pieces are hidden from assistive tech so browsers don't run them together. */}
                                                <span className={`max-w-full truncate ${paySetup?.template?.name ? '' : 'font-medium text-suite-accent'}`} aria-hidden="true">{paySetup?.template?.name || 'Assign'}</span>
                                                {paySetup && paySetup.state !== 'unassigned' ? (
                                                    <span aria-hidden="true" className={paySetup.state === 'ready' ? statusStyle.positive : statusStyle.warning}>{STATE_LABELS[paySetup.state]}</span>
                                                ) : null}
                                                <span className="sr-only">
                                                    {paySetup?.template?.name
                                                        ? `${paySetup.template.name}${paySetup.state !== 'unassigned' ? `, ${STATE_LABELS[paySetup.state]}` : ''}: pay setup for ${name}`
                                                        : `Assign pay template for ${name}`}
                                                </span>
                                            </Link>
                                        ) : <span className="text-suite-muted">After setup</span>}
                                    </div>

                                    <div className="min-w-0">
                                        <CellLabel>Next payroll</CellLabel>
                                        {blockedReason ? (
                                            <>
                                                <span className="block">Not included</span>
                                                <span className="block text-[13px] text-suite-warning">{blockedReason}</span>
                                            </>
                                        ) : (
                                            <label className="inline-flex min-h-9 cursor-pointer items-center gap-2">
                                                <input
                                                    type="checkbox"
                                                    aria-label={`Include ${name} in the next payroll`}
                                                    checked={!manuallyExcluded}
                                                    disabled={excludeBusyUserId === row.userId || autoExcludingUsers.includes(row.userId)}
                                                    onChange={(event) => handleExcludeForPayroll(row, !event.target.checked)}
                                                    className="h-4 w-4 accent-[var(--suite-accent)]"
                                                />
                                                <span>{manuallyExcluded ? 'Left out' : 'Included'}</span>
                                            </label>
                                        )}
                                    </div>

                                    <div className="col-span-2 lg:col-span-1 lg:text-right">
                                        {issue ? (
                                            <button type="button" onClick={() => openResolutionModal(row)} className={secondaryButton}>
                                                {issue === 'setup' ? 'Finish setup' : 'Set up'}<span className="sr-only"> {name}</span>
                                            </button>
                                        ) : hasActivePayrollCloseout && getPeopleTransitionUrl(row) ? (
                                            <a href={getPeopleTransitionUrl(row)} target="_blank" rel="noreferrer" className={secondaryButton}>
                                                Open {closeoutLabel.toLowerCase()}<span className="sr-only"> for {name}</span>
                                            </a>
                                        ) : (
                                            <Link href={`/admin/employees/${row.userId}`} className={secondaryButton}>
                                                View<span className="sr-only"> {name}</span>
                                            </Link>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>

                    {filteredEmployees.length === 0 && (
                        <div className="px-6 py-12 text-center">
                            <h2 className="text-base font-semibold text-suite-ink">
                                {!employees.length ? (staffListAvailable ? 'No employees yet' : 'We could not load your staff list') : statusFilter === 'needs_setup' && !setupCount ? 'Everyone is set up' : 'No employees match'}
                            </h2>
                            <p className="mx-auto mt-1 max-w-md text-suite-muted">
                                {!employees.length
                                    ? (staffListAvailable
                                        ? 'People appear here once they are added to your organisation in Seemplify.'
                                        : 'This does not mean you have no employees. Sign out and in again, then come back to this page.')
                                    : statusFilter === 'needs_setup' && !setupCount
                                        ? 'All your employees can be included in the next payroll.'
                                        : 'Try another name, or clear the filters.'}
                            </p>
                            {filtersActive && employees.length > 0 && (
                                <button type="button" onClick={clearFilters} className={`${secondaryButton} mt-5`}>Show all employees</button>
                            )}
                        </div>
                    )}
                </section>
            )}

            {/* Only the selected employees the filters show are moved (delta review N-b). */}
            <BulkAssignBar
                selected={bulkSelection.shown}
                hiddenCount={bulkSelection.hidden}
                onClear={() => setSelectedForPay(new Set())}
                onAssigned={() => {
                    // The moved employees are unselected; hidden ones stay selected, as the note says.
                    const moved = new Set(bulkSelection.shown.keys());
                    setSelectedForPay((current) => new Set(Array.from(current).filter((userId) => !moved.has(userId))));
                    refreshPaySetup();
                }}
            />
        </div>
    );
}

// Reading the address query needs a Suspense boundary when the page is built ahead of time.
export default function EmployeesPage() {
  return (
    <Suspense fallback={null}>
      <EmployeesContent />
    </Suspense>
  );
}
