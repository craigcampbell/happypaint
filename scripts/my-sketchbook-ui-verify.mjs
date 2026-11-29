/* eslint-env node */
/* global window, document, localStorage, navigator, getComputedStyle, NodeFilter */
// My sketchbook in a real browser (docs/specs/sketchbook.md 16.3): the owner page and the
// /ist viewer at 375 x 667, 768 x 1024 and 1280 x 800, with screenshots, and the loading
// budget the owner asked for ("load 3 images in the background and slowly add more").
//
//   TMPDIR=/tmp/<short> node scripts/my-sketchbook-ui-verify.mjs [--sizes=375,768,1280] [--shots=<dir>]
//
// Everything runs in a scratch folder under the OS temp folder: one build of the studio that
// knows a mock account service (fake JWTs, never a real account), one server.js on a port the
// OS hands out, started with --import test/fixtures/openrouter-redirect.mjs so the image check
// talks to the mock below and any other outside request throws. Books are seeded on disk
// through the server's own store before the server starts. Keep TMPDIR short: Chrome aborts
// with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { build } from 'vite';

import { ADMIN_KEY, ModWatchClient } from '../test/harness/botsServer.mjs';
import { jpegWithGps } from '../test/fixtures/sketchbookImages.mjs';
import { MY_SKETCHBOOK_CONSENT_VERSION, currentCheckKey, currentNameKey, emptyCheck } from '../server/mySketchbook.js';
import { createMySketchbookStore } from '../server/mySketchbookStore.js';
import { processSketchbookImage } from '../server/mySketchbookImages.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const ALL_SIZES = [
  { name: '375', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true },
  { name: '768', viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true },
  { name: '1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
];
const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const SIZES = args.sizes ? ALL_SIZES.filter((size) => String(args.sizes).split(',').includes(size.name)) : ALL_SIZES;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
async function until(test, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

const TMP = mkdtempSync(join(tmpdir(), 'msbui-'));
if (!resolve(TMP).startsWith(resolve(tmpdir()))) throw new Error('scratch folder escaped the temp folder');
const SHOTS = typeof args.shots === 'string' ? resolve(args.shots) : join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

// ---- Mock PocketBase (fake JWTs) and mock OpenRouter (allows, after a short think) ----
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
const idOf = (token) => {
  try { return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id; } catch { return null; }
};
const pocketbase = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh') {
    const id = idOf(req.headers.authorization);
    if (id) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ token: req.headers.authorization, record: { id, name: `Tester ${id}`, email: `${id}@example.test`, verified: true } }));
    }
    return res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
  }
  if (req.url === '/api/collections/users/auth-methods') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ oauth2: { providers: [] } }));
  // The studio's cloud sync lists the account's saved snapshots: none here.
  if (req.method === 'GET' && /^\/api\/collections\/[a-z_]+\/records/.test(req.url)) {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ page: 1, perPage: 1000, totalItems: 0, totalPages: 0, items: [] }));
  }
  return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
});
const routerCalls = [];
const openrouter = http.createServer(async (req, res) => {
  for await (const chunk of req) void chunk;
  routerCalls.push(Date.now());
  await sleep(2200); // long enough to see "Checking…"
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"v":"allow","c":"none"}' } }], usage: { cost: 0.0003 } }));
});

// ---- Seeded books ----
const PALETTE = ['#ff587a', '#7c4dff', '#22c7b8', '#ffd83d', '#0878d1', '#ff675c', '#2f7a3a', '#f28c28'];
async function drawingPng(n, w = 1200, h = 900) {
  const c = (i) => PALETTE[(n + i) % PALETTE.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <rect width="100%" height="100%" fill="#fffdf6"/>
    <circle cx="${w * 0.78}" cy="${h * 0.24}" r="${h * 0.12}" fill="${c(3)}" stroke="#222" stroke-width="8"/>
    <path d="M${w * 0.1} ${h * 0.85} Q ${w * 0.3} ${h * 0.55} ${w * 0.5} ${h * 0.8} T ${w * 0.9} ${h * 0.78}" fill="none" stroke="${c(0)}" stroke-width="26" stroke-linecap="round"/>
    <rect x="${w * 0.18}" y="${h * 0.38}" width="${w * 0.26}" height="${h * 0.3}" fill="${c(1)}" stroke="#222" stroke-width="8"/>
    <path d="M${w * 0.15} ${h * 0.4} L ${w * 0.31} ${h * 0.2} L ${w * 0.47} ${h * 0.4} Z" fill="${c(2)}" stroke="#222" stroke-width="8" stroke-linejoin="round"/>
    <text x="${w * 0.62}" y="${h * 0.66}" font-family="sans-serif" font-weight="900" font-size="${h * 0.3}" fill="${c(4)}" stroke="#222" stroke-width="6">${n}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

// pages: [{ title, caption, visibility, state: 'live'|'private'|'blocked'|'waiting', w, h }]
async function seedBook(dataDir, profileId, handle, pages, { title = '' } = {}) {
  const store = createMySketchbookStore({ dataDir, log: { log() {}, warn() {} } });
  const book = store.create(profileId);
  store.claimHandle(book, handle);
  book.title = title;
  book.consent = { v: MY_SKETCHBOOK_CONSENT_VERSION, at: Date.now() };
  book.nameCheck = { ...book.nameCheck, state: 'passed', key: currentNameKey(book), model: 'seed', at: Date.now() };
  const imageIds = [];
  let n = 0;
  for (const spec of pages) {
    n += 1;
    const processed = await processSketchbookImage(await drawingPng(n, spec.w, spec.h), { declaredType: 'image/jpeg' });
    const imageId = store.newImageId();
    store.writeImageFiles(imageId, processed.variants);
    const v = processed.variants;
    const page = {
      id: store.newPageId(), kind: spec.kind || (n % 3 ? 'upload' : 'art'), source: { artId: null },
      image: { id: imageId, sha256: processed.sha256, w: v.full.w, h: v.full.h, bytes: processed.bytes, variants: { full: [v.full.w, v.full.h], view: [v.view.w, v.view.h], thumb: [v.thumb.w, v.thumb.h] } },
      title: spec.title || '', caption: spec.caption || '', visibility: spec.state === 'private' ? 'private' : 'public', check: emptyCheck(),
      moderation: { hidden: false, held: false, at: null, reporters: {} }, createdAt: Date.UTC(2026, 10, n % 28 + 1), updatedAt: Date.now(),
    };
    const key = currentCheckKey(page);
    if (spec.state === 'live') page.check = { ...emptyCheck(), state: 'passed', key, by: 'check', category: 'none', at: Date.now() };
    if (spec.state === 'blocked') page.check = { ...emptyCheck(), state: 'blocked', key, by: 'check', category: 'person', reason: 'person', at: Date.now() };
    if (spec.state === 'waiting') page.check = { ...emptyCheck(), state: 'unavailable', key, reason: 'provider', tries: 1, retryAt: Date.now() + 3_600_000, firstAt: Date.now() };
    book.pages.push(page);
    imageIds.push(imageId);
  }
  store.save(book);
  store.stop();
  return { imageIds };
}

// ---- Build and server ----
async function buildRuntime(pbUrl) {
  const runtime = join(TMP, 'runtime');
  const envDir = join(TMP, 'env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${pbUrl}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src', 'test']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'),
    logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] },
    build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}

