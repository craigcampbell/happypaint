// My Sketchbook: every REST route and the link-preview card (docs/specs/sketchbook.md 5, 8, 9, 11).
//
//   /api/sketchbook/...        (singular; the Inktober books keep /api/sketchbooks)
//   /api/admin/sketchbook/...  (admin key header, adminGuard)
//   /sketchbook-card/<handle>.jpg
//
// Gates, in order: the feature switch (SKETCHBOOK_ENABLED, 404 except /config), accounts
// and a valid token for owner routes (401 accounts_required, failing closed), the site
// block list (403, except the privacy and erasure routes), then per-route rate limits.
// Every public surface decides through pageIsLive / bookIsVisible and nothing else.
import express from 'express';

import {
  BOOK_ID_RE, CHECKED_VARIANT, IMAGE_ID_RE, PAGE_ID_RE, PUBLIC_VARIANTS, VARIANTS,
  adminPageView, applyOrder, bookBytes, bookIsVisible, checkSketchbookText, currentCheckKey, emptyCheck,
  emptyOwnerBook, imageBlockOf, livePages, ownerBookView, ownerPageView, pageIsLive, publicBookView,
  publicPageView, suggestHandles, userKeyFor, validateHandle,
} from './mySketchbook.js';
import { StoreUnavailable, utcDay } from './mySketchbookStore.js';
import { createSemaphore, processSketchbookImage, sniffImageType } from './mySketchbookImages.js';
import { renderWallCard } from './wallCard.js';
import { HANDLE_RE } from '../src/utils/istUrl.js';

export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const DRAIN_MAX_BYTES = 64 * 1024 * 1024;
export const HANDLE_CHANGE_MS = 30 * 86_400_000;
const REPORTER_TTL_MS = 30 * 86_400_000;
const HOLD_WINDOW_MS = 7 * 86_400_000;
const HOLD_REPORTERS = 3;
const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const ART_DATA_URL = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const CARD_FILE = /^([a-z][a-z0-9_]{2,19})\.jpg$/;
const MIN = 60_000;

class RouteError extends Error {
  constructor(status, code, extra = {}) { super(code); this.status = status; this.code = code; this.extra = extra; }
}
const fail = (status, code, extra) => { throw new RouteError(status, code, extra); };

// Adding a page (an upload or saved art): the quota checks before processing, then the
// processing behind the semaphore, the files, and the synchronous re-check and append
// with no await between them (6.2 step 6). Exported for the race test.
export function createPageAdder({ store, limits, now = Date.now, processImage = processSketchbookImage, semaphore = createSemaphore(2) }) {
  function preQuota(book, extraBytes = 0) {
    if (book.pages.length >= limits.maxPages) fail(409, 'book_full');
    const today = utcDay(now());
    const count = book.uploads.day === today ? book.uploads.count : 0;
    if (count >= limits.uploadsPerDay) fail(429, 'daily_limit');
    if (bookBytes(book) + extraBytes > limits.maxAccountBytes) fail(507, 'account_storage_full');
    if (store.storeBytes() + extraBytes > limits.storeBytes) fail(507, 'storage_full');
  }

  // Process the bytes, write the files, then the synchronous re-check and append (6.2 step 6).
  async function addPage(pid, bytes, declaredType, { kind, artId = null }) {
    let processed;
    try {
      processed = await semaphore.run(() => processImage(bytes, { declaredType }));
    } catch (error) {
      const code = error?.code;
      if (code === 'unsupported_type') fail(415, 'unsupported_type');
      if (code === 'too_small' || code === 'bad_shape' || code === 'bad_image') fail(400, code);
      if (code === 'busy') fail(503, 'busy');
      fail(400, 'bad_image');
    }
    const imageId = store.newImageId();
    store.writeImageFiles(imageId, processed.variants);
    // No await from here to the save: a racing upload cannot slip past the limits.
    let book;
    try {
      book = store.forProfile(pid);
      if (!book || !book.handle) fail(409, 'handle_required');
      preQuota(book, processed.bytes);
      if (artId && book.pages.some((p) => p.source.artId === artId)) fail(409, 'already_added');
    } catch (error) {
      store.deleteImageFiles(imageId);
      throw error;
    }
    const t = now();
    const today = utcDay(t);
    const v = processed.variants;
    const page = {
      id: store.newPageId(),
      kind,
      source: { artId },
      image: {
        id: imageId, sha256: processed.sha256, w: v.full.w, h: v.full.h, bytes: processed.bytes,
        variants: { full: [v.full.w, v.full.h], view: [v.view.w, v.view.h], thumb: [v.thumb.w, v.thumb.h] },
      },
      title: '', caption: '', visibility: 'private', check: emptyCheck(),
      moderation: { hidden: false, held: false, at: null, reporters: {} },
      createdAt: t, updatedAt: t,
    };
    book.pages.push(page);
    book.uploads = book.uploads.day === today ? { day: today, count: book.uploads.count + 1 } : { day: today, count: 1 };
    try {
      store.save(book);
    } catch (error) {
      book.pages.pop();
      store.deleteImageFiles(imageId);
      throw error;
    }
    return { book, page };
  }
  return { preQuota, addPage };
}

