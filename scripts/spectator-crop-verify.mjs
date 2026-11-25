/* eslint-env node */
/* global document, window, localStorage, CanvasRenderingContext2D, performance, mountLive */
// The read-only live view (LiveRoomCanvas: /live/CODE, /watch, the homepage
// previews, the moderator glass room) follows the art (bugfix spec step 9),
// measured in Chrome with a real studio painting:
//   grow      a spectator framed on a first stroke sees a second stroke drawn
//             in the far corner: the crop grows to take in both with an eased
//             move (many frames, every frame holding the last), never shrinks,
//             and stays put for art inside it; a reload frames the same art
//   kaleido   Kaleido Jam (four-way symmetry): a watcher who was already there
//             and one who opens later both see the four copies the room holds
//   snapshot  snapshot mode (the Inktober page's periodic preview), mounted
//             from src with a short interval: the crop grows at the flush that
//             brings the new art, not before
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/spectator-crop-verify.mjs [grow,kaleido,snapshot]
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file), starts server.js on an OS-assigned port with a scratch
// DATA_DIR and every account/paid setting empty, and drives Google Chrome.
// Nothing is written into the repository. BASE=http://127.0.0.1:PORT drives a
// server you started yourself instead (the snapshot section still bundles
// LiveRoomCanvas from this checkout). Keep TMPDIR short (Chrome's socket path).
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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const ONLY = (process.argv[2] || '').split(',').filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'spec-'));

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
    await sleep(80);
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
// LiveRoomCanvas from src as a page script: window.mountLive(code, intervalMs).
async function buildLiveHarness() {
  const dir = join(TMP, 'harness');
  mkdirSync(dir, { recursive: true });
  const envDir = join(TMP, 'env-h');
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), '');
  const entry = join(dir, 'entry.jsx');
  // The entry lives outside the checkout: name React by its real path (the
  // same files LiveRoomCanvas's own "react" import resolves to).
  const modules = realpathSync(join(ROOT, 'node_modules'));
  writeFileSync(entry, `
import { createElement } from ${JSON.stringify(join(modules, 'react/index.js'))};
import { createRoot } from ${JSON.stringify(join(modules, 'react-dom/client.js'))};
import LiveRoomCanvas from ${JSON.stringify(join(ROOT, 'src/components/LiveRoomCanvas.jsx'))};
window.mountLive = (roomCode, snapshotIntervalMs) => {
  const style = document.createElement('style');
  style.textContent = '.live-room-canvas{display:block;width:800px;height:500px}';
  document.head.appendChild(style);
  const host = document.createElement('div');
  document.body.appendChild(host);
  createRoot(host).render(createElement(LiveRoomCanvas, { roomCode, snapshotIntervalMs }));
};
`);
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, logLevel: 'error', cacheDir: join(TMP, 'vite-cache-h'), publicDir: false, envDir,
    plugins: [react()],
    define: { 'process.env.NODE_ENV': '"production"', __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    build: { outDir: join(dir, 'out'), emptyOutDir: true, minify: false, lib: { entry, formats: ['iife'], name: 'LiveHarness', fileName: () => 'live.js' } },
  });
  return join(dir, 'out', 'live.js');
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

