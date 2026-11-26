/* eslint-env node */
// "Your rooms" against a real server: the per-account recent rooms store, the
// account list v2, and the anonymous capability endpoints (docs/specs/site.md 10.2).
//
//   node --test test/recent-rooms.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR under the OS temp folder and every paid or outside service switched
// off (test/harness/botsServer.mjs). Accounts come from the mock PocketBase
// (tokens "tok_<id>"). Never point this at a live site.
//
// The items are numbered as in the spec's test plan.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import test from "node:test";

import { WebSocket } from "ws";

import { freshCode, scratchDataDir, sleep, startServer, watchRoom, writeRoomFiles } from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";

const SETTINGS = { brush: "marker", color: "#225577", size: 12, opacity: 1, variation: 0, seed: 1 };
let strokeSeed = 0;
function personOp() {
  strokeSeed += 1;
  return {
    kind: "draw",
    strokeId: `person-${strokeSeed}`,
    end: true,
    points: [{ x: 200 + strokeSeed, y: 200, pressure: 0.5 }, { x: 260 + strokeSeed, y: 230, pressure: 0.5 }],
    settings: { ...SETTINGS, seed: strokeSeed },
  };
}

async function until(check, { timeoutMs = 6000, label = "the condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(60);
  }
  assert.fail(`timed out waiting for ${label}`);
}

