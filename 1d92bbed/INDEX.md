# SS-16 phase 4 QA round 1: final verdict on 1d92bbed: FAIL

- Tested head: 1d92bbed052abaf5e38ba9a537d57703cc8a7eee (feat/ss16-phase4-runs-90acca).
- QA merge: 0bbd6349, i.e. 1d92bbed merged onto origin/dev 0ed52b6b, with the conflict resolved locally as in every round. Not pushed.
- Playwright ran on the branch head itself (worktree qa-ph4-stack).
- Synthetic data only. Real OIDC sign-in against the stub IdP. Random secrets per run.

Each result below says which SHA it covers. The earlier heads' results are in `e40d3ecd/INDEX.md`, `d3a4049c/` (logs only) and the top-level INDEX.md (1cc2e9c2).

## Findings

**Blocking**
1. **Still conflicts with origin/dev** in `payroll/frontend/app/admin/run/page.tsx` (`git merge-tree origin/dev 1d92bbed`). Merge dev and port SS-8 into `run/legacy/page.tsx`. Open since 1cc2e9c2.

**Should-fix**
2. **Run-input toggles still disappear after Calculate and after Recalculate**, and come back after a reload.
   - API: the calculate POST returns `runInputDefs: []`; a GET of the same run returns 1 (`run-input-defs-probe.txt`).
   - UI: ui-ph4 81/84, with both toggle checks failing.
   - No serializer or frontend change since 1cc2e9c2.
3. **Legacy `POST /api/payroll/runs/:id/retract` still moves template runs.**
   - On an approved template run with no later month and no comment: 200, the run is cancelled, both payslips are deleted, and the revision stays at 3.
   - It also cancels a calculated template run.
   - D3 only added the later-month check (api-ph4d 20/21, api-ph4c 30/31).
   - Open since 1cc2e9c2.

**Minor**
- **N2 is documented, not fixed.** The coordinator's summary ("can't leave approved payslips on a pending run") does not match the commit, which documents it as a known standalone gap.
  - Reproduced: freeze-sa scenario 7, Mongo frozen while the insertMany is in flight. Result: the run is `pending_approval` and claimed, with 2 payslips in status `approved`.
  - Standalone (local development) only. The replica set stores nothing (freeze-rs).
- **Timing flake** in `services/__tests__/payTemplatesRoute.test.js` (phase 3, unchanged).
  - It failed in run 1 of `npm test` on 1d92bbed (2 tests: 924 ms against a < 900 ms bound, and a setup 503) and in run 1 on e40d3ecd.
  - It passed in run 2 each time, and 3 of 3 runs with the file alone (64/64).
  - These are wall-clock bounds under parallel jest workers.
- Still open from 1cc2e9c2:
  - finance sees the create form at /admin/run by URL (the API answers 403);
  - the new pages have no `<title>`;
  - legacy approve with an invalid id answers 500;
  - the PayrollFinalizationService claim reports PAYROLL_RUN_NOT_APPROVED for a template run (no route reaches it).
- Standalone writes already in flight when Mongo froze still land after the 503:
  - create with the hold after the run sequence: one draft run;
  - reject: the run moves to calculated.
  - In both cases the 503 says "could not confirm", which is honest. Nothing is issued after the deadline (the 12 s hold rows). Expected without transactions.

## Verified on 1d92bbed

### Delta checks
- **R1** (`race-r1-*.log`): retract January and final-approve February at the same moment, 128 rounds on both retract routes (pay-runs and legacy).
  - Never both 200. February's YTD always equals February's net plus the January payslip that is left.
  - Both outcomes were forced with a 0.5 ms sweep over 18–38 ms. On each route: retract wins 37 times, lock wins 3 times.
  - Retract wins: January is cancelled with 0 payslips, and February gets 409 PAY_RUN_YTD_CHANGED, stays pending, with 0 payslips.
  - Lock wins: January's retract gets 409 PAY_RUN_LATER_PERIOD_LOCKED, and January stays approved with its payslips.
  - Fired simultaneously, the lock wins 24 of 24 on both routes. The "both orders" check fails there by design.
  - The earlier d3a4049c runs (94 rounds) gave the same result.
