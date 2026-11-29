// The events calendar's pure rules and its seed (src/data/eventCalendar.js,
// src/data/eventCalendarSeed.js). No server, no network.
//   node --test test/event-calendar-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALENDAR_ROOMS, LINK_PATHS, RESERVED_IDS, TABLES, KIND_LABELS, EVENT_KINDS, FAN_DISCLAIMER,
  isoOf, msOf, nthWeekday, westernEaster, orthodoxEaster, startFor, occurrencesBetween,
  windowsOf, pickForRoom, byPrecedence, validateSeries, mergeSeries, regionLabel, tableEndsIn,
} from '../src/data/eventCalendar.js';
import { SEED_SERIES } from '../src/data/eventCalendarSeed.js';
import { COMMUNITY_EVENTS } from '../src/data/communityEvents.js';
import { scan } from '../server/moderation/textFilter.js';

const DAY = 86_400_000;
const FILM_WEEKS = ['superhero-week', 'spider-hero-week', 'ogre-week', 'snow-queen-week'];
const BOOK_DAYS = ['oz-day', 'wonderland-week'];
const seedById = new Map(SEED_SERIES.map((s) => [s.id, s]));
const valid = (overrides = {}) => ({
  id: 'test-day', title: 'Test Day', emoji: '🎨', kind: 'day', region: 'world', rule: { type: 'fixed', month: 5, day: 5 },
  blurb: 'A day for tests.', prompt: 'Draw a test.', ...overrides,
});

test('nthWeekday: published US dates, the last weekday, and a fifth weekday that does not exist', () => {
  assert.equal(nthWeekday(2026, 1, 1, 3), '2026-01-19'); // MLK Day
  assert.equal(nthWeekday(2027, 1, 1, 3), '2027-01-18');
  assert.equal(nthWeekday(2028, 1, 1, 3), '2028-01-17');
  assert.equal(nthWeekday(2026, 11, 4, 4), '2026-11-26'); // Thanksgiving
  assert.equal(nthWeekday(2027, 11, 4, 4), '2027-11-25');
  assert.equal(nthWeekday(2027, 5, 0, 2), '2027-05-09'); // Mother's Day
  assert.equal(nthWeekday(2027, 6, 0, 3), '2027-06-20'); // Father's Day
  assert.equal(nthWeekday(2027, 5, 1, -1), '2027-05-31'); // last Monday of May
  // February 2027 has four Mondays (1, 8, 15, 22): there is no fifth.
  assert.equal(nthWeekday(2027, 2, 1, 5), null);
});

test('Western and Orthodox Easter 2026 to 2030', () => {
  assert.deepEqual([2026, 2027, 2028, 2029, 2030].map(westernEaster), ['2026-04-05', '2027-03-28', '2028-04-16', '2029-04-01', '2030-04-21']);
  assert.deepEqual([2026, 2027, 2028, 2029, 2030].map(orthodoxEaster), ['2026-04-12', '2027-05-02', '2028-04-16', '2029-04-08', '2030-04-28']);
  assert.equal(startFor({ type: 'easter', offset: -2 }, 2027), '2027-03-26');
  assert.equal(startFor({ type: 'easter', offset: 0, orthodox: true }, 2027), '2027-05-02');
});

// ---- Tables against ICU ------------------------------------------------------
function findDate(year, calendar, test) {
  const fmt = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, { timeZone: 'UTC', year: 'numeric', month: calendar === 'hebrew' ? 'long' : 'numeric', day: 'numeric' });
  for (let ms = Date.UTC(year, 0, 1); ms < Date.UTC(year + 1, 0, 1); ms += DAY) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
    if (test(parts)) return isoOf(ms);
  }
  return null;
}
const calendars = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('calendar') : [];
const icuReady = ['chinese', 'hebrew', 'islamic-umalqura'].every((name) => calendars.includes(name));

