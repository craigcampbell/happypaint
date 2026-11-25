// Messy Bots and the moderation side of paint bots, against a real server.
//
//   node --test test/messy-bots.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR and every paid or outside service switched off
// (test/harness/botsServer.mjs). Never point this at a live site.
//
// The items are numbered as in the feature's test plan: the round (1 to 9 and
// 16 to 20), the "Play Messy Bots" entry point and its solo room (10 to 13),
// moderation (14) and the Wall label (15).
//
// The test servers run their bots 25 times faster than a real one, with a
// 150 ms countdown, a 2.5 s round and a 600 ms result (botsServer.mjs); a
// test that has to act inside a round asks for a longer one.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { MESS_INKS, brushSettings } from "../server/botDoodles.js";
import { adminFetch, freshCode, joinRoom, readRoomMeta, roster, scratchDataDir, sleep, startServer, watchRoom } from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";

const isBotOp = (op) => String(op.userId).startsWith("bot:");
const botOpsOf = (client) => client.all("op").map((message) => message.op).filter(isBotOp);

// A waitFor test that only looks at messages arriving from now on.
function fromNow(client, test) {
  const from = client.messages.length;
  return (message) => test(message) && client.messages.indexOf(message) >= from;
}

function nextBotsState(client, test, label) {
  return client.waitFor(fromNow(client, (message) => message.type === "bots_state" && test(message)), { timeoutMs: 6000, label });
}

async function doodleOn(host) {
  const told = nextBotsState(host, (message) => message.doodle === true && message.bots.length > 0, "bots_state with bots");
  host.sendBots("doodle_on");
  return told;
}

function personOp(strokeId, points, seed = 1) {
  return { kind: "draw", strokeId, end: true, points, settings: brushSettings("marker", "#225577", 12, seed) };
}

// ---- The round ----------------------------------------------------------------------

const PAGE = { w: 4000, h: 2500 };
const FAST_OPS = { OP_RATE_PER_SEC: "5000", OP_RATE_BURST: "5000" };
const RUBBER = { brush: "eraser", color: "#000000", size: 120, opacity: 1, variation: 0, seed: 3 };
const ENGINE_COMPLAINT = /\[(room-bots|messy-bots)\]/; // what the engine writes when something goes wrong
const isGameOp = (op) => /^bot:(pip|fern|momo|zed):messy$/.test(String(op.userId));
const isMessOp = (op) => isGameOp(op) && op.settings.brush !== "eraser";
const opsOf = (client) => client.all("op").map((message) => message.op);

function rubOp(strokeId, points, end = true) {
  const op = { kind: "draw", strokeId, points: points.map((point) => ({ x: point.x, y: point.y, pressure: 0.5 })), settings: RUBBER };
  if (end) op.end = true;
  return op;
}

function shortLine(x, y, length = 40) {
  return [{ x, y, pressure: 0.5 }, { x: x + length / 2, y: y + 6, pressure: 0.5 }, { x: x + length, y, pressure: 0.5 }];
}

// The round as a client has heard it so far: every non-empty messy_state.
function roundStates(client) {
  return client.all("messy_state").map((message) => message.messy).filter(Boolean);
}

// Wait for the round to reach a phase, looking only at messages from index `after` on.
async function waitPhase(client, phase, { timeoutMs = 15_000, after = 0 } = {}) {
  const message = await client.waitFor(
    (entry) => entry.type === "messy_state" && Boolean(entry.messy) && entry.messy.phase === phase && client.messages.indexOf(entry) >= after,
    { timeoutMs, label: `the round to reach "${phase}"` },
  );
  return message.messy;
}

// The newest progress a client holds: a messy_state or a messy_tick.
function progressOf(client) {
  for (let i = client.messages.length - 1; i >= 0; i -= 1) {
    const message = client.messages[i];
    if (message.type === "messy_tick") return message;
    if (message.type === "messy_state" && message.messy) return message.messy;
  }
  return null;
}

function scoreOf(client, id = client.connected.userId) {
  const progress = progressOf(client);
  const row = progress ? progress.scores.find((entry) => entry.id === id) : null;
  return row ? row.count : 0;
}

// Mess strokes a client has seen finished: [{ strokeId, points }].
function finishedMess(client) {
  const strokes = new Map();
  for (const op of opsOf(client).filter(isMessOp)) {
    if (!strokes.has(op.strokeId)) strokes.set(op.strokeId, { strokeId: op.strokeId, points: [], end: false });
    const stroke = strokes.get(op.strokeId);
    stroke.points.push(...op.points);
    if (op.end) stroke.end = true;
  }
  return [...strokes.values()].filter((stroke) => stroke.end && stroke.points.length >= 20);
}

// The history a fresh joiner is given.
async function historyOf(server, clients, room, name = "joiner") {
  const joiner = await joinRoom(server, clients, room, { name });
  const ops = joiner.last("history").ops;
  await joiner.close();
  return ops;
}

async function untilClosed(child) {
  if (child.exitCode == null && child.signalCode == null) await once(child, "exit");
}

