'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { useUserContext, useDirectReports } from '@/lib/hooks';
import api from '@/lib/api';
import CycleDesignBuilder, {
    DEFAULT_CYCLE_DESIGN,
    validateCycleDesign,
    type CycleDesign
} from '@/components/appraisals/CycleDesignBuilder';
import CycleDateTimeline from '@/components/appraisals/CycleDateTimeline';
import {
    STEP_LABELS,
    STEP_ORDER,
    deriveDefaultPeriod,
    suggestStepDates,
    todayDay,
    validateCycleDates,
    type CycleDateError,
    type StepKey
} from '@/lib/appraisal-cycle-dates';
import {
    Alert,
    Box,
    Button,
    Card,
    CardContent,
    Checkbox,
    Chip,
    CircularProgress,
    Divider,
    FormControl,
    FormControlLabel,
    Grid,
    InputAdornment,
    InputLabel,
    LinearProgress,
    MenuItem,
    Select,
    Step,
    StepLabel,
    Stepper,
    Stack,
    Switch,
    Tab,
    Tabs,
    TextField,
    Typography
} from '@mui/material';
import {
    ArrowBack,
    CheckCircle,
    Groups,
    RocketLaunch,
    Save,
    Search,
    WarningAmber
} from '@mui/icons-material';

interface AssignableEmployee {
    reviewerOptions?: Array<{ userId: string; name: string; email: string; role: string }>;
    userId: string;
    name: string;
    email: string;
    department?: string;
    departmentId?: string;
    departmentName?: string;
    jobTitle?: string;
    teamId?: string;
    teamIds?: string[];
    teamName?: string;
    teamRole?: string;
    managerId?: string;
    managerName?: string;
    managerEmail?: string;
    isManager?: boolean;
    isSelf?: boolean;
    isSelectableForAppraisal?: boolean;
    selectionBlockedReason?: string | null;
}

interface ManagedTeamOption {
    id?: string;
    _id?: string;
    teamId?: string;
    name?: string;
    teamName?: string;
}

const cycleTypeLabels: Record<string, string> = {
    annual: 'Annual Review',
    'semi-annual': 'Semi-Annual Review',
    quarterly: 'Quarterly Review',
    probation: 'Probation Review',
    project: 'Project-Based Review',
    adhoc: 'Ad-Hoc Review'
};

const setupStepLabels = ['Review period', 'Review design', 'People', 'Confirm'];

const DATE_FIELD_PATTERN = /^(periodStart|periodEnd|phases\.|responseDeadlines\.)/;

function blankPhases(): Record<StepKey, { startDate: string; endDate: string }> {
    return {
        goalSetting: { startDate: '', endDate: '' },
        selfAssessment: { startDate: '', endDate: '' },
        managerReview: { startDate: '', endDate: '' },
        calibration: { startDate: '', endDate: '' },
        finalReview: { startDate: '', endDate: '' }
    };
}

function createDefaultFormData() {
    // SS-7: the default review period ends yesterday, so self-assessment can
    // open today without breaking the "period ends before self-assessment" rule.
    // Step dates start empty (steps open as the previous one finishes); HR can
    // fill them with "Use suggested dates", which also always passes.
    const { periodStart, periodEnd } = deriveDefaultPeriod(todayDay(), 'annual');

    return {
        name: '',
        description: '',
        cycleType: 'annual',
        periodStart,
        periodEnd,
        okrWeight: 40,
        workflowDefinition: JSON.parse(JSON.stringify(DEFAULT_CYCLE_DESIGN)) as CycleDesign,
        sourceTemplate: { id: 'balanced_performance', name: 'Balanced performance review', version: 1 },
        scope: {
            type: 'organization',
            targetIds: [] as string[]
        },
        phases: blankPhases(),
        settings: {
            allowSelfRating: true,
            requireDocumentUpload: false,
            requireOkrAlignment: true,
            enablePeerFeedback: true,
            enable360Feedback: false,
            enableAiAssist: true,
            enableChat: true,
            requireSignOff: true
        }
    };
}

function formatDateForInput(dateString: string) {
    if (!dateString) return '';
    return new Date(dateString).toISOString().split('T')[0];
}

function normalizeManagedTeamId(team: ManagedTeamOption) {
    return team?.teamId || team?.id || team?._id || '';
}

function normalizeManagedTeamName(team: ManagedTeamOption) {
    return team?.teamName || team?.name || 'Unnamed Team';
}

function buildScopeFromEmployees(isHRAdmin: boolean, employees: AssignableEmployee[]) {
    const targetIds = Array.from(
        new Set(
            employees.flatMap((employee) => {
                const teamIds = Array.isArray(employee.teamIds) ? employee.teamIds : [];
                return [...teamIds, employee.teamId].filter(Boolean).map((value) => String(value));
            })
        )
    );

    if (isHRAdmin) {
        if (targetIds.length === 1) {
            return { type: 'team', targetIds };
        }

        return { type: 'organization', targetIds: [] as string[] };
    }

    return { type: 'team', targetIds };
}

function matchesEmployeeSearch(employee: AssignableEmployee, query: string) {
    if (!query) return true;
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return true;

    return [
        employee.name,
        employee.email,
        employee.teamName,
        employee.department,
        employee.departmentName,
        employee.jobTitle,
        employee.managerName,
        employee.managerEmail
    ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(normalizedQuery));
}

