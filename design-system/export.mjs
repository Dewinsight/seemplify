#!/usr/bin/env node
/**
 * Makes the design system as one file to hand to a designer, a partner or a
 * new developer: design-system/export/seemplify-design-system.zip
 * Run: npm run design:export  (needs Payroll's packages and Chrome)
 */
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(here, path), 'utf8').replace(/\r\n/g, '\n');
const json = (path) => JSON.parse(read(path));
const name = 'seemplify-design-system';
const top = join(here, 'export', name);
rmSync(join(here, 'export'), { recursive: true, force: true });
const out = (path, data) => { const file = join(top, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data); };
const copy = (from, to) => cpSync(join(here, from), join(top, to), { recursive: true });
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const marks = json('logos/marks.json');
const action = json('icons/action.json');
const small = json('icons/small/icons.json');
const css = read('suite/suite.css');
const busy = read('react/BusyMark.module.css');

// Everything as files.
copy('suite', 'code/css');
copy('react', 'code/react');
copy('icons/small/react', 'code/react/icons');
for (const m of marks) copy(`logos/react/${m.id}/ProductMark.tsx`, `code/react/marks/${m.id}/ProductMark.tsx`);
for (const app of Object.keys(action.colours)) copy(`icons/react/${app}/ActionIcon.tsx`, `code/react/action-icons/${app}/ActionIcon.tsx`);
writeFileSync(join(top, 'RULES.md'), readFileSync(join(here, '..', 'DESIGN.md')));
copy('suite/fonts', 'fonts');
copy('logos/brand', 'logos/seemplify');
copy('logos/tab', 'logos/browser-tab');
const small_ = Object.entries(small).flatMap(([n, i]) => [[n, i.d], ...(i.filled ? [[`${n}-filled`, i.filled]] : [])]);
copy('icons/small/svg', 'icons/small');
for (const m of marks) {
  const svg = read(`logos/svg/${m.id}.svg`);
  out(`logos/marks/${m.id}.svg`, svg);
  out(`logos/marks/${m.id}-on-dark.svg`, svg.replace(`fill="${m.color}"`, `fill="${m.dark}"`));
}
for (const [app, colour] of Object.entries(action.colours)) for (const i of action.icons) {
  out(`icons/action/${app}/${i.name}.svg`, read(`icons/svg/${i.name}.svg`).replaceAll('currentColor', colour));
}

