import api from '@/lib/api';

/**
 * Pay Templates API client (SS-16 phase 2).
 * Money in preview results arrives as `amountMinor` (integer kobo) and `amount`
 * (exact decimal string). Never do arithmetic on it in the browser.
 */

export type InputType = 'money' | 'number' | 'text' | 'select' | 'date';
export type InputScope = 'employee' | 'run';
export type ComponentKind = 'earning' | 'deduction' | 'tax' | 'employer_cost' | 'info';
export type TaxMethod = 'annualized' | 'cumulative';

export type SelectOption = { value: string; label?: string };

export type InputDef = {
  key: string;
  label?: string;
  type: InputType;
  scope: InputScope;
  required?: boolean;
  options?: SelectOption[];
  defaultValue?: string | number | null;
  sensitive?: boolean;
};

export type TaxBand = {
  upTo: number | null;
  rate: number;
  /** Editor only: the limit as typed while it is not a number. Never sent to the API. */
  draftText?: string;
};

export type TaxConfig = {
  taxableFormula: string;
  bands: TaxBand[];
  method: TaxMethod;
  exemptWhenFormula?: string;
  allowRefund?: boolean;
};

export type Remittance = {
  payee: 'fixed' | 'employee_input';
  value: string;
  employeeIdInput?: string;
};

export type ComponentDef = {
  code: string;
  name: string;
  kind: ComponentKind;
  formula?: string;
  tax?: TaxConfig;
  taxable?: boolean;
  showOnPayslip?: boolean;
  rounding?: { unit: 0.01 | 1; mode: 'half_up' };
  remittance?: Remittance;
  sortOrder?: number;
  active?: boolean;
};

export type PayFrequency = 'monthly' | 'bi-weekly' | 'weekly';
/** `startDay` is left out when the tax year starts on the 1st. */
export type TaxYear = { startMonth: number; startDay?: number };
export type TemplateCompany = { id: string; name: string; countryCode: string };

export const FREQUENCY_LABELS: Record<PayFrequency, string> = { monthly: 'Every month', 'bi-weekly': 'Every two weeks', weekly: 'Every week' };
export const PERIODS_PER_YEAR: Record<PayFrequency, number> = { monthly: 12, 'bi-weekly': 26, weekly: 52 };
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export type PayTemplate = {
  id: string;
  employerEntityId: string | null;
  company: TemplateCompany | null;
  name: string;
  countryCode: string | null;
  currency: string;
  payFrequency: PayFrequency;
  taxYear: TaxYear;
  rulesCheckedAt: string | null;
  /** A new tax year started since the rules were last saved or confirmed. Only a reminder. */
  rulesCheckDue: boolean;
  status: 'active' | 'archived';
  version: number;
  contentHash: string;
  inputs: InputDef[];
  components: ComponentDef[];
  employeesAssigned: number;
  updatedAt: string | null;
};

export type PayTemplateSummary = Pick<PayTemplate, 'id' | 'name' | 'employerEntityId' | 'company' | 'countryCode' | 'currency' | 'payFrequency' | 'rulesCheckDue' | 'status' | 'version' | 'employeesAssigned' | 'updatedAt'> & {
  componentCount: number;
};

export type Company = {
  id: string;
  name: string;
  countryCode: string;
  currency: string;
  status: 'active' | 'inactive';
  templates: number;
  employees: number;
  canChangeCountry: boolean;
};
export type CompanyInput = { name: string; countryCode: string; currency: string };
export type CompanyOptions = {
  countries: Array<{ code: string; name: string; currency: string | null }>;
  currencies: Array<{ code: string; name: string }>;
};
export type TemplateVersion = {
  version: number;
  createdByName: string | null;
  createdAt: string | null;
  changes: string[];
  current: boolean;
};

export type FieldError = {
  path: string;
  message: string;
  code: string;
  component?: string;
  input?: string;
  field?: string;
};

