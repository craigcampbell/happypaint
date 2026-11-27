/* eslint-env node */
// The account inbox against a real server.js (chat spec 10.2 test/inbox.integration.mjs, and the inbox half of
// chat-check.integration item 16).
//
//   node --test test/inbox.integration.mjs
//
// Every server listens on a port the OS hands out, keeps its data in a scratch folder under the OS temp folder, uses
// the mock PocketBase harness for accounts (tokens tok_<id>), and has every paid or outside service switched off
// (test/harness/botsServer.mjs). No AI-check key is set: the inbox does not depend on the chat check.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import test, { after, before } from 'node:test';

import { chatAuthorKey } from '../server/chatPipeline.js';
import { adminFetch, freshCode, rename, sleep, startServer, watchRoom, writeRoomFiles } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

let accounts = null;
const servers = [];
const clients = [];
before(async () => { accounts = await startMockPocketbase(); });
after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
  await accounts?.close?.();
});

const QUIET = { CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_GATE_ENABLED: '' };
async function boot(env = {}) {
  const server = await startServer({ ...QUIET, PB_URL: accounts.url, INBOX_ENABLED: 'true', FRIEND_MESSAGES_ENABLED: 'true', ...env });
  servers.push(server);
  return server;
}
function api(server) {
  return async (path, { token, method = 'GET', body } = {}) => {
    const res = await fetch(server.base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text, headers: res.headers };
  };
}
async function join(server, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, ...opts });
  clients.push(client);
  await client.connect();
  await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}
// Two accounts become friends; returns their friend codes and shared room.
async function befriend(call, a, b) {
  const pa = await call('/api/friends/profile', { token: `tok_${a}`, method: 'POST', body: { name: `Pal ${a.slice(-4)}` } });
  const pb = await call('/api/friends/profile', { token: `tok_${b}`, method: 'POST', body: { name: `Pal ${b.slice(-4)}` } });
  assert.equal(pa.status, 200, pa.text);
  assert.equal(pb.status, 200, pb.text);
  assert.equal((await call('/api/friends/request', { token: `tok_${a}`, method: 'POST', body: { code: pb.body.self.code } })).status, 200);
  const accepted = await call('/api/friends/accept', { token: `tok_${b}`, method: 'POST', body: { code: pa.body.self.code } });
  assert.equal(accepted.status, 200, accepted.text);
  return { codeA: pa.body.self.code, codeB: pb.body.self.code, room: accepted.body.friends[0].roomCode };
}
async function inboxOf(call, id) {
  const got = await call('/api/inbox', { token: `tok_${id}` });
  assert.equal(got.status, 200, got.text);
  return got.body;
}
async function until(test, label, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await sleep(40);
  }
  throw new Error(`timed out: ${label}`);
}

test('INBOX_ENABLED off: every route answers 503 and no .inbox folder appears', async () => {
  for (const env of [{ INBOX_ENABLED: '' }, { INBOX_ENABLED: 'true', PB_URL: '' }]) {
    const server = await boot(env);
    const call = api(server);
    for (const [method, path, body] of [['GET', '/api/inbox'], ['GET', '/api/inbox/unread'], ['POST', '/api/inbox/read', { upTo: 1 }],
      ['DELETE', '/api/inbox/items/i000000000000'], ['POST', '/api/inbox/invite', { friend: 'ABCDEFGHJKLM', room: 'ROOM1' }],
      ['POST', '/api/inbox/prefs', { mentions: false }], ['POST', '/api/inbox/items/i000000000000/report', {}]]) {
      const got = await call(path, { token: 'tok_offuser1', method, body });
      assert.equal(got.status, 503, `${method} ${path}`);
      assert.equal(got.body.error, 'inbox_disabled');
      assert.equal(got.headers.get('cache-control'), 'private, no-store');
    }
    // A private room visit and a mention write nothing either.
    const room = freshCode('OFF');
    const signed = env.PB_URL === '' ? {} : { token: 'tok_offa1' };
    const a = await join(server, room, signed);
    const b = await join(server, room, env.PB_URL === '' ? {} : { token: 'tok_offb1' });
    await rename(b, 'Bobble');
    await b.close();
    a.sendChat('@bobble come back');
    await a.waitFor((m) => m.type === 'chat' && m.message === '@bobble come back');
    await sleep(6000); // past the away roster's 5 s write
    assert.equal(existsSync(joinPath(server.dataDir, '.inbox')), false);
    // The page is never indexed.
    assert.match((await fetch(`${server.base}/inbox`)).headers.get('x-robots-tag') || '', /noindex/);
  }
});

