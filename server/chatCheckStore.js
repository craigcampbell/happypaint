// The chat check's spend ledger: DATA_DIR/.chat-check.json (chat spec 4.5, 5.6, D13, D14, D25).
//
// Integer micro-dollars only, reserve before a call and charge the reported cost after it (the whole
// reservation when nobody can say what a call cost), like server/aiBuddyStore.js. The difference is the
// crash safety: instead of two fsyncs per message, the file holds a BLOCK, a reservation of headroom on top of
// what is spent. Invariant, for the current month: what the file says (spent + block) is never less than what
// memory says (spent + reservations in flight). On load the block is charged into `spent` (and into today's
// `day.spent`), so a crash over-counts by at most one block and never under-counts. A reservation that would
// pass the block extends it with one write; settling, the day roll and the counters are written by a flush at
// most every `flushMs` while something changed.
//
// The month roll writes the new month (with a fresh block) at once, before any reservation in it is granted,
// and keeps a `previous` summary for the admin card. A reservation that straddles the roll settles into nothing.
// The day roll computes the day's share (D14):
//   share = max(left - (daysLeft - 1) * floor * cap / daysInMonth, left / daysLeft)
// where `left` is what the month had left at 00:00 UTC and `daysLeft` counts today. A reservation that does not
// fit the share is refused with `day_limit`; one that does not fit the month with `month_limit`.
//
// Accounts are keyed by sha256('chat-check:' + profileId) and only the accounts that chatted today have a row.
// No raw profile id, room code, name, message or address is ever written (guest and network counters live in
// memory in server/chatCheck.js). The hashes are pseudonyms, so the file is still erased per account (scrub).
// Nothing touches the disk until the first call that needs to: construction does no I/O.
import { createHash } from 'node:crypto';
import {
  closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';

export const CHAT_CHECK_FILE = '.chat-check.json';
export const CHAT_CHECK_BLOCK_MICRO_USD = 50_000;
export const CHAT_CHECK_FLUSH_MS = 5_000;
export const CHAT_CHECK_ALERT_THRESHOLDS = Object.freeze([50, 80, 100]);
// Counted per message (`hedged` per hedged second request), for the admin card.
export const CHAT_CHECK_TOTALS = Object.freeze([
  'checks', 'ok', 'reported', 'refused', 'givenBack', 'unclear', 'failed', 'declined', 'truncated', 'hedged', 'unchecked',
]);

const VERSION = 2;
const SENDER_KEY = /^[0-9a-f]{64}$/;
const MONTH_KEY = /^\d{4}-\d{2}$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FAILED_SAVES = 3;

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
export const chatCheckSenderKey = (profileId) => hash(`chat-check:${profileId}`);
const reject = (status, code) => Object.assign(new Error(code), { status, code });
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const micro = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0
  ? Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(value)) : null);

function emptyTotals() {
  return Object.fromEntries(CHAT_CHECK_TOTALS.map((field) => [field, 0]));
}

// The day's share in micro-dollars (D14). `left` is what the month had left at 00:00 UTC.
export function chatCheckDayShare({ left, capMicroUsd, floor, daysLeft, daysInMonth }) {
  const rest = Math.max(0, Math.floor(left));
  const days = Math.max(1, Math.floor(daysLeft));
  const kept = (days - 1) * floor * capMicroUsd / Math.max(1, daysInMonth);
  return Math.max(0, Math.floor(rest - kept), Math.floor(rest / days));
}

function calendar(ms) {
  const date = new Date(ms);
  const daysInMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return { daysInMonth, daysLeft: daysInMonth - date.getUTCDate() + 1 };
}

function readTotals(raw, strict) {
  const totals = emptyTotals();
  if (raw === undefined) return totals;
  if (!isObject(raw)) throw Error('totals');
  for (const field of CHAT_CHECK_TOTALS) {
    if (raw[field] === undefined) continue;
    if (!count(raw[field])) {
      if (strict) throw Error('totals');
      continue;
    }
    totals[field] = raw[field];
  }
  return totals;
}

