/* eslint-env node */
/* global document, window, localStorage, KeyboardEvent */
// The pen path tool in a real browser: the Playwright checklist of the pen
// path spec, section 10.3. This file holds the controller items (step 6):
//
//   desk  1440 x 900, anonymous /draw: items 1 to 9, 14, 15 and 23
//   room  two contexts in one room: items 10 and 31
//   ink   inking in slices, item 30 (1440 and 375 x 667 touch): the longest
//         task while inking against the same polyline painted freehand, at
//         4x CPU, and the inked pixels against the synchronous replay of the
//         branch point (built from `git archive <base>`, default 8ebb836)
//   rot   item 35: arrow keys in a rotated room view
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/<short> node scripts/pen-path-verify.mjs [desk,room,ink,rot] [--base=<rev>] [--keep]
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file: no account service, no paid APIs), starts server.js on
// ports the OS hands out with a scratch DATA_DIR and every account and paid
// setting empty, and drives Chromium (CHROME=<path> picks another browser).
// Nothing is written into the repository. Keep TMPDIR short: Chrome aborts
// with "Socket path too long" under a long one.
//
// The chip and the hint (step 7) are not checked here yet: items 1, 3, 8, 9
// and 14 drive the path through the canvas, the keys, the old pen bar and the
// controller's actions (penActionsRef), and read the path from penRef.
import { execFileSync, spawn } from 'node:child_process';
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
const argv = process.argv.slice(2);
const flags = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
  const [key, value] = a.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const ONLY = (argv.find((a) => !a.startsWith('--')) || '').split(',').filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);
const BASE_REV = typeof flags.base === 'string' ? flags.base : '8ebb836';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'penpath-'));
if (!resolve(TMP).startsWith(resolve(tmpdir()))) throw new Error('scratch folder escaped the temp folder');

