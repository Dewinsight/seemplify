'use client';

import { Box, Button, IconButton, MenuItem, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { Add, DeleteOutline } from '@/components/SeemplifyMuiIcons';
import { evenShares, METHODS, totalOf, UNITS, type Measure, type Method, type Objective, type Perspective, type UnitType } from '@/lib/scorecards';
import { Section, WeightTotal } from './parts';

export const newMeasure = (): Measure => ({ name: '', unitType: 'number', unit: '', direction: 'higher', method: 'linear', baseline: null, target: null, weight: 0 });

export function MeasureFields({ measure, onChange, onRemove, withWeight = true }: { measure: Measure; onChange: (next: Measure) => void; onRemove: () => void; withWeight?: boolean }) {
  const set = (change: Partial<Measure>) => onChange({ ...measure, ...change });
  const counted = !['yes_no', 'rating'].includes(measure.unitType);
  return (
    <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 2, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(6, 1fr)' } }}>
      <TextField size="small" label="Measure" required value={measure.name} onChange={event => set({ name: event.target.value })} sx={{ gridColumn: { sm: 'span 3' } }} />
      <TextField size="small" select label="Counted in" value={measure.unitType} onChange={event => set({ unitType: event.target.value as UnitType })} sx={{ gridColumn: { sm: "span 2" } }}>{Object.entries(UNITS).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField>
      <Stack direction="row" gap={1} alignItems="center" justifyContent="flex-end">
        {withWeight && <TextField size="small" label="Weight %" type="number" value={measure.weight} onChange={event => set({ weight: event.target.value })} slotProps={{ htmlInput: { min: 0, max: 100, step: 'any' } }} />}
        <Tooltip title="Remove measure"><IconButton aria-label={`Remove measure ${measure.name}`} onClick={onRemove}><DeleteOutline /></IconButton></Tooltip>
      </Stack>
      {counted && <>
        <TextField size="small" select label="Better when" value={measure.direction} onChange={event => set({ direction: event.target.value as Measure['direction'] })} sx={{ gridColumn: { sm: 'span 1' } }}><MenuItem value="higher">Higher</MenuItem><MenuItem value="lower">Lower</MenuItem></TextField>
        <TextField size="small" label="Starting point" type="number" value={measure.baseline ?? ''} onChange={event => set({ baseline: event.target.value })} slotProps={{ htmlInput: { step: 'any' } }} />
        <TextField size="small" label="Target" type="number" value={measure.target ?? ''} onChange={event => set({ target: event.target.value })} slotProps={{ htmlInput: { step: 'any' } }} />
        {measure.unitType !== 'percent' ? <TextField size="small" label={measure.unitType === 'currency' ? 'Currency' : 'Unit'} placeholder={measure.unitType === 'currency' ? 'NGN' : 'days'} value={measure.unit || ''} onChange={event => set({ unit: event.target.value })} /> : null}
        <TextField size="small" select label="Scored by" value={measure.method === 'rating' ? 'linear' : measure.method} onChange={event => set({ method: event.target.value as Method })} sx={{ gridColumn: { sm: measure.unitType === 'percent' ? 'span 3' : 'span 2' } }}>{Object.entries(METHODS).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField>
      </>}
    </Box>
  );
}

export default function StructureEditor({ perspectives, objectives, weightsEditable, onPerspectives, onObjectives }: {
  perspectives: Perspective[]; objectives: Objective[]; weightsEditable: boolean; onPerspectives: (next: Perspective[]) => void; onObjectives: (next: Objective[]) => void;
}) {
  const change = (index: number, next: Partial<Objective>) => onObjectives(objectives.map((row, at) => (at === index ? { ...row, ...next } : row)));
  return (
    <>
      <Section title="What each perspective is worth" detail={weightsEditable ? 'Set a perspective to 0 if it does not apply here.' : 'HR sets these in the template.'}>
        <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)' }, mb: 2 }}>
          {perspectives.map((row, index) => <TextField key={row.key} size="small" type="number" label={`${row.name} %`} disabled={!weightsEditable} value={row.weight} onChange={event => onPerspectives(perspectives.map((item, at) => (at === index ? { ...item, weight: event.target.value as unknown as number } : item)))} slotProps={{ htmlInput: { min: 0, max: 100, step: 'any' } }} />)}
        </Box>
        <WeightTotal total={totalOf(perspectives)} what="Perspectives" />
      </Section>
      {perspectives.map(perspective => {
        const inside = objectives.map((row, index) => ({ row, index })).filter(({ row }) => row.perspectiveKey === perspective.key);
        const share = () => { const shares = evenShares(inside.length); onObjectives(objectives.map((row, index) => { const at = inside.findIndex(item => item.index === index); return at < 0 ? row : { ...row, weight: shares[at] }; })); };
        return (
          <Section key={perspective.key} title={perspective.name} detail={perspective.description} action={inside.length > 1 && <Button size="small" onClick={share}>Share weights evenly</Button>}>
            <Stack spacing={2}>
              {inside.map(({ row, index }) => (
                <Paper key={row._id || index} variant="outlined" sx={{ p: 2 }}>
                  <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} mb={2}>
                    <TextField size="small" fullWidth required label="Objective" value={row.title} onChange={event => change(index, { title: event.target.value })} helperText={row.parentTitle ? `Supports: ${row.parentTitle}` : undefined} />
                    <Stack direction="row" gap={1} alignItems="flex-start">
                      <TextField size="small" label="Weight %" type="number" sx={{ width: 110 }} value={row.weight} onChange={event => change(index, { weight: event.target.value })} slotProps={{ htmlInput: { min: 0, max: 100, step: 'any' } }} />
                      <Tooltip title="Remove objective"><IconButton aria-label={`Remove objective ${row.title}`} onClick={() => onObjectives(objectives.filter((_, at) => at !== index))}><DeleteOutline /></IconButton></Tooltip>
                    </Stack>
                  </Stack>
                  <TextField size="small" fullWidth multiline label="Details" value={row.description || ''} onChange={event => change(index, { description: event.target.value })} sx={{ mb: 2 }} />
                  <Stack spacing={2}>{row.measures.map((measure, at) => <MeasureFields key={measure._id || at} measure={measure} onChange={next => change(index, { measures: row.measures.map((item, place) => (place === at ? next : item)) })} onRemove={() => change(index, { measures: row.measures.filter((_, place) => place !== at) })} />)}</Stack>
                  <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1} mt={2}>
                    <Button size="small" startIcon={<Add />} onClick={() => change(index, { measures: [...row.measures, { ...newMeasure(), weight: row.measures.length ? 0 : 100 }] })}>Add a measure</Button>
                    {row.measures.length > 0 && <WeightTotal total={totalOf(row.measures)} what="Measures" />}
                  </Stack>
                </Paper>
              ))}
              {!inside.length && <Typography variant="body2" color="text.secondary">No objectives here yet.</Typography>}
              <Stack direction="row" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
                <Button startIcon={<Add />} onClick={() => onObjectives([...objectives, { perspectiveKey: perspective.key, title: '', weight: inside.length ? 0 : 100, measures: [{ ...newMeasure(), weight: 100 }] }])}>Add an objective</Button>
                {inside.length > 0 && <WeightTotal total={totalOf(inside.map(item => item.row))} what="Objectives" />}
              </Stack>
            </Stack>
          </Section>
        );
      })}
    </>
  );
}
