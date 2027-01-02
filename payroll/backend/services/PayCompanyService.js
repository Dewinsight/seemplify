'use strict';

/**
 * Companies for Pay Templates: the legal entities an organisation pays from.
 * One organisation can have any number, each in its own country. A company
 * gives its pay templates their country; a run and its payslips then carry
 * the company's name.
 *
 * They are PayrollEmployerEntity records, the same ones the older tax-pack
 * payroll uses, without its jurisdiction and tax-pack fields: here the tax
 * rules live in the pay template. Countries and currencies come from the
 * runtime's own lists (ISO codes), never from a list kept in this product.
 */

const mongoose = require('mongoose');
const crypto = require('crypto');
const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const PayTemplate = require('../models/PayTemplate');
const PayrollProfile = require('../models/PayrollProfile');
const employerEntityService = require('./PayrollEmployerEntityService');
const { normalizeTaxCountry, listCountries } = require('./tax/TaxCurrencyCatalog');
const planAllowance = require('./planAllowance');

class PayCompanyError extends Error {
  constructor(statusCode, code, message, details = {}) {
    super(message);
    this.name = 'PayCompanyError';
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, details);
  }
}

const fieldError = (field, message, code = 'INVALID') => ({ path: field, field, code, message });
const invalid = (fieldErrors) => new PayCompanyError(400, 'PAY_COMPANY_INVALID', 'Fix the highlighted fields and save again.', { fieldErrors });
const notFound = () => new PayCompanyError(404, 'PAY_COMPANY_NOT_FOUND', 'Company not found.');

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
/** Created for every supported country when someone opened the older settings page. */
const AUTOMATIC_CODE = /^[A-Z]{2}-DEFAULT$/;

function readCompany(body, existing = null) {
  const errors = [];
  const given = (field) => Object.prototype.hasOwnProperty.call(body, field);
  const name = given('name') || !existing ? String(body.name ?? '').trim() : existing.legalName;
  if (!name) errors.push(fieldError('name', 'Enter the company name.', 'REQUIRED'));
  else if (name.length > 180) errors.push(fieldError('name', 'Use 180 characters or fewer for the name.', 'TOO_LONG'));
  let countryCode = existing?.countryCode;
  if (given('countryCode') || !existing) {
    const country = normalizeTaxCountry(String(body.countryCode ?? '').trim());
    if (!country) errors.push(fieldError('countryCode', 'Choose the country this company is in.'));
    else countryCode = country.countryCode;
  }
  const currency = given('currency') || !existing ? String(body.currency ?? '').trim().toUpperCase() : existing.defaultCurrency;
  if (!CURRENCIES.has(currency) && currency !== existing?.defaultCurrency) errors.push(fieldError('currency', 'Choose the currency this company pays in.'));
  const status = given('status') ? body.status : (existing ? existing.status : 'active');
  if (!['active', 'inactive', existing?.status].includes(status)) errors.push(fieldError('status', 'Choose active or inactive.'));
  if (errors.length > 0) throw invalid(errors);
  return { name, countryCode, currency, status };
}

/** What the country and currency menus offer: every country, every currency in use. */
function options() {
  const names = new Intl.DisplayNames(['en'], { type: 'currency' });
  return { countries: listCountries(), currencies: [...CURRENCIES].map((code) => ({ code, name: names.of(code) })) };
}

async function usage(organizationId, ids) {
  const templates = await PayTemplate.find({ organizationId, employerEntityId: { $in: ids } }).select('employerEntityId status').lean();
  const companyOfTemplate = new Map(templates.map((template) => [String(template._id), String(template.employerEntityId)]));
  const assigned = templates.length === 0 ? [] : await PayrollProfile.aggregate([
    { $match: { organizationId, 'payTemplate.templateId': { $in: templates.map((template) => template._id) } } },
    { $group: { _id: '$payTemplate.templateId', count: { $sum: 1 } } },
  ]);
  const counts = new Map(ids.map((id) => [String(id), { templates: 0, allTemplates: 0, employees: 0 }]));
  for (const template of templates) {
    const count = counts.get(String(template.employerEntityId));
    count.allTemplates += 1;
    if (template.status === 'active') count.templates += 1;
  }
  for (const row of assigned) counts.get(companyOfTemplate.get(String(row._id))).employees += row.count;
  return counts;
}

