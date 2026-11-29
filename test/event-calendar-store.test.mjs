// The calendar store and its API (server/eventCalendar.js) on an ephemeral Express app
// with a fake admin guard, a scratch data folder and an injected clock.
//   node --test test/event-calendar-store.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEventCalendar, eventsRoomCodeFree, clockFromFile, dateLine } from '../server/eventCalendar.js';
import { parseIcs } from './harness/icsReader.mjs';

const ADMIN = 'admin-test-key';
const TITLES = { EVENTS: 'Event Jam', SPOOKY: 'Spooky Room', PETS: 'Pet Party', CASTLE: 'Castle', OCEAN: 'Ocean', RAINBOW: 'Rainbow' };

async function fixture(t, { at = '2026-12-01T12:00:00Z', roomAvailable = () => true, dataDir = null, keep = false } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'drawesome-events-store-'));
  const clock = { ms: Date.parse(at) };
  const calendar = createEventCalendar({
    dataDir: dir,
    now: () => clock.ms,
    roomTitle: (code) => TITLES[code] || null,
    roomAvailable,
    siteOrigin: () => 'https://example.test',
  });
  const app = express();
  calendar.registerRoutes(app, {
    adminGuard: (req, res) => {
      if (req.get('x-admin-key') === ADMIN) return true;
      res.status(401).json({ error: 'unauthorized' });
      return false;
    },
    rateOk: () => true,
    clientIp: () => '127.0.0.1',
    planning: () => false,
  });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.close();
    if (!keep) {
      try { chmodSync(dir, 0o700); } catch { /* already gone */ }
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const request = async (path, { method = 'GET', body, auth = true } = {}) => {
    const headers = {};
    if (auth) headers['x-admin-key'] = ADMIN;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  };
  const admin = async () => (await request('/api/admin/event-calendar')).json();
  return { dir, clock, calendar, request, admin, setNow: (iso) => { clock.ms = Date.parse(iso); } };
}

function captureWarnings() {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  return { warnings, restore: () => { console.warn = original; } };
}

test('no file: the seed alone; a corrupt file: the seed and one warning; a valid override changes only that field', async (t) => {
  const plain = await fixture(t);
  const seedOccurrences = plain.calendar.publicOccurrences('2027-02-01', '2027-02-28');
  assert.deepEqual(seedOccurrences.map((o) => o.id), ['lunar-new-year', 'valentines-day']);
  assert.equal(existsSync(join(plain.dir, '.event-calendar.json')), false);

  const corruptDir = mkdtempSync(join(tmpdir(), 'drawesome-events-store-'));
  writeFileSync(join(corruptDir, '.event-calendar.json'), '{ not json');
  const capture = captureWarnings();
  let corrupt;
  try { corrupt = await fixture(t, { dataDir: corruptDir }); } finally { capture.restore(); }
  assert.deepEqual(capture.warnings, ['[events] Invalid calendar store; using the seed']);
  assert.deepEqual(corrupt.calendar.publicOccurrences('2027-02-01', '2027-02-28'), seedOccurrences);

  const overrideDir = mkdtempSync(join(tmpdir(), 'drawesome-events-store-'));
  writeFileSync(join(overrideDir, '.event-calendar.json'), JSON.stringify({
    version: 1, revision: 4, settings: { faith: true }, overrides: { 'valentines-day': { prompt: 'Draw a card for a friend.' } }, custom: [], updatedAt: null,
  }));
  const edited = await fixture(t, { dataDir: overrideDir });
  const view = edited.calendar.publicSeries('valentines-day');
  const original = plain.calendar.publicSeries('valentines-day');
  assert.equal(view.series.prompt, 'Draw a card for a friend.');
  assert.deepEqual({ ...view.series, prompt: null }, { ...original.series, prompt: null });
  assert.equal((await edited.admin()).revision, 4);
});

