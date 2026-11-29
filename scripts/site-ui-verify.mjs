/* eslint-env node */
/* global localStorage, document, window, getComputedStyle, requestAnimationFrame, location */
// UI checks for the footer, What's new, saved boards and "Your rooms" (docs/specs/site.md section 10.3).
//
//   npm run build
//   node scripts/site-ui-verify.mjs [--shots <dir>] [--width 390|375] [part ...]
//
// Parts (all by default, in this order):
//   contrast  item 1: scripts/contrast-verify.mjs --scope page --focus on every public page (about 5 minutes)
//   tray      item 2: the footer's last line is clear of the floating "Doodle here" tray (/, /gallery, /about)
//   news      items 3, 4: /news structure, the anchor, no sideways scroll, nav and footer links (375, 390, 1440)
//   rooms     step 9: /rooms and the studio Rooms panel, device liveness, pictures for private rooms only
//   me        items 5, 6a, 9, 11: My studio at the limit, Delete, Remove from this list, plan lines, contrast of
//             the signed-in states (in the page, and contrast-verify with a signed-in session)
//   card      items 6, 6a: the studio board limit card from every way in, the generic card for other reasons
//   home      items 7, 8, 12: "Jump back in" (first visit, device, signed in and out, layout shift, 1440)
// Screenshots (item 10) go to --shots (default: a new folder in the OS temp folder; never the repository).
//
// Two runtimes: this checkout's dist/ served with no accounts, and a cloud build (VITE_PB_URL = an in-process
// mock account service whose tokens are JWT-shaped, as the browser SDK needs) in a scratch folder, served with
// the board limit on through the test knobs (NODE_ENV=test BOARD_LIMIT_TEST_PLAN=1 FREE_BOARD_LIMIT=2
// JAM_PASS_BOARD_LIMIT=3). Every server gets an OS-assigned port, a scratch DATA_DIR and every outside service
// switched off (no PocketBase, Stripe, OpenRouter or AI coloring). "Jam Pass can be bought" is simulated in the
// browser by answering /api/billing/config there; the server never talks to Stripe. If Chrome aborts with
// "Socket path too long", run with a short TMPDIR.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { COMING_NEXT, NEWS_ENTRIES, NEWS_META } from '../src/data/news.js';
import { groupByMonth } from '../src/utils/newsData.js';
import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALL_PARTS = ['contrast', 'tray', 'news', 'rooms', 'me', 'card', 'home'];
const args = process.argv.slice(2);
let SHOTS = null;
let WIDTH = 390;
const chosen = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--shots') SHOTS = resolve(args[++i] || '');
  else if (args[i] === '--width') WIDTH = Number(args[++i]);
  else chosen.push(args[i]);
}
const unknown = chosen.filter((p) => !ALL_PARTS.includes(p));
if (unknown.length || !(WIDTH >= 320 && WIDTH <= 480)) {
  console.error(`usage: node scripts/site-ui-verify.mjs [--shots <dir>] [--width 390] [${ALL_PARTS.join('|')} ...]`);
  process.exit(2);
}
if (!existsSync(join(ROOT, 'dist/index.html'))) {
  console.error('dist/index.html is missing: run npm run build first');
  process.exit(2);
}
const PARTS = new Set(chosen.length ? chosen : ALL_PARTS);
const TMP = mkdtempSync(join(tmpdir(), 'site-ui-'));
if (!SHOTS) SHOTS = join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (label, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); };
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
// A 1x1 JPEG stand-in for a room picture (it renders black).
const PICTURE = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
const BANNED = /show a grown-up|ask (a|your) (grown-up|parent)|unlimited|forever/i;
const LIMITS = { NODE_ENV: 'test', BOARD_LIMIT_TEST_PLAN: '1', FREE_BOARD_LIMIT: '2', JAM_PASS_BOARD_LIMIT: '3' };
const DAY_AND_AN_HOUR = String(25 * 3600 * 1000);

// ---- Mock account service (JWT-shaped tokens whose payload carries the id) ------------------------------
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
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
  return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
});
await new Promise((r) => pocketbase.listen(0, '127.0.0.1', r));
const PB = `http://127.0.0.1:${pocketbase.address().port}`;

let cloud = null;
async function cloudRuntime() {
  if (cloud) return cloud;
  const runtime = join(TMP, 'cloud');
  const envDir = join(TMP, 'cloud-env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${PB}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  console.log('building the cloud runtime ...');
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'), logLevel: 'error',
    plugins: [react()], define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] }, build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  cloud = runtime;
  return runtime;
}

const servers = new Set();
async function startServer(cwd, env = {}, { dataDir = mkdtempSync(join(TMP, 'data-')) } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir,
      ADMIN_KEY: 'site-ui-admin', AUTO_CLOSE: 'off', PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', ...env },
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
    base, ws: `ws://127.0.0.1:${port}`, dataDir, out: () => out,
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
const plainServer = () => startServer(ROOT);
const cloudServer = async (env = {}, opts = {}) => startServer(await cloudRuntime(), { PB_URL: PB, ...LIMITS, ...env }, opts);

function seedJamPass(dataDir, ids) {
  const paidThrough = Math.floor(Date.now() / 1000) + 86400;
  const records = {};
  for (const id of ids) records[id] = { profileId: id, status: 'active', priceId: 'price_test_monthly', quantity: 1, familyProductValid: true, paidThrough };
  writeFileSync(join(dataDir, '.billing.json'), JSON.stringify({ version: 2, records }));
}

const writePicture = (server, code) => {
  mkdirSync(join(server.dataDir, '.thumbs'), { recursive: true });
  writeFileSync(join(server.dataDir, '.thumbs', `${code}.jpg`), PICTURE);
};

const browser = await chromium.launch();
async function phone({ id, width = WIDTH, height = 844, canBuy = false, mobile = width < 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
  if (id) await context.addInitScript((rec) => { localStorage.setItem('pocketbase_auth', rec); }, sessionRecord(id));
  if (canBuy) await buyable(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  return { context, page, errors, requests };
}

// Jam Pass "can be bought": the real server answer, with configured: true and prices.
async function buyable(context) {
  await context.route('**/api/billing/config', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, configured: true, plans: { monthly: true, yearly: true }, display: { monthly: '$4.99/month', yearly: '$49/year' } } });
  });
}

async function visit(page, base, code) {
  await page.goto(`${base}/join/${code}`);
  await page.waitForFunction((c) => JSON.parse(localStorage.getItem('happypaint:recent-rooms:v1') || '[]').some((r) => r.code === c && r.mentionKey), code, { timeout: 30_000 });
}

const freshCode = (p) => `${p}${Math.random().toString(36).slice(2, 8)}`.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

async function cards(page, scope = '') {
  return page.$$eval(`${scope} .myroom`, (items) => items.map((li) => ({
    title: li.querySelector('.myroom-title')?.textContent || '',
    meta: li.querySelector('.myroom-meta')?.textContent || '',
    img: Boolean(li.querySelector('.myroom-thumb img')),
    tile: li.querySelector('.myroom-thumb span')?.textContent || '',
    badges: li.querySelector('.myroom-badges')?.textContent || '',
    buttons: [...li.querySelectorAll('button')].map((b) => b.textContent.trim()),
  })));
}

