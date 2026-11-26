// server/recentRooms.js with a temp folder and a fake clock (docs/specs/site.md 10.1).
//
//   node --test test/recent-rooms-store.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createRecentRooms } from "../server/recentRooms.js";

function scratch() {
  return mkdtempSync(join(tmpdir(), "drawesome-recent-rooms-"));
}

function store(dataDir, opts = {}) {
  let clock = 1_800_000_000_000;
  const logs = [];
  const rooms = createRecentRooms(dataDir, { now: () => clock, writeDelayMs: 60_000, log: (line) => logs.push(line), ...opts });
  return { rooms, tick: (ms = 1000) => { clock += ms; return clock; }, logs };
}

const fileOf = (dataDir, pid) => join(dataDir, ".recent-rooms", `${pid}.json`);

test("note keeps newest first, dedupes by code and caps at 30", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    for (let i = 0; i < 35; i += 1) rooms.note("alice", `R${i}`, tick());
    const list = rooms.list("alice");
    assert.equal(list.length, 30);
    assert.equal(list[0][0], "R34");
    assert.equal(list[29][0], "R5");
    rooms.note("alice", "r20", tick()); // codes are upper-cased, and a repeat moves to the top
    const again = rooms.list("alice");
    assert.equal(again.length, 30);
    assert.equal(again[0][0], "R20");
    assert.equal(again.filter(([code]) => code === "R20").length, 1);
    for (let i = 1; i < again.length; i += 1) assert.ok(again[i - 1][1] >= again[i][1], "newest first");
    assert.deepEqual(rooms.list("bob"), [], "accounts are separate");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("list after a reload from disk; files are written 0600 by persistNow", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    rooms.note("alice", "K7QW2M", tick());
    rooms.note("alice", "MAIN", tick());
    assert.equal(existsSync(fileOf(dataDir, "alice")), false, "the write waits for its batch");
    assert.equal(rooms.persistNow(), true);
    assert.equal(statSync(fileOf(dataDir, "alice")).mode & 0o777, 0o600);
    const saved = JSON.parse(readFileSync(fileOf(dataDir, "alice"), "utf8"));
    assert.equal(saved.v, 1);
    assert.deepEqual(saved.rooms.map(([code]) => code), ["MAIN", "K7QW2M"]);
    const reloaded = store(dataDir).rooms;
    assert.deepEqual(reloaded.list("alice"), saved.rooms);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the batched write lands on its own after the delay", async () => {
  const dataDir = scratch();
  try {
    const rooms = createRecentRooms(dataDir, { writeDelayMs: 20 });
    rooms.note("alice", "K7QW2M", 1000);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.deepEqual(JSON.parse(readFileSync(fileOf(dataDir, "alice"), "utf8")).rooms, [["K7QW2M", 1000]]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("hide removes one code and reports whether it was there", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    rooms.note("alice", "AAA111", tick());
    rooms.note("alice", "BBB222", tick());
    assert.equal(rooms.hide("alice", "aaa111"), true);
    assert.equal(rooms.hide("alice", "AAA111"), false);
    assert.equal(rooms.hide("alice", "NOPE"), false);
    assert.deepEqual(rooms.list("alice").map(([code]) => code), ["BBB222"]);
    rooms.persistNow();
    assert.deepEqual(store(dataDir).rooms.list("alice").map(([code]) => code), ["BBB222"], "the hide is saved");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("scrub removes the file and the memory entry, and a pending write never brings it back", async () => {
  const dataDir = scratch();
  try {
    const rooms = createRecentRooms(dataDir, { writeDelayMs: 20 });
    rooms.note("alice", "AAA111", 1000);
    rooms.persistNow();
    assert.equal(existsSync(fileOf(dataDir, "alice")), true);
    rooms.note("alice", "BBB222", 2000); // a write is pending
    assert.equal(rooms.scrub("alice"), true);
    assert.equal(existsSync(fileOf(dataDir, "alice")), false);
    assert.deepEqual(rooms.list("alice"), []);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(existsSync(fileOf(dataDir, "alice")), false, "the cancelled write did not recreate the file");
    assert.equal(rooms.scrub("nobody"), true, "scrubbing an account with no file is fine");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("scrub throws when the file cannot be removed (the erasure route answers 503)", () => {
  const dataDir = scratch();
  try {
    const { rooms } = store(dataDir);
    // A directory where the file should be: unlink fails with something other than ENOENT.
    mkdirSync(join(fileOf(dataDir, "alice")), { recursive: true });
    assert.throws(() => rooms.scrub("alice"));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a corrupt file reads as empty and is overwritten on the next note", () => {
  const dataDir = scratch();
  try {
    mkdirSync(join(dataDir, ".recent-rooms"), { recursive: true });
    writeFileSync(fileOf(dataDir, "alice"), "{not json");
    writeFileSync(fileOf(dataDir, "bob"), JSON.stringify({ v: 1, rooms: [["ok1", 5], ["bad code!", 9], "junk", ["OK1", 3], ["OK2", "x"]] }));
    const { rooms } = store(dataDir);
    assert.deepEqual(rooms.list("alice"), []);
    assert.deepEqual(rooms.list("bob"), [["OK1", 5], ["OK2", 0]], "bad entries are dropped, one per code");
    rooms.note("alice", "NEW1", 7);
    rooms.persistNow();
    assert.deepEqual(JSON.parse(readFileSync(fileOf(dataDir, "alice"), "utf8")).rooms, [["NEW1", 7]]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("ids outside [A-Za-z0-9_-]{1,64} and bad codes are ignored", () => {
  const dataDir = scratch();
  try {
    const { rooms } = store(dataDir);
    for (const pid of ["", "../etc", "a/b", "x".repeat(65), "has space", null, 42]) {
      assert.equal(rooms.note(pid, "AAA111", 1), false, `pid ${String(pid)}`);
      assert.deepEqual(rooms.list(pid), []);
      assert.equal(rooms.hide(pid, "AAA111"), false);
    }
    assert.equal(rooms.note("alice", "", 1), false);
    assert.equal(rooms.note("alice", "TOO-LONG-CODE-12345", 1), false);
    assert.equal(rooms.note("alice", "../X", 1), false);
    rooms.persistNow();
    assert.equal(existsSync(join(dataDir, ".recent-rooms")), false, "nothing was written");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the memory cache evicts least recently used accounts, saving a pending change first", () => {
  const dataDir = scratch();
  try {
    const { rooms } = store(dataDir, { cacheSize: 2 });
    rooms.note("alice", "A1", 1);
    rooms.note("bob", "B1", 2);
    rooms.note("carol", "C1", 3); // alice is evicted: her change is written first
    assert.equal(existsSync(fileOf(dataDir, "alice")), true);
    assert.deepEqual(rooms.list("alice"), [["A1", 1]], "and she reads back from disk");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("importFromAnalytics imports once (marker) and merges idempotently without it", () => {
  const dataDir = scratch();
  try {
    const analytics = {
      users: {
        "pb:alice": { rooms: { K7QW2M: 3, MAIN: 9, OLDONE: 1 } },
        "pb:bad/id": { rooms: { AAA: 1 } },
        "anon:xyz": { rooms: { MAIN: 2 } },
        "pb:bob": { rooms: {} },
      },
      sessions: [
        { profileId: "alice", room: "K7QW2M", joinedAt: 100, lastSeen: 500 },
        { profileId: "alice", room: "K7QW2M", joinedAt: 50, lastSeen: 60 },
        { profileId: "alice", room: "MAIN", joinedAt: 300, leftAt: 400 },
        { profileId: "bob", room: "MAIN", joinedAt: 900 },
      ],
    };
    const lastActivity = (code) => (code === "OLDONE" ? 42 : 0);
    let { rooms } = store(dataDir);
    assert.equal(rooms.importFromAnalytics(analytics, lastActivity), 2, "alice and bob");
    assert.deepEqual(rooms.list("alice"), [["K7QW2M", 500], ["MAIN", 400], ["OLDONE", 42]]);
    assert.deepEqual(rooms.list("bob"), []);
    assert.equal(existsSync(join(dataDir, ".recent-rooms", ".imported")), true);
    assert.equal(existsSync(join(dataDir, ".recent-rooms", "bad", "id.json")), false);

    // With the marker, a second boot does nothing (a later visit is not overwritten).
    ({ rooms } = store(dataDir));
    rooms.note("alice", "NEWER1", 9000);
    rooms.persistNow();
    assert.equal(rooms.importFromAnalytics({ users: { "pb:alice": { rooms: { ZZZ: 1 } } }, sessions: [] }), 0);
    assert.deepEqual(rooms.list("alice").map(([code]) => code), ["NEWER1", "K7QW2M", "MAIN", "OLDONE"]);

    // Without the marker (a crash before it was written), a repeat merges by code.
    rmSync(join(dataDir, ".recent-rooms", ".imported"));
    ({ rooms } = store(dataDir));
    assert.equal(rooms.importFromAnalytics(analytics, lastActivity), 2);
    assert.deepEqual(rooms.list("alice"), [["NEWER1", 9000], ["K7QW2M", 500], ["MAIN", 400], ["OLDONE", 42]], "same list, nothing doubled");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("rooms the account owns go in their own bucket of 30, so they never push out a room it visited", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    rooms.note("alice", "FRIEND1", tick());
    for (let i = 0; i < 40; i += 1) rooms.note("alice", `OWN${i}`, tick(), { owned: true });
    const list = rooms.list("alice");
    assert.equal(list.length, 31, "30 of its own and the 1 it visited");
    assert.deepEqual(list.at(-1), ["FRIEND1", 1_800_000_001_000], "the visit is kept, as [code, at]");
    assert.deepEqual(list[0], ["OWN39", 1_800_000_041_000, true], "an own-bucket entry carries true");
    assert.equal(list.filter((entry) => entry[2] === true).length, 30);
    for (let i = 1; i < list.length; i += 1) assert.ok(list[i - 1][1] >= list[i][1], "newest first across buckets");
    // 30 more visits fill the visit bucket alone; the oldest visit goes, no owned room does.
    for (let i = 0; i < 30; i += 1) rooms.note("alice", `VISIT${i}`, tick());
    const after = rooms.list("alice");
    assert.equal(after.filter((entry) => entry[2] !== true).length, 30);
    assert.equal(after.some(([code]) => code === "FRIEND1"), false, "the 31st visit pushes out the oldest visit");
    assert.equal(after.filter((entry) => entry[2] === true).length, 30, "its own rooms are untouched");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a code moves between buckets when noted the other way; hide removes it from either; the file keeps both", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    rooms.note("alice", "ROOM1", tick());
    rooms.note("alice", "ROOM1", 5, { owned: true }); // claimed since: moves over with the time given
    assert.deepEqual(rooms.list("alice"), [["ROOM1", 5, true]]);
    rooms.note("alice", "ROOM1", 6); // and back
    assert.deepEqual(rooms.list("alice"), [["ROOM1", 6]]);
    rooms.note("alice", "MINE1", 7, { owned: true });
    assert.equal(rooms.hide("alice", "MINE1"), true);
    assert.equal(rooms.hide("alice", "MINE1"), false);
    rooms.note("alice", "MINE2", 8, { owned: true });
    rooms.persistNow();
    const saved = JSON.parse(readFileSync(fileOf(dataDir, "alice"), "utf8"));
    assert.deepEqual(saved, { v: 1, rooms: [["ROOM1", 6]], own: [["MINE2", 8]] });
    assert.deepEqual(store(dataDir).rooms.list("alice"), [["MINE2", 8, true], ["ROOM1", 6]], "both buckets read back");
    rooms.note("bob", "ONLY1", 9);
    rooms.persistNow();
    assert.deepEqual(JSON.parse(readFileSync(fileOf(dataDir, "bob"), "utf8")), { v: 1, rooms: [["ONLY1", 9]] }, "no own bucket when it is empty");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("an old file without an own bucket reads as visits; a code in both buckets is kept once, as a visit", () => {
  const dataDir = scratch();
  try {
    mkdirSync(join(dataDir, ".recent-rooms"), { recursive: true });
    writeFileSync(fileOf(dataDir, "alice"), JSON.stringify({ v: 1, rooms: [["AAA111", 5], ["BBB222", 3]] }));
    writeFileSync(fileOf(dataDir, "bob"), JSON.stringify({ v: 1, rooms: [["AAA111", 5]], own: [["AAA111", 9], ["CCC333", 4], "junk"] }));
    const { rooms } = store(dataDir);
    assert.deepEqual(rooms.list("alice"), [["AAA111", 5], ["BBB222", 3]]);
    assert.deepEqual(rooms.list("bob"), [["AAA111", 5], ["CCC333", 4, true]]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("after a scrub, the same account's visits write nothing for 10 minutes", () => {
  const dataDir = scratch();
  try {
    const { rooms, tick } = store(dataDir);
    rooms.note("alice", "AAA111", tick());
    rooms.persistNow();
    rooms.scrub("alice");
    assert.equal(rooms.note("alice", "MAIN", tick()), false, "a join right after the erasure route is not recorded");
    assert.equal(rooms.note("alice", "OWN1", tick(), { owned: true }), false);
    assert.equal(rooms.persistNow(), true);
    assert.equal(existsSync(fileOf(dataDir, "alice")), false, "the file is not written again");
    assert.deepEqual(rooms.list("alice"), []);
    assert.equal(rooms.note("bob", "MAIN", tick()), true, "other accounts are not affected");
    tick(10 * 60 * 1000);
    assert.equal(rooms.note("alice", "MAIN", tick()), true, "after the window an account with this id records again");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
