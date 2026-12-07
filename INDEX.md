# SS-16 phase 5 round 2: QA evidence

- **Tested SHA:** `b458173e7f671161d2e1c43c8fe41ef5529f4f87` (feat/ss16-phase5-outputs-8117fa, local only), checked out detached in worktree qa-ph5r1. No product code edited.
- **Delta since round 1:** d661abb9..b458173e (2 commits, 26 files).
- **Data:** synthetic only. Stub OIDC IdP 5714, backend 5716, frontend 5717, mail stub 5020, Mongo replica set 58347 (`qa_p5`). Playwright stack on 5006/5007; both ports were checked free before use.
- **Screenshots:** branch `qa-evidence/ss16-ph5-r2` @ `16c4376bd4f83d3c2ecc675a04fa7df2f1709b67`.

## Verdict: PASS (0 blockers, 3 minors, 1 nit)

B1 (Kuda) is treated as owed by the user, as instructed. The export gate holds: Kuda cannot be exported or made the default, and it shows "Pending verification".

## Gates

| Gate | Result | Log |
|---|---|---|
| Frontend install, lint, tsc, build | clean ×2 | frontend-checks-{1,2}.log |
| Backend jest (machine busy) | 1259/1261 ×2, 1 skipped, 1 failure each run (see N1) | backend-tests-{1,2}.log |
| Replica-set suite (machine busy) | 181/181, then 179/181 (see N1) | backend-tests-rs-{1,2}.log |
| Backend jest (machine quiet) | 1260/1261 ×2 (the 1 skip is "OWED BY USER: Kuda template fixture") | backend-tests-quiet-{3,4}.log |
| Replica-set suite (machine quiet) | 181/181 ×2 | backend-tests-rs-quiet-{3,4}.log |
| Playwright payruns (system Chrome, repo config) | 12/12 ×2 | playwright-payruns-{1,2}.log |
| API phase 5 round 2 (api-ph5r2.js) | 233/233, on 3 clean runs | api-ph5r2-{1,2}.log, api-ph5r2-regr.log |
| Legacy runs, phase 4 regression (api-ph4 / ph4c / ph4r2) | 2/2; 91/91, 31/31, 30/30 | *-regr.log |
| Browser: functional | 22/22 | ui-ph5r2-functional.log |
| Browser: reflow and axe | 72/72 | ui-ph5r2-reflow.log, ui-guide-probe.log |

## 1. Fixture A reconciliation (rerun)

**Standard CSV, byte for byte, from the API and from the UI button:**

```
S/N,Beneficiary Name,Account Number,Bank Code,Bank Name,Amount,Narration\r\n
1,Ada Fixture,0012345678,044,Access Bank,765250.00,Salary Jan 2025\r\n
```

- The CSV has no BOM and no totals row. The UI download for January 2026 says "Salary Jan 2026".
- **Remittance:** Lagos State IRS 142,250.00 + Example PFA One 180,000.00 (80,000 employee + 100,000 employer) + NHF 12,500.00 + NSITF 10,000.00 + ITF 10,000.00 = **354,750.00**.
- **Total:** bank 765,250.00 + remittance 354,750.00 = employer cost **1,120,000.00**.
- **Edge-case run B2 reconciles to the kobo:**
  - bank file = net 2,300,336.10;
  - PAYE = tax 405,450.00;
  - employer side = employer cost − gross;
  - net + employee deductions + tax + other deduction = gross.
- CSV-injection guards, the zero-net skip, the concurrent double export ([200, 409], one entry), roles, wrong states, legacy runs and the §9 reports all pass as in round 1. See api-ph5r2.log.

## 2. Round 1 findings

