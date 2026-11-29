// The Advent Calendar 2026 (docs/specs/advent.md section 5): public and admin
// routes, the release guard, the generation queue and daily tick, the CLI
// inbox import, publish/hide/replace, SEO for /advent/N and the season
// override written onto <html>.
//
// The one rule that matters most: nothing about day N (title, idea, style,
// picture) leaves the server before Dec N 00:00 in UTC+14 (D1). Every public
// read goes through servableDay()/releasedRecord() first.
//
// Generation reuses the AI coloring pipeline unchanged (prompt review, image,
// line-art check, two image reviews) with an art direction per style. It is off
// unless ADVENT_AI_ENABLED=true and OPENROUTER_API_KEY are set; off means a
// released day with no page shows "coming soon". A page publishes on its own
// only when every automated check passed AND a second reviewer ran AND the day
// has no page yet (D5); anything else waits for the admin's Approve.

import { readFileSync } from 'node:fs';

import {
  ADVENT_DAYS, ADVENT_EVENT_ID, ADVENT_SHEET_RE, ADVENT_YEAR, STYLE_LABELS, adventSheetDay, adventSheetId, dayIso,
  isReleased, parseAdventDay, releaseAtMs,
} from '../src/data/advent.js';
import { SEASON } from '../src/data/season.js';
import { adventRequest } from './adventPrompts.js';
import { FILE_KINDS, createAdventStore, renderPlaceholderPage } from './adventStore.js';
import { reserveMicroUsdFor } from './aiColoringModels.js';
import { checkColoringPrompt } from './coloringPromptRules.js';

const HOUR_MS = 3_600_000;
const GENERATION_ENDS_AT = Date.UTC(ADVENT_YEAR, 11, 26); // every day released by then; the rest is the admin's
const MAX_AUTO_ATTEMPTS = 3;
const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
const KEEP_CODES = new Set(['content_blocked', 'brand_blocked', 'unusable_page']);
const CONTENT_TYPES = { 'sheet.png': 'image/png', 'page.png': 'image/png', 'view.webp': 'image/webp', 'thumb.webp': 'image/webp' };
export const ADVENT_PAGE_META = Object.freeze({
  title: 'Advent Coloring Calendar 2026: a free page every day | Drawesome',
  description: 'Open a wrapped door every day from December 1 to 25 for a free Christmas coloring page. Color it online on your own or with friends, print it, or download it. No account needed.',
});

