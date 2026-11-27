/* eslint-env node */
/* global document, window, localStorage, KeyboardEvent, getComputedStyle, requestAnimationFrame, MutationObserver, MessagePort, performance, PopStateEvent */
// The pen path tool in a real browser: the Playwright checklist of the pen
// path spec, section 10.3.
//
//   desk  1440 x 900, anonymous /draw: items 1 to 9, 14, 15 and 23, with the
//         chip and the tips (item 8: they fade after the first ink and stay
//         gone after a reload; then the one editing line, once)
//   chip  items 16 (the tips' wording per tier) and 17 at 375 x 667, 390 x
//         844 (touch), 1024 x 768 (touch, tablet) and 1440 x 900; item 34
//         (the chip never moves under the next click, and a click while it
//         settles reaches the canvas); no horizontal scroll; reduced motion
//         drops the fades. (Items 32 and 33, every compact size of the
//         bug batch's check, are view-and-shapes-verify.mjs penbar.)
//   room  two contexts in one room: items 10 and 31
//   ink   inking in slices, item 30 (1440 and 375 x 667 touch): the longest
//         task while inking against the same polyline painted freehand, at
//         4x CPU (medians of three runs each), and the inked pixels against
//         the synchronous replay of the branch point (built from
//         `git archive <base>`, default 8ebb836)
//   rot   item 35: arrow keys in a rotated room view
//   undo  undo that understands the path (step 8): items 11 and 12 in a room,
//         13, 24 to 27 in /draw at 1440 (25 also at 375 with the Actions
//         Redo), 21 at 375 (the quick bar Undo mid-path)
//   touch the touch entry points (step 9): item 16 at 375 x 667, 390 x 844
//         and 1024 x 768 touch (Size pill, Draw with, Pen path, the Paint
//         button's Pen, the taper box, Freehand; the eight-item quick bar at
//         360 px), 18, 19, 20 and 28 at 375, 36 (a tap that chooses a point
//         never presses the chip it grows), 37 (the chrome-row dock on a
//         cramped /draw band), 38 (a room note without data-pen-avoid, and
//         one that grows), 39 (a point under the tips fades them), 40 (a
//         frame through the freed bottom row: the chosen-point chip stays
//         in the row, never over a point), 41 (a quick Done right after the
//         chip changed around it), 42 (a room's theme vote card clear of
//         the docked chip), 43 (the chip drawn over a room's ambient chat
//         lines), 44 (a landscape phone's tips in the bottom row, out of
//         the band), 45 (the narrow chosen-point chip; with no room in the
//         row it splits, its point tray over the quick bar's left end,
//         Undo and Chat uncovered, a tap on Undo's spot never inks), 46
//         (a tablet's chip clear of a room's vote card), 47 (the dock
//         stays put with the reactions menu left open), 48 (a room's
//         vote card lifted when pen mode turns on, not at the first
//         point), 49 (a room's chat lines start above the pen tips), 22
//         (finger-paint room), 29
//         (tablet: a lone finger after a stylus)
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/<short> node scripts/pen-path-verify.mjs [desk,chip,room,ink,rot,undo,touch] [--base=<rev>] [--keep] [--shots=<dir>]
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file: no account service, no paid APIs), starts server.js on
// ports the OS hands out with a scratch DATA_DIR and every account and paid
// setting empty, and drives Chromium (CHROME=<path> picks another browser).
// Nothing is written into the repository. Keep TMPDIR short: Chrome aborts
// with "Socket path too long" under a long one.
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
  // The Done / Cancel chip and the tips (the tool rail has its own unrelated
  // .pen-hint paragraph, so the tips are looked up inside the canvas).
  T.box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom }; };
  T.chip = () => {
    const el = document.querySelector('.canvas-paper .pen-chip');
    if (!el) return null;
    return {
      box: T.box(el),
      where: el.dataset.where,
      base: T.penRef().chipAt?.base || null,
      settling: el.classList.contains('is-settling'),
      busy: el.getAttribute('aria-busy'),
      opacity: getComputedStyle(el).opacity,
      transition: getComputedStyle(el).transitionDuration,
      buttons: [...el.querySelectorAll('button')].map((b) => ({
        label: (b.getAttribute('aria-label') || b.textContent).trim(),
        text: b.textContent.trim(),
        title: b.title,
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.disabled,
        box: T.box(b),
      })),
    };
  };
  T.hint = () => {
    const el = document.querySelector('.canvas-paper .pen-hint');
    if (!el) return null;
    return {
      box: T.box(el),
      text: el.textContent.replace(/\s+/g, ' ').trim(),
      done: el.querySelectorAll('li.is-done').length,
      steps: [...el.querySelectorAll('li')].map((li) => li.classList.contains('is-done')),
      gone: el.classList.contains('is-gone'),
      transition: getComputedStyle(el).transitionDuration,
    };
  };
  // Every toast shown from now on, in order (the toast element's text when it
  // appears or changes).
  T.watchToasts = () => {
    window.__toasts = [];
    let last = '';
    const look = () => {
      const text = document.querySelector('.save-toast')?.textContent || '';
      if (text && text !== last) window.__toasts.push(text);
      last = text;
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
  };
  T.toasts = () => window.__toasts || [];
  // Alpha summed over every layer at a document point.
  T.alphaAt = (x, y) => T.layers().reduce((sum, layer) => sum + layer.canvas.getContext('2d').getImageData(Math.round(x), Math.round(y), 1, 1).data[3], 0);
  T.history = () => {
    T._hist = T._hist || T.findRef((c) => Array.isArray(c) && c.length > 0 && c[0] && typeof c[0] === 'object' && 'sharedMark' in c[0]);
    return T._hist ? T._hist.current.length : null;
  };
  // isExportingVideoRef: three hooks before roomBotsRef (whose value carries
  // blockUndo), after the export's boolean state.
  T.exportingRef = () => {
    const el = document.querySelector('.overlay-canvas');
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    for (let fiber = el[key]; fiber; fiber = fiber.return) {
      const hooks = [];
      for (let hook = fiber.memoizedState, n = 0; hook && n < 20000; hook = hook.next, n += 1) hooks.push(hook.memoizedState);
      for (let i = 3; i < hooks.length; i += 1) {
        const bots = hooks[i];
        const cand = hooks[i - 3];
        if (bots && typeof bots === 'object' && 'current' in bots && typeof bots.current?.blockUndo === 'function'
          && cand && typeof cand === 'object' && 'current' in cand && typeof cand.current === 'boolean'
          && hooks[i - 1] && Array.isArray(hooks[i - 1].current)) return cand;
      }
    }
    return null;
  };
  T.tips = () => { try { return JSON.parse(localStorage.getItem('happypaint:input-prefs:v1') || '{}').penTips; } catch { return undefined; } };
  // Overlap (px^2) of the chip and the tips with each other and the chrome,
  // whether each is inside the viewport with 8px margins, horizontal scroll.
  // Chrome hidden with visibility: hidden (the phone tier's zoom pill and
  // reactions button while the chip is docked over them) is not there.
  T.layout = () => {
    const rect = (sel) => { const el = document.querySelector(sel); if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom } : null; };
    const chip = rect('.canvas-paper .pen-chip');
    const hint = rect('.canvas-paper .pen-hint');
    const overlap = (a, b) => (a && b ? Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) : 0);
    const hits = {};
    for (const sel of ['.zoom-controls', '.mobile-quickbar', '.reaction-picker', '.studio-rooms-fab', '.cc-pill', '.undo-fab']) {
      const other = rect(sel);
      const n = Math.round(overlap(chip, other) + overlap(hint, other));
      if (n) hits[sel] = n;
    }
    if (overlap(chip, hint)) hits['chip/tips'] = Math.round(overlap(chip, hint));
    const vw = window.innerWidth; const vh = window.innerHeight;
    const inside = (r) => !r || (r.x0 >= 8 && r.y0 >= 8 && r.x1 <= vw - 8 && r.y1 <= vh - 8);
    return { chip, hint, hits, inside: inside(chip) && inside(hint), hscroll: document.documentElement.scrollWidth > vw };
  };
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
  await sleep(350);
  let hint = await T(page, () => window.__T.hint());
  let chip = await T(page, () => window.__T.chip());
  check(1, 'the tips tick steps 1 and 2 (a point landed, a handle was pulled), not 3',
    hint && hint.text.includes('Click to add points') && hint.steps.join() === 'true,true,false', hint ? `"${hint.text}" ${hint.steps}` : 'no tips');
  const inCanvas = (b) => b && b.x0 >= rect.x + 8 - 0.5 && b.y0 >= rect.y + 8 - 0.5 && b.x1 <= rect.x + rect.w - 8 + 0.5 && b.y1 <= rect.y + rect.h - 8 + 0.5;
  check(1, 'the chip reads Cancel, ✓ Done, sits beside the path (above or below it, not docked) and inside the canvas',
    chip && chip.buttons.map((b) => b.text).join('|') === 'Cancel|✓ Done' && ['above', 'below'].includes(chip.base) && inCanvas(chip.box),
    chip ? `${chip.buttons.map((b) => b.text).join('|')}, ${chip.base}, ${JSON.stringify(chip.box)}` : 'no chip');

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
  await sleep(350); // past the chip's settling, if it moved
  chip = await T(page, () => window.__T.chip());
  const labels3 = chip ? chip.buttons.map((b) => b.label).join('|') : '';
  check(3, 'the chip shows Sharp, Smooth, the bin, ✕ and ✓ Done, Smooth pressed, with the Alt-click titles',
    labels3 === 'Sharp|Smooth|Delete point|Cancel path|✓ Done' && chip.buttons[1].pressed === 'true' && chip.buttons[0].pressed === 'false'
      && chip.buttons[0].title === 'Sharp corner (Alt-click a point)' && chip.buttons[1].title === 'Smooth curve (Alt-click a point)'
      && chip.buttons[2].title === 'Delete point (Delete)' && chip.buttons[3].title === 'Throw this path away (Esc)'
      && chip.buttons[4].title === 'Ink it with your brush (Enter or double-click)',
    labels3);
  await page.locator('.canvas-paper .pen-chip button', { hasText: 'Sharp' }).click(); await sleep(120);
  s = await T(page, () => window.__T.state());
  const focus3 = await T(page, () => document.activeElement?.tagName || '');
  check(3, 'Sharp drops both handles', s.nodes[1].kind === 'corner' && [s.nodes[1].ix, s.nodes[1].iy, s.nodes[1].ox, s.nodes[1].oy].every((v) => v === 0));
  check(3, 'a pointer click on a chip button hands the keyboard back (the button is not left focused)', focus3 !== 'BUTTON', `focus on ${focus3}`);
  await page.locator('.canvas-paper .pen-chip button', { hasText: 'Smooth' }).click(); await sleep(120);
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
  await page.mouse.move(p2.x + 40, p2.y + 30, { steps: 6 }); await sleep(200);
  const dragging = await T(page, () => { const el = document.querySelector('.canvas-paper .pen-chip'); return el && { opacity: getComputedStyle(el).opacity, events: getComputedStyle(el).pointerEvents }; });
  await page.mouse.up(); await sleep(250);
  const released = await T(page, () => getComputedStyle(document.querySelector('.canvas-paper .pen-chip')).opacity);
  check(6, 'the chip fades out (and lets presses through) while a point is dragged, and comes back on release',
    dragging && dragging.opacity === '0' && dragging.events === 'none' && released === '1', `${JSON.stringify(dragging)} -> ${released}`);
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
  const fading = await T(page, () => window.__T.hint());
  await sleep(600);
  const faded = await T(page, () => window.__T.hint());
  const tips8 = await T(page, () => window.__T.tips());
  check(8, 'after the first ink the tips tick step 3 and fade (400 ms), then go, and penTips becomes 1',
    fading && fading.gone && fading.steps[2] === true && !faded && tips8 === 1,
    `fading ${fading ? `${fading.steps} gone ${fading.gone}` : 'already gone'}, after ${faded ? faded.text : 'gone'}, penTips ${tips8}`);

  // 9. Three points, click the first: closed and still editable; Done inks it.
  const E = [at(0.25, 0.3), at(0.4, 0.25), at(0.35, 0.45)];
  await page.mouse.click(E[0].x, E[0].y); await sleep(450);
  const tipsOne = await T(page, () => window.__T.hint());
  for (const p of E.slice(1)) { await page.mouse.click(p.x, p.y); await sleep(450); }
  hint = await T(page, () => window.__T.hint());
  check(8, 'the next path: no tips at 1 point, then the one editing line at 2 or more',
    !tipsOne && hint && hint.text.startsWith('Click a point to change it. Click the line to add one.'), hint ? hint.text : 'no tips');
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
  await sleep(350);
  await page.locator('.canvas-paper .pen-chip .pen-chip-done').click();
  await inked(page);
  const ink3 = await T(page, () => window.__T.layerHash());
  check(9, 'the chip\'s ✓ Done inks the closed shape', ink3.inked > ink2.inked);
  check(8, 'inking the next path ends the editing line too (penTips 2)', (await T(page, () => window.__T.tips())) === 2 && !(await T(page, () => window.__T.hint())));

  // 14. A focused chip button: Enter presses that button only.
  for (const p of E) { await page.mouse.click(p.x + 200, p.y + 40); await sleep(450); }
  const m14 = await T(page, () => window.__T.nodeAt(1));
  await page.mouse.click(m14.x, m14.y); await sleep(400);
  await page.locator('.canvas-paper .pen-chip button', { hasText: 'Smooth' }).focus();
  await page.keyboard.press('Enter'); await sleep(200);
  s = await T(page, () => window.__T.state());
  const ink4 = await T(page, () => window.__T.layerHash());
  const focus14 = await T(page, () => document.activeElement?.textContent?.trim() || '');
  check(14, 'Enter on a focused chip button presses only that button (the chosen point turns smooth, no ink, focus stays)',
    s.nodes.length === 3 && s.nodes[1].kind === 'smooth' && s.selected === 1 && !s.inking && ink4.hash === ink3.hash && focus14 === 'Smooth',
    `${s.nodes.length} points, kind ${s.nodes[1].kind}, focus "${focus14}"`);
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(14, 'Esc on a focused button neither lets go of the point nor throws the path away', s.nodes.length === 3 && s.selected === 1);
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  const kept14 = s.nodes.length === 3 && s.selected === null;
  await page.keyboard.press('Escape'); await sleep(100);
  s = await T(page, () => window.__T.state());
  check(14, 'with focus on the page, Esc lets go of the point, then Esc throws the path away', kept14 && s.nodes.length === 0);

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

  // 8 (cont.). The tips do not come back after a reload.
  await page.reload({ waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
  await sleep(1000);
  await page.evaluate(IN_PAGE);
  await penOn(page);
  for (const p of [at(0.35, 0.5), at(0.5, 0.35)]) { await page.mouse.click(p.x, p.y); await sleep(450); }
  const afterReload = await T(page, () => ({ hint: window.__T.hint(), tips: window.__T.tips(), n: window.__T.state().nodes.length }));
  check(8, 'after a reload no tips come back (penTips 2 kept in happypaint:input-prefs:v1)', afterReload.n === 2 && !afterReload.hint && afterReload.tips === 2,
    `${afterReload.n} points, tips ${afterReload.hint ? afterReload.hint.text : 'none'}, penTips ${afterReload.tips}`);
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(100);

  // 8 (cont., fix round 2, D11). At penTips 1, choosing the only point of a
  // 1-point path (the editing line is not on show yet: it appears at 2
  // points) leaves stage 1 for later; the line shows at 2 points and a
  // choose then ends it.
  await page.evaluate(() => {
    const key = 'happypaint:input-prefs:v1';
    const prefs = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...prefs, penTips: 1 }));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
  await sleep(1000);
  await page.evaluate(IN_PAGE);
  await penOn(page);
  const lone = at(0.4, 0.4);
  await page.mouse.click(lone.x, lone.y); await sleep(500);
  await page.mouse.click(lone.x, lone.y); await sleep(500); // the only point: chosen
  const t1 = await T(page, () => ({ hint: window.__T.hint(), tips: window.__T.tips(), chosen: window.__T.state().selected }));
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(250); // let go of the point
  const second = at(0.55, 0.3);
  await page.mouse.click(second.x, second.y); await sleep(500);
  const t2 = await T(page, () => ({ hint: window.__T.hint(), tips: window.__T.tips(), n: window.__T.state().nodes.length }));
  await page.mouse.click(second.x, second.y); await sleep(500); // chosen, with the line on show
  const t3 = await T(page, () => ({ hint: window.__T.hint(), tips: window.__T.tips(), chosen: window.__T.state().selected }));
  check(8, 'penTips 1: choosing the only point of a 1-point path keeps the editing line for later; it shows at 2 points, and a choose then ends it (penTips 2)',
    t1.chosen === 0 && !t1.hint && t1.tips === 1 && t2.n === 2 && t2.hint && t2.hint.text.startsWith('Click a point to change it') && t2.tips === 1
    && t3.chosen === 1 && t3.tips === 2 && !t3.hint,
    `1 point chosen ${t1.chosen}: tips ${t1.hint ? t1.hint.text : 'none'}, penTips ${t1.tips}; at ${t2.n} points ${t2.hint ? t2.hint.text : 'none'}, penTips ${t2.tips}; chosen ${t3.chosen}: penTips ${t3.tips}, tips ${t3.hint ? t3.hint.text : 'none'}`);
  await blur(page);
  await page.keyboard.press('Escape'); await sleep(100);
  await page.keyboard.press('Escape'); await sleep(100);

  check('desk', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
}

// ---- chip: items 16 and 17 at four sizes, and 34 --------------------------------------

const CHIP_SIZES = [
  { name: '375x667', options: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true }, touch: true },
  { name: '390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, touch: true },
  { name: '1024x768 touch', options: { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false }, touch: true },
  { name: '1440x900', options: { viewport: { width: 1440, height: 900 } }, touch: false },
];

async function chipItems(server) {
  for (const size of CHIP_SIZES) {
    const { page, errors } = await openStudio(server.base, '/draw', size.options);
    const tier = await T(page, () => document.querySelector('.studio-shell')?.dataset.layout);
    const rect = await T(page, () => window.__T.rect());
    const press = async (p) => { if (size.touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y); };
    await penOn(page);
    // 16. The tips speak the tier's language. (The brush menu's "Draw with"
    // row and the Paint button's "Pen" are step 9.)
    const hint16 = await T(page, () => window.__T.hint());
    const verb = tier === 'desktop' ? 'Click' : 'Tap';
    check(16, `${size.name} (${tier}): pen mode on, the tips say "${verb} to add points"`,
      hint16 && hint16.text.startsWith(`1${verb} to add points`) && hint16.text.includes('2Drag to curve') && hint16.text.includes('3Done to ink it'), hint16 ? hint16.text : 'no tips');
    const motion = await T(page, () => ({ hint: window.__T.hint()?.transition }));
    // 17. Three taps, three sharp points; tap the middle one: the chip with
    // the point tools is on screen with 8px margins, clear of the chrome.
    const pts = [
      { x: rect.x + rect.w * 0.25, y: rect.y + 80 },
      { x: rect.x + rect.w * 0.5, y: rect.y + 45 },
      { x: rect.x + rect.w * 0.75, y: rect.y + 80 },
    ].map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    for (const p of pts) { await press(p); await sleep(450); }
    let st = await T(page, () => window.__T.state());
    check(17, `${size.name}: three ${size.touch ? 'taps' : 'clicks'}, three sharp points`, st.nodes.length === 3 && st.nodes.every((n) => n.kind === 'corner'), `${st.nodes.length} points`);
    await sleep(350);
    const lay0 = await T(page, () => window.__T.layout());
    const chip0 = await T(page, () => window.__T.chip());
    check(17, `${size.name}: Cancel, ✓ Done on screen inside 8px margins, clear of the tips and the chrome, no horizontal scroll`,
      chip0 && chip0.buttons.map((b) => b.text).join('|') === 'Cancel|✓ Done' && lay0.inside && !Object.keys(lay0.hits).length && !lay0.hscroll,
      `${chip0 ? chip0.base : 'no chip'} ${JSON.stringify(lay0.chip)} ${JSON.stringify(lay0.hits)}`);
    await press(pts[1]); await sleep(450);
    st = await T(page, () => window.__T.state());
    const lay1 = await T(page, () => window.__T.layout());
    const chip1 = await T(page, () => window.__T.chip());
    const buttons1 = chip1 ? chip1.buttons.map((b) => b.label).join('|') : '';
    check(17, `${size.name}: tap the middle point: it is chosen; the chip with Sharp, Smooth, the bin, ✕, ✓ Done is fully on screen (8px margins), not under the quick bar or the tips`,
      st.selected === 1 && buttons1 === 'Sharp|Smooth|Delete point|Cancel path|✓ Done' && lay1.inside && !Object.keys(lay1.hits).length && !lay1.hscroll,
      `chosen ${st.selected}, [${buttons1}] ${JSON.stringify(lay1.chip)} ${JSON.stringify(lay1.hits)}`);
    const sizes = chip1 ? chip1.buttons.map((b) => Math.round(b.box.y1 - b.box.y0)) : [];
    const want = tier === 'desktop' ? 36 : 44;
    check(17, `${size.name}: chip buttons are ${want}px tall on this tier`, sizes.length === 5 && sizes.every((h) => h === want), sizes.join(','));
    check(17, `${size.name}: the fades are on (chip 120 ms, tips 400 ms) without reduced motion`, chip1?.transition === '0.12s' && motion.hint === '0.4s', `${chip1?.transition} / ${motion.hint}`);
    if (size.name === '375x667') await page.screenshot({ path: join(TMP, 'shot-375-chosen.png') }).catch(() => {});
    check(17, `${size.name}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // Reduced motion drops the fades.
  {
    const { page } = await openStudio(server.base, '/draw', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
    const rect = await T(page, () => window.__T.rect());
    await penOn(page);
    await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.3), Math.round(rect.y + 80)); await sleep(450);
    const chip = await T(page, () => window.__T.chip());
    const hint = await T(page, () => window.__T.hint());
    // (The site's own reduced-motion rule turns every duration to 1e-06s.)
    const none = (d) => typeof d === 'string' && parseFloat(d) < 0.01;
    check(17, 'reduced motion: no fade on the chip or the tips', none(chip?.transition) && none(hint?.transition), `${chip?.transition} / ${hint?.transition}`);
    // A tap on the tips' words reaches the canvas under them (a point goes
    // there), and the ✕ takes a 44 px target (fix round 1, D4).
    const pill = hint.box;
    const words = { x: Math.round(pill.x0 + (pill.x1 - pill.x0) * 0.3), y: Math.round((pill.y0 + pill.y1) / 2) };
    const under = await T(page, (p) => { const e = document.elementFromPoint(p.x, p.y); return e ? `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}` : null; }, words);
    await page.touchscreen.tap(words.x, words.y); await sleep(450);
    const through = (await T(page, () => window.__T.state())).nodes.length;
    const xTarget = await T(page, () => {
      const b = document.querySelector('.canvas-paper .pen-hint button[aria-label="Hide tips"]').getBoundingClientRect();
      const cx = b.left + b.width / 2; const cy = b.top + b.height / 2;
      return [[cx - 19, cy], [cx + 19, cy], [cx, cy - 19], [cx, cy + 19]].every(([x, y]) => document.elementFromPoint(x, y)?.closest?.('button[aria-label="Hide tips"]'));
    });
    check(17, 'phone: a tap on the tips\' words places a point under them; the tips\' ✕ answers 19 px out from its centre (a 44 px target)',
      under?.startsWith('canvas.') && through === 2 && xTarget, `under the words: ${under}; points ${through}; 44 px ✕ ${xTarget}`);
    await page.locator('.mobile-quickbar .qb-undo').tap(); await sleep(250); // back to one point
    // The tips' ✕: the three steps give way to the editing line (shown from
    // the second point), whose ✕ ends the tips.
    await page.locator('.canvas-paper .pen-hint button[aria-label="Hide tips"]').tap(); await sleep(150);
    const hidden1 = { hint: await T(page, () => window.__T.hint()), tips: await T(page, () => window.__T.tips()) };
    await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.7), Math.round(rect.y + 80)); await sleep(450);
    const line = await T(page, () => window.__T.hint());
    await page.locator('.canvas-paper .pen-hint button[aria-label="Hide tips"]').tap(); await sleep(150);
    const hidden2 = { hint: await T(page, () => window.__T.hint()), tips: await T(page, () => window.__T.tips()) };
    check(8, 'phone: ✕ on the three steps moves on (penTips 1); at 2 points the editing line says Tap; its ✕ ends the tips (penTips 2)',
      !hidden1.hint && hidden1.tips === 1 && line && line.text.startsWith('Tap a point to change it. Tap the line to add one.') && !hidden2.hint && hidden2.tips === 2,
      `after ✕ ${hidden1.hint ? hidden1.hint.text : 'none'} (${hidden1.tips}); line "${line ? line.text : 'none'}"; after ✕ ${hidden2.hint ? 'still there' : 'none'} (${hidden2.tips})`);
    await page.context().close();
  }

  // 34. Desktop: points steadily upward 40 px apart, then round a circle: the
  // chip never sits under the next click; a click while it settles (300 ms
  // after it arrives or moves) lands on the canvas, not on a chip button.
  {
    const { page, errors } = await openStudio(server.base, '/draw', { viewport: { width: 1440, height: 900 } });
    const rect = await T(page, () => window.__T.rect());
    await penOn(page);
    const clicks = [];
    for (let i = 0; i < 10; i += 1) clicks.push({ x: Math.round(rect.x + rect.w * 0.3), y: Math.round(rect.y + rect.h - 200 - i * 40) });
    const cx = rect.x + rect.w * 0.62; const cy = rect.y + rect.h * 0.45;
    for (let i = 0; i < 12; i += 1) {
      const a = -Math.PI / 2 + (i / 12) * Math.PI * 2;
      clicks.push({ x: Math.round(cx + 150 * Math.cos(a)), y: Math.round(cy + 150 * Math.sin(a)) });
    }
    let under = 0;
    let moves = 0;
    let lastBox = null;
    const misses = [];
    for (const c of clicks) {
      const chip = await T(page, () => window.__T.chip());
      if (chip && chip.box) {
        if (c.x >= chip.box.x0 && c.x <= chip.box.x1 && c.y >= chip.box.y0 && c.y <= chip.box.y1) { under += 1; misses.push(`${c.x},${c.y}`); }
        if (lastBox && (Math.abs(lastBox.x0 - chip.box.x0) > 1 || Math.abs(lastBox.y0 - chip.box.y0) > 1)) moves += 1;
        lastBox = chip.box;
      }
      await page.mouse.click(c.x, c.y); await sleep(250);
    }
    const n34 = (await T(page, () => window.__T.state())).nodes.length;
    check(34, 'upward then round a circle: 22 points, and the chip never sat under the next click', n34 === 22 && under === 0,
      `${n34} points, ${under} clicks under the chip ${misses.join(' ')}, the chip moved ${moves} times`);
    // A new path: the chip arrives with the first point and settles; a click
    // on its Cancel within 300 ms reaches the canvas (a second point).
    await blur(page);
    await page.keyboard.press('Escape'); await sleep(100);
    const first = { x: Math.round(rect.x + rect.w * 0.3), y: Math.round(rect.y + rect.h * 0.3) };
    await page.mouse.click(first.x, first.y);
    const arrived = await T(page, () => new Promise((done) => {
      const look = () => {
        const chip = window.__T.chip();
        if (chip && chip.where) {
          const cancel = chip.buttons.find((b) => b.text === 'Cancel');
          done({ settling: chip.settling, movedAt: window.__T.penRef().chipAt?.movedAt, cancel: cancel && cancel.box });
        } else requestAnimationFrame(look);
      };
      look();
    }));
    const target = { x: Math.round((arrived.cancel.x0 + arrived.cancel.x1) / 2), y: Math.round((arrived.cancel.y0 + arrived.cancel.y1) / 2) };
    await page.mouse.click(target.x, target.y);
    await sleep(60);
    const after = await T(page, () => ({ n: window.__T.state().nodes.length, t: window.__T.penRef().lastDown?.t, inking: !!window.__T.penRef().inking }));
    check(34, 'a click on the chip\'s Cancel within 300 ms of it arriving lands on the canvas: a second point, nothing thrown away',
      arrived.settling && after.n === 2 && !after.inking && after.t - arrived.movedAt < 300,
      `settling ${arrived.settling}, ${after.n} points, ${Math.round(after.t - arrived.movedAt)} ms after it arrived`);
    // Once settled, the same button works.
    await sleep(400);
    const chip = await T(page, () => window.__T.chip());
    const cancel = chip.buttons.find((b) => b.text === 'Cancel');
    await page.mouse.click(Math.round((cancel.box.x0 + cancel.box.x1) / 2), Math.round((cancel.box.y0 + cancel.box.y1) / 2)); await sleep(150);
    check(34, 'settled, the chip\'s Cancel throws the path away', (await T(page, () => window.__T.state())).nodes.length === 0 && !chip.settling);
    check(34, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }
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

// A 6-point zigzag. On the phone it keeps to the top band of the canvas (the
// tips and the zoom pill sit over the lower part of /draw's 375 x 667
// canvas). Fix round 1 (D1) put the phone zigzag back: before, its 4th tap
// landed on the Done / Cancel chip and inked a 3-point path, so stage C had
// swapped it for an arc. "6 points placed" is checked below.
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

// Times every inking slice: the pump's MessagePort handler (the one that
// calls inkStep), set when the first ink creates its channel.
function timeInkSlices() {
  window.__inkSlices = [];
  const desc = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
  Object.defineProperty(MessagePort.prototype, 'onmessage', {
    configurable: true,
    get() { return desc.get.call(this); },
    set(fn) {
      if (typeof fn !== 'function' || !String(fn).includes('inkStep')) { desc.set.call(this, fn); return; }
      desc.set.call(this, function timed(event) {
        const t0 = performance.now();
        try { return fn.call(this, event); } finally { window.__inkSlices.push(performance.now() - t0); }
      });
    },
  });
}

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const INK_ROUNDS = 3;

async function inkItems(server, baseServer) {
  for (const size of INK_SIZES) {
    // Three rounds of the same polyline painted freehand and inked as a pen
    // path, with the same brush at 4x CPU; the bound compares the medians of
    // each run's longest task (one run of each was within the noise of
    // headless Chromium's throttling, about +-60 ms here).
    const freehandMax = [];
    const penMax = [];
    const sliceMax = [];
    const hashes = [];
    const pageErrors = [];
    let firstRound = null;
    for (let round = 0; round < INK_ROUNDS; round += 1) {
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
        freehandMax.push(await T(page, () => Math.max(0, ...window.__lt)));
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        if (round === 0) {
          check(30, `${size.name}: brush is Watercolor at size 120`, set.brush === 'watercolor' && set.size === 120, `${set.brush} ${set.size}`);
        }
        await context.close();
      }
      // The pen path: same polyline, Enter, 4x CPU while inking.
      {
        const { page, context, errors } = await openStudio(server.base, '/draw', size.options);
        await chooseWatercolor120(page, size);
        await penOn(page);
        const rect = await T(page, () => window.__T.rect());
        const poly = polyline(rect, size.touch);
        await placePoints(page, poly, size.touch);
        const nodes = (await T(page, () => window.__T.state())).nodes.length;
        await T(page, timeInkSlices);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await T(page, () => { window.__lt.length = 0; window.__rnd = Math.random; Math.random = () => 0.4242; });
        await T(page, () => window.__T.enter());
        const inkingNow = await T(page, () => ({ inking: Boolean(window.__T.penRef().inking), samples: window.__T.penRef().inking?.points.length || 0, chip: window.__T.chip() }));
        await T(page, () => { Math.random = window.__rnd; });
        await inked(page);
        await sleep(1500);
        penMax.push(await T(page, () => Math.max(0, ...window.__lt)));
        sliceMax.push(await T(page, () => Math.max(0, ...window.__inkSlices)));
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        hashes.push(await T(page, () => window.__T.layerHash()));
        pageErrors.push(...errors);
        if (round === 0) firstRound = { nodes, inkingNow };
        await context.close();
      }
    }
    const { nodes, inkingNow } = firstRound;
    check(30, `${size.name}: all 6 points placed (no tap pressed the chip); Done starts inking in slices; the chip shows one disabled "Inking…" with aria-busy`,
      nodes === 6 && inkingNow.inking && inkingNow.chip?.busy === 'true' && inkingNow.chip.buttons.length === 1
        && inkingNow.chip.buttons[0].text === 'Inking…' && inkingNow.chip.buttons[0].disabled,
      `${nodes} points, ${inkingNow.samples} samples, chip [${inkingNow.chip ? inkingNow.chip.buttons.map((b) => b.text).join('|') : 'none'}]`);
    const r = (list) => list.map((v) => Math.round(v)).join(' / ');
    check(30, `${size.name}: the median of ${INK_ROUNDS} runs' longest task while inking is no longer than the freehand line's median longest + 50 ms (4x CPU)`,
      freehandMax.length === INK_ROUNDS && median(penMax) <= median(freehandMax) + 50,
      `pen longest ${r(penMax)} ms (longest inking slice ${r(sliceMax)} ms), freehand longest ${r(freehandMax)} ms`);
    check(30, `${size.name}: every run inks the same pixels`, hashes.every((h) => h.hash === hashes[0].hash && h.inked > 0), hashes.map((h) => h.hash).join(' '));
    check(30, `${size.name}: no page errors`, pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    const penHash = hashes[0];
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

// Leaving the studio while a path inks stops the slices (fix round 1, D6):
// the studio unmounts, the pump's handler runs no more, and nothing throws.
async function inkUnmountItem(server) {
  const size = INK_SIZES[0];
  const { page, context, errors } = await openStudio(server.base, '/draw', size.options);
  await chooseWatercolor120(page, size);
  await penOn(page);
  const rect = await T(page, () => window.__T.rect());
  await placePoints(page, polyline(rect, false), false);
  await T(page, timeInkSlices);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await T(page, () => window.__T.enter());
  await until(() => T(page, () => window.__inkSlices.length >= 3), 'a few inking slices', 20_000);
  await T(page, () => { window.history.pushState({}, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await until(() => T(page, () => !document.querySelector('.overlay-canvas')), 'the studio to unmount', 20_000);
  const at = await T(page, () => window.__inkSlices.length);
  await sleep(1500);
  const later = await T(page, () => window.__inkSlices.length);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  check(30, 'leaving the studio mid-ink stops the inking slices, with no page errors', later === at && errors.length === 0,
    `slices ${at} at unmount, ${later} 1.5 s later; errors ${errors.slice(0, 3).join(' | ') || 'none'}`);
  await context.close();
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

// ---- undo: items 11, 12, 13, 21, 24 to 27 ---------------------------------------------

// Three points (a click or tap each, 450 ms apart so none is a double).
async function threePoints(page, pts, touch) {
  for (const p of pts) {
    if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y);
    await sleep(450);
  }
}
async function freehand(page, a, b) {
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 }); await page.mouse.up(); await sleep(300);
}
async function chipButton(page, text) {
  await sleep(350); // past the chip's settling
  await page.locator('.canvas-paper .pen-chip button', { hasText: text }).click();
  await sleep(150);
}
const key = async (page, combo) => { await blur(page); await page.keyboard.press(combo); await sleep(200); };
// The same toast text shown again while it is still up changes nothing on
// the page, so "no toast" is only observable once the last one has gone.
const toastGone = (page) => until(() => T(page, () => !document.querySelector('.save-toast')), 'the toast to go', 8000);

async function undoItems(server) {
  const desk = { viewport: { width: 1440, height: 900 } };

  // 11 and 12, in a room.
  {
    const { page, errors } = await openStudio(server.base, `/join/${roomCode('PU')}`, desk);
    await T(page, () => window.__T.watchToasts());
    const rect = await T(page, () => window.__T.rect());
    const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
    const h0 = await T(page, () => window.__T.layerHash());
    await freehand(page, at(0.2, 0.7), at(0.5, 0.75)); // the stroke before the path
    const hS = await T(page, () => window.__T.layerHash());
    await penOn(page);
    await threePoints(page, [at(0.3, 0.4), at(0.45, 0.3), at(0.6, 0.4)], false);
    const path11 = (await T(page, () => window.__T.state())).nodes;
    const undoNames = () => T(page, () => { const b = document.querySelector('.undo-fab'); return b ? `${b.getAttribute('aria-label')} | ${b.title}` : null; });
    const namesOpen = await undoNames();
    await chipButton(page, 'Cancel');
    let st = await T(page, () => window.__T.state());
    const cancelToast = await T(page, () => window.__T.toasts().at(-1));
    check(11, 'room: Cancel with 3 points throws the path away with "Path thrown away. Undo brings it back."',
      st.nodes.length === 0 && cancelToast === 'Path thrown away. Undo brings it back.', `${st.nodes.length} points, toast "${cancelToast}"`);
    const namesNote = await undoNames();
    // The Undo button says what it will do (fix round 1, D7).
    check(11, 'the desktop Undo button reads "Undo path change" with a path open and "Bring the path back" after Cancel',
      namesOpen === 'Undo path change | Undo path change (Ctrl+Z)' && namesNote === 'Bring the path back | Bring the path back (Ctrl+Z)',
      `${namesOpen} -> ${namesNote}`);
    const undoFab = page.locator('.undo-fab');
    const fabEnabled = await undoFab.isEnabled();
    await undoFab.click(); await sleep(200); // the desktop Undo button
    st = await T(page, () => window.__T.state());
    check(11, 'Undo (the desktop Undo button) brings the path back, every point, nothing chosen',
      fabEnabled && st.nodes.length === 3 && st.selected === null && JSON.stringify(st.nodes) === JSON.stringify(path11), `${st.nodes.length} points`);
    await toastGone(page);
    const toastsBefore = (await T(page, () => window.__T.toasts())).length;
    await key(page, 'Control+z');
    st = await T(page, () => window.__T.state());
    await sleep(200);
    const toastsAfter = await T(page, () => window.__T.toasts());
    const hAfter2 = await T(page, () => window.__T.layerHash());
    check(11, 'Undo again: the path goes away, with no toast, and the canvas is untouched',
      st.nodes.length === 0 && toastsAfter.length === toastsBefore && hAfter2.hash === hS.hash, `${st.nodes.length} points, new toasts ${toastsAfter.slice(toastsBefore).join(' | ') || 'none'}`);
    await key(page, 'Control+z');
    const hAfter3 = await T(page, () => window.__T.layerHash());
    st = await T(page, () => window.__T.state());
    check(11, 'Undo again: the stroke before it is undone (canvas), no path comes back', hAfter3.hash === h0.hash && st.nodes.length === 0, `inked ${hS.inked} -> ${hAfter3.inked}`);
    // 12. Undo straight after Done undoes the stroke and does not reopen it.
    await threePoints(page, [at(0.3, 0.4), at(0.45, 0.3), at(0.6, 0.4)], false);
    const hBefore = await T(page, () => window.__T.layerHash());
    await chipButton(page, 'Done');
    await inked(page);
    const hInk = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+z');
    st = await T(page, () => window.__T.state());
    const hUndo = await T(page, () => window.__T.layerHash());
    check(12, 'room: Undo straight after Done takes the stroke off (on this screen) and does not reopen the path',
      hInk.inked > hBefore.inked && hUndo.hash === hBefore.hash && st.nodes.length === 0 && !(await T(page, () => window.__T.toasts())).includes('Path back. Change it, then press Done.'),
      `inked ${hBefore.inked} -> ${hInk.inked} -> ${hUndo.inked}, ${st.nodes.length} points`);
    // A path thrown away by P, or by choosing another tool, comes back on
    // Undo with pen mode (and the brush) back on, as the toast promised.
    // Thrown away again, also after more points, it leaves the note and the
    // toast again (fix round 1, D2: it used to vanish without a word, and the
    // next Undo took an older stroke off). Only Undo stepping back past the
    // brought-back path's first change drops it with no note (spec 2.8).
    const penOnNow = () => T(page, () => ({ n: window.__T.state().nodes.length, pen: document.querySelector('.overlay-canvas').classList.contains('is-pen'), toasts: window.__T.toasts().length, toast: window.__T.toasts().at(-1) }));
    await threePoints(page, [at(0.3, 0.4), at(0.45, 0.3), at(0.6, 0.4)], false);
    await key(page, 'p');
    const offP = await penOnNow();
    await key(page, 'Control+z');
    const backP = await penOnNow();
    await toastGone(page);
    await threePoints(page, [at(0.7, 0.5), at(0.6, 0.6)], false); // two more points: 5 in all
    const grown = await penOnNow();
    await page.locator('.tool-section .brush-chip', { hasText: 'Line' }).first().click(); await blur(page); await sleep(300);
    const again = await penOnNow();
    await key(page, 'Control+z');
    const backAgain = await penOnNow();
    check(11, 'P throws the path away with the toast; Undo brings it back with pen mode on; with 2 more points, the Line tool throws it away with the toast again and Undo brings all 5 back',
      offP.n === 0 && !offP.pen && offP.toast === 'Path thrown away. Undo brings it back.' && backP.n === 3 && backP.pen
        && grown.n === 5 && again.n === 0 && !again.pen && again.toasts === grown.toasts + 1 && again.toast === 'Path thrown away. Undo brings it back.'
        && backAgain.n === 5 && backAgain.pen,
      `P ${JSON.stringify(offP)} -> ${JSON.stringify(backP)} -> +2 ${JSON.stringify(grown)} -> Line ${JSON.stringify(again)} -> Undo ${JSON.stringify(backAgain)}`);
    await toastGone(page);
    const hBeforeSteps = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+z'); // a brought-back path has no edits of its own: it goes, with no note
    const gone = await penOnNow();
    await key(page, 'Control+z'); // nothing comes back (and the canvas history is empty here)
    const stillGone = await penOnNow();
    const hAfterSteps = await T(page, () => window.__T.layerHash());
    check(11, 'Undo past a brought-back path\'s first change drops it with no toast and no note; the next Undo brings nothing back',
      gone.n === 0 && gone.toasts === backAgain.toasts && stillGone.n === 0 && stillGone.toasts === gone.toasts && hAfterSteps.hash === hBeforeSteps.hash,
      `${JSON.stringify(gone)} -> ${JSON.stringify(stillGone)}`);
    await penOn(page);
    await threePoints(page, [at(0.3, 0.4), at(0.45, 0.3), at(0.6, 0.4)], false);
    await page.locator('.tool-section .brush-chip', { hasText: 'Line' }).first().click(); await blur(page); await sleep(300);
    const offTool = await penOnNow();
    await key(page, 'Control+z');
    const backTool = await penOnNow();
    const toolNow = await T(page, () => window.__T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c).current.tool);
    check(11, 'a fresh path thrown away by the Line tool (with the toast) comes back on Undo with the brush and pen mode',
      offTool.n === 0 && !offTool.pen && offTool.toasts === stillGone.toasts + 1 && offTool.toast === 'Path thrown away. Undo brings it back.'
        && backTool.n === 3 && backTool.pen && toolNow === 'brush',
      `${JSON.stringify(offTool)} -> ${JSON.stringify(backTool)}, tool ${toolNow}`);
    // Ctrl+Z typed in the chat box is the field's own: it brings no thrown-
    // away path back, turns no pen mode on and undoes nothing on the canvas
    // (fix round 1, D5).
    await key(page, 'Escape'); // throw the brought-back path away first
    await toastGone(page);
    await threePoints(page, [at(0.3, 0.4), at(0.45, 0.3), at(0.6, 0.4)], false);
    await key(page, 'p'); // pen off: the path is thrown away with a note
    await toastGone(page);
    const chatPill = page.locator('button.cc-pill[aria-label="Open chat"]').first();
    if (await chatPill.count()) { await chatPill.click(); await sleep(500); }
    const field = page.locator('input[placeholder="Type a message…"]').first();
    const hField = await T(page, () => window.__T.layerHash());
    let typed = null;
    if (await field.count()) {
      await field.click(); await page.keyboard.type('hello'); await sleep(100);
      await page.keyboard.press('Control+z'); await sleep(400);
      typed = await T(page, () => ({ n: window.__T.state().nodes.length, pen: document.querySelector('.overlay-canvas').classList.contains('is-pen'), focus: document.activeElement?.tagName, value: document.activeElement?.value }));
    }
    const hTyped = await T(page, () => window.__T.layerHash());
    check(11, 'Ctrl+Z in the chat box leaves the thrown-away path, pen mode and the canvas alone (the field undoes its own typing)',
      typed && typed.n === 0 && !typed.pen && typed.focus === 'INPUT' && typed.value !== 'hello' && hTyped.hash === hField.hash, JSON.stringify(typed));
    await blur(page);
    await key(page, 'Control+z'); // focus back on the page: the note still brings the path back
    const afterField = await penOnNow();
    check(11, 'with focus back on the page, Undo still brings that path back', afterField.n === 3 && afterField.pen, JSON.stringify(afterField));
    await key(page, 'Escape');
    check('11-12', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // 13, 24, 25 (desktop), 26, 27 in /draw.
  {
    const { page, errors } = await openStudio(server.base, '/draw', desk);
    await T(page, () => window.__T.watchToasts());
    const rect = await T(page, () => window.__T.rect());
    const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });
    const P = [at(0.3, 0.45), at(0.45, 0.3), at(0.6, 0.45)];
    const h0 = await T(page, () => window.__T.layerHash());
    await penOn(page);
    // 13. Undo after Done reopens; move a point, Done: one stroke.
    await threePoints(page, P, false);
    const bDoc = await T(page, () => { const n = window.__T.penRef().nodes[1]; return { x: n.x, y: n.y }; });
    await chipButton(page, 'Done');
    await inked(page);
    const hP = await T(page, () => window.__T.layerHash());
    const alphaB = await T(page, (b) => window.__T.alphaAt(b.x, b.y), bDoc);
    await key(page, 'Control+z');
    let st = await T(page, () => window.__T.state());
    let chip = await T(page, () => window.__T.chip());
    const hOff = await T(page, () => window.__T.layerHash());
    check(13, '/draw: Undo straight after Done takes the line off and reopens its path, with Put back in the chip and the toast',
      st.nodes.length === 3 && !st.closed && hOff.hash === h0.hash && chip && chip.buttons.map((b) => b.text).join('|') === 'Put back|✓ Done'
        && chip.buttons[0].title === 'Put the line back as it was (Redo)' && (await T(page, () => window.__T.toasts().at(-1))) === 'Path back. Change it, then press Done.',
      `${st.nodes.length} points, canvas blank ${hOff.hash === h0.hash}, chip [${chip ? chip.buttons.map((b) => b.text).join('|') : 'none'}]`);
    const mid = await T(page, () => window.__T.nodeAt(1));
    await page.mouse.move(mid.x, mid.y); await page.mouse.down();
    await page.mouse.move(mid.x + 50, mid.y + 60, { steps: 6 }); await page.mouse.up(); await sleep(200);
    await chipButton(page, 'Done');
    await inked(page);
    const hE = await T(page, () => window.__T.layerHash());
    const alphaB2 = await T(page, (b) => window.__T.alphaAt(b.x, b.y), bDoc);
    const hist13 = await T(page, () => window.__T.history());
    check(13, 'move a point, Done: one stroke on the canvas, the original line gone (no paint left where only it ran)',
      alphaB > 0 && alphaB2 === 0 && hE.inked > 0 && hE.hash !== hP.hash && hist13 === 1, `alpha at the old point ${alphaB} -> ${alphaB2}, history ${hist13}`);
    await key(page, 'Control+z');
    chip = await T(page, () => window.__T.chip());
    const reopened = (await T(page, () => window.__T.state())).nodes.length;
    // A point chosen: Put back is the ↩ icon.
    const m2 = await T(page, () => window.__T.nodeAt(1));
    await page.mouse.click(m2.x, m2.y); await sleep(200);
    const chosenChip = await T(page, () => window.__T.chip());
    await chipButton(page, '↩');
    st = await T(page, () => window.__T.state());
    const hBack = await T(page, () => window.__T.layerHash());
    check(13, 'again: Undo reopens it; with a point chosen Put back is ↩; Put back closes the path and the line is back as it was ("Line put back.")',
      reopened === 3 && chosenChip && chosenChip.buttons.some((b) => b.label === 'Put the line back' && b.text === '↩') && st.nodes.length === 0
        && hBack.hash === hE.hash && (await T(page, () => window.__T.toasts().at(-1))) === 'Line put back.',
      `${reopened} points reopened, after Put back ${st.nodes.length} points, same pixels ${hBack.hash === hE.hash}`);

    // 24. Undo reopens; Undo again closes it with the line off; Undo again
    // takes the stroke before it; Redo twice brings both back in order.
    await key(page, 'Control+z'); // reopen the edited line
    const r24 = (await T(page, () => window.__T.state())).nodes.length;
    await key(page, 'Control+z');
    st = await T(page, () => window.__T.state());
    const h24a = await T(page, () => window.__T.layerHash());
    check(24, 'Undo reopens the line; Undo again closes the path and the line stays off', r24 === 3 && st.nodes.length === 0 && h24a.hash === h0.hash, `${r24} -> ${st.nodes.length} points`);
    // (Build "the stroke before it": a freehand line, then a pen line.)
    await key(page, 'Control+Shift+z'); // the edited line back
    await key(page, 'p');
    await freehand(page, at(0.2, 0.75), at(0.5, 0.8));
    const hF = await T(page, () => window.__T.layerHash());
    await penOn(page);
    await threePoints(page, P, false);
    await key(page, 'Enter');
    await inked(page);
    const hFP = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+z'); // reopen
    await key(page, 'Control+z'); // close, line off
    const h24b = await T(page, () => window.__T.layerHash());
    st = await T(page, () => window.__T.state());
    await key(page, 'Control+z'); // the freehand line
    const h24c = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+Shift+z');
    const h24d = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+Shift+z');
    const h24e = await T(page, () => window.__T.layerHash());
    check(24, 'Undo again takes the stroke before it off; Redo twice brings both back in order',
      h24b.hash === hF.hash && st.nodes.length === 0 && h24c.hash === hE.hash && h24d.hash === hF.hash && h24e.hash === hFP.hash,
      `line off ${h24b.hash === hF.hash}, stroke before off ${h24c.hash === hE.hash}, redo 1 ${h24d.hash === hF.hash}, redo 2 ${h24e.hash === hFP.hash}`);

    // (A line brought back by a plain Redo leaves no note: Undo is then an
    // ordinary undo. 25 and 26 each ink a fresh path.)
    await key(page, 'Control+z');
    const plain = await T(page, () => ({ n: window.__T.state().nodes.length, h: window.__T.layerHash().hash }));
    await key(page, 'Control+Shift+z');
    check(24, 'a line brought back by a plain Redo is not reopened by the next Undo (no note): it just comes off again',
      plain.n === 0 && plain.h === hF.hash, `${plain.n} points, off ${plain.h === hF.hash}`);

    // 25. Ink, Undo, then the top bar Redo: the line is back once, the path closed.
    const hBefore25 = await T(page, () => window.__T.layerHash());
    await threePoints(page, [at(0.62, 0.55), at(0.72, 0.48), at(0.82, 0.55)], false);
    await key(page, 'Enter');
    await inked(page);
    const hInk25 = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+z');
    const r25 = (await T(page, () => window.__T.state())).nodes.length;
    const h25off = await T(page, () => window.__T.layerHash());
    const redoTop = page.locator('.topbar-actions button', { hasText: /^Redo$/ });
    if (!(await redoTop.isVisible())) { await page.locator('.desktop-studio-toggle').click(); await sleep(300); }
    const redoEnabled = await redoTop.isEnabled();
    // (At 1440 x 900 the open top bar's brand covers its Redo and Step back,
    // an older layout issue, so the click goes to the button itself.)
    await redoTop.dispatchEvent('click'); await sleep(250);
    st = await T(page, () => window.__T.state());
    const h25 = await T(page, () => window.__T.layerHash());
    check(25, 'desktop: ink, Undo reopens (line off), the top bar Redo puts the line back (exactly the plain ink\'s pixels) and closes the path',
      r25 === 3 && h25off.hash === hBefore25.hash && redoEnabled && st.nodes.length === 0 && h25.hash === hInk25.hash,
      `${r25} points reopened, Redo enabled ${redoEnabled}, after ${st.nodes.length} points, same pixels ${h25.hash === hInk25.hash}`);
    if (await page.locator('.desktop-studio-toggle[aria-expanded="true"]').count()) { await page.locator('.desktop-studio-toggle').click(); await sleep(200); }
    await key(page, 'Control+z'); // Put back renewed the note: this reopens again
    const r25b = (await T(page, () => window.__T.state())).nodes.length;
    await key(page, 'Escape');
    st = await T(page, () => window.__T.state());
    const h25b = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+Shift+z');
    const h25c = await T(page, () => window.__T.layerHash());
    check(25, 'Undo reopens it again; Esc on the reopened line closes it and leaves the line off; Redo brings it back',
      r25b === 3 && st.nodes.length === 0 && h25b.hash === hBefore25.hash && h25c.hash === hInk25.hash,
      `${r25b} reopened, ${st.nodes.length} points after Esc, off ${h25b.hash === hBefore25.hash}, back ${h25c.hash === hInk25.hash}`);

    // 26. Ink, Undo, then add a layer: the old line can't come back; Done
    // inks one line. (A clear spot, so the line overlaps nothing.)
    const hBefore26 = await T(page, () => window.__T.layerHash());
    await threePoints(page, [at(0.08, 0.2), at(0.16, 0.12), at(0.24, 0.2)], false);
    await key(page, 'Enter');
    await inked(page);
    const hInk26 = await T(page, () => window.__T.layerHash());
    await key(page, 'Control+z');
    const r26 = (await T(page, () => window.__T.state())).nodes.length;
    const toasts26 = (await T(page, () => window.__T.toasts())).length;
    await page.locator('button[aria-label="Add layer"]').first().click(); await sleep(400);
    chip = await T(page, () => window.__T.chip());
    const said = (await T(page, () => window.__T.toasts())).slice(toasts26);
    check(26, 'ink, Undo reopens; adding a layer: the chip shows Cancel again and says "The old line can\'t come back now. Done inks this path."',
      r26 === 3 && chip && chip.buttons[0].text === 'Cancel' && said.includes("The old line can't come back now. Done inks this path.")
        && (await T(page, () => window.__T.state())).nodes.length === 3,
      `chip [${chip ? chip.buttons.map((b) => b.text).join('|') : 'none'}], toasts ${said.join(' | ')}`);
    await chipButton(page, 'Done');
    await inked(page);
    const h26 = await T(page, () => window.__T.layerHash());
    check(26, 'Done inks one line (the plain ink\'s inked pixels once, now on the new layer)',
      h26.inked - hBefore26.inked === hInk26.inked - hBefore26.inked && h26.inked > hBefore26.inked, `+${hInk26.inked - hBefore26.inked} plain, +${h26.inked - hBefore26.inked} now`);

    // 27. Undo refused (a video export running): nothing reopens, the line stays.
    await threePoints(page, [at(0.35, 0.2), at(0.5, 0.15), at(0.65, 0.2)], false);
    await key(page, 'Enter');
    await inked(page);
    const h27 = await T(page, () => window.__T.layerHash());
    const forced = await T(page, () => { const ref = window.__T.exportingRef(); if (!ref) return false; ref.current = true; return true; });
    await key(page, 'Control+z');
    st = await T(page, () => window.__T.state());
    const h27b = await T(page, () => window.__T.layerHash());
    await T(page, () => { window.__T.exportingRef().current = false; });
    check(27, 'with isExportingVideoRef forced true, Undo right after Done neither reopens the path nor removes the line',
      forced && st.nodes.length === 0 && h27b.hash === h27.hash, `ref found ${forced}, ${st.nodes.length} points, line kept ${h27b.hash === h27.hash}`);
    await key(page, 'Control+z');
    const r27 = (await T(page, () => window.__T.state())).nodes.length;
    check(27, 'once the export is over, the same Undo reopens it', r27 === 3, `${r27} points`);
    check('13-27', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // 21 and 25 at 375: the quick bar Undo mid-path; the Actions Redo.
  {
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    const cdp = await context.newCDPSession(page);
    const rect = await T(page, () => window.__T.rect());
    const pts = [
      { x: Math.round(rect.x + rect.w * 0.25), y: Math.round(rect.y + 90) },
      { x: Math.round(rect.x + rect.w * 0.5), y: Math.round(rect.y + 50) },
      { x: Math.round(rect.x + rect.w * 0.75), y: Math.round(rect.y + 90) },
    ];
    // A finger stroke first: "the stroke underneath".
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] });
    await touch('touchStart', rect.x + 40, rect.y + 150);
    for (let k = 1; k <= 12; k += 1) await touch('touchMove', rect.x + 40 + k * 20, rect.y + 150 + k * 3);
    await touch('touchEnd'); await sleep(400);
    const hS = await T(page, () => window.__T.layerHash());
    await penOn(page);
    await threePoints(page, pts, true);
    const qbUndo = page.locator('.mobile-quickbar .qb-undo');
    const counts = [];
    for (let i = 0; i < 3; i += 1) { await qbUndo.tap(); await sleep(200); counts.push((await T(page, () => window.__T.state())).nodes.length); }
    const hMid = await T(page, () => window.__T.layerHash());
    check(21, '375: the quick bar Undo mid-path steps back one point at a time and never the stroke underneath',
      counts.join(',') === '2,1,0' && hMid.hash === hS.hash && hS.inked > 0, `points ${counts.join(' -> ')}, stroke kept ${hMid.hash === hS.hash}`);
    const disabledEmpty = await qbUndo.isDisabled();
    await qbUndo.tap(); await sleep(250);
    const hGone = await T(page, () => window.__T.layerHash());
    check(21, 'then the next Undo is the canvas undo: the finger stroke comes off', !disabledEmpty && hGone.inked < hS.inked, `inked ${hS.inked} -> ${hGone.inked}`);
    // 25 at 375: ink, Undo (reopen), the Actions Redo.
    await threePoints(page, pts, true);
    await chipButton(page, 'Done');
    await inked(page);
    const hP = await T(page, () => window.__T.layerHash());
    await qbUndo.tap(); await sleep(250);
    const reopened = (await T(page, () => window.__T.state())).nodes.length;
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(500);
    const redoBtn = page.locator('.mobile-actions-grid button', { hasText: 'Redo' });
    const redoEnabled = await redoBtn.isEnabled();
    await redoBtn.tap(); await sleep(300);
    const st = await T(page, () => window.__T.state());
    const hBack = await T(page, () => window.__T.layerHash());
    check(25, '375: Undo reopens, the Actions Redo puts the line back (the plain ink\'s pixels) and closes the path',
      reopened === 3 && redoEnabled && st.nodes.length === 0 && hBack.hash === hP.hash, `${reopened} reopened, Redo enabled ${redoEnabled}, ${st.nodes.length} points after, same pixels ${hBack.hash === hP.hash}`);
    check('21-25', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
}

// ---- touch: items 16, 18 to 20, 22, 28 and 29 (step 9) -------------------------------

const TOUCH_SIZES = [
  { name: '375x667', options: { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true } },
  { name: '390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  { name: '1024x768 touch', options: { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false } },
];

// The quick bar's Paint button and the brush menu's Draw with row, as the
// page shows them.
const QB_STATE = () => {
  const paint = [...document.querySelectorAll('.mobile-quickbar .qb-btn')].find((b) => b.getAttribute('aria-pressed') !== null && /Paint|Pen/.test(b.textContent) && !b.classList.contains('qs-size'));
  const menu = document.querySelector('.qs-pop .bqm');
  const row = menu?.querySelector('.bqm-draw');
  const taper = menu?.querySelector('.bqm-taper input');
  return {
    paint: paint ? { label: paint.querySelector('.qb-label')?.textContent, aria: paint.getAttribute('aria-label'), nib: !!paint.querySelector('svg') } : null,
    menu: !!menu,
    row: row ? [...row.querySelectorAll('button')].map((b) => `${b.textContent.trim()}:${b.getAttribute('aria-pressed')}`).join('|') : null,
    taper: taper ? taper.checked : null,
    pen: document.querySelector('.overlay-canvas').classList.contains('is-pen'),
  };
};
const openBrushMenu = async (page) => { await page.locator('.mobile-quickbar .qs-size').tap(); await sleep(350); };

async function touchItems(server) {
  // 16. Size pill, Draw with, Pen path: the menu closes, the Paint button
  // reads Pen, the tips say Tap; the taper checkbox; Freehand turns it off.
  for (const size of TOUCH_SIZES) {
    const { page, errors } = await openStudio(server.base, '/draw', size.options);
    const tier = await T(page, () => document.querySelector('.studio-shell')?.dataset.layout);
    await openBrushMenu(page);
    const s0 = await T(page, QB_STATE);
    check(16, `${size.name} (${tier}): the Size pill opens the brush menu with Draw with: Freehand (pressed) | Pen path`,
      s0.menu && s0.row === 'Freehand:true|Pen path:false' && s0.taper === null && !s0.pen, JSON.stringify(s0));
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const s1 = await T(page, QB_STATE);
    const hint = await T(page, () => window.__T.hint());
    check(16, `${size.name}: Pen path closes the menu, pen mode is on, the Paint button reads Pen with the nib, labelled "Paint with the pen path"; the tips say Tap`,
      !s1.menu && s1.pen && s1.paint && s1.paint.label === 'Pen' && s1.paint.nib && s1.paint.aria === 'Paint with the pen path'
      && hint && hint.text.startsWith('1Tap to add points'), `${JSON.stringify(s1)} tips "${hint ? hint.text : 'none'}"`);
    // Every item of the quick bar is still on screen.
    const bar = await T(page, () => {
      const items = [...document.querySelectorAll('.mobile-quickbar > button')].filter((b) => b.getClientRects().length);
      const vw = window.innerWidth;
      return { n: items.length, inside: items.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= vw; }), hscroll: document.documentElement.scrollWidth > vw };
    });
    check(16, `${size.name}: the quick bar's buttons are all on screen with the pen on, no horizontal scroll`, bar.n >= 8 && bar.inside && !bar.hscroll, JSON.stringify(bar));
    await openBrushMenu(page);
    const s2 = await T(page, QB_STATE);
    await page.locator('.qs-pop .bqm-taper').tap(); await sleep(200);
    const taperOff = await T(page, () => document.querySelector('.qs-pop .bqm-taper input')?.checked);
    check(16, `${size.name}: with the pen path on the menu shows Pen path pressed and Taper the ends (ticked); a tap unticks it`,
      s2.row === 'Freehand:false|Pen path:true' && s2.taper === true && taperOff === false, `${JSON.stringify(s2)} after tap ${taperOff}`);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Freehand' }).tap(); await sleep(300);
    const s3 = await T(page, QB_STATE);
    check(16, `${size.name}: Freehand turns the pen path off (the Paint button reads Paint again, no taper row)`,
      !s3.pen && s3.paint && s3.paint.label === 'Paint' && !s3.paint.nib && s3.row === 'Freehand:true|Pen path:false' && s3.taper === null, JSON.stringify(s3));
    if (size.name === '375x667') {
      // The quick bar still has its eight items and fits at 360 px.
      await page.setViewportSize({ width: 360, height: 740 }); await sleep(500);
      await page.locator('.qs-pop .cw-close').tap().catch(() => {}); await sleep(200);
      await openBrushMenu(page);
      await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
      const bar360 = await T(page, () => {
        const items = [...document.querySelectorAll('.mobile-quickbar > button')].filter((b) => b.getClientRects().length);
        const vw = window.innerWidth;
        return { n: items.length, labels: items.map((b) => b.querySelector('.qb-label')?.textContent || b.getAttribute('aria-label') || '?').join(','), inside: items.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= vw; }), hscroll: document.documentElement.scrollWidth > vw };
      });
      check(16, '360x740: the quick bar has eight items with Pen among them, all on screen, no horizontal scroll',
        bar360.n === 8 && bar360.labels.startsWith('Pen,') && bar360.inside && !bar360.hscroll, JSON.stringify(bar360));
    }
    check(16, `${size.name}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // The desktop cluster's brush menu has the same row; choosing Pen path
  // there leaves the menu open (it closes only on the compact tiers).
  {
    const { page, errors } = await openStudio(server.base, '/draw', { viewport: { width: 1440, height: 900 } });
    await page.locator('.zoom-controls .qs-size').click(); await sleep(350);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).click(); await sleep(300);
    const d = await T(page, () => ({
      menu: !!document.querySelector('.qs-pop .bqm'),
      taper: document.querySelector('.qs-pop .bqm-taper input')?.checked ?? null,
      pen: document.querySelector('.overlay-canvas').classList.contains('is-pen'),
      button: document.querySelector('.zoom-pen')?.getAttribute('aria-pressed'),
    }));
    check(16, '1440: the desktop brush menu has Draw with too; Pen path turns pen mode on (the toolbar pen pressed) and the menu stays open with the taper box',
      d.menu && d.pen && d.button === 'true' && d.taper === true, JSON.stringify(d));
    check(16, '1440: no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // 18 to 20 and 28 at 375 (touch).
  {
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ x, y, id: id + 1, radiusX: 3, radiusY: 3, force: 0.5 })),
    });
    const rect = await T(page, () => window.__T.rect());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const pts = [
      { x: Math.round(rect.x + rect.w * 0.2), y: Math.round(rect.y + 110) },
      { x: Math.round(rect.x + rect.w * 0.5), y: Math.round(rect.y + 60) },
      { x: Math.round(rect.x + rect.w * 0.8), y: Math.round(rect.y + 110) },
    ];
    await threePoints(page, pts, true);
    await page.touchscreen.tap(pts[1].x, pts[1].y); await sleep(450);
    let st = await T(page, () => window.__T.state());
    // 18. The chosen sharp point's hollow "out" knob sits 28 px along the
    // segment to the next point; dragging it bends that side only.
    const knob = await T(page, () => {
      const ns = window.__T.penRef().nodes;
      const a = window.__T.w2s(ns[1].x, ns[1].y); const b = window.__T.w2s(ns[2].x, ns[2].y);
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      return { x: a.x + ((b.x - a.x) / d) * 28, y: a.y + ((b.y - a.y) / d) * 28 };
    });
    await touch('touchStart', [[knob.x, knob.y]]);
    for (let k = 1; k <= 8; k += 1) { await touch('touchMove', [[knob.x + k * 4, knob.y + k * 6]]); await sleep(16); }
    await touch('touchEnd', []); await sleep(300);
    const st18 = await T(page, () => window.__T.state());
    const n1 = st18.nodes[1];
    check(18, '375: drag the chosen sharp point\'s hollow knob: its outgoing side bends, the incoming side stays flat, the point stays sharp',
      st.selected === 1 && Math.hypot(n1.ox, n1.oy) > 20 && Math.hypot(n1.ix, n1.iy) < 0.01 && n1.kind === 'corner'
      && st18.nodes[1].x === st.nodes[1].x && st18.nodes[1].y === st.nodes[1].y,
      `chosen ${st.selected}, out ${r2(Math.hypot(n1.ox, n1.oy))}, in ${r2(Math.hypot(n1.ix, n1.iy))}, ${n1.kind}`);
    // 19. Press on a point, move it, land a second finger and pinch: the
    // point is back, the view zoomed.
    const before19 = await T(page, () => window.__T.state());
    const scale0 = await T(page, () => window.__T.viewRef().scale);
    const p0 = await T(page, () => window.__T.nodeAt(0));
    await touch('touchStart', [[p0.x, p0.y]]);
    for (let k = 1; k <= 6; k += 1) { await touch('touchMove', [[p0.x + k * 5, p0.y + k * 3]]); await sleep(16); }
    const moved = await T(page, () => window.__T.state());
    const f1 = [p0.x + 30, p0.y + 18];
    await touch('touchStart', [f1, [f1[0] + 80, f1[1] + 60]]); await sleep(30);
    for (let k = 1; k <= 8; k += 1) { await touch('touchMove', [[f1[0] - k * 6, f1[1] - k * 4], [f1[0] + 80 + k * 6, f1[1] + 60 + k * 4]]); await sleep(16); }
    await touch('touchEnd', []); await sleep(300);
    const after19 = await T(page, () => window.__T.state());
    const scale1 = await T(page, () => window.__T.viewRef().scale);
    if (flags.shots) await page.screenshot({ path: join(String(flags.shots), 'item19-375.png') }).catch(() => {});
    check(19, '375: a point moved by one finger goes back exactly when a second finger lands; the view zoomed',
      moved.nodes[0].x !== before19.nodes[0].x && JSON.stringify(after19.nodes) === JSON.stringify(before19.nodes) && !after19.drag && scale1 > scale0 * 1.1,
      `moved ${moved.nodes[0].x !== before19.nodes[0].x}, restored ${JSON.stringify(after19.nodes) === JSON.stringify(before19.nodes)}, scale ${r2(scale0)} -> ${r2(scale1)}`);
    // 20. Double-tap on empty canvas inks the path.
    await T(page, () => window.__T.acts().deselect());
    await sleep(100);
    const hist0 = (await T(page, () => window.__T.history())) || 0;
    const empty = await T(page, () => {
      const ns = window.__T.penRef().nodes;
      const pts = ns.map((n) => window.__T.w2s(n.x, n.y));
      const r = window.__T.rect();
      const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const y = Math.max(...pts.map((p) => p.y)) + 70;
      return { x: Math.round(Math.min(Math.max(x, r.x + 30), r.x + r.w - 30)), y: Math.round(Math.min(y, r.y + r.h - 160)) };
    });
    await page.touchscreen.tap(empty.x, empty.y); await sleep(120);
    await page.touchscreen.tap(empty.x + 3, empty.y + 2);
    await inked(page);
    const hist1 = (await T(page, () => window.__T.history())) || 0;
    check(20, '375: a double-tap on empty canvas places the 4th point and inks the path (one stroke)',
      hist1 === hist0 + 1, `history ${hist0} -> ${hist1}`);
    // 28. Three taps 15 px apart at fit zoom: the second and third choose the
    // first point instead of adding; zoomed in, the same spots add points.
    await T(page, () => window.__T.acts().cancel());
    await page.locator('button[aria-label="Fit whole canvas"], button[title="Fit whole canvas"]').first().tap().catch(() => {}); await sleep(400);
    const base = { x: Math.round(rect.x + rect.w * 0.5), y: Math.round(rect.y + rect.h * 0.45) };
    const tri = [base, { x: base.x + 15, y: base.y }, { x: base.x + 7, y: base.y + 13 }];
    const docs = await T(page, (ps) => ps.map((p) => window.__T.s2w(p.x, p.y)), tri);
    const scaleFit = await T(page, () => window.__T.viewRef().scale);
    const picks = [];
    for (const p of tri) {
      await page.touchscreen.tap(p.x, p.y); await sleep(450);
      const s = await T(page, () => window.__T.state());
      picks.push(`${s.nodes.length}/${s.selected}`);
    }
    check(28, '375 at fit zoom: three taps 15 px apart: one point; the second and third choose it instead of adding one',
      picks.join(',') === '1/null,1/0,1/0', picks.join(','));
    await T(page, () => window.__T.acts().cancel());
    await sleep(100);
    for (let i = 0; i < 4; i += 1) { await page.locator('button[aria-label="Zoom in"]').first().tap(); await sleep(200); }
    const scaleZ = await T(page, () => window.__T.viewRef().scale);
    const triZ = await T(page, (ds) => ds.map((d) => window.__T.w2s(d.x, d.y)), docs);
    for (const p of triZ) { await page.touchscreen.tap(Math.round(p.x), Math.round(p.y)); await sleep(450); }
    const sZ = await T(page, () => window.__T.state());
    const gap = Math.min(...[[0, 1], [1, 2], [0, 2]].map(([i, j]) => Math.hypot(triZ[i].x - triZ[j].x, triZ[i].y - triZ[j].y)));
    check(28, '375 zoomed in (the spots now over 22 px apart): the same three spots add three points', sZ.nodes.length === 3 && gap > 22,
      `${sZ.nodes.length} points, closest pair ${r2(gap)} px at scale ${r2(scaleZ)} (fit ${r2(scaleFit)})`);
    check('18-28', 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 36 (fix round 2, D8). Touch: tap each point to choose it. The chip grows
  // its point tools in that tap's commit; a touch click hit-tests after
  // pointerup, so before the fix it pressed whatever grown button now sat
  // under the finger (often ✓ Done, inking the path). The chip must already
  // be settling when that click arrives, the click must reach the canvas,
  // and the point is chosen. In a 375 x 667 room (the tester's walk); on a
  // cramped /draw band the plain chip now sits in the chrome row (item 37).
  {
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PD')}`, { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    const rect = await T(page, () => window.__T.rect());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const walk = [[331, 117], [295, 75], [294, 153], [241, 209], [268, 123]].map(([x, y]) => ({ x: Math.round(rect.x + x), y: Math.round(rect.y + 90 + y) }));
    for (const p of walk) { await page.touchscreen.tap(p.x, p.y); await sleep(600); }
    await T(page, () => {
      window.__d8 = [];
      const sig = () => [...(document.querySelector('.canvas-paper .pen-chip')?.querySelectorAll('button') || [])].map((b) => b.textContent.trim()).join('|');
      let down = '';
      document.addEventListener('pointerdown', () => { down = sig(); }, true);
      document.addEventListener('click', (e) => {
        const chip = document.querySelector('.canvas-paper .pen-chip');
        window.__d8.push({ grew: sig() !== down, settling: !!chip?.classList.contains('is-settling'), onChip: !!(chip && chip.contains(e.target)) });
      }, true);
    });
    const h0 = (await T(page, () => window.__T.history())) || 0;
    const picks = [];
    for (const i of [1, 2, 3, 4]) {
      const p = await T(page, (k) => window.__T.nodeAt(k), i);
      await page.touchscreen.tap(Math.round(p.x), Math.round(p.y)); await sleep(500);
      const s = await T(page, () => ({ ...window.__T.state(), inking: !!window.__T.penRef().inking }));
      const tools = await T(page, () => [...document.querySelectorAll('.canvas-paper .pen-chip button')].map((b) => b.textContent.trim()).join('|'));
      picks.push(`${i}:${s.nodes.length}/${s.selected}${s.inking ? '/inking' : ''}/${tools.startsWith('Sharp') ? 'tools' : 'plain'}`);
      if (s.nodes.length !== 5) break;
      await T(page, () => window.__T.acts().deselect()); await sleep(450);
    }
    const h1 = (await T(page, () => window.__T.history())) || 0;
    const clicks = await T(page, () => window.__d8);
    check(36, '375 room, touch: a tap on each point chooses it (the chip shows Sharp | Smooth); nothing is inked',
      picks.join(',') === '1:5/1/tools,2:5/2/tools,3:5/3/tools,4:5/4/tools' && h1 === h0, `${picks.join(',')}, history ${h0} -> ${h1}`);
    check(36, '375 room, touch: each choose tap\'s click found the grown chip already settling, and went to the canvas, not a chip button',
      clicks.length === 4 && clicks.every((c) => c.grew && c.settling && !c.onChip), JSON.stringify(clicks));
    check(36, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 37 (fix round 3, D1, D12, D13; replaces fix round 2's cramped-band row
  // gap). On the phone tier the chip has one fixed place in the bottom chrome
  // row in every state: right-aligned on the 8 px margin (Done in one spot),
  // centred on the row's chrome (the reactions button, the zoom pill on a
  // portrait phone), out of the drawing band (at most 7 px above it). The
  // reactions button and (portrait) the zoom pill step aside meanwhile, and
  // come back when the path ends. Done always reads "✓ Done". After a tap
  // chooses a point, no other point (or 8 px around it) is under the chip.
  // The dock does not move as the tips come and go (D12), and the round-3
  // tester's tall zigzag at 360 x 740 never taps it. The tips (stage 0 here)
  // do not move when the first point lands either, and never meet the chip
  // (on a landscape phone they used to jump up over the next tap).
  const phoneLayouts = [[320, 568, '/draw'], [360, 640, '/draw'], [360, 740, '/draw'], [375, 667, '/draw'], [390, 844, '/draw'], [412, 732, '/draw'],
    [320, 568, `/join/${roomCode('PD')}`], [375, 667, `/join/${roomCode('PD')}`], [667, 375, `/join/${roomCode('PD')}`]];
  for (const [w, h, path] of phoneLayouts) {
    const where = `${w}x${h} ${path.startsWith('/join') ? 'room' : '/draw'}`;
    const { page, context, errors } = await openStudio(server.base, path, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await T(page, () => window.__T.watchToasts());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    // The free band, as the testers measure it (rows with no chrome at 8%, 50% and 92% across).
    const band = await T(page, () => {
      const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const bare = (y) => [0.08, 0.5, 0.92].every((f) => document.elementFromPoint(r.left + r.width * f, y)?.classList.contains('overlay-canvas'));
      let best = { y0: 0, y1: 0 }; let s0 = null;
      for (let y = Math.ceil(r.top); y <= Math.floor(r.bottom); y += 2) { if (bare(y)) { if (s0 == null) s0 = y; if (y - s0 > best.y1 - best.y0) best = { y0: s0, y1: y }; } else s0 = null; }
      return { x0: r.left, x1: r.right, y0: best.y0, y1: best.y1 };
    });
    const chrome = () => T(page, () => {
      const look = (sel) => {
        const el = document.querySelector(sel);
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), hidden: getComputedStyle(el).visibility === 'hidden', tappable: !!top && el.contains(top) };
      };
      return { emoji: look('.reaction-picker'), zoom: look('.zoom-controls') };
    });
    const before = await chrome();
    const tipsBox = () => T(page, () => { const el = document.querySelector('.canvas-paper .pen-hint'); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; });
    const tips0 = await tipsBox();
    const zoomInRow = w <= 430; // portrait phones: the zoom pill is in the bottom row
    // Left of where the tips' close button sat on a landscape phone before
    // focus round 2 (the band's middle, about 75% across; item 44).
    const pts = [[0.2, 0.55], [0.42, 0.3], [0.64, 0.55]].map(([fx, fy]) => ({ x: Math.round(band.x0 + (band.x1 - band.x0) * fx), y: Math.round(band.y0 + (band.y1 - band.y0) * fy) }));
    for (const p of pts) { await page.touchscreen.tap(p.x, p.y); await sleep(500); }
    await sleep(350);
    const look = () => T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-chip');
      const r = el.getBoundingClientRect();
      const done = el.querySelector('.pen-chip-done').getBoundingClientRect();
      const pen = window.__T.penRef();
      const under = [];
      pen.nodes.forEach((n, j) => {
        if (j === pen.selected) return;
        const s = window.__T.w2s(n.x, n.y);
        for (const [dx, dy] of [[0, 0], [0, 8], [0, -8], [8, 0], [-8, 0]]) if (el.contains(document.elementFromPoint(s.x + dx, s.y + dy))) under.push(`point ${j} ${dx},${dy}`);
      });
      return {
        where: el.dataset.where, l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom),
        // The text on show (innerText leaves out a tick hidden by CSS, as the
        // round-2 data-fit="row" chip did: D13).
        done: `${Math.round(done.left)}..${Math.round(done.right)}`, doneText: el.querySelector('.pen-chip-done').innerText.replace(/\s+/g, ' ').trim(),
        labels: [...el.querySelectorAll('button')].map((x) => x.getAttribute('aria-label') || x.textContent.trim()).join('|'),
        under, n: pen.nodes.length, selected: pen.selected, hscroll: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    const plain = await look();
    const during = await chrome();
    const tips1 = await tipsBox();
    const apart = (a, b) => !a || !b || a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
    check(37, `${where}: the tips stay where they were when the points land, clear of the chip, and every tap added a point`,
      tips0 && tips1 && JSON.stringify(tips0) === JSON.stringify(tips1) && apart(tips1, plain) && plain.n === 3,
      `tips before ${JSON.stringify(tips0)} after ${JSON.stringify(tips1)}; chip ${plain.l}..${plain.r} x ${plain.t}..${plain.b}; ${plain.n} points`);
    const rowT = zoomInRow ? Math.min(before.emoji.t, before.zoom.t) : before.emoji.t;
    const rowB = zoomInRow ? Math.max(before.emoji.b, before.zoom.b) : before.emoji.b;
    const docked = (c) => c.where === 'row' && Math.abs(c.r - (w - 8)) <= 1 && Math.abs((c.t + c.b) / 2 - (rowT + rowB) / 2) <= 1.5 && c.t >= band.y1 - 8 && c.l >= 8 && !c.hscroll && c.under.length === 0;
    check(37, `${where}: with 3 points the plain chip (Cancel | ✓ Done) sits in the bottom chrome row, right-aligned, out of the band, over no point`,
      plain.n === 3 && docked(plain) && plain.labels === 'Cancel path|✓ Done' && plain.doneText === '✓ Done', `${JSON.stringify(plain)} band ${band.y0}..${band.y1} row ${rowT}..${rowB}`);
    check(37, `${where}: the reactions button${zoomInRow ? ' and the zoom pill' : ''} step aside while it is docked (not shown, not tappable)`,
      before.emoji.tappable && !before.emoji.hidden && during.emoji.hidden && !during.emoji.tappable && (!zoomInRow || (before.zoom.tappable && during.zoom.hidden && !during.zoom.tappable)),
      `before ${JSON.stringify(before)} during ${JSON.stringify(during)}`);
    // Choose the middle point: the wider chip stays in the same place, Done
    // in the same spot with its tick, and no other point is under it.
    const mid = await T(page, () => window.__T.nodeAt(1));
    await page.touchscreen.tap(Math.round(mid.x), Math.round(mid.y)); await sleep(500);
    const chosen = await look();
    check(37, `${where}: a point chosen, the chip (Sharp | Smooth | 🗑 | ✕ | ✓ Done) stays in that place, Done in the same spot, no other point under it`,
      chosen.selected === 1 && docked(chosen) && chosen.done === plain.done && chosen.doneText === '✓ Done'
      && chosen.labels === 'Sharp|Smooth|Delete point|Cancel path|✓ Done', JSON.stringify(chosen));
    if (w === 360 && h === 740 || w === 412) {
      // D12: the tips going away does not move it. Hide them (✕ twice: the
      // three steps, then the editing line), let go, and look again.
      for (let k = 0; k < 2; k += 1) {
        const x = await T(page, () => window.__T.box(document.querySelector('.canvas-paper .pen-hint button')));
        if (x) { await page.touchscreen.tap(Math.round((x.x0 + x.x1) / 2), Math.round((x.y0 + x.y1) / 2)); await sleep(600); }
      }
      await T(page, () => window.__T.acts().deselect()); await sleep(600);
      const noTips = await look();
      const tipsGone = await T(page, () => !document.querySelector('.canvas-paper .pen-hint'));
      check(37, `${where}: with the tips gone the plain chip is in the same place as with them (D12)`,
        tipsGone && noTips.where === 'row' && noTips.l === plain.l && noTips.t === plain.t && noTips.r === plain.r, `tips gone ${tipsGone}: ${JSON.stringify(noTips)} vs ${JSON.stringify(plain)}`);
    } else {
      await T(page, () => window.__T.acts().deselect()); await sleep(600);
    }
    if (w === 360 && h === 740) {
      // The round-3 tester's tall zigzag up the middle of the band (its 7th
      // tap pressed the plain chip's Done before this fix): every next tap
      // finds the canvas, and the path gets all 7 points.
      await T(page, () => window.__T.acts().cancel()); await sleep(400);
      const M = 22; const fy0 = band.y0 + M; const fy1 = band.y1 - M; const cx = (band.x0 + band.x1) / 2;
      const zig = Array.from({ length: 7 }, (_, i) => ({ x: Math.round(cx + (i % 2 ? 60 : -60)), y: Math.round(fy1 - 10 - (i * (fy1 - fy0 - 20)) / 6) }));
      const onChip = [];
      for (const p of zig) {
        if (await T(page, ({ x, y }) => !!document.elementFromPoint(x, y)?.closest?.('.pen-chip'), p)) onChip.push(`${p.x},${p.y}`);
        await page.touchscreen.tap(p.x, p.y); await sleep(450);
      }
      const zn = (await T(page, () => window.__T.state())).nodes.length;
      check(37, `${where}: the tall zigzag (7 taps up the band) never taps the chip and gets 7 points`, onChip.length === 0 && zn === 7, `${zn} points, on the chip: ${onChip.join(' ') || 'none'}`);
    }
    // ✕ on the docked chip throws the path away (the toast); a new path's
    // Done inks it; then the reactions button and the zoom pill are back.
    await sleep(350);
    await page.locator('.canvas-paper .pen-chip button[aria-label="Cancel path"]').tap(); await sleep(300);
    const gone = await T(page, () => ({ n: window.__T.state().nodes.length, toasts: window.__T.toasts() }));
    for (const p of pts.slice(0, 2)) { await page.touchscreen.tap(p.x, p.y); await sleep(500); }
    const h0 = (await T(page, () => window.__T.history())) || 0;
    await sleep(350);
    await page.locator('.canvas-paper .pen-chip .pen-chip-done').tap();
    await inked(page);
    const h1 = (await T(page, () => window.__T.history())) || 0;
    const after = await chrome();
    check(37, `${where}: the docked chip's ✕ throws the path away and its Done inks a path; then the reactions button${zoomInRow ? ' and the zoom pill are' : ' is'} back and tappable`,
      gone.n === 0 && gone.toasts.some((t) => t.includes('Path thrown away')) && h1 === h0 + 1
      && !after.emoji.hidden && after.emoji.tappable && (!zoomInRow || (!after.zoom.hidden && after.zoom.tappable)),
      `after ✕ ${gone.n} points, toasts ${JSON.stringify(gone.toasts)}; history ${h0} -> ${h1}; after ${JSON.stringify(after)}`);
    check(37, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 38 (fix round 2, D9). The room note at the top of the canvas
  // (.room-prompt-chip) without data-pen-avoid: the chip still keeps clear of
  // it (found by its class), and when the note grows over the chip (opened to
  // show all its words) the chip moves without waiting for a tap (a
  // ResizeObserver re-measures). On the tablet tier since fix round 3 (the
  // phone tier docks the chip in the bottom row, away from the notes).
  {
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PN')}`, { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false });
    await until(() => T(page, () => !!document.querySelector('.room-prompt-chip')), 'the room note', 10_000);
    await T(page, () => { for (const el of document.querySelectorAll('.room-prompt-chip')) el.removeAttribute('data-pen-avoid'); });
    const rect = await T(page, () => window.__T.rect());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    for (const [fx, fy] of [[0.3, 0.35], [0.6, 0.4]]) { await page.touchscreen.tap(Math.round(rect.x + rect.w * fx), Math.round(rect.y + rect.h * fy)); await sleep(500); }
    const geo = () => T(page, () => {
      const box = (el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
      const chip = box(document.querySelector('.canvas-paper .pen-chip'));
      const notes = [...document.querySelectorAll('.room-prompt-chip')].map(box);
      // The obstacles the studio measured (A11), back in client px.
      const ref = window.__T.findRef((c) => c && typeof c === 'object' && Array.isArray(c.obstacles) && 'chipSig' in c);
      const b = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const measured = ref.current.obstacles.map((o) => ({ l: Math.round(o.l + b.left), t: Math.round(o.t + b.top), r: Math.round(o.r + b.left), b: Math.round(o.b + b.top) }));
      return {
        chip,
        notes,
        noteMeasured: notes.every((n) => measured.some((m) => Math.abs(m.l - n.l) <= 1 && Math.abs(m.t - n.t) <= 1 && Math.abs(m.r - n.r) <= 1 && Math.abs(m.b - n.b) <= 1)),
        clear: notes.every((n) => chip.r <= n.l || chip.l >= n.r || chip.b <= n.t || chip.t >= n.b),
      };
    });
    const g1 = await geo();
    check(38, '1024x768 tablet room: with the note\'s data-pen-avoid gone, the studio still measures the room note as chrome to keep clear of, and the chip is clear of it',
      g1.notes.length > 0 && g1.noteMeasured && g1.clear, JSON.stringify(g1));
    // Grow the first note down past the chip's top (as an opened note would).
    await T(page, (to) => { const n = document.querySelector('.room-prompt-chip'); n.style.minHeight = `${to - n.getBoundingClientRect().top}px`; }, g1.chip.t + 20);
    await sleep(500);
    const g2 = await geo();
    check(38, '1024x768 tablet room: when the note grows over the chip, the chip moves clear of it with no tap', g2.notes[0].b > g1.chip.t && g2.noteMeasured && g2.clear, JSON.stringify(g2));
    check(38, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 39 (fix round 2, D10). A tap on the tips' words places a point under
  // them (they let taps through): the tips fade right down while it is there,
  // so the point shows; with no point under them they are back.
  {
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const tips = await T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-hint li');
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    });
    const look = () => T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-hint');
      return { under: el.hasAttribute('data-under'), opacity: Number(getComputedStyle(el).opacity), n: window.__T.state().nodes.length };
    });
    const before = await look();
    await page.touchscreen.tap(tips.x, tips.y); await sleep(500);
    const onTips = await look();
    const at = await T(page, () => window.__T.nodeAt(0));
    const rect = await T(page, () => window.__T.rect());
    await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.5), Math.round(rect.y + 60)); await sleep(500);
    const second = await look();
    await T(page, () => window.__T.acts().cancel()); await sleep(500);
    const after = await look();
    check(39, '375 /draw: a tap on the tips\' words places a point there, and the tips fade to 0.25 so it shows; still faded with a second point elsewhere',
      before.n === 0 && !before.under && before.opacity > 0.9 && onTips.n === 1 && Math.hypot(at.x - tips.x, at.y - tips.y) < 2
      && onTips.under && onTips.opacity <= 0.3 && second.n === 2 && second.under,
      `before ${JSON.stringify(before)}, on tips ${JSON.stringify(onTips)} (point ${Math.round(at.x)},${Math.round(at.y)} for tap ${tips.x},${tips.y}), second ${JSON.stringify(second)}`);
    check(39, '375 /draw: with the path thrown away the tips are back at full strength', after.n === 0 && !after.under && after.opacity > 0.9, JSON.stringify(after));
    check(39, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 40 (focus round 2, D1 residual). Once the first point lands, the zoom
  // pill and the reactions button step aside and the bottom row is free
  // canvas, so a person can put points in it. The focus-verify tester's
  // frame: a rectangle over the whole band with its bottom edge on the row's
  // centre line and its right edge 34 px left of the plain chip; then a tap
  // chooses the right-middle point. The wide chosen-point chip cannot dock
  // then (a point is under its spot): it must slide along the row or go over
  // the quick bar, drawn above it, never beside the path over another point
  // (before the fix it went to the top of the band over the top corners, and
  // the next tap, on the top-right corner, pressed Delete point). Tips off.
  for (const [w, h, path] of [[320, 568, '/draw'], [360, 640, '/draw'], [375, 667, `/join/${roomCode('PF')}`], [667, 375, `/join/${roomCode('PF')}`], [844, 390, '/draw']]) {
    const where = `${w}x${h} ${path.startsWith('/join') ? 'room' : '/draw'}`;
    const { page, context, errors } = await openStudio(server.base, path, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await T(page, () => window.__T.watchToasts());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const geo = await T(page, () => {
      const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const bare = (y) => [0.08, 0.5, 0.92].every((f) => document.elementFromPoint(r.left + r.width * f, y)?.classList.contains('overlay-canvas'));
      let best = { y0: 0, y1: 0 }; let s0 = null;
      for (let y = Math.ceil(Math.max(r.top, 0)); y <= Math.floor(r.bottom); y += 2) { if (bare(y)) { if (s0 == null) s0 = y; if (y - s0 > best.y1 - best.y0) best = { y0: s0, y1: y }; } else s0 = null; }
      const row = [document.querySelector('.zoom-controls'), document.querySelector('.reaction-picker')].map((e) => e?.getBoundingClientRect()).filter((q) => q && (q.top + q.bottom) / 2 > innerHeight / 2);
      return { band: best, rowMid: Math.round((Math.min(...row.map((q) => q.top)) + Math.max(...row.map((q) => q.bottom))) / 2) };
    });
    const L = 26; const T0 = geo.band.y0 + 26; const B = geo.rowMid; const MY = Math.round((T0 + B) / 2);
    await page.touchscreen.tap(L, T0); await sleep(480);
    const c1 = await T(page, () => window.__T.chip().box);
    const R = Math.round(c1.x0 - 34);
    for (const [x, y] of [[R, T0], [R, MY], [R, B], [L, B], [L, MY]]) { await page.touchscreen.tap(x, y); await sleep(480); }
    const n6 = await T(page, () => window.__T.state().nodes.length);
    await page.touchscreen.tap(R, MY); await sleep(520);
    const look = () => T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-chip');
      const tray = document.querySelector('.canvas-paper .pen-chip-tray');
      const pen = window.__T.penRef();
      const under = [];
      pen.nodes.forEach((n, j) => {
        if (j === pen.selected) return;
        const s = window.__T.w2s(n.x, n.y);
        for (const [dx, dy] of [[0, 0], [0, 8], [0, -8], [8, 0], [-8, 0]]) { const e = document.elementFromPoint(s.x + dx, s.y + dy); if (el.contains(e) || tray?.contains(e)) under.push(`point ${j} ${dx},${dy}`); }
      });
      const done = el.querySelector('.pen-chip-done');
      const d = done.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        where: el.dataset.where, selected: pen.selected, n: pen.nodes.length, under,
        box: `${Math.round(r.left)}..${Math.round(r.right)} x ${Math.round(r.top)}..${Math.round(r.bottom)}`,
        doneOnTop: document.elementFromPoint((d.left + d.right) / 2, (d.top + d.bottom) / 2) === done,
        done: { x: Math.round((d.left + d.right) / 2), y: Math.round((d.top + d.bottom) / 2) },
      };
    });
    const chosen = await look();
    check(40, `${where}: the frame's 6 taps make 6 points; with the right-middle point chosen, the chip is in the row (its point buttons on the tray over the quick bar when the row has no room: item 45), over no other point`,
      n6 === 6 && chosen.selected === 2 && chosen.where === 'row' && chosen.under.length === 0 && chosen.doneOnTop,
      `${n6} points; ${JSON.stringify(chosen)}`);
    await page.touchscreen.tap(R, T0); await sleep(600);
    const next = await T(page, () => ({ ...window.__T.state(), inking: !!window.__T.penRef().inking }));
    check(40, `${where}: the next tap, on the top-right corner, chooses that corner (no chip button pressed)`,
      next.selected === 1 && next.nodes.length === 6 && !next.inking, `selected ${next.selected}, ${next.nodes.length} points`);
    // The chip where it now is (chosen again: the right-middle point): its
    // Done inks the path.
    await page.touchscreen.tap(R, MY); await sleep(520);
    const again = await look();
    const h0 = (await T(page, () => window.__T.history())) || 0;
    await page.touchscreen.tap(again.done.x, again.done.y);
    await inked(page);
    const h1 = (await T(page, () => window.__T.history())) || 0;
    check(40, `${where}: Done on the chip there inks the path`, again.selected === 2 && h1 === h0 + 1, `${JSON.stringify(again)}; history ${h0} -> ${h1}`);
    check(40, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 41 (focus round 2, N4). On the phone tier Done never moves while the
  // chip changes around it (Done enabled at the 2nd point; the chosen chip
  // shrinking back after a let-go), so it must not settle then: before the
  // fix a quick tap on Done within 300 ms fell through, added a point in the
  // row under Done, and that point pushed the chip out of its dock. The rest
  // of the chip still settles, and so does Done when it has just arrived.
  for (const [w, h] of [[375, 667], [360, 640]]) {
    const where = `${w}x${h} /draw`;
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const rect = await T(page, () => window.__T.rect());
    const P1 = { x: Math.round(rect.x + w * 0.25), y: Math.round(rect.y + 40) };
    const P2 = { x: Math.round(rect.x + w * 0.7), y: Math.round(rect.y + 90) };
    const doneState = () => T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-chip');
      const d = el?.querySelector('.pen-chip-done');
      if (!d) return null;
      const q = d.getBoundingClientRect();
      return { x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2), settling: el.classList.contains('is-settling'), live: getComputedStyle(d).pointerEvents !== 'none', where: el.dataset.where };
    });
    const outcomes = [];
    let arrived = null;
    let enabled = null;
    for (const [kind, d] of [['2nd point', 80], ['2nd point', 160], ['let go', 80], ['let go', 160]]) {
      await page.touchscreen.tap(P1.x, P1.y); await sleep(30);
      const first = await doneState();
      if (!arrived) arrived = first;
      await sleep(450);
      const spot = await doneState();
      await page.touchscreen.tap(P2.x, P2.y);
      if (kind === 'let go') {
        await sleep(480);
        const p0 = await T(page, () => window.__T.nodeAt(0));
        await page.touchscreen.tap(Math.round(p0.x), Math.round(p0.y)); await sleep(480); // choose point 0
        await page.touchscreen.tap(Math.round(rect.x + w * 0.5), Math.round(rect.y + 200)); // let go on empty canvas
      }
      await sleep(Math.max(0, d - 30));
      const at = await doneState();
      if (kind === '2nd point' && !enabled) enabled = at;
      const h0 = (await T(page, () => window.__T.history())) || 0;
      await page.touchscreen.tap(spot.x, spot.y); await sleep(250);
      await until(() => T(page, () => !window.__T.penRef().inking), 'no inking', 60_000);
      await sleep(150);
      const s = await T(page, () => window.__T.state().nodes.length);
      const h1 = (await T(page, () => window.__T.history())) || 0;
      outcomes.push({ kind, d, spotSame: !!at && at.x === spot.x && at.y === spot.y, inked: s === 0 && h1 === h0 + 1, points: s, history: `${h0}->${h1}` });
      if (s) { await T(page, () => window.__T.acts().cancel()); }
      await sleep(400);
    }
    check(41, `${where}: Done tapped 80 and 160 ms after the 2nd point lands, or after a let-go shrinks the chosen chip, inks the path (Done never moved)`,
      outcomes.every((o) => o.spotSame && o.inked), JSON.stringify(outcomes));
    check(41, `${where}: the chip still settles when it arrives (Done too), and only around Done when Done is enabled in place`,
      arrived && arrived.settling && !arrived.live && enabled && enabled.settling && enabled.live, `arrived ${JSON.stringify(arrived)} enabled ${JSON.stringify(enabled)}`);
    check(41, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 42 (focus round 2, N2). A room's floating theme vote card lives in the
  // docked chip's corner (right 8px, 84px up) and was lifted above the zoom
  // pill only up to 430 px wide: on wider phone-tier screens it covered
  // Cancel and Done for the vote's 45 s, and a tap on Done cast a vote. While
  // the chip is docked it now sits above the row at every phone width.
  for (const [w, h] of [[768, 1024], [667, 375], [440, 956]]) {
    const where = `${w}x${h} room`;
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PV')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    const tier = await T(page, () => document.querySelector('.studio-shell')?.dataset.layout);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const rect = await T(page, () => window.__T.rect());
    const top = Math.max(rect.y, 0) + 170;
    const pts = [[0.25, 0], [0.5, 40], [0.75, 0]].map(([fx, dy]) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(top + dy) }));
    for (const p of pts) { await page.touchscreen.tap(p.x, p.y); await sleep(480); }
    await T(page, () => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'vote_start' })));
    await until(() => T(page, () => !!document.querySelector('.cc-vote-floating')), 'the vote card', 10_000);
    await sleep(500);
    const look = () => T(page, () => {
      const el = document.querySelector('.canvas-paper .pen-chip');
      const card = document.querySelector('.cc-vote-floating').getBoundingClientRect();
      const c = el.getBoundingClientRect();
      const presses = [...el.querySelectorAll('button')].map((b) => {
        const q = b.getBoundingClientRect();
        return el.contains(document.elementFromPoint((q.left + q.right) / 2, (q.top + q.bottom) / 2));
      });
      return {
        where: el.dataset.where, apart: c.bottom <= card.top || card.bottom <= c.top || c.right <= card.left || card.right <= c.left, presses: presses.every(Boolean),
        chip: `${Math.round(c.left)}..${Math.round(c.right)} x ${Math.round(c.top)}..${Math.round(c.bottom)}`, card: `${Math.round(card.left)}..${Math.round(card.right)} x ${Math.round(card.top)}..${Math.round(card.bottom)}`,
        cardOnScreen: card.top >= 0 && card.bottom <= innerHeight,
      };
    });
    const plain = await look();
    const p1 = await T(page, () => window.__T.nodeAt(1));
    await page.touchscreen.tap(Math.round(p1.x), Math.round(p1.y)); await sleep(500);
    const chosen = await look();
    check(42, `${where} (${tier}): with a theme vote running, the vote card is clear of the docked chip, plain and with a point chosen, and on screen`,
      tier === 'phone' && plain.where === 'row' && plain.apart && plain.presses && chosen.where === 'row' && chosen.apart && chosen.presses && plain.cardOnScreen,
      `plain ${JSON.stringify(plain)} chosen ${JSON.stringify(chosen)}`);
    await T(page, () => window.__T.acts().deselect()); await sleep(500);
    const done = await T(page, () => { const q = document.querySelector('.canvas-paper .pen-chip .pen-chip-done').getBoundingClientRect(); return { x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2) }; });
    const h0 = (await T(page, () => window.__T.history())) || 0;
    await page.touchscreen.tap(done.x, done.y);
    // (Not inked() : before the fix this tap cast a vote and nothing inked.)
    await until(() => T(page, () => !window.__T.penRef().inking && window.__T.penRef().nodes.length === 0), 'the ink', 8_000).catch(() => {});
    await sleep(150);
    const after = await T(page, () => ({ h: window.__T.history() || 0, picked: document.querySelector('.cc-vote-floating .vote-option.is-picked')?.textContent || null }));
    check(42, `${where}: a tap on Done inks the path and casts no vote`, after.h === h0 + 1 && !after.picked, `history ${h0} -> ${after.h}, picked ${after.picked}`);
    check(42, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 43 (focus round 2, N5). A room's ambient chat lines (z-index 26, taps go
  // through them) were drawn over the docked chip's buttons on a portrait
  // phone. The chip now sits above them: at every button's centre, and over
  // a grid across the chip, the chip is on top (measured by letting the chat
  // lines take hit tests for one pass).
  for (const [w, h] of [[375, 667], [440, 956]]) {
    const where = `${w}x${h} room`;
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PA')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const rect = await T(page, () => window.__T.rect());
    const top = Math.max(rect.y, 0) + 190;
    for (const [fx, dy] of [[0.25, 0], [0.5, 40], [0.75, 0]]) { await page.touchscreen.tap(Math.round(rect.x + rect.w * fx), Math.round(top + dy)); await sleep(480); }
    for (let i = 0; i < 4; i += 1) {
      await T(page, (k) => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'chat', message: `hello there number ${k + 1} from the pen test` })), i);
      await sleep(300);
    }
    await until(() => T(page, () => document.querySelectorAll('.cc-ambient-line').length >= 3), 'the chat lines', 10_000).catch(() => {});
    await sleep(300);
    const look = () => T(page, () => {
      const chip = document.querySelector('.canvas-paper .pen-chip');
      const c = chip.getBoundingClientRect();
      const lines = [...document.querySelectorAll('.cc-ambient-line')];
      const all = lines.flatMap((l) => [l, ...l.querySelectorAll('*')]);
      for (const e of all) e.style.pointerEvents = 'auto';
      const isLine = (e) => !!e && lines.some((l) => l === e || l.contains(e));
      const buttons = [...chip.querySelectorAll('button')].filter((b) => isLine(document.elementFromPoint((b.getBoundingClientRect().left + b.getBoundingClientRect().right) / 2, (b.getBoundingClientRect().top + b.getBoundingClientRect().bottom) / 2))).map((b) => b.getAttribute('aria-label') || b.textContent.trim());
      let over = 0;
      for (let i = 1; i <= 15; i += 1) for (let j = 1; j <= 4; j += 1) if (isLine(document.elementFromPoint(c.left + (c.width * i) / 16, c.top + (c.height * j) / 5))) over += 1;
      // Do the lines reach the chip at all (else this proves nothing)?
      const reach = lines.some((l) => { const q = l.getBoundingClientRect(); return q.left < c.right && c.left < q.right && q.top < c.bottom && c.top < q.bottom; });
      for (const e of all) e.style.pointerEvents = '';
      return { where: chip.dataset.where, lines: lines.length, reach, buttonsUnder: buttons, gridOver: over };
    });
    const plain = await look();
    const p1 = await T(page, () => window.__T.nodeAt(1));
    await page.touchscreen.tap(Math.round(p1.x), Math.round(p1.y)); await sleep(500);
    const chosen = await look();
    check(43, `${where}: with chat lines over the docked chip's row, the chip (plain and with a point chosen) is drawn on top of them`,
      plain.lines >= 3 && (plain.reach || chosen.reach) && plain.buttonsUnder.length === 0 && plain.gridOver === 0 && chosen.buttonsUnder.length === 0 && chosen.gridOver === 0,
      `plain ${JSON.stringify(plain)} chosen ${JSON.stringify(chosen)}`);
    check(43, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 44 (focus round 2, N3). On a landscape phone the drawing band is short
  // (about 60 to 110 px), and the tips (148 px up on the whole phone tier
  // since focus round 1) sat in its middle, where their close button's 44 px
  // hit area took a first-time painter's taps. They now sit in the bottom row (the
  // zoom pill is top right there, so the row holds only the reactions
  // button): their bottom on the button's, just right of it, clear of the
  // docked plain chip, and still when the points land.
  for (const [w, h, path] of [[667, 375, `/join/${roomCode('PT')}`], [640, 360, `/join/${roomCode('PT')}`], [740, 360, '/draw'], [844, 390, '/draw']]) {
    const where = `${w}x${h} ${path.startsWith('/join') ? 'room' : '/draw'}`;
    const { page, context, errors } = await openStudio(server.base, path, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    const look = () => T(page, () => {
      const box = (e) => { const q = e.getBoundingClientRect(); return { l: Math.round(q.left), t: Math.round(q.top), r: Math.round(q.right), b: Math.round(q.bottom) }; };
      const tips = document.querySelector('.canvas-paper .pen-hint');
      const x = tips.querySelector('button');
      const xr = x.getBoundingClientRect();
      // The close button's real hit area (its 44 px ::after included).
      let y0 = 1e9; let y1 = -1;
      for (let yy = xr.top - 14; yy <= xr.bottom + 14; yy += 1) for (let xx = xr.left - 14; xx <= xr.right + 14; xx += 2) { const e = document.elementFromPoint(xx, yy); if (e && (e === x || x.contains(e))) { y0 = Math.min(y0, yy); y1 = Math.max(y1, yy); } }
      const chip = document.querySelector('.canvas-paper .pen-chip');
      return { tips: box(tips), react: box(document.querySelector('.reaction-picker')), hit: `${Math.round(y0)}..${Math.round(y1)}`, hitTop: y0, chip: chip && chip.dataset.where ? box(chip) : null, hscroll: document.documentElement.scrollWidth > innerWidth };
    });
    const before = await look();
    // Three taps across the middle of the free band (the longest run of rows
    // that are bare canvas at 30, 50 and 70% across).
    const band = await T(page, () => {
      const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const bare = (y) => [0.3, 0.5, 0.7].every((f) => document.elementFromPoint(r.left + r.width * f, y)?.classList.contains('overlay-canvas'));
      let best = { y0: 0, y1: 0 }; let s0 = null;
      for (let y = Math.ceil(Math.max(r.top, 0)); y <= Math.floor(r.bottom); y += 2) { if (bare(y)) { if (s0 == null) s0 = y; if (y - s0 > best.y1 - best.y0) best = { y0: s0, y1: y }; } else s0 = null; }
      return { x0: r.left, w: r.width, mid: Math.round((best.y0 + best.y1) / 2) };
    });
    for (const fx of [0.3, 0.5, 0.7]) { await page.touchscreen.tap(Math.round(band.x0 + band.w * fx), band.mid); await sleep(480); }
    const after = await look();
    const n = await T(page, () => window.__T.state().nodes.length);
    const apart = (a, b) => a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
    check(44, `${where}: the tips sit in the bottom row (bottom on the reactions button's, just right of it), their close button's hit area too, out of the band`,
      Math.abs(before.tips.b - before.react.b) <= 2 && before.tips.l >= before.react.r + 4 && before.hitTop >= before.react.t - 2 && !before.hscroll,
      JSON.stringify(before));
    check(44, `${where}: they stay put as three points land, clear of the docked plain chip`,
      n === 3 && JSON.stringify(after.tips) === JSON.stringify(before.tips) && after.chip && apart(after.tips, after.chip), `${n} points; ${JSON.stringify(after)}`);
    check(44, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 45 (pen focus fix round 1, FV2-1; the orchestrator's decision). With
  // points in the freed bottom row the chosen-point chip had no room there
  // and went over the quick bar, right-aligned: it hid 7 or 8 of the bar's 8
  // buttons and put ✓ Done exactly where Undo was, so a reach for Undo inked
  // the path (in a room, for good). Now, on phones up to 430 px wide, Sharp
  // and Smooth are icon buttons; the chip slides along the row first; and
  // when the row has no room it splits: ✕ and ✓ Done stay in the row, and
  // Sharp, Smooth and the bin go to a point tray over the bar's left end,
  // never over Chat or Undo. The frame of item 40, the right-middle point
  // chosen (and dragged: a path change to take back), then a real tap on the
  // quick bar's Undo spot, Smooth on the tray, a let-go, and Done.
  for (const [w, h, path] of [[320, 568, '/draw'], [360, 640, '/draw'], [375, 667, `/join/${roomCode('PU')}`], [390, 844, '/draw'], [412, 732, `/join/${roomCode('PU')}`], [667, 375, `/join/${roomCode('PU')}`]]) {
    const where = `${w}x${h} ${path.startsWith('/join') ? 'room' : '/draw'}`;
    const { page, context, errors, sent } = await openStudio(server.base, path, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    // The quick bar's buttons, with no path open.
    const bar = await T(page, () => [...document.querySelectorAll('.mobile-quickbar button')].filter((b) => b.getClientRects().length).map((b) => {
      const q = b.getBoundingClientRect();
      return { label: (b.getAttribute('aria-label') || b.innerText).trim().replace(/\s+/g, ' ').slice(0, 24), undo: b.classList.contains('qb-undo'), chat: /chat/i.test(b.innerText), x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2) };
    }));
    const undo = bar.find((b) => b.undo);
    const geo = await T(page, () => {
      const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const bare = (y) => [0.08, 0.5, 0.92].every((f) => document.elementFromPoint(r.left + r.width * f, y)?.classList.contains('overlay-canvas'));
      let best = { y0: 0, y1: 0 }; let s0 = null;
      for (let y = Math.ceil(Math.max(r.top, 0)); y <= Math.floor(r.bottom); y += 2) { if (bare(y)) { if (s0 == null) s0 = y; if (y - s0 > best.y1 - best.y0) best = { y0: s0, y1: y }; } else s0 = null; }
      const row = [document.querySelector('.zoom-controls'), document.querySelector('.reaction-picker')].map((e) => e?.getBoundingClientRect()).filter((q) => q && (q.top + q.bottom) / 2 > innerHeight / 2);
      return { band: best, rowMid: Math.round((Math.min(...row.map((q) => q.top)) + Math.max(...row.map((q) => q.bottom))) / 2) };
    });
    const L = 26; const T0 = geo.band.y0 + 26; const B = geo.rowMid; const MY = Math.round((T0 + B) / 2);
    await page.touchscreen.tap(L, T0); await sleep(480);
    const c1 = await T(page, () => window.__T.chip().box);
    const R = Math.round(c1.x0 - 34);
    for (const [x, y] of [[R, T0], [R, MY], [R, B], [L, B], [L, MY]]) { await page.touchscreen.tap(x, y); await sleep(480); }
    const n6 = await T(page, () => window.__T.state().nodes.length);
    await page.touchscreen.tap(R, MY); await sleep(600);
    // What the chip and the tray do to the quick bar and to the points.
    const look = () => T(page, (btns) => {
      const chip = document.querySelector('.canvas-paper .pen-chip');
      const tray = document.querySelector('.canvas-paper .pen-chip-tray');
      const shown = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
      const ours = (e) => !!e && (chip?.contains(e) || tray?.contains(e));
      const which = (e) => { const b = e?.closest?.('button'); return b ? (b.getAttribute('aria-label') || b.innerText).trim() : 'body'; };
      const barHits = btns.map((b) => { const e = document.elementFromPoint(b.x, b.y); return ours(e) ? { label: b.label, undo: b.undo, chat: b.chat, by: which(e) } : null; }).filter(Boolean);
      const pen = window.__T.penRef();
      const under = [];
      pen.nodes.forEach((n, j) => {
        if (j === pen.selected) return;
        const s = window.__T.w2s(n.x, n.y);
        for (const [dx, dy] of [[0, 0], [0, 8], [0, -8], [8, 0], [-8, 0]]) if (ours(document.elementFromPoint(s.x + dx, s.y + dy))) under.push(`point ${j} ${dx},${dy}`);
      });
      const qb = document.querySelector('.mobile-quickbar').getBoundingClientRect();
      const cr = chip.getBoundingClientRect();
      const visible = [...chip.querySelectorAll('button')].filter(shown).map((b) => (b.getAttribute('aria-label') || b.innerText).trim().replace(/\s+/g, ' '));
      const trayButtons = tray && shown(tray) ? [...tray.querySelectorAll('button')].filter(shown).map((b) => ({ name: (b.getAttribute('aria-label') || b.innerText).trim(), title: b.title, w: Math.round(b.getBoundingClientRect().width), word: shown(b.querySelector('.pen-chip-word')), glyph: shown(b.querySelector('.pen-chip-glyph')) })) : [];
      const kinds = [...chip.querySelectorAll('.pen-chip-kind')].concat(tray ? [...tray.querySelectorAll('.pen-chip-kind')] : []).filter(shown).map((b) => ({ name: b.getAttribute('aria-label'), title: b.title, w: Math.round(b.getBoundingClientRect().width), word: shown(b.querySelector('.pen-chip-word')), glyph: shown(b.querySelector('.pen-chip-glyph')) }));
      const d = chip.querySelector('.pen-chip-done').getBoundingClientRect();
      return {
        selected: pen.selected, n: pen.nodes.length, where: chip.dataset.where, split: chip.hasAttribute('data-split'),
        chipOverBar: cr.bottom > qb.top && cr.top < qb.bottom && cr.right > qb.left && cr.left < qb.right,
        chipBox: `${Math.round(cr.left)}..${Math.round(cr.right)} x ${Math.round(cr.top)}..${Math.round(cr.bottom)}`,
        tray: tray && shown(tray) ? (() => { const q = tray.getBoundingClientRect(); return `${Math.round(q.left)}..${Math.round(q.right)} x ${Math.round(q.top)}..${Math.round(q.bottom)}`; })() : null,
        visible, trayButtons, kinds, barHits, under,
        done: { x: Math.round((d.left + d.right) / 2), y: Math.round((d.top + d.bottom) / 2), onTop: document.elementFromPoint((d.left + d.right) / 2, (d.top + d.bottom) / 2)?.closest?.('.pen-chip-done') != null, text: chip.querySelector('.pen-chip-done').innerText.replace(/\s+/g, ' ').trim() },
      };
    }, bar);
    const chosen = await look();
    const narrow = w <= 430;
    const leaveOrDoneOnBar = chosen.barHits.filter((b) => /done|cancel|put/i.test(b.by));
    check(45, `${where}: the frame's 6 points, the right-middle point chosen: no point under the chip or the tray, Done on top and reading "✓ Done"`,
      n6 === 6 && chosen.selected === 2 && chosen.under.length === 0 && chosen.done.onTop && chosen.done.text === '✓ Done', `${n6} points; ${JSON.stringify(chosen)}`);
    check(45, `${where}: the quick bar's Undo and Chat are not under the chip or the tray; neither ✕ nor ✓ Done is on any quick-bar button; the chip itself is never over the bar`,
      !chosen.barHits.some((b) => b.undo || b.chat) && leaveOrDoneOnBar.length === 0 && !chosen.chipOverBar,
      `bar buttons under the chip or the tray: ${JSON.stringify(chosen.barHits)}; chip ${chosen.chipBox} (${chosen.where}${chosen.split ? ', split' : ''}), tray ${chosen.tray}`);
    check(45, `${where}: ${narrow ? 'Sharp and Smooth are 44 px icon buttons named "Sharp" / "Smooth", with their titles' : 'Sharp and Smooth keep their words (wider than 430 px)'}; a split chip shows only ✕ and ✓ Done, its tray Sharp, Smooth and the bin`,
      chosen.kinds.length === 2 && chosen.kinds.every((k) => (narrow ? k.glyph && !k.word && k.w === 44 : k.word && !k.glyph) && /^(Sharp|Smooth)$/.test(k.name) && /^(Sharp corner|Smooth curve) \(Alt-click a point\)$/.test(k.title))
      && (!chosen.split || (JSON.stringify(chosen.visible) === JSON.stringify(['Cancel path', '✓ Done']) && JSON.stringify(chosen.trayButtons.map((b) => b.name)) === JSON.stringify(['Sharp', 'Smooth', 'Delete point']))),
      JSON.stringify({ kinds: chosen.kinds, visible: chosen.visible, tray: chosen.trayButtons }));
    // Move the chosen point (a path change), then a real tap on the quick
    // bar's Undo spot: the path change is taken back; nothing is inked.
    const s0 = await T(page, () => ({ sel: window.__T.penRef().selected, past: window.__T.penRef().past.length, n: window.__T.penRef().nodes.length }));
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] });
    await sleep(500);
    await touch('touchStart', R, MY);
    for (let k = 1; k <= 10; k += 1) { await sleep(16); await touch('touchMove', R - k * 3, MY); }
    await sleep(16); await touch('touchEnd'); await sleep(700);
    const s1 = await T(page, () => ({ sel: window.__T.penRef().selected, past: window.__T.penRef().past.length, n: window.__T.penRef().nodes.length }));
    const onUndo = await T(page, ({ x, y }) => { const e = document.elementFromPoint(x, y); return e?.closest?.('.qb-undo') ? 'the quick bar Undo' : (e ? `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}` : null); }, undo);
    const h0 = (await T(page, () => window.__T.history())) || 0;
    const sent0 = sent.length;
    await page.touchscreen.tap(undo.x, undo.y); await sleep(900);
    const s2 = await T(page, () => ({ sel: window.__T.penRef().selected, past: window.__T.penRef().past.length, n: window.__T.penRef().nodes.length, inking: !!window.__T.penRef().inking }));
    const h1 = (await T(page, () => window.__T.history())) || 0;
    const ops = sent.slice(sent0).filter((f) => f && f.type === 'op').length;
    check(45, `${where}: with the point dragged, a real tap on the quick bar's Undo spot takes the drag back (the path stays open, nothing inked, nothing sent)`,
      s1.past === s0.past + 1 && s2.n === 6 && s2.past === s1.past - 1 && !s2.inking && h1 === h0 && ops === 0 && onUndo === 'the quick bar Undo',
      `before ${JSON.stringify(s0)} dragged ${JSON.stringify(s1)} after ${JSON.stringify(s2)}; on the Undo spot ${onUndo}; history ${h0} -> ${h1}; ops ${ops}`);
    // Smooth, on the tray when split (else on the chip), makes the point smooth.
    if ((await T(page, () => window.__T.penRef().selected)) !== 2) { await page.touchscreen.tap(R, MY); await sleep(600); }
    const again = await look();
    const smooth = await T(page, () => {
      const tray = document.querySelector('.canvas-paper .pen-chip-tray');
      const host = tray && tray.dataset.where === 'bar' ? tray : document.querySelector('.canvas-paper .pen-chip');
      const b = [...host.querySelectorAll('.pen-chip-kind')].find((e) => e.getAttribute('aria-label') === 'Smooth');
      const q = b.getBoundingClientRect();
      return { x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2), inTray: host === tray };
    });
    await page.touchscreen.tap(smooth.x, smooth.y); await sleep(400);
    const kind = await T(page, () => window.__T.penRef().nodes[2]?.kind);
    check(45, `${where}: Smooth (${smooth.inTray ? 'on the point tray' : 'on the chip'}) makes the chosen point smooth`, kind === 'smooth' && again.selected === 2, `kind ${kind}; ${JSON.stringify(again.barHits)}`);
    // Let go: the tray goes and every quick-bar button is back.
    await page.touchscreen.tap(Math.round((L + R) / 2), Math.round((T0 + MY) / 2)); await sleep(600);
    const back = await look();
    check(45, `${where}: a let-go gives every quick-bar button back and the plain chip is in the row`,
      back.selected == null && back.barHits.length === 0 && back.tray === null && back.where === 'row' && !back.split, JSON.stringify(back));
    // Choose again and press Done on the chip: the path inks.
    await page.touchscreen.tap(R, MY); await sleep(600);
    const last = await look();
    const hh0 = (await T(page, () => window.__T.history())) || 0;
    await page.touchscreen.tap(last.done.x, last.done.y);
    await inked(page);
    const hh1 = (await T(page, () => window.__T.history())) || 0;
    check(45, `${where}: ✓ Done (in the row) inks the path`, last.selected === 2 && hh1 === hh0 + 1, `${JSON.stringify(last.done)}; history ${hh0} -> ${hh1}`);
    check(45, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }


  // 46 (pen focus fix round 1, FV2-2). On the tablet tier the chip is placed
  // beside the path, and a room's floating vote card (z-index 40) was not
  // among the chrome it keeps clear of: it could sit over the chip, and every
  // press on Done cast a vote. The card is an obstacle now. A path drawn just
  // under the card: the chip's spot above the path would be on the card.
  {
    const where = '1024x768 tablet room';
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PW')}`, { viewport: { width: 1024, height: 768 }, isMobile: false, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    const tier = await T(page, () => document.querySelector('.studio-shell')?.dataset.layout);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
    await T(page, () => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'vote_start' })));
    await until(() => T(page, () => !!document.querySelector('.cc-vote-floating')), 'the vote card', 10_000);
    await sleep(600);
    const card = await T(page, () => { const q = document.querySelector('.cc-vote-floating').getBoundingClientRect(); return { l: q.left, t: q.top, r: q.right, b: q.bottom }; });
    // Three points under the card, right of the quick bar (free canvas
    // there): the chip's first spot, above the path, is on the card.
    const y = Math.round(Math.min(card.b + 36, 768 - 30));
    const pts = [[card.r - 160, y], [card.r - 90, y + 6], [card.r - 20, y]].map(([x, yy]) => ({ x: Math.round(x), y: Math.round(yy) }));
    for (const p of pts) { await page.touchscreen.tap(p.x, p.y); await sleep(480); }
    const look = () => T(page, () => {
      const chip = document.querySelector('.canvas-paper .pen-chip');
      const c = chip.getBoundingClientRect();
      const k = document.querySelector('.cc-vote-floating').getBoundingClientRect();
      const presses = [...chip.querySelectorAll('button')].filter((b) => b.getClientRects().length).every((b) => { const q = b.getBoundingClientRect(); return chip.contains(document.elementFromPoint((q.left + q.right) / 2, (q.top + q.bottom) / 2)); });
      return { where: chip.dataset.where, apart: c.bottom <= k.top || k.bottom <= c.top || c.right <= k.left || k.right <= c.left, presses, chip: `${Math.round(c.left)}..${Math.round(c.right)} x ${Math.round(c.top)}..${Math.round(c.bottom)}`, card: `${Math.round(k.left)}..${Math.round(k.right)} x ${Math.round(k.top)}..${Math.round(k.bottom)}` };
    });
    const plain = await look();
    const p1 = await T(page, () => window.__T.nodeAt(1));
    await page.touchscreen.tap(Math.round(p1.x), Math.round(p1.y)); await sleep(500);
    const chosen = await look();
    check(46, `${where} (${tier}): with a vote running, the chip (plain and with a point chosen) is clear of the vote card and every chip button takes its own press`,
      tier === 'tablet' && plain.apart && plain.presses && chosen.apart && chosen.presses, `plain ${JSON.stringify(plain)} chosen ${JSON.stringify(chosen)}`);
    await T(page, () => window.__T.acts().deselect()); await sleep(500);
    const done = await T(page, () => { const q = document.querySelector('.canvas-paper .pen-chip .pen-chip-done').getBoundingClientRect(); return { x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2) }; });
    const h0 = (await T(page, () => window.__T.history())) || 0;
    await page.touchscreen.tap(done.x, done.y);
    await until(() => T(page, () => !window.__T.penRef().inking && window.__T.penRef().nodes.length === 0), 'the ink', 8_000).catch(() => {});
    await sleep(150);
    const after = await T(page, () => ({ h: window.__T.history() || 0, picked: document.querySelector('.cc-vote-floating .vote-option.is-picked')?.textContent || null }));
    check(46, `${where}: a tap on Done inks the path and casts no vote`, after.h === h0 + 1 && !after.picked, `history ${h0} -> ${after.h}, picked ${after.picked}`);
    check(46, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 47 (pen focus fix round 1, FV2-3). The phone dock's row was measured
  // from the whole reactions picker, so a reactions menu left open (it opens
  // above the 😀 button) moved the dock 50 px up, into the canvas, for every
  // path while it stayed open. The row is measured from the 😀 button now.
  for (const [w, h, path] of [[375, 667, '/draw'], [360, 640, `/join/${roomCode('PR')}`]]) {
    const where = `${w}x${h} ${path.startsWith('/join') ? 'room' : '/draw'}`;
    const docks = {};
    for (const menu of [false, true]) {
      const { page, context, errors } = await openStudio(server.base, path, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
      await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
      await page.reload({ waitUntil: 'networkidle' });
      await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
      await sleep(1000);
      await page.evaluate(IN_PAGE);
      if (menu) { await page.locator('.reaction-toggle').tap(); await sleep(400); }
      const menuOpen = await T(page, () => !!document.querySelector('.reaction-menu'));
      await openBrushMenu(page);
      await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(350);
      const rect = await T(page, () => window.__T.rect());
      const top = Math.max(rect.y, 0) + (path.startsWith('/join') ? 190 : 60);
      for (const [fx, dy] of [[0.25, 0], [0.5, 40], [0.75, 0]]) { await page.touchscreen.tap(Math.round(rect.x + rect.w * fx), Math.round(top + dy)); await sleep(480); }
      const plain = await T(page, () => window.__T.chip().box);
      const p1 = await T(page, () => window.__T.nodeAt(1));
      await page.touchscreen.tap(Math.round(p1.x), Math.round(p1.y)); await sleep(500);
      const chosen = await T(page, () => window.__T.chip().box);
      docks[menu ? 'open' : 'closed'] = { menuOpen, plain, chosen, errors: errors.length };
      await context.close();
    }
    const { open, closed } = docks;
    check(47, `${where}: with the reactions menu left open the docked chip (plain and chosen) sits exactly where it does with the menu closed`,
      open.menuOpen && !closed.menuOpen && open.plain.y0 === closed.plain.y0 && open.plain.x1 === closed.plain.x1 && open.chosen.y0 === closed.chosen.y0 && open.errors === 0 && closed.errors === 0,
      JSON.stringify(docks));
  }

  // 48 (pen focus fix round 1, FV2-4). On phones wider than 430 px and in
  // landscape the vote card was lifted above the docked chip only once the
  // first pen point landed, so it moved under the person's next tap. It is
  // lifted as soon as pen mode is on, before the first point.
  for (const [w, h] of [[440, 956], [667, 375]]) {
    const where = `${w}x${h} room`;
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PJ')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await T(page, () => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'vote_start' })));
    await until(() => T(page, () => !!document.querySelector('.cc-vote-floating')), 'the vote card', 10_000);
    await sleep(500);
    const card = () => T(page, () => { const q = document.querySelector('.cc-vote-floating').getBoundingClientRect(); return `${Math.round(q.left)}..${Math.round(q.right)} x ${Math.round(q.top)}..${Math.round(q.bottom)}`; });
    const before = await card();
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(500);
    const penOnCard = await card();
    const rect = await T(page, () => window.__T.rect());
    // The first point, in the band's middle (below the room's top chrome).
    await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.3), Math.round(Math.max(rect.y, 0) + (h > 500 ? 300 : 190))); await sleep(500);
    const firstPoint = await card();
    const n = await T(page, () => window.__T.state().nodes.length);
    check(48, `${where}: the vote card is lifted when pen mode turns on and does not move when the first point lands`,
      n === 1 && penOnCard !== before && firstPoint === penOnCard, `before ${before}, pen mode on ${penOnCard}, first point ${firstPoint}, ${n} point(s)`);
    check(48, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 49 (pen focus fix round 1, FV2-5). A room's ambient chat lines (z-index
  // 26) were drawn over the pen tips on a landscape phone, where the tips sit
  // in the bottom row and the lines start. While the tips show, the lines
  // start above them (on portrait phones too).
  for (const [w, h] of [[667, 375], [640, 360], [375, 667]]) {
    const where = `${w}x${h} room`;
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PL')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(400);
    for (let i = 0; i < 3; i += 1) {
      await T(page, (k) => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'chat', message: `hello from the tips test, line ${k + 1}` })), i);
      await sleep(300);
    }
    await until(() => T(page, () => document.querySelectorAll('.cc-ambient-line').length >= 3), 'the chat lines', 10_000).catch(() => {});
    await sleep(400);
    const look = () => T(page, () => {
      const tips = document.querySelector('.canvas-paper .pen-hint');
      const t = tips.getBoundingClientRect();
      const lines = [...document.querySelectorAll('.cc-ambient-line')].map((l) => l.getBoundingClientRect());
      const overlap = lines.filter((q) => q.left < t.right && t.left < q.right && q.top < t.bottom && t.top < q.bottom).length;
      return { tips: `${Math.round(t.left)}..${Math.round(t.right)} x ${Math.round(t.top)}..${Math.round(t.bottom)}`, lines: lines.length, overlap, lowest: lines.length ? Math.round(Math.max(...lines.map((q) => q.bottom))) : null };
    });
    const before = await look();
    // The first point: the tips stay, the lines stay above them.
    const rect = await T(page, () => window.__T.rect());
    await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.6), Math.round(Math.max(rect.y, 0) + 140)); await sleep(500);
    const after = await look();
    check(49, `${where}: with the pen tips up and three chat lines, no chat line is drawn over the tips (before and after the first point)`,
      before.lines >= 3 && before.overlap === 0 && after.overlap === 0, `before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    check(49, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 50 (pen focus fix round 2, PFV1-1). On /draw in landscape the "Just you"
  // panel shortens the canvas box, which still runs under the quick bar, so
  // the dock fell back to 8 px above the box's bottom: under the quick bar
  // (z-index 27 under 70), with Cancel, ✕, Sharp, Smooth and the bin hidden
  // and, at 568x320, a tap on Done pressing the bar. The bar is the row's
  // floor now. Three points in the free band, the plain chip, a point chosen,
  // a let-go, then Done.
  for (const [w, h] of [[667, 325], [640, 360], [844, 340], [568, 320]]) {
    const where = `${w}x${h} /draw`;
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 2 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(500);
    const spots = await T(page, () => {
      const free = (x, y) => [[0, 0], [24, 0], [-24, 0], [0, 24], [0, -24]].every(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.classList.contains('overlay-canvas'));
      const out = [];
      for (let y = 30; y < innerHeight - 30 && out.length < 3; y += 6) for (let x = Math.round(innerWidth * 0.1); x < innerWidth * 0.45 && out.length < 3; x += 10) if (free(x, y) && !out.some((p) => Math.hypot(p[0] - x, p[1] - y) < 60)) out.push([x, y]);
      return out;
    });
    for (const [x, y] of spots) { await page.touchscreen.tap(x, y); await sleep(480); }
    const look = () => T(page, () => {
      const chip = document.querySelector('.canvas-paper .pen-chip');
      const tray = document.querySelector('.canvas-paper .pen-chip-tray');
      const trayOn = !!tray && tray.dataset.where === 'bar' && getComputedStyle(tray).display !== 'none';
      const bar = document.querySelector('.mobile-quickbar').getBoundingClientRect();
      const c = chip.getBoundingClientRect();
      const buttons = [...chip.querySelectorAll('button'), ...(trayOn ? tray.querySelectorAll('button') : [])].filter((b) => b.getClientRects().length && getComputedStyle(b).display !== 'none').map((b) => {
        const q = b.getBoundingClientRect();
        let seen = 0;
        // A grid point (4 px in from the button's edges, so the chip's own
        // rounded corner is not counted as cover) is seen when it hits the
        // chip (or the tray) it belongs to: the rounded buttons' corners hit
        // the chip's own background.
        const host = trayOn && tray.contains(b) ? tray : chip;
        for (let i = 0; i < 7; i += 1) for (let j = 0; j < 3; j += 1) if (host.contains(document.elementFromPoint(q.left + 4 + ((q.width - 8) * i) / 6, q.top + 4 + ((q.height - 8) * j) / 2))) seen += 1;
        return { name: (b.getAttribute('aria-label') || b.innerText).replace(/\s+/g, ' ').trim(), seen, bottom: Math.round(q.bottom), inTray: trayOn && tray.contains(b) };
      });
      const d = chip.querySelector('.pen-chip-done').getBoundingClientRect();
      return { n: window.__T.penRef().nodes.length, selected: window.__T.penRef().selected, where: chip.dataset.where, split: chip.hasAttribute('data-split'),
        chip: { t: Math.round(c.top), b: Math.round(c.bottom), l: Math.round(c.left), r: Math.round(c.right) }, barTop: Math.round(bar.top), buttons,
        done: { x: Math.round((d.left + d.right) / 2), y: Math.round((d.top + d.bottom) / 2) } };
    });
    const plain = await look();
    const p1 = await T(page, () => window.__T.nodeAt(1));
    await page.touchscreen.tap(Math.round(p1.x), Math.round(p1.y)); await sleep(700);
    const chosen = await look();
    await blur(page);
    await page.keyboard.press('Escape'); await sleep(600);
    const back = await look();
    const states = { plain, chosen, back };
    const hidden = Object.entries(states).flatMap(([k, s]) => s.buttons.filter((b) => b.seen < 21).map((b) => `${k}: ${b.name} ${b.seen}/21`));
    const underBar = Object.entries(states).flatMap(([k, s]) => s.buttons.filter((b) => !b.inTray && b.bottom > s.barTop).map((b) => `${k}: ${b.name} to ${b.bottom}, bar top ${s.barTop}`));
    // Room for the gap: the chip ends 4 px or more above the bar, as in the
    // rooms (not at 568x320, where the box holds 53 px above the bar: its
    // bottom padding may tuck under).
    const roomy = w !== 568;
    const gap = Object.entries(states).filter(([, s]) => roomy && s.chip.b > s.barTop - 4).map(([k, s]) => `${k}: chip to ${s.chip.b}, bar top ${s.barTop}`);
    check(50, `${where}: three points; the plain chip, the chosen-point chip and the chip after a let-go have every button fully on top (a 7x3 grid over each hits the chip), none under the quick bar${roomy ? ', the chip 4 px or more above it' : ''}`,
      spots.length === 3 && plain.n === 3 && chosen.selected === 1 && back.selected == null && hidden.length === 0 && underBar.length === 0 && gap.length === 0,
      `${spots.length} spots; hidden: ${hidden.join(' | ') || 'none'}; under the bar: ${underBar.join(' | ') || 'none'}; gap: ${gap.join(' | ') || 'ok'}; ${JSON.stringify({ plain: plain.chip, chosen: chosen.chip, barTop: plain.barTop, where: [plain.where, chosen.where, back.where] })}`);
    const h0 = (await T(page, () => window.__T.history())) || 0;
    await page.touchscreen.tap(back.done.x, back.done.y);
    await until(() => T(page, () => window.__T.penRef().nodes.length === 0), 'the ink', 20_000).catch(() => {});
    await sleep(300);
    const h1 = (await T(page, () => window.__T.history())) || 0;
    check(50, `${where}: a tap on Done's centre inks the path`, h1 === h0 + 1, `history ${h0} -> ${h1} (Done at ${back.done.x},${back.done.y})`);
    check(50, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 51 (pen focus fix round 2, PFV1-2). On a portrait phone a room's vote
  // card (z-index 40) sat 150 px up, over the pen tips (148 px up), and a tap
  // on the tips' close button cast a vote. While the device shows tips the
  // card sits above their place from pen-on and does not move as they come
  // (the three steps at pen-on; the editing line at the second point).
  const tipsAndCard = (page) => T(page, () => {
    const tips = document.querySelector('.canvas-paper .pen-hint');
    const card = document.querySelector('.cc-vote-floating').getBoundingClientRect();
    const box = (q) => `${Math.round(q.left)}..${Math.round(q.right)} x ${Math.round(q.top)}..${Math.round(q.bottom)}`;
    if (!tips || tips.classList.contains('is-gone')) return { tips: null, card: box(card) };
    const t = tips.getBoundingClientRect();
    const overlap = Math.round(Math.max(0, Math.min(t.right, card.right) - Math.max(t.left, card.left)) * Math.max(0, Math.min(t.bottom, card.bottom) - Math.max(t.top, card.top)));
    // The tips' words let taps through to the canvas (item 39): a grid point
    // counts as covered when it hits anything but the tips or the canvas.
    let other = 0;
    for (let i = 0; i < 9; i += 1) for (let j = 0; j < 3; j += 1) {
      const e = document.elementFromPoint(t.left + 4 + ((t.width - 8) * i) / 8, t.top + 4 + ((t.height - 8) * j) / 2);
      if (!tips.contains(e) && !e?.classList.contains('overlay-canvas')) other += 1;
    }
    const c = tips.querySelector('button').getBoundingClientRect();
    return { tips: box(t), card: box(card), cardTop: Math.round(card.top), overlap, other, close: { x: Math.round((c.left + c.right) / 2), y: Math.round((c.top + c.bottom) / 2) }, onScreen: card.top >= 0 && card.bottom <= innerHeight };
  });
  for (const [w, h, stage] of [[375, 667, 0], [320, 568, 0], [440, 956, 0], [390, 844, 1], [667, 375, 0]]) {
    const where = `${w}x${h} room, tips stage ${stage}`;
    const { page, context, errors, sent } = await openStudio(server.base, `/join/${roomCode('PT')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate((s) => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: s })), stage);
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await T(page, () => window.__T.findRef((c) => c instanceof WebSocket).current.send(JSON.stringify({ type: 'vote_start' })));
    await until(() => T(page, () => !!document.querySelector('.cc-vote-floating')), 'the vote card', 10_000);
    await sleep(500);
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(500);
    const penOn = await tipsAndCard(page);
    const rect = await T(page, () => window.__T.rect());
    // Two points in the band, left of the card (it is right-aligned, 92 px
    // or more from the left edge at these sizes).
    const top = Math.max(rect.y, 0) + (h > 500 ? 200 : 180);
    await page.touchscreen.tap(Math.round(rect.x + 30), top); await sleep(500);
    await page.touchscreen.tap(Math.round(rect.x + 75), top + 30); await sleep(600);
    const twoPoints = await tipsAndCard(page);
    const shown = twoPoints.tips ? twoPoints : null;
    const sent0 = sent.length;
    if (shown) { await page.touchscreen.tap(shown.close.x, shown.close.y); await sleep(600); }
    // The close button moves the tips on a stage (the three steps give way to
    // the editing line, which shows from the second point; that one goes).
    const after = await T(page, () => ({ penTips: JSON.parse(localStorage.getItem('happypaint:input-prefs:v1') || '{}').penTips, n: window.__T.penRef().nodes.length }));
    const votes = sent.slice(sent0).filter((f) => f && f.type === 'vote').length;
    check(51, `${where}: the vote card is clear of the tips (no overlap, all 27 grid points on the tips) and on screen, and it does not move from pen-on to the second point`,
      (stage === 1 || penOn.tips) && shown && shown.overlap === 0 && shown.other === 0 && (!penOn.tips || (penOn.overlap === 0 && penOn.other === 0)) && penOn.card === twoPoints.card && shown.onScreen,
      `pen on ${JSON.stringify(penOn)}; two points ${JSON.stringify(twoPoints)}`);
    check(51, `${where}: a tap on the tips' close button closes them and casts no vote`, shown && after.penTips === stage + 1 && votes === 0 && after.n === 2, `${JSON.stringify(after)}, vote frames ${votes}`);
    check(51, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 52 (pen focus fix round 2, PFV1-3). A reactions menu left open (it opens
  // above the 😀 button) was drawn over the tips' first steps until the first
  // point hid the picker. Pen mode on closes the menu; the 😀 button stays
  // and opens it again.
  for (const [w, h] of [[375, 667], [667, 375]]) {
    const where = `${w}x${h} room`;
    const { page, context, errors } = await openStudio(server.base, `/join/${roomCode('PM')}`, { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await page.evaluate(() => localStorage.setItem('happypaint:input-prefs:v1', JSON.stringify({ penTips: 0 })));
    await page.reload({ waitUntil: 'networkidle' });
    await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio again', 30_000);
    await sleep(1000);
    await page.evaluate(IN_PAGE);
    await page.locator('.reaction-toggle').tap(); await sleep(400);
    const menuBefore = await T(page, () => !!document.querySelector('.reaction-menu'));
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(500);
    const s = await T(page, () => {
      const tips = document.querySelector('.canvas-paper .pen-hint');
      const t = tips.getBoundingClientRect();
      const hits = {};
      for (let i = 0; i < 9; i += 1) for (let j = 0; j < 3; j += 1) {
        const e = document.elementFromPoint(t.left + 4 + ((t.width - 8) * i) / 8, t.top + 4 + ((t.height - 8) * j) / 2);
        // The tips' words let taps through to the canvas (item 39).
        const k = tips.contains(e) || e?.classList.contains('overlay-canvas') ? 'tips' : e ? `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}` : 'none';
        hits[k] = (hits[k] || 0) + 1;
      }
      const toggle = document.querySelector('.reaction-toggle');
      return { menu: !!document.querySelector('.reaction-menu'), hits, toggle: !!toggle && getComputedStyle(toggle).visibility === 'visible' && toggle.getClientRects().length > 0, pen: document.querySelector('.overlay-canvas').classList.contains('is-pen') };
    });
    await page.locator('.reaction-toggle').tap(); await sleep(400);
    const reopened = await T(page, () => !!document.querySelector('.reaction-menu'));
    check(52, `${where}: with the reactions menu left open, pen mode on closes it: nothing over the tips (27 grid points hit the tips or the canvas under their words), the 😀 button still there and a tap on it opens the menu again`,
      menuBefore && s.pen && !s.menu && s.hits.tips === 27 && s.toggle && reopened, `menu before ${menuBefore}; ${JSON.stringify(s)}; reopened ${reopened}`);
    check(52, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 53 (pen focus fix round 2, PFV1-4; older than the pen path). From 431
  // to about 490 px wide the quick bar's buttons kept their 54 px, more than
  // the bar's 96vw holds, and Undo ran off the right edge (an iPhone 16 Pro
  // Max is 440 px wide). The compact bar applies up to 500 px now. Every
  // bar button on screen and on top; at 440 a real tap on Undo takes back
  // the pen path's last point.
  for (const [w, h] of [[431, 932], [440, 956], [450, 900], [470, 900], [490, 900], [500, 900]]) {
    const where = `${w}x${h} /draw`;
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    const bar = await T(page, () => {
      const buttons = [...document.querySelectorAll('.mobile-quickbar button')].filter((b) => b.getClientRects().length);
      return buttons.map((b) => {
        const q = b.getBoundingClientRect();
        const cx = (q.left + q.right) / 2; const cy = (q.top + q.bottom) / 2;
        return { name: (b.getAttribute('aria-label') || b.innerText).replace(/\s+/g, ' ').trim(), l: Math.round(q.left), r: Math.round(q.right), on: q.left >= 0 && q.right <= innerWidth && b.contains(document.elementFromPoint(cx, cy)) };
      });
    });
    const off = bar.filter((b) => !b.on);
    check(53, `${where}: all ${bar.length} quick-bar buttons are on screen and on top at their centres`, bar.length >= 8 && off.length === 0, off.map((b) => `${b.name} ${b.l}..${b.r}`).join(' | ') || bar.map((b) => `${b.l}..${b.r}`).join(' '));
    if (w === 440) {
      await openBrushMenu(page);
      await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap(); await sleep(500);
      const rect = await T(page, () => window.__T.rect());
      await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.3), Math.round(Math.max(rect.y, 0) + 200)); await sleep(500);
      await page.touchscreen.tap(Math.round(rect.x + rect.w * 0.6), Math.round(Math.max(rect.y, 0) + 260)); await sleep(600);
      const undo = await T(page, () => { const q = document.querySelector('.mobile-quickbar .qb-undo').getBoundingClientRect(); return { x: Math.round((q.left + q.right) / 2), y: Math.round((q.top + q.bottom) / 2) }; });
      const n0 = await T(page, () => window.__T.penRef().nodes.length);
      const h0 = (await T(page, () => window.__T.history())) || 0;
      await page.touchscreen.tap(undo.x, undo.y); await sleep(600);
      const n1 = await T(page, () => window.__T.penRef().nodes.length);
      const h1 = (await T(page, () => window.__T.history())) || 0;
      check(53, `${where}: with a pen path of 2 points, a real tap on the quick bar's Undo takes back the last point (nothing inked)`, n0 === 2 && n1 === 1 && h1 === h0, `points ${n0} -> ${n1}, history ${h0} -> ${h1}, Undo at ${undo.x},${undo.y}`);
    }
    check(53, `${where}: no page errors`, errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }

  // 22. Finger-paint room: no Draw with row, P does nothing.
  {
    const { page, errors } = await openStudio(server.base, '/join/FINGERS', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true });
    await openBrushMenu(page);
    const s = await T(page, QB_STATE);
    await page.locator('.qs-pop .cw-close').tap().catch(() => {}); await sleep(200);
    await blur(page);
    await page.keyboard.press('p'); await sleep(250);
    const pen = await T(page, () => document.querySelector('.overlay-canvas').classList.contains('is-pen'));
    const button = await T(page, () => !!document.querySelector('.zoom-pen'));
    check(22, 'finger-paint room: the brush menu has no Draw with row, P does nothing, no pen button',
      s.menu && s.row === null && !pen && !button, `menu ${s.menu}, row ${s.row}, pen ${pen}, button ${button}`);
    check(22, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.context().close();
  }

  // 29. Tablet: a stylus dab, then pen-path mode: a lone finger within 60 s
  // neither places a point nor paints; a stylus tap places one.
  {
    const { page, context, errors } = await openStudio(server.base, '/draw', { viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: false });
    const cdp = await context.newCDPSession(page);
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: 0.5 });
    const rect = await T(page, () => window.__T.rect());
    const a = { x: Math.round(rect.x + rect.w * 0.3), y: Math.round(rect.y + rect.h * 0.3) };
    await pen('mouseMoved', a.x, a.y);
    await pen('mousePressed', a.x, a.y);
    for (let k = 1; k <= 8; k += 1) await pen('mouseMoved', a.x + k * 10, a.y + k * 4);
    await pen('mouseReleased', a.x + 80, a.y + 32); await sleep(400);
    const h0 = (await T(page, () => window.__T.history())) || 0;
    const px0 = await T(page, () => window.__T.layerHash());
    await openBrushMenu(page);
    await page.locator('.qs-pop .bqm-draw button', { hasText: 'Pen path' }).tap();
    await sleep(1700); // past the 1.5 s pen-priority window, inside the 60 s pen session
    const f = { x: Math.round(rect.x + rect.w * 0.6), y: Math.round(rect.y + rect.h * 0.5) };
    await page.touchscreen.tap(f.x, f.y); await sleep(500);
    // A tap that does not move paints nothing visible even through the held
    // touch, so a short finger drag too: that is the dab the held touch
    // would paint (spec 2.9) without the pen-session guard.
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] });
    await touch('touchStart', f.x, f.y + 60);
    for (let k = 1; k <= 12; k += 1) { await touch('touchMove', f.x + k * 6, f.y + 60 + k * 2); await sleep(30); }
    await touch('touchEnd'); await sleep(500);
    const st1 = await T(page, () => window.__T.state());
    const h1 = (await T(page, () => window.__T.history())) || 0;
    const px1 = await T(page, () => window.__T.layerHash());
    check(29, '1024 touch: after a stylus dab, in pen-path mode, a one-finger tap and a one-finger drag place no point and paint nothing',
      h0 >= 1 && st1.nodes.length === 0 && h1 === h0 && px1.hash === px0.hash, `history ${h0} -> ${h1}, ${st1.nodes.length} points, pixels same ${px1.hash === px0.hash}`);
    const b = { x: Math.round(rect.x + rect.w * 0.45), y: Math.round(rect.y + rect.h * 0.55) };
    await pen('mouseMoved', b.x, b.y);
    await pen('mousePressed', b.x, b.y);
    await pen('mouseReleased', b.x, b.y); await sleep(450);
    const st2 = await T(page, () => window.__T.state());
    check(29, '1024 touch: a stylus tap places a point', st2.nodes.length === 1, `${st2.nodes.length} points`);
    check(29, 'no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
    await context.close();
  }
}

// ---- run --------------------------------------------------------------------------------

try {
  const runtime = await buildRuntime('rt', ROOT);
  const server = await startServer(runtime);
  let baseServer = null;
  if (want('ink')) baseServer = await startServer(await buildRuntime('base-rt', baseTree()));
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, headless: true } : { headless: true });
  if (want('desk')) await deskItems(server);
  if (want('chip')) await chipItems(server);
  if (want('room')) await roomItems(server);
  if (want('ink')) { await inkItems(server, baseServer); await inkUnmountItem(server); }
  if (want('rot')) await rotItems(server);
  if (want('undo')) await undoItems(server);
  if (want('touch')) await touchItems(server);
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
