/* global document, window, getComputedStyle, navigator */
// The bots' snow day on /advent in a real browser (docs/specs/advent-snow.md 8.2),
// against the built app and an isolated server.js: an OS-assigned port, a scratch
// data folder, no accounts, no paid services, placeholder advent pages. Each
// browser context gets a fixed local date; frames are driven by Playwright's fake
// clock where a check needs exact scene times.
//
//   npm run build && TMPDIR=/tmp/<short> node scripts/advent-snow-verify.mjs [--out DIR] [--baseline-dist DIR] [--soak]
//
// --out: where screenshots go (default: a folder under the OS temp folder).
// --baseline-dist: a dist/ built from the commit before the scene (SN3 compares the
// homepage entry and the AdventPage chunk; without it those are printed as INFO).
// --soak: also run SN8 for 10 real minutes on the real clock and print the numbers.
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { LAYOUTS, buildPlan, cursorAt } from '../src/utils/snowfieldPlan.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const OUT = resolve(arg('--out') || join(tmpdir(), 'advent-snow-shots'));
const BASELINE = arg('--baseline-dist');
const SOAK = process.argv.includes('--soak');
const ADMIN_KEY = 'advent-snow-admin-key-0123456789';
const LABEL = 'Pip, Fern, Momo and Zed the bots paint snowy pine trees and snow forts, throw snowballs and hang ornaments.';
const VIEWPORTS = [{ width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const SPEC = { 375: { h: 156, gap: 8, grow: 101, layout: 'S', oldBottom: 388 }, 768: { h: 196, gap: 12, grow: 126, layout: 'M', oldBottom: 451 }, 1280: { h: 208, gap: 16, grow: 101, layout: 'L', oldBottom: 555 } };
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const DEC7 = '2026-12-07T15:00:00Z'; // 10:00 in New York
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
mkdirSync(OUT, { recursive: true });
let passed = 0;
const failures = [];
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`PASS ${name}`); } else { failures.push(name); console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`); }
};
const info = (line) => console.log(`INFO ${line}`);
if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ is missing: run npm run build first');
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

// ---- Server -------------------------------------------------------------------------------
const dataDir = mkdtempSync(join(tmpdir(), 'advent-snow-'));
// The server's advent clock: Dec 7 (days 1-7 released), as the browsers' dates.
const clockFile = join(dataDir, 'advent-clock.txt');
writeFileSync(clockFile, '2026-12-07T09:00:00Z');
const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, NODE_ENV: 'test', AUTO_CLOSE: 'off', ADMIN_KEY,
    PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', CHAT_CHECK_OPENROUTER_API_KEY: '',
    STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '', ADVENT_AI_ENABLED: '', ADVENT_PLACEHOLDERS: 'on', AI_COLORING_SECOND_REVIEW_MODEL: '',
    ADVENT_CLOCK_FILE: clockFile, ADVENT_TICK_MS: '500',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });
const setOverride = async (override) => {
  const res = await fetch(`${BASE}/api/admin/advent/season`, { method: 'PUT', headers: { 'x-admin-key': ADMIN_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ override }) });
  return res.status;
};

let browser;
const allErrors = [];
async function context({ viewport = VIEWPORTS[0], time = DEC7, reducedMotion = 'no-preference', fake = false, realClock = false, dsf = 1, saveData = false, android = false, snowOff = false, blocking = false }) {
  const mobile = viewport.width < 500;
  const ctx = await browser.newContext({
    viewport, deviceScaleFactor: dsf, serviceWorkers: 'block', timezoneId: 'America/New_York', reducedMotion,
    isMobile: mobile || android, hasTouch: mobile || android, ...(android ? { userAgent: ANDROID_UA } : {}),
  });
  // fake: Playwright's clock drives every timer; realClock: no clock at all (timing
  // measurements; the season is forced on with the admin override instead).
  // A fake clock keeps running in real time until it is paused: pause it, so that time
  // (and the scene) moves only when a check runs the clock.
  if (fake) { await ctx.clock.install({ time: new Date(time) }); await ctx.clock.pauseAt(new Date(Date.parse(time) + 100)); }
  else if (!realClock) await ctx.clock.setFixedTime(new Date(time));
  await ctx.addInitScript(({ saveData: sd, snowOff: off }) => {
    window.localStorage.setItem('happypaint:welcomed:v1', '1');
    if (off && !window.sessionStorage.getItem('snow-seeded')) { window.localStorage.setItem('drawesome:advent:v1', JSON.stringify({ v: 1, opened: [], snow: false })); window.sessionStorage.setItem('snow-seeded', '1'); }
    if (sd) Object.defineProperty(navigator, 'connection', { configurable: true, get: () => ({ saveData: true, addEventListener() {}, removeEventListener() {} }) });
    window.__cls = 0;
    window.__heroCls = 0;
    window.__heroShifts = [];
    // When the scene chunk was requested, in page time (an observer: the resource timing buffer
    // is full of door pictures by then).
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (window.__sceneFetchAt === undefined && /\/assets\/AdventSnowfield-[^/]+\.js$/.test(e.name)) window.__sceneFetchAt = e.startTime;
      }).observe({ type: 'resource', buffered: true });
    } catch { /* not supported */ }
    window.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.hadRecentInput) continue;
          window.__cls += e.value;
          if (e.sources.some((s) => s.node && (s.node.closest?.('.advent-hero') || s.node.parentElement?.closest?.('.advent-hero')))) { window.__heroCls += e.value; window.__heroShifts.push({ t: e.startTime, v: e.value }); }
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: true });
      // Long animation frames name the scripts that ran in them (SN7 attribution).
      window.__loaf = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__loaf.push({ start: e.startTime, duration: e.duration, scripts: (e.scripts || []).map((x) => ({ src: x.sourceURL || '', dur: x.duration, inv: x.invoker || '' })) });
      }).observe({ type: 'long-animation-frame', buffered: true });
    } catch { /* not supported */ }
  }, { saveData, snowOff });
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => { errors.push(e.message); allErrors.push(e.message); });
  // A run that blocks the scene chunk on purpose expects its one failed load.
  page.on('console', (m) => { if (m.type() === 'error' && !(blocking && /Failed to load resource/.test(m.text()))) { errors.push(m.text()); allErrors.push(m.text()); } });
  page.on('request', (r) => requests.push({ url: r.url(), at: Date.now() }));
  return { ctx, page, errors, requests };
}
const box = '.advent-snowfield';
const data = (page) => page.evaluate((sel) => { const el = document.querySelector(sel); return el ? { ...el.dataset } : null; }, box);
const isChunk = (url) => /\/assets\/AdventSnowfield-[^/]+\.(js|css)$/.test(url);
// Waits (real clock) or runs the fake clock until the scene's state is one of `states`.
async function waitState(page, states, fake = false, ms = 9000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const d = await data(page);
    if (d && states.includes(d.state)) return d;
    if (fake) await page.clock.runFor(100);
    await delay(fake ? 20 : 60);
  }
  return data(page);
}
// Fake clock: run until the scene's exact time (its test hook) reaches T in loop `loop`;
// the stop is the first drawn frame at or after T.
const exact = (page) => page.evaluate((sel) => { const d = document.querySelector(sel).snowfieldDrawn; return { t: d.t, loop: d.loop }; }, box);
async function runTo(page, T, loop = 0) {
  for (let k = 0; k < 200000; k += 1) {
    const e = await exact(page);
    const left = T - (e.t + 60 * (e.loop - loop));
    if (left <= 0) return e;
    await page.clock.runFor(left > 1.2 ? Math.round((left - 0.6) * 1000) : 16);
  }
  throw new Error(`scene never reached ${T}`);
}
// SHA-256 of the scene canvases' pixels (the paint and the top layer, which carries the
// labelled cursors; the ground is SVG), plus where the scene says it drew the four labels.
const hashScene = (page) => page.evaluate(async (sel) => {
  const root = document.querySelector(sel);
  const out = [];
  for (const c of root.querySelectorAll('canvas')) {
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const digest = await crypto.subtle.digest('SHA-256', px);
    out.push([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16));
  }
  for (const t of root.snowfieldDrawn?.tags || []) out.push(`${t.x},${t.y},${t.angle},${t.alpha}`);
  return out.join('|');
}, box);
const canvasInk = (page, cls) => page.evaluate(([sel, name]) => {
  const c = document.querySelector(`${sel} canvas.${name}`);
  const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 8) n += 1;
  return n;
}, [box, cls]);
const shot = (page, name) => page.locator(box).screenshot({ path: join(OUT, `${name}.png`) });
const hideSnow = (page) => page.addStyleTag({ content: '.season-snow{visibility:hidden!important}' });
// The labels as the scene drew them (box CSS px), as [left, top, right, bottom].
const tagRects = (page) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const b = el.getBoundingClientRect();
  const lr = (r) => [r[0], r[1], r[0] + r[2], r[1] + r[3]];
  return { box: [0, 0, b.width, b.height], tags: (el.snowfieldDrawn?.tags || []).map((t) => ({ arrow: lr(t.arrow), pill: lr(t.pill), text: t.text, opacity: t.alpha, angle: t.angle, x: t.x, y: t.y })),
    bubbles: (el.snowfieldDrawn?.bubbles || []).map((x) => ({ word: x.word, rect: lr(x.rect) })) };
}, box);
// Near-white pixels of the top canvas inside a stage-unit circle (a snowball).
const whiteNear = (page, x, y, r, L) => page.evaluate(([sel, cx, cy, rad, w]) => {
  const c = document.querySelector(`${sel} canvas.snowfield-fx`);
  const k = c.width / w;
  const x0 = Math.max(0, Math.floor((cx - rad) * k));
  const y0 = Math.max(0, Math.floor((cy - rad) * k));
  const size = Math.ceil(rad * 2 * k);
  const px = c.getContext('2d').getImageData(x0, y0, size, size).data;
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] > 225 && px[i + 1] > 225 && px[i + 2] > 220) n += 1;
  return n;
}, [box, x, y, r, L.w]);
const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const within = (a, b) => a[0] >= b[0] - 0.5 && a[1] >= b[1] - 0.5 && a[2] <= b[2] + 0.5 && a[3] <= b[3] + 0.5;

try {
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) throw new Error(logs);
    try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
    await delay(100);
  }
  await fetch(`${BASE}/api/advent`);
  browser = await chromium.launch({ headless: true });
  const stillHash = {};

  // ---- SN1, SN2, SN3 (lazy), SN15-ish geometry: three viewports on Dec 7 -------------------
  for (const viewport of VIEWPORTS) {
    const w = viewport.width;
    const spec = SPEC[w];
    const { ctx, page, errors, requests } = await context({ viewport });
    let loadAt = 0;
    page.on('load', () => { loadAt = Date.now(); });
    // Hold the chunk until the first geometry is measured, so "before" really is before.
    let release;
    const held = new Promise((done) => { release = done; });
    await page.route(/\/assets\/AdventSnowfield-[^/]+\.js$/, async (route) => { await held; await route.continue(); });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-doors > li');
    await delay(300);
    const geo = () => page.evaluate((sel) => {
      const r = (el) => { const q = el.getBoundingClientRect(); return { top: q.top + window.scrollY, bottom: q.bottom + window.scrollY, left: q.left, width: q.width, height: q.height }; };
      const el = document.querySelector(sel);
      return { box: el && r(el), inner: r(document.querySelector('.advent-hero-inner')), hero: r(document.querySelector('.advent-hero')), door1: r(document.querySelector('.advent-doors > li')),
        scroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth, client: document.documentElement.clientWidth,
        bg: el ? getComputedStyle(el).backgroundImage : '', hills: !!document.querySelector('.advent-hills') };
    }, box);
    const before = await geo();
    release();
    const d = await waitState(page, ['running'], false, 12000);
    await delay(400);
    const after = await geo();
    check(`${w} SN1: the box sits under the text (top = text bottom + ${spec.gap} px)`, Math.abs(after.box.top - (after.inner.bottom + spec.gap)) <= 1, JSON.stringify({ top: after.box.top, inner: after.inner.bottom }));
    check(`${w} SN1: the box is ${spec.h} px tall and full width`, Math.abs(after.box.height - spec.h) <= 0.5 && Math.abs(after.box.width - after.client) <= 0.5 && after.box.left === 0, JSON.stringify(after.box));
    check(`${w} SN1: no horizontal scroll`, after.scroll);
    check(`${w} SN1: the hero ends at the box (bottom padding 0)`, Math.abs(after.hero.bottom - after.box.bottom) <= 0.5, `${after.hero.bottom} vs ${after.box.bottom}`);
    check(`${w} SN5: data-layout is ${spec.layout}`, d?.layout === spec.layout, JSON.stringify(d));
    check(`${w} SN2: door 1 does not move when the scene loads`, Math.abs(before.door1.top - after.door1.top) < 0.5 && before.box && Math.abs(before.box.height - after.box.height) < 0.5, `${before.door1.top} -> ${after.door1.top}`);
    check(`${w} SN2: the box has the CSS hills before the scene draws`, before.bg.includes('radial-gradient') && !before.hills);
    info(`${w} SN1: box ${after.box.top.toFixed(0)}-${after.box.bottom.toFixed(0)}, door row 1 ${after.door1.top.toFixed(0)}-${after.door1.bottom.toFixed(0)}`);
    const chunkReq = requests.find((r) => /AdventSnowfield-[^/]+\.js/.test(r.url));
    check(`${w} SN3: the scene chunk is requested only after load`, !!chunkReq && loadAt > 0 && chunkReq.at >= loadAt, JSON.stringify({ chunk: chunkReq?.at, loadAt }));
    await delay(Math.max(0, 12000 - 400));
    // The hero's shift is counted from the moment the scene chunk is requested: the box is in the
    // first paint at its final size, so the scene can move nothing before it is fetched. Before
    // that, main's web fonts swap in the hero and the nav on a cold load at 768 and 1280 (the
    // route loader no longer draws its text in the display font), with or without the scene: the
    // same page with the override off is printed below for comparison (release 3 integration).
    const cls = await page.evaluate(() => {
      const from = window.__sceneFetchAt || 0;
      return { cls: window.__cls, hero: window.__heroCls, from, scene: window.__heroShifts.filter((x) => x.t >= from).reduce((a, x) => a + x.v, 0) };
    });
    check(`${w} SN2: layout shift from the hero once the scene is fetched is 0 (${cls.scene.toFixed(4)})`, cls.from > 0 && cls.scene === 0, JSON.stringify(cls));
    info(`${w} SN2: hero layout shift before the scene chunk was requested (at ${cls.from.toFixed(0)} ms): ${(cls.hero - cls.scene).toFixed(4)}`);
    check(`${w} SN2: whole-page layout shift ${cls.cls.toFixed(4)} <= 0.005`, cls.cls <= 0.005);
    await shot(page, `sn1-${w}`);
    await page.screenshot({ path: join(OUT, `sn1-${w}-page.png`) });
    // SN15: backing sizes at this viewport's DPR (1).
    const sizes = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} canvas`)].map((c) => [c.className, c.width, c.height, c.getBoundingClientRect().width, c.getBoundingClientRect().height]), box);
    check(`${w} SN15: canvases are backed at DPR 1`, sizes.every(([, cw, ch, bw, bh]) => cw === Math.round(bw) && ch === Math.round(bh)), JSON.stringify(sizes));
    check(`${w} SN19: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
    // With the override off: the hero as it was, no chunk.
    await setOverride('off');
    const off = await context({ viewport });
    await off.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await off.page.waitForSelector('.advent-doors > li');
    await delay(3000);
    const o = await off.page.evaluate(() => ({ box: !!document.querySelector('.advent-snowfield'), hills: !!document.querySelector('.advent-hills'), bottom: document.querySelector('.advent-hero').getBoundingClientRect().bottom + window.scrollY, hero: window.__heroCls }));
    info(`${w} SN2: the same page with the override off (no scene): hero layout shift ${o.hero.toFixed(4)}`);
    check(`${w} SN13: override off: no box, the hills, hero bottom ${o.bottom.toFixed(1)} as today (${spec.oldBottom})`, !o.box && o.hills && Math.abs(o.bottom - spec.oldBottom) <= 1.5, JSON.stringify(o));
    check(`${w} SN13: override off: the scene chunk is never requested`, !off.requests.some((r) => isChunk(r.url)));
    check(`${w} SN1: the hero grows by ${(after.hero.bottom - o.bottom).toFixed(1)} px (<= ${spec.grow})`, after.hero.bottom - o.bottom <= spec.grow);
    await off.ctx.close();
    await setOverride('auto');
  }

  // SN1: Dec 1 at 375 x 667: today's door is fully in the first screen.
  {
    const { ctx, page } = await context({ time: '2026-12-01T15:00:00Z' });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    const door = await page.evaluate(() => document.querySelector('.advent-doors > li').getBoundingClientRect().bottom);
    check(`375 SN1: on Dec 1 door 1 ends at ${door.toFixed(0)} <= 667 (no scroll)`, door <= 667);
    await page.screenshot({ path: join(OUT, 'sn1-375-dec01-first-screen.png') });
    await ctx.close();
  }

  // SN2c: the chunk blocked: the CSS hills stay, the doors do not move.
  {
    const { ctx, page } = await context({ blocking: true });
    await page.route(/\/assets\/AdventSnowfield-[^/]+\.js$/, (route) => route.abort());
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await delay(3500);
    const g = await page.evaluate((sel) => ({ bg: getComputedStyle(document.querySelector(sel)).backgroundImage, door: document.querySelector('.advent-doors > li').getBoundingClientRect().top, kids: document.querySelector(sel).children.length }), box);
    const ok = await context({});
    await ok.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(ok.page, ['running']);
    const door = await ok.page.evaluate(() => document.querySelector('.advent-doors > li').getBoundingClientRect().top);
    check('375 SN2: chunk blocked: the CSS hills show and door 1 is where it is with the scene', g.bg.includes('radial-gradient') && g.kids === 0 && Math.abs(g.door - door) < 0.5, JSON.stringify({ ...g, door }));
    await shot(page, 'sn2-chunk-blocked-375');
    await ctx.close();
    await ok.ctx.close();
  }

  // ---- SN3: lazy everywhere else, sizes -------------------------------------------------------
  {
    for (const path of ['/', '/about', '/advent/7']) {
      const { ctx, page, requests } = await context({ viewport: VIEWPORTS[2] });
      await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
      await delay(3500);
      check(`SN3: ${path} never requests the scene chunk`, !requests.some((r) => isChunk(r.url)));
      if (path === '/advent/7') check('SN17: /advent/7 has no box', !(await page.$(box)));
      await ctx.close();
    }
    const assets = join(ROOT, 'dist', 'assets');
    const files = readdirSync(assets);
    const gz = (f) => gzipSync(readFileSync(join(assets, f))).length;
    const js = files.find((f) => /^AdventSnowfield-.*\.js$/.test(f));
    const css = files.find((f) => /^AdventSnowfield-.*\.css$/.test(f));
    const pageJs = files.filter((f) => /^AdventPage-.*\.js$/.test(f));
    check('SN3: the AdventPage chunk does not contain snowfieldFrame', pageJs.every((f) => !readFileSync(join(assets, f), 'utf8').includes('snowfieldFrame')));
    check('SN3: the scene chunk contains snowfieldFrame', readFileSync(join(assets, js), 'utf8').includes('snowfieldFrame'));
    check(`SN3: scene chunk JS ${(gz(js) / 1024).toFixed(2)} KB gzip (<= 21.5 KB: builder note B14 and fixer note F8; the design said 10)`, gz(js) <= 21.5 * 1024);
    // The scene's few CSS rules live in advent.css (builder note B15): the chunk injects no stylesheet.
    check(`SN3: the scene chunk injects no stylesheet (${css || 'no CSS file'})`, !css);
    const entry = (dir) => {
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      const list = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
      return list.reduce((sum, f) => sum + gzipSync(readFileSync(join(dir, f))).length, 0);
    };
    const advent = (dir) => readdirSync(join(dir, 'assets')).filter((f) => /^AdventPage-.*\.(js|css)$/.test(f)).reduce((sum, f) => sum + gzipSync(readFileSync(join(dir, 'assets', f))).length, 0);
    const nowEntry = entry(join(ROOT, 'dist'));
    const nowAdvent = advent(join(ROOT, 'dist'));
    if (BASELINE && existsSync(join(BASELINE, 'index.html'))) {
      const be = entry(BASELINE);
      const ba = advent(BASELINE);
      check(`SN3: homepage entry JS + CSS grew by ${((nowEntry - be) / 1024).toFixed(3)} KB gzip (<= 0.05 KB)`, nowEntry - be <= 0.05 * 1024);
      check(`SN3: AdventPage JS + CSS grew by ${((nowAdvent - ba) / 1024).toFixed(2)} KB gzip (<= 1.2 KB)`, nowAdvent - ba <= 1.2 * 1024);
    } else {
      info(`SN3: homepage entry ${(nowEntry / 1024).toFixed(1)} KB, AdventPage ${(nowAdvent / 1024).toFixed(1)} KB gzip (no --baseline-dist given)`);
    }
  }

  // ---- SN4 determinism and frames, SN5 phases (fake clock) -----------------------------------
  // Context A plays the scene live to each time T; context B, fresh, seeks to A's exact
  // scene times (the box's test hook): the same pixels means the live, frame-by-frame
  // painting equals painting straight to that time, in another browser context.
  const TIMES = [3, 6.6, 7, 10, 18, 27, 33, 45, 48, 59];
  for (const viewport of VIEWPORTS) {
    const w = viewport.width;
    const L = LAYOUTS[SPEC[w].layout];
    const plan = buildPlan(L.name, 1225, 0);
    const a = await context({ viewport, fake: true, dsf: 2 });
    await a.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const st = await waitState(a.page, ['running'], true);
    check(`${w} SN5: the scene is running (fake clock)`, st?.state === 'running', JSON.stringify(st));
    await hideSnow(a.page);
    const live = [];
    let covered = 0;
    for (const T of TIMES) {
      const e = await runTo(a.page, T);
      live.push({ ...e, hash: await hashScene(a.page) });
      {
        // Labels as drawn: none covers another's name (more than 4 px both ways).
        const r = await tagRects(a.page);
        const cover = (p, q) => Math.min(p[2], q[2]) - Math.max(p[0], q[0]) > 4 && Math.min(p[3], q[3]) - Math.max(p[1], q[1]) > 4;
        let hitHere = false;
        for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) if (cover(r.tags[i].pill, r.tags[j].pill)) hitHere = true;
        if (r.bubbles.some((b) => r.tags.some((g) => cover(b.rect, g.pill)))) hitHere = true;
        if (hitHere) covered += 1;
      }
      if (T === 6.6) {
        const ball = plan.throws.find((b) => b.n === 0);
        const sv = (e.t - ball.t0) / (ball.t1 - ball.t0);
        const bx = ball.x0 + (ball.x1 - ball.x0) * sv;
        const by = (1 - sv) * ball.y0 + sv * ball.y1 - 4 * ball.h * sv * (1 - sv);
        const n = await whiteNear(a.page, bx, by, ball.r + 1, L);
        check(`${w} SN4: at t = ${e.t.toFixed(3)} the first snowball is in the air (throw 0, released at 6.4)`, sv > 0 && sv < 1 && n > 4, JSON.stringify({ sv, bx, by, n }));
      }
      await shot(a.page, `sn4-${w}-t${String(T).padStart(2, '0')}`);
      if (T === 59) {
        // The bots wait at home on fresh snow (fixer V6): no paint, no fx, no bubble, the four
        // labels inside the box where the next loop starts.
        const [paintInk, fxInk] = [await canvasInk(a.page, 'snowfield-paint'), await canvasInk(a.page, 'snowfield-fx')];
        const r = await tagRects(a.page);
        const home = r.tags.every((t, i) => {
          const [hx, hy] = L.home[['pip', 'fern', 'momo', 'zed'][i]];
          const sc = Math.min(r.box[3] / L.h, r.box[2] / L.w);
          return Math.abs(t.x - ((r.box[2] - L.w * sc) / 2 + hx * sc)) <= 3 && Math.abs(t.y - (r.box[3] - L.h * sc + hy * sc)) <= 3;
        });
        check(`${w} SN4: at t = 59 the paint layer is clear and only the four waiting labels are drawn, at home and inside the box`, paintInk === 0 && fxInk > 0 && r.bubbles.length === 0 && home && r.tags.every((t) => within(t.arrow, r.box) && within(t.pill, r.box)), JSON.stringify({ paintInk, fxInk, r }));
      }
      if (T === 48) {
        const r = await tagRects(a.page);
        const inBox = r.tags.every((t) => within(t.arrow, r.box) && within(t.pill, r.box));
        let apart = true;
        for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) {
          const p = r.tags[i];
          const q = r.tags[j];
          if (hit(p.pill, q.pill) || hit(p.pill, q.arrow) || hit(p.arrow, q.pill)) apart = false;
        }
        check(`${w} SN5: at t = 48 the four drawn labels are inside the box and apart`, r.tags.length === 4 && inBox && apart, JSON.stringify(r));
        check(`${w} SN5: every visible cursor says "the bot"`, r.tags.every((t) => / the bot$/.test(t.text) && t.opacity > 0.9));
      }
    }
    // Wobble (in the second loop): Zed's label turns about its arrow tip, which stays
    // exactly where the plan puts the cursor.
    const plan1 = buildPlan(L.name, 1225, 1);
    for (const n of [0, 3]) {
      const land = plan1.throws.find((b) => b.n === n).t1;
      const e = await runTo(a.page, land + 0.15, 1);
      const r = await tagRects(a.page);
      const zed = r.tags[3];
      const sc = Math.min(r.box[3] / L.h, r.box[2] / L.w);
      const [px, py] = cursorAt(plan1, 'zed', e.t);
      const ex = (r.box[2] - L.w * sc) / 2 + px * sc;
      const ey = r.box[3] - L.h * sc + py * sc;
      check(`${w} SN5: Zed wobbles after throw ${n} (label turned ${(zed.angle * 180 / Math.PI).toFixed(1)} deg)`, Math.abs(zed.angle) > 0.02, JSON.stringify({ zed, t: e.t }));
      check(`${w} SN5: the wobble never moves the cursor tip (${zed.x},${zed.y} vs ${ex.toFixed(1)},${ey.toFixed(1)})`, Math.abs(zed.x - ex) <= 0.6 && Math.abs(zed.y - ey) <= 0.6);
    }
    await runTo(a.page, 49.6, 1);
    const words = (await tagRects(a.page)).bubbles.map((b) => b.word);
    check(`${w} SN5: at t = 49.5 a bubble reads "Ta-da!"`, words.includes('Ta-da!'), words.join(','));
    await shot(a.page, `sn5-${w}-tada`);
    const dd = await data(a.page);
    check(`${w} SN5: data-t and data-loop follow the scene (loop 1 after 60 s)`, dd.loop === '1' && Math.abs(Number(dd.t) - 49.6) < 0.1, JSON.stringify(dd));
    check(`${w} SN19: no page errors (live run)`, a.errors.length === 0, a.errors.join(' | '));
    await a.ctx.close();
    const b = await context({ viewport, fake: true, dsf: 2 });
    await b.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(b.page, ['running'], true);
    const seeks = [];
    for (const e of live) {
      await b.page.evaluate(([sel, t, loop]) => document.querySelector(sel).snowfieldSeek(t, loop), [box, e.t, e.loop]);
      // The seek paints in idle slices: run the clock until it is done at that time.
      for (let k = 0; k < 400; k += 1) {
        const d = await b.page.evaluate((sel) => { const x = document.querySelector(sel).snowfieldDrawn; return { t: x.t, busy: x.busy }; }, box);
        if (!d.busy && d.t === e.t) break;
        await b.page.clock.runFor(16);
      }
      seeks.push(await hashScene(b.page));
    }
    check(`${w} SN19: no page errors (seek run)`, b.errors.length === 0, b.errors.join(' | '));
    await b.ctx.close();
    const same = live.map((e, i) => e.hash === seeks[i]);
    check(`${w} SN4: live frames equal a fresh context's seek to the same scene time (t = ${live.map((e) => e.t.toFixed(2)).join(', ')})`, same.every(Boolean), JSON.stringify(same));
    check(`${w} SN5: no label or bubble covers another label's name at the ${TIMES.length} sampled times (${covered})`, covered === 0);
    check(`${w} SN4: consecutive frames differ`, live.every((e, i) => i === 0 || e.hash !== live[i - 1].hash));
  }

  // ---- SN11 reduced motion, SN12 Save-Data: the still scene -----------------------------------
  for (const viewport of VIEWPORTS) {
    const w = viewport.width;
    const hashes = [];
    for (const k of [0, 1]) {
      const { ctx, page, errors } = await context({ viewport, reducedMotion: 'reduce' });
      await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
      const st = await waitState(page, ['still']);
      await delay(3000);
      const after = await data(page);
      const tags = await tagRects(page);
      const r = await page.evaluate(() => ({ snow: !!document.querySelector('.season-snow, .season-snow-toggle') }));
      r.bubbles = tags.bubbles.length;
      hashes.push(await hashScene(page));
      stillHash[w] = hashes[0];
      if (k === 0) {
        check(`${w} SN11: reduced motion: data-state still, no frames over 3 s`, st?.state === 'still' && after.frames === '0' && after.t === '48.0', JSON.stringify(after));
        check(`${w} SN11: reduced motion: no snow, no snow button, no bubble`, !r.snow && r.bubbles === 0, JSON.stringify(r));
        check(`${w} SN11: the four tags show with their "the bot" labels`, tags.tags.length === 4 && tags.tags.every((t) => / the bot$/.test(t.text) && t.opacity > 0.9 && within(t.pill, tags.box)));
        check(`${w} SN11: the still image is not blank`, (await canvasInk(page, 'snowfield-paint')) > 1000);
        await shot(page, `sn11-still-${w}`);
        if (w === 1280) {
          await page.emulateMedia({ reducedMotion: 'no-preference' });
          const run = await waitState(page, ['running'], false, 4000);
          check('1280 SN11: back to no-preference starts the scene from t = 48', run?.state === 'running' && Number(run.t) >= 48 && Number(run.t) < 52, JSON.stringify(run));
        }
      }
      check(`${w} SN19: no page errors (reduced motion ${k + 1})`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
    check(`${w} SN11: the still image is identical across two contexts`, hashes[0] === hashes[1]);
  }
  {
    const { ctx, page, errors } = await context({ saveData: true });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const st = await waitState(page, ['still']);
    await delay(3000);
    const after = await data(page);
    const snow = await page.evaluate(() => !!document.querySelector('.season-snow, .season-snow-toggle'));
    check('375 SN12: Save-Data: the still scene, no frames, no snow', st?.state === 'still' && after.frames === '0' && !snow, JSON.stringify(after));
    check('375 SN12: Save-Data still image equals the reduced-motion one', (await hashScene(page)) === stillHash[375]);
    check('375 SN19: no page errors (Save-Data)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- SN9 pause with the snow button, SN10 hidden and off screen (real clock) ---------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[2] });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    await page.waitForSelector('canvas.season-snow', { timeout: 6000 });
    await delay(1200);
    const frames = () => page.evaluate((sel) => ({ scene: Number(document.querySelector(sel).dataset.frames), snow: Number(document.querySelector('canvas.season-snow')?.dataset.frames || -1), t: Number(document.querySelector(sel).dataset.t), state: document.querySelector(sel).dataset.state }), box);
    await page.locator('.season-snow-toggle').click();
    await delay(300);
    const a = await frames();
    await delay(1000);
    const b = await frames();
    check('SN9: the snow button pauses the scene and the snow within 300 ms', a.scene === b.scene && a.snow === b.snow && b.state === 'paused', JSON.stringify({ a, b }));
    await page.locator('.season-snow-toggle').click();
    await delay(700);
    const c = await frames();
    check('SN9: pressed again, both resume and the scene time continues', c.scene > b.scene && c.snow > b.snow && c.state === 'running' && c.t >= b.t - 0.1 && c.t <= b.t + 1.2, JSON.stringify({ b, c }));
    // SN10: a hidden tab.
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await delay(300);
    const h1 = await frames();
    await delay(1000);
    const h2 = await frames();
    check('SN10: a hidden tab stops the scene (state stopped, no frames, time still)', h1.scene === h2.scene && h2.state === 'stopped' && h1.t === h2.t, JSON.stringify({ h1, h2 }));
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')); });
    await delay(600);
    const h3 = await frames();
    check('SN10: visible again, it resumes', h3.scene > h2.scene && h3.state === 'running', JSON.stringify(h3));
    await page.locator('.advent-doors > li').nth(24).scrollIntoViewIfNeeded();
    await delay(500);
    const s1 = await frames();
    await delay(1000);
    const s2 = await frames();
    check('SN10: scrolled away, the scene stops within 500 ms and its time stands still', s1.scene === s2.scene && s1.t === s2.t && s2.state === 'stopped', JSON.stringify({ s1, s2 }));
    await page.evaluate(() => window.scrollTo(0, 0));
    await delay(600);
    const s3 = await frames();
    check('SN10: scrolled back, it resumes', s3.scene > s2.scene && s3.state === 'running', JSON.stringify(s3));
    check('SN19: no page errors (pause, hidden, scroll)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const w = viewport.width;
    const { ctx, page, errors } = await context({ viewport, snowOff: true });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const st = await waitState(page, ['still']);
    await delay(1500);
    const d = await data(page);
    check(`${w} SN9: loaded with the snow off: the still scene, no frames`, st?.state === 'still' && d.frames === '0' && d.t === '48.0', JSON.stringify(d));
    check(`${w} SN9: its image equals the reduced-motion still image`, (await hashScene(page)) === stillHash[w]);
    await page.locator('.season-snow-toggle').click();
    const run = await waitState(page, ['running'], false, 3000);
    check(`${w} SN9: "Let it snow" starts the scene from t = 48`, run?.state === 'running' && Number(run.t) >= 48 && Number(run.t) < 50.5, JSON.stringify(run));
    check(`${w} SN19: no page errors (snow off)`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- SN6 frame cost and SN7 long tasks at 4x CPU throttle, SN16 no network -----------------
  // The real clock (no Playwright clock, which coarsens performance.now), so the season
  // is forced on for these runs with the admin override.
  await setOverride('on');
  // Long tasks (>= 50 ms) from the scene chunk's request on, each with the scene's own
  // script time inside it (from the long animation frames that cover it).
  const sinceChunk = () => {
    const chunk = performance.getEntriesByType('resource').find((e) => /AdventSnowfield-[^/]+\.js/.test(e.name));
    if (!chunk) return [];
    return window.__longTasks.filter((t) => t.start + t.duration > chunk.startTime && t.duration >= 50).map((t) => {
      let scene = 0;
      const other = new Map();
      for (const f of window.__loaf) {
        if (f.start > t.start + t.duration || f.start + f.duration < t.start) continue;
        for (const x of f.scripts) {
          if (/AdventSnowfield-/.test(x.src)) scene += x.dur;
          else other.set(x.src.replace(/^.*\//, '') || x.inv, (other.get(x.src.replace(/^.*\//, '') || x.inv) || 0) + x.dur);
        }
      }
      return { start: Math.round(t.start), duration: Math.round(t.duration), scene: Math.round(scene), other: Object.fromEntries([...other].map(([k, v]) => [k, Math.round(v)])) };
    });
  };
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const w = viewport.width;
    const { ctx, page, errors, requests } = await context({ viewport, realClock: true });
    await ctx.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.__raf = [];
      window.requestAnimationFrame = (cb) => raf((ts) => {
        const el = document.querySelector('.advent-snowfield');
        const before = el?.dataset.frames;
        const snow = document.querySelector('canvas.season-snow');
        const snowBefore = snow?.dataset.frames;
        const t0 = performance.now();
        cb(ts);
        const dt = performance.now() - t0;
        window.__raf.push({ name: cb.name || 'anonymous', ts, dt, drew: (el && el.dataset.frames !== before) || (snow && snow.dataset.frames !== snowBefore), scene: el && el.dataset.frames !== before });
        if (window.__raf.length > 4000) window.__raf.splice(0, 1000);
      });
    });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Performance.enable');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running'], false, 20000);
    const startPerf = await page.evaluate(() => performance.now());
    const m0 = await cdp.send('Performance.getMetrics');
    const f0 = Number((await data(page)).frames);
    const reqBefore = requests.length;
    await delay(20000);
    const m1 = await cdp.send('Performance.getMetrics');
    const f1 = Number((await data(page)).frames);
    const raf = await page.evaluate((since) => window.__raf.filter((r) => r.ts >= since), startPerf);
    const scene = raf.filter((r) => r.name === 'snowfieldFrame' && r.scene).map((r) => r.dt);
    const perFrame = new Map();
    for (const r of raf) if (r.drew) perFrame.set(r.ts, (perFrame.get(r.ts) || 0) + r.dt);
    const all = [...perFrame.values()];
    const metric = (m, name) => m.metrics.find((x) => x.name === name).value;
    const per = (name) => ((metric(m1, name) - metric(m0, name)) * 1000) / Math.max(1, f1 - f0);
    const fps = (f1 - f0) / 20;
    info(`${w} SN6: per scene frame in the 20 s run: all scripts (falling snow included) ${per('ScriptDuration').toFixed(2)} ms, style ${per('RecalcStyleDuration').toFixed(2)} ms, layout ${per('LayoutDuration').toFixed(2)} ms`);
    check(`${w} SN6: snowfieldFrame median ${median(scene).toFixed(2)} ms (<= 2.5), p95 ${pct(scene, 0.95).toFixed(2)} ms (<= 6) at 4x`, median(scene) <= 2.5 && pct(scene, 0.95) <= 6, `${scene.length} frames`);
    check(`${w} SN6: all rAF callbacks per drawn frame median ${median(all).toFixed(2)} ms (<= 4)`, median(all) <= 4);
    check(`${w} SN6: ${fps.toFixed(1)} scene frames a second (20-31)`, fps >= 20 && fps <= 31);
    const long = await page.evaluate(sinceChunk);
    check(`${w} SN7: no long task >= 50 ms of the scene's own code from its chunk request to +20 s at 4x (scene script >= 25 ms in one)`, long.every((t) => t.scene < 25), JSON.stringify(long));
    info(`${w} SN7: long tasks after the chunk request, with script attribution: ${JSON.stringify(long)}`);
    info(`${w} SN7: all long tasks since navigation (page boot included): ${JSON.stringify(await page.evaluate(() => window.__longTasks.filter((t) => t.duration >= 50).map((t) => Math.round(t.duration))))}`);
    const late = requests.slice(reqBefore).filter((r) => !r.url.startsWith('data:'));
    check(`${w} SN16: no request in 20 s of scene`, late.length === 0, late.map((r) => r.url).join(', '));
    check(`${w} SN19: no page errors (4x run)`, errors.length === 0, errors.join(' | '));
    info(`${w} SN6: ${scene.length} scene frames measured; rAF names ${[...new Set(raf.map((r) => r.name))].join(', ')}`);
    await ctx.close();
    // The scene's own main-thread time: this page against the same page with the scene
    // chunk blocked (falling snow and all else as before), five alternating 12 s pairs
    // on this shared machine, the median difference per scene frame.
    const taskRate = async (blockChunk) => {
      const run = await context({ viewport, realClock: true, blocking: blockChunk });
      if (blockChunk) await run.page.route((url) => /AdventSnowfield-/.test(url.href), (route) => route.abort());
      const c = await run.ctx.newCDPSession(run.page);
      await c.send('Performance.enable');
      await c.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await run.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
      if (!blockChunk) await waitState(run.page, ['running'], false, 20000);
      await delay(4000);
      const a0 = await c.send('Performance.getMetrics');
      const fr0 = blockChunk ? 0 : Number((await data(run.page)).frames);
      await delay(12000);
      const a1 = await c.send('Performance.getMetrics');
      const fr1 = blockChunk ? 0 : Number((await data(run.page)).frames);
      await run.ctx.close();
      return { rate: ((metric(a1, 'TaskDuration') - metric(a0, 'TaskDuration')) * 1000) / 12, fps: (fr1 - fr0) / 12 };
    };
    const diffs = [];
    const pairs = [];
    for (let k = 0; k < 5; k += 1) {
      const on = await taskRate(false);
      const off = await taskRate(true);
      diffs.push((on.rate - off.rate) / Math.max(1, on.fps));
      pairs.push(`${on.rate.toFixed(0)}/${off.rate.toFixed(0)}`);
    }
    const perTask = median(diffs);
    info(`${w} SN6: main thread at 4x, ms/s with the scene / with its chunk blocked (falling snow in both): ${pairs.join(', ')}`);
    check(`${w} SN6: the scene's own main-thread time per frame, median of 5 pairs ${perTask.toFixed(2)} ms at 4x (<= 4) [${diffs.map((d) => d.toFixed(2)).join(', ')}]`, perTask <= 4);
  }
  // SN7: back on /advent late in the loop (the scene resumes after 56.5 s), the wrap to the
  // next loop takes no long frame: the next plan is built in idle slices, never on the
  // frame that needs it (fixer D2; it took one 49 ms frame callback before).
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[2], realClock: true });
    await ctx.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.__sceneDt = [];
      window.requestAnimationFrame = (cb) => raf((ts) => { const t0 = performance.now(); cb(ts); if (cb.name === 'snowfieldFrame') window.__sceneDt.push(performance.now() - t0); });
    });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running'], false, 20000);
    for (let k = 0; k < 900; k += 1) { const d = await data(page); if (Number(d.t) >= 56.8 && Number(d.t) < 58.5) break; await delay(100); }
    await page.evaluate(() => { window.history.pushState({}, '', '/advent/1'); window.dispatchEvent(new window.PopStateEvent('popstate')); });
    await delay(800);
    await page.evaluate(() => { window.history.pushState({}, '', '/advent'); window.dispatchEvent(new window.PopStateEvent('popstate')); });
    const back = await waitState(page, ['running'], false, 20000);
    const since = await page.evaluate(() => { window.__sceneDt.length = 0; return performance.now(); });
    let after = null;
    for (let k = 0; k < 150; k += 1) { after = await data(page); if (after.loop !== '0' && Number(after.t) > 1) break; await delay(100); }
    const r = await page.evaluate((s) => ({ dt: window.__sceneDt.slice(), long: window.__loaf.filter((f) => f.start >= s && f.duration >= 50).map((f) => ({ d: Math.round(f.duration), scene: Math.round(f.scripts.filter((x) => /AdventSnowfield-/.test(x.src)).reduce((a, x) => a + x.dur, 0)) })) }), since);
    const worst = Math.max(0, ...r.dt);
    info(`1280 SN7 late resume: back at t ${back?.t}, then loop ${after?.loop} t ${after?.t}; slowest snowfieldFrame ${worst.toFixed(1)} ms; long frames ${JSON.stringify(r.long)}`);
    check(`1280 SN7: resumed at t >= 56.8, the loop wraps with no snowfieldFrame call over 16 ms at 4x (${worst.toFixed(1)}) and no long frame of the scene's own script`, Number(back?.t) >= 56.5 && after?.loop === '1' && worst <= 16 && r.long.every((x) => x.scene < 25), JSON.stringify({ back, after, long: r.long }));
    check('1280 SN19: no page errors (late resume)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  {
    const { ctx, page } = await context({ viewport: VIEWPORTS[2], reducedMotion: 'reduce', realClock: true });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['still'], false, 15000);
    await delay(1000);
    const long = await page.evaluate(sinceChunk);
    check('1280 SN7: the still render (renderTo 48 on L) makes no long task of its own at 4x (scene script >= 25 ms in one)', long.every((t) => t.scene < 25), JSON.stringify(long));
    info(`1280 SN7 still: long tasks after the chunk request, with script attribution: ${JSON.stringify(long)}`);
    await ctx.close();
  }
  await setOverride('auto');

  // ---- SN8 memory over 10 loops (fake clock) -------------------------------------------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[2], fake: true });
    const cdp = await ctx.newCDPSession(page);
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running'], true);
    const measure = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const heap = await cdp.send('Runtime.getHeapUsage');
      const dom = await page.evaluate(() => ({ nodes: document.querySelectorAll('*').length, canvases: document.querySelectorAll('canvas').length }));
      return { used: heap.usedSize, ...dom };
    };
    for (let k = 0; k < 2; k += 1) await page.clock.runFor(60_000);
    await runTo(page, 1, 2);
    const at2 = await measure();
    for (let k = 0; k < 8; k += 1) await page.clock.runFor(60_000);
    const d = await runTo(page, 1, 10);
    const at10 = await measure();
    check(`SN8: heap after loop 10 within 1 MB of loop 2 (${((at10.used - at2.used) / 1048576).toFixed(2)} MB)`, at10.used - at2.used <= 1048576, JSON.stringify({ at2, at10, d }));
    check('SN8: DOM node and canvas counts unchanged', at2.nodes === at10.nodes && at2.canvases === at10.canvases, JSON.stringify({ at2, at10 }));
    check('SN19: no page errors (10 loops)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  if (SOAK) {
    const { ctx, page } = await context({ viewport: VIEWPORTS[2] });
    const cdp = await ctx.newCDPSession(page);
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
    const start = await heap();
    const samples = [];
    for (let m = 1; m <= 10; m += 1) { await delay(60_000); samples.push(((await heap()) - start) / 1048576); }
    const d = await data(page);
    info(`SN8 soak: 10 real minutes, heap growth by minute (MB): ${samples.map((s) => s.toFixed(2)).join(', ')}; loop ${d.loop}, frames ${d.frames}`);
    check('SN8 soak: heap growth over 10 minutes <= 1 MB', samples[samples.length - 1] <= 1);
    await ctx.close();
  }

  // ---- SN13 season: January, the override on -------------------------------------------------
  {
    const jan = await context({ time: '2027-01-02T15:00:00Z' });
    await jan.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await delay(3000);
    const j = await jan.page.evaluate(() => ({ box: !!document.querySelector('.advent-snowfield'), hills: !!document.querySelector('.advent-hills') }));
    check('SN13: Jan 2 2027 (auto): no box, the hills, no chunk', !j.box && j.hills && !jan.requests.some((r) => isChunk(r.url)), JSON.stringify(j));
    await jan.ctx.close();
    // The season ends with December 30 (season.js): a fresh load on Dec 31 has no box, and a
    // calendar left open across local midnight loses the box with the snow and its button.
    const dec31 = await context({ time: '2026-12-31T15:00:00Z' });
    await dec31.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await delay(3000);
    const d31 = await dec31.page.evaluate(() => ({ box: !!document.querySelector('.advent-snowfield'), hills: !!document.querySelector('.advent-hills') }));
    check('SN13: Dec 31 (auto): no box, the hills, no chunk', !d31.box && d31.hills && !dec31.requests.some((r) => isChunk(r.url)), JSON.stringify(d31));
    await dec31.ctx.close();
    const cross = await context({ time: '2026-12-31T04:59:45Z', fake: true }); // Dec 30 23:59:45 New York
    await cross.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const was = await waitState(cross.page, ['running'], true);
    const scene = () => cross.page.evaluate(() => ({ box: !!document.querySelector('.advent-snowfield'), hills: !!document.querySelector('.advent-hills'),
      hero: document.querySelector('.advent-hero')?.className, button: !!document.querySelector('.season-snow-toggle'), h1: document.querySelector('.advent-hero h1')?.textContent }));
    const pre = await scene();
    let post = pre;
    for (let k = 0; k < 16 && post.box; k += 1) { await cross.page.clock.runFor(5000); await delay(50); post = await scene(); }
    check('SN13: open across midnight Dec 31 (New York): the scene runs before, then the box goes, the hills come back, no snow button',
      was?.state === 'running' && pre.box && !post.box && post.hills && post.hero === 'advent-hero' && !post.button, JSON.stringify({ was, pre, post }));
    check('SN19: no page errors (across midnight Dec 31)', cross.errors.length === 0, cross.errors.join(' | '));
    await cross.ctx.close();
    await setOverride('on');
    const on = await context({ time: '2027-01-05T15:00:00Z' });
    await on.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const st = await waitState(on.page, ['running']);
    check('SN13: override on, Jan 5 2027: the scene shows', st?.state === 'running', JSON.stringify(st));
    await on.ctx.close();
    await setOverride('auto');
  }

  // ---- SN14 accessibility -----------------------------------------------------------------------
  {
    const { ctx, page } = await context({});
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    const img = page.getByRole('img', { name: LABEL, exact: true });
    check('SN14: one role=img with the exact label', (await img.count()) === 1);
    const tree = await page.evaluate((sel) => {
      const el = document.querySelector(sel);
      const kids = [...el.querySelectorAll('*')];
      return { label: el.getAttribute('aria-label'), role: el.getAttribute('role'), hidden: kids.filter((k) => k.parentElement === el).every((k) => k.getAttribute('aria-hidden') === 'true'), focusable: kids.filter((k) => k.matches('a, button, input, [tabindex]')).length, pe: getComputedStyle(el).pointerEvents };
    }, box);
    check('SN14: every child of the box is aria-hidden, nothing focusable, pointer-events none', tree.hidden && tree.focusable === 0 && tree.pe === 'none' && tree.role === 'img', JSON.stringify(tree));
    await page.evaluate(() => { const h = document.querySelector('.advent-hero h1'); h.setAttribute('tabindex', '-1'); h.focus(); });
    await page.keyboard.press('Tab');
    const first = await page.evaluate(() => document.activeElement?.closest('.advent-doors > li') ? [...document.querySelectorAll('.advent-doors > li')].indexOf(document.activeElement.closest('li')) + 1 : document.activeElement?.className || 'none');
    check('SN14: Tab from the heading goes straight to door 1', first === 1, String(first));
    const snap = await page.locator(box).ariaSnapshot();
    check('SN14: the accessibility tree shows only the image and its label', snap.trim().startsWith('- img') && !/Pip the bot|Hee hee|Ta-da/.test(snap), snap);
    // A touch drag that starts on the box scrolls the page.
    const cdp = await ctx.newCDPSession(page);
    const r = await page.locator(box).boundingBox();
    const y0 = await page.evaluate(() => window.scrollY);
    const x = Math.round(r.x + r.width / 2);
    const yStart = Math.round(r.y + r.height / 2);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: yStart }] });
    for (let k = 1; k <= 12; k += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: yStart - k * 18 }] }); await delay(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await delay(500);
    const y1 = await page.evaluate(() => window.scrollY);
    check(`SN14: a touch drag on the box scrolls the page (${y0} -> ${y1})`, y1 > y0 + 50);
    await ctx.close();
  }

  // ---- SN15 crisp at DPR 1, 2, 3 (375) and 2 (1280) -------------------------------------------
  for (const [viewport, dsf] of [[VIEWPORTS[0], 1], [VIEWPORTS[0], 2], [VIEWPORTS[0], 3], [VIEWPORTS[2], 2]]) {
    const { ctx, page } = await context({ viewport, dsf });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    const s = await page.evaluate((sel) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return { area: b.width * b.height, list: [...document.querySelectorAll(`${sel} canvas`)].map((c) => { const q = c.getBoundingClientRect(); return [c.className.split(' ')[0], c.width, c.height, q.width, q.height]; }) };
    }, box);
    const r = Math.min(dsf, s.area < 120000 ? 3 : 2);
    check(`${viewport.width} SN15: DPR ${dsf}: every canvas backed at x${r}`, s.list.every(([, cw, ch, bw, bh]) => cw === Math.round(bw * r) && ch === Math.round(bh * r)), JSON.stringify(s));
    if (dsf === 3) await shot(page, 'sn15-375-dpr3');
    await ctx.close();
  }

  // ---- SN17 day view and back ---------------------------------------------------------------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[2] });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(page, ['running']);
    await delay(2500);
    const before = Number((await data(page)).t);
    await page.locator('.advent-doors > li').nth(6).locator('.adv-door').focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/advent\/7$/, { timeout: 4000 });
    check('SN17: the day page has no box', !(await page.$(box)));
    await page.goBack();
    // Back restores the scroll at door 7, below the box: bring the box into view.
    await page.waitForSelector(box);
    await page.evaluate(() => window.scrollTo(0, 0));
    const back = await waitState(page, ['running'], false, 8000);
    check(`SN17: back on /advent the scene resumes (t ${before} -> ${back?.t})`, back?.state === 'running' && Number(back.t) >= before, JSON.stringify(back));
    check('SN19: no page errors (day view and back)', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- SN18 Android Chrome ---------------------------------------------------------------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[0], dsf: 2.625, android: true, fake: true });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const st = await waitState(page, ['running'], true);
    const g = await page.evaluate((sel) => { const b = document.querySelector(sel).getBoundingClientRect(); const i = document.querySelector('.advent-hero-inner').getBoundingClientRect(); return { top: b.top, inner: i.bottom, h: b.height, w: b.width }; }, box);
    check('SN18: Android: the box is laid out as on any phone', st?.state === 'running' && Math.abs(g.top - (g.inner + 8)) <= 1 && Math.abs(g.h - 156) <= 0.5 && Math.abs(g.w - 375) <= 0.5, JSON.stringify(g));
    await hideSnow(page);
    await runTo(page, 7);
    check('SN18: Android: the first snowball flies by t = 7', (await canvasInk(page, 'snowfield-fx')) > 0);
    await runTo(page, 27);
    await shot(page, 'sn18-android-t27');
    check('SN18: Android: the scene paints', (await canvasInk(page, 'snowfield-paint')) > 1000);
    check('SN19: no page errors (Android)', errors.length === 0, errors.join(' | '));
    await ctx.close();
    const real = await context({ viewport: VIEWPORTS[0], dsf: 2.625, android: true });
    await real.page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await waitState(real.page, ['running']);
    await real.page.waitForSelector('.season-snow-toggle', { timeout: 6000 });
    await real.page.locator('.season-snow-toggle').tap();
    await delay(500);
    const p = await data(real.page);
    check('SN18: Android: a tap on the snow button pauses the scene', p.state === 'paused', JSON.stringify(p));
    await real.ctx.close();
  }
  check(`SN19: no page error and no console error in any run (${allErrors.length})`, allErrors.length === 0, allErrors.slice(0, 5).join(' | '));
} catch (error) {
  failures.push(`crashed: ${error?.message || error}`);
  console.log(`FAIL crashed: ${error?.stack || error}`);
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await new Promise((done) => { child.once('exit', done); setTimeout(done, 5000); });
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failures.length} failed. Screenshots: ${OUT}`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exitCode = 1;
}
