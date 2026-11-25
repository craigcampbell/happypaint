/* eslint-env node */
/* global window, document, localStorage, getComputedStyle, MutationObserver, NodeFilter */
// The paint buddy ("Buddy the bot") in a real browser: the Playwright checklist
// of specs/buddy.md section 10.5, items 1 to 20.
//
//   TMPDIR=/tmp/<short> node scripts/buddy-ui-verify.mjs [--only=1,2,8] [--sizes=375,1440] [--shots=<dir>]
//
// Everything runs in a scratch folder under the OS temp folder: two builds of
// the studio (an anonymous one and one that knows a mock account service),
// three server.js starts on ports the OS hands out (anonymous; accounts with
// Buddy switched off; accounts with Buddy on), a mock PocketBase that accepts
// fake JWTs, and a mock OpenRouter. The server is started with
// `--import test/fixtures/openrouter-redirect.mjs`, so every OpenRouter request
// goes to the mock and any other outside request throws. Nothing here can reach
// a paid service, and nothing is written into the repository.
//
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { AI_BUDDY_CONSENT_VERSION } from '../src/data/aiBuddy.js';
import { SAMPLE_PLAN } from '../test/fixtures/buddy-plans.mjs';
import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const ADMIN_KEY = 'buddy-ui-admin-key-not-a-secret';
const API_KEY = 'buddy-ui-dummy-key';
const SYSTEM_LINE = 'Buddy the bot is an AI helper, not a person. The host asked it to draw a picture.';
const GUEST_TOAST = '\u{1F58D} The host asked Buddy the bot, an AI helper, to draw a picture.';
const ALL_SIZES = [
  { name: '375', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, tier: 'phone' },
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, tier: 'phone' },
  { name: '1024t', viewport: { width: 1024, height: 768 }, isMobile: false, hasTouch: true, tier: 'tablet' },
  { name: '1440', viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, tier: 'desktop' },
];

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const only = args.only ? new Set(String(args.only).split(',').map(Number)) : null;
const want = (item) => !only || only.has(item);
// --sizes=375,1440 runs the per-size items at those sizes only.
const SIZES = args.sizes ? ALL_SIZES.filter((size) => String(args.sizes).split(',').includes(size.name)) : ALL_SIZES;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const month = () => new Date().toISOString().slice(0, 7);
let seed = 0;
// Eight characters, like the codes the studio itself mints (a longer /join/ code is cut to eight).
const freshCode = (prefix) => `${prefix}${Date.now().toString(36).slice(-3)}${(seed += 1).toString(36).padStart(2, '0')}`.toUpperCase();

const results = [];
function check(item, label, ok, detail = '') {
  results.push({ item, label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${item}] ${label}${detail ? `  (${detail})` : ''}`);
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

async function until(test, label, timeoutMs = 15_000, stepMs = 80) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    await sleep(stepMs);
  }
}

// ---- Scratch folder -----------------------------------------------------------------------------

const TMP = mkdtempSync(join(tmpdir(), 'buddy-ui-'));
if (!resolve(TMP).startsWith(resolve(tmpdir()))) throw new Error('scratch folder escaped the temp folder');
const SHOTS = args.shots ? resolve(String(args.shots)) : join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

// ---- Fake identities and a mock PocketBase (fake JWTs; never a real account) -----------------------

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
  id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.now() / 1000) + 7200,
})}.sig`;
const idOf = (token) => {
  try {
    return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id;
  } catch {
    return null;
  }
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
  if (req.url === '/api/collections/users/auth-methods') {
    return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ oauth2: { providers: [] } }));
  }
  return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
});

// ---- Mock OpenRouter --------------------------------------------------------------------------------

const router = { calls: 0, review: { content: 'ALLOW', holdMs: 0 } };
const openrouter = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const reply = (status, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') return reply(404, {});
  if (req.headers.authorization !== `Bearer ${API_KEY}`) return reply(401, { error: { code: 401 } });
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reply(400, {}); }
  router.calls += 1;
  const review = String(body?.messages?.[0]?.content || '').startsWith('You are a safety reviewer');
  if (review && router.review.holdMs) await sleep(router.review.holdMs);
  const content = review ? router.review.content : JSON.stringify(SAMPLE_PLAN);
  return reply(200, {
    id: 'gen-ui', model: body.model,
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { cost: review ? 0.000061 : 0.00057 },
  });
});

// ---- Builds and runtimes ------------------------------------------------------------------------------

async function buildInto(runtime, envText) {
  mkdirSync(runtime, { recursive: true });
  const envDir = join(runtime, '..', `${runtime.split('/').pop()}-env`);
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), envText);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'),
    logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] },
    build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
}

function subscription(id, paidUntil) {
  return {
    profileId: id, customerId: `cus_${id}`, subscriptionId: `sub_${id}`, status: 'active',
    priceId: 'price_test', productId: 'prod_family', quantity: 1, familyProductValid: true,
    currentPeriodEnd: paidUntil, paidThrough: paidUntil, aiColoringPaidThrough: paidUntil,
  };
}

const PAID = ['owner', 'paid2', 'capped', ...ALL_SIZES.flatMap((size) => [`ownA${size.name}`, `ownB${size.name}`])];

async function startServer(runtime, env) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const paidUntil = Math.floor(Date.now() / 1000) + 86_400;
  writeFileSync(join(dataDir, '.billing.json'), JSON.stringify({
    version: 2, records: Object.fromEntries(PAID.map((id) => [id, subscription(id, paidUntil)])),
  }));
  // "capped" has spent its month: the panel shows view G.
  writeFileSync(join(dataDir, '.ai-buddy.json'), JSON.stringify({
    version: 1,
    consent: { [sha('capped')]: { v: AI_BUDDY_CONSENT_VERSION, at: Date.now() } },
    months: {
      [month()]: {
        total: { microUsd: 999_990, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0 },
        owners: {
          [sha('capped')]: {
            microUsd: 999_990, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, day: '', dayRequests: 0, dayRefused: 0,
          },
        },
      },
    },
  }));
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', FIXTURE, 'server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, ADMIN_KEY, AUTO_CLOSE: 'off',
      PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '',
      AI_BUDDY_ENABLED: '', ROOM_BOTS: 'on', BOT_PACE: '3',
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

