// Saved boards against a real server: the board index, the free-plan limit,
// and an owner deleting a board (docs/specs/site.md 10.2).
//
//   node --test test/boards.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR under the OS temp folder and every paid or outside service switched
// off (test/harness/botsServer.mjs). Accounts come from the mock PocketBase
// (tokens "tok_<id>"). Never point this at a live site.
//
// The items are numbered as in the spec's test plan.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adminFetch, freshCode, scratchDataDir, sleep, startServer, storedOp, watchRoom, writeRoomFiles } from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";
import { makePngDataUrl } from "./harness/syntheticPng.mjs";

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

// Knock on a room's door and report the first thing the server says.
async function knock(server, clients, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, name: opts.name || room, ...opts });
  clients.push(client);
  client.connect({ timeoutMs: 6000 }).catch(() => { /* a refusal is read from the mailbox below */ });
  const answer = await client.waitFor(
    (message) => ["connected", "room_blocked", "signin_required", "blocked", "room_full", "kicked"].includes(message.type),
    { timeoutMs: 6000, label: `an answer at the door of ${room}` },
  );
  if (answer.type === "connected") {
    await client.waitFor((message) => message.type === "history", { timeoutMs: 8000, label: `history of ${room}` });
  }
  return { client, answer };
}

// Open a new board as this account: admitted, and its owner.
async function newBoard(server, clients, token, code = freshCode("BD")) {
  const { client, answer } = await knock(server, clients, code, { token });
  assert.equal(answer.type, "connected", `${token} opens ${code}`);
  assert.equal(answer.isOwner, true, `${token} owns ${code}`);
  return { client, code };
}

const roomFileOf = (server, code) => join(server.dataDir, ".rooms", `${code}.json`);
const readMeta = (server, code) => JSON.parse(readFileSync(roomFileOf(server, code), "utf8"));

// Every "[boards] index built: N boards" line this server printed.
function indexBuilds(server) {
  return [...server.output().matchAll(/\[boards\] index built: (\d+) boards, \d+ ms/g)].map((match) => Number(match[1]));
}

async function closeAll(clients) {
  await Promise.all(clients.splice(0).map((client) => client.close()));
}

// Stop a server, keep its data, and start a new one on the same folder.
async function restart(server, env) {
  const { dataDir } = server;
  await server.stop({ keep: true });
  return startServer(env, { dataDir });
}

// POST /api/bots/messy-room as the page sends it: the device key in the body, no token.
async function openMessyRoom(server, userKey) {
  const response = await fetch(`${server.base}/api/bots/messy-room`, {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userKey }),
  });
  assert.equal(response.status, 200, "messy room opened");
  return (await response.json()).code;
}

// Play Messy Bots signed in: the maker's device opens the room, then joins with its token.
async function playMessyBots(server, clients, token, userKey) {
  const code = await openMessyRoom(server, userKey);
  const { answer } = await knock(server, clients, code, { token, userKey });
  assert.equal(answer.type, "connected", `${token} joins the Messy Bots room`);
  assert.equal(answer.isOwner, true, "a signed-in player owns the game room (today's rule)");
  return code;
}

// A frozen-evidence image flag in a room, as an elected watcher sends it.
async function flagWithEvidence(server, client, code) {
  client.watcherAck(true);
  await client.waitFor((message) => message.type === "watcher_role" && message.active === true, { label: "the watcher role" });
  client.sendOp(personOp());
  client.flag({
    kind: "image",
    score: 0.97,
    sinceOpId: 0,
    toOpId: 999,
    evidence: { image: makePngDataUrl(32, 20, [210, 40, 40]), w: 32, h: 20, model: "test" },
  });
  let report = null;
  await until(async () => {
    const reports = (await (await adminFetch(server, "/api/admin/reports")).json()).reports;
    report = reports.find((entry) => entry.room === code && entry.evidence && entry.evidence.file) || null;
    return Boolean(report);
  }, { label: `a report with evidence for ${code}` });
  assert.equal(existsSync(join(server.dataDir, ".evidence", report.evidence.file)), true, "the evidence file is on disk");
  return report;
}

async function reportById(server, id) {
  const reports = (await (await adminFetch(server, "/api/admin/reports")).json()).reports;
  return reports.find((entry) => entry.id === id);
}

// ---- 10. Restart -------------------------------------------------------------------------

