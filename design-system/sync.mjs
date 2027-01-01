#!/usr/bin/env node
/**
 * Copies the shared UI into each app, because the apps build and deploy on
 * their own. `--check` fails when a copy has drifted or when a page brings
 * back something the design system rules out (see DESIGN.md).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const mark = ['BusyMark.tsx', 'BusyMark.module.css'];
const fonts = ['fonts/instrument-sans-latin.woff2', 'fonts/instrument-sans-latin-ext.woff2', 'fonts/naira.woff2'];
const css = ['suite.css', ...fonts];
const cssAndPreset = [...css, 'tailwind-preset.cjs'];

const component = (id, target) => [`logos/react/${id}`, ['ProductMark.tsx'], [target]];
const file = (from, name, target) => ['logos', [[from, name]], [target]];

// [source folder, files, folders to copy them to]. A file can be [name here, name there].
const copies = [
  ['react', mark, [
    'payroll/frontend/components',
    'leave-management/frontend/components',
    'time-attendance/frontend/components',
    'performance/frontend/components',
    'recruiter/frontend/components',
    'digilog-recruiter/frontend/components',
    'ai-interview/frontend/components',
    'experience-management/frontend/src/components',
    'auto-mailer/frontend/src/components',
    'recruiter/candidates/components',
    'marketing-site/components',
  ]],
  ['react', ['QuickLink.tsx'], [
    'payroll/frontend/components',
    'leave-management/frontend/components',
    'time-attendance/frontend/components',
    'performance/frontend/components',
    'recruiter/frontend/components',
  ]],
  ['react', ['button.tsx'], [
    'recruiter/frontend/components/ui',
    'digilog-recruiter/frontend/components/ui',
    'ai-interview/frontend/components/ui',
    'experience-management/frontend/src/components/ui',
  ]],
  ['suite', cssAndPreset, [
    'payroll/frontend/design-system',
    'leave-management/frontend/design-system',
    'time-attendance/frontend/design-system',
    'performance/frontend/design-system',
    'recruiter/frontend/design-system',
    'digilog-recruiter/frontend/design-system',
    'ai-interview/frontend/design-system',
    'marketing-site/design-system',
    'recruiter/candidates/design-system',
    'experience-management/frontend/src/design-system',
  ]],
  ['suite', css, [
    'auto-mailer/frontend/src/design-system',
    'approver/frontend/src/design-system',
    'Identityprovider/src/public/css/design-system',
    'seemplify-learning/src/public/css/design-system',
  ]],
  // Product marks: a component for each React app, and its browser tab icon.
  component('payroll', 'payroll/frontend/components'),
  component('leave', 'leave-management/frontend/components'),
  component('time', 'time-attendance/frontend/components'),
  component('performance', 'performance/frontend/components'),
  component('recruiter', 'recruiter/frontend/components'),
  file('react/transitions/ProductMark.tsx', 'PeopleTransitionsMark.tsx', 'recruiter/frontend/components'),
  component('interview', 'ai-interview/frontend/components'),
  component('mailer', 'auto-mailer/frontend/src/components'),
  component('approver', 'approver/frontend/src/components'),
  file('tab/payroll.svg', 'icon.svg', 'payroll/frontend/app'),
  file('tab/leave.svg', 'icon.svg', 'leave-management/frontend/app'),
  file('tab/time.svg', 'icon.svg', 'time-attendance/frontend/app'),
  file('tab/performance.svg', 'icon.svg', 'performance/frontend/app'),
  file('tab/interview.svg', 'icon.svg', 'ai-interview/frontend/app'),
  file('tab/recruiter.svg', 'recruiter-icon.svg', 'recruiter/frontend/public'),
  file('tab/seemplify.svg', 'icon.svg', 'recruiter/candidates/app'),
  file('tab/mailer.svg', 'icon.svg', 'auto-mailer/frontend/public'),
  file('tab/approver.svg', 'icon.svg', 'approver/frontend/public'),
  file('svg/learning.svg', 'seemplify-favicon.svg', 'seemplify-learning/src/public/images'),
  file('brand/experience-mark.png', 'experience-mark.png', 'experience-management/frontend/public/brand'),
  file('portal/productMarks.js', 'productMarks.js', 'Identityprovider/src/config'),
  // Action icons, in each app's colour.
  ['icons/react/payroll', ['ActionIcon.tsx'], ['payroll/frontend/components']],
  ['icons/react/leave', ['ActionIcon.tsx'], ['leave-management/frontend/components']],
  ['icons/react/time', ['ActionIcon.tsx'], ['time-attendance/frontend/components']],
  ['icons/react/performance', ['ActionIcon.tsx'], ['performance/frontend/components']],
  ['icons/react/recruiter', ['ActionIcon.tsx'], ['recruiter/frontend/components']],
  ['icons/portal', ['actionIcons.js'], ['Identityprovider/src/config']],
  // Small icons, for menus, buttons and table rows.
  ['icons/small/react', ['SeemplifyIcons.tsx'], [
    'payroll/frontend/components',
    'leave-management/frontend/components',
    'time-attendance/frontend/components',
    'performance/frontend/components',
    'recruiter/frontend/components',
    'recruiter/candidates/components',
    'digilog-recruiter/frontend/components',
    'ai-interview/frontend/components',
    'experience-management/frontend/src/components',
    'auto-mailer/frontend/src/components',
    'approver/frontend/src/components',
    'marketing-site/components',
  ]],
  ['icons/small/react', ['SeemplifyMuiIcons.tsx'], ['performance/frontend/components']],
  // The Seemplify logo.
  ['logos/brand', ['seemplifylogo.png', 'seemplifylogo-dark.svg'], ['marketing-site/public/images', 'Identityprovider/src/public/images']],
  ['logos/brand', ['seemplify-wordmark.svg', 'seemplify-wordmark-dark.svg'], ['recruiter/frontend/public', 'Identityprovider/src/public/images']],
  file('brand/seemplify-wordmark.svg', 'logo.svg', 'marketing-site/public'),
  file('brand/seemplify-wordmark.svg', 'logo.svg', 'recruiter/candidates/public'),
  file('svg/seemplify.svg', 'logo-icon.svg', 'marketing-site/public'),
  file('svg/seemplify.svg', 'logo-icon.svg', 'recruiter/candidates/public'),
  file('tab/seemplify.svg', 'favicon.svg', 'marketing-site/public'),
  file('brand/favicon.ico', 'favicon.ico', 'marketing-site/public'),
  file('brand/favicon.ico', 'favicon.ico', 'Identityprovider/src/public'),
];

const read = (path) => {
  try {
    const data = readFileSync(path);
    return /\.(woff2|png|ico)$/.test(path) ? data : Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'));
  } catch { return null; }
};

const check = process.argv.includes('--check');
const stale = [];
let copied = 0;
for (const [folder, files, targets] of copies) {
  for (const entry of files) {
    const [from, file] = Array.isArray(entry) ? entry : [entry, entry];
    const wanted = read(join(here, folder, from));
    for (const target of targets) {
      const path = join(root, target, file);
      if (read(path)?.equals(wanted)) continue;
      if (check) { stale.push(`${target}/${file}`); continue; }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, wanted);
      copied += 1;
    }
  }
}

/* Rules that a script can judge. A deliberate exception carries the words
 * "design-allow" and a reason on the same line or the line above. */
