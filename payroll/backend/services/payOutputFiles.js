'use strict';

/**
 * File writers for the pay template run outputs (SS-16 phase 5): CSV, XLSX
 * and ZIP. Pure: no database.
 *
 * - Text cells go through the phase 3 formula guard (paySetupCsv.csvCell's
 *   rule): a value starting with = + - @ tab or CR (after any apostrophes)
 *   gets one leading apostrophe, so a spreadsheet shows it as text and never
 *   runs it. XLSX text cells get the same apostrophe and are always written
 *   as string cells, so CSV and XLSX of one report read the same.
 * - Money and counts are numeric columns, never guarded: a negative amount
 *   stays a number.
 * - CSV: RFC 4180, CRLF line ends, UTF-8 without a byte order mark, one header
 *   row and no totals row (bank uploaders reject anything else).
 * - XLSX: exceljs (already a dependency). `type: 'string'` columns are string
 *   cells even when the text is all digits (account numbers keep their
 *   leading zeros); `type: 'money'` columns are numbers shown with 2 decimals.
 * - ZIP: a small "stored" (no compression) writer on Node's own zlib-free
 *   CRC-32, so no new dependency. PDFs and XLSX are compressed already.
 */

const ExcelJS = require('exceljs');
const { csvCell } = require('./paySetupCsv');

const NEEDS_GUARD = /^'*[=+\-@\t\r]/;

/** The formula guard alone (no CSV quoting), for XLSX string cells. */
function guardText(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return NEEDS_GUARD.test(text) ? `'${text}` : text;
}

/**
 * columns: [{ header, key, type: 'text' | 'string' | 'number' | 'money' }]
 * - text: guarded text;
 * - string: digits-only identifiers (account numbers, bank codes): never
 *   guarded (they cannot start with a trigger once validated), always text;
 * - number: integers (S/N, counts);
 * - money: a decimal string such as "765250.00", written as is in CSV.
 */
function cellText(column, value) {
  if (value === null || value === undefined || value === '') return '';
  if (column.type === 'money' || column.type === 'number') return String(value);
  return String(value);
}

/**
 * `bom: true` starts the file with a UTF-8 byte order mark, so Excel reads
 * "Adébáyọ̀" correctly (review N11). For files people open (reports, the
 * register); never for upload files (bank, remittance), whose portals may
 * read the mark as part of the first header.
 */
function toCsv(columns, rows, { bom = false } = {}) {
  const lines = [columns.map((column) => csvCell(column.header)).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => {
      const text = cellText(column, row[column.key]);
      if (column.type === 'text') return csvCell(text);
      // Numbers and validated identifiers: quoted only if they ever needed it.
      return csvCell(text, { safe: false });
    }).join(','));
  }
  return Buffer.from(`${bom ? '﻿' : ''}${lines.join('\r\n')}\r\n`, 'utf8');
}

