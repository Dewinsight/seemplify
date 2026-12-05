## v1 scope (2026-12-05)

The user's goal, in their words: "The plan is to make payroll usable by an HR [in Nigeria] for starters."

The payout must be a **structured payout file**. v1 is the lean path:
1. engine and Nigeria starter (spec phase 1);
2. template editor and preview (phase 2);
3. employee assignment and inputs (phase 3);
4. a simple run, a structured payout file, payslips and mark-paid.
Finance two-level approval, the Identity role, remittance schedules, the new reports and the migration/removal phase are LATER, not v1.

Bank-specific formats (including Kuda Business) are out of v1. The Kuda format below was an assumption; the v1 payout
file is a structured, bank-neutral format. Where the spec below conflicts with this section, this section wins.

# Build spec: Pay Templates payroll (simplified, HR-configurable)

Status date: 2026-12-05
Owner: Payroll product
Audience: engineer(s) implementing the change in `payroll/` and `Identityprovider/`

## 1. Why we are doing this

The current payroll engine tries to be a certified, legally-reviewed tax engine (tax packs, reviewer
credentials, content-hash approvals, quarantined country adapters). It is too complex for HR to operate,
and it still cannot be used end to end for our Nigerian staff:

- The runnable Nigeria pack (`NG-2026-NTA`, [TaxJurisdictionService.js](../payroll/backend/services/TaxJurisdictionService.js))
  only covers PAYE + 8%/10% pension. NHF, NHIA, NSITF and ITF are missing.
- PAYE is annualized per month (`taxable × 12`, `TaxJurisdictionService.js` ~line 4090), so bonus months over-withhold
  and nothing ever trues up.
- Nigerian employee data (state of residence, Tax ID, PFA/RSA PIN, NHF number) is not captured.
- There is no bank payment file or remittance schedule. Nobody can pay from the outputs.

**New model:** HR owns a **Pay Template** per country/entity. A template is an ordered list of pay
components (earnings, deductions, tax bands, employer costs) defined with simple formulas. The app
calculates, gets approval, locks the run, and produces **payslips, a bank upload file, remittance schedules and
reports**. Money is moved by Finance through the bank's bulk-upload screen. The app does **not** move money.

The company (HR + its accountant) is responsible for keeping template rates correct. The app no longer
claims legal certification.

## 2. Decisions already made (do not re-open)

| # | Decision |
|---|---|
| D1 | Pay Templates replace the tax-pack engine as the default. Existing tax packs become **editable and deletable** starter templates. The certification workflow (reviewers, credentials, content-hash approvals, publisher, `/tax-review`) is removed. |
| D2 | No bank integration. Output a **standard bank upload file** (CSV + XLSX). Our payer today is **Kuda Business**, which accepts CSV/Excel bulk transfers (account number, bank code, amount, narration). Per-bank column mapping is a later, optional feature. |
| D3 | Approval is **configurable per organization**: either one approval step (HR), or HR review then **Finance** approval. A Finance approver role is added in Seemplify Identity. |
| D4 | Past payments are **frozen**: a locked run stores the exact lines and template version used, so later template edits/deletes never change history. |
| D5 | Direct payouts (Kuda/Paystack API), statutory e-filing and Remita payments are **out of scope** for this build. |

## 3. Existing code to reuse

| Need | Reuse | Notes |
|---|---|---|
| Safe formulas | [FormulaEngine.js](../payroll/backend/services/FormulaEngine.js) | Sandboxed parser, no `eval`. Supports `+ - * / %`, comparisons, `&& \|\| !`, dotted paths, `min max abs floor ceil round if`. Use as-is; add functions only if needed. |
| Employee master data | `models/PayrollProfile.js` | Keep `basicSalary`/`allowances` for migration only; template inputs become the source of truth. |
| Bank details + change approval | `routes/banking.js`, `services/BankAccountChangeService.js`, `frontend/lib/payrollBankJurisdictions.mjs` (has NUBAN + Nigerian bank codes) | Bank file reads the employee's primary approved account. |
| Payslip storage / PDF | `models/Payslip.js`, `services/payslipPdfService.js` | Map template lines into existing `earnings`, `deductions`, `employerContributions` arrays so PDF, analytics and reports keep working. PDF already prints `NGN` code (Helvetica has no ₦ glyph). Leave that as is. |
| Runs + statuses | `models/PayrollRun.js` | Reuse statuses: `draft → calculated → pending_approval → approved → exported → paid` (+ `cancelled`). |
| Approval levels + separation of duties | `models/PayrollApprovalPolicy.js`, `routes/payrollCycles.js`, `frontend/app/admin/settings/payroll-workflow/page.tsx` | Already multi-level. The UI hard-codes roles `['owner','admin','hr_manager']`. Make the role per level selectable (see §8). |
| Excel/CSV/PDF libs | `exceljs`, `pdfkit` already in `payroll/backend/package.json` | |
| Existing reports | `routes/reports.js` (summary, department, ytd, export), `routes/payroll.js` (`/runs`, `/payslips`, `/analytics/*`) | Keep. They read payslip arrays, which we continue to populate. |