test('admin: custom add, edit and delete; a seed override stored as a difference and reset', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/event-calendar', { auth: false })).status, 401);
  assert.equal((await f.request('/api/admin/event-calendar/settings', { method: 'PUT', auth: false, body: { revision: 0, settings: { faith: false } } })).status, 401);

  const custom = { title: 'Robot Day', emoji: '🤖', kind: 'drawesome', region: 'world', rule: { type: 'fixed', month: 2, day: 2 }, blurb: 'A Drawesome day for robots.', prompt: 'Draw a robot that bakes bread.', room: 'EVENTS' };
  let res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'PUT', body: { revision: 0, series: custom } });
  assert.equal(res.status, 200);
  let doc = await res.json();
  assert.equal(doc.revision, 1);
  const robot = doc.series.find((s) => s.id === 'robot-day');
  assert.equal(robot.source, 'custom');
  assert.equal(robot.priority, 1);
  assert.equal(f.calendar.publicSeries('robot-day').series.title, 'Robot Day');
  assert.deepEqual(f.calendar.publicSeries('robot-day').next.room, { code: 'EVENTS', title: 'Event Jam' });

  res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'PUT', body: { revision: 1, series: { title: 'Robot Parade Day' } } });
  assert.equal(res.status, 200);
  assert.equal(f.calendar.publicSeries('robot-day').series.title, 'Robot Parade Day');
  assert.equal(f.calendar.publicSeries('robot-day').series.prompt, 'Draw a robot that bakes bread.');

  // Validation errors name the field and write nothing.
  res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'PUT', body: { revision: 2, series: { room: 'MAIN' } } });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'bad_room', field: 'room' });
  res = await f.request('/api/admin/event-calendar/series/little-joys', { method: 'PUT', body: { revision: 2, series: custom } });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).field, 'id');
  res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'PUT', body: { revision: 2, series: { path: '/inktober' } } });
  assert.equal(res.status, 400);

  // A seed series: only the difference is stored, id and kind are locked, computed rules are locked.
  res = await f.request('/api/admin/event-calendar/series/superhero-week', { method: 'PUT', body: { revision: 2, series: { published: true } } });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'fan_unverified', field: 'published' });
  res = await f.request('/api/admin/event-calendar/series/superhero-week', { method: 'PUT', body: { revision: 2, series: { published: true, verifySource: 'https://example.com/announcement', verifyBy: '2026-12-10' } } });
  assert.equal(res.status, 200);
  doc = await res.json();
  const stored = JSON.parse(readFileSync(join(f.dir, '.event-calendar.json'), 'utf8'));
  assert.deepEqual(stored.overrides['superhero-week'], { published: true, verifyBy: '2026-12-10', verifySource: 'https://example.com/announcement' });
  assert.deepEqual(doc.series.find((s) => s.id === 'superhero-week').overridden, ['published', 'verifyBy', 'verifySource']);
  const hero = f.calendar.publicSeries('superhero-week');
  assert.equal(hero.current, null); // at 2026-12-01 the week (Dec 14 to 20) is next, not current
  assert.equal(hero.next.start, '2026-12-14');
  assert.equal(hero.series.verifySource, undefined);
  for (const [body, error] of [[{ kind: 'holiday' }, 'kind_locked'], [{ id: 'other' }, 'id_mismatch']]) {
    res = await f.request('/api/admin/event-calendar/series/superhero-week', { method: 'PUT', body: { revision: 3, series: body } });
    assert.equal((await res.json()).error, error);
  }
  res = await f.request('/api/admin/event-calendar/series/valentines-day', { method: 'PUT', body: { revision: 3, series: { rule: { type: 'fixed', month: 2, day: 15 } } } });
  assert.deepEqual(await res.json(), { error: 'rule_locked', field: 'rule' });
  // Setting a field back to the seed's value removes the override entirely.
  res = await f.request('/api/admin/event-calendar/series/valentines-day', { method: 'PUT', body: { revision: 3, series: { title: "Valentine's Day" } } });
  assert.equal(res.status, 200);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(f.dir, '.event-calendar.json'), 'utf8')).overrides, 'valentines-day'), false);

  // Reset a seed override; delete a custom series; an unknown id is 404.
  res = await f.request('/api/admin/event-calendar/series/superhero-week', { method: 'DELETE', body: { revision: 4 } });
  assert.equal(res.status, 200);
  assert.equal(f.calendar.publicSeries('superhero-week'), null);
  res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'DELETE', body: { revision: 5 } });
  assert.equal(res.status, 200);
  assert.equal(f.calendar.publicSeries('robot-day'), null);
  res = await f.request('/api/admin/event-calendar/series/robot-day', { method: 'DELETE', body: { revision: 6 } });
  assert.equal(res.status, 404);
  assert.equal((await f.admin()).revision, 6);
  // Bodies must be JSON with exactly the expected keys.
  assert.equal((await f.request('/api/admin/event-calendar/settings', { method: 'PUT', body: { revision: 6, settings: { faith: false }, extra: 1 } })).status, 400);
});

