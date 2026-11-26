// The paint bots' plain functions (server/roomBots.js): saved settings,
// people-only op counts, crash repair, the solo room door, where bots may run.
//
//   node --test test/room-bots-pure.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  botBlockReason,
  botOpsIn,
  dropCrashedRoundOps,
  normalizeBotPrefs,
  noteTrimmedOps,
  peopleOpCount,
  soloGuestDoor,
  soloKeyFor,
  splitBotOps,
} from "../server/roomBots.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_SOURCE = readFileSync(resolve(ROOT, "server.js"), "utf8");

// A room's history exactly as server.js tracks it (trackHistory): replacing
// the array bumps historyGen, changing it in place does not.
function trackHistory(room) {
  let history = room.history;
  room.historyGen = 0;
  Object.defineProperty(room, "history", {
    enumerable: true,
    configurable: true,
    get() { return history; },
    set(next) { history = next; room.historyGen += 1; },
  });
  return room;
}

let nextOpId = 0;
function op(userId, extra = {}) {
  nextOpId += 1;
  return { kind: "draw", strokeId: `s${nextOpId}`, points: [{ x: 10, y: 10 }], settings: { brush: "marker", size: 10 }, end: true, userId, opId: nextOpId, ...extra };
}

test("normalizeBotPrefs: anything missing or malformed is off", () => {
  const off = { doodle: false, gameRoom: false, soloKey: null };
  for (const value of [undefined, null, 0, "", "on", true, 7, [], [{ doodle: true }], () => {}]) {
    assert.deepEqual(normalizeBotPrefs(value), off, `for ${JSON.stringify(value)}`);
  }
  assert.deepEqual(normalizeBotPrefs({ doodle: "yes", gameRoom: 1, soloKey: 42 }), off, "only true switches a flag on");
  const key = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(
    normalizeBotPrefs({ doodle: true, gameRoom: true, soloKey: key, extra: "dropped" }),
    { doodle: true, gameRoom: true, soloKey: key },
  );
  for (const bad of ["", "abc", key.toUpperCase(), `${key}0`, key.slice(1), `${key.slice(0, 31)}g`, ` ${key.slice(1)}`, { key }]) {
    assert.equal(normalizeBotPrefs({ doodle: true, soloKey: bad }).soloKey, null, `bad soloKey ${JSON.stringify(bad)}`);
  }
  // The result is always a fresh object with exactly the three keys.
  const prefs = { doodle: true, gameRoom: false, soloKey: null };
  const copy = normalizeBotPrefs(prefs);
  assert.notEqual(copy, prefs);
  assert.deepEqual(Object.keys(copy), ["doodle", "gameRoom", "soloKey"]);
});

test("dropCrashedRoundOps: the same array when no game bot drew", () => {
  const history = [op("u1"), op("bot:pip"), op("u2", { settings: { brush: "eraser", size: 40 } }), { kind: "shape", userId: "u1", opId: 99 }];
  assert.equal(dropCrashedRoundOps(history), history, "identity, not a copy");
  const empty = [];
  assert.equal(dropCrashedRoundOps(empty), empty);
  assert.equal(dropCrashedRoundOps(null), null);
});

test("dropCrashedRoundOps: takes out the mess and the round's eraser strokes, keeps what people painted", () => {
  const eraser = { brush: "eraser", size: 120 };
  const A = op("u1");
  const E0 = op("u1", { strokeId: "rub-before", settings: eraser, end: false });
  const M1 = op("bot:pip:messy", { strokeId: "bot-1", end: false });
  const E0continued = op("u1", { strokeId: "rub-before", settings: eraser, end: true });
  const E1 = op("u1", { strokeId: "rub-during", settings: eraser });
  const P = op("u2", { strokeId: "paint-during" });
  const M2 = op("bot:pip:messy", { strokeId: "bot-1", end: true });
  const E2 = op("u2", { strokeId: "rub-late", settings: eraser });
  const history = [A, E0, M1, E0continued, E1, P, M2, E2];
  const kept = dropCrashedRoundOps(history);
  assert.deepEqual(kept, [A, E0, E0continued, P]);
  assert.notEqual(kept, history, "a copy: the stored array is left alone");
  assert.equal(history.length, 8);
  // Repairing twice changes nothing more.
  assert.equal(dropCrashedRoundOps(kept), kept);
});