// In-page WCAG contrast of each text inside `selector` (text color over the composited ancestor background
// colors). For states that only exist after a click (the full note, the Delete step, the card).
async function contrastOf(page, selector) {
  return page.$$eval(selector, (els) => {
    const parse = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const over = (t, u) => { const a = t.a + u.a * (1 - t.a); if (!a) return { r: 0, g: 0, b: 0, a: 0 }; const ch = (k) => (t[k] * t.a + u[k] * u.a * (1 - t.a)) / a; return { r: ch('r'), g: ch('g'), b: ch('b'), a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    return els.flatMap((el) => {
      const targets = [el, ...el.querySelectorAll('*')].filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()));
      return targets.map((n) => {
        const stack = [];
        for (let e = n; e; e = e.parentElement) { const bg = parse(getComputedStyle(e).backgroundColor); if (bg && bg.a > 0) stack.push(bg); }
        let bg = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = stack.length - 1; i >= 0; i -= 1) bg = over(stack[i], bg);
        const cs = getComputedStyle(n);
        const fg = over(parse(cs.color), bg);
        const x = lum(fg); const y = lum(bg);
        return { text: n.textContent.trim().slice(0, 50), ratio: Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) };
      });
    });
  });
}
const passesAA = (m) => m.ratio >= ((m.size >= 24 || (m.size >= 18.66 && m.weight >= 700)) ? 3 : 4.5);
async function checkContrast(label, page, selector) {
  const list = await contrastOf(page, selector);
  const bad = list.filter((m) => !passesAA(m));
  check(`${label}: text contrast AA (${list.length} texts, lowest ${list.length ? Math.min(...list.map((m) => m.ratio)) : '-'})`, list.length > 0 && bad.length === 0, bad.map((m) => `${m.text} ${m.ratio}`).join(' | '));
}

// Runs scripts/contrast-verify.mjs against a scratch server; resolves with its exit code and last lines.
function contrastVerify(base, extra) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, [join(ROOT, 'scripts/contrast-verify.mjs'), base, ...extra], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: tmpdir() } });
    let out = '';
    child.stdout.on('data', (c) => { out += c; process.stdout.write(`    | ${String(c).trimEnd().replace(/\n/g, '\n    | ')}\n`); });
    child.stderr.on('data', (c) => { out += c; });
    child.on('exit', (code) => ok({ code, tail: out.trim().split('\n').slice(-1)[0] || '' }));
  });
}

// The studio's "Create a private room" (lock) lives in the open chat panel.
async function createPrivate(page) {
  // At phone width the chat pill sits behind the quickbar; click it from the page (an existing control).
  if (!(await page.$('button[title="Create a private room"]'))) {
    await page.evaluate(() => document.querySelector('button[aria-label="Open chat"]').click());
    await page.waitForSelector('button[title="Create a private room"]', { state: 'attached', timeout: 10_000 });
  }
  await page.evaluate(() => document.querySelector('button[title="Create a private room"]').click());
}

async function openLobby(page) {
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button[title="Switch or browse rooms"], button[title="Switch rooms"], .compact-only-action')];
    buttons.find((b) => b.offsetParent !== null && b.getBoundingClientRect().width > 0)?.click();
  });
  await page.waitForSelector('.lobby-section .myroom, .lobby-section .account-note', { timeout: 15_000 });
}

const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const W = WIDTH;

// =============================== Item 1: contrast on every public page ===============================
async function partContrast() {
  const server = await plainServer();
  console.log('contrast-verify --scope page --focus on every public page (no accounts) ...');
  const res = await contrastVerify(server.base, ['--scope', 'page', '--focus', '--out', join(SHOTS, 'contrast-page.json')]);
  check('1 contrast-verify --scope page --focus exits 0 (text and focus rings)', res.code === 0, res.tail);
  await server.stop();
}

// =============================== Item 2: the tray never covers the footer's last line ===============================
async function partTray() {
  const server = await plainServer();
  const { page, context } = await phone({ width: 390 });
  for (const route of ['/', '/gallery', '/about']) {
    await page.goto(`${server.base}${route}`, { waitUntil: 'networkidle' }).catch(() => {});
    await page.waitForSelector('footer.site-footer .site-footer-note', { timeout: 15_000 });
    // Scroll down in steps, as a reader does: on / the tray sits in a masthead slot and floats once an
    // IntersectionObserver sees that slot leave the top of the screen, which a single jump past it never
    // reports. The homepage also grows after first paint, so keep going until the bottom is reached.
    for (let i = 0; i < 200; i += 1) {
      const atBottom = await page.evaluate(() => { window.scrollBy(0, 400); return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2; });
      await sleep(40);
      if (atBottom) break;
    }
    await page.waitForSelector('.page-ink-tray.is-floating', { timeout: 5000 }).catch(() => {});
    await sleep(300);
    const boxes = await page.evaluate(() => {
      const note = document.querySelector('footer.site-footer .site-footer-note')?.getBoundingClientRect();
      const tray = document.querySelector('.page-ink-tray.is-floating')?.getBoundingClientRect();
      const box = (r) => r && { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) };
      return { note: box(note), tray: box(tray) };
    });
    const { note, tray } = boxes;
    const clear = note && tray && (note.bottom <= tray.top || tray.bottom <= note.top || note.right <= tray.left || tray.right <= note.left);
    check(`2 ${route}: the floating tray is on the page and clear of the footer note`, clear, JSON.stringify(boxes));
    if (route === '/') await page.screenshot({ path: join(SHOTS, 'home-footer-390.png') });
  }
  await context.close();
  await server.stop();
}