test("1. Phases: countdown, playing, sweeping, done; two bots make mess in mess colours inside a square play area", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    assert.equal((await host.waitFor((message) => message.type === "bots_state", { label: "bots_state at join" })).canPlay, true);
    host.sendBots("messy_start");
    const done = await waitPhase(host, "done");
    const states = roundStates(host);
    const phases = states.map((state) => state.phase).filter((phase, index, list) => phase !== list[index - 1]);
    assert.deepEqual(phases, ["countdown", "playing", "sweeping", "done"]);
    assert.equal(new Set(states.map((state) => state.roundId)).size, 1);
    assert.match(done.roundId, /^mb[0-9a-z]+$/);
    assert.equal(done.startedBy, host.connected.userName);
    for (const state of states) {
      assert.equal(Number.isInteger(state.msLeft) && state.msLeft >= 0 && state.msLeft <= state.totalMs, true, "msLeft is time left in the phase, never a clock time");
    }
    assert.deepEqual([states[0].msLeft, states[0].totalMs], [150, 150]);
    const playing = states.find((state) => state.phase === "playing");
    assert.deepEqual([playing.msLeft, playing.totalMs], [2500, 2500]);

    // The play area: a square of at most 1600 px, inside the page.
    const { area } = playing;
    assert.ok(area.w === area.h && area.w <= 1600 && area.w >= 1000, JSON.stringify(area));
    assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= PAGE.w && area.y + area.h <= PAGE.h);
    assert.deepEqual(area, { x: 1200, y: 450, w: 1600, h: 1600 }, "on an empty page: the middle");

    // The round's bots: labelled, under game ids, in the bots roster and nowhere else.
    const cast = host.all("bots_state").find((message) => message.bots.length === 3).bots;
    assert.deepEqual(cast.map((bot) => bot.role).sort(), ["helper", "messy", "messy"]);
    for (const bot of cast) {
      assert.match(bot.id, /^bot:(pip|fern|momo|zed):messy$/);
      assert.match(bot.name, / the bot$/);
    }
    assert.equal(roster(host).length, 1, "the roster of people is people");
    assert.equal(roster(host).some((user) => String(user.id).startsWith("bot:")), false);

    // The mess: ordinary draw ops by exactly two of them, in mess colours, inside the area.
    const mess = opsOf(host).filter(isMessOp);
    assert.ok(mess.length > 10, `${mess.length} mess ops`);
    assert.deepEqual([...new Set(mess.map((op) => op.userId))].sort(), cast.filter((bot) => bot.role === "messy").map((bot) => bot.id).sort());
    for (const op of mess) {
      assert.ok(MESS_INKS.includes(op.settings.color), op.settings.color);
      assert.equal(op.kind, "draw");
      assert.equal(op.settings.v, 3);
      assert.equal(Number.isInteger(op.settings.seed), true);
      assert.equal(typeof op.layerId, "string");
      for (const point of op.points) {
        assert.ok(point.x >= area.x && point.x <= area.x + area.w && point.y >= area.y && point.y <= area.y + area.h);
      }
    }
    assert.equal(opsOf(host).every((op) => isGameOp(op)), true, "nobody else drew");
    assert.ok(host.all("cursor").length > 0);
    for (const cursor of host.all("cursor")) assert.match(cursor.name, / the bot$/);

    // The result. Nobody rubbed anything out, so the helper's 45% is all that was cleaned: a loss.
    assert.ok(done.spots.total > 100, `${done.spots.total} spots`);
    assert.ok(done.spots.left > 0 && done.spots.left < done.spots.total);
    assert.deepEqual(done.result, { outcome: "loss", reason: null, cleanedPct: Math.round(100 * (1 - done.spots.left / done.spots.total)), drops: 1, reload: true });
    assert.deepEqual(done.scores.map((row) => [row.id, row.count > 0, row.bot === true]), [[host.connected.userId, false, false], [cast.find((bot) => bot.role === "helper").id, true, true]]);

    // The page comes back empty, the bots leave, and the result comes down.
    const doneAt = host.messages.findIndex((message) => message.type === "messy_state" && message.messy && message.messy.phase === "done");
    const reload = await host.waitFor((message) => message.type === "history" && host.messages.indexOf(message) > doneAt, { timeoutMs: 6000, label: "the reload, after the result" });
    assert.deepEqual(reload.ops, []);
    assert.equal(host.all("history").length, 2, "one picture at the join, one at the end of the round");
    assert.deepEqual(host.last("bots_state").bots, []);
    await host.waitFor((message) => message.type === "messy_state" && message.messy === null, { timeoutMs: 4000, label: "the result coming down" });
    assert.deepEqual(await historyOf(server, clients, host.room), []);
    // Never counted as people anywhere.
    const health = await (await fetch(`${server.base}/healthz`)).json();
    assert.equal(health.online.painting, 1);
    assert.equal(ENGINE_COMPLAINT.test(server.output()), false, "the engine logged no error");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("2. Scoring: rubbing the mess out with the eraser lowers the mess left and raises your count; a marker scores nothing", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "9000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host", userKey: "messy-score-device-0" });
    // Five people in the room: the helper's share is nought (item 3), so the
    // only thing that rubs anything out in this test is the host's own eraser.
    // Alone, the helper may take 45% and would often rub out the very scribble
    // this test is about to rub (the test waits 27 game seconds first).
    for (let i = 1; i < 5; i += 1) await joinRoom(server, clients, host.room, { name: `p${i}`, userKey: `messy-score-device-${i}` });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 2, { timeoutMs: 8000, label: "two finished scribbles" });
    const [first, second] = finishedMess(host);

    // A marker along a scribble: paint. A second later the count is still nought.
    host.sendOp(personOp("paint-over", first.points.slice(0, 40)));
    await sleep(1100);
    assert.equal(scoreOf(host), 0);
    assert.equal(progressOf(host).scores.find((row) => row.bot === true).count, 0, "with five people the helper rubs out nothing");

    // The eraser along the other scribble, in three ops of one stroke.
    const before = progressOf(host);
    const third = Math.ceil(second.points.length / 3);
    host.sendOp(rubOp("rub", second.points.slice(0, third), false));
    host.sendOp(rubOp("rub", second.points.slice(third, third * 2), false));
    host.sendOp(rubOp("rub", second.points.slice(third * 2), true));
    await host.waitFor(() => scoreOf(host) > 0, { timeoutMs: 4000, label: "the count to rise" });
    await sleep(700);
    const after = progressOf(host);
    const mine = scoreOf(host);
    assert.ok(mine >= 20, `${mine} spots for a whole scribble`);
    assert.ok(after.spots.total - after.spots.left >= (before.spots.total - before.spots.left) + mine, "the mess left fell by at least what was rubbed out");
    // Progress comes as messy_tick messages between the phase changes, two a second at most.
    const ticks = host.all("messy_tick");
    assert.ok(ticks.length >= 2);
    assert.deepEqual(Object.keys(ticks[0]).sort(), ["msLeft", "roundId", "scores", "spots", "type"]);
    const playedFor = 9000 - ticks.at(-1).msLeft;
    assert.ok(ticks.length <= playedFor / 500 + 2, `${ticks.length} ticks in ${playedFor} ms`);
    // Rubbing the same line again scores nothing more.
    host.sendOp(rubOp("rub-again", second.points.slice(0, third)));
    await sleep(900);
    assert.equal(scoreOf(host), mine);
    host.sendBots("messy_stop");
    const done = await waitPhase(host, "done");
    assert.equal(done.scores.find((row) => row.id === host.connected.userId).count, mine);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("3. Helper: alone, the helper rubs out some of the mess but never more than 45% of it; with five people it rubs out none", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const solo = await joinRoom(server, clients, freshCode("MB"), { name: "solo" });
    solo.sendBots("messy_start");
    const alone = await waitPhase(solo, "done");
    const helperAlone = alone.scores.find((row) => row.bot === true);
    assert.deepEqual([helperAlone.role, / the bot$/.test(helperAlone.name)], ["helper", true]);
    assert.ok(helperAlone.count > 0, "the helper helped");
    assert.ok(helperAlone.count <= 0.45 * alone.spots.total, `${helperAlone.count} of ${alone.spots.total}`);
    // During the round too: the helper is never ahead of its share.
    for (const tick of solo.all("messy_tick")) {
      assert.ok(tick.scores.find((row) => row.bot === true).count <= 0.45 * tick.spots.total);
    }

    const room = freshCode("MB");
    const five = [];
    for (let i = 0; i < 5; i += 1) five.push(await joinRoom(server, clients, room, { name: `p${i}`, userKey: `messy-device-${i}-key` }));
    five[0].sendBots("messy_start");
    const crowd = await waitPhase(five[0], "done");
    assert.ok(crowd.spots.total > 100);
    assert.equal(crowd.scores.find((row) => row.bot === true).count, 0, "five people need no helper");
    assert.equal(crowd.scores.length, 6, "five people and the helper");
    assert.equal(crowd.spots.left, crowd.spots.total, "nobody rubbed anything out");
    assert.deepEqual([crowd.result.outcome, crowd.result.drops], ["loss", 1]);
    assert.equal(opsOf(five[1]).filter((op) => isGameOp(op) && op.settings.brush === "eraser").length > 0, true, "the bots still sweep up at the end");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("4. Removal: after a round the room holds what was there before and what people painted, no bot op and no eraser stroke of the round", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "6000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    // A: a picture from before the round, in a corner of the page.
    for (let i = 0; i < 4; i += 1) host.sendOp(personOp(`before-${i}`, shortLine(200, 200 + i * 60, 300), i + 1));
    await member.waitFor(() => opsOf(member).filter((op) => /^before-/.test(op.strokeId)).length === 4, { label: "the picture from before" });

    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 1, { timeoutMs: 8000, label: "a finished scribble" });
    const [scribble] = finishedMess(host);
    // B: paint. E: eraser strokes, over the mess and over the old picture.
    member.sendOp(personOp("painted-in-round", shortLine(300, 2200, 400), 9));
    host.sendOp(rubOp("rub-mess", scribble.points.slice(0, 40)));
    member.sendOp(rubOp("rub-old-picture", shortLine(200, 200, 300)));
    // One eraser stroke is still going when the round ends.
    host.sendOp(rubOp("rub-open", scribble.points.slice(40, 60), false));
    await member.waitFor((message) => message.type === "op" && message.op.strokeId === "rub-open", { label: "the open eraser stroke" });
    await host.waitFor(() => scoreOf(host) > 0, { timeoutMs: 4000, label: "the rub to count" });

    const mark = { host: host.messages.length, member: member.messages.length };
    host.sendBots("messy_stop");
    const done = await waitPhase(host, "done");
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.reload], ["stopped", "host", true]);
    // Its last ops arrive after the end: they belong to a stroke the round took out.
    host.sendOp(rubOp("rub-open", scribble.points.slice(60, 80), false));
    host.sendOp(rubOp("rub-open", scribble.points.slice(80, 90), true));

    // Both members get the room again, after the result.
    for (const [client, from] of [[host, mark.host], [member, mark.member]]) {
      const reload = await client.waitFor((message) => message.type === "history" && client.messages.indexOf(message) >= from, { timeoutMs: 6000, label: "the reload" });
      const result = client.messages.find((message, index) => index >= from && message.type === "messy_state" && message.messy && message.messy.phase === "done");
      assert.ok(client.messages.indexOf(result) < client.messages.indexOf(reload), "the result first, then the picture");
      assert.deepEqual(reload.ops.map((op) => op.strokeId), ["before-0", "before-1", "before-2", "before-3", "painted-in-round"]);
      assert.equal(reload.ops.some((op) => String(op.userId).startsWith("bot:")), false);
    }
    await sleep(400);
    assert.equal(opsOf(member).some((op, index) => op.strokeId === "rub-open" && member.messages.indexOf(member.all("op")[index]) >= mark.member), false, "the tail of the round's eraser stroke is relayed to nobody");
    // A new joiner's history is the same.
    const fresh = await historyOf(server, clients, host.room);
    assert.deepEqual(fresh.map((op) => op.strokeId), ["before-0", "before-1", "before-2", "before-3", "painted-in-round"]);
    assert.deepEqual(fresh.map((op) => op.opId), host.last("history").ops.map((op) => op.opId));
    // A stroke begun after the round is an ordinary stroke again.
    host.sendOp(rubOp("rub-after", shortLine(200, 320, 100)));
    await member.waitFor((message) => message.type === "op" && message.op.strokeId === "rub-after", { label: "an eraser stroke after the round" });
    assert.equal(ENGINE_COMPLAINT.test(server.output()), false, "the engine logged no error");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("5. Joining mid-round: the joiner is told the round is on, and their picture holds the mess", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "6000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 1, { timeoutMs: 8000, label: "a finished scribble" });
    const joiner = await joinRoom(server, clients, host.room, { name: "joiner" });
    const told = (await joiner.waitFor((message) => message.type === "messy_state", { label: "the joiner's messy_state" })).messy;
    assert.equal(told.phase, "playing");
    assert.equal(told.roundId, roundStates(host)[0].roundId);
    assert.ok(told.msLeft > 0 && told.msLeft < 6000);
    assert.ok(joiner.last("history").ops.filter(isMessOp).length > 0, "the history holds the mess");
    assert.equal((await joiner.waitFor((message) => message.type === "bots_state", { label: "the joiner's bots_state" })).bots.length, 3);
    assert.equal(roster(joiner).length, 2);
    // Both see the round out, and both get a clean page back.
    const mark = joiner.messages.length;
    await waitPhase(joiner, "done", { after: mark });
    const reload = await joiner.waitFor((message) => message.type === "history" && joiner.messages.indexOf(message) >= mark, { timeoutMs: 6000, label: "the joiner's reload" });
    assert.deepEqual(reload.ops, []);
    // Someone who arrives after the end sees the result with nothing to reload, and no reward.
    const late = await joinRoom(server, clients, host.room, { name: "late" });
    const result = (await late.waitFor((message) => message.type === "messy_state", { label: "the late joiner's messy_state" })).messy;
    assert.deepEqual([result.phase, result.result.reload, result.result.drops], ["done", false, 0]);
    assert.deepEqual(late.last("history").ops, []);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("6. Refusals: who may start a round, and when", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "4000" });
  const clients = [];
  const refusal = async (client, action = "messy_start") => {
    const from = client.messages.length;
    client.sendBots(action);
    return (await client.waitFor((message) => message.type === "bots_denied" && client.messages.indexOf(message) >= from, { label: `a refusal of ${action}` })).reason;
  };
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    assert.equal(await refusal(member), "not_host");
    // A public room: played in private rooms.
    const visitor = await joinRoom(server, clients, "DOODLE", { name: "visitor" });
    assert.equal(await refusal(visitor), "not_private");
    // A locked room.
    const locker = await joinRoom(server, clients, freshCode("MB"), { name: "locker" });
    locker.send({ type: "lock" });
    await locker.waitFor((message) => message.type === "room_state" && message.locked === true, { label: "the lock" });
    assert.equal(await refusal(locker), "locked");
    // While a member's wipe countdown runs.
    member.send({ type: "wipe_request" });
    const wipe = await host.waitFor((message) => message.type === "wipe_req" && Boolean(message.req), { label: "the wipe countdown" });
    assert.equal(await refusal(host), "busy");
    member.send({ type: "wipe_cancel", id: wipe.req.id });
    await host.waitFor((message) => message.type === "wipe_req" && Boolean(message.ended), { label: "the countdown called off" });

    // The host starts a round; a second start is refused while it runs.
    host.sendBots("messy_start");
    await waitPhase(host, "countdown");
    assert.equal(await refusal(host), "busy");
    await waitPhase(host, "playing");
    assert.equal(await refusal(host), "busy");
    assert.equal(await refusal(member), "not_host");
    assert.equal(await refusal(member, "messy_stop"), "not_host");
    // Straight after a round: a breather.
    host.sendBots("messy_stop");
    await waitPhase(host, "done");
    assert.equal(await refusal(host), "cooldown");
    await sleep(5200);
    const mark = host.messages.length;
    host.sendBots("messy_start");
    assert.equal((await waitPhase(host, "countdown", { after: mark })).phase, "countdown", "play again after five seconds");
    host.sendBots("messy_stop");
    await waitPhase(host, "done", { after: mark });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
  // A picture too big for the reload at the end.
  const small = await startServer({ MESSY_MAX_ROOM_OPS: "5" });
  const others = [];
  try {
    const host = await joinRoom(small, others, freshCode("MB"), { name: "host" });
    const watcher = await joinRoom(small, others, host.room, { name: "watcher" });
    for (let i = 0; i < 6; i += 1) host.sendOp(personOp(`s${i}`, shortLine(200, 200 + i * 40, 200), i + 1));
    await watcher.waitFor(() => opsOf(watcher).length === 6, { label: "six ops" });
    host.sendBots("messy_start");
    assert.deepEqual(await host.waitFor((message) => message.type === "bots_denied", { label: "too big" }), { type: "bots_denied", action: "messy_start", reason: "too_big" });
    host.sendBots("state");
    const state = await host.waitFor(fromNow(host, (message) => message.type === "bots_state"), { label: "the state" });
    assert.deepEqual([state.canPlay, state.playWhy], [false, "too_big"]);
  } finally {
    await Promise.all(others.map((client) => client.close()));
    await small.stop();
  }
});