| # | Round 1 | Round 2 result | Evidence |
|---|---|---|---|
| B1 | Kuda layout unverified | **Gated.** Export answers 409 `PAY_RUN_FORMAT_UNVERIFIED`, also for XLSX and with confirmReexport. Making it the default answers 400 `FORMAT_UNVERIFIED`. The UI radio is disabled with "Pending verification", and so is the settings option. The template and 2-row upload remain **owed by the user**. | api K checks; ![kuda](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-01-hr-kuda-pending-verification.png?raw=true) ![settings](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-07-owner-output-settings-kuda-disabled.png?raw=true) |
| B2 | Run page 470 px wide at 375 | **Fixed.** `scrollWidth` is 375 in light and dark on exported, paid, finance and repaired runs, the reports page, the run grid (/admin/run), run history and workflow settings. The sr-only "Download … for <payee>" labels are clipped inside their scroll regions (`role=region`, `position: relative`, `overflow-x: auto`); none is unclipped past the edge. | ui-ph5r2-reflow.log; ![375 dark](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-02-run-paid-dark-375.png?raw=true) ![375 light](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-10-run-exported-light-375.png?raw=true) |
| M1 | Invalid account found only at export | **Fixed.** A 9-digit account blocks at calculate, and so do `BANK_CODE_NAME_MISMATCH` (058 with "Access Bank") and a lookalike name `UNKNOWN_BANK_CODE` ("Acess Bank"). | api M1 and N checks |
| M2 | Base column empty | **Fixed.** Pension 1,000,000.00 (basic + housing + transport), NHF 500,000.00 (basic), NSITF and ITF 1,000,000.00. | api M2 |
| M3 | Raw payee names | **Fixed.** "Lagos State IRS", "Ogun State IRS", "FCT IRS". "example  PFA-one." merges into "Example PFA One". | api A remittance, B2 XLSX sheets |
| M4 | Payments report showed the current account | **Fixed.** After Ada's profile changed to …9999, run A still shows ****5678, with source "Bank file PR-2025-01-001-B02". | api M4 |
| M5 | Paid-date `max` local vs server UTC | **Fixed** (Lagos on both sides). See section 3. | api L, UI |
| M6 | /admin/reports axe | **Mostly fixed.** The selects are labelled, the title is "Payroll reports · Seemplify Payroll", and the thead contrast is raised. Remaining: see N3. | ui reflow axe |
| M7 | payroll-workflow title | **Fixed:** "Payroll workflow · Seemplify Payroll". | ui |

## 3. New flows

**Kuda cannot be exported or made the default.** See B1 above.

**A re-export needs a confirm that names the prior export.**

- API: 409 `PAY_RUN_REEXPORT_CONFIRM` with `lastExport` B01 (who, rows, total). Nothing is logged.
- With `confirmReexport` the export is logged as B02 with `reexportConfirmed: true`, and the history reads "re-export confirmed after …-B01".
- UI: the button changes to "Make another bank file", with an "Already made: …-B01 by p4-hr1 …" note.
- The dialog "Make a second bank file?" names B01, the author, the time, the rows, the total and the double-pay risk. "Keep the earlier one" makes no file.
- Screenshot: ![reexport](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-02-hr-reexport-confirm.png?raw=true)

**Retracting an exported run needs "bank file not uploaded", and that is audited.**

- API: without the flag, 409 `PAY_RUN_RETRACT_EXPORTED` lists the exports and the run stays exported. HR (not owner/admin) gets 403.
- With the flag (owner): the run is cancelled, its payslips are removed, and the history comment reads "… [Bank file PR-2025-02-001-B01 confirmed not uploaded by p4-owner]".
- UI: the retract form shows the warning and the checkbox. Submitting unticked shows an error, moves focus to the checkbox and leaves the run exported. Ticked, the run is retracted and the comment is recorded.
- Screenshot: ![retract](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-05-owner-retract-needs-not-uploaded.png?raw=true)

**"Finish marking paid" repairs payslips after a partial mark-paid.**

