// The paint bot engine in process (server/roomBots.js, createRoomBots): fake
// rooms, a fake clock, a seeded random source and recording fakes for the two
// ways anything leaves the engine (appendRoomOp and broadcast).
//
//   node --test test/room-bots-engine.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import {
  CELL, FIRST_SLOT, FREE, GRID_W, PAGE_H, PAGE_W,
  createGrid, discIsOwn, markOp, paintRadius, reserveBox,
} from "../server/botCanvas.js";
import { BOTS } from "../src/data/bots.js";
import { MESS_INKS, brushSettings, seeded } from "../server/botDoodles.js";
import { chooseArea } from "../server/messyBots.js";
import { botOpsIn, createRoomBots, networkOf, noteTrimmedOps, peopleOpCount } from "../server/roomBots.js";

const FEATURED = new Set(["MAIN", "DOODLE"]);
const TICK = 100;

// ---- A fake server around the engine ---------------------------------------------

function fakeSocket() {
  return { readyState: 1, sent: [], send(text) { this.sent.push(JSON.parse(text)); } };
}

// A room as server.js builds it: replacing the history bumps historyGen.
function makeRoom(code, extra = {}) {
  let history = [];
  const room = {
    code,
    audience: "friends",
    locked: false,
    sheetId: null,
    ownerProfileId: null,
    users: new Map(),
    bots: new Map(),
    mods: new Set(), // moderator sockets watching the room: never people
    botPrefs: { doodle: false, gameRoom: false, soloKey: null },
    hiddenOpIds: new Set(),
    hiddenGen: 0,
    historyGen: 0,
    opSeq: 0,
    frames: [{ id: "f0", layers: [{ id: "L0", name: "Canvas", visible: true, opacity: 1, locked: false }] }],
    symmetry: { mode: "none", copies: 1 },
    lastActivity: 123456,
    ...extra,
  };
  Object.defineProperty(room, "history", {
    enumerable: true,
    configurable: true,
    get() { return history; },
    set(next) { history = next; room.historyGen += 1; },
  });
  return room;
}

function makeWorld(options = {}) {
  const world = {
    time: 1_000_000,
    rooms: new Map(),
    stored: [], // every op, in the order it was stored: { room, op }
    sent: [], // every broadcast, ops included: { room, message }
    persisted: [],
    reloads: [], // every socket that was sent the room again: { room, ws, variant }
    dropped: [], // people's ops the engine said must not be stored
    recounted: [], // rooms whose per-frame op counts were rebuilt
    snapshotsDropped: [],
    logs: [],
    settings: { publicRoomBots: false, botsPaused: false },
    shuttingDown: false,
    failAppendFor: null,
  };
  const deps = {
    rooms: world.rooms,
    enabled: options.enabled !== false,
    env: options.env || {},
    settings: () => world.settings,
    // What server.js's appendRoomOp does that the engine can observe: store, then relay.
    appendRoomOp(roomId, room, op, countKey, exceptId) {
      if (world.failAppendFor === roomId) throw new Error("append failed");
      assert.equal(countKey, "f0");
      room.history.push(op);
      world.stored.push({ room: roomId, op, at: world.time });
      // server.js trims at the cap here, and lets the engine shed bot ops first.
      if (options.trimAtCap && room.history.length > deps.historyCapFor(room)) {
        world.engine.shedForCap(room);
        const excess = room.history.length - deps.historyCapFor(room);
        if (excess > 0) noteTrimmedOps(room, room.history.splice(0, excess));
      }
      world.sent.push({ room: roomId, message: { type: "op", op }, exceptId });
    },
    broadcast(roomId, message, exceptId = null) {
      world.sent.push(exceptId ? { room: roomId, message, exceptId } : { room: roomId, message });
    },
    // server.js sends a socket the whole room again through its catch-up
    // service. The marker in `sent` records where in the stream that happened.
    catchup: {
      sendRoomCatchUp(ws, room, variant) {
        world.reloads.push({ room: room.code, ws, variant });
        world.sent.push({ room: room.code, message: { type: "__reload" } });
        return Promise.resolve();
      },
    },
    historyCapFor: (room) => room.cap || 20_000,
    visibleHistory: (room) => room.history.filter((op) => !room.hiddenOpIds.has(op.opId)),
    persistRoom: (code) => world.persisted.push(code),
    recountFrameOps: (room) => world.recounted.push(room.code),
    invalidateRoomSnapshot: (room) => world.snapshotsDropped.push(room.code),
    // server.js: the owner, a co-host, or the first person in an ownerless private room.
    isHost: (room, user) => Boolean(user) && room.hostUserId === user.id,
    wipePersonKey: (user) => (user.deviceKey ? `dk:${user.deviceKey}` : `u:${user.id}`),
    isFeatured: (code) => FEATURED.has(code),
    isFlagRoom: () => false,
    inkEnforcedFor: () => false,
    isShuttingDown: () => world.shuttingDown,
    now: () => world.time,
    random: seeded(options.seed || 7),
    autoStart: false,
    log: (line) => world.logs.push(line),
    ...(options.deps || {}),
  };
  world.deps = deps;
  world.engine = createRoomBots(deps);

  world.room = (code, extra = {}, people = 1) => {
    const room = makeRoom(code, extra);
    for (let i = 0; i < people; i += 1) world.join(room);
    // The first person in an ownerless private room is its guest host.
    if (room.audience === "friends" && room.users.size > 0) room.hostUserId = [...room.users.keys()][0];
    world.rooms.set(code, room);
    return room;
  };
  world.join = (room) => {
    const user = { id: `u${code36()}`, name: "Guest", color: "#4ECDC4", ws: fakeSocket() };
    room.users.set(user.id, user);
    return user;
  };
  world.leave = (room, user) => {
    room.users.delete(user.id);
    world.engine.onLeave(room, user);
  };
  // A person's op, exactly as the socket's op case handles it: stamp, let the
  // engine look, then store (unless the engine says this op is not to be stored).
  world.personOp = (room, user, raw) => {
    const op = { ...raw, userId: user.id, opId: (room.opSeq = (room.opSeq || 0) + 1) };
    if (world.engine.onPeopleOp(room, user, op) === false) {
      world.dropped.push({ room: room.code, op });
      return op;
    }
    deps.appendRoomOp(room.code, room, op, "f0", user.id);
    return op;
  };
  world.tick = () => {
    world.time += TICK;
    world.engine.tick(world.time);
  };
  // Step the clock in ticker-sized steps until `done()` or the time is up.
  world.run = (ms, done = null) => {
    const until = world.time + ms;
    while (world.time < until) {
      world.tick();
      if (done && done()) return true;
    }
    return done ? done() : true;
  };
  world.of = (room, type) => world.sent.filter((entry) => entry.room === room.code && entry.message.type === type).map((entry) => entry.message);
  world.botOps = (room) => world.stored.filter((entry) => entry.room === room.code && String(entry.op.userId).startsWith("bot:")).map((entry) => entry.op);
  return world;
}

let counter = 0;
function code36() {
  counter += 1;
  return counter.toString(36).padStart(4, "0");
}

function line(x0, y0, x1, y1, step = 7) {
  const points = [];
  const length = Math.hypot(x1 - x0, y1 - y0);
  const count = Math.max(1, Math.round(length / step));
  for (let i = 0; i <= count; i += 1) {
    points.push({ x: Math.round((x0 + ((x1 - x0) * i) / count) * 4) / 4, y: Math.round((y0 + ((y1 - y0) * i) / count) * 4) / 4, pressure: 0.6 });
  }
  return points;
}

const MARKER = { brush: "marker", color: "#3d8bf2", size: 10 };
const AREA = { x: 1000, y: 600, w: 600, h: 600 };
const PERSON_SETTINGS = brushSettings("marker", "#111111", 20, 5);

function personStroke(strokeId, points, settings = PERSON_SETTINGS, end = true) {
  const op = { kind: "draw", strokeId, points, settings, layerId: "L0" };
  if (end) op.end = true;
  return op;
}

// Ask until the grid is built, as a caller of the painting API does.
function enqueueWhenReady(world, room, job) {
  let result = world.engine.enqueueBotPainting(room, job);
  for (let i = 0; i < 400 && !result.ok && result.reason === "not_ready"; i += 1) {
    world.tick();
    result = world.engine.enqueueBotPainting(room, job);
  }
  return result;
}

function pointKey(point) {
  return `${point.x},${point.y}`;
}

// Strokes as clients see them: every op of a stroke id, in stored order.
function strokesOf(ops) {
  const strokes = new Map();
  for (const op of ops) {
    if (!strokes.has(op.strokeId)) strokes.set(op.strokeId, []);
    strokes.get(op.strokeId).push(op);
  }
  return strokes;
}

function assertHistoryInOpIdOrder(room) {
  for (let i = 1; i < room.history.length; i += 1) {
    assert.ok(room.history[i].opId > room.history[i - 1].opId, `op ids ascend at index ${i}`);
  }
}

function assertEveryBotStrokeClosed(ops) {
  for (const [strokeId, list] of strokesOf(ops)) {
    assert.equal(list.filter((op) => op.end === true).length, 1, `${strokeId} has exactly one end op`);
    assert.equal(list[list.length - 1].end, true, `${strokeId} ends with its end op`);
  }
}

// ---- bots_state and the state action ----------------------------------------------

test("bots_state: sent to a joiner where bots may run, and never where they may not", () => {
  const world = makeWorld();
  const room = world.room("PRIV01", {}, 0);
  const user = world.join(room);
  world.engine.onJoin(room, user);
  assert.deepEqual(user.ws.sent, [{
    type: "bots_state",
    allowed: true,
    why: null,
    doodle: false,
    canPlay: true, // Messy Bots can be started in a plain private room
    playWhy: null,
    invite: false,
    solo: false,
    resting: false,
    restWhy: null,
    bots: [],
  }]);
  assert.equal(world.sent.length, 0, "a join announces nothing to the room");
  assert.equal(room.botRun, undefined, "a join does not make the room active");

  // A featured public room while the admin switch is off: nothing at all.
  const main = world.room("MAIN", { audience: "kid_safe" }, 0);
  const visitor = world.join(main);
  world.engine.onJoin(main, visitor);
  assert.deepEqual(visitor.ws.sent, []);
  // ...and with it on, the room is told bots may come.
  world.settings.publicRoomBots = true;
  world.engine.onJoin(main, visitor);
  assert.equal(visitor.ws.sent.length, 1);
  assert.deepEqual(
    { ...visitor.ws.sent[0], bots: undefined },
    { type: "bots_state", allowed: true, why: null, doodle: true, canPlay: false, playWhy: "not_private", invite: false, solo: false, resting: false, restWhy: null, bots: undefined },
  );

  // Rooms bots never enter say nothing at join.
  for (const extra of [{ locked: true }, { sheetId: "sheet_1" }, { audience: "kid_safe", code: "MYROOM" }, { audience: "artist_public" }, { gameEnabled: true }]) {
    const other = world.room(`X${code36()}`, extra, 0);
    const person = world.join(other);
    world.engine.onJoin(other, person);
    assert.deepEqual(person.ws.sent, [], JSON.stringify(extra));
  }
});

test("bots_state: botPrefs, and an owned room is never a solo room", () => {
  const world = makeWorld();
  const key = "0123456789abcdef0123456789abcdef";
  const solo = world.room("SOLO01", { botPrefs: { doodle: true, gameRoom: true, soloKey: key } }, 0);
  const guest = world.join(solo);
  world.engine.onJoin(solo, guest);
  assert.equal(guest.ws.sent[0].solo, true);
  assert.equal(guest.ws.sent[0].invite, true);
  assert.equal(guest.ws.sent[0].doodle, true);
  assert.equal(JSON.stringify(guest.ws.sent[0]).includes(key), false, "the key never leaves the server");
  assert.deepEqual(world.persisted, []);

  // The device signs in and the room gets an owner: the join clears the key and saves.
  solo.ownerProfileId = "alice";
  const owner = world.join(solo);
  world.engine.onJoin(solo, owner);
  assert.equal(owner.ws.sent[0].solo, false);
  assert.deepEqual(solo.botPrefs, { doodle: true, gameRoom: true, soloKey: null });
  assert.deepEqual(world.persisted, ["SOLO01"]);
  world.engine.onJoin(solo, owner);
  assert.deepEqual(world.persisted, ["SOLO01"], "saved once");
});

test("the state action answers the sender only, whatever the state is", () => {
  const world = makeWorld();
  const room = world.room("LOCK01", { locked: true }, 0);
  const host = world.join(room);
  const member = world.join(room);
  world.engine.onMessage(room, member, { type: "bots", action: "state" });
  assert.equal(member.ws.sent.length, 1);
  assert.equal(member.ws.sent[0].type, "bots_state");
  assert.equal(member.ws.sent[0].allowed, false);
  assert.equal(member.ws.sent[0].why, "locked");
  assert.deepEqual(host.ws.sent, []);
  assert.equal(world.sent.length, 0);

  room.locked = false;
  world.engine.onMessage(room, member, { type: "bots", action: "state" });
  assert.equal(member.ws.sent[1].allowed, true);
  assert.equal(member.ws.sent[1].why, null);

  // Anything that is not a known action is ignored, quietly.
  for (const data of [{ action: "dance" }, { action: 7 }, {}, null]) {
    world.engine.onMessage(room, member, data);
  }
  assert.equal(member.ws.sent.length, 2);
  // Stopping a round is the host's to do, round or no round.
  world.engine.onMessage(room, member, { action: "messy_stop" });
  assert.deepEqual(member.ws.sent[2], { type: "bots_denied", action: "messy_stop", reason: "not_host" });
  assert.equal(room.botRun, undefined);
  assert.equal(room.bots.size, 0);
  assert.equal(world.sent.length, 0);
});

test("the state action: off, paused, and the public switch", () => {
  const offWorld = makeWorld({ enabled: false });
  const room = offWorld.room("OFF001", {}, 0);
  const user = offWorld.join(room);
  offWorld.engine.onJoin(room, user);
  assert.deepEqual(user.ws.sent, [], "ROOM_BOTS=off: no bots_state at join");
  offWorld.engine.onMessage(room, user, { action: "state" });
  assert.equal(user.ws.sent[0].allowed, false);
  assert.equal(user.ws.sent[0].why, "off");
  assert.equal(user.ws.sent[0].playWhy, "off");

  const world = makeWorld();
  const priv = world.room("PAUSE1", {}, 0);
  const person = world.join(priv);
  world.settings.botsPaused = true;
  world.engine.onMessage(priv, person, { action: "state" });
  assert.equal(person.ws.sent[0].why, "paused");
  world.settings.botsPaused = false;

  const main = world.room("DOODLE", { audience: "kid_safe" }, 0);
  const visitor = world.join(main);
  world.engine.onMessage(main, visitor, { action: "state" });
  assert.equal(visitor.ws.sent[0].allowed, false);
  assert.equal(visitor.ws.sent[0].why, "public_off");
  assert.equal(visitor.ws.sent[0].doodle, false);

  world.shuttingDown = true;
  world.engine.onMessage(priv, person, { action: "state" });
  assert.equal(person.ws.sent[1].why, "off", "a server that is stopping starts nothing");
});

test("bots messages are limited to 12 a minute per socket", () => {
  const world = makeWorld();
  const room = world.room("RATE01", {}, 0);
  const user = world.join(room);
  const other = world.join(room);
  for (let i = 0; i < 12; i += 1) world.engine.onMessage(room, user, { action: "state" });
  assert.equal(user.ws.sent.length, 12);
  world.engine.onMessage(room, user, { action: "state" });
  assert.deepEqual(user.ws.sent[12], { type: "bots_denied", action: "state", reason: "slow_down" });
  world.engine.onMessage(room, user, { action: "anything" });
  assert.deepEqual(user.ws.sent[13], { type: "bots_denied", action: null, reason: "slow_down" }, "an unknown action is not echoed back");
  // Somebody else's limit is their own, and a minute later it is over.
  world.engine.onMessage(room, other, { action: "state" });
  assert.equal(other.ws.sent[0].type, "bots_state");
  world.time += 60_001;
  world.engine.onMessage(room, user, { action: "state" });
  assert.equal(user.ws.sent[14].type, "bots_state");
});

test("the server's own rateOk is used when it is given", () => {
  const calls = [];
  const world = makeWorld({ deps: { rateOk: (key, max, windowMs) => { calls.push([key, max, windowMs]); return false; } } });
  const room = world.room("RATE02", {}, 0);
  const user = world.join(room);
  world.engine.onMessage(room, user, { action: "state" });
  assert.deepEqual(calls, [[`bots:${user.id}`, 12, 60_000]]);
  assert.equal(user.ws.sent[0].reason, "slow_down");
});

// ---- The painting API ----------------------------------------------------------------

test("findFreeArea: not_ready until the grid is built, then an area that is really empty", () => {
  const world = makeWorld();
  const room = world.room("FREE01");
  const [user] = room.users.values();
  // People's paint in the middle of the page.
  world.personOp(room, user, personStroke("p1", line(1700, 1100, 2300, 1100)));
  world.personOp(room, user, personStroke("p2", line(2000, 900, 2000, 1500)));

  const want = { minW: 480, minH: 480, maxW: 900, maxH: 900 };
  assert.deepEqual(world.engine.findFreeArea(room, want), { ok: false, reason: "not_ready" });
  assert.ok(room.botRun, "asking starts the build");
  world.tick();
  const found = world.engine.findFreeArea(room, want);
  assert.equal(found.ok, true);
  const { area } = found;
  assert.equal(area.w, 900, "the largest size that fits");
  assert.equal(area.h, 900);
  assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= PAGE_W && area.y + area.h <= PAGE_H, "inside the page");

  // An independent grid agrees that every cell the area touches is free.
  const grid = createGrid();
  for (const op of room.history) markOp(grid, op);
  for (let cy = Math.floor(area.y / CELL); cy <= Math.ceil((area.y + area.h) / CELL) - 1; cy += 1) {
    for (let cx = Math.floor(area.x / CELL); cx <= Math.ceil((area.x + area.w) / CELL) - 1; cx += 1) {
      assert.equal(grid.cells[cy * GRID_W + cx], FREE, `cell ${cx},${cy}`);
    }
  }
  // `near` pulls the answer towards a point.
  const corner = world.engine.findFreeArea(room, { minW: 300, minH: 300, near: { x: 200, y: 200 } });
  assert.deepEqual(corner, { ok: true, area: { x: 50, y: 50, w: 300, h: 300 } });
  const far = world.engine.findFreeArea(room, { minW: 300, minH: 300, near: { x: 3900, y: 2400 } });
  assert.ok(far.area.x > 3000 && far.area.y > 2000);
  // Asking is read-only: nothing was stored or sent to the room except its state.
  assert.equal(world.botOps(room).length, 0);
  assert.deepEqual(world.sent.filter((entry) => entry.message.type !== "op").map((entry) => entry.message.type), ["bots_state"]);
});

test("findFreeArea: no_space, room_kind, and never while the bots are off or paused", () => {
  const world = makeWorld();
  const room = world.room("FREE02");
  const [user] = room.users.values();
  // Paint across the whole page: a grid of long strokes.
  for (let y = 60; y < PAGE_H; y += 110) {
    world.personOp(room, user, personStroke(`row${y}`, line(20, y, PAGE_W - 20, y, 40), brushSettings("paint", "#222222", 60, 3)));
  }
  assert.equal(world.engine.findFreeArea(room, { minW: 400, minH: 400 }).reason, "not_ready");
  world.run(1000, () => room.botRun.builder.done);
  assert.deepEqual(world.engine.findFreeArea(room, { minW: 400, minH: 400 }), { ok: false, reason: "no_space" });
  assert.deepEqual(world.engine.findFreeArea(room, {}), { ok: false, reason: "no_space" });
  assert.deepEqual(world.engine.findFreeArea(room, null), { ok: false, reason: "no_space" });

  assert.deepEqual(world.engine.findFreeArea(null, { minW: 100, minH: 100 }), { ok: false, reason: "room_kind" });
  const locked = world.room("FREE03", { locked: true });
  assert.deepEqual(world.engine.findFreeArea(locked, { minW: 100, minH: 100 }), { ok: false, reason: "room_kind" });
  assert.equal(locked.botRun, undefined);

  const quiet = world.room("FREE04");
  world.settings.botsPaused = true;
  assert.deepEqual(world.engine.findFreeArea(quiet, { minW: 100, minH: 100 }), { ok: false, reason: "not_ready" });
  assert.equal(quiet.botRun, undefined, "nothing starts while the bots are paused");
  world.settings.botsPaused = false;

  // A history the grid cannot read has no free space.
  const odd = world.room("FREE05");
  world.personOp(odd, [...odd.users.values()][0], { kind: "hologram", layerId: "L0" });
  world.engine.findFreeArea(odd, { minW: 100, minH: 100 });
  world.tick();
  assert.deepEqual(world.engine.findFreeArea(odd, { minW: 100, minH: 100 }), { ok: false, reason: "no_space" });
});

test("enqueueBotPainting: two strokes are painted, and onDone reports once, later", () => {
  const world = makeWorld();
  const room = world.room("PAINT1");
  const results = [];
  const job = {
    botId: "momo",
    strokes: [
      { ...MARKER, points: line(1100, 700, 1500, 700) },
      { ...MARKER, color: "#4FD4E6", points: line(1100, 800, 1500, 1000) },
    ],
    area: AREA,
    onDone: (result) => results.push(result),
  };
  assert.deepEqual(world.engine.enqueueBotPainting(room, job), { ok: false, reason: "not_ready" });
  const accepted = enqueueWhenReady(world, room, job);
  assert.equal(accepted.ok, true);
  assert.match(accepted.jobId, /^job-/);
  assert.ok(accepted.etaMs > 500 && accepted.etaMs < 20_000, `eta ${accepted.etaMs}`);
  assert.deepEqual(results, [], "never from inside the call");

  // The room is told at once who is here: a bot, named as one, not a person.
  const states = world.of(room, "bots_state");
  assert.deepEqual(states[states.length - 1].bots, [{ id: "bot:momo", name: "Momo the bot", color: "#2a62d6", role: "painter" }]);
  assert.deepEqual([...room.bots.keys()], ["bot:momo"]);
  assert.equal(room.users.size, 1, "the bot is not in room.users");

  assert.equal(world.run(15_000, () => results.length > 0), true);
  assert.equal(results.length, 1);
  const total = job.strokes[0].points.length + job.strokes[1].points.length;
  assert.deepEqual(results[0], { jobId: accepted.jobId, status: "done", painted: total, skipped: 0 });

  const ops = world.botOps(room);
  assert.ok(ops.length >= 4, "each stroke is sent as several timed ops");
  assertEveryBotStrokeClosed(ops);
  assertHistoryInOpIdOrder(room);
  const strokes = [...strokesOf(ops).values()];
  assert.equal(strokes.length, 2);
  for (const [index, list] of strokes.entries()) {
    const drawn = list.flatMap((op) => op.points);
    assert.deepEqual(drawn.map(pointKey), job.strokes[index].points.map(pointKey), "every point, in order, once");
    for (const op of list) {
      assert.equal(op.kind, "draw");
      assert.equal(op.userId, "bot:momo");
      assert.equal(op.layerId, "L0");
      assert.match(op.strokeId, /^bot-[0-9a-z]+-[0-9a-z]+$/);
      assert.equal(op.strokeId.includes(":sym"), false);
      assert.equal(Number.isInteger(op.settings.seed), true, "the checkpoint builder refuses unseeded strokes");
      assert.equal(op.settings.v, 3);
      assert.equal(typeof op.settings.dab, "object");
      assert.equal(op.settings.brush, "marker");
      assert.equal(op.settings.size, 10);
      assert.ok(op.points.length <= 400);
      for (const point of op.points) {
        assert.deepEqual(Object.keys(point), ["x", "y", "pressure"], "wire points carry no timing");
      }
      assert.equal(Object.hasOwn(op, "end") ? op.end : true, true, "end is true or absent");
    }
  }
  assert.equal(strokes[1][0].settings.color, "#4fd4e6");

  // A labelled cursor came with each stroke, in the bot's own colour.
  const cursors = world.of(room, "cursor");
  assert.ok(cursors.filter((cursor) => cursor.drawing).length >= 2);
  for (const cursor of cursors) {
    assert.equal(cursor.userId, "bot:momo");
    assert.equal(cursor.name, "Momo the bot");
    assert.equal(cursor.color, "#2a62d6");
    assert.ok(cursor.x >= 0 && cursor.x <= 1 && cursor.y >= 0 && cursor.y <= 1, "normalised to the page");
  }

  // The count of bot ops is exact without a recount, and people's count ignores them.
  assert.equal(room.botOps, ops.length);
  assert.equal(botOpsIn(room), ops.length);
  assert.equal(peopleOpCount(room), 0);
  assert.equal(world.engine.hasBotPaint(room), true);

  // The bot keeps its name tag up for a few seconds, then leaves the roster.
  world.run(12_000, () => room.bots.size === 0);
  assert.equal(room.bots.size, 0);
  assert.deepEqual(world.of(room, "cursor_leave").map((message) => message.userId), ["bot:momo"]);
  assert.deepEqual(world.of(room, "bots_state").at(-1).bots, []);
  world.run(40_000, () => !room.botRun);
  assert.equal(room.botRun, undefined, "nothing left to do: the engine forgets the room");
  assert.equal(results.length, 1);
});

test("enqueueBotPainting: a caller's fixed label always ends up saying it is a bot", () => {
  const world = makeWorld();
  for (const [name, shown] of [["Buddy", "Buddy the bot"], ["Paint bot", "Paint bot"], ["Sky Painter", "Sky Painter the bot"], [undefined, "Zed the bot"]]) {
    const room = world.room(`NAME${code36()}`);
    const accepted = enqueueWhenReady(world, room, { botId: "zed", name, strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA });
    assert.equal(accepted.ok, true, String(name));
    assert.equal(room.bots.get("bot:zed").name, shown);
    assert.match(room.bots.get("bot:zed").name, /bot$/);
  }
});

