'use strict';

/**
 * Pay Template calculation engine (SS-16, build spec section 5).
 *
 * Pure: no database, clock or network access. Given a template and one
 * employee's inputs for one period it returns every line, the totals, a
 * per-line trace, warnings and blocking errors.
 *
 * Money model
 * - Every amount is held as an integer number of minor units (kobo) in a
 *   BigInt. Numbers are only used to feed formulas through FormulaEngine.
 * - A formula result is canonicalised to 15 significant digits (which removes
 *   binary float noise such as 80000.00000000001) and then rounded exactly,
 *   half-up, to the component's rounding unit.
 * - Tax band arithmetic never rounds intermediate values. Band thresholds that
 *   are scaled by n/P (e.g. 800,000 x 7/12) are kept as exact rationals by
 *   multiplying both sides of every comparison by P, and the tax is divided
 *   and rounded exactly once at the end.
 *
 * YTD contract (for the run phase that will persist payslips)
 * - `ytd.components[code]` is the sum of the component's line amounts on
 *   locked payslips in the tax year, before this run.
 * - `ytd.taxable[code]` is, per tax component, the sum of its `ytd.taxable`.
 * - For a tax component, use the line's `ytd.tax` (signed: negative when a
 *   refund was paid) rather than `amount` when accumulating tax withheld, so a
 *   refund is not paid twice.
 */

const formulaEngine = require('./FormulaEngine');
const { ExactDecimal } = require('./StatutoryMoneyService');
const payPeriods = require('./payPeriods');

/** Monthly pay. Weekly (52) and two-weekly (26) templates: payPeriods.periodsPerYear. */
const PERIODS_PER_YEAR = payPeriods.periodsPerYear('monthly');
const COMPONENT_KINDS = Object.freeze(['earning', 'deduction', 'tax', 'employer_cost', 'info']);
const INPUT_TYPES = Object.freeze(['money', 'number', 'text', 'select', 'date']);
const INPUT_SCOPES = Object.freeze(['employee', 'run']);
const TAX_METHODS = Object.freeze(['annualized', 'cumulative']);
const ROUNDING_UNITS = Object.freeze([0.01, 1]);
const ROUNDING_MODES = Object.freeze(['half_up']);
const REMITTANCE_PAYEE_TYPES = Object.freeze(['fixed', 'employee_input']);
const { PAY_FREQUENCIES, MAX_START_DAY } = payPeriods;
const CODE_PATTERN = /^[a-z][a-z0-9_]*$/;
const PERIOD_FIELDS = Object.freeze(['month', 'index', 'year', 'per_year']);
const FORMULA_FUNCTIONS = Object.freeze(Object.keys(formulaEngine.functions));
const RESERVED_NAMES = new Set([
  'gross', 'gross_taxable', 'period', 'ytd', 'true', 'false', 'null',
  // Object.prototype names that the a-z code pattern can spell.
  'constructor', 'prototype',
  ...FORMULA_FUNCTIONS,
]);
// The pay setup CSV's own columns (services/paySetupCsv.js FIXED_COLUMNS):
// an input with one of these keys could not be imported (phase 3 review N-5).
const PAY_SETUP_COLUMN_NAMES = new Set([
  'employee_id', 'email', 'employee_name', 'template', 'template_id',
  'opening_ytd_tax_year', 'opening_ytd_periods', 'opening_ytd_taxable', 'opening_ytd_tax',
]);
const GROSS_NODE = '$gross';
const GROSS_TAXABLE_NODE = '$gross_taxable';
const DEFAULT_ROUNDING = Object.freeze({ unit: 0.01, mode: 'half_up' });

// ---------------------------------------------------------------------------
// Exact money helpers
// ---------------------------------------------------------------------------

const ONE_KOBO = '0.01';

function absBig(value) {
  return value < 0n ? -value : value;
}

/** Exact division rounded half-up (half away from zero). `denominator` > 0. */
function divRoundHalfUp(numerator, denominator) {
  if (denominator <= 0n) throw new RangeError('Denominator must be positive');
  const sign = numerator < 0n ? -1n : 1n;
  const magnitude = absBig(numerator);
  let quotient = magnitude / denominator;
  if ((magnitude % denominator) * 2n >= denominator) quotient += 1n;
  return quotient * sign;
}

/** Round an exact rational (numerator/denominator kobo) to a multiple of unitMinor. */
function roundRationalToUnit(numerator, denominator, unitMinor) {
  return divRoundHalfUp(numerator, denominator * unitMinor) * unitMinor;
}

function minorToNumber(minor) {
  return Number(minor) / 100;
}

