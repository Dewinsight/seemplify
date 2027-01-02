import api from '@/lib/api';
import { PayRunStatus, toPayRunError } from '@/lib/payRuns';

export { toPayRunError };

/** Payroll by country: GET /api/payroll/pay-reports/group-overview. Money is exact decimal strings. */
export type GroupFigures = { gross: string; tax: string; net: string; employerCost: string };
export type GroupStage = 'not_started' | 'in_progress' | 'waiting_approval' | 'approved' | 'paid';

export type GroupCompany = {
  companyId: string | null;
  companyName: string | null;
  currency: string;
  employees: number;
  stage: GroupStage;
  /** null until a run is calculated. */
  totals: GroupFigures | null;
  runs: Array<{ id: string; runNumber: string; status: PayRunStatus; label: string }>;
};

export type GroupOverview = {
  period: { year: number; month: number; label: string };
  countries: Array<{ countryCode: string | null; employees: number; companies: GroupCompany[] }>;
  /** totals: null when nothing is calculated or no currency could be converted. converted: false when there is only one currency. */
  group: { currency: string; totals: GroupFigures | null; converted: boolean; missingRates: string[]; rateDate: string; employees: number };
  withoutTemplate: number;
  salaryProfileRuns: number;
  /** ISO codes when this person works on some countries only. */
  limitedTo: string[] | null;
};

export async function getGroupOverview(period: { year: number; month: number }) {
  const data = (await api.get('/payroll/pay-reports/group-overview', { params: period })).data as GroupOverview | null;
  if (!data || !Array.isArray(data.countries) || !data.group) {
    throw Object.assign(new Error('Unexpected answer'), { response: { status: 502, data: { error: 'Payroll answered in a way this page does not understand. Reload the page.' } } });
  }
  return data;
}
