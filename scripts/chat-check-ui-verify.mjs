/* eslint-env node */
/* global window, document, getComputedStyle */
// Chat checks in a real browser (chat spec 10.3). Work breakdown step 5: the notice strip and the sender's own line,
// under the strict filters (CHAT_GATE_ENABLED=true and no AI-check key), plus the legacy state. Step 10: with the AI
// check on (a mock model behind test/fixtures/openrouter-redirect.mjs; nothing outside 127.0.0.1 is ever called), a
// line another screen sees only after the verdict, the support note and its link, the host's chat alert toast, the
// "Couldn't check" note, and the personal-limit notes (daily, network, cooling off). Step 11 (--only=admin): the
// /admin Chat checks card from a seeded ledger (the 50, 80 and 100% banners, no pause control), a seeded room chat
// report (no Clear room) and the chat log's refusal chips. Step 12 (in --only=admin): Preserve on that report, the
// legal holds list under the card, and recording a CyberTipline number. Focus round 3 (F2-2, in strict and
// --only=pinned): the composer stays pinned and tappable with 1 to 6 people at 375x667, 375x812, 390x844 and 768x1024,
// and in MAIN with five people at 375x812 (N8). Focus round 4 (R3-4, R3-5, in strict, --only=pinned and
// --only=overlays): with the doodle pad, the reaction tray, the reply bar, and the reply bar with the tray, the composer
// stays in the panel and takes a tap, from 320x568 to 768x1024 and in landscape.
//
//   TMPDIR=/tmp/<short> node scripts/chat-check-ui-verify.mjs [--sizes=375,390,1280] [--shots=<dir>] [--only=strict|ai|admin|pinned|overlays]
//
// It builds the studio into a scratch folder under the OS temp folder, starts server.js twice on ports the OS hands
// out (the gate on; everything off), with accounts and every paid or outside service switched off, and drives
// Chromium at phone and desktop sizes. Nothing is written into the repository. Screenshots go to --shots (default:
// a folder in the scratch dir, printed at the end).
//
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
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
import { build } from 'vite';

import {
  CHAT_GIVEN_BACK_COPY, CHAT_MOD_ALERT_TOAST, CHAT_NOTICE, CHAT_NOTICE_HREF, CHAT_REFUSED_COPY, CHAT_SUPPORT_LINK, CHAT_SUPPORT_NOTE,
} from '../src/data/chatCheck.js';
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