function minorToString(minor) {
  const negative = minor < 0n;
  const digits = absBig(minor).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function unitToMinor(unit) {
  return ExactDecimal.from(String(unit), 'Rounding unit').toScaledInteger(2);
}

/**
 * Parse a stored/entered decimal amount (string or number) to kobo.
 * Returns { minor, lostPrecision } or throws on a non-decimal value.
 */
function parseAmountToMinor(value, label) {
  const decimal = ExactDecimal.from(typeof value === 'number' ? String(value) : value, label);
  const rounded = decimal.roundToUnit(ONE_KOBO, 'half_up');
  return { minor: rounded.toScaledInteger(2), lostPrecision: rounded.compare(decimal) !== 0 };
}

/** Canonicalise a float formula result and round it exactly to unitMinor. */
function floatToMinor(value, unitMinor) {
  const decimal = ExactDecimal.from(value.toPrecision(15), 'Formula result');
  const unit = new ExactDecimal(unitMinor, 2);
  return decimal.roundToUnit(unit, 'half_up').toScaledInteger(2);
}

// ---------------------------------------------------------------------------
// Formula analysis
// ---------------------------------------------------------------------------

function collectReferences(node, identifiers, calls) {
  if (!node) return;
  switch (node.type) {
    case 'identifier':
      identifiers.push(node.path);
      return;
    case 'unary':
      collectReferences(node.argument, identifiers, calls);
      return;
    case 'binary':
      collectReferences(node.left, identifiers, calls);
      collectReferences(node.right, identifiers, calls);
      return;
    case 'call':
      calls.push(node.callee);
      node.arguments.forEach((argument) => collectReferences(argument, identifiers, calls));
      return;
    default:
  }
}

/** Parse a formula and list the identifiers and functions it references. */
function analyzeFormula(expression) {
  const ast = formulaEngine.compile(expression);
  const identifiers = [];
  const calls = [];
  collectReferences(ast, identifiers, calls);
  return { ast, identifiers, calls };
}

// ---------------------------------------------------------------------------
// Template normalisation and save-time validation
// ---------------------------------------------------------------------------

function toPlain(value) {
  if (value && typeof value.toObject === 'function') {
    return value.toObject({ depopulate: true, virtuals: false });
  }
  return value;
}

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function normalizeTemplate(template) {
  const plain = toPlain(template) || {};
  const inputs = (Array.isArray(plain.inputs) ? plain.inputs : []).map((input) => toPlain(input) || {});
  const components = (Array.isArray(plain.components) ? plain.components : [])
    .map((component, position) => {
      const value = toPlain(component) || {};
      return {
        ...value,
        position,
        active: value.active !== false,
        rounding: {
          unit: value.rounding?.unit ?? DEFAULT_ROUNDING.unit,
          mode: value.rounding?.mode ?? DEFAULT_ROUNDING.mode,
        },
        showOnPayslip: value.showOnPayslip ?? value.kind !== 'info',
      };
    });
  const displayOrder = [...components].sort((left, right) => {
    const leftOrder = Number.isFinite(left.sortOrder) ? left.sortOrder : left.position;
    const rightOrder = Number.isFinite(right.sortOrder) ? right.sortOrder : right.position;
    return leftOrder - rightOrder || left.position - right.position;
  });
  displayOrder.forEach((component, rank) => { component.rank = rank; });

  return {
    name: plain.name,
    currency: plain.currency,
    payFrequency: plain.payFrequency ?? 'monthly',
    taxYear: { startMonth: plain.taxYear?.startMonth ?? 1, startDay: plain.taxYear?.startDay ?? 1 },
    inputs,
    components: displayOrder,
  };
}

function issue(code, message, details = {}) {
  return { code, message, ...details };
}

function validateTaxConfig(component, errors, warnings) {
  const where = { component: component.code };
  const tax = component.tax;
  if (!tax || typeof tax !== 'object') {
    errors.push(issue('INVALID_TAX_CONFIG', `Tax component "${component.code}" needs a tax configuration`, where));
    return null;
  }
  if (isBlank(tax.taxableFormula)) {
    errors.push(issue('MISSING_FORMULA', `Tax component "${component.code}" needs a taxable formula`, { ...where, field: 'tax.taxableFormula' }));
  }
  if (!TAX_METHODS.includes(tax.method)) {
    errors.push(issue('INVALID_TAX_CONFIG', `Tax component "${component.code}" method must be ${TAX_METHODS.join(' or ')}`, { ...where, field: 'tax.method' }));
  }
  if (tax.allowRefund && tax.method === 'annualized') {
    warnings.push(issue('REFUND_IGNORED', `Tax component "${component.code}" allows refunds, which only apply to the cumulative method`, where));
  }

  const bands = Array.isArray(tax.bands) ? tax.bands : [];
  if (bands.length === 0) {
    errors.push(issue('INVALID_TAX_CONFIG', `Tax component "${component.code}" needs at least one band`, { ...where, field: 'tax.bands' }));
    return null;
  }

  const normalized = [];
  let previous = 0n;
  let maxRateScale = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = toPlain(bands[index]) || {};
    const label = `Tax component "${component.code}" band ${index + 1}`;
    const isLast = index === bands.length - 1;
    let upToMinor = null;
    if (band.upTo === null || band.upTo === undefined) {
      if (!isLast) {
        errors.push(issue('INVALID_TAX_CONFIG', `${label}: only the last band can be open-ended`, { ...where, field: 'tax.bands' }));
        return null;
      }
    } else {
      try {
        const parsed = parseAmountToMinor(band.upTo, `${label} upper limit`);
        if (parsed.lostPrecision) throw new Error('more than 2 decimal places');
        upToMinor = parsed.minor;
      } catch (error) {
        errors.push(issue('INVALID_TAX_CONFIG', `${label}: upper limit is not a valid amount`, { ...where, field: 'tax.bands' }));
        return null;
      }
      if (upToMinor <= previous) {
        errors.push(issue('INVALID_TAX_CONFIG', `${label}: upper limits must increase`, { ...where, field: 'tax.bands' }));
        return null;
      }
      if (isLast) {
        errors.push(issue('INVALID_TAX_CONFIG', `Tax component "${component.code}": the last band must be open-ended (no upper limit)`, { ...where, field: 'tax.bands' }));
        return null;
      }
      previous = upToMinor;
    }

    let rate;
    try {
      rate = ExactDecimal.from(typeof band.rate === 'number' ? String(band.rate) : band.rate, `${label} rate`);
    } catch (error) {
      errors.push(issue('INVALID_TAX_CONFIG', `${label}: rate is not a number`, { ...where, field: 'tax.bands' }));
      return null;
    }
    if (rate.compare(0) < 0 || rate.compare(100) > 0) {
      errors.push(issue('INVALID_TAX_CONFIG', `${label}: rate must be between 0 and 100`, { ...where, field: 'tax.bands' }));
      return null;
    }
    maxRateScale = Math.max(maxRateScale, rate.scale);
    normalized.push({ upToMinor, rate });
  }

  if (component.active !== false && normalized.every((band) => band.rate.compare(0) === 0)) {
    warnings.push(issue('TAX_IS_ZERO', `“${component.name || component.code}” takes no tax, because every tax band is 0%. Enter the country’s tax bands`, { ...where, field: 'tax.bands' }));
  }

  return {
    rateScale: maxRateScale,
    bands: normalized.map((band) => ({
      upToMinor: band.upToMinor,
      rate: band.rate,
      rateScaled: band.rate.toScaledInteger(maxRateScale),
    })),
  };
}