export function registerMySketchbook(app, deps) {
  const {
    enabled, accountsConfigured, identity, isBlocked, rateOk, clientIp, adminGuard,
    fileReport, annotateReport = async () => {}, dropEvidenceForPages = () => 0,
    loadAccountArt = () => [], artImageMaxChars = 16 * 1024 * 1024, inktoberBookFor = () => null,
    store, check, siteOrigin = 'https://drawesome.art', now = Date.now, log = console,
    limits: limitsIn = {}, processImage = processSketchbookImage, semaphore = createSemaphore(2),
    handleChangeMs = HANDLE_CHANGE_MS,
  } = deps;
  const limits = {
    maxPages: limitsIn.maxPages ?? 300,
    maxAccountBytes: limitsIn.maxAccountBytes ?? 300 * 1024 * 1024,
    storeBytes: limitsIn.storeBytes ?? 8192 * 1024 * 1024,
    uploadsPerDay: limitsIn.uploadsPerDay ?? 20,
  };
  const ctx = { checkConfigured: Boolean(check?.configured), isBlocked: (pid) => isBlocked(pid) };
  const viewLimits = () => ({ maxPages: limits.maxPages, maxBytes: limits.maxAccountBytes, uploadsPerDay: limits.uploadsPerDay, today: utcDay(now()) });
  const jsonParser = express.json({ limit: '32kb' });
  const rawParser = express.raw({ type: UPLOAD_TYPES, limit: UPLOAD_MAX_BYTES });

  // ---- Helpers ----
  const sendError = (res, error) => {
    if (error instanceof RouteError) return res.status(error.status).json({ error: error.code, ...error.extra });
    if (error instanceof StoreUnavailable || error?.code === 'unavailable') return res.status(503).json({ error: 'unavailable' });
    log.warn?.(`[sketchbook] route error: ${error?.code || error?.message || 'error'}`);
    return res.status(500).json({ error: 'server_error' });
  };
  const route = (fn) => async (req, res) => {
    try { await fn(req, res); } catch (error) { if (!res.headersSent) sendError(res, error); }
  };
  const json = (req, res, next) => jsonParser(req, res, (err) => {
    if (err) return res.status(err.type === 'entity.too.large' ? 413 : 400).json({ error: err.type === 'entity.too.large' ? 'too_large' : 'bad_request' });
    return next();
  });
  const limit = (key, max, windowMs) => { if (!rateOk(key, max, windowMs)) fail(429, 'slow_down'); };
  const inktoberFor = (book) => {
    try { return inktoberBookFor(book.profileId) || null; } catch { return null; }
  };
  const ownerView = (book) => ownerBookView(book, ctx, {
    limits: viewLimits(), inktoberAvailable: Boolean(inktoberFor(book)), siteOrigin, publicPages: ctx.checkConfigured,
  });
  const pageView = (book, page) => {
    const n = livePages(book, ctx).find((entry) => entry.page === page)?.n ?? null;
    return ownerPageView(book, page, ctx, n);
  };
  const limitsView = (book) => ownerView(book).limits;

  // The caller as an owner: { pid, ip, blocked }. Responds (throws) 401 without accounts or a valid token.
  async function owner(req, { allowBlocked = false } = {}) {
    if (!accountsConfigured) fail(401, 'accounts_required');
    let who = null;
    try { who = await identity(req); } catch { who = null; }
    if (!who || !who.profileId) fail(401, 'accounts_required');
    const pid = String(who.profileId);
    const ip = clientIp(req);
    const blocked = Boolean(isBlocked(pid, ip));
    if (blocked && !allowBlocked) fail(403, 'blocked');
    if (store.isUnreadable(pid)) fail(503, 'unavailable');
    return { pid, ip, blocked };
  }
  const bookWithHandle = (pid) => {
    const book = store.forProfile(pid);
    if (!book || !book.handle) fail(409, 'handle_required');
    return book;
  };
  const ownPage = (book, id) => {
    if (!PAGE_ID_RE.test(String(id || ''))) fail(404, 'not_found');
    const page = book?.pages.find((p) => p.id === id);
    if (!page) fail(404, 'not_found');
    return page;
  };

  // The Wall-style automatic report for a refused text with a severe word (5.3).
  function textReport(text) {
    try {
      fileReport({
        room: '@SKETCHBOOK', source: 'auto', reporterName: 'sketchbook-filter',
        reason: `[sketchbook-text] "${String(text).slice(0, 120)}"`,
      });
    } catch { /* the refusal stands either way */ }
  }
  function checkedText(field, value) {
    const result = checkSketchbookText(field, value);
    if (!result.ok) {
      if (result.report) textReport(value);
      fail(400, result.error, { field: field === 'bookTitle' ? 'title' : field });
    }
    return result.text;
  }

  // ---- The feature gate and no-store on everything ----
  app.use('/api/sketchbook', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.vary('Authorization');
    if (!enabled && req.path !== '/config') return res.status(404).json({ error: 'not_found' });
    return next();
  });
  app.use('/api/admin/sketchbook', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!enabled) return res.status(404).json({ error: 'not_found' });
    if (!adminGuard(req, res)) return undefined;
    return next();
  });

  // ---- Config ----
  app.get('/api/sketchbook/config', route(async (req, res) => {
    if (!rateOk(`msb-view:${clientIp(req)}`, 300, MIN)) return res.status(429).json({ error: 'slow_down' });
    if (!enabled) return res.json({ enabled: false, accounts: Boolean(accountsConfigured), publicPages: false, myHandle: null });
    let myHandle = null;
    if (accountsConfigured && req.get('authorization')) {
      let who = null;
      try { who = await identity(req); } catch { who = null; }
      if (who?.profileId) {
        try { myHandle = store.forProfile(String(who.profileId))?.handle || null; } catch { myHandle = null; }
      }
    }
    return res.json({ enabled: true, accounts: Boolean(accountsConfigured), publicPages: ctx.checkConfigured, myHandle });
  }));

  // ---- Owner: the book ----
  app.get('/api/sketchbook/me', route(async (req, res) => {
    const { pid } = await owner(req, { allowBlocked: true });
    limit(`msb-read:${pid}`, 240, MIN);
    const book = store.forProfile(pid);
    res.json({ book: book ? ownerView(book) : emptyOwnerBook({ limits: viewLimits(), publicPages: ctx.checkConfigured }) });
  }));

  app.get('/api/sketchbook/me/handle-suggestions', route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-handle:${pid}`, 30, MIN);
    const ownerKey = store.ownerKeyFor(pid);
    res.json({ suggestions: suggestHandles(Math.random, (h) => store.handleFree(h, ownerKey)) });
  }));

  app.get('/api/sketchbook/handle-check', route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-handle:${pid}`, 30, MIN);
    const checked = validateHandle(typeof req.query.h === 'string' ? req.query.h.slice(0, 64) : '');
    if (!checked.ok) return res.json({ ok: true, available: false, reason: checked.reason });
    const free = store.handleFree(checked.handle, store.ownerKeyFor(pid));
    return res.json({ ok: true, available: free, reason: free ? null : 'taken' });
  }));

  app.post('/api/sketchbook/me/handle', json, route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-write:${pid}`, 60, MIN);
    const checked = validateHandle(typeof req.body?.handle === 'string' ? req.body.handle.slice(0, 64) : '');
    if (!checked.ok) fail(400, 'invalid_handle', { reason: checked.reason });
    const existing = store.forProfile(pid);
    if (existing?.handle === checked.handle) return res.json({ ok: true, book: ownerView(existing) });
    if (existing?.handle && !existing.handleChangeFree && Number(existing.handleSetAt) > 0 && now() - existing.handleSetAt < handleChangeMs) {
      fail(409, 'handle_change_too_soon', { retryAt: new Date(existing.handleSetAt + handleChangeMs).toISOString() });
    }
    if (!store.handleFree(checked.handle, store.ownerKeyFor(pid))) fail(409, 'handle_taken');
    const book = existing || store.create(pid);
    try { store.claimHandle(book, checked.handle); } catch (error) {
      if (error?.code === 'taken') fail(409, 'handle_taken');
      throw error;
    }
    if (book.consent) check.enqueueName(book);
    log.log?.('[sketchbook] handle claimed');
    return res.json({ ok: true, book: ownerView(book) });
  }));

  app.post('/api/sketchbook/me/settings', json, route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-write:${pid}`, 60, MIN);
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
    if (!body) fail(400, 'bad_settings');
    const keys = Object.keys(body);
    if (!keys.length || keys.some((k) => !['title', 'showInktober', 'consent'].includes(k))) fail(400, 'bad_settings');
    if ('title' in body && typeof body.title !== 'string') fail(400, 'bad_settings');
    if ('showInktober' in body && typeof body.showInktober !== 'boolean') fail(400, 'bad_settings');
    if ('consent' in body && body.consent !== true) fail(400, 'bad_settings');
    const book = bookWithHandle(pid);
    const title = 'title' in body ? checkedText('bookTitle', body.title) : book.title;
    const consentNew = body.consent === true && !book.consent;
    const titleChanged = title !== book.title;
    book.title = title;
    if ('showInktober' in body) book.showInktober = body.showInktober;
    if (consentNew) book.consent = { v: store.consentVersion, at: now() };
    store.save(book);
    if (book.consent && (consentNew || titleChanged)) check.enqueueName(book);
    res.json({ ok: true, book: ownerView(book) });
  }));

  // ---- Owner: adding pages ----
  const { preQuota, addPage } = createPageAdder({ store, limits, now, processImage, semaphore });

  function drain(req) {
    let seen = 0;
    req.on('data', (chunk) => { seen += chunk.length; if (seen > DRAIN_MAX_BYTES) req.destroy(); });
    req.resume();
  }

  app.post('/api/sketchbook/me/uploads', route(async (req, res) => {
    const type = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const length = Number(req.get('content-length'));
    let who;
    try {
      who = await owner(req);
      limit(`msb-up:${who.pid}`, 6, 10 * MIN);
      limit(`msb-up-ip:${who.ip}`, 30, 60 * MIN);
      const book = bookWithHandle(who.pid);
      if (!UPLOAD_TYPES.includes(type)) fail(415, 'unsupported_type');
      if (Number.isFinite(length) && length > UPLOAD_MAX_BYTES) fail(413, 'too_large');
      preQuota(book);
    } catch (error) {
      drain(req);
      throw error;
    }
    await new Promise((resolve, reject) => {
      rawParser(req, res, (err) => {
        if (!err) return resolve();
        return reject(new RouteError(err.type === 'entity.too.large' ? 413 : 400, err.type === 'entity.too.large' ? 'too_large' : 'bad_image'));
      });
    });
    if (!Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'bad_image');
    const { book, page } = await addPage(who.pid, req.body, type, { kind: 'upload' });
    res.status(201).json({ ok: true, page: pageView(book, page), limits: limitsView(book) });
  }));

  app.post('/api/sketchbook/me/pages/from-art', json, route(async (req, res) => {
    const { pid, ip } = await owner(req);
    limit(`msb-up:${pid}`, 6, 10 * MIN);
    limit(`msb-up-ip:${ip}`, 30, 60 * MIN);
    const book = bookWithHandle(pid);
    const artId = typeof req.body?.artId === 'string' ? req.body.artId : '';
    if (!/^art_[a-z0-9]{1,40}$/.test(artId)) fail(404, 'art_not_found');
    let items = [];
    try { items = loadAccountArt(pid) || []; } catch { items = []; }
    const item = items.find((a) => a && a.id === artId);
    if (!item) fail(404, 'art_not_found');
    if (book.pages.some((p) => p.source.artId === artId)) fail(409, 'already_added');
    preQuota(book);
    const dataUrl = typeof item.image === 'string' ? item.image : '';
    if (dataUrl.length > artImageMaxChars) fail(400, 'bad_image');
    const m = ART_DATA_URL.exec(dataUrl);
    if (!m) fail(400, 'bad_image');
    let bytes;
    try { bytes = Buffer.from(m[2], 'base64'); } catch { fail(400, 'bad_image'); }
    const sniffed = sniffImageType(bytes);
    if (!sniffed || !UPLOAD_TYPES.includes(sniffed)) fail(415, 'unsupported_type');
    const added = await addPage(pid, bytes, sniffed, { kind: 'art', artId });
    res.status(201).json({ ok: true, page: pageView(added.book, added.page), limits: limitsView(added.book) });
  }));

  // ---- Owner: editing pages ----
  app.patch('/api/sketchbook/me/pages/:id', json, route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-write:${pid}`, 60, MIN);
    const book = store.forProfile(pid);
    const page = ownPage(book, req.params.id);
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if ((!('title' in body) && !('caption' in body)) || ('title' in body && typeof body.title !== 'string') || ('caption' in body && typeof body.caption !== 'string')) {
      fail(400, 'bad_text');
    }
    const title = 'title' in body ? checkedText('title', body.title) : page.title;
    const caption = 'caption' in body ? checkedText('caption', body.caption) : page.caption;
    if (title !== page.title || caption !== page.caption) {
      page.title = title;
      page.caption = caption;
      page.updatedAt = now();
      store.save(book);
      // A new key: a public page is not live until the new title and caption pass.
      if (page.visibility === 'public') check.enqueuePage(book, page);
    }
    res.json({ ok: true, page: pageView(book, page) });
  }));

  app.post('/api/sketchbook/me/pages/:id/visibility', json, route(async (req, res) => {
    const who = await owner(req, { allowBlocked: true });
    const wantPublic = req.body?.public;
    if (typeof wantPublic !== 'boolean') fail(400, 'bad_visibility');
    if (wantPublic && who.blocked) fail(403, 'blocked');
    limit(`msb-write:${who.pid}`, 60, MIN);
    const book = store.forProfile(who.pid);
    const page = ownPage(book, req.params.id);
    if (!wantPublic) {
      page.visibility = 'private';
      page.updatedAt = now();
      store.save(book);
      return res.json({ ok: true, page: pageView(book, page) });
    }
    if (!book.handle) fail(409, 'handle_required');
    if (!book.consent) fail(409, 'consent_required');
    if (book.hidden) fail(409, 'book_hidden');
    if (page.moderation.hidden) fail(409, 'moderated');
    if (!ctx.checkConfigured) fail(409, 'public_off');
    const key = currentCheckKey(page);
    if ((page.check.state === 'blocked' && page.check.key === key) || imageBlockOf(book, page)) fail(409, 'check_blocked');
    page.visibility = 'public';
    page.updatedAt = now();
    store.save(book);
    if (!(page.check.state === 'passed' && page.check.key === key)) check.enqueuePage(book, page);
    check.enqueueName(book);
    return res.json({ ok: true, page: pageView(book, page) });
  }));

  app.post('/api/sketchbook/me/pages/:id/recheck', route(async (req, res) => {
    const { pid } = await owner(req);
    const book = store.forProfile(pid);
    const page = ownPage(book, req.params.id);
    const view = ownerPageView(book, page, ctx);
    if (page.visibility !== 'public' || view.check.state !== 'unavailable' || !ctx.checkConfigured) fail(409, 'not_waiting');
    if (Number(page.check.retryAt) > now()) fail(429, 'slow_down', { retryAt: new Date(page.check.retryAt).toISOString() });
    limit(`msb-recheck:${page.id}`, 3, 60 * MIN);
    check.recheckPage(book, page);
    res.json({ ok: true, page: pageView(book, page) });
  }));

  app.post('/api/sketchbook/me/order', json, route(async (req, res) => {
    const { pid } = await owner(req);
    limit(`msb-write:${pid}`, 60, MIN);
    const book = bookWithHandle(pid);
    const next = applyOrder(book.pages, req.body?.ids);
    if (!next) fail(400, 'bad_order');
    book.pages = next;
    store.save(book);
    res.json({ ok: true, book: ownerView(book) });
  }));

  app.delete('/api/sketchbook/me/pages/:id', route(async (req, res) => {
    const { pid } = await owner(req, { allowBlocked: true });
    limit(`msb-write:${pid}`, 120, MIN);
    const book = store.forProfile(pid);
    const page = ownPage(book, req.params.id);
    book.pages = book.pages.filter((p) => p !== page);
    store.save(book);
    store.deleteImageFiles(page.image.id);
    cardCache.delete(page.image.id);
    res.json({ ok: true, limits: limitsView(book) });
  }));

  app.get('/api/sketchbook/me/pages/:id/image', route(async (req, res) => {
    const { pid } = await owner(req, { allowBlocked: true });
    limit(`msb-img-own:${pid}`, 600, MIN);
    const book = store.forProfile(pid);
    const page = ownPage(book, req.params.id);
    const variant = VARIANTS.includes(req.query.v) ? req.query.v : 'view';
    const bytes = store.readImage(page.image.id, variant);
    if (!bytes) fail(404, 'not_found');
    sendImage(res, bytes, 'private, no-store');
  }));

  app.delete('/api/sketchbook/me', json, route(async (req, res) => {
    const { pid } = await owner(req, { allowBlocked: true });
    limit(`msb-write:${pid}`, 60, MIN);
    if (req.body?.confirm !== 'delete') fail(400, 'confirm_required');
    scrub(pid);
    res.json({ ok: true });
  }));

  // ---- Public ----
  function visibleBook(handleParam) {
    const handle = String(handleParam || '').toLowerCase();
    if (!HANDLE_RE.test(handle)) return null;
    const book = store.lookupHandle(handle);
    return book && bookIsVisible(book, ctx) ? book : null;
  }
  const inktoberCard = (book) => {
    if (!book.showInktober) return null;
    const found = inktoberFor(book);
    return found && typeof found.url === 'string' ? { url: found.url } : null;
  };

  app.get('/api/sketchbook/u/:handle', route(async (req, res) => {
    limit(`msb-view:${clientIp(req)}`, 300, MIN);
    const book = visibleBook(req.params.handle);
    if (!book) fail(404, 'not_found');
    res.json({ book: publicBookView(book, ctx, { inktober: inktoberCard(book), siteOrigin }) });
  }));

  app.get('/api/sketchbook/u/:handle/pages', route(async (req, res) => {
    limit(`msb-view:${clientIp(req)}`, 300, MIN);
    const book = visibleBook(req.params.handle);
    if (!book) fail(404, 'not_found');
    const offsetRaw = req.query.offset ?? '0';
    const limitRaw = req.query.limit ?? '24';
    if (!/^\d{1,6}$/.test(String(offsetRaw)) || !/^\d{1,2}$/.test(String(limitRaw))) fail(400, 'bad_range');
    const offset = Number(offsetRaw);
    const size = Number(limitRaw);
    if (size < 1 || size > 48) fail(400, 'bad_range');
    const live = livePages(book, ctx);
    const slice = live.slice(offset, offset + size);
    res.json({
      pages: slice.map(({ page, n }) => publicPageView(page, n)),
      total: live.length,
      offset,
      nextOffset: offset + size < live.length ? offset + size : null,
    });
  }));

  function sendImage(res, bytes, cacheControl, etag = null) {
    res.set('Content-Type', 'image/webp');
    res.set('Cache-Control', cacheControl);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('X-Robots-Tag', 'noindex, noimageindex');
    res.set('Content-Disposition', 'inline');
    if (etag) res.set('ETag', etag);
    res.send(bytes);
  }

  app.get('/api/sketchbook/img/:imageId/:variant', route(async (req, res) => {
    limit(`msb-img:${clientIp(req)}`, 1500, MIN);
    const { imageId, variant } = req.params;
    // Only the checked copy and the thumbnail are public; the 2048 px copy is a 404 here (V2-S1).
    if (!IMAGE_ID_RE.test(String(imageId)) || !PUBLIC_VARIANTS.includes(variant)) fail(404, 'not_found');
    const found = store.lookupImage(imageId);
    if (!found || !pageIsLive(found.book, found.page, ctx)) fail(404, 'not_found');
    const etag = `"${imageId}-${variant}"`;
    if (req.get('if-none-match') === etag) {
      res.set('Cache-Control', 'private, no-cache');
      res.set('ETag', etag);
      return res.status(304).end();
    }
    const bytes = store.readImage(imageId, variant);
    if (!bytes) fail(404, 'not_found');
    return sendImage(res, bytes, 'private, no-cache', etag);
  }));

  const reportReason = (value) => (typeof value === 'string'
    ? [...value].map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch)).join('').trim().slice(0, 200) : '');

  app.post('/api/sketchbook/u/:handle/pages/:pageId/report', json, route(async (req, res) => {
    const ip = clientIp(req);
    const book = visibleBook(req.params.handle);
    if (!book || !PAGE_ID_RE.test(String(req.params.pageId))) fail(404, 'not_found');
    const page = book.pages.find((p) => p.id === req.params.pageId);
    if (!page || !pageIsLive(book, page, ctx)) fail(404, 'not_found');
    limit(`msb-report:${ip}`, 5, 10 * MIN);
    const hash = store.reporterHash('msb-report', ip, page.id);
    const t = now();
    const reporters = {};
    for (const [h, at] of Object.entries(page.moderation.reporters || {})) if (t - at < REPORTER_TTL_MS) reporters[h] = at;
    if (reporters[hash]) return res.json({ ok: true });
    reporters[hash] = t;
    const kept = Object.entries(reporters).sort((a, b) => b[1] - a[1]).slice(0, 50);
    page.moderation.reporters = Object.fromEntries(kept);
    const recent = kept.filter(([, at]) => t - at < HOLD_WINDOW_MS).length;
    const hold = recent >= HOLD_REPORTERS && !page.moderation.held;
    if (hold) { page.moderation.held = true; page.moderation.at = t; }
    store.save(book);
    const report = fileReport({
      room: '@SKETCHBOOK', reason: `[sketchbook:${page.id}] ${reportReason(req.body?.reason)}`.trim(),
      reporterName: 'Anonymous', source: 'user', ...(hold || page.moderation.held ? { urgent: true } : {}),
    });
    const bytes = store.readImage(page.image.id, CHECKED_VARIANT);
    try { await annotateReport(report, { sketchbook: { pageId: page.id }, evidenceBytes: bytes }); } catch (error) {
      log.warn?.(`[sketchbook] report evidence failed: ${error?.code || 'error'}`);
    }
    return res.json({ ok: true });
  }));

  app.post('/api/sketchbook/u/:handle/report', json, route(async (req, res) => {
    const ip = clientIp(req);
    const book = visibleBook(req.params.handle);
    if (!book) fail(404, 'not_found');
    limit(`msb-report:${ip}`, 5, 10 * MIN);
    const hash = store.reporterHash('msb-report', ip, book.bookId);
    const t = now();
    const reporters = {};
    for (const [h, at] of Object.entries(book.reporters || {})) if (t - at < REPORTER_TTL_MS) reporters[h] = at;
    if (reporters[hash]) return res.json({ ok: true });
    reporters[hash] = t;
    book.reporters = Object.fromEntries(Object.entries(reporters).sort((a, b) => b[1] - a[1]).slice(0, 50));
    store.save(book);
    const report = fileReport({
      room: '@SKETCHBOOK', reason: `[sketchbook-book:${book.bookId}] ${reportReason(req.body?.reason)}`.trim(),
      reporterName: 'Anonymous', source: 'user',
    });
    try { await annotateReport(report, { sketchbook: { bookId: book.bookId } }); } catch { /* the report is filed */ }
    return res.json({ ok: true });
  }));

  // ---- The link-preview card (11.1) ----
  const cardCache = new Map(); // cover imageId -> JPEG (a small LRU)
  const cardInflight = new Map();
  app.get('/sketchbook-card/:file', route(async (req, res) => {
    const notFound = () => res.status(404).json({ error: 'not_found' });
    if (!enabled) return notFound();
    const m = CARD_FILE.exec(String(req.params.file || ''));
    if (!m) return notFound();
    if (!rateOk(`msb-card:${clientIp(req)}`, 120, MIN)) return res.status(429).json({ error: 'slow_down' });
    const cover = () => {
      const book = visibleBook(m[1]);
      return book ? livePages(book, ctx)[0]?.page || null : null;
    };
    const page = cover();
    if (!page) return notFound();
    const id = page.image.id;
    let card = cardCache.get(id);
    if (!card) {
      let pending = cardInflight.get(id);
      if (!pending) {
        pending = (async () => {
          const bytes = store.readImage(id, CHECKED_VARIANT);
          return bytes ? renderWallCard(bytes) : null;
        })().finally(() => cardInflight.delete(id));
        cardInflight.set(id, pending);
      }
      try { card = await pending; } catch { card = null; }
      if (card) {
        cardCache.set(id, card);
        while (cardCache.size > 32) cardCache.delete(cardCache.keys().next().value);
      }
    }
    // Withdrawn while the card was being made: nothing is served.
    if (!card || cover()?.image.id !== id) return notFound();
    cardCache.delete(id);
    cardCache.set(id, card);
    res.set('Content-Type', 'image/jpeg');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, noimageindex');
    return res.send(card);
  }));

  // ---- Admin (9.2, 9.3) ----
  const adminLog = (action, id) => log.log?.(`[sketchbook-admin] ${action} ${id}`);
  const adminPage = (id) => {
    if (!PAGE_ID_RE.test(String(id || ''))) fail(404, 'not_found');
    const found = store.lookupPage(id);
    if (!found) fail(404, 'not_found');
    return found;
  };
  const adminNote = (body) => (typeof body?.note === 'string' ? body.note.slice(0, 200) : '');

  app.get('/api/admin/sketchbook/pages', route(async (req, res) => {
    const state = ['held', 'hidden', 'blocked', 'live'].includes(req.query.state) ? req.query.state : 'held';
    const offset = Math.max(0, Math.min(100000, Number.parseInt(req.query.offset, 10) || 0));
    const size = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
    const out = [];
    for (const book of store.allBooks()) {
      for (const page of book.pages) {
        const keep = state === 'held' ? page.moderation.held
          : state === 'hidden' ? page.moderation.hidden || book.hidden
            : state === 'blocked' ? (page.check.state === 'blocked' || Boolean(imageBlockOf(book, page)))
              : pageIsLive(book, page, ctx);
        if (keep) out.push(adminPageView(book, page, ctx));
      }
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    res.json({ pages: out.slice(offset, offset + size), total: out.length });
  }));

  app.get('/api/admin/sketchbook/pages/:id', route(async (req, res) => {
    const { book, page } = adminPage(req.params.id);
    res.json({ page: adminPageView(book, page, ctx) });
  }));

  app.get('/api/admin/sketchbook/pages/:id/image', route(async (req, res) => {
    const { page } = adminPage(req.params.id);
    const variant = VARIANTS.includes(req.query.v) ? req.query.v : 'view';
    const bytes = store.readImage(page.image.id, variant);
    if (!bytes) fail(404, 'not_found');
    sendImage(res, bytes, 'private, no-store');
  }));

  app.post('/api/admin/sketchbook/pages/:id/:action', json, route(async (req, res) => {
    const action = req.params.action;
    if (!['hide', 'restore', 'approve'].includes(action)) fail(404, 'not_found');
    const { book, page } = adminPage(req.params.id);
    adminNote(req.body);
    const t = now();
    if (action === 'hide') {
      page.moderation.hidden = true;
      page.moderation.at = t;
    } else if (action === 'restore') {
      page.moderation.hidden = false;
      page.moderation.held = false;
      page.moderation.reporters = {};
      page.moderation.at = t;
    } else {
      page.check = { ...page.check, state: 'passed', key: currentCheckKey(page), reason: null, category: 'none', by: 'admin', at: t, retryAt: null, tries: 0, firstAt: null };
      delete book.blockedImages[page.image.sha256];
    }
    store.save(book);
    if (action === 'hide') cardCache.delete(page.image.id);
    adminLog(action, page.id);
    res.json({ ok: true, page: adminPageView(book, page, ctx) });
  }));

  app.post('/api/admin/sketchbook/books/:handle/:action', json, route(async (req, res) => {
    const action = req.params.action;
    if (!['hide', 'restore'].includes(action)) fail(404, 'not_found');
    const handle = String(req.params.handle || '').toLowerCase();
    if (!HANDLE_RE.test(handle)) fail(404, 'not_found');
    const book = store.lookupHandle(handle);
    if (!book) fail(404, 'not_found');
    book.hidden = action === 'hide';
    store.save(book);
    adminLog(`book-${action}`, book.bookId);
    res.json({ ok: true });
  }));

  const adminBook = (bookId) => {
    if (!BOOK_ID_RE.test(String(bookId || ''))) fail(404, 'not_found');
    const book = store.lookupBookId(bookId);
    if (!book) fail(404, 'not_found');
    return book;
  };
  app.get('/api/admin/sketchbook/books/by-id/:bookId', route(async (req, res) => {
    const book = adminBook(req.params.bookId);
    res.json({
      book: {
        bookId: book.bookId, handle: book.handle, title: book.title, hidden: book.hidden,
        nameCheck: { state: book.nameCheck.state, category: book.nameCheck.category, model: book.nameCheck.model },
        livePages: livePages(book, ctx).length, userKey: userKeyFor(book.profileId),
      },
    });
  }));
  app.post('/api/admin/sketchbook/books/by-id/:bookId/reset-name', json, route(async (req, res) => {
    const book = adminBook(req.params.bookId);
    adminNote(req.body);
    store.resetHandle(book);
    adminLog('reset-name', book.bookId);
    res.json({ ok: true });
  }));
  app.post('/api/admin/sketchbook/books/by-id/:bookId/:action', json, route(async (req, res) => {
    const action = req.params.action;
    if (!['hide', 'restore'].includes(action)) fail(404, 'not_found');
    const book = adminBook(req.params.bookId);
    book.hidden = action === 'hide';
    store.save(book);
    adminLog(`book-${action}`, book.bookId);
    res.json({ ok: true });
  }));

  app.get('/api/admin/sketchbook/check', route(async (_req, res) => {
    res.json(check.state());
  }));

  // ---- What server.js uses ----
  function seoFor(handle) {
    if (!enabled || !handle) return null;
    const book = visibleBook(handle);
    if (!book) return null;
    return { title: book.title || `${book.handle}'s sketchbook`, pages: livePages(book, ctx).length };
  }

  // Account erasure (15.5): queued checks and the ledger row, every file, the book and its
  // index entries, the handle into quarantine, the card cache, and the report evidence.
  // Throws when something may remain; every step is idempotent.
  function scrub(profileId) {
    let pageIds = [];
    let imageIds = [];
    try {
      const book = store.forProfile(profileId);
      pageIds = book ? book.pages.map((p) => p.id) : [];
      imageIds = book ? book.pages.map((p) => p.image.id) : [];
    } catch { /* an unreadable file: the store removes it below */ }
    check.scrub(profileId);
    const result = store.scrub(profileId);
    for (const id of imageIds) cardCache.delete(id);
    const ids = new Set([...pageIds, ...result.pageIds]);
    dropEvidenceForPages(ids);
    return { pages: ids.size, files: result.files };
  }

  return { seoFor, scrub, ctx };
}
