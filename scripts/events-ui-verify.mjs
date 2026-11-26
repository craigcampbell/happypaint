/* global document, localStorage */
// The events calendar in a real browser (spec 10.3), against the built app and an
// isolated server.js: an OS-assigned port, a scratch data folder, no accounts, no paid
// services, and the calendar clock moved through EVENTS_CLOCK_FILE (NODE_ENV=test).
//   npm run build && node scripts/events-ui-verify.mjs
//
// Items covered so far (the spec's numbering): 3, 4 and 6, and the /wall half of 5;
// also the Event Jam card on /rooms (spec step 4's check).
// Not yet (the pages arrive with spec step 7 onwards): the event page's "sharing opens"
// line in 3, the sharing receipt on the event page in 4, the event gallery in 5, and
// items 1, 2 and 7 to 16. Phone widths (375, 390) run items 3 and 4; item 6 uses the
// desktop studio menu, where the Wall button lives.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VALENTINES = "Valentine's Day";
const VALENTINES_PROMPT = 'Draw a kindness card for someone.';
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
let passed = 0;
const check = (name, condition, detail = '') => {
  assert.ok(condition, `${name}${detail ? `: ${detail}` : ''}`);
  passed += 1;
  console.log(`PASS ${name}`);
};

if (!existsSync(join(ROOT, 'dist', 'index.html'))) throw new Error('dist/ is missing: run npm run build first');

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
}

const dataDir = mkdtempSync(join(tmpdir(), 'events-ui-'));
const clockFile = join(dataDir, 'events-clock.txt');
const setClock = (iso) => writeFileSync(clockFile, iso);
setClock('2027-02-14T18:00:00Z');
const port = await freePort();
const BASE = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.js'], {
  cwd: ROOT,
  env: {
    ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, NODE_ENV: 'test', AUTO_CLOSE: 'off',
    PB_URL: '', POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '',
    EVENTS_CLOCK_FILE: clockFile, EVENTS_TICK_MS: '500',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });

let browser;
async function studioContext(viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId: 'UTC', isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  await context.addInitScript(() => { localStorage.setItem('happypaint:welcomed:v1', '1'); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}
async function drawStroke(page) {
  const box = await page.locator('.overlay-canvas').boundingBox();
  assert.ok(box, 'the canvas is on screen');
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 15 });
  await page.mouse.up();
  await delay(600);
}
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

