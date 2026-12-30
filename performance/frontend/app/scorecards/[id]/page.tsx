'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Alert, Autocomplete, Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Divider, FormControlLabel, FormGroup, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { ArrowBack } from '@/components/SeemplifyMuiIcons';
import { formatDate, formatScore, formatValue, LEVELS, METHODS, problemsOf, scorecards, type HistoryItem, type Level, type Measure, type Objective, type Owner, type Perspective, type Scorecard } from '@/lib/scorecards';
import { formatDay } from '@/lib/periods';
import { Loading, Page, PageHead, PerspectiveScores, Problems, Section, StatusChip } from '@/components/scorecards/parts';
import StructureEditor from '@/components/scorecards/StructureEditor';

type Ask = 'start' | 'finalise' | 'reopen' | 'remove' | 'save';
const ASKS: Record<Ask, { title: string; body: string; action: string; note?: string; required?: boolean }> = {
  start: { title: 'Start this scorecard?', body: 'The person can then see it and record results. Later changes need a reason.', action: 'Start' },
  finalise: { title: 'Make this result final?', body: 'The score and grade are fixed. Only HR can reopen it.', action: 'Make final', note: 'Comment on the result' },
  reopen: { title: 'Reopen this scorecard?', body: 'Results can be changed again, and it must be closed again afterwards.', action: 'Reopen', note: 'Reason', required: true },
  remove: { title: 'Delete this draft?', body: 'The draft and its objectives are removed. This cannot be undone.', action: 'Delete' },
  save: { title: 'Change a scorecard that has started?', body: 'The change and your reason stay in its history, and the person is told.', action: 'Save changes', note: 'Reason', required: true },
};
const EVENTS: Record<string, string> = { created: 'Created', cascaded: 'Created from a higher scorecard', changed: 'Changed', started: 'Started', progress: 'Results recorded', finalised: 'Made final', reopened: 'Reopened' };

