// Jam Pass gifts: the store (docs/specs/gift.md sections 3 to 5).
//
// One JSON file, DATA_DIR/.gift-pass.json (0600, tmp + fsync + rename, like
// .billing.json). Every check-and-change is one synchronous function (mint,
// syncPayment, redeem, setNote, settle, scrub): Node runs synchronous code
// without interleaving, so two unwraps of one code cannot both win (D11).
// A change is made on a clone and the in-memory state is replaced only after
// the write succeeded. A file that does not parse as the schema makes the
// store unavailable, and it is never overwritten by an empty state.
//
// Codes: 20 symbols from a 25-symbol alphabet (92.9 bits), stored only as a
// salted SHA-256 hash. The buyer's re-show copy is AES-256-GCM under
// GIFT_CODE_KEY, bound to the gift id (D8). No raw Stripe id, card detail,
// email, address or code is ever written, and nothing here logs a code, a
// hash, a note or a Stripe id.
//
// Gift time (section 5): a running stretch counted in whole months from its
// anchor, plus saved months and milliseconds that wait while a Jam Pass
// subscription covers the account. Reads are a pure projection; settle makes
// the projection durable, with the start back-dated to the coverage end.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { join } from 'path';
import { GIFT_CODE_ALPHABET, GIFT_CODE_LENGTH, giftPlan } from '../src/data/giftPass.js';

export const GIFT_FILE = '.gift-pass.json';
const DAY = 86400000;
const HOLDER_PRUNE_MS = 30 * DAY;
const STATUSES = new Set(['unredeemed', 'redeemed', 'void']);
// Dispute statuses that void an unredeemed gift, and those that restore a dispute void.
const VOIDING_DISPUTES = new Set(['warning_needs_response', 'warning_under_review', 'needs_response', 'under_review', 'lost']);
const RESTORING_DISPUTES = new Set(['won', 'warning_closed', 'prevented']);
const ALERT_FIELDS = ['unmatchedPayments', 'erasedAccountPayments', 'refundedAfterRedeem', 'disputedAfterRedeem',
  'fraudWarnings', 'selfRedeemedDisputes', 'notesRefused', 'notesSevere', 'refundsFailed'];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
export const giftCodeHash = (code) => sha256('drawesome-gift-code-v1:' + code);
export const giftPaymentKey = (paymentIntentId) => sha256('drawesome-gift-pi-v1:' + paymentIntentId);
export const giftSessionKey = (sessionId) => sha256('drawesome-gift-cs-v1:' + sessionId);
export const giftAlertKey = (value) => sha256('drawesome-gift-alert-v1:' + String(value)).slice(0, 32);
const HEX64 = /^[0-9a-f]{64}$/;
export const GIFT_ID = /^gft_[0-9a-f]{20}$/;

// Calendar months in UTC, clamped to the last day of a shorter month:
// Jan 31 + 1 = Feb 28; Feb 29 2028 + 12 = Feb 28 2029.
export function addMonths(ms, months) {
  const d = new Date(ms);
  const total = d.getUTCMonth() + months;
  const year = d.getUTCFullYear() + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), lastDay),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}

export function generateGiftCode() {
  let code = '';
  for (let i = 0; i < GIFT_CODE_LENGTH; i += 1) code += GIFT_CODE_ALPHABET[randomInt(GIFT_CODE_ALPHABET.length)];
  return code;
}

// GIFT_CODE_KEY: 32 random bytes in base64. null for anything else.
export function parseGiftCodeKey(value) {
  const text = String(value || '').trim();
  if (!text || !/^[A-Za-z0-9+/=_-]+$/.test(text)) return null;
  const key = Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return key.length === 32 ? key : null;
}
const keyId = (key) => sha256(key).slice(0, 8);

function seal(code, giftId, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(giftId));
  const data = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return { kid: keyId(key), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') };
}

