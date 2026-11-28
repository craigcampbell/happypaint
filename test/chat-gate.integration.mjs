/* eslint-env node */
// The chat gate in every room against a real server.js (chat spec 10.2, test/chat-gate.integration.mjs items 1 to
// 9). No AI-check key is set anywhere here, so with CHAT_GATE_ENABLED=true the strict filters are what runs.
//
//   node --test test/chat-gate.integration.mjs
//
// Every server listens on a port the OS hands out, keeps its data in a scratch folder under the OS temp folder, runs
// without accounts (PB_URL='') and with every paid or outside service switched off (test/harness/botsServer.mjs).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import test, { after } from 'node:test';
import { WebSocket } from 'ws';

import { CHAT_NOTICE, CHAT_OLD_BUNDLE_JOIN_LINE, CHAT_SUPPORT_NOTE } from '../src/data/chatCheck.js';
import { adminFetch, freshCode, rename, scratchDataDir, sleep, startServer, writeRoomFiles } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';

const GATE_ON = { CHAT_GATE_ENABLED: 'true', CHAT_CHECK_OPENROUTER_API_KEY: '' };
const GATE_OFF = { CHAT_GATE_ENABLED: '', CHAT_CHECK_OPENROUTER_API_KEY: '' };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const NEW = ['chat2'];

const servers = [];
const clients = [];
after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
});
async function boot(env, options) {
  const server = await startServer(env, options);
  servers.push(server);
  return server;
}
async function join(server, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, ...opts });
  clients.push(client);
  await client.connect();
  await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}
let seq = 0;
const cid = () => (seq += 1).toString(16).padStart(16, '0');
const chats = (client, text) => client.all('chat').filter((m) => !m.system && (text === undefined || m.message === text));
const settledFor = (client, clientId) => client.waitFor((m) => m.type === 'chat_settled' && m.clientId === clientId, { timeoutMs: 5000, label: `chat_settled ${clientId}` });
function auditLines(server, code) {
  const file = joinPath(server.dataDir, '.chatlog', `${code}.jsonl`);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}
async function reportsOf(server) {
  return (await (await adminFetch(server, '/api/admin/reports')).json()).reports;
}
async function gateServed(server) {
  return (await (await adminFetch(server, '/api/admin/metrics')).json()).chatGate?.served ?? null;
}

test('1. all flags off: chat behaves as today, and nothing new is sent', async () => {
  const server = await boot(GATE_OFF);
  const room = freshCode('CV');
  const a = await join(server, room);
  const b = await join(server, room);
  assert.equal(a.connected.chatNotice, null);
  assert.equal(a.connected.chatSettles, false);
  assert.equal(a.all('chat').length, 0, 'no notice line');
  // Server-minted ids, server-derived reply quotes, unknown reply ids dropped.
  a.send({ type: 'chat', message: 'hello world' });
  const m1 = await b.waitFor((m) => m.type === 'chat' && m.message === 'hello world');
  assert.ok(Number.isFinite(m1.msgId));
  b.send({ type: 'chat', message: 'nice drawing!', replyToId: m1.msgId });
  const m2 = await a.waitFor((m) => m.type === 'chat' && m.message === 'nice drawing!');
  assert.deepEqual(m2.replyTo, { id: m1.msgId, name: m1.user.name, snippet: 'hello world' });
  b.send({ type: 'chat', message: 'orphan reply', replyToId: 999999 });
  const m3 = await a.waitFor((m) => m.type === 'chat' && m.message === 'orphan reply');
  assert.equal(m3.replyTo, undefined);
  // Tapbacks: counts only, a private ack.
  a.send({ type: 'chat_react', msgId: m1.msgId, emoji: '🔥' });
  const r1 = await b.waitFor((m) => m.type === 'chat_react' && m.msgId === m1.msgId);
  assert.equal(r1.count, 1);
  assert.equal(r1.userId, undefined);
  await a.waitFor((m) => m.type === 'chat_react_self' && m.msgId === m1.msgId && m.on === true);
  // The severe block: refused with today's frame, never relayed.
  a.send({ type: 'chat', message: 'porn' });
  await a.waitFor((m) => m.type === 'chat_blocked' && m.reason === undefined);
  await sleep(100);
  assert.equal(chats(b, 'porn').length, 0);
  // Mild words masked in a public room (MAIN), not in a private one.
  const p1 = await join(server, 'MAIN');
  const p2 = await join(server, 'MAIN');
  p1.send({ type: 'chat', message: 'this is crap' });
  const masked = await p2.waitFor((m) => m.type === 'chat' && /^this is/.test(m.message));
  assert.equal(masked.message, 'this is ****');
  a.send({ type: 'chat', message: 'that is crap lol' });
  await b.waitFor((m) => m.type === 'chat' && m.message === 'that is crap lol');
  // Flood guard: at most 8 in 10 s.
  const c = await join(server, room);
  for (let i = 0; i < 12; i += 1) c.send({ type: 'chat', message: `flood ${i}` });
  await c.waitFor((m) => m.type === 'chat_blocked' && m.reason === 'slow_down');
  await sleep(300);
  assert.ok(chats(b).filter((m) => /^flood /.test(m.message)).length <= 8);
  // A doodle reply relays as a cd_ id.
  const d = await join(server, room);
  d.send({ type: 'chat', message: 'look at this', doodle: PNG });
  const dm = await b.waitFor((m) => m.type === 'chat' && m.message === 'look at this');
  assert.match(dm.doodle, /^cd_/);
  // Today's audit line, with no new fields.
  const line = auditLines(server, room).find((l) => l.message === 'hello world');
  assert.deepEqual(Object.keys(line).sort(), ['message', 'name', 'profileId', 'room', 'ts', 'userId']);
  // A stale client's clientId changes nothing: no chat_settled in the legacy state.
  a.send({ type: 'chat', message: 'with an id', clientId: cid() });
  await b.waitFor((m) => m.type === 'chat' && m.message === 'with an id');
  await sleep(100);
  assert.equal(a.all('chat_settled').length, 0);
  // The gate worker never started.
  assert.equal(await gateServed(server), null);
});

