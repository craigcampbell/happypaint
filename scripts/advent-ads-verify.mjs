/* eslint-env node */
/* global document, window, localStorage, getComputedStyle, requestAnimationFrame, PopStateEvent, sessionStorage, MutationObserver */
// The site ad on the advent pages (docs/ADS_SETUP.md) in a real browser, never touching Google.
//
//   npm run build && TMPDIR=/tmp/<short> node scripts/advent-ads-verify.mjs [--shots DIR]
//
// Two builds: this checkout's dist/ (no AdSense ids: no ad, no ad request, no ad code fetched) and a
// scratch "ads build" with a made-up AdSense client and slot (ca-pub-1234567890123456 / 1234567890)
// and VITE_PB_URL = an in-process mock account service, so Jam Pass can be tested. Every server gets an
// OS-assigned port, a scratch DATA_DIR, NODE_ENV=test (one prod-mode server only answers the eligibility
// route), no Stripe, OpenRouter or PocketBase, advent placeholders and a test clock (Dec 7, 2026).
// In the browser every request off 127.0.0.1 is stopped; adsbygoogle.js is answered by a local stub that
// "fills" (or leaves unfilled) each <ins> after 400 ms and counts the requests. Country comes from the
// test-only x-test-country header (honoured only under NODE_ENV=test), or from cf-ipcountry.
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
if (!existsSync(join(ROOT, 'dist', 'index.html'))) { console.error('dist/ is missing: run npm run build first'); process.exit(2); }
const TMP = mkdtempSync(join(tmpdir(), 'ads-ui-'));
const SHOTS = resolve(arg('--shots') || join(TMP, 'shots'));
mkdirSync(SHOTS, { recursive: true });
const CLIENT = 'ca-pub-1234567890123456';
const SLOT = '1234567890';
const VIEWPORTS = [{ width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const TIME = '2026-12-07T15:00:00Z';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`PASS ${name}`); } else { failures.push(name); console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`); }
};
const info = (line) => console.log(`INFO ${line}`);
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// ---- Mock account service (JWT-shaped tokens whose payload carries the id) ---------------------
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
// Valid well past the browsers' fixed clock (TIME), or the app treats the stored sign-in as expired.
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.parse('2027-01-31T00:00:00Z') / 1000) })}.sig`;
const idOf = (token) => { try { return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id; } catch { return null; } };
const sessionRecord = (id) => JSON.stringify({ token: jwt(id), record: { id, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${id}`, email: `${id}@example.test` } });
const pocketbase = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh') {
    const id = idOf(req.headers.authorization);
    if (id) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ token: req.headers.authorization, record: { id, name: `Tester ${id}`, email: `${id}@example.test`, verified: true } }));
    return res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
  }
  if (req.url.startsWith('/api/collections/users/auth-methods')) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ oauth2: { providers: [] } }));
  if (req.method === 'GET' && req.url.startsWith('/api/collections/')) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ page: 1, perPage: 30, totalItems: 0, totalPages: 0, items: [] }));
  return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
});
await new Promise((r) => pocketbase.listen(0, '127.0.0.1', r));
const PB = `http://127.0.0.1:${pocketbase.address().port}`;

// ---- The ads build ---------------------------------------------------------------------------
async function adsRuntime() {
  const runtime = join(TMP, 'ads');
  const envDir = join(TMP, 'ads-env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${PB}\nVITE_ADSENSE_CLIENT=${CLIENT}\nVITE_ADSENSE_SLOT_SITE=${SLOT}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  console.log('building the ads runtime ...');
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'), logLevel: 'error',
    plugins: [react()], define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] }, build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}

const servers = new Set();
async function startServer(cwd, env = {}) {
  const port = await freePort();
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const clockFile = join(dataDir, 'advent-clock.txt');
  writeFileSync(clockFile, TIME);
  // Two Jam Pass holders' worth of billing state: 'pass1' holds one, 'free1' does not.
  writeFileSync(join(dataDir, '.billing.json'), JSON.stringify({ version: 2, records: {
    pass1: { profileId: 'pass1', status: 'active', priceId: 'price_test_monthly', quantity: 1, familyProductValid: true, paidThrough: Math.floor(Date.now() / 1000) + 86400 },
  } }));
  const child = spawn(process.execPath, ['server.js'], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir,
      ADMIN_KEY: 'ads-ui-admin-key-0123456789', AUTO_CLOSE: 'off', PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', ADVENT_AI_ENABLED: '',
      ADVENT_PLACEHOLDERS: 'on', ADVENT_CLOCK_FILE: clockFile, ADVENT_TICK_MS: '500', GAM_ADS_TXT_PUBLISHER_ID: '', ...env },
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 300 && !up; i += 1) {
    try { up = (await fetch(`${base}/healthz`)).ok; } catch { /* starting */ }
    if (!up) await sleep(80);
  }
  if (!up) { child.kill('SIGTERM'); throw new Error(`server did not start:\n${out.slice(-2000)}`); }
  const server = {
    base, out: () => out,
    stop: async () => {
      servers.delete(server);
      if (child.exitCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await Promise.race([exited, sleep(8000)]);
    },
  };
  servers.add(server);
  return server;
}

// The first released day page that is ready (placeholders are painted on the server's tick).
async function readyDay(base) {
  for (let i = 0; i < 100; i += 1) {
    const doc = await fetch(`${base}/api/advent`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    const day = doc?.days?.find((d) => d.released && d.status === 'ready' && d.day >= 3);
    if (day) return day.day;
    await sleep(300);
  }
  throw new Error('no ready advent day');
}

// ---- The adsbygoogle stub (a local answer; nothing reaches Google) ------------------------------
const STUB = `(() => {
  const mode = window.__adStub || 'filled';
  const queued = Array.isArray(window.adsbygoogle) ? window.adsbygoogle : [];
  window.__adPushes = 0;
  window.__adUnits = [];
  const request = () => {
    window.__adPushes += 1;
    const ins = [...document.querySelectorAll('ins.adsbygoogle')].find((n) => !n.dataset.adsbygoogleStatus);
    if (!ins) return;
    ins.dataset.adsbygoogleStatus = 'done';
    window.__adUnits.push({ client: ins.dataset.adClient, slot: ins.dataset.adSlot, age: ins.getAttribute('data-tag-for-age-treatment'),
      format: ins.getAttribute('data-ad-format'), npa: window.adsbygoogle.requestNonPersonalizedAds });
    setTimeout(() => {
      if (mode === 'unfilled') { ins.setAttribute('data-ad-status', 'unfilled'); return; }
      const w = ins.offsetWidth; const h = ins.offsetHeight;
      const box = document.createElement('div');
      box.className = 'fake-ad';
      box.style.cssText = 'width:' + w + 'px;height:' + h + 'px;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:4px;'
        + 'background:repeating-linear-gradient(135deg,#2f6db5 0 14px,#3a7bc4 14px 28px);color:#fff;font:700 15px/1.2 system-ui,sans-serif;';
      box.innerHTML = '<span>TEST AD (local stub)</span><span style="font-weight:500;font-size:13px">' + w + ' x ' + h + '</span>';
      ins.appendChild(box);
      ins.setAttribute('data-ad-status', 'filled');
    }, 400);
  };
  const api = { push: request, loaded: true };
  api.requestNonPersonalizedAds = queued.requestNonPersonalizedAds;
  window.adsbygoogle = api;
  for (let i = 0; i < queued.length; i += 1) request();
})();`;

const browser = await chromium.launch();
async function open(base, { viewport = VIEWPORTS[0], country = 'US', header = 'x-test-country', session = null, stub = 'filled', blockScript = false, reducedMotion = 'reduce', initDialog = false, eligibilityDelay = 0, appWindow = false } = {}) {
  const mobile = viewport.width < 500;
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId: 'America/New_York', reducedMotion, isMobile: mobile, hasTouch: mobile });
  await ctx.clock.setFixedTime(new Date(TIME));
  if (country) await ctx.setExtraHTTPHeaders({ [header]: country });
  await ctx.addInitScript(({ stubMode, rec, dialog, app }) => {
    window.__adStub = stubMode;
    if (app) {
      // An installed app window (display-mode standalone), which Playwright cannot emulate directly.
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query) => (/display-mode: *(standalone|fullscreen)/.test(query)
        ? { matches: true, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }
        : real(query));
    }
    localStorage.setItem('happypaint:welcomed:v1', '1');
    if (rec) localStorage.setItem('pocketbase_auth', rec);
    window.__shifts = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.hadRecentInput) continue;
          window.__shifts.push({ value: e.value, ad: e.sources.some((s) => s.node && (s.node.closest?.('.advent-ad') || s.node.parentElement?.closest?.('.advent-ad'))) });
        }
      }).observe({ type: 'layout-shift', buffered: true });
    } catch { /* unsupported */ }
    if (dialog) {
      document.addEventListener('DOMContentLoaded', () => {
        const d = document.createElement('div');
        d.id = 'fake-welcome';
        d.setAttribute('role', 'dialog');
        d.setAttribute('aria-modal', 'true');
        d.textContent = 'Welcome!';
        document.body.appendChild(d);
      });
    }
  }, { stubMode: stub, rec: session ? sessionRecord(session) : null, dialog: initDialog, app: appWindow });
  const offsite = [];
  const google = [];
  await ctx.route((url) => url.hostname !== '127.0.0.1', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'pagead2.googlesyndication.com' && url.pathname === '/pagead/js/adsbygoogle.js') {
      google.push(url.href);
      if (blockScript) return route.abort('blockedbyclient');
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: STUB });
    }
    offsite.push(url.href);
    return route.abort('blockedbyclient');
  });
  if (eligibilityDelay) {
    await ctx.route('**/api/ads/eligibility', async (route) => { await sleep(eligibilityDelay); await route.continue().catch(() => {}); });
  }
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(r.url()));
  return { ctx, page, errors, requests, offsite, google };
}

