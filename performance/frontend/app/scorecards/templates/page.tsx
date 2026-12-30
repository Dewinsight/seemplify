'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, Box, Button, Checkbox, Chip, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, IconButton, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { Add, ArrowBack, DeleteOutline } from '@/components/SeemplifyMuiIcons';
import { evenShares, problemsOf, scorecards, totalOf, type Setup, type Template } from '@/lib/scorecards';
import { Empty, Loading, Page, PageHead, Problems, Section, WeightTotal } from '@/components/scorecards/parts';
import { MeasureFields, newMeasure } from '@/components/scorecards/StructureEditor';

const text = (value: unknown) => value as string;

export default function TemplatesPage() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [rows, setRows] = useState<Template[] | null>(null);
  const [draft, setDraft] = useState<Template | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const load = useCallback(() => scorecards.setup().then(async next => {
    const list = next.can.manageTemplates ? await scorecards.templates() : null;
    setSetup(next); setRows(list);
  }).catch(error => setProblems(problemsOf(error))), []);
  useEffect(() => { void load(); }, [load]);

  const save = async (body: Template & { restoreDefault?: boolean }, done: string) => {
    setBusy(true); setProblems([]); setNotice('');
    try { await scorecards.saveTemplate(body); setDraft(null); setRestoring(false); setNotice(done); await load(); } catch (error) { setRestoring(false); setProblems(problemsOf(error)); } finally { setBusy(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  };
  const back = <Button component={Link} href="/scorecards" startIcon={<ArrowBack />} sx={{ mb: 1, ml: -1 }}>Balanced scorecards</Button>;
  if (setup && !setup.can.manageTemplates) return <Page>{back}<Empty title="Only HR can change scorecard templates">Your manager or HR can tell you how scorecards are set up.</Empty></Page>;
  if (!rows) return <Page>{back}{problems.length ? <Problems items={problems} /> : <Loading />}</Page>;

  if (!draft) return (
    <Page>
      {back}
      <PageHead title="Scorecard templates" detail="What your organization measures, and how results become scores. Changes apply to new scorecards only."><Button variant="contained" startIcon={<Add />} onClick={() => { setNotice(''); setDraft({ ...structuredClone(rows[0]), _id: undefined, isDefault: false, version: undefined, status: 'active', name: '' }); }}>New template</Button></PageHead>
      <Problems items={problems} />{notice && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setNotice('')}>{notice}</Alert>}
      <Stack spacing={2}>{rows.map(row => (
        <Paper key={row._id} variant="outlined" sx={{ p: 3 }}><Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" gap={2}>
          <Box><Stack direction="row" gap={1} alignItems="center" flexWrap="wrap"><Typography fontWeight={600}>{row.name}</Typography>{row.isDefault && <Chip size="small" variant="outlined" label="Used first" />}{row.status === 'archived' && <Chip size="small" variant="outlined" label="Archived" />}{row.feedsAppraisal && <Chip size="small" variant="outlined" label="Used in appraisals" />}</Stack>
            <Typography variant="body2" color="text.secondary" mt={0.5}>{row.perspectives.map(item => `${item.name} ${item.weight}%`).join(', ')}</Typography></Box>
          <Stack direction="row" gap={1} flexShrink={0} alignItems="flex-start">{!row.isDefault && <Button disabled={busy} onClick={() => void save({ ...row, status: row.status === 'archived' ? 'active' : 'archived' }, row.status === 'archived' ? 'Template restored.' : 'Template archived.')}>{row.status === 'archived' ? 'Use again' : 'Archive'}</Button>}<Button variant="outlined" onClick={() => { setNotice(''); setDraft(structuredClone(row)); }}>Edit</Button></Stack>
        </Stack></Paper>))}</Stack>
    </Page>
  );

  const set = (change: Partial<Template>) => setDraft({ ...draft, ...change });
  const scoring = draft.scoring;
  const setScoring = (change: Partial<Template['scoring']>) => set({ scoring: { ...scoring, ...change } });
  const shares = () => { const list = evenShares(draft.perspectives.length); set({ perspectives: draft.perspectives.map((row, index) => ({ ...row, weight: list[index] })) }); };
  const number = (value: string) => value as unknown as number;
  return (
    <Page>
      <Button startIcon={<ArrowBack />} sx={{ mb: 1, ml: -1 }} onClick={() => { setDraft(null); setProblems([]); }}>Templates</Button>
      <PageHead title={draft._id ? `Edit ${rows.find(row => row._id === draft._id)?.name}` : 'New template'} detail="Scorecards that already exist keep the setup they started with.">
        {draft._id && <Button disabled={busy} onClick={() => setRestoring(true)}>Go back to the standard setup</Button>}
        <Button variant="contained" disabled={busy} onClick={() => void save(draft, 'Template saved.')}>{busy ? 'Saving…' : 'Save'}</Button>
      </PageHead>
      <Problems items={problems} onClose={() => setProblems([])} />
      <Section title="About"><Stack spacing={2}>
        <TextField size="small" required label="Name" value={draft.name} onChange={event => set({ name: event.target.value })} /><TextField size="small" multiline label="Description" value={draft.description || ''} onChange={event => set({ description: event.target.value })} />
        <FormControlLabel control={<Checkbox checked={draft.weightsEditable} onChange={event => set({ weightsEditable: event.target.checked })} />} label="Managers can change what each perspective is worth on a scorecard" />
        <FormControlLabel control={<Checkbox checked={draft.feedsAppraisal} onChange={event => set({ feedsAppraisal: event.target.checked })} />} label={<>Use the scorecard score as the goals part of appraisals<Typography variant="caption" color="text.secondary" display="block">Counts once a person’s scorecard is final, and is read until their appraisal is finalized. Applies to scorecards created from now on: ones that already exist don’t change. Goals stay on record.</Typography></>} />
      </Stack></Section>
      <Section title="Perspectives" action={<Button size="small" onClick={shares}>Share weights evenly</Button>}><Stack spacing={2}>
        {draft.perspectives.map((row, index) => { const change = (next: object) => set({ perspectives: draft.perspectives.map((item, at) => (at === index ? { ...item, ...next } : item)) }); return (
          <Stack key={index} direction={{ xs: 'column', sm: 'row' }} gap={1.5}>
            <TextField size="small" required label="Name" value={row.name} onChange={event => change({ name: event.target.value })} sx={{ flex: 2 }} /><TextField size="small" label="Description" value={row.description || ''} onChange={event => change({ description: event.target.value })} sx={{ flex: 3 }} />
            <Stack direction="row" gap={1}><TextField size="small" type="number" label="Weight %" value={row.weight} onChange={event => change({ weight: event.target.value })} sx={{ width: 110 }} /><Tooltip title="Remove perspective"><span><IconButton aria-label={`Remove ${row.name}`} disabled={draft.perspectives.length === 1} onClick={() => set({ perspectives: draft.perspectives.filter((_, at) => at !== index), starters: draft.starters.filter(item => item.perspectiveKey !== row.key) })}><DeleteOutline /></IconButton></span></Tooltip></Stack>
          </Stack>); })}
        <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}><Button startIcon={<Add />} disabled={draft.perspectives.length >= 8} onClick={() => set({ perspectives: [...draft.perspectives, { key: `new_${Date.now().toString(36)}`, name: '', weight: 0 }] })}>Add a perspective</Button><WeightTotal total={totalOf(draft.perspectives)} what="Perspectives" /></Stack>
      </Stack></Section>
      <Section title="Scoring" detail="Every score runs from 0 to 100 unless you allow more."><Stack spacing={3}>
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={2}>
          <TextField size="small" type="number" label="Most a measure can score" value={scoring.cap} onChange={event => setScoring({ cap: number(event.target.value) })} helperText="Above 100 rewards passing the target." />
          <TextField size="small" type="number" label="Lowest manager rating" value={scoring.scale.min} onChange={event => setScoring({ scale: { ...scoring.scale, min: number(event.target.value) } })} /><TextField size="small" type="number" label="Highest manager rating" value={scoring.scale.max} onChange={event => setScoring({ scale: { ...scoring.scale, max: number(event.target.value) } })} />
        </Stack>
        <Rows title="Scoring steps" detail="For measures scored by steps: reaching this share of the target earns this score." rows={scoring.bands} labels={['Target reached %', 'Score']} fields={['from', 'score']} blank={{ from: '', score: '' }} onChange={bands => setScoring({ bands: bands as unknown as Template['scoring']['bands'] })} />
        <Rows title="Grades" detail="The name given to a final score." rows={scoring.grades} labels={['From score', 'Grade']} fields={['from', 'label']} blank={{ from: '', label: '' }} onChange={grades => setScoring({ grades: grades as unknown as Template['scoring']['grades'] })} />
      </Stack></Section>
      <Section title="Example objectives" detail="Managers can start from these and change them."><Stack spacing={2}>
        {draft.starters.map((row, index) => { const change = (next: object) => set({ starters: draft.starters.map((item, at) => (at === index ? { ...item, ...next } : item)) }); return (
          <Paper key={index} variant="outlined" sx={{ p: 2 }}><Stack direction={{ xs: 'column', sm: 'row' }} gap={1.5} mb={2}>
            <TextField size="small" required fullWidth label="Objective" value={row.title} onChange={event => change({ title: event.target.value })} />
            <TextField size="small" select label="Perspective" value={row.perspectiveKey} onChange={event => change({ perspectiveKey: event.target.value })} slotProps={{ select: { native: true } }} sx={{ minWidth: 220 }}>{draft.perspectives.map(item => <option key={item.key} value={item.key}>{item.name || 'Unnamed'}</option>)}</TextField>
            <Tooltip title="Remove example"><IconButton aria-label={`Remove ${row.title}`} onClick={() => set({ starters: draft.starters.filter((_, at) => at !== index) })}><DeleteOutline /></IconButton></Tooltip>
          </Stack>
            <Stack spacing={2}>{row.measures.map((measure, at) => <MeasureFields key={at} withWeight={false} measure={measure} onChange={next => change({ measures: row.measures.map((item, place) => (place === at ? next : item)) })} onRemove={() => change({ measures: row.measures.filter((_, place) => place !== at) })} />)}<Box><Button size="small" startIcon={<Add />} onClick={() => change({ measures: [...row.measures, newMeasure()] })}>Add a measure</Button></Box></Stack>
          </Paper>); })}
        <Box><Button startIcon={<Add />} onClick={() => set({ starters: [...draft.starters, { perspectiveKey: draft.perspectives[0].key, title: '', measures: [newMeasure()] }] })}>Add an example</Button></Box>
      </Stack></Section>
      {restoring && <Dialog open onClose={() => setRestoring(false)}><DialogTitle>Go back to the standard setup?</DialogTitle><DialogContent><DialogContentText>The four standard perspectives, scoring and examples replace this template’s own. Existing scorecards do not change.</DialogContentText></DialogContent><DialogActions><Button onClick={() => setRestoring(false)}>Keep this one</Button><Button variant="contained" disabled={busy} onClick={() => void save({ ...draft, restoreDefault: true }, 'Back to the standard setup.')}>Go back</Button></DialogActions></Dialog>}
    </Page>
  );
}

function Rows({ title, detail, rows, labels, fields, blank, onChange }: { title: string; detail: string; rows: object[]; labels: string[]; fields: string[]; blank: object; onChange: (rows: object[]) => void }) {
  return (
    <Box><Typography variant="body2" fontWeight={600}>{title}</Typography><Typography variant="body2" color="text.secondary" mb={1.5}>{detail}</Typography>
      <Stack spacing={1.5}>{rows.map((row, index) => (
        <Stack key={index} direction="row" gap={1.5}>{fields.map((field, at) => <TextField key={field} size="small" type={field === 'label' ? 'text' : 'number'} label={labels[at]} value={text((row as Record<string, unknown>)[field]) ?? ''} onChange={event => onChange(rows.map((item, place) => (place === index ? { ...item, [field]: event.target.value } : item)))} sx={{ width: field === 'label' ? 260 : 160 }} />)}<IconButton aria-label={`Remove row ${index + 1}`} onClick={() => onChange(rows.filter((_, place) => place !== index))}><DeleteOutline /></IconButton></Stack>))}
        <Box><Button size="small" startIcon={<Add />} disabled={rows.length >= 10} onClick={() => onChange([...rows, blank])}>Add a row</Button></Box></Stack></Box>
  );
}
