/* eslint-env node */
/* global document, window, localStorage, HTMLCanvasElement, getComputedStyle */
// The first view, image import, the pen path chip and tips, and the shape
// tools (bugfix spec steps 10 to 14), measured in Chrome:
//   firstview  the first view stays centred when the canvas box changes after
//              mount (the header wrapping, the film strip arriving), on a
//              desktop and a phone; once the person pans, a layout change
//              leaves their view alone
//   import     an image imported while the middle of the view is over the
//              table lands on the visible part of the page; in a normal view
//              it is centred in the view, as before
//   penbar     on phones and tablets the pen path tips and its Done / Cancel
//              chip (with points placed, and with a point chosen) stay inside
//              8px margins and cover neither each other, the zoom pill, the
//              quick bar, the reaction picker, the rooms button nor the chat
//              pill, and every zoom and pen path button stays tappable
//   reactions  on phones 320 to 430 px wide every button of the reactions
//              menu (😀) is on screen and takes its own tap, with no
//              horizontal scroll (the 🌈 used to sit past the right edge)
//   symmetry   Line, Rectangle and Ellipse draw the room's mirror / four-way /
//              eight-way copies in the preview, on the painter's layer, for a
//              friend, for a late joiner and through the shared-op replay
//              (utils/opReplay, run by Undo)
//   zero       a plain tap with Line, Rectangle or Ellipse (mouse, and a
//              finger that wobbles a pixel) paints nothing, adds no undo step
//              and sends no op; a real short drag still draws
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/view-and-shapes-verify.mjs [sections]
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

