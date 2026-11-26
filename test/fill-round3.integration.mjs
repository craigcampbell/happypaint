/* eslint-env node */
// Fill fix round 3 against a real server: every fill a socket sends spends
// its fill budget before the room weighs it, refused or not (D1).
//
//   node --test test/fill-round3.integration.mjs
//
// Every server here runs server.js on an OS-assigned port with its own scratch
// DATA_DIR and every account and paid setting empty (test/harness/botsServer.mjs).
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME, FILL_RATE_SERVER } from "../src/utils/fill.js";
import { freshCode, joinRoom, sleep, startServer } from "./harness/botsServer.mjs";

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
