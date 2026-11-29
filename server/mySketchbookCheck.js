// My Sketchbook: the automated check, service half (docs/specs/sketchbook.md 7.1, 7.2, 7.6, 7.7, 7.8).
//
// One FIFO queue, one check at a time, for page checks (the view image + title + caption)
// and name checks (handle + book title). Results are written back into the book through
// the store, and only when the job's key is still the page's (or book's) current key.
// Fails closed everywhere: no key, no budget, a provider error or an unclear reply all
// leave the page "waiting for the check" (unavailable), never public.
//
// Ledger (DATA_DIR/.my-sketchbooks/check-ledger.json, 0600), the aiBuddyStore accounting:
// integer micro-dollars, a reservation before every provider call, the reported cost
// after (the whole reservation when the cost is unknown), and reservations a crashed
// process left behind are charged at load. No profile id, handle, text or image is stored.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CHECKED_VARIANT, IMAGE_BLOCK_CATEGORIES, SEVERE_CATEGORIES, currentCheckKey, currentNameKey, imageBlockOf, publicReason,
} from './mySketchbook.js';
import { DEFAULT_SKETCHBOOK_CHECK_MODEL, DEFAULT_SKETCHBOOK_SECOND_MODEL, runCheck } from './mySketchbookCheckProvider.js';

export const RESERVE_MICRO_USD = 4000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const RETRY_STEPS_MS = Object.freeze([5 * MINUTE, 30 * MINUTE, 2 * HOUR, 12 * HOUR]);
export const RETRY_WINDOW_MS = 7 * DAY;

// When to try an unavailable check again: 5 min, 30 min, 2 h, 12 h, then every 24 h,
// up to 7 days after the first try; null after that (the owner presses "Try again").
export function retryAt(tries, firstAt, nowMs) {
  const delay = tries >= 1 && tries <= RETRY_STEPS_MS.length ? RETRY_STEPS_MS[tries - 1] : DAY;
  const at = nowMs + delay;
  return at - (firstAt || nowMs) > RETRY_WINDOW_MS ? null : at;
}

const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const accountKey = (profileId) => createHash('sha256').update(`msb-check:${profileId}`).digest('hex');
const nextMonthStart = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, 0, 5); };
const nextDayStart = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 5); };

function readEnv(env) {
  const key = typeof env.SKETCHBOOK_CHECK_OPENROUTER_API_KEY === 'string' ? env.SKETCHBOOK_CHECK_OPENROUTER_API_KEY.trim() : '';
  const first = (env.SKETCHBOOK_CHECK_MODEL || '').trim() || DEFAULT_SKETCHBOOK_CHECK_MODEL;
  const secondRaw = env.SKETCHBOOK_CHECK_SECOND_MODEL;
  const second = secondRaw === undefined ? DEFAULT_SKETCHBOOK_SECOND_MODEL : String(secondRaw).trim();
  const usd = Number(env.SKETCHBOOK_CHECK_MONTHLY_USD);
  const perDay = Number(env.SKETCHBOOK_CHECK_PER_ACCOUNT_DAY);
  const reserve = Number(env.SKETCHBOOK_CHECK_RESERVE_MICRO_USD);
  return {
    apiKey: key,
    models: second ? [first, second] : [first],
    capMicroUsd: Math.round((Number.isFinite(usd) && usd >= 0 && env.SKETCHBOOK_CHECK_MONTHLY_USD !== '' && env.SKETCHBOOK_CHECK_MONTHLY_USD != null ? usd : 5) * 1e6),
    perAccountDay: Number.isSafeInteger(perDay) && perDay > 0 ? perDay : 40,
    reserve: Number.isSafeInteger(reserve) && reserve > 0 ? reserve : RESERVE_MICRO_USD,
    sendJpeg: env.SKETCHBOOK_CHECK_SEND_JPEG === 'true',
  };
}