test("10. Restart: the index is rebuilt from the room files once, with the same count", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  let server = await startServer(env);
  const clients = [];
  try {
    assert.deepEqual(indexBuilds(server), [0], "an empty server logs one build of 0 boards");
    await newBoard(server, clients, "tok_alice");
    await newBoard(server, clients, "tok_alice");
    await newBoard(server, clients, "tok_bob");
    // Not boards: a public room (never claimed at the door) and a room a guest is refused from.
    const hall = await knock(server, clients, "MAIN", { token: "tok_alice" });
    assert.equal(hall.answer.isOwner, false);
    const guest = await knock(server, clients, freshCode("GU"), {});
    assert.equal(guest.answer.type, "signin_required");
    const off = { limit: null, enforced: false, full: false, plan: "free" };
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_alice" })).body, { owned: 2, ...off });
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_bob" })).body, { owned: 1, ...off });
    await closeAll(clients);

    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [3], "one build after the restart, 3 boards");
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_alice" })).body, { owned: 2, ...off }, "same count after the restart");
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_bob" })).body, { owned: 1, ...off });
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- 7a. Messy Bots games are never boards ---------------------------------------------

test("7a. Messy Bots: a signed-in player owns both game rooms, neither is a board, before or after a restart", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  let server = await startServer(env);
  const clients = [];
  try {
    const device = "device-key-of-alice-0001";
    const games = [await playMessyBots(server, clients, "tok_alice", device), await playMessyBots(server, clients, "tok_alice", device)];
    for (const code of games) {
      await until(() => existsSync(roomFileOf(server, code)) && readMeta(server, code).ownerProfileId === "alice"
        && readMeta(server, code).botPrefs.soloKey === null, { label: `${code} saved as alice's, no solo key` });
      const meta = readMeta(server, code);
      assert.deepEqual([meta.botPrefs.gameRoom, meta.botPrefs.soloKey, meta.audience], [true, null, "friends"]);
    }
    assert.equal((await api(server, "/api/me/boards", { token: "tok_alice" })).body.owned, 0, "no boards while the games are live");
    await closeAll(clients);
    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [0], "two owned game rooms, zero boards after a restart");
    assert.equal((await api(server, "/api/me/boards", { token: "tok_alice" })).body.owned, 0, "and none after the restart");

    // The next real board is a board.
    await newBoard(server, clients, "tok_alice");
    await closeAll(clients);
    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [1]);
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- closeRoom callers keep their behaviour ------------------------------------------------

test("admin delete still drops a board's frozen evidence and forgets the board", async () => {
  const accounts = await startMockPocketbase();
  const env = { PB_URL: accounts.url };
  let server = await startServer(env);
  const clients = [];
  try {
    const { client, code } = await newBoard(server, clients, "tok_alice");
    const report = await flagWithEvidence(server, client, code);
    await closeAll(clients);
    const deleted = await adminFetch(server, `/api/admin/rooms/${code}/delete`, { method: "POST" });
    assert.equal(deleted.status, 200);
    assert.equal(existsSync(roomFileOf(server, code)), false, "the room file is gone");
    assert.equal(existsSync(join(server.dataDir, ".evidence", report.evidence.file)), false, "admin delete drops the evidence file");
    const after = await reportById(server, report.id);
    assert.equal(after.evidence.file, null);
    assert.equal(after.evidence.dropped, "room-closed");
    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [0]);
  } finally {
    await closeAll(clients);
    await server.stop();
    await accounts.close();
  }
});

// ---- The limit (step 5) ---------------------------------------------------------------------
// FREE_BOARD_LIMIT=2, JAM_PASS_BOARD_LIMIT=3. BOARD_LIMIT_TEST_PLAN=1 (read only
// under NODE_ENV=test) stands in for the Jam Pass catalog: a test must never set
// real-looking Stripe keys, or billing maintenance would call Stripe.
const LIMITS = { FREE_BOARD_LIMIT: "2", JAM_PASS_BOARD_LIMIT: "3", BOARD_LIMIT_TEST_PLAN: "1" };
const HOUR = 60 * 60 * 1000;

function assertBoardLimit(knocked, { owned, limit, plan }, label) {
  assert.deepEqual(knocked.answer, { type: "room_blocked", reason: "board_limit", owned, limit, plan }, label);
}

async function closedWith(client) {
  await until(() => client.closed, { label: "the refused socket to close" });
  return client.closeInfo;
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
  let json = null;
  try { json = await response.json(); } catch { json = null; }
  return { status: response.status, body: json };
}

async function withAccounts(env, run, options = {}) {
  const accounts = await startMockPocketbase();
  const fullEnv = { PB_URL: accounts.url, ...env };
  const box = { server: await startServer(fullEnv, options) };
  const clients = [];
  try {
    await run({ box, clients, env: fullEnv, accounts });
  } finally {
    await closeAll(clients);
    await box.server.stop();
    await accounts.close();
  }
}

