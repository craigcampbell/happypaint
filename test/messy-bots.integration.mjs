// Messy Bots and the moderation side of paint bots, against a real server.
//
//   node --test test/messy-bots.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR and every paid or outside service switched off
// (test/harness/botsServer.mjs). Never point this at a live site.
//
// The items are numbered as in the feature's test plan. The round itself
// (items 1 to 13 and 15 to 20) arrives with server/messyBots.js; item 14 is
// here already, without its end-of-round part.
import assert from "node:assert/strict";
import test from "node:test";

import { brushSettings } from "../server/botDoodles.js";
import { adminFetch, freshCode, joinRoom, roster, sleep, startServer, watchRoom } from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";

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
    moderator.send({ type: "mod_hide", opIds: strokeOps });
    const state = await rested;
    assert.deepEqual([state.doodle, state.resting], [true, true]);
    const hiddenHistory = (await host.waitFor(fromNow(host, (message) => message.type === "history" && !message.ops.some((op) => strokeOps.includes(op.opId))), { timeoutMs: 6000, label: "the picture without the bot's stroke" })).ops;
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