function open(box, giftId, key) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'hex'));
    decipher.setAAD(Buffer.from(giftId));
    decipher.setAuthTag(Buffer.from(box.tag, 'hex'));
    const code = Buffer.concat([decipher.update(Buffer.from(box.data, 'hex')), decipher.final()]).toString('utf8');
    return /^[23456789BCDFGHJKMNPQRTVWX]{20}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

// The pure projection (5.3). `coverage` is { covers, endMs } from billing.
export function projectGiftTime(holder, coverage = { covers: false, endMs: null }, now = Date.now()) {
  if (!holder) return { state: 'none', until: 0, savedMonths: 0, savedMs: 0, endedAt: 0 };
  const runningUntil = Number(holder.runningUntil) || 0;
  const savedMonths = Number(holder.savedMonths) || 0;
  const savedMs = Number(holder.savedMs) || 0;
  if (coverage?.covers) {
    const left = Math.max(0, runningUntil - now);
    const saved = savedMonths > 0 || savedMs + left > 0;
    return { state: saved ? 'saved' : 'none', until: 0, savedMonths, savedMs: savedMs + left, endedAt: 0 };
  }
  let until = runningUntil;
  if (savedMonths > 0 || savedMs > 0) {
    const endMs = coverage?.endMs ?? null;
    const start = Math.max(Number(holder.savedSince) || 0, Math.min(now, endMs ?? now), runningUntil);
    until = addMonths(start, savedMonths) + savedMs;
  }
  if (until > now) return { state: 'running', until, savedMonths: 0, savedMs: 0, endedAt: 0 };
  const endedAt = until || Number(holder.endedAt) || 0;
  return { state: endedAt ? 'ended' : 'none', until: 0, savedMonths: 0, savedMs: 0, endedAt };
}

function emptyAlerts() {
  return { ...Object.fromEntries(ALERT_FIELDS.map((field) => [field, 0])), lastAt: 0, seen: [] };
}

function emptyState() {
  return { v: 1, gifts: {}, holders: {}, buyers: {}, alerts: emptyAlerts(), lastEventAt: 0 };
}

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function validGift(id, row) {
  return isObject(row) && row.id === id && GIFT_ID.test(id) && giftPlan(row.plan) && STATUSES.has(row.status) &&
    HEX64.test(row.codeHash || '') && HEX64.test(row.paymentKey || '') && HEX64.test(row.sessionKey || '') &&
    (row.codeBox === null || isObject(row.codeBox)) && (row.note === null || isObject(row.note));
}

// The file as it is, or null when it does not hold version 1 of the schema.
function parseState(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!isObject(parsed) || parsed.v !== 1 || !isObject(parsed.gifts) || !isObject(parsed.holders) ||
      !isObject(parsed.buyers)) return null;
  for (const [id, row] of Object.entries(parsed.gifts)) if (!validGift(id, row)) return null;
  for (const holder of Object.values(parsed.holders)) if (!isObject(holder)) return null;
  const alerts = { ...emptyAlerts(), ...(isObject(parsed.alerts) ? parsed.alerts : {}) };
  if (!Array.isArray(alerts.seen)) alerts.seen = [];
  return { v: 1, gifts: parsed.gifts, holders: parsed.holders, buyers: parsed.buyers, alerts,
    lastEventAt: Number(parsed.lastEventAt) || 0 };
}