test("1. A free account mints 2 boards; its 3rd new code is refused with board_limit and nothing is saved", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    await newBoard(server, clients, "tok_alice");
    await newBoard(server, clients, "tok_alice");
    const code = freshCode("NO");
    const third = await knock(server, clients, code, { token: "tok_alice" });
    assertBoardLimit(third, { owned: 2, limit: 2, plan: "free" }, "the third board is refused");
    assert.deepEqual(await closedWith(third.client), { code: 1008, reason: "board limit" });
    assert.equal(third.client.all("history").length, 0, "no picture is sent");
    await sleep(300);
    assert.equal(existsSync(roomFileOf(server, code)), false, "a refused board writes no room file");
    // Someone else's limit is their own.
    await newBoard(server, clients, "tok_bob");
    // A public room is never a board: a full account still paints in MAIN.
    const hall = await knock(server, clients, "MAIN", { token: "tok_alice" });
    assert.equal(hall.answer.type, "connected");
  });
});


test("2. At the limit: a friend's board admits as a guest; an unowned room with art admits without claiming", async () => {
  // An unowned private room with art in it, the way an older server left it.
  const dataDir = scratchDataDir();
  writeRoomFiles(dataDir, "ARTROOM1", {
    meta: { audience: "friends", ownerProfileId: null, opCount: 1, title: "Old mural" },
    base: [storedOp(1, "u_old", "old-stroke")],
  });
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    await newBoard(server, clients, "tok_alice");
    await newBoard(server, clients, "tok_alice");
    const { code: bobsBoard } = await newBoard(server, clients, "tok_bob");
    const visit = await knock(server, clients, bobsBoard, { token: "tok_alice" });
    assert.equal(visit.answer.type, "connected", "a full account visits a friend's board");
    assert.equal(visit.answer.isOwner, false);

    const art = await knock(server, clients, "ARTROOM1", { token: "tok_alice" });
    assert.equal(art.answer.type, "connected", "a room with art is never refused");
    assert.equal(art.answer.isOwner, false, "but a full account does not claim it");
    assert.equal(art.client.last("history").ops.length, 1);
    await art.client.close();
    await sleep(200);
    assert.equal(readMeta(server, "ARTROOM1").ownerProfileId, null, "still unowned on disk");

    // A later account under its limit claims it, as today.
    const carol = await knock(server, clients, "ARTROOM1", { token: "tok_carol" });
    assert.equal(carol.answer.isOwner, true);
    // A full account trying a brand-new code is still refused (alice's count did not change).
    assertBoardLimit(await knock(server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" });
  }, { dataDir });
});

test("3. Two new codes opened at once at one under the limit: exactly one is minted", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    await newBoard(server, clients, "tok_alice");
    const codes = [freshCode("RA"), freshCode("RB")];
    const answers = await Promise.all(codes.map((code) => knock(server, clients, code, { token: "tok_alice" })));
    const minted = answers.filter((entry) => entry.answer.type === "connected" && entry.answer.isOwner === true);
    const refused = answers.filter((entry) => entry.answer.type === "room_blocked" && entry.answer.reason === "board_limit");
    assert.equal(minted.length, 1, "one board minted");
    assert.equal(refused.length, 1, "the other refused");
    assert.deepEqual([refused[0].answer.owned, refused[0].answer.limit], [2, 2]);
  });
});

test("5. POST /api/rooms {audience:'friends'}: owned and counted under the limit, 409 board_limit at it", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    const made = [];
    for (let i = 0; i < 2; i += 1) {
      const created = await api(server, "/api/rooms", { token: "tok_alice", method: "POST", body: { audience: "friends" } });
      assert.equal(created.status, 200, `private room ${i + 1}`);
      made.push(created.body.code);
    }
    const full = await api(server, "/api/rooms", { token: "tok_alice", method: "POST", body: { audience: "friends", mode: "storybook" } });
    assert.deepEqual([full.status, full.body], [409, { error: "board_limit", owned: 2, limit: 2, plan: "free" }]);
    // Both made rooms are alice's boards: the door agrees she is full.
    assertBoardLimit(await knock(server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" });
    const own = await knock(server, clients, made[0], { token: "tok_alice" });
    assert.equal(own.answer.isOwner, true);
    // A public room is not a board: a full account can still make one.
    const open = await api(server, "/api/rooms", { token: "tok_alice", method: "POST", body: { audience: "kid_safe", listed: false } });
    assert.equal(open.status, 200);
    // Signed out: the existing answer.
    const guest = await api(server, "/api/rooms", { method: "POST", body: { audience: "friends" } });
    assert.equal(guest.status, 401);
  });
});

