// A strict RFC 5545 reader for the calendar-file tests (test/ics.test.mjs,
// test/events.integration.mjs). It refuses bare LF line ends and physical lines over
// 75 octets, unfolds, checks BEGIN/END balance and unescapes TEXT values.
// Returns { calendar: { NAME: value }, events: [{ NAME: value, ALARMS: [...] }] }.
const encoder = new TextEncoder();
const unescape = (value) => value.replace(/\\([\\;,nN])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));

export function parseIcs(text) {
  if (typeof text !== 'string' || !text.endsWith('\r\n')) throw new Error('the file must end in CRLF');
  if (/[^\r]\n/.test(text) || /\r(?!\n)/.test(text)) throw new Error('every line must end in CRLF');
  const physical = text.slice(0, -2).split('\r\n');
  for (const line of physical) {
    if (encoder.encode(line).length > 75) throw new Error(`line over 75 octets: ${line}`);
  }
  const logical = text.slice(0, -2).replace(/\r\n[ \t]/g, '').split('\r\n');
  const calendar = {};
  const events = [];
  const stack = [];
  let event = null;
  let alarm = null;
  for (const line of logical) {
    if (!line) throw new Error('empty content line');
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`no name in line: ${line}`);
    const [name, ...params] = line.slice(0, colon).split(';');
    const value = line.slice(colon + 1);
    if (name === 'BEGIN') {
      stack.push(value);
      if (value === 'VEVENT') event = { ALARMS: [] };
      if (value === 'VALARM') alarm = {};
      continue;
    }
    if (name === 'END') {
      if (stack.pop() !== value) throw new Error(`unbalanced END:${value}`);
      if (value === 'VEVENT') { events.push(event); event = null; }
      if (value === 'VALARM') { event.ALARMS.push(alarm); alarm = null; }
      continue;
    }
    const target = alarm || event || calendar;
    const key = params.length ? `${name};${params.join(';')}` : name;
    target[name] = unescape(value);
    if (key !== name) target[key] = unescape(value);
  }
  if (stack.length) throw new Error('unclosed component');
  if (calendar.VERSION !== '2.0' || !calendar.PRODID) throw new Error('missing VERSION or PRODID');
  for (const e of events) for (const k of ['UID', 'DTSTAMP', 'DTSTART', 'SUMMARY']) if (!e[k]) throw new Error(`event missing ${k}`);
  return { calendar, events };
}