async function startServer(runtime, env, nodeArgs = [], seed = null) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  seed?.(dataDir);
  const port = await freePort();
  const child = spawn(process.execPath, [...nodeArgs, 'server.js'], {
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
  // The private-room chip does not contradict the strip: chat is checked here too, only drawings differ.
  const chip = await page.locator('.room-prompt-chip').allTextContents();
  check(`[${size.name}] the private-room chip says only drawings are not auto-checked`,
    chip.length === 1 && /Drawings in private rooms aren't auto-checked/.test(chip[0]) && !/not auto-moderated/.test(chip[0]), JSON.stringify(chip));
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
  // Notes sit in time order: a newer line goes below them, in view, while they are still shown.
  const newer = `newer line ${size.name}`;
  await sendKey(page, newer);
  await until(async () => (await page.locator('.cc-row.is-mine:not(.cc-pending) .cc-text', { hasText: newer }).count()) === 1, 'the newer line', 5000);
  await sleep(300);
  const order = await page.evaluate((want) => {
    const log = document.querySelector('.cc-log').getBoundingClientRect();
    const notes = [...document.querySelectorAll('.cc-log .cc-note')];
    const line = [...document.querySelectorAll('.cc-log .cc-row.is-mine .cc-text')].find((n) => n.textContent === want)?.getBoundingClientRect();
    const lastNote = notes[notes.length - 1]?.getBoundingClientRect();
    return { notes: notes.length, below: Boolean(line && lastNote && line.top >= lastNote.bottom), inLog: Boolean(line && line.top >= log.top && line.bottom <= log.bottom + 1) };
  }, newer);
  check(`[${size.name}] a newer line sits below the older notes and in view`, order.notes >= 2 && order.below && order.inLog, JSON.stringify(order));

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
  const chip = await page.locator('.room-prompt-chip').allTextContents();
  check(`[${size.name}] legacy: the private-room chip keeps today's words`, chip.length === 1 && /not auto-moderated like public rooms/.test(chip[0]), JSON.stringify(chip));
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

// ---- The composer stays pinned (focus round 3, F2-2) ---------------------------------------------------------

// With the people roster on two or three rows (long names, 3 to 6 people) the chat panel once pushed the message box
// under the quickbar when chat opened. The room rows now scroll inside the panel and the conversation gives up height
// first: the header, the strip and the composer always stay in view, and every person can be reached in the panel.
const PINNED_SIZES = [
  { name: '375x667', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true },
  { name: '375x812', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
  { name: '390x844', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: '768x1024', viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true },
];
const PINNED_PEOPLE = ['Crispy Fox', 'Disco Lark', 'Neon Whale', 'Zesty Koala', 'Doodle Seal'];

const pinnedGeometry = (page) => page.evaluate(() => {
  const rect = (node) => { const r = node.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
  const panel = document.querySelector('.cc-panel');
  const hits = (node) => {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(at && (at === node || node.contains(at)));
  };
  const extras = panel.querySelector('.cc-extras');
  const people = [...panel.querySelectorAll('.mp-participant:not(.rb-roster-bot)')];
  // Every person can be reached: scroll the room rows to the end and the last chip is inside them.
  let lastReachable = true;
  if (extras && people.length) {
    extras.scrollTop = extras.scrollHeight;
    const e = extras.getBoundingClientRect();
    const last = people[people.length - 1].getBoundingClientRect();
    lastReachable = last.top >= e.top - 1 && last.bottom <= e.bottom + 1;
    extras.scrollTop = 0;
  }
  return {
    people: people.length,
    panel: rect(panel),
    form: rect(panel.querySelector('.cc-form')),
    notice: panel.querySelector('.cc-notice') ? rect(panel.querySelector('.cc-notice')) : null,
    head: rect(panel.querySelector('.cc-head')),
    log: rect(panel.querySelector('.cc-log')),
    panelScrolls: panel.scrollHeight - panel.clientHeight,
    panelScrollTop: panel.scrollTop,
    inputHit: hits(panel.querySelector('.cc-form input')),
    sendHit: hits(panel.querySelector('.cc-send')),
    noticeHit: hits(panel.querySelector('.cc-notice')),
    lastReachable,
    wide: document.documentElement.scrollWidth - window.innerWidth,
  };
});

// Renames a sim client and waits for the roster that shows the name: 15 s, and the rename is sent once more if that
// roster has not come (chat focus round 5, FV4-6: a 5 s wait timed out on a loaded machine). Only test robustness.
async function renameTo(other, name) {
  const renamed = (m) => m.type === 'userList' && m.users?.some((u) => u.id === other.connected.userId && u.name === name);
  other.send({ type: 'rename', name });
  try {
    await other.waitFor(renamed, { timeoutMs: 15_000, label: `renamed ${name}` });
  } catch {
    other.send({ type: 'rename', name });
    await other.waitFor(renamed, { timeoutMs: 15_000, label: `renamed ${name} (sent again)` });
  }
}

async function composerPinned(gated) {
  for (const size of PINNED_SIZES) {
    for (const room of [freshCode('CP'), ...(size.name === '375x812' ? ['MAIN'] : [])]) {
      const where = `[${size.name}] ${room === 'MAIN' ? 'MAIN' : 'private room'}`;
      const handle = await newPage(size);
      const { page } = handle;
      await openStudio(handle, gated.base, room);
      const others = [];
      const counts = room === 'MAIN' ? [5] : [1, 2, 3, 4, 5, 6];
      try {
        for (const want of counts) {
          while (others.length < want - 1) {
            const name = PINNED_PEOPLE[others.length];
            const other = new SimClient(gated.ws, { room, caps: ['chat2'], userKey: `pinned${size.name}${room}${others.length}` });
            await other.connect();
            others.push(other);
            await renameTo(other, name);
          }
          await until(() => page.evaluate((n) => document.querySelectorAll('.cc-panel .mp-participant:not(.rb-roster-bot)').length === n, want), `${want} people in the roster`, 8000);
          await sleep(300);
          const g = await pinnedGeometry(page);
          const detail = JSON.stringify(g);
          check(`${where}, ${want} people: the composer is inside the panel`, g.form.top >= g.panel.top && g.form.bottom <= g.panel.bottom + 1, detail);
          check(`${where}, ${want} people: the message box and Send can be tapped`, g.inputHit && g.sendHit, detail);
          check(`${where}, ${want} people: the header and the strip stay in view`, g.head.top >= g.panel.top && g.notice && g.notice.bottom <= g.panel.bottom && g.noticeHit, detail);
          check(`${where}, ${want} people: the panel itself does not scroll; the conversation keeps room`, g.panelScrolls <= 1 && g.panelScrollTop === 0 && g.log.bottom - g.log.top >= 48, detail);
          check(`${where}, ${want} people: every person can be reached in the panel`, g.lastReachable, detail);
          check(`${where}, ${want} people: no sideways page scroll`, g.wide <= 0, detail);
          if (want === 4 || want === 5 || want === 6) await page.screenshot({ path: join(SHOTS, `chat-pinned-${size.name}-${room === 'MAIN' ? 'main' : 'private'}-${want}p.png`) });
        }
        // Typing still works where it is.
        await composer(page).fill('hello there');
        await page.locator('.cc-panel .cc-send').click();
        await page.waitForSelector('.cc-row.is-mine .cc-text', { timeout: 5000 });
        const g = await pinnedGeometry(page);
        check(`${where}: after a message the composer is still pinned and tappable`, g.form.bottom <= g.panel.bottom + 1 && g.inputHit && g.panelScrolls <= 1, JSON.stringify(g));
        check(`${where}: no page errors`, handle.errors.length === 0, handle.errors.join(' | '));
      } finally {
        for (const other of others) await other.close().catch(() => {});
        await handle.context.close();
      }
    }
  }
}

// ---- The composer with the doodle pad, the reaction tray and the reply bar (focus round 4, R3-4, R3-5) ----------

// With the doodle pad open the conversation gives way first (its focus mode), so the pad's buttons and the composer
// fit inside the panel; with the big-reaction tray open, alone or while replying, the composer is still in the panel
// and clear of the quickbar (the reply bar steps aside until the tray closes, and comes back). Private room, 3 and 6
// people, at the phone sizes where they once overflowed and at a tablet. The pad is not checked at 320x568 and in
// landscape (667x375): its canvas does not fit there, at 6f11aee either (a known limit, handoff notes).
const OVERLAY_SIZES = [
  { name: '375x667', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, pad: true },
  { name: '360x640', viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, pad: true },
  { name: '320x568', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, pad: false },
  { name: '375x812', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, pad: true },
  { name: '390x844', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, pad: true },
  { name: '667x375', viewport: { width: 667, height: 375 }, isMobile: true, hasTouch: true, pad: false },
  { name: '768x1024', viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, pad: true },
];
const overlayGeometry = (page) => page.evaluate(() => {
  const rect = (node) => { if (!node) return null; const r = node.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right) }; };
  const hits = (node) => {
    if (!node) return false;
    const r = node.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(at && (at === node || node.contains(at)));
  };
  const panel = document.querySelector('.cc-panel');
  const pad = panel.querySelector('.doodle-pad');
  const padButtons = pad ? [...pad.querySelectorAll('button')] : [];
  const quickbar = document.querySelector('.mobile-quickbar');
  return {
    panel: rect(panel), form: rect(panel.querySelector('.cc-form')), quickbar: rect(quickbar), pad: rect(pad),
    padButtons: padButtons.length, padButtonsHit: padButtons.filter(hits).length,
    tray: rect(panel.querySelector('.cc-hype-tray')), trayButtonHit: hits(panel.querySelector('.cc-hype-tray button')),
    replying: Boolean(panel.querySelector('.cc-replying')),
    inputHit: hits(panel.querySelector('.cc-form input')), sendHit: hits(panel.querySelector('.cc-send')),
    panelScrolls: panel.scrollHeight - panel.clientHeight,
  };
});
const composerFits = (g) => g.form.top >= g.panel.top && g.form.bottom <= g.panel.bottom + 1 && g.inputHit && g.sendHit
  && (!g.quickbar || g.quickbar.bottom <= g.quickbar.top || g.form.bottom <= g.quickbar.top + 1);

async function composerOverlays(gated) {
  for (const size of OVERLAY_SIZES) {
    for (const want of [3, 6]) {
      const room = freshCode('CO');
      const where = `[${size.name}] private room, ${want} people`;
      const others = [];
      for (const name of PINNED_PEOPLE.slice(0, want - 1)) {
        const other = new SimClient(gated.ws, { room, caps: ['chat2'], userKey: `overlay${size.name}${room}${others.length}` });
        await other.connect();
        others.push(other);
        await renameTo(other, name);
      }
      others[0].send({ type: 'chat', message: 'look at my castle', clientId: `ov${String(Date.now()).slice(-14).padStart(14, '0')}` });
      const handle = await newPage(size);
      const { page } = handle;
      try {
        await openStudio(handle, gated.base, room);
        await until(() => page.evaluate((n) => document.querySelectorAll('.cc-panel .mp-participant:not(.rb-roster-bot)').length === n, want), `${want} people in the roster`, 8000);
        await page.waitForSelector('.cc-row:not(.is-mine) .cc-bubble', { timeout: 8000 });
        let g;
        if (size.pad) {
          // The doodle pad.
          await page.locator('.cc-form .cc-hype-btn').nth(1).click();
          await page.waitForSelector('.cc-panel .doodle-pad', { timeout: 4000 });
          await sleep(300);
          g = await overlayGeometry(page);
          check(`${where}: with the doodle pad open the composer is in the panel and takes a tap`, composerFits(g), JSON.stringify(g));
          check(`${where}: with the doodle pad open every pad button takes a tap (Send too)`, g.padButtons > 0 && g.padButtonsHit === g.padButtons, JSON.stringify(g));
          if (want === 6) await page.screenshot({ path: join(SHOTS, `chat-overlay-${size.name}-pad.png`) });
          await page.locator('.cc-form .cc-hype-btn').nth(1).click();
          await page.waitForSelector('.cc-panel .doodle-pad', { state: 'detached', timeout: 4000 });
        }
        // The reaction tray alone.
        await page.locator('.cc-form .cc-hype-btn').first().click();
        await page.waitForSelector('.cc-hype-tray', { timeout: 4000 });
        await sleep(250);
        g = await overlayGeometry(page);
        check(`${where}: with the reaction tray open the composer is in the panel and takes a tap`, composerFits(g) && g.trayButtonHit, JSON.stringify(g));
        await page.locator('.cc-form .cc-hype-btn').first().click();
        await page.waitForSelector('.cc-hype-tray', { state: 'detached', timeout: 4000 });
        // The reply bar, then the tray on top of it.
        await page.locator('.cc-row:not(.is-mine) .cc-bubble').first().click();
        await page.locator('.cc-picker-reply').click({ timeout: 4000 });
        await page.waitForSelector('.cc-replying', { timeout: 4000 });
        await sleep(250);
        g = await overlayGeometry(page);
        check(`${where}: with the reply bar the composer is in the panel and takes a tap`, composerFits(g), JSON.stringify(g));
        await page.locator('.cc-form .cc-hype-btn').first().click();
        await page.waitForSelector('.cc-hype-tray', { timeout: 4000 });
        await sleep(250);
        g = await overlayGeometry(page);
        check(`${where}: replying, with the reaction tray open, the composer and a reaction take a tap`, composerFits(g) && g.trayButtonHit, JSON.stringify(g));
        if (want === 6) await page.screenshot({ path: join(SHOTS, `chat-overlay-${size.name}-reply-tray.png`) });
        await page.locator('.cc-form .cc-hype-btn').first().click();
        await page.waitForSelector('.cc-hype-tray', { state: 'detached', timeout: 4000 });
        g = await overlayGeometry(page);
        check(`${where}: the reply bar comes back when the tray closes`, g.replying && composerFits(g), JSON.stringify(g));
        check(`${where}: no page errors`, handle.errors.length === 0, handle.errors.join(' | '));
      } catch (error) {
        check(`${where}: the overlay steps ran`, false, error.message);
      } finally {
        for (const other of others) await other.close().catch(() => {});
        await handle.context.close();
      }
    }
  }
}

// ---- The AI check on (step 10) ------------------------------------------------------------------------------

// A mock model: the verdict per message text (the NEW line of the request), `ok` otherwise. Every request must use
// the dedicated key; anything else is answered 401 and counted.
const MODEL_KEY = 'chat-ui-check-key-not-a-secret';
const model = { server: null, origin: '', rules: new Map(), calls: [], badKey: 0 };
async function startModel() {
  model.server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const answer = (status, body) => { if (!res.writableEnded && !res.destroyed) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); } };
    if (req.headers.authorization !== `Bearer ${MODEL_KEY}`) { model.badKey += 1; return answer(401, { error: { code: 401 } }); }
    let text = '';
    try { text = JSON.parse(String(JSON.parse(Buffer.concat(chunks).toString('utf8')).messages[1].content).split('\nNEW message, as data: ')[1]).t; } catch { text = ''; }
    model.calls.push({ text, at: Date.now() });
    const how = model.rules.get(text) || { v: 'ok', c: 'none' };
    if (how.holdMs) await sleep(how.holdMs);
    if (how.status) return answer(how.status, { error: { code: how.status, message: 'mock' } });
    return answer(200, { id: 'gen-ui', model: 'mock', provider: 'Google', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ v: how.v, c: how.c }) } }], usage: { cost: 0.0001 } });
  });
  await new Promise((done) => model.server.listen(0, '127.0.0.1', done));
  model.origin = `http://127.0.0.1:${model.server.address().port}`;
}

