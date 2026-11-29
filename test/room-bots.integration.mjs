// Room paint bots against a real server.
//
//   node --test test/room-bots.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR, no accounts unless a test starts the mock account service, and
// every paid or outside service switched off (test/harness/botsServer.mjs).
// Never point this at a live site.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { WebSocketServer } from "ws";

import { CELL, createGrid, freeWindows, markOp, paintRadius } from "../server/botCanvas.js";
import { CHAT_OLD_BUNDLE_JOIN_LINE } from "../src/data/chatCheck.js";
import { brushSettings } from "../server/botDoodles.js";
import {
  adminFetch, freshCode, joinRoom, readRoomHistory, readRoomMeta, rename, roster, scratchDataDir, sleep,
  startServer, storedOp, writeRoomFiles,
} from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";

test("10. Names: a person cannot take a paint bot's name", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = new SimClient(server.wsBase, { room: freshCode(), name: "host" });
    clients.push(host);
    const connected = await host.connect();
    const original = connected.userName;
    assert.ok(original, "the server names every guest");
    await host.waitFor((message) => message.type === "userList");

    const peer = new SimClient(server.wsBase, { room: host.room, name: "peer" });
    clients.push(peer);
    await peer.connect();

    for (const reserved of ["Pip the bot", "Paint Bot"]) {
      const result = await rename(host, reserved);
      assert.equal(result.rejected, true, `${reserved} must be refused`);
      assert.equal(result.reason, "that name is saved for the paint bots");
      assert.equal(result.name, original, "the roster keeps the old name");
      assert.equal(host.last("rename_rejected").name, original);
    }
    // The other member never saw a bot name on a person either.
    await peer.waitFor(() => peer.all("userList").length >= 3, { label: "peer rosters" });
    for (const message of peer.all("userList")) {
      for (const entry of message.users) {
        assert.doesNotMatch(entry.name, /bot/i);
      }
    }
    assert.equal(peer.all("system").some((message) => /bot/i.test(message.text || "")), false);

    for (const allowed of ["Abbot", "Fern"]) {
      const result = await rename(host, allowed);
      assert.equal(result.rejected, false, `${allowed} must be accepted`);
      assert.equal(result.name, allowed);
    }
    await peer.waitFor(() => roster(peer).some((entry) => entry.name === "Fern"), { label: "peer sees Fern" });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Names: an account whose display name reads like a bot's joins under a guest name", async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url });
  const clients = [];
  try {
    // The mock account service names a user "Grown-up <id>".
    const plain = new SimClient(server.wsBase, { room: "DOODLE", token: "tok_alice", name: "alice" });
    clients.push(plain);
    const plainConnected = await plain.connect();
    assert.equal(plainConnected.userName, "Grown-up alice", "an ordinary account keeps its display name");
    assert.equal(plainConnected.profileId, "alice");

    const botish = new SimClient(server.wsBase, { room: "DOODLE", token: "tok_Bot", name: "botish" });
    clients.push(botish);
    const botConnected = await botish.connect();
    assert.equal(botConnected.profileId, "Bot", "the account is still signed in");
    assert.notEqual(botConnected.userName, "Grown-up Bot");
    assert.doesNotMatch(botConnected.userName, /bot/i);
    assert.match(botConnected.userName, /^[A-Z][a-z]+ [A-Z][a-z]+\d?$/, "a generated guest name");

    // The joiner is sent the whole roster; the person already there is told who joined.
    await botish.waitFor(() => roster(botish).length === 2, { label: "both people in the roster" });
    for (const entry of roster(botish)) {
      assert.doesNotMatch(entry.name, /bot/i);
    }
    const joined = await plain.waitFor((message) => message.type === "userJoined", { label: "userJoined" });
    assert.doesNotMatch(JSON.stringify(joined), /Grown-up Bot/);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
    await accounts.close();
  }
});

