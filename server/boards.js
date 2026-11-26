// Saved boards: which private rooms each account owns, and the free-plan limit
// on starting new ones (docs/specs/site.md, sections 3.3, 4.1 and 5.1).
//
// A board is a private canvas an account owns: audience 'friends', an owner,
// and none of the kinds of room that belong to something else (a sketchbook
// page, a film segment, a "Play Messy Bots" game room, a solo game room, a
// friend-pair room). The index below is memory only, built from the room
// files at boot and kept up to date where ownership changes or rooms go away.
// It holds nothing but codes and the opaque owner ids already stamped in those
// files, so there is nothing new to erase on account deletion.
//
// A second index, from the same passes, holds EVERY room an account owns
// (boards, artist studios, public rooms it made, game rooms...), so "Your
// rooms" can list a dormant owned room without scanning every room file.
//
// Films (owner decision, 2026-11-26): a film counts as ONE board towards the
// limit, all the parts an account owns of it together. A board turned into a
// film (production_create) stays one board, and adding parts never takes a
// second slot. A third index groups each account's film parts by film; a part
// is a room that would be a board but for its productionId.
//
// The limit only ever stops the CREATION of a new board. Nothing here deletes,
// hides or locks a board: boards above the limit all stay and keep working.
//
// This module has no import from server.js, so it can be tested with fakes
// (test/boards.test.mjs). server.js passes in:
//   liveRooms()        Map<code, room> of rooms in memory
//   dormantMetas()     [{ id, audience, ownerProfileId, sketchbook, productionId,
//                         solo, gameRoom, opCount, createdAt }] for room files
//                      that are not in memory
//   dormantMeta(code)  that meta for one code, or null when its file is gone
//   peopleOps(room)    people's ops in a live room (paint bots' never count)
//   now()              the clock usesSlot reads
//   isPairRoom(code)   true for a friend-pair room; may throw (read as true)
//   isEntitled(pid)    true for a Jam Pass holder
//   enforced()         true where the limit is switched on
//   freeLimit          boards a free account may own (counted as usesSlot)
//   passLimit          boards a Jam Pass holder may own (0 = no cap)

import { performance } from 'node:perf_hooks';
import { normalizeBotPrefs } from './roomBots.js';

const DAY_MS = 24 * 60 * 60 * 1000;

function pidOf(value) {
  return value == null || value === '' ? '' : String(value);
}

