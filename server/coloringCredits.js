// Coloring-page credits: the per-account ledger and the site-wide spend meter.
//
// One credit makes one delivered AI coloring page. A credit is held when a page
// starts and only taken when the page is delivered; every other outcome (a
// safety refusal, a render that is not clean line art, a provider error, the
// owner leaving the room, a restart in the middle) gives it back.
//
// Ledger: one small JSON file per account, DATA_DIR/.coloring-credits/
// <sha256(profileId)>.json (folder 0700, files 0600), written tmp + fsync +
// rename. Integers only. `balance` excludes held credits. Grants are keyed by
// sha256(PaymentIntent id); no raw Stripe id, card data, email or description
// text is ever written. A file that does not parse exactly is `unavailable`
// for that account and is never overwritten by a fresh empty account; erasure
// still unlinks it.
//
// Invariants:
// 1. Every check-and-change is one synchronous call, so parallel requests can
//    never overdraw (Node runs a route's synchronous code without interleaving).
// 2. A change is made on a copy; the cached account is replaced only after the
//    file write succeeded.
// 3. Every hold this process creates sits in `inflight` until its settle is
//    attempted. A hold found on load that is not in `inflight` was left by a
//    crash (or by a settle whose write failed) and is settled through
//    `statusOf(pageId)`: a delivered page is charged, anything else is given
//    back as `interrupted`. An LRU eviction mid-request therefore never
//    "repairs" a live hold.
// 4. A settle on an erased account writes nothing and creates no file.
// 5. Refunds and disputes are reconciled from Stripe's cumulative amounts, so
//    replays and out-of-order events converge (see syncPayment).
// 6. The balance can only go below zero through a reversal; spending needs a
//    balance of at least 1, and a new pack pays the debt first.
//
// Site usage: DATA_DIR/.coloring-usage.json keeps 62 days of model spend
// (credit and Jam Pass sums kept apart), attempts, pages and not-charged
// reasons. It holds no owner, room or page id, so erasure has nothing to do
// there. A failed write keeps the change in memory and never blocks a page.
import { createHash } from 'node:crypto';
import {
  accessSync, closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  CREDIT_LIMITS, HISTORY_KINDS, HOLD_CAUSES, NOT_CHARGED_REASONS, SAFETY_REASONS,
} from '../src/data/coloringCredits.js';

const OWNER = /^[0-9a-f]{64}$/;
const OWNER_PREFIX = /^[0-9a-f]{12,64}$/;
const PAGE = /^ai_[0-9a-f]{24}$/;
const PACK_ID = /^[a-z0-9_]{1,24}$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const HISTORY_SET = new Set(HISTORY_KINDS);
const REASON_SET = new Set(NOT_CHARGED_REASONS);
const SAFETY_SET = new Set(SAFETY_REASONS);
// Dispute states that hold back the rest of a pack. `won`, `warning_closed`
// and `prevented` (and no dispute) give it back.
const DISPUTE_HOLDS = new Set(['warning_needs_response', 'warning_under_review', 'needs_response', 'under_review', 'lost']);
// What the routes answer for each credits state.
const CHECK_STATUS = Object.freeze({ no_credits: 402, cooling_off: 429, daily_limit: 429, review_hold: 423, unavailable: 503 });
const SKIP = Symbol('no change');
const TOTALS_TTL_MS = 60_000;

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const nextUtcMidnight = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};
const monthStartOf = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
const reject = (status, code) => Object.assign(new Error(code), { status, code });
const int = (n) => Number.isSafeInteger(n);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const plain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const idString = (v) => typeof v === 'string' && v.length > 0 && v.length <= 255;
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);

export const creditCheckStatus = (code) => CHECK_STATUS[code] || 503;

// COLORING_CREDITS_GLOBAL_DAILY_USD in micro-dollars: the most a UTC day of
// credit-funded generation may cost. Unset or not a plain amount keeps the
// default $20; 0 stops credit spending.
export const DEFAULT_CREDITS_DAILY_USD = 20;
export function dailyCeilingMicroUsd(value) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  const usd = /^\d{1,6}(?:\.\d{1,6})?$/.test(text) ? Number(text) : DEFAULT_CREDITS_DAILY_USD;
  return Math.round(usd * 1_000_000);
}

function emptyAccount() {
  return {
    v: 1, balance: 0, holds: {}, grants: {},
    life: { bought: 0, used: 0, returned: 0, reversed: 0, gifted: 0 },
    day: '', dayAttempts: 0, dayRefusals: 0, dayMisses: 0,
    refusals: [], hold: null, purchaseLock: null, history: [],
  };
}

// ---- Parsing: rebuild from known fields only; anything off is malformed (null).