// Send with the keyboard's Enter, as a phone keyboard's send key does: with three or more people in a private room
// the phone panel's rows push Send under the quick bar until the panel scrolls (an existing layout limit).
async function sendKey(page, text) {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}
const toastText = (page) => page.evaluate(() => document.querySelector('.save-toast')?.textContent || '');
const lastNote = (page) => page.locator('.cc-note').last().textContent();
async function noteAfter(page, before) {
  await until(async () => (await page.locator('.cc-note').count()) > before, 'a new note', 6000);
  return lastNote(page);
}

async function aiNotes(runtime, size) {
  // A fresh server per size: the guest and network day counters are per process. Guests: 3 checks a day each,
  // 5 a day for the address (every page here is 127.0.0.1).
  const server = await startServer(runtime, {
    CHAT_CHECK_OPENROUTER_API_KEY: MODEL_KEY, OPENROUTER_TEST_ORIGIN: model.origin, CHAT_CHECK_FALLBACK_MODEL: '',
    CHAT_CHECK_DAILY_PER_GUEST: '3', CHAT_CHECK_DAILY_PER_IP: '5',
  }, ['--import', join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs')]);
  const tag = `[${size.name}] AI check`;
  try {
    const code = freshCode('CA');
    const host = await newPage(size); // the first person in an ownerless private room hosts it
    const { page } = host;
    await openStudio(host, server.base, code);
    check(`${tag}: the strip shows`, (await page.locator('.cc-notice').textContent()) === CHAT_NOTICE);
    const other = new SimClient(server.ws, { room: code, name: 'other', caps: ['chat2'], userKey: `uiother${size.name}device` });
    await other.connect();
    // 1. Another screen sees the line only after the model answers.
    const held = `held for the model ${size.name}`;
    model.rules.set(held, { v: 'ok', c: 'none', holdMs: 900 });
    await sendKey(page, held);
    await until(() => model.calls.some((c) => c.text === held), 'the model call', 6000);
    await page.waitForSelector('.cc-pending', { timeout: 3000 });
    check(`${tag}: the own line shows at once while the model reads it`, (await page.locator('.cc-pending .cc-text').textContent()) === held);
    check(`${tag}: another screen has not seen it yet`, !other.all('chat').some((m) => m.message === held));
    const seen = await other.waitFor((m) => m.type === 'chat' && m.message === held, { timeoutMs: 4000 }).catch(() => null);
    const callAt = model.calls.find((c) => c.text === held).at;
    check(`${tag}: another screen sees it after the verdict`, Boolean(seen) && Date.now() - callAt >= 850);
    await until(async () => (await page.locator('.cc-pending').count()) === 0, 'the placeholder to settle', 5000);
    // 2. The support note: the sender alone, with its link to the Safety page's help section in a new tab.
    const sad = 'i want to kill myself';
    model.rules.set(sad, { v: 'report', c: 'self_harm' });
    await sendKey(page, sad);
    const note = page.locator('.cc-row.is-system', { hasText: CHAT_SUPPORT_NOTE });
    await note.first().waitFor({ timeout: 6000 });
    const link = note.first().locator('a.cc-sys-link');
    check(`${tag}: the support note shows once`, (await note.count()) === 1);
    check(`${tag}: its link says "${CHAT_SUPPORT_LINK.label}" and opens ${CHAT_SUPPORT_LINK.href} in a new tab`,
      (await link.count()) === 1 && (await link.textContent()) === CHAT_SUPPORT_LINK.label
        && (await link.getAttribute('href')) === CHAT_SUPPORT_LINK.href && (await link.getAttribute('target')) === '_blank');
    const linkBox = await link.boundingBox();
    check(`${tag}: the link is a tap-sized target`, linkBox && linkBox.height >= 30, JSON.stringify(linkBox));
    await sleep(200);
    check(`${tag}: the other screen never gets the note`, !other.all('chat').some((m) => m.message === CHAT_SUPPORT_NOTE));
    check(`${tag}: a host is never alerted about their own line`, !/flagged|stopped/.test(await toastText(page)), await toastText(page));
    await page.screenshot({ path: join(SHOTS, `chat-support-note-${size.name}.png`) });
    // 3. The host hears a stopped line as a chat alert, never the words.
    const unkind = `you draw like a baby ${size.name}`;
    model.rules.set(unkind, { v: 'refuse', c: 'bullying' });
    other.send({ type: 'chat', message: unkind, clientId: `ab${size.name}`.padEnd(16, '0') });
    await until(async () => (await toastText(page)) === CHAT_MOD_ALERT_TOAST, 'the host toast', 6000);
    check(`${tag}: the host's toast says a chat message was stopped`, (await toastText(page)) === CHAT_MOD_ALERT_TOAST);
    check(`${tag}: the host never sees the words`, !(await page.locator('.cc-panel').textContent()).includes('baby'));
    await page.screenshot({ path: join(SHOTS, `chat-host-alert-${size.name}.png`) });
    // 4. A message the model could not check comes back with its note and its text.
    let notes = await page.locator('.cc-note').count();
    const fails = 'can you help me with the sky';
    model.rules.set(fails, { status: 503 });
    await sendKey(page, fails);
    check(`${tag}: a hand-back shows "Couldn't check"`, (await noteAfter(page, notes)) === CHAT_GIVEN_BACK_COPY.unchecked);
    check(`${tag}: and its text is back in the composer`, (await composer(page).inputValue()) === fails);
    await page.screenshot({ path: join(SHOTS, `chat-given-back-${size.name}.png`) });
    // 5. The sender's own daily limit (3 here): a note, the text back, never delivered.
    await composer(page).fill('');
    notes = await page.locator('.cc-note').count();
    await sendKey(page, 'one more for today');
    check(`${tag}: the daily limit note`, (await noteAfter(page, notes)) === CHAT_REFUSED_COPY.daily_limit);
    check(`${tag}: the composer is in view with the note`, await inView(page, '.cc-panel .cc-form'));
    await page.screenshot({ path: join(SHOTS, `chat-daily-limit-${size.name}.png`) });
    // 6. The network's limit (5 here) for another guest on the same address; then three contact details pause it.
    const guest = await newPage(size);
    await openStudio(guest, server.base, code);
    const g = guest.page;
    await sendKey(g, 'hi everyone'); // the address's fifth check
    await until(async () => (await g.locator('.cc-pending').count()) === 0, 'the line to settle', 6000);
    notes = await g.locator('.cc-note').count();
    await sendKey(g, 'hello again');
    check(`${tag}: the network limit note`, (await noteAfter(g, notes)) === CHAT_REFUSED_COPY.network_limit);
    const fit = await g.evaluate(() => {
      const n = [...document.querySelectorAll('.cc-note')].pop().getBoundingClientRect();
      const f = document.querySelector('.cc-panel .cc-form').getBoundingClientRect();
      return { noteBottom: n.bottom, formTop: f.top, lines: Math.round(n.height / 15) };
    });
    check(`${tag}: it never covers the composer`, fit.noteBottom <= fit.formTop + 1 && (await inView(g, '.cc-panel .cc-form')), JSON.stringify(fit));
    await g.screenshot({ path: join(SHOTS, `chat-network-limit-${size.name}.png`) });
    // (At most four notes stay on screen, so these wait for the line to settle and the newest note to say it.)
    const settledAs = async (copy) => {
      await until(async () => (await g.locator('.cc-pending').count()) === 0 && (await lastNote(g)) === copy, `the note "${copy}"`, 6000);
      return true;
    };
    for (const text of ['add me on snap bob22', 'text me 555 123 4567', 'my insta is lily_draws22']) {
      await composer(g).fill('');
      await sendKey(g, text);
      await settledAs(CHAT_REFUSED_COPY.contact_details);
      await sleep(150);
    }
    await composer(g).fill('');
    await sendKey(g, 'sorry');
    check(`${tag}: the cooling-off note`, await settledAs(CHAT_REFUSED_COPY.cooling_off).catch(() => false));
    await g.screenshot({ path: join(SHOTS, `chat-cooling-off-${size.name}.png`) });
    check(`${tag}: every model request used the dedicated key`, model.badKey === 0);
    check(`${tag}: no page errors`, host.errors.length === 0 && guest.errors.length === 0, [...host.errors, ...guest.errors].join(' | '));
    await other.close();
    await host.context.close();
    await guest.context.close();
  } finally {
    await server.stop();
  }
}

// A guest's phone switches networks right after sending: the page's socket dies while the server's end of it stays
// open (no heartbeat), the line is delivered under the old socket and its chat_settled is lost with it. The page
// reconnects: the delivered line is not handed back (no "Couldn't check", nothing back in the box, no second copy).
// A line the old socket never got delivered is still handed back.
async function halfOpenReconnect(runtime, size) {
  const server = await startServer(runtime, {
    CHAT_CHECK_OPENROUTER_API_KEY: MODEL_KEY, OPENROUTER_TEST_ORIGIN: model.origin, CHAT_CHECK_FALLBACK_MODEL: '',
  }, ['--import', join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs')]);
  const tag = `[${size.name}] half-open reconnect`;
  try {
    const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });
    contexts.push(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    const sockets = [];
    await page.routeWebSocket(/\/ws\?room=/, (ws) => {
      const upstream = ws.connectToServer();
      const conn = { ws, deaf: false };
      sockets.push(conn);
      ws.onMessage((message) => upstream.send(message));
      upstream.onMessage((message) => { if (!conn.deaf) ws.send(message); });
      ws.onClose(() => {}); // the server's end stays open
      upstream.onClose(() => { try { ws.close(); } catch { /* gone */ } });
    });
    const code = freshCode('CZ');
    await openStudio({ page, size }, server.base, code);
    const observer = new SimClient(server.ws, { room: code, name: 'observer', caps: ['chat2'], userKey: `halfopenobs${size.name}dev` });
    await observer.connect();
    const drop = async (text) => {
      const before = sockets.length;
      await sendKey(page, text);
      await sleep(60);
      sockets.at(-1).deaf = true;
      sockets.at(-1).ws.close();
      await until(() => sockets.length > before, 'the page to reconnect', 15_000);
    };
    // 1. Delivered under the old socket.
    const delivered = `delivered before the switch ${size.name}`;
    model.rules.set(delivered, { v: 'ok', c: 'none', holdMs: 300 });
    await drop(delivered);
    await observer.waitFor((m) => m.type === 'chat' && m.message === delivered, { timeoutMs: 8000 });
    await sleep(6500); // past the 5 s grace
    const notes = await page.locator('.cc-note').allTextContents();
    check(`${tag}: a delivered line is not handed back`, !notes.some((n) => n.includes(CHAT_GIVEN_BACK_COPY.unchecked)), JSON.stringify(notes));
    check(`${tag}: nothing goes back in the box`, (await composer(page).inputValue()) === '');
    check(`${tag}: the line shows once in the log`, (await page.locator('.cc-log .cc-text', { hasText: delivered }).count()) === 1);
    await page.screenshot({ path: join(SHOTS, `chat-half-open-${size.name}.png`) });
    // 1b. Delivered under the old socket with a text the server cleaned (the spaces collapsed), so the page cannot
    // match it by text: the server replays the old socket's chat_settled to the new one (settled by clientId).
    const typedClean = `cleaned  before the switch ${size.name} \u2764\uFE0F`;
    const shownClean = `cleaned before the switch ${size.name} \u2764\uFE0F`;
    model.rules.set(typedClean, { v: 'ok', c: 'none', holdMs: 300 });
    await drop(typedClean);
    await observer.waitFor((m) => m.type === 'chat' && m.message === shownClean, { timeoutMs: 8000 });
    await sleep(6500); // past the 5 s grace
    const notesClean = await page.locator('.cc-note').allTextContents();
    check(`${tag}: a delivered line the server cleaned is not handed back`, !notesClean.some((n) => n.includes(CHAT_GIVEN_BACK_COPY.unchecked)), JSON.stringify(notesClean));
    check(`${tag}: ...and nothing goes back in the box`, (await composer(page).inputValue()) === '');
    check(`${tag}: ...and it shows once in the log`, (await page.locator('.cc-log .cc-text', { hasText: shownClean }).count()) === 1);
    // 2. Never delivered: the model hands it back after its deadline, so the old socket settles it as given back.
    const lost = `lost in the switch ${size.name}`;
    model.rules.set(lost, { v: 'ok', c: 'none', holdMs: 8000 });
    await drop(lost);
    await until(async () => (await page.locator('.cc-note').allTextContents()).some((n) => n.includes(CHAT_GIVEN_BACK_COPY.unchecked)), 'the hand-back note', 12_000);
    check(`${tag}: a line that was not delivered is still handed back`, true);
    check(`${tag}: the observer saw the delivered lines once and the lost one never`,
      observer.all('chat').filter((m) => m.message === delivered).length === 1
      && observer.all('chat').filter((m) => m.message === shownClean).length === 1 && !observer.all('chat').some((m) => m.message === lost));
    check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await observer.close();
    await context.close();
  } finally {
    await server.stop();
  }
}

// ---- /admin (step 11) ----------------------------------------------------------------------------------------

const ADMIN_KEY = 'chat-ui-admin-key-not-a-secret';
const REPORT_ROOM = 'CHATRPT1';
function seedAdmin(level) {
  return (dataDir) => {
    const month = new Date().toISOString().slice(0, 7);
    const cap = 20_000_000;
    const spent = level === 100 ? cap - 500 : Math.round(cap * (level / 100 + 0.02));
    const alerts = Object.fromEntries([50, 80, 100].filter((t) => t <= level).map((t) => [t, Date.now() - 60_000]));
    writeFileSync(join(dataDir, '.chat-check.json'), JSON.stringify({
      version: 2, month, spent, block: 0, alerts,
      totals: { checks: 4200, ok: 4100, reported: 60, refused: 30, givenBack: 10, unclear: 2, failed: 8, declined: 1, truncated: 0, hedged: 400, unchecked: 12 },
    }), { mode: 0o600 });
    const now = Date.now();
    writeFileSync(join(dataDir, '.reports.json'), JSON.stringify([{
      id: 'rep_chatui1', ts: now - 120_000, room: REPORT_ROOM, kind: 'chat', source: 'auto', urgent: true, status: 'open',
      reporterName: 'auto-mod', reason: 'auto: room chat, AI check: hate',
      chat: { mode: 'checked', verdict: 'refuse', category: 'hate', model: 'anthropic/claude-haiku-5.5', sender: { key: 'dev:uitestdevice01', name: 'Testy Otter' } },
      chatContext: [
        { name: 'Sunny Fox', message: 'look at my dragon', ts: now - 180_000 },
        { name: 'Testy Otter', message: 'zz a hateful line', ts: now - 120_000, refused: true },
      ],
    }]));
    mkdirSync(join(dataDir, '.chatlog'), { recursive: true });
    writeFileSync(join(dataDir, '.chatlog', `${REPORT_ROOM}.jsonl`), [
      { ts: now - 9000, room: REPORT_ROOM, userId: 'u1', profileId: null, name: 'Sunny Fox', message: 'look at my dragon', check: { v: 'ok', c: 'none', m: 'anthropic/claude-haiku-5.5' } },
      { ts: now - 8000, room: REPORT_ROOM, userId: 'u2', profileId: null, name: 'Testy Otter', message: null, blocked: 'check', refused: { by: 'check', c: 'personal_info' } },
      { ts: now - 7000, room: REPORT_ROOM, userId: 'u2', profileId: null, name: 'Testy Otter', message: null, blocked: 'gate', refused: { by: 'gate', error: 'contact_details', rule: 'swap' } },
      { ts: now - 6000, room: REPORT_ROOM, userId: 'u1', profileId: null, name: 'Sunny Fox', message: 'that is **** lol', unchecked: 'budget' },
    ].map((line) => `${JSON.stringify(line)}\n`).join(''));
  };
}

async function adminCard(runtime, level) {
  const server = await startServer(runtime, {
    CHAT_CHECK_OPENROUTER_API_KEY: MODEL_KEY, OPENROUTER_TEST_ORIGIN: 'http://127.0.0.1:9', CHAT_CHECK_FALLBACK_MODEL: '',
  }, ['--import', join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs')], seedAdmin(level));
  try {
    for (const size of SIZES) {
      const tag = `[${size.name}] admin ${level}%`;
      const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });
      contexts.push(context);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(`${server.base}/admin`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('input[type=password]', { timeout: 20_000 });
      await page.fill('input[type=password]', ADMIN_KEY);
      await page.click('text=Unlock');
      await page.waitForSelector('.admin-portal', { timeout: 20_000 });
      const card = page.locator('section.admin-chat-check');
      await card.waitFor({ timeout: 20_000 });
      const banner = card.locator('.admin-chat-banner').first();
      const wanted = level === 100
        ? /^AI checks are paused until \w+ 1: chat uses the strict filters\.$/
        : new RegExp(`^Chat checks have used ${level}% of this month's budget\\.$`);
      check(`${tag}: the ${level}% banner`, (await banner.count()) === 1 && wanted.test(await banner.textContent()) && (await banner.getAttribute('class')).includes(`is-${level}`), await banner.textContent().catch(() => ''));
      const badge = await card.locator('h2 .admin-badge').textContent();
      check(`${tag}: the state badge`, level === 100 ? badge.startsWith("Strict filters: this month's $20 is used up") : badge === 'Checking every message' || badge.startsWith('Strict filters: today'), badge);
      const buttons = await card.locator('button').allTextContents();
      const toggles = await card.locator('input, select, [role="switch"]').count();
      check(`${tag}: no pause control (one button: Try one check, no toggle)`, buttons.length === 1 && buttons[0] === 'Try one check' && toggles === 0, `${buttons.join('|')}; ${toggles} toggles`);
      check(`${tag}: spend and counts`, /\$\d+\.\d\d of \$20\.00 this month/.test(await card.textContent()) && (await card.locator('.admin-chat-table tbody tr').count()) >= 10);
      const report = page.locator('.admin-report', { hasText: `Room ${REPORT_ROOM} · chat` });
      const actions = await report.locator('button').allTextContents();
      check(`${tag}: the chat report renders without Clear room`, (await report.count()) === 1 && !actions.some((t) => /Clear room/.test(t)), actions.join('|'));
      check(`${tag}: Watch, Block {sender}, Lift chat pause, Preserve, Resolve`, ['🕵️ Watch (invisible)', 'Block Testy Otter', 'Lift chat pause', 'Preserve', 'Resolve'].every((t) => actions.includes(t)), actions.join('|'));
      const reportText = await report.textContent();
      check(`${tag}: the header, the urgent mark and the refused line`, /flagged automatically \(hate\)/.test(reportText) && /urgent/.test(reportText) && /zz a hateful line \(refused\)/.test(reportText), reportText.slice(0, 160));
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(`${tag}: no sideways page scroll`, wide <= 0, `${wide}px`);
      await card.screenshot({ path: join(SHOTS, `admin-chat-card-${level}-${size.name}.png`) });
      if (level === 50) {
        await report.screenshot({ path: join(SHOTS, `admin-chat-report-${size.name}.png`) });
        // Lifting a pause that is not there says so.
        await report.locator('button', { hasText: 'Lift chat pause' }).click();
        await until(async () => /has no chat pause/.test(await report.textContent()), 'the lift answer', 6000);
        check(`${tag}: Lift chat pause answers`, true);
        // Preserve (a legal hold) and the list under the card. One server serves every size: the first size makes
        // the hold and records its number, the later ones are told it is already preserved.
        const holdsList = page.locator('section.admin-holds');
        await holdsList.waitFor({ timeout: 10_000 });
        await until(async () => !/Loading the legal holds/.test(await holdsList.textContent()), 'the legal holds list', 6000);
        const first = /No legal holds\./.test(await holdsList.textContent());
        await report.locator('button', { hasText: /^Preserve$/ }).click();
        const why = report.locator('.admin-hold-form select');
        check(`${tag}: Preserve asks why`, (await why.count()) === 1 && (await why.locator('option').count()) === 3);
        await report.screenshot({ path: join(SHOTS, `admin-chat-preserve-${size.name}.png`) });
        await report.locator('button', { hasText: 'Preserve this report' }).click();
        if (first) {
          await until(async () => /Preserved until/.test(await report.textContent()), 'the preserve answer', 6000);
          await until(async () => (await holdsList.locator('.admin-hold').count()) === 1, 'the hold in the list', 6000);
          const holdText = await holdsList.textContent();
          check(`${tag}: the hold is listed with its reason, dates and the number reminder`, /rep_chatui1/.test(holdText) && /CyberTipline report/.test(holdText) && /Held .* expires /.test(holdText) && /Record the CyberTipline number by/.test(holdText), holdText.slice(0, 200));
          await holdsList.locator('input').fill('12345678');
          await holdsList.locator('button', { hasText: 'Save number' }).click();
          await until(async () => /CyberTipline report 12345678/.test(await holdsList.textContent()), 'the recorded number', 6000);
          check(`${tag}: the CyberTipline number is recorded and the reminder goes`, !/Record the CyberTipline number by/.test(await holdsList.textContent()));
        } else {
          await until(async () => /already preserved/.test(await report.textContent()), 'the already-preserved answer', 6000);
          check(`${tag}: a second Preserve says it is already preserved`, /CyberTipline report 12345678/.test(await holdsList.textContent()));
        }
        const holdButtons = await holdsList.locator('button, input').evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect()).map((r) => [Math.round(r.right), Math.round(r.height), window.innerWidth]));
        check(`${tag}: the hold controls fit the screen and are tap-sized`, holdButtons.length >= 3 && holdButtons.every(([right, height, width]) => right <= width && height >= 40), JSON.stringify(holdButtons));
        const wideAfter = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        check(`${tag}: no sideways page scroll with the hold form`, wideAfter <= 0, `${wideAfter}px`);
        await holdsList.screenshot({ path: join(SHOTS, `admin-legal-holds-${size.name}.png`) });
        // The chat log tab: the refusal and strict-filter chips.
        await page.click('text=Chat log');
        await until(async () => (await page.locator('.admin-chat-chip').count()) >= 3, 'the chat log chips', 15_000).catch(() => {});
        const chips = await page.locator('.admin-chat-chip').allTextContents();
        check(`${tag}: chat log chips`, ['refused (check: personal_info)', 'refused (gate)', 'filters only'].every((c) => chips.includes(c)), chips.join('|'));
        await page.screenshot({ path: join(SHOTS, `admin-chat-log-${size.name}.png`) });
      }
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await server.stop();
  }
}

let gated;
let plain;
try {
  const runtime = await buildRuntime();
  gated = await startServer(runtime, { CHAT_GATE_ENABLED: 'true' });
  plain = await startServer(runtime, {});
  browser = await chromium.launch();
  if (!args.only || args.only === 'strict') {
    for (const size of SIZES) await stripAndOwnLine(gated, size);
    for (const size of SIZES.filter((s) => s.name !== '390')) await legacy(plain, size);
  }
  if (!args.only || args.only === 'strict' || args.only === 'pinned') await composerPinned(gated);
  if (!args.only || args.only === 'strict' || args.only === 'pinned' || args.only === 'overlays') await composerOverlays(gated);
  if (!args.only || args.only === 'ai') {
    await startModel();
    for (const size of SIZES) await aiNotes(runtime, size);
    for (const size of SIZES.filter((s) => s.name === '375')) await halfOpenReconnect(runtime, size);
  }
  if (!args.only || args.only === 'admin') {
    for (const level of [50, 80, 100]) await adminCard(runtime, level);
  }
} catch (error) {
  check('the run finished', false, error.stack || String(error));
  // What the pages showed when it stopped.
  let n = 0;
  for (const context of contexts) for (const open of context.pages()) await open.screenshot({ path: join(SHOTS, `chat-failure-${(n += 1)}.png`) }).catch(() => {});
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  await gated?.stop();
  await plain?.stop();
  model.server?.closeAllConnections?.();
  model.server?.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\nchat-check-ui-verify: ${results.length - failed.length} of ${results.length} checks passed. Screenshots: ${SHOTS}`);
// Keep the screenshots, drop the build.
for (const dir of ['runtime', 'env', 'vite-cache']) rmSync(join(TMP, dir), { recursive: true, force: true });
if (typeof args.shots === 'string') rmSync(TMP, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
