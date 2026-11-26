/* global document, localStorage */
// The events calendar in a real browser (spec 10.3), against the built app and an
// isolated server.js: an OS-assigned port, a scratch data folder, no accounts, no paid
// services, and the calendar clock moved through EVENTS_CLOCK_FILE (NODE_ENV=test).
//   npm run build && node scripts/events-ui-verify.mjs
//
// Items covered (the spec's numbering): 1 to 9; also the Event Jam card on /rooms (spec
// step 4's check) and publishing a draft from /admin/events (spec step 8's check). Not yet (planning arrives with spec steps 10 and 11): items 10 to 16.
// Phone widths (375, 390) run items 1 to 5, 7 and 8; item 6 uses the desktop studio
// menu, where the Wall button lives. The calendar pages use the viewer's own date, so
// their browser contexts get a fixed clock that matches the server's EVENTS_CLOCK_FILE.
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
    check(`${tag} 1: the list view is the default`, await page.getByRole('link', { name: 'List', exact: true }).getAttribute('aria-current') === 'page');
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
  console.log(`\n${passed} checks passed`);
} finally {
  await browser?.close();
  child.kill('SIGTERM');
  await new Promise((done) => { child.once('exit', done); setTimeout(done, 9000); });
  rmSync(dataDir, { recursive: true, force: true });
}
