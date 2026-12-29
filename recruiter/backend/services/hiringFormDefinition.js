// The hiring request form: what a form may contain, the default one, and how
// answers are checked against it. No database here. Every organization edits
// its own copy, and answers are stored against field ids, which never change
// meaning once published.

const FIELD_TYPES = ['short_text', 'long_text', 'number', 'currency', 'date', 'dropdown', 'multi_select', 'radio', 'checkbox', 'file', 'employee', 'department'];
const CHOICE_TYPES = ['dropdown', 'multi_select', 'radio'];
const TEXT_TYPES = ['short_text', 'long_text'];
const FORMATS = ['', 'email', 'phone', 'url'];
const PAY_PERIODS = ['hourly', 'monthly', 'annually'];
const APPROVERS = ['reviewers', 'line_manager', 'people'];
const LIMITS = { sections: 20, fields: 100, options: 60, steps: 6, people: 10, files: 5 };

// Fields the rest of the product depends on. They can be renamed, explained and
// moved, but not removed, made optional or turned into something else.
const CRITICAL = { job_title: 'short_text', department: 'department', employment_type: 'dropdown', openings: 'number', business_justification: 'long_text' };
// Filled in by Seemplify when the request is sent.
const AUTOMATIC = { requested_by: 'employee', requested_on: 'date' };

const field = (id, type, label, extra = {}) => ({ id, type, label, required: false, ...extra });
const choice = (id, type, label, options, extra) => field(id, type, label, { options, ...extra });

/** The company's "Employee Requisition / Hiring Need Form", section by section. */
function defaultDefinition() {
  return normalizeDefinition({
    sections: [
      { id: 'request_details', title: 'Request details', audience: 'requester', fields: [
        field('requested_by', 'employee', 'Requested by', { required: true }),
        field('requested_on', 'date', 'Date of request', { required: true }),
        field('department', 'department', 'Department', { required: true }),
        field('reports_to', 'employee', 'Reports to', { required: true, help: 'Who the new person will report to.' }),
        choice('priority', 'radio', 'Priority', ['Urgent', 'High', 'Normal'], { required: true })
      ] },
      { id: 'position', title: 'Position', audience: 'requester', fields: [
        field('job_title', 'short_text', 'Job title', { required: true }),
        choice('employment_type', 'dropdown', 'Employment type', ['Full-time', 'Part-time', 'Contract', 'Fractional / Retainer', 'Internship'], { required: true }),
        field('openings', 'number', 'Number of positions', { required: true, validation: { min: 1, max: 500, integer: true } }),
        field('start_date', 'date', 'Proposed start date', { required: true, validation: { notPast: true } }),
        field('contract_duration', 'short_text', 'Contract duration', { help: 'Only if the role is not permanent.', placeholder: '6 months' })
      ] },
      { id: 'justification', title: 'Reason and justification', audience: 'requester', fields: [
        choice('reason_for_hire', 'radio', 'Reason for hire', ['New role', 'Replacement', 'Expansion', 'Project-based'], { required: true }),
        field('business_justification', 'long_text', 'Business justification', { required: true, help: '2 to 3 sentences: the gap this fills, and the impact if the role stays unfilled.' })
      ] },
      { id: 'requirements', title: 'Role requirements', audience: 'requester', fields: [
        field('must_have', 'long_text', 'Must-have skills and experience', { required: true }),
        field('key_outputs', 'long_text', 'Key outputs or KPIs for the first 90 days', { required: true }),
        field('nice_to_have', 'long_text', 'Nice-to-have skills and experience'),
        field('tools', 'long_text', 'Tools and systems used')
      ] },
      { id: 'budget', title: 'Budget', audience: 'requester', fields: [
        field('compensation', 'currency', 'Compensation range', { required: true, currency: 'NGN', range: true, period: 'monthly', help: 'For example, 250,000 to 350,000 a month.' }),
        field('other_benefits', 'long_text', 'Other benefits or allowances'),
        choice('pay_structure', 'dropdown', 'Pay structure', ['Salary', 'Per deliverable', 'Retainer', 'Hourly'], { required: true })
      ] },
      { id: 'hr_use', title: 'HR use only', audience: 'hr', description: 'HR fills this in after the request arrives. The person who asked does not see it.', fields: [
        field('hr_date_received', 'date', 'Date received'),
        field('hr_interview_panel', 'employee', 'Interview panel', { multiple: true }),
        choice('hr_job_description', 'radio', 'Job description attached', ['Yes', 'No']),
        choice('hr_assessment', 'dropdown', 'Assessment', ['Task-based', 'Case study', 'Technical test', 'None']),
        field('hr_sourcing', 'long_text', 'Sourcing channels')
      ] }
    ],
    // The person asking signs by sending the request. HR decides next. A company
    // that also wants a director's decision adds a step and names the person.
    approvalSteps: [{ id: 'hr_lead', name: 'HR lead', approver: 'reviewers' }]
  });
}