## 4. Data model

All collections are scoped by `organizationId` (and optionally `employerEntityId`). Follow existing model conventions.

### 4.1 `PayTemplate` (new: `models/PayTemplate.js`)

```js
{
  organizationId, employerEntityId (nullable),
  name,                       // "Nigeria – Standard staff"
  countryCode,                // "NG" (informational; drives starter defaults only)
  currency,                   // "NGN" – the template pays in one currency
  payFrequency,               // "monthly" (v1: monthly only; keep field for later)
  taxYear: { startMonth: 1 }, // 1 = calendar year
  status: 'active' | 'archived',
  version: Number,            // increments on every saved edit
  inputs: [InputDef],         // per-employee and per-run values HR fills in
  components: [ComponentDef], // ordered as HR wants them shown on payslips
  createdBy, updatedBy, timestamps
}
```

`InputDef`:
```js
{ key: 'basic', label: 'Basic salary', type: 'money'|'number'|'text'|'select'|'date',
  scope: 'employee' | 'run',          // employee = set once on profile; run = entered per run (e.g. bonus)
  required: Boolean, options: [{value,label}], defaultValue,
  sensitive: Boolean }                // e.g. tax_id – mask in lists
```

`ComponentDef`:
```js
{
  code: 'pension_ee',                 // unique in template, [a-z][a-z0-9_]*; used in formulas
  name: 'Pension (employee)',
  kind: 'earning' | 'deduction' | 'tax' | 'employer_cost' | 'info',
  formula: '(basic + housing + transport) * 0.08',   // for all kinds except tax
  tax: {                              // only when kind === 'tax'
    taxableFormula: 'gross - pension_ee - nhf - rent_relief',   // per-period taxable amount
    bands: [{ upTo: 800000, rate: 0 }, { upTo: 3000000, rate: 15 }, ... , { upTo: null, rate: 25 }], // ANNUAL bands
    method: 'annualized' | 'cumulative',
    exemptWhenFormula: 'gross * 12 <= 840000',  // optional; tax = 0 when true
    allowRefund: false                // cumulative only; see §5.3
  },
  taxable: Boolean,                   // earnings: included in `gross_taxable` helper
  showOnPayslip: Boolean,             // info lines default false
  rounding: { unit: 0.01 | 1, mode: 'half_up' },
  remittance: {                       // drives remittance schedules (§7.3); optional
    payee: 'fixed' | 'employee_input',
    value: 'NSITF' | 'state_of_residence',  // fixed name or the input key that names the payee
    employeeIdInput: 'rsa_pin'        // input whose value identifies the employee to that payee
  },
  sortOrder: Number,
  active: Boolean
}
```

### 4.2 `PayTemplateVersion` (new)

Immutable snapshot `{ templateId, version, contentHash (sha256 of inputs+components), snapshot, createdBy, createdAt }`,
written on every save. Runs pin `templateId + version`. This is what makes deletes safe (D4).

### 4.3 Employee assignment (extend `PayrollProfile`)

```js
payTemplate: { templateId, assignedAt, assignedBy },
payInputs: { basic: 500000, housing: 300000, transport: 200000, annual_rent: 1200000,
             state_of_residence: 'LA', tax_id: '...', pfa: 'ARM Pension', rsa_pin: 'PEN...', nhf_number: '...' },
openingYtd: { taxYear: 2026, periods: 0, taxable: 0, tax: 0 }  // prior-employer figures, optional
```

Validate `payInputs` against the template's `InputDef`s on save (required, type, select options).

### 4.4 Run + payslip additions

- `PayrollRun`: add `payTemplateRefs: [{ templateId, version }]`, `runInputs: { [userId]: { bonus: 1000000, ... } }`
  (scope `run` inputs and one-off lines), `bankExports: [{ exportId, format, fileSha256, rowCount, total, createdBy, createdAt }]`,
  `paidAt`, `paidBy`, `paymentReference`.
