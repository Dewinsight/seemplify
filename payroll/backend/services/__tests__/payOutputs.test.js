/**
 * SS-16 phase 5, pure: bank upload file, remittance schedules, register and
 * the file writers (spec 7.2-7.3, 13 "Unit: bank file ..."). No database.
 * Fixture A to the kobo: net 765,250.00, PAYE 142,250.00, employer cost
 * 1,120,000.00. Synthetic people, account numbers and IDs only.
 */
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const outputs = require('../payRunOutputs');
const files = require('../payOutputFiles');
const { pdfViewOf } = require('../payslipView');

const PERIOD = { year: 2026, month: 1 };

/** Fixture A's payslip lines (spec 6.1 A), in kobo. */
function fixtureALines({ pfa = 'Example PFA One', state = 'LA', tin = 'TEST-TIN-0001', rsa = 'PEN000000000001', nhfNo = 'NHF-SYN-0001' } = {}) {
  const line = (code, name, kind, amountMinor, extra = {}) => ({ code, name, kind, amountMinor, amount: amountMinor / 100, showOnPayslip: kind !== 'info', ...extra });
  return [
    line('basic', 'Basic salary', 'earning', 50000000),
    line('housing', 'Housing allowance', 'earning', 30000000),
    line('transport', 'Transport allowance', 'earning', 20000000),
    line('bonus', 'Bonus', 'earning', 0),
    line('pension_ee', 'Pension (employee)', 'deduction', 8000000, { baseMinor: 100000000, remittancePayee: pfa, remittanceEmployeeId: rsa }),
    line('nhf', 'National Housing Fund', 'deduction', 1250000, { baseMinor: 50000000, remittancePayee: 'Federal Mortgage Bank (NHF)', remittanceEmployeeId: nhfNo }),
    line('rent_relief', 'Rent relief', 'info', 2000000, { showOnPayslip: false }),
    line('paye', 'PAYE tax', 'tax', 14225000, { baseMinor: 88750000, remittancePayee: state, remittanceEmployeeId: tin }),
    line('pension_er', 'Pension (employer)', 'employer_cost', 10000000, { baseMinor: 100000000, remittancePayee: pfa, remittanceEmployeeId: rsa }),
    line('nsitf', 'NSITF', 'employer_cost', 1000000, { baseMinor: 100000000, remittancePayee: 'NSITF' }),
    line('itf', 'ITF', 'employer_cost', 1000000, { baseMinor: 100000000, remittancePayee: 'ITF' }),
  ];
}

function slip(userId, name, lines, netMinor, extra = {}) {
  return {
    _id: `slip-${userId}`, userId, payslipNumber: `PS-2026-01-${userId.slice(-4)}`, netPay: netMinor / 100,
    employeeSnapshot: { name, employeeId: `SYN-${userId.slice(-3)}`, email: `${userId}@example.test` }, lines, payPeriod: PERIOD, templateRef: { templateId: 't', version: 1 }, ...extra,
  };
}

const account = (accountNumber, extra = {}) => ({ bankAccounts: [{ isPrimary: true, isVerified: true, accountName: 'Synthetic Account', accountNumber, bankName: 'GT Bank', branchCode: '058', ...extra }] });

