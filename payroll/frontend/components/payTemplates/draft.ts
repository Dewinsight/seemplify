import type { ComponentDef, EditablePayTemplate, FieldError, InputDef, PayTemplate } from '@/lib/payTemplates';

/**
 * Editor-only shapes. Each row carries a client `_key` so React keeps a row's
 * DOM (and focus) when HR renames its code or reorders it. `_key` is stripped
 * before anything is sent to the API.
 */
export type DraftInput = InputDef & { _key: string };
export type DraftComponent = ComponentDef & { _key: string };
export type Draft = Omit<EditablePayTemplate, 'inputs' | 'components'> & {
  inputs: DraftInput[];
  components: DraftComponent[];
};

let counter = 0;
export function newKey(prefix: string) {
  counter += 1;
  return `${prefix}-${counter}-${Math.random().toString(36).slice(2, 7)}`;
}

export function draftFromTemplate(template: PayTemplate): Draft {
  return {
    name: template.name,
    employerEntityId: template.employerEntityId,
    countryCode: template.countryCode,
    currency: template.currency,
    payFrequency: template.payFrequency,
    taxYear: template.taxYear,
    inputs: template.inputs.map((input) => ({ ...input, _key: newKey('in') })),
    components: template.components.map((component) => ({ ...component, _key: newKey('cmp') })),
  };
}

export function draftToPayload(draft: Draft): EditablePayTemplate {
  return {
    name: draft.name,
    employerEntityId: draft.employerEntityId,
    countryCode: draft.countryCode,
    currency: draft.currency,
    payFrequency: draft.payFrequency,
    taxYear: draft.taxYear,
    inputs: draft.inputs.map(({ _key, ...input }) => input),
    components: draft.components.map(({ _key, ...component }, index) => ({
      ...component,
      ...(component.tax ? { tax: { ...component.tax, bands: component.tax.bands.map(({ draftText: _text, ...band }) => band) } } : {}),
      sortOrder: (index + 1) * 10,
    })),
  };
}

/** A band limit as typed: blank (no limit), or digits with optional commas and decimals. */
export function parseBandLimit(raw: string): { ok: true; value: number | null } | { ok: false } {
  const cleaned = raw.replace(/[,\s]/g, '');
  if (cleaned === '') return { ok: true, value: null };
  if (!/^\d+\.?\d*$/.test(cleaned)) return { ok: false };
  return { ok: true, value: Number(cleaned) };
}

/**
 * A band limit typed but not a number yet. The payload keeps the last valid
 * limit, so this counts as an unsaved change on its own (code review nit):
 * otherwise the leave guard would let HR go without asking.
 */
export function hasInvalidBandText(draft: Draft): boolean {
  return draft.components.some((component) => (component.tax?.bands || [])
    .some((band) => band.draftText !== undefined && !parseBandLimit(band.draftText).ok));
}

export const BAND_LIMIT_MESSAGE = 'Enter a number, or leave it blank for no limit.';
export const NAME_REQUIRED_MESSAGE = 'Enter a name for this template.';

/**
 * Problems the browser can see before saving, phrased like the server's
 * field errors so the same summary and inline messages show them.
 */
export function clientProblems(draft: Draft): FieldError[] {
  const problems: FieldError[] = [];
  if (!draft.name.trim()) problems.push({ path: 'name', field: 'name', code: 'REQUIRED', message: NAME_REQUIRED_MESSAGE });
  for (const component of draft.components) {
    (component.tax?.bands || []).forEach((band, index) => {
      if (band.draftText !== undefined && !parseBandLimit(band.draftText).ok) {
        problems.push({
          path: `components.${component.code}`, component: component.code, code: 'INVALID_BAND_LIMIT',
          message: `Tax band ${index + 1}: ${BAND_LIMIT_MESSAGE.charAt(0).toLowerCase()}${BAND_LIMIT_MESSAGE.slice(1)}`,
        });
      }
    });
  }
  for (const input of draft.inputs) {
    if (input.type !== 'select') continue;
    const options = input.options || [];
    const values = options.map((option) => option.value.trim());
    if (options.length === 0) {
      problems.push({ path: `inputs.${input.key}`, input: input.key, code: 'INVALID_INPUT_OPTIONS', message: 'Add at least one choice.' });
    } else if (values.some((value) => !value)) {
      problems.push({ path: `inputs.${input.key}`, input: input.key, code: 'INVALID_INPUT_OPTIONS', message: 'Give every choice a value.' });
    } else if (new Set(values).size !== values.length) {
      problems.push({ path: `inputs.${input.key}`, input: input.key, code: 'INVALID_INPUT_OPTIONS', message: 'Each choice needs a different value.' });
    }
  }
  return problems;
}

/** Errors grouped by component code / input key, plus everything else. */
export type GroupedErrors = {
  byComponent: Map<string, FieldError[]>;
  byInput: Map<string, FieldError[]>;
  general: FieldError[];
};

export function groupErrors(errors: FieldError[]): GroupedErrors {
  const grouped: GroupedErrors = { byComponent: new Map(), byInput: new Map(), general: [] };
  for (const error of errors) {
    if (error.component) {
      grouped.byComponent.set(error.component, [...(grouped.byComponent.get(error.component) || []), error]);
    } else if (error.input) {
      grouped.byInput.set(error.input, [...(grouped.byInput.get(error.input) || []), error]);
    } else {
      grouped.general.push(error);
    }
  }
  return grouped;
}

export const fieldClass = 'pt-field w-full rounded-md border border-zinc-500 bg-zinc-950 px-2.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-400 focus-visible:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60 aria-[invalid=true]:border-red-400';
export const monoFieldClass = `${fieldClass} font-mono`;
/**
 * After a row is removed, keep keyboard focus nearby instead of letting it fall
 * to the page body (WCAG 2.4.3): focus the first of these ids that is on the
 * page and enabled. Callers pass the next row's control, then the previous
 * row's, then the section's Add button. Call after the removal has rendered.
 */
export function focusFirstOf(ids: Array<string | null | undefined>) {
  for (const id of ids) {
    const node = id ? document.getElementById(id) : null;
    if (node && !(node as HTMLButtonElement).disabled) {
      node.focus();
      return;
    }
  }
}

export const iconButtonClass = 'inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-500 text-zinc-300 hover:border-zinc-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-40';