const pad2 = (n) => String(n).padStart(2, '0');
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function createAdvent({
  dataDir,
  now = Date.now,
  content,
  generationEnabled = false,
  apiKey = '',
  model,
  secondReviewModel = '',
  budgetMicroUsd = 15_000_000,
  placeholders = false,
  autoPublish = true,
  tickMs = 15 * 60_000,
  firstTickMs = 60_000,
  generate,
  fetchImpl = fetch,
  scan = () => ({ hit: false }),
  seasonOverride = () => 'auto',
  setSeasonOverride = () => { throw new Error('unavailable'); },
  siteOrigin = () => '',
  log = console,
}) {
  const store = createAdventStore({ dataDir, now, capMicroUsd: budgetMicroUsd, warn: (m) => log.warn(m) });
  const perAttempt = reserveMicroUsdFor(model);
  const queue = []; // days waiting, FIFO, each at most once
  const pendingTrigger = new Map(); // day -> 'tick' | 'admin' | 'remaining'
  let running = null; // the day being generated
  let draining = null;
  let timer = null;
  let stopped = false;
  const warnedMissing = new Set();
  if (!content?.ok) log.error(`[advent] content invalid (${content?.error || 'missing'}); released days show coming soon`);

  const entry = (day) => (content?.ok ? content.days[day - 1] : null);
  const loadGenerate = async () => generate || (await import('./aiColoringProvider.js')).generateColoringPage;
  const loadProvider = () => import('./aiColoringProvider.js');

  // ---- Release guard + public records ----------------------------------------------------
  const released = (day) => isReleased(day, now());
  const ready = (day) => {
    const d = store.day(day);
    return released(day) && !!content?.ok && !!d.published && !d.hidden;
  };
  function words(day) {
    const d = store.day(day);
    const e = entry(day);
    return { title: d.title ?? e?.title ?? null, idea: d.idea ?? e?.idea ?? null };
  }

  // The public record of one day. Unreleased days carry only the date.
  function publicDay(day) {
    const base = { day, date: dayIso(day), releasesAt: iso(releaseAtMs(day)), released: released(day) };
    if (!base.released) return base;
    const e = entry(day);
    if (!e) return { ...base, status: 'coming_soon' };
    const { title, idea } = words(day);
    const out = { ...base, status: 'coming_soon', title, idea, style: e.style, styleLabel: STYLE_LABELS[e.style] };
    if (!ready(day)) return out;
    const d = store.day(day);
    const v = d.rev;
    const prefix = `/api/advent/days/${day}`;
    return {
      ...out,
      status: 'ready',
      rev: v,
      width: d.published.width,
      height: d.published.height,
      sheetId: adventSheetId(day),
      ai: d.source === 'ai',
      images: {
        thumb: `${prefix}/thumb.webp?v=${v}`,
        view: `${prefix}/view.webp?v=${v}`,
        page: `${prefix}/page.png?v=${v}`,
        download: `${prefix}/page.png?v=${v}&download=1`,
      },
    };
  }

  function publicDocument() {
    const days = [];
    for (let day = 1; day <= ADVENT_DAYS; day++) days.push(publicDay(day));
    return {
      year: ADVENT_YEAR,
      eventId: ADVENT_EVENT_ID,
      now: iso(now()),
      allReleased: released(ADVENT_DAYS),
      season: { startsOn: SEASON.startsOn, endsOn: SEASON.endsOn, override: seasonOverride() },
      days,
    };
  }

  // Path of a servable file, or null (bad day, bad name, unreleased, coming soon, hidden).
  function servableFile(day, kind) {
    if (!day || !FILE_KINDS.includes(kind) || !ready(day)) return null;
    return { path: store.publishedFile(day, kind), etag: store.day(day).published.etags[kind] };
  }

  function sheetUsable(sheetId) {
    if (typeof sheetId !== 'string' || !ADVENT_SHEET_RE.test(sheetId)) return false;
    return ready(adventSheetDay(sheetId));
  }

  // ---- Placeholders (tests/staging) -------------------------------------------------------
  let placing = null;
  function ensurePlaceholders() {
    if (!placeholders) return Promise.resolve();
    if (!placing) {
      placing = (async () => {
        for (let day = 1; day <= ADVENT_DAYS; day++) {
          const d = store.day(day);
          if (!released(day) || d.published || d.hidden || d.status === 'generating') continue;
          try {
            const { outlineDataUrl } = await loadProvider();
            const url = await outlineDataUrl(await renderPlaceholderPage(day));
            const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
            const record = store.addCandidate(day, png, { model: '', review: 'passed', via: 'server', source: 'placeholder' });
            await store.publish(day, record.id);
          } catch (error) {
            log.warn(`[advent] could not make a placeholder for day ${day}: ${error?.code || error?.message || error}`);
          }
        }
      })().finally(() => { placing = null; });
    }
    return placing;
  }

  // ---- Publish rule (D5) ------------------------------------------------------------------
  async function publishRule(day, record) {
    const d = store.day(day);
    if (autoPublish && record.review === 'passed' && !record.hold && !d.published && !d.hidden) {
      await store.publish(day, record.id);
      warnedMissing.delete(day);
    }
  }

  // One import (and its publishing) at a time: the tick and an admin read share it, so
  // a new page is never published twice.
  let importing = null;
  function importInbox() {
    if (!importing) {
      importing = (async () => {
        let gained = [];
        try {
          gained = await store.importInbox({ placeholders });
        } catch (error) {
          log.warn(`[advent] inbox import failed: ${error?.code || error?.message || error}`);
          return;
        }
        for (const { day, candidate } of gained) {
          try {
            await publishRule(day, candidate);
          } catch (error) {
            log.warn(`[advent] could not publish day ${day}: ${error?.code || error?.message || error}`);
          }
        }
      })().finally(() => { importing = null; });
    }
    return importing;
  }

  // ---- Generation -------------------------------------------------------------------------
  const budgetCovers = () => store.canReserve(perAttempt);

  async function attempt(day, trigger) {
    if (!generationEnabled) throw Object.assign(new Error('generation_disabled'), { code: 'generation_disabled' });
    // A page may have arrived while this day waited in the queue (a CLI import, an upload):
    // only an admin's explicit "Generate new" makes another one then.
    if (trigger !== 'admin' && !needsPage(day)) return;
    const { input, artDirection, reviewNote } = adventRequest(day, content);
    if (checkColoringPrompt(input.prompt)) {
      store.patchDay(day, { lastError: { code: 'content_blocked', stage: 'local' }, status: store.day(day).published ? 'published' : 'failed', lastAttemptAt: now(), ...(trigger === 'tick' ? { autoAttempts: store.day(day).autoAttempts + 1 } : {}) });
      return;
    }
    if (trigger === 'tick') store.patchDay(day, { autoAttempts: store.day(day).autoAttempts + 1 });
    store.reserve(day, perAttempt); // throws budget_exhausted; persists the reservation and 'generating'
    let cost = 0;
    let unknown = false;
    let png = null;
    let error = null;
    try {
      const run = await loadGenerate();
      const outline = await run(input, {
        apiKey, model, fetchImpl, secondReviewModel, lineArtCheck: true, artDirection, reviewNote,
        onUsage: (micro) => { if (micro === null) unknown = true; else cost += micro; },
      });
      if (typeof outline !== 'string' || !outline.startsWith('data:image/png;base64,')) throw Object.assign(new Error('bad'), { code: 'provider_unavailable' });
      png = Buffer.from(outline.slice(outline.indexOf(',') + 1), 'base64');
    } catch (e) {
      error = { code: KEEP_CODES.has(e?.code) ? e.code : 'provider_unavailable', stage: typeof e?.stage === 'string' ? e.stage : null };
    }
    const record = store.finishAttempt(day, {
      png, model, review: secondReviewModel ? 'passed' : 'needs_review', costMicroUsd: cost,
      unknownMicroUsd: unknown ? perAttempt : undefined, via: 'server', source: 'ai', error,
    });
    if (record) await publishRule(day, record);
  }

  function drain() {
    if (draining) return draining;
    draining = (async () => {
      while (queue.length && !stopped) {
        const day = queue.shift();
        running = day;
        try {
          if (!budgetCovers()) {
            const skipped = [day, ...queue.splice(0)];
            store.patchDays(skipped.map((d) => [d, { lastError: { code: 'budget_exhausted', stage: null } }]));
            break;
          }
          await attempt(day, pendingTrigger.get(day) || 'admin');
        } catch (error) {
          log.warn(`[advent] day ${day} attempt failed: ${error?.code || error?.message || error}`);
        } finally {
          pendingTrigger.delete(day);
          running = null;
        }
      }
    })().finally(() => { draining = null; });
    return draining;
  }

  function enqueue(day, trigger) {
    if (running === day || queue.includes(day)) return false;
    queue.push(day);
    pendingTrigger.set(day, trigger);
    void drain();
    return true;
  }

  const hasWaiting = (day) => store.waiting(store.day(day)).length > 0;
  const needsPage = (day) => {
    const d = store.day(day);
    return !d.published && !d.hidden && !hasWaiting(day);
  };

  function tickTargets() {
    const t = now();
    const out = [];
    for (let day = 1; day <= ADVENT_DAYS; day++) {
      const d = store.day(day);
      if (releaseAtMs(day) > t + 48 * HOUR_MS || !needsPage(day)) continue;
      if (d.autoAttempts >= MAX_AUTO_ATTEMPTS) continue;
      if (d.lastAttemptAt != null && t - d.lastAttemptAt < HOUR_MS) continue;
      if (running === day || queue.includes(day)) continue;
      out.push(day);
    }
    return out;
  }

  async function tick() {
    await importInbox();
    await ensurePlaceholders();
    for (let day = 1; day <= ADVENT_DAYS; day++) {
      if (released(day) && !store.day(day).published && !warnedMissing.has(day)) {
        warnedMissing.add(day);
        log.warn(`[advent] day ${day} is released without a page`);
      }
    }
    if (!generationEnabled || !content?.ok || now() >= GENERATION_ENDS_AT) return [];
    const targets = tickTargets();
    if (!targets.length) return [];
    if (!budgetCovers()) {
      const patches = targets.filter((d) => store.day(d).lastError?.code !== 'budget_exhausted')
        .map((d) => [d, { lastError: { code: 'budget_exhausted', stage: null } }]);
      try { store.patchDays(patches); } catch { /* shown next time */ }
      return [];
    }
    for (const day of targets) enqueue(day, 'tick');
    return targets;
  }

  function start() {
    stop();
    stopped = false;
    const loop = () => {
      tick().catch((error) => log.warn(`[advent] tick failed: ${error?.message || error}`)).finally(() => {
        if (!stopped) timer = setTimeout(loop, tickMs);
        timer?.unref?.();
      });
    };
    timer = setTimeout(loop, firstTickMs);
    timer.unref?.();
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  }

  // ---- Admin document ---------------------------------------------------------------------
  function adminDocument() {
    const state = store.get();
    const days = [];
    for (let day = 1; day <= ADVENT_DAYS; day++) {
      const d = store.day(day);
      const e = entry(day);
      const { title, idea } = words(day);
      const status = running === day ? 'generating' : queue.includes(day) ? 'queued' : d.status;
      days.push({
        day, date: dayIso(day), releasesAt: iso(releaseAtMs(day)), released: released(day),
        style: e?.style ?? null, styleLabel: e ? STYLE_LABELS[e.style] : null, title, idea, scene: e?.scene ?? null,
        status, hidden: d.hidden, source: d.source, rev: d.rev,
        autoAttempts: d.autoAttempts, lastAttemptAt: iso(d.lastAttemptAt), lastError: d.lastError,
        candidates: d.candidates.map((c) => ({
          id: c.id, createdAt: iso(c.createdAt), model: c.model, review: c.review, hold: c.hold,
          costMicroUsd: c.costMicroUsd, source: c.source, via: c.via, published: d.published?.candidate === c.id,
        })),
      });
    }
    const reserved = store.reservedMicroUsd();
    return {
      generation: { enabled: generationEnabled, model, secondReviewModel, autoPublish, placeholders, running, queue: [...queue] },
      budget: {
        capMicroUsd: state.ledger.capMicroUsd, spentMicroUsd: state.ledger.spentMicroUsd, reservedMicroUsd: reserved,
        perAttemptMicroUsd: perAttempt, exhausted: !budgetCovers(),
      },
      season: { override: seasonOverride() },
      content: { ok: !!content?.ok },
      days,
    };
  }

  // ---- SEO + shell ------------------------------------------------------------------------
  function seoFor(path) {
    const match = /^\/advent\/([^/]+)$/.exec(path);
    if (!match) return null;
    const origin = siteOrigin();
    const day = parseAdventDay(match[1]);
    if (day && ready(day)) {
      const { title, idea } = words(day);
      return {
        title: `Day ${day}: ${title} | Drawesome Advent Calendar`,
        description: `${idea} A free coloring page from the Drawesome advent calendar. Color it online, print it or download it.`,
        url: `${origin}/advent/${day}`,
      };
    }
    return { ...ADVENT_PAGE_META, url: `${origin}/advent` };
  }

  function applySeasonOverride(html) {
    const value = seasonOverride();
    if (value !== 'on' && value !== 'off') return html;
    return html.replace(/<html\b/, () => `<html data-season-override="${value}"`);
  }

  // ---- Routes -----------------------------------------------------------------------------
  function registerRoutes(app, { adminGuard, rateOk, clientIp }) {
    const noStore = (res) => res.set('Cache-Control', 'no-store');
    const limited = (req, res, kind, max) => {
      if (rateOk(`${kind}:${clientIp(req)}`, max, 60_000)) return false;
      noStore(res).status(429).json({ error: 'slow_down' });
      return true;
    };
    const notFound = (res) => noStore(res).status(404).json({ error: 'not_found' });

    app.get('/api/advent', async (req, res) => {
      if (limited(req, res, 'advent', 240)) return;
      await ensurePlaceholders();
      res.set('Cache-Control', 'public, max-age=60').json(publicDocument());
    });

    app.get('/api/advent/days/:day', async (req, res) => {
      if (limited(req, res, 'advent', 240)) return;
      const day = parseAdventDay(req.params.day);
      if (!day) return notFound(res);
      if (!released(day)) return noStore(res).status(403).json({ error: 'not_yet', releasesAt: iso(releaseAtMs(day)) });
      await ensurePlaceholders();
      res.set('Cache-Control', 'public, max-age=60').json(publicDay(day));
    });

    // Images: a school or a home behind one shared address can open many calendars in the
    // same minute (25 thumbnails each in the archive), so the per-address limit is 1500 a
    // minute, and a revalidation of a file the browser already holds (304, no body, nothing
    // read from disk) is not counted.
    app.get('/api/advent/days/:day/:file', async (req, res) => {
      const day = parseAdventDay(req.params.day);
      const kind = req.params.file;
      const known = Boolean(day) && FILE_KINDS.includes(kind) && released(day);
      if (known) await ensurePlaceholders();
      const file = known ? servableFile(day, kind) : null;
      const revalidated = Boolean(file) && req.get('if-none-match') === `"${file.etag}"`;
      if (!revalidated && limited(req, res, 'advent-img', 1500)) return;
      if (!file) return notFound(res);
      const headers = () => res.set({
        'Content-Type': CONTENT_TYPES[kind],
        ETag: `"${file.etag}"`,
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      });
      if (revalidated) return headers().status(304).end();
      let bytes;
      try {
        bytes = readFileSync(file.path);
      } catch {
        return notFound(res);
      }
      headers();
      if (kind === 'page.png' && req.query.download === '1') {
        res.set('Content-Disposition', `attachment; filename="drawesome-advent-${ADVENT_YEAR}-day-${pad2(day)}.png"`);
      }
      res.end(bytes);
    });

    // ---- Admin ----
    const guard = (req, res) => adminGuard(req, res); // sets no-store
    const jsonBody = (req, res) => {
      if (!req.is('application/json')) {
        res.status(415).json({ error: 'invalid_request' });
        return false;
      }
      return true;
    };
    const dayParam = (req, res) => {
      const day = parseAdventDay(req.params.day);
      if (!day) res.status(400).json({ error: 'bad_day' });
      return day;
    };
    const fail = (res, error) => {
      const code = error?.code;
      if (code === 'persistence_failed') return res.status(503).json({ error: code });
      if (code === 'no_candidate') return res.status(404).json({ error: code });
      if (code === 'published') return res.status(409).json({ error: code });
      log.warn(`[advent] admin action failed: ${code || error?.message || error}`);
      return res.status(500).json({ error: 'failed' });
    };
    const generationGate = (res) => {
      if (!generationEnabled) { res.status(503).json({ error: 'generation_disabled' }); return false; }
      if (!budgetCovers()) { res.status(409).json({ error: 'budget_exhausted' }); return false; }
      return true;
    };

    app.get('/api/admin/advent', async (req, res) => {
      if (!guard(req, res)) return;
      await importInbox();
      res.json(adminDocument());
    });

    app.post('/api/admin/advent/days/:day/generate', (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      const day = dayParam(req, res);
      if (!day || !generationGate(res)) return;
      if (running === day || queue.includes(day)) return res.status(409).json({ error: 'busy' });
      enqueue(day, 'admin');
      res.status(202).json({ queued: true, day });
    });

    app.post('/api/admin/advent/days/:day/approve', async (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      const day = dayParam(req, res);
      if (!day) return;
      const id = plainObject(req.body) ? req.body.candidate : null;
      if (typeof id !== 'string' || !store.day(day).candidates.some((c) => c.id === id)) return res.status(404).json({ error: 'no_candidate' });
      if (running === day) return res.status(409).json({ error: 'busy' });
      try {
        await store.publish(day, id);
        warnedMissing.delete(day);
      } catch (error) {
        return fail(res, error);
      }
      res.json(adminDocument());
    });

    app.delete('/api/admin/advent/days/:day/candidates/:id', (req, res) => {
      if (!guard(req, res)) return;
      const day = dayParam(req, res);
      if (!day) return;
      try {
        store.deleteCandidate(day, String(req.params.id));
      } catch (error) {
        return fail(res, error);
      }
      res.json(adminDocument());
    });

    app.post('/api/admin/advent/days/:day/replace', async (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      const day = dayParam(req, res);
      if (!day) return;
      const body = plainObject(req.body) ? req.body : {};
      const match = typeof body.image === 'string' ? /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(body.image) : null;
      if (!match) return res.status(400).json({ error: 'bad_image' });
      const bytes = Buffer.from(match[2], 'base64');
      if (bytes.length > MAX_UPLOAD_BYTES) return res.status(413).json({ error: 'body_too_large' });
      const isPng = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const isJpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
      const isWebp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
      if (!isPng && !isJpeg && !isWebp) return res.status(400).json({ error: 'bad_image' });
      const patch = {};
      for (const [key, max] of [['title', 48], ['idea', 120]]) {
        if (body[key] === undefined || body[key] === null || body[key] === '') continue;
        const text = typeof body[key] === 'string' ? body[key].trim().replace(/\s+/g, ' ') : '';
        if (!text || text.length > max || scan(text).hit) return res.status(400).json({ error: 'bad_text' });
        patch[key] = text;
      }
      if (running === day) return res.status(409).json({ error: 'busy' });
      let outline;
      try {
        const { reviewRaster, assertLineArt, outlineDataUrl } = await loadProvider();
        const raster = await reviewRaster(bytes);
        await assertLineArt(raster);
        outline = await outlineDataUrl(raster);
      } catch (error) {
        if (error?.code === 'unusable_page') return res.status(422).json({ error: 'unusable_page' });
        return res.status(400).json({ error: 'bad_image' });
      }
      try {
        const png = Buffer.from(outline.slice(outline.indexOf(',') + 1), 'base64');
        const record = store.addCandidate(day, png, { model: '', review: 'passed', via: 'admin', source: 'upload' });
        await store.publish(day, record.id, patch);
        warnedMissing.delete(day);
      } catch (error) {
        return fail(res, error);
      }
      res.json(adminDocument());
    });

    app.put('/api/admin/advent/days/:day/visibility', (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      const day = dayParam(req, res);
      if (!day) return;
      const body = req.body;
      if (!plainObject(body) || Object.keys(body).length !== 1 || typeof body.hidden !== 'boolean') return res.status(400).json({ error: 'invalid_request' });
      try {
        store.setHidden(day, body.hidden);
      } catch (error) {
        return fail(res, error);
      }
      res.json(adminDocument());
    });

    const bulk = (pick) => (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      if (!generationGate(res)) return;
      const days = [];
      for (let day = 1; day <= ADVENT_DAYS; day++) {
        if (pick(day) && needsPage(day) && running !== day && !queue.includes(day)) days.push(day);
      }
      for (const day of days) enqueue(day, 'remaining');
      res.status(202).json({ queued: days });
    };
    app.post('/api/admin/advent/generate-ahead', bulk((day) => releaseAtMs(day) <= now() + 48 * HOUR_MS));
    app.post('/api/admin/advent/generate-remaining', bulk(() => true));

    app.put('/api/admin/advent/season', (req, res) => {
      if (!guard(req, res) || !jsonBody(req, res)) return;
      const body = req.body;
      if (!plainObject(body) || Object.keys(body).length !== 1 || !['auto', 'on', 'off'].includes(body.override)) {
        return res.status(400).json({ error: 'invalid_request' });
      }
      try {
        setSeasonOverride(body.override);
      } catch {
        return res.status(503).json({ error: 'persistence_failed' });
      }
      res.json({ override: seasonOverride() });
    });

    app.get('/api/admin/advent/days/:day/candidates/:file', (req, res) => {
      if (!guard(req, res)) return;
      const day = parseAdventDay(req.params.day);
      const match = /^(c_[0-9a-f]{12})\.png$/.exec(String(req.params.file));
      const bytes = day && match ? store.readCandidate(day, match[1]) : null;
      if (!bytes) return res.status(404).json({ error: 'not_found' });
      res.set({ 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff' }).end(bytes);
    });

    app.get('/api/admin/advent/days/:day/preview.png', async (req, res) => {
      if (!guard(req, res)) return;
      const day = parseAdventDay(req.params.day);
      const path = day ? store.publishedFile(day, 'page.png') : null;
      if (!path) return res.status(404).json({ error: 'not_found' });
      try {
        res.set({ 'Content-Type': 'image/png', 'X-Content-Type-Options': 'nosniff' }).end(readFileSync(path));
      } catch {
        res.status(404).json({ error: 'not_found' });
      }
    });
  }

  return {
    registerRoutes, sheetUsable, seoFor, applySeasonOverride, sitemapPaths: () => ['/advent'],
    start, stop, tick, importInbox, publicDocument, adminDocument, store,
    idle: async () => { while (draining || placing) await (draining || placing); },
  };
}