- `Payslip`: add `templateRef: { templateId, version, contentHash }` and
  `lines: [{ code, name, kind, amount, base, formula, remittancePayee, remittanceEmployeeId }]`.
  Still populate `earnings`, `deductions` (`isPreTax` for deductions referenced by the tax `taxableFormula`),
  `employerContributions` (`liabilityCode = code`, `remittanceAuthority = payee`) and `taxBreakdown` so existing readers work.

### 4.5 `BankExportFormat` (v1: code constants, not a collection)

Ship two built-in formats in code: `standard_ng` and `kuda_business`. Make it a collection only when per-bank
mapping (D2, later) is built.

## 5. Calculation engine (`services/PayTemplateEngine.js`, new, pure)

Pure function, no DB access, so it is trivially unit-testable:

```js
calculate({ template, employeeInputs, runInputs, ytd, period }) → { lines, totals, warnings, errors }
```

### 5.1 Evaluation context

| Variable | Meaning |
|---|---|
| `<input key>` | employee- and run-scope inputs (missing optional money inputs = 0) |
| `<component code>` | value of an already-evaluated component |
| `gross` | sum of `earning` components |
| `gross_taxable` | sum of `earning` components with `taxable: true` |
| `period.month`, `period.index` | 1–12; index within tax year |
| `ytd.<code>` | sum of that component on **locked** payslips this tax year (before this run) |

### 5.2 Rules

1. **Order by dependency, not display order.** Build a graph from identifiers each formula references, topologically
   sort; `gross`/`gross_taxable` depend on all earnings. **Reject at save time** on cycles, unknown identifiers, or
   parse errors, with a message naming the component.
2. Evaluate each component, then round per `rounding` (half-up). Do tax band arithmetic in integer minor units
   (kobo), using `BigInt` or `StatutoryMoneyService`, to avoid float drift across bands.
3. `info` components are calculated but never paid (e.g. `rent_relief`).
4. `net = gross − Σ deductions − Σ tax`. **Net < 0 is a blocking error** for that employee.
5. `employer_cost = gross + Σ employer_cost components`.
6. Return a per-line trace (formula, resolved base, result) for the review grid and audit.

### 5.3 Tax component

Let `T = taxableFormula` (this period), `B` = annual bands, `P` = periods per year (12).

- **annualized:** `tax = bandTax(T × P, B) / P`.
- **cumulative (default for Nigeria):**
  - `n` = periods elapsed in the tax year **for this employee**, counted from the later of the tax-year start and the
    employment start, including this period. If `openingYtd` is set, count from tax-year start and add its values.
  - `cumTaxable = ytd.taxable + openingYtd.taxable + T`
  - `taxDueToDate = bandTax(cumTaxable, B scaled by n / P)`
  - `tax = taxDueToDate − (ytd.tax + openingYtd.tax)`
  - If `tax < 0`: clamp to 0 when `allowRefund` is false (it self-corrects in later periods); otherwise emit a
    refund earning line.
- `exemptWhenFormula` true → `tax = 0` (still record `T` for YTD).
- YTD comes only from payslips in runs with status `approved | exported | paid` for the same template tax component code
  and tax year. Never from mutable profile totals.

## 6. Nigeria starter template (must ship, must match fixtures exactly)

Inputs: `basic`, `housing`, `transport` (money, employee, required); `other_allowance` (money, employee);
`bonus`, `arrears`, `other_deduction` (money, run); `annual_rent` (money, employee); `state_of_residence`
(select: 36 states + FCT, required); `tax_id`, `pfa`, `rsa_pin`, `nhf_number` (text, employee, sensitive).

| Code | Kind | Formula / config | Remittance payee |
|---|---|---|---|
| `basic`, `housing`, `transport`, `other_allowance`, `bonus`, `arrears` | earning (taxable) | the input of the same name | – |
| `pension_ee` | deduction | `(basic + housing + transport) * 0.08` | employee_input `pfa`, id `rsa_pin` |
| `nhf` | deduction | `basic * 0.025` | fixed `Federal Mortgage Bank (NHF)`, id `nhf_number` |
| `rent_relief` | info | `min(500000, annual_rent * 0.20) / 12` | – |
| `paye` | tax | taxable `gross - pension_ee - nhf - rent_relief`; bands 0–800k 0%, –3M 15%, –12M 18%, –25M 21%, –50M 23%, above 25%; `cumulative`; exempt when `gross * 12 <= 840000` | employee_input `state_of_residence`, id `tax_id` |
| `other_deduction` | deduction | input | – |
| `pension_er` | employer_cost | `(basic + housing + transport) * 0.10` | employee_input `pfa`, id `rsa_pin` |
| `nsitf` | employer_cost | `gross * 0.01` | fixed `NSITF` |
| `itf` | employer_cost | `gross * 0.01` | fixed `ITF` |

