'use client';

import type { ReactNode } from 'react';
import { ListSubheader, MenuItem, TextField, Typography, type SxProps, type Theme } from '@mui/material';
import { periodToday, periodsByYear, type Period } from '@/lib/periods';

/** Periods grouped by year, with the one today falls in marked. */
export default function PeriodSelect({ periods, value, onChange, all, size, required, helperText, sx }: {
  periods: Period[]; value: string; onChange: (id: string) => void; all?: boolean; size?: 'small' | 'medium'; required?: boolean; helperText?: ReactNode; sx?: SxProps<Theme>;
}) {
  const now = periodToday(periods);
  const name = (id: unknown) => (id === 'all' ? 'All periods' : periods.find(row => row._id === id)?.name || '');
  return (
    <TextField select label="Period" size={size} required={required} helperText={helperText} value={value} onChange={event => onChange(event.target.value)} sx={sx} slotProps={{ select: { renderValue: name } }}>
      {all && <MenuItem value="all">All periods</MenuItem>}
      {periodsByYear(periods).flatMap(({ year, rows }) => [
        <ListSubheader key={`year-${year}`} sx={{ lineHeight: '36px', bgcolor: 'background.paper' }}>{year}</ListSubheader>,
        ...rows.map(row => <MenuItem key={row._id} value={row._id} sx={{ pl: 3, justifyContent: 'space-between', gap: 3 }}>{row.name}{row._id === now?._id && <Typography component="span" variant="caption" color="text.secondary">Current</Typography>}</MenuItem>)
      ])}
    </TextField>
  );
}