const refuse = (message, details) => Object.assign(new Error(message), { statusCode: 400, code: 'HIRING_FORM_INVALID', details });
const text = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '').replace(/\r\n/g, '\n').trim().slice(0, max);
const isId = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{1,63}$/.test(value) && !['constructor', 'prototype'].includes(value);
const limit = (value) => (value === '' || value === null || value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value));
const fieldsOf = (definition, audience) => definition.sections.filter((section) => !audience || section.audience === audience).flatMap((section) => section.fields);

function normalizeValidation(type, raw = {}) {
  const rules = {};
  const keep = (key, value) => { if (value !== undefined && value !== '' && value !== false) rules[key] = value; };
  if (TEXT_TYPES.includes(type)) {
    keep('minLength', limit(raw.minLength)); keep('maxLength', limit(raw.maxLength));
    if (type === 'short_text' && FORMATS.includes(raw.format)) keep('format', raw.format);
  }
  if (type === 'number' || type === 'currency') { keep('min', limit(raw.min)); keep('max', limit(raw.max)); keep('integer', type === 'number' && raw.integer === true); }
  if (type === 'date') keep('notPast', raw.notPast === true);
  if (type === 'file') keep('maxFiles', limit(raw.maxFiles));
  return rules;
}

/** Keeps only what a form may contain, so nothing unexpected is ever stored. */
function normalizeDefinition(input = {}) {
  const sections = (Array.isArray(input.sections) ? input.sections : []).map((section) => ({
    id: String(section?.id || ''),
    title: text(section?.title, 120),
    description: text(section?.description, 500),
    audience: section?.audience === 'hr' ? 'hr' : 'requester',
    fields: (Array.isArray(section?.fields) ? section.fields : []).map((item) => {
      const type = String(item?.type || '');
      const critical = Object.hasOwn(CRITICAL, item?.id);
      return {
        id: String(item?.id || ''), type,
        label: text(item?.label, 160), help: text(item?.help, 500), placeholder: text(item?.placeholder, 160),
        required: critical || Object.hasOwn(AUTOMATIC, item?.id) || item?.required === true,
        validation: normalizeValidation(type, item?.validation || {}),
        ...(CHOICE_TYPES.includes(type) && { options: (Array.isArray(item?.options) ? item.options : []).map((option) => text(option, 120)).filter(Boolean) }),
        ...(type === 'employee' && { multiple: item?.multiple === true && !critical && !Object.hasOwn(AUTOMATIC, item?.id) }),
        ...(type === 'currency' && {
          currency: /^[A-Z]{3}$/.test(item?.currency) ? item.currency : 'NGN', range: item?.range === true,
          period: PAY_PERIODS.includes(item?.period) ? item.period : 'monthly'
        }),
        ...(critical && { critical: true }),
        ...(Object.hasOwn(AUTOMATIC, item?.id) && { automatic: true })
      };
    })
  }));
  const approvalSteps = (Array.isArray(input.approvalSteps) ? input.approvalSteps : []).map((step) => ({
    id: String(step?.id || ''), name: text(step?.name, 80), approver: String(step?.approver || ''),
    people: step?.approver === 'people' ? [...new Set((Array.isArray(step.people) ? step.people : []).map((person) => String(person?.id || person || '')).filter(Boolean))] : []
  }));
  return { sections, approvalSteps };
}

/**
 * Checks a form before it is saved or published. `usedTypes` maps every field id
 * published before to its type, so an old answer can never be read as something else.
 */