Label the template in the UI: *"Starter template based on the Nigeria Tax Act 2025 and common statutory rates.
Your organisation is responsible for confirming rates with its tax adviser."* NHIA is not included by default
(scheme-dependent). HR can add it.

### 6.1 Acceptance fixtures (unit tests, exact to the kobo)

**A. Ordinary month** (basic 500,000; housing 300,000; transport 200,000; annual_rent 1,200,000; January; no YTD):

| Line | Amount |
|---|---|
| gross | 1,000,000.00 |
| pension_ee | 80,000.00 |
| nhf | 12,500.00 |
| rent_relief (info) | 20,000.00 |
| paye taxable | 887,500.00 |
| **paye** | **142,250.00** |
| **net** | **765,250.00** |
| pension_er / nsitf / itf | 100,000.00 / 10,000.00 / 10,000.00 |
| employer cost | 1,120,000.00 |

(Annual check: taxable 10,650,000 → 0 + 330,000 + 1,377,000 = 1,707,000 ÷ 12 = 142,250.)

**B. December bonus, cumulative** (same employee paid A for Jan–Nov, i.e. `ytd.taxable` 9,762,500 and `ytd.tax` 1,564,750; December `bonus` 1,000,000):
paye taxable 1,887,500; cumTaxable 11,650,000 → annual tax 1,887,000 → **December PAYE 322,250.00**
(= 142,250 regular + 180,000 at 18% on the bonus). Under `annualized` the same month gives **348,875.00**. Assert both.

**C. Low earner** (basic 100,000 only): pension_ee 8,000; nhf 2,500; taxable 89,500 → **PAYE 3,425.00**; net 86,075.00.

**D. Minimum-wage exemption** (basic 70,000 only): **PAYE 0.00**; pension_ee 5,600; nhf 1,750; net 62,650.00.

**E. Mid-year joiner** (starts 1 July, A's salary, no opening YTD): July `n = 1` → PAYE 142,250.00 (bands scaled 1/12).
Joiner **with** openingYtd `{ periods: 6, taxable: 5,325,000, tax: 853,500 }` → July PAYE 142,250.00, `n = 7`.

**F. Negative net** (`other_deduction` larger than net) → blocking error, run cannot be submitted.

## 7. Run workflow and outputs

### 7.1 Run

1. HR creates a run for a period and template(s). Employees = active profiles assigned to those templates.
2. Engine calculates → status `calculated`. Show a **grid**: one row per employee, one column per visible component,
   plus gross / total deductions / tax / net / employer cost, and **Δ vs last locked run** per employee with a reason
   tag (new starter, leaver, input changed, one-off line).
3. HR can edit run-scope inputs (bonus, arrears, one-off deduction) per employee and recalculate. Employee-scope
   inputs are edited on the profile, never in the grid.
4. Blocking errors (missing required input, no approved bank account, negative net) are listed per employee.
   The run can only be submitted when there are none, or when the blocked employees are explicitly excluded.
5. Submit → `pending_approval` → approval levels per policy (§8) → `approved` (locked: lines, template version, YTD frozen).
6. Reject at any level → back to `calculated` with a required comment.
7. Retraction of an approved but unpaid run: keep the existing `PayrollRetractionService` semantics. Paid runs cannot be retracted. Corrections go into next period's `arrears` / `other_deduction`.

### 7.2 Bank upload file (after `approved`)

Formats `standard_ng` and `kuda_business`, CSV and XLSX:

| Column | Source | Rule |
|---|---|---|
| S/N | row number | |
| Beneficiary Name | approved bank account name | |
| Account Number | approved account | **text**, exactly 10 digits, leading zeros preserved (XLSX cell type string) |
| Bank Code | approved account | CBN code from the existing Nigerian bank list |
| Bank Name | approved account | |
| Amount | `net` | plain number, 2 dp, no thousands separator, no currency symbol |
| Narration | `"Salary <Mon YYYY>"` | max 30 chars, configurable prefix on the org |

- No header/footer rows beyond the column header row. No totals row, because bank uploaders reject it. Show the totals in the UI instead.
- Exclude employees with net 0. Block export if any included employee lacks a valid account.
- `kuda_business`: **before coding, download Kuda's template** (Kuda Business web → Payments → *Upload a CSV or
  Excel file* → *Download Template*, and *Download Bank Codes*), match its headers and order exactly, and
  check the template into `payroll/backend/services/__tests__/fixtures/kuda-bulk-template.*`.
  Until then `standard_ng` is the default.
