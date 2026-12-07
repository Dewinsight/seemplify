# SS-16 phase 5 round 1: QA evidence

- **Tested SHA:** `d661abb99791beb67185ae17e317c39aca05a910` (feat/ss16-phase5-outputs-8117fa, local only), checked out detached in its own worktree. No product code edited.
- **Diff under test:** e0ac4b46..d661abb9 (2 commits, 33 files).
- **Spec:** payroll-pay-templates-build-spec.md §7.2, §7.3, §9 and §12 phase 5.
- **Data:** synthetic only. Stub OIDC IdP on 5714, backend 5716, frontend 5717, mail stub 5020, Mongo replica set 58347 (db `qa_p5`).
- **Screenshots:** branch `qa-evidence/ss16-ph5-r1` @ `4a2ac55f0ad56ce07557526563931712441349ae`.

## Verdict: FAIL (2 blockers)

Everything that phase 5 builds works and reconciles to the kobo. The verdict fails on two points:

- **B1:** the spec's exit criterion for the Kuda layout is not met.
- **B2:** a mobile reflow regression on the new run page.

If the coordinator treats B1 as a release gate (it needs someone with Kuda Business access), B2 is the only code fix left.

## Gates (each run twice)

| Gate | Run 1 | Run 2 | Log |
|---|---|---|---|
| Backend jest | 1254/1254 | 1254/1254 | backend-tests-{1,2}.log |
| Replica-set suite (one DB suite at a time) | 172/172 | 172/172 | backend-tests-rs-{1,2}.log |
| Frontend install, lint, tsc, build | clean | clean | frontend-checks-{1,2}.log |
| Playwright payruns (system Chrome, repo config unchanged) | 12/12 passed | 12/12 passed | playwright-payruns-{1,2}.log |
| API suite api-ph5.js | 207/208 | 207/208 | api-ph5.log, api-ph5-run2.log (the one fail is finding M1, by design) |
| Legacy runs api-ph5-legacy.js | 2/2 | | api-ph5-legacy.log |
| Phase 4 regression api-ph4 / ph4c / ph4r2 | 91/91, 31/31, 30/30 | | api-ph4*.log |
| Browser pass ui-ph5.js + ui-ph5b.js | see below | | ui-ph5.log, ui-ph5b.log, ui-ph5-overflow.log |

## Fixture A reconciliation

Fixture A: PAYE 142,250.00, net 765,250.00, employer cost 1,120,000.00.

**Standard CSV, byte for byte, from both the API and the UI button:**

```
S/N,Beneficiary Name,Account Number,Bank Code,Bank Name,Amount,Narration\r\n
1,Ada Fixture,0012345678,044,Access Bank,765250.00,Salary Jan 2025\r\n
```

- There is no totals row.
- The account number is text with its leading zeros, and the XLSX cell is a string with numFmt `@`.
- The amount has 2 decimal places, with no separator or currency symbol.
- The `X-File-Sha256` header matches the bytes.
- Each export is logged in `bankExports` (sha256, rows, total, actor), and the first export moves the run to `exported`.
- A re-export is logged as B02, B03 and so on. A stale revision answers 409.
- Two concurrent exports answer [200, 409] and log one entry.

**Kuda CSV:** `Account Number,Bank Code,Amount,Narration,Beneficiary Name`. This order is the code's placeholder. It is labelled "Unverified" in the UI, with a warning.

**Remittance:**

| Payee | Amount |
|---|---|
| LA PAYE | 142,250.00 |
| Example PFA One | 180,000.00 (80,000 employee + 100,000 employer, together) |
| NHF | 12,500.00 |
| NSITF | 10,000.00 |
| ITF | 10,000.00 |
| **Total** | **354,750.00** |

- Bank 765,250 + remittance 354,750 = 1,120,000 = employer cost.
- The ZIP holds a summary plus 5 payee CSVs. The XLSX has 6 sheets.
- The per-payee filter works, and an unknown payee answers 404.
- The UI shows "The schedules match the run totals exactly."

**Edge-case run B2: rounding across all schedules, to the kobo**

| Check | Result |
|---|---|
| Bank file total = run net | 2,300,336.10 = 2,300,336.10 |
| PAYE schedules = run tax | 405,450.00 = 405,450.00 |
| Employer-side schedules = employer cost − gross | 368,666.66 = 368,666.66 |
| Net + employee deductions + tax + other deduction = gross | 2,300,336.10 + 280,361.11 + 405,450.00 + 86,075.00 = 3,072,222.21 |

