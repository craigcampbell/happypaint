/* global document, localStorage, navigator, innerWidth */
// The events calendar in a real browser (spec 10.3), against the built app and an
// isolated server.js: an OS-assigned port, a scratch data folder, no accounts, no paid
// services, and the calendar clock moved through EVENTS_CLOCK_FILE (NODE_ENV=test).
//   npm run build && TMPDIR=/tmp/<short> node scripts/events-ui-verify.mjs [--planning-only]
//
// Items covered (the spec's numbering): 1 to 16; also the Event Jam card on /rooms (spec
// step 4's check), publishing a draft from /admin/events (spec step 8's check) and friend
// invites (spec step 12's check: an invited friend sees the plan on /events while friend
// messages are on; with them off there is no "Invite friends" and nothing shows).
// Items 10 to 15 (planning) run against a second build with VITE_PB_URL pointing at a
// mock account service started here (fake JWT-shaped tokens, never a real account) and a
// second server with EVENT_PLANNING_ENABLED=true. Keep TMPDIR short (Chrome aborts with
// "Socket path too long" under a long one). Item 13's real-phone half is by hand.
// Phone widths (375, 390) run items 1 to 5, 7 and 8, and item 6's prompt chip in the
// calendar rooms; item 6's Wall dialog uses the desktop studio menu, where the Wall
// button lives. The calendar pages use the viewer's own date, so
// their browser contexts get a fixed clock that matches the server's EVENTS_CLOCK_FILE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';
// The private-room note: today's words, or the chat-checked words when the chat gate is on (CHAT_GATE_ENABLED=true,
// production's default; scripts/chat-check-ui-verify.mjs checks each wording in its own state).
const PRIVATE_ROOM_NOTE = /Private room, not auto-moderated|Drawings in private rooms aren't auto-checked/;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VALENTINES = "Valentine's Day";
const VALENTINES_PROMPT = 'Draw a kindness card for someone.';
const ADMIN_KEY = 'events-ui-admin-key-0123456789';
const FAN_DISCLAIMER_START = "An independent fan week. Drawesome isn't connected to or endorsed by";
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
    EVENTS_CLOCK_FILE: clockFile, EVENTS_TICK_MS: '500', ADMIN_KEY,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });

