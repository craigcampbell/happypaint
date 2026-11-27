/* eslint-env node */
// A real server.js for the paint bot tests (test/room-bots.integration.mjs,
// test/messy-bots.integration.mjs), plus the few helpers both files share.
//
// Every server started here listens on a port the OS hands out, keeps its data
// in its own scratch folder under the OS temp folder, runs without accounts
// unless a test passes a mock account service, and has every paid or outside
// service switched off. Never point any of this at a live site.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { WebSocket } from "ws";

import { SimClient } from "./client.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const ADMIN_KEY = "room-bots-test-key";

export const sleep = (ms) => new Promise((wait) => setTimeout(wait, ms));

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

// A scratch data folder under the OS temp folder, never anywhere else.
export function scratchDataDir() {
  const dataDir = mkdtempSync(join(tmpdir(), "drawesome-room-bots-"));
  assert.equal(resolve(dataDir).startsWith(resolve(tmpdir())), true);
  return dataDir;
}

// Start server.js for one test. `extraEnv` is laid over the safe defaults.
// `options.dataDir` reuses a scratch folder (a restart, or room files a test
// wrote by hand); stop({ keep: true }) leaves it in place for the next start.
// `options.nodeArgs` go before server.js (the OpenRouter fixture's --import).
export async function startServer(extraEnv = {}, options = {}) {
  const dataDir = options.dataDir || scratchDataDir();
  assert.equal(resolve(dataDir).startsWith(resolve(tmpdir())), true);
  const port = await freePort();
  const child = spawn(process.execPath, [...(options.nodeArgs || []), "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      NODE_ENV: "test",
      ADMIN_KEY,
      PB_URL: "",
      POCKETBASE_URL: "",
      AUTO_CLOSE: "off",
      STRIPE_CHECKOUT_ENABLED: "false",
      STRIPE_SECRET_KEY: "",
      AI_COLORING_ENABLED: "false",
      OPENROUTER_API_KEY: "",
      BOT_TICK_MS: "20",
      BOT_PACE: "25",
      MESSY_COUNTDOWN_MS: "150",
      MESSY_ROUND_MS: "2500",
      MESSY_RESULT_MS: "600",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  let healthy = false;
  while (Date.now() < deadline && child.exitCode == null) {
    try {
      const response = await fetch(`${base}/healthz`, { cache: "no-store" });
      if (response.ok) { healthy = true; break; }
    } catch {
      // Still starting.
    }
    await new Promise((wait) => setTimeout(wait, 80));
  }
  const stop = async ({ keep = false } = {}) => {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill("SIGTERM");
      await new Promise((done) => {
        child.once("exit", done);
        setTimeout(done, 9000);
      });
    }
    if (!keep) rmSync(dataDir, { recursive: true, force: true });
    return child.exitCode;
  };
  if (!healthy) {
    await stop();
    throw new Error(`test server did not become healthy:\n${output.slice(-2000)}`);
  }
  return { base, wsBase: `ws://127.0.0.1:${port}`, dataDir, child, stop, output: () => output };
}

let codeSeed = 0;
export function freshCode(prefix = "BT") {
  codeSeed += 1;
  return `${prefix}${Date.now().toString(36).slice(-4)}${codeSeed}`.toUpperCase().slice(0, 12);
}

// A stored draw op as server.js writes it.
export function storedOp(opId, userId, strokeId, extra = {}) {
  return {
    kind: "draw",
    strokeId,
    points: [{ x: 400 + opId * 9, y: 300, pressure: 0.5 }, { x: 420 + opId * 9, y: 320, pressure: 0.5 }],
    settings: { brush: "marker", color: "#123456", size: 12, opacity: 1, variation: 0, seed: opId },
    layerId: "L0",
    end: true,
    userId,
    opId,
    ...extra,
  };
}

// Write a room's three files the way a previous run of the server left them.
export function writeRoomFiles(dataDir, code, { meta = {}, base = [], log = [] }) {
  const dir = join(dataDir, ".rooms");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${code}.json`), JSON.stringify({ savedAt: Date.now(), createdAt: Date.now() - 60_000, ...meta }));
  writeFileSync(join(dir, `${code}.history.json`), JSON.stringify({ history: base }));
  writeFileSync(join(dir, `${code}.ops.jsonl`), log.map((op) => `${JSON.stringify(op)}\n`).join(""));
}

export function readRoomMeta(dataDir, code) {
  return JSON.parse(readFileSync(join(dataDir, ".rooms", `${code}.json`), "utf8"));
}

// A room's stored history: the base file plus the ops appended since.
export function readRoomHistory(dataDir, code) {
  const dir = join(dataDir, ".rooms");
  let history = existsSync(join(dir, `${code}.history.json`))
    ? JSON.parse(readFileSync(join(dir, `${code}.history.json`), "utf8")).history
    : [];
  let last = history.length ? history[history.length - 1].opId : 0;
  if (existsSync(join(dir, `${code}.ops.jsonl`))) {
    history = history.slice();
    for (const line of readFileSync(join(dir, `${code}.ops.jsonl`), "utf8").split("\n").filter(Boolean)) {
      const op = JSON.parse(line);
      if (op.opId > last) { history.push(op); last = op.opId; }
    }
  }
  return history;
}

export async function joinRoom(server, clients, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, ...opts });
  clients.push(client);
  await client.connect();
  await client.waitFor((message) => message.type === "history", { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}

// The newest roster a client holds.
export function roster(client) {
  return client.last("userList")?.users || [];
}

// Send a rename and wait for the roster broadcast that always follows it.
export async function rename(client, name) {
  const seen = client.all("userList").length;
  const rejectedBefore = client.all("rename_rejected").length;
  client.send({ type: "rename", name });
  await client.waitFor(() => client.all("userList").length > seen, { label: `roster after rename to ${name}` });
  return {
    rejected: client.all("rename_rejected").length > rejectedBefore,
    reason: client.last("rename_rejected")?.reason || null,
    name: roster(client).find((entry) => entry.id === client.connected.userId)?.name,
  };
}

// An admin request to a test server: the admin key goes in a header, as the console sends it.
export function adminFetch(server, path, { method = "GET", body } = {}) {
  return fetch(`${server.base}${path}`, {
    method,
    cache: "no-store",
    headers: { "x-admin-key": ADMIN_KEY, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

// A moderator's "glass room" socket (/watch/CODE): the same mailbox as a
// SimClient, but it joins with modwatch=1 and proves itself with the admin key
// in its first frame. It is never in the roster and never counted.
export class ModWatchClient extends SimClient {
  connect({ timeoutMs = 4000 } = {}) {
    this.ws = new WebSocket(`${this.baseUrl}/ws?room=${encodeURIComponent(this.room)}&modwatch=1`);
    this.ws.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.messages.push(message);
      if (message.type === "connected") this.connected = message;
      this._drainWaiters();
    });
    this.ws.on("close", (code, reason) => {
      this.closed = true;
      this.closeInfo = { code, reason: reason ? reason.toString() : "" };
      this._drainWaiters();
    });
    this.ws.on("error", () => { /* the close handler reports the outcome */ });
    return new Promise((resolveConnected, reject) => {
      this.ws.once("open", () => {
        this.ws.send(JSON.stringify({ type: "mod_auth", key: ADMIN_KEY }));
        this.waitFor((message) => message.type === "connected" || message.type === "mod_denied", { timeoutMs })
          .then((message) => (message.type === "connected" ? resolveConnected(message) : reject(new Error(`moderator refused: ${message.reason}`))))
          .catch(reject);
      });
      this.ws.once("error", (error) => reject(new Error(`moderator socket error before open: ${error.message}`)));
    });
  }
}

// Start watching a room as a moderator and wait for its picture.
export async function watchRoom(server, clients, room) {
  const moderator = new ModWatchClient(server.wsBase, { room, name: "moderator" });
  clients.push(moderator);
  await moderator.connect();
  await moderator.waitFor((message) => message.type === "history", { timeoutMs: 8000, label: `the moderator's history of ${room}` });
  return moderator;
}