The run includes Bayo Rounding, whose pay components end in .33, .11 and .77.

**Payslips:**

- The ZIP of PDFs has one `%PDF-` per payslip, from both the API and the UI button.
- The employee sees their own payslip and its PDF; another member gets 403.
- Email: 4 sent and 1 `no_email`. A second press sends nothing new (all `alreadySent`). The stub received 4 messages, each with a unique idempotency key.

## Mark paid

- Validation: `PAID_AT_IN_FUTURE`, `PAID_AT_BEFORE_PERIOD` and an invalid date are refused.
- It is allowed only on approved or exported runs. Draft, calculated, pending, cancelled and legacy runs answer 409 or 404 and produce no file.
- Under `hr_approves`, finance and employees get 403. Under the 2-level preset, finance (the final approval level) marks paid with 200.
- It moves the run, its employees and its payslips to paid.
- **Idempotent:** a second call answers 409 `PAY_RUN_PAID` and keeps the first reference (API). In the UI, a stale second tab (p4-hr2) that submits after p4-hr1 confirmed gets "Someone else changed this run while you had it open. Reload it", and the database keeps `QA-UI-0001` / 2026-02-02.
- A paid run refuses export, retract, calculate, submit, cancel, approve and reject. Downloads still work.
- UI: the confirmation dialog states the count, the net and the date, and says the run becomes read-only. Afterwards the page shows "Paid on 2 February 2026, marked by p4-hr1. Bank reference QA-UI-0001" and the form is gone.

## Roles

| Role | Result |
|---|---|
| Finance | Reads and downloads every output, including the bank file. Gets 403 on mark paid (under `hr_approves`), email, output settings and every pay-data write. |
| Employee (member) | 403 on every new run route. Sees only their own payslips. |
| Viewer (`payrollrun:view`) | 403 on outputs, reports and exports. |

Other checks:

- Another org's run answers 404.
- Malformed ids answer 400 or 404.
- Output settings are owner/admin only. Invalid prefixes are refused, a 20-character prefix saves, the narration stays at 30 characters or fewer, and a stale revision answers 409.

## §9 reports (API and UI)

| Report | What was checked |
|---|---|
| Payments | Includes legacy rows, the masked account, the last export and the paid date and reference. The status filter works. The UI CSV shows `PR-2026-01-001-B03 …,2026-02-02,QA-UI-0001`. |
| Component totals | PAYE by state sums to the run tax. |
| Employee pay history | Checked. |
| Annual tax | Ada 2025: gross 1,000,000; reliefs 112,500; taxable 887,500; tax 142,250. |
| Run comparison | Checked. |

- CSV and XLSX downloads work for finance. The viewer and the employee get 403. An unknown report key answers 404.
- In the UI, all five reports render. CSV downloads were taken for payments, component totals and annual tax. The other two keep the download disabled until an employee or run is chosen, which is correct.

## Edge cases

| Case | Result |
|---|---|
| Missing or unverified bank details | Export is refused with `PAY_RUN_BANK_ACCOUNTS` / `NO_APPROVED_BANK_ACCOUNT`. An account changed after approval gives `ACCOUNT_CHANGED_SINCE_APPROVAL`. |
| Zero net (@Dayo ZeroNet) | The row is skipped as `NET_ZERO`. The UI says "Left out with no net pay: @Dayo ZeroNet." |
| CSV injection | Text cells get an apostrophe guard: beneficiary `'=HYPERLINK(...)`, `'-Chidi Injection`, PFA payee `'=1+2`, tax id `'@SUM(1)`. Holds in both CSV and XLSX. Money and identifier columns are not altered. |
| Rounding | See B2 above: exact to the kobo. |

## Blockers

**B1. The Kuda Business layout is a guess, and the phase 5 exit criterion is not met.**