const results = [];
function check(item, label, ok, detail = '') {
  results.push({ item, label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${item}] ${label}${detail ? `  (${detail})` : ''}`);
}
async function until(test, label, timeoutMs = 15_000, stepMs = 50) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(stepMs);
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

// ---- Builds and servers -------------------------------------------------------

async function buildRuntime(name, srcRoot) {
  const runtime = join(TMP, name);
  mkdirSync(runtime, { recursive: true });
  const envDir = join(TMP, `${name}-env`);
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), '');
  for (const file of ['server.js', 'package.json']) copyFileSync(join(srcRoot, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(srcRoot, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(srcRoot, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: srcRoot, envDir, cacheDir: join(TMP, `${name}-vite-cache`), publicDir: join(srcRoot, 'public'),
    logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] },
    build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}

// The branch point's tree, read with git archive (nothing in the repository
// or its worktrees changes), for the synchronous-replay pixel comparison.
function baseTree() {
  const dir = join(TMP, 'base-src');
  mkdirSync(dir, { recursive: true });
  const tar = join(TMP, 'base.tar');
  execFileSync('git', ['-C', ROOT, 'archive', '--format=tar', '-o', tar, BASE_REV, 'server.js', 'package.json', 'server', 'src', 'public', 'index.html']);
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  rmSync(tar, { force: true });
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(dir, 'node_modules'));
  return dir;
}

const servers = [];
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
  const server = {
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
  servers.push(server);
  return server;
}

const roomCode = (prefix) => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = prefix;
  while (code.length < 7) code += abc[Math.floor(Math.random() * abc.length)];
  return code;
};

// ---- In-page helpers ------------------------------------------------------------

const IN_PAGE = () => {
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
  T.penRef = () => {
    T._pen = T._pen || T.findRef((c) => c && typeof c === 'object' && Array.isArray(c.nodes) && 'dirty' in c && 'drag' in c);
    return T._pen.current;
  };
  T.acts = () => {
    T._acts = T._acts || T.findRef((c) => c && typeof c === 'object' && typeof c.commit === 'function' && typeof c.toggle === 'function');
    return T._acts.current;
  };
  T.viewRef = () => {
    T._view = T._view || T.findRef((c) => c && typeof c === 'object' && 'scale' in c && 'tx' in c && 'ty' in c);
    return T._view.current;
  };
  T.layers = () => {
    T._layers = T._layers || T.findRef((c) => Array.isArray(c) && c.length > 0 && c[0] && c[0].canvas && typeof c[0].id === 'string' && 'visible' in c[0]);
    return T._layers.current;
  };
  T.rect = () => {
    const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  T.w2s = (x, y) => {
    const v = T.viewRef();
    const rot = v.rot || 0;
    const c = Math.cos(rot); const s = Math.sin(rot);
    const r = T.rect();
    return { x: v.scale * (c * x - s * y) + v.tx + r.x, y: v.scale * (s * x + c * y) + v.ty + r.y };
  };
  T.s2w = (cx, cy) => {
    const v = T.viewRef();
    const rot = v.rot || 0;
    const r = T.rect();
    const c = Math.cos(rot); const s = Math.sin(rot);
    const dx = (cx - r.x - v.tx) / v.scale; const dy = (cy - r.y - v.ty) / v.scale;
    return { x: c * dx + s * dy, y: -s * dx + c * dy };
  };
  T.state = () => {
    const p = T.penRef();
    return {
      nodes: p.nodes.map((n) => ({ ...n })),
      closed: p.closed,
      selected: p.selected,
      past: p.past.length,
      future: p.future.length,
      inking: Boolean(p.inking),
      drag: Boolean(p.drag),
      hover: p.hover?.type || null,
      attr: document.querySelector('.overlay-canvas').dataset.penHover || null,
    };
  };
  T.nodeAt = (i) => { const n = T.penRef().nodes[i]; return T.w2s(n.x, n.y); };
  T.handleAt = (i, which) => {
    const n = T.penRef().nodes[i];
    return which === 'in' ? T.w2s(n.x + n.ix, n.y + n.iy) : T.w2s(n.x + n.ox, n.y + n.oy);
  };
  // A point on segment `seg` at t, in client px.
  T.lineAt = (seg, t) => {
    const ns = T.penRef().nodes;
    const a = ns[seg]; const b = ns[(seg + 1) % ns.length];
    const P = [T.w2s(a.x, a.y), T.w2s(a.x + a.ox, a.y + a.oy), T.w2s(b.x + b.ix, b.y + b.iy), T.w2s(b.x, b.y)];
    const u = 1 - t;
    const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return { x: w.reduce((s, k, i) => s + k * P[i].x, 0), y: w.reduce((s, k, i) => s + k * P[i].y, 0) };
  };
  // FNV-1a over every layer's pixels: the ink itself, independent of the view.
  T.layerHash = () => {
    let h = 0x811c9dc5;
    let inked = 0;
    for (const layer of T.layers()) {
      const c = layer.canvas;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 1) {
        h ^= d[i];
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      for (let i = 3; i < d.length; i += 16) if (d[i]) inked += 1;
    }
    return { hash: h.toString(16), inked };
  };
  T.displaySum = () => {
    const c = document.querySelector('.display-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 7) s = (s + d[i] * (i % 251 + 1)) % 1e15;
    return s;
  };
  // RGBA of the pen guide canvas at a client point.
  T.guidePixel = (cx, cy) => {
    const c = document.querySelector('.pen-path-canvas');
    const r = c.getBoundingClientRect();
    const x = Math.round(((cx - r.left) * c.width) / r.width);
    const y = Math.round(((cy - r.top) * c.height) / r.height);
    return [...c.getContext('2d').getImageData(x, y, 1, 1).data];
  };
  // Guide pixels (alpha > 60) within r client px of a client point.
  T.alphaNear = (cx, cy, r) => {
    const c = document.querySelector('.pen-path-canvas');
    const b = c.getBoundingClientRect();
    const k = c.width / b.width;
    let n = 0;
    const x0 = Math.floor((cx - b.left - r) * k); const x1 = Math.ceil((cx - b.left + r) * k);
    const y0 = Math.floor((cy - b.top - r) * k); const y1 = Math.ceil((cy - b.top + r) * k);
    const d = c.getContext('2d').getImageData(x0, y0, x1 - x0 + 1, y1 - y0 + 1).data;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (Math.hypot(x / k + b.left - cx, y / k + b.top - cy) > r) continue;
        if (d[((y - y0) * (x1 - x0 + 1) + (x - x0)) * 4 + 3] > 60) n += 1;
      }
    }
    return n;
  };
  T.toast = () => document.querySelector('.save-toast')?.textContent || '';
  T.enter = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  window.__T = T;
};

let browser;
const contexts = [];
async function openStudio(base, path, options) {
  const context = await browser.newContext(options);
  contexts.push(context);
  await context.addInitScript(() => {
    try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ }
    window.__lt = [];
    try {
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: true });
    } catch { /* no longtask support */ }
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sent = [];
  const received = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', (frame) => { try { sent.push(JSON.parse(frame.payload)); } catch { /* binary */ } });
    ws.on('framereceived', (frame) => { try { received.push(JSON.parse(frame.payload)); } catch { /* binary */ } });
  });
  await page.goto(`${base}${path}`, { waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio', 30_000);
  await sleep(1200);
  for (let i = 0; i < 5; i += 1) {
    const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
    if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
  }
  await page.evaluate(IN_PAGE);
  return { context, page, errors, sent, received };
}
const T = (page, fn, arg) => page.evaluate(fn, arg);
const blur = (page) => page.evaluate(() => document.activeElement?.blur?.());
const r2 = (n) => Math.round(n * 100) / 100;
const drawOps = (frames) => frames.filter((m) => m && m.type === 'op' && m.op && m.op.kind === 'draw').map((m) => m.op);

async function penOn(page) {
  await blur(page);
  const on = await T(page, () => window.__T.penRef() && document.querySelector('.overlay-canvas').classList.contains('is-pen'));
  if (!on) await page.keyboard.press('p');
  await sleep(200);
}
async function inked(page) {
  await until(() => T(page, () => !window.__T.penRef().inking && window.__T.penRef().nodes.length === 0), 'the ink to finish', 60_000);
  await sleep(150);
}

// ---- desk: items 1 to 9, 14, 15, 23 at 1440 x 900 ----------------------------------

async function deskItems(server) {
  const { page, errors } = await openStudio(server.base, '/draw', { viewport: { width: 1440, height: 900 } });
  const rect = await T(page, () => window.__T.rect());
  const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
  await penOn(page);

  // 1. Click, drag, click: three points, the middle one smooth.
  const A = at(0.3, 0.55);
  const B = at(0.45, 0.4);
  const C = at(0.6, 0.55);
  await page.mouse.click(A.x, A.y); await sleep(450);
  await page.mouse.move(B.x, B.y); await page.mouse.down();
  await page.mouse.move(B.x + 60, B.y, { steps: 6 }); await page.mouse.up(); await sleep(450);
  await page.mouse.click(C.x, C.y); await sleep(200);
  let s = await T(page, () => window.__T.state());
  check(1, 'click, drag, click: three points, the middle one smooth with handles in line, the ends sharp',
    s.nodes.length === 3 && s.nodes[1].kind === 'smooth' && s.nodes[0].kind === 'corner' && s.nodes[2].kind === 'corner'
      && Math.abs(s.nodes[1].ix + s.nodes[1].ox) < 1e-9 && Math.abs(s.nodes[1].ox) > 10 && s.selected === null && !s.closed,
    `${s.nodes.length} points, kinds ${s.nodes.map((n) => n.kind).join('/')}`);

  // 2. Hover affordances.
  const first = await T(page, () => window.__T.nodeAt(0));
  await page.mouse.move(first.x + 2, first.y + 1); await sleep(150);
  s = await T(page, () => window.__T.state());
  const closePill = await T(page, (p) => window.__T.guidePixel(p.x + 18, p.y + 22), { x: first.x + 2, y: first.y + 1 });
  check(2, 'hover the first point: data-pen-hover="close" and the "Close shape" label pill is drawn',
    s.attr === 'close' && s.hover === 'point' && closePill[3] > 200 && Math.abs(closePill[0] - 34) < 12 && Math.abs(closePill[2] - 65) < 12,
    `attr ${s.attr}, pill ${closePill}`);
  const onLine = await T(page, () => window.__T.lineAt(1, 0.5));
  await page.mouse.move(onLine.x, onLine.y + 2); await sleep(150);
  s = await T(page, () => window.__T.state());
  const linePill = await T(page, (p) => window.__T.guidePixel(p.x + 18, p.y + 22), { x: onLine.x, y: onLine.y + 2 });
  check(2, 'hover the line: data-pen-hover="line" and the "Add a point" label pill is drawn',
    s.attr === 'line' && s.hover === 'line' && linePill[3] > 200 && Math.abs(linePill[0] - 34) < 12, `attr ${s.attr}, pill ${linePill}`);
  const Q = at(0.75, 0.3);
  await page.mouse.move(Q.x, Q.y, { steps: 3 }); await sleep(150);
  s = await T(page, () => window.__T.state());
  // The rubber band is the straight line from the newest point (no handle)
  // to the pointer: guide pixels just short of the pointer, none past it.
  const lastPt = await T(page, () => window.__T.nodeAt(2));
  const len = Math.hypot(Q.x - lastPt.x, Q.y - lastPt.y);
  const dir = { x: (Q.x - lastPt.x) / len, y: (Q.y - lastPt.y) / len };
  const short = { x: Q.x - dir.x * 5, y: Q.y - dir.y * 5 };
  const past = { x: Q.x + dir.x * 9, y: Q.y + dir.y * 9 };
  const nearEnd = await T(page, (p) => window.__T.alphaNear(p.x, p.y, 6), short);
  const beyond = await T(page, (p) => window.__T.alphaNear(p.x, p.y, 3), past);
  check(2, 'hover empty canvas: data-pen-hover="add" and the rubber band runs to the pointer',
    s.attr === 'add' && s.hover === 'none' && nearEnd > 0 && beyond === 0, `attr ${s.attr}, ${nearEnd} guide px just short of the pointer, ${beyond} past it`);
  const outside = rect.y >= 14 ? { x: rect.x + rect.w / 2, y: rect.y - 8 } : { x: rect.x + rect.w / 2, y: rect.y + rect.h + 8 };
  await page.mouse.move(outside.x, outside.y, { steps: 2 }); await sleep(150);
  s = await T(page, () => window.__T.state());
  const nearAfter = await T(page, (p) => window.__T.alphaNear(p.x, p.y, 6), short);
  check(2, 'pointer leaves the canvas: hover, cursor attribute and rubber band cleared',
    s.attr === null && s.hover === 'none' && nearAfter === 0, `attr ${s.attr}, ${nearAfter} guide px where the band ended`);

  // 3. Choose the middle point; the controller's Sharp / Smooth (the chip's actions).
  const mid = await T(page, () => window.__T.nodeAt(1));
  await page.mouse.click(mid.x, mid.y); await sleep(150);
  s = await T(page, () => window.__T.state());
  check(3, 'click the middle point: it is chosen, nothing moves', s.selected === 1 && s.nodes.length === 3, `selected ${s.selected}`);
  await T(page, () => window.__T.acts().setKind('corner'));
  s = await T(page, () => window.__T.state());
  check(3, 'Sharp drops both handles', s.nodes[1].kind === 'corner' && [s.nodes[1].ix, s.nodes[1].iy, s.nodes[1].ox, s.nodes[1].oy].every((v) => v === 0));
  await T(page, () => window.__T.acts().setKind('smooth'));
  s = await T(page, () => window.__T.state());
  const n1 = s.nodes[1];
  const cross = n1.ix * n1.oy - n1.iy * n1.ox;
  check(3, 'Smooth brings them back in line', n1.kind === 'smooth' && Math.hypot(n1.ox, n1.oy) > 1 && Math.abs(cross) < 1e-6 && n1.ix * n1.ox + n1.iy * n1.oy < 0,
    `out (${r2(n1.ox)}, ${r2(n1.oy)}) in (${r2(n1.ix)}, ${r2(n1.iy)})`);

  // 4. Alt-drag one handle: the point turns sharp, the other handle stays.
  const before4 = s.nodes[1];
  const hOut = await T(page, () => window.__T.handleAt(1, 'out'));
  await page.keyboard.down('Alt');
  await page.mouse.move(hOut.x, hOut.y); await page.mouse.down();
  await page.mouse.move(hOut.x + 30, hOut.y + 40, { steps: 6 }); await page.mouse.up();
  await page.keyboard.up('Alt'); await sleep(150);
  s = await T(page, () => window.__T.state());
  check(4, 'Alt-drag one handle: the point is sharp, its other handle did not move, the dragged one did',
    s.nodes[1].kind === 'corner' && s.nodes[1].ix === before4.ix && s.nodes[1].iy === before4.iy
      && Math.hypot(s.nodes[1].ox - before4.ox, s.nodes[1].oy - before4.oy) > 20,
    `in (${r2(before4.ix)}, ${r2(before4.iy)}) -> (${r2(s.nodes[1].ix)}, ${r2(s.nodes[1].iy)})`);

  // 5. Click the line: a point is added there and chosen; Delete removes it.
  const lp = await T(page, () => window.__T.lineAt(0, 0.4));
  await page.mouse.click(lp.x, lp.y); await sleep(150);
  s = await T(page, () => window.__T.state());
  const added = s.nodes[1];
  const addedAt = await T(page, (n) => window.__T.w2s(n.x, n.y), added);
  check(5, 'click the line: a point is added on the curve under the click and chosen',
    s.nodes.length === 4 && s.selected === 1 && Math.hypot(addedAt.x - lp.x, addedAt.y - lp.y) < 3,
    `${s.nodes.length} points, chosen ${s.selected}, ${r2(Math.hypot(addedAt.x - lp.x, addedAt.y - lp.y))} px from the click`);
  await page.keyboard.press('Delete'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(5, 'Delete removes the chosen point', s.nodes.length === 3 && s.selected === null);

  // 6. Drag a point, Ctrl+Z puts it back, Ctrl+Shift+Z moves it again.
  const p2 = await T(page, () => window.__T.nodeAt(2));
  const before6 = s.nodes[2];
  await page.mouse.move(p2.x, p2.y); await page.mouse.down();
  await page.mouse.move(p2.x + 40, p2.y + 30, { steps: 6 }); await page.mouse.up(); await sleep(120);
  s = await T(page, () => window.__T.state());
  const moved = s.nodes[2];
  const movedOk = Math.hypot(moved.x - before6.x, moved.y - before6.y) > 20;
  await page.keyboard.press('Control+z'); await sleep(100);
  s = await T(page, () => window.__T.state());
  const back = s.nodes[2];
  await page.keyboard.press('Control+Shift+z'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(6, 'drag a point, Ctrl+Z: back where it was; Ctrl+Shift+Z: moved again',
    movedOk && back.x === before6.x && back.y === before6.y && s.nodes[2].x === moved.x && s.nodes[2].y === moved.y && s.nodes.length === 3,
    `moved ${movedOk}, back ${back.x === before6.x && back.y === before6.y}`);

  // 7. Esc with a point chosen lets go of it; the path stays.
  const pm = await T(page, () => window.__T.nodeAt(1));
  await page.mouse.click(pm.x, pm.y); await sleep(150);
  const chosen7 = (await T(page, () => window.__T.state())).selected;
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(7, 'Esc with a point chosen lets go of it and keeps the path', chosen7 === 1 && s.selected === null && s.nodes.length === 3 && !s.closed,
    `chosen ${chosen7} -> ${s.selected}, ${s.nodes.length} points`);

  // 8. Double-click on empty canvas: a 4th point, then the path is inked.
  const ink0 = await T(page, () => window.__T.layerHash());
  const D = at(0.7, 0.62);
  await page.mouse.click(D.x, D.y);
  const four = (await T(page, () => window.__T.state())).nodes.length;
  await page.mouse.click(D.x, D.y);
  await inked(page);
  const ink1 = await T(page, () => window.__T.layerHash());
  check(8, 'double-click on empty canvas: the path (4 points) is inked as one stroke', four === 4 && ink1.inked > ink0.inked && ink1.hash !== ink0.hash,
    `points before the 2nd click ${four}, inked px ${ink0.inked} -> ${ink1.inked}`);

  // 9. Three points, click the first: closed and still editable; Done inks it.
  const E = [at(0.25, 0.3), at(0.4, 0.25), at(0.35, 0.45)];
  for (const p of E) { await page.mouse.click(p.x, p.y); await sleep(450); }
  const e0 = await T(page, () => window.__T.nodeAt(0));
  await page.mouse.click(e0.x, e0.y); await sleep(200);
  s = await T(page, () => window.__T.state());
  const ink2 = await T(page, () => window.__T.layerHash());
  const e1 = await T(page, () => window.__T.nodeAt(1));
  await page.mouse.move(e1.x, e1.y); await page.mouse.down();
  await page.mouse.move(e1.x + 15, e1.y - 10, { steps: 4 }); await page.mouse.up(); await sleep(120);
  const s9 = await T(page, () => window.__T.state());
  check(9, 'click the first point: the shape closes, nothing is inked, and a point can still be dragged',
    s.closed && s.nodes.length === 3 && ink2.hash === ink1.hash && s9.closed && s9.nodes[1].x !== s.nodes[1].x,
    `closed ${s.closed}, inked unchanged ${ink2.hash === ink1.hash}`);
  await page.locator('.pen-path-bar .pen-path-done').click();
  await inked(page);
  const ink3 = await T(page, () => window.__T.layerHash());
  check(9, 'Done (the old bar\'s Ink it until the chip lands) inks the closed shape', ink3.inked > ink2.inked);

  // 14. A focused button: Enter presses that button only.
  for (const p of E) { await page.mouse.click(p.x + 200, p.y + 40); await sleep(450); }
  await page.locator('.pen-path-bar button', { hasText: 'Undo point' }).focus();
  await page.keyboard.press('Enter'); await sleep(200);
  s = await T(page, () => window.__T.state());
  const ink4 = await T(page, () => window.__T.layerHash());
  check(14, 'Enter on a focused bar button presses only that button (one path step back, no ink)',
    s.nodes.length === 2 && !s.inking && ink4.hash === ink3.hash, `${s.nodes.length} points`);
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(14, 'Esc on a focused button does not throw the path away', s.nodes.length === 2);
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(14, 'Esc with focus on the page throws it away', s.nodes.length === 0);

  // 15. 300 points by clicking; the 301st shows the toast and adds nothing.
  const step = Math.max(10, Math.min(12, (rect.w - 260) / 76));
  const x0 = rect.x + 130;
  const clicks = [];
  for (let row = 0; clicks.length < 300; row += 1) {
    for (let k = 0; k < 75 && clicks.length < 300; k += 1) {
      const kk = row % 2 ? 74 - k : k;
      clicks.push({ x: Math.round(x0 + kk * step), y: Math.round(rect.y + 110 + row * 36) });
    }
  }
  for (const p of clicks) await page.mouse.click(p.x, p.y);
  await sleep(150);
  const n300 = (await T(page, () => window.__T.state())).nodes.length;
  await page.mouse.click(Math.round(x0 + 30), Math.round(rect.y + 110 + 5 * 36 + 20)); await sleep(200);
  s = await T(page, () => window.__T.state());
  const toast = await T(page, () => window.__T.toast());
  check(15, '300 points by clicking; the 301st shows the toast and adds nothing',
    n300 === 300 && s.nodes.length === 300 && toast.includes("That's the most points one path can hold. Press Done."), `${n300} -> ${s.nodes.length}, toast "${toast}"`);
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(150);

  // 23. Zoom in, then three points: focus is off the button and Enter inks.
  const zoomIn = page.locator('.zoom-controls button[aria-label="Zoom in"]').first();
  await zoomIn.click(); await sleep(250);
  const focusedBefore = await T(page, () => document.activeElement?.tagName || '');
  for (const p of [at(0.35, 0.5), at(0.5, 0.35), at(0.62, 0.5)]) { await page.mouse.click(p.x, p.y); await sleep(450); }
  const focusedAfter = await T(page, () => document.activeElement?.tagName || '');
  const ink5 = await T(page, () => window.__T.layerHash());
  await page.keyboard.press('Enter');
  await inked(page);
  const ink6 = await T(page, () => window.__T.layerHash());
  check(23, 'after Zoom in, canvas presses take focus off the button and Enter inks the path',
    focusedBefore === 'BUTTON' && focusedAfter !== 'BUTTON' && ink6.inked > ink5.inked, `focus ${focusedBefore} -> ${focusedAfter}`);

  check('desk', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
}

// ---- room: items 10 and 31 --------------------------------------------------------

async function roomItems(server) {
  // 10. Nothing leaves A while the path is edited; Done sends one stroke.
  {
    const code = roomCode('PV');
    const a = await openStudio(server.base, `/join/${code}`, { viewport: { width: 1440, height: 900 } });
    const b = await openStudio(server.base, `/join/${code}`, { viewport: { width: 1440, height: 900 } });
    const { page } = a;
    const rect = await T(page, () => window.__T.rect());
    const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
    await penOn(page);
    const sent0 = drawOps(a.sent).length;
    await page.mouse.click(at(0.3, 0.5).x, at(0.3, 0.5).y); await sleep(450);
    const m = at(0.45, 0.35);
    await page.mouse.move(m.x, m.y); await page.mouse.down(); await page.mouse.move(m.x + 50, m.y, { steps: 5 }); await page.mouse.up(); await sleep(450);
    await page.mouse.click(at(0.6, 0.5).x, at(0.6, 0.5).y); await sleep(300);
    const h = await T(page, () => window.__T.handleAt(1, 'out'));
    await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(h.x + 20, h.y + 25, { steps: 4 }); await page.mouse.up(); await sleep(150);
    const lp = await T(page, () => window.__T.lineAt(1, 0.5));
    await page.mouse.click(lp.x, lp.y); await sleep(150);
    await page.keyboard.press('Delete'); await sleep(100);
    await page.keyboard.press('Control+z'); await sleep(100);
    await page.keyboard.press('Control+z'); await sleep(100);
    await page.keyboard.press('Control+Shift+z'); await sleep(300);
    const editing = drawOps(a.sent).length - sent0;
    const bBefore = await T(b.page, () => window.__T.displaySum());
    const bReceived0 = drawOps(b.received).length;
    await blur(page);
    await page.keyboard.press('Enter');
    await inked(page);
    await sleep(800);
    const ops = drawOps(a.sent).slice(sent0);
    const ids = [...new Set(ops.map((op) => op.strokeId))];
    check(10, 'no op leaves A while the path is edited (points, handles, insert, delete, undo, redo)', editing === 0, `${editing} draw ops`);
    check(10, 'on Done A sends one stroke: one strokeId, end: true on the last op only',
      ops.length > 0 && ids.length === 1 && ops[ops.length - 1].end === true && ops.slice(0, -1).every((op) => !op.end),
      `${ops.length} ops, ${ids.length} strokeIds`);
    const bOps = drawOps(b.received).slice(bReceived0);
    const bIds = [...new Set(bOps.map((op) => op.strokeId))];
    await until(async () => (await T(b.page, () => window.__T.displaySum())) !== bBefore, 'B to show the stroke', 10_000).catch(() => {});
    const bAfter = await T(b.page, () => window.__T.displaySum());
    check(10, 'B receives that one stroke (ending with end: true) and its canvas changes',
      bIds.length === 1 && bIds[0] === ids[0] && bOps[bOps.length - 1]?.end === true && bAfter !== bBefore, `${bOps.length} ops, ${bIds.length} strokeIds`);
    check(10, 'no page errors', a.errors.length === 0 && b.errors.length === 0, [...a.errors, ...b.errors].slice(0, 3).join(' | '));
  }

  // 31. A pinch mid-ink zooms A's view and the stroke still completes.
  {
    const code = roomCode('PW');
    const a = await openStudio(server.base, `/join/${code}`, { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false });
    const b = await openStudio(server.base, `/join/${code}`, { viewport: { width: 1440, height: 900 } });
    const { page, context } = a;
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id: id + 1, radiusX: 3, radiusY: 3, force: 0.5 })),
    });
    const rect = await T(page, () => window.__T.rect());
    const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
    await penOn(page);
    for (let i = 0; i < 45; i += 1) await page.keyboard.press(']'); // a big brush: a slower ink
    const zig = [0.25, 0.32, 0.39, 0.46, 0.53, 0.6, 0.67, 0.74, 0.81].map((fy, i) => at(i % 2 ? 0.9 : 0.1, fy));
    for (const p of zig) {
      await page.touchscreen.tap(p.x, p.y); await sleep(450);
    }
    const nodes = (await T(page, () => window.__T.state())).nodes.length;
    const sent0 = drawOps(a.sent).length;
    const recv0 = drawOps(b.received).length;
    const scale0 = await T(page, () => window.__T.viewRef().scale);
    // A slow device, so the ink is still going while both fingers are down.
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await T(page, () => window.__T.enter());
    const c = at(0.5, 0.45);
    await touch('touchStart', [[c.x - 60, c.y]]); await sleep(20);
    await touch('touchStart', [[c.x - 60, c.y], [c.x + 60, c.y]]); await sleep(30);
    const inkingAtPinch = (await T(page, () => window.__T.state())).inking;
    for (let i = 1; i <= 8; i += 1) { await touch('touchMove', [[c.x - 60 - i * 12, c.y], [c.x + 60 + i * 12, c.y]]); await sleep(16); }
    const stillInking = (await T(page, () => window.__T.state())).inking;
    await touch('touchEnd', []); await sleep(50);
    await inked(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await sleep(800);
    const scale1 = await T(page, () => window.__T.viewRef().scale);
    const ops = drawOps(a.sent).slice(sent0);
    const ids = [...new Set(ops.map((op) => op.strokeId))];
    const bOps = drawOps(b.received).slice(recv0);
    const bIds = [...new Set(bOps.map((op) => op.strokeId))];
    const toast = await T(page, () => window.__T.toast());
    check(31, 'both fingers landed and moved while the path was inking, and the ink kept going through the pinch', nodes === 9 && inkingAtPinch && stillInking, `${nodes} points, inking at pinch ${inkingAtPinch}, after ${stillInking}`);
    check(31, "A's view zoomed", scale1 > scale0 * 1.2, `scale ${r2(scale0)} -> ${r2(scale1)}`);
    check(31, 'the stroke completed: one strokeId from A ending with end: true, no "stopped part way" toast',
      ids.length === 1 && ops[ops.length - 1]?.end === true && !toast.includes('stopped part way'), `${ops.length} ops`);
    check(31, 'B received one strokeId ending with end: true', bIds.length === 1 && bIds[0] === ids[0] && bOps[bOps.length - 1]?.end === true, `${bOps.length} ops`);
    check(31, 'no page errors', a.errors.length === 0 && b.errors.length === 0, [...a.errors, ...b.errors].slice(0, 3).join(' | '));
  }
}

// ---- ink: item 30 -----------------------------------------------------------------

const INK_SIZES = [
  { name: '1440', options: { viewport: { width: 1440, height: 900 } }, touch: false },
  { name: '375', options: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true }, touch: true },
];

async function chooseWatercolor120(page, size) {
  if (size.touch) {
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(500);
    await page.locator('.tool-section .brush-chip', { hasText: 'Watercolor' }).first().tap(); await sleep(200);
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(500);
  } else {
    await page.locator('.tool-section .brush-chip', { hasText: 'Watercolor' }).first().click(); await sleep(150);
  }
  await blur(page);
  for (let i = 0; i < 45; i += 1) await page.keyboard.press(']');
  const settings = await T(page, () => {
    const ref = window.__T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c);
    return { brush: ref.current.brush, size: ref.current.size };
  });
  return settings;
}

// A 6-point zigzag. On the phone it keeps to the top band of the canvas: the
// pen bar and the zoom pill sit over the lower half of /draw's 375 x 667 canvas.
function polyline(rect, touch) {
  const cx = rect.x + rect.w / 2;
  const cy = touch ? rect.y + 62 : rect.y + rect.h * 0.5;
  const dx = touch ? 55 : 100;
  const dy = touch ? 40 : 120;
  return [0, 1, 2, 3, 4, 5].map((i) => ({ x: Math.round(cx - 2.5 * dx + i * dx), y: Math.round(cy + (i % 2 ? -dy : dy)) }));
}

async function placePoints(page, poly, touch) {
  for (const p of poly) {
    if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
    await sleep(450);
  }
}

async function inkItems(server, baseServer) {
  for (const size of INK_SIZES) {
    // Freehand: the same polyline painted with the same brush at 4x CPU.
    let freehandMax = null;
    {
      const { page, context } = await openStudio(server.base, '/draw', size.options);
      const set = await chooseWatercolor120(page, size);
      const rect = await T(page, () => window.__T.rect());
      const poly = polyline(rect, size.touch);
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await T(page, () => { window.__lt.length = 0; });
      if (size.touch) {
        const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 })) });
        await touch('touchStart', [[poly[0].x, poly[0].y]]);
        for (let i = 1; i < poly.length; i += 1) {
          for (let k = 1; k <= 40; k += 1) {
            await touch('touchMove', [[poly[i - 1].x + ((poly[i].x - poly[i - 1].x) * k) / 40, poly[i - 1].y + ((poly[i].y - poly[i - 1].y) * k) / 40]]);
          }
        }
        await touch('touchEnd', []);
      } else {
        await page.mouse.move(poly[0].x, poly[0].y);
        await page.mouse.down();
        for (let i = 1; i < poly.length; i += 1) await page.mouse.move(poly[i].x, poly[i].y, { steps: 40 });
        await page.mouse.up();
      }
      await sleep(1500);
      freehandMax = await T(page, () => Math.max(0, ...window.__lt));
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      check(30, `${size.name}: brush is Watercolor at size 120`, set.brush === 'watercolor' && set.size === 120, `${set.brush} ${set.size}`);
      await context.close();
    }
    // The pen path: same polyline, Enter, 4x CPU while inking.
    let penHash = null;
    {
      const { page, context, errors } = await openStudio(server.base, '/draw', size.options);
      await chooseWatercolor120(page, size);
      await penOn(page);
      const rect = await T(page, () => window.__T.rect());
      const poly = polyline(rect, size.touch);
      await placePoints(page, poly, size.touch);
      const nodes = (await T(page, () => window.__T.state())).nodes.length;
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await T(page, () => { window.__lt.length = 0; window.__rnd = Math.random; Math.random = () => 0.4242; });
      await T(page, () => window.__T.enter());
      const inkingNow = await T(page, () => ({ inking: Boolean(window.__T.penRef().inking), samples: window.__T.penRef().inking?.points.length || 0 }));
      await T(page, () => { Math.random = window.__rnd; });
      await inked(page);
      await sleep(1500);
      const penMax = await T(page, () => Math.max(0, ...window.__lt));
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      penHash = (await T(page, () => window.__T.layerHash()));
      check(30, `${size.name}: Done starts inking in slices (penUi.inking; the chip's "Inking…" lands in step 7)`, nodes === 6 && inkingNow.inking, `${nodes} points, ${inkingNow.samples} samples`);
      check(30, `${size.name}: no long task while inking is longer than the freehand line's longest + 50 ms (4x CPU)`,
        freehandMax != null && penMax <= freehandMax + 50, `pen longest ${Math.round(penMax)} ms, freehand longest ${Math.round(freehandMax)} ms`);
      check(30, `${size.name}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
      await context.close();
    }
    // The branch point's synchronous replay of the same path: same pixels.
    if (baseServer) {
      const { page, context } = await openStudio(baseServer.base, '/draw', size.options);
      await chooseWatercolor120(page, size);
      await blur(page);
      await page.keyboard.press('p'); await sleep(200);
      const rect = await T(page, () => window.__T.rect());
      const poly = polyline(rect, size.touch);
      await placePoints(page, poly, size.touch);
      await T(page, () => { window.__rnd = Math.random; Math.random = () => 0.4242; });
      await T(page, () => window.__T.enter());
      await T(page, () => { Math.random = window.__rnd; });
      await until(() => T(page, () => window.__T.penRef().nodes.length === 0), 'the base ink', 30_000);
      await sleep(1500);
      const baseHash = await T(page, () => window.__T.layerHash());
      check(30, `${size.name}: the inked pixels equal the branch point's synchronous replay of the same path`,
        baseHash.hash === penHash.hash && baseHash.inked > 0, `sliced ${penHash.hash} (${penHash.inked} px), synchronous ${baseHash.hash} (${baseHash.inked} px)`);
      await context.close();
    }
  }
}

