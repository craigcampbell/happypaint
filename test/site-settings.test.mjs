// The site-wide admin switches (server/siteSettings.js) and the admin routes
// that flip them (roomBots.registerRoutes).
//
//   node --test test/site-settings.test.mjs
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import express from "express";

import { createRoomBots } from "../server/roomBots.js";
import { createSiteSettings } from "../server/siteSettings.js";

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "drawesome-site-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const stored = (dir) => JSON.parse(readFileSync(join(dir, ".site-settings.json"), "utf8"));

test("every switch is off when the file is missing, unreadable or the wrong shape", (t) => {
  const missing = scratch(t);
  assert.deepEqual(createSiteSettings({ dataDir: missing }).get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });
  assert.deepEqual(readdirSync(missing), [], "reading the switches writes nothing");

  const warn = t.mock.method(console, "warn", () => {});
  for (const text of ["{not json", "[]", "null", "\"on\"", "7"]) {
    const dir = scratch(t);
    writeFileSync(join(dir, ".site-settings.json"), text);
    assert.deepEqual(createSiteSettings({ dataDir: dir }).get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" }, text);
  }
  assert.equal(warn.mock.callCount(), 5, "a bad file is mentioned once each time");
  for (const call of warn.mock.calls) assert.equal(String(call.arguments[0]).includes(tmpdir()), false, "without a path");

  // Only the value true switches something on.
  const odd = scratch(t);
  writeFileSync(join(odd, ".site-settings.json"), JSON.stringify({ version: 1, publicRoomBots: "yes", botsPaused: 1 }));
  assert.deepEqual(createSiteSettings({ dataDir: odd }).get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });
  const on = scratch(t);
  writeFileSync(join(on, ".site-settings.json"), JSON.stringify({ version: 1, publicRoomBots: true, botsPaused: true }));
  assert.deepEqual(createSiteSettings({ dataDir: on }).get(), { publicRoomBots: true, botsPaused: true, seasonOverride: "auto" });
});

test("set saves first, survives a new instance, and tells its listener once per change", (t) => {
  const dir = scratch(t);
  const heard = [];
  const settings = createSiteSettings({ dataDir: dir, onChange: (state) => heard.push(state) });
  assert.deepEqual(settings.set({ publicRoomBots: true }), { publicRoomBots: true, botsPaused: false, seasonOverride: "auto" });
  assert.deepEqual(stored(dir), { version: 1, publicRoomBots: true, botsPaused: false, seasonOverride: "auto" });
  assert.equal(statSync(join(dir, ".site-settings.json")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), [".site-settings.json"], "no temp file is left behind");
  assert.deepEqual(heard, [{ publicRoomBots: true, botsPaused: false, seasonOverride: "auto" }]);

  // The same value again: nothing changes, nobody is told.
  settings.set({ publicRoomBots: true });
  assert.equal(heard.length, 1);
  settings.set({ botsPaused: true, publicRoomBots: false });
  assert.deepEqual(heard[1], { publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });
  assert.equal(heard.length, 2);

  // What get() hands out is a copy.
  settings.get().botsPaused = false;
  assert.equal(settings.get().botsPaused, true);
  assert.deepEqual(createSiteSettings({ dataDir: dir }).get(), { publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });

  // Only booleans, only as an object.
  for (const bad of [null, [], "on", { botsPaused: "yes" }, { publicRoomBots: 1 }]) {
    assert.throws(() => settings.set(bad), TypeError);
  }
  assert.deepEqual(settings.get(), { publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });
  assert.equal(heard.length, 2);
  // A key it does not know is not a switch: ignored, never stored.
  settings.set({ somethingElse: true, botsPaused: false });
  assert.deepEqual(stored(dir), { version: 1, publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });

  // A listener that throws does not undo a saved change.
  const error = t.mock.method(console, "error", () => {});
  const loud = createSiteSettings({ dataDir: dir, onChange: () => { throw new Error("listener"); } });
  assert.deepEqual(loud.set({ publicRoomBots: true }), { publicRoomBots: true, botsPaused: false, seasonOverride: "auto" });
  assert.equal(stored(dir).publicRoomBots, true);
  assert.equal(error.mock.callCount(), 1);
});

test("a key the module does not know is kept when it writes", (t) => {
  const dir = scratch(t);
  writeFileSync(join(dir, ".site-settings.json"), JSON.stringify({ version: 1, botsPaused: true, connectOpen: { beta: [1, 2] }, wallBanner: "hello" }));
  const settings = createSiteSettings({ dataDir: dir });
  assert.deepEqual(settings.get(), { publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });
  settings.set({ publicRoomBots: true });
  assert.deepEqual(stored(dir), { version: 1, connectOpen: { beta: [1, 2] }, wallBanner: "hello", publicRoomBots: true, botsPaused: true, seasonOverride: "auto" });
});

