/* eslint-env node */
// Fill fix round 3 against a real server:
//   - every fill a socket sends spends its fill budget before the room weighs
//     it, refused or not (D1);
//   - a fill poured into an outline whose first ops the history cap had
//     already trimmed goes when the rest of that outline is trimmed (D2).
//
//   node --test test/fill-round3.integration.mjs
//
// Every server here runs server.js on an OS-assigned port with its own scratch
// DATA_DIR and every account and paid setting empty (test/harness/botsServer.mjs).
// The replay guard (D2: a replay whose outline is gone paints nothing) is pure
// and checked in test/fill-guard.test.mjs, and in browsers by the tester's
// trimfront scenario (see the handoff notes).
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME, FILL_RATE_SERVER } from "../src/utils/fill.js";
import { freshCode, joinRoom, readRoomHistory, sleep, startServer } from "./harness/botsServer.mjs";

const PAGE_FILL = { kind: "fill", v: 1, x: 50, y: 50, color: "#2a9d8f", opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 9000000, e: 13000 };
const line = (strokeId, x = 3000, y = 300) => ({
  kind: "draw", strokeId, end: true,
  points: [{ x, y, pressure: 0.5 }, { x: x + 20, y: y + 10, pressure: 0.5 }],
  settings: { brush: "marker", color: "#43a047", size: 8, opacity: 1, variation: 0, seed: 3 },
});
const fillsOf = (client) => client.all("op").map((message) => message.op).filter((op) => op.kind === "fill");

async function settle(from, to) {
  const marker = `settle-${Math.random().toString(36).slice(2, 8)}`;
  from.sendOp(line(marker, 3800, 2400));
  await to.waitFor((message) => message.type === "op" && message.op.strokeId === marker, { timeoutMs: 4000, label: marker });
}

// Big fills up to the frame's budget, a stroke between each (none is a recolour).
async function fillBigBudget(painter, friend, extra = {}) {
  for (let i = 0; i < FILL_BIG_PAGES_PER_FRAME; i += 1) {
    painter.sendOp({ ...PAGE_FILL, color: i % 2 ? "#2a9d8f" : "#264653", ...extra });
    painter.sendOp({ ...line(`between-${i}`), ...extra });
  }
  await settle(painter, friend);
}

test("a fill spends its socket's fill budget before the room weighs it, refused or not (D1)", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("R3B");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await fillBigBudget(painter, friend);
    assert.equal(fillsOf(friend).length, FILL_BIG_PAGES_PER_FRAME);
    await sleep(Math.ceil((FILL_RATE_SERVER.burst / FILL_RATE_SERVER.perSec) * 1000) + 300); // a full budget again
    // A burst of refused big fills: only a budget's worth is even weighed (and answered).
    for (let i = 0; i < 30; i += 1) painter.sendOp({ ...PAGE_FILL, color: "#e76f51", ref: 100 + i });
    await settle(painter, friend);
    await sleep(300);
    const replies = painter.all("fill_denied");
    assert.ok(replies.length >= FILL_RATE_SERVER.burst - 1 && replies.length <= FILL_RATE_SERVER.burst + 1, `${replies.length} refusals answered`);
    assert.ok(replies.every((reply) => reply.reason === "fill_cap"));
    assert.equal(fillsOf(friend).length, FILL_BIG_PAGES_PER_FRAME, "nothing more was stored");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a fill made after its outline's first ops were trimmed goes when the rest is trimmed (D2)", async () => {
  const CAP = 40;
  const RING_OPS = 12;
  const server = await startServer({ MAX_HISTORY: String(CAP) });
  const clients = [];
  try {
    const room = freshCode("R3T");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    // A ring of radius 300 around (2000, 1250), sent as RING_OPS ops of one stroke.
    const points = [];
    for (let i = 0; i <= RING_OPS * 8; i += 1) {
      const t = (i / (RING_OPS * 8)) * Math.PI * 2;
      points.push({ x: Math.round(2000 + 300 * Math.cos(t)), y: Math.round(1250 + 300 * Math.sin(t)), pressure: 0.5 });
    }
    const settings = { brush: "marker", color: "#1e88e5", size: 16, opacity: 1, variation: 0, seed: 7 };
    for (let k = 0; k < RING_OPS; k += 1) {
      friend.sendOp({ kind: "draw", strokeId: "ring", end: k === RING_OPS - 1, points: points.slice(k * 8, k * 8 + 9), ...(k === 0 ? { settings } : {}) });
    }
    let filler = 0;
    const fillers = async (count) => {
      for (let i = 0; i < count; i += 1, filler += 1) friend.sendOp(line(`f${filler}`, 150 + (filler % 10) * 60, 150 + Math.floor(filler / 10) * 60));
      await settle(friend, painter);
    };
    // The ring's first 3 ops go (the settle marker is one more op).
    await fillers(CAP - RING_OPS + 2);
    // The painter (who saw the whole ring live) fills inside it.
    const inside = { kind: "fill", v: 1, x: 2000, y: 1250, color: "#111827", opacity: 1, tolerance: 0.16, box: [1701, 951, 598, 598], n: 280851, e: 196 };
    painter.sendOp(inside);
    // ...and a background fill around everything (never inside the ring).
    painter.sendOp({ ...PAGE_FILL, x: 3990, y: 2490 });
    await settle(painter, friend);
    const stored = fillsOf(friend);
    assert.equal(stored.length, 2, "both fills were accepted");
    const [fillId, backgroundId] = stored.map((op) => op.opId);
    // Trim the rest of the ring.
    await fillers(RING_OPS + 2);
    const late = await joinRoom(server, clients, room, { name: "late" });
    const ops = late.last("history").ops;
    assert.equal(ops.filter((op) => op.strokeId === "ring").length, 0, "the whole ring is trimmed");
    assert.equal(ops.some((op) => op.opId === fillId), false, "the fill went with it: no square of colour for a joiner");
    // ...and stays gone after the room is written and read back.
    await sleep(2500);
    assert.equal(readRoomHistory(server.dataDir, room).some((op) => op.opId === fillId), false, "not in the stored history either");
    assert.equal(ops.some((op) => op.opId === backgroundId), true, "the background fill stays");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