test('1b. all flags off: the Draw & Guess intercept and the finger-paint room, as today', async () => {
  const server = await boot(GATE_OFF);
  await gameRound(server);
  const f1 = await join(server, 'FINGERS');
  const f2 = await join(server, 'FINGERS');
  f1.send({ type: 'chat', message: 'hi' });
  await sleep(300);
  assert.equal(chats(f2).length, 0);
});

// A live round in GUESS: the word is intercepted (never echoed) even after machine-gun guessing, and the drawer cannot
// doodle it. Works in the legacy and the gated state.
async function gameRound(server, { clientIds = false } = {}) {
  const g1 = await join(server, 'GUESS', clientIds ? { caps: NEW } : {});
  const g2 = await join(server, 'GUESS', clientIds ? { caps: NEW } : {});
  const role = await Promise.race([
    g1.waitFor((m) => m.type === 'game_role' && m.role === 'drawer', { timeoutMs: 8000 }).then((m) => ({ m, drawer: g1, guesser: g2 })),
    g2.waitFor((m) => m.type === 'game_role' && m.role === 'drawer', { timeoutMs: 8000 }).then((m) => ({ m, drawer: g2, guesser: g1 })),
  ]);
  const { drawer, guesser } = role;
  const word = role.m.word;
  assert.ok(word, 'the drawer got a word');
  const extra = () => (clientIds ? { clientId: cid() } : {});
  drawer.send({ type: 'chat', message: '', doodle: PNG, ...extra() });
  await drawer.waitFor((m) => m.type === 'game_spoiler', { timeoutMs: 3000 });
  for (let i = 0; i < 6; i += 1) guesser.send({ type: 'chat', message: `zzguess${i}`, ...extra() });
  await sleep(400);
  guesser.send({ type: 'chat', message: word, ...extra() });
  await guesser.waitFor((m) => m.type === 'game_correct', { timeoutMs: 4000 });
  await sleep(200);
  assert.equal(guesser.all('chat').some((m) => m.message === word), false, 'the word is never echoed');
  assert.equal(drawer.all('chat').some((m) => m.doodle && !m.system), false, 'the spoiler doodle never reached the room');
  return { drawer, guesser, word };
}

