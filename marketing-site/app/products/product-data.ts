export type ProductVisualKind =
  | 'recruiter'
  | 'core-hr'
  | 'leave'
  | 'performance'
  | 'time'
  | 'payroll'
  | 'experience'
  | 'learning'

export type ProductPageData = {
  slug: string
  name: string
  navigationName: string
  status?: 'Beta' | 'New'
  title: string
  summary: string
  audience: string
  visual: ProductVisualKind
  visualLabel: string
  boundary: {
    title: string
    description: string
  }
  capabilities: Array<{
    title: string
    description: string
  }>
  workflow: Array<{
    title: string
    description: string
  }>
  connections: Array<{
    product: string
    href: string
    description: string
  }>
}

export const productPages: ProductPageData[] = [
  {
    slug: 'recruiter',
    name: 'Recruiter',
    navigationName: 'Recruiter',
    title: 'Hire from first request to final decision in one place.',
    summary:
      'Get a new role approved, post the job, review candidates, run interviews and keep everyone’s feedback together. AI can help with CVs, job descriptions and matching. Your team decides who to hire.',
    audience: 'For recruiters, hiring managers and interviewers',
    visual: 'recruiter',
    visualLabel: 'A hiring process moving from an open job through candidate review and interviews to a decision',
    boundary: {
      title: 'AI helps you review. It never decides who to hire.',
      description:
        'You choose whether to turn AI on. Check what it suggests against the candidate’s own CV and answers before you act on it.',
    },
    capabilities: [
      { title: 'Hiring requests', description: 'Managers ask for a new hire on one form, and the right people approve it.' },
      { title: 'Jobs and applications', description: 'Write the job, add screening questions, post it and receive applications.' },
      { title: 'Candidate records', description: 'Keep each person’s details, documents and notes together.' },
      { title: 'CV upload in bulk', description: 'Upload many CVs at once, see how each one is doing and retry any that fail.' },
      { title: 'Hiring stages and shortlists', description: 'Move candidates through your own stages, one at a time or in groups.' },
      { title: 'Interviews and feedback', description: 'Schedule live interviews or send an AI Interview, then keep the notes with the candidate.' },
    ],
    workflow: [
      { title: 'Set up the job', description: 'Add the requirements, screening questions and interview stages.' },
      { title: 'Collect candidates', description: 'Receive applications or upload CVs yourself.' },
      { title: 'Review and shortlist', description: 'Compare CVs and answers, with help from AI if you turn it on.' },
      { title: 'Interview and decide', description: 'Meet the candidates, gather feedback and record the decision.' },
    ],
    connections: [
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Start onboarding for the person you hired.' },
      { product: 'Performance Management', href: '/products/performance', description: 'Set goals once they have joined.' },
      { product: 'Experience Management', href: '/products/experience-management', description: 'Ask candidates how the process felt.' },
    ],
  },
  {
    slug: 'people-transitions',
    name: 'People Transitions',
    navigationName: 'People Transitions',
    title: 'Get people set up from day one, and help them leave well.',
    summary:
      'Give every new starter, leaver and retiree a clear list of tasks, forms and documents. Everyone involved can see what is done and what is still waiting.',
    audience: 'For HR teams, managers and new starters',
    visual: 'core-hr',
    visualLabel: 'A new starter moving from invitation to joining a team, finishing onboarding tasks and opening their apps',
    boundary: {
      title: 'Built for joining, leaving and retiring.',
      description:
        'It covers people, teams, roles, tasks and documents. It does not manage benefits such as pensions or health plans.',
    },
    capabilities: [
      { title: 'Onboarding', description: 'Give each new starter tasks with an owner and a due date.' },
      { title: 'Exits and retirement', description: 'Run each one as its own process, with its own steps.' },
      { title: 'Documents and forms', description: 'Send documents to fill in, download or sign.' },
      { title: 'People and invitations', description: 'Invite people to your organisation and see who has joined.' },
      { title: 'Teams and managers', description: 'Set up departments, teams and who reports to whom.' },
      { title: 'Roles and access', description: 'Choose which apps each person can open and what they can do there.' },
    ],
    workflow: [
      { title: 'Add the person', description: 'Invite them to your organisation.' },
      { title: 'Choose their team', description: 'Pick their department, team and role.' },
      { title: 'Share the tasks', description: 'Assign tasks, forms and documents with due dates.' },
      { title: 'Open their apps', description: 'They sign in once and see the apps their role allows.' },
    ],
    connections: [
      { product: 'Recruiter', href: '/products/recruiter', description: 'Start onboarding as soon as someone is hired.' },
      { product: 'Leave Management', href: '/products/leave', description: 'Send leave requests to the right manager.' },
      { product: 'Time & Attendance', href: '/products/time-attendance', description: 'Use the same teams for schedules and approvals.' },
    ],
  },
  {
    slug: 'leave',
    name: 'Leave Management',
    navigationName: 'Leave Management',
    title: 'Make time off simple to ask for and simple to approve.',
    summary:
      'Employees see their balance and send a request. Managers approve it in a few clicks. Everyone can see what was decided, by whom and when.',
    audience: 'For employees, managers and HR teams',
    visual: 'leave',
    visualLabel: 'A leave request checked against the balance and policy before a manager decides and the calendar updates',
    boundary: {
      title: 'You set the leave rules.',
      description:
        'You choose the allowances, working days, holidays and carry-over. Please check them against the employment law that applies to your people.',
    },
    capabilities: [
      { title: 'Requests and balances', description: 'Employees see how much leave they have left before they ask.' },
      { title: 'Your own policies', description: 'Set leave types, notice periods, carry-over and how leave builds up.' },
      { title: 'The right approver', description: 'Requests go to the person’s manager, with a backup when needed.' },
      { title: 'Clear history', description: 'See who approved, rejected or cancelled a request, and why.' },
      { title: 'Shared calendar', description: 'See who is away and when public holidays fall.' },
      { title: 'Notifications', description: 'Tell managers about new requests and employees about decisions.' },
    ],
    workflow: [
      { title: 'Ask', description: 'Choose the type of leave and the dates.' },
      { title: 'Check', description: 'Seemplify checks the balance, the policy and any clashing requests.' },
      { title: 'Decide', description: 'The manager approves or rejects it.' },
      { title: 'Update', description: 'The balance, calendar and attendance record change to match.' },
    ],
    connections: [
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Use your teams to find the right approver.' },
      { product: 'Time & Attendance', href: '/products/time-attendance', description: 'Count approved leave and holidays in timesheets.' },
      { product: 'Payroll', href: '/products/payroll', description: 'See approved leave when you prepare pay.' },
    ],
  },
  {
    slug: 'performance',
    name: 'Performance Management',
    navigationName: 'Performance Management',
    status: 'Beta',
    title: 'Set goals, talk often and review fairly.',
    summary:
      'Agree goals at the start, keep up with check-ins and feedback, then run appraisals using what happened during the year.',
    audience: 'For employees, managers and HR teams',
    visual: 'performance',
    visualLabel: 'A performance cycle linking goals, check-ins, appraisals and final review',
    boundary: {
      title: 'People decide the ratings.',
      description:
        'AI can help draft goals and review comments if you turn it on. Managers check the facts and choose the final rating.',
    },
    capabilities: [
      { title: 'Goals', description: 'Set objectives and key results, and link them to team goals.' },
      { title: 'Check-ins and one-to-ones', description: 'Keep notes from regular conversations in one place.' },
      { title: 'Feedback', description: 'Ask for feedback and share it with the people allowed to see it.' },
      { title: 'Scorecards and appraisals', description: 'Use final scorecards, self-assessments and manager reviews to reach a rating.' },
      { title: 'Fair comparison', description: 'Compare ratings across teams before they are final.' },
      { title: 'Development plans', description: 'Turn the review into next steps you can come back to.' },
    ],
    workflow: [
      { title: 'Agree goals', description: 'Decide what success looks like and by when.' },
      { title: 'Keep talking', description: 'Use check-ins, feedback and one-to-ones along the way.' },
      { title: 'Run the appraisal', description: 'Complete the self-assessment, manager review and discussion.' },
      { title: 'Plan what’s next', description: 'Confirm the rating and set development actions.' },
    ],
    connections: [
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Use the same teams and managers.' },
      { product: 'Time & Attendance', href: '/products/time-attendance', description: 'See attendance for background. It never sets a rating.' },
      { product: 'Learning', href: '/products/learning', description: 'Match development needs with courses.' },
    ],
  },
  {
    slug: 'time-attendance',
    name: 'Time & Attendance',
    navigationName: 'Time & Attendance',
    status: 'New',
    title: 'Know who worked, when, and what needs fixing.',
    summary:
      'People clock in and out, take breaks and send their timesheets. Managers fix mistakes and approve the hours, and approved time goes to Payroll.',
    audience: 'For employees, managers and payroll teams',
    visual: 'time',
    visualLabel: 'A time record moving from clock-in to a timesheet, a manager’s approval and payroll',
    boundary: {
      title: 'We check location only when someone clocks in or out.',
      description:
        'Seemplify does not follow people through the day and does not use fingerprints or face scans. Being online is never used on its own to decide pay, discipline or ratings.',
    },
    capabilities: [
      { title: 'Clock in and out', description: 'Record the start, end and breaks of each day.' },
      { title: 'Schedules and rules', description: 'Set working hours and overtime rules for each period.' },
      { title: 'Location check', description: 'Check that people clock in at the right workplace, as a warning or a strict rule.' },
      { title: 'Corrections', description: 'Spot missing or clashing entries and fix them, with a record of every change.' },
      { title: 'Approvals', description: 'Send timesheets to one or more approvers, or ask for changes.' },
      { title: 'Reports and reminders', description: 'See attendance, overtime and lateness, and remind people to finish timesheets.' },
    ],
    workflow: [
      { title: 'Record', description: 'People clock in, or add their hours by hand.' },
      { title: 'Add up', description: 'Seemplify works out the hours using your rules.' },
      { title: 'Fix', description: 'Sort out missing or unusual entries.' },
      { title: 'Approve', description: 'Lock the timesheet and send the hours to Payroll.' },
    ],
    connections: [
      { product: 'Leave Management', href: '/products/leave', description: 'Include approved leave and public holidays.' },
      { product: 'Payroll', href: '/products/payroll', description: 'Send only approved hours to pay.' },
      { product: 'Performance Management', href: '/products/performance', description: 'Share attendance for background. It never becomes a rating.' },
    ],
  },
  {
    slug: 'payroll',
    name: 'Payroll',
    navigationName: 'Payroll',
    status: 'Beta',
    title: 'Check, approve and run payroll without surprises.',
    summary:
      'Set up salaries, work out pay, fix problems before anyone is paid and get the right approvals. Then share payslips and reports.',
    audience: 'For payroll, finance and employees',
    visual: 'payroll',
    visualLabel: 'A pay run moving from employee setup through checks and approval to payslips and reports',
    boundary: {
      title: 'We only calculate tax for countries we support.',
      description:
        'Tax and other legal deductions work only where we have built and checked the rules. If your country is not ready, Seemplify stops the pay run from being marked as legally ready.',
    },
    capabilities: [
      { title: 'Setup check', description: 'See who is missing pay, bank or tax details before you start.' },
      { title: 'Salaries and changes', description: 'Manage pay grades, and review overtime, bonuses and expenses.' },
      { title: 'Draft pay runs', description: 'Work out pay for the period and hold anything with errors.' },
      { title: 'Checks and approvals', description: 'Look into problems, then send the run to your approvers.' },
      { title: 'Payslips', description: 'Employees can open their own payslips.' },
      { title: 'Reports and exports', description: 'Download reports and files once the run is approved.' },
    ],
    workflow: [
      { title: 'Check setup', description: 'Make sure everyone’s details are complete.' },
      { title: 'Work out pay', description: 'Create a draft for the period.' },
      { title: 'Fix problems', description: 'Sort out errors before approval.' },
      { title: 'Approve and share', description: 'Get approval, then share payslips and reports.' },
    ],
    connections: [
      { product: 'Time & Attendance', href: '/products/time-attendance', description: 'Bring in approved hours and overtime.' },
      { product: 'Leave Management', href: '/products/leave', description: 'See approved leave for the period.' },
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Find people whose setup is not finished.' },
    ],
  },
  {
    slug: 'experience-management',
    name: 'Experience Management',
    navigationName: 'Experience Management',
    title: 'Ask your people, see what matters and act on it.',
    summary:
      'Build surveys, collect answers, spot patterns and follow up. Every finding links back to what people said.',
    audience: 'For HR, customer experience and research teams',
    visual: 'experience',
    visualLabel: 'A survey moving from design and collection to results and a follow-up action',
    boundary: {
      title: 'We only use the answers and sources you give us.',
      description:
        'AI can summarise answers and draft replies if you turn it on. A person checks them first. Nothing is posted or emailed automatically by the assistant.',
    },
    capabilities: [
      { title: 'Surveys', description: 'Build surveys with different question types and paths.' },
      { title: 'Ways to collect answers', description: 'Share by web link, QR code, email or kiosk.' },
      { title: 'Results', description: 'See scores, trends and where people stop answering.' },
      { title: 'AI summaries', description: 'Find themes and mood, and translate answers.' },
      { title: 'Journey maps', description: 'Map each step people go through and where it gets hard.' },
      { title: 'Follow-up', description: 'Open a ticket to put things right and track it.' },
    ],
    workflow: [
      { title: 'Ask', description: 'Decide what you want to know and who to ask.' },
      { title: 'Collect', description: 'Share the survey where people will see it.' },
      { title: 'Understand', description: 'Look at the scores, comments and patterns.' },
      { title: 'Act', description: 'Give someone the follow-up and track it.' },
    ],
    connections: [
      { product: 'Recruiter', href: '/products/recruiter', description: 'Ask candidates and hiring managers for feedback.' },
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Survey people when they join or leave.' },
      { product: 'Performance Management', href: '/products/performance', description: 'Learn how people feel. Survey answers stay separate from ratings.' },
    ],
  },
  {
    slug: 'learning',
    name: 'Learning',
    navigationName: 'Learning',
    title: 'Help your people learn, and see who has finished.',
    summary:
      'Build courses from chapters and lessons, run live classes, check understanding with quizzes and give certificates.',
    audience: 'For trainers, managers and learners',
    visual: 'learning',
    visualLabel: 'A course moving through chapters, lessons and a quiz to completion',
    boundary: {
      title: 'Certificates show a course was completed.',
      description:
        'They are not a professional licence or an official qualification.',
    },
    capabilities: [
      { title: 'Courses', description: 'Organise lessons into chapters, in the order you want.' },
      { title: 'Learner groups', description: 'Put learners into groups with their own dates.' },
      { title: 'Live classes', description: 'Schedule Zoom classes for a group.' },
      { title: 'Quizzes', description: 'Ask single-choice, multiple-choice or open questions.' },
      { title: 'Assignments', description: 'Let learners upload their work for review.' },
      { title: 'Certificates', description: 'Give a certificate when someone finishes.' },
    ],
    workflow: [
      { title: 'Build', description: 'Add chapters, lessons and quizzes.' },
      { title: 'Enrol', description: 'Add learners to a course or group.' },
      { title: 'Learn', description: 'Learners take lessons, classes and quizzes.' },
      { title: 'Finish', description: 'See who completed it and give certificates.' },
    ],
    connections: [
      { product: 'Performance Management', href: '/products/performance', description: 'Choose courses based on development plans.' },
      { product: 'People Transitions', href: '/products/people-transitions', description: 'Learners sign in with the same account.' },
      { product: 'Experience Management', href: '/products/experience-management', description: 'Ask learners what they thought.' },
    ],
  },
]

export const productPageBySlug = Object.fromEntries(
  productPages.map((product) => [product.slug, product]),
) as Record<string, ProductPageData>
