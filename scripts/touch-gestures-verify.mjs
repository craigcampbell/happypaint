/* eslint-env node */
/* global document, window, localStorage, matchMedia */
// Two-finger gestures on a touch screen (spec bugfix steps 3 and 4), driven
// with real multi-touch through the Chrome DevTools protocol.
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/touch-gestures-verify.mjs [sections]
//
// sections (comma list, default all): pinch, keep, history, eraser, wire,
//   fill, text, locked, layerlock, pensession, pentool
//
// Step 3: a pinch whose first finger landed with the Brush must leave nothing:
// no pixels, no undo step (and the redo steps and the oldest undo entry the
// stroke's push displaced are back), no op on the wire, nothing in the stored
// history. A real stroke still reaches the room at once.
// Step 4: two fingers pinch, pan and twist whatever the first finger did:
// with Fill (which now fills on a one-finger tap's release) and Text, as a
// guest in a locked room, on a locked layer, in a pen session (the first
// finger is on hold), and with the pen path tool.
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file: no account service, no paid APIs), starts server.js on an
// OS-assigned port with a scratch DATA_DIR and every account/paid setting
// empty, and drives Google Chrome. A WebSocket client in the same room watches
// the wire; a late joiner reads the stored history. Nothing is written into the
// repository. Set BASE=http://127.0.0.1:PORT to drive a server you started
// yourself instead (for a before/after comparison). Keep TMPDIR short: Chrome
// aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const ONLY = (process.argv[2] || '').split(',').filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'touch-gest-'));

const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
async function until(test, label, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(60);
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

async function buildRuntime() {
  const runtime = join(TMP, 'rt');
  mkdirSync(runtime, { recursive: true });
  const envDir = join(TMP, 'env');
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), '');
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

async function startServer(runtime) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, AUTO_CLOSE: 'off',
      PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', AI_BUDDY_ENABLED: '',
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
    base,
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

const roomCode = (prefix) => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = prefix;
  while (code.length < 7) code += abc[Math.floor(Math.random() * abc.length)];
  return code;
};

// In-page helpers: refs found through the React fiber of the drawing canvas
// (read-only), the document's ink and the view.
const IN_PAGE = () => {
  const T = {};
  T.findRef = (pred) => {
    const el = document.querySelector('.overlay-canvas');
    if (!el) return null;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let fiber = el[key];
    while (fiber) {
      let hook = fiber.memoizedState;
      let n = 0;
      while (hook && n < 20000) {
        const ms = hook.memoizedState;
        try {
          if (ms && typeof ms === 'object' && 'current' in ms && pred(ms.current)) return ms;
        } catch { /* ignore */ }
        hook = hook.next;
        n += 1;
      }
      fiber = fiber.return;
    }
    return null;
  };
  T.view = () => {
    T._view = T._view || T.findRef((c) => c && typeof c === 'object' && 'scale' in c && 'tx' in c && 'ty' in c);
    const v = T._view.current;
    return { scale: v.scale, tx: v.tx, ty: v.ty, rot: v.rot || 0 };
  };
  T.layers = () => {
    T._layers = T._layers || T.findRef((c) => Array.isArray(c) && c.length > 0 && c[0] && c[0].canvas && 'visible' in c[0] && 'locked' in c[0]);
    return T._layers ? T._layers.current : [];
  };
  // Painted pixels in the document (every layer, downscaled 4x; a 24 px dab
  // still shows), independent of where the view is.
  T.docInk = () => {
    const c = document.createElement('canvas');
    c.width = 1000;
    c.height = 625;
    const ctx = c.getContext('2d');
    for (const layer of T.layers()) ctx.drawImage(layer.canvas, 0, 0, 1000, 625);
    const d = ctx.getImageData(0, 0, 1000, 625).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n += 1;
    return n;
  };
  // The outgoing stroke (strokeNetRef): only findable while one is open.
  T.net = () => {
    T._net = T._net || T.findRef((c) => c && typeof c === 'object' && 'sentSettings' in c && 'pending' in c);
    const net = T._net && T._net.current;
    return net ? { id: net.id, tentative: !!net.tentative, pending: net.pending.length, sent: net.sentSettings } : null;
  };
  T.onCanvas = (x, y, ring = 16) => {
    const c = document.querySelector('.overlay-canvas');
    if (document.elementFromPoint(x, y) !== c) return false;
    for (let k = 0; k < 8; k += 1) {
      const a = (k * Math.PI) / 4;
      if (document.elementFromPoint(x + ring * Math.cos(a), y + ring * Math.sin(a)) !== c) return false;
    }
    return true;
  };
  window.__T = T;
};