// ---- the painter: a real studio, strokes placed in document px ----
const PAINTER_PAGE = () => {
  const T = {};
  T.findRef = (pred) => {
    const el = document.querySelector('.overlay-canvas');
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let fiber = el[key];
    while (fiber) {
      let hook = fiber.memoizedState;
      let n = 0;
      while (hook && n < 20000) {
        const ms = hook.memoizedState;
        try { if (ms && typeof ms === 'object' && 'current' in ms && pred(ms.current)) return ms; } catch { /* ignore */ }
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
  // Document px -> client px.
  T.toClient = (x, y) => {
    const v = T.view();
    const c = Math.cos(v.rot); const s = Math.sin(v.rot);
    const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
    return { x: v.scale * (c * x - s * y) + v.tx + r.left, y: v.scale * (s * x + c * y) + v.ty + r.top, box: [r.left, r.top, r.right, r.bottom] };
  };
  window.__T = T;
};
async function openPainter(browser, base, code) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => { try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/join/${code}`, { waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio', 30_000);
  await sleep(1500);
  for (let i = 0; i < 5; i += 1) {
    const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
    if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
  }
  await page.evaluate(PAINTER_PAGE);
  // Zoom out until the whole page is on screen.
  for (let i = 0; i < 8; i += 1) {
    const fits = await page.evaluate(() => {
      const a = window.__T.toClient(0, 0); const b = window.__T.toClient(4000, 2500);
      return a.x >= a.box[0] && a.y >= a.box[1] && b.x <= a.box[2] && b.y <= a.box[3];
    });
    if (fits) break;
    await page.locator('.zoom-controls button[aria-label="Zoom out"]').first().click();
    await sleep(250);
  }
  await page.mouse.move(5, 5);
  return { context, page, errors };
}
// A brush stroke through document points.
async function stroke(page, pts) {
  const at = await page.evaluate((list) => list.map(([x, y]) => window.__T.toClient(x, y)), pts);
  await page.mouse.move(at[0].x, at[0].y);
  await page.mouse.down();
  for (let i = 1; i < at.length; i += 1) await page.mouse.move(at[i].x, at[i].y, { steps: 6 });
  await page.mouse.up();
}

// ---- the watcher: records every crop LiveRoomCanvas blits, measures ink ----
const RECORD_CROPS = () => {
  window.__crops = [];
  const orig = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function patched(...args) {
    try {
      if (args.length === 9 && args[0] && args[0].width === 4000 && this.canvas?.classList?.contains('live-room-canvas')) {
        window.__crops.push({ t: performance.now(), x: args[1], y: args[2], w: args[3], h: args[4] });
      }
    } catch { /* never break drawing */ }
    return orig.apply(this, args);
  };
};
const ink = (page) => page.evaluate(() => {
  const c = document.querySelector('.live-room-canvas');
  if (!c) return null;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const cols = new Uint8Array(c.width); const rows = new Uint8Array(c.height);
  let n = 0;
  for (let y = 0; y < c.height; y += 1) {
    for (let x = 0; x < c.width; x += 1) {
      const i = (y * c.width + x) * 4;
      if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) { n += 1; cols[x] = 1; rows[y] = 1; }
    }
  }
  const runs = (a) => { let r = 0; for (let i = 0; i < a.length; i += 1) if (a[i] && !a[i - 1]) r += 1; return r; };
  return { n, blobsX: runs(cols), blobsY: runs(rows), size: [c.width, c.height] };
});
const lastCrop = (page) => page.evaluate(() => window.__crops[window.__crops.length - 1] || null);
const cropsSince = (page, t) => page.evaluate((since) => window.__crops.filter((c) => c.t >= since), t);
const now = (page) => page.evaluate(() => performance.now());
async function openWatcher(browser, url, viewport = { width: 1100, height: 900 }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(RECORD_CROPS);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await until(() => page.evaluate(() => !!document.querySelector('.live-room-canvas') && window.__crops.length > 0), 'the live view', 30_000);
  return { context, page, errors };
}
const holds = (crop, [x0, y0, x1, y1]) => !!crop && crop.x <= x0 && crop.y <= y0 && crop.x + crop.w >= x1 && crop.y + crop.h >= y1;
const contains = (a, b, eps = 0.5) => a.x <= b.x + eps && a.y <= b.y + eps && a.x + a.w >= b.x + b.w - eps && a.y + a.h >= b.y + b.h - eps;
const sameCrop = (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
const fmt = (c) => (c ? `${Math.round(c.x)},${Math.round(c.y)} ${Math.round(c.w)}x${Math.round(c.h)}` : 'none');
// Distinct crops in order (a still frame blits the same crop many times).
const distinct = (list) => list.filter((c, i) => i === 0 || !sameCrop(c, list[i - 1]));

const STROKE1 = [[480, 450], [680, 480], [880, 500]];
const BOX1 = [470, 440, 890, 510];
const STROKE2 = [[3120, 2000], [3360, 2060], [3600, 2100]];
const BOX2 = [3110, 1990, 3610, 2110];

let server;
let browser;
try {
  const base = process.env.BASE || (server = await startServer(await buildRuntime())).base;
  browser = await chromium.launch({ executablePath: CHROME, headless: true });

  if (want('grow') || want('snapshot')) {
    // Spectators may watch listed public rooms only: make one (anonymously,
    // as a self-hosted instance without accounts allows).
    const made = await (await fetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audience: 'kid_safe', title: 'Crop test' }) })).json();
    const code = made.code;
    check('grow: a public room to watch', /^[A-Z0-9]+$/.test(code || ''), JSON.stringify(made).slice(0, 80));
    const painter = await openPainter(browser, base, code);
    await stroke(painter.page, STROKE1);
    await sleep(800);

    let watcher = null;
    if (want('grow')) {
      watcher = await openWatcher(browser, `${base}/live/${code}`);
      await sleep(1200);
      const c1 = await lastCrop(watcher.page);
      const i1 = await ink(watcher.page);
      check('grow: the first view is framed on stroke 1', holds(c1, BOX1) && c1.w < 1600, `crop ${fmt(c1)}; ${i1.n} ink px`);

      const t0 = await now(watcher.page);
      await stroke(painter.page, STROKE2);
      await sleep(1800);
      const after = await cropsSince(watcher.page, t0);
      const c2 = await lastCrop(watcher.page);
      const i2 = await ink(watcher.page);
      check('grow: the crop grows to take in stroke 2 drawn in the far corner', holds(c2, BOX1) && holds(c2, BOX2), `crop ${fmt(c1)} -> ${fmt(c2)}`);
      // (Less ink after the zoom-out is expected: the same art, drawn smaller.)
      check('grow: the watcher shows both strokes (two blobs each way)', i2.blobsX >= 2 && i2.blobsY >= 2, `blobs ${i1.blobsX}x${i1.blobsY} -> ${i2.blobsX}x${i2.blobsY}; ink ${i1.n} -> ${i2.n}`);
      const steps = distinct(after);
      const moving = steps.filter((c) => !sameCrop(c, c1) && !sameCrop(c, c2));
      const span = moving.length > 1 ? moving[moving.length - 1].t - moving[0].t : 0;
      check('grow: the move is eased over many frames, not a jump', moving.length >= 6 && span >= 250, `${moving.length} in-between crops over ${Math.round(span)} ms`);
      const grows = steps.every((c, i) => i === 0 || contains(c, steps[i - 1]));
      check('grow: every frame of the move holds the one before (it never shrinks)', grows, `${steps.length} distinct crops`);

      // Art inside the crop: no move at all.
      const t1 = await now(watcher.page);
      await stroke(painter.page, [[1500, 1200], [1700, 1250]]);
      await sleep(1200);
      const still = distinct(await cropsSince(watcher.page, t1));
      check('grow: art drawn inside the crop leaves the view still', still.length >= 1 && still.every((c) => sameCrop(c, c2)), `${still.length} distinct crops: ${still.map(fmt).join(' | ')}`);

      // A fresh watcher frames the same art.
      await watcher.page.reload({ waitUntil: 'domcontentloaded' });
      await until(() => watcher.page.evaluate(() => !!document.querySelector('.live-room-canvas') && window.__crops.length > 0), 'the reloaded view');
      await sleep(1200);
      const c3 = await lastCrop(watcher.page);
      const i3 = await ink(watcher.page);
      check('grow: after a reload the view frames both strokes too', holds(c3, BOX1) && holds(c3, BOX2) && i3.blobsX >= 2, `crop ${fmt(c3)}, blobs ${i3.blobsX}x${i3.blobsY}`);
      check('grow: no page errors (watcher)', watcher.errors.length === 0, watcher.errors.join(' | '));
    }

    if (want('snapshot')) {
      const script = await buildLiveHarness();
      const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
      await context.addInitScript(RECORD_CROPS);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${base}/healthz`);
      await page.addScriptTag({ path: script });
      const INTERVAL = 2000;
      await page.evaluate(([c, ms]) => mountLive(c, ms), [code, INTERVAL]);
      await until(() => page.evaluate(() => window.__crops.length > 0), 'the snapshot view');
      await sleep(1500);
      const s1 = await lastCrop(page);
      const known = want('grow') ? [BOX1, BOX2] : [BOX1];
      check('snapshot: the first view frames the history', known.every((b) => holds(s1, b)), `crop ${fmt(s1)}`);
      // Along the top edge: outside the crop whichever sections ran before.
      const BOX4 = [1790, 50, 2210, 100];
      const t0 = await now(page);
      await stroke(painter.page, [[1800, 60], [2000, 80], [2200, 90]]);
      await sleep(INTERVAL + 1500);
      const list = distinct(await cropsSince(page, t0));
      const s2 = await lastCrop(page);
      check('snapshot: the crop grows to take in the new art at a flush', holds(s2, BOX4) && known.every((b) => holds(s2, b)), `crop ${fmt(s1)} -> ${fmt(s2)}`);
      // The move starts with the flush that brings the art: the first changed
      // crop comes after the flush blit with the old crop (the snapshot copy).
      const firstMove = list.findIndex((c) => !sameCrop(c, s1));
      check('snapshot: the crop does not move ahead of the snapshot pixels', firstMove > 0 && list.slice(firstMove).every((c, i, a) => i === 0 || contains(c, a[i - 1])), `${list.length} distinct crops, first move at #${firstMove}`);
      check('snapshot: no page errors', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    check('grow: no page errors (painter)', painter.errors.length === 0, painter.errors.join(' | '));
    await painter.context.close();
    await watcher?.context.close();
  }

  if (want('kaleido')) {
    const early = await openWatcher(browser, `${base}/live/KALEIDO`);
    await sleep(800);
    const painter = await openPainter(browser, base, 'KALEIDO');
    const sym = await painter.page.evaluate(() => document.querySelector('.symmetry-panel')?.textContent || '');
    await stroke(painter.page, [[500, 400], [700, 430], [900, 450]]);
    await sleep(1800);
    const e = await ink(early.page);
    const ec = await lastCrop(early.page);
    const COPIES = [[490, 390, 910, 460], [3090, 390, 3510, 460], [490, 2040, 910, 2110], [3090, 2040, 3510, 2110]];
    check('kaleido: the room paints four-way copies', /four/i.test(sym), sym.trim().slice(0, 40));
    check('kaleido: a watcher already there sees the four copies live', e.blobsX >= 2 && e.blobsY >= 2 && COPIES.every((b) => holds(ec, b)), `blobs ${e.blobsX}x${e.blobsY}, crop ${fmt(ec)}`);
    const late = await openWatcher(browser, `${base}/live/KALEIDO`);
    await sleep(1500);
    const l = await ink(late.page);
    const lc = await lastCrop(late.page);
    check('kaleido: a watcher who opens later sees the four copies', l.blobsX >= 2 && l.blobsY >= 2 && COPIES.every((b) => holds(lc, b)), `blobs ${l.blobsX}x${l.blobsY}, crop ${fmt(lc)}`);
    check('kaleido: no page errors', [...early.errors, ...late.errors, ...painter.errors].length === 0, [...early.errors, ...late.errors, ...painter.errors].join(' | '));
    await early.context.close();
    await late.context.close();
    await painter.context.close();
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