test('mentions: a private-room mention while away lands with inbox_hint; public rooms and present members never', async () => {
  const server = await boot();
  const call = api(server);
  const room = freshCode('PRV');
  const ann = await join(server, room, { token: 'tok_mentann1' });
  let bob = await join(server, room, { token: 'tok_mentbob1' });
  await rename(bob, 'Bobble');
  const cleo = await join(server, room, { token: 'tok_mentcleo1' });
  await rename(cleo, 'Cleo');
  // Bob leaves the private room and paints in another one; Cleo stays.
  await bob.close();
  bob = await join(server, freshCode('ELS'), { token: 'tok_mentbob1' });
  ann.sendChat('@Bobble and @Cleo look at this');
  const hint = await bob.waitFor((m) => m.type === 'inbox_hint', { timeoutMs: 4000, label: 'inbox_hint' });
  assert.deepEqual(Object.keys(hint), ['type'], 'the hint carries nothing');
  const box = await inboxOf(call, 'mentbob1');
  assert.equal(box.mentions.length, 1);
  const [mention] = box.mentions;
  assert.equal(mention.room, room);
  assert.equal(mention.line, '@Bobble and @Cleo look at this');
  assert.equal(mention.fromName, 'Grown-up mentann1');
  assert.equal((await inboxOf(call, 'mentcleo1')).mentions.length, 0, 'Cleo was present');
  assert.equal(box.unread, 1);
  // Unread falls to zero once read; the read mark never runs ahead of now.
  const read = await call('/api/inbox/read', { token: 'tok_mentbob1', method: 'POST', body: { upTo: Date.now() } });
  assert.deepEqual(read.body, { ok: true, unread: 0 });
  // A public room never fills an inbox.
  const pub = await join(server, 'MAIN', { token: 'tok_mentann1' });
  const pubBob = await join(server, 'MAIN', { token: 'tok_mentbob1' });
  await rename(pubBob, 'Bobble');
  await pubBob.close();
  pub.sendChat('@Bobble over here');
  await pub.waitFor((m) => m.type === 'chat' && m.message === '@Bobble over here');
  await sleep(300);
  assert.equal((await inboxOf(call, 'mentbob1')).mentions.length, 1);
  // The switch: mentions off, no new item.
  assert.deepEqual((await call('/api/inbox/prefs', { token: 'tok_mentbob1', method: 'POST', body: { mentions: false } })).body, { ok: true, prefs: { mentions: false } });
  ann.sendChat('@Bobble again');
  await ann.waitFor((m) => m.type === 'chat' && m.message === '@Bobble again');
  await sleep(300);
  assert.equal((await inboxOf(call, 'mentbob1')).mentions.length, 1);
  assert.equal((await inboxOf(call, 'mentbob1')).prefs.mentions, false);
  // Report the mention: a kind 'chat' user report with the room's chat around it.
  const reported = await call(`/api/inbox/items/${mention.id}/report`, { token: 'tok_mentbob1', method: 'POST', body: {} });
  assert.equal(reported.status, 200, reported.text);
  const report = (await (await adminFetch(server, '/api/admin/reports')).json()).reports.find((r) => r.kind === 'chat' && r.source === 'user');
  assert.equal(report.room, room);
  assert.equal(report.chat.category, 'mention');
  assert.equal(report.chat.sender.key, 'pb:mentann1', 'the author is still in the room');
  assert.equal(report.chatContext.at(-1).message, '@Bobble and @Cleo look at this');
  // Dismiss.
  assert.equal((await call(`/api/inbox/items/${mention.id}`, { token: 'tok_mentbob1', method: 'DELETE' })).status, 200);
  assert.equal((await inboxOf(call, 'mentbob1')).mentions.length, 0);
  assert.equal((await call(`/api/inbox/items/${mention.id}`, { token: 'tok_mentbob1', method: 'DELETE' })).status, 404);
  // Guests and signed-out callers are refused.
  assert.equal((await call('/api/inbox')).status, 401);
});

