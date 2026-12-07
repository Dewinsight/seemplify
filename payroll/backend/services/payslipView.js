'use strict';

/**
 * What a payslip PDF shows (SS-16 phase 5, spec 7.4). A pay template payslip
 * is printed from its frozen `lines`, only those with `showOnPayslip`, through
 * the existing PDF service (payslipPdfService.createPayslipPdf), which reads
 * the legacy `earnings` / `deductions` / `employerContributions` arrays. So
 * this builds those arrays from the visible lines. The totals (gross, net)
 * stay the payslip's own: a hidden line still counts, it is just not listed.
 * Legacy payslips are returned unchanged.
 */

function plain(payslip) {
  if (payslip && typeof payslip.toObject === 'function') return payslip.toObject();
  return payslip;
}

function pdfViewOf(input) {
  const payslip = plain(input);
  if (!payslip || !payslip.templateRef || !Array.isArray(payslip.lines)) return payslip;
  // A zero one-off line (no bonus this month) is left out too; tax always shows.
  const visible = payslip.lines.filter((line) => line.showOnPayslip !== false && line.kind !== 'info'
    && (line.kind === 'tax' || Number(line.amount) !== 0));
  const legacyOf = (list, code) => (list || []).find((item) => item?.metadata?.code === code || item?.liabilityCode === code) || {};
  return {
    ...payslip,
    earnings: visible.filter((line) => line.kind === 'earning').map((line) => ({
      ...legacyOf(payslip.earnings, line.code), name: line.name || line.code, amount: line.amount,
    })),
    deductions: visible.filter((line) => line.kind === 'deduction' || line.kind === 'tax').map((line) => ({
      ...legacyOf(payslip.deductions, line.code), name: line.name || line.code, amount: line.amount,
    })),
    employerContributions: visible.filter((line) => line.kind === 'employer_cost').map((line) => ({
      ...legacyOf(payslip.employerContributions, line.code), name: line.name || line.code, amount: line.amount,
    })),
  };
}

/** A PDFKit document as one Buffer. */
function pdfBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

module.exports = { pdfViewOf, pdfBuffer };