test('lunisolar tables match ICU, except the two known ICU Lunar New Year misses', { skip: icuReady ? false : 'this Node has no chinese / hebrew / islamic-umalqura ICU calendars' }, () => {
  for (const year of [2026, 2027, 2028, 2029, 2030, 2031]) {
    const y = String(year);
    assert.equal(TABLES.hanukkah[y], findDate(year, 'hebrew', (p) => p.month === 'Kislev' && p.day === '25'), `Hanukkah ${y}`);
    assert.equal(TABLES.passover[y], findDate(year, 'hebrew', (p) => p.month === 'Nisan' && p.day === '15'), `Passover ${y}`);
    assert.equal(TABLES.eidAlFitr[y], findDate(year, 'islamic-umalqura', (p) => p.month === '10' && p.day === '1'), `Eid al-Fitr ${y}`);
    assert.equal(TABLES.eidAlAdha[y], findDate(year, 'islamic-umalqura', (p) => p.month === '12' && p.day === '10'), `Eid al-Adha ${y}`);
    const icuLny = findDate(year, 'chinese', (p) => p.month === '1' && p.day === '1');
    if (year === 2027) {
      // ICU 77 is a day late (new moon 23:56 Beijing time); the published date is Feb 6.
      // When ICU is fixed this fails, so the pin is noticed and can be dropped.
      assert.equal(icuLny, '2027-02-07', 'ICU Lunar New Year 2027 changed: drop the pin');
      assert.equal(TABLES.lunarNewYear[y], '2027-02-06');
    } else if (year === 2030) {
      assert.equal(icuLny, '2030-02-02', 'ICU Lunar New Year 2030 changed: drop the pin');
      assert.equal(TABLES.lunarNewYear[y], '2030-02-03');
    } else {
      assert.equal(TABLES.lunarNewYear[y], icuLny, `Lunar New Year ${y}`);
    }
  }
});

// ---- Equinoxes and solstices: Meeus, Astronomical Algorithms ch. 27 ---------------
const TERMS = [[485, 324.96, 1934.136], [203, 337.23, 32964.467], [199, 342.08, 20.186], [182, 27.85, 445267.112], [156, 73.14, 45036.886], [136, 171.52, 22518.443], [77, 222.54, 65928.934], [74, 296.72, 3034.906], [70, 243.58, 9037.513], [58, 119.81, 33718.147], [52, 297.17, 150.678], [50, 21.02, 2281.226], [45, 247.54, 29929.562], [44, 325.15, 31555.956], [29, 60.93, 4443.417], [18, 155.12, 67555.328], [17, 288.79, 4562.452], [16, 198.04, 62894.029], [14, 199.76, 31436.921], [12, 95.39, 14577.848], [12, 287.11, 31931.756], [12, 320.81, 34777.259], [9, 227.73, 1222.114], [8, 15.45, 16859.074]];
function seasonJde(year, which) {
  const Y = (year - 2000) / 1000;
  const mean = [
    2451623.80984 + 365242.37404 * Y + 0.05169 * Y ** 2 - 0.00411 * Y ** 3 - 0.00057 * Y ** 4,
    2451716.56767 + 365241.62603 * Y + 0.00325 * Y ** 2 + 0.00888 * Y ** 3 - 0.00030 * Y ** 4,
    2451810.21715 + 365242.01767 * Y - 0.11575 * Y ** 2 + 0.00337 * Y ** 3 + 0.00078 * Y ** 4,
    2451900.05952 + 365242.74049 * Y - 0.06223 * Y ** 2 - 0.00823 * Y ** 3 + 0.00032 * Y ** 4,
  ][which];
  const T = (mean - 2451545.0) / 36525;
  const W = (35999.373 * T - 2.47) * Math.PI / 180;
  const dL = 1 + 0.0334 * Math.cos(W) + 0.0007 * Math.cos(2 * W);
  const S = TERMS.reduce((sum, [a, b, c]) => sum + a * Math.cos((b + c * T) * Math.PI / 180), 0);
  return mean + (0.00001 * S) / dL; // TT; TT - UT (about 70 s) is subtracted below
}

test('equinox and solstice tables match Meeus chapter 27 (UTC dates)', () => {
  ['marchEquinox', 'juneSolstice', 'septemberEquinox', 'decemberSolstice'].forEach((name, which) => {
    for (const y of Object.keys(TABLES[name])) {
      const ms = (seasonJde(Number(y), which) - 2440587.5) * DAY - 70_000;
      assert.equal(TABLES[name][y], isoOf(ms), `${name} ${y}`);
    }
  });
});