function sheetName(name, used) {
  let base = String(name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  if (base.startsWith("'")) base = base.slice(1) || 'Sheet';
  let candidate = base;
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${index})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    index += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function addSheet(workbook, name, columns, rows, used) {
  const sheet = workbook.addWorksheet(sheetName(name, used), { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map((column) => ({
    header: column.header,
    key: column.key,
    width: Math.min(40, Math.max(10, String(column.header).length + 4)),
    ...(column.type === 'money' ? { style: { numFmt: '0.00' } } : {}),
  }));
  sheet.getRow(1).font = { bold: true };
  for (const row of rows) {
    const values = {};
    for (const column of columns) {
      const value = row[column.key];
      if (value === null || value === undefined || value === '') { values[column.key] = null; continue; }
      if (column.type === 'money' || column.type === 'number') values[column.key] = Number(value);
      else if (column.type === 'string') values[column.key] = String(value);
      else values[column.key] = guardText(value);
    }
    const added = sheet.addRow(values);
    // exceljs keeps a string a string; make sure a digits-only identifier is
    // never turned into a number by anything downstream.
    columns.forEach((column, index) => {
      if (column.type === 'string' && values[column.key] !== null) {
        const cell = added.getCell(index + 1);
        cell.value = String(values[column.key]);
        cell.numFmt = '@';
      }
    });
  }
  return sheet;
}

/**
 * sheets: [{ name, columns, rows }]. `created` fixes the workbook's own
 * timestamps (a re-download of the same data then differs only in the zip
 * entry dates exceljs writes).
 */
async function toXlsx(sheets, { created = new Date() } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Seemplify Payroll';
  workbook.created = created;
  workbook.modified = created;
  const used = new Set();
  for (const sheet of sheets) addSheet(workbook, sheet.name, sheet.columns, sheet.rows, used);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// ---------------------------------------------------------------------------
// ZIP (stored entries)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2);
  const day = ((Math.max(1980, d.getUTCFullYear()) - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time, day };
}

/** A file name inside the zip: no folders, no control characters, unique. */
function zipEntryName(name, used) {
  const cleaned = String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').slice(0, 120) || 'file';
  let candidate = cleaned;
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    const dot = cleaned.lastIndexOf('.');
    candidate = dot > 0 ? `${cleaned.slice(0, dot)} (${index})${cleaned.slice(dot)}` : `${cleaned} (${index})`;
    index += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * A stored ZIP written one entry at a time (review N6): each entry's bytes are
 * returned as soon as it is added, so a caller can stream them and hold one
 * file in memory, not the whole archive. Only the small central directory is
 * kept until `end()`.
 */
class ZipWriter {
  constructor({ date = new Date() } = {}) {
    const { time, day } = dosDateTime(date);
    this.time = time;
    this.day = day;
    this.used = new Set();
    this.centrals = [];
    this.offset = 0;
    this.count = 0;
  }

  /** Add one file; returns the bytes to write next. */
  add(entryName, entryData) {
    const name = Buffer.from(zipEntryName(entryName, this.used), 'utf8');
    const data = Buffer.isBuffer(entryData) ? entryData : Buffer.from(entryData);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(this.time, 10);
    local.writeUInt16LE(this.day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(this.time, 12);
    central.writeUInt16LE(this.day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(this.offset, 42);
    this.centrals.push(central, name);
    this.offset += local.length + name.length + data.length;
    this.count += 1;
    return Buffer.concat([local, name, data]);
  }

  /** The central directory and end record: the last bytes of the file. */
  end() {
    const centralSize = this.centrals.reduce((total, part) => total + part.length, 0);
    const record = Buffer.alloc(22);
    record.writeUInt32LE(0x06054b50, 0);
    record.writeUInt16LE(this.count, 8);
    record.writeUInt16LE(this.count, 10);
    record.writeUInt32LE(centralSize, 12);
    record.writeUInt32LE(this.offset, 16);
    return Buffer.concat([...this.centrals, record]);
  }
}

/** entries: [{ name, data: Buffer }] -> one ZIP file (no compression). */
function toZip(entries, { date = new Date() } = {}) {
  const writer = new ZipWriter({ date });
  const parts = entries.map((entry) => writer.add(entry.name, entry.data));
  return Buffer.concat([...parts, writer.end()]);
}

/** Read back a stored ZIP (tests and the self-check only). */
function readZip(buffer) {
  const files = [];
  let position = 0;
  while (buffer.readUInt32LE(position) === 0x04034b50) {
    const size = buffer.readUInt32LE(position + 18);
    const nameLength = buffer.readUInt16LE(position + 26);
    const extra = buffer.readUInt16LE(position + 28);
    const name = buffer.slice(position + 30, position + 30 + nameLength).toString('utf8');
    const start = position + 30 + nameLength + extra;
    const data = buffer.slice(start, start + size);
    files.push({ name, data, crcOk: crc32(data) === buffer.readUInt32LE(position + 14) });
    position = start + size;
  }
  return files;
}

/** A safe Content-Disposition file name (ASCII, no quotes or slashes). */
function downloadName(name) {
  return String(name || 'download').replace(/[^A-Za-z0-9._ -]/g, '-').replace(/\s+/g, '-').slice(0, 120) || 'download';
}

const CONTENT_TYPES = Object.freeze({
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
  pdf: 'application/pdf',
});

module.exports = {
  guardText,
  toCsv,
  toXlsx,
  toZip,
  ZipWriter,
  readZip,
  crc32,
  downloadName,
  CONTENT_TYPES,
};