let browser;
let planning = null; // items 10 to 15: { tmp, pb, child }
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
// A context for the calendar pages: the browser's own date is the server's calendar date.
async function calendarContext(viewport, time) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId: 'UTC', isMobile: viewport.width < 500, hasTouch: viewport.width < 500 });
  await context.clock.setFixedTime(new Date(time));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
}
const adminApi = async (path, options = {}) => {
  const res = await fetch(`${BASE}${path}`, { ...options, headers: { 'Content-Type': 'application/json', 'x-admin-key': ADMIN_KEY } });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
// The last room note (the private-room notice) and the host's symmetry picker: the picker
// sits below the note and its centre is not covered.
const noticeAndPicker = (page) => page.evaluate(() => {
  const notes = [...document.querySelectorAll('.room-prompt-chip')];
  const notice = notes.at(-1).getBoundingClientRect();
  const select = document.querySelector('.symmetry-panel select');
  const box = select.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const onTop = !!hit && (hit === select || select.contains(hit));
  return { notes: notes.length, notice: [Math.round(notice.top), Math.round(notice.bottom)], picker: Math.round(box.top), onTop, ok: onTop && box.top >= notice.bottom };
});

try {
  for (let i = 0; i < 150; i += 1) {
    if (child.exitCode !== null) throw new Error(logs);
    try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ }
    await delay(100);
  }
  browser = await chromium.launch({ headless: true });
  // --planning-only runs items 10 to 15 alone (a quicker loop while working on planning).
  if (!process.argv.includes('--planning-only')) {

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
    await page.getByRole('heading', { name: 'Your sharing receipt' }).waitFor({ timeout: 8000 });
    check(`${tag} 4: the event page shows the sharing receipt`, await page.getByRole('link', { name: 'View shared drawing →' }).getAttribute('href') === `/wall/${postId}`);
    // Item 5 (the gallery half): the post is in "Drawings shared for Valentine's Day".
    await page.locator(`.discovery-art-card img[src="/api/wall/${postId}/frame/0"]`).waitFor({ timeout: 8000 });
    check(`${tag} 5: the event gallery shows the post`, await page.getByRole('heading', { name: `Drawings shared for ${VALENTINES}` }).isVisible());
    check(`${tag} 4: no horizontal scroll on the event page`, await noSideScroll(page));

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
    // The event page says when sharing opens (anywhere start - 7 days: February 6).
    await page.goto(`${BASE}/events/valentines-day`);
    await page.locator('.event-page-hero').waitFor();
    const hero = await page.locator('.event-page-hero').innerText();
    check(`${tag} 3: the event page says when sharing opens`, hero.includes(`You can share drawings to ${VALENTINES} from February 6.`), hero);
    // An unknown or draft id says so and offers a blank canvas.
    await page.goto(`${BASE}/draw?event=superhero-week`);
    await page.getByRole('heading', { name: "This event isn't on the calendar." }).waitFor();
    check(`${tag} 3: a draft event is not offered`, await page.getByRole('link', { name: 'Open a blank canvas' }).isVisible());
    check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Item 8 setup: the owner publishes a film week (verified date) through the admin API.
  {
    const doc = await adminApi('/api/admin/event-calendar');
    const put = await adminApi('/api/admin/event-calendar/series/ogre-week', { method: 'PUT', body: JSON.stringify({ revision: doc.body.revision, series: { published: true, verifySource: 'https://example.org/checked-release-date' } }) });
    check('8: the admin API publishes a verified film week', put.status === 200, JSON.stringify(put.body));
  }

  for (const viewport of [{ width: 375, height: 812 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}px`;
    setClock('2027-02-14T18:00:00Z');
    const { context, page, errors } = await calendarContext(viewport, '2027-02-14T18:00:00Z');
    // Item 1: /events on Valentine's Day.
    await page.goto(`${BASE}/events`);
    const now = page.locator('.events-now');
    await now.waitFor();
    const nowText = await now.textContent(); // the poster title is uppercased by CSS
    check(`${tag} 1: Happening now shows ${VALENTINES}`, /Happening now/.test(nowText) && nowText.includes(VALENTINES) && nowText.includes(VALENTINES_PROMPT), nowText);
    check(`${tag} 1: three buttons`, await now.getByRole('link', { name: 'Draw my own →' }).getAttribute('href') === '/draw?event=valentines-day'
      && await now.getByRole('link', { name: 'Join the room' }).getAttribute('href') === '/join/EVENTS'
      && await now.getByRole('link', { name: 'See the drawings' }).getAttribute('href') === '/events/valentines-day');
    // Spec step 13: the Curator header's default words (12.2).
    check(`${tag} 1: the header says "Drawing days." with "Open a blank canvas"`, await page.getByRole('heading', { level: 1, name: 'Drawing days.' }).isVisible()
      && await page.locator('.curator-cta').getAttribute('href') === '/draw'
      && (await page.locator('.curator-cta').innerText()).includes('Open a blank canvas'));
    check(`${tag} 1: the list view is the default`,await page.getByRole('link', { name: 'List', exact: true }).getAttribute('aria-current') === 'page');
    const row = await page.locator('.events-row').first().boundingBox();
    check(`${tag} 1: a list row is at least 44 px tall`, row && row.height >= 44, JSON.stringify(row));
    check(`${tag} 1: the list starts in February 2027`, (await page.locator('.events-month-heading').first().innerText()).toUpperCase().includes('FEBRUARY 2027'));
    check(`${tag} 1: no horizontal scroll`, await noSideScroll(page));
    // Item 2: the month view.
    await page.getByRole('link', { name: 'Month', exact: true }).click();
    await page.locator('.events-grid caption').waitFor();
    check(`${tag} 2: the URL says ?view=month`, new URL(page.url()).searchParams.get('view') === 'month');
    check(`${tag} 2: the table has a caption`, (await page.locator('.events-grid caption').innerText()).toUpperCase() === 'FEBRUARY 2027');
    const day14 = page.getByRole('button', { name: /^February 14: .*Valentine's Day/ });
    check(`${tag} 2: day 14's name includes ${VALENTINES}`, await day14.count() === 1);
    const cell = await day14.boundingBox();
    check(`${tag} 2: day cells are at least 44 px`, cell && cell.width >= 44 && cell.height >= 44, JSON.stringify(cell));
    await day14.click();
    await page.locator('.events-day-list .events-row', { hasText: VALENTINES }).waitFor();
    check(`${tag} 2: tapping the day lists its event`, await day14.getAttribute('aria-pressed') === 'true');
    check(`${tag} 2: no horizontal scroll in the month view`, await noSideScroll(page));
    check(`${tag} 2: the viewer's own month cannot go back`, await page.getByRole('button', { name: '‹ January' }).isDisabled());
    await page.getByRole('button', { name: 'March ›' }).click();
    await page.locator('.events-grid caption', { hasText: /march 2027/i }).waitFor();
    check(`${tag} 2: "March ›" changes month`, new URL(page.url()).searchParams.get('m') === '2027-03');
    check(`${tag} 2: from March, "‹ February" goes back`, await page.getByRole('button', { name: '‹ February' }).isEnabled()
      && await page.getByRole('button', { name: 'April ›' }).isEnabled());
    // Item 7: a draft is not on the calendar.
    await page.goto(`${BASE}/events/superhero-week`);
    await page.getByRole('heading', { name: "This event isn't on the calendar." }).waitFor();
    check(`${tag} 7: a draft event page says it isn't on the calendar`, await page.getByRole('link', { name: 'Browse the events calendar →' }).isVisible());
    // Item 8: a published film week shows the disclaimer and no outbound link.
    await page.goto(`${BASE}/events/ogre-week`);
    await page.locator('.event-page-hero').waitFor();
    check(`${tag} 8: the film week shows the disclaimer box`, (await page.locator('.event-page-disclaimer').innerText()).startsWith(FAN_DISCLAIMER_START));
    const heroLinks = await page.locator('.event-page-hero a').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    check(`${tag} 8: the film week has no outbound link`, heroLinks.length > 0 && heroLinks.every((href) => href.startsWith('/')), heroLinks.join(' '));
    check(`${tag} 8: no horizontal scroll on the film week`, await noSideScroll(page));
    await page.goto(`${BASE}/events/oz-day`);
    const book = page.getByRole('link', { name: 'Read the original book ↗' });
    await book.waitFor();
    check(`${tag} 8: the book day links to the original book`, (await book.getAttribute('href')).startsWith('https://www.gutenberg.org/') && await book.getAttribute('rel') === 'noopener noreferrer');
    check(`${tag}: no page errors on the calendar pages`, errors.length === 0, errors.join(' | '));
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
    await page.waitForFunction(() => !document.querySelector('.load-curtain'), null, { timeout: 15000 }).catch(() => {});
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
  // Item 6 on phones (fix round 3, D22): a calendar room's prompt chip stays on the
  // screen with its ✕ (beside the countdown chip), its words wrap instead of running off
  // both sides, and a tap on the words shows all of them. The longest is Event Jam's
  // "Next up" line (102 characters) on a day with nothing on.
  for (const viewport of [{ width: 375, height: 667 }, { width: 390, height: 844 }]) {
    const tag = `${viewport.width}px`;
    for (const [code, at, words] of [
      ['EVENTS', '2027-02-14T18:00:00Z', VALENTINES_PROMPT],
      ['OCEAN', '2027-06-08T18:00:00Z', 'Draw a creature from the deepest part of the sea.'],
      ['EVENTS', '2027-07-27T18:00:00Z', 'Next up: International Day of Friendship, Jul 30. Warm up: Draw two friends who live very far apart.'],
    ]) {
      setClock(at);
      const { context, page, errors } = await studioContext(viewport);
      await page.goto(`${BASE}/join/${code}`);
      const chip = page.locator('.room-prompt-chip', { hasText: words });
      await chip.waitFor({ timeout: 15000 });
      await page.locator('.load-curtain').waitFor({ state: 'detached', timeout: 20000 });
      await page.locator('.wipe-chip').first().waitFor({ timeout: 10000 });
      await delay(400);
      const geometry = () => chip.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const span = el.querySelector('span');
        const close = el.querySelector('button[aria-label="Dismiss prompt"]');
        const x = close.getBoundingClientRect();
        const hit = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
        return {
          onScreen: box.left >= 0 && box.right <= innerWidth, closeOnScreen: x.left >= 0 && x.right <= innerWidth && x.top >= 0,
          closeOnTop: !!hit && (hit === close || close.contains(hit)), height: box.height, box: `${Math.round(box.left)}..${Math.round(box.right)}`,
          hidden: span.scrollHeight > span.clientHeight + 1 || span.scrollWidth > span.clientWidth + 1,
          expanded: el.querySelector('.room-note-words').getAttribute('aria-expanded'),
        };
      });
      const label = `${tag} 6: ${code} ${at.slice(0, 10)}`;
      const folded = await geometry();
      check(`${label}: the prompt chip is on screen, its ✕ too and nothing covers it`, folded.onScreen && folded.closeOnScreen && folded.closeOnTop, JSON.stringify(folded));
      check(`${label}: no horizontal scroll`, await noSideScroll(page));
      await chip.locator('span').tap();
      const open = await geometry();
      check(`${label}: a tap shows every word of the prompt, still on screen with its ✕`, open.expanded === 'true' && !open.hidden && open.onScreen && open.closeOnScreen && open.closeOnTop, JSON.stringify(open));
      await chip.locator('span').tap();
      const again = await geometry();
      check(`${label}: a second tap folds it back to its row`, again.expanded === 'false' && again.height <= folded.height + 1, JSON.stringify(again));
      await chip.getByRole('button', { name: 'Dismiss prompt' }).tap();
      await chip.waitFor({ state: 'detached', timeout: 5000 });
      check(`${label}: the ✕ dismisses the prompt`, true);
      check(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
      await context.close();
    }
  }
  // Item 6, keyboard (focused round 2, N2): the chip's words are a real button. Tab from
  // the control before the chip reaches the words, then the ✕, then moves on, and
  // Shift+Tab walks back (the studio's Tab shortcut used to keep focus on the words and
  // open the tools). Space or Enter on the words shows and folds them without switching
  // on the hand tool; a mouse press on the words leaves focus where it was, so Space pans.
  setClock('2027-02-14T18:00:00Z');
  for (const viewport of [{ width: 1280, height: 800 }, { width: 375, height: 667 }]) {
    const tag = `${viewport.width}px 6 keys:`;
    const { context, page, errors } = await studioContext(viewport);
    await page.goto(`${BASE}/join/EVENTS`);
    const chip = page.locator('.room-prompt-chip', { hasText: VALENTINES_PROMPT });
    await chip.waitFor({ timeout: 15000 });
    await page.locator('.load-curtain').waitFor({ state: 'detached', timeout: 20000 });
    await delay(400);
    // The tabbable control just before the chip, in document order.
    const before = await page.evaluate(() => {
      const note = document.querySelector('.room-prompt-chip');
      const all = [...document.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')]
        .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length && document.defaultView.getComputedStyle(el).visibility !== 'hidden');
      const prev = all[all.findIndex((el) => note.contains(el)) - 1];
      prev?.setAttribute('data-before-chip', '1');
      return prev ? `${prev.tagName} ${(prev.getAttribute('aria-label') || prev.textContent || '').trim().slice(0, 24)}` : null;
    });
    const where = () => page.evaluate(() => {
      const el = document.activeElement;
      if (el?.matches('.room-prompt-chip .room-note-words')) return 'words';
      if (el?.matches('.room-prompt-chip button[aria-label="Dismiss prompt"]')) return 'close';
      if (el?.hasAttribute('data-before-chip')) return 'before';
      return el && el !== document.body ? `other:${el.tagName}` : 'body';
    });
    const state = () => page.evaluate(() => ({
      open: document.querySelector('.room-prompt-chip')?.classList.contains('is-open') ?? null,
      expanded: document.querySelector('.room-prompt-chip .room-note-words')?.getAttribute('aria-expanded') ?? null,
      hand: !!document.querySelector('.zoom-hand.is-active'),
      shell: document.querySelector('.studio-shell')?.className || '',
    }));
    check(`${tag} there is a control before the chip to start from`, !!before, String(before));
    await page.locator('[data-before-chip]').focus();
    const shellBefore = (await state()).shell;
    const path = [];
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      await delay(150);
      path.push(await where());
    }
    check(`${tag} Tab goes from ${before} to the words, the ✕, then on; Shift+Tab walks back`,
      path[0] === 'words' && path[1] === 'close' && !['words', 'close', 'before'].includes(path[2])
      && path[3] === 'close' && path[4] === 'words' && path[5] === 'before', path.join(' > '));
    check(`${tag} tabbing through the chip does not open the tools`, (await state()).shell === shellBefore, `${shellBefore} -> ${(await state()).shell}`);
    await page.locator('.room-prompt-chip .room-note-words').focus();
    const presses = [];
    for (const key of [' ', ' ', 'Enter', 'Enter']) {
      await page.keyboard.press(key);
      await delay(150);
      presses.push(await state());
    }
    check(`${tag} Space and Enter on the words show and fold them, and never switch on the hand tool`,
      presses.map((p) => `${p.open}/${p.expanded}`).join(' ') === 'true/true false/false true/true false/false' && presses.every((p) => !p.hand),
      JSON.stringify(presses));
    await page.locator('.overlay-canvas').focus().catch(() => {});
    await page.evaluate(() => document.activeElement?.blur());
    await chip.locator('.room-note-words').click();
    const clicked = { ...(await state()), focus: await where() };
    await page.keyboard.press(' ');
    await delay(150);
    const panned = await state();
    check(`${tag} a mouse press on the words shows them and leaves focus off the chip, so Space still pans`,
      clicked.open && clicked.focus !== 'words' && panned.hand && panned.open, JSON.stringify({ clicked, panned }));
    await page.keyboard.press(' ');
    check(`${tag} no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
  // Item 9: /admin/events. Two admin tabs (separate contexts, each signed in with the
  // test-only ADMIN_KEY); the second one's save is stale and shows the conflict.
  setClock('2027-02-14T18:00:00Z');
  {
    const adminTab = async (viewport) => {
      const tab = await calendarContext(viewport, '2027-02-14T18:00:00Z');
      await tab.page.goto(`${BASE}/admin/events`);
      await tab.page.getByPlaceholder('admin key').fill(ADMIN_KEY);
      await tab.page.keyboard.press('Enter');
      await tab.page.getByRole('heading', { name: 'Next 13 months', exact: true }).waitFor();
      return tab;
    };
    const panelOf = (page) => page.locator('#admin-events-panel');
    const a = await adminTab({ width: 1280, height: 800 });
    const b = await adminTab({ width: 1280, height: 800 });
    await a.page.getByRole('button', { name: 'Edit Pi Day', exact: true }).click();
    await panelOf(a.page).getByLabel(/^Title/).fill('Pi Day Circles');
    await panelOf(a.page).getByRole('button', { name: 'Save', exact: true }).click();
    await a.page.getByRole('status').filter({ hasText: 'Saved “Pi Day Circles”' }).waitFor();
    check('9: an edited title saves', true);
    {
      const { context, page } = await calendarContext({ width: 390, height: 844 }, '2027-02-14T18:00:00Z');
      await page.goto(`${BASE}/events`);
      await page.locator('.events-row', { hasText: 'Pi Day Circles' }).waitFor();
      check('9: the new title is on /events', true);
      await context.close();
    }
    await b.page.getByRole('button', { name: 'Edit World Bee Day', exact: true }).click();
    await panelOf(b.page).getByLabel(/^Title/).fill('World Bee Day Party');
    await panelOf(b.page).getByRole('button', { name: 'Save', exact: true }).click();
    const conflict = b.page.getByRole('alert').filter({ hasText: 'Someone else changed the schedule' });
    await conflict.waitFor();
    check('9: a stale save in a second tab shows the conflict', await panelOf(b.page).getByLabel(/^Title/).inputValue() === 'World Bee Day Party'
      && await panelOf(b.page).getByRole('button', { name: 'Save', exact: true }).isDisabled());
    const bee = await adminApi('/api/admin/event-calendar');
    check('9: the stale edit was not written', bee.body.series.find((x) => x.id === 'world-bee-day').title === 'World Bee Day');

    // Spec step 8's check: publish a draft film week from the page, then see it on /events.
    await a.page.getByRole('button', { name: 'Edit Spider Hero Week', exact: true }).click();
    const published = panelOf(a.page).getByLabel('Published', { exact: true });
    check('8 (admin): a film week cannot be published before its date check is recorded', await published.isDisabled());
    await panelOf(a.page).getByLabel(/^Where did you check the date\?/).fill('https://example.org/checked-release-date');
    await published.check();
    await panelOf(a.page).getByRole('button', { name: 'Save', exact: true }).click();
    await a.page.getByRole('status').filter({ hasText: 'Saved “Spider Hero Week”' }).waitFor();
    {
      const { context, page } = await calendarContext({ width: 375, height: 812 }, '2027-02-14T18:00:00Z');
      await page.goto(`${BASE}/events`);
      await page.locator('.events-row', { hasText: 'Spider Hero Week' }).waitFor();
      check('8 (admin): the published draft is on /events', true);
      await page.goto(`${BASE}/events/spider-hero-week`);
      await page.locator('.event-page-disclaimer').waitFor();
      check('8 (admin): its page shows the fan disclaimer', true);
      await context.close();
    }
    check('9: no page errors in the admin tabs', a.errors.length === 0 && b.errors.length === 0, [...a.errors, ...b.errors].join(' | '));
    await a.context.close();
    await b.context.close();

    // The admin page at phone width: no side scroll, and the edit panel opens.
    const phone = await adminTab({ width: 375, height: 812 });
    check('9: /admin/events has no horizontal scroll at 375 px', await noSideScroll(phone.page));
    await phone.page.getByRole('button', { name: 'Edit Pi Day Circles', exact: true }).click();
    await panelOf(phone.page).getByLabel(/^Title/).waitFor();
    check('9: the edit panel opens at 375 px without side scroll', await noSideScroll(phone.page) && await panelOf(phone.page).getByRole('button', { name: 'Reset to the original words' }).isVisible());
    check('9: no page errors at 375 px', phone.errors.length === 0, phone.errors.join(' | '));
    await phone.context.close();
  }
  // Item 16: on a site without accounts there is no "Plan your own", and a plan link says
  // planning is not switched on.
  {
    const { context, page, errors } = await calendarContext({ width: 375, height: 812 }, '2027-02-14T18:00:00Z');
    await page.goto(`${BASE}/events`);
    await page.locator('.events-row').first().waitFor();
    check('16: no "Plan your own" block without accounts', await page.getByRole('heading', { name: 'Plan your own' }).count() === 0);
    await page.goto(`${BASE}/plan/AAAAAAAAAAAAAAAAAAAAAA`);
    await page.getByText('Event planning isn’t switched on for this site.').waitFor();
    check('16: a plan link says planning is not switched on', await page.getByText('Planned by a Drawesome member, not by Drawesome.').isVisible());
    check('16: no horizontal scroll, no page errors', await noSideScroll(page) && errors.length === 0, errors.join(' | '));
    await context.close();
  }
  }

  await planningChecks();
  console.log(`\n${passed} checks passed`);
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await new Promise((done) => { child.once('exit', done); setTimeout(done, 9000); });
  rmSync(dataDir, { recursive: true, force: true });
  await stopPlanning();
}

// ---- Items 10 to 15: planning, with accounts --------------------------------------------------

// --shots=<dir> saves phone screenshots of the planning pages there (for a look by eye).
async function shot(page, name) {
  const dir = (process.argv.find((a) => a.startsWith('--shots=')) || '').slice('--shots='.length);
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

async function stopPlanning() {
  if (!planning) return;
  if (planning.child) {
    planning.child.kill('SIGTERM');
    await new Promise((done) => { planning.child.once('exit', done); setTimeout(done, 9000); });
  }
  planning.pb?.close();
  rmSync(planning.tmp, { recursive: true, force: true });
}

// Fake JWT-shaped tokens: the browser's account library reads `exp` (against the pages'
// fixed 2027 clock, hence the far expiry); the mock account service maps the token back
// to the id. Never a real account.
function b64(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function jwt(id) { return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.parse('2031-01-01T00:00:00Z') / 1000) })}.sig`; }
function idOf(token) {
  try { return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id; } catch { return null; }
}

async function planningChecks() {
  const tmp = mkdtempSync(join(tmpdir(), 'events-plan-'));
  planning = { tmp };
  // The mock account service.
  const pb = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh') {
      const id = idOf(req.headers.authorization);
      if (!id) return res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ token: req.headers.authorization, record: { id, name: `Tester ${id}`, email: `${id}@example.test`, verified: true } }));
    }
    if (req.url === '/api/collections/users/auth-methods') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ oauth2: { providers: [] } }));
    return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
  });
  planning.pb = pb;
  pb.listen(0, '127.0.0.1');
  await once(pb, 'listening');
  const PB = `http://127.0.0.1:${pb.address().port}`;

  // A build that knows the account service (VITE_PB_URL), in its own runtime folder.
  const runtime = join(tmp, 'rt');
  const envDir = join(tmp, 'rt-env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${PB}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(tmp, 'vite-cache'), publicDir: join(ROOT, 'public'), logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] }, build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });

  const AT = '2027-03-01T18:00:00Z';
  const planData = join(tmp, 'data');
  mkdirSync(planData);
  const planClock = join(planData, 'events-clock.txt');
  writeFileSync(planClock, AT);
  const planPort = await freePort();
  const PBASE = `http://127.0.0.1:${planPort}`;
  const planChild = spawn(process.execPath, ['server.js'], {
    cwd: runtime,
    env: {
      ...process.env, PORT: String(planPort), HOST: '127.0.0.1', DATA_DIR: planData, NODE_ENV: 'test', AUTO_CLOSE: 'off',
      PB_URL: PB, POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '',
      EVENTS_CLOCK_FILE: planClock, EVENT_PLANNING_ENABLED: 'true', FRIEND_MESSAGES_ENABLED: '', ADMIN_KEY,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  planning.child = planChild;
  let planLogs = '';
  planChild.stdout.on('data', (d) => { planLogs += d; });
  planChild.stderr.on('data', (d) => { planLogs += d; });
  for (let i = 0; i < 150; i += 1) {
    if (planChild.exitCode !== null) throw new Error(planLogs);
    try { if ((await fetch(`${PBASE}/healthz`)).ok) break; } catch { /* starting */ }
    await delay(100);
  }
  const api = async (path, { method = 'GET', as = null, body } = {}) => {
    const res = await fetch(`${PBASE}${path}`, {
      method, headers: { ...(as ? { Authorization: `Bearer ${jwt(as)}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const den = await api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'friends', title: 'Dragon den' } });
  const open = await api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'kid_safe', title: 'Open doodles' } });
  assert.equal(den.status, 200, JSON.stringify(den.body));
  assert.equal(open.status, 200, JSON.stringify(open.body));

  // `ip`: the address the server sees (cf-connecting-ip, believed from a loopback peer), so
  // two people can report from two addresses (one person counts once, fix round 1 D6).
  async function personContext({ viewport, timezoneId, as = null, fixed = AT, ip = null }) {
    const context = await browser.newContext({
      viewport, serviceWorkers: 'block', timezoneId, isMobile: viewport.width < 500, hasTouch: viewport.width < 500,
      ...(ip ? { extraHTTPHeaders: { 'cf-connecting-ip': ip } } : {}),
    });
    if (fixed) await context.clock.setFixedTime(new Date(fixed));
    await context.addInitScript(() => { localStorage.setItem('happypaint:welcomed:v1', '1'); });
    if (as) {
      await context.addInitScript(([tok, who]) => {
        localStorage.setItem('pocketbase_auth', JSON.stringify({ token: tok, record: { id: who, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${who}`, email: `${who}@example.test` } }));
      }, [jwt(as), as]);
    }
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    return { context, page, errors };
  }

  // Item 10: the host opens the sheet from /events; the room picker lists only the rooms
  // the server says they may plan for. Item 11: a time in the daylight-saving gap.
  let gapPlanId = '';
  {
    const { context, page, errors } = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'America/Los_Angeles', as: 'host' });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: PBASE });
    await page.goto(`${PBASE}/events`);
    await page.getByRole('heading', { name: 'Plan your own' }).waitFor();
    const headingY = async (name) => (await page.getByRole('heading', { name, exact: true }).boundingBox())?.y ?? -1;
    const [anytimeY, planOwnY] = [await headingY('Anytime invitations'), await headingY('Plan your own')];
    check('10: "Plan your own" comes after "Anytime invitations" (spec 5.7.1)', anytimeY >= 0 && planOwnY > anytimeY, `${anytimeY} / ${planOwnY}`);
    await page.getByRole('button', { name: 'Plan an event →' }).click();
    const sheet = page.getByRole('dialog', { name: 'Plan an event' });
    await sheet.waitFor();
    await sheet.getByLabel('Room').waitFor();
    const options = await sheet.getByLabel('Room').locator('option').allInnerTexts();
    const allowed = (await api('/api/plans/rooms', { as: 'host' })).body.rooms.map((r) => r.title || r.code);
    check('10: the room picker lists exactly the rooms /api/plans/rooms returns', JSON.stringify(options) === JSON.stringify(allowed) && options.length === 1 && options[0] === 'Dragon den', `${options} vs ${allowed}`);
    check('10: the time zone defaults to the browser\'s', await sheet.locator('#plan-sheet-zone').inputValue() === 'America/Los_Angeles');
    check('10: the sheet fits a 375 px phone', await noSideScroll(page));
    await shot(page, 'plan-sheet-375');
    await sheet.getByLabel('Name').fill('Dragon drawing party');
    await sheet.getByLabel('My own idea').fill('Dragons who bake cookies');
    await sheet.getByLabel('Day').fill('2027-03-14');
    await sheet.getByLabel('Time', { exact: true }).fill('02:30');
    await sheet.getByRole('button', { name: 'Make the link' }).click();
    const gap = sheet.getByRole('alert').filter({ hasText: 'the clocks change' });
    await gap.waitFor();
    const gapText = await gap.innerText();
    check('11: a time in the daylight-saving gap is explained first', gapText === "There's no 2:30 AM on Sunday, March 14 in Los Angeles (the clocks change). It will start at 3:30 AM instead.", gapText);
    check('11: nothing was created on the first tap', (await api('/api/me/plans', { as: 'host' })).body.created.length === 0);
    await sheet.getByRole('button', { name: 'Make the link' }).click();
    const ready = page.getByRole('dialog', { name: 'Your event is ready' });
    await ready.waitFor();
    await shot(page, 'plan-ready-375');
    const link = await ready.getByLabel('Event link').inputValue();
    gapPlanId = link.split('/plan/')[1] || '';
    check('11: the second tap creates the plan and shows its link', /^[A-Za-z0-9_-]{22}$/.test(gapPlanId) && link === `${PBASE}/plan/${gapPlanId}`, link);
    const made = (await api(`/api/plans/${gapPlanId}`, { as: 'host' })).body.plan;
    check('11: it starts at 3:30 AM in Los Angeles (10:30 UTC)', made.startsAt === Date.parse('2027-03-14T10:30:00Z') && made.tz === 'America/Los_Angeles');
    await ready.getByRole('button', { name: 'Copy link' }).click();
    await ready.getByText('Link copied.').waitFor();
    check('11: the link copies', await page.evaluate(() => navigator.clipboard.readText()) === link);
    check('11: the plan links are plain links', await ready.getByRole('link', { name: 'Open the event page' }).getAttribute('href') === `/plan/${gapPlanId}`);
    await ready.getByRole('button', { name: 'Close' }).click();
    await page.locator('.events-plan .events-plan-row', { hasText: 'Dragon drawing party' }).waitFor();
    await page.locator('.events-plan').scrollIntoViewIfNeeded();
    await shot(page, 'events-plan-375');
    check('10: the new plan is under My events, in the viewer\'s time', (await page.locator('.events-plan .events-plan-row').first().textContent()).includes('Your event · 3:30 AM'));
    check('10/11: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Items 12 and 13: a guest in New York sees the time in their own zone and nothing about
  // where the host is; the owner, travelling, sees the zone they picked.
  const made = await api('/api/plans', {
    method: 'POST', as: 'host',
    body: { room: den.body.code, title: 'Cookie dragons', theme: 'Dragons who bake cookies', startsAt: Date.parse('2027-03-07T00:00:00Z'), durationMin: 60, tz: 'America/Los_Angeles' },
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const planId = made.body.plan.id;
  {
    const { context, page, errors } = await personContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York' });
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await page.goto(`${PBASE}/plan/${planId}`);
    await page.getByRole('heading', { name: 'Cookie dragons' }).waitFor();
    const text = await page.locator('main').innerText();
    check('12: the guest sees the time in their own zone', text.includes('Saturday, March 6 · 7:00 to 8:00 PM your time (EST)'), text);
    check('12: the "planned by a member" line is there', text.includes('Planned by a Drawesome member, not by Drawesome. Only join if you know who sent you this link.'));
    const html = await page.content();
    check('12: nothing on the page says where the host is', !/Los[ _]Angeles/.test(html));
    check('12: the plan page loads no analytics', !requests.some((u) => u.includes('googletagmanager')));
    check('12: a private room, sign in to draw', text.includes('A private room. You’ll need to sign in to draw.'));
    check('12: signed out, it offers "Sign in to save it"', await page.getByRole('link', { name: 'Sign in to save it' }).isVisible());
    check('12: no horizontal scroll at 390 px', await noSideScroll(page));
    await shot(page, 'plan-page-guest-390');
    const downloading = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Add to my calendar' }).click();
    const file = await downloading;
    const ics = readFileSync(await file.path(), 'utf8');
    check('13: "Add to my calendar" downloads the event at the right UTC time', /\r\nDTSTART:20270307T000000Z\r\n/.test(ics) && /\r\nDTEND:20270307T010000Z\r\n/.test(ics) && ics.includes('TRIGGER:-PT15M'));
    // The plan made on the phone in item 11 opens the same way in New York.
    await page.goto(`${PBASE}/plan/${gapPlanId}`);
    await page.getByRole('heading', { name: 'Dragon drawing party' }).waitFor();
    const gapText = await page.locator('main').innerText();
    check('12: the phone-made plan shows New York time and no host city', gapText.includes('Sunday, March 14 · 6:30 to 7:30 AM your time (EDT)')
      && !/Los[ _]Angeles/.test(await page.content()), gapText);
    check('12/13: no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }
  {
    const { context, page, errors } = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'Europe/London', as: 'host' });
    await page.goto(`${PBASE}/plan/${planId}`);
    await page.getByRole('heading', { name: 'Cookie dragons' }).waitFor();
    check('12: the planner (in another zone) sees the time zone they picked', await page.getByText('(4:00 PM in Los Angeles, the time zone you picked)').isVisible());
    check('12: the planner gets Change and Cancel, not Report', await page.getByRole('button', { name: 'Change' }).isVisible()
      && await page.getByRole('button', { name: 'Cancel this event' }).isVisible() && await page.getByRole('button', { name: 'Report this event' }).count() === 0);
    await page.getByRole('button', { name: 'Change' }).click();
    const edit = page.getByRole('dialog', { name: 'Change your event' });
    await edit.getByLabel('Name').fill('Cookie dragons party');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('heading', { name: 'Cookie dragons party' }).waitFor();
    check('12: the planner can change the name (sequence + 1)', (await api(`/api/plans/${planId}`)).body.plan.sequence === 1);
    check('12: owner page has no errors and no side scroll', errors.length === 0 && await noSideScroll(page), errors.join(' | '));
    await context.close();
  }

  // Item 14: in the studio, the host's Invite sheet offers "Plan an event for this room";
  // another signed-in member's does not.
  for (const [who, expected] of [['host', true], ['cousin', false]]) {
    const { context, page, errors } = await personContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC', as: who, fixed: null });
    await page.goto(`${PBASE}/join/${den.body.code}`);
    await page.locator('.overlay-canvas').waitFor({ timeout: 20000 });
    await delay(1200);
    await page.locator('.fab-invite:visible, .mp-invite:visible').first().click();
    await page.locator('.share-invite-btn').first().waitFor();
    const offered = await page.getByRole('button', { name: 'Plan an event for this room' }).count() > 0;
    check(`14: ${who} ${expected ? 'sees' : 'does not see'} "Plan an event for this room"`, offered === expected);
    if (expected) {
      await page.getByRole('button', { name: 'Plan an event for this room' }).click();
      const sheet = page.getByRole('dialog', { name: 'Plan an event' });
      await sheet.waitFor();
      check('14: from the studio the room is fixed', await sheet.getByText('In Dragon den').isVisible());
      await sheet.getByRole('button', { name: 'Cancel' }).click();
    }
    check(`14: no page errors (${who})`, errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Step 12 (friend messages off on this server): the owner of a plan with an accepted
  // friend gets no "Invite friends".
  {
    await api('/api/friends/profile', { method: 'POST', as: 'host', body: { name: 'Hosty' } });
    const cousinCode = (await api('/api/friends/profile', { method: 'POST', as: 'cousin', body: { name: 'Cousin' } })).body.self.code;
    await api('/api/friends/request', { method: 'POST', as: 'host', body: { code: cousinCode } });
    const hostCode = (await api('/api/friends', { as: 'host' })).body.self.code;
    const accepted = await api('/api/friends/accept', { method: 'POST', as: 'cousin', body: { code: hostCode } });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const { context, page, errors } = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'America/Los_Angeles', as: 'host' });
    await page.goto(`${PBASE}/plan/${planId}`);
    await page.getByRole('button', { name: 'Change' }).waitFor();
    await delay(600);
    check('12 (invites): with friend messages off the owner gets no "Invite friends"', await page.getByRole('button', { name: 'Invite friends' }).count() === 0);
    check('12 (invites): no page errors (messages off)', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Item 15: two reports from two people hold the plan; the page then says it is being checked.
  {
    const guest = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'America/New_York' });
    await guest.page.goto(`${PBASE}/plan/${planId}`);
    await guest.page.getByRole('button', { name: 'Report this event' }).click();
    await guest.page.getByLabel('What’s wrong? (optional)').fill('Not sure about this one');
    await guest.page.getByRole('button', { name: 'Send report' }).click();
    await guest.page.getByText('Thanks. Drawesome will check it.').waitFor();
    check('15: a first report is received', (await api(`/api/plans/${planId}`)).body.plan.status === 'scheduled');
    const cousin = await personContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/Chicago', as: 'cousin', ip: '198.51.100.7' });
    await cousin.page.goto(`${PBASE}/plan/${planId}`);
    await cousin.page.getByRole('button', { name: 'Report this event' }).click();
    await cousin.page.getByRole('button', { name: 'Send report' }).click();
    await cousin.page.getByText('Thanks. Drawesome will check it.').waitFor();
    await guest.page.reload();
    await guest.page.getByText('Drawesome is checking this event. Try again later.').waitFor();
    await shot(guest.page, 'plan-held-375');
    check('15: after the second report the page shows the held message and none of the words', !(await guest.page.content()).includes('Cookie dragons'));
    check('15: no page errors', guest.errors.length === 0 && cousin.errors.length === 0, [...guest.errors, ...cousin.errors].join(' | '));
    await guest.context.close();
    await cousin.context.close();
  }

  // Story 9: a moderator restores (or removes) the held plan from /admin/events.
  {
    const { context, page, errors } = await personContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'UTC' });
    await page.goto(`${PBASE}/admin/events`);
    await page.getByPlaceholder('admin key').fill(ADMIN_KEY);
    await page.keyboard.press('Enter');
    const section = page.locator('section', { has: page.getByRole('heading', { name: 'Reported plans' }) });
    const row = section.locator('tr', { hasText: 'Cookie dragons party' });
    await row.waitFor();
    check('15 (admin): the held plan is listed with its two reports', (await row.innerText()).includes('held (reports)') && (await row.locator('td').nth(4).innerText()) === '2');
    await row.getByRole('button', { name: 'Restore' }).click();
    await section.locator('tr', { hasText: 'Cookie dragons party' }).filter({ hasText: 'scheduled' }).waitFor().catch(() => {});
    check('15 (admin): Restore brings the plan back', (await api(`/api/plans/${planId}`)).body.plan.title === 'Cookie dragons party');
    check('15 (admin): no page errors', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // Fix round 3, D25: 20 minutes before item 11's plan, the private room shows the plan's
  // theme in the prompt chip AND the private-room notice in the row under it. (The notice
  // used to sit on top of the theme, the only sign of the event in the room, until it was
  // dismissed.)
  writeFileSync(planClock, '2027-03-14T10:10:00Z');
  for (const viewport of [{ width: 375, height: 667 }, { width: 1280, height: 800 }]) {
    const tag = `${viewport.width}px`;
    const { context, page, errors } = await personContext({ viewport, timezoneId: 'America/Los_Angeles', as: 'host', fixed: null });
    await page.goto(`${PBASE}/join/${den.body.code}`);
    const theme = page.locator('.room-prompt-chip', { hasText: 'Dragon drawing party: Dragons who bake cookies' });
    await theme.waitFor({ timeout: 20000 });
    await page.locator('.room-prompt-chip', { hasText: PRIVATE_ROOM_NOTE }).waitFor({ timeout: 10000 });
    await page.locator('.load-curtain').waitFor({ state: 'detached', timeout: 20000 });
    await delay(400);
    const notes = await page.evaluate(() => [...document.querySelectorAll('.room-prompt-chip')].map((el) => {
      const box = el.getBoundingClientRect();
      const words = el.querySelector('span').getBoundingClientRect();
      const close = el.querySelector('button[aria-label]').getBoundingClientRect();
      const wordsHit = document.elementFromPoint(words.left + 8, words.top + words.height / 2);
      const closeHit = document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2);
      return {
        text: el.innerText.replace(/\s+/g, ' ').trim(), top: Math.round(box.top), bottom: Math.round(box.bottom),
        onScreen: box.left >= 0 && box.right <= document.documentElement.clientWidth,
        wordsOnTop: !!wordsHit && el.contains(wordsHit), closeOnTop: !!closeHit && el.contains(closeHit),
        covers: [wordsHit, closeHit].filter((hit) => hit && !el.contains(hit)).map((hit) => `${hit.tagName}.${String(hit.className).slice(0, 40)}`),
      };
    }));
    const [first, second] = notes;
    check(`${tag} D25: the theme chip comes first and the private-room notice is in the row under it`, notes.length === 2
      && first.text.includes('Dragon drawing party: Dragons who bake cookies') && second.text.includes('Private room') && second.top >= first.bottom, JSON.stringify(notes));
    check(`${tag} D25: both notes are on screen, readable and dismissable (nothing covers their words or ✕)`, notes.every((n) => n.onScreen && n.wordsOnTop && n.closeOnTop), JSON.stringify(notes));
    // The host's symmetry picker drops below the notes rather than under the notice.
    const picker = await page.locator('.symmetry-panel select').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { top: Math.round(box.top), onTop: !!hit && (hit === el || el.contains(hit)) };
    });
    check(`${tag} D25: the host's symmetry picker is below the notes and nothing covers it`, picker.onTop && picker.top >= second.bottom, JSON.stringify(picker));
    await page.getByRole('button', { name: 'Dismiss prompt' }).click();
    await theme.waitFor({ state: 'detached' });
    const alone = await page.locator('.room-prompt-chip').evaluate((el) => Math.round(el.getBoundingClientRect().top));
    check(`${tag} D25: with the theme dismissed, the notice moves up into the first row`, alone === first.top, `${alone} vs ${first.top}`);
    // Focused round 2, P1: the notice on its own still leaves the symmetry picker clear.
    const lone = await noticeAndPicker(page);
    check(`${tag} P1: with the theme dismissed, the symmetry picker is below the notice and nothing covers it`, lone.ok, JSON.stringify(lone));
    check(`${tag} D25: no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
  // Focused round 2, P1: a fresh private room with no plan shows the notice alone, where
  // the prompt chip would be. On phones it used to cover the host's symmetry picker.
  const bare = await api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'friends', title: 'Bare den' } });
  assert.equal(bare.status, 200, JSON.stringify(bare.body));
  for (const viewport of [{ width: 375, height: 667 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const tag = `${viewport.width}px`;
    const { context, page, errors } = await personContext({ viewport, timezoneId: 'America/Los_Angeles', as: 'host', fixed: null });
    await page.goto(`${PBASE}/join/${bare.body.code}`);
    await page.locator('.room-prompt-chip', { hasText: PRIVATE_ROOM_NOTE }).waitFor({ timeout: 20000 });
    await page.locator('.symmetry-panel select').waitFor({ timeout: 10000 });
    await page.locator('.load-curtain').waitFor({ state: 'detached', timeout: 20000 });
    await delay(400);
    const lone = await noticeAndPicker(page);
    check(`${tag} P1: in a private room with no prompt, the notice is alone and the host's symmetry picker is below it, uncovered`,
      lone.ok && lone.notes === 1, JSON.stringify(lone));
    check(`${tag} P1: no page errors`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
  writeFileSync(planClock, AT);

  await inviteChecks({ runtime, PB, AT, personContext });
}

// ---- Spec step 12: friend invites, on a server with FRIEND_MESSAGES_ENABLED=true -------------
async function inviteChecks({ runtime, PB, AT, personContext }) {
  const data = join(planning.tmp, 'invites-data');
  mkdirSync(data);
  const clock = join(data, 'events-clock.txt');
  writeFileSync(clock, AT);
  const invitePort = await freePort();
  const IBASE = `http://127.0.0.1:${invitePort}`;
  let server = null;
  async function start(friendMessages) {
    const proc = spawn(process.execPath, ['server.js'], {
      cwd: runtime,
      env: {
        ...process.env, PORT: String(invitePort), HOST: '127.0.0.1', DATA_DIR: data, NODE_ENV: 'test', AUTO_CLOSE: 'off',
        PB_URL: PB, POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '',
        EVENTS_CLOCK_FILE: clock, EVENT_PLANNING_ENABLED: 'true', FRIEND_MESSAGES_ENABLED: friendMessages ? 'true' : '', ADMIN_KEY,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { out += d; });
    for (let i = 0; i < 150; i += 1) {
      if (proc.exitCode !== null) throw new Error(out);
      try { if ((await fetch(`${IBASE}/healthz`)).ok) break; } catch { /* starting */ }
      await delay(100);
    }
    server = proc;
  }
  async function stop() {
    if (!server) return;
    const proc = server;
    server = null;
    proc.kill('SIGTERM');
    await new Promise((done) => { proc.once('exit', done); setTimeout(done, 9000); });
  }
  const api = async (path, { method = 'GET', as = null, body } = {}) => {
    const res = await fetch(`${IBASE}${path}`, {
      method, headers: { ...(as ? { Authorization: `Bearer ${jwt(as)}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  try {
    await start(true);
    const den = await api('/api/rooms', { method: 'POST', as: 'host', body: { audience: 'friends', title: 'Dragon den' } });
    assert.equal(den.status, 200, JSON.stringify(den.body));
    const hostCode = (await api('/api/friends/profile', { method: 'POST', as: 'host', body: { name: 'Hosty' } })).body.self.code;
    const friendCode = (await api('/api/friends/profile', { method: 'POST', as: 'friend', body: { name: 'Frida' } })).body.self.code;
    await api('/api/friends/request', { method: 'POST', as: 'host', body: { code: friendCode } });
    assert.equal((await api('/api/friends/accept', { method: 'POST', as: 'friend', body: { code: hostCode } })).status, 200);
    const made = await api('/api/plans', {
      method: 'POST', as: 'host',
      body: { room: den.body.code, title: 'Robot races', theme: 'Robots on bikes', startsAt: Date.parse('2027-03-07T00:00:00Z'), durationMin: 60, tz: 'America/Los_Angeles' },
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const id = made.body.plan.id;

    // The host invites the friend from the plan page on a phone.
    {
      const { context, page, errors } = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'America/Los_Angeles', as: 'host' });
      await page.goto(`${IBASE}/plan/${id}`);
      await page.getByRole('button', { name: 'Invite friends' }).click();
      const group = page.getByRole('group', { name: 'Invite friends' });
      await group.getByRole('checkbox', { name: 'Frida' }).check();
      await page.getByRole('button', { name: 'Invite', exact: true }).click();
      await page.getByText('Invited Frida.', { exact: false }).waitFor();
      check('12 (invites): the owner invites an accepted friend from the plan page', (await api(`/api/plans/${id}`, { as: 'host' })).body.plan.invitedFriends.some((f) => f.name === 'Frida'));
      check('12 (invites): an invited friend shows as invited and cannot be ticked again', await group.getByRole('checkbox', { name: /Frida/ }).isDisabled());
      check('12 (invites): no horizontal scroll at 375 px', await noSideScroll(page));
      await shot(page, 'plan-invite-375');
      check('12 (invites): no page errors (owner)', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // The friend sees it under My events on /events, in their own time.
    {
      const { context, page, errors } = await personContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', as: 'friend' });
      await page.goto(`${IBASE}/events`);
      const row = page.locator('.events-plan .events-plan-row', { hasText: 'Robot races' });
      await row.waitFor();
      check('12 (invites): the invited friend sees it on /events, in their own time', (await row.textContent()).includes('Invited · 7:00 PM'));
      check('12 (invites): the row is a plain link to the plan', await row.getAttribute('href') === `/plan/${id}`);
      check('12 (invites): no page errors (friend)', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    // Friend messages switched off: nothing shows, and the owner gets no "Invite friends".
    await stop();
    await start(false);
    {
      const { context, page, errors } = await personContext({ viewport: { width: 390, height: 844 }, timezoneId: 'America/New_York', as: 'friend' });
      await page.goto(`${IBASE}/events`);
      await page.getByRole('heading', { name: 'Plan your own' }).waitFor();
      await delay(800);
      check('12 (invites): with friend messages off the invitation no longer shows', await page.locator('.events-plan-row', { hasText: 'Robot races' }).count() === 0);
      check('12 (invites): no page errors (friend, messages off)', errors.length === 0, errors.join(' | '));
      await context.close();
    }
    {
      const { context, page, errors } = await personContext({ viewport: { width: 375, height: 812 }, timezoneId: 'America/Los_Angeles', as: 'host' });
      await page.goto(`${IBASE}/plan/${id}`);
      await page.getByRole('button', { name: 'Change' }).waitFor();
      await delay(600);
      check('12 (invites): with friend messages off the owner gets no "Invite friends"', await page.getByRole('button', { name: 'Invite friends' }).count() === 0);
      check('12 (invites): no page errors (owner, messages off)', errors.length === 0, errors.join(' | '));
      await context.close();
    }
  } finally {
    await stop();
  }
}
