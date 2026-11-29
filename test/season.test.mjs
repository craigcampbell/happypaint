/* eslint-env node */
// The winter season switch (src/data/season.js, docs/specs/advent.md 6.1.1 and
// 7.1/7.2): when the banner, countdown and snow show, the admin override, the
// Christmas countdown and the January 1 revert.
//
//   node --test test/season.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SEASON, christmasCountdown, countdownLong, countdownPieces, countdownShort, isArchive, readSeasonOverride, seasonActive, seasonPhase,
} from '../src/data/season.js';

const p = (y, m, d) => ({ y, m, d });
const fakeDoc = (value) => ({ documentElement: { getAttribute: (name) => (name === 'data-season-override' ? value : null) } });

test('the season window by local date (auto)', () => {
  assert.equal(SEASON.startsOn, '2026-11-28');
  assert.equal(SEASON.endsOn, '2026-12-31');
  assert.equal(seasonActive(p(2026, 11, 27)), false);
  assert.equal(seasonActive(p(2026, 11, 28)), true);
  assert.equal(seasonActive(p(2026, 12, 3)), true);
  assert.equal(seasonActive(p(2026, 12, 31)), true);
  assert.equal(seasonActive(p(2027, 1, 1)), false);
  assert.equal(seasonActive(p(2027, 1, 1), 'auto'), false);
});

test('the admin override wins over the date', () => {
  assert.equal(seasonActive(p(2026, 12, 3), 'off'), false);
  assert.equal(seasonActive(p(2027, 1, 5), 'on'), true);
  assert.equal(seasonPhase(p(2027, 1, 5)), 'archive');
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
  assert.equal(seasonPhase(p(2026, 12, 31)), 'after');
  assert.equal(seasonPhase(p(2027, 1, 1)), 'archive');
  assert.equal(isArchive(p(2026, 12, 31)), false);
  assert.equal(isArchive(p(2027, 1, 1)), true);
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

test('January 1: inactive and archive, so the homepage is the old one', () => {
  const jan1 = p(2027, 1, 1);
  assert.equal(seasonActive(jan1, readSeasonOverride(fakeDoc(null))), false);
  assert.equal(isArchive(jan1), true);
  assert.equal(christmasCountdown(new Date(2027, 0, 1, 0, 0, 0)), null);
});