- Setup: the run was set to paid directly in the database while its payslip stayed approved.
- API: `/outputs` gives `payslips.unpaid` 1, and the run's `actions.canFinishMarkPaid` is true for HR and false for finance.
- Finance gets 403. HR's mark-paid answers 200 `alreadyPaid`, and the payslip is paid with the *run's* date and reference, not the new request body.
- UI: the card reads "1 payslip still shows as not paid … Finish marking paid". One click pays the payslip (QA-PARTIAL-UI) and the card goes away. Finance does not see the card.
- Screenshot: ![finish](https://github.com/Dewinsight/seemplify/blob/16c4376bd4f83d3c2ecc675a04fa7df2f1709b67/b458173e/screenshots/P5R2-04-hr-finish-marking-paid.png?raw=true)

**A branchCode change after approval blocks export.**

- 044 → 058, with the name changed to GT Bank: 409 `ACCOUNT_CHANGED_SINCE_APPROVAL`.
- Branch code cleared, so the same bank routes by name: still `ACCOUNT_CHANGED_SINCE_APPROVAL`. This shows the hash covers the raw code.
- Restored exactly: 200.

**A misspelled bank name blocks export.**

- "Acess Bank" with no code, after approval: export 409 `UNKNOWN_BANK_CODE` ("looks like Access Bank").
- At calculate, the row is blocked with the same code.
- A name resembling no listed bank ("Example Microfinance Ltd") is not blocked. It becomes a manual payment, and a run with nothing payable by file answers 409 `PAY_RUN_NOTHING_TO_PAY`.

**The paid date is validated in Lagos time.**

- Server rule with a fixed clock: at 23:30Z on the 7th (00:30 on the 8th in Lagos), the 8th is accepted and the 9th is refused `IN_FUTURE`. At 22:59Z (23:59 in Lagos) the 8th is refused and the 7th accepted.
- Live API: Lagos tomorrow is refused, Lagos today is accepted.
- UI: the date picker's `max` equals today in Africa/Lagos.

**Mark paid stays idempotent.** A second call answers 200 `alreadyPaid` with the first reference, date and revision kept. Finance gets 403.

## 4. Regressions

- Phase 4 run, approval and lock flows: api-ph4 91/91, api-ph4c 31/31, api-ph4r2 30/30.
- Finance role: reads and downloads; gets 403 on mark-paid, email, settings and every pay-data write; does not see the repair card.
- Legacy runs: 2/2. Legacy runs are refused on every new route. A legacy `processing_payment` run with a `processing` payslip appears in the Payments report (S3).
- Payslip email is idempotent (4 sent, 1 `no_email`, then all `alreadySent`).
- The Page Guide's Done closes it at 375 and 1440, dark and light, on the dashboard, a run page and reports (ui-guide-probe.log).

## Findings

No blockers. Every round 1 finding is fixed or gated, and every new flow works. The findings below are minor, and N1 to N3 come from before phase 5.

**N1. Timing-sensitive backend tests fail when the machine is busy. Pre-existing; not a code regression.**

- Seen while the suites ran alongside two frontend builds and up to 32 Chrome sessions:
  - `payTemplatesRoute.test.js` "write deadline … (QA r3)" got 503 instead of 201/200 (a 300 ms `bufferTimeoutMS`), once in each run;
  - replica-set run 2: `paySetupReplicaSet` S6 (1,000-row call) and `payRunsReplicaSet` "S-1 … freezes" (`PoolClearedOnNetworkError`, server monitor timeout; that suite took 706 s).
- On a quiet machine: 1260/1261 and 181/181, twice. The one skip is "OWED BY USER: Kuda template fixture".
- None of these tests or their middleware changed in the phase 5 delta.
- **Repro:** run `npm test` while `npm run build` and a Playwright run are going.
- **Suggestion:** give the 300 ms deadline tests headroom, or run them serially.

**N2. The run header says "Paid on <scheduled pay date>" on runs that are not paid. Pre-existing label, now misleading.**

- An *exported* run shows "Exported … · Paid on 31 January 2026".
- A paid run shows "Paid on 31 January 2026" in the header while its Paid card says "Paid on 2 February 2026".
- Phase 5 made "paid" a real state, so the scheduled pay date needs a different label (for example "Pay date").
- **Repro:** open `/admin/runs/<exported run>`. The line is at `app/admin/runs/[id]/page.tsx:73` (from c637c068).

**N3. axe contrast and name issues remain on older pages. Pre-existing; the new phase 5 views have 0 violations.**

- `/admin/reports`, dark mode: the older analytics part has `.py-4 > .mt-1` at 3.82 and small `text-zinc-500` labels at 3.46. The M6 items themselves are fixed.
- `/admin/runs` (run history): contrast 3.18 and 3.97, plus `label-content-name-mismatch` on legacy run links (`aria-label="Open Jun 2021 payroll run"`).
- `/admin/settings/payroll-workflow`, dark mode: contrast 3.9 and 4.09.
- **Repro:** axe at 375 or 1440, dark (ui-ph5r2-reflow.log).

**N4 (nit). "1 payments" in the re-export texts.**

- It appears in the "Already made: … 1 payments" note, the "Make a second bank file?" dialog and the history notes ("1 payments, 765250.00").
- **Repro:** export once, then look under the bank file button.

## Not covered

- The Kuda 2-row upload (owed by the user).
- A run mixing bank-file and manual payments with `acknowledgeManualPayments` (review N5). Only the all-manual case was run.
- Real email delivery (a local stub stood in).
- The deferred items N4 and N-c.

## Teardown

See teardown.txt.
