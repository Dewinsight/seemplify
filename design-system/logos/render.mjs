// Turns the drawings into the PNG and ICO files that emails and old browsers need.
// Uses the Chrome already on this computer, through payroll's Playwright.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(join(here, '../../payroll/frontend/package.json'))('@playwright/test');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
const png = async (svg, width, height, pad = 0) => {
  await page.setViewportSize({ width, height });
  await page.setContent(`<style>*{margin:0}svg{display:block;box-sizing:border-box;width:100vw;height:100vh;padding:${pad}px}</style>${readFileSync(join(here, svg), 'utf8')}`);
  return page.screenshot({ omitBackground: true });
};
writeFileSync(join(here, 'brand/seemplifylogo.png'), await png('brand/seemplifylogo.svg', 1229, 512));
writeFileSync(join(here, 'brand/experience-mark.png'), await png('svg/experience.svg', 512, 512, 16));

const sizes = [16, 32, 48];
const images = [];
for (const size of sizes) images.push(await png('svg/seemplify.svg', size, size));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
images.forEach((image, i) => {
  const at = 6 + 16 * i;
  head[at] = sizes[i]; head[at + 1] = sizes[i];
  head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(image.length, at + 8); head.writeUInt32LE(offset, at + 12);
  offset += image.length;
});
writeFileSync(join(here, 'brand/favicon.ico'), Buffer.concat([head, ...images]));
await browser.close();
console.log('PNG and ICO files written to design-system/logos/brand');