- **D1** (freeze-sa, standalone):
  - create and approve with Mongo frozen before the write: 503 at 10 s, nothing stored.
  - Hold after PayTemplate.find: no run created (the 1cc2e9c2 S6 defect is fixed). Only the in-flight sequence increment landed.
  - Holds of 12 s, past the deadline, after the run sequence, the lock claim and the payslip sequence: no further write was ever issued.
- **D2** (api-ph4d): real legacy `POST /runs` with the seeded NG-DEFAULT employer.
  - The template employee is not in the legacy run.
  - The employee who was taken off the template after January locked gets ALREADY_PAID_THIS_PERIOD with no payslip, also after a recalculate.
  - Nobody is paid twice, and February's legacy run doesn't take template staff.
- **D3**: 409 PAY_RUN_LATER_PERIOD_LOCKED on both routes, and January is untouched. February then January: 200. December with January of the next year locked: 200.
- **N-F**: the real bank flow (same number, bank and name; type changed; new subdocument _id) gives final approval 200, not stale. A changed number is still 409 PAY_RUN_STALE.
- **Nits** (nits-ph4 3/3):
  - the finalize claim skips template runs;
  - no hub event is queued for template runs (reconcile queues the legacy run only);
  - the standalone cleanup is scoped to this attempt's ids.
  - N5 and S1 (the re-checks in the cleanup) are code-read and covered by the builder's standalone tests (green).
- **S7**: under CI=true, the IdP test fails (MODULE_NOT_FOUND) with `payRunAccess.js` hidden; it skips without CI (`d3a4049c/idp-s7-missing-*.log`, IdP unchanged since).

### Freeze matrices
- **freeze-rs** (replica set, 15 rows): every 503 at 10 s stored nothing and left guard counts unchanged, including holds after the run sequence and after the payslip sequence.
  - One row is void: "create between" with the default PayrollRun.findOne hold. That hold never fires on create, so the create returned 201 at 0.1 s.

### Reruns
- api-ph4 91/91, api-ph4b 39/39, api-ph4c 30/31 (finding 3), automation-b1 4/4, race-ph4 12/12, race-ph4b 1/1.

### Gates
- Database suites ran with nothing else on the machine, one suite at a time (`test:rs` is in band).
  - Backend `npm test`: 1237/1239 (the timing flake above), then 1239/1239.
  - `test:rs`: 150/150 twice. paySetupReplicaSet is green, so last round's should-fix 5 was load.
- Frontend lint (0 warnings), tsc and build: pass twice. Run on the d3a4049c merge; 1d92bbed changes no frontend files.
- Playwright `test:e2e:payruns`: 8/8 twice (branch head 1d92bbed).
- IdP access-control: 28/28 twice, plus the S7 negative check (d3a4049c; IdP and payRunAccess.js unchanged in 1d92bbed).
- UI ui-ph4 (real OIDC, both presets): 81/84 (finding 2 twice, plus the finance minor), the same as 1cc2e9c2. Screenshots are in `1d92bbed/screenshots/`.
- The 1cc2e9c2 a11y, theme and viewport sweep still applies: no frontend change since.
- Fixture A, separation of duties, the deadline matrix on the API routes and N-13 history are unchanged since 1cc2e9c2 and were rerun inside api-ph4 and api-ph4b.

### Process notes
- Two freeze matrices I stopped for the newer heads kept running as orphans: the e40d3ecd one until 08:57, the d3a4049c ones until 09:41. Their logs in `e40d3ecd/` (after row 5) and `d3a4049c/freeze-*.log` ran partly on merged-forward code and are void.
- All 1d92bbed runs started after 09:42.
- The leftover rows in the `qa_saf_*` databases come from those orphans. The DIFF lines compare before and after within each scenario, so they don't affect the 1d92bbed verdicts.
- Still owed: a real-Identity staging pass.
