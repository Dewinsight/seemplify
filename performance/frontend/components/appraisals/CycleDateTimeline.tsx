'use client';

import { Box, Stack, Typography } from '@mui/material';
import { CheckCircleOutline, ErrorOutline, RemoveCircleOutline } from '@/components/SeemplifyMuiIcons';
import {
    STEP_LABELS,
    STEP_ORDER,
    formatDay,
    toDay,
    type CycleDateError,
    type StepDates,
    type StepKey
} from '@/lib/appraisal-cycle-dates';

type Row = {
    key: string;
    label: string;
    start: string;
    end: string;
    errors: string[];
};

const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(day: string) {
    return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

/**
 * Read-only timeline of the review period and each step (SS-7).
 * Every row states its dates and status in text; the bar is decorative.
 */
export default function CycleDateTimeline({
    periodStart,
    periodEnd,
    phases,
    errors
}: {
    periodStart: string;
    periodEnd: string;
    phases: Partial<Record<StepKey, StepDates>>;
    errors: CycleDateError[];
}) {
    const errorsFor = (prefix: string) => errors.filter((error) => error.field.startsWith(prefix)).map((error) => error.message);
    const rows: Row[] = [
        {
            key: 'period',
            label: 'Review period',
            start: toDay(periodStart) || '',
            end: toDay(periodEnd) || '',
            errors: errorsFor('period')
        },
        ...STEP_ORDER.map((step) => ({
            key: step,
            label: STEP_LABELS[step],
            start: toDay(phases[step]?.startDate) || '',
            end: toDay(phases[step]?.endDate) || '',
            errors: errorsFor(`phases.${step}.`)
        }))
    ];

    const days = rows.flatMap((row) => [row.start, row.end]).filter(Boolean).map(dayNumber);
    const first = days.length ? Math.min(...days) : 0;
    const last = days.length ? Math.max(...days) : 0;
    const span = Math.max(last - first + 1, 1);

    return (
        <Box component="section" aria-labelledby="cycle-timeline-heading">
            <Typography id="cycle-timeline-heading" variant="subtitle1" fontWeight={700} gutterBottom>
                Cycle timeline
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                The review period comes first. Self-assessment opens after it ends, and each step starts after the one before it.
            </Typography>
            <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0 }} data-testid="cycle-timeline">
                {rows.map((row) => {
                    const scheduled = Boolean(row.start && row.end);
                    const hasError = row.errors.length > 0;
                    const left = scheduled && row.end >= row.start ? ((dayNumber(row.start) - first) / span) * 100 : 0;
                    const width = scheduled && row.end >= row.start ? ((dayNumber(row.end) - dayNumber(row.start) + 1) / span) * 100 : 0;
                    const status = hasError
                        ? `Needs attention (${row.errors.length} ${row.errors.length === 1 ? 'problem' : 'problems'})`
                        : scheduled ? 'Scheduled' : 'Not scheduled';
                    return (
                        <Box
                            component="li"
                            key={row.key}
                            data-timeline-row={row.key}
                            data-status={hasError ? 'error' : scheduled ? 'ok' : 'unscheduled'}
                            sx={{
                                py: 1,
                                px: 1.5,
                                mb: 1,
                                borderRadius: 1,
                                border: '1px solid',
                                borderColor: hasError ? 'error.main' : 'divider',
                                borderLeftWidth: hasError ? 4 : 1
                            }}
                        >
                            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 2 }} alignItems={{ sm: 'center' }}>
                                <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: { sm: 170 } }}>
                                    {hasError
                                        ? <ErrorOutline color="error" fontSize="small" aria-hidden />
                                        : scheduled
                                            ? <CheckCircleOutline color="success" fontSize="small" aria-hidden />
                                            : <RemoveCircleOutline color="disabled" fontSize="small" aria-hidden />}
                                    <Typography variant="body2" fontWeight={700}>{row.label}</Typography>
                                </Stack>
                                <Typography variant="body2" sx={{ minWidth: { sm: 220 } }}>
                                    {scheduled
                                        ? `${formatDay(row.start)} to ${formatDay(row.end)}`
                                        : row.start || row.end
                                            ? `${row.start ? formatDay(row.start) : 'No start date'} to ${row.end ? formatDay(row.end) : 'no end date'}`
                                            : row.key === 'period'
                                                ? 'Dates needed'
                                                : 'Not scheduled: opens when the previous step is done'}
                                </Typography>
                                <Typography variant="caption" color={hasError ? 'error' : 'text.secondary'} sx={{ minWidth: 110 }}>
                                    {status}
                                </Typography>
                                <Box aria-hidden sx={{ flex: 1, position: 'relative', height: 8, borderRadius: 4, bgcolor: 'action.hover', display: { xs: 'none', md: 'block' } }}>
                                    {width > 0 && (
                                        <Box sx={{
                                            position: 'absolute',
                                            top: 0,
                                            bottom: 0,
                                            left: `${left}%`,
                                            width: `${Math.max(width, 1)}%`,
                                            borderRadius: 4,
                                            bgcolor: hasError ? 'error.main' : row.key === 'period' ? 'primary.main' : 'secondary.main'
                                        }} />
                                    )}
                                </Box>
                            </Stack>
                        </Box>
                    );
                })}
            </Box>
        </Box>
    );
}