test("7. Clear in a round: the round stops as 'changed', and an undo-clear brings back no mess and no eraser stroke of the round", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "6000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    host.sendOp(personOp("before", shortLine(200, 200, 300)));
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 1, { timeoutMs: 8000, label: "a finished scribble" });
    member.sendOp(personOp("painted-in-round", shortLine(300, 2200, 400), 9));
    member.sendOp(rubOp("rub-old-picture", shortLine(200, 200, 300)));
    host.sendOp(rubOp("rub-mess", finishedMess(host)[0].points.slice(0, 40)));
    await host.waitFor((message) => message.type === "op" && message.op.strokeId === "rub-old-picture", { label: "the member's rub" });
    await sleep(200);

    const mark = host.messages.length;
    host.send({ type: "clear" });
    const done = await waitPhase(host, "done", { after: mark });
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.drops], ["stopped", "changed", 0]);
    assert.equal(done.result.reload, false, "a cleared room holds nothing of the round: no second reload");
    await sleep(300);
    assert.equal(host.messages.slice(mark).some((message) => message.type === "history"), false);
    assert.equal(member.messages.some((message) => message.type === "clear"), true);
    assert.deepEqual(await historyOf(server, clients, host.room), []);

    // Bring it back: the picture from before and what was painted, nothing of the round.
    host.send({ type: "undo_clear" });
    const restored = await host.waitFor((message) => message.type === "history" && host.messages.indexOf(message) >= mark, { timeoutMs: 6000, label: "the restored picture" });
    assert.deepEqual(restored.ops.map((op) => op.strokeId), ["before", "painted-in-round"]);
    assert.equal(restored.ops.some((op) => String(op.userId).startsWith("bot:")), false);
    assert.deepEqual((await historyOf(server, clients, host.room)).map((op) => op.strokeId), ["before", "painted-in-round"]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("8, 9. Stop and wipe requests: the host stops a round; a member's wipe request is refused while one runs", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "6000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    host.sendBots("messy_start");
    await waitPhase(host, "countdown");
    // 9. From the first moment of the countdown to the end of the sweep.
    member.send({ type: "wipe_request" });
    assert.deepEqual(await member.waitFor((message) => message.type === "wipe_req_denied", { label: "the refusal" }), { type: "wipe_req_denied", reason: "game" });
    await waitPhase(host, "playing");
    await host.waitFor(() => opsOf(host).filter(isMessOp).length >= 5, { timeoutMs: 8000, label: "mess" });
    member.send({ type: "wipe_request" });
    await member.waitFor(() => member.all("wipe_req_denied").length === 2, { label: "the second refusal" });
    assert.equal(member.last("wipe_req_denied").reason, "game");
    assert.equal(host.all("wipe_req").length, 0, "no countdown was started");

    // 8. messy_stop.
    const mark = host.messages.length;
    host.sendBots("messy_stop");
    const done = await waitPhase(host, "done", { after: mark });
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.drops, done.result.reload], ["stopped", "host", 0, true]);
    const reload = await host.waitFor((message) => message.type === "history" && host.messages.indexOf(message) >= mark, { timeoutMs: 6000, label: "the reload" });
    assert.deepEqual(reload.ops, []);
    assert.deepEqual(host.last("bots_state").bots, []);
    await sleep(300);
    const settled = opsOf(host).length;
    await sleep(800);
    assert.equal(opsOf(host).length, settled, "no bot op after the stop");
    assert.deepEqual(await historyOf(server, clients, host.room), []);
    // Once the round is over a wipe can be asked for again.
    member.send({ type: "wipe_request" });
    await host.waitFor((message) => message.type === "wipe_req" && Boolean(message.req), { label: "a wipe countdown after the round" });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("16. Rubbing a scribble in progress: the bot's stroke is finished before the eraser op, and what was rubbed counts", async () => {
  // Slower bots, so a scribble is still being drawn when the eraser reaches it.
  const server = await startServer({ BOT_PACE: "4", MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const witness = await joinRoom(server, clients, host.room, { name: "witness" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    let proven = null;
    for (let attempt = 0; attempt < 8 && !proven; attempt += 1) {
      // The next mess stroke, as soon as its first two ops are in.
      const seen = new Set(opsOf(host).filter(isMessOp).map((op) => op.strokeId));
      const firstOp = (await host.waitFor((message) => message.type === "op" && isMessOp(message.op) && !seen.has(message.op.strokeId), { timeoutMs: 10_000, label: "a new mess stroke" })).op;
      await host.waitFor(() => opsOf(host).filter((op) => op.strokeId === firstOp.strokeId).length >= 2, { timeoutMs: 4000, label: "its second op" });
      const drawn = opsOf(host).filter((op) => op.strokeId === firstOp.strokeId);
      if (drawn.some((op) => op.end)) continue;
      const strokeId = `rub-wet-${attempt}`;
      host.sendOp(rubOp(strokeId, drawn.flatMap((op) => op.points), false));
      const rubSeen = await witness.waitFor((message) => message.type === "op" && message.op.strokeId === strokeId, { timeoutMs: 4000, label: "the eraser op at the witness" });
      const ends = witness.all("op").filter((message) => message.op.strokeId === firstOp.strokeId && message.op.end === true);
      assert.equal(ends.length, 1, "the bot's stroke was finished");
      assert.ok(witness.messages.indexOf(ends[0]) < witness.messages.indexOf(rubSeen), "and its end op reached the witness before the eraser op");
      // Closed by the yield (an end op with no points), not by running its course.
      if (ends[0].op.points.length === 0) proven = { strokeId: firstOp.strokeId, rubOpId: rubSeen.op.opId, endOpId: ends[0].op.opId };
    }
    assert.ok(proven, "a scribble was caught while it was still being drawn");
    assert.ok(proven.endOpId < proven.rubOpId, "stored in that order too");
    // The mess under the eraser was on everybody's page, so it counts.
    await host.waitFor(() => scoreOf(host) > 0, { timeoutMs: 4000, label: "the count to rise" });
    // Nothing more of that scribble is drawn.
    await sleep(600);
    const last = witness.all("op").filter((message) => message.op.strokeId === proven.strokeId).at(-1);
    assert.equal(last.op.end, true);
    host.sendBots("messy_stop");
    await waitPhase(host, "done");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("17. A crash in a round: after a kill the room loads without the mess and without the round's eraser strokes", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  let restarted = null;
  try {
    const room = freshCode("MB");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const member = await joinRoom(server, clients, room, { name: "member" });
    for (let i = 0; i < 3; i += 1) host.sendOp(personOp(`before-${i}`, shortLine(200, 200 + i * 60, 300), i + 1));
    await member.waitFor(() => opsOf(member).filter((op) => /^before-/.test(op.strokeId)).length === 3, { label: "the picture from before" });
    // An eraser stroke begun before the round and still going: somebody's real correction.
    member.sendOp(rubOp("early-rub", shortLine(250, 200, 60), false));
    await host.waitFor((message) => message.type === "op" && message.op.strokeId === "early-rub", { label: "the early rub" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 2, { timeoutMs: 8000, label: "two finished scribbles" });
    member.sendOp(rubOp("early-rub", shortLine(310, 200, 60), true));
    member.sendOp(personOp("painted-in-round", shortLine(300, 2200, 400), 9));
    host.sendOp(rubOp("rub-mess", finishedMess(host)[0].points.slice(0, 40)));
    member.sendOp(rubOp("rub-old-picture", shortLine(200, 260, 300)));
    await host.waitFor((message) => message.type === "op" && message.op.strokeId === "rub-old-picture", { label: "the round's rubs" });
    await member.waitFor(() => opsOf(member).filter(isMessOp).length > 10, { timeoutMs: 8000, label: "a good deal of mess" });
    // The op log is written every two and a half seconds.
    await sleep(3200);
    assert.equal(progressOf(host).phase || "playing", "playing", "the round is still on when the server dies");

    server.child.kill("SIGKILL");
    await untilClosed(server.child);
    restarted = await startServer({}, { dataDir: server.dataDir });
    const again = [];
    try {
      const history = await historyOf(restarted, again, room);
      assert.deepEqual(history.map((op) => op.strokeId), ["before-0", "before-1", "before-2", "early-rub", "early-rub", "painted-in-round"]);
      assert.equal(history.some((op) => String(op.userId).startsWith("bot:")), false);
      // No round is on, and one can be started.
      const back = await joinRoom(restarted, again, room, { name: "back" });
      assert.equal(back.all("messy_state").length, 0);
      assert.equal((await back.waitFor((message) => message.type === "bots_state", { label: "bots_state" })).bots.length, 0);
    } finally {
      await Promise.all(again.map((client) => client.close()));
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    if (restarted) await restarted.stop();
    else await server.stop();
  }
});

test("A graceful restart in a round: the round's ops are out of the history before the final save, and the server exits cleanly", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  let restarted = null;
  try {
    const room = freshCode("MB");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const member = await joinRoom(server, clients, room, { name: "member" });
    for (let i = 0; i < 3; i += 1) host.sendOp(personOp(`before-${i}`, shortLine(200, 200 + i * 60, 300), i + 1));
    await member.waitFor(() => opsOf(member).filter((op) => /^before-/.test(op.strokeId)).length === 3, { label: "the picture from before" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 2, { timeoutMs: 8000, label: "two finished scribbles" });
    member.sendOp(personOp("painted-in-round", shortLine(300, 2200, 400), 9));
    member.sendOp(rubOp("rub-old-picture", shortLine(200, 260, 300)));
    host.sendOp(rubOp("rub-mess", finishedMess(host)[0].points.slice(0, 40)));
    await host.waitFor((message) => message.type === "op" && message.op.strokeId === "rub-old-picture", { label: "the round's rubs" });
    // Stop the server while a mess stroke is being drawn.
    await host.waitFor(() => {
      const last = opsOf(host).filter(isMessOp).at(-1);
      return Boolean(last) && !last.end;
    }, { timeoutMs: 8000, label: "an open mess stroke" });
    const startedAt = Date.now();
    const exitCode = await server.stop({ keep: true });
    assert.equal(exitCode, 0);
    assert.ok(Date.now() - startedAt < 8000, `shutdown took ${Date.now() - startedAt} ms`);

    restarted = await startServer({}, { dataDir: server.dataDir });
    const again = [];
    try {
      const history = await historyOf(restarted, again, room);
      assert.deepEqual(history.map((op) => op.strokeId), ["before-0", "before-1", "before-2", "painted-in-round"]);
      assert.equal(history.some((op) => String(op.userId).startsWith("bot:")), false);
    } finally {
      await Promise.all(again.map((client) => client.close()));
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    if (restarted) await restarted.stop();
    else await server.stop();
  }
});

test("18. Reconnect keeps the count: the spots belong to the person, the row's id to their new session", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "12000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const guest = await joinRoom(server, clients, host.room, { name: "guest", userKey: "reconnect-device-key-1" });
    host.sendBots("messy_start");
    await waitPhase(guest, "playing");
    await guest.waitFor(() => finishedMess(guest).length >= 1, { timeoutMs: 8000, label: "a finished scribble" });
    guest.sendOp(rubOp("rub", finishedMess(guest)[0].points));
    await guest.waitFor(() => scoreOf(guest) > 0, { timeoutMs: 4000, label: "the count to rise" });
    await sleep(700);
    const count = scoreOf(guest);
    const oldId = guest.connected.userId;

    await guest.close();
    await host.waitFor((message) => message.type === "userLeft", { label: "the guest leaving" });
    await sleep(700);
    const gone = progressOf(host).scores.find((row) => row.count === count && !row.bot);
    assert.equal(gone.id, null, "a person who has left keeps the row, with no id");

    const back = await joinRoom(server, clients, host.room, { name: "guest again", userKey: "reconnect-device-key-1" });
    const told = (await back.waitFor((message) => message.type === "messy_state", { label: "the round at rejoin" })).messy;
    assert.equal(told.phase, "playing");
    const row = told.scores.find((entry) => entry.id === back.connected.userId);
    assert.ok(row, "the row carries the new session id");
    assert.equal(row.count, count);
    assert.notEqual(back.connected.userId, oldId);
    assert.equal(told.scores.filter((entry) => !entry.bot).length, 2, "one row per person, not per socket");
    host.sendBots("messy_stop");
    await waitPhase(host, "done");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("19. A round never trims the room: 256 ops before the cap it ends as 'full', and the oldest op is still there", async () => {
  const server = await startServer({ MAX_HISTORY: "700", MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const witness = await joinRoom(server, clients, host.room, { name: "witness" });
    for (let i = 0; i < 100; i += 1) host.sendOp(personOp(`before-${i}`, shortLine(100 + (i % 10) * 60, 100 + Math.floor(i / 10) * 30, 40), i + 1));
    await witness.waitFor(() => opsOf(witness).length === 100, { timeoutMs: 6000, label: "a hundred ops" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    // Scripted eraser strokes, far from the play area, until the round calls it.
    let sent = 0;
    while (!roundStates(host).some((state) => state.phase === "done") && sent < 600) {
      for (let i = 0; i < 20; i += 1) {
        host.sendOp(rubOp(`e-${sent}`, shortLine(3600, 2300, 40)));
        sent += 1;
      }
      await sleep(40);
    }
    const done = await waitPhase(host, "done");
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.reload], ["stopped", "full", true]);
    await sleep(500);
    // Everything of the round is gone again; nothing from before it was trimmed.
    const history = await historyOf(server, clients, host.room);
    assert.equal(history[0].strokeId, "before-0", "the first pre-round op is still the first op");
    assert.deepEqual(history.slice(0, 100).map((op) => op.strokeId), Array.from({ length: 100 }, (_, i) => `before-${i}`));
    assert.equal(history.some((op) => String(op.userId).startsWith("bot:")), false);
    // What is left besides is only what was sent after the round had ended.
    assert.ok(history.length < 100 + sent - 150, `${history.length} ops left of ${100 + sent}`);
    const people = opsOf(witness).filter((op) => /^e-/.test(op.strokeId)).length;
    const bots = opsOf(witness).filter(isGameOp).length;
    assert.ok(100 + people + bots >= 444, "the room did reach 256 ops from its cap");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("20. Animation switched on mid-round: the round stops as 'changed', and the members get a resync, not a history frame", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "6000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    host.sendBots("messy_start");
    await waitPhase(member, "playing");
    await member.waitFor(() => opsOf(member).filter(isMessOp).length >= 5, { timeoutMs: 8000, label: "mess" });
    const mark = member.messages.length;
    host.send({ type: "set_animation", enabled: true });
    const done = await waitPhase(member, "done", { after: mark });
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.reload], ["stopped", "changed", true]);
    await member.waitFor((message) => message.type === "resync" && member.messages.indexOf(message) >= mark, { timeoutMs: 4000, label: "the resync" });
    await sleep(300);
    const since = member.messages.slice(mark).map((message) => message.type);
    assert.equal(since.includes("history"), false, "scene-paged clients are never sent a whole-room history frame");
    assert.ok(since.indexOf("messy_state") < since.indexOf("resync"));
    assert.equal(member.last("bots_state").bots.length, 0);
    assert.deepEqual([member.last("bots_state").allowed, member.last("bots_state").why], [false, "room_kind"]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: at the end of a round a moderator gets the result and the same reload the members do", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "5000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    host.sendOp(personOp("before", shortLine(200, 200, 300)));
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => opsOf(host).filter(isMessOp).length >= 5, { timeoutMs: 8000, label: "mess" });
    // A moderator opens the room in the middle of the round: told about the bots and the round.
    const moderator = await watchRoom(server, clients, host.room);
    assert.equal((await moderator.waitFor((message) => message.type === "bots_state", { label: "the moderator's bots_state" })).bots.length, 3);
    assert.equal((await moderator.waitFor((message) => message.type === "messy_state", { label: "the moderator's messy_state" })).messy.phase, "playing");
    assert.ok(moderator.last("history").ops.some(isMessOp));
    assert.equal(roster(host).length, 1, "a moderator is not a player");
    const mark = moderator.messages.length;
    const done = await waitPhase(moderator, "done", { after: mark });
    assert.equal(done.result.reload, true);
    const reload = await moderator.waitFor((message) => message.type === "history" && moderator.messages.indexOf(message) >= mark, { timeoutMs: 6000, label: "the moderator's reload" });
    assert.deepEqual(reload.ops.map((op) => op.strokeId), ["before"]);
    assert.equal(done.scores.filter((row) => !row.bot).length, 1);
    // A moderator sending a bot home stops a round too.
    await sleep(5200);
    const again = host.messages.length;
    host.sendBots("messy_start");
    await waitPhase(host, "playing", { after: again });
    const cast = host.last("bots_state").bots;
    moderator.send({ type: "kick", targetId: cast[0].id });
    const stopped = await waitPhase(host, "done", { after: again });
    assert.deepEqual([stopped.result.outcome, stopped.result.reason], ["stopped", "host"]);
    assert.equal(host.closed, false);
    assert.equal(host.all("kicked").length, 0);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: hiding a round's stroke ends the round and leaves no mark behind for a later stroke to inherit", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  let restarted = null;
  try {
    const room = freshCode("MB");
    const host = await joinRoom(server, clients, room, { name: "host" });
    const member = await joinRoom(server, clients, room, { name: "member" });
    host.sendOp(personOp("before", shortLine(200, 200, 300)));
    await member.waitFor((message) => message.type === "op" && message.op.strokeId === "before", { label: "the picture from before" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 2, { timeoutMs: 8000, label: "two finished scribbles" });
    member.sendOp(rubOp("rub", finishedMess(host)[0].points.slice(0, 40)));
    const rub = (await host.waitFor((message) => message.type === "op" && message.op.strokeId === "rub", { label: "the member's rub" })).op;
    // The host hides a mess scribble and the member's eraser stroke, from the stroke list.
    const scribble = finishedMess(host)[1];
    const hidden = [...opsOf(host).filter((op) => op.strokeId === scribble.strokeId).map((op) => op.opId), rub.opId];
    const mark = host.messages.length;
    host.send({ type: "mod_hide", opIds: hidden });
    const done = await waitPhase(host, "done", { after: mark });
    assert.deepEqual([done.result.outcome, done.result.reason, done.result.reload], ["stopped", "changed", true]);
    const reload = await host.waitFor((message) => message.type === "history" && host.messages.indexOf(message) >= mark, { timeoutMs: 6000, label: "the reload" });
    assert.deepEqual(reload.ops.map((op) => op.strokeId), ["before"]);
    await sleep(300);
    // The bots rest after a moderation event; the host's page is as it was.
    assert.equal(host.last("bots_state").bots.length, 0);

    // The room is saved and loaded again. Its op ids start again above the picture that
    // is left, so new strokes get the ids the hidden ops had: they must not be hidden.
    assert.equal(await server.stop({ keep: true }), 0);
    assert.deepEqual(readRoomMeta(server.dataDir, room).hiddenOpIds, [], "no mark is saved for an op that is gone");
    restarted = await startServer({ ...FAST_OPS }, { dataDir: server.dataDir });
    const again = [];
    try {
      const painter = await joinRoom(restarted, again, room, { name: "painter" });
      const witness = await joinRoom(restarted, again, room, { name: "witness" });
      for (let i = 0; i < 30; i += 1) painter.sendOp(personOp(`new-${i}`, shortLine(300, 300 + i * 30, 200), i + 1));
      await witness.waitFor(() => opsOf(witness).length === 30, { timeoutMs: 6000, label: "thirty new strokes" });
      assert.ok(opsOf(witness).some((op) => hidden.includes(op.opId)), "the old ids are handed out again");
      const history = await historyOf(restarted, again, room);
      assert.deepEqual(history.map((op) => op.strokeId), ["before", ...Array.from({ length: 30 }, (_, i) => `new-${i}`)]);
    } finally {
      await Promise.all(again.map((client) => client.close()));
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    if (restarted) await restarted.stop();
    else await server.stop();
  }
});

test("14. Moderation: a corroborated flag in a round stops it, and only an op that is still in the room is hidden", async () => {
  const server = await startServer({ MESSY_ROUND_MS: "20000", ...FAST_OPS });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    host.sendBots("messy_start");
    await waitPhase(host, "playing");
    await host.waitFor(() => finishedMess(host).length >= 1, { timeoutMs: 8000, label: "a finished scribble" });
    // In the flagged range: mess, the member's eraser stroke, and a stroke the member painted.
    member.sendOp(rubOp("rub", finishedMess(host)[0].points.slice(0, 40)));
    member.sendOp(personOp("flagged", shortLine(3600, 2300, 60), 7));
    const painted = (await host.waitFor((message) => message.type === "op" && message.op.strokeId === "flagged", { label: "the member's stroke" })).op;
    const lastOpId = Math.max(...opsOf(host).map((op) => op.opId));
    const report = await fetch(`${server.base}/api/report`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ room: host.room, reason: "test report" }) });
    assert.equal(report.status, 200);
    const mark = host.messages.length;
    member.flag({ kind: "image", score: 0.93, sinceOpId: 0, toOpId: lastOpId });
    const done = await waitPhase(host, "done", { after: mark });
    assert.deepEqual([done.result.outcome, done.result.reason], ["stopped", "changed"]);
    const alert = await host.waitFor((message) => message.type === "mod_alert" && message.hidden === true, { timeoutMs: 6000, label: "the auto-hide alert" });
    assert.deepEqual(alert.opIds, [painted.opId], "the eraser stroke went with the round: it is not marked");
    assert.equal(alert.author, member.connected.userName);
    await sleep(300);
    assert.deepEqual(await historyOf(server, clients, host.room), [], "the painted stroke is hidden, the round's ops are gone");
    // The host restores it: the picture holds that stroke and nothing of the round.
    host.send({ type: "mod_restore", opIds: [painted.opId] });
    await sleep(300);
    assert.deepEqual((await historyOf(server, clients, host.room)).map((op) => op.strokeId), ["flagged"]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: a moderator sees the bots and can send them home", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const on = await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).length >= 3, { timeoutMs: 15_000, label: "bot ops" });

    // The moderator is told which bots are here, apart from the roster of people.
    const moderator = await watchRoom(server, clients, host.room);
    const seen = await moderator.waitFor((message) => message.type === "bots_state", { label: "the moderator's bots_state" });
    assert.deepEqual(seen.bots.map((bot) => bot.id).sort(), on.bots.map((bot) => bot.id).sort());
    for (const bot of seen.bots) assert.match(bot.name, / the bot$/);
    const people = moderator.last("userList").users;
    assert.equal(people.length, 1, "the roster is people only");
    assert.equal(people.some((user) => String(user.id).startsWith("bot:") || / the bot$/.test(user.name)), false);
    assert.equal(roster(host).length, 1, "and a moderator is not in it either");
    // Bot strokes reach the moderator like anyone's, under a bot's id.
    await moderator.waitFor((message) => message.type === "op" && isBotOp(message.op), { timeoutMs: 15_000, label: "a bot op reaches the moderator" });

    // "Remove" on a bot sends every bot home; nobody is kicked.
    const goneForHost = nextBotsState(host, (message) => message.bots.length === 0, "the host hears the bots left");
    const goneForModerator = nextBotsState(moderator, (message) => message.bots.length === 0, "the moderator hears it");
    moderator.send({ type: "kick", targetId: seen.bots[0].id });
    assert.equal((await goneForHost).doodle, false, "in a private room the toggle goes off");
    await goneForModerator;
    assert.equal(host.closed, false);
    assert.equal(host.all("kicked").length, 0);
    await sleep(200);
    const settled = botOpsOf(host).length;
    await sleep(1200);
    assert.equal(botOpsOf(host).length, settled, "no bot op after that");
    const log = await (await adminFetch(server, "/api/admin/bots")).json();
    assert.equal(log.engine.activeBots, 0);
    // The host can call them back: being sent home is not a ban in a private room.
    await doodleOn(host);
    // A host sends them home the same way a moderator does (a kick aimed at a bot).
    const goneAgain = nextBotsState(host, (message) => message.bots.length === 0, "home through the host's kick");
    host.send({ type: "kick", targetId: "bot:pip" });
    assert.equal((await goneAgain).doodle, false);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: in a public room with someone spectating, the moderator still hears what the bots do; the spectator hears none of it", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const visitor = await joinRoom(server, clients, "DOODLE", { name: "visitor" });
    const arrived = nextBotsState(visitor, (message) => message.bots.length > 0, "bots arrive");
    await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { publicRoomBots: true } });
    const bots = (await arrived).bots;
    // A /watch page opens a spectator preview of the room it watches, so a
    // moderator of a public room always has a spectator beside them.
    const spectator = new SimClient(server.wsBase, { room: "DOODLE", name: "spectator", spectate: true });
    clients.push(spectator);
    await spectator.connect();
    const moderator = await watchRoom(server, clients, "DOODLE");
    assert.equal((await moderator.waitFor((message) => message.type === "bots_state", { label: "bots_state at the moderator's join" })).bots.length, bots.length);

    // A second person joins: the moderator's roster follows (it did not, with a spectator present).
    const second = await joinRoom(server, clients, "DOODLE", { name: "second" });
    await moderator.waitFor((message) => message.type === "userJoined" && message.user && message.user.id === second.connected.userId, { label: "the join reaches the moderator" });

    // The moderator sends the bots home and hears that they left.
    const gone = nextBotsState(moderator, (message) => message.bots.length === 0, "the moderator hears the bots left");
    moderator.send({ type: "kick", targetId: bots[0].id });
    const state = await gone;
    assert.deepEqual([state.doodle, state.resting, state.allowed], [true, true, true], "a public room is left alone for a while; the switch itself stays on");
    await visitor.waitFor((message) => message.type === "bots_state" && message.bots.length === 0, { label: "the visitor hears it too" });
    const locked = moderator.waitFor(fromNow(moderator, (message) => message.type === "room_state" && message.locked === true), { label: "a lock reaches the moderator" });
    moderator.send({ type: "lock" });
    await locked;
    moderator.send({ type: "unlock" });
    await sleep(300);

    // The spectator got the picture and the talk, never the roster, the bots or a cursor.
    const types = new Set(spectator.messages.map((message) => message.type));
    for (const type of ["bots_state", "bots_denied", "userJoined", "userLeft", "room_state", "cursor", "cursor_leave", "mod_alert", "mod_log"]) {
      assert.equal(types.has(type), false, `a spectator never gets ${type}`);
    }
    // Its one userList is the head count it was given when it connected: a number, no names.
    assert.deepEqual(spectator.all("userList"), [{ type: "userList", count: 1 }]);
    assert.equal(types.has("history"), true);
    assert.equal(visitor.all("kicked").length + second.all("kicked").length, 0, "nobody was kicked");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: a corroborated flag is never pinned on a bot; only the person's op is hidden, and the bots leave", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    const member = await joinRoom(server, clients, host.room, { name: "member" });
    const memberName = member.connected.userName;
    await doodleOn(host);
    // Bot ops, then a person's op, then more bot ops: the flagged range holds both.
    await host.waitFor(() => botOpsOf(host).filter((op) => op.end).length >= 2, { timeoutMs: 15_000, label: "bot strokes before" });
    member.sendOp(personOp("flagged", [{ x: 3700, y: 2300, pressure: 0.5 }, { x: 3720, y: 2320, pressure: 0.5 }]));
    const personOpSeen = (await host.waitFor((message) => message.type === "op" && message.op.strokeId === "flagged", { label: "the member's op" })).op;
    await host.waitFor(fromNow(host, (message) => message.type === "op" && isBotOp(message.op) && message.op.end === true), { timeoutMs: 15_000, label: "a bot stroke after" });
    const ops = host.all("op").map((message) => message.op);
    const lastOpId = Math.max(...ops.map((op) => op.opId));
    const botIdsInRange = ops.filter(isBotOp).map((op) => op.opId);
    assert.ok(botIdsInRange.some((opId) => opId < personOpSeen.opId) && botIdsInRange.some((opId) => opId > personOpSeen.opId));

    // A person reports the room, then a client flags the range: that is corroboration.
    // (Two guests on one address cannot corroborate each other.)
    const report = await fetch(`${server.base}/api/report`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ room: host.room, reason: "test report" }) });
    assert.equal(report.status, 200);
    const rested = nextBotsState(host, (message) => message.bots.length === 0, "the bots leave");
    const rebuilt = host.waitFor(fromNow(host, (message) => message.type === "history"), { timeoutMs: 6000, label: "the history without the hidden op" });
    member.flag({ kind: "image", score: 0.93, sinceOpId: 0, toOpId: lastOpId });

    // The host is alerted twice: once with the whole range, once for what was hidden.
    await host.waitFor(() => host.all("mod_alert").some((alert) => alert.hidden === true), { timeoutMs: 6000, label: "the auto-hide alert" });
    const alerts = host.all("mod_alert");
    const first = alerts.find((alert) => !alert.hidden);
    const hidden = alerts.find((alert) => alert.hidden === true);
    assert.equal(first.author, memberName, "the author named is the person");
    assert.ok(first.opIds.includes(personOpSeen.opId) && botIdsInRange.every((opId) => first.opIds.includes(opId)), "the first alert lists every op in the range");
    assert.equal(hidden.author, memberName);
    assert.deepEqual(hidden.opIds, [personOpSeen.opId], "only the person's op is hidden");
    assert.equal(alerts.some((alert) => / the bot$/.test(String(alert.author || ""))), false, "no alert names a bot");

    // Everyone's picture is rebuilt without the person's op and with the bots' strokes.
    const history = (await rebuilt).ops;
    assert.equal(history.some((op) => op.opId === personOpSeen.opId), false);
    assert.ok(history.filter(isBotOp).length >= botIdsInRange.length, "the bots' strokes were not hidden");
    const closedStrokes = new Map();
    for (const op of history.filter(isBotOp)) closedStrokes.set(op.strokeId, op.end === true);
    assert.equal([...closedStrokes.values()].every(Boolean), true, "every bot stroke in it is closed");

    // The bots leave for ten minutes; the host's toggle is not touched.
    const state = await rested;
    assert.deepEqual([state.doodle, state.resting, state.allowed], [true, true, true]);
    await sleep(200);
    const settled = botOpsOf(host).length;
    await sleep(1500);
    assert.equal(botOpsOf(host).length, settled, "no bot op during the quiet period");
    // People are still the only ones in the roster.
    assert.equal(roster(member).length, 2);
    assert.equal(roster(member).some((user) => String(user.id).startsWith("bot:")), false);
    // The filed report keeps the whole range, so a missed human drawing is not lost.
    const reports = (await (await adminFetch(server, "/api/admin/reports")).json()).reports;
    const auto = reports.find((entry) => entry.source === "auto" && entry.room === host.room);
    assert.ok(auto && botIdsInRange.every((opId) => auto.opIds.includes(opId)) && auto.opIds.includes(personOpSeen.opId));
    assert.equal(/bot/i.test(String(auto.reporterName)) && auto.reporterName !== "auto-mod", false);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: a flag whose range holds only bot ops is still reported, with no author, and nothing is hidden", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).filter((op) => op.end).length >= 2, { timeoutMs: 15_000, label: "bot strokes" });
    const lastOpId = Math.max(...botOpsOf(host).map((op) => op.opId));
    await fetch(`${server.base}/api/report`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ room: host.room, reason: "test report" }) });
    const rested = nextBotsState(host, (message) => message.bots.length === 0, "the bots leave");
    host.flag({ kind: "image", score: 0.9, sinceOpId: 0, toOpId: lastOpId });
    const alert = await host.waitFor((message) => message.type === "mod_alert", { timeoutMs: 6000, label: "the alert" });
    assert.equal(alert.author, null, "nobody is named");
    assert.ok(alert.opIds.length > 0);
    assert.equal((await rested).resting, true, "the bots leave even though nothing of a person's was hidden");
    await sleep(400);
    assert.equal(host.all("mod_alert").some((entry) => entry.hidden === true), false, "nothing was hidden");
    assert.equal(host.all("history").length, 1, "and the picture was not rebuilt");
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("14. Moderation: hiding a bot's stroke puts the bots to rest; hiding a person's does not", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("MB"), { name: "host" });
    host.sendOp(personOp("mine", [{ x: 3700, y: 2300, pressure: 0.5 }, { x: 3720, y: 2320, pressure: 0.5 }]));
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).some((op) => op.end), { timeoutMs: 15_000, label: "a finished bot stroke" });
    const moderator = await watchRoom(server, clients, host.room);
    const mine = moderator.last("history").ops.find((op) => op.strokeId === "mine");

    // A person's stroke: the bots carry on.
    const afterPerson = moderator.waitFor(fromNow(moderator, (message) => message.type === "history"), { label: "history after hiding a person's op" });
    moderator.send({ type: "mod_hide", opIds: [mine.opId] });
    await afterPerson;
    await host.waitFor(fromNow(host, (message) => message.type === "op" && isBotOp(message.op)), { timeoutMs: 15_000, label: "the bots are still drawing" });
    assert.ok(host.last("bots_state").bots.length > 0);

    // A bot's stroke: they leave for a while.
    const stroke = botOpsOf(host).find((op) => op.end);
    const strokeOps = botOpsOf(host).filter((op) => op.strokeId === stroke.strokeId).map((op) => op.opId);
    const rested = nextBotsState(host, (message) => message.bots.length === 0, "the bots rest");
    // Both answers are looked for from here on: the server sends the bots'
    // leaving and the new picture in the same breath, and when the two frames
    // arrive together a wait that only starts after the first has already
    // missed the second (seen once in about fifteen runs).
    const repainted = host.waitFor(fromNow(host, (message) => message.type === "history" && !message.ops.some((op) => strokeOps.includes(op.opId))), { timeoutMs: 6000, label: "the picture without the bot's stroke" });
    moderator.send({ type: "mod_hide", opIds: strokeOps });
    const state = await rested;
    assert.deepEqual([state.doodle, state.resting, state.restWhy], [true, true, "quiet"]);
    const hiddenHistory = (await repainted).ops;
    assert.equal(hiddenHistory.some((op) => op.strokeId === stroke.strokeId), false);
    await sleep(200);
    const settled = botOpsOf(host).length;
    await sleep(1200);
    assert.equal(botOpsOf(host).length, settled);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

// ---- "Play Messy Bots": the entry point and the solo practice room ------------------------

// POST /api/bots/messy-room as the page sends it: the device key in the JSON body, no token.
async function openMessyRoom(server, body = {}) {
  const response = await fetch(`${server.base}/api/bots/messy-room`, {
    method: "POST",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  let answer = null;
  try { answer = await response.json(); } catch { answer = null; }
  return { status: response.status, body: answer, cacheControl: response.headers.get("cache-control") };
}

// Knock on a room's door and report the first thing the server says: the
// 'connected' handshake, or the refusal ('room_blocked', 'signin_required').
async function knock(server, clients, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, ...opts });
  clients.push(client);
  client.connect({ timeoutMs: 6000 }).catch(() => { /* a refusal is read from the mailbox below */ });
  const answer = await client.waitFor(
    (message) => ["connected", "room_blocked", "signin_required", "blocked", "room_full"].includes(message.type),
    { timeoutMs: 6000, label: `an answer at the door of ${room}` },
  );
  return { client, answer };
}

const roomFileOf = (server, code) => join(server.dataDir, ".rooms", `${code}.json`);

async function until(test, { timeoutMs = 6000, label = "the condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await test()) return;
    await sleep(60);
  }
  assert.fail(`timed out waiting for ${label}`);
}

test("10. Entry point, no accounts: an ordinary private room that is only saved once someone joins; friends can join; the first is host and sees the start card", async () => {
  const server = await startServer();
  const clients = [];
  try {
    // Without accounts the device key is optional.
    const made = await openMessyRoom(server, {});
    assert.equal(made.status, 200);
    assert.deepEqual(Object.keys(made.body).sort(), ["code", "solo"]);
    assert.match(made.body.code, /^[A-Z0-9]{6}$/);
    assert.equal(made.body.solo, false);
    assert.match(made.cacheControl, /no-store/);
    const code = made.body.code;
    await sleep(400);
    assert.equal(existsSync(roomFileOf(server, code)), false, "nothing is written until someone joins");

    const first = await knock(server, clients, code, { name: "first" });
    assert.equal(first.answer.type, "connected");
    assert.deepEqual([first.answer.isHost, first.answer.audience, first.answer.roomTitle], [true, "friends", "Messy Bots"]);
    const state = await first.client.waitFor((message) => message.type === "bots_state", { label: "bots_state at join" });
    assert.deepEqual([state.invite, state.solo, state.canPlay, state.doodle, state.bots], [true, false, true, false, []]);

    const second = await knock(server, clients, code, { name: "second", userKey: "another-device-0002" });
    assert.equal(second.answer.type, "connected");
    assert.equal(second.answer.isHost, false);
    assert.equal((await second.client.waitFor((message) => message.type === "bots_state", { label: "the friend's bots_state" })).invite, true);

    // The first join saved the room, with the mark that shows the start card and no solo key.
    await until(() => existsSync(roomFileOf(server, code)), { label: "the room file after the first join" });
    const meta = readRoomMeta(server.dataDir, code);
    assert.deepEqual(meta.botPrefs, { doodle: false, gameRoom: true, soloKey: null });
    assert.equal(meta.audience, "friends");
    assert.equal(meta.ownerProfileId || null, null);

    // The room is private: not in the public list, and nobody can watch it.
    const lobby = await (await fetch(`${server.base}/api/rooms/public`, { cache: "no-store" })).json();
    assert.equal(JSON.stringify(lobby).includes(code), false);

    // The host can start a round there straight away.
    first.client.sendBots("messy_start");
    assert.equal((await waitPhase(first.client, "playing")).phase, "playing");

    // A key is accepted too, and a body that is not an object is simply "no key".
    const withKey = await openMessyRoom(server, { userKey: "some-device-key-0003" });
    assert.deepEqual([withKey.status, withKey.body.solo], [200, false]);
    const odd = await openMessyRoom(server, { userKey: { a: 1 } });
    assert.deepEqual([odd.status, odd.body.solo], [200, false]);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("11. Entry point, accounts configured: the solo room opens for the device that made it and for nobody else, signed in or not", async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url });
  const clients = [];
  try {
    const deviceKey = "device-key-of-the-maker-01";
    const made = await openMessyRoom(server, { userKey: deviceKey });
    assert.equal(made.status, 200);
    assert.equal(made.body.solo, true);
    const code = made.body.code;
    assert.match(code, /^[A-Z0-9]{6}$/);
    assert.equal(existsSync(roomFileOf(server, code)), false);

    // The checks below are only worth something if an ordinary private room refuses a guest here.
    const ordinary = await knock(server, clients, freshCode("PV"), { name: "guest at an ordinary room", userKey: deviceKey });
    assert.equal(ordinary.answer.type, "signin_required");

    // Everybody else is told the room is not available: never asked to sign in,
    // because signing in would not open this door.
    const strangers = [
      { name: "another device, no token", userKey: "device-key-of-a-stranger-2" },
      { name: "no device key, no token" },
      { name: "an account on another device", userKey: "device-key-of-a-stranger-3", token: "tok_bob" },
      { name: "an account with no device key", token: "tok_bob" },
      { name: "a key that only starts the same", userKey: `${deviceKey}x` },
    ];
    for (const stranger of strangers) {
      const { client, answer } = await knock(server, clients, code, stranger);
      assert.deepEqual(answer, { type: "room_blocked", reason: "solo_room" }, stranger.name);
      await until(() => client.closed, { label: `${stranger.name}: the socket to be closed` });
      assert.equal(client.all("signin_required").length, 0, stranger.name);
      assert.equal(client.all("connected").length, 0, stranger.name);
      assert.equal(client.all("history").length, 0, `${stranger.name}: no picture is sent`);
    }
    assert.equal(existsSync(roomFileOf(server, code)), false, "a refused knock saves nothing");

    // The maker, as a guest: in, and host.
    const maker = await knock(server, clients, code, { name: "maker", userKey: deviceKey });
    assert.equal(maker.answer.type, "connected");
    assert.deepEqual([maker.answer.isHost, maker.answer.isOwner, maker.answer.profileId, maker.answer.audience], [true, false, null, "friends"]);
    const state = await maker.client.waitFor((message) => message.type === "bots_state", { label: "the maker's bots_state" });
    assert.deepEqual([state.solo, state.invite, state.canPlay], [true, true, true]);
    await maker.client.waitFor((message) => message.type === "history", { label: "the maker's picture" });

    // What is saved is a salted hash: the device key itself is written nowhere.
    await until(() => existsSync(roomFileOf(server, code)), { label: "the room file after the first join" });
    const saved = readFileSync(roomFileOf(server, code), "utf8");
    assert.equal(saved.includes(deviceKey), false);
    const meta = JSON.parse(saved);
    assert.match(meta.botPrefs.soloKey, /^[0-9a-f]{32}$/);
    assert.deepEqual([meta.botPrefs.gameRoom, meta.audience, meta.ownerProfileId || null], [true, "friends", null]);

    // The maker can play alone.
    maker.client.sendBots("messy_start");
    assert.equal((await waitPhase(maker.client, "playing")).phase, "playing");
    maker.client.sendBots("messy_stop");
    await waitPhase(maker.client, "done");

    // With the maker inside, the door is as closed as before.
    const late = await knock(server, clients, code, { name: "a stranger while the maker is in", token: "tok_bob", userKey: "device-key-of-a-stranger-3" });
    assert.deepEqual(late.answer, { type: "room_blocked", reason: "solo_room" });

    // The maker signs in on the same device: they become the owner, and the room stops being solo.
    const toldGuest = nextBotsState(maker.client, (message) => message.solo === false, "the guest tab hears the room is no longer solo");
    const owner = await knock(server, clients, code, { name: "maker, signed in", token: "tok_alice", userKey: deviceKey });
    assert.equal(owner.answer.type, "connected");
    assert.deepEqual([owner.answer.isOwner, owner.answer.isHost, owner.answer.profileId], [true, true, "alice"]);
    const ownerState = await owner.client.waitFor((message) => message.type === "bots_state", { label: "the owner's bots_state" });
    assert.deepEqual([ownerState.solo, ownerState.invite], [false, true]);
    await toldGuest;
    await until(() => readRoomMeta(server.dataDir, code).ownerProfileId === "alice", { label: "the owner in the room file" });
    await until(() => readRoomMeta(server.dataDir, code).botPrefs.soloKey === null, { label: "the solo key gone from the room file" });

    // From here it is an ordinary owned private room: a second account joins, a guest is asked to sign in.
    const friend = await knock(server, clients, code, { name: "a second account", token: "tok_bob", userKey: "device-key-of-a-stranger-3" });
    assert.equal(friend.answer.type, "connected");
    assert.deepEqual([friend.answer.isOwner, friend.answer.profileId], [false, "bob"]);
    const guest = await knock(server, clients, code, { name: "a guest, later", userKey: "device-key-of-a-stranger-2" });
    assert.equal(guest.answer.type, "signin_required");
    // ... the maker's own device included, once it is signed out again.
    const makerSignedOut = await knock(server, clients, code, { name: "the maker, signed out again", userKey: deviceKey });
    assert.equal(makerSignedOut.answer.type, "signin_required");

    // No usable device key: no room.
    for (const body of [{}, { userKey: "" }, { userKey: "short" }, { userKey: "pb_1234567890" }, { userKey: 12345678901 }, { userKey: "!!!!!!!!!!!!" }]) {
      const refused = await openMessyRoom(server, body);
      assert.deepEqual([refused.status, refused.body], [400, { error: "device_key_required" }], JSON.stringify(body));
    }
    assert.equal(server.output().match(ENGINE_COMPLAINT), null);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
    await accounts.close();
  }
});

test("11. A solo key in a room file means nothing on a server without accounts", async () => {
  // A data folder moved from a site with accounts to one without: the golden
  // rule (everything works with no accounts) wins over the stored key.
  const accounts = await startMockPocketbase();
  const withAccounts = await startServer({ PB_URL: accounts.url });
  const clients = [];
  let code;
  try {
    const made = await openMessyRoom(withAccounts, { userKey: "device-key-of-the-maker-01" });
    code = made.body.code;
    const maker = await knock(withAccounts, clients, code, { name: "maker", userKey: "device-key-of-the-maker-01" });
    assert.equal(maker.answer.type, "connected");
    await until(() => existsSync(roomFileOf(withAccounts, code)), { label: "the room file" });
    await Promise.all(clients.map((client) => client.close()));
  } finally {
    await withAccounts.stop({ keep: true });
    await accounts.close();
  }
  assert.match(readRoomMeta(withAccounts.dataDir, code).botPrefs.soloKey, /^[0-9a-f]{32}$/);
  const without = await startServer({}, { dataDir: withAccounts.dataDir });
  try {
    const anyone = await knock(without, clients, code, { name: "anyone", userKey: "device-key-of-a-stranger-2" });
    assert.equal(anyone.answer.type, "connected");
    const state = await anyone.client.waitFor((message) => message.type === "bots_state", { label: "bots_state" });
    assert.equal(state.invite, true);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await without.stop();
  }
});

test("12. Rate limits and the block list: a classroom behind one address can all play; one device cannot mint rooms without end", async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url });
  try {
    // Seven children, seven devices, one address.
    const codes = new Set();
    for (let child = 1; child <= 7; child += 1) {
      const made = await openMessyRoom(server, { userKey: `classroom-device-${child}` });
      assert.equal(made.status, 200, `child ${child}`);
      codes.add(made.body.code);
    }
    assert.equal(codes.size, 7);
    // One device: six rooms in ten minutes, then no more.
    for (let press = 1; press <= 6; press += 1) {
      assert.equal((await openMessyRoom(server, { userKey: "one-keen-device-01" })).status, 200, `press ${press}`);
    }
    const seventh = await openMessyRoom(server, { userKey: "one-keen-device-01" });
    assert.deepEqual([seventh.status, seventh.body], [429, { error: "rate_limited" }]);
    assert.match(seventh.cacheControl, /no-store/);
    // ... and the next device is not held back by it.
    assert.equal((await openMessyRoom(server, { userKey: "classroom-device-8" })).status, 200);

    // A blocked device gets no room.
    const blocked = await adminFetch(server, `/api/admin/users/${encodeURIComponent("dev:blocked-device-0001")}/block`, { method: "POST", body: { reason: "test" } });
    assert.equal(blocked.status, 200);
    const refused = await openMessyRoom(server, { userKey: "blocked-device-0001" });
    assert.deepEqual([refused.status, refused.body], [403, { error: "blocked" }]);

    // The admin pause closes the entry point; lifting it opens it again.
    assert.equal((await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { botsPaused: true } })).status, 200);
    const paused = await openMessyRoom(server, { userKey: "classroom-device-9" });
    assert.deepEqual([paused.status, paused.body], [503, { error: "bots_off" }]);
    assert.equal((await adminFetch(server, "/api/admin/bots", { method: "PUT", body: { botsPaused: false } })).status, 200);
    assert.equal((await openMessyRoom(server, { userKey: "classroom-device-9" })).status, 200);
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test("12. The address limit: thirty rooms in ten minutes from one address, whatever the devices", async () => {
  const server = await startServer();
  try {
    for (let press = 1; press <= 30; press += 1) {
      assert.equal((await openMessyRoom(server, { userKey: `crowd-device-${press}` })).status, 200, `press ${press}`);
    }
    assert.equal((await openMessyRoom(server, { userKey: "crowd-device-31" })).status, 429);
    assert.equal((await openMessyRoom(server, {})).status, 429, "leaving the key out does not get around it");
  } finally {
    await server.stop();
  }
});

