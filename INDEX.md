# SS-16 phase 4, QA round 2: verdict PASS on e0ac4b46

**Tested head:** `e0ac4b467229409a07ba73c5aaea1b48911c3e35` (13f404a9 + 1 commit, the delta review fix).
origin/dev `0ed52b6b` is an ancestor (clean merge). All data synthetic (`org-qa-p4`, `p4-*` users, stub IdP), local Docker MongoDB, torn down after.

Every result below says which SHA it covers. Results on **13f404a9** still hold for e0ac4b46 where the delta does not touch that code; everything the delta touches was rerun on **e0ac4b46**.

## What the e0ac4b46 delta touches, and the reruns

| Area | Result on e0ac4b46 | Evidence |
|---|---|---|
| Backend unit suites ×2 | 1239/1239, 1239/1239 | `e0ac4b46/backend-tests-{1,2}.log` |
| Backend replica-set suites ×2 | 152/152, 152/152 (151 + the new S-1 test) | `e0ac4b46/backend-tests-rs-{1,2}.log` |
| Frontend install, lint, tsc, build ×2 | all exit 0, no ESLint warnings | `e0ac4b46/frontend-checks-{1,2}.log` |
| **S-1** freeze after commit, during the post-write `PayTemplate.find(...).select('inputs name')` | calculate, submit, approve, retract: **200, saved state, correct body** (`runInputDefs: []`), DB matches. Never a 503 | `e0ac4b46/freeze-s1.log` |
| S-1 negative control (same harness, **13f404a9**) | calculate, submit, approve: **503 "could not confirm"** though committed. Retract: 200 after 27.9 s | `13f404a9/freeze-s1-control*.log` |
| S-1 timeline (cookie and bearer-only) | 200 **headers at 9.8 s**; body delivered when MongoDB resumes (27 s in a 25 s freeze). See minor M1 | `e0ac4b46/freeze-s1-timeline.log` |
| **S-2** "New cycle" on /admin/cycles | clicked: opens /admin/run/legacy, heading "Create payroll cycle" | `ui-r2-delta.log`, `D01` |
| **S-2** /admin/run Page Guide related link | guide panel has exactly one "Salary-profile payroll" → `/admin/run/legacy`; clicked: legacy form | `ui-r2-guide.log`, `G01` |
| **Tax E2E** (repo spec, system Chrome ×2) | 48/48, 48/48 | `playwright-tax-{1,2}.log` |
| **Crash pages**: /admin/settings/payroll-workflow and a legacy run detail (/admin/runs/<legacy id>) | real API: render. pay-runs answering an HTML page, `{}` or `null`: **no crash**, "Payroll answered in a way this page does not understand…", rest of the page still usable | `ui-r2-delta.log`, `D03`, `D04` |
| **N-1** finance on /admin/run, every API call slowed 1.5 s | a MutationObserver from first byte saw **no** create-form control; ends on "Only HR can start a payroll run" + "Open Payroll approvals" | `ui-r2-delta.log`, `D05` |
| **N-2** HR (admin:settings claim) | sees the create form; `canManagePayroll` mirrors `requireHRAdmin` | `ui-r2-delta.log` |
| **N-4** legacy retract in the INVALID_RUN_ID loop | 400/404 for every legacy route incl. retract, 3 bad ids each | `api-ph4r2.log` (30/30) |
| Round 1 #2 / #3 by API | every write answers GET's runInputDefs; legacy retract 409 PAY_RUN_TEMPLATE_ENGINE (approved and calculated), unchanged | `api-ph4r2.log` (30/30) |
| Regression: both presets, fixture A | 91/91 | `api-ph4.log` |
| Regression: finance 403s | 31/31 | `api-ph4c.log` |
| R1 race (retract Jan vs approve Feb), 40 rounds | 12 retract-wins, 28 lock-wins, every round consistent | `race-r1-dense.log` |
| UI regression (both presets, toggles across Calculate/Recalculate, finance, themes) | 83/83 | `ui-ph4.log` |
| Pay runs E2E (system Chrome ×2) | 8/8, 8/8 | `playwright-payruns-{1,2}.log` |

## Results on 13f404a9 that the delta does not touch

| Area | Result on 13f404a9 | Evidence |
|---|---|---|
| #1 clean merge, SS-8 (#187/#189) in run/legacy | origin/dev ancestor; run/legacy = dev's admin/run + 1 intro line; employer readiness explanations shown | `13f404a9/ui-ph4.log` P6 |
| IdP access-control ×2 + CI mode | 28/28 ×3 (IdP unchanged in e0ac4b46) | `13f404a9/idp-access-control-*.log` |
| R1 race sweep + simultaneous | 94 rounds, consistent both ways | `13f404a9/race-r1-*.log` |
| Freeze matrix (rs + standalone) on writes | clean; nothing issued after the deadline | `13f404a9/freeze-r2.log` |
| N2 (standalone, approve frozen at payslip numbering) | reproduced; retry 409 PAY_RUN_EMPLOYEE_ALREADY_PAID, deleteMany + approve recovers: the documented note is accurate | `13f404a9/freeze-r2-n2.log` |
| api-ph4b 39/39, automation 4/4, nits 3/3, race-ph4 12/12, race-ph4b 1/1, api-ph4d 20/21 (D3 now TEMPLATE_ENGINE, expected) | | `13f404a9/*.log` |
| axe, light/dark, 3 sizes on the new pages | 38/44 page states 0 violations; rest: minors M3, M5 | `13f404a9/ui-a11y-ph4.log` |

## Findings

No blocking or major findings.

- **M1 (minor, known limit, follow-up).** S-1 is fixed in the service: a committed write is never answered 503, the status line and headers leave inside the deadline (9.8 s). But the **body** is held until MongoDB answers again, because express-session wraps `res.end` and waits for its store save (`rbac.js:299` sets `req.session.user` on every authenticated request, bearer included). This is the limit already written down in `middleware/payTemplateWriteDeadline.js` ("Known limit (code review nit)"). Pay-runs client calls have no axios timeout, so in the browser the user waits for the database and then sees the saved run. Never a wrong answer. The builder's S-1 test stalls only the one read, so it cannot see this. Follow-up: let `skipSessionWhenLate` also skip the store for in-time answers when the session only carries the request's own auth, or end pay-run write answers before the session wrapper. Retract (no write deadline by design) behaves the same.
- **M2 (minor, timing flakes, 13f404a9 only).** payTemplatesRoute setup create 503 once in 2 runs; paySetupReplicaSet S6 ECONNRESET under 100% CPU from other sessions (68/68 ×2 alone). Both clean in both e0ac4b46 runs.
- **M3 (minor).** `/admin/settings/payroll-workflow` still has no `<title>` (no layout.tsx); the other new pages have one.
- **M4 (minor, documented gap N2).** The note is accurate; wording nit: the 409 says "from another run" when the payslips are from the same pending run.
- **M5 (pre-existing).** Dark-theme contrast on `text-zinc-500` in payroll-workflow and run/legacy comes from dev, not phase 4.
- **Environment note.** Playwright 1.62.1's headless-shell 1234 is no longer in the shared browser cache (another session's cleanup), so the repo E2E specs ran unchanged through a wrapper config that only sets `channel: 'chrome'` (`scripts/playwright.qa-chrome.*.config.ts`).

Scripts: `scripts/` (freeze-s1.sh, freeze-s1-timeline.sh, delay-run-shim4.js, db-freeze-ph4g.js, api-ph4r2.js, ui-r2-delta.js, ui-r2-guide.js, …). Screenshots: branch `qa-evidence/ss16-ph4-r2`.