const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const adCount = (page) => page.locator('.advent-ad').count();
async function waitFilled(page, timeout = 8000) {
  return page.waitForSelector('.advent-ad[data-ad-state="filled"]', { timeout }).then(() => true, () => false);
}
// Scroll the ad's row into the middle of the screen, then let the step-aside run.
async function centerAd(page) {
  await page.evaluate(() => document.querySelector('.advent-ad')?.scrollIntoView({ block: 'center' }));
  await frame(page);
}
// Smallest distance (px) from the ad row to any of `selectors`, at the current scroll.
function nearest(selectors) {
  const ad = document.querySelector('.advent-ad')?.getBoundingClientRect();
  if (!ad) return { min: -1, what: 'no ad' };
  let min = Infinity;
  let what = '';
  for (const el of document.querySelectorAll(selectors)) {
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) continue;
    const dx = Math.max(0, r.left - ad.right, ad.left - r.right);
    const dy = Math.max(0, r.top - ad.bottom, ad.top - r.bottom);
    const d = Math.hypot(dx, dy);
    if (d < min) { min = d; what = (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 40); }
  }
  return { min: Math.round(min * 10) / 10, what };
}
// Smallest distance (px) from the ad's column (the label and the 300 x 250 unit) to any link, button or field
// that can be hit right now (visible, outside the ad), at the current scroll. Fixed corner buttons included.
function nearestHittable() {
  const box = document.querySelector('.advent-ad-box')?.getBoundingClientRect();
  if (!box) return { min: -1, what: 'no ad' };
  const ad = { left: box.left, right: box.right, top: box.top - 24, bottom: box.bottom };
  let min = Infinity;
  let what = '';
  for (const el of document.querySelectorAll('a[href], button, input, select, textarea, summary, [role="button"]')) {
    if (el.closest('.advent-ad')) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility !== 'visible') continue;
    const dx = Math.max(0, r.left - ad.right, ad.left - r.right);
    const dy = Math.max(0, r.top - ad.bottom, ad.top - r.bottom);
    const d = Math.hypot(dx, dy);
    if (d < min) { min = d; what = (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 40); }
  }
  return { min: Math.round(min * 10) / 10, what };
}
async function worstHittable(page) {
  let worst = { min: Infinity, what: '' };
  for (const where of ['top', 'ad', 'bottom']) {
    await page.evaluate((w) => {
      if (w === 'top') window.scrollTo(0, 0);
      else if (w === 'bottom') window.scrollTo(0, document.body.scrollHeight);
      else document.querySelector('.advent-ad').scrollIntoView({ block: 'center' });
    }, where);
    await frame(page);
    const near = await page.evaluate(nearestHittable);
    if (near.min < worst.min) worst = { ...near, at: where };
  }
  return worst;
}
const geometry = (page) => page.evaluate(() => {
  const ad = document.querySelector('.advent-ad');
  const box = document.querySelector('.advent-ad-box')?.getBoundingClientRect();
  const footer = document.querySelector('footer');
  return {
    adTop: ad ? Math.round(ad.getBoundingClientRect().top + window.scrollY) : null,
    adHeight: ad ? Math.round(ad.getBoundingClientRect().height) : null,
    box: box ? [Math.round(box.width), Math.round(box.height)] : null,
    footerTop: footer ? Math.round(footer.getBoundingClientRect().top + window.scrollY) : null,
  };
});

