// Connect (friend messages and social handles) against the real server.
//
//   node --test test/connect.integration.mjs
//
// Every server runs on a port the OS hands out, with its own scratch DATA_DIR,
// the mock account service (tokens "tok_<id>") or no accounts at all, and every
// paid or outside service switched off (test/harness/botsServer.mjs). Never
// point this at a live site.
//
// Server A has accounts and both flags on, server B has no accounts, server C
// has accounts and both flags unset. Server A also checks the Wall card (spec
// 10.2 A9) and the public-chat friend-code mask (A10); server B checks that an
// anonymous deployment masks nothing (B2) and still serves the card (B3).
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import sharp from 'sharp';
import { ADMIN_KEY, freshCode, scratchDataDir, startServer } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';
import { makePngDataUrl } from './harness/syntheticPng.mjs';

const ON = { FRIEND_MESSAGES_ENABLED: 'true', SOCIAL_HANDLES_ENABLED: 'true' };
const OFF = { FRIEND_MESSAGES_ENABLED: '', SOCIAL_HANDLES_ENABLED: '' };

function api(base) {
  return async (path, { token, method = 'GET', body, admin = false } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(admin ? { 'x-admin-key': ADMIN_KEY } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
  };
}
const dmReports = async (call) => (await call('/api/admin/reports', { admin: true })).body.reports.filter((r) => r.kind === 'dm');

// Post a drawing with a device key; the /wall/<id> page names the card; the card is a
// 1200 x 630 JPEG; after the owner unpublishes, the card is gone at once.
async function wallCardRoundTrip(base, call, userKey) {
  const frame = makePngDataUrl(384, 240, (x, y) => [(x * 2) % 256, (y * 3) % 256, 140]);
  const posted = await call('/api/wall', { method: 'POST', body: { userKey, title: 'Connect card', frames: [frame] } });
  assert.equal(posted.status, 200, posted.text);
  const id = posted.body.id;
  const page = await (await fetch(`${base}/wall/${id}`)).text();
  assert.match(page, new RegExp(`content="[^"]*/wall-card/${id}\\.jpg"[^>]*data-seo="og:image"`));
  const card = await fetch(`${base}/wall-card/${id}.jpg`);
  assert.equal(card.status, 200);
  assert.equal(card.headers.get('content-type'), 'image/jpeg');
  assert.equal(card.headers.get('cache-control'), 'no-store');
  const meta = await sharp(Buffer.from(await card.arrayBuffer())).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630]);
  assert.equal((await call(`/api/wall/${id}/unpublish`, { method: 'POST', body: { userKey } })).status, 200);
  assert.equal((await fetch(`${base}/wall-card/${id}.jpg`)).status, 404);
}

// One person says a line in a room; returns the line the other person receives.
// With accounts on, a fresh private room needs signed-in members: pass two tokens.
async function chatLineSeen(wsBase, room, text, tokens = []) {
  const speaker = new SimClient(wsBase, { room, name: 'speaker', token: tokens[0] });
  const listener = new SimClient(wsBase, { room, name: 'listener', token: tokens[1] });
  try {
    await speaker.connect();
    await listener.connect();
    speaker.sendChat(text);
    const got = await listener.waitFor((m) => m.type === 'chat' && !m.system && /^add me /.test(String(m.message || '')), { label: `chat in ${room}` });
    return String(got.message);
  } finally {
    await Promise.all([speaker.close(), listener.close()]);
  }
}