test("6. fork_private from a public room: fork_ready and counted under the limit, fork_denied board_limit at it", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    await newBoard(server, clients, "tok_alice");
    const hall = await knock(server, clients, "MAIN", { token: "tok_alice" });
    assert.equal(hall.answer.type, "connected");
    hall.client.sendOp(personOp());
    await sleep(150);
    hall.client.send({ type: "fork_private" });
    const ready = await hall.client.waitFor((message) => message.type === "fork_ready" || message.type === "fork_denied", { label: "the first fork" });
    assert.equal(ready.type, "fork_ready", JSON.stringify(ready));
    const copy = await knock(server, clients, ready.code, { token: "tok_alice" });
    assert.equal(copy.answer.isOwner, true, "the copy is alice's");
    hall.client.send({ type: "fork_private" });
    const denied = await hall.client.waitFor((message) => message.type === "fork_denied", { label: "the second fork" });
    assert.equal(denied.reason, "board_limit");
    assert.equal(denied.limit, 2, "the refusal carries the limit for the toast");
    assert.equal(denied.plan, "free");
    assertBoardLimit(await knock(server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" });
  });
});

// Become friends through /api/friends (Connect's messages and handles stay off) and return the pair room.
async function makeFriends(server, a, b) {
  for (const [token, name] of [[a, "Blue"], [b, "Peach"]]) {
    const named = await api(server, "/api/friends/profile", { token, method: "POST", body: { name } });
    assert.equal(named.status, 200, `${token} picks a friends name`);
  }
  const aCode = (await api(server, "/api/friends", { token: a })).body.self.code;
  const bCode = (await api(server, "/api/friends", { token: b })).body.self.code;
  assert.equal((await api(server, "/api/friends/request", { token: b, method: "POST", body: { code: aCode } })).status, 200);
  const accepted = await api(server, "/api/friends/accept", { token: a, method: "POST", body: { code: bCode } });
  assert.equal(accepted.status, 200);
  return accepted.body.friends[0].roomCode;
}

test("7. A friend-pair room and a solo Messy Bots room never count and are never refused, even when full", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    await newBoard(server, clients, "tok_alice");
    await newBoard(server, clients, "tok_alice");
    const pairRoom = await makeFriends(server, "tok_alice", "tok_bob");
    const pair = await knock(server, clients, pairRoom, { token: "tok_alice" });
    assert.equal(pair.answer.type, "connected", "a full account opens the friend room");
    assert.equal(pair.answer.isOwner, true, "and is its first-arrival owner, as today");
    // The solo game room: the maker's device opens it, the maker joins signed in.
    const game = await playMessyBots(server, clients, "tok_alice", "device-key-of-alice-0002");
    assert.equal(typeof game, "string");
    // Neither used a slot.
    assertBoardLimit(await knock(server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" });
  });
});

