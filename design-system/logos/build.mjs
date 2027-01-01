// Draws every Seemplify product mark and the page that shows them.
// Run: node design-system/logos/build.mjs, then npm run design:sync.
// After changing a drawing, also run: node design-system/logos/render.mjs (PNG and ICO).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bar, line, outline } from '../outline.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const eyes = bar(16.5, 18.5, 4.4, 10) + bar(27.1, 18.5, 4.4, 10);

// now = the colour the app has in the portal today. own = one distinct colour each.
const marks = [
  { id: 'seemplify', name: 'Seemplify', now: '#7048e8', own: '#7048e8', why: 'The loader at rest. Two eyes, from the “ee” in the name.', body: { rx: 21.5, ry: 18.6, waves: [[2, .035, -35], [3, .03, 80]] }, cut: eyes },
  { id: 'recruiter', name: 'Recruiter', now: '#667eea', own: '#4457c7', why: 'One eye behind a lens: looking closely at people.', body: { rx: 20.5, ry: 20.5, waves: [[3, .045, 40]] }, cut: bar(13.4, 18.5, 4.4, 10) + '<circle cx="29.6" cy="23.5" r="5.6" fill="none" stroke="#000" stroke-width="3.8"/>' },
  { id: 'leave', name: 'Leave', now: '#8b5cf6', own: '#23774f', why: 'Eyes closed, shape lying down: resting.', body: { rx: 22, ry: 16.8, waves: [[3, .03, 90]] }, cut: line('M12.8 22.5Q17 27.6 21.2 22.5') + line('M26.8 22.5Q31 27.6 35.2 22.5') },
  { id: 'payroll', name: 'Payroll', now: '#f59e0b', own: '#a85f08', why: 'A coin with the two bars of the naira sign.', body: { rx: 20.8, ry: 20.8 }, cut: bar(13.5, 17.3, 21, 4.4) + bar(13.5, 26.3, 21, 4.4) },
  { id: 'time', name: 'Time & Attendance', now: '#a855f7', own: '#0a6a9c', why: 'The two eyes become clock hands.', body: { rx: 20.4, ry: 20.4, waves: [[4, .03, 0]] }, cut: line('M24 13.5V24.6L31.6 29.4', 4.4) },
  { id: 'performance', name: 'Performance', now: '#8b5cf6', own: '#9a2f86', why: 'The two eyes at different heights: progress.', body: { rx: 20.3, ry: 20.3, waves: [[3, .07, -90]], cy: 25.2 }, cut: bar(16, 24.5, 4.8, 9) + bar(27.2, 15.5, 4.8, 18) },
  { id: 'learning', name: 'Learning', now: '#0f766e', own: '#0f766e', why: 'The two eyes become the pages of an open book.', body: { rx: 21.6, ry: 18.6, waves: [[2, .02, 0]], power: 2.4 }, cut: '<path d="M13.8 17.2L20.8 19.2V31L13.8 29ZM34.2 17.2L27.2 19.2V31L34.2 29Z" stroke="#000" stroke-width="2" stroke-linejoin="round"/>' },
  { id: 'experience', name: 'Experience', now: '#7048e8', own: '#c23b4e', why: 'The only mark that smiles: how people feel.', body: { rx: 20.2, ry: 20.2, waves: [[5, .045, -90]] }, cut: bar(16.6, 14.8, 4.4, 7.6) + bar(27, 14.8, 4.4, 7.6) + line('M15.5 27.6Q24 36 32.5 27.6') },
  { id: 'approver', name: 'Approver', now: '#7b3fc0', own: '#6a35a8', why: 'A soft seal with a tick.', body: { rx: 20.3, ry: 20.3, waves: [[8, .042, 0]] }, cut: line('M14.8 24.8L21 30.8L33.4 17.8', 4.6) },
  { id: 'workspace', name: 'Workspace', now: '#5f6654', own: '#5f6654', why: 'Two shapes joined, one eye each: working together.', body: { rx: 17.4, ry: 17.4, waves: [[2, .24, 0]] }, cut: bar(11.6, 19, 4.4, 10) + bar(32, 19, 4.4, 10) },
  { id: 'community', name: 'Community', now: '#5f6654', own: '#56720f', why: 'Four rounds grown into one group.', body: { rx: 19.2, ry: 19.2, waves: [[4, .12, 45]] }, cut: eyes },
  { id: 'transitions', name: 'People Transitions', now: '#0f766e', own: '#b84a14', why: 'A doorway and an arrow: joining, moving and leaving.', body: { rx: 21.2, ry: 18.8, waves: [[3, .05, 0]] }, cut: bar(11.6, 16.5, 4.4, 15) + line('M21.6 24H34.4M28.8 17.8L35 24L28.8 30.2', 4.2) },
  { id: 'interview', name: 'AI Interview', now: '#020617', own: '#24405f', why: 'The eyes become a voice.', body: { rx: 20.8, ry: 18.8, waves: [[2, .02, 0]], cy: 22.6 }, tail: 'M9 32Q10.5 39.5 5.8 43.6Q15.6 44.4 21 38Z', cut: bar(13.2, 19, 4.4, 7.4) + bar(21.8, 14.4, 4.4, 16.6) + bar(30.4, 19, 4.4, 7.4) },
  { id: 'mailer', name: 'Mailer', now: '#2563eb', own: '#2356c5', why: 'The two eyes lean in and become an envelope flap.', body: { rx: 21.5, ry: 17, power: 3.6 }, cut: line('M12.6 18.2L24 27.2L35.4 18.2', 4.4) },
];

