// The events calendar's rules: pure, shared by the server (server/eventCalendar.js)
// and the admin page. Dates here are FLOATING calendar dates ("YYYY-MM-DD"), never
// instants, so no time zone enters this file; all arithmetic is on UTC midnights.
//
// A *series* is one yearly (or one-off) event; an *occurrence* is one dated instance.
// Calendar events are a separate namespace from community invitations
// (./communityEvents.js): a series id may never equal a community id.
//
// Festival dates come from the dated TABLES below, not from ICU at runtime: ICU 77
// puts Lunar New Year 2027 and 2030 a day off. test/event-calendar-rules.test.mjs
// re-derives every table with ICU (where ICU is right) and with Meeus, and fails when
// a table used by a published seed series covers less than the next 18 months.
import { COMMUNITY_EVENTS } from './communityEvents.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export const EVENT_KINDS = ['holiday', 'faith', 'day', 'season', 'fan', 'drawesome'];
export const KIND_LABELS = Object.freeze({
  holiday: 'Holiday',
  faith: 'Faith festival',
  day: 'World day',
  season: 'Season',
  fan: 'Fan week',
  drawesome: 'Drawesome day',
});
// Featured rooms that are plain canvases with ordinary rotating prompts. MAIN (the
// quick-join hall) and every room with rules of its own are left out on purpose.
export const CALENDAR_ROOMS = ['EVENTS', 'DOODLE', 'SPOOKY', 'SPACE', 'OCEAN', 'PETS', 'RAINBOW', 'CASTLE', 'KALEIDO'];
// A series with a `path` links out to an existing page instead of /events/<id>.
export const LINK_PATHS = ['/inktober', '/advent'];
export const RESERVED_IDS = ['feed', 'plan', 'plans', 'new', 'mine', 'calendar', 'admin', 'today'];
export const LIMITS = Object.freeze({
  idMin: 3,
  idMax: 40,
  title: 48,
  emojiUnits: 8,
  blurb: 240,
  prompt: 120,
  more: 3,
  note: 160,
  url: 200,
  sourceLabel: 60,
  days: 31,
  priority: 9,
  datesYears: 12,
  easterOffset: 60,
  customSeries: 60,
});
const DEFAULT_PRIORITY = Object.freeze({ holiday: 2, day: 1, drawesome: 1, fan: 1, faith: 0, season: 0 });
const FAN_FORBIDDEN = /official|presents|presented by|sponsored|partner|™|©|®/i;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const COMMUNITY_IDS = new Set(COMMUNITY_EVENTS.map((event) => event.id));

export const FAN_DISCLAIMER = "An independent fan week. Drawesome isn't connected to or endorsed by the film's or book's makers. Draw your own ideas, and please don't upload posters, screenshots or traced official art.";

// Dated tables (see the spec's 4.2 for the source of truth of each). Lunisolar and
// lunar festivals have no arithmetic rule; the season days are UTC dates (Meeus ch. 27).
// Diwali and Holi come from published Hindu calendars: the owner re-checks them yearly.
export const TABLES = Object.freeze({
  lunarNewYear: { 2026: '2026-02-17', 2027: '2027-02-06', 2028: '2028-01-26', 2029: '2029-02-13', 2030: '2030-02-03', 2031: '2031-01-23' },
  eidAlFitr: { 2026: '2026-03-20', 2027: '2027-03-09', 2028: '2028-02-26', 2029: '2029-02-14', 2030: '2030-02-04', 2031: '2031-01-24' },
  eidAlAdha: { 2026: '2026-05-27', 2027: '2027-05-16', 2028: '2028-05-05', 2029: '2029-04-24', 2030: '2030-04-13', 2031: '2031-04-02' },
  hanukkah: { 2026: '2026-12-05', 2027: '2027-12-25', 2028: '2028-12-13', 2029: '2029-12-02', 2030: '2030-12-21', 2031: '2031-12-10' },
  passover: { 2026: '2026-04-02', 2027: '2027-04-22', 2028: '2028-04-11', 2029: '2029-03-31', 2030: '2030-04-18', 2031: '2031-04-08' },
  diwali: { 2026: '2026-11-08', 2027: '2027-10-29', 2028: '2028-10-17', 2029: '2029-11-05', 2030: '2030-10-26' },
  holi: { 2026: '2026-03-04', 2027: '2027-03-22', 2028: '2028-03-11', 2029: '2029-03-01', 2030: '2030-03-20' },
  marchEquinox: { 2026: '2026-03-20', 2027: '2027-03-20', 2028: '2028-03-20', 2029: '2029-03-20', 2030: '2030-03-20' },
  juneSolstice: { 2026: '2026-06-21', 2027: '2027-06-21', 2028: '2028-06-20', 2029: '2029-06-21', 2030: '2030-06-21' },
  septemberEquinox: { 2026: '2026-09-23', 2027: '2027-09-23', 2028: '2028-09-22', 2029: '2029-09-22', 2030: '2030-09-22' },
  decemberSolstice: { 2026: '2026-12-21', 2027: '2027-12-22', 2028: '2028-12-21', 2029: '2029-12-21', 2030: '2030-12-21' },
});