test("A round the server never finished is repaired when the room loads, and botPrefs survive a save", async () => {
  const dataDir = scratchDataDir();
  const code = "CRASH1";
  const eraser = { brush: "eraser", color: "#000000", size: 120, opacity: 1, variation: 0, seed: 7 };
  // What a hard crash in the middle of a round leaves behind: the base file,
  // and the round in the op log on top of it.
  const A = storedOp(1, "uold1", "a");
  const E0 = storedOp(2, "uold1", "rub-before", { settings: eraser, end: false });
  const M1 = storedOp(3, "bot:pip:messy", "bot-x-1", { end: false });
  const E0more = storedOp(4, "uold1", "rub-before", { settings: eraser });
  const E1 = storedOp(5, "uold1", "rub-during", { settings: eraser });
  const P = storedOp(6, "uold2", "paint-during");
  const M2 = storedOp(7, "bot:pip:messy", "bot-x-1");
  const H = storedOp(8, "bot:zed:messy", "bot-x-2", { settings: { ...eraser, size: 80 } });
  const E2 = storedOp(9, "uold2", "rub-late", { settings: eraser });
  writeRoomFiles(dataDir, code, {
    meta: {
      audience: "friends",
      listed: false,
      botPrefs: { doodle: true, gameRoom: true, soloKey: null, somethingElse: 1 },
      // A moderator hid a round op just before the crash; its id is about to be handed out again.
      hiddenOpIds: [7],
      opCount: 9,
    },
    base: [A, E0, M1],
    log: [E0more, E1, P, M2, H, E2],
  });

  let server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const first = await joinRoom(server, clients, code, { name: "first" });
    const loaded = first.last("history").ops;
    assert.deepEqual(loaded.map((op) => op.opId), [1, 2, 4, 6], "the page as it was, plus what people painted");
    assert.equal(loaded.some((op) => String(op.userId).startsWith("bot:")), false);

    // New ops reuse the dropped ids. None of them may come back hidden.
    for (let i = 0; i < 3; i += 1) {
      first.sendOp({ kind: "draw", strokeId: `new-${i}`, end: true, points: [{ x: 900 + i * 30, y: 900 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
    }
    const second = await joinRoom(server, clients, code, { name: "second" });
    await second.waitFor(() => {
      const ops = [...second.last("history").ops, ...second.all("op").map((message) => message.op)];
      return ops.filter((op) => String(op.strokeId).startsWith("new-")).length === 3;
    }, { label: "the three new ops reach a late joiner" });
    const seen = [...second.last("history").ops, ...second.all("op").map((message) => message.op)];
    assert.deepEqual(seen.map((op) => op.opId), [1, 2, 4, 6, 7, 8, 9]);
    assert.deepEqual(seen.slice(4).map((op) => op.strokeId), ["new-0", "new-1", "new-2"]);

    await Promise.all(clients.map((client) => client.close()));
    clients.length = 0;
    assert.equal(await server.stop({ keep: true }), 0, "a clean exit");

    // On disk: a clean history, the bot settings kept (unknown keys dropped),
    // and a saved op count that is people's ops.
    const stored = readRoomHistory(dataDir, code);
    assert.deepEqual(stored.map((op) => op.opId), [1, 2, 4, 6, 7, 8, 9]);
    assert.equal(stored.some((op) => String(op.userId).startsWith("bot:")), false);
    const meta = readRoomMeta(dataDir, code);
    assert.deepEqual(meta.botPrefs, { doodle: true, gameRoom: true, soloKey: null });
    assert.equal(meta.opCount, 7);
    assert.deepEqual(meta.hiddenOpIds, []);

    // A second start changes nothing more.
    server = await startServer({}, { dataDir });
    const third = await joinRoom(server, clients, code, { name: "third" });
    assert.deepEqual(third.last("history").ops.map((op) => op.opId), [1, 2, 4, 6, 7, 8, 9]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Public numbers and the saved op count are people's ops, never a paint bot's", async () => {
  const dataDir = scratchDataDir();
  // DOODLE as a server with doodle bots left it: three ops by people, four by bots.
  const history = [
    storedOp(1, "uold1", "p1"),
    storedOp(2, "bot:pip", "bot-a-1"),
    storedOp(3, "bot:pip", "bot-a-2"),
    storedOp(4, "uold2", "p2"),
    storedOp(5, "bot:fern", "bot-a-3"),
    storedOp(6, "uold1", "p3"),
    storedOp(7, "bot:fern", "bot-a-4"),
  ];
  writeRoomFiles(dataDir, "DOODLE", {
    meta: { audience: "kid_safe", listed: true, wipeAt: Date.now() + 86_400_000, opCount: 7 },
    base: history.slice(0, 5),
    log: history.slice(5),
  });
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const listing = async () => {
      const response = await fetch(`${server.base}/api/rooms/public`, { cache: "no-store" });
      assert.equal(response.status, 200);
      return (await response.json()).rooms.find((room) => room.code === "DOODLE");
    };
    assert.equal((await listing()).ops, 3, "the lobby counts people's ops only");

    // The paint is all still there for a joiner: only the published number leaves the bots out.
    const painter = await joinRoom(server, clients, "DOODLE", { name: "painter" });
    assert.equal(painter.last("history").ops.length, 7);
    painter.sendOp({ kind: "draw", strokeId: "p4", end: true, points: [{ x: 700, y: 700 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
    const deadline = Date.now() + 4000;
    let entry = await listing();
    while (entry.ops !== 4 && Date.now() < deadline) {
      await new Promise((wait) => setTimeout(wait, 60));
      entry = await listing();
    }
    assert.equal(entry.ops, 4);
    assert.equal(entry.users, 1);

    await Promise.all(clients.map((client) => client.close()));
    clients.length = 0;
    assert.equal(await server.stop({ keep: true }), 0);
    assert.equal(readRoomMeta(dataDir, "DOODLE").opCount, 4, "the saved count that sizes a room's idle lifetime");
    assert.equal(readRoomHistory(dataDir, "DOODLE").length, 8, "nothing was removed from the picture");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

// ---- The engine behind a real server -------------------------------------------

const isBotOp = (op) => String(op.userId).startsWith("bot:");
const botOpsOf = (client) => client.all("op").map((message) => message.op).filter(isBotOp);

// A person's stroke as the web client sends it (a v3 marker with its dab).
function personOp(strokeId, points, seed = 1) {
  return { kind: "draw", strokeId, end: true, points, settings: brushSettings("marker", "#225577", 12, seed) };
}

// A waitFor test that only looks at messages arriving from now on (waitFor
// itself starts with everything the client ever received).
function fromNow(client, test) {
  const from = client.messages.length;
  return (message) => test(message) && client.messages.indexOf(message) >= from;
}

// The next bots_state a client receives that passes `test`.
function nextBotsState(client, test, label) {
  return client.waitFor(fromNow(client, (message) => message.type === "bots_state" && test(message)), { timeoutMs: 6000, label });
}

// Turn doodle bots on and wait until the room is told they are here.
async function doodleOn(host) {
  const told = nextBotsState(host, (message) => message.doodle === true && message.bots.length > 0, "bots_state with bots");
  host.sendBots("doodle_on");
  return told;
}

function distanceToSegment(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const span = dx * dx + dy * dy;
  const t = span === 0 ? 0 : Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / span));
  return Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t);
}

// Every bot stroke in a list of ops is closed by exactly one end op, its last.
function assertBotStrokesClosed(ops, label) {
  const strokes = new Map();
  for (const op of ops.filter(isBotOp)) {
    if (!strokes.has(op.strokeId)) strokes.set(op.strokeId, []);
    strokes.get(op.strokeId).push(op);
  }
  for (const [strokeId, list] of strokes) {
    assert.equal(list.filter((op) => op.end === true).length, 1, `${label}: ${strokeId} has one end op`);
    assert.equal(list.at(-1).end, true, `${label}: ${strokeId} ends with it`);
  }
  return strokes.size;
}

test("1, 2. Toggle and not people: a guest host turns doodle bots on; they draw, labelled, and are never counted", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    assert.equal(host.connected.isHost, true);
    const state = await doodleOn(host);
    assert.equal(state.allowed, true);
    assert.ok(state.bots.length >= 1 && state.bots.length <= 3);
    assert.equal(state.bots.length, 3, "one person: three bots");
    for (const bot of state.bots) {
      assert.match(bot.name, / the bot$/);
      assert.match(bot.id, /^bot:/);
      assert.equal(bot.role, "doodle");
    }

    // Let them draw for a while: several strokes, each closed.
    await host.waitFor(() => botOpsOf(host).filter((op) => op.end).length >= 6, { timeoutMs: 15_000, label: "six finished bot strokes" });
    const off = nextBotsState(host, (message) => message.doodle === false && message.bots.length === 0, "bots gone");
    host.sendBots("doodle_off");
    await off;
    await sleep(150);
    const ops = botOpsOf(host);
    const names = new Map(state.bots.map((bot) => [bot.id, bot.name]));
    for (const op of ops) {
      assert.ok(names.has(op.userId), `${op.userId} is one of the room's bots`);
      assert.equal(op.kind, "draw");
      assert.equal(Number.isInteger(op.settings.seed), true);
      assert.equal(op.settings.v, 3);
      assert.equal(typeof op.settings.dab, "object");
      assert.equal(typeof op.layerId, "string");
      assert.equal(Number.isInteger(op.opId), true);
      for (const point of op.points) {
        assert.ok(point.x >= 0 && point.x <= 4000 && point.y >= 0 && point.y <= 2500, "inside the page");
      }
    }
    assert.ok(assertBotStrokesClosed(ops, "relayed") >= 6);
    // A labelled cursor came with the strokes of every bot that drew.
    for (const userId of new Set(ops.map((op) => op.userId))) {
      const cursors = host.all("cursor").filter((cursor) => cursor.userId === userId && cursor.drawing === true);
      assert.ok(cursors.length > 0, `a cursor for ${userId}`);
      assert.equal(cursors[0].name, names.get(userId));
    }
    assert.equal(host.all("cursor_leave").filter((message) => names.has(message.userId)).length >= 3, true);

    // 2. Not people. (Asked while the bots were in the room: every roster the host got.)
    for (const message of host.all("userList")) {
      assert.equal(message.users.length, 1);
      assert.equal(message.users.some((user) => String(user.id).startsWith("bot:")), false);
    }
    assert.equal(host.all("userJoined").length, 0, "a bot arriving is not a person joining");
    assert.equal(host.all("system").length, 0, "and nothing is said in chat");
    // With the chat gate on (the shipped default), a client that sends no chat caps is told once, personally, that
    // chat is checked (CHAT_OLD_BUNDLE_JOIN_LINE): that line is about chat, not the bots.
    const said = host.all("chat").filter((message) => !(message.personal && message.system && message.message === CHAT_OLD_BUNDLE_JOIN_LINE));
    assert.equal(said.length, 0, JSON.stringify(said));
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("2. Not people: while bots draw, the head counts and the lobby know one person and no room", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).length >= 3, { timeoutMs: 15_000, label: "bot ops" });
    const health = await (await fetch(`${server.base}/healthz`, { cache: "no-store" })).json();
    assert.equal(health.online.painting, 1);
    assert.equal(roster(host).length, 1);
    const lobby = await (await fetch(`${server.base}/api/rooms/public`, { cache: "no-store" })).json();
    assert.equal(lobby.rooms.some((room) => room.code === host.room), false, "a private room is not in the lobby");
    assert.equal(JSON.stringify(lobby).includes("the bot"), false);
    assert.ok(botOpsOf(host).length >= 3, "bots were drawing while all of that was asked");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("3. Never over paint: every bot point keeps clear of every stroke a person drew", async () => {
  const dataDir = scratchDataDir();
  const code = "NOPAINT";
  // Art from an earlier visit (so the bots may come as near as the grid lets
  // them): marker, paint, a wide oil stroke and a glow line.
  const stroke = (opId, strokeId, from, to, settings) => {
    const points = [];
    for (let i = 0; i <= 20; i += 1) points.push({ x: from.x + ((to.x - from.x) * i) / 20, y: from.y + ((to.y - from.y) * i) / 20, pressure: 0.6 });
    return { kind: "draw", strokeId, points, settings, layerId: "L0", end: true, userId: "uold", opId };
  };
  const old = [
    stroke(1, "a", { x: 1500, y: 900 }, { x: 2300, y: 900 }, brushSettings("marker", "#222222", 20, 1)),
    stroke(2, "b", { x: 1500, y: 900 }, { x: 1500, y: 1500 }, brushSettings("paint", "#228833", 40, 2)),
    stroke(3, "c", { x: 2400, y: 1000 }, { x: 2400, y: 1600 }, { brush: "oil", color: "#aa3322", size: 60, opacity: 1, variation: 0, seed: 3, v: 2 }),
    stroke(4, "d", { x: 1600, y: 1650 }, { x: 2300, y: 1650 }, { brush: "glow", color: "#33ccff", size: 40, opacity: 1, variation: 0.3, seed: 4 }),
  ];
  writeRoomFiles(dataDir, code, { meta: { audience: "friends", listed: false, botPrefs: { doodle: true } }, base: old });
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, code, { name: "host" });
    const stored = host.last("history").ops;
    assert.equal(stored.length, 4);
    // ... and one stroke the host draws now.
    const fresh = personOp("now", [{ x: 2700, y: 700, pressure: 0.6 }, { x: 2900, y: 800, pressure: 0.6 }]);
    host.sendOp(fresh);
    const state = await host.waitFor((message) => message.type === "bots_state" && message.bots.length > 0, { label: "the saved toggle wakes the bots" });
    assert.equal(state.doodle, true);
    await host.waitFor(() => botOpsOf(host).filter((op) => op.end).length >= 12, { timeoutMs: 25_000, label: "twelve finished bot strokes" });
    const people = [...stored, { ...fresh }];
    let closest = Infinity;
    for (const op of botOpsOf(host)) {
      const reach = paintRadius(op.settings);
      for (const point of op.points) {
        for (const person of people) {
          const need = reach + paintRadius(person.settings);
          for (let i = 1; i < person.points.length; i += 1) {
            closest = Math.min(closest, distanceToSegment(point, person.points[i - 1], person.points[i]) - need);
          }
        }
      }
    }
    assert.ok(closest >= 0, `a bot point came ${(-closest).toFixed(1)} px inside a person's brush`);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("4. Yielding, and its order: a bot's stroke is finished before the person's op that reaches it", async () => {
  // A slower pace than the other tests, so a stroke is open long enough to be drawn into.
  const server = await startServer({ BOT_PACE: "4" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    await doodleOn(host);
    const used = new Set();
    let cutOpenStroke = 0;
    for (let attempt = 0; attempt < 8 && (attempt < 2 || cutOpenStroke === 0); attempt += 1) {
      const open = (await host.waitFor(
        (message) => message.type === "op" && isBotOp(message.op) && !message.op.end && message.op.points.length >= 2 && !used.has(message.op.strokeId),
        { timeoutMs: 30_000, label: "a bot stroke in progress" },
      )).op;
      used.add(open.strokeId);
      // Straight through the points just received.
      const cut = personOp(`cut-${attempt}`, [open.points[0], open.points.at(-1)].map((point) => ({ x: point.x, y: point.y, pressure: 0.7 })), attempt + 1);
      host.sendOp(cut);
      await member.waitFor((message) => message.type === "op" && message.op.strokeId === cut.strokeId, { label: "the host's op reaches the member" });
      // The member receives both authors' ops, in the server's order.
      const seen = member.all("op").map((message) => message.op);
      const hostAt = seen.findIndex((op) => op.strokeId === cut.strokeId);
      const endAt = seen.findIndex((op) => op.strokeId === open.strokeId && op.end === true);
      assert.ok(endAt >= 0, "the bot's stroke was closed");
      assert.ok(endAt < hostAt, `the bot's end op (${endAt}) comes before the host's op (${hostAt})`);
      assert.ok(seen[endAt].opId < seen[hostAt].opId, "and has the lower op id");
      if (seen[endAt].points.length === 0) cutOpenStroke += 1;
      // Nothing a bot draws afterwards lies under the host's stroke.
      await sleep(700);
      const later = member.all("op").map((message) => message.op);
      const reach = paintRadius(cut.settings);
      for (const op of later.slice(later.findIndex((entry) => entry.strokeId === cut.strokeId) + 1).filter(isBotOp)) {
        for (const point of op.points) {
          assert.ok(distanceToSegment(point, cut.points[0], cut.points[1]) >= reach + paintRadius(op.settings), "a later bot point inside the host's stroke");
        }
      }
    }
    assert.ok(cutOpenStroke >= 1, "at least one stroke was cut while it was still open (a closing op with no points)");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("5, 6. Who may do what, and send home: a member cannot call the bots but can send them home; so can the host", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    await member.waitFor((message) => message.type === "bots_state", { label: "member's first bots_state" });

    // 5. A member cannot turn the bots on.
    member.sendBots("doodle_on");
    assert.deepEqual(await member.waitFor((message) => message.type === "bots_denied", { label: "refusal" }), { type: "bots_denied", action: "doodle_on", reason: "not_host" });
    await sleep(300);
    assert.equal(member.last("bots_state").doodle, false, "no state change");
    assert.equal(host.all("bots_state").every((message) => message.doodle === false), true);
    assert.equal(botOpsOf(member).length, 0);

    // The host can. Two people: two bots.
    const on = await doodleOn(host);
    assert.equal(on.bots.length, 2);
    await member.waitFor(() => botOpsOf(member).length >= 2, { timeoutMs: 15_000, label: "bot ops reach the member" });

    // ... and the member can send them home.
    const goneForMember = nextBotsState(member, (message) => message.bots.length === 0, "bots gone");
    const goneForHost = nextBotsState(host, (message) => message.bots.length === 0, "the host hears it too");
    member.sendBots("home");
    assert.equal((await goneForMember).doodle, false);
    assert.equal((await goneForHost).doodle, false);
    assert.equal(member.all("bots_denied").length, 1, "sending bots home is not refused");
    const afterMember = botOpsOf(host).length;
    await sleep(600);
    assert.equal(botOpsOf(host).length, afterMember);

    // 6. The host sends them home.
    const again = await doodleOn(host);
    await host.waitFor(fromNow(host, (message) => message.type === "op" && isBotOp(message.op)), { timeoutMs: 15_000, label: "the bots draw again" });
    const leavesBefore = host.all("cursor_leave").length;
    const homeState = nextBotsState(host, (message) => message.bots.length === 0, "home");
    host.sendBots("home");
    const home = await homeState;
    assert.deepEqual([home.bots, home.doodle], [[], false]);
    const leaves = host.all("cursor_leave").slice(leavesBefore).map((message) => message.userId);
    for (const bot of again.bots) assert.ok(leaves.includes(bot.id), `cursor_leave for ${bot.id}`);
    const settled = botOpsOf(host).length;
    await sleep(2000);
    assert.equal(botOpsOf(host).length, settled, "no bot op in the next two seconds");
    assertBotStrokesClosed(botOpsOf(host), "after home");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("7. Empty room: the bots stop the moment the last person leaves", async () => {
  const server = await startServer({ BOT_PACE: "10" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).length >= 4, { timeoutMs: 20_000, label: "bot ops" });
    const room = host.room;
    await host.close();
    await sleep(1000);

    // In and straight out again: the visit is too short for a bot to start anything.
    const second = await joinRoom(server, clients, room, { name: "second" });
    const before = second.last("history").ops.filter(isBotOp);
    await second.close();
    assert.ok(before.length >= 4);
    assertBotStrokesClosed(before, "left behind");
    await sleep(1500);
    const third = await joinRoom(server, clients, room, { name: "third" });
    const after = third.last("history").ops.filter(isBotOp);
    await third.close();
    assert.equal(after.length, before.length, "no bot op was added while the room was empty");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("8. Persistence: the toggle is saved with the room and survives a restart", async () => {
  let server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).length >= 3, { timeoutMs: 15_000, label: "bot ops" });
    const room = host.room;
    const dataDir = server.dataDir;
    assert.equal(await server.stop({ keep: true }), 0, "SIGTERM with bots drawing: a clean exit");
    await Promise.all(clients.map((client) => client.close()));
    clients.length = 0;
    assert.equal(readRoomMeta(dataDir, room).botPrefs.doodle, true);
    const stored = readRoomHistory(dataDir, room);
    assert.ok(stored.filter(isBotOp).length >= 3);
    assertBotStrokesClosed(stored, "on disk");

    server = await startServer({}, { dataDir });
    const back = await joinRoom(server, clients, room, { name: "back" });
    const state = await back.waitFor((message) => message.type === "bots_state", { label: "bots_state after the restart" });
    assert.equal(state.doodle, true);
    assert.equal(state.bots.length, 3, "and the bots are back with the first person");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("9. Room kinds: a lock or symmetry sends the bots home; a coloring-sheet room refuses them", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).length >= 2, { timeoutMs: 15_000, label: "bot ops" });

    const lockedState = nextBotsState(host, (message) => message.allowed === false, "bots_state after the lock");
    host.send({ type: "lock" });
    const locked = await lockedState;
    assert.deepEqual([locked.why, locked.bots], ["locked", []]);
    await sleep(200);
    const whileLocked = botOpsOf(host).length;
    await sleep(800);
    assert.equal(botOpsOf(host).length, whileLocked, "no bot op in a locked room");
    assertBotStrokesClosed(botOpsOf(host), "after the lock");
    // Unlocked again: the toggle is still on, so the bots come back by themselves.
    const backState = nextBotsState(host, (message) => message.allowed === true && message.bots.length > 0, "bots back after the unlock");
    host.send({ type: "unlock" });
    await backState;

    const mirroredState = nextBotsState(host, (message) => message.allowed === false, "bots_state after symmetry");
    host.send({ type: "set_symmetry", mode: "mirror" });
    const mirrored = await mirroredState;
    assert.deepEqual([mirrored.why, mirrored.bots], ["room_kind", []]);
    host.sendBots("doodle_on");
    assert.deepEqual(await host.waitFor((message) => message.type === "bots_denied", { label: "refused in a symmetry room" }), { type: "bots_denied", action: "doodle_on", reason: "room_kind" });
    assertBotStrokesClosed(botOpsOf(host), "after symmetry");

    // A room with a coloring sheet.
    const other = await joinRoom(server, clients, freshCode(), { name: "other" });
    other.send({ type: "set_sheet", sheetId: "animals/cat-01" });
    await other.waitFor((message) => message.type === "sheet", { label: "the sheet is set" });
    other.sendBots("doodle_on");
    assert.deepEqual(await other.waitFor((message) => message.type === "bots_denied", { label: "refused in a sheet room" }), { type: "bots_denied", action: "doodle_on", reason: "room_kind" });
    other.sendBots("state");
    const sheetState = await other.waitFor((message) => message.type === "bots_state" && message.allowed === false, { label: "state in a sheet room" });
    assert.deepEqual([sheetState.why, sheetState.doodle, sheetState.bots], ["room_kind", false, []]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("13. History cap, private: bot ops are trimmed in their turn, never ahead of older art", async () => {
  const server = await startServer({ MAX_HISTORY: "400", OP_RATE_PER_SEC: "5000", OP_RATE_BURST: "5000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const draw = (from, count) => {
      for (let i = from; i < from + count; i += 1) {
        host.sendOp(personOp(`h${i}`, [{ x: 3600 + (i % 20) * 10, y: 2200 + Math.floor(i / 20) * 6, pressure: 0.5 }, { x: 3604 + (i % 20) * 10, y: 2203 + Math.floor(i / 20) * 6, pressure: 0.5 }], i + 1));
      }
    };
    draw(0, 100);
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).filter((op) => op.end).length >= 2, { timeoutMs: 15_000, label: "two finished bot strokes" });
    const off = nextBotsState(host, (message) => message.bots.length === 0, "bots gone");
    host.sendBots("doodle_off");
    await off;
    await sleep(200);
    const botOps = botOpsOf(host).length;
    assert.ok(botOps >= 2 && botOps <= 80, `${botOps} bot ops`);
    draw(100, 320); // 420 people's ops and the bots' in a room that holds 400

    const joiner = await joinRoom(server, clients, host.room, { name: "joiner" });
    await joiner.waitFor(() => [...joiner.last("history").ops, ...joiner.all("op").map((message) => message.op)].some((op) => op.strokeId === "h419"), { timeoutMs: 8000, label: "the last op" });
    const history = [...joiner.last("history").ops, ...joiner.all("op").map((message) => message.op)];
    assert.equal(history.length, 400);
    assert.equal(history.filter(isBotOp).length, botOps, "every bot op is still there: the oldest ops went first");
    assert.equal(history[0].strokeId, `h${20 + botOps}`, "what was trimmed is the oldest art, whoever drew it");
    assert.equal(history.at(-1).strokeId, "h419");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Forged author: an op that claims to be a bot's is stamped with the sender's own id", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    member.sendOp({ ...personOp("forged", [{ x: 500, y: 500, pressure: 0.5 }, { x: 520, y: 520, pressure: 0.5 }]), userId: "bot:pip" });
    const relayed = (await host.waitFor((message) => message.type === "op" && message.op.strokeId === "forged", { label: "the relayed op" })).op;
    assert.equal(relayed.userId, member.connected.userId);
    assert.match(relayed.userId, /^u/);
    const late = await joinRoom(server, clients, host.room, { name: "late" });
    assert.equal(late.last("history").ops.some(isBotOp), false, "nothing in the room is a bot's");
    host.sendBots("state");
    await host.waitFor((message) => message.type === "bots_state", { label: "state" });
    assert.deepEqual(host.last("bots_state").bots, []);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Borrowed stroke id: a person's op under a paint bot's stroke id is dropped, open stroke or not", async () => {
  // A slower pace, so a bot stroke stays open long enough to be written into.
  const server = await startServer({ BOT_PACE: "4" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    // Something of the host's that the borrowed stroke would be dragged across.
    const mine = personOp("host-art", [{ x: 3300, y: 1900, pressure: 0.7 }, { x: 3800, y: 2300, pressure: 0.7 }], 3);
    host.sendOp(mine);
    await member.waitFor((message) => message.type === "op" && message.op.strokeId === "host-art", { label: "the host's art" });
    await doodleOn(host);

    const across = [{ x: 3250, y: 1850, pressure: 0.7 }, { x: 3850, y: 2350, pressure: 0.7 }];
    const borrowed = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const open = (await member.waitFor(
        (message) => message.type === "op" && isBotOp(message.op) && !message.op.end && !borrowed.includes(message.op.strokeId),
        { timeoutMs: 30_000, label: "a bot stroke in progress" },
      )).op;
      borrowed.push(open.strokeId);
      assert.match(open.strokeId, /^bot-/, "a paint bot's stroke ids start with bot-");
      // The way a patched client would do it: the bot's own settings, then
      // none at all (an old-protocol continuation), neither with an end.
      member.sendOp({ kind: "draw", strokeId: open.strokeId, points: across, settings: open.settings, layerId: open.layerId });
      member.sendOp({ kind: "draw", strokeId: open.strokeId, points: across, layerId: open.layerId });
      member.sendOp({ kind: "draw", strokeId: open.strokeId, points: [], end: true, layerId: open.layerId });
    }
    // An id no bot has used yet is refused the same way, and so is a closed stroke's.
    member.sendOp({ ...personOp("bot-zz-1", across, 5) });
    // The member's own next stroke marks the place in the stream: everything
    // sent before it has been dealt with by the time it comes round.
    const marker = personOp("after-borrowing", [{ x: 200, y: 2300, pressure: 0.5 }, { x: 230, y: 2320, pressure: 0.5 }], 6);
    member.sendOp(marker);
    await host.waitFor((message) => message.type === "op" && message.op.strokeId === "after-borrowing", { label: "the member's own stroke" });

    const memberId = member.connected.userId;
    const relayed = host.all("op").map((message) => message.op);
    const fromMember = relayed.filter((op) => op.userId === memberId);
    assert.deepEqual(fromMember.map((op) => op.strokeId), ["after-borrowing"], "only the member's own stroke was relayed");
    for (const op of relayed.filter((entry) => String(entry.strokeId).startsWith("bot-"))) {
      assert.equal(isBotOp(op), true, `${op.strokeId} is carried by a bot only`);
      for (const point of op.points) {
        assert.ok(distanceToSegment(point, mine.points[0], mine.points[1]) > paintRadius(mine.settings), "no bot point on the host's art");
      }
    }
    // The bots were not disturbed either: the borrowed strokes went on to
    // their own end (a dropped op is never shown to the engine).
    await host.waitFor(() => borrowed.every((id) => botOpsOf(host).some((op) => op.strokeId === id && op.end)), { timeoutMs: 20_000, label: "the borrowed strokes end by themselves" });

    // What a later joiner is sent, and what is saved, hold the same.
    const late = await joinRoom(server, clients, host.room, { name: "late" });
    const stored = late.last("history").ops;
    assert.deepEqual(stored.filter((op) => op.userId === memberId).map((op) => op.strokeId), ["after-borrowing"]);
    assert.equal(stored.some((op) => String(op.strokeId).startsWith("bot-") && !isBotOp(op)), false);
    assert.equal(stored.some((op) => op.strokeId === "host-art"), true);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("11. Public switch: off by default; an admin flips it live; bots never move a public number", async () => {
  const server = await startServer({ OP_RATE_PER_SEC: "5000", OP_RATE_BURST: "5000" });
  const clients = [];
  try {
    const listing = async () => (await (await fetch(`${server.base}/api/rooms/public`, { cache: "no-store" })).json()).rooms;
    const entryOf = (rooms) => rooms.find((room) => room.code === "DOODLE");

    const person = await joinRoom(server, clients, "DOODLE", { name: "person" });
    for (let i = 0; i < 3; i += 1) {
      person.sendOp(personOp(`p${i}`, [{ x: 700 + i * 40, y: 700, pressure: 0.5 }, { x: 720 + i * 40, y: 720, pressure: 0.5 }], i + 1));
    }
    await sleep(2000);
    assert.equal(botOpsOf(person).length, 0, "the switch is off: no bot op");
    assert.equal(person.all("bots_state").length, 0, "and no bots_state");
    const before = await listing();
    assert.deepEqual([entryOf(before).users, entryOf(before).ops], [1, 3]);
    const lastActivity = entryOf(before).lastActivity;
    assert.ok(lastActivity > 0);

    // A private room with its own toggle on, for the pause further down.
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await doodleOn(host);

    // Only an admin may flip it.
    const refused = await fetch(`${server.base}/api/admin/bots`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ publicRoomBots: true }) });
    assert.equal(refused.status, 401);
    const initial = await (await adminFetch(server, "/api/admin/bots")).json();
    assert.deepEqual(initial.settings, { publicRoomBots: false, botsPaused: false });
    assert.equal(initial.engine.enabled, true);

    const arrived = nextBotsState(person, (message) => message.bots.length > 0, "bots arrive in DOODLE");
    const on = await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { publicRoomBots: true } });
    assert.equal(on.status, 200);
    assert.deepEqual((await on.json()).settings, { publicRoomBots: true, botsPaused: false });
    const state = await arrived;
    assert.deepEqual([state.allowed, state.doodle, state.bots.length], [true, true, 2], "without a restart; one person: two bots");
    for (const bot of state.bots) assert.match(bot.name, / the bot$/);

    // Bot ops keep arriving, the person stays silent: every public number stays put.
    await person.waitFor(() => botOpsOf(person).length >= 6, { timeoutMs: 20_000, label: "bot ops in DOODLE" });
    const during = await listing();
    assert.deepEqual([entryOf(during).users, entryOf(during).ops, entryOf(during).lastActivity], [1, 3, lastActivity]);
    assert.deepEqual(during.map((room) => room.code), before.map((room) => room.code), "the lobby order did not move");
    assert.equal(roster(person).length, 1);
    const health = await (await fetch(`${server.base}/healthz`, { cache: "no-store" })).json();
    assert.equal(health.online.painting, 2, "the two people, no bots");
    const status = await (await adminFetch(server, "/api/admin/bots")).json();
    const row = status.engine.rooms.find((entry) => entry.code === "DOODLE");
    assert.deepEqual([row.audience, row.people, row.bots.length, row.mode], ["kid_safe", 1, 2, "doodle"]);
    assert.ok(status.engine.opsLastMinute > 0);
    // A spectator sees the strokes and is told nothing about a roster.
    const spectator = new SimClient(server.wsBase, { room: "DOODLE", name: "spectator", spectate: true });
    clients.push(spectator);
    await spectator.connect();
    await spectator.waitFor((message) => message.type === "op" && isBotOp(message.op), { timeoutMs: 20_000, label: "a bot op reaches a spectator" });
    assert.equal(spectator.all("bots_state").length, 0);
    assert.equal(spectator.all("cursor").length, 0);

    // Off: the bots leave within a second.
    const left = nextBotsState(person, (message) => message.bots.length === 0, "bots leave DOODLE");
    const offAt = Date.now();
    await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { publicRoomBots: false } });
    const gone = await left;
    assert.ok(Date.now() - offAt < 1000);
    assert.deepEqual([gone.allowed, gone.why], [false, "public_off"]);
    await sleep(150);
    const settled = botOpsOf(person).length;
    await sleep(1200);
    assert.equal(botOpsOf(person).length, settled);
    assertBotStrokesClosed(botOpsOf(person), "DOODLE");
    assert.ok(botOpsOf(host).length >= 0 && host.last("bots_state").bots.length > 0, "the private room's bots were not touched");

    // The pause stops a private room's bots too.
    const paused = nextBotsState(host, (message) => message.bots.length === 0, "the pause reaches the private room");
    await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { botsPaused: true } });
    assert.deepEqual([(await paused).allowed, (await paused).why], [false, "paused"]);
    await sleep(150);
    const hostSettled = botOpsOf(host).length;
    await sleep(1200);
    assert.equal(botOpsOf(host).length, hostSettled);
    host.sendBots("doodle_on");
    assert.deepEqual(await host.waitFor((message) => message.type === "bots_denied", { label: "refused while paused" }), { type: "bots_denied", action: "doodle_on", reason: "paused" });
    // What was saved is the two bot booleans (and the advent season override, auto) in the data folder.
    assert.deepEqual(JSON.parse(readFileSync(join(server.dataDir, ".site-settings.json"), "utf8")), { version: 1, publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });
    // Lifted: the room's own toggle is still on, so its bots come back.
    const back = nextBotsState(host, (message) => message.bots.length > 0, "bots back after the pause");
    await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { botsPaused: false } });
    assert.equal((await back).allowed, true);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("12. History cap, public: no person's op is ever trimmed to make room for a bot's", async () => {
  const server = await startServer({ MAX_PUBLIC_HISTORY: "400", OP_RATE_PER_SEC: "5000", OP_RATE_BURST: "5000" });
  const clients = [];
  try {
    const person = await joinRoom(server, clients, "DOODLE", { name: "person" });
    const arrived = nextBotsState(person, (message) => message.bots.length > 0, "bots arrive");
    await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { publicRoomBots: true } });
    await arrived;
    // The bots add ops while the room is under half its cap ...
    await person.waitFor(() => botOpsOf(person).length >= 12, { timeoutMs: 25_000, label: "a dozen bot ops" });
    // ... then people's ops take it past the cap, in one burst.
    const total = 450;
    for (let i = 0; i < total; i += 1) {
      person.sendOp(personOp(`p${i}`, [{ x: 3500 + (i % 25) * 8, y: 2200 + Math.floor(i / 25) * 8, pressure: 0.5 }, { x: 3503 + (i % 25) * 8, y: 2203 + Math.floor(i / 25) * 8, pressure: 0.5 }], i + 1));
    }
    const fresh = await joinRoom(server, clients, "DOODLE", { name: "fresh" });
    const seen = () => [...fresh.last("history").ops, ...fresh.all("op").map((message) => message.op)];
    await fresh.waitFor(() => seen().some((op) => op.strokeId === `p${total - 1}`), { timeoutMs: 10_000, label: "the last op" });
    await sleep(300);
    // Ask again with a clean join: the history is exactly the newest 400 people's ops.
    const joiner = await joinRoom(server, clients, "DOODLE", { name: "joiner" });
    const history = joiner.last("history").ops;
    assert.equal(history.some(isBotOp), false, "no bot op is left");
    assert.equal(history.length, 400);
    assert.equal(history.filter((op) => op.userId === person.connected.userId).length, 400, "every one of them a person's");
    assert.equal(history[0].strokeId, `p${total - 400}`);
    assert.equal(history.at(-1).strokeId, `p${total - 1}`);
    // The bots stay away above half the cap, and the lobby counts people's ops.
    await sleep(1500);
    assert.equal(joiner.all("op").filter((message) => isBotOp(message.op)).length, 0);
    assert.equal(person.last("bots_state").bots.length, 0);
    const lobby = await (await fetch(`${server.base}/api/rooms/public`, { cache: "no-store" })).json();
    assert.equal(lobby.rooms.find((room) => room.code === "DOODLE").ops, 400);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("bots_state: a private room's joiner is told bots may come; a public room and a spectator are told nothing", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const state = await host.waitFor((message) => message.type === "bots_state", { label: "bots_state at join" });
    assert.deepEqual(state, {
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
    });
    assert.equal(host.connected.isHost, true, "the first guest in a new private room hosts it");

    // The featured public rooms: the admin switch is off by default, so bots are off there.
    const visitor = await joinRoom(server, clients, "DOODLE", { name: "visitor" });
    const spectator = new SimClient(server.wsBase, { room: "DOODLE", name: "spectator", spectate: true });
    clients.push(spectator);
    await spectator.connect();
    visitor.sendBots("state");
    const publicState = await visitor.waitFor((message) => message.type === "bots_state", { label: "state answer in DOODLE" });
    assert.deepEqual([publicState.allowed, publicState.why, publicState.doodle, publicState.bots], [false, "public_off", false, []]);
    assert.equal(visitor.all("bots_state").length, 1, "nothing at join, one answer to the question");
    await sleep(300);
    assert.equal(spectator.all("bots_state").length, 0, "spectators never get bots_state");

    // Bots are not people: nothing about them is in the roster or the head counts.
    assert.equal(roster(host).length, 1);
    const health = await (await fetch(`${server.base}/healthz`, { cache: "no-store" })).json();
    assert.equal(health.online.painting, 2);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("17. Fresh state on request: a member's state action sees a lock that pushed nothing by itself", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    await member.waitFor((message) => message.type === "bots_state", { label: "member's bots_state at join" });
    assert.equal(member.last("bots_state").allowed, true);

    host.send({ type: "lock" });
    await member.waitFor((message) => message.type === "room_state" && message.locked === true, { label: "the lock reaches the member" });
    await sleep(400);
    assert.equal(member.all("bots_state").length, 1, "an idle room pushes no bots_state when it is locked");

    member.sendBots("state");
    await member.waitFor(() => member.all("bots_state").length === 2, { label: "the answer to state" });
    const state = member.last("bots_state");
    assert.deepEqual([state.allowed, state.why, state.canPlay, state.playWhy], [false, "locked", false, "locked"]);
    assert.equal(host.all("bots_state").length, 1, "the answer goes to the sender only");

    // What a member may not start is refused; nonsense is ignored; the socket stays open.
    for (const action of ["doodle_on", "messy_start", "nonsense"]) member.sendBots(action);
    member.send({ type: "bots" });
    await member.waitFor(() => member.all("bots_denied").length === 2, { label: "two refusals" });
    await sleep(300);
    assert.equal(member.closed, false);
    assert.equal(member.all("bots_state").length, 2);
    assert.deepEqual(member.all("bots_denied").map((message) => [message.action, message.reason]), [["doodle_on", "not_host"], ["messy_start", "not_host"]]);

    // Twelve bots messages a minute per socket, whatever they ask; the thirteenth is refused.
    // Five were sent above, so seven of the next twelve are answered.
    for (let i = 0; i < 12; i += 1) member.sendBots("state");
    await member.waitFor(() => member.all("bots_denied").length === 2 + 5, { label: "five more refusals" });
    assert.deepEqual(member.last("bots_denied"), { type: "bots_denied", action: "state", reason: "slow_down" });
    assert.equal(member.all("bots_state").length, 2 + 7);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("16. Engine off (ROOM_BOTS=off): no bots_state at join, starting is refused, stopping still works, Play Messy Bots answers 503", async () => {
  const server = await startServer({ ROOM_BOTS: "off" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await sleep(300);
    assert.equal(host.all("bots_state").length, 0);
    host.sendBots("state");
    const state = await host.waitFor((message) => message.type === "bots_state", { label: "state answer" });
    assert.deepEqual([state.allowed, state.why, state.canPlay, state.playWhy], [false, "off", false, "off"]);
    host.sendBots("doodle_on");
    assert.deepEqual(await host.waitFor((message) => message.type === "bots_denied", { label: "refusal" }), { type: "bots_denied", action: "doodle_on", reason: "off" });
    // A stop action is accepted: it is answered with the state, not refused.
    host.sendBots("home");
    await host.waitFor(() => host.all("bots_state").length === 2, { label: "the answer to home" });
    await sleep(200);
    assert.equal(host.all("bots_denied").length, 1);
    assert.deepEqual([host.last("bots_state").doodle, host.last("bots_state").bots], [false, []]);
    // Drawing is untouched by the switch.
    host.sendOp({ kind: "draw", strokeId: "s1", end: true, points: [{ x: 500, y: 500 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
    const peer = await joinRoom(server, clients, host.room, { name: "peer" });
    assert.equal(peer.last("history").ops.length, 1);
    // "Play Messy Bots" opens no room while the engine is off.
    const rooms = async () => (await (await fetch(`${server.base}/healthz`, { cache: "no-store" })).json()).rooms;
    const before = await rooms();
    const refused = await fetch(`${server.base}/api/bots/messy-room`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userKey: "a-device-key-0001" }),
    });
    assert.equal(refused.status, 503);
    assert.deepEqual(await refused.json(), { error: "bots_off" });
    assert.equal(await rooms(), before);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("15. Shutdown: with bots drawing in two rooms, SIGTERM exits with code 0 inside 8 seconds", async () => {
  // Slow enough that a stroke is very likely open when the signal arrives.
  const server = await startServer({ BOT_PACE: "6" });
  const clients = [];
  try {
    const first = await joinRoom(server, clients, freshCode(), { name: "first" });
    const second = await joinRoom(server, clients, freshCode(), { name: "second" });
    for (const client of [first, second]) {
      for (let i = 0; i < 5; i += 1) {
        client.sendOp({ kind: "draw", strokeId: `s${i}`, end: true, points: [{ x: 300 + i * 40, y: 400 }, { x: 320 + i * 40, y: 430 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
      }
    }
    await doodleOn(first);
    await doodleOn(second);
    // Stop while a bot is in the middle of a stroke in one of the rooms.
    await Promise.all([first, second].map((client) => client.waitFor(() => botOpsOf(client).length >= 2, { timeoutMs: 20_000, label: "bot ops" })));
    await Promise.race([first, second].map((client) => client.waitFor((message) => message.type === "op" && isBotOp(message.op) && !message.op.end && client.messages.indexOf(message) >= client.messages.length - 1, { timeoutMs: 20_000, label: "a stroke under way" })));
    const startedAt = Date.now();
    const code = await server.stop({ keep: true });
    const took = Date.now() - startedAt;
    assert.equal(code, 0, `a clean exit (output: ${server.output().slice(-400)})`);
    assert.ok(took < 8000, `inside 8 seconds (${took} ms)`);
    // On disk: what people drew, and every bot stroke closed.
    for (const client of [first, second]) {
      const stored = readRoomHistory(server.dataDir, client.room);
      assert.equal(stored.filter((op) => !isBotOp(op)).length, 5);
      assert.ok(stored.filter(isBotOp).length >= 2);
      assertBotStrokesClosed(stored, "on disk");
      assert.equal(readRoomMeta(server.dataDir, client.room).opCount, 5, "the saved op count is people's ops");
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Fair shares: one device gets bots in two rooms; its third room is told why none came, and other people are not affected", async () => {
  const server = await startServer();
  const clients = [];
  try {
    // One browser, three rooms with doodle on (forty of them used to take every place on the site).
    const mine = "one-device-three-rooms-key";
    const rooms = [];
    for (let i = 0; i < 3; i += 1) rooms.push(await joinRoom(server, clients, freshCode("FS"), { name: `tab ${i}`, userKey: mine }));
    assert.equal((await doodleOn(rooms[0])).bots.length, 3);
    assert.equal((await doodleOn(rooms[1])).bots.length, 3);
    const told = nextBotsState(rooms[2], (message) => message.doodle === true, "the third room's answer");
    rooms[2].sendBots("doodle_on");
    const third = await told;
    assert.deepEqual([third.bots.length, third.resting, third.restWhy, third.allowed], [0, true, "share", true]);
    // A round is refused there with its own reason, and nothing starts.
    rooms[2].sendBots("messy_start");
    const denied = await rooms[2].waitFor((message) => message.type === "bots_denied", { label: "the refusal" });
    assert.deepEqual([denied.action, denied.reason], ["messy_start", "too_many"]);
    assert.equal(rooms[2].all("messy_state").filter((message) => message.messy).length, 0);
    const status = await (await adminFetch(server, "/api/admin/bots")).json();
    assert.equal(status.engine.activeRooms, 2);
    // Somebody else is not affected: doodle bots come, and a round starts.
    const other = await joinRoom(server, clients, freshCode("FS"), { name: "another family", userKey: "another-family-device-key" });
    assert.equal((await doodleOn(other)).bots.length, 3);
    const game = await joinRoom(server, clients, freshCode("FS"), { name: "another family", userKey: "another-family-device-key" });
    game.sendBots("messy_start");
    const started = await game.waitFor((message) => message.type === "messy_state" || message.type === "bots_denied", { label: "an answer" });
    assert.equal(started.type, "messy_state");
    assert.equal(started.messy.phase, "countdown");
    // When one of the first two rooms is left, the waiting room gets its bots by itself.
    const woken = nextBotsState(rooms[2], (message) => message.bots.length === 3, "the bots arriving in the third room");
    await rooms[0].close();
    const awake = await woken;
    assert.deepEqual([awake.resting, awake.restWhy], [false, null]);
    assert.equal(/\[(room-bots|messy-bots)\]/.test(server.output()), false, "the engine logged no error");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("A round after doodling: bots that have dotted the page with doodles do not leave it without room for Messy Bots", async () => {
  // Faster bots than the other tests: about four minutes of real doodling in two seconds.
  const server = await startServer({ BOT_PACE: "120", MESSY_ROUND_MS: "1500" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("DM"), { name: "host" });
    await doodleOn(host);
    // Until no square of 1000 px is left completely free: the state in which
    // every round used to end in "no room". (The page as this client saw it,
    // folded into the same map the engine keeps.)
    const noFreeSquare = () => {
      const ops = botOpsOf(host);
      if (new Set(ops.filter((op) => op.end).map((op) => op.strokeId)).size < 12) return false;
      const grid = createGrid();
      for (const op of ops) markOp(grid, op);
      return freeWindows(grid, 1000 / CELL, 1000 / CELL).length === 0;
    };
    await host.waitFor(noFreeSquare, { timeoutMs: 60_000, label: "the doodles to break up every free 1000 px square" });
    const doodleStrokes = new Set(botOpsOf(host).map((op) => op.strokeId)).size;
    host.sendBots("messy_start");
    const playing = await host.waitFor(
      (message) => (message.type === "messy_state" && message.messy && (message.messy.phase === "playing" || message.messy.phase === "done")) || message.type === "bots_denied",
      { timeoutMs: 15_000, label: "the round to play" },
    );
    assert.equal(playing.type, "messy_state", `refused: ${playing.reason}`);
    assert.equal(playing.messy.phase, "playing", JSON.stringify(playing.messy.result));
    const { area } = playing.messy;
    assert.ok(area.w === area.h && area.w >= 1000 && area.w <= 1600, JSON.stringify(area));
    const done = await host.waitFor((message) => message.type === "messy_state" && message.messy && message.messy.phase === "done", { timeoutMs: 15_000, label: "the end of the round" });
    assert.notEqual(done.messy.result.outcome, "stopped");
    assert.ok(done.messy.spots.total >= 200, `${done.messy.spots.total} spots`);
    // The doodles are still there afterwards, the mess is not.
    const reload = await host.waitFor((message) => message.type === "history" && host.messages.indexOf(message) > host.messages.indexOf(done), { timeoutMs: 6000, label: "the reload" });
    assert.ok(new Set(reload.ops.map((op) => op.strokeId)).size >= doodleStrokes, "every doodle is still there");
    assert.equal(reload.ops.some((op) => /:messy$/.test(String(op.userId))), false);
    assert.equal(/\[(room-bots|messy-bots)\]/.test(server.output()), false, "the engine logged no error");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("the harness sends a device key in its auth frame only when it is given one", async () => {
  const frames = [];
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((ready) => wss.once("listening", ready));
  wss.on("connection", (socket) => {
    socket.once("message", (raw) => {
      frames.push(JSON.parse(raw.toString()));
      socket.send(JSON.stringify({ type: "connected", userId: "u1" }));
    });
  });
  const base = `ws://127.0.0.1:${wss.address().port}`;
  try {
    const withKey = new SimClient(base, { room: "ANY", userKey: "device-key-1234" });
    await withKey.connect();
    const without = new SimClient(base, { room: "ANY", token: "tok_alice" });
    await without.connect();
    assert.deepEqual(frames, [
      { type: "auth", token: null, userKey: "device-key-1234" },
      { type: "auth", token: "tok_alice" },
    ]);
    // sendBots is the one bots message, with the action inside.
    const seen = new Promise((got) => {
      for (const socket of wss.clients) socket.once("message", (raw) => got(JSON.parse(raw.toString())));
    });
    withKey.sendBots("state");
    assert.deepEqual(await seen, { type: "bots", action: "state" });
    await withKey.close();
    await without.close();
  } finally {
    await new Promise((closed) => wss.close(closed));
  }
});
