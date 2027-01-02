'use strict';

/**
 * Every country and company for one month, on one page (group HR). Someone
 * limited to some countries gets the same answer for those countries only.
 *
 * Each company's totals stay in its own currency. The group total is in that
 * currency when there is only one, else in the organisation's reporting
 * currency; a currency with no exchange rate is named, never counted as zero. Runs made on salary profiles (the
 * earlier engine) have no country, so they are only counted.
 */

const PayTemplate = require('../models/PayTemplate');
const PayrollProfile = require('../models/PayrollProfile');
const PayrollRun = require('../models/PayrollRun');
const payCompanyService = require('./PayCompanyService');
const currencyPolicyService = require('./OrganizationCurrencyService');
const currencyService = require('./CurrencyService');
const payPeriods = require('./payPeriods');
const { minorText, toMinor } = require('./payRunOutputs');

class PayGroupError extends Error {
  constructor(field, message) {
    super(message);
    this.statusCode = 400;
    this.code = 'PAY_REPORT_INVALID';
    this.fieldErrors = [{ path: field, field, code: 'INVALID', message }];
  }
}

const FIGURES = Object.freeze({ gross: 'totalGrossPayroll', tax: 'totalTaxWithheld', net: 'totalNetPayroll', employerCost: 'totalEmployerCost' });
/** Least finished first: a company is as far along as its slowest run. */
const STAGES = Object.freeze(['in_progress', 'waiting_approval', 'approved', 'paid']);
const STAGE_OF = Object.freeze({
  pending_review: 'waiting_approval', pending_approval: 'waiting_approval',
  approved: 'approved', finalizing: 'approved', exported: 'approved', processing_payment: 'approved', partially_paid: 'approved',
  paid: 'paid',
});
const stageOf = (run) => STAGE_OF[run.status] || 'in_progress';
/** A draft has no amounts yet: it is shown, but its zeros are not pay. */
const hasAmounts = (run) => !['draft', 'calculating'].includes(run.status);

function readMonth(query, now) {
  const read = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));
  const year = read(query.year, now.getUTCFullYear());
  const month = read(query.month, now.getUTCMonth() + 1);
  if (!Number.isInteger(year) || year < 2000 || year > 2200) throw new PayGroupError('year', 'Choose a year.');
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new PayGroupError('month', 'Choose a month.');
  return { year, month };
}

const noFigures = () => ({ gross: 0, tax: 0, net: 0, employerCost: 0 });
const shownFigures = (minor) => Object.fromEntries(Object.entries(minor).map(([key, value]) => [key, minorText(value)]));

