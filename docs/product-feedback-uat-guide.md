# Guided walkthrough: product feedback changes

For the people who gave the feedback, and whoever leads the session. It takes about 90 minutes. Each part can be run on its own.

Nothing here is accepted until the people named have tried it and signed the last table.

## Before the session

1. Use a test organization with no real people or salaries in it.
2. Prepare five accounts: an HR manager, a line manager, a staff member who reports to that manager, an organization admin, and a second HR or finance person who approves. Use a second organization with one HR account for part 9.
3. Prepare one candidate who has accepted an offer, and one who has only applied.
4. Set up email, so invitations arrive.
5. Ask everyone to sign out and in again, so their new permissions apply.

Mark each step **Pass**, **Fail** or **Not tried**. For a fail, write what you saw and take a screenshot.

## 1. Onboarding (BUG-01, BUG-02, BUG-05, IMP-01, IMP-02)

| # | Who | Do this | You should see |
|---|---|---|---|
| 1.1 | HR | Open People Transitions, start **Onboarding** | Only the person who accepted an offer. The applicant is not listed |
| 1.2 | HR | Look at the actions on the new hire | Onboarding actions only. No Remove or Offered |
| 1.3 | HR | Start onboarding without attaching a document | No document step appears |
| 1.4 | New hire | Open the invitation email and fill in the form | Personal details, bank, next of kin, photo and ID can be saved and sent |
| 1.5 | New hire | Send a text file renamed to `.pdf` as the ID | It is refused with a reason |
| 1.6 | HR | Send one answer back, then approve the corrected form | The new hire can fix only what was returned |
| 1.7 | HR | Activate the new hire | They appear in People and can sign in |

## 2. Exits and retirement (BUG-03, BUG-04, IMP-03)

| # | Who | Do this | You should see |
|---|---|---|---|
| 2.1 | HR | Start an **Exit** | Employees only, no candidates |
| 2.2 | HR | Choose someone, a reason, a last day and company property, then send it | It waits for approval |
| 2.3 | Second HR | Approve it | Clearance, handover and final pay tasks appear |
| 2.4 | HR | Record property as returned and complete the tasks | Progress updates. The exit can finish only when all is done |
| 2.5 | HR | Start a **Retirement** for the same person | Refused, because an exit is already open |
| 2.6 | HR | Start a **Retirement** for someone else | It has its own date and approval |

## 3. Promotions and transfers (IMP-04, IMP-05)

| # | Who | Do this | You should see |
|---|---|---|---|
| 3.1 | Line manager | Request a promotion for a direct report | Only their own reports are listed |
| 3.2 | HR | Approve it with today's date | The new job title shows in People |
| 3.3 | HR | Propose a new salary with a promotion | Payroll receives it, and it applies from its effective date |
| 3.4 | Line manager without pay access | Open the same request | No salary amounts |
| 3.5 | HR | Transfer someone to another team | The new team shows in People |

## 4. Who can see pay (BUG-06, IMP-06)

| # | Who | Do this | You should see |
|---|---|---|---|
| 4.1 | Organization admin | Open Payroll | Payroll settings and their own payslip. No salaries, runs or reports |
| 4.2 | Owner | Give the admin the **Payroll administrator** role. The admin signs in again | They can prepare and pay a run, but not approve it |
| 4.3 | Staff | Open Payroll | Their own payslips only |
| 4.4 | Staff | Paste the address of a colleague's payslip | Refused |

## 5. A complete payroll run (IMP-07)

| # | Who | Do this | You should see |
|---|---|---|---|
| 5.1 | HR | Create a run for the month and calculate it | Each person's gross, deductions and net |
| 5.2 | HR | Send it for approval | It is locked for changes |
| 5.3 | Approver | Approve it | The approver's name and time are recorded |
| 5.4 | HR | Download the bank file, then mark the run as paid | The run shows Paid |
| 5.5 | Staff | Open Payslips | The new payslip opens and downloads |
| 5.6 | HR | Leave, come back and open the run from the list | The same figures and history |
| 5.7 | HR | Open the reports for that month | Totals match the run |

## 6. People (IMP-08)