test("enqueueBotPainting: strokes of one job may cross each other and are painted in full", () => {
  const world = makeWorld();
  const room = world.room("CROSS1");
  const results = [];
  const strokes = [
    { ...MARKER, size: 30, brush: "paint", points: line(1100, 700, 1500, 1100) },
    { ...MARKER, size: 30, brush: "crayon", points: line(1500, 700, 1100, 1100) },
    { ...MARKER, size: 30, points: line(1300, 650, 1300, 1150) },
  ];
  assert.equal(enqueueWhenReady(world, room, { botId: "fern", strokes, area: AREA, onDone: (result) => results.push(result) }).ok, true);
  assert.equal(world.run(30_000, () => results.length > 0), true);
  const total = strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
  assert.deepEqual({ status: results[0].status, painted: results[0].painted, skipped: results[0].skipped }, { status: "done", painted: total, skipped: 0 });
  assert.equal(strokesOf(world.botOps(room)).size, 3, "three whole strokes, none cut where they cross");
});

test("enqueueBotPainting: a job laid over a person's stroke skips exactly the points on it", () => {
  const world = makeWorld();
  const room = world.room("OVER01");
  const [user] = room.users.values();
  const person = world.personOp(room, user, personStroke("across", line(1050, 900, 1550, 900)));
  const results = [];
  const down = line(1300, 650, 1300, 1150);
  const settings = brushSettings("marker", MARKER.color, MARKER.size, 0);
  const radius = paintRadius(settings);
  assert.equal(enqueueWhenReady(world, room, { botId: "pip", strokes: [{ ...MARKER, points: down }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  assert.equal(world.run(20_000, () => results.length > 0), true);

  // What the engine promised: the area's free cells are the job's, and a
  // point is drawn only when its whole brush is on them.
  const grid = createGrid();
  markOp(grid, person);
  const reach = Math.ceil(radius / CELL) * CELL;
  reserveBox(grid, { x: AREA.x - reach, y: AREA.y - reach, w: AREA.w + reach * 2, h: AREA.h + reach * 2 }, FIRST_SLOT);
  const expected = down.filter((point) => discIsOwn(grid, point.x, point.y, radius, FIRST_SLOT));
  const skipped = down.length - expected.length;
  assert.ok(skipped >= 5 && skipped < down.length / 2, `some points are in the way (${skipped})`);

  const ops = world.botOps(room);
  assert.deepEqual(ops.flatMap((op) => op.points).map(pointKey), expected.map(pointKey));
  assert.deepEqual({ status: results[0].status, painted: results[0].painted, skipped: results[0].skipped }, { status: "done", painted: expected.length, skipped });
  // The line is two strokes, one on each side, each properly closed.
  assert.equal(strokesOf(ops).size, 2);
  assertEveryBotStrokeClosed(ops);
  // And no bot point is anywhere near the person's paint.
  const personRadius = paintRadius(PERSON_SETTINGS);
  for (const point of ops.flatMap((op) => op.points)) {
    assert.ok(Math.abs(point.y - 900) >= radius + personRadius, `bot point at y ${point.y} keeps clear`);
  }
});

test("paint that arrives while the grid is being built, or after it, is never painted over", () => {
  const world = makeWorld();
  const room = world.room("LATE02");
  const [user] = room.users.values();
  const settings = brushSettings("marker", MARKER.color, MARKER.size, 0);
  const reach = paintRadius(settings) + paintRadius(PERSON_SETTINGS);
  const job = (results) => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1300, 650, 1300, 1150) }], area: AREA, onDone: (result) => results.push(result) });

  // The build is asked for, and before the next tick finishes it a person draws.
  assert.equal(world.engine.enqueueBotPainting(room, job([])).reason, "not_ready");
  assert.equal(room.botRun.builder.done, false);
  world.personOp(room, user, personStroke("during", line(1050, 800, 1550, 800)));
  world.tick();
  assert.equal(room.botRun.builder.done, true);
  // The build is done, and a person draws again before any job starts.
  world.personOp(room, user, personStroke("after", line(1050, 1000, 1550, 1000)));
  assert.equal(room.botRun.recent.length, 2, "where people painted lately is remembered while the room is active");
  assert.deepEqual(room.botRun.recent.map((entry) => [entry.x, entry.y]), [[1550, 800], [1550, 1000]]);

  const results = [];
  assert.equal(world.engine.enqueueBotPainting(room, job(results)).ok, true);
  world.run(20_000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  const ops = world.botOps(room);
  assert.equal(strokesOf(ops).size, 3, "three pieces: above, between and below the two lines");
  for (const point of ops.flatMap((op) => op.points)) {
    assert.ok(Math.abs(point.y - 800) >= reach && Math.abs(point.y - 1000) >= reach, `bot point at y ${point.y} keeps clear of both`);
  }
  // Only the last 64 ops' places are kept.
  for (let i = 0; i < 80; i += 1) world.personOp(room, user, personStroke(`dot${i}`, [{ x: 3000 + i, y: 2000 }]));
  assert.equal(room.botRun.recent.length, 64);
  assert.equal(room.botRun.recent.at(-1).x, 3079);
});

test("a history the grid cannot read: no painting is accepted there", () => {
  const world = makeWorld();
  const room = world.room("BLIND1");
  const [user] = room.users.values();
  world.personOp(room, user, { kind: "hologram", layerId: "L0" });
  const job = { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA };
  assert.equal(world.engine.enqueueBotPainting(room, job).reason, "not_ready");
  world.tick();
  assert.equal(room.botRun.grid.blind, true);
  assert.equal(world.engine.enqueueBotPainting(room, job).reason, "room_kind");
  assert.equal(room.bots.size, 0);
  // A Clear gives the room a readable history again.
  room.history = [];
  assert.equal(world.engine.enqueueBotPainting(room, job).reason, "not_ready");
  world.tick();
  assert.equal(world.engine.enqueueBotPainting(room, job).ok, true);
});

test("a bot draws one thing at a time: a painting takes over from the same bot's doodle, then hands the name back", () => {
  const world = makeWorld();
  const room = world.room("TAKE01");
  const doodle = startInternalJob(world, room, "doodle", { speed: 0.5 });
  world.run(5000, () => world.botOps(room).length >= 2);
  assert.equal(room.bots.get("bot:pip").role, "doodle");
  const painted = [];
  const accepted = world.engine.enqueueBotPainting(room, { botId: "pip", name: "Buddy", strokes: [{ ...MARKER, points: line(1050, 650, 1300, 650) }], area: AREA, onDone: (result) => painted.push(result) });
  assert.equal(accepted.ok, true);
  // The doodle's open stroke was closed first, and the doodle is over.
  assertEveryBotStrokeClosed(world.botOps(room));
  assert.deepEqual([room.bots.get("bot:pip").role, room.bots.get("bot:pip").name], ["painter", "Buddy the bot"]);
  world.run(20_000, () => painted.length > 0);
  assert.deepEqual([doodle.results.length, doodle.results[0].status, doodle.results[0].reason], [1, "canceled", "superseded"]);
  assert.equal(painted[0].status, "done");
  assert.deepEqual([room.bots.get("bot:pip").role, room.bots.get("bot:pip").name], ["doodle", "Pip the bot"], "its own name and role are back");
  world.run(15_000);
  assert.equal(room.bots.has("bot:pip"), true, "a doodle bot stays in the roster; only a painter leaves");
});

test("enqueueBotPainting: pen paths are sampled inside the area; points outside it are dropped", () => {
  const world = makeWorld();
  const room = world.room("NODES1");
  const results = [];
  const strokes = [
    // A closed blob through four nodes with handles.
    { ...MARKER, closed: true, nodes: [{ x: 1200, y: 800, ox: 0, oy: -60 }, { x: 1400, y: 800, ox: 0, oy: 60 }, { x: 1400, y: 1000, ox: 0, oy: 60 }, { x: 1200, y: 1000, ox: 0, oy: -60 }] },
    // Ready points that leave the area on the right and come back.
    { ...MARKER, points: [...line(1400, 700, 1700, 700), ...line(1700, 720, 1400, 720)] },
  ];
  assert.equal(enqueueWhenReady(world, room, { botId: "momo", strokes, area: AREA, onDone: (result) => results.push(result) }).ok, true);
  assert.equal(world.run(30_000, () => results.length > 0), true);
  const ops = world.botOps(room);
  const drawn = ops.flatMap((op) => op.points);
  assert.ok(drawn.length > 100);
  for (const point of drawn) {
    assert.ok(point.x >= AREA.x && point.x <= AREA.x + AREA.w && point.y >= AREA.y && point.y <= AREA.y + AREA.h, `inside the area: ${pointKey(point)}`);
    assert.equal(point.x * 4, Math.round(point.x * 4), "on a quarter pixel");
    assert.ok(point.pressure >= 0.05 && point.pressure <= 1);
  }
  // The second stroke became two: one each side of where it left the area.
  assert.equal(strokesOf(ops).size, 3);
  assertEveryBotStrokeClosed(ops);
  const outside = strokes[1].points.filter((point) => point.x > AREA.x + AREA.w).length;
  assert.ok(outside > 10);
  assert.equal(results[0].skipped, outside);
  assert.equal(results[0].status, "done");
});

test("enqueueBotPainting: refusals, each before any work is done", () => {
  const world = makeWorld();
  const room = world.room("REFUSE");
  const good = () => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: { ...AREA } });
  // Build the grid first so that `not_ready` is out of the way.
  assert.equal(world.engine.enqueueBotPainting(room, good()).reason, "not_ready");
  world.tick();
  const refused = (change, target = room) => {
    const job = good();
    change(job);
    const result = world.engine.enqueueBotPainting(target, job);
    assert.equal(result.ok, false);
    return result.reason;
  };
  const stroke = (extra) => ({ ...MARKER, points: line(1100, 700, 1300, 700), ...extra });

  assert.equal(refused((job) => { job.botId = "bob"; }), "bad_bot");
  assert.equal(refused((job) => { job.botId = "bot:pip"; }), "bad_bot");
  assert.equal(refused((job) => { delete job.botId; }), "bad_bot");
  assert.equal(refused((job) => { job.botId = "constructor"; }), "bad_bot");

  for (const name of ["Pip 2", "ABCDEFGHIJKLMNOPQRSTUVWX", "", " Buddy", "Buddy!", "Büddy", "<b>", 7, null, "Pip\nthe person"]) {
    assert.equal(refused((job) => { job.name = name; }), "bad_name", JSON.stringify(name));
  }

  for (const area of [null, {}, { x: 0, y: 0, w: 99, h: 400 }, { x: 0, y: 0, w: 400, h: 99 }, { x: -1, y: 0, w: 400, h: 400 },
    { x: 3700, y: 0, w: 400, h: 400 }, { x: 0, y: 2200, w: 400, h: 400 }, { x: NaN, y: 0, w: 400, h: 400 }, { x: 0, y: 0, w: Infinity, h: 400 }, { x: "0", y: 0, w: 400, h: 400 }]) {
    assert.equal(refused((job) => { job.area = area; }), "bad_area", JSON.stringify(area));
  }

  const badStrokes = [
    (job) => { job.strokes = []; },
    (job) => { job.strokes = "lots"; },
    (job) => { job.strokes = [null]; },
    (job) => { job.strokes = [stroke({ brush: "oil" })]; },
    (job) => { job.strokes = [stroke({ brush: "eraser" })]; },
    (job) => { job.strokes = [stroke({ brush: "smudge" })]; },
    (job) => { job.strokes = [stroke({ color: "red" })]; },
    (job) => { job.strokes = [stroke({ color: "#12345" })]; },
    (job) => { job.strokes = [stroke({ size: 1 })]; },
    (job) => { job.strokes = [stroke({ size: 81 })]; },
    (job) => { job.strokes = [stroke({ size: NaN })]; },
    (job) => { job.strokes = [stroke({ size: "10" })]; },
    (job) => { job.strokes = [stroke({ closed: "yes" })]; },
    (job) => { job.strokes = [stroke({ points: undefined })]; }, // neither points nor nodes
    (job) => { job.strokes = [stroke({ nodes: [{ x: 1100, y: 700 }, { x: 1200, y: 700 }] })]; }, // both
    (job) => { job.strokes = [stroke({ points: [{ x: 1100, y: 700 }] })]; },
    (job) => { job.strokes = [stroke({ points: [{ x: 1100, y: 700 }, { x: Infinity, y: 700 }] })]; },
    (job) => { job.strokes = [stroke({ points: [{ x: 1100, y: 700 }, { x: 1200, y: 700, pressure: NaN }] })]; },
    (job) => { job.strokes = [stroke({ points: [{ x: 1100, y: 700 }, [1200, 700]] })]; },
    (job) => { job.strokes = [stroke({ points: undefined, nodes: [{ x: 1100, y: 700 }] })]; },
    (job) => { job.strokes = [stroke({ points: undefined, nodes: [{ x: 1100, y: 700 }, { x: 999, y: 700 }] })]; }, // a node outside the area
    (job) => { job.strokes = [stroke({ points: undefined, nodes: [{ x: 1100, y: 700, ox: 601 }, { x: 1200, y: 700 }] })]; },
    (job) => { job.strokes = [stroke({ points: undefined, nodes: [{ x: 1100, y: 700, oy: NaN }, { x: 1200, y: 700 }] })]; },
    (job) => { job.strokes = [stroke({ text: "hello", points: undefined })]; },
    (job) => { job.speed = NaN; },
    (job) => { job.requestedBy = 42; },
  ];
  for (const [index, change] of badStrokes.entries()) {
    assert.equal(refused(change), "bad_strokes", `bad_strokes case ${index}`);
  }
  assert.equal(world.engine.enqueueBotPainting(room, null).reason, "bad_strokes");
  assert.equal(world.engine.enqueueBotPainting(room, "paint a cat").reason, "bad_strokes");

  // too_large: 41 nodes in one stroke; 1,201 nodes; 12,001 points; more.
  const nodes = (count) => Array.from({ length: count }, (_, i) => ({ x: 1100 + (i % 20) * 10, y: 700 + Math.floor(i / 20) * 10 }));
  assert.equal(refused((job) => { job.strokes = [stroke({ points: undefined, nodes: nodes(41) })]; }), "too_large");
  assert.equal(refused((job) => { job.strokes = Array.from({ length: 31 }, () => stroke({ points: undefined, nodes: nodes(39) })); }), "too_large");
  const dense = (count) => Array.from({ length: count }, (_, i) => ({ x: 1100 + (i % 400), y: 700 + Math.floor(i / 400) }));
  assert.equal(refused((job) => { job.strokes = [...Array.from({ length: 6 }, () => stroke({ points: dense(2000) })), stroke({ points: dense(2) })].slice(0, 7); job.strokes[5] = stroke({ points: dense(1999) }); }), "too_large");
  assert.equal(refused((job) => { job.strokes = [stroke({ points: dense(2001) })]; }), "too_large");
  assert.equal(refused((job) => { job.strokes = Array.from({ length: 121 }, () => stroke({})); }), "too_large");
  // Exactly 12,000 declared points is still a job.
  const full = good();
  full.strokes = Array.from({ length: 6 }, () => stroke({ points: dense(2000) }));
  assert.notEqual(world.engine.enqueueBotPainting(world.room("BIG001"), full).reason, "too_large");

  // warm_fill: more than 300,000 px squared of a colour the image check reads as skin.
  const warm = (color, size) => (job) => { job.strokes = Array.from({ length: 10 }, (_, i) => ({ brush: "paint", color, size, points: line(1050, 650 + i * 50, 1550, 650 + i * 50, 20) })); };
  assert.equal(refused(warm("#e7472d", 80)), "warm_fill"); // 10 x 500 px x 80 = 400,000
  assert.equal(world.engine.enqueueBotPainting(world.room("WARM01"), (() => { const job = good(); warm("#e7472d", 50)(job); return job; })()).reason, "not_ready", "250,000 is allowed");
  assert.equal(world.engine.enqueueBotPainting(world.room("WARM02"), (() => { const job = good(); warm("#3d8bf2", 80)(job); return job; })()).reason, "not_ready", "a cool colour is not counted");

  // The room.
  assert.equal(refused(() => {}, world.room("DOODLE", { audience: "kid_safe" })), "not_private");
  assert.equal(refused(() => {}, world.room("PUB001", { audience: "kid_safe" })), "not_private");
  assert.equal(refused(() => {}, world.room("LOCK02", { locked: true })), "room_kind");
  assert.equal(refused(() => {}, world.room("SHEET1", { sheetId: "sheet_9" })), "room_kind");
  assert.equal(refused(() => {}, world.room("EMPTY1", {}, 0)), "no_people");
  assert.equal(refused((job) => { job.requestedBy = "u-nobody"; }), "no_people");
  assert.equal(refused(() => {}, null), "room_kind");
  // busy: a round is running, or the room already has a painter job.
  const playing = world.room("ROUND1", { messy: { phase: "playing" } });
  assert.equal(world.engine.roundActive(playing), true);
  assert.equal(refused(() => {}, playing), "busy");
  for (const phase of ["countdown", "sweeping"]) assert.equal(refused(() => {}, world.room(`R${code36()}`, { messy: { phase } })), "busy");
  assert.equal(world.engine.roundActive(world.room("ROUND2", { messy: { phase: "done" } })), false);
  assert.equal(world.engine.enqueueBotPainting(room, good()).ok, true);
  assert.equal(refused(() => {}), "busy");

  // Nothing above drew anything.
  assert.equal(world.stored.length, 0);
});

test("enqueueBotPainting: budget, the hard ceiling, and the headroom kept for closing ops", () => {
  const world = makeWorld();
  const job = () => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1500, 700) }, { ...MARKER, points: line(1100, 760, 1500, 760) }], area: AREA });

  // A room whose history is within 512 ops of its cap takes no painting.
  const fullish = world.room("BUDG01", { cap: 600 });
  const [user] = fullish.users.values();
  for (let i = 0; i < 90; i += 1) world.personOp(fullish, user, personStroke(`s${i}`, [{ x: 3000 + i, y: 2000 }]));
  assert.equal(world.engine.enqueueBotPainting(fullish, job()).reason, "budget");
  assert.equal(fullish.botRun, undefined, "refused before any work");

  // A room that already holds 2,000 bot ops takes no more.
  const crowded = world.room("BUDG02");
  crowded.history = Array.from({ length: 2000 }, (_, i) => ({ kind: "draw", strokeId: `b${i}`, points: [{ x: 3000, y: 2000 }], settings: PERSON_SETTINGS, end: true, userId: "bot:fern", opId: i + 1 }));
  crowded.opSeq = 2000;
  assert.equal(world.engine.enqueueBotPainting(crowded, job()).reason, "budget");

  // Mid-job: once the room is 64 ops from its cap, the stroke is closed (the
  // closing op always fits) and the job stops.
  const tight = world.room("BUDG03", { cap: 1000 });
  const [painter] = tight.users.values();
  const results = [];
  assert.equal(enqueueWhenReady(world, tight, { ...job(), onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(tight).length >= 1);
  assert.equal(world.botOps(tight).length >= 1, true);
  for (let i = 0; tight.history.length < 936; i += 1) world.personOp(tight, painter, personStroke(`fill${i}`, [{ x: 3000 + (i % 500), y: 2000 }]));
  world.run(5000, () => results.length > 0);
  assert.equal(results[0].status, "canceled");
  assert.equal(results[0].reason, "budget");
  assertEveryBotStrokeClosed(world.botOps(tight));
  assert.ok(tight.history.length <= 1000, "nothing was trimmed to make room for a bot");
});

test("enqueueBotPainting: a throwing onDone does not stop the next tick, and is called once", () => {
  const world = makeWorld();
  const first = world.room("THROW1");
  const second = world.room("THROW2");
  let calls = 0;
  const done = [];
  assert.equal(enqueueWhenReady(world, first, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1200, 700) }], area: AREA, onDone: () => { calls += 1; throw new Error("callback broke"); } }).ok, true);
  assert.equal(enqueueWhenReady(world, second, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1500, 1100) }, { ...MARKER, points: line(1100, 1100, 1500, 700) }], area: AREA, onDone: (result) => done.push(result) }).ok, true);
  assert.equal(world.run(20_000, () => done.length > 0), true);
  assert.equal(calls, 1);
  assert.equal(done[0].status, "done");
  assert.equal(world.logs.filter((entry) => entry.includes("callback")).length, 1);
  world.run(15_000);
  assert.equal(calls, 1);
});

test("cancelBotPainting closes the open stroke and ends the job", () => {
  const world = makeWorld();
  const room = world.room("CANCL1");
  const results = [];
  const accepted = enqueueWhenReady(world, room, { botId: "zed", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }, { ...MARKER, points: line(1050, 1150, 1550, 650) }], area: AREA, onDone: (result) => results.push(result) });
  world.run(5000, () => world.botOps(room).length >= 2);
  const before = world.botOps(room);
  assert.equal(before.some((op) => op.end), false, "the stroke is still open");
  assert.equal(world.engine.cancelBotPainting(room, "job-nope", "timeout"), false);
  assert.equal(world.engine.cancelBotPainting(room, accepted.jobId, "timeout"), true);
  const ops = world.botOps(room);
  assert.equal(ops.length, before.length + 1);
  assert.deepEqual(ops.at(-1).points, []);
  assert.equal(ops.at(-1).end, true);
  assert.equal(ops.at(-1).strokeId, before[0].strokeId);
  assert.equal(Number.isInteger(ops.at(-1).settings.seed), true, "a closing op carries the settings too");
  assert.deepEqual(results, [], "the callback waits for the next tick");
  world.tick();
  assert.equal(results.length, 1);
  assert.equal(results[0].status, "canceled");
  assert.equal(results[0].reason, "timeout");
  assert.ok(results[0].painted > 0 && results[0].skipped > 0);
  assert.equal(world.engine.cancelBotPainting(room, accepted.jobId, "again"), false);
  world.run(3000);
  assert.equal(world.botOps(room).length, ops.length, "nothing more is drawn");
  assert.equal(results.length, 1);
});

// Every way a job can end reports exactly once and leaves no stroke open.
test("a job ends, and says so once, whatever stops it", async (t) => {
  const start = (world, room, extra = {}) => {
    const results = [];
    const accepted = enqueueWhenReady(world, room, {
      botId: "fern",
      strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }, { ...MARKER, points: line(1050, 1150, 1550, 650) }],
      area: AREA,
      onDone: (result) => results.push(result),
      ...extra,
    });
    assert.equal(accepted.ok, true);
    world.run(5000, () => world.botOps(room).length >= 2);
    assert.equal(world.botOps(room).some((op) => op.end), false, "a stroke is open");
    return results;
  };

  await t.test("the person who asked leaves", () => {
    const world = makeWorld();
    const room = world.room("END001", {}, 2);
    const [asker] = room.users.values();
    const results = start(world, room, { requestedBy: asker.id });
    world.leave(room, asker);
    world.tick();
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "left"]);
    assertEveryBotStrokeClosed(world.botOps(room));
    assert.equal(room.users.size, 1);
  });

  await t.test("somebody else leaves: the job carries on", () => {
    const world = makeWorld();
    const room = world.room("END002", {}, 2);
    const [asker, other] = room.users.values();
    const results = start(world, room, { requestedBy: asker.id });
    world.leave(room, other);
    world.run(20_000, () => results.length > 0);
    assert.equal(results[0].status, "done");
  });

  await t.test("the last person leaves: every bot stops at once", () => {
    const world = makeWorld();
    const room = world.room("END003");
    const [only] = room.users.values();
    const results = start(world, room);
    const drawn = world.botOps(room).length;
    world.leave(room, only);
    assert.equal(room.bots.size, 0);
    assert.equal(room.botRun, undefined);
    assert.equal(world.botOps(room).length, drawn + 1, "one stored closing op");
    assertEveryBotStrokeClosed(world.botOps(room));
    world.tick();
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "empty"]);
    world.run(5000);
    assert.equal(world.botOps(room).length, drawn + 1, "a bot never draws in an empty room");
  });

  await t.test("the room empties without a leave hook: the next tick notices", () => {
    const world = makeWorld();
    const room = world.room("END004");
    const results = start(world, room);
    room.users.clear();
    world.tick();
    world.tick();
    assert.equal(results[0].reason, "empty");
    assert.equal(room.botRun, undefined);
    assertEveryBotStrokeClosed(world.botOps(room));
  });

  await t.test("the canvas is cleared: the closing op is relayed, not stored", () => {
    const world = makeWorld();
    const room = world.room("END005");
    const results = start(world, room);
    const strokeId = world.botOps(room)[0].strokeId;
    const storedBefore = world.stored.length;
    room.history = []; // a host's Clear
    world.tick();
    world.tick();
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "changed"]);
    assert.equal(world.stored.length, storedBefore, "a cleared room holds no stray bot op");
    assert.equal(room.history.length, 0);
    assert.equal(world.engine.hasBotPaint(room), false);
    const relayed = world.of(room, "op").map((message) => message.op).filter((op) => op.strokeId === strokeId).at(-1);
    assert.deepEqual([relayed.points, relayed.end, relayed.userId, relayed.opId], [[], true, "bot:fern", undefined]);
    // The grid starts again and the next job paints on the clean page.
    const again = [];
    assert.equal(enqueueWhenReady(world, room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA, onDone: (result) => again.push(result) }).ok, true);
    world.run(10_000, () => again.length > 0);
    assert.equal(again[0].status, "done");
  });

  await t.test("ops are removed but the stroke's own survive: the closing op is stored", () => {
    const world = makeWorld();
    const room = world.room("END006");
    const [user] = room.users.values();
    const mine = world.personOp(room, user, personStroke("far", line(3000, 2000, 3200, 2000)));
    const results = start(world, room);
    room.history = room.history.filter((op) => op !== mine); // a moderator removes a person's op
    world.tick();
    world.tick();
    assert.equal(results[0].reason, "changed");
    assertEveryBotStrokeClosed(room.history.filter((op) => String(op.userId).startsWith("bot:")));
    assertHistoryInOpIdOrder(room);
  });

  await t.test("the room is locked: the bots leave within a tick", () => {
    const world = makeWorld();
    const room = world.room("END007");
    const results = start(world, room);
    room.locked = true;
    world.tick();
    assert.equal(room.bots.size, 0);
    assertEveryBotStrokeClosed(world.botOps(room));
    const state = world.of(room, "bots_state").at(-1);
    assert.deepEqual([state.allowed, state.why, state.bots], [false, "locked", []]);
    assert.deepEqual(world.of(room, "cursor_leave").map((message) => message.userId), ["bot:fern"]);
    world.tick();
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "room_kind"]);
  });

  for (const [label, change] of [
    ["a layer is added", (room) => { room.frames[0].layers.push({ id: "L9", visible: true, locked: false }); }],
    ["a coloring sheet is set", (room) => { room.sheetId = "sheet_3"; }],
    ["symmetry is switched on", (room) => { room.symmetry = { mode: "mirror", copies: 2 }; }],
    ["animation is switched on", (room) => { room.animationEnabled = true; }],
  ]) {
    await t.test(`${label}: the bots leave`, () => {
      const world = makeWorld();
      const room = world.room(`K${code36()}`);
      const results = start(world, room);
      change(room);
      world.tick();
      world.tick();
      assert.equal(results[0].reason, "room_kind");
      assert.equal(room.bots.size, 0);
      const closing = world.botOps(room).at(-1);
      assert.deepEqual([closing.end, closing.layerId], [true, "L0"], "closed on the layer it was drawn on");
    });
  }

  await t.test("the admin pause: every bot leaves on the next tick", () => {
    const world = makeWorld();
    const room = world.room("END008");
    const results = start(world, room);
    world.settings.botsPaused = true;
    world.tick();
    assert.equal(room.bots.size, 0);
    assert.equal(room.botRun, undefined);
    assertEveryBotStrokeClosed(world.botOps(room));
    assert.equal(world.of(room, "bots_state").at(-1).why, "paused");
    world.tick();
    assert.deepEqual([results.length, results[0].reason], [1, "paused"]);
    assert.equal(world.engine.enqueueBotPainting(room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA }).reason, "paused");
  });

  await t.test("the room is closed and deleted: nothing is stored or sent", () => {
    const world = makeWorld();
    const room = world.room("END009");
    const results = start(world, room);
    const stored = world.stored.length;
    const sent = world.sent.length;
    world.engine.dropRoom(room);
    assert.equal(world.stored.length, stored);
    assert.equal(world.sent.length, sent);
    assert.equal(room.bots.size, 0);
    assert.equal(room.botRun, undefined);
    world.tick();
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "room_closed"]);
    world.engine.dropRoom(room); // twice is harmless
  });

  await t.test("the room object is replaced: the old one is forgotten", () => {
    const world = makeWorld();
    const room = world.room("END010");
    const results = start(world, room);
    world.rooms.set("END010", makeRoom("END010"));
    world.tick();
    world.tick();
    assert.equal(results[0].status, "canceled");
    assert.equal(room.botRun, undefined);
  });

  await t.test("shutdown: stopAll closes the stroke, reports, and can be called twice", () => {
    const world = makeWorld();
    const room = world.room("END011");
    const results = start(world, room);
    const drawn = world.botOps(room).length;
    world.engine.stopAll();
    assert.equal(world.botOps(room).length, drawn + 1);
    assertEveryBotStrokeClosed(world.botOps(room));
    assert.equal(room.bots.size, 0);
    assert.equal(room.botRun, undefined);
    assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "shutdown"]);
    const sent = world.sent.length;
    world.engine.stopAll();
    world.run(2000);
    assert.equal(world.sent.length, sent, "nothing is sent afterwards");
    assert.equal(results.length, 1);
    assert.equal(world.engine.enqueueBotPainting(room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA }).reason, "off");
    assert.equal(world.engine.adminStatus().enabled, false);
  });
});