async function openStudio(browser, base, code, { width, height }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await context.addInitScript(() => { try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/join/${code}`, { waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas') && !document.querySelector('.join-curtain, .room-loading')), 'the studio', 30_000);
  await sleep(1500);
  for (let i = 0; i < 5; i += 1) {
    const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
    if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
  }
  await page.evaluate(IN_PAGE);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp, errors };
}

// Multi-touch over CDP. Points are client CSS px. Listing a point in touchEnd
// releases it.
function touchDriver(cdp) {
  const pts = new Map();
  const tp = (p) => ({ x: p.x, y: p.y, id: p.id, radiusX: 3, radiusY: 3, force: 0.5 });
  const list = () => [...pts.values()].map(tp);
  const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  return {
    async down(id, x, y) { pts.set(id, { id, x, y }); await send('touchStart', list()); },
    async downTogether(points) { for (const [id, x, y] of points) pts.set(id, { id, x, y }); await send('touchStart', list()); },
    async move(...updates) { for (const [id, x, y] of updates) pts.set(id, { id, x, y }); await send('touchMove', list()); },
    async up(id) { const p = pts.get(id); pts.delete(id); await send('touchEnd', p ? [tp(p)] : []); },
    async upAll() { pts.clear(); await send('touchEnd', []); },
  };
}

const undoEnabled = (page) => page.evaluate(() => {
  const tier = document.querySelector('.studio-shell')?.dataset.layout;
  const button = document.querySelector(tier === 'desktop' ? '.undo-fab' : '.mobile-quickbar .qb-undo');
  return button ? !button.disabled : null;
});
const docInk = (page) => page.evaluate(() => window.__T.docInk());
const view = (page) => page.evaluate(() => window.__T.view());
const drawOps = (client) => client.messages.filter((m) => m.type === 'op' && m.op?.kind === 'draw');
const strokeIds = (ops) => new Set(ops.map((m) => (m.op || m).strokeId));

let server;
let browser;
try {
  const base = process.env.BASE || (server = await startServer(await buildRuntime())).base;
  const wsBase = base.replace(/^http/, 'ws');
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const code = roomCode('TG');
  const S = await openStudio(browser, base, code, { width: 390, height: 844 });
  const { page, cdp } = S;
  const t = touchDriver(cdp);
  const watcher = new SimClient(wsBase, { room: code, name: 'watcher' });
  await watcher.connect();
  await watcher.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: 'history' });
  const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  console.log(`# room ${code}, phone 390x844, coarse pointer ${coarse}, tier ${await page.evaluate(() => document.querySelector('.studio-shell')?.dataset.layout)}`);

  const A = { x: 150, y: 400 };
  const B = { x: 240, y: 400 };
  const onCanvas = await page.evaluate(([a, b]) => [window.__T.onCanvas(a.x, a.y), window.__T.onCanvas(b.x, b.y)], [A, B]);
  check('finger spots are on the drawing canvas', onCanvas.every(Boolean), JSON.stringify(onCanvas));

  // Two fingers `gap` ms apart (0 = one touchstart), lift. No first-finger
  // movement before the second lands. Pinches alternate: spread 90 -> 150 px,
  // then squeeze 150 -> 90 px about the same centre, so each pair puts the
  // view back where it was and later strokes still land on the page.
  let squeeze = false;
  const pinch = async (gap, a = A, b = B) => {
    const out = squeeze ? 30 : 0;
    const dir = squeeze ? -1 : 1;
    squeeze = !squeeze;
    const a0 = { x: a.x - out, y: a.y };
    const b0 = { x: b.x + out, y: b.y };
    if (gap === 0) await t.downTogether([[1, a0.x, a0.y], [2, b0.x, b0.y]]);
    else { await t.down(1, a0.x, a0.y); await sleep(gap); await t.down(2, b0.x, b0.y); }
    for (let i = 1; i <= 6; i += 1) {
      await t.move([1, a0.x - dir * 5 * i, a0.y], [2, b0.x + dir * 5 * i, b0.y]);
      await sleep(16);
    }
    await t.up(2); await sleep(20); await t.up(1);
    await sleep(500);
  };
  const stroke = async (from, dx, dy, { steps = 8, hold = 0 } = {}) => {
    await t.down(1, from.x, from.y);
    for (let i = 1; i <= steps; i += 1) { await t.move([1, from.x + (dx * i) / steps, from.y + (dy * i) / steps]); await sleep(12); }
    if (hold) await sleep(hold);
    await t.up(1);
    await sleep(400);
  };

  // ---- pinch: the first finger leaves nothing ------------------------------
  if (want('pinch')) {
    for (const gap of [0, 30, 120, 200]) {
      const ink0 = await docInk(page);
      const undo0 = await undoEnabled(page);
      const ops0 = drawOps(watcher).length;
      const v0 = await view(page);
      await pinch(gap);
      await sleep(300);
      const v1 = await view(page);
      const ink1 = await docInk(page);
      const newOps = drawOps(watcher).length - ops0;
      check(`pinch, 2nd finger ${gap} ms after the 1st: the view zoomed`, Math.abs(v1.scale / v0.scale - 1) > 0.05, `scale ${v0.scale.toFixed(4)} -> ${v1.scale.toFixed(4)}`);
      check(`pinch, ${gap} ms: no pixels left in the document`, ink1 === ink0, `ink ${ink0} -> ${ink1}`);
      check(`pinch, ${gap} ms: no undo step`, (await undoEnabled(page)) === undo0, `undo enabled ${undo0} -> ${await undoEnabled(page)}`);
      check(`pinch, ${gap} ms: nothing sent to the room`, newOps === 0, `${newOps} draw ops reached the watcher`);
    }
    // Three fingers at once, and two fingers that land, wait and lift.
    {
      const ink0 = await docInk(page);
      const ops0 = drawOps(watcher).length;
      await t.down(1, A.x, A.y); await sleep(60); await t.down(2, B.x, B.y); await sleep(220); await t.upAll(); await sleep(500);
      check('two fingers resting still then lifting: nothing painted or sent', (await docInk(page)) === ink0 && drawOps(watcher).length === ops0);
    }
  }

  // ---- keep: a real finger stroke still reaches the room ---------------------
  if (want('keep')) {
    // a tap is a dot, sent at lift
    {
      const ink0 = await docInk(page);
      const ops0 = drawOps(watcher).length;
      await t.down(1, A.x, A.y + 80); await sleep(40); await t.up(1);
      await until(() => drawOps(watcher).length > ops0, 'the tap to reach the room', 3000).catch(() => false);
      const sent = drawOps(watcher).slice(ops0);
      check('single tap paints a dot', (await docInk(page)) > ink0, `ink ${ink0} -> ${await docInk(page)}`);
      check('single tap reaches the room, ended', sent.length > 0 && sent.some((m) => m.op.end), `${sent.length} ops`);
      check('single tap is one undo step', await undoEnabled(page));
    }
    // a finger that moves like a stroke streams before the pinch window ends
    {
      const ops0 = drawOps(watcher).length;
      const startedAt = Date.now();
      await t.down(1, A.x, A.y + 140);
      const atDown = await page.evaluate(() => window.__T.net());
      await t.move([1, A.x + 24, A.y + 140]);
      const afterMove = await page.evaluate(() => window.__T.net());
      const elapsed = Date.now() - startedAt;
      for (let i = 1; i <= 6; i += 1) { await t.move([1, A.x + 24 + 10 * i, A.y + 140]); await sleep(12); }
      const gotLive = await until(() => drawOps(watcher).length > ops0, 'the moving stroke to stream', 2000).then(() => true).catch(() => false);
      check('a finger stroke is tentative at touch-down', atDown?.tentative === true, JSON.stringify(atDown));
      check(`moving 24 px makes it a stroke at once (${elapsed} ms after touch-down)`, afterMove?.tentative === false, JSON.stringify(afterMove));
      check('a moving stroke reaches the room while the finger is still down', gotLive);
      await t.up(1); await sleep(400);
    }
    // a finger held still is sent once the pinch window passes, before lift
    {
      const ops0 = drawOps(watcher).length;
      await t.down(1, B.x, B.y + 80);
      await sleep(80);
      const early = drawOps(watcher).length - ops0;
      await sleep(450);
      const late = drawOps(watcher).length - ops0;
      check('a still finger stays off the wire inside the pinch window', early === 0, `${early} ops after 80 ms`);
      check('a still finger is sent once the pinch window passed, before lift', late > 0, `${late} ops after 530 ms`);
      await t.up(1); await sleep(400);
    }
    // a stroke under way when a second finger lands is kept (and ended for peers)
    {
      const ink0 = await docInk(page);
      const ops0 = drawOps(watcher).length;
      await t.down(1, A.x, A.y + 200);
      for (let i = 1; i <= 6; i += 1) { await t.move([1, A.x + 10 * i, A.y + 200]); await sleep(12); }
      await sleep(350);
      await t.down(2, B.x + 40, B.y + 200); await sleep(60);
      await t.upAll(); await sleep(500);
      const sent = drawOps(watcher).slice(ops0);
      check('a stroke already under way is kept when a 2nd finger lands', (await docInk(page)) > ink0, `ink ${ink0} -> ${await docInk(page)}`);
      check('... and peers get its end marker', sent.some((m) => m.op.end), `${sent.length} ops`);
    }
  }

  // ---- history: the redo steps and the oldest undo entry survive a pinch ----
  if (want('history')) {
    // undo everything first
    for (let i = 0; i < 30 && (await undoEnabled(page)); i += 1) { await page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(250); }
    const blank = await docInk(page);
    await stroke({ x: A.x, y: A.y - 120 }, 80, 0);
    const one = await docInk(page);
    await page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(300);
    check('undo takes the stroke away', one > blank && (await docInk(page)) === blank, `ink ${one} -> ${await docInk(page)}`);
    await pinch(30);
    await page.keyboard.press('Control+y'); await sleep(400);
    check('redo after a pinch brings the stroke back (the pinch kept the redo step)', one > blank && (await docInk(page)) === one, `ink ${await docInk(page)} vs ${one}`);
    // Fill the undo history to its cap, pinch, then undo all of it.
    for (let i = 0; i < 30 && (await undoEnabled(page)); i += 1) { await page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(250); }
    const cap = coarse ? 8 : 18;
    for (let i = 0; i < cap; i += 1) await stroke({ x: 60 + (i % 4) * 70, y: 250 + Math.floor(i / 4) * 60 }, 40, 20, { steps: 4 });
    const full = await docInk(page);
    await pinch(30);
    let undos = 0;
    while (undos < 40 && (await undoEnabled(page))) { await page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(250); undos += 1; }
    check(`with ${cap} strokes (the undo cap) a pinch still leaves all ${cap} undoable`, full > blank && undos === cap && (await docInk(page)) === blank, `${undos} undos, ink ${full} -> ${await docInk(page)}`);
  }

  // ---- eraser: a pinch that starts on paint with the Eraser erases nothing ----
  if (want('eraser')) {
    await stroke({ x: A.x - 30, y: A.y }, 150, 0, { steps: 10 });
    const ink0 = await docInk(page);
    const undo0 = await undoEnabled(page);
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Eraser' }).tap(); await sleep(300);
    const ops0 = drawOps(watcher).length;
    await pinch(30, { x: A.x + 20, y: A.y }, { x: B.x + 20, y: B.y });
    check('eraser pinch over paint: nothing erased', (await docInk(page)) === ink0, `ink ${ink0} -> ${await docInk(page)}`);
    check('eraser pinch: undo state unchanged, nothing sent', (await undoEnabled(page)) === undo0 && drawOps(watcher).length === ops0);
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Paint' }).tap(); await sleep(300);
  }

  // ---- wire: a late joiner's stored history has exactly the kept strokes ----
  if (want('wire')) {
    await sleep(800);
    const late = new SimClient(wsBase, { room: code, name: 'late' });
    await late.connect();
    const history = await late.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: 'late history' });
    const stored = strokeIds((history.ops || []).filter((op) => op.kind === 'draw'));
    const seen = strokeIds(drawOps(watcher));
    const same = stored.size === seen.size && [...seen].every((id) => stored.has(id));
    check('stored history holds exactly the strokes the room saw live (no pinch strokes)', same, `stored ${stored.size}, live ${seen.size}`);
    await late.close();
  }

  // ---- tablet: the same pinch on the tablet layout --------------------------
  if (want('pinch')) {
    const tab = await openStudio(browser, base, roomCode('TT'), { width: 1180, height: 820 });
    const tt = touchDriver(tab.cdp);
    const a = { x: 420, y: 420 };
    const b = { x: 520, y: 420 };
    const ink0 = await tab.page.evaluate(() => window.__T.docInk());
    await tt.down(1, a.x, a.y); await sleep(40); await tt.down(2, b.x, b.y);
    for (let i = 1; i <= 6; i += 1) { await tt.move([1, a.x - 5 * i, a.y], [2, b.x + 5 * i, b.y]); await sleep(16); }
    await tt.upAll(); await sleep(500);
    check(`tablet (${await tab.page.evaluate(() => document.querySelector('.studio-shell')?.dataset.layout)}) pinch leaves nothing`, (await tab.page.evaluate(() => window.__T.docInk())) === ink0 && (await undoEnabled(tab.page)) === false);
    check('tablet: no page errors', tab.errors.length === 0, tab.errors.join(' | '));
    await tab.context.close();
  }

  check('phone: no page errors', S.errors.length === 0, S.errors.join(' | '));
  await watcher.close();

  // ======== Step 4: two fingers pinch whatever the first finger did ========
  // Each case in a fresh room on the phone layout.
  const fresh = async (prefix, setup) => {
    const roomId = roomCode(prefix);
    const clients = [];
    if (setup) await setup(roomId, clients);
    const studio = await openStudio(browser, base, roomId, { width: 390, height: 844 });
    return { ...studio, t: touchDriver(studio.cdp), roomId, clients };
  };
  const selectTool = async (pg, name) => {
    await pg.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
    const chip = pg.locator('.tool-section .brush-chip', { hasText: name }).first();
    await chip.scrollIntoViewIfNeeded(); await sleep(150);
    await chip.tap(); await sleep(200);
    await pg.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
    return pg.evaluate(() => {
      const T = window.__T;
      T._settings = T._settings || T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c);
      return T._settings?.current?.tool;
    });
  };
  // Pinch out, pan, twist with two fingers; report what moved.
  const navigate = async (st) => {
    const v0 = await view(st.page);
    await st.t.down(1, A.x, A.y); await sleep(40); await st.t.down(2, B.x, B.y);
    for (let i = 1; i <= 6; i += 1) { await st.t.move([1, A.x - 5 * i, A.y], [2, B.x + 5 * i, B.y]); await sleep(16); }
    await st.t.upAll(); await sleep(300);
    const v1 = await view(st.page);
    await st.t.down(1, A.x, A.y); await sleep(40); await st.t.down(2, B.x, B.y);
    for (let i = 1; i <= 6; i += 1) { await st.t.move([1, A.x + 6 * i, A.y - 4 * i], [2, B.x + 6 * i, B.y - 4 * i]); await sleep(16); }
    await st.t.upAll(); await sleep(300);
    const v2 = await view(st.page);
    const c = { x: (A.x + B.x) / 2, y: A.y };
    await st.t.down(1, c.x - 60, c.y); await sleep(40); await st.t.down(2, c.x + 60, c.y);
    for (let i = 1; i <= 8; i += 1) {
      const ang = (25 * Math.PI / 180) * (i / 8);
      await st.t.move([1, c.x - 60 * Math.cos(ang), c.y - 60 * Math.sin(ang)], [2, c.x + 60 * Math.cos(ang), c.y + 60 * Math.sin(ang)]);
      await sleep(16);
    }
    await st.t.upAll(); await sleep(300);
    const v3 = await view(st.page);
    return {
      zoomed: Math.abs(v1.scale / v0.scale - 1) > 0.05,
      panned: Math.hypot(v2.tx - v1.tx, v2.ty - v1.ty) > 10,
      twisted: Math.abs(v3.rot - v2.rot) > 0.2,
      detail: `scale ${v0.scale.toFixed(3)}->${v1.scale.toFixed(3)}, pan ${Math.round(v2.tx - v1.tx)},${Math.round(v2.ty - v1.ty)}, rot ${(v2.rot * 57.3).toFixed(1)}->${(v3.rot * 57.3).toFixed(1)} deg`,
    };
  };
  const navOk = (n) => n.zoomed && n.panned && n.twisted;

  if (want('fill')) {
    const st = await fresh('TF');
    const tool = await selectTool(st.page, 'Fill');
    check('fill: the Fill tool is selected', tool === 'fill', tool);
    const n = await navigate(st);
    check('fill: two fingers pinch, pan and twist', navOk(n), n.detail);
    check('fill: ... and fill nothing', (await docInk(st.page)) === 0 && (await undoEnabled(st.page)) === false, `ink ${await docInk(st.page)}`);
    // a single tap fills on release, not on touch-down
    await st.t.down(1, A.x, A.y); await sleep(250);
    const whileDown = await docInk(st.page);
    await st.t.up(1); await sleep(500);
    const afterLift = await docInk(st.page);
    check('fill: nothing fills while the finger is still down', whileDown === 0, `ink ${whileDown}`);
    check('fill: a single-finger tap fills on release', afterLift > 1000 && (await undoEnabled(st.page)), `ink ${afterLift}`);
    // a two-finger pinch on a filled page still fills nothing more (undo count unchanged)
    await st.page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(300);
    const n2 = await navigate(st);
    check('fill: after an undo, more pinches fill nothing', navOk(n2) && (await docInk(st.page)) === 0 && (await undoEnabled(st.page)) === false, n2.detail);
    check('fill: no page errors', st.errors.length === 0, st.errors.join(' | '));
    await st.context.close();
  }

  if (want('text')) {
    const st = await fresh('TX');
    const dialogs = [];
    st.page.on('dialog', (dialog) => { dialogs.push(dialog.type()); dialog.dismiss().catch(() => {}); });
    const tool = await selectTool(st.page, 'Text');
    check('text: the Text tool is selected', tool === 'text', tool);
    const n = await navigate(st);
    check('text: two fingers pinch, pan and twist, with no text prompt', navOk(n) && dialogs.length === 0, `${n.detail}; prompts ${dialogs.length}`);
    await st.t.down(1, A.x, A.y); await sleep(200);
    const whileDown = dialogs.length;
    await st.t.up(1); await sleep(500);
    check('text: a single tap asks for the text on release', whileDown === 0 && dialogs.length === 1, `prompts while down ${whileDown}, after lift ${dialogs.length}`);
    await st.context.close();
  }

  if (want('locked')) {
    const st = await fresh('TL', async (roomId, clients) => {
      const host = new SimClient(wsBase, { room: roomId, name: 'host' });
      clients.push(host);
      const hello = await host.connect();
      await host.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: 'host history' });
      if (!hello.isHost) throw new Error('the first client is not the host');
      host.send({ type: 'lock' });
      await sleep(300);
    });
    const ink0 = await docInk(st.page);
    await st.t.down(1, A.x, A.y); await st.t.move([1, A.x + 40, A.y]); await st.t.up(1); await sleep(300);
    check('locked room: a guest finger paints nothing', (await docInk(st.page)) === ink0);
    const n = await navigate(st);
    check('locked room: the guest can still pinch, pan and twist', navOk(n), n.detail);
    // Fill and Text are refused like the brush (fix round 1, D4): nothing on
    // this screen, no undo step, nothing on the wire, and the lock is named.
    const host = st.clients[0];
    const opsBefore = host.all('op').length;
    check('locked room: the guest picks Fill', (await selectTool(st.page, 'Fill')) === 'fill');
    await st.t.down(1, A.x, A.y); await sleep(60); await st.t.up(1); await sleep(500);
    const fillStatus = await st.page.evaluate(() => document.body.innerText.includes('A host locked the canvas'));
    check('locked room: a guest\'s Fill tap fills nothing and adds no undo step', (await docInk(st.page)) === ink0 && (await undoEnabled(st.page)) === false, `ink ${await docInk(st.page)}`);
    check('locked room: ... and says the canvas is locked', fillStatus);
    const prompts = [];
    st.page.on('dialog', (dialog) => { prompts.push(dialog.type()); dialog.accept('hello').catch(() => {}); });
    check('locked room: the guest picks Text', (await selectTool(st.page, 'Text')) === 'text');
    await st.t.down(1, A.x, A.y); await sleep(60); await st.t.up(1); await sleep(500);
    check('locked room: a guest\'s Text tap asks nothing and places nothing', prompts.length === 0 && (await docInk(st.page)) === ink0 && (await undoEnabled(st.page)) === false, `prompts ${prompts.length}, ink ${await docInk(st.page)}`);
    await sleep(300);
    check('locked room: nothing reached the room', host.all('op').length === opsBefore, `${host.all('op').length - opsBefore} ops`);
    await Promise.all(st.clients.map((c) => c.close().catch(() => {})));
    await st.context.close();
  }

  if (want('layerlock')) {
    const st = await fresh('TY', async (roomId, clients) => {
      const host = new SimClient(wsBase, { room: roomId, name: 'host' });
      clients.push(host);
      await host.connect();
      const history = await host.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: 'host history' });
      const frame = history.frames?.[0];
      const layerId = frame?.layers?.[0]?.id;
      if (!layerId) throw new Error('no shared layer to lock');
      host.send({ type: 'layer_patch', frameId: frame.id, layerId, patch: { locked: true } });
      await host.waitFor((m) => m.type === 'layer_patch', { timeoutMs: 3000, label: 'the layer lock' });
    });
    const locked = await st.page.evaluate(() => window.__T.layers().map((l) => l.locked));
    const n = await navigate(st);
    check('locked layer: two fingers pinch, pan and twist', navOk(n), `${n.detail}; layers locked ${JSON.stringify(locked)}`);
    await st.t.down(1, A.x, A.y); await sleep(60); await st.t.up(1); await sleep(400);
    const toast = await st.page.locator('.save-toast').innerText().catch(() => '');
    check('locked layer: a single tap still says the layer is locked', /locked/i.test(toast) && (await docInk(st.page)) === 0, toast);
    await Promise.all(st.clients.map((c) => c.close().catch(() => {})));
    await st.context.close();
  }

  if (want('pensession')) {
    // A pen was used a few seconds ago: a lone finger is held briefly (palm
    // rejection). Two fingers must still pinch.
    const st = await fresh('TP');
    await st.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 200, y: 300, pointerType: 'pen', button: 'none' });
    await sleep(1800); // past the pen-priority window, inside the pen session
    const v0 = await view(st.page);
    await st.t.down(1, A.x, A.y); await sleep(40); await st.t.down(2, B.x, B.y);
    for (let i = 1; i <= 6; i += 1) { await st.t.move([1, A.x - 5 * i, A.y], [2, B.x + 5 * i, B.y]); await sleep(16); }
    await st.t.upAll(); await sleep(400);
    const v1 = await view(st.page);
    check('pen session: two fingers pinch (the held first finger is not dropped)', Math.abs(v1.scale / v0.scale - 1) > 0.05 && (await docInk(st.page)) === 0, `scale ${v0.scale.toFixed(3)} -> ${v1.scale.toFixed(3)}, ink ${await docInk(st.page)}`);
    await st.context.close();
  }

  if (want('pentool')) {
    // Regression guard (already fixed in ae114a7): the pen path tool.
    const st = await fresh('TN');
    await st.page.keyboard.press('p'); await sleep(300);
    const nodes = () => st.page.evaluate(() => {
      const T = window.__T;
      T._pen = T._pen || T.findRef((c) => c && typeof c === 'object' && Array.isArray(c.nodes) && 'dirty' in c);
      return T._pen?.current?.nodes.length ?? null;
    });
    await st.t.down(1, A.x, A.y - 100); await sleep(40); await st.t.up(1); await sleep(200);
    const n0 = await nodes();
    const n = await navigate(st);
    check('pen path tool: two fingers pinch, pan and twist and add no points', navOk(n) && (await nodes()) === n0, `${n.detail}; points ${n0} -> ${await nodes()}`);
    await st.context.close();
  }
} catch (error) {
  check('script ran to the end', false, error?.stack || String(error));
} finally {
  await browser?.close().catch(() => {});
  await server?.stop().catch(() => {});
  rmSync(TMP, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
