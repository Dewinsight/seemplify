'use client';

import type { ReactNode } from 'react';
import { Alert, Box, Chip, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import { BusyMark } from '@/components/BusyMark';
import { formatScore, STATUSES, type PerspectiveScore, type Status } from '@/lib/scorecards';

export function Problems({ items, onClose }: { items: string[]; onClose?: () => void }) {
  if (!items.length) return null;
  return (
    <Alert severity="error" onClose={onClose} sx={{ mb: 2 }}>
      {items.length === 1 ? items[0] : <><Typography fontWeight={600}>Fix these first</Typography><Box component="ul" sx={{ m: 0, pl: 2.5 }}>{items.map(item => <li key={item}>{item}</li>)}</Box></>}
    </Alert>
  );
}

export function PageHead({ title, detail, children }: { title: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" alignItems={{ md: 'flex-start' }} spacing={2} mb={3}>
      <Box sx={{ minWidth: 0 }}><Typography component="h1" variant="h5" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>{detail && <Typography component="div" color="text.secondary" mt={0.5}>{detail}</Typography>}</Box>
      {children && <Stack direction="row" gap={1} flexWrap="wrap" sx={{ flexShrink: { md: 0 }, maxWidth: { md: '65%' }, justifyContent: { md: 'flex-end' } }}>{children}</Stack>}
    </Stack>
  );
}

export const Page = ({ children, wide }: { children: ReactNode; wide?: boolean }) => <Box sx={{ maxWidth: wide ? 1200 : 960, mx: 'auto', px: { xs: 2, md: 3 }, py: 3 }}>{children}</Box>;
export const Loading = ({ children = 'Loading…' }: { children?: ReactNode }) => <Stack alignItems="center" spacing={1.5} py={8} role="status"><BusyMark /><Typography color="text.secondary">{children}</Typography></Stack>;
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <Paper variant="outlined" sx={{ p: 5, textAlign: 'center' }}><Typography fontWeight={600}>{title}</Typography><Typography component="div" color="text.secondary" mt={0.5}>{children}</Typography></Paper>;
}
export function Section({ title, detail, action, children }: { title: string; detail?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <Paper component="section" variant="outlined" sx={{ mb: 3 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={2} sx={{ px: { xs: 2, sm: 3 }, py: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Box><Typography component="h2" variant="subtitle1" fontWeight={600}>{title}</Typography>{detail && <Typography variant="body2" color="text.secondary">{detail}</Typography>}</Box>{action}
      </Stack>
      <Box sx={{ px: { xs: 2, sm: 3 }, py: 2.5 }}>{children}</Box>
    </Paper>
  );
}
export const StatusChip = ({ status }: { status: Status }) => <Chip size="small" label={STATUSES[status]} color={status === 'finalised' ? 'success' : status === 'active' ? 'primary' : 'default'} variant="outlined" />;

/** One labelled bar. A missing score reads as "no score yet", never as zero. */
export function ScoreRow({ name, detail, score, none }: { name: string; detail?: string; score: number | null; none?: string }) {
  const value = score === null && none ? none : formatScore(score);
  return (
    <Box>
      <Stack direction="row" justifyContent="space-between" gap={2} mb={0.75}>
        <Typography variant="body2" fontWeight={500}>{name}{detail && <Typography component="span" variant="body2" color="text.secondary"> {detail}</Typography>}</Typography>
        <Typography variant="body2" color={score === null ? 'text.secondary' : 'text.primary'} sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>
      </Stack>
      <LinearProgress variant="determinate" aria-label={`${name}: ${value}`} value={Math.min(100, score ?? 0)} sx={{ height: 6, borderRadius: 1 }} />
    </Box>
  );
}
export const PerspectiveScores = ({ rows, final }: { rows: PerspectiveScore[]; final?: boolean }) => <Stack spacing={2.5}>{rows.filter(row => row.weight > 0).map(row => <ScoreRow key={row.key} name={row.name} detail={`${row.weight}%`} score={row.score} none={final ? 'Left out' : undefined} />)}</Stack>;

/** The gaps in the weights, said while someone is still editing. */
export const WeightTotal = ({ total, what }: { total: number; what: string }) => (
  <Typography variant="body2" role="status" color={Math.abs(total - 100) < 0.05 ? 'text.secondary' : 'warning.main'}>{Math.abs(total - 100) < 0.05 ? `${what} total 100%.` : `${what} total ${total}%. They must total 100%.`}</Typography>
);