async function startServer(runtime, dataDir, env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', FIXTURE, 'server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, ADMIN_KEY, AUTO_CLOSE: 'off', ROOM_BOTS: 'off',
      POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', CHAT_CHECK_OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '',
      SKETCHBOOK_ENABLED: 'true', SKETCHBOOK_CHECK_OPENROUTER_API_KEY: 'ui-verify-fake-key', SKETCHBOOK_CHECK_SECOND_MODEL: '',
      // The site nav asks for these on every account page; on, they answer instead of a 503.
      INBOX_ENABLED: 'true', FRIEND_MESSAGES_ENABLED: 'true',
      PUBLIC_ORIGIN: 'https://drawesome.art',
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output.slice(-2000)}`);
    try { return (await fetch(`${base}/healthz`)).ok; } catch { return false; }
  }, 'the server to start', 30_000);
  return {
    base, ws: `ws://127.0.0.1:${port}`, output: () => output,
    async stop() {
      if (child.exitCode === null && !child.signalCode) {
        const gone = once(child, 'exit');
        child.kill('SIGTERM');
        await Promise.race([gone, sleep(10_000)]);
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }
    },
  };
}

// ---- Browser helpers ----
let browser;
let server;
const contexts = [];
const consoleErrors = [];
const EXPECTED_404 = /\/api\/sketchbook\/u\/nobody_here|\/api\/sketchbook\/u\/[a-z0-9_]+$/;
async function newPage(size, { id = null, init = null, reducedMotion = 'no-preference', scale = 0 } = {}) {
  const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch, reducedMotion, ...(scale ? { deviceScaleFactor: scale } : {}) });
  contexts.push(context);
  if (id) {
    const token = jwt(id);
    await context.addInitScript(([tok, who]) => {
      localStorage.setItem('pocketbase_auth', JSON.stringify({ token: tok, record: { id: who, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${who}`, email: `${who}@example.test` } }));
    }, [token, id]);
  }
  if (init) await context.addInitScript(init);
  // The moment the viewer first enters its idle phase, stamped in the page itself.
  await context.addInitScript(() => {
    window.__msbIdleAt = 0;
    const watch = () => {
      const seen = () => {
        const root = document.querySelector('.msb-viewer');
        if (!window.__msbIdleAt && root?.getAttribute('data-preload-phase') === 'idle') window.__msbIdleAt = Date.now();
      };
      new window.MutationObserver(seen).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-preload-phase'], childList: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const url = msg.location()?.url || '';
    if (/Failed to load resource/.test(msg.text()) && EXPECTED_404.test(url)) return;
    consoleErrors.push(`${size.name}: ${msg.text()} ${url}`);
  });
  return { context, page, errors };
}
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
// How many lines the first `needle` inside the element is drawn on (across text nodes and <wbr>).
function linesOf(locator, needle) {
  return locator.evaluate((el, find) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = '';
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ n, at: text.length }); text += n.data; }
    const start = text.indexOf(find);
    if (start < 0) return { text, lines: 0 };
    const pos = (i, end) => {
      const hit = nodes.find((x) => (end ? i > x.at && i <= x.at + x.n.data.length : i >= x.at && i < x.at + x.n.data.length));
      return [hit.n, i - hit.at];
    };
    const range = document.createRange();
    range.setStart(...pos(start, false));
    range.setEnd(...pos(start + find.length, true));
    const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
    return { text, lines: tops.size };
  }, needle);
}
async function smallTargets(page, selector) {
  return page.locator(selector).evaluateAll((nodes) => nodes.filter((n) => n.offsetParent !== null).map((n) => {
    const r = n.getBoundingClientRect();
    return { text: (n.textContent || n.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height), w: Math.round(r.width) };
  }).filter((r) => r.h < 44 || r.w < 44));
}
const api = (path, { id, method = 'GET', body, raw, type } = {}) => fetch(server.base + path, {
  method,
  headers: { ...(id ? { authorization: `Bearer ${jwt(id)}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': type } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...(raw ? { body: raw } : {}),
});

// Records every /api/sketchbook/img/ request with when it started and finished, and the phase.
function imageLog(page) {
  const log = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/sketchbook/img/')) return;
    log.push({ path, at: Date.now(), done: null, request });
  });
  const finish = (request) => { const e = log.find((x) => x.request === request && x.done === null); if (e) e.done = Date.now(); };
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  return log;
}

// ---- Scenarios ----
let seeded;

async function viewerCover(size) {
  const tag = `viewer ${size.name}`;
  const { page, errors } = await newPage(size);
  const log = imageLog(page);
  let bookAt = 0;
  page.on('response', (r) => { if (new URL(r.url()).pathname === '/api/sketchbook/u/sunny_otter_42') bookAt = Date.now(); });
  await page.goto(`${server.base}/ist?=sunny_otter_42`);
  await page.waitForSelector('.msb-cover');
  await until(async () => (await page.evaluate(() => window.__msbIdleAt)) > 0, 'the idle phase', 10_000);
  const idleAt = await page.evaluate(() => window.__msbIdleAt);
  const initial = log.filter((e) => e.at < idleAt);
  const pageOf = (path) => seeded.ann.imageIds.findIndex((id) => path.includes(id)) + 1;
  const initialPages = initial.map((e) => pageOf(e.path));
  check(`${tag}: from the cover at most 3 pictures before the idle phase`, initial.length <= 3 && initialPages.every((n) => n >= 1 && n <= 3), `pages ${initialPages}`);
  check(`${tag}: the first wave came within 1000 ms of the book`, initial.every((e) => e.at - bookAt < 1000), initial.map((e) => e.at - bookAt).join(','));
  check(`${tag}: no picture asked twice in the first wave`, new Set(initial.map((e) => e.path)).size === initial.length);
  check(`${tag}: no thumbnails before Go to page`, !log.some((e) => e.path.endsWith('/thumb')));
  // The idle phase on desktop, untouched: more pages come, one at a time, never two idle loads out.
  if (size.name === '1280') {
    const before = log.length;
    await sleep(10_000);
    const idle = log.filter((e) => e.at >= idleAt && !e.path.endsWith('/thumb'));
    const spacing = idle.slice(1).map((e, i) => e.at - idle[i].at);
    let maxOut = 0;
    for (const e of idle) maxOut = Math.max(maxOut, idle.filter((o) => o.at <= e.at && (o.done === null || o.done > e.at)).length);
    check(`${tag}: after 10 s idle more pages have loaded`, log.length > before + 3, `${before} -> ${log.length}`);
    check(`${tag}: idle loads come at most one per 1.2 s`, spacing.every((ms) => ms >= 1150), spacing.join(','));
    check(`${tag}: never more than 2 idle loads in flight`, maxOut <= 2, String(maxOut));
    const asked = idle.map((e) => pageOf(e.path));
    check(`${tag}: idle loads walk ahead, nearest first`, asked.every((n, i) => i === 0 || n > asked[i - 1]) && asked.every((n) => n <= 10), `pages ${asked}`);
  }
  await shot(page, `viewer-cover-${size.name}`);
  check(`${tag}: no sideways scroll on the cover`, (await sideways(page)) <= 0);
  const small = size.name === '375' ? await smallTargets(page, '.msb-viewer button:not([disabled]), .msb-viewer a') : [];
  check(`${tag}: every control at least 44 px`, small.length === 0, JSON.stringify(small));
  check(`${tag}: visitors get "Start your own sketchbook" and no owner buttons`,
    (await page.getByText('Start your own sketchbook').count()) >= 1 && (await page.getByText('Draw on this page').count()) === 0 && (await page.locator('.msb-owner-banner').count()) === 0);
  check(`${tag}: a private page never shows`, (await page.content()).includes('A private one') === false);

  // Turn the page: swipe on phones, ArrowRight on desktop, the Next button on the tablet.
  const historyBefore = await page.evaluate(() => window.history.length);
  if (size.name === '375') {
    const box = await page.locator('.msb-book').boundingBox();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.52, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.52, { steps: 4 });
    await page.mouse.up();
  } else if (size.name === '1280') {
    await page.keyboard.press('ArrowRight');
  } else {
    await page.locator('.msb-pagebar-btn').last().click();
  }
  await until(async () => (await page.locator('.msb-sr').textContent()) === 'Page 1 of 30', 'page 1');
  await page.waitForSelector('.msb-page-img');
  check(`${tag}: the turn reached page 1 and the address says so`, new URL(page.url()).search === '?=sunny_otter_42&p=1');
  await page.locator('.msb-pagebar-btn').last().click();
  await until(async () => (await page.locator('.msb-sr').textContent()) === 'Page 2 of 30', 'page 2');
  check(`${tag}: "Page 2 of 30" and ?=…&p=2 with no new history entry`, new URL(page.url()).search === '?=sunny_otter_42&p=2' && (await page.evaluate(() => window.history.length)) === historyBefore);
  await page.waitForSelector('.msb-page-img');
  await sleep(350);
  await shot(page, `viewer-page-${size.name}`);
  check(`${tag}: no sideways scroll on a page`, (await sideways(page)) <= 0);

  // Go to page: thumbnails load only now.
  await page.locator('.msb-pagebar-count').click();
  await page.waitForSelector('.msb-goto-grid img');
  await sleep(500);
  check(`${tag}: thumbnails load once Go to page opens`, log.some((e) => e.path.endsWith('/thumb')));
  // Focus round 2, FV1-PRE1: only the thumbnails in the dialog's view (and a row or so ahead)
  // load, not the whole grid; scrolling the dialog brings the rest.
  const thumbsAsked = () => new Set(log.filter((e) => e.path.endsWith('/thumb')).map((e) => e.path)).size;
  const nearView = await page.evaluate(() => {
    const panel = document.querySelector('.msb-goto').getBoundingClientRect();
    return [...document.querySelectorAll('.msb-goto-thumb')].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.bottom > panel.top - 200 && r.top < panel.bottom + 200;
    }).length;
  });
  check(`${tag}: Go to page asks only for the thumbnails near its view`, thumbsAsked() <= nearView, `${thumbsAsked()} asked, ${nearView} near the view`);
  const askedFirst = thumbsAsked();
  if (askedFirst < seeded.ann.imageIds.length) { // some thumbnails still wait further down
    await page.evaluate(() => { const panel = document.querySelector('.msb-goto'); panel.scrollTop = panel.scrollHeight; });
    await until(async () => thumbsAsked() > askedFirst, 'the thumbnails further down', 8000).catch(() => {});
    check(`${tag}: scrolling Go to page loads the thumbnails further down`, thumbsAsked() > askedFirst, `${askedFirst} -> ${thumbsAsked()}`);
  }
  await page.evaluate(() => { document.querySelector('.msb-goto').scrollTop = 0; });
  await shot(page, `viewer-goto-${size.name}`);
  await page.locator('.msb-goto-field input').fill('20');
  await page.locator('.msb-goto-form button[type=submit]').click();
  await until(async () => (await page.locator('.msb-sr').textContent()) === 'Page 20 of 30', 'page 20');
  check(`${tag}: Go to page jumps`, new URL(page.url()).search === '?=sunny_otter_42&p=20');

  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.context().close();
}

