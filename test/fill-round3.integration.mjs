/* eslint-env node */
// Fill fix round 3 (D1, D2, D3) against a real server:
//   - every fill a socket sends spends its fill budget before the room weighs
//     it, refused or not (D1);
//   - a fill poured into an outline whose first ops the history cap had
//     already trimmed goes when the rest of that outline is trimmed (D2);
//   - hidden fills count against the frame's fill budget, so hide, fill
//     again, restore cannot take a frame past it, and the refusal says so;
//     "bring it back" after a frame's clear brings the cleared fills back only
//     while the budget allows (D3).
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

test("hidden fills count: hide, fill again, restore cannot pass the budget, and the refusal says so (D3)", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("R3H");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await fillBigBudget(host, friend);
    const first = fillsOf(friend).map((op) => op.opId);
    assert.equal(first.length, FILL_BIG_PAGES_PER_FRAME);
    host.modHide(first);
    await friend.waitFor((message) => message.type === "history" && message.ops.every((op) => !first.includes(op.opId)), { label: "hidden" });
    await sleep(Math.ceil((FILL_RATE_SERVER.burst / FILL_RATE_SERVER.perSec) * 1000));
    host.sendOp({ ...PAGE_FILL, color: "#f4a261", ref: 7 });
    const denied = await host.waitFor((message) => message.type === "fill_denied" && message.ref === 7, { label: "fill_denied" });
    assert.equal(denied.reason, "fill_cap");
    assert.equal(denied.hidden, true, "it says hidden fills count too");
    await settle(host, friend);
    assert.equal(fillsOf(friend).length, FILL_BIG_PAGES_PER_FRAME, "no fill was added while they were hidden");
    host.modRestore(first);
    const restored = await friend.waitFor((message) => message.type === "history" && message.restored === true, { label: "restored" });
    assert.equal(restored.ops.filter((op) => op.kind === "fill").length, FILL_BIG_PAGES_PER_FRAME, "the frame holds its budget, no more");
    // Removing them for good makes room again.
    host.modRemove(first);
    await friend.waitFor((message) => message.type === "history" && message.ops.every((op) => op.kind !== "fill"), { label: "removed" });
    host.sendOp({ ...PAGE_FILL, color: "#e9c46a", ref: 8 });
    await settle(host, friend);
    assert.equal(fillsOf(friend).filter((op) => op.color === "#e9c46a").length, 1, "a big fill fits after the remove");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("bring it back after a frame's clear brings cleared fills back only while the budget allows (D3)", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("R3U");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    host.send({ type: "set_animation", enabled: true });
    await host.waitFor((message) => message.type === "room_animation" && message.enabled === true, { label: "animation on" });
    const frameId = host.last("history").frames[0].id;
    await fillBigBudget(host, friend, { frameId });
    host.send({ type: "clear", frameId });
    await friend.waitFor((message) => message.type === "clear" && message.frameId === frameId, { label: "frame cleared" });
    await sleep(Math.ceil((FILL_RATE_SERVER.burst / FILL_RATE_SERVER.perSec) * 1000));
    const before = fillsOf(friend).length;
    await fillBigBudget(host, friend, { frameId });
    assert.equal(fillsOf(friend).length - before, FILL_BIG_PAGES_PER_FRAME, "the cleared frame takes a new budget's worth");
    host.send({ type: "undo_clear" });
    const notice = await host.waitFor((message) => message.type === "layer_denied" && /stayed cleared/.test(message.reason), { label: "notice" });
    assert.match(notice.reason, new RegExp(`${FILL_BIG_PAGES_PER_FRAME} fills stayed cleared`));
    await sleep(800);
    const late = await joinRoom(server, clients, room, { name: "late" });
    const history = late.last("history").ops.filter((op) => (op.frameId || frameId) === frameId);
    assert.equal(history.filter((op) => op.kind === "fill").length, FILL_BIG_PAGES_PER_FRAME, "the frame still holds one budget of big fills");
    assert.equal(history.filter((op) => op.strokeId?.startsWith("between-")).length, FILL_BIG_PAGES_PER_FRAME * 2, "every stroke came back");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