- Each export is logged on the run (`bankExports`) with SHA-256 of the file, row count, total and actor. Re-export is
  allowed but logged. First export moves the run to `exported`.

### 7.3 Remittance schedules (after `approved`)

For every component with `remittance`, group lines by payee (fixed name, or the employee's input value, e.g. PAYE
by `state_of_residence`, pension by `pfa`). One CSV/XLSX per payee, plus a summary sheet:
`Period | Payee | Component | Employee | Employee ID (tax_id / rsa_pin / nhf_number) | Base | Amount`.
Pension schedules include employee + employer pension lines together per PFA.

### 7.4 Payslips

Generated on approval from `lines` (`showOnPayslip`), via the existing PDF service. Employees see them in the
existing self-service `payslips` page. Email delivery uses the existing mail client.

### 7.5 Mark paid

A user with run-execute or final-level approve permission sets `paid` with paid date + optional bank reference.
Payslips and `employees[].status` become `paid`. Paid runs are read-only.

## 8. Approval and roles

- **Policy UI** (`payroll-workflow` settings page): per level, choose who approves: `HR manager`, `Finance approver`,
  `Admin/Owner` (multi-select), plus `minimumApprovals` and separation of duties. Presets: *"HR approves"*
  (1 level) and *"HR reviews, Finance approves"* (2 levels: `hr_manager` → `payroll_finance`). Default for new orgs:
  *HR approves*.
- **Identity** (`Identityprovider/src/config/accessControlCatalog.js`): add a delegable role preset
  **Payroll finance approver** granting on `payroll-management`:
  `payrollrun:view`, `payrollrun:approve`, `payslip:view:all`, `report:view:all`, `report:export`.
  It must **not** grant `payrollrun:manage`, `compensation:manage:all`, `salary:*`, `admin:settings` or `tax:configure`.
  Surface it as a role value the payroll app can match (e.g. `payroll_finance`) in the existing claims.
- **Payroll backend**: approval endpoints check the actor's role against the **current level's** roles (not just
  "is HR admin"). Finance users get a narrow UI: Runs → review → approve/reject, download bank file and reports.
- Per `AGENTS.md`: Identity change needs focused contract tests, production OIDC-start smoke coverage and an
  authenticated browser acceptance pass.

## 9. Reports (template-aware)

Keep existing reports working (they read payslip arrays). Add:

| Report | Content | Filters |
|---|---|---|
| Payments | per run: employee, account, net, export file, paid date/reference | period range, status |
| Component totals | any component by month (PAYE by state, pension by PFA, NHF, NSITF, ITF) | component, payee, period range |
| Employee pay history | one employee month by month, all lines | employee, year |
| Annual tax summary | per employee: gross, reliefs, taxable, tax by month and total, for year-end returns | tax year |
| Run comparison | Δ by employee and component between two runs, with reason | two runs |

All export to CSV/XLSX. Old (legacy-engine) runs appear in history and totals unchanged.

## 10. UI pages (`payroll/frontend/app/admin`)

1. **Settings → Pay templates** (new): list (name, country, employees assigned, version), *New from starter*
   (Nigeria + converted country packs), clone, archive, delete.
   **Editor:** inputs table; components table (drag to reorder, kind, formula with inline validation errors,
   rounding, taxable, show on payslip, remittance); tax component editor (bands table, method, exemption);
   **Preview calculator**: enter sample inputs, see every line with trace. Use fixture A as the default sample.
2. **Employees → employee**: template picker + inputs form generated from `InputDef`s; opening YTD (collapsed).
   Bulk assign + CSV import of inputs for many employees.
3. **Run** (replace `admin/run` + `admin/runs/[id]`): period + template selection → grid (§7.1) → submit.
4. **Approvals**: queue for the actor's level; approve/reject with comment.
5. **Run detail** after approval: downloads (bank file CSV/XLSX, remittance schedules, payroll register, payslips ZIP),
   mark paid, export log.
