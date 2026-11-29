/* eslint-env node */
// The advent calendar's date rules (src/data/advent.js, docs/specs/advent.md 4.1
// and 7.1): the server's UTC+14 release instant, the visitor's local-date doors,
// day parsing and the sheet ids. The time-zone rows run in child processes with
// their own TZ, so the local calendar is the real one for that zone.
//
//   node --test test/advent-dates.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ADVENT_SHEET_RE, adventSheetDay, adventSheetId, compareParts, dayIso, daysUntil, isReleased, localDoorPhase,
  localParts, parseAdventDay, releaseAtMs,
} from '../src/data/advent.js';

const MODULE = fileURLToPath(new URL('../src/data/advent.js', import.meta.url));

test('the server releases day N at Dec N 00:00 in UTC+14', () => {
  assert.equal(new Date(releaseAtMs(1)).toISOString(), '2026-11-30T10:00:00.000Z');
  assert.equal(new Date(releaseAtMs(7)).toISOString(), '2026-12-06T10:00:00.000Z');
  assert.equal(new Date(releaseAtMs(25)).toISOString(), '2026-12-24T10:00:00.000Z');
  assert.equal(isReleased(1, releaseAtMs(1) - 1), false);
  assert.equal(isReleased(1, releaseAtMs(1)), true);
  assert.equal(isReleased(25, Date.parse('2026-12-24T09:59:59.999Z')), false);
  assert.equal(isReleased(25, Date.parse('2026-12-24T10:00:00.000Z')), true);
  assert.equal(releaseAtMs(0), Infinity);
  assert.equal(releaseAtMs(26), Infinity);
  assert.equal(isReleased(26, Date.parse('2030-01-01T00:00:00Z')), false);
  assert.equal(isReleased(1, NaN), false);
});

test('parseAdventDay takes 1..25 written plainly and nothing else', () => {
  for (let day = 1; day <= 25; day++) assert.equal(parseAdventDay(String(day)), day);
  for (const bad of ['0', '26', '07', '7.0', 'x', '', ' 7', '7 ', '-1', '1e1', '+7', '١']) assert.equal(parseAdventDay(bad), null, bad);
  assert.equal(parseAdventDay(7), null);
  assert.equal(parseAdventDay(null), null);
});

test('sheet ids and dates', () => {
  assert.equal(adventSheetId(7), 'advent:7');
  assert.equal(adventSheetDay('advent:7'), 7);
  assert.equal(adventSheetDay('advent:25'), 25);
  for (const bad of ['advent:0', 'advent:26', 'advent:07', 'advent:x', 'advent:', 'lib:advent:7', 'advent:7 ', null, 7]) {
    assert.equal(adventSheetDay(bad), null, String(bad));
  }
  assert.equal(ADVENT_SHEET_RE.test('advent:1'), true);
  assert.equal(dayIso(7), '2026-12-07');
  assert.equal(dayIso(25), '2026-12-25');
});

test('doors follow the local calendar date', () => {
  assert.equal(localDoorPhase(1, { y: 2026, m: 11, d: 30 }), 'locked');
  assert.equal(localDoorPhase(1, { y: 2026, m: 12, d: 1 }), 'today');
  assert.equal(localDoorPhase(1, { y: 2026, m: 12, d: 2 }), 'past');
  assert.equal(localDoorPhase(12, { y: 2026, m: 12, d: 7 }), 'locked');
  assert.equal(localDoorPhase(7, { y: 2026, m: 12, d: 7 }), 'today');
  assert.equal(localDoorPhase(25, { y: 2026, m: 12, d: 25 }), 'today');
  assert.equal(localDoorPhase(25, { y: 2027, m: 1, d: 1 }), 'past');
  assert.equal(localDoorPhase(1, { y: 2025, m: 12, d: 31 }), 'locked');
  assert.equal(compareParts({ y: 2026, m: 12, d: 1 }, { y: 2026, m: 12, d: 1 }), 0);
  assert.equal(compareParts({ y: 2026, m: 11, d: 30 }, { y: 2026, m: 12, d: 1 }), -1);
  assert.equal(compareParts({ y: 2027, m: 1, d: 1 }, { y: 2026, m: 12, d: 31 }), 1);
});