// Tokens in the W3C design-token format, which Figma's Tokens Studio and Style Dictionary read.
const block = (from) => css.slice(css.indexOf(from), css.indexOf('\n}', css.indexOf(from)));
const vars = (text) => Object.fromEntries([...text.matchAll(/--suite-([\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v]));
const light = vars(block('html:root {')), dark = vars(block("html:root:is(.dark"));
const colours = (set) => Object.fromEntries(Object.entries(set).filter(([, v]) => v.startsWith('#')).map(([k, v]) => [k, { $type: 'color', $value: v }]));
const px = (v) => ({ $type: 'dimension', $value: `${parseFloat(v) * 16}px` });
const type = (size, weight, line) => ({ $type: 'typography', $value: { fontFamily: 'Instrument Sans', fontSize: `${size}px`, fontWeight: weight, lineHeight: line } });
const tokens = {
  light: { color: { ...colours(light), accent: { $type: 'color', $value: '#7047eb' }, 'on-accent': { $type: 'color', $value: '#ffffff' } } },
  dark: { color: { ...colours(dark), accent: { $type: 'color', $value: '#8b6cff' } } },
  shared: {
    app: Object.fromEntries(marks.map((m) => [m.id, { $type: 'color', $value: m.color, $description: `${m.name} mark` }])),
    'app-on-dark': Object.fromEntries(marks.map((m) => [m.id, { $type: 'color', $value: m.dark }])),
    radius: { sm: px(light['radius-sm']), md: px(light.radius), lg: px(light['radius-lg']) },
    space: Object.fromEntries([4, 8, 12, 16, 24, 32].map((n) => [n, { $type: 'dimension', $value: `${n}px` }])),
    size: { control: px(light.control), 'icon-small': { $type: 'dimension', $value: '16px' }, icon: { $type: 'dimension', $value: '20px' }, 'icon-action': { $type: 'dimension', $value: '44px' } },
    duration: { normal: { $type: 'duration', $value: light.duration } },
    type: { 'page-title': type(24, 600, 1.25), 'section-title': type(18, 600, 1.4), body: type(14, 400, 1.5), label: type(14, 500, 1.43), small: type(12, 400, 1.5) },
  },
};
out('tokens/tokens.json', `${JSON.stringify(tokens, null, 2)}\n`);

// The loader as one SVG that moves by itself.
const shape = '<mask id="e" maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48"><rect width="48" height="48" fill="#fff"/><g class="eyes"><rect x="17" y="18" width="4" height="9" rx="2"/><rect x="27" y="18" width="4" height="9" rx="2"/></g></mask><g mask="url(#e)"><ellipse class="turn" cx="24.5" cy="24" rx="21" ry="16.5"/><ellipse class="turnBack" cx="23.5" cy="24" rx="20" ry="17"/></g>';
out('loader/loader.svg', `<svg class="mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48" fill="#7048e8"><style>${busy.replace(/\/\*[\s\S]*?\*\//g, '')}</style>${shape}</svg>\n`);

// Sheets to drop into Figma: every drawing is a named, separate layer.
const once = (svg, id) => svg.replace(/<\/?svg[^>]*>/g, '').replace(/id="([^"]+)"/g, `id="${id}-$1"`).replace(/url\(#([^)]+)\)/g, `url(#${id}-$1)`).trim();
const sheet = (items, cell, across, scale) => {
  const rows = Math.ceil(items.length / across);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${across * cell}" height="${rows * cell}" viewBox="0 0 ${across * cell} ${rows * cell}">\n${items.map(([id, art, fill], i) => `<g id="${id}" fill="${fill}" transform="translate(${(i % across) * cell + cell * .25} ${Math.floor(i / across) * cell + cell * .25}) scale(${scale})">${art}</g>`).join('\n')}\n</svg>\n`;
};
out('figma/small-icons.svg', sheet(small_.map(([n, d]) => [n, `<path fill-rule="evenodd" d="${d}"/>`, light.ink]), 48, 20, 1));
out('figma/action-icons.svg', sheet(Object.entries(action.colours).flatMap(([app, c]) => action.icons.map((i) => [`${app}/${i.name}`, once(read(`icons/svg/${i.name}.svg`), `${app}-${i.name}`).replaceAll('currentColor', c), c])), 96, 12, 1));
out('figma/marks.svg', sheet(marks.map((m) => [m.id, once(read(`logos/svg/${m.id}.svg`), m.id), m.color]), 192, 5, 2));

// The page: the reference page, with the pictures and the rules put in and nothing loaded from outside.
const data = (path, mime) => `data:${mime};base64,${readFileSync(join(here, path)).toString('base64')}`;
const inlineCss = css.replace(/url\('\.\/(fonts\/[\w-]+\.woff2)'\)/g, (_, f) => `url('${data(`suite/${f}`, 'font/woff2')}')`);
let page = read('index.html');
const table = (set, other) => Object.entries(set).filter(([, v]) => v.startsWith('#')).map(([k, v]) => `<tr><td><i class="chip" style="background:${v}"></i><i class="chip" style="background:${other[k] ?? v}"></i></td><td>${k}</td><td>${v}</td><td>${other[k] ?? v}</td></tr>`).join('');
const markdown = (heading) => { // the parts of DESIGN.md that are lists and tables
  const rules = readFileSync(join(here, '..', 'DESIGN.md'), 'utf8').replace(/\r\n/g, '\n');
  const start = rules.indexOf(`\n## ${heading}`), end = rules.indexOf('\n## ', start + 4);
  if (start < 0) throw new Error(`DESIGN.md has no section "${heading}"`);
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  return rules.slice(start, end < 0 ? undefined : end).split('\n').slice(2).join('\n').trim().split(/\n\n+/).map((b) => {
    const lines = b.split('\n');
    if (lines[0].startsWith('|')) { const rows = lines.filter((l) => !/^\|[\s|:-]+\|$/.test(l)).map((l) => l.slice(1, -1).split('|').map((c) => rich(c.trim()))); return `<div class="scroll"><table class="suite-table"><tr>${rows[0].map((c) => `<th>${c}</th>`).join('')}</tr>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table></div>`; }
    if (lines[0].startsWith('- ')) return `<ul class="rules">${lines.map((l) => `<li>${rich(l.slice(2))}</li>`).join('')}</ul>`;
    return `<p>${rich(lines.join(' '))}</p>`;
  }).join('');
};
let n = 0;
const art = (path, size, colour) => { n += 1; return `<svg class="pic" viewBox="0 0 48 48" width="${size}" height="${size}" fill="currentColor" style="--c:${colour}">${once(read(path), `p${n}`)}</svg>`; };
const extra = `
  <section id="logos"><h2>Logos</h2>
    <div class="logo"><img class="on-light" alt="Seemplify" src="${data('logos/brand/seemplify-wordmark.svg', 'image/svg+xml')}"><img class="on-dark" alt="Seemplify" src="${data('logos/brand/seemplify-wordmark-dark.svg', 'image/svg+xml')}"></div>
    <p>One soft shape per product, one colour each, always beside the product's name. Never recolour, outline, tilt or animate a mark, or put it on a coloured tile.</p>
    <ul class="marks">${marks.map((m) => `<li>${art(`logos/svg/${m.id}.svg`, 64, m.color)}<b>${esc(m.name)}</b><span>${esc(m.about)}</span><code>${m.color}</code></li>`).join('')}</ul></section>
  <section id="action"><h2>Action icons</h2><p>For cards that start a task and for large empty screens, 36px or larger, in the colour of the app they are in.</p>
    <ul class="actions">${action.icons.map((i, k) => `<li>${art(`icons/svg/${i.name}.svg`, 52, Object.values(action.colours)[k % 5])}<b>${i.name}</b><span>${esc(i.use)}</span></li>`).join('')}</ul></section>
  <section id="icons"><h2>Small icons</h2><p>For menus, buttons and table rows, 16 to 20px. Press an icon to copy its SVG.</p>
    <label class="suite-field-label" for="find">Find an icon</label><input class="suite-field" id="find" type="search" style="max-width:20rem" placeholder="calendar, person, Trash2">
    <p id="said" role="status">${small_.length} icons</p>
    <ul class="glyphs">${Object.entries(small).flatMap(([k, i]) => [[k, i.d, [...i.lucide, ...i.material].join(' ')], ...(i.filled ? [[`${k}-filled`, i.filled, '']] : [])]).map(([k, d, also]) => `<li data-find="${`${k} ${also}`.toLowerCase()}"><button type="button"><svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="${d}"/></svg><span>${k}</span></button></li>`).join('')}</ul></section>`;
const values = `<div class="scroll"><table class="suite-table" style="margin-top:1.5rem"><tr><th>Light and dark</th><th>Token</th><th>Light</th><th>Dark</th></tr>${table(light, dark)}</table></div>`;
const rules = `
  <section id="layout"><h2>Layout</h2>${markdown('Layout')}</section>
  <section id="roles"><h2>Roles and menus</h2>${markdown('Roles and menus')}</section>
  <section id="states"><h2>Every screen, working and not working</h2>${markdown('Every screen, working and not working')}</section>
  <section id="dos"><h2>Do and don't</h2>${markdown("Do's and Don'ts")}</section>`;
const style = `
  section { scroll-margin-top: 1rem; } nav { display: flex; flex-wrap: wrap; gap: .25rem 1rem; margin-top: 1rem; } nav a { color: var(--suite-ink); text-underline-offset: 3px; padding: .25rem 0; }
  main ul { list-style: none; margin: 1rem 0 0; padding: 0; } .rules { max-width: 70ch; } main ul.rules { list-style: disc; padding-left: 1.25rem; } .rules li { margin-bottom: .375rem; }
  code { font: .8125rem var(--suite-font-mono); overflow-wrap: anywhere; } .chip { display: inline-block; width: 1.75rem; height: 1.25rem; margin-right: .25rem; border: 1px solid var(--suite-line-strong); border-radius: 4px; vertical-align: middle; }
  .marks, .actions { display: grid; grid-template-columns: repeat(auto-fill, minmax(10rem, 1fr)); gap: 1.75rem 1.25rem; } .marks li, .actions li { display: grid; gap: .25rem; align-content: start; justify-items: start; } .marks span, .actions span { color: var(--suite-muted); font-size: .8125rem; } .pic { color: var(--c); margin-bottom: .25rem; }
  .dark .pic { color: color-mix(in srgb, var(--c), #fff 42%); } .logo img { height: 3rem; } .on-dark, .dark .on-light { display: none; } .dark .on-dark { display: inline; }
  .glyphs { display: grid; grid-template-columns: repeat(auto-fill, minmax(6.5rem, 1fr)); gap: .25rem; } .glyphs button { width: 100%; height: 100%; display: grid; justify-items: center; gap: .5rem; padding: .75rem .25rem; border: 0; border-radius: var(--suite-radius); background: none; color: var(--suite-ink); font: 400 .75rem/1.3 var(--suite-font); cursor: pointer; overflow-wrap: anywhere; } .glyphs button:hover { background: var(--suite-surface); } .glyphs button:focus-visible, nav a:focus-visible { outline: 2px solid var(--suite-accent); outline-offset: 2px; }
  @media print { @page { size: A4; margin: 12mm; } body { background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; } main { max-width: none; padding: 0; } #theme, nav, #find, [for=find] { display: none; } li, tr, .suite-card, .suite-dialog { break-inside: avoid; } h2 { break-after: avoid; } }`;
const script = `
  const find = document.getElementById('find'), said = document.getElementById('said'), items = [...document.querySelectorAll('.glyphs li')];
  find.addEventListener('input', () => { const q = find.value.trim().toLowerCase(); let shown = 0; for (const li of items) { li.hidden = !li.dataset.find.includes(q); shown += !li.hidden; } said.textContent = shown ? shown + (shown === 1 ? ' icon' : ' icons') : 'No icon matches "' + find.value + '". Try a simpler word.'; });
  document.querySelector('.glyphs').addEventListener('click', async (e) => { const b = e.target.closest('button'); if (!b) return; const svg = b.querySelector('svg').outerHTML.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ').replace(' aria-hidden="true"', ''); try { await navigator.clipboard.writeText(svg); said.textContent = 'Copied ' + b.innerText.trim(); } catch { said.textContent = 'Could not copy. The file is in icons/small.'; } });`;
const put = (from, to) => { if (!page.includes(from)) throw new Error(`index.html changed: cannot find ${from.slice(0, 50)}`); page = page.replace(from, () => to); };
put('<link rel="stylesheet" href="suite/suite.css">', `<style>${inlineCss}</style>`);
put('<link rel="stylesheet" href="react/BusyMark.module.css">', `<style>${busy}</style>`);
put('</style>\n</head>', `${style}\n</style>\n</head>`);
put('<p>Every shared piece on one page. The rules are in DESIGN.md.</p>', '<p>The font, colours, logos, icons, controls and rules shared by every Seemplify app.</p>');
put('</header>', `</header>\n  <nav aria-label="Sections">${[['logos', 'Logos'], ['colours-s', 'Colour'], ['type', 'Type'], ['action', 'Action icons'], ['icons', 'Small icons'], ['controls', 'Controls'], ['loading', 'Loading'], ['layout', 'Layout'], ['roles', 'Roles and menus'], ['states', 'Screen states'], ['dos', "Do and don't"]].map(([id, t]) => `<a href="#${id}">${t}</a>`).join('')}</nav>`);
put('<section><h2>Colour</h2>', '<section id="colours-s"><h2>Colour</h2>');
put('<div class="colours" id="colours"></div>', `<div class="colours" id="colours"></div>${values}`);
put('<section class="type">', '<section class="type" id="type">');
put('<section><h2>Buttons</h2>', `${extra.split('<section id="action">')[1] ? `<section id="action">${extra.split('<section id="action">')[1]}` : ''}\n  <section id="controls"><h2>Buttons</h2>`);
put('<section id="colours-s">', `${extra.split('<section id="action">')[0].trim()}\n  <section id="colours-s">`);
put('<section><h2>Loading</h2>', '<section id="loading"><h2>Loading</h2>');
put('</main>', `${rules}\n</main>`);
put('</script>\n</body>', `${script}\n</script>\n</body>`);
out(`${name}.html`, page);

out('START-HERE.md', `# Seemplify design system

Open **${name}.html** first. It shows everything on one page, works offline, and lets you search and copy any small icon. **${name}.pdf** is the same page for printing or sending.

| Folder | What is in it | Who it is for |
|---|---|---|
| \`logos/\` | The Seemplify logo and ${marks.length} product marks, as SVG and PNG, for light and dark backgrounds | Everyone |
| \`icons/action/\` | ${action.icons.length} action icons in the colour of each app | Designers |
| \`icons/small/\` | ${small_.length} small icons for menus, buttons and rows | Designers, developers |
| \`figma/\` | Three sheets to drag into Figma. Every drawing is its own named layer | Designers |
| \`tokens/\` | Colours, sizes and type as design tokens | Designers, developers |
| \`fonts/\` | Instrument Sans for the web, with licences | Developers |
| \`loader/\` | The moving loader as one SVG | Everyone |
| \`code/\` | The CSS, Tailwind preset and React components the apps use | Developers |
| \`RULES.md\` | The written rules | Everyone |

## In Figma

1. Install Instrument Sans from Google Fonts. The files in \`fonts/\` are for websites only.
2. Drag the files in \`figma/\` onto a page. Select the drawings and choose Create multiple components.
3. For colours, install the Tokens Studio plugin and import \`tokens/tokens.json\`. It has \`light\`, \`dark\` and \`shared\` sets.

## Names

A mark identifies a product. An action icon is a picture on a card that starts a task. A small icon goes in menus, buttons and rows. Do not swap them.

The small icons were drawn for Seemplify. Instrument Sans, and the ₦ sign taken from Inter, are open fonts under the SIL Open Font License.
`);

// Pictures and the PDF.
const { chromium } = createRequire(join(here, '../payroll/frontend/package.json'))('@playwright/test');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const p = await browser.newPage({ viewport: { width: 512, height: 512 } });
  for (const m of marks) for (const tone of ['', '-on-dark']) {
    await p.setContent(`<body style="margin:0;background:none">${readFileSync(join(top, `logos/marks/${m.id}${tone}.svg`), 'utf8').replace('<svg ', '<svg width="512" height="512" ')}`);
    await p.screenshot({ path: join(top, `logos/marks/${m.id}${tone}.png`), omitBackground: true });
  }
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(pathToFileURL(join(top, `${name}.html`)).href);
  await p.evaluate(() => document.fonts.ready);
  if (errors.length) throw new Error(errors.join('\n'));
  await p.pdf({ path: join(top, `${name}.pdf`), preferCSSPageSize: true, printBackground: true });
} finally { await browser.close(); }

// One zip.
const files = readdirSync(top, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort();
const parts = [], index = [];
let at = 0;
for (const file of files) {
  const raw = readFileSync(file), body = deflateRawSync(raw), path = Buffer.from(`${name}/${relative(top, file).replaceAll('\\', '/')}`);
  const head = Buffer.alloc(26);
  head.writeUInt16LE(20, 0); head.writeUInt16LE(0x800, 2); head.writeUInt16LE(8, 4); head.writeUInt16LE(0x5c21, 8); // 1 January 2026
  head.writeUInt32LE(crc32(raw), 10); head.writeUInt32LE(body.length, 14); head.writeUInt32LE(raw.length, 18); head.writeUInt16LE(path.length, 22);
  parts.push(Buffer.from('PK\x03\x04', 'latin1'), head, path, body);
  const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
  index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, tail.subarray(0, 14), path);
  at += 30 + path.length + body.length;
}
const central = Buffer.concat(index), end = Buffer.alloc(22);
end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(at, 16);
const zip = Buffer.concat([...parts, central, end]);
writeFileSync(join(here, 'export', `${name}.zip`), zip);
console.log(`${files.length} files, ${(zip.length / 1e6).toFixed(1)} MB: design-system/export/${name}.zip`);
