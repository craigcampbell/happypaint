// The events calendar on the server: the seed (src/data/eventCalendarSeed.js) with the
// owner's edits from DATA_DIR/.event-calendar.json laid over it, the public calendar
// API (/api/calendar...), the admin schedule API (/api/admin/event-calendar...), and
// the lookups the rooms, the Wall and the crawlable pages use.
//
// Only Drawesome lists events here: every public row comes from the seed or the admin.
// Drafts, hidden faith festivals (settings.faith = false) and the admin-only fields
// (published, verifyBy, verifySource, priority) never leave through a public method.
import express from 'express';
import { readFileSync, existsSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { scan } from './moderation/textFilter.js';
import {
  CALENDAR_ROOMS, LIMITS, FAN_DISCLAIMER, KIND_LABELS,
  isoOf, msOf, occurrencesBetween, windowsOf, pickForRoom, validateSeries, mergeSeries, tableEndsIn, regionLabel,
} from '../src/data/eventCalendar.js';
import { SEED_SERIES } from '../src/data/eventCalendarSeed.js';
import { calendarFile, occurrenceEvent } from '../src/utils/ics.js';

const DAY = 86_400_000;
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const EARLIEST = '2026-01-01';
const MAX_SPAN_DAYS = 400;
const NEXT_UP_DAYS = 21;
const JSON_CACHE = 'public, max-age=300';
const ICS_CACHE = 'public, max-age=3600';
const STORE_KEYS = ['version', 'revision', 'settings', 'overrides', 'custom', 'updatedAt'];
const SEED_IDS = new Set(SEED_SERIES.map((s) => s.id));
const SEED_NORMAL = new Map(SEED_SERIES.map((s) => [s.id, validateSeries(s).series]).filter(([, s]) => s));
const ADMIN_ONLY = ['published', 'verifyBy', 'verifySource', 'priority'];

const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const exactKeys = (v, keys) => plainObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isIsoDate = (v) => typeof v === 'string' && ISO_RE.test(v) && Number.isFinite(msOf(v)) && isoOf(msOf(v)) === v;
const addDays = (iso, n) => isoOf(msOf(iso) + n * DAY);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function monthStart(iso) { return `${iso.slice(0, 7)}-01`; }
// The last day of the 13-month span that starts at `fromIso` (from + 13 months - 1 day).
function thirteenMonthsFrom(fromIso) {
  const [y, m, d] = fromIso.split('-').map(Number);
  return isoOf(Date.UTC(y, m - 1 + 13, d) - DAY);
}
const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const monthDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' });
// "Sunday, February 14, 2027", or "December 14 to 20, 2026", or "December 26, 2026 to January 1, 2027".
export function dateLine(start, end) {
  if (!end || end === start) return longDate.format(new Date(msOf(start)));
  const [sy, sm] = start.split('-');
  const [ey, em] = end.split('-');
  if (sy === ey && sm === em) return `${monthDay.format(new Date(msOf(start)))} to ${Number(end.slice(8))}, ${ey}`;
  if (sy === ey) return `${monthDay.format(new Date(msOf(start)))} to ${monthDay.format(new Date(msOf(end)))}, ${ey}`;
  return `${monthDay.format(new Date(msOf(start)))}, ${sy} to ${monthDay.format(new Date(msOf(end)))}, ${ey}`;
}

// Is the room code EVENTS free for the featured Event Jam room? True when no room file
// exists, or the file is the seeded featured room (kid_safe, no owner). A private room
// someone made at /join/EVENTS before the deploy is never taken over.
export function eventsRoomCodeFree(roomDir) {
  const file = join(roomDir, 'EVENTS.json');
  if (!existsSync(file)) return true;
  try {
    const meta = JSON.parse(readFileSync(file, 'utf8'));
    return plainObject(meta) && meta.audience === 'kid_safe' && !meta.ownerProfileId;
  } catch {
    return false;
  }
}

// Test only (server.js uses it under NODE_ENV=test with EVENTS_CLOCK_FILE): "now" is the
// ISO time written in `path`, re-read on every call; the real clock when it is unreadable.
export function clockFromFile(path) {
  return () => {
    try {
      const ms = Date.parse(readFileSync(path, 'utf8').trim());
      if (Number.isFinite(ms)) return ms;
    } catch {
      // Fall through to the real clock.
    }
    return Date.now();
  };
}

function emptyStore() {
  return { version: 1, revision: 0, settings: { faith: true }, overrides: {}, custom: [], updatedAt: null };
}
function validStore(stored) {
  if (!exactKeys(stored, STORE_KEYS) || stored.version !== 1) return false;
  if (!Number.isSafeInteger(stored.revision) || stored.revision < 0) return false;
  if (!exactKeys(stored.settings, ['faith']) || typeof stored.settings.faith !== 'boolean') return false;
  if (!plainObject(stored.overrides) || !Object.entries(stored.overrides).every(([id, o]) => ID_RE.test(id) && plainObject(o))) return false;
  if (!Array.isArray(stored.custom) || stored.custom.length > LIMITS.customSeries) return false;
  if (!stored.custom.every((series) => validateSeries(series, { custom: true }).ok)) return false;
  return stored.updatedAt === null || (typeof stored.updatedAt === 'string' && Number.isFinite(Date.parse(stored.updatedAt)));
}

export function createEventCalendar({
  dataDir,
  now = Date.now,
  roomTitle = () => null,
  roomAvailable = () => true,
  siteOrigin = () => 'https://drawesome.art',
} = {}) {
  const file = join(dataDir, '.event-calendar.json');
  let doc = emptyStore();
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    if (!validStore(stored)) throw new Error('invalid');
    doc = stored;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[events] Invalid calendar store; using the seed');
  }

  let merged = [];
  let byId = new Map();
  const cache = new Map();
  let cacheTag = '';
  function rebuild() {
    merged = mergeSeries(SEED_SERIES, doc, { scan });
    byId = new Map(merged.map((s) => [s.id, s]));
    cache.clear();
  }
  rebuild();

  const visible = (s) => !!s && s.published && (doc.settings.faith || s.kind !== 'faith');
  const pageSeries = (id) => {
    const s = typeof id === 'string' ? byId.get(id) : null;
    return visible(s) && !s.path ? s : null;
  };
  // Memoized per (UTC date, store revision, faith setting): a request is a map lookup.
  function memo(key, compute) {
    const tag = `${isoOf(now())}|${doc.revision}|${doc.settings.faith}`;
    if (tag !== cacheTag) { cache.clear(); cacheTag = tag; }
    if (!cache.has(key)) {
      if (cache.size > 200) cache.clear();
      cache.set(key, compute());
    }
    return cache.get(key);
  }
  const visibleSeries = () => memo('visible', () => merged.filter(visible));
  function resolveRoom(code) {
    return code && roomAvailable(code) ? { code, title: roomTitle(code) || code } : null;
  }
  function toPublic(o) {
    return {
      key: o.key, id: o.id, title: o.title, emoji: o.emoji, kind: o.kind, region: o.region,
      start: o.start, end: o.end, prompt: o.prompt, note: o.note,
      href: o.path || `/events/${o.id}`,
      room: resolveRoom(o.room),
    };
  }

  function publicOccurrences(fromIso, toIso) {
    return memo(`range|${fromIso}|${toIso}`, () => occurrencesBetween(visibleSeries(), fromIso, toIso).map(toPublic));
  }

  // Occurrences near `ms` (two days either side) whose room is available: the inputs of
  // the room choice. occurrencesBetween also returns long events that began earlier.
  function nearby(ms) {
    const today = isoOf(ms);
    return memo(`near|${today}`, () => occurrencesBetween(visibleSeries(), addDays(today, -2), addDays(today, 2))
      .filter((o) => o.room && roomAvailable(o.room)));
  }
  function roomOccurrence(code, ms = now()) {
    if (!CALENDAR_ROOMS.includes(code)) return null;
    return pickForRoom(nearby(ms), code, ms);
  }
  function roomPrompt(code, ms = now()) {
    if (!CALENDAR_ROOMS.includes(code) || !roomAvailable(code)) return null;
    const holding = roomOccurrence(code, ms);
    if (holding) return `${holding.emoji} ${holding.title}: ${holding.prompt}`;
    if (code !== 'EVENTS') return null;
    // Nothing on in Event Jam: point at the next event there within three weeks
    // (memoized per day like the rest, so a lobby request stays a map lookup).
    const today = isoOf(ms);
    return memo(`next|${today}`, () => {
      const next = occurrencesBetween(visibleSeries(), addDays(today, 1), addDays(today, NEXT_UP_DAYS))
        .find((o) => o.room === 'EVENTS' && o.start > today);
      return next ? `📅 Next up: ${next.title}, ${shortDate.format(new Date(msOf(next.start)))}. Warm up: ${next.prompt}` : null;
    });
  }
  function roomEvent(code, ms = now()) {
    const o = roomOccurrence(code, ms);
    return o ? { id: o.id, title: o.title, emoji: o.emoji, href: o.path || `/events/${o.id}` } : null;
  }

  // Every occurrence of one series from about a year back to two years ahead, in order.
  function seriesOccurrences(series, ms) {
    const today = isoOf(ms);
    return occurrencesBetween([series], addDays(today, -400), addDays(today, 800));
  }
  function timeline(series, ms) {
    const list = seriesOccurrences(series, ms);
    let current = null, next = null, previous = null, sharingNow = null, sharingNext = null;
    for (const o of list) {
      const w = windowsOf(o);
      if (ms >= w.anywhere.from && ms < w.anywhere.until && !current) current = o;
      if (w.anywhere.from > ms && !next) next = o;
      if (w.anywhere.until <= ms) previous = o;
      if (ms >= w.sharing.from && ms < w.sharing.until && (!sharingNow || o === current)) sharingNow = o;
      if (w.sharing.from > ms && !sharingNext) sharingNext = o;
    }
    return { current, next, previous, sharingNow, sharingNext };
  }
  function publicSeriesView(series) {
    const view = { ...series, room: resolveRoom(series.room) };
    for (const key of ADMIN_ONLY) delete view[key];
    return view;
  }
  function publicSeries(id, ms = now()) {
    const series = pageSeries(id);
    if (!series) return null;
    const t = timeline(series, ms);
    const sharing = t.sharingNow
      ? { open: true, opens: null, until: new Date(windowsOf(t.sharingNow).sharing.until).toISOString() }
      : { open: false, opens: t.sharingNext ? new Date(windowsOf(t.sharingNext).sharing.from).toISOString() : null, until: null };
    return {
      series: publicSeriesView(series),
      current: t.current ? toPublic(t.current) : null,
      next: t.next ? toPublic(t.next) : null,
      previous: t.previous ? toPublic(t.previous) : null,
      sharing,
      disclaimer: series.kind === 'fan' ? FAN_DISCLAIMER : null,
    };
  }
  // The occurrence a Wall post may name now (its sharing window holds `ms`), or null.
  function sharingOccurrence(id, ms = now()) {
    const series = pageSeries(id);
    if (!series) return null;
    const { sharingNow } = timeline(series, ms);
    return sharingNow ? toPublic(sharingNow) : null;
  }
  // The label a Wall card shows, looked up at read time: null once the series is
  // deleted, unpublished or hidden, so no card links to a page that 404s.
  function postLabel(id) {
    const s = typeof id === 'string' ? byId.get(id) : null;
    return visible(s) ? { id: s.id, title: s.title, href: s.path || `/events/${s.id}` } : null;
  }

  // ---- Crawlable pages ------------------------------------------------------
  function seoFor(path) {
    const m = /^\/events\/([a-z0-9-]{3,40})\/?$/.exec(String(path || ''));
    const series = m ? pageSeries(m[1]) : null;
    if (!series) return null;
    return { title: `${series.title}: Drawing Ideas and Community Art | Drawesome`, description: series.blurb, path: `/events/${series.id}` };
  }
  const isPublicPath = (path) => !!seoFor(path);
  function sitemapPaths() {
    return visibleSeries().filter((s) => !s.path).map((s) => `/events/${s.id}`);
  }
  function upcomingForLanding(n = 12) {
    const today = isoOf(now());
    return publicOccurrences(today, addDays(today, 365)).slice(0, Math.max(0, n)).map((o) => ({
      id: o.id, title: o.title, emoji: o.emoji, href: o.href, start: o.start, end: o.end, date: dateLine(o.start, o.end),
    }));
  }
  function renderLanding(path, posts = []) {
    const seo = seoFor(path);
    if (!seo) return '';
    const id = seo.path.slice('/events/'.length);
    const view = publicSeries(id);
    const series = byId.get(id);
    const occ = view.current || view.next || view.previous;
    const art = (Array.isArray(posts) ? posts : [])
      .filter((p) => p && !p.hidden && !p.unpublished && p.calendarEvent === id && /^wp_[a-zA-Z0-9_-]+$/.test(p.id))
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
      .slice(0, 12);
    const links = '<nav aria-label="Discover Drawesome"><a href="/">Drawesome</a> · <a href="/gallery">Artwork</a> · <a href="/studios">Artist studios</a> · <a href="/events">Drawing events</a> · <a href="/rooms">Drawing rooms</a> · <a href="/friends">Friends</a> · <a href="/jam-pass">Jam Pass</a></nav>';
    const room = occ?.room ? ` · <a href="/join/${escapeHtml(occ.room.code)}">Join the ${escapeHtml(occ.room.title)} room</a>` : '';
    const source = series.sourceUrl ? `<p><a href="${escapeHtml(series.sourceUrl)}" rel="noopener noreferrer">${escapeHtml(series.sourceLabel)}</a></p>` : '';
    // Only the titles (which pass the stricter event text check) go into this crawlable
    // HTML; artist names get only the Wall's word list, so they stay out of it.
    const gallery = art.length ? `<section><h2>Drawings shared for ${escapeHtml(series.title)}</h2>${art.map((post) => `<figure><a href="/wall/${escapeHtml(post.id)}"><img src="/api/wall/${escapeHtml(post.id)}/frame/0" alt="${escapeHtml(post.title)}" width="400" height="250" loading="lazy"><figcaption>${escapeHtml(post.title)}</figcaption></a></figure>`).join('')}</section>` : '';
    return `<main class="route-status" data-discovery-landing>${links}<p>${escapeHtml(KIND_LABELS[series.kind])} · ${escapeHtml(regionLabel(series.region))}</p><h1>${escapeHtml(series.title)}</h1>${occ ? `<p>${escapeHtml(dateLine(occ.start, occ.end))}</p>` : ''}<p>${escapeHtml(series.blurb)}</p><blockquote>${escapeHtml(series.prompt)}</blockquote>${series.note ? `<p>${escapeHtml(series.note)}</p>` : ''}${view.disclaimer ? `<p>${escapeHtml(view.disclaimer)}</p>` : ''}<p><a href="/draw?event=${escapeHtml(id)}">Draw my own</a>${room}</p>${source}${gallery}<p><a href="/events">The events calendar</a> · <a href="/wall">The Fridge Wall</a> · <a href="/parents">Parents and teachers</a> · <a href="/safety">Safety</a> · <a href="/privacy">Privacy</a></p><noscript>Turn on JavaScript to use the drawing canvas and interactive galleries.</noscript></main>`;
  }

  // ---- The owner's store ------------------------------------------------------
  // Synchronous bounded writes serialize revision checks. Replace on disk before
  // touching memory, so a failed write never acknowledges a phantom edit.
  function persist(next) {
    const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
    let fd;
    try {
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temp, file);
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temp); } catch { /* renamed, or never created */ }
    }
    doc = next;
    rebuild();
  }
  function overriddenFields(id) {
    const o = doc.overrides[id];
    return SEED_IDS.has(id) && plainObject(o) ? Object.keys(o).filter((k) => k !== 'id' && k !== 'kind') : [];
  }
  function adminDocument() {
    const from = monthStart(isoOf(now()));
    const to = thirteenMonthsFrom(from);
    return {
      revision: doc.revision,
      settings: { ...doc.settings },
      series: merged.map((s) => ({ ...s, source: SEED_IDS.has(s.id) ? 'seed' : 'custom', overridden: overriddenFields(s.id), tableEndsIn: tableEndsIn(s.rule) })),
      occurrences: occurrencesBetween(merged, from, to).map((o) => ({ ...toPublic(o), published: o.published })),
      updatedAt: doc.updatedAt,
    };
  }

  function registerRoutes(app, { adminGuard, rateOk, clientIp, planning = () => false }) {
    const limited = (req, res, next) => {
      if (!rateOk(`calendar:${clientIp(req)}`, 120, 60_000)) return res.status(429).set('Cache-Control', 'no-store').json({ error: 'slow_down' });
      next();
    };
    const notFound = (res) => res.status(404).set('Cache-Control', 'no-store').json({ error: 'not_found' });
    const origin = () => String(siteOrigin() || 'https://drawesome.art').replace(/\/+$/, '');

    app.get('/api/calendar', limited, (req, res) => {
      const today = isoOf(now());
      const rawFrom = req.query.from;
      const rawTo = req.query.to;
      const from = rawFrom === undefined ? monthStart(today) : rawFrom;
      if (!isIsoDate(from) || from < EARLIEST) return res.status(400).set('Cache-Control', 'no-store').json({ error: 'bad_range' });
      const to = rawTo === undefined ? thirteenMonthsFrom(from) : rawTo;
      if (!isIsoDate(to) || to < from || (msOf(to) - msOf(from)) / DAY + 1 > MAX_SPAN_DAYS) {
        return res.status(400).set('Cache-Control', 'no-store').json({ error: 'bad_range' });
      }
      res.set('Cache-Control', JSON_CACHE);
      res.json({ from, to, today, occurrences: publicOccurrences(from, to), planning: !!planning() });
    });

    // Registered before /:id so "feed.ics" is never read as a series id.
    app.get('/api/calendar/feed.ics', limited, (_req, res) => {
      const today = isoOf(now());
      const events = publicOccurrences(addDays(today, -31), addDays(today, 365)).map((o) => occurrenceEvent(o, origin()));
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Cache-Control', ICS_CACHE);
      res.send(calendarFile(events, { name: 'Drawesome drawing days', now: now(), refresh: true }));
    });

    app.get('/api/calendar/:id', limited, (req, res) => {
      const view = ID_RE.test(req.params.id) ? publicSeries(req.params.id) : null;
      if (!view) return notFound(res);
      res.set('Cache-Control', JSON_CACHE);
      res.json(view);
    });

    app.get('/api/calendar/:id/event.ics', limited, (req, res) => {
      const view = ID_RE.test(req.params.id) ? publicSeries(req.params.id) : null;
      const occ = view && (view.current || view.next);
      if (!occ) return notFound(res);
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Cache-Control', ICS_CACHE);
      res.set('Content-Disposition', `attachment; filename="drawesome-${view.series.id}.ics"`);
      res.send(calendarFile([occurrenceEvent(occ, origin())], { name: `Drawesome: ${view.series.title}`, now: now() }));
    });

    // ---- Admin (behind the admin login and 2FA) ----
    app.use('/api/admin/event-calendar', (req, res, next) => { if (adminGuard(req, res)) next(); });
    app.use('/api/admin/event-calendar', (req, res, next) => {
      if (['PUT', 'POST', 'DELETE'].includes(req.method) && !req.is('application/json')) return res.status(400).json({ error: 'json_required' });
      next();
    }, express.json({ limit: '8kb' }));
    app.get('/api/admin/event-calendar', (_req, res) => res.json(adminDocument()));

    // Validate the request, then the revision, then write; memory changes only after
    // the rename. `build` returns { next: { settings, overrides, custom } } or { status, body }.
    function write(bodyKeys, build) {
      return (req, res) => {
        if (!exactKeys(req.body, bodyKeys) || !Number.isSafeInteger(req.body.revision) || req.body.revision < 0) {
          return res.status(400).json({ error: 'invalid_request' });
        }
        const outcome = build(req);
        if (!outcome.next) return res.status(outcome.status).json(outcome.body);
        if (req.body.revision !== doc.revision) return res.status(409).json({ error: 'revision_conflict', revision: doc.revision });
        if (doc.revision === Number.MAX_SAFE_INTEGER) return res.status(503).json({ error: 'revision_exhausted' });
        const { settings, overrides, custom } = outcome.next;
        try {
          persist({ version: 1, revision: doc.revision + 1, settings, overrides, custom, updatedAt: new Date(now()).toISOString() });
        } catch {
          console.error('[events] Calendar write failed; edit not applied');
          return res.status(503).json({ error: 'persistence_failed' });
        }
        return res.json(adminDocument());
      };
    }
    const base = () => ({ settings: { ...doc.settings }, overrides: { ...doc.overrides }, custom: [...doc.custom] });

    app.put('/api/admin/event-calendar/series/:id', write(['revision', 'series'], (req) => {
      const id = req.params.id;
      const raw = req.body.series;
      if (!plainObject(raw)) return { status: 400, body: { error: 'invalid_request' } };
      if (!ID_RE.test(id)) return { status: 400, body: { error: 'bad_id', field: 'id' } };
      if (raw.id !== undefined && raw.id !== id) return { status: 400, body: { error: 'id_mismatch', field: 'id' } };
      const next = base();
      if (SEED_IDS.has(id)) {
        const seed = SEED_NORMAL.get(id);
        if (raw.kind !== undefined && raw.kind !== seed.kind) return { status: 400, body: { error: 'kind_locked', field: 'kind' } };
        const candidate = { ...(byId.get(id) || seed), ...raw, id, kind: seed.kind };
        if (!['dates', 'once'].includes(seed.rule.type) && !sameJson(candidate.rule, seed.rule)) {
          return { status: 400, body: { error: 'rule_locked', field: 'rule' } };
        }
        const checked = validateSeries(candidate, { scan });
        if (!checked.ok) return { status: 400, body: { error: checked.error, field: checked.field } };
        const diff = Object.keys(checked.series).filter((k) => k !== 'id' && k !== 'kind' && !sameJson(checked.series[k], seed[k]));
        if (diff.length) next.overrides[id] = Object.fromEntries(diff.map((k) => [k, checked.series[k]]));
        else delete next.overrides[id];
        return { next };
      }
      const index = next.custom.findIndex((s) => s.id === id);
      const existing = index >= 0 ? validateSeries(next.custom[index], { custom: true }).series : null;
      if (!existing && next.custom.length >= LIMITS.customSeries) return { status: 400, body: { error: 'too_many_series' } };
      const checked = validateSeries({ ...(existing || {}), ...raw, id }, { custom: true, scan });
      if (!checked.ok) return { status: 400, body: { error: checked.error, field: checked.field } };
      if (index >= 0) next.custom[index] = checked.series;
      else next.custom.push(checked.series);
      return { next };
    }));

    app.delete('/api/admin/event-calendar/series/:id', write(['revision'], (req) => {
      const id = req.params.id;
      const next = base();
      if (SEED_IDS.has(id)) {
        delete next.overrides[id];
        return { next };
      }
      const index = next.custom.findIndex((s) => s.id === id);
      if (index < 0) return { status: 404, body: { error: 'not_found' } };
      next.custom.splice(index, 1);
      return { next };
    }));

    app.put('/api/admin/event-calendar/settings', write(['revision', 'settings'], (req) => {
      const settings = req.body.settings;
      if (!exactKeys(settings, ['faith']) || typeof settings.faith !== 'boolean') return { status: 400, body: { error: 'bad_settings', field: 'faith' } };
      return { next: { ...base(), settings: { faith: settings.faith } } };
    }));

    app.use('/api/admin/event-calendar', (error, _req, res, next) => {
      if (error.type === 'entity.too.large') return res.status(413).json({ error: 'body_too_large' });
      if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
      next(error);
    });
  }

  return {
    publicOccurrences, publicSeries, roomOccurrence, roomPrompt, roomEvent, sharingOccurrence, postLabel,
    seoFor, renderLanding, isPublicPath, sitemapPaths, upcomingForLanding, registerRoutes,
    adminDocument, settings: () => ({ ...doc.settings }), revision: () => doc.revision,
  };
}