- Spec §7.2 says to download Kuda's template before coding, match it exactly, and check it into `payroll/backend/services/__tests__/fixtures/kuda-bulk-template.*`.
- §12 says phase 5 is done when a "Kuda test upload of a 2-row file [is] accepted in Kuda Business".
- At d661abb9 there is no fixture. `payRunOutputs.js` ships `KUDA_BUSINESS_PLACEHOLDER` ("Kuda Business (unverified layout)").
- The column order is a guess. A wrong order in a bulk-transfer upload can misroute or reject salary payments.
- **Repro:**
  1. `GET /api/payroll/pay-runs/output-settings` as owner; `formats` lists `kuda_business` with `verified: false`.
  2. `ls payroll/backend/services/__tests__/fixtures/kuda-bulk-template.*` finds nothing.
  3. Screenshot: ![kuda](https://github.com/Dewinsight/seemplify/blob/4a2ac55f0ad56ce07557526563931712441349ae/d661abb9/screenshots/P5-02-hr-kuda-unverified-warning.png?raw=true)
- **Needs:** someone with Kuda Business access downloads the template and the bank code list, the layout is matched to them, and a 2-row test upload is accepted. QA cannot reach Kuda.

**B2. The run detail page scrolls sideways at 375 px (WCAG 1.4.10 reflow). This is new in phase 5.**

- On exported and paid runs, in both dark and light themes, the document is 470 px wide against a 375 px viewport. At 1440 px it fits.
- The phase 4 run page (cancelled runs, which have no "Pay and files") stays at 375.
- **Cause:** the cards in `RunOutputsPanel.tsx` sit in `<div className="grid gap-4 xl:grid-cols-2">` (around line 466). The grid items keep the default `min-width: auto`, so the single column grows to the min-content width of the Bank upload file card. The probe saw the `<section>` at right edge 470.
- **Likely fix:** add `min-w-0` to the grid children or the cards, and check the `fieldset` (`FileTypeChoice`, whose default `min-inline-size` is min-content) and the export log table wrapper.
- **Repro:** open `/admin/runs/<exported run id>` at 375×812, then check that `document.documentElement.scrollWidth` is 470.
- Screenshots:
  - ![375](https://github.com/Dewinsight/seemplify/blob/4a2ac55f0ad56ce07557526563931712441349ae/d661abb9/screenshots/P5-05-run-paid-dark-375.png?raw=true)
  - ![375 light](https://github.com/Dewinsight/seemplify/blob/4a2ac55f0ad56ce07557526563931712441349ae/d661abb9/screenshots/P5-09-run-exported-finance-light-375.png?raw=true)

## Minors

**M1. An invalid account passes calculate and approval, and is refused only at export.**

- A verified account with 9 digits at unknown bank code 999 calculates, submits and approves. Export then answers `PAY_RUN_BANK_ACCOUNTS` / `INVALID_ACCOUNT_NUMBER` (plus `UNKNOWN_BANK_CODE`), and an owner must retract to fix it.
- The spec's "block export" is honoured. But phase 4 calculate blocks only a *missing* account, so the problem shows up after approval.
- **Repro:** api-ph5.js "Femi BadAccount". This is the one failing check of the 207/208.

**M2. The remittance Base column is empty for pension, NHF, NSITF and ITF.**

- Only PAYE carries a base (887,500.00). Spec §7.3 lists `Base` for every schedule; payslip lines store `base: null` for those components.
- **Repro:** All schedules ZIP for run A, then open `Example PFA One.csv`; the Base column is empty.

**M3. Payee names are raw input values.**

- The PAYE schedule and its file name are `LA`, `OG`, `FC`, not the state tax authority.
- PFA payees are free text, so case or spelling variants split into separate schedules.
- **Repro:** the remittance ZIP for B2 names files `remittance-<run>-LA.csv`, `-OG.csv`.

**M4. The payments report shows the employee's *current* account, not the account that was paid.** (Found by reading the code; not reproduced.)

- **Repro:** change Ada's account after run A is paid, then open `GET /pay-reports/payments`; the masked account changes.

**M5. The mark-paid date picker `max` uses the browser's local date, while the server checks UTC.** (Found by reading the code.)

- Near midnight in UTC+1 the picker allows a date that the server refuses as `PAID_AT_IN_FUTURE`.
- **Repro:** read `RunOutputsPanel.tsx`, mark paid form; compare with the server's validation in `payRunOutputs`.

**M6. /admin/reports has accessibility issues. These look pre-existing; the new panel is clean.**

- axe `select-name` on the 2 selects in the older top bar (`.flex.items-center.gap-3 > select`; also present at e0ac4b46).
- `document-title` is missing (the page has no layout or metadata).
- In dark mode, the table head contrast is 3.82:1.
- The new PayReportsPanel's selects have labels, and the report picker is `role="group" aria-label="Report"`.
- **Repro:** axe on `/admin/reports` in dark mode at 1440.

**M7. `/admin/settings/payroll-workflow` has no document title** (carried over from phase 4).

## Not covered

- An actual upload to Kuda Business or any bank (B1).
- Real email delivery: a local stub stood in for the mail API.

## Teardown

See teardown.txt.
