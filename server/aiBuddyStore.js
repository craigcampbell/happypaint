// The paint buddy's ledger and consent file: DATA_DIR/.ai-buddy.json.
//
// Integer micro-dollars only. Reserve before a provider is called, charge what
// was reported afterwards (the whole reservation whenever a cost is unknown),
// and on load charge any reservation a previous process left behind, so a
// crash never under-counts. Accounts are keyed by sha256(profileId); no raw
// profile id, prompt, plan, room code or name is ever written. The file is
// created lazily at the first consent, refusal or request, so a server with
// the feature off never creates it.
import { createHash } from 'node:crypto';
import {
  closeSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';

const FILE = '.ai-buddy.json';
const OWNER_KEY = /^[0-9a-f]{64}$/;
const MONTH_KEY = /^\d{4}-\d{2}$/;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_TEXT = /^[A-Za-z0-9-]{1,64}$/;
const COUNTERS = ['microUsd', 'reserved', 'requests', 'drawings', 'refused', 'failed'];
const DAY_COUNTERS = ['dayRequests', 'dayRefused'];
const MAX_FAILED_SAVES = 3;

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
const reject = (status, code) => Object.assign(new Error(code), { status, code });
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const monthOf = (ms) => new Date(ms).toISOString().slice(0, 7);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

function previousMonth(ms) {
  const date = new Date(ms);
  return monthOf(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
}

function emptyTotal() {
  return { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0 };
}

function emptyRow() {
  return { ...emptyTotal(), day: '', dayRequests: 0, dayRefused: 0 };
}

// A whole micro-dollar amount, or null when it is not a usable number.
function microUsd(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(value));
}

// Rebuild a parsed file from known fields only. Throws on anything malformed.
function parseLedger(text) {
  const raw = JSON.parse(text);
  if (!isObject(raw) || raw.version !== 1 || !isObject(raw.consent) || !isObject(raw.months)) throw Error('shape');
  const data = { version: 1, consent: {}, months: {} };
  for (const [owner, entry] of Object.entries(raw.consent)) {
    if (!OWNER_KEY.test(owner) || !isObject(entry) || typeof entry.v !== 'string' || !VERSION_TEXT.test(entry.v)
      || !count(entry.at)) throw Error('consent');
    data.consent[owner] = { v: entry.v, at: entry.at };
  }
  for (const [key, month] of Object.entries(raw.months)) {
    if (!MONTH_KEY.test(key) || !isObject(month) || !isObject(month.total) || !isObject(month.owners)) throw Error('month');
    const total = emptyTotal();
    for (const field of COUNTERS) {
      if (month.total[field] === undefined) continue;
      if (!count(month.total[field])) throw Error('total');
      total[field] = month.total[field];
    }
    const owners = {};
    for (const [owner, row] of Object.entries(month.owners)) {
      if (!OWNER_KEY.test(owner) || !isObject(row)) throw Error('row');
      const clean = emptyRow();
      for (const field of [...COUNTERS, ...DAY_COUNTERS]) {
        if (row[field] === undefined) continue;
        if (!count(row[field])) throw Error('row');
        clean[field] = row[field];
      }
      if (row.day !== undefined && row.day !== '') {
        if (typeof row.day !== 'string' || !DAY_KEY.test(row.day)) throw Error('row');
        clean.day = row.day;
      }
      owners[owner] = clean;
    }
    data.months[key] = { total, owners };
  }
  return data;
}

export function createAiBuddyStore(dataDir, { now = () => Date.now() } = {}) {
  const path = join(dataDir, FILE);
  const tmpPath = path + '.tmp';
  let data = null; // the ledger once loaded
  let loaded = false;
  let brokenReason = null; // 'unreadable' | 'malformed' | 'writes'
  let fileExists = false;
  let dirty = false; // memory holds changes the file does not have yet
  let failedSaves = 0;
  const settled = new WeakSet();

  function load() {
    if (loaded) return data;
    loaded = true;
    let text;
    try {
      text = readFileSync(path, 'utf8');
      fileExists = true;
    } catch (error) {
      if (error.code === 'ENOENT') {
        data = { version: 1, consent: {}, months: {} };
        return data;
      }
      brokenReason = 'unreadable';
      console.warn('[ai-buddy] ledger unreadable');
      return null;
    }
    try {
      data = parseLedger(text);
    } catch {
      brokenReason = 'malformed';
      console.warn('[ai-buddy] ledger unreadable');
      return null;
    }
    // A request that was in flight when a previous process died is charged its
    // whole reservation.
    for (const month of Object.values(data.months)) {
      for (const row of [month.total, ...Object.values(month.owners)]) {
        if (row.reserved) {
          row.microUsd += row.reserved;
          row.reserved = 0;
          dirty = true;
        }
      }
    }
    prune();
    return data;
  }

  // Keep the current and the previous UTC month.
  function prune() {
    const at = now();
    const keep = new Set([monthOf(at), previousMonth(at)]);
    for (const key of Object.keys(data.months)) {
      if (!keep.has(key)) {
        delete data.months[key];
        dirty = true;
      }
    }
  }

  // Write to a temp file, fsync, rename. Returns false when the write failed;
  // the change stays in memory and the next write retries it.
  function save() {
    prune();
    const text = JSON.stringify(data);
    let fd = null;
    try {
      mkdirSync(dataDir, { recursive: true });
      fd = openSync(tmpPath, 'w', 0o600);
      fchmodSync(fd, 0o600);
      writeSync(fd, text);
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(tmpPath, path);
      fileExists = true;
      dirty = false;
      failedSaves = 0;
      return true;
    } catch {
      if (fd !== null) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
      try { unlinkSync(tmpPath); } catch { /* nothing to clean up */ }
      dirty = true;
      failedSaves += 1;
      if (failedSaves === 1) console.warn('[ai-buddy] ledger write failed');
      if (failedSaves >= MAX_FAILED_SAVES && !brokenReason) brokenReason = 'writes';
      return false;
    }
  }

  function monthFor(key, create) {
    let month = data.months[key];
    if (!month && create) {
      month = { total: emptyTotal(), owners: {} };
      data.months[key] = month;
    }
    return month || null;
  }

  function rollDay(row, today) {
    if (row.day !== today) {
      row.day = today;
      row.dayRequests = 0;
      row.dayRefused = 0;
    }
  }

  function view(row, today) {
    const out = { ...emptyRow(), ...(row || {}) };
    if (out.day !== today) {
      out.day = today;
      out.dayRequests = 0;
      out.dayRefused = 0;
    }
    return out;
  }

  function broken() {
    load();
    return brokenReason !== null;
  }

  function consent(profileId) {
    if (!load() || brokenReason) return null;
    const entry = data.consent[hash(profileId)];
    return entry ? { version: entry.v, at: entry.at } : null;
  }

  function grantConsent(profileId, version) {
    if (!load() || brokenReason) throw reject(503, 'unavailable');
    if (typeof version !== 'string' || !VERSION_TEXT.test(version)) throw reject(400, 'consent_required');
    const owner = hash(profileId);
    const before = data.consent[owner];
    data.consent[owner] = { v: version, at: Math.max(0, Math.floor(now())) };
    if (!save()) {
      if (before) data.consent[owner] = before;
      else delete data.consent[owner];
      throw reject(503, 'storage_failed');
    }
  }

  // Turning Buddy off takes effect in memory at once, even when the write
  // fails (the caller is told, and the next write carries it).
  function revokeConsent(profileId) {
    if (!load() || brokenReason === 'unreadable' || brokenReason === 'malformed') throw reject(503, 'storage_failed');
    const owner = hash(profileId);
    if (!data.consent[owner] && !dirty) return;
    delete data.consent[owner];
    if (!save()) throw reject(503, 'storage_failed');
  }

  function usage(profileId) {
    const at = now();
    const month = monthOf(at);
    const row = load() ? data.months[month]?.owners[hash(profileId)] : null;
    return { month, ...view(row, dayOf(at)) };
  }

  function totals() {
    const month = monthOf(now());
    const stored = load() ? data.months[month] : null;
    return {
      month,
      ...emptyTotal(),
      ...(stored ? stored.total : {}),
      subscribers: stored ? Object.keys(stored.owners).length : 0,
    };
  }

  // The code begin() would reject with, or null. Never writes.
  function check(profileId, limits) {
    if (!load() || brokenReason) return 'unavailable';
    const at = now();
    const month = data.months[monthOf(at)];
    const total = month ? month.total : emptyTotal();
    const row = view(month?.owners[hash(profileId)], dayOf(at));
    const reserve = limits.reserveMicroUsd;
    if (total.microUsd + total.reserved + reserve > limits.globalCapMicroUsd) return 'global_limit';
    if (row.microUsd + row.reserved + reserve > limits.capMicroUsd) return 'monthly_limit';
    if (row.dayRequests >= limits.dailyRequests) return 'daily_limit';
    if (row.dayRefused >= limits.dailyRefusals) return 'cooling_off';
    return null;
  }

  // An idea stopped by the word filter. Never throws: the refusal must still
  // be answered. A failed write keeps the numbers in memory.
  function noteRefusal(profileId) {
    try {
      if (!load() || brokenReason) return;
      const at = now();
      const month = monthFor(monthOf(at), true);
      const owner = hash(profileId);
      const row = month.owners[owner] || (month.owners[owner] = emptyRow());
      rollDay(row, dayOf(at));
      row.refused += 1;
      row.dayRefused += 1;
      month.total.refused += 1;
      save();
    } catch {
      // Counting a refusal is best effort.
    }
  }

  function begin(profileId, limits) {
    const code = check(profileId, limits);
    if (code) throw reject(code === 'unavailable' || code === 'global_limit' ? 503 : 429, code);
    const at = now();
    const key = monthOf(at);
    const hadMonth = Boolean(data.months[key]);
    const month = monthFor(key, true);
    const owner = hash(profileId);
    const hadRow = Boolean(month.owners[owner]);
    const row = month.owners[owner] || (month.owners[owner] = emptyRow());
    const rowBefore = { ...row };
    const totalBefore = { ...month.total };
    const amount = limits.reserveMicroUsd;
    rollDay(row, dayOf(at));
    row.requests += 1;
    row.dayRequests += 1;
    row.reserved += amount;
    month.total.requests += 1;
    month.total.reserved += amount;
    if (!save()) {
      if (!hadMonth) delete data.months[key];
      else {
        month.total = totalBefore;
        if (hadRow) month.owners[owner] = rowBefore;
        else delete month.owners[owner];
      }
      throw reject(503, 'storage_failed');
    }
    return { owner, month: key, amount };
  }

  function settle(reservation, { costMicroUsd = 0, unknownCost = false, outcome = 'failed' } = {}) {
    if (!reservation || typeof reservation !== 'object' || settled.has(reservation)) return;
    settled.add(reservation);
    if (!load()) return;
    const amount = microUsd(reservation.amount) ?? 0;
    const reported = microUsd(costMicroUsd);
    const unknown = unknownCost === true || reported === null;
    const charged = unknown ? Math.max(amount, reported ?? 0) : reported;
    const month = monthFor(reservation.month, true);
    const field = outcome === 'drawing' ? 'drawings' : outcome === 'refused' ? 'refused' : 'failed';
    const apply = (row) => {
      row.reserved = Math.max(0, row.reserved - amount);
      row.microUsd += charged;
      row[field] += 1;
    };
    apply(month.total);
    // An account erased meanwhile is never written back.
    const row = month.owners[reservation.owner];
    if (row) {
      apply(row);
      if (field === 'refused') {
        rollDay(row, dayOf(now()));
        row.dayRefused += 1;
      }
    }
    save();
  }

  // Account erasure. Throws only when this account's record may still be on disk.
  function scrub(profileId) {
    const owner = hash(profileId);
    load();
    if (brokenReason === 'unreadable' || brokenReason === 'malformed') {
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw reject(503, 'storage_failed');
      }
      if (text.includes(owner)) throw reject(503, 'storage_failed');
      return;
    }
    let removed = false;
    if (data.consent[owner]) {
      delete data.consent[owner];
      removed = true;
    }
    for (const month of Object.values(data.months)) {
      if (month.owners[owner]) {
        delete month.owners[owner];
        removed = true;
      }
    }
    if (!removed && !(dirty && fileExists)) return;
    if (!save()) throw reject(503, 'storage_failed');
  }

  return { broken, consent, grantConsent, revokeConsent, usage, totals, check, noteRefusal, begin, settle, scrub };
}
