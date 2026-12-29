import api from '@/lib/api';
import type { Period } from '@/lib/periods';

export type Level = 'organization' | 'department' | 'team' | 'individual';
export type UnitType = 'number' | 'percent' | 'currency' | 'yes_no' | 'rating';
export type Method = 'linear' | 'target' | 'bands' | 'rating';
export type Status = 'draft' | 'active' | 'finalised';

export interface Perspective { key: string; name: string; description?: string; weight: number }
export interface Measure {
  _id?: string; name: string; description?: string; unitType: UnitType; unit?: string; direction: 'higher' | 'lower'; method: Method;
  baseline: number | string | null; target: number | string | null; weight: number | string; actual?: number | null;
  notApplicable?: { reason?: string }; updatedAt?: string; updatedBy?: { name?: string };
}
export interface Objective { _id?: string; perspectiveKey: string; title: string; description?: string; weight: number | string; parentTitle?: string; measures: Measure[] }
export interface Scoring { cap: number; scale: { min: number; max: number }; bands: Array<{ from: number; score: number }>; grades: Array<{ from: number; label: string }> }
export interface PerspectiveScore { key: string; name: string; weight: number; score: number | null; coverage: number }
export interface Summary {
  id: string; level: Level; ownerId: string; owner: { name: string; jobTitle?: string; departmentName?: string; teamName?: string };
  period: { id: string; name: string; startDate: string; endDate: string }; status: Status; score: number | null; coverage: number; grade: string | null;
  perspectives: PerspectiveScore[]; templateName?: string; updatedAt: string;
}
export interface Scorecard extends Summary {
  scoring: Scoring; weightsEditable: boolean; feedsAppraisal: boolean; revision: number; perspectiveSetup: Perspective[]; objectives: Objective[]; problems: string[];
  finalised: { by?: { name?: string }; at: string; comment?: string } | null;
  result: { objectives: Array<{ id: string; score: number | null; measures: Array<{ id: string; score: number | null; state: string }> }> };
  parent: Summary | null; children: Array<Summary & { supports: Array<{ objectiveId: string; title: string }> }>;
  can: Record<'edit' | 'activate' | 'remove' | 'finalise' | 'reopen' | 'cascade' | 'record' | 'rate', boolean>;
}
export interface Template {
  _id?: string; name: string; description?: string; status?: 'active' | 'archived'; isDefault?: boolean; version?: number; perspectives: Perspective[];
  weightsEditable: boolean; feedsAppraisal: boolean; scoring: Scoring; starters: Array<{ perspectiveKey: string; title: string; measures: Measure[] }>;
}
export interface Setup { can: Record<'viewOwn' | 'viewTeam' | 'viewAll' | 'create' | 'manageTemplates', boolean>; periods: Period[] }
export interface Owner { level: Level; id: string; name: string; jobTitle?: string; teamName?: string }
export interface Parent { id: string; level: Level; name: string; perspectives: Array<{ key: string; name: string }>; objectives: Array<{ id: string; title: string; perspectiveKey: string }> }
export interface HistoryItem { _id: string; type: string; actor?: { name?: string }; note?: string; at: string; details?: { changes?: Array<string | { measure: string; from?: number | null; to?: number | null; leftOut?: string }>; from?: string; grade?: string; score?: number } }
interface Average { id?: string; name?: string; people: number; scored: number; average: number | null }
export interface Report extends Average {
  scope: 'team' | 'organization'; status: Record<Status, number>; perspectives: Array<{ key: string; name: string; average: number | null; scorecards: number }>;
  departments: Average[]; teams: Average[]; grades: Array<{ label: string; count: number }>; shared: Summary[]; rows: Summary[];
}

/** Problems the server listed, or one plain sentence when it could not say. */
export function problemsOf(error: unknown): string[] {
  const data = (error as { response?: { data?: { error?: string; errors?: string[] } } }).response?.data;
  return data?.errors?.length ? data.errors : [data?.error || 'Could not reach Performance. Check your connection and try again.'];
}
const send = async <T,>(method: 'get' | 'post' | 'put' | 'delete', path: string, data?: unknown, params?: unknown): Promise<T> =>
  (await api.request({ method, url: `/scorecards${path}`, data, params })).data.data as T;

export const scorecards = {
  setup: () => send<Setup>('get', '/setup'),
  list: (params: object) => send<Summary[]>('get', '', undefined, params),
  get: (id: string) => send<Scorecard>('get', `/${encodeURIComponent(id)}`),
  owners: () => send<Owner[]>('get', '/owners'),
  parents: (periodId: string) => send<Parent[]>('get', '/parents', undefined, { periodId }),
  templates: () => send<Template[]>('get', '/templates'),
  saveTemplate: (template: Template & { restoreDefault?: boolean }) => template._id ? send<Template>('put', `/templates/${template._id}`, template) : send<Template>('post', '/templates', template),
  create: (body: object) => send<Scorecard>('post', '', body),
  save: (id: string, body: object) => send<Scorecard>('put', `/${id}`, body),
  remove: (id: string) => send<null>('delete', `/${id}`),
  act: (id: string, action: 'start' | 'progress' | 'finalise' | 'reopen', body: object = {}) => send<Scorecard>('post', `/${id}/${action}`, body),
  cascade: (id: string, body: object) => send<{ created: Array<{ id: string; name: string }>; skipped: Array<{ name: string; reason: string }> }>('post', `/${id}/cascade`, body),
  history: (id: string) => send<HistoryItem[]>('get', `/${id}/history`),
  report: (params: object) => send<Report>('get', '/report', undefined, params),
  reportFile: async (params: object) => (await api.get('/scorecards/report', { params: { ...params, format: 'csv' }, responseType: 'blob' })).data as Blob,
};

export const LEVELS: Record<Level, string> = { organization: 'Organization', department: 'Department', team: 'Team', individual: 'Person' };
export const STATUSES: Record<Status, string> = { draft: 'Draft', active: 'In progress', finalised: 'Final' };
export const UNITS: Record<UnitType, string> = { number: 'Number', percent: 'Percent', currency: 'Money', yes_no: 'Yes or no', rating: 'Manager rating' };
export const METHODS: Record<Exclude<Method, 'rating'>, string> = { linear: 'Share of the target', target: 'All or nothing', bands: 'Scoring steps' };

const amount = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const formatScore = (score: number | null | undefined) => (score === null || score === undefined ? 'No score yet' : amount.format(score));
export const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(value));
export function formatValue(measure: Pick<Measure, 'unitType' | 'unit'>, value: number | string | null | undefined) {
  if (value === null || value === undefined || value === '') return 'Not set';
  if (measure.unitType === 'yes_no') return Number(value) === 1 ? 'Yes' : 'No';
  const text = amount.format(Number(value));
  if (measure.unitType === 'percent') return `${text}%`;
  if (measure.unitType === 'currency') return `${measure.unit || ''} ${text}`.trim();
  return measure.unit ? `${text} ${measure.unit}` : text;
}
export const totalOf = (rows: Array<{ weight: number | string }>) => Math.round(rows.reduce((sum, row) => sum + (Number(row.weight) || 0), 0) * 100) / 100;
/** Splits 100 evenly; the first row takes the remainder. */
export function evenShares(count: number) {
  if (!count) return [];
  const share = Math.floor(10000 / count) / 100;
  return Array.from({ length: count }, (_, index) => (index ? share : Math.round((100 - share * (count - 1)) * 100) / 100));
}