function formulaFieldsOf(component) {
  if (component.kind === 'tax') {
    const fields = [];
    if (!isBlank(component.tax?.taxableFormula)) fields.push(['tax.taxableFormula', component.tax.taxableFormula]);
    if (!isBlank(component.tax?.exemptWhenFormula)) fields.push(['tax.exemptWhenFormula', component.tax.exemptWhenFormula]);
    return fields;
  }
  return isBlank(component.formula) ? [] : [['formula', component.formula]];
}

function findCycle(nodes, edges) {
  // edges: node -> Set(dependencies). Returns one cycle path among `nodes`.
  const state = new Map();
  const stack = [];
  let found = null;

  function visit(node) {
    if (found) return;
    state.set(node, 'visiting');
    stack.push(node);
    for (const dependency of edges.get(node) || []) {
      if (!nodes.has(dependency) || found) continue;
      if (state.get(dependency) === 'visiting') {
        found = [...stack.slice(stack.indexOf(dependency)), dependency];
        return;
      }
      if (!state.has(dependency)) visit(dependency);
    }
    stack.pop();
    state.set(node, 'done');
  }

  for (const node of nodes) {
    if (!state.has(node)) visit(node);
    if (found) break;
  }
  return found;
}

function displayNode(node) {
  if (node === GROSS_NODE) return 'gross';
  if (node === GROSS_TAXABLE_NODE) return 'gross_taxable';
  return node;
}

/**
 * Save-time validation. Returns { valid, errors, warnings, plan }. Every error
 * names the offending component or input. `plan` is the evaluation plan the
 * engine uses (only meaningful when valid).
 */