// =============================== Items 3, 4: /news ===============================
async function partNews() {
  const server = await plainServer();
  const months = groupByMonth(NEWS_ENTRIES).map((g) => g.label);
  const anchor = NEWS_ENTRIES.find((e) => e.id === 'pen-path-tool') ? 'pen-path-tool' : NEWS_ENTRIES[NEWS_ENTRIES.length - 1].id;
  for (const [w, h] of [[375, 812], [390, 844], [1440, 900]]) {
    const { page, context, errors } = await phone({ width: w, height: h });
    await page.goto(`${server.base}/news`, { waitUntil: 'networkidle' }).catch(() => {});
    await page.waitForSelector('.news-body', { timeout: 15_000 });
    const s = await page.evaluate(() => ({
      h1: document.querySelectorAll('main h1').length,
      coming: document.querySelectorAll('.news-coming li').length,
      months: [...document.querySelectorAll('.news-month h2')].map((e) => e.textContent),
      times: document.querySelectorAll('article.news-entry time[datetime]').length,
      articles: [...document.querySelectorAll('article.news-entry[id]')].map((a) => a.id),
    }));
    check(`3 ${w}: one h1`, s.h1 === 1, String(s.h1));
    check(`3 ${w}: the coming-next list has ${COMING_NEXT.length} items`, s.coming === COMING_NEXT.length, String(s.coming));
    check(`3 ${w}: entries grouped by month`, s.months.join('|') === months.join('|'), s.months.join('|'));
    check(`3 ${w}: ${NEWS_ENTRIES.length} entries in order, each with <time datetime>`, s.times === NEWS_ENTRIES.length && s.articles.join() === NEWS_ENTRIES.map((e) => e.id).join(), `${s.times} times, ${s.articles.length} articles`);
    check(`3 ${w}: no horizontal scroll`, await noHScroll(page));
    if (w === 390 || w === 1440) await page.screenshot({ path: join(SHOTS, `news-${w}.png`) });
    await page.goto(`${server.base}/news#${anchor}`, { waitUntil: 'networkidle' }).catch(() => {});
    await sleep(600);
    const top = await page.evaluate((id) => document.getElementById(id).getBoundingClientRect().top, anchor);
    check(`3 ${w}: /news#${anchor} scrolls to the entry`, top >= 0 && top < 200, `top ${Math.round(top)}`);
    for (const bad of ['%', '%E0%A4%A', `${anchor}%`]) {
      await page.goto(`${server.base}/news#${bad}`, { waitUntil: 'networkidle' }).catch(() => {});
      await page.waitForSelector('.news-body, .route-error, [role="alert"]', { timeout: 15_000 }).catch(() => {});
      const n = await page.evaluate(() => document.querySelectorAll('article.news-entry[id]').length);
      check(`3 ${w}: /news#${bad} (not valid percent-encoding) still shows the page`, n === NEWS_ENTRIES.length, `${n} articles`);
    }
    for (const where of ['nav', 'footer']) {
      await page.goto(`${server.base}/about`, { waitUntil: 'networkidle' }).catch(() => {});
      await page.evaluate(() => { window.__noReload = true; });
      const count = await page.evaluate((wh) => new Set(document.querySelectorAll(wh === 'nav' ? 'header a[href="/news"], .site-nav a[href="/news"]' : 'footer.site-footer a[href="/news"]')).size, where);
      check(`4 ${w}: the ${where} has one What's new link`, count === 1, String(count));
      if (where === 'nav') {
        if (w < 900) await page.locator('.site-nav-toggle').click();
        else await page.locator('[data-group="explore"] .sn-group-btn').click();
        await page.locator('.site-nav a[href="/news"]:visible').click();
      } else {
        await page.locator('footer.site-footer a[href="/news"]').click();
      }
      await page.waitForSelector('.news-body', { timeout: 15_000 });
      const after = await page.evaluate(() => ({
        noReload: window.__noReload === true, path: location.pathname, title: document.title,
        canonical: document.querySelector('[data-seo="canonical"]')?.getAttribute('href'),
        desc: document.querySelector('[data-seo="desc"]')?.getAttribute('content'),
      }));
      check(`4 ${w}: the ${where} link routes to /news without a reload`, after.noReload && after.path === '/news');
      check(`3 ${w}: title, canonical and description after SPA navigation from the ${where}`, after.title === NEWS_META.title && after.canonical === 'https://drawesome.art/news' && after.desc === NEWS_META.description, `${after.title} | ${after.canonical}`);
    }
    check(`3 ${w}: no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
  await server.stop();
}

// =============================== Step 9: /rooms and the studio Rooms panel ===============================
async function partRooms() {
  {
    const server = await plainServer();
    const { page, errors, context } = await phone();
    const priv = freshCode('UIP');
    await visit(page, server.base, priv);
    await visit(page, server.base, 'MAIN');
    writePicture(server, priv);
    writePicture(server, 'MAIN'); // a "forged" public picture: must never show
    const friend = new SimClient(server.ws, { room: priv, name: 'friend' });
    await friend.connect({ timeoutMs: 8000 });
    await page.goto(`${server.base}/rooms`);
    await page.waitForSelector('.myroom', { timeout: 15_000 });
    await sleep(800);
    const list = await cards(page);
    const p = list.find((c) => c.badges.includes(priv));
    const m = list.find((c) => c.badges.includes('MAIN'));
    check('9 /rooms (no accounts): the private room shows who is there now', p && /1 here now/.test(p.meta), p?.meta);
    check('9 /rooms (no accounts): the private room shows its picture', p && p.img);
    check('9 /rooms (no accounts): MAIN shows a tile, no picture', m && !m.img && m.tile.length > 0, m?.tile);
    await page.locator('.myrooms-section').screenshot({ path: join(SHOTS, `rooms-device-noaccounts-${W}.png`) });
    await page.goto(`${server.base}/join/MAIN`);
    await openLobby(page);
    await sleep(600);
    const lobby = await cards(page);
    check('9 studio Rooms panel (no accounts): lists the private room with liveness', lobby.some((c) => c.badges.includes(priv) && /1 here now/.test(c.meta)));
    check('9 no page errors (no accounts)', errors.length === 0, errors.join(' | '));
    await friend.close();
    await context.close();
    await server.stop();
  }
  const server = await cloudServer({ BOARD_LIMIT_TEST_PLAN: '' });
  {
    const { page, errors, context } = await phone({ id: 'roomsalice' });
    const board = freshCode('UIB');
    await visit(page, server.base, board);
    await visit(page, server.base, 'MAIN');
    writePicture(server, board);
    writePicture(server, 'MAIN');
    const friend = new SimClient(server.ws, { room: 'MAIN', name: 'friend' });
    await friend.connect({ timeoutMs: 8000 });
    await page.goto(`${server.base}/rooms`);
    await page.waitForSelector('.myroom', { timeout: 15_000 });
    await sleep(800);
    const list = await cards(page);
    const b = list.find((c) => c.badges.includes(board));
    const m = list.find((c) => c.badges.includes('MAIN'));
    check('9 /rooms (signed in): the board is listed as yours with its picture', b && b.img && /Yours/.test(b.badges), JSON.stringify(b));
    check('9 /rooms (signed in): MAIN shows its tile and who is there, not the picture', m && !m.img && m.tile.length > 0 && /here now/.test(m.meta), JSON.stringify(m));
    await page.locator('.myrooms-section').screenshot({ path: join(SHOTS, `rooms-account-${W}.png`) });
    await page.goto(`${server.base}/join/${board}`);
    await openLobby(page);
    await sleep(800);
    const lobby = await cards(page);
    check('9 studio Rooms panel (signed in): MAIN without a picture, the board with one', lobby.some((c) => c.badges.includes('MAIN') && !c.img) && lobby.some((c) => c.badges.includes(board) && c.img));
    check('9 no page errors (signed in)', errors.length === 0, errors.join(' | '));
    await context.close();
    // A signed-out device on the same deployment: only the public room.
    const out = await phone();
    await visit(out.page, server.base, 'MAIN');
    await out.page.evaluate((code) => {
      const list = JSON.parse(localStorage.getItem('happypaint:recent-rooms:v1') || '[]');
      list.unshift({ code, title: null, ts: Date.now() - 1000, watchName: 'x', mentionKey: 'y', private: true });
      localStorage.setItem('happypaint:recent-rooms:v1', JSON.stringify(list));
    }, board);
    await out.page.goto(`${server.base}/rooms`);
    await out.page.waitForSelector('.myroom', { timeout: 15_000 });
    await sleep(600);
    const shown = await cards(out.page);
    check('9 /rooms (signed out, accounts on): only the public room', shown.length === 1 && shown[0].badges.includes('MAIN') && !shown[0].img, JSON.stringify(shown));
    await out.context.close();
    await friend.close();
  }
  await server.stop();
}

// =============================== Items 5, 6a, 9, 11: My studio, plans ===============================
async function partMe() {
  const server = await cloudServer();
  const boards = 'section[aria-labelledby="studio-boards-title"]';
  const visitedSection = 'section[aria-labelledby="studio-rooms-title"]';
  {
    const { page, errors, context } = await phone({ id: 'alice' });
    await visit(page, server.base, freshCode('UA'));
    await visit(page, server.base, freshCode('UB'));
    await visit(page, server.base, 'MAIN');
    await page.goto(`${server.base}/me`);
    await page.waitForSelector('.studio-board-count', { timeout: 20_000 });
    check('5 the counter reads "2 of 2 boards"', (await page.textContent('.studio-board-count')).trim() === '2 of 2 boards', await page.textContent('.studio-board-count'));
    const boardCards = await cards(page, boards);
    check('5 My boards lists the two boards, each with Delete', boardCards.length === 2 && boardCards.every((c) => c.buttons.includes('Delete')), JSON.stringify(boardCards.map((c) => c.badges)));
    const visited = await cards(page, visitedSection);
    check('5 Rooms you\'ve been in lists MAIN with Remove from this list (not under My boards)', visited.length === 1 && visited[0].badges.includes('MAIN') && visited[0].buttons.includes('Remove from this list') && !boardCards.some((c) => c.badges.includes('MAIN')), JSON.stringify(visited));
    check('5 the plan block names the board numbers', /Free accounts keep 2 boards; Jam Pass keeps up to 3\./.test(await page.textContent('.studio-plan')));
    await page.click(`${boards} .studio-heading .studio-button`);
    await page.waitForSelector('.studio-full-note', { timeout: 10_000 });
    const note = await page.textContent('.studio-full-note');
    check('5 Start a new board while full shows the full note and stays on /me', /Your 2 free boards are full\. Delete a board you’re finished with to start another\./.test(note) && new URL(page.url()).pathname === '/me', note);
    check('6a checkout paused: the note has no Jam Pass line', !/Jam Pass/.test(note), note);
    check('5 the note is a status region', (await page.getAttribute('.studio-full-note', 'role')) === 'status');
    check(`5 no horizontal scroll at ${W}`, await noHScroll(page));
    await page.screenshot({ path: join(SHOTS, `me-full-${W}.png`), fullPage: true });
    await checkContrast('11 /me counter, note, cards, plan block', page, `.studio-board-count, .studio-full-note, ${boards} .myroom, ${visitedSection} .myroom, .studio-plan`);
    await page.click(`${boards} .myroom >> nth=0 >> button:has-text("Delete")`);
    const confirm = await page.textContent('.myroom-confirm');
    check('5 Delete step 2 asks "for good?" and names the board', /Delete “Room [A-Z0-9]+” for good\? Everyone’s drawings on it go too\./.test(confirm), confirm);
    await page.screenshot({ path: join(SHOTS, `me-delete-confirm-${W}.png`) });
    await checkContrast('11 /me Delete step 2', page, '.myroom-confirm');
    await page.click('.myroom-confirm button:has-text("Yes, delete")');
    await page.waitForSelector('.myrooms-status', { timeout: 10_000 });
    check('5 status "Board deleted." and the counter drops to "1 of 2 boards"', (await page.textContent('.myrooms-status')).trim() === 'Board deleted.' && (await page.textContent('.studio-board-count')).trim() === '1 of 2 boards', await page.textContent('.studio-board-count'));
    check('5 the full note goes away; one board card left', (await page.$('.studio-full-note')) === null && (await cards(page, boards)).length === 1);
    await page.click(`${visitedSection} button:has-text("Remove from this list")`);
    await page.waitForFunction(() => !document.getElementById('studio-rooms-title'), null, { timeout: 10_000 });
    const after = await (await fetch(`${server.base}/api/me/rooms`, { headers: { Authorization: `Bearer ${jwt('alice')}` } })).json();
    check('5 Remove from this list hides MAIN here and on the server', !after.rooms.some((r) => r.code === 'MAIN'), JSON.stringify(after.rooms.map((r) => r.code)));
    await page.click(`${boards} .studio-heading .studio-button`);
    await page.waitForURL(/\/join\/[A-Z0-9]+/, { timeout: 10_000 });
    check('5 under the limit, Start a new board opens a new board', /\/join\/[A-Z0-9]+/.test(page.url()));
    check('5 no page errors (alice)', errors.length === 0, errors.join(' | '));
    await context.close();
  }
  {
    // Fix round 2 (D7): a full account whose boards are older than 31 rooms it visited since still sees
    // both boards under My boards, each with Delete, and the card count equals the counter.
    const crowdId = `crowd${Math.random().toString(36).slice(2, 6)}`;
    const { page, context } = await phone({ id: crowdId });
    await visit(page, server.base, freshCode('UX'));
    await visit(page, server.base, freshCode('UY'));
    const enterAs = async (room, id) => {
      const client = new SimClient(server.ws, { room, name: id.slice(0, 20), token: jwt(id) });
      await client.connect({ timeoutMs: 8000 });
      await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
      await client.close();
    };
    for (let i = 0; i < 31; i += 1) {
      const room = freshCode('UV');
      await enterAs(room, `maker${i}`); // another account's private board
      await enterAs(room, crowdId);
    }
    await page.goto(`${server.base}/me`);
    await page.waitForSelector('.studio-board-count', { timeout: 20_000 });
    const counter = (await page.textContent('.studio-board-count')).trim();
    const boardCards = await cards(page, boards);
    check('5 (D7) 31 newer visits: the counter still reads "2 of 2 boards"', counter === '2 of 2 boards', counter);
    check('5 (D7) My boards shows as many cards as the counter counts, each with Delete', boardCards.length === 2 && boardCards.every((c) => c.buttons.includes('Delete')), `${boardCards.length} cards`);
    check('5 (D7) Rooms you\'ve been in shows the 30 newest visits', (await cards(page, visitedSection)).length === 30, String((await cards(page, visitedSection)).length));
    await context.close();
  }
  {
    const { page, context } = await phone({ id: 'carol', canBuy: true });
    await visit(page, server.base, freshCode('UC'));
    await visit(page, server.base, freshCode('UD'));
    await page.goto(`${server.base}/me`);
    await page.waitForSelector('.studio-board-count', { timeout: 20_000 });
    await page.click(`${boards} .studio-heading .studio-button`);
    await page.waitForSelector('.studio-full-note', { timeout: 10_000 });
    const note = await page.textContent('.studio-full-note');
    check('6a buyable: the note adds the factual Jam Pass line', /Jam Pass, the plan for grown-ups, keeps up to 3 boards\.\s*About Jam Pass/.test(note), note);
    check('6a no banned phrase on /me', !BANNED.test(await bodyText(page)));
    await page.screenshot({ path: join(SHOTS, `me-full-buyable-${W}.png`) });
    await checkContrast('11 /me full note with the Jam Pass line', page, '.studio-full-note');
    await page.click('.studio-full-note a');
    await page.waitForURL(/\/jam-pass$/, { timeout: 10_000 });
    check('5 About Jam Pass routes to /jam-pass', new URL(page.url()).pathname === '/jam-pass');
    await context.close();
  }
  // Item 11 with a real signed-in session: contrast-verify on /me (at the limit), /jam-pass and /.
  {
    const { page, context } = await phone({ id: 'ivy' });
    await visit(page, server.base, freshCode('IA'));
    await visit(page, server.base, freshCode('IB'));
    await visit(page, server.base, 'MAIN');
    await context.close();
    const state = join(TMP, 'ivy-storage.json');
    writeFileSync(state, JSON.stringify({ pocketbase_auth: sessionRecord('ivy') }));
    console.log('contrast-verify --scope page --focus, signed in at the limit (accounts on) ...');
    const res = await contrastVerify(server.base, ['--scope', 'page', '--focus', '--local-storage', state, '--allow-origin', PB, '--out', join(SHOTS, 'contrast-signed-in.json'), '/me', '/jam-pass', '/']);
    check('11 contrast-verify on /me, /jam-pass and / signed in at the limit exits 0', res.code === 0, res.tail);
  }
  // A Jam Pass holder: "of 3", and the cap note without an upgrade line.
  {
    const dataDir = mkdtempSync(join(TMP, 'data-pass-'));
    seedJamPass(dataDir, ['passholder']);
    const passServer = await cloudServer({}, { dataDir });
    const { page, context } = await phone({ id: 'passholder', canBuy: true });
    for (const p of ['PA', 'PB', 'PC']) await visit(page, passServer.base, freshCode(p));
    await page.goto(`${passServer.base}/me`);
    await page.waitForSelector('.studio-board-count', { timeout: 20_000 });
    check('5 Jam Pass counter "3 of 3 boards"', (await page.textContent('.studio-board-count')).trim() === '3 of 3 boards', await page.textContent('.studio-board-count'));
    await page.click(`${boards} .studio-heading .studio-button`);
    await page.waitForSelector('.studio-full-note', { timeout: 10_000 });
    const note = await page.textContent('.studio-full-note');
    check('5 Jam Pass at the cap: "the most a Jam Pass keeps", no upgrade link', /You have 3 boards, the most a Jam Pass keeps\./.test(note) && !/About Jam Pass/.test(note), note);
    await context.close();
    await passServer.stop();
  }
  // Empty boards a day old do not use a slot ("Nothing drawn yet"), shown with Delete.
  {
    const dataDir = mkdtempSync(join(TMP, 'data-empty-'));
    let s = await cloudServer({}, { dataDir });
    const one = await phone({ id: 'hana' });
    await visit(one.page, s.base, freshCode('HA'));
    await visit(one.page, s.base, freshCode('HB'));
    await one.context.close();
    await s.stop();
    s = await cloudServer({ BOARDS_TEST_NOW_OFFSET_MS: DAY_AND_AN_HOUR }, { dataDir });
    const { page, context } = await phone({ id: 'hana' });
    await page.goto(`${s.base}/me`);
    await page.waitForSelector('.studio-board-count', { timeout: 20_000 });
    await page.waitForSelector(`${boards} .myroom`, { timeout: 20_000 });
    const list = await cards(page, boards);
    check('5 day-old empty boards: counter "0 of 2 boards"', (await page.textContent('.studio-board-count')).trim() === '0 of 2 boards', await page.textContent('.studio-board-count'));
    check('5 day-old empty boards: "Nothing drawn yet · doesn\'t use a board", with Delete', list.length === 2 && list.every((c) => c.meta.includes('Nothing drawn yet · doesn’t use a board') || c.meta.includes("Nothing drawn yet · doesn't use a board")) && list.every((c) => c.buttons.includes('Delete')), JSON.stringify(list.map((c) => c.meta)));
    await checkContrast('11 /me "Nothing drawn yet" cards', page, `${boards} .myroom`);
    await context.close();
    await s.stop();
  }
  // Item 9 with the limit on: /jam-pass and homepage plans.
  {
    const { page, context } = await phone();
    await page.goto(`${server.base}/jam-pass`);
    await page.waitForSelector('text=More saved boards', { timeout: 15_000 });
    const dd = await page.$eval('dt:has-text("More saved boards") + dd', (n) => n.textContent);
    const order = await page.evaluate(() => { const dts = [...document.querySelectorAll('.family-benefits dt')].map((n) => n.textContent); return dts.indexOf('More saved boards') === dts.indexOf('Art postcards') - 1; });
    check('9 /jam-pass (limit on): the boards pair, before Art postcards', order && dd === 'Keep up to 3 private boards at a time. Free accounts keep 2. A board you haven’t opened for a month or more can still fade, on every plan.', dd);
    await checkContrast('11 /jam-pass boards pair', page, '.family-benefits dl');
    await page.goto(`${server.base}/`);
    await page.waitForSelector('.home-plans li:has-text("private boards")', { timeout: 15_000 });
    const free = await page.$$eval('.plan-free li', (l) => l.map((n) => n.textContent));
    const pass = await page.$$eval('.plan-pass li', (l) => l.map((n) => n.textContent));
    check('9 homepage (limit on): Free "Keep 2 private boards", Jam Pass "Keep up to 3 private boards"', free.includes('Keep 2 private boards') && pass.includes('Keep up to 3 private boards'), JSON.stringify([free, pass]));
    check('6a homepage: no banned phrase', !BANNED.test(await bodyText(page)));
    await context.close();
  }
  await server.stop();
  // No accounts: no board lines, one combined list on /me.
  {
    const plain = await plainServer();
    const { page, context, errors } = await phone();
    await visit(page, plain.base, freshCode('NP'));
    await page.goto(`${plain.base}/jam-pass`);
    await page.waitForSelector('.family-benefits dt', { timeout: 15_000 });
    await sleep(500);
    check('9 /jam-pass (no accounts): no boards pair', !(await page.$('dt:has-text("More saved boards")')));
    await page.goto(`${plain.base}/`);
    await page.waitForSelector('.home-plans', { timeout: 15_000 });
    await sleep(800);
    check('9 homepage (no accounts): no board lines', !(await page.$('.home-plans li:has-text("private boards")')));
    await page.goto(`${plain.base}/me`);
    await page.waitForSelector(`${boards} .myroom`, { timeout: 15_000 });
    check('5 /me (no accounts): one combined list, no counter, no second section', !(await page.$('.studio-board-count')) && !(await page.$('#studio-rooms-title')));
    const list = await cards(page, boards);
    check('5 /me (no accounts): the device room has Remove from this list and no Delete', list.length === 1 && list[0].buttons.includes('Remove from this list') && !list[0].buttons.includes('Delete'), JSON.stringify(list));
    await page.click('button:has-text("Remove from this list")');
    await sleep(300);
    check('5 /me (no accounts): Remove from this list empties the device list', /Rooms you visit will show up here\./.test(await page.textContent(boards))
      && await page.evaluate(() => JSON.parse(localStorage.getItem('happypaint:recent-rooms:v1') || '[]').length === 0));
    check('5 no page errors (no accounts)', errors.length === 0, errors.join(' | '));
    await context.close();
    await plain.stop();
  }
  // Accounts on, no Jam Pass catalog: as today.
  {
    const nocat = await cloudServer({ BOARD_LIMIT_TEST_PLAN: '' });
    const { page, context } = await phone({ id: 'dave' });
    await visit(page, nocat.base, freshCode('ND'));
    await visit(page, nocat.base, 'MAIN');
    await page.goto(`${nocat.base}/me`);
    await page.waitForSelector(`${boards} .myroom`, { timeout: 15_000 });
    await sleep(400);
    const list = await cards(page, boards);
    check('5 /me (accounts, no catalog): one combined list, no counter, no Delete', !(await page.$('.studio-board-count')) && list.length === 2 && list.every((c) => !c.buttons.includes('Delete')), JSON.stringify(list));
    check('5 /me (accounts, no catalog): MAIN has Remove from this list, the owned room does not', list.find((c) => c.badges.includes('MAIN'))?.buttons.includes('Remove from this list') && !list.find((c) => !c.badges.includes('MAIN'))?.buttons.includes('Remove from this list'));
    check('5 /me (accounts, no catalog): no plan boards line', !/Free accounts keep/.test(await page.textContent('.studio-plan')));
    await context.close();
    await nocat.stop();
  }
}

// =============================== Items 6, 6a: the studio board limit card ===============================
async function partCard() {
  const server = await cloudServer();
  const cardText = (page) => page.textContent('.board-limit-card');
  const cardButtons = (page) => page.$$eval('.board-limit-card button', (l) => l.map((b) => b.textContent.trim()));
  const inView = (page) => page.$$eval('.board-limit-card button, .board-limit-card a', (l) => l.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 0.5 && r.height >= 40; }));
  {
    const { page, context, errors } = await phone({ id: 'eve' });
    await visit(page, server.base, freshCode('EA'));
    await visit(page, server.base, freshCode('EB'));
    await visit(page, server.base, 'MAIN');
    await sleep(600);
    await createPrivate(page);
    await page.waitForSelector('.board-limit-card', { timeout: 10_000 });
    let text = await cardText(page);
    check('6 "Create a private room" at the limit opens the card', /Your boards are full/.test(text) && /Free accounts keep 2 boards at a time, and you have 2\. Nothing has been deleted\./.test(text) && /To start a new board, delete one you’re finished with in My studio\./.test(text), text);
    check('6 ... without leaving MAIN', new URL(page.url()).pathname === '/join/MAIN', page.url());
    check('6 ... three ways forward plus Keep drawing here', JSON.stringify(await cardButtons(page)) === JSON.stringify(['Open My studio', 'Draw in a public room', 'Draw on my own', 'Keep drawing here']), JSON.stringify(await cardButtons(page)));
    check('6a checkout paused: no Jam Pass line on the card', !/Jam Pass/.test(text));
    check(`6 card controls inside the ${W} px viewport, 40 px or taller`, await inView(page));
    check('6 no horizontal scroll with the card open', await noHScroll(page));
    await page.screenshot({ path: join(SHOTS, `card-studio-${W}.png`) });
    await checkContrast('11 board limit card', page, '.board-limit-card');
    await page.click('.board-limit-card button:has-text("Keep drawing here")');
    check('6 Keep drawing here closes the card', (await page.$('.board-limit-card')) === null);
    await createPrivate(page);
    await page.waitForSelector('.board-limit-card', { timeout: 10_000 });
    await page.keyboard.press('Escape');
    check('6 Escape closes the card', (await page.$('.board-limit-card')) === null);
    await createPrivate(page);
    await page.waitForSelector('.board-limit-card', { timeout: 10_000 });
    await page.click('.board-limit-card button:has-text("Draw in a public room")');
    await page.waitForSelector('.lobby-modal', { timeout: 10_000 });
    check('6 Draw in a public room opens the lobby and closes the card', (await page.$('.board-limit-card')) === null);
    await page.click('.lobby-modal button:has-text("Private")');
    await page.click('.lobby-modal button:has-text("Create private room")');
    await page.waitForSelector('.board-limit-card', { timeout: 10_000 });
    const toast = await page.evaluate(() => document.body.innerText.includes("Couldn't make the room"));
    check('6/7d the Rooms panel Create (private) at the limit opens the card, closes the lobby, no "try again" toast', !(await page.$('.lobby-modal')) && !toast && /Your boards are full/.test(await cardText(page)));
    await page.click('.board-limit-card button:has-text("Draw on my own")');
    await page.waitForURL(/\/draw$/, { timeout: 15_000 });
    check('6 Draw on my own goes to /draw', new URL(page.url()).pathname === '/draw');
    const typed = freshCode('TY');
    await page.goto(`${server.base}/join/${typed}`);
    await page.waitForSelector('.board-limit-card', { timeout: 20_000 });
    text = await cardText(page);
    check('6 a typed new code: "Room {code} is empty now"', text.includes(`Room ${typed} is empty now`) && /Opening it would start a new board, and your 2 free boards are full\. Nothing has been deleted\./.test(text), text);
    check('6 ... no Keep drawing here, and only the board limit card is shown', !(await cardButtons(page)).includes('Keep drawing here') && JSON.stringify(await page.$$eval('.studio-modal h2', (l) => l.map((n) => n.textContent))) === JSON.stringify([`Room ${typed} is empty now`]));
    await page.screenshot({ path: join(SHOTS, `card-typed-code-${W}.png`) });
    await page.click('.board-limit-card button:has-text("Open My studio")');
    await page.waitForURL(/\/me#studio-boards-title$/, { timeout: 15_000 });
    await page.waitForFunction(() => document.activeElement?.id === 'studio-boards-title', null, { timeout: 15_000 });
    check('6 Open My studio lands on My boards (focused heading)', true);
    await page.goto(`${server.base}/parents`);
    await page.click('button:has-text("Create an activity room")');
    await page.waitForSelector('.board-limit-card', { timeout: 20_000 });
    check('6 /parents "Create an activity room" at the limit lands on the card', /is empty now/.test(await cardText(page)));
    check('6 no page errors (eve)', errors.length === 0, errors.join(' | '));
    await context.close();
  }
  {
    const { page, context } = await phone({ id: 'eve', canBuy: true });
    await page.goto(`${server.base}/join/${freshCode('TZ')}`);
    await page.waitForSelector('.board-limit-card a[href="/jam-pass"]', { timeout: 20_000 });
    const text = await cardText(page);
    check('6a buyable: the factual Jam Pass line on the card', /Jam Pass, the plan for grown-ups, keeps up to 3 boards\.\s*About Jam Pass/.test(text), text);
    check('6a no banned phrase with the card open', !BANNED.test(await bodyText(page)));
    await checkContrast('11 board limit card with the Jam Pass line', page, '.board-limit-card');
    await page.screenshot({ path: join(SHOTS, `card-buyable-${W}.png`) });
    await context.close();
  }
  {
    // The generic card still shows for other reasons: a solo Messy Bots room from a second device.
    const made = await (await fetch(`${server.base}/api/bots/messy-room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userKey: 'another-device-key-0001' }) })).json();
    const { page, context } = await phone({ id: 'eve' });
    await page.goto(`${server.base}/join/${made.code}`);
    await page.waitForSelector('text=This room isn\'t available', { timeout: 20_000 });
    check('6 solo_room from a second device: the generic card, not the board limit card', !(await page.$('.board-limit-card')) && (await bodyText(page)).includes('Start my own room'));
    await page.click('button:has-text("Start my own room")');
    await page.waitForSelector('.board-limit-card', { timeout: 10_000 });
    check('6 ... its Start my own room at the limit opens the board limit card (no Keep drawing here)', /Your boards are full/.test(await cardText(page)) && !(await cardButtons(page)).includes('Keep drawing here'));
    await context.close();
  }
  {
    const { page, context } = await phone({ id: 'frank' });
    await visit(page, server.base, 'MAIN');
    await sleep(600);
    await createPrivate(page);
    await page.waitForURL((u) => /\/join\/[A-Z0-9]{6}$/.test(u.pathname) && !u.pathname.endsWith('/MAIN'), { timeout: 15_000 });
    check('6 under the limit, Create a private room opens a new room', true);
    await context.close();
  }
  await server.stop();
}

