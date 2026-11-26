/* eslint-env node */
/* global document, window, localStorage */
// Repaints that must not wait for the pointer to move (spec bugfix steps 5
// and 6), measured in Chrome:
//   flip    a phone turned 390x844 -> 844x390 -> back while a finger holds a
//           Rectangle drag: the preview is redrawn through the view onto the
//           resized overlay at once (it used to be stretched until the finger
//           moved), and pen-up commits what the preview showed
//   rubber  pen path tool: the rubber band's free end stays on the pointer
//           after a wheel pan
//   thick   a held shape drag: ] five times grows the preview's stroke at once
//   ring    the brush-size ring stays under a resting pointer when T hides
//           the tool rail (the canvas box moves)
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/catchup-repaint-verify.mjs [sections]
//
// Builds the anonymous studio into a scratch folder under the OS temp folder
// (an empty env file), starts server.js on an OS-assigned port with a scratch
// DATA_DIR and every account/paid setting empty, and drives Google Chrome.
// Nothing is written into the repository. BASE=http://127.0.0.1:PORT drives a
// server you started yourself instead. Keep TMPDIR short (Chrome's socket path).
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
const TMP = mkdtempSync(join(tmpdir(), 'catchup-'));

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
  T.view = () => {
    T._view = T._view || T.findRef((c) => c && typeof c === 'object' && 'scale' in c && 'tx' in c && 'ty' in c);
    const v = T._view.current;
    return { scale: v.scale, tx: v.tx, ty: v.ty, rot: v.rot || 0 };
  };
  T.settings = () => {
    T._settings = T._settings || T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c);
    return T._settings.current;
  };
  T.w2s = (v, x, y) => {
    const c = Math.cos(v.rot); const s = Math.sin(v.rot);
    return { x: v.scale * (c * x - s * y) + v.tx, y: v.scale * (s * x + c * y) + v.ty };
  };
  T.s2w = (v, x, y) => {
    const c = Math.cos(v.rot); const s = Math.sin(v.rot);
    const dx = (x - v.tx) / v.scale; const dy = (y - v.ty) / v.scale;
    return { x: c * dx + s * dy, y: -s * dx + c * dy };
  };
  // Box (client px) of the visible pixels of a canvas, and its backing store.
  T.alphaBox = (sel, minAlpha = 24) => {
    const c = document.querySelector(sel);
    const r = c.getBoundingClientRect();
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let x0 = 1e9; let y0 = 1e9; let x1 = -1; let y1 = -1; let n = 0;
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        if (d[(y * c.width + x) * 4 + 3] > minAlpha) {
          n += 1;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    const sx = r.width / c.width; const sy = r.height / c.height;
    return {
      n, backing: [c.width, c.height], box: [r.width, r.height],
      bb: n ? { x0: r.left + x0 * sx, y0: r.top + y0 * sy, x1: r.left + (x1 + 1) * sx, y1: r.top + (y1 + 1) * sy } : null,
    };
  };
  // The guide pixel farthest from a client point (the rubber band's free end).
  T.farthest = (sel, from, minAlpha = 60) => {
    const c = document.querySelector(sel);
    const r = c.getBoundingClientRect();
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const sx = r.width / c.width; const sy = r.height / c.height;
    let best = -1; let bx = 0; let by = 0;
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        if (d[(y * c.width + x) * 4 + 3] <= minAlpha) continue;
        const px = r.left + (x + 0.5) * sx; const py = r.top + (y + 0.5) * sy;
        const dist = Math.hypot(px - from.x, py - from.y);
        if (dist > best) { best = dist; bx = px; by = py; }
      }
    }
    return best < 0 ? null : { x: bx, y: by };
  };
  T.ring = () => {
    const e = document.querySelector('.brush-cursor');
    const r = e.getBoundingClientRect();
    return { visible: e.classList.contains('is-visible'), cx: r.left + r.width / 2, cy: r.top + r.height / 2, d: r.width };
  };
  window.__T = T;
};

