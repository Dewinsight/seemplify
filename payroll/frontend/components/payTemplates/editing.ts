import type { FieldError } from '@/lib/payTemplates';
import { Draft, DraftComponent, DraftInput, newKey } from './draft';

/**
 * Pure editing helpers for the pay template editor. An amount HR types for
 * each person needs two things: an input that holds it and a pay line that
 * reads it. These helpers keep the pair together so HR never has to know that.
 */

type Rows = Pick<Draft, 'inputs' | 'components'>;

const isAmount = (input: DraftInput) => input.type === 'money' || input.type === 'number';
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Lunch allowance" -> "lunch_allowance", a code the formula engine accepts. */
export function toCode(name: string): string {
  const code = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[a-z]/.test(code) ? code : code ? `line_${code}` : '';
}

function uniqueCode(name: string, rows: Rows): string {
  const taken = new Set([...rows.inputs.map((input) => input.key), ...rows.components.map((component) => component.code)]);
  const base = toCode(name) || 'pay_line';
  let code = base;
  for (let suffix = 2; taken.has(code); suffix += 1) code = `${base}_${suffix}`;
  return code;
}

/** True when a formula uses `code` as a name of its own (not `ytd.code`). */
export function mentions(formula: string | undefined, code: string): boolean {
  return Boolean(formula && code) && new RegExp(`(^|[^\\w.])${escapeRegExp(code)}(?![\\w.])`).test(formula as string);
}

function mentionsAnywhere(formula: string | undefined, code: string): boolean {
  return mentions(formula, code) || Boolean(formula && new RegExp(`\\bytd\\.${escapeRegExp(code)}(?!\\w)`).test(formula));
}

const formulasOf = (component: DraftComponent) => (component.kind === 'tax'
  ? [component.tax?.taxableFormula, component.tax?.exemptWhenFormula]
  : [component.formula]);

/**
 * Input fields follow the order of the pay lines that share their code. Inputs
 * with no pay line of their own (tax ID, rent, state) keep their places.
 */
export function orderInputsByLines<T extends { key: string }>(inputs: T[], components: Array<{ code: string }>): T[] {
  const position = new Map(components.map((component, index) => [component.code, index]));
  const paired = inputs.filter((input) => position.has(input.key))
    .sort((left, right) => (position.get(left.key) as number) - (position.get(right.key) as number));
  let next = 0;
  return inputs.map((input) => (position.has(input.key) ? paired[next++] : input));
}

/** New earnings go before "Other allowance" when there is one, else after the last earning. */
function insertAt(components: DraftComponent[], kind: 'earning' | 'deduction'): number {
  if (kind === 'earning') {
    const other = components.findIndex((component) => component.kind === 'earning' && component.code === 'other_allowance');
    if (other >= 0) return other;
  }
  for (let index = components.length - 1; index >= 0; index -= 1) {
    if (components[index].kind === kind) return index + 1;
  }
  return kind === 'earning' ? 0 : components.length;
}

function withInput(inputs: DraftInput[], input: DraftInput, components: DraftComponent[]): DraftInput[] {
  // Put it beside the other amounts, not after tax ID and pension numbers.
  const codes = new Set(components.map((component) => component.code));
  let last = -1;
  inputs.forEach((item, index) => { if (codes.has(item.key)) last = index; });
  const next = [...inputs];
  next.splice(last + 1, 0, input);
  return orderInputsByLines(next, components);
}

type RoundingUnit = 0.01 | 1;
export type NewAmount = { name: string; kind: 'earning' | 'deduction'; scope: 'employee' | 'run'; taxable: boolean; unit?: RoundingUnit };

