// A Line / Rectangle / Ellipse made in a symmetry room carries the room's
// symmetry in its opts, on the wire and in the stored history (bugfix spec
// step 13), against a real server.
//
//   node --test test/shape-symmetry.integration.mjs
//
// server.js runs on an OS-assigned port with its own scratch DATA_DIR and
// every account and paid setting empty (test/harness/botsServer.mjs). The
// pixels (painter, friend, late joiner and the live view) are checked by
// scripts/view-and-shapes-verify.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { freshCode, joinRoom, startServer } from "./harness/botsServer.mjs";

const SHAPE = { kind: "shape", tool: "rect", start: { x: 400, y: 300 }, end: { x: 900, y: 700 }, opts: { color: "#e63946", size: 12, opacity: 1, fillShape: false } };
const shapeOps = (client) => client.all("op").map((message) => message.op).filter((op) => op.kind === "shape");

test("a shape's symmetry travels in its canonical form, is stored, and junk means none", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("SY");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    const sent = [
      { ...SHAPE, opts: { ...SHAPE.opts, symmetry: { mode: "quad", copies: 4 } } },
      { ...SHAPE, tool: "ellipse", opts: { ...SHAPE.opts, symmetry: { mode: "radial", copies: 99 } } },
      { ...SHAPE, tool: "line", opts: { ...SHAPE.opts, symmetry: "mirror" } },
      { ...SHAPE, opts: { ...SHAPE.opts, symmetry: { mode: "spiral", copies: 12 } } },
      { ...SHAPE, opts: { ...SHAPE.opts, symmetry: { mode: "none" } } },
      { ...SHAPE }, // no symmetry at all: exactly as before
    ];
    for (const op of sent) painter.sendOp(op);
    await friend.waitFor(() => shapeOps(friend).length >= sent.length, { timeoutMs: 4000, label: "every shape" });
    const got = shapeOps(friend).map((op) => op.opts.symmetry ?? null);
    assert.deepEqual(got, [
      { mode: "quad", copies: 4 },
      { mode: "radial", copies: 8 },
      { mode: "mirror", copies: 2 },
      null,
      null,
      null,
    ]);
    // Everything else about the shape is untouched.
    const last = shapeOps(friend).at(-1);
    assert.deepEqual({ kind: last.kind, tool: last.tool, start: last.start, end: last.end, opts: last.opts }, SHAPE);
    assert.equal("symmetry" in shapeOps(friend)[3].opts, false, "a symmetry that means none is dropped, not stored");

    const joiner = await joinRoom(server, clients, room, { name: "late" });
    const stored = joiner.last("history").ops.filter((op) => op.kind === "shape");
    assert.deepEqual(stored, shapeOps(friend), "a late joiner replays the same ops");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("the ink-only room still refuses shapes, symmetric or not", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const painter = await joinRoom(server, clients, "INKTOBER", { name: "painter" });
    const friend = await joinRoom(server, clients, "INKTOBER", { name: "friend" });
    painter.sendOp({ ...SHAPE, opts: { ...SHAPE.opts, symmetry: { mode: "quad", copies: 4 } } });
    const ink = {
      kind: "draw", strokeId: "ink-after", end: true,
      points: [{ x: 100, y: 100, pressure: 0.5 }, { x: 300, y: 120, pressure: 0.5 }],
      settings: { brush: "ink", color: "#111111", size: 8, opacity: 1, variation: 0, seed: 3 },
    };
    painter.sendOp(ink);
    await friend.waitFor((message) => message.type === "op" && message.op.strokeId === "ink-after", { timeoutMs: 4000, label: "the ink stroke" });
    assert.equal(shapeOps(friend).length, 0);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