// ---- Browser helpers ---------------------------------------------------------------------------------------

let browser;
const pages = [];

async function newPage(size, { id = null, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({
    viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch, reducedMotion,
  });
  if (id) {
    const token = jwt(id);
    await context.addInitScript(([tok, who]) => {
      localStorage.setItem('pocketbase_auth', JSON.stringify({
        token: tok, record: { id: who, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${who}`, email: `${who}@example.test` },
      }));
    }, [token, id]);
  }
  // Every socket the page opens, so a test can cut the connection.
  await context.addInitScript(() => {
    const Native = window.WebSocket;
    window.__sockets = [];
    window.WebSocket = class extends Native {
      constructor(...rest) {
        super(...rest);
        window.__sockets.push(this);
      }
    };
  });
  // Every toast the studio shows, in order (a toast replaces the last one).
  await context.addInitScript(() => {
    window.__toasts = [];
    const seen = () => {
      const node = document.querySelector('.save-toast');
      const text = node?.textContent || '';
      if (text && window.__toasts[window.__toasts.length - 1] !== text) window.__toasts.push(text);
    };
    new MutationObserver(seen).observe(document, { subtree: true, childList: true, characterData: true });
  });
  const page = await context.newPage();
  const requests = [];
  const errors = [];
  page.on('request', (request) => requests.push(`${request.method()} ${request.url()}`));
  page.on('pageerror', (error) => errors.push(String(error)));
  const answers = [];
  page.on('response', (response) => {
    if (/\/ai-buddy\b/.test(response.url())) {
      response.text().then((text) => answers.push(`${response.status()} ${text.slice(0, 160)}`)).catch(() => {});
    }
  });
  const handle = { context, page, requests, errors, size, answers };
  pages.push(handle);
  return handle;
}

async function openStudio(handle, base, code) {
  const { page } = handle;
  await page.goto(`${base}/join/${code}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.display-canvas', { timeout: 30_000 });
  await until(() => page.evaluate(() => !document.querySelector('.load-curtain')), 'the join curtain to go', 30_000);
  await sleep(900);
}

const buddyRequests = (handle) => handle.requests.filter((line) => /\/ai-buddy\b/.test(line));
const statusRequests = (handle) => handle.requests.filter((line) => /^GET .*\/api\/rooms\/[^/]+\/ai-buddy$/.test(line));
const toasts = (handle) => handle.page.evaluate(() => window.__toasts.slice());
const toolsButton = (page) => page.locator('.mobile-quickbar button', { has: page.locator('.qb-label', { hasText: /^Tools$/ }) });
const askButton = (page) => page.locator('.mobile-actions-grid button', { hasText: /Ask Buddy|Drawing\u2026/ });
const panel = (page) => page.locator('section.paint-buddy');

// Which words of the AI notice in the ambient chat overlay are hidden behind another element.
// The overlay is inert (pointer-events: none), so it is made hit-testable only while measuring.
function hiddenNoticeWords(page) {
  return page.evaluate(() => {
    const line = [...document.querySelectorAll('.cc-ambient-line')].find((n) => n.textContent.includes('not a person'));
    if (!line) return null;
    const touched = [line.closest('.cc-ambient'), line, ...line.querySelectorAll('*')];
    const saved = touched.map((n) => n.style.pointerEvents);
    touched.forEach((n) => { n.style.pointerEvents = 'auto'; });
    const hidden = [];
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.textContent.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        for (const rect of range.getClientRects()) {
          const covered = [0.2, 0.5, 0.8].filter((f) => {
            const top = document.elementFromPoint(rect.left + rect.width * f, rect.top + rect.height / 2);
            return !(top && line.contains(top));
          });
          if (covered.length >= 2) {
            const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            hidden.push(`${match[0]} (under ${top ? top.tagName + '.' + String(top.className).split(' ')[0] : 'the edge'})`);
          }
        }
      }
    }
    touched.forEach((n, i) => { n.style.pointerEvents = saved[i]; });
    return hidden;
  });
}

async function showActions(handle) {
  const { page, size } = handle;
  if (size.tier === 'desktop') return;
  const tools = toolsButton(page);
  if ((await tools.getAttribute('aria-pressed')) !== 'true') await tools.click();
  await sleep(350);
}

async function waitForAskButton(handle, timeoutMs = 12_000) {
  await showActions(handle);
  await until(async () => (await askButton(handle.page).count()) > 0, 'the Ask Buddy button', timeoutMs).catch((error) => {
    throw new Error(`${error.message}; asked ${statusRequests(handle).length} times; answers ${handle.answers.join(' | ')}; page ${handle.page.url()}`);
  });
  return askButton(handle.page);
}

async function openPanel(handle) {
  const button = await waitForAskButton(handle);
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await panel(handle.page).waitFor({ state: 'visible', timeout: 8000 });
  return panel(handle.page);
}

const panelText = async (page) => (await panel(page).count() ? (await panel(page).innerText()) : '');

async function consentIfAsked(page) {
  await until(async () => /Turn on Buddy|What should Buddy draw|Buddy has used|Buddy is drawing/.test(await panelText(page)), 'a panel view', 10_000);
  if (/Turn on Buddy/.test(await panelText(page))) {
    await page.locator('.paint-buddy-check input').check();
    await page.locator('section.paint-buddy button', { hasText: 'Turn on Buddy' }).click();
    await until(async () => /What should Buddy draw/.test(await panelText(page)), 'the ask view', 8000);
  }
}

// A person in the room through the WebSocket only, to see what reaches the room.
async function observer(server, room, id) {
  const client = new SimClient(server.ws, { room, token: id ? jwt(id) : null, name: id || 'watcher' });
  await client.connect({ timeoutMs: 8000 });
  await client.waitFor((message) => message.type === 'history', { timeoutMs: 8000, label: 'history' });
  return client;
}

const strokesBy = (client, userId) => {
  const strokes = new Map();
  for (const { op } of client.all('op')) {
    if (op?.kind !== 'draw' || op.userId !== userId) continue;
    const stroke = strokes.get(op.strokeId) || { points: [], end: false };
    stroke.points.push(...(op.points || []));
    stroke.end = stroke.end || op.end === true;
    strokes.set(op.strokeId, stroke);
  }
  return [...strokes.values()];
};

async function drag(page, from, to, steps = 12, stepMs = 25) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await sleep(stepMs);
  }
  await page.mouse.up();
}

const canvasBox = (page) => page.evaluate(() => {
  const box = document.querySelector('.display-canvas').getBoundingClientRect();
  return { x: box.left, y: box.top, w: box.width, h: box.height };
});

async function shot(handle, name) {
  const file = join(SHOTS, `${name}-${handle.size.name}.png`);
  await handle.page.screenshot({ path: file });
  return file;
}

async function closeAll() {
  for (const handle of pages.splice(0)) await handle.context.close().catch(() => {});
}

// ---- The run --------------------------------------------------------------------------------------------------

const servers = [];
try {
  pocketbase.listen(0, '127.0.0.1');
  openrouter.listen(0, '127.0.0.1');
  await Promise.all([once(pocketbase, 'listening'), once(openrouter, 'listening')]);
  const PB = `http://127.0.0.1:${pocketbase.address().port}`;
  const ROUTER = `http://127.0.0.1:${openrouter.address().port}`;
  for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];

  const anonRuntime = join(TMP, 'rt-anon');
  const cloudRuntime = join(TMP, 'rt-cloud');
  const needAnon = want(1);
  const needCloud = [...Array(20).keys()].some((i) => i >= 1 && want(i + 1));
  if (needAnon) await buildInto(anonRuntime, '');
  if (needCloud) await buildInto(cloudRuntime, `VITE_PB_URL=${PB}\n`);
  browser = await chromium.launch();

  const accountsEnv = {
    PB_URL: PB, STRIPE_PRODUCT_FAMILY: 'prod_family', STRIPE_PRICE_FAMILY_MONTHLY: 'price_test', STRIPE_PRICE_FAMILY_YEARLY: 'price_year',
  };

  // ---- 1. Anonymous, accounts not configured -------------------------------------------------------------------
  if (want(1)) {
    const server = await startServer(anonRuntime, {});
    servers.push(server);
    for (const size of SIZES) {
      const handle = await newPage(size);
      const { page } = handle;
      for (const path of ['/', '/jam-pass']) {
        await page.goto(server.base + path, { waitUntil: 'networkidle' });
        const text = await page.evaluate(() => document.body.innerText);
        check(1, `${size.name}: ${path} shows no Buddy line`, !/Buddy/.test(text));
      }
      const code = freshCode('BUA');
      handle.requests.length = 0;
      await openStudio(handle, server.base, code);
      await showActions(handle);
      const grid = await page.locator('.mobile-actions-grid').innerText();
      check(1, `${size.name}: the Actions grid has no Ask Buddy button`, !/Buddy/.test(grid) && /Share/.test(grid));
      // Drawing works: a person in the room sees the stroke.
      const watcher = await observer(server, code, null);
      await showActions(handle);
      if (size.tier !== 'desktop') await toolsButton(page).click();
      await sleep(300);
      const box = await canvasBox(page);
      await drag(page, { x: box.x + box.w * 0.4, y: box.y + box.h * 0.5 }, { x: box.x + box.w * 0.6, y: box.y + box.h * 0.55 });
      let drew = false;
      try {
        await watcher.waitFor((message) => message.type === 'op' && message.op?.kind === 'draw' && message.op.end === true, { timeoutMs: 6000 });
        drew = true;
      } catch { /* checked below */ }
      check(1, `${size.name}: drawing works (the stroke reaches the room)`, drew);
      await watcher.close();
      // The Account panel: no Buddy sentence, no config request.
      handle.requests.length = 0;
      await showActions(handle);
      const account = page.locator('button', { hasText: /^Account$/ });
      if (await account.count()) {
        await account.first().scrollIntoViewIfNeeded();
        await account.first().click();
        await sleep(800);
        const body = await page.evaluate(() => document.body.innerText);
        check(1, `${size.name}: the Account panel shows no Buddy sentence`, /Drawesome Jam Pass/.test(body) && !/Buddy/.test(body));
        check(1, `${size.name}: the Account panel makes no /api/billing/config request`, !handle.requests.some((line) => line.includes('/api/billing/config')));
      } else {
        check(1, `${size.name}: the Account button was found`, false);
      }
      check(1, `${size.name}: no request to /ai-buddy or /api/me/ai-buddy at all`, buddyRequests(handle).length === 0
        && !pages.some((other) => other === handle && other.requests.some((line) => line.includes('/api/me/ai-buddy'))));
      check(1, `${size.name}: no page errors`, handle.errors.length === 0, handle.errors.join(' | '));
    }
    await closeAll();
    await server.stop();
  }

  // ---- 2. Accounts configured, feature off ------------------------------------------------------------------------
  if (want(2)) {
    const server = await startServer(cloudRuntime, { ...accountsEnv, AI_BUDDY_ENABLED: '', OPENROUTER_API_KEY: '' });
    servers.push(server);
    for (const size of SIZES) {
      const handle = await newPage(size, { id: 'owner' });
      await openStudio(handle, server.base, freshCode('BUO'));
      await sleep(3000);
      await showActions(handle);
      const grid = await handle.page.locator('.mobile-actions-grid').innerText();
      check(2, `${size.name}: a paid owner makes exactly one status request`, statusRequests(handle).length === 1, buddyRequests(handle).join(' | '));
      check(2, `${size.name}: and sees no button`, !/Buddy/.test(grid));
      await handle.page.goto(`${server.base}/jam-pass`, { waitUntil: 'networkidle' });
      check(2, `${size.name}: /jam-pass has no Buddy entry`, !/Buddy/.test(await handle.page.evaluate(() => document.body.innerText)));
    }
    await closeAll();
    await server.stop();
  }

  // ---- 3 to 20. Accounts configured, feature on -----------------------------------------------------------------
  if ([...Array(18).keys()].some((i) => want(i + 3))) {
    const server = await startServer(cloudRuntime, {
      ...accountsEnv, AI_BUDDY_ENABLED: 'true', OPENROUTER_API_KEY: API_KEY, OPENROUTER_TEST_ORIGIN: ROUTER,
      AI_BUDDY_MODEL: 'test/planner', AI_BUDDY_FALLBACK_MODEL: 'test/fallback',
    });
    servers.push(server);
    const config = await (await fetch(`${server.base}/api/billing/config`)).json();
    check(3, 'billing config says aiBuddyEnabled', config.aiBuddyEnabled === true);

    // 3. A free signed-in account in its own private room.
    if (want(3)) {
      for (const size of SIZES) {
        const handle = await newPage(size, { id: `free${size.name}` });
        const { page } = handle;
        await openStudio(handle, server.base, freshCode('BUF'));
        await sleep(2000);
        await showActions(handle);
        check(3, `${size.name}: a free account sees no button`, !/Buddy/.test(await page.locator('.mobile-actions-grid').innerText()));
        check(3, `${size.name}: and makes no /ai-buddy request`, buddyRequests(handle).length === 0);
        const account = page.locator('button', { hasText: /^Account$/ });
        await account.first().scrollIntoViewIfNeeded();
        await account.first().click();
        await until(async () => /Buddy the bot, an AI helper/.test(await page.evaluate(() => document.body.innerText)), 'the Account sentence', 8000).catch(() => false);
        check(3, `${size.name}: the Account panel's Jam Pass card shows the one sentence`,
          (await page.evaluate(() => document.body.innerText)).includes('A Jam Pass also brings Buddy the bot, an AI helper that sketches pictures for you to colour in.'));
        await page.goto(`${server.base}/jam-pass`, { waitUntil: 'networkidle' });
        const jam = await page.evaluate(() => document.body.innerText);
        check(3, `${size.name}: /jam-pass lists Buddy the bot`, jam.includes('Buddy the bot') && jam.includes('A grown-up turns Buddy on.'));
        // The plans sheet shows prices only once Stripe's catalog is verified, which needs the real Stripe API; the
        // line's gate is checked with the config answer stood in for (same body, configured: true).
        await page.route('**/api/billing/config', (route) => route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({ ...config, configured: true, display: { monthly: '$5/month', yearly: '$50/year' } }),
        }));
        await page.goto(`${server.base}/`, { waitUntil: 'networkidle' });
        check(3, `${size.name}: the homepage plans sheet shows its line (configured catalog stood in)`,
          (await page.evaluate(() => document.body.innerText)).includes('Ask Buddy the bot to sketch a picture for you to colour in'));
        await page.unroute('**/api/billing/config');
      }
      // A paid pass holder's /me plan box (configured catalog stood in, as above).
      const handle = await newPage(ALL_SIZES[0], { id: 'owner' });
      await handle.page.route('**/api/billing/config', (route) => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ ...config, configured: true, display: { monthly: '$5/month', yearly: '$50/year' } }),
      }));
      await handle.page.goto(`${server.base}/me`, { waitUntil: 'networkidle' });
      const me = await handle.page.evaluate(() => document.body.innerText);
      check(3, '/me plan box names Buddy for a pass holder', me.includes('Ask Buddy the bot to draw with you in a room you host.'), me.slice(0, 160).replace(/\s+/g, ' '));
      await closeAll();
    }

    // 4. A paid account in someone else's private room, and in MAIN.
    if (want(4)) {
      for (const size of SIZES) {
        const code = freshCode('BUS');
        const host = await observer(server, code, `host${size.name}`);
        const handle = await newPage(size, { id: 'paid2' });
        await openStudio(handle, server.base, code);
        await sleep(2000);
        await showActions(handle);
        check(4, `${size.name}: paid guest in another's room: no button`, !/Buddy/.test(await handle.page.locator('.mobile-actions-grid').innerText()),
          `host isOwner ${host.connected?.isOwner} audience ${host.connected?.audience}; page ${handle.page.url()} room ${code}; asked ${buddyRequests(handle).join(' | ')}; answers ${handle.answers.join(' | ')}`);
        check(4, `${size.name}: and no /ai-buddy request`, buddyRequests(handle).length === 0);
        await openStudio(handle, server.base, 'MAIN');
        await sleep(2000);
        await showActions(handle);
        check(4, `${size.name}: in MAIN: no button and no request`, !/Buddy/.test(await handle.page.locator('.mobile-actions-grid').innerText()) && buddyRequests(handle).length === 0);
        await host.close();
      }
      await closeAll();
    }

    // 5 to 18 at every size, two owners per size (the ask limit is three a minute per account).
    for (const size of [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 17].some(want) ? SIZES : []) {
      const tag = size.name;
      const code = freshCode('BUA');
      const owner = await newPage(size, { id: `ownA${tag}` });
      const { page } = owner;
      await openStudio(owner, server.base, code);
      const watch = await observer(server, code, `watch${tag}`);

      // 5. The button and the panel.
      const button = await waitForAskButton(owner);
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      // Item 5 names 375 px: at least 44 px on the touch tiers. The desktop rail's mouse-sized buttons are all one
      // height, so there it matches its neighbour (Share).
      const shareBox = await page.locator('.mobile-actions-grid button', { hasText: 'Share' }).boundingBox();
      const tallEnough = size.tier === 'desktop' ? Math.abs(box.height - shareBox.height) < 1 : box.height >= 44;
      check(5, `${tag}: Ask Buddy is visible without sideways scrolling and ${size.tier === 'desktop' ? 'as tall as Share' : '>= 44 px tall'}`,
        box && box.x >= 0 && box.x + box.width <= size.viewport.width + 0.5 && tallEnough && scrollWidth <= size.viewport.width,
        box ? `x ${Math.round(box.x)} w ${Math.round(box.width)} h ${Math.round(box.height)} scrollWidth ${scrollWidth}` : 'no box');
      check(5, `${tag}: one status request so far`, statusRequests(owner).length >= 1);
      await button.click();
      await panel(page).waitFor({ state: 'visible', timeout: 8000 });
      if (size.tier !== 'desktop') {
        check(5, `${tag}: tapping it closes the tools sheet`, (await toolsButton(page).getAttribute('aria-pressed')) === 'false');
      }
      await until(async () => /Turn on Buddy/.test(await panelText(page)), 'the consent view', 8000);
      const fits = await panel(page).evaluate((node) => {
        const r = node.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, scroll: node.scrollHeight > node.clientHeight, w: window.innerWidth, h: window.innerHeight };
      });
      check(5, `${tag}: the panel fits the screen`, fits.top >= 0 && fits.left >= 0 && fits.bottom <= fits.h + 0.5 && fits.right <= fits.w + 0.5, JSON.stringify(fits));
      if (fits.scroll) {
        const panelBox = await panel(page).boundingBox();
        await page.mouse.move(panelBox.x + panelBox.width / 2, panelBox.y + panelBox.height / 2);
        await page.mouse.wheel(0, 400);
        await sleep(300);
        check(5, `${tag}: the panel scrolls`, (await panel(page).evaluate((node) => node.scrollTop)) > 0);
        await panel(page).evaluate((node) => { node.scrollTop = 0; });
      }
      const close = page.locator('section.paint-buddy .modal-title-row button', { hasText: 'Close' });
      const closeBox = await close.boundingBox();
      check(5, `${tag}: Close is reachable`, closeBox && closeBox.y >= 0 && closeBox.y + closeBox.height <= size.viewport.height);
      if (tag === '375' || tag === '1440') await shot(owner, 'item5-6-consent');

      // 6. Consent.
      const turnOn = page.locator('section.paint-buddy button', { hasText: 'Turn on Buddy' });
      check(6, `${tag}: Turn on Buddy is disabled until the box is ticked`, await turnOn.isDisabled());
      await page.locator('.paint-buddy-check input').check();
      check(6, `${tag}: and enabled after`, await turnOn.isEnabled());
      const consentScroll = await panel(page).evaluate((node) => node.scrollTop);
      await turnOn.click();
      await until(async () => /What should Buddy draw/.test(await panelText(page)), 'the ask view', 8000);
      check(6, `${tag}: then the ask view shows`, true);
      check(6, `${tag}: the ask view opens at its top (title row and Close in view)`, (await panel(page).evaluate((node) => node.scrollTop)) === 0, `consent view was at ${consentScroll}`);
      check(6, `${tag}: the allowance line is in words, not money`, /drawings left this month/.test(await panelText(page)) && !/\$/.test(await panelText(page)));

      // 7. The input.
      const input = page.locator('#paint-buddy-idea');
      check(7, `${tag}: the input's font size is 16 px`, (await input.evaluate((node) => getComputedStyle(node).fontSize)) === '16px');
      await input.focus();
      await sleep(300);
      check(7, `${tag}: focusing the input does not zoom the page`, (await page.evaluate(() => window.visualViewport?.scale || 1)) === 1);
      await page.locator('.paint-buddy-chip', { hasText: 'a rocket ship' }).click();
      check(7, `${tag}: tapping a chip fills the input`, (await input.inputValue()) === 'a rocket ship');
      if (size.tier === 'phone') {
        // The on-screen keyboard takes about half the screen: the panel must still let Draw it scroll into view.
        await page.setViewportSize({ width: size.viewport.width, height: Math.round(size.viewport.height * 0.5) });
        await sleep(300);
        const draw = page.locator('section.paint-buddy button', { hasText: 'Draw it' });
        await draw.scrollIntoViewIfNeeded();
        const drawBox = await draw.boundingBox();
        check(7, `${tag}: with half the screen left, Draw it scrolls into view`, drawBox && drawBox.y >= 0 && drawBox.y + drawBox.height <= size.viewport.height * 0.5 + 0.5);
        await page.setViewportSize(size.viewport);
        await sleep(300);
      }
      if (tag === '375' || tag === '1440') await shot(owner, 'item6-ask');

      // 8. Draw it (sent with the keyboard's Go key: Enter in the input).
      const countBefore = await page.locator('.mp-count').innerText();
      router.review = { content: 'ALLOW', holdMs: 1500 };
      await input.focus();
      await page.keyboard.press('Enter');
      let sawThinking = false;
      try {
        await until(async () => /Buddy is thinking about your drawing/.test(await panelText(page)), 'the thinking view', 3000, 40);
        sawThinking = true;
      } catch { /* checked below */ }
      check(7, `${tag}: the keyboard's Go key sends`, sawThinking || router.calls > 0);
      check(8, `${tag}: the thinking view shows`, sawThinking);
      if (want(18) && sawThinking) {
        const animation = await page.locator('.paint-buddy-glyph').evaluate((node) => getComputedStyle(node).animationName);
        check(18, `${tag}: the thinking glyph pulses with no motion preference`, animation === 'paint-buddy-pulse', animation);
      }
      await panel(page).waitFor({ state: 'detached', timeout: 15_000 });
      check(8, `${tag}: the panel closes by itself`, true);
      await until(async () => (await toasts(owner)).some((text) => text.includes('Found Buddy the bot')), 'the found toast', 5000).catch(() => {});
      check(8, `${tag}: the found toast shows`, (await toasts(owner)).some((text) => text.includes('Found Buddy the bot ✨')), (await toasts(owner)).join(' | '));
      await until(async () => (await page.locator('.remote-cursor-name', { hasText: 'Buddy the bot' }).count()) > 0, 'Buddy\'s cursor', 8000).catch(() => {});
      check(8, `${tag}: Buddy's cursor reads Buddy the bot`, (await page.locator('.remote-cursor-name', { hasText: 'Buddy the bot' }).count()) > 0);
      if (tag === '375' || tag === '1440') await shot(owner, 'item8-drawing');
      const drawingState = watch.last('buddy_state');
      const botId = drawingState?.bot?.id;
      await sleep(1500);
      const botStrokes = botId ? strokesBy(watch, botId) : [];
      const types = [...new Set(watch.messages.map((m) => m.type))].join(',');
      check(8, `${tag}: strokes appear one after another`, botStrokes.length >= 1,
        `${botStrokes.length} strokes so far; watcher closed ${watch.closed} ${JSON.stringify(watch.closeInfo)}; heard ${types}; owner answers ${owner.answers.slice(-2).join(' | ')}`);
      check(8, `${tag}: the people count does not change`, (await page.locator('.mp-count').innerText()) === countBefore, `${countBefore}`);
      await showActions(owner);
      check(10, `${tag}: while drawing the button reads Drawing… and says Buddy is drawing to assistive tech`, /Drawing\u2026/.test(await askButton(page).innerText()) && /Buddy is drawing/.test((await askButton(page).getAttribute('aria-label')) || ''));
      check(10, `${tag}: the button's label is not clipped`, await askButton(page).evaluate((el) => el.scrollWidth <= el.clientWidth));

      // 11. Done.
      await watch.waitFor((message) => message.type === 'buddy_state' && message.phase === 'idle', { timeoutMs: 60_000, label: 'the drawing to end' });
      await until(async () => (await toasts(owner)).some((text) => text === 'Buddy is done. Your turn to colour it in!'), 'the done toast', 5000).catch(() => {});
      check(11, `${tag}: the done toast shows`, (await toasts(owner)).includes('Buddy is done. Your turn to colour it in!'));
      if (size.tier !== 'desktop') await toolsButton(page).click().catch(() => {});
      await sleep(400);
      const area = drawingState?.area;
      const cbox = await canvasBox(page);
      await drag(page, { x: cbox.x + cbox.w * 0.45, y: cbox.y + cbox.h * 0.5 }, { x: cbox.x + cbox.w * 0.55, y: cbox.y + cbox.h * 0.52 });
      let mine = null;
      try {
        mine = await watch.waitFor((message) => message.type === 'op' && message.op?.kind === 'draw' && !String(message.op.userId).startsWith('bot:') && message.op.end === true, { timeoutMs: 6000 });
      } catch { /* checked below */ }
      const minePoints = mine ? watch.all('op').filter((m) => m.op?.strokeId === mine.op.strokeId).flatMap((m) => m.op.points || []) : [];
      const inside = area && minePoints.length && minePoints.every((point) => point.x >= area.x && point.x <= area.x + area.w && point.y >= area.y && point.y <= area.y + area.h);
      check(11, `${tag}: colouring inside the outline works (the stroke reaches the room, on top: after Buddy's)`, Boolean(mine) && inside,
        `${area ? JSON.stringify(area) : 'no area'} ${JSON.stringify(minePoints.slice(0, 1))} (${minePoints.length} points)`);

      // 14. A refusal.
      router.review = { content: 'BLOCK', holdMs: 0 };
      await openPanel(owner);
      await until(async () => /What should Buddy draw/.test(await panelText(page)), 'the ask view', 8000);
      await page.locator('#paint-buddy-idea').fill('a pirate ship');
      await page.locator('section.paint-buddy button', { hasText: 'Draw it' }).click();
      await until(async () => (await page.locator('section.paint-buddy [role="alert"]').count()) > 0, 'the alert', 10_000).catch(() => {});
      const alert = page.locator('section.paint-buddy [role="alert"]');
      const alertText = (await alert.count()) ? await alert.innerText() : '';
      check(14, `${tag}: a refusal shows its text`, alertText.startsWith("Buddy can't draw that one."), alertText);
      const alertAbove = (await alert.count()) && await page.evaluate(() => {
        const a = document.querySelector('section.paint-buddy [role="alert"]').getBoundingClientRect();
        const f = document.querySelector('section.paint-buddy form').getBoundingClientRect();
        return a.bottom <= f.top + 1;
      });
      check(14, `${tag}: above the form, and the idea is still in the input`, alertAbove && (await page.locator('#paint-buddy-idea').inputValue()) === 'a pirate ship');
      router.review = { content: 'ALLOW', holdMs: 0 };

      // 17 (1440 only): docked rail, centred panel, Escape and focus, Tab order.
      if (size.tier === 'desktop' && want(17)) {
        const rail = await page.evaluate(() => getComputedStyle(document.querySelector('.mobile-actions')).display !== 'none');
        check(17, `${tag}: the button is in the docked rail`, rail && (await askButton(page).isVisible()));
        const p = await panel(page).boundingBox();
        check(17, `${tag}: the panel is centred`, Math.abs(p.x + p.width / 2 - size.viewport.width / 2) < 4 && Math.abs(p.y + p.height / 2 - size.viewport.height / 2) < 4);
        const order = [];
        await panel(page).locator('.modal-title-row button').focus();
        for (let i = 0; i < 14; i += 1) {
          await page.keyboard.press('Tab');
          order.push(await page.evaluate(() => (document.activeElement?.id === 'paint-buddy-idea' ? 'input' : document.activeElement?.textContent?.trim())));
        }
        const reached = ['input', 'a cat in a hat', 'a birthday cake', 'Draw it', 'Turn off Buddy', 'Close'].every((name) => order.includes(name) || (name === 'Draw it' && !order.includes('input')));
        check(17, `${tag}: Tab reaches the input, the chips, Draw it, Turn off Buddy and Close`, reached && order.includes('Turn off Buddy') && order.includes('Close'), order.join(' > '));
        await page.keyboard.press('Escape');
        await panel(page).waitFor({ state: 'detached', timeout: 4000 });
        const focused = await page.evaluate(() => document.activeElement?.textContent || '');
        check(17, `${tag}: Escape closes it and focus returns to the button`, /Ask Buddy/.test(focused), focused);
      } else {
        await page.keyboard.press('Escape');
        await panel(page).waitFor({ state: 'detached', timeout: 4000 });
      }
      await watch.close();

      // The second owner: 13 guest, 9 close while thinking + a long stroke, 10 stop, 12 reconnect, 16 turn off.
      const code2 = freshCode('BUB');
      const ownerB = await newPage(size, { id: `ownB${tag}` });
      const pageB = ownerB.page;
      await openStudio(ownerB, server.base, code2);
      const guest = await newPage(size, { id: `guest${tag}` });
      await openStudio(guest, server.base, code2);
      const watch2 = await observer(server, code2, `watchB${tag}`);
      await openPanel(ownerB);
      await consentIfAsked(pageB);
      await pageB.locator('#paint-buddy-idea').fill('a cat in a hat');
      router.review = { content: 'ALLOW', holdMs: 2500 };
      await pageB.locator('section.paint-buddy button', { hasText: 'Draw it' }).click();
      await sleep(150);
      await pageB.keyboard.press('Escape');
      await panel(pageB).waitFor({ state: 'detached', timeout: 4000 });
      if (size.tier !== 'desktop') {
        await sleep(300);
      }
      // 9. A long stroke while Buddy thinks and starts.
      const b2 = await canvasBox(pageB);
      const from = { x: b2.x + b2.w * 0.3, y: b2.y + b2.h * 0.4 };
      await pageB.mouse.move(from.x, from.y);
      await pageB.mouse.down();
      const started = Date.now();
      for (let i = 0; Date.now() - started < 6000; i += 1) {
        await pageB.mouse.move(from.x + (i % 40) * 3, from.y + Math.sin(i / 5) * 30);
        await sleep(40);
      }
      await pageB.mouse.up();
      router.review = { content: 'ALLOW', holdMs: 0 };
      const toastsB = await toasts(ownerB);
      check(9, `${tag}: closing while thinking: the toast says where to watch`, toastsB.includes('Buddy is drawing. Tap the crayon button to watch.'), toastsB.join(' | '));
      check(9, `${tag}: and the view did not move (no found toast)`, !toastsB.some((text) => text.includes('Found Buddy')));
      await sleep(800);
      const selfStrokes = watch2.all('op').filter((m) => m.op?.kind === 'draw' && !String(m.op.userId).startsWith('bot:') && m.op.userId && !String(m.op.userId).includes('watch'));
      const byStroke = new Map();
      for (const m of selfStrokes) {
        const s = byStroke.get(m.op.strokeId) || { n: 0, end: false, user: m.op.userId };
        s.n += (m.op.points || []).length;
        s.end = s.end || m.op.end === true;
        byStroke.set(m.op.strokeId, s);
      }
      const longest = [...byStroke.values()].sort((a, b) => b.n - a.n)[0];
      check(9, `${tag}: the stroke is unbroken (one stroke id, closed once)`, byStroke.size === 1 && longest?.end === true && longest.n > 40, JSON.stringify([...byStroke.values()]));
      // 13. The guest's screen.
      const guestToasts = await toasts(guest);
      check(13, `${tag}: the guest sees the toast about the host`, guestToasts.includes(GUEST_TOAST), guestToasts.join(' | '));
      await until(async () => (await guest.page.locator('.remote-cursor-name', { hasText: 'Buddy the bot' }).count()) > 0, 'the guest\'s view of the cursor', 6000).catch(() => {});
      check(13, `${tag}: the guest sees the labelled cursor`, (await guest.page.locator('.remote-cursor-name', { hasText: 'Buddy the bot' }).count()) > 0);
      check(13, `${tag}: the system chat line reaches the guest`, (await guest.page.evaluate(() => document.body.textContent)).includes(SYSTEM_LINE));
      const hiddenWords = await hiddenNoticeWords(guest.page);
      check(13, `${tag}: no word of the AI notice in the chat overlay is hidden`, Array.isArray(hiddenWords) && hiddenWords.length === 0, JSON.stringify(hiddenWords));
      await showActions(guest);
      check(13, `${tag}: the guest has no Ask Buddy button and made no /ai-buddy request`, !/Buddy/.test(await guest.page.locator('.mobile-actions-grid').innerText()) && buddyRequests(guest).length === 0);
      // 10. Show me / Stop drawing.
      await openPanel(ownerB);
      await until(async () => /Buddy is drawing\.\.\./.test(await panelText(pageB)), 'the drawing view', 6000).catch(() => {});
      const drawingView = await panelText(pageB);
      check(10, `${tag}: the panel offers Show me and Stop drawing`, /Show me/.test(drawingView) && /Stop drawing/.test(drawingView), drawingView.replace(/\s+/g, ' ').slice(0, 120));
      check(10, `${tag}: and Turn off Buddy while drawing`, /Turn off Buddy/.test(drawingView));
      await pageB.locator('section.paint-buddy button', { hasText: 'Stop drawing' }).click();
      await watch2.waitFor((message) => message.type === 'buddy_state' && message.phase === 'idle', { timeoutMs: 10_000, label: 'the stop' });
      await until(async () => (await toasts(ownerB)).includes('Buddy stopped drawing.'), 'the stopped toast', 5000).catch(() => {});
      check(10, `${tag}: stopping ends it and the toast says so`, (await toasts(ownerB)).includes('Buddy stopped drawing.') && watch2.last('buddy_state')?.outcome === 'stopped');
      check(13, `${tag}: the guest gets no end toast`, !(await toasts(guest)).some((text) => /Buddy is done|Buddy stopped/.test(text)));
      // 12. Reconnect with the ask view open and an idea typed.
      if (want(12)) {
        if (!(await panel(pageB).count())) await openPanel(ownerB);
        await until(async () => /What should Buddy draw/.test(await panelText(pageB)), 'the ask view', 8000);
        await pageB.locator('#paint-buddy-idea').fill('a snail with a big shell');
        await ownerB.context.setOffline(true);
        // Offline emulation leaves an open socket alone: close it as a dropped network would.
        await pageB.evaluate(() => window.__sockets.forEach((socket) => { try { socket.close(); } catch { /* gone */ } }));
        let dropped = false;
        try {
          await until(async () => /Connecting/.test(await pageB.locator('.mp-count').innerText()), 'the socket to drop', 12_000);
          dropped = true;
        } catch { /* the emulated offline mode may leave an open socket alone */ }
        await sleep(1500);
        await ownerB.context.setOffline(false);
        await until(async () => /painting together/.test(await pageB.locator('.mp-count').innerText()), 'the socket to come back', 30_000);
        await sleep(2500);
        check(12, `${tag}: the connection really dropped`, dropped);
        check(12, `${tag}: after the reconnect the panel is still open and the idea is still typed`,
          (await panel(pageB).count()) === 1 && (await pageB.locator('#paint-buddy-idea').inputValue()) === 'a snail with a big shell');
        await pageB.keyboard.press('Escape');
        await showActions(ownerB);
        check(12, `${tag}: the Ask Buddy button is still in the Actions grid`, (await askButton(pageB).count()) === 1);
      }
      // 16. Turn off Buddy (the panel is still open after item 10 when item 12 is left out).
      if (!(await panel(pageB).count())) await openPanel(ownerB);
      await until(async () => /What should Buddy draw/.test(await panelText(pageB)), 'the ask view', 8000);
      await pageB.locator('section.paint-buddy button', { hasText: 'Turn off Buddy' }).click();
      check(16, `${tag}: it asks first`, /Turn off Buddy for this account\? You can turn it on again any time\./.test(await panelText(pageB)));
      await pageB.locator('section.paint-buddy button', { hasText: /^Turn off$/ }).click();
      await until(async () => /Turn on Buddy/.test(await panelText(pageB)), 'the consent view', 8000).catch(() => {});
      check(16, `${tag}: the consent view returns`, /Turn on Buddy/.test(await panelText(pageB)));
      check(16, `${tag}: and opens at its top`, (await panel(pageB).evaluate((node) => node.scrollTop)) === 0);
      await watch2.close();
      check(8, `${tag}: no page errors`, [owner, ownerB, guest].every((h) => h.errors.length === 0), [owner, ownerB, guest].flatMap((h) => h.errors).join(' | '));
      await closeAll();
    }

    // 15. Out of allowance.
    if (want(15)) {
      for (const size of SIZES) {
        const handle = await newPage(size, { id: 'capped' });
        await openStudio(handle, server.base, freshCode('BUC'));
        await openPanel(handle);
        await until(async () => /Buddy has used all/.test(await panelText(handle.page)), 'view G', 8000).catch(() => {});
        const text = await panelText(handle.page);
        check(15, `${size.name}: the used-all text shows`, text.includes("Buddy has used all of this month's drawings. More arrive at the start of next month."));
        check(15, `${size.name}: no $ anywhere in the panel`, !text.includes('$'));
        check(15, `${size.name}: Buddy can be turned off from the used-all view`, /Turn off Buddy/.test(text));
        await handle.page.locator('section.paint-buddy button', { hasText: 'Turn off Buddy' }).click();
        check(15, `${size.name}: it asks first there too`, /Turn off Buddy for this account\?/.test(await panelText(handle.page)));
        await handle.page.locator('section.paint-buddy button', { hasText: 'Keep on' }).click();
        if (size.name === '375' || size.name === '1440') await shot(handle, 'item15-out');
      }
      await closeAll();
    }

    // 18. Reduced motion.
    if (want(18)) {
      const size = ALL_SIZES[0];
      const handle = await newPage(size, { id: 'owner', reducedMotion: 'reduce' });
      await openStudio(handle, server.base, freshCode('BUR'));
      await openPanel(handle);
      await consentIfAsked(handle.page);
      await handle.page.locator('#paint-buddy-idea').fill('a birthday cake');
      router.review = { content: 'ALLOW', holdMs: 1500 };
      await handle.page.locator('section.paint-buddy button', { hasText: 'Draw it' }).click();
      await until(async () => (await handle.page.locator('.paint-buddy-glyph').count()) > 0, 'the thinking glyph', 3000, 30);
      const animation = await handle.page.locator('.paint-buddy-glyph').evaluate((node) => getComputedStyle(node).animationName);
      check(18, 'prefers-reduced-motion: the thinking glyph does not pulse', animation === 'none', animation);
      router.review = { content: 'ALLOW', holdMs: 0 };
      await sleep(2500);
      await closeAll();
    }

    // 19. /admin.
    if (want(19)) {
      for (const size of [ALL_SIZES[0], ALL_SIZES[3]]) {
        const handle = await newPage(size);
        const { page } = handle;
        await page.goto(`${server.base}/admin`, { waitUntil: 'domcontentloaded' });
        await page.locator('input[type="password"]').waitFor({ timeout: 15_000 });
        await page.locator('input[type="password"]').fill(ADMIN_KEY);
        await page.locator('input[type="password"]').press('Enter');
        await page.locator('#admin-paint-buddy-title').waitFor({ timeout: 15_000 });
        await until(async () => /Drawings/.test(await page.locator('section', { has: page.locator('#admin-paint-buddy-title') }).innerText()), 'the card numbers', 10_000);
        const card = await page.locator('section', { has: page.locator('#admin-paint-buddy-title') }).innerText();
        check(19, `${size.name}: /admin Overview shows the Paint buddy card with counts and dollar cost`,
          /Paint buddy/.test(card) && /\bon\b/.test(card) && /Drawings/.test(card) && /Model cost/.test(card) && /\$\d+\.\d{2,4}/.test(card) && /of \$25\.00/.test(card)
            && card.includes('Model: test/planner') && card.includes('Caps: $1.00 monthly plans, $0.50 yearly plans.'), card.replace(/\s+/g, ' '));
        const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
        check(19, `${size.name}: no sideways scrolling`, scroll <= size.viewport.width, String(scroll));
        await page.locator('#admin-paint-buddy-title').scrollIntoViewIfNeeded();
        await shot(handle, 'item19-admin');
        await page.route('**/api/admin/ai-buddy', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }));
        await page.reload({ waitUntil: 'domcontentloaded' });
        let back = false;
        try {
          await until(async () => (await page.locator('#admin-paint-buddy-title').count()) === 0
            && (await page.locator('input[type="password"]').count()) > 0, 'the sign-in form', 15_000);
          back = true;
        } catch { /* checked below */ }
        check(19, `${size.name}: a 401 returns to the sign-in form`, back);
      }
      await closeAll();
    }
    await server.stop();
  }
} catch (error) {
  check(0, `the run itself: ${error && error.stack ? error.stack.split('\n').slice(0, 3).join(' / ') : error}`, false);
} finally {
  await closeAll().catch(() => {});
  await browser?.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
  pocketbase.close();
  openrouter.close();
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots: ${SHOTS}`);
  // Leave nothing behind but the screenshots (and only when they were not sent elsewhere with --shots).
  if (!args.keep) {
    for (const name of readdirSync(TMP)) {
      if (args.shots || name !== 'shots') rmSync(join(TMP, name), { recursive: true, force: true });
    }
    if (args.shots) rmSync(TMP, { recursive: true, force: true });
  }
  process.exitCode = failed.length ? 1 : 0;
}