async function viewerDeepLink(size) {
  const tag = `viewer p=12 ${size.name}`;
  const { page } = await newPage(size);
  const log = imageLog(page);
  await page.goto(`${server.base}/ist?=sunny_otter_42&p=12`);
  await page.waitForSelector('.msb-page-art');
  await until(async () => (await page.evaluate(() => window.__msbIdleAt)) > 0, 'the idle phase', 10_000);
  const idleAt = await page.evaluate(() => window.__msbIdleAt);
  const pages = log.filter((e) => e.at < idleAt).map((e) => seeded.ann.imageIds.findIndex((id) => e.path.includes(id)) + 1);
  check(`${tag}: at most current + 3 before the idle phase (12 to 15)`, pages.length <= 4 && pages.every((n) => n >= 12 && n <= 15), `pages ${pages}`);
  await page.context().close();
}

async function lowMemory(size) {
  const tag = `viewer low memory ${size.name}`;
  const { page } = await newPage(size, { init: () => { Object.defineProperty(navigator, 'deviceMemory', { get: () => 1 }); } });
  const log = imageLog(page);
  await page.goto(`${server.base}/ist?=sunny_otter_42&p=5`);
  await page.waitForSelector('.msb-page-art');
  await sleep(6000);
  const pageOf = (path) => seeded.ann.imageIds.findIndex((id) => path.includes(id)) + 1;
  const asked = log.filter((e) => e.path.endsWith('/view') || e.path.endsWith('/full')).map((e) => pageOf(e.path));
  check(`${tag}: never a page more than 3 ahead`, asked.every((n) => n <= 8), `pages ${asked}`);
  await page.context().close();
}

