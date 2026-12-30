import api from '@/lib/api';

export type PeriodStatus = 'draft' | 'upcoming' | 'open' | 'closed' | 'archived';
export interface Period { _id: string; name: string; type?: string; fiscalYear?: number; fiscalYearStartMonth?: number; startDate: string; endDate: string; status: PeriodStatus }
interface Dates { name: string; startDate: string; endDate: string }
export interface StartMonthPlan { kept: Dates[]; bridge: Dates | null; years: Dates[] }

/** Period dates are whole days kept in UTC, so they must not shift with the reader's clock. */
export const formatDay = (value: string) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value));
const covers = (row: Period, now: number) => new Date(row.startDate).getTime() <= now && new Date(row.endDate).getTime() >= now;
const length = (row: Period) => new Date(row.endDate).getTime() - new Date(row.startDate).getTime();

/** The period today falls in, by its dates alone. A quarter wins over the full year. */
export const periodToday = (periods: Period[], now = Date.now()) => periods.filter(row => covers(row, now)).sort((a, b) => length(a) - length(b))[0] as Period | undefined;
/** The one to show first: today's, or else the nearest. */
export function currentPeriod(periods: Period[], now = Date.now()): Period | undefined {
  return periodToday(periods, now)
    || [...periods].sort((a, b) => Math.abs(new Date(a.startDate).getTime() - now) - Math.abs(new Date(b.startDate).getTime() - now))[0];
}

/** Newest year first. Inside a year: the full year, then the rest by date. */
export function periodsByYear(periods: Period[]) {
  const years = new Map<number, Period[]>();
  for (const row of periods) {
    const year = row.fiscalYear || new Date(row.startDate).getUTCFullYear();
    years.set(year, [...(years.get(year) || []), row]);
  }
  return [...years.entries()].sort(([a], [b]) => b - a).map(([year, rows]) => ({
    year, rows: rows.sort((a, b) => Number(b.type === 'fiscal_year') - Number(a.type === 'fiscal_year') || a.startDate.localeCompare(b.startDate) || length(b) - length(a))
  }));
}

export const periods = {
  list: async () => ((await api.get('/goal-periods', { params: { includePast: true } })).data.data as Period[]).filter(row => row.status !== 'archived'),
  addYear: () => api.post('/goal-periods/next-year'),
  previewStartMonth: async (startMonth: number) => (await api.post('/goal-periods/start-month', { startMonth, preview: true })).data.data as StartMonthPlan,
  setStartMonth: (startMonth: number) => api.post('/goal-periods/start-month', { startMonth }),
  setStatus: (id: string, action: 'open' | 'close') => api.post(`/goal-periods/${id}/${action}`),
  addCustom: ({ name, start, end }: { name: string; start: string; end: string }) => api.post('/goal-periods', {
    name: name.trim(), code: `CUSTOM-${start}-${Date.now().toString(36)}`.toUpperCase(), type: 'custom', startDate: start, endDate: `${end}T23:59:59.999Z`,
    status: new Date(start).getTime() <= Date.now() ? 'open' : 'upcoming'
  })
};