test("7a. Messy Bots under the limit: two games, then two real boards are still admitted, also after a restart", async () => {
  await withAccounts(LIMITS, async ({ box, clients, env }) => {
    const device = "device-key-of-alice-0003";
    await playMessyBots(box.server, clients, "tok_alice", device);
    await playMessyBots(box.server, clients, "tok_alice", device);
    await closeAll(clients);
    box.server = await restart(box.server, env);
    assert.deepEqual(indexBuilds(box.server), [0]);
    await newBoard(box.server, clients, "tok_alice");
    await newBoard(box.server, clients, "tok_alice");
    assertBoardLimit(await knock(box.server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" });
  });
});

test("7b. Empty boards count at once, stop counting a day after they were made, and count again once drawn on", async () => {
  await withAccounts(LIMITS, async ({ box, clients, env }) => {
    const { code: empty1 } = await newBoard(box.server, clients, "tok_alice");
    await newBoard(box.server, clients, "tok_alice");
    assertBoardLimit(await knock(box.server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" },
      "a second empty board fills a limit of 2");
    await closeAll(clients);

    // 25 hours later (the board module's clock only).
    box.server = await restart(box.server, { ...env, BOARDS_TEST_NOW_OFFSET_MS: String(25 * HOUR) });
    const fresh = await newBoard(box.server, clients, "tok_alice");
    fresh.client.sendOp(personOp()); // a board with art always counts
    await sleep(150);
    const back = await knock(box.server, clients, empty1, { token: "tok_alice" });
    assert.equal(back.answer.isOwner, true, "the old empty board is still alice's");
    back.client.sendOp(personOp());
    await sleep(150);
    assertBoardLimit(await knock(box.server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" },
      "one stroke in the old empty board makes it count again");
  });
});

function seedJamPass(dataDir, profileIds) {
  const paidThrough = Math.floor(Date.now() / 1000) + 86400;
  const records = {};
  for (const id of profileIds) {
    records[id] = { profileId: id, status: "active", priceId: "price_test_monthly", quantity: 1, familyProductValid: true, paidThrough };
  }
  writeFileSync(join(dataDir, ".billing.json"), JSON.stringify({ version: 2, records }));
}

test("8. A Jam Pass holder keeps 3; after the pass lapses every board stays and works, and a 4th is refused", async () => {
  const dataDir = scratchDataDir();
  seedJamPass(dataDir, ["pass"]);
  await withAccounts(LIMITS, async ({ box, clients, env }) => {
    const boardsMade = [];
    for (let i = 0; i < 3; i += 1) boardsMade.push((await newBoard(box.server, clients, "tok_pass")).code);
    assertBoardLimit(await knock(box.server, clients, freshCode("NO"), { token: "tok_pass" }), { owned: 3, limit: 3, plan: "jam_pass" });
    await closeAll(clients);

    // The pass lapses: its record is gone.
    await box.server.stop({ keep: true });
    writeFileSync(join(dataDir, ".billing.json"), JSON.stringify({ version: 2, records: {} }));
    box.server = await startServer(env, { dataDir });
    assert.deepEqual(indexBuilds(box.server), [3], "all three boards are still there");
    for (const code of boardsMade) {
      const own = await knock(box.server, clients, code, { token: "tok_pass" });
      assert.equal(own.answer.type, "connected", `${code} still opens`);
      assert.equal(own.answer.isOwner, true);
      own.client.sendOp(personOp());
      await sleep(120);
      const look = await knock(box.server, clients, code, { token: "tok_bob" });
      assert.equal(look.client.last("history").ops.length >= 1, true, `${code}: the new stroke is on the board`);
    }
    assertBoardLimit(await knock(box.server, clients, freshCode("NO"), { token: "tok_pass" }), { owned: 3, limit: 2, plan: "free" },
      "a lapsed holder over the free limit cannot start a 4th");
  }, { dataDir });
});

test("9. Without accounts: no limit, no boards in the billing config; with accounts but no catalog: no limit either", async () => {
  let server = await startServer({ PB_URL: "", ...LIMITS });
  const clients = [];
  try {
    for (let i = 0; i < 3; i += 1) {
      const room = await knock(server, clients, freshCode("GU"), {});
      assert.equal(room.answer.type, "connected", `guest private room ${i + 1}`);
      assert.equal(room.answer.isOwner, false);
      const made = await api(server, "/api/rooms", { method: "POST", body: { audience: "friends" } });
      assert.equal(made.status, 200);
    }
    const config = await api(server, "/api/billing/config");
    assert.equal(config.status, 200);
    assert.equal(config.body.boards, null);
    assert.equal(config.body.configured, false);
    assert.deepEqual(indexBuilds(server), [0]);
    assert.equal((await api(server, "/api/me/boards")).status, 401);
    assert.equal((await api(server, "/api/me/boards", { token: "tok_alice" })).status, 401, "no account service: no account");
    assert.equal((await api(server, "/api/me/boards/ABC123", { token: "tok_alice", method: "DELETE" })).status, 401);
  } finally {
    await closeAll(clients);
    await server.stop();
  }

  // Accounts, but no Jam Pass catalog (and no test stand-in): the limit is off.
  await withAccounts({ FREE_BOARD_LIMIT: "2", JAM_PASS_BOARD_LIMIT: "3" }, async ({ box, clients: inner }) => {
    for (let i = 0; i < 3; i += 1) await newBoard(box.server, inner, "tok_alice");
    const created = await api(box.server, "/api/rooms", { token: "tok_alice", method: "POST", body: { audience: "friends" } });
    assert.equal(created.status, 200);
    assert.equal((await api(box.server, "/api/billing/config")).body.boards, null);
  });
  // The limit is on with the stand-in: the billing config names both numbers.
  await withAccounts(LIMITS, async ({ box }) => {
    assert.deepEqual((await api(box.server, "/api/billing/config")).body.boards, { free: 2, pass: 3 });
  });
});

// ---- Owner delete and the quota route (step 6) ------------------------------------------------

test("4. GET /api/me/boards; DELETE by a non-owner 404, while occupied 409, by the owner frees a slot", async () => {
  await withAccounts(LIMITS, async ({ box, clients, env }) => {
    let server = box.server;
    assert.equal((await api(server, "/api/me/boards")).status, 401, "signed out");
    assert.equal((await api(server, "/api/me/boards", { token: "not-a-token" })).status, 401, "a bad token");
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_alice" })).body,
      { owned: 0, limit: 2, enforced: true, full: false, plan: "free" });
    const first = await newBoard(server, clients, "tok_alice");
    const second = await newBoard(server, clients, "tok_alice");
    first.client.sendOp(personOp());
    const quota = await api(server, "/api/me/boards", { token: "tok_alice" });
    assert.deepEqual([quota.status, quota.body], [200, { owned: 2, limit: 2, enforced: true, full: true, plan: "free" }]);
    assert.match(String((await fetch(`${server.base}/api/me/boards`, { headers: { authorization: "Bearer tok_alice" } })).headers.get("cache-control")), /no-store/);

    // Not yours, not a board, not there: one answer.
    const del = (token, code) => api(server, `/api/me/boards/${code}`, { token, method: "DELETE" });
    assert.deepEqual(await del("tok_bob", first.code), { status: 404, body: { error: "not_found" } }, "someone else's board");
    assert.deepEqual(await del("tok_alice", "NOSUCH1"), { status: 404, body: { error: "not_found" } }, "a code that does not exist");
    assert.deepEqual(await del("tok_alice", "MAIN"), { status: 404, body: { error: "not_found" } }, "a public room");
    const game = await playMessyBots(server, clients, "tok_alice", "device-key-of-alice-0004");
    assert.deepEqual(await del("tok_alice", game), { status: 404, body: { error: "not_found" } }, "an owned game room is not a board");
    assert.equal((await api(server, `/api/me/boards/${first.code}`, { method: "DELETE" })).status, 401, "signed out");

    // Occupied: refused, nothing changes.
    assert.deepEqual(await del("tok_alice", first.code), { status: 409, body: { error: "in_use" } });
    assert.equal(first.client.closed, false, "nobody is thrown out");

    // Empty: deleted, and the slot is free.
    await first.client.close();
    await until(async () => (await del("tok_alice", first.code)).status === 200, { label: "the delete once the board is empty" });
    assert.equal(existsSync(roomFileOf(server, first.code)), false, "the room file is gone");
    assert.deepEqual((await api(server, "/api/me/boards", { token: "tok_alice" })).body,
      { owned: 1, limit: 2, enforced: true, full: false, plan: "free" });
    assert.deepEqual(await del("tok_alice", first.code), { status: 404, body: { error: "not_found" } }, "deleting twice");
    await newBoard(server, clients, "tok_alice"); // the freed slot is usable

    // A dormant board (after a restart) can be deleted too.
    await closeAll(clients);
    server = box.server = await restart(server, env);
    const dormant = await del("tok_alice", second.code);
    assert.equal(dormant.status, 200);
    assert.deepEqual(dormant.body, { ok: true, owned: 1, limit: 2, enforced: true, full: false, plan: "free" });
    assert.equal(existsSync(roomFileOf(server, second.code)), false);

    // 20 deletes per 10 minutes per account.
    let last = null;
    for (let i = 0; i < 21; i += 1) last = await del("tok_carol", `NOPE${i}`);
    assert.deepEqual(last, { status: 429, body: { error: "rate_limited" } });
  });
});

test("7c. A board a moderator is watching, or that an open report names, cannot be deleted until that is over", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    const { client, code } = await newBoard(server, clients, "tok_alice");
    client.sendOp(personOp());
    await sleep(150);
    await client.close();
    const del = () => api(server, `/api/me/boards/${code}`, { token: "tok_alice", method: "DELETE" });

    // An open report naming the board.
    const filed = await api(server, "/api/report", { method: "POST", body: { room: code, reason: "please look at this", reporterName: "a friend" } });
    assert.equal(filed.status, 200);
    await until(async () => (await del()).body?.error === "busy", { label: "busy once the owner has left" });
    assert.deepEqual(await del(), { status: 409, body: { error: "busy" } }, "an open report blocks the delete, with no reason given");
    const report = (await (await adminFetch(server, "/api/admin/reports")).json()).reports.find((entry) => entry.room === code);
    assert.equal((await adminFetch(server, `/api/admin/reports/${report.id}/resolve`, { method: "POST" })).status, 200);

    // A moderator watching it.
    const moderator = await watchRoom(server, clients, code);
    assert.deepEqual(await del(), { status: 409, body: { error: "busy" } }, "a moderator is looking");
    await sleep(200);
    assert.equal(moderator.closed, false, "the moderator's socket stays open");
    assert.equal(moderator.all("room_closed").length, 0);
    assert.equal((await api(server, "/api/me/boards", { token: "tok_alice" })).body.owned, 1, "the board is still there");
    await moderator.close();

    // Then it goes.
    await until(async () => (await del()).status === 200, { label: "the delete once nobody is looking" });
    assert.equal(existsSync(roomFileOf(server, code)), false);
    const still = (await (await adminFetch(server, "/api/admin/reports")).json()).reports.find((entry) => entry.id === report.id);
    assert.equal(still.status, "resolved", "the report itself stays");
  });
});

