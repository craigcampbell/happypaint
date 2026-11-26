/* eslint-env node */
// Fill fix round 4, N1: many small stored fills must not make the history
// cap's trim expensive.
//
//   node --test test/fill-round4.integration.mjs
//
// A private room at the 20,000-op cap trims one op off its front for every op
// drawn. For each trimmed stroke the server looks for the fills poured into it
// (they go with it, server/fillDeps.js). Before this fix it read EVERY fill on
// the stroke's layer each time: with 10,000 one-pixel fills stored (they cost
// next to nothing of the page budget, and 29 sockets store thousands in a
// minute), ten anonymous sockets drawing at the ordinary op rate held the
// server's core (~92% against ~19% with no fills) and a painter in ANOTHER room
// waited 80-115 ms (p95) for an answer, seconds with 29 sockets. When each
// fill sat inside the stroke before it, every trim also rebuilt the room's
// fill ledger from the whole history (~71%). Now the ledger's grid hands the
// trim only the fills inside the trimmed stroke's box, a drop keeps the ledger
// in step, and a frame holds at most FILL_OPS_PER_FRAME fill ops.
//
// Each load test measures the same drawing in a control room with no fills on
// the same server, and bounds the fills room against it (and loosely in
// absolute terms), so a slower or busier machine does not fail it by chance.
// server.js runs on an OS-assigned port with a scratch DATA_DIR and every
// account and paid setting empty (test/harness/botsServer.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { FILL_OPS_PER_FRAME } from "../src/utils/fill.js";
import { fillDependents } from "../server/fillDeps.js";
import { freshCode, joinRoom, readRoomHistory, scratchDataDir, sleep, startServer, writeRoomFiles } from "./harness/botsServer.mjs";

const HISTORY = 20000;
const SOCKETS = 10;

const stroke = (opId, x, y) => ({
  kind: "draw", strokeId: `seed${opId}`, end: true, layerId: "L0", userId: "useed", opId,
  points: [{ x, y, pressure: 0.5 }, { x: x + 8, y: y + 6, pressure: 0.5 }],
  settings: { brush: "marker", color: "#1e88e5", size: 6, opacity: 1, variation: 0, seed: opId },
});
const tinyFill = (opId, x, y, extra = {}) => ({
  kind: "fill", v: 1, x, y, color: opId % 2 ? "#e53935" : "#43a047", opacity: 1, tolerance: 0.16,
  box: [x, y, 1, 1], n: 1, e: 4, layerId: "L0", userId: "useed", opId, ...extra,
});

// The re-verification tester's rooms (pw/bugs-fillverify-1/dos-manyfills.mjs).
//  apart: HISTORY - fills small strokes in the lower half, then `fills` tiny
//         fills in the top band, none inside any stroke (the trim keeps them all).
//  pairs: `fills` [stroke, tiny fill inside it] pairs first, so each trimmed
//         pair stroke takes its fill out of the stored history.
//  none:  HISTORY small strokes (the control).
function seedRoom(dataDir, code, mode, fills) {
  const base = [];
  let opId = 0;
  if (mode === "pairs") {
    for (let i = 0; i < fills; i += 1) {
      const x = 50 + ((i * 13) % 3900);
      const y = 50 + ((i * 17) % 1100);
      base.push(stroke((opId += 1), x, y));
      base.push(tinyFill((opId += 1), x + 4, y + 3));
    }
    for (let i = 0; base.length < HISTORY; i += 1) base.push(stroke((opId += 1), 50 + ((i * 37) % 3900), 1300 + ((i * 53) % 1150)));
  } else {
    const strokes = mode === "none" ? HISTORY : HISTORY - fills;
    for (let i = 0; i < strokes; i += 1) base.push(stroke((opId += 1), 50 + ((i * 37) % 3900), 1300 + ((i * 53) % 1150)));
    if (mode === "apart") {
      for (let i = 0; i < fills; i += 1) base.push(tinyFill((opId += 1), 20 + ((i * 7) % 3960), 20 + ((Math.floor((i * 7) / 3960) * 3) % 1150)));
    }
  }
  writeRoomFiles(dataDir, code, { meta: { audience: "friends", listed: false, opCount: base.length }, base });
  return base;
}