/** Adds the input and its pay line together, so the amount counts straight away. */
export function addAmount(rows: Rows, amount: NewAmount): Rows & { code: string } {
  const name = amount.name.trim();
  const code = uniqueCode(name, rows);
  const line: DraftComponent = {
    _key: newKey('cmp'), code, name, kind: amount.kind, formula: code,
    ...(amount.kind === 'earning' ? { taxable: amount.taxable } : {}),
    showOnPayslip: true, rounding: { unit: amount.unit ?? 0.01, mode: 'half_up' }, active: true,
  };
  const components = [...rows.components];
  components.splice(insertAt(components, amount.kind), 0, line);
  const input: DraftInput = { _key: newKey('in'), key: code, label: name, type: 'money', scope: amount.scope, required: false, sensitive: false };
  return { code, components, inputs: withInput(rows.inputs, input, components) };
}

/** What tax is charged on, when it is simply pay less some lines. */
export type SimpleTaxable = { base: 'gross' | 'gross_taxable'; less: string[] };

/** Reads `gross - pension_ee - nhf`; null for anything HR wrote by hand that is more than that. */
export function parseTaxable(formula: string): SimpleTaxable | null {
  const parts = formula.split('-').map((part) => part.trim());
  if (parts[0] !== 'gross' && parts[0] !== 'gross_taxable') return null;
  const less = parts.slice(1);
  return less.every((part) => /^[A-Za-z_]\w*$/.test(part)) ? { base: parts[0], less } : null;
}

export const taxableFormula = ({ base, less }: SimpleTaxable) => [base, ...less].join(' - ');

export type NewContribution = {
  name: string;
  /** Who pays it: taken from pay, or paid by the company on top. */
  paidBy: 'employee' | 'employer';
  percent: number;
  /** `gross`, `gross_taxable` or the code of one earning. */
  of: string;
  /** Only this much pay counts, per pay period. */
  ceiling: number | null;
  beforeTax: boolean;
  payee: string;
  unit?: RoundingUnit;
};

const plainNumber = (value: number) => value.toFixed(8).replace(/\.?0+$/, '');

/** "6% of total pay, up to 100,000", as a line, taken off before tax when asked. */
export function addContribution(rows: Rows, item: NewContribution): Rows & { code: string } {
  const name = item.name.trim();
  const code = uniqueCode(name, rows);
  const kind = item.paidBy === 'employee' ? 'deduction' : 'employer_cost';
  const counted = item.ceiling === null ? item.of : `min(${item.of}, ${plainNumber(item.ceiling)})`;
  const line: DraftComponent = {
    _key: newKey('cmp'), code, name, kind, formula: `${counted} * ${plainNumber(item.percent / 100)}`,
    showOnPayslip: item.paidBy === 'employee', rounding: { unit: item.unit ?? 0.01, mode: 'half_up' }, active: true,
    ...(item.payee.trim() ? { remittance: { payee: 'fixed' as const, value: item.payee.trim() } } : {}),
  };
  const components = rows.components.map((component) => (item.paidBy === 'employee' && item.beforeTax && component.kind === 'tax' && component.tax
    ? { ...component, tax: { ...component.tax, taxableFormula: `${component.tax.taxableFormula} - ${code}` } }
    : component));
  // Before the tax line, so the payslip reads in the order it is worked out.
  const firstTax = components.findIndex((component) => component.kind === 'tax');
  components.splice(item.paidBy === 'employee' && firstTax >= 0 ? firstTax : components.length, 0, line);
  return { code, components, inputs: rows.inputs };
}

/**
 * A line meant to be "whatever HR enters", but with nowhere to enter it: its
 * formula is its own code (or its name typed out) and no such input exists.
 */
export function needsAmountInput(component: DraftComponent, inputs: DraftInput[]): boolean {
  if (component.kind === 'tax' || !component.code) return false;
  const formula = (component.formula || '').trim();
  const hasInput = inputs.some((input) => input.key === component.code);
  if (formula === component.code) return !hasInput;
  return /^[A-Za-z][\w ]*$/.test(formula) && [component.code, toCode(component.name)].includes(toCode(formula))
    && !inputs.some((input) => input.key === formula);
}