test("seasonOverride: auto by default, only its three values, and onChange names what changed", (t) => {
  // A stored value outside the list loads as auto (and the booleans as before).
  const odd = scratch(t);
  writeFileSync(join(odd, ".site-settings.json"), JSON.stringify({ version: 1, seasonOverride: "maybe", botsPaused: true }));
  assert.deepEqual(createSiteSettings({ dataDir: odd }).get(), { publicRoomBots: false, botsPaused: true, seasonOverride: "auto" });
  for (const value of ["on", "off", "auto"]) {
    const dir = scratch(t);
    writeFileSync(join(dir, ".site-settings.json"), JSON.stringify({ version: 1, seasonOverride: value }));
    assert.equal(createSiteSettings({ dataDir: dir }).get().seasonOverride, value);
  }
  for (const value of [true, 1, "ON", null, ["on"]]) {
    const dir = scratch(t);
    writeFileSync(join(dir, ".site-settings.json"), JSON.stringify({ version: 1, seasonOverride: value }));
    assert.equal(createSiteSettings({ dataDir: dir }).get().seasonOverride, "auto", JSON.stringify(value));
  }

  const dir = scratch(t);
  writeFileSync(join(dir, ".site-settings.json"), JSON.stringify({ version: 1, connectOpen: { beta: [1] } }));
  const heard = [];
  const settings = createSiteSettings({ dataDir: dir, onChange: (state, changed) => heard.push({ state, changed }) });
  for (const bad of ["yes", true, "ON", "", null, 2]) {
    assert.throws(() => settings.set({ seasonOverride: bad }), TypeError, JSON.stringify(bad));
  }
  assert.throws(() => settings.set({ seasonOverride: "on", botsPaused: "yes" }), TypeError, "one bad key refuses the whole patch");
  assert.equal(settings.get().seasonOverride, "auto", "a refused patch changes nothing");
  assert.equal(settings.get().botsPaused, false);
  assert.deepEqual(heard, []);

  assert.deepEqual(settings.set({ seasonOverride: "off" }), { publicRoomBots: false, botsPaused: false, seasonOverride: "off" });
  assert.deepEqual(heard, [{ state: { publicRoomBots: false, botsPaused: false, seasonOverride: "off" }, changed: ["seasonOverride"] }]);
  assert.deepEqual(stored(dir), { version: 1, connectOpen: { beta: [1] }, publicRoomBots: false, botsPaused: false, seasonOverride: "off" }, "unknown keys are still kept");
  settings.set({ seasonOverride: "off" });
  assert.equal(heard.length, 1, "the same value again tells nobody");
  settings.set({ botsPaused: true, seasonOverride: "on" });
  assert.deepEqual(heard[1].changed, ["botsPaused", "seasonOverride"]);
  settings.set({ publicRoomBots: true });
  assert.deepEqual(heard[2].changed, ["publicRoomBots"]);
  assert.equal(createSiteSettings({ dataDir: dir }).get().seasonOverride, "on", "survives a new instance");
});

test("a failed write throws and leaves memory as it was", (t) => {
  const dir = scratch(t);
  const heard = [];
  // A data folder that cannot exist: its parent is a file.
  writeFileSync(join(dir, "a-file"), "x");
  const settings = createSiteSettings({ dataDir: join(dir, "a-file", "data"), onChange: (state) => heard.push(state) });
  assert.throws(() => settings.set({ botsPaused: true }));
  assert.deepEqual(settings.get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });
  assert.deepEqual(heard, []);
});

// ---- The admin routes ------------------------------------------------------------------------

