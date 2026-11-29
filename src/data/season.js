// The winter season switch (docs/specs/advent.md 6.1.1, 7.2). One config drives
// the homepage advent banner, the Christmas countdown, the falling snow, the nav
// link and every other seasonal decoration (they all ask seasonActive, through
// useSeasonActive). Everything is decided from the visitor's LOCAL date: the
// season runs through December 30, so at local midnight on December 31 the site
// goes back to exactly what it was, with no deploy and no request. The one thing
// left behind is the Explore menu's "Holidays 2026" link to the /advent archive
// (seasonNavLink). An admin override (auto / on / off) arrives as
// <html data-season-override>, written by the server into the page shell
// (absent means auto).
//
// Pure: no imports, safe in the browser and in Node.

export const SEASON = Object.freeze({
  id: 'winter-2026',
  startsOn: '2026-11-28',
  endsOn: '2026-12-30', // the last seasonal day; from Dec 31 00:00 local the site is back to normal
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

// After the season by date (from the day after endsOn, so local Dec 31 on):
// /advent is the archive (every door open, no countdown), whatever the override.
export function isArchive(parts) {
  return cmp(parts, END) > 0;
}

// Which seasonal link the Explore menu carries: 'advent' ("Advent calendar")
// while the season is on, 'holidays' ("Holidays 2026", to the /advent archive)
// once it is over by date and not forced on, else null (before the season, or
// forced off before it ends). The override 'on' keeps the advent link; 'off'
// drops it and shows the holidays link only from Dec 31.
export function seasonNavLink(parts, override = 'auto') {
  if (seasonActive(parts, override)) return 'advent';
  return isArchive(parts) ? 'holidays' : null;
}

// 'before' | 'advent' | 'christmas' | 'after' (Dec 26 to 30) | 'archive' (from Dec 31)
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