test("11. Deleting a board keeps its flag evidence and its chat audit log", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    const { client, code } = await newBoard(server, clients, "tok_alice");
    const report = await flagWithEvidence(server, client, code);
    client.sendChat("we drew a castle");
    const chatLog = join(server.dataDir, ".chatlog", `${code}.jsonl`);
    await until(() => existsSync(chatLog), { label: "the chat audit line" });
    await client.close();
    const del = () => api(server, `/api/me/boards/${code}`, { token: "tok_alice", method: "DELETE" });
    await until(async () => (await del()).body?.error === "busy", { label: "busy once the owner has left" });
    assert.deepEqual(await del(), { status: 409, body: { error: "busy" } }, "the flag's report is open");
    assert.equal((await adminFetch(server, `/api/admin/reports/${report.id}/resolve`, { method: "POST" })).status, 200);
    const done = await del();
    assert.equal(done.status, 200);
    assert.equal(existsSync(roomFileOf(server, code)), false, "the board is gone");
    assert.equal(existsSync(join(server.dataDir, ".evidence", report.evidence.file)), true, "the evidence file stays");
    const after = await reportById(server, report.id);
    assert.equal(after.evidence.file, report.evidence.file, "the report still points at it");
    assert.equal(after.evidence.dropped, undefined);
    assert.equal(existsSync(chatLog), true, "the chat audit log stays");
    assert.match(readFileSync(chatLog, "utf8"), /we drew a castle/);
  });
});