async function viewerMissing(size) {
  const { page } = await newPage(size);
  await page.goto(`${server.base}/ist?=nobody_here`);
  await page.waitForSelector('.msb-missing h1');
  check(`missing ${size.name}: "This sketchbook isn't here"`, (await page.locator('.msb-missing h1').textContent()).includes('isn’t here'));
  await shot(page, `viewer-missing-${size.name}`);
  check(`missing ${size.name}: no sideways scroll`, (await sideways(page)) <= 0);
  await page.context().close();
}

async function ownerOnViewer(size) {
  const tag = `owner viewer ${size.name}`;
  const { page, errors } = await newPage(size, { id: 'ann' });
  await page.goto(`${server.base}/ist?=sunny_otter_42&p=3`);
  await page.waitForSelector('.msb-owner-banner');
  await page.waitForSelector('.msb-page-img');
  await sleep(300);
  await shot(page, `viewer-owner-${size.name}`);
  check(`${tag}: owner banner, Draw on this page, no Report`, (await page.getByText('Draw on this page').count()) === 1 && (await page.getByText('Report this page').count()) === 0);
  if (size.name === '1280') {
    // Draw on this page -> a private room that receives the page as one image op.
    const sent = [];
    page.on('websocket', (ws) => ws.on('framesent', (frame) => { if (String(frame.payload).includes('"kind":"image"')) sent.push(frame.payload.length); }));
    await page.getByText('Draw on this page').click();
    await page.getByText('Private room').click();
    await page.waitForURL(/\/join\/[A-Z0-9]+/);
    await until(async () => sent.length >= 1, 'the image op', 20_000);
    const code = new URL(page.url()).pathname.split('/')[2];
    const watch = new ModWatchClient(server.ws, { room: code });
    await watch.connect();
    const history = await watch.waitFor((m) => m.type === 'history', { timeoutMs: 8000 });
    const images = (history.history || history.ops || []).filter((op) => op.kind === 'image');
    check(`${tag}: Draw on this page opened a private room with exactly one image op`, sent.length === 1 && images.length === 1, `sent ${sent.length}, stored ${images.length}`);
    check(`${tag}: the history state was cleared (a reload never stamps twice)`, (await page.evaluate(() => window.history.state?.sketchbookPage)) == null);
    await sleep(800);
    await shot(page, `draw-on-page-${size.name}`);
    await watch.close();
  }
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.context().close();
}