function validateTemplate(template) {
  const errors = [];
  const warnings = [];
  const normalized = normalizeTemplate(template);

  if (!PAY_FREQUENCIES.includes(normalized.payFrequency)) {
    errors.push(issue('INVALID_TEMPLATE', `Pay frequency "${normalized.payFrequency}" is not supported. Choose monthly, every two weeks or weekly`, { field: 'payFrequency' }));
  }
  const startMonth = normalized.taxYear.startMonth;
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    errors.push(issue('INVALID_TEMPLATE', 'Tax year start month must be a whole number from 1 to 12', { field: 'taxYear.startMonth' }));
  }
  const { startDay } = normalized.taxYear;
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > MAX_START_DAY) {
    errors.push(issue('INVALID_TEMPLATE', `Tax year start day must be a whole number from 1 to ${MAX_START_DAY}`, { field: 'taxYear.startDay' }));
  }
  if (!isBlank(normalized.currency) && !/^[A-Z]{3}$/.test(normalized.currency)) {
    errors.push(issue('INVALID_TEMPLATE', `Currency "${normalized.currency}" must be a 3-letter ISO code`, { field: 'currency' }));
  }

  // Inputs
  const inputsByKey = new Map();
  normalized.inputs.forEach((input, index) => {
    const key = input.key;
    const where = { input: key ?? `#${index + 1}` };
    if (typeof key !== 'string' || !CODE_PATTERN.test(key)) {
      errors.push(issue('INVALID_INPUT_KEY', `Input "${key ?? `#${index + 1}`}" must start with a lowercase letter and use only a-z, 0-9 and _`, where));
      return;
    }
    if (RESERVED_NAMES.has(key)) {
      errors.push(issue('RESERVED_NAME', `Input "${key}" uses a reserved name`, where));
      return;
    }
    if (PAY_SETUP_COLUMN_NAMES.has(key)) {
      errors.push(issue('RESERVED_NAME', `Input "${key}" has the name of a pay setup import column. Choose another key`, where));
      return;
    }
    if (inputsByKey.has(key)) {
      errors.push(issue('DUPLICATE_INPUT_KEY', `Input "${key}" is defined more than once`, where));
      return;
    }
    if (!INPUT_TYPES.includes(input.type)) {
      errors.push(issue('INVALID_INPUT_TYPE', `Input "${key}" type must be one of ${INPUT_TYPES.join(', ')}`, where));
    }
    if (!INPUT_SCOPES.includes(input.scope)) {
      errors.push(issue('INVALID_INPUT_SCOPE', `Input "${key}" scope must be employee or run`, where));
    }
    if (input.type === 'select') {
      const values = (input.options || []).map((option) => option?.value);
      if (values.length === 0 || values.some(isBlank)) {
        errors.push(issue('INVALID_INPUT_OPTIONS', `Select input "${key}" needs options, each with a value`, where));
      } else if (new Set(values).size !== values.length) {
        errors.push(issue('INVALID_INPUT_OPTIONS', `Select input "${key}" has duplicate option values`, where));
      }
    }
    inputsByKey.set(key, input);
  });

  // Component codes
  const componentsByCode = new Map();
  normalized.components.forEach((component, index) => {
    const code = component.code;
    const where = { component: code ?? `#${index + 1}` };
    if (typeof code !== 'string' || !CODE_PATTERN.test(code)) {
      errors.push(issue('INVALID_CODE', `Component code "${code ?? `#${index + 1}`}" must start with a lowercase letter and use only a-z, 0-9 and _`, where));
      return;
    }
    if (RESERVED_NAMES.has(code)) {
      errors.push(issue('RESERVED_NAME', `Component "${code}" uses a reserved name`, where));
      return;
    }
    if (componentsByCode.has(code)) {
      errors.push(issue('DUPLICATE_CODE', `Component code "${code}" is used more than once`, where));
      return;
    }
    componentsByCode.set(code, component);
  });

  // Per-component config, formulas and references
  const taxConfigs = new Map();
  const edges = new Map();
  const activeCodes = new Set();
  for (const component of componentsByCode.values()) {
    const code = component.code;
    const where = { component: code };
    if (component.active) activeCodes.add(code);

    if (!COMPONENT_KINDS.includes(component.kind)) {
      errors.push(issue('INVALID_KIND', `Component "${code}" kind must be one of ${COMPONENT_KINDS.join(', ')}`, where));
      continue;
    }
    if (component.kind === 'tax') {
      const config = validateTaxConfig(component, errors, warnings);
      if (config) taxConfigs.set(code, config);
      if (component.tax?.allowRefund && componentsByCode.has(`${code}_refund`)) {
        errors.push(issue('DUPLICATE_CODE', `Component "${code}_refund" clashes with the refund line of tax component "${code}"`, where));
      }
    } else if (isBlank(component.formula)) {
      errors.push(issue('MISSING_FORMULA', `Component "${code}" needs a formula`, { ...where, field: 'formula' }));
    }

    if (!ROUNDING_UNITS.includes(Number(component.rounding.unit))) {
      errors.push(issue('INVALID_ROUNDING', `Component "${code}" rounding unit must be 0.01 or 1`, { ...where, field: 'rounding.unit' }));
    }
    if (!ROUNDING_MODES.includes(component.rounding.mode)) {
      errors.push(issue('INVALID_ROUNDING', `Component "${code}" rounding mode must be half_up`, { ...where, field: 'rounding.mode' }));
    }

    const remittance = toPlain(component.remittance);
    if (remittance && !isBlank(remittance.payee)) {
      if (!REMITTANCE_PAYEE_TYPES.includes(remittance.payee)) {
        errors.push(issue('INVALID_REMITTANCE', `Component "${code}" remittance payee must be fixed or employee_input`, where));
      } else if (isBlank(remittance.value)) {
        errors.push(issue('INVALID_REMITTANCE', `Component "${code}" remittance needs a payee value`, where));
      } else if (remittance.payee === 'employee_input' && !inputsByKey.has(remittance.value)) {
        errors.push(issue('INVALID_REMITTANCE', `Component "${code}" remittance payee input "${remittance.value}" does not exist`, where));
      }
      if (!isBlank(remittance.employeeIdInput) && !inputsByKey.has(remittance.employeeIdInput)) {
        errors.push(issue('INVALID_REMITTANCE', `Component "${code}" remittance employee ID input "${remittance.employeeIdInput}" does not exist`, where));
      }
    }

    const dependencies = new Set();
    for (const [field, expression] of formulaFieldsOf(component)) {
      let analysis;
      try {
        analysis = analyzeFormula(expression);
      } catch (error) {
        errors.push(issue('PARSE_ERROR', `Component "${code}" ${field} cannot be parsed: ${error.message}`, { ...where, field }));
        continue;
      }
      for (const callee of analysis.calls) {
        if (!FORMULA_FUNCTIONS.includes(callee)) {
          errors.push(issue('UNKNOWN_FUNCTION', `Component "${code}" ${field} uses unknown function "${callee}"`, { ...where, field }));
        }
      }
      for (const path of analysis.identifiers) {
        const name = path.join('.');
        const root = path[0];
        const unknown = () => errors.push(issue('UNKNOWN_IDENTIFIER', `Component "${code}" ${field} references unknown name "${name}"`, { ...where, field, identifier: name }));
        if (root === 'period') {
          if (path.length !== 2 || !PERIOD_FIELDS.includes(path[1])) unknown();
        } else if (root === 'ytd') {
          if (path.length !== 2 || !componentsByCode.has(path[1])) unknown();
        } else if (path.length > 1) {
          unknown();
        } else if (root === 'gross') {
          dependencies.add(GROSS_NODE);
        } else if (root === 'gross_taxable') {
          dependencies.add(GROSS_TAXABLE_NODE);
        } else if (componentsByCode.has(root) && root !== code) {
          const target = componentsByCode.get(root);
          if (target.active) {
            dependencies.add(root);
          } else if (component.active) {
            warnings.push(issue('INACTIVE_REFERENCE', `Component "${code}" references inactive component "${root}", which counts as 0`, { ...where, field }));
          }
        } else if (inputsByKey.has(root)) {
          // An input (including a component that reads the input of its own name).
        } else if (root === code) {
          errors.push(issue('CYCLE', `Component "${code}" ${field} references itself`, { ...where, field, cycle: [code, code] }));
        } else {
          unknown();
        }
      }
    }
    edges.set(code, dependencies);
  }

  // Dependency order (Kahn's algorithm, ties broken by display order)
  let order = [];
  {
    const activeComponents = normalized.components.filter((component) => component.active && componentsByCode.get(component.code) === component);
    const earningCodes = activeComponents.filter((component) => component.kind === 'earning').map((component) => component.code);
    edges.set(GROSS_NODE, new Set(earningCodes));
    edges.set(GROSS_TAXABLE_NODE, new Set(activeComponents
      .filter((component) => component.kind === 'earning' && component.taxable !== false)
      .map((component) => component.code)));
    const nodes = new Set([GROSS_NODE, GROSS_TAXABLE_NODE, ...activeComponents.map((component) => component.code)]);
    const rank = (node) => (node.startsWith('$') ? -1 : componentsByCode.get(node).rank);

    const remaining = new Map();
    const dependents = new Map();
    for (const node of nodes) {
      const dependencies = [...(edges.get(node) || [])].filter((dependency) => nodes.has(dependency));
      remaining.set(node, dependencies.length);
      dependencies.forEach((dependency) => {
        if (!dependents.has(dependency)) dependents.set(dependency, []);
        dependents.get(dependency).push(node);
      });
    }
    const ready = [...nodes].filter((node) => remaining.get(node) === 0);
    while (ready.length > 0) {
      ready.sort((left, right) => rank(left) - rank(right));
      const node = ready.shift();
      order.push(node);
      for (const dependent of dependents.get(node) || []) {
        remaining.set(dependent, remaining.get(dependent) - 1);
        if (remaining.get(dependent) === 0) ready.push(dependent);
      }
    }
    if (order.length !== nodes.size) {
      const stuck = new Set([...nodes].filter((node) => !order.includes(node)));
      const cycle = (findCycle(stuck, edges) || [...stuck]).map(displayNode);
      const named = cycle.find((node) => componentsByCode.has(node)) || cycle[0];
      errors.push(issue('CYCLE', `Component "${named}" is part of a dependency cycle: ${cycle.join(' → ')}`, { component: named, cycle }));
      order = [];
    }
  }
  if (errors.length > 0) order = [];

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    plan: { template: normalized, order, componentsByCode, inputsByKey, taxConfigs },
  };
}

// ---------------------------------------------------------------------------
// Calculation
// ---------------------------------------------------------------------------

function resolvePeriod(period, template, errors) {
  const year = Number(period?.year);
  const month = Number(period?.month);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    errors.push(issue('INVALID_PERIOD', 'Period needs a whole-number year and a month from 1 to 12'));
    return null;
  }
  return {
    year, month, endDate: payPeriods.toDate(period.endDate),
    perYear: payPeriods.periodsPerYear(template.payFrequency),
    ...payPeriods.taxPosition(period, template),
  };
}

function resolveInputs(plan, employeeInputs, runInputs, errors, warnings) {
  const values = {};
  const employeeSource = employeeInputs || {};
  const runSource = runInputs || {};
  for (const input of plan.inputsByKey.values()) {
    const key = input.key;
    const source = input.scope === 'run' ? runSource : employeeSource;
    const otherSource = input.scope === 'run' ? employeeSource : runSource;
    let raw = source[key];
    if (isBlank(raw) && !isBlank(otherSource[key])) {
      warnings.push(issue('INPUT_SCOPE_IGNORED', `Input "${key}" is a ${input.scope}-scope input; the value given at the other scope was ignored`, { input: key }));
    }
    if (isBlank(raw)) raw = input.defaultValue;
    if (isBlank(raw)) {
      if (input.required) {
        errors.push(issue('MISSING_REQUIRED_INPUT', `Required input "${key}" has no value`, { input: key }));
      }
      values[key] = input.type === 'money' || input.type === 'number' ? 0 : null;
      continue;
    }

    if (input.type === 'money') {
      try {
        const { minor, lostPrecision } = parseAmountToMinor(raw, `Input "${key}"`);
        if (lostPrecision) {
          warnings.push(issue('INPUT_ROUNDED', `Input "${key}" had more than 2 decimal places and was rounded to ${minorToString(minor)}`, { input: key }));
        }
        values[key] = minorToNumber(minor);
      } catch (error) {
        errors.push(issue('INVALID_INPUT', `Input "${key}" must be an amount`, { input: key }));
        values[key] = 0;
      }
    } else if (input.type === 'number') {
      const number = Number(raw);
      if (!Number.isFinite(number)) {
        errors.push(issue('INVALID_INPUT', `Input "${key}" must be a number`, { input: key }));
        values[key] = 0;
      } else {
        values[key] = number;
      }
    } else if (input.type === 'select') {
      const value = String(raw);
      if (!(input.options || []).some((option) => String(option.value) === value)) {
        errors.push(issue('INVALID_INPUT', `Input "${key}" value "${value}" is not one of its options`, { input: key }));
      }
      values[key] = value;
    } else {
      values[key] = String(raw);
    }
  }
  return values;
}

function resolveYtd(plan, ytd, errors) {
  const components = {};
  const taxable = {};
  const read = (bucket, code) => {
    const raw = ytd?.[bucket]?.[code];
    if (isBlank(raw)) return 0n;
    try {
      return parseAmountToMinor(raw, `YTD ${bucket}.${code}`).minor;
    } catch (error) {
      errors.push(issue('INVALID_YTD', `YTD ${bucket} for "${code}" is not an amount`, { component: code }));
      return 0n;
    }
  };
  for (const code of plan.componentsByCode.keys()) {
    components[code] = read('components', code);
    if (plan.taxConfigs.has(code)) taxable[code] = read('taxable', code);
  }
  return { components, taxable };
}

function resolveOpening(openingYtd, periodInfo, errors, warnings) {
  if (!openingYtd || typeof openingYtd !== 'object') return null;
  if (!isBlank(openingYtd.taxYear) && Number(openingYtd.taxYear) !== periodInfo.taxYear) {
    warnings.push(issue('OPENING_YTD_IGNORED', `Opening YTD is for tax year ${openingYtd.taxYear}, not ${periodInfo.taxYear}, so it was ignored`));
    return null;
  }
  const amount = (field) => {
    if (isBlank(openingYtd[field])) return 0n;
    try {
      return parseAmountToMinor(openingYtd[field], `Opening YTD ${field}`).minor;
    } catch (error) {
      errors.push(issue('INVALID_OPENING_YTD', `Opening YTD ${field} is not an amount`));
      return 0n;
    }
  };
  const opening = {
    periods: isBlank(openingYtd.periods) ? null : Number(openingYtd.periods),
    taxable: amount('taxable'),
    tax: amount('tax'),
  };
  // A profile's default opening YTD is all zeros: that means "no prior
  // employer", so periods count from employment start, not tax-year start.
  if (!opening.periods && opening.taxable === 0n && opening.tax === 0n) return null;
  return opening;
}

/** First period index (1..P) in this tax year for which the employee is paid. */
function employmentStartIndex(employment, periodInfo, template, errors) {
  const startDate = employment?.startDate;
  if (isBlank(startDate)) return 1;
  const date = startDate instanceof Date ? startDate : new Date(startDate);
  if (Number.isNaN(date.getTime())) {
    errors.push(issue('INVALID_EMPLOYMENT', 'Employment start date is not a valid date'));
    return 1;
  }
  const { taxYear: startTaxYear, index } = payPeriods.taxPositionOfDate(date, template);
  const startsAfterPeriod = periodInfo.endDate && date.getTime() > periodInfo.endDate.getTime();
  if (startTaxYear < periodInfo.taxYear && !startsAfterPeriod) return 1;
  if (startsAfterPeriod || startTaxYear > periodInfo.taxYear || index > periodInfo.index) {
    errors.push(issue('NOT_YET_EMPLOYED', 'Employment starts after this pay period'));
    return periodInfo.index;
  }
  return index;
}

/**
 * Exact band tax. Compares `amount` against thresholds multiplied by
 * `multiplier`, returning the numerator of tax x (100 x 10^rateScale).
 */
function bandTaxNumerator(amount, config, multiplier) {
  let lower = 0n;
  let numerator = 0n;
  const breakdown = [];
  for (const band of config.bands) {
    const upper = band.upToMinor === null ? null : band.upToMinor * multiplier;
    const top = upper === null ? amount : (amount < upper ? amount : upper);
    const width = top > lower ? top - lower : 0n;
    const bandNumerator = width * band.rateScaled;
    numerator += bandNumerator;
    breakdown.push({ lower, upper, width, bandNumerator, rate: band.rate });
    if (upper !== null) lower = upper;
  }
  return { numerator, breakdown };
}

function evaluateNumber(expression, context, options) {
  const value = formulaEngine.evaluate(expression, context, options);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    const shown = typeof value === 'number' ? String(value) : (value === undefined ? 'nothing' : JSON.stringify(value));
    throw new Error(`result is ${shown}, not a finite number`);
  }
  return value;
}