// ---- 12. Perf -----------------------------------------------------------------------------

test("12. Perf: with 5,000 room files, /api/me/boards takes under 1 ms and /api/me/rooms under 5 ms on the server", async () => {
  const dataDir = scratchDataDir();
  const dir = join(dataDir, ".rooms");
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  // 4,960 rooms that are nobody's in particular, then alice's 10 boards and the
  // 30 public rooms she has been in (40 candidates, as the spec's budget assumes).
  for (let i = 0; i < 4960; i += 1) {
    const owner = i % 3 === 0 ? `someone${i % 97}` : null;
    writeFileSync(join(dir, `FILL${String(i).padStart(5, "0")}.json`), JSON.stringify({
      audience: i % 2 ? "friends" : "kid_safe", ownerProfileId: owner, opCount: i % 50, createdAt: now - 3_600_000, savedAt: now - 60_000,
    }));
  }
  const owner = (who) => Array.from({ length: 10 }, (_, i) => `${who.slice(0, 2).toUpperCase()}B${i}`);
  const visited = [];
  for (let i = 0; i < 30; i += 1) {
    writeRoomFiles(dataDir, `PUB${i}`, { meta: { audience: "kid_safe", opCount: 3 } });
    visited.push([`PUB${i}`, now - i * 1000]);
  }
  mkdirSync(join(dataDir, ".recent-rooms"), { recursive: true });
  for (const who of ["bob", "alice"]) {
    for (const code of owner(who)) {
      writeRoomFiles(dataDir, code, { meta: { audience: "friends", ownerProfileId: who, opCount: 5, createdAt: now - 3_600_000 } });
    }
    writeFileSync(join(dataDir, ".recent-rooms", `${who}.json`), JSON.stringify({ v: 1, rooms: visited }));
  }
  writeFileSync(join(dataDir, ".recent-rooms", ".imported"), "test\n");
  await withAccounts({}, async ({ box }) => {
    const server = box.server;
    let fillerBoards = 0;
    for (let i = 0; i < 4960; i += 1) if (i % 3 === 0 && i % 2) fillerBoards += 1;
    assert.deepEqual(indexBuilds(server), [20 + fillerBoards], "one boot build over every file");
    const timed = async (path, token) => {
      const answer = await fetch(`${server.base}${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { body: await answer.json(), ms: Number(answer.headers.get("x-compute-ms")) };
    };
    // bob's calls are the first this fresh process runs (cold code); alice's,
    // with the same shape of account, are the budget: her list is not cached,
    // so it is computed in full.
    const cold = { boards: await timed("/api/me/boards", "tok_bob"), rooms: await timed("/api/me/rooms", "tok_bob") };
    const warm = { boards: await timed("/api/me/boards", "tok_alice"), rooms: await timed("/api/me/rooms", "tok_alice") };
    console.log(`# perf: /api/me/boards ${cold.boards.ms} ms cold, ${warm.boards.ms} ms; /api/me/rooms ${cold.rooms.ms} ms cold, ${warm.rooms.ms} ms`);
    for (const run of [cold, warm]) {
      assert.equal(run.boards.body.owned, 10);
      assert.equal(run.rooms.body.rooms.length, 40, "every board plus the 30 newest visits");
      assert.equal(run.rooms.body.rooms.filter((room) => room.board).length, 10, "all 10 boards");
      assert.equal(run.rooms.body.boards.owned, 10);
      assert.ok(Number.isFinite(run.boards.ms) && Number.isFinite(run.rooms.ms));
    }
    assert.ok(warm.boards.ms < 1, `/api/me/boards took ${warm.boards.ms} ms`);
    assert.ok(warm.rooms.ms < 5, `/api/me/rooms took ${warm.rooms.ms} ms`);
  }, { dataDir });
});

// ---- Focus round 1: a film counts as one board (owner decision, 2026-11-26) ----------------

// Ask for a new part of this room's film and wait until the film has `count` parts.
async function addFilmPart(client, count) {
  client.send({ type: "production_add_segment" });
  const state = await client.waitFor((message) => message.type === "production_state" && message.production.segments.length === count,
    { timeoutMs: 4000, label: `a film of ${count} parts` });
  return state.production.segments.at(-1).code;
}

test("13. A board turned into a film still uses one slot, its parts never a second, and a full account is given no part of another's film", async () => {
  await withAccounts(LIMITS, async ({ box, clients }) => {
    const server = box.server;
    const quota = async (token) => (await api(server, "/api/me/boards", { token })).body;
    const { client: first, code: filmBoard } = await newBoard(server, clients, "tok_alice");
    first.sendOp(personOp());
    const { client: second, code: plainBoard } = await newBoard(server, clients, "tok_alice");
    second.sendOp(personOp());
    await sleep(150);
    await second.close();
    assert.deepEqual(await quota("tok_alice"), { owned: 2, limit: 2, enforced: true, full: true, plan: "free" });

    first.send({ type: "set_animation", enabled: true });
    first.send({ type: "production_create", title: "Our Movie" });
    await first.waitFor((message) => message.type === "production_state", { label: "the film" });
    assert.deepEqual(await quota("tok_alice"), { owned: 2, limit: 2, enforced: true, full: true, plan: "free" }, "a film frees no slot");
    const parts = [];
    for (let n = 2; n <= 4; n += 1) parts.push(await addFilmPart(first, n));
    await sleep(150);
    assert.equal((await quota("tok_alice")).owned, 2, "three new parts take no second slot");
    for (const code of parts) {
      await until(() => existsSync(roomFileOf(server, code)), { label: `${code} is saved` });
      assert.equal(readMeta(server, code).ownerProfileId, "alice", "alice owns the parts she made");
    }
    assertBoardLimit(await knock(server, clients, freshCode("NO"), { token: "tok_alice" }), { owned: 2, limit: 2, plan: "free" },
      "still full: a new board is refused");

    const list = (await api(server, "/api/me/rooms", { token: "tok_alice" })).body;
    const boardRows = list.rooms.filter((room) => room.board);
    assert.deepEqual(boardRows.map((room) => room.code).sort(), [filmBoard, plainBoard].sort(), "My boards: the film (by its first part) and the board");
    const filmRow = boardRows.find((room) => room.code === filmBoard);
    assert.deepEqual([filmRow.film, filmRow.usesSlot, filmRow.animation], [true, true, true]);
    assert.equal(boardRows.find((room) => room.code === plainBoard).film, false);
    assert.equal(boardRows.filter((room) => room.usesSlot).length, list.boards.owned, "My boards shows what the counter counts");
    assert.deepEqual(list.rooms.filter((room) => room.role === "owner" && !room.board).map((room) => room.code).sort(), [...parts].sort(),
      "the other parts are listed as rooms alice owns");
    assert.equal((await api(server, `/api/me/boards/${filmBoard}`, { token: "tok_alice", method: "DELETE" })).status, 404,
      "the board delete route takes boards only (the film's card offers no Delete)");

    // bob's film; alice (full, no part of it) co-hosts and adds a part: the part is not hers.
    const { client: bob, code: bobsBoard } = await newBoard(server, clients, "tok_bob");
    bob.sendOp(personOp());
    bob.send({ type: "set_animation", enabled: true });
    bob.send({ type: "production_create", title: "Bob's Movie" });
    await bob.waitFor((message) => message.type === "production_state", { label: "bob's film" });
    const { client: aliceInBobs, answer } = await knock(server, clients, bobsBoard, { token: "tok_alice", name: "alice" });
    bob.send({ type: "promote", targetId: answer.userId });
    await aliceInBobs.waitFor((message) => message.type === "role_changed" && message.isHost === true, { label: "alice co-hosts bob's board" });
    const given = await addFilmPart(aliceInBobs, 2);
    await until(() => existsSync(roomFileOf(server, given)), { label: "the new part is saved" });
    assert.equal(readMeta(server, given).ownerProfileId, null, "a full account is not given a part of a film it has no part of");
    assert.equal((await quota("tok_alice")).owned, 2);
    const visit = await knock(server, clients, given, { token: "tok_alice", name: "alice" });
    assert.deepEqual([visit.answer.type, visit.answer.isOwner], ["connected", false], "and entering it does not claim it");
    assert.equal((await quota("tok_bob")).owned, 1, "bob's film is one board");
    // bob, under his limit, adds a part of his own film: his, and still one board.
    const bobsPart = await addFilmPart(bob, 3);
    await until(() => existsSync(roomFileOf(server, bobsPart)), { label: "bob's part is saved" });
    assert.equal(readMeta(server, bobsPart).ownerProfileId, "bob");
    assert.equal((await quota("tok_bob")).owned, 1);
  });
});