// utime + stime of a process in ms (Linux /proc; CLK_TCK 100), or null.
function cpuMs(pid) {
  const file = `/proc/${pid}/stat`;
  if (!existsSync(file)) return null;
  const fields = readFileSync(file, "utf8").split(") ")[1].split(" ");
  return (Number(fields[11]) + Number(fields[12])) * 10;
}
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : Infinity;
};

// SOCKETS sockets draw small one-op strokes at the op rate (30/s each) into
// `room` for `ms`, each trimming one op off the front, while `pinger` (in its
// own room) pings every 50 ms. Answers the round trips and the server's CPU.
async function drawLoad(server, clients, room, pinger, ms = 4000) {
  const drawers = [];
  for (let i = 0; i < SOCKETS; i += 1) drawers.push(await joinRoom(server, clients, room, { name: `${room}-d${i}` }));
  await sleep(1500); // joins settle (each one gets the 20,000-op history)
  const rtts = [];
  let pending = null;
  const onMessage = (raw) => {
    try {
      if (JSON.parse(raw.toString()).type === "pong" && pending != null) {
        rtts.push(performance.now() - pending);
        pending = null;
      }
    } catch {
      // a binary frame
    }
  };
  pinger.ws.on("message", onMessage);
  const pingTimer = setInterval(() => {
    if (pending == null) {
      pending = performance.now();
      pinger.send({ type: "ping" });
    }
  }, 50);
  const cpu0 = cpuMs(server.child.pid);
  const t0 = performance.now();
  let tick = 0;
  while (performance.now() - t0 < ms) {
    for (const drawer of drawers) {
      const x = 100 + ((tick * 41) % 3800);
      const y = 1300 + ((tick * 29) % 1150);
      drawer.sendOp({ kind: "draw", strokeId: `${drawer.label}-${tick}`, end: true, layerId: "L0", points: [{ x, y }, { x: x + 5, y: y + 5 }], settings: { brush: "marker", color: "#e53935", size: 6, opacity: 1, seed: tick } });
    }
    tick += 1;
    await sleep(1000 / 30);
  }
  clearInterval(pingTimer);
  await sleep(400);
  const wall = performance.now() - t0;
  const cpu = cpu0 == null ? null : cpuMs(server.child.pid) - cpu0;
  pinger.ws.off("message", onMessage);
  if (pending != null) rtts.push(performance.now() - pending); // still waiting: counts as that long
  for (const drawer of drawers) await drawer.close().catch(() => {});
  return { p50: percentile(rtts, 0.5), p95: percentile(rtts, 0.95), pings: rtts.length, cpu, share: cpu == null ? null : cpu / wall, sent: tick * SOCKETS };
}
const describe = (label, m) => `${label}: ${m.sent} ops, ping p50 ${m.p50.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms (${m.pings} pings)${m.cpu == null ? "" : `, server CPU ${m.cpu} ms (${Math.round(m.share * 100)}% of a core)`}`;

function assertNear(fills, control, label) {
  assert.ok(fills.pings >= 40, `${label}: the pinger got its answers (${fills.pings} pings in 4 s)`);
  assert.ok(fills.p95 < 40, `${label}: a painter in another room still gets quick answers (p95 ${fills.p95.toFixed(1)} ms; before the fix 80-115 ms)`);
  if (fills.cpu != null && control.cpu != null) {
    assert.ok(fills.share < 0.6, `${label}: the server is not held busy (${Math.round(fills.share * 100)}% of a core; before the fix 70-95%)`);
    assert.ok(fills.cpu < control.cpu * 2 + 300, `${label}: trimming with fills stored costs about what trimming without them does (${fills.cpu} vs ${control.cpu} ms)`);
  }
}