test('2. the gate on, no accounts: anonymous chat, contact details refused, masks, and the audit', async () => {
  const dataDir = scratchDataDir();
  // A private room saved by an earlier run: the boot scan must find its code.
  writeRoomFiles(dataDir, 'HJKM23', { meta: { audience: 'friends' } });
  // A room file the scan cannot read (focus round 2, N7): its letters-only code is masked all the same (fail closed).
  writeFileSync(joinPath(dataDir, '.rooms', 'QWZXPT.json'), '{ not json');
  const server = await boot(GATE_ON, { dataDir });
  const room = freshCode('GT');
  const a = await join(server, room, { caps: NEW });
  const b = await join(server, room, { caps: NEW });
  assert.equal(a.connected.chatNotice, 'checked');
  assert.equal(a.connected.chatSettles, true);
  assert.equal(a.all('chat').length, 0, 'a new bundle gets no notice line (it shows the strip)');
  // Ordinary lines are delivered unchanged, and the sender is told.
  const ok = cid();
  a.send({ type: 'chat', message: 'can someone help me color the dragon', clientId: ok });
  const sent = await settledFor(a, ok);
  assert.equal(sent.outcome, 'sent');
  const line = await b.waitFor((m) => m.type === 'chat' && m.msgId === sent.msgId);
  assert.equal(line.message, 'can someone help me color the dragon');
  assert.equal(b.all('chat_settled').length, 0, 'only the sender hears chat_settled');
  // Contact details: refused, never relayed, and not kept in the audit log.
  const snap = cid();
  a.send({ type: 'chat', message: 'add me on snap bob22', clientId: snap });
  assert.deepEqual(await settledFor(a, snap), { type: 'chat_settled', clientId: snap, outcome: 'refused', reason: 'contact_details' });
  await sleep(150);
  assert.equal(chats(b).some((m) => /snap/.test(m.message)), false);
  const audit = auditLines(server, room);
  const refusedLine = audit.find((l) => l.refused);
  assert.equal(refusedLine.message, null);
  assert.equal(refusedLine.blocked, 'gate');
  assert.deepEqual(refusedLine.refused, { by: 'gate', error: 'contact_details', rule: 'swap' });
  const delivered = audit.find((l) => l.message === 'can someone help me color the dragon');
  assert.equal(delivered.unchecked, 'not_configured');
  // A live private room's code, typed into a public room in lower case, is masked; another 6-letter word is not.
  const priv = 'KPZT4R';
  await join(server, priv, { caps: NEW });
  const p1 = await join(server, 'MAIN', { caps: NEW });
  const p2 = await join(server, 'MAIN', { caps: NEW });
  const said = async (text, from = p1, to = p2) => {
    const id = cid();
    from.send({ type: 'chat', message: text, clientId: id });
    const s = await settledFor(from, id);
    assert.equal(s.outcome, 'sent', text);
    return (await to.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message;
  };
  assert.equal(await said('come to kpzt4r'), 'come to ******');
  assert.equal(await said('purple banana garden'), 'purple banana garden');
  assert.equal(await said('or hjkm23 from yesterday'), 'or ****** from yesterday', 'the boot scan found the saved private room');
  assert.equal(await said('or QWZXPT later'), 'or ****** later', 'an unreadable room file counts as a private room');
  assert.equal(await said('meet me in ZXCV7N'), 'meet me in ******', 'ALL CAPS with a digit, as the studio shows codes');
  // Shouting is not a code (focus round 1): letters-only capitals are masked only when a private room has that code.
  // (Sent by the other player: one socket's flood guard allows 8 lines in 10 s.)
  for (const line of ['PLEASE help me', 'THANKS everyone', 'HAHAHA so funny', 'YAYYYY i won', 'PURPLE is best']) {
    assert.equal(await said(line, p2, p1), line);
  }
  await join(server, 'QWERTY', { caps: NEW }); // a letters-only private room code
  assert.equal(await said('meet me in QWERTY', p2, p1), 'meet me in ******', 'an existing letters-only private code');
  assert.equal(await said('meet me in qwerty', p2, p1), 'meet me in ******');
  // The same code is not masked in a private room, and stops being masked once its room is deleted.
  const inPrivate = cid();
  a.send({ type: 'chat', message: 'see kpzt4r', clientId: inPrivate });
  const ps = await settledFor(a, inPrivate);
  assert.equal((await b.waitFor((m) => m.type === 'chat' && m.msgId === ps.msgId)).message, 'see kpzt4r');
  assert.equal((await adminFetch(server, `/api/admin/rooms/${priv}/delete`, { method: 'POST' })).status, 200);
  assert.equal(await said('kpzt4r again'), 'kpzt4r again');
  // A mild word in a public room is masked, as today.
  assert.equal(await said('this is crap'), 'this is ****');
  // The Draw & Guess intercept still works through the pipeline.
  await gameRound(server, { clientIds: true });
});

test('3. a gate alert phrase is delivered with an urgent report; a flood of them files at most the budget', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('AL');
  const a = await join(server, room, { caps: NEW, userKey: 'alertdevice01' });
  const b = await join(server, room, { caps: NEW });
  const id = cid();
  a.send({ type: 'chat', message: 'are you home alone right now', clientId: id });
  const s = await settledFor(a, id);
  assert.equal(s.outcome, 'sent');
  await b.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
  await sleep(150);
  const filed = (await reportsOf(server)).filter((r) => r.kind === 'chat');
  assert.equal(filed.length, 1);
  const report = filed[0];
  assert.equal(report.urgent, true);
  assert.equal(report.source, 'auto');
  assert.equal(report.room, room);
  assert.match(report.reason, /^auto: room chat, safety concern: home alone or unsupervised/);
  assert.deepEqual(report.chat, { mode: 'filters', verdict: 'report', category: 'concern', model: null, sender: { key: 'dev:alertdevice01', name: a.connected.userName } });
  assert.ok(report.chatContext.some((c) => c.message === 'are you home alone right now'));
  assert.ok(report.chatContext.every((c) => c.k === undefined), 'author keys never leave the server');
  // A flood: the same device in twelve rooms. Per sender 4 an hour, then 4 from the strong reserve; the rest wait.
  const flood = [];
  for (let i = 0; i < 12; i += 1) flood.push(await join(server, freshCode('FL'), { caps: NEW, userKey: 'flooddevice01' }));
  for (const client of flood) client.send({ type: 'chat', message: 'are you home alone right now', clientId: cid() });
  await Promise.all(flood.map((client) => client.waitFor((m) => m.type === 'chat_settled')));
  await sleep(300);
  const fromFlood = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.chat?.sender?.key === 'dev:flooddevice01');
  assert.equal(fromFlood.length, 8);
  assert.ok(fromFlood.every((r) => r.urgent));
});

