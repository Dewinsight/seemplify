/**
 * SS-16 phase 3: pay setup validation and CSV handling (pure, no database).
 * Synthetic data only.
 */
const fs = require('fs');
const path = require('path');

const {
  validatePayInputs, validateOpeningYtd, missingRequiredInputs, maskValue,
} = require('../paySetupValidation');
const csv = require('../paySetupCsv');
const { STARTER_TEMPLATES } = require('../payTemplateStarters');

const NIGERIA = STARTER_TEMPLATES['ng-standard'].build();
const FIXTURE_A = {
  basic: '500000.00', housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA', rsa_pin: 'PEN000000000001',
};

describe('validatePayInputs (spec 4.3: required, type, select options)', () => {
  test('fixture A passes and money is stored as exact decimal strings', () => {
    const { values, errors } = validatePayInputs(NIGERIA, { ...FIXTURE_A, basic: 500000 });
    expect(errors).toEqual([]);
    expect(values).toMatchObject({ basic: '500000.00', housing: '300000.00', state_of_residence: 'LA' });
  });

  test('required inputs are named when missing', () => {
    const { errors } = validatePayInputs(NIGERIA, { basic: '1000' });
    const missing = errors.filter((error) => error.code === 'REQUIRED').map((error) => error.input).sort();
    expect(missing).toEqual(['housing', 'state_of_residence', 'transport']);
    expect(errors[0].path).toMatch(/^payInputs\./);
  });

  test.each([
    ['-5', 'negative'], ['12.345', 'three decimals'], ['NGN 500', 'currency text'], ['1e6', 'exponent'], ['', 'blank but required'],
    ['1,00,000', 'bad grouping'], [Number.NaN, 'NaN'],
  ])('money rejects %p (%s)', (value) => {
    const { errors } = validatePayInputs(NIGERIA, { ...FIXTURE_A, basic: value });
    expect(errors.map((error) => error.input)).toContain('basic');
  });

  test('money accepts thousands separators from spreadsheets', () => {
    const { values, errors } = validatePayInputs(NIGERIA, { ...FIXTURE_A, basic: '1,200,000.5' });
    expect(errors).toEqual([]);
    expect(values.basic).toBe('1200000.50');
  });

  test('select matches value or label case-insensitively and stores the value', () => {
    expect(validatePayInputs(NIGERIA, { ...FIXTURE_A, state_of_residence: 'lagos' }).values.state_of_residence).toBe('LA');
    expect(validatePayInputs(NIGERIA, { ...FIXTURE_A, state_of_residence: 'fc' }).values.state_of_residence).toBe('FC');
    const { errors } = validatePayInputs(NIGERIA, { ...FIXTURE_A, state_of_residence: 'Atlantis' });
    expect(errors).toEqual([expect.objectContaining({ input: 'state_of_residence', code: 'INVALID_OPTION' })]);
  });

  test('unknown keys are errors by default, run-scope keys say where they belong, and drop mode ignores them', () => {
    const { errors } = validatePayInputs(NIGERIA, { ...FIXTURE_A, bonus: '5', salary: '1' });
    expect(errors.find((error) => error.input === 'bonus').code).toBe('RUN_SCOPE_INPUT');
    expect(errors.find((error) => error.input === 'salary').code).toBe('UNKNOWN_INPUT');
    expect(validatePayInputs(NIGERIA, { ...FIXTURE_A, bonus: '5' }, { unknown: 'drop' }).errors).toEqual([]);
  });

  test('text: length limit, control characters, and sensitive values never echoed in messages', () => {
    expect(validatePayInputs(NIGERIA, { ...FIXTURE_A, tax_id: 'x'.repeat(201) }).errors[0].code).toBe('TOO_LONG');
    expect(validatePayInputs(NIGERIA, { ...FIXTURE_A, tax_id: 'AB\u0000C' }).errors[0].code).toBe('INVALID_TEXT');
    const template = { inputs: [{ key: 'grade', type: 'select', scope: 'employee', sensitive: true, options: [{ value: 'A' }] }] };
    expect(validatePayInputs(template, { grade: 'SECRET-VALUE' }).errors[0].message).not.toMatch(/SECRET/);
  });

  test('number and date types', () => {
    const template = {
      inputs: [
        { key: 'days', type: 'number', scope: 'employee' },
        { key: 'start', type: 'date', scope: 'employee' },
        { key: 'grade', type: 'text', scope: 'employee', required: true, defaultValue: 'G1' },
      ],
    };
    expect(validatePayInputs(template, { days: '21.5', start: '2026-02-28' }).errors).toEqual([]);
    expect(validatePayInputs(template, { days: 'many' }).errors[0].code).toBe('INVALID_NUMBER');
    expect(validatePayInputs(template, { start: '2026-02-30' }).errors[0].code).toBe('INVALID_DATE');
    // A required input with a default needs no value.
    expect(missingRequiredInputs(template, {})).toEqual([]);
  });

  test('a non-object payInputs is refused', () => {
    expect(validatePayInputs(NIGERIA, ['a']).errors[0].code).toBe('NOT_AN_OBJECT');
  });

  test('maskValue keeps the last four characters only', () => {
    expect(maskValue('TEST-TIN-0001')).toBe('••••0001');
    expect(maskValue('ab')).toBe('••••');
    expect(maskValue('')).toBe('');
  });
});

