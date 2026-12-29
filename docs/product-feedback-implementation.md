# Product feedback: implementation checklist

Source: `Seemplify_Product_Feedback.docx` (BUG-01 to BUG-06, IMP-01 to IMP-07, PROC-01), the implementation brief (IMP-08 to IMP-11) and `Employee Requisition Form.xlsx` (default hiring form).

Status words:

- **Not started**
- **In progress**: some of it is built. The notes say what is missing.
- **Built**: built and covered by passing automated tests.
- **Verified**: built, tests pass, and the whole flow was run in a browser on the local site.

Nothing here is marked as accepted by stakeholders. That happens only after the guided walkthrough (PROC-01).

## What was there before

| Area | Finding |
|---|---|
| Employee records | Identity holds them (`Organization.members`: job title, department, employee ID, status). Teams give the line manager. Other apps read them through claims and signed internal calls. This was kept. |
| People Transitions | Lives in Recruiter. Every process started from the candidate list. This was the shared cause of BUG-01, BUG-03 and BUG-04. |
| Self-service onboarding | Mostly present: invitation, candidate portal, encrypted answers, HR review, account creation. |
| Promotion and transfer | Missing. |
| Payroll access | Part of the admin role. It is now its own permission. |
| Payroll run | The pay template flow runs from start to finish. The older flow stops at "Preview only" for some employers. See IMP-07. |
| People directory | In Identity (`/people`), limited to a person's own team. |
| Hiring needs, Balanced Scorecard, Quick Access | Missing. |

## Checklist

| ID | Requirement | Priority | Status | Notes |
|---|---|---|---|---|
| BUG-01 | Onboarding lists only new hires with an accepted offer | P0 | Verified | The server refuses anyone else, not only the page. |
| BUG-02 | Onboarding shows onboarding actions, not recruitment ones | P1 | Verified | Recruitment actions stay in Recruitment. |
| BUG-03 | Exit lists active employees | P0 | Verified | Read from Identity. |
| BUG-04 | Retirement lists employees | P0 | Verified | Read from Identity. A second open exit or retirement for the same person is refused. |
| BUG-05 | Unidentified document during onboarding | P1 | Verified | It was an empty document step added to every onboarding, not test data. The step now appears only when a document was sent, and old empty steps are skipped. |
| BUG-06 | Administrators do not get payroll data automatically | P0 | Verified | Admins keep payroll settings and their own payslip. A test calls every payroll route as an admin. |
| IMP-01 | Employee self-service onboarding | P1 | Verified | Added gender, marital status, nationality, photo and ID. Files are stored privately. Activation survives an email outage. |
| IMP-02 | Separate recruitment and employee records | P0 | Verified | An accepted offer becomes a new hire. Activation creates the employee record. |
| IMP-03 | Simpler exit management | P1 | Verified | Reason, last day, forwarding details, property, handover, final pay and access removal on one page. |
| IMP-04 | Promotion workflow | P1 | Verified | Requested by HR or the line manager, approved by HR, applied on its date, and kept in employment history. A new salary goes to Payroll. |
| IMP-05 | Usability of People Transitions | P2 | Verified | Pick the person, then one form per process, with one place to decide. Transfers included. |
| IMP-06 | Payroll access by permission | P0 | Verified | New Payroll administrator role prepares and pays but does not approve. Only someone with payroll access can hand it on. |
| IMP-07 | Complete payroll run | P1 | Verified | Create, calculate, submit, approve, bank file, paid, payslip and reports. |
| IMP-08 | People as its own module | P1 | Verified | Everyone finds colleagues. Private details show only to HR, the line manager and the person. |
| IMP-09 | Balanced Scorecard | P1 | Verified | Templates, scoring methods, four levels, passing objectives down, results, final scores, appraisal link, report and spreadsheet. |
| IMP-10 | Hiring needs and configurable form | P1 | Verified | The Employee Requisition Form is the starting form. Each organization changes its own, and every request keeps the version it was sent with. |
| IMP-11 | Quick Access by role | P1 | Verified | On the home page. |
| PROC-01 | Guided walkthrough with stakeholders | Immediate | In progress | The script is ready. Stakeholders have not done it yet. |

