/* eslint-env browser, node */ // the functions handed to page.evaluate run in the browser
// After-deploy look at the live homepage poster and a few public pages. Read-only: nothing is posted.
// Requests to other hosts (ads, fonts) are blocked so the check sees only Drawesome itself.
// usage: node ops/checks/live-pages.mjs [BASE] [OUT_DIR]   (default https://drawesome.art, a temp folder)
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const BASE = (process.argv[2] || 'https://drawesome.art').replace(/\/$/, '');
const OUT = process.argv[3] || join(tmpdir(), 'drawesome-live-pages');
mkdirSync(OUT, { recursive: true });
const HOST = new URL(BASE).hostname;

let failed = 0;
const check = (ok, what, detail) => {
  if (!ok) failed += 1;
  console.log(ok ? 'PASS' : 'FAIL', what, detail === undefined ? '' : JSON.stringify(detail));
};

const browser = await chromium.launch();
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await ctx.route((url) => url.hostname !== HOST, (r) => r.abort());
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED|net::/.test(m.text())) errors.push(`console ${m.text()}`); });

const home = await page.goto(BASE + '/', { waitUntil: 'load' });
check(home && home.status() === 200, 'homepage answers 200', home && home.status());
await page.waitForTimeout(12000);
const poster = page.locator('.jam-poster').first();
const hasPoster = (await poster.count()) > 0;
check(hasPoster, 'the homepage poster is there');
if (hasPoster) {
  await poster.screenshot({ path: join(OUT, 'live-poster-12s.png') });
  console.log('INFO poster screenshot', join(OUT, 'live-poster-12s.png'));
}
const info = await page.evaluate(() => ({
  h1: document.querySelectorAll('h1').length,
  caption: document.querySelector('.jam-poster-caption p')?.textContent || null,
  bundle: [...document.scripts].map((s) => s.src).filter(Boolean).map((s) => s.split('/').pop()),
  hscroll: document.documentElement.scrollWidth > window.innerWidth,
}));
check(!info.hscroll, 'no sideways scroll at 390 px');
console.log('INFO h1 count', info.h1, 'bundle', JSON.stringify(info.bundle), 'caption', JSON.stringify(info.caption));

for (const path of ['/play/messy-bots', '/faq', '/advent', '/news']) {
  const res = await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  const text = (await page.locator('main').innerText().catch(() => '')) || (await page.evaluate(() => document.body.innerText));
  check(res && res.status() === 200 && text.trim().length > 40, `${path} loads with content`, { status: res && res.status(), chars: text.trim().length });
}

const sw = await (await fetch(BASE + '/sw.js')).text().catch(() => '');
console.log('INFO service worker cache', (sw.match(/happypaint-static-v\d+/) || ['(not found)'])[0]);
check(errors.length === 0, 'no page errors', errors.slice(0, 5));
await browser.close();
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