// Layout shift: nothing inside the ad ever shifts, and the page with the ad shifts no more than the same
// page in the build without AdSense ids (the day page's own "Unwrapping..." to ready step is counted in both).
let plainBase = '';
async function clsAgainstPlain(page, label, path, viewport) {
  const shifts = await page.evaluate(() => window.__shifts);
  const total = shifts.reduce((sum, x) => sum + x.value, 0);
  const inAd = shifts.filter((x) => x.ad).reduce((sum, x) => sum + x.value, 0);
  const { ctx, page: other } = await open(plainBase, { viewport });
  await other.goto(`${plainBase}${path}`, { waitUntil: 'load' });
  await other.waitForSelector(path === '/advent' ? '.advent-doors' : '.advent-day.is-ready', { timeout: 8000 });
  await other.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(1200);
  const base = await other.evaluate(() => window.__shifts.reduce((sum, x) => sum + x.value, 0));
  await ctx.close();
  check(`${label}: no layout shift from the ad (inside it ${inAd.toFixed(4)}; page ${total.toFixed(4)} vs ${base.toFixed(4)} without ads)`, inAd === 0 && total <= base + 0.005);
}

try {
  const runtime = await adsRuntime();
  const ads = await startServer(runtime, { PB_URL: PB });
  const plain = await startServer(ROOT);
  plainBase = plain.base;
  const day = await readyDay(ads.base);
  await readyDay(plain.base);
  info(`ready day page used: /advent/${day}`);

  // ---- 1. The eligibility route ------------------------------------------------------------------
  {
    const ask = async (base, headers = {}) => {
      const res = await fetch(`${base}/api/ads/eligibility`, { headers });
      return { cache: res.headers.get('cache-control'), ...(await res.json()) };
    };
    const us = await ask(ads.base, { 'x-test-country': 'US' });
    check('1: US visitor: ads allowed', us.ads === true && us.reason === 'ok', JSON.stringify(us));
    check('1: the answer is never cached (private, no-store)', us.cache === 'private, no-store', us.cache);
    for (const cc of ['GB', 'DE', 'CH', 'FR', 'NO', 'IE', 'RE', 'JE']) {
      const r = await ask(ads.base, { 'x-test-country': cc });
      check(`1: ${cc}: no ads (region)`, r.ads === false && r.reason === 'region', JSON.stringify(r));
    }
    const unknown = await ask(ads.base);
    check('1: unknown country: no ads', unknown.ads === false && unknown.reason === 'unknown_region', JSON.stringify(unknown));
    const tor = await ask(ads.base, { 'cf-ipcountry': 'T1' });
    check('1: Tor (T1): no ads', tor.ads === false && tor.reason === 'unknown_region', JSON.stringify(tor));
    const cf = await ask(ads.base, { 'cf-ipcountry': 'US' });
    check('1: cf-ipcountry US (the production path): ads allowed', cf.ads === true, JSON.stringify(cf));
    const pass = await ask(ads.base, { 'x-test-country': 'US', Authorization: `Bearer ${jwt('pass1')}` });
    check('1: Jam Pass holder: no ads', pass.ads === false && pass.reason === 'jam_pass', JSON.stringify(pass));
    const free = await ask(ads.base, { 'x-test-country': 'US', Authorization: `Bearer ${jwt('free1')}` });
    check('1: signed-in free account: ads allowed', free.ads === true, JSON.stringify(free));
    const bad = await ask(ads.base, { 'x-test-country': 'US', Authorization: 'Bearer not-a-token' });
    check('1: a token that fails to verify: no ads', bad.ads === false && bad.reason === 'unverified', JSON.stringify(bad));
    const passDe = await ask(ads.base, { 'x-test-country': 'DE', Authorization: `Bearer ${jwt('free1')}` });
    check('1: region wins over a free account', passDe.ads === false && passDe.reason === 'region', JSON.stringify(passDe));
    // Not under NODE_ENV=test: the spoof header is ignored, only Cloudflare's header counts.
    const prod = await startServer(runtime, { NODE_ENV: '', PB_URL: PB });
    const spoof = await ask(prod.base, { 'x-test-country': 'US' });
    check('1: production mode ignores x-test-country', spoof.ads === false && spoof.reason === 'unknown_region', JSON.stringify(spoof));
    const real = await ask(prod.base, { 'cf-ipcountry': 'US', 'x-test-country': 'DE' });
    check('1: production mode reads cf-ipcountry', real.ads === true, JSON.stringify(real));
    await prod.stop();
  }

  // ---- 2. No AdSense ids in the build: nothing at all -----------------------------------------------
  for (const path of ['/advent', `/advent/${day}`]) {
    const { ctx, page, errors, requests, google } = await open(plain.base, { country: 'US' });
    await page.goto(`${plain.base}${path}`, { waitUntil: 'networkidle' });
    if (path !== '/advent') await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(800);
    const fetched = requests.filter((u) => /\/api\/ads\/|adventAds-|\/assets\/ads-|AdventAdUnit/.test(u));
    check(`2: unset build ${path}: no ad box`, (await adCount(page)) === 0);
    check(`2: unset build ${path}: no eligibility question, no ad code fetched`, fetched.length === 0, fetched.join(', '));
    check(`2: unset build ${path}: no AdSense script requested`, google.length === 0, google.join(', '));
    check(`2: unset build ${path}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const html = readFileSync(join(ROOT, 'dist', 'index.html'), 'utf8');
    const entry = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => readFileSync(join(ROOT, 'dist', m[1]), 'utf8')).join('\n');
    check('2: the homepage entry holds no ad code', !/googlesyndication|adsbygoogle|data-tag-for-age-treatment/.test(entry));
    const assets = readdirSync(join(ROOT, 'dist', 'assets'));
    const adventChunk = assets.find((f) => /^AdventPage-.*\.js$/.test(f));
    check('2: the advent chunk itself holds no ad code', adventChunk && !/googlesyndication|adsbygoogle/.test(readFileSync(join(ROOT, 'dist', 'assets', adventChunk), 'utf8')));
  }

  // ---- 3. Placement, label, no layout shift, one request per page view (US, signed out) ----------------
  for (const viewport of VIEWPORTS) {
    const tag = `${viewport.width}px`;
    // Grid.
    {
      const { ctx, page, errors, google, offsite } = await open(ads.base, { viewport });
      await page.goto(`${ads.base}/advent`, { waitUntil: 'load' });
      await page.waitForSelector('.advent-ad', { timeout: 8000 });
      const lazy = await page.evaluate(() => ({ ins: document.querySelectorAll('ins.adsbygoogle').length, pushes: window.__adPushes ?? null }));
      // Asked only within 600 px of the screen: on a tall tablet screen the grid's ad is already that near.
      const far = await page.evaluate(() => document.querySelector('.advent-ad').getBoundingClientRect().top - window.innerHeight > 650);
      if (far) check(`3 grid ${tag}: the box is reserved, but nothing is asked of Google before it nears the screen`, lazy.ins === 0 && lazy.pushes === null && google.length === 0, JSON.stringify(lazy));
      else info(`3 grid ${tag}: the ad is within 600 px of the first screen, so it is asked for at once (${JSON.stringify(lazy)})`);
      const pending = await geometry(page);
      const order = await page.evaluate(() => {
        const ad = document.querySelector('.advent-ad');
        const doors = document.querySelector('.advent-doors');
        return { inside: Boolean(ad.closest('.advent-doors, .advent-wall')), after: Boolean(doors.compareDocumentPosition(ad) & 4) };
      });
      check(`3 grid ${tag}: the ad sits below the door grid, never between doors`, order.after && !order.inside, JSON.stringify(order));
      await centerAd(page);
      const filled = await waitFilled(page);
      check(`3 grid ${tag}: the unit fills`, filled);
      await frame(page);
      const after = await geometry(page);
      check(`3 grid ${tag}: the unit is 300 x 250`, JSON.stringify(after.box) === '[300,250]', JSON.stringify(after.box));
      check(`3 grid ${tag}: reserved at its final size: nothing moved when it filled`, pending.adHeight === after.adHeight && pending.footerTop === after.footerTop && pending.adTop === after.adTop,
        JSON.stringify({ pending, after }));
      await clsAgainstPlain(page, `3 grid ${tag}`, '/advent', viewport);
      const label = await page.evaluate(() => {
        const l = document.querySelector('.advent-ad-label');
        return { text: l?.textContent, visible: l && getComputedStyle(l).visibility === 'visible', aria: document.querySelector('.advent-ad')?.getAttribute('aria-label') };
      });
      check(`3 grid ${tag}: labelled "Advertisements"`, label.text === 'Advertisements' && label.visible && label.aria === 'Advertisements', JSON.stringify(label));
      const unit = await page.evaluate(() => window.__adUnits);
      check(`3 grid ${tag}: tagged for age treatment, non-personalized, this client and slot, CSS-sized`,
        unit.length === 1 && unit[0].age === '1' && unit[0].npa === 1 && unit[0].client === 'ca-pub-1234567890123456' && unit[0].slot === '1234567890' && unit[0].format === null, JSON.stringify(unit));
      const near = await page.evaluate(nearest, 'main .adv-door, main button, main a[href]:not(.advent-ad a)');
      check(`3 grid ${tag}: >= 150 px from every door, button and link in the page`, near.min >= 150, JSON.stringify(near));
      const hit = await worstHittable(page);
      check(`3 grid ${tag}: >= 64 px from anything that can be tapped, at any scroll (nav, footer, corner buttons)`, hit.min >= 64, JSON.stringify(hit));
      const nav = await page.evaluate(() => getComputedStyle(document.querySelector('.site-nav')).position);
      check(`3 grid ${tag}: the site nav does not stick while the ad is on the page`, nav !== 'sticky' && nav !== 'fixed', nav);
      // Rerenders, a "reconnect" and a resize must not ask again.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator('.adv-door.is-locked').first().click({ force: true }); // aria-disabled: Playwright would wait
      await page.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
      await page.setViewportSize({ width: viewport.width === 1280 ? 700 : 1100, height: viewport.height });
      await sleep(400);
      await page.setViewportSize(viewport);
      await centerAd(page);
      await sleep(1200);
      const pushes = await page.evaluate(() => window.__adPushes);
      check(`3 grid ${tag}: one ad request for the page view (not on rerender, reconnect or resize)`, pushes === 1 && google.length === 1, `pushes ${pushes}, script loads ${google.length}`);
      check(`3 grid ${tag}: nothing else left 127.0.0.1`, offsite.length === 0, offsite.slice(0, 5).join(', '));
      check(`3 grid ${tag}: no page errors`, errors.length === 0, errors.join(' | '));
      if (viewport.width !== 768) {
        await centerAd(page);
        await page.screenshot({ path: join(SHOTS, `grid-${viewport.width}-ad.png`) });
        if (viewport.width === 1280) await page.screenshot({ path: join(SHOTS, `grid-${viewport.width}-full.png`), fullPage: true });
      }
      // A new page view (the day page, in the app) asks once more, for its own unit.
      await page.evaluate((d) => { window.history.pushState({}, '', `/advent/${d}`); window.dispatchEvent(new PopStateEvent('popstate')); }, day);
      await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
      await centerAd(page);
      await waitFilled(page);
      const second = await page.evaluate(() => ({ pushes: window.__adPushes, units: document.querySelectorAll('ins.adsbygoogle').length }));
      check(`3 grid ${tag}: moving to a day page is a new page view with exactly one more request`, second.pushes === 2 && second.units === 1, JSON.stringify(second));
      await ctx.close();
    }
    // Day page.
    {
      const { ctx, page, errors, google } = await open(ads.base, { viewport });
      await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
      await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
      const pending = await geometry(page);
      check(`3 day ${tag}: the ad box is there with the page (no later insertion)`, pending.adHeight > 0, JSON.stringify(pending));
      const order = await page.evaluate(() => {
        const ad = document.querySelector('.advent-ad');
        const steps = document.querySelector('.advent-steps');
        return { below: steps.getBoundingClientRect().bottom <= ad.getBoundingClientRect().top, inPanel: Boolean(ad.closest('.advent-day-panel, .advent-day')) };
      });
      check(`3 day ${tag}: below the previous/next links, outside the (sticky) panel`, order.below && !order.inPanel, JSON.stringify(order));
      await centerAd(page);
      check(`3 day ${tag}: the unit fills`, await waitFilled(page));
      await frame(page);
      const after = await geometry(page);
      check(`3 day ${tag}: nothing moved when it filled`, pending.adHeight === after.adHeight && pending.footerTop === after.footerTop && pending.adTop === after.adTop, JSON.stringify({ pending, after }));
      await clsAgainstPlain(page, `3 day ${tag}`, `/advent/${day}`, viewport);
      const label = await page.locator('.advent-ad-label').textContent();
      check(`3 day ${tag}: labelled "Advertisements"`, label === 'Advertisements', label);
      // Closest approach to Print, Download and Color it, at the top, with the ad in view and at the very
      // bottom (the panel is sticky from 900 px), with "Color it" closed and open.
      const targets = '.advent-secondary button, .advent-secondary a, .advent-primary, .advent-choice';
      let worst = { min: Infinity, what: '' };
      for (const openChoices of [false, true]) {
        if (openChoices) await page.locator('.advent-primary').click();
        for (const where of ['top', 'ad', 'bottom']) {
          await page.evaluate((w) => {
            if (w === 'top') window.scrollTo(0, 0);
            else if (w === 'bottom') window.scrollTo(0, document.body.scrollHeight);
            else document.querySelector('.advent-ad').scrollIntoView({ block: 'center' });
          }, where);
          await frame(page);
          const near = await page.evaluate(nearest, targets);
          if (near.min < worst.min) worst = { ...near, at: `${where}${openChoices ? ', choices open' : ''}` };
        }
      }
      check(`3 day ${tag}: >= 150 px from Print, Download and Color it (and its choices) at every scroll`, worst.min >= 150, JSON.stringify(worst));
      await page.locator('.advent-primary').click(); // choices closed again
      const hit = await worstHittable(page);
      check(`3 day ${tag}: >= 64 px from anything that can be tapped, at any scroll`, hit.min >= 64, JSON.stringify(hit));
      const pushes = await page.evaluate(() => window.__adPushes);
      check(`3 day ${tag}: one ad request for the page view`, pushes === 1 && google.length === 1, `pushes ${pushes}`);
      check(`3 day ${tag}: no page errors`, errors.length === 0, errors.join(' | '));
      if (viewport.width !== 768) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await centerAd(page);
        await page.screenshot({ path: join(SHOTS, `day-${viewport.width}-ad.png`) });
        if (viewport.width === 1280) await page.screenshot({ path: join(SHOTS, `day-${viewport.width}-full.png`), fullPage: true });
      }
      // Print: never on paper.
      await page.emulateMedia({ media: 'print' });
      const printed = await page.evaluate(() => getComputedStyle(document.querySelector('.advent-ad')).display);
      check(`3 day ${tag}: no ad in print`, printed === 'none', printed);
      await page.emulateMedia({ media: 'screen' });
      await ctx.close();
    }
  }
  {
    const { ctx, page } = await open(ads.base, { viewport: VIEWPORTS[0] });
    await page.goto(`${ads.base}/advent`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-ad');
    await centerAd(page);
    await waitFilled(page);
    await page.emulateMedia({ media: 'print' });
    const printed = await page.evaluate(() => getComputedStyle(document.querySelector('.advent-ad')).display);
    check('3 grid: no ad in print', printed === 'none', printed);
    await ctx.close();
  }

  // ---- 4. Nothing covers the ad, and it is never hidden: covered means removed for the page view ----------
  {
    // A dialog over the page from the first paint (as a first-visit welcome would be): no request until it goes.
    const { ctx, page, google } = await open(ads.base, { viewport: VIEWPORTS[0], initDialog: true });
    await page.goto(`${ads.base}/advent`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-ad', { state: 'attached' });
    await centerAd(page);
    await sleep(1500);
    const during = await page.evaluate(() => document.querySelectorAll('ins.adsbygoogle').length);
    check('4: while a dialog covers the page, no ad is asked for', during === 0 && google.length === 0, `units ${during}, script ${google.length}`);
    await page.evaluate(() => document.getElementById('fake-welcome').remove());
    const filled = await waitFilled(page);
    const pushes1 = await page.evaluate(() => window.__adPushes);
    check('4: once the dialog is gone, one request and the ad shows', filled && pushes1 === 1, `pushes ${pushes1}`);
    // The menu sheet (the nav is at the top of the page, far from the ad) leaves an off-screen ad alone.
    await page.evaluate(() => window.scrollTo(0, 0));
    await frame(page);
    await page.locator('.site-nav-toggle').click();
    await frame(page);
    const withMenu = await adCount(page);
    await page.locator('.site-nav-toggle').click();
    check('4: opening the menu sheet with the ad off screen leaves it alone', withMenu === 1, `boxes ${withMenu}`);
    // A dialog opening over the ad: the unit is removed for this page view, and never asked for again.
    await centerAd(page);
    await page.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'late-dialog';
      d.setAttribute('role', 'dialog');
      d.setAttribute('aria-modal', 'true');
      d.style.cssText = 'position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.4)';
      document.body.appendChild(d);
    });
    await frame(page);
    const over = await page.evaluate(() => ({ boxes: document.querySelectorAll('.advent-ad').length, units: document.querySelectorAll('ins.adsbygoogle').length }));
    await page.evaluate(() => document.getElementById('late-dialog').remove());
    await sleep(800);
    const after = await page.evaluate(() => ({ boxes: document.querySelectorAll('.advent-ad').length, pushes: window.__adPushes }));
    check('4: a dialog over the ad removes it (not hidden) for this page view, no new request', over.boxes === 0 && over.units === 0 && after.boxes === 0 && after.pushes === 1, JSON.stringify({ over, after }));
    await ctx.close();
  }
  {
    // Doodling anywhere on the page removes the ad (adsready R14); the tray stays usable.
    const { ctx, page } = await open(ads.base, { viewport: VIEWPORTS[0] });
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready');
    await centerAd(page);
    await waitFilled(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await frame(page);
    await page.locator('.ink-switch').click();
    await frame(page);
    const doodle = await page.evaluate(() => ({ boxes: document.querySelectorAll('.advent-ad').length, tray: getComputedStyle(document.querySelector('.page-ink-tray')).visibility }));
    await page.locator('.ink-switch').click();
    await sleep(600);
    const pushes = await page.evaluate(() => window.__adPushes);
    const boxes = await adCount(page);
    check('4: doodling removes the ad for this page view, the tray stays usable, no new request', doodle.boxes === 0 && doodle.tray === 'visible' && pushes === 1 && boxes === 0, JSON.stringify({ ...doodle, pushes, boxes }));
    await ctx.close();
  }
  // The corner buttons (snow pause, doodle tray) step aside while the ad passes near them.
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[1]]) {
    const { ctx, page } = await open(ads.base, { viewport, reducedMotion: 'no-preference' });
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready');
    await page.waitForSelector('.season-snow-toggle', { timeout: 12000 }).catch(() => null);
    await centerAd(page);
    await waitFilled(page);
    const top = await page.evaluate(() => document.querySelector('.advent-ad-box').getBoundingClientRect().top + window.scrollY);
    const overlaps = [];
    let hiddenSeen = 0;
    const hasSnow = await page.locator('.season-snow-toggle').count();
    for (let y = Math.max(0, top - viewport.height - 40); y <= top + 320; y += 12) {
      await page.evaluate((v) => window.scrollTo(0, v), y);
      // The step-aside runs on the frame after the scroll event (as for any scroll handler): let it.
      await frame(page);
      await frame(page);
      const seen = await page.evaluate(() => {
        const box = document.querySelector('.advent-ad-box').getBoundingClientRect();
        return ['.season-snow-toggle', '.page-ink-tray'].map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const visible = getComputedStyle(el).visibility === 'visible';
          const dx = Math.max(0, r.left - box.right, box.left - r.right);
          const dy = Math.max(0, r.top - box.bottom, (box.top - 24) - r.bottom);
          return { sel, visible, hit: Math.hypot(dx, dy) < 64 };
        }).filter(Boolean);
      });
      for (const s of seen) {
        if (s.visible && s.hit) overlaps.push(`${s.sel}@${y}`);
        if (!s.visible) hiddenSeen += 1;
      }
    }
    check(`4 ${viewport.width}px: no visible corner button ever comes within 64 px of the ad (snow button present: ${hasSnow > 0})`, overlaps.length === 0 && (viewport.width > 400 || hiddenSeen > 0), `${overlaps.slice(0, 6).join(', ')} stepped aside ${hiddenSeen} times`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await frame(page);
    const back = await page.evaluate(() => ({ attr: document.documentElement.dataset.adUnder || '', tray: getComputedStyle(document.querySelector('.page-ink-tray')).visibility }));
    check(`4 ${viewport.width}px: away from the ad the buttons are back`, back.attr === '' && back.tray === 'visible', JSON.stringify(back));
    if (viewport.width === 375) {
      // The moment the ad passes the corners, for the record.
      await page.evaluate((v) => window.scrollTo(0, v), Math.round(top - viewport.height + 120));
      await frame(page);
      await page.screenshot({ path: join(SHOTS, 'day-375-corner-buttons-step-aside.png') });
    }
    await ctx.close();
  }

  // ---- 5. Who never sees it ---------------------------------------------------------------------
  const noAd = async (label, opts, paths = ['/advent', `/advent/${day}`], settle = 1600) => {
    for (const path of paths) {
      const { ctx, page, google, errors } = await open(ads.base, opts);
      await page.goto(`${ads.base}${path}`, { waitUntil: 'load' });
      if (path === '/advent') await page.waitForSelector('.advent-doors');
      else await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await sleep(settle);
      check(`5 ${label} ${path}: no ad box, no AdSense script`, (await adCount(page)) === 0 && google.length === 0, `boxes ${await adCount(page)}, script ${google.length}`);
      check(`5 ${label} ${path}: no page errors`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
  };
  // For the record: a visitor who gets no ad in a build with ads (the space held while unwrapping goes).
  for (const viewport of [VIEWPORTS[1], VIEWPORTS[2]]) {
    const { ctx, page } = await open(ads.base, { viewport, country: 'GB' });
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(1200);
    const cls = await page.evaluate(() => window.__shifts.reduce((sum, x) => sum + x.value, 0));
    info(`5 GB day page ${viewport.width}px: layout shift ${cls.toFixed(4)} (no ad shown)`);
    await ctx.close();
  }
  {
    // A "no" heard on the grid: the day page opened from it holds no empty space while it unwraps.
    const { ctx, page } = await open(ads.base, { viewport: VIEWPORTS[2], country: 'GB' });
    await page.goto(`${ads.base}/advent`, { waitUntil: 'networkidle' });
    await sleep(1600);
    await page.evaluate(() => {
      window.__held = 0;
      new MutationObserver(() => { if (document.querySelector('.advent-ad-reserve')) window.__held += 1; }).observe(document.body, { subtree: true, childList: true });
    });
    await page.evaluate((d) => { window.history.pushState({}, '', `/advent/${d}`); window.dispatchEvent(new PopStateEvent('popstate')); }, day);
    await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    await sleep(600);
    const held = await page.evaluate(() => window.__held);
    check('5 GB: a day page opened from the grid holds no ad space (the tab already heard no)', held === 0, `held ${held}`);
    await ctx.close();
  }
  await noAd('Jam Pass holder', { session: 'pass1' });
  for (const cc of ['GB', 'DE', 'CH']) await noAd(cc, { country: cc });
  await noAd('unknown country', { country: null });
  // The real answer ("yes") arrives after 3 s; the page settled on "no" at about 1.2 s and keeps it.
  await noAd('eligibility answer later than 1.5 s', { eligibilityDelay: 3000 }, [`/advent/${day}`], 4000);
  {
    // Positive controls: a signed-in free account, and the real Cloudflare header.
    for (const [label, opts] of [['signed-in free account', { session: 'free1' }], ['cf-ipcountry US', { header: 'cf-ipcountry', country: 'US' }]]) {
      const { ctx, page } = await open(ads.base, opts);
      await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
      await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
      await centerAd(page);
      check(`5 ${label}: the ad shows`, await waitFilled(page));
      await ctx.close();
    }
  }
  {
    // A day page waits for the answer, but not long: the page is up within about 1.5 s of its data.
    const { ctx, page } = await open(ads.base, { eligibilityDelay: 3000 });
    const started = Date.now();
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    const took = Date.now() - started;
    check('5: a slow answer holds the day page at most about 1.5 s', took < 3000, `${took} ms`);
    await ctx.close();
  }

  // ---- 6. Google has no ad, or the script is blocked: the box goes away ---------------------------------
  for (const [label, opts] of [['unfilled', { stub: 'unfilled' }], ['script blocked', { blockScript: true }]]) {
    const { ctx, page } = await open(ads.base, opts);
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    await centerAd(page);
    await page.waitForFunction(() => !document.querySelector('.advent-ad'), null, { timeout: 6000 }).catch(() => null);
    check(`6 ${label}: the box collapses, no empty frame left`, (await adCount(page)) === 0);
    await ctx.close();
  }

  // ---- 7. Safety nets ---------------------------------------------------------------------------------------
  {
    // An ad AdSense placed by itself (Auto ads switched on in the account): the tab turns ads off and reloads
    // once without the script. Google's element is never hidden.
    const { ctx, page, google } = await open(ads.base);
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready');
    await centerAd(page);
    await waitFilled(page);
    const reloaded = page.waitForEvent('load', { timeout: 8000 }).then(() => true, () => false);
    await page.evaluate(() => {
      const ins = document.createElement('ins');
      ins.className = 'adsbygoogle adsbygoogle-noablate';
      ins.setAttribute('data-anchor-status', 'displayed');
      document.body.appendChild(ins);
    });
    const didReload = await reloaded;
    await page.waitForSelector('.advent-day.is-ready', { timeout: 8000 });
    await sleep(1600);
    const state = await page.evaluate(() => ({ off: sessionStorage.getItem('drawesome:ads-off:v1'), boxes: document.querySelectorAll('.advent-ad').length, scripts: document.querySelectorAll('script[src*="adsbygoogle"]').length }));
    check('7: an ad Google placed by itself turns ads off in the tab and reloads once without the script', didReload && state.off === '1' && state.boxes === 0 && state.scripts === 0 && google.length === 1, JSON.stringify({ didReload, ...state, scriptLoads: google.length }));
    await ctx.close();
  }
  {
    // An installed app window (no browser navigation): no ad.
    const { ctx, page, google, requests } = await open(ads.base, { appWindow: true });
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await sleep(1600);
    check('7: installed app window: no ad, no eligibility question, no script', (await adCount(page)) === 0 && google.length === 0 && !requests.some((u) => u.includes('/api/ads/')));
    await ctx.close();
  }
  {
    // Every unit carries the markers: ours, child treatment, restricted data processing.
    const { ctx, page } = await open(ads.base);
    await page.goto(`${ads.base}/advent/${day}`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-ready');
    await centerAd(page);
    await waitFilled(page);
    const attrs = await page.evaluate(() => {
      const ins = document.querySelector('ins.adsbygoogle');
      return { slot: ins.dataset.drawesomeSlot, age: ins.dataset.tagForAgeTreatment, rdp: ins.dataset.restrictDataProcessing, format: ins.getAttribute('data-ad-format') };
    });
    check('7: the unit is marked as ours, child-directed and restricted data processing, fixed size', attrs.slot === 'advent' && attrs.age === '1' && attrs.rdp === '1' && attrs.format === null, JSON.stringify(attrs));
    await ctx.close();
  }
} catch (error) {
  failures.push(`crashed: ${error?.message || error}`);
  console.log(`FAIL crashed: ${error?.stack || error}`);
} finally {
  await browser.close().catch(() => {});
  for (const server of [...servers]) await server.stop();
  pocketbase.close();
  // The runtime links to this checkout's server/, src/ and node_modules: unlink those first, never follow them.
  for (const link of ['server', 'src', 'node_modules']) { try { unlinkSync(join(TMP, 'ads', link)); } catch { /* not made */ } }
  // Everything else in the scratch folder goes too (data, the build's env and cache), except the screenshots.
  for (const entry of readdirSync(TMP)) if (join(TMP, entry) !== SHOTS) rmSync(join(TMP, entry), { recursive: true, force: true });
  if (SHOTS.startsWith(`${TMP}/`) === false) rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failures.length} failed. Screenshots: ${SHOTS}`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exitCode = 1;
}