describe('bank upload file: standard_ng', () => {
  const payslips = [
    slip('syn-user-01', 'Ada Fixture', fixtureALines(), 76525000),
    slip('syn-user-02', 'Bayo Sample', fixtureALines(), 1234505),
    slip('syn-user-03', 'Zero Net', [], 0),
  ];
  const profileOf = new Map([
    ['syn-user-01', account('0012345678')],
    ['syn-user-02', account('0000000042', { accountName: '=HYPERLINK("x")', bankName: 'Zenith Bank', branchCode: '' })],
  ]);

  test('CSV byte for byte: header only, leading zeros, plain amounts, narration, no totals row, net 0 left out', async () => {
    const plan = outputs.bankFileRows({ payslips, profileOf, payPeriod: PERIOD });
    expect(plan.problems).toEqual([]);
    expect(plan.skipped).toEqual([{ userId: 'syn-user-03', name: 'Zero Net', reason: 'NET_ZERO' }]);
    expect(plan.totalMinor).toBe(76525000 + 1234505);
    const bytes = await outputs.bankFileBytes(plan.rows, { format: 'standard_ng', fileType: 'csv' });
    const expected = [
      'S/N,Beneficiary Name,Account Number,Bank Code,Bank Name,Amount,Narration',
      '1,Synthetic Account,0012345678,058,GT Bank,765250.00,Salary Jan 2026',
      // The beneficiary name looks like a formula: one apostrophe, quoted for the comma-free quotes.
      '2,"\'=HYPERLINK(""x"")",0000000042,057,Zenith Bank,12345.05,Salary Jan 2026',
      '',
    ].join('\r\n');
    expect(bytes.equals(Buffer.from(expected, 'utf8'))).toBe(true);
    expect(bytes[0]).not.toBe(0xef); // no byte order mark
    expect(bytes.toString('utf8')).not.toMatch(/total/i);
  });

  test('XLSX: account number and bank code are string cells, amount a number with 2 decimals, one header row', async () => {
    const plan = outputs.bankFileRows({ payslips, profileOf, payPeriod: PERIOD });
    const bytes = await outputs.bankFileBytes(plan.rows, { format: 'standard_ng', fileType: 'xlsx', created: new Date('2026-01-31T00:00:00Z') });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes);
    const sheet = workbook.worksheets[0];
    expect(sheet.rowCount).toBe(3);
    expect(sheet.getRow(1).values.slice(1)).toEqual(['S/N', 'Beneficiary Name', 'Account Number', 'Bank Code', 'Bank Name', 'Amount', 'Narration']);
    const first = sheet.getRow(2);
    expect(first.getCell(3).type).toBe(ExcelJS.ValueType.String);
    expect(first.getCell(3).value).toBe('0012345678');
    expect(first.getCell(4).type).toBe(ExcelJS.ValueType.String);
    expect(first.getCell(4).value).toBe('058');
    expect(first.getCell(6).type).toBe(ExcelJS.ValueType.Number);
    expect(first.getCell(6).value).toBe(765250);
    expect(first.getCell(6).numFmt).toBe('0.00');
    expect(first.getCell(7).value).toBe('Salary Jan 2026');
    expect(sheet.getRow(3).getCell(3).value).toBe('0000000042');
    expect(sheet.getRow(3).getCell(2).value).toBe('\'=HYPERLINK("x")'); // guarded text, never a formula
    expect(sheet.getRow(3).getCell(2).type).toBe(ExcelJS.ValueType.String);
  });

  test('refuses (lists) anyone without a valid approved account: none, not 10 digits, unknown bank, not approved', () => {
    const people = [
      slip('syn-a', 'No Account', [], 100),
      slip('syn-b', 'Short Number', [], 100),
      slip('syn-c', 'Unknown Bank', [], 100),
      slip('syn-d', 'Not Approved', [], 100),
      slip('syn-e', 'Mismatched Bank', [], 100),
    ];
    const gtb = outputs.NIGERIAN_BANKS.find((bank) => bank.code === '058');
    const plan = outputs.bankFileRows({
      payslips: people,
      payPeriod: PERIOD,
      profileOf: new Map([
        ['syn-b', account('12345678')],
        ['syn-c', account('0123456789', { bankName: 'Example Test Bank', branchCode: '999' })],
        ['syn-d', account('0123456789', { isVerified: false })],
        // Review B2: the code routes to Access Bank (044), the name says GTBank.
        ['syn-e', account('0123456789', { bankName: gtb.name, branchCode: '044' })],
      ]),
    });
    expect(plan.rows).toEqual([]);
    // In name order: Mismatched Bank, No Account, Not Approved, Short Number.
    expect(plan.problems.map((problem) => [problem.userId, problem.code])).toEqual([
      ['syn-e', 'BANK_CODE_NAME_MISMATCH'],
      ['syn-a', 'NO_APPROVED_BANK_ACCOUNT'],
      ['syn-d', 'NO_APPROVED_BANK_ACCOUNT'],
      ['syn-b', 'INVALID_ACCOUNT_NUMBER'],
    ]);
    // Review N5: a bank without a CBN code does not block everyone: it is
    // left out of the file and named, to be paid another way.
    expect(plan.manual).toEqual([expect.objectContaining({ userId: 'syn-c', code: 'UNKNOWN_BANK_CODE', amount: '1.00', amountMinor: 100 })]);
    expect(plan.manualMinor).toBe(100);
  });

  test('a bank without a CBN code leaves only that employee out', () => {
    const plan = outputs.bankFileRows({
      payslips: [slip('syn-a', 'Ada Fixture', [], 76525000), slip('syn-c', 'Unknown Bank', [], 100)],
      payPeriod: PERIOD,
      profileOf: new Map([['syn-a', account('0012345678')], ['syn-c', account('0123456789', { bankName: 'Example Microfinance', branchCode: '' })]]),
    });
    expect(plan.problems).toEqual([]);
    expect(plan.rows.map((row) => row.userId)).toEqual(['syn-a']);
    expect(plan.totalMinor).toBe(76525000);
    expect(plan.manual.map((item) => item.userId)).toEqual(['syn-c']);
  });

  test('narration: "<prefix> Mon YYYY", at most 30 characters, configurable prefix', () => {
    expect(outputs.narrationFor(PERIOD)).toBe('Salary Jan 2026');
    expect(outputs.narrationFor({ year: 2026, month: 12 }, 'Payroll')).toBe('Payroll Dec 2026');
    const longest = outputs.narrationFor(PERIOD, 'A'.repeat(40));
    expect(longest.length).toBe(30);
    expect(longest.endsWith(' Jan 2026')).toBe(true);
    expect(outputs.validNarrationPrefix('Salary')).toBe(true);
    expect(outputs.validNarrationPrefix('=cmd')).toBe(false);
    expect(outputs.validNarrationPrefix('A'.repeat(22))).toBe(false);
    expect(outputs.validNarrationPrefix('Staff pay & perks')).toBe(true);
  });

  test('the CBN list matches the one the bank form offers (frontend/lib/payrollBankJurisdictions.mjs)', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../frontend/lib/payrollBankJurisdictions.mjs'), 'utf8');
    const block = source.slice(source.indexOf('NIGERIAN_BANK_OPTIONS'), source.indexOf('];', source.indexOf('NIGERIAN_BANK_OPTIONS')));
    const listed = [...block.matchAll(/\{\s*code:\s*'(\d+)',\s*name:\s*'([^']+)'\s*\}/g)].map((match) => ({ code: match[1], name: match[2] }));
    expect(listed.length).toBeGreaterThan(10);
    expect(outputs.NIGERIAN_BANKS).toEqual(listed);
  });
});