test("13. A game nobody joins leaves nothing: the room is gone from memory after the grace time; a joined one stays", async () => {
  const server = await startServer({ PHANTOM_ROOM_GRACE_MS: "1000" });
  const clients = [];
  try {
    const roomsNow = async () => (await (await fetch(`${server.base}/healthz`, { cache: "no-store" })).json()).rooms;
    const before = await roomsNow();
    const joined = (await openMessyRoom(server, { userKey: "device-that-plays-01" })).body.code;
    const player = await knock(server, clients, joined, { name: "player", userKey: "device-that-plays-01" });
    assert.equal(player.answer.type, "connected");
    await player.client.waitFor((message) => message.type === "history", { label: "the player's picture" });
    await player.client.close();
    assert.equal(await roomsNow(), before + 1);

    const unjoined = (await openMessyRoom(server, { userKey: "device-that-leaves-01" })).body.code;
    assert.equal(await roomsNow(), before + 2);
    await until(async () => (await roomsNow()) === before + 1, { timeoutMs: 5000, label: "the unjoined room to be swept" });
    assert.equal(existsSync(roomFileOf(server, unjoined)), false);
    assert.equal(existsSync(join(server.dataDir, ".rooms", `${unjoined}.history.json`)), false);

    // The room that was joined once is still there, and still a game room.
    await until(() => existsSync(roomFileOf(server, joined)), { label: "the joined room's file" });
    await sleep(1500);
    assert.equal(await roomsNow(), before + 1);
    const back = await knock(server, clients, joined, { name: "player again", userKey: "device-that-plays-01" });
    assert.equal(back.answer.type, "connected");
    assert.equal((await back.client.waitFor((message) => message.type === "bots_state", { label: "bots_state" })).invite, true);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

// ---- The Wall label ------------------------------------------------------------------------

// The smallest real PNG: the Wall checks the bytes, not the picture.
const ONE_PIXEL_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let wallPoster = 0;
// Post one picture to the Wall as a fresh anonymous device, saying which room it came from.
async function postToWall(server, title, room) {
  wallPoster += 1;
  const body = { userKey: `wall-test-device-${wallPoster}`, title, frames: [ONE_PIXEL_PNG] };
  if (room !== undefined) body.room = room;
  const response = await fetch(`${server.base}/api/wall`, {
    method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const answer = await response.json();
  assert.equal(response.status, 200, JSON.stringify(answer));
  return answer.id;
}

async function wallPostsById(server) {
  const feed = await (await fetch(`${server.base}/api/wall?sort=new&limit=60`, { cache: "no-store" })).json();
  return new Map(feed.posts.map((post) => [post.id, post]));
}

test("15. Wall label: a post from a room that holds bot paint says so; a post from any other room does not", async () => {
  const first = await startServer({ MESSY_ROUND_MS: "20000" });
  const clients = [];
  const ids = {};
  try {
    // A private room where the bots have doodled.
    const host = await joinRoom(first, clients, freshCode("WL"), { name: "host" });
    host.sendOp(personOp("mine", [{ x: 3700, y: 2300, pressure: 0.5 }, { x: 3720, y: 2320, pressure: 0.5 }]));
    ids.before = await postToWall(first, "Before the bots", host.room);
    await doodleOn(host);
    await host.waitFor(() => botOpsOf(host).some((op) => op.end), { timeoutMs: 15_000, label: "a finished bot stroke" });
    ids.doodled = await postToWall(first, "With doodles", host.room);
    ids.lowerCase = await postToWall(first, "Room code in lower case", host.room.toLowerCase());

    // The bots going home changes nothing: their paint is still on the page.
    const home = nextBotsState(host, (message) => message.bots.length === 0, "the bots go home");
    host.sendBots("home");
    await home;
    ids.afterHome = await postToWall(first, "After the bots went home", host.room);

    // A room with only a person's paint, no room at all, and a room that does not exist.
    const plain = await joinRoom(first, clients, freshCode("WP"), { name: "plain" });
    plain.sendOp(personOp("only-mine", [{ x: 900, y: 900, pressure: 0.5 }, { x: 960, y: 930, pressure: 0.5 }]));
    await sleep(150);
    ids.plain = await postToWall(first, "People only", plain.room);
    ids.noRoom = await postToWall(first, "No room named");
    ids.unknown = await postToWall(first, "A room that is not there", "NOSUCHROOM1");

    // A Messy Bots round: the mess is bot paint while it is on the page, and gone with the round.
    const game = await joinRoom(first, clients, freshCode("WG"), { name: "player" });
    game.sendOp(personOp("art", [{ x: 2000, y: 1200, pressure: 0.5 }, { x: 2060, y: 1230, pressure: 0.5 }]));
    game.sendBots("messy_start");
    await waitPhase(game, "playing");
    await game.waitFor((message) => message.type === "op" && isMessOp(message.op), { timeoutMs: 15_000, label: "mess on the page" });
    ids.midRound = await postToWall(first, "In the middle of a round", game.room);
    game.sendBots("messy_stop");
    await waitPhase(game, "done");
    await game.waitFor(fromNow(game, (message) => message.type === "messy_state" && message.messy === null), { timeoutMs: 8000, label: "the result to come down" });
    ids.afterRound = await postToWall(first, "After the round", game.room);

    // A clear takes the doodles off the page, and the label off later posts.
    // (One socket's messages are handled in order: the answer to "state" comes after the clear.)
    host.send({ type: "clear" });
    const afterClear = nextBotsState(host, () => true, "the state after the clear");
    host.sendBots("state");
    await afterClear;
    assert.equal((await historyOf(first, clients, host.room)).length, 0, "the clear emptied the room");
    ids.afterClear = await postToWall(first, "After a clear", host.room);

    const expected = {
      before: false, doodled: true, lowerCase: true, afterHome: true, plain: false, noRoom: false, unknown: false,
      midRound: true, afterRound: false, afterClear: false,
    };
    const posts = await wallPostsById(first);
    for (const [name, withBots] of Object.entries(expected)) {
      assert.equal(posts.get(ids[name])?.withBots, withBots, name);
    }
    // One post read by itself carries the same field.
    const single = await (await fetch(`${first.base}/api/wall/${ids.doodled}`, { cache: "no-store" })).json();
    assert.equal(single.post.withBots, true);
    assert.equal(first.output().match(ENGINE_COMPLAINT), null);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await first.stop({ keep: true });
  }
  // The label is stored with the post: it is still there after a restart.
  const second = await startServer({}, { dataDir: first.dataDir });
  try {
    const posts = await wallPostsById(second);
    assert.equal(posts.get(ids.doodled)?.withBots, true);
    assert.equal(posts.get(ids.midRound)?.withBots, true);
    assert.equal(posts.get(ids.plain)?.withBots, false);
  } finally {
    await second.stop();
  }
});

test("15. Wall label: a post saved before the label existed shows none", async () => {
  const dataDir = scratchDataDir();
  const wallDir = join(dataDir, ".wall");
  mkdirSync(wallDir, { recursive: true });
  const old = {
    id: "wp_oldpost1", title: "An older post", tags: [], artist: "A Drawesome artist", ownerKey: "an-old-device-key", createdAt: Date.now() - 86_400_000,
    votedBy: {}, reportedBy: {}, frameCount: 1, durationMs: 400, reports: 0, hidden: false, challenge: null, event: null, eventDay: null,
    eventPrompt: null, allowRemix: false, parentPostId: null, rootPostId: null,
  };
  writeFileSync(join(wallDir, `${old.id}.json`), JSON.stringify(old));
  writeFileSync(join(wallDir, `${old.id}.frames.json`), JSON.stringify([ONE_PIXEL_PNG]));
  const server = await startServer({}, { dataDir });
  try {
    const posts = await wallPostsById(server);
    assert.equal(posts.get(old.id).title, "An older post");
    assert.equal(posts.get(old.id).withBots, false);
  } finally {
    await server.stop();
  }
});

// ---- Configuration -------------------------------------------------------------------------

test("The bot test knobs change nothing unless NODE_ENV is 'test'", async () => {
  // The harness sets every knob (a 150 ms countdown, a 2.5 s round, bots 25 times faster).
  // A server that is not under test must run on its real numbers whatever the environment says.
  for (const mode of ["production", ""]) {
    const server = await startServer({ NODE_ENV: mode, MESSY_MAX_ROOM_OPS: "1" });
    const clients = [];
    try {
      const host = await joinRoom(server, clients, freshCode("KN"), { name: "host" });
      host.sendOp(personOp("one", shortLine(300, 300)));
      host.sendOp(personOp("two", shortLine(300, 500), 2));
      host.sendBots("messy_start");
      const countdown = await waitPhase(host, "countdown");
      assert.deepEqual([countdown.msLeft, countdown.totalMs], [4000, 4000], `NODE_ENV=${JSON.stringify(mode)}: the real countdown`);
      assert.equal(host.all("bots_denied").length, 0, "two strokes are not 'too big': MESSY_MAX_ROOM_OPS was ignored");
      await sleep(600);
      assert.equal(roundStates(host).at(-1).phase, "countdown", "still counting down after 600 ms");
      host.sendBots("messy_stop");
      assert.equal((await waitPhase(host, "done")).result.outcome, "stopped");
    } finally {
      await Promise.all(clients.map((client) => client.close()));
      await server.stop();
    }
  }
});