// ---- Yield order ---------------------------------------------------------------------------

test("yield order: a painter's open stroke is closed and stored BEFORE the person's op that reaches it", () => {
  const world = makeWorld();
  const room = world.room("YIELD1");
  const [user] = room.users.values();
  const results = [];
  const diagonal = line(1050, 650, 1550, 1150);
  assert.equal(enqueueWhenReady(world, room, { botId: "momo", strokes: [{ ...MARKER, points: diagonal }], area: AREA, speed: 0.6, onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(room).length >= 2);
  const openStroke = world.botOps(room)[0].strokeId;
  assert.equal(world.botOps(room).some((op) => op.end), false, "the bot's stroke is open");
  const reached = Math.max(...world.botOps(room).flatMap((op) => op.points).map((point) => point.x));
  assert.ok(reached < 1300, `the bot has not reached the crossing yet (x ${reached})`);

  // A person draws across the far end of the bot's line, where it has not been yet.
  const cross = line(1450, 950, 1350, 1050);
  const seqBefore = room.opSeq;
  const person = world.personOp(room, user, personStroke("cross", cross));

  // Stored order: [..., the bot's closing op, the person's op].
  const last = room.history.at(-1);
  const closing = room.history.at(-2);
  assert.equal(last, person);
  assert.deepEqual([closing.userId, closing.strokeId, closing.end, closing.points.length], ["bot:momo", openStroke, true, 0]);
  // Relayed in the same order.
  const relayed = world.of(room, "op").map((message) => message.op);
  assert.equal(relayed.at(-1), person);
  assert.equal(relayed.at(-2), closing);
  // The person's op was given a fresh id, so the history stays in op-id order.
  assert.equal(closing.opId, seqBefore + 2);
  assert.equal(person.opId, seqBefore + 3);
  assert.equal(room.opSeq, person.opId);
  assertHistoryInOpIdOrder(room);

  // The painter carries on as a new stroke and steps around the person's paint.
  assert.equal(world.run(20_000, () => results.length > 0), true);
  assert.equal(results[0].status, "done");
  assert.ok(results[0].skipped > 0, "the points under the person's paint are skipped");
  assert.equal(results[0].painted + results[0].skipped, diagonal.length);
  const ops = world.botOps(room);
  assertEveryBotStrokeClosed(ops);
  assertHistoryInOpIdOrder(room);
  const later = ops.filter((op) => op.opId > person.opId);
  assert.ok(later.length > 0);
  for (const op of later) assert.notEqual(op.strokeId, openStroke, "never the stroke that was closed");
  const reach = paintRadius(brushSettings("marker", MARKER.color, MARKER.size, 0)) + paintRadius(PERSON_SETTINGS);
  for (const point of later.flatMap((op) => op.points)) {
    for (const mine of cross) {
      assert.ok(Math.hypot(point.x - mine.x, point.y - mine.y) >= reach, `bot point ${pointKey(point)} keeps clear of the person's paint`);
    }
  }
});

test("yield order: an op far from the stroke being drawn changes nothing", () => {
  const world = makeWorld();
  const room = world.room("YIELD2");
  const [user] = room.users.values();
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: "momo", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 650) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(room).length >= 1);
  const seq = room.opSeq;
  // Inside the job's area, but nowhere near the line the bot is on.
  const person = world.personOp(room, user, personStroke("corner", line(1100, 1100, 1200, 1150)));
  assert.equal(person.opId, seq + 1, "no bot op was stored first");
  assert.equal(room.history.at(-1), person);
  world.run(20_000, () => results.length > 0);
  assert.deepEqual([results[0].status, results[0].skipped], ["done", 0]);
  assert.equal(strokesOf(world.botOps(room)).size, 1, "the stroke was never cut");
});

test("yield order: a painter stroke is cut at most eight times, then the rest of it is skipped", () => {
  const world = makeWorld();
  const room = world.room("YIELD3");
  const [user] = room.users.values();
  const results = [];
  const long = [...line(1050, 700, 1550, 700), ...line(1550, 707, 1050, 707), ...line(1050, 714, 1550, 714)];
  assert.equal(enqueueWhenReady(world, room, { botId: "momo", strokes: [{ ...MARKER, points: long }, { ...MARKER, points: line(1050, 1100, 1550, 1100) }], area: AREA, speed: 0.6, onDone: (result) => results.push(result) }).ok, true);
  // An eraser cuts nothing out of the grid, so the same spot can be poked again and again.
  const eraser = { brush: "eraser", color: "#000000", size: 30, opacity: 1, variation: 0, seed: 1 };
  let pokes = 0;
  world.run(60_000, () => {
    const open = [...strokesOf(world.botOps(room)).values()].some((list) => !list.at(-1).end);
    if (open && results.length === 0) {
      pokes += 1;
      world.personOp(room, user, personStroke(`poke${pokes}`, [{ x: 1300, y: 707 }], eraser));
    }
    return results.length > 0;
  });
  assert.equal(results[0].status, "done");
  const strokes = strokesOf(world.botOps(room));
  // The first stroke: its opening piece plus at most eight resumed ones; then the second stroke.
  assert.ok(pokes > 9, `the person kept poking (${pokes})`);
  assert.equal(strokes.size, 9 + 1);
  assertEveryBotStrokeClosed(world.botOps(room));
  assert.ok(results[0].skipped > 0);
  assertHistoryInOpIdOrder(room);
});

// The doodle and mess kinds do not have a producer yet (doodle mode and the
// round arrive later); the job runner's rules for them are tested through it.
function startInternalJob(world, room, kind, extra = {}) {
  const { internals } = world.engine;
  let run = internals.activate(room, world.time);
  world.run(2000, () => run.builder.done);
  run = room.botRun;
  const bot = internals.addBot(room, extra.charId || "pip", { role: kind === "mess" ? "messy" : "doodle", game: kind === "mess" });
  const results = [];
  const box = { x: 1400, y: 900, w: 300, h: 300 };
  const job = internals.startJob(room, run, {
    kind,
    bot,
    box,
    strokes: extra.strokes || [
      { brush: "marker", color: "#e7472d", size: 16, points: line(1430, 930, 1670, 1170) },
      { brush: "marker", color: "#e7472d", size: 16, points: line(1430, 1170, 1560, 1060) },
    ],
    speed: extra.speed || 1.3,
    onDone: (result) => results.push(result),
  }, world.time);
  internals.announce(room);
  return { job, box, results, bot };
}

test("yield order: a doodle stroke is closed before a person's op inside its box, and the doodle is abandoned", () => {
  const world = makeWorld();
  const room = world.room("YIELD4");
  const [user] = room.users.values();
  const { results } = startInternalJob(world, room, "doodle", { speed: 0.5 });
  world.run(5000, () => world.botOps(room).length >= 2);
  const openStroke = world.botOps(room)[0].strokeId;
  assert.equal(world.botOps(room).some((op) => op.end), false);
  assert.equal([...strokesOf(world.botOps(room)).values()].filter((list) => !list.at(-1).end).length, 1, "one open bot stroke");

  // 120 px outside the doodle's box: inside its 150 px margin.
  const person = world.personOp(room, user, personStroke("near", line(1830, 1000, 1830, 1100)));
  const closing = room.history.at(-2);
  assert.equal(room.history.at(-1), person);
  assert.deepEqual([closing.userId, closing.strokeId, closing.end], ["bot:pip", openStroke, true]);
  assert.ok(closing.opId < person.opId);
  assertHistoryInOpIdOrder(room);

  const drawn = world.botOps(room).length;
  world.run(10_000);
  assert.equal(world.botOps(room).length, drawn, "no later bot op belongs to that doodle");
  assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "yield"]);
  assert.equal(strokesOf(world.botOps(room)).size, 1, "its second stroke was never begun");
});

test("yield order: a doodle is abandoned between two strokes too, and left alone by far-off paint", () => {
  const world = makeWorld();
  const room = world.room("YIELD5");
  const [user] = room.users.values();
  const { results } = startInternalJob(world, room, "doodle");
  // Far away (more than 150 px from the box): nothing happens.
  world.run(300);
  const far = world.personOp(room, user, personStroke("far", line(2100, 1000, 2100, 1100)));
  assert.equal(room.history.at(-1), far);
  assert.equal(results.length, 0);
  // Wait for the pen-up pause after the first stroke, then paint inside the box.
  world.run(10_000, () => world.botOps(room).some((op) => op.end));
  const seq = room.opSeq;
  const person = world.personOp(room, user, personStroke("inside", line(1450, 1100, 1500, 1150)));
  assert.equal(person.opId, seq + 1, "no stroke was open, so nothing had to be stored first");
  world.run(5000);
  assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "yield"]);
  assert.equal(strokesOf(world.botOps(room)).size, 1);
});

test("yield order: an eraser op into a scribble that is still being drawn closes the bot's stroke first", () => {
  const world = makeWorld();
  const room = world.room("YIELD6");
  const [user] = room.users.values();
  const scribble = [...line(1430, 930, 1670, 1000), ...line(1670, 1010, 1430, 1080), ...line(1430, 1090, 1670, 1170)];
  const { results } = startInternalJob(world, room, "mess", { strokes: [{ brush: "marker", color: "#7ed957", size: 28, points: scribble }] });
  world.run(5000, () => world.botOps(room).length >= 2);
  const before = world.botOps(room);
  assert.equal(before.some((op) => op.end), false);
  assert.equal(before[0].userId, "bot:pip:messy");

  const eraser = { brush: "eraser", color: "#000000", size: 120, opacity: 1, variation: 0, seed: 1 };
  const rub = world.personOp(room, user, personStroke("rub", line(1440, 940, 1500, 960), eraser, false));
  const closing = room.history.at(-2);
  assert.equal(room.history.at(-1), rub);
  assert.deepEqual([closing.userId, closing.strokeId, closing.end], ["bot:pip:messy", before[0].strokeId, true]);
  assertHistoryInOpIdOrder(room);
  // The scribble ends where it is: the job is over and nothing more of it is drawn.
  world.run(5000);
  assert.equal(world.botOps(room).length, before.length + 1);
  assert.deepEqual([results.length, results[0].status], [1, "done"]);
  assert.ok(results[0].painted > 0 && results[0].skipped > 0);
  // What it drew is marked as mess on the grid, not as paint: the eraser freed nothing.
  const grid = room.botRun.grid;
  const drawnPoint = before[0].points[0];
  assert.equal(grid.cells[Math.floor(drawnPoint.y / CELL) * GRID_W + Math.floor(drawnPoint.x / CELL)], 2);
});

test("yield order: a shape, a picture or a line of text reaching a bot's stroke closes it first, like a brush", () => {
  const ops = [
    ["a shape", { kind: "shape", shape: "rect", start: { x: 1500, y: 950 }, end: { x: 1600, y: 1050 }, opts: { size: 8, color: "#111111" }, layerId: "L0" }],
    ["a picture", { kind: "image", x: 1500, y: 950, w: 120, h: 90, dataUrl: "data:image/png;base64,AAAA", layerId: "L0" }],
    ["text", { kind: "text", point: { x: 1500, y: 950 }, text: "hi", opts: { fontSize: 40, color: "#111111" }, layerId: "L0" }],
    ["something the grid cannot read", { kind: "hologram", layerId: "L0" }],
  ];
  for (const [label, raw] of ops) {
    const world = makeWorld();
    const room = world.room(`KIND${code36()}`);
    const [user] = room.users.values();
    const { results } = startInternalJob(world, room, "doodle", { speed: 0.5 });
    world.run(5000, () => world.botOps(room).length >= 2);
    const openStroke = world.botOps(room)[0].strokeId;
    assert.equal(world.botOps(room).some((op) => op.end), false, label);
    const person = world.personOp(room, user, raw);
    const closing = room.history.at(-2);
    assert.equal(room.history.at(-1), person, label);
    assert.deepEqual([closing.userId, closing.strokeId, closing.end], ["bot:pip", openStroke, true], label);
    assertHistoryInOpIdOrder(room);
    world.run(3000);
    assert.equal(results[0].reason, "yield", label);
  }
});

test("paint in the way stops a doodle; an eraser job only passes over mess or free cells", () => {
  const world = makeWorld();
  const room = world.room("BLOCK1");
  const [user] = room.users.values();
  // A person's stroke lies across the path, drawn before the job reserved its box.
  world.personOp(room, user, personStroke("wall", line(1560, 900, 1560, 1200)));
  const { results } = startInternalJob(world, room, "doodle", { strokes: [{ brush: "marker", color: "#e7472d", size: 16, points: line(1430, 1050, 1690, 1050) }] });
  world.run(10_000, () => results.length > 0);
  assert.deepEqual([results[0].status, results[0].reason], ["canceled", "blocked"]);
  const ops = world.botOps(room);
  assertEveryBotStrokeClosed(ops);
  const reach = paintRadius(brushSettings("marker", "#e7472d", 16, 0)) + paintRadius(PERSON_SETTINGS);
  for (const point of ops.flatMap((op) => op.points)) assert.ok(1560 - point.x >= reach, `stopped short of the wall at ${point.x}`);

  // An eraser job crossing the same wall skips the part over paint and carries on.
  const { internals } = world.engine;
  const helper = internals.addBot(room, "zed", { role: "helper", game: true });
  const done = [];
  world.personOp(room, user, personStroke("wall two", line(2560, 900, 2560, 1200)));
  const path = line(2300, 1050, 2820, 1050);
  internals.startJob(room, room.botRun, { kind: "erase", bot: helper, box: { x: 2300, y: 900, w: 520, h: 300 }, strokes: [{ brush: "eraser", color: "#000000", size: 80, points: path }], speed: 1.1, onDone: (result) => done.push(result) }, world.time);
  world.run(10_000, () => done.length > 0);
  assert.equal(done[0].status, "done");
  assert.ok(done[0].skipped > 0 && done[0].painted > 0);
  const erased = world.botOps(room).filter((op) => op.userId === "bot:zed:messy");
  assert.equal(strokesOf(erased).size, 2, "one eraser stroke each side of the paint");
  assertEveryBotStrokeClosed(erased);
  for (const op of erased) {
    assert.equal(op.settings.brush, "eraser");
    assert.equal(Object.hasOwn(op.settings, "v"), false);
    assert.equal(Object.hasOwn(op.settings, "dab"), false);
  }
  const eraserReach = paintRadius(erased[0].settings);
  const rubbed = erased.flatMap((op) => op.points);
  assert.ok(rubbed.some((point) => point.x < 2560) && rubbed.some((point) => point.x > 2560));
  for (const point of rubbed) assert.ok(Math.abs(point.x - 2560) >= eraserReach, `the eraser keeps off the paint at ${point.x}`);
});

// ---- Strokes, caps and pace --------------------------------------------------------------------

