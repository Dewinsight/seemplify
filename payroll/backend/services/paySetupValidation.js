'use strict';

/**
 * Pay setup validation (SS-16 phase 3, build spec section 4.3). Pure: no
 * database access, so the API, the CSV import and the tests share one rule set.
 *
 * - validatePayInputs(inputDefs, values): an employee's payInputs against the
 *   template's employee-scope InputDefs (required, type, select options).
 *   Returns the normalised values to store, plus field errors that name the
 *   input. Money is kept as an exact decimal string ("500000.00").
 * - validateOpeningYtd(value): prior-employer figures for the tax year.
 *
 * Messages never repeat the value of a sensitive input (Tax ID, RSA PIN...),
 * since they are shown in lists and written to the import error report.
 */

const { periodsPerYear } = require('./payPeriods');
const { _internal: engineInternal } = require('./PayTemplateEngine');

const { parseAmountToMinor, minorToString } = engineInternal;

const MAX_TEXT_LENGTH = 200;
// Thousands separators are accepted ("1,200,000.00"), as spreadsheets export them.
const MONEY_PATTERN = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/;
const NUMBER_PATTERN = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MAX_MONEY_MINOR = 10n ** 15n; // 10 trillion: well past any real salary, keeps sums in safe range

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function labelOf(def) {
  return def.label || def.key;
}

function fieldError(def, code, message) {
  return { path: `payInputs.${def.key}`, input: def.key, code, message };
}

/** "1,200,000.5" -> "1200000.50"; null when not a plain non-negative amount with at most 2 decimals. */
function normaliseMoney(raw) {
  const text = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : String(raw).trim();
  if (!MONEY_PATTERN.test(text)) return null;
  const { minor, lostPrecision } = parseAmountToMinor(text.replace(/,/g, ''), 'amount');
  if (lostPrecision || minor < 0n || minor >= MAX_MONEY_MINOR) return null;
  return minorToString(minor);
}

function normaliseNumber(raw) {
  const text = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : String(raw).trim();
  if (!NUMBER_PATTERN.test(text)) return null;
  const number = Number(text.replace(/,/g, ''));
  // Whole part beyond 2^53 would be stored rounded (review N-14).
  return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : null;
}

function normaliseDate(raw) {
  const text = raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw).trim();
  const match = DATE_PATTERN.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return text;
}

/** Match a select value by its value or label, case-insensitively; returns the stored value. */
function normaliseSelect(def, raw) {
  const text = String(raw).trim().toLowerCase();
  const options = Array.isArray(def.options) ? def.options : [];
  const found = options.find((option) => String(option.value).toLowerCase() === text)
    || options.find((option) => option.label && String(option.label).trim().toLowerCase() === text);
  return found ? String(found.value) : null;
}

/** The template's employee-scope inputs: the ones that live on the profile. */
function employeeInputDefs(template) {
  return (template?.inputs || []).filter((def) => (def.scope || 'employee') === 'employee');
}

/**
 * Check one value against its InputDef. Returns { value } (normalised, or
 * undefined for "no value") or { error }.
 */
function checkValue(def, raw) {
  if (isBlank(raw)) {
    const hasDefault = !isBlank(def.defaultValue);
    if (def.required && !hasDefault) {
      return { error: fieldError(def, 'REQUIRED', `Enter ${labelOf(def)}.`) };
    }
    return { value: undefined };
  }
  // Only text, numbers (and dates) are values: true/false are not stored as "true" (review N-14).
  if ((typeof raw === 'object' && !(raw instanceof Date)) || !['string', 'number', 'object'].includes(typeof raw)) {
    return { error: fieldError(def, 'INVALID', `${labelOf(def)} must be a single value.`) };
  }
  switch (def.type) {
    case 'money': {
      const value = normaliseMoney(raw);
      if (value === null) {
        return { error: fieldError(def, 'INVALID_MONEY', `${labelOf(def)} must be an amount of 0 or more with up to 2 decimal places, for example 250000.00.`) };
      }
      return { value };
    }
    case 'number': {
      const value = normaliseNumber(raw);
      if (value === null) return { error: fieldError(def, 'INVALID_NUMBER', `${labelOf(def)} must be a number.`) };
      return { value };
    }
    case 'select': {
      const value = normaliseSelect(def, raw);
      if (value === null) {
        const shown = def.sensitive ? '' : ` “${String(raw).trim().slice(0, 40)}”`;
        return { error: fieldError(def, 'INVALID_OPTION', `${labelOf(def)}${shown} is not one of its options.`) };
      }
      return { value };
    }
    case 'date': {
      const value = normaliseDate(raw);
      if (value === null) return { error: fieldError(def, 'INVALID_DATE', `${labelOf(def)} must be a date written as YYYY-MM-DD.`) };
      return { value };
    }
    default: {
      const value = String(raw).trim();
      if (value.length > MAX_TEXT_LENGTH) {
        return { error: fieldError(def, 'TOO_LONG', `${labelOf(def)} must be ${MAX_TEXT_LENGTH} characters or fewer.`) };
      }
      if (CONTROL_CHARACTERS.test(value)) {
        return { error: fieldError(def, 'INVALID_TEXT', `${labelOf(def)} contains characters that are not allowed.`) };
      }
      return { value };
    }
  }
}

