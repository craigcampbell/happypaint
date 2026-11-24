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
//
// Nothing leaves this machine: every request that is not for the test server
// is aborted. The admin key is generated in memory for the Curator check.
//
// The item numbers are those of the feature's browser checklist. Covered so
// far (the headline rounds): 1, 2, 3, 4, 7, 10, 11, 15, 17 (the attribute in
// the served HTML), 18 and 20, plus the resize rules on a headline round (8h,
// 9h) and two failure modes (ONLY=fallback, ONLY=safety). Picture rounds add
// theirs as they land.
/* eslint-env browser */ // the functions handed to the page run in the browser
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const scratch = await mkdtemp(join(tmpdir(), 'poster-verify-'));
const shots = process.env.SHOTS ? resolve(process.env.SHOTS) : join(scratch, 'frames');
await mkdir(shots, { recursive: true });
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map(item => item.trim())) : null;
const wanted = (...items) => !only || items.some(item => only.has(String(item)));
const adminKey = randomBytes(24).toString('hex');

const HOLD_MS = 9000;
const PHONE = { width: 375, height: 812 };
const DESK = { width: 1280, height: 800 };
const SIZES = [PHONE, DESK];
const BOT_TAGS = ['Pip the bot', 'Fern the bot', 'Momo the bot', 'Zed the bot'];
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
    try { if ((await fetch(base + '/healthz')).ok) return entry; } catch { /* starting */ }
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
  const log = { events: [], longtasks: [], fontAt: 0, placedAt: 0, movedAt: 0, corner: 0 };
  window.__poster = log;
  const tagsPlaced = () => { const tags = [...document.querySelectorAll('.jam-tag')]; return tags.length > 0 && tags.every(tag => tag.style.transform); };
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
          const tags = added.matches('.jam-tag') ? [added] : [...added.querySelectorAll('.jam-tag')];
          for (const tag of tags) if (!tag.style.transform && tag.closest('.jam-poster-stage')?.dataset.waiting !== 'true') log.corner += 1;
        }
      } else if (node.classList.contains('jam-poster-stage')) {
        const value = node.getAttribute(record.attributeName);
        log.events.push({ t, name: record.attributeName, value });
        if (record.attributeName === 'data-waiting' && value === null) {
          if (!tagsPlaced() && document.querySelector('.jam-tag')) log.corner += 1;
          if (!log.placedAt && tagsPlaced()) { log.placedAt = t; placed = [...document.querySelectorAll('.jam-tag')].map(tag => tag.style.transform).join('|'); }
        }
      } else if (node.classList.contains('jam-tag') && log.placedAt && !log.movedAt) {
        if ([...document.querySelectorAll('.jam-tag')].map(tag => tag.style.transform).join('|') !== placed) log.movedAt = t;
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-waiting', 'data-fading', 'data-round', 'data-phase', 'data-error', 'data-pictures', 'style'] });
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
async function openPage({ viewport, path = '/', base, scale = 1, reducedMotion = 'no-preference', admin = false, clock = true, init = null }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion, serviceWorkers: 'block' });
  const seen = { requests: [], outside: [], errors: [] };
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(base + '/')) { seen.requests.push(url.slice(base.length)); return route.continue(); }
    seen.outside.push(url);
    return route.abort();
  });
  await context.addInitScript(probe);
  if (init) await context.addInitScript(init);
  if (admin) await context.addInitScript(token => sessionStorage.setItem('drawesome:adminsession:v1', JSON.stringify({ token, expiresAt: Date.now() + 3600000 })), adminKey);
  const page = await context.newPage();
  page.on('pageerror', error => seen.errors.push(String(error)));
  if (clock) await page.clock.install();
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return { page, context, seen };
}

// Picture data and line art: nothing of the kind may be fetched in these scenarios.
const pictureRequests = seen => seen.requests.filter(url => url.startsWith('/media/poster/') || /^\/assets\/(monaLisa|snail|whale)-/.test(url));

const stageData = page => page.evaluate(() => ({ ...document.querySelector('.jam-poster-stage').dataset }));
const events = page => page.evaluate(() => window.__poster.events);
const now = page => page.evaluate(() => performance.now());