test('horizon: every dated table a published seed series uses covers today + 18 months', () => {
  const now = new Date();
  const horizon = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 18, now.getUTCDate()));
  for (const series of SEED_SERIES.filter((s) => s.published !== false && s.rule.type === 'dates')) {
    for (let year = now.getUTCFullYear(); year <= horizon.getUTCFullYear(); year += 1) {
      assert.ok(series.rule.dates[String(year)], `${series.id} has no date for ${year}: extend TABLES in src/data/eventCalendar.js`);
    }
    assert.ok(Number(tableEndsIn(series.rule)) >= horizon.getUTCFullYear(), series.id);
  }
});

test('occurrencesBetween: inclusive bounds, sorted, and spans that cross New Year found from either side', () => {
  const kwanzaa = seedById.get('kwanzaa');
  const fromDecember = occurrencesBetween([kwanzaa], '2026-12-31', '2026-12-31');
  assert.deepEqual(fromDecember.map((o) => [o.start, o.end]), [['2026-12-26', '2027-01-01']]);
  const fromJanuary = occurrencesBetween([kwanzaa], '2027-01-01', '2027-01-05');
  assert.deepEqual(fromJanuary.map((o) => o.key), ['kwanzaa:2026-12-26']);
  assert.deepEqual(occurrencesBetween([kwanzaa], '2027-01-02', '2027-01-05'), []);
  const hanukkah = occurrencesBetween([seedById.get('hanukkah')], '2028-01-01', '2028-01-01');
  assert.deepEqual(hanukkah.map((o) => [o.start, o.end]), [['2027-12-25', '2028-01-01']]);
  // Inclusive on both ends.
  const valentines = seedById.get('valentines-day');
  assert.equal(occurrencesBetween([valentines], '2027-02-14', '2027-02-14').length, 1);
  assert.equal(occurrencesBetween([valentines], '2027-02-15', '2027-03-01').length, 0);
  // Sorted by start, then id.
  const all = occurrencesBetween(SEED_SERIES, '2026-12-01', '2027-12-31');
  for (let i = 1; i < all.length; i += 1) {
    const a = all[i - 1], b = all[i];
    assert.ok(a.start < b.start || (a.start === b.start && a.id < b.id), `${a.key} before ${b.key}`);
  }
  const published = occurrencesBetween(SEED_SERIES.filter((s) => s.published !== false), '2026-12-01', '2027-12-31');
  assert.equal(published.length, 49); // Appendix A plus the advent calendar (2026-12-01, docs/specs/advent.md D17); the October ink draft left the seed on 2026-11-29
  assert.ok(published.some((o) => o.key === 'earth-day:2027-04-22') && published.some((o) => o.key === 'passover:2027-04-22'));
});

test('windowsOf: UTC, anywhere (UTC+14 to UTC-12) and sharing (anywhere +- 7 days)', () => {
  const w = windowsOf({ start: '2027-02-14', end: '2027-02-14' });
  assert.equal(new Date(w.utc.from).toISOString(), '2027-02-14T00:00:00.000Z');
  assert.equal(new Date(w.utc.until).toISOString(), '2027-02-15T00:00:00.000Z');
  assert.equal(new Date(w.anywhere.from).toISOString(), '2027-02-13T10:00:00.000Z');
  assert.equal(new Date(w.anywhere.until).toISOString(), '2027-02-15T12:00:00.000Z');
  assert.equal(new Date(w.sharing.from).toISOString(), '2027-02-06T10:00:00.000Z');
  assert.equal(new Date(w.sharing.until).toISOString(), '2027-02-22T12:00:00.000Z');
});