test('faith off hides faith festivals from every public method', async (t) => {
  const f = await fixture(t, { at: '2026-12-08T12:00:00Z' });
  assert.ok(f.calendar.publicOccurrences('2026-12-01', '2026-12-31').some((o) => o.id === 'hanukkah'));
  assert.ok(f.calendar.publicSeries('hanukkah'));
  assert.ok(f.calendar.sitemapPaths().includes('/events/hanukkah'));
  assert.ok(f.calendar.sharingOccurrence('hanukkah'));
  assert.ok(f.calendar.postLabel('hanukkah'));
  const res = await f.request('/api/admin/event-calendar/settings', { method: 'PUT', body: { revision: 0, settings: { faith: false } } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).settings, { faith: false });
  const occ = f.calendar.publicOccurrences('2026-12-01', '2027-12-31');
  assert.equal(occ.some((o) => o.kind === 'faith'), false);
  assert.ok(occ.some((o) => o.id === 'kwanzaa'));
  assert.equal(f.calendar.publicSeries('hanukkah'), null);
  assert.equal(f.calendar.sitemapPaths().some((p) => p === '/events/hanukkah' || p === '/events/easter'), false);
  assert.equal(f.calendar.sharingOccurrence('hanukkah'), null);
  assert.equal(f.calendar.postLabel('hanukkah'), null);
  assert.equal((await f.request('/api/calendar/hanukkah', { auth: false })).status, 404);
  // The admin still sees them.
  assert.ok((await f.admin()).series.some((s) => s.id === 'hanukkah'));
});

test('a stale revision is 409 and writes nothing; a failed write is 503 and changes nothing', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request('/api/admin/event-calendar/settings', { method: 'PUT', body: { revision: 0, settings: { faith: false } } })).status, 200);
  const before = readFileSync(join(f.dir, '.event-calendar.json'), 'utf8');
  let res = await f.request('/api/admin/event-calendar/settings', { method: 'PUT', body: { revision: 0, settings: { faith: true } } });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'revision_conflict', revision: 1 });
  assert.equal(readFileSync(join(f.dir, '.event-calendar.json'), 'utf8'), before);
  assert.equal(f.calendar.publicSeries('hanukkah'), null);

  chmodSync(f.dir, 0o500);
  const capture = { errors: [], original: console.error };
  console.error = (...args) => capture.errors.push(args.join(' '));
  try {
    res = await f.request('/api/admin/event-calendar/settings', { method: 'PUT', body: { revision: 1, settings: { faith: true } } });
  } finally {
    console.error = capture.original;
    chmodSync(f.dir, 0o700);
  }
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'persistence_failed' });
  assert.equal((await f.admin()).revision, 1);
  assert.equal(f.calendar.publicSeries('hanukkah'), null, 'memory unchanged: faith still off');
  assert.deepEqual(readdirSync(f.dir).filter((n) => n.endsWith('.tmp')), []);
});