test('daysUntil counts calendar days across the month boundary', () => {
  assert.equal(daysUntil(12, { y: 2026, m: 12, d: 7 }), 5);
  assert.equal(daysUntil(20, { y: 2026, m: 12, d: 3 }), 17);
  assert.equal(daysUntil(1, { y: 2026, m: 11, d: 29 }), 2);
  assert.equal(daysUntil(1, { y: 2026, m: 11, d: 30 }), 1);
  assert.equal(daysUntil(7, { y: 2026, m: 12, d: 7 }), 0);
  assert.equal(daysUntil(1, { y: 2026, m: 12, d: 2 }), -1);
  assert.equal(daysUntil(25, { y: 2026, m: 10, d: 31 }), 55);
});

// The 7.1 worked examples: instant, zone, local date, door 1, server day 1.
const ROWS = [
  { at: '2026-11-30T09:59:59Z', tz: 'Pacific/Kiritimati', local: { y: 2026, m: 11, d: 30 }, door: 'locked', released: false },
  { at: '2026-11-30T10:00:00Z', tz: 'Pacific/Kiritimati', local: { y: 2026, m: 12, d: 1 }, door: 'today', released: true },
  { at: '2026-11-30T10:00:00Z', tz: 'Europe/London', local: { y: 2026, m: 11, d: 30 }, door: 'locked', released: true },
  { at: '2026-12-01T05:00:00Z', tz: 'America/New_York', local: { y: 2026, m: 12, d: 1 }, door: 'today', released: true },
  { at: '2026-12-01T11:00:00Z', tz: 'Pacific/Pago_Pago', local: { y: 2026, m: 12, d: 1 }, door: 'today', released: true },
];

function partsInZone(tz, iso) {
  const script = `import(${JSON.stringify('file://' + MODULE)}).then((m) => process.stdout.write(JSON.stringify(m.localParts(new Date(${JSON.stringify(iso)})))))`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }));
}

test('the 7.1 table: local date in each zone, door phase and server release', () => {
  for (const row of ROWS) {
    const parts = partsInZone(row.tz, row.at);
    assert.deepEqual(parts, row.local, `${row.tz} at ${row.at}`);
    assert.equal(localDoorPhase(1, parts), row.door, `${row.tz} at ${row.at}`);
    assert.equal(isReleased(1, Date.parse(row.at)), row.released, `${row.tz} at ${row.at}`);
  }
  // A device clock set a day ahead: the local date says Dec 1, the server says not yet ("waiting").
  const wrongClockParts = { y: 2026, m: 12, d: 1 };
  assert.equal(localDoorPhase(1, wrongClockParts), 'today');
  assert.equal(isReleased(1, Date.parse('2026-11-30T09:00:00Z')), false);
});

test('a correct clock never sees a local date ahead of the server release', () => {
  // UTC+14 midnight comes first: for every zone, local Dec N 00:00 is at or after the release.
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Auckland', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'Pacific/Pago_Pago']) {
    const script = `import(${JSON.stringify('file://' + MODULE)}).then((m) => {
      let bad = 0;
      for (let day = 1; day <= 25; day++) {
        const localMidnight = new Date(2026, 11, day, 0, 0, 0, 0).getTime();
        if (localMidnight < m.releaseAtMs(day)) bad++;
      }
      process.stdout.write(String(bad));
    })`;
    const bad = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    assert.equal(bad, '0', tz);
  }
  assert.deepEqual(localParts(new Date(2026, 11, 7, 12)), { y: 2026, m: 12, d: 7 });
});