describe('bank upload file: kuda_business (placeholder)', () => {
  test('marked unverified, standard_ng stays the default', () => {
    expect(outputs.DEFAULT_BANK_FORMAT).toBe('standard_ng');
    expect(outputs.BANK_FORMATS.kuda_business.verified).toBe(false);
    expect(outputs.BANK_FORMATS.kuda_business.note).toMatch(/not been checked/);
  });

  // OWED BY THE USER (spec 7.2, 12): Kuda's own bulk-transfer template, saved
  // as fixtures/kuda-bulk-template.csv or .xlsx. Until it is there this test
  // is reported as SKIPPED (by name), never as a pass; the layout stays
  // unusable (export and default refused, see payRunOutputsReplicaSet).
  const kudaFixture = ['kuda-bulk-template.csv', 'kuda-bulk-template.xlsx'].map((name) => path.join(__dirname, 'fixtures', name)).find((file) => fs.existsSync(file));
  (kudaFixture ? test : test.skip)('OWED BY USER: Kuda template fixture: the mapping matches its headers exactly', async () => {
    const mapping = outputs.KUDA_BUSINESS_PLACEHOLDER.columns.map((column) => column.header);
    let headers;
    if (kudaFixture.endsWith('.csv')) headers = fs.readFileSync(kudaFixture, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0].split(',').map((cell) => cell.replace(/^"|"$/g, '').trim());
    else {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(kudaFixture);
      headers = workbook.worksheets[0].getRow(1).values.slice(1).map((cell) => String(cell).trim());
    }
    expect(mapping).toEqual(headers);
  });

  test('the Kuda layout cannot be marked verified without its template fixture', () => {
    if (!kudaFixture) {
      expect(outputs.KUDA_BUSINESS_PLACEHOLDER.verified).toBe(false);
      expect(outputs.BANK_FORMATS.kuda_business.verified).toBe(false);
      expect(outputs.BANK_FORMATS.kuda_business.label).toMatch(/pending verification/);
    }
  });

  test('writes the placeholder columns in their order', async () => {
    const rows = outputs.bankFileRows({ payslips: [slip('syn-user-01', 'Ada Fixture', [], 76525000)], profileOf: new Map([['syn-user-01', account('0012345678')]]), payPeriod: PERIOD }).rows;
    const bytes = await outputs.bankFileBytes(rows, { format: 'kuda_business', fileType: 'csv' });
    expect(bytes.toString('utf8')).toBe('Account Number,Bank Code,Amount,Narration,Beneficiary Name\r\n0012345678,058,765250.00,Salary Jan 2026,Synthetic Account\r\n');
  });
});

