## SS-16 phase 5 QA round 1: FAIL (2 blockers) at `d661abb9`

Tested `d661abb99791beb67185ae17e317c39aca05a910`, detached, with synthetic data only. The full evidence is in `INDEX.md` on branch `qa-evidence/ss16-ph5-r1` @ `4a2ac55f0ad56ce07557526563931712441349ae`.

**Gates (each run twice):**

| Gate | Result |
|---|---|
| Backend | 1254/1254 |
| Replica-set suite | 172/172 |
| Lint, tsc, build | clean |
| Playwright payruns | 12/12 ×2 |
| API phase 5 | 207/208 (the one fail is M1, by design) |
| Phase 4 regression | 91 + 31 + 30 all pass |

**Works and reconciles:**

- **Fixture A:** the standard CSV matches byte for byte (`1,Ada Fixture,0012345678,044,Access Bank,765250.00,Salary Jan 2025`). Bank 765,250 + remittance 354,750 = employer cost 1,120,000. PAYE LA is 142,250.
- **Rounding run:** bank, PAYE, employer-side schedules and gross all reconcile to the kobo.
- **Mark paid:** works only on approved or exported runs. A second call answers 409 and keeps the first reference; a stale second tab is refused too.
- **Roles:** finance downloads but cannot write; employees and viewers get 403.
- **Edge cases:** zero-net rows are skipped; CSV injection is guarded in CSV and XLSX; missing or changed bank accounts block export.
- **§9 reports:** all five work in the API and the UI.

**Blockers**

1. **B1: the Kuda Business layout is an unverified placeholder.**
   - There is no `kuda-bulk-template.*` fixture, so §12's exit criterion ("Kuda test upload of a 2-row file accepted") is not met.
   - Repro: `GET /pay-runs/output-settings` shows `kuda_business` with `verified:false`.
   - Needs someone with Kuda Business access.
2. **B2: the run detail page is 470 px wide at a 375 px viewport** on exported and paid runs (WCAG 1.4.10).
   - Cause: the grid items in `RunOutputsPanel` have no `min-w-0`, so the Bank upload file card sets the column width.
   - Repro: `/admin/runs/<exported id>` at 375×812, then check `scrollWidth`.

**Minors:**

1. M1: an invalid account (9 digits, unknown bank code) is refused only at export, after approval.
2. M2: the remittance Base column is empty except for PAYE.
3. M3: payees are raw input values (`LA`, free-text PFA names).
4. M4: the payments report shows the current account, not the one paid (found by reading the code).
5. M5: the mark-paid date `max` uses the local date while the server uses UTC (found by reading the code).
6. M6: /admin/reports axe issues, which look pre-existing: unlabelled selects in the old bar, no title, dark thead contrast 3.82.
7. M7: payroll-workflow has no title.
