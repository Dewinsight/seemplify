// Draws the action icons: the pictures on cards such as Request leave or Run payroll.
// Run: node design-system/icons/build.mjs, then npm run design:sync.
//
// An icon is a solid soft object on a paler blob, in the colour of the app it is in.
// A product mark is one solid shape. Keep the two apart, so an icon never reads as a logo.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bar, line, outline } from '../outline.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/* The pale shape behind. A few turns of one blob, so a row of cards is related but not stamped. */
const back = (turn) => outline({ rx: 21.6, ry: 20.6, waves: [[3, .045, turn], [2, .03, turn / 2]] });
const move = (x, y, art) => `<g transform="translate(${x} ${y})">${art}</g>`;
const soft = (x, y, w, h, power = 4.5) => `<path d="${outline({ rx: w / 2, ry: h / 2, power, cy: y + h / 2 })}"${x + w / 2 === 24 ? '' : ` transform="translate(${x + w / 2 - 24} 0)"`}/>`;
const disc = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
const page = (x = 13.5, y = 10, w = 21, h = 28) => soft(x, y, w, h, 5);
const person = (cx, y, k = 1) => disc(cx, y + 5 * k, 5 * k) + `<path d="${outline({ rx: 9 * k, ry: 7.2 * k, power: 2.6, cy: y + 18.6 * k })}"${cx === 24 ? '' : ` transform="translate(${cx - 24} 0)"`}/>`;
const tick = (x, y, k = 1) => line(`M${x} ${y}l${3.6 * k} ${3.6 * k}l${7 * k} ${-7.4 * k}`, 3.2);
const bubble = '<path d="' + outline({ rx: 15, ry: 12.6, power: 2.6, cy: 22.4 }) + '"/><path d="M12.6 30Q13.6 35.6 10.6 38.4Q18 38.6 21.6 33.6Z"/>';

