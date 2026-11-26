/* eslint-env node */
/* global document, window, localStorage, Image, URL, Blob, H */
// Pictures of the 8:5 document at their true shape (bugfix spec step 8),
// measured in Chrome with a circle drawn by the Ellipse tool:
//   studio  the replay player (480x300 canvas), a replay series saved at the
//           old 480x360 size, "Save to Paint Space" from the player (the real
//           timelapse GIF path: GIF size and first frame, its thumbnail), a
//           Ctrl+S quick-save preview in My Art, Paint Space template and
//           sticker thumbnails, legacy 4:3 previews shown in those cards, and
//           both panels at 375 px (no sideways scroll, nothing cut off)
//   share   the share/export module itself (bundled from src/utils): plain and
//           Inktober frames, the finished PNG and the MP4 share asset (decoded
//           back in a <video>), for new and legacy snapshots
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/doc-aspect-verify.mjs [studio,share]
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
const TMP = mkdtempSync(join(tmpdir(), 'aspect-'));
// A circle drawn on the page should measure height/width 1 everywhere; the
// 4:3 bug gave 1.19-1.22. Pixel rounding on a ~60-90 px circle stays < 0.05.
const TOL = 0.05;

const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
function skip(label, why) {
  console.log(`SKIP  ${label}  (${why})`);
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
// The share/export module as a page script (window.H), straight from src/utils.
async function buildShareHarness() {
  const dir = join(TMP, 'harness');
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, 'entry.js');
  writeFileSync(entry, [
    `export * from ${JSON.stringify(join(ROOT, 'src/utils/replayShare.js'))};`,
    `export { fitDocBox, drawDocImage } from ${JSON.stringify(join(ROOT, 'src/utils/docFit.js'))};`,
  ].join('\n'));
  await build({
    configFile: false, root: ROOT, logLevel: 'error', cacheDir: join(TMP, 'vite-cache-h'), publicDir: false,
    envDir: join(TMP, 'env'),
    build: { outDir: join(dir, 'out'), emptyOutDir: true, minify: false, lib: { entry, formats: ['iife'], name: 'H', fileName: () => 'h.js' } },
  });
  return join(dir, 'out', 'h.js');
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

// In-page helpers: red-ink boxes in canvases / images / screenshots, and the
// legacy 4:3 pictures the old code saved (a circle stretched 1.2x taller).
const IN_PAGE = () => {
  const T = {};
  T.isInk = (d, i) => d[i + 3] > 100 && d[i] - d[i + 1] > 90 && d[i] - d[i + 2] > 90;
  T.inkOf = (source, w, h) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.drawImage(source, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data;
    let x0 = 1e9; let y0 = 1e9; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y += 1) {
      for (let xx = 0; xx < w; xx += 1) {
        if (T.isInk(d, (y * w + xx) * 4)) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    }
    return x1 < 0 ? null : { w: x1 - x0 + 1, h: y1 - y0 + 1, ratio: (y1 - y0 + 1) / (x1 - x0 + 1), x0, y0 };
  };
  T.canvasInk = (sel) => {
    const c = typeof sel === 'string' ? document.querySelector(sel) : sel;
    return { size: [c.width, c.height], ink: T.inkOf(c, c.width, c.height) };
  };
  T.load = (src) => new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = fail; i.src = src; });
  T.imageInk = async (src) => {
    const i = await T.load(src);
    return { size: [i.naturalWidth, i.naturalHeight], ink: T.inkOf(i, i.naturalWidth, i.naturalHeight) };
  };
  // A picture of the whole 8:5 page holding a circle, squeezed into w x h the
  // way the old code did (drawn straight into the frame, no letterbox).
  T.legacyCanvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, w, h);
    const sx = w / 4000; const sy = h / 2500;
    x.strokeStyle = '#e00000'; x.lineWidth = Math.max(2, 3 * (w / 480));
    x.beginPath();
    x.ellipse(2000 * sx, 1250 * sy, 600 * sx, 600 * sy, 0, 0, Math.PI * 2);
    x.stroke();
    return c;
  };
  T.legacyBlob = (w, h) => new Promise((done) => T.legacyCanvas(w, h).toBlob(done, 'image/png'));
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
  window.__T = T;
};
// Ink box of an element as it is SHOWN on screen (a real screenshot).
async function shownInk(page, locator) {
  const png = (await locator.screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const T = window.__T;
    const i = await T.load(`data:image/png;base64,${b64}`);
    return { shot: [i.naturalWidth, i.naturalHeight], ink: T.inkOf(i, i.naturalWidth, i.naturalHeight) };
  }, png);
}
// Round within TOL, or within 2 px for the small on-screen cards (the 4:3 bug
// adds 20%, 4 px on a 20 px circle).
const ratioOk = (ink) => !!ink && Math.abs(ink.h - ink.w) <= Math.max(2, TOL * Math.max(ink.w, ink.h));
const fmt = (ink) => (ink ? `ink ${ink.w}x${ink.h}, h/w ${ink.ratio.toFixed(3)}` : 'no ink');

