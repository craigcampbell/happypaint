// "Rooms you've been in": a small, capped list per account of the rooms it
// joined in the studio, newest first (docs/specs/site.md 3.4 and 5.4).
//
// One file per account under DATA_DIR/.recent-rooms/<profileId>.json, mode
// 0600:   { "v": 1, "rooms": [["K7QW2M", 1795674062620], ["MAIN", 1795600000000]],
//           "own": [["BRD123", 1795674000000]] }
//
// Product data, not analytics: analytics keeps only the most recently seen
// visitors and sessions, so a returning child's list used to empty without
// warning. This store keeps each account's own 30 most recent rooms until the
// account is deleted (scrub, called by the erasure route) or a room is hidden.
//
// Two buckets of up to 30 each: "rooms" for rooms the account visited, "own"
// for rooms it owns. A room you own is listed from the board index anyway
// (server/boards.js), so its visit only keeps the "You were here" time; in a
// bucket of their own, your boards and Messy Bots games never push a friend's
// room you visited out of the list (an owned room cannot be removed from it).
// Old files have no "own" bucket; server.js moves an owned room's entry over
// when it reads the list.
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

// A stored list, checked entry by entry: newest first, one entry per code
// (and none of the codes in `skip`).
function cleanList(raw, max, skip = null) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (!Array.isArray(entry)) continue;
    const code = cleanCode(entry[0]);
    if (!code || seen.has(code) || (skip && skip.has(code))) continue;
    seen.add(code);
    out.push([code, cleanTime(entry[1])]);
  }
  out.sort((a, b) => b[1] - a[1]);
  return out.slice(0, max);
}

// Both buckets from a parsed file; a code in both is kept as a visit.
function cleanBuckets(data, max) {
  const rooms = cleanList(data && data.rooms, max);
  const own = cleanList(data && data.own, max, new Set(rooms.map((entry) => entry[0])));
  return { rooms, own };
}

const without = (list, code) => list.filter((entry) => entry[0] !== code);

export function createRecentRooms(dataDir, {
  max = 30,
  now = () => Date.now(),
  writeDelayMs = 5000,
  cacheSize = 2000,
  erasedForMs = 10 * 60 * 1000,
  log = (message) => console.warn(message),
} = {}) {
  const dir = join(dataDir, '.recent-rooms');
  const cache = new Map(); // pid -> { rooms, own } ([[code, at]] each), least recently used first
  const dirty = new Set(); // pids whose list differs from their file
  const timers = new Map(); // pid -> pending write timer
  // Accounts erased lately (pid -> until). Account deletion calls the erasure
  // route first and removes the account at the account service right after,
  // so another device of the account can still join a room in between; its
  // visit must not write the file again for an account that is going away.
  const erased = new Map();

  const fileOf = (pid) => join(dir, `${pid}.json`);

  function ensureDir() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  function readFile(pid) {
    try {
      return cleanBuckets(JSON.parse(readFileSync(fileOf(pid), 'utf8')), max);
    } catch {
      return { rooms: [], own: [] }; // missing or corrupt: empty, overwritten on the next note
    }
  }

  function isErased(pid) {
    const until = erased.get(pid);
    if (until == null) return false;
    if (until > now()) return true;
    erased.delete(pid);
    return false;
  }

  // Write one account's list now. Returns true when it reached the disk.
  function writeNow(pid) {
    const timer = timers.get(pid);
    if (timer) clearTimeout(timer);
    timers.delete(pid);
    const lists = cache.get(pid);
    if (!lists) {
      dirty.delete(pid);
      return true;
    }
    try {
      ensureDir();
      const path = fileOf(pid);
      const tmp = `${path}.${process.pid}.tmp`;
      const data = { v: 1, rooms: lists.rooms };
      if (lists.own.length) data.own = lists.own;
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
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

  // The account's lists, loaded on first use and kept most recently used last.
  function load(pid) {
    let lists = cache.get(pid);
    if (lists) {
      cache.delete(pid);
    } else {
      lists = readFile(pid);
    }
    cache.set(pid, lists);
    while (cache.size > cacheSize) {
      const oldest = cache.keys().next().value;
      if (oldest === pid) break;
      if (dirty.has(oldest)) writeNow(oldest); // never drop a change that is not on disk
      cache.delete(oldest);
    }
    return lists;
  }

  // A signed-in member joined a room: put it at the top of their list, in the
  // "own" bucket when `owned` (the account owns the room), else in "rooms".
  // Refused for an account erased in the last few minutes (see `erased`).
  function note(pid, code, at = now(), { owned = false } = {}) {
    const room = cleanCode(code);
    if (!validId(pid) || !room || isErased(pid)) return false;
    const lists = load(pid);
    const entry = [room, cleanTime(at)];
    const rooms = without(lists.rooms, room);
    const own = without(lists.own, room);
    if (owned) own.unshift(entry);
    else rooms.unshift(entry);
    cache.set(pid, { rooms: rooms.slice(0, max), own: own.slice(0, max) });
    scheduleWrite(pid);
    return true;
  }

  // [[code, at]] from both buckets, newest first (a copy); an entry from the
  // "own" bucket carries a third item, true: [code, at, true].
  function list(pid) {
    if (!validId(pid)) return [];
    const lists = load(pid);
    return [
      ...lists.rooms.map((entry) => [entry[0], entry[1]]),
      ...lists.own.map((entry) => [entry[0], entry[1], true]),
    ].sort((a, b) => b[1] - a[1]);
  }

  // Remove one room from the account's own list. True when it was there.
  function hide(pid, code) {
    const room = cleanCode(code);
    if (!validId(pid) || !room) return false;
    const lists = load(pid);
    const rooms = without(lists.rooms, room);
    const own = without(lists.own, room);
    if (rooms.length === lists.rooms.length && own.length === lists.own.length) return false;
    cache.set(pid, { rooms, own });
    scheduleWrite(pid);
    return true;
  }

  // Account deletion: the file and the memory entry go, and for erasedForMs
  // (10 minutes) a visit by the same account writes nothing (note refuses).
  // Throws when the file cannot be removed, so the erasure route answers 503
  // before the account is deleted (nothing is left behind silently).
  function scrub(pid) {
    if (!validId(pid)) return false;
    for (const [id, until] of erased) if (until <= now()) erased.delete(id); // keep the map small
    erased.set(pid, now() + erasedForMs);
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
      const current = load(pid);
      const merged = new Map(current.rooms);
      for (const raw of Object.keys(record.rooms)) {
        const code = cleanCode(raw);
        if (!code) continue;
        let at = lastSeen.get(`${pid}\n${raw}`) || 0;
        if (!at) {
          try { at = cleanTime(roomLastActivity(code)); } catch { at = 0; }
        }
        if (at >= (merged.get(code) ?? -1)) merged.set(code, at);
      }
      const rooms = cleanList([...merged.entries()], max);
      cache.set(pid, { rooms, own: cleanList(current.own, max, new Set(rooms.map((entry) => entry[0]))) });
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