export default function EditAppraisalCyclePage() {
    const router = useRouter();
    const params = useParams();
    const { isHRAdmin } = useUserContext();
    const { managedTeams } = useDirectReports();
    const cycleId = (params.id as string) || 'new';
    const isNewCycle = cycleId === 'new';

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [saveError, setSaveError] = useState('');
    const [formData, setFormData] = useState(createDefaultFormData);

    const [assignableEmployees, setAssignableEmployees] = useState<AssignableEmployee[]>([]);
    const [loadingEmployees, setLoadingEmployees] = useState(false);
    const [employeeSearch, setEmployeeSearch] = useState('');
    const [participantView, setParticipantView] = useState<'byManager' | 'list'>('list');
    const [selectedParticipantIds, setSelectedParticipantIds] = useState<string[]>([]);
    const [selectedReviewers, setSelectedReviewers] = useState<Record<string, string>>({});
    const [participantTeams, setParticipantTeams] = useState<ManagedTeamOption[]>([]);
    const [participantTeam, setParticipantTeam] = useState('all');
    const [setupStep, setSetupStep] = useState(0);
    const [cycleStatus, setCycleStatus] = useState('draft');
    // Stored launch deadlines are not edited here, but the server applies them
    // when validating step overlap, so the browser checks must see them too.
    const [storedResponseDeadlines, setStoredResponseDeadlines] = useState<{ selfAssessmentDue?: string; managerReviewDue?: string } | null>(null);
    // Server date errors stay visible until the form changes after that save.
    const [serverDateErrors, setServerDateErrors] = useState<{ errors: CycleDateError[]; snapshot: unknown } | null>(null);

    const clientDateErrors = useMemo(
        () => validateCycleDates({ ...formData, responseDeadlines: storedResponseDeadlines }),
        [formData, storedResponseDeadlines]
    );
    const dateErrors = useMemo(() => {
        const fromServer = serverDateErrors && serverDateErrors.snapshot === formData ? serverDateErrors.errors : [];
        const seen = new Set<string>();
        return [...clientDateErrors, ...fromServer].filter((item) => {
            const key = `${item.field}|${item.message}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [clientDateErrors, serverDateErrors, formData]);
    const dateFieldProps = (field: string) => {
        const messages = dateErrors.filter((item) => item.field === field).map((item) => item.message);
        return messages.length ? { error: true, helperText: messages.join(' ') } : {};
    };
    const dateErrorSummary = (count: number) => `Fix ${count} date problem${count === 1 ? '' : 's'} before continuing. Each one is shown next to its date below.`;
    const updatePhaseDate = (step: StepKey, edge: 'startDate' | 'endDate', value: string) => setFormData((current) => ({
        ...current,
        phases: { ...current.phases, [step]: { ...current.phases[step], [edge]: value } }
    }));
    const applySuggestedStepDates = () => setFormData((current) => ({
        ...current,
        phases: suggestStepDates({ periodStart: current.periodStart, periodEnd: current.periodEnd }, todayDay())
    }));
    const clearStepDates = () => setFormData((current) => ({ ...current, phases: blankPhases() }));

    useEffect(() => {
        const fetchCycle = async () => {
            if (isNewCycle) {
                setLoading(false);
                return;
            }

            try {
                const response = await api.get(`/appraisals/cycles/${cycleId}`);
                const cycle = response.data.data;
                setCycleStatus(cycle.status || 'draft');
                setStoredResponseDeadlines(cycle.responseDeadlines?.selfAssessmentDue ? cycle.responseDeadlines : null);

                setFormData({
                    name: cycle.name,
                    description: cycle.description || '',
                    cycleType: cycle.cycleType,
                    periodStart: formatDateForInput(cycle.periodStart),
                    periodEnd: formatDateForInput(cycle.periodEnd),
                    okrWeight: cycle.okrWeight,
                    workflowDefinition: cycle.workflowDefinition || JSON.parse(JSON.stringify(DEFAULT_CYCLE_DESIGN)),
                    sourceTemplate: cycle.sourceTemplate || { id: 'balanced_performance', name: 'Balanced performance review', version: 1 },
                    scope: cycle.scope || { type: 'organization', targetIds: [] },
                    phases: Object.fromEntries(STEP_ORDER.map((step) => [step, {
                        startDate: formatDateForInput(cycle.phases?.[step]?.startDate),
                        endDate: formatDateForInput(cycle.phases?.[step]?.endDate)
                    }])) as ReturnType<typeof blankPhases>,
                    settings: {
                        ...createDefaultFormData().settings,
                        ...(cycle.settings || {})
                    }
                });
            } catch (err: any) {
                console.error('Fetch cycle error:', err);
                setError(err.response?.data?.error || 'Failed to fetch appraisal cycle');
            } finally {
                setLoading(false);
            }
        };

        fetchCycle();
    }, [cycleId, isNewCycle]);

    useEffect(() => {
        if (!isNewCycle) return;

        let isMounted = true;

        const fetchAssignableEmployees = async () => {
            setLoadingEmployees(true);
            try {
                const response = await api.get('/appraisals/colleague-roster');
                const employeeList = response.data?.data?.employees || [];
                if (!isMounted) return;
                setAssignableEmployees(Array.isArray(employeeList) ? employeeList : []);
                setParticipantTeams(response.data?.data?.teams || []);
            } catch (primaryError) {
                console.error('Failed to fetch assignable users', primaryError);
                if (isMounted) setSaveError('Could not refresh people and eligible reviewers from Seemplify Identity. Please reload this page.');
            } finally {
                if (isMounted) {
                    setLoadingEmployees(false);
                }
            }
        };

        fetchAssignableEmployees();

        return () => {
            isMounted = false;
        };
    }, [isNewCycle]);

    const eligibleEmployees = useMemo(
        () => assignableEmployees.filter((employee) => employee.isSelectableForAppraisal !== false),
        [assignableEmployees]
    );

    const ineligibleEmployees = useMemo(
        () => assignableEmployees.filter((employee) => employee.isSelectableForAppraisal === false),
        [assignableEmployees]
    );

    const filteredEligibleEmployees = useMemo(
        () => eligibleEmployees.filter((employee) => matchesEmployeeSearch(employee, employeeSearch) && (participantTeam === 'all' || (employee.teamIds || [employee.teamId]).includes(participantTeam))),
        [eligibleEmployees, employeeSearch, participantTeam]
    );

    const filteredIneligibleEmployees = useMemo(
        () => ineligibleEmployees.filter((employee) => matchesEmployeeSearch(employee, employeeSearch) && (participantTeam === 'all' || (employee.teamIds || [employee.teamId]).includes(participantTeam))),
        [ineligibleEmployees, employeeSearch, participantTeam]
    );

    const selectedParticipants = useMemo(
        () => eligibleEmployees.filter((employee) => selectedParticipantIds.includes(employee.userId)),
        [eligibleEmployees, selectedParticipantIds]
    );

    const groupedEligibleEmployees = useMemo(() => {
        const groups = new Map<string, { key: string; managerName: string; managerEmail?: string; directReports: AssignableEmployee[] }>();

        filteredEligibleEmployees.forEach((employee) => {
            const managerKey = employee.managerId || employee.managerEmail || 'unassigned';
            if (!groups.has(managerKey)) {
                groups.set(managerKey, {
                    key: managerKey,
                    managerName: employee.managerName || 'Assigned Manager',
                    managerEmail: employee.managerEmail,
                    directReports: []
                });
            }
            groups.get(managerKey)?.directReports.push(employee);
        });

        return Array.from(groups.values()).sort((left, right) => left.managerName.localeCompare(right.managerName));
    }, [filteredEligibleEmployees]);

    const selectionSummary = useMemo(() => ({
        eligible: eligibleEmployees.length,
        ineligible: ineligibleEmployees.length,
        selected: selectedParticipants.length
    }), [eligibleEmployees.length, ineligibleEmployees.length, selectedParticipants.length]);

    const toggleParticipant = (userId: string) => {
        setSelectedParticipantIds((previous) => (
            previous.includes(userId)
                ? previous.filter((id) => id !== userId)
                : [...previous, userId]
        ));
    };

    const selectAllEligible = () => {
        setSelectedParticipantIds(previous => [...new Set([...previous, ...filteredEligibleEmployees.map(employee => employee.userId)])]);
    };

    const clearSelectedParticipants = () => {
        setSelectedParticipantIds([]);
    };

    const handleSave = async () => {
        setSaveError('');

        if (!formData.name.trim()) {
            setSaveError('Cycle name is required.');
            return;
        }

        if (clientDateErrors.length > 0) {
            if (isNewCycle) setSetupStep(0);
            setSaveError(dateErrorSummary(clientDateErrors.length));
            return;
        }

        if (isNewCycle && selectedParticipants.length === 0) {
            setSaveError('Select at least one eligible employee before creating the cycle.');
            return;
        }
        if (isNewCycle && selectedParticipants.some(employee => !employee.reviewerOptions?.some(reviewer => reviewer.userId === selectedReviewers[employee.userId]))) {
            setSaveError('Choose a reviewer for every selected employee.');
            return;
        }

        const designErrors = validateCycleDesign(formData.workflowDefinition);
        if (designErrors.length > 0) {
            setSaveError(designErrors[0]);
            return;
        }

        setSaving(true);
        try {
            const draftConfiguration = {
                ...formData,
                settings: {
                    ...formData.settings,
                    requireOkrAlignment: formData.workflowDefinition.stages.goalSetting?.enabled !== false
                }
            };
            if (isNewCycle) {
                const scope = buildScopeFromEmployees(isHRAdmin, selectedParticipants);
                await api.post('/appraisals/cycles', {
                    ...draftConfiguration,
                    scope,
                    launchNow: true,
                    reviewerMode: 'selected',
                    employees: selectedParticipants.map((employee) => ({
                        userId: employee.userId,
                        reviewerId: selectedReviewers[employee.userId],
                        name: employee.name,
                        email: employee.email,
                        department: employee.department,
                        departmentId: employee.departmentId,
                        departmentName: employee.departmentName,
                        jobTitle: employee.jobTitle,
                        teamId: employee.teamId,
                        teamIds: employee.teamIds,
                        teamName: employee.teamName,
                        teamRole: employee.teamRole,
                        managerId: employee.managerId,
                        managerName: employee.managerName,
                        managerEmail: employee.managerEmail,
                        isSelf: employee.isSelf
                    }))
                });
            } else {
                const updatePayload = cycleStatus === 'draft'
                    ? draftConfiguration
                    : Object.fromEntries(Object.entries(formData).filter(([key]) => !['workflowDefinition', 'sourceTemplate', 'okrWeight'].includes(key)));
                await api.put(`/appraisals/cycles/${cycleId}`, updatePayload);
            }

            router.push('/admin/appraisal-cycles');
        } catch (err: any) {
            console.error('Save cycle error:', err);
            const fieldErrors: CycleDateError[] = Array.isArray(err.response?.data?.fieldErrors) ? err.response.data.fieldErrors : [];
            const dateProblems = fieldErrors.filter((item) => DATE_FIELD_PATTERN.test(String(item.field || '')));
            const otherProblems = fieldErrors.filter((item) => !DATE_FIELD_PATTERN.test(String(item.field || '')));
            if (fieldErrors.length > 0) {
                setServerDateErrors({ errors: dateProblems, snapshot: formData });
                if (isNewCycle && dateProblems.length > 0) setSetupStep(0);
                setSaveError([
                    ...(dateProblems.length ? [dateErrorSummary(dateProblems.length)] : []),
                    ...otherProblems.map((item) => item.message)
                ].join(' '));
            } else {
                setSaveError(err.response?.data?.error || err.message || 'Failed to save cycle');
            }
        } finally {
            setSaving(false);
        }
    };

    const handlePrimaryAction = () => {
        setSaveError('');

        if (!isNewCycle) {
            handleSave();
            return;
        }

        if (setupStep === 0) {
            if (!formData.name.trim()) {
                setSaveError('Give this review cycle a clear name, such as “2026 Mid-Year Review”.');
                return;
            }
            if (dateErrors.length > 0) {
                setSaveError(dateErrorSummary(dateErrors.length));
                return;
            }
            setSetupStep(1);
            return;
        }

        if (setupStep === 1) {
            const designErrors = validateCycleDesign(formData.workflowDefinition);
            if (designErrors.length > 0) {
                setSaveError(designErrors[0]);
                return;
            }
            setSetupStep(2);
            return;
        }

        if (setupStep === 2) {
            if (selectedParticipants.length === 0) {
                setSaveError('Choose at least one employee with an eligible reviewer.');
                return;
            }
            setSetupStep(3);
            return;
        }

        handleSave();
    };

    if (loading) {
        return (
            <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
                <CircularProgress />
            </Box>
        );
    }

    if (error) {
        return (
            <Alert severity="error">
                {error}
                <Button onClick={() => router.push('/admin/appraisal-cycles')} sx={{ ml: 2 }}>
                    Back to list
                </Button>
            </Alert>
        );
    }

    return (
        <Box>
            <Box sx={{ mb: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <Button
                        startIcon={<ArrowBack />}
                        onClick={() => router.push(isNewCycle ? '/admin/appraisal-cycles' : `/admin/appraisal-cycles/${cycleId}`)}
                    >
                        Back
                    </Button>
                    <Box>
                        <Typography variant="h4" fontWeight={700}>
                            {isNewCycle ? 'Create Appraisal Cycle' : 'Edit Cycle'}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                            {isNewCycle
                                ? 'Set the cycle up once, choose who participates, and launch it immediately.'
                                : 'Update the cycle settings and timeline.'}
                        </Typography>
                    </Box>
                </Box>
                <Stack direction="row" spacing={1}>
                    {isNewCycle && setupStep > 0 && (
                        <Button variant="outlined" onClick={() => setSetupStep((current) => current - 1)} disabled={saving}>
                            Previous
                        </Button>
                    )}
                    <Button
                        variant="contained"
                        startIcon={saving ? <CircularProgress size={18} color="inherit" /> : (isNewCycle && setupStep === 3 ? <RocketLaunch /> : (!isNewCycle ? <Save /> : undefined))}
                        onClick={handlePrimaryAction}
                        disabled={saving || (isNewCycle && loadingEmployees)}
                    >
                        {!isNewCycle ? 'Save Changes' : setupStep === 3 ? 'Launch Review Cycle' : 'Continue'}
                    </Button>
                </Stack>
            </Box>

            {isNewCycle && (
                <Box sx={{ mb: 3, px: { xs: 0, md: 1 } }}>
                    <Box sx={{ display: { xs: 'block', sm: 'none' } }}>
                        <Typography variant="subtitle2" sx={{ mb: 1 }}>
                            Step {setupStep + 1} of {setupStepLabels.length} · {setupStepLabels[setupStep]}
                        </Typography>
                        <LinearProgress
                            variant="determinate"
                            value={((setupStep + 1) / setupStepLabels.length) * 100}
                            aria-label={`Cycle setup progress: step ${setupStep + 1} of ${setupStepLabels.length}`}
                        />
                    </Box>
                    <Stepper activeStep={setupStep} sx={{ display: { xs: 'none', sm: 'flex' } }}>
                        {setupStepLabels.map((label) => (
                            <Step key={label}><StepLabel>{label}</StepLabel></Step>
                        ))}
                    </Stepper>
                </Box>
            )}

            {saveError && (
                <Alert severity="error" sx={{ mb: 3 }}>
                    {saveError}
                </Alert>
            )}

            <Grid container spacing={3}>
                <Grid size={{ xs: 12 }} sx={{ display: isNewCycle && setupStep === 3 ? 'none' : 'block' }}>
                    {(!isNewCycle || setupStep === 0) && <Card sx={{ mb: 3 }}>
                        <CardContent>
                            <Typography variant="h6" gutterBottom>Cycle Details</Typography>
                            <Grid container spacing={2}>
                                <Grid size={{ xs: 12, md: 6 }}>
                                    <TextField
                                        fullWidth
                                        label="Cycle Name"
                                        value={formData.name}
                                        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, md: 6 }}>
                                    <FormControl fullWidth>
                                        <InputLabel>Cycle Type</InputLabel>
                                        <Select
                                            value={formData.cycleType}
                                            label="Cycle Type"
                                            onChange={(e) => setFormData((current) => {
                                                const cycleType = e.target.value as string;
                                                // Keep the default period in step with the cycle type until HR edits it.
                                                const previousDefault = deriveDefaultPeriod(todayDay(), current.cycleType);
                                                const untouched = isNewCycle
                                                    && current.periodStart === previousDefault.periodStart
                                                    && current.periodEnd === previousDefault.periodEnd;
                                                return { ...current, cycleType, ...(untouched ? deriveDefaultPeriod(todayDay(), cycleType) : {}) };
                                            })}
                                        >
                                            {Object.entries(cycleTypeLabels).map(([value, label]) => (
                                                <MenuItem key={value} value={value}>{label}</MenuItem>
                                            ))}
                                        </Select>
                                    </FormControl>
                                </Grid>
                                <Grid size={{ xs: 12 }}>
                                    <TextField
                                        fullWidth
                                        multiline
                                        rows={3}
                                        label="Description"
                                        value={formData.description}
                                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, md: 6 }}>
                                    <TextField
                                        fullWidth
                                        type="date"
                                        label="Review period starts"
                                        name="periodStart"
                                        value={formData.periodStart}
                                        onChange={(e) => setFormData({ ...formData, periodStart: e.target.value })}
                                        InputLabelProps={{ shrink: true }}
                                        {...dateFieldProps('periodStart')}
                                    />
                                </Grid>
                                <Grid size={{ xs: 12, md: 6 }}>
                                    <TextField
                                        fullWidth
                                        type="date"
                                        label="Review period ends"
                                        name="periodEnd"
                                        value={formData.periodEnd}
                                        onChange={(e) => setFormData({ ...formData, periodEnd: e.target.value })}
                                        InputLabelProps={{ shrink: true }}
                                        {...dateFieldProps('periodEnd')}
                                    />
                                </Grid>
                            </Grid>
                        </CardContent>
                    </Card>}

                    {(!isNewCycle || setupStep === 0) && <Card sx={{ mb: 3 }}>
                        <CardContent>
                            <Typography variant="h6" gutterBottom>Step dates</Typography>
                            <Typography variant="body2" color="text.secondary" paragraph>
                                Optional. Leave a step empty and it opens as soon as the previous step is done. If you set dates, self-assessment must start after the review period ends, and each step must start after the one before it ends.
                            </Typography>
                            <Stack direction="row" spacing={1} sx={{ mb: 2 }} flexWrap="wrap" useFlexGap>
                                <Button variant="outlined" size="small" onClick={applySuggestedStepDates}>
                                    Use suggested dates
                                </Button>
                                <Button variant="text" size="small" onClick={clearStepDates}>
                                    Clear step dates
                                </Button>
                            </Stack>
                            <Box sx={{ mb: 3 }}>
                                <CycleDateTimeline
                                    periodStart={formData.periodStart}
                                    periodEnd={formData.periodEnd}
                                    phases={formData.phases}
                                    errors={dateErrors}
                                />
                            </Box>
                            <Grid container spacing={2}>
                                {STEP_ORDER.map((step) => (
                                    <Grid size={{ xs: 12 }} key={step}>
                                        <Typography variant="subtitle2" gutterBottom>{STEP_LABELS[step]}</Typography>
                                        <Grid container spacing={2}>
                                            <Grid size={{ xs: 12, sm: 6 }}>
                                                <TextField
                                                    fullWidth
                                                    size="small"
                                                    type="date"
                                                    label={`${STEP_LABELS[step]} starts`}
                                                    name={`phases.${step}.startDate`}
                                                    value={formData.phases[step]?.startDate || ''}
                                                    onChange={(e) => updatePhaseDate(step, 'startDate', e.target.value)}
                                                    InputLabelProps={{ shrink: true }}
                                                    {...dateFieldProps(`phases.${step}.startDate`)}
                                                />
                                            </Grid>
                                            <Grid size={{ xs: 12, sm: 6 }}>
                                                <TextField
                                                    fullWidth
                                                    size="small"
                                                    type="date"
                                                    label={`${STEP_LABELS[step]} ends`}
                                                    name={`phases.${step}.endDate`}
                                                    value={formData.phases[step]?.endDate || ''}
                                                    onChange={(e) => updatePhaseDate(step, 'endDate', e.target.value)}
                                                    InputLabelProps={{ shrink: true }}
                                                    {...dateFieldProps(`phases.${step}.endDate`)}
                                                />
                                            </Grid>
                                        </Grid>
                                        {step !== 'finalReview' && <Divider sx={{ my: 2 }} />}
                                    </Grid>
                                ))}
                            </Grid>
                        </CardContent>
                    </Card>}

                    {isNewCycle && setupStep === 0 && (
                        <Alert severity="info">Next, you will choose a template and customize the stages, questions, evidence, and scoring before selecting participants.</Alert>
                    )}

                    {isNewCycle && setupStep === 1 && (
                        <Card>
                            <CardContent>
                                <CycleDesignBuilder
                                    design={formData.workflowDefinition}
                                    sourceTemplate={formData.sourceTemplate}
                                    canSaveTemplate={isHRAdmin}
                                    onChange={(workflowDefinition) => setFormData((current) => ({
                                        ...current,
                                        workflowDefinition,
                                        okrWeight: workflowDefinition.scoring.goalsWeight,
                                        settings: {
                                            ...current.settings,
                                            requireSignOff: workflowDefinition.stages.acknowledgement?.enabled !== false
                                        }
                                    }))}
                                    onTemplateChange={(sourceTemplate) => setFormData((current) => ({ ...current, sourceTemplate }))}
                                />
                            </CardContent>
                        </Card>
                    )}

                    {isNewCycle && setupStep === 2 && (
                        <Card>
                            <CardContent>
                                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 2, flexWrap: 'wrap', mb: 2 }}>
                                    <Box>
                                        <Typography variant="h6" gutterBottom>Choose Participants</Typography>
                                        <Typography variant="body2" color="text.secondary">
                                            Choose people from your permitted teams, including leaders. In the confirmation step, select an eligible reviewer for each person. A reporting manager is not required when an HR manager or administrator can conduct the review.
                                        </Typography>
                                    </Box>
                                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                                        <Chip color="primary" label={`${selectionSummary.selected} selected`} />
                                        <Chip color="success" variant="outlined" label={`${selectionSummary.eligible} eligible`} />
                                        <Chip color="warning" variant="outlined" label={`${selectionSummary.ineligible} unavailable`} />
                                    </Stack>
                                </Box>

                                <TextField select fullWidth label="Filter by team" value={participantTeam} onChange={event => setParticipantTeam(event.target.value)} helperText="Selections are kept when you change filters." sx={{ mb: 2 }}><MenuItem value="all">All available teams</MenuItem>{participantTeams.map(team => { const id = String(team.id || team._id || team.teamId || ''); return <MenuItem key={id} value={id}>{team.name || team.teamName || 'Team'}</MenuItem>; })}</TextField>
                                <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2 }}>
                                    <TextField
                                        fullWidth
                                        placeholder="Search by name, team, department, or manager"
                                        value={employeeSearch}
                                        onChange={(e) => setEmployeeSearch(e.target.value)}
                                        InputProps={{
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <Search fontSize="small" />
                                                </InputAdornment>
                                            )
                                        }}
                                    />
                                    <Stack direction="row" spacing={1}>
                                        <Button variant="outlined" onClick={selectAllEligible} disabled={eligibleEmployees.length === 0}>
                                            Select All Shown
                                        </Button>
                                        <Button variant="text" onClick={clearSelectedParticipants} disabled={selectedParticipantIds.length === 0}>
                                            Clear
                                        </Button>
                                    </Stack>
                                </Stack>

                                <Tabs value={participantView} onChange={(_, value) => setParticipantView(value)} sx={{ mb: 2 }}>
                                    <Tab value="byManager" label="By Reporting Manager" />
                                    <Tab value="list" label="List View" />
                                </Tabs>

                                {loadingEmployees ? (
                                    <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                                        <CircularProgress />
                                    </Box>
                                ) : (
                                    <>
                                        {participantView === 'byManager' ? (
                                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                                {groupedEligibleEmployees.map((group) => {
                                                    const allSelected = group.directReports.every((employee) => selectedParticipantIds.includes(employee.userId));
                                                    return (
                                                        <Card key={group.key} variant="outlined">
                                                            <CardContent>
                                                                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 1.5 }}>
                                                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                                                        <Groups color="primary" fontSize="small" />
                                                                        <Box>
                                                                            <Typography variant="subtitle2" fontWeight={700}>{group.managerName}</Typography>
                                                                            <Typography variant="caption" color="text.secondary">{group.managerEmail || 'Assigned manager'}</Typography>
                                                                        </Box>
                                                                    </Box>
                                                                    <Button
                                                                        size="small"
                                                                        onClick={() => {
                                                                            const ids = group.directReports.map((employee) => employee.userId);
                                                                            setSelectedParticipantIds((previous) => {
                                                                                if (allSelected) {
                                                                                    return previous.filter((id) => !ids.includes(id));
                                                                                }
                                                                                return Array.from(new Set([...previous, ...ids]));
                                                                            });
                                                                        }}
                                                                    >
                                                                        {allSelected ? 'Deselect Team' : 'Select Team'}
                                                                    </Button>
                                                                </Box>
                                                                <Stack spacing={1}>
                                                                    {group.directReports.map((employee) => (
                                                                        <Box
                                                                            key={employee.userId}
                                                                            onClick={() => toggleParticipant(employee.userId)}
                                                                            sx={{
                                                                                display: 'flex',
                                                                                alignItems: 'center',
                                                                                gap: 1.5,
                                                                                px: 1,
                                                                                py: 1,
                                                                                borderRadius: 1,
                                                                                cursor: 'pointer',
                                                                                '&:hover': { bgcolor: 'action.hover' }
                                                                            }}
                                                                        >
                                                                            <Checkbox checked={selectedParticipantIds.includes(employee.userId)} />
                                                                            <Box sx={{ flex: 1 }}>
                                                                                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
                                                                                    <Typography variant="body2" fontWeight={600}>{employee.name}</Typography>
                                                                                    {employee.isSelf && <Chip size="small" label="You" color="info" />}
                                                                                    {employee.isManager && <Chip size="small" label="Manager" variant="outlined" />}
                                                                                </Stack>
                                                                                <Typography variant="caption" color="text.secondary">
                                                                                    {[employee.jobTitle, employee.teamName || employee.departmentName || employee.department, employee.email]
                                                                                        .filter(Boolean)
                                                                                        .join(' | ')}
                                                                                </Typography>
                                                                            </Box>
                                                                        </Box>
                                                                    ))}
                                                                </Stack>
                                                            </CardContent>
                                                        </Card>
                                                    );
                                                })}

                                                {groupedEligibleEmployees.length === 0 && (
                                                    <Alert severity="info">No eligible employees match the current search.</Alert>
                                                )}
                                            </Box>
                                        ) : (
                                            <Stack spacing={1}>
                                                {filteredEligibleEmployees.map((employee) => (
                                                    <Box
                                                        key={employee.userId}
                                                        onClick={() => toggleParticipant(employee.userId)}
                                                        sx={{
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: 1.5,
                                                            px: 1,
                                                            py: 1,
                                                            borderRadius: 1,
                                                            border: '1px solid',
                                                            borderColor: 'divider',
                                                            cursor: 'pointer',
                                                            '&:hover': { bgcolor: 'action.hover' }
                                                        }}
                                                    >
                                                        <Checkbox checked={selectedParticipantIds.includes(employee.userId)} />
                                                        <Box sx={{ flex: 1 }}>
                                                            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
                                                                <Typography variant="body2" fontWeight={600}>{employee.name}</Typography>
                                                                {employee.isSelf && <Chip size="small" label="You" color="info" />}
                                                                {employee.isManager && <Chip size="small" label="Manager" variant="outlined" />}
                                                            </Stack>
                                                            <Typography variant="caption" color="text.secondary">
                                                                {[employee.teamName || employee.departmentName || employee.department, employee.jobTitle, employee.managerName || employee.managerEmail, employee.email]
                                                                    .filter(Boolean)
                                                                    .join(' | ')}
                                                            </Typography>
                                                        </Box>
                                                    </Box>
                                                ))}

                                                {filteredEligibleEmployees.length === 0 && (
                                                    <Alert severity="info">No eligible employees match the current search.</Alert>
                                                )}
                                            </Stack>
                                        )}

                                        {filteredIneligibleEmployees.length > 0 && (
                                            <Card variant="outlined" sx={{ mt: 3, borderColor: 'warning.main' }}>
                                                <CardContent>
                                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                                                        <WarningAmber color="warning" fontSize="small" />
                                                        <Typography variant="subtitle2" fontWeight={700} color="warning.main">
                                                            Not eligible for this cycle
                                                        </Typography>
                                                    </Box>
                                                    <Stack spacing={1}>
                                                        {filteredIneligibleEmployees.map((employee) => (
                                                            <Box key={employee.userId} sx={{ px: 1, py: 1, borderRadius: 1, bgcolor: 'warning.50' }}>
                                                                <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
                                                                    <Typography variant="body2" fontWeight={600}>{employee.name}</Typography>
                                                                    {employee.isSelf && <Chip size="small" label="You" color="info" />}
                                                                </Stack>
                                                                <Typography variant="caption" color="text.secondary">
                                                                    {[employee.teamName || employee.departmentName || employee.department, employee.jobTitle, employee.email]
                                                                        .filter(Boolean)
                                                                        .join(' | ')}
                                                                </Typography>
                                                                <Typography variant="caption" color="warning.main" display="block" sx={{ mt: 0.5 }}>
                                                                    {employee.selectionBlockedReason || 'No eligible reviewer is assigned in Seemplify Identity.'}
                                                                </Typography>
                                                            </Box>
                                                        ))}
                                                    </Stack>
                                                </CardContent>
                                            </Card>
                                        )}
                                    </>
                                )}
                            </CardContent>
                        </Card>
                    )}
                </Grid>

                {(!isNewCycle || setupStep === 3) && <Grid size={{ xs: 12 }}>
                    {isNewCycle ? (
                        <Card sx={{ mb: 3 }}>
                            <CardContent>
                                <Typography variant="h6" gutterBottom>Confirm and launch</Typography>
                                <Stack spacing={2}>
                                    <Grid container spacing={2}>
                                        <Grid size={{ xs: 12, md: 4 }}>
                                            <Typography variant="body2" color="text.secondary">Cycle</Typography>
                                            <Typography fontWeight={700}>{formData.name}</Typography>
                                            <Typography variant="body2" color="text.secondary">{cycleTypeLabels[formData.cycleType]}</Typography>
                                        </Grid>
                                        <Grid size={{ xs: 12, md: 4 }}>
                                            <Typography variant="body2" color="text.secondary">Performance period</Typography>
                                            <Typography fontWeight={700}>{formData.periodStart} to {formData.periodEnd}</Typography>
                                        </Grid>
                                        <Grid size={{ xs: 12, md: 4 }}>
                                            <Typography variant="body2" color="text.secondary">Participants</Typography>
                                            <Typography fontWeight={700}>{selectionSummary.selected} employee{selectionSummary.selected === 1 ? '' : 's'}</Typography>
                                        </Grid>
                                    </Grid>
                                    <Divider />
                                    <Box>
                                        <Typography variant="body2" color="text.secondary">Review design</Typography>
                                        <Typography fontWeight={700}>{formData.sourceTemplate.name}</Typography>
                                        <Typography variant="body2" color="text.secondary">
                                            {formData.workflowDefinition.sections.length} sections · {formData.workflowDefinition.sections.reduce((sum, section) => sum + section.questions.length, 0)} custom questions
                                        </Typography>
                                    </Box>
                                    <Divider />
                                    <Box>
                                        <Typography variant="body2" fontWeight={700} gutterBottom>Selected employees</Typography>
                                        <Typography variant="body2" color="text.secondary">
                                            {selectedParticipants.map((employee) => employee.name).join(', ')}
                                        </Typography>
                                        <Stack spacing={2} mt={2}>{selectedParticipants.map(employee => <TextField key={employee.userId} select required fullWidth label={`Reviewer for ${employee.name}`} value={selectedReviewers[employee.userId] || ''} onChange={event => setSelectedReviewers(previous => ({ ...previous, [employee.userId]: event.target.value }))} helperText="Choose the team lead, line manager, HR manager or administrator who will conduct this appraisal.">{(employee.reviewerOptions || []).map(reviewer => <MenuItem key={reviewer.userId} value={reviewer.userId}>{reviewer.name} · {reviewer.role.replace(/_/g, ' ')}</MenuItem>)}</TextField>)}</Stack>
                                    </Box>
                                    <Divider />
                                    <Stack spacing={1}>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                            <CheckCircle color="success" fontSize="small" />
                                            <Typography variant="body2">The cycle becomes active as soon as you create it.</Typography>
                                        </Box>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                            <CheckCircle color="success" fontSize="small" />
                                            <Typography variant="body2">Employees start with self-assessment.</Typography>
                                        </Box>
                                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                            <CheckCircle color="success" fontSize="small" />
                                            <Typography variant="body2">Managers only join when their team member submits.</Typography>
                                        </Box>
                                    </Stack>
                                </Stack>
                            </CardContent>
                        </Card>
                    ) : (
                        <Card sx={{ mb: 3 }}>
                            <CardContent>
                                <Typography variant="h6" gutterBottom>Scope Configuration</Typography>
                                <Box sx={{ mt: 2 }}>
                                    {isHRAdmin && (
                                        <FormControl fullWidth sx={{ mb: 2 }}>
                                            <InputLabel>Appraisal Scope</InputLabel>
                                            <Select
                                                value={formData.scope?.type || 'organization'}
                                                label="Appraisal Scope"
                                                onChange={(e) => setFormData({
                                                    ...formData,
                                                    scope: {
                                                        ...formData.scope,
                                                        type: e.target.value as any,
                                                        targetIds: []
                                                    }
                                                })}
                                            >
                                                <MenuItem value="organization">Entire Organization</MenuItem>
                                                <MenuItem value="team">Specific Teams</MenuItem>
                                            </Select>
                                        </FormControl>
                                    )}

                                    {!isHRAdmin && (
                                        <Alert severity="info" sx={{ mb: 2 }}>
                                            This cycle is limited to your managed teams.
                                        </Alert>
                                    )}

                                    {(formData.scope?.type === 'team' || !isHRAdmin) && (
                                        <FormControl fullWidth>
                                            <InputLabel>Select Teams</InputLabel>
                                            <Select
                                                multiple
                                                value={formData.scope?.targetIds || []}
                                                label="Select Teams"
                                                onChange={(e) => {
                                                    const value = e.target.value;
                                                    setFormData({
                                                        ...formData,
                                                        scope: {
                                                            ...formData.scope,
                                                            type: 'team',
                                                            targetIds: typeof value === 'string' ? value.split(',') : value as string[]
                                                        }
                                                    });
                                                }}
                                                renderValue={(selected) => {
                                                    if (selected.length === 0) return <em>Select teams...</em>;
                                                    return (managedTeams as ManagedTeamOption[])
                                                        .filter((team) => selected.includes(normalizeManagedTeamId(team)))
                                                        .map((team) => normalizeManagedTeamName(team))
                                                        .join(', ');
                                                }}
                                            >
                                                {(managedTeams as ManagedTeamOption[]).length > 0 ? (
                                                    (managedTeams as ManagedTeamOption[]).map((team) => (
                                                        <MenuItem key={normalizeManagedTeamId(team)} value={normalizeManagedTeamId(team)}>
                                                            {normalizeManagedTeamName(team)}
                                                        </MenuItem>
                                                    ))
                                                ) : (
                                                    <MenuItem disabled>No managed teams found</MenuItem>
                                                )}
                                            </Select>
                                        </FormControl>
                                    )}
                                </Box>
                            </CardContent>
                        </Card>
                    )}

                    {!isNewCycle && <Card sx={{ mb: 3 }}>
                        <CardContent>
                            <CycleDesignBuilder
                                design={formData.workflowDefinition}
                                sourceTemplate={formData.sourceTemplate}
                                canSaveTemplate={false}
                                readOnly={cycleStatus !== 'draft'}
                                onChange={(workflowDefinition) => setFormData((current) => ({ ...current, workflowDefinition, okrWeight: workflowDefinition.scoring.goalsWeight }))}
                                onTemplateChange={(sourceTemplate) => setFormData((current) => ({ ...current, sourceTemplate }))}
                            />
                            {cycleStatus !== 'draft' && <Alert severity="info" sx={{ mt: 2 }}>This design is frozen because the cycle has launched. Duplicate the cycle to create a revised version.</Alert>}
                        </CardContent>
                    </Card>}

                    <Card>
                        <CardContent>
                            <Typography variant="h6" gutterBottom>Settings</Typography>
                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <FormControlLabel
                                    control={<Switch checked={formData.settings.allowSelfRating} onChange={(e) => setFormData({ ...formData, settings: { ...formData.settings, allowSelfRating: e.target.checked } })} />}
                                    label="Allow Self Rating"
                                />
                                <FormControlLabel
                                    control={<Switch checked={formData.settings.enableAiAssist} onChange={(e) => setFormData({ ...formData, settings: { ...formData.settings, enableAiAssist: e.target.checked } })} />}
                                    label="Enable AI Assistance"
                                />
                                <FormControlLabel
                                    control={<Switch checked={formData.settings.enablePeerFeedback} onChange={(e) => setFormData({ ...formData, settings: { ...formData.settings, enablePeerFeedback: e.target.checked } })} />}
                                    label="Enable Peer Feedback"
                                />
                                <FormControlLabel
                                    control={<Switch checked={formData.settings.requireSignOff} onChange={(e) => setFormData({ ...formData, settings: { ...formData.settings, requireSignOff: e.target.checked } })} />}
                                    label="Require Employee Sign-off"
                                />
                            </Box>
                        </CardContent>
                    </Card>
                </Grid>}
            </Grid>
        </Box>
    );
}