test("dropCrashedRoundOps: helper erasers, doodle bots, other people and settings-less ops", () => {
  const eraser = { brush: "eraser", size: 120 };
  const doodle = op("bot:fern", { strokeId: "bot-d" });
  const mess = op("bot:momo:messy", { strokeId: "bot-m" });
  const helper = op("bot:zed:messy", { strokeId: "bot-h", settings: { brush: "eraser", size: 80 } });
  // Another person reusing a stroke id that someone else rubbed with before
  // the round is a different stroke.
  const before = op("u1", { strokeId: "same-id", settings: eraser, end: false });
  const otherPerson = op("u2", { strokeId: "same-id", settings: eraser });
  // The old settings-once protocol: only the first op of a stroke carries settings.
  const rubStart = op("u3", { strokeId: "old-protocol", settings: eraser, end: false });
  const rubMore = op("u3", { strokeId: "old-protocol", settings: undefined, end: true });
  const paintStart = op("u3", { strokeId: "old-paint", end: false });
  const paintMore = op("u3", { strokeId: "old-paint", settings: undefined, end: true });
  const shape = { kind: "shape", userId: "u1", opId: 500, start: { x: 0, y: 0 }, end: { x: 5, y: 5 } };
  const lateDoodle = op("bot:fern", { strokeId: "bot-d2" });
  const history = [doodle, before, mess, helper, otherPerson, rubStart, rubMore, paintStart, paintMore, shape, lateDoodle];
  assert.deepEqual(
    dropCrashedRoundOps(history),
    [doodle, before, paintStart, paintMore, shape, lateDoodle],
  );
});

test("botOpsIn counts, remembers, and counts again when the history is replaced", () => {
  const room = trackHistory({ history: [op("u1"), op("bot:pip"), op("bot:fern:messy"), op("u2")] });
  assert.equal(botOpsIn(room), 2);
  assert.equal(room.botOps, 2);
  assert.equal(room.botOpsGen, room.historyGen);
  assert.equal(peopleOpCount(room), 2);

  // Remembered: an in-place change that nobody reported is not seen...
  room.history.push(op("bot:pip"));
  assert.equal(botOpsIn(room), 2, "the count is cached while the history generation stands");
  // ...which is why the engine adds one itself when it stores a bot op.
  room.botOps += 1;
  assert.equal(botOpsIn(room), 3);
  assert.equal(peopleOpCount(room), 2);

  // Replaced through the setter: counted again.
  const gen = room.historyGen;
  room.history = room.history.filter((entry) => entry.userId !== "bot:pip");
  assert.equal(room.historyGen, gen + 1);
  assert.equal(botOpsIn(room), 1);
  assert.equal(room.botOpsGen, room.historyGen);
  room.history = [];
  assert.equal(botOpsIn(room), 0);
  assert.equal(peopleOpCount(room), 0);
});

test("botOpsIn on a plain object read from disk counts every time and writes nothing", () => {
  const plain = { history: [op("bot:pip"), op("u1")] };
  assert.equal(botOpsIn(plain), 1);
  plain.history.push(op("bot:zed"));
  assert.equal(botOpsIn(plain), 2);
  assert.deepEqual(Object.keys(plain), ["history"]);
  assert.equal(peopleOpCount(plain), 1);
  for (const nothing of [null, undefined, {}, { history: "x" }]) {
    assert.equal(botOpsIn(nothing), 0);
    assert.equal(peopleOpCount(nothing), 0);
  }
  // Odd entries are not bot ops and never throw.
  assert.equal(botOpsIn({ history: [null, 5, {}, { userId: 7 }, { userId: "robot:pip" }, { userId: "bot:pip" }] }), 1);
});

test("noteTrimmedOps lowers the count by exactly the bot ops a front trim removed", () => {
  const history = [op("bot:pip"), op("u1"), op("bot:pip"), op("u2"), op("bot:fern"), op("u3")];
  const room = trackHistory({ history });
  assert.equal(botOpsIn(room), 3);
  const gen = room.historyGen;

  let removed = room.history.splice(0, 2); // one bot op, one person's
  noteTrimmedOps(room, removed);
  assert.equal(room.historyGen, gen, "a trim changes the array in place");
  assert.equal(botOpsIn(room), 2);
  assert.equal(peopleOpCount(room), 2);

  removed = room.history.splice(0, 1); // a bot op
  noteTrimmedOps(room, removed);
  assert.equal(botOpsIn(room), 1);

  removed = room.history.splice(0, 1); // a person's op: nothing changes
  noteTrimmedOps(room, removed);
  assert.equal(botOpsIn(room), 1);
  assert.equal(botOpsIn(room), room.history.filter((entry) => entry.userId.startsWith("bot:")).length);

  // It never goes below zero, even if told about more than it holds.
  noteTrimmedOps(room, [op("bot:pip"), op("bot:pip"), op("bot:pip")]);
  assert.equal(room.botOps, 0);
  assert.equal(peopleOpCount(room) >= 0, true);

  // A count that is stale anyway is left for the next botOpsIn to redo.
  const stale = trackHistory({ history: [op("bot:pip"), op("u1")] });
  assert.equal(botOpsIn(stale), 1);
  stale.history = [op("bot:pip"), op("bot:pip"), op("u1")];
  noteTrimmedOps(stale, [op("bot:pip")]);
  assert.equal(botOpsIn(stale), 2);
  // A room nobody ever counted: nothing to keep, nothing thrown.
  const fresh = trackHistory({ history: [op("u1")] });
  noteTrimmedOps(fresh, [op("bot:pip")]);
  assert.equal(fresh.botOps, undefined);
  noteTrimmedOps(null, []);
});