// Focus round 2, FV1-F1b: keyboard focus never lands under the stuck page bar. Tabbing to the
// controls under the page scrolls each one up above the bar (scroll-padding-bottom).
async function tabClearOfBar(page, tag, who) {
  // Start from the top bar's home link, so Tab walks down the page from the top.
  await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.msb-home')?.focus(); });
  for (const control of who ? ['Draw on this page', 'Share this picture'] : ['Report this page']) {
    let state = null;
    for (let i = 0; i < 40 && !state; i += 1) {
      await page.keyboard.press('Tab');
      state = await page.evaluate((text) => (document.activeElement?.textContent?.trim() === text ? true : null), control);
    }
    await sleep(250);
    const seen = await page.evaluate(() => {
      const r = document.activeElement.getBoundingClientRect();
      const bar = document.querySelector('.msb-pagebar').getBoundingClientRect();
      return { control: [Math.round(r.top), Math.round(r.bottom)], bar: [Math.round(bar.top), Math.round(bar.bottom)], vh: window.innerHeight };
    });
    check(`${tag}: Tab to "${control}" brings it out from under the bar`, Boolean(state) && seen.control[0] >= 0 && seen.control[1] <= seen.bar[0], JSON.stringify(seen));
  }
  await page.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur?.(); });
  await sleep(150);
}

// Focus fixer V2-F1: the page bar (Prev / Page x of N / Next) is on screen without scrolling,
// like the pages of a real sketchbook: on a portrait page, for visitors and for the owner
// (whose banner pushes the book down), after a turn, and it never covers the page itself.
// Scrolled to the very end it sits under the page text again, so nothing hides behind it.
async function pageBarInView(size) {
  for (const who of [null, 'ann']) {
    const tag = `page bar ${size.name} ${who ? 'owner' : 'visitor'}`;
    const { page, errors } = await newPage(size, { id: who });
    await page.goto(`${server.base}/ist?=sunny_otter_42&p=3`); // page 3 is portrait (900 x 1200)
    if (who) await page.waitForSelector('.msb-owner-banner');
    await page.waitForSelector('.msb-page-img');
    await sleep(400);
    const measure = () => page.evaluate(() => {
      const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom)] : null; };
      return { bar: box('.msb-pagebar'), sheet: box('.msb-sheet'), vh: window.innerHeight, scrolled: Math.round(window.scrollY), text: document.querySelector('.msb-pagebar-count')?.textContent };
    });
    const onScreen = (m) => Boolean(m.bar) && m.bar[0] >= 0 && m.bar[1] <= m.vh;
    const portrait = await measure();
    check(`${tag}: on a portrait page the bar is on screen without scrolling`, portrait.scrolled === 0 && onScreen(portrait), JSON.stringify(portrait));
    check(`${tag}: the bar never covers the page`, Boolean(portrait.sheet && portrait.bar) && portrait.sheet[1] <= portrait.bar[0], JSON.stringify(portrait));
    await shot(page, `pagebar-${who ? 'owner' : 'visitor'}-${size.name}`);
    await tabClearOfBar(page, `${tag} page 3`, who);
    await page.locator('.msb-pagebar-btn').last().click({ timeout: 5000 });
    await until(async () => (await page.locator('.msb-sr').textContent()) === 'Page 4 of 30', 'page 4');
    await sleep(350);
    const landscape = await measure();
    check(`${tag}: after Next the bar is still on screen and says Page 4 of 30`, landscape.scrolled === 0 && onScreen(landscape) && /Page 4 of 30/.test(landscape.text || ''), JSON.stringify(landscape));
    await tabClearOfBar(page, `${tag} page 4`, who);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await sleep(250);
    const lastControl = who ? 'Share this picture' : 'Report this page';
    const clear = await page.getByText(lastControl, { exact: true }).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit) && (hit === el || el.contains(hit));
    });
    check(`${tag}: scrolled to the end, "${lastControl}" is not under the bar`, clear);
    check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await page.context().close();
  }
}

