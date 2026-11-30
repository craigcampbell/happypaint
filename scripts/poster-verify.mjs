// Browser checklist for the homepage poster: the built dist/ served by a real,
// isolated server (anonymous: no accounts, no cloud config), driven by
// Playwright with a faked clock so whole rounds run in seconds.
//
//   npm run build && node scripts/poster-verify.mjs
//
//   SHOTS=<dir>              where the frames for the human review go
//                            (default: a new folder under the OS temp folder)
//   POSTER_VERIFY_PORT=<n>   port for the test server (default: a free port
//                            the OS hands out; never the live site's)
//   ONLY=3,10                run only the scenarios that cover these items
//   COLORING_DIR=<dir>       a real coloring library (only read) for the caption
//                            link checks, instead of the two-sheet stand-in the
//                            script makes from the committed line art
//   HOLIDAY=1                run in the Christmas season (today's date, no season
//                            override): the poster with the holiday lights, tree and
//                            hat (docs/specs/holiday.md 9.2). The tour expects the
//                            season's order (the page headline, the bots' Christmas
//                            tree, a headline with the lights, the Mona Lisa with her
//                            hat, then the sheets as usual). The checks that are about
//                            the Mona Lisa as the first picture (items 8 to 14, the
//                            failure modes, 21, 22) run on a server whose operator
//                            list leaves the tree out (POSTER_PICTURES, which the
//                            season honours); the tree's round is checked in the tour.
//                            By default the faked clock starts on 2027-01-12 12:00
//                            local and every server has the season override "off", so
//                            the real-clock checks see the poster as it is off season.
//
// Nothing leaves this machine: every request that is not for the test server
// is aborted. The admin key is generated in memory for the Curator check.
//
// The item numbers are those of the feature's browser checklist: all of 1 to
// 23, plus the resize rules on a headline round (8h, 9h) and failure modes
// (ONLY=fallback, ONLY=safety, ONLY=timeout, ONLY=probe, ONLY=visible). The
// main server has no coloring library, so its sheet rounds show no link; a
// second server with one covers the link (ONLY=link: the link halves of 6 and
// 12, and 19).
// Other ONLY names: tour (1 to 7), mona (8, 9, 11, 12), captions, frames,
// calm (reduced motion switched on mid-round, on the real clock).
/* eslint-env browser */ // the functions handed to the page run in the browser
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';

import { getCuratorDefaults } from '../src/data/curatorContent.js';
import { POSTER_PICTURES, POSTER_SHEET_IDS } from '../src/data/posterPictures.js';
import { pictureLayout } from '../src/utils/posterPlan.js';
import { MONA_HAT_SECONDS, XMAS_TREE } from '../src/holiday/pictures.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const scratch = await mkdtemp(join(tmpdir(), 'poster-verify-'));
const shots = process.env.SHOTS ? resolve(process.env.SHOTS) : join(scratch, 'frames');
await mkdir(shots, { recursive: true });
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map(item => item.trim())) : null;
const wanted = (...items) => !only || items.some(item => only.has(String(item)));
const adminKey = randomBytes(24).toString('hex');
const HOLIDAY = process.env.HOLIDAY === '1';
const CLOCK_START = HOLIDAY ? undefined : new Date(2027, 0, 12, 12, 0, 0);

const HOLD_MS = 9000;
const PHONE = { width: 375, height: 812 };
const DESK = { width: 1280, height: 800 };
const SIZES = [PHONE, DESK];
const TABLET = { width: 1024, height: 768 };
const BOT_TAGS = ['Pip the bot', 'Fern the bot', 'Momo the bot', 'Zed the bot'];
// In season the Mona Lisa wears her hat (a longer round, the hat's phases after hers) and the tree is a picture too.
const PICTURE = Object.fromEntries([
  ...POSTER_PICTURES.map(entry => [entry.id, HOLIDAY && entry.id === 'mona-lisa' ? { ...entry, seconds: MONA_HAT_SECONDS } : entry]),
  [XMAS_TREE.id, XMAS_TREE],
]);
const HAT_PHASES = HOLIDAY ? (await import('../src/data/poster/monaHat.js')).default.bots[0].length : 0;
const FIRST_PICTURE = HOLIDAY ? XMAS_TREE.id : 'mona-lisa';
const NAMES = 'Pip, Fern, Momo & Zed';
// Height of the caption paragraph before this feature, by viewport width
// (recorded on the base commit with the default headline; the caption must not grow).
const CAPTION_BASELINE = { 375: 45.41, 1280: 48.56 };

// ---- the test server -----------------------------------------------------------

const freePort = () => new Promise((done, fail) => {
  const probe = createServer();
  probe.once('error', fail);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
});

const servers = [];
async function startServer(name, extra = {}, fixedPort = 0) {
  const port = fixedPort || await freePort();
  assert.ok(![8787, 8090, 8931].includes(port), 'never the live site');
  const base = `http://127.0.0.1:${port}`;
  const dataDir = join(scratch, 'data-' + name);
  await mkdir(dataDir, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    // Every setting is explicit: the server fills anything undefined from a
    // repo .env, and an empty string counts as set.
    env: {
      PATH: process.env.PATH, HOME: scratch, NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir,
      ADMIN_KEY: adminKey, PB_URL: '', POCKETBASE_URL: '', POSTER_PICTURES: '', STRIPE_SECRET_KEY: '',
      STRIPE_CHECKOUT_ENABLED: 'false', AI_COLORING_ENABLED: 'false', OPENROUTER_API_KEY: '', ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry = { child, base, logs: '', exit: once(child, 'exit') };
  child.stdout.on('data', (data) => { entry.logs += data; });
  child.stderr.on('data', (data) => { entry.logs += data; });
  servers.push(entry);
  for (let i = 0; i < 200; i += 1) {
    let up = false;
    try { up = (await fetch(base + '/healthz')).ok; } catch { /* starting */ }
    if (up) {
      // Off season for every page, real clock included (docs/specs/holiday.md 9.2).
      if (!HOLIDAY) {
        const res = await fetch(base + '/api/admin/advent/season', { method: 'PUT', headers: { 'x-admin-key': adminKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ override: 'off' }) });
        assert.equal(res.status, 200, 'the season override is set off');
      }
      return entry;
    }
    if (child.exitCode !== null) break;
    await new Promise(done => setTimeout(done, 50));
  }
  throw new Error(`server "${name}" did not start:\n${entry.logs.replaceAll(adminKey, '[fixture credential]')}`);
}
async function stopServers() {
  for (const { child, exit } of servers) {
    if (child.exitCode === null) { child.kill('SIGTERM'); await exit; }
  }
}

// ---- page helpers --------------------------------------------------------------

// Runs in the page before anything else: a log of what the poster's stage and
// its name tags do, stamped with the page's own clock (faked or real). It only
// listens (mutation and performance observers, font events), so it adds no
// work of its own to the frames it measures.
function probe() {
  // The poster's own name tags (in season the Jam Pass block's bots wear the same tag further down the page).
  const POSTER_TAG = '.jam-poster-stage .jam-tag';
  const log = { events: [], longtasks: [], fontAt: 0, placedAt: 0, movedAt: 0, corner: 0 };
  window.__poster = log;
  const tagsPlaced = () => { const tags = [...document.querySelectorAll(POSTER_TAG)]; return tags.length > 0 && tags.every(tag => tag.style.transform); };
  let placed = '';
  new MutationObserver((records) => {
    const t = performance.now();
    for (const record of records) {
      const node = record.target;
      if (node.nodeType !== 1) continue;
      if (record.type === 'childList') {
        // A tag that appears must be hidden until it has been put somewhere.
        for (const added of record.addedNodes) {
          if (added.nodeType !== 1) continue;
          const tags = added.matches(POSTER_TAG) ? [added] : [...added.querySelectorAll(POSTER_TAG)];
          for (const tag of tags) if (!tag.style.transform && tag.closest('.jam-poster-stage')?.dataset.waiting !== 'true') log.corner += 1;
        }
      } else if (node.classList.contains('jam-poster-stage')) {
        const value = node.getAttribute(record.attributeName);
        log.events.push({ t, name: record.attributeName, value });
        if (record.attributeName === 'data-waiting' && value === null) {
          if (!tagsPlaced() && document.querySelector(POSTER_TAG)) log.corner += 1;
          if (!log.placedAt && tagsPlaced()) { log.placedAt = t; placed = [...document.querySelectorAll(POSTER_TAG)].map(tag => tag.style.transform).join('|'); }
        }
      } else if (node.matches(POSTER_TAG) && log.placedAt && !log.movedAt) {
        if ([...document.querySelectorAll(POSTER_TAG)].map(tag => tag.style.transform).join('|') !== placed) log.movedAt = t;
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-waiting', 'data-fading', 'data-round', 'data-phase', 'data-error', 'data-pictures', 'data-parked', 'style'] });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) log.longtasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* longtask is Chromium only */ }
  // The moment the poster face is ready: its FontFace has loaded.
  const watched = new Set();
  const watchFaces = () => {
    for (const face of document.fonts) {
      if (watched.has(face) || !/Anton/.test(face.family)) continue;
      watched.add(face);
      face.loaded.then(() => { if (!log.fontAt) log.fontAt = performance.now(); }, () => {});
    }
  };
  document.fonts.addEventListener('loading', watchFaces);
  document.fonts.addEventListener('loadingdone', watchFaces);
}

let browser;
async function openPage({ viewport, path = '/', base, scale = 1, reducedMotion = 'no-preference', admin = false, clock = true, init = null, routes = null }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion, serviceWorkers: 'block' });
  const seen = { requests: [], calls: [], outside: [], errors: [] }; // calls: "METHOD /path", for the checks that care which
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(base + '/')) {
      seen.requests.push(url.slice(base.length));
      seen.calls.push(route.request().method() + ' ' + url.slice(base.length));
      return route.continue();
    }
    seen.outside.push(url);
    return route.abort();
  });
  if (routes) await routes(context, seen); // registered later, so they are asked first
  await context.addInitScript(probe);
  if (init) await context.addInitScript(init);
  if (admin) await context.addInitScript(token => sessionStorage.setItem('drawesome:adminsession:v1', JSON.stringify({ token, expiresAt: Date.now() + 3600000 })), adminKey);
  const page = await context.newPage();
  page.on('pageerror', error => seen.errors.push(String(error)));
  // (An admin page keeps today's date: its session, stamped by an init script, would read as expired in 2027.
  // Every server has the season override off, so it is off season either way.)
  if (clock) await page.clock.install(CLOCK_START && !admin ? { time: CLOCK_START } : undefined);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return { page, context, seen };
}

// Picture data, the code that reads it, line art, and the question whether a real sheet is there.
const pictureRequests = seen => seen.requests.filter(url => url.startsWith('/media/poster/') || url.startsWith('/coloring-sheets/') || /^\/assets\/(monaLisa|snail|whale|posterPicture|xmasTree|monaHat)-/.test(url));

const stageData = page => page.evaluate(() => ({ ...document.querySelector('.jam-poster-stage').dataset }));
const events = page => page.evaluate(() => window.__poster.events);
const now = page => page.evaluate(() => performance.now());

// Stops the page's clock a moment from now, by the page's own time. On a busy
// machine the call can arrive late ("cannot fast-forward to the past"): then
// it is tried again with more room. The poster caps a frame's step at 50 ms,
// so the jump itself costs nothing.
async function pauseClock(page) {
  for (const ahead of [100, 500, 2000]) {
    try {
      await page.clock.pauseAt(await page.evaluate(() => Date.now()) + ahead);
      return;
    } catch (error) {
      if (!/past/.test(String(error))) throw error;
    }
  }
  throw new Error('the page clock could not be paused');
}

// The page loads in real time; the fake clock is paused as soon as the poster
// face is in, and the round is then driven in fake time only. Returns the fake
// time at which round 0 started painting.
async function startRoundZero(page) {
  await page.locator('.jam-poster-stage').waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
  await pauseClock(page);
  for (let i = 0; i < 400; i += 1) {
    if (!(await stageData(page)).waiting) break;
    await page.clock.runFor(16);
  }
  const data = await stageData(page);
  assert.ok(!data.waiting, 'the first round is released after the glyph warm-up');
  const released = (await events(page)).filter(event => event.name === 'data-waiting' && event.value === null);
  assert.ok(released.length >= 1, 'data-waiting was removed');
  return released[released.length - 1].t;
}

// Advances fake time in steps until `test` (run in the page) is true. Returns the fake ms spent.
async function runUntil(page, test, { step = 100, limit = 90000, each = null, what = 'condition' } = {}) {
  for (let spent = 0; spent <= limit; spent += step) {
    if (await page.evaluate(test)) return spent;
    await page.clock.runFor(step);
    if (each) await each();
  }
  throw new Error(`fake time ran out waiting for ${what}`);
}
const notFading = () => document.querySelector('.jam-poster-stage').dataset.fading !== 'true';

// Runs the round on screen to its end: until the fade to the next round has
// begun. Returns when the painting ended (the fade starts HOLD_MS after it).
// The fade is read from the event log, so no step size can miss it; it lasts
// 520 ms, so with a step of 250 ms or less the canvases still hold the
// finished round when this returns.
async function finishRound(page, { step = 100, limit = 90000, each = null } = {}) {
  const fades = async () => (await events(page)).filter(event => event.name === 'data-fading' && event.value === 'true');
  const before = (await fades()).length;
  for (let spent = 0; spent <= limit; spent += step) {
    const seen = await fades();
    if (seen.length > before) return seen[before].t - HOLD_MS;
    await page.clock.runFor(step);
    if (each) await each();
  }
  throw new Error('fake time ran out waiting for the end of the round');
}

const canvasStats = page => page.evaluate(() => {
  const read = (selector) => {
    const canvas = document.querySelector(selector);
    return { canvas, data: canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data };
  };
  const fill = read('.jam-poster-fill');
  const top = read('.jam-poster-top');
  let opaque = 0;
  let paper = 0;
  let hash = 2166136261;
  for (let i = 0; i < fill.data.length; i += 4) {
    hash = Math.imul(hash ^ fill.data[i] ^ (fill.data[i + 1] << 8) ^ (fill.data[i + 2] << 16) ^ (fill.data[i + 3] << 24), 16777619);
    if (fill.data[i + 3] < 250) continue;
    opaque += 1;
    // The letter interiors start as paper, #fffdf6.
    if (Math.abs(fill.data[i] - 255) <= 6 && Math.abs(fill.data[i + 1] - 253) <= 6 && Math.abs(fill.data[i + 2] - 246) <= 6) paper += 1;
  }
  for (let i = 0; i < top.data.length; i += 4) {
    hash = Math.imul(hash ^ top.data[i] ^ (top.data[i + 1] << 8) ^ (top.data[i + 2] << 16) ^ (top.data[i + 3] << 24), 16777619);
  }
  return { opaque, paper, share: opaque ? paper / opaque : 1, hash: hash >>> 0, width: fill.canvas.width, height: fill.canvas.height };
});