test('drafts never appear publicly; public series carry no admin-only fields', async (t) => {
  const f = await fixture(t, { at: '2026-12-16T12:00:00Z' });
  const drafts = ['superhero-week', 'spider-hero-week', 'ogre-week', 'snow-queen-week', 'inktober'];
  const occ = f.calendar.publicOccurrences('2026-12-01', '2027-12-31');
  for (const id of drafts) {
    assert.equal(occ.some((o) => o.id === id), false, id);
    assert.equal(f.calendar.publicSeries(id), null, id);
    assert.equal(f.calendar.postLabel(id), null, id);
    assert.equal(f.calendar.sharingOccurrence(id), null, id);
    assert.equal(f.calendar.sitemapPaths().includes(`/events/${id}`), false, id);
    assert.equal(f.calendar.seoFor(`/events/${id}`), null, id);
  }
  assert.equal(f.calendar.roomEvent('EVENTS'), null, 'Superhero Week is a draft, so it never holds the room');
  for (const o of occ) assert.deepEqual(Object.keys(o), ['key', 'id', 'title', 'emoji', 'kind', 'region', 'start', 'end', 'prompt', 'note', 'href', 'room']);
  for (const path of f.calendar.sitemapPaths()) {
    const view = f.calendar.publicSeries(path.slice('/events/'.length));
    for (const key of ['published', 'verifyBy', 'verifySource', 'priority']) assert.equal(Object.hasOwn(view.series, key), false, `${path} ${key}`);
  }
  const res = await f.request('/api/calendar/oz-day', { auth: false });
  const oz = await res.json();
  assert.equal(oz.series.sourceUrl, 'https://www.gutenberg.org/ebooks/55');
  assert.equal(Object.hasOwn(oz.series, 'verifySource'), false);
  assert.match(oz.disclaimer, /independent fan week/i);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
  // The admin document still has everything.
  assert.ok((await f.admin()).occurrences.some((o) => o.id === 'superhero-week' && o.published === false));
});

test('sharing: closed with an opening time 60 days ahead; open inside the window; current, next and previous', async (t) => {
  // Valentine's Day 2027 starts 60 days after 2026-12-16.
  const f = await fixture(t, { at: '2026-12-16T00:00:00Z' });
  let view = f.calendar.publicSeries('valentines-day');
  assert.equal(view.next.start, '2027-02-14');
  assert.equal(view.current, null);
  assert.equal(view.previous.start, '2026-02-14');
  assert.deepEqual(view.sharing, { open: false, opens: '2027-02-06T10:00:00.000Z', until: null });
  assert.equal(f.calendar.sharingOccurrence('valentines-day'), null);
  f.setNow('2027-02-10T00:00:00Z');
  view = f.calendar.publicSeries('valentines-day');
  assert.deepEqual(view.sharing, { open: true, opens: null, until: '2027-02-22T12:00:00.000Z' });
  assert.equal(f.calendar.sharingOccurrence('valentines-day').start, '2027-02-14');
  f.setNow('2027-02-15T11:00:00Z');
  assert.equal(f.calendar.publicSeries('valentines-day').current.start, '2027-02-14');
  f.setNow('2027-02-22T12:00:00Z');
  assert.equal(f.calendar.sharingOccurrence('valentines-day'), null);
  assert.equal(f.calendar.publicSeries('valentines-day').previous.start, '2027-02-14');
});