// Focus round 2, FV1-F1a: a phone on its side (667 x 375) and a wide phone on its side (844 x 390,
// the tablet-landscape tier): the sticky page bar is on screen and never covers the bottom of a
// tall, square or wide page, for visitors and for the owner (whose banner pushes the book down).
// The shapes are dana's three live pages: portrait 900 x 1300, square 1000 x 1000, wide 1600 x 900.
const SHORT_LANDSCAPE = [
  { name: '667x375', viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true },
  { name: '844x390', viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true },
];
async function pageBarShortLandscape() {
  for (const size of SHORT_LANDSCAPE) for (const who of [null, 'dana']) {
    const tag = `page bar ${size.name} ${who ? 'owner' : 'visitor'}`;
    const { page, errors } = await newPage(size, { id: who });
    for (const [n, shape] of [[1, 'tall'], [2, 'square'], [3, 'wide']]) {
      await page.goto(`${server.base}/ist?=tidy_maple_31&p=${n}`);
      if (who) await page.waitForSelector('.msb-owner-banner');
      await page.waitForSelector('.msb-page-img');
      await sleep(400);
      const m = await page.evaluate(() => {
        const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? [Math.round(r.top), Math.round(r.bottom), Math.round(r.width)] : null; };
        return { bar: box('.msb-pagebar'), sheet: box('.msb-sheet'), img: box('.msb-page-img'), vh: window.innerHeight, scrolled: Math.round(window.scrollY),
          side: document.documentElement.scrollWidth - window.innerWidth };
      });
      check(`${tag} ${shape}: the bar is on screen without scrolling`, m.scrolled === 0 && Boolean(m.bar) && m.bar[0] >= 0 && m.bar[1] <= m.vh, JSON.stringify(m));
      check(`${tag} ${shape}: the bar covers neither the page nor the picture`, Boolean(m.sheet && m.img && m.bar) && m.sheet[1] <= m.bar[0] && m.img[1] <= m.bar[0], JSON.stringify(m));
      check(`${tag} ${shape}: the picture is not shrunk to a stamp`, Boolean(m.img) && m.img[1] - m.img[0] >= 120 && m.img[2] >= 100, JSON.stringify(m.img));
      check(`${tag} ${shape}: no sideways scroll`, m.side <= 0, String(m.side));
      await shot(page, `pagebar-${shape}-${who ? 'owner' : 'visitor'}-${size.name}`);
    }
    check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await page.context().close();
  }
}

// Focus fixer V2-S1: on a dense screen the viewer still loads only the 1024 px copy the image
// check saw (the 2048 px copy is never public), and the owner's Share takes the full copy from
// the owner's own route, never from /api/sketchbook/img/.../full.
async function denseScreen(size) {
  const tag = `dense screen ${size.name}`;
  const visitor = await newPage(size, { scale: 3 });
  const log = imageLog(visitor.page);
  await visitor.page.goto(`${server.base}/ist?=sunny_otter_42&p=3`);
  await visitor.page.waitForSelector('.msb-page-img');
  await visitor.page.locator('.msb-pagebar-btn').last().click();
  await until(async () => (await visitor.page.locator('.msb-sr').textContent()) === 'Page 4 of 30', 'page 4');
  await sleep(1200);
  const views = log.filter((e) => e.path.endsWith('/view')).length;
  const fulls = log.filter((e) => e.path.endsWith('/full')).length;
  check(`${tag}: a visitor at 3x loads the checked 1024 px copy and never /full`, views >= 2 && fulls === 0, `view ${views}, full ${fulls}`);
  check(`${tag}: visitor, no page errors`, visitor.errors.length === 0, visitor.errors.join(' | '));
  await visitor.page.context().close();
  const owner = await newPage(size, { id: 'ann', scale: 3 });
  const asked = [];
  owner.page.on('request', (request) => asked.push(new URL(request.url())));
  await owner.page.goto(`${server.base}/ist?=sunny_otter_42&p=3`);
  await owner.page.waitForSelector('.msb-page-img');
  await owner.page.getByText('Share this picture', { exact: true }).click();
  const ownFull = (u) => /^\/api\/sketchbook\/me\/pages\/pg_[A-Za-z0-9_-]+\/image$/.test(u.pathname) && u.searchParams.get('v') === 'full';
  const publicFull = (u) => u.pathname.startsWith('/api/sketchbook/img/') && u.pathname.endsWith('/full');
  await until(async () => asked.some(ownFull) || asked.some(publicFull), 'the share picture', 8000).catch(() => {});
  await sleep(400);
  check(`${tag}: the owner's Share takes the full copy from the owner route, never /img/.../full`,
    asked.some(ownFull) && !asked.some(publicFull));
  await shot(owner.page, `share-owner-dense-${size.name}`);
  check(`${tag}: owner, no page errors`, owner.errors.length === 0, owner.errors.join(' | '));
  await owner.page.context().close();
}