/** Makes such a line read an amount HR enters for each employee. */
export function giveLineAnInput(rows: Rows, lineKey: string): Rows {
  const line = rows.components.find((component) => component._key === lineKey);
  if (!line) return rows;
  const components = rows.components.map((component) => (component._key === lineKey ? { ...component, formula: component.code } : component));
  if (rows.inputs.some((input) => input.key === line.code)) return { components, inputs: rows.inputs };
  const input: DraftInput = { _key: newKey('in'), key: line.code, label: line.name || line.code, type: 'money', scope: 'employee', required: false, sensitive: false };
  return { components, inputs: withInput(rows.inputs, input, components) };
}

/** Amounts HR can enter that no pay line uses, so they never reach anyone's pay. */
export function unusedAmounts(rows: Rows): DraftInput[] {
  return rows.inputs.filter((input) => isAmount(input)
    && !rows.components.some((component) => formulasOf(component).some((formula) => mentions(formula, input.key))));
}

/** Adds the missing earning for an amount that already has an input. */
export function payUnusedAmount(rows: Rows, inputKey: string): Rows {
  const input = rows.inputs.find((item) => item._key === inputKey);
  if (!input || rows.components.some((component) => component.code === input.key)) return rows;
  const line: DraftComponent = {
    _key: newKey('cmp'), code: input.key, name: input.label || input.key, kind: 'earning', formula: input.key,
    taxable: true, showOnPayslip: true, rounding: { unit: 0.01, mode: 'half_up' }, active: true,
  };
  const components = [...rows.components];
  components.splice(insertAt(components, 'earning'), 0, line);
  return { components, inputs: orderInputsByLines(rows.inputs, components) };
}

/** Other lines whose formulas would break if this line went. */
export function linesUsing(rows: Rows, code: string): DraftComponent[] {
  return rows.components.filter((component) => component.code !== code
    && formulasOf(component).some((formula) => mentionsAnywhere(formula, code)));
}

/** Takes a name out of a formula: `gross - pension_ee - nhf` -> `gross - pension_ee`. Anywhere else it counts as 0. */
export function withoutName(formula: string, code: string): string {
  const name = escapeRegExp(code);
  return formula
    .replace(new RegExp(`([\\w)])\\s*[+-]\\s*(?:ytd\\.)?${name}(?![\\w.])(?!\\s*[*/%(])`, 'g'), '$1')
    .replace(new RegExp(`\\bytd\\.${name}(?!\\w)`, 'g'), '0')
    .replace(new RegExp(`(^|[^\\w.])${name}(?![\\w.])`, 'g'), (_match, before: string) => `${before}0`)
    .trim();
}

/** Removes a line and takes it out of every formula that used it. */
export function removeLine(rows: Rows, lineKey: string): Rows {
  const line = rows.components.find((component) => component._key === lineKey);
  if (!line) return rows;
  const clean = (formula?: string) => (mentionsAnywhere(formula, line.code) ? withoutName(formula as string, line.code) : formula);
  return {
    inputs: rows.inputs,
    components: rows.components.filter((component) => component._key !== lineKey).map((component) => (component.kind === 'tax' && component.tax
      ? { ...component, tax: { ...component.tax, taxableFormula: clean(component.tax.taxableFormula) || '', exemptWhenFormula: clean(component.tax.exemptWhenFormula) } }
      : { ...component, formula: clean(component.formula) })),
  };
}

/** The engine's messages, said the way HR would say them. Unknown ones pass through. */
export function plainMessage(error: FieldError, components: Array<{ code: string; name: string }>): string {
  const name = components.find((component) => component.code === error.component)?.name || error.component;
  if (!name) return error.message;
  if (error.code === 'CYCLE' && /references itself/.test(error.message)) {
    return `“${name}” has no amount to use yet. Choose “Let HR enter this amount” on that pay line, or type a formula.`;
  }
  if (error.code === 'PARSE_ERROR') {
    return `The formula for “${name}” can’t be read. Use codes with underscores, such as other_allowance, not names with spaces.`;
  }
  if (error.code === 'UNKNOWN_IDENTIFIER') {
    const unknown = /unknown name "([^"]+)"/.exec(error.message)?.[1];
    return `The formula for “${name}” uses “${unknown || 'a code'}”, but no pay line or input has that code.`;
  }
  return error.message;
}