function assertDefinition(definition, { usedTypes = {}, publishing = false } = {}) {
  const { sections, approvalSteps } = definition;
  const fields = fieldsOf(definition);
  if (!sections.length) throw refuse('Add at least one section.');
  if (sections.length > LIMITS.sections || fields.length > LIMITS.fields) throw refuse(`A form can have up to ${LIMITS.sections} sections and ${LIMITS.fields} questions.`);
  const seen = new Set();
  for (const item of [...sections, ...fields]) {
    if (!isId(item.id)) throw refuse('A section or question has no valid id.');
    if (seen.has(item.id)) throw refuse('Two parts of the form share the same id.');
    seen.add(item.id);
  }
  for (const item of fields) {
    const name = item.label || 'A question';
    if (!FIELD_TYPES.includes(item.type)) throw refuse(`${name}: choose what kind of answer it takes.`);
    if (Object.hasOwn(usedTypes, item.id) && usedTypes[item.id] !== item.type) throw refuse(`${name}: the answer type cannot change once the form has been published. Add a new question instead.`);
    if ((item.options?.length || 0) > LIMITS.options) throw refuse(`${name}: use up to ${LIMITS.options} options.`);
    if (item.options && new Set(item.options.map((option) => option.toLowerCase())).size !== item.options.length) throw refuse(`${name}: two options are the same.`);
    const { minLength, maxLength, min, max, maxFiles } = item.validation;
    if (minLength < 0 || maxLength < 1 || minLength > maxLength || min > max) throw refuse(`${name}: the smallest value must not be larger than the largest.`);
    if (maxFiles !== undefined && !(maxFiles >= 1 && maxFiles <= LIMITS.files)) throw refuse(`${name}: allow between 1 and ${LIMITS.files} files.`);
  }
  for (const [id, type] of Object.entries({ ...CRITICAL, ...AUTOMATIC })) {
    const found = fieldsOf(definition, 'requester').find((item) => item.id === id);
    if (!found) throw refuse('Requested by, date of request, job title, department, employment type, number of positions and business justification must stay on the form, in a section the requester sees.');
    if (found.type !== type) throw refuse(`${found.label}: the answer type cannot change.`);
  }
  if (!approvalSteps.length || approvalSteps.length > LIMITS.steps) throw refuse(`Add between 1 and ${LIMITS.steps} approval steps.`);
  const steps = new Set();
  for (const step of approvalSteps) {
    if (!isId(step.id) || steps.has(step.id)) throw refuse('Two approval steps share the same id.');
    steps.add(step.id);
    if (!APPROVERS.includes(step.approver)) throw refuse(`${step.name || 'An approval step'}: choose who decides.`);
    if (step.people.length > LIMITS.people) throw refuse(`${step.name}: name up to ${LIMITS.people} people.`);
  }
  if (!publishing) return;
  if (sections.some((section) => !section.title)) throw refuse('Give every section a title.');
  if (sections.some((section) => !section.fields.length)) throw refuse('Every section needs at least one question. Remove the empty ones.');
  if (fields.some((item) => !item.label)) throw refuse('Give every question a label.');
  for (const item of fields) if (item.options && item.options.length < (item.type === 'multi_select' ? 1 : 2)) throw refuse(`${item.label}: add the options people can choose from.`);
  for (const step of approvalSteps) {
    if (!step.name) throw refuse('Give every approval step a name.');
    if (step.approver === 'people' && !step.people.length) throw refuse(`${step.name}: name who decides.`);
  }
}

const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
const isEmpty = (value) => value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length);
const formats = {
  email: [/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@.]{2,24}$/, 'Enter an email address.'],
  phone: [/^\+?[\d ()-]{7,24}$/, 'Enter a phone number.'],
  url: [/^https?:\/\/[^\s]{3,2000}$/i, 'Enter a web address that starts with http:// or https://.']
};

function amount(raw, rules, { integer = false } = {}) {
  const cleaned = typeof raw === 'string' ? raw.replace(/,/g, '').trim() : raw;
  const value = Number(cleaned);
  if (cleaned === '' || typeof cleaned === 'boolean' || !Number.isFinite(value) || Math.abs(value) > 1e12) return { problem: 'Enter a number.' };
  if ((integer || rules.integer) && !Number.isInteger(value)) return { problem: 'Enter a whole number.' };
  if (rules.min !== undefined && value < rules.min) return { problem: `Enter ${rules.min} or more.` };
  if (rules.max !== undefined && value > rules.max) return { problem: `Enter ${rules.max} or less.` };
  return { value };
}

