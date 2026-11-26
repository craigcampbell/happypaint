/* eslint-env node */
// The events calendar in a real server.js (spec 10.2, first file). Every server runs on
// an OS-assigned port with a scratch data folder, no accounts and no paid services
// (test/harness/botsServer.mjs), and reads "now" from EVENTS_CLOCK_FILE in that folder.
//   npm run build   (once: the page checks need dist/)
//   node --test test/events.integration.mjs
//
// Items covered so far (the spec's numbering): 1 (the calendar API and the pages that
// already render), 2, 3, 4 and 17. Later stages add 5 to 16 and 18, and the rest of 1
// (/events/<id>, /plan/<id>, the /api/plans routes) as those parts are built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, scratchDataDir, ADMIN_KEY } from './harness/botsServer.mjs';
import { parseIcs } from './harness/icsReader.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = existsSync(join(ROOT, 'dist', 'index.html'));

async function calendarServer(t, at, extraEnv = {}) {
  const dataDir = scratchDataDir();
  const clockFile = join(dataDir, 'events-clock.txt');
  writeFileSync(clockFile, at);
  const server = await startServer({ EVENTS_CLOCK_FILE: clockFile, ...extraEnv }, { dataDir });
  t.after(() => server.stop());
  const get = (path, headers = {}) => fetch(`${server.base}${path}`, { headers });
  const setClock = (iso) => writeFileSync(clockFile, iso);
  return { ...server, get, setClock };
}

test('1. without accounts: the calendar works and planning is off; the anonymous pages still render', async (t) => {
  const s = await calendarServer(t, '2026-12-01T12:00:00Z');
  const res = await s.get('/api/calendar');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.planning, false);
  assert.equal(body.today, '2026-12-01');
  assert.ok(body.occurrences.length > 40);
  if (!BUILT) {
    t.diagnostic('dist/ is missing: run npm run build to check the pages');
    return;
  }
  for (const path of ['/events', '/draw', '/join/EVENTS']) {
    const page = await s.get(path);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get('content-type'), /text\/html/, path);
  }
});

test('2. /api/calendar: the default range, an explicit range, and the refused ranges', async (t) => {
  const s = await calendarServer(t, '2026-12-01T12:00:00Z');
  let res = await s.get('/api/calendar');
  let body = await res.json();
  assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(body.from, '2026-12-01');
  assert.equal(body.to, '2027-12-31');
  assert.equal(body.occurrences[0].key, 'hanukkah:2026-12-05');
  res = await s.get('/api/calendar?from=2027-02-01&to=2027-02-28');
  body = await res.json();
  assert.deepEqual(body.occurrences.map((o) => o.id), ['lunar-new-year', 'valentines-day']);
  const valentines = body.occurrences[1];
  assert.deepEqual(valentines, {
    key: 'valentines-day:2027-02-14', id: 'valentines-day', title: "Valentine's Day", emoji: '💌', kind: 'holiday', region: 'world',
    start: '2027-02-14', end: '2027-02-14', prompt: 'Draw a kindness card for someone.', note: null, href: '/events/valentines-day',
    // EVENTS is not a featured room until the next step, so its events show no room yet.
    room: null,
  });
  const patricks = (await (await s.get('/api/calendar?from=2027-03-17&to=2027-03-17')).json()).occurrences[0];
  assert.equal(patricks.room.code, 'RAINBOW');
  assert.equal(typeof patricks.room.title, 'string');
  for (const query of ['?from=2026-01-01&to=2027-02-05', '?from=2027-02-01&to=2027-01-31', '?from=2025-12-01&to=2026-01-31', '?from=2027-1-1']) {
    res = await s.get(`/api/calendar${query}`);
    assert.equal(res.status, 400, query);
    assert.deepEqual(await res.json(), { error: 'bad_range' });
  }
});

test('3. series pages: drafts and link-outs are 404; dates, sharing and sources are right', async (t) => {
  const s = await calendarServer(t, '2026-12-01T12:00:00Z');
  assert.equal((await s.get('/api/calendar/superhero-week')).status, 404);
  assert.equal((await s.get('/api/calendar/inktober')).status, 404);
  const valentines = await (await s.get('/api/calendar/valentines-day')).json();
  assert.equal(valentines.next.start, '2027-02-14');
  assert.equal(valentines.sharing.open, false);
  assert.equal(valentines.sharing.opens, '2027-02-06T10:00:00.000Z');
  assert.equal(valentines.disclaimer, null);
  const oz = await (await s.get('/api/calendar/oz-day')).json();
  assert.equal(new URL(oz.series.sourceUrl).hostname, 'www.gutenberg.org');
  assert.equal(Object.hasOwn(oz.series, 'verifySource'), false);
  assert.equal(Object.hasOwn(oz.series, 'published'), false);
  assert.match(oz.disclaimer, /independent fan week/i);
  // The clock file moves "now" for the calendar.
  s.setClock('2027-02-10T00:00:00Z');
  assert.equal((await (await s.get('/api/calendar/valentines-day')).json()).sharing.open, true);
});

test('4. event.ics and feed.ics are text/calendar and pass the strict reader', async (t) => {
  const s = await calendarServer(t, '2026-12-01T12:00:00Z');
  let res = await s.get('/api/calendar/valentines-day/event.ics');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="drawesome-valentines-day.ics"');
  const one = parseIcs(await res.text());
  assert.equal(one.events.length, 1);
  assert.equal(one.events[0].UID, 'valentines-day-2027-02-14@drawesome.art');
  assert.equal(one.events[0]['DTEND;VALUE=DATE'], '20270215');
  res = await s.get('/api/calendar/feed.ics');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  const feed = parseIcs(await res.text());
  assert.equal(feed.calendar['X-WR-CALNAME'], 'Drawesome drawing days');
  assert.ok(feed.events.length > 40);
  assert.ok(feed.events.every((e) => e.URL.startsWith('https://drawesome.art/')));
  assert.equal((await s.get('/api/calendar/superhero-week/event.ics')).status, 404);
});

test('17. admin: 401 without the key; a saved series shows publicly; a stale revision is 409', async (t) => {
  const s = await calendarServer(t, '2026-12-01T12:00:00Z');
  const admin = (path, method = 'GET', body) => fetch(`${s.base}${path}`, {
    method,
    headers: { 'x-admin-key': ADMIN_KEY, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal((await s.get('/api/admin/event-calendar')).status, 401);
  assert.equal((await fetch(`${s.base}/api/admin/event-calendar/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: 0, settings: { faith: false } }) })).status, 401);
  const doc = await (await admin('/api/admin/event-calendar')).json();
  assert.equal(doc.revision, 0);
  assert.equal(doc.series.length, 48);
  let res = await admin('/api/admin/event-calendar/series/valentines-day', 'PUT', { revision: 0, series: { prompt: 'Draw a card for a friend far away.' } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revision, 1);
  assert.equal((await (await s.get('/api/calendar/valentines-day')).json()).series.prompt, 'Draw a card for a friend far away.');
  res = await admin('/api/admin/event-calendar/series/valentines-day', 'PUT', { revision: 0, series: { prompt: 'Stale words.' } });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'revision_conflict', revision: 1 });
  assert.equal((await (await s.get('/api/calendar/valentines-day')).json()).series.prompt, 'Draw a card for a friend far away.');
  // The edit survives a restart (it lives in DATA_DIR/.event-calendar.json).
  assert.ok(existsSync(join(s.dataDir, '.event-calendar.json')));
});
