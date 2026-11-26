/* eslint-env node */
/* global document, window, localStorage */
// Fill is shared with the room (spec bugfix step 7), checked in real browsers.
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/fill-share-verify.mjs [sections]
//
// sections (comma list, default all): share, replay, checkpoint, oldbundle, vanish, round2, spray
//
// share: a painter on a desktop studio fills inside an outline that a third
//   party drew; a friend on a phone, a late joiner and the painter after a
//   reload all hold byte-identical layer pixels; the friend's touch fill (on a
//   one-finger tap's release) reaches everyone the same way; the ops on the
//   wire are the canonical fill op.
// vanish (fix round 1, D1/D3): a fill never floods the page when the outline
//   it was poured into goes. Painter A draws a Rectangle, friend B fills inside
//   it; A's local Undo leaves A with at most the fill's box, not the page; B
//   recolours the same pixels (the op says chain) and a late joiner, who
//   replays the run as one fill, matches B; a fill with no outline at all
//   (sent by a socket) fills only its box everywhere; a host hiding the
//   Rectangle takes its fill with it on every screen (not a page of colour),
//   and Restore brings back B's exact pixels.
// round2 (fix round 2, D3/D4/D6): the room already holds its big fills. A
//   desktop painter makes a background fill (refused) and a fill inside a
//   square (accepted) within one round trip: the painter takes back exactly
//   the refused fill and matches a phone friend and a late joiner. Then a
//   socket sends a run of recolours of that square at once: the phone friend
//   (which floods the run once) matches the painter and a late joiner.
// spray (fill fix round 4, L1): a desktop painter sprays rings and a line with
//   the mouse, a phone friend sprays with a finger, and the painter fills
//   inside the dense ring: the friend, the painter, a late joiner and the
//   painter after a reload hold byte-identical layer pixels after each step
//   (the painter's own Spray walks the wire points with the wire's dice).
// oldbundle: a studio built from 06b3cfe (before the fill op existed) joins a
//   room whose history holds fills and receives a live one: no page error, and
//   it keeps painting what it knows.
// replay: the offline interpreter (src/utils/opReplay.js: spectators, the
//   moderator view, film export, cold frames, trusted checkpoints, the undo
//   re-apply) replays the stored history to the same pixels as the studio.
//   Also prints how long one fill takes, the basis of FILL_REPLAY_POINT_WEIGHT.
// checkpoint: the trusted-checkpoint renderer child (server/checkpointRenderer.mjs,
//   run the way server/checkpointWorker.js runs it, in headless Chrome) renders
//   that history to the same RGBA bytes: it can load fill.js from its pinned
//   module list and floods the same pixels.
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file), starts server.js on an OS-assigned port with a scratch
// DATA_DIR and every account/paid setting empty, and drives Google Chrome.
// Nothing is written into the repository. OLD_DIST=<folder> names a dist/
// built from 06b3cfe for the oldbundle section (it is skipped, and says so,
// without one). Keep TMPDIR short: Chrome aborts with "Socket path too long"
// under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build, createServer as createViteServer } from 'vite';

import { FILL_BIG_PAGES_PER_FRAME, FILL_REPLAY_POINT_WEIGHT } from '../src/utils/fill.js';
import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const ONLY = (process.argv[2] || '').split(',').filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'fill-share-'));
const OLD_DIST = process.env.OLD_DIST ? resolve(process.env.OLD_DIST) : null;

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
async function settle(test, timeoutMs = 15_000) {
  try { return await until(test, 'settle', timeoutMs); } catch { return false; }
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

// server.js beside a dist folder: this work copy's build, or an old one.
function runtimeDir(name) {
  const runtime = join(TMP, name);
  mkdirSync(runtime, { recursive: true });
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  return runtime;
}
// Built once and shared by every section that runs (a second build into the
// same folder would trip over the links runtimeDir made the first time).
let runtimeBuild = null;
function buildRuntime() {
  if (!runtimeBuild) runtimeBuild = buildRuntimeOnce();
  return runtimeBuild;
}
async function buildRuntimeOnce() {
  const runtime = runtimeDir('rt');
  const envDir = join(TMP, 'env');
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), '');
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
    wsBase: `ws://127.0.0.1:${port}`,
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

// One hash of a canvas's RGBA bytes (FNV-1a, 32 bit), the same in every page.
const HASH_SOURCE = `(canvas) => {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let h = 0x811c9dc5;
  let ink = 0;
  for (let i = 0; i < d.length; i += 1) {
    h ^= d[i];
    h = Math.imul(h, 0x01000193) >>> 0;
    if ((i & 3) === 3 && d[i] > 8) ink += 1;
  }
  return { hash: h.toString(16), ink };
}`;