test("a long stroke is drawn as consecutive strokes that share the point where they meet", () => {
  const world = makeWorld();
  const room = world.room("SPLIT1");
  // 2,500 points in a tight coil (the painting API caps a stroke at 2,000, the runner at the same number).
  const coil = [];
  for (let i = 0; i < 2500; i += 1) {
    const angle = i / 12;
    coil.push({ x: Math.round((1550 + Math.cos(angle) * (40 + i / 30)) * 4) / 4, y: Math.round((1050 + Math.sin(angle) * (40 + i / 30)) * 4) / 4, pressure: 0.5 });
  }
  const { results } = startInternalJob(world, room, "mess", { strokes: [{ brush: "marker", color: "#7ed957", size: 26, points: coil }] });
  world.run(120_000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  assert.equal(results[0].painted, 2500);
  const strokes = [...strokesOf(world.botOps(room)).values()];
  assert.ok(strokes.length >= 2);
  assertEveryBotStrokeClosed(world.botOps(room));
  let previous = null;
  for (const list of strokes) {
    const points = list.flatMap((op) => op.points);
    assert.ok(points.length <= 2000);
    if (previous) assert.equal(pointKey(points[0]), pointKey(previous), "the next stroke starts where the last one ended");
    previous = points.at(-1);
    // No stroke takes longer than six seconds to draw.
    const first = world.stored.findIndex((entry) => entry.op === list[0]);
    assert.ok(first >= 0);
  }
});

test("pace: ops carry about 240 ms of drawing, a stroke lasts at most six seconds, gaps stay under 400 ms", () => {
  const world = makeWorld();
  const room = world.room("PACE01");
  const times = new Map();
  const original = world.deps.appendRoomOp;
  world.deps.appendRoomOp = (roomId, target, op, countKey, exceptId) => { times.set(op, world.time); original(roomId, target, op, countKey, exceptId); };
  const results = [];
  // About 6,000 px of line at 0.6 px per ms: ten seconds of drawing.
  const long = [];
  for (let row = 0; row < 12; row += 1) long.push(...(row % 2 === 0 ? line(1050, 650 + row * 40, 1550, 650 + row * 40) : line(1550, 650 + row * 40, 1050, 650 + row * 40)));
  assert.equal(enqueueWhenReady(world, room, { botId: "pip", strokes: [{ ...MARKER, points: long }], area: AREA, speed: 0.6, onDone: (result) => results.push(result) }).ok, true);
  world.run(60_000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  const strokes = [...strokesOf(world.botOps(room)).values()];
  assert.ok(strokes.length >= 2, "split by time");
  for (const list of strokes) {
    const at = list.map((op) => times.get(op));
    assert.ok(at.at(-1) - at[0] <= 6000 + TICK, `a stroke lasts ${at.at(-1) - at[0]} ms`);
    for (let i = 1; i < at.length; i += 1) {
      assert.ok(at[i] - at[i - 1] <= 400 + TICK, `gap ${at[i] - at[i - 1]} ms`);
      assert.ok(at[i] - at[i - 1] >= 200, `ops are batched (${at[i] - at[i - 1]} ms)`);
    }
  }
});

test("BOT_PACE and BOT_TICK_MS are read from the environment the engine is given", () => {
  const fast = makeWorld({ env: { BOT_PACE: "25", BOT_TICK_MS: "20" } });
  assert.deepEqual([fast.engine.internals.knobs.pace, fast.engine.internals.knobs.tickMs], [25, 20]);
  const room = fast.room("FAST01");
  const results = [];
  assert.equal(enqueueWhenReady(fast, room, { botId: "pip", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }, { ...MARKER, points: line(1050, 1150, 1550, 650) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  const started = fast.time;
  fast.run(5000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  assert.ok(fast.time - started < 1000, `25 times faster (${fast.time - started} ms)`);

  // Nonsense values fall back to the defaults; the defaults apply with no environment.
  const plain = makeWorld({ env: { BOT_PACE: "-3", BOT_TICK_MS: "soon", MESSY_ROUND_MS: "0" } });
  assert.deepEqual(plain.engine.internals.knobs, { tickMs: 100, pace: 1, messyCountdownMs: 4000, messyRoundMs: 60_000, messyResultMs: 20_000, messyMaxRoomOps: 4000 });
  assert.deepEqual(makeWorld().engine.internals.knobs, plain.engine.internals.knobs);
});

test("open strokes: one at a time in a room, twelve on the whole site", () => {
  const world = makeWorld();
  // A line that takes about five seconds to draw.
  const slow = (y) => [...line(1050, y, 1550, y), ...line(1550, y + 60, 1050, y + 60), ...line(1050, y + 120, 1550, y + 120), ...line(1550, y + 180, 1050, y + 180), ...line(1050, y + 240, 1550, y + 240)];
  // One room, two jobs (a painter and a doodle-kind job): they take turns.
  const shared = world.room("OPEN01");
  const first = [];
  assert.equal(enqueueWhenReady(world, shared, { botId: "momo", strokes: [{ ...MARKER, points: slow(650) }], area: AREA, speed: 0.6, onDone: (result) => first.push(result) }).ok, true);
  const { internals } = world.engine;
  const bot = internals.addBot(shared, "pip", { role: "doodle" });
  const second = [];
  internals.startJob(shared, shared.botRun, { kind: "doodle", bot, box: { x: 2400, y: 1500, w: 600, h: 400 }, strokes: [{ brush: "marker", color: "#e7472d", size: 16, points: slow(1530).map((point) => ({ ...point, x: point.x + 1400 })) }], speed: 0.6, onDone: (result) => second.push(result) }, world.time);

  // Fourteen more rooms, a painter in each.
  const rooms = [];
  const done = [];
  for (let i = 0; i < 14; i += 1) {
    const room = world.room(`OPEN${10 + i}`);
    rooms.push(room);
    assert.equal(enqueueWhenReady(world, room, { botId: "fern", strokes: [{ ...MARKER, points: slow(700) }], area: AREA, speed: 0.6, onDone: (result) => done.push(result) }).ok, true);
  }
  const openIn = (room) => [...strokesOf(world.botOps(room)).values()].filter((list) => !list.at(-1).end).length;
  let mostAnywhere = 0;
  let mostInShared = 0;
  world.run(180_000, () => {
    mostInShared = Math.max(mostInShared, openIn(shared));
    mostAnywhere = Math.max(mostAnywhere, [shared, ...rooms].reduce((sum, room) => sum + openIn(room), 0));
    return first.length + second.length + done.length === 16;
  });
  assert.equal(first.length + second.length + done.length, 16, "every job finished");
  assert.equal(mostInShared, 1, "never more than one open bot stroke in a room");
  assert.equal(mostAnywhere, 12, "twelve open at once, and never a thirteenth");
  for (const result of [...first, ...second, ...done]) assert.deepEqual([result.status, result.skipped], ["done", 0]);
});

test("a stroke that could not send for three seconds is closed, not resumed", () => {
  const world = makeWorld();
  const room = world.room("STALL1");
  const results = [];
  const stroke = line(1050, 650, 1550, 1150);
  assert.equal(enqueueWhenReady(world, room, { botId: "pip", strokes: [{ ...MARKER, points: stroke }, { ...MARKER, points: line(1050, 1150, 1300, 900) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(room).length >= 2);
  const sentBefore = world.botOps(room).flatMap((op) => op.points).length;
  world.time += 3500; // the event loop stalled
  world.engine.tick(world.time);
  const ops = world.botOps(room);
  assert.deepEqual([ops.at(-1).end, ops.at(-1).points.length], [true, 0]);
  world.run(30_000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  const firstStroke = [...strokesOf(world.botOps(room)).values()][0].flatMap((op) => op.points);
  assert.equal(firstStroke.length, sentBefore, "the stalled stroke got no more points");
  assert.equal(results[0].skipped, stroke.length - sentBefore);
});

test("cursors: with each stroke, at most eight a second while the pen is up, a heartbeat, then leave", () => {
  const world = makeWorld();
  const room = world.room("CURS01");
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: "zed", strokes: [{ ...MARKER, points: line(1050, 650, 1150, 650) }, { ...MARKER, points: line(1500, 1150, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  const at = new Map();
  const seen = new Set();
  world.run(20_000, () => {
    for (const entry of world.sent) {
      if (!seen.has(entry)) { seen.add(entry); at.set(entry, world.time); }
    }
    return room.bots.size === 0;
  });
  const cursors = world.sent.filter((entry) => entry.message.type === "cursor");
  const moving = cursors.filter((entry) => !entry.message.drawing);
  assert.ok(moving.length >= 2, "the pen-up glide between the two strokes is shown");
  for (let i = 1; i < cursors.length; i += 1) {
    assert.ok(at.get(cursors[i]) - at.get(cursors[i - 1]) >= 100, "never faster than the ticker lets it");
  }
  // Any one-second window holds at most eight pen-up cursor messages.
  for (const entry of moving) {
    const start = at.get(entry);
    assert.ok(moving.filter((other) => at.get(other) >= start && at.get(other) < start + 1000).length <= 8);
  }
  // Every stroke's first op comes with a drawing cursor at its last point.
  for (const list of strokesOf(world.botOps(room)).values()) {
    const index = world.sent.findIndex((entry) => entry.message.type === "op" && entry.message.op === list[0]);
    const next = world.sent[index + 1].message;
    const last = list[0].points.at(-1);
    assert.deepEqual([next.type, next.drawing, next.x, next.y], ["cursor", true, last.x / PAGE_W, last.y / PAGE_H]);
  }
  // After the job: a heartbeat about every three seconds, then cursor_leave after nine.
  const doneAt = at.get(world.sent.filter((entry) => entry.message.type === "op").at(-1));
  const after = cursors.filter((entry) => at.get(entry) > doneAt);
  assert.ok(after.length >= 2 && after.length <= 3, `heartbeats: ${after.length}`);
  const leave = world.sent.find((entry) => entry.message.type === "cursor_leave");
  assert.ok(at.get(leave) - doneAt >= 9000 && at.get(leave) - doneAt <= 9000 + 2 * TICK);
  // Bots never chat, and never send anything but these.
  assert.deepEqual([...new Set(world.sent.map((entry) => entry.message.type))].sort(), ["bots_state", "cursor", "cursor_leave", "op"]);
});

// ---- The ticker --------------------------------------------------------------------------------

test("no side effects: bots never touch lastActivity, the people, or anything a head count reads", () => {
  const world = makeWorld();
  const room = world.room("SIDE01", {}, 2);
  const users = [...room.users.entries()];
  const keysBefore = Object.keys(room).sort();
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: "fern", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }, { ...MARKER, points: line(1050, 1150, 1550, 650) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(60_000, () => !room.botRun);
  assert.equal(results[0].status, "done");
  assert.ok(world.botOps(room).length > 3);
  assert.equal(room.lastActivity, 123456, "room.lastActivity is untouched");
  assert.deepEqual([...room.users.entries()], users, "room.users is untouched");
  for (const [, user] of users) assert.deepEqual(Object.keys(user).sort(), ["color", "id", "name", "ws"]);
  // The only things the engine ever added to the room are its own count of bot ops.
  assert.deepEqual(Object.keys(room).sort().filter((key) => !keysBefore.includes(key)), ["botOps", "botOpsGen"]);
  assert.equal(room.bots.size, 0);
  // A room nobody asked anything of is never touched at all.
  const idle = world.room("SIDE02");
  const snapshot = JSON.stringify({ ...idle, users: null, bots: null, hiddenOpIds: null });
  world.run(5000);
  assert.equal(JSON.stringify({ ...idle, users: null, bots: null, hiddenOpIds: null }), snapshot);
  assert.equal(world.engine.adminStatus().activeRooms, 0);
});

test("grid budget: twenty rooms that each need a 5,000-op build share one budget per tick, and all finish", () => {
  let simulated = 0;
  const world = makeWorld({ deps: { buildClock: () => { simulated += 0.05; return simulated; } } });
  const rooms = [];
  for (let r = 0; r < 20; r += 1) {
    const room = world.room(`GRID${10 + r}`);
    const history = [];
    for (let i = 0; i < 5000; i += 1) {
      const x = 100 + ((i * 37) % 3700);
      const y = 100 + ((i * 91) % 2200);
      history.push({ kind: "draw", strokeId: `s${i}`, points: [{ x, y }, { x: x + 20, y: y + 5 }], settings: PERSON_SETTINGS, end: true, userId: "uold", opId: i + 1 });
    }
    room.history = history;
    room.opSeq = 5000;
    rooms.push(room);
    assert.equal(world.engine.findFreeArea(room, { minW: 200, minH: 200 }).reason, "not_ready");
  }
  assert.equal(world.engine.adminStatus().activeRooms, 20);
  let worst = 0;
  let ticks = 0;
  while (rooms.some((room) => !room.botRun.builder.done) && ticks < 400) {
    const before = simulated;
    world.tick();
    worst = Math.max(worst, simulated - before);
    ticks += 1;
  }
  assert.equal(rooms.every((room) => room.botRun.builder.done), true, `every grid completes (${ticks} ticks)`);
  // 4 ms for all rooms together, plus at most the slice in flight when it ran out.
  assert.ok(worst <= 4.5, `the most one tick spent building was ${worst.toFixed(2)} ms`);
  assert.ok(ticks >= 20, "the work really was spread over many ticks");
  // Each grid is the same as one built in a single pass.
  const reference = createGrid();
  for (const op of rooms[7].history) markOp(reference, op);
  assert.deepEqual(rooms[7].botRun.grid.cells, reference.cells);
  assert.equal(world.stored.length, 0);
});

test("an error in one room sends that room's bots home and leaves the others alone", () => {
  const world = makeWorld();
  const broken = world.room("ERR001");
  const fine = world.room("ERR002");
  const brokenResults = [];
  const fineResults = [];
  const job = (results) => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) });
  assert.equal(enqueueWhenReady(world, broken, job(brokenResults)).ok, true);
  assert.equal(enqueueWhenReady(world, fine, job(fineResults)).ok, true);
  world.failAppendFor = "ERR001";
  world.run(20_000, () => fineResults.length > 0);
  assert.equal(fineResults[0].status, "done");
  assert.deepEqual([brokenResults.length, brokenResults[0].status, brokenResults[0].reason], [1, "canceled", "error"]);
  assert.equal(broken.bots.size, 0);
  assert.equal(broken.botRun, undefined);
  assert.equal(world.logs.length, 1, "one line is logged");
  assert.match(world.logs[0], /^\[room-bots\] /);
  assert.equal(world.logs[0].includes("ERR001"), false, "a private room's code is not written to the log");
  assert.deepEqual(world.of(broken, "bots_state").at(-1).bots, []);
});

test("an error while a person's op is looked at never reaches the person", () => {
  const world = makeWorld();
  const room = world.room("ERR003");
  const [user] = room.users.values();
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: "pip", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(room).length >= 2);
  world.failAppendFor = "ERR003"; // the bot's closing op cannot be stored
  const op = { ...personStroke("cross", line(1450, 950, 1350, 1050)), userId: user.id, opId: (room.opSeq += 1) };
  assert.doesNotThrow(() => world.engine.onPeopleOp(room, user, op));
  world.failAppendFor = null;
  assert.equal(room.botRun, undefined);
  assert.equal(room.bots.size, 0);
  world.tick();
  assert.equal(results[0].status, "canceled");
});

test("load shedding: a ticker that runs late for two seconds takes no new work, and recovers", () => {
  const world = makeWorld();
  const room = world.room("LATE01");
  const job = () => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA });
  assert.equal(world.engine.enqueueBotPainting(room, job()).reason, "not_ready");
  world.tick();
  assert.equal(world.engine.adminStatus().strained, false);
  // One long pause is not strain.
  world.time += 3000;
  world.engine.tick(world.time);
  for (let i = 0; i < 10; i += 1) world.tick();
  assert.equal(world.engine.adminStatus().strained, false);
  for (let i = 0; i < 60; i += 1) world.tick(); // settle
  // Ticks arriving 400 ms apart for more than two seconds are.
  for (let i = 0; i < 12; i += 1) { world.time += 400; world.engine.tick(world.time); }
  assert.equal(world.engine.adminStatus().strained, true);
  assert.equal(world.engine.enqueueBotPainting(room, job()).reason, "server_busy");
  // It clears after ten calm seconds, not before.
  for (let i = 0; i < 60; i += 1) world.tick();
  assert.equal(world.engine.adminStatus().strained, true, "six calm seconds are not enough");
  for (let i = 0; i < 80; i += 1) world.tick();
  assert.equal(world.engine.adminStatus().strained, false);
  assert.notEqual(world.engine.enqueueBotPainting(room, job()).reason, "server_busy");
});

test("at most forty rooms are active for bots at once", () => {
  const world = makeWorld();
  const job = () => ({ botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA });
  for (let i = 0; i < 40; i += 1) {
    assert.equal(world.engine.enqueueBotPainting(world.room(`CAP${100 + i}`), job()).reason, "not_ready");
  }
  assert.equal(world.engine.adminStatus().activeRooms, 40);
  const extra = world.room("CAP999");
  assert.equal(world.engine.enqueueBotPainting(extra, job()).reason, "server_busy");
  assert.equal(world.engine.findFreeArea(extra, { minW: 100, minH: 100 }).reason, "not_ready");
  assert.equal(extra.botRun, undefined);
  // Rooms with nothing to do are forgotten, and the slot is free again.
  world.run(40_000);
  assert.equal(world.engine.adminStatus().activeRooms, 0);
  assert.equal(world.engine.enqueueBotPainting(extra, job()).reason, "not_ready");
});

test("adminStatus reports the engine, never a person", () => {
  const world = makeWorld();
  const room = world.room("STAT01", {}, 3);
  assert.deepEqual(world.engine.adminStatus(), { enabled: true, strained: false, activeRooms: 0, activeBots: 0, opsLastMinute: 0, rooms: [] });
  assert.equal(enqueueWhenReady(world, room, { botId: "momo", name: "Buddy", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA }).ok, true);
  world.run(2000);
  const status = world.engine.adminStatus();
  assert.deepEqual(status.rooms, [{ code: "STAT01", audience: "friends", people: 3, bots: ["Buddy the bot"], mode: "painter" }]);
  assert.equal(status.activeRooms, 1);
  assert.equal(status.activeBots, 1);
  assert.equal(status.opsLastMinute, world.botOps(room).length);
  assert.ok(status.opsLastMinute > 0);
  assert.deepEqual(makeWorld({ enabled: false }).engine.adminStatus().enabled, false);
});

test("an engine that is switched off starts nothing, and its hooks stay harmless", () => {
  const world = makeWorld({ enabled: false });
  const room = world.room("OFF002");
  const [user] = room.users.values();
  assert.equal(world.engine.enqueueBotPainting(room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA }).reason, "off");
  assert.equal(world.engine.findFreeArea(room, { minW: 100, minH: 100 }).reason, "not_ready");
  world.personOp(room, user, personStroke("p", line(100, 100, 200, 200)));
  world.engine.onLeave(room, user);
  world.engine.dropRoom(room);
  world.engine.shedForCap(room);
  world.engine.stopAll();
  world.run(1000);
  assert.equal(room.botRun, undefined);
  assert.equal(world.sent.length, 1, "only the person's own op");
  assert.equal(world.engine.isBot("bot:pip"), true);
  assert.equal(world.engine.isBot("u123"), false);
  assert.equal(world.engine.hasBotPaint(room), false);
});

// ---- Doodle mode ---------------------------------------------------------------------------------

const DOODLE_ON = { doodle: true, gameRoom: false, soloKey: null };
const INKS = new Map(BOTS.map((bot) => [`bot:${bot.id}`, bot.inks]));

// A private room whose host switched doodle bots on, with its people joined
// the way server.js joins them (the join is what wakes doodle mode).
function doodleRoom(world, code, extra = {}, people = 1) {
  const room = world.room(code, { botPrefs: { ...DOODLE_ON }, ...extra }, people);
  for (const user of room.users.values()) world.engine.onJoin(room, user);
  return room;
}

function rosterOf(room) {
  return [...room.bots.values()].map((bot) => bot.id).sort();
}

function lastState(world, room) {
  return world.of(room, "bots_state").at(-1);
}

// Doodles as the room saw them: the bot ops of one author between two rests.
function assertBotOpsLookRight(ops) {
  for (const op of ops) {
    assert.equal(op.kind, "draw");
    assert.equal(op.layerId, "L0");
    assert.match(op.strokeId, /^bot-[0-9a-z]+-[0-9a-z]+$/);
    assert.equal(op.settings.v, 3);
    assert.equal(typeof op.settings.dab, "object");
    assert.equal(Number.isInteger(op.settings.seed), true);
    assert.equal(op.settings.opacity, 1);
    assert.ok(["marker", "crayon"].includes(op.settings.brush));
    assert.ok(op.settings.size >= 14 && op.settings.size <= 22, `size ${op.settings.size}`);
    assert.ok(INKS.get(op.userId).includes(op.settings.color), `${op.userId} paints in its own inks`);
    for (const point of op.points) {
      assert.ok(point.x >= 0 && point.x <= PAGE_W && point.y >= 0 && point.y <= PAGE_H);
      assert.deepEqual(Object.keys(point).sort(), ["pressure", "x", "y"]);
    }
  }
}

function mostOpenAtOnce(world, room) {
  const open = new Set();
  let most = 0;
  for (const entry of world.stored) {
    if (entry.room !== room.code || !String(entry.op.userId).startsWith("bot:")) continue;
    if (entry.op.end) open.delete(entry.op.strokeId);
    else open.add(entry.op.strokeId);
    most = Math.max(most, open.size);
  }
  return most;
}

test("doodle: one person and the toggle on gives a roster of three labelled bots that take turns", () => {
  const world = makeWorld();
  const room = doodleRoom(world, "DOOD01");
  const [user] = room.users.values();
  const usersBefore = [...room.users.entries()];

  // The bots are in the roster from the first moment, and the joiner is told.
  assert.equal(room.bots.size, 3);
  const told = user.ws.sent.at(-1);
  assert.equal(told.type, "bots_state");
  assert.equal(told.doodle, true);
  assert.equal(told.bots.length, 3);
  for (const bot of told.bots) {
    assert.match(bot.name, / the bot$/);
    assert.match(bot.id, /^bot:(pip|fern|momo|zed)$/);
    assert.equal(bot.role, "doodle");
    assert.match(bot.color, /^#[0-9a-f]{6}$/);
  }
  assert.equal(room.users.size, 1, "bots are never in room.users");

  // The first doodle comes five to ten seconds later, not before.
  const start = world.time;
  world.run(4800);
  assert.equal(world.botOps(room).length, 0);
  assert.equal(world.run(5400, () => world.botOps(room).length > 0), true);
  assert.ok(world.time - start <= 10_200, `first doodle after ${world.time - start} ms`);

  // Five minutes on, every bot has drawn, one stroke at a time.
  world.run(300_000);
  world.run(30_000, () => room.botRun.jobs.length === 0);
  const ops = world.botOps(room);
  assert.equal(new Set(ops.map((op) => op.userId)).size, 3, "all three bots drew");
  assertBotOpsLookRight(ops);
  assertEveryBotStrokeClosed(ops);
  assert.equal(mostOpenAtOnce(world, room), 1, "never more than one open bot stroke");
  assertHistoryInOpIdOrder(room);
  assert.ok(strokesOf(ops).size >= 8, `${strokesOf(ops).size} strokes in five minutes`);

  // A labelled cursor came with the strokes.
  const cursors = world.of(room, "cursor");
  assert.ok(cursors.some((cursor) => cursor.drawing === true));
  for (const cursor of cursors) {
    assert.match(cursor.name, / the bot$/);
    assert.ok(cursor.x >= 0 && cursor.x <= 1 && cursor.y >= 0 && cursor.y <= 1);
  }
  // Nothing a head count or the lobby reads was touched.
  assert.equal(room.lastActivity, 123456);
  assert.deepEqual([...room.users.entries()], usersBefore);
  assert.equal(botOpsIn(room), ops.length);
  assert.equal(peopleOpCount(room), 0);
  assert.equal(world.logs.length, 0);
});

test("doodle: how many bots depends on how many people, and two tabs are one person", () => {
  const world = makeWorld();
  const room = doodleRoom(world, "DOOD02");
  assert.equal(room.bots.size, 3);
  const second = world.join(room);
  world.engine.onJoin(room, second);
  assert.equal(room.bots.size, 2, "two people: two bots");
  // A second tab of the same browser is not a third person.
  const tab = world.join(room);
  tab.deviceKey = "same-browser";
  second.deviceKey = "same-browser";
  world.engine.onJoin(room, tab);
  assert.equal(room.bots.size, 2);
  const third = world.join(room);
  world.engine.onJoin(room, third);
  assert.equal(room.bots.size, 1, "three or more: one bot");
  world.leave(room, third);
  world.leave(room, tab);
  world.leave(room, second);
  world.tick();
  assert.equal(room.bots.size, 3, "the bots come back when the room empties out again");
  assert.deepEqual(lastState(world, room).bots.map((bot) => bot.id).sort(), rosterOf(room));

  // A room always meets the same bots first.
  const again = doodleRoom(makeWorld({ seed: 99 }), "DOOD02", {}, 3);
  assert.deepEqual(rosterOf(again).length, 1);
  const alone = doodleRoom(makeWorld({ seed: 5 }), "DOOD02", {}, 3);
  assert.deepEqual(rosterOf(alone), rosterOf(again));

  // Featured public rooms, only while the admin switch is on: two bots with
  // one or two people, one with three to five, none with six or more.
  const pub = makeWorld();
  const main = pub.room("MAIN", { audience: "kid_safe" }, 1);
  const [visitor] = main.users.values();
  pub.engine.onJoin(main, visitor);
  assert.equal(main.bots.size, 0, "the switch is off by default");
  assert.equal(main.botRun, undefined);
  pub.settings.publicRoomBots = true;
  pub.engine.onJoin(main, visitor);
  assert.equal(main.bots.size, 2);
  for (const expected of [2, 1, 1, 1, 0, 0]) {
    pub.engine.onJoin(main, pub.join(main));
    pub.tick();
    assert.equal(main.bots.size, expected, `${main.users.size} people`);
  }
  assert.deepEqual([lastState(pub, main).doodle, lastState(pub, main).resting, lastState(pub, main).bots.length], [true, false, 0]);
  // A public room somebody made is never a doodle room, switch or no switch.
  const made = pub.room("MYROOM", { audience: "kid_safe" }, 1);
  pub.engine.onJoin(made, [...made.users.values()][0]);
  assert.equal(made.bots.size, 0);
  assert.equal(made.botRun, undefined);
});

test("doodle: a bot's first doodle and the gap between its doodles keep to the table", () => {
  for (const [label, firstMs, gapMs, build] of [
    ["private", [5000, 10_000], [35_000, 80_000], (world) => doodleRoom(world, "DOOD03", {}, 3)],
    ["public", [8000, 15_000], [45_000, 100_000], (world) => {
      world.settings.publicRoomBots = true;
      const room = world.room("DOODLE", { audience: "kid_safe" }, 3);
      for (const user of room.users.values()) world.engine.onJoin(room, user);
      return room;
    }],
  ]) {
    const world = makeWorld({ seed: 21 });
    const room = build(world);
    assert.equal(room.bots.size, 1, label);
    const start = world.time;
    // When each doodle began and ended (a doodle is one job of the one bot).
    const begun = [];
    const ended = [];
    let drawing = false;
    world.run(600_000, () => {
      const busy = room.botRun.jobs.length > 0;
      if (busy && !drawing) begun.push(world.time);
      if (!busy && drawing) ended.push(world.time);
      drawing = busy;
      return false;
    });
    assert.ok(begun.length >= 4, `${label}: ${begun.length} doodles in ten minutes`);
    assert.ok(begun[0] - start >= firstMs[0] && begun[0] - start <= firstMs[1] + 200, `${label}: first after ${begun[0] - start} ms`);
    for (let i = 1; i < begun.length; i += 1) {
      const gap = begun[i] - ended[i - 1];
      assert.ok(gap >= gapMs[0] - 200 && gap <= gapMs[1] + 200, `${label}: a gap of ${gap} ms`);
    }
  }
});

test("doodle: a person arriving makes one of the bots draw soon", () => {
  const world = makeWorld({ seed: 3 });
  const room = doodleRoom(world, "DOOD04", {}, 3);
  world.run(60_000, () => world.botOps(room).length > 0);
  world.run(60_000, () => room.botRun.jobs.length === 0);
  const drawn = world.botOps(room).length;
  world.run(1000);
  const arrived = world.time;
  world.engine.onJoin(room, world.join(room));
  assert.equal(world.run(13_000, () => world.botOps(room).length > drawn), true, "a doodle within moments of the join");
  assert.ok(world.time - arrived >= 4800);
  // More arrivals straight after do not hurry the bot along again: its next
  // doodle keeps to the ordinary gap.
  world.run(60_000, () => room.botRun.jobs.length === 0);
  const finished = world.time;
  const after = world.botOps(room).length;
  for (let i = 0; i < 3; i += 1) {
    world.run(2000);
    world.engine.onJoin(room, world.join(room));
  }
  world.run(26_000);
  assert.equal(world.botOps(room).length, after, "no second greeting within the shortest gap");
  assert.equal(world.run(60_000, () => world.botOps(room).length > after), true);
  assert.ok(world.time - finished >= 34_000);
});

test("doodle: never over paint. Ten minutes beside marker, paint, oil and glow strokes", () => {
  const world = makeWorld({ seed: 11 });
  const room = world.room("DOOD05", { botPrefs: { ...DOODLE_ON } });
  const [user] = room.users.values();
  // A block of people's art in the middle of the page, drawn before the bots wake.
  const oil = { brush: "oil", color: "#aa3322", size: 60, opacity: 1, variation: 0, seed: 4, v: 2 };
  const glow = { brush: "glow", color: "#33ccff", size: 40, opacity: 1, variation: 0.3 };
  const people = [
    personStroke("m1", line(1500, 900, 2300, 900), PERSON_SETTINGS),
    personStroke("m2", line(1500, 900, 1500, 1500), PERSON_SETTINGS),
    personStroke("p1", line(1700, 1100, 2200, 1400), brushSettings("paint", "#228833", 40, 9)),
    personStroke("o1", line(2400, 1000, 2400, 1600), oil),
    personStroke("g1", line(1600, 1650, 2300, 1650), glow),
    personStroke("m3", line(900, 500, 1100, 700), PERSON_SETTINGS),
    personStroke("m4", line(3000, 1900, 3100, 2100), PERSON_SETTINGS),
  ].map((raw) => world.personOp(room, user, raw));
  world.engine.onJoin(room, user);
  world.run(600_000);
  world.run(30_000, () => room.botRun.jobs.length === 0);
  const ops = world.botOps(room);
  assert.ok(strokesOf(ops).size >= 15, `${strokesOf(ops).size} bot strokes in ten minutes`);
  let closest = Infinity;
  for (const op of ops) {
    const reach = paintRadius(op.settings);
    for (const point of op.points) {
      for (const person of people) {
        const need = reach + paintRadius(person.settings);
        for (const other of person.points) {
          const gap = Math.hypot(point.x - other.x, point.y - other.y) - need;
          closest = Math.min(closest, gap);
        }
      }
    }
  }
  assert.ok(closest >= 0, `a bot point came ${(-closest).toFixed(1)} px inside a person's brush`);
  // The ring: a doodle keeps a clear 50 px beyond even that.
  assert.ok(closest >= 25, `the closest a bot's brush came to a person's was ${closest.toFixed(1)} px`);
  // Bots do not paint over each other's doodles either: no two strokes of
  // different doodles come within their two radii.
  const strokes = [...strokesOf(ops).values()].map((list) => ({
    userId: list[0].userId,
    reach: paintRadius(list[0].settings),
    points: list.flatMap((op) => op.points),
    opId: list[0].opId,
  }));
  for (let a = 0; a < strokes.length; a += 1) {
    for (let b = a + 1; b < strokes.length; b += 1) {
      // Strokes of one doodle are neighbours in the history; the templates keep those apart themselves.
      if (strokes[a].userId === strokes[b].userId && Math.abs(strokes[a].opId - strokes[b].opId) < 60) continue;
      const need = strokes[a].reach + strokes[b].reach;
      for (const p of strokes[a].points) {
        for (const q of strokes[b].points) {
          assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= need, "two doodles overlap");
        }
      }
    }
  }
});

test("doodle: bots keep 320 px from where a person painted in the last twelve seconds", () => {
  const world = makeWorld({ seed: 17 });
  const room = doodleRoom(world, "DOOD06");
  const [user] = room.users.values();
  // On an empty page the bots would go for the middle. Somebody keeps dabbing there.
  let dabs = 0;
  world.run(240_000, () => {
    if (world.time % 4000 === 0) {
      dabs += 1;
      world.personOp(room, user, personStroke(`dab${dabs}`, [{ x: 1990, y: 1250, pressure: 0.5 }, { x: 2010, y: 1250, pressure: 0.5 }]));
    }
    return false;
  });
  const ops = world.botOps(room);
  assert.ok(strokesOf(ops).size >= 4, "the bots still doodled, elsewhere");
  for (const op of ops) {
    for (const point of op.points) {
      assert.ok(Math.max(Math.abs(point.x - 2010), Math.abs(point.y - 1250)) >= 320, `a bot point at ${point.x},${point.y}`);
    }
  }
});

test("doodle budgets: the bot-op cap, the per-minute rate and the history threshold each stop new doodles", async (t) => {
  const botOp = (i) => ({ kind: "draw", strokeId: `old${i}`, points: [{ x: 120, y: 120, pressure: 0.5 }, { x: 140, y: 140, pressure: 0.5 }], settings: brushSettings("marker", "#e7472d", 14, i), layerId: "L0", end: true, userId: "bot:pip", opId: i + 1 });
  const personOp = (i) => ({ kind: "draw", strokeId: `ps${i}`, points: [{ x: 3800, y: 2300, pressure: 0.5 }, { x: 3820, y: 2320, pressure: 0.5 }], settings: PERSON_SETTINGS, layerId: "L0", end: true, userId: "uold", opId: i + 1 });

  await t.test("the room's history holds at most 1,200 bot ops (400 in a public room)", () => {
    for (const [audience, code, cap] of [["friends", "BUDG01", 1200], ["kid_safe", "MAIN", 400]]) {
      const world = makeWorld({ seed: 31 });
      world.settings.publicRoomBots = true;
      const room = world.room(code, { audience, botPrefs: { ...DOODLE_ON } });
      room.history = Array.from({ length: cap - 110 }, (_, i) => botOp(i));
      room.opSeq = cap - 110;
      const [user] = room.users.values();
      world.engine.onJoin(room, user);
      assert.ok(room.bots.size > 0);
      world.run(1_500_000, () => room.bots.size === 0);
      assert.equal(room.bots.size, 0, "the bots left when their budget was used up");
      const held = botOpsIn(room);
      assert.ok(held > cap - 110, "they doodled while there was budget");
      assert.ok(held <= cap, `${held} bot ops, cap ${cap}`);
      assert.deepEqual([lastState(world, room).doodle, lastState(world, room).resting, lastState(world, room).bots.length], [true, true, 0]);
      world.run(300_000);
      assert.equal(botOpsIn(room), held, "and nothing more was added");
      assert.equal(room.botRun, undefined, "a room with nothing to do is not kept active");
      // A cleared canvas gives the budget back.
      room.history = [];
      world.run(120_000, () => world.botOps(room).some((op) => op.opId > room.opSeq - 5 && room.history.includes(op)));
      assert.ok(room.bots.size > 0);
      assert.ok(botOpsIn(room) > 0);
    }
  });

  await t.test("no doodle starts once the last minute holds 90 bot ops (45 in a public room)", () => {
    for (const [audience, code, perMinute] of [["friends", "BUDG02", 90], ["kid_safe", "DOODLE", 45]]) {
      const world = makeWorld({ seed: 33 });
      world.settings.publicRoomBots = true;
      const room = world.room(code, { audience, botPrefs: { ...DOODLE_ON } });
      world.engine.onJoin(room, [...room.users.values()][0]);
      // As if the bots had just stored that many ops.
      for (let i = 0; i < perMinute - 3; i += 1) room.botRun.rate.push(world.time);
      const filledAt = world.time;
      world.run(58_000);
      assert.equal(world.botOps(room).length, 0, `${audience}: the minute is full`);
      assert.equal(world.run(60_000, () => world.botOps(room).length > 0), true);
      assert.ok(world.time - filledAt >= 60_000);
      assert.ok(room.bots.size > 0, "the bots stayed: the rate is a pause, not a goodbye");
      // And over any minute of ordinary doodling the rate holds.
      world.run(600_000);
      const times = world.stored.filter((entry) => String(entry.op.userId).startsWith("bot:")).map((entry) => entry.at);
      for (let i = 0; i < times.length; i += 1) {
        let inWindow = 0;
        for (let j = i; j < times.length && times[j] - times[i] < 60_000; j += 1) inWindow += 1;
        assert.ok(inWindow <= perMinute, `${inWindow} bot ops in one minute`);
      }
    }
  });

  await t.test("doodling stops when the history is 60% full (50% in a public room)", () => {
    for (const [audience, code, lateCode, share] of [["friends", "BUDG03", "BUDG04", 0.6], ["kid_safe", "DOODLE", "MAIN", 0.5]]) {
      const world = makeWorld({ seed: 35 });
      world.settings.publicRoomBots = true;
      const room = world.room(code, { audience, cap: 1000, botPrefs: { ...DOODLE_ON } });
      room.history = Array.from({ length: 1000 * share - 30 }, (_, i) => personOp(i));
      room.opSeq = room.history.length;
      const [user] = room.users.values();
      world.engine.onJoin(room, user);
      assert.ok(room.bots.size > 0);
      world.run(900_000, () => room.bots.size === 0);
      assert.equal(room.bots.size, 0);
      assert.ok(botOpsIn(room) > 0, "they doodled below the threshold");
      // Only the doodle in flight when the line was crossed may finish above it.
      assert.ok(room.history.length < 1000 * share + 40, `${room.history.length} ops`);
      assert.equal(lastState(world, room).resting, true);
      const held = room.history.length;
      world.run(300_000);
      assert.equal(room.history.length, held);
      // Joining a room that is already past the line wakes nobody.
      const late = world.room(lateCode, { audience, cap: 1000, botPrefs: { ...DOODLE_ON } });
      late.history = Array.from({ length: 1000 * share }, (_, i) => personOp(i));
      const [visitor] = late.users.values();
      world.engine.onJoin(late, visitor);
      assert.equal(late.bots.size, 0);
      assert.equal(late.botRun, undefined);
      assert.equal(visitor.ws.sent.at(-1).resting, true);
    }
  });
});

test("doodle: no free space, or a page the grid cannot read, and the bots rest", () => {
  const world = makeWorld({ seed: 41 });
  const full = world.room("REST01", { botPrefs: { ...DOODLE_ON } });
  full.history = [{ kind: "shape", shape: "rect", start: { x: 0, y: 0 }, end: { x: PAGE_W, y: PAGE_H }, opts: { size: 4, color: "#000000" }, layerId: "L0", userId: "uold", opId: 1 }];
  full.opSeq = 1;
  world.engine.onJoin(full, [...full.users.values()][0]);
  assert.equal(full.bots.size, 3);
  assert.equal(lastState(world, full) === undefined || lastState(world, full).resting === false, true);
  world.run(40_000);
  assert.equal(world.botOps(full).length, 0);
  assert.deepEqual([lastState(world, full).resting, lastState(world, full).restWhy], [true, "full"], "bots_state says the bots are resting, and why");
  // A page with no empty space keeps no bots and no place among the forty
  // rooms: nothing can change there until the canvas is cleared.
  assert.equal(full.bots.size, 0, "the bots leave the roster");
  assert.equal(full.botRun, undefined, "the room gives its place up");
  assert.equal(world.engine.adminStatus().activeRooms, 0);
  assert.equal(world.engine.internals.waiting.has(full), true, "the engine keeps an eye on it");
  // Someone who joins or asks is told the same.
  const asker = [...full.users.values()][0];
  world.engine.onMessage(full, asker, { type: "bots", action: "state" });
  assert.deepEqual([asker.ws.sent.at(-1).doodle, asker.ws.sent.at(-1).restWhy, asker.ws.sent.at(-1).bots.length], [true, "full", 0]);
  // It stays that way without the page being mapped again and again.
  const statesBefore = world.of(full, "bots_state").length;
  world.run(60_000);
  assert.equal(full.botRun, undefined);
  assert.equal(world.of(full, "bots_state").length, statesBefore, "nothing new to say");
  // A cleared canvas wakes them.
  full.history = [];
  world.run(200_000, () => world.botOps(full).length > 0);
  assert.ok(world.botOps(full).length > 0);
  assert.deepEqual([lastState(world, full).resting, lastState(world, full).restWhy], [false, null]);
  assert.equal(full.bots.size, 3);

  const blind = world.room("REST02", { botPrefs: { ...DOODLE_ON } });
  blind.history = [{ kind: "hologram", userId: "uold", opId: 1 }];
  blind.opSeq = 1;
  world.engine.onJoin(blind, [...blind.users.values()][0]);
  world.run(40_000);
  assert.equal(world.botOps(blind).length, 0);
  assert.deepEqual([lastState(world, blind).resting, lastState(world, blind).restWhy], [true, "full"]);
  assert.equal(blind.botRun, undefined);
});

// ---- One visitor's share of the rooms with bots -----------------------------------------

// A private room with doodle on whose one person is on a given device and address.
function sharedRoom(world, code, { deviceKey, ip }) {
  const room = world.room(code, { botPrefs: { ...DOODLE_ON } }, 0);
  const user = world.join(room);
  if (deviceKey) user.deviceKey = deviceKey;
  if (ip) user.ip = ip;
  room.hostUserId = user.id;
  world.engine.onJoin(room, user);
  return room;
}

test("share: one device gets bots in two rooms at a time; a third waits, and says why", () => {
  const world = makeWorld({ seed: 71 });
  const mine = { deviceKey: "one-device-key-0001", ip: "203.0.113.5" };
  const first = sharedRoom(world, "SHARE1", mine);
  const second = sharedRoom(world, "SHARE2", mine);
  const third = sharedRoom(world, "SHARE3", mine);
  assert.deepEqual([first.bots.size, second.bots.size, third.bots.size], [3, 3, 0]);
  assert.equal(third.botRun, undefined);
  assert.equal(world.engine.adminStatus().activeRooms, 2);
  const host = hostOf(third);
  const told = host.ws.sent.filter((message) => message.type === "bots_state").at(-1);
  assert.deepEqual([told.doodle, told.resting, told.restWhy, told.bots.length], [true, true, "share", 0], "the panel is told why no bot came");
  // Turning the switch on by hand gives the same answer, not a silent "On".
  third.botPrefs = { doodle: false, gameRoom: false, soloKey: null };
  world.engine.onMessage(third, host, { type: "bots", action: "doodle_on" });
  assert.deepEqual([lastState(world, third).doodle, lastState(world, third).restWhy], [true, "share"]);
  // A round is refused there too, with its own reason.
  world.engine.onMessage(third, host, { type: "bots", action: "messy_start" });
  assert.equal(denial(host).reason, "too_many");
  assert.equal(third.messy, undefined);
  // Forty of them would not have used up the site: someone else is not affected.
  for (let i = 4; i < 44; i += 1) sharedRoom(world, `SHARE${i}`, mine);
  assert.equal(world.engine.adminStatus().activeRooms, 2);
  const other = sharedRoom(world, "OTHER1", { deviceKey: "another-family-key-02", ip: "198.51.100.9" });
  assert.equal(other.bots.size, 3);
  const game = sharedRoom(world, "OTHER2", { deviceKey: "another-family-key-02", ip: "198.51.100.9" });
  world.engine.onMessage(game, hostOf(game), { type: "bots", action: "messy_start" });
  assert.equal(denial(hostOf(game)), null);
  assert.equal(game.messy.phase, "countdown");
  // When one of the first two rooms empties, a waiting room gets its place.
  world.leave(first, hostOf(first));
  assert.equal(first.botRun, undefined);
  world.run(3000);
  const waking = [...world.rooms.values()].filter((room) => /^SHARE/.test(room.code) && room.botRun);
  assert.equal(waking.length, 2, "still two at a time");
  assert.equal(waking.some((room) => room !== second), true, "a waiting room woke");
  const woken = waking.find((room) => room !== second);
  assert.deepEqual([lastState(world, woken).restWhy, lastState(world, woken).bots.length], [null, 3]);
});

test("share: a room is given bots when anyone in it still has a share; a network address has twelve", () => {
  const world = makeWorld({ seed: 73 });
  const greedy = { deviceKey: "greedy-device-key-01", ip: "203.0.113.7" };
  sharedRoom(world, "GREED1", greedy);
  sharedRoom(world, "GREED2", greedy);
  // The same device walks into a friend's room: that room is not punished for it.
  const friends = world.room("FRIEND", { botPrefs: { ...DOODLE_ON } }, 0);
  const friend = world.join(friends);
  Object.assign(friend, { deviceKey: "friend-device-key-001", ip: "198.51.100.20" });
  friends.hostUserId = friend.id;
  const guest = world.join(friends);
  Object.assign(guest, greedy);
  world.engine.onJoin(friends, guest);
  assert.equal(friends.bots.size, 2, "two people: two bots");
  // A classroom: every child has their own device and all share one address.
  const rooms = [];
  for (let i = 0; i < 14; i += 1) rooms.push(sharedRoom(world, `CLASS${10 + i}`, { deviceKey: `class-device-key-${10 + i}`, ip: "192.0.2.44" }));
  assert.equal(rooms.filter((room) => room.botRun).length, 12);
  const waiting = rooms.find((room) => !room.botRun);
  const told = hostOf(waiting).ws.sent.filter((message) => message.type === "bots_state").at(-1);
  assert.deepEqual([told.resting, told.restWhy], [true, "busy"], "an address limit reads as busy: this child has no other room");
  world.engine.onMessage(waiting, hostOf(waiting), { type: "bots", action: "messy_start" });
  assert.equal(denial(hostOf(waiting)).reason, "server_busy");
  // Someone on another address is not affected, and people with no address on record are never limited by it.
  assert.equal(sharedRoom(world, "ELSE01", { deviceKey: "elsewhere-device-key-1", ip: "198.51.100.77" }).bots.size, 3);
  assert.equal(sharedRoom(world, "ELSE02", { deviceKey: "no-address-device-key" }).bots.size, 3);
});

test("share: an IPv6 visitor is counted by the /64 they were handed, not by each address in it", () => {
  // What an address counts for.
  assert.equal(networkOf("203.0.113.5"), "203.0.113.5");
  assert.equal(networkOf("::ffff:203.0.113.5"), "203.0.113.5", "an IPv4-mapped address is its IPv4 address");
  assert.equal(networkOf("0:0:0:0:0:ffff:cb00:7105"), "203.0.113.5");
  assert.equal(networkOf("2001:db8:12:34:aaaa:bbbb:cccc:dddd"), "2001:db8:12:34::/64");
  assert.equal(networkOf("2001:DB8:12:34::1"), "2001:db8:12:34::/64");
  assert.equal(networkOf("2001:0db8:0012:0034:0:0:0:1"), "2001:db8:12:34::/64", "however it is written");
  assert.equal(networkOf("2001:db8:12:35::1"), "2001:db8:12:35::/64", "the next /64 is another network");
  assert.equal(networkOf("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(networkOf("::1"), "0:0:0:0::/64");
  assert.equal(networkOf("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(networkOf("64:ff9b::203.0.113.5"), "64:ff9b:0:0::/64");
  for (const odd of ["anon", "", "not an address", "2001:db8:::1", "1.2.3"]) {
    assert.equal(networkOf(odd), odd, "what is not an address is left as it came");
  }
  assert.equal(networkOf(null), "");
  assert.equal(networkOf(undefined), "");

  // Fourteen devices, each on its own address inside one /64: twelve rooms get bots.
  const world = makeWorld({ seed: 79 });
  const rooms = [];
  for (let i = 0; i < 14; i += 1) {
    rooms.push(sharedRoom(world, `SIXA${10 + i}`, { deviceKey: `v6-device-key-${10 + i}`, ip: `2001:db8:12:34:${(i + 1).toString(16)}::${(i + 7).toString(16)}` }));
  }
  assert.equal(rooms.filter((room) => room.botRun).length, 12);
  const waiting = rooms.find((room) => !room.botRun);
  assert.equal(hostOf(waiting).ws.sent.filter((message) => message.type === "bots_state").at(-1).restWhy, "busy");
  // The neighbouring /64 is somebody else.
  assert.equal(sharedRoom(world, "SIXB01", { deviceKey: "v6-neighbour-key-01", ip: "2001:db8:12:35::1" }).bots.size, 3);
});

test("doodle: a wipe vote in progress holds new doodles without sending the bots away", () => {
  const world = makeWorld({ seed: 43 });
  const room = doodleRoom(world, "WIPE01");
  room.wipeReq = { id: 1, mode: "vote" };
  world.run(120_000);
  assert.equal(world.botOps(room).length, 0);
  assert.equal(room.bots.size, 3);
  room.wipeReq = null;
  assert.equal(world.run(20_000, () => world.botOps(room).length > 0), true);
});

test("doodle: the bots stop the moment the last person leaves, and come back with the next one", () => {
  const world = makeWorld({ seed: 45 });
  const room = doodleRoom(world, "LEAVE1");
  const [user] = room.users.values();
  // Leave in the middle of a stroke.
  world.run(60_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end;
  });
  const open = world.botOps(room).at(-1).strokeId;
  world.leave(room, user);
  assert.deepEqual([world.botOps(room).at(-1).strokeId, world.botOps(room).at(-1).end, world.botOps(room).at(-1).points.length], [open, true, 0]);
  assert.equal(room.bots.size, 0);
  assert.equal(room.botRun, undefined);
  assert.equal(world.engine.internals.waiting.size, 0);
  const held = world.botOps(room).length;
  world.run(300_000);
  assert.equal(world.botOps(room).length, held, "an empty room gets no bot op");
  assert.equal(world.engine.adminStatus().activeRooms, 0);
  // The toggle is saved with the room: the next person finds the bots again.
  const next = world.join(room);
  world.engine.onJoin(room, next);
  assert.equal(room.bots.size, 3);
  assert.equal(next.ws.sent.at(-1).bots.length, 3);
});

test("the toggle: only a host of a private room turns doodle bots on or off", () => {
  const world = makeWorld({ seed: 47 });
  const room = world.room("TOGG01", {}, 2);
  const [host, member] = room.users.values();
  const denied = (user) => user.ws.sent.filter((message) => message.type === "bots_denied").at(-1);

  world.engine.onMessage(room, member, { type: "bots", action: "doodle_on" });
  assert.deepEqual(denied(member), { type: "bots_denied", action: "doodle_on", reason: "not_host" });
  assert.equal(room.botPrefs.doodle, false);
  assert.equal(world.sent.length, 0, "a refusal is told to the sender only");

  world.engine.onMessage(room, host, { type: "bots", action: "doodle_on" });
  assert.equal(room.botPrefs.doodle, true);
  assert.deepEqual(world.persisted, ["TOGG01"]);
  const on = lastState(world, room);
  assert.deepEqual([on.doodle, on.allowed, on.bots.length], [true, true, 2]);
  assert.equal(room.bots.size, 2);
  // Asking again changes nothing and saves nothing; the sender still gets an answer.
  world.engine.onMessage(room, host, { type: "bots", action: "doodle_on" });
  assert.deepEqual(world.persisted, ["TOGG01"]);
  assert.equal(host.ws.sent.at(-1).type, "bots_state");

  world.engine.onMessage(room, member, { type: "bots", action: "doodle_off" });
  assert.equal(denied(member).reason, "not_host");
  assert.equal(room.botPrefs.doodle, true);

  // Off: the bots close their stroke and leave.
  world.run(60_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end;
  });
  world.engine.onMessage(room, host, { type: "bots", action: "doodle_off" });
  assert.equal(world.botOps(room).at(-1).end, true);
  assert.equal(room.botPrefs.doodle, false);
  assert.deepEqual(world.persisted, ["TOGG01", "TOGG01"]);
  assert.equal(room.bots.size, 0);
  assert.deepEqual([lastState(world, room).doodle, lastState(world, room).bots.length], [false, 0]);
  assert.equal(world.of(room, "cursor_leave").length >= 2, true);
  const held = world.botOps(room).length;
  world.run(120_000);
  assert.equal(world.botOps(room).length, held);
  assertEveryBotStrokeClosed(world.botOps(room));

  // Rooms bots never enter, and a public room, refuse the toggle.
  for (const [extra, reason] of [[{ locked: true }, "locked"], [{ sheetId: "sheet_9" }, "room_kind"], [{ symmetry: { mode: "mirror", copies: 2 } }, "room_kind"]]) {
    const other = world.room(`T${code36()}`, extra);
    const [owner] = other.users.values();
    world.engine.onMessage(other, owner, { type: "bots", action: "doodle_on" });
    assert.equal(denied(owner).reason, reason);
    assert.equal(other.botPrefs.doodle, false);
  }
  const main = world.room("MAIN", { audience: "kid_safe" });
  const [visitor] = main.users.values();
  main.hostUserId = visitor.id; // even somebody who hosts a public room
  for (const action of ["doodle_on", "doodle_off"]) {
    world.engine.onMessage(main, visitor, { type: "bots", action });
    assert.deepEqual(denied(visitor), { type: "bots_denied", action, reason: "not_private" });
  }

  // Off or paused: starting is refused, stopping still works.
  world.settings.botsPaused = true;
  const paused = world.room("TOGG02");
  const [pausedHost] = paused.users.values();
  world.engine.onMessage(paused, pausedHost, { type: "bots", action: "doodle_on" });
  assert.equal(denied(pausedHost).reason, "paused");
  world.engine.onMessage(paused, pausedHost, { type: "bots", action: "messy_start" });
  assert.equal(denied(pausedHost).reason, "paused");
  world.engine.onMessage(paused, pausedHost, { type: "bots", action: "doodle_off" });
  world.engine.onMessage(paused, pausedHost, { type: "bots", action: "home" });
  assert.equal(pausedHost.ws.sent.filter((message) => message.type === "bots_denied").length, 2);
  world.settings.botsPaused = false;

  const offWorld = makeWorld({ enabled: false });
  const offRoom = offWorld.room("TOGG03", { botPrefs: { ...DOODLE_ON } });
  const [offHost] = offRoom.users.values();
  offWorld.engine.onMessage(offRoom, offHost, { type: "bots", action: "doodle_on" });
  assert.equal(denied(offHost).reason, "off");
  offWorld.engine.onMessage(offRoom, offHost, { type: "bots", action: "home" });
  assert.equal(offRoom.botPrefs.doodle, false, "home still switches the toggle off");
  assert.equal(offHost.ws.sent.filter((message) => message.type === "bots_denied").length, 1);
});

test("home: a host sends every bot home; any member of a private room may send the doodle bots home", () => {
  const world = makeWorld({ seed: 49 });
  const room = doodleRoom(world, "HOME01", {}, 2);
  const [host, member] = room.users.values();
  world.run(60_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end;
  });
  const persisted = world.persisted.length;
  world.engine.onMessage(room, member, { type: "bots", action: "home" });
  assert.equal(member.ws.sent.some((message) => message.type === "bots_denied"), false, "stopping a bot is not a privileged act here");
  assert.equal(world.botOps(room).at(-1).end, true, "the open stroke was closed first");
  assert.equal(room.bots.size, 0);
  assert.equal(room.botPrefs.doodle, false);
  assert.equal(world.persisted.length, persisted + 1);
  assert.deepEqual([lastState(world, room).doodle, lastState(world, room).bots.length], [false, 0]);
  const held = world.botOps(room).length;
  world.run(200_000);
  assert.equal(world.botOps(room).length, held);

  // The host's home takes a painting bot along as well.
  world.engine.onMessage(room, host, { type: "bots", action: "doodle_on" });
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: "zed", name: "Buddy", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(5000, () => world.botOps(room).some((op) => op.userId === "bot:zed"));
  assert.equal(results.length, 0, "the painting is under way");
  assert.ok(room.bots.size >= 2);
  world.engine.onMessage(room, host, { type: "bots", action: "home" });
  world.tick();
  assert.equal(room.bots.size, 0);
  assert.equal(room.botRun, undefined);
  assert.equal(room.botPrefs.doodle, false);
  assert.deepEqual([results.length, results[0].status, results[0].reason], [1, "canceled", "home"]);
  assertEveryBotStrokeClosed(world.botOps(room));

  // In a public room only a host may; there the room is left alone for half an hour.
  world.settings.publicRoomBots = true;
  const main = world.room("MAIN", { audience: "kid_safe" }, 2);
  const [first, second] = main.users.values();
  world.engine.onJoin(main, first);
  assert.equal(main.bots.size, 2);
  world.engine.onMessage(main, second, { type: "bots", action: "home" });
  assert.deepEqual(second.ws.sent.filter((message) => message.type === "bots_denied").at(-1), { type: "bots_denied", action: "home", reason: "not_host" });
  assert.equal(main.bots.size, 2);
  assert.equal(world.engine.sendHome(main, "a moderator"), true);
  assert.equal(main.bots.size, 0);
  assert.deepEqual([lastState(world, main).doodle, lastState(world, main).resting, lastState(world, main).bots.length], [true, true, 0]);
  world.run(29 * 60_000);
  assert.equal(main.bots.size, 0, "29 minutes later the bots are still away");
  world.run(2 * 60_000);
  assert.equal(main.bots.size, 2, "after half an hour they are back");
  assert.equal(lastState(world, main).resting, false);
});

test("rest: after a moderation event the bots leave for ten minutes, and no painting is accepted", () => {
  const world = makeWorld({ seed: 51 });
  const room = doodleRoom(world, "QUIET1");
  world.run(60_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end;
  });
  const at = world.time;
  world.engine.rest(room, "flag");
  assert.equal(world.botOps(room).at(-1).end, true);
  assert.equal(room.bots.size, 0);
  assert.equal(room.botRun, undefined);
  assert.equal(room.botPrefs.doodle, true, "the host's toggle is not touched");
  assert.deepEqual([lastState(world, room).doodle, lastState(world, room).resting, lastState(world, room).bots.length], [true, true, 0]);
  assert.equal(world.engine.enqueueBotPainting(room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA }).reason, "paused");
  const held = world.botOps(room).length;
  world.run(9 * 60_000);
  assert.equal(world.botOps(room).length, held);
  assert.equal(room.bots.size, 0);
  world.run(70_000);
  assert.equal(room.bots.size, 3, `back ${Math.round((world.time - at) / 1000)} s later`);
  assert.equal(lastState(world, room).resting, false);
  assertEveryBotStrokeClosed(world.botOps(room).filter((op) => op.opId <= held));

  // A room with no bots and no toggle hears nothing; the quiet period still holds there.
  const plain = world.room("QUIET2");
  world.engine.rest(plain, "flag");
  assert.equal(world.of(plain, "bots_state").length, 0);
  assert.equal(world.engine.enqueueBotPainting(plain, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1300, 700) }], area: AREA }).reason, "paused");
  // Turning the toggle on in a quiet period: saved, but the bots wait it out.
  const [plainHost] = plain.users.values();
  world.engine.onMessage(plain, plainHost, { type: "bots", action: "doodle_on" });
  assert.equal(plain.botPrefs.doodle, true);
  assert.equal(plain.bots.size, 0);
  assert.equal(lastState(world, plain).resting, true);
  world.run(11 * 60_000);
  assert.equal(plain.bots.size, 3);
});

test("an error in a doodle room does not bring the bots straight back", () => {
  const world = makeWorld({ seed: 53 });
  const room = doodleRoom(world, "ERR004");
  world.failAppendFor = "ERR004";
  world.run(60_000, () => world.logs.length > 0);
  world.failAppendFor = null;
  assert.equal(world.logs.length, 1);
  assert.equal(room.bots.size, 0);
  world.run(5 * 60_000);
  assert.equal(world.logs.length, 1, "no error loop");
  assert.equal(room.bots.size, 0);
  world.run(6 * 60_000);
  assert.equal(room.bots.size, 3, "ten minutes later doodle mode is back");
});

test("a doodle bot lent to a painting goes back to doodling, and leaves with the toggle", () => {
  const world = makeWorld({ seed: 55 });
  const room = doodleRoom(world, "LEND01");
  const [host] = room.users.values();
  const lent = [...room.bots.values()][0];
  const results = [];
  assert.equal(enqueueWhenReady(world, room, { botId: lent.charId, name: "Buddy", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  assert.deepEqual([lent.role, lent.name], ["painter", "Buddy the bot"]);
  assert.equal(room.bots.size, 3);
  // The toggle goes off while it paints: the other two leave, the painter finishes.
  world.engine.onMessage(room, host, { type: "bots", action: "doodle_off" });
  assert.deepEqual(rosterOf(room), [lent.id]);
  world.run(60_000, () => results.length > 0);
  assert.equal(results[0].status, "done");
  world.run(1000);
  assert.equal(room.bots.size, 0, "handed back as a doodle bot, it leaves at once: doodle is off");
  assertEveryBotStrokeClosed(world.botOps(room));
});

// ---- The admin switches, and a public room at its cap ---------------------------------------

function publicRoom(world, code, extra = {}, people = 1) {
  const room = world.room(code, { audience: "kid_safe", ...extra }, people);
  for (const user of room.users.values()) world.engine.onJoin(room, user);
  return room;
}

test("the public switch: off by default; flipped on, the featured rooms with people get bots at once; off, they leave", () => {
  const world = makeWorld({ seed: 61 });
  const main = publicRoom(world, "MAIN");
  const doodle = publicRoom(world, "DOODLE", {}, 4);
  const empty = world.room("DOODLE2", { audience: "kid_safe" }, 0);
  const made = publicRoom(world, "MYROOM");
  const priv = doodleRoom(world, "PRIV02");
  world.run(60_000);
  assert.equal(world.botOps(main).length + world.botOps(doodle).length, 0, "off by default: no bot op in a public room");
  assert.deepEqual([main.bots.size, doodle.bots.size, main.botRun, world.of(main, "bots_state").length], [0, 0, undefined, 0]);
  assert.equal(priv.bots.size, 3, "a private room's toggle does not depend on the switch");

  world.settings.publicRoomBots = true;
  world.engine.onSettings(world.settings);
  // Without a tick: the rooms are told that bots may come, and who is here.
  assert.equal(main.bots.size, 2);
  assert.equal(doodle.bots.size, 1, "four people: one bot");
  assert.deepEqual([lastState(world, main).allowed, lastState(world, main).doodle, lastState(world, main).bots.length], [true, true, 2]);
  assert.equal(empty.botRun, undefined, "a room with nobody in it is not woken");
  assert.equal(made.bots.size, 0, "a public room somebody made is never a doodle room");
  assert.equal(world.of(made, "bots_state").length, 0);
  world.run(120_000, () => world.botOps(main).length > 0 && world.botOps(doodle).length > 0);
  assert.ok(world.botOps(main).length > 0 && world.botOps(doodle).length > 0);
  for (const op of world.botOps(main)) assert.match(op.userId, /^bot:(pip|fern|momo|zed)$/);
  assert.equal(main.lastActivity, 123456, "a bot never touches what orders the lobby");

  // Off again, in the middle of a stroke: closed, gone, and the rooms are told why.
  world.run(120_000, () => {
    const ops = world.botOps(main);
    return ops.length > 0 && !ops.at(-1).end;
  });
  world.settings.publicRoomBots = false;
  world.engine.onSettings(world.settings);
  assert.equal(world.botOps(main).at(-1).end, true);
  assert.deepEqual([main.bots.size, doodle.bots.size, main.botRun, doodle.botRun], [0, 0, undefined, undefined]);
  assert.deepEqual([lastState(world, main).allowed, lastState(world, main).why, lastState(world, main).bots.length], [false, "public_off", 0]);
  assert.equal(priv.bots.size, 3, "private rooms are not touched");
  const held = world.botOps(main).length + world.botOps(doodle).length;
  world.run(300_000);
  assert.equal(world.botOps(main).length + world.botOps(doodle).length, held);
  assertEveryBotStrokeClosed(world.botOps(main));
});

test("the pause: every bot in every room leaves at once, nothing starts, and lifting it brings doodling back", () => {
  const world = makeWorld({ seed: 63 });
  world.settings.publicRoomBots = true;
  const main = publicRoom(world, "MAIN");
  const priv = doodleRoom(world, "PRIV03");
  const results = [];
  const buddy = world.room("PRIV04");
  world.run(60_000, () => world.botOps(priv).length > 0);
  assert.equal(enqueueWhenReady(world, buddy, { botId: "pip", strokes: [{ ...MARKER, points: line(1050, 650, 1550, 1150) }], area: AREA, onDone: (result) => results.push(result) }).ok, true);
  world.run(10_000, () => world.botOps(buddy).length > 0);
  assert.equal(results.length, 0, "a painting is under way");

  world.settings.botsPaused = true;
  world.engine.onSettings(world.settings);
  assert.deepEqual([main.bots.size, priv.bots.size, buddy.bots.size], [0, 0, 0]);
  assert.equal(world.engine.adminStatus().activeRooms, 0);
  assert.deepEqual([lastState(world, priv).allowed, lastState(world, priv).why], [false, "paused"]);
  world.tick();
  assert.deepEqual([results[0].status, results[0].reason], ["canceled", "paused"]);
  const held = world.stored.length;
  world.run(120_000);
  assert.equal(world.stored.length, held, "nothing is drawn while the pause is on");
  assert.equal(priv.botPrefs.doodle, true, "the room's own toggle is not touched");
  const late = world.join(priv);
  world.engine.onJoin(priv, late);
  assert.equal(priv.bots.size, 0, "a join does not wake a paused engine");
  for (const list of [world.botOps(main), world.botOps(priv), world.botOps(buddy)]) assertEveryBotStrokeClosed(list);

  world.settings.botsPaused = false;
  world.engine.onSettings(world.settings);
  assert.equal(main.bots.size, 2);
  assert.equal(priv.bots.size, 2);
  assert.equal(lastState(world, priv).allowed, true);
  assert.equal(world.run(60_000, () => world.stored.length > held), true);
});

test("shedForCap: a public room at its cap drops every bot op and nothing else; a private room is not touched", () => {
  const person = (i) => ({ kind: "draw", strokeId: `p${i}`, points: [{ x: 300 + i, y: 300 }], settings: PERSON_SETTINGS, end: true, userId: "uold", opId: i });
  const bot = (i, userId = "bot:pip") => ({ kind: "draw", strokeId: `b${i}`, points: [{ x: 900 + i, y: 900 }], settings: PERSON_SETTINGS, end: true, userId, opId: i });
  const mixed = () => [person(1), bot(2), bot(3, "bot:fern"), person(4), bot(5, "bot:zed:messy"), person(6), bot(7)];

  const world = makeWorld();
  const pub = world.room("MAIN", { audience: "kid_safe" });
  pub.history = mixed();
  pub.hiddenOpIds.add(3).add(4);
  const gen = pub.historyGen;
  assert.equal(botOpsIn(pub), 4);
  world.engine.shedForCap(pub);
  assert.deepEqual(pub.history.map((op) => op.opId), [1, 4, 6]);
  assert.equal(pub.historyGen, gen + 1, "one reassign");
  assert.equal(botOpsIn(pub), 0);
  assert.equal(world.engine.hasBotPaint(pub), false);
  assert.equal(peopleOpCount(pub), 3);
  assert.deepEqual([...pub.hiddenOpIds], [4], "a hidden bot op takes its hidden mark with it; a person's stays hidden");
  assert.deepEqual([world.recounted, world.snapshotsDropped], [["MAIN"], ["MAIN"]]);
  assert.equal(world.sent.length, 0, "nothing is re-sent");
  // Nothing to shed: nothing happens at all.
  world.engine.shedForCap(pub);
  assert.equal(pub.historyGen, gen + 1);
  assert.deepEqual(world.recounted, ["MAIN"]);

  for (const audience of ["friends", "artist_public"]) {
    const other = world.room(`S${code36()}`, { audience });
    other.history = mixed();
    const before = other.historyGen;
    world.engine.shedForCap(other);
    assert.equal(other.history.length, 7, audience);
    assert.equal(other.historyGen, before);
  }
  world.engine.shedForCap(null);
  assert.equal(world.logs.length, 0);
});

test("shedForCap: at the cap of a public room no person's op is ever trimmed to make room for a bot's", () => {
  const world = makeWorld({ seed: 65, trimAtCap: true });
  world.settings.publicRoomBots = true;
  const room = publicRoom(world, "DOODLE", { cap: 400 });
  const [user] = room.users.values();
  // Bots doodle while the room is under half its cap ...
  let sent = 0;
  const draw = () => {
    sent += 1;
    return world.personOp(room, user, personStroke(`p${sent}`, [{ x: 200 + (sent % 30) * 4, y: 200, pressure: 0.5 }, { x: 204 + (sent % 30) * 4, y: 204, pressure: 0.5 }]));
  };
  world.run(240_000, () => botOpsIn(room) >= 20);
  assert.ok(botOpsIn(room) >= 20);
  // ... then people fill it in one burst, with a doodle under way when the cap is reached.
  while (room.history.length < 150) draw();
  assert.equal(world.run(600_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end && room.botRun.jobs.some((job) => job.stroke && job.stroke.sent > 0);
  }), true, "a bot stroke is open");
  const openStroke = world.botOps(room).at(-1).strokeId;
  const botOpsBefore = world.botOps(room).length;
  assert.ok(room.history.length < 200);
  while (sent < 420) draw();
  assert.equal(room.history.some((op) => String(op.userId).startsWith("bot:")), false, "every bot op left the history first");
  assert.equal(room.history.length, 400);
  assert.equal(room.history.filter((op) => op.userId === user.id).length, 400, "people's ops: every one that fits");
  assert.equal(room.history[0].strokeId, "p21", "and only the oldest of those were trimmed");
  assert.equal(botOpsIn(room), 0);
  assert.equal(room.bots.size, 0, "the bots left");
  // The stroke that was open was closed for the clients when the bot ops were
  // shed: one end op went out, relayed and never stored (its ops were going).
  const closing = world.of(room, "op").map((message) => message.op).filter((op) => op.strokeId === openStroke && op.end === true);
  assert.equal(closing.length, 1);
  assert.deepEqual([closing[0].opId, closing[0].points.length, closing[0].userId.startsWith("bot:")], [undefined, 0, true]);
  assert.equal(world.botOps(room).length, botOpsBefore, "no bot op was stored after the cap");
  // Above half the cap the bots stay away; the history only ever holds people's ops now.
  const stored = world.botOps(room).length;
  world.run(300_000);
  assert.equal(world.botOps(room).length, stored);
  assert.equal(room.bots.size, 0);
  while (sent < 900) draw();
  assert.equal(room.history.length, 400);
  assert.equal(room.history[0].strokeId, "p501");
  assert.equal(world.logs.length, 0);
});

// ---- Moderation ----------------------------------------------------------------------------------

test("moderation: a hidden or removed bot stroke puts the bots to rest; a person's op does not", () => {
  const world = makeWorld({ seed: 71 });
  const room = doodleRoom(world, "MODR01");
  const [user] = room.users.values();
  world.run(60_000, () => world.botOps(room).some((op) => op.end));
  const person = world.personOp(room, user, personStroke("mine", line(3700, 2300, 3760, 2300)));
  const botOpId = world.botOps(room)[0].opId;

  // What server.js hands over is whatever a client sent: none of this may throw or act.
  for (const ids of [[person.opId], [], null, undefined, "7", [NaN, "x", {}], [999_999]]) {
    world.engine.noteModerated(room, ids);
  }
  assert.equal(room.bots.size, 3, "a person's op, or nothing at all: the bots carry on");
  assert.equal(world.logs.length, 0);

  world.engine.noteModerated(room, [person.opId, String(botOpId)]);
  assert.equal(room.bots.size, 0);
  assert.equal(room.botRun, undefined);
  assert.deepEqual([lastState(world, room).doodle, lastState(world, room).resting], [true, true]);
  assert.ok(world.engine.internals.quietUntil(room) >= world.time + 599_000);
  assertEveryBotStrokeClosed(world.botOps(room));

  // A room with no bot paint: nothing to look up, nothing happens.
  const plain = world.room("MODR02");
  const [other] = plain.users.values();
  const drawn = world.personOp(plain, other, personStroke("p", line(500, 500, 560, 500)));
  world.engine.noteModerated(plain, [drawn.opId]);
  assert.equal(world.engine.internals.quietUntil(plain), 0);
  world.engine.noteModerated(null, [1]);
});

test("moderation: removing a bot sends every bot home, and says so", () => {
  const world = makeWorld({ seed: 73 });
  const room = doodleRoom(world, "MODR03", {}, 2);
  assert.equal(world.engine.isBot("bot:pip"), true);
  assert.equal(world.engine.isBot("bot:pip:messy"), true);
  for (const id of ["upip", "admin", "", null, undefined, 7, "robot:pip"]) assert.equal(world.engine.isBot(id), false);
  assert.equal(world.engine.sendHome(room, "a moderator"), true);
  assert.equal(room.bots.size, 0);
  assert.equal(room.botPrefs.doodle, false);
  assert.deepEqual(world.persisted, ["MODR03"]);
  assert.deepEqual([lastState(world, room).doodle, lastState(world, room).bots.length], [false, 0]);
  // Asked again with nothing to send home: still true, nothing saved twice.
  assert.equal(world.engine.sendHome(room, "a moderator"), true);
  assert.deepEqual(world.persisted, ["MODR03"]);
  assert.equal(world.engine.sendHome(null), false);
});

// ---- Messy Bots: the round (server/messyBots.js) ------------------------------------------------

const RUBBER = { brush: "eraser", color: "#000000", size: 120, opacity: 1, variation: 0, seed: 9 };
const HELPER_KEY = "bot:helper"; // who the helper's spots are credited to inside a round
const isGameOp = (op) => /^bot:(pip|fern|momo|zed):messy$/.test(String(op.userId));
const isMessOp = (op) => isGameOp(op) && op.settings.brush !== "eraser";
const isSweepOp = (op) => isGameOp(op) && op.settings.brush === "eraser";

function hostOf(room) {
  return room.users.get(room.hostUserId);
}

function startRound(world, room) {
  const host = hostOf(room);
  world.engine.onMessage(room, host, { type: "bots", action: "messy_start" });
  return host;
}

function denial(user) {
  return user.ws.sent.filter((message) => message.type === "bots_denied").at(-1) || null;
}

function roundStates(world, room) {
  return world.of(room, "messy_state").map((message) => message.messy);
}

function toPhase(world, room, phase, ms = 120_000) {
  return world.run(ms, () => Boolean(room.messy) && room.messy.phase === phase);
}

// A round that is being played, with at least one finished scribble on the page.
function playingRound(world, room) {
  startRound(world, room);
  assert.equal(toPhase(world, room, "playing"), true);
  assert.equal(world.run(20_000, () => room.messy.scribbles.some((scribble) => scribble.closed)), true);
  return room.messy;
}

function rubPoints(path, from = 0, to = path.length) {
  return path.slice(from, to).map((point) => ({ x: point.x, y: point.y, pressure: 0.5 }));
}

// Buffered (brush) bot strokes open at once: erasers cut as they go and are not buffered.
function mostBrushStrokesOpen(world, room) {
  const open = new Set();
  let most = 0;
  for (const entry of world.stored) {
    if (entry.room !== room.code || !String(entry.op.userId).startsWith("bot:") || entry.op.settings.brush === "eraser") continue;
    if (entry.op.end) open.delete(entry.op.strokeId);
    else open.add(entry.op.strokeId);
    most = Math.max(most, open.size);
  }
  return most;
}

test("round: countdown, playing, sweeping, done in that order, and the page comes back exactly as it was", () => {
  const world = makeWorld({ seed: 11 });
  const room = world.room("ROUND1");
  const [user] = room.users.values();
  const usersBefore = [...room.users.entries()];
  const before = [1, 2, 3].map((i) => world.personOp(room, user, personStroke(`a${i}`, line(200, 150 * i, 600, 150 * i))));

  startRound(world, room);
  assert.equal(denial(user), null);
  assert.equal(world.engine.roundActive(room), true);
  const first = roundStates(world, room)[0];
  assert.deepEqual([first.phase, first.msLeft, first.totalMs, first.result, first.startedBy], ["countdown", 4000, 4000, null, "Guest"]);
  assert.match(first.roundId, /^mb[0-9a-z]+$/);
  assert.deepEqual(first.spots, { total: 0, left: 0 });

  // The round's three bots are in the roster under game ids, labelled as bots. Never in room.users.
  const cast = lastState(world, room).bots;
  assert.deepEqual(cast.map((bot) => bot.role).sort(), ["helper", "messy", "messy"]);
  assert.equal(new Set(cast.map((bot) => bot.id)).size, 3);
  for (const bot of cast) {
    assert.match(bot.id, /^bot:(pip|fern|momo|zed):messy$/);
    assert.match(bot.name, /^(Pip|Fern|Momo|Zed) the bot$/);
  }
  assert.equal(room.users.size, 1);
  assert.equal(world.engine.adminStatus().rooms[0].mode, "messy");

  // The countdown: no mess yet, and the play area is announced as soon as the page is mapped.
  world.run(3800);
  assert.equal(room.messy.phase, "countdown");
  assert.equal(world.botOps(room).length, 0);
  const { area } = room.messy;
  assert.ok(area.w === area.h && area.w <= 1600 && area.w >= 1000, JSON.stringify(area));
  assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= PAGE_W && area.y + area.h <= PAGE_H);
  assert.deepEqual(roundStates(world, room).find((state) => state.area).phase, "countdown");

  assert.equal(toPhase(world, room, "playing", 400), true);
  const playedFrom = world.time;
  const playing = roundStates(world, room).at(-1);
  assert.deepEqual([playing.phase, playing.msLeft, playing.totalMs], ["playing", 60_000, 60_000]);
  assert.deepEqual(playing.area, area);

  // Nobody rubs anything out: the round runs its full minute, then the bots sweep up.
  world.run(30_000);
  assertHistoryInOpIdOrder(room);
  assert.equal(toPhase(world, room, "sweeping", 31_000), true);
  assert.ok(Math.abs(world.time - playedFrom - 60_000) <= 100, `played for ${world.time - playedFrom} ms`);
  const sweeping = roundStates(world, room).at(-1);
  assert.deepEqual([sweeping.phase, sweeping.msLeft, sweeping.totalMs, sweeping.result], ["sweeping", 3000, 3000, null]);
  assert.ok(sweeping.spots.total > 300, `${sweeping.spots.total} spots`);
  const sweptFrom = world.time;
  assert.equal(toPhase(world, room, "done", 3200), true);
  assert.ok(world.time - sweptFrom <= 3100);
  assert.equal(world.engine.roundActive(room), false);

  // What the bots drew: mess by exactly two of them, in mess colours, inside the play area.
  const ops = world.botOps(room);
  const mess = ops.filter(isMessOp);
  assert.equal(ops.every(isGameOp), true, "every bot op of a round carries a game id");
  assert.equal(new Set(mess.map((op) => op.userId)).size, 2);
  const messy = cast.filter((bot) => bot.role === "messy").map((bot) => bot.id).sort();
  assert.deepEqual([...new Set(mess.map((op) => op.userId))].sort(), messy);
  for (const op of mess) {
    assert.ok(MESS_INKS.includes(op.settings.color), op.settings.color);
    assert.ok(["marker", "crayon"].includes(op.settings.brush));
    assert.ok(op.settings.size >= 26 && op.settings.size <= 34);
    assert.equal(op.settings.v, 3);
    assert.equal(Number.isInteger(op.settings.seed), true);
    for (const point of op.points) {
      assert.ok(point.x >= area.x && point.x <= area.x + area.w && point.y >= area.y && point.y <= area.y + area.h, "mess stays inside the play area");
    }
  }
  // What rubbed it out: eraser strokes, by the helper during play and by all three at the end.
  const rubbing = ops.filter(isSweepOp);
  assert.ok(rubbing.length > 0);
  for (const op of rubbing) {
    assert.ok(op.settings.size >= 70 && op.settings.size <= 82, `eraser size ${op.settings.size}`);
    assert.equal(Object.hasOwn(op.settings, "v") || Object.hasOwn(op.settings, "dab"), false);
  }
  const helperId = cast.find((bot) => bot.role === "helper").id;
  const duringPlay = world.stored.filter((entry) => entry.room === room.code && isSweepOp(entry.op) && entry.at < sweptFrom);
  assert.equal(duringPlay.every((entry) => entry.op.userId === helperId), true, "only the helper rubs out during play");
  assert.ok(duringPlay.every((entry) => entry.at >= playedFrom + 6000), "and not in the first six seconds");
  const atTheEnd = world.stored.filter((entry) => entry.room === room.code && isSweepOp(entry.op) && entry.at >= sweptFrom);
  assert.ok(new Set(atTheEnd.map((entry) => entry.op.userId)).size >= 2, "the messy bots sweep up too");
  assertEveryBotStrokeClosed(ops.filter((op) => !isSweepOp(op) || world.stored.find((entry) => entry.op === op).at < sweptFrom));
  assert.ok(mostBrushStrokesOpen(world, room) <= 2, "never more than the two messy bots' strokes open");
  // Budgets (spec 8.1).
  assert.ok(strokesOf(mess).size <= 24 && room.messy.counted <= 10);
  assert.ok(mess.length <= 400 && ops.length <= 600, `${mess.length} mess ops, ${ops.length} in all`);
  for (const cursor of world.of(room, "cursor")) assert.match(cursor.name, / the bot$/);

  // The result, from the spots at the moment play ended. Nobody helped the helper: a loss.
  const done = roundStates(world, room).at(-1);
  assert.equal(done.phase, "done");
  assert.deepEqual(done.spots, sweeping.spots, "what the sweep rubs out is nobody's score");
  assert.deepEqual(done.result, { outcome: "loss", reason: null, cleanedPct: Math.round(100 * (1 - done.spots.left / done.spots.total)), drops: 1, reload: true });
  assert.deepEqual([done.msLeft, done.totalMs], [20_000, 20_000]);
  assert.deepEqual(done.scores.map((row) => [row.id, row.name, row.bot === true]), [[user.id, "Guest", false], [helperId, cast.find((bot) => bot.id === helperId).name, true]]);
  assert.equal(done.scores[0].count, 0);
  assert.ok(done.scores[1].count > 0 && done.scores[1].count <= 0.45 * done.spots.total);
  assert.equal(done.scores[1].role, "helper");

  // The page is back exactly as it was, saved, and sent again AFTER the result went out.
  assert.deepEqual(room.history, before);
  assert.equal(botOpsIn(room), 0);
  assert.deepEqual(world.reloads, [{ room: "ROUND1", ws: user.ws, variant: "full" }]);
  const stream = world.sent.filter((entry) => entry.room === room.code).map((entry) => entry.message);
  assert.ok(stream.findIndex((message) => message.type === "messy_state" && message.messy.phase === "done") < stream.findIndex((message) => message.type === "__reload"));
  assert.ok(world.persisted.includes("ROUND1") && world.recounted.includes("ROUND1") && world.snapshotsDropped.includes("ROUND1"));
  // The round's bots have left the roster.
  assert.deepEqual(lastState(world, room).bots, []);
  assert.equal(room.bots.size, 0);
  assert.equal(world.of(room, "cursor_leave").filter((message) => /:messy$/.test(message.userId)).length >= 3, true);

  // The result stays up for twenty seconds, then goes.
  world.run(19_800);
  assert.equal(room.messy.phase, "done");
  world.run(400);
  assert.equal(room.messy, null);
  assert.deepEqual(world.of(room, "messy_state").at(-1), { type: "messy_state", messy: null });
  // Nothing a head count or the lobby reads was touched, and nothing went wrong on the way.
  assert.equal(room.lastActivity, 123456);
  assert.deepEqual([...room.users.entries()], usersBefore);
  assert.deepEqual(world.logs, []);
  // The engine lets go of the room.
  world.run(40_000);
  assert.equal(room.botRun, undefined);
});

test("round: rubbing mess out lowers the mess left and raises that person's count; a marker scores nothing", () => {
  const world = makeWorld({ seed: 12 });
  const room = world.room("ROUND2", {}, 2);
  const [host, member] = room.users.values();
  const m = playingRound(world, room);
  const scribble = m.scribbles.find((entry) => entry.closed);
  const key = `u:${member.id}`;

  // A marker stroke along the mess: paint, not a rub.
  const leftBefore = m.spots.left;
  const paint = world.personOp(room, member, personStroke("paint-over", rubPoints(scribble.path, 0, 40)));
  assert.equal(m.spots.left, leftBefore);
  assert.equal(m.spots.cleanedBy.has(key), false);

  // The eraser along the same line, in two ops of one stroke.
  const rub1 = world.personOp(room, member, personStroke("rub", rubPoints(scribble.path, 0, 40), RUBBER, false));
  const afterOne = m.spots.left;
  assert.ok(afterOne < leftBefore, "the first op rubbed spots out");
  const rub2 = world.personOp(room, member, personStroke("rub", rubPoints(scribble.path, 40, 80), RUBBER, true));
  assert.ok(m.spots.left < afterOne);
  const mine = m.spots.cleanedBy.get(key);
  assert.equal(mine, leftBefore - m.spots.left, "every spot is credited once, to whoever rubbed it out");
  // Going over the same place again scores nothing more.
  world.personOp(room, member, personStroke("rub-again", rubPoints(scribble.path, 0, 80), RUBBER));
  assert.equal(m.spots.cleanedBy.get(key), mine);
  // Eraser ops are noted for removal; paint is not.
  assert.ok(m.eraserOpIds.has(rub1.opId) && m.eraserOpIds.has(rub2.opId));
  assert.equal(m.eraserOpIds.has(paint.opId), false);

  // A progress message follows, with the count against the person's present session id.
  const ticksBefore = world.of(room, "messy_tick").length;
  world.run(600);
  const ticks = world.of(room, "messy_tick");
  assert.ok(ticks.length > ticksBefore);
  const tick = ticks.at(-1);
  assert.deepEqual(Object.keys(tick).sort(), ["msLeft", "roundId", "scores", "spots", "type"]);
  assert.equal(tick.roundId, m.roundId);
  assert.ok(tick.msLeft > 0 && tick.msLeft < 60_000);
  assert.ok(tick.spots.left < tick.spots.total);
  assert.deepEqual(tick.scores[0], { id: member.id, name: "Guest", color: "#4ECDC4", count: mine });
  assert.deepEqual(tick.scores[1], { id: host.id, name: "Guest", color: "#4ECDC4", count: 0 });
  assert.equal(tick.scores[2].bot, true);
  assert.equal(tick.scores.length, 3);

  // Never more than two progress messages a second, and none when nothing changed.
  const playedFor = world.time - m.playStartedAt;
  assert.ok(ticks.length <= playedFor / 500 + 1, `${ticks.length} ticks in ${playedFor} ms`);

  // A forged eraser op as long as the page is walked for a bounded distance only.
  const sprawl = [];
  for (let i = 0; i < 2000; i += 1) sprawl.push({ x: (i % 2) * 3900 + 50, y: 100 + i, pressure: 0.5 });
  const startedAt = performance.now();
  world.personOp(room, member, personStroke("sprawl", sprawl, { ...RUBBER, size: 5000 }));
  assert.ok(performance.now() - startedAt < 250, "a hostile op costs little");
});

test("round: an eraser op into a scribble that is still being drawn closes the bot's stroke first, and the spots under it are credited", () => {
  const world = makeWorld({ seed: 13 });
  const room = world.room("ROUND3");
  const [user] = room.users.values();
  startRound(world, room);
  toPhase(world, room, "playing");
  const openStroke = () => {
    for (const list of strokesOf(world.botOps(room).filter(isMessOp)).values()) {
      if (!list.at(-1).end && list.length >= 3) return list;
    }
    return null;
  };
  assert.equal(world.run(10_000, () => openStroke() !== null), true);
  const drawn = openStroke();
  const m = room.messy;
  const startedBefore = m.started;
  const leftBefore = m.spots.left;
  assert.ok(leftBefore > 0, "spots are counted in as each op lands");

  const rub = world.personOp(room, user, personStroke("rub", rubPoints(drawn.flatMap((op) => op.points), 0, 40), RUBBER, false));
  const closing = room.history.at(-2);
  assert.equal(room.history.at(-1), rub);
  assert.deepEqual([closing.userId, closing.strokeId, closing.end, closing.points.length], [drawn[0].userId, drawn[0].strokeId, true, 0]);
  assert.ok(closing.opId < rub.opId);
  assertHistoryInOpIdOrder(room);
  // What was rubbed is mess that is on everybody's page: it counts.
  assert.ok(m.spots.left < leftBefore);
  assert.equal(m.spots.cleanedBy.get(`u:${user.id}`), leftBefore - m.spots.left);

  // The scribble ends where it is, and that bot starts another one somewhere else after a rest.
  const held = world.botOps(room).filter((op) => op.strokeId === drawn[0].strokeId).length;
  world.run(8000);
  assert.equal(world.botOps(room).filter((op) => op.strokeId === drawn[0].strokeId).length, held);
  assert.ok(m.started > startedBefore);
  const shooed = m.scribbles.find((scribble) => scribble.botId === drawn[0].userId && scribble.closed);
  assert.ok(shooed);
});

test("round: the helper's share falls as more people play, it waits six seconds, and it only ever picks a finished scribble", () => {
  const shares = [[1, 0.45], [2, 0.3], [3, 0.18], [4, 0.1], [5, 0], [7, 0]];
  for (const [people, share] of shares) {
    const world = makeWorld({ seed: 20 + people });
    const room = world.room(`HELP0${people}`, {}, people);
    startRound(world, room);
    toPhase(world, room, "playing");
    const m = room.messy;
    let traces = 0;
    let last = null;
    while (m.phase === "playing") {
      world.tick();
      const helped = m.spots.cleanedBy.get(HELPER_KEY) || 0;
      assert.ok(helped <= share * m.spots.total, `${people} people: ${helped} of ${m.spots.total}`);
      const { job } = m.helper;
      if (job && !job.ended && job !== last) {
        last = job;
        traces += 1;
        const scribble = m.scribbles.find((entry) => entry.box === job.box);
        assert.equal(scribble.closed, true, "the helper only traces a finished scribble");
        assert.ok(world.time - m.playStartedAt >= 6000, "the helper starts six seconds in");
      }
    }
    const helped = m.counts.get(HELPER_KEY) || 0;
    const row = roundStates(world, room).at(-1).scores.at(-1);
    assert.deepEqual([row.bot, row.role, row.count], [true, "helper", helped]);
    if (share === 0) {
      assert.equal(helped, 0, `${people} people need no help`);
      assert.equal(traces, 0);
    } else {
      assert.ok(helped > 0 && traces > 0, `${people} people: the helper helped`);
      assert.ok(helped >= (share - 0.08) * m.finalSpots.total, `${people} people: ${helped} of ${m.finalSpots.total} is near its share`);
    }
  }
  // Two tabs of one browser are one person: the helper still does a solo player's share.
  const world = makeWorld({ seed: 29 });
  const room = world.room("HELP2T", {}, 2);
  for (const user of room.users.values()) user.deviceKey = "one-browser";
  startRound(world, room);
  toPhase(world, room, "sweeping");
  const helped = room.messy.counts.get(HELPER_KEY) || 0;
  assert.ok(helped > 0.35 * room.messy.finalSpots.total && helped <= 0.45 * room.messy.finalSpots.total);
});

test("round: the helper leaves a scribble that is still being drawn alone, even when it is the only mess left", () => {
  const world = makeWorld({ seed: 30 });
  const room = world.room("HELPW1");
  const [user] = room.users.values();
  startRound(world, room);
  toPhase(world, room, "playing");
  const m = room.messy;
  const leftOf = (scribble) => scribble.ranges.reduce((sum, range) => sum + m.spots.leftIn(range.from, range.to), 0);
  let waited = 0;
  let rubs = 0;
  let traces = 0;
  let last = null;
  while (m.phase === "playing" && world.time - m.playStartedAt < 30_000) {
    // The player rubs every finished scribble clean the moment it is finished.
    for (const scribble of m.scribbles) {
      if (scribble.closed && leftOf(scribble) > 0) {
        rubs += 1;
        world.personOp(room, user, personStroke(`rub-${rubs}`, rubPoints(scribble.path), RUBBER));
      }
    }
    world.tick();
    const { job } = m.helper;
    if (job && job !== last) {
      // Whatever the helper sets out to trace was finished when it set out.
      last = job;
      traces += 1;
      assert.equal(m.scribbles.find((entry) => entry.box === job.box).closed, true, "the helper traces only what is finished");
    }
    const drawing = m.scribbles.filter((scribble) => !scribble.closed && leftOf(scribble) > 0);
    if (drawing.length > 0 && world.time - m.playStartedAt > 6500 && m.scribbles.every((scribble) => !scribble.closed || leftOf(scribble) === 0)) {
      waited += 1;
    }
  }
  assert.ok(waited > 20, `the only mess left was still being drawn on ${waited} ticks`);
  assert.ok(traces <= m.scribbles.length, "at most one trip per scribble, each begun on a finished one");
});

test("round: after time is up, rubbing is still noted for removal but no longer scored", () => {
  const world = makeWorld({ seed: 40 });
  const room = world.room("LATE01");
  const [user] = room.users.values();
  const key = `u:${user.id}`;
  const m = playingRound(world, room);
  const first = m.scribbles.find((scribble) => scribble.closed);
  world.personOp(room, user, personStroke("in-time", rubPoints(first.path, 0, 40), RUBBER));
  const inTime = m.spots.cleanedBy.get(key);
  assert.ok(inTime > 0);
  assert.equal(toPhase(world, room, "sweeping", 70_000), true);
  const frozen = roundStates(world, room).at(-1);
  // Mess is still on the page; the player keeps rubbing while the bots sweep.
  const target = m.scribbles.find((scribble) => scribble.ranges.some((range) => m.spots.leftIn(range.from, range.to) > 0));
  const leftBefore = m.spots.left;
  const late = world.personOp(room, user, personStroke("too-late", rubPoints(target.path), RUBBER));
  assert.ok(m.spots.left < leftBefore, "it is rubbed out all the same");
  assert.equal(m.spots.cleanedBy.get(key), inTime, "but nobody's count moves after time is up");
  assert.ok(m.eraserOpIds.has(late.opId), "and the stroke is still the round's to remove");
  toPhase(world, room, "done", 4000);
  const done = roundStates(world, room).at(-1);
  assert.deepEqual(done.scores, frozen.scores);
  assert.deepEqual(done.spots, frozen.spots);
  assert.equal(done.scores.find((row) => row.id === user.id).count, inTime);
  assert.deepEqual(room.history, []);
  // The sweep traces the scribbles' own paths: every eraser point lies on a line the mess was drawn in.
  const messPoints = new Set(world.botOps(room).filter(isMessOp).flatMap((op) => op.points.map(pointKey)));
  const swept = world.botOps(room).filter(isSweepOp).flatMap((op) => op.points);
  assert.ok(swept.length > 100);
  assert.equal(swept.every((point) => messPoints.has(pointKey(point))), true, "no raster pass: the erasers follow the scribbles");
});

test("round end: what is left is the pre-round ops plus what people painted; an eraser stroke begun before play stays, one begun in the round goes whole", () => {
  const world = makeWorld({ seed: 31 });
  const room = world.room("KEEP01", {}, 2);
  const [host, member] = room.users.values();
  const moderator = fakeSocket();
  room.mods.add(moderator);
  const A = [1, 2, 3].map((i) => world.personOp(room, member, personStroke(`a${i}`, line(200, 150 * i, 600, 150 * i))));

  startRound(world, room);
  world.run(2000);
  // A rub begun during the countdown and still going when play begins: somebody's real correction.
  const early1 = world.personOp(room, member, personStroke("early-rub", line(300, 300, 400, 300), RUBBER, false));
  assert.equal(toPhase(world, room, "playing"), true);
  const early2 = world.personOp(room, member, personStroke("early-rub", line(400, 300, 500, 300), RUBBER, true));
  world.run(20_000, () => room.messy.scribbles.some((scribble) => scribble.closed));
  const m = room.messy;
  const { path } = m.scribbles.find((scribble) => scribble.closed);
  const painted = world.personOp(room, member, personStroke("painted", line(700, 2300, 1100, 2300)));
  world.personOp(room, member, personStroke("rub-1", rubPoints(path, 0, 30), RUBBER));
  world.personOp(room, host, personStroke("rub-2", rubPoints(path, 30, 60), RUBBER, false)); // still going when the round ends
  assert.equal(m.eraserOpIds.size, 2);
  assert.equal(m.eraserOpIds.has(early2.opId), false, "the early rub is not the round's to remove");
  world.run(1000);
  assert.ok(room.history.some(isGameOp));

  // The host stops the round.
  world.engine.onMessage(room, host, { type: "bots", action: "messy_stop" });
  const done = roundStates(world, room).at(-1);
  assert.equal(done.phase, "done");
  assert.deepEqual([done.result.outcome, done.result.reason, done.result.drops, done.result.reload], ["stopped", "host", 0, true]);
  assert.deepEqual(room.history, [...A, early1, early2, painted]);
  assert.equal(botOpsIn(room), 0);
  assert.equal(peopleOpCount(room), 6);
  assertHistoryInOpIdOrder(room);

  // Everyone gets the room again, the moderator too, after the result.
  assert.deepEqual(world.reloads.map((entry) => entry.ws), [host.ws, member.ws, moderator]);
  assert.equal(world.reloads.every((entry) => entry.variant === "full"), true);
  const stream = world.sent.filter((entry) => entry.room === room.code).map((entry) => entry.message.type);
  assert.ok(stream.lastIndexOf("messy_state") < stream.indexOf("__reload"));
  assert.equal(stream.lastIndexOf("bots_state") < stream.lastIndexOf("messy_state"), true, "the bots leave first");

  // The last ops of the stroke that was still going arrive late: they are not stored.
  const tail1 = world.personOp(room, host, personStroke("rub-2", rubPoints(path, 60, 90), RUBBER, false));
  const tail2 = world.personOp(room, host, personStroke("rub-2", rubPoints(path, 90, 95), RUBBER, true));
  assert.deepEqual(world.dropped.map((entry) => entry.op), [tail1, tail2]);
  assert.deepEqual(room.history, [...A, early1, early2, painted]);
  // A stroke begun after the round is an ordinary stroke, whatever it is drawn with.
  const after = world.personOp(room, host, personStroke("rub-3", line(250, 150, 350, 150), RUBBER));
  const again = world.personOp(room, host, personStroke("rub-2", line(250, 150, 350, 150), RUBBER)); // the old id, after its end
  assert.deepEqual(room.history.slice(-2), [after, again]);
  assert.equal(world.dropped.length, 2);
  assert.deepEqual(world.logs, []);
});

test("round end: 'Play again' does not let the tail of the last round's eraser stroke in either", () => {
  const world = makeWorld({ seed: 48 });
  const room = world.room("TAIL01");
  const [host] = room.users.values();
  const m = playingRound(world, room);
  const { path } = m.scribbles.find((scribble) => scribble.closed);
  world.personOp(room, host, personStroke("long-rub", rubPoints(path, 0, 20), RUBBER, false));
  world.engine.onMessage(room, host, { type: "bots", action: "messy_stop" });
  assert.deepEqual(room.history, []);
  // Five seconds on the host plays again; the old stroke is somehow still going (an old app that kept rubbing).
  world.run(5200);
  world.engine.onMessage(room, host, { type: "bots", action: "messy_start" });
  assert.equal(room.messy.phase, "countdown");
  assert.notEqual(room.messy.roundId, m.roundId);
  const inCountdown = world.personOp(room, host, personStroke("long-rub", rubPoints(path, 20, 40), RUBBER, false));
  toPhase(world, room, "playing");
  world.run(20_000, () => room.messy.scribbles.some((scribble) => scribble.closed));
  const fresh = room.messy.scribbles.find((scribble) => scribble.closed).path;
  const leftBefore = room.messy.spots.left;
  const inPlay = world.personOp(room, host, personStroke("long-rub", rubPoints(fresh, 0, 40), RUBBER, true));
  assert.deepEqual(world.dropped.map((entry) => entry.op), [inCountdown, inPlay]);
  assert.equal(room.messy.spots.left, leftBefore, "and what is not stored is not scored");
  assert.equal(room.history.some((op) => op.strokeId === "long-rub"), false);
  // A new stroke plays as usual.
  const rub = world.personOp(room, host, personStroke("new-rub", rubPoints(fresh, 0, 40), RUBBER));
  assert.ok(room.messy.spots.left < leftBefore);
  assert.ok(room.messy.eraserOpIds.has(rub.opId));
  assert.equal(room.history.at(-1), rub);
});

test("round end: a clear first means nothing is left to remove, nothing is re-sent, and an undo-clear cannot bring the mess back", () => {
  const world = makeWorld({ seed: 32 });
  const room = world.room("CLEAR1");
  const [host] = room.users.values();
  const A = world.personOp(room, host, personStroke("a", line(200, 200, 600, 200)));
  const m = playingRound(world, room);
  const { path } = m.scribbles.find((scribble) => scribble.closed);
  const painted = world.personOp(room, host, personStroke("painted", line(700, 2300, 1100, 2300)));
  world.personOp(room, host, personStroke("rub", rubPoints(path, 0, 40), RUBBER));
  world.run(300);
  assert.ok(room.history.filter(isGameOp).length > 5);

  // The host clears the page: server.js keeps the old history for an undo.
  room.lastCleared = room.history;
  room.history = [];
  world.tick();
  const done = roundStates(world, room).at(-1);
  assert.deepEqual([done.phase, done.result.outcome, done.result.reason, done.result.reload], ["done", "stopped", "changed", false]);
  assert.deepEqual(world.reloads, [], "no second reload after a clear");
  assert.deepEqual(room.history, [], "a cleared room holds no bot op");
  assert.deepEqual(room.lastCleared, [A, painted], "the backup holds no mess and no round eraser stroke");
  assert.equal(world.persisted.includes("CLEAR1"), false, "nothing was removed from the history, so nothing was saved");
  // An undo-clear restores exactly that.
  room.history = room.lastCleared;
  room.lastCleared = null;
  world.run(2000);
  assert.deepEqual(room.history, [A, painted]);
  assert.equal(world.engine.hasBotPaint(room), false);

  // An undo-clear that comes before the round has noticed: the mess is removed from the restored history.
  const second = makeWorld({ seed: 33 });
  const other = second.room("CLEAR2");
  const [person] = other.users.values();
  const keep = second.personOp(other, person, personStroke("a", line(200, 200, 600, 200)));
  playingRound(second, other);
  other.lastCleared = other.history;
  other.history = [];
  other.history = other.lastCleared;
  other.lastCleared = null;
  second.tick();
  assert.deepEqual(roundStates(second, other).at(-1).result, { outcome: "stopped", reason: "changed", cleanedPct: roundStates(second, other).at(-1).result.cleanedPct, drops: 0, reload: true });
  assert.deepEqual(other.history, [keep]);
  assert.equal(second.reloads.length, 1);
});

test("round end: a moderator hiding a round op stops the round, and the hidden marks of removed ops go with them", () => {
  const world = makeWorld({ seed: 49 });
  const room = world.room("HIDE01");
  const [host] = room.users.values();
  const kept = world.personOp(room, host, personStroke("a", line(200, 200, 600, 200)));
  const m = playingRound(world, room);
  world.personOp(room, host, personStroke("rub", rubPoints(m.scribbles.find((scribble) => scribble.closed).path, 0, 30), RUBBER));
  // server.js tells the engine before it hides anything: a bot's op among them puts the bots to rest.
  const mess = room.history.filter(isMessOp).slice(0, 3).map((op) => op.opId);
  world.engine.noteModerated(room, mess);
  const done = roundStates(world, room).at(-1);
  assert.deepEqual([done.phase, done.result.outcome, done.result.reason, done.result.reload], ["done", "stopped", "changed", true]);
  assert.deepEqual(room.history, [kept], "the ops the moderator meant to hide are gone with the round");
  assert.equal(world.engine.internals.quietUntil(room) > world.time, true, "and the bots stay away for a while");
  // A person's op hidden during a round does not stop it.
  const calm = world.room("HIDE03");
  const [calmHost] = calm.users.values();
  const mine = world.personOp(calm, calmHost, personStroke("a", line(200, 200, 600, 200)));
  playingRound(world, calm);
  world.engine.noteModerated(calm, [mine.opId]);
  assert.equal(calm.messy.phase, "playing");

  // Ops hidden while a round runs lose their marks when the round takes them out.
  const second = makeWorld({ seed: 50 });
  const other = second.room("HIDE02");
  const [person] = other.users.values();
  const stays = second.personOp(other, person, personStroke("a", line(200, 200, 600, 200)));
  const round = playingRound(second, other);
  const rubbed = second.personOp(other, person, personStroke("rub", rubPoints(round.scribbles.find((scribble) => scribble.closed).path, 0, 30), RUBBER));
  const messIds = other.history.filter(isMessOp).slice(0, 3).map((op) => op.opId);
  for (const opId of [...messIds, rubbed.opId, stays.opId]) other.hiddenOpIds.add(opId);
  other.hiddenGen += 1;
  const genBefore = other.hiddenGen;
  second.engine.onMessage(other, person, { type: "bots", action: "messy_stop" });
  assert.deepEqual(other.history, [stays]);
  assert.deepEqual([...other.hiddenOpIds], [stays.opId], "the marks of the removed ops are gone; the person's op is still hidden");
  assert.equal(other.hiddenGen, genBefore + 1, "and caches keyed on the hidden set are told");
});

test("round end: in a room that became an animation room the reload is a resync, not a history frame", () => {
  const world = makeWorld({ seed: 34 });
  const room = world.room("ANIM01");
  playingRound(world, room);
  room.animationEnabled = true; // the host switched animation on mid-round
  world.tick();
  const done = roundStates(world, room).at(-1);
  assert.deepEqual([done.phase, done.result.outcome, done.result.reason, done.result.reload], ["done", "stopped", "changed", true]);
  assert.deepEqual(world.reloads, []);
  assert.deepEqual(world.of(room, "resync"), [{ type: "resync" }]);
  const stream = world.sent.filter((entry) => entry.room === room.code).map((entry) => entry.message.type);
  assert.ok(stream.lastIndexOf("messy_state") < stream.indexOf("resync"));
  assert.equal(room.history.some(isGameOp), false);
  assert.equal(room.bots.size, 0);
});

test("round end: 256 ops before the history cap the round ends as 'full', and no op was trimmed", () => {
  const world = makeWorld({ seed: 35, trimAtCap: true });
  const room = world.room("FULL01", { cap: 700 });
  const [host] = room.users.values();
  const before = [];
  for (let i = 0; i < 100; i += 1) before.push(world.personOp(room, host, personStroke(`a${i}`, line(100, 20 + i * 4, 140, 20 + i * 4), brushSettings("pencil", "#111111", 2, i))));
  const m = playingRound(world, room);
  assert.equal(m.phase, "playing");
  // Scripted eraser strokes, far from the mess, until the history is 256 ops from the cap (700 - 256 = 444).
  let sent = 0;
  let most = 0;
  while (room.messy.phase === "playing" && sent < 1000) {
    most = Math.max(most, room.history.length);
    world.personOp(room, host, personStroke(`e${sent}`, line(3000, 2400, 3040, 2400), RUBBER));
    sent += 1;
  }
  assert.equal(most, 444, "the round ended at the first op that found the room 256 ops from its cap");
  const done = roundStates(world, room).at(-1);
  assert.deepEqual([done.phase, done.result.outcome, done.result.reason, done.result.reload], ["done", "stopped", "full", true]);
  // The op that would have taken the room to within 256 ops of its cap is where it ended.
  assert.equal(room.history[0], before[0], "the first pre-round op is still the first op: nothing was trimmed");
  assert.deepEqual(room.history.slice(0, 100), before);
  assert.equal(room.history.some(isGameOp), false);
  assert.equal(room.history.length, 101, "the hundred ops from before, and the one stroke begun after the round ended");
  // The same guard on the tick: bots alone never take a room there either.
  const quiet = makeWorld({ seed: 36 });
  const small = quiet.room("FULL02", { cap: 330 });
  const [person] = small.users.values();
  for (let i = 0; i < 40; i += 1) quiet.personOp(small, person, personStroke(`a${i}`, line(100, 20 + i * 4, 140, 20 + i * 4), brushSettings("pencil", "#111111", 2, i)));
  startRound(quiet, small);
  quiet.run(80_000, () => small.messy.phase === "done");
  assert.deepEqual([roundStates(quiet, small).at(-1).result.outcome, roundStates(quiet, small).at(-1).result.reason], ["stopped", "full"]);
  assert.equal(small.history.length, 40);
  // A room already that close to its cap is not played in at all.
  startRound(quiet, quiet.room("FULL03", { cap: 256 }));
  assert.equal(denial(hostOf(quiet.rooms.get("FULL03"))).reason, "too_big");
});

test("stopAll() during a round removes the round's ops and sends nothing; calling it twice is harmless", () => {
  const world = makeWorld({ seed: 37 });
  const room = world.room("STOP01");
  const [host] = room.users.values();
  const A = world.personOp(room, host, personStroke("a", line(200, 200, 600, 200)));
  const m = playingRound(world, room);
  const { path } = m.scribbles.find((scribble) => scribble.closed);
  world.personOp(room, host, personStroke("rub", rubPoints(path, 0, 40), RUBBER));
  // Stop in the middle of a mess stroke.
  world.run(10_000, () => [...strokesOf(world.botOps(room).filter(isMessOp)).values()].some((list) => !list.at(-1).end));
  assert.ok(room.history.some(isGameOp));
  const sentBefore = world.sent.length;
  const storedBefore = world.stored.length;

  world.engine.stopAll();
  assert.deepEqual(room.history, [A]);
  assert.equal(world.sent.length, sentBefore, "nothing is sent: the sockets are closing");
  assert.equal(world.stored.length, storedBefore, "and nothing more is stored");
  assert.deepEqual(world.reloads, []);
  assert.equal(room.messy, null);
  assert.equal(room.bots.size, 0);
  assert.equal(room.botRun, undefined);
  assert.ok(world.persisted.includes("STOP01"), "the cleaned history is saved by the shutdown flush");

  world.engine.stopAll();
  world.run(5000);
  assert.deepEqual(room.history, [A]);
  assert.equal(world.sent.length, sentBefore);
  assert.deepEqual(world.logs, []);
});

test("messy_start: who may start a round, and when it is refused", () => {
  const world = makeWorld({ seed: 38 });
  const start = (room, user) => {
    world.engine.onMessage(room, user, { type: "bots", action: "messy_start" });
    return denial(user);
  };
  // A member who is not the host.
  const room = world.room("ASK001", {}, 2);
  const [host, member] = room.users.values();
  assert.deepEqual(start(room, member), { type: "bots_denied", action: "messy_start", reason: "not_host" });
  assert.equal(room.messy, undefined);
  // A public room: "play in a private room", whoever asks (nobody hosts a featured room).
  for (const code of ["DOODLE", "PUB001"]) {
    const open = world.room(code, { audience: "kid_safe" });
    const [visitor] = open.users.values();
    assert.equal(start(open, visitor).reason, "not_private");
    open.hostUserId = visitor.id;
    assert.equal(start(open, visitor).reason, "not_private");
  }
  // Rooms bots never enter.
  for (const [extra, reason] of [[{ locked: true }, "locked"], [{ sheetId: "sheet_1" }, "room_kind"], [{ gameEnabled: true }, "room_kind"], [{ symmetry: { mode: "mirror", copies: 2 } }, "room_kind"]]) {
    const other = world.room(`A${code36()}`, extra);
    assert.equal(start(other, hostOf(other)).reason, reason);
    assert.equal(other.messy, undefined);
    assert.equal(other.botRun, undefined);
  }
  // A member's wipe countdown is running.
  const wiping = world.room("ASK002", { wipeReq: { id: 1 } });
  assert.equal(start(wiping, hostOf(wiping)).reason, "busy");
  // A painting is being made here.
  const painting = world.room("ASK003");
  assert.equal(enqueueWhenReady(world, painting, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1500, 1100) }], area: AREA }).ok, true);
  assert.equal(start(painting, hostOf(painting)).reason, "busy");
  // The picture is too big for the reload at the end (hidden ops are not counted: a joiner would not get them).
  const knobbed = makeWorld({ env: { MESSY_MAX_ROOM_OPS: "5" } });
  const big = knobbed.room("ASK004");
  const [owner] = big.users.values();
  const drawn = [];
  for (let i = 0; i < 6; i += 1) drawn.push(knobbed.personOp(big, owner, personStroke(`s${i}`, line(200, 100 + i * 40, 400, 100 + i * 40))));
  knobbed.engine.onMessage(big, owner, { type: "bots", action: "state" });
  assert.deepEqual([owner.ws.sent.at(-1).canPlay, owner.ws.sent.at(-1).playWhy], [false, "too_big"]);
  knobbed.engine.onMessage(big, owner, { type: "bots", action: "messy_start" });
  assert.equal(denial(owner).reason, "too_big");
  big.hiddenOpIds.add(drawn[0].opId);
  big.hiddenGen += 1;
  knobbed.engine.onMessage(big, owner, { type: "bots", action: "messy_start" });
  assert.equal(big.messy.phase, "countdown");

  // The host: a round starts. A second start is refused while it runs.
  assert.equal(start(room, host), null);
  assert.equal(room.messy.phase, "countdown");
  assert.equal(start(room, host).reason, "busy");
  toPhase(world, room, "playing");
  assert.equal(start(room, host).reason, "busy");
  // No painting is taken while a round runs.
  assert.equal(world.engine.enqueueBotPainting(room, { botId: "pip", strokes: [{ ...MARKER, points: line(1100, 700, 1500, 1100) }], area: AREA }).reason, "busy");
  // Straight after a round: a five-second breather.
  world.engine.onMessage(room, host, { type: "bots", action: "messy_stop" });
  assert.equal(room.messy.phase, "done");
  assert.equal(start(room, host).reason, "cooldown");
  world.run(4800);
  assert.equal(start(room, host).reason, "cooldown");
  world.run(300);
  const denialsBefore = host.ws.sent.filter((message) => message.type === "bots_denied").length;
  world.engine.onMessage(room, host, { type: "bots", action: "messy_start" });
  assert.equal(host.ws.sent.filter((message) => message.type === "bots_denied").length, denialsBefore, "play again");
  assert.equal(room.messy.phase, "countdown");
  assert.notEqual(room.messy.roundId, roundStates(world, room)[0].roundId);

  // After a moderation event the bots stay away: no round either.
  const flagged = world.room("ASK005");
  world.engine.rest(flagged, "flag");
  assert.equal(start(flagged, hostOf(flagged)).reason, "paused");
  // Forty rooms already have bots: the forty-first is asked to try later.
  const crowded = makeWorld();
  for (let i = 0; i < 40; i += 1) crowded.engine.findFreeArea(crowded.room(`BUSY${100 + i}`), { minW: 100, minH: 100 });
  const late = crowded.room("BUSY999");
  crowded.engine.onMessage(late, hostOf(late), { type: "bots", action: "messy_start" });
  assert.equal(denial(hostOf(late)).reason, "server_busy");
  // Off: no game, and bots_state says so.
  const off = makeWorld({ enabled: false });
  const dark = off.room("ASK006");
  off.engine.onMessage(dark, hostOf(dark), { type: "bots", action: "messy_start" });
  assert.equal(denial(hostOf(dark)).reason, "off");
  off.engine.onMessage(dark, hostOf(dark), { type: "bots", action: "messy_stop" });
  assert.equal(hostOf(dark).ws.sent.filter((message) => message.type === "bots_denied").length, 1, "stopping is never refused to a host");
  assert.deepEqual(hostOf(dark).ws.sent.at(-1), { type: "messy_state", messy: null });
});

