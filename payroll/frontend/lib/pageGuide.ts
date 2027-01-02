export type PageGuideLink = {
  href: string;
  label: string;
};

export type PageGuideDefinition = {
  id: string;
  title: string;
  audience: string;
  summary: string;
  steps: string[];
  checks: string[];
  tips?: string[];
  related?: PageGuideLink[];
};

type RouteGuideMatcher = {
  pattern: RegExp;
  guide: PageGuideDefinition;
};

const guides: RouteGuideMatcher[] = [
  {
    pattern: /^\/login$/,
    guide: {
      id: 'login',
      title: 'Login Guide',
      audience: 'All payroll users',
      summary: 'Use this page to enter Payroll Management through Seemplify Identity. You do not create or manage a separate payroll password here.',
      steps: [
        'Click the sign-in action and complete authentication in the Identity Provider.',
        'Return to payroll after the redirect completes and let the app load your organization context.',
        'If you belong to multiple organizations, confirm you are in the correct one after login.',
      ],
      checks: [
        'You can see the payroll workspace after sign-in.',
        'Your organization and role look correct once you land.',
      ],
      tips: [
        'If access fails, confirm the account belongs to an organization with payroll enabled.',
        'If you keep looping back here, the session or token callback likely did not complete.',
      ],
    },
  },
  {
    pattern: /^\/dashboard$/,
    guide: {
      id: 'dashboard',
      title: 'Dashboard Guide',
      audience: 'Employees and payroll admins',
      summary: 'This is the payroll home page. It is the fastest place to see what needs action and jump into the next workflow.',
      steps: [
        'Review the top summary cards first to see payroll health, payslip totals, and open work.',
        'What you see follows your role. HR sees payroll operations first and their own pay below. Everyone else sees their own pay.',
        'Use the large shortcut cards to move into employees, approvals, run payroll, or run history.',
      ],
      checks: [
        'Admins: employee setup blockers and pending approvals are under control before you run payroll.',
        'Employees: your payslips and requests look current.',
      ],
      tips: [
        'If numbers look wrong, check the selected organization first.',
        'Use this page as the hub, not the place to make detailed edits.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
        { href: '/admin/run', label: 'Run Payroll' },
        { href: '/payslips', label: 'My Payslips' },
      ],
    },
  },
  {
    pattern: /^\/admin\/analytics$/,
    guide: {
      id: 'admin-analytics',
      title: 'Payroll Analytics Guide',
      audience: 'HR admins',
      summary: 'Use this page to understand payroll trends, workforce shape, and department-level cost movement across the organization.',
      steps: [
        'Choose the year you want to review before interpreting any totals or trends.',
        'Switch between Overview, Departments, and Workforce tabs to move from headline trends into staffing detail.',
        'Use refresh if payroll runs, headcount, or department data changed recently.',
      ],
      checks: [
        'Monthly gross and net payroll trends match your expected payroll cycle.',
        'Department totals and employee counts look reasonable before exporting or sharing insights.',
      ],
      tips: [
        'This page is for analysis, not adjustments. Fix underlying data in employee setup, approvals, or payroll runs.',
      ],
      related: [
        { href: '/admin/reports', label: 'Reports' },
        { href: '/admin/employees', label: 'Employees' },
      ],
    },
  },
  {
    pattern: /^\/admin\/approvals$/,
    guide: {
      id: 'admin-approvals',
      title: 'Approvals Guide',
      audience: 'HR admins',
      summary: 'This queue is where compensation changes are reviewed before they are allowed into payroll calculations.',
      steps: [
        'Keep the filter on Pending when you are working the active queue.',
        'Open each request with the amount, reason, and approval history in mind before deciding.',
        'Approve valid requests so payroll can pick them up, or reject them with a clear reason when they should not be processed.',
      ],
      checks: [
        'Only approved changes should reach payroll.',
        'Rejected requests have a clear explanation for audit and employee follow-up.',
      ],
      tips: [
        'Clear this queue before starting a payroll run if you want those items included.',
      ],
      related: [
        { href: '/admin/run', label: 'Run Payroll' },
        { href: '/requests', label: 'Employee Requests' },
      ],
    },
  },
  {
    pattern: /^\/admin\/currencies$/,
    guide: {
      id: 'admin-currencies',
      title: 'Currencies Guide',
      audience: 'HR admins',
      summary: 'Manage exchange rates here when your organization pays employees in more than one currency or wants a reporting roll-up currency.',
      steps: [
        'Check the sync status and provider settings first to see whether rates are being maintained automatically.',
        'Use manual overrides only when a specific rate must differ from the provider feed.',
        'Test conversions in the converter so reporting and payroll summaries behave as expected.',
      ],
      checks: [
        'The base currency and active rates reflect your reporting needs.',
        'Any manual override has a business reason and up-to-date value.',
      ],
      tips: [
        'Rates affect reporting roll-ups. Employee payslips still calculate in each employee payroll currency.',
      ],
      related: [
        { href: '/admin/run', label: 'Run Payroll' },
      ],
    },
  },
  {
    pattern: /^\/admin\/employees$/,
    guide: {
      id: 'admin-employees',
      title: 'Employees guide',
      audience: 'HR admins',
      summary: 'This page is the payroll readiness queue for employees in your organisation. Use it to find people who need onboarding or pay details before they can be paid.',
      steps: [
        'Search or filter by setup status, team, or department to narrow the list.',
        'Press Set up beside anyone who has not finished onboarding.',
        'Open payroll setup for employees who need salary, tax, allowance, bank, or deduction details.',
        'Untick Included beside anyone who should stay out of the next payroll.',
      ],
      checks: [
        'Every employee included in payroll is fully onboarded.',
        'Employees with incomplete setup stay excluded until they are ready.',
      ],
      tips: [
        'Treat this page as the final readiness check before payroll calculation.',
      ],
      related: [
        { href: '/admin/run', label: 'Run Payroll' },
        { href: '/admin/settings/tax', label: 'Tax Rules' },
      ],
    },
  },
  {
    // Before /admin/employees/[id]: the first matching pattern wins.
    pattern: /^\/admin\/employees\/pay-import$/,
    guide: {
      id: 'admin-pay-setup-import',
      title: 'Import Pay Setup Guide',
      audience: 'HR admins',
      summary: 'Give many employees a pay template and their pay inputs at once, from a CSV file. Every row is imported, or none are.',
      steps: [
        'Choose the pay template and which employees to include, then download the CSV file.',
        'Fill in each employee’s inputs in a spreadsheet and save it as CSV. Leave a cell blank to keep what is saved.',
        'Choose the file. Nothing is saved yet: check each row, and download the problem list if any row needs fixing.',
        'When every row is right, import. If someone changed an employee meanwhile, check the file again first.',
      ],
      checks: [
        'Each row shows the employee you expect, and the changes you meant to make.',
        'No row needs fixing before you import.',
      ],
      tips: [
        'Keep the template_id column from the downloaded file: it still matches if your spreadsheet changes how the template name is written.',
        'To move employees to another template, change the template_id column too, or clear it. A row whose template and template_id name different templates is not imported.',
        'Tax IDs and other sensitive inputs are left blank in downloads. Blank cells keep what is saved.',
        'Importing the same file twice changes nothing.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
        { href: '/admin/settings/pay-templates', label: 'Pay Templates' },
      ],
    },
  },
  {
    pattern: /^\/admin\/employees\/[^/]+\/pay-setup$/,
    guide: {
      id: 'admin-employee-pay-setup',
      title: 'Employee Pay Setup Guide',
      audience: 'HR admins',
      summary: 'Choose this employee’s pay template and fill in their pay inputs. The preview shows a month’s pay as the form stands, before you save.',
      steps: [
        'Choose a pay template. Its inputs appear below; those marked * are required.',
        'Fill in the inputs. Bonus and other run inputs are entered on each payroll run, not here.',
        'Only for someone who joined this tax year from another employer: add their opening year-to-date figures.',
        'Check the preview, then save.',
      ],
      checks: [
        'The preview shows no problems and the net pay looks right.',
        'The status at the top says Ready after saving.',
      ],
      tips: [
        'Moving an employee to another template keeps the inputs the new one does not use, so moving back restores them.',
        'Review inputs means the template changed since this employee was checked: look over the inputs and save again.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
        { href: '/admin/employees/pay-import', label: 'Import Pay Setup' },
      ],
    },
  },
  {
    pattern: /^\/admin\/employees\/configure\/[^/]+$/,
    guide: {
      id: 'admin-employee-payroll-configure',
      title: 'Payroll Configuration Sync Guide',
      audience: 'HR admins',
      summary: 'This page verifies the existing Identity Provider member, initializes their payroll-only configuration, and then opens the full payroll setup screen.',
      steps: [
        'Wait for Identity Provider verification and payroll configuration sync to complete.',
        'If the import succeeds, continue in the employee setup screen that opens next.',
        'If it fails, go back to Employees and confirm the employee exists in the organization and IDP sync is available.',
      ],
      checks: [
        'The employee lands in payroll setup without an import error.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
      ],
    },
  },
  {
    pattern: /^\/admin\/employees\/[^/]+$/,
    guide: {
      id: 'admin-employee-detail',
      title: 'Employee Setup Guide',
      audience: 'HR admins',
      summary: 'This is the detailed payroll setup page for one employee. Complete it from top to bottom so the employee can be paid correctly.',
      steps: [
        'Start with the Setup Status panel to see which payroll requirements are still incomplete.',
        'Review employee details and sync-backed identity data before you change compensation.',
        'Confirm the payroll country first; currency, tax jurisdiction, and bank requirements are derived from it automatically.',
        'Set compensation, allowances, recurring deductions, and the country-specific bank details requested by the form.',
        'Complete any employee-specific tax fields and use the tax preview before saving.',
        'Confirm payroll flags, active status, and inclusion in next run once the setup is complete.',
      ],
      checks: [
        'Basic salary is set and bank details are valid if the employee will be paid.',
        'Tax preview does not show validation errors for the jurisdiction derived from the payroll country.',
        'The employee should be included in payroll only when onboarding and setup are complete.',
      ],
      tips: [
        'Save after major changes so payroll, tax preview, and run eligibility stay aligned.',
        'Use the setup page to fix the cause, not the run page after payroll has already been calculated.',
      ],
      related: [
        { href: '/admin/employees', label: 'Back to Employees' },
        { href: '/admin/settings/tax', label: 'Manage Tax Rules' },
      ],
    },
  },
  {
    pattern: /^\/admin\/reports$/,
    guide: {
      id: 'admin-reports',
      title: 'Reports Guide',
      audience: 'HR admins and Payroll finance approvers',
      summary: 'Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank. Use reports to review payroll totals and export them for finance and your accountant.',
      steps: [
        'Pick the reporting year first.',
        'Switch between Summary, Department, and Monthly views depending on the question you are answering.',
        'Under Payroll run reports, choose Payments, Component totals, Employee pay history, Annual tax summary or Run comparison, then set its filters.',
        'Download CSV or XLSX when you need to work outside payroll or send data to finance.',
      ],
      checks: [
        'The selected period matches the reporting period you intend to export.',
        'Component totals for a month match that run’s remittance schedules.',
        'Payments show a paid date and bank reference once the run is marked paid.',
      ],
      tips: [
        'Run reports include approved, exported and paid runs, from pay templates and salary profiles alike.',
        'The screen shows up to 2,000 rows; the download always has every row.',
        'If a report looks off, verify the underlying payroll runs before exporting.',
      ],
      related: [
        { href: '/admin/runs', label: 'Payroll Runs' },
        { href: '/admin/analytics', label: 'Analytics' },
      ],
    },
  },
  {
    pattern: /^\/admin\/group$/,
    guide: {
      id: 'admin-payroll-by-country',
      title: 'Payroll by Country Guide',
      audience: 'HR admins and Payroll finance approvers',
      summary: 'Every company you pay from on one page, with how far along its payroll is for the month and what it costs.',
      steps: [
        'Choose the month.',
        'Look for companies that are not started or are waiting for approval.',
        'Open a run to check it, approve it or get the bank file for that country.',
      ],
      checks: [
        'The total says which exchange rates it uses, and names any currency it has to leave out.',
        'HR who work on some countries see only those countries here.',
      ],
      related: [
        { href: '/admin/runs', label: 'Payroll History' },
        { href: '/admin/settings/companies', label: 'Companies' },
      ],
    },
  },
  {
    pattern: /^\/admin\/staff-pay$/,
    guide: {
      id: 'admin-staff-pay',
      title: 'Staff Pay Guide',
      audience: 'HR admins',
      summary: 'Everyone you pay, the pay template each person is on, and who still needs one.',
      steps: [
        'Show the people with no pay template first.',
        'Open a person to choose their template and enter their pay.',
        'For many people at once, import a CSV.',
      ],
      checks: [
        'Everyone who should be paid this month is marked Ready.',
      ],
      related: [
        { href: '/admin/employees/pay-import', label: 'Import Pay Setup' },
        { href: '/admin/settings/pay-templates', label: 'Pay Templates' },
      ],
    },
  },
  {
    pattern: /^\/admin\/run$/,
    guide: {
      id: 'admin-run-payroll',
      title: 'Run Payroll Guide',
      audience: 'HR admins',
      summary: 'Start a payroll run for a month from your pay templates. The run is a draft until you calculate it, check it and send it for approval; nobody is paid from this page.',
      steps: [
        'Choose the month, the year and the payment date.',
        'Tick the pay templates to run. Everyone assigned to a ticked template is in the run.',
        'Create the run, then calculate it on the next page.',
      ],
      checks: [
        'Every employee who should be paid is assigned to one of the ticked templates (Pay setup).',
        'There is not already a run for this month with the same templates.',
      ],
      tips: [
        'Templates in one run must pay in the same currency. Run other currencies separately.',
        'Payroll from salary profiles (legal employers) is still under “Salary-profile payroll”.',
      ],
      related: [
        { href: '/admin/settings/pay-templates', label: 'Pay Templates' },
        { href: '/admin/runs', label: 'Payroll History' },
        { href: '/admin/run/legacy', label: 'Salary-profile payroll' },
      ],
    },
  },
  {
    pattern: /^\/admin\/runs$/,
    guide: {
      id: 'admin-runs',
      title: 'Payroll Run History Guide',
      audience: 'HR admins',
      summary: 'This page shows every payroll run and its lifecycle so you can track progress, status, and payroll totals over time.',
      steps: [
        'Use the status badge to identify whether a run is draft, pending review, pending approval, approved, exported, paid, or cancelled.',
        'Open a run to inspect payslips, exceptions, exports, and next actions.',
        'Start a new run only when the current period is genuinely ready.',
      ],
      checks: [
        'You understand the latest run status before starting another one.',
        'Gross and net totals look consistent with the pay period.',
      ],
      related: [
        { href: '/admin/run', label: 'New Payroll Run' },
      ],
    },
  },
  {
    pattern: /^\/admin\/runs\/[^/]+$/,
    guide: {
      id: 'admin-run-detail',
      title: 'Payroll Run Guide',
      audience: 'HR admins and payroll approvers',
      summary: 'One payroll run: every employee’s pay line by line, the change since their last approved payslip, the approval steps, and after approval the bank and remittance files. Approval locks the payslips exactly as shown.',
      steps: [
        'Calculate the run. Each row shows the pay lines, gross, deductions, tax, net and employer cost.',
        'Read the “Why” tags: new starter, leaver, input changed or one-off line explain each change since last month.',
        'Open a row’s arrow to enter this month’s bonus, arrears or one-off deduction, then Recalculate.',
        'Fix blocked employees (for example no approved bank account), or untick them under “In run” and recalculate.',
        'Submit for approval. Approvers approve or send it back with a comment at their level.',
        'Once approved, download the bank file (CSV or XLSX) under “Pay and files” and upload it in your bank. Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank.',
        'Download the remittance schedules for tax, pension and other payees, the payroll register and the payslip PDFs. Email payslips if you want employees told.',
        'When the bank has made the payments, mark the run paid with the date and the bank reference.',
      ],
      checks: [
        'No included employee has a blocking error.',
        'The totals and changes look right before you submit or approve.',
        'You understand that the final approval locks the payslips; corrections then go in next month’s arrears or one-off deduction.',
        'Every employee has an approved bank account before you download the bank file; the page lists anyone who does not.',
        'The remittance schedules show “match the run totals exactly” before you file them.',
      ],
      tips: [
        'If pay setup or a template changes after calculating, submit asks you to recalculate first.',
        'Who approves each level is set under Payroll workflow settings.',
        'Every bank file download is in the export log with who made it and when. A paid run is read-only, but its files can still be downloaded.',
        'The Kuda Business layout is not yet checked against Kuda’s own template: do a small test upload before paying from it.',
      ],
      related: [
        { href: '/admin/payroll-approvals', label: 'Payroll approvals' },
        { href: '/admin/settings/payroll-workflow', label: 'Approval settings' },
      ],
    },
  },
  {
    pattern: /^\/admin\/payroll-approvals$/,
    guide: {
      id: 'admin-payroll-approvals',
      title: 'Payroll Approvals Guide',
      audience: 'HR admins and Payroll finance approvers',
      summary: 'Payroll runs waiting for approval. Runs marked “Waiting for you” are at a level you can approve.',
      steps: [
        'Open a run marked “Waiting for you”.',
        'Check the totals, each employee’s net pay and the change since last month.',
        'Approve, or send it back to HR with a comment saying what to change.',
      ],
      checks: [
        'You are not approving a run you submitted when separation of duties is on (the page will not let you).',
      ],
      related: [
        { href: '/admin/runs', label: 'Payroll History' },
      ],
    },
  },
  {
    pattern: /^\/admin\/salary-grades$/,
    guide: {
      id: 'admin-salary-grades',
      title: 'Salary Grades Guide',
      audience: 'HR admins',
      summary: 'Use salary grades to define pay bands and keep compensation ranges consistent across roles or departments.',
      steps: [
        'Create a grade code, name, and level that fit your internal compensation structure.',
        'Set the minimum and maximum range carefully so the midpoint is meaningful.',
        'Assign a department only when the grade is department-specific; otherwise leave it broad.',
        'Edit or deactivate grades when your compensation framework changes.',
      ],
      checks: [
        'Ranges are in the right currency and reflect approved compensation policy.',
        'Duplicate or obsolete grades are cleaned up before reuse.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/companies$/,
    guide: {
      id: 'admin-companies',
      title: 'Companies Guide',
      audience: 'HR admins',
      summary: 'Add each company you pay staff from, in any country. Each company has its own currency, tax rules and staff.',
      steps: [
        'Choose Add company, then enter its name, country and the currency it pays in.',
        'Choose Pay template next to the company to set up how its staff are paid and taxed.',
        'Give employees that template. They are then paid by that company, and its name is on their payslips.',
      ],
      checks: [
        'The company name is written as it should appear on payslips.',
      ],
      tips: [
        'The country is fixed once a company has a pay template. Add another company for another country.',
        'Turn off a company you no longer pay from. Its past payslips are kept.',
      ],
      related: [
        { href: '/admin/settings/pay-templates', label: 'Pay Templates' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/pay-templates\/new$/,
    guide: {
      id: 'admin-pay-template-new',
      title: 'New Pay Template Guide',
      audience: 'HR admins',
      summary: 'Answer a few questions and the template opens ready to edit.',
      steps: [
        'Choose the company, name the template, and say how often people are paid.',
        'Set the day the country’s tax year starts.',
        'Choose what to start from. For a country other than Nigeria, choose Any country and enter the tax bands next.',
      ],
      checks: ['The tax year start date is right for the country.'],
      tips: ['Copying a template also copies its tax rules, so change them if the new company is in another country.'],
      related: [
        { href: '/admin/settings/companies', label: 'Companies' },
        { href: '/admin/settings/pay-templates', label: 'All pay templates' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/pay-templates$/,
    guide: {
      id: 'admin-pay-templates',
      title: 'Pay Templates Guide',
      audience: 'HR admins',
      summary: 'Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank. A pay template says what employees earn, what is deducted and how tax is worked out.',
      steps: [
        'Choose New pay template. The Nigeria starting point comes with PAYE, pension, NHF, NSITF and ITF set up. For any other country, you enter the rates.',
        'Open the template, check every rate with your tax adviser, and change anything your company does differently.',
        'Use Copy to make a variant, for example for contract staff.',
        'Delete removes a template that was never used. If approved payslips used it, it is archived instead so those records stay the same.',
      ],
      checks: [
        'Rates match what your tax adviser confirmed for this year.',
        'Each template you keep is one you will give to employees.',
      ],
      tips: [
        'A template with employees on it cannot be deleted. Move the employees first.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/pay-templates\/[^/]+$/,
    guide: {
      id: 'admin-pay-template-editor',
      title: 'Pay Template Editor Guide',
      audience: 'HR admins',
      summary: 'Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank. Edit the pay lines, tax bands and inputs here, and check the result in Preview pay before you save.',
      steps: [
        'Pay lines are shown on payslips in the order listed. Use the up and down buttons to move a line.',
        'Write each formula with input keys and other line codes, for example (basic + housing + transport) * 0.08.',
        'Set up tax in the tax section: which pay is taxed, the tax bands, and how it is worked out. You can enter limits for a year or for each pay period.',
        'Watch Preview pay on the right. It uses a sample employee and includes unsaved edits.',
        'Save the template. Each save makes a new version, and payslips keep the version they were paid with.',
      ],
      checks: [
        'Preview shows no errors, and net pay looks right for the sample employee.',
        'With the Nigeria starting point, for the sample employee in January: PAYE 142,250.00, net pay 765,250.00, employer cost 1,120,000.00 with the starter rates.',
      ],
      tips: [
        'If a formula has a problem, the line turns red and the message says what to fix.',
        'If someone else saved first, reload the template and make your edit again.',
      ],
      related: [
        { href: '/admin/settings/pay-templates', label: 'All pay templates' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/payroll-engine$/,
    guide: {
      id: 'admin-payroll-engine',
      title: 'Move to Pay Templates Guide',
      audience: 'Organisation owners',
      summary: 'Moves payroll from salary profiles and tax rules to pay templates. Past legacy runs and payslips are never changed, and nothing switches until you say so.',
      steps: [
        'Run the dry run. It shows the templates and employee setups it would make, and checks them against your last paid legacy run. It changes nothing.',
        'Apply. Templates are made and employees are moved onto them. Legacy payroll keeps working. Apply again if some employees are left.',
        'Reconcile. Each employee is paid on the template for your last locked legacy month and compared to the kobo: net pay, PAYE and employer cost.',
        'Finish or cancel any unfinished legacy run, then switch. The switch cannot be undone.',
      ],
      checks: [
        'The reconciliation says it reconciles, with no differences listed.',
        'No employee is left without a template.',
      ],
      tips: [
        'If something does not match, fix the template or the employee setup and reconcile again, or undo the migration and start over.',
        'Only the organisation owner can run these steps. HR can follow progress on this page.',
      ],
      related: [
        { href: '/admin/settings/pay-templates', label: 'Pay templates' },
        { href: '/admin/runs', label: 'Payroll runs' },
      ],
    },
  },
  {
    pattern: /^\/admin\/settings\/tax$/,
    guide: {
      id: 'admin-tax-settings',
      title: 'Tax Rules Guide',
      audience: 'HR admins',
      summary: 'This page is where payroll tax rules are managed as configurable, versioned jurisdictions instead of hardcoded logic.',
      steps: [
        'Start from a seeded jurisdiction when possible, then clone it into an organization rule before editing.',
        'Edit field definitions, constants, income-tax logic, statutory rules, and notes in draft mode.',
        'Use the preview sandbox to test sample inputs before publishing a version.',
        'Publish only the version you want employee tax previews and payroll runs to use.',
      ],
      checks: [
        'The rule version is published only after preview and review.',
        'Jurisdiction fields match the data employees are expected to provide.',
      ],
      tips: [
        'Global seeded rules are your baseline. Organization rules are where local overrides should live.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employee Setup' },
      ],
    },
  },
  {
    pattern: /^\/payslips$/,
    guide: {
      id: 'payslips',
      title: 'Payslips Guide',
      audience: 'Employees and payroll admins checking personal records',
      summary: 'Use this page to review approved payroll statements and download them as PDFs.',
      steps: [
        'Open the latest payslip first and compare gross pay, deductions, and net pay.',
        'Use the PDF download action when you need a formal copy for records or external use.',
        'If you do not see a recent payslip, confirm that payroll for that period has been approved or exported.',
      ],
      checks: [
        'The payment period and net pay match your expectation.',
        'Questions are raised early if a payslip is missing or incorrect.',
      ],
      related: [
        { href: '/dashboard', label: 'Dashboard' },
        { href: '/requests', label: 'My Requests' },
      ],
    },
  },
  {
    pattern: /^\/requests$/,
    guide: {
      id: 'requests',
      title: 'Requests Guide',
      audience: 'Employees',
      summary: 'Use this page to submit payroll-affecting requests such as overtime, reimbursements, or other supported compensation items.',
      steps: [
        'Create a new request and choose the correct request type first.',
        'Enter the amount, hours, multiplier, and reason with enough detail for approvers to understand the claim.',
        'Track the status badge until the request is approved or rejected.',
      ],
      checks: [
        'The request type matches what you are asking payroll to process.',
        'Amounts and dates are accurate before submission.',
      ],
      tips: [
        'Approved requests can feed payroll. Pending requests may miss a run if they are not cleared in time.',
      ],
      related: [
        { href: '/payslips', label: 'My Payslips' },
      ],
    },
  },
  {
    pattern: /^\/team$/,
    guide: {
      id: 'team-redirect',
      title: 'Team Workspace Guide',
      audience: 'Employees and HR admins',
      summary: 'This page now redirects you into the current payroll workspace that replaces the older team view.',
      steps: [
        'Let the redirect finish automatically.',
        'HR admins will be taken to Employees.',
        'Regular employees will be taken to My Requests.',
      ],
      checks: [
        'You land in the page that matches your role.',
      ],
      related: [
        { href: '/admin/employees', label: 'Employees' },
        { href: '/requests', label: 'My Requests' },
      ],
    },
  },
];

const defaultGuide: PageGuideDefinition = {
  id: 'generic',
  title: 'Payroll Guide',
  audience: 'Payroll users',
  summary: 'Use the navigation, review the page goal, and complete the main action before leaving the page.',
  steps: [
    'Confirm you are in the correct organization and workspace.',
    'Complete the main action on the page.',
    'Save, approve, or export only after the data looks right.',
  ],
  checks: [
    'The page reflects the organization and period you intended to work on.',
  ],
};

export function resolvePageGuide(pathname: string): PageGuideDefinition {
  const normalizedPath = String(pathname || '/').trim() || '/';
  const match = guides.find((entry) => entry.pattern.test(normalizedPath));
  return match?.guide || defaultGuide;
}
