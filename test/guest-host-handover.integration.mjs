// The public copy (SafetyPage hosts card, ParentsPage classroom step 3) says
// what happens to an unowned private room's guest host role when the guest
// host leaves: it goes to the next painter who JOINS, not to someone already
// in the room. This pins that behaviour so the copy and the code stay matched.
//
//   node --test test/guest-host-handover.integration.mjs
//
// Real server.js on an OS-assigned port with a scratch DATA_DIR and every
// account / paid setting empty (test/harness/botsServer.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { freshCode, sleep, startServer } from "./harness/botsServer.mjs";
import { SimClient } from "./harness/client.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// A host-only action with a visible answer: renaming the room.
async function canHost(client, others, title) {
  client.send({ type: "rename_room", name: title });
  try {
    await others[0].waitFor((m) => m.type === "room_renamed" && m.title === title, { timeoutMs: 800, label: title });
    return true;
  } catch {
    return false;
  }
}

test("guest host role goes to the next painter who joins, not to one already there", async () => {
  const server = await startServer();
  const clients = [];
  try {
    const room = freshCode("GH");
    const first = new SimClient(server.wsBase, { room, name: "first" });
    clients.push(first);
    assert.equal((await first.connect()).isHost, true, "the first painter in an unowned private room hosts it");

    const stayer = new SimClient(server.wsBase, { room, name: "stayer" });
    clients.push(stayer);
    assert.equal((await stayer.connect()).isHost, false);
    assert.equal(await canHost(first, [stayer], "First's room"), true);

    await first.close();
    await stayer.waitFor((m) => m.type === "userLeft", { label: "the host leaving" });
    await sleep(150);
    assert.equal(stayer.all("role_changed").length, 0, "nobody already in the room is promoted");
    assert.equal(await canHost(stayer, [stayer], "Stayer's room"), false, "the painter who stayed cannot host");

    const next = new SimClient(server.wsBase, { room, name: "next" });
    clients.push(next);
    assert.equal((await next.connect()).isHost, true, "the next painter to join becomes the guest host");
    assert.equal(await canHost(next, [stayer], "Next's room"), true);
  } finally {
    await Promise.all(clients.map((client) => client.close().catch(() => {})));
    await server.stop();
  }
});

test("the public copy describes that hand-over", () => {
  const safety = readFileSync(join(ROOT, "src/components/SafetyPage.jsx"), "utf8");
  const parents = readFileSync(join(ROOT, "src/components/ParentsPage.jsx"), "utf8");
  for (const text of [safety, parents]) {
    assert.doesNotMatch(text, /pass to another painter when the (guest )?host leaves/);
    assert.match(text, /goes to the next painter who joins/);
  }
});