// The page loads in real time; the fake clock is paused as soon as the poster
// face is in, and the round is then driven in fake time only. Returns the fake
// time at which round 0 started painting.
async function startRoundZero(page) {
  await page.locator('.jam-poster-stage').waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.jam-poster-top').width > 200, null, { timeout: 15000 });
  await page.clock.pauseAt(Date.now() + 50);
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
const fading = () => document.querySelector('.jam-poster-stage').dataset.fading === 'true';
const notFading = () => document.querySelector('.jam-poster-stage').dataset.fading !== 'true';

// When did round 0 finish painting? The fade starts HOLD_MS after it.
async function finishRound(page, options = {}) {
  await runUntil(page, fading, { what: 'the end of the round', ...options });
  const fades = (await events(page)).filter(event => event.name === 'data-fading' && event.value === 'true');
  return fades[fades.length - 1].t - HOLD_MS;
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
    tags: [...document.querySelectorAll('.jam-tag')].map(tag => tag.textContent),
    pause: document.querySelectorAll('.jam-pause').length,
    still: document.querySelector('.jam-poster')?.dataset.still || '',
  };
});

// Every tag that can be seen lies inside the viewport, left to right.
const tagSample = page => page.evaluate(() => [...document.querySelectorAll('.jam-tag')].map((tag) => {
  const r = tag.getBoundingClientRect();
  return { text: tag.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom, flip: tag.dataset.flip === 'true', opacity: Number(getComputedStyle(tag).opacity) };
}));

const frame = (page, name, viewport) => page.locator('.jam-masthead').screenshot({ path: join(shots, `${name}-${viewport.width}.png`) });