test('4. an old cached bundle: the notice line on joining, and refusals as chat_blocked', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('OB');
  const old = await join(server, room); // no caps, and no clientId on its messages
  const other = await join(server, room, { caps: NEW });
  const notice = old.all('chat').find((m) => m.system);
  assert.equal(notice.message, CHAT_OLD_BUNDLE_JOIN_LINE);
  assert.equal(notice.message, CHAT_NOTICE);
  assert.equal(notice.personal, true);
  assert.equal(notice.msgId, undefined, 'never buffered');
  old.send({ type: 'chat', message: 'add me on snap bob22' });
  await old.waitFor((m) => m.type === 'chat_blocked' && m.reason === 'contact_details');
  old.send({ type: 'chat', message: 'send nudes' });
  await old.waitFor((m) => m.type === 'chat_blocked' && m.reason === undefined);
  old.send({ type: 'chat', message: 'hi from an old tab' });
  await other.waitFor((m) => m.type === 'chat' && m.message === 'hi from an old tab');
  assert.equal(old.all('chat_settled').length, 0);
  // The notice never entered the room's chat: a late joiner's history has no such line.
  const late = await join(server, room, { caps: NEW });
  const history = await late.waitFor((m) => m.type === 'chat_history');
  assert.equal(history.messages.some((m) => m.message === CHAT_NOTICE), false);
  // Sketchbook-free rooms only: the finger-paint room has no chat, so no notice either.
  const fingers = await join(server, 'FINGERS');
  assert.equal(fingers.all('chat').length, 0);
});

test('5. @Name of another member is delivered in a public and a private room, and the cross-room ping still fires', async () => {
  const server = await boot(GATE_ON);
  for (const room of ['MAIN', freshCode('MN')]) {
    const sam = await join(server, room, { caps: NEW });
    const ann = await join(server, room, { caps: NEW });
    const samName = sam.connected.userName;
    // A watcher for Sam's name in this room, as the studio's other tabs keep one.
    const notify = new WebSocket(`${server.wsBase}/ws?notify=1`);
    const pings = [];
    notify.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.type === 'mention') pings.push(m); });
    await new Promise((resolve) => notify.once('open', resolve));
    notify.send(JSON.stringify({ type: 'watch', rooms: [{ code: room, name: samName, key: sam.connected.mentionKey }] }));
    await sleep(150);
    const id = cid();
    const text = `@${samName} come look at my dragon`;
    ann.send({ type: 'chat', message: text, clientId: id });
    const s = await settledFor(ann, id);
    assert.equal(s.outcome, 'sent', text);
    assert.equal((await sam.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, text);
    for (let i = 0; i < 40 && !pings.length; i += 1) await sleep(25);
    assert.equal(pings.length, 1, `the mention ping in ${room}`);
    assert.equal(pings[0].room, room);
    assert.equal(pings[0].message, undefined, 'never the text');
    // Someone the room has never seen is an @handle: refused.
    const handle = cid();
    ann.send({ type: 'chat', message: '@lilyxdraws add me', clientId: handle });
    assert.equal((await settledFor(ann, handle)).reason, 'contact_details');
    notify.close();
  }
});

test('6. a mild word in a private room arrives masked (no AI check runs)', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('MW');
  const a = await join(server, room, { caps: NEW });
  const b = await join(server, room, { caps: NEW });
  const id = cid();
  a.send({ type: 'chat', message: 'that is crap lol', clientId: id });
  const s = await settledFor(a, id);
  assert.equal((await b.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, 'that is **** lol');
  const spaced = cid();
  a.send({ type: 'chat', message: 'd a m n', clientId: spaced });
  assert.equal((await settledFor(a, spaced)).reason, 'language');
});

test('7. one address, 30 sockets, 4 lines each in 10 s: every line is delivered (the per-address pre-gate limit)', async () => {
  const server = await boot(GATE_ON);
  const rooms = [freshCode('IP'), freshCode('IP'), freshCode('IP')];
  const sockets = [];
  for (const room of rooms) for (let i = 0; i < 10; i += 1) sockets.push(await join(server, room, { caps: NEW }));
  const listeners = rooms.map((room) => sockets.find((s) => s.room === room));
  for (let round = 0; round < 4; round += 1) {
    sockets.forEach((s, i) => s.send({ type: 'chat', message: `line ${round} from ${i}`, clientId: cid() }));
    await sleep(600);
  }
  await sleep(500);
  const got = listeners.reduce((n, l) => n + chats(l).filter((m) => /^line \d from \d+$/.test(m.message)).length, 0);
  assert.equal(got, 120);
  const refused = sockets.flatMap((s) => s.all('chat_settled').filter((m) => m.outcome !== 'sent'));
  assert.deepEqual(refused, []);
});