const clone = (value) => JSON.parse(JSON.stringify(value));

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function createGiftStore(dataDir, { now = Date.now, codeKey = '', codeKeyPrevious = '' } = {}) {
  const file = join(dataDir, GIFT_FILE);
  const key = parseGiftCodeKey(codeKey);
  const previousKey = parseGiftCodeKey(codeKeyPrevious);
  let state = emptyState();
  let unreadable = false;
  const byCodeHash = new Map();
  const byPaymentKey = new Map();
  const bySessionKey = new Map();
  // Sold codes that can still be unwrapped (D16), counted once per write: live() asks on every public chat line.
  let heldCount = 0;
  // Payment reads (6.7): a reconcile takes a ticket before it reads Stripe, and a sync whose read began
  // before the read last applied to that payment is older news, so it changes nothing (SEC3-1). Kept in
  // memory only: every read in this process began after every read of an earlier one.
  let readTickets = 0;
  const appliedRead = new Map();

  if (existsSync(file)) {
    let text = null;
    try { text = readFileSync(file, 'utf8'); } catch { text = null; }
    const parsed = text == null ? null : parseState(text);
    if (parsed) state = parsed;
    else unreadable = true;
  }
  index();

  function index() {
    byCodeHash.clear();
    byPaymentKey.clear();
    bySessionKey.clear();
    heldCount = 0;
    for (const row of Object.values(state.gifts)) {
      if (row.status === 'unredeemed' || disputeMayRestore(row)) heldCount += 1;
      byCodeHash.set(row.codeHash, row.id);
      byPaymentKey.set(row.paymentKey, row.id);
      bySessionKey.set(row.sessionKey, row.id);
    }
  }

  function persist(next) {
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    let fd = null;
    try {
      fd = openSync(temp, 'w', 0o600);
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(temp, file);
    } catch (error) {
      try { if (fd != null) closeSync(fd); } catch { /* best effort */ }
      try { if (existsSync(temp)) unlinkSync(temp); } catch { /* best effort */ }
      throw error;
    }
  }

  // Throws when the store is unreadable or the write fails; memory then stays as it was.
  function commit(mutator) {
    if (unreadable) throw Object.assign(new Error('gift_store_unreadable'), { code: 'unavailable' });
    const next = clone(state);
    const result = mutator(next);
    next.v = 1;
    persist(next);
    state = next;
    index();
    return result;
  }

  function bumpAlert(draft, field, alertKeyValue = null) {
    const alerts = draft.alerts;
    if (alertKeyValue) {
      if (alerts.seen.includes(alertKeyValue)) return false;
      alerts.seen = [...alerts.seen, alertKeyValue].slice(-200);
    }
    alerts[field] = (Number(alerts[field]) || 0) + 1;
    alerts.lastAt = now();
    return true;
  }

  function lookup(code) {
    const hash = giftCodeHash(code);
    const id = byCodeHash.get(hash);
    const row = id ? state.gifts[id] : null;
    if (!row) return null;
    const ok = timingSafeEqual(Buffer.from(row.codeHash, 'hex'), Buffer.from(hash, 'hex'));
    return ok ? row : null;
  }

  function holderUntil(holder) {
    return holder.runningFrom ? addMonths(holder.runningFrom, Number(holder.runningMonths) || 0) + (Number(holder.runningExtraMs) || 0) : 0;
  }

  // Make the projection durable (5.4). Returns true when the holder changed.
  function settleDraft(draft, profileId, coverage) {
    const holder = draft.holders[profileId];
    if (!holder) return false;
    const at = now();
    const runningUntil = Number(holder.runningUntil) || 0;
    const savedMonths = Number(holder.savedMonths) || 0;
    const savedMs = Number(holder.savedMs) || 0;
    if (coverage?.covers) {
      if (runningUntil > at) {
        // A subscription covers the account: running gift time pauses (D9).
        holder.savedMs = savedMs + (runningUntil - at);
        holder.savedSince = at;
        holder.runningFrom = 0;
        holder.runningMonths = 0;
        holder.runningExtraMs = 0;
        holder.runningUntil = 0;
        holder.updatedAt = at;
        return true;
      }
      return false;
    }
    if (savedMonths > 0 || savedMs > 0) {
      const endMs = coverage?.endMs ?? null;
      const start = Math.max(Number(holder.savedSince) || 0, Math.min(at, endMs ?? at), runningUntil);
      holder.runningFrom = start;
      holder.runningMonths = savedMonths;
      holder.runningExtraMs = savedMs;
      holder.runningUntil = holderUntil(holder);
      holder.savedMonths = 0;
      holder.savedMs = 0;
      holder.savedSince = 0;
      holder.endedAt = 0;
      holder.updatedAt = at;
      return true;
    }
    if (runningUntil && runningUntil <= at) {
      holder.endedAt = runningUntil;
      holder.runningFrom = 0;
      holder.runningMonths = 0;
      holder.runningExtraMs = 0;
      holder.runningUntil = 0;
      holder.updatedAt = at;
      return true;
    }
    if (!runningUntil && Number(holder.endedAt) && at - Number(holder.endedAt) > HOLDER_PRUNE_MS) {
      delete draft.holders[profileId];
      return true;
    }
    return false;
  }

  function syncDraft(draft, id, { refunded, disputeStatus, fraudWarning }, outcome) {
    const row = draft.gifts[id];
    const at = now();
    const before = JSON.stringify(row);
    // `refunded` is what Stripe reports now (null when unknown). Less than a refund already
    // recorded means a refund failed or was canceled: the gift stays as it is (only a dispute
    // void is ever undone, invariant 2), and the owner is told to refund it again (SEC2-5).
    // Each failure is one alert; once Stripe reports the recorded amount again (the owner
    // refunded it again) the flag clears, and a later failure is a new alert (SEC3-3).
    const reported = refunded == null ? null : Number(refunded) || 0;
    if (reported != null && reported < (Number(row.refunded) || 0)) {
      if (!row.refundFailedAt) {
        row.refundFailedAt = at;
        row.refundFailures = (Number(row.refundFailures) || 0) + 1;
        bumpAlert(draft, 'refundsFailed', giftAlertKey(`refund-failed:${id}:${row.refundFailures}`));
        outcome.refundFailed = true;
      }
    } else if (reported != null && row.refundFailedAt) {
      row.refundFailedAt = null;
    }
    row.refunded = Math.max(Number(row.refunded) || 0, reported || 0);
    if (disputeStatus) row.disputeStatus = disputeStatus;
    if (fraudWarning && !row.fraudWarning) {
      row.fraudWarning = true;
      bumpAlert(draft, 'fraudWarnings', giftAlertKey('fraud:' + id));
    }
    const voiding = row.refunded > 0 || VOIDING_DISPUTES.has(row.disputeStatus) || row.fraudWarning;
    if (row.status === 'unredeemed' && voiding) {
      row.status = 'void';
      row.voidReason = row.refunded > 0 ? 'refunded' : row.fraudWarning ? 'fraud_warning' : 'disputed';
      row.voidedAt = at;
      row.restoredAt = null;
      // A dispute void keeps the box (hidden) so a won dispute can show the code again (3.4.3).
      if (row.voidReason !== 'disputed') row.codeBox = null;
      else if (row.disputeStatus === 'lost') {
        row.codeBox = null;
        row.disputeLostAt = at;
      }
      outcome.voided = true;
    } else if (row.status === 'void' && row.voidReason === 'disputed') {
      if (row.refunded > 0) {
        row.voidReason = 'refunded';
        row.codeBox = null;
      } else if (row.fraudWarning) {
        row.voidReason = 'fraud_warning';
        row.codeBox = null;
      } else if (row.disputeStatus === 'lost') {
        // Stripe never reopens a lost dispute: this void is final.
        row.codeBox = null;
        row.disputeLostAt = row.disputeLostAt || at;
      } else if (RESTORING_DISPUTES.has(row.disputeStatus) && !row.disputeLostAt) {
        // The code hash still unwraps it, box or not: a buyer who deleted their account
        // took the box (the buyer's copy) with them, never the recipient's gift (SEC2-1).
        row.status = 'unredeemed';
        row.voidReason = null;
        row.voidedAt = null;
        row.restoredAt = at;
        outcome.restored = true;
      }
    } else if (row.status === 'redeemed' && (row.refunded > 0 || row.disputeStatus || row.fraudWarning)) {
      // After unwrapping the time stays (D13); the owner sees the counts.
      const after = { ...(row.afterRedeem || {}) };
      if (row.refunded > 0 && !after.refundedAt) {
        after.refundedAt = at;
        bumpAlert(draft, 'refundedAfterRedeem', giftAlertKey('refund:' + id));
      }
      if (row.disputeStatus && !after.disputedAt) {
        after.disputedAt = at;
        bumpAlert(draft, 'disputedAfterRedeem', giftAlertKey('dispute:' + id));
        if (row.selfRedeemed) bumpAlert(draft, 'selfRedeemedDisputes', giftAlertKey('self:' + id));
      }
      if (row.disputeStatus) after.disputeStatus = row.disputeStatus;
      if (row.fraudWarning && !after.fraudWarningAt) after.fraudWarningAt = at;
      row.afterRedeem = after;
    }
    if (row.disputeStatus === 'lost' && row.buyer) {
      const buyer = draft.buyers[row.buyer] || {};
      if (!buyer.purchaseLock) {
        draft.buyers[row.buyer] = { ...buyer, purchaseLock: { reason: 'dispute_lost', at }, updatedAt: at };
        outcome.locked = true;
      }
    }
    if (JSON.stringify(row) !== before) row.updatedAt = at;
  }

  // A dispute void that a won dispute can still undo (3.4.3): the code stays held.
  function disputeMayRestore(row) {
    return row.status === 'void' && row.voidReason === 'disputed' && row.disputeStatus !== 'lost' && !row.disputeLostAt;
  }

  function buyerView(row) {
    const plan = giftPlan(row.plan);
    return {
      id: row.id, plan: row.plan, label: plan.label, months: plan.months, status: row.status,
      voidReason: row.status === 'void' ? row.voidReason || null : null, test: row.live !== true,
      createdAt: row.createdAt, redeemedAt: row.redeemedAt || null, voidedAt: row.status === 'void' ? row.voidedAt || null : null,
      restoredAt: row.status === 'unredeemed' ? row.restoredAt || null : null,
      hasNote: Boolean(row.note && (row.note.to || row.note.from || row.note.message)),
    };
  }

  return {
    available: () => !unreadable,
    keyReady: () => Boolean(key),
    fileExists: () => existsSync(file),

    // Gifts are live in redeem-only mode while any sold code can still be
    // unwrapped (D16): unredeemed, or voided by a dispute that may be won.
    hasHeld: () => unreadable || heldCount > 0,
    hasRows: () => unreadable || Object.keys(state.gifts).length > 0 || Object.keys(state.holders).length > 0,

    findByPaymentKey(paymentKey) {
      const id = byPaymentKey.get(paymentKey);
      return id ? clone(state.gifts[id]) : null;
    },

    // The gift a paid session already made, by its payment or its session (as mint matches them).
    findPaid(paymentKey, sessionKey) {
      const id = byPaymentKey.get(paymentKey) || bySessionKey.get(sessionKey);
      return id ? clone(state.gifts[id]) : null;
    },

    // A gift for a paid session, made at most once per payment and per session (3.4.4).
    mint({ paymentKey, sessionKey, plan, cents, live, buyer, gate }) {
      if (unreadable) return { error: 'unavailable' };
      const existing = byPaymentKey.get(paymentKey) || bySessionKey.get(sessionKey);
      if (existing) return { gift: clone(state.gifts[existing]), created: false };
      if (gate?.erased || gate?.deletionPending) return { error: 'account_deleted' };
      if (!key) return { error: 'code_key_missing' };
      const chosen = giftPlan(plan);
      if (!chosen) return { error: 'unknown_plan' };
      let code = generateGiftCode();
      while (byCodeHash.has(giftCodeHash(code))) code = generateGiftCode();
      let id = 'gft_' + randomBytes(10).toString('hex');
      while (state.gifts[id]) id = 'gft_' + randomBytes(10).toString('hex');
      const at = now();
      const row = {
        id, plan: chosen.id, months: chosen.months, cents, live: live === true, status: 'unredeemed', voidReason: null,
        selfRedeemed: false, codeHash: giftCodeHash(code), codeBox: seal(code, id, key), buyer, recipient: null, note: null,
        paymentKey, sessionKey, refunded: 0, disputeStatus: null, fraudWarning: false, afterRedeem: null,
        createdAt: at, redeemedAt: null, voidedAt: null, updatedAt: at,
      };
      commit((draft) => {
        draft.gifts[id] = row;
        if (buyer) draft.buyers[buyer] = { purchaseLock: draft.buyers[buyer]?.purchaseLock || null, updatedAt: at };
      });
      return { gift: clone(row), created: true };
    },

    // A ticket for one Stripe read of a payment, taken just before the read (SEC3-1).
    beginPaymentRead() {
      readTickets += 1;
      return readTickets;
    },

    // Bring a gift in line with its charge as Stripe reports it now (6.7).
    // Cumulative and order-safe: every caller passes Stripe's current numbers, and
    // `read` (a beginPaymentRead ticket) when it has one: a read older than the
    // one already applied to this payment is ignored.
    syncPayment(paymentKey, { refunded = null, disputeStatus = null, fraudWarning = false, read = null } = {}) {
      const id = byPaymentKey.get(paymentKey);
      if (!id || unreadable) return { changed: false, missing: !id };
      const ticket = Number.isSafeInteger(read) ? read : null;
      const unchanged = { voided: false, restored: false, locked: false, refundFailed: false };
      if (ticket != null && ticket < (appliedRead.get(paymentKey) || 0)) {
        return { changed: false, stale: true, ...unchanged, gift: clone(state.gifts[id]) };
      }
      const facts = { refunded, disputeStatus, fraudWarning };
      const trial = clone(state);
      const before = JSON.stringify(trial.gifts[id]);
      syncDraft(trial, id, facts, { ...unchanged });
      if (JSON.stringify(trial.gifts[id]) === before && JSON.stringify(trial.buyers) === JSON.stringify(state.buyers)) {
        if (ticket != null) appliedRead.set(paymentKey, ticket);
        return { changed: false, ...unchanged, gift: clone(state.gifts[id]) };
      }
      const outcome = { ...unchanged };
      commit((draft) => syncDraft(draft, id, facts, outcome));
      if (ticket != null) appliedRead.set(paymentKey, ticket);
      return { changed: true, ...outcome, gift: clone(state.gifts[id]) };
    },

    buyerLock: (buyer) => state.buyers[buyer]?.purchaseLock || null,

    // How many gifts this buyer made today (UTC) and how many wait to be unwrapped.
    buyerCounts(buyer) {
      const today = utcDay(now());
      let madeToday = 0;
      let unredeemed = 0;
      for (const row of Object.values(state.gifts)) {
        if (row.buyer !== buyer) continue;
        if (utcDay(row.createdAt) === today) madeToday += 1;
        if (row.status === 'unredeemed') unredeemed += 1;
      }
      return { madeToday, unredeemed };
    },

    // What the unwrap page may show for a code (7.6). Never the buyer or recipient.
    preview(code, viewer = null) {
      if (unreadable) return { error: 'unavailable' };
      const row = lookup(code);
      if (!row) return { error: 'gift_not_found' };
      const plan = giftPlan(row.plan);
      if (row.status === 'redeemed') {
        return { status: 'redeemed', label: plan.label, ...(viewer ? { mine: row.recipient === viewer } : {}) };
      }
      if (row.status === 'void') return { status: 'void', label: plan.label };
      return {
        status: 'unredeemed', plan: row.plan, label: plan.label, months: plan.months, test: row.live !== true,
        note: row.note ? { to: row.note.to || '', from: row.note.from || '', message: row.note.message || '' } : null,
      };
    },

    // The atomic unwrap (7.7). Synchronous from the first check to the write.
    redeem({ code, profileId, coverage, gate, termsVersion }) {
      if (unreadable) return { error: 'unavailable' };
      if (gate?.erased) return { error: 'account_deleted' };
      if (gate?.deletionPending) return { error: 'account_deletion_pending' };
      const found = lookup(code);
      if (!found) return { error: 'gift_not_found' };
      const plan = giftPlan(found.plan);
      if (found.status === 'redeemed') {
        return found.recipient === profileId
          ? { ok: true, already: true, label: plan.label, months: plan.months, test: found.live !== true }
          : { error: 'gift_already_redeemed' };
      }
      if (found.status === 'void') return { error: 'gift_canceled' };
      const id = found.id;
      const note = found.note ? { to: found.note.to || '', from: found.note.from || '', message: found.note.message || '' } : null;
      let stacked = false;
      commit((draft) => {
        const at = now();
        const row = draft.gifts[id];
        row.status = 'redeemed';
        row.recipient = profileId;
        row.redeemedAt = at;
        row.selfRedeemed = Boolean(row.buyer && row.buyer === profileId);
        row.codeBox = null;
        row.note = null;
        row.updatedAt = at;
        settleDraft(draft, profileId, coverage);
        const holder = draft.holders[profileId] || {
          runningFrom: 0, runningMonths: 0, runningExtraMs: 0, runningUntil: 0, savedMonths: 0, savedMs: 0,
          savedSince: 0, allLive: true, gifts: 0, endedAt: 0,
        };
        const months = plan.months;
        if (coverage?.covers) {
          holder.savedMonths = (Number(holder.savedMonths) || 0) + months;
          holder.savedSince = Number(holder.savedSince) || at;
        } else if ((Number(holder.runningUntil) || 0) > at) {
          // Months count from the stretch's anchor, never from a clamped end (5.2).
          stacked = true;
          holder.runningMonths = (Number(holder.runningMonths) || 0) + months;
          holder.runningUntil = holderUntil(holder);
        } else {
          holder.runningFrom = at;
          holder.runningMonths = months;
          holder.runningExtraMs = 0;
          holder.runningUntil = holderUntil(holder);
        }
        holder.allLive = holder.allLive !== false && row.live === true;
        holder.gifts = (Number(holder.gifts) || 0) + 1;
        holder.endedAt = 0;
        holder.termsVersion = termsVersion;
        holder.adultConfirmedAt = at;
        holder.updatedAt = at;
        draft.holders[profileId] = holder;
      });
      return { ok: true, already: false, label: plan.label, months: plan.months, test: found.live !== true, note, giftId: id, stacked };
    },

    // To/From/message on an unredeemed gift its buyer owns (7.5). The caller checks the words.
    setNote(giftId, buyer, note) {
      if (unreadable) return { error: 'unavailable' };
      const row = state.gifts[giftId];
      if (!row || !buyer || row.buyer !== buyer) return { error: 'not_found' };
      if (row.status !== 'unredeemed') return { error: 'gift_not_editable' };
      const clean = { to: note.to || '', from: note.from || '', message: note.message || '' };
      const empty = !clean.to && !clean.from && !clean.message;
      commit((draft) => {
        draft.gifts[giftId].note = empty ? null : clean;
        draft.gifts[giftId].updatedAt = now();
      });
      return { note: clean };
    },

    // The buyer's card (7.4), with the code while the gift is unredeemed and the box opens.
    card(giftId, buyer) {
      const row = state.gifts[giftId];
      if (!row || !buyer || row.buyer !== buyer) return null;
      let code = null;
      if (row.status === 'unredeemed' && row.codeBox) {
        if (key && row.codeBox.kid === keyId(key)) code = open(row.codeBox, row.id, key);
        else if (previousKey && row.codeBox.kid === keyId(previousKey)) {
          code = open(row.codeBox, row.id, previousKey);
          // Re-box under the current key so the previous one can be retired (4.4).
          if (code && key && !unreadable) {
            try {
              const rebox = seal(code, row.id, key);
              commit((draft) => { draft.gifts[giftId].codeBox = rebox; });
            } catch { /* still shown; re-boxed on a later view */ }
          }
        }
      }
      return {
        ...buyerView(row),
        code, codeShown: Boolean(code),
        note: row.note ? { to: row.note.to || '', from: row.note.from || '', message: row.note.message || '' } : null,
        editable: row.status === 'unredeemed',
      };
    },

    list(buyer) {
      if (!buyer) return [];
      return Object.values(state.gifts).filter((row) => row.buyer === buyer)
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1)).slice(0, 100)
        // The buyer's own To name tells their gifts apart; it goes with the note at unwrapping.
        .map((row) => ({ ...buyerView(row), to: row.note?.to || '' }));
    },

    holder: (profileId) => (state.holders[profileId] ? clone(state.holders[profileId]) : null),
    holderIds: () => Object.keys(state.holders),
    project: (profileId, coverage) => projectGiftTime(state.holders[profileId] || null, coverage, now()),

    // Writes the projection when its shape changed. true when it wrote.
    settle(profileId, coverage) {
      if (unreadable || !state.holders[profileId]) return false;
      const draft = clone(state);
      if (!settleDraft(draft, profileId, coverage)) return false;
      commit((next) => settleDraft(next, profileId, coverage));
      return true;
    },

    // Account deletion (11.2). Synchronous and idempotent; throws when it cannot write.
    scrub(profileId) {
      if (unreadable) throw Object.assign(new Error('gift_store_unreadable'), { code: 'unavailable' });
      const touches = Object.values(state.gifts).some((row) => row.buyer === profileId || row.recipient === profileId) ||
        state.holders[profileId] || state.buyers[profileId];
      if (!touches) return { holderRemoved: false };
      const holderRemoved = Boolean(state.holders[profileId]);
      commit((draft) => {
        for (const row of Object.values(draft.gifts)) {
          if (row.buyer === profileId) {
            row.buyer = null;
            row.note = null;
            row.codeBox = null;
          }
          if (row.recipient === profileId) row.recipient = null;
        }
        delete draft.holders[profileId];
        delete draft.buyers[profileId];
      });
      return { holderRemoved };
    },

    // A paid session that made no gift, or a webhook-side event worth a count. Once per key.
    noteAlert(keyValue, field) {
      if (unreadable || !ALERT_FIELDS.includes(field)) return false;
      const alertKeyValue = keyValue ? giftAlertKey(keyValue) : null;
      if (alertKeyValue && state.alerts.seen.includes(alertKeyValue)) return false;
      commit((draft) => bumpAlert(draft, field, alertKeyValue));
      return true;
    },
    noteEvent() {
      if (unreadable) return;
      commit((draft) => { draft.lastEventAt = now(); });
    },
    alerts: () => clone(state.alerts),
    lastEventAt: () => state.lastEventAt || 0,

    counts() {
      const rows = Object.values(state.gifts);
      return {
        sold: rows.length,
        unredeemed: rows.filter((row) => row.status === 'unredeemed').length,
        redeemed: rows.filter((row) => row.status === 'redeemed').length,
        voided: rows.filter((row) => row.status === 'void').length,
        rows: rows.length,
        // Failed refunds the owner has not yet refunded again in Stripe (SEC3-3).
        refundsFailedOpen: rows.filter((row) => row.refundFailedAt).length,
      };
    },

    // For the admin lookup by PaymentIntent (7.10): never the code, note, buyer or recipient.
    lookupPayment(paymentKey) {
      const id = byPaymentKey.get(paymentKey);
      const row = id ? state.gifts[id] : null;
      if (!row) return { found: false };
      return {
        found: true, status: row.status, voidReason: row.status === 'void' ? row.voidReason : null, plan: row.plan,
        live: row.live === true, createdAt: row.createdAt, redeemedAt: row.redeemedAt || null,
        voidedAt: row.status === 'void' ? row.voidedAt || null : null, selfRedeemed: row.selfRedeemed === true,
        refunded: Number(row.refunded) || 0, disputeStatus: row.disputeStatus || null, fraudWarning: row.fraudWarning === true,
        refundFailed: Boolean(row.refundFailedAt),
      };
    },
  };
}
