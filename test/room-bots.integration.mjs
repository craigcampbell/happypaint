// Room paint bots against a real server.
//
//   node --test test/room-bots.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR, no accounts unless a test starts the mock account service, and
// every paid or outside service switched off. Never point this at a live site.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { WebSocketServer } from "ws";

import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

// A scratch data folder under the OS temp folder, never anywhere else.
function scratchDataDir() {
  const dataDir = mkdtempSync(join(tmpdir(), "drawesome-room-bots-"));
  assert.equal(resolve(dataDir).startsWith(resolve(tmpdir())), true);
  return dataDir;
}

// Start server.js for one test. `extraEnv` is laid over the safe defaults.
// `options.dataDir` reuses a scratch folder (a restart, or room files a test
// wrote by hand); stop({ keep: true }) leaves it in place for the next start.
async function startServer(extraEnv = {}, options = {}) {
  const dataDir = options.dataDir || scratchDataDir();
  assert.equal(resolve(dataDir).startsWith(resolve(tmpdir())), true);
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      NODE_ENV: "test",
      ADMIN_KEY: "room-bots-test-key",
      PB_URL: "",
      POCKETBASE_URL: "",
      AUTO_CLOSE: "off",
      STRIPE_CHECKOUT_ENABLED: "false",
      STRIPE_SECRET_KEY: "",
      AI_COLORING_ENABLED: "false",
      OPENROUTER_API_KEY: "",
      BOT_TICK_MS: "20",
      BOT_PACE: "25",
      MESSY_COUNTDOWN_MS: "150",
      MESSY_ROUND_MS: "2500",
      MESSY_RESULT_MS: "600",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  let healthy = false;
  while (Date.now() < deadline && child.exitCode == null) {
    try {
      const response = await fetch(`${base}/healthz`, { cache: "no-store" });
      if (response.ok) { healthy = true; break; }
    } catch {
      // Still starting.
    }
    await new Promise((wait) => setTimeout(wait, 80));
  }
  const stop = async ({ keep = false } = {}) => {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill("SIGTERM");
      await new Promise((done) => {
        child.once("exit", done);
        setTimeout(done, 9000);
      });
    }
    if (!keep) rmSync(dataDir, { recursive: true, force: true });
    return child.exitCode;
  };
  if (!healthy) {
    await stop();
    throw new Error(`test server did not become healthy:\n${output.slice(-2000)}`);
  }
  return { base, wsBase: `ws://127.0.0.1:${port}`, dataDir, child, stop, output: () => output };
}

let codeSeed = 0;
function freshCode(prefix = "BT") {
  codeSeed += 1;
  return `${prefix}${Date.now().toString(36).slice(-4)}${codeSeed}`.toUpperCase().slice(0, 12);
}

// A stored draw op as server.js writes it.
function storedOp(opId, userId, strokeId, extra = {}) {
  return {
    kind: "draw",
    strokeId,
    points: [{ x: 400 + opId * 9, y: 300, pressure: 0.5 }, { x: 420 + opId * 9, y: 320, pressure: 0.5 }],
    settings: { brush: "marker", color: "#123456", size: 12, opacity: 1, variation: 0, seed: opId },
    layerId: "L0",
    end: true,
    userId,
    opId,
    ...extra,
  };
}

