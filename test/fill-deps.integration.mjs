// A fill never outlives the outline it was poured into, and a room's fills
// stay cheap to replay (fix round 1, defects D1, D2, D3), against a real
// server.
//
//   node --test test/fill-deps.integration.mjs
//
// Every server here runs server.js on an OS-assigned port with its own scratch
// DATA_DIR and every account and paid setting empty (test/harness/botsServer.mjs).
// The pixels (clipped replays, a local Undo) are checked in a browser by
// scripts/fill-share-verify.mjs (section "vanish").
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME, FILL_PAGES_PER_FRAME } from "../src/utils/fill.js";
import { freshCode, joinRoom, readRoomHistory, sleep, startServer } from "./harness/botsServer.mjs";

// An outline (a Rectangle 100..300) and a fill poured inside it; a fill far away.
const OUTLINE = { kind: "shape", tool: "rect", start: { x: 100, y: 100 }, end: { x: 300, y: 300 }, opts: { color: "#111111", size: 8, opacity: 1 } };
const INSIDE = { kind: "fill", v: 1, x: 200, y: 200, color: "#e63946", opacity: 1, tolerance: 0.16, box: [105, 105, 191, 191], n: 191 * 191 };
const FAR = { kind: "fill", v: 1, x: 3000, y: 2000, color: "#457b9d", opacity: 1, tolerance: 0.16, box: [2970, 1970, 60, 60], n: 3600 };
const PAGE_FILL = { kind: "fill", v: 1, x: 50, y: 50, color: "#2a9d8f", opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 4000 * 2500 - 191 * 191 };
const line = (strokeId, x = 2000, y = 1200) => ({
  kind: "draw", strokeId, end: true,
  points: [{ x, y, pressure: 0.5 }, { x: x + 40, y: y + 10, pressure: 0.5 }],
  settings: { brush: "marker", color: "#223344", size: 12, opacity: 1, variation: 0, seed: 7 },
});
const opsOf = (client, kind) => client.all("op").map((message) => message.op).filter((op) => op.kind === kind);

async function sendAndSettle(from, to, ops) {
  const marker = `settle-${Math.random().toString(36).slice(2, 8)}`;
  for (const op of ops) from.sendOp(op);
  from.sendOp(line(marker, 3500, 300));
  await to.waitFor((message) => message.type === "op" && message.op.strokeId === marker, { timeoutMs: 4000, label: marker });
}

async function rebuild(client, from, extra = () => true) {
  return client.waitFor((message) => message.type === "history" && client.messages.indexOf(message) >= from && extra(message), { label: "the rebuild" });
}

