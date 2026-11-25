// The fill op on the wire and in the stored history (bugfix spec step 7),
// against a real server.
//
//   node --test test/fill-op.integration.mjs
//
// Every server here runs server.js on an OS-assigned port with its own scratch
// DATA_DIR and every account and paid setting empty (test/harness/botsServer.mjs).
// The pixels (two browsers and a late joiner filling the same shape) are
// checked by scripts/fill-share-verify.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_RATE_SERVER } from "../src/utils/fill.js";
import { freshCode, joinRoom, readRoomHistory, sleep, startServer } from "./harness/botsServer.mjs";

// The box holds every x a test taps along y = 410 (a 1000 x 20 strip, a sliver of a page).
const FILL = { kind: "fill", v: 1, x: 640, y: 410, color: "#2a9d8f", opacity: 0.9, tolerance: 0.16, box: [0, 400, 1000, 20], n: 20000 };
const fillOps = (client) => client.all("op").map((message) => message.op).filter((op) => op.kind === "fill");
const baseLayer = (client) => client.last("history").frames[0].layers[0].id;
const line = (strokeId) => ({
  kind: "draw", strokeId, end: true,
  points: [{ x: 100, y: 100, pressure: 0.5 }, { x: 300, y: 120, pressure: 0.5 }],
  settings: { brush: "marker", color: "#223344", size: 12, opacity: 1, variation: 0, seed: 7 },
});

// Send `op` from `from`, then a marker op; once `to` has the marker, every op
// sent before it has either reached `to` or been dropped by the server.
async function sendAndSettle(from, to, ops) {
  const marker = `settle-${Math.random().toString(36).slice(2, 8)}`;
  for (const op of ops) from.sendOp(op);
  from.sendOp(line(marker));
  await to.waitFor((message) => message.type === "op" && message.op.strokeId === marker, { timeoutMs: 4000, label: marker });
}