const rules = [
  [/\b(?:Loader2|LoaderCircle|CircularProgress)\b/, 'use BusyMark for loading'],
  [/\b(?:Sparkles?|Wand2?|WandSparkles|AutoAwesome)\b(?=[\s,}/>])/, 'no sparkles or wands; name what the feature does'],
  [/\bbg-clip-text\b/, 'no gradient text'],
  [/\bbackdrop-blur(?!-none)\b/, 'no glass; use a solid surface'],
  [/\bbg-gradient-to-\w+\b(?![^"'`]*(?:to-transparent|from-transparent))/, 'use one flat colour'],
  [/\bshadow-(?:amber|blue|indigo|purple|violet|emerald|green|red|orange|pink|cyan|sky|rose|teal|yellow|fuchsia|primary)[-/]?\w*/, 'no coloured glow'],
  [/\bbg-noise\b|\bblur-[23]xl\b/, 'no halos or grain', true],
  [/\banimate-spin\b[^"`]*\brounded-full\b|\brounded-full\b[^"`]*\banimate-spin\b/, 'use BusyMark for loading'],
  [/\banimate-bounce\b/, 'no bouncing', true],
  [/(?:radial|conic)-gradient\(/, 'no glow backgrounds', true],
  [/^(?!.*\{\s*(?:(?:Github|Linkedin|Chrome)\b[^,}]*,?\s*)+\}).*from ['"](?:lucide-react|@mui\/icons-material)/, 'use SeemplifyIcons (company logos may stay)'],
  [/fonts\.googleapis\.com|next\/font\/google/, 'the font comes from suite.css'],
];
// Public marketing pages may have artwork; product screens may not.
const publicPage = /^marketing-site\/|\/landing\//;
const classRules = new Set(rules.slice(2, 6).map(([pattern]) => pattern));
const broken = [];
if (check) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.tsx', '*.jsx', '*.ts', '*.css'], { cwd: root, maxBuffer: 1 << 26 })
    .toString().split('\0').filter((f) => f && !/tailwind\.config|^(?:design-system|lms)\/|backend\/|email|node_modules/i.test(f));
  for (const file of new Set(files)) {
    const lines = read(join(root, file))?.toString().split('\n') ?? [];
    lines.forEach((line, i) => {
      if (/design-allow/.test(line) || /design-allow/.test(lines[i - 1] ?? '')) return;
      for (const [pattern, why, productOnly] of rules) {
        if (productOnly && (publicPage.test(file) || file.endsWith('.css'))) continue;
        if (file.endsWith('.css') && classRules.has(pattern) && !line.includes('@apply')) continue; // a selector, not a use
        const hit = line.match(pattern);
        if (hit) broken.push(`${file}:${i + 1}  ${hit[0]}  ${why}`);
      }
    });
  }
}

if (stale.length) console.error(`Out of date. Run "npm run design:sync":\n${stale.join('\n')}\n`);
if (broken.length) console.error(`Against the design system (DESIGN.md):\n${broken.join('\n')}`);
if (stale.length || broken.length) process.exit(1);
console.log(check ? 'Every copy matches and no page breaks a rule.' : `${copied} files updated.`);
