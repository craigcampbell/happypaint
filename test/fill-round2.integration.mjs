// Fill fix round 2 (defects D3, D4, D6, D7) against a real server: what the
// room answers when a fill does not fit, a duplicated layer's fills count
// against the frame's budget, and fun mode / flatten keep fills as they are.
//
//   node --test test/fill-round2.integration.mjs
//
// Every server here runs server.js on an OS-assigned port with its own scratch
// DATA_DIR and every account and paid setting empty (test/harness/botsServer.mjs).
// The studio side (taking back exactly the refused fill, coalescing a friend's
// recolours) is checked in a browser by scripts/fill-share-verify.mjs
// (section "round2").
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME } from "../src/utils/fill.js";
import { freshCode, joinRoom, sleep, startServer } from "./harness/botsServer.mjs";

const PAGE_FILL = { kind: "fill", v: 1, x: 50, y: 50, color: "#2a9d8f", opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 9000000 };
const SMALL_FILL = { kind: "fill", v: 1, x: 3000, y: 2000, color: "#457b9d", opacity: 1, tolerance: 0.16, box: [2970, 1970, 60, 60], n: 3600 };
const line = (strokeId, x = 2000, y = 1200) => ({
  kind: "draw", strokeId, end: true,
  points: [{ x, y, pressure: 0.5 }, { x: x + 40, y: y + 10, pressure: 0.5 }],
  settings: { brush: "marker", color: "#223344", size: 12, opacity: 1, variation: 0, seed: 7 },
});
const fillsOf = (client) => client.all("op").map((message) => message.op).filter((op) => op.kind === "fill");
const baseLayer = (client) => client.last("history").frames[0].layers[0].id;

async function settle(from, to) {
  const marker = `settle-${Math.random().toString(36).slice(2, 8)}`;
  from.sendOp(line(marker, 3500, 300));
  await to.waitFor((message) => message.type === "op" && message.op.strokeId === marker, { timeoutMs: 4000, label: marker });
}

// Big (whole-page) fills up to the budget, a stroke between each so none is a recolour.
async function fillBigBudget(painter, friend, layerId = undefined) {
  for (let i = 0; i < FILL_BIG_PAGES_PER_FRAME; i += 1) {
    painter.sendOp({ ...PAGE_FILL, color: i % 2 ? "#2a9d8f" : "#264653", ...(layerId ? { layerId } : {}) });
    painter.sendOp({ ...line(`between-${i}`), ...(layerId ? { layerId } : {}) });
  }
  await settle(painter, friend);
}

test("fill_denied names the refused fill and says whether small fills still fit", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("RD");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await fillBigBudget(painter, friend);
    assert.equal(fillsOf(friend).length, FILL_BIG_PAGES_PER_FRAME);
    await sleep(1200); // the per-socket fill rate
    const from = painter.messages.length;
    painter.sendOp({ ...PAGE_FILL, color: "#e9c46a", ref: 41 });
    painter.sendOp({ ...SMALL_FILL, ref: 42 });
    const denied = await painter.waitFor((message) => message.type === "fill_denied" && painter.messages.indexOf(message) >= from, { label: "fill_denied" });
    assert.equal(denied.ref, 41, "the reply names the refused fill");
    assert.equal(denied.reason, "fill_cap", "small fills still fit");
    await settle(painter, friend);
    const relayed = fillsOf(friend);
    assert.equal(relayed.length, FILL_BIG_PAGES_PER_FRAME + 1, "the small fill made right after it lands");
    assert.equal("ref" in relayed.at(-1), false, "the painter's number is never relayed");
    assert.equal(painter.all("fill_denied").length, 1);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a duplicated layer's fills count against the frame's fill budget", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("RL");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    const frameId = host.last("history").frames[0].id;
    const layerId = baseLayer(host);
    // One big fill: a copy fits.
    host.sendOp({ ...PAGE_FILL, layerId });
    await settle(host, friend);
    let from = host.messages.length;
    host.send({ type: "layer_dup", frameId, layerId });
    let answer = await host.waitFor((message) => (message.type === "layer_dup" || message.type === "layer_denied") && host.messages.indexOf(message) >= from, { label: "dup answer" });
    assert.equal(answer.type, "layer_dup", "a layer with one big fill can be copied");
    // Up to the big-fill budget on the base layer (the copy holds one page already).
    await sleep(1200);
    for (let i = 0; i < FILL_BIG_PAGES_PER_FRAME - 3; i += 1) {
      host.sendOp({ ...PAGE_FILL, color: i % 2 ? "#111111" : "#eeeeee", layerId });
      host.sendOp({ ...line(`b-${i}`), layerId });
    }
    await settle(host, friend);
    from = host.messages.length;
    host.send({ type: "layer_dup", frameId, layerId });
    answer = await host.waitFor((message) => (message.type === "layer_dup" || message.type === "layer_denied") && host.messages.indexOf(message) >= from, { label: "dup answer" });
    assert.equal(answer.type, "layer_denied", "copying would pass the frame's fill budget");
    assert.match(answer.reason, /fills/);
    const late = await joinRoom(server, clients, room, { name: "late" });
    const stored = late.last("history").ops.filter((op) => op.kind === "fill").length;
    assert.equal(stored, 2 + FILL_BIG_PAGES_PER_FRAME - 3, "no fill was copied by the refused Dup");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("fun mode and flatten are refused when they would change a fill; allowed otherwise", async () => {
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
    const ask = async (host, message, types) => {
      const from = host.messages.length;
      host.send(message);
      return host.waitFor((reply) => types.includes(reply.type) && host.messages.indexOf(reply) >= from, { label: types.join("/") });
    };
    // A fill on the upper layer: fun mode stays off, flatten is refused.
    const a = await setup("RFA");
    a.host.sendOp({ ...line("a-low"), layerId: a.lower });
    a.host.sendOp({ ...SMALL_FILL, layerId: a.upper });
    await sleep(200);
    let answer = await ask(a.host, { type: "set_brush_mode", brushMode: "fun" }, ["brush_mode_state", "layer_denied"]);
    assert.equal(answer.type, "layer_denied");
    assert.match(answer.reason, /fills/);
    answer = await ask(a.host, { type: "layer_flatten", frameId: a.frameId }, ["layer_flatten", "layer_denied"]);
    assert.equal(answer.type, "layer_denied");
    // A base-layer fill after upper-layer ink: refused too.
    const b = await setup("RFB");
    b.host.sendOp({ ...line("b-up"), layerId: b.upper });
    b.host.sendOp({ ...SMALL_FILL, layerId: b.lower });
    await sleep(200);
    answer = await ask(b.host, { type: "set_brush_mode", brushMode: "fun" }, ["brush_mode_state", "layer_denied"]);
    assert.equal(answer.type, "layer_denied");
    // A base-layer fill before any upper ink: fun mode goes ahead and collapses the stack.
    const c = await setup("RFC");
    c.host.sendOp({ ...SMALL_FILL, layerId: c.lower });
    c.host.sendOp({ ...line("c-up"), layerId: c.upper });
    await sleep(200);
    answer = await ask(c.host, { type: "set_brush_mode", brushMode: "fun" }, ["brush_mode_state", "layer_denied"]);
    assert.equal(answer.type, "brush_mode_state");
    assert.equal(answer.brushMode, "fun");
    assert.equal(answer.frames[0].layers.length, 1);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