function referencedValues(expression, context) {
  const values = {};
  for (const path of analyzeFormula(expression).identifiers) {
    values[path.join('.')] = path.reduce((current, key) => (current === null || current === undefined ? undefined : current[key]), context);
  }
  return values;
}

function remittanceFor(component, inputValues) {
  const remittance = toPlain(component.remittance);
  if (!remittance || isBlank(remittance.payee)) return { remittancePayee: null, remittanceEmployeeId: null };
  const payee = remittance.payee === 'fixed' ? remittance.value : inputValues[remittance.value];
  const employeeId = isBlank(remittance.employeeIdInput) ? null : inputValues[remittance.employeeIdInput];
  return {
    remittancePayee: isBlank(payee) ? null : String(payee),
    remittanceEmployeeId: isBlank(employeeId) ? null : String(employeeId),
  };
}

function calculateTax({ component, config, taxableMinor, exempt, periodInfo, startIndex, opening, ytdState, unitMinor }) {
  const P = BigInt(periodInfo.perYear);
  const divisor = 100n * (10n ** BigInt(config.rateScale)) * P;
  const method = component.tax.method;
  const trace = { method, periodsPerYear: periodInfo.perYear, exempt };

  if (exempt) {
    return { taxMinor: 0n, signedTaxMinor: 0n, trace: { ...trace, result: '0.00' } };
  }

  let amount;
  let multiplier;
  let displayDivisor;
  let priorTaxMinor = 0n;
  if (method === 'annualized') {
    amount = taxableMinor * P;
    multiplier = 1n;
    displayDivisor = 1n;
    trace.annualizedTaxable = minorToString(amount);
  } else {
    const n = opening ? periodInfo.index : periodInfo.index - startIndex + 1;
    const priorTaxableMinor = ytdState.taxable[component.code] + (opening ? opening.taxable : 0n);
    priorTaxMinor = ytdState.components[component.code] + (opening ? opening.tax : 0n);
    const cumulativeTaxable = priorTaxableMinor + taxableMinor;
    amount = cumulativeTaxable * P;
    multiplier = BigInt(n);
    displayDivisor = P;
    Object.assign(trace, {
      n,
      bandScale: `${n}/${periodInfo.perYear}`,
      ytdTaxable: minorToString(ytdState.taxable[component.code]),
      ytdTax: minorToString(ytdState.components[component.code]),
      openingTaxable: opening ? minorToString(opening.taxable) : null,
      openingTax: opening ? minorToString(opening.tax) : null,
      cumulativeTaxable: minorToString(cumulativeTaxable),
      priorTax: minorToString(priorTaxMinor),
    });
  }

  const { numerator, breakdown } = bandTaxNumerator(amount, config, multiplier);
  const bandDivisor = 100n * (10n ** BigInt(config.rateScale)) * displayDivisor;
  trace.bands = breakdown.map((band) => ({
    from: minorToString(divRoundHalfUp(band.lower, displayDivisor)),
    upTo: band.upper === null ? null : minorToString(divRoundHalfUp(band.upper, displayDivisor)),
    rate: band.rate.toString(),
    amountInBand: minorToString(divRoundHalfUp(band.width, displayDivisor)),
    tax: minorToString(divRoundHalfUp(band.bandNumerator, bandDivisor)),
  }));

  let signedTaxMinor;
  if (method === 'annualized') {
    trace.annualTax = minorToString(divRoundHalfUp(numerator, divisor / P));
    signedTaxMinor = roundRationalToUnit(numerator, divisor, unitMinor);
  } else {
    trace.taxDueToDate = minorToString(divRoundHalfUp(numerator, divisor));
    signedTaxMinor = roundRationalToUnit(numerator - priorTaxMinor * divisor, divisor, unitMinor);
  }

  let taxMinor = signedTaxMinor;
  let refundMinor = 0n;
  let ytdTaxMinor = signedTaxMinor;
  if (signedTaxMinor < 0n) {
    taxMinor = 0n;
    if (method === 'cumulative' && component.tax.allowRefund) {
      refundMinor = -signedTaxMinor;
      trace.refund = minorToString(refundMinor);
    } else {
      ytdTaxMinor = 0n;
      trace.clampedFrom = minorToString(signedTaxMinor);
    }
  }
  trace.result = minorToString(taxMinor);
  return { taxMinor, refundMinor, signedTaxMinor: ytdTaxMinor, trace };
}