async function openStudio(browser, base, options) {
  const context = await browser.newContext(options);
  await context.addInitScript(() => { try { localStorage.setItem('happypaint:welcomed:v1', '1'); } catch { /* private mode */ } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/join/${roomCode('AS')}`, { waitUntil: 'networkidle' });
  await until(() => page.evaluate(() => !!document.querySelector('.overlay-canvas')), 'the studio', 30_000);
  await sleep(1500);
  for (let i = 0; i < 5; i += 1) {
    const button = page.locator('.modal-backdrop button').filter({ hasText: /start|draw|got it|let|ok|paint|skip|close/i }).first();
    if (await button.count()) { await button.click().catch(() => {}); await sleep(400); } else break;
  }
  await page.evaluate(IN_PAGE);
  return { context, page, errors };
}
const noSideways = (page) => page.evaluate(() => ({
  ok: document.scrollingElement.scrollWidth <= window.innerWidth + 1,
  sw: document.scrollingElement.scrollWidth, vw: window.innerWidth,
}));
const allInside = (page, sel) => page.evaluate((s) => {
  const vw = window.innerWidth;
  const boxes = [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect());
  return { n: boxes.length, ok: boxes.length > 0 && boxes.every((r) => r.left >= -0.5 && r.right <= vw + 0.5 && r.width > 0), worst: Math.max(0, ...boxes.map((r) => r.right - vw)) };
}, sel);

let server;
let browser;
try {
  const needStudio = want('studio');
  const base = process.env.BASE || (needStudio || want('share') ? (server = await startServer(await buildRuntime())).base : null);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });

  if (needStudio) {
    const { page, errors } = await openStudio(browser, base, { viewport: { width: 1280, height: 800 } });
    // A red circle: equal width and height on screen (the view scale is uniform).
    const red = await page.evaluate(() => {
      const list = [...document.querySelectorAll('.color-swatch')];
      const hit = list.find((b) => { const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(getComputedStyle(b).backgroundColor); return m && +m[1] > 180 && +m[2] < 90 && +m[3] < 90; });
      if (!hit) return null;
      hit.click();
      return hit.getAttribute('aria-label');
    });
    check('studio: picked a red swatch', !!red, red || 'none');
    await page.locator('.tool-section .brush-chip', { hasText: 'Ellipse' }).first().click();
    await page.evaluate(() => document.activeElement?.blur?.());
    const st = await page.evaluate(() => { const r = document.querySelector('.overlay-canvas').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const cx = Math.round(st.x + st.w * 0.5); const cy = Math.round(st.y + st.h * 0.5);
    await page.mouse.move(cx - 150, cy - 150); await page.mouse.down();
    await page.mouse.move(cx, cy, { steps: 4 }); await page.mouse.move(cx + 150, cy + 150, { steps: 4 }); await page.mouse.up();
    await sleep(700);
    const onCanvas = await page.evaluate(() => window.__T.canvasInk('.display-canvas'));
    check('studio: the circle on the canvas is round', ratioOk(onCanvas.ink), fmt(onCanvas.ink));

    // A replay series saved by the old code (480x360), then the player.
    const injected = await page.evaluate(async () => {
      const T = window.__T;
      const ref = T.findRef((c) => c && typeof c === 'object' && typeof c.setSnapshots === 'function' && typeof c.captureManual === 'function');
      if (!ref) return false;
      const blob = await T.legacyBlob(480, 360);
      ref.current.setSnapshots([{ seq: 1, blob, kind: 'keyframe', width: 480, height: 360, capturedAt: new Date().toISOString(), changeScore: null }]);
      return true;
    });
    check('studio: a 480x360 legacy snapshot was put in the replay series', injected);
    await page.locator('button:visible', { hasText: 'Timelapse' }).first().click();
    await until(() => page.evaluate(() => !!document.querySelector('.replay-canvas')), 'the replay player');
    await sleep(900);
    const first = await page.evaluate(() => {
      const c = document.querySelector('.replay-canvas'); const r = c.getBoundingClientRect();
      return { ...window.__T.canvasInk(c), css: [r.width, r.height] };
    });
    check('replay player: the canvas is 480x300 (8:5)', first.size[0] === 480 && first.size[1] === 300, `${first.size}`);
    check('replay player: shown in an 8:5 box', Math.abs(first.css[0] / first.css[1] - 1.6) < 0.01, first.css.map(Math.round).join('x'));
    check('replay player: the legacy 4:3 snapshot plays back round (un-stretched)', ratioOk(first.ink), fmt(first.ink));
    const max = await page.locator('.replay-scrubber').getAttribute('max');
    await page.locator('.replay-scrubber').fill(String(max));
    await sleep(300);
    const last = await page.evaluate(() => window.__T.canvasInk('.replay-canvas'));
    check('replay player: the circle drawn now is round', ratioOk(last.ink), `${fmt(last.ink)}; frame ${max}`);
    const shownLast = await shownInk(page, page.locator('.replay-canvas'));
    check('replay player: round as shown on screen', ratioOk(shownLast.ink), fmt(shownLast.ink));

    // The real timelapse GIF path: "Save to Paint Space" from the player.
    await page.locator('.replay-modal button, button', { hasText: 'Save to Paint Space' }).first().click();
    const asset = await until(() => page.evaluate(() => {
      const ref = window.__T.findRef((c) => Array.isArray(c) && c.some((a) => a && a.kind && a.payload));
      const hit = ref?.current.find((a) => a.payload?.isTimelapse);
      return hit ? { gif: hit.payload.gif, thumb: hit.thumbnail, frames: hit.payload.frame_count } : null;
    }), 'the timelapse asset', 30_000);
    const gif = await page.evaluate(async (a) => {
      const bytes = Uint8Array.from(atob(a.gif.split(',')[1]), (ch) => ch.charCodeAt(0));
      const w = bytes[6] | (bytes[7] << 8); const h = bytes[8] | (bytes[9] << 8);
      const firstFrame = await window.__T.imageInk(a.gif);
      const thumb = await window.__T.imageInk(a.thumb);
      return { w, h, firstFrame, thumb };
    }, asset);
    check('timelapse GIF: 480x300 (8:5)', gif.w === 480 && gif.h === 300, `${gif.w}x${gif.h}, ${asset.frames} frames`);
    check('timelapse GIF: its first frame (the legacy 4:3 snapshot) is round', ratioOk(gif.firstFrame.ink), fmt(gif.firstFrame.ink));
    check('timelapse thumbnail: 200x125 and round', gif.thumb.size[0] === 200 && gif.thumb.size[1] === 125 && ratioOk(gif.thumb.ink), `${gif.thumb.size}, ${fmt(gif.thumb.ink)}`);
    await page.locator('.replay-modal button, .studio-modal button', { hasText: 'Close' }).first().click().catch(() => page.keyboard.press('Escape'));
    await sleep(400);

    // Quick save (Ctrl+S) and its card in My Art.
    await page.keyboard.press('Control+s');
    await sleep(2000);
    await page.locator('button:visible', { hasText: 'Gallery' }).first().click();
    await until(() => page.evaluate(() => !!document.querySelector('.myart-quick-item img')?.complete), 'the quick-save card');
    await sleep(300);
    const quickImg = page.locator('.myart-quick-item img').first();
    const quick = await page.evaluate(async () => {
      const i = document.querySelector('.myart-quick-item img'); const r = i.getBoundingClientRect();
      return { ...(await window.__T.imageInk(i.src)), css: [r.width, r.height], fit: getComputedStyle(i).objectFit };
    });
    check('quick-save preview: 400x250 and round', quick.size[0] === 400 && quick.size[1] === 250 && ratioOk(quick.ink), `${quick.size}, ${fmt(quick.ink)}`);
    check('quick-save card: an 8:5 box', Math.abs(quick.css[0] / quick.css[1] - 1.6) < 0.02, `${quick.css.map((n) => n.toFixed(1)).join('x')} ${quick.fit}`);
    const quickShown = await shownInk(page, quickImg);
    check('quick-save card: the circle is round as shown', ratioOk(quickShown.ink), fmt(quickShown.ink));
    await page.evaluate(() => { document.querySelector('.myart-quick-item img').src = window.__T.legacyCanvas(400, 300).toDataURL(); });
    await sleep(300);
    const quickLegacy = await shownInk(page, quickImg);
    check('quick-save card: a preview saved at the old 400x300 shows round', ratioOk(quickLegacy.ink), fmt(quickLegacy.ink));
    const closeMyArt = async () => {
      await page.locator('.myart-head button[aria-label="Close"]').click();
      await until(() => page.evaluate(() => !document.querySelector('.myart-card')), 'My Art to close');
    };
    await closeMyArt();

    // Paint Space: template + sticker thumbnails.
    for (const label of ['Save template', 'Save sticker']) {
      const button = page.locator('.paint-space-actions button', { hasText: label }).first();
      await button.scrollIntoViewIfNeeded();
      await button.click();
      await sleep(1500);
    }
    const openSpace = page.locator('.paint-space-actions button', { hasText: 'Open' }).first();
    await openSpace.scrollIntoViewIfNeeded();
    await openSpace.click();
    await until(() => page.evaluate(() => document.querySelectorAll('.ps-asset img').length >= 3), 'the Paint Space cards');
    await sleep(500);
    const cards = await page.evaluate(async () => {
      const out = [];
      for (const i of document.querySelectorAll('.ps-asset img')) {
        const r = i.getBoundingClientRect();
        out.push({ title: i.closest('.ps-asset')?.querySelector('span')?.textContent || '', css: [r.width, r.height], ...(await window.__T.imageInk(i.src)) });
      }
      return out;
    });
    for (const kind of ['Template', 'Sticker', 'Timelapse']) {
      const card = cards.find((c) => c.title.startsWith(kind));
      check(`Paint Space ${kind.toLowerCase()} thumbnail: 200x125, round, in an 8:5 box`,
        card && card.size[0] === 200 && card.size[1] === 125 && ratioOk(card.ink) && Math.abs(card.css[0] / card.css[1] - 1.6) < 0.02,
        card ? `${card.size}, ${fmt(card.ink)}, box ${card.css.map((n) => n.toFixed(1)).join('x')}` : 'missing');
    }
    const tIndex = cards.findIndex((c) => c.title.startsWith('Template'));
    const tImg = page.locator('.ps-asset img').nth(tIndex);
    const tShown = await shownInk(page, tImg);
    check('Paint Space card: the template circle is round as shown', ratioOk(tShown.ink), fmt(tShown.ink));
    await page.evaluate((n) => { document.querySelectorAll('.ps-asset img')[n].src = window.__T.legacyCanvas(200, 150).toDataURL(); }, tIndex);
    await sleep(300);
    const tLegacy = await shownInk(page, tImg);
    check('Paint Space card: a thumbnail saved at the old 200x150 shows round', ratioOk(tLegacy.ink), fmt(tLegacy.ink));

    // Phone width: the same panels lay out with nothing cut off.
    await page.setViewportSize({ width: 375, height: 812 });
    await sleep(600);
    const psPhone = await allInside(page, '.ps-asset img');
    const psSide = await noSideways(page);
    check('375 px: Paint Space cards fit the screen, no sideways scroll', psPhone.ok && psSide.ok, `${psPhone.n} cards, worst overflow ${psPhone.worst.toFixed(1)} px, scrollWidth ${psSide.sw}/${psSide.vw}`);
    await page.locator('.paint-space-modal .modal-title-actions button', { hasText: 'Close' }).click();
    await until(() => page.evaluate(() => !document.querySelector('.paint-space-modal')), 'Paint Space to close');
    // On a phone the Gallery button sits in the (closed) tools sheet; this
    // checks the My Art layout, so it presses the same button directly.
    const galleryButton = page.locator('button', { hasText: 'Gallery' }).first();
    if (await galleryButton.count()) {
      await galleryButton.evaluate((b) => b.click());
      await until(() => page.evaluate(() => !!document.querySelector('.myart-quick-item img')), 'the quick-save card at 375 px');
      await sleep(400);
      const qPhone = await allInside(page, '.myart-quick-item img');
      const qSide = await noSideways(page);
      const qBox = await page.evaluate(() => { const r = document.querySelector('.myart-quick-item img').getBoundingClientRect(); return [r.width, r.height]; });
      check('375 px: My Art quick-save cards fit, 8:5, no sideways scroll', qPhone.ok && qSide.ok && Math.abs(qBox[0] / qBox[1] - 1.6) < 0.03, `${qPhone.n} cards ${qBox.map((n) => n.toFixed(1)).join('x')}, scrollWidth ${qSide.sw}/${qSide.vw}`);
    } else {
      check('375 px: My Art has a Gallery button', false, 'no Gallery button');
    }
    check('studio: no page errors', errors.length === 0, errors.join(' | '));
    await page.context().close();
  }

  if (want('share')) {
    const script = await buildShareHarness();
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`${base}/healthz`);
    await page.addScriptTag({ path: script });
    await page.evaluate(IN_PAGE);
    const out = await page.evaluate(async () => {
      const T = window.__T;
      const blobOf = (c) => new Promise((done) => c.toBlob(done, 'image/png'));
      // A NEW snapshot: the page with a circle at 480x300 (8:5).
      const fresh = T.legacyCanvas(480, 300);
      const legacy = T.legacyCanvas(480, 360);
      const res = {};
      for (const [name, src] of [['new', fresh], ['legacy', legacy]]) {
        for (const themed of [false, true]) {
          const c = document.createElement('canvas');
          c.width = H.REPLAY_SHARE_WIDTH; c.height = H.REPLAY_SHARE_HEIGHT;
          H.paintExportFrame(c.getContext('2d'), src, { width: c.width, height: c.height, themed, prompt: 'Map', eventLabel: 'Inktober 2026' });
          res[`${name}-${themed ? 'themed' : 'plain'}`] = T.canvasInk(c);
        }
      }
      // A frame of another shape letterboxes instead of stretching.
      const odd = document.createElement('canvas');
      odd.width = 480; odd.height = 360;
      H.paintExportFrame(odd.getContext('2d'), fresh, { width: 480, height: 360 });
      res.oddFrame = T.canvasInk(odd);
      const snapshots = [{ blob: await blobOf(legacy) }, { blob: await blobOf(fresh) }];
      const png = await H.buildFinishedPng({ snapshots });
      res.png = await T.imageInk(URL.createObjectURL(png));
      res.mp4Supported = await H.supportsMp4Share(H.REPLAY_SHARE_WIDTH, H.REPLAY_SHARE_HEIGHT);
      const asset = await H.buildReplayShareAsset({ snapshots });
      res.assetKind = asset?.kind;
      if (asset?.kind === 'mp4') {
        const video = document.createElement('video');
        video.muted = true;
        video.src = URL.createObjectURL(asset.blob);
        await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = () => fail(new Error('video decode')); });
        res.video = [video.videoWidth, video.videoHeight];
        const grab = async (t) => {
          await new Promise((done) => { video.onseeked = done; video.currentTime = t; });
          const c = document.createElement('canvas');
          c.width = video.videoWidth; c.height = video.videoHeight;
          c.getContext('2d').drawImage(video, 0, 0);
          return T.canvasInk(c).ink;
        };
        res.videoFirst = await grab(0.01);
        res.videoLast = await grab(Math.max(0.02, video.duration - 0.05));
      }
      res.sizes = [H.REPLAY_SHARE_WIDTH, H.REPLAY_SHARE_HEIGHT];
      return res;
    });
    check('share: the default share size is 480x300 (8:5)', out.sizes[0] === 480 && out.sizes[1] === 300, `${out.sizes}`);
    for (const key of ['new-plain', 'new-themed', 'legacy-plain', 'legacy-themed']) {
      check(`share frame ${key}: the circle is round`, ratioOk(out[key].ink), fmt(out[key].ink));
    }
    check('share frame in a 480x360 frame: letterboxed, still round', ratioOk(out.oddFrame.ink), fmt(out.oddFrame.ink));
    check('finished PNG: 480x300 and round', out.png.size[0] === 480 && out.png.size[1] === 300 && ratioOk(out.png.ink), `${out.png.size}, ${fmt(out.png.ink)}`);
    if (out.mp4Supported && out.assetKind === 'mp4') {
      check('MP4 share: 480x300', out.video[0] === 480 && out.video[1] === 300, `${out.video}`);
      check('MP4 share: first frame (legacy snapshot) round', ratioOk(out.videoFirst), fmt(out.videoFirst));
      check('MP4 share: last frame round', ratioOk(out.videoLast), fmt(out.videoLast));
    } else {
      skip('MP4 share', `this Chrome does not encode H.264 at 480x300 (supported=${out.mp4Supported}, asset=${out.assetKind}); the PNG fallback was checked above`);
    }
    check('share: no page errors', errors.length === 0, errors.join(' | '));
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