export type PreviewLine = {
  code: string;
  name: string;
  kind: ComponentKind;
  amountMinor: number;
  amount: string;
  baseMinor: number | null;
  base: string | null;
  formula: string | null;
  taxable?: boolean;
  showOnPayslip?: boolean;
  refundOf?: string;
  remittancePayee: string | null;
  remittanceEmployeeId: string | null;
  trace: Record<string, unknown> | null;
  warnings: FieldError[];
};

export type PreviewTotals = {
  currency: string | null;
  period: { year: number; month: number; index: number; taxYear: number };
  gross: string;
  grossTaxable: string;
  refunds: string;
  deductions: string;
  tax: string;
  net: string;
  employerContributions: string;
  employerCost: string;
  minor: Record<string, number>;
};

export type PreviewResult = {
  source: 'saved' | 'unsaved';
  valid: boolean;
  lines: PreviewLine[];
  totals: PreviewTotals | null;
  warnings: FieldError[];
  errors: FieldError[];
};

export type DeletePlan = {
  id: string;
  action: 'delete' | 'archive' | 'blocked';
  assignedCount: number;
  alreadyArchived?: boolean;
};

export type EditablePayTemplate = Pick<PayTemplate, 'name' | 'employerEntityId' | 'countryCode' | 'currency' | 'payFrequency' | 'taxYear' | 'inputs' | 'components'>;

/** Error body from the API, normalised for the UI. */
export type PayTemplateApiError = {
  status: number;
  code: string;
  message: string;
  fieldErrors: FieldError[];
  assignedCount?: number;
  currentVersion?: number;
};

/**
 * Writes give up after this long. The API answers a write within about 10
 * seconds even when the database stops answering (a 503, never a late
 * commit), so this only fires when the API itself cannot be reached.
 */
const WRITE_TIMEOUT_MS = 20000;
const TIMED_OUT_MESSAGE = 'The server did not answer in time, so we could not confirm the change. Reload to check, then try again.';

export function toApiError(error: unknown, fallback: string): PayTemplateApiError {
  const response = (error as { response?: { status?: number; data?: Record<string, unknown> } })?.response;
  const data = response?.data || {};
  const timedOut = !response && (error as { code?: string })?.code === 'ECONNABORTED';
  return {
    status: response?.status || 0,
    code: String(data.code || (timedOut ? 'TIMED_OUT' : 'NETWORK_ERROR')),
    message: String(data.error || (timedOut ? TIMED_OUT_MESSAGE : (error as Error)?.message) || fallback),
    fieldErrors: Array.isArray(data.fieldErrors) ? (data.fieldErrors as FieldError[]) : [],
    assignedCount: typeof data.assignedCount === 'number' ? data.assignedCount : undefined,
    currentVersion: typeof data.currentVersion === 'number' ? data.currentVersion : undefined,
  };
}

const BASE = '/payroll/pay-templates';

export async function listPayTemplates(includeArchived = false) {
  const response = await api.get(BASE, { params: includeArchived ? { includeArchived: 'true' } : undefined });
  return (response.data?.templates || []) as PayTemplateSummary[];
}

export async function listCompanies() {
  const response = await api.get(`${BASE}/companies`);
  return (response.data?.companies || []) as Company[];
}

/** Every country and currency, from the server, so no list is kept here. */
export async function getCompanyOptions() {
  const response = await api.get(`${BASE}/company-options`);
  return response.data as CompanyOptions;
}

export async function saveCompany(id: string | null, body: Partial<CompanyInput> & { status?: 'active' | 'inactive' }) {
  const response = id
    ? await api.put(`${BASE}/companies/${encodeURIComponent(id)}`, body, { timeout: WRITE_TIMEOUT_MS })
    : await api.post(`${BASE}/companies`, body, { timeout: WRITE_TIMEOUT_MS });
  return response.data.company as Company;
}

export async function listTemplateVersions(id: string) {
  const response = await api.get(`${BASE}/${encodeURIComponent(id)}/versions`);
  return (response.data?.versions || []) as TemplateVersion[];
}