// Rebuild a parsed file from known fields only. Throws on anything malformed (the store is then broken).
function parseLedger(text) {
  const raw = JSON.parse(text);
  if (!isObject(raw) || !MONTH_KEY.test(raw.month) || !count(raw.spent) || !count(raw.block ?? 0)) throw Error('shape');
  if (raw.version === 1) {
    // Only test runs of the review could have written one: keep month, spent, block and totals.
    const legacy = isObject(raw.totals) ? raw.totals : raw;
    return {
      data: { version: VERSION, month: raw.month, spent: raw.spent, day: null, alerts: {}, totals: readTotals(legacy, false), days: {}, senders: {}, previous: null },
      block: raw.block ?? 0,
    };
  }
  if (raw.version !== VERSION) throw Error('version');
  let day = null;
  if (raw.day !== undefined && raw.day !== null) {
    const d = raw.day;
    if (!isObject(d) || !DAY_KEY.test(d.date) || !count(d.spent) || !count(d.share) || typeof (d.tripped ?? false) !== 'boolean') throw Error('day');
    if (d.cap !== undefined && !count(d.cap)) throw Error('day');
    if (d.floor !== undefined && !(typeof d.floor === 'number' && d.floor >= 0 && d.floor <= 1)) throw Error('day');
    day = { date: d.date, spent: d.spent, share: d.share, tripped: d.tripped === true, cap: d.cap ?? null, floor: d.floor ?? null };
  }
  const alerts = {};
  if (raw.alerts !== undefined) {
    if (!isObject(raw.alerts)) throw Error('alerts');
    for (const [key, at] of Object.entries(raw.alerts)) {
      if (!CHAT_CHECK_ALERT_THRESHOLDS.includes(Number(key)) || !count(at)) throw Error('alerts');
      alerts[Number(key)] = at;
    }
  }
  const days = {};
  if (raw.days !== undefined) {
    if (!isObject(raw.days)) throw Error('days');
    for (const [key, row] of Object.entries(raw.days)) {
      if (!DAY_KEY.test(key) || !isObject(row) || !count(row.spent ?? 0) || !count(row.checks ?? 0)) throw Error('days');
      days[key] = { spent: row.spent ?? 0, checks: row.checks ?? 0 };
    }
  }
  const senders = {};
  if (raw.senders !== undefined) {
    if (!isObject(raw.senders)) throw Error('senders');
    for (const [key, row] of Object.entries(raw.senders)) {
      if (!SENDER_KEY.test(key) || !isObject(row) || !DAY_KEY.test(row.day) || !count(row.checks ?? 0) || !count(row.refusedDay ?? 0)) {
        throw Error('senders');
      }
      senders[key] = { day: row.day, checks: row.checks ?? 0, refusedDay: row.refusedDay ?? 0 };
    }
  }
  let previous = null;
  if (raw.previous !== undefined && raw.previous !== null) {
    const p = raw.previous;
    if (!isObject(p) || !MONTH_KEY.test(p.month) || !count(p.spent)) throw Error('previous');
    previous = { month: p.month, spent: p.spent, totals: readTotals(p.totals, true) };
  }
  return {
    data: { version: VERSION, month: raw.month, spent: raw.spent, day, alerts, totals: readTotals(raw.totals, true), days, senders, previous },
    block: raw.block ?? 0,
  };
}

const defaultTimers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear(handle) { clearTimeout(handle); },
};

