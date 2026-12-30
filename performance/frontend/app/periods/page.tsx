'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { Add } from '@/components/SeemplifyMuiIcons';
import { Empty, Loading, Page, PageHead, Problems, Section } from '@/components/scorecards/parts';
import { useUserContext } from '@/lib/hooks';
import { periodToday, formatDay, periods, periodsByYear, type Period, type StartMonthPlan } from '@/lib/periods';
import { problemsOf } from '@/lib/scorecards';

const MONTHS = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, index, 1))));
const STATUS: Record<string, string> = { draft: 'Draft', upcoming: 'Not started', open: 'Open', closed: 'Closed' };

export default function PeriodsPage() {
  const { isHRAdmin, isLoading } = useUserContext();
  const [rows, setRows] = useState<Period[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'month' | 'custom' | Period | null>(null);
  const load = useCallback(() => periods.list().then(setRows).catch(error => setProblems(problemsOf(error))), []);
  useEffect(() => { void load(); }, [load]);

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setProblems([]); setNotice('');
    try { await work(); setNotice(done); await load(); } catch (error) { setProblems(problemsOf(error)); } finally { setDialog(null); setBusy(false); }
  };
  if (isLoading || (!rows && !problems.length)) return <Page><Loading /></Page>;
  if (!isHRAdmin) return <Page><Empty title="Only HR can change periods">Ask HR if a period you need is missing.</Empty></Page>;
  if (!rows) return <Page><Problems items={problems} /></Page>;

  const now = periodToday(rows);
  const latest = rows.filter(row => row.type === 'fiscal_year').sort((a, b) => b.startDate.localeCompare(a.startDate))[0];
  const month = latest ? latest.fiscalYearStartMonth || new Date(latest.startDate).getUTCMonth() + 1 : 1;
  return (
    <Page>
      <PageHead title="Performance periods" detail="Goals and scorecards belong to a period. This year and the next are always here; a new year is added by itself.">
        <Button variant="outlined" disabled={busy} onClick={() => setDialog('custom')}>Add a custom period</Button>
        <Button variant="contained" startIcon={<Add />} disabled={busy} onClick={() => void run(periods.addYear, 'Year added.')}>Add another year</Button>
      </PageHead>
      <Problems items={problems} onClose={() => setProblems([])} />
      {notice && <Alert severity="success" onClose={() => setNotice('')} sx={{ mb: 2 }}>{notice}</Alert>}
      {latest && <Section title={`Your year starts in ${MONTHS[month - 1]}`} detail="Change this if your financial or performance year starts in another month." action={<Button disabled={busy} onClick={() => setDialog('month')}>Change</Button>}>
        <Typography variant="body2" color="text.secondary">A year is named after the calendar year it starts in.{month > 1 ? ` Fiscal Year ${latest.fiscalYear} runs from ${formatDay(latest.startDate)} to ${formatDay(latest.endDate)}.` : ''}</Typography>
      </Section>}
      {periodsByYear(rows).map(({ year, rows: inside }) => (
        <Section key={year} title={String(year)}>
          <TableContainer sx={{ my: -1 }}><Table size="small" aria-label={`Periods in ${year}`}>
            <TableHead><TableRow><TableCell>Period</TableCell><TableCell>Dates</TableCell><TableCell>Status</TableCell><TableCell /></TableRow></TableHead>
            <TableBody>{inside.map(row => (
              <TableRow key={row._id} sx={{ '& td': { whiteSpace: 'nowrap' }, '&:last-child td': { borderBottom: 0 } }}>
                <TableCell><Typography variant="body2" fontWeight={500}>{row.name}</Typography></TableCell>
                <TableCell>{formatDay(row.startDate)} to {formatDay(row.endDate)}</TableCell>
                <TableCell><Stack direction="row" gap={1} alignItems="center">{STATUS[row.status]}{row._id === now?._id && <Chip size="small" variant="outlined" color="primary" label="Current" />}</Stack></TableCell>
                <TableCell align="right">{row.status === 'closed'
                  ? <Button size="small" disabled={busy} aria-label={`Open ${row.name}`} onClick={() => void run(() => periods.setStatus(row._id, 'open'), `${row.name} is open.`)}>Open</Button>
                  : <Button size="small" disabled={busy} aria-label={`Close ${row.name}`} onClick={() => setDialog(row)}>Close</Button>}</TableCell>
              </TableRow>))}</TableBody>
          </Table></TableContainer>
        </Section>
      ))}
      {dialog === 'month' && <MonthDialog month={month} busy={busy} onClose={() => setDialog(null)} onSave={next => void run(() => periods.setStartMonth(next), `Your year now starts in ${MONTHS[next - 1]}.`)} />}
      {dialog === 'custom' && <CustomDialog busy={busy} onClose={() => setDialog(null)} onSave={value => void run(() => periods.addCustom(value), 'Period added.')} />}
      {dialog && typeof dialog === 'object' && <Dialog open onClose={busy ? undefined : () => setDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Close {dialog.name}?</DialogTitle>
        <DialogContent><DialogContentText>Nobody can add goals, check-ins or scorecards to it. Scorecards already in it can still be finished. You can open it again.</DialogContentText></DialogContent>
        <DialogActions><Button disabled={busy} onClick={() => setDialog(null)}>Keep it open</Button><Button variant="contained" disabled={busy} onClick={() => void run(() => periods.setStatus(dialog._id, 'close'), `${dialog.name} is closed.`)}>Close period</Button></DialogActions>
      </Dialog>}
    </Page>
  );
}

function MonthDialog({ month, busy, onClose, onSave }: { month: number; busy: boolean; onClose: () => void; onSave: (month: number) => void }) {
  const [value, setValue] = useState(month);
  const [plan, setPlan] = useState<StartMonthPlan | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const choose = (next: number) => {
    setValue(next); setPlan(null); setProblems([]);
    if (next !== month) periods.previewStartMonth(next).then(setPlan).catch(error => setProblems(problemsOf(error)));
  };
  const line = (row: { name: string; startDate: string; endDate: string }, note: string) => <li key={row.name}><Typography variant="body2"><strong>{row.name}</strong>: {formatDay(row.startDate)} to {formatDay(row.endDate)}. {note}</Typography></li>;
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>When does your year start?</DialogTitle>
      <DialogContent>
        <Problems items={problems} />
        <TextField select fullWidth margin="dense" label="First month" value={value} onChange={event => choose(Number(event.target.value))}>{MONTHS.map((name, index) => <MenuItem key={name} value={index + 1}>{name}</MenuItem>)}</TextField>
        {value !== month && !plan && !problems.length && <Loading>Working out the dates…</Loading>}
        {plan && <Box mt={2}><Typography variant="body2" fontWeight={600}>What will happen</Typography><Box component="ul" sx={{ mt: 1, mb: 0, pl: 2.5, display: 'grid', gap: 0.75 }}>
          {plan.kept.map(row => line(row, 'Keeps its dates, because it is in use.'))}
          {plan.bridge && line(plan.bridge, 'Added to cover the months in between.')}
          {plan.years.map(row => line(row, 'New dates.'))}
        </Box></Box>}
      </DialogContent>
      <DialogActions><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="contained" disabled={busy || !plan} onClick={() => onSave(value)}>{busy ? 'Saving…' : 'Change start month'}</Button></DialogActions>
    </Dialog>
  );
}