test("peopleOpCount is never negative", () => {
  const room = trackHistory({ history: [op("u1")] });
  assert.equal(botOpsIn(room), 0);
  room.botOps = 50; // a count gone wrong must not show as a negative number anywhere
  assert.equal(peopleOpCount(room), 0);
});

test("splitBotOps sorts op ids into people's and bots' in one pass", () => {
  const ops = [op("u1"), op("bot:pip"), op("u2"), op("bot:zed:messy"), op("u1")];
  const room = trackHistory({ history: ops });
  const ids = ops.map((entry) => entry.opId);
  assert.deepEqual(splitBotOps(room, ids), { people: [ids[0], ids[2], ids[4]], bots: [ids[1], ids[3]] });
  assert.deepEqual(splitBotOps(room, new Set([ids[3], ids[0]])), { people: [ids[0]], bots: [ids[3]] }, "history order");
  assert.deepEqual(splitBotOps(room, [ids[1], 987654]), { people: [], bots: [ids[1]] }, "an id that is not in the history is in neither");
  assert.deepEqual(splitBotOps(room, []), { people: [], bots: [] });
  assert.deepEqual(splitBotOps(room, null), { people: [], bots: [] });
  assert.deepEqual(splitBotOps(null, ids), { people: [], bots: [] });
});

test("soloKeyFor is a salted hash, never the device key", () => {
  const key = soloKeyFor("K7M2QX", "device-key-1234");
  assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(key, createHash("sha256").update("solo-room:K7M2QX:device-key-1234").digest("hex").slice(0, 32));
  assert.notEqual(key, soloKeyFor("OTHER1", "device-key-1234"), "two rooms of one device cannot be linked");
  assert.notEqual(key, soloKeyFor("K7M2QX", "device-key-1235"));
  assert.equal(key.includes("device-key"), false);
  assert.deepEqual(normalizeBotPrefs({ soloKey: key }).soloKey, key, "it is a soloKey normalizeBotPrefs keeps");
});

test("soloGuestDoor: null, open or closed", () => {
  const code = "K7M2QX";
  const device = "device-key-1234";
  const soloKey = soloKeyFor(code, device);
  const solo = () => ({ code, ownerProfileId: null, botPrefs: { doodle: false, gameRoom: true, soloKey } });

  // Not a solo room.
  assert.equal(soloGuestDoor({ code, botPrefs: normalizeBotPrefs(null) }, device), null);
  assert.equal(soloGuestDoor({ code }, device), null);
  assert.equal(soloGuestDoor({ code, botPrefs: { soloKey: "not-a-key" } }, device), null);
  assert.equal(soloGuestDoor(null, device), null);
  // An owned room is never solo, whoever knocks.
  assert.equal(soloGuestDoor({ ...solo(), ownerProfileId: "alice" }, device), null);
  assert.equal(soloGuestDoor({ ...solo(), ownerProfileId: "alice" }, "someone-else"), null);

  assert.equal(soloGuestDoor(solo(), device), "open");
  assert.equal(soloGuestDoor(solo(), "device-key-9999"), "closed");
  assert.equal(soloGuestDoor(solo(), soloKey), "closed", "the stored hash is not a key");
  for (const missing of [null, undefined, "", 0, {}, ["device-key-1234"]]) {
    assert.equal(soloGuestDoor(solo(), missing), "closed", `missing device key ${JSON.stringify(missing)}`);
  }
  // The same device does not open a different room that stored this hash.
  assert.equal(soloGuestDoor({ ...solo(), code: "OTHER1" }, device), "closed");
});

// ---- botBlockReason ---------------------------------------------------------