function parseHold(hold) {
  if (hold === null || hold === undefined) return null;
  if (!plain(hold)) return undefined;
  if (hold.kind === 'cooling_off' && int(hold.until)) {
    // A hold written without a cause reads as the safety-refusal one.
    const cause = hold.cause === undefined ? 'refusals' : hold.cause;
    return HOLD_CAUSES.includes(cause) ? { kind: 'cooling_off', until: hold.until, cause } : undefined;
  }
  if (hold.kind === 'review' && int(hold.since)) return { kind: 'review', since: hold.since };
  return undefined;
}

function parseRow(row) {
  if (!plain(row) || !int(row.at) || !HISTORY_SET.has(row.kind) || !int(row.delta) || !int(row.balance)) return null;
  const out = { at: row.at, kind: row.kind, delta: row.delta, balance: row.balance };
  if (row.page !== undefined) {
    if (row.page !== null && !(typeof row.page === 'string' && PAGE.test(row.page))) return null;
    out.page = row.page;
  }
  if (row.reason !== undefined) {
    if (!REASON_SET.has(row.reason)) return null;
    out.reason = row.reason;
  }
  if (row.pack !== undefined) {
    if (typeof row.pack !== 'string' || !PACK_ID.test(row.pack)) return null;
    out.pack = row.pack;
  }
  if (row.cents !== undefined) {
    if (!count(row.cents)) return null;
    out.cents = row.cents;
  }
  if (row.note !== undefined) {
    if (typeof row.note !== 'string' || row.note.length > 80) return null;
    out.note = row.note;
  }
  return out;
}

export function parseAccount(raw) {
  if (!plain(raw) || raw.v !== 1 || !int(raw.balance) || !plain(raw.holds) || !plain(raw.grants) || !plain(raw.life)) return null;
  const account = emptyAccount();
  account.balance = raw.balance;
  for (const [pageId, at] of Object.entries(raw.holds)) {
    if (!PAGE.test(pageId) || !int(at)) return null;
    account.holds[pageId] = at;
  }
  for (const [key, g] of Object.entries(raw.grants)) {
    if (!OWNER.test(key) || !plain(g)) return null;
    if (!(g.session === null || (typeof g.session === 'string' && OWNER.test(g.session)))) return null;
    if (typeof g.pack !== 'string' || !PACK_ID.test(g.pack) || !count(g.credits) || !count(g.cents) || !int(g.at) ||
        !count(g.refundRev) || !count(g.disputeRev) || typeof g.test !== 'boolean') return null;
    account.grants[key] = {
      session: g.session, pack: g.pack, credits: g.credits, cents: g.cents, at: g.at,
      refundRev: g.refundRev, disputeRev: g.disputeRev, test: g.test,
    };
  }
  for (const field of Object.keys(account.life)) {
    if (!int(raw.life[field])) return null;
    account.life[field] = raw.life[field];
  }
  if (typeof raw.day !== 'string' || (raw.day !== '' && !DAY_KEY.test(raw.day))) return null;
  account.day = raw.day;
  if (!count(raw.dayAttempts) || !count(raw.dayRefusals)) return null;
  account.dayAttempts = raw.dayAttempts;
  account.dayRefusals = raw.dayRefusals;
  if (raw.dayMisses !== undefined && !count(raw.dayMisses)) return null;
  account.dayMisses = raw.dayMisses ?? 0;
  if (!Array.isArray(raw.refusals) || !raw.refusals.every(int)) return null;
  account.refusals = [...raw.refusals];
  const hold = parseHold(raw.hold);
  if (hold === undefined) return null;
  account.hold = hold;
  if (raw.purchaseLock === null || raw.purchaseLock === undefined) account.purchaseLock = null;
  else if (plain(raw.purchaseLock) && raw.purchaseLock.kind === 'dispute' && int(raw.purchaseLock.since)) {
    account.purchaseLock = { kind: 'dispute', since: raw.purchaseLock.since };
  } else return null;
  if (!Array.isArray(raw.history)) return null;
  for (const row of raw.history) {
    const parsed = parseRow(row);
    if (!parsed) return null;
    account.history.push(parsed);
  }
  return account;
}

// What a person may see of a row (a moderator's gift note stays in the file).
function publicRow(row) {
  const out = { ...row };
  delete out.note;
  return out;
}

function publicHold(hold) {
  if (!hold) return null;
  return hold.kind === 'review' ? { kind: 'review', since: hold.since } : { kind: 'cooling_off', until: hold.until, cause: hold.cause };
}

