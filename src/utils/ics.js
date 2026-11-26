// RFC 5545 calendar files (pure; shared by the server routes and the tests).
// CRLF line ends, lines folded at 75 octets without splitting a UTF-8 sequence,
// TEXT values escaped. Public events are all-day floating dates; a planned event is
// a UTC instant with a 15-minute reminder. A plan file never carries the room code:
// the plan link leads to the room.
import { FAN_DISCLAIMER } from '../data/eventCalendar.js';

const DAY = 86_400_000;
const UID_HOST = 'drawesome.art';
export const DEFAULT_ORIGIN = 'https://drawesome.art';
const encoder = new TextEncoder();

// TEXT escaping (RFC 5545 3.3.11): backslash, semicolon, comma and newlines.
export function escapeText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// Fold one content line to physical lines of at most 75 octets. A continuation line
// starts with one space, which counts toward its 75. Never splits a code point.
export function fold(line) {
  const out = [];
  let current = '';
  let size = 0;
  for (const ch of String(line)) {
    const n = encoder.encode(ch).length;
    if (size + n > 75) {
      out.push(current);
      current = ' ';
      size = 1;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join('\r\n');
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateValue = (iso) => iso.replace(/-/g, '');
const nextDate = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const absolute = (origin, href) => (/^https?:\/\//.test(href) ? href : `${String(origin || DEFAULT_ORIGIN).replace(/\/+$/, '')}${href.startsWith('/') ? '' : '/'}${href}`);

function vevent(e, now) {
  const lines = ['BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp(now)}`];
  if (Number.isInteger(e.sequence)) lines.push(`SEQUENCE:${e.sequence}`);
  if (e.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${dateValue(e.start)}`, `DTEND;VALUE=DATE:${dateValue(nextDate(e.end))}`, 'TRANSP:TRANSPARENT');
  } else {
    lines.push(`DTSTART:${stamp(e.startsAt)}`, `DTEND:${stamp(e.endsAt)}`);
  }
  lines.push(`SUMMARY:${escapeText(e.summary)}`);
  if (e.description) lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.url) lines.push(`URL:${e.url}`);
  if (e.status === 'cancelled') lines.push('STATUS:CANCELLED');
  if (e.alarmMinutes) {
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(e.summary)}`, `TRIGGER:-PT${e.alarmMinutes}M`, 'END:VALARM');
  }
  lines.push('END:VEVENT');
  return lines;
}

// A whole calendar file. `name` sets X-WR-CALNAME; `refresh` adds the refresh hints a
// subscribed feed wants (once a day).
export function calendarFile(events, { name = null, now = Date.now(), refresh = false } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Drawesome//Events//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  if (name) lines.push(`X-WR-CALNAME:${escapeText(name)}`);
  if (refresh) lines.push('REFRESH-INTERVAL;VALUE=DURATION:P1D', 'X-PUBLISHED-TTL:P1D');
  for (const e of events) lines.push(...vevent(e, now));
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

// One public occurrence (the API's occurrence shape) as an all-day event. Fan weeks
// carry the fixed non-affiliation line.
export function occurrenceEvent(occurrence, origin = DEFAULT_ORIGIN) {
  const url = absolute(origin, occurrence.href || `/events/${occurrence.id}`);
  const description = [occurrence.prompt, occurrence.kind === 'fan' ? FAN_DISCLAIMER : null, url].filter(Boolean).join('\n');
  return {
    uid: `${occurrence.id}-${occurrence.start}@${UID_HOST}`,
    allDay: true,
    start: occurrence.start,
    end: occurrence.end || occurrence.start,
    summary: [occurrence.emoji, occurrence.title].filter(Boolean).join(' '),
    description,
    url,
  };
}

// One planned event as a timed event with a 15-minute reminder. `plan` needs id, title,
// theme, startsAt and endsAt (or durationMin); sequence and status are optional.
export function planEvent(plan, origin = DEFAULT_ORIGIN) {
  const url = absolute(origin, `/plan/${plan.id}`);
  const endsAt = Number.isFinite(plan.endsAt) ? plan.endsAt : plan.startsAt + (plan.durationMin || 60) * 60_000;
  return {
    uid: `plan-${plan.id}@${UID_HOST}`,
    allDay: false,
    sequence: Number.isInteger(plan.sequence) ? plan.sequence : 0,
    startsAt: plan.startsAt,
    endsAt,
    summary: plan.title,
    description: `Theme: ${plan.theme}\n${url}`,
    url,
    status: plan.status === 'cancelled' ? 'cancelled' : null,
    alarmMinutes: 15,
  };
}