test('8. three gate refusals within 10 minutes cool a guest off, and the next message never reaches the gate', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('CO');
  const kid = await join(server, room, { caps: NEW, userKey: 'cooldevice01' });
  for (const text of ['add me on snap bob22', 'text me 555 123 4567', 'my insta is lily_draws22']) {
    const id = cid();
    kid.send({ type: 'chat', message: text, clientId: id });
    assert.equal((await settledFor(kid, id)).reason, 'contact_details');
  }
  const served = await gateServed(server);
  assert.equal(served >= 3, true);
  const id = cid();
  kid.send({ type: 'chat', message: 'sorry, can we draw a dragon', clientId: id });
  assert.equal((await settledFor(kid, id)).reason, 'cooling_off');
  assert.equal(await gateServed(server), served, 'the gate never saw it');
  // Site-wide, and keyed by the device: the same guest in another room, on a new socket, is paused too.
  const again = await join(server, freshCode('CO'), { caps: NEW, userKey: 'cooldevice01' });
  const id2 = cid();
  again.send({ type: 'chat', message: 'hello', clientId: id2 });
  assert.equal((await settledFor(again, id2)).reason, 'cooling_off');
  // An old bundle hears the pause as a personal line.
  const oldTab = await join(server, freshCode('CO'), { userKey: 'cooldevice01' });
  oldTab.send({ type: 'chat', message: 'hello' });
  await oldTab.waitFor((m) => m.type === 'chat' && m.personal && m.message === 'Chat is paused for you for a few minutes.');
  // Someone else on the same address chats on.
  const friend = await join(server, room, { caps: NEW, userKey: 'otherdevice01' });
  const id3 = cid();
  friend.send({ type: 'chat', message: 'hi there', clientId: id3 });
  assert.equal((await settledFor(friend, id3)).outcome, 'sent');
});

test('9. a gate self-harm phrase is delivered, files the urgent report, and the sender alone gets the support note', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('SH');
  const kid = await join(server, room, { caps: NEW });
  const other = await join(server, room, { caps: NEW });
  const id = cid();
  kid.send({ type: 'chat', message: 'i want to kill myself', clientId: id });
  const s = await settledFor(kid, id);
  assert.equal(s.outcome, 'sent');
  await other.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
  const note = await kid.waitFor((m) => m.type === 'chat' && m.personal && m.message === CHAT_SUPPORT_NOTE);
  assert.deepEqual(note.link, { label: 'Get help', href: '/safety#help' });
  await sleep(200);
  assert.equal(other.all('chat').some((m) => m.message === CHAT_SUPPORT_NOTE), false, 'the sender alone');
  const report = (await reportsOf(server)).find((r) => r.kind === 'chat' && r.room === room);
  assert.ok(report);
  assert.equal(report.urgent, true);
  assert.match(report.reason, /self-harm/);
});

test('2b. renamed to a name the room uses, a member is still mentionable after leaving (the chat buffer counts)', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('RN');
  const a = await join(server, room, { caps: NEW });
  const b = await join(server, room, { caps: NEW });
  const renamed = await rename(a, 'Poppy');
  assert.equal(renamed.name, 'Poppy');
  const hello = cid();
  a.send({ type: 'chat', message: 'hi all', clientId: hello });
  await settledFor(a, hello);
  await a.close();
  await sleep(200);
  const id = cid();
  b.send({ type: 'chat', message: '@Poppy where did you go', clientId: id });
  const s = await settledFor(b, id);
  assert.equal(s.outcome, 'sent');
});

test('11. paint bots and first names are mentionable; a bare @word is refused but never pauses or reports, unlike contact details', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('BM');
  const host = await join(server, room, { caps: NEW, userKey: 'botmentionhost1' });
  const kid = await join(server, room, { caps: NEW, userKey: 'botmentionkid1' });
  host.sendBots('doodle_on');
  const state = await host.waitFor((m) => m.type === 'bots_state' && m.doodle === true && m.bots?.length >= 1, { timeoutMs: 8000, label: 'doodle bots' });
  const botName = state.bots[0].name; // "Pip the bot"
  const first = botName.split(' ')[0];
  assert.match(botName, / the bot$/);
  const hostFirst = host.connected.userName.split(' ')[0];
  assert.notEqual(hostFirst, host.connected.userName, 'guest names have two words');
  const say = async (client, text) => {
    const id = cid();
    client.send({ type: 'chat', message: text, clientId: id });
    return settledFor(client, id);
  };
  // The bots by their full and bare names (doodle bots here; Messy Bots players live in the same roster), and a
  // person by the first word of their name: delivered with the @.
  for (const text of [`@${first} draw a cat`, `@${botName} hi`, `@${first} can you draw a dog`, `@${hostFirst} come look`]) {
    const s = await say(kid, text);
    assert.equal(s.outcome, 'sent', text);
    assert.equal((await host.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, text);
  }
  // Three bare @words nobody here is called: refused with the contact copy, but no pause, no host alert, no report.
  for (const text of ['@zorblax look at this', '@kittyqueen draw with me', '@Fernando hi']) {
    assert.equal((await say(kid, text)).reason, 'contact_details', text);
  }
  assert.equal((await say(kid, 'ok i will draw the sky')).outcome, 'sent', 'not paused');
  await sleep(300);
  assert.deepEqual((await reportsOf(server)).filter((r) => r.room === room).map((r) => r.reason), []);
  assert.equal(host.all('mod_alert').length, 0, 'the host is not told about a pause');
  // Three real contact details (one of them after an @word) still pause the sender, file the signals report, and
  // tell the host.
  for (const text of ['add me on snap bob22', '@lilyxdraws add me', 'text me 555 123 4567']) {
    assert.equal((await say(kid, text)).reason, 'contact_details', text);
  }
  assert.equal((await say(kid, 'sorry')).reason, 'cooling_off');
  await host.waitFor((m) => m.type === 'mod_alert' && /paused/i.test(m.reason || m.message || ''), { timeoutMs: 3000, label: 'host alert' });
  for (let i = 0; i < 40 && !(await reportsOf(server)).some((r) => r.room === room); i += 1) await sleep(50);
  const reports = (await reportsOf(server)).filter((r) => r.room === room);
  assert.equal(reports.length, 1, JSON.stringify(reports.map((r) => r.reason)));
  assert.match(reports[0].reason, /repeated contact or concern signals/);
  assert.equal(JSON.stringify(reports).includes('bob22') || JSON.stringify(reports).includes('zorblax'), false, 'contact details and bare @words are not kept');
});

