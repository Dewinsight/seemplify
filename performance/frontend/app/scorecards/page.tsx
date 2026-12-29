'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Autocomplete, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Paper, Stack, Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tabs, TextField, Typography } from '@mui/material';
import { Add, Download } from '@/components/SeemplifyMuiIcons';
import { formatScore, LEVELS, problemsOf, scorecards, STATUSES, type Level, type Owner, type Report, type Setup, type Summary, type Template } from '@/lib/scorecards';
import { currentPeriod } from '@/lib/periods';
import PeriodSelect from '@/components/PeriodSelect';
import { Empty, Loading, Page, PageHead, Problems, ScoreRow, Section, StatusChip } from '@/components/scorecards/parts';

type View = 'mine' | 'team' | 'organization' | 'report';
const NAMES: Record<View, string> = { mine: 'My scorecard', team: 'My team', organization: 'Everyone', report: 'Report' };

export default function ScorecardsPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [periodId, setPeriodId] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    scorecards.setup().then(next => {
      setSetup(next);
      setPeriodId(currentPeriod(next.periods)?._id || '');
    }).catch(error => setProblems(problemsOf(error)));
  }, []);

  const views = useMemo(() => (setup ? [...(setup.can.viewOwn ? ['mine'] : []), ...(setup.can.viewTeam && !setup.can.viewAll ? ['team'] : []), ...(setup.can.viewAll ? ['organization'] : []), ...(setup.can.viewTeam || setup.can.viewAll ? ['report'] : [])] as View[] : []), [setup]);
  const asked = params.get('view') as View;
  const view = views.includes(asked) ? asked : views[0];

  if (!setup) return <Page wide>{problems.length ? <Problems items={problems} /> : <Loading />}</Page>;
  return (
    <Page wide>
      <PageHead title="Balanced scorecards" detail="Objectives, targets and results across every part of performance.">
        {setup.can.manageTemplates && <Button component={Link} href="/scorecards/templates" variant="outlined">Templates</Button>}
        {setup.can.create && <Button variant="contained" startIcon={<Add />} disabled={!setup.periods.length} onClick={() => setCreating(true)}>New scorecard</Button>}
      </PageHead>
      {!view ? <Empty title="You cannot view scorecards">Ask HR if you should have access.</Empty> : <>
        <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} gap={2} mb={3}>
          <Tabs value={view} onChange={(_, next) => router.replace(`/scorecards?view=${next}`)} variant="scrollable" allowScrollButtonsMobile>{views.map(key => <Tab key={key} value={key} label={NAMES[key]} />)}</Tabs>
          {setup.periods.length > 0 && <PeriodSelect size="small" periods={setup.periods} value={periodId} onChange={setPeriodId} all={view !== 'report'} sx={{ minWidth: 200 }} />}
        </Stack>
        {!setup.periods.length ? <Empty title="No performance periods yet">{setup.can.manageTemplates ? <>Scorecards belong to a period. <Link href="/periods">Set up periods</Link> first.</> : 'HR sets these up.'}</Empty>
          : view === 'report' ? <ReportView key={`report-${periodId}`} periodId={periodId === 'all' ? currentPeriod(setup.periods)?._id || '' : periodId} /> : <ListView key={`${view}-${periodId}`} view={view} periodId={periodId === 'all' ? '' : periodId} canCreate={setup.can.create} />}
      </>}
      {creating && <CreateDialog setup={setup} periodId={periodId} onClose={() => setCreating(false)} onCreated={id => router.push(`/scorecards/${id}`)} />}
    </Page>
  );
}

function ListView({ view, periodId, canCreate }: { view: View; periodId: string; canCreate: boolean }) {
  const [rows, setRows] = useState<Summary[] | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [level, setLevel] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    let current = true;
    scorecards.list({ view, periodId, level, status }).then(next => { if (!current) return; setRows(next); setProblems([]); }).catch(error => { if (current) setProblems(problemsOf(error)); });
    return () => { current = false; };
  }, [view, periodId, level, status]);
  const shown = (rows || []).filter(row => `${row.owner.name} ${row.owner.jobTitle || ''} ${row.owner.departmentName || ''} ${row.owner.teamName || ''}`.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      {view !== 'mine' && <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} mb={2}>
        <TextField size="small" label="Search" value={search} onChange={event => setSearch(event.target.value)} sx={{ flex: 1 }} />
        <TextField select size="small" label="For" value={level} onChange={event => setLevel(event.target.value)} sx={{ minWidth: 160 }}><MenuItem value="">Everyone</MenuItem>{Object.entries(LEVELS).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField>
        <TextField select size="small" label="Status" value={status} onChange={event => setStatus(event.target.value)} sx={{ minWidth: 160 }}><MenuItem value="">Any</MenuItem>{Object.entries(STATUSES).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField>
      </Stack>}
      <Problems items={problems} />
      {!rows ? !problems.length && <Loading /> : !shown.length
        ? <Empty title={rows.length ? 'Nothing matches' : view === 'mine' ? 'You have no scorecard for this period' : 'No scorecards yet'}>{rows.length ? 'Try another name or clear the filters.' : view === 'mine' ? 'It appears here once your manager or HR starts it.' : canCreate ? 'Create the organization’s scorecard first, then pass its objectives down.' : ''}</Empty>
        : <ScorecardTable rows={shown} />}
    </>
  );
}

