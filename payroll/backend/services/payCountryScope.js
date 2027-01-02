'use strict';

/**
 * Payroll limited to some countries (Identity decides who: see countryGrant
 * in middleware/rbac.js). This module answers one question for the pay
 * template routes: which templates, companies, runs, payslips and employees
 * belong to those countries.
 *
 * Anything whose country is not known is left out. Salary-profile payroll
 * (the earlier engine) has no country to go by, so it is never in scope.
 */

const mongoose = require('mongoose');
const PayTemplate = require('../models/PayTemplate');
const PayrollEmployerEntity = require('../models/PayrollEmployerEntity');
const PayrollProfile = require('../models/PayrollProfile');
const PayrollRun = require('../models/PayrollRun');

class PayScopeError extends Error {
  constructor(statusCode, code, message, fieldErrors) {
    super(message);
    this.name = 'PayScopeError';
    this.statusCode = statusCode;
    this.code = code;
    if (fieldErrors) this.fieldErrors = fieldErrors;
  }
}

const codeOf = (value) => String(value || '').trim().toUpperCase();

/**
 * @param countries ISO codes, or null for someone who sees every country.
 * @returns null when there is no limit, else the scope.
 */
async function loadScope(organizationId, countries, { employees = false } = {}) {
  if (!countries) return null;
  const allowed = new Set(countries.map(codeOf));
  const [templates, companies] = await Promise.all([
    PayTemplate.find({ organizationId }).select('countryCode').lean(),
    PayrollEmployerEntity.find({ organizationId }).select('countryCode').lean(),
  ]);
  const inside = (rows) => rows.filter((row) => allowed.has(codeOf(row.countryCode)));
  const templateIds = inside(templates).map((row) => row._id);
  const scope = {
    countries: [...allowed],
    hasCountry: (code) => allowed.has(codeOf(code)),
    templateIds: new Set(templateIds.map(String)),
    companyIds: new Set(inside(companies).map((row) => String(row._id))),
    // A run is in scope when every template it pays is. Runs made before the
    // country was kept on them go by the template's country today.
    runs: {
      engine: 'templates',
      'payTemplateRefs.0': { $exists: true },
      payTemplateRefs: { $not: { $elemMatch: { $or: [
        { countryCode: { $nin: [...allowed, null] } },
        { countryCode: null, templateId: { $nin: templateIds } },
      ] } } },
    },
    payslips: { $or: [
      { 'templateRef.countryCode': { $in: [...allowed] } },
      { 'templateRef.countryCode': null, 'templateRef.templateId': { $in: templateIds } },
    ] },
  };
  if (!employees) return scope;
  const profiles = await PayrollProfile.find({ organizationId })
    .select('userId payTemplate.templateId employerEntityId taxAssignment.workCountryCode employeeInfo.countryCode').lean();
  // The template someone is paid by decides; before that, where they work.
  scope.userIds = new Set(profiles.filter((profile) => {
    if (profile.payTemplate?.templateId) return scope.templateIds.has(String(profile.payTemplate.templateId));
    const country = codeOf(profile.taxAssignment?.workCountryCode) || codeOf(profile.employeeInfo?.countryCode);
    return country ? allowed.has(country) : scope.companyIds.has(String(profile.employerEntityId || ''));
  }).map((profile) => profile.userId));
  return scope;
}

/** 404, never 403: what another country has is not confirmed either. */
function assertTemplate(scope, id) {
  if (scope && !scope.templateIds.has(String(id || ''))) throw new PayScopeError(404, 'PAY_TEMPLATE_NOT_FOUND', 'Pay template not found.');
}

function assertEmployees(scope, userIds) {
  if (scope && !userIds.every((id) => scope.userIds.has(String(id)))) {
    throw new PayScopeError(404, 'EMPLOYEE_NOT_FOUND', 'Employee payroll profile not found.');
  }
}

async function assertRun(organizationId, countries, runId) {
  if (!countries) return;
  const scope = await loadScope(organizationId, countries);
  const found = mongoose.isValidObjectId(runId)
    && await PayrollRun.exists({ $and: [{ _id: runId, organizationId }, scope.runs] });
  if (!found) throw new PayScopeError(404, 'PAY_RUN_NOT_FOUND', 'Payroll run not found.');
}

/** A template being made or changed must stay with a company in scope. */
function assertTemplateContent(scope, body, { creating = false } = {}) {
  if (!scope) return;
  const given = body.employerEntityId !== undefined && body.employerEntityId !== null && body.employerEntityId !== '';
  if (given ? !scope.companyIds.has(String(body.employerEntityId)) : creating) {
    throw new PayScopeError(400, 'PAY_TEMPLATE_INVALID', 'Choose a company in a country you work on.', [
      { path: 'employerEntityId', field: 'employerEntityId', code: 'INVALID', message: 'Choose a company in a country you work on.' },
    ]);
  }
  if (!given && body.countryCode !== undefined && !scope.hasCountry(body.countryCode)) {
    throw new PayScopeError(403, 'PAY_COUNTRY_NOT_ALLOWED', 'You do not work on payroll for that country.');
  }
}

function assertCompanyCountry(scope, countryCode) {
  if (scope && !scope.hasCountry(countryCode)) {
    throw new PayScopeError(403, 'PAY_COUNTRY_NOT_ALLOWED', 'You do not work on payroll for that country.', [
      { path: 'countryCode', field: 'countryCode', code: 'NOT_ALLOWED', message: 'You do not work on payroll for that country.' },
    ]);
  }
}

/** Values kept from a template in another country are not shown. */
async function limitEmployee(organizationId, scope, result) {
  if (!scope || !result?.payInputs) return result;
  const template = result.template ? await PayTemplate.findOne({ _id: result.template.id, organizationId }).select('inputs.key').lean() : null;
  const keys = new Set((template?.inputs || []).map((input) => input.key));
  return { ...result, payInputs: Object.fromEntries(Object.entries(result.payInputs).filter(([key]) => keys.has(key))) };
}

module.exports = {
  loadScope, assertTemplate, assertEmployees, assertRun, assertTemplateContent, assertCompanyCountry, limitEmployee, PayScopeError,
};
