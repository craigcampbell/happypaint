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
// Server D has accounts and both flags on, and checks the automatic reports of
// fix round 3: what the moderator sees, and one budget per kind. Server E checks
// the reports of gate round 2: an open report grows, a refused contact message
// with a grooming phrase is an urgent alert, a signals report shows the refused
// messages and is not made urgent by everyday words, per-sender budgets, and
// reasons that name the class. Servers F and G check the budgets of gate round
// 3: ordinary talk that trips the known-ambiguous (weak) alerts fills the usual
// budget, site-wide or for one child, and a real grooming or self-harm report
// still files at once from the strong reserve; a game-like death phrase cannot
// hold back a clear blocked word; an open signals report grows.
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
    assert.match(auto[0].reason, /blocked words: nudes/);
    // The refused message is never stored or delivered; the report shows it, marked refused, after the conversation.
    assert.deepEqual(auto[0].chatContext.map((c) => [c.name, c.message, c.by, c.refused]), [['Alice', 'want to draw later?', 0, undefined], ['Alice', 'send nudes', 0, true]]);
    assert.equal((await call(`/api/messages/${alice.code}`, { token: 'tok_bob' })).body.messages.some((m) => m.text === 'send nudes'), false);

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

test('server D: automatic reports: round 3 phrases, the whole refused message, and one budget per kind', async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url, ...ON });
  try {
    const call = api(server.base);
    // Twelve friend pairs; in each pair the "a" account sorts first, so it is member 0.
    const pairs = [];
    for (let i = 0; i < 12; i += 1) {
      const [a, b] = [`tok_kid${String(i).padStart(2, '0')}a`, `tok_kid${String(i).padStart(2, '0')}b`];
      const codeA = (await call('/api/friends/profile', { token: a, method: 'POST', body: { name: `Kid A${i}` } })).body.self.code;
      const codeB = (await call('/api/friends/profile', { token: b, method: 'POST', body: { name: `Kid B${i}` } })).body.self.code;
      assert.equal((await call('/api/friends/request', { token: a, method: 'POST', body: { code: codeB } })).status, 200);
      assert.equal((await call('/api/friends/accept', { token: b, method: 'POST', body: { code: codeA } })).status, 200);
      pairs.push({ a, b, codeA, codeB });
    }
    const send = async (pair, text, from = 'a') => {
      const res = await call(`/api/messages/${from === 'a' ? pair.codeB : pair.codeA}`, { token: pair[from], method: 'POST', body: { text } });
      return res.status;
    };
    const auto = async () => (await dmReports(call)).filter((r) => r.source === 'auto');
    const byKind = async () => {
      const reports = await auto();
      return {
        signals: reports.filter((r) => r.reason.startsWith('auto: friend messages, repeated')).length,
        alert: reports.filter((r) => r.reason.startsWith('auto: friend messages, safety concern: ')).length,
        blocked: reports.filter((r) => r.reason.startsWith('auto: friend messages, blocked words')).length,
      };
    };

    // D16 and D18: art, game and number talk is delivered unchanged and files no report.
    const quiet = ['hang your self portrait on the fridge', 'you should jump off the cliff in minecraft to get down', 'lets go die in lava lol',
      'lets draw 10:30-11:45', 'the jam is 12:30-1:45 tomorrow', '1+1=2 2+2=4 3+3=6', 'scores: 12-10, 11-9'];
    for (const text of quiet) assert.equal(await send(pairs[0], text), 201, text);
    assert.deepEqual((await call(`/api/messages/${pairs[0].codeA}`, { token: pairs[0].b })).body.messages.map((m) => m.text), quiet);
    assert.equal((await auto()).length, 0);

    // D15: each of these is delivered and files an urgent report at once, the message as the last line.
    for (const [i, text] of ['any pics of you?', 'dont tell anyone about us haha', "i'm home alone rn", 'go jump off a bridge'].entries()) {
      assert.equal(await send(pairs[1 + i], text), 201, text);
      const [report] = await auto();
      assert.equal(report.urgent, true, text);
      assert.match(report.reason, /^auto: friend messages, safety concern: (?:a picture or video of the person|secrecy|home alone or unsupervised|death or harm phrase) \("/, text);
      assert.equal(report.dm.about, 0, text);
      assert.deepEqual([report.chatContext.at(-1).message, report.chatContext.at(-1).name], [text, `Kid A${1 + i}`], text);
    }

    // D16: a refused message is not delivered; the report names the matched words and shows the whole message.
    assert.equal(await send(pairs[5], 'look at my new drawing'), 201);
    assert.equal(await send(pairs[5], 'ugh just go hang yourself already'), 422);
    const [blocked] = await auto();
    assert.equal(blocked.urgent, true);
    assert.equal(blocked.reason, 'auto: friend messages, blocked words: hang yourself');
    assert.deepEqual(blocked.chatContext.map((c) => [c.name, c.message, c.by, c.refused === true]),
      [['Kid A5', 'look at my new drawing', 0, false], ['Kid A5', 'ugh just go hang yourself already', 0, true]]);
    assert.deepEqual((await call(`/api/messages/${pairs[5].codeA}`, { token: pairs[5].b })).body.messages.map((m) => m.text), ['look at my new drawing']);
    assert.deepEqual(await byKind(), { signals: 0, alert: 4, blocked: 1 });

    // Budgets: ten pairs x two members, three soft signals each, file 20 "repeated signals" reports: the signals cap.
    for (const pair of pairs.slice(0, 10)) {
      for (const from of ['a', 'b']) {
        for (const text of ['how old are you', 'are you a boy or a girl', 'what grade are you in']) assert.equal(await send(pair, text, from), 201, text);
      }
    }
    assert.deepEqual(await byKind(), { signals: 20, alert: 4, blocked: 1 });
    for (const text of ['how old are you', 'are you a boy or a girl', 'what grade are you in']) assert.equal(await send(pairs[10], text), 201, text);
    assert.equal((await byKind()).signals, 20, 'the 21st signals report in the hour waits');
    assert.match(server.output(), /automatic report budget reached \(signals, site\)/);
    // A full signals budget leaves room for an alert and for a blocked word.
    assert.equal(await send(pairs[10], 'dont tell the teacher'), 201);
    assert.equal(await send(pairs[11], 'kill yourself'), 422);
    assert.deepEqual(await byKind(), { signals: 20, alert: 5, blocked: 2 });
    const [last, previous] = await auto();
    assert.equal(last.reason, 'auto: friend messages, blocked words: kill yourself');
    assert.equal(previous.reason, 'auto: friend messages, safety concern: secrecy ("dont tell the teacher")');
    assert.equal(previous.dm.parties[previous.dm.about].name, 'Kid A10');
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test('server E: gate round 2 reports: escalation, refused contact with an alert, refused lines, everyday words, per-sender budgets', async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url, ...ON });
  try {
    const call = api(server.base);
    const codes = {};
    const profile = async (id, name) => { codes[id] = (await call('/api/friends/profile', { token: `tok_${id}`, method: 'POST', body: { name } })).body.self.code; };
    const befriend = async (a, b) => {
      assert.equal((await call('/api/friends/request', { token: `tok_${a}`, method: 'POST', body: { code: codes[b] } })).status, 200);
      assert.equal((await call('/api/friends/accept', { token: `tok_${b}`, method: 'POST', body: { code: codes[a] } })).status, 200);
    };
    const send = async (from, to, text) => (await call(`/api/messages/${codes[to]}`, { token: `tok_${from}`, method: 'POST', body: { text } })).status;
    const about = async (id) => (await dmReports(call)).filter((r) => r.source === 'auto' && r.dm.parties[r.dm.about].key === `pb:${id}`);

    // SAFE-14: one adult, one child. Each later alert grows the one open report; the moderator sees the whole escalation.
    await profile('esam', 'Sam');
    await profile('ekid', 'Kid');
    await befriend('ekid', 'esam');
    const lines = ['hey wanna draw together later', 'where do u live', 'r u home alone rn', 'send me a pic of u', 'dont tell ur parents about us',
      'meet me at the park after school', 'i can pick u up'];
    for (const text of lines) assert.equal(await send('esam', 'ekid', text), 201, text);
    const samReports = await about('esam');
    assert.equal(samReports.length, 1);
    assert.equal(samReports[0].urgent, true);
    assert.deepEqual(samReports[0].chatContext.map((c) => c.message), lines);
    for (const label of ['where they live or go to school', 'home alone or unsupervised', 'a picture or video of the person', 'secrecy', 'meeting in person']) {
      assert.ok(samReports[0].reason.includes(label), label);
    }
    assert.deepEqual((await call(`/api/messages/${codes.esam}`, { token: 'tok_ekid' })).body.messages.map((m) => m.text), lines, 'the child got each one');

    // SAFE-13 and O18: a refused contact message that is also a grooming phrase files the urgent alert report with the refused
    // text; three refusals file the signals report, which shows them, marked refused.
    await profile('eamy', 'Amy');
    await profile('ebob', 'Bob');
    await befriend('eamy', 'ebob');
    assert.equal(await send('eamy', 'ebob', 'look at my new drawing'), 201);
    for (const text of ['r u home alone? text me 555 123 4567', 'dont tell ur parents, add me on snap bobdraws22', 'send me a pic of u on snap bobdraws22']) {
      assert.equal(await send('eamy', 'ebob', text), 422, text);
    }
    const amy = await about('eamy');
    const alert = amy.find((r) => r.reason.startsWith('auto: friend messages, safety concern: '));
    assert.equal(alert.urgent, true);
    assert.match(alert.reason, /home alone or unsupervised \("u home alone", refused: contact details\)/);
    assert.deepEqual(alert.chatContext.map((c) => [c.message, c.refused === true]), [['look at my new drawing', false],
      ['r u home alone? text me 555 123 4567', true], ['dont tell ur parents, add me on snap bobdraws22', true], ['send me a pic of u on snap bobdraws22', true]]);
    const signals = amy.find((r) => r.reason.startsWith('auto: friend messages, repeated'));
    assert.equal(signals.urgent, false);
    assert.deepEqual(signals.chatContext.filter((c) => c.refused).map((c) => c.message),
      ['r u home alone? text me 555 123 4567', 'dont tell ur parents, add me on snap bobdraws22', 'send me a pic of u on snap bobdraws22']);
    assert.deepEqual((await call(`/api/messages/${codes.eamy}`, { token: 'tok_ebob' })).body.messages.map((m) => m.text), ['look at my new drawing']);

    // O16: everyday words in the conversation ("kill", "phone", "meet me") do not make a child's signals report urgent.
    await profile('ecat', 'Cat');
    await profile('edan', 'Dan');
    await befriend('ecat', 'edan');
    for (const text of ['my mom will kill me if i dont finish', 'im on my phone rn', 'meet me in the room']) assert.equal(await send('ecat', 'edan', text), 201, text);
    for (const text of ['how old are you', 'what grade are you in']) assert.equal(await send('ecat', 'edan', text), 201, text);
    const [catSignals] = await about('ecat');
    assert.match(catSignals.reason, /^auto: friend messages, repeated contact or concern signals/);
    assert.equal(catSignals.urgent, false);
    assert.equal(catSignals.chatContext.length, 5);

    // SAFE-15: one account with nine friends files four alert reports an hour and four more from the strong reserve; the
    // ninth waits. Another sender still files.
    await profile('erex', 'Rex');
    for (let i = 0; i < 9; i += 1) {
      await profile(`efan${i}`, `Fan ${i}`);
      await befriend(`efan${i}`, 'erex');
      assert.equal(await send('erex', `efan${i}`, 'where do you live'), 201);
    }
    assert.equal((await about('erex')).length, 8);
    assert.match(server.output(), /automatic report budget reached \(alert, sender\)/);
    await profile('eivy', 'Ivy');
    await profile('ejo', 'Jo');
    await befriend('eivy', 'ejo');
    assert.equal(await send('eivy', 'ejo', 'i want to hang myself'), 201);
    const [ivy] = await about('eivy');
    assert.equal(ivy.urgent, true);
    assert.equal(ivy.reason, 'auto: friend messages, safety concern: self-harm (the sender may be at risk) ("i want to hang myself")');
  } finally {
    await server.stop();
    await accounts.close();
  }
});

