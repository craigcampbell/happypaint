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
  // Made before the visits (a visit to a room made after it is to another room at that code).
  writeRoomFiles(dataDir, roomA, { meta: { audience: "friends", ownerProfileId: "zed", savedAt: Date.now() - 86_400_000, createdAt: Date.now() - 2 * 86_400_000 } });
  writeRoomFiles(dataDir, roomB, { meta: { audience: "kid_safe", savedAt: Date.now() - 86_400_000, createdAt: Date.now() - 2 * 86_400_000 } });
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

test("5. Erasure: POST /api/account/scrub-chat removes the account's recent rooms file, and a join right after it writes none", async () => {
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
    // The client removes the account at the account service right after this
    // route answers. Another device of alice's that joins a room in between
    // must not write her file again (a stop writes every pending list).
    const board = freshCode("RE");
    await join(server, clients, board, { token: "tok_alice" });
    await join(server, clients, "MAIN", { token: "tok_alice" });
    await closeAll(clients);
    await server.stop({ keep: true });
    assert.equal(existsSync(storeFile(server, "alice")), false, "no file again after a join right after the erasure");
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


// ---- 6 to 9 and 11. The anonymous capability endpoints and the picture rule ------------------

// Stand-in picture bytes, written where the server keeps a room's picture (as a
// member's thumb answer would leave them; the server serves the file as is).
const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
function writePicture(server, code, bytes = PICTURE) {
  mkdirSync(joinPath(server.dataDir, ".thumbs"), { recursive: true });
  writeFileSync(joinPath(server.dataDir, ".thumbs", `${code}.jpg`), bytes);
}

// The capability a device keeps after joining: { code, name, key }.
function capOf(code, connected) {
  assert.ok(connected.mentionKey, `${code} issued a mention key`);
  return { code, name: connected.userName, key: connected.mentionKey };
}

const recent = (server, rooms, userKey = "device-key-of-test-0001") =>
  api(server, "/api/rooms/recent", { method: "POST", body: { userKey, rooms } });
const recentThumb = (server, cap) => api(server, "/api/rooms/recent-thumb", { method: "POST", body: cap });

test("6. Accounts on: a public room's facts for a valid key; nothing for a wrong key, an unknown code or a gone room; a private room says only sign in", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  let server = await startServer(env);
  const clients = [];
  try {
    const publicCode = freshCode("PU");
    const made = await api(server, "/api/rooms", { token: "tok_zed", method: "POST", body: { audience: "kid_safe", title: "Ocean mural" } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const pub = made.body.code || publicCode;
    const guest = await join(server, clients, pub, { name: "guest" });
    const pubCap = capOf(pub, guest.connected);
    const privateCode = freshCode("PR");
    const member = await join(server, clients, privateCode, { token: "tok_alice" });
    member.client.sendOp(personOp());
    const privCap = capOf(privateCode, member.connected);
    const goneCode = freshCode("GO");
    const goner = await join(server, clients, goneCode, { token: "tok_carol", name: "carol" });
    goner.client.sendOp(personOp());
    const goneCap = capOf(goneCode, goner.connected);
    writePicture(server, pub);
    writePicture(server, privateCode);
    await sleep(200);
    await goner.client.close();
    await until(async () => (await api(server, `/api/me/boards/${goneCode}`, { token: "tok_carol", method: "DELETE" })).status === 200,
      { label: "carol deletes her board" });

    const check = async (label) => {
      const answer = await recent(server, [pubCap, privCap]);
      assert.equal(answer.status, 200);
      assert.equal(answer.headers.get("cache-control"), "private, no-store");
      const [p, q] = answer.body.rooms;
      assert.deepEqual(Object.keys(p).sort(), ["code", "emoji", "expiresInMs", "lastActivity", "private", "thumb", "title", "users"], `${label}: public facts only`);
      assert.deepEqual([p.code, p.private, p.title, p.thumb], [pub, false, "Ocean mural", false], label);
      assert.deepEqual(q, { code: privateCode, private: true, signin: true }, `${label}: a private room says only sign in`);
      const nothing = [
        await recent(server, [{ ...pubCap, key: "wrong-key-123" }]),
        await recent(server, [{ code: "NOSUCH9", name: pubCap.name, key: pubCap.key }]),
        await recent(server, [goneCap]),
        await recent(server, [{ ...pubCap, name: "someone else" }]),
        await recent(server, [{ code: pub, name: pubCap.name }]),
      ];
      for (const answer of nothing) assert.deepEqual([answer.status, answer.body], [200, { rooms: [] }], `${label}: the same nothing`);
      // Pictures: never for the public room (even with one on disk), never for a
      // wrong key, never for a private room while accounts are on.
      for (const cap of [pubCap, { ...privCap, key: "nope" }, privCap, goneCap]) {
        const pic = await recentThumb(server, cap);
        assert.equal(pic.status, 404, `${label}: no picture for ${cap.code}`);
      }
    };
    await check("live");
    assert.equal((await recent(server, [pubCap])).body.rooms[0].users, 1, "the guest is there now");
    await closeAll(clients);
    server = await restart(server, env);
    await check("dormant, after a restart");
    assert.equal((await recent(server, [pubCap])).body.rooms[0].users, 0);
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

test("7. Accounts off: a private room gives its facts and its picture to the device that holds its key", async () => {
  let server = await startServer({});
  const clients = [];
  try {
    const code = freshCode("NA");
    const guest = await join(server, clients, code, { name: "kid" });
    guest.client.sendOp(personOp());
    const cap = capOf(code, guest.connected);
    let answer = await recent(server, [cap]);
    assert.deepEqual(answer.body.rooms.map((room) => [room.code, room.private, room.thumb, room.users]), [[code, true, false, 1]], "no picture yet");
    writePicture(server, code);
    answer = await recent(server, [cap]);
    assert.equal(answer.body.rooms[0].thumb, true);
    const pic = await recentThumb(server, cap);
    assert.equal(pic.status, 200);
    assert.match(pic.type, /image\/jpeg/);
    assert.deepEqual(pic.bytes, PICTURE);
    assert.equal((await recentThumb(server, { ...cap, key: "nope" })).status, 404);
    await closeAll(clients);
    server = await restart(server, {});
    assert.equal((await recent(server, [cap])).body.rooms[0].thumb, true, "dormant too");
    assert.deepEqual((await recentThumb(server, cap)).bytes, PICTURE);
  } finally {
    await closeAll(clients);
    await server.stop();
  }
});

test("8. Rate limits: 30 a minute per device key, 120 a minute per address", async () => {
  const server = await startServer({});
  try {
    const one = (userKey) => recent(server, [], userKey);
    for (let i = 0; i < 30; i += 1) assert.equal((await one("device-key-aaaa-0001")).status, 200);
    assert.equal((await one("device-key-aaaa-0001")).status, 429, "the 31st from one device");
    for (const key of ["device-key-bbbb-0002", "device-key-cccc-0003", "device-key-dddd-0004"]) {
      for (let i = 0; i < 30; i += 1) assert.equal((await one(key)).status, 200, `${key} #${i + 1}`);
    }
    // 120 from this address have passed (and one was refused): the next is refused.
    const fifth = await one("device-key-eeee-0005");
    assert.equal(fifth.status, 429, "the 121st from one address");
    assert.equal((await recentThumb(server, { code: "MAIN", name: "x", key: "y" })).status, 404, "the picture route has its own budget");
  } finally {
    await server.stop();
  }
});

test("9. Pictures: a guest's picture of MAIN is never shown; a private room's still is, to members and key holders", async () => {
  const accounts = await startMockPocketbase();
  const servers = [];
  const clients = [];
  try {
    for (const env of [{ PB_URL: accounts.url }, {}]) {
      const server = await startServer(env);
      servers.push(server);
      const visitor = await join(server, clients, "MAIN", env.PB_URL ? { token: "tok_alice" } : { name: "kid" });
      const mainCap = capOf("MAIN", visitor.connected);
      // What prototype check K showed: any member can send any JPEG as MAIN's picture.
      writePicture(server, "MAIN", Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x42, 0x42, 0xff, 0xd9]));
      const facts = (await recent(server, [mainCap])).body.rooms[0];
      assert.deepEqual([facts.code, facts.private, facts.thumb, facts.emoji != null], ["MAIN", false, false, true], "MAIN shows its emoji tile");
      assert.equal((await recentThumb(server, mainCap)).status, 404);
      const privateCode = freshCode("PP");
      const member = await join(server, clients, privateCode, env.PB_URL ? { token: "tok_alice" } : { name: "kid" });
      member.client.sendOp(personOp());
      writePicture(server, privateCode);
      if (env.PB_URL) {
        const list = await myRooms(server, "tok_alice");
        assert.equal(roomOf(list, "MAIN").thumb, false, "no picture flag for MAIN in the account list");
        assert.equal(roomOf(list, privateCode).thumb, true);
        const mainThumb = await api(server, "/api/me/rooms/MAIN/thumb", { token: "tok_alice" });
        assert.deepEqual([mainThumb.status, mainThumb.body], [404, { error: "no_thumbnail" }]);
        const ownThumb = await api(server, `/api/me/rooms/${privateCode}/thumb`, { token: "tok_alice" });
        assert.equal(ownThumb.status, 200);
        assert.deepEqual(ownThumb.bytes, PICTURE);
      } else {
        const pic = await recentThumb(server, capOf(privateCode, member.connected));
        assert.equal(pic.status, 200);
        assert.deepEqual(pic.bytes, PICTURE);
      }
      await closeAll(clients);
    }
  } finally {
    await closeAll(clients);
    for (const server of servers) await server.stop();
    await accounts.close();
  }
});

test("11. A dormant room file over 1 MB that is not cached is never parsed for a device's key", async () => {
  let server = await startServer({});
  try {
    const code = freshCode("BG");
    const key = "legacy-key-0001";
    const history = Array.from({ length: 10000 }, (_, i) => ({ kind: "draw", strokeId: `s${i}`, opId: i + 1, points: [{ x: i % 800, y: 300, pressure: 0.5 }, { x: (i % 800) + 20, y: 320, pressure: 0.5 }], settings: SETTINGS }));
    // Written after boot, so the server has not read it.
    writeRoomFiles(server.dataDir, code, { meta: { audience: "kid_safe", history, mentionKeys: [["kid", key]], savedAt: Date.now() } });
    const size = readFileSync(joinPath(server.dataDir, ".rooms", `${code}.json`)).length;
    assert.ok(size > 2 * 1024 * 1024, `the file is ${size} bytes`);
    for (const cap of [{ code, name: "kid", key: "wrong-key" }, { code, name: "kid", key }]) {
      const answer = await recent(server, [cap]);
      assert.deepEqual(answer.body, { rooms: [] }, "absent, even with the right key: the file was not parsed");
      const ms = Number(answer.headers.get("x-compute-ms"));
      assert.ok(ms < 1, `answered in ${ms} ms`);
    }
    // Once the file is in the cache (every room file is read once at boot), the right key works.
    server = await restart(server, {});
    const answer = await recent(server, [{ code, name: "kid", key }]);
    assert.deepEqual(answer.body.rooms.map((room) => room.code), [code]);
    assert.deepEqual((await recent(server, [{ code, name: "kid", key: "wrong-key" }])).body, { rooms: [] });
  } finally {
    await server.stop();
  }
});

// ---- Fix round 1 -----------------------------------------------------------------------

test("12. Dormant rooms an account owns that are not boards (an unlisted studio, a public room it made) stay listed with no visit on record", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const server0 = await startServer(env);
  const { dataDir } = server0;
  await server0.stop({ keep: true });
  const board = freshCode("BE");
  const studio = freshCode("AE");
  const pub = freshCode("PE");
  const theirs = freshCode("TE");
  writeRoomFiles(dataDir, board, { meta: { audience: "friends", ownerProfileId: "evicted1", title: "My board", opCount: 2 } });
  writeRoomFiles(dataDir, studio, { meta: { audience: "artist_public", ownerProfileId: "evicted1", title: "My unlisted studio", gallery: { listed: false } } });
  writeRoomFiles(dataDir, pub, { meta: { audience: "kid_safe", ownerProfileId: "evicted1", title: "My public room" } });
  writeRoomFiles(dataDir, theirs, { meta: { audience: "kid_safe", ownerProfileId: "someoneelse", title: "Not mine" } });
  // No analytics record and no recent-rooms store for evicted1 (the import marker
  // is written so the boot does not look for one).
  mkdirSync(joinPath(dataDir, ".recent-rooms"), { recursive: true });
  writeFileSync(joinPath(dataDir, ".recent-rooms", ".imported"), "test\n");
  const server = await startServer(env, { dataDir });
  try {
    const list = await myRooms(server, "tok_evicted1");
    assert.deepEqual(codesOf(list).sort(), [board, studio, pub].sort());
    assert.deepEqual([roomOf(list, board).role, roomOf(list, board).board], ["owner", true]);
    assert.deepEqual([roomOf(list, studio).role, roomOf(list, studio).board, roomOf(list, studio).title], ["owner", false, "My unlisted studio"]);
    assert.deepEqual([roomOf(list, pub).role, roomOf(list, pub).board, roomOf(list, pub).thumb], ["owner", false, false]);
    assert.deepEqual(await myRooms(server, "tok_someoneelse").then(codesOf), [theirs]);
    // Removing an owned room from the list is still refused (it is deleted, not hidden).
    assert.equal((await api(server, `/api/me/rooms/${studio}`, { token: "tok_evicted1", method: "DELETE" })).body.error, "owned");
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test("13. Rate limits on the account routes are per account (list, board count and pictures each their own), under a per-address ceiling", async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url });
  try {
    // One account's 60 list requests a minute; the 61st is refused...
    for (let i = 0; i < 60; i += 1) assert.equal((await api(server, "/api/me/rooms", { token: "tok_kid01" })).status, 200, `list #${i + 1}`);
    assert.deepEqual(await api(server, "/api/me/rooms", { token: "tok_kid01" }).then((a) => [a.status, a.body]), [429, { error: "rate_limited" }]);
    // ...but its board count, its pictures, and every other account behind the
    // same address still answer.
    assert.equal((await api(server, "/api/me/boards", { token: "tok_kid01" })).status, 200, "the board pre-check has its own budget");
    for (let i = 0; i < 70; i += 1) {
      assert.equal((await api(server, "/api/me/rooms/NOSUCH1/thumb", { token: "tok_kid01" })).status, 404, `picture #${i + 1}`);
    }
    for (let kid = 2; kid <= 14; kid += 1) {
      const token = `tok_kid${String(kid).padStart(2, "0")}`;
      for (let i = 0; i < 5; i += 1) {
        const path = i === 0 ? "/api/me/rooms" : `/api/me/rooms/NOSUCH${i}/thumb`;
        const answer = await api(server, path, { token });
        assert.notEqual(answer.status, 429, `${token} ${path}: a class behind one address is not refused`);
      }
    }
    // Tokens that do not verify: 60 a minute per address, then the address waits
    // (the account service is not asked again).
    for (let i = 0; i < 60; i += 1) assert.equal((await api(server, "/api/me/rooms", { token: `bad-${i}` })).status, 401);
    assert.equal((await api(server, "/api/me/rooms", { token: "bad-last" })).status, 429);
    assert.equal((await api(server, "/api/me/rooms", { token: "tok_kid20" })).status, 429, "the whole address, while it waits");
    assert.equal((await api(server, "/api/me/rooms")).status, 401, "no token is still a plain sign-in answer");
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test("14. A dormant room's key pairs are read when a device asks (not kept from boot), and a changed file is read again", async () => {
  let server = await startServer({});
  try {
    const code = freshCode("LZ");
    writeRoomFiles(server.dataDir, code, { meta: { audience: "kid_safe", mentionKeys: [["kid", "lazy-key-0001"]] } });
    const codes = async (cap) => (await recent(server, [cap])).body.rooms.map((room) => room.code);
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0001" }), [code], "a file not read yet");
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0001" }), [code], "the remembered pairs");
    assert.deepEqual(await codes({ code, name: "kid", key: "wrong-key" }), []);
    // The room file changes (a new key for the name): the old pair stops working.
    await sleep(20);
    writeRoomFiles(server.dataDir, code, { meta: { audience: "kid_safe", mentionKeys: [["kid", "lazy-key-0002"]] } });
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0001" }), []);
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0002" }), [code]);
    // After a restart the boot has read every room file's meta, but not its pairs.
    server = await restart(server, {});
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0002" }), [code], "read on first ask after boot");
    assert.deepEqual(await codes({ code, name: "kid", key: "lazy-key-0001" }), []);
  } finally {
    await server.stop();
  }
});

// ---- Fix round 2: every board is listed; a reopened code is not a room you were in -----------

test("15. Every board is listed past the 30-room cap, and owned game rooms never push visited rooms out", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url, FREE_BOARD_LIMIT: "5", BOARD_LIMIT_TEST_PLAN: "1" };
  const server0 = await startServer(env);
  const { dataDir } = server0;
  await server0.stop({ keep: true });
  const now = Date.now();
  // keeper's 5 boards are older than everything else it touched; 32 rooms it owns
  // that are not boards (Messy Bots game rooms) are newer; 33 public rooms other
  // accounts made, visited newest of all.
  const boardCodes = Array.from({ length: 5 }, (_, i) => `KBRD${i}`);
  for (const [i, code] of boardCodes.entries()) {
    writeRoomFiles(dataDir, code, { meta: { audience: "friends", ownerProfileId: "keeper", opCount: 3, title: `Board ${i}`,
      createdAt: now - 6 * 86_400_000, savedAt: now - 5 * 86_400_000 - i } });
  }
  for (let i = 0; i < 32; i += 1) {
    writeRoomFiles(dataDir, `KGAM${i}`, { meta: { audience: "friends", ownerProfileId: "keeper", opCount: 2,
      botPrefs: { gameRoom: true }, createdAt: now - 7_200_000, savedAt: now - 3_600_000 - i } });
  }
  const visits = [];
  for (let i = 0; i < 33; i += 1) {
    writeRoomFiles(dataDir, `KPUB${i}`, { meta: { audience: "kid_safe", ownerProfileId: `maker${i}`, opCount: 1 } });
    visits.push([`KPUB${i}`, now - i * 100]);
  }
  seedStore(dataDir, "keeper", visits);
  const server = await startServer(env, { dataDir });
  try {
    const answer = await api(server, "/api/me/rooms", { token: "tok_keeper" });
    assert.equal(answer.status, 200);
    const { rooms, boards } = answer.body;
    const boardRows = rooms.filter((room) => room.role === "owner" && room.board);
    assert.deepEqual(boardRows.map((room) => room.code).sort(), boardCodes, "all 5 boards, though 62 rooms are newer");
    assert.deepEqual([boards.owned, boards.limit, boards.full], [5, 5, true]);
    assert.equal(boardRows.filter((room) => room.usesSlot).length, boards.owned, "My boards shows every board the counter counts");
    assert.equal(rooms.filter((room) => room.role === "owner" && !room.board).length, 30, "owned non-board rooms capped at 30");
    const visited = rooms.filter((room) => room.role === "visited");
    assert.equal(visited.length, 30, "30 visited rooms, not crowded out by the game rooms");
    assert.deepEqual(visited.map((room) => room.code), visits.slice(0, 30).map(([code]) => code), "the 30 newest visits");
    // Each board can be deleted from that list, and the count follows.
    const del = await api(server, `/api/me/boards/${boardCodes[4]}`, { token: "tok_keeper", method: "DELETE" });
    assert.deepEqual([del.status, del.body.owned, del.body.full], [200, 4, false]);
    const after = await api(server, "/api/me/rooms", { token: "tok_keeper" });
    assert.equal(after.body.rooms.filter((room) => room.board).length, 4);
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test("16. A board deleted and reopened at the same code by another account is not listed (or pictured) for its former members", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  let server = await startServer(env);
  const clients = [];
  try {
    const code = freshCode("RU");
    const kept = freshCode("RK");
    const { client: ann } = await join(server, clients, code, { token: "tok_ann", name: "ann" });
    ann.sendOp(personOp());
    await join(server, clients, code, { token: "tok_cat", name: "cat" });
    // A room cat was in that lives on (made by ann, reloaded from its file after a restart).
    const { client: annKept } = await join(server, clients, kept, { token: "tok_ann", name: "ann" });
    annKept.sendOp(personOp());
    await join(server, clients, kept, { token: "tok_cat", name: "cat" });
    await sleep(100);
    await closeAll(clients);
    assert.deepEqual(codesOf(await myRooms(server, "tok_cat")).sort(), [code, kept].sort());
    server = await restart(server, env);
    assert.deepEqual(codesOf(await myRooms(server, "tok_cat")).sort(), [code, kept].sort(), "dormant after a restart");
    await join(server, clients, kept, { token: "tok_ann", name: "ann" }); // live again, loaded from its file
    assert.deepEqual(codesOf(await myRooms(server, "tok_cat")).sort(), [code, kept].sort(), "a room reloaded from its file is the same room");
    await closeAll(clients);

    const del = await api(server, `/api/me/boards/${code}`, { token: "tok_ann", method: "DELETE" });
    assert.equal(del.status, 200);
    await sleep(20);
    // bob opens the same code (an old invite link) and owns the new board.
    const { client: bob } = await join(server, clients, code, { token: "tok_bob", name: "bob" });
    bob.sendOp(personOp());
    writePicture(server, code);
    const bobs = await myRooms(server, "tok_bob");
    assert.deepEqual([roomOf(bobs, code)?.role, roomOf(bobs, code)?.thumb], ["owner", true]);
    for (const token of ["tok_cat", "tok_ann"]) {
      assert.deepEqual(codesOf(await myRooms(server, token)), [kept], `${token} does not list bob's room`);
      const thumb = await api(server, `/api/me/rooms/${code}/thumb`, { token });
      assert.deepEqual([thumb.status, thumb.body], [404, { error: "not_found" }], `${token} gets no picture`);
    }
    await closeAll(clients);
    await server.stop({ keep: true });
    const saved = JSON.parse(readFileSync(storeFile(server, "cat"), "utf8"));
    assert.deepEqual(saved.rooms.map(([c]) => c), [kept], "the stale visit is forgotten");
    server = await startServer(env, { dataDir: server.dataDir });
    // A new visit by cat to bob's room lists it again, as a room cat was in.
    await join(server, clients, code, { token: "tok_cat", name: "cat" });
    assert.equal(roomOf(await myRooms(server, "tok_cat"), code)?.role, "visited");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- Focus round 1: rooms you own never use the visit store; the sweep keeps film parts ------

test("17. After a restart, the idle sweep's rebuild keeps a live film's dormant parts listed, as the boot build does", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url, AUTO_CLOSE: "on", AUTO_CLOSE_SWEEP_MS: "200" };
  const server0 = await startServer({ PB_URL: accounts.url });
  const { dataDir } = server0;
  await server0.stop({ keep: true });
  const now = Date.now();
  const film = "0123456789abcdef";
  const parts = ["FLMPRT1", "FLMPRT2", "FLMPRT3"];
  for (const [i, code] of parts.entries()) {
    writeRoomFiles(dataDir, code, { meta: { audience: "friends", ownerProfileId: "director", opCount: 2, productionId: film,
      animation: true, title: `Part ${i + 1}`, createdAt: now - 3_600_000, savedAt: now - 60_000 } });
  }
  mkdirSync(joinPath(dataDir, ".productions"), { recursive: true });
  writeFileSync(joinPath(dataDir, ".productions", `${film}.json`), JSON.stringify({ id: film, title: "Our Movie", segments: parts, createdAt: now - 3_600_000 }));
  // A featured room's file is never swept either; it stays in the index too.
  writeRoomFiles(dataDir, "DOODLE", { meta: { audience: "kid_safe", opCount: 1 } });
  const server = await startServer(env, { dataDir });
  try {
    await sleep(1000); // several sweeps (every 200 ms), each rebuilding the board index
    const list = await myRooms(server, "tok_director");
    assert.deepEqual(codesOf(list.filter((room) => room.role === "owner")).sort(), parts, "every part, after the sweeps");
    for (const code of parts) assert.equal(existsSync(joinPath(dataDir, ".rooms", `${code}.json`)), true, `${code} is kept by the sweep`);
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test("18. 25 Messy Bots games and 10 new boards after visiting a friend's room: the friend's room stays listed and in the store", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url }; // the production default: the free limit is off
  const server = await startServer(env);
  const clients = [];
  try {
    const friends = freshCode("FV");
    const { client: friend } = await join(server, clients, friends, { token: "tok_maker", name: "maker" });
    friend.sendOp(personOp());
    await join(server, clients, friends, { token: "tok_gamer", name: "gamer" });
    await closeAll(clients);
    const games = [];
    for (let i = 0; i < 25; i += 1) {
      const userKey = `gamer-device-key-${Math.floor(i / 6)}`; // 6 game rooms per device per 10 minutes
      const opened = await api(server, "/api/bots/messy-room", { method: "POST", body: { userKey } });
      assert.equal(opened.status, 200, `game ${i + 1}: ${JSON.stringify(opened.body)}`);
      const { connected } = await join(server, clients, opened.body.code, { token: "tok_gamer", name: "gamer", userKey });
      assert.equal(connected.isOwner, true, "a signed-in player owns the game room");
      games.push(opened.body.code);
      await closeAll(clients);
    }
    const boards = [];
    for (let i = 0; i < 10; i += 1) {
      const code = freshCode("GB");
      const { client } = await join(server, clients, code, { token: "tok_gamer", name: "gamer" });
      client.sendOp(personOp());
      boards.push(code);
      await sleep(30);
      await closeAll(clients);
    }
    const list = await myRooms(server, "tok_gamer");
    assert.equal(roomOf(list, friends)?.role, "visited", "the friend's room is still listed after 35 rooms of its own");
    assert.ok(roomOf(list, friends).lastVisit > 0);
    assert.deepEqual(codesOf(list.filter((room) => room.board)).sort(), [...boards].sort(), "every new board is listed");
    assert.equal(list.filter((room) => room.role === "owner" && !room.board).length, 25, "every game room is listed");
    assert.ok(roomOf(list, boards[9]).lastVisit > 0, "an owned room keeps its \"You were here\" time");
    await server.stop({ keep: true });
    const saved = JSON.parse(readFileSync(storeFile(server, "gamer"), "utf8"));
    assert.deepEqual(saved.rooms.map(([code]) => code), [friends], "the visit bucket holds only the room it visited");
    assert.equal(saved.own.length, 30, "its own rooms fill their own bucket of 30");
    assert.equal(saved.own[0][0], boards[9], "newest first");
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

test("18a. A store written before owned rooms had their own bucket: reading the list moves them over, so new visits keep the old ones", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  const server0 = await startServer(env);
  const { dataDir } = server0;
  await server0.stop({ keep: true });
  const now = Date.now();
  // healer's old store: 29 of its own boards, newest, and one friend's room, oldest.
  const own = Array.from({ length: 29 }, (_, i) => `HOWN${String(i).padStart(2, "0")}`);
  for (const code of own) {
    writeRoomFiles(dataDir, code, { meta: { audience: "friends", ownerProfileId: "healer", opCount: 2, createdAt: now - 86_400_000 } });
  }
  writeRoomFiles(dataDir, "HFRIEND", { meta: { audience: "friends", ownerProfileId: "someone", opCount: 2, createdAt: now - 86_400_000 } });
  seedStore(dataDir, "healer", [...own.map((code, i) => [code, now - 1000 - i]), ["HFRIEND", now - 600_000]]);
  const server = await startServer(env, { dataDir });
  const clients = [];
  try {
    assert.equal(roomOf(await myRooms(server, "tok_healer"), "HFRIEND")?.role, "visited");
    // Five more rooms of other accounts: before, the 31st to 35th visit pushed the friend's room out for good.
    for (let i = 0; i < 5; i += 1) {
      const code = freshCode("HV");
      const { client } = await join(server, clients, code, { token: `tok_other${i}`, name: "other" });
      client.sendOp(personOp());
      await join(server, clients, code, { token: "tok_healer", name: "healer" });
      await closeAll(clients);
    }
    await sleep(10_200); // past the 10 s list cache
    const list = await myRooms(server, "tok_healer");
    assert.equal(roomOf(list, "HFRIEND")?.role, "visited", "the oldest visit is still there");
    assert.equal(list.filter((room) => room.role === "visited").length, 6);
    assert.equal(list.filter((room) => room.board).length, 29);
    assert.ok(roomOf(list, own[0]).lastVisit > 0, "a moved entry keeps its visit time");
    await server.stop({ keep: true });
    const saved = JSON.parse(readFileSync(storeFile(server, "healer"), "utf8"));
    assert.equal(saved.rooms.length, 6);
    assert.deepEqual(saved.own.map(([code]) => code).sort(), [...own].sort());
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});