describe('bank names with no code (delta review N-f)', () => {
  test('a name that looks like a listed bank blocks (fix the data); one that resembles none is paid another way', () => {
    const profileOf = new Map([
      ['syn-a', account('0012345678', { bankName: 'GTBank PLC', branchCode: '' })],
      ['syn-b', account('0012345679', { bankName: 'Moniepoint MFB', branchCode: '' })],
    ]);
    const plan = outputs.bankFileRows({ payslips: [slip('syn-a', 'Ada', [], 100), slip('syn-b', 'Bayo', [], 200)], profileOf, payPeriod: PERIOD });
    expect(plan.problems).toEqual([expect.objectContaining({ userId: 'syn-a', code: 'UNKNOWN_BANK_CODE', message: expect.stringContaining('looks like GT Bank') })]);
    expect(plan.manual.map((item) => item.userId)).toEqual(['syn-b']);
    for (const name of ['Guaranty Trust Bank', 'Zenith Bnk', 'UBA', 'Sterling Bank Plc']) expect(outputs.lookalikeBank(name)).not.toBeNull();
    for (const name of ['Kuda', 'Opay', 'PalmPay', 'Example Microfinance']) expect(outputs.lookalikeBank(name)).toBeNull();
  });
});

describe('remittance schedules', () => {
  const payslips = [
    slip('syn-user-01', 'Ada Fixture', fixtureALines(), 76525000),
    slip('syn-user-02', 'Bayo Sample', fixtureALines({ pfa: 'Example PFA Two', state: 'OG', tin: 'TEST-TIN-0002', rsa: 'PEN000000000002', nhfNo: '' }), 76525000),
    slip('syn-user-04', 'Dayo NoPfa', fixtureALines({ pfa: null, rsa: null }), 76525000),
  ];
  const remittedCodes = new Set(['pension_ee', 'nhf', 'paye', 'pension_er', 'nsitf', 'itf']);

  test('grouped by payee; employee and employer pension together per PFA; blank payee kept visible', () => {
    const schedules = outputs.remittanceSchedules({ payslips, payPeriod: PERIOD, remittedCodes });
    const names = schedules.payees.map((group) => group.payee);
    expect(names).toEqual(expect.arrayContaining(['Example PFA One', 'Example PFA Two', 'Lagos State IRS', 'Ogun State IRS', 'NSITF', 'ITF', 'Federal Mortgage Bank (NHF)']));
    const pfaOne = schedules.payees.find((group) => group.payee === 'Example PFA One');
    expect(pfaOne.rows.map((row) => [row.componentCode, row.employeeRef, row.amount])).toEqual([
      ['pension_ee', 'PEN000000000001', '80000.00'],
      ['pension_er', 'PEN000000000001', '100000.00'],
    ]);
    expect(pfaOne.total).toBe('180000.00');
    // QA M3: a tax payee's state code is shown as the state's revenue service.
    const lagos = schedules.payees.find((group) => group.payee === 'Lagos State IRS');
    expect(lagos.rows[0]).toMatchObject({ period: 'January 2026', component: 'PAYE tax', employee: 'Ada Fixture', employeeRef: 'TEST-TIN-0001', base: '887500.00', amount: '142250.00' });
    const unassigned = schedules.payees.filter((group) => group.unassigned);
    expect(unassigned.map((group) => group.payee).sort()).toEqual(['No payee recorded (Pension (employee))', 'No payee recorded (Pension (employer))']);
    expect(schedules.summaryRows.length).toBe(schedules.payees.reduce((sum, group) => sum + group.rowCount, 0));
  });

  test('QA M3: free-text payees that differ only in case, spaces or punctuation are one schedule', () => {
    const variants = [
      slip('syn-user-01', 'Ada Fixture', fixtureALines({ pfa: 'Example PFA One' }), 76525000),
      slip('syn-user-02', 'Bayo Sample', fixtureALines({ pfa: 'example  pfa one.' }), 76525000),
    ];
    const schedules = outputs.remittanceSchedules({ payslips: variants, payPeriod: PERIOD, remittedCodes });
    const pfa = schedules.payees.filter((group) => /pfa one/i.test(group.payee));
    expect(pfa.map((group) => group.payee)).toEqual(['Example PFA One']);
    expect(pfa[0].rowCount).toBe(4);
    expect(pfa[0].rows.every((row) => row.payee === 'Example PFA One')).toBe(true);
  });

  test('reconciles to the run to the kobo (every remitted component and the tax total)', () => {
    const schedules = outputs.remittanceSchedules({ payslips, payPeriod: PERIOD, remittedCodes });
    const result = outputs.reconcile(schedules, payslips, 3 * 14225000);
    expect(result.matches).toBe(true);
    expect(result.tax).toEqual({ scheduled: '426750.00', run: '426750.00', matches: true });
    const byCode = Object.fromEntries(result.components.map((component) => [component.code, component.scheduled]));
    expect(byCode).toEqual({ pension_ee: '240000.00', nhf: '37500.00', paye: '426750.00', pension_er: '300000.00', nsitf: '30000.00', itf: '30000.00' });
    // Employer cost of fixture A: gross + employer components = 1,120,000.00 each.
    const employerMinor = schedules.components.filter((c) => c.kind === 'employer_cost').reduce((sum, c) => sum + c.totalMinor, 0);
    expect(outputs.minorText(employerMinor / 3 + 100000000)).toBe('1120000.00');
    // A tax total that is a kobo off does not reconcile.
    expect(outputs.reconcile(schedules, payslips, 3 * 14225000 + 1).matches).toBe(false);
  });

  test('files: a ZIP of summary + one CSV per payee; one XLSX with a summary sheet and a sheet per payee', async () => {
    const schedules = outputs.remittanceSchedules({ payslips, payPeriod: PERIOD, remittedCodes });
    const zip = await outputs.remittanceBytes(schedules, { fileType: 'csv', baseName: 'remittance-PR' });
    expect(zip.extension).toBe('zip');
    const entries = files.readZip(zip.bytes);
    expect(entries.every((entry) => entry.crcOk)).toBe(true);
    expect(entries[0].name).toBe('remittance-PR-summary.csv');
    expect(entries.length).toBe(schedules.payees.length + 1);
    expect(entries[0].data.toString('utf8').split('\r\n')[0]).toBe('Period,Payee,Component,Employee,Employee ID,Base,Amount');
    const one = await outputs.remittanceBytes(schedules, { fileType: 'csv', payee: 'NSITF' });
    expect(one.bytes.toString('utf8')).toBe([
      'Period,Payee,Component,Employee,Employee ID,Base,Amount',
      'January 2026,NSITF,NSITF,Ada Fixture,,1000000.00,10000.00',
      'January 2026,NSITF,NSITF,Bayo Sample,,1000000.00,10000.00',
      'January 2026,NSITF,NSITF,Dayo NoPfa,,1000000.00,10000.00',
      '',
    ].join('\r\n'));
    const xlsx = await outputs.remittanceBytes(schedules, { fileType: 'xlsx' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(xlsx.bytes);
    expect(workbook.worksheets[0].name).toBe('Summary');
    expect(workbook.worksheets.length).toBe(schedules.payees.length + 1);
    expect(await outputs.remittanceBytes(schedules, { payee: 'Nobody' })).toBeNull();
  });
});

describe('payroll register and the PDF view', () => {
  test('register: one column per line, fixture A totals', async () => {
    const { columns, rows } = outputs.registerTable([slip('syn-user-01', 'Ada Fixture', fixtureALines(), 76525000)]);
    expect(columns.map((column) => column.header)).toEqual(expect.arrayContaining(['Basic salary', 'PAYE tax', 'Rent relief (info)', 'Net pay', 'Employer cost']));
    expect(rows[0]).toMatchObject({ gross: '1000000.00', deductions: '92500.00', tax: '142250.00', net: '765250.00', employerCost: '1120000.00', 'line:paye': '142250.00' });
    const bytes = await outputs.registerBytes([slip('syn-user-01', '-1+1', fixtureALines(), 76525000)], { fileType: 'csv' });
    expect(bytes.toString('utf8').split('\r\n')[1].startsWith("'-1+1,")).toBe(true);
  });

  test('PDF view lists only lines shown on payslips (no info lines, no zero one-offs); totals unchanged', () => {
    const view = pdfViewOf(slip('syn-user-01', 'Ada Fixture', fixtureALines(), 76525000, { earnings: [{ type: 'basic', name: 'Basic salary', amount: 500000, metadata: { code: 'basic' } }] }));
    expect(view.earnings.map((line) => line.name)).toEqual(['Basic salary', 'Housing allowance', 'Transport allowance']);
    expect(view.earnings[0].type).toBe('basic');
    expect(view.deductions.map((line) => line.name)).toEqual(['Pension (employee)', 'National Housing Fund', 'PAYE tax']);
    expect(view.employerContributions.map((line) => line.amount)).toEqual([100000, 10000, 10000]);
    expect(view.netPay).toBe(765250);
    const legacy = { netPay: 1, earnings: [{ name: 'x', amount: 1 }] };
    expect(pdfViewOf(legacy)).toBe(legacy);
  });
});

describe('file writers', () => {
  test('ZIP entries keep their bytes, names are cleaned and unique', () => {
    const zip = files.toZip([{ name: 'a/b.csv', data: Buffer.from('x') }, { name: 'a/b.csv', data: Buffer.from('yz') }]);
    const entries = files.readZip(zip);
    expect(entries.map((entry) => [entry.name, entry.data.toString(), entry.crcOk])).toEqual([['a-b.csv', 'x', true], ['a-b (2).csv', 'yz', true]]);
    expect(files.crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });

  test('formula guard on text, never on money', () => {
    const csv = files.toCsv([{ header: 'Name', key: 'name', type: 'text' }, { header: 'Amount', key: 'amount', type: 'money' }], [{ name: '@SUM(A1)', amount: '-100.00' }, { name: "'+x", amount: '1.00' }]);
    expect(csv.toString('utf8')).toBe("Name,Amount\r\n'@SUM(A1),-100.00\r\n''+x,1.00\r\n");
    expect(files.downloadName('bank "x"/../y.csv')).toBe('bank--x--..-y.csv');
  });
});

describe('CSV byte order mark (review N11)', () => {
  const { toCsv } = require('../payOutputFiles');
  const columns = [{ header: 'Employee', key: 'name', type: 'text' }];
  test('report and register CSVs start with a BOM so Excel reads accents; upload files never do', async () => {
    const report = toCsv(columns, [{ name: 'Adébáyọ̀' }], { bom: true });
    expect([...report.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(report.toString('utf8')).toBe('﻿Employee\r\nAdébáyọ̀\r\n');
    const register = await outputs.registerBytes([], { fileType: 'csv' });
    expect([...register.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect([...toCsv(columns, [{ name: 'x' }]).subarray(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
  });
});

describe('payslip email (review N12)', () => {
  test('a link only: no net pay or other amount in the subject, text or HTML', () => {
    const { payslipEmail } = require('../PayRunOutputService')._internal;
    const message = payslipEmail({ employeeSnapshot: { name: 'Ada <Fixture>' }, payPeriod: { year: 2026, month: 1 }, netPay: 765250, currency: 'NGN' }, 'https://payroll.example.test/');
    const all = `${message.subject}\n${message.text}\n${message.html}`;
    expect(all).not.toMatch(/765|NGN|net pay/i);
    expect(message.text).toContain('https://payroll.example.test/payslips');
    expect(message.html).toContain('Ada &lt;Fixture&gt;');
  });
});