test('the line shows only while it is in the room\'s chat: erased, it is gone, and the sender\'s name too', async () => {
  const server = await boot();
  const call = api(server);
  const room = freshCode('ERA');
  const ann = await join(server, room, { token: 'tok_eraann1' });
  const bob = await join(server, room, { token: 'tok_erabob1' });
  await rename(bob, 'Bobble');
  await bob.close();
  ann.sendChat('hi @bobble');
  await until(async () => (await inboxOf(call, 'erabob1')).mentions.length === 1, 'the mention');
  assert.equal((await inboxOf(call, 'erabob1')).mentions[0].line, 'hi @bobble');
  // Ann deletes her account while connected: her lines read "[deleted]", and the inbox hides the line and her name.
  const erased = await fetch(`${server.base}/api/account/scrub-chat`, { method: 'POST', headers: { authorization: 'Bearer tok_eraann1' } });
  assert.equal(erased.status, 200);
  const [after] = (await inboxOf(call, 'erabob1')).mentions;
  assert.equal(after.line, null);
  assert.equal(after.fromName, '[deleted account]');
  // Bob's own account deletion removes his inbox file and his away rows (chat-check.integration item 16's inbox half).
  const files = () => readdirSync(joinPath(server.dataDir, '.inbox')).filter((n) => n !== 'away.json');
  assert.equal(files().length, 1);
  assert.equal((await fetch(`${server.base}/api/account/scrub-chat`, { method: 'POST', headers: { authorization: 'Bearer tok_erabob1' } })).status, 200);
  assert.equal(files().length, 0);
});

test('account deletion: the author key k leaves every room chat line on disk, live rooms and saved ones', async () => {
  // k is written on signed-in lines while the gate runs (chat spec 4.7), and persisted with the room.
  const server = await boot({ CHAT_GATE_ENABLED: 'true' });
  const call = api(server);
  const k = chatAuthorKey('kerase1');
  // A room only on disk (not in memory), as a previous run left it, with one of the account's lines.
  const saved = freshCode('KSV');
  writeRoomFiles(server.dataDir, saved, { meta: { chat: [
    { id: 1, user: { id: 'old1', name: 'Kay' }, message: 'a saved line', ts: Date.now() - 5000, k },
    { id: 2, user: { id: 'old2', name: 'Pal' }, message: 'a reply', ts: Date.now() - 4000, replyTo: { id: 1, name: 'Kay', snippet: 'a saved line' } },
  ] } });
  // A live room the account left while another member stays.
  const live = freshCode('KLV');
  const kay = await join(server, live, { token: 'tok_kerase1' });
  const pal = await join(server, live, { token: 'tok_kpal1' });
  kay.send({ type: 'chat', message: 'hello from kay', clientId: 'a1b2c3d4e5f60801' });
  const sent = await kay.waitFor((m) => m.type === 'chat_settled' && m.clientId === 'a1b2c3d4e5f60801', { timeoutMs: 8000 });
  assert.equal(sent.outcome, 'sent');
  await kay.close();
  await sleep(200);
  const erased = await call('/api/account/scrub-chat', { token: 'tok_kerase1', method: 'POST' });
  assert.equal(erased.status, 200, erased.text);
  await pal.close();
  await server.stop({ keep: true });
  const roomFile = (code) => readFileSync(joinPath(server.dataDir, '.rooms', `${code}.json`), 'utf8');
  for (const code of [live, saved]) {
    const text = roomFile(code);
    assert.equal(text.includes(k), false, `${code} still holds the author key`);
    assert.equal(text.includes('hello from kay') || text.includes('a saved line'), false, `${code} still holds the text`);
  }
  const savedChat = JSON.parse(roomFile(saved)).chat;
  assert.deepEqual(savedChat[0], { id: 1, user: { id: 'old1', name: '[deleted]' }, message: '[deleted]', ts: savedChat[0].ts });
  assert.deepEqual(savedChat[1].replyTo, { id: 1, name: '[deleted]', snippet: '[deleted]' });
  assert.equal(savedChat[1].message, 'a reply');
});