test('rooms: the holding event, its prompt, the Event Jam next-up line, and an unavailable EVENTS', async (t) => {
  const f = await fixture(t, { at: '2027-02-14T20:00:00Z' });
  assert.equal(f.calendar.roomPrompt('EVENTS'), "💌 Valentine's Day: Draw a kindness card for someone.");
  assert.deepEqual(f.calendar.roomEvent('EVENTS'), { id: 'valentines-day', title: "Valentine's Day", emoji: '💌', href: '/events/valentines-day' });
  assert.equal(f.calendar.roomPrompt('MAIN'), null);
  assert.equal(f.calendar.roomPrompt('SPOOKY'), null);
  f.setNow('2027-02-01T12:00:00Z');
  assert.equal(f.calendar.roomPrompt('EVENTS'), '📅 Next up: Lunar New Year, Feb 6. Warm up: Draw a lantern parade for this year\'s zodiac animal.');
  assert.equal(f.calendar.roomEvent('EVENTS'), null);
  f.setNow('2027-10-31T12:00:00Z');
  assert.equal(f.calendar.roomPrompt('SPOOKY'), "🎃 Halloween: Draw a friendly ghost's costume party.");
  f.setNow('2027-11-02T12:00:00Z');
  assert.equal(f.calendar.roomPrompt('SPOOKY'), null);
  f.setNow('2027-08-20T12:00:00Z'); // nothing in EVENTS within 21 days (Peace Day is Sept 21)
  assert.equal(f.calendar.roomPrompt('EVENTS'), null);

  const off = await fixture(t, { at: '2027-02-14T20:00:00Z', roomAvailable: (code) => code !== 'EVENTS' });
  const valentines = off.calendar.publicOccurrences('2027-02-01', '2027-02-28').find((o) => o.id === 'valentines-day');
  assert.equal(valentines.room, null);
  assert.equal(off.calendar.publicSeries('valentines-day').series.room, null);
  assert.equal(off.calendar.roomPrompt('EVENTS'), null);
  assert.equal(off.calendar.roomEvent('EVENTS'), null);
  const patricks = off.calendar.publicOccurrences('2027-03-01', '2027-03-31').find((o) => o.id === 'st-patricks-day');
  assert.deepEqual(patricks.room, { code: 'RAINBOW', title: 'Rainbow' });
});

test('public routes: range rules, the feed and one event file', async (t) => {
  const f = await fixture(t, { at: '2026-12-01T12:00:00Z' });
  let res = await f.request('/api/calendar', { auth: false });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.from, '2026-12-01');
  assert.equal(body.to, '2027-12-31');
  assert.equal(body.today, '2026-12-01');
  assert.equal(body.planning, false);
  assert.equal(body.occurrences.length, 49); // with the advent calendar (2026-12-01..25)
  for (const [query, status] of [
    ['?from=2027-01-01&to=2027-01-31', 200], ['?from=2027-01-01', 200], ['?from=2026-01-01&to=2027-02-04', 200],
    ['?from=2026-01-01&to=2027-02-05', 400], ['?from=2027-02-01&to=2027-01-31', 400], ['?from=2025-12-31&to=2026-01-31', 400],
    ['?from=2027-02-30', 400], ['?from=tomorrow', 400], ['?to=2026-11-30', 400],
  ]) {
    res = await f.request(`/api/calendar${query}`, { auth: false });
    assert.equal(res.status, status, query);
    if (status === 400) assert.deepEqual(await res.json(), { error: 'bad_range' });
  }
  res = await f.request('/api/calendar/feed.ics', { auth: false });
  assert.equal(res.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('content-disposition'), null);
  const feed = parseIcs(await res.text());
  assert.equal(feed.calendar['X-WR-CALNAME'], 'Drawesome drawing days');
  assert.ok(feed.events.some((e) => e.UID === 'valentines-day-2027-02-14@drawesome.art' && e.URL === 'https://example.test/events/valentines-day'));
  assert.equal(feed.events.some((e) => /superhero|inktober/.test(e.UID)), false);

  res = await f.request('/api/calendar/valentines-day/event.ics', { auth: false });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="drawesome-valentines-day.ics"');
  const one = parseIcs(await res.text());
  assert.equal(one.events.length, 1);
  assert.equal(one.events[0]['DTSTART;VALUE=DATE'], '20270214');
  for (const path of ['/api/calendar/superhero-week', '/api/calendar/inktober', '/api/calendar/nope-not-here', '/api/calendar/BAD', '/api/calendar/inktober/event.ics', '/api/calendar/superhero-week/event.ics']) {
    assert.equal((await f.request(path, { auth: false })).status, 404, path);
  }
});