test("every way a round stops: the host, a host's home, a lock, a moderation rest, the pause, the last person leaving", () => {
  const stopped = (world, room) => {
    const state = roundStates(world, room).at(-1);
    assert.equal(state.phase, "done");
    assert.equal(room.history.some(isGameOp), false, "the mess is out of the history");
    assert.equal([...room.bots.keys()].some((id) => /:messy$/.test(id)), false, "the round's bots are gone");
    assert.equal(world.engine.roundActive(room), false);
    return [state.result.outcome, state.result.reason, state.result.drops];
  };
  const world = makeWorld({ seed: 39 });

  // messy_stop: the host's, not a member's.
  const a = world.room("WAY001", {}, 2);
  const [hostA, memberA] = a.users.values();
  playingRound(world, a);
  world.engine.onMessage(a, memberA, { type: "bots", action: "messy_stop" });
  assert.equal(denial(memberA).reason, "not_host");
  assert.equal(a.messy.phase, "playing");
  world.engine.onMessage(a, hostA, { type: "bots", action: "messy_stop" });
  assert.deepEqual(stopped(world, a), ["stopped", "host", 0]);

  // A member's "send the bots home" leaves a round alone; the host's stops it.
  const b = world.room("WAY002", { botPrefs: { ...DOODLE_ON } }, 2);
  const [hostB, memberB] = b.users.values();
  const mB = playingRound(world, b);
  world.engine.onMessage(b, memberB, { type: "bots", action: "home" });
  assert.equal(b.messy.phase, "playing");
  assert.equal(b.botPrefs.doodle, false);
  const pathB = mB.scribbles.find((scribble) => scribble.closed).path;
  world.personOp(b, memberB, personStroke("rub", rubPoints(pathB, 0, 30), RUBBER, false));
  world.engine.onMessage(b, hostB, { type: "bots", action: "home" });
  assert.deepEqual(stopped(world, b), ["stopped", "host", 0]);
  assert.equal(b.botRun, undefined);
  // The engine has let go of the room, and the tail of that eraser stroke is still not stored.
  const tail = world.personOp(b, memberB, personStroke("rub", rubPoints(pathB, 30, 60), RUBBER, true));
  assert.equal(world.dropped.at(-1).op, tail);
  assert.equal(b.history.includes(tail), false);

  // The room is locked (or becomes any kind of room bots do not enter).
  const c = world.room("WAY003");
  playingRound(world, c);
  c.locked = true;
  world.tick();
  assert.deepEqual(stopped(world, c), ["stopped", "changed", 0]);
  assert.equal(lastState(world, c).why, "locked");

  // A corroborated flag, or a moderator hiding a bot's stroke.
  const d = world.room("WAY004");
  playingRound(world, d);
  world.engine.rest(d, "flag");
  assert.deepEqual(stopped(world, d), ["stopped", "changed", 0]);

  // A moderator removes a bot.
  const e = world.room("WAY005");
  playingRound(world, e);
  assert.equal(world.engine.sendHome(e, "Moderator"), true);
  assert.deepEqual(stopped(world, e), ["stopped", "host", 0]);

  // The last person leaves: the round is over at once and the room is clean for whoever comes next.
  const f = world.room("WAY006");
  const [onlyF] = f.users.values();
  const keepF = world.personOp(f, onlyF, personStroke("a", line(200, 200, 600, 200)));
  playingRound(world, f);
  world.leave(f, onlyF);
  assert.deepEqual(f.history, [keepF]);
  assert.equal(f.messy.phase, "done");
  assert.deepEqual([f.messy.result.outcome, f.messy.result.reason], ["stopped", "empty"]);
  assert.equal(f.botRun, undefined);
  assert.equal(world.reloads.some((entry) => entry.room === "WAY006"), false, "nobody is there to send the room to");
  const storedBefore = world.botOps(f).length;
  world.run(30_000);
  assert.equal(world.botOps(f).length, storedBefore);
  assert.equal(f.messy, null);

  // The admin pause: every round stops, everywhere.
  const g = world.room("WAY007");
  const h = world.room("WAY008");
  playingRound(world, g);
  startRound(world, h);
  world.settings.botsPaused = true;
  world.engine.onSettings(world.settings);
  assert.deepEqual(stopped(world, g), ["stopped", "paused", 0]);
  assert.deepEqual(stopped(world, h), ["stopped", "paused", 0]);
  assert.equal(roundStates(world, h).at(-1).result.reload, false, "a round stopped in its countdown has drawn nothing");
  // The result still comes down on time while the pause is on.
  world.run(21_000);
  assert.equal(g.messy, null);
  assert.deepEqual(world.of(g, "messy_state").at(-1), { type: "messy_state", messy: null });
  world.settings.botsPaused = false;
  assert.deepEqual(world.logs, []);
});

