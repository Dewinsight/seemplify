#!/usr/bin/env node
/**
 * Runs Seemplify on this computer with made-up data, so a person can sign in and click around.
 *
 *   node scripts/local-stack.mjs build   # once, and after changing a web app
 *   node scripts/local-stack.mjs         # start everything; Ctrl+C stops it
 *   node scripts/local-stack.mjs start payroll leave-management   # only these, for less memory
 *   node scripts/local-stack.mjs reset   # delete the local data and start fresh
 *
 * Starts MongoDB, Seemplify Identity, and every app in this repository that the portal opens.
 * Workspace, Community, AI Assistant and Outline live elsewhere; the portal says so when opened.
 * Every address is on this computer, and local-only.cjs blocks any connection that would leave it,
 * so no email is sent and nothing live is touched. It never reads a production setting:
 * passwords and keys are made on the first run and kept, with the data, in ~/.seemplify-local.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.env.NODE_ENV === 'production') { console.error('local-stack is for local testing only.'); process.exit(1); }

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const home = join(homedir(), '.seemplify-local');
const command = process.argv[2] || 'start';
if (!['start', 'build', 'reset'].includes(command)) { console.error('Use: build, start or reset.'); process.exit(1); }

if (command === 'reset') { for (const folder of ['mongo', 'experience', 'uploads']) rmSync(join(home, folder), { recursive: true, force: true }); console.log('Local data deleted.'); process.exit(0); }

mkdirSync(join(home, 'logs'), { recursive: true });
const settingsFile = join(home, 'settings.json');
if (!existsSync(settingsFile)) {
  const key = () => randomBytes(32).toString('hex');
  writeFileSync(settingsFile, JSON.stringify({ password: `Local-${randomBytes(4).toString('hex')}`, cookie: key(), session: key(), jwt: key(), webhook: key(), service: key() }, null, 2));
}
const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));

const IDP = 'http://localhost:4000';
const MONGO_PORT = 27117;
const mongo = (name) => `mongodb://127.0.0.1:${MONGO_PORT}/${name}?replicaSet=local`;
// `web` is a separate Next.js site. Apps without it serve their pages from the same server.
const every = [
  { name: 'Payroll', dir: 'payroll', main: 'server.js', client: 'payroll-management', api: 5006, web: 5007 },
  { name: 'Leave', dir: 'leave-management', main: 'server.js', client: 'leave-management', api: 5002, web: 5003 },
  { name: 'Time & Attendance', dir: 'time-attendance', main: 'server.js', client: 'time-attendance', api: 5010, web: 5011 },
  { name: 'Performance', dir: 'performance', main: 'app.js', client: 'performance-management', api: 5004, web: 5005 },
  { name: 'Recruiter', dir: 'recruiter', main: 'server.js', client: 'smarthr-backend', api: 5001, web: 3000 },
  { name: 'Learning', dir: 'seemplify-learning', cwd: 'seemplify-learning', main: 'src/index.js', client: 'seemplify-learning', api: 5012, callback: '/auth/seemplify/callback' },
  { name: 'Experience', dir: 'experience-management', main: 'src/server.ts', client: 'experience-management', api: 5410, vite: true },
  { name: 'Approver', dir: 'approver', main: 'server.js', client: 'approver', api: 5000, vite: true },
];
// Short names work too: leave, time, learning.
const only = process.argv.slice(3).map((name) => every.find((a) => a.dir.split('-')[0] === name || a.name.toLowerCase() === name)?.dir ?? name);
if (only.some((name) => !every.some((a) => a.dir === name))) { console.error(`Apps: ${every.map((a) => a.dir).join(', ')}`); process.exit(1); }
const apps = every.filter((a) => !only.length || only.includes(a.dir));

// Only what a program needs to run: nothing else set on this computer reaches the apps.
const base = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const webEnv = (app) => ({ ...base, NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_API_URL: `http://localhost:${app.api}/api`, NEXT_PUBLIC_API_BASE_URL: `http://localhost:${app.api}`, NEXT_PUBLIC_WS_BASE_URL: `ws://localhost:${app.api}`, BACKEND_URL: `http://localhost:${app.api}`, NEXT_PUBLIC_WS_URL: `ws://localhost:${app.api}/ws`, NEXT_PUBLIC_IDP_URL: IDP });
const next = (app) => join(root, app.dir, 'frontend/node_modules/next/dist/bin/next');
// Experience keeps its packages one folder up.
const viteBin = (app) => [join(root, app.dir, 'frontend/node_modules/vite/bin/vite.js'), join(root, app.dir, 'node_modules/vite/bin/vite.js')].find(existsSync);
const marker = (app) => join(root, app.dir, 'frontend/.next/local-stack');

if (command === 'build') {
  for (const app of apps) {
    if (!app.web && !app.vite) continue;
    console.log(`Building ${app.name}…`);
    const tool = app.vite ? viteBin(app) : next(app);
    execFileSync(process.execPath, [tool, 'build'], { cwd: join(root, app.dir, 'frontend'), env: webEnv(app), stdio: ['ignore', openSync(join(home, 'logs', `${app.dir}-build.log`), 'w'), 'inherit'] });
    if (app.web) writeFileSync(marker(app), new Date().toISOString());
  }
  process.exit(0);
}

const children = new Set();
// A slow computer can miss an app's own start-up time limit, so a program that stops is tried again.
const run = (name, args, cwd, env, triesLeft = 3) => {
  const log = openSync(join(home, 'logs', `${name}.log`), triesLeft === 3 ? 'w' : 'a');
  const child = spawn(process.execPath, ['--require', join(root, 'scripts/local-only.cjs'), ...args], { cwd, env, stdio: ['ignore', log, log], windowsHide: true });
  children.add(child);
  child.on('exit', (code) => {
    children.delete(child);
    if (stopping) return;
    if (triesLeft > 0) setTimeout(() => { if (!stopping) run(name, args, cwd, env, triesLeft - 1); }, 3000);
    else console.error(`${name} stopped (${code}). See ${join(home, 'logs', `${name}.log`)}`);
  });
};
let stopping = false;
let database;
let elsewhere;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  children.forEach((child) => child.kill());
  elsewhere?.close();
  await database?.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const { MongoMemoryReplSet } = createRequire(join(root, 'payroll/backend/package.json'))('mongodb-memory-server');
const dbPath = join(home, 'mongo');
mkdirSync(dbPath, { recursive: true });
database = await MongoMemoryReplSet.create({
  binary: { version: '8.0.28' },
  replSet: { name: 'local', count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ port: MONGO_PORT, dbPath, storageEngine: 'wiredTiger' }],
});

/* ---- the test people and their organisation ---- */
const idp = (path) => import(pathToFileURL(join(root, 'Identityprovider', path)).href);
process.env.MONGO_URI = mongo('identity');
const mongoose = (await idp('node_modules/mongoose/index.js')).default;
await mongoose.connect(mongo('identity'));
const { Account } = await idp('src/models/Account.js');
const Organization = Object.values(await idp('src/models/Organization.js')).find((x) => x?.modelName);
const bcrypt = (await idp('node_modules/bcryptjs/index.js')).default;
const people = [
  { email: 'hr@example.test', name: 'Ada Test', role: 'owner', designation: 'HR Manager', employeeId: 'T-001' },
  { email: 'staff@example.test', name: 'Bola Test', role: 'staff', designation: 'Analyst', employeeId: 'T-002' },
  { email: 'manager@example.test', name: 'Chidi Test', role: 'staff', designation: 'Team Lead', employeeId: 'T-003' },
];
const passwordHash = await bcrypt.hash(settings.password, 10);
const accounts = [];
for (const person of people) {
  let account = await Account.findOne({ email: person.email });
  if (!account) {
    account = await Account.create({ sub: `local|${person.employeeId}`, email: person.email, passwordHash, emailVerified: true, authProvider: 'local', profile: {
      name: person.name, preferred_username: person.email.split('@')[0],
      personalInfo: { // complete, so the portal does not stop at profile setup
        dateOfBirth: new Date('1990-05-14'), mailingAddress: { street: '1 Test Street', city: 'Lagos', state: 'Lagos', zipCode: '100001', country: 'Nigeria' },
        phoneNumbers: { mobile: '+2348000000000' }, emergencyContacts: [{ name: 'Test Contact', relationship: 'Sibling', phone: '+2348000000001', isPrimary: true }],
      },
    } });
  }
  accounts.push(account);
}
let organization = await Organization.findOne({ name: 'Test Company Ltd' });
if (!organization) {
  organization = await Organization.create({ name: 'Test Company Ltd', owner: accounts[0]._id, members: people.map((p, i) => ({ account: accounts[i]._id, role: p.role, designation: p.designation, employeeId: p.employeeId })) });
  for (const [i, account] of accounts.entries()) {
    account.organizations = [{ organization: organization._id, role: people[i].role }];
    account.currentOrganization = organization._id;
    await account.save();
  }
  const service = Object.values(await idp('src/services/subscriptionService.js')).find((x) => x?.assignDefaultTrialToOrganization);
  await service.assignDefaultTrialToOrganization(organization._id, accounts[0]._id);
  await mongoose.connection.collection('aiin_subscriptions').updateMany({}, { $set: { endDate: new Date(Date.now() + 365 * 864e5) } });
}
// Chidi manages Bola, so every app can be seen as staff, as a manager and as HR.
// Added separately, so a database made before this person existed gets them too.
const [, staff, manager] = accounts;
if (!organization.members.some((m) => String(m.account) === String(manager._id))) {
  organization.members.push({ account: manager._id, role: people[2].role, designation: people[2].designation, employeeId: people[2].employeeId });
  await organization.save();
  manager.organizations = [{ organization: organization._id, role: people[2].role }];
  manager.currentOrganization = organization._id;
  await manager.save();
}
const Team = Object.values(await idp('src/models/Team.js')).find((x) => x?.modelName);
if (!await Team.findOne({ organization: organization._id })) {
  const team = await Team.create({ organization: organization._id, name: 'Operations', manager: manager._id, members: [{ account: manager._id, role: 'line_manager' }, { account: staff._id, role: 'member' }] });
  for (const [account, role] of [[manager, 'line_manager'], [staff, 'member']]) {
    account.teams = [{ team: team._id, organization: organization._id, role }];
    await account.save();
  }
}
await mongoose.disconnect();