describe('validateOpeningYtd (spec 4.3 / fixture E)', () => {
  test('fixture E joiner figures are accepted and normalised', () => {
    const { value, errors } = validateOpeningYtd({ taxYear: '2026', periods: '6', taxable: '5,325,000', tax: '853500' }, { currentYear: 2026 });
    expect(errors).toEqual([]);
    expect(value).toEqual({ taxYear: 2026, periods: 6, taxable: '5325000.00', tax: '853500.00' });
  });

  test('all blank or null means none', () => {
    expect(validateOpeningYtd(null)).toEqual({ value: null, errors: [] });
    expect(validateOpeningYtd({ taxYear: '', periods: '', taxable: '', tax: '' })).toEqual({ value: null, errors: [] });
  });

  test.each([
    [{ taxYear: '26', periods: 1, taxable: '1', tax: '0' }, 'taxYear'],
    [{ taxYear: 2026, periods: 12, taxable: '1', tax: '0' }, 'periods'],
    [{ taxYear: 2026, periods: 1.5, taxable: '1', tax: '0' }, 'periods'],
    [{ taxYear: 2026, periods: 2, taxable: '', tax: '0' }, 'taxable'],
    [{ taxYear: 2026, periods: 2, taxable: '-1', tax: '0' }, 'taxable'],
    [{ taxYear: 2026, periods: 2, taxable: '100', tax: '101' }, 'tax'],
    [{ taxYear: 2026, periods: 0, taxable: '100', tax: '1' }, 'periods'],
    [{ taxYear: 2099, periods: 1, taxable: '1', tax: '0' }, 'taxYear'],
  ])('refuses %p (field %s)', (raw, field) => {
    const { value, errors } = validateOpeningYtd(raw, { currentYear: 2026 });
    expect(value).toBeNull();
    expect(errors.map((error) => error.field)).toContain(field);
  });
});