export default function ScorecardPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [card, setCard] = useState<Scorecard | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<{ perspectives: Perspective[]; objectives: Objective[] } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [cascading, setCascading] = useState(false);

  const show = useCallback((next: Scorecard) => { setCard(next); scorecards.history(next.id).then(setHistory).catch(() => setHistory([])); }, []);
  const load = useCallback(() => scorecards.get(id).then(show).catch(error => setProblems(problemsOf(error))), [id, show]);
  useEffect(() => { void load(); }, [load]);

  const back = <Button component={Link} href="/scorecards" startIcon={<ArrowBack />} sx={{ mb: 1, ml: -1 }}>Balanced scorecards</Button>;
  if (!card) return <Page>{back}{problems.length ? <Problems items={problems} /> : <Loading />}</Page>;

  const run = async (work: () => Promise<Scorecard | null>, done: string) => {
    setBusy(true); setProblems([]); setNotice('');
    try {
      const next = await work();
      setAsk(null); setNote('');
      if (!next) { router.push('/scorecards'); return; }
      setEditing(null); show(next); setNotice(done);
    } catch (error) { setAsk(null); setProblems(problemsOf(error)); window.scrollTo({ top: 0, behavior: 'smooth' }); } finally { setBusy(false); }
  };
  const save = (reason?: string) => run(() => scorecards.save(card.id, { ...editing, revision: card.revision, reason }), 'Saved.');
  const answer = () => {
    if (ask === 'save') return save(note);
    if (ask === 'remove') return run(async () => { await scorecards.remove(card.id); return null; }, '');
    const body = { revision: card.revision, ...(ask === 'finalise' ? { comment: note } : { reason: note }) };
    return run(() => scorecards.act(card.id, ask as 'start' | 'finalise' | 'reopen', body), ask === 'start' ? 'Started.' : ask === 'finalise' ? 'This result is final.' : 'Reopened.');
  };

  return (
    <Page>
      {back}
      <PageHead title={card.owner.name} detail={<Stack direction="row" gap={1} alignItems="center" flexWrap="wrap"><StatusChip status={card.status} /><span>{card.level === 'individual' ? card.owner.jobTitle || 'Person' : LEVELS[card.level]}, {card.period.name} ({formatDay(card.period.startDate)} to {formatDay(card.period.endDate)})</span></Stack>}>
        {editing ? <>
          <Button disabled={busy} onClick={() => { setEditing(null); setProblems([]); }}>Discard changes</Button>
          <Button variant="contained" disabled={busy} onClick={() => (card.status === 'active' ? setAsk('save') : void save())}>{busy ? 'Saving…' : 'Save'}</Button>
        </> : <>
          {card.can.remove && <Button color="error" onClick={() => setAsk('remove')}>Delete draft</Button>}
          {card.can.reopen && <Button variant="outlined" onClick={() => setAsk('reopen')}>Reopen</Button>}
          {card.can.cascade && <Button variant="outlined" onClick={() => setCascading(true)}>Pass objectives down</Button>}
          {card.can.edit && <Button variant="outlined" onClick={() => { setNotice(''); setEditing({ perspectives: card.perspectiveSetup, objectives: card.objectives }); }}>Edit objectives</Button>}
          {card.can.activate && <Button variant="contained" disabled={card.problems.length > 0} onClick={() => setAsk('start')}>Start</Button>}
          {card.can.finalise && <Button variant="contained" onClick={() => setAsk('finalise')}>Make final</Button>}
        </>}
      </PageHead>
      <Problems items={problems} onClose={() => setProblems([])} />
      {notice && <Alert severity="success" onClose={() => setNotice('')} sx={{ mb: 2 }}>{notice}</Alert>}
      {editing ? <StructureEditor {...editing} weightsEditable={card.weightsEditable} onPerspectives={perspectives => setEditing({ ...editing, perspectives })} onObjectives={objectives => setEditing({ ...editing, objectives })} /> : <>
        {card.status === 'draft' && card.problems.length > 0 && <Alert severity="info" sx={{ mb: 3 }}><Typography fontWeight={600}>Before this can start</Typography><Box component="ul" sx={{ m: 0, pl: 2.5 }}>{card.problems.map(item => <li key={item}>{item}</li>)}</Box></Alert>}
        {card.status !== 'draft' && <Section title={card.score === null ? 'No score yet' : `Score ${formatScore(card.score)}${card.grade ? `, ${card.grade}` : ''}`} detail={`${Math.round(card.coverage)}% of the scorecard has a result. Parts without one are not counted as zero.${card.feedsAppraisal && card.level === 'individual' ? (card.status === 'finalised' ? ' This score is the goals part of the appraisal.' : ' It counts in the appraisal once this scorecard is final.') : ''}`}>
          <PerspectiveScores rows={card.perspectives} final={card.status === 'finalised'} />
          {card.finalised && <Typography variant="body2" color="text.secondary" mt={2.5}>Made final by {card.finalised.by?.name} on {formatDate(card.finalised.at)}.{card.finalised.comment ? ` “${card.finalised.comment}”` : ''}</Typography>}
        </Section>}
        <Results key={card.revision} card={card} busy={busy} onSave={body => void run(() => scorecards.act(card.id, 'progress', body), 'Results saved.')} />
        {(card.parent || card.children.length > 0) && <Section title="Linked scorecards">
          <Stack spacing={1.5} divider={<Divider />}>
            {card.parent && <Linked row={card.parent} detail="This scorecard supports it" />}
            {card.children.map(row => <Linked key={row.id} row={row} detail={`Supports: ${[...new Set(row.supports.map(item => item.title))].join(', ')}`} />)}
          </Stack>
        </Section>}
        {history.length > 0 && <Section title="History"><Stack spacing={2}>{history.map(item => (
          <Box key={item._id}>
            <Stack direction="row" justifyContent="space-between" gap={2}><Typography variant="body2" fontWeight={500}>{EVENTS[item.type] || item.type}{item.details?.from ? ` (${item.details.from})` : ''}</Typography><Typography variant="caption" color="text.secondary">{item.actor?.name}, {new Date(item.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Typography></Stack>
            {item.note && <Typography variant="body2">“{item.note}”</Typography>}
            {item.details?.changes?.map((change, index) => <Typography key={index} variant="body2" color="text.secondary">{typeof change === 'string' ? change : change.leftOut ? `${change.measure}: left out, ${change.leftOut}` : `${change.measure}: ${change.from ?? 'no result'} to ${change.to ?? 'no result'}`}</Typography>)}
          </Box>))}</Stack></Section>}
      </>}
      {ask && <Dialog open onClose={busy ? undefined : () => setAsk(null)} fullWidth maxWidth="xs">
        <DialogTitle>{ASKS[ask].title}</DialogTitle>
        <DialogContent><DialogContentText>{ASKS[ask].body}</DialogContentText>{ASKS[ask].note && <TextField autoFocus fullWidth multiline minRows={2} margin="normal" required={ASKS[ask].required} label={ASKS[ask].note} value={note} onChange={event => setNote(event.target.value)} />}</DialogContent>
        <DialogActions><Button disabled={busy} onClick={() => setAsk(null)}>Cancel</Button><Button variant="contained" color={ask === 'remove' ? 'error' : 'primary'} disabled={busy || (ASKS[ask].required && !note.trim())} onClick={() => void answer()}>{ASKS[ask].action}</Button></DialogActions>
      </Dialog>}
      {cascading && <CascadeDialog card={card} onClose={changed => { setCascading(false); if (changed) void load(); }} />}
    </Page>
  );
}

const Linked = ({ row, detail }: { row: Scorecard['children'][number] | NonNullable<Scorecard['parent']>; detail: string }) => (
  <Stack direction="row" justifyContent="space-between" gap={2}><Box><Typography component={Link} href={`/scorecards/${row.id}`} variant="body2" fontWeight={600} color="primary">{row.owner.name}</Typography><Typography variant="caption" color="text.secondary" display="block">{LEVELS[row.level]}. {detail}</Typography></Box><Typography variant="body2">{row.status === 'draft' ? 'Draft' : formatScore(row.score)}</Typography></Stack>
);

function targetText(measure: Measure) {
  if (measure.unitType === 'yes_no') return 'Yes or no';
  if (measure.unitType === 'rating') return 'Rated by the manager';
  if (measure.target === null || measure.target === undefined) return 'No target yet';
  const start = measure.baseline === null || measure.baseline === undefined ? '' : `from ${formatValue(measure, measure.baseline)} `;
  return `Target ${start}${start ? 'to ' : ''}${formatValue(measure, measure.target)}, ${measure.direction} is better. ${METHODS[measure.method as keyof typeof METHODS]}.`;
}

function Results({ card, busy, onSave }: { card: Scorecard; busy: boolean; onSave: (body: object) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [left, setLeft] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const changed = Object.keys(values).length + Object.keys(left).length > 0;
  const scores = new Map(card.result.objectives.flatMap(row => row.measures.map(item => [item.id, item])));
  const save = () => {
    const ids = [...new Set([...Object.keys(values), ...Object.keys(left)])];
    onSave({ note, updates: ids.map(measureId => ({ measureId, ...(measureId in values ? { actual: values[measureId] === '' ? null : Number(values[measureId]) } : {}), ...(measureId in left ? { notApplicable: left[measureId] } : {}) })) });
  };
  const input = (measure: Measure) => {
    const id = measure._id as string;
    const value = values[id] ?? (measure.actual ?? '').toString();
    const set = (event: { target: { value: string } }) => setValues(current => ({ ...current, [id]: event.target.value }));
    const { min, max } = card.scoring.scale;
    if (measure.unitType === 'yes_no') return <TextField select size="small" label="Result" value={value} onChange={set} fullWidth><MenuItem value="">No result yet</MenuItem><MenuItem value="1">Yes</MenuItem><MenuItem value="0">No</MenuItem></TextField>;
    if (measure.unitType === 'rating' && Number.isInteger(max - min) && max - min <= 10) return <TextField select size="small" label="Rating" value={value} onChange={set} fullWidth><MenuItem value="">No rating yet</MenuItem>{Array.from({ length: max - min + 1 }, (_, index) => <MenuItem key={index} value={String(min + index)}>{min + index}</MenuItem>)}</TextField>;
    return <TextField size="small" type="number" label="Result" value={value} onChange={set} fullWidth slotProps={{ htmlInput: { step: 'any' } }} />;
  };
  return (
    <>
      {card.perspectiveSetup.map(perspective => {
        const inside = card.objectives.filter(row => row.perspectiveKey === perspective.key);
        if (!inside.length) return null;
        return (
          <Section key={perspective.key} title={perspective.name} detail={`${perspective.weight}% of the scorecard`}>
            <Stack spacing={3} divider={<Divider />}>{inside.map(objective => (
              <Box key={objective._id}>
                <Stack direction="row" justifyContent="space-between" gap={2}><Typography fontWeight={600}>{objective.title}</Typography><Typography variant="body2" color="text.secondary" whiteSpace="nowrap">{objective.weight}%</Typography></Stack>
                {objective.parentTitle && objective.parentTitle !== objective.title && <Typography variant="body2" color="text.secondary">Supports: {objective.parentTitle}</Typography>}
                {objective.description && <Typography variant="body2" mt={0.5} sx={{ whiteSpace: 'pre-wrap' }}>{objective.description}</Typography>}
                <Stack spacing={2} mt={2}>{objective.measures.map(measure => {
                  const id = measure._id as string;
                  const leftOut = left[id] ?? measure.notApplicable?.reason ?? '';
                  const score = scores.get(id);
                  const editable = card.can.record && (measure.unitType !== 'rating' || card.can.rate);
                  return (
                    <Box key={id} sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 1fr) 180px 90px' } }}>
                      <Box><Typography variant="body2" fontWeight={500}>{measure.name}{objective.measures.length > 1 && <Typography component="span" variant="body2" color="text.secondary"> {measure.weight}%</Typography>}</Typography>
                        <Typography variant="caption" color="text.secondary" display="block">{targetText(measure)}</Typography>
                        {measure.updatedAt && <Typography variant="caption" color="text.secondary" display="block">Updated by {measure.updatedBy?.name} on {formatDate(measure.updatedAt)}</Typography>}
                        {card.can.rate && <FormControlLabel sx={{ mt: 0.5 }} control={<Checkbox size="small" checked={id in left ? left[id] !== '' : Boolean(leftOut)} onChange={event => setLeft(current => ({ ...current, [id]: event.target.checked ? 'Does not apply' : '' }))} />} label={<Typography variant="caption">Leave out of the score</Typography>} />}
                        {card.can.rate && Boolean(leftOut) ? <TextField size="small" fullWidth label="Why it is left out" value={leftOut} onChange={event => setLeft(current => ({ ...current, [id]: event.target.value || ' ' }))} sx={{ mt: 1 }} /> : leftOut && <Typography variant="caption" display="block">Left out: {leftOut}</Typography>}
                      </Box>
                      {editable ? input(measure) : <Typography variant="body2" sx={{ textAlign: { sm: 'right' } }}>{measure.actual === null || measure.actual === undefined ? (card.status === 'draft' || leftOut ? '' : 'No result yet') : formatValue(measure, measure.actual)}</Typography>}
                      <Typography variant="body2" color="text.secondary" sx={{ textAlign: { sm: 'right' }, pt: { sm: editable ? 1.25 : 0 } }}>{leftOut.trim() ? 'Left out' : score?.score === null || !score ? '' : `Score ${formatScore(score.score)}`}</Typography>
                    </Box>
                  );
                })}</Stack>
              </Box>))}</Stack>
          </Section>
        );
      })}
      {!card.objectives.length && <Typography color="text.secondary" mb={3}>No objectives yet.</Typography>}
      {card.can.record && <Section title="Save results" detail="Everyone who can open this scorecard sees the note in its history.">
        <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} alignItems={{ sm: 'flex-start' }}><TextField size="small" fullWidth label="Note" value={note} onChange={event => setNote(event.target.value)} /><Button variant="contained" disabled={!changed || busy} onClick={save} sx={{ flexShrink: 0 }}>{busy ? 'Saving…' : 'Save results'}</Button></Stack>
      </Section>}
    </>
  );
}