/* ---- the services ---- */
const secrets = Object.fromEntries(JSON.parse(readFileSync(join(root, 'Identityprovider/clients.json'), 'utf8')).clients.map((c) => [c.client_id, c.client_secret]));
const common = { ...base, NODE_ENV: 'development', IDP_WEBHOOK_SECRET: settings.webhook, MAIL_API_BASE_URL: 'http://127.0.0.1:9', ATTENDANCE_HUB_SECRET: settings.service };
/* ---- apps that are not in this repository, or were left out of this run ---- */
const ELSEWHERE = 'http://localhost:4010';
const outside = [['MESSAGING', 'Workspace'], ['COMMUNITY', 'Community'], ['OPENWEBUI', 'AI Assistant'], ['OUTLINE', 'Outline Docs']];
elsewhere = createServer((request, response) => {
  const name = outside.find(([, x]) => decodeURIComponent(request.url.split('/')[1] || '') === x)?.[1] || 'This app';
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${name}</title><link rel="stylesheet" href="${IDP}/css/design-system/suite.css"><body style="margin:0;background:var(--suite-canvas,#efede7);color:var(--suite-ink,#191816);font:14px/1.6 var(--suite-font,sans-serif)"><main style="max-width:28rem;margin:18vh auto;padding:0 1.5rem"><h1 style="font-size:1.5rem;font-weight:600">${name} is not on this computer</h1><p>Its code is kept outside this project, so the local site cannot open it.</p><p><a class="suite-button" href="${IDP}">Back to all apps</a></p></main>`);
}).listen(4010, '127.0.0.1');
run('identity', ['src/index.js'], join(root, 'Identityprovider'), {
  ...common, PORT: '4000', ISSUER_URL: IDP, MONGO_URI: mongo('identity'), OIDC_COOKIE_SECRET: settings.cookie, SESSION_SECRET: settings.session,
  ...Object.fromEntries(every.flatMap((a) => { const key = a.dir.toUpperCase().replace('-', '_'); const k = { PAYROLL: 'PAYROLL_MANAGEMENT', PERFORMANCE: 'PERFORMANCE_MANAGEMENT', RECRUITER: 'SMARTHR' }[key] || key; return [[`${k}_URL`, `http://localhost:${a.web || a.api}`], [`${k}_API_URL`, `http://localhost:${a.api}`]]; })),
  IDP_WEBHOOK_OUTBOX_ENABLED: 'true', RECRUITER_API_URL: 'http://localhost:5001', RECRUITER_FRONTEND_URL: 'http://localhost:3000',
  ...Object.fromEntries(outside.flatMap(([key, name]) => [[`${key}_URL`, `${ELSEWHERE}/${name}`], [`${key}_API_URL`, `${ELSEWHERE}/${name}`]])),
});
const answers = async (url) => { for (let i = 0; i < 120 && !stopping; i += 1) { try { await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000) }); return true; } catch { await new Promise((r) => setTimeout(r, 1000)); } } return false; };
// The apps' servers look for sign-in once, when they start, and some stop if it is not there.
await answers(`${IDP}/.well-known/openid-configuration`);
// Experience keeps its data in files instead of MongoDB.
const experience = join(home, 'experience');
mkdirSync(experience, { recursive: true });
const experienceKeys = Object.fromEntries(['SESSION_SECRET', 'ADMIN_PASSWORD', 'ESIGN_ENCRYPTION_KEY', 'JOURNEY_IDENTITY_HASH_KEY', 'NYLAS_CREDENTIAL_ENCRYPTION_KEY', 'X_CREDENTIAL_ENCRYPTION_KEY'].map((name) => {
  const file = join(experience, name.toLowerCase().replaceAll('_', '-'));
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'));
  return [`${name}_FILE`, file];
}));
// AI cannot run offline. Without this admin setting, Experience asks for a ChatGPT account before showing any page.
const aiSettings = join(experience, 'codex/provider-preferences.json');
if (!existsSync(aiSettings)) {
  mkdirSync(dirname(aiSettings), { recursive: true });
  writeFileSync(aiSettings, JSON.stringify({ version: 1, preferences: {}, adminCodexDefaults: { runtimePolicy: { chatgptEnabled: false } } }));
}
const extra = {
  recruiter: { REDIS_ENABLED: 'false', MONGO_SERVER_SELECTION_TIMEOUT_MS: '60000', PEOPLE_TRANSITIONS_SERVICE_SECRET: settings.service, IDP_API_BASE_URL: IDP, IDP_HUB_URL: IDP, CANDIDATE_PORTAL_URL: 'http://localhost:5300', LOCAL_UPLOAD_DIR: join(home, 'uploads') },
  'seemplify-learning': { APP_BASE_URL: 'http://localhost:5012' },
  'experience-management': {
    ...experienceKeys, HOST: '127.0.0.1', PUBLIC_URL: 'http://localhost:5410', DATABASE_PATH: join(experience, 'experience.sqlite'), UPLOAD_DIR: join(experience, 'uploads'),
    KNOWLEDGE_STORAGE_DIR: join(experience, 'knowledge'), ESIGN_STORAGE_DIR: join(experience, 'esign'), CODEX_RUNTIME_DIR: join(experience, 'codex'), EMAIL_MODE: 'log', LOCAL_AUTH_ENABLED: 'false',
  },
  approver: { FRONTEND_DIST: join(root, 'approver/frontend/dist'), FRONTEND_URL: 'http://localhost:5000', OIDC_STATE_SECRET: settings.session },
};
for (const app of apps) {
  // Experience's server is TypeScript, run directly by tsx.
  const start = app.main.endsWith('.ts') ? ['--import', 'tsx', app.main] : [app.main];
  run(`${app.dir}-api`, start, join(root, app.cwd || join(app.dir, 'backend')), {
    ...common, PORT: String(app.api), MONGODB_URI: mongo(app.dir), MONGO_URI: mongo(app.dir),
    SESSION_SECRET: settings.session, JWT_SECRET: settings.jwt, HUB_TOKEN_SECRET: settings.cookie, INTERNAL_SERVICE_SECRET: settings.service, INTERNAL_API_SECRET: settings.service,
    IDENTITY_PROVIDER_URL: IDP, IDP_PLATFORM_CONFIGURATION_URL: IDP, RECRUITER_INTERNAL_API_URL: 'http://localhost:5001', PAYROLL_INTERNAL_API_URL: 'http://localhost:5006',
    IDP_ISSUER_URL: IDP, IDP_INTERNAL_API_URL: IDP, IDP_URL: IDP, OIDC_ISSUER: IDP, OIDC_CLIENT_ID: app.client, OIDC_CLIENT_SECRET: secrets[app.client],
    OIDC_REDIRECT_URI: `http://localhost:${app.api}${app.callback || '/api/auth/oidc/callback'}`, FRONTEND_URL: `http://localhost:${app.web || app.api}`,
    LEAVE_SERVICE_URL: 'http://localhost:5002', PERFORMANCE_SERVICE_URL: 'http://localhost:5004', WORKSPACE_AUTOMATION_API_URL: 'http://127.0.0.1:9',
    ...extra[app.dir],
  });
  // New hires fill in their onboarding details on a site of their own.
  if (app.dir === 'recruiter') run('candidate-portal', [join(root, 'recruiter/candidates/node_modules/next/dist/bin/next'), 'dev', '-p', '5300'], join(root, 'recruiter/candidates'), { ...base, NEXT_TELEMETRY_DISABLED: '1', API_PROXY_TARGET: 'http://localhost:5001' });
  if (app.web) run(`${app.dir}-web`, [next(app), existsSync(marker(app)) ? 'start' : 'dev', '-p', String(app.web)], join(root, app.dir, 'frontend'), webEnv(app));
}