// ---- Dates ----------------------------------------------------------------
export const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
export const msOf = (iso) => Date.parse(`${iso}T00:00:00Z`);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);
const isIsoDate = (value) => typeof value === 'string' && ISO_RE.test(value) && Number.isFinite(msOf(value)) && isoOf(msOf(value)) === value;
const addDays = (iso, n) => isoOf(msOf(iso) + n * DAY);

// The nth weekday (0 = Sunday) of a month; n = 1..5, or -1 for the last one. Null
// when it does not exist (a fifth Monday in a month with four).
export function nthWeekday(year, month, weekday, n) {
  if (n > 0) {
    const firstDow = new Date(utc(year, month, 1)).getUTCDay();
    const day = 1 + ((weekday - firstDow + 7) % 7) + (n - 1) * 7;
    const last = new Date(utc(year, month + 1, 0)).getUTCDate();
    return day <= last ? isoOf(utc(year, month, day)) : null;
  }
  const lastDay = new Date(utc(year, month + 1, 0)).getUTCDate();
  const lastDow = new Date(utc(year, month, lastDay)).getUTCDay();
  return isoOf(utc(year, month, lastDay - ((lastDow - weekday + 7) % 7)));
}

// Anonymous Gregorian computus (Meeus/Jones/Butcher): Western Easter Sunday.
export function westernEaster(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return isoOf(utc(year, month, day));
}

// Julian computus (Meeus) moved to the Gregorian calendar (+13 days, valid 1900..2099).
export function orthodoxEaster(year) {
  const a = year % 4, b = year % 7, c = year % 19;
  const d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1;
  return isoOf(utc(year, month, day) + 13 * DAY);
}

// One rule -> the start date of its occurrence in `year`, or null.
export function startFor(rule, year) {
  if (!rule || typeof rule !== 'object') return null;
  switch (rule.type) {
    case 'fixed': return isoOf(utc(year, rule.month, rule.day));
    case 'nth': return nthWeekday(year, rule.month, rule.weekday, rule.n);
    case 'easter': return addDays(rule.orthodox ? orthodoxEaster(year) : westernEaster(year), rule.offset || 0);
    case 'dates': return (rule.dates && Object.hasOwn(rule.dates, String(year)) && rule.dates[String(year)]) || null;
    case 'once': return typeof rule.start === 'string' && Number(rule.start.slice(0, 4)) === year ? rule.start : null;
    default: return null;
  }
}