export function createColoringCreditsStore(dataDir, { now = Date.now, limits = CREDIT_LIMITS, cacheSize = 2000 } = {}) {
  const dir = join(dataDir, '.coloring-credits');
  const cache = new Map(); // owner hash -> account, oldest first (LRU)
  const inflight = new Set(); // page ids whose hold a request in THIS process still owns
  const erased = new Set(); // owner hashes erased in this process
  let statusOf = () => 'not_delivered';
  let writes = 0;
  let writeFailed = false;
  let totalsCache = null;

  const fileOf = (owner) => join(dir, owner + '.json');

  function ownerOf(profileId) {
    if (typeof profileId !== 'string' || !profileId || profileId.length > 128) throw reject(400, 'invalid_profile');
    return hash(profileId);
  }

  function persist(owner, account) {
    const path = fileOf(owner);
    const tmp = path + '.tmp';
    let fd = null;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      fd = openSync(tmp, 'w', 0o600);
      writeSync(fd, JSON.stringify(account));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, path);
      writes += 1;
      writeFailed = false;
    } catch {
      if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
      try { unlinkSync(tmp); } catch { /* none */ }
      writeFailed = true;
      throw reject(503, 'storage_failed');
    }
  }

  function remember(owner, account) {
    cache.delete(owner);
    cache.set(owner, account);
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
  }

  // null when there is no file; throws 503 unavailable when it cannot be read or parsed.
  function readAccount(owner) {
    let text;
    try { text = readFileSync(fileOf(owner), 'utf8'); }
    catch (err) {
      if (err.code === 'ENOENT') return null;
      throw reject(503, 'unavailable');
    }
    let account = null;
    try { account = parseAccount(JSON.parse(text)); } catch { account = null; }
    if (!account) throw reject(503, 'unavailable');
    if (account.history.length > limits.historyCap) account.history.length = limits.historyCap;
    return account;
  }

  function push(account, row) {
    account.history.unshift({ at: now(), balance: account.balance, ...row });
    if (account.history.length > limits.historyCap) account.history.length = limits.historyCap;
  }

  function rollDay(account) {
    const t = now();
    const today = dayOf(t);
    if (account.day !== today) {
      account.day = today;
      account.dayAttempts = 0;
      account.dayRefusals = 0;
      account.dayMisses = 0;
    }
    if (account.hold?.kind === 'cooling_off' && account.hold.until <= t) account.hold = null;
    account.refusals = account.refusals.filter((at) => at > t - 30 * DAY_MS);
  }

  function settleHold(account, pageId, used, reason) {
    delete account.holds[pageId];
    if (used) {
      account.life.used += 1;
      push(account, { kind: 'used', delta: -1, page: pageId });
    } else {
      account.balance += 1;
      account.life.returned += 1;
      push(account, { kind: 'not_charged', delta: 0, page: pageId, reason });
    }
  }

  // Invariant 3: settle holds no request in this process owns. A failed write
  // keeps the account as it was (the next load tries again).
  function repair(owner, account) {
    const orphans = Object.keys(account.holds).filter((pageId) => !inflight.has(pageId));
    if (!orphans.length) return account;
    const draft = structuredClone(account);
    for (const pageId of orphans) {
      let status;
      try { status = statusOf(pageId); } catch { return account; }
      const delivered = status === 'delivered';
      settleHold(draft, pageId, delivered, delivered ? null : 'interrupted');
    }
    try { persist(owner, draft); } catch { return account; }
    remember(owner, draft);
    return draft;
  }

  // The account for `owner` (repaired), a fresh unsaved one when `create`, or null.
  function load(owner, create) {
    if (erased.has(owner)) return null;
    let account = cache.get(owner);
    if (account) remember(owner, account);
    else {
      account = readAccount(owner);
      if (!account) return create ? emptyAccount() : null;
      remember(owner, account);
    }
    return repair(owner, account);
  }

  // Run a change against a copy; only a successful write replaces the account.
  // `fn` returns SKIP when nothing changed (nothing is written then).
  function mutate(owner, create, fn) {
    const current = load(owner, create);
    if (!current) return null;
    const draft = structuredClone(current);
    rollDay(draft);
    const result = fn(draft);
    if (result === SKIP) return { result, account: current };
    persist(owner, draft);
    remember(owner, draft);
    return { result, account: draft };
  }

  function rolled(account) {
    const copy = structuredClone(account);
    rollDay(copy);
    return copy;
  }

  // The hold as of now, without copying the account (for scans over every file).
  function liveHold(account, t) {
    return account.hold?.kind === 'cooling_off' && account.hold.until <= t ? null : account.hold;
  }

  function stateOf(account) {
    if (!account) return 'no_credits';
    const a = rolled(account);
    if (a.hold?.kind === 'review') return 'review_hold';
    if (a.hold?.kind === 'cooling_off') return 'cooling_off';
    if (a.dayAttempts >= limits.dailyAttempts) return 'daily_limit';
    if (a.balance < 1) return 'no_credits';
    return null;
  }

  // ---- read

  // Never creates a file. Throws 503 unavailable for a malformed account.
  function view(profileId) {
    const owner = ownerOf(profileId);
    const a = rolled(load(owner, false) || emptyAccount());
    return {
      balance: a.balance,
      held: Object.keys(a.holds).length,
      hold: publicHold(a.hold),
      purchaseLock: Boolean(a.purchaseLock),
      attemptsLeftToday: Math.max(0, limits.dailyAttempts - a.dayAttempts),
      lifetime: { ...a.life },
      history: a.history.map(publicRow),
    };
  }

  // null | 'no_credits' | 'cooling_off' | 'review_hold' | 'daily_limit' | 'unavailable'
  function check(profileId) {
    try { return stateOf(load(ownerOf(profileId), false)); }
    catch { return 'unavailable'; }
  }

  // ---- spend

  function reserve(profileId, pageId) {
    if (typeof pageId !== 'string' || !PAGE.test(pageId)) throw reject(400, 'invalid_page');
    const owner = ownerOf(profileId);
    let current;
    try { current = load(owner, false); }
    catch { throw reject(503, 'unavailable'); }
    const code = stateOf(current);
    if (code) throw reject(creditCheckStatus(code), code);
    inflight.add(pageId);
    try {
      mutate(owner, false, (a) => {
        a.balance -= 1;
        a.dayAttempts += 1;
        a.holds[pageId] = now();
      });
    } catch (err) {
      inflight.delete(pageId);
      throw err;
    }
    return { owner, pageId, settled: false };
  }

  function applyLimits(a, refusal, miss) {
    if (a.hold?.kind === 'review') return;
    if (refusal && a.refusals.length >= limits.refusals30) {
      a.hold = { kind: 'review', since: now() };
      return;
    }
    if (!refusal && !miss) return;
    const cause = a.dayRefusals >= limits.dailyRefusals ? 'refusals' : a.dayMisses >= limits.dailyMisses ? 'misses' : null;
    if (cause) a.hold = { kind: 'cooling_off', until: nextUtcMidnight(now()), cause };
  }

  // Never throws: a failed write leaves the hold on disk, and the next load
  // settles it (invariant 3). Returns the balance after, or null.
  function settle(reservation, used, reason, imageBilled) {
    if (!reservation || reservation.settled || !inflight.has(reservation.pageId)) return null;
    reservation.settled = true;
    try {
      if (erased.has(reservation.owner)) return null;
      let newHold = false;
      const out = mutate(reservation.owner, false, (a) => {
        if (!Object.hasOwn(a.holds, reservation.pageId)) return SKIP;
        settleHold(a, reservation.pageId, used, reason);
        if (used) return undefined;
        const holdBefore = a.hold;
        // Safety refusals count toward cooling off and the review hold. Misses:
        // any attempt without a page whose image call was billed, whatever the
        // reason, except a restart and a franchise refusal.
        const refusal = SAFETY_SET.has(reason);
        const miss = imageBilled === true && reason !== 'interrupted' && reason !== 'character';
        if (refusal) {
          a.dayRefusals += 1;
          a.refusals.push(now());
        }
        if (miss) a.dayMisses += 1;
        applyLimits(a, refusal, miss);
        newHold = a.hold !== holdBefore;
        return undefined;
      });
      if (newHold) totalsCache = null; // /admin shows a new hold at once
      return out && out.result !== SKIP ? out.account.balance : null;
    } catch {
      console.warn('[coloring-credits] Could not settle a credit hold; it is settled on the next load');
      return null;
    } finally {
      inflight.delete(reservation.pageId);
    }
  }

  const charge = (reservation) => settle(reservation, true, null, false);
  function release(reservation, reason, { imageBilled = false } = {}) {
    return settle(reservation, false, REASON_SET.has(reason) ? reason : 'failed', imageBilled);
  }

  // ---- money in

  function grantEntry(sessionId, packId, credits, cents, test) {
    return {
      session: idString(sessionId) ? hash(sessionId) : null, pack: packId, credits, cents, at: now(),
      refundRev: 0, disputeRev: 0, test,
    };
  }

  // Idempotent on the PaymentIntent. { granted, balance }.
  function grant(profileId, { paymentIntentId, sessionId, packId, credits, cents } = {}) {
    const owner = ownerOf(profileId);
    if (erased.has(owner)) throw reject(410, 'account_deleted');
    if (!idString(paymentIntentId) || typeof packId !== 'string' || !PACK_ID.test(packId) || !int(credits) || credits <= 0 ||
        !count(cents)) throw reject(400, 'invalid_grant');
    const key = hash(paymentIntentId);
    const out = mutate(owner, true, (a) => {
      if (a.grants[key]) return SKIP;
      a.grants[key] = grantEntry(sessionId, packId, credits, cents, false);
      a.balance += credits;
      a.life.bought += credits;
      push(a, { kind: 'bought', delta: credits, pack: packId, cents });
      return undefined;
    });
    return { granted: out.result !== SKIP, balance: out.account.balance };
  }

  // A Stripe test-mode purchase: a history row, no credits. Idempotent on the PaymentIntent.
  function recordTestPurchase(profileId, { paymentIntentId, sessionId, packId, cents = 0 } = {}) {
    const owner = ownerOf(profileId);
    if (erased.has(owner)) throw reject(410, 'account_deleted');
    if (!idString(paymentIntentId) || typeof packId !== 'string' || !PACK_ID.test(packId) || !count(cents)) {
      throw reject(400, 'invalid_grant');
    }
    const key = hash(paymentIntentId);
    const out = mutate(owner, true, (a) => {
      if (a.grants[key]) return SKIP;
      a.grants[key] = grantEntry(sessionId, packId, 0, cents, true);
      push(a, { kind: 'test_purchase', delta: 0, pack: packId });
      return undefined;
    });
    return { recorded: out.result !== SKIP, balance: out.account.balance };
  }

  // Reconcile a pack with Stripe's cumulative numbers for its charge. The
  // refund target is ceil(credits x refunded / charged), at most the pack; an
  // open or lost dispute holds back the rest. { changed }: credits taken back
  // by this call (negative when some came back). An unknown or test grant
  // changes nothing.
  function syncPayment(profileId, { paymentIntentId, chargeAmount, amountRefunded = 0, disputeStatus = null } = {}) {
    const owner = ownerOf(profileId);
    if (!idString(paymentIntentId) || !int(chargeAmount) || chargeAmount <= 0 || !count(amountRefunded)) {
      throw reject(400, 'invalid_payment');
    }
    if (erased.has(owner)) return { changed: 0 };
    const key = hash(paymentIntentId);
    const out = mutate(owner, false, (a) => {
      const g = a.grants[key];
      if (!g || g.test) return SKIP;
      const refunded = Math.min(amountRefunded, chargeAmount);
      const refundTarget = Math.min(g.credits, Math.floor((g.credits * refunded + chargeAmount - 1) / chargeAmount));
      const disputeTarget = DISPUTE_HOLDS.has(disputeStatus) ? g.credits - refundTarget : 0;
      const refundDelta = refundTarget - g.refundRev;
      const disputeDelta = disputeTarget - g.disputeRev;
      if (!refundDelta && !disputeDelta) return SKIP;
      if (refundDelta) {
        g.refundRev = refundTarget;
        a.balance -= refundDelta;
        a.life.reversed += refundDelta;
        push(a, { kind: refundDelta > 0 ? 'refunded' : 'refund_reversed', delta: -refundDelta, pack: g.pack });
      }
      if (disputeDelta) {
        g.disputeRev = disputeTarget;
        a.balance -= disputeDelta;
        a.life.reversed += disputeDelta;
        push(a, { kind: disputeDelta > 0 ? 'disputed' : 'dispute_won', delta: -disputeDelta, pack: g.pack });
      }
      return refundDelta + disputeDelta;
    });
    return { changed: out && out.result !== SKIP ? out.result : 0 };
  }

  // A lost dispute: no more purchases until an admin clears the lock.
  function lockPurchases(profileId) {
    const owner = ownerOf(profileId);
    if (erased.has(owner)) return false;
    const out = mutate(owner, false, (a) => {
      if (a.purchaseLock) return SKIP;
      a.purchaseLock = { kind: 'dispute', since: now() };
      return undefined;
    });
    return Boolean(out && out.result !== SKIP);
  }

  // Packs completed today (UTC), test purchases included.
  function purchasesToday(profileId) {
    const account = load(ownerOf(profileId), false);
    if (!account) return 0;
    const today = dayOf(now());
    return Object.values(account.grants).filter((g) => dayOf(g.at) === today).length;
  }

  // May this account open a checkout for a pack of `credits`? null when it
  // may, else 'purchase_locked' | 'balance_limit' | 'daily_purchase_limit' |
  // 'unavailable'. The balance cap counts held credits too.
  function checkoutAllowed(profileId, credits) {
    let account;
    try { account = load(ownerOf(profileId), false) || emptyAccount(); }
    catch { return 'unavailable'; }
    if (account.purchaseLock) return 'purchase_locked';
    if (!int(credits) || credits <= 0) return 'unavailable';
    if (account.balance + Object.keys(account.holds).length + credits > limits.maxBalance) return 'balance_limit';
    const today = dayOf(now());
    if (Object.values(account.grants).filter((g) => dayOf(g.at) === today).length >= limits.dailyPurchases) {
      return 'daily_purchase_limit';
    }
    return null;
  }

  // ---- admin

  function accountFiles() {
    let names = [];
    try { names = readdirSync(dir); } catch { /* none yet */ }
    return names.filter((name) => name.endsWith('.json') && OWNER.test(name.slice(0, -5))).map((name) => name.slice(0, -5));
  }

  // Each account file once: the cached copy if any, else the file. Malformed
  // files are counted, never thrown.
  function eachAccount(visit) {
    let malformed = 0;
    for (const owner of accountFiles()) {
      if (erased.has(owner)) continue;
      let account = cache.get(owner);
      if (!account) {
        try { account = readAccount(owner); } catch { malformed += 1; continue; }
        if (!account) continue;
      }
      visit(owner, account);
    }
    return malformed;
  }

  // A moderator names an account by the first 12+ hex of its owner hash; it
  // must match exactly one account file.
  function resolveOwner(prefix) {
    if (typeof prefix !== 'string' || !OWNER_PREFIX.test(prefix)) throw reject(400, 'invalid_owner');
    const matches = accountFiles().filter((owner) => owner.startsWith(prefix) && !erased.has(owner));
    if (!matches.length) throw reject(404, 'owner_not_found');
    if (matches.length > 1) throw reject(409, 'owner_ambiguous');
    return matches[0];
  }

  function gift(ownerPrefix, credits, note = '') {
    if (!int(credits) || credits < 1 || credits > limits.giftMax) throw reject(400, 'invalid_gift');
    const text = typeof note === 'string' ? note.trim() : null;
    if (text === null || text.length > 80 || hasControl(text)) throw reject(400, 'invalid_note');
    const owner = resolveOwner(ownerPrefix);
    const out = mutate(owner, false, (a) => {
      a.balance += credits;
      a.life.gifted += credits;
      push(a, { kind: 'gift', delta: credits, ...(text ? { note: text } : {}) });
      return undefined;
    });
    if (!out) throw reject(404, 'owner_not_found');
    totalsCache = null;
    return { owner: owner.slice(0, 12), balance: out.account.balance };
  }

  // Clears a cooling-off or review hold and the refusal counts behind it, so
  // the next single refusal does not put the account straight back on hold.
  function clearHold(ownerPrefix) {
    const owner = resolveOwner(ownerPrefix);
    const out = mutate(owner, false, (a) => {
      if (!a.hold && !a.refusals.length && !a.dayRefusals && !a.dayMisses) return SKIP;
      a.hold = null;
      a.refusals = [];
      a.dayRefusals = 0;
      a.dayMisses = 0;
      return undefined;
    });
    totalsCache = null;
    return { owner: owner.slice(0, 12), cleared: Boolean(out && out.result !== SKIP) };
  }

  function clearLock(ownerPrefix) {
    const owner = resolveOwner(ownerPrefix);
    const out = mutate(owner, false, (a) => {
      if (!a.purchaseLock) return SKIP;
      a.purchaseLock = null;
      return undefined;
    });
    totalsCache = null;
    return { owner: owner.slice(0, 12), cleared: Boolean(out && out.result !== SKIP) };
  }

  // One pass over every account builds the totals and the hold list; both are
  // cached for a minute (cleared by a new hold and every moderator action), so
  // a busy /admin does not re-read thousands of files on the event loop.
  function scan(fresh) {
    const t = now();
    if (!fresh && totalsCache && t - totalsCache.at < TOTALS_TTL_MS) return totalsCache;
    const start = monthStartOf(t);
    const holdRows = [];
    const value = {
      accounts: 0, outstanding: 0, negative: 0, holds: 0, reviewHolds: 0, coolingOff: 0, purchaseLocks: 0, malformed: 0,
      month: { purchases: 0, sold: 0, grossCents: 0, testPurchases: 0, refunded: 0, disputed: 0, gifted: 0, used: 0, notCharged: {} },
    };
    value.malformed = eachAccount((owner, a) => {
      const hold = liveHold(a, t);
      if (hold) {
        const refusals30 = a.refusals.filter((at) => at > t - 30 * DAY_MS).length;
        holdRows.push({ owner: owner.slice(0, 12), ...publicHold(hold), refusals30 });
      }
      value.accounts += 1;
      value.outstanding += Math.max(0, a.balance);
      if (a.balance < 0) value.negative += 1;
      for (const pageId in a.holds) if (Object.hasOwn(a.holds, pageId)) value.holds += 1;
      if (hold?.kind === 'review') value.reviewHolds += 1;
      if (hold?.kind === 'cooling_off') value.coolingOff += 1;
      if (a.purchaseLock) value.purchaseLocks += 1;
      for (const g of Object.values(a.grants)) {
        if (g.at < start) continue;
        if (g.test) value.month.testPurchases += 1;
        else {
          value.month.purchases += 1;
          value.month.sold += g.credits;
          value.month.grossCents += g.cents;
        }
      }
      for (const row of a.history) {
        if (row.at < start) continue;
        if (row.kind === 'refunded' || row.kind === 'refund_reversed') value.month.refunded -= row.delta;
        if (row.kind === 'disputed' || row.kind === 'dispute_won') value.month.disputed -= row.delta;
        if (row.kind === 'gift') value.month.gifted += row.delta;
        if (row.kind === 'used') value.month.used += 1;
        if (row.kind === 'not_charged' && row.reason) {
          value.month.notCharged[row.reason] = (value.month.notCharged[row.reason] || 0) + 1;
        }
      }
    });
    totalsCache = { at: t, value, holds: holdRows };
    return totalsCache;
  }

  // Sums over every account (cached for a minute). Month figures are for the
  // current UTC month; refunds, disputes, gifts, pages used and attempts not
  // charged (by reason) are read from history rows, which keep each account's
  // newest 100 changes.
  function totals({ fresh = false } = {}) {
    return structuredClone(scan(fresh).value);
  }

  // One purchase by its Checkout Session or PaymentIntent id. Scans the files
  // with a plain JSON read and fully parses only the account that matches.
  function findPurchase({ sessionId, paymentIntentId } = {}) {
    const byIntent = idString(paymentIntentId) ? hash(paymentIntentId) : null;
    const bySession = idString(sessionId) ? hash(sessionId) : null;
    if (!byIntent && !bySession) return null;
    const matches = (grants) => {
      if (!plain(grants)) return null;
      if (byIntent) return Object.hasOwn(grants, byIntent) ? byIntent : null;
      for (const key in grants) if (Object.hasOwn(grants, key) && grants[key]?.session === bySession) return key;
      return null;
    };
    for (const owner of accountFiles()) {
      if (erased.has(owner)) continue;
      let account = cache.get(owner);
      let key;
      if (account) key = matches(account.grants);
      else {
        let raw;
        try { raw = JSON.parse(readFileSync(fileOf(owner), 'utf8')); } catch { continue; }
        key = matches(raw?.grants);
        if (!key) continue;
        account = parseAccount(raw);
        if (!account) continue;
      }
      const entry = key && account.grants[key];
      if (!entry) continue;
      return {
        owner: owner.slice(0, 12), pack: entry.pack, credits: entry.credits, cents: entry.cents, at: entry.at,
        refundRev: entry.refundRev, disputeRev: entry.disputeRev, test: entry.test, balance: account.balance,
      };
    }
    return null;
  }

  // Accounts on a hold right now (review holds first, oldest first), from the
  // same cached pass as totals(); a cooling-off that ended since is left out.
  function listHolds({ fresh = false } = {}) {
    const t = now();
    const rows = structuredClone(scan(fresh).holds).filter((row) => row.kind === 'review' || row.until > t);
    const at = (row) => row.since ?? row.until;
    rows.sort((x, y) => (x.kind === 'review' ? 0 : 1) - (y.kind === 'review' ? 0 : 1) || at(x) - at(y));
    return rows;
  }

  // ---- erasure

  // Deletes the account file (an unreadable file is simply unlinked). After
  // this, no settle, grant or test purchase in this process writes for it.
  // Everything here is synchronous, so nothing writes between the unlink and
  // marking the owner erased. If the file cannot be deleted the account is
  // kept (the caller answers 503 and the account is not deleted), so nothing in
  // memory changes and it still reads as it is on disk.
  function scrub(profileId) {
    const owner = ownerOf(profileId);
    try { unlinkSync(fileOf(owner)); }
    catch (err) { if (err.code !== 'ENOENT') throw reject(503, 'storage_failed'); }
    erased.add(owner);
    for (const pageId of Object.keys(cache.get(owner)?.holds || {})) inflight.delete(pageId);
    cache.delete(owner);
    totalsCache = null;
    try { unlinkSync(fileOf(owner) + '.tmp'); }
    catch (err) { if (err.code !== 'ENOENT') throw reject(503, 'storage_failed'); }
  }

  // True when the ledger cannot be written (for /admin).
  function broken() {
    if (writeFailed) return true;
    try {
      accessSync(existsSync(dir) ? dir : dataDir, constants.W_OK);
      return false;
    } catch {
      return true;
    }
  }

  return {
    view, check, reserve, charge, release,
    grant, recordTestPurchase, syncPayment, lockPurchases, purchasesToday, checkoutAllowed,
    gift, clearHold, clearLock, totals, findPurchase, listHolds, scrub, broken,
    setStatusOf(fn) { statusOf = typeof fn === 'function' ? fn : () => 'not_delivered'; },
    // For tests and benchmarks only.
    debug: Object.freeze({
      cached: (profileId) => cache.has(hash(profileId)),
      inflight: () => inflight.size,
      writes: () => writes,
    }),
  };
}