describe('CSV parsing', () => {
  test('quotes, escaped quotes, CRLF, BOM, multi-line cells and row numbers', () => {
    const text = '﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n"line1\nline2",z\n';
    const records = csv.parseCsv(text);
    expect(records).toEqual([
      { row: 1, line: 1, cells: ['a', 'b'] },
      { row: 2, line: 2, cells: ['x, y', 'say "hi"'] },
      { row: 4, line: 4, cells: ['line1\nline2', 'z'] },
    ]);
  });

  test('an unclosed quote names its row', () => {
    expect(() => csv.parseCsv('a,b\n1,"oops\n')).toThrow(expect.objectContaining({ code: 'CSV_UNCLOSED_QUOTE', row: 2 }));
    expect(() => csv.parseCsv('a,b\n1,ab"c\n')).toThrow(expect.objectContaining({ code: 'CSV_BAD_QUOTE' }));
  });

  test('file checks: empty, header only, duplicate/blank columns, missing identity or template column, partial opening YTD', () => {
    expect(() => csv.readImportFile('')).toThrow(expect.objectContaining({ code: 'CSV_EMPTY' }));
    expect(() => csv.readImportFile('employee_id,template\n')).toThrow(expect.objectContaining({ code: 'CSV_NO_ROWS' }));
    expect(() => csv.readImportFile('employee_id,template,Basic,basic\n1,t,1,1')).toThrow(expect.objectContaining({ code: 'CSV_DUPLICATE_COLUMN' }));
    expect(() => csv.readImportFile('employee_id,,template\n1,,t')).toThrow(expect.objectContaining({ code: 'CSV_BLANK_HEADER' }));
    expect(() => csv.readImportFile('name,template\nA,t')).toThrow(expect.objectContaining({ code: 'CSV_NO_EMPLOYEE_COLUMN' }));
    expect(() => csv.readImportFile('employee_id\nA')).toThrow(expect.objectContaining({ code: 'CSV_NO_TEMPLATE_COLUMN' }));
    expect(() => csv.readImportFile('employee_id,template,opening_ytd_tax\nA,t,1')).toThrow(expect.objectContaining({ code: 'CSV_OPENING_COLUMNS' }));
  });

  test('size and row limits (413) and cell limits (row error)', () => {
    const limits = { ...csv.LIMITS, maxBytes: 200, maxRows: 2, maxCellLength: 5 };
    expect(() => csv.readImportFile(`employee_id,template\n${'x'.repeat(300)},t`, limits)).toThrow(expect.objectContaining({ code: 'CSV_TOO_LARGE', statusCode: 413 }));
    expect(() => csv.readImportFile('employee_id,template\n1,t\n2,t\n3,t', limits)).toThrow(expect.objectContaining({ code: 'CSV_TOO_MANY_ROWS', statusCode: 413 }));
    const file = csv.readImportFile('employee_id,template\n123456,t\n1,t,extra', limits);
    expect(file.rows[0].problems[0].code).toBe('CELL_TOO_LONG');
    expect(file.rows[1].problems[0].code).toBe('EXTRA_CELLS');
    expect(file.rows.map((row) => row.row)).toEqual([2, 3]);
  });

  test('headers are normalised (case, spaces, dashes)', () => {
    expect(csv.readImportFile('Employee ID,Template,State-of-Residence\nA,t,LA').header).toEqual(['employee_id', 'template', 'state_of_residence']);
  });

  test('the 10-employee synthetic fixture parses with every required column', () => {
    const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'pay-setup-10-synthetic.csv'), 'utf8');
    const file = csv.readImportFile(text);
    expect(file.rows).toHaveLength(10);
    expect(file.openingColumns).toBe(true);
    expect(file.rows[0].values).toMatchObject({ employee_id: 'SYN-001', basic: '500000.00', template: 'Nigeria – Standard staff' });
    // Synthetic only: no real-looking identifiers.
    expect(text).not.toMatch(/@(?!example\.test)[a-z0-9-]+\.[a-z]/i);
    for (const row of file.rows) expect(row.values.tax_id).toMatch(/^TEST-TIN-\d{4}$/);
  });
});

describe('CSV writing: template file and injection-safe error report', () => {
  test('template CSV lists employee-scope inputs and opening YTD columns, never sensitive values', () => {
    const template = { ...NIGERIA, _id: 'tpl-1' };
    const text = csv.templateCsv(template, [{
      employeeId: 'SYN-001', email: 'ada@example.test', name: 'Ada', templateId: 'tpl-1',
      payInputs: { basic: '500000.00', tax_id: 'TEST-TIN-0001' }, openingYtd: null,
    }]);
    const [header, row] = text.trim().split('\r\n');
    expect(header.split(',')).toEqual(csv.templateColumns(template));
    expect(header).not.toMatch(/bonus|arrears|other_deduction/); // run-scope inputs
    expect(row).toContain('500000.00');
    expect(row).not.toContain('TEST-TIN-0001');
  });

  test.each(['=HYPERLINK("http://example.test")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd'])('a cell starting a formula (%p) is written as text', (value) => {
    const report = csv.errorReportCsv([{ row: 2, employeeLabel: value, errors: [{ column: value, message: value }] }]);
    const line = report.split('\r\n')[1];
    const cells = csv.parseCsv(line)[0].cells;
    for (const cell of cells.slice(1)) expect(cell.startsWith("'")).toBe(true);
    expect(cells[0]).toBe('2');
  });

  test('csvCell quotes commas, quotes and new lines', () => {
    expect(csv.csvCell('a,b')).toBe('"a,b"');
    expect(csv.csvCell('say "x"')).toBe('"say ""x"""');
    expect(csv.csvCell('two\nlines')).toBe('"two\nlines"');
  });
});