// Recruiter charges credits to post a job. Give it the standard plans, and put the test company on one
// as soon as Recruiter knows about it, which is when someone first opens the app.
if (apps.some((a) => a.dir === 'recruiter')) {
  try {
    execFileSync(process.execPath, ['--require', join(root, 'scripts/local-only.cjs'), 'scripts/seedRecruiterCatalog.js'], { cwd: join(root, 'recruiter/backend'), env: { ...common, MONGODB_URI: mongo('recruiter') }, stdio: ['ignore', openSync(join(home, 'logs', 'recruiter-plans.log'), 'w'), 'inherit'] });
    const recruiterDb = await mongoose.createConnection(mongo('recruiter')).asPromise();
    const plan = await recruiterDb.collection('plans').findOne({ code: 'pro' });
    const credits = plan.credits.totalCredits;
    const givePlan = async () => {
      if (stopping) return;
      const { matchedCount } = await recruiterDb.collection('organizations').updateMany({ 'subscription.plan': { $in: [null, ''] } }, { $set: { 'subscription.plan': 'pro', 'subscription.creditUsage.totalCredits': credits, 'subscription.creditUsage.usedCredits': 0, 'subscription.creditUsage.remainingCredits': credits } });
      if (matchedCount || await recruiterDb.collection('organizations').countDocuments()) await recruiterDb.close();
      else setTimeout(() => givePlan().catch(() => {}), 3000).unref();
    };
    await givePlan();
  } catch (error) { console.error(`Recruiter has no plans, so jobs cannot be posted: ${error.message}`); }
}

const places = [['Sign in', `${IDP}/login`], ...apps.map((a) => [a.name, `http://localhost:${a.web || a.api}`])];
const ready = await Promise.all([...places.map(([, url]) => answers(url)), ...apps.map((a) => answers(`http://localhost:${a.api}/`))]);
console.log('\nSeemplify is running on this computer.\n');
places.forEach(([name, url], i) => console.log(`  ${name.padEnd(20)} ${url}${ready[i] ? '' : '   (not answering, see logs)'}`));
apps.forEach((a, i) => { if (!ready[places.length + i]) console.log(`  ${a.name} server is not answering. See ${join(home, 'logs', `${a.dir}-api.log`)}`); });
console.log(`\n  HR owner             ${people[0].email}\n  Line manager         ${people[2].email}\n  Staff member         ${people[1].email}\n  Password for all     in ${settingsFile}\n`);