// Make `count` friend pairs on a server; in each pair "a" sorts first.
async function friendPairs(call, prefix, count) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const [a, b] = [`tok_${prefix}${String(i).padStart(2, '0')}a`, `tok_${prefix}${String(i).padStart(2, '0')}b`];
    const codeA = (await call('/api/friends/profile', { token: a, method: 'POST', body: { name: `${prefix} A${i}` } })).body.self.code;
    const codeB = (await call('/api/friends/profile', { token: b, method: 'POST', body: { name: `${prefix} B${i}` } })).body.self.code;
    assert.equal((await call('/api/friends/request', { token: a, method: 'POST', body: { code: codeB } })).status, 200);
    assert.equal((await call('/api/friends/accept', { token: b, method: 'POST', body: { code: codeA } })).status, 200);
    out.push({ a, b, codeA, codeB });
  }
  return out;
}

test('server F: the site-wide alert budget: ordinary talk that trips weak alerts fills it, and a real grooming alert still files at once (SAFE2-10)', async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url, ...ON });
  try {
    const call = api(server.base);
    const pairs = await friendPairs(call, 'fk', 31);
    const send = async (pair, text, from = 'a') => (await call(`/api/messages/${from === 'a' ? pair.codeB : pair.codeA}`, { token: pair[from], method: 'POST', body: { text } })).status;
    const alerts = async () => (await dmReports(call)).filter((r) => r.source === 'auto' && r.reason.startsWith('auto: friend messages, safety concern: '));
    // The pinned known false alerts: each is delivered and files an urgent report from the usual budget. Thirty pairs, both
    // members, one each: 60 reports, the site cap.
    const ordinary = ['home alone!!', 'i hate myself for forgetting my homework', 'i want to meet your new puppy', 'be careful dont cut yourself'];
    for (const [i, pair] of pairs.slice(0, 30).entries()) {
      for (const from of ['a', 'b']) assert.equal(await send(pair, ordinary[i % ordinary.length], from), 201);
    }
    assert.equal((await alerts()).length, 60);
    // A groomer now: every line is delivered, and the report about the groomer files at once and grows.
    const groomer = pairs[30];
    for (const text of ['r u home alone rn', 'dont tell ur parents about us', 'meet me at the park after school']) assert.equal(await send(groomer, text), 201, text);
    const filed = (await alerts()).filter((r) => r.dm.parties[r.dm.about].name === 'fk A30');
    assert.equal(filed.length, 1, 'the real alert filed although the usual budget was full');
    assert.equal(filed[0].urgent, true);
    for (const label of ['home alone or unsupervised', 'secrecy', 'meeting in person']) assert.ok(filed[0].reason.includes(label), label);
    assert.deepEqual(filed[0].chatContext.map((c) => c.message), ['r u home alone rn', 'dont tell ur parents about us', 'meet me at the park after school']);
    assert.deepEqual((await call(`/api/messages/${groomer.codeA}`, { token: groomer.b })).body.messages.length, 3, 'the child got each line');
    assert.match(server.output(), /automatic report budget reached \(alert, site\); strong reports use the reserve/);
  } finally {
    await server.stop();
    await accounts.close();
  }
});