test('crawl helpers: seoFor, sitemap, landing HTML and the upcoming list', async (t) => {
  const f = await fixture(t, { at: '2027-02-01T12:00:00Z' });
  assert.deepEqual(f.calendar.seoFor('/events/valentines-day'), {
    title: "Valentine's Day: Drawing Ideas and Community Art | Drawesome",
    description: 'A day for cards and kindness, for friends and family as much as anyone.',
    path: '/events/valentines-day',
  });
  assert.equal(f.calendar.seoFor('/events/little-joys'), null);
  assert.equal(f.calendar.seoFor('/events/inktober'), null);
  assert.equal(f.calendar.isPublicPath('/events/not-a-real-event'), false);
  const paths = f.calendar.sitemapPaths();
  assert.equal(paths.length, 43); // every published series has a page, except link-outs (inktober, a draft; the advent calendar, /advent)
  const html = f.calendar.renderLanding('/events/valentines-day', [
    { id: 'wp_abc', title: '<b>Card</b>', artist: 'Ana', calendarEvent: 'valentines-day' },
    { id: 'wp_other', title: 'Not this one', artist: 'Bo', calendarEvent: 'earth-day' },
  ]);
  assert.match(html, /<h1>Valentine&#39;s Day<\/h1>/);
  assert.match(html, /href="\/draw\?event=valentines-day"/);
  assert.match(html, /Draw a kindness card for someone\./);
  assert.match(html, /Sunday, February 14, 2027/);
  assert.match(html, /&lt;b&gt;Card&lt;\/b&gt;/);
  assert.doesNotMatch(html, /Ana/, 'artist names stay out of the crawlable page');
  assert.doesNotMatch(html, /Not this one/);
  assert.equal(f.calendar.renderLanding('/events/superhero-week', []), '');
  const upcoming = f.calendar.upcomingForLanding(3);
  assert.deepEqual(upcoming.map((o) => o.id), ['lunar-new-year', 'valentines-day', 'womens-day']);
  assert.equal(dateLine('2026-12-14', '2026-12-20'), 'December 14 to 20, 2026');
  assert.equal(dateLine('2026-12-26', '2027-01-01'), 'December 26, 2026 to January 1, 2027');
  assert.equal(dateLine('2027-04-22', '2027-05-01'), 'April 22 to May 1, 2027');
});

test('eventsRoomCodeFree and clockFromFile', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-events-rooms-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rooms = join(dir, '.rooms');
  mkdirSync(rooms);
  const file = join(rooms, 'EVENTS.json');
  assert.equal(eventsRoomCodeFree(rooms), true);
  writeFileSync(file, JSON.stringify({ audience: 'kid_safe' }));
  assert.equal(eventsRoomCodeFree(rooms), true);
  writeFileSync(file, JSON.stringify({ audience: 'friends' }));
  assert.equal(eventsRoomCodeFree(rooms), false);
  writeFileSync(file, JSON.stringify({ audience: 'kid_safe', ownerProfileId: 'x' }));
  assert.equal(eventsRoomCodeFree(rooms), false);
  writeFileSync(file, '{ nope');
  assert.equal(eventsRoomCodeFree(rooms), false);

  const clockFile = join(dir, 'clock.txt');
  const clock = clockFromFile(clockFile);
  const before = Date.now();
  assert.ok(clock() >= before, 'no file: the real clock');
  writeFileSync(clockFile, '2027-02-14T20:00:00Z\n');
  assert.equal(clock(), Date.parse('2027-02-14T20:00:00Z'));
  writeFileSync(clockFile, '2027-02-15T13:00:00Z');
  assert.equal(clock(), Date.parse('2027-02-15T13:00:00Z'), 're-read on every call');
});