// In-page helpers: refs found through the React fiber of the drawing canvas
// (read-only), the layer pixels and the view.
const IN_PAGE = (hashSource) => {
  const T = {};
  // eslint-disable-next-line no-new-func
  T.hashCanvas = new Function(`return ${hashSource}`)();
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
  T.layerHash = () => {
    const layer = T.layers()[0];
    return layer ? T.hashCanvas(layer.canvas) : null;
  };
  T.settings = () => {
    T._settings = T._settings || T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c);
    return T._settings ? T._settings.current : null;
  };
  // A document point as client CSS px (screen = scale * R(rot) * world + t).
  T.toClient = (wx, wy) => {
    const v = T.view();
    const c = Math.cos(v.rot);
    const s = Math.sin(v.rot);
    const r = document.querySelector('.display-canvas').getBoundingClientRect();
    return { x: r.left + v.scale * (c * wx - s * wy) + v.tx, y: r.top + v.scale * (s * wx + c * wy) + v.ty };
  };
  T.onCanvas = (x, y) => document.elementFromPoint(x, y) === document.querySelector('.overlay-canvas');
  // A spot on the visible canvas whose document point is on the page and
  // outside the box [x0, x1] x [y0, y1] by `margin`: { client, world }.
  T.spotOutside = (x0, y0, x1, y1, margin) => {
    const v = T.view();
    const r = document.querySelector('.display-canvas').getBoundingClientRect();
    const c = Math.cos(v.rot);
    const s = Math.sin(v.rot);
    for (let fy = 0.15; fy <= 0.85; fy += 0.05) {
      for (let fx = 0.05; fx <= 0.95; fx += 0.05) {
        const cx = r.left + r.width * fx;
        const cy = r.top + r.height * fy;
        if (!T.onCanvas(cx, cy)) continue;
        const dx = (cx - r.left - v.tx) / v.scale;
        const dy = (cy - r.top - v.ty) / v.scale;
        const wx = c * dx + s * dy;
        const wy = -s * dx + c * dy;
        if (wx < 20 || wy < 20 || wx > 3980 || wy > 2480) continue;
        if (wx > x0 - margin && wx < x1 + margin && wy > y0 - margin && wy < y1 + margin) continue;
        return { client: { x: cx, y: cy }, world: { x: wx, y: wy } };
      }
    }
    return null;
  };
  window.__T = T;
};