test('account deletion after a moderator reset: Undo cannot bring the deleted account\'s name, words or k back', async () => {
  const server = await boot({ CHAT_GATE_ENABLED: 'true' });
  const call = api(server);
  const k = chatAuthorKey('kundo1');
  const code = freshCode('KUN');
  const gone = await join(server, code, { token: 'tok_kundo1' });
  const stays = await join(server, code, { token: 'tok_kundopal1' });
  gone.send({ type: 'chat', message: 'a line from the account that goes', clientId: 'a1b2c3d4e5f60901' });
  assert.equal((await gone.waitFor((m) => m.type === 'chat_settled' && m.clientId === 'a1b2c3d4e5f60901', { timeoutMs: 8000 })).outcome, 'sent');
  const goneName = (await stays.waitFor((m) => m.type === 'chat' && m.message === 'a line from the account that goes', { timeoutMs: 5000 })).user.name;
  assert.ok(goneName);
  await gone.close();
  await sleep(200);
  // The reset moves the chat into the copy kept for the moderator's Undo; then the account is deleted.
  assert.equal((await adminFetch(server, `/api/admin/rooms/${code}/clear`, { method: 'POST', body: {} })).status, 200);
  const erased = await call('/api/account/scrub-chat', { token: 'tok_kundo1', method: 'POST' });
  assert.equal(erased.status, 200, erased.text);
  const mod = await watchRoom(server, clients, code);
  const seen = stays.all('chat_history').length;
  mod.send({ type: 'undo_clear' });
  let n = 0;
  const restored = await stays.waitFor((m) => m.type === 'chat_history' && (n += 1) > seen, { timeoutMs: 5000, label: 'chat_history after Undo' });
  const text = JSON.stringify(restored);
  assert.equal(text.includes('a line from the account that goes'), false, 'the words came back');
  assert.equal(text.includes(goneName), false, 'the name came back');
  assert.ok(text.includes('[deleted]'), text);
  await stays.close();
  await server.stop({ keep: true });
  const file = readFileSync(joinPath(server.dataDir, '.rooms', `${code}.json`), 'utf8');
  assert.equal(file.includes(k), false, 'the author key is on disk');
  assert.equal(file.includes('a line from the account that goes'), false, 'the words are on disk');
});