test('server A: friends, handles, messages, reports, a block, a restart and account deletion', async () => {
  const accounts = await startMockPocketbase();
  const dataDir = scratchDataDir();
  let server = await startServer({ PB_URL: accounts.url, ...ON }, { dataDir });
  try {
    // Reaching /healthz at all proves registration touched neither rateOk nor `reports` at boot.
    let call = api(server.base);
    const painting = async () => (await call('/healthz')).body.online.painting;
    assert.equal(await painting(), 0);

    // 1. Two accounts become friends.
    const profile = async (token, name) => (await call('/api/friends/profile', { token, method: 'POST', body: { name } })).body.self;
    const alice = await profile('tok_alice', 'Alice');
    const bob = await profile('tok_bob', 'Bob');
    assert.equal((await call('/api/friends/request', { token: 'tok_alice', method: 'POST', body: { code: bob.code } })).status, 200);
    const accepted = await call('/api/friends/accept', { token: 'tok_bob', method: 'POST', body: { code: alice.code } });
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body.features, { handles: true, messages: true });

    // 2. Handles reach the accepted friend only, never someone with a pending request.
    const carol = await profile('tok_carol', 'Carol');
    assert.equal((await call('/api/friends/request', { token: 'tok_carol', method: 'POST', body: { code: alice.code } })).status, 200);
    const saved = await call('/api/friends/handles', { token: 'tok_alice', method: 'POST', body: { handles: { instagram: '@Alice.Paints', x: 'AlicePaints' } } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.self.handles, { instagram: 'alice.paints', x: 'AlicePaints' });
    assert.deepEqual((await call('/api/friends', { token: 'tok_bob' })).body.friends[0].handles, { instagram: 'alice.paints', x: 'AlicePaints' });
    const carolView = await call('/api/friends', { token: 'tok_carol' });
    assert.equal(carolView.body.outgoing[0].code, alice.code);
    assert.equal(/alice\.paints|AlicePaints/i.test(carolView.text), false);
    assert.equal(carol.code.length, 12);
    assert.deepEqual((await call(`/api/messages/${alice.code}`, { token: 'tok_carol' })).body, { error: 'thread_unavailable' });

    // 3. A message, the unread count, the read marker, two refusals and one automatic report.
    const sent = await call(`/api/messages/${bob.code}`, { token: 'tok_alice', method: 'POST', body: { text: 'want to draw later?' } });
    assert.equal(sent.status, 201);
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 1);
    const thread = await call(`/api/messages/${alice.code}`, { token: 'tok_bob' });
    assert.deepEqual(thread.body.messages.map((m) => [m.mine, m.text]), [[false, 'want to draw later?']]);
    assert.deepEqual(thread.body.friend.handles, { instagram: 'alice.paints', x: 'AlicePaints' });
    const read = await call(`/api/messages/${alice.code}/read`, { token: 'tok_bob', method: 'POST', body: { upTo: thread.body.last } });
    assert.deepEqual(read.body, { ok: true, unread: 0 });
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 0);
    const snap = await call(`/api/messages/${bob.code}`, { token: 'tok_alice', method: 'POST', body: { text: 'my snap is bobdraws22' } });
    assert.deepEqual([snap.status, snap.body], [422, { error: 'contact_details' }]);
    const nudes = await call(`/api/messages/${bob.code}`, { token: 'tok_alice', method: 'POST', body: { text: 'send nudes' } });
    assert.deepEqual([nudes.status, nudes.body], [422, { error: 'language' }]);
    const auto = (await dmReports(call)).filter((r) => r.source === 'auto');
    assert.equal(auto.length, 1);
    assert.equal(auto[0].urgent, true);
    assert.equal(auto[0].room, '@MESSAGES');
    const { reason, ...rest } = auto[0];
    assert.match(reason, /blocked words: nudes/);
    assert.equal(JSON.stringify(rest).includes('nudes'), false, 'the refused text is nowhere but the reason');

    // 4. Bob reports the conversation.
    const report = await call(`/api/messages/${alice.code}/report`, { token: 'tok_bob', method: 'POST', body: { reason: 'she keeps asking things' } });
    assert.equal(report.status, 200);
    assert.equal(report.body.ok, true);
    assert.equal(report.body.received, true);
    assert.equal(typeof report.body.urgent, 'boolean');
    const byBob = (await dmReports(call)).find((r) => r.source === 'user');
    assert.equal(byBob.room, '@MESSAGES');
    assert.equal(byBob.reporterName, 'Bob');
    assert.deepEqual(byBob.dm, { reporter: 1, about: 0, parties: [{ key: 'pb:alice', name: 'Alice' }, { key: 'pb:bob', name: 'Bob' }] });
    assert.deepEqual(byBob.chatContext.map((c) => [c.name, c.message, c.by]), [['Alice', 'want to draw later?', 0]]);

    // 5. A site block hides Alice from Bob at once; unblocking brings her back.
    assert.equal((await call(`/api/messages/${bob.code}`, { token: 'tok_alice', method: 'POST', body: { text: 'see you soon' } })).status, 201);
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 1);
    assert.equal((await call('/api/admin/users/pb%3Aalice/block', { admin: true, method: 'POST', body: { reason: 'friend messages test' } })).status, 200);
    assert.deepEqual(await call('/api/messages', { token: 'tok_alice' }).then((r) => [r.status, r.body]), [403, { error: 'blocked' }]);
    assert.deepEqual((await call('/api/messages', { token: 'tok_bob' })).body.threads, []);
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 0);
    assert.equal((await call('/api/admin/users/pb%3Aalice/unblock', { admin: true, method: 'POST', body: {} })).status, 200);
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 1);
    assert.equal(await painting(), 0);

    // 6. A restart over the same DATA_DIR keeps the thread, the read marker and the reports.
    await server.stop({ keep: true });
    server = await startServer({ PB_URL: accounts.url, ...ON }, { dataDir });
    call = api(server.base);
    assert.deepEqual((await call(`/api/messages/${alice.code}`, { token: 'tok_bob' })).body.messages.map((m) => m.text), ['want to draw later?', 'see you soon']);
    assert.equal((await call('/api/messages/unread', { token: 'tok_bob' })).body.unread, 1, 'Bob\'s read marker survived');
    assert.equal((await dmReports(call)).length, 2);
    assert.equal((await call(`/api/messages/${bob.code}`, { token: 'tok_alice', method: 'POST', body: { text: 'back again' } })).status, 201);

    // 7. Alice deletes her account: every thread goes, her name and key leave the reports, the text stays.
    const scrub = await call('/api/account/scrub-chat', { token: 'tok_alice', method: 'POST', body: {} });
    assert.equal(scrub.status, 200, scrub.text);
    assert.equal(scrub.body.ok, true);
    assert.deepEqual(readdirSync(join(dataDir, '.messages')), []);
    for (const reports of [await dmReports(call), JSON.parse(readFileSync(join(dataDir, '.reports.json'), 'utf8')).filter((r) => r.kind === 'dm')]) {
      const kept = reports.find((r) => r.id === byBob.id);
      assert.deepEqual(kept.dm.parties, [{ key: null, name: '[deleted account]' }, { key: 'pb:bob', name: 'Bob' }]);
      assert.deepEqual(kept.chatContext.map((c) => [c.name, c.message]), [['[deleted account]', 'want to draw later?']]);
      assert.equal(kept.reporterName, 'Bob');
      assert.equal(JSON.stringify(reports).includes('pb:alice'), false);
    }
    assert.deepEqual((await call('/api/friends', { token: 'tok_bob' })).body.friends, []);
    assert.deepEqual((await call('/api/messages', { token: 'tok_bob' })).body.threads, []);

    // 8. Nothing here ever joined a room.
    assert.equal(await painting(), 0);

    // 9. The Wall card.
    await wallCardRoundTrip(server.base, call, 'u_connectcardA');

    // 10. A friend code typed into public room chat is masked; the same line in a private room is not.
    assert.equal(await chatLineSeen(server.wsBase, 'MAIN', 'add me ABCDEFGH2345'), `add me ${'*'.repeat(12)}`);
    assert.equal(await chatLineSeen(server.wsBase, freshCode('CM'), 'add me ABCDEFGH2345', ['tok_dave', 'tok_erin']), 'add me ABCDEFGH2345');
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test('server B: no accounts: every Connect route answers 503, guests still paint, no .messages directory', async () => {
  const server = await startServer({ ...ON });
  const clients = [];
  try {
    const call = api(server.base);
    for (const [path, method, body] of [['/api/messages/unread', 'GET'], ['/api/messages', 'GET'], ['/api/messages/ABCDEFGH2345', 'POST', { text: 'hi' }],
      ['/api/friends/handles', 'POST', { handles: {} }], ['/api/friends/prefs', 'POST', { messagesOff: true }]]) {
      for (const token of [undefined, 'tok_alice']) {
        const res = await call(path, { token, method, body });
        assert.deepEqual([res.status, res.body], [503, { error: 'accounts_unconfigured' }], `${method} ${path}`);
      }
    }
    const first = new SimClient(server.wsBase, { room: 'MAIN', name: 'first' });
    clients.push(first);
    await first.connect();
    const second = new SimClient(server.wsBase, { room: 'MAIN', name: 'second' });
    clients.push(second);
    await second.connect();
    first.sendOp({ kind: 'draw', strokeId: 'connect-guest-1', end: true, points: [{ x: 500, y: 500 }, { x: 540, y: 520 }],
      settings: { brush: 'marker', size: 10, color: '#225577', opacity: 1 } });
    await second.waitFor((m) => m.type === 'op' && m.op?.strokeId === 'connect-guest-1', { label: 'a guest\'s stroke reaches the other guest' });
    const privateRoom = new SimClient(server.wsBase, { room: freshCode('CN'), name: 'private' });
    clients.push(privateRoom);
    assert.ok((await privateRoom.connect()).userName, 'a guest still opens a fresh private room');
    await Promise.all(clients.splice(0).map((client) => client.close()));
    // 2 (end). Without accounts there are no friend codes, so public chat masks nothing.
    assert.equal(await chatLineSeen(server.wsBase, 'MAIN', 'add me ABCDEFGH2345'), 'add me ABCDEFGH2345');
    // 3. The Wall card works on an anonymous deployment.
    await wallCardRoundTrip(server.base, call, 'u_connectcardB');
    assert.equal(existsSync(join(server.dataDir, '.messages')), false);
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test('server C: accounts on, both flags unset: Connect is switched off', async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url, ...OFF });
  try {
    const call = api(server.base);
    await call('/api/friends/profile', { token: 'tok_alice', method: 'POST', body: { name: 'Alice' } });
    for (const [path, method, body] of [['/api/messages/unread', 'GET'], ['/api/messages', 'GET'], ['/api/messages/ABCDEFGH2345', 'GET'],
      ['/api/messages/ABCDEFGH2345', 'POST', { text: 'hi' }], ['/api/messages/ABCDEFGH2345/report', 'POST', {}]]) {
      const res = await call(path, { token: 'tok_alice', method, body });
      assert.deepEqual([res.status, res.body], [503, { error: 'messages_disabled' }], `${method} ${path}`);
    }
    assert.deepEqual((await call('/api/friends/handles', { token: 'tok_alice', method: 'POST', body: { handles: { x: 'Alice' } } })).body, { error: 'handles_disabled' });
    assert.deepEqual((await call('/api/friends/prefs', { token: 'tok_alice', method: 'POST', body: { messagesOff: true } })).body, { error: 'messages_disabled' });
    const view = await call('/api/friends', { token: 'tok_alice' });
    assert.deepEqual(view.body.features, { handles: false, messages: false });
    assert.equal(view.text.includes('"handles":{'), false, 'no handles object anywhere (features.handles is the only key of that name)');
    assert.equal(existsSync(join(server.dataDir, '.messages')), false);
  } finally {
    await server.stop();
    await accounts.close();
  }
});