test("hiding an outline hides the fill poured into it, and restoring it brings both back", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FD");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const guest = await joinRoom(server, clients, room, { name: "guest" });
    await sendAndSettle(guest, host, [OUTLINE, INSIDE, FAR]);
    const outline = opsOf(host, "shape")[0];
    const [inside, far] = opsOf(host, "fill");
    assert.ok(outline && inside && far);

    let from = guest.messages.length;
    host.modHide([outline.opId]);
    let ops = (await rebuild(guest, from)).ops;
    assert.equal(ops.some((op) => op.opId === outline.opId), false, "the outline is hidden");
    assert.equal(ops.some((op) => op.opId === inside.opId), false, "the fill inside it goes with it");
    assert.equal(ops.some((op) => op.opId === far.opId), true, "a fill elsewhere stays");
    // A late joiner sees the same.
    const late = await joinRoom(server, clients, room, { name: "late" });
    assert.equal(late.last("history").ops.some((op) => op.opId === inside.opId), false);

    from = guest.messages.length;
    host.modRestore([outline.opId]);
    ops = (await rebuild(guest, from, (message) => message.restored === true)).ops;
    assert.equal(ops.some((op) => op.opId === outline.opId) && ops.some((op) => op.opId === inside.opId), true, "both come back");

    // A fill hidden on its own stays hidden when the outline comes back.
    from = guest.messages.length;
    host.modHide([inside.opId]);
    await rebuild(guest, from);
    from = guest.messages.length;
    host.modHide([outline.opId]);
    await rebuild(guest, from);
    from = guest.messages.length;
    host.modRestore([outline.opId]);
    ops = (await rebuild(guest, from, (message) => message.restored === true)).ops;
    assert.equal(ops.some((op) => op.opId === outline.opId), true);
    assert.equal(ops.some((op) => op.opId === inside.opId), false, "hidden on its own: still hidden");
    from = guest.messages.length;
    host.modRestore([inside.opId]);
    ops = (await rebuild(guest, from, (message) => message.restored === true)).ops;
    assert.equal(ops.some((op) => op.opId === inside.opId), true);

    // A fill made AFTER the outline was hidden never saw it, so it stays.
    from = guest.messages.length;
    host.modHide([outline.opId]);
    await rebuild(guest, from);
    await sendAndSettle(guest, host, [{ ...INSIDE, color: "#ffb703", box: [0, 0, 4000, 2500], n: 4000 * 2500 - 3600 }]);
    const after = opsOf(host, "fill").at(-1);
    const late2 = await joinRoom(server, clients, room, { name: "late2" });
    assert.equal(late2.last("history").ops.some((op) => op.opId === after.opId), true, "a fill made while the outline was hidden stays");

    // The hidden-with link survives a restart: restoring the outline then brings its fill back.
    await Promise.all(clients.splice(0).map((client) => client.close()));
    const dataDir = server.dataDir;
    await server.stop({ keep: true });
    const again = await startServer({}, { dataDir });
    try {
      const host2 = await joinRoom(again, clients, room, { name: "host2" });
      assert.equal(host2.connected.isHost, true);
      assert.equal(host2.last("history").ops.some((op) => op.opId === inside.opId), false, "still hidden with its outline after a restart");
      const watcher = await joinRoom(again, clients, room, { name: "watcher" });
      from = watcher.messages.length;
      host2.modRestore([outline.opId]);
      ops = (await rebuild(watcher, from, (message) => message.restored === true)).ops;
      assert.equal(ops.some((op) => op.opId === inside.opId), true, "back with its outline after a restart");
    } finally {
      await Promise.all(clients.map((client) => client.close().catch(() => {})));
      await again.stop();
    }
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop().catch(() => {});
  }
});