const shape = (m, uid, spin = '') => `<mask id="${uid}" maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48"><rect width="48" height="48" fill="#fff"/><g class="cut" fill="#000">${m.cut}</g></mask><g mask="url(#${uid})"><path class="${spin}" d="${outline(m.body)}"/>${m.tail ? `<path d="${m.tail}"/>` : ''}</g>`;

const out = (path, text) => { const file = join(here, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const safe = (name) => name.replaceAll('&', '&amp;');
/* On dark backgrounds every mark is mixed with 42% white, as suite.css does. */
const lift = (hex) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * .58 + 255 * .42).toString(16).padStart(2, '0')).join('')}`;
const bare = (m) => shape(m, 'cut').replace(/ class="[^"]*"/g, '');

for (const m of marks) {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"`;
  out(`svg/${m.id}.svg`, `${open} fill="${m.own}" role="img" aria-label="${safe(m.name)}">${bare(m)}</svg>\n`);
  // Tab icon: follows the browser's light or dark theme.
  out(`tab/${m.id}.svg`, `${open}><style>.m{fill:${m.own}}@media(prefers-color-scheme:dark){.m{fill:${lift(m.own)}}}</style><g class="m">${bare(m)}</g></svg>\n`);
  const jsx = m.cut.replace(/stroke-([a-z])/g, (_, letter) => `stroke${letter.toUpperCase()}`).replace(/\/>/g, ' />');
  out(`react/${m.id}/ProductMark.tsx`, `import { useId, type CSSProperties } from 'react';

// Generated by design-system/logos/build.mjs and copied by sync.mjs. Do not edit.

type ProductMarkProps = {
  size?: number | string;
  className?: string;
  /** auto follows the theme. dark is for places that are always dark. inherit takes the text colour. */
  tone?: 'auto' | 'dark' | 'inherit';
};

/** The ${m.name} mark. Decorative: always put the product's name beside it. */
export function ProductMark({ size = 32, className = '', tone = 'auto' }: ProductMarkProps) {
  const id = \`mark-\${useId().replace(/[^a-zA-Z0-9]/g, '')}\`;
  const toneClass = tone === 'auto' ? '' : \` product-mark--\${tone}\`;
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      className={\`product-mark\${toneClass} \${className}\`}
      style={{ '--mark': '${m.own}' } as CSSProperties}
    >
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
        <rect width="48" height="48" fill="#fff" />
        <g fill="#000">${jsx}</g>
      </mask>
      <g mask={\`url(#\${id})\`}>
        <path d="${outline(m.body)}" />${m.tail ? `\n        <path d="${m.tail}" />` : ''}
      </g>
    </svg>
  );
}

export default ProductMark;
`);
}

out('marks.json', `${JSON.stringify(marks.map((m) => ({ id: m.id, name: m.name, color: m.own, dark: lift(m.own), about: m.why })), null, 1)}\n`);

