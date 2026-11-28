/* eslint-env node */
// A flood of the gate's slowest lines must not slow chat in another room (chat focus round 7, FV6-1). Room chat has one
// gate worker for every room (server/chatGate.js), so a line that costs the gate a lot is a way to slow chat everywhere:
// round 6 shipped a pattern that took 0.3 s on 300 "|", and four sockets sending it under the flood guard pushed a
// child's wait in another room to about 4.7 s a line. Here 4 and then 8 sockets in other rooms (with a "Sakura" there to
// mention) each send the slowest lines test/chat-gate-perf.test.mjs knows, once every 1.3 s (under the flood guard of 8
// lines in 10 s), while a child in a quiet room chats; the child's median wait from send to chat_settled must stay within
// 50 ms of its median wait with nobody flooding.
//
//   node --test test/chat-gate-flood.integration.mjs
//
// The server listens on a port the OS hands out, keeps its data in a scratch folder, runs without accounts and with every
// paid or outside service off (test/harness/botsServer.mjs); CHAT_GATE_ENABLED=true and no AI-check key, so the strict
// filters run, as in production without a key.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import { freshCode, rename, sleep, startServer } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';

const ALLOWED_EXTRA_MS = 50;
const SAMPLES = 7;
const CHILD_GAP_MS = 1400;
const PIPES = (n) => '|'.repeat(n);
// Lines the gate delivers (so their senders are never paused and keep the gate busy): mostly the lines that cost round 6's
// gate the most (300 "|", alone or after a mention, and the dot and hyphen chains after "at" or "@", which one pattern read
// in exponential time), and the slowest of the other families in test/chat-gate-perf.test.mjs.
const FLOOD_LINES = [
  `@Sakura ${PIPES(292)}`,
  `sam at a${'.-'.repeat(40)}!`,
  PIPES(300),
  `@Sakura ${PIPES(292)}`,
  `sam @ a${'-.'.repeat(40)}!`,
  `@Sakura ${'\u043e'.repeat(292)}`,
  `@Sakura ${PIPES(292)}`,
  `@Sakura ${'a.-'.repeat(97)}`,
];

const servers = [];
const clients = [];
after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
});
let keys = 0;
async function join(server, room) {
  const client = new SimClient(server.wsBase, { room, caps: ['chat2'], userKey: `flood${(keys += 1)}x${Date.now().toString(36)}` });
  clients.push(client);
  await client.connect();
  await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}
let seq = 0;
const cid = () => (seq += 1).toString(16).padStart(16, '0');
async function timedSend(client, message) {
  const clientId = cid();
  const started = Date.now();
  client.send({ type: 'chat', message, clientId });
  const settled = await client.waitFor((m) => m.type === 'chat_settled' && m.clientId === clientId, { timeoutMs: 30_000, label: `chat_settled ${clientId}` });
  return { ms: Date.now() - started, outcome: settled.outcome };
}
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

test('4 and 8 sockets flooding other rooms with the gate\'s slowest lines leave a child\'s wait in a quiet room within 50 ms of unloaded', { timeout: 240_000 }, async () => {
  const server = await startServer({ CHAT_GATE_ENABLED: 'true', CHAT_CHECK_OPENROUTER_API_KEY: '' });
  servers.push(server);
  const floodRooms = [freshCode('FA'), freshCode('FB')];
  for (const room of floodRooms) await rename(await join(server, room), 'Sakura');
  const child = await join(server, freshCode('FQ'));
  // The child keeps to the flood guard too (8 lines in 10 s): one line every 1.4 s. A line that is not delivered (the gate
  // gave it back as busy, or it timed out) is a failure of its own, with its wait recorded as it is.
  const childLine = async (message) => {
    try { return await timedSend(child, message); } catch (err) { return { ms: 30_000, outcome: `no answer (${err.message})` }; }
  };
  await childLine('warm up');
  await sleep(CHILD_GAP_MS);
  const unloaded = [];
  for (let i = 0; i < SAMPLES; i += 1) {
    unloaded.push(await childLine(`hello everyone ${i}`));
    await sleep(CHILD_GAP_MS);
  }
  const base = median(unloaded.map(({ ms }) => ms));
  const report = [`unloaded: median ${base} ms (${unloaded.map(({ ms }) => ms).join(' ')})`];
  const failures = unloaded.filter(({ outcome }) => outcome !== 'sent').map(({ outcome }) => `unloaded line: ${outcome}`);

  for (const sockets of [4, 8]) {
    const attackers = [];
    for (let k = 0; k < sockets; k += 1) attackers.push(await join(server, floodRooms[k % floodRooms.length]));
    const outcomes = {};
    let running = true;
    const loops = attackers.map(async (attacker, k) => {
      for (let i = k; running; i += 1) {
        const clientId = cid();
        try { attacker.send({ type: 'chat', message: FLOOD_LINES[i % FLOOD_LINES.length], clientId }); } catch { return; }
        attacker.waitFor((m) => m.type === 'chat_settled' && m.clientId === clientId, { timeoutMs: 30_000 })
          .then((m) => { outcomes[m.outcome] = (outcomes[m.outcome] || 0) + 1; }, () => { outcomes.none = (outcomes.none || 0) + 1; });
        await sleep(1300);
      }
    });
    const loaded = [];
    try {
      await sleep(1500);
      for (let i = 0; i < SAMPLES; i += 1) {
        loaded.push(await childLine(`still here ${sockets} ${i}`));
        await sleep(CHILD_GAP_MS);
      }
    } finally {
      running = false;
      await Promise.all(loops);
      await sleep(1500);
      for (const attacker of attackers) await attacker.close().catch(() => {});
    }
    const during = median(loaded.map(({ ms }) => ms));
    report.push(`${sockets} sockets: median ${during} ms (${loaded.map(({ ms }) => ms).join(' ')}); child outcomes ${loaded.map(({ outcome }) => outcome).join(' ')}; flood lines settled ${JSON.stringify(outcomes)}`);
    console.log(`# ${report.at(-1)}`);
    failures.push(...loaded.filter(({ outcome }) => outcome !== 'sent').map(({ outcome }) => `${sockets} sockets, child line: ${outcome}`));
    if ((outcomes.sent || 0) < sockets * 4) failures.push(`${sockets} sockets: the flood lines were not all read and sent (${JSON.stringify(outcomes)})`);
    if (during > base + ALLOWED_EXTRA_MS) failures.push(`${sockets} sockets: the child's median wait grew from ${base} ms to ${during} ms`);
  }
  console.log(`# ${report[0]}`);
  assert.deepEqual(failures, [], report.join('\n'));
});