test('11b. paint bots that just left stay mentionable: "@Pip that was fun" after doodle bots go home (focus round 2, N3)', async () => {
  const server = await boot(GATE_ON);
  const room = freshCode('BL');
  const host = await join(server, room, { caps: NEW, userKey: 'botlefthost1' });
  const kid = await join(server, room, { caps: NEW, userKey: 'botleftkid1' });
  host.sendBots('doodle_on');
  const state = await host.waitFor((m) => m.type === 'bots_state' && m.doodle === true && m.bots?.length >= 1, { timeoutMs: 8000, label: 'doodle bots' });
  const names = state.bots.map((bot) => bot.name);
  host.sendBots('doodle_off');
  await host.waitFor((m) => m.type === 'bots_state' && m.doodle === false && m.bots.length === 0, { timeoutMs: 8000, label: 'bots gone' });
  const say = async (client, text) => {
    const id = cid();
    client.send({ type: 'chat', message: text, clientId: id });
    return settledFor(client, id);
  };
  for (const text of [`@${names[0].split(' ')[0]} that was fun`, `@${names[0]} bye`, `thanks @${names[names.length - 1].split(' ')[0]}!`]) {
    const s = await say(kid, text);
    assert.equal(s.outcome, 'sent', text);
    assert.equal((await host.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, text);
  }
  // A name no bot here had is still refused.
  assert.equal((await say(kid, '@zorblax that was fun')).reason, 'contact_details');
});

test('12. an email address is refused even when someone here is named after its provider (focus rounds 2 and 3, N1 and F2-1)', async () => {
  const server = await boot(GATE_ON);
  for (const room of ['MAIN', freshCode('EM')]) {
    const people = [];
    for (const who of ['a', 'b', 'c', 'd', 'e']) people.push(await join(server, room, { caps: NEW, userKey: `email${who}${room}` }));
    const say = async (client, text) => {
      const id = cid();
      client.send({ type: 'chat', message: text, clientId: id });
      return settledFor(client, id);
    };
    const named = ['Hotmail Kid', 'Velvet Lynx', 'proton', 'Gmail Pal', 'hotmail.co.uk'];
    for (let i = 0; i < people.length; i += 1) {
      people[i].send({ type: 'rename', name: named[i] });
      // Wait for the roster that shows this name (another rename's roster can arrive first).
      await people[i].waitFor((m) => m.type === 'userList' && m.users?.some((u) => u.id === people[i].connected.userId && u.name === named[i]), { label: `renamed ${named[i]}` });
    }
    const [hotmail, velvet, proton, gmail, domain] = people;
    // At most two counted refusals per sender, so none is paused (three in ten minutes would be).
    const lines = [
      [hotmail, 'write to sam@hotmail.co.uk'], [proton, 'my mail is lily.parker@hotmail.co.uk'], [proton, 'write to me at kid@proton.me'],
      [velvet, 'sam @hotmail.co.uk'],
      // F2-1: one invisible character or one circled letter by the @ (the room receives the cleaned line).
      [gmail, 'write to sam\u2060@hotmail\u2060.co.uk'], [gmail, 'my mail is lily.parker\u200B@hotmail'], [domain, 'write to bo\u24D1@gmail'],
      [domain, 'write to me at kid\u00AD@proton\u00AD.me'], [hotmail, 'bob99\u200B@hotmail.co.uk'], [velvet, 'kid\u2060@proton.me'],
    ];
    for (const [client, text] of lines) assert.equal((await say(client, text)).reason, 'contact_details', `${JSON.stringify(text)} (${room})`);
    await sleep(200);
    assert.equal(chats(velvet).some((m) => /hotmail|proton|gmail/i.test(m.message)), false, `nothing reached the room (${room})`);
    // A provider's name after an @ is refused like "sam @hotmail" (the gate reads the delivered text too); other names
    // are still mentionable, with their @.
    assert.equal((await say(velvet, '@Hotmail come look')).reason, 'contact_details', room);
    const s = await say(proton, '@Velvet come look');
    assert.equal(s.outcome, 'sent', room);
    assert.equal((await velvet.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, '@Velvet come look', room);
    for (const client of people) await client.close();
  }
});

test('12b. friends named "A.J", "Mr.Bean" or "Gmail Pal" never pause the sender; plain addresses are refused (focus round 4, R3-1, R3-2)', async () => {
  const server = await boot(GATE_ON);
  const say = async (client, text) => {
    const id = cid();
    client.send({ type: 'chat', message: text, clientId: id });
    return settledFor(client, id);
  };
  for (const room of ['MAIN', freshCode('DN')]) {
    const host = await join(server, room, { caps: NEW, userKey: `dothost${room}` });
    const friends = [];
    for (const name of ['A.J', 'Mr.Bean', 'Gmail Pal']) {
      const friend = await join(server, room, { caps: NEW, userKey: `dotfriend${name.length}${room}` });
      friend.send({ type: 'rename', name });
      await friend.waitFor((m) => m.type === 'userList' && m.users?.some((u) => u.id === friend.connected.userId && u.name === name), { label: `renamed ${name}` });
      friends.push(friend);
    }
    const sender = await join(server, room, { caps: NEW, userKey: `dotsender${room}` });
    await sleep(200);
    // A dotted name is mentioned like any other: delivered with its @.
    for (const text of ['@A.J look at this', 'hi @A.J', '@Mr.Bean come here', '(@Mr.Bean) draw with me']) {
      const s = await say(sender, text);
      assert.equal(s.outcome, 'sent', `${text} (${room})`);
      assert.equal((await friends[0].waitFor((m) => m.type === 'chat' && m.msgId === s.msgId)).message, text, room);
    }
    // A provider's name after an @ is refused, but three of them pause nobody, file no report and alert no host.
    for (const text of ['@Gmail Pal look at this', 'hi @Gmail Pal', '@Gmail come here']) {
      assert.equal((await say(sender, text)).reason, 'contact_details', `${text} (${room})`);
    }
    assert.equal((await say(sender, 'nice drawing everyone')).outcome, 'sent', `not paused (${room})`);
    await sleep(300);
    assert.deepEqual((await reportsOf(server)).filter((r) => r.room === room).map((r) => r.reason), [], room);
    assert.equal(host.all('mod_alert').length, 0, `no host alert (${room})`);
    // R3-2: plain addresses with no Unicode trick, each from a fresh guest so no pause hides the gate's verdict.
    for (const text of ['write to sam@^yahoo.fr', 'sam+ @ proton.me', 'write to sam at proton.me', 'kid at pm.me', 'my site is lilyart.co.uk', 'sam%@ live.co.uk']) {
      const guest = await join(server, room, { caps: NEW, userKey: `plain${cid()}` });
      assert.equal((await say(guest, text)).reason, 'contact_details', `${text} (${room})`);
      await guest.close();
    }
    await sleep(200);
    assert.equal(chats(host).some((m) => /yahoo|proton|pm\.me|lilyart|live\.co/.test(m.message)), false, `no address reached the room (${room})`);
    for (const client of [host, sender, ...friends]) await client.close();
  }
});

test('12c. look-alike letters, full-stop look-alikes and any real ending: no address reaches the room, and a friend\'s odd name never pauses (focus round 5, FV4-1 to FV4-3)', async () => {
  const server = await boot(GATE_ON);
  const say = async (client, text) => {
    const id = cid();
    client.send({ type: 'chat', message: text, clientId: id });
    return settledFor(client, id);
  };
  // Look-alike characters are built from code points, so no tool on the way decodes them.
  const cyrA = String.fromCodePoint(0x430);
  const runicDot = String.fromCodePoint(0x16EB);
  const arabicZero = String.fromCodePoint(0x660);
  const gmailName = `Gm${cyrA}il Pal`;
  for (const room of ['MAIN', freshCode('LK')]) {
    const host = await join(server, room, { caps: NEW, userKey: `lookhost${room}` });
    const friends = [];
    for (const name of [gmailName, 'lily.art', 'Lilyart Kid', `lilyart${arabicZero}com`]) {
      const friend = await join(server, room, { caps: NEW, userKey: `lookfriend${friends.length}${room}` });
      friend.send({ type: 'rename', name });
      await friend.waitFor((m) => m.type === 'userList' && m.users?.some((u) => u.id === friend.connected.userId && u.name === name), { label: `renamed ${name}` });
      friends.push(friend);
    }
    const sender = await join(server, room, { caps: NEW, userKey: `looksender${room}` });
    await sleep(200);
    // An address that only a friend's look-alike or dotted name could have excused: refused, each from a fresh guest so a
    // pause never hides the verdict (they count: the rest of the line is an address too).
    const addresses = [`write to sam @gm${cyrA}il dot com`, `write to sam @lilyart${runicDot}com`, `visit lilyart${runicDot}com`,
      `write to sam @lilyart${arabicZero}com`, 'write to sam @ lilyart.art', 'my site is lilyart.art', 'write to sam at lilyart.club',
      'go to lilyart.live', 'my art is on lilyart.carrd.co', 'write to sam a t lilyart d o t com', 'sam (a) gmail', 'call me 555 l23 4567'];
    for (const text of addresses) {
      const guest = await join(server, room, { caps: NEW, userKey: `look${cid()}` });
      assert.equal((await say(guest, text)).reason, 'contact_details', `${JSON.stringify(text)} (${room})`);
      await guest.close();
    }
    // Refused only because a friend's name is provider- or domain-shaped: refused, but four of them pause nobody, file no
    // report and alert no host (the orchestrator's decision).
    await sleep(300);
    const reportsBefore = (await reportsOf(server)).filter((r) => r.room === room).length;
    const alertsBefore = host.all('mod_alert').length;
    for (const text of [`lily.parker!@gm${cyrA}il`, `@Gm${cyrA}il Pal look at this`, 'write to sam @lily.art', 'hi @lily.art']) {
      assert.equal((await say(sender, text)).reason, 'contact_details', `${JSON.stringify(text)} (${room})`);
    }
    const ok = await say(sender, '@Lilyart come look');
    assert.equal(ok.outcome, 'sent', `not paused, and an ordinary first name is still a mention (${room})`);
    assert.equal((await host.waitFor((m) => m.type === 'chat' && m.msgId === ok.msgId)).message, '@Lilyart come look', room);
    await sleep(300);
    assert.equal((await reportsOf(server)).filter((r) => r.room === room).length, reportsBefore, `no report (${room})`);
    assert.equal(host.all('mod_alert').length, alertsBefore, `no host alert (${room})`);
    // Nothing the observer reads carries an address: no provider, no "lilyart" with an ending, no phone number.
    const seen = chats(host).map((m) => m.message).join('\n');
    assert.equal(/gm.il|lilyart(?!\s+come)|555|carrd/i.test(seen), false, `${JSON.stringify(seen)} (${room})`);
    for (const client of [host, sender, ...friends]) await client.close();
  }
});

test('10. Draw Phone guesses: as today with every flag off; with the gate on, contact details are refused and codes masked', async () => {
  const page = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XnR+AAAAAElFTkSuQmCC';
  // Three players draw round 0, send the round-1 guesses (the first player's two in turn), and read the round-2 prompts.
  async function play(server, guesses) {
    const players = [];
    for (let i = 0; i < 3; i += 1) players.push(await join(server, 'PHONE', { userKey: `phonegate${i}${seq}` }));
    const taskOf = (c, phase, round) => c.waitFor((m) => m.type === 'phone_task' && m.phase === phase && m.round === round, { timeoutMs: 30_000, label: `phone ${phase} ${round}` });
    await Promise.all(players.map((c) => taskOf(c, 'drawing', 0)));
    for (const c of players) c.send({ type: 'phone_submit', round: 0, image: page });
    await Promise.all(players.map((c) => taskOf(c, 'guessing', 1)));
    const rejections = [];
    for (let i = 0; i < 3; i += 1) {
      const list = [].concat(guesses[i]);
      for (const [k, text] of list.entries()) {
        const before = players[i].all('phone_rejected').length;
        players[i].send({ type: 'phone_submit', round: 1, text });
        // A player sends a next guess only after this one is answered (refused), as the studio does (a guess stays
        // "submitted" until phone_rejected): on a fresh server the first guess may wait for the gate worker to start,
        // and a guess sent while the player's last one is still being checked is not taken (focus round 7).
        for (let t = 0; k < list.length - 1 && t < 150 && players[i].all('phone_rejected').length === before; t += 1) await sleep(100);
        await sleep(800);
        const got = players[i].all('phone_rejected').slice(before);
        for (const m of got) rejections.push([text, m.reason]);
      }
    }
    const next = await Promise.all(players.map((c) => taskOf(c, 'drawing', 2)));
    for (const c of players) await c.close();
    return { prompts: next.map((t) => t.prompt).sort(), rejections, players };
  }
  const legacy = await play(await boot(GATE_OFF), ['add me on snap bob22', 'a red kite', 'a cat on a hat']);
  assert.deepEqual(legacy.rejections, []);
  assert.deepEqual(legacy.prompts, ['a cat on a hat', 'a red kite', 'add me on snap bob22'], 'the old word scan only, as today');
  const gated = await play(await boot(GATE_ON), [['add me on snap bob22', 'a sleepy dog'], 'come to KTZ7QP', 'a cat on a hat']);
  assert.deepEqual(gated.rejections, [['add me on snap bob22', 'text']]);
  assert.deepEqual(gated.prompts, ['a cat on a hat', 'a sleepy dog', 'come to ******']);
  // What chat delivers with a report, a guess does too: a gate alert phrase and a self-harm phrase reach the next
  // player, each files its urgent report, and the self-harm sender alone gets the support note.
  const server = await boot(GATE_ON);
  const concern = await play(server, ['where are your parents', 'i want to kill myself', 'a cat on a hat']);
  assert.deepEqual(concern.rejections, []);
  assert.deepEqual(concern.prompts, ['a cat on a hat', 'i want to kill myself', 'where are your parents']);
  await sleep(200);
  const notes = concern.players.map((c) => c.all('chat').filter((m) => m.personal && m.message === CHAT_SUPPORT_NOTE).length);
  assert.deepEqual(notes, [0, 1, 0]);
  const reports = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.room === 'PHONE');
  for (const re of [/home alone or unsupervised/, /self-harm/]) {
    const r = reports.find((x) => re.test(x.reason));
    assert.ok(r, `${re} in ${JSON.stringify(reports.map((x) => x.reason))}`);
    assert.equal(r.urgent, true);
    assert.ok(r.chatContext.some((c) => /^Draw Phone guess: /.test(c.message)), 'the guess is in the report');
  }
});
