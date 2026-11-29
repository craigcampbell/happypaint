/* eslint-env node */
// The events calendar in a real server.js (spec 10.2, first file). Every server runs on
// an OS-assigned port with a scratch data folder, no accounts and no paid services
// (test/harness/botsServer.mjs), and reads "now" from EVENTS_CLOCK_FILE in that folder.
//   npm run build   (once: the page checks need dist/)
//   node --test test/events.integration.mjs
//
// Items covered (the spec's numbering): 1 to 18.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, scratchDataDir, ADMIN_KEY, joinRoom, writeRoomFiles, readRoomMeta, sleep } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { parseIcs } from './harness/icsReader.mjs';
import { dailyChallenge } from '../server/dailyChallenges.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = existsSync(join(ROOT, 'dist', 'index.html'));

async function calendarServer(t, at, extraEnv = {}, { dataDir: given } = {}) {
  const dataDir = given || scratchDataDir();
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
  // Planning needs accounts: every plan route says so (the public read says planning is off).
  const id = 'A'.repeat(22);
  for (const [path, method, error] of [['/api/plans', 'POST', 'accounts_unconfigured'], [`/api/plans/${id}`, 'GET', 'planning_disabled'],
    [`/api/plans/${id}`, 'PATCH', 'accounts_unconfigured'], [`/api/plans/${id}`, 'DELETE', 'accounts_unconfigured'],
    [`/api/plans/${id}/event.ics`, 'GET', 'accounts_unconfigured'], [`/api/plans/${id}/save`, 'PUT', 'accounts_unconfigured'],
    [`/api/plans/${id}/report`, 'POST', 'accounts_unconfigured'], ['/api/plans/rooms', 'GET', 'accounts_unconfigured'],
    ['/api/me/plans', 'GET', 'accounts_unconfigured']]) {
    const planRes = await fetch(`${s.base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' });
    assert.equal(planRes.status, 503, `${method} ${path}`);
    assert.deepEqual(await planRes.json(), { error }, `${method} ${path}`);
  }
  if (!BUILT) {
    t.diagnostic('dist/ is missing: run npm run build to check the pages');
    return;
  }
  for (const path of ['/events', '/events/valentines-day', '/draw', '/join/EVENTS', '/plan/AAAAAAAAAAAAAAAAAAAAAA']) {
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
  // The advent calendar starts that very day, so it sorts first (docs/specs/advent.md D17); Hanukkah follows.
  assert.equal(body.occurrences[0].key, 'advent-calendar:2026-12-01');
  assert.equal(body.occurrences[0].href, '/advent');
  assert.equal(body.occurrences[1].key, 'hanukkah:2026-12-05');
  res = await s.get('/api/calendar?from=2027-02-01&to=2027-02-28');
  body = await res.json();
  assert.deepEqual(body.occurrences.map((o) => o.id), ['lunar-new-year', 'valentines-day']);
  const valentines = body.occurrences[1];
  assert.deepEqual(valentines, {
    key: 'valentines-day:2027-02-14', id: 'valentines-day', title: "Valentine's Day", emoji: '💌', kind: 'holiday', region: 'world',
    start: '2027-02-14', end: '2027-02-14', prompt: 'Draw a kindness card for someone.', note: null, href: '/events/valentines-day',
    room: { code: 'EVENTS', title: 'Event Jam' },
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
  assert.equal(doc.series.length, 48); // 47 seeds + the advent calendar (docs/specs/advent.md D17); the October ink draft left on 2026-11-29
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

// ---- The event room and prompts (spec step 4) ------------------------------------

// A featured room's own prompt list, read from server.js so the test follows the source.
const SERVER_SOURCE = readFileSync(join(ROOT, 'server.js'), 'utf8');
function featuredPrompts(code) {
  const line = SERVER_SOURCE.split('\n').find((l) => l.trimStart().startsWith(`{ code: '${code}'`));
  const list = /prompts: (\[.*\])/.exec(line)[1];
  return new Function(`return ${list};`)();
}
const rotation = (code) => { const list = featuredPrompts(code); return list[Math.floor(Date.now() / 86_400_000) % list.length]; };
const lobby = async (s) => (await (await s.get('/api/rooms/public')).json()).rooms;
const lobbyRoom = async (s, code) => (await lobby(s)).find((r) => r.code === code);

async function member(t, s, room) {
  const clients = [];
  t.after(() => Promise.all(clients.map((c) => c.close())));
  return joinRoom(s, clients, room);
}
async function spectator(t, s, room) {
  const c = new SimClient(s.wsBase, { room, name: 'spectator', spectate: true });
  t.after(() => c.close());
  await c.connect();
  await c.waitFor((m) => m.type === 'connected', { timeoutMs: 8000, label: `spectator handshake in ${room}` });
  return c;
}
async function waitForFile(predicate, label, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try { if (predicate()) return; } catch { /* not written yet */ }
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}

test('5. /api/rooms/public lists Event Jam with the event prompt, then the next-up prompt', async (t) => {
  const s = await calendarServer(t, '2027-02-14T20:00:00Z');
  const rooms = await lobby(s);
  const events = rooms.find((r) => r.code === 'EVENTS');
  assert.ok(events, 'EVENTS is in the lobby');
  assert.deepEqual([events.title, events.emoji, events.featured, events.users], ['Event Jam', '📅', true, 0]);
  assert.equal(events.prompt, "💌 Valentine's Day: Draw a kindness card for someone.");
  // Right after Today's Challenge in the lobby.
  const codes = rooms.map((r) => r.code);
  assert.equal(codes.indexOf('EVENTS'), codes.indexOf('DAILY') + 1);
  s.setClock('2027-02-01T12:00:00Z');
  assert.equal((await lobbyRoom(s, 'EVENTS')).prompt, '📅 Next up: Lunar New Year, Feb 6. Warm up: Draw a lantern parade for this year\'s zodiac animal.');
  // Nothing on and nothing within three weeks: Event Jam's own rotating prompts.
  s.setClock('2027-08-20T12:00:00Z');
  assert.ok(featuredPrompts('EVENTS').includes((await lobbyRoom(s, 'EVENTS')).prompt));
  // The Event Jam room is a public, kid-safe featured room.
  const page = await s.get('/api/calendar?from=2027-02-14&to=2027-02-14');
  assert.deepEqual((await page.json()).occurrences[0].room, { code: 'EVENTS', title: 'Event Jam' });
});

test('6. members and spectators get calendarEvent, and the push follows the clock', async (t) => {
  const s = await calendarServer(t, '2027-02-14T20:00:00Z', { EVENTS_TICK_MS: '200' });
  const person = await member(t, s, 'EVENTS');
  assert.equal(person.connected.audience, 'kid_safe');
  assert.deepEqual(person.connected.calendarEvent, { id: 'valentines-day', title: "Valentine's Day", emoji: '💌', href: '/events/valentines-day' });
  assert.equal(person.connected.prompt, "💌 Valentine's Day: Draw a kindness card for someone.");
  const viewer = await spectator(t, s, 'EVENTS');
  assert.equal(viewer.connected.calendarEvent.id, 'valentines-day');
  assert.equal(viewer.connected.prompt, person.connected.prompt);
  await sleep(600); // a few ticks with nothing changed: no push
  assert.equal(person.all('seasonal_prompt').length, 0);
  s.setClock('2027-02-15T13:00:00Z');
  const pushed = await person.waitFor((m) => m.type === 'seasonal_prompt', { timeoutMs: 65_000, label: 'seasonal_prompt after Valentine\'s Day' });
  assert.equal(pushed.calendarEvent, null);
  assert.equal(Object.hasOwn(pushed, 'event'), false, 'no `event` key (the October event state left the protocol on 2026-11-29)');
  assert.ok(pushed.prompt && !pushed.prompt.includes('Valentine'));
  const seen = await viewer.waitFor((m) => m.type === 'seasonal_prompt', { timeoutMs: 5000, label: 'the spectator\'s seasonal_prompt' });
  assert.equal(seen.prompt, pushed.prompt);
  await sleep(600);
  assert.equal(person.all('seasonal_prompt').length, 1, 'exactly one push');
  // The handshake and the lobby agree with the push.
  assert.equal((await lobbyRoom(s, 'EVENTS')).prompt, pushed.prompt);
});

test('6b. a theme-vote winner stored before Valentine\'s Day gives way when the day begins', async (t) => {
  // Live: the vote holds on 2027-02-13 (nothing on), and is cleared once the event holds the room.
  const dataDir = scratchDataDir();
  writeRoomFiles(dataDir, 'EVENTS', { meta: { audience: 'kid_safe', listed: true, title: 'Event Jam', customPrompt: 'Draw a robot band', calendarEventId: null } });
  const s = await calendarServer(t, '2027-02-13T05:00:00Z', { EVENTS_TICK_MS: '200' }, { dataDir });
  const person = await member(t, s, 'EVENTS');
  assert.equal(person.connected.prompt, 'Draw a robot band');
  assert.equal(person.connected.calendarEvent, null);
  s.setClock('2027-02-14T20:00:00Z');
  const pushed = await person.waitFor((m) => m.type === 'seasonal_prompt', { timeoutMs: 65_000, label: 'the Valentine\'s push' });
  assert.equal(pushed.prompt, "💌 Valentine's Day: Draw a kindness card for someone.");
  assert.equal(pushed.calendarEvent.id, 'valentines-day');
  await waitForFile(() => readRoomMeta(dataDir, 'EVENTS').customPrompt === null, 'customPrompt cleared on disk');
  const late = await member(t, s, 'EVENTS');
  assert.equal(late.connected.prompt, "💌 Valentine's Day: Draw a kindness card for someone.");
});

test('6c. across a restart: a vote saved on 2027-02-13 is cleared by the first handshake on 2027-02-14', async (t) => {
  const dataDir = scratchDataDir();
  writeRoomFiles(dataDir, 'EVENTS', { meta: { audience: 'kid_safe', listed: true, title: 'Event Jam', customPrompt: 'Draw a robot band', calendarEventId: null } });
  const s = await calendarServer(t, '2027-02-14T20:00:00Z', {}, { dataDir });
  const person = await member(t, s, 'EVENTS');
  assert.equal(person.connected.prompt, "💌 Valentine's Day: Draw a kindness card for someone.");
  await waitForFile(() => {
    const meta = readRoomMeta(dataDir, 'EVENTS');
    return meta.customPrompt === null && meta.calendarEventId === 'valentines-day';
  }, 'customPrompt cleared and the event stamped on disk');
});

test('6d. a vote cast while the event holds the room survives a restart during the event', async (t) => {
  const dataDir = scratchDataDir();
  writeRoomFiles(dataDir, 'EVENTS', { meta: { audience: 'kid_safe', listed: true, title: 'Event Jam', customPrompt: 'Draw a robot band', calendarEventId: 'valentines-day' } });
  const s = await calendarServer(t, '2027-02-14T20:00:00Z', {}, { dataDir });
  const person = await member(t, s, 'EVENTS');
  assert.equal(person.connected.prompt, 'Draw a robot band');
  assert.equal(person.connected.calendarEvent.id, 'valentines-day');
});

test('7. EVENTS already taken by a private room: no Event Jam, the room stays private, the calendar shows no room', async (t) => {
  const dataDir = scratchDataDir();
  writeRoomFiles(dataDir, 'EVENTS', { meta: { audience: 'friends', ownerProfileId: 'p1', title: 'My room' } });
  const s = await calendarServer(t, '2027-02-14T20:00:00Z', { EVENTS_TICK_MS: '200' }, { dataDir });
  assert.match(s.output(), /\[events\] The room code EVENTS belongs to someone else's room; the Event Jam room is off\./);
  assert.equal(await lobbyRoom(s, 'EVENTS'), undefined);
  const valentines = (await (await s.get('/api/calendar?from=2027-02-14&to=2027-02-14')).json()).occurrences[0];
  assert.equal(valentines.room, null);
  assert.equal((await (await s.get('/api/calendar/valentines-day')).json()).series.room, null);
  // Accounts are off on this test server, so a guest may enter the private room; it stays private.
  const person = await member(t, s, 'EVENTS');
  assert.equal(person.connected.audience, 'friends');
  assert.equal(person.connected.calendarEvent, null);
  assert.equal(person.connected.prompt, null);
  await sleep(500);
  assert.equal(person.all('seasonal_prompt').length, 0);
  const meta = readRoomMeta(dataDir, 'EVENTS');
  assert.deepEqual([meta.audience, meta.ownerProfileId], ['friends', 'p1']);
});

test('8. SPOOKY shows Halloween on 2027-10-31 and its usual rotation on 2027-11-02', async (t) => {
  const s = await calendarServer(t, '2027-10-31T15:00:00Z');
  let person = await member(t, s, 'SPOOKY');
  assert.equal(person.connected.prompt, "🎃 Halloween: Draw a friendly ghost's costume party.");
  assert.equal(person.connected.calendarEvent.id, 'halloween');
  assert.equal((await lobbyRoom(s, 'SPOOKY')).prompt, person.connected.prompt);
  s.setClock('2027-11-02T15:00:00Z');
  person = await member(t, s, 'SPOOKY');
  assert.equal(person.connected.prompt, rotation('SPOOKY'));
  assert.equal(person.connected.calendarEvent, null);
  assert.equal((await lobbyRoom(s, 'SPOOKY')).prompt, rotation('SPOOKY'));
});

test('9. DAILY, MAIN and GUESS keep their own prompts while the calendar is busy', async (t) => {
  const s = await calendarServer(t, '2027-02-14T20:00:00Z');
  const challenge = dailyChallenge();
  const expected = {
    DAILY: `${challenge.emoji} ${challenge.prompt}`,
    MAIN: rotation('MAIN'),
    GUESS: rotation('GUESS'),
  };
  const rooms = await lobby(s);
  // The October ink room closed with its event (2026-11-29): no longer in the lobby.
  assert.equal(rooms.some((r) => r.code === 'INKTOBER'), false);
  for (const [code, prompt] of Object.entries(expected)) {
    assert.equal(rooms.find((r) => r.code === code).prompt, prompt, `${code} lobby`);
    const person = await member(t, s, code);
    assert.equal(person.connected.prompt, prompt, `${code} handshake`);
    assert.equal(person.connected.calendarEvent, null, code);
  }
});

// ---- Sharing to calendar events (spec step 5) --------------------------------------

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XnR+AAAAAElFTkSuQmCC';
let deviceSeed = 0;
// A Wall post from a fresh anonymous device (the Wall allows three posts per device per 10 minutes).
function postToWall(s, fields) {
  deviceSeed += 1;
  return fetch(`${s.base}/api/wall`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'My card', artist: 'Tester', tags: [], frames: [PNG_1X1], durationMs: 400, userKey: `dev_events_${Date.now().toString(36)}_${deviceSeed}`, event: null, ...fields }),
  });
}
const wallMeta = (s, id) => JSON.parse(readFileSync(join(s.dataDir, '.wall', `${id}.json`), 'utf8'));
const adminCall = (s, path, method = 'GET', body) => fetch(`${s.base}${path}`, {
  method,
  headers: { 'x-admin-key': ADMIN_KEY, ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

test('10. a post shared to Valentine\'s Day is stamped and listed in its gallery; /api/daily is untouched', async (t) => {
  const s = await calendarServer(t, '2027-02-10T12:00:00Z');
  const dailyBefore = await (await s.get('/api/daily')).json();
  const res = await postToWall(s, { title: 'A card for Grandma', calendarEvent: 'valentines-day' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.calendarEvent, { id: 'valentines-day', href: '/events/valentines-day' });
  assert.equal(body.event, null);
  const meta = wallMeta(s, body.id);
  assert.deepEqual([meta.calendarEvent, meta.calendarDate, meta.calendarPrompt], ['valentines-day', '2027-02-14', 'Draw a kindness card for someone.']);
  assert.deepEqual([meta.event, meta.eventDay, meta.eventPrompt, meta.challenge], [null, null, null, null]);
  const gallery = await (await s.get('/api/wall?calendar=valentines-day&sort=new')).json();
  assert.equal(gallery.posts.length, 1);
  assert.deepEqual(gallery.posts[0].calendarEvent, { id: 'valentines-day', title: "Valentine's Day", href: '/events/valentines-day' });
  assert.equal(gallery.posts[0].event, null);
  const single = await (await s.get(`/api/wall/${body.id}`)).json();
  assert.equal((single.post || single).calendarEvent.href, '/events/valentines-day');
  assert.equal((await (await s.get('/api/wall?calendar=halloween')).json()).posts.length, 0);
  const dailyAfter = await (await s.get('/api/daily')).json();
  assert.equal(dailyAfter.entries, dailyBefore.entries);
});

test('11. refused and ordinary posts: closed window, two associations, the closed ink room, no implicit stamp, stricter titles', async (t) => {
  const s = await calendarServer(t, '2027-03-01T12:00:00Z');
  let res = await postToWall(s, { calendarEvent: 'valentines-day' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'bad_calendar_event' });
  for (const bad of ['superhero-week', 'not-a-real-event', 'inktober', 42, '']) {
    res = await postToWall(s, { calendarEvent: bad });
    assert.equal(res.status, 400, String(bad));
    assert.deepEqual(await res.json(), { error: 'bad_calendar_event' }, String(bad));
  }
  s.setClock('2027-02-14T20:00:00Z');
  res = await postToWall(s, { event: 'little-joys', calendarEvent: 'valentines-day' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'bad_event' });
  res = await postToWall(s, { event: null, calendarEvent: 'valentines-day' });
  assert.equal(res.status, 200, 'today\'s client always sends event: null');
  // The closed October ink room no longer stamps its event (retired 2026-11-29): quoting
  // it makes an ordinary post, so a calendar share from it is accepted with no event, and
  // the event's tag stays reserved (never stored on a new post).
  res = await postToWall(s, { room: 'INKTOBER', calendarEvent: 'valentines-day', tags: ['inktober', 'cards'] });
  assert.equal(res.status, 200);
  const fromInk = await res.json();
  assert.equal(wallMeta(s, fromInk.id).event, null);
  assert.equal(wallMeta(s, fromInk.id).calendarEvent, 'valentines-day');
  assert.deepEqual(wallMeta(s, fromInk.id).tags, ['cards']);
  // From Event Jam without calendarEvent: an ordinary post (no implicit stamp).
  res = await postToWall(s, { room: 'EVENTS' });
  assert.equal(res.status, 200);
  const plain = await res.json();
  assert.equal(plain.calendarEvent, null);
  assert.equal(wallMeta(s, plain.id).calendarEvent, null);
  // A title the Wall's word list passes but the event check does not. (The spec's example,
  // "swastika art", passes both checks on this gate: a known limit, spec 7.3 and 12.3 item 6.)
  res = await postToWall(s, { title: 'draw naked people', calendarEvent: 'valentines-day' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'language' });
  res = await postToWall(s, { title: 'draw naked people' });
  assert.equal(res.status, 200, 'the same title without calendarEvent is accepted, as today');
  // A bird name that holds a body word is refused, and files no report (owner's rule,
  // 2026-11-26: every exemption was got around or misfired on children's titles).
  res = await postToWall(s, { title: 'Blue-footed boobies', calendarEvent: 'valentines-day' });
  assert.equal(res.status, 400, 'a bird title with a body word is refused');
  assert.deepEqual(await res.json(), { error: 'language' });
  // A severe word in a calendar title files an automatic report.
  res = await postToWall(s, { title: 'nudes drawing challenge', calendarEvent: 'valentines-day' });
  assert.equal(res.status, 400);
  // Abuse built on an animal name is refused too, without a report: nothing refused
  // reaches the page, and the framing also catches children's titles (focused round 2).
  for (const title of ['show me your brown boobies', 'get naked mole']) {
    res = await postToWall(s, { title, calendarEvent: 'valentines-day' });
    assert.equal(res.status, 400, title);
    assert.deepEqual(await res.json(), { error: 'language' }, title);
  }
  const reports = await (await adminCall(s, '/api/admin/reports')).json();
  const list = Array.isArray(reports) ? reports : (reports.reports || []);
  assert.ok(list.some((r) => String(r.reason || '').includes('nudes drawing challenge')), 'an automatic report was filed');
  for (const title of ['show me your brown boobies', 'get naked mole']) {
    assert.equal(list.some((r) => String(r.reason || '').includes(title)), false, `no automatic report for "${title}"`);
  }
  assert.equal(list.some((r) => String(r.reason || '').includes('Blue-footed boobies')), false, 'no report for a bird');
});

test('12. retention: a calendar post older than 120 days is swept at boot; an ordinary post of the same age stays', async (t) => {
  const dataDir = scratchDataDir();
  const wallDir = join(dataDir, '.wall');
  mkdirSync(wallDir, { recursive: true });
  const old = Date.now() - 121 * 86_400_000;
  const base = { tags: [], artist: 'Tester', ownerKey: 'dev_old', createdAt: old, votedBy: {}, reportedBy: {}, frameCount: 1, durationMs: 400, reports: 0, hidden: false, challenge: null, event: null, eventDay: null, eventPrompt: null, allowRemix: false, parentPostId: null, rootPostId: null, withBots: false };
  const posts = {
    wp_oldcalendar: { ...base, id: 'wp_oldcalendar', title: 'Old card', calendarEvent: 'valentines-day', calendarDate: '2026-02-14', calendarPrompt: 'Draw a kindness card for someone.' },
    wp_oldplain: { ...base, id: 'wp_oldplain', title: 'Old plain' },
  };
  for (const [id, meta] of Object.entries(posts)) {
    writeFileSync(join(wallDir, `${id}.json`), JSON.stringify(meta));
    writeFileSync(join(wallDir, `${id}.frames.json`), JSON.stringify([PNG_1X1]));
  }
  const s = await calendarServer(t, '2027-02-14T20:00:00Z', {}, { dataDir });
  assert.equal((await s.get('/api/wall/wp_oldcalendar')).status, 404);
  assert.equal(existsSync(join(wallDir, 'wp_oldcalendar.json')), false);
  assert.equal((await s.get('/api/wall/wp_oldplain')).status, 200);
});

test('13. unpublishing a series: its posts lose the label and its page is gone', async (t) => {
  const s = await calendarServer(t, '2027-02-14T20:00:00Z');
  const posted = await (await postToWall(s, { title: 'A card for a friend', calendarEvent: 'valentines-day' })).json();
  const doc = await (await adminCall(s, '/api/admin/event-calendar')).json();
  const res = await adminCall(s, '/api/admin/event-calendar/series/valentines-day', 'PUT', { revision: doc.revision, series: { published: false } });
  assert.equal(res.status, 200);
  const gallery = await (await s.get('/api/wall?calendar=valentines-day')).json();
  assert.equal(gallery.posts.length, 1, 'the post stays on the Wall');
  assert.equal(gallery.posts[0].calendarEvent, null);
  const single = await (await s.get(`/api/wall/${posted.id}`)).json();
  assert.equal((single.post || single).calendarEvent, null);
  assert.equal((await s.get('/api/calendar/valentines-day')).status, 404);
  if (BUILT) {
    const page = await s.get('/events/valentines-day');
    assert.equal(page.status, 404);
    assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
  }
  // Sharing to it is refused now.
  const refused = await postToWall(s, { calendarEvent: 'valentines-day' });
  assert.deepEqual([refused.status, await refused.json()], [400, { error: 'bad_calendar_event' }]);
});

// ---- SEO (spec step 6) ---------------------------------------------------------------

// HEAD's sitemap on an empty data folder (recorded from d2bcbcd before this step), less
// /inktober, which left with the October event on 2026-11-29.
const HEAD_SITEMAP = [
  '/', '/studio', '/rooms', '/wall', '/planet', '/paintjar', '/gallery', '/about', '/faq', '/safety', '/parents',
  '/privacy', '/contact', '/signup', '/friends', '/jam-pass', '/studios', '/events', '/draw', '/events/draw-for-rhoam', '/events/little-joys',
].map((p) => `https://drawesome.art${p}`);
const titleOf = (html) => (/<title[^>]*>([^<]*)<\/title>/.exec(html) || [])[1];
const rootOf = (html) => (/<div id="root">([\s\S]*?)<\/div>\s*(?:<script|<\/body>)/.exec(html) || [])[1] || html;

test('14. /events/<id> is a crawlable landing; an unknown event is a 404 with noindex', async (t) => {
  if (!BUILT) { t.skip('dist/ is missing: run npm run build'); return; }
  const s = await calendarServer(t, '2027-02-10T12:00:00Z');
  await postToWall(s, { title: 'Hearts & <b>stars</b>', calendarEvent: 'valentines-day' });
  await postToWall(s, { title: 'Not for this event' });
  const res = await s.get('/events/valentines-day');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), null);
  const html = await res.text();
  assert.equal(titleOf(html), 'Valentine&#39;s Day: Drawing Ideas and Community Art | Drawesome');
  assert.match(html, /<link[^>]+rel="canonical"[^>]+href="https:\/\/drawesome\.art\/events\/valentines-day"|href="https:\/\/drawesome\.art\/events\/valentines-day"[^>]*rel="canonical"/);
  const landing = html.slice(html.indexOf('data-discovery-landing'));
  assert.match(landing, /<h1>Valentine&#39;s Day<\/h1>/);
  assert.match(landing, /Sunday, February 14, 2027/);
  assert.match(landing, /Draw a kindness card for someone\./);
  assert.match(landing, /href="\/draw\?event=valentines-day"/);
  assert.match(landing, /href="\/join\/EVENTS"/);
  assert.match(landing, /Hearts &amp; &lt;b&gt;stars&lt;\/b&gt;/);
  assert.doesNotMatch(landing, /Not for this event/);
  for (const path of ['/events/not-a-real-event', '/events/superhero-week']) {
    const missing = await s.get(path);
    assert.equal(missing.status, 404, path);
    assert.equal(missing.headers.get('x-robots-tag'), 'noindex, nofollow', path);
  }
  // The retired October event's ids move to the events page for good.
  for (const path of ['/events/inktober', '/events/inktober-2026']) {
    const moved = await fetch(`${s.base}${path}`, { redirect: 'manual' });
    assert.equal(moved.status, 301, path);
    assert.equal(new URL(moved.headers.get('location'), s.base).pathname, '/events', path);
  }
  // Community invitations keep their own landing.
  assert.equal((await s.get('/events/little-joys')).status, 200);
});

test('15. the sitemap keeps every HEAD URL and adds the published series, no drafts, link-outs or plans', async (t) => {
  const s = await calendarServer(t, '2027-02-10T12:00:00Z');
  const xml = await (await s.get('/sitemap.xml')).text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const url of HEAD_SITEMAP) assert.ok(locs.includes(url), `kept ${url}`);
  assert.equal(new Set(locs).size, locs.length, 'no duplicates');
  // Other features add pages of their own after the recorded baseline (wip/site adds
  // /news), so only the additions under /events/ are this feature's (fix round 3, D24).
  const added = locs.filter((url) => !HEAD_SITEMAP.includes(url) && url.startsWith('https://drawesome.art/events/'));
  assert.ok(added.includes('https://drawesome.art/events/valentines-day'));
  assert.ok(added.includes('https://drawesome.art/events/oz-day'));
  assert.ok(added.every((url) => /^https:\/\/drawesome\.art\/events\/[a-z0-9-]+$/.test(url)), added.join(' '));
  for (const draft of ['superhero-week', 'spider-hero-week', 'ogre-week', 'snow-queen-week', 'inktober']) {
    assert.equal(locs.includes(`https://drawesome.art/events/${draft}`), false, draft);
  }
  assert.equal(locs.some((url) => /inktober/i.test(url)), false, 'the retired October event page is gone from the sitemap');
  assert.equal(locs.some((url) => url.includes('/plan/')), false);
  assert.equal(added.length, 43, 'the 43 published seed series');
  // Faith festivals switched off leave the sitemap too.
  const doc = await (await adminCall(s, '/api/admin/event-calendar')).json();
  await adminCall(s, '/api/admin/event-calendar/settings', 'PUT', { revision: doc.revision, settings: { faith: false } });
  const after = await (await s.get('/sitemap.xml')).text();
  assert.equal(after.includes('/events/diwali'), false);
  assert.equal(after.includes('/events/valentines-day'), true);
});

test('16. robots.txt disallows /plan/; a plan page is generic, noindex, has no share URL and sends no referrer', async (t) => {
  const s = await calendarServer(t, '2027-02-10T12:00:00Z');
  const robots = await (await s.get('/robots.txt')).text();
  assert.match(robots, /^Disallow: \/plan\/$/m);
  for (const line of ['Disallow: /admin', 'Disallow: /api/', 'Disallow: /join/', 'Disallow: /watch/']) assert.ok(robots.includes(line), line);
  if (!BUILT) { t.diagnostic('dist/ is missing: run npm run build to check the plan page'); return; }
  const id = 'Qm9vQmFyQmF6UXV4eXp6eQ';
  const res = await s.get(`/plan/${id}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const html = await res.text();
  assert.equal(titleOf(html), 'You&#39;re invited to a drawing event on Drawesome 🎨');
  assert.equal(html.includes(id), false, 'the capability id is not written into the page head');
  // No og:url or canonical (fix round 2, D20): "/plan" alone is the homepage, and an
  // unfurler that follows og:url would open that instead of the plan.
  assert.doesNotMatch(html, /data-seo="og:url"|data-seo="canonical"|property="og:url"|rel="canonical"/);
  assert.doesNotMatch(html, /https:\/\/drawesome\.art\/plan"/);
  assert.match(html, /property="og:title"/);
  // Every other page keeps its canonical.
  assert.match(await (await s.get('/events')).text(), /rel="canonical" href="https:\/\/drawesome\.art\/events"/);
});

test('18. the /events landing lists what is coming up, escaped', async (t) => {
  if (!BUILT) { t.skip('dist/ is missing: run npm run build'); return; }
  const s = await calendarServer(t, '2027-02-01T12:00:00Z');
  const html = await (await s.get('/events')).text();
  const landing = rootOf(html);
  assert.match(landing, /<h2>Coming up on Drawesome<\/h2>/);
  assert.match(landing, /<li><a href="\/events\/lunar-new-year">Lunar New Year<\/a> Saturday, February 6, 2027<\/li>/);
  assert.match(landing, /<a href="\/events\/valentines-day">Valentine&#39;s Day<\/a>/);
  const coming = landing.slice(landing.indexOf('<h2>Coming up on Drawesome</h2>'));
  assert.equal((coming.slice(0, coming.indexOf('</section>')).match(/<li>/g) || []).length, 12);
  assert.doesNotMatch(landing, /Valentine's Day<\/a>/);
  // Other discovery pages do not get the list.
  assert.doesNotMatch(await (await s.get('/gallery')).text(), /Coming up on Drawesome/);
});
