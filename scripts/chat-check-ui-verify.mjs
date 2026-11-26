/* eslint-env node */
/* global window, document, getComputedStyle */
// Chat checks in a real browser (chat spec 10.3), the items of work breakdown step 5: the notice strip and the
// sender's own line, under the strict filters (CHAT_GATE_ENABLED=true and no AI-check key), plus the legacy state.
//
//   TMPDIR=/tmp/<short> node scripts/chat-check-ui-verify.mjs [--sizes=375,390,1280] [--shots=<dir>]
//
// It builds the studio into a scratch folder under the OS temp folder, starts server.js twice on ports the OS hands
// out (the gate on; everything off), with accounts and every paid or outside service switched off, and drives
// Chromium at phone and desktop sizes. Nothing is written into the repository. Screenshots go to --shots (default:
// a folder in the scratch dir, printed at the end).
//
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { CHAT_NOTICE, CHAT_NOTICE_HREF, CHAT_REFUSED_COPY } from '../src/data/chatCheck.js';
import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALL_SIZES = [
  { name: '375', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: '1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
];
const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const SIZES = args.sizes ? ALL_SIZES.filter((size) => String(args.sizes).split(',').includes(size.name)) : ALL_SIZES;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let seed = 0;
const freshCode = (prefix) => `${prefix}${Date.now().toString(36).slice(-3)}${(seed += 1).toString(36).padStart(2, '0')}`.toUpperCase();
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
    await sleep(50);
  }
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

const TMP = mkdtempSync(join(tmpdir(), 'chatui-'));
const SHOTS = typeof args.shots === 'string' ? resolve(args.shots) : join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

// ---- Build and servers -------------------------------------------------------------------------------------

async function buildRuntime() {
  const runtime = join(TMP, 'runtime');
  const envDir = join(TMP, 'env'); // no .env: an anonymous build (no account service)
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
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
  return runtime;
}

async function startServer(runtime, env) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, ADMIN_KEY: 'chat-ui-admin-key-not-a-secret', AUTO_CLOSE: 'off', ROOM_BOTS: 'off',
      PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_GATE_ENABLED: '',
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
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// ---- Browser helpers -----------------------------------------------------------------------------------------

let browser;
const contexts = [];

// A page whose room socket can be held: while `held`, frames from the server queue up (in order) instead of
// reaching the page, so the sender's own line can be seen before its chat_settled arrives.
async function newPage(size) {
  const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });
  contexts.push(context);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  const gate = { held: false, queue: [], toPage: null };
  await page.routeWebSocket(/\/ws\?room=/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      if (gate.held) gate.queue.push(message);
      else ws.send(message);
    });
    gate.toPage = (message) => ws.send(message);
  });
  const hold = () => { gate.held = true; };
  const release = () => {
    gate.held = false;
    for (const message of gate.queue.splice(0)) gate.toPage(message);
  };
  return { context, page, errors, hold, release, size };
}