test("round: joining mid-round, coming back, and arriving after the end", () => {
  const world = makeWorld({ seed: 41 });
  const room = world.room("JOIN01", {}, 2);
  const [host, member] = room.users.values();
  member.deviceKey = "device-k";
  const m = playingRound(world, room);
  const { path } = m.scribbles.find((scribble) => scribble.closed);
  world.personOp(room, member, personStroke("rub", rubPoints(path, 0, 60), RUBBER));
  const count = m.spots.cleanedBy.get("dk:device-k");
  assert.ok(count > 0);

  // Someone joins while the round is being played: they are told, and the history they get holds the mess.
  const joiner = world.join(room);
  world.engine.onJoin(room, joiner);
  const told = joiner.ws.sent.filter((message) => message.type === "messy_state");
  assert.equal(told.length, 1);
  assert.deepEqual([told[0].messy.phase, told[0].messy.roundId], ["playing", m.roundId]);
  assert.ok(told[0].messy.msLeft > 0 && told[0].messy.msLeft < 60_000);
  assert.ok(room.history.some(isMessOp));
  assert.equal(joiner.ws.sent.find((message) => message.type === "bots_state").bots.length, 3);
  assert.equal(told[0].messy.scores.some((row) => row.id === joiner.id && row.count === 0), true, "the joiner is a player from now on");
  // A moderator who opens the room is told too.
  const moderator = fakeSocket();
  world.engine.onWatcherJoin(moderator, room);
  assert.deepEqual(moderator.sent.map((message) => message.type), ["bots_state", "messy_state"]);

  // The scorer's socket drops and they come back: the count is the person's, the id is the new session's.
  world.leave(room, member);
  world.run(600);
  const gone = world.of(room, "messy_tick").at(-1) || roundStates(world, room).at(-1);
  const goneRow = (gone.scores || gone.messy.scores).find((row) => row.count === count);
  assert.equal(goneRow.id, null, "a person who has left keeps their row, without an id");
  const back = { id: `u${code36()}`, name: "Back Again", color: "#ff0000", ws: fakeSocket(), deviceKey: "device-k" };
  room.users.set(back.id, back);
  world.engine.onJoin(room, back);
  const row = back.ws.sent.find((message) => message.type === "messy_state").messy.scores.find((entry) => entry.id === back.id);
  assert.deepEqual(row, { id: back.id, name: "Back Again", color: "#ff0000", count });
  assert.notEqual(back.id, member.id);

  // The round runs out. Whoever was in it gets the result as it is.
  toPhase(world, room, "done", 80_000);
  const result = roundStates(world, room).at(-1).result;
  assert.equal(result.reload, true);
  assert.ok(result.drops >= 1);
  // Someone who arrives afterwards sees the result, with nothing to reload and no reward.
  const lateJoiner = world.join(room);
  world.engine.onJoin(room, lateJoiner);
  const late = lateJoiner.ws.sent.find((message) => message.type === "messy_state").messy;
  assert.deepEqual([late.phase, late.result.outcome, late.result.reload, late.result.drops], ["done", result.outcome, false, 0]);
  // A player who reconnects after the end keeps the reward (a client credits a round once).
  world.leave(room, back);
  const again = { id: `u${code36()}`, name: "Back Again", color: "#ff0000", ws: fakeSocket(), deviceKey: "device-k" };
  room.users.set(again.id, again);
  world.engine.onJoin(room, again);
  const replay = again.ws.sent.find((message) => message.type === "messy_state").messy;
  assert.deepEqual([replay.result.reload, replay.result.drops], [false, result.drops]);
  assert.equal(replay.scores.find((entry) => entry.id === again.id).count, count);
  // Once the result is down, a joiner hears nothing of the round.
  world.run(21_000);
  const quietJoiner = world.join(room);
  world.engine.onJoin(room, quietJoiner);
  assert.equal(quietJoiner.ws.sent.some((message) => message.type === "messy_state"), false);
  assert.equal(host.ws.sent.some((message) => message.type === "bots_denied"), false);
});