/**
 * Validate and normalise payInputs for a template.
 * - Keys that are not employee-scope inputs of the template are errors when
 *   `unknown: 'error'` (the API: a typo must not be dropped silently) and are
 *   dropped when `unknown: 'drop'` (moving an employee to another template).
 * Returns { values, errors }; `values` holds only keys with a value.
 */
function validatePayInputs(template, rawValues, { unknown = 'error' } = {}) {
  const defs = employeeInputDefs(template);
  const errors = [];
  const values = {};
  const source = rawValues && typeof rawValues === 'object' && !Array.isArray(rawValues) ? rawValues : {};
  if (rawValues !== undefined && rawValues !== null && source !== rawValues) {
    errors.push({ path: 'payInputs', code: 'NOT_AN_OBJECT', message: 'Send the pay inputs as an object of input keys and values.' });
  }
  const known = new Set(defs.map((def) => def.key));
  const runScope = new Set((template?.inputs || []).filter((def) => def.scope === 'run').map((def) => def.key));
  if (unknown === 'error') {
    for (const key of Object.keys(source)) {
      if (known.has(key)) continue;
      errors.push({
        path: `payInputs.${key}`,
        input: key,
        code: runScope.has(key) ? 'RUN_SCOPE_INPUT' : 'UNKNOWN_INPUT',
        message: runScope.has(key)
          ? `“${key}” is entered on each payroll run, not on the employee.`
          : `“${String(key).slice(0, 60)}” is not an input of this pay template.`,
      });
    }
  }
  for (const def of defs) {
    const result = checkValue(def, source[def.key]);
    if (result.error) errors.push(result.error);
    else if (result.value !== undefined) values[def.key] = result.value;
  }
  return { values, errors };
}

/**
 * SS-16 phase 4: run-scope inputs (bonus, arrears, one-off deduction) for one
 * employee in one payroll run. Same value rules as employee inputs. A blank
 * value means "none this run"; a required run input left blank is reported
 * by the engine as a blocking error on the grid, not here.
 */
function runInputDefs(template) {
  return (template?.inputs || []).filter((def) => def.scope === 'run');
}

function validateRunInputs(template, rawValues) {
  const defs = runInputDefs(template);
  const errors = [];
  const values = {};
  if (rawValues === undefined || rawValues === null) return { values, errors };
  if (typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    return { values, errors: [{ path: 'runInputs', code: 'NOT_AN_OBJECT', message: 'Send the run inputs as an object of input keys and values.' }] };
  }
  const known = new Set(defs.map((def) => def.key));
  const employeeScope = new Set(employeeInputDefs(template).map((def) => def.key));
  for (const key of Object.keys(rawValues)) {
    if (known.has(key)) continue;
    errors.push({
      path: `runInputs.${key}`,
      input: key,
      code: employeeScope.has(key) ? 'EMPLOYEE_SCOPE_INPUT' : 'UNKNOWN_INPUT',
      message: employeeScope.has(key)
        ? `“${key}” is set on the employee’s pay setup, not on a payroll run.`
        : `“${String(key).slice(0, 60)}” is not a run input of this pay template.`,
    });
  }
  for (const def of defs) {
    const result = checkValue({ ...def, required: false }, rawValues[def.key]);
    if (result.error) errors.push({ ...result.error, path: `runInputs.${def.key}` });
    else if (result.value !== undefined) values[def.key] = result.value;
  }
  return { values, errors };
}