// store: the mySketchbookStore. readView(imageId) -> Buffer of the view variant.
// toJpeg(buffer) -> Promise<Buffer> (only with SKETCHBOOK_CHECK_SEND_JPEG=true).
// onSevereBlock({ book, page, category }) files the urgent report (7.4).
export function createMySketchbookCheck({
  dataDir, env = process.env, fetchImpl = fetch, now = Date.now, store, log = console,
  readView = null, toJpeg = null, onSevereBlock = () => {}, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  const cfg = readEnv(env);
  const configured = Boolean(cfg.apiKey);
  const ledgerFile = join(dataDir, '.my-sketchbooks', 'check-ledger.json');

  // ---- Ledger ----
  let ledger = { version: 1, months: {}, accounts: {} };
  try {
    const parsed = JSON.parse(readFileSync(ledgerFile, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      ledger = { version: 1, months: parsed.months && typeof parsed.months === 'object' ? parsed.months : {}, accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {} };
    }
  } catch { /* first run */ }
  let leftover = false;
  for (const month of Object.values(ledger.months)) {
    if (Number(month.reserved) > 0) { month.spent = (Number(month.spent) || 0) + Number(month.reserved); month.reserved = 0; leftover = true; }
  }
  const persist = () => {
    try {
      writeFileSync(`${ledgerFile}.tmp`, JSON.stringify(ledger), { mode: 0o600 });
      renameSync(`${ledgerFile}.tmp`, ledgerFile);
      return true;
    } catch (error) {
      log.warn?.(`[sketchbook-check] ledger not saved: ${error?.code || 'error'}`);
      return false;
    }
  };
  if (leftover) persist();
  const monthRow = () => {
    const key = monthOf(now());
    if (!ledger.months[key]) ledger.months[key] = { spent: 0, reserved: 0, checks: 0, passed: 0, blocked: 0, unavailable: 0 };
    return ledger.months[key];
  };
  let warnedDay = '';
  function reserve() {
    const month = monthRow();
    if (month.spent + month.reserved + cfg.reserve > cfg.capMicroUsd) return false;
    month.reserved += cfg.reserve;
    persist();
    if ((month.spent + month.reserved) > cfg.capMicroUsd * 0.8 && warnedDay !== dayOf(now())) {
      warnedDay = dayOf(now());
      log.warn?.('[sketchbook-check] over 80% of the monthly budget');
    }
    return true;
  }
  function charge(cost) {
    const month = monthRow();
    month.reserved = Math.max(0, month.reserved - cfg.reserve);
    month.spent += Number.isSafeInteger(cost) && cost >= 0 ? cost : cfg.reserve;
    persist();
  }
  // The per-account daily cap: true when this account may start another check today.
  function accountAllows(profileId) {
    const row = ledger.accounts[accountKey(profileId)];
    return !row || row.day !== dayOf(now()) || row.checks < cfg.perAccountDay;
  }
  function countAccount(profileId) {
    const key = accountKey(profileId);
    const row = ledger.accounts[key];
    ledger.accounts[key] = row && row.day === dayOf(now()) ? { day: row.day, checks: row.checks + 1 } : { day: dayOf(now()), checks: 1 };
    persist();
  }

  // ---- Queue ----
  const queue = []; // { type: 'page'|'name', ownerKey, pageId?, key, countDaily }
  const timers = new Map(); // job id -> timer
  const scheduledJobs = new Map(); // job id -> job, for every timer (erasure finds an account's timers)
  let running = false;
  let stopped = false;
  const jobId = (job) => (job.type === 'page' ? `p:${job.pageId}` : `n:${job.ownerKey}`);

  function push(job) {
    if (stopped) return;
    const id = jobId(job);
    const timer = timers.get(id);
    if (timer) { clearTimer(timer); timers.delete(id); scheduledJobs.delete(id); }
    const at = queue.findIndex((q) => jobId(q) === id);
    if (at >= 0) queue.splice(at, 1);
    queue.push(job);
    pump();
  }
  function schedule(job, atMs) {
    if (stopped || !Number.isFinite(atMs)) return;
    const id = jobId(job);
    const old = timers.get(id);
    if (old) clearTimer(old);
    const timer = setTimer(() => { timers.delete(id); scheduledJobs.delete(id); push(job); }, Math.max(0, atMs - now()));
    timer?.unref?.();
    timers.set(id, timer);
    scheduledJobs.set(id, job);
  }

  async function pump() {
    if (running || stopped) return;
    running = true;
    try {
      while (queue.length && !stopped) {
        const job = queue.shift();
        try {
          if (job.type === 'page') await runPage(job);
          else await runName(job);
        } catch (error) {
          log.warn?.(`[sketchbook-check] job failed: ${error?.code || error?.message || 'error'}`);
        }
      }
    } finally {
      running = false;
    }
  }

  const tallies = (state) => {
    const month = monthRow();
    month.checks += 1;
    if (state === 'passed') month.passed += 1;
    else if (state === 'blocked') month.blocked += 1;
    else month.unavailable += 1;
    persist();
  };

  function unavailableFields(prior, reason) {
    const t = now();
    const tries = (prior.tries || 0) + 1;
    const firstAt = prior.firstAt || t;
    let at = null;
    if (reason === 'budget') at = nextMonthStart(t);
    else if (reason === 'daily') at = nextDayStart(t);
    else if (reason === 'provider') at = retryAt(tries, firstAt, t);
    return { state: 'unavailable', reason: reason === 'daily' ? 'budget' : reason, tries, firstAt, retryAt: at, at: t };
  }

  // ---- Page jobs ----
  function currentPage(job) {
    let book = null;
    try { book = store.get(job.ownerKey); } catch { return null; }
    const page = book?.pages.find((p) => p.id === job.pageId);
    if (!book || !page) return null;
    // 'unavailable' too: a scheduled retry runs on the same key.
    if (page.visibility !== 'public' || !['pending', 'unavailable'].includes(page.check.state) || page.check.key !== job.key || currentCheckKey(page) !== job.key) return null;
    return { book, page };
  }

  async function runPage(job) {
    const found = currentPage(job);
    if (!found) return; // deleted, made private, edited, or the account was erased while queued
    if (!configured) return finishPage(job, { state: 'unavailable', reason: 'off' });
    const { book, page } = found;
    if (job.countDaily && !accountAllows(book.profileId)) return finishPage(job, { state: 'unavailable', reason: 'daily' });
    if (job.countDaily) countAccount(book.profileId);
    let bytes = null;
    try { bytes = readView ? readView(page.image.id) : store.readImage(page.image.id, CHECKED_VARIANT); } catch { bytes = null; }
    if (!bytes) return finishPage(job, { state: 'unavailable', reason: 'provider' });
    let imageDataUrl;
    try {
      imageDataUrl = cfg.sendJpeg && toJpeg
        ? `data:image/jpeg;base64,${(await toJpeg(bytes)).toString('base64')}`
        : `data:image/webp;base64,${bytes.toString('base64')}`;
    } catch {
      return finishPage(job, { state: 'unavailable', reason: 'provider' });
    }
    const result = await runCheck({ kind: 'page', imageDataUrl, title: page.title, caption: page.caption }, {
      apiKey: cfg.apiKey, models: cfg.models, fetchImpl,
      beforeCall: () => reserve(),
      onUsage: (_model, cost) => charge(cost),
    });
    return finishPage(job, result);
  }

  // A reviewer that answered "allow" with a block category (V1-S1): only the model and the
  // category are logged, never the picture, the text or who it belongs to.
  function noteContradictions(kind, result) {
    for (const review of result?.reviews || []) {
      if (review?.contradictory) log.warn?.(`[sketchbook-check] contradictory ${kind} reply from ${review.model}: allow with category ${review.contradictory} (kept private, retried)`);
    }
  }

  function finishPage(job, result) {
    noteContradictions('page', result);
    const found = currentPage(job);
    if (!found) return; // a stale key: the result is dropped
    const { book, page } = found;
    const t = now();
    const prior = page.check;
    if (result.state === 'passed') {
      page.check = { ...prior, state: 'passed', key: job.key, reason: null, category: 'none', by: 'check', model: result.model || null, at: t, tries: 0, retryAt: null, firstAt: null };
    } else if (result.state === 'blocked') {
      const category = result.category || 'other';
      page.check = { ...prior, state: 'blocked', key: job.key, reason: publicReason(category), category, by: 'check', model: result.model || null, at: t, retryAt: null };
      if (IMAGE_BLOCK_CATEGORIES.includes(category)) book.blockedImages[page.image.sha256] = category;
      if (SEVERE_CATEGORIES.includes(category) && prior.reportedKey !== job.key) {
        page.check.reportedKey = job.key;
        try { onSevereBlock({ book, page, category }); } catch { /* the block stands either way */ }
      }
    } else {
      page.check = { ...prior, ...unavailableFields(prior, result.reason || 'provider'), key: job.key, category: null, by: null, model: result.model || null };
    }
    if (result.state !== 'unavailable' || result.reason !== 'off') tallies(result.state);
    store.save(book);
    if (page.check.state === 'unavailable' && page.check.retryAt) schedule(job, page.check.retryAt);
  }

  // ---- Name jobs ----
  function currentName(job) {
    let book = null;
    try { book = store.get(job.ownerKey); } catch { return null; }
    if (!book || !book.handle) return null;
    if (!['pending', 'unavailable'].includes(book.nameCheck.state) || book.nameCheck.key !== job.key || currentNameKey(book) !== job.key) return null;
    return book;
  }

  async function runName(job) {
    const book = currentName(job);
    if (!book) return;
    if (!configured) return finishName(job, { state: 'unavailable', reason: 'off' });
    if (job.countDaily && !accountAllows(book.profileId)) return finishName(job, { state: 'unavailable', reason: 'daily' });
    if (job.countDaily) countAccount(book.profileId);
    const result = await runCheck({ kind: 'name', handle: book.handle, title: book.title }, {
      apiKey: cfg.apiKey, models: cfg.models, fetchImpl,
      beforeCall: () => reserve(),
      onUsage: (_model, cost) => charge(cost),
    });
    return finishName(job, result);
  }

  function finishName(job, result) {
    noteContradictions('name', result);
    const book = currentName(job);
    if (!book) return;
    const t = now();
    const prior = book.nameCheck;
    if (result.state === 'passed') {
      book.nameCheck = { ...prior, state: 'passed', key: job.key, reason: null, category: 'none', model: result.model || null, at: t, tries: 0, retryAt: null, firstAt: null };
    } else if (result.state === 'blocked') {
      const category = result.category || 'other';
      book.nameCheck = { ...prior, state: 'blocked', key: job.key, reason: publicReason(category), category, model: result.model || null, at: t, retryAt: null };
      book.blockedNames[job.key] = category;
    } else {
      book.nameCheck = { ...prior, ...unavailableFields(prior, result.reason || 'provider'), key: job.key, category: null, model: result.model || null };
    }
    if (result.state !== 'unavailable' || result.reason !== 'off') tallies(result.state);
    store.save(book);
    if (book.nameCheck.state === 'unavailable' && book.nameCheck.retryAt) schedule(job, book.nameCheck.retryAt);
  }

  // ---- Public surface ----

  // Ask for a page check of the page's CURRENT key (the caller saved the book with
  // visibility 'public'). Sets the page's check state and saves the book.
  // -> the page's new check state ('passed' when this key already passed).
  function enqueuePage(book, page, { countDaily = true } = {}) {
    const key = currentCheckKey(page);
    const ownerKey = store.ownerKeyFor(book.profileId);
    if (page.check.key === key && (page.check.state === 'passed' || page.check.state === 'blocked')) return page.check.state;
    const imageBlock = imageBlockOf(book, page);
    if (imageBlock) {
      page.check = { ...page.check, state: 'blocked', key, reason: publicReason(imageBlock), category: imageBlock, by: 'check', at: now(), retryAt: null };
      store.save(book);
      return 'blocked';
    }
    if (!configured) {
      page.check = { ...page.check, state: 'unavailable', key, reason: 'off', retryAt: null };
      store.save(book);
      return 'unavailable';
    }
    // Already waiting for a scheduled retry of this exact key: switching the page off and on
    // again does not jump the queue (or the per-account cap); the retry runs on time.
    if (page.check.key === key && page.check.state === 'unavailable' && page.check.reason === 'provider'
        && Number(page.check.retryAt) > now() && timers.has(`p:${page.id}`)) return 'unavailable';
    page.check = { ...page.check, state: 'pending', key, reason: null, category: null, retryAt: null, tries: page.check.key === key ? page.check.tries : 0, firstAt: page.check.key === key ? page.check.firstAt : null };
    store.save(book);
    push({ type: 'page', ownerKey, pageId: page.id, key, countDaily });
    return 'pending';
  }

  // Ask for a name check of the book's CURRENT key, unless it already has a verdict.
  function enqueueName(book, { countDaily = true } = {}) {
    if (!book.handle) return 'none';
    const key = currentNameKey(book);
    const c = book.nameCheck;
    if (c.key === key && (c.state === 'passed' || c.state === 'blocked' || c.state === 'pending')) {
      if (c.state === 'pending') push({ type: 'name', ownerKey: store.ownerKeyFor(book.profileId), key, countDaily: false });
      return c.state;
    }
    if (book.blockedNames[key]) {
      book.nameCheck = { ...c, state: 'blocked', key, reason: publicReason(book.blockedNames[key]), category: book.blockedNames[key], at: now(), retryAt: null };
      store.save(book);
      return 'blocked';
    }
    if (!configured) {
      book.nameCheck = { ...c, state: 'unavailable', key, reason: 'off', retryAt: null };
      store.save(book);
      return 'unavailable';
    }
    book.nameCheck = { ...c, state: 'pending', key, reason: null, category: null, retryAt: null, tries: c.key === key ? c.tries : 0, firstAt: c.key === key ? c.firstAt : null };
    store.save(book);
    push({ type: 'name', ownerKey: store.ownerKeyFor(book.profileId), key, countDaily });
    return 'pending';
  }

  // "Try again" on an unavailable page (the route enforces retryAt and its own rate).
  function recheckPage(book, page) {
    page.check = { ...page.check, state: 'none' };
    return enqueuePage(book, page, { countDaily: true });
  }

  // Boot: re-queue pending checks, schedule unavailable ones, and re-check public pages
  // and names whose stored key is from an older rules version (7.6).
  function resumePending() {
    if (stopped) return { pages: 0, names: 0 };
    let pages = 0;
    let names = 0;
    for (const book of store.allBooks()) {
      const ownerKey = store.ownerKeyFor(book.profileId);
      let changed = false;
      for (const page of book.pages) {
        const key = currentCheckKey(page);
        if (page.visibility !== 'public') continue;
        if (page.check.state === 'pending') {
          if (page.check.key !== key) { page.check = { ...page.check, key }; changed = true; }
          if (configured) { queue.push({ type: 'page', ownerKey, pageId: page.id, key, countDaily: false }); pages += 1; }
        } else if (page.check.state === 'unavailable' && page.check.key === key) {
          if (!configured) continue;
          if (page.check.reason === 'budget' || page.check.reason === 'off') { page.check = { ...page.check, state: 'pending' }; changed = true; queue.push({ type: 'page', ownerKey, pageId: page.id, key, countDaily: false }); pages += 1; }
          else if (page.check.retryAt) schedule({ type: 'page', ownerKey, pageId: page.id, key, countDaily: false }, page.check.retryAt);
        } else if (page.check.state === 'passed' && page.check.key !== key && page.check.by !== 'admin') {
          // A rules version bump: shown as pending until the new rules pass it.
          if (!configured) continue;
          page.check = { ...page.check, state: 'pending', key };
          changed = true;
          queue.push({ type: 'page', ownerKey, pageId: page.id, key, countDaily: false });
          pages += 1;
        }
      }
      if (book.handle && configured) {
        const key = currentNameKey(book);
        const c = book.nameCheck;
        if (c.state === 'pending') {
          if (c.key !== key) { book.nameCheck = { ...c, key }; changed = true; }
          queue.push({ type: 'name', ownerKey, key, countDaily: false });
          names += 1;
        } else if (c.state === 'unavailable' && c.key === key) {
          if (c.reason === 'budget' || c.reason === 'off') { book.nameCheck = { ...c, state: 'pending' }; changed = true; queue.push({ type: 'name', ownerKey, key, countDaily: false }); names += 1; }
          else if (c.retryAt) schedule({ type: 'name', ownerKey, key, countDaily: false }, c.retryAt);
        } else if (c.state === 'passed' && c.key !== key && book.consent) {
          book.nameCheck = { ...c, state: 'pending', key };
          changed = true;
          queue.push({ type: 'name', ownerKey, key, countDaily: false });
          names += 1;
        }
      }
      if (changed) store.save(book);
    }
    pump();
    return { pages, names };
  }

  function state() {
    const month = monthRow();
    return {
      configured,
      models: cfg.models,
      month: { spentMicroUsd: month.spent, capMicroUsd: cfg.capMicroUsd },
      totals: { checks: month.checks, passed: month.passed, blocked: month.blocked, unavailable: month.unavailable },
      queue: queue.length + (running ? 1 : 0),
      scheduled: timers.size,
    };
  }

  // Account erasure (15.5 step 2): the ledger row, queued jobs and timers. Throws when the row may remain.
  function scrub(profileId) {
    const ownerKey = store.ownerKeyFor(profileId);
    for (let i = queue.length - 1; i >= 0; i -= 1) if (queue[i].ownerKey === ownerKey) queue.splice(i, 1);
    for (const [id, job] of [...scheduledJobs]) {
      if (job.ownerKey !== ownerKey) continue;
      clearTimer(timers.get(id));
      timers.delete(id);
      scheduledJobs.delete(id);
    }
    const key = accountKey(profileId);
    if (ledger.accounts[key]) {
      delete ledger.accounts[key];
      if (!persist()) throw new Error('ledger');
    }
  }
  function stop() {
    stopped = true;
    for (const timer of timers.values()) clearTimer(timer);
    timers.clear();
    scheduledJobs.clear();
    queue.length = 0;
  }

  // Wait until the queue is empty (tests).
  async function idle(timeoutMs = 10_000) {
    const end = Date.now() + timeoutMs;
    while ((queue.length || running) && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  }

  return {
    configured, models: cfg.models,
    enqueuePage, enqueueName, recheckPage, resumePending, state, scrub, stop, idle,
    _ledger: () => ledger, _queued: (ownerKey) => queue.filter((q) => q.ownerKey === ownerKey).length + [...scheduledJobs.values()].filter((j) => j.ownerKey === ownerKey).length,
  };
}