function CascadeDialog({ card, onClose }: { card: Scorecard; onClose: (changed: boolean) => void }) {
  const [owners, setOwners] = useState<Owner[] | null>(null);
  const [chosen, setChosen] = useState<string[]>(card.objectives.map(row => row._id as string));
  const [targets, setTargets] = useState<Owner[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Awaited<ReturnType<typeof scorecards.cascade>> | null>(null);
  const order: Level[] = ['organization', 'department', 'team', 'individual'];
  useEffect(() => { scorecards.owners().then(rows => setOwners(rows.filter(row => order.indexOf(row.level) > order.indexOf(card.level)))).catch(error => { setOwners([]); setProblems(problemsOf(error)); }); }, [card.level]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setBusy(true); setProblems([]);
    try { setDone(await scorecards.cascade(card.id, { objectiveIds: chosen, targets: targets.map(row => ({ level: row.level, ownerId: row.id })) })); } catch (error) { setProblems(problemsOf(error)); } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={busy ? undefined : () => onClose(Boolean(done))} fullWidth maxWidth="sm">
      <DialogTitle>Pass objectives down</DialogTitle>
      <DialogContent>
        <Problems items={problems} />
        {done ? <Stack spacing={1}>
          <Typography>{done.created.length ? `Created ${done.created.length} ${done.created.length === 1 ? 'draft' : 'drafts'}. Set their targets, then start them.` : 'Nothing was created.'}</Typography>
          {done.created.map(row => <Typography key={row.id} component={Link} href={`/scorecards/${row.id}`} variant="body2" color="primary">{row.name}</Typography>)}
          {done.skipped.map(row => <Typography key={row.name} variant="body2" color="text.secondary">{row.reason}</Typography>)}
        </Stack> : !owners ? <Loading /> : <Stack spacing={3}>
          <DialogContentText>Each person or team gets a draft scorecard with these objectives, linked to this one.</DialogContentText>
          <FormGroup>{card.objectives.map(row => <FormControlLabel key={row._id} label={row.title} control={<Checkbox checked={chosen.includes(row._id as string)} onChange={event => setChosen(event.target.checked ? [...chosen, row._id as string] : chosen.filter(item => item !== row._id))} />} />)}</FormGroup>
          <Autocomplete multiple disableCloseOnSelect options={owners} groupBy={row => LEVELS[row.level]} value={targets} onChange={(_, next) => setTargets(next)} getOptionLabel={row => row.name} getOptionKey={row => `${row.level}:${row.id}`} isOptionEqualToValue={(a, b) => a.id === b.id && a.level === b.level} noOptionsText="No one below this scorecard" renderInput={input => <TextField {...input} label="Who gets them" />} />
        </Stack>}
      </DialogContent>
      <DialogActions>{done ? <Button variant="contained" onClick={() => onClose(true)}>Done</Button> : <><Button disabled={busy} onClick={() => onClose(false)}>Cancel</Button><Button variant="contained" disabled={busy || !chosen.length || !targets.length} onClick={() => void send()}>{busy ? 'Creating…' : 'Create drafts'}</Button></>}</DialogActions>
    </Dialog>
  );
}
