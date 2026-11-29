/* eslint-env node */
// The winter season switch (src/data/season.js, docs/specs/advent.md 6.1.1 and
// 7.1/7.2): when the banner, countdown and snow show, the admin override, the
// Christmas countdown, the December 31 revert and the "Holidays 2026" link,
// including the midnight boundary in real time zones (child processes with TZ).
//
//   node --test test/season.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  SEASON, christmasCountdown, countdownLong, countdownPieces, countdownShort, isArchive, readSeasonOverride, seasonActive, seasonNavLink, seasonPhase,
} from '../src/data/season.js';

const SEASON_MODULE = fileURLToPath(new URL('../src/data/season.js', import.meta.url));
const ADVENT_MODULE = fileURLToPath(new URL('../src/data/advent.js', import.meta.url));

const p = (y, m, d) => ({ y, m, d });
const fakeDoc = (value) => ({ documentElement: { getAttribute: (name) => (name === 'data-season-override' ? value : null) } });

test('the season window by local date (auto)', () => {
  assert.equal(SEASON.startsOn, '2026-11-28');
  assert.equal(SEASON.endsOn, '2026-12-30');
  assert.equal(seasonActive(p(2026, 11, 27)), false);
  assert.equal(seasonActive(p(2026, 11, 28)), true);
  assert.equal(seasonActive(p(2026, 12, 3)), true);
  assert.equal(seasonActive(p(2026, 12, 30)), true);
  assert.equal(seasonActive(p(2026, 12, 31)), false, 'December 31 is back to normal');
  assert.equal(seasonActive(p(2027, 1, 1)), false);
  assert.equal(seasonActive(p(2027, 1, 1), 'auto'), false);
});

test('the admin override wins over the date', () => {
  assert.equal(seasonActive(p(2026, 12, 3), 'off'), false);
  assert.equal(seasonActive(p(2027, 1, 5), 'on'), true);
  assert.equal(seasonPhase(p(2027, 1, 5)), 'archive');
  assert.equal(seasonActive(p(2026, 12, 31), 'on'), true);
  assert.equal(seasonActive(p(2026, 12, 30), 'off'), false);
  assert.equal(seasonActive(p(2026, 12, 3), 'garbage'), true, 'an unknown override is auto');
});

test('readSeasonOverride reads only on/off from <html>', () => {
  assert.equal(readSeasonOverride(fakeDoc('on')), 'on');
  assert.equal(readSeasonOverride(fakeDoc('off')), 'off');
  for (const value of [null, '', 'auto', 'ON', 'yes', 'true', ' on']) assert.equal(readSeasonOverride(fakeDoc(value)), 'auto', String(value));
  assert.equal(readSeasonOverride(undefined), 'auto');
  assert.equal(readSeasonOverride({}), 'auto');
  assert.equal(readSeasonOverride({ documentElement: { getAttribute: () => { throw new Error('boom'); } } }), 'auto');
});

test('seasonPhase for every phase', () => {
  assert.equal(seasonPhase(p(2026, 11, 28)), 'before');
  assert.equal(seasonPhase(p(2026, 11, 30)), 'before');
  assert.equal(seasonPhase(p(2026, 12, 1)), 'advent');
  assert.equal(seasonPhase(p(2026, 12, 24)), 'advent');
  assert.equal(seasonPhase(p(2026, 12, 25)), 'christmas');
  assert.equal(seasonPhase(p(2026, 12, 26)), 'after');
  assert.equal(seasonPhase(p(2026, 12, 30)), 'after');
  assert.equal(seasonPhase(p(2026, 12, 31)), 'archive');
  assert.equal(seasonPhase(p(2027, 1, 1)), 'archive');
  assert.equal(isArchive(p(2026, 11, 28)), false);
  assert.equal(isArchive(p(2026, 12, 30)), false);
  assert.equal(isArchive(p(2026, 12, 31)), true);
  assert.equal(isArchive(p(2027, 1, 1)), true);
  assert.equal(isArchive(p(2027, 11, 28)), true, 'the 2026 archive stays the archive');
});

test('Christmas countdown in local time, minutes rounded up', () => {
  assert.deepEqual(christmasCountdown(new Date(2026, 11, 24, 23, 59, 30)), { days: 0, hours: 0, minutes: 1 });
  assert.deepEqual(christmasCountdown(new Date(2026, 11, 1, 0, 0, 0)), { days: 24, hours: 0, minutes: 0 });
  assert.deepEqual(christmasCountdown(new Date(2026, 11, 7, 14, 19, 0)), { days: 17, hours: 9, minutes: 41 });
  assert.equal(christmasCountdown(new Date(2026, 11, 25, 0, 0, 0)), null);
  assert.equal(christmasCountdown(new Date(2026, 11, 28, 12, 0, 0)), null);
  assert.equal(christmasCountdown(new Date(2027, 0, 1)), null);
});

test('countdown words, with singulars', () => {
  assert.equal(countdownShort({ days: 17, hours: 9, minutes: 41 }), '17 days 9 hrs 41 min until Christmas');
  assert.equal(countdownShort({ days: 1, hours: 1, minutes: 1 }), '1 day 1 hr 1 min until Christmas');
  assert.equal(countdownLong({ days: 17, hours: 9, minutes: 41 }), '17 days, 9 hours and 41 minutes until Christmas');
  assert.equal(countdownLong({ days: 1, hours: 1, minutes: 1 }), '1 day, 1 hour and 1 minute until Christmas');
  assert.equal(countdownLong({ days: 0, hours: 0, minutes: 1 }), '0 days, 0 hours and 1 minute until Christmas');
});