/** Required inputs with no value and no default: what the employee list flags as "incomplete". */
function missingRequiredInputs(template, values) {
  return employeeInputDefs(template)
    .filter((def) => def.required && isBlank(values?.[def.key]) && isBlank(def.defaultValue))
    .map((def) => def.key);
}

const OPENING_FIELDS = Object.freeze(['taxYear', 'periods', 'taxable', 'tax']);

function openingError(field, code, message) {
  return { path: `openingYtd.${field}`, field, code, message };
}

/**
 * Opening YTD: { taxYear, periods, taxable, tax } (spec 4.3). null or an
 * object whose fields are all blank means "none". Returns { value, errors }
 * with value null (none) or the normalised object to store.
 */
function validateOpeningYtd(raw, { currentYear = new Date().getUTCFullYear(), payFrequency = 'monthly' } = {}) {
  if (raw === undefined || raw === null) return { value: null, errors: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { value: null, errors: [openingError('openingYtd', 'NOT_AN_OBJECT', 'Send the opening year-to-date figures as an object.')] };
  }
  if (OPENING_FIELDS.every((field) => isBlank(raw[field]))) return { value: null, errors: [] };

  const errors = [];
  const yearText = isBlank(raw.taxYear) ? '' : String(raw.taxYear).trim();
  const taxYear = /^\d{4}$/.test(yearText) ? Number(yearText) : NaN;
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > currentYear + 1) {
    errors.push(openingError('taxYear', 'INVALID_TAX_YEAR', `Enter the tax year as a 4-digit year from 2000 to ${currentYear + 1}.`));
  }
  const periodsText = isBlank(raw.periods) ? '' : String(raw.periods).trim();
  const periods = /^\d{1,2}$/.test(periodsText) ? Number(periodsText) : NaN;
  // A weekly tax year can have a 53rd week (and a 27th fortnight) before it ends.
  const most = payFrequency === 'monthly' ? 11 : periodsPerYear(payFrequency);
  const unit = payFrequency === 'monthly' ? 'months' : 'pay periods';
  if (!Number.isInteger(periods) || periods < 0 || periods > most) {
    errors.push(openingError('periods', 'INVALID_PERIODS', `${unit === 'months' ? 'Months' : 'Pay periods'} already paid this tax year must be a whole number from 0 to ${most}.`));
  }
  const money = (field, label) => {
    if (isBlank(raw[field])) {
      errors.push(openingError(field, 'REQUIRED', `Enter the ${label}, or 0.00.`));
      return null;
    }
    const value = normaliseMoney(raw[field]);
    if (value === null) errors.push(openingError(field, 'INVALID_MONEY', `The ${label} must be an amount of 0 or more with up to 2 decimal places.`));
    return value;
  };
  const taxable = money('taxable', 'taxable pay to date');
  const tax = money('tax', 'tax paid to date');
  if (taxable !== null && tax !== null) {
    const taxableMinor = parseAmountToMinor(taxable, 'taxable').minor;
    const taxMinor = parseAmountToMinor(tax, 'tax').minor;
    if (taxMinor > taxableMinor) errors.push(openingError('tax', 'TAX_ABOVE_TAXABLE', 'Tax paid to date cannot be more than taxable pay to date.'));
    if (Number.isInteger(periods) && periods === 0 && (taxableMinor > 0n || taxMinor > 0n)) {
      errors.push(openingError('periods', 'PERIODS_REQUIRED', `Enter how many ${unit} the previous employer paid this tax year.`));
    }
  }
  if (errors.length > 0) return { value: null, errors };
  return { value: { taxYear, periods, taxable, tax }, errors: [] };
}

/** Mask a sensitive value for lists: last 4 characters only. */
function maskValue(value) {
  const text = String(value ?? '');
  if (!text) return '';
  return text.length <= 4 ? '••••' : `••••${text.slice(-4)}`;
}

module.exports = {
  validatePayInputs,
  validateRunInputs,
  runInputDefs,
  validateOpeningYtd,
  missingRequiredInputs,
  employeeInputDefs,
  maskValue,
  isBlank,
  OPENING_FIELDS,
  MAX_TEXT_LENGTH,
  _internal: { normaliseMoney, normaliseNumber, normaliseDate, normaliseSelect, checkValue },
};