async function openStudio(handle, base, code) {
  const { page, size } = handle;
  await page.goto(`${base}/join/${code}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.display-canvas', { timeout: 30_000 });
  await until(() => page.evaluate(() => !document.querySelector('.load-curtain')), 'the join curtain to go', 30_000);
  await sleep(700);
  if (!(await page.locator('.cc-panel').count())) {
    if (size.isMobile) await page.locator('.mobile-quickbar button', { has: page.locator('.qb-label', { hasText: /^Chat$/ }) }).click();
    else await page.locator('.cc-pill').click();
  }
  await page.waitForSelector('.cc-panel .cc-form input', { timeout: 10_000 });
  await sleep(400); // the panel's open animation
}

const composer = (page) => page.locator('.cc-panel .cc-form input');
async function send(page, text) {
  await composer(page).fill(text);
  await page.locator('.cc-panel .cc-send').click();
}
// The strip's rendered lines: one client rect per line box of its text.
const stripLines = (page) => page.evaluate(() => {
  const node = document.querySelector('.cc-notice');
  if (!node) return null;
  const range = document.createRange();
  range.selectNodeContents(node);
  const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
  const box = node.getBoundingClientRect();
  return { lines: tops.size, height: box.height, width: box.width, lineHeight: parseFloat(getComputedStyle(node).lineHeight), fontSize: getComputedStyle(node).fontSize };
});
const inView = (page, selector) => page.evaluate((sel) => {
  const node = document.querySelector(sel);
  if (!node) return false;
  const r = node.getBoundingClientRect();
  return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth && r.width > 0;
}, selector);

// ---- The checks ----------------------------------------------------------------------------------------------

async function stripAndOwnLine(gated, size) {
  const code = freshCode('CU');
  const handle = await newPage(size);
  const { page } = handle;
  await openStudio(handle, gated.base, code);
  const watcher = new SimClient(gated.ws, { room: code, name: 'watcher', caps: ['chat2'] });
  await watcher.connect();

  // The strip.
  const strip = page.locator('.cc-notice');
  check(`[${size.name}] the strip shows the notice`, (await strip.count()) === 1 && (await strip.textContent()) === CHAT_NOTICE);
  check(`[${size.name}] the strip links to ${CHAT_NOTICE_HREF} in a new tab`,
    (await strip.getAttribute('href')) === CHAT_NOTICE_HREF && (await strip.getAttribute('target')) === '_blank');
  const lines = await stripLines(page);
  check(`[${size.name}] the strip is one line`, lines && lines.lines === 1 && lines.height <= lines.lineHeight + 1, JSON.stringify(lines));
  check(`[${size.name}] the strip is 12 px`, lines && lines.fontSize === '12px');
  check(`[${size.name}] the composer is in view with the strip`, await inView(page, '.cc-panel .cc-form'));
  check(`[${size.name}] the doodle button is still there`, (await page.locator('.cc-form button[aria-label="Doodle reply"]').count()) === 1);
  // The panel's controls (chat bubbles are buttons too, for tapbacks: not counted).
  const controls = () => page.locator('.cc-panel button:not(.cc-bubble):not(.cc-tapback):not(.cc-name)').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label') || n.textContent.trim()));
  const formButtons = await controls();
  await page.screenshot({ path: join(SHOTS, `chat-strip-${size.name}.png`) });

  // The sender's own line: at once, full strength, a small grey dot, no "checking" word.
  const text = `hello from ${size.name}`;
  handle.hold();
  await send(page, text);
  await page.waitForSelector('.cc-pending', { timeout: 3000 });
  const pending = page.locator('.cc-pending');
  check(`[${size.name}] the sender's own line appears at once`, (await pending.count()) === 1 && (await pending.locator('.cc-text').textContent()) === text);
  check(`[${size.name}] it carries the grey dot (aria-label "sending")`, (await pending.locator('.cc-pending-dot[aria-label="sending"]').count()) === 1);
  await sleep(400); // after the bubble's pop-in animation
  const pendingStyle = await pending.locator('.cc-bubble').evaluate((node) => ({ opacity: getComputedStyle(node).opacity, row: getComputedStyle(node.closest('.cc-row')).opacity }));
  check(`[${size.name}] at full strength`, pendingStyle.opacity === '1' && pendingStyle.row === '1', JSON.stringify(pendingStyle));
  const panelText = await page.locator('.cc-panel').textContent();
  check(`[${size.name}] no "checking" word anywhere in the panel`, !/checking/i.test(panelText));
  check(`[${size.name}] the composer is cleared`, (await composer(page).inputValue()) === '');
  await page.screenshot({ path: join(SHOTS, `chat-own-line-${size.name}.png`) });
  // Under the strict filters the other screen already has it; the sender's page settles when its frames arrive.
  const seen = await watcher.waitFor((m) => m.type === 'chat' && m.message === text, { timeoutMs: 3000 }).catch(() => null);
  check(`[${size.name}] another screen sees the delivered line`, Boolean(seen));
  handle.release();
  await until(async () => (await page.locator('.cc-pending').count()) === 0, 'the placeholder to settle', 5000);
  const delivered = await page.locator('.cc-row.is-mine .cc-text', { hasText: text }).count();
  check(`[${size.name}] the placeholder became the delivered line, once`, delivered === 1, `count ${delivered}`);

  // A refusal: the note, and the text back in an empty composer.
  const refused = 'add me on snap bob22';
  await send(page, refused);
  await page.waitForSelector('.cc-note', { timeout: 5000 });
  check(`[${size.name}] a refusal shows its note`, (await page.locator('.cc-note').last().textContent()) === CHAT_REFUSED_COPY.contact_details);
  check(`[${size.name}] the refused text goes back into the empty composer`, (await composer(page).inputValue()) === refused);
  check(`[${size.name}] the note is the tap target (role=button), not a new button`,
    (await page.locator('.cc-note[role="button"]').count()) >= 1 && (await page.locator('.cc-note button').count()) === 0);
  await page.screenshot({ path: join(SHOTS, `chat-refused-${size.name}.png`) });
  // Something new typed meanwhile is never replaced; tapping the note puts the old text back.
  await composer(page).fill('');
  const second = 'my insta is lily_draws22';
  handle.hold();
  await send(page, second);
  await page.waitForSelector('.cc-pending', { timeout: 3000 });
  await composer(page).fill('a new idea');
  handle.release();
  await until(async () => (await page.locator('.cc-note').count()) >= 2, 'the second note', 5000);
  check(`[${size.name}] a note never replaces new typing`, (await composer(page).inputValue()) === 'a new idea');
  await page.locator('.cc-note').last().click();
  check(`[${size.name}] tapping the note puts the text back`, (await composer(page).inputValue()) === second);
  const afterButtons = await controls();
  check(`[${size.name}] no new button in the panel`, JSON.stringify(afterButtons) === JSON.stringify(formButtons), `${formButtons.join('|')} vs ${afterButtons.join('|')}`);

  if (size.isMobile) {
    // The keyboard takes the lower half: the composer stays in view.
    await page.setViewportSize({ width: size.viewport.width, height: 420 });
    await sleep(300);
    check(`[${size.name}] the composer stays in view with the keyboard open`, await inView(page, '.cc-panel .cc-form'));
    await page.screenshot({ path: join(SHOTS, `chat-keyboard-${size.name}.png`) });
    await page.setViewportSize(size.viewport);
  }
  check(`[${size.name}] no page errors`, handle.errors.length === 0, handle.errors.join(' | '));
  await watcher.close();
  await handle.context.close();
}

async function legacy(server, size) {
  const code = freshCode('CL');
  const handle = await newPage(size);
  const { page } = handle;
  await openStudio(handle, server.base, code);
  check(`[${size.name}] legacy: no strip`, (await page.locator('.cc-notice').count()) === 0);
  handle.hold();
  await send(page, 'hello in the old world');
  await sleep(300);
  check(`[${size.name}] legacy: no placeholder (the line shows when the server sends it)`, (await page.locator('.cc-pending').count()) === 0);
  handle.release();
  await page.waitForSelector('.cc-row.is-mine .cc-text', { timeout: 5000 });
  check(`[${size.name}] legacy: the line is delivered`, (await page.locator('.cc-row.is-mine .cc-text', { hasText: 'hello in the old world' }).count()) === 1);
  await page.screenshot({ path: join(SHOTS, `chat-legacy-${size.name}.png`) });
  if (size.isMobile) {
    await page.setViewportSize({ width: size.viewport.width, height: 420 });
    await sleep(300);
    check(`[${size.name}] legacy: the composer stays in view with the keyboard open`, await inView(page, '.cc-panel .cc-form'));
    await page.screenshot({ path: join(SHOTS, `chat-legacy-keyboard-${size.name}.png`) });
  }
  check(`[${size.name}] legacy: no page errors`, handle.errors.length === 0, handle.errors.join(' | '));
  await handle.context.close();
}

let gated;
let plain;
try {
  const runtime = await buildRuntime();
  gated = await startServer(runtime, { CHAT_GATE_ENABLED: 'true' });
  plain = await startServer(runtime, {});
  browser = await chromium.launch();
  for (const size of SIZES) await stripAndOwnLine(gated, size);
  for (const size of SIZES.filter((s) => s.name !== '390')) await legacy(plain, size);
} catch (error) {
  check('the run finished', false, error.stack || String(error));
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  await gated?.stop();
  await plain?.stop();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nchat-check-ui-verify: ${results.length - failed.length} of ${results.length} checks passed. Screenshots: ${SHOTS}`);
// Keep the screenshots, drop the build.
for (const dir of ['runtime', 'env', 'vite-cache']) rmSync(join(TMP, dir), { recursive: true, force: true });
if (typeof args.shots === 'string') rmSync(TMP, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
