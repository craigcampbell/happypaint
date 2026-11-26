// "Rooms you've been in": a small, capped list per account of the rooms it
// joined in the studio, newest first (docs/specs/site.md 3.4 and 5.4).
//
// One file per account under DATA_DIR/.recent-rooms/<profileId>.json, mode
// 0600:   { "v": 1, "rooms": [["K7QW2M", 1795674062620], ["MAIN", 1795600000000]] }
//
// Product data, not analytics: analytics keeps only the most recently seen
// visitors and sessions, so a returning child's list used to empty without
// warning. This store keeps each account's own 30 most recent rooms until the
// account is deleted (scrub, called by the erasure route) or a room is hidden.
//
// Writes are batched: an account's file is written a few seconds after its
// last change (tmp + rename), and persistNow() writes every pending account at
// shutdown. A write that fails is logged and retried with the next change or
// at shutdown; the list in memory keeps serving meanwhile.
//
// This module has no import from server.js (test/recent-rooms-store.test.mjs).

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CODE_RE = /^[A-Z0-9_-]{1,16}$/;
const MARKER = '.imported';

function validId(pid) {
  return typeof pid === 'string' && ID_RE.test(pid);
}

function cleanCode(code) {
  const value = typeof code === 'string' ? code.toUpperCase() : '';
  return CODE_RE.test(value) ? value : null;
}

function cleanTime(at) {
  const value = Math.round(Number(at));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// A stored list, checked entry by entry: newest first, one entry per code.
function cleanList(raw, max) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (!Array.isArray(entry)) continue;
    const code = cleanCode(entry[0]);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push([code, cleanTime(entry[1])]);
  }
  out.sort((a, b) => b[1] - a[1]);
  return out.slice(0, max);
}