/* mid = a second object, paler. solid = the object. cut = holes in it. gap = a clear edge where solid covers mid. */
export const icons = {
  request: { use: 'Ask for something new', solid: page(), cut: line('M24 18.6V29.4M18.6 24H29.4', 3.2) },
  requests: { use: 'What I have asked for', mid: page(18, 8.5, 19, 25), solid: page(11, 13.5, 19, 25), gap: 1, cut: line('M16 22H25M16 29H22', 3) },
  approvals: { use: 'Decide on requests', solid: soft(12.5, 12, 23, 27) + bar(18.5, 8.6, 11, 6), cut: tick(18.6, 26.4) },
  calendar: { use: 'Dates', solid: soft(10.5, 12.5, 27, 25.5) + bar(16, 8.8, 3.6, 8) + bar(28.4, 8.8, 3.6, 8), cut: line('M15.6 21.4H32.4', 2.6) + disc(18, 29.4, 2.1) + disc(24, 29.4, 2.1) + disc(30, 29.4, 2.1) },
  people: { use: 'A group of people', mid: person(31.4, 10, .92), solid: person(19, 12, 1), gap: 1 },
  person: { use: 'One person', solid: person(24, 10.5, 1.12) },
  invite: { use: 'Add a person', solid: person(20, 11.5, 1.04) + line('M34.6 14.4V24M29.8 19.2H39.4', 3.4).replace('#000', 'currentColor') },
  run: { use: 'Run payroll', solid: disc(24, 24, 14.4), cut: '<path d="M20.6 18.4V29.6L30 24Z" stroke="#000" stroke-width="3" stroke-linejoin="round"/>' },
  history: { use: 'What happened before', mid: page(12, 8.5, 20, 27), solid: disc(29.6, 29.6, 9.4), gap: 1, cut: line('M29.6 24.8V30L33 32', 2.8) },
  payslip: { use: 'Payslips and receipts', solid: '<path d="M13.5 14.6Q13.5 9.6 18.5 9.6H29.5Q34.5 9.6 34.5 14.6V37.2Q34.5 39 32.8 38L30.6 36.6Q29.3 35.8 28 36.6L25.3 38.2Q24 39 22.7 38.2L20 36.6Q18.7 35.8 17.4 36.6L15.2 38Q13.5 39 13.5 37.2Z"/>', cut: line('M18.8 18.4H29.2M18.8 24.4H29.2', 3) },
  money: { use: 'Extra pay and expenses', mid: page(11.5, 8.5, 20, 27), solid: disc(29.6, 29.6, 9.4), gap: 1, cut: line('M25.8 27.8H33.4M25.8 31.8H33.4', 2.4) },
  goal: { use: 'Goals', solid: disc(24, 24, 14.6), cut: '<circle cx="24" cy="24" r="8.4" fill="none" stroke="#000" stroke-width="3.2"/>' },
  teamGoal: { use: 'Goals for a team', mid: person(17.4, 9.5, 1), solid: disc(29.8, 29, 9.8), gap: 1, cut: '<circle cx="29.8" cy="29" r="5.2" fill="none" stroke="#000" stroke-width="2.6"/>' },
  review: { use: 'Write a review', mid: page(11, 10, 21, 28), solid: '<path d="M21.6 27.6L32.4 15.4Q34.4 13.2 36.6 15.1L37.6 16Q39.8 18 37.8 20.2L27 32.4L21.4 34.2Q19.6 34.6 20 32.8Z"/>', gap: 1 },
  results: { use: 'Results', solid: bar(11, 24.5, 7, 13) + bar(20.5, 10.5, 7, 27) + bar(30, 18, 7, 19.5) },
  report: { use: 'Reports', solid: page(), cut: bar(17.8, 26, 3.2, 6.6) + bar(22.4, 17, 3.2, 15.6) + bar(27, 21.6, 3.2, 11) },
  start: { use: 'Start something', solid: bar(13, 9, 4, 30) + '<path d="M19.4 12.4Q24 9.8 28.4 12Q32 13.8 35.2 12.4Q37 11.8 37 13.8V25.2Q37 26.6 35.6 27.2Q32 28.8 28 26.8Q24 24.8 20.6 26.4Q19.4 26.8 19.4 25.6Z"/>' },
  settings: { use: 'Settings and administration', solid: bar(10, 15, 28, 4.4) + bar(10, 29, 28, 4.4) + disc(18.4, 17.2, 5.6) + disc(29.6, 31.2, 5.6), cut: disc(18.4, 17.2, 2) + disc(29.6, 31.2, 2) },
  balance: { use: 'Make ratings fair', solid: bar(21.9, 10, 4.2, 28) + bar(15, 34.6, 18, 4) + bar(10, 13, 28, 4) + '<path d="M8.6 24H20.2Q20 30 14.4 30T8.6 24ZM27.8 24H39.4Q39.2 30 33.6 30T27.8 24Z"/>' + line('M14.4 16V24M33.6 16V24', 2.4).replace('#000', 'currentColor') },
  clock: { use: 'Time', solid: disc(24, 24, 14.4), cut: line('M24 16V24.6L29.4 28', 3.2) },
  job: { use: 'Jobs', solid: soft(9.5, 15.6, 29, 22) + '<path d="M18.6 17V14.2Q18.6 11 21.8 11H26.2Q29.4 11 29.4 14.2V17" fill="none" stroke="currentColor" stroke-width="3.4"/>', cut: line('M14.4 25.6H19.4M28.6 25.6H33.6', 2.8) + bar(22, 22.6, 4, 6) },
  upload: { use: 'Bring files in', solid: page(), cut: line('M24 30V19M18.8 23.4L24 18.2L29.2 23.4', 3.2) },
  assistant: { use: 'The assistant', solid: bubble, cut: bar(17.6, 17.6, 3.6, 8.6) + bar(26.8, 17.6, 3.6, 8.6) },
  document: { use: 'Documents', solid: page(), cut: line('M18.8 18.4H29.2M18.8 24.2H29.2M18.8 30H24', 2.8) },
};

const turns = [20, 95, 150, 60, 125, 0];
const parts = Object.entries(icons).map(([name, icon], i) => ({ name, ...icon, back: back(turns[i % turns.length]) }));
/* The gap is the front object again, drawn as a thicker hole in the one behind it. */
const holes = (art) => art.replace(/fill="none" stroke="currentColor"/g, 'fill="none" stroke="#000"');
const draw = (p, id) => {
  const box = 'maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48"';
  const white = '<rect width="48" height="48" fill="#fff"/>';
  const masks = (p.cut ? `<mask id="${id}a" ${box}>${white}<g fill="#000">${p.cut}</g></mask>` : '')
    + (p.gap ? `<mask id="${id}b" ${box}>${white}<g fill="#000" stroke="#000" stroke-width="4" stroke-linejoin="round">${holes(p.solid)}</g></mask>` : '');
  return `${masks}<path opacity=".16" d="${p.back}"/>`
    + (p.mid ? `<g opacity=".45"${p.gap ? ` mask="url(#${id}b)"` : ''}>${p.mid}</g>` : '')
    + (p.cut ? `<g mask="url(#${id}a)">${p.solid}</g>` : p.solid);
};