const deps = {
  isFeatured: (code) => FEATURED.has(code),
  isFlagRoom: (code) => /^FLAG[A-Z]{2}$/.test(code),
  inkEnforcedFor: (room) => room.inkOnly === true || room.inkEventLive === true,
};

// The featured rooms, read from server.js so this test follows the real list.
function featuredRoomsFromSource() {
  const start = SERVER_SOURCE.indexOf("const FEATURED_ROOMS = [");
  const end = SERVER_SOURCE.indexOf("\n];", start);
  assert.ok(start > 0 && end > start, "FEATURED_ROOMS is still a plain list in server.js");
  const rooms = [];
  for (const line of SERVER_SOURCE.slice(start, end).split("\n")) {
    const code = /^\s*\{ code: '([A-Z0-9]+)'/.exec(line);
    if (!code) continue;
    const flag = (name) => new RegExp(`\\b${name}: true\\b`).test(line);
    rooms.push({
      code: code[1],
      inktober: flag("inktober"),
      animation: flag("animation"),
      fingerPaint: flag("fingerPaint"),
      game: flag("game"),
      phone: flag("phone"),
      daily: flag("daily"),
      quests: flag("quests"),
      orchestra: flag("orchestra"),
      symmetry: (/\bsymmetry: '([a-z]+)'/.exec(line) || [])[1] || null,
    });
  }
  return rooms;
}
const FEATURED_LIST = featuredRoomsFromSource();
const FEATURED = new Set(FEATURED_LIST.map((entry) => entry.code));

function plainRoom(extra = {}) {
  return {
    code: "ABC123",
    audience: "friends",
    locked: false,
    sheetId: null,
    sketchbook: null,
    storybook: null,
    animationEnabled: false,
    frames: [{ id: "f0", layers: [{ id: "L0", name: "Canvas", visible: true, opacity: 1, locked: false }] }],
    gameEnabled: false,
    phoneEnabled: false,
    inkOnly: false,
    inktober: false,
    fingerPaint: false,
    orchestraEnabled: false,
    quests: null,
    productionId: null,
    symmetry: { mode: "none", copies: 1 },
    ...extra,
  };
}

// A featured room as getRoom and seedFeaturedRooms build it from its list entry.
function featuredRoom(entry) {
  return plainRoom({
    code: entry.code,
    audience: "kid_safe",
    animationEnabled: entry.animation,
    fingerPaint: entry.fingerPaint,
    gameEnabled: entry.game,
    phoneEnabled: entry.phone,
    inkOnly: entry.inktober,
    orchestraEnabled: entry.orchestra,
    quests: entry.quests ? { setId: "today", missionIds: [] } : null,
    symmetry: entry.symmetry ? { mode: entry.symmetry, copies: 4 } : { mode: "none", copies: 1 },
  });
}

test("botBlockReason: a plain private room and exactly the thirteen plain featured rooms may have bots", () => {
  assert.equal(botBlockReason(plainRoom(), deps), null);
  assert.ok(FEATURED_LIST.length >= 20, "the featured list was read");
  const allowed = FEATURED_LIST.filter((entry) => botBlockReason(featuredRoom(entry), deps) === null).map((entry) => entry.code);
  assert.deepEqual(allowed, [
    "MAIN", "DOODLE", "SPOOKY", "SPACE", "OCEAN", "PETS", "RAINBOW", "CASTLE", "MEMEWALL", "VIBES", "OCCORNER", "GRAFFITI",
    "EVENTS",
  ]);
  for (const entry of FEATURED_LIST) {
    if (!allowed.includes(entry.code)) {
      assert.equal(botBlockReason(featuredRoom(entry), deps), "room_kind", entry.code);
    }
  }
});

test("botBlockReason: every excluded kind of room", () => {
  const layer = (extra) => ({ id: "L0", name: "Canvas", visible: true, opacity: 1, locked: false, ...extra });
  const excluded = [
    ["no room", null, "room_kind"],
    ["a user-made public room", plainRoom({ audience: "kid_safe", code: "MYROOM" }), "room_kind"],
    ["an artist studio", plainRoom({ audience: "artist_public" }), "room_kind"],
    ["no audience yet", plainRoom({ audience: null }), "room_kind"],
    ["locked", plainRoom({ locked: true }), "locked"],
    ["a locked featured room", { ...featuredRoom(FEATURED_LIST[0]), locked: true }, "locked"],
    ["a coloring sheet", plainRoom({ sheetId: "sheet_42" }), "room_kind"],
    ["a trace photo", plainRoom({ sheetId: "trace_abc" }), "room_kind"],
    ["an AI coloring page", plainRoom({ sheetId: "ai_abc" }), "room_kind"],
    ["a sketchbook page", plainRoom({ sketchbook: { book: "b1" } }), "room_kind"],
    ["a storybook", plainRoom({ storybook: { enabled: true, pages: [] } }), "room_kind"],
    ["animation on", plainRoom({ animationEnabled: true }), "room_kind"],
    ["a preserved film (two frames)", plainRoom({ frames: [{ id: "f0", layers: [layer()] }, { id: "f1", layers: [layer()] }] }), "room_kind"],
    ["no frames", plainRoom({ frames: [] }), "room_kind"],
    ["frames missing", plainRoom({ frames: undefined }), "room_kind"],
    ["two layers", plainRoom({ frames: [{ id: "f0", layers: [layer(), layer({ id: "L5" })] }] }), "room_kind"],
    ["no layers", plainRoom({ frames: [{ id: "f0", layers: [] }] }), "room_kind"],
    ["a locked layer", plainRoom({ frames: [{ id: "f0", layers: [layer({ locked: true })] }] }), "room_kind"],
    ["a hidden layer", plainRoom({ frames: [{ id: "f0", layers: [layer({ visible: false })] }] }), "room_kind"],
    ["Draw & Guess", plainRoom({ gameEnabled: true }), "room_kind"],
    ["Draw Phone", plainRoom({ phoneEnabled: true }), "room_kind"],
    ["ink only", plainRoom({ inkOnly: true }), "room_kind"],
    ["an Inktober opt-in", plainRoom({ inktober: true }), "room_kind"],
    ["ink enforced by the event", plainRoom({ inkEventLive: true }), "room_kind"],
    ["finger paint", plainRoom({ fingerPaint: true }), "room_kind"],
    ["an orchestra", plainRoom({ orchestraEnabled: true }), "room_kind"],
    ["quests", plainRoom({ quests: { setId: "x" } }), "room_kind"],
    ["a film segment", plainRoom({ productionId: "prod1" }), "room_kind"],
    ["mirror symmetry", plainRoom({ symmetry: { mode: "mirror", copies: 2 } }), "room_kind"],
    ["radial symmetry", plainRoom({ symmetry: { mode: "radial", copies: 8 } }), "room_kind"],
    ["the daily challenge by code", plainRoom({ code: "DAILY" }), "room_kind"],
    ["a flag room", plainRoom({ code: "FLAGUS", audience: "kid_safe" }), "room_kind"],
    ["a private room named like a flag", plainRoom({ code: "FLAGUS" }), "room_kind"],
  ];
  for (const [label, room, reason] of excluded) {
    assert.equal(botBlockReason(room, deps), reason, label);
  }
  // Things that do NOT exclude a room.
  assert.equal(botBlockReason(plainRoom({ symmetry: null }), deps), null, "no symmetry field");
  assert.equal(botBlockReason(plainRoom({ storybook: { enabled: false } }), deps), null, "a switched-off storybook");
  assert.equal(botBlockReason(plainRoom({ ownerProfileId: "alice", wetCanvas: true, brushMode: "fun" }), deps), null);
  assert.equal(botBlockReason(plainRoom({ frames: [{ id: "f0" }] }), deps), "room_kind", "a frame with no layer list");
});

test("server.js keeps the facts these functions rely on", () => {
  // Replacing a room's history bumps historyGen (the key botOpsIn remembers its count under).
  assert.match(SERVER_SOURCE, /set\(next\) \{ history = next; room\.historyGen \+= 1; \}/);
  // A history is changed in place by the op push and the front trim only; if
  // a third place appears, it has to keep room.botOps exact too.
  assert.equal((SERVER_SOURCE.match(/room\.history\.push\(/g) || []).length, 1, "one op push: appendRoomOp");
  assert.equal((SERVER_SOURCE.match(/\bhistory\.splice\(/g) || []).length, 1, "one splice: the front trim");
  assert.equal((SERVER_SOURCE.match(/\btrimHistoryFront\(/g) || []).length, 2, "the front trim and its one caller");
  assert.match(SERVER_SOURCE, /noteTrimmedOps\(room, removed\);/);
  // Public numbers and the idle lifetime count people's ops only.
  assert.match(SERVER_SOURCE, /opCount: peopleOpCount\(room\),/);
  assert.match(SERVER_SOURCE, /ops: peopleOpCount\(room\),/);
  assert.match(SERVER_SOURCE, /strokes: peopleOpCount\(room\),/);
});