// ---- rot: item 35 -------------------------------------------------------------------

async function rotItems(server) {
  const { page, errors } = await openStudio(server.base, `/join/${roomCode('PR')}`, { viewport: { width: 1440, height: 900 } });
  await T(page, () => { window.__T.viewRef().rot = Math.PI / 6; window.__T.penRef().dirty = true; });
  await sleep(200);
  const rect = await T(page, () => window.__T.rect());
  const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
  await penOn(page);
  for (const p of [at(0.35, 0.5), at(0.5, 0.4), at(0.62, 0.52)]) { await page.mouse.click(p.x, p.y); await sleep(450); }
  const mid = await T(page, () => window.__T.nodeAt(1));
  await page.mouse.click(mid.x, mid.y); await sleep(150);
  const chosen = (await T(page, () => window.__T.state())).selected;
  const s0 = await T(page, () => window.__T.nodeAt(1));
  await page.keyboard.press('ArrowRight'); await sleep(60);
  const s1 = await T(page, () => window.__T.nodeAt(1));
  await page.keyboard.press('Shift+ArrowRight'); await sleep(60);
  const s2 = await T(page, () => window.__T.nodeAt(1));
  await page.keyboard.press('ArrowUp'); await sleep(60);
  const s3 = await T(page, () => window.__T.nodeAt(1));
  const rot = await T(page, () => window.__T.viewRef().rot);
  const near = (v, w) => Math.abs(v - w) < 1e-6;
  check(35, 'rotated view (30°): Right moves the chosen point 1 px right on screen, Shift+Right 10 px, Up 1 px up',
    chosen === 1 && near(rot, Math.PI / 6) && near(s1.x - s0.x, 1) && near(s1.y - s0.y, 0) && near(s2.x - s1.x, 10) && near(s2.y - s1.y, 0)
      && near(s3.x - s2.x, 0) && near(s3.y - s2.y, -1),
    `d1 (${r2(s1.x - s0.x)}, ${r2(s1.y - s0.y)}) d10 (${r2(s2.x - s1.x)}, ${r2(s2.y - s1.y)}) up (${r2(s3.x - s2.x)}, ${r2(s3.y - s2.y)})`);
  const past = (await T(page, () => window.__T.state())).past;
  await page.keyboard.press('Control+z'); await sleep(60);
  const s4 = await T(page, () => window.__T.nodeAt(1));
  check(35, 'a nudge is one path step: Ctrl+Z takes the last one back', near(s4.x - s2.x, 0) && near(s4.y - s2.y, 0) && past >= 3);
  check(35, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
}

// ---- run --------------------------------------------------------------------------------

try {
  const runtime = await buildRuntime('rt', ROOT);
  const server = await startServer(runtime);
  let baseServer = null;
  if (want('ink')) baseServer = await startServer(await buildRuntime('base-rt', baseTree()));
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, headless: true } : { headless: true });
  if (want('desk')) await deskItems(server);
  if (want('room')) await roomItems(server);
  if (want('ink')) await inkItems(server, baseServer);
  if (want('rot')) await rotItems(server);
} catch (error) {
  check(0, `the run itself: ${error && error.stack ? error.stack.split('\n').slice(0, 4).join(' / ') : error}`, false);
} finally {
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed.`);
  if (!flags.keep) rmSync(TMP, { recursive: true, force: true });
  else console.log(`kept ${TMP}`);
  process.exitCode = failed.length ? 1 : 0;
}