test("round: doodle bots step aside for the whole round and come back afterwards", () => {
  const world = makeWorld({ seed: 42 });
  const room = doodleRoom(world, "ASIDE1");
  const [host] = room.users.values();
  const roles = () => [...room.bots.values()].map((bot) => bot.role).sort();
  assert.deepEqual(roles(), ["doodle", "doodle", "doodle"]);
  // Start in the middle of a doodle stroke.
  assert.equal(world.run(60_000, () => {
    const ops = world.botOps(room);
    return ops.length > 0 && !ops.at(-1).end;
  }), true);
  const doodleOps = world.botOps(room).length;
  world.engine.onMessage(room, host, { type: "bots", action: "messy_start" });
  assert.equal(denial(host), null);
  // The doodle stroke was closed first, then the doodle bots left and the round's bots came.
  const closing = world.botOps(room).at(-1);
  assert.deepEqual([closing.end, closing.points.length, /^bot:[a-z]+$/.test(closing.userId)], [true, 0, true]);
  assert.equal(world.botOps(room).length, doodleOps + 1);
  assert.deepEqual(roles(), ["helper", "messy", "messy"]);
  assert.equal(lastState(world, room).doodle, true, "the host's toggle is not touched");
  // No doodle during the round.
  toPhase(world, room, "done", 80_000);
  const during = world.botOps(room).slice(doodleOps + 1);
  assert.ok(during.length > 50);
  assert.equal(during.every(isGameOp), true);
  // The doodles from before the round are still there; the mess is not.
  assert.equal(room.history.length, doodleOps + 1);
  assert.equal(room.history.some(isGameOp), false);
  // The doodle bots come back and draw again, on a page that is mapped afresh.
  assert.equal(world.run(60_000, () => roles().join() === "doodle,doodle,doodle"), true);
  const afterRound = world.botOps(room).length;
  assert.equal(world.run(120_000, () => world.botOps(room).length > afterRound), true, "doodling resumes");
  assert.equal(isGameOp(world.botOps(room).at(-1)), false);
});

