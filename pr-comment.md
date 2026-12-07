## QA: SS-16 phase 4, round 2: PASS on e0ac4b46

Tested `e0ac4b467229409a07ba73c5aaea1b48911c3e35` (origin/dev `0ed52b6b` is an ancestor). Synthetic data, local stack, torn down after.

**Gates on e0ac4b46:** backend 1239/1239 ×2, replica set 152/152 ×2, frontend install/lint/tsc/build ×2 clean, tax E2E 48/48 ×2, pay runs E2E 8/8 ×2. IdP 28/28 ×3 on 13f404a9 (unchanged since).

**Delta checks on e0ac4b46:**
- S-1: MongoDB frozen after the commit, during the post-write input-definition read. Calculate, submit, approve and retract all answer **200 with the saved run** (`runInputDefs: []`). The same harness on 13f404a9 gave 503 "could not confirm" for committed writes.
- S-2: "New cycle" on /admin/cycles and the /admin/run guide link "Salary-profile payroll" both open /admin/run/legacy (clicked in the browser).
- Crash pages: payroll-workflow and a legacy run detail now show "Payroll answered in a way this page does not understand…" for an HTML, `{}` or `null` answer instead of crashing.
- N-1: finance never sees the create form, even with every API call slowed. N-2: HR still does. N-4: legacy retract answers 400 INVALID_RUN_ID.
- Regression: both presets and fixture A 91/91, finance 403s 31/31, round 1 #2/#3 30/30, R1 race 40 rounds consistent, UI 83/83.

**Minors (none blocking):**
1. S-1 delivery: the 200 headers leave in time (9.8 s), but the body waits for express-session's store save until MongoDB answers again. This is the known limit already noted in `payTemplateWriteDeadline.js`. Suggested follow-up: skip the session save for in-time pay-run write answers.
2. `/admin/settings/payroll-workflow` has no `<title>`.
3. N2 note is accurate; the 409 wording says "from another run" for the same run's payslips.
4. Timing flakes seen only on 13f404a9 under load (payTemplatesRoute setup, paySetupReplicaSet S6).
5. Dark-theme `text-zinc-500` contrast on payroll-workflow and run/legacy is from dev.

Evidence: `.coordinator/evidence/ss16-ph4-r2/INDEX.md`; screenshots on `qa-evidence/ss16-ph4-r2`.