// Every occurrence of every series whose [start, end] touches [fromIso, toIso]
// (inclusive), sorted by start then id. Looks one year back so a span that crosses
// New Year (Kwanzaa, Hanukkah 2027) is found from either side.
export function occurrencesBetween(seriesList, fromIso, toIso) {
  const out = [];
  const y0 = Number(fromIso.slice(0, 4)) - 1, y1 = Number(toIso.slice(0, 4));
  for (const s of seriesList) {
    for (let y = y0; y <= y1; y += 1) {
      const start = startFor(s.rule, y);
      if (!start) continue;
      const days = s.days || 1;
      const end = addDays(start, days - 1);
      if (end < fromIso || start > toIso) continue;
      out.push({
        key: `${s.id}:${start}`,
        id: s.id, title: s.title, emoji: s.emoji, kind: s.kind, region: s.region,
        start, end, days,
        prompt: s.prompt, note: s.note ?? null,
        room: s.room ?? null, path: s.path ?? null,
        priority: s.priority ?? DEFAULT_PRIORITY[s.kind] ?? 0,
        published: s.published !== false,
      });
    }
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// The three windows of an occurrence, in UTC milliseconds, each [from, until):
//   utc       its dates in UTC (first choice for a room)
//   anywhere  "it is one of these dates somewhere on Earth": from start 00:00 at UTC+14
//             to end 24:00 at UTC-12 (second choice for a room)
//   sharing   anywhere widened by 7 days each side (a Wall post may name the event)
export function windowsOf(occurrence) {
  const from = msOf(occurrence.start);
  const until = msOf(occurrence.end) + DAY;
  const anywhere = { from: from - 14 * HOUR, until: until + 12 * HOUR };
  return {
    utc: { from, until },
    anywhere,
    sharing: { from: anywhere.from - 7 * DAY, until: anywhere.until + 7 * DAY },
  };
}

const holds = (w, ms) => ms >= w.from && ms < w.until;

// Which occurrence holds room `code` at `nowMs`: published occurrences for that room
// whose UTC window holds now, else those whose anywhere window does; then the higher
// priority, then the shorter event, then the later start. Null when none.
export function pickForRoom(occurrences, code, nowMs) {
  const mine = occurrences.filter((o) => o.room === code && o.published !== false);
  let live = mine.filter((o) => holds(windowsOf(o).utc, nowMs));
  if (!live.length) live = mine.filter((o) => holds(windowsOf(o).anywhere, nowMs));
  if (!live.length) return null;
  live.sort(byPrecedence);
  return live[0];
}

// The order events that overlap are shown in: priority descending, then the shorter
// event, then the later start (the order pickForRoom uses). Public occurrences carry no
// priority (it is admin-only) and no days, so those fall back to the kind's default
// priority and the length of [start, end]; the /events page uses this so "Happening now"
// leads with the event Event Jam is showing.
function precedenceOf(o) {
  const priority = Number.isInteger(o.priority) ? o.priority : DEFAULT_PRIORITY[o.kind] ?? 0;
  const days = o.days || (ISO_RE.test(o.start || '') && ISO_RE.test(o.end || '')
    ? Math.round((msOf(o.end) - msOf(o.start)) / DAY) + 1 : 1);
  return { priority, days };
}
export function byPrecedence(a, b) {
  const pa = precedenceOf(a), pb = precedenceOf(b);
  return (pb.priority - pa.priority) || (pa.days - pb.days) || (a.start < b.start ? 1 : a.start > b.start ? -1 : 0);
}

// ---- Validation -------------------------------------------------------------
// Owner-written plain text, cleaned like artist-studio text: control and bidi
// characters removed, whitespace collapsed.
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\s+/g, ' ') // line breaks and tabs become spaces first, so words never join
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function graphemeCount(text) {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    return [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)].length;
  }
  return [...text].length;
}