function serialize(row, count = { templates: 0, allTemplates: 0, employees: 0 }) {
  return {
    id: String(row._id),
    name: row.legalName,
    countryCode: row.countryCode,
    currency: row.defaultCurrency,
    status: row.status === 'inactive' ? 'inactive' : 'active',
    templates: count.templates,
    employees: count.employees,
    // Templates copy the country, so it is fixed once one exists.
    canChangeCountry: count.allTemplates === 0,
  };
}

async function list(organizationId) {
  const rows = await PayrollEmployerEntity.find({ organizationId }).sort({ legalName: 1, code: 1 }).lean();
  const counts = await usage(organizationId, rows.map((row) => row._id));
  const automatic = rows.filter((row) => AUTOMATIC_CODE.test(row.code) && counts.get(String(row._id)).allTemplates === 0);
  const inUse = automatic.length === 0 ? new Set() : new Set((await PayrollProfile.distinct('employerEntityId', {
    organizationId, employerEntityId: { $in: automatic.map((row) => row._id) },
  })).map(String));
  const hidden = new Set(automatic.map((row) => String(row._id)).filter((id) => !inUse.has(id)));
  return rows.filter((row) => !hidden.has(String(row._id))).map((row) => serialize(row, counts.get(String(row._id))));
}

async function assertNameFree(organizationId, name, exceptId = null) {
  // Automatic records are all named after the organisation; they must not
  // stop someone adding the real company under that name.
  const rows = await PayrollEmployerEntity.find({ organizationId, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('legalName code').lean();
  if (rows.some((row) => !AUTOMATIC_CODE.test(row.code) && row.legalName.trim().toLowerCase() === name.toLowerCase())) {
    throw invalid([fieldError('name', 'You already have a company with this name.', 'DUPLICATE')]);
  }
}

/** `actor.plan` gives the organisation's plan; without it (scripts) nothing is limited. */
const assertPlan = (organizationId, { countryCode }, actor, exceptId = null) => planAllowance.assertCompany(
  actor.plan, organizationId, () => list(organizationId), { countryCode, exceptId },
);

async function create(organizationId, body = {}, actor = {}) {
  const value = readCompany(body);
  await assertNameFree(organizationId, value.name);
  await assertPlan(organizationId, value, actor);
  const row = await employerEntityService.create(organizationId, {
    code: `${value.countryCode}-${crypto.randomBytes(5).toString('hex')}`,
    legalName: value.name,
    countryCode: value.countryCode,
    jurisdictionCode: value.countryCode,
    defaultCurrency: value.currency,
    status: 'active',
  }, actor);
  return serialize(row);
}

async function update(organizationId, id, body = {}, actor = {}) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const row = await PayrollEmployerEntity.findOne({ _id: id, organizationId }).lean();
  if (!row) throw notFound();
  const value = readCompany(body, row);
  const count = (await usage(organizationId, [row._id])).get(String(row._id));
  if (value.countryCode !== row.countryCode && count.allTemplates > 0) {
    throw new PayCompanyError(409, 'PAY_COMPANY_COUNTRY_IN_USE', 'This company already has pay templates, so its country cannot change. Add the other country as a new company.');
  }
  if (value.status === 'inactive' && row.status !== 'inactive' && count.templates > 0) {
    throw new PayCompanyError(409, 'PAY_COMPANY_IN_USE', `${count.templates} active pay ${count.templates === 1 ? 'template uses' : 'templates use'} this company. Move or archive ${count.templates === 1 ? 'it' : 'them'} first.`);
  }
  if (value.name.toLowerCase() !== row.legalName.trim().toLowerCase()) await assertNameFree(organizationId, value.name, row._id);
  const countryChanged = value.countryCode !== row.countryCode;
  if (value.status === 'active' && (row.status !== 'active' || countryChanged)) await assertPlan(organizationId, value, actor, row._id);
  await employerEntityService.update(id, organizationId, {
    legalName: value.name,
    countryCode: value.countryCode,
    defaultCurrency: value.currency,
    status: value.status,
    ...(countryChanged ? {
      jurisdictionCode: value.countryCode, registeredAddress: {}, taxJurisdictionConfigId: null, taxJurisdictionVersionId: null, taxAdapterCandidateId: '',
    } : {}),
  }, actor);
  return serialize({ ...row, legalName: value.name, countryCode: value.countryCode, defaultCurrency: value.currency, status: value.status }, count);
}

module.exports = { options, list, create, update, assertPlan, PayCompanyError };