test("10,000 tiny fills stored behind 10,000 strokes: ten sockets drawing at the cap cost what they cost without fills (N1)", async () => {
  const dataDir = scratchDataDir();
  const room = freshCode("MA");
  const control = freshCode("MC");
  seedRoom(dataDir, room, "apart", 10000);
  seedRoom(dataDir, control, "none", 0);
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const pinger = await joinRoom(server, clients, freshCode("PG"), { name: "pinger" });
    const peek = await joinRoom(server, clients, room, { name: "peek" });
    const before = peek.last("history").ops;
    assert.equal(before.length, HISTORY, "the room is at its cap");
    assert.equal(before.filter((op) => op.kind === "fill").length, 10000);
    await peek.close();
    await joinRoom(server, clients, control, { name: "peek-control" }).then((client) => client.close());
    const base = await drawLoad(server, clients, control, pinger);
    const load = await drawLoad(server, clients, room, pinger);
    console.log(describe("control (no fills)", base));
    console.log(describe("10,000 tiny fills stored", load));
    assertNear(load, base, "apart");
    // None of the fills lay inside a trimmed stroke: every one is still stored.
    const after = await joinRoom(server, clients, room, { name: "after" });
    const ops = after.last("history").ops;
    assert.equal(ops.length, HISTORY);
    assert.equal(ops.filter((op) => op.kind === "fill").length, 10000, "the trim kept every fill (none was poured into a trimmed stroke)");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("5,000 fills each inside the stroke before it: every trim drops one, cheaply, and the drops last (N1)", async () => {
  const dataDir = scratchDataDir();
  const room = freshCode("MP");
  const control = freshCode("MC");
  const seeded = seedRoom(dataDir, room, "pairs", 5000);
  seedRoom(dataDir, control, "none", 0);
  let server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const pinger = await joinRoom(server, clients, freshCode("PG"), { name: "pinger" });
    await joinRoom(server, clients, room, { name: "peek" }).then((client) => client.close());
    await joinRoom(server, clients, control, { name: "peek-control" }).then((client) => client.close());
    const base = await drawLoad(server, clients, control, pinger);
    const load = await drawLoad(server, clients, room, pinger);
    console.log(describe("control (no fills)", base));
    console.log(describe("5,000 [stroke, fill inside] pairs", load));
    assertNear(load, base, "pairs");
    // Every fill inside a stroke the cap trimmed went with it (its own pair
    // stroke, or another trimmed stroke whose box holds it: fillDependents'
    // rule, read here over the whole seeded history at once); every other
    // fill past the trimmed front stayed.
    const after = await joinRoom(server, clients, room, { name: "after" });
    const ops = after.last("history").ops;
    const kept = new Set(ops.map((op) => op.opId));
    const front = seeded.findIndex((op) => op.kind === "draw" && kept.has(op.opId));
    assert.ok(front > 0, "the drawing trimmed seeded strokes, and some are still stored");
    const trimmed = new Set(seeded.slice(0, front).filter((op) => op.kind === "draw"));
    const leaning = fillDependents([seeded], (op) => trimmed.has(op), (op) => op.layerId);
    for (let i = 0; i < seeded.length; i += 1) {
      const op = seeded[i];
      if (op.kind !== "fill") continue;
      if (trimmed.has(seeded[i - 1])) assert.equal(kept.has(op.opId), false, `fill ${op.opId} went with its trimmed stroke`);
      if (i < front) continue;
      assert.equal(kept.has(op.opId), !leaning.has(op.opId), `fill ${op.opId} is stored unless a trimmed stroke held it`);
    }
    // (Pair positions repeat every 3,300 pairs, so a trimmed stroke can hold a later pair's fill too.)
    const droppedFills = seeded.filter((op) => op.kind === "fill" && !kept.has(op.opId)).length;
    assert.ok(trimmed.size >= 100 && droppedFills >= trimmed.size, `the drawing trimmed many pair strokes (${trimmed.size}) and took their fills (${droppedFills})`);
    assert.ok(ops.length > HISTORY - 50 && ops.length <= HISTORY, `the room stays at its cap, less the fills a last trim dropped (${ops.length})`);
    // Still so after a restart (the dropped fills never come back from disk).
    await after.close();
    await pinger.close();
    await server.stop({ keep: true });
    const onDisk = readRoomHistory(dataDir, room);
    server = await startServer({}, { dataDir });
    const late = await joinRoom(server, clients, room, { name: "late" });
    const reloaded = late.last("history").ops;
    assert.deepEqual(reloaded.filter((op) => op.kind === "fill").map((op) => op.opId), ops.filter((op) => op.kind === "fill").map((op) => op.opId), "after a restart the same fills are stored");
    assert.equal(onDisk.filter((op) => op.kind === "fill" && !kept.has(op.opId)).length, 0, "no dropped fill is on disk");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test(`a frame holds at most ${FILL_OPS_PER_FRAME} fill ops; a trimmed fill makes room again; a duplicated layer counts them (N1)`, async () => {
  const dataDir = scratchDataDir();
  // A room under its history cap holding one fewer fill than the frame may.
  const room = freshCode("MK");
  const base = [];
  let opId = 0;
  for (let i = 0; i < 50; i += 1) base.push(stroke((opId += 1), 200 + i * 40, 1800));
  for (let i = 0; i < FILL_OPS_PER_FRAME - 1; i += 1) base.push(tinyFill((opId += 1), 20 + ((i * 7) % 3960), 20 + Math.floor((i * 7) / 3960) * 3));
  writeRoomFiles(dataDir, room, { meta: { audience: "friends", listed: false, opCount: base.length }, base });
  // A room at the history cap whose OLDEST ops are its fills: the cap trims them first.
  const capRoom = freshCode("MT");
  const capBase = [];
  opId = 0;
  for (let i = 0; i < FILL_OPS_PER_FRAME; i += 1) capBase.push(tinyFill((opId += 1), 20 + ((i * 7) % 3960), 20 + Math.floor((i * 7) / 3960) * 3));
  while (capBase.length < HISTORY) capBase.push(stroke((opId += 1), 50 + ((opId * 37) % 3900), 1300 + ((opId * 53) % 1150)));
  writeRoomFiles(dataDir, capRoom, { meta: { audience: "friends", listed: false, opCount: capBase.length }, base: capBase });
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    const fillsSeen = () => friend.all("op").filter((message) => message.op.kind === "fill").length;
    // The last one that fits lands...
    host.sendOp({ ...tinyFill(0, 3000, 2000), userId: undefined, opId: undefined, ref: 1 });
    await friend.waitFor((message) => message.type === "op" && message.op.kind === "fill", { label: "the last fill that fits" });
    // ...the next one, and a recolour of it (no pages, still a fill op), are refused.
    host.sendOp({ ...tinyFill(0, 3100, 2000), userId: undefined, opId: undefined, ref: 2 });
    host.sendOp({ ...tinyFill(0, 3000, 2000), color: "#000000", chain: 1, userId: undefined, opId: undefined, ref: 3 });
    const denied = [];
    while (denied.length < 2) {
      const message = await host.waitFor((m) => m.type === "fill_denied" && !denied.includes(m), { label: "fill_denied" });
      denied.push(message);
    }
    assert.deepEqual(denied.map((message) => [message.ref, message.reason]), [[2, "fill_full"], [3, "fill_full"]]);
    await sleep(300);
    assert.equal(fillsSeen(), 1, "only the fill that fitted reached the friend");
    // Duplicating the layer would double its fills: refused.
    const history = host.last("history");
    const from = host.messages.length;
    host.send({ type: "layer_dup", frameId: history.frames[0].id, layerId: history.frames[0].layers[0].id });
    const answer = await host.waitFor((m) => (m.type === "layer_dup" || m.type === "layer_denied") && host.messages.indexOf(m) >= from, { label: "dup answer" });
    assert.equal(answer.type, "layer_denied");
    assert.match(answer.reason, /too many fills/);
    const late = await joinRoom(server, clients, room, { name: "late" });
    assert.equal(late.last("history").ops.filter((op) => op.kind === "fill").length, FILL_OPS_PER_FRAME, "the frame holds exactly its limit");

    // At the cap: refused while full; one stroke trims the oldest fill off the front, and a fill fits again.
    const painter = await joinRoom(server, clients, capRoom, { name: "painter" });
    assert.equal(painter.last("history").ops.length, HISTORY);
    painter.sendOp({ ...tinyFill(0, 3500, 2200), userId: undefined, opId: undefined, ref: 10 });
    const full = await painter.waitFor((m) => m.type === "fill_denied", { label: "full at the cap" });
    assert.equal(full.reason, "fill_full");
    painter.sendOp({ kind: "draw", strokeId: "trim-one", end: true, layerId: "L0", points: [{ x: 3000, y: 2300 }, { x: 3010, y: 2310 }], settings: { brush: "marker", color: "#000000", size: 6, opacity: 1, seed: 1 } });
    await sleep(600); // the fill rate (2/s)
    painter.sendOp({ ...tinyFill(0, 3600, 2200), userId: undefined, opId: undefined, ref: 11 });
    const watcher = await joinRoom(server, clients, capRoom, { name: "watcher" });
    await sleep(800);
    const ops = watcher.last("history").ops.concat(watcher.all("op").map((message) => message.op));
    assert.ok(ops.some((op) => op.kind === "fill" && op.x === 3600), "the trimmed fill made room for one more");
    assert.equal(painter.all("fill_denied").length, 1);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