import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const ONLY = (process.argv[2] || '').split(',').filter(Boolean);
const want = (name) => !ONLY.length || ONLY.includes(name);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TMP = mkdtempSync(join(tmpdir(), 'viewshapes-'));
const PAGE_W = 4000;
const PAGE_H = 2500;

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
// (read-only), layer pixels, the view.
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
  T.layers = () => {
    T._layers = T._layers || T.findRef((c) => Array.isArray(c) && c.length > 0 && c[0] && c[0].canvas instanceof HTMLCanvasElement && 'visible' in c[0] && 'locked' in c[0]);
    return T._layers ? T._layers.current : [];
  };
  T.layerHash = () => {
    const layer = T.layers()[0];
    return layer ? T.hashCanvas(layer.canvas) : null;
  };
  // Largest alpha in a (2r+1) square around a document point of layer 0.
  T.alphaAt = (x, y, r = 3) => {
    const layer = T.layers()[0];
    if (!layer) return -1;
    const x0 = Math.max(0, Math.round(x) - r);
    const y0 = Math.max(0, Math.round(y) - r);
    const w = Math.min(layer.canvas.width, Math.round(x) + r + 1) - x0;
    const h = Math.min(layer.canvas.height, Math.round(y) + r + 1) - y0;
    if (w <= 0 || h <= 0) return -1;
    const d = layer.canvas.getContext('2d').getImageData(x0, y0, w, h).data;
    let best = 0;
    for (let i = 3; i < d.length; i += 4) best = Math.max(best, d[i]);
    return best;
  };
  // Bounding box (document px) of layer 0's pixels near a colour.
  T.colorBox = (rgb, tol = 40) => {
    const layer = T.layers()[0];
    const c = layer.canvas;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let x0 = 1e9; let y0 = 1e9; let x1 = -1; let y1 = -1; let n = 0;
    for (let y = 0; y < c.height; y += 2) {
      for (let x = 0; x < c.width; x += 2) {
        const i = (y * c.width + x) * 4;
        if (d[i + 3] > 128 && Math.abs(d[i] - rgb[0]) < tol && Math.abs(d[i + 1] - rgb[1]) < tol && Math.abs(d[i + 2] - rgb[2]) < tol) {
          n += 1;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    return n ? { n, x0, y0, x1, y1 } : null;
  };
  // Display pixels (client box) close to a colour.
  T.displayColorCount = (rgb, tol = 40) => {
    const c = document.querySelector('.display-canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (Math.abs(d[i] - rgb[0]) < tol && Math.abs(d[i + 1] - rgb[1]) < tol && Math.abs(d[i + 2] - rgb[2]) < tol) n += 1;
    }
    return n;
  };
  T.overlayInk = () => {
    const c = document.querySelector('.overlay-canvas');
    if (!c.width || !c.height) return { n: 0, pts: [] };
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 24) n += 1;
    return n;
  };
  // Overlay alpha at a document point (through the view onto the overlay backing).
  T.overlayAlphaAtWorld = (wx, wy, r = 3) => {
    const c = document.querySelector('.overlay-canvas');
    const rect = c.getBoundingClientRect();
    const v = T.view();
    const cs = Math.cos(v.rot); const sn = Math.sin(v.rot);
    const sx = v.scale * (cs * wx - sn * wy) + v.tx;
    const sy = v.scale * (sn * wx + cs * wy) + v.ty;
    const kx = c.width / rect.width; const ky = c.height / rect.height;
    const px = Math.round(sx * kx); const py = Math.round(sy * ky);
    const x0 = Math.max(0, px - r); const y0 = Math.max(0, py - r);
    const w = Math.min(c.width, px + r + 1) - x0; const h = Math.min(c.height, py + r + 1) - y0;
    if (w <= 0 || h <= 0) return -1;
    const d = c.getContext('2d').getImageData(x0, y0, w, h).data;
    let best = 0;
    for (let i = 3; i < d.length; i += 4) best = Math.max(best, d[i]);
    return best;
  };
  T.settings = () => {
    T._settings = T._settings || T.findRef((c) => c && typeof c === 'object' && 'tool' in c && 'brush' in c && 'size' in c);
    return T._settings ? T._settings.current : null;
  };
  T.box = () => {
    const r = document.querySelector('.display-canvas').getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  // A document point as client CSS px.
  T.toClient = (wx, wy) => {
    const v = T.view();
    const c = Math.cos(v.rot); const s = Math.sin(v.rot);
    const r = document.querySelector('.display-canvas').getBoundingClientRect();
    return { x: r.left + v.scale * (c * wx - s * wy) + v.tx, y: r.top + v.scale * (s * wx + c * wy) + v.ty };
  };
  T.toWorld = (cx, cy) => {
    const v = T.view();
    const r = document.querySelector('.display-canvas').getBoundingClientRect();
    const c = Math.cos(v.rot); const s = Math.sin(v.rot);
    const dx = (cx - r.left - v.tx) / v.scale; const dy = (cy - r.top - v.ty) / v.scale;
    return { x: c * dx + s * dy, y: -s * dx + c * dy };
  };
  T.undoDisabled = () => {
    const b = [...document.querySelectorAll('.undo-fab, .qb-undo')].find((el) => el.offsetParent !== null);
    return b ? b.disabled : null;
  };
  window.__T = T;
};

async function openStudio(browser, base, code, { width, height, touch = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: touch ? 2 : 1, isMobile: touch, hasTouch: touch });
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
  await page.evaluate(IN_PAGE, HASH_SOURCE);
  const cdp = touch ? await context.newCDPSession(page) : null;
  return { context, page, errors, cdp };
}
const blur = (page) => page.evaluate(() => document.activeElement?.blur?.());
const r1 = (n) => Math.round(n * 10) / 10;
// Page centre on screen vs the canvas box centre (CSS px).
const centreOffset = (page) => page.evaluate(() => {
  const T = window.__T;
  const v = T.view();
  const b = T.box();
  const c = { x: v.scale * (Math.cos(v.rot) * 2000 - Math.sin(v.rot) * 1250) + v.tx, y: v.scale * (Math.sin(v.rot) * 2000 + Math.cos(v.rot) * 1250) + v.ty };
  return { dx: c.x - b.w / 2, dy: c.y - b.h / 2, box: [Math.round(b.y), Math.round(b.w), Math.round(b.h)], view: v };
});
async function pickTool(studio, label) {
  const { page } = studio;
  if (studio.cdp) {
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
    await page.locator('.tool-section .brush-chip', { hasText: label }).first().tap(); await sleep(200);
    await page.locator('.mobile-quickbar .qb-btn', { hasText: 'Tools' }).tap(); await sleep(450);
  } else {
    await page.locator('.tool-section .brush-chip', { hasText: label }).first().click(); await blur(page); await sleep(150);
  }
}
async function mouseDrag(page, a, b, steps = 8) {
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps }); await sleep(60);
  await page.mouse.up(); await sleep(250);
}
const toClient = (page, x, y) => page.evaluate(([wx, wy]) => window.__T.toClient(wx, wy), [x, y]);
const alphaAt = (page, x, y, r = 3) => page.evaluate(([wx, wy, rr]) => window.__T.alphaAt(wx, wy, rr), [x, y, r]);
const layerHash = (page) => page.evaluate(() => window.__T.layerHash());
async function settle(test, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(120);
  }
}
const mirrorOf = (p, mode, i) => {
  if (mode === 'quad' || mode === 'mirror') {
    if (i === 0) return p;
    if (i === 1) return { x: PAGE_W - p.x, y: p.y };
    if (i === 2) return { x: p.x, y: PAGE_H - p.y };
    return { x: PAGE_W - p.x, y: PAGE_H - p.y };
  }
  const t = (Math.PI * 2 * i) / 8;
  const dx = p.x - PAGE_W / 2; const dy = p.y - PAGE_H / 2;
  return { x: PAGE_W / 2 + dx * Math.cos(t) - dy * Math.sin(t), y: PAGE_H / 2 + dx * Math.sin(t) + dy * Math.cos(t) };
};
const onPage = (p) => p.x > 6 && p.y > 6 && p.x < PAGE_W - 6 && p.y < PAGE_H - 6;