const out = (path, text) => { const file = join(here, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const note = '// Generated by design-system/icons/build.mjs and copied by sync.mjs. Do not edit.\n';
const art = Object.fromEntries(parts.map((p) => [p.name, draw(p, '@')]));
for (const p of parts) out(`svg/${p.name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="currentColor">${draw(p, 'i')}</svg>\n`);

const colours = { leave: '#23774f', payroll: '#a85f08', time: '#0a6a9c', performance: '#9a2f86', recruiter: '#4457c7' };
out('action.json', `${JSON.stringify({ colours, icons: parts.map(({ name, use }) => ({ name, use })) }, null, 1)}\n`);
for (const [app, colour] of Object.entries(colours)) {
  out(`react/${app}/ActionIcon.tsx`, `import { useId, type CSSProperties } from 'react';

${note}
const art = {
${Object.entries(art).map(([name, svg]) => `  /** ${icons[name].use} */\n  ${name}: ${JSON.stringify(svg).replace(/\\"/g, '"').replace(/^"|"$/g, "'")},`).join('\n')}
};

export type ActionIconName = keyof typeof art;

/** The picture on a card. Decorative: the card's title says what it does. For small buttons and menus use SeemplifyIcons. */
export function ActionIcon({ name, size = 44, className = '' }: { name: ActionIconName; size?: number; className?: string }) {
  const id = \`icon-\${useId().replace(/[^a-zA-Z0-9]/g, '')}\`;
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      className={\`product-mark \${className}\`}
      style={{ '--mark': '${colour}' } as CSSProperties}
      dangerouslySetInnerHTML={{ __html: art[name].replace(/@/g, id) }}
    />
  );
}

export default ActionIcon;
`);
}
out('portal/actionIcons.js', `${note}const art = ${JSON.stringify({ chat: art.assistant, 'document-text': art.document }, null, 2)}

let drawn = 0

/** The picture for a card whose product is not ours, or null. */
export function getActionIcon(name) {
  if (!Object.hasOwn(art, name)) return null
  drawn += 1
  return \`<svg class="product-mark" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">\${art[name].replaceAll('@', \`action-\${drawn}\`)}</svg>\`
}
`);

const show = (name, px, colour, n) => `<svg viewBox="0 0 48 48" width="${px}" height="${px}" fill="currentColor" style="color:${colour}">${art[name].replaceAll('@', `p${n}${px}${name}`)}</svg>`;
const sheet = (cls) => `<section class="${cls}"><ul>${parts.map((p, i) => { const c = Object.values(colours)[i % 5]; const colour = cls === 'dark' ? `color-mix(in oklab, ${c}, #fff 42%)` : c; return `<li>${show(p.name, 88, colour, cls)}<div>${show(p.name, 44, colour, cls)}${show(p.name, 28, colour, cls)}</div><b>${p.name}</b><span>${p.use}</span></li>`; }).join('')}</ul></section>`;
out('../icons.html', `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Seemplify action icons</title><link rel="stylesheet" href="suite/suite.css"><style>body{margin:0;font-family:var(--suite-font)}header,section{padding:32px clamp(16px,4vw,48px)}h1{font-size:28px;margin:0 0 6px}p{margin:0;color:var(--suite-muted)}ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:28px 16px}li{display:grid;gap:6px;font-size:14px}li div{display:flex;gap:10px;align-items:end}li span{opacity:.7;font-size:13px}.dark{background:#1b1a17;color:#f5f3ee}</style><header><h1>Action icons</h1><p>One set for every app. Each app shows them in its own colour. Generated by icons/build.mjs.</p></header>${sheet('light')}${sheet('dark')}</html>\n`);
console.log(`${parts.length} icons written to design-system/icons, page at design-system/icons.html`);
