// Calendar files (src/utils/ics.js): folding, escaping, all-day and timed events.
//   node --test test/ics.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeText, fold, calendarFile, occurrenceEvent, planEvent } from '../src/utils/ics.js';
import { occurrencesBetween, mergeSeries, FAN_DISCLAIMER } from '../src/data/eventCalendar.js';
import { SEED_SERIES } from '../src/data/eventCalendarSeed.js';
import { parseIcs } from './harness/icsReader.mjs';

const encoder = new TextEncoder();
const NOW = Date.UTC(2026, 10, 26, 12);
const physicalLines = (text) => text.slice(0, -2).split('\r\n');

test('escapeText escapes backslash, semicolon, comma and newlines', () => {
  assert.equal(escapeText('a\\b;c,d\ne\r\nf'), 'a\\\\b\\;c\\,d\\ne\\nf');
});

test('fold keeps every physical line at 75 octets or less, never splitting an emoji', () => {
  const line = `SUMMARY:${'🐉'.repeat(40)}${'x'.repeat(5)}${'é'.repeat(50)}`;
  const folded = fold(line);
  for (const physical of folded.split('\r\n')) {
    assert.ok(encoder.encode(physical).length <= 75, physical);
    assert.doesNotMatch(physical, /�/);
  }
  assert.equal(folded.replace(/\r\n /g, ''), line);
  // An emoji placed exactly at the fold point moves to the next line whole.
  const edge = `X:${'a'.repeat(71)}🐉`; // 73 + 4 octets: the dragon does not fit on line one
  const [first, second] = fold(edge).split('\r\n');
  assert.equal(encoder.encode(first).length, 73);
  assert.equal(second, ' 🐉');
});

test('a plan round-trips through a strict reader, with SEQUENCE, a 15-minute alarm and no room code', () => {
  const plan = {
    id: 'Qm9vQmFyQmF6UXV4eXp6eQ', title: 'Dragon party 🐉, bring snacks; and crayons \\ glue', theme: 'Dragons who bake cookies 🍪,\nwith sprinkles; lots',
    startsAt: Date.UTC(2026, 11, 13, 0, 0), durationMin: 60, sequence: 2, status: 'scheduled', room: 'K7QX2M',
  };
  const text = calendarFile([planEvent(plan)], { now: NOW });
  assert.ok(text.endsWith('\r\n'));
  assert.doesNotMatch(text, /[^\r]\n/);
  for (const line of physicalLines(text)) assert.ok(encoder.encode(line).length <= 75, line);
  const { calendar, events } = parseIcs(text);
  assert.equal(calendar.PRODID, '-//Drawesome//Events//EN');
  assert.equal(calendar.METHOD, 'PUBLISH');
  assert.equal(events.length, 1);
  const [e] = events;
  assert.equal(e.UID, 'plan-Qm9vQmFyQmF6UXV4eXp6eQ@drawesome.art');
  assert.equal(e.SUMMARY, plan.title);
  assert.equal(e.DESCRIPTION, `Theme: ${plan.theme}\nhttps://drawesome.art/plan/${plan.id}`);
  assert.equal(e.DTSTART, '20261213T000000Z');
  assert.equal(e.DTEND, '20261213T010000Z');
  assert.equal(e.SEQUENCE, '2');
  assert.equal(e.STATUS, undefined);
  assert.equal(e.ALARMS.length, 1);
  assert.equal(e.ALARMS[0].TRIGGER, '-PT15M');
  assert.equal(e.ALARMS[0].ACTION, 'DISPLAY');
  assert.doesNotMatch(text, /K7QX2M/);
  assert.doesNotMatch(text, /Room:/i);

  const cancelled = parseIcs(calendarFile([planEvent({ ...plan, status: 'cancelled', sequence: 3 })], { now: NOW })).events[0];
  assert.equal(cancelled.STATUS, 'CANCELLED');
  assert.equal(cancelled.SEQUENCE, '3');
  assert.equal(parseIcs(calendarFile([planEvent({ ...plan, sequence: undefined })], { now: NOW })).events[0].SEQUENCE, '0');
});

test('all-day public events: DTEND is the day after the last day; fan weeks carry the disclaimer', () => {
  const series = mergeSeries(SEED_SERIES, {});
  const hanukkah = occurrencesBetween(series.filter((s) => s.id === 'hanukkah'), '2026-12-01', '2026-12-31')[0];
  const e = occurrenceEvent({ ...hanukkah, href: '/events/hanukkah' });
  const parsed = parseIcs(calendarFile([e], { now: NOW })).events[0];
  assert.equal(parsed['DTSTART;VALUE=DATE'], '20261205');
  assert.equal(parsed['DTEND;VALUE=DATE'], '20261213');
  assert.equal(parsed.TRANSP, 'TRANSPARENT');
  assert.equal(parsed.UID, 'hanukkah-2026-12-05@drawesome.art');
  assert.equal(parsed.SUMMARY, '🕎 Hanukkah');
  assert.equal(parsed.DESCRIPTION, `${hanukkah.prompt}\nhttps://drawesome.art/events/hanukkah`);
  assert.equal(parsed.URL, 'https://drawesome.art/events/hanukkah');
  assert.equal(parsed.ALARMS.length, 0);

  const oz = occurrencesBetween(series.filter((s) => s.id === 'oz-day'), '2027-01-01', '2027-12-31')[0];
  const ozEvent = parseIcs(calendarFile([occurrenceEvent(oz, 'https://example.test/')], { now: NOW })).events[0];
  assert.equal(ozEvent.DESCRIPTION, `${oz.prompt}\n${FAN_DISCLAIMER}\nhttps://example.test/events/oz-day`);
  assert.equal(ozEvent['DTEND;VALUE=DATE'], '20270518');
});

test('the feed: every event parses, every physical line fits, every DTEND is after DTSTART', () => {
  const series = mergeSeries(SEED_SERIES, {}).filter((s) => s.published);
  const occ = occurrencesBetween(series, '2026-11-01', '2027-12-31');
  const text = calendarFile(occ.map((o) => occurrenceEvent(o)), { name: 'Drawesome drawing days', now: NOW, refresh: true });
  const { calendar, events } = parseIcs(text);
  assert.equal(events.length, occ.length);
  assert.equal(calendar['X-WR-CALNAME'], 'Drawesome drawing days');
  assert.equal(calendar['REFRESH-INTERVAL;VALUE=DURATION'], 'P1D');
  assert.equal(Math.max(...physicalLines(text).map((l) => encoder.encode(l).length)) <= 75, true);
  for (const e of events) assert.ok(e['DTEND;VALUE=DATE'] > e['DTSTART;VALUE=DATE'], e.UID);
  // A single-event file has no feed hints.
  assert.doesNotMatch(calendarFile([occurrenceEvent(occ[0])], { now: NOW }), /REFRESH-INTERVAL/);
});