async function adminFixture(t) {
  const dir = scratch(t);
  const rooms = new Map();
  const sent = [];
  let engine = null;
  const settings = createSiteSettings({ dataDir: dir, onChange: (state) => engine.onSettings(state) });
  engine = createRoomBots({
    rooms,
    settings: () => settings.get(),
    appendRoomOp: (roomId, room, op) => { room.history.push(op); },
    broadcast: (roomId, message) => sent.push({ roomId, message }),
    historyCapFor: () => 12_000,
    persistRoom: () => {},
    isFeatured: (code) => code === "DOODLE",
    isFlagRoom: () => false,
    inkEnforcedFor: () => false,
    isShuttingDown: () => false,
    autoStart: false,
  });
  const app = express();
  app.use(express.json());
  engine.registerRoutes(app, {
    siteSettings: settings,
    adminGuard(req, res) {
      res.set("Cache-Control", "no-store");
      if (req.get("x-admin-key") === "test-key") return true;
      res.status(401).json({ error: "unauthorized" });
      return false;
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); engine.stopAll(); });
  const request = (method, body, { admin = true } = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/admin/bots`, {
    method,
    headers: { ...(admin ? { "x-admin-key": "test-key" } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  // A featured public room with one person in it.
  const room = {
    code: "DOODLE", audience: "kid_safe", users: new Map([["u1", { id: "u1", ws: { readyState: 1, send() {} } }]]), bots: new Map(),
    history: [], historyGen: 0, hiddenOpIds: new Set(), frames: [{ id: "f0", layers: [{ id: "L0", visible: true, locked: false }] }],
    symmetry: { mode: "none", copies: 1 },
  };
  rooms.set("DOODLE", room);
  return { dir, settings, engine, request, room, sent };
}

test("GET and PUT /api/admin/bots: admins only; the switches are saved and the engine hears at once", async (t) => {
  const f = await adminFixture(t);
  for (const method of ["GET", "PUT"]) {
    const refused = await f.request(method, method === "PUT" ? { botsPaused: true } : undefined, { admin: false });
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: "unauthorized" });
  }
  assert.deepEqual(f.settings.get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });

  const first = await f.request("GET");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.deepEqual(await first.json(), {
    settings: { publicRoomBots: false, botsPaused: false },
    engine: { enabled: true, strained: false, activeRooms: 0, activeBots: 0, opsLastMinute: 0, rooms: [] },
  });

  // The public switch: the featured room with a person in it gets its bots without a restart.
  const on = await f.request("PUT", { publicRoomBots: true });
  assert.equal(on.status, 200);
  const report = await on.json();
  assert.deepEqual(report.settings, { publicRoomBots: true, botsPaused: false });
  assert.equal(report.engine.activeRooms, 1);
  assert.equal(report.engine.activeBots, 2);
  assert.deepEqual(report.engine.rooms.map((row) => [row.code, row.audience, row.people, row.mode]), [["DOODLE", "kid_safe", 1, "doodle"]]);
  for (const name of report.engine.rooms[0].bots) assert.match(name, / the bot$/);
  assert.equal(stored(f.dir).publicRoomBots, true);
  assert.equal(f.room.bots.size, 2);
  assert.equal(JSON.stringify(report).includes("u1"), false, "the report names no person");

  // The pause: every bot leaves at once.
  const paused = await f.request("PUT", { botsPaused: true });
  assert.deepEqual((await paused.json()).settings, { publicRoomBots: true, botsPaused: true });
  assert.equal(f.room.bots.size, 0);
  assert.equal(f.sent.at(-1).message.type, "bots_state");
  assert.equal(f.sent.at(-1).message.why, "paused");

  // Both at once; and off again brings the bots back.
  const both = await f.request("PUT", { publicRoomBots: true, botsPaused: false });
  assert.deepEqual((await both.json()).settings, { publicRoomBots: true, botsPaused: false });
  assert.equal(f.room.bots.size, 2);
  const off = await f.request("PUT", { publicRoomBots: false });
  assert.equal((await off.json()).engine.activeBots, 0);
  assert.equal(f.room.bots.size, 0);
  assert.deepEqual([f.sent.at(-1).message.allowed, f.sent.at(-1).message.why], [false, "public_off"]);
});

test("PUT /api/admin/bots refuses any other body, and says so when the file cannot be written", async (t) => {
  const f = await adminFixture(t);
  for (const body of [{}, [], { publicRoomBots: "yes" }, { botsPaused: 1 }, { publicRoomBots: true, other: true }, { other: true }, "null", "7", "{not json"]) {
    const response = await f.request("PUT", body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: "invalid_request" });
  }
  const none = await f.request("PUT");
  assert.equal(none.status, 400);
  assert.deepEqual(f.settings.get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" });

  // The data folder goes away and a file takes its place: nothing can be saved.
  rmSync(f.dir, { recursive: true, force: true });
  writeFileSync(f.dir, "not a folder");
  t.after(() => rmSync(f.dir, { force: true }));
  const failed = await f.request("PUT", { publicRoomBots: true });
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: "persistence_failed" });
  assert.deepEqual(f.settings.get(), { publicRoomBots: false, botsPaused: false, seasonOverride: "auto" }, "memory is unchanged");
  assert.equal(f.room.bots.size, 0, "and no bot was started");
  assert.deepEqual((await (await f.request("GET")).json()).settings, { publicRoomBots: false, botsPaused: false });
});