async function groupOverview(organizationId, query = {}, scope = null, now = new Date()) {
  const period = readMonth(query, now);
  const inMonth = { organizationId, status: { $ne: 'cancelled' }, 'payPeriod.year': period.year, 'payPeriod.month': period.month };
  const [allCompanies, allTemplates, profiles, runs, salaryProfileRuns, policy] = await Promise.all([
    payCompanyService.list(organizationId),
    PayTemplate.find({ organizationId }).select('name countryCode currency employerEntityId status').lean(),
    PayrollProfile.find({ organizationId, status: { $ne: 'terminated' } }).select('userId payTemplate.templateId').lean(),
    PayrollRun.find({ ...inMonth, engine: 'templates', ...(scope ? { $and: [scope.runs] } : {}) })
      .select('runNumber status payPeriod summary payTemplateRefs employerEntityId employerEntitySnapshot').sort({ 'payPeriod.startDate': 1, createdAt: 1 }).lean(),
    scope ? 0 : PayrollRun.countDocuments({ ...inMonth, engine: { $ne: 'templates' } }),
    currencyPolicyService.getPolicy(organizationId),
  ]);
  const companies = scope ? allCompanies.filter((company) => scope.companyIds.has(company.id)) : allCompanies;
  const templates = scope ? allTemplates.filter((template) => scope.templateIds.has(String(template._id))) : allTemplates;
  const staff = scope ? profiles.filter((profile) => scope.userIds.has(profile.userId)) : profiles;

  // One row per company and currency; templates with no company have a row per country.
  const rows = new Map();
  const rowFor = ({ company, countryCode, currency }) => {
    const key = `${company?.id || `none:${countryCode}`}|${currency}`;
    if (!rows.has(key)) {
      rows.set(key, { companyId: company?.id || null, companyName: company?.name || null, countryCode, currency, employees: 0, runs: [], minor: noFigures() });
    }
    return rows.get(key);
  };
  const companyById = new Map(companies.map((company) => [company.id, company]));
  const placeOf = (template) => {
    const company = companyById.get(String(template.employerEntityId || ''));
    return { company, countryCode: company?.countryCode || template.countryCode || '', currency: template.currency };
  };
  const templateById = new Map(templates.map((template) => [String(template._id), template]));
  for (const template of templates) if (template.status === 'active') rowFor(placeOf(template));
  for (const company of companies) {
    const listed = [...rows.values()].some((row) => row.companyId === company.id);
    if (!listed && company.status === 'active') rowFor({ company, countryCode: company.countryCode, currency: company.currency });
  }
  let withoutTemplate = 0;
  for (const profile of staff) {
    const template = templateById.get(String(profile.payTemplate?.templateId || ''));
    if (template) rowFor(placeOf(template)).employees += 1;
    else withoutTemplate += 1;
  }
  for (const run of runs) {
    const ref = run.payTemplateRefs?.[0] || {};
    const id = String(run.employerEntityId || '');
    const company = companyById.get(id) || (id ? { id, name: run.employerEntitySnapshot?.legalName || 'Company' } : null);
    const row = rowFor({
      company,
      countryCode: run.employerEntitySnapshot?.countryCode || ref.countryCode || templateById.get(String(ref.templateId))?.countryCode || '',
      currency: run.summary?.currency || ref.currency,
    });
    row.runs.push({ id: String(run._id), runNumber: run.runNumber, status: run.status, label: payPeriods.periodLabel(run.payPeriod) });
    row.stages = [...(row.stages || []), stageOf(run)];
    if (!hasAmounts(run)) continue;
    row.calculated = true;
    for (const [figure, field] of Object.entries(FIGURES)) row.minor[figure] += toMinor(run.summary?.[field] || 0);
  }

  // Past months use the rate at their end; this month and later use today's.
  const monthEnd = new Date(Date.UTC(period.year, period.month, 1) - 1);
  const rateDate = monthEnd < now ? monthEnd : now;
  const calculated = [...new Set([...rows.values()].filter((row) => row.calculated).map((row) => row.currency))];
  const reportingCurrency = calculated.length === 1 ? calculated[0] : policy.reportingCurrency || policy.functionalCurrency;
  const rates = new Map();
  for (const currency of calculated) {
    const converted = await currencyService.convert(organizationId, 1, currency, reportingCurrency, rateDate).catch((error) => {
      if (/No exchange rate found/.test(error.message)) return null;
      throw error;
    });
    rates.set(currency, converted ? converted.rate : null);
  }
  const addConverted = (target, row) => {
    const rate = rates.get(row.currency);
    if (rate === null || rate === undefined) return false;
    for (const figure of Object.keys(FIGURES)) target[figure] += Math.round(row.minor[figure] * rate);
    return true;
  };

  const countries = new Map();
  const group = noFigures();
  const missingRates = new Set();
  for (const row of rows.values()) {
    if (!countries.has(row.countryCode)) countries.set(row.countryCode, { countryCode: row.countryCode || null, employees: 0, companies: [] });
    const country = countries.get(row.countryCode);
    country.employees += row.employees;
    if (row.calculated && !addConverted(group, row)) missingRates.add(row.currency);
    country.companies.push({
      companyId: row.companyId,
      companyName: row.companyName,
      currency: row.currency,
      employees: row.employees,
      stage: row.stages ? STAGES.find((stage) => row.stages.includes(stage)) : 'not_started',
      totals: row.calculated ? shownFigures(row.minor) : null,
      runs: row.runs,
    });
  }
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const nameOf = (country) => (country.countryCode ? names.of(country.countryCode) : '');
  const list = [...countries.values()].sort((left, right) => nameOf(left).localeCompare(nameOf(right)));
  for (const country of list) country.companies.sort((left, right) => String(left.companyName || '~').localeCompare(String(right.companyName || '~')));

  return {
    period: { ...period, label: payPeriods.periodLabel({ type: 'monthly', ...period }) },
    countries: list,
    group: {
      currency: reportingCurrency,
      // No figure at all when no currency could be converted: zero would read as no pay.
      totals: calculated.length > missingRates.size ? shownFigures(group) : null,
      converted: calculated.length > 1,
      missingRates: [...missingRates].sort(),
      rateDate: rateDate.toISOString().slice(0, 10),
      employees: list.reduce((sum, country) => sum + country.employees, 0),
    },
    withoutTemplate,
    salaryProfileRuns,
    limitedTo: scope ? scope.countries : null,
  };
}

module.exports = { groupOverview };