/**
 * calculate({ template, employeeInputs, runInputs, ytd, period, employment, openingYtd })
 *   -> { lines, totals, warnings, errors }
 *
 * - template: PayTemplate document or plain object.
 * - employeeInputs / runInputs: { [inputKey]: value } for employee- and run-scope inputs.
 * - ytd: { components: { [code]: amount }, taxable: { [taxCode]: amount } } from locked payslips.
 * - period: { year, month }, plus { paymentDate, endDate } when pay is not monthly or the tax year starts mid-month.
 * - employment: { startDate } (optional).
 * - openingYtd: { taxYear, periods, taxable, tax } prior-employer figures (optional).
 *
 * `errors` are blocking for this employee. When `errors` is non-empty because
 * the template or inputs are invalid, `lines` may be empty and `totals` null.
 */
function calculate({ template, employeeInputs, runInputs, ytd, period, employment, openingYtd } = {}) {
  const result = { lines: [], totals: null, warnings: [], errors: [] };
  const validation = validateTemplate(template);
  result.warnings.push(...validation.warnings);
  if (!validation.valid) {
    result.errors.push(...validation.errors);
    return result;
  }
  const { plan } = validation;
  const periodInfo = resolvePeriod(period, plan.template, result.errors);
  if (!periodInfo) return result;
  const inputValues = resolveInputs(plan, employeeInputs, runInputs, result.errors, result.warnings);
  const ytdState = resolveYtd(plan, ytd, result.errors);
  const opening = resolveOpening(openingYtd, periodInfo, result.errors, result.warnings);
  const startIndex = employmentStartIndex(employment, periodInfo, plan.template, result.errors);
  if (opening && opening.periods !== null && employment?.startDate && opening.periods !== startIndex - 1) {
    result.warnings.push(issue('OPENING_YTD_PERIODS_MISMATCH', `Opening YTD covers ${opening.periods} periods but employment starts in period ${startIndex} of the tax year`));
  }
  if (result.errors.length > 0) return result;

  const ytdContext = {};
  for (const [code, minor] of Object.entries(ytdState.components)) ytdContext[code] = minorToNumber(minor);
  // Null prototype: a name can only resolve to something this engine put here.
  const context = Object.assign(Object.create(null), inputValues, {
    period: { month: periodInfo.month, index: periodInfo.index, year: periodInfo.year, per_year: periodInfo.perYear },
    ytd: ytdContext,
  });
  // A turned-off component counts as 0 everywhere, even where an input has the
  // same name (e.g. an inactive `housing` must not feed pension).
  for (const component of plan.componentsByCode.values()) {
    if (!component.active) context[component.code] = 0;
  }

  const amounts = new Map();
  const lineByCode = new Map();
  const refundLines = [];
  let grossMinor = 0n;
  let grossTaxableMinor = 0n;

  for (const node of plan.order) {
    if (node === GROSS_NODE || node === GROSS_TAXABLE_NODE) {
      const taxableOnly = node === GROSS_TAXABLE_NODE;
      let sum = 0n;
      for (const component of plan.template.components) {
        if (component.active && component.kind === 'earning' && (!taxableOnly || component.taxable !== false)) {
          sum += amounts.get(component.code);
        }
      }
      if (taxableOnly) grossTaxableMinor = sum; else grossMinor = sum;
      context[taxableOnly ? 'gross_taxable' : 'gross'] = minorToNumber(sum);
      continue;
    }

    const component = plan.componentsByCode.get(node);
    const unitMinor = unitToMinor(component.rounding.unit);
    const line = {
      code: component.code,
      name: component.name || component.code,
      kind: component.kind,
      amount: 0,
      amountMinor: 0,
      base: null,
      baseMinor: null,
      formula: component.kind === 'tax' ? component.tax.taxableFormula : component.formula,
      ...(component.kind === 'earning' ? { taxable: component.taxable !== false } : {}),
      showOnPayslip: component.showOnPayslip,
      sortOrder: component.rank,
      ...remittanceFor(component, inputValues),
      trace: null,
    };

    const divisionsByZero = [];
    const evaluationOptions = {
      onDivisionByZero: ({ operator }) => divisionsByZero.push(operator),
    };
    try {
      if (component.kind === 'tax') {
        const config = plan.taxConfigs.get(component.code);
        const taxableExpression = component.tax.taxableFormula;
        const rawTaxable = evaluateNumber(taxableExpression, context, evaluationOptions);
        const taxableMinor = floatToMinor(rawTaxable, 1n);
        let exempt = false;
        let exemptValues = null;
        if (!isBlank(component.tax.exemptWhenFormula)) {
          exempt = !!formulaEngine.evaluate(component.tax.exemptWhenFormula, context, evaluationOptions);
          exemptValues = referencedValues(component.tax.exemptWhenFormula, context);
        }
        const tax = calculateTax({ component, config, taxableMinor, exempt, periodInfo, startIndex, opening, ytdState, unitMinor });
        line.amountMinor = Number(tax.taxMinor);
        line.amount = minorToNumber(tax.taxMinor);
        line.base = minorToNumber(taxableMinor);
        line.baseMinor = Number(taxableMinor);
        line.ytd = { taxable: minorToNumber(taxableMinor), tax: minorToNumber(tax.signedTaxMinor) };
        line.trace = {
          taxableFormula: taxableExpression,
          taxableValues: referencedValues(taxableExpression, context),
          rawTaxable,
          taxable: minorToString(taxableMinor),
          exemptWhenFormula: component.tax.exemptWhenFormula || null,
          exemptValues,
          rounding: component.rounding,
          ...tax.trace,
        };
        amounts.set(component.code, tax.taxMinor);
        context[component.code] = minorToNumber(tax.taxMinor);
        if (tax.trace.clampedFrom) {
          result.warnings.push(issue('TAX_CLAMPED', `Tax "${component.code}" worked out at ${tax.trace.clampedFrom}; refunds are off, so it was set to 0.00`, { component: component.code }));
        }
        if (tax.refundMinor > 0n) {
          refundLines.push({
            code: `${component.code}_refund`,
            name: `${line.name} refund`,
            kind: 'earning',
            amount: minorToNumber(tax.refundMinor),
            amountMinor: Number(tax.refundMinor),
            base: null,
            baseMinor: null,
            formula: null,
            taxable: false,
            refundOf: component.code,
            showOnPayslip: true,
            sortOrder: component.rank,
            remittancePayee: line.remittancePayee,
            remittanceEmployeeId: line.remittanceEmployeeId,
            trace: { refundOf: component.code, refund: minorToString(tax.refundMinor) },
          });
        }
      } else {
        const raw = evaluateNumber(component.formula, context, evaluationOptions);
        const minor = floatToMinor(raw, unitMinor);
        line.amountMinor = Number(minor);
        line.amount = minorToNumber(minor);
        // QA M2: a "base times rate" line (pension, NHF, NSITF, ITF) records
        // its base for the remittance schedules; other shapes keep null.
        const rateBase = formulaEngine.rateBase(component.formula, context);
        if (rateBase !== null) {
          const baseMinor = floatToMinor(rateBase, 1n);
          line.base = minorToNumber(baseMinor);
          line.baseMinor = Number(baseMinor);
        }
        line.trace = {
          formula: component.formula,
          values: referencedValues(component.formula, context),
          raw,
          rounding: component.rounding,
          result: minorToString(minor),
        };
        amounts.set(component.code, minor);
        context[component.code] = minorToNumber(minor);
      }
    } catch (error) {
      result.errors.push(issue('FORMULA_ERROR', `Component "${component.code}" could not be calculated: ${error.message}`, { component: component.code }));
      amounts.set(component.code, 0n);
      context[component.code] = 0;
    }
    if (divisionsByZero.length > 0) {
      const warning = issue('DIVISION_BY_ZERO', `Component "${component.code}" divided by zero ${divisionsByZero.length === 1 ? 'once' : `${divisionsByZero.length} times`}; each such division counted as 0`, { component: component.code });
      line.warnings = [warning];
      result.warnings.push(warning);
    }
    lineByCode.set(component.code, line);
  }

  // Lines in display order; a refund line follows its tax line.
  for (const component of plan.template.components) {
    if (!lineByCode.has(component.code)) continue;
    result.lines.push(lineByCode.get(component.code));
    const refund = refundLines.find((line) => line.refundOf === component.code);
    if (refund) result.lines.push(refund);
  }

  let deductionsMinor = 0n;
  let taxMinor = 0n;
  let employerContributionsMinor = 0n;
  for (const component of plan.template.components) {
    if (!component.active) continue;
    const minor = amounts.get(component.code) || 0n;
    if (component.kind === 'deduction') deductionsMinor += minor;
    if (component.kind === 'tax') taxMinor += minor;
    if (component.kind === 'employer_cost') employerContributionsMinor += minor;
  }
  const refundsMinor = refundLines.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
  const netMinor = grossMinor + refundsMinor - deductionsMinor - taxMinor;
  const employerCostMinor = grossMinor + employerContributionsMinor;

  const minor = {
    gross: grossMinor,
    grossTaxable: grossTaxableMinor,
    refunds: refundsMinor,
    deductions: deductionsMinor,
    tax: taxMinor,
    net: netMinor,
    employerContributions: employerContributionsMinor,
    employerCost: employerCostMinor,
  };
  result.totals = {
    currency: plan.template.currency || null,
    period: { year: periodInfo.year, month: periodInfo.month, index: periodInfo.index, taxYear: periodInfo.taxYear },
    ...Object.fromEntries(Object.entries(minor).map(([key, value]) => [key, minorToNumber(value)])),
    minor: Object.fromEntries(Object.entries(minor).map(([key, value]) => [key, Number(value)])),
  };

  if (netMinor < 0n) {
    result.errors.push(issue('NEGATIVE_NET', `Net pay is ${minorToString(netMinor)}; deductions and tax exceed pay, so this employee cannot be paid in this run`));
  }

  return result;
}

module.exports = {
  calculate,
  validateTemplate,
  analyzeFormula,
  PERIODS_PER_YEAR,
  COMPONENT_KINDS,
  INPUT_TYPES,
  INPUT_SCOPES,
  TAX_METHODS,
  ROUNDING_UNITS,
  RESERVED_NAMES,
  PAY_SETUP_COLUMN_NAMES,
  CODE_PATTERN,
  // Exposed for focused unit tests of the money helpers.
  _internal: { divRoundHalfUp, roundRationalToUnit, floatToMinor, parseAmountToMinor, minorToString, bandTaxNumerator },
};