function CustomDialog({ busy, onClose, onSave }: { busy: boolean; onClose: () => void; onSave: (value: { name: string; start: string; end: string }) => void }) {
  const [value, setValue] = useState({ name: '', start: '', end: '' });
  const set = (key: keyof typeof value) => (event: { target: { value: string } }) => setValue({ ...value, [key]: event.target.value });
  const backwards = Boolean(value.start && value.end && value.end < value.start);
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Add a custom period</DialogTitle>
      <DialogContent><Stack spacing={2.5} pt={1}>
        <TextField autoFocus required label="Name" placeholder="Probation, first half 2027" value={value.name} onChange={set('name')} slotProps={{ htmlInput: { maxLength: 80 } }} />
        <TextField required type="date" label="First day" value={value.start} onChange={set('start')} slotProps={{ inputLabel: { shrink: true } }} />
        <TextField required type="date" label="Last day" value={value.end} onChange={set('end')} error={backwards} helperText={backwards ? 'The last day must be on or after the first day.' : undefined} slotProps={{ inputLabel: { shrink: true } }} />
      </Stack></DialogContent>
      <DialogActions><Button disabled={busy} onClick={onClose}>Cancel</Button><Button variant="contained" disabled={busy || !value.name.trim() || !value.start || !value.end || backwards} onClick={() => onSave(value)}>Add period</Button></DialogActions>
    </Dialog>
  );
}