test("a fill reaches the room in its canonical form, is stored, and comes back to a late joiner and after a restart", async () => {
  let server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FL");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    const layerId = baseLayer(painter);

    painter.sendOp({
      ...FILL, x: 640.4, color: "#2A9D8F", layerId,
      strokeId: "sneaky", points: [{ x: 1, y: 1 }], dataUrl: "data:image/png;base64,AAAA", userId: "forged", opId: 999999, extra: { a: 1 },
    });
    const got = await friend.waitFor((message) => message.type === "op" && message.op.kind === "fill", { label: "the fill" });
    const { userId, opId, ...drawn } = got.op;
    assert.deepEqual(drawn, { ...FILL, layerId }, "only the drawing fields and the checked layer travel");
    assert.equal(userId, painter.connected.userId, "the server stamps the author");
    assert.equal(Number.isInteger(opId) && opId > 0 && opId !== 999999, true);
    assert.equal(fillOps(painter).length, 0, "the painter is not sent their own fill back");

    const joiner = await joinRoom(server, clients, room, { name: "late" });
    const stored = joiner.last("history").ops.filter((op) => op.kind === "fill");
    assert.deepEqual(stored, [got.op], "a late joiner replays the same op");

    await Promise.all(clients.splice(0).map((client) => client.close()));
    // A graceful stop writes everything pending (ops are logged on a debounce).
    const dataDir = server.dataDir;
    await server.stop({ keep: true });
    const onDisk = readRoomHistory(dataDir, room).filter((op) => op.kind === "fill");
    assert.deepEqual(onDisk, [got.op], "the op is in the stored history");
    server = await startServer({}, { dataDir });
    const back = await joinRoom(server, clients, room, { name: "after-restart" });
    assert.deepEqual(back.last("history").ops.filter((op) => op.kind === "fill"), [got.op], "still there after a restart");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("fills no client could draw are dropped, and nothing else about them is stored", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FB");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await sendAndSettle(painter, friend, [
      { ...FILL, v: 2 },
      { ...FILL, v: undefined },
      { ...FILL, x: "640" },
      { ...FILL, y: Number.NaN },
      { ...FILL, x: 4000 },
      { ...FILL, y: -2 },
      { ...FILL, color: "tomato" },
      { ...FILL, color: "#12345" },
      { ...FILL, opacity: "1" },
      { ...FILL, tolerance: null },
      { ...FILL, box: undefined },
      { ...FILL, box: [700, 400, 100, 20] }, // a box that does not hold the tapped point
      { ...FILL, n: 20001 }, // more pixels than the box holds
      { ...FILL, layerId: "L404" }, // a layer the room does not have: see below
      { ...FILL, frameId: "nope" }, // a frame the room does not have
      { ...FILL, note: "x".repeat(2000) }, // far bigger than any fill message
    ]);
    const relayed = fillOps(friend);
    // The one-layer room still takes a fill naming a layer it lacks (the
    // server's single-layer rule for racing clients), re-homed onto that layer.
    assert.equal(relayed.length, 1, JSON.stringify(relayed));
    assert.equal(relayed[0].layerId, baseLayer(friend));
    const joiner = await joinRoom(server, clients, room, { name: "late" });
    assert.equal(joiner.last("history").ops.filter((op) => op.kind === "fill").length, 1);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("public rooms and the ink-only room refuse fills; a brush stroke still lands", async () => {
  const server = await startServer();
  const clients = [];
  try {
    for (const room of ["MAIN", "INKTOBER"]) {
      const painter = await joinRoom(server, clients, room, { name: `${room}-painter` });
      const friend = await joinRoom(server, clients, room, { name: `${room}-friend` });
      const ink = room === "INKTOBER"
        ? { ...line(`ink-${room}`), settings: { brush: "ink", color: "#111111", size: 8, opacity: 1, variation: 0, seed: 3 } }
        : line(`ink-${room}`);
      painter.sendOp({ ...FILL });
      painter.sendOp(ink);
      await friend.waitFor((message) => message.type === "op" && message.op.strokeId === ink.strokeId, { timeoutMs: 4000, label: `the stroke in ${room}` });
      assert.equal(fillOps(friend).length, 0, `${room} refused the fill`);
      const joiner = await joinRoom(server, clients, room, { name: `${room}-late` });
      assert.equal(joiner.last("history").ops.some((op) => op.kind === "fill"), false);
    }
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("fills have their own budget: a burst, then the rate", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FR");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    const burst = Array.from({ length: FILL_RATE_SERVER.burst + 8 }, (_, i) => ({ ...FILL, x: 100 + i }));
    await sendAndSettle(painter, friend, burst);
    const first = fillOps(friend).length;
    assert.ok(first >= FILL_RATE_SERVER.burst && first <= FILL_RATE_SERVER.burst + 1, `${first} of ${burst.length} in a burst`);
    // Brush strokes are not held back by it (the settle marker above landed).
    await sleep(Math.ceil(1000 / FILL_RATE_SERVER.perSec) + 150);
    await sendAndSettle(painter, friend, [{ ...FILL, x: 900 }]);
    assert.equal(fillOps(friend).length, first + 1, "a token came back at the fill rate");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a locked layer refuses a guest's fill, and the host's lands", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FK");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const guest = await joinRoom(server, clients, room, { name: "guest" });
    assert.equal(host.connected.isHost, true);
    const layerId = baseLayer(host);
    const frameId = host.last("history").frames[0].id;
    host.send({ type: "layer_patch", frameId, layerId, patch: { locked: true } });
    await guest.waitFor((message) => message.type === "layer_patch" && message.layers.some((layer) => layer.id === layerId && layer.locked), { label: "the lock" });
    await sendAndSettle(guest, host, [{ ...FILL, layerId }]);
    assert.equal(fillOps(host).length, 0, "the guest's fill on a locked layer is dropped");
    host.sendOp({ ...FILL, layerId });
    await guest.waitFor((message) => message.type === "op" && message.op.kind === "fill", { label: "the host's fill" });
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("merging layers is refused when a fill would flood a different shape, allowed when it would not", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const setup = async (prefix) => {
      const room = freshCode(prefix);
      const host = await joinRoom(server, clients, room, { name: `${prefix}-host` });
      const frameId = host.last("history").frames[0].id;
      const lower = baseLayer(host);
      host.send({ type: "layer_add", frameId });
      const added = await host.waitFor((message) => message.type === "layer_add", { label: "the new layer" });
      return { host, frameId, lower, upper: added.layerId };
    };
    const merge = async ({ host, frameId, upper }) => {
      const from = host.messages.length;
      host.send({ type: "layer_merge", frameId, layerId: upper });
      return host.waitFor((message) => (message.type === "layer_denied" || message.type === "layer_merge") && host.messages.indexOf(message) >= from, { label: "the merge answer" });
    };
    // A fill on the upper layer.
    const a = await setup("FMA");
    a.host.sendOp({ ...line("a-low"), layerId: a.lower });
    a.host.sendOp({ ...FILL, layerId: a.upper });
    await sleep(200);
    const answerA = await merge(a);
    assert.equal(answerA.type, "layer_denied");
    assert.match(answerA.reason, /fills/);
    // A fill on the lower layer, after ink on the upper one.
    const b = await setup("FMB");
    b.host.sendOp({ ...line("b-up"), layerId: b.upper });
    b.host.sendOp({ ...FILL, layerId: b.lower });
    await sleep(200);
    assert.equal((await merge(b)).type, "layer_denied");
    // A fill on the lower layer BEFORE any upper ink: merged, it still meets
    // only what it met, so the merge goes ahead.
    const c = await setup("FMC");
    c.host.sendOp({ ...FILL, layerId: c.lower });
    c.host.sendOp({ ...line("c-up"), layerId: c.upper });
    await sleep(200);
    assert.equal((await merge(c)).type, "layer_merge");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a host can hide and restore a fill like any op", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FH");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const guest = await joinRoom(server, clients, room, { name: "guest" });
    guest.sendOp({ ...FILL });
    const { op } = await host.waitFor((message) => message.type === "op" && message.op.kind === "fill", { label: "the fill" });
    const from = guest.messages.length;
    host.modHide([op.opId]);
    const hidden = await guest.waitFor((message) => message.type === "history" && guest.messages.indexOf(message) >= from, { label: "the rebuild" });
    assert.equal(hidden.ops.some((entry) => entry.opId === op.opId), false, "hidden from the room's rebuild");
    host.modRestore([op.opId]);
    const restored = await guest.waitFor((message) => message.type === "history" && message.restored === true, { label: "the restore" });
    assert.equal(restored.ops.some((entry) => entry.opId === op.opId), true);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a Messy Bots round refuses fills from its countdown to its end", async () => {
  const server = await startServer({ MESSY_COUNTDOWN_MS: "600", MESSY_ROUND_MS: "4000" });
  const clients = [];
  try {
    const room = freshCode("FM");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await host.waitFor((message) => message.type === "bots_state", { label: "bots_state" });
    host.sendBots("messy_start");
    await host.waitFor((message) => message.type === "messy_state" && message.messy?.phase === "countdown", { label: "the countdown" });
    await sendAndSettle(host, friend, [{ ...FILL, x: 50 }]);
    await host.waitFor((message) => message.type === "messy_state" && message.messy?.phase === "playing", { timeoutMs: 6000, label: "play" });
    await sendAndSettle(host, friend, [{ ...FILL, x: 60 }]);
    assert.equal(fillOps(friend).length, 0, "no fill during the round");
    await host.waitFor((message) => message.type === "messy_state" && message.messy?.phase === "done", { timeoutMs: 15_000, label: "the end" });
    await sleep(300);
    await sendAndSettle(host, friend, [{ ...FILL, x: 70 }]);
    assert.equal(fillOps(friend).length, 1, "fills are back once the round is over");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