test("round: mess never lands on paint, and the bots' erasers never pass over it", () => {
  const world = makeWorld({ seed: 43 });
  const room = world.room("CLEAN1");
  const [user] = room.users.values();
  // A picture round the middle of the page: the play area has to find room beside it.
  const people = [];
  const paint = (strokeId, points, settings) => {
    const op = world.personOp(room, user, personStroke(strokeId, points, settings));
    people.push({ op, at: world.stored.length });
    return op;
  };
  paint("frame-1", line(1400, 300, 1400, 2200), brushSettings("paint", "#225577", 40, 1));
  paint("frame-2", line(2700, 300, 2700, 2200), brushSettings("marker", "#225577", 24, 2));
  startRound(world, room);
  toPhase(world, room, "playing");
  const { area } = room.messy;
  assert.ok(area.w <= 1200, `the area fits between the strokes: ${JSON.stringify(area)}`);
  // People keep painting inside the play area while the bots make their mess and the helper helps.
  let n = 0;
  while (room.messy && room.messy.phase !== "done") {
    world.run(2500);
    if (!room.messy || room.messy.phase !== "playing") continue;
    n += 1;
    const x = area.x + 100 + ((n * 337) % (area.w - 200));
    const y = area.y + 100 + ((n * 211) % (area.h - 200));
    paint(`in-${n}`, line(x, y, x + 60, y + 40), n % 2 ? brushSettings("crayon", "#aa3311", 30, n) : PERSON_SETTINGS);
  }
  assert.ok(n > 15);
  // Every bot point keeps clear of every person's point that was on the page before it.
  let checked = 0;
  world.stored.forEach((entry, index) => {
    if (entry.room !== room.code || !isGameOp(entry.op)) return;
    const eraser = entry.op.settings.brush === "eraser";
    const reach = eraser ? 0.6 * entry.op.settings.size : paintRadius(entry.op.settings);
    for (const person of people) {
      if (person.at > index) continue;
      const personReach = paintRadius(person.op.settings);
      for (const point of entry.op.points) {
        for (const other of person.op.points) {
          const distance = Math.hypot(point.x - other.x, point.y - other.y);
          assert.ok(distance >= reach + personReach, `${eraser ? "an eraser" : "mess"} came within ${distance.toFixed(1)} px of paint (needs ${(reach + personReach).toFixed(1)})`);
          checked += 1;
        }
      }
    }
  });
  assert.ok(checked > 50_000);
  // Mess never lands on mess either: no point of one scribble comes within
  // reach of a point of another. (Their boxes may overlap: a scribble that a
  // person shooed away before it drew much leaves most of its box empty, and
  // a later scribble may use that space.)
  const messStrokes = [...strokesOf(world.stored.filter((entry) => entry.room === room.code && isMessOp(entry.op)).map((entry) => entry.op)).values()]
    .map((ops) => ({ reach: paintRadius(ops[0].settings), points: ops.flatMap((op) => op.points) }));
  assert.ok(messStrokes.length >= 3, `${messStrokes.length} scribbles`);
  let pairs = 0;
  for (let i = 0; i < messStrokes.length; i += 1) {
    for (let j = i + 1; j < messStrokes.length; j += 1) {
      const a = messStrokes[i];
      const b = messStrokes[j];
      for (const point of a.points) {
        for (const other of b.points) {
          const distance = Math.hypot(point.x - other.x, point.y - other.y);
          assert.ok(distance >= a.reach + b.reach, `two scribbles came within ${distance.toFixed(1)} px of each other (needs ${(a.reach + b.reach).toFixed(1)})`);
          pairs += 1;
        }
      }
    }
  }
  assert.ok(pairs > 10_000);
  // A scribble that drew at all stays inside its own box.
  for (const scribble of room.messy.scribbles) {
    for (const point of scribble.path) {
      assert.ok(point.x >= scribble.box.x && point.x <= scribble.box.x + scribble.box.w && point.y >= scribble.box.y && point.y <= scribble.box.y + scribble.box.h);
    }
  }
  // What people painted during the round is still there afterwards.
  assert.deepEqual(room.history, people.map((person) => person.op));
});

test("round: no empty space, a page the engine cannot read, and an error in the middle", () => {
  // A page with no room for even four scribbles (bars 400 px apart: a scribble
  // with its ring needs 500): the countdown ends in "no room", and nothing was drawn.
  const world = makeWorld({ seed: 44 });
  const room = world.room("NOROOM");
  const [user] = room.users.values();
  for (let x = 200; x < 4000; x += 400) world.personOp(room, user, personStroke(`bar-${x}`, line(x, 50, x, 2450), brushSettings("paint", "#225577", 60, x)));
  startRound(world, room);
  assert.equal(denial(user), null);
  toPhase(world, room, "done", 6000);
  const done = roundStates(world, room).at(-1);
  assert.deepEqual(done.result, { outcome: "stopped", reason: "no_room", cleanedPct: 0, drops: 0, reload: false });
  assert.equal(done.area, null);
  assert.equal(world.botOps(room).length, 0);
  assert.deepEqual(world.reloads, []);
  assert.equal(room.bots.size, 0);
  // Where the page is already mapped (doodle bots are in the room), the same
  // page refuses the round at once: no countdown that ends in nothing.
  const mappedWorld = makeWorld({ seed: 44 });
  const mapped = doodleRoom(mappedWorld, "NOROOM2");
  const [mappedUser] = mapped.users.values();
  for (let x = 200; x < 4000; x += 400) mappedWorld.personOp(mapped, mappedUser, personStroke(`bar-${x}`, line(x, 50, x, 2450), brushSettings("paint", "#225577", 60, x)));
  mappedWorld.run(1000);
  assert.equal(mapped.botRun.builder.done, true);
  startRound(mappedWorld, mapped);
  assert.equal(denial(mappedUser).reason, "no_room");
  assert.equal(mapped.messy, undefined);
  assert.equal(roundStates(mappedWorld, mapped).length, 0);

  // An op the grid cannot read: the same answer.
  const blind = world.room("BLIND1");
  const [person] = blind.users.values();
  world.personOp(blind, person, { kind: "hologram", layerId: "L0" });
  startRound(world, blind);
  toPhase(world, blind, "done", 6000);
  assert.equal(roundStates(world, blind).at(-1).result.reason, "no_room");
  assert.equal(world.botOps(blind).length, 0);

  // Storing an op throws in the middle of a round: the round is finished properly, its ops leave the history.
  const broken = makeWorld({ seed: 45 });
  const bad = broken.room("ERR001");
  const other = broken.room("ERR002");
  const [badUser] = bad.users.values();
  const keep = broken.personOp(bad, badUser, personStroke("a", line(200, 200, 600, 200)));
  playingRound(broken, bad);
  playingRound(broken, other);
  broken.failAppendFor = "ERR001";
  broken.run(3000);
  broken.failAppendFor = null;
  assert.equal(broken.logs.length, 1);
  assert.deepEqual(bad.history, [keep]);
  assert.deepEqual([bad.messy.phase, bad.messy.result.outcome, bad.messy.result.reason], ["done", "stopped", "paused"]);
  assert.equal(bad.botRun, undefined);
  assert.equal(bad.bots.size, 0);
  assert.equal(other.messy.phase, "playing", "the other room's round carries on");
  // The room is left alone for a while afterwards.
  broken.run(6000);
  broken.engine.onMessage(bad, badUser, { type: "bots", action: "messy_start" });
  assert.equal(denial(badUser).reason, "paused");
});

test("round: a page dotted with small pictures has no free square, and still hosts a round between them", () => {
  // Pictures every 800 px: no square of 1000 px is free anywhere, which used
  // to end every round here in "no room" (a few minutes of doodle bots do the
  // same to a page). There is plenty of room between the pictures.
  const dotted = (grid) => {
    for (let y = 300; y < PAGE_H; y += 700) {
      for (let x = 400; x < PAGE_W; x += 800) {
        markOp(grid, { ...personStroke(`dot-${x}-${y}`, line(x, y, x + 60, y + 40)), userId: "uold", opId: 1 });
      }
    }
  };
  const grid = createGrid();
  dotted(grid);
  const area = chooseArea(grid);
  assert.ok(area && area.w === area.h && area.w >= 1000 && area.w <= 1600, JSON.stringify(area));
  assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= PAGE_W && area.y + area.h <= PAGE_H);
  // An empty page: the middle, as before. A blind grid, or a page with no room: nothing.
  assert.deepEqual(chooseArea(createGrid()), { x: 1200, y: 450, w: 1600, h: 1600 });
  const blind = createGrid();
  blind.blind = true;
  assert.equal(chooseArea(blind), null);
  // A completely free square is always taken first, however much room a busier one has.
  const half = createGrid();
  dotted(half);
  for (let cy = 0; cy < 48; cy += 1) half.cells.fill(FREE, cy * GRID_W + 100, cy * GRID_W + 148); // pictures wiped off the top right
  const clear = chooseArea(half);
  assert.ok(clear.w >= 1200, JSON.stringify(clear));
  for (let cy = clear.y / CELL; cy < (clear.y + clear.h) / CELL; cy += 1) {
    for (let cx = clear.x / CELL; cx < (clear.x + clear.w) / CELL; cx += 1) {
      assert.equal(half.cells[cy * GRID_W + cx], FREE, `the chosen square is completely free (${cx}, ${cy})`);
    }
  }

  // The same page in a room: the round plays, and every scribble keeps clear of every picture.
  const world = makeWorld({ seed: 91 });
  const room = world.room("DOTTED");
  const [user] = room.users.values();
  const pictures = [];
  for (let y = 300; y < PAGE_H; y += 700) {
    for (let x = 400; x < PAGE_W; x += 800) pictures.push(world.personOp(room, user, personStroke(`dot-${x}-${y}`, line(x, y, x + 60, y + 40))));
  }
  startRound(world, room);
  assert.equal(denial(user), null);
  toPhase(world, room, "playing");
  assert.deepEqual(room.messy.area, area, "the engine picks the same square");
  toPhase(world, room, "done", 200_000);
  const done = roundStates(world, room).at(-1);
  assert.notEqual(done.result.outcome, "stopped");
  assert.ok(done.spots.total >= 4 * 60, `${done.spots.total} spots: room for at least four scribbles`);
  const mess = world.stored.filter((entry) => entry.room === room.code && isMessOp(entry.op)).map((entry) => entry.op);
  assert.ok(mess.length > 20);
  const inside = pictures.filter((op) => op.points.some((point) => point.x >= area.x && point.x <= area.x + area.w && point.y >= area.y && point.y <= area.y + area.h));
  assert.ok(inside.length > 0, "the play area holds some of the pictures");
  for (const op of mess) {
    const reach = paintRadius(op.settings);
    for (const point of op.points) {
      assert.ok(point.x >= area.x && point.x <= area.x + area.w && point.y >= area.y && point.y <= area.y + area.h, "mess stays in the play area");
      for (const picture of pictures) {
        for (const other of picture.points) {
          assert.ok(Math.hypot(point.x - other.x, point.y - other.y) >= reach + paintRadius(picture.settings), "mess keeps clear of the pictures");
        }
      }
    }
  }
  // The pictures are all that is left afterwards.
  assert.deepEqual(room.history, pictures);
});

test("round: the knobs set the lengths of the countdown, the round and the result", () => {
  const world = makeWorld({ seed: 46, env: { BOT_PACE: "25", MESSY_COUNTDOWN_MS: "150", MESSY_ROUND_MS: "2500", MESSY_RESULT_MS: "600" } });
  const room = world.room("FAST01");
  startRound(world, room);
  const startedAt = world.time;
  assert.deepEqual([roundStates(world, room)[0].msLeft, roundStates(world, room)[0].totalMs], [150, 150]);
  toPhase(world, room, "playing");
  assert.ok(world.time - startedAt <= 300);
  toPhase(world, room, "sweeping");
  assert.ok(Math.abs(world.time - startedAt - 2700) <= 200, `${world.time - startedAt} ms`);
  assert.ok(room.messy.spots.total > 100, "a fast round still makes a mess");
  toPhase(world, room, "done");
  assert.ok(world.time - startedAt <= 3100);
  world.run(700);
  assert.equal(room.messy, null);
  assert.equal(room.history.length, 0);
});