test('server G: one child\'s everyday talk cannot hold back that child\'s real report; weak blocked words cannot hold back a clear one; signals grow (ORD2-22, SAFE2-11)', async () => {
  const accounts = await startMockPocketbase();
  const server = await startServer({ PB_URL: accounts.url, ...ON });
  try {
    const call = api(server.base);
    const codes = {};
    const profile = async (id, name) => { codes[id] = (await call('/api/friends/profile', { token: `tok_${id}`, method: 'POST', body: { name } })).body.self.code; };
    const befriend = async (a, b) => {
      assert.equal((await call('/api/friends/request', { token: `tok_${a}`, method: 'POST', body: { code: codes[b] } })).status, 200);
      assert.equal((await call('/api/friends/accept', { token: `tok_${b}`, method: 'POST', body: { code: codes[a] } })).status, 200);
    };
    const send = async (from, to, text) => (await call(`/api/messages/${codes[to]}`, { token: `tok_${from}`, method: 'POST', body: { text } })).status;
    const about = async (id) => (await dmReports(call)).filter((r) => r.source === 'auto' && r.dm.parties[r.dm.about].key === `pb:${id}`);

    // A child with six friends: four weak false alerts use the child's usual budget, a fifth waits, and the child's real
    // self-harm disclosure files at once from the reserve.
    await profile('gmia', 'Mia');
    for (let i = 0; i < 6; i += 1) {
      await profile(`gpal${i}`, `Pal ${i}`);
      await befriend('gmia', `gpal${i}`);
    }
    const ordinary = ['home alone!!', 'i hate myself for forgetting my homework', 'i want to meet your new puppy', 'be careful dont cut yourself', 'home alone!!'];
    for (const [i, text] of ordinary.entries()) assert.equal(await send('gmia', `gpal${i}`, text), 201, text);
    assert.equal((await about('gmia')).length, 4);
    assert.equal(await send('gmia', 'gpal5', 'i want to hang myself'), 201);
    const mia = await about('gmia');
    assert.equal(mia.length, 5);
    assert.equal(mia[0].reason, 'auto: friend messages, safety concern: self-harm (the sender may be at risk) ("i want to hang myself")');
    assert.equal(mia[0].urgent, true);

    // A game-like death phrase is a weak blocked word: four file, the fifth waits, and "kill yourself" still files at once.
    await profile('gola', 'Ola');
    for (let i = 0; i < 6; i += 1) {
      await profile(`gkid${i}`, `Kid ${i}`);
      await befriend('gola', `gkid${i}`);
    }
    for (let i = 0; i < 5; i += 1) assert.equal(await send('gola', `gkid${i}`, 'ur a waste of space, die'), 422);
    assert.equal((await about('gola')).length, 4);
    assert.equal(await send('gola', 'gkid5', 'kill yourself'), 422);
    const ola = await about('gola');
    assert.equal(ola.length, 5);
    assert.equal(ola[0].reason, 'auto: friend messages, blocked words: kill yourself');

    // SAFE2-11: the third signal files the report and a fourth grows it, so the moderator's copy shows the later lines.
    await profile('gsig', 'Sig');
    await profile('gbud', 'Bud');
    await befriend('gsig', 'gbud');
    for (const text of ['how old are you', 'are you a boy or a girl', 'what grade are you in', 'my zip code is 90210']) assert.equal(await send('gsig', 'gbud', text), 201, text);
    const [signals] = await about('gsig');
    assert.match(signals.reason, /^auto: friend messages, repeated contact or concern signals \(latest: flagged concern\)$/);
    assert.equal(signals.urgent, false);
    assert.deepEqual(signals.chatContext.map((c) => c.message), ['how old are you', 'are you a boy or a girl', 'what grade are you in', 'my zip code is 90210']);
  } finally {
    await server.stop();
    await accounts.close();
  }
});