let server;
let browser;
try {
  const base = process.env.BASE || (server = await startServer(await buildRuntime())).base;
  const wsBase = base.replace(/^http/, 'ws');
  browser = await chromium.launch({ executablePath: CHROME, headless: true });

  // ---- firstview: centred after layout changes, until the person moves it ----
  if (want('firstview')) {
    const desk = await openStudio(browser, base, roomCode('FV'), { width: 1280, height: 800 });
    await sleep(1200);
    const c0 = await centreOffset(desk.page);
    check('first view (1280x800, private room): the page is centred in the canvas box after the header settles', Math.abs(c0.dx) <= 1.5 && Math.abs(c0.dy) <= 1.5, `off ${r1(c0.dx)},${r1(c0.dy)} px; canvas top/w/h ${c0.box}`);
    const anim = desk.page.locator('.mp-anim-toggle').first();
    if (await anim.count()) {
      await anim.click(); await blur(desk.page);
      await sleep(1200);
      const c1 = await centreOffset(desk.page);
      check('Animation on (the film strip shrinks the canvas): the untouched first view is re-centred', Math.abs(c1.dx) <= 1.5 && Math.abs(c1.dy) <= 1.5 && c1.box[2] < c0.box[2] - 50, `off ${r1(c1.dx)},${r1(c1.dy)} px; canvas h ${c0.box[2]} -> ${c1.box[2]}`);
      for (let i = 0; i < 4; i += 1) { await desk.page.locator('.zoom-controls [aria-label="Zoom out"]').first().click(); await sleep(120); }
      await sleep(300);
      const c2 = await centreOffset(desk.page);
      check('then Zoom out x4: still centred (the tester\'s animation case)', Math.abs(c2.dx) <= 1.5 && Math.abs(c2.dy) <= 1.5, `off ${r1(c2.dx)},${r1(c2.dy)} px`);
    } else {
      check('the Animation toggle is there for the host', false, 'not found');
    }
    // The person pans: a later layout change must not move their view.
    const b = await desk.page.evaluate(() => window.__T.box());
    await desk.page.mouse.move(b.x + b.w / 2, b.y + b.h / 2);
    await desk.page.mouse.wheel(140, 90); await sleep(400);
    const v0 = await desk.page.evaluate(() => window.__T.view());
    await desk.page.keyboard.press('t'); await sleep(900);
    const v1 = await desk.page.evaluate(() => window.__T.view());
    const box1 = await desk.page.evaluate(() => window.__T.box());
    check('after the person pans, a layout change (T hides the rail) keeps their view', box1.w !== b.w && v1.scale === v0.scale && Math.abs(v1.tx - v0.tx) < 0.01 && Math.abs(v1.ty - v0.ty) < 0.01,
      `canvas w ${Math.round(b.w)} -> ${Math.round(box1.w)}; view ${r1(v0.tx)},${r1(v0.ty)} -> ${r1(v1.tx)},${r1(v1.ty)}`);
    await desk.page.keyboard.press('t'); await sleep(600);
    check('firstview desktop: no page errors', desk.errors.length === 0, desk.errors.join(' | '));
    await desk.context.close();

    // A fresh desktop studio: T toggled before any pan re-centres the first view.
    const desk2 = await openStudio(browser, base, roomCode('FW'), { width: 1280, height: 800 });
    await sleep(800);
    const s0 = await desk2.page.evaluate(() => window.__T.view().scale);
    await desk2.page.keyboard.press('t'); await sleep(900);
    const c3 = await centreOffset(desk2.page);
    const s1 = await desk2.page.evaluate(() => window.__T.view().scale);
    check('untouched first view: T (rail hidden, wider box) re-fits it centred', Math.abs(c3.dx) <= 1.5 && Math.abs(c3.dy) <= 1.5 && s1 !== s0, `off ${r1(c3.dx)},${r1(c3.dy)} px; scale ${s0.toFixed(4)} -> ${s1.toFixed(4)}`);
    await desk2.context.close();

    const phone = await openStudio(browser, base, roomCode('FP'), { width: 390, height: 844, touch: true });
    await sleep(1000);
    const p0 = await centreOffset(phone.page);
    check('first view on a phone (390x844): centred', Math.abs(p0.dx) <= 1.5 && Math.abs(p0.dy) <= 1.5, `off ${r1(p0.dx)},${r1(p0.dy)} px`);
    await phone.page.setViewportSize({ width: 844, height: 390 }); await sleep(700);
    const p1 = await centreOffset(phone.page);
    check('turned sideways before touching the view: centred in the new box', Math.abs(p1.dx) <= 1.5 && Math.abs(p1.dy) <= 1.5, `off ${r1(p1.dx)},${r1(p1.dy)} px`);
    check('firstview phone: no page errors', phone.errors.length === 0, phone.errors.join(' | '));
    await phone.context.close();
  }

  // ---- import: the picture lands on the visible page ----
  if (want('import')) {
    const s = await openStudio(browser, base, roomCode('IM'), { width: 1280, height: 800 });
    const { page } = s;
    // A 600 x 300 picture, half red half blue, made in the page.
    const png = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 600; c.height = 300;
      const g = c.getContext('2d');
      g.fillStyle = '#ff0000'; g.fillRect(0, 0, 600, 300);
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    const importPng = async () => {
      await page.locator('input[type=file][accept="image/*,image/gif"]').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: png });
      return settle(() => page.evaluate(() => window.__T.colorBox([255, 0, 0])), 5000);
    };
    // Normal view: centred on the middle of the view, as before.
    const b = await page.evaluate(() => window.__T.box());
    const mid = await page.evaluate(([x, y]) => window.__T.toWorld(x, y), [b.x + b.w / 2, b.y + b.h / 2]);
    const placed = await importPng();
    const cx = placed ? (placed.x0 + placed.x1) / 2 : NaN;
    const cy = placed ? (placed.y0 + placed.y1) / 2 : NaN;
    // The importer scales a picture to at most 45% of the page; 600x300 stays 600x300.
    check('normal view: the picture is centred on the middle of the view', placed && Math.abs(cx - mid.x) <= 3 && Math.abs(cy - mid.y) <= 3, placed ? `centre ${r1(cx)},${r1(cy)} vs view middle ${r1(mid.x)},${r1(mid.y)}` : 'nothing placed');
    await page.keyboard.press('Control+z'); await sleep(400);
    // Zoom out 5x, then wheel-pan until the middle of the view is over the table
    // and the page sits in the bottom-right corner.
    for (let i = 0; i < 5; i += 1) { await page.locator('.zoom-controls [aria-label="Zoom out"]').first().click(); await sleep(120); }
    await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2);
    for (let i = 0; i < 40; i += 1) {
      const m = await page.evaluate(([x, y]) => window.__T.toWorld(x, y), [b.x + b.w / 2, b.y + b.h / 2]);
      if (m.x < -300 && m.y < -300) break;
      await page.mouse.wheel(-120, -120); await sleep(60);
    }
    await sleep(300);
    const m2 = await page.evaluate(([x, y]) => window.__T.toWorld(x, y), [b.x + b.w / 2, b.y + b.h / 2]);
    const corner = await toClient(page, 0, 0);
    check('setup: the middle of the view is over the table, the page in the bottom-right', m2.x < 0 && m2.y < 0 && corner.x > b.x + b.w / 2 && corner.y > b.y + b.h / 2, `view middle at document ${r1(m2.x)},${r1(m2.y)}; page corner on screen ${Math.round(corner.x)},${Math.round(corner.y)}`);
    const before = await page.evaluate(() => window.__T.displayColorCount([255, 0, 0]));
    const placed2 = await importPng();
    await sleep(300);
    const after = await page.evaluate(() => window.__T.displayColorCount([255, 0, 0]));
    check('over the table: the picture is placed wholly on the page', placed2 && placed2.x0 >= 0 && placed2.y0 >= 0 && placed2.x1 < PAGE_W && placed2.y1 < PAGE_H, placed2 ? JSON.stringify(placed2) : 'nothing on the layer');
    check('over the table: the picture shows on screen', after > before + 200, `red display px ${before} -> ${after}`);
    check('import: one undo step, as before', (await page.evaluate(() => window.__T.undoDisabled())) === false);
    check('import: no page errors', s.errors.length === 0, s.errors.join(' | '));
    await s.context.close();
  }

  // ---- penbar: the pen path chip and tips on phones and tablets ----
  // (The old pen path bar became the chip beside the path and the tips pill
  // at the bottom: pen path spec 2.4 / 2.5.)
  if (want('penbar')) {
    for (const [w, h] of [[390, 844], [375, 667], [320, 568], [844, 390], [820, 1180], [1180, 820], [1024, 768]]) {
      const s = await openStudio(browser, base, roomCode('PB'), { width: w, height: h, touch: true });
      const { page, cdp } = s;
      await page.keyboard.press('p'); await sleep(300);
      // Chrome hidden with visibility: hidden (on the phone tier the zoom
      // pill and the reactions button step aside while the pen chip is
      // docked in their row: pen path fix round 3) is not there to cover.
      const measure = () => page.evaluate(() => {
        const shown = (el) => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
        const rect = (sel) => { const el = document.querySelector(sel); if (!el || !shown(el)) return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom } : null; };
        const chip = rect('.pen-chip');
        const hint = rect('.pen-hint');
        const overlap = (a, b2) => (a && b2 ? Math.max(0, Math.min(a.x1, b2.x1) - Math.max(a.x0, b2.x0)) * Math.max(0, Math.min(a.y1, b2.y1) - Math.max(a.y0, b2.y0)) : 0);
        const hits = {};
        for (const sel of ['.zoom-controls', '.mobile-quickbar', '.reaction-picker', '.studio-rooms-fab', '.cc-pill']) {
          const other = rect(sel);
          hits[`chip ${sel}`] = Math.round(overlap(chip, other));
          hits[`tips ${sel}`] = Math.round(overlap(hint, other));
        }
        hits['chip tips'] = Math.round(overlap(chip, hint));
        const buttons = [...document.querySelectorAll('.zoom-controls button, .mobile-quickbar .qb-zoom, .pen-chip button, .pen-hint button')]
          .filter((el) => shown(el) && el.getBoundingClientRect().width > 0)
          .map((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { label: (el.getAttribute('aria-label') || el.title || el.innerText || el.type).trim().slice(0, 20), ok: top === el || el.contains(top) }; });
        const vw = window.innerWidth; const vh = window.innerHeight;
        const inside = (r) => r.x0 >= 8 && r.y0 >= 8 && r.x1 <= vw - 8 && r.y1 <= vh - 8;
        return {
          tier: document.querySelector('.studio-shell')?.dataset.layout,
          chip, hint, hits,
          chipButtons: [...document.querySelectorAll('.pen-chip button')].map((el) => (el.getAttribute('aria-label') || el.innerText).trim()),
          blocked: buttons.filter((x) => !x.ok).map((x) => x.label), count: buttons.length,
          chipInside: !!chip && inside(chip), hintInside: !!hint && inside(hint),
          hscroll: document.documentElement.scrollWidth > vw,
        };
      });
      const clear = (m) => Object.values(m.hits).every((n) => n === 0);
      const box = (r) => (r ? `${Math.round(r.x0)}..${Math.round(r.x1)} x ${Math.round(r.y0)}..${Math.round(r.y1)}` : 'none');
      const m0 = await measure();
      const label = `${w}x${h} (${m0.tier})`;
      check(`pen tips ${label}: inside 8px margins, covers no zoom button, quick bar, reaction picker, rooms button or chat pill; no chip before a point`,
        m0.hint && m0.hintInside && !m0.chip && clear(m0) && !m0.hscroll, `tips ${box(m0.hint)} ${JSON.stringify(m0.hits)}`);
      check(`pen tips ${label}: every zoom and tips control is tappable`, m0.blocked.length === 0 && m0.count > 0, m0.blocked.length ? `blocked: ${m0.blocked.join(', ')}` : `${m0.count} controls`);
      // Two points placed with a finger: the chip (Cancel / Done) arrives.
      const fbox = await page.evaluate(() => window.__T.box());
      const taps = [[0.3, 0.35], [0.6, 0.4]].map(([fx, fy]) => ({ x: fbox.x + fbox.w * fx, y: fbox.y + fbox.h * fy }));
      const tap = async ({ x, y }) => {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }] }); await sleep(35);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(180);
      };
      for (const p of taps) { await tap(p); await sleep(300); }
      await sleep(450); // past the chip's 300ms settling
      const m1 = await measure();
      check(`pen chip ${label}, two points placed: chip and tips inside 8px margins, clear of each other and of every control, all tappable`,
        m1.chip && m1.chipInside && m1.hint && m1.hintInside && clear(m1) && m1.blocked.length === 0 && !m1.hscroll,
        `chip ${box(m1.chip)} [${m1.chipButtons.join(' | ')}], tips ${box(m1.hint)} ${JSON.stringify(m1.hits)} blocked: ${m1.blocked.join(', ') || 'none'}`);
      // Tap the first point: the chip grows its point tools.
      await tap(taps[0]);
      await sleep(450);
      const m2 = await measure();
      check(`pen chip ${label}, a point chosen: the point tools are on the chip, chip and tips inside 8px margins, clear of each other and of every control, all tappable`,
        m2.chip && m2.chipButtons.includes('Delete point') && m2.chipInside && m2.hint && m2.hintInside && clear(m2) && m2.blocked.length === 0 && !m2.hscroll,
        `chip ${box(m2.chip)} [${m2.chipButtons.join(' | ')}], tips ${box(m2.hint)} ${JSON.stringify(m2.hits)} blocked: ${m2.blocked.join(', ') || 'none'}`);
      check(`pen chip ${label}: no page errors`, s.errors.length === 0, s.errors.join(' | '));
      await s.context.close();
    }
  }

  // ---- reactions: every reaction reachable on a phone ----
  // One row of eight beside the 😀 button needs about 414px, so up to 430px
  // the menu opens as two rows of four above the button (App.css).
  if (want('reactions')) {
    for (const [w, h] of [[320, 568], [360, 640], [375, 667], [390, 844], [412, 732], [667, 375]]) {
      const s = await openStudio(browser, base, roomCode('RX'), { width: w, height: h, touch: true });
      const { page } = s;
      const toggle = await page.evaluate(() => { const r = document.querySelector('.reaction-toggle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await page.touchscreen.tap(toggle.x, toggle.y); await sleep(350);
      const m = await page.evaluate(() => {
        const vw = window.innerWidth; const vh = window.innerHeight;
        return {
          buttons: [...document.querySelectorAll('.reaction-menu button')].map((b) => {
            const r = b.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return { e: b.textContent, x0: Math.round(r.left), x1: Math.round(r.right), y0: Math.round(r.top), ok: (top === b || b.contains(top)) && r.left >= 0 && r.right <= vw && r.top >= 0 && r.bottom <= vh };
          }),
          hscroll: document.documentElement.scrollWidth > vw || document.body.scrollWidth > vw,
        };
      });
      const rainbow = m.buttons.find((b) => b.e === '🌈');
      if (rainbow) { await page.touchscreen.tap((rainbow.x0 + rainbow.x1) / 2, rainbow.y0 + 14); await sleep(300); }
      const closed = await page.evaluate(() => !document.querySelector('.reaction-menu'));
      check(`reactions ${w}x${h}: all eight reactions on screen and tappable, no horizontal scroll; a tap on 🌈 sends it (the menu closes)`,
        m.buttons.length === 8 && m.buttons.every((b) => b.ok) && !m.hscroll && closed,
        `${m.buttons.map((b) => `${b.e}${b.x0}..${b.x1}/${b.y0}${b.ok ? '' : ' OUT'}`).join(' ')} hscroll ${m.hscroll}, closed ${closed}`);
      check(`reactions ${w}x${h}: no page errors`, s.errors.length === 0, s.errors.join(' | '));
      await s.context.close();
    }
  }

  // ---- symmetry: shapes draw the room's copies, everywhere ----
  if (want('symmetry')) {
    const room = roomCode('SY');
    const painter = await openStudio(browser, base, room, { width: 1280, height: 800 });
    const { page } = painter;
    const watcher = new SimClient(wsBase, { room, name: 'watcher' });
    await watcher.connect();
    const friend = await openStudio(browser, base, room, { width: 390, height: 844, touch: true });
    await page.locator('.zoom-controls .zoom-pct').first().click(); await blur(page); await sleep(400);
    const setSym = async (mode) => {
      await page.locator('.symmetry-panel select').selectOption(mode); await blur(page);
      await until(() => page.evaluate(() => true) && watcher.all('symmetry_state').some((m) => m.symmetry?.mode === mode), `symmetry ${mode}`, 5000);
      await sleep(300);
    };
    const shapeOps = () => watcher.all('op').map((m) => m.op).filter((op) => op.kind === 'shape');

    // Without symmetry: one copy only (control).
    await pickTool(painter, 'Line');
    await mouseDrag(page, await toClient(page, 500, 400), await toClient(page, 1300, 900));
    const lm = { x: 900, y: 650 };
    check('no symmetry: a Line is one line (control)', (await alphaAt(page, lm.x, lm.y)) > 100 && (await alphaAt(page, PAGE_W - lm.x, lm.y)) === 0);

    await setSym('quad');
    const shapes = [
      { tool: 'Line', a: { x: 300, y: 1500 }, b: { x: 1100, y: 2100 }, probe: { x: 700, y: 1800 } },
      { tool: 'Rectangle', a: { x: 1300, y: 300 }, b: { x: 1800, y: 800 }, probe: { x: 1300, y: 550 } },
      { tool: 'Ellipse', a: { x: 1300, y: 1400 }, b: { x: 1800, y: 2000 }, probe: { x: 1550, y: 1400 } },
    ];
    for (const shape of shapes) {
      await pickTool(painter, shape.tool);
      const a = await toClient(page, shape.a.x, shape.a.y);
      const b = await toClient(page, shape.b.x, shape.b.y);
      await page.mouse.move(a.x, a.y); await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 8 }); await sleep(120);
      const preview = [];
      for (let i = 0; i < 4; i += 1) {
        const p = mirrorOf(shape.probe, 'quad', i);
        preview.push(await page.evaluate(([x, y]) => window.__T.overlayAlphaAtWorld(x, y), [p.x, p.y]));
      }
      check(`four-way ${shape.tool}: the preview shows all four copies`, preview.every((n) => n > 60), preview.join(','));
      await page.mouse.up(); await sleep(400);
      const got = [];
      for (let i = 0; i < 4; i += 1) {
        const p = mirrorOf(shape.probe, 'quad', i);
        got.push(await alphaAt(page, p.x, p.y));
      }
      check(`four-way ${shape.tool}: all four copies on the painter's layer`, got.every((n) => n > 100), got.join(','));
    }
    const ops = await settle(() => (shapeOps().length >= 4 ? shapeOps() : null), 4000);
    check('the shape ops carry the room\'s symmetry (and the control none)', ops && !('symmetry' in ops[0].opts) && ops.slice(1).every((op) => op.opts.symmetry?.mode === 'quad' && op.opts.symmetry?.copies === 4),
      ops ? ops.map((op) => JSON.stringify(op.opts.symmetry || null)).join(' ') : 'missing');

    await setSym('radial');
    await pickTool(painter, 'Rectangle');
    const ra = { x: 2300, y: 1400 }; const rb = { x: 2700, y: 1700 };
    await mouseDrag(page, await toClient(page, ra.x, ra.y), await toClient(page, rb.x, rb.y));
    // The outline passes through its corners: every turned corner on the page is inked.
    const turned = [];
    for (let i = 0; i < 8; i += 1) {
      for (const corner of [ra, rb, { x: ra.x, y: rb.y }, { x: rb.x, y: ra.y }]) {
        const p = mirrorOf(corner, 'radial', i);
        if (onPage(p)) turned.push(await alphaAt(page, p.x, p.y, 4));
      }
    }
    check('eight-way Rectangle: every turned corner of every copy is inked (a turned rectangle, not a box)', turned.length >= 16 && turned.every((n) => n > 60), `${turned.filter((n) => n > 60).length}/${turned.length}`);
    // The middle of each turned edge too (a box through two turned corners would miss it).
    const edges = [];
    for (let i = 1; i < 8; i += 1) {
      if (i % 2 === 0) continue; // 90 / 270 degree copies are axis-aligned anyway
      const p = mirrorOf({ x: (ra.x + rb.x) / 2, y: ra.y }, 'radial', i);
      if (onPage(p)) edges.push(await alphaAt(page, p.x, p.y, 4));
    }
    check('eight-way Rectangle: the middle of a 45-degree copy\'s edge is inked', edges.length > 0 && edges.every((n) => n > 60), edges.join(','));

    const painterHash = await layerHash(page);
    const friendHash = await settle(async () => {
      const h = await layerHash(friend.page);
      return h && h.hash === painterHash.hash ? h : null;
    }, 6000) || await layerHash(friend.page);
    check('the friend\'s layer is pixel-identical to the painter\'s', friendHash.hash === painterHash.hash, `painter ${painterHash.hash} (${painterHash.ink} px), friend ${friendHash.hash} (${friendHash.ink} px)`);
    const late = await openStudio(browser, base, room, { width: 1280, height: 800 });
    const lateHash = await settle(async () => {
      const h = await layerHash(late.page);
      return h && h.hash === painterHash.hash ? h : null;
    }, 8000) || await layerHash(late.page);
    check('a late joiner\'s layer is pixel-identical too', lateHash.hash === painterHash.hash, `late ${lateHash.hash} (${lateHash.ink} px)`);

    // The shared-op replay (utils/opReplay.applyOp): the painter strokes, a
    // friend's four-way ellipse lands, the painter undoes their stroke; the
    // undo re-applies the friend's op through opReplay.
    await setSym('none');
    await pickTool(painter, 'Brush');
    await mouseDrag(page, await toClient(page, 3300, 300), await toClient(page, 3700, 500));
    const friendShape = { kind: 'shape', tool: 'ellipse', start: { x: 2200, y: 200 }, end: { x: 2600, y: 600 }, opts: { color: '#2a9d8f', size: 14, opacity: 1, fillShape: false, symmetry: { mode: 'quad', copies: 4 } } };
    watcher.sendOp(friendShape);
    const probe = { x: 2400, y: 200 };
    await settle(async () => (await alphaAt(page, PAGE_W - probe.x, PAGE_H - probe.y)) > 60, 4000);
    await page.keyboard.press('Control+z'); await sleep(600);
    const replayed = [];
    for (let i = 0; i < 4; i += 1) {
      const p = mirrorOf(probe, 'quad', i);
      replayed.push(await alphaAt(page, p.x, p.y));
    }
    check('after Undo (opReplay re-applies a friend\'s shape): all four copies are back', replayed.every((n) => n > 60) && (await alphaAt(page, 3500, 400)) === 0, `${replayed.join(',')}; own stroke ${await alphaAt(page, 3500, 400)}`);
    check('symmetry: no page errors', painter.errors.length + friend.errors.length + late.errors.length === 0, [...painter.errors, ...friend.errors, ...late.errors].join(' | '));
    watcher.close();
    await painter.context.close(); await friend.context.close(); await late.context.close();
  }

  // ---- zero: a tap with a shape tool adds nothing ----
  if (want('zero')) {
    const room = roomCode('ZL');
    const desk = await openStudio(browser, base, room, { width: 1280, height: 800 });
    const watcher = new SimClient(wsBase, { room, name: 'watcher' });
    await watcher.connect();
    const shapeOps = () => watcher.all('op').map((m) => m.op).filter((op) => op.kind === 'shape');
    const { page } = desk;
    const box = await page.evaluate(() => window.__T.box());
    const at = (fx, fy) => ({ x: Math.round(box.x + box.w * fx), y: Math.round(box.y + box.h * fy) });
    const h0 = await layerHash(page);
    for (const [tool, spot] of [['Line', at(0.3, 0.4)], ['Rectangle', at(0.5, 0.4)], ['Ellipse', at(0.7, 0.4)]]) {
      await pickTool(desk, tool);
      await page.mouse.move(spot.x, spot.y); await page.mouse.down(); await sleep(150);
      const preview = await page.evaluate(() => window.__T.overlayInk());
      await page.mouse.up(); await sleep(250);
      const h = await layerHash(page);
      check(`mouse tap with ${tool}: no preview, no pixels, no undo step`, preview === 0 && h.hash === h0.hash && (await page.evaluate(() => window.__T.undoDisabled())) === true, `preview ${preview} px, layer ${h.ink} px, undo disabled ${await page.evaluate(() => window.__T.undoDisabled())}`);
    }
    await sleep(600);
    check('mouse taps: no shape op reached the room', shapeOps().length === 0, `${shapeOps().length} ops`);
    // A real short drag still draws (and sends).
    await pickTool(desk, 'Line');
    const s = at(0.4, 0.6);
    await mouseDrag(desk.page, s, { x: s.x + 12, y: s.y }, 3);
    const h1 = await layerHash(page);
    check('a 12 px Line drag still draws, adds an undo step and is sent', h1.ink > h0.ink && (await page.evaluate(() => window.__T.undoDisabled())) === false && (await settle(() => shapeOps().length === 1, 3000)), `layer ${h0.ink} -> ${h1.ink} px, ops ${shapeOps().length}`);
    check('zero desktop: no page errors', desk.errors.length === 0, desk.errors.join(' | '));

    // A finger tap that wobbles a pixel, on a phone.
    const phone = await openStudio(browser, base, room, { width: 390, height: 844, touch: true });
    const pb = await phone.page.evaluate(() => window.__T.box());
    const ph0 = await layerHash(phone.page);
    const opsBefore = shapeOps().length;
    for (const tool of ['Line', 'Rectangle', 'Ellipse']) {
      await pickTool(phone, tool);
      const x = pb.x + pb.w * 0.5; const y = pb.y + pb.h * 0.45;
      const tp = (px, py) => [{ x: px, y: py, id: 1, radiusX: 3, radiusY: 3, force: 0.5 }];
      await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(x, y) }); await sleep(40);
      await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(x + 1.5, y + 1) }); await sleep(40);
      await phone.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(300);
      const h = await layerHash(phone.page);
      check(`finger tap (1.8 px wobble) with ${tool}: no pixels, no undo step`, h.hash === ph0.hash && (await phone.page.evaluate(() => window.__T.undoDisabled())) === true, `layer ${ph0.ink} -> ${h.ink} px`);
    }
    await sleep(600);
    check('finger taps: no shape op reached the room', shapeOps().length === opsBefore, `${shapeOps().length - opsBefore} ops`);
    check('zero phone: no page errors', phone.errors.length === 0, phone.errors.join(' | '));
    watcher.close();
    await phone.context.close();
    await desk.context.close();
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
