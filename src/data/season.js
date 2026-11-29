// The winter season switch (docs/specs/advent.md 6.1.1, 7.2). One config drives
// the homepage advent banner, the Christmas countdown, the falling snow and the
// nav link. Everything is decided from the visitor's LOCAL date, so on January 1
// the homepage goes back to exactly what it was, with no deploy and no request.
// An admin override (auto / on / off) arrives as <html data-season-override>,
// written by the server into the page shell (absent means auto).
//
// Pure: no imports, safe in the browser and in Node.

export const SEASON = Object.freeze({
  id: 'winter-2026',
  startsOn: '2026-11-28',
  endsOn: '2026-12-31',
  christmas: Object.freeze({ y: 2026, m: 12, d: 25 }),
});

const OVERRIDES = ['on', 'off'];

function partsOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return { y, m, d };
}

function cmp(a, b) {
  if (a.y !== b.y) return a.y < b.y ? -1 : 1;
  if (a.m !== b.m) return a.m < b.m ? -1 : 1;
  if (a.d !== b.d) return a.d < b.d ? -1 : 1;
  return 0;
}

const START = partsOf(SEASON.startsOn);
const END = partsOf(SEASON.endsOn);

// 'on' | 'off' | 'auto' from <html data-season-override>; anything else is auto.
export function readSeasonOverride(doc = globalThis.document) {
  try {
    const value = doc?.documentElement?.getAttribute?.('data-season-override');
    return OVERRIDES.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export function seasonActive(parts, override = 'auto') {
  if (override === 'on') return true;
  if (override === 'off') return false;
  return cmp(parts, START) >= 0 && cmp(parts, END) <= 0;
}

export function isArchive(parts) {
  return cmp(parts, { y: SEASON.christmas.y + 1, m: 1, d: 1 }) >= 0;
}

// 'before' | 'advent' | 'christmas' | 'after' | 'archive'
export function seasonPhase(parts) {
  if (isArchive(parts)) return 'archive';
  const { y } = SEASON.christmas;
  if (cmp(parts, { y, m: 12, d: 1 }) < 0) return 'before';
  if (cmp(parts, { y, m: 12, d: 25 }) < 0) return 'advent';
  if (cmp(parts, { y, m: 12, d: 25 }) === 0) return 'christmas';
  return 'after';
}

// { days, hours, minutes } until LOCAL Christmas Day 00:00 (minutes rounded up),
// or null from Christmas Day on.
export function christmasCountdown(date = new Date()) {
  const { y, m, d } = SEASON.christmas;
  const target = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
  const left = target - date.getTime();
  if (!(left > 0)) return null;
  const totalMinutes = Math.ceil(left / 60_000);
  return {
    days: Math.floor(totalMinutes / 1440),
    hours: Math.floor((totalMinutes % 1440) / 60),
    minutes: totalMinutes % 60,
  };
}

const unit = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ['17 days', '9 hrs', '41 min', 'until Christmas']: the short countdown in pieces
// that must not break inside, so a narrow screen wraps it between whole units.
export function countdownPieces(c) {
  return [unit(c.days, 'day', 'days'), unit(c.hours, 'hr', 'hrs'), `${c.minutes} min`, 'until Christmas'];
}

// "17 days 9 hrs 41 min until Christmas"
export function countdownShort(c) {
  return countdownPieces(c).join(' ');
}

// "17 days, 9 hours and 41 minutes until Christmas"
export function countdownLong(c) {
  return `${unit(c.days, 'day', 'days')}, ${unit(c.hours, 'hour', 'hours')} and ${unit(c.minutes, 'minute', 'minutes')} until Christmas`;
}
