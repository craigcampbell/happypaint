// After-deploy check: the main public pages load at phone width without JavaScript errors.
// Read-only: it only opens pages. Ad network noise and 4xx resource lines are counted but ignored.
// usage: node ops/checks/live-errors.mjs [BASE]      (default https://drawesome.art)
import { chromium } from 'playwright';

const BASE = (process.argv[2] || 'https://drawesome.art').replace(/\/$/, '');
const paths = ['/', '/advent', '/events', '/news', '/faq', '/gallery', '/play/messy-bots', '/me', '/studio'];
const IGNORE = /adsbygoogle|googlesyndication|doubleclick|Failed to load resource: the server responded with a status of 4\d\d/;

const browser = await chromium.launch();
let bad = 0;
for (const path of paths) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  const res = await page.goto(BASE + path, { waitUntil: 'networkidle', timeout: 45000 }).catch((e) => ({ status: () => 'ERR ' + e.message }));
  await page.waitForTimeout(1500);
  const h1 = await page.locator('h1').first().textContent({ timeout: 3000 }).catch(() => '(no h1)');
  const real = errs.filter((e) => !IGNORE.test(e));
  const status = res ? res.status() : 'no response';
  if (real.length || status !== 200) bad += 1;
  const ignored = errs.length - real.length;
  console.log(`${status === 200 && !real.length ? 'PASS' : 'FAIL'} ${path} ${status} h1="${(h1 || '').trim().slice(0, 60)}" errors=${real.length}${ignored ? ` (ignored ${ignored} ad/4xx)` : ''}`);
  for (const line of real.slice(0, 4)) console.log(`     ${line}`);
  await ctx.close();
}
await browser.close();
console.log(bad ? `${bad} PAGES WITH PROBLEMS` : 'ALL PASS');
process.exit(bad ? 1 : 0);