export function createChatCheckStore(dataDir, {
  now = () => Date.now(),
  capMicroUsd = 20_000_000,
  reserveMicroUsd = 1_000,
  blockMicroUsd = CHAT_CHECK_BLOCK_MICRO_USD,
  flushMs = CHAT_CHECK_FLUSH_MS,
  dayFloor = 0.5,
  timers = defaultTimers,
  log = (line) => console.warn(line),
} = {}) {
  const path = join(dataDir, CHAT_CHECK_FILE);
  const tmpPath = path + '.tmp';
  const cap = Math.max(0, Math.floor(capMicroUsd));
  const reserve = Math.max(1, Math.ceil(reserveMicroUsd));
  const floor = Math.min(1, Math.max(0, Number(dayFloor) || 0));
  let data = null;
  let loaded = false;
  let brokenReason = null; // 'unreadable' | 'malformed' | 'writes'
  let fileExists = false;
  let dirty = false;
  let failedSaves = 0;
  let fsyncs = 0;
  let held = 0; // reservations in flight for the current month (memory only)
  let dayHeld = 0; // of which granted today
  let cover = 0; // spent + block as the file says, for the current month
  let flushTimer = null;
  const settled = new WeakSet();

  function fresh() {
    return { version: VERSION, month: monthOf(now()), spent: 0, day: null, alerts: {}, totals: emptyTotals(), days: {}, senders: {}, previous: null };
  }

  function load() {
    if (loaded) return data;
    loaded = true;
    let text;
    try {
      text = readFileSync(path, 'utf8');
      fileExists = true;
    } catch (error) {
      if (error.code === 'ENOENT') {
        data = fresh();
        return data;
      }
      brokenReason = 'unreadable';
      log('[chat-check] ledger unreadable');
      return null;
    }
    let parsed;
    try {
      parsed = parseLedger(text);
    } catch {
      brokenReason = 'malformed';
      log('[chat-check] ledger unreadable');
      return null;
    }
    data = parsed.data;
    // Whatever a previous process had reserved is charged whole: a crash never under-counts.
    if (parsed.block > 0) {
      data.spent += parsed.block;
      const today = dayOf(now());
      if (data.day && data.day.date === today && data.month === monthOf(now())) {
        data.day.spent += parsed.block;
        data.days[today] = { spent: (data.days[today]?.spent || 0) + parsed.block, checks: data.days[today]?.checks || 0 };
      }
      dirty = true;
    }
    cover = data.spent;
    // Only this month's days are kept.
    for (const key of Object.keys(data.days)) if (!key.startsWith(data.month)) delete data.days[key];
    if (data.day && (data.day.cap !== cap || data.day.floor !== floor) && data.day.date === dayOf(now())) {
      // The cap or the floor changed with a restart: today's share is worked out again from what the month had
      // left at 00:00 (what is left now plus what today already spent).
      data.day.share = shareFor(cap - (data.spent - data.day.spent));
      data.day.cap = cap;
      data.day.floor = floor;
      dirty = true;
    }
    if (dirty) armFlush();
    return data;
  }

  function shareFor(leftAtMidnight) {
    const { daysInMonth, daysLeft } = calendar(now());
    return chatCheckDayShare({ left: leftAtMidnight, capMicroUsd: cap, floor, daysLeft, daysInMonth });
  }

  // The file's block: what is in flight plus one block of headroom, within the cap where it can be.
  function blockFor(extra = 0) {
    const need = held + extra;
    return Math.max(need, Math.min(Math.max(0, cap - data.spent), need + blockMicroUsd));
  }

  // Temp file, fsync, rename (mode 0600). False when the write failed: memory keeps the change and the next
  // write carries it; three failures in a row break the store (the site then uses the strict filters).
  function write(block) {
    let fd = null;
    try {
      const text = JSON.stringify({ ...data, block });
      mkdirSync(dataDir, { recursive: true });
      fd = openSync(tmpPath, 'w', 0o600);
      fchmodSync(fd, 0o600);
      writeSync(fd, text);
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmpPath, path);
      fsyncs += 1;
      fileExists = true;
      dirty = false;
      failedSaves = 0;
      cover = data.spent + block;
      if (brokenReason === 'writes') {
        brokenReason = null;
        log('[chat-check] ledger writes work again');
      }
      return true;
    } catch {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
      try { unlinkSync(tmpPath); } catch { /* nothing to clean up */ }
      dirty = true;
      failedSaves += 1;
      if (failedSaves === 1) log('[chat-check] ledger write failed');
      if (failedSaves >= MAX_FAILED_SAVES && !brokenReason) brokenReason = 'writes';
      armFlush();
      return false;
    }
  }

  function armFlush() {
    if (flushTimer || !(flushMs > 0)) return;
    flushTimer = timers.set(() => {
      flushTimer = null;
      flush();
    }, flushMs);
  }

  function markDirty() {
    dirty = true;
    armFlush();
  }

  // The month and the day roll. Runs before anything reads or reserves.
  function roll() {
    const at = now();
    const month = monthOf(at);
    const today = dayOf(at);
    let rolledMonth = false;
    if (data.month !== month) {
      rolledMonth = true;
      data.previous = { month: data.month, spent: data.spent, totals: { ...data.totals } };
      data.month = month;
      data.spent = 0;
      data.totals = emptyTotals();
      data.alerts = {};
      data.days = {};
      data.day = null;
      held = 0; // reservations of the old month settle into nothing
      dayHeld = 0;
      cover = 0; // the file's block described the old month
    }
    if (!data.day || data.day.date !== today) {
      data.day = { date: today, spent: 0, share: shareFor(cap - data.spent), tripped: false, cap, floor };
      dayHeld = 0;
      for (const [key, row] of Object.entries(data.senders)) if (row.day !== today) delete data.senders[key];
      // With no file yet there is nothing on disk to bring up to date: the roll alone never creates the file.
      if (fileExists) markDirty();
    }
    // The new month is on disk before its first reservation (D13). Without a file there is nothing to protect:
    // the first reservation writes one. Should this write fail, `cover` stays 0 and begin() writes (or refuses).
    if (rolledMonth && fileExists) write(blockFor());
  }

  function ready() {
    if (!load() || brokenReason === 'unreadable' || brokenReason === 'malformed') return false;
    roll();
    return true;
  }

  function broken() {
    load();
    return brokenReason !== null;
  }

  // Why a reservation of `amount` would be refused, or null. `withHeld: false` asks whether the month (or the
  // day) can still fit one reservation at all, which is what the site state and the 100% alert use.
  function check({ amount = reserve, withHeld = true } = {}) {
    if (!ready() || brokenReason) return 'broken';
    const inFlight = withHeld ? held : 0;
    const inFlightToday = withHeld ? dayHeld : 0;
    if (data.spent + inFlight + amount > cap) return 'month_limit';
    if (data.day.spent + inFlightToday + amount > data.day.share) return 'day_limit';
    return null;
  }

  // Reserve before a call. Returns { reservation } or { error: 'broken' | 'month_limit' | 'day_limit' |
  // 'write_failed' }.
  function begin({ amount = reserve } = {}) {
    const size = micro(amount);
    if (!size) return { error: 'broken' };
    const code = check({ amount: size });
    if (code) {
      if (code === 'day_limit' && !data.day.tripped) {
        data.day.tripped = true;
        markDirty();
      }
      return { error: code };
    }
    if (data.spent + held + size > cover && !write(blockFor(size))) {
      return { error: brokenReason ? 'broken' : 'write_failed' };
    }
    held += size;
    dayHeld += size;
    return { reservation: { amount: size, month: data.month, day: data.day.date } };
  }

  // Charge what a call cost. `unknownCost` (or a cost that is not a number) charges the whole reservation, or
  // the reported cost when that is higher. Returns { charged } (0 for a reservation of an earlier month).
  function settle(reservation, { costMicroUsd = 0, unknownCost = false } = {}) {
    if (!reservation || typeof reservation !== 'object' || settled.has(reservation)) return { charged: 0 };
    settled.add(reservation);
    if (!data || brokenReason === 'unreadable' || brokenReason === 'malformed') return { charged: 0 };
    roll();
    const amount = micro(reservation.amount) ?? 0;
    const reported = micro(costMicroUsd);
    const charged = unknownCost === true || reported === null ? Math.max(amount, reported ?? 0) : reported;
    if (reservation.month !== data.month) return { charged: 0 };
    held = Math.max(0, held - amount);
    data.spent += charged;
    const row = data.days[reservation.day] || (data.days[reservation.day] = { spent: 0, checks: 0 });
    row.spent += charged;
    if (reservation.day === data.day.date) {
      dayHeld = Math.max(0, dayHeld - amount);
      data.day.spent += charged;
    }
    markDirty();
    // A cost above the reservation could pass the file's block: the invariant needs the disk now.
    if (data.spent + held > cover) write(blockFor());
    return { charged };
  }

  // Count outcomes for the admin card (CHAT_CHECK_TOTALS). `checks` also counts on today's row of `days`.
  function countOutcome(field, n = 1) {
    if (!CHAT_CHECK_TOTALS.includes(field) || !(n > 0) || !ready()) return;
    data.totals[field] += n;
    if (field === 'checks') {
      const today = data.day.date;
      const row = data.days[today] || (data.days[today] = { spent: 0, checks: 0 });
      row.checks += n;
    }
    markDirty();
  }

  // One checked message from an account (its daily limit); `refused` also counts a refusal on its row.
  function noteSender(profileId, { checked = true, refused = false } = {}) {
    if (!profileId || !ready()) return 0;
    const key = chatCheckSenderKey(profileId);
    const today = data.day.date;
    const row = data.senders[key]?.day === today ? data.senders[key] : (data.senders[key] = { day: today, checks: 0, refusedDay: 0 });
    if (checked) row.checks += 1;
    if (refused) row.refusedDay += 1;
    markDirty();
    return row.checks;
  }

  function senderChecks(profileId) {
    if (!profileId || !ready()) return 0;
    const row = data.senders[chatCheckSenderKey(profileId)];
    return row && row.day === data.day.date ? row.checks : 0;
  }

  // The budget thresholds newly crossed since the last call, each recorded with a timestamp and written at
  // once, so a restart never repeats one. 50 and 80 compare `spent` with the cap; 100 is crossed when the month
  // can no longer fit one reservation (spent itself never reaches the cap, D25), and then 50 and 80 count as
  // crossed too (a small cap can run out before `spent` reaches 80%).
  function crossedAlerts() {
    if (cap <= 0 || !ready() || brokenReason) return [];
    const full = data.spent + reserve > cap;
    const crossed = [];
    for (const threshold of CHAT_CHECK_ALERT_THRESHOLDS) {
      const hit = full || (threshold < 100 && data.spent * 100 >= threshold * cap);
      if (hit && !data.alerts[threshold]) {
        data.alerts[threshold] = Math.max(0, Math.floor(now()));
        crossed.push(threshold);
      }
    }
    if (crossed.length) {
      dirty = true;
      write(blockFor());
    }
    return crossed;
  }

  // The admin card's numbers. Read-only apart from the rolls.
  function usage() {
    const ok = ready();
    const view = ok ? data : fresh();
    const day = view.day || { date: dayOf(now()), spent: 0, share: 0, tripped: false };
    return {
      month: view.month,
      cap,
      reserve,
      spent: view.spent,
      held: ok ? held : 0,
      left: Math.max(0, cap - view.spent - (ok ? held : 0)),
      day: { date: day.date, spent: day.spent, share: day.share, tripped: day.tripped === true },
      alerts: { ...view.alerts },
      totals: { ...view.totals },
      days: Object.fromEntries(Object.entries(view.days).map(([key, row]) => [key, { ...row }])),
      previous: view.previous ? { month: view.previous.month, spent: view.previous.spent, totals: { ...view.previous.totals } } : null,
      broken: brokenReason,
      fsyncs,
    };
  }

  // Write now if anything changed (the timer, stop(), and a retry after failed writes).
  function flush() {
    if (flushTimer) {
      timers.clear(flushTimer);
      flushTimer = null;
    }
    if (!data || brokenReason === 'unreadable' || brokenReason === 'malformed' || !dirty) return true;
    return write(blockFor());
  }

  // A clean stop leaves no headroom on disk, only what is still in flight (charged whole on the next load, as
  // nobody knows what it cost): a deploy must not charge a block each time.
  function stop() {
    if (flushTimer) {
      timers.clear(flushTimer);
      flushTimer = null;
    }
    if (!data || brokenReason === 'unreadable' || brokenReason === 'malformed') return true;
    if (!fileExists && !dirty) return true;
    if (!dirty && cover === data.spent + held) return true;
    return write(held);
  }

  // Account erasure: the account's row. Throws (503 storage_failed) only when it may still be on disk.
  function scrub(profileId) {
    const key = chatCheckSenderKey(profileId);
    load();
    if (brokenReason === 'unreadable' || brokenReason === 'malformed') {
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw reject(503, 'storage_failed');
      }
      if (text.includes(key)) throw reject(503, 'storage_failed');
      return;
    }
    const had = Boolean(data.senders[key]);
    delete data.senders[key];
    // Memory is now clean of it; the file may still hold it when it had the row, or when memory dropped the
    // row at a day roll that is not flushed yet.
    if (!fileExists || (!had && !dirty)) return;
    if (!write(blockFor())) throw reject(503, 'storage_failed');
  }

  return {
    begin, settle, check, countOutcome, noteSender, senderChecks, crossedAlerts, usage, flush, stop, scrub, broken,
    path,
  };
}