try {
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) throw new Error(logs);
    try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
    await delay(100);
  }
  browser = await chromium.launch({ headless: true });

  for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}px`;
    // Item 3: "Draw my own" while sharing is open, then weeks before the event.
    setClock('2027-02-14T18:00:00Z');
    const { context, page, errors } = await studioContext(viewport);
    await page.goto(`${BASE}/draw?event=valentines-day`);
    await page.waitForSelector('.event-drawing-banner');
    const banner = await page.locator('.event-drawing-banner').innerText();
    check(`${tag} 3: the banner names the event and its idea`, banner.includes(`${VALENTINES} — ${VALENTINES_PROMPT}`), banner);
    check(`${tag} 3: the banner offers Share to event`, await page.getByRole('button', { name: 'Share to event', exact: true }).isVisible());
    check(`${tag} 3: no horizontal scroll`, await noSideScroll(page));

    // Item 4: draw, share to the event, land on its page with ?post=.
    await page.locator('.overlay-canvas').waitFor();
    await delay(500);
    await drawStroke(page);
    await page.getByRole('button', { name: 'Share to event', exact: true }).click();
    await page.waitForSelector('.wall-post-modal');
    const addBox = page.getByLabel(`Add it to ${VALENTINES}`);
    check(`${tag} 4: the dialog offers "Add it to ${VALENTINES}", ticked`, await addBox.isChecked());
    const dialog = await page.locator('.wall-post-modal').innerText();
    check(`${tag} 4: the dialog discloses the event and the retention`, dialog.includes(`This picture will appear publicly in ${VALENTINES} and on the Fridge Wall. Event drawings stay up for about four months.`), dialog);
    await page.getByLabel('I want to publish this picture publicly').check();
    const posted = page.waitForResponse((res) => res.url().endsWith('/api/wall') && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Pin it! 🧲' }).click();
    const response = await posted;
    const sent = JSON.parse(response.request().postData());
    check(`${tag} 4: the post names the calendar event and no community event`, sent.calendarEvent === 'valentines-day' && sent.event === null && sent.room === null);
    // The studio leaves the page as soon as the post lands; read the id from the new URL.
    await page.waitForURL(/\/events\/valentines-day\?post=wp_[a-z0-9]+$/);
    const postId = new URL(page.url()).searchParams.get('post');
    check(`${tag} 4: the browser goes to the event page with the receipt id`, response.ok() && /^wp_[a-z0-9]+$/.test(postId));
    const stored = await (await fetch(`${BASE}/api/wall/${postId}`)).json();
    check(`${tag} 4: the server stamped it`, (stored.post || stored).calendarEvent?.href === '/events/valentines-day');

    // Item 5 (the /wall half): the card links to the event.
    await page.goto(`${BASE}/wall`);
    const card = page.locator('.wall-card', { has: page.locator(`a[href="/events/valentines-day"]`) }).first();
    await card.waitFor({ timeout: 8000 });
    check(`${tag} 5: the Wall card shows the "${VALENTINES}" link`, (await card.locator('a[href="/events/valentines-day"]').innerText()).includes(VALENTINES));

    check(`${tag}: no page errors so far`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}px`;
    // Item 3, second half: weeks before the event, the idea only. A fresh browser
    // context: /api/calendar/:id is cacheable for five minutes.
    setClock('2026-12-01T12:00:00Z');
    const { context, page, errors } = await studioContext(viewport);
    await page.goto(`${BASE}/draw?event=valentines-day`);
    await page.waitForSelector('.event-drawing-banner');
    const early = await page.locator('.event-drawing-banner').innerText();
    check(`${tag} 3: sharing closed shows "Your idea: …"`, early.includes(`Your idea: ${VALENTINES_PROMPT}`), early);
    check(`${tag} 3: sharing closed offers Share to Wall, not Share to event`, await page.getByRole('button', { name: 'Share to Wall', exact: true }).isVisible()
      && await page.getByRole('button', { name: 'Share to event', exact: true }).count() === 0);
    await page.getByRole('button', { name: 'Share to Wall', exact: true }).click();
    await page.waitForSelector('.wall-post-modal');
    check(`${tag} 3: sharing closed: no event checkbox in the dialog`, await page.getByLabel(`Add it to ${VALENTINES}`).count() === 0);
    await page.getByRole('button', { name: 'Close', exact: true }).last().click();
    // An unknown or draft id says so and offers a blank canvas.
    await page.goto(`${BASE}/draw?event=superhero-week`);
    await page.getByRole('heading', { name: "This event isn't on the calendar." }).waitFor();
    check(`${tag} 3: a draft event is not offered`, await page.getByRole('link', { name: 'Open a blank canvas' }).isVisible());
    check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Item 6: the Event Jam room on Valentine's Day.
  setClock('2027-02-14T18:00:00Z');
  {
    const { context, page, errors } = await studioContext({ width: 1280, height: 800 });
    // The Event Jam card in the lobby (spec step 4's check), with the day's prompt.
    await page.goto(`${BASE}/rooms`);
    await page.getByText('Event Jam').first().waitFor({ timeout: 15000 });
    check('6: /rooms shows the Event Jam card', await page.getByText('Event Jam').first().isVisible());
    await page.goto(`${BASE}/join/EVENTS`);
    await page.locator('.room-prompt-chip', { hasText: VALENTINES_PROMPT }).waitFor({ timeout: 15000 });
    check('6: the prompt chip shows the Valentine\'s prompt', (await page.locator('.room-prompt-chip').first().innerText()).includes(`💌 ${VALENTINES}: ${VALENTINES_PROMPT}`));
    await page.waitForFunction(() => !document.querySelector('.room-loading-curtain'), null, { timeout: 15000 }).catch(() => {});
    await drawStroke(page);
    const openWall = async () => {
      const toggle = page.locator('.desktop-studio-toggle');
      if (await toggle.isVisible().catch(() => false)) {
        const opened = await page.evaluate(() => document.querySelector('.topbar')?.className.includes('is-open'));
        if (!opened) { await toggle.click(); await delay(320); }
      }
      await page.locator('.topbar-actions button', { hasText: '🧲 Wall' }).click();
      await page.waitForSelector('.wall-post-modal');
    };
    await openWall();
    const addBox = page.getByLabel(`Add it to ${VALENTINES}`);
    check('6: the room dialog offers "Add it to Valentine\'s Day", ticked', await addBox.isChecked());
    let text = await page.locator('.wall-post-modal').innerText();
    check('6: ticked, the dialog discloses the event', text.includes(`This picture will appear publicly in ${VALENTINES} and on the Fridge Wall.`));
    await addBox.uncheck();
    text = await page.locator('.wall-post-modal').innerText();
    check('6: unticked, the event sentence is gone', !text.includes(`publicly in ${VALENTINES}`) && text.includes('This picture will appear publicly on the Fridge Wall.'));
    await page.getByLabel('I want to publish this picture publicly').check();
    const posted = page.waitForResponse((res) => res.url().endsWith('/api/wall') && res.request().method() === 'POST');
    await page.getByRole('button', { name: 'Pin it! 🧲' }).click();
    const response = await posted;
    const sent = JSON.parse(response.request().postData());
    check('6: unticked, the post names no calendar event', response.ok() && !('calendarEvent' in sent) && sent.room === 'EVENTS');
    await page.waitForURL(/\/wall\/wp_[a-z0-9]+$/);
    const postId = page.url().split('/wall/')[1];
    const stored = await (await fetch(`${BASE}/api/wall/${postId}`)).json();
    check('6: an ordinary post lands on /wall/<id>, with no calendar event', (stored.post || stored).calendarEvent === null);
    check('6: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }
  console.log(`\n${passed} checks passed`);
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await new Promise((done) => { child.once('exit', done); setTimeout(done, 9000); });
  rmSync(dataDir, { recursive: true, force: true });
}