// =============================== Items 7, 8, 12: Jump back in ===============================
async function partHome() {
  const jbi = (page) => page.$$eval('.jump-back-in .jbi-grid > li:not(.jbi-placeholder) .jbi-card', (l) => l.map((a) => ({
    href: a.getAttribute('href'), title: a.querySelector('.jbi-title')?.textContent || '', meta: a.querySelector('.jbi-meta')?.textContent || '',
    img: Boolean(a.querySelector('img')), tile: a.querySelector('.jbi-picture > span')?.textContent || '',
  })));
  const waitRow = (page) => page.waitForSelector('.jump-back-in .jbi-grid > li:not(.jbi-placeholder)', { timeout: 20_000 });
  {
    const plain = await plainServer();
    const { page, context, requests } = await phone();
    await page.goto(`${plain.base}/`);
    await page.waitForSelector('#room-picks-title', { timeout: 15_000 });
    await sleep(1500);
    check('8 first visit: no Jump back in section', !(await page.$('.jump-back-in')));
    check('8 first visit: no request to /api/rooms/recent or /api/me/rooms', !requests.some((u) => /\/api\/(rooms\/recent|me\/rooms)/.test(u)));
    const priv = freshCode('JP');
    await visit(page, plain.base, priv);
    writePicture(plain, priv);
    await page.goto(`${plain.base}/`);
    await waitRow(page);
    await sleep(600);
    const list = await jbi(page);
    check('7 no accounts: the device\'s private room is shown with its picture', list.length === 1 && list[0].href === `/join/${priv}` && list[0].img, JSON.stringify(list));
    check(`7 no horizontal scroll at ${W} with the row`, await noHScroll(page));
    await context.close();
    await plain.stop();
  }
  const server = await cloudServer();
  {
    const { page, context, errors } = await phone({ id: 'gina' });
    const board = freshCode('JB');
    await visit(page, server.base, board);
    await visit(page, server.base, 'MAIN');
    writePicture(server, board);
    writePicture(server, 'MAIN');
    const friend = new SimClient(server.ws, { room: 'MAIN', name: 'friend' });
    await friend.connect({ timeoutMs: 8000 });
    await page.goto(`${server.base}/`);
    await waitRow(page);
    await sleep(1000);
    let list = await jbi(page);
    const b = list.find((c) => c.href === `/join/${board}`);
    const m = list.find((c) => c.href === '/join/MAIN');
    check('7 signed in: both rooms from the account list', list.length === 2 && b && m, JSON.stringify(list));
    check('7 signed in: the private board shows its picture', b && b.img);
    check('7 signed in: MAIN shows its tile, no picture, and who is painting', m && !m.img && m.tile && /1 painting now/.test(m.meta), JSON.stringify(m));
    check('7 the row sits right after the masthead, before Pick a public canvas', await page.evaluate(() => {
      const s = document.querySelector('.jump-back-in'); const p = document.querySelector('.home-room-picks');
      return Boolean(s && p && s.nextElementSibling === p);
    }));
    await page.screenshot({ path: join(SHOTS, `home-jump-back-in-${W}.png`) });
    await page.locator('.jump-back-in').screenshot({ path: join(SHOTS, `home-jump-back-in-row-${W}.png`) });
    await checkContrast('11 Jump back in row', page, '.jump-back-in');
    check(`7 no horizontal scroll at ${W}`, await noHScroll(page));
    await page.click('.jump-back-in .jbi-heading a');
    await page.waitForFunction(() => document.activeElement?.id === 'studio-rooms-title', null, { timeout: 15_000 });
    check('7 "All your rooms" lands on Rooms you\'ve been in', new URL(page.url()).hash === '#studio-rooms-title');
    await page.goto(`${server.base}/`);
    await waitRow(page);
    await page.click(`.jump-back-in a[href="/join/${board}"]`);
    await page.waitForURL(new RegExp(`/join/${board}$`), { timeout: 15_000 });
    check('7 a card opens its room', true);
    check('7 no page errors (gina)', errors.length === 0, errors.join(' | '));
    // Signed out on the same device: only the public room.
    await page.goto(`${server.base}/`);
    await page.evaluate(() => localStorage.removeItem('pocketbase_auth'));
    await context.clearCookies();
    const storageState = await context.storageState();
    await context.close();
    const out = await browser.newContext({ viewport: { width: W, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', storageState });
    const page2 = await out.newPage();
    await page2.goto(`${server.base}/`);
    await waitRow(page2);
    await sleep(800);
    list = await jbi(page2);
    check('7 signed out (accounts on): only MAIN, as a tile', list.length === 1 && list[0].href === '/join/MAIN' && !list[0].img, JSON.stringify(list));
    check('7 signed out: the private entry is still stored on the device', await page2.evaluate((c) => JSON.parse(localStorage.getItem('happypaint:recent-rooms:v1') || '[]').some((r) => r.code === c), board));
    // Item 12: Pick a public canvas does not move when the row resolves (measured against the row: the
    // masthead above it grows after first paint on its own, see the handoff notes).
    await page2.addInitScript(() => {
      window.__tops = [];
      const tick = () => {
        const h = document.getElementById('room-picks-title');
        const s = document.querySelector('.jump-back-in');
        if (h) window.__tops.push({ abs: h.getBoundingClientRect().top + window.scrollY, rel: s ? h.getBoundingClientRect().top - s.getBoundingClientRect().top : null, loaded: Boolean(document.querySelector('.jump-back-in .jbi-grid > li:not(.jbi-placeholder)')) });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await page2.route('**/api/rooms/recent', async (route) => { await sleep(1500); await route.continue(); });
    await page2.goto(`${server.base}/`);
    await waitRow(page2);
    await sleep(500);
    const tops = await page2.evaluate(() => window.__tops);
    const before = tops.find((t) => !t.loaded && t.rel != null);
    const afterTop = [...tops].reverse().find((t) => t.loaded);
    check('12 a placeholder row is there from the first paint for a returning device', Boolean(before), JSON.stringify(tops.slice(0, 2)));
    check('12 Pick a public canvas moves 4 px or less (relative to the row) when the row resolves', before && afterTop && Math.abs(afterTop.rel - before.rel) <= 4, before && afterTop ? `${before.rel} -> ${afterTop.rel}; absolute ${before.abs} -> ${afterTop.abs}` : '');
    await out.close();
    await friend.close();
  }
  {
    const { page, context } = await phone({ id: 'gina', width: 1440, height: 900 });
    await page.goto(`${server.base}/`);
    await waitRow(page);
    const cols = await page.$eval('.jbi-grid', (g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
    check('7 four columns at 1440', cols === 4, String(cols));
    await page.locator('.jump-back-in').screenshot({ path: join(SHOTS, 'home-jump-back-in-row-1440.png') });
    await context.close();
  }
  // Item 12 for the cases where the expected count and the confirmed count differ: signed in with 1, 2 or 4
  // rooms (four placeholders were reserved), and a device whose stored rooms have mostly faded. Measured from
  // the masthead's bottom (main's first child), which holds whether or not the row stays.
  const probe = () => {
    window.__shift = [];
    const tick = () => {
      const h = document.getElementById('room-picks-title');
      // The masthead: main's first child, after the seasonal advent banner when there is one.
      const head = document.querySelector('#main-content > .curated-header') || document.querySelector('#main-content > :first-child');
      if (h && head) {
        window.__shift.push({
          rel: Math.round(h.getBoundingClientRect().top - head.getBoundingClientRect().bottom),
          row: Boolean(document.querySelector('.jump-back-in')),
          placeholders: document.querySelectorAll('.jbi-placeholder').length,
          cards: [...document.querySelectorAll('.jump-back-in .jbi-grid > li:not(.jbi-placeholder)')].filter((li) => li.getClientRects().length).length,
          // Rows of visible cards or placeholders (distinct tops).
          rows: new Set([...document.querySelectorAll('.jump-back-in .jbi-grid > li')].filter((li) => li.getClientRects().length).map((li) => Math.round(li.getBoundingClientRect().top))).size,
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const shiftOf = async (context, base, slowRoute) => {
    await context.addInitScript(probe);
    const page = await context.newPage();
    await page.route(slowRoute, async (route) => { await sleep(1500); await route.continue(); });
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4500);
    const tops = await page.evaluate(() => window.__shift);
    const first = tops.find((t) => t.placeholders > 0);
    const last = tops[tops.length - 1];
    return { first, last, moved: first && last ? last.rel - first.rel : null, page };
  };
  const enter = async (room, id) => {
    const client = new SimClient(server.ws, { room, name: `kid${id}`.slice(0, 20), token: jwt(id) });
    await client.connect({ timeoutMs: 8000 });
    await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
    await client.close();
  };
  const run = Math.random().toString(36).slice(2, 6);
  const accountsWith = [
    ['1 room', `one${run}`, ['MAIN']],
    ['2 rooms', `two${run}`, ['MAIN', 'DOODLE']],
    ['4 rooms', `four${run}`, ['MAIN', 'DOODLE', 'SPACE', 'OCEAN']],
    ['no rooms', `none${run}`, []],
  ];
  for (const [, id, codes] of accountsWith) for (const code of codes) await enter(code, id);
  for (const width of [W, 1440]) {
    for (const [label, id, codes] of accountsWith) {
      const mobile = width < 900;
      const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
      await context.addInitScript((rec) => { localStorage.setItem('pocketbase_auth', rec); }, sessionRecord(id));
      const { first, last, moved, page } = await shiftOf(context, server.base, '**/api/me/rooms');
      const shown = Math.min(codes.length, mobile ? 2 : 4);
      const detail = `${first ? first.placeholders : 0} placeholders in ${first ? first.rows : '?'} row(s) -> ${last ? last.cards : '?'} cards; ${first ? first.rel : '?'} -> ${last ? last.rel : '?'} px`;
      if (codes.length) {
        check(`12 signed in, ${label}, ${width}: one row of ${shown} card(s), Pick a public canvas moves 4 px or less`, first && first.rows === 1 && last && last.rows === 1 && last.cards === shown && Math.abs(moved) <= 4, detail);
      } else {
        // Spec 2.5: "collapsed if nothing is confirmed". The one case that still moves, by the one reserved row.
        check(`12 signed in, ${label}, ${width}: first visit on this device, one reserved row, which collapses when nothing is confirmed`, first && first.rows === 1 && last && !last.row, `${detail} (moved ${moved} px)`);
        // The device now remembers the account had no rooms: the next visit reserves nothing, so nothing moves.
        await page.close();
        const again = await shiftOf(context, server.base, '**/api/me/rooms');
        const tops = await again.page.evaluate(() => window.__shift);
        const rels = tops.map((t) => t.rel);
        check(`12 signed in, ${label}, ${width}: the next visit has no reserved row and Pick a public canvas moves 4 px or less`,
          tops.length > 0 && tops.every((t) => !t.row) && Math.max(...rels) - Math.min(...rels) <= 4, `${tops.length} frames, rel ${Math.min(...rels)}..${Math.max(...rels)} px`);
      }
      if (width === W && codes.length === 4) await page.screenshot({ path: join(SHOTS, `home-jump-back-in-four-${W}.png`) });
      await context.close();
    }
  }
  // D14 (focus round 1): the hint is per account, so accounts sharing a device do not flip it, and a row
  // that arrives after a "none" hint goes below Pick a public canvas, so that heading never moves down.
  for (const width of [W, 1440]) {
    const mobile = width < 900;
    const lateId = `late${width}${run}`;
    const sharedId = `shared${width}${run}`;
    const roomsId = `two${run}`; // has MAIN and DOODLE (above)
    const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce' });
    const records = Object.fromEntries([lateId, sharedId, roomsId].map((id) => [id, sessionRecord(id)]));
    await context.addInitScript((recs) => {
      const who = localStorage.getItem('__site_ui_account');
      if (who && recs[who]) localStorage.setItem('pocketbase_auth', recs[who]);
    }, records);
    await context.addInitScript(probe);
    const page = await context.newPage();
    await page.route('**/api/me/rooms', async (route) => { await sleep(1500); await route.continue(); });
    const homeAs = async (id) => {
      await page.goto(`${server.base}/about`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((who) => localStorage.setItem('__site_ui_account', who), id);
      await page.goto(`${server.base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(4500);
      const tops = await page.evaluate(() => window.__shift);
      const rels = tops.map((t) => t.rel);
      const where = await page.evaluate(() => {
        const row = document.querySelector('.jump-back-in');
        const picks = document.querySelector('.home-room-picks');
        if (!row || !picks) return 'no row';
        return row.compareDocumentPosition(picks) & 4 ? 'above' : 'below'; // 4: DOCUMENT_POSITION_FOLLOWING
      });
      const down = rels.length ? Math.max(...rels) - rels[0] : null;
      const spread = rels.length ? Math.max(...rels) - Math.min(...rels) : null;
      return { where, down, spread, detail: `${tops.length} frames, rel ${rels[0]} -> ${rels.at(-1)} (range ${Math.min(...rels)}..${Math.max(...rels)}), row ${where}` };
    };
    let r = await homeAs(lateId);
    check(`D14 ${width}: an account's first visit on this device never pushes Pick a public canvas down`, r.down != null && r.down <= 4, r.detail);
    r = await homeAs(lateId);
    check(`D14 ${width}: its next visit (no rooms) has no row and nothing moves`, r.where === 'no row' && r.spread <= 4, r.detail);
    await enter('MAIN', lateId);
    r = await homeAs(lateId);
    check(`D14 ${width}: the visit after its first room shows the row below Pick a public canvas, which moves 4 px or less`, r.where === 'below' && r.spread <= 4, r.detail);
    if (width === W) {
      await page.screenshot({ path: join(SHOTS, `home-jump-back-in-after-picks-${W}.png`), fullPage: false });
      await checkContrast('11 Jump back in row below Pick a public canvas', page, '.jump-back-in');
      check(`D14 ${W}: no horizontal scroll with the row below the picks`, await noHScroll(page));
    }
    r = await homeAs(lateId);
    check(`D14 ${width}: from the next visit the row is back after the masthead, 4 px or less`, r.where === 'above' && r.spread <= 4, r.detail);
    r = await homeAs(sharedId);
    check(`D14 ${width}: a second account (no rooms) on the same device never pushes the heading down`, r.down != null && r.down <= 4, r.detail);
    r = await homeAs(roomsId);
    check(`D14 ${width}: then an account with rooms signs in: row after the masthead, 4 px or less`, r.where === 'above' && r.spread <= 4, r.detail);
    r = await homeAs(sharedId);
    check(`D14 ${width}: back to the account with no rooms: its own hint holds, no row, nothing moves`, r.where === 'no row' && r.spread <= 4, r.detail);
    r = await homeAs(roomsId);
    check(`D14 ${width}: and back to the account with rooms: 4 px or less`, r.where === 'above' && r.spread <= 4, r.detail);
    const stored = await page.evaluate(() => localStorage.getItem('happypaint:jump-back-in:v1'));
    let hints = null;
    try { hints = JSON.parse(stored); } catch { hints = null; }
    check(`D14 ${width}: the device keeps one hint per account, under a tag and never the account id`,
      hints && Object.keys(hints).length === 3 && Object.values(hints).sort().join(',') === 'none,rooms,rooms'
        && ![lateId, sharedId, roomsId].some((id) => stored.includes(id)), stored);
    await context.close();
  }
  {
    // A device with three keyed rooms, two of them faded (codes the server no longer has).
    const plain = await plainServer();
    const ctx2 = await browser.newContext({ viewport: { width: W, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    await ctx2.addInitScript(() => {
      const key = 'happypaint:recent-rooms:v1';
      if (localStorage.getItem(key)) return;
      const faded = (code) => ({ code, title: null, ts: Date.now() - 86400000, watchName: 'kid', mentionKey: `faded-key-${code}` });
      localStorage.setItem(key, JSON.stringify([faded('FADED1'), faded('FADED2')]));
    });
    const seed = await ctx2.newPage();
    await visit(seed, plain.base, 'MAIN'); // the live entry on top of the two faded ones
    await seed.close();
    const { first, last, moved } = await shiftOf(ctx2, plain.base, '**/api/rooms/recent');
    check(`12 device with 3 stored rooms, 2 faded, ${W}: one card, Pick a public canvas moves 4 px or less`, first && first.placeholders === 3 && first.rows === 1 && last && last.cards === 1 && Math.abs(moved) <= 4,
      `${first ? first.placeholders : 0} placeholders in ${first ? first.rows : '?'} row(s) -> ${last ? last.cards : '?'} cards; ${first ? first.rel : '?'} -> ${last ? last.rel : '?'} px`);
    await ctx2.close();
    await plain.stop();
  }
  await server.stop();
}

const RUN = { contrast: partContrast, tray: partTray, news: partNews, rooms: partRooms, me: partMe, card: partCard, home: partHome };
try {
  for (const part of ALL_PARTS) {
    if (!PARTS.has(part)) continue;
    console.log(`\n== ${part} ==`);
    try {
      await RUN[part]();
    } catch (error) {
      console.error(error);
      check(`${part}: ran to the end`, false, String(error?.message || error).split('\n')[0]);
    }
    for (const s of [...servers]) await s.stop();
  }
} finally {
  await browser.close();
  pocketbase.close();
  for (const s of [...servers]) await s.stop();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed (${[...PARTS].join(', ')}; ${W} px); screenshots in ${SHOTS}`);
process.exit(failed ? 1 : 0);