// ---- Site-wide usage -----------------------------------------------------------------------

const USAGE_DAYS = 62;
const MODEL_KEY = /^[a-zA-Z0-9._:/-]{1,100}$/;

function emptyDay() {
  return { microUsd: 0, creditMicroUsd: 0, reserved: 0, creditReserved: 0, attempts: 0, pages: 0, byReason: {}, models: {} };
}

function parseDay(raw) {
  if (!plain(raw)) return null;
  const day = emptyDay();
  for (const field of ['microUsd', 'creditMicroUsd', 'attempts', 'pages']) {
    if (raw[field] !== undefined) {
      if (!count(raw[field])) return null;
      day[field] = raw[field];
    }
  }
  for (const [map, valid] of [['byReason', (k) => REASON_SET.has(k)], ['models', (k) => MODEL_KEY.test(k)]]) {
    if (raw[map] === undefined) continue;
    if (!plain(raw[map])) return null;
    for (const [key, value] of Object.entries(raw[map])) if (valid(key) && count(value)) day[map][key] = value;
  }
  // Reservations belong to requests of the process that wrote them; none is in flight at boot.
  return day;
}

export function createColoringUsage(dataDir, { now = Date.now } = {}) {
  const file = join(dataDir, '.coloring-usage.json');
  let state = null;
  let warned = false;

  function load() {
    if (state) return state;
    state = { v: 1, days: {} };
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (plain(raw) && raw.v === 1 && plain(raw.days)) {
        for (const [key, value] of Object.entries(raw.days)) {
          const day = DAY_KEY.test(key) && parseDay(value);
          if (day) state.days[key] = day;
        }
      }
    } catch { /* none yet, or unreadable: start from the next write */ }
    return state;
  }

  function dayRow(key) {
    const days = load().days;
    return days[key] ??= emptyDay();
  }

  function save() {
    const days = load().days;
    const oldest = dayOf(now() - (USAGE_DAYS - 1) * DAY_MS);
    for (const key of Object.keys(days)) if (key < oldest) delete days[key];
    const tmp = file + '.tmp';
    let fd = null;
    try {
      mkdirSync(dataDir, { recursive: true });
      fd = openSync(tmp, 'w', 0o600);
      writeSync(fd, JSON.stringify(state));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmp, file);
      warned = false;
    } catch {
      if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
      try { unlinkSync(tmp); } catch { /* none */ }
      if (!warned) console.warn('[coloring-usage] Could not save the usage file; counts are kept in memory');
      warned = true;
    }
  }

  // May one more credit-funded attempt reserve `reserveMicroUsd` today under
  // the cap? Only credit spend counts; a cap of 0 stops credit spending.
  function allows(reserveMicroUsd, capMicroUsd) {
    if (!count(capMicroUsd) || capMicroUsd <= 0) return false;
    const day = load().days[dayOf(now())] || emptyDay();
    return day.creditMicroUsd + day.creditReserved + reserveMicroUsd <= capMicroUsd;
  }

  function begin(reserveMicroUsd, model, funding) {
    const key = dayOf(now());
    const day = dayRow(key);
    const reserve = count(reserveMicroUsd) ? reserveMicroUsd : 0;
    const credit = funding === 'credit';
    day.reserved += reserve;
    if (credit) day.creditReserved += reserve;
    day.attempts += 1;
    const modelKey = typeof model === 'string' && MODEL_KEY.test(model) ? model : 'other';
    day.models[modelKey] = (day.models[modelKey] || 0) + 1;
    save();
    return { day: key, reserve, credit, settled: false };
  }

  // Charges the summed reported cost; when any call's cost is unknown the
  // attempt is charged at least its reservation. Returns what was charged.
  function settle(reservation, { microUsd = 0, unknown = false, reason = null, delivered = false } = {}) {
    if (!reservation || reservation.settled) return 0;
    reservation.settled = true;
    const day = dayRow(reservation.day);
    day.reserved = Math.max(0, day.reserved - reservation.reserve);
    if (reservation.credit) day.creditReserved = Math.max(0, day.creditReserved - reservation.reserve);
    const reported = count(microUsd) ? microUsd : 0;
    const spent = unknown ? Math.max(reported, reservation.reserve) : reported;
    day.microUsd += spent;
    if (reservation.credit) day.creditMicroUsd += spent;
    if (delivered) day.pages += 1;
    else if (REASON_SET.has(reason)) day.byReason[reason] = (day.byReason[reason] || 0) + 1;
    save();
    return spent;
  }

  function today() {
    return structuredClone(load().days[dayOf(now())] || emptyDay());
  }

  // Sums for the current UTC month.
  function month() {
    const prefix = dayOf(now()).slice(0, 7);
    const sum = { microUsd: 0, creditMicroUsd: 0, attempts: 0, pages: 0, byReason: {}, models: {} };
    for (const [key, day] of Object.entries(load().days)) {
      if (!key.startsWith(prefix)) continue;
      for (const field of ['microUsd', 'creditMicroUsd', 'attempts', 'pages']) sum[field] += day[field];
      for (const map of ['byReason', 'models']) {
        for (const [name, value] of Object.entries(day[map])) sum[map][name] = (sum[map][name] || 0) + value;
      }
    }
    return sum;
  }

  return { allows, begin, settle, today, month };
}