async function ownerFlow(size) {
  const tag = `owner ${size.name}`;
  const who = `bob${size.name}`;
  const { page, errors } = await newPage(size, { id: who });
  await page.goto(`${server.base}/me/sketchbook`);
  await page.waitForSelector('.msb-chip');
  await shot(page, `owner-handle-step-${size.name}`);
  check(`${tag}: no sideways scroll on the name step`, (await sideways(page)) <= 0);
  const small = size.name === '375' ? await smallTargets(page, '.msb-owner-main button:not([disabled]), .msb-owner-main a') : [];
  check(`${tag}: name step controls at least 44 px`, small.length === 0, JSON.stringify(small));
  await page.getByRole('button', { name: 'Type my own' }).click();
  await page.locator('.msb-handle-own input').fill(`bob_draws_${size.name.slice(0, 2)}`);
  await until(async () => (await page.locator('.msb-handle-check').textContent()).includes('free'), 'the name check');
  const preview = await linesOf(page.locator('.msb-handle-preview strong'), `ist?=bob_draws_${size.name.slice(0, 2)}`);
  check(`${tag}: the name step keeps "ist?=<name>" on one line`, preview.lines === 1, JSON.stringify(preview));
  await page.getByRole('button', { name: 'Use this name' }).click();
  await page.waitForSelector('.msb-big-add');
  await shot(page, `owner-empty-${size.name}`);
  check(`${tag}: the empty book offers both ways to add`, (await page.getByText('Add a photo of a drawing').count()) === 1 && (await page.getByText('Add from my saved art').count()) === 1);
  // Upload a JPEG with GPS EXIF; hold the request so the Loader can be seen.
  await page.route('**/api/sketchbook/me/uploads', async (route) => { await sleep(1500); await route.continue(); });
  const file = join(TMP, `gps-${size.name}.jpg`);
  writeFileSync(file, await jpegWithGps(1600, 1200));
  await page.locator('[data-testid=msb-choose]').setInputFiles(file);
  await page.waitForSelector('.msb-upload-progress');
  await page.locator('.msb-upload-progress').scrollIntoViewIfNeeded();
  await shot(page, `owner-uploading-${size.name}`);
  await page.waitForSelector('.msb-card');
  const book = await (await api('/api/sketchbook/me', { id: who })).json();
  const pageId = book.book.pages[0].id;
  const own = Buffer.from(await (await api(`/api/sketchbook/me/pages/${pageId}/image?v=full`, { id: who })).arrayBuffer());
  check(`${tag}: the uploaded page has no EXIF or GPS`, !own.includes(Buffer.from('Exif')) && !own.includes(Buffer.from('GPS')) && (await sharp(own).metadata()).exif === undefined);
  check(`${tag}: the new page is private`, (await page.locator('.msb-card .msb-pill').first().textContent()) === 'Private');
  // Public: the one-time consent, then Checking…, then Public.
  await page.locator('.msb-card .msb-switch').first().click();
  await page.waitForSelector('.msb-consent-list');
  await shot(page, `owner-consent-${size.name}`);
  await page.getByRole('button', { name: /13 or older/ }).click();
  await until(async () => (await page.locator('.msb-card .msb-pill').first().textContent()) === 'Checking…', 'Checking…');
  await shot(page, `owner-checking-${size.name}`);
  await until(async () => (await page.locator('.msb-card .msb-pill').first().textContent()) === 'Public', 'Public', 25_000);
  check(`${tag}: consent -> Checking… -> Public`, true);
  check(`${tag}: no sideways scroll on the book`, (await sideways(page)) <= 0);
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.context().close();
}