test('the short countdown comes in whole pieces, so a phone wraps it between units (never "0 / min")', () => {
  assert.deepEqual(countdownPieces({ days: 21, hours: 12, minutes: 0 }), ['21 days', '12 hrs', '0 min', 'until Christmas']);
  assert.deepEqual(countdownPieces({ days: 1, hours: 1, minutes: 1 }), ['1 day', '1 hr', '1 min', 'until Christmas']);
  assert.equal(countdownPieces({ days: 11, hours: 11, minutes: 0 }).join(' '), countdownShort({ days: 11, hours: 11, minutes: 0 }));
});

test('December 31: inactive and archive, so the homepage is the old one', () => {
  for (const day of [p(2026, 12, 31), p(2027, 1, 1)]) {
    assert.equal(seasonActive(day, readSeasonOverride(fakeDoc(null))), false);
    assert.equal(isArchive(day), true);
  }
  assert.equal(christmasCountdown(new Date(2026, 11, 31, 0, 0, 0)), null);
  assert.equal(christmasCountdown(new Date(2027, 0, 1, 0, 0, 0)), null);
});

test('the Explore link: "Advent calendar" in the season, "Holidays 2026" from Dec 31, nothing before', () => {
  assert.equal(seasonNavLink(p(2026, 11, 27)), null);
  assert.equal(seasonNavLink(p(2026, 11, 28)), 'advent');
  assert.equal(seasonNavLink(p(2026, 12, 15)), 'advent');
  assert.equal(seasonNavLink(p(2026, 12, 30)), 'advent');
  assert.equal(seasonNavLink(p(2026, 12, 31)), 'holidays');
  assert.equal(seasonNavLink(p(2027, 1, 1)), 'holidays');
  assert.equal(seasonNavLink(p(2027, 6, 1)), 'holidays', 'it stays after the season');
  assert.equal(seasonNavLink(p(2026, 12, 31), 'garbage'), 'holidays');
});

test('the Explore link with the admin override: on keeps the advent link, off shows holidays only from Dec 31', () => {
  assert.equal(seasonNavLink(p(2026, 11, 20), 'on'), 'advent');
  assert.equal(seasonNavLink(p(2026, 12, 31), 'on'), 'advent');
  assert.equal(seasonNavLink(p(2027, 1, 5), 'on'), 'advent');
  assert.equal(seasonNavLink(p(2026, 11, 20), 'off'), null);
  assert.equal(seasonNavLink(p(2026, 12, 15), 'off'), null);
  assert.equal(seasonNavLink(p(2026, 12, 30), 'off'), null);
  assert.equal(seasonNavLink(p(2026, 12, 31), 'off'), 'holidays');
  assert.equal(seasonNavLink(p(2027, 1, 5), 'off'), 'holidays');
});

// The real midnight in real zones: each instant is evaluated in a child process with
// that TZ, through localParts (what the browser hooks use) and the season module.
function seasonInZone(tz, iso) {
  const script = `Promise.all([import(${JSON.stringify(`file://${ADVENT_MODULE}`)}), import(${JSON.stringify(`file://${SEASON_MODULE}`)})]).then(([a, s]) => {
    const parts = a.localParts(new Date(${JSON.stringify(iso)}));
    process.stdout.write(JSON.stringify({ parts, active: s.seasonActive(parts), archive: s.isArchive(parts), phase: s.seasonPhase(parts), link: s.seasonNavLink(parts) }));
  })`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }));
}

test('the Dec 30 23:59:59 / Dec 31 00:00 local boundary in UTC+14, UTC-11 and between', () => {
  const zones = [
    // [zone, the UTC instant of local Dec 31 00:00]
    ['Pacific/Kiritimati', '2026-12-30T10:00:00Z'], // UTC+14, the first place on Earth
    ['Pacific/Auckland', '2026-12-30T11:00:00Z'], // UTC+13 (summer time)
    ['Asia/Tokyo', '2026-12-30T15:00:00Z'], // UTC+9
    ['Europe/London', '2026-12-31T00:00:00Z'], // UTC+0
    ['America/New_York', '2026-12-31T05:00:00Z'], // UTC-5
    ['America/Los_Angeles', '2026-12-31T08:00:00Z'], // UTC-8
    ['Pacific/Pago_Pago', '2026-12-31T11:00:00Z'], // UTC-11, among the last
  ];
  for (const [tz, midnight] of zones) {
    const before = seasonInZone(tz, new Date(Date.parse(midnight) - 1000).toISOString());
    assert.deepEqual(before, { parts: p(2026, 12, 30), active: true, archive: false, phase: 'after', link: 'advent' }, `${tz} Dec 30 23:59:59`);
    const after = seasonInZone(tz, midnight);
    assert.deepEqual(after, { parts: p(2026, 12, 31), active: false, archive: true, phase: 'archive', link: 'holidays' }, `${tz} Dec 31 00:00`);
  }
  // One instant, two answers: when Kiritimati is already back to normal, Pago Pago is still on Dec 29.
  assert.equal(seasonInZone('Pacific/Pago_Pago', '2026-12-30T10:00:00Z').active, true);
});
