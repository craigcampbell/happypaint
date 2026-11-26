/* eslint-env node */
// Fill fix round 3, D1: what a stream of refused fills (and refused fun-mode
// toggles) costs the server in a room at the 20,000-op history cap.
//
//   node --test test/fill-load.integration.mjs
//
// Before the fix every fill a socket sent, refused or not, read the frame's
// whole history before any fill budget applied (~6 ms each at 20,000 ops):
// ten anonymous sockets at the ordinary op rate held the server's one core,
// and a painter pinging from ANOTHER room waited seconds for an answer. A
// refused fun-mode toggle read the history too, with no rate limit at all.
// Now a fill spends its socket's fill budget first and the room keeps running
// fill totals (server/fillLedger.js), and fun mode's answer is kept until the
// history changes. The bounds below are loose (tens of times what the fixed
// server needs, and far under what the old one took), so a busy machine does
// not fail them by chance.
//
// server.js runs on an OS-assigned port with a scratch DATA_DIR and every
// account and paid setting empty (test/harness/botsServer.mjs); the room is
// written to disk first, as a previous run of the server would leave it.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME } from "../src/utils/fill.js";
import { freshCode, joinRoom, scratchDataDir, sleep, startServer, storedOp, writeRoomFiles } from "./harness/botsServer.mjs";

const HISTORY = 20000;
const PAGE_BOX = [0, 0, 4000, 2500];
const pageFill = (extra = {}) => ({ kind: "fill", v: 1, x: 20, y: 20, color: "#03a9f4", opacity: 1, tolerance: 0.16, box: PAGE_BOX, n: 9000000, ...extra });

