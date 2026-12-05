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
    countryCode: draft.countryCode,
    currency: draft.currency,
    payFrequency: draft.payFrequency,
    taxYear: draft.taxYear,
    inputs: draft.inputs.map(({ _key, ...input }) => input),
    components: draft.components.map(({ _key, ...component }, index) => ({ ...component, sortOrder: (index + 1) * 10 })),
  };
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

export const fieldClass = 'w-full rounded-md border border-zinc-500 bg-zinc-950 px-2.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-400 focus-visible:border-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60 aria-[invalid=true]:border-red-400';
export const monoFieldClass = `${fieldClass} font-mono`;
export const iconButtonClass = 'inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-500 text-zinc-300 hover:border-zinc-300 hover:text-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-40';
