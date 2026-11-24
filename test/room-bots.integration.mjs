// Room paint bots against a real server.
//
//   node --test test/room-bots.integration.mjs
//
// Every server here runs on a port the OS hands out, with its own scratch
// DATA_DIR, no accounts unless a test starts the mock account service, and
// every paid or outside service switched off. Never point this at a live site.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SimClient } from "./harness/client.mjs";
import { startMockPocketbase } from "./harness/mockPocketbase.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

// Start server.js for one test. `extraEnv` is laid over the safe defaults.
async function startServer(extraEnv = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "drawesome-room-bots-"));
  assert.equal(resolve(dataDir).startsWith(resolve(tmpdir())), true);
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      DATA_DIR: dataDir,
      NODE_ENV: "test",
      ADMIN_KEY: "room-bots-test-key",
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
  const stop = async () => {
    if (child.exitCode == null) {
      child.kill("SIGTERM");
      await new Promise((done) => {
        child.once("exit", done);
        setTimeout(done, 8000);
      });
    }
    rmSync(dataDir, { recursive: true, force: true });
    return child.exitCode;
  };
  if (!healthy) {
    await stop();
    throw new Error(`test server did not become healthy:\n${output.slice(-2000)}`);
  }
  return { base, wsBase: `ws://127.0.0.1:${port}`, dataDir, child, stop, output: () => output };
}

let codeSeed = 0;
function freshCode(prefix = "BT") {
  codeSeed += 1;
  return `${prefix}${Date.now().toString(36).slice(-4)}${codeSeed}`.toUpperCase().slice(0, 12);
}

// The newest roster a client holds.
function roster(client) {
  return client.last("userList")?.users || [];
}

// Send a rename and wait for the roster broadcast that always follows it.
async function rename(client, name) {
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

test("10. Names: a person cannot take a paint bot's name", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const host = new SimClient(server.wsBase, { room: freshCode(), name: "host" });
    clients.push(host);
    const connected = await host.connect();
    const original = connected.userName;
    assert.ok(original, "the server names every guest");
    await host.waitFor((message) => message.type === "userList");

    const peer = new SimClient(server.wsBase, { room: host.room, name: "peer" });
    clients.push(peer);
    await peer.connect();

    for (const reserved of ["Pip the bot", "Paint Bot"]) {
      const result = await rename(host, reserved);
      assert.equal(result.rejected, true, `${reserved} must be refused`);
      assert.equal(result.reason, "that name is saved for the paint bots");
      assert.equal(result.name, original, "the roster keeps the old name");
      assert.equal(host.last("rename_rejected").name, original);
    }
    // The other member never saw a bot name on a person either.
    await peer.waitFor(() => peer.all("userList").length >= 3, { label: "peer rosters" });
    for (const message of peer.all("userList")) {
      for (const entry of message.users) {
        assert.doesNotMatch(entry.name, /bot/i);
      }
    }
    assert.equal(peer.all("system").some((message) => /bot/i.test(message.text || "")), false);

    for (const allowed of ["Abbot", "Fern"]) {
      const result = await rename(host, allowed);
      assert.equal(result.rejected, false, `${allowed} must be accepted`);
      assert.equal(result.name, allowed);
    }
    await peer.waitFor(() => roster(peer).some((entry) => entry.name === "Fern"), { label: "peer sees Fern" });
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Names: an account whose display name reads like a bot's joins under a guest name", async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url });
  const clients = [];
  try {
    // The mock account service names a user "Grown-up <id>".
    const plain = new SimClient(server.wsBase, { room: "DOODLE", token: "tok_alice", name: "alice" });
    clients.push(plain);
    const plainConnected = await plain.connect();
    assert.equal(plainConnected.userName, "Grown-up alice", "an ordinary account keeps its display name");
    assert.equal(plainConnected.profileId, "alice");

    const botish = new SimClient(server.wsBase, { room: "DOODLE", token: "tok_Bot", name: "botish" });
    clients.push(botish);
    const botConnected = await botish.connect();
    assert.equal(botConnected.profileId, "Bot", "the account is still signed in");
    assert.notEqual(botConnected.userName, "Grown-up Bot");
    assert.doesNotMatch(botConnected.userName, /bot/i);
    assert.match(botConnected.userName, /^[A-Z][a-z]+ [A-Z][a-z]+\d?$/, "a generated guest name");

    // The joiner is sent the whole roster; the person already there is told who joined.
    await botish.waitFor(() => roster(botish).length === 2, { label: "both people in the roster" });
    for (const entry of roster(botish)) {
      assert.doesNotMatch(entry.name, /bot/i);
    }
    const joined = await plain.waitFor((message) => message.type === "userJoined", { label: "userJoined" });
    assert.doesNotMatch(JSON.stringify(joined), /Grown-up Bot/);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
    await accounts.close();
  }
});