// Write a room's three files the way a previous run of the server left them.
function writeRoomFiles(dataDir, code, { meta = {}, base = [], log = [] }) {
  const dir = join(dataDir, ".rooms");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${code}.json`), JSON.stringify({ savedAt: Date.now(), createdAt: Date.now() - 60_000, ...meta }));
  writeFileSync(join(dir, `${code}.history.json`), JSON.stringify({ history: base }));
  writeFileSync(join(dir, `${code}.ops.jsonl`), log.map((op) => `${JSON.stringify(op)}\n`).join(""));
}

function readRoomMeta(dataDir, code) {
  return JSON.parse(readFileSync(join(dataDir, ".rooms", `${code}.json`), "utf8"));
}

// A room's stored history: the base file plus the ops appended since.
function readRoomHistory(dataDir, code) {
  const dir = join(dataDir, ".rooms");
  let history = existsSync(join(dir, `${code}.history.json`))
    ? JSON.parse(readFileSync(join(dir, `${code}.history.json`), "utf8")).history
    : [];
  let last = history.length ? history[history.length - 1].opId : 0;
  if (existsSync(join(dir, `${code}.ops.jsonl`))) {
    history = history.slice();
    for (const line of readFileSync(join(dir, `${code}.ops.jsonl`), "utf8").split("\n").filter(Boolean)) {
      const op = JSON.parse(line);
      if (op.opId > last) { history.push(op); last = op.opId; }
    }
  }
  return history;
}

async function joinRoom(server, clients, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, ...opts });
  clients.push(client);
  await client.connect();
  await client.waitFor((message) => message.type === "history", { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}

// The newest roster a client holds.
function roster(client) {
  return client.last("userList")?.users || [];
}

// Send a rename and wait for the roster broadcast that always follows it.
async function rename(client, name) {
  const seen = client.all("userList").length;
  const rejectedBefore = client.all("rename_rejected").length;
  client.send({ type: "rename", name });
  await client.waitFor(() => client.all("userList").length > seen, { label: `roster after rename to ${name}` });
  return {
    rejected: client.all("rename_rejected").length > rejectedBefore,
    reason: client.last("rename_rejected")?.reason || null,
    name: roster(client).find((entry) => entry.id === client.connected.userId)?.name,
  };
}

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

// ---- The engine behind a real server (work-breakdown step 5) ----------------
// No wire action can start a bot yet (doodle mode and the game arrive in later
// steps), so these cover what a client can already see: the bots_state
// message, the `state` action, and a clean shutdown with the ticker running.

const sleep = (ms) => new Promise((wait) => setTimeout(wait, ms));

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
      canPlay: false,
      playWhy: "off",
      invite: false,
      solo: false,
      resting: false,
      bots: [],
    });
    assert.equal(host.connected.isHost, true, "the first guest in a new private room hosts it");

    // The featured public rooms: the admin switch does not exist yet, so bots are off there.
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
    assert.deepEqual([state.allowed, state.why, state.canPlay], [false, "locked", false]);
    assert.equal(host.all("bots_state").length, 1, "the answer goes to the sender only");

    // Things the engine does not act on yet are ignored, and the socket stays open.
    for (const action of ["doodle_on", "messy_start", "nonsense"]) member.sendBots(action);
    member.send({ type: "bots" });
    await sleep(300);
    assert.equal(member.closed, false);
    assert.equal(member.all("bots_state").length, 2);
    assert.equal(member.all("bots_denied").length, 0);

    // Twelve bots messages a minute per socket, whatever they ask; the thirteenth is refused.
    // Five were sent above, so seven of the next twelve are answered.
    for (let i = 0; i < 12; i += 1) member.sendBots("state");
    await member.waitFor(() => member.all("bots_denied").length === 5, { label: "five refusals" });
    assert.deepEqual(member.last("bots_denied"), { type: "bots_denied", action: "state", reason: "slow_down" });
    assert.equal(member.all("bots_state").length, 2 + 7);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("16. Engine off (ROOM_BOTS=off): no bots_state at join, and the state action says why", async () => {
  const server = await startServer({ ROOM_BOTS: "off" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode(), { name: "host" });
    await sleep(300);
    assert.equal(host.all("bots_state").length, 0);
    host.sendBots("state");
    const state = await host.waitFor((message) => message.type === "bots_state", { label: "state answer" });
    assert.deepEqual([state.allowed, state.why, state.canPlay, state.playWhy], [false, "off", false, "off"]);
    // Drawing is untouched by the switch.
    host.sendOp({ kind: "draw", strokeId: "s1", end: true, points: [{ x: 500, y: 500 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
    const peer = await joinRoom(server, clients, host.room, { name: "peer" });
    assert.equal(peer.last("history").ops.length, 1);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("15. Shutdown: with the bot engine ticking and people in two rooms, SIGTERM exits with code 0 inside 8 seconds", async () => {
  // The part of item 15 that can run before doodle mode exists: no wire action
  // can make a bot draw yet. "With bots drawing" is added with doodle mode.
  const server = await startServer();
  const clients = [];
  try {
    const first = await joinRoom(server, clients, freshCode(), { name: "first" });
    const second = await joinRoom(server, clients, freshCode(), { name: "second" });
    await first.waitFor((message) => message.type === "bots_state", { label: "first bots_state" });
    await second.waitFor((message) => message.type === "bots_state", { label: "second bots_state" });
    for (const client of [first, second]) {
      for (let i = 0; i < 5; i += 1) {
        client.sendOp({ kind: "draw", strokeId: `s${i}`, end: true, points: [{ x: 300 + i * 40, y: 400 }, { x: 320 + i * 40, y: 430 }], settings: { brush: "marker", size: 10, color: "#225577", opacity: 1 } });
      }
    }
    await sleep(300);
    const startedAt = Date.now();
    const code = await server.stop({ keep: true });
    const took = Date.now() - startedAt;
    assert.equal(code, 0, `a clean exit (output: ${server.output().slice(-400)})`);
    assert.ok(took < 8000, `inside 8 seconds (${took} ms)`);
    // What people drew is on disk.
    assert.equal(readRoomHistory(server.dataDir, first.room).length, 5);
    assert.equal(readRoomHistory(server.dataDir, second.room).length, 5);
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