// Changes the viewport width and waits (in real time: the browser delivers
// resize observations on its own frames, whatever the faked clock says) until
// the poster has seen it and is holding the round.
async function resizeTo(page, width, height) {
  const holds = () => window.__poster.events.filter(event => event.name === 'data-waiting' && event.value === 'true').length;
  const before = await page.evaluate(holds);
  await page.setViewportSize({ width, height });
  await page.waitForFunction(({ count }) => window.__poster.events.filter(event => event.name === 'data-waiting' && event.value === 'true').length > count, { count: before }, { timeout: 5000 });
}

// Fraction of the fill canvas's pixels that differ between two reads (any channel by more than 24).
const fillPixels = page => page.evaluate(() => {
  const canvas = document.querySelector('.jam-poster-fill');
  return Array.from(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data);
});
const differing = (a, b) => {
  if (a.length !== b.length) return 1;
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.abs(a[i] - b[i]) > 24 || Math.abs(a[i + 1] - b[i + 1]) > 24 || Math.abs(a[i + 2] - b[i + 2]) > 24 || Math.abs(a[i + 3] - b[i + 3]) > 24) count += 1;
  }
  return count / (a.length / 4);
};

const measure = page => page.evaluate(() => {
  const box = (selector) => { const node = document.querySelector(selector); if (!node) return null; const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
  const paragraphs = [...document.querySelectorAll('.jam-poster-caption p')].filter(p => p.getAttribute('aria-hidden') !== 'true');
  return {
    stage: box('.jam-poster-stage'),
    caption: box('.jam-poster-caption'),
    paragraph: paragraphs.length ? paragraphs[0].getBoundingClientRect().height : 0,
    captionText: paragraphs.map(p => p.innerText).join(' '),
    visibleParagraphs: paragraphs.length,
    button: box('.jam-masthead .artwall-draw'),
    h1: document.querySelectorAll('h1').length,
    images: document.querySelectorAll('.jam-masthead img').length,
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    tags: [...document.querySelectorAll('.jam-poster-stage .jam-tag')].map(tag => tag.textContent),
    pause: document.querySelectorAll('.jam-pause').length,
    still: document.querySelector('.jam-poster')?.dataset.still || '',
  };
});

// Where every name tag is. `label` is the pill with the words, `pointer` the
// arrow; the tag's own box starts at the arrow's tip (`left`), and a label
// that has room begins 13 px to the right of it.
// `above`: how far the tag's corner (the marker) is above the stage's bottom edge.
const tagSample = page => page.evaluate(() => [...document.querySelectorAll('.jam-poster-stage .jam-tag')].map((tag) => {
  const r = node => node.getBoundingClientRect();
  const rect = (node) => { const { left, right, top, bottom } = r(node); return { left, right, top, bottom }; };
  return { text: tag.textContent, ...rect(tag), label: rect(tag.querySelector('b')), pointer: rect(tag.querySelector('svg')), opacity: Number(getComputedStyle(tag).opacity), idle: tag.hasAttribute('data-idle'), above: tag.parentNode.getBoundingClientRect().bottom - r(tag).top };
}));
// The rule a label follows, with no memory of where it was: beside its pointer
// while that fits, otherwise held against the stage's right edge (it slides
// under the pointer). Its position is a function of the marker's alone, so a
// label can never jump from one side to the other. Returns 'free' or 'held'.
function labelPlace(tag, stage, what) {
  assert.ok(tag.label.left >= stage.left - 0.6 && tag.label.right <= stage.right + 0.6, `${what}: the label "${tag.text}" is inside the stage (${tag.label.left.toFixed(1)} to ${tag.label.right.toFixed(1)} of ${stage.left} to ${stage.right})`);
  // The arrow's tip is the tag's own corner and never leaves the stage (at the very edge the arrow's 14 px body stands in the gutter).
  assert.ok(tag.left >= stage.left - 0.6 && tag.left <= stage.right + 0.6 && Math.abs(tag.pointer.left - (tag.left - 2)) <= 0.6, `${what}: the pointer of "${tag.text}" is at its marker, on the stage (tip ${tag.left.toFixed(1)}, arrow from ${tag.pointer.left.toFixed(1)})`);
  const free = Math.abs(tag.label.left - (tag.left + 13)) <= 0.6;
  const held = tag.label.left < tag.left + 13 && Math.abs(tag.label.right - stage.right) <= 0.6;
  assert.ok(free || held, `${what}: the label "${tag.text}" is beside its pointer or held at the stage's edge (pointer ${tag.left.toFixed(1)}, label ${tag.label.left.toFixed(1)} to ${tag.label.right.toFixed(1)}, edge ${stage.right})`);
  return held ? 'held' : 'free';
}
const apart = (a, b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;

const frame = (page, name, viewport) => page.locator('.jam-masthead').screenshot({ path: join(shots, `${name}-${viewport.width}.png`) });

// pictures: false where nothing of the kind may be fetched at all.
async function healthy(run, label, { pictures = false } = {}) {
  const data = await stageData(run.page);
  assert.equal(data.error, undefined, `${label}: the stage has no data-error`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror`);
  if (!pictures) assert.deepEqual(pictureRequests(run.seen), [], `${label}: no picture data or line art was requested`);
  assert.deepEqual(run.seen.outside, [], `${label}: the page asked for nothing outside the test server`);
}

// ---- picture rounds --------------------------------------------------------------

// Waits in real time (the faked clock stands still; fetches and imports do not).
async function waitReal(test, what, timeout = 20000) {
  const until = Date.now() + timeout;
  while (!(await test())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise(done => setTimeout(done, 40));
  }
}
const arrived = (page, id) => waitReal(async () => ((await stageData(page)).pictures || '').split(' ').includes(id), `the picture "${id}" to arrive`);

// Runs the round on screen to its end and on into the next one. A headline
// round fetches the next picture a few seconds in: `load` waits for it (a
// picture id, or a function that waits for whatever the scenario expects), so
// the run does not depend on how fast this machine answers. Call it at the
// start of a round. Returns when the painting ended, and what came next.
async function toNextRound(page, options = {}) {
  const doneAt = await toRoundEnd(page, options);
  return { doneAt, ...(await intoNextRound(page)) };
}
// The two halves, for scenarios that look at the finished round first: to the
// moment the fade begins (returns when the painting ended), then into the next.
async function toRoundEnd(page, { load = null, step = 500, each = null, limit = 120000 } = {}) {
  if (load) {
    for (let spent = 0; spent < 5000; spent += step) { await page.clock.runFor(step); if (each) await each(); }
    if (typeof load === 'function') await load(); else await arrived(page, load);
  }
  return finishRound(page, { step, each, limit });
}
async function intoNextRound(page) {
  await runUntil(page, notFading, { step: 50, what: 'the next round' });
  const starts = (await events(page)).filter(event => event.name === 'data-round');
  const last = starts[starts.length - 1];
  return { round: last.value, startedAt: last.t };
}

// Where the component puts a picture on the stage: the same function, fed the
// page's own measurements of the poster face.
async function pictureBox(page, id) {
  const entry = PICTURE[id];
  const upper = entry.words.toUpperCase();
  const seen = await page.evaluate((texts) => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = '400 100px Anton';
    const stage = document.querySelector('.jam-poster-stage');
    // The component's own rule (JamPoster.jsx, oneRow and PARK_STRIP): four tags that do not fit side by side wait in two rows.
    const tags = [0, 1, 2, 3].map(i => document.querySelectorAll('.jam-poster-stage .jam-tag')[i]?.offsetWidth || 110);
    return {
      cap: ctx.measureText('H').actualBoundingBoxAscent, widths: texts.map(text => ctx.measureText(text).width), width: stage.clientWidth, height: stage.clientHeight,
      park: tags.reduce((sum, w) => sum + w, 40) <= stage.clientWidth ? 0 : 36,
    };
  }, [upper, ...upper.split(' ')]);
  const widths = Object.fromEntries([upper, ...upper.split(' ')].map((text, i) => [text, seen.widths[i]]));
  const plan = (await entry.load()).default;
  const fit = pictureLayout({
    width: seen.width, height: seen.height, aspect: plan.w / plan.h, words: entry.words,
    measure: (text, size) => ({ width: (widths[text] * size) / 100, cap: (seen.cap * size) / 100 }), park: seen.park,
  });
  return fit && { ...fit.box, rows: fit.rows, narrow: fit.narrow, park: seen.park, stage: { width: seen.width, height: seen.height } };
}

// What is painted inside a box of the stage (CSS px), on both canvases. The
// box is taken 2 px smaller all round, so the keyline's outer half and the
// antialiasing at the paper's edge are left out.
const boxStats = (page, box) => page.evaluate(({ x, y, w, h }) => {
  const read = (selector) => {
    const canvas = document.querySelector(selector);
    const k = canvas.width / canvas.clientWidth;
    const left = Math.ceil((x + 2) * k);
    const top = Math.ceil((y + 2) * k);
    const wide = Math.floor((x + w - 2) * k) - left;
    const tall = Math.floor((y + h - 2) * k) - top;
    return { data: canvas.getContext('2d').getImageData(left, top, wide, tall).data, wide, tall };
  };
  const fill = read('.jam-poster-fill');
  const out = { pixels: fill.wide * fill.tall, opaque: 0, paper: 0, marks: 0, dark: 0, light: 0 };
  for (let i = 0; i < fill.data.length; i += 4) {
    if (fill.data[i + 3] >= 250) out.opaque += 1;
    if (Math.abs(fill.data[i] - 255) <= 6 && Math.abs(fill.data[i + 1] - 253) <= 6 && Math.abs(fill.data[i + 2] - 246) <= 6) out.paper += 1;
  }
  const centre = (Math.floor(fill.tall / 2) * fill.wide + Math.floor(fill.wide / 2)) * 4;
  out.centre = Array.from(fill.data.slice(centre, centre + 4));
  // The top canvas: printed lines and the keyline are near black; anything else is not.
  const top = read('.jam-poster-top');
  for (let i = 0; i < top.data.length; i += 4) {
    if (top.data[i + 3] <= 40) continue;
    out.marks += 1;
    if (top.data[i] <= 70 && top.data[i + 1] <= 70 && top.data[i + 2] <= 70) out.dark += 1; else out.light += 1;
  }
  out.coloured = 1 - out.paper / out.pixels;
  return out;
}, box);

const isPaper = ([r, g, b, a]) => a >= 250 && Math.abs(r - 255) <= 6 && Math.abs(g - 253) <= 6 && Math.abs(b - 246) <= 6;
const roundsSeen = async page => (await events(page)).filter(event => event.name === 'data-round').map(event => event.value);

const results = [];
const pass = (message) => { results.push(message); console.log('PASS ' + message); };

// ---- scenarios -----------------------------------------------------------------

// Parked tags: no label is covered by another tag's label or pointer, and all
// are inside the viewport.
async function parkedApart(page, viewport, label) {
  const parked = await tagSample(page);
  assert.equal(parked.length, 4, `${label}: four parked tags`);
  for (const a of parked) {
    for (const b of parked) {
      if (a === b) continue;
      assert.ok(apart(a.label, b.label) && apart(a.label, b.pointer), `${label}: the parked tag "${a.text}" is not covered by "${b.text}"`);
    }
    assert.ok(a.left >= -0.5 && a.right <= viewport.width + 0.5, `${label}: the parked tag "${a.text}" is inside the viewport`);
  }
}

// A finished round: the stage says so, every painter has put its tag away
// (data-idle), the tags fade (in real time: CSS transitions do not follow the
// faked clock) and the poster is shown clean for the rest of the hold.
async function leftClean(page, label) {
  assert.equal((await stageData(page)).parked, 'true', `${label}: the finished stage has data-parked`);
  assert.ok((await tagSample(page)).every(tag => tag.idle), `${label}: every tag of a finished round is put away (data-idle)`);
  await waitReal(async () => (await tagSample(page)).every(tag => tag.opacity < 0.02), `${label}: the parked tags to fade`, 6000);
}
// Parked in a picture round, no tag lies on the line of type: neither a label
// nor a pointer touches a row's letters (the row's box, cap height by width).
async function offTheType(page, box, label) {
  const stage = (await measure(page)).stage;
  for (const tag of await tagSample(page)) {
    for (const row of box.rows) {
      const letters = { left: stage.left + row.x, right: stage.left + row.x + row.width, top: stage.top + row.baseline - row.capHeight, bottom: stage.top + row.baseline };
      assert.ok(apart(tag.label, letters) && apart(tag.pointer, letters), `${label}: the parked tag "${tag.text}" keeps off "${row.text}" (label ${tag.label.top.toFixed(1)} to ${tag.label.bottom.toFixed(1)}, pointer from ${tag.pointer.top.toFixed(1)}, letters end at ${letters.bottom.toFixed(1)})`);
    }
  }
}

// The caption link of a sheet round, if one can be seen.
const captionLink = page => page.evaluate(() => {
  const link = [...document.querySelectorAll('.jam-caption-link')].find(node => getComputedStyle(node).visibility !== 'hidden');
  return link ? { href: link.getAttribute('href'), text: link.innerText.trim() } : null;
});

// One picture round, from its first frame to the fade: items 5 and 6. `first`
// is what round 0 measured (nothing below the stage may move); `each` is called
// at every step; `frames` are [fraction of the round, name] pairs.
async function pictureRound(run, viewport, base, id, startedAt, first, { each = null, frames = [], phaseFrame = null, finished = '', suffix = '' } = {}) {
  const { page } = run;
  const entry = PICTURE[id];
  const label = `${viewport.width}px ${id}`;
  const shot = name => page.locator('.jam-masthead').screenshot({ path: join(shots, `${name}${suffix}-${viewport.width}.png`) });
  assert.equal((await stageData(page)).round, id, `${label}: data-round`);
  assert.equal((await stageData(page)).parked, undefined, `${label}: a new round is not parked`);
  const seen = await measure(page);
  assert.ok(Math.abs(seen.stage.height - first.stage.height) <= 0.5, `${label}: stage height ${seen.stage.height} is round 0's ${first.stage.height}`);
  assert.ok(Math.abs(seen.caption.height - first.caption.height) <= 0.5, `${label}: caption box height ${seen.caption.height} is round 0's ${first.caption.height}`);
  assert.ok(Math.abs(seen.paragraph - first.paragraph) <= 0.5, `${label}: caption paragraph height ${seen.paragraph} is round 0's ${first.paragraph}`);
  assert.equal(seen.visibleParagraphs, 1, `${label}: one caption is shown`);
  assert.ok(seen.overflow <= 0, `${label}: no horizontal overflow`);
  assert.deepEqual(seen.tags, BOT_TAGS, `${label}: every tag says it is a bot`);
  assert.equal(seen.images, 0, `${label}: no <img> in the masthead`);

  // The caption says who is painting, and what.
  const link = await captionLink(page);
  if (entry.sheetId) {
    const there = (await fetch(`${base}/coloring-sheets/full/${entry.sheetId}.png?v=2`, { method: 'HEAD' })).status === 200;
    if (there) {
      assert.deepEqual(link, { href: `/draw?sheet=${entry.sheetId}`, text: `Color this ${entry.noun} yourself ↗` }, `${label}: the caption links to the real sheet`);
      assert.ok(seen.captionText.startsWith(`${NAMES} are demo bots coloring one of our pages. Color this ${entry.noun} yourself`), `${label}: caption "${seen.captionText}"`);
    } else {
      assert.equal(link, null, `${label}: no link when the real sheet cannot be reached`);
      assert.equal(seen.captionText, `${NAMES} are demo bots coloring one of our pages. Grab a marker and join in.`, `${label}: caption`);
    }
  } else if (id === XMAS_TREE.id) {
    // (The season's tree keeps the headline's caption: docs/specs/holiday.md, H3.)
    assert.equal(link, null, `${label}: a painting has no link`);
    assert.equal(seen.captionText, first.captionText, `${label}: caption`);
  } else {
    assert.equal(link, null, `${label}: a painting has no link`);
    assert.equal(seen.captionText, `${NAMES} are demo bots painting their own Mona Lisa. Grab a marker and join in.`, `${label}: caption`);
  }

  const box = await pictureBox(page, id);
  assert.ok(box && box.h >= 150 && box.w >= 100, `${label}: the picture has room`);
  if (!box.narrow) assert.ok(box.w <= box.stage.width / 2 && box.x > box.stage.width / 2 - 1, `${label}: on a wide stage the picture is on the right, under half the width`);
  const begun = await boxStats(page, box);
  assert.ok(begun.centre[3] >= 250, `${label}: the middle of the picture box is opaque paper on the fill canvas`);
  assert.equal(begun.opaque, begun.pixels, `${label}: the whole sheet is opaque`);
  if (entry.art) assert.ok(begun.dark > begun.pixels * 0.02 && begun.light === 0, `${label}: the printed lines are on the top canvas (${begun.dark} dark pixels)`);
  else assert.equal(begun.marks, 0, `${label}: nothing but the keyline on the top canvas`);

  // Step through the painting.
  const total = entry.seconds * 1000;
  const due = frames.map(([fraction, name]) => ({ at: startedAt + fraction * total, name }));
  let phaseShot = phaseFrame; // [phase, name]: a frame at the moment data-phase becomes that
  const stopAt = startedAt + total + 2500; // inside the hold, the painters parked
  for (let t = await now(page); t < stopAt; t = await now(page)) {
    const target = Math.min(stopAt, due.length ? due[0].at : Infinity, t + 100);
    await page.clock.runFor(Math.max(1, Math.round(target - t)));
    if (each) await each();
    if (due.length && (await now(page)) >= due[0].at) await shot(due.shift().name);
    if (phaseShot && (await stageData(page)).phase === phaseShot[0]) { await shot(phaseShot[1]); phaseShot = null; }
  }
  const shotAt = await now(page);
  await parkedApart(page, viewport, label);
  await offTheType(page, box, label);
  if (box.narrow && viewport.width < 600) assert.ok(box.park > 0 && box.rows[0].baseline <= box.stage.height - box.park + 0.01, `${label}: a strip of ${box.park} px is kept under the type for the parked tags`);
  await leftClean(page, label);
  if (finished) await shot(finished);
  const done = await boxStats(page, box);
  const whole = await canvasStats(page); // the paper and the type together
  const doneAt = await toRoundEnd(page, { step: 500 });
  const seconds = (doneAt - startedAt) / 1000;
  assert.ok(doneAt <= shotAt, `${label}: the painting had ended (${seconds.toFixed(1)} s) when the finished frame was taken`);
  const log = (await events(page)).filter(event => event.t >= startedAt && event.t <= doneAt + 1);
  assert.equal(log.filter(event => event.name === 'data-waiting' && event.value === 'true').length, 0, `${label}: the round started without a wait`);
  const phases = log.filter(event => event.name === 'data-phase').map(event => event.value).filter((value, i, list) => i === 0 || value !== list[i - 1]);
  return { box, done, whole, doneAt, seconds, phases, log };
}

// Items 1 to 7: from the first frame through every picture: the page headline,
// the Mona Lisa, a headline, the snail, a headline, the whale.
async function tour(base, viewport) {
  const label = `${viewport.width}px tour`;
  const phone = viewport.width < 600;
  const run = await openPage({ viewport, base, scale: phone ? 2 : 1 });
  const { page } = run;
  const startedAt = await startRoundZero(page);

  const first = await measure(page);
  assert.equal(first.h1, 1, `${label}: exactly one <h1>`);
  assert.equal(first.images, 0, `${label}: no <img> in the masthead`);
  assert.ok(first.overflow <= 0, `${label}: no horizontal overflow`);
  assert.equal((await stageData(page)).round, 'headline', `${label}: data-round is "headline"`);
  assert.deepEqual(first.tags, BOT_TAGS, `${label}: every tag says it is a bot`);
  assert.equal(first.captionText, `${NAMES} are demo bots painting this poster. Grab a marker and draw on it.`, `${label}: the caption`);
  assert.equal(first.visibleParagraphs, 1, `${label}: one caption is shown`);
  assert.ok(Math.abs(first.paragraph - CAPTION_BASELINE[viewport.width]) <= 0.5, `${label}: caption height ${first.paragraph} is the baseline ${CAPTION_BASELINE[viewport.width]}`);
  assert.equal((await canvasStats(page)).share, 1, `${label}: the letters start as paper`);

  // Item 7: sample the tags through round 0 and the Mona Lisa round.
  // A painter that stands at its parking spot (8 px above the stage's bottom
  // edge, or 30 px in the upper of two rows: its label hangs over the
  // caption's rule) has its tag put away: a tag found resting there in two
  // samples running carries data-idle, and only a tag down there ever does.
  const samples = [];
  let held = 0;
  let idle = 0;
  const resting = new Map();
  const sample = async () => {
    for (const tag of await tagSample(page)) {
      const was = resting.get(tag.text);
      resting.set(tag.text, tag);
      const low = [8, 30].some(up => Math.abs(tag.above - up) <= 0.6);
      if (tag.idle) {
        idle += 1;
        assert.ok(low, `${label}: "${tag.text}" is put away only at its parking spot (it is ${tag.above.toFixed(1)} px above the stage's bottom edge)`);
      } else if (low && was && was.left === tag.left && was.top === tag.top) {
        assert.fail(`${label}: "${tag.text}" rests at its parking spot with its tag still shown`);
      }
      if (tag.opacity < 0.05) continue;
      samples.push(tag);
      if (labelPlace(tag, first.stage, label) === 'held') held += 1;
      // A label hangs at most as low as a parked one (27 px under the stage), never over the caption's words.
      const under = tag.label.bottom - tag.top - tag.above; // against the stage where it is now: taking a frame can scroll the page
      assert.ok(under <= 27, `${label}: the label "${tag.text}" stays off the caption (${under.toFixed(1)} px under the stage)`);
    }
  };
  await page.clock.runFor(3000);
  assert.deepEqual(pictureRequests(run.seen), [], `${label}: nothing fetched for pictures in the first 3 s`);
  assert.equal((await stageData(page)).pictures, undefined, `${label}: no picture has arrived`);
  // Item 5, first half: after 4 s of painting the first picture is fetched (in season, the tree).
  const doneAt = await toRoundEnd(page, { load: FIRST_PICTURE, step: 250, each: sample });
  const seconds = (doneAt - startedAt) / 1000;
  assert.ok(samples.length > 100, `${label}: tags were sampled (${samples.length})`);
  if (phone) assert.ok(held > 0, `${label}: at least one label was held at the stage's right edge`);
  assert.deepEqual(pictureRequests(run.seen).map(url => url.replace(/-[\w-]{6,}\.js$/, '.js')).sort(), HOLIDAY ? ['/assets/posterPicture.js', '/assets/xmasTree.js'] : ['/assets/monaLisa.js', '/assets/posterPicture.js'], `${label}: round 0 fetched the ${HOLIDAY ? 'tree' : 'Mona Lisa'} plan and the code that reads it, nothing else`);
  // In season the lights wait for a later headline round: round 0 starts and plays as off season.
  if (HOLIDAY) assert.equal(await page.evaluate(() => document.querySelector('.jam-poster-stage .xmas-poster')?.dataset.lights), 'waiting', `${label}: in season the lights are up, unpainted, through round 0`);

  // The painters have stepped aside, no tag on another, and the stage says the round is finished.
  await parkedApart(page, viewport, label);
  assert.equal((await stageData(page)).parked, 'true', `${label}: the finished stage has data-parked`);

  // Item 3. The fade has just begun; the canvases still hold the finished round.
  const finished = await canvasStats(page);
  assert.ok(finished.share <= 0.04, `${label}: ${(finished.share * 100).toFixed(2)}% of the letter interiors are still paper (at most 4%)`);
  assert.ok(seconds >= 16 && seconds <= 24, `${label}: painting took ${seconds.toFixed(1)} s (16 to 24)`);
  pass(`${label}: one h1, bot tags, caption, ${seconds.toFixed(1)} s of painting, ${(finished.share * 100).toFixed(2)}% paper left (items 1, 2, 3)`);

  let next = await intoNextRound(page);
  let tree = null;
  if (HOLIDAY) {
    // In season: the bots' Christmas tree, then a headline round in which they hang the lights.
    assert.equal(next.round, XMAS_TREE.id, `${label}: in season the round after the page headline is the Christmas tree`);
    tree = await pictureRound(run, viewport, base, XMAS_TREE.id, next.startedAt, first, { each: sample, frames: [[0.5, 'tree-50']], finished: 'tree-100' });
    assert.ok(tree.seconds >= XMAS_TREE.seconds - 4 && tree.seconds <= XMAS_TREE.seconds + 4, `${label}: the tree took ${tree.seconds.toFixed(1)} s (${XMAS_TREE.seconds - 4} to ${XMAS_TREE.seconds + 4})`);
    assert.deepEqual(tree.phases, ['0', '1', '2', '3', '4', '5'], `${label}: the tree's data-phase went 0 to 5 (the star last)`);
    next = await intoNextRound(page);
    assert.equal(next.round, 'headline', `${label}: a headline round after the tree`);
    const between = await measure(page);
    assert.ok(Math.abs(between.stage.height - first.stage.height) <= 0.5 && Math.abs(between.caption.height - first.caption.height) <= 0.5, `${label}: heights hold in the lights round`);
    await toRoundEnd(page, { load: 'mona-lisa', step: 500 });
    assert.equal(await page.evaluate(() => document.querySelector('.jam-poster-stage .xmas-poster')?.dataset.lights), 'lit', `${label}: the lights were hung and lit in the headline round after the tree`);
    next = await intoNextRound(page);
  }
  // Items 4 and 5: the Mona Lisa, and nothing below the stage moves.
  assert.equal(next.round, 'mona-lisa', `${label}: the round after the page headline${HOLIDAY ? ' (in season: the tree and the lights round)' : ''} is the Mona Lisa`);
  const mona = await pictureRound(run, viewport, base, 'mona-lisa', next.startedAt, first, {
    each: sample, frames: [[0.18, 'mona-18'], [0.45, 'mona-45']], phaseFrame: ['3', 'mona-90'], finished: 'mona-100',
  });
  assert.ok(mona.done.coloured >= 0.97, `${label}: ${(mona.done.coloured * 100).toFixed(1)}% of the Mona Lisa's paper is coloured when finished (at least 97%)`);
  const monaSeconds = PICTURE['mona-lisa'].seconds;
  assert.ok(mona.seconds >= monaSeconds - 4 && mona.seconds <= monaSeconds + 4, `${label}: the Mona Lisa took ${mona.seconds.toFixed(1)} s (${(monaSeconds - 4).toFixed(1)} to ${(monaSeconds + 4).toFixed(1)})`);
  // data-phase counts the phases that are finished: 0, 1, 2 and 3 while the four
  // are painted, and 4 once the last picture stroke is down (what is left then
  // is type, and the painters stepping aside). In season the hat's phases follow hers.
  const monaPhases = Array.from({ length: 5 + HAT_PHASES }, (_, i) => String(i));
  assert.deepEqual(mona.phases, monaPhases, `${label}: data-phase went ${monaPhases.join(', ')}`);
  const phaseAt = value => mona.log.find(event => event.name === 'data-phase' && event.value === value).t;
  const finale = (phaseAt('4') - phaseAt('3')) / 1000;
  assert.ok(finale >= 4, `${label}: the dark lines and the eyes took ${finale.toFixed(1)} s (at least 4)`);
  if (phone) assert.ok(held > 0 && samples.length > 500, `${label}: tags sampled through both rounds (${samples.length})`);
  assert.ok(idle > 20, `${label}: painters waited at their parking spots with their tags put away (${idle} samples)`);
  pass(`${label}: Mona Lisa in ${mona.seconds.toFixed(1)} s, phases in order, finale ${finale.toFixed(1)} s, ${(mona.done.coloured * 100).toFixed(1)}% coloured, heights hold${phone ? `, ${samples.length} tag samples: every label inside the stage, beside its pointer or held at the edge (${held}), never anywhere else` : ''}; parked tags keep off the type and fade (items 4, 5${phone ? ', 7' : ''})`);
  assert.ok(mona.whole.share <= 0.04, `${label}: the line PAINT WITH US. is coloured too (${(mona.whole.share * 100).toFixed(2)}% of everything opaque is still paper)`);

  // Item 6: a headline, the snail, a headline, the whale.
  const sheets = {};
  for (const id of ['snail', 'whale']) {
    next = await intoNextRound(page);
    assert.equal(next.round, 'headline', `${label}: a headline round before the ${id}`);
    const between = await measure(page);
    assert.ok(Math.abs(between.stage.height - first.stage.height) <= 0.5 && Math.abs(between.caption.height - first.caption.height) <= 0.5, `${label}: heights hold in the headline round`);
    assert.equal(between.captionText, first.captionText, `${label}: the headline caption is back`);
    await toRoundEnd(page, { load: id, step: 500 });
    next = await intoNextRound(page);
    assert.equal(next.round, id, `${label}: the ${id} round`);
    const sheet = await pictureRound(run, viewport, base, id, next.startedAt, first, { frames: id === 'snail' ? [[0.55, 'snail-55']] : [], finished: `${id}-100` });
    assert.ok(sheet.seconds >= 19 && sheet.seconds <= 25, `${label}: the ${id} took ${sheet.seconds.toFixed(1)} s (19 to 25)`);
    // Nothing but the printed lines is on the paper; the regions are coloured underneath.
    assert.equal(sheet.done.light, 0, `${label}: every mark on the ${id}'s paper is a printed line (${sheet.done.light} pixels are not near black)`);
    assert.ok(sheet.done.coloured > 0.2, `${label}: the ${id}'s regions are coloured (${(sheet.done.coloured * 100).toFixed(1)}% of the page)`);
    sheets[id] = sheet;
  }
  next = await intoNextRound(page);
  assert.equal(next.round, 'headline');
  const order = (await roundsSeen(page)).filter((value, i, list) => i === 0 || value !== list[i - 1]);
  assert.deepEqual(order, [...(HOLIDAY ? ['headline', XMAS_TREE.id] : []), 'headline', 'mona-lisa', 'headline', 'snail', 'headline', 'whale', 'headline'], `${label}: the order of the rounds`);
  assert.equal((await stageData(page)).pictures, `${HOLIDAY ? XMAS_TREE.id + ' ' : ''}mona-lisa snail whale`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  if (tree) pass(`${label}: in season, the Christmas tree in ${tree.seconds.toFixed(1)} s (phases 0 to 5), the lights hung in the next headline round, the Mona Lisa with her hat after it (items 1 to 7 in the season's order)`);
  pass(`${label}: snail in ${sheets.snail.seconds.toFixed(1)} s (${(sheets.snail.done.coloured * 100).toFixed(0)}% of the page coloured), whale in ${sheets.whale.seconds.toFixed(1)} s (${(sheets.whale.done.coloured * 100).toFixed(0)}%), only printed lines on the paper, captions and heights hold (item 6, without the link)`);
  return { seconds, stageHeight: first.stage.height };
}

// Frames for the human review, and items 10 (pause), 11 (the visitor's marker),
// 8h and 9h (resize on a headline round).
async function midRound(base, viewport, seconds) {
  const label = `${viewport.width}px mid-round`;
  const run = await openPage({ viewport, base, scale: viewport.width < 600 ? 2 : 1 });
  const { page } = run;
  await startRoundZero(page);
  await page.clock.runFor(Math.round(seconds * 500));
  await frame(page, 'r0-50', viewport);
  await arrived(page, 'mona-lisa'); // fetched 4 s in: the round after this one is the Mona Lisa

  // Item 10.
  await page.locator('.jam-pause').click();
  await page.clock.runFor(100);
  const held = await canvasStats(page);
  await page.clock.runFor(3000);
  assert.equal((await canvasStats(page)).hash, held.hash, `${label}: nothing is painted while paused`);

  // 8h: a resize replays the same round to the same moment.
  const before = await fillPixels(page);
  await resizeTo(page, viewport.width - 15, viewport.height);
  await page.clock.runFor(200);
  await resizeTo(page, viewport.width, viewport.height);
  await page.clock.runFor(200);
  assert.equal((await stageData(page)).waiting, undefined, `${label}: the replay ran`);
  const share = differing(before, await fillPixels(page));
  assert.ok(share <= 0.005, `${label}: after resizing there and back ${(share * 100).toFixed(3)}% of the fill canvas differs (at most 0.5%)`);

  await page.locator('.jam-pause').click();
  await page.clock.runFor(600);
  assert.notEqual((await canvasStats(page)).hash, held.hash, `${label}: painting resumes`);

  // 9h: one replay per resize gesture.
  const coloured = await canvasStats(page);
  const gestureAt = await now(page);
  for (let i = 0; i < 8; i += 1) {
    await resizeTo(page, viewport.width - 4 - i * 3, viewport.height);
    await page.clock.runFor(16);
  }
  await page.clock.runFor(60);
  assert.equal((await stageData(page)).waiting, 'true', `${label}: the round is held while the width is still changing`);
  assert.equal((await canvasStats(page)).share, 1, `${label}: only the base is painted while it is held`);
  await page.clock.runFor(240);
  assert.equal((await stageData(page)).waiting, undefined, `${label}: the hold ends once the width is stable`);
  const replayed = await canvasStats(page);
  const replays = (await events(page)).filter(event => event.name === 'data-waiting' && event.value === null && event.t >= gestureAt).length;
  assert.equal(replays, 1, `${label}: eight width changes, one replay`);
  assert.ok(Math.abs(replayed.share - coloured.share) <= 0.06, `${label}: the replay brings the colour back (${(coloured.share * 100).toFixed(1)}% paper before, ${(replayed.share * 100).toFixed(1)}% after)`);
  await resizeTo(page, viewport.width, viewport.height);
  await page.clock.runFor(400);

  // Item 11: the visitor's own marker, in pink, across the stage.
  await page.locator('.jam-ink[aria-label="Pink marker"]').click();
  const stage = (await measure(page)).stage;
  const y = stage.top + stage.height * 0.5;
  const from = stage.left + stage.width * 0.2;
  const to = stage.left + stage.width * 0.8;
  await page.mouse.move(from, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(from + ((to - from) * i) / 12, y);
  await page.mouse.up();
  const pinkAlong = () => page.evaluate(() => {
    const canvas = document.querySelector('.jam-poster-top');
    const ctx = canvas.getContext('2d');
    const k = canvas.width / canvas.clientWidth;
    let hits = 0;
    for (let i = 0; i < 11; i += 1) {
      const x = canvas.clientWidth * (0.25 + i * 0.05);
      const [r, g, b, a] = ctx.getImageData(Math.round(x * k), Math.round(canvas.clientHeight * 0.5 * k), 1, 1).data;
      if (a > 200 && Math.abs(r - 255) < 12 && Math.abs(g - 95) < 12 && Math.abs(b - 162) < 12) hits += 1;
    }
    return hits;
  });
  assert.ok(await pinkAlong() >= 9, `${label}: the visitor's stroke is on the poster`);
  const joined = await measure(page);
  assert.ok(joined.captionText.startsWith('You’re in.'), `${label}: the caption greets the visitor`);
  assert.ok(joined.captionText.includes('demo bots'), `${label}: the joined caption still says "demo bots"`);
  assert.deepEqual(joined.tags, BOT_TAGS);
  await finishRound(page, { step: 250 });
  await frame(page, 'r0-joined', viewport);
  await runUntil(page, notFading, { step: 50, what: 'the next round' });
  await page.clock.runFor(300);
  assert.ok(await pinkAlong() >= 9, `${label}: the visitor's stroke is still there in the next round`);
  assert.equal((await stageData(page)).round, 'mona-lisa');
  const later = await measure(page);
  assert.ok(later.captionText.startsWith('You’re in.') && later.captionText.includes('demo bots'), `${label}: the joined caption stays in a picture round`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: pause holds and resumes, a resize gesture replays once, the visitor's marker persists (items 10, 11, 8h, 9h)`);
}

// The finished round, for the human review (a separate load so nobody has drawn on it).
async function finishedFrame(base, viewport, seconds) {
  const run = await openPage({ viewport, base, scale: viewport.width < 600 ? 2 : 1 });
  await startRoundZero(run.page);
  await run.page.clock.runFor(Math.round(seconds * 1000) + 800);
  await leftClean(run.page, `${viewport.width}px finished frame`);
  await frame(run.page, 'r0-100', viewport);
  await healthy(run, `${viewport.width}px finished frame`, { pictures: true });
  await run.context.close();
}

// Item 4, second half: at 390 x 844 the primary button still ends above the fold.
async function foldCheck(base) {
  const run = await openPage({ viewport: { width: 390, height: 844 }, base, scale: 2 });
  await startRoundZero(run.page);
  const { button } = await measure(run.page);
  assert.ok(button.bottom <= 844, `390 x 844: the primary button ends at ${button.bottom.toFixed(2)} (at or above 844)`);
  await healthy(run, '390px');
  await run.context.close();
  pass(`390 x 844: primary button box ${button.top.toFixed(2)} to ${button.bottom.toFixed(2)}, above the fold (item 4)`);
}

// Item 15.
async function reducedMotion(base, viewport) {
  const label = `${viewport.width}px reduced motion`;
  const run = await openPage({ viewport, base, reducedMotion: 'reduce' });
  const { page } = run;
  await page.locator('.jam-poster-stage').waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
  await pauseClock(page);
  await runUntil(page, () => !document.querySelector('.jam-poster-stage').dataset.waiting, { step: 16, limit: 5000, what: 'the still poster' });
  const first = await canvasStats(page);
  assert.ok(first.share <= 0.04, `${label}: the still poster is finished (${(first.share * 100).toFixed(2)}% paper)`);
  await frame(page, 'still', viewport);
  for (let i = 0; i < 12; i += 1) await page.clock.runFor(10000);
  const data = await stageData(page);
  const seen = await measure(page);
  assert.equal(seen.still, 'true', `${label}: data-still`);
  assert.equal(seen.tags.length, 0, `${label}: no tags`);
  assert.equal(seen.pause, 0, `${label}: no pause button`);
  assert.equal(data.round, 'headline', `${label}: still the page headline after 120 s`);
  assert.equal(data.fading, undefined);
  assert.equal((await canvasStats(page)).hash, first.hash, `${label}: nothing moved in 120 s`);
  await healthy(run, label);
  await run.context.close();
  pass(`${label}: finished headline, no tags, no pause button, unchanged after 120 s (item 15)`);
}

// "Reduce motion" switched on while the poster paints, on the real clock: the
// finished page headline, at once. A faked clock that stands still hides the
// way this went wrong: Chromium sends no change event for a media query whose
// answer the page reads on every frame, so a poster that waited for the event
// stayed frozen half painted. Switched off again, the painting goes on.
// The page is left alone for a second after the switch: a question from here
// that needs the page's layout makes the browser work the change out early
// and send the event after all, and the check would pass on a poster that
// freezes for a real visitor.
async function motionLive(base, viewport) {
  const label = `${viewport.width}px reduced motion switched on while painting (real clock)`;
  const run = await openPage({ viewport, base, clock: false });
  const { page } = run;
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-stage')?.dataset.round && !document.querySelector('.jam-poster-stage').dataset.waiting, null, { timeout: 15000 });
  await new Promise(done => setTimeout(done, 2500));
  const before = await canvasStats(page);
  assert.ok(before.share > 0.15 && (await measure(page)).tags.length === 4, `${label}: the poster is being painted (${(before.share * 100).toFixed(0)}% paper left)`);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await new Promise(done => setTimeout(done, 1000));
  const calm = await measure(page);
  assert.equal(calm.still, 'true', `${label}: the still poster a second after the switch`);
  const still = await canvasStats(page);
  assert.equal((await stageData(page)).round, 'headline', `${label}: the page headline`);
  assert.deepEqual([calm.tags.length, calm.pause], [0, 0], `${label}: no tags and no pause button`);
  assert.ok(still.share <= 0.04, `${label}: the headline is finished (${(still.share * 100).toFixed(2)}% paper)`);
  await new Promise(done => setTimeout(done, 600));
  assert.equal((await canvasStats(page)).hash, still.hash, `${label}: nothing moves any more`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await new Promise(done => setTimeout(done, 1000));
  const moving = (await canvasStats(page)).hash;
  assert.ok((await measure(page)).tags.length === 4 && (await canvasStats(page)).share > 0.15, `${label}: the painting starts again within a second`);
  await waitReal(async () => (await canvasStats(page)).hash !== moving, `${label}: the painting to go on`, 3000);
  await healthy(run, label);
  await run.context.close();
  pass(`${label}: the finished headline within a second (${(before.share * 100).toFixed(0)}% of the paper was still bare), still for 0.6 s, painting again when motion comes back (item 15)`);
}

// Item 18.
async function curatorPreview(base, viewport) {
  const label = `${viewport.width}px Curator preview`;
  const run = await openPage({ viewport, base, path: '/admin/curator', admin: true });
  const { page } = run;
  await page.getByLabel('Headline', { exact: false }).waitFor();
  await page.locator('.curator-preview .jam-poster[data-still="true"]').first().waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.curator-preview .jam-poster-top').width > 100, null, { timeout: 15000 });
  await pauseClock(page);
  await runUntil(page, () => !document.querySelector('.curator-preview .jam-poster-stage').dataset.waiting, { step: 16, limit: 5000, what: 'the preview poster' });
  for (let i = 0; i < 6; i += 1) await page.clock.runFor(10000);
  const seen = await page.evaluate(() => ({
    posters: document.querySelectorAll('.curator-preview .jam-poster').length,
    still: document.querySelectorAll('.curator-preview .jam-poster[data-still="true"]').length,
    tags: document.querySelectorAll('.jam-poster-stage .jam-tag').length,
    tools: document.querySelectorAll('.jam-poster-tools').length,
    errors: document.querySelectorAll('.jam-poster-stage[data-error]').length,
    caption: document.querySelector('.curator-preview .jam-poster-caption').innerText,
  }));
  assert.ok(seen.posters >= 1 && seen.still === seen.posters, `${label}: the preview poster is still`);
  assert.equal(seen.tags, 0, `${label}: no tags`);
  assert.equal(seen.tools, 0, `${label}: no marker tools`);
  assert.equal(seen.errors, 0, `${label}: no data-error`);
  assert.ok(seen.caption.includes('demo bots'));
  // The editor names the preset for what it is now.
  const art = await page.getByLabel('Artwork preset').evaluate(select => ({ chosen: select.selectedOptions[0]?.textContent, all: [...select.options].map(option => option.textContent) }));
  assert.equal(art.chosen, 'Live poster', `${label}: the artwork preset reads "Live poster"`);
  assert.ok(!art.all.includes('Painting replay'), `${label}: the old option label is gone (${art.all.join(', ')})`);
  const stats = await canvasStats(page);
  assert.ok(stats.share <= 0.04, `${label}: the preview poster is finished (${(stats.share * 100).toFixed(2)}% paper)`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror`);
  assert.deepEqual(pictureRequests(run.seen), [], `${label}: no picture requests after 60 s`);
  await run.context.close();
  pass(`${label}: still poster, no tags, no picture requests after 60 s, the preset is called "Live poster" (item 18)`);
}

// Item 20: real clock, CPU slowed four times, three runs, the median counts.
// These are wall-clock times on whatever machine runs this, and other work on
// the machine only ever adds to them: a measurement over the budget is taken
// again (three runs each time, up to three times) before it counts as a
// failure, and every measurement is printed.
async function startUp(base, viewport) {
  const label = `${viewport.width}px start-up at 4x CPU throttle`;
  const measureOnce = async () => {
    const runs = [];
    for (let i = 0; i < 3; i += 1) {
      const run = await openPage({ viewport, base, clock: false, path: '/healthz' });
      const { page } = run;
      const session = await run.context.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__poster.movedAt > 0, null, { timeout: 30000 });
      const log = await page.evaluate(() => window.__poster);
      assert.ok(log.fontAt > 0 && log.movedAt >= log.fontAt, `${label}: the font was ready (${log.fontAt.toFixed(0)}) before the first cursor moved (${log.movedAt.toFixed(0)})`);
      const during = log.longtasks.filter(task => task.start >= log.fontAt && task.start <= log.movedAt);
      runs.push({
        delay: log.movedAt - log.fontAt,
        over50: during.filter(task => task.duration > 50).length,
        over100: during.filter(task => task.duration > 100).length,
        tasks: during.map(task => task.duration.toFixed(0)).join('+') || 'none',
        corner: log.corner,
      });
      await healthy(run, label);
      await run.context.close();
    }
    const median = key => runs.map(entry => entry[key]).sort((a, b) => a - b)[1];
    return {
      delay: median('delay'), over50: median('over50'), over100: median('over100'), corner: Math.max(...runs.map(entry => entry.corner)),
      summary: runs.map(entry => `${entry.delay.toFixed(0)} ms (long tasks: ${entry.tasks})`).join(', '),
    };
  };
  const within = seen => seen.delay <= 600 && seen.over50 <= 1 && seen.over100 === 0;
  const attempts = [];
  for (let attempt = 0; attempt < 3 && !(attempts.length && within(attempts[attempts.length - 1])); attempt += 1) {
    if (attempt) await new Promise(done => setTimeout(done, 5000));
    attempts.push(await measureOnce());
    // No tag is ever shown at the stage's corner, in any run of any measurement.
    assert.equal(attempts[attempts.length - 1].corner, 0, `${label}: no tag is ever visible at the stage's top-left corner`);
  }
  const last = attempts[attempts.length - 1];
  const summary = attempts.map(seen => seen.summary).join(' | then again: ');
  assert.ok(last.delay <= 600, `${label}: the first cursor moves ${last.delay.toFixed(0)} ms after the font is ready (at most 600): ${summary}`);
  assert.ok(last.over50 <= 1, `${label}: at most one task over 50 ms in that window: ${summary}`);
  assert.equal(last.over100, 0, `${label}: no task over 100 ms in that window: ${summary}`);
  pass(`${label}: ${summary}${attempts.length > 1 ? ` (measured ${attempts.length} times: the machine was busy)` : ''}; no tag at the corner (item 20)`);
}

// Failure mode: canvas read-back is blocked (strict privacy modes), so no
// letter outline can be read. Every letter gets the plain loop fallback.
async function readBackBlocked(base, viewport) {
  const label = `${viewport.width}px canvas read-back blocked`;
  const run = await openPage({
    viewport, base, reducedMotion: 'reduce',
    init: () => {
      // Only the poster's own scratch canvases are detached from the document.
      const original = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function getImageData(...args) {
        if (!this.canvas.isConnected) throw new DOMException('blocked', 'SecurityError');
        return original.apply(this, args);
      };
    },
  });
  const { page } = run;
  await page.locator('.jam-poster-stage').waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
  await pauseClock(page);
  await runUntil(page, () => !document.querySelector('.jam-poster-stage').dataset.waiting, { step: 16, limit: 5000, what: 'the still poster' });
  const stats = await canvasStats(page);
  assert.ok(stats.share <= 0.04, `${label}: the fallback still covers the letters (${(stats.share * 100).toFixed(2)}% paper)`);
  await frame(page, 'fallback', viewport);
  await healthy(run, label);
  await run.context.close();
  pass(`${label}: every letter filled by the loop fallback, ${(stats.share * 100).toFixed(2)}% paper left`);
}

// Failure mode: an exception inside the poster ends in a still poster and a
// marked stage, never in a page error.
async function safetyNet(base, viewport) {
  const label = `${viewport.width}px safety net`;
  // 1. The round cannot even be painted.
  let run = await openPage({
    viewport, base,
    init: () => { CanvasRenderingContext2D.prototype.strokeText = () => { throw new Error('test: strokeText fails'); }; },
  });
  await run.page.locator('.jam-poster-stage').waitFor();
  await run.page.waitForFunction(() => document.querySelector('.jam-poster-stage').dataset.error === 'true', null, { timeout: 15000 });
  let seen = await measure(run.page);
  assert.equal(seen.h1, 1, `${label}: the page is intact`);
  assert.ok(seen.button && seen.button.height > 0, `${label}: the primary button is there`);
  assert.ok((await tagSample(run.page)).every(tag => tag.opacity < 0.05 || tag.opacity === 1), `${label}: tags are hidden or fading out`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror when a round cannot start`);
  await run.context.close();

  // 2. Painting breaks in the middle of a round.
  run = await openPage({
    viewport, base,
    init: () => {
      const original = CanvasRenderingContext2D.prototype.stroke;
      CanvasRenderingContext2D.prototype.stroke = function stroke(...args) {
        if (window.__breakStroke) throw new Error('test: stroke fails');
        return original.apply(this, args);
      };
    },
  });
  await startRoundZero(run.page);
  await run.page.clock.runFor(2000);
  assert.equal((await stageData(run.page)).error, undefined);
  await run.page.evaluate(() => { window.__breakStroke = true; });
  await run.page.clock.runFor(200);
  assert.equal((await stageData(run.page)).error, 'true', `${label}: the stage is marked`);
  await run.page.evaluate(() => { window.__breakStroke = false; });
  const stopped = await canvasStats(run.page);
  await run.page.clock.runFor(2000);
  assert.equal((await canvasStats(run.page)).hash, stopped.hash, `${label}: the poster stops where it is`);
  assert.ok(stopped.share < 1, `${label}: what was painted stays`);
  await new Promise(done => setTimeout(done, 500)); // the tags' fade is a CSS transition: real time
  assert.ok((await tagSample(run.page)).every(tag => tag.opacity < 0.05), `${label}: tags are hidden`);
  seen = await measure(run.page);
  assert.equal(seen.h1, 1);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror when painting breaks`);
  await run.context.close();

  // 3. A picture round that cannot be started (here: the snail's line art
  // cannot be drawn). That picture is dropped for the page view, its round
  // shows the page headline, and the poster carries on.
  run = await openPage({
    viewport, base, scale: 2,
    init: () => {
      const original = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function drawImage(image, ...rest) {
        if (String(image?.src || '').includes('/media/poster/snail.webp')) throw new Error('test: the snail cannot be drawn');
        return original.call(this, image, ...rest);
      };
    },
  });
  await startRoundZero(run.page);
  const shown = await showRounds(run.page, 4, { 0: 'mona-lisa', 2: 'snail' });
  assert.deepEqual(shown, ['headline', 'mona-lisa', 'headline', 'headline'], `${label}: the snail's round shows a headline`);
  // The snail had arrived (the wait above); only a failed start takes a picture off the list again.
  assert.equal((await stageData(run.page)).pictures, 'mona-lisa', `${label}: the snail is no longer among the pictures`);
  assert.equal((await stageData(run.page)).error, undefined, `${label}: no data-error when a picture round cannot start`);
  await run.page.clock.runFor(3000);
  assert.ok((await canvasStats(run.page)).share < 0.99, `${label}: the page headline is painted in its place`);
  assert.equal((await measure(run.page)).captionText, `${NAMES} are demo bots painting this poster. Grab a marker and draw on it.`);
  const later = [(await toNextRound(run.page, { step: 1000 })).round, (await toNextRound(run.page, { load: 'whale', step: 1000 })).round, (await toNextRound(run.page, { step: 1000 })).round, (await toNextRound(run.page, { step: 1000 })).round];
  assert.deepEqual(later, ['headline', 'whale', 'headline', 'mona-lisa'], `${label}: the other pictures still play, the snail never again`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: a failing start and a failing frame both end in data-error, a still poster and no page error; a picture that cannot start is dropped and the poster carries on`);
}

// Item 17, first half: the operator switch reaches the served HTML. Returns
// the servers for the second half (what the poster then plays).
async function killSwitch(main) {
  // (The season override this script sets on every server is written on <html> too; it is not what is checked here.)
  const shell = text => text.replace(' data-season-override="off"', '');
  const html = async server => shell(await (await fetch(server.base + '/', { headers: { Accept: 'text/html' } })).text());
  const on = await html(main);
  assert.ok(/<html lang="en">/.test(on) && !on.includes('data-poster-pictures'), 'POSTER_PICTURES empty: no attribute on <html>');
  const off = await startServer('off', { POSTER_PICTURES: 'off' });
  assert.ok((await html(off)).includes('<html data-poster-pictures="off" lang="en">'), 'POSTER_PICTURES=off: the attribute is on <html>');
  // Every server-rendered page carries it, not only the homepage.
  for (const path of ['/gallery', '/draw', '/no-such-page']) {
    const page = shell(await (await fetch(off.base + path, { headers: { Accept: 'text/html' } })).text());
    assert.ok(page.includes('<html data-poster-pictures="off" lang="en">'), `POSTER_PICTURES=off: ${path} carries the attribute`);
  }
  const some = await startServer('some', { POSTER_PICTURES: 'Snail, whale' });
  assert.ok((await html(some)).includes('<html data-poster-pictures="snail,whale" lang="en">'), 'a list reaches <html> trimmed and lower-cased');
  const odd = await startServer('odd', { POSTER_PICTURES: '"><script>' });
  assert.ok((await html(odd)).includes('<html data-poster-pictures="off" lang="en">'), 'a value that cannot be read switches the pictures off');
  pass('kill switch: no attribute by default; "off", a list and an unreadable value reach <html> as off / the list / off (item 17, first half)');
  return { off, some };
}

// Items 8, 9, 11 and 12, in the Mona Lisa round: a resize replays the same
// picture, a resize gesture replays it once, the visitor's marker works on the
// picture, and every control can be tapped.
async function monaChecks(base, viewport) {
  const label = `${viewport.width}px Mona Lisa round`;
  const phone = viewport.width < 600;
  const run = await openPage({ viewport, base, scale: phone ? 2 : 1 });
  const { page } = run;
  await startRoundZero(page);
  const round = await toNextRound(page, { load: 'mona-lisa', step: 1000 });
  assert.equal(round.round, 'mona-lisa', `${label}: the round`);
  const total = PICTURE['mona-lisa'].seconds * 1000;
  const runTo = async (fraction) => {
    const ahead = round.startedAt + fraction * total - await now(page);
    assert.ok(ahead > 0, `${label}: ${fraction} of the round is still ahead`);
    await page.clock.runFor(Math.round(ahead));
  };

  // Item 8, at 45%: paused, a resize there and back gives the same picture.
  await runTo(0.45);
  await page.locator('.jam-pause').click();
  await page.clock.runFor(100);
  const held = await canvasStats(page);
  const before = await fillPixels(page);
  await resizeTo(page, viewport.width - 15, viewport.height);
  await page.clock.runFor(200);
  assert.equal((await stageData(page)).waiting, undefined, `${label}: the replay at the other width ran`);
  await resizeTo(page, viewport.width, viewport.height);
  await page.clock.runFor(200);
  assert.equal((await stageData(page)).waiting, undefined, `${label}: the replay ran`);
  assert.equal((await stageData(page)).round, 'mona-lisa', `${label}: the same round after the resize`);
  const replayed = await fillPixels(page);
  const share = differing(before, replayed);
  assert.ok(share <= 0.005, `${label}: after resizing there and back ${(share * 100).toFixed(3)}% of the fill canvas differs (at most 0.5%)`);
  await page.clock.runFor(3000);
  assert.equal(differing(replayed, await fillPixels(page)), 0, `${label}: nothing is painted while paused`);

  // Item 12 (phone): every control is inside the viewport and on top.
  let taps = '';
  if (phone) {
    const targets = await page.evaluate(() => [...document.querySelectorAll('.jam-ink, .jam-pause, .jam-caption-link')]
      .filter(node => getComputedStyle(node).visibility !== 'hidden')
      .map((node) => {
        const r = node.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { name: node.getAttribute('aria-label') || node.innerText, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, onTop: hit === node || node.contains(hit), inner: window.innerWidth, tall: window.innerHeight };
      }));
    const names = targets.map(target => target.name);
    for (const wanted of ['Black marker', 'Red marker', 'Blue marker', 'Pink marker', 'Resume the coloring demo']) assert.ok(names.includes(wanted), `${label}: the control "${wanted}" is there (${names.join(', ')})`);
    for (const target of targets) {
      assert.ok(target.left >= 0 && target.right <= target.inner, `${label}: "${target.name}" is inside the viewport width (${target.left.toFixed(1)} to ${target.right.toFixed(1)})`);
      assert.ok(target.top >= 0 && target.bottom <= target.tall && target.onTop, `${label}: "${target.name}" is on screen without scrolling and not covered by another element`);
      assert.ok(target.height >= 30 && target.width >= 30, `${label}: "${target.name}" is ${target.width.toFixed(0)} x ${target.height.toFixed(0)} px`);
    }
    taps = `, ${targets.length} controls can be tapped`;
  }

  await page.locator('.jam-pause').click();
  await page.clock.runFor(600);
  assert.notEqual((await canvasStats(page)).hash, held.hash, `${label}: painting resumes`);

  // Item 9, at 80%: one replay per resize gesture.
  await runTo(0.8);
  const gestureAt = await now(page);
  for (let i = 0; i < 8; i += 1) {
    await resizeTo(page, viewport.width - 4 - i * 3, viewport.height);
    await page.clock.runFor(16);
  }
  await page.clock.runFor(60); // 76 ms after the last change
  assert.equal((await stageData(page)).waiting, 'true', `${label}: the round is held while the width is still changing`);
  let box = await pictureBox(page, 'mona-lisa');
  let stats = await boxStats(page, box);
  assert.ok(isPaper(stats.centre) && stats.coloured < 0.01, `${label}: only the base (blank paper) is painted while it is held`);
  await page.clock.runFor(240); // 316 ms after the last change
  assert.equal((await stageData(page)).waiting, undefined, `${label}: the hold ends once the width is stable`);
  stats = await boxStats(page, box);
  assert.ok(stats.coloured >= 0.9, `${label}: the replay brings the picture back (${(stats.coloured * 100).toFixed(1)}% coloured, at least 90%)`);
  const replays = (await events(page)).filter(event => event.name === 'data-waiting' && event.value === null && event.t >= gestureAt).length;
  assert.equal(replays, 1, `${label}: eight width changes, one replay`);
  await resizeTo(page, viewport.width, viewport.height);
  await page.clock.runFor(400);

  // Item 11: the visitor's own marker, in pink, across the picture.
  await page.locator('.jam-ink[aria-label="Pink marker"]').click();
  box = await pictureBox(page, 'mona-lisa');
  const stage = (await measure(page)).stage;
  const y = box.y + box.h * 0.5;
  const from = box.x + box.w * 0.15;
  const to = box.x + box.w * 0.85;
  await page.mouse.move(stage.left + from, stage.top + y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(stage.left + from + ((to - from) * i) / 12, stage.top + y);
  await page.mouse.up();
  const pinkAlong = () => page.evaluate(({ from, to, y }) => {
    const canvas = document.querySelector('.jam-poster-top');
    const ctx = canvas.getContext('2d');
    const k = canvas.width / canvas.clientWidth;
    let hits = 0;
    for (let i = 0; i < 11; i += 1) {
      const x = from + (to - from) * (0.05 + i * 0.09);
      const [r, g, b, a] = ctx.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data;
      if (a > 200 && Math.abs(r - 255) < 12 && Math.abs(g - 95) < 12 && Math.abs(b - 162) < 12) hits += 1;
    }
    return hits;
  }, { from, to, y });
  assert.ok(await pinkAlong() >= 10, `${label}: the visitor's stroke is on the picture`);
  const joined = await measure(page);
  assert.equal(joined.captionText, 'You’re in. The other markers are demo bots. In a real room, your friends hold them.', `${label}: the joined caption`);
  assert.equal(joined.visibleParagraphs, 1);
  assert.deepEqual(joined.tags, BOT_TAGS);
  await page.clock.runFor(300);
  await frame(page, 'mona-joined', viewport);

  // Reduced motion switched on in the middle of the picture: the finished page
  // headline at once; switched off again, the picture round is taken up again.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // A frame of the painting poster runs before anything is looked at: the
  // poster must notice the change itself (see motionLive).
  await page.clock.runFor(100);
  await waitReal(async () => (await measure(page)).still === 'true', 'the still poster');
  const calm = await measure(page);
  assert.equal((await stageData(page)).round, 'headline', `${label}: reduced motion shows the page headline`);
  assert.deepEqual([calm.tags.length, calm.pause], [0, 0], `${label}: no tags and no pause button under reduced motion`);
  assert.ok((await canvasStats(page)).share <= 0.04, `${label}: the still headline is finished`);
  assert.ok(Math.abs(calm.stage.height - joined.stage.height) <= 0.5 && Math.abs(calm.caption.height - joined.caption.height) <= 0.5, `${label}: nothing moves when motion is switched off`);
  assert.ok(calm.captionText.includes('demo bots'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await waitReal(async () => (await measure(page)).still === '', 'motion to come back');
  await page.clock.runFor(1000);
  assert.equal((await stageData(page)).round, 'mona-lisa', `${label}: the picture round is taken up again`);
  assert.deepEqual((await measure(page)).tags, BOT_TAGS);
  const after = await toNextRound(page, { step: 1000 });
  assert.equal(after.round, 'headline');
  await page.clock.runFor(300);
  assert.ok(await pinkAlong() >= 10, `${label}: the visitor's stroke is still there in the next round`);
  assert.ok((await measure(page)).captionText.includes('demo bots'), `${label}: still "demo bots" in the next round`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: a resize replays the same picture (${(share * 100).toFixed(3)}% differs), a gesture replays once, the visitor's marker persists, reduced motion snaps to the still headline${taps} (items 8, 9, 11${phone ? ', 12' : ''})`);
}

// Runs `count` rounds from round 0 and returns what each one showed. `loads`
// gives, per round index, what a headline round is expected to fetch.
async function showRounds(page, count, loads = {}) {
  const shown = [(await stageData(page)).round];
  for (let i = 0; i + 1 < count; i += 1) shown.push((await toNextRound(page, { load: loads[i] || null, step: 1000 })).round);
  return shown;
}

// Item 13: a picture whose line art cannot be fetched is passed over, the next
// one is fetched in the same headline round, and after one retry it is dropped.
async function skipOnFailure(base, viewport) {
  const label = `${viewport.width}px snail line art unreachable`;
  let aborted = 0;
  const run = await openPage({
    viewport, base, scale: viewport.width < 600 ? 2 : 1,
    routes: context => context.route('**/media/poster/snail.webp', (route) => { aborted += 1; return route.abort(); }),
  });
  const { page } = run;
  await startRoundZero(page);
  const retried = async () => { await waitReal(() => aborted >= 2, 'the snail to be tried again'); await new Promise(done => setTimeout(done, 150)); };
  // Two full cycles: the whale arrives in the round the snail fails in; the snail's one retry is in round 4.
  const shown = await showRounds(page, 8, { 0: 'mona-lisa', 2: 'whale', 4: retried });
  assert.deepEqual(shown, ['headline', 'mona-lisa', 'headline', 'whale', 'headline', 'mona-lisa', 'headline', 'whale'], `${label}: the rounds`);
  await toNextRound(page, { step: 1000 });
  assert.equal(aborted, 2, `${label}: the snail was tried twice, then dropped`);
  assert.equal((await stageData(page)).pictures, 'mona-lisa whale');
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: ${shown.join(', ')}; two attempts, then dropped (item 13)`);
}

// Item 14: a plan that fails validation never plays.
async function brokenPlan(base, viewport) {
  const label = `${viewport.width}px broken Mona Lisa plan`;
  let served = 0;
  const run = await openPage({
    viewport, base, scale: viewport.width < 600 ? 2 : 1,
    routes: context => context.route('**/assets/monaLisa-*.js', (route) => {
      served += 1;
      return route.fulfill({ contentType: 'text/javascript', body: "export default { v: 1, id: 'mona-lisa', w: 672, h: 1000, inks: [], bots: [] };" });
    }),
  });
  const { page } = run;
  await startRoundZero(page);
  const shown = await showRounds(page, 6, { 0: 'snail', 2: 'whale' });
  assert.ok(served >= 1, `${label}: the broken plan was served`);
  assert.deepEqual(shown, ['headline', 'snail', 'headline', 'whale', 'headline', 'snail'], `${label}: the rounds`);
  assert.equal((await stageData(page)).pictures, 'snail whale');
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: ${shown.join(', ')}; the Mona Lisa never appears, no error (item 14)`);
}

// Failure mode: a plan that never arrives is given up after 12 s (of the
// page's clock), and the next picture is fetched at once.
async function loadTimeout(base, viewport) {
  const label = `${viewport.width}px picture that never arrives`;
  let asked = 0;
  const run = await openPage({
    viewport, base, scale: viewport.width < 600 ? 2 : 1,
    routes: context => context.route('**/assets/monaLisa-*.js', () => { asked += 1; }), // never answered
  });
  const { page } = run;
  await startRoundZero(page);
  for (let i = 0; i < 10; i += 1) await page.clock.runFor(500);
  await waitReal(() => asked >= 1, 'the Mona Lisa plan to be asked for');
  await new Promise(done => setTimeout(done, 300));
  assert.ok(!(await stageData(page)).pictures, `${label}: nothing has arrived after 5 s`);
  await page.clock.runFor(10500); // 15.5 s into the round: still short of the 12 s limit
  assert.ok(!(await stageData(page)).pictures, `${label}: the poster is still waiting before the limit`);
  await page.clock.runFor(1500); // past it
  await arrived(page, 'snail');
  const next = await toNextRound(page, { step: 1000 });
  assert.equal(next.round, 'snail', `${label}: the round after the page headline is the snail`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: given up after 12 s, the snail is fetched at once and plays first`);
}

// Item 4, at every width the caption was measured at before this feature: the
// caption box is exactly as tall as the default caption alone, so no hidden
// variant (a picture's, the joined one, the ones with a link) makes it grow.
async function captionHeights(base) {
  const baseline = { 320: 68.11, 360: 45.41, 375: 45.41, 390: 45.41, 430: 45.41, 768: 48.56, 1024: 48.56, 1280: 48.56, 1440: 48.56 };
  const seen = [];
  for (const [width, height] of [[320, 640], [360, 740], [375, 812], [390, 844], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1440, 900]]) {
    const run = await openPage({ viewport: { width, height }, base, clock: false });
    await run.page.locator('.jam-captions').waitFor();
    await run.page.waitForFunction(() => document.fonts.status === 'loaded' && document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
    const sizes = await run.page.evaluate(() => {
      const paragraphs = [...document.querySelectorAll('.jam-captions > p')];
      return {
        box: document.querySelector('.jam-captions').getBoundingClientRect().height,
        shown: paragraphs.filter(p => p.getAttribute('aria-hidden') !== 'true').map(p => p.getBoundingClientRect().height),
        all: paragraphs.map(p => ({ text: p.textContent, height: p.getBoundingClientRect().height })),
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    assert.equal(sizes.all.length, 8, `${width}px: every caption variant is rendered (${sizes.all.length})`);
    assert.equal(sizes.shown.length, 1, `${width}px: one caption is shown`);
    assert.ok(sizes.all.every(entry => entry.text.includes('demo bots')), `${width}px: every caption variant says "demo bots"`);
    // The variants share one grid cell, so the box is as tall as the tallest of them.
    assert.ok(Math.abs(sizes.box - baseline[width]) <= 0.5, `${width}px: the caption box is ${sizes.box} px tall, the baseline is ${baseline[width]}`);
    assert.ok(sizes.all.every(entry => Math.abs(entry.height - sizes.box) <= 0.5), `${width}px: every variant fills the same cell`);
    assert.ok(sizes.overflow <= 0, `${width}px: no horizontal overflow`);
    seen.push(`${width}: ${sizes.box.toFixed(2)}`);
    assert.deepEqual(run.seen.errors, []);
    await run.context.close();
  }
  pass(`caption box with all eight variants stacked is the baseline height at every width (${seen.join(', ')}) (item 4)`);
}

// Only headline rounds for two minutes, and nothing fetched for pictures.
async function headlinesOnly(base, viewport, label, init = null) {
  const run = await openPage({ viewport, base, scale: viewport.width < 600 ? 2 : 1, init });
  const { page } = run;
  await startRoundZero(page);
  for (let i = 0; i < 120; i += 1) await page.clock.runFor(1000);
  const rounds = await roundsSeen(page);
  assert.ok(rounds.length >= 4 && rounds.every(value => value === 'headline'), `${label}: only headline rounds in 120 s (${rounds.join(', ')})`);
  const data = await stageData(page);
  assert.ok(!data.pictures, `${label}: no picture arrived`);
  assert.ok((await measure(page)).captionText.includes('demo bots'));
  await healthy(run, label);
  await run.context.close();
  return rounds.length;
}

// Item 16.
async function saveData(base, viewport) {
  const label = `${viewport.width}px Save-Data`;
  const rounds = await headlinesOnly(base, viewport, label, () => {
    Object.defineProperty(Navigator.prototype, 'connection', { configurable: true, get: () => ({ saveData: true }) });
  });
  pass(`${label}: ${rounds} headline rounds in 120 s, no picture requests (item 16)`);
}

// Item 17, second half: what the poster does with the operator's switch.
async function switchedOff(off, some, viewport) {
  const label = `${viewport.width}px kill switch`;
  const rounds = await headlinesOnly(off.base, viewport, `${label} off`);
  const run = await openPage({ viewport, base: some.base, scale: viewport.width < 600 ? 2 : 1 });
  await startRoundZero(run.page);
  const shown = await showRounds(run.page, 4, { 0: 'snail', 2: 'whale' });
  assert.deepEqual(shown, ['headline', 'snail', 'headline', 'whale'], `${label}: with POSTER_PICTURES=snail,whale the first picture is the snail`);
  assert.ok(!pictureRequests(run.seen).some(url => url.includes('monaLisa')), `${label}: the Mona Lisa is never fetched`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: off gives ${rounds} headline rounds and no picture requests; "snail,whale" gives ${shown.join(', ')} (item 17)`);
}

// Item 23: the sheets on a tablet at 2x, where the line art is enlarged 1.6 times.
async function tabletFrames(some) {
  const label = '1024px tablet at 2x';
  const run = await openPage({ viewport: TABLET, base: some.base, scale: 2 });
  const { page } = run;
  await startRoundZero(page);
  const first = await measure(page);
  let next = await toNextRound(page, { load: 'snail', step: 1000 });
  for (const id of ['snail', 'whale']) {
    assert.equal(next.round, id, `${label}: the ${id} round`);
    const sheet = await pictureRound(run, TABLET, some.base, id, next.startedAt, first, { finished: `${id}-100-tablet` });
    assert.equal(sheet.done.light, 0, `${label}: only printed lines on the ${id}'s paper`);
    if (id === 'snail') { next = await intoNextRound(page); assert.equal(next.round, 'headline'); next = await toNextRound(page, { load: 'whale', step: 1000 }); }
  }
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: frames snail-100-tablet and whale-100-tablet saved (item 23)`);
}

// ---- the caption link (the link halves of items 6 and 12, and item 19) -----------

// A coloring library for the link checks: the real one when COLORING_DIR names
// it (it is only read), otherwise a stand-in made here from the committed line
// art that holds just the two sheets the poster shows.
async function libraryDir() {
  if (process.env.COLORING_DIR) return resolve(process.env.COLORING_DIR);
  const dir = join(scratch, 'library');
  await mkdir(join(dir, 'full'), { recursive: true });
  for (const entry of POSTER_PICTURES.filter(item => item.sheetId)) {
    const art = await readFile(join(root, 'public', entry.art));
    await sharp(art).resize(1080, 1400, { fit: 'fill' }).flatten({ background: '#ffffff' }).png().toFile(join(dir, 'full', entry.sheetId + '.png'));
  }
  return dir;
}
const sheetPath = id => `/coloring-sheets/full/${id}.png?v=2`;
const sheetCalls = run => run.seen.calls.filter(call => call.split(' ')[1].startsWith('/coloring-sheets/'));
const visibleLinks = page => page.evaluate(() => [...document.querySelectorAll('.jam-caption-link')].filter(node => getComputedStyle(node).visibility !== 'hidden').length);
const oneLine = text => text.replace(/\s+/g, ' ').trim();

// The share of the studio's canvas that is near black: a coloring sheet's lines are.
const studioDark = page => page.evaluate(() => {
  const source = document.querySelector('.display-canvas');
  const copy = document.createElement('canvas');
  copy.width = source.width;
  copy.height = source.height;
  const ctx = copy.getContext('2d');
  ctx.drawImage(source, 0, 0);
  const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] < 90 && data[i + 1] < 90 && data[i + 2] < 90) dark += 1;
  return dark / (data.length / 4);
});

// The link under a coloring page, on a server whose library holds the sheets
// (POSTER_PICTURES=snail,whale, so the snail is the first picture): it is
// there, it can be tapped, it survives the visitor joining, it is gone on a
// headline, and a click opens the sheet in the studio without a reload.
async function sheetLinks(library, viewport) {
  const label = `${viewport.width}px caption link`;
  const phone = viewport.width < 600;
  const { base } = library;
  const run = await openPage({ viewport, base, scale: phone ? 2 : 1 });
  const { page } = run;
  await startRoundZero(page);
  const first = await measure(page);
  assert.equal(await visibleLinks(page), 0, `${label}: no link on the page headline`);
  const sameBox = (seen, when) => {
    assert.ok(Math.abs(seen.stage.height - first.stage.height) <= 0.5 && Math.abs(seen.caption.height - first.caption.height) <= 0.5 && Math.abs(seen.paragraph - first.paragraph) <= 0.5,
      `${label}: ${when}, the stage and the caption box are round 0's (${seen.stage.height} / ${seen.caption.height} / ${seen.paragraph})`);
    assert.equal(seen.visibleParagraphs, 1, `${label}: ${when}, one caption is shown`);
    assert.ok(seen.overflow <= 0, `${label}: ${when}, no horizontal overflow`);
  };

  // Item 6 with the real sheet reachable: the whole snail round.
  let next = await toNextRound(page, { load: 'snail', step: 1000 });
  assert.equal(next.round, 'snail', `${label}: the first picture`);
  assert.deepEqual(sheetCalls(run), ['HEAD ' + sheetPath(PICTURE.snail.sheetId)], `${label}: the sheet was asked about once, with HEAD, and not fetched`);
  const snail = await pictureRound(run, viewport, base, 'snail', next.startedAt, first, { finished: 'snail-100-link' });
  assert.equal(snail.done.light, 0, `${label}: only printed lines on the paper`);
  next = await intoNextRound(page);
  assert.equal(next.round, 'headline');
  assert.equal(await visibleLinks(page), 0, `${label}: no link on a headline`);
  next = await toNextRound(page, { load: 'whale', step: 1000 });
  assert.equal(next.round, 'whale', `${label}: the second picture`);
  const whale = PICTURE.whale;
  assert.deepEqual(await captionLink(page), { href: '/draw?sheet=' + whale.sheetId, text: 'Color this whale yourself ↗' }, `${label}: the whale's link`);
  sameBox(await measure(page), 'with the whale\'s link');

  // Item 12: the link can be tapped (on a phone, without scrolling).
  const target = await page.evaluate(() => {
    const node = [...document.querySelectorAll('.jam-caption-link')].find(link => getComputedStyle(link).visibility !== 'hidden');
    const r = node.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height, onTop: hit === node || node.contains(hit), inner: window.innerWidth, tall: window.innerHeight };
  });
  assert.ok(target.left >= 0 && target.right <= target.inner, `${label}: the link is inside the viewport width (${target.left.toFixed(1)} to ${target.right.toFixed(1)})`);
  assert.ok(target.top >= 0 && target.bottom <= target.tall && target.onTop, `${label}: the link is on screen without scrolling and not covered (${target.top.toFixed(1)} to ${target.bottom.toFixed(1)} of ${target.tall})`);
  assert.ok(target.height >= 30 && target.width >= 30, `${label}: the link is ${target.width.toFixed(0)} x ${target.height.toFixed(0)} px`);

  // The visitor joins in on the page: the caption keeps the link and its words.
  await page.clock.runFor(1500);
  const box = await pictureBox(page, 'whale');
  const y = first.stage.top + box.y + box.h * 0.3;
  await page.mouse.move(first.stage.left + box.x + box.w * 0.2, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(first.stage.left + box.x + box.w * (0.2 + 0.075 * i), y);
  await page.mouse.up();
  let joined = await measure(page);
  assert.equal(oneLine(joined.captionText), 'You’re in. The other markers are demo bots. Color this whale yourself ↗', `${label}: the joined caption on a sheet`);
  sameBox(joined, 'after joining');
  assert.equal(await visibleLinks(page), 1, `${label}: one link can be reached, the hidden ones cannot`);
  await frame(page, 'whale-joined-link', viewport);

  // The next headline has no link; the snail comes round again with its own.
  next = await toNextRound(page, { step: 1000 });
  assert.equal(next.round, 'headline');
  joined = await measure(page);
  assert.equal(joined.captionText, 'You’re in. The other markers are demo bots. In a real room, your friends hold them.', `${label}: the joined caption on a headline`);
  assert.equal(await visibleLinks(page), 0, `${label}: no link on a headline after joining`);
  sameBox(joined, 'on the headline after joining');
  next = await toNextRound(page, { step: 1000 });
  assert.equal(next.round, 'snail', `${label}: the snail again`);
  const snailHref = '/draw?sheet=' + PICTURE.snail.sheetId;
  assert.deepEqual(await captionLink(page), { href: snailHref, text: 'Color this snail yourself ↗' }, `${label}: the snail's link after joining`);
  assert.deepEqual(sheetCalls(run).sort(), ['HEAD ' + sheetPath(PICTURE.snail.sheetId), 'HEAD ' + sheetPath(whale.sheetId)].sort(), `${label}: each sheet was asked about once and never fetched by the homepage`);
  await healthy(run, label, { pictures: true });

  // Item 19, second half: a plain click stays in the app and opens that sheet.
  await page.evaluate(() => { window.__stayed = true; });
  await page.locator('.jam-caption-link').filter({ visible: true }).click();
  await page.clock.resume();
  await page.waitForURL(base + snailHref, { timeout: 15000 });
  await page.locator('.display-canvas').waitFor({ timeout: 30000 });
  await waitReal(async () => run.seen.calls.includes('GET ' + sheetPath(PICTURE.snail.sheetId)), 'the studio to fetch the sheet');
  await waitReal(async () => (await studioDark(page)) > 0.005, 'the sheet to be on the studio canvas');
  assert.equal(await page.evaluate(() => window.__stayed), true, `${label}: the click did not reload the page`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror in the studio`);
  await run.context.close();
  pass(`${label}: the snail round with its link (${snail.seconds.toFixed(1)} s), a ${target.width.toFixed(0)} x ${target.height.toFixed(0)} px tap target, the joined caption keeps the link and "demo bots", none on a headline, and a click opens the sheet in the studio without a reload (items 6, 12, 19)`);
}

// Item 19, first half: the address itself. Only the poster's own two sheets
// open; anything else in ?sheet= is ignored and nothing is fetched for it.
async function deepLinks(library, main) {
  const label = '375px /draw?sheet=';
  const open = async (base, path) => {
    const run = await openPage({ viewport: PHONE, base, path, scale: 2, clock: false });
    await run.page.locator('.display-canvas').waitFor({ timeout: 30000 });
    return run;
  };
  const rest = ms => new Promise(done => setTimeout(done, ms));
  const plain = await open(library.base, '/draw');
  await rest(1500);
  const blank = await studioDark(plain.page);
  assert.deepEqual(sheetCalls(plain), [], `${label}: /draw alone fetches no sheet`);
  assert.deepEqual(plain.seen.errors, [], `${label}: /draw alone has no pageerror`);
  await plain.context.close();

  for (const entry of POSTER_PICTURES.filter(item => item.sheetId)) {
    const run = await open(library.base, '/draw?sheet=' + entry.sheetId);
    await waitReal(async () => run.seen.calls.includes('GET ' + sheetPath(entry.sheetId)), `the studio to fetch the ${entry.noun}`);
    await waitReal(async () => (await studioDark(run.page)) > blank + 0.005, `the ${entry.noun} to be on the studio canvas`);
    await rest(500);
    assert.deepEqual(sheetCalls(run), ['GET ' + sheetPath(entry.sheetId)], `${label}: exactly that sheet is fetched`);
    assert.deepEqual(run.seen.errors, [], `${label}: no pageerror with the ${entry.noun}`);
    const overflow = await run.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${label}: no horizontal overflow with the ${entry.noun}`);
    await run.page.screenshot({ path: join(shots, `draw-sheet-${entry.noun}-375.png`) });
    await run.context.close();
  }
  assert.equal(POSTER_SHEET_IDS.length, 2);

  const ignored = ['some-other-sheet', '../x', '..%2Fx', POSTER_SHEET_IDS[0] + '/', POSTER_SHEET_IDS[0].toUpperCase(), 'lib:' + POSTER_SHEET_IDS[0], ''];
  for (const value of ignored) {
    const run = await open(library.base, '/draw?sheet=' + value);
    await rest(1500);
    assert.deepEqual(sheetCalls(run), [], `${label}: "${value}" fetches nothing under /coloring-sheets/`);
    assert.ok(Math.abs((await studioDark(run.page)) - blank) < 0.002, `${label}: "${value}" leaves the canvas as /draw alone does`);
    assert.deepEqual(run.seen.errors, [], `${label}: no pageerror with "${value}"`);
    await run.context.close();
  }

  // A server with no library never offers the link, but a typed address must still open the studio.
  const bare = await open(main.base, '/draw?sheet=' + POSTER_SHEET_IDS[0]);
  await waitReal(async () => bare.seen.calls.includes('GET ' + sheetPath(POSTER_SHEET_IDS[0])), 'the studio to ask for the sheet');
  await rest(1000);
  assert.deepEqual(bare.seen.errors, [], `${label}: no pageerror when the library is not there`);
  assert.ok(Math.abs((await studioDark(bare.page)) - blank) < 0.002, `${label}: a missing sheet leaves a plain canvas`);
  await bare.page.screenshot({ path: join(shots, 'draw-sheet-missing-375.png') });
  await bare.context.close();
  pass(`${label}: the two poster sheets open on the private canvas; ${ignored.length} other values are ignored and fetch nothing; a missing library leaves a plain studio (item 19)`);
}

// The question "is the real sheet there?" has its own rules: one that is never
// answered is given up after 4 s of the page's clock and the round plays
// without a link, and a 200 that is not an image (a host that answers every
// path with its page shell) is not a sheet.
async function probeRules(library) {
  const label = '375px sheet probe';
  const plainCaption = `${NAMES} are demo bots coloring one of our pages. Grab a marker and join in.`;
  let asked = 0;
  let run = await openPage({ viewport: PHONE, base: library.base, scale: 2, routes: context => context.route('**/coloring-sheets/full/**', () => { asked += 1; }) });
  await startRoundZero(run.page);
  let askedAt = 0;
  let arrivedAt = 0;
  for (let spent = 0; spent < 20000 && !arrivedAt; spent += 250) {
    await run.page.clock.runFor(250);
    await new Promise(done => setTimeout(done, 80)); // real time, for the plan and the line art
    if (asked && !askedAt) askedAt = await now(run.page);
    if (((await stageData(run.page)).pictures || '').split(' ').includes('snail')) arrivedAt = await now(run.page);
  }
  assert.equal(asked, 1, `${label}: the sheet was asked about once`);
  const waited = arrivedAt - askedAt;
  assert.ok(arrivedAt > 0 && waited >= 3400 && waited <= 4600, `${label}: an unanswered question is given up after about 4 s (${waited.toFixed(0)} ms), long before the picture's own 12 s`);
  let next = await toNextRound(run.page, { step: 1000 });
  assert.equal(next.round, 'snail', `${label}: the picture still plays`);
  assert.equal(await visibleLinks(run.page), 0, `${label}: no link when the question was never answered`);
  assert.equal((await measure(run.page)).captionText, plainCaption, `${label}: the caption without a link`);
  await healthy(run, label, { pictures: true });
  await run.context.close();

  run = await openPage({
    viewport: PHONE, base: library.base, scale: 2,
    routes: context => context.route('**/coloring-sheets/full/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>shell</title>' })),
  });
  await startRoundZero(run.page);
  next = await toNextRound(run.page, { load: 'snail', step: 1000 });
  assert.equal(next.round, 'snail', `${label}: the picture plays`);
  assert.equal(await visibleLinks(run.page), 0, `${label}: no link when the answer is a 200 that is not an image`);
  assert.equal((await measure(run.page)).captionText, plainCaption, `${label}: the caption without a link`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: an unanswered question is dropped after ${(waited / 1000).toFixed(1)} s and a 200 that is not an image is not a sheet; both rounds play without a link`);
}

// Off-screen pausing: the poster stops while it is out of view and goes on
// when it is back. The browser can report "left" and "came back" in one call
// (a quick scroll, a viewport that bounces); the poster must then be painting.
async function offScreen(base) {
  const label = '375px off screen';
  const run = await openPage({
    viewport: PHONE, base, scale: 2,
    init: () => {
      const Native = window.IntersectionObserver;
      window.__watchers = [];
      window.IntersectionObserver = class extends Native {
        constructor(callback, options) { super(callback, options); this.told = callback; }
        observe(target) { super.observe(target); if (target.classList?.contains('jam-poster-stage')) window.__watchers.push(this.told); }
      };
    },
  });
  const { page } = run;
  await startRoundZero(page);
  await page.clock.runFor(2000);
  const tell = states => page.evaluate((list) => {
    const stage = document.querySelector('.jam-poster-stage');
    for (const callback of window.__watchers) callback(list.map(isIntersecting => ({ isIntersecting, target: stage })));
  }, states);
  const paints = async () => {
    const before = (await canvasStats(page)).hash;
    await page.clock.runFor(1500);
    return (await canvasStats(page)).hash !== before;
  };
  assert.ok(await page.evaluate(() => window.__watchers.length) >= 1, `${label}: the poster watches whether it is in view`);
  assert.ok(await paints(), `${label}: painting while in view`);
  await tell([false]);
  assert.ok(!(await paints()), `${label}: nothing is painted while the poster is out of view`);
  await tell([true]);
  assert.ok(await paints(), `${label}: painting goes on when it is back`);
  await tell([false, true]);
  assert.ok(await paints(), `${label}: out and back in one report leaves it painting`);
  await tell([true, false]);
  assert.ok(!(await paints()), `${label}: back and out in one report leaves it stopped`);
  await tell([true]);
  assert.ok(await paints(), `${label}: and it goes on again`);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: the poster stops out of view and goes on in view, also when both changes arrive in one report`);
}

// ---- Curator content (items 21 and 22) -------------------------------------------

async function publishHome(server, change) {
  const headers = { 'x-admin-key': adminKey, 'Content-Type': 'application/json' };
  const route = server.base + '/api/admin/curator/pages/home';
  const current = await (await fetch(server.base + '/api/admin/curator', { headers })).json();
  const content = { ...getCuratorDefaults('home'), ...change };
  const saved = await fetch(route, { method: 'PUT', headers, body: JSON.stringify({ revision: current.revision, content }) });
  assert.equal(saved.status, 200, `the Curator draft was saved (${JSON.stringify(change)})`);
  const published = await fetch(route + '/publish', { method: 'POST', headers, body: JSON.stringify({ revision: (await saved.json()).revision }) });
  assert.equal(published.status, 200, 'the Curator draft was published');
}

// Item 21: the longest title the Curator accepts, and a one-word title.
async function curatorTitles(server) {
  const long = ['Draw 123 things with us, friends & more!', 'What\'s next? Paint, doodle, color & mix.', 'Bring 4 markers, 2 pals & 1 big idea!!'];
  assert.ok(long.every(line => line.length <= 40) && long[0].length === 40 && long.join('\n').length === 120, 'the longest valid title: three lines, 120 characters');
  await publishHome(server, { title: long.join('\n') });
  for (const viewport of SIZES) {
    const label = `${viewport.width}px longest Curator title`;
    const run = await openPage({ viewport, base: server.base, scale: viewport.width < 600 ? 2 : 1 });
    const { page } = run;
    await startRoundZero(page);
    const first = await measure(page);
    assert.ok(first.overflow <= 0, `${label}: no horizontal overflow`);
    const heights = [first.stage.height];
    const shown = ['headline'];
    let played = 'skipped';
    for (let i = 0; i < 2; i += 1) {
      const next = await toNextRound(page, { load: i === 0 ? 'mona-lisa' : null, step: 1000, limit: 300000 });
      await page.clock.runFor(500);
      const seen = await measure(page);
      heights.push(seen.stage.height);
      shown.push(next.round);
      assert.ok(seen.overflow <= 0, `${label}: no horizontal overflow in round ${i + 1}`);
      assert.ok(Math.abs(seen.caption.height - first.caption.height) <= 0.5, `${label}: caption box unchanged in round ${i + 1}`);
      if (next.round !== 'headline') {
        const box = await pictureBox(page, next.round);
        assert.ok(box && box.h >= 150 && box.w >= 100, `${label}: the picture that plays has a box of at least 150 px`);
        played = `${next.round} in a ${box.w.toFixed(0)} x ${box.h.toFixed(0)} box`;
      }
    }
    assert.ok(heights.every(height => Math.abs(height - heights[0]) <= 0.5), `${label}: the stage height is the same in rounds 0, 1 and 2 (${heights.join(', ')})`);
    if (played === 'skipped') assert.deepEqual(shown, ['headline', 'headline', 'headline'], `${label}: a skipped picture slot goes straight to the next headline`);
    await healthy(run, label, { pictures: true });
    await run.context.close();

    const still = await openPage({ viewport, base: server.base, reducedMotion: 'reduce' });
    await still.page.locator('.jam-poster-stage').waitFor();
    await still.page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
    await pauseClock(still.page);
    await runUntil(still.page, () => !document.querySelector('.jam-poster-stage').dataset.waiting, { step: 16, limit: 8000, what: 'the still poster' });
    const stats = await canvasStats(still.page);
    assert.ok(stats.share <= 0.06, `${label}: under reduced motion ${(stats.share * 100).toFixed(2)}% of the letter interiors are uncovered (at most 6%)`);
    await frame(still.page, 'long-title-still', viewport);
    await healthy(still, label);
    await still.context.close();
    pass(`${label}: stage ${heights[0]} px in rounds 0, 1 and 2, no overflow, picture slot ${played}; still poster ${(stats.share * 100).toFixed(2)}% uncovered (item 21)`);
  }

  // A one-word title on a phone: the stage is too low for any picture.
  await publishHome(server, { title: 'Draw.' });
  const label = '375px one-word Curator title';
  const run = await openPage({ viewport: PHONE, base: server.base, scale: 2 });
  await startRoundZero(run.page);
  const height = (await measure(run.page)).stage.height;
  // The pictures are still fetched (their turn comes if the stage ever grows).
  const shown = await showRounds(run.page, 6, { 0: 'mona-lisa' });
  assert.ok(shown.every(value => value === 'headline'), `${label}: no picture round ever plays (${shown.join(', ')})`);
  const last = await measure(run.page);
  assert.equal(last.stage.height, height, `${label}: the stage keeps its height`);
  assert.ok(last.overflow <= 0);
  await healthy(run, label, { pictures: true });
  await run.context.close();
  pass(`${label}: stage ${height} px, six headline rounds, no picture round (item 21)`);

  // The same title on a desktop has room for a picture. Narrowed to a phone in
  // the middle of the picture, the rest of the round shows the page headline;
  // widened again, the picture is back.
  const wide = await openPage({ viewport: DESK, base: server.base });
  await startRoundZero(wide.page);
  const next = await toNextRound(wide.page, { load: 'mona-lisa', step: 1000 });
  assert.equal(next.round, 'mona-lisa', '1280px one-word title: the Mona Lisa has room');
  const tall = (await measure(wide.page)).stage.height;
  await wide.page.clock.runFor(8000);
  await resizeTo(wide.page, PHONE.width, PHONE.height);
  await wide.page.clock.runFor(300);
  const small = await stageData(wide.page);
  assert.deepEqual([small.round, small.waiting, small.error], ['headline', undefined, undefined], 'narrowed mid-picture: the page headline, no error');
  assert.ok((await canvasStats(wide.page)).share < 0.9, 'narrowed mid-picture: the page headline is replayed to the same moment');
  assert.ok((await measure(wide.page)).captionText.includes('painting this poster'), 'narrowed mid-picture: the headline caption');
  await resizeTo(wide.page, DESK.width, DESK.height);
  await wide.page.clock.runFor(300);
  assert.equal((await stageData(wide.page)).round, 'mona-lisa', 'widened again: the same picture round');
  assert.equal((await measure(wide.page)).stage.height, tall);
  const back = await boxStats(wide.page, await pictureBox(wide.page, 'mona-lisa'));
  assert.ok(back.coloured > 0.3, `widened again: the picture is replayed (${(back.coloured * 100).toFixed(0)}% coloured)`);
  assert.equal((await toNextRound(wide.page, { step: 1000 })).round, 'headline');
  await healthy(wide, 'one-word title, resized', { pictures: true });
  await wide.context.close();
  pass(`one-word Curator title at 1280: the Mona Lisa plays in a ${tall} px stage; narrowed to a phone mid-round it gives way to the page headline, and comes back when widened`);

  // A title in other scripts. A joined, right-to-left row (Arabic) is printed
  // as one piece, so it cannot be coloured letter by letter: it is coloured in
  // plain boxes, and must come out as covered as any other row.
  await publishHome(server, { title: 'عربي رسم\n日本語 テスト\nПривет мир' });
  for (const viewport of SIZES) {
    const where = `${viewport.width}px Curator title in three scripts`;
    const still = await openPage({ viewport, base: server.base, reducedMotion: 'reduce' });
    await still.page.locator('.jam-poster-stage').waitFor();
    await still.page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
    await pauseClock(still.page);
    await runUntil(still.page, () => !document.querySelector('.jam-poster-stage').dataset.waiting, { step: 16, limit: 8000, what: 'the still poster' });
    const stats = await canvasStats(still.page);
    assert.ok(stats.share <= 0.03, `${where}: under reduced motion ${(stats.share * 100).toFixed(2)}% of the letter interiors are uncovered (at most 3%)`);
    assert.ok((await measure(still.page)).overflow <= 0, `${where}: no horizontal overflow`);
    await frame(still.page, 'scripts-title-still', viewport);
    await healthy(still, where);
    await still.context.close();
    pass(`${where}: still poster ${(stats.share * 100).toFixed(2)}% uncovered`);
  }
  await publishHome(server, {});
}

// Item 22: the picture on every Curator palette (frames for the human review).
async function curatorPalettes(server) {
  for (const palette of ['paper', 'acid', 'vermilion']) {
    await publishHome(server, { palette });
    for (const viewport of SIZES) {
      const label = `${viewport.width}px palette ${palette}`;
      const run = await openPage({ viewport, base: server.base, scale: viewport.width < 600 ? 2 : 1 });
      const { page } = run;
      await startRoundZero(page);
      assert.equal(await page.locator('.jam-masthead').getAttribute('data-palette'), palette, `${label}: the masthead has the palette`);
      const next = await toNextRound(page, { load: 'mona-lisa', step: 1000 });
      assert.equal(next.round, 'mona-lisa');
      await page.clock.runFor(PICTURE['mona-lisa'].seconds * 600);
      await frame(page, `palette-${palette}`, viewport);
      // The keyline is drawn in ink on the top canvas, all the way round the paper.
      const box = await pictureBox(page, 'mona-lisa');
      const ring = await page.evaluate(({ x, y, w, h }) => {
        const canvas = document.querySelector('.jam-poster-top');
        const ctx = canvas.getContext('2d');
        const k = canvas.width / canvas.clientWidth;
        const dark = (px, py) => { const [r, g, b, a] = ctx.getImageData(Math.floor(px * k), Math.floor(py * k), 1, 1).data; return a > 120 && r < 90 && g < 90 && b < 90; };
        let hits = 0;
        for (let i = 1; i < 10; i += 1) {
          if (dark(x + (w * i) / 10, y)) hits += 1;
          if (dark(x + (w * i) / 10, y + h)) hits += 1;
          if (dark(x, y + (h * i) / 10)) hits += 1;
          if (dark(x + w, y + (h * i) / 10)) hits += 1;
        }
        return hits;
      }, box);
      assert.ok(ring >= 30, `${label}: the keyline runs round the paper (${ring} of 36 points)`);
      const shadow = await page.evaluate(() => getComputedStyle(document.querySelector('.jam-poster-fill')).filter);
      assert.ok(/drop-shadow/.test(shadow), `${label}: the paper has the print shadow`);
      await healthy(run, label, { pictures: true });
      await run.context.close();
    }
    pass(`palette ${palette}: frames palette-${palette}-375 and palette-${palette}-1280 saved, keyline and shadow present (item 22)`);
  }
  await publishHome(server, {});
}

// ---- run -----------------------------------------------------------------------

try {
  const main = await startServer('main', {}, Number(process.env.POSTER_VERIFY_PORT || 0));
  // In season, the checks about the Mona Lisa as the first picture run with the tree left out by the operator list.
  const SEASON_LIST = { POSTER_PICTURES: 'mona-lisa,snail,whale' };
  const pics = HOLIDAY && wanted(8, 9, 10, 11, 12, 13, 14, '8h', '9h', 'mona', 'fallback', 'safety', 'timeout') ? (await startServer('season-list', SEASON_LIST)).base : main.base;
  const { base } = main;
  browser = await chromium.launch();
  const timing = {};
  for (const viewport of SIZES) {
    if (wanted(1, 2, 3, 4, 5, 6, 7, 'tour')) timing[viewport.width] = (await tour(base, viewport)).seconds;
  }
  if (wanted(4)) await foldCheck(base);
  if (wanted(4, 'captions')) await captionHeights(base);
  for (const viewport of SIZES) {
    const seconds = timing[viewport.width] || 19;
    if (wanted(10, 11, '8h', '9h')) await midRound(pics, viewport, seconds);
    if (wanted(8, 9, 11, 12, 'mona')) await monaChecks(pics, viewport);
    if (wanted(3, 'frames')) await finishedFrame(base, viewport, seconds);
    if (wanted(13)) await skipOnFailure(pics, viewport);
    if (wanted(14)) await brokenPlan(pics, viewport);
    if (wanted(15)) await reducedMotion(base, viewport);
    if (wanted(15, 'calm')) await motionLive(base, viewport);
    if (wanted(16)) await saveData(base, viewport);
    if (wanted(18)) await curatorPreview(base, viewport);
    if (wanted(20)) await startUp(base, viewport);
  }
  if (wanted('fallback')) await readBackBlocked(pics, PHONE);
  if (wanted('safety')) await safetyNet(pics, PHONE);
  if (wanted('timeout')) await loadTimeout(pics, PHONE);
  if (wanted('visible')) await offScreen(base);
  if (wanted(17, 23)) {
    const { off, some } = await killSwitch(main);
    if (wanted(17)) for (const viewport of SIZES) await switchedOff(off, some, viewport);
    if (wanted(23)) await tabletFrames(some);
  }
  if (wanted(6, 12, 19, 'link', 'probe')) {
    const library = await startServer('library', { POSTER_PICTURES: 'snail,whale', COLORING_DIR: await libraryDir() });
    if (wanted(6, 12, 'link')) for (const viewport of SIZES) await sheetLinks(library, viewport);
    if (wanted(19, 'link')) await deepLinks(library, main);
    if (wanted('probe')) await probeRules(library);
  }
  if (wanted(21, 22)) {
    const curator = await startServer('curator', HOLIDAY ? SEASON_LIST : {});
    if (wanted(21)) await curatorTitles(curator);
    if (wanted(22)) await curatorPalettes(curator);
  }
  console.log(`\n${results.length} checks passed. Frames for review: ${shots}`);
} catch (error) {
  console.error('\nFAIL ' + (error?.stack || error));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stopServers();
}