test('pickForRoom: the eight instants of Appendix A, then priority, length and start', () => {
  const occ = occurrencesBetween(SEED_SERIES, '2026-11-01', '2027-12-31');
  const pick = (iso, code = 'EVENTS') => pickForRoom(occ, code, Date.parse(iso))?.id ?? null;
  assert.equal(pick('2026-12-31T08:00:00Z'), 'new-years-eve');
  assert.equal(pick('2026-12-31T12:00:00Z'), 'new-years-eve'); // both anywhere windows hold; NYE's UTC window wins
  assert.equal(pick('2027-01-01T05:00:00Z'), 'new-years-day');
  assert.equal(pick('2027-01-02T06:00:00Z'), 'new-years-day'); // still Jan 1 somewhere
  assert.equal(pick('2027-01-02T13:00:00Z'), null);
  assert.equal(pick('2027-02-14T23:30:00Z'), 'valentines-day');
  assert.equal(pick('2027-02-15T11:00:00Z'), 'valentines-day'); // a US evening
  assert.equal(pick('2027-02-15T13:00:00Z'), null);
  // Drafts never hold a room: Superhero Week is a draft.
  assert.equal(pick('2026-12-16T12:00:00Z'), null);
  // Another room only sees its own events.
  assert.equal(pick('2027-10-31T12:00:00Z', 'SPOOKY'), 'halloween');
  assert.equal(pick('2027-10-31T12:00:00Z'), null);

  // Ordering: priority, then fewer days, then the later start.
  const o = (id, start, days, priority) => ({ id, start, end: isoOf(msOf(start) + (days - 1) * DAY), days, priority, room: 'EVENTS', published: true });
  const now = Date.parse('2027-07-21T12:00:00Z');
  assert.equal(pickForRoom([o('week', '2027-07-19', 7, 1), o('holiday', '2027-07-21', 1, 2)], 'EVENTS', now).id, 'holiday');
  assert.equal(pickForRoom([o('week', '2027-07-19', 7, 1), o('day', '2027-07-21', 1, 1)], 'EVENTS', now).id, 'day');
  assert.equal(pickForRoom([o('early', '2027-07-19', 3, 1), o('late', '2027-07-20', 3, 1)], 'EVENTS', now).id, 'late');
  assert.equal(pickForRoom([{ ...o('draft', '2027-07-21', 1, 9), published: false }], 'EVENTS', now), null);
});

test('byPrecedence: /events "Happening now" leads with the event Event Jam shows (D15)', () => {
  // The public shape: no priority, no days (both admin-only or derived), so the kind's
  // default priority and the [start, end] length decide, as pickForRoom does.
  const strip = ({ priority, days, published, ...rest }) => { void priority; void days; void published; return rest; };
  const nowOn = (iso) => occurrencesBetween(SEED_SERIES.filter((s) => s.published !== false), iso, iso)
    .map(strip).sort(byPrecedence).slice(0, 2).map((o) => o.id);
  assert.equal(nowOn('2027-12-31')[0], 'new-years-eve');
  assert.equal(nowOn('2028-01-01')[0], 'new-years-day');
  for (const iso of ['2027-12-31', '2028-01-01']) {
    const full = occurrencesBetween(SEED_SERIES, isoOf(msOf(iso) - 2 * DAY), isoOf(msOf(iso) + 2 * DAY));
    assert.equal(nowOn(iso)[0], pickForRoom(full, 'EVENTS', Date.parse(`${iso}T15:00:00Z`))?.id);
  }
  // Same order with or without the admin-only fields.
  const o = (id, start, days, kind) => ({ id, kind, start, end: isoOf(msOf(start) + (days - 1) * DAY) });
  const list = [o('week', '2027-07-19', 7, 'fan'), o('faith', '2027-07-21', 1, 'faith'), o('holiday', '2027-07-21', 1, 'holiday'), o('late', '2027-07-20', 7, 'fan')];
  assert.deepEqual([...list].sort(byPrecedence).map((x) => x.id), ['holiday', 'late', 'week', 'faith']);
});

test('validateSeries: every seed series passes, including the word list', () => {
  for (const series of SEED_SERIES) {
    const result = validateSeries(series, { scan });
    assert.equal(result.ok, true, `${series.id}: ${JSON.stringify(result)}`);
  }
  // 48: with the advent calendar's link-out series (docs/specs/advent.md D17), without the
  // October ink draft (retired with its event on 2026-11-29, docs/specs/october-event-retired.md).
  assert.equal(SEED_SERIES.length, 48);
  assert.equal(new Set(SEED_SERIES.map((s) => s.id)).size, 48);
  assert.equal(SEED_SERIES.filter((s) => s.published !== false).length, 44);
  const counts = {};
  for (const s of SEED_SERIES) counts[s.kind] = (counts[s.kind] || 0) + 1;
  assert.deepEqual(counts, { holiday: 13, faith: 8, season: 4, day: 14, drawesome: 3, fan: 6 }); // drawesome: + the advent calendar, - the October ink draft
});