// A private room at the history cap: HISTORY - k little strokes, then k
// whole-page fills (a stroke between each, so none is a recolour). The frame's
// big-fill budget is then used up: every further big fill is refused.
function seedCapRoom(dataDir, code, { layers = null, upperFill = false } = {}) {
  const base = [];
  let opId = 0;
  const fills = FILL_BIG_PAGES_PER_FRAME;
  const strokes = HISTORY - fills * 2 - (upperFill ? 1 : 0);
  for (let i = 0; i < strokes; i += 1) {
    opId += 1;
    const op = storedOp(opId, "useed", `seed${opId}`);
    op.points = [{ x: 50 + ((i * 37) % 3900), y: 50 + ((i * 53) % 2400), pressure: 0.5 }, { x: 58 + ((i * 37) % 3900), y: 56 + ((i * 53) % 2400), pressure: 0.5 }];
    base.push(op);
  }
  for (let i = 0; i < fills; i += 1) {
    opId += 1;
    base.push({ ...pageFill({ x: 10 + i, color: i % 2 ? "#ffeb3b" : "#4caf50" }), layerId: "L0", userId: "useed", opId });
    opId += 1;
    base.push(storedOp(opId, "useed", `between${opId}`));
  }
  if (upperFill) {
    opId += 1;
    base.push({ ...pageFill({ x: 2000, y: 1250, color: "#ff0000" }), layerId: "L1", userId: "useed", opId });
  }
  const meta = { audience: "friends", listed: false, opCount: base.length };
  if (layers) meta.frames = [{ id: "f0", durationMs: 1000, sceneId: null, layers }];
  writeRoomFiles(dataDir, code, { meta, base });
  return base.length;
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

// Ping from `pinger` every 50 ms while `tick()` runs `perSecond` times a
// second for `ms`; answers the ping round trips and the server's CPU.
async function measure(server, pinger, { ms, perSecond, tick }) {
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
  let step = 0;
  while (performance.now() - t0 < ms) {
    tick(step);
    step += 1;
    await sleep(1000 / perSecond);
  }
  clearInterval(pingTimer);
  await sleep(400); // let the last answers come back
  const wall = performance.now() - t0;
  const cpu = cpu0 == null ? null : cpuMs(server.child.pid) - cpu0;
  pinger.ws.off("message", onMessage);
  // A ping still waiting when the window ends counts as one that long.
  if (pending != null) rtts.push(performance.now() - pending);
  return { p50: percentile(rtts, 0.5), p95: percentile(rtts, 0.95), pings: rtts.length, cpu, cpuShare: cpu == null ? null : cpu / wall };
}

test("ten sockets sending refused whole-page fills at the op rate leave the server free (D1)", async () => {
  const dataDir = scratchDataDir();
  const room = freshCode("LD");
  const stored = seedCapRoom(dataDir, room);
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const pinger = await joinRoom(server, clients, freshCode("PG"), { name: "pinger" });
    const attackers = [];
    for (let i = 0; i < 10; i += 1) attackers.push(await joinRoom(server, clients, room, { name: `a${i}` }));
    assert.equal(attackers[0].last("history").ops.length, stored, "the room is at its cap");
    // A refused fill is answered (the budget is really full).
    attackers[0].sendOp(pageFill({ ref: 1 }));
    const denied = await attackers[0].waitFor((message) => message.type === "fill_denied", { timeoutMs: 5000, label: "fill_denied" });
    assert.equal(denied.reason, "fill_cap");
    await sleep(1500);
    const quiet = await measure(server, pinger, { ms: 2000, perSecond: 30, tick: () => {} });
    const flood = await measure(server, pinger, {
      ms: 4000,
      perSecond: 30,
      tick: (step) => {
        for (const attacker of attackers) attacker.sendOp(pageFill({ x: 20 + (step % 50), color: step % 2 ? "#9c27b0" : "#03a9f4", ref: step }));
      },
    });
    const line = (label, m) => `${label}: ping p50 ${m.p50.toFixed(1)} ms, p95 ${m.p95.toFixed(1)} ms (${m.pings} pings)${m.cpu == null ? "" : `, server CPU ${Math.round(m.cpuShare * 100)}% of a core`}`;
    console.log(line("quiet", quiet));
    console.log(line("10 sockets x 30 refused fills/s", flood));
    // Before the fix: p95 in seconds, a whole core (and a handful of pings).
    assert.ok(flood.pings >= 40, `the pinger got its answers (${flood.pings} pings in 4 s)`);
    assert.ok(flood.p95 < 60, `a painter in another room still gets answers quickly (p95 ${flood.p95.toFixed(1)} ms)`);
    if (flood.cpu != null) assert.ok(flood.cpuShare < 0.6, `the server is not held busy (${Math.round(flood.cpuShare * 100)}% of a core)`);
    // Each socket's fill budget (a burst of 10, then 2 a second) answered that
    // many fills and dropped the rest unread (before: every one of ~1,200).
    const replies = attackers.reduce((sum, attacker) => sum + attacker.all("fill_denied").length, 0);
    assert.ok(replies <= 10 * (10 + 2 * 5) + 1, `refused fills past each socket's fill budget are dropped (${replies} replies)`);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a stream of refused fun-mode toggles costs about what any small message costs (D1)", async () => {
  const dataDir = scratchDataDir();
  const room = freshCode("LM");
  const layers = [
    { id: "L0", name: "Canvas", visible: true, opacity: 1, locked: false },
    { id: "L1", name: "Layer 2", visible: true, opacity: 1, locked: false },
  ];
  seedCapRoom(dataDir, room, { layers, upperFill: true });
  const server = await startServer({}, { dataDir });
  const clients = [];
  try {
    const pinger = await joinRoom(server, clients, freshCode("PG"), { name: "pinger" });
    const member = await joinRoom(server, clients, room, { name: "member" });
    assert.equal(member.last("history").frames[0].layers.length, 2);
    member.send({ type: "set_brush_mode", brushMode: "fun" });
    const denied = await member.waitFor((message) => message.type === "layer_denied", { timeoutMs: 5000, label: "layer_denied" });
    assert.match(denied.reason, /fills/);
    await sleep(500);
    const burst = (message) => (step) => {
      for (let i = 0; i < 4; i += 1) member.send(message);
      return step;
    };
    // 200 messages a second each: a toggle the room ignores, then the refused fun mode.
    const wet = await measure(server, pinger, { ms: 3000, perSecond: 50, tick: burst({ type: "set_wet", wet: false }) });
    const fun = await measure(server, pinger, { ms: 3000, perSecond: 50, tick: burst({ type: "set_brush_mode", brushMode: "fun" }) });
    console.log(`set_wet x200/s: CPU ${wet.cpu} ms, p95 ${wet.p95.toFixed(1)} ms; refused set_brush_mode 'fun' x200/s: CPU ${fun.cpu} ms, p95 ${fun.p95.toFixed(1)} ms`);
    assert.ok(fun.p95 < 60, `pings stay quick (p95 ${fun.p95.toFixed(1)} ms)`);
    // Before the fix: ~0.9 ms of extra CPU per refused toggle (a read of the whole history).
    if (fun.cpu != null) assert.ok(fun.cpu - wet.cpu < 0.3 * 600, `a refused toggle costs no history read (${fun.cpu} vs ${wet.cpu} ms for ~600 messages)`);
    assert.equal(member.last("brush_mode_state")?.brushMode === "fun", false, "the room stays out of fun mode");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
