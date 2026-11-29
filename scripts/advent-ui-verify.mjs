/* global document, window, localStorage, getComputedStyle, PerformanceObserver, Event, NodeFilter, MutationObserver */
// The Advent Calendar in a real browser (docs/specs/advent.md 8.4), against the built
// app and an isolated server.js: an OS-assigned port, a scratch data folder, no
// accounts, no paid services, placeholder pages (ADVENT_PLACEHOLDERS=on) plus one
// AI-sourced page for day 7 dropped into the CLI inbox (a local outline, no network),
// and the advent clock moved through ADVENT_CLOCK_FILE (NODE_ENV=test). Each browser
// context gets a fixed time and a time zone that match the case.
//
//   npm run build && TMPDIR=/tmp/<short> node scripts/advent-ui-verify.mjs [--out DIR] [--baseline-dist DIR]
//
// --out: where screenshots go (default: a folder under the OS temp folder).
// --baseline-dist: a dist/ built from the commit before the advent (item 14 compares the
// homepage's entry JS + CSS against it; without it the sizes are printed as INFO).
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { outlineDataUrl } from '../server/aiColoringProvider.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const OUT = resolve(arg('--out') || join(tmpdir(), 'advent-ui-shots'));
const BASELINE = arg('--baseline-dist');
const ADMIN_KEY = 'advent-ui-admin-key-0123456789';
const VIEWPORTS = [{ width: 375, height: 667 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
mkdirSync(OUT, { recursive: true });
let passed = 0;
const failures = [];
const check = (name, condition, detail = '') => {
  if (condition) { passed += 1; console.log(`PASS ${name}`); } else { failures.push(name); console.log(`FAIL ${name}${detail ? `: ${detail}` : ''}`); }
};
const info = (line) => console.log(`INFO ${line}`);
if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ is missing: run npm run build first');

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

// ---- Server -------------------------------------------------------------------------------
const dataDir = mkdtempSync(join(tmpdir(), 'advent-ui-'));
const clockFile = join(dataDir, 'advent-clock.txt');
const setClock = (iso) => writeFileSync(clockFile, iso);
setClock('2026-12-07T09:00:00Z');
// Day 7 as an AI page (from the CLI inbox): a local outline, so the AI line shows.
{
  const flat = await sharp(Buffer.from(`<svg width="1536" height="1024"><rect width="1536" height="1024" fill="white"/><g fill="none" stroke="black" stroke-width="9" stroke-linejoin="round">
    <path d="M520 760 L760 380 L1000 760 Z"/><path d="M640 570 L760 380 L880 570"/><circle cx="700" cy="520" r="18"/><circle cx="820" cy="520" r="18"/>
    <path d="M1000 760 C1180 700 1260 560 1180 470 C1120 400 1040 470 1100 540"/><path d="M200 860 H1336"/><circle cx="300" cy="200" r="60"/><circle cx="1240" cy="220" r="40"/></g></svg>`)).png().toBuffer();
  const url = await outlineDataUrl(flat);
  const inbox = join(dataDir, 'advent', 'inbox');
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const id = 'c_a11a11a11a11';
  writeFileSync(join(inbox, `day-07.${id}.png`), Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  writeFileSync(join(inbox, `day-07.${id}.json`), JSON.stringify({ v: 1, day: 7, candidate: id, createdAt: Date.now(), source: 'ai',
    model: 'x-ai/grok-imagine-image-2.0', secondReviewModel: 'anthropic/claude-haiku-5.5', review: 'passed', hold: false, costMicroUsd: 0, costUnknown: false }));
}
// A one-sheet coloring library for the print page (S2): never the real library.
const coloringDir = join(dataDir, 'coloring-library');
mkdirSync(join(coloringDir, 'full'), { recursive: true });
mkdirSync(join(coloringDir, 'thumbs'), { recursive: true });
writeFileSync(join(coloringDir, 'full', 'snowy-cabin-coloring-page.png'), await sharp(Buffer.from('<svg width="1200" height="900"><rect width="1200" height="900" fill="white"/><g fill="none" stroke="black" stroke-width="8"><path d="M300 700V420l300-200 300 200v280z"/><rect x="520" y="520" width="160" height="180"/><circle cx="1000" cy="160" r="70"/></g></svg>')).png().toBuffer());
writeFileSync(join(coloringDir, 'index.json'), JSON.stringify({ count: 1, sheets: [{ id: 'snowy-cabin-coloring-page', title: 'Snowy cabin', category: 'winter' }] }));
const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, NODE_ENV: 'test', AUTO_CLOSE: 'off', ADMIN_KEY,
    PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', CHAT_CHECK_OPENROUTER_API_KEY: '',
    STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '', ADVENT_AI_ENABLED: '', ADVENT_PLACEHOLDERS: 'on', ADVENT_CLOCK_FILE: clockFile,
    ADVENT_TICK_MS: '500', AI_COLORING_SECOND_REVIEW_MODEL: '', COLORING_DIR: coloringDir,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });
const adminApi = async (path, method = 'GET', body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'x-admin-key': ADMIN_KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

let browser;
async function context({ viewport, timezoneId = 'America/New_York', time, reducedMotion = 'no-preference', advent = null, running = false }) {
  const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId, reducedMotion, isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  // running: a fake clock the case moves on with ctx.clock.runFor (timers fire); otherwise time stands still.
  if (running) await ctx.clock.install({ time: new Date(time) });
  else await ctx.clock.setFixedTime(new Date(time));
  await ctx.addInitScript((stored) => {
    localStorage.setItem('happypaint:welcomed:v1', '1');
    if (stored && !sessionStorage.getItem('advent-seeded')) { localStorage.setItem('drawesome:advent:v1', stored); sessionStorage.setItem('advent-seeded', '1'); }
    window.__cls = 0;
    window.__adventCls = 0; // shifts with a source inside the banner or the snow
    window.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.hadRecentInput) continue;
          window.__cls += e.value;
          if (e.sources.some((s) => s.node && (s.node.closest?.('.season-banner, .season-snow, .season-snow-toggle') || s.node.parentElement?.closest?.('.season-banner')))) window.__adventCls += e.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: true });
    } catch { /* not supported */ }
  }, advent ? JSON.stringify(advent) : null);
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push({ url: r.url(), at: Date.now() }));
  return { ctx, page, errors, requests };
}
const shot = (page, name, full = false) => page.screenshot({ path: join(OUT, `${name}.png`), fullPage: full });
const frames = (page) => page.evaluate(() => Number(document.querySelector('canvas.season-snow')?.dataset.frames || -1));
const label = (page, day) => page.locator('.advent-doors > li').nth(day - 1).locator('.adv-door').getAttribute('aria-label');
// Each countdown unit ("0 min", "until Christmas") must sit on one line.
const splitUnits = (root) => {
  const el = document.querySelector(root);
  if (!el) return ['missing'];
  const nodes = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ n, start: text.length }); text += n.data; }
  const at = (i) => { const hit = [...nodes].reverse().find((x) => x.start <= i); return [hit.n, i - hit.start]; };
  const bad = [];
  for (const m of text.matchAll(/\d+ (?:days?|hrs?|min)|until Christmas/g)) {
    const range = document.createRange();
    range.setStart(...at(m.index));
    range.setEnd(...at(m.index + m[0].length - 1));
    range.setEnd(range.endContainer, range.endOffset + 1);
    const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
    if (tops.size > 1) bad.push(m[0]);
  }
  return text.trim() ? bad : ['empty'];
};
// Where the homepage banner sits against the poster masthead (run in the page). `clipped`: words
// drawn outside the banner's box (visually hidden words for the link's name do not count).
const placement = () => {
  const main = document.querySelector('main');
  const b = main.querySelector('.season-banner');
  const mast = main.querySelector('.curated-header');
  const [bb, mb, kb, sb, btn] = [b, mast, main.querySelector('.jam-kicker'), main.querySelector('.jam-poster-stage'), main.querySelector('.jam-masthead .artwall-draw')].map((n) => n?.getBoundingClientRect());
  const centre = bb && document.elementFromPoint((bb.left + bb.right) / 2, (bb.top + bb.bottom) / 2);
  const clipped = [];
  if (b) {
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.data.trim() || n.parentElement.closest('.season-visually-hidden') || getComputedStyle(n.parentElement).clipPath === 'inset(50%)') continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      if ([...range.getClientRects()].some((r) => r.width && (r.left < bb.left - 0.5 || r.right > bb.right + 0.5 || r.top < bb.top - 0.5 || r.bottom > bb.bottom + 0.5))) clipped.push(n.data.trim());
    }
  }
  return {
    first: !!b && main.firstElementChild === b,
    above: !!bb && bb.bottom <= mb.top + 1,
    inCorner: !!bb && bb.top >= mb.top && bb.bottom <= sb.top && bb.left >= kb.right && bb.right <= document.documentElement.clientWidth,
    onTop: !!centre?.closest('.season-banner'),
    clipped,
    stageTop: Math.round(sb.top * 10) / 10,
    buttonBottom: Math.round(btn.bottom * 10) / 10,
    banner: bb ? [bb.left, bb.top, bb.right, bb.bottom].map(Math.round) : null,
  };
};