6. **Reports**: add the §9 reports to `admin/reports`.
7. Remove `tax-review`, Settings → Tax reviewer team, and tax publish/certification screens (phase 6).

Use the existing page patterns, `lib/pageGuide.ts` entries and theme. Update the guide copy: *"Seemplify
calculates payroll and prepares bank and remittance files. Payments are made from your bank."*

## 11. Deleting templates and retiring the old engine

- **Delete template:** if never used by a locked payslip → hard delete (and its versions). If used → archive (hidden,
  not assignable) and keep versions, because history depends on them. UI says "Delete". The backend decides which.
  Block delete while employees are still assigned (show the count and offer reassign).
- **Organization setting `payrollEngine: 'templates' | 'legacy'`** during migration. New orgs: `templates`.
  Our org switches after one parallel month (§13).
- **Migration script** (`scripts/migrateTaxPacksToPayTemplates.js`, idempotent, dry-run flag):
  - each org's active tax jurisdiction config + version → one `PayTemplate` (bands → tax component; statutory rules →
    deduction/employer_cost components; employee tax fields → inputs);
  - each `PayrollProfile`: `basicSalary` → `basic`, allowances by type (`hra` → `housing`, `transport` → `transport`,
    others → `other_allowance` or individually named inputs), `employeeTaxInputs` → matching inputs;
  - report anything it could not map. Never delete source data in this script.
- **Phase 6 removal** (after all orgs on `templates`): reviewer registry, automated technical review, publish
  routes and content-hash approvals in `TaxJurisdictionService.js`; `tax-review` frontend; candidate registry
  (`services/tax/*`); quarantined adapters under `services/countryAdapters/*` and the country `*Service.js` files
  once their starter templates exist; associated tests and `test:tax`; docs `payroll-tax-pack-certification.md`
  and `payroll-tax-and-currency-coverage.md` (replace with a short template guide). Keep models readable so legacy
  payslips still render.

## 12. Delivery phases (each ships to `main` independently, with tests)

| Phase | Scope | Done when |
|---|---|---|
| 1 | `PayTemplate`, `PayTemplateVersion`, `PayTemplateEngine` (pure), Nigeria starter, save-time validation | Fixtures A–F pass exactly; cycle/unknown-identifier tests pass |
| 2 | Template CRUD API + editor UI + preview calculator; delete/archive rules | HR can create the Nigeria template from starter, edit, preview fixture A in browser |
| 3 | Employee assignment, inputs form, bulk CSV import, opening YTD | 10 synthetic employees assigned via CSV |
| 4 | Run grid, run inputs, blocking errors, submit/approve/reject/lock with configurable levels; Identity finance role | Both approval presets work end to end; finance user cannot edit salaries (API-tested) |
| 5 | Bank file (standard + Kuda), remittance schedules, payslips, mark paid, §9 reports | Kuda test upload of a 2-row file accepted in Kuda Business; schedules reconcile to run totals |
| 6 | Migration script, `payrollEngine` switch, removal of certification workflow and legacy screens | Legacy payslips still viewable; `npm test` green; removed routes return 404 |

## 13. Testing and release checklist

- **Unit:** engine (fixtures A–F, rounding, ordering, cycles, unknown vars, net < 0, refund on/off, exemption),
  bank file (leading zeros, 10-digit check, no totals row, amounts format, XLSX string cells), remittance grouping,
  delete vs archive, migration mapping.
- **API:** permission tests per role (HR, finance approver, line manager, employee) for every new endpoint;
  separation of duties; locked-run immutability (edits rejected after `approved`); template edit after lock does not
  change locked payslips (D4).
- **Browser (Playwright, authenticated via Seemplify Identity):** create template → assign → run → approve (2-level
  preset) → download bank file → mark paid → payslip visible to employee → reports show the run.
- **Parallel run:** one month for our Nigerian staff alongside the current process. Accountant signs off the variance
  report before we switch `payrollEngine` to `templates`.
- **Deployment:** per `AGENTS.md`. Work on `main`, deploy the exact tested commit, verify the live revision plus
  OIDC/authenticated smoke. No production secrets in code, logs or test fixtures (use synthetic employees, account
  numbers and Tax IDs only).

## 14. Out of scope (do not build now)

Direct payouts via Kuda/Paystack/Flutterwave APIs, Remita or state-portal e-filing, multi-currency within one
template, non-monthly frequencies, per-bank column-mapping UI, NHIA scheme logic beyond a plain formula component.