test("removing an outline removes the fill poured into it", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FV");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const guest = await joinRoom(server, clients, room, { name: "guest" });
    await sendAndSettle(guest, host, [OUTLINE, INSIDE, FAR]);
    const outline = opsOf(host, "shape")[0];
    const [inside, far] = opsOf(host, "fill");
    const from = guest.messages.length;
    host.modRemove([outline.opId]);
    const ops = (await rebuild(guest, from)).ops;
    assert.equal(ops.some((op) => op.opId === outline.opId || op.opId === inside.opId), false);
    assert.equal(ops.some((op) => op.opId === far.opId), true);
    // Restoring cannot bring removed ops back.
    host.modRestore([outline.opId, inside.opId]);
    await sleep(200);
    const late = await joinRoom(server, clients, room, { name: "late" });
    assert.equal(late.last("history").ops.some((op) => op.opId === inside.opId), false);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("when the history cap trims an outline, the fill poured into it goes too, for joiners and after a restart", async () => {
  const server = await startServer({ MAX_HISTORY: "30" });
  const clients = [];
  try {
    const room = freshCode("FT");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await sendAndSettle(painter, friend, [OUTLINE, INSIDE, FAR]);
    const [inside, far] = opsOf(friend, "fill");
    // 26 small strokes far from both: with the settle markers the history passes 30 ops.
    for (let i = 0; i < 26; i += 1) friend.sendOp(line(`s${i}`, 1500 + (i % 10) * 50, 1200 + Math.floor(i / 10) * 50));
    await sendAndSettle(friend, painter, []);
    await sleep(150);
    const late = await joinRoom(server, clients, room, { name: "late" });
    const ops = late.last("history").ops;
    assert.equal(ops.some((op) => op.kind === "shape"), false, "the outline was trimmed");
    assert.equal(ops.some((op) => op.opId === inside.opId), false, "the fill inside it went with it");
    assert.equal(ops.some((op) => op.opId === far.opId), true, "a fill elsewhere stays");
    await Promise.all(clients.splice(0).map((client) => client.close()));
    const dataDir = server.dataDir;
    await server.stop({ keep: true });
    assert.equal(readRoomHistory(dataDir, room).some((op) => op.opId === inside.opId), false, "not on disk either");
    const again = await startServer({ MAX_HISTORY: "30" }, { dataDir });
    try {
      const back = await joinRoom(again, clients, room, { name: "after-restart" });
      assert.equal(back.last("history").ops.some((op) => op.opId === inside.opId), false);
      assert.equal(back.last("history").ops.some((op) => op.opId === far.opId), true);
    } finally {
      await Promise.all(clients.map((client) => client.close().catch(() => {})));
      await again.stop();
    }
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop().catch(() => {});
  }
});

test("a background fill stays when the doodles it flowed around go: hidden, removed or trimmed at the cap (fix round 2, D1/D2)", async () => {
  const server = await startServer({ MAX_HISTORY: "40" });
  const clients = [];
  try {
    const room = freshCode("FG");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const guest = await joinRoom(server, clients, room, { name: "guest" });
    // Two small doodles, then a fill of the page around them.
    await sendAndSettle(guest, host, [line("doodle-a", 1000, 800), line("doodle-b", 3000, 1800), PAGE_FILL]);
    const background = opsOf(host, "fill")[0];
    const doodle = opsOf(host, "draw").find((op) => op.strokeId === "doodle-a");
    // Hiding one doodle leaves the background fill.
    let from = guest.messages.length;
    host.modHide([doodle.opId]);
    let ops = (await rebuild(guest, from)).ops;
    assert.equal(ops.some((op) => op.opId === doodle.opId), false, "the doodle is hidden");
    assert.equal(ops.some((op) => op.opId === background.opId), true, "the background fill stays");
    from = guest.messages.length;
    host.modRestore([doodle.opId]);
    await rebuild(guest, from, (message) => message.restored === true);
    // Removing it leaves the background fill too.
    from = guest.messages.length;
    host.modRemove([doodle.opId]);
    ops = (await rebuild(guest, from)).ops;
    assert.equal(ops.some((op) => op.opId === background.opId), true, "removing a doodle keeps the background fill");
    // Fill the room to its cap with small strokes (far from everything), then
    // one op past it: the oldest op (the other doodle) is trimmed, the
    // background fill stays. (History now: doodle-b, the fill, a marker.)
    for (let i = 0; i < 37; i += 1) guest.sendOp(line(`cap-${i}`, 200 + (i % 10) * 350, 200 + Math.floor(i / 10) * 500));
    await sendAndSettle(guest, host, []);
    await sleep(150);
    let late = await joinRoom(server, clients, room, { name: "late" });
    ops = late.last("history").ops;
    assert.equal(ops.some((op) => op.strokeId === "doodle-b"), false, "the other doodle was trimmed");
    assert.equal(ops.some((op) => op.opId === background.opId), true, "the background fill outlives the trim");
    // A background fill made at the cap is stored, and stays stored.
    await sendAndSettle(guest, host, [{ ...PAGE_FILL, x: 60, color: "#264653" }]);
    const atCap = opsOf(host, "fill").at(-1);
    for (let i = 0; i < 5; i += 1) guest.sendOp(line(`more-${i}`, 3600, 300 + i * 100));
    await sendAndSettle(guest, host, []);
    await sleep(150);
    late = await joinRoom(server, clients, room, { name: "late2" });
    ops = late.last("history").ops;
    assert.equal(ops.length <= 40, true, "the room is at its cap");
    assert.equal(ops.some((op) => op.opId === atCap.opId), true, "a background fill made at the cap is stored");
    // The outline rule still holds at the cap: an outline and its fill, then trimmed away.
    await sendAndSettle(guest, host, [OUTLINE, INSIDE]);
    const inside = opsOf(host, "fill").at(-1);
    for (let i = 0; i < 45; i += 1) guest.sendOp(line(`push-${i}`, 2200 + (i % 9) * 150, 2100 + Math.floor(i / 9) * 60));
    await sendAndSettle(guest, host, []);
    await sleep(150);
    late = await joinRoom(server, clients, room, { name: "late3" });
    ops = late.last("history").ops;
    assert.equal(ops.some((op) => op.kind === "shape"), false, "the outline was trimmed");
    assert.equal(ops.some((op) => op.opId === inside.opId), false, "the fill inside it went with it");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test(`a frame holds ${FILL_BIG_PAGES_PER_FRAME} pages of big fills, ${FILL_PAGES_PER_FRAME} in all; a recolour is free; a false recolour claim is dropped`, async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("FC");
    const painter = await joinRoom(server, clients, room, { name: "painter" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    // A false chain claim (the fill before it covers other pixels): stored without it.
    await sendAndSettle(painter, friend, [FAR, { ...INSIDE, chain: 1 }]);
    assert.equal("chain" in opsOf(friend, "fill")[1], false, "the claim is dropped");
    // Whole-page fills up to the big-fill budget (a stroke between each, so
    // none is a recolour); the two small fills already in do not count there.
    const pages = FILL_BIG_PAGES_PER_FRAME;
    for (let i = 0; i < pages; i += 1) {
      painter.sendOp({ ...PAGE_FILL, color: i % 2 ? "#2a9d8f" : "#264653" });
      painter.sendOp(line(`between-${i}`));
      if (i === 6) await sleep(1200); // the per-socket fill rate (burst 10)
    }
    await sendAndSettle(painter, friend, []);
    assert.equal(opsOf(friend, "fill").length, 2 + pages, "every fill inside the budget lands");
    await sleep(600);
    const from = painter.messages.length;
    painter.sendOp({ ...PAGE_FILL, color: "#e9c46a" });
    const denied = await painter.waitFor((message) => message.type === "fill_denied" && painter.messages.indexOf(message) >= from, { label: "fill_denied" });
    assert.equal(denied.reason, "fill_cap");
    await sendAndSettle(painter, friend, []);
    assert.equal(opsOf(friend, "fill").length, 2 + pages, "the fill over the budget is not relayed");
    // A small fill still fits (the room keeps space for them), and a recolour
    // of it right after (same box and count, nothing between on its layer) is
    // free and keeps its claim.
    await sleep(1100);
    await sendAndSettle(painter, friend, [{ ...FAR, x: 3010, color: "#000000" }, { ...FAR, x: 3020, color: "#ffffff", chain: 1 }]);
    assert.equal(opsOf(friend, "fill").length, 4 + pages, "a small fill and its recolour land");
    const recolour = opsOf(friend, "fill").at(-1);
    assert.equal(recolour.chain, 1, "a true recolour keeps its claim");
    assert.equal(recolour.color, "#ffffff");
    // A late joiner gets every stored fill.
    const late = await joinRoom(server, clients, room, { name: "late" });
    assert.equal(late.last("history").ops.filter((op) => op.kind === "fill").length, 4 + pages);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("a small fill leaves the rest of the page to Messy Bots (it used to mark the whole page as paint)", async () => {
  const server = await startServer({ MESSY_COUNTDOWN_MS: "300", MESSY_ROUND_MS: "1500" });
  const clients = [];
  try {
    const room = freshCode("FB");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const friend = await joinRoom(server, clients, room, { name: "friend" });
    await host.waitFor((message) => message.type === "bots_state", { label: "bots_state" });
    // A small Ellipse near a corner, filled.
    await sendAndSettle(host, friend, [
      { kind: "shape", tool: "ellipse", start: { x: 100, y: 100 }, end: { x: 280, y: 280 }, opts: { color: "#111111", size: 6, opacity: 1 } },
      { kind: "fill", v: 1, x: 190, y: 190, color: "#e76f51", opacity: 1, tolerance: 0.16, box: [104, 104, 173, 173], n: 23000 },
    ]);
    const from = host.messages.length;
    host.sendBots("messy_start");
    const states = [];
    const end = await host.waitFor((message) => {
      if (message.type === "messy_state" && host.messages.indexOf(message) >= from) states.push(message.messy?.phase);
      return (message.type === "messy_state" && message.messy?.phase === "done" && host.messages.indexOf(message) >= from)
        || (message.type === "bots_denied" && host.messages.indexOf(message) >= from);
    }, { timeoutMs: 15_000, label: "the round" });
    assert.notEqual(end.type, "bots_denied", JSON.stringify(end));
    assert.ok(states.includes("playing"), `the round plays (${states.join(" -> ")})`);
    assert.notEqual(end.messy?.reason, "no_room");
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});