async function api(server, path, { token, method = "GET", body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${server.base}${path}`, {
    method,
    cache: "no-store",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const type = response.headers.get("content-type") || "";
  let json = null;
  let bytes = null;
  if (type.includes("application/json")) {
    try { json = await response.json(); } catch { json = null; }
  } else {
    bytes = Buffer.from(await response.arrayBuffer());
  }
  return { status: response.status, body: json, bytes, type, headers: response.headers };
}

// Join a room as a member and wait for its history.
async function join(server, clients, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, name: opts.name || room, ...opts });
  clients.push(client);
  const connected = await client.connect({ timeoutMs: 6000 });
  await client.waitFor((message) => message.type === "history", { timeoutMs: 8000, label: `history of ${room}` });
  return { client, connected };
}

async function closeAll(clients) {
  await Promise.all(clients.splice(0).map((client) => client.close()));
}

async function restart(server, env) {
  const { dataDir } = server;
  await server.stop({ keep: true });
  return startServer(env, { dataDir });
}

const myRooms = async (server, token) => {
  const answer = await api(server, "/api/me/rooms", { token });
  assert.equal(answer.status, 200, `GET /api/me/rooms for ${token}`);
  return answer.body.rooms;
};
const codesOf = (list) => list.map((room) => room.code);
const roomOf = (list, code) => list.find((room) => room.code === code);
const storeFile = (server, pid) => joinPath(server.dataDir, ".recent-rooms", `${pid}.json`);

// Seed one account's store file (and the import marker) before a boot.
function seedStore(dataDir, pid, rooms) {
  const dir = joinPath(dataDir, ".recent-rooms");
  mkdirSync(dir, { recursive: true });
  writeFileSync(joinPath(dir, `${pid}.json`), JSON.stringify({ v: 1, rooms }));
  writeFileSync(joinPath(dir, ".imported"), "test\n");
}



// ---- 1. What records a visit ------------------------------------------------------------

test("1. A signed-in member join records the room; spectators, the notify socket and a moderator do not", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const server = await startServer(env);
  const clients = [];
  try {
    const board = freshCode("RV");
    await join(server, clients, board, { token: "tok_alice" });
    await join(server, clients, board, { token: "tok_bob", name: "bob" });
    await join(server, clients, "MAIN", { token: "tok_bob", name: "bob" });
    const bob = await myRooms(server, "tok_bob");
    assert.deepEqual(codesOf(bob).sort(), [board, "MAIN"].sort());
    assert.equal(roomOf(bob, board).role, "visited");
    assert.ok(roomOf(bob, board).lastVisit > 0, "the store's visit time");
    assert.equal(roomOf(bob, board).visits, 0);

    // A spectator of MAIN and a notify socket never join a room as a member;
    // they carry no identity, so they cannot record anything for carol.
    const viewer = new SimClient(server.wsBase, { room: "MAIN", spectate: true });
    clients.push(viewer);
    await viewer.connect();
    const notify = new WebSocket(`${server.wsBase}/ws?notify=1`);
    await new Promise((resolve, reject) => { notify.once("open", resolve); notify.once("error", reject); });
    notify.send(JSON.stringify({ type: "auth", token: "tok_carol" }));
    notify.send(JSON.stringify({ type: "watch", rooms: [{ code: board, name: "carol", key: "nope" }] }));
    await watchRoom(server, clients, board); // an admin moderator watching
    await sleep(200);
    notify.close();
    assert.deepEqual(await myRooms(server, "tok_carol"), []);
    await closeAll(clients);
    await server.stop({ keep: true });
    assert.equal(existsSync(storeFile(server, "carol")), false, "no file for carol");
    const saved = JSON.parse(readFileSync(storeFile(server, "bob"), "utf8"));
    assert.deepEqual(saved.rooms.map(([code]) => code).sort(), [board, "MAIN"].sort(), "shutdown wrote bob's list");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- 2 and 3. The account list v2, and Remove from this list --------------------------------

test("2. The list holds owned, co-hosted and visited rooms; deleted, solo and unreadable rooms never appear", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const solo = freshCode("SO");
  const page = freshCode("PG");
  const server0 = await startServer(env);
  const { dataDir } = server0;
  await server0.stop({ keep: true });
  // Rooms bob has "been in" that must never be listed: a solo Messy Bots room and
  // a page of a sketchbook that does not exist (canReadSourceBook says no).
  writeRoomFiles(dataDir, solo, { meta: { audience: "friends", botPrefs: { soloKey: "0123456789abcdef0123456789abcdef", gameRoom: true } } });
  writeRoomFiles(dataDir, page, { meta: { audience: "kid_safe", sketchbook: { book: "nosuchbook", page: 0 } } });
  seedStore(dataDir, "bob", [[solo, Date.now() - 5000], [page, Date.now() - 4000]]);
  const server = await startServer(env, { dataDir });
  const clients = [];
  try {
    const mine = freshCode("BO");
    const cohosted = freshCode("CO");
    const visited = freshCode("VI");
    const { client: bobInMine } = await join(server, clients, mine, { token: "tok_bob", name: "bob" });
    bobInMine.sendOp(personOp());
    const { client: alice } = await join(server, clients, cohosted, { token: "tok_alice" });
    const { client: bobInCo, connected: bobCo } = await join(server, clients, cohosted, { token: "tok_bob", name: "bob" });
    alice.send({ type: "promote", targetId: bobCo.userId });
    await sleep(150);
    await join(server, clients, visited, { token: "tok_carol", name: "carol" });
    const { client: bobInVisited } = await join(server, clients, visited, { token: "tok_bob", name: "bob" });

    let bob = await myRooms(server, "tok_bob");
    assert.deepEqual(codesOf(bob).sort(), [mine, cohosted, visited].sort(), "no solo room, no unreadable page");
    assert.equal(roomOf(bob, mine).role, "owner");
    assert.equal(roomOf(bob, mine).board, true);
    assert.equal(roomOf(bob, mine).usesSlot, true);
    assert.equal(roomOf(bob, cohosted).role, "cohost");
    assert.equal(roomOf(bob, cohosted).board, false);
    assert.equal(roomOf(bob, visited).role, "visited");
    assert.equal(roomOf(bob, visited).usesSlot, false);
    for (const room of bob) assert.equal(room.users >= 1, true, `${room.code} shows who is there`);

    // The visited room is deleted by its owner: it drops out of bob's list.
    await bobInVisited.close();
    await closeAll(clients.filter((client) => client.room === visited));
    await until(async () => (await api(server, `/api/me/boards/${visited}`, { token: "tok_carol", method: "DELETE" })).status === 200,
      { label: "carol deletes her board" });
    bob = await myRooms(server, "tok_bob");
    assert.deepEqual(codesOf(bob).sort(), [mine, cohosted].sort());

    // 3. Remove from this list: refused for an owned board and a co-hosted room.
    assert.equal((await api(server, `/api/me/rooms/${mine}`, { token: "tok_bob", method: "DELETE" })).status, 409);
    assert.equal((await api(server, `/api/me/rooms/${mine}`, { token: "tok_bob", method: "DELETE" })).body.error, "owned");
    const co = await api(server, `/api/me/rooms/${cohosted}`, { token: "tok_bob", method: "DELETE" });
    assert.deepEqual([co.status, co.body.error], [409, "cohost"]);
    assert.equal((await api(server, "/api/me/rooms/NOSUCH1", { token: "tok_bob", method: "DELETE" })).status, 404);
    assert.equal((await api(server, "/api/me/rooms/MAIN", { method: "DELETE" })).status, 401, "needs a sign-in");
    await bobInCo.close();
    await bobInMine.close();
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

test("3. Remove from this list hides a visited room until the next visit", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const server = await startServer(env);
  const clients = [];
  try {
    const visited = freshCode("HI");
    await join(server, clients, visited, { token: "tok_alice" });
    const first = await join(server, clients, visited, { token: "tok_bob", name: "bob" });
    await join(server, clients, "MAIN", { token: "tok_bob", name: "bob" });
    assert.deepEqual(codesOf(await myRooms(server, "tok_bob")).sort(), [visited, "MAIN"].sort());
    const hidden = await api(server, `/api/me/rooms/${visited}`, { token: "tok_bob", method: "DELETE" });
    assert.deepEqual([hidden.status, hidden.body], [200, { ok: true }]);
    assert.deepEqual(codesOf(await myRooms(server, "tok_bob")), ["MAIN"], "gone on the next GET");
    assert.equal((await api(server, `/api/me/rooms/${visited}`, { token: "tok_bob", method: "DELETE" })).status, 404, "already hidden");
    await first.client.close();
    await join(server, clients, visited, { token: "tok_bob", name: "bob" });
    assert.deepEqual(codesOf(await myRooms(server, "tok_bob"))[0], visited, "back after a new visit, newest first");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- 4. Migration from analytics --------------------------------------------------------------

test("4. Migration: the first boot imports analytics visits and writes the marker; the second does not re-import", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const dataDir = scratchDataDir(); // no boot before the seed: the first boot is the one that imports
  const roomA = freshCode("MA");
  const roomB = freshCode("MB");
  const gone = freshCode("MG");
  writeRoomFiles(dataDir, roomA, { meta: { audience: "friends", ownerProfileId: "zed", savedAt: Date.now() - 86_400_000 } });
  writeRoomFiles(dataDir, roomB, { meta: { audience: "kid_safe", savedAt: Date.now() - 86_400_000 } });
  const seenA = Date.now() - 3_600_000;
  const seenB = Date.now() - 7_200_000;
  writeFileSync(joinPath(dataDir, ".analytics.json"), JSON.stringify({
    users: { "pb:alice": { profileId: "alice", signedIn: true, rooms: { [roomA]: 2, [roomB]: 1, [gone]: 4 } } },
    sessions: [
      { id: "s1", userKey: "pb:alice", profileId: "alice", room: roomA, joinedAt: seenA - 1000, lastSeen: seenA },
      { id: "s2", userKey: "pb:alice", profileId: "alice", room: roomB, joinedAt: seenB - 1000, lastSeen: seenB },
    ],
  }));
  let server = await startServer(env, { dataDir });
  try {
    assert.match(server.output(), /\[recent-rooms\] imported 1 accounts from analytics/);
    assert.equal(existsSync(joinPath(dataDir, ".recent-rooms", ".imported")), true, "the marker");
    const stored = JSON.parse(readFileSync(joinPath(dataDir, ".recent-rooms", "alice.json"), "utf8"));
    assert.deepEqual(stored.rooms.slice(0, 2), [[roomA, seenA], [roomB, seenB]]);
    const list = await myRooms(server, "tok_alice");
    assert.deepEqual(codesOf(list), [roomA, roomB], "the room that no longer exists is not listed");
    assert.deepEqual(list.map((room) => [room.role, room.lastVisit]), [["visited", seenA], ["visited", seenB]]);

    // A second boot with more analytics does not import again.
    await server.stop({ keep: true });
    const analytics = JSON.parse(readFileSync(joinPath(dataDir, ".analytics.json"), "utf8"));
    analytics.users["pb:alice"].rooms.ZZZNEW1 = 1;
    analytics.users["pb:bob"] = { profileId: "bob", signedIn: true, rooms: { [roomB]: 1 } };
    writeFileSync(joinPath(dataDir, ".analytics.json"), JSON.stringify(analytics));
    server = await startServer(env, { dataDir });
    assert.doesNotMatch(server.output(), /\[recent-rooms\] imported/);
    assert.equal(existsSync(joinPath(dataDir, ".recent-rooms", "bob.json")), false);
    assert.deepEqual(codesOf(await myRooms(server, "tok_alice")), [roomA, roomB]);
  } finally {
    await server.stop();
    await accounts.close();
  }
});

// ---- 5. Account deletion --------------------------------------------------------------------

test("5. Erasure: POST /api/account/scrub-chat removes the account's recent rooms file", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const server = await startServer(env);
  const clients = [];
  try {
    await join(server, clients, "MAIN", { token: "tok_alice" });
    await join(server, clients, "MAIN", { token: "tok_bob", name: "bob" });
    await closeAll(clients);
    // Put the batched lists on disk first (a restart runs persistNow).
    const restarted = await restart(server, env);
    Object.assign(server, restarted);
    assert.equal(existsSync(storeFile(server, "alice")), true);
    const scrub = await api(server, "/api/account/scrub-chat", { token: "tok_alice", method: "POST", body: {} });
    assert.equal(scrub.status, 200, JSON.stringify(scrub.body));
    assert.equal(existsSync(storeFile(server, "alice")), false, "alice's file is gone");
    assert.deepEqual(await myRooms(server, "tok_alice"), [], "and so is her list in memory");
    assert.equal(existsSync(storeFile(server, "bob")), true, "bob's list is untouched");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- 10. Host kicks -------------------------------------------------------------------------

test("10. A member kicked from a private board does not see it listed until the kick expires", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url, KICK_BAN_MS: "2500" };
  const server = await startServer(env);
  const clients = [];
  try {
    const board = freshCode("KI");
    const { client: alice } = await join(server, clients, board, { token: "tok_alice" });
    const { client: bob, connected } = await join(server, clients, board, { token: "tok_bob", name: "bob" });
    assert.deepEqual(codesOf(await myRooms(server, "tok_bob")), [board]);
    alice.send({ type: "kick", targetId: connected.userId });
    await bob.waitFor((message) => message.type === "kicked", { label: "bob is kicked" });
    assert.deepEqual(await myRooms(server, "tok_bob"), [], "hidden while the kick lasts");
    await sleep(2700);
    assert.deepEqual(codesOf(await myRooms(server, "tok_bob")), [board], "back once it expired");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