describe('phase 3 review fixes (pure)', () => {
  const { validateTemplate, PAY_SETUP_COLUMN_NAMES } = require('../PayTemplateEngine');
  const withInput = (input) => ({ ...NIGERIA, inputs: [...NIGERIA.inputs, input] });

  test('S3: one formula-guard apostrophe is taken off on import, nothing else', () => {
    expect(csv.unguard("'+2348012345678")).toBe('+2348012345678');
    expect(csv.unguard("'-5")).toBe('-5');
    expect(csv.unguard("'=SUM(A1)")).toBe('=SUM(A1)');
    expect(csv.unguard("'@x")).toBe('@x');
    expect(csv.unguard("'plain")).toBe("'plain");
    expect(csv.unguard("''+1")).toBe("'+1"); // D2: the export of '+1
    expect(csv.unguard('+1')).toBe('+1');
    // What the download writes, the import reads back unchanged.
    // D2 (delta review): values that already start with ' and a trigger are written ''+x.
    expect(csv.csvCell("'+x")).toBe("''+x");
    for (const value of ['+2348012345678', '-5', '=1+1', '@ref', 'plain', "'quoted", "'+x", "'-5", "'=1", "''+1"]) {
      const cell = csv.csvCell(value);
      const [record] = csv.parseCsv(`${cell}\n`);
      expect(csv.unguard(record.cells[0])).toBe(value);
    }
  });

  test('S5: rows of only commas or blanks are skipped and keep later row numbers', () => {
    const file = csv.readImportFile('employee_id,template,basic\n,,\nSYN-001,T,1\n , ,\n\nSYN-002,T,2\n,,,\n');
    expect(file.rows.map((row) => row.row)).toEqual([3, 6]);
    expect(file.rows.every((row) => row.problems.length === 0)).toBe(true);
  });

  test('S2: a template_id column is accepted on its own, and the downloaded file has one', () => {
    const file = csv.readImportFile('employee_id,template_id\nSYN-001,64b000000000000000000001\n');
    expect(file.rows[0].values.template_id).toBe('64b000000000000000000001');
    const header = csv.templateCsv({ ...NIGERIA, _id: '64b000000000000000000001' }).split('\r\n')[0].split(',');
    expect(header.slice(0, 5)).toEqual(['employee_id', 'email', 'employee_name', 'template', 'template_id']);
  });

  test('N-6: a __proto__ or constructor header is only a column', () => {
    const file = csv.readImportFile('employee_id,template,__proto__,constructor\nSYN-001,T,x,y\n');
    expect(Object.getPrototypeOf(file.rows[0].values)).toBeNull();
    expect(file.rows[0].values.__proto__).toBe('x'); // eslint-disable-line no-proto
    expect({}.x).toBeUndefined();
  });

  test('N-5: an input may not use a pay setup import column name', () => {
    expect([...csv.FIXED_COLUMNS].sort()).toEqual([...PAY_SETUP_COLUMN_NAMES].sort());
    for (const key of csv.FIXED_COLUMNS) {
      const result = validateTemplate(withInput({ key, label: key, type: 'text', scope: 'employee' }));
      expect(result.errors.some((error) => error.code === 'RESERVED_NAME')).toBe(true);
    }
  });

  test('N-14: numbers beyond 2^53 and true/false are refused, not stored rounded or as text', () => {
    const template = withInput({ key: 'count_x', label: 'Count', type: 'number', scope: 'employee' });
    const ok = { ...FIXTURE_A };
    expect(validatePayInputs(template, { ...ok, count_x: '9007199254740991' }).errors).toEqual([]);
    expect(validatePayInputs(template, { ...ok, count_x: '9007199254740993' }).errors[0]).toMatchObject({ input: 'count_x', code: 'INVALID_NUMBER' });
    expect(validatePayInputs(template, { ...ok, count_x: '-5' }).values.count_x).toBe(-5);
    expect(validatePayInputs(NIGERIA, { ...ok, tax_id: true }).errors[0]).toMatchObject({ input: 'tax_id', code: 'INVALID' });
  });
});