async function openStudio(browser, base, code, { width, height, touch = false }) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: touch ? 2 : 1, isMobile: touch, hasTouch: touch,
  });
  await context.addInitScript(() => { try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const ready = async () => {
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas') && !document.querySelector('.join-curtain, .room-loading')), 'the studio', 30_000);
    await sleep(1500);
    for (let i = 0; i < 5; i += 1) {
      const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
      if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
    }
    await page.evaluate(IN_PAGE, HASH_SOURCE);
  };
  await page.goto(`${base}/join/${code}`, { waitUntil: 'networkidle' });
  await ready();
  const cdp = touch ? await context.newCDPSession(page) : null;
  return { context, page, cdp, errors, ready };
}

const layerHash = (studio) => studio.page.evaluate(() => window.__T.layerHash());

// A v3 marker outline: a closed square, drawn by a third party so every
// studio renders it from the same wire op.
const MARKER_DAB = { spacing: 0.1, minSize: 0.22, flow: 1, shape: 'round', blend: 'multiply' };
function squareOutline(strokeId, x0, y0, x1, y1) {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  const points = [];
  for (let i = 0; i < corners.length - 1; i += 1) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    for (let k = 0; k < 8; k += 1) points.push({ x: ax + ((bx - ax) * k) / 8, y: ay + ((by - ay) * k) / 8, pressure: 1 });
  }
  points.push({ x: x0, y: y0, pressure: 1 });
  return {
    kind: 'draw', strokeId, end: true, points,
    settings: { brush: 'marker', color: '#223344', size: 36, opacity: 1, variation: 0, seed: 424242, v: 3, dab: MARKER_DAB },
  };
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const stops = [];
  let sharedOps = null; // the stored history of the share room, for the replay section
  let sharedHash = null;
  let sharedSha = null; // SHA-256 of the replayed layer's RGBA, as the checkpoint renderer hashes it
  try {
    if (want('share') || want('replay') || want('checkpoint')) {
      const runtime = await buildRuntime();
      const server = await startServer(runtime);
      stops.push(() => server.stop());
      const room = roomCode('FS');

      // The painter on a desktop studio hosts the room.
      const painter = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const artist = new SimClient(server.wsBase, { room, name: 'artist' });
      await artist.connect();
      artist.sendOp(squareOutline('outline-1', 1200, 700, 2000, 1500));
      await settle(async () => ((await layerHash(painter))?.ink || 0) > 10_000);
      const friend = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
      const before = await layerHash(painter);
      const friendBefore = await layerHash(friend);
      check('both studios hold the outline, identically', before.ink > 10_000 && before.hash === friendBefore.hash, `painter ${before.ink} px ${before.hash}, friend ${friendBefore.ink} px ${friendBefore.hash}`);

      // The painter fills inside the square with the mouse.
      await painter.page.locator('.tool-section .brush-chip', { hasText: 'Fill' }).first().click();
      const picker = painter.page.locator('label.color-picker input[type=color]').first();
      if (await picker.count()) await picker.fill('#e76f51');
      await painter.page.evaluate(() => document.activeElement?.blur?.());
      await sleep(200);
      const tool = await painter.page.evaluate(() => window.__T.settings()?.tool);
      check('the painter has the Fill tool', tool === 'fill', tool);
      const inside = await painter.page.evaluate(() => window.__T.toClient(1600, 1100));
      check('the inside of the square is on the painter\'s screen', await painter.page.evaluate(({ x, y }) => window.__T.onCanvas(x, y), inside), `${Math.round(inside.x)},${Math.round(inside.y)}`);
      await painter.page.mouse.click(inside.x, inside.y);
      const filled = await settle(async () => {
        const now = await layerHash(painter);
        return now.ink > before.ink + 400_000 ? now : null;
      });
      check('the painter\'s fill covers the inside of the square', filled, filled ? `${before.ink} -> ${filled.ink} px` : 'no fill');
      const wire = await artist.waitFor((message) => message.type === 'op' && message.op.kind === 'fill', { timeoutMs: 4000, label: 'the fill op' }).catch(() => null);
      const opacity = await painter.page.evaluate(() => window.__T.settings()?.opacity);
      const expected = { kind: 'fill', v: 1, x: 1600, y: 1100, color: '#e76f51', opacity: Math.round(opacity * 1000) / 1000, tolerance: 0.16 };
      const sent = wire ? (({ userId, opId, layerId, box, n, e, ...rest }) => ({ rest, layerId, userId, opId, box, n, e }))(wire.op) : null;
      // The box is what the painter's fill covered: inside the square's ink ring, around the tap;
      // e (fix round 3) how many of its pixels lie on the box's edges (the replay guard).
      const boxOk = sent && Array.isArray(sent.box) && sent.box[0] > 1200 && sent.box[1] > 700 && sent.box[0] + sent.box[2] < 2000 && sent.box[1] + sent.box[3] < 1500
        && sent.box[0] <= 1600 && sent.box[1] <= 1100 && Number.isInteger(sent.n) && sent.n > 400_000 && sent.n <= sent.box[2] * sent.box[3]
        && Number.isInteger(sent.e) && sent.e > 0 && sent.e <= 2 * (sent.box[2] + sent.box[3]);
      check('the room gets one canonical fill op from the painter, with its box, pixel count and edge count', sent && JSON.stringify(sent.rest) === JSON.stringify(expected) && boxOk && /^L\d+$/.test(sent.layerId) && sent.opId > 0,
        sent ? JSON.stringify(wire.op) : 'none');
      check('the fill pixel count is what the painter\'s layer gained', sent && filled && sent.n === filled.ink - before.ink, sent && filled ? `${sent.n} vs ${filled.ink - before.ink}` : '');
      const same = await settle(async () => ((await layerHash(friend)).hash === filled?.hash));
      check('the friend\'s phone fills the same pixels', same, `${(await layerHash(friend)).hash} vs ${filled?.hash}`);

      // A late joiner, then the painter after a reload.
      const late = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
      const lateOk = await settle(async () => ((await layerHash(late)).hash === filled?.hash));
      check('a late joiner replays the fill to the same pixels', lateOk, `${(await layerHash(late)).hash}`);
      await painter.page.reload({ waitUntil: 'networkidle' });
      await painter.ready();
      const reloadOk = await settle(async () => ((await layerHash(painter))?.hash === filled?.hash));
      check('the painter gets the fill back after a reload', reloadOk, `${(await layerHash(painter))?.hash}`);

      // The friend fills OUTSIDE the square with one finger: the fill happens
      // on the tap's release and reaches everyone.
      const tapTool = async (pg, name) => {
        await pg.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
        const chip = pg.locator('.tool-section .brush-chip', { hasText: name }).first();
        await chip.scrollIntoViewIfNeeded(); await sleep(150);
        await chip.tap(); await sleep(200);
        await pg.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
        return pg.evaluate(() => window.__T.settings()?.tool);
      };
      check('the friend has the Fill tool', (await tapTool(friend.page, 'Fill')) === 'fill');
      const spot = await friend.page.evaluate(() => window.__T.spotOutside(1200, 700, 2000, 1500, 80));
      check('a spot outside the square is on the friend\'s screen', spot, spot ? `client ${Math.round(spot.client.x)},${Math.round(spot.client.y)} = document ${Math.round(spot.world.x)},${Math.round(spot.world.y)}` : 'none');
      const outside = spot ? spot.client : { x: 0, y: 0 };
      const fromWire = artist.messages.length;
      await friend.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: outside.x, y: outside.y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] });
      await sleep(120);
      await friend.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: outside.x, y: outside.y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] });
      const second = await settle(async () => {
        const now = await layerHash(friend);
        return now.ink > (filled?.ink || 0) + 4_000_000 ? now : null;
      });
      check('the friend\'s touch fill covers the page around the square', second, second ? `${second.ink} px` : 'no fill');
      const wire2 = await artist.waitFor((message) => message.type === 'op' && message.op.kind === 'fill' && artist.messages.indexOf(message) >= fromWire, { timeoutMs: 4000, label: 'the touch fill op' }).catch(() => null);
      check('the touch fill reaches the room as a fill op at the tapped point', wire2 && spot && Math.abs(wire2.op.x - spot.world.x) <= 1 && Math.abs(wire2.op.y - spot.world.y) <= 1, wire2 ? JSON.stringify(wire2.op) : 'none');
      const allSame = await settle(async () => {
        const [a, c] = await Promise.all([layerHash(painter), layerHash(late)]);
        return a?.hash === second?.hash && c.hash === second?.hash;
      });
      const hashes = await Promise.all([painter, friend, late].map(layerHash));
      check('painter, friend and late joiner hold identical pixels after both fills', allSame, hashes.map((h) => `${h?.hash}/${h?.ink}`).join(' '));
      for (const [name, studio] of [['painter', painter], ['friend', friend], ['late joiner', late]]) {
        check(`no page errors (${name})`, studio.errors.length === 0, studio.errors.join(' | '));
      }

      const reader = new SimClient(server.wsBase, { room, name: 'reader' });
      await reader.connect();
      const history = await reader.waitFor((message) => message.type === 'history', { timeoutMs: 8000, label: 'history' });
      sharedOps = history.ops;
      sharedHash = second?.hash || null;
      check('the stored history holds both fills', history.ops.filter((op) => op.kind === 'fill').length === 2);
      await reader.close();
      await artist.close();
      for (const studio of [painter, friend, late]) await studio.context.close();
    }

    if (want('replay') || want('checkpoint')) {
      if (!sharedOps) {
        check('replay: needs the share section', false);
      } else {
        // The engine modules, served as they are (no app, no proxy, no socket).
        const port = await freePort();
        const vite = await createViteServer({
          configFile: false, root: ROOT, cacheDir: join(TMP, 'vite-dev-cache'), logLevel: 'error',
          server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
          optimizeDeps: { noDiscovery: true, include: [] },
        });
        await vite.listen();
        stops.push(() => vite.close());
        const context = await browser.newContext();
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${port}/scripts/lab/index.html`);
        const out = await page.evaluate(async ({ ops, hashSource }) => {
          // eslint-disable-next-line no-new-func
          const hashCanvas = new Function(`return ${hashSource}`)();
          const { replayFrameOnto, replayFrameComposite, applyOp } = await import('/src/utils/opReplay.js');
          const { createMixMap } = await import('/src/utils/mixMap.js');
          const { floodFill } = await import('/src/utils/fill.js');
          const canvas = () => { const c = document.createElement('canvas'); c.width = 4000; c.height = 2500; return c; };
          const a = canvas();
          await replayFrameOnto(a, ops, 4000, 2500);
          const digest = await crypto.subtle.digest('SHA-256', a.getContext('2d').getImageData(0, 0, 4000, 2500).data);
          const sha = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
          const b = canvas();
          await replayFrameComposite(b, [{ id: 'L0', visible: true, opacity: 1 }, { id: 'L9', visible: true, opacity: 1 }], ops, 4000, 2500);
          // The live spectator path: applyOp op by op onto one flat canvas.
          const c = canvas();
          const ctx = c.getContext('2d');
          const mix = createMixMap(() => c, 4000, 2500);
          const lastMap = new Map();
          const strokes = new Map();
          const deferred = new Map();
          for (const op of ops) applyOp(ctx, op, lastMap, strokes, null, mix, deferred);
          // An op this version cannot read is skipped, not thrown on.
          const beforeBad = hashCanvas(c).hash;
          let threw = null;
          try {
            applyOp(ctx, { kind: 'fill', v: 2, x: 5, y: 5, color: '#000000', opacity: 1, tolerance: 1 }, lastMap, strokes, null, mix, deferred);
            applyOp(ctx, { kind: 'fill', v: 1, x: 'x' }, lastMap, strokes, null, mix, deferred);
          } catch (error) { threw = String(error); }
          const afterBad = hashCanvas(c).hash;
          // Timing: one fill flooding an empty 4000 x 2500 layer.
          const t = canvas();
          const t0 = performance.now();
          floodFill(t, 10, 10, '#336699', { tolerance: 0.16, opacity: 1 });
          const fillMs = performance.now() - t0;
          return { a: hashCanvas(a), sha, b: hashCanvas(b), c: { hash: beforeBad }, unchanged: beforeBad === afterBad, threw, fillMs };
        }, { ops: sharedOps, hashSource: HASH_SOURCE });
        check('replay: replayFrameOnto gives the studio\'s pixels', out.a.hash === sharedHash, `${out.a.hash} vs ${sharedHash}`);
        if (out.a.hash === sharedHash) sharedSha = out.sha;
        check('replay: the layered composite gives them too', out.b.hash === sharedHash, out.b.hash);
        check('replay: op-by-op applyOp (the spectator path) gives them too', out.c.hash === sharedHash, out.c.hash);
        check('replay: a fill it cannot read is skipped without an error', out.threw === null && out.unchanged, out.threw || '');
        check('replay: no page errors', errors.length === 0, errors.join(' | '));
        // The checkpoint job budget is 4M points in 45 s, ~11 us a point.
        console.log(`INFO  one fill over an empty 4000 x 2500 layer took ${out.fillMs.toFixed(1)} ms in headless Chrome, ~${Math.round((out.fillMs * 1000) / 11.25)} points of a checkpoint job's budget (FILL_REPLAY_POINT_WEIGHT = ${FILL_REPLAY_POINT_WEIGHT})`);
        await context.close();
      }
    }

    if (want('checkpoint')) {
      if (!sharedOps || !sharedSha) {
        check('checkpoint: needs the share and replay sections to pass', false);
      } else {
        // Exactly the environment server/checkpointWorker.js gives the child.
        const child = spawn(process.execPath, [join(ROOT, 'server/checkpointRenderer.mjs')], {
          env: { PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), XDG_CACHE_HOME: '', NODE_ENV: 'production', CHECKPOINT_CHROME_PATH: CHROME },
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
        stops.push(async () => { if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM'); });
        const messages = [];
        child.on('message', (message) => messages.push(message));
        await settle(() => messages.some((message) => message?.type === 'ready'), 20_000);
        const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
        const ops = sharedOps.filter((op) => op.kind === 'draw' || op.kind === 'fill');
        child.send({
          type: 'render',
          jobId: 1,
          job: {
            rendererVersion: checkpointRendererVersion(),
            frameId: 'f0',
            throughOpId: ops[ops.length - 1].opId,
            layers: [{ id: ops[0].layerId || 'L0', visible: true, opacity: 1 }],
            ops,
            budgets: { maxOps: 1000, maxPoints: 4_000_000, maxBytes: 16 * 1024 * 1024 },
          },
        });
        const answer = await settle(() => messages.find((message) => message?.jobId === 1), 60_000);
        const layer = answer?.type === 'result' ? answer.frame.layers[0] : null;
        check('checkpoint: the renderer renders a history with fills', layer, answer ? (answer.message || 'result') : `no answer ${stderr}`);
        check('checkpoint: ... to the studio\'s exact pixels', layer && layer.rgbaSha256 === sharedSha, `${layer?.rgbaSha256} vs ${sharedSha}`);
        child.kill('SIGTERM');
      }
    }

    if (want('vanish')) {
      const runtime = await buildRuntime();
      const server = await startServer(runtime);
      stops.push(() => server.stop());
      const room = roomCode('FX');
      // The host is a socket (it moderates); A and B are desktop studios.
      const host = new SimClient(server.wsBase, { room, name: 'host' });
      await host.connect();
      const a = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const b = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const pick = async (studio, name) => {
        await studio.page.locator('.tool-section .brush-chip', { hasText: name }).first().click();
        await studio.page.evaluate(() => document.activeElement?.blur?.());
        await sleep(150);
        return studio.page.evaluate(() => window.__T.settings()?.tool);
      };
      const colour = async (studio, hex) => {
        const picker = studio.page.locator('label.color-picker input[type=color]').first();
        if (await picker.count()) await picker.fill(hex);
        await studio.page.evaluate(() => document.activeElement?.blur?.());
        await sleep(150);
      };
      // A draws a Rectangle (1300,800)-(1900,1400).
      check('vanish: A has the Rectangle tool', (await pick(a, 'Rectangle')) === 'rect');
      const p0 = await a.page.evaluate(() => window.__T.toClient(1300, 800));
      const p1 = await a.page.evaluate(() => window.__T.toClient(1900, 1400));
      await a.page.mouse.move(p0.x, p0.y);
      await a.page.mouse.down();
      for (let k = 1; k <= 8; k += 1) await a.page.mouse.move(p0.x + ((p1.x - p0.x) * k) / 8, p0.y + ((p1.y - p0.y) * k) / 8);
      await a.page.mouse.up();
      const outlined = await settle(async () => {
        const [ha, hb] = await Promise.all([layerHash(a), layerHash(b)]);
        return ha.ink > 1000 && ha.hash === hb.hash ? ha : null;
      });
      check('vanish: A and B hold the Rectangle', outlined, outlined ? `${outlined.ink} px` : '');
      const shapeOp = await host.waitFor((message) => message.type === 'op' && message.op.kind === 'shape', { timeoutMs: 4000, label: 'the shape' }).catch(() => null);
      // B fills inside it.
      // (A colour pick puts the brush back in hand: colour first, then the tool.)
      await colour(b, '#e76f51');
      check('vanish: B has the Fill tool', (await pick(b, 'Fill')) === 'fill');
      const inside = await b.page.evaluate(() => window.__T.toClient(1600, 1100));
      await b.page.mouse.click(inside.x, inside.y);
      const fillMsg = await host.waitFor((message) => message.type === 'op' && message.op.kind === 'fill', { timeoutMs: 4000, label: 'the fill' }).catch(() => null);
      const filledB = await settle(async () => {
        const [ha, hb] = await Promise.all([layerHash(a), layerHash(b)]);
        return outlined && hb.ink > outlined.ink + 100_000 && ha.hash === hb.hash ? hb : null;
      });
      if (!filledB) await b.page.screenshot({ path: join(TMP, 'vanish-b.png') });
      check('vanish: A and B hold the same filled Rectangle', filledB, filledB ? `${filledB.ink} px` : `B ${(await layerHash(b)).ink} px, A ${(await layerHash(a)).ink} px, op ${fillMsg ? JSON.stringify(fillMsg.op) : 'none'}, screenshot ${join(TMP, 'vanish-b.png')}`);
      const box = fillMsg?.op?.box || [0, 0, 0, 0];
      // A presses Undo: its Rectangle leaves A's screen only (Undo is local).
      await a.page.keyboard.press('Control+z');
      await sleep(600);
      const undone = await layerHash(a);
      const boxArea = box[2] * box[3];
      check('vanish: after A\'s Undo, A holds at most the fill\'s box, never the page', undone.ink <= boxArea && undone.ink < 1_000_000, `${undone.ink} px, box ${boxArea} px (it used to be the whole page, 10,000,000 px)`);
      check('vanish: ... and B still holds the filled Rectangle', (await layerHash(b)).hash === filledB?.hash);

      // B recolours the same pixels: the op says chain, a late joiner replays
      // the run as one fill and matches B.
      await colour(b, '#2a9d8f');
      check('vanish: B has the Fill tool again', (await pick(b, 'Fill')) === 'fill');
      const fromRecolour = host.messages.length;
      await b.page.mouse.click(inside.x + 30, inside.y + 20);
      const recolour = await host.waitFor((message) => message.type === 'op' && message.op.kind === 'fill' && host.messages.indexOf(message) >= fromRecolour, { timeoutMs: 4000, label: 'the recolour' }).catch(() => null);
      check('vanish: B\'s recolour reaches the room as a chained fill', recolour?.op?.chain === 1 && JSON.stringify(recolour.op.box) === JSON.stringify(box), recolour ? JSON.stringify(recolour.op) : 'none');
      await sleep(400);
      const recoloured = await layerHash(b);
      // A fill no outline holds (a socket sends it on an empty part of the page): only its box.
      host.sendOp({ kind: 'fill', v: 1, x: 600, y: 600, color: '#264653', opacity: 1, tolerance: 0.16, box: [500, 500, 300, 200], n: 60_000 });
      const boxed = await settle(async () => {
        const hb = await layerHash(b);
        return hb.ink === recoloured.ink + 60_000 ? hb : null;
      });
      check('vanish: a fill without an outline fills only its box on a live screen', boxed, `${(await layerHash(b)).ink - recoloured.ink} px more (box 60,000 px)`);
      const late = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
      const lateOk = await settle(async () => ((await layerHash(late)).hash === boxed?.hash));
      check('vanish: a late joiner (recolour run replayed as one fill, the box-only fill) matches B', lateOk, `${(await layerHash(late)).hash}/${(await layerHash(late)).ink} vs ${boxed?.hash}/${boxed?.ink}`);

      // The host hides the Rectangle: its fills go with it on every screen.
      host.modHide([shapeOp?.op?.opId]);
      const hidden = await settle(async () => {
        const all = await Promise.all([a, b, late].map(layerHash));
        return all.every((h) => h.ink === 60_000) ? all : null;
      });
      const nowInk = (await Promise.all([a, b, late].map(layerHash))).map((h) => h.ink).join(', ');
      check('vanish: hiding the Rectangle takes its fills with it (A, B, late: only the box-only fill is left)', hidden, `${nowInk} px (it used to be 10,000,000 px)`);
      host.modRestore([shapeOp?.op?.opId]);
      const restored = await settle(async () => {
        const all = await Promise.all([a, b, late].map(layerHash));
        return all.every((h) => h.hash === boxed?.hash) ? all : null;
      });
      check('vanish: Restore brings back B\'s exact pixels on every screen', restored, (await Promise.all([a, b, late].map(layerHash))).map((h) => `${h.hash}/${h.ink}`).join(' '));
      for (const [name, studio] of [['A', a], ['B', b], ['late', late]]) {
        check(`vanish: no page errors (${name})`, studio.errors.length === 0, studio.errors.join(' | '));
      }
      await host.close();
      for (const studio of [a, b, late]) await studio.context.close();
    }

    if (want('round2')) {
      const runtime = await buildRuntime();
      const server = await startServer(runtime);
      stops.push(() => server.stop());
      const room = roomCode('FR');
      const host = new SimClient(server.wsBase, { room, name: 'host' });
      await host.connect();
      await host.waitFor((message) => message.type === 'history', { timeoutMs: 8000, label: 'history' });
      const watch = new SimClient(server.wsBase, { room, name: 'watch' }); // sees the host's ops too
      await watch.connect();
      // The room's big fills, used up (a stroke between each: none is a recolour).
      for (let i = 0; i < FILL_BIG_PAGES_PER_FRAME; i += 1) {
        host.sendOp({ kind: 'fill', v: 1, x: 100, y: 100, color: i % 2 ? '#ffcc80' : '#a5d6a7', opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 10_000_000 });
        host.sendOp({ kind: 'draw', strokeId: `dot-${i}`, end: true, points: [{ x: 3800, y: 200 + i * 40, pressure: 1 }], settings: { brush: 'marker', color: '#223344', size: 12, opacity: 1, variation: 0, seed: 5 + i, v: 3, dab: MARKER_DAB } });
      }
      host.sendOp(squareOutline('r2-square', 1700, 1000, 2300, 1500));
      await host.waitFor((message) => message.type === 'op' && message.op.strokeId === 'r2-square', { timeoutMs: 4000, label: 'the square' }).catch(() => null);
      const p = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const q = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
      await p.page.locator('.tool-section .brush-chip', { hasText: 'Fill' }).first().click();
      await p.page.evaluate(() => document.activeElement?.blur?.());
      await sleep(200);
      check('round2: P has the Fill tool', (await p.page.evaluate(() => window.__T.settings()?.tool)) === 'fill');
      const ready = await settle(async () => {
        const [hp, hq] = await Promise.all([layerHash(p), layerHash(q)]);
        return hp.hash === hq.hash ? hp : null;
      });
      check('round2: P and Q start from the same page', ready);
      const fillsBefore = host.all('op').filter((message) => message.op.kind === 'fill').length;
      // Two taps inside one round trip: the background (big: refused), then inside the square (small: fits).
      await p.page.evaluate(() => {
        const T = window.__T;
        const fire = (pt) => {
          const el = document.elementFromPoint(pt.x, pt.y);
          const init = { pointerId: 1, pointerType: 'mouse', clientX: pt.x, clientY: pt.y, button: 0, buttons: 1, isPrimary: true, bubbles: true, cancelable: true, composed: true };
          el.dispatchEvent(new PointerEvent('pointerdown', init));
          el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
        };
        fire(T.toClient(1200, 700));
        fire(T.toClient(2000, 1250));
      });
      const insideFill = await host.waitFor((message) => message.type === 'op' && message.op.kind === 'fill' && message.op.box[2] < 1000, { timeoutMs: 4000, label: 'the small fill' }).catch(() => null);
      await sleep(800);
      const fillsAfter = host.all('op').filter((message) => message.op.kind === 'fill').length;
      check('round2: the room took the small fill only', insideFill && fillsAfter === fillsBefore + 1, `${fillsAfter - fillsBefore} fill(s) relayed`);
      const late = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const same = await settle(async () => {
        const all = await Promise.all([p, q, late].map(layerHash));
        return all.every((h) => h.hash === all[0].hash) ? all[0] : null;
      });
      check('round2: P took back exactly the refused fill: P, the phone friend and a late joiner match', same, (await Promise.all([p, q, late].map(layerHash))).map((h) => `${h.hash}/${h.ink}`).join(' '));
      const undoable = await p.page.evaluate(() => [...document.querySelectorAll('button[aria-label^="Undo"]')].some((button) => !button.disabled && button.offsetParent));
      check('round2: P can still undo its small fill', undoable);
      // A run of recolours of the square at once (true claims: same box and
      // pixel count as the fill before it on the layer, nothing between).
      await sleep(3000); // the socket's fill rate
      const colours = ['#e63946', '#f1faee', '#a8dadc', '#457b9d', '#1d3557', '#e9c46a'];
      for (const color of colours) host.sendOp({ ...insideFill.op, color, chain: 1, userId: undefined, opId: undefined });
      await sleep(300);
      const chained = watch.all('op').slice(-colours.length).filter((message) => message.op.kind === 'fill' && message.op.chain === 1).length;
      check('round2: the recolours reach the room as chained fills', chained === colours.length, `${chained}/${colours.length}`);
      const late2 = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const recoloured = await settle(async () => {
        const all = await Promise.all([p, q, late2].map(layerHash));
        return all.every((h) => h.hash === all[0].hash) && all[0].hash !== same?.hash ? all[0] : null;
      });
      check('round2: the phone friend (one flood for the run), P and a late joiner match after the recolours', recoloured, (await Promise.all([p, q, late2].map(layerHash))).map((h) => `${h.hash}/${h.ink}`).join(' '));
      for (const [name, studio] of [['P', p], ['Q', q], ['late', late], ['late2', late2]]) {
        check(`round2: no page errors (${name})`, studio.errors.length === 0, studio.errors.join(' | '));
      }
      await host.close();
      await watch.close();
      for (const studio of [p, q, late, late2]) await studio.context.close();
    }

    if (want('spray')) {
      // Fill fix round 4, L1: the painter's own Spray strokes are the ones
      // every other screen replays from the wire (same points, same dice), so
      // a fill poured into a Spray outline floods the same pixels everywhere.
      const runtime = await buildRuntime();
      const server = await startServer(runtime);
      stops.push(() => server.stop());
      const room = roomCode('FY');
      const painter = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const friend = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
      // Document point -> client px on a studio (its view at the time of asking).
      const mapper = async (studio) => {
        const v = await studio.page.evaluate(() => ({ ...window.__T.view(), r: document.querySelector('.display-canvas').getBoundingClientRect().toJSON() }));
        const c = Math.cos(v.rot);
        const s = Math.sin(v.rot);
        return (wx, wy) => ({ x: v.r.left + v.scale * (c * wx - s * wy) + v.tx, y: v.r.top + v.scale * (s * wx + c * wy) + v.ty });
      };
      const ringPoints = (cx, cy, r, loops) => Array.from({ length: Math.round(loops * 72) + 1 }, (_, i) => [cx + r * Math.cos((i / 72) * Math.PI * 2), cy + r * Math.sin((i / 72) * Math.PI * 2)]);
      const mouseStroke = async (studio, points) => {
        const at = await mapper(studio);
        const [first, ...rest] = points.map(([x, y]) => at(x, y));
        await studio.page.mouse.move(first.x, first.y);
        await studio.page.mouse.down();
        for (const p of rest) await studio.page.mouse.move(p.x, p.y);
        await studio.page.mouse.up();
        await sleep(250);
      };
      const fingerStroke = async (studio, points) => {
        const at = await mapper(studio);
        const client = points.map(([x, y]) => at(x, y));
        const touch = (p) => [{ x: p.x, y: p.y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }];
        await studio.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(client[0]) });
        for (const p of client.slice(1)) {
          await studio.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(p) });
          await sleep(8);
        }
        await studio.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: touch(client.at(-1)) });
        await sleep(250);
      };
      const sameEverywhere = async (studios, reference) => settle(async () => {
        const hashes = await Promise.all(studios.map(layerHash));
        return hashes.every((h) => h?.hash === reference.hash) ? hashes : null;
      });

      await painter.page.locator('.tool-section .brush-chip', { hasText: 'Spray' }).first().click();
      await painter.page.evaluate(() => document.activeElement?.blur?.());
      for (let i = 0; i < 3; i += 1) { await painter.page.keyboard.press(']'); await sleep(60); } // a bigger, denser cloud
      check('spray: the painter has the Spray brush', (await painter.page.evaluate(() => window.__T.settings()?.brush)) === 'spray');
      await mouseStroke(painter, ringPoints(1500, 1050, 170, 3)); // a dense ring, three times round
      await mouseStroke(painter, ringPoints(2350, 1150, 130, 1));
      await mouseStroke(painter, Array.from({ length: 40 }, (_, i) => [1100 + i * 40, 1600 + Math.sin(i / 3) * 60]));
      const painted = await layerHash(painter);
      check('spray: the painter\'s Spray strokes landed', painted.ink > 20_000, `${painted.ink} px`);
      const live = await sameEverywhere([friend], painted);
      check('spray: a friend\'s phone shows the painter\'s Spray strokes pixel for pixel', live, `${(await layerHash(friend)).hash}/${(await layerHash(friend)).ink} vs ${painted.hash}/${painted.ink}`);

      // The friend sprays with a finger: the painter replays it from the wire.
      await friend.page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
      const chip = friend.page.locator('.tool-section .brush-chip', { hasText: 'Spray' }).first();
      await chip.scrollIntoViewIfNeeded(); await sleep(150);
      await chip.tap(); await sleep(200);
      await friend.page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
      check('spray: the friend has the Spray brush', (await friend.page.evaluate(() => window.__T.settings()?.brush)) === 'spray');
      await fingerStroke(friend, Array.from({ length: 30 }, (_, i) => [2900 + i * 12, 700 + Math.cos(i / 4) * 80]));
      const fingered = await settle(async () => {
        const h = await layerHash(friend);
        return h.ink > painted.ink + 1_000 ? h : null;
      });
      check('spray: the friend\'s finger Spray stroke landed', fingered, fingered ? `${painted.ink} -> ${fingered.ink} px` : 'no stroke');
      const both = fingered && await sameEverywhere([painter], fingered);
      check('spray: the painter shows the friend\'s finger Spray stroke pixel for pixel', both, `${(await layerHash(painter)).hash} vs ${fingered?.hash}`);

      // A fill inside the dense ring, then a late joiner and a reload.
      await painter.page.locator('.tool-section .brush-chip', { hasText: 'Fill' }).first().click();
      const fillPicker = painter.page.locator('label.color-picker input[type=color]').first();
      if (await fillPicker.count()) await fillPicker.fill('#2a9d8f');
      await painter.page.evaluate(() => document.activeElement?.blur?.());
      await sleep(200);
      const at = await mapper(painter);
      const center = at(1500, 1050);
      await painter.page.mouse.click(center.x, center.y);
      const poured = await settle(async () => {
        const h = await layerHash(painter);
        return fingered && h.ink !== fingered.ink ? h : null;
      });
      check('spray: the painter\'s fill inside the Spray ring landed', poured, poured ? `${fingered?.ink} -> ${poured.ink} px` : 'no fill');
      const late = await openStudio(browser, server.base, room, { width: 1280, height: 800 });
      const after = poured && await sameEverywhere([friend, late], poured);
      check('spray: the friend and a late joiner hold the painter\'s pixels after the fill', after, (await Promise.all([friend, late].map(layerHash))).map((h) => `${h.hash}/${h.ink}`).join(' ') + ` vs ${poured?.hash}/${poured?.ink}`);
      await painter.page.reload({ waitUntil: 'networkidle' });
      await painter.ready();
      const reloaded = poured && await sameEverywhere([painter], poured);
      check('spray: the painter gets the same pixels back after a reload', reloaded, `${(await layerHash(painter))?.hash}`);
      for (const [name, studio] of [['painter', painter], ['friend', friend], ['late joiner', late]]) {
        check(`spray: no page errors (${name})`, studio.errors.length === 0, studio.errors.join(' | '));
      }
      for (const studio of [painter, friend, late]) await studio.context.close();
    }

    if (want('oldbundle')) {
      if (!OLD_DIST || !existsSync(join(OLD_DIST, 'index.html'))) {
        console.log(`SKIP  oldbundle: no 06b3cfe build ${OLD_DIST ? `at ${OLD_DIST}` : '(set OLD_DIST)'}`);
      } else {
        const runtime = runtimeDir('rt-old');
        symlinkSync(OLD_DIST, join(runtime, 'dist'));
        const server = await startServer(runtime);
        stops.push(() => server.stop());
        const room = roomCode('FO');
        const sender = new SimClient(server.wsBase, { room, name: 'new-client' });
        await sender.connect();
        sender.sendOp(squareOutline('old-outline', 1200, 700, 2000, 1500));
        sender.sendOp({ kind: 'fill', v: 1, x: 1600, y: 1100, color: '#e76f51', opacity: 1, tolerance: 0.16, box: [1220, 720, 760, 760], n: 500_000 });
        await sleep(300);
        const old = await openStudio(browser, server.base, room, { width: 390, height: 844, touch: true });
        const start = await settle(async () => {
          const h = await layerHash(old);
          return h && h.ink > 10_000 ? h : null;
        });
        check('oldbundle: a 06b3cfe studio loads a room whose history holds a fill', start, start ? `${start.ink} px` : 'no outline');
        sender.sendOp({ kind: 'fill', v: 1, x: 600, y: 600, color: '#2a9d8f', opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 9_000_000 });
        sender.sendOp({ ...squareOutline('old-later', 2400, 700, 3000, 1300) });
        const later = await settle(async () => {
          const h = await layerHash(old);
          return h && start && h.ink > start.ink + 5_000 ? h : null;
        });
        check('oldbundle: it takes a live fill and keeps painting the strokes after it', later, later ? `${start?.ink} -> ${later.ink} px` : 'no later stroke');
        check('oldbundle: no page errors', old.errors.length === 0, old.errors.join(' | '));
        await sender.close();
        await old.context.close();
      }
    }
  } finally {
    await browser.close().catch(() => {});
    for (const stop of stops.reverse()) await stop().catch(() => {});
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