function ScorecardTable({ rows }: { rows: Summary[] }) {
  return (
    <TableContainer component={Paper} variant="outlined">
      <Table>
        <TableHead><TableRow><TableCell>For</TableCell><TableCell>Period</TableCell><TableCell>Status</TableCell><TableCell align="right">Measured</TableCell><TableCell align="right">Score</TableCell><TableCell>Grade</TableCell></TableRow></TableHead>
        <TableBody>{rows.map(row => (
          <TableRow key={row.id}>
            <TableCell><Typography component={Link} href={`/scorecards/${row.id}`} variant="body2" fontWeight={600} color="primary">{row.owner.name}</Typography><Typography variant="caption" color="text.secondary" display="block">{row.level === 'individual' ? [row.owner.jobTitle, row.owner.teamName].filter(Boolean).join(', ') || 'Person' : LEVELS[row.level]}</Typography></TableCell>
            <TableCell>{row.period.name}</TableCell><TableCell><StatusChip status={row.status} /></TableCell>
            <TableCell align="right">{Math.round(row.coverage)}%</TableCell><TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{formatScore(row.score)}</TableCell><TableCell>{row.grade || ''}</TableCell>
          </TableRow>))}</TableBody>
      </Table>
    </TableContainer>
  );
}

function ReportView({ periodId }: { periodId: string }) {
  const [report, setReport] = useState<Report | null>(null);
  const [departmentId, setDepartmentId] = useState('');
  const [departments, setDepartments] = useState<Report['departments']>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    scorecards.report({ periodId, departmentId }).then(next => { if (!current) return; setProblems([]); setReport(next); if (!departmentId) setDepartments(next.departments); }).catch(error => { if (current) setProblems(problemsOf(error)); });
    return () => { current = false; };
  }, [periodId, departmentId]);
  const download = useCallback(async () => {
    setSaving(true); setProblems([]);
    try {
      const url = URL.createObjectURL(await scorecards.reportFile({ periodId, departmentId }));
      Object.assign(document.createElement('a'), { href: url, download: 'scorecards.csv' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch { setProblems(['Could not make the file. Try again.']); } finally { setSaving(false); }
  }, [periodId, departmentId]);
  if (!report) return problems.length ? <Problems items={problems} /> : <Loading />;
  const group = (rows: Report['teams']) => <Stack spacing={2.5}>{rows.map(row => <ScoreRow key={row.id || 'none'} name={row.name || ''} detail={`${row.scored} of ${row.people} scored`} score={row.average} />)}</Stack>;
  return (
    <>
      <Problems items={problems} />
      <Stack direction="row" justifyContent="space-between" gap={2} mb={3} flexWrap="wrap">
        <TextField select size="small" label="Department" value={departmentId} onChange={event => setDepartmentId(event.target.value)} sx={{ minWidth: 220 }}><MenuItem value="">All departments</MenuItem>{departments.filter(row => row.id).map(row => <MenuItem key={row.id} value={row.id}>{row.name}</MenuItem>)}</TextField>
        <Button variant="outlined" startIcon={<Download />} disabled={saving || !report.people} onClick={() => void download()}>Download as spreadsheet</Button>
      </Stack>
      {!report.people && !report.shared.length ? <Empty title="Nothing to report yet">Scores appear here once scorecards for this period have started.</Empty> : <>
        <Section title={report.average === null ? 'No scores yet' : `Average score ${formatScore(report.average)}`} detail={`${report.people} ${report.people === 1 ? 'person has' : 'people have'} a scorecard: ${report.status.finalised} final, ${report.status.active} in progress. ${report.status.draft} more in draft. ${report.scope === 'team' ? 'Only people you manage are counted.' : ''}`}>
          {report.perspectives.length ? <Stack spacing={2.5}>{report.perspectives.map(row => <ScoreRow key={row.key} name={row.name} detail={`${row.scorecards} scored`} score={row.average} />)}</Stack> : <Typography variant="body2" color="text.secondary">Perspective averages appear once results are recorded.</Typography>}
        </Section>
        {report.shared.length > 0 && <Box mb={3}><Typography component="h2" variant="subtitle1" fontWeight={600} mb={1.5}>Organization, departments and teams</Typography><ScorecardTable rows={report.shared} /></Box>}
        {report.people > 0 && <Box sx={{ display: 'grid', columnGap: 3, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, alignItems: 'start' }}>
          <Section title="By department">{group(report.departments)}</Section><Section title="By team">{group(report.teams)}</Section>
        </Box>}
        {report.grades.length > 0 && <Section title="Grades"><Stack spacing={1}>{report.grades.map(row => <Stack key={row.label} direction="row" justifyContent="space-between"><Typography variant="body2">{row.label}</Typography><Typography variant="body2">{row.count} {row.count === 1 ? 'person' : 'people'}</Typography></Stack>)}</Stack></Section>}
        {report.rows.length > 0 && <ScorecardTable rows={report.rows} />}
      </>}
    </>
  );
}

function CreateDialog({ setup, periodId, onClose, onCreated }: { setup: Setup; periodId: string; onClose: () => void; onCreated: (id: string) => void }) {
  const open = setup.periods.filter(row => !['closed', 'archived'].includes(row.status));
  const [owners, setOwners] = useState<Owner[] | null>(null);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [level, setLevel] = useState<Level>('individual');
  const [owner, setOwner] = useState<Owner | null>(null);
  const [period, setPeriod] = useState(open.some(row => row._id === periodId) ? periodId : currentPeriod(open)?._id || '');
  const [templateId, setTemplateId] = useState('');
  const [useStarters, setUseStarters] = useState(true);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([scorecards.owners(), scorecards.templates()]).then(([people, list]) => {
      const active = list.filter(row => row.status !== 'archived');
      setOwners(people); setTemplates(active); setTemplateId(active[0]?._id || '');
      if (!people.some(row => row.level === 'individual')) setLevel(people[0]?.level || 'individual');
    }).catch(error => { setOwners([]); setProblems(problemsOf(error)); });
  }, []);
  const levels = (Object.keys(LEVELS) as Level[]).filter(key => owners?.some(row => row.level === key));
  const choices = (owners || []).filter(row => row.level === level);
  const create = async () => {
    setBusy(true); setProblems([]);
    try { onCreated((await scorecards.create({ level, ownerId: owner?.id, periodId: period, templateId, useStarters })).id); } catch (error) { setProblems(problemsOf(error)); setBusy(false); }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>New scorecard</DialogTitle>
      <DialogContent>
        <Problems items={problems} />
        {!owners ? <Loading /> : !owners.length ? <Typography color="text.secondary">You do not manage anyone yet. HR sets this on the team you lead.</Typography> : <Stack spacing={2.5} pt={1}>
          <TextField select label="Who is it for?" value={level} onChange={event => { setLevel(event.target.value as Level); setOwner(null); }}>{levels.map(key => <MenuItem key={key} value={key}>{LEVELS[key]}</MenuItem>)}</TextField>
          <Autocomplete options={choices} value={owner} onChange={(_, next) => setOwner(next)} getOptionLabel={row => row.name} getOptionKey={row => row.id} isOptionEqualToValue={(a, b) => a.id === b.id} renderInput={input => <TextField {...input} label={LEVELS[level]} required />} />
          <PeriodSelect required periods={open} value={period} onChange={setPeriod} helperText={open.length ? undefined : 'Every period is closed.'} />
          {templates.length > 1 && <TextField select label="Template" value={templateId} onChange={event => setTemplateId(event.target.value)}>{templates.map(row => <MenuItem key={row._id} value={row._id}>{row.name}</MenuItem>)}</TextField>}
          <FormControlLabel control={<Checkbox checked={useStarters} onChange={event => setUseStarters(event.target.checked)} />} label="Start with the template’s example objectives" />
        </Stack>}
      </DialogContent>
      <DialogActions><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="contained" disabled={busy || !owner || !period} onClick={() => void create()}>{busy ? 'Creating…' : 'Create'}</Button></DialogActions>
    </Dialog>
  );
}