test('validateSeries refuses what the spec forbids', () => {
  const refused = (raw, field, options) => {
    const result = validateSeries(raw, options);
    assert.equal(result.ok, false, JSON.stringify(raw));
    if (field) assert.equal(result.field, field, JSON.stringify(result));
  };
  assert.equal(validateSeries(valid()).ok, true);
  refused(valid({ colour: 'red' }), 'colour'); // unknown key
  for (const event of COMMUNITY_EVENTS) refused(valid({ id: event.id }), 'id');
  for (const id of RESERVED_IDS) refused(valid({ id }), 'id');
  refused(valid({ id: 'ab' }), 'id');
  refused(valid({ id: 'Bad-Id' }), 'id');
  refused(valid({ id: 'x'.repeat(41) }), 'id');
  refused(valid({ rule: { type: 'fixed', month: 2, day: 29 } }), 'rule');
  refused(valid({ rule: { type: 'fixed', month: 4, day: 31 } }), 'rule');
  refused(valid({ rule: { type: 'nth', month: 5, weekday: 1, n: 5 } }), 'rule');
  refused(valid({ rule: { type: 'nth', month: 5, weekday: 7, n: 1 } }), 'rule');
  refused(valid({ rule: { type: 'easter', offset: 61 } }), 'rule');
  refused(valid({ rule: { type: 'dates', dates: { 2027: '2028-01-01' } } }), 'rule');
  refused(valid({ rule: { type: 'dates', dates: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(2026 + i), `${2026 + i}-03-01`])) } }), 'rule');
  refused(valid({ rule: { type: 'once', start: '2027-02-30' } }), 'rule');
  refused(valid({ rule: { type: 'fixed', month: 5, day: 5, extra: 1 } }), 'rule');
  refused(valid({ room: 'MAIN' }), 'room');
  refused(valid({ room: 'INKTOBER' }), 'room');
  for (const code of CALENDAR_ROOMS) assert.equal(validateSeries(valid({ room: code })).ok, true, code);
  refused(valid({ path: '/wall' }), 'path');
  assert.equal(validateSeries(valid({ path: LINK_PATHS[0] })).ok, true);
  refused(valid({ path: LINK_PATHS[0] }), 'path', { custom: true }); // link-outs are seed-only
  refused(valid({ kind: 'fan', title: 'Official Hero Week', sourceUrl: 'https://www.gutenberg.org/ebooks/11', sourceLabel: 'Book' }), 'title');
  refused(valid({ kind: 'fan', title: 'Hero Week ™', sourceUrl: 'https://www.gutenberg.org/ebooks/11', sourceLabel: 'Book' }), 'title');
  refused(valid({ sourceUrl: 'http://www.gutenberg.org/ebooks/11', sourceLabel: 'Book' }), 'sourceUrl');
  refused(valid({ sourceUrl: 'https://www.gutenberg.org/ebooks/11' }), 'sourceLabel'); // label required
  refused(valid({ sourceLabel: 'A label with no link' }), 'sourceLabel');
  refused(valid({ verifySource: 'javascript:alert(1)' }), 'verifySource');
  refused(valid({ title: 'x'.repeat(49) }), 'title');
  assert.equal(validateSeries(valid({ title: 'x'.repeat(48) })).ok, true);
  refused(valid({ emoji: '🎨🎨' }), 'emoji');
  refused(valid({ emoji: 'A' }), 'emoji');
  refused(valid({ emoji: '' }), 'emoji');
  assert.equal(validateSeries(valid({ emoji: '🕊️' })).ok, true); // one grapheme with a variation selector
  refused(valid({ days: 0 }), 'days');
  refused(valid({ days: 32 }), 'days');
  refused(valid({ more: ['a', 'b', 'c', 'd'] }), 'more');
  refused(valid({ region: 'usa' }), 'region');
  refused(valid({ blurb: 'x'.repeat(241) }), 'blurb');
  refused(valid({ prompt: '' }), 'prompt');
  refused(valid({ priority: 10 }), 'priority');
  refused(valid({ published: 'yes' }), 'published');
  refused(valid({ verifyBy: '2027-13-01' }), 'verifyBy');
  // The word list, when the server passes it.
  refused(valid({ prompt: 'Draw a porn cat' }), 'prompt', { scan });
  refused(valid({ title: 'Shit day' }), 'title', { scan }); // mild words are refused too
});

