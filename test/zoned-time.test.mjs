// Time zones with Intl alone (src/utils/zonedTime.js).
//   node --test test/zoned-time.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offsetMinutes, isTimeZone, zonedToUtc, browserTimeZone, timeZoneList, formatPlanTime, zoneCity } from '../src/utils/zonedTime.js';

const iso = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
const wall = (year, month, day, hour, minute) => ({ year, month, day, hour, minute });

test('the ten named cases of Appendix A', () => {
  const cases = [
    ['New York, plain winter evening', wall(2026, 12, 12, 19, 0), 'America/New_York', '2026-12-13T00:00Z', null],
    ['New York, spring-forward gap 02:30', wall(2027, 3, 14, 2, 30), 'America/New_York', '2027-03-14T07:30Z', 'gap'],
    ['New York, fall-back overlap 01:30', wall(2027, 11, 7, 1, 30), 'America/New_York', '2027-11-07T05:30Z', 'overlap'],
    ['London, BST summer', wall(2027, 7, 1, 16, 0), 'Europe/London', '2027-07-01T15:00Z', null],
    ['Kolkata, +05:30', wall(2027, 1, 1, 9, 15), 'Asia/Kolkata', '2027-01-01T03:45Z', null],
    ['Chatham, +13:45 in January', wall(2027, 1, 10, 10, 0), 'Pacific/Chatham', '2027-01-09T20:15Z', null],
    ['Lord Howe, half-hour DST gap 02:15', wall(2027, 10, 3, 2, 15), 'Australia/Lord_Howe', '2027-10-02T15:45Z', 'gap'],
    ['Kiritimati, +14', wall(2027, 1, 1, 0, 0), 'Pacific/Kiritimati', '2026-12-31T10:00Z', null],
    ['Honolulu, no DST', wall(2027, 6, 1, 8, 0), 'Pacific/Honolulu', '2027-06-01T18:00Z', null],
    ['Sao Paulo, no DST since 2019', wall(2027, 1, 15, 18, 0), 'America/Sao_Paulo', '2027-01-15T21:00Z', null],
  ];
  for (const [label, w, tz, want, shift] of cases) {
    const { ms, shifted } = zonedToUtc(w, tz);
    assert.equal(iso(ms), want, label);
    assert.equal(shifted, shift, label);
  }
  assert.equal(offsetMinutes(Date.UTC(2027, 0, 10), 'Pacific/Chatham'), 825);
  assert.equal(offsetMinutes(Date.UTC(2027, 0, 1), 'Asia/Kolkata'), 330);
});

test('round trip: every 15 minutes of March and November 2027 in New York and Sydney', () => {
  let checked = 0;
  for (const tz of ['America/New_York', 'Australia/Sydney']) {
    const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    for (const [from, to] of [[Date.UTC(2027, 2, 1), Date.UTC(2027, 3, 1)], [Date.UTC(2027, 10, 1), Date.UTC(2027, 11, 1)]]) {
      for (let ms = from; ms < to; ms += 15 * 60_000) {
        const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
        const r = zonedToUtc(wall(+p.year, +p.month, +p.day, +p.hour % 24, +p.minute), tz);
        checked += 1;
        assert.notEqual(r.shifted, 'gap', `${tz} ${iso(ms)} is a real time, not a gap`);
        if (r.shifted === 'overlap') assert.ok(r.ms <= ms && ms - r.ms <= 3_600_000, `${tz} ${iso(ms)} overlap takes the earlier instant`);
        else assert.equal(r.ms, ms, `${tz} ${iso(ms)}`);
      }
    }
  }
  assert.equal(checked, 2 * (31 + 30) * 96);
});

test('isTimeZone, browserTimeZone, timeZoneList, zoneCity', () => {
  assert.equal(isTimeZone('Mars/Base'), false);
  assert.equal(isTimeZone(''), false);
  assert.equal(isTimeZone(null), false);
  assert.equal(isTimeZone(`${'A'.repeat(65)}`), false);
  assert.equal(isTimeZone('America/Los_Angeles'), true);
  assert.equal(isTimeZone(browserTimeZone()), true);
  const zones = timeZoneList();
  assert.ok(zones.includes('UTC'));
  assert.ok(zones.includes('America/New_York'));
  assert.equal(zoneCity('America/Los_Angeles'), 'Los Angeles');
  assert.equal(zoneCity('America/Argentina/Buenos_Aires'), 'Buenos Aires');
});

test('formatPlanTime: an end on another day names the day; a clock change inside names both zones', () => {
  // 2027-03-14 06:30Z to 10:30Z in Los Angeles: Saturday 10:30 PM PST to Sunday 3:30 AM PDT.
  const spring = Date.UTC(2027, 2, 14, 6, 30);
  assert.equal(formatPlanTime({ startsAt: spring, endsAt: spring + 4 * 3600_000 }, 'America/Los_Angeles').when,
    'Saturday, March 13 · 10:30 PM to Sunday, March 14, 3:30 AM your time (PST to PDT)');
  // Fall-back night: 1:00 AM PDT for three hours ends at 3:00 AM PST.
  const fall = Date.UTC(2027, 10, 7, 8, 0);
  assert.equal(formatPlanTime({ startsAt: fall, endsAt: fall + 3 * 3600_000 }, 'America/Los_Angeles').when,
    'Sunday, November 7 · 1:00 AM to 3:00 AM your time (PDT to PST)');
  // Across midnight with no clock change.
  const late = Date.UTC(2027, 0, 9, 23, 30);
  assert.equal(formatPlanTime({ startsAt: late, durationMin: 60 }, 'UTC').when,
    'Saturday, January 9 · 11:30 PM to Sunday, January 10, 12:30 AM your time (UTC)');
});

test('formatPlanTime: the viewer sees their own zone; only the owner view gets the host note', () => {
  // Saturday 2026-12-12, 4:00 PM in Los Angeles = 7:00 PM in New York = 2026-12-13T00:00Z.
  const startsAt = Date.UTC(2026, 11, 13, 0, 0);
  const publicView = { startsAt, endsAt: startsAt + 60 * 60_000 };
  const guest = formatPlanTime(publicView, 'America/New_York');
  assert.equal(guest.when, 'Saturday, December 12 · 7:00 to 8:00 PM your time (EST)');
  assert.equal(guest.hostNote, null);
  assert.doesNotMatch(JSON.stringify(guest), /Los Angeles/);

  const ownerView = { ...publicView, tz: 'America/Los_Angeles' };
  const ownerAway = formatPlanTime(ownerView, 'America/New_York');
  assert.equal(ownerAway.when, guest.when);
  assert.equal(ownerAway.hostNote, '(4:00 PM in Los Angeles, the time zone you picked)');
  const ownerHome = formatPlanTime(ownerView, 'America/Los_Angeles');
  assert.equal(ownerHome.when, 'Saturday, December 12 · 4:00 to 5:00 PM your time (PST)');
  assert.equal(ownerHome.hostNote, null);

  // Across noon the start keeps its own AM/PM; durationMin works without endsAt.
  const morning = formatPlanTime({ startsAt: Date.UTC(2027, 0, 9, 11, 30), durationMin: 90 }, 'UTC');
  assert.equal(morning.when, 'Saturday, January 9 · 11:30 AM to 1:00 PM your time (UTC)');
  // An unknown viewer zone falls back to UTC.
  assert.match(formatPlanTime(publicView, 'Mars/Base').when, /\(UTC\)$/);
});
