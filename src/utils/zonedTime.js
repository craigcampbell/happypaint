// Time zones with Intl alone (no library): turn "this date and time in this IANA zone"
// into a UTC instant for the plan form, and show a plan's time in the viewer's own
// zone. A planner's zone is shown back to the planner only: an IANA zone names a city,
// and a planner may be 13 (spec D9, 7.8).
//
// Note: Intl.DateTimeFormat throws when `dateStyle`/`timeStyle` are combined with
// `timeZoneName`, so every formatter here uses explicit fields.
const formatters = new Map();
function partsFormatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, f);
  }
  return f;
}
const partsOf = (formatter, ms) => Object.fromEntries(formatter.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));

// The zone's offset from UTC, in minutes, at one instant (east positive).
export function offsetMinutes(ms, timeZone) {
  const p = partsOf(partsFormatter(timeZone), ms);
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function isTimeZone(name) {
  if (typeof name !== 'string' || !name || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

// wall = { year, month, day, hour, minute } in `timeZone`. Returns { ms, shifted }:
//   shifted 'gap'      the wall time does not exist (clocks spring forward): moved later by the gap
//   shifted 'overlap'  it happens twice (clocks fall back): the EARLIER instant is used
//   shifted null       an ordinary time
export function zonedToUtc(wall, timeZone) {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const candidates = new Set();
  // The offset can only be one of the offsets in force within a day either side.
  for (const probe of [naive - 86_400_000, naive, naive + 86_400_000]) candidates.add(offsetMinutes(probe, timeZone));
  const hits = [...candidates]
    .map((off) => naive - off * 60_000)
    .filter((ms) => offsetMinutes(ms, timeZone) === Math.round((naive - ms) / 60_000))
    .sort((a, b) => a - b);
  if (hits.length) return { ms: hits[0], shifted: hits.length > 1 ? 'overlap' : null };
  // A gap: read the wall time with the offset in force before the change, which lands after it.
  const before = offsetMinutes(naive - 86_400_000, timeZone);
  return { ms: naive - before * 60_000, shifted: 'gap' };
}

export function browserTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimeZone(zone) ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

const FALLBACK_ZONES = [
  'UTC', 'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver', 'America/Phoenix',
  'America/Chicago', 'America/New_York', 'America/Halifax', 'America/Mexico_City', 'America/Bogota', 'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires', 'Europe/London', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Berlin', 'Europe/Athens',
  'Africa/Lagos', 'Africa/Johannesburg', 'Africa/Nairobi', 'Asia/Dubai', 'Asia/Karachi', 'Asia/Kolkata',
  'Asia/Bangkok', 'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Kiritimati',
];
export function timeZoneList() {
  try {
    if (typeof Intl.supportedValuesOf === 'function') {
      const zones = Intl.supportedValuesOf('timeZone');
      if (Array.isArray(zones) && zones.length) return zones.includes('UTC') ? [...zones] : ['UTC', ...zones];
    }
  } catch {
    // Fall back to the short list.
  }
  return [...FALLBACK_ZONES];
}

// "America/Los_Angeles" -> "Los Angeles"; "UTC" -> "UTC".
export function zoneCity(timeZone) {
  const last = String(timeZone || 'UTC').split('/').pop();
  return last.replace(/_/g, ' ');
}

function timeParts(ms, timeZone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' });
  const p = partsOf(f, ms);
  return {
    date: `${p.weekday}, ${p.month} ${p.day}`,
    clock: `${p.hour}:${p.minute}`,
    period: p.dayPeriod || '',
    zone: p.timeZoneName || timeZone,
  };
}

// The words for a plan's time, in the viewer's zone (spec 5.7.5, 12.2):
//   when      "Saturday, December 12 · 7:00 to 8:00 PM your time (EST)"; across midnight
//             "Saturday, March 13 · 10:30 PM to Sunday, March 14, 3:30 AM your time (PST to PDT)"
//   hostNote  "(4:00 PM in Los Angeles, the time zone you picked)", only for the owner's
//             view (the plan carries `tz`, which only the OwnerView does) when the
//             owner's current zone shows a different time; otherwise null.
export function formatPlanTime(plan, viewerTz = browserTimeZone()) {
  const tz = isTimeZone(viewerTz) ? viewerTz : 'UTC';
  const startsAt = plan.startsAt;
  const endsAt = Number.isFinite(plan.endsAt) ? plan.endsAt : startsAt + (plan.durationMin || 60) * 60_000;
  const start = timeParts(startsAt, tz);
  const end = timeParts(endsAt, tz);
  // The end names its own day when it falls on another one ("to Sunday, March 14, 3:30 AM"),
  // and the zone names both abbreviations when a clock change falls inside ("(PDT to PST)").
  const sameDay = start.date === end.date;
  const sameZone = start.zone === end.zone;
  const startText = start.period === end.period && sameDay && sameZone ? start.clock : `${start.clock} ${start.period}`;
  const endText = `${sameDay ? '' : `${end.date}, `}${end.clock} ${end.period}`;
  const when = `${start.date} · ${startText} to ${endText} your time (${sameZone ? start.zone : `${start.zone} to ${end.zone}`})`;
  let hostNote = null;
  if (plan.tz && isTimeZone(plan.tz) && plan.tz !== tz && offsetMinutes(startsAt, plan.tz) !== offsetMinutes(startsAt, tz)) {
    const host = timeParts(startsAt, plan.tz);
    hostNote = `(${host.clock} ${host.period} in ${zoneCity(plan.tz)}, the time zone you picked)`;
  }
  return { when, hostNote };
}