test('validateSeries cleans text: control and bidi characters removed, whitespace collapsed', () => {
  const result = validateSeries(valid({ title: '  Bidi\u202E day\u200B\n\tnow  ', note: '   ' }));
  assert.equal(result.ok, true);
  assert.equal(result.series.title, 'Bidi day now');
  assert.equal(result.series.note, null);
  assert.equal(result.series.priority, 1); // the default for 'day'
  assert.deepEqual(result.series.more, []);
});

test('seed policy: rooms, fan weeks, drafts and the fan disclaimer', () => {
  for (const s of SEED_SERIES.filter((x) => x.kind === 'faith')) assert.equal(s.room, null, s.id);
  for (const id of ['mlk-day', 'juneteenth', 'womens-day']) assert.equal(seedById.get(id).room, null, id);
  for (const s of SEED_SERIES.filter((x) => x.kind === 'fan')) {
    const v = validateSeries(s).series;
    if (v.published) {
      assert.ok(BOOK_DAYS.includes(s.id), `${s.id} is a published fan series but not a book day`);
      assert.equal(new URL(v.sourceUrl).hostname, 'www.gutenberg.org', s.id);
      assert.equal(v.verifySource, null, s.id);
    }
    for (const field of ['title', 'blurb', 'prompt', 'note', 'sourceLabel', ...v.more.map((_, i) => i)]) {
      const text = typeof field === 'number' ? v.more[field] : v[field];
      if (text) assert.doesNotMatch(text, /official|presents|presented by|sponsored|partner|™|©|®/i, `${s.id}.${field}`);
    }
  }
  for (const id of FILM_WEEKS) {
    const v = validateSeries(seedById.get(id)).series;
    assert.equal(v.published, false, id);
    assert.equal(v.sourceUrl, null, id);
    // Publishing a fan series needs a verifySource (film) or a sourceUrl (book).
    const publish = validateSeries({ ...seedById.get(id), published: true });
    assert.equal(publish.ok, false, id);
    assert.equal(publish.error, 'fan_unverified');
    assert.equal(validateSeries({ ...seedById.get(id), published: true, verifySource: 'https://example.com/announcement' }).ok, true, id);
  }
  // The October ink event's draft left the seed with the event (2026-11-29), and with it its link-out path.
  assert.equal(seedById.has('inktober'), false);
  assert.deepEqual(LINK_PATHS, ['/advent']);
  assert.equal(SEED_SERIES.some((s) => /inktober/i.test(JSON.stringify(s))), false);
  assert.match(FAN_DISCLAIMER, /isn't connected to or endorsed by/);
  assert.deepEqual(Object.keys(KIND_LABELS), EVENT_KINDS);
});

test('mergeSeries: overrides cannot change id or kind, rule only for dates/once seeds; bad overrides and custom ids are ignored', () => {
  const merged = mergeSeries(SEED_SERIES, {
    overrides: {
      'valentines-day': { title: 'Kindness Card Day', kind: 'faith', id: 'other', rule: { type: 'fixed', month: 3, day: 1 } },
      'superhero-week': { rule: { type: 'once', start: '2026-12-15' } },
      'halloween': { title: 'x'.repeat(60) }, // invalid: the seed version is served
    },
    custom: [
      valid({ id: 'robot-day' }),
      valid({ id: 'valentines-day' }), // a seed id: dropped
      valid({ id: 'robot-day', title: 'Duplicate' }), // a duplicate: dropped
      valid({ id: 'bad-custom', room: 'MAIN' }), // invalid: dropped
    ],
  });
  const byId = new Map(merged.map((s) => [s.id, s]));
  assert.equal(byId.get('valentines-day').title, 'Kindness Card Day');
  assert.equal(byId.get('valentines-day').kind, 'holiday');
  assert.deepEqual(byId.get('valentines-day').rule, { type: 'fixed', month: 2, day: 14 });
  assert.equal(byId.get('superhero-week').rule.start, '2026-12-15');
  assert.equal(byId.get('halloween').title, 'Halloween');
  assert.equal(byId.get('robot-day').title, 'Test Day');
  assert.equal(byId.has('bad-custom'), false);
  assert.equal(merged.length, 49); // 48 seeds (with the advent calendar) + one valid custom series
});

test('regionLabel', () => {
  assert.equal(regionLabel('world'), 'Around the world');
  assert.equal(regionLabel('US'), 'In the US');
  assert.equal(regionLabel('GB'), 'In the UK');
  assert.match(regionLabel('FR'), /^In (France|FR)$/);
});
