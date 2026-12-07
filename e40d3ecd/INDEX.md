# SS-16 phase 4 QA round 1: e40d3ecd (partial, superseded by d3a4049c)

Tested head e40d3ecd68435b7f9474d11802eb99b62005212f, merged locally onto origin/dev 0ed52b6b as 7770f1e7 (not pushed).
The merge conflict in payroll/frontend/app/admin/run/page.tsx is still there (blocking finding 1 from 1cc2e9c2).
Work stopped when the coordinator sent the new head d3a4049c. Everything below covers **e40d3ecd only**.

## Gates
| Gate | Run 1 | Run 2 | Note |
|---|---|---|---|
| Backend `npm test` | 1238/1239 | 1239/1239 | Run 1 fail: payTemplatesRoute "a save stuck before the router" took 1052 ms against a < 900 ms bound. The machine was loaded (parallel API probes and Docker pause matrix). Timing flake. |
| Backend `test:rs` | 148/148 | 67/148 | Run 2: paySetupReplicaSet S6 1,000-row test hit ECONNRESET, then the in-memory replica set refused connections and 4 more suites failed with it. Same signature as 1cc2e9c2 round. Overlapped the freeze matrix. Infra under load, not test logic. Needs a quiet rerun. |
| IdP access-control | 28/28 | 28/28 | CI=true: 28/28, the S7 test ran (not skipped). Code read: under CI it throws when payRunAccess.js is missing. Live missing-file check not done. |

Logs: backend-tests-{1,2}.log, backend-tests-rs-{1,2}.log, idp-access-control-{1,2,ci}.log.

## Delta checks (api-ph4d.log, 20/21)
- **D2 verified by API** (real POST /api/payroll/runs, seeded NG-DEFAULT employer):
  - d-e1, still on a template, is not in the legacy run.
  - d-e2, paid by the January template run and then taken off the template, is an error `ALREADY_PAID_THIS_PERIOD` with no legacy payslip. That still holds after a legacy recalculate.
  - Nobody has two January payslips.
  - A February legacy run (no template run yet) does not pick up d-e1.
  - Control d-e3 (never on a template) is picked up. It stops at LEAVE_DATA_UNAVAILABLE because the Leave service is not part of this QA stack, so it fails closed.
- **D3 verified on both routes:**
  - Retracting January while February 2064 is approved: pay-runs and legacy retract both answer 409 `PAY_RUN_LATER_PERIOD_LOCKED`. The message names February and the 2 employees, and January stays approved with its payslips.
  - February then January: both 200.
  - December 2065 with January 2066 locked: 200 (a new tax year does not block).
- **N-F verified:** the real bank flow (employee request plus HR approve; same number, bank and name, accountType changed) gives a new subdocument _id, and final approval is 200, not stale. A direct fresh _id is also 200. Control: a changed number is still 409 PAY_RUN_STALE.
- **Finding 4 still open:** legacy `/runs/:id/retract` with no comment on an approved template run (no later month) answers 200. The run is cancelled, 2 payslips are deleted, and the revision stays at 3. A calculated template run is also cancelled by it.
- **N-A:** legacy finalize on an approved template run answers 409 PAY_RUN_TEMPLATE_ENGINE.

## Nits (nits-ph4.log, 3/3, service level)
- The PayrollFinalizationService claim refuses an approved template run, and the run stays approved. Minor: the code it reports is PAYROLL_RUN_NOT_APPROVED, which is misleading, but no route reaches it.
- queuePayrollReadyEvent returns null for template runs. Reconcile queues the legacy pending run only.
- The standalone cleanup is scoped to this attempt's payslip ids (code read: PayRunService cleanUpStandalone).

## Reruns of the 1cc2e9c2 scripts
api-ph4 91/91, api-ph4b 39/39, api-ph4c 30/31 (the one fail is finding 4 above), automation-b1 4/4, race-ph4 12/12, race-ph4b 1/1 (SPREAD=400).

## D1 standalone freeze (freeze-sa.log, partial: 5 of 15 scenarios, stopped for d3a4049c)
- **create before:** 503 at 10 s, nothing stored.
- **create between (hold after PayTemplate.find):** 503 "could not confirm". No run created: this was the 1cc2e9c2 S6 defect, now fixed. The sequence increment that was already in flight landed later (a gap in run numbers, harmless).
- **create between (hold after the run sequence):** PayrollRun.create was issued at about 5 s, before the 10 s deadline. Mongo was frozen, so it landed after the 503: one draft run is stored. The 503 says "could not confirm", which is honest. Without a transaction, no app check can stop a write that is already in flight. Not counted as a defect.
- **approve before:** 503 at 10.1 s, nothing stored.
- **approve between (hold after PayrollRun.findOne):** void. The lock finished (200 at 4.8 s) before docker pause took effect.