try {
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) throw new Error(logs);
    try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
    await delay(100);
  }
  // Import the AI page for day 7 before any public read makes placeholders.
  const admin = await adminApi('/api/admin/advent');
  check('setup: day 7 imported from the inbox as an AI page', admin.body?.days?.[6]?.status === 'published' && admin.body.days[6].source === 'ai', JSON.stringify(admin.body?.days?.[6]?.status));
  setClock('2026-12-07T09:00:00Z');
  await fetch(`${BASE}/api/advent`); // warm the placeholders for the released days
  browser = await chromium.launch({ headless: true });

  // ---- 1. Homepage Dec 3: banner, countdown, snow, no layout shift (three viewports) ------
  for (const viewport of VIEWPORTS) {
    const tag = `${viewport.width}px`;
    const { ctx, page, errors, requests } = await context({ viewport, time: '2026-12-03T17:00:00Z' });
    let loadAt = 0;
    page.on('load', () => { loadAt = Date.now(); });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    const banner = page.locator('main .season-banner');
    await banner.waitFor();
    const text = await banner.innerText();
    check(`${tag} 1: countdown reads 21 days 12 hrs 0 min (noon Dec 3, New York)`, text.includes('21 days 12 hrs 0 min until Christmas'), text);
    const hidden = await banner.locator('.season-visually-hidden').innerText();
    check(`${tag} 1: the full words are there for screen readers`, hidden === '21 days, 12 hours and 0 minutes until Christmas', hidden);
    check(`${tag} 1: the banner links to /advent`, (await banner.getAttribute('href')) === '/advent');
    await page.waitForSelector('canvas.season-snow', { timeout: 4000 }).catch(() => null);
    const snow = await page.evaluate(() => {
      const c = document.querySelector('canvas.season-snow');
      return c ? { pe: getComputedStyle(c).pointerEvents, aria: c.getAttribute('aria-hidden'), pos: getComputedStyle(c).position } : null;
    });
    check(`${tag} 1: snow canvas within 4 s, pointer-events none, aria-hidden`, snow && snow.pe === 'none' && snow.aria === 'true' && snow.pos === 'fixed', JSON.stringify(snow));
    const snowReq = requests.find((r) => /SeasonSnow-[^/]+\.js/.test(r.url));
    check(`${tag} 14: the snow chunk is requested only after load`, !!snowReq && loadAt > 0 && snowReq.at >= loadAt, JSON.stringify({ snow: snowReq?.at, loadAt }));
    await delay(1500);
    const { cls, adventCls } = await page.evaluate(() => ({ cls: window.__cls, adventCls: window.__adventCls }));
    await shot(page, `home-dec03-${viewport.width}`);
    // Measured once the poster has its fonts and size (the Jan 2 page below gets the same wait).
    const order = await page.evaluate(placement);
    if (viewport.width < 600) {
      // Phones: the poster stays the hero and keeps its place; the banner is a sticker in the
      // masthead's empty corner beside the kicker (checked against Jan 2 below).
      check(`${tag} 1: banner is first in <main>, a sticker inside the masthead beside the kicker, above the stage`, order.first && order.inCorner && order.onTop && order.clipped.length === 0, JSON.stringify(order));
    } else {
      check(`${tag} 1: banner is first in <main>, above the masthead`, order.first && order.above, JSON.stringify(order));
    }
    // The same homepage on Jan 2 (no banner). The homepage's own poster already shifts
    // (about 0.1 from 768 px up, before the advent existed), so the advent's part is the
    // shift whose sources lie in the banner or the snow; the totals are printed as INFO.
    const jan = await context({ viewport, time: '2027-01-02T17:00:00Z' });
    await jan.page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(2500);
    const baseCls = await jan.page.evaluate(() => window.__cls);
    if (viewport.width < 600) {
      const janPoster = await jan.page.evaluate(placement);
      check(`${tag} 1: the poster's stage and button are where they are on Jan 2 (no banner)`, janPoster.stageTop === order.stageTop && janPoster.buttonBottom === order.buttonBottom, JSON.stringify({ dec3: order, jan2: janPoster }));
    }
    check(`${tag} 1: layout shift from the banner and snow ${adventCls.toFixed(4)} <= 0.02`, adventCls <= 0.02);
    info(`${tag} 1: whole-page layout shift ${cls.toFixed(4)} on Dec 3, ${baseCls.toFixed(4)} on Jan 2 (no advent)`);
    await jan.ctx.close();
    check(`${tag} 1: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- 2. Dec 25 and Dec 28 copy --------------------------------------------------------------
  for (const [time, words, name] of [['2026-12-25T15:00:00Z', 'Merry Christmas!', 'dec25'], ['2026-12-28T15:00:00Z', 'All 25 advent pages are open', 'dec28']]) {
    const { ctx, page } = await context({ viewport: VIEWPORTS[0], time });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    const text = await page.locator('.season-banner').innerText();
    check(`2: homepage ${name} says "${words}"`, text.includes(words), text);
    await shot(page, `home-${name}-375`);
    await ctx.close();
  }

  // ---- 3. December 31: exactly the old homepage, plus "Holidays 2026" under Explore -------------
  for (const [time, name] of [['2026-12-31T05:00:00Z', 'dec31'], ['2027-01-01T05:00:00Z', 'jan01']]) {
    const { ctx, page, requests } = await context({ viewport: VIEWPORTS[2], time });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(3500);
    const state = await page.evaluate(() => ({
      banner: !!document.querySelector('.season-banner'),
      snow: !!document.querySelector('.season-snow, .season-snow-toggle'),
      navLink: [...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Advent calendar'),
      holidays: [...document.querySelectorAll('nav [data-group="explore"] a[href="/advent"]')].map((a) => a.textContent.trim()),
      first: document.querySelector('main').firstElementChild?.classList.contains('curated-header'),
    }));
    check(`3: ${name} 00:00 local: no banner, no snow, no "Advent calendar" link, the masthead is first`, !state.banner && !state.snow && !state.navLink && state.first, JSON.stringify(state));
    check(`3: ${name}: Explore has exactly one /advent link, "Holidays 2026"`, state.holidays.length === 1 && state.holidays[0] === 'Holidays 2026', JSON.stringify(state.holidays));
    check(`3: ${name}: no /api/advent request and no snow chunk`, !requests.some((r) => r.url.includes('/api/advent') || /SeasonSnow/.test(r.url)));
    await shot(page, `home-${name}-1280`);
    await ctx.close();
  }

  // ---- 4. The admin override --------------------------------------------------------------------
  {
    let res = await adminApi('/api/admin/advent/season', 'PUT', { override: 'off' });
    check('4: admin override off saved', res.status === 200 && res.body.override === 'off');
    let { ctx, page } = await context({ viewport: VIEWPORTS[0], time: '2026-12-03T17:00:00Z' });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(3000);
    const exploreLinks = () => page.evaluate(() => [...document.querySelectorAll('nav [data-group="explore"] a[href="/advent"]')].map((a) => a.textContent.trim()));
    const off = await page.evaluate(() => ({ attr: document.documentElement.getAttribute('data-season-override'), banner: !!document.querySelector('.season-banner'), snow: !!document.querySelector('.season-snow, .season-snow-toggle') }));
    check('4: override off: Dec 3 homepage has no banner and no snow', off.attr === 'off' && !off.banner && !off.snow, JSON.stringify(off));
    let links = await exploreLinks();
    check('4: override off: Dec 3 Explore has no seasonal link (no "Holidays 2026" before Dec 31)', links.length === 0, JSON.stringify(links));
    await ctx.close();
    ({ ctx, page } = await context({ viewport: VIEWPORTS[0], time: '2026-12-31T17:00:00Z' }));
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    links = await exploreLinks();
    check('4: override off: Dec 31 Explore has "Holidays 2026"', links.length === 1 && links[0] === 'Holidays 2026', JSON.stringify(links));
    await ctx.close();
    res = await adminApi('/api/admin/advent/season', 'PUT', { override: 'on' });
    ({ ctx, page } = await context({ viewport: VIEWPORTS[0], time: '2027-01-05T17:00:00Z' }));
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    const on = await page.locator('.season-banner').innerText().catch(() => '');
    check('4: override on: Jan 5 shows the banner (after-Christmas words)', on.includes('All 25 advent pages are open'), on);
    links = await exploreLinks();
    check('4: override on: Jan 5 Explore has "Advent calendar", not "Holidays 2026"', links.length === 1 && links[0] === 'Advent calendar', JSON.stringify(links));
    await ctx.close();
    await adminApi('/api/admin/advent/season', 'PUT', { override: 'auto' });
  }

  // ---- 5. Reduced motion --------------------------------------------------------------------
  {
    const { ctx, page } = await context({ viewport: VIEWPORTS[0], time: '2026-12-07T09:00:00Z', timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(3000);
    const none = await page.evaluate(() => !document.querySelector('.season-snow, .season-snow-toggle'));
    check('5: reduced motion: no snow canvas and no snow button', none);
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    const door = page.locator('.advent-doors > li').nth(6).locator('button.adv-door');
    await door.click();
    const anim = await page.evaluate(() => {
      const wrap = document.querySelector('.adv-door.is-unwrapping .adv-wrap');
      const s = wrap ? getComputedStyle(wrap) : null;
      return s ? { name: s.animationName, duration: parseFloat(s.animationDuration) } : null;
    });
    check('5: reduced motion: opening a door is a short fade', anim && anim.name === 'adv-fade-off' && anim.duration <= 0.2, JSON.stringify(anim));
    await page.waitForURL(/\/advent\/7$/, { timeout: 3000 }).catch(() => null);
    check('5: reduced motion: it still opens the day', page.url().endsWith('/advent/7'), page.url());
    await ctx.close();
  }

  // ---- 6. Snow pause, reload, visibility ----------------------------------------------------
  {
    const { ctx, page } = await context({ viewport: VIEWPORTS[2], time: '2026-12-07T09:00:00Z', timezoneId: 'America/Los_Angeles' });
    await page.goto(`${BASE}/about`, { waitUntil: 'load' });
    await page.waitForSelector('canvas.season-snow', { timeout: 5000 });
    await delay(600);
    const a = await frames(page);
    await delay(500);
    const b = await frames(page);
    check('6: snow is falling on /about (frames advance)', b > a && a > 0, `${a} -> ${b}`);
    await shot(page, 'about-snow-1280');
    const toggle = page.locator('.season-snow-toggle');
    check('6: the button says "Pause snow"', (await toggle.getAttribute('aria-label')) === 'Pause snow');
    await toggle.click();
    await delay(200);
    const c = await frames(page);
    await delay(600);
    const d = await frames(page);
    check('6: pausing stops the frames', c === d, `${c} -> ${d}`);
    check('6: the button now says "Let it snow"', (await toggle.getAttribute('aria-label')) === 'Let it snow');
    await page.reload({ waitUntil: 'load' });
    await delay(2500);
    const after = await page.evaluate(() => ({ canvas: !!document.querySelector('canvas.season-snow'), label: document.querySelector('.season-snow-toggle')?.getAttribute('aria-label') }));
    check('6: after a reload the snow stays off and the button is still there', !after.canvas && after.label === 'Let it snow', JSON.stringify(after));
    await page.locator('.season-snow-toggle').click();
    await page.waitForSelector('canvas.season-snow', { timeout: 5000 });
    await delay(700);
    const e = await frames(page);
    check('6: "Let it snow" turns it back on', e > 0, String(e));
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await delay(200);
    const f = await frames(page);
    await delay(600);
    const g = await frames(page);
    check('6: a hidden tab stops the snow', f === g, `${f} -> ${g}`);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await delay(700);
    check('6: visible again restarts it', (await frames(page)) > g);
    await ctx.close();
  }

  // ---- 7, 13. /advent on Dec 7 in two zones and three viewports --------------------------------
  for (const [viewport, timezoneId] of [[VIEWPORTS[0], 'Pacific/Kiritimati'], [VIEWPORTS[1], 'America/Los_Angeles'], [VIEWPORTS[2], 'America/Los_Angeles']]) {
    const tag = `${viewport.width}px ${timezoneId}`;
    const { ctx, page, errors } = await context({ viewport, timezoneId, time: '2026-12-07T09:00:00Z' });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.advent-doors > li:nth-child(1) .adv-door')?.getAttribute('aria-label')?.startsWith('Day 1.'));
    const doors = await page.locator('ol.advent-doors > li').count();
    check(`${tag} 7: 25 doors in an <ol>`, doors === 25, String(doors));
    check(`${tag} 7: door 7 is "Day 7, today. Ready to open!"`, (await label(page, 7)) === 'Day 7, today. Ready to open!', await label(page, 7));
    check(`${tag} 7: door 12 is "Day 12. Opens in 5 days."`, (await label(page, 12)) === 'Day 12. Opens in 5 days.', await label(page, 12));
    const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.advent-doors')).gridTemplateColumns.split(' ').length);
    check(`${tag} 7: ${viewport.width < 600 ? 3 : 5} columns`, cols === (viewport.width < 600 ? 3 : 5), String(cols));
    const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    check(`${tag} 7: no horizontal scroll`, noScroll);
    await shot(page, `advent-dec07-${viewport.width}`, true);
    await shot(page, `advent-dec07-${viewport.width}-top`);
    // 13: names, ids, contrast.
    const a11y = await page.evaluate(() => {
      const controls = [...document.querySelectorAll('.advent-doors .adv-door')];
      const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
      return { named: controls.every((c) => (c.getAttribute('aria-label') || '').trim().length > 4), dupes: ids.filter((id, i) => ids.indexOf(id) !== i) };
    });
    check(`${tag} 13: every door control has a name`, a11y.named);
    check(`${tag} 13: no duplicate ids`, a11y.dupes.length === 0, a11y.dupes.join(','));
    await page.locator('.advent-doors > li').nth(11).locator('.adv-door').focus();
    await page.keyboard.press('Enter'); // an aria-disabled door still answers, with words
    const said = await page.locator('.advent-live').innerText();
    check(`${tag} 7: pressing a locked door fills the live region`, said === 'Day 12 opens in 5 days. No peeking!', said);
    // Tab order: the first door reached is door 1, then day order.
    await page.evaluate(() => { document.querySelector('.advent-hero h1').setAttribute('tabindex', '-1'); document.querySelector('.advent-hero h1').focus(); });
    const order = [];
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.evaluate(() => document.activeElement?.closest('.advent-doors > li') ? [...document.querySelectorAll('.advent-doors > li')].indexOf(document.activeElement.closest('li')) + 1 : 0));
    }
    check(`${tag} 7: Tab reaches door 1 first and keeps day order`, order.join(',') === Array.from({ length: 25 }, (_, i) => i + 1).join(','), order.join(','));
    if (viewport.width === 375) {
      await page.locator('.advent-doors > li').nth(0).locator('.adv-door').focus();
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle + ' ' + getComputedStyle(document.activeElement).outlineWidth);
      check(`${tag} 13: a visible focus ring`, ring.startsWith('solid 3px'), ring);
      await shot(page, 'advent-focus-375');
    }
    // Enter on door 7: the unwrap plays, then /advent/7.
    const door7 = page.locator('.advent-doors > li').nth(6).locator('.adv-door');
    await door7.focus();
    const started = Date.now();
    await page.keyboard.press('Enter');
    await delay(250);
    if (viewport.width === 375) await shot(page, 'advent-unwrapping-375');
    await page.waitForURL(/\/advent\/7$/, { timeout: 3000 });
    check(`${tag} 7: Enter on door 7 opens /advent/7 after the animation`, Date.now() - started >= 600, `${Date.now() - started} ms`);
    await page.goBack();
    await page.waitForSelector('.advent-doors > li:nth-child(7) a.adv-door img.adv-thumb', { timeout: 5000 }).catch(() => null);
    const open7 = await page.evaluate(() => {
      const a = document.querySelector('.advent-doors > li:nth-child(7) a.adv-door');
      return a ? { label: a.getAttribute('aria-label'), thumb: a.querySelector('img.adv-thumb')?.getAttribute('src') || '' } : null;
    });
    check(`${tag} 7: back on /advent, door 7 is a link with its thumbnail`, open7 && open7.thumb.includes('/api/advent/days/7/thumb.webp') && open7.label.startsWith('Day 7: '), JSON.stringify(open7));
    check(`${tag} 7: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- 8, 9. The day page and printing ---------------------------------------------------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[2], timezoneId: 'America/Los_Angeles', time: '2026-12-07T09:00:00Z' });
    await page.goto(`${BASE}/advent/7`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-picture img');
    const day = await page.evaluate(() => ({
      title: document.querySelector('.advent-day-panel h1')?.textContent,
      idea: document.querySelector('.advent-day-idea')?.textContent,
      chip: document.querySelector('.advent-chip')?.textContent,
      img: (() => { const i = document.querySelector('.advent-picture img'); return { w: i.getAttribute('width'), h: i.getAttribute('height'), alt: i.alt }; })(),
      download: (() => { const a = [...document.querySelectorAll('.advent-secondary a')].find((x) => x.textContent.includes('Download')); return a ? { href: a.getAttribute('href'), name: a.getAttribute('download') } : null; })(),
      aiLine: [...document.querySelectorAll('main p')].some((p) => /AI image tool/.test(p.textContent)) || /AI image tool/.test(document.body.innerText),
      docTitle: document.title,
    }));
    check('8: title, idea and style chip', day.title === 'Fox in the Snow' && day.idea.startsWith('Try warm oranges') && day.chip === 'Geometric animals', JSON.stringify(day));
    check('8: the picture has width/height and a describing alt', day.img.w === '1536' && day.img.h === '1024' && day.img.alt === 'Coloring page: Fox in the Snow', JSON.stringify(day.img));
    check('8: Download PNG link', day.download && /\/api\/advent\/days\/7\/page\.png\?v=\d+&download=1$/.test(day.download.href) && day.download.name === 'drawesome-advent-2026-day-07.png', JSON.stringify(day.download));
    check('8: no AI-tool line on the day page (owner, 2026-11-29)', day.aiLine === false, String(day.aiLine));
    check('8: the tab title names the day', day.docTitle === 'Day 7: Fox in the Snow | Drawesome Advent Calendar', day.docTitle);
    await page.getByRole('button', { name: /Color it/ }).click();
    const choices = await page.locator('#advent-color-panel .advent-choice').allInnerTexts();
    check('8: Color it opens three choices', choices.length === 3 && /On my own/.test(choices[0]) && /With friends/.test(choices[1]) && /In a public room/.test(choices[2]), choices.join(' | '));
    check('8: Color it reports aria-expanded', (await page.getByRole('button', { name: /Color it/ }).getAttribute('aria-expanded')) === 'true');
    await shot(page, 'day07-1280', true);
    // 9. Print.
    await page.evaluate(() => { window.__prints = 0; window.print = () => { window.__prints += 1; window.__printSrc = document.querySelector('.advent-print-sheet img')?.getAttribute('src'); window.__decoded = document.querySelector('.advent-print-sheet img')?.complete; }; });
    await page.getByRole('button', { name: /Print/ }).click();
    await page.waitForFunction(() => window.__prints > 0, null, { timeout: 7000 }).catch(() => null);
    const printed = await page.evaluate(() => ({ count: window.__prints, src: window.__printSrc, decoded: window.__decoded }));
    check('9: Print calls window.print once, with the page image decoded', printed.count === 1 && /page\.png/.test(printed.src) && printed.decoded === true, JSON.stringify(printed));
    const scope = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('advent-print-ready'), style: !!document.getElementById('advent-print-page'), sheetParent: document.querySelector('.advent-print-sheet')?.parentElement === document.body }));
    check('9: the print sheet is under <body> and the print class + @page are on', scope.cls && scope.style && scope.sheetParent, JSON.stringify(scope));
    await page.emulateMedia({ media: 'print' });
    const printView = await page.evaluate(() => {
      const visible = [...document.body.children].filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.className || el.tagName);
      const img = document.querySelector('.advent-print-sheet img').getBoundingClientRect();
      return { visible, w: img.width, h: img.height };
    });
    check('9: in print only .advent-print-sheet is visible', printView.visible.length === 1 && String(printView.visible[0]).includes('advent-print-sheet'), JSON.stringify(printView.visible));
    check('9: the printed picture fits 255 x 170 mm', printView.w <= 964 && printView.h <= 643, JSON.stringify(printView));
    await shot(page, 'day07-print-1280');
    for (const format of ['A4', 'Letter']) {
      const pdf = await page.pdf({ format, landscape: true, printBackground: true });
      writeFileSync(join(OUT, `day07-${format}.pdf`), pdf);
      const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length;
      check(`9: ${format} landscape prints exactly one page`, pages === 1, `${pages} pages`);
    }
    await page.emulateMedia({ media: 'screen' });
    // Scope: after leaving the day page (SPA), printing /about is as before.
    await page.locator('.advent-back').click();
    await page.waitForURL(/\/advent$/);
    await page.evaluate(() => { window.history.pushState({}, '', '/about'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await page.waitForSelector('.field-guide main h1');
    await page.emulateMedia({ media: 'print' });
    const about = await page.evaluate(() => ({
      cls: document.documentElement.classList.contains('advent-print-ready'),
      style: !!document.getElementById('advent-print-page'),
      main: getComputedStyle(document.querySelector('.field-guide main')).display !== 'none' && document.querySelector('.field-guide main h1').getBoundingClientRect().height > 0,
    }));
    check('9: after leaving, no print class, no @page rule, and /about prints its content', !about.cls && !about.style && about.main, JSON.stringify(about));
    await page.emulateMedia({ media: 'screen' });
    check('8/9: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- 10, 11. Color it: on my own, with friends, in a public room ------------------------------
  {
    const { ctx, page, requests } = await context({ viewport: VIEWPORTS[0], timezoneId: 'America/Los_Angeles', time: '2026-12-07T09:00:00Z' });
    const sheet = (n) => page.waitForResponse((r) => r.url().includes(`/api/advent/days/${n}/sheet.png`), { timeout: 15000 }).catch(() => null);
    await page.goto(`${BASE}/advent/7`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /Color it/ }).click();
    let waitSheet = sheet(7);
    await page.locator('#advent-color-panel .advent-choice', { hasText: 'On my own' }).click();
    await page.waitForURL(/\/draw\?advent=7$/);
    let res = await waitSheet;
    check('10: On my own opens /draw?advent=7 and loads the day 7 outline (200)', res?.status() === 200, String(res?.status()));
    await delay(2500);
    check('10: no snow on the studio', await page.evaluate(() => !document.querySelector('.season-snow, .season-snow-toggle')));
    await shot(page, 'studio-advent7-375');
    // With friends (no accounts on this server).
    await page.goto(`${BASE}/advent/7`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /Color it/ }).click();
    waitSheet = sheet(7);
    await page.locator('#advent-color-panel .advent-choice', { hasText: 'With friends' }).click();
    await page.waitForURL(/\/join\/[A-Z0-9]+\?color=1$/);
    res = await waitSheet;
    check('11: With friends lands in a private room whose sheet becomes advent:7', res?.status() === 200, page.url());
    await delay(1500);
    await shot(page, 'room-friends-advent7-375');
    // In a public room (no accounts: an ownerless public room).
    await page.goto(`${BASE}/advent/7`, { waitUntil: 'load' });
    await page.getByRole('button', { name: /Color it/ }).click();
    waitSheet = sheet(7);
    const created = page.waitForResponse((r) => r.url().endsWith('/api/rooms') && r.request().method() === 'POST');
    await page.locator('#advent-color-panel .advent-choice', { hasText: 'In a public room' }).click();
    const roomRes = await created;
    await page.waitForURL(/\/join\/[A-Z0-9]+\?color=1$/);
    res = await waitSheet;
    check('11: In a public room: POST /api/rooms 200 and the room\'s sheet becomes advent:7', roomRes.status() === 200 && res?.status() === 200, `${roomRes.status()} ${res?.status()}`);
    await delay(1500);
    await shot(page, 'room-public-advent7-375');
    check('10/11: no request for an unreleased day', !requests.some((r) => /\/api\/advent\/days\/(8|9|1\d|2\d)\//.test(r.url)));
    await ctx.close();
  }

  // ---- S2. Print a library sheet: /print/sheet/<id> ---------------------------------------------
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[0], time: '2026-12-07T09:00:00Z' });
    await ctx.addInitScript(() => { window.__prints = 0; window.print = () => { window.__prints += 1; }; });
    await page.goto(`${BASE}/print/sheet/snowy-cabin-coloring-page`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__prints > 0, null, { timeout: 7000 }).catch(() => null);
    check('S2: the print page prints a library sheet once it has loaded', (await page.evaluate(() => window.__prints)) === 1);
    check('S2: no snow and no page-ink tray on the print page', await page.evaluate(() => !document.querySelector('.season-snow, .season-snow-toggle, .page-ink-tray')));
    await shot(page, 'print-sheet-375');
    const pdf = await page.pdf({ format: 'A4', landscape: true });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) || []).length;
    check('S2: a library sheet prints on exactly one A4 page', pages === 1, `${pages} pages`);
    writeFileSync(join(OUT, 'print-sheet-A4.pdf'), pdf);
    await page.goto(`${BASE}/print/sheet/advent%3A20`, { waitUntil: 'load' });
    await page.waitForSelector('[role=alert]', { timeout: 5000 }).catch(() => null);
    check('S2: an unreleased advent page cannot be printed', await page.evaluate(() => /couldn’t be found/.test(document.body.innerText) && window.__prints === 0));
    check('S2: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- 12. No peeking ---------------------------------------------------------------------------
  {
    setClock('2026-12-03T17:00:00Z');
    const { ctx, page, requests } = await context({ viewport: VIEWPORTS[0], time: '2026-12-03T17:00:00Z' });
    await page.goto(`${BASE}/advent/20`, { waitUntil: 'load' });
    await page.waitForSelector('.advent-day.is-locked h1');
    await delay(800);
    const text = await page.locator('.advent-day-lead').innerText();
    check('12: /advent/20 on Dec 3 says it opens in 17 days', text === 'Day 20 opens in 17 days. No peeking!', text);
    check('12: no request for any day-20 image', !requests.some((r) => r.url.includes('/api/advent/days/20/')));
    const body = await page.evaluate(() => document.body.innerText);
    check('12: no day-20 words on the page', !body.includes('Chickadees'));
    await shot(page, 'peek-day20-375');
    await ctx.close();
    setClock('2026-12-07T09:00:00Z');
  }

  // ---- 13. Banner: one link, a meaningful name, contrast ----------------------------------------
  {
    const { ctx, page } = await context({ viewport: VIEWPORTS[0], time: '2026-12-03T17:00:00Z' });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    const b = await page.evaluate(() => {
      const el = document.querySelector('.season-banner');
      const lum = (rgb) => {
        const [r, g, bl] = rgb.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
      };
      const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const bg = getComputedStyle(el).backgroundColor;
      const parts = ['.season-banner-line', '.season-banner-sub', '.season-banner-kicker'].map((s) => ratio(getComputedStyle(el.querySelector(s)).color, bg));
      const cta = el.querySelector('.season-banner-cta');
      parts.push(ratio(getComputedStyle(cta).color, getComputedStyle(cta).backgroundColor));
      return { tag: el.tagName, inner: el.querySelectorAll('a, button, input').length, name: el.textContent.replace(/\s+/g, ' ').trim(), ratios: parts.map((r) => Math.round(r * 100) / 100) };
    });
    check('13: the banner is one link with no controls inside', b.tag === 'A' && b.inner === 0, JSON.stringify(b));
    check('13: the banner link has a meaningful name', /Advent calendar/.test(b.name) && /until Christmas/.test(b.name) && /Open today/.test(b.name), b.name);
    check('13: banner text contrast >= 4.5:1', b.ratios.every((r) => r >= 4.5), JSON.stringify(b.ratios));
    const { TAG_FILL, TAG_INK } = await import('../src/data/adventWraps.js');
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const L = (h) => { const [r, g, bl] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
    const tagRatio = (L(TAG_FILL) + 0.05) / (L(TAG_INK) + 0.05);
    check(`13: door tag number contrast ${tagRatio.toFixed(1)}:1 >= 4.5:1`, tagRatio >= 4.5);
    await ctx.close();
  }

  // ---- 15. Focus round 1 (advent-focus-defects F1-F4, V1S-1, V1S-2) ------------------------------
  // F1 / V1S-1: a homepage left open across local midnight on December 31 loses the banner,
  // the snow, its button and the "Advent calendar" link, and gains "Holidays 2026", with no reload.
  {
    const { ctx, page, errors } = await context({ viewport: VIEWPORTS[0], time: '2026-12-31T04:59:20Z', running: true }); // Dec 30 23:59:20 New York
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await ctx.clock.runFor(5000);
    await page.waitForSelector('.season-snow-toggle', { timeout: 10000 }).catch(() => null);
    const state = () => page.evaluate(() => ({
      banner: !!document.querySelector('.season-banner'),
      snow: !!document.querySelector('canvas.season-snow'),
      button: !!document.querySelector('.season-snow-toggle'),
      navLink: [...document.querySelectorAll('nav a[href="/advent"]')].map((a) => a.textContent.trim()),
      attr: document.documentElement.hasAttribute('data-snow-button'),
    }));
    const before = await state();
    check('15 F1: Dec 30 23:59 New York: banner, snow, its button and the "Advent calendar" link are there', before.banner && before.snow && before.button && before.navLink.join() === 'Advent calendar' && before.attr, JSON.stringify(before));
    await ctx.clock.runFor(90_000);
    await delay(500);
    const after = await state();
    check('15 F1: the same tab after midnight Dec 31: no banner, no snow, no button; the only /advent nav link is "Holidays 2026"', !after.banner && !after.snow && !after.button && after.navLink.join() === 'Holidays 2026' && !after.attr, JSON.stringify(after));
    await page.locator('.site-nav-toggle').click();
    await page.getByRole('link', { name: 'Holidays 2026' }).waitFor({ timeout: 3000 }).catch(() => null);
    check('15 F1: the open menu shows "Holidays 2026" without a reload', await page.getByRole('link', { name: 'Holidays 2026' }).isVisible());
    await ctx.clock.runFor(1000);
    await delay(600); // let the sheet finish sliding in before the screenshot
    await shot(page, 'focus-home-open-across-dec31-375');
    check('15 F1: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // F2: /advent/1 open in UTC+14 across the release instant recovers by itself (D2 refetch),
  // and a reload right after midnight does not stay on the browser's cached "not yet" copy.
  {
    const title1 = (await adminApi('/api/admin/advent')).body?.days?.[0]?.title || 'Snowman Says Hello';
    setClock('2026-11-30T09:59:50Z');
    let { ctx, page, errors } = await context({ viewport: VIEWPORTS[0], timezoneId: 'Pacific/Kiritimati', time: '2026-11-30T09:59:50Z', running: true });
    await page.goto(`${BASE}/advent/1`, { waitUntil: 'networkidle' });
    const t0 = await page.locator('.advent-day-lead').innerText();
    setClock('2026-11-30T10:00:20Z');
    await ctx.clock.runFor(30_000);
    await delay(300);
    const t1 = await page.locator('.advent-day-lead').innerText().catch(() => '');
    await ctx.clock.runFor(65_000);
    await page.waitForSelector('.advent-day.is-ready h1', { timeout: 5000 }).catch(() => null);
    const h = await page.locator('.advent-day h1').innerText();
    check('15 F2: /advent/1 open across midnight in UTC+14 shows the page without a reload', t0 === 'Day 1 opens tomorrow. No peeking!' && t1 === 'Opening soon.' && h === title1, JSON.stringify({ t0, t1, h }));
    await ctx.close();
    setClock('2026-11-30T09:59:50Z');
    ({ ctx, page, errors } = await context({ viewport: VIEWPORTS[0], timezoneId: 'Pacific/Kiritimati', time: '2026-11-30T09:59:50Z', running: true }));
    const fresh = [];
    page.on('request', (r) => { if (r.url().endsWith('/api/advent')) fresh.push(r.headers()['cache-control'] || ''); });
    await page.goto(`${BASE}/advent/1`, { waitUntil: 'networkidle' }); // the "not yet" JSON is now in this browser's 60 s cache
    setClock('2026-11-30T10:00:20Z');
    await ctx.clock.runFor(30_000);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.advent-day.is-ready h1', { timeout: 5000 }).catch(() => null);
    const h2 = await page.locator('.advent-day h1').innerText();
    check('15 F2: a reload 30 s after midnight shows the page at once (no stale cached copy)', h2 === title1, JSON.stringify({ h2, requests: fresh }));
    check('15 F2: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
    setClock('2026-12-07T09:00:00Z');
  }

  // F3: the countdown wraps only between whole units at 375 px (never "0 / min").
  {
    for (const [time, name] of [['2026-12-03T17:00:00Z', 'dec03'], ['2026-12-13T17:00:00Z', 'dec13'], ['2026-12-02T05:01:00Z', 'dec02']]) {
      const { ctx, page } = await context({ viewport: VIEWPORTS[0], time });
      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      await page.locator('.season-banner').waitFor();
      const bad = await page.evaluate(splitUnits, '.season-banner-count [aria-hidden="true"]');
      const words = await page.locator('.season-banner-count [aria-hidden="true"]').innerText();
      check(`15 F3: 375 px ${name}: the banner countdown "${words}" wraps only between whole units`, bad.length === 0, bad.join(', '));
      await page.locator('.season-banner').screenshot({ path: join(OUT, `focus-banner-${name}-375.png`) });
      await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
      await page.locator('.advent-count time').waitFor();
      const badHero = await page.evaluate(splitUnits, '.advent-count time [aria-hidden="true"]');
      check(`15 F3: 375 px ${name}: the /advent countdown wraps only between whole units`, badHero.length === 0, badHero.join(', '));
      await ctx.close();
    }
  }

  // F4: on the 3-column phone grid door 25 is the big one: about two columns wide, centered.
  for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
    const { ctx, page } = await context({ viewport, timezoneId: 'America/Los_Angeles', time: '2026-12-07T09:00:00Z' });
    await page.goto(`${BASE}/advent`, { waitUntil: 'load' });
    await page.locator('.advent-doors > li:nth-child(25) .adv-door').waitFor();
    const g = await page.evaluate(() => {
      const box = (n) => document.querySelector(`.advent-doors > li:nth-child(${n}) .adv-door`).getBoundingClientRect();
      const grid = document.querySelector('.advent-doors').getBoundingClientRect();
      const [d24, d25] = [box(24), box(25)];
      return { ratio: d25.width / d24.width, off: Math.abs((d25.left + d25.right) / 2 - (grid.left + grid.right) / 2), below: d25.top >= d24.bottom - 1, scroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
    });
    if (viewport.width < 600) {
      check('15 F4: 375 px: door 25 is about two doors wide and centered in its row', g.ratio >= 1.8 && g.off <= 2 && g.below && g.scroll, JSON.stringify(g));
      await page.locator('.advent-doors > li:nth-child(25)').scrollIntoViewIfNeeded();
      await shot(page, 'focus-advent-door25-375');
    } else {
      check(`15 F4: ${viewport.width} px: door 25 keeps its place on the 5-column grid`, Math.abs(g.ratio - 1) < 0.02, JSON.stringify(g));
    }
    await ctx.close();
  }

  // V1S-2: at the end of a snowy page the snow button covers no text (the footer makes room).
  for (const path of ['/contact', '/advent', '/advent/20', '/']) {
    const { ctx, page } = await context({ viewport: VIEWPORTS[0], timezoneId: 'America/Los_Angeles', time: '2026-12-07T09:00:00Z' });
    await page.goto(`${BASE}${path}`, { waitUntil: 'load' });
    await page.waitForSelector('.season-snow-toggle', { timeout: 6000 }).catch(() => null);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await delay(400);
    const hit = await page.evaluate(() => {
      const button = document.querySelector('.season-snow-toggle');
      if (!button) return ['no button'];
      const b = button.getBoundingClientRect();
      const covered = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.data.trim() || n.parentElement.closest('.season-snow-toggle, .page-ink-tray, .season-visually-hidden, [aria-hidden="true"]')) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) {
          if (r.width && r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom) { covered.push(n.data.trim().slice(0, 40)); break; }
        }
      }
      return covered;
    });
    check(`15 V1S-2: 375 px ${path} scrolled to the end: the snow button covers no text`, hit.length === 0, hit.join(' | '));
    if (path === '/contact') await shot(page, 'focus-contact-end-375');
    await ctx.close();
  }

  // ---- 16. Focus round 2: the poster stays the hero on phones (poster-verify item 4) -------------
  // With the season on, the poster's stage and primary button are exactly where they are on Jan 2
  // (at 390 x 844 the button ends above the fold); the banner is a sticker in the masthead's corner
  // beside the kicker, on top, inside the first screen, every visible word inside it, countdown
  // units never split, and the link's name still carries all the words. Also on a phone on its side.
  for (const viewport of [{ width: 390, height: 844 }, { width: 375, height: 667 }, { width: 320, height: 640 }, { width: 667, height: 375 }]) {
    const jan = await context({ viewport, time: '2027-01-02T17:00:00Z' });
    await jan.page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(1500);
    const base = await jan.page.evaluate(placement);
    await jan.ctx.close();
    // The season ends Dec 30: on Dec 31 the sticker is gone and the poster is where it is on Jan 2.
    const dec31 = await context({ viewport, time: '2026-12-31T15:00:00Z' });
    await dec31.page.goto(`${BASE}/`, { waitUntil: 'load' });
    await delay(1500);
    const after = await dec31.page.evaluate(placement);
    check(`16 fold: ${viewport.width} x ${viewport.height} dec31: no sticker, the poster's stage and button as on Jan 2`,
      !after.first && !after.onTop && after.stageTop === base.stageTop && after.buttonBottom === base.buttonBottom, JSON.stringify({ after, base }));
    await dec31.ctx.close();
    for (const [time, day, words] of [
      ['2026-11-29T15:00:00Z', 'nov29', ['Advent calendar', 'The first door opens December 1', '25 days, 14 hours and 0 minutes until Christmas', 'See the calendar']],
      ['2026-12-03T17:00:00Z', 'dec03', ['Advent calendar', '21 days, 12 hours and 0 minutes until Christmas', 'A new coloring page behind a wrapped door every day.', 'Open today’s door']],
      ['2026-12-25T15:00:00Z', 'dec25', ['Advent calendar', 'Merry Christmas!', 'Door 25 is open: the big one.', 'Open door 25']],
      ['2026-12-28T15:00:00Z', 'dec28', ['Advent calendar', 'All 25 advent pages are open', 'Color them any time.', 'See the calendar']],
    ]) {
      const tag = `${viewport.width} x ${viewport.height} ${day}`;
      const { ctx, page, errors } = await context({ viewport, time });
      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      await page.locator('.season-banner').waitFor();
      await delay(1500);
      const at = await page.evaluate(placement);
      check(`16 fold: ${tag}: the poster's stage and button stay where they are on Jan 2 (button ends at ${at.buttonBottom})`,
        at.stageTop === base.stageTop && at.buttonBottom === base.buttonBottom && (viewport.width !== 390 || at.buttonBottom <= 844), JSON.stringify({ at, base }));
      check(`16 fold: ${tag}: the banner is a sticker beside the kicker, on top, in the first screen, no word outside it`,
        at.first && at.inCorner && at.onTop && at.clipped.length === 0 && at.banner[3] <= viewport.height, JSON.stringify(at));
      const named = await page.getByRole('link', { name: new RegExp(words.map((w) => w.replace(/[.!]/g, '\\$&')).join('.*')) }).count();
      check(`16 fold: ${tag}: the link's name still has every word`, named === 1, words.join(' | '));
      if (day !== 'dec25' && day !== 'dec28') {
        const bad = await page.evaluate(splitUnits, '.season-banner-count [aria-hidden="true"]');
        check(`16 fold: ${tag}: the countdown wraps only between whole units`, bad.length === 0, bad.join(', '));
      }
      check(`16 fold: ${tag}: no page errors`, errors.length === 0, errors.join(' | '));
      if (day === 'dec03' || viewport.width === 390) await shot(page, `fold-${day}-${viewport.width}x${viewport.height}`);
      await ctx.close();
    }
  }

  // ---- 17. Focus round 3: the poster's start-up is left alone (poster-verify item 20) -------------
  // FV1-1: between the poster's font being ready and its first cursor move, poster-verify allows at
  // most one task over 50 ms (1280 px, 4x CPU throttle). The advent added two: the snow chunk and its
  // start landed there on an idle gap, and the gift's animationstart (handled by React's root
  // listener) landed in the poster's first frame. Now the snow is fetched only after the poster's
  // first move and at least 1.4 s after its first round was planned, and no animation inside the
  // banner starts before that move. FV1-2: at 320 and 340 px every word and the pill stay inside
  // the sticker's border (measured unrotated).
  for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 667 }]) {
    const tag = `${viewport.width}px`;
    const { ctx, page, errors } = await context({ viewport, time: '2026-12-03T17:00:00Z' });
    await ctx.addInitScript(() => {
      const log = { released: 0, moved: 0, snow: 0, chunk: 0, starts: [] };
      window.__startup = log;
      // An observer, not getEntries(): the homepage can fill the 250-entry resource buffer first.
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (/SeasonSnow-[^/]+\.js/.test(e.name) && !log.chunk) log.chunk = e.startTime;
      }).observe({ type: 'resource', buffered: true });
      const tags = () => [...document.querySelectorAll('.jam-tag')].map((n) => n.style.transform).join('|');
      let placed = null;
      new MutationObserver((records) => {
        const t = performance.now();
        for (const r of records) {
          const node = r.target;
          if (r.type === 'childList') {
            for (const added of r.addedNodes) if (added.nodeType === 1 && added.matches('canvas.season-snow') && !log.snow) log.snow = t;
          } else if (node.classList.contains('jam-poster-stage') && r.attributeName === 'data-waiting' && !node.hasAttribute('data-waiting') && !log.released) {
            log.released = t;
            placed = tags();
          } else if (node.classList.contains('jam-tag') && placed !== null && !log.moved && tags() !== placed) log.moved = t;
        }
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-waiting', 'style'] });
      document.addEventListener('animationstart', (e) => { if (e.target.closest?.('.season-banner')) log.starts.push(performance.now()); }, true);
    });
    await page.goto(`${BASE}/`, { waitUntil: 'load' });
    await page.waitForSelector('canvas.season-snow', { timeout: 10000 }).catch(() => null);
    await page.waitForFunction(() => window.__startup.moved > 0, null, { timeout: 10000 }).catch(() => null);
    await page.waitForFunction(() => window.__startup.chunk > 0, null, { timeout: 5000 }).catch(() => null);
    const seen = await page.evaluate(() => ({ ...window.__startup, gift: !!document.querySelector('.season-banner-gift') }));
    const round = (v) => Math.round(v);
    const detail = JSON.stringify({ released: round(seen.released), moved: round(seen.moved), chunk: round(seen.chunk), snow: round(seen.snow), starts: seen.starts.map(round) });
    check(`17 FV1-1: ${tag} Dec 3: the poster planned its round and moved, then the snow came`, seen.released > 0 && seen.moved > 0 && seen.snow > 0, detail);
    check(`17 FV1-1: ${tag}: the snow chunk is fetched after the poster's first move and >= 1.4 s after its round was planned`,
      seen.chunk > 0 && seen.chunk >= seen.moved && seen.chunk >= seen.released + 1400, detail);
    check(`17 FV1-1: ${tag}: no animation in the banner starts before the poster's first move`,
      seen.gift && seen.moved > 0 && seen.starts.every((t) => t > seen.moved), detail);
    check(`17 FV1-1: ${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  for (const viewport of [{ width: 320, height: 568 }, { width: 320, height: 640 }, { width: 340, height: 640 }]) {
    for (const [time, day] of [['2026-11-29T15:00:00Z', 'nov29'], ['2026-12-03T17:00:00Z', 'dec03'], ['2026-12-25T15:00:00Z', 'dec25'], ['2026-12-28T15:00:00Z', 'dec28']]) {
      const tag = `${viewport.width} x ${viewport.height} ${day}`;
      const { ctx, page } = await context({ viewport, time });
      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      await page.locator('.jam-poster-stage').waitFor();
      await delay(300);
      const out = await page.evaluate(() => {
        const b = document.querySelector('.season-banner');
        b.style.rotate = '0deg';
        const bb = b.getBoundingClientRect();
        const cs = getComputedStyle(b);
        const inner = { left: bb.left + parseFloat(cs.borderLeftWidth), right: bb.right - parseFloat(cs.borderRightWidth) };
        const outside = [];
        const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.data.trim() || n.parentElement.closest('.season-visually-hidden') || getComputedStyle(n.parentElement).clipPath === 'inset(50%)') continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.width && (r.left < inner.left - 0.5 || r.right > inner.right + 0.5)) outside.push(`${n.data.trim()} ${r.left.toFixed(1)}-${r.right.toFixed(1)}`);
        }
        const cta = b.querySelector('.season-banner-cta').getBoundingClientRect();
        if (cta.left < inner.left - 0.5 || cta.right > inner.right + 0.5) outside.push(`pill ${cta.left.toFixed(1)}-${cta.right.toFixed(1)}`);
        b.style.rotate = '';
        return { outside, inner: [inner.left, inner.right].map((v) => +v.toFixed(1)) };
      });
      check(`17 FV1-2: ${tag}: every word and the pill stay inside the sticker's border`, out.outside.length === 0, `${out.outside.join(' | ')} (inside ${out.inner.join('-')})`);
      await ctx.close();
    }
  }

  // ---- 18. After the season: the Explore menu and the /advent archive on Dec 31 -------------------
  // The season runs through Dec 30. On Dec 31 Explore carries "Holidays 2026" (not "Advent
  // calendar") in the desktop dropdown and the phone/tablet sheet; on Dec 15 it is the other way
  // round. The link opens /advent as the archive: every door open, a page to color and print,
  // no snow.
  {
    setClock('2026-12-31T05:00:00Z');
    await fetch(`${BASE}/api/advent`); // placeholders for the days released since
    const menu = async (page, viewport) => {
      if (viewport.width >= 900) await page.locator('[data-group="explore"] .sn-group-btn').click();
      else await page.locator('.site-nav-toggle').click();
      await delay(400);
      return page.locator('[data-group="explore"] .sn-pop a').evaluateAll((as) => as.filter((a) => a.getClientRects().length > 0).map((a) => a.textContent.trim()));
    };
    for (const [time, name, want, not] of [['2026-12-31T17:00:00Z', 'dec31', 'Holidays 2026', 'Advent calendar'], ['2026-12-15T17:00:00Z', 'dec15', 'Advent calendar', 'Holidays 2026']]) {
      for (const viewport of [VIEWPORTS[0], VIEWPORTS[2]]) {
        const { ctx, page, errors } = await context({ viewport, time });
        await page.goto(`${BASE}/`, { waitUntil: 'load' });
        const links = await menu(page, viewport);
        check(`18: ${viewport.width}px ${name}: Explore shows "${want}" and not "${not}"`, links.includes(want) && !links.includes(not), JSON.stringify(links));
        // (The October event's link that "Holidays 2026" used to follow was retired on 2026-11-29.)
        if (want === 'Holidays 2026') check(`18: ${viewport.width}px ${name}: "Holidays 2026" sits right after The Wall`, links.indexOf('Holidays 2026') === links.indexOf('The Wall') + 1 && !links.some((l) => /inktober/i.test(l)), JSON.stringify(links));
        else check(`18: ${viewport.width}px ${name}: "Advent calendar" is first under Explore`, links[0] === 'Advent calendar', JSON.stringify(links));
        await shot(page, `explore-${name}-${viewport.width}`);
        check(`18: ${viewport.width}px ${name}: no page errors`, errors.length === 0, errors.join(' | '));
        await ctx.close();
      }
    }
    for (const [timezoneId, time] of [['Pacific/Kiritimati', '2026-12-30T10:00:30Z'], ['Pacific/Pago_Pago', '2026-12-31T11:00:30Z'], ['America/New_York', '2026-12-31T17:00:00Z']]) {
      const wide = timezoneId === 'America/New_York';
      const viewport = wide ? VIEWPORTS[2] : VIEWPORTS[0];
      const { ctx, page, errors, requests } = await context({ viewport, timezoneId, time });
      await page.goto(`${BASE}/`, { waitUntil: 'load' });
      await menu(page, viewport);
      await page.getByRole('link', { name: 'Holidays 2026' }).click();
      await page.waitForURL(/\/advent$/);
      await page.locator('.advent-doors > li:nth-child(25) a.adv-door').waitFor({ timeout: 5000 }).catch(() => null);
      await delay(3000);
      const arch = await page.evaluate(() => ({
        h1: document.querySelector('.advent-hero h1')?.textContent,
        kicker: document.querySelector('.advent-kicker')?.textContent,
        links: document.querySelectorAll('.advent-doors > li a.adv-door').length,
        buttons: document.querySelectorAll('.advent-doors > li button.adv-door').length,
        count: !!document.querySelector('.advent-count'),
        snow: !!document.querySelector('.season-snow, .season-snow-toggle'),
        nav: [...document.querySelectorAll('nav a[href="/advent"]')].map((a) => a.textContent.trim()),
      }));
      const tag = `18: ${timezoneId} Dec 31 00:00+`;
      check(`${tag}: "Holidays 2026" opens the /advent archive with all 25 doors open, no countdown, no snow`,
        arch.h1 === 'Advent Calendar 2026' && arch.links === 25 && arch.buttons === 0 && !arch.count && !arch.snow && arch.nav.join() === 'Holidays 2026', JSON.stringify(arch));
      check(`${tag}: no snow chunk was fetched`, !requests.some((r) => /SeasonSnow/.test(r.url)));
      if (wide) {
        await shot(page, 'advent-dec31-1280', true);
        await page.locator('.advent-doors > li:nth-child(25) a.adv-door').click();
        await page.waitForURL(/\/advent\/25$/);
        await page.waitForSelector('.advent-picture img', { timeout: 5000 }).catch(() => null);
        await page.evaluate(() => { window.__prints = 0; window.print = () => { window.__prints += 1; }; });
        await page.getByRole('button', { name: /Print/ }).click();
        await page.waitForFunction(() => window.__prints > 0, null, { timeout: 7000 }).catch(() => null);
        const printed = await page.evaluate(() => window.__prints);
        await page.getByRole('button', { name: /Color it/ }).click();
        const choices = await page.locator('#advent-color-panel .advent-choice').count();
        const own = await page.locator('#advent-color-panel .advent-choice').first().getAttribute('href').catch(() => null);
        check(`${tag}: day 25 in the archive shows its picture, prints and offers Color it`, printed === 1 && choices === 3, JSON.stringify({ printed, choices, own }));
        await shot(page, 'advent-dec31-day25-1280', true);
      } else {
        await shot(page, `advent-dec31-${timezoneId.split('/')[1].toLowerCase()}-375`);
      }
      check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
    setClock('2026-12-07T09:00:00Z');
  }

  // ---- 14. Performance ---------------------------------------------------------------------------
  {
    const entry = (dir) => {
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
      return files.reduce((sum, f) => sum + gzipSync(readFileSync(join(dir, f))).length, 0);
    };
    const now = entry(join(ROOT, 'dist'));
    if (BASELINE && existsSync(join(BASELINE, 'index.html'))) {
      const before = entry(BASELINE);
      check(`14: homepage entry JS + CSS grew by ${((now - before) / 1024).toFixed(2)} KB gzip (<= 5 KB)`, now - before <= 5 * 1024);
    } else {
      info(`14: homepage entry JS + CSS is ${(now / 1024).toFixed(1)} KB gzip (no --baseline-dist given)`);
    }
    const snowFile = readdirSync(join(ROOT, 'dist', 'assets')).find((f) => /^SeasonSnow-.*\.js$/.test(f));
    const snowSize = gzipSync(readFileSync(join(ROOT, 'dist', 'assets', snowFile))).length;
    check(`14: the snow chunk is ${(snowSize / 1024).toFixed(2)} KB gzip (<= 4 KB)`, snowSize <= 4096);
    // Long tasks on a quiet snowy page (/about) for 10 s once the snow is running.
    const { ctx, page } = await context({ viewport: VIEWPORTS[2], time: '2026-12-07T09:00:00Z', timezoneId: 'America/Los_Angeles' });
    await page.goto(`${BASE}/about`, { waitUntil: 'load' });
    await page.waitForSelector('canvas.season-snow', { timeout: 5000 });
    const since = await page.evaluate(() => performance.now());
    await delay(10_000);
    const tasks = await page.evaluate((t) => window.__longTasks.filter((x) => x.start > t && x.duration >= 50), since);
    const fps = await frames(page);
    check('14: no long task >= 50 ms in 10 s of snow on /about', tasks.length === 0, JSON.stringify(tasks));
    info(`14: ${fps} snow frames drawn in about 10.5 s (30 fps cap)`);
    await ctx.close();
  }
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
assert.ok(true);