| # | Who | Do this | You should see |
|---|---|---|---|
| 6.1 | Staff | Open **People** and search by name, department and job title | Every active colleague with work details |
| 6.2 | Staff | Open a colleague | No start date, employee ID, personal phone or history |
| 6.3 | Line manager | Open a direct report | More detail than for other colleagues |
| 6.4 | HR | Open anyone | Full record, employment history and links |

## 7. Hiring needs (IMP-10)

| # | Who | Do this | You should see |
|---|---|---|---|
| 7.1 | HR | Open **Hiring needs**, then **Request form** | The questions from the Employee Requisition Form |
| 7.2 | HR | Add a question and publish | A new version number |
| 7.3 | Line manager | Send an empty request, then a complete one | Missing answers are named, then it is sent |
| 7.4 | HR | Approve it, and create a job | A draft job, linked to the request |
| 7.5 | HR | Change the form again and open the old request | It still shows the questions it was sent with |
| 7.6 | HR | Hire someone for the job | The request counts the hire |

## 8. Balanced scorecard (IMP-09)

| # | Who | Do this | You should see |
|---|---|---|---|
| 8.1 | HR | Performance, Scorecards, **Templates**, Edit | Financial, Customer, Internal Business Processes, and Learning and Growth, all editable |
| 8.2 | HR | Create a scorecard for the organization, set targets, start it | It will not start until weights total 100% and every measure has a target |
| 8.3 | HR | Pass its objectives down to a team or a person | A linked draft for each |
| 8.4 | Line manager | Adjust and start the draft for their report | The person is told |
| 8.5 | Staff | Record results on **My Scorecard** | The score updates. They cannot change targets or close it |
| 8.6 | Line manager | Make it final | It is refused until every measure has a result or a reason |
| 8.7 | HR | Open **Report** and download it | Averages by perspective, department and team |
| 8.8 | HR | Tick **Use the scorecard score as the goals part of appraisals**, create a scorecard, make it final, then open the manager review of an appraisal for the same period | The review uses the score and says so. Before the scorecard is final, the review says it is not counted yet |
| 8.9 | HR | Administration, **Periods**: check the start month, then add and close a custom period | This year and next are listed, and a closed period is not offered for new scorecards |

Check one score by hand: 80 at 40%, 100 at 10%, 100 at 25%, and the last 25% left out gives (32 + 10 + 25) / 0.75 = 89.33.

## 9. Quick Access and separate organizations (IMP-11)

| # | Who | Do this | You should see |
|---|---|---|---|
| 9.1 | Staff, manager, HR | Sign in | Different shortcuts for each. Every one opens the right page |
| 9.2 | Staff | Look for a manager's shortcut | Not shown. Pasting the address is refused |
| 9.3 | HR of the second organization | Open People, hiring needs, transitions and scorecards | Nothing from the first organization |
| 9.4 | HR of the second organization | Change the hiring form | The first organization's form does not change |

## 10. Who can open which app

| # | Who | Do this | You should see |
|---|---|---|---|
| 10.1 | Staff | Look at the home page | No Recruiter and no Experience Management |
| 10.2 | Staff | Open People Transitions | Straight to their own documents |
| 10.3 | Line manager | Open **Request for hire**, then paste the candidates page address | The request form works. The candidates page says it is not open to them |
| 10.4 | HR | Organizations, **Roles & permissions**, **App access**: tick Experience Management for Employee and save | Staff see it on their home page after a refresh |
| 10.5 | HR | Untick it and save | It leaves the staff home page |
| 10.6 | HR | **Member assignments**: give one staff member the Interviewer role | They see their calendar and only the interviews they take part in |
| 10.7 | HR | Set **Open Recruiter** to allow for one staff member | Recruiter opens for that person and nobody else |

## Sign-off

| Part | Name | Role | Date | Accepted, or what must change |
|---|---|---|---|---|
| 1. Onboarding | | | | |
| 2. Exits and retirement | | | | |
| 3. Promotions and transfers | | | | |
| 4. Who can see pay | | | | |
| 5. Payroll run | | | | |
| 6. People | | | | |
| 7. Hiring needs | | | | |
| 8. Balanced scorecard | | | | |
| 9. Quick Access and organizations | | | | |
