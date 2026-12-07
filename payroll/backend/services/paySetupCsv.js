'use strict';

/**
 * CSV for the pay setup bulk import (SS-16 phase 3). Pure: no database.
 *
 * - parseCsv(text): RFC 4180 (quoted cells, "" escapes, CRLF or LF, a UTF-8
 *   BOM). Every record keeps its spreadsheet row number (header = row 1), so
 *   errors point at the row HR sees in Excel even when a quoted cell spans
 *   lines.
 * - readImportFile(text, limits): parse + header checks + size/row limits.
 * - templateCsv(template): the downloadable starting file for one template.
 * - errorReportCsv(rows): row errors as a CSV that is safe to open in a
 *   spreadsheet (CSV injection: a cell that starts with = + - @ tab or CR is
 *   prefixed with an apostrophe so it is shown as text, never run as a formula).
 * - On import, exactly that one apostrophe is taken off again (review S3), so
 *   downloading a file and importing it back changes nothing.
 * - Rows with no value in any cell (",,,," that spreadsheets leave behind)
 *   are skipped, keeping the row numbers of the rows after them (review S5).
 */

const { employeeInputDefs, OPENING_FIELDS } = require('./paySetupValidation');

const LIMITS = Object.freeze({
  maxBytes: 1024 * 1024, // 1 MB
  maxRows: 1000,
  maxColumns: 100,
  maxCellLength: 500,
});

// Fixed columns. Input columns use the template's InputDef keys as headers.
const IDENTITY_COLUMNS = Object.freeze(['employee_id', 'email']);
const TEMPLATE_COLUMN = 'template';
// The template's id: the downloaded file fills it in, and the import prefers
// it to the name, which a spreadsheet may re-encode (review S2).
const TEMPLATE_ID_COLUMN = 'template_id';
const OPENING_COLUMNS = Object.freeze({
  opening_ytd_tax_year: 'taxYear',
  opening_ytd_periods: 'periods',
  opening_ytd_taxable: 'taxable',
  opening_ytd_tax: 'tax',
});
const NAME_COLUMN = 'employee_name'; // optional, ignored on import: helps HR read the sheet
// Columns the file itself uses: no template input may be called this (review N-5).
const FIXED_COLUMNS = Object.freeze([...IDENTITY_COLUMNS, NAME_COLUMN, TEMPLATE_COLUMN, TEMPLATE_ID_COLUMN, ...Object.keys(OPENING_COLUMNS)]);

class CsvFileError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CsvFileError';
    this.code = code;
    this.statusCode = details.statusCode || 400;
    Object.assign(this, details);
  }
}

/**
 * Parse CSV text into records: [{ row, cells }]. Throws CsvFileError on an
 * unclosed quote or text after a closing quote. Blank lines are skipped.
 */
function parseCsv(input) {
  let text = String(input ?? '');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let afterQuote = false;
  let line = 1;
  let recordStartLine = 1;
  let rowNumber = 0;

  const endCell = () => { cells.push(cell); cell = ''; afterQuote = false; };
  const endRecord = () => {
    endCell();
    rowNumber += 1;
    const blank = cells.every((value) => value.trim() === '');
    if (!blank) records.push({ row: rowNumber, line: recordStartLine, cells });
    cells = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index += 1; } else { quoted = false; afterQuote = true; }
      } else {
        if (char === '\n') line += 1;
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      if (cell.trim() !== '' || afterQuote) {
        throw new CsvFileError('CSV_BAD_QUOTE', `Row ${rowNumber + 1} has a quote mark in the middle of a cell. Wrap the whole cell in quotes and double any quote inside it.`, { row: rowNumber + 1 });
      }
      cell = '';
      quoted = true;
    } else if (char === ',') {
      endCell();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      endRecord();
      line += 1;
      recordStartLine = line;
    } else {
      if (afterQuote && char.trim() !== '') {
        throw new CsvFileError('CSV_BAD_QUOTE', `Row ${rowNumber + 1} has text after a closing quote mark.`, { row: rowNumber + 1 });
      }
      if (!afterQuote) cell += char;
    }
  }
  if (quoted) {
    throw new CsvFileError('CSV_UNCLOSED_QUOTE', `Row ${rowNumber + 1} opens a quote mark that is never closed.`, { row: rowNumber + 1 });
  }
  if (cell !== '' || cells.length > 0) endRecord();
  return records;
}