function readValue(item, raw, { people, departments, today }) {
  const rules = item.validation || {};
  if (TEXT_TYPES.includes(item.type)) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return { problem: 'Enter text.' };
    const value = String(raw).replace(/\r\n/g, '\n').trim();
    const longest = Math.min(rules.maxLength || Infinity, item.type === 'short_text' ? 300 : 10000);
    if (value.length > longest) return { problem: `Use up to ${longest} characters.` };
    if (value && rules.minLength && value.length < rules.minLength) return { problem: `Use at least ${rules.minLength} characters.` };
    if (value && rules.format && !formats[rules.format][0].test(value)) return { problem: formats[rules.format][1] };
    return { value };
  }
  if (item.type === 'number') return amount(raw, rules);
  if (item.type === 'currency') {
    const lowest = { ...rules, min: Math.max(0, rules.min ?? 0) };
    if (!item.range) return amount(raw, lowest);
    if (typeof raw !== 'object') return { problem: 'Enter the lowest and highest amount.' };
    if (isEmpty(raw.min) && isEmpty(raw.max)) return { value: null };
    const from = amount(raw.min ?? '', lowest); const to = amount(raw.max ?? '', lowest);
    if (from.problem || to.problem) return { problem: isEmpty(raw.min) || isEmpty(raw.max) ? 'Enter the lowest and highest amount.' : from.problem || to.problem };
    return from.value > to.value ? { problem: 'The lowest amount must not be more than the highest.' } : { value: { min: from.value, max: to.value } };
  }
  if (item.type === 'date') {
    if (!isDay(String(raw))) return { problem: 'Enter a date.' };
    return rules.notPast && String(raw) < today ? { problem: 'Choose today or a later date.' } : { value: String(raw) };
  }
  if (item.type === 'dropdown' || item.type === 'radio') return item.options.includes(raw) ? { value: raw } : { problem: 'Choose one of the options.' };
  if (item.type === 'multi_select') {
    if (!Array.isArray(raw) || raw.some((option) => !item.options.includes(option))) return { problem: 'Choose from the options.' };
    return { value: item.options.filter((option) => raw.includes(option)) };
  }
  if (item.type === 'checkbox') return typeof raw === 'boolean' ? { value: raw } : { problem: 'Tick the box or leave it empty.' };
  // People and departments are looked up, so a name cannot be made up.
  const source = item.type === 'department' ? departments : people;
  const pick = (entry) => source.get(String(entry?.id ?? entry));
  if (item.multiple) {
    if (!Array.isArray(raw) || raw.length > 20) return { problem: 'Choose up to 20 people.' };
    const found = raw.map(pick);
    return found.every(Boolean) ? { value: [...new Map(found.map((entry) => [entry.id, entry])).values()] } : { problem: 'One of these people is no longer an employee.' };
  }
  const found = pick(raw);
  return found ? { value: found } : { problem: item.type === 'department' ? 'Choose a department from the list.' : 'Choose a current employee from the list.' };
}

/**
 * Checks answers against one version of the form. A draft may be incomplete, so
 * `complete` decides whether required questions must be answered.
 */
function checkAnswers(definition, answers, { audience = 'requester', complete = false, files = {}, people = new Map(), departments = new Map(), today = new Date().toISOString().slice(0, 10) } = {}) {
  const input = answers && typeof answers === 'object' && !Array.isArray(answers) ? answers : {};
  const fields = fieldsOf(definition, audience).filter((item) => !item.automatic);
  const values = {}; const errors = {};
  for (const id of Object.keys(input)) if (!fields.some((item) => item.id === id && item.type !== 'file')) errors[id] = 'This question is not on the form.';
  for (const item of fields) {
    if (item.type === 'file') {
      if (complete && item.required && !(Object.hasOwn(files, item.id) && files[item.id].length)) errors[item.id] = 'Add a file.';
      continue;
    }
    const raw = Object.hasOwn(input, item.id) ? input[item.id] : undefined;
    const result = isEmpty(raw) ? { value: null } : readValue(item, raw, { people, departments, today });
    if (result.problem) errors[item.id] = result.problem;
    else if (isEmpty(result.value)) { if (complete && item.required) errors[item.id] = item.type === 'checkbox' ? 'Tick this box to continue.' : 'This is required.'; }
    else values[item.id] = result.value;
  }
  return { values, errors };
}

/** Answers that still fit after the form changed. Anything else is asked again. */
function carryOver(definition, answers = {}) {
  const kept = {};
  for (const item of fieldsOf(definition, 'requester')) {
    if (item.automatic || item.type === 'file' || !Object.hasOwn(answers, item.id)) continue;
    const value = answers[item.id];
    if (CHOICE_TYPES.includes(item.type) && ![value].flat().every((option) => item.options.includes(option))) continue;
    if (item.type === 'currency' && (typeof value === 'object') !== item.range) continue;
    if (item.type === 'employee' && Array.isArray(value) !== item.multiple) continue;
    kept[item.id] = value;
  }
  return kept;
}

module.exports = { APPROVERS, CRITICAL, FIELD_TYPES, LIMITS, assertDefinition, carryOver, checkAnswers, defaultDefinition, fieldsOf, normalizeDefinition };