async function ownerList(size) {
  const tag = `owner list ${size.name}`;
  const { page, errors } = await newPage(size, { id: 'cara' });
  await page.goto(`${server.base}/me/sketchbook`);
  await page.waitForSelector('.msb-card');
  await until(async () => (await page.locator('.msb-card-thumb img').count()) >= 2, 'thumbnails');
  const pills = await page.locator('.msb-pill').allTextContents();
  check(`${tag}: Private, Public, Waiting and Can't-be-public pills`, ['Private', 'Public', 'Waiting for the check', 'Can’t be public'].every((p) => pills.includes(p)), pills.join(', '));
  // Fixer D2: the share link never breaks inside "ist?=<name>" (nor inside the site name).
  const linkBox = page.locator('.msb-owner-link code');
  const linkParts = [await linesOf(linkBox, 'drawesome.art/'), await linesOf(linkBox, 'ist?=brave_comet_17')];
  check(`${tag}: "Your link" keeps drawesome.art/ and ist?=<name> each on one line`, linkParts.every((l) => l.lines === 1), JSON.stringify(linkParts));
  // Fixer D3: the switch has one fixed label; the pill alone says Public or Private.
  const labels = await page.locator('.msb-card').evaluateAll((cards) => cards.map((c) => ({
    pill: c.querySelector('.msb-pill')?.textContent.trim(), label: c.querySelector('.msb-switch')?.textContent.trim(), on: c.querySelector('.msb-switch')?.getAttribute('aria-checked'),
  })));
  check(`${tag}: the switch says "Show to visitors" and never repeats the pill`, labels.length >= 6 && labels.every((l) => l.label === 'Show to visitors' && l.label !== l.pill), JSON.stringify(labels));
  // Fixer D1: every thumbnail, portrait pages too, is drawn whole inside its box.
  const fits = [];
  for (const thumb of await page.locator('.msb-card-thumb').all()) {
    await thumb.scrollIntoViewIfNeeded();
    // The page picture is the box's own child (the Loader's logo sits deeper while it loads).
    const picture = thumb.locator(':scope > img');
    await picture.waitFor({ timeout: 10_000 });
    await until(() => picture.evaluate((img) => img.complete && img.naturalWidth > 0), 'a thumbnail to decode');
    fits.push(await thumb.evaluate((box) => {
      const img = box.querySelector(':scope > img');
      const b = box.getBoundingClientRect();
      const r = img.getBoundingClientRect();
      // The picture as object-fit: contain draws it inside the img box.
      const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      const left = r.left + (r.width - dw) / 2;
      const top = r.top + (r.height - dh) / 2;
      const inside = left >= b.left - 0.5 && top >= b.top - 0.5 && left + dw <= b.right + 0.5 && top + dh <= b.bottom + 0.5;
      return { inside, box: [Math.round(b.width), Math.round(b.height)], drawn: [Math.round(dw), Math.round(dh)], natural: [img.naturalWidth, img.naturalHeight] };
    }));
  }
  const portrait = fits.filter((f) => f.natural[1] > f.natural[0]);
  check(`${tag}: every page thumbnail is drawn whole inside its box (portrait too)`, fits.length >= 6 && portrait.length >= 1 && fits.every((f) => f.inside), JSON.stringify(fits));
  check(`${tag}: thumbnails stay at most 280 px tall and portrait ones are not shrunk to a stamp`, fits.every((f) => f.box[1] <= 281) && portrait.every((f) => f.drawn[1] >= 200), JSON.stringify(fits));
  await page.locator('.msb-card').last().scrollIntoViewIfNeeded(); // "Tall tree", the portrait page
  await shot(page, `owner-portrait-card-${size.name}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, `owner-list-${size.name}`);
  await page.locator('.msb-cards').scrollIntoViewIfNeeded();
  await shot(page, `owner-list-cards-${size.name}`);
  check(`${tag}: no sideways scroll`, (await sideways(page)) <= 0);
  const small = size.name === '375' ? await smallTargets(page, '.msb-owner-main button:not([disabled]), .msb-owner-main a, .msb-owner-main input') : [];
  check(`${tag}: controls at least 44 px`, small.length === 0, JSON.stringify(small));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.waitForSelector('.msb-qr-canvas');
  await sleep(200);
  await shot(page, `owner-share-${size.name}`);
  const qr = await page.locator('.msb-qr-canvas').evaluate((c) => ({ w: c.width, h: c.height }));
  check(`${tag}: the share sheet draws a QR code`, qr.w > 0 && qr.w === qr.h, JSON.stringify(qr));
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await page.context().close();
}

async function reducedMotionTurn(size) {
  const { page } = await newPage(size, { reducedMotion: 'reduce' });
  await page.goto(`${server.base}/ist?=sunny_otter_42`);
  await page.waitForSelector('.msb-cover');
  await page.locator('.msb-pagebar-btn').last().click();
  await page.waitForSelector('.msb-page-art');
  const anim = await page.locator('.msb-sheet').evaluate((n) => getComputedStyle(n).animationName);
  check(`reduced motion ${size.name}: no page-turn animation`, anim === 'none', anim);
  await page.context().close();
}

async function anonymousOwnerPage(size) {
  const { page } = await newPage(size);
  await page.goto(`${server.base}/me/sketchbook`);
  await page.waitForSelector('.msb-gate--signin');
  check(`signed out ${size.name}: /me/sketchbook asks to sign in`, (await page.getByText('Sign in to keep a sketchbook').count()) === 1);
  await shot(page, `owner-signed-out-${size.name}`);
  await page.context().close();
}

try {
  await new Promise((done) => pocketbase.listen(0, '127.0.0.1', done));
  await new Promise((done) => openrouter.listen(0, '127.0.0.1', done));
  const pbUrl = `http://127.0.0.1:${pocketbase.address().port}`;
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const titles = ['My cat Biscuit', 'Rocket to the moon', 'Rainy day', 'Dragon picnic', 'Under the sea'];
  seeded = {
    ann: await seedBook(dataDir, 'ann', 'sunny_otter_42', Array.from({ length: 30 }, (_, i) => ({
      state: 'live', title: titles[i % titles.length] + (i >= titles.length ? ` ${Math.floor(i / titles.length) + 1}` : ''),
      caption: i % 4 === 0 ? 'Crayons and a little bit of glitter.' : '', w: i % 5 === 2 ? 900 : 1200, h: i % 5 === 2 ? 1200 : 900,
    })), { title: 'Dragon Doodles' }),
    cara: await seedBook(dataDir, 'cara', 'brave_comet_17', [
      { state: 'live', title: 'Sunflowers' }, { state: 'private', title: 'A private one' },
      { state: 'waiting', title: 'Our street' }, { state: 'blocked', title: 'Me and my friend' }, { state: 'live', title: 'Space dog' },
      // A phone photo of paper is usually portrait (fixer D1).
      { state: 'private', title: 'Tall tree', w: 900, h: 1300 },
    ]),
    // Three page shapes for the short landscape page bar check (focus round 2, FV1-F1a).
    dana: await seedBook(dataDir, 'dana', 'tidy_maple_31', [
      { state: 'live', title: 'Tall', w: 900, h: 1300 }, { state: 'live', title: 'Square', w: 1000, h: 1000 }, { state: 'live', title: 'Wide', w: 1600, h: 900 },
    ]),
  };
  const runtime = await buildRuntime(pbUrl);
  server = await startServer(runtime, dataDir, { PB_URL: pbUrl, OPENROUTER_TEST_ORIGIN: `http://127.0.0.1:${openrouter.address().port}` });
  browser = await chromium.launch();
  for (const size of SIZES) {
    await viewerCover(size);
    await viewerDeepLink(size);
    await viewerMissing(size);
    await ownerOnViewer(size);
    await pageBarInView(size);
    await denseScreen(size);
    await ownerFlow(size);
    await ownerList(size);
    await anonymousOwnerPage(size);
  }
  const phone = SIZES.find((s) => s.name === '375') || SIZES[0];
  await pageBarShortLandscape();
  await lowMemory(phone);
  await reducedMotionTurn(phone);
  check('the browser console has no errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));
} catch (error) {
  check('the run finished', false, error.stack || String(error));
  let n = 0;
  for (const context of contexts) for (const open of context.pages()) await open.screenshot({ path: join(SHOTS, `failure-${(n += 1)}.png`) }).catch(() => {});
  if (server) console.log(server.output().slice(-3000));
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  await server?.stop();
  pocketbase.close();
  openrouter.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nmy-sketchbook-ui-verify: ${results.length - failed.length} of ${results.length} checks passed. Screenshots: ${SHOTS}`);
for (const dir of ['runtime', 'env', 'vite-cache']) rmSync(join(TMP, dir), { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