export async function markRulesChecked(id: string) {
  await api.post(`${BASE}/${encodeURIComponent(id)}/rules-checked`, {}, { timeout: WRITE_TIMEOUT_MS });
}

export async function getPayTemplate(id: string) {
  const response = await api.get(`${BASE}/${encodeURIComponent(id)}`);
  return response.data.template as PayTemplate;
}

export type NewTemplateSettings = { name?: string; employerEntityId?: string | null; payFrequency?: PayFrequency; taxYear?: TaxYear };

export async function createPayTemplate(body: NewTemplateSettings & { starter?: string; currency?: string }) {
  const response = await api.post(BASE, body, { timeout: WRITE_TIMEOUT_MS });
  return response.data.template as PayTemplate;
}

export async function updatePayTemplate(id: string, expectedVersion: number, content: EditablePayTemplate) {
  const response = await api.put(`${BASE}/${encodeURIComponent(id)}`, { ...content, expectedVersion }, { timeout: WRITE_TIMEOUT_MS });
  return response.data as { template: PayTemplate; changed: boolean };
}

export async function clonePayTemplate(id: string, settings: NewTemplateSettings = {}) {
  const response = await api.post(`${BASE}/${encodeURIComponent(id)}/clone`, settings, { timeout: WRITE_TIMEOUT_MS });
  return response.data.template as PayTemplate;
}

export async function checkPayTemplateDelete(id: string) {
  const response = await api.get(`${BASE}/${encodeURIComponent(id)}/delete-check`);
  return response.data as DeletePlan;
}

export async function deletePayTemplate(id: string) {
  const response = await api.delete(`${BASE}/${encodeURIComponent(id)}`, { timeout: WRITE_TIMEOUT_MS });
  return response.data as { action: 'deleted' | 'archived'; id: string };
}

export async function previewPayTemplate(
  id: string,
  body: { template?: EditablePayTemplate; inputs: Record<string, string>; runInputs?: Record<string, string>; period?: { year: number; month: number } | { paymentDate: string } },
  signal?: AbortSignal,
) {
  const response = await api.post(`${BASE}/${encodeURIComponent(id)}/preview`, body, { signal });
  return response.data as PreviewResult;
}

/** Fixture A from the build spec (synthetic employee). */
export const SAMPLE_EMPLOYEE_INPUTS: Readonly<Record<string, string>> = Object.freeze({
  basic: '500000.00',
  housing: '300000.00',
  transport: '200000.00',
  annual_rent: '1200000.00',
  state_of_residence: 'LA',
  tax_id: 'SAMPLE-TIN-0001',
  pfa: 'Sample PFA',
  rsa_pin: 'PEN000000000001',
});

export const KIND_LABELS: Record<ComponentKind, string> = {
  earning: 'Earning',
  deduction: 'Deduction',
  tax: 'Tax',
  employer_cost: 'Employer cost',
  info: 'Info only',
};

/** RWF, XAF, JPY: money with no cents, so pay is rounded to whole units. */
export function hasNoMinorUnit(currency: string): boolean {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits === 0;
  } catch {
    return false;
  }
}

/** "Rwanda" for "RW". */
export function countryName(code: string | null | undefined): string {
  if (!code) return '';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code; } catch { return code; }
}

/** Monthly pay with a tax year from the 1st goes by month; anything else goes by payment date. */
export const paidByMonth = (template: { payFrequency?: PayFrequency; taxYear?: TaxYear }) => (
  (template.payFrequency || 'monthly') === 'monthly' && (template.taxYear?.startDay || 1) === 1);

/** Format an exact decimal string for display, without float math on the value. */
export function formatMoneyString(amount: string | null | undefined, currency?: string | null) {
  if (amount === null || amount === undefined || amount === '') return '—';
  const negative = amount.startsWith('-');
  const [whole, fraction = '00'] = (negative ? amount.slice(1) : amount).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = `${negative ? '−' : ''}${grouped}.${fraction.padEnd(2, '0').slice(0, 2)}`;
  return currency ? `${currency} ${text}` : text;
}