## Decisions worth knowing

- **Employee records stay in Identity.** People Transitions asks Identity to make each change. Nothing keeps a second copy.
- **"Preview only" payroll was not unlocked.** It is a deliberate legal gate on the older flow. Those employers are pointed to the pay template flow, which completes. They move in `/admin/settings/payroll-engine`.
- **One person cannot approve their own request**, unless they are the only one who can approve. A company with a single HR person would be stuck otherwise. The history records it.
- **Payroll runs** let HR approve a run they prepared, by default. The "HR reviews, Finance approves" preset separates the two.
- **Hiring requests** never copy the business justification to the job. The pay range is copied only when ticked. The job uses the normal job credit.
- **Scorecards** feed appraisals only when the template says so. Only a final scorecard counts. It is read again at manager review and fixed when the appraisal is finalized; the reviewer is told if a scorecard is not final yet. Nobody can set or close their own scorecard. A part without a result is left out, not scored as zero.
- **Performance periods** keep themselves going: this year and the next always exist, and a period opens on its first day. HR can change the start month, add a year or a custom period, and open or close one. Years with goals or scorecards keep their dates when the month changes, and one bridging period covers any months in between.
- **Opening an app is a permission**, for every app. Roles have a default, and an administrator can change it for a role or one person. Staff no longer open Recruiter or Experience Management. See `docs/idp-access-control.md`, Schema v10.
- **Quick Access** is links only. Every page and route checks permission itself.

## Before this goes live

1. Deploy Identity first. The other apps need access policy version 10 from it, and Performance refuses older sign-ins until it can refresh them.
2. Run `node scripts/report-admin-payroll-access.mjs` in `Identityprovider`. It only reads, and lists the admins who will lose payroll access.
3. Owners give the **Payroll administrator** role to anyone who should still run payroll.
4. Run `node scripts/report-app-access-changes.mjs` in `Identityprovider`. It only reads, and lists people who used an app lately and would no longer open it. Give them the right role, or open the app for them.
5. Check that Recruiter has `PAYROLL_INTERNAL_API_URL`, so new salaries reach Payroll. The Hostinger compose file already sets it.
6. Make sure email is set up. Invitations, hiring notices and approvals use it.
7. HR and managers sign out and in again, so new permissions apply.
8. If your performance year does not start in January, HR sets the month under Performance, Administration, Periods.

No data migration has to be run, and nothing is deleted. New collections and indexes are created on first use: employment records, hiring requests and forms, salary change requests, and scorecards with their templates and history. Candidates already marked Hired appear as new hires who can be onboarded.

## Test results, 29 December 2026

| Area | Result |
|---|---|
| Identity | 460 tests pass. Three needed updating or a fix to the test itself, and were rerun on their own. |
| Recruiter backend | 493 of 495 tests pass and one is skipped. `cvGlobalDispatchCoordinator` could not start here because the `ioredis` package is not installed on this computer. |
| Recruiter frontend checks | 50 pass. The type check shows errors that were there before, none in the files changed for this work. |
| Payroll backend | 1,643 pass, 1 skipped. |
| Payroll in a browser, with sample data | 92 pass: tax 48, pay setup 18, pay runs 26, on desktop and phone sizes. |
| Performance | 623 database tests and all 199 rule tests pass. Types and lint are clean for the new screens. |
| Leave, and Time and Attendance | Only the Quick Access page was added. Built and opened in a browser. Their full suites were not rerun. |
| By hand in a browser | HR, manager and staff: onboarding, exit, retirement, transfer, promotion with salary, hiring request to job, a pay run to bank file, scorecards from template to report, and every Quick Access link. |

Checked by automated test only, not in a browser: a second organization seeing nothing of the first, the organization admin's view of Payroll, and a scorecard score inside an appraisal.

## Not finished

- Stakeholder acceptance (PROC-01). The script is `docs/product-feedback-uat-guide.md`.
- A director approval step for hiring has to be added by naming a person. There is no "director" role to pick.