async function openStudio(browser, base, options) {
  const context = await browser.newContext(options);
  await context.addInitScript(() => { try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/join/${roomCode('CU')}`, { waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio', 30_000);
  await sleep(1500);
  for (let i = 0; i < 5; i += 1) {
    const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
    if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
  }
  await page.evaluate(IN_PAGE);
  return { context, page, errors };
}
const blur = (page) => page.evaluate(() => document.activeElement?.blur?.());
const r1 = (n) => Math.round(n * 10) / 10;

let server;
let browser;
try {
  const base = process.env.BASE || (server = await startServer(await buildRuntime())).base;
  browser = await chromium.launch({ executablePath: CHROME, headless: true });

  // ---- flip: orientation change in the middle of a finger's shape drag ----
  if (want('flip')) {
    const { context, page, errors } = await openStudio(browser, base, { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 })) });
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
    await page.locator('.tool-section .brush-chip', { hasText: 'Rectangle' }).first().tap(); await sleep(200);
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
    // Both corners inside the portrait and the landscape box, and on the page.
    const A = { x: 70, y: 250 };
    const B = { x: 300, y: 340 };
    await touch('touchStart', [[A.x, A.y]]); await sleep(40);
    for (let i = 1; i <= 6; i += 1) { await touch('touchMove', [[A.x + ((B.x - A.x) * i) / 6, A.y + ((B.y - A.y) * i) / 6]]); await sleep(16); }
    await sleep(150);
    const startWorld = await page.evaluate((a) => { const T = window.__T; const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return T.s2w(T.view(), a.x - r.left, a.y - r.top); }, A);
    // The preview through the CURRENT view: start corner = the world point
    // the drag began at, end corner = the finger, clipped to the page.
    const measure = () => page.evaluate(({ sw, b }) => {
      const T = window.__T;
      const v = T.view();
      const r = document.querySelector('.overlay-canvas').getBoundingClientRect();
      const s = T.w2s(v, sw.x, sw.y);
      const p0 = T.w2s(v, 0, 0); const p1 = T.w2s(v, 4000, 2500);
      const exp = {
        x0: Math.max(Math.min(s.x + r.left, b.x), p0.x + r.left), y0: Math.max(Math.min(s.y + r.top, b.y), p0.y + r.top),
        x1: Math.min(Math.max(s.x + r.left, b.x), p1.x + r.left), y1: Math.min(Math.max(s.y + r.top, b.y), p1.y + r.top),
      };
      const got = T.alphaBox('.overlay-canvas');
      const half = (T.settings().size * v.scale) / 2;
      const err = got.bb ? Math.max(...['x0', 'y0', 'x1', 'y1'].map((k) => Math.abs(got.bb[k] - exp[k]))) : null;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      return { n: got.n, err, tol: half + 2, backingOk: got.backing[0] === Math.round(got.box[0] * dpr) && got.backing[1] === Math.round(got.box[1] * dpr), backing: got.backing, box: got.box.map(Math.round) };
    }, { sw: startWorld, b: B });
    const m0 = await measure();
    check('flip: the preview sits on the drag before the flip', m0.n > 0 && m0.err <= m0.tol, `err ${r1(m0.err)} px, tol ${r1(m0.tol)}`);
    await page.setViewportSize({ width: 844, height: 390 });
    await sleep(60);
    const m1 = await measure();
    check('flip to landscape, finger still: the overlay backing store matches its new box', m1.backingOk, `${m1.backing} for ${m1.box}`);
    check('flip to landscape, finger still: the preview is redrawn through the view at once', m1.n > 0 && m1.err <= m1.tol, `err ${r1(m1.err)} px, tol ${r1(m1.tol)}, ${m1.n} px`);
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(60);
    const m2 = await measure();
    check('flip back to portrait, finger still: preview still on the drag', m2.backingOk && m2.n > 0 && m2.err <= m2.tol, `err ${r1(m2.err)} px, backing ${m2.backing}`);
    await touch('touchEnd', [[B.x, B.y]]); await sleep(400);
    const after = await page.evaluate(() => window.__T.alphaBox('.overlay-canvas').n);
    check('flip: nothing left on the overlay after the lift', after === 0, `${after} px`);
    check('flip: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // ---- desktop cases: 1280 x 800, mouse ----
  if (want('rubber') || want('thick') || want('ring')) {
    const { context, page, errors } = await openStudio(browser, base, { viewport: { width: 1280, height: 800 } });
    const rect = await page.evaluate(() => { const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const at = (fx, fy) => ({ x: Math.round(rect.x + rect.w * fx), y: Math.round(rect.y + rect.h * fy) });

    if (want('rubber')) {
      await blur(page); await page.keyboard.press('p'); await sleep(250);
      const N = at(0.3, 0.4);
      const Q = at(0.6, 0.6);
      await page.mouse.move(N.x, N.y); await page.mouse.down(); await page.mouse.up(); await sleep(120);
      await page.mouse.move(Q.x, Q.y, { steps: 4 }); await sleep(200);
      const wN = await page.evaluate((n) => { const T = window.__T; const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return T.s2w(T.view(), n.x - r.left, n.y - r.top); }, N);
      const end0 = await page.evaluate((n) => window.__T.farthest('.pen-path-canvas', n), N);
      await page.mouse.wheel(90, 60); await sleep(350);
      const N1 = await page.evaluate((w) => { const T = window.__T; const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); const s = T.w2s(T.view(), w.x, w.y); return { x: s.x + r.left, y: s.y + r.top }; }, wN);
      const end1 = await page.evaluate((n) => window.__T.farthest('.pen-path-canvas', n), N1);
      const off0 = end0 && Math.hypot(end0.x - Q.x, end0.y - Q.y);
      const off1 = end1 && Math.hypot(end1.x - Q.x, end1.y - Q.y);
      check('rubber band: on the pointer before the pan', off0 != null && off0 <= 3, `${r1(off0)} px`);
      check('rubber band: still on the pointer right after a wheel pan (pointer not moved)', off1 != null && off1 <= 3 && Math.hypot(N1.x - N.x, N1.y - N.y) > 50, `free end ${r1(off1)} px from the pointer; anchor moved ${r1(Math.hypot(N1.x - N.x, N1.y - N.y))} px`);
      await page.keyboard.press('Escape'); await page.keyboard.press('p'); await sleep(250);
    }

    if (want('thick')) {
      await page.locator('.tool-section .brush-chip', { hasText: 'Rectangle' }).first().click(); await blur(page); await sleep(150);
      const P0 = at(0.25, 0.3);
      const P1 = at(0.55, 0.6);
      await page.mouse.move(P0.x, P0.y); await page.mouse.down(); await page.mouse.move(P1.x, P1.y, { steps: 4 }); await sleep(120);
      const s0 = await page.evaluate(() => window.__T.settings().size);
      const b0 = await page.evaluate(() => window.__T.alphaBox('.overlay-canvas', 8).bb);
      for (let i = 0; i < 5; i += 1) await page.keyboard.press(']');
      await sleep(200);
      const s1 = await page.evaluate(() => window.__T.settings().size);
      const b1 = await page.evaluate(() => window.__T.alphaBox('.overlay-canvas', 8).bb);
      const scale = (await page.evaluate(() => window.__T.view())).scale;
      const want1 = ((s1 - s0) * scale) / 2;
      const grew = b0 && b1 ? [b0.x0 - b1.x0, b0.y0 - b1.y0, b1.x1 - b0.x1, b1.y1 - b0.y1] : null;
      check('] x5 mid-drag: the preview stroke thickens at once (pointer not moved)', s1 > s0 && grew && grew.every((g) => Math.abs(g - want1) <= 1.5), `size ${s0}->${s1}, grew ${grew && grew.map(r1)} px per side, expected ${r1(want1)}`);
      await page.mouse.up(); await sleep(300);
      await page.keyboard.press('Control+z'); await sleep(250);
      for (let i = 0; i < 5; i += 1) await page.keyboard.press('[');
    }

    if (want('ring')) {
      await page.locator('.tool-section .brush-chip', { hasText: 'Brush' }).first().click(); await blur(page); await sleep(150);
      const P = at(0.5, 0.55);
      await page.mouse.move(P.x - 1, P.y); await page.mouse.move(P.x, P.y); await sleep(200);
      const g0 = await page.evaluate(() => window.__T.ring());
      const box0 = await page.evaluate(() => { const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      await page.keyboard.press('t'); await sleep(800);
      const g1 = await page.evaluate(() => window.__T.ring());
      const box1 = await page.evaluate(() => { const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      check('ring: under the resting pointer before T', g0.visible && Math.hypot(g0.cx - P.x, g0.cy - P.y) <= 1, `${r1(g0.cx - P.x)},${r1(g0.cy - P.y)}`);
      check('ring: still under the resting pointer after T hides the rail', g1.visible && Math.hypot(g1.cx - P.x, g1.cy - P.y) <= 1, `off ${r1(g1.cx - P.x)},${r1(g1.cy - P.y)} px; canvas box ${box0.map(Math.round)} -> ${box1.map(Math.round)}`);
      await page.keyboard.press('t'); await sleep(800);
      const g2 = await page.evaluate(() => window.__T.ring());
      check('ring: and after T shows it again', g2.visible && Math.hypot(g2.cx - P.x, g2.cy - P.y) <= 1, `off ${r1(g2.cx - P.x)},${r1(g2.cy - P.y)} px`);
    }
    check('desktop: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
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