test('invitations go between accepted friends only, from a room the sender is in; the unread count adds everything', async () => {
  const server = await boot();
  const call = api(server);
  const { codeA, codeB } = await befriend(call, 'invann1', 'invbob1');
  const stranger = await call('/api/friends/profile', { token: 'tok_invzed1', method: 'POST', body: { name: 'Zed Stranger' } });
  const room = freshCode('INV');
  const ann = await join(server, room, { token: 'tok_invann1' });
  const bob = await join(server, freshCode('BOB'), { token: 'tok_invbob1' });
  // Not friends: 403. Not in that room: 409. Bad codes: 400.
  assert.equal((await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: stranger.body.self.code, room } })).status, 403);
  assert.equal((await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: codeB, room: 'NOTHERE1' } })).status, 409);
  assert.equal((await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: 'nope', room } })).status, 400);
  const sent = await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: codeB, room } });
  assert.equal(sent.status, 201, sent.text);
  await bob.waitFor((m) => m.type === 'inbox_hint', { label: 'inbox_hint for the invite' });
  const box = await inboxOf(call, 'invbob1');
  assert.equal(box.invites.length, 1);
  assert.equal(box.invites[0].room, room);
  assert.equal(box.invites[0].fromName, 'Pal ann1');
  assert.ok(box.invites[0].expires > Date.now() + 6 * 86_400_000);
  // Three a day per pair.
  for (let i = 0; i < 2; i += 1) assert.equal((await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: codeB, room } })).status, 201);
  assert.equal((await call('/api/inbox/invite', { token: 'tok_invann1', method: 'POST', body: { friend: codeB, room } })).body.error, 'slow_down');
  assert.equal((await inboxOf(call, 'invbob1')).invites.length, 1, 'one invitation per room and sender');
  // The unread count: one item, one incoming friend request, one unread friend message.
  await call('/api/friends/profile', { token: 'tok_invcleo1', method: 'POST', body: { name: 'Cleo Pal' } });
  assert.equal((await call('/api/friends/request', { token: 'tok_invcleo1', method: 'POST', body: { code: codeB } })).status, 200);
  const msg = await call(`/api/messages/${codeB}`, { token: 'tok_invann1', method: 'POST', body: { text: 'see you in the room' } });
  assert.equal(msg.status, 201, msg.text);
  const unread = await call('/api/inbox/unread', { token: 'tok_invbob1' });
  assert.deepEqual(unread.body, { enabled: true, unread: 3 });
  const full = await inboxOf(call, 'invbob1');
  assert.deepEqual(full.requests.map((r) => r.name), ['Cleo Pal']);
  assert.ok(full.requests[0].at > 0);
  assert.deepEqual(full.messages, [{ code: codeA, name: 'Pal ann1', unread: 1, preview: 'see you in the room' }]);
  assert.equal(ann.connected.userId != null, true);
  // Friend messages off: the messages section is null and no longer counted.
  const quiet = await boot({ FRIEND_MESSAGES_ENABLED: '' });
  assert.equal((await inboxOf(api(quiet), 'nobody1')).messages, null);
});

test('with the chat gate on, an @name of an away member is a mention, not a contact detail', async () => {
  const server = await boot({ CHAT_GATE_ENABLED: 'true' });
  const call = api(server);
  const room = freshCode('GAT');
  const ann = await join(server, room, { token: 'tok_gateann1', caps: ['chat2'] });
  const bob = await join(server, room, { token: 'tok_gatebob1' });
  await rename(bob, 'Bobble');
  await bob.close();
  await sleep(100);
  ann.send({ type: 'chat', message: '@Bobble come see', clientId: 'a1b2c3d4e5f60718' });
  const settled = await ann.waitFor((m) => m.type === 'chat_settled' && m.clientId === 'a1b2c3d4e5f60718', { timeoutMs: 8000 });
  assert.equal(settled.outcome, 'sent', JSON.stringify(settled));
  await until(async () => (await inboxOf(call, 'gatebob1')).mentions.length === 1, 'the mention under the gate');
  // An @word that is nobody's name here is still refused as a contact detail.
  ann.send({ type: 'chat', message: '@lilyxdraws add me', clientId: 'a1b2c3d4e5f60719' });
  const refused = await ann.waitFor((m) => m.type === 'chat_settled' && m.clientId === 'a1b2c3d4e5f60719', { timeoutMs: 8000 });
  assert.deepEqual([refused.outcome, refused.reason], ['refused', 'contact_details']);
});