export function createRecentRooms(dataDir, {
  max = 30,
  now = () => Date.now(),
  writeDelayMs = 5000,
  cacheSize = 2000,
  log = (message) => console.warn(message),
} = {}) {
  const dir = join(dataDir, '.recent-rooms');
  const cache = new Map(); // pid -> [[code, at]], least recently used first
  const dirty = new Set(); // pids whose list differs from their file
  const timers = new Map(); // pid -> pending write timer

  const fileOf = (pid) => join(dir, `${pid}.json`);

  function ensureDir() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  function readFile(pid) {
    try {
      const data = JSON.parse(readFileSync(fileOf(pid), 'utf8'));
      return cleanList(data && data.rooms, max);
    } catch {
      return []; // missing or corrupt: an empty list, overwritten on the next note
    }
  }

  // Write one account's list now. Returns true when it reached the disk.
  function writeNow(pid) {
    const timer = timers.get(pid);
    if (timer) clearTimeout(timer);
    timers.delete(pid);
    const list = cache.get(pid);
    if (!list) {
      dirty.delete(pid);
      return true;
    }
    try {
      ensureDir();
      const path = fileOf(pid);
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: 1, rooms: list }), { mode: 0o600 });
      renameSync(tmp, path);
      dirty.delete(pid);
      return true;
    } catch (error) {
      log(`[recent-rooms] write failed: ${error && error.message ? error.message : error}`);
      return false; // still dirty: the next change or persistNow() retries
    }
  }

  function scheduleWrite(pid) {
    dirty.add(pid);
    if (timers.has(pid)) clearTimeout(timers.get(pid));
    const timer = setTimeout(() => writeNow(pid), writeDelayMs);
    if (timer.unref) timer.unref();
    timers.set(pid, timer);
  }

  // The account's list, loaded on first use and kept most recently used last.
  function load(pid) {
    let list = cache.get(pid);
    if (list) {
      cache.delete(pid);
    } else {
      list = readFile(pid);
    }
    cache.set(pid, list);
    while (cache.size > cacheSize) {
      const oldest = cache.keys().next().value;
      if (oldest === pid) break;
      if (dirty.has(oldest)) writeNow(oldest); // never drop a change that is not on disk
      cache.delete(oldest);
    }
    return list;
  }

  // A signed-in member joined a room: put it at the top of their list.
  function note(pid, code, at = now()) {
    const room = cleanCode(code);
    if (!validId(pid) || !room) return false;
    const list = load(pid);
    const next = [[room, cleanTime(at)], ...list.filter((entry) => entry[0] !== room)].slice(0, max);
    cache.set(pid, next);
    scheduleWrite(pid);
    return true;
  }

  // [[code, at]], newest first (a copy).
  function list(pid) {
    if (!validId(pid)) return [];
    return load(pid).map((entry) => [entry[0], entry[1]]);
  }

  // Remove one room from the account's own list. True when it was there.
  function hide(pid, code) {
    const room = cleanCode(code);
    if (!validId(pid) || !room) return false;
    const current = load(pid);
    const next = current.filter((entry) => entry[0] !== room);
    if (next.length === current.length) return false;
    cache.set(pid, next);
    scheduleWrite(pid);
    return true;
  }

  // Account deletion: the file and the memory entry go. Throws when the file
  // cannot be removed, so the erasure route answers 503 before the account is
  // deleted (nothing is left behind silently).
  function scrub(pid) {
    if (!validId(pid)) return false;
    const timer = timers.get(pid);
    if (timer) clearTimeout(timer);
    timers.delete(pid);
    dirty.delete(pid);
    cache.delete(pid);
    const path = fileOf(pid);
    try {
      unlinkSync(path);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    return true;
  }

  // Write every pending account now (shutdown). True when all reached the disk.
  function persistNow() {
    let ok = true;
    for (const pid of [...dirty]) ok = writeNow(pid) && ok;
    return ok;
  }

  // One-time migration from the analytics store (the source the account list
  // used before this store existed): every signed-in account's rooms, each with
  // the newest session time there, else the room's own last activity. Runs
  // only while DATA_DIR/.recent-rooms/.imported is missing; the marker is
  // written last, so a crash part way repeats the import, and a repeat merges
  // by code (the newer time wins). Returns the number of accounts imported.
  function importFromAnalytics(analytics, roomLastActivity = () => 0) {
    if (existsSync(join(dir, MARKER))) return 0;
    const users = analytics && analytics.users && typeof analytics.users === 'object' ? analytics.users : {};
    const sessions = analytics && Array.isArray(analytics.sessions) ? analytics.sessions : [];
    const lastSeen = new Map(); // `${pid}\n${code}` -> newest session time
    for (const session of sessions) {
      if (!session || !session.profileId || !session.room) continue;
      const key = `${session.profileId}\n${session.room}`;
      const at = cleanTime(session.lastSeen || session.leftAt || session.joinedAt);
      if (at > (lastSeen.get(key) || 0)) lastSeen.set(key, at);
    }
    let imported = 0;
    for (const [userKey, record] of Object.entries(users)) {
      if (!userKey.startsWith('pb:')) continue;
      const pid = userKey.slice(3);
      if (!validId(pid) || !record || !record.rooms || typeof record.rooms !== 'object') continue;
      const merged = new Map(load(pid));
      for (const raw of Object.keys(record.rooms)) {
        const code = cleanCode(raw);
        if (!code) continue;
        let at = lastSeen.get(`${pid}\n${raw}`) || 0;
        if (!at) {
          try { at = cleanTime(roomLastActivity(code)); } catch { at = 0; }
        }
        if (at >= (merged.get(code) ?? -1)) merged.set(code, at);
      }
      const next = cleanList([...merged.entries()], max);
      cache.set(pid, next);
      dirty.add(pid);
      if (!writeNow(pid)) throw new Error('recent rooms import could not be written');
      imported += 1;
    }
    ensureDir();
    writeFileSync(join(dir, MARKER), `${new Date(now()).toISOString()}\n`, { mode: 0o600 });
    return imported;
  }

  return { note, list, hide, scrub, persistNow, importFromAnalytics };
}