// The sign-in portal draws its app cards on the server.
const portalIds = { smarthr: 'recruiter', 'leave-management': 'leave', 'payroll-management': 'payroll', 'time-attendance': 'time', 'performance-management': 'performance', 'seemplify-learning': 'learning', 'experience-management': 'experience', approver: 'approver', messaging: 'workspace', community: 'community', 'people-transitions': 'transitions' };
out('portal/productMarks.js', `// Generated by design-system/logos/build.mjs and copied by sync.mjs. Do not edit.
const marks = ${JSON.stringify(Object.fromEntries(Object.entries(portalIds).map(([app, id]) => { const m = marks.find((x) => x.id === id); return [app, { color: m.own, art: bare(m) }]; })), null, 2)}

let drawn = 0

/** The app's own mark, or null for an app that does not have one. */
export function getProductMark(appId) {
  if (!Object.hasOwn(marks, appId)) return null
  const { color, art } = marks[appId]
  drawn = (drawn + 1) % 1e6
  // Each drawing needs its own mask id, or hiding one card would blank another.
  return \`<svg class="product-mark" style="--mark:\${color}" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true">\${art.replaceAll('cut', \`pm\${drawn}\`)}</svg>\`
}
`);

// Seemplify: the mark beside the name. The letters are Instrument Sans 600, drawn as shapes.
const letters = JSON.parse(readFileSync(join(here, 'letters.json'), 'utf8'));
const brand = marks[0];
const inner = (markColour, ink) => `<g fill="${markColour}">${bare(brand)}</g><path fill="${ink}" d="${letters.d}" transform="translate(57 36)"/>`;
const width = Math.ceil(57 + letters.width + 2);
const wordmark = (a, b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 48" role="img" aria-label="Seemplify">${inner(a, b)}</svg>\n`;
// Same canvas as the logo image it replaces, so no page or email shifts.
const canvas = (a, b) => { const k = 990 / width; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1229 512" role="img" aria-label="Seemplify"><g transform="translate(119.5 ${256 - 24 * k}) scale(${k.toFixed(4)})">${inner(a, b)}</g></svg>\n`; };
out('brand/seemplify-wordmark.svg', wordmark(brand.own, '#191816'));
out('brand/seemplify-wordmark-dark.svg', wordmark(lift(brand.own), '#f7f5fa'));
out('brand/seemplifylogo.svg', canvas(brand.own, '#191816'));
out('brand/seemplifylogo-dark.svg', canvas(lift(brand.own), '#f7f5fa'));

let n = 0;
const mark = (id, px, cls = '') => {
  const m = marks.find((x) => x.id === id);
  n += 1;
  return `<svg class="mark ${cls}" data-id="${id}" viewBox="0 0 48 48" width="${px}" height="${px}" aria-hidden="true">${shape(m, `m${n}`, 'body')}</svg>`;
};
// The live loader, same drawing and timing as react/BusyMark.
const loader = (px, withEyes = true) => {
  n += 1;
  return `<svg class="busy" viewBox="0 0 48 48" width="${px}" height="${px}" aria-hidden="true">${withEyes ? `<mask id="m${n}" maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48"><rect width="48" height="48" fill="#fff"/><g class="look" fill="#000"><rect x="17" y="18" width="4" height="9" rx="2"/><rect x="27" y="18" width="4" height="9" rx="2"/></g></mask>` : ''}<g${withEyes ? ` mask="url(#m${n})"` : ''}><ellipse class="turn" cx="24.5" cy="24" rx="21" ry="16.5"/><ellipse class="back" cx="23.5" cy="24" rx="20" ry="17"/></g></svg>`;
};

const vars = (key) => marks.map((m) => `[data-id='${m.id}']{--c:${m[key]}}`).join('');
const html = readFileSync(join(here, 'page.html'), 'utf8')
  .replace('/*OWN*/', vars('own'))
  .replace('/*NOW*/', marks.map((m) => `[data-colours='now'] [data-id='${m.id}']{--c:${m.now}}`).join(''))
  .replace(/\{\{mark (\w+) (\d+) ?(\w*)\}\}/g, (_, id, px, cls) => mark(id, px, cls))
  .replace(/\{\{loader (\d+) ?(plain)?\}\}/g, (_, px, plain) => loader(px, !plain))
  .replace('{{family}}', marks.map((m) => `<li><div class="big">${mark(m.id, 76)}</div><h3>${m.name.replaceAll('&', '&amp;')}</h3><p>${m.why}</p><div class="sizes">${mark(m.id, 32)}${mark(m.id, 24)}${mark(m.id, 16)}</div></li>`).join('\n'))
  .replace('{{portal}}', marks.slice(1).map((m) => `<li>${mark(m.id, 30)}<span>${m.name.replaceAll('&', '&amp;')}</span></li>`).join(''));
writeFileSync(join(here, '..', 'logos.html'), html);
console.log(`${marks.length} marks written to design-system/logos/svg, page at design-system/logos.html`);
