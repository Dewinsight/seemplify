'use strict';

/**
 * What the organisation's Seemplify plan allows in Payroll: how many
 * companies, how many countries, and whether bank files can be downloaded.
 *
 * Identity owns the plan. It is asked again each time, with the signed-in
 * person's own pass; if it cannot answer, what it said at sign-in is used. If
 * neither is known nothing is refused: a plan limit must not stop a paying
 * company's payroll because another service is down.
 */

const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const PayTemplate = require('../models/PayTemplate');
const idp = require('./idpSubscriptionService');

const ANSWER_WITHIN_MS = 4000;
const UNKNOWN = Object.freeze({ maxCompanies: null, maxCountries: null, bankFiles: 'full' });

class PlanAllowanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PlanAllowanceError';
    this.statusCode = 403;
    this.code = code;
  }
}

const limitOf = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

function readPlan(subscription) {
  return {
    maxCompanies: limitOf(subscription?.limits?.maxCompanies),
    maxCountries: limitOf(subscription?.limits?.maxCountries),
    bankFiles: subscription?.bankFiles === 'preview' ? 'preview' : 'full',
  };
}

/** Keep what Identity said, for when it cannot be reached later. */
function remember(session, organizationId, subscription) {
  if (!session || !organizationId || !subscription) return;
  session.planAllowance = { organizationId: String(organizationId), ...readPlan(subscription) };
}

function remembered(session, organizationId) {
  const kept = session?.planAllowance;
  return kept && kept.organizationId === String(organizationId) ? kept : UNKNOWN;
}

/** The plan of the organisation in this request, asked at most once per request. */
function forRequest(req, organizationId) {
  let answer = null;
  return () => {
    answer = answer || ask(req, organizationId);
    return answer;
  };
}

async function ask(req, organizationId) {
  const accessToken = req.session?.user?.accessToken;
  if (!accessToken) return remembered(req.session, organizationId);
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ANSWER_WITHIN_MS); });
  try {
    const check = await Promise.race([idp.verifySubscriptionAccess(organizationId, accessToken), late]);
    if (!check?.allowed || !check.subscription) return remembered(req.session, organizationId);
    remember(req.session, organizationId, check.subscription);
    return readPlan(check.subscription);
  } finally {
    clearTimeout(timer);
  }
}

const many = (count, one, more) => `${count} ${count === 1 ? one : more}`;

/** Countries payroll is set up in: active companies and active pay templates. */
async function countriesInUse(organizationId, companies, { exceptTemplateId = null } = {}) {
  const templates = await PayTemplate.distinct('countryCode', {
    organizationId, status: 'active', ...(exceptTemplateId ? { _id: { $ne: exceptTemplateId } } : {}),
  });
  return new Set([...companies.map((company) => company.countryCode), ...templates].filter(Boolean));
}

function refuseCountry(plan, countries, countryCode) {
  if (plan.maxCountries === null || !countryCode || countries.has(countryCode) || countries.size < plan.maxCountries) return;
  throw new PlanAllowanceError('PLAN_COUNTRY_LIMIT', `Your plan covers payroll in ${many(plan.maxCountries, 'country', 'countries')}, and you already use ${countries.size}. Move to a larger plan to add another.`);
}

/** Before a company is added, made active again or moved to another country. */
async function assertCompany(getPlan, organizationId, listCompanies, { countryCode, exceptId = null }) {
  if (!getPlan) return;
  const plan = await getPlan();
  if (plan.maxCompanies === null && plan.maxCountries === null) return;
  const others = (await listCompanies()).filter((company) => company.status === 'active' && company.id !== String(exceptId || ''));
  if (plan.maxCompanies !== null && others.length >= plan.maxCompanies) {
    throw new PlanAllowanceError('PLAN_COMPANY_LIMIT', `Your plan covers ${many(plan.maxCompanies, 'company', 'companies')}, and you already have ${others.length}. Move to a larger plan to add another.`);
  }
  refuseCountry(plan, await countriesInUse(organizationId, others), countryCode);
}

/** Before a pay template is made for, or moved to, a country. */
async function assertTemplateCountry(getPlan, organizationId, countryCode, { exceptTemplateId = null } = {}) {
  if (!getPlan || !countryCode) return;
  const plan = await getPlan();
  if (plan.maxCountries === null) return;
  const companies = await PayrollEmployerEntity.find({ organizationId, status: 'active', code: { $not: /^[A-Z]{2}-DEFAULT$/ } }).select('countryCode').lean();
  refuseCountry(plan, await countriesInUse(organizationId, companies, { exceptTemplateId }), String(countryCode).toUpperCase());
}

async function assertBankFile(getPlan) {
  if ((await getPlan()).bankFiles !== 'preview') return;
  throw new PlanAllowanceError('PLAN_BANK_FILE_PREVIEW', 'Bank files can be downloaded on a paid plan. On the free trial you can check every payment here first.');
}

module.exports = { forRequest, remember, assertCompany, assertTemplateCountry, assertBankFile, PlanAllowanceError };