export function createBoards({
  liveRooms,
  dormantMetas,
  dormantMeta,
  peopleOps,
  now = () => Date.now(),
  isPairRoom = () => false,
  isEntitled = () => false,
  enforced = () => false,
  freeLimit = 0,
  passLimit = 0,
}) {
  const byOwner = new Map(); // pid -> Set<code>
  const ownerOf = new Map(); // code -> pid (so drop(code) needs no scan)
  // Every owned room, any kind (see the top): pid -> Set<code>, code -> pid.
  const anyByOwner = new Map();
  const anyOwnerOf = new Map();
  // Film parts: pid -> Map<productionId, Set<code>>, code -> { pid, film }.
  const filmsByOwner = new Map();
  const filmPartOf = new Map();

  // A friend-pair room is never a board. The friends directory can be
  // unavailable (its ready() throws): read that as a pair, so a friendship
  // never uses up a board and is never refused because of the limit.
  function pairRoom(code) {
    try {
      return Boolean(isPairRoom(code));
    } catch {
      return true;
    }
  }

  // The facts the board rules read, from a live room. peopleOps is only worked
  // out when asked for (usesSlot), never for a rebuild.
  function liveFacts(room, withOps = false) {
    const prefs = normalizeBotPrefs(room && room.botPrefs);
    const facts = {
      ownerProfileId: (room && room.ownerProfileId) || null,
      audience: room ? room.audience : null,
      sketchbook: (room && room.sketchbook) || null,
      productionId: (room && room.productionId) || null,
      gameRoom: prefs.gameRoom,
      solo: Boolean(prefs.soloKey),
      createdAt: Number(room && room.createdAt) || 0,
    };
    if (withOps) facts.peopleOps = Number(peopleOps(room)) || 0;
    return facts;
  }

  // The same facts from a room file's meta (dormantRoomMetas' shape).
  function metaFacts(meta) {
    return {
      ownerProfileId: meta.ownerProfileId || null,
      audience: meta.audience,
      sketchbook: meta.sketchbook || null,
      productionId: meta.productionId || null,
      gameRoom: meta.gameRoom === true,
      solo: meta.solo === true,
      createdAt: Number(meta.createdAt) || 0,
      // A room file's opCount is people's ops only (server.js saveRoomNow).
      peopleOps: Number(meta.opCount) || 0,
    };
  }

  // Every board test except the owner and the film: a private canvas of its own.
  function privateCanvasFacts(code, facts) {
    return Boolean(facts)
      && facts.audience === 'friends'
      && !facts.sketchbook // sketchbook pages belong to books
      && !facts.gameRoom // "Play Messy Bots" rooms (set only by POST /api/bots/messy-room)
      && !facts.solo // solo Messy Bots rooms; redundant with gameRoom, kept as a guard
      && !pairRoom(code);
  }

  // Every board test except the owner: what a room would be once someone owns it.
  function wouldBeBoardFacts(code, facts) {
    return privateCanvasFacts(code, facts) && !facts.productionId; // film parts count per film, below
  }

  function isBoardFacts(code, facts) {
    return Boolean(facts && facts.ownerProfileId) && wouldBeBoardFacts(code, facts);
  }

  // A part of a film that counts towards its owner's limit, as one board per film.
  function wouldBeFilmPartFacts(code, facts) {
    return privateCanvasFacts(code, facts) && Boolean(facts.productionId);
  }

  function isFilmPartFacts(code, facts) {
    return Boolean(facts && facts.ownerProfileId) && wouldBeFilmPartFacts(code, facts);
  }

  // A live room that would count as a board if the person at the door claimed it.
  function wouldBeBoard(room, code) {
    return wouldBeBoardFacts(code, liveFacts(room));
  }

  // Would claiming this live room add to this account's count? A board does;
  // a film part does only when the account owns no part of that film yet.
  function wouldCount(room, code, pid) {
    const facts = liveFacts(room);
    if (wouldBeBoardFacts(code, facts)) return true;
    return wouldBeFilmPartFacts(code, facts) && !ownsFilm(pid, facts.productionId);
  }

  // A live room nobody has made anything in yet: opening it would start a new
  // board. A room with art or people in it, a friend's board, a friend-pair
  // room or a game room is never brand new, so it is never refused.
  function isBrandNewBoard(room, code) {
    if (!room || room.ownerProfileId || room.audience !== 'friends') return false;
    if (room.everJoined || room.fromDisk) return false;
    if (Array.isArray(room.history) ? room.history.length > 0 : true) return false;
    if (room.users && room.users.size > 0) return false;
    const facts = liveFacts(room);
    return wouldBeBoardFacts(code, facts);
  }

  // Does a board use one of its owner's slots? Yes once anyone has drawn on it,
  // and for its first day even when empty (so nobody mints many empties at
  // once); an empty board stops counting a day after it was made.
  function usesSlot(facts, at = now()) {
    if (!facts) return false;
    if ((Number(facts.peopleOps) || 0) > 0) return true;
    return at - (Number(facts.createdAt) || 0) < DAY_MS;
  }

  function insertInto(byPid, ofCode, pid, code) {
    const was = ofCode.get(code);
    if (was === pid) return;
    if (was) removeFrom(byPid, ofCode, code);
    let set = byPid.get(pid);
    if (!set) {
      set = new Set();
      byPid.set(pid, set);
    }
    set.add(code);
    ofCode.set(code, pid);
  }

  function removeFrom(byPid, ofCode, code) {
    const pid = ofCode.get(code);
    if (!pid) return false;
    ofCode.delete(code);
    const set = byPid.get(pid);
    if (set) {
      set.delete(code);
      if (!set.size) byPid.delete(pid);
    }
    return true;
  }

  const insert = (pid, code) => insertInto(byOwner, ownerOf, pid, code);
  const remove = (code) => removeFrom(byOwner, ownerOf, code);
  const insertAny = (pid, code) => insertInto(anyByOwner, anyOwnerOf, pid, code);
  const removeAny = (code) => removeFrom(anyByOwner, anyOwnerOf, code);

  function removeFilmPart(code) {
    const was = filmPartOf.get(code);
    if (!was) return false;
    filmPartOf.delete(code);
    const films = filmsByOwner.get(was.pid);
    const parts = films && films.get(was.film);
    if (parts) {
      parts.delete(code);
      if (!parts.size) films.delete(was.film);
      if (!films.size) filmsByOwner.delete(was.pid);
    }
    return true;
  }

  function insertFilmPart(pid, film, code) {
    const was = filmPartOf.get(code);
    if (was && was.pid === pid && was.film === film) return;
    if (was) removeFilmPart(code);
    let films = filmsByOwner.get(pid);
    if (!films) {
      films = new Map();
      filmsByOwner.set(pid, films);
    }
    let parts = films.get(film);
    if (!parts) {
      parts = new Set();
      films.set(film, parts);
    }
    parts.add(code);
    filmPartOf.set(code, { pid, film });
  }

  // File one room in every index its facts put it in (and out of the others).
  function file(code, facts) {
    const owner = pidOf(facts.ownerProfileId);
    if (owner) insertAny(owner, code);
    else removeAny(code);
    if (isBoardFacts(code, facts)) insert(owner, code);
    else remove(code);
    if (isFilmPartFacts(code, facts)) insertFilmPart(owner, String(facts.productionId), code);
    else removeFilmPart(code);
  }

  // Rebuild the whole index from live rooms plus parsed room-file facts. A live
  // room shadows its file. Returns the milliseconds it took.
  function rebuildFrom(live, dormant) {
    const started = performance.now();
    byOwner.clear();
    ownerOf.clear();
    anyByOwner.clear();
    anyOwnerOf.clear();
    filmsByOwner.clear();
    filmPartOf.clear();
    const seen = new Set();
    if (live) {
      for (const [code, room] of live) {
        seen.add(code);
        file(code, liveFacts(room));
      }
    }
    for (const meta of dormant || []) {
      if (!meta || !meta.id || seen.has(meta.id)) continue;
      seen.add(meta.id);
      file(meta.id, metaFacts(meta));
    }
    return performance.now() - started;
  }

  // The whole boot/sweep build, reading the room files included (the boot log
  // reports this, so it shows what a restart really spends).
  function rebuild() {
    const started = performance.now();
    const dormant = dormantMetas();
    rebuildFrom(liveRooms(), dormant);
    return performance.now() - started;
  }

  // Ownership, or what a live room is (a board turned into a film), just
  // changed: file it again for this account. Returns true when it is now this
  // account's board.
  function add(pid, code, room) {
    const owner = pidOf(pid);
    if (!owner || !code || !room) return false;
    const facts = liveFacts(room);
    if (pidOf(facts.ownerProfileId) !== owner) return false;
    file(code, facts);
    return isBoardFacts(code, facts);
  }

  // A room went away (closed, deleted, swept): forget it.
  function drop(code) {
    removeAny(code);
    removeFilmPart(code);
    return remove(code);
  }

  // Current facts for one code, live first, else its room file; null when the
  // room no longer exists.
  function factsFor(code) {
    const live = liveRooms().get(code);
    if (live) return liveFacts(live, true);
    const meta = dormantMeta(code);
    return meta ? metaFacts(meta) : null;
  }

  // The boards this account owns, each checked on read: a code whose room is
  // gone, or is no longer this account's board, is dropped from the index
  // here, so a missed removal heals itself. [{ code, usesSlot }]
  function owned(pid) {
    const owner = pidOf(pid);
    const set = owner ? byOwner.get(owner) : null;
    if (!set || !set.size) return [];
    const at = now();
    const out = [];
    for (const code of [...set]) {
      const facts = factsFor(code);
      if (!facts || pidOf(facts.ownerProfileId) !== owner || !isBoardFacts(code, facts)) {
        remove(code);
        // Still this account's, as something else (a board turned into a film): file it as that.
        if (facts && pidOf(facts.ownerProfileId) === owner) file(code, facts);
        continue;
      }
      out.push({ code, usesSlot: usesSlot(facts, at) });
    }
    return out;
  }

  // Every room this account owns, any kind, checked on read the same way
  // (a code that is gone or now someone else's is dropped). [code]
  function ownedRooms(pid) {
    const owner = pidOf(pid);
    const set = owner ? anyByOwner.get(owner) : null;
    if (!set || !set.size) return [];
    const out = [];
    for (const code of [...set]) {
      const facts = factsFor(code);
      if (!facts || pidOf(facts.ownerProfileId) !== owner) {
        removeAny(code);
        continue;
      }
      out.push(code);
    }
    return out;
  }

  // Does this account own a part of this film (index only, not re-checked)?
  function ownsFilm(pid, film) {
    const films = filmsByOwner.get(pidOf(pid));
    return Boolean(film && films && films.has(String(film)));
  }

  // The films this account owns parts of, each part checked on read like
  // owned(): [{ film, code, parts, usesSlot }]. `code` is the part that stands
  // for the film in My boards (its oldest part, normally the board it was made
  // from); usesSlot is true when any part uses one, so a film counts once.
  function films(pid) {
    const owner = pidOf(pid);
    const byFilm = owner ? filmsByOwner.get(owner) : null;
    if (!byFilm || !byFilm.size) return [];
    const at = now();
    const out = [];
    for (const [film, set] of [...byFilm]) {
      const parts = [];
      let uses = false;
      for (const code of [...set]) {
        const facts = factsFor(code);
        if (!facts || pidOf(facts.ownerProfileId) !== owner || !isFilmPartFacts(code, facts) || String(facts.productionId) !== film) {
          removeFilmPart(code);
          if (facts && pidOf(facts.ownerProfileId) === owner) file(code, facts);
          continue;
        }
        parts.push({ code, createdAt: Number(facts.createdAt) || 0 });
        if (usesSlot(facts, at)) uses = true;
      }
      if (!parts.length) continue;
      parts.sort((a, b) => a.createdAt - b.createdAt || (a.code < b.code ? -1 : 1));
      out.push({ film, code: parts[0].code, parts: parts.map((part) => part.code), usesSlot: uses });
    }
    return out;
  }

  function entitled(pid) {
    try {
      return Boolean(isEntitled(pid));
    } catch {
      return false;
    }
  }

  // The limit that applies to this account: null when the limit is off or a
  // Jam Pass has no cap (JAM_PASS_BOARD_LIMIT=0).
  function limitFor(pid) {
    if (!enforced()) return null;
    if (entitled(pid)) return passLimit > 0 ? passLimit : null;
    return freeLimit;
  }

  // { owned, limit, enforced, full, plan }: `owned` counts the boards that
  // use a slot, and each film that uses one as one board; `full` is what the
  // door, POST /api/rooms, fork_private and new film parts read. `ownedList`
  // and `filmList` are owned(pid) and films(pid) answers the caller already
  // has (one read of the index per request).
  function quota(pid, ownedList, filmList) {
    const owner = pidOf(pid);
    const on = Boolean(enforced());
    const plan = owner && entitled(owner) ? 'jam_pass' : 'free';
    const list = owner ? (Array.isArray(ownedList) ? ownedList : owned(owner)) : [];
    const filmed = owner ? (Array.isArray(filmList) ? filmList : films(owner)) : [];
    const count = list.filter((entry) => entry.usesSlot).length + filmed.filter((entry) => entry.usesSlot).length;
    const limit = on && owner ? limitFor(owner) : null;
    return { owned: count, limit, enforced: on, full: limit != null && count >= limit, plan };
  }

  // How many boards the index holds in all (the boot log line).
  function size() {
    return ownerOf.size;
  }

  return {
    enforced: () => Boolean(enforced()),
    isBoardFacts,
    isFilmPartFacts,
    wouldBeBoard,
    wouldCount,
    isBrandNewBoard,
    usesSlot,
    rebuild,
    rebuildFrom,
    add,
    drop,
    owned,
    ownedRooms,
    films,
    ownsFilm,
    quota,
    limitFor,
    factsFor,
    size,
  };
}