function httpsUrl(value) {
  if (typeof value !== 'string' || value.length > LIMITS.url || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

const SERIES_KEYS = ['id', 'title', 'emoji', 'kind', 'region', 'rule', 'days', 'blurb', 'prompt', 'more', 'note', 'room', 'path', 'sourceUrl', 'sourceLabel', 'priority', 'published', 'verifyBy', 'verifySource'];
const RULE_KEYS = {
  fixed: ['type', 'month', 'day'],
  nth: ['type', 'month', 'weekday', 'n'],
  easter: ['type', 'offset', 'orthodox'],
  dates: ['type', 'dates'],
  once: ['type', 'start'],
};
const REQUIRED_RULE_KEYS = {
  fixed: ['month', 'day'],
  nth: ['month', 'weekday', 'n'],
  easter: [],
  dates: ['dates'],
  once: ['start'],
};
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Days in a month of a common year: February 29 is refused (it does not exist every year).
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function validateRule(rule) {
  if (!plainObject(rule) || !Object.hasOwn(RULE_KEYS, rule.type)) return { ok: false, error: 'bad_rule' };
  if (Object.keys(rule).some((key) => !RULE_KEYS[rule.type].includes(key))) return { ok: false, error: 'bad_rule' };
  if (REQUIRED_RULE_KEYS[rule.type].some((key) => !Object.hasOwn(rule, key))) return { ok: false, error: 'bad_rule' };
  switch (rule.type) {
    case 'fixed':
      if (!isInt(rule.month, 1, 12) || !isInt(rule.day, 1, MONTH_DAYS[rule.month - 1])) return { ok: false, error: 'bad_rule' };
      return { ok: true, rule: { type: 'fixed', month: rule.month, day: rule.day } };
    case 'nth':
      if (!isInt(rule.month, 1, 12) || !isInt(rule.weekday, 0, 6) || !(isInt(rule.n, 1, 4) || rule.n === -1)) return { ok: false, error: 'bad_rule' };
      return { ok: true, rule: { type: 'nth', month: rule.month, weekday: rule.weekday, n: rule.n } };
    case 'easter': {
      const offset = rule.offset ?? 0;
      if (!isInt(offset, -LIMITS.easterOffset, LIMITS.easterOffset)) return { ok: false, error: 'bad_rule' };
      if (rule.orthodox !== undefined && typeof rule.orthodox !== 'boolean') return { ok: false, error: 'bad_rule' };
      return { ok: true, rule: rule.orthodox ? { type: 'easter', offset, orthodox: true } : { type: 'easter', offset } };
    }
    case 'dates': {
      if (!plainObject(rule.dates)) return { ok: false, error: 'bad_rule' };
      const years = Object.keys(rule.dates).sort();
      if (!years.length || years.length > LIMITS.datesYears) return { ok: false, error: 'bad_rule' };
      const dates = {};
      for (const year of years) {
        const value = rule.dates[year];
        if (!/^\d{4}$/.test(year) || !isIsoDate(value) || value.slice(0, 4) !== year) return { ok: false, error: 'bad_rule' };
        dates[year] = value;
      }
      return { ok: true, rule: { type: 'dates', dates } };
    }
    case 'once':
      if (!isIsoDate(rule.start)) return { ok: false, error: 'bad_rule' };
      return { ok: true, rule: { type: 'once', start: rule.start } };
    default:
      return { ok: false, error: 'bad_rule' };
  }
}

// Validate one series. Returns { ok: true, series } (normalized, defaults filled, keys in
// a fixed order) or { ok: false, error, field }. Unknown keys are refused.
//   custom  an owner-added series (not from the seed): may not link out with `path`.
//   scan    optional word-list check (server/moderation/textFilter.js `scan`); the server
//           passes it. Any hit refuses the text. Not imported here, so this file stays
//           free of server code and safe in the browser.
export function validateSeries(raw, { custom = false, scan = null } = {}) {
  const fail = (field, error = `bad_${field}`) => ({ ok: false, error, field });
  if (!plainObject(raw)) return fail('series');
  for (const key of Object.keys(raw)) if (!SERIES_KEYS.includes(key)) return fail(key, 'unknown_field');

  const id = raw.id;
  if (typeof id !== 'string' || id.length < LIMITS.idMin || id.length > LIMITS.idMax || !ID_RE.test(id)) return fail('id');
  if (COMMUNITY_IDS.has(id) || RESERVED_IDS.includes(id)) return fail('id', 'reserved_id');

  const words = (value, field, max, { required = true } = {}) => {
    if (value === null || value === undefined || value === '') {
      return required ? { error: fail(field) } : { text: null };
    }
    if (typeof value !== 'string') return { error: fail(field) };
    const text = cleanText(value);
    if (!text) return required ? { error: fail(field) } : { text: null };
    if (text.length > max) return { error: fail(field, 'too_long') };
    if (scan && scan(text)?.hit) return { error: fail(field, 'language') };
    return { text };
  };

  const title = words(raw.title, 'title', LIMITS.title);
  if (title.error) return title.error;

  if (typeof raw.emoji !== 'string') return fail('emoji');
  const emoji = raw.emoji.trim();
  // eslint-disable-next-line no-control-regex
  if (!emoji || emoji.length > LIMITS.emojiUnits || /[\s\u0000-\u001F\u007F-\u009F]/.test(emoji) || /^[\x20-\x7E]+$/.test(emoji) || graphemeCount(emoji) !== 1) return fail('emoji');

  if (!EVENT_KINDS.includes(raw.kind)) return fail('kind');
  const kind = raw.kind;

  const region = raw.region ?? 'world';
  if (region !== 'world' && !(typeof region === 'string' && /^[A-Z]{2}$/.test(region))) return fail('region');

  const rule = validateRule(raw.rule);
  if (!rule.ok) return fail('rule');

  const days = raw.days ?? 1;
  if (!isInt(days, 1, LIMITS.days)) return fail('days');

  const blurb = words(raw.blurb, 'blurb', LIMITS.blurb);
  if (blurb.error) return blurb.error;
  const prompt = words(raw.prompt, 'prompt', LIMITS.prompt);
  if (prompt.error) return prompt.error;

  const rawMore = raw.more ?? [];
  if (!Array.isArray(rawMore) || rawMore.length > LIMITS.more) return fail('more');
  const more = [];
  for (const item of rawMore) {
    const idea = words(item, 'more', LIMITS.prompt);
    if (idea.error) return idea.error;
    more.push(idea.text);
  }

  const note = words(raw.note, 'note', LIMITS.note, { required: false });
  if (note.error) return note.error;

  const room = raw.room ?? null;
  if (room !== null && !CALENDAR_ROOMS.includes(room)) return fail('room');

  const path = raw.path ?? null;
  if (path !== null && (!LINK_PATHS.includes(path) || custom)) return fail('path');

  const sourceUrl = raw.sourceUrl ?? null;
  if (sourceUrl !== null && !httpsUrl(sourceUrl)) return fail('sourceUrl');
  const sourceLabel = words(raw.sourceLabel, 'sourceLabel', LIMITS.sourceLabel, { required: sourceUrl !== null });
  if (sourceLabel.error) return sourceLabel.error;
  if (sourceUrl === null && sourceLabel.text !== null) return fail('sourceLabel');

  const priority = raw.priority ?? DEFAULT_PRIORITY[kind];
  if (!isInt(priority, 0, LIMITS.priority)) return fail('priority');

  const published = raw.published ?? true;
  if (typeof published !== 'boolean') return fail('published');

  const verifyBy = raw.verifyBy ?? null;
  if (verifyBy !== null && !isIsoDate(verifyBy)) return fail('verifyBy');
  const verifySource = raw.verifySource ?? null;
  if (verifySource !== null && !httpsUrl(verifySource)) return fail('verifySource');

  if (kind === 'fan') {
    if (FAN_FORBIDDEN.test(title.text)) return fail('title', 'fan_title');
    // A fan week goes public only once its source is recorded: the owner's date check
    // (verifySource, film weeks) or the free original text (sourceUrl, book days).
    if (published && !verifySource && !sourceUrl) return fail('published', 'fan_unverified');
  }

  return {
    ok: true,
    series: {
      id, title: title.text, emoji, kind, region, rule: rule.rule, days,
      blurb: blurb.text, prompt: prompt.text, more, note: note.text,
      room, path, sourceUrl, sourceLabel: sourceLabel.text,
      priority, published, verifyBy, verifySource,
    },
  };
}

// The seed, with the owner's store laid over it. `store` is the validated calendar store
// ({ overrides, custom }). An override cannot change `id` or `kind`, and changes `rule`
// only for 'dates' and 'once' seeds; an override that no longer validates is ignored
// (the seed series is served). Custom series with a seed id, a duplicate id or invalid
// content are dropped. Returns validated series, seed first, then custom.
export function mergeSeries(seed, store = {}, { scan = null } = {}) {
  const overrides = plainObject(store.overrides) ? store.overrides : {};
  const out = [];
  const seen = new Set();
  for (const base of seed) {
    const checked = validateSeries(base, { scan });
    if (!checked.ok) continue;
    let series = checked.series;
    const override = overrides[base.id];
    if (plainObject(override)) {
      const patch = { ...override };
      delete patch.id;
      delete patch.kind;
      if (!['dates', 'once'].includes(series.rule.type)) delete patch.rule;
      const merged = validateSeries({ ...series, ...patch, id: series.id, kind: series.kind }, { scan });
      if (merged.ok) series = merged.series;
    }
    seen.add(series.id);
    out.push(series);
  }
  for (const raw of Array.isArray(store.custom) ? store.custom : []) {
    const checked = validateSeries(raw, { custom: true, scan });
    if (!checked.ok || seen.has(checked.series.id)) continue;
    seen.add(checked.series.id);
    out.push(checked.series);
  }
  return out;
}

// The year a 'dates' rule runs out (its last entry), or null for computed rules.
export function tableEndsIn(rule) {
  if (!rule || rule.type !== 'dates' || !plainObject(rule.dates)) return null;
  const years = Object.keys(rule.dates).sort();
  return years.length ? years[years.length - 1] : null;
}

const REGION_NAMES = { US: 'the US', GB: 'the UK', AE: 'the UAE', NL: 'the Netherlands', PH: 'the Philippines' };
export function regionLabel(region) {
  if (!region || region === 'world') return 'Around the world';
  if (Object.hasOwn(REGION_NAMES, region)) return `In ${REGION_NAMES[region]}`;
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(region);
    if (name && name !== region) return `In ${name}`;
  } catch {
    // No DisplayNames: fall through to the code.
  }
  return `In ${region}`;
}