function normaliseHeader(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/**
 * Parse an import file and check its shape (not its values). Returns
 * { header, rows: [{ row, values: { column: text } }] }.
 * Values are trimmed. Columns are not checked against templates here.
 */
function readImportFile(text, limits = LIMITS) {
  const size = Buffer.byteLength(String(text ?? ''), 'utf8');
  if (size === 0) throw new CsvFileError('CSV_EMPTY', 'The file is empty. Download the template, fill it in and upload it again.');
  if (size > limits.maxBytes) {
    throw new CsvFileError('CSV_TOO_LARGE', `The file is larger than ${Math.round(limits.maxBytes / 1024)} KB. Split it into smaller files.`, { statusCode: 413 });
  }
  const records = parseCsv(text);
  if (records.length === 0) throw new CsvFileError('CSV_EMPTY', 'The file is empty. Download the template, fill it in and upload it again.');
  const [headerRecord, ...dataRecords] = records;
  const header = headerRecord.cells.map(normaliseHeader);
  if (header.length > limits.maxColumns) {
    throw new CsvFileError('CSV_TOO_MANY_COLUMNS', `The file has ${header.length} columns; the most allowed is ${limits.maxColumns}.`);
  }
  const seen = new Set();
  const duplicates = new Set();
  for (const column of header) {
    if (!column) throw new CsvFileError('CSV_BLANK_HEADER', 'Every column in row 1 needs a name. Remove empty columns or name them.');
    if (seen.has(column)) duplicates.add(column);
    seen.add(column);
  }
  if (duplicates.size > 0) {
    throw new CsvFileError('CSV_DUPLICATE_COLUMN', `Row 1 names these columns more than once: ${[...duplicates].join(', ')}.`);
  }
  if (!header.includes('employee_id') && !header.includes('email')) {
    throw new CsvFileError('CSV_NO_EMPLOYEE_COLUMN', 'Add an employee_id or email column so each row can be matched to an employee.');
  }
  if (!header.includes(TEMPLATE_COLUMN) && !header.includes(TEMPLATE_ID_COLUMN)) {
    throw new CsvFileError('CSV_NO_TEMPLATE_COLUMN', 'Add a template column with the pay template name for each row, or a template_id column with its id (the downloaded file has both).');
  }
  const openingPresent = Object.keys(OPENING_COLUMNS).filter((column) => header.includes(column));
  if (openingPresent.length > 0 && openingPresent.length < Object.keys(OPENING_COLUMNS).length) {
    const missing = Object.keys(OPENING_COLUMNS).filter((column) => !header.includes(column));
    throw new CsvFileError('CSV_OPENING_COLUMNS', `Opening year-to-date needs all four columns. Add: ${missing.join(', ')}.`);
  }
  if (dataRecords.length === 0) throw new CsvFileError('CSV_NO_ROWS', 'The file has a header row but no employees.');
  if (dataRecords.length > limits.maxRows) {
    throw new CsvFileError('CSV_TOO_MANY_ROWS', `The file has ${dataRecords.length} employee rows; the most in one import is ${limits.maxRows}. Split it into smaller files.`, { statusCode: 413 });
  }

  const rows = dataRecords.map((record) => {
    // No prototype: a "__proto__" or "constructor" header is just a column (review N-6).
    const values = Object.create(null);
    const problems = [];
    if (record.cells.length > header.length && record.cells.slice(header.length).some((value) => value.trim() !== '')) {
      problems.push({ code: 'EXTRA_CELLS', message: `This row has ${record.cells.length} cells but row 1 names ${header.length} columns.` });
    }
    header.forEach((column, index) => {
      const value = unguard((record.cells[index] ?? '').trim());
      if (value.length > limits.maxCellLength) {
        problems.push({ column, code: 'CELL_TOO_LONG', message: `The ${column} cell is longer than ${limits.maxCellLength} characters.` });
        values[column] = '';
      } else {
        values[column] = value;
      }
    });
    return { row: record.row, values, problems };
  });
  return { header, rows, openingColumns: openingPresent.length > 0 };
}

// ---------------------------------------------------------------------------
// Writing CSV
// ---------------------------------------------------------------------------

// One or more apostrophes, then a trigger: what csvCell's guard produces.
const GUARDED = /^'+[=+\-@\t\r]/;
// Zero or more apostrophes, then a trigger: what csvCell guards. Adding one
// apostrophe on export and taking one off on import is then exact for every
// value, including one stored as '+x (written ''+x; delta review D2).
const NEEDS_GUARD = /^'*[=+\-@\t\r]/;

/** Undo csvCell's formula guard: one leading apostrophe before (more apostrophes and) = + - @ tab or CR. */
function unguard(value) {
  return GUARDED.test(value) ? value.slice(1) : value;
}

/** One cell, quoted when needed. With `safe`, a formula-looking value is made text. */
function csvCell(value, { safe = true } = {}) {
  let text = value === null || value === undefined ? '' : String(value);
  // A value that already looks guarded ('+x) gets a second apostrophe, so the
  // import's single strip gives it back exactly (delta review D2).
  if (safe && NEEDS_GUARD.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvLine(cells, options) {
  return cells.map((cell) => csvCell(cell, options)).join(',');
}

function templateColumns(template, { includeOpening = true } = {}) {
  return [
    'employee_id',
    'email',
    NAME_COLUMN,
    TEMPLATE_COLUMN,
    TEMPLATE_ID_COLUMN,
    ...employeeInputDefs(template).map((def) => def.key),
    ...(includeOpening ? Object.keys(OPENING_COLUMNS) : []),
  ];
}

/**
 * The downloadable file for one template: the header row, then one row per
 * employee given (pre-filled with what is stored, sensitive values left
 * blank so the file never carries them), or no rows.
 */
function templateCsv(template, employees = []) {
  const columns = templateColumns(template);
  const defs = employeeInputDefs(template);
  const lines = [csvLine(columns)];
  for (const employee of employees) {
    const sameTemplate = employee.templateId && String(employee.templateId) === String(template._id || template.id);
    const inputs = sameTemplate ? (employee.payInputs || {}) : {};
    const opening = sameTemplate ? employee.openingYtd : null;
    lines.push(csvLine([
      employee.employeeId || '',
      employee.email || '',
      employee.name || '',
      template.name,
      String(template._id || template.id),
      ...defs.map((def) => (def.sensitive ? '' : (inputs[def.key] ?? ''))),
      opening ? opening.taxYear : '',
      opening ? opening.periods : '',
      opening ? opening.taxable : '',
      opening ? opening.tax : '',
    ]));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Error report: one line per problem, `row,employee,column,problem`.
 * Every cell goes through csvCell's formula guard.
 */
function errorReportCsv(rows) {
  const lines = [csvLine(['row', 'employee', 'column', 'problem'])];
  for (const row of rows) {
    for (const error of row.errors || []) {
      lines.push(csvLine([row.row, row.employeeLabel || '', error.column || '', error.message]));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

module.exports = {
  LIMITS,
  IDENTITY_COLUMNS,
  TEMPLATE_COLUMN,
  TEMPLATE_ID_COLUMN,
  OPENING_COLUMNS,
  NAME_COLUMN,
  FIXED_COLUMNS,
  CsvFileError,
  parseCsv,
  readImportFile,
  templateColumns,
  templateCsv,
  errorReportCsv,
  csvCell,
  unguard,
  OPENING_FIELDS,
};
