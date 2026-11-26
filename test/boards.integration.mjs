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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { adminFetch, freshCode, sleep, startServer } from "./harness/botsServer.mjs";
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
    await closeAll(clients);

    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [3], "one build after the restart, 3 boards");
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
    await closeAll(clients);
    server = await restart(server, env);
    assert.deepEqual(indexBuilds(server), [0], "two owned game rooms, zero boards after a restart");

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