async function healthy(run, label) {
  const data = await stageData(run.page);
  assert.equal(data.error, undefined, `${label}: the stage has no data-error`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror`);
  assert.deepEqual(pictureRequests(run.seen), [], `${label}: no picture data or line art was requested`);
  assert.deepEqual(run.seen.outside, [], `${label}: the page asked for nothing outside the test server`);
}

const results = [];
const pass = (message) => { results.push(message); console.log('PASS ' + message); };

// ---- scenarios -----------------------------------------------------------------

// Items 1, 2, 3, 4, 7: round 0 from the first frame to the next round.
async function roundZero(base, viewport) {
  const label = `${viewport.width}px round 0`;
  const run = await openPage({ viewport, base, scale: viewport.width < 600 ? 2 : 1 });
  const { page } = run;
  const startedAt = await startRoundZero(page);

  const first = await measure(page);
  assert.equal(first.h1, 1, `${label}: exactly one <h1>`);
  assert.equal(first.images, 0, `${label}: no <img> in the masthead`);
  assert.ok(first.overflow <= 0, `${label}: no horizontal overflow`);
  assert.equal((await stageData(page)).round, 'headline', `${label}: data-round is "headline"`);
  assert.deepEqual(first.tags, BOT_TAGS, `${label}: every tag says it is a bot`);
  assert.ok(first.captionText.includes('demo bots'), `${label}: the caption says "demo bots"`);
  assert.equal(first.visibleParagraphs, 1, `${label}: one caption is shown`);
  assert.ok(Math.abs(first.paragraph - CAPTION_BASELINE[viewport.width]) <= 0.5, `${label}: caption height ${first.paragraph} is the baseline ${CAPTION_BASELINE[viewport.width]}`);
  assert.equal((await canvasStats(page)).share, 1, `${label}: the letters start as paper`);

  // Item 7: sample the tags every 250 ms of fake time through the round.
  const samples = [];
  let flips = 0;
  const sample = async () => {
    for (const tag of await tagSample(page)) {
      if (tag.opacity < 0.05) continue;
      samples.push(tag);
      if (tag.flip) flips += 1;
      assert.ok(tag.left >= -0.5 && tag.right <= viewport.width + 0.5, `${label}: tag "${tag.text}" stays inside the viewport (${tag.left.toFixed(1)} to ${tag.right.toFixed(1)})`);
    }
  };
  await page.clock.runFor(3000);
  assert.deepEqual(pictureRequests(run.seen), [], `${label}: nothing fetched for pictures in the first 3 s`);
  const doneAt = await finishRound(page, { step: 250, each: sample });
  const seconds = (doneAt - startedAt) / 1000;
  assert.ok(samples.length > 100, `${label}: tags were sampled (${samples.length})`);
  if (viewport.width < 600) assert.ok(flips > 0, `${label}: at least one tag hung to the left of its pointer`);

  // The painters have stepped aside: every label can be read in full.
  const parked = await tagSample(page);
  for (const a of parked) {
    for (const b of parked) {
      if (a === b) continue;
      const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
      assert.ok(apart, `${label}: the parked tags "${a.text}" and "${b.text}" do not cover each other`);
    }
    assert.ok(a.left >= -0.5 && a.right <= viewport.width + 0.5, `${label}: the parked tag "${a.text}" is inside the viewport`);
  }

  // Item 3. The fade has just begun; the canvases still hold the finished round.
  const finished = await canvasStats(page);
  assert.ok(finished.share <= 0.04, `${label}: ${(finished.share * 100).toFixed(2)}% of the letter interiors are still paper (at most 4%)`);
  assert.ok(seconds >= 16 && seconds <= 24, `${label}: painting took ${seconds.toFixed(1)} s (16 to 24)`);

  // Item 4 and the round after: nothing below the stage moves.
  await runUntil(page, notFading, { step: 50, what: 'the next round' });
  await page.clock.runFor(1500);
  const next = await measure(page);
  assert.ok(Math.abs(next.stage.height - first.stage.height) <= 0.5, `${label}: stage height unchanged in the next round`);
  assert.ok(Math.abs(next.caption.height - first.caption.height) <= 0.5, `${label}: caption box unchanged in the next round`);
  assert.equal((await stageData(page)).round, 'headline');
  const log = await events(page);
  const heldLater = log.filter(event => event.name === 'data-waiting' && event.value === 'true' && event.t > doneAt);
  assert.equal(heldLater.length, 0, `${label}: the second round starts without a wait (its letters were got ready during the first)`);
  assert.ok((await canvasStats(page)).share < 0.995, `${label}: the second round is being painted`);
  await healthy(run, label);
  await run.context.close();
  pass(`${label}: one h1, bot tags, caption, ${seconds.toFixed(1)} s of painting, ${(finished.share * 100).toFixed(2)}% paper left, heights hold (items 1, 2, 3, 4${viewport.width < 600 ? ', 7' : ''})`);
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
  await healthy(run, label);
  await run.context.close();
  pass(`${label}: pause holds and resumes, a resize gesture replays once, the visitor's marker persists (items 10, 11, 8h, 9h)`);
}

// The finished round, for the human review (a separate load so nobody has drawn on it).
async function finishedFrame(base, viewport, seconds) {
  const run = await openPage({ viewport, base, scale: viewport.width < 600 ? 2 : 1 });
  await startRoundZero(run.page);
  await run.page.clock.runFor(Math.round(seconds * 1000) + 800);
  await frame(run.page, 'r0-100', viewport);
  await healthy(run, `${viewport.width}px finished frame`);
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
  await page.clock.pauseAt(Date.now() + 50);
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

// Item 18 (the renamed option label is checked once it lands).
async function curatorPreview(base, viewport) {
  const label = `${viewport.width}px Curator preview`;
  const run = await openPage({ viewport, base, path: '/admin/curator', admin: true });
  const { page } = run;
  await page.getByLabel('Headline', { exact: false }).waitFor();
  await page.locator('.curator-preview .jam-poster[data-still="true"]').first().waitFor();
  await page.waitForFunction(() => document.fonts.check('400 100px Anton') && document.querySelector('.curator-preview .jam-poster-top').width > 100, null, { timeout: 15000 });
  await page.clock.pauseAt(Date.now() + 50);
  await runUntil(page, () => !document.querySelector('.curator-preview .jam-poster-stage').dataset.waiting, { step: 16, limit: 5000, what: 'the preview poster' });
  for (let i = 0; i < 6; i += 1) await page.clock.runFor(10000);
  const seen = await page.evaluate(() => ({
    posters: document.querySelectorAll('.curator-preview .jam-poster').length,
    still: document.querySelectorAll('.curator-preview .jam-poster[data-still="true"]').length,
    tags: document.querySelectorAll('.jam-tag').length,
    tools: document.querySelectorAll('.jam-poster-tools').length,
    errors: document.querySelectorAll('.jam-poster-stage[data-error]').length,
    caption: document.querySelector('.curator-preview .jam-poster-caption').innerText,
  }));
  assert.ok(seen.posters >= 1 && seen.still === seen.posters, `${label}: the preview poster is still`);
  assert.equal(seen.tags, 0, `${label}: no tags`);
  assert.equal(seen.tools, 0, `${label}: no marker tools`);
  assert.equal(seen.errors, 0, `${label}: no data-error`);
  assert.ok(seen.caption.includes('demo bots'));
  const stats = await canvasStats(page);
  assert.ok(stats.share <= 0.04, `${label}: the preview poster is finished (${(stats.share * 100).toFixed(2)}% paper)`);
  assert.deepEqual(run.seen.errors, [], `${label}: no pageerror`);
  assert.deepEqual(pictureRequests(run.seen), [], `${label}: no picture requests after 60 s`);
  await run.context.close();
  pass(`${label}: still poster, no tags, no picture requests after 60 s (item 18)`);
}

// Item 20: real clock, CPU slowed four times, three runs.
async function startUp(base, viewport) {
  const label = `${viewport.width}px start-up at 4x CPU throttle`;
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
  const summary = runs.map(entry => `${entry.delay.toFixed(0)} ms (long tasks: ${entry.tasks})`).join(', ');
  assert.equal(Math.max(...runs.map(entry => entry.corner)), 0, `${label}: no tag is ever visible at the stage's top-left corner`);
  assert.ok(median('delay') <= 600, `${label}: the first cursor moves ${median('delay').toFixed(0)} ms after the font is ready (at most 600): ${summary}`);
  assert.ok(median('over50') <= 1, `${label}: at most one task over 50 ms in that window: ${summary}`);
  assert.equal(median('over100'), 0, `${label}: no task over 100 ms in that window: ${summary}`);
  pass(`${label}: ${summary}; no tag at the corner (item 20)`);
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
  await page.clock.pauseAt(Date.now() + 50);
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
  pass(`${label}: a failing start and a failing frame both end in data-error, a still poster and no page error`);
}

// Item 17, first half: the operator switch reaches the served HTML. (That the
// poster then plays headlines only is checked once pictures exist.)
async function killSwitch(main) {
  const html = async server => (await fetch(server.base + '/', { headers: { Accept: 'text/html' } })).text();
  const on = await html(main);
  assert.ok(/<html lang="en">/.test(on) && !on.includes('data-poster-pictures'), 'POSTER_PICTURES empty: no attribute on <html>');
  const off = await startServer('off', { POSTER_PICTURES: 'off' });
  assert.ok((await html(off)).includes('<html data-poster-pictures="off" lang="en">'), 'POSTER_PICTURES=off: the attribute is on <html>');
  // Every server-rendered page carries it, not only the homepage.
  for (const path of ['/gallery', '/draw', '/no-such-page']) {
    const page = await (await fetch(off.base + path, { headers: { Accept: 'text/html' } })).text();
    assert.ok(page.includes('<html data-poster-pictures="off" lang="en">'), `POSTER_PICTURES=off: ${path} carries the attribute`);
  }
  const some = await startServer('some', { POSTER_PICTURES: 'Snail, whale' });
  assert.ok((await html(some)).includes('<html data-poster-pictures="snail,whale" lang="en">'), 'a list reaches <html> trimmed and lower-cased');
  const odd = await startServer('odd', { POSTER_PICTURES: '"><script>' });
  assert.ok((await html(odd)).includes('<html data-poster-pictures="off" lang="en">'), 'a value that cannot be read switches the pictures off');
  pass('kill switch: no attribute by default; "off", a list and an unreadable value reach <html> as off / the list / off (item 17, first half)');
}

// ---- run -----------------------------------------------------------------------

try {
  const main = await startServer('main', {}, Number(process.env.POSTER_VERIFY_PORT || 0));
  const { base } = main;
  browser = await chromium.launch();
  const timing = {};
  for (const viewport of SIZES) {
    if (wanted(1, 2, 3, 4, 7)) timing[viewport.width] = (await roundZero(base, viewport)).seconds;
  }
  if (wanted(4)) await foldCheck(base);
  for (const viewport of SIZES) {
    const seconds = timing[viewport.width] || 19;
    if (wanted(10, 11, '8h', '9h')) await midRound(base, viewport, seconds);
    if (wanted(3, 'frames')) await finishedFrame(base, viewport, seconds);
    if (wanted(15)) await reducedMotion(base, viewport);
    if (wanted(18)) await curatorPreview(base, viewport);
    if (wanted(20)) await startUp(base, viewport);
  }
  if (wanted('fallback')) await readBackBlocked(base, PHONE);
  if (wanted('safety')) await safetyNet(base, PHONE);
  if (wanted(17)) await killSwitch(main);
  console.log(`\n${results.length} checks passed. Frames for review: ${shots}`);
} catch (error) {
  console.error('\nFAIL ' + (error?.stack || error));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stopServers();
}
