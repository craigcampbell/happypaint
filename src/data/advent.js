// The Advent Calendar 2026: dates only (docs/specs/advent.md 4.1). Pure, no
// imports, safe in the browser and in Node. It holds NO content: titles, ideas
// and scenes live in a JSON file that only the server reads (loaded by
// server/adventPrompts.js), so a future day's words never ship in the client
// bundle.
//
// Two clocks, one rule each:
//   - The server releases day N at Dec N 00:00 in UTC+14 (the earliest real
//     time zone) and never sends anything about day N before then.
//   - A visitor's door N opens on their own LOCAL calendar date Dec N (and only
//     once the server says it is released).

export const ADVENT_YEAR = 2026;
export const ADVENT_DAYS = 25;
export const ADVENT_EVENT_ID = 'advent-calendar';
export const EARLIEST_UTC_OFFSET_MIN = 14 * 60; // UTC+14
export const ADVENT_SHEET_RE = /^advent:([1-9]|1\d|2[0-5])$/;
export const STYLE_LABELS = Object.freeze({
  cute: 'Cute and simple',
  landscape: 'Snowy landscape',
  geometric: 'Geometric animals',
  intricate: 'Detailed and relaxing',
  storybook: 'Classic storybook',
});

const DAY_RE = /^(?:[1-9]|1\d|2[0-5])$/;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// '7' -> 7; '07', '0', '26', 'x', '7.0', ' 7' -> null.
export function parseAdventDay(text) {
  if (typeof text !== 'string' || !DAY_RE.test(text)) return null;
  return Number(text);
}

function validDay(day) {
  return Number.isInteger(day) && day >= 1 && day <= ADVENT_DAYS;
}

// Dec `day` 00:00 in UTC+14, as epoch ms.
export function releaseAtMs(day) {
  if (!validDay(day)) return Infinity;
  return Date.UTC(ADVENT_YEAR, 11, day) - (EARLIEST_UTC_OFFSET_MIN / 60) * HOUR_MS;
}

export function isReleased(day, nowMs) {
  return Number.isFinite(nowMs) && nowMs >= releaseAtMs(day);
}

export function dayIso(day) {
  return `${ADVENT_YEAR}-12-${String(day).padStart(2, '0')}`;
}

export function adventSheetId(day) {
  return `advent:${day}`;
}

// 'advent:7' -> 7, anything else -> null.
export function adventSheetDay(id) {
  if (typeof id !== 'string') return null;
  const match = ADVENT_SHEET_RE.exec(id);
  return match ? Number(match[1]) : null;
}

// { y, m, d } from the LOCAL calendar of `date`.
export function localParts(date = new Date()) {
  return { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
}

export function compareParts(a, b) {
  if (a.y !== b.y) return a.y < b.y ? -1 : 1;
  if (a.m !== b.m) return a.m < b.m ? -1 : 1;
  if (a.d !== b.d) return a.d < b.d ? -1 : 1;
  return 0;
}

// 'locked' before Dec `day` (local), 'today' on it, 'past' after.
export function localDoorPhase(day, parts) {
  const cmp = compareParts(parts, { y: ADVENT_YEAR, m: 12, d: day });
  if (cmp < 0) return 'locked';
  return cmp === 0 ? 'today' : 'past';
}

// Whole calendar days from `parts` to Dec `day` (0 on the day, negative after).
// Counted between the UTC midnights of the two calendar dates, so a daylight
// saving change never shifts the count.
export function daysUntil(day, parts) {
  return Math.round((Date.UTC(ADVENT_YEAR, 11, day) - Date.UTC(parts.y, parts.m - 1, parts.d)) / DAY_MS);
}
