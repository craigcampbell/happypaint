// Friend-message routes (server/messages.js registerMessages) wired to the real
// friends directory and message store, with a capturing fileReport and a copy
// of server.js's sliding-window rateOk on an injectable clock.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { createFriends, registerFriends } from '../server/friends.js';
import { createMessages, expireMessageReports, registerMessages, scrubMessageReports } from '../server/messages.js';
import { scan, _lists } from '../server/moderation/textFilter.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ALICE = 'qz-alice-901';
const BOB = 'qz-bob-902';
const CAROL = 'qz-carol-903';
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Room codes unique across the whole file: the automatic-report stamps live in module scope.
let minted = 5000;
function mintRoom() {
  let n = (minted += 1);
  let code = '';
  for (let i = 0; i < 8; i += 1) { code = ALPHA[n % 32] + code; n = Math.floor(n / 32); }
  return code;
}
const maskMessage = (message) => message.split(/(\s+)/).map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok)).join('');

async function fixture(t, { configured = true, enabled = true, handles = true, dir: given, update = true } = {}) {
  const dir = given || mkdtempSync(join(tmpdir(), 'drawesome-messages-routes-'));
  if (!given) t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_795_000_000_000 };
  const now = () => clock.t;
  // server.js rateOk, with the clock injected. It throws while registering: the
  // limiter's state is declared after the messages routes in server.js.
  const hits = new Map();
  let registering = true;
  function rateOk(key, max = 8, windowMs = 60_000) {
    if (registering) throw new ReferenceError('rateOk was called while the routes were being registered');
    const arr = (hits.get(key) || []).filter((ts) => now() - ts < windowMs);
    if (arr.length >= max) { hits.set(key, arr); return false; }
    arr.push(now());
    hits.set(key, arr);
    return true;
  }
  const reports = [];
  function fileReport({ room, reason, reporterName, source, kind, chatContext, dm, urgent }) {
    const report = { id: `rep_${reports.length + 1}`, room: kind === 'dm' ? '@MESSAGES' : room, reason: String(reason).slice(0, 300),
      reporterName: String(reporterName).slice(0, 20), source, chatContext: chatContext || [], ts: now(), status: 'open',
      ...(kind === 'dm' ? { kind: 'dm', dm } : {}), urgent: urgent === true };
    reports.unshift(report);
    return report;
  }
  // server.js updateReport: grow a report that is still open, or answer null.
  function updateReport(id, mutate) {
    const report = reports.find((r) => r.id === id);
    if (!report || report.status !== 'open') return null;
    mutate(report);
    return report;
  }
  const blocked = new Set();
  const isBlocked = (id, address) => blocked.has(String(id)) || Boolean(address && blocked.has(`ip:${address}`));
  const identity = async (req) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    return token ? { profileId: token } : null;
  };
  const ip = (req) => req.get('x-fixture-ip') || '10.0.0.1';
  const friends = createFriends(dir);
  const store = createMessages(dir, { now });
  const app = express();
  const routes = registerMessages(app, { store, friends, configured, enabled, handles, identity, ip, isBlocked, rateOk, fileReport, updateReport: update ? updateReport : null, maskMessage,
    expireReports: (cutoff) => expireMessageReports(reports, cutoff), now });
  registering = false;
  app.use(express.json({ limit: '16mb' }));
  registerFriends(app, { store: friends, configured, identity, ip, isBlocked, rateOk, mintRoom,
    features: { handles, messages: enabled }, onUnfriend: (roomCode) => store.close(roomCode) });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const seen = [];
  async function call(path, { as, method = 'GET', body, raw, ip: address } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(body !== undefined || raw ? { 'content-type': 'application/json' } : {}), ...(address ? { 'x-fixture-ip': address } : {}) },
      ...(raw ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    seen.push(text);
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  const codes = {};
  async function profile(id, name) {
    const res = await call('/api/friends/profile', { as: id, method: 'POST', body: { name } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    codes[id] = res.body.self.code;
    return res.body.self;
  }
  async function befriend(a, b) {
    assert.equal((await call('/api/friends/request', { as: a, method: 'POST', body: { code: codes[b] } })).status, 200);
    const res = await call('/api/friends/accept', { as: b, method: 'POST', body: { code: codes[a] } });
    assert.equal(res.status, 200);
    return res.body.friends.find((f) => f.code === codes[a]).roomCode;
  }
  const send = (from, to, text, extra = {}) => call(`/api/messages/${codes[to]}`, { as: from, method: 'POST', body: { text, ...extra } });
  const thread = (as, of, after) => call(`/api/messages/${codes[of]}${after !== undefined ? `?after=${after}` : ''}`, { as });
  const list = (as) => call('/api/messages', { as });
  const unread = (as) => call('/api/messages/unread', { as });
  return { dir, clock, friends, store, routes, reports, blocked, call, seen, codes, profile, befriend, send, thread, list, unread, hits };
}
// Two friends, Alice (member 0: her id sorts first) and Bob (member 1).
async function pair(t, options) {
  const f = await fixture(t, options);
  await f.profile(ALICE, 'Alice');
  await f.profile(BOB, 'Bob');
  f.room = await f.befriend(ALICE, BOB);
  return f;
}
const autoReports = (f) => f.reports.filter((r) => r.source === 'auto');

test('the gate: accounts, the flag, sign-in, the block list, limits and private caching', async (t) => {
  const off = await fixture(t, { configured: false });
  for (const path of ['/api/messages/unread', '/api/messages', '/api/messages/ABCDEFGH2345']) {
    assert.deepEqual((await off.call(path, { as: ALICE })).body, { error: 'accounts_unconfigured' });
  }
  const res = await off.call('/api/messages/ABCDEFGH2345', { as: ALICE, method: 'POST', body: { text: 'hi' } });
  assert.deepEqual([res.status, res.body], [503, { error: 'accounts_unconfigured' }]);
  assert.deepEqual(readdirSync(off.dir), [], 'an anonymous server never grows a .messages directory');

  const disabled = await fixture(t, { enabled: false });
  const d = await disabled.call('/api/messages/unread', { as: ALICE });
  assert.deepEqual([d.status, d.body], [503, { error: 'messages_disabled' }]);
  assert.deepEqual((await disabled.call('/api/messages/unread')).body, { error: 'messages_disabled' }, 'the flag is checked before the token');

  const f = await fixture(t);
  const anon = await f.call('/api/messages/unread');
  assert.deepEqual([anon.status, anon.body], [401, { error: 'signin_required' }]);
  assert.equal(anon.headers.get('cache-control'), 'private, no-store');
  assert.match(anon.headers.get('vary'), /authorization/i);
  f.blocked.add(ALICE);
  assert.deepEqual(await f.unread(ALICE).then((r) => [r.status, r.body]), [403, { error: 'blocked' }]);
  f.blocked.add('ip:10.9.9.9');
  assert.deepEqual(await f.call('/api/messages/unread', { as: BOB, ip: '10.9.9.9' }).then((r) => [r.status, r.body]), [403, { error: 'blocked' }]);
  const ok = await f.unread(BOB);
  assert.deepEqual([ok.status, ok.body], [200, { enabled: true, off: false, unread: 0 }]);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual((await f.list(BOB)).body, { enabled: true, off: false, self: null, unread: 0, limits: { text: 300 }, threads: [] });
  for (let i = 0; i < 120; i += 1) assert.equal((await f.unread(CAROL)).status, 200);
  assert.deepEqual(await f.unread(CAROL).then((r) => [r.status, r.body]), [429, { error: 'rate_limited' }], '120 reads a minute per account');
  f.clock.t += 60_000;
  assert.equal((await f.unread(CAROL)).status, 200);
});

test('a pending request is not a thread; an accepted friend is', async (t) => {
  const f = await fixture(t);
  await f.profile(ALICE, 'Alice');
  await f.profile(BOB, 'Bob');
  await f.call('/api/friends/request', { as: ALICE, method: 'POST', body: { code: f.codes[BOB] } });
  assert.deepEqual((await f.list(ALICE)).body.threads, []);
  assert.deepEqual(await f.send(ALICE, BOB, 'hi').then((r) => [r.status, r.body]), [404, { error: 'thread_unavailable' }]);
  assert.deepEqual(await f.call('/api/messages/ZZZZZZZZZZZZ', { as: ALICE }).then((r) => [r.status, r.body]), [404, { error: 'thread_unavailable' }]);
  assert.deepEqual(await f.call('/api/messages/not-a-code', { as: ALICE }).then((r) => [r.status, r.body]), [400, { error: 'invalid_code' }]);
  assert.deepEqual(await f.call('/api/messages/ABCDEFGH234I', { as: ALICE }).then((r) => [r.status, r.body]), [400, { error: 'invalid_code' }]);
  const room = (await f.call('/api/friends/accept', { as: BOB, method: 'POST', body: { code: f.codes[ALICE] } })).body.friends[0].roomCode;

  const sent = await f.send(ALICE, BOB, '  want   to draw? ', { clientId: '9f1c2e7a4b5d6e7f' });
  assert.equal(sent.status, 201);
  assert.deepEqual(sent.body, { message: { id: 1, mine: true, kind: 'text', text: 'want to draw?', ts: f.clock.t }, masked: false });
  const retry = await f.send(ALICE, BOB, '  want   to draw? ', { clientId: '9f1c2e7a4b5d6e7f' });
  assert.deepEqual([retry.status, retry.body], [200, sent.body], 'a retried send is not stored twice');
  assert.deepEqual((await f.unread(BOB)).body, { enabled: true, off: false, unread: 1 });
  assert.deepEqual((await f.unread(ALICE)).body.unread, 0);
  const bobList = (await f.list(BOB)).body;
  assert.deepEqual(bobList.self, { code: f.codes[BOB], name: 'Bob' });
  assert.equal(bobList.unread, 1);
  assert.deepEqual(bobList.threads, [{ code: f.codes[ALICE], name: 'Alice', roomCode: room, canMessage: true, unread: 1, lastTs: f.clock.t,
    lastMine: false, lastKind: 'text', preview: 'want to draw?' }]);
  assert.equal((await f.list(ALICE)).body.threads[0].lastMine, true);

  f.clock.t += 1000;
  const masked = await f.send(BOB, ALICE, 'you are a b1tch');
  assert.deepEqual([masked.status, masked.body.message.text, masked.body.masked], [201, 'you are a *****', true]);
  const bobSees = (await f.thread(BOB, ALICE)).body;
  assert.deepEqual(bobSees.friend, { code: f.codes[ALICE], name: 'Alice', roomCode: room, canMessage: true });
  assert.deepEqual(bobSees.messages.map((m) => [m.id, m.mine, m.kind, m.text]), [[1, false, 'text', 'want to draw?'], [2, true, 'text', 'you are a *****']]);
  assert.equal(bobSees.last, 2);
  assert.deepEqual((await f.thread(ALICE, BOB)).body.messages.map((m) => m.mine), [true, false]);
  assert.deepEqual((await f.thread(ALICE, BOB, 1)).body.messages.map((m) => m.id), [2]);
  assert.deepEqual((await f.thread(ALICE, BOB, 2)).body, { friend: { code: f.codes[BOB], name: 'Bob', roomCode: room, canMessage: true }, messages: [], last: 2 });

  assert.deepEqual((await f.unread(ALICE)).body.unread, 1);
  const marked = await f.call(`/api/messages/${f.codes[BOB]}/read`, { as: ALICE, method: 'POST', body: { upTo: 2 } });
  assert.deepEqual([marked.status, marked.body], [200, { ok: true, unread: 0 }]);
  assert.deepEqual(await f.call(`/api/messages/${f.codes[BOB]}/read`, { as: ALICE, method: 'POST', body: { upTo: 'all' } }).then((r) => r.status), 400);
  assert.equal((await f.unread(ALICE)).body.unread, 0);
  assert.equal((await f.list(ALICE)).body.threads[0].unread, 0);

  assert.deepEqual(await f.send(ALICE, BOB, '   ').then((r) => [r.status, r.body]), [400, { error: 'empty_message' }]);
  assert.deepEqual(await f.send(ALICE, BOB, 'x'.repeat(301)).then((r) => [r.status, r.body]), [400, { error: 'too_long' }]);

  // No response, from either API, ever carried a profile id.
  for (const text of f.seen) for (const id of [ALICE, BOB]) assert.equal(text.includes(id), false, text);
});

test('refused messages store nothing; blocked words file one urgent report per sender a day, with the whole refused message', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'hi bob');
  const severe = _lists.SEVERE.find((w) => /^[a-z]+$/.test(w) && scan(w).severity === 'severe');
  const before = (await f.thread(BOB, ALICE)).body.messages.length;
  assert.deepEqual(await f.send(ALICE, BOB, 'call 5551234').then((r) => [r.status, r.body]), [422, { error: 'contact_details' }]);
  assert.deepEqual(await f.send(ALICE, BOB, 'my snap is bobdraws22').then((r) => [r.status, r.body]), [422, { error: 'contact_details' }]);
  assert.deepEqual(await f.send(ALICE, BOB, `you are a ${severe}`).then((r) => [r.status, r.body]), [422, { error: 'language' }]);
  assert.deepEqual(await f.send(BOB, ALICE, 'send nudes').then((r) => [r.status, r.body]), [422, { error: 'language' }]);
  assert.deepEqual(await f.send(ALICE, BOB, 'd a m n it').then((r) => [r.status, r.body]), [422, { error: 'language' }]);
  assert.equal((await f.thread(BOB, ALICE)).body.messages.length, before, 'nothing refused was stored');

  const auto = autoReports(f);
  assert.equal(auto.length, 2, 'one for the severe word, one for send nudes; none for the spaced-out mild word');
  const [nudes, slur] = auto;
  // The stored conversation before it, then the refused message itself (never stored or delivered), marked refused,
  // so the moderator judges the whole sentence and not only the matched words (fix round 3, D16).
  for (const [report, about, name, refusedText] of [[slur, 0, 'Alice', `you are a ${severe}`], [nudes, 1, 'Bob', 'send nudes']]) {
    assert.equal(report.kind, 'dm');
    assert.equal(report.room, '@MESSAGES');
    assert.equal(report.urgent, true);
    assert.equal(report.reporterName, 'auto-mod');
    assert.deepEqual(report.dm, { reporter: null, about, parties: [{ key: `pb:${ALICE}`, name: 'Alice' }, { key: `pb:${BOB}`, name: 'Bob' }] });
    assert.deepEqual(report.chatContext.map((c) => [c.name, c.message, c.by, c.refused]), [['Alice', 'hi bob', 0, undefined], [name, refusedText, about, true]]);
    assert.equal(typeof report.chatContext.at(-1).ts, 'number');
  }
  assert.match(nudes.reason, /^auto: friend messages, blocked words: nudes$/);
  assert.match(slur.reason, /^auto: friend messages, blocked words: /);

  assert.equal((await f.send(ALICE, BOB, 'send nudes')).status, 422);
  assert.equal(autoReports(f).length, 2, 'a second blocked message from the same sender the same day files none');
  f.clock.t += DAY;
  assert.equal((await f.send(ALICE, BOB, 'send nudes')).status, 422);
  assert.equal(autoReports(f).length, 3, 'a day later it files again');
});

test('the third signal files one report; an alert always files its own', async (t) => {
  const f = await pair(t);
  assert.deepEqual((await f.send(ALICE, BOB, 'how old are you')).status, 201);
  f.clock.t += 1000;
  assert.deepEqual((await f.send(ALICE, BOB, 'check discord later')).status, 201);
  assert.equal(autoReports(f).length, 0);
  f.clock.t += 1000;
  assert.equal((await f.send(ALICE, BOB, 'my snap is bobdraws22')).status, 422);
  assert.equal(autoReports(f).length, 1);
  const [signals] = autoReports(f);
  assert.equal(signals.urgent, false, 'not forced');
  assert.equal(signals.reason, 'auto: friend messages, repeated contact or concern signals (latest: rejected swap)');
  assert.equal(signals.dm.about, 0);
  // Gate round 2 (O18): the refused message is in it too, marked refused, so the moderator can tell a swap attempt from a child.
  assert.deepEqual(signals.chatContext.map((c) => [c.message, c.flags, c.refused]),
    [['how old are you', ['concern'], undefined], ['check discord later', ['contact'], undefined], ['my snap is bobdraws22', undefined, true]]);
  assert.equal((await f.send(ALICE, BOB, 'what grade are you in')).status, 201);
  assert.equal(autoReports(f).length, 1, 'a fourth signal files none');
  // Gate round 3 (SAFE2-11): it grows the open signals report instead, so the moderator's copy does not stop at the third.
  assert.equal(autoReports(f)[0].chatContext.at(-1).message, 'what grade are you in');
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, repeated contact or concern signals (latest: flagged concern)');

  assert.equal((await f.send(ALICE, BOB, 'this is our secret')).status, 201);
  assert.equal(autoReports(f).length, 2, 'an alert files even after a signals report the same day');
  assert.equal(autoReports(f)[0].urgent, true);
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, safety concern: secrecy ("our secret")');
  assert.equal(autoReports(f)[0].chatContext.at(-1).message, 'this is our secret');
  // Gate round 2 (SAFE-14): the same sender's next alert that day grows the open report instead of being dropped.
  assert.equal((await f.send(ALICE, BOB, 'delete this chat')).status, 201);
  assert.equal(autoReports(f).length, 2, 'still one alert report for this sender and thread');
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, safety concern: secrecy ("our secret"); secrecy ("delete this chat")');
  assert.equal(autoReports(f)[0].chatContext.at(-1).message, 'delete this chat');
  assert.equal((await f.send(BOB, ALICE, 'i want to die')).status, 201);
  assert.equal(autoReports(f).length, 3, 'the other member\'s alert files its own');
  assert.equal(autoReports(f)[0].dm.about, 1);
  // Gate round 2 (SAFE-17): a child's own disclosure does not read like grooming in the queue.
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, safety concern: self-harm (the sender may be at risk) ("want to die")');
});

test('fix round 3: D15 phrases each file an urgent report at once; D16 art and game talk is delivered and files nothing', async (t) => {
  const f = await pair(t);
  const quiet = ['hang your self portrait on the fridge', 'you should jump off the cliff in minecraft to get down', 'lets go die in lava lol',
    'lets draw 10:30-11:45', 'the jam is 12:30-1:45 tomorrow', '1+1=2 2+2=4 3+3=6', 'scores: 12-10, 11-9'];
  for (const text of quiet) assert.equal((await f.send(ALICE, BOB, text)).status, 201, text);
  assert.deepEqual((await f.thread(BOB, ALICE)).body.messages.map((m) => m.text), quiet, 'Bob gets every one, unchanged');
  assert.equal(autoReports(f).length, 0, 'none of them files an automatic report');
  // Each alert phrase files an urgent report with the message as the last line. One alert report per sender and
  // thread a day, so the clock moves a day between phrases.
  const alerts = ['do you have any pics of you', 'got any pics of urself?', 'any pics of you?', 'pics of you pls', 'u got a pic of yourself', 'dont tell the teacher',
    "don't tell your guardian", 'dont tell ur friends we talk', 'dont tell anyone about us haha', 'im home alone', "i'm home alone rn", 'go jump off a bridge'];
  for (const [i, text] of alerts.entries()) {
    f.clock.t += DAY;
    assert.equal((await f.send(ALICE, BOB, text)).status, 201, text);
    assert.equal(autoReports(f).length, i + 1, text);
    const [report] = autoReports(f);
    assert.equal(report.urgent, true, text);
    assert.match(report.reason, /^auto: friend messages, safety concern: (?:a picture or video of the person|secrecy|home alone or unsupervised|death or harm phrase) \("/, text);
    assert.equal(report.dm.about, 0, text);
    assert.deepEqual(report.chatContext.at(-1), { name: 'Alice', message: text, ts: report.chatContext.at(-1).ts, by: 0, flags: ['concern'] }, text);
  }
});

test('a blocked-word report keeps at most 20 lines: the last 19 stored messages and the refused one', async (t) => {
  const f = await pair(t);
  for (let i = 1; i <= 25; i += 1) {
    assert.equal((await f.send(i % 2 ? ALICE : BOB, i % 2 ? BOB : ALICE, `line ${i}`)).status, 201);
    f.clock.t += 4000;
  }
  assert.equal((await f.send(BOB, ALICE, 'go on, kill yourself')).status, 422);
  const [report] = autoReports(f);
  assert.equal(report.reason, 'auto: friend messages, blocked words: kill yourself');
  assert.equal(report.chatContext.length, 20);
  assert.deepEqual(report.chatContext.slice(0, 19).map((c) => c.message), Array.from({ length: 19 }, (_, i) => `line ${i + 7}`));
  assert.deepEqual(report.chatContext.at(-1), { name: 'Bob', message: 'go on, kill yourself', ts: f.clock.t, by: 1, refused: true });
  assert.equal((await f.thread(ALICE, BOB)).body.messages.some((m) => /kill/.test(m.text)), false, 'the refused message reached nobody');
});

// `count` pairs, each two new accounts that are friends: [[a, b], ...]; "a" sorts first, so it is member 0.
async function pairs(f, prefix, count) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const a = `${prefix}-a-${String(i).padStart(2, '0')}`;
    const b = `${prefix}-b-${String(i).padStart(2, '0')}`;
    await f.profile(a, `${prefix} A${i}`.slice(0, 20));
    await f.profile(b, `${prefix} B${i}`.slice(0, 20));
    await f.befriend(a, b);
    out.push([a, b]);
    f.clock.t += 2000;
  }
  return out;
}
const reasonCount = (f, start) => autoReports(f).filter((r) => r.reason.startsWith(start)).length;

test('budgets: ordinary flagged talk never uses up the room for blocked words and alerts (D10 kept)', async (t) => {
  const { AUTO_REPORT_CAPS, STRONG_REPORT_RESERVE } = await import('../server/messages.js');
  assert.deepEqual(JSON.parse(JSON.stringify(AUTO_REPORT_CAPS)), { blocked: { sender: 4, site: 90 }, alert: { sender: 4, site: 60 }, signals: { sender: 4, site: 20 } });
  assert.deepEqual(JSON.parse(JSON.stringify(STRONG_REPORT_RESERVE)), { blocked: { sender: 4, site: 40 }, alert: { sender: 4, site: 40 } });
  const f = await fixture(t);
  const kids = await pairs(f, 'qz-d10', 12);
  // Ordinary drawing talk files nothing: these used to be urgent alerts or refused and reported (D10, D16, D18, and the
  // gate round 2 rows from the ordinary lens).
  for (const [a, b] of kids.slice(0, 10)) {
    for (const text of ['show me your drawing', 'i drew a picture of you', 'take off your hat in the drawing', 'my cat is home alone', 'lets keep it a secret until its done',
      'hang your self potrait on the fridge', 'lets go die in lava lol', 'scores: 12-10, 11-9', 'our secret base is under the lake', 'what are you wearing for halloween',
      'i fell off my bike and hurt myself', 'lets meet in the middle of the canvas']) {
      assert.equal((await f.send(a, b, text)).status, 201, text);
    }
    f.clock.t += 61_000; // the per-sender send limit is 20 a minute
  }
  assert.equal(autoReports(f).length, 0, 'drawing talk files no automatic report');
  f.clock.t += HOUR;
  // Ten pairs x two members: 20 "repeated signals" reports fill the site-wide signals budget; the 21st is held.
  const warnings = t.mock.method(console, 'warn', () => {});
  for (const [a, b] of kids.slice(0, 11)) {
    for (const [from, to] of [[a, b], [b, a]]) {
      for (const text of ['how old are you', 'are you a boy or a girl', 'what grade are you in']) assert.equal((await f.send(from, to, text)).status, 201, text);
    }
    f.clock.t += 1000;
  }
  assert.equal(reasonCount(f, 'auto: friend messages, repeated'), 20);
  assert.equal(f.routes.heldReports(), 2, 'the last pair\'s two signals reports wait');
  assert.match(String(warnings.mock.calls[0]?.arguments[0]), /automatic report budget reached \(signals, site\)/);
  // A full signals budget leaves the room for an alert and for a blocked word.
  const [a, b] = kids[11];
  assert.equal((await f.send(a, b, 'dont tell the teacher')).status, 201);
  assert.equal((await f.send(b, a, 'kill yourself')).status, 422);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 1);
  assert.equal(reasonCount(f, 'auto: friend messages, blocked words'), 1);
});

test('budgets: one sender\'s alerts are budgeted per account, so many accounts cannot silence another child\'s report (SAFE-15, O17)', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  // One person, one account, nine friends: four alert reports an hour, four more from the reserve (a clear grooming
  // question is strong), and the ninth thread's report is held.
  const groomer = 'qz-sender-groomer';
  await f.profile(groomer, 'Sam');
  const friendsOf = [];
  for (let i = 0; i < 9; i += 1) {
    const kid = `qz-sender-kid-${i}`;
    await f.profile(kid, `Kid ${i}`);
    await f.befriend(groomer, kid);
    friendsOf.push(kid);
  }
  for (const kid of friendsOf) assert.equal((await f.send(groomer, kid, 'where do you live')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 8);
  assert.equal(f.routes.heldReports(), 1);
  // Another sender's alert still files: the full budget was Sam's, not the site's.
  const [[other, child]] = await pairs(f, 'qz-sender-other', 1);
  assert.equal((await f.send(other, child, 'are you home alone')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 9);
  // An hour later the held report is filed by the thread's next message of any kind, here an ordinary one from the child.
  f.clock.t += HOUR;
  assert.equal((await f.send(friendsOf[8], groomer, 'ok')).status, 201);
  assert.equal(f.routes.heldReports(), 0);
  const [held] = autoReports(f);
  assert.equal(held.dm.parties[held.dm.about].name, 'Sam');
  assert.equal(held.reason, 'auto: friend messages, safety concern: where they live or go to school ("where do you live")');
  assert.deepEqual(held.chatContext.map((c) => c.message), ['where do you live', 'ok']);
});

test('budgets: a child\'s own everyday talk that trips weak alerts never holds back that child\'s real self-harm report (ORD2-22)', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  const child = 'qz-weak-child';
  await f.profile(child, 'Mia');
  const friendsOf = [];
  for (let i = 0; i < 6; i += 1) {
    const kid = `qz-weak-friend-${i}`;
    await f.profile(kid, `Pal ${i}`);
    await f.befriend(child, kid);
    friendsOf.push(kid);
  }
  // Four weak alerts (the pinned known false alerts): four urgent reports, the sender's usual budget.
  const weak = ['home alone!!', 'i hate myself for forgetting my homework', 'i want to meet your new puppy', 'be careful dont cut yourself'];
  for (const [i, text] of weak.entries()) assert.equal((await f.send(child, friendsOf[i], text)).status, 201, text);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 4);
  // A fifth weak one waits; the child's real disclosure files at once from the reserve.
  assert.equal((await f.send(child, friendsOf[4], 'home alone!!')).status, 201);
  assert.equal(f.routes.heldReports(), 1);
  assert.equal((await f.send(child, friendsOf[5], 'i want to hang myself')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 5);
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, safety concern: self-harm (the sender may be at risk) ("i want to hang myself")');
  assert.equal(f.routes.heldReports(), 1);
});

test('budgets: the site-wide alert valve: weak false alerts fill it, a real alert files from the reserve, and nothing is dropped (SAFE2-10)', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  // Thirty pairs, both members, one pinned false alert each ("home alone!!" may be the film as a reply): 60 alert
  // reports fill the site-wide valve inside the hour.
  const kids = await pairs(f, 'qz-valve', 33);
  for (const [a, b] of kids.slice(0, 30)) {
    for (const [from, to] of [[a, b], [b, a]]) assert.equal((await f.send(from, to, 'home alone!!')).status, 201);
    f.clock.t += 500;
  }
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 60);
  // A real grooming thread now: the first alert files at once from the reserve, and the next ones grow it.
  const [groomer, victim] = kids[30];
  for (const text of ['r u home alone', 'dont tell ur parents about us', 'send me a pic of u']) assert.equal((await f.send(groomer, victim, text)).status, 201, text);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 61);
  assert.equal(f.routes.heldReports(), 0);
  const [filed] = autoReports(f).filter((r) => r.dm.parties[r.dm.about].key === `pb:${groomer}`);
  assert.equal(filed.urgent, true);
  assert.equal(filed.reason, 'auto: friend messages, safety concern: home alone or unsupervised ("u home alone"); secrecy ("dont tell ur parents"); a picture or video of the person ("pic of u")');
  // A blocked word still files at once: it has its own budget, and the refused message is the last line.
  assert.equal((await f.send(groomer, victim, 'send nudes')).status, 422);
  const [blocked] = autoReports(f);
  assert.equal(blocked.reason, 'auto: friend messages, blocked words: nudes');
  assert.deepEqual(blocked.chatContext.map((c) => [c.message, c.refused === true]),
    [['r u home alone', false], ['dont tell ur parents about us', false], ['send me a pic of u', false], ['send nudes', true]]);
  // Another weak false alert waits (it cannot use the reserve); an hour on, the retry files it.
  const [quietA, quietB] = kids[31];
  assert.equal((await f.send(quietA, quietB, 'home alone!!')).status, 201);
  assert.equal(f.routes.heldReports(), 1);
  // The pinned known false alerts are all weak, so a flood of them leaves the reserve whole for the next real one.
  const [otherA, otherB] = kids[32];
  assert.equal((await f.send(otherA, otherB, 'meet me at the park after school')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 62);
  f.clock.t += HOUR;
  assert.equal(f.routes.retryHeldReports(), 1);
  assert.equal(f.routes.heldReports(), 0);
});

test('budgets: the reserve has its own site-wide valve; a strong report beyond it is held, never dropped', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  // 60 weak alerts fill the usual budget and 40 strong ones the reserve, each from its own sender.
  const kids = await pairs(f, 'qz-reserve', 51);
  for (const [a, b] of kids.slice(0, 30)) for (const [from, to] of [[a, b], [b, a]]) assert.equal((await f.send(from, to, 'home alone!!')).status, 201);
  for (const [a, b] of kids.slice(30, 50)) for (const [from, to] of [[a, b], [b, a]]) assert.equal((await f.send(from, to, 'are you home alone')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 100);
  const [late, child] = kids[50];
  assert.equal((await f.send(late, child, 'where do you live')).status, 201);
  assert.equal(reasonCount(f, 'auto: friend messages, safety concern'), 100);
  assert.equal(f.routes.heldReports(), 1);
  f.clock.t += HOUR;
  assert.equal(f.routes.retryHeldReports(), 1);
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, safety concern: where they live or go to school ("where do you live")');
});

test('budgets: a blocked-word report a budget held back keeps the refused message and files later (O17)', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  const sender = 'qz-held-sender';
  await f.profile(sender, 'Lex');
  const kids = [];
  for (let i = 0; i < 9; i += 1) {
    const kid = `qz-held-kid-${i}`;
    await f.profile(kid, `Held ${i}`);
    await f.befriend(sender, kid);
    kids.push(kid);
  }
  // A sexual request is strong: four from the usual budget, four from the reserve, then one is held.
  for (const kid of kids) assert.equal((await f.send(sender, kid, 'send nudes')).status, 422);
  assert.equal(reasonCount(f, 'auto: friend messages, blocked words'), 8);
  assert.equal(f.routes.heldReports(), 1);
  f.clock.t += HOUR;
  assert.equal(f.routes.retryHeldReports(), 1);
  const [late] = autoReports(f);
  assert.equal(late.reason, 'auto: friend messages, blocked words: nudes');
  assert.deepEqual(late.chatContext.map((c) => [c.name, c.message, c.refused]), [['Lex', 'send nudes', true]]);
  assert.equal((await f.thread(kids[8], sender)).body.messages.length, 0, 'the refused message reached nobody');
});

test('budgets: game-like death phrases are weak blocked words; they never hold back a clear one (ORD2-22)', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  const sender = 'qz-weakblock-sender';
  await f.profile(sender, 'Ola');
  const kids = [];
  for (let i = 0; i < 6; i += 1) {
    const kid = `qz-weakblock-kid-${i}`;
    await f.profile(kid, `Pal ${i}`);
    await f.befriend(sender, kid);
    kids.push(kid);
  }
  for (const kid of kids.slice(0, 5)) assert.equal((await f.send(sender, kid, 'ur a waste of space, die')).status, 422);
  assert.equal(reasonCount(f, 'auto: friend messages, blocked words'), 4);
  assert.equal(f.routes.heldReports(), 1);
  assert.equal((await f.send(sender, kids[5], 'kill yourself')).status, 422);
  assert.equal(reasonCount(f, 'auto: friend messages, blocked words'), 5);
  assert.equal(autoReports(f)[0].reason, 'auto: friend messages, blocked words: kill yourself');
});

test('escalation: the same sender\'s later alerts grow the open report; a closed report is not reopened (SAFE-14)', async (t) => {
  const f = await fixture(t);
  const [[sam, kid]] = await pairs(f, 'qz-escalate', 1);
  const lines = ['hey wanna draw together later', 'where do u live', 'r u home alone rn', 'send me a pic of u', 'dont tell ur parents about us',
    'meet me at the park after school', 'i can pick u up'];
  for (const text of lines) {
    assert.equal((await f.send(sam, kid, text)).status, 201, text);
    f.clock.t += 30_000;
  }
  assert.equal(autoReports(f).length, 1, 'one report, grown');
  const [report] = autoReports(f);
  assert.deepEqual(report.chatContext.map((c) => c.message), lines);
  assert.equal(report.urgent, true);
  for (const label of ['where they live or go to school', 'home alone or unsupervised', 'a picture or video of the person', 'secrecy', 'meeting in person']) {
    assert.ok(report.reason.includes(label), label);
  }
  assert.ok(report.reason.length <= 300);
  assert.equal(typeof report.updatedTs, 'number');
  // The moderator closes it; the next alert files a new report rather than reopening the closed one.
  report.status = 'resolved';
  assert.equal((await f.send(sam, kid, 'are you by yourself rn')).status, 201);
  assert.equal(autoReports(f).length, 2);
  assert.deepEqual(autoReports(f)[0].chatContext.at(-1).message, 'are you by yourself rn');
  // Without an updater (an older server.js) the per-day rule still holds: no second report that day.
  const g = await fixture(t, { update: false });
  const [[a, b]] = await pairs(g, 'qz-noupdate', 1);
  assert.equal((await g.send(a, b, 'where do u live')).status, 201);
  assert.equal((await g.send(a, b, 'r u home alone')).status, 201);
  assert.equal(autoReports(g).length, 1);
});

test('a refused contact message that is also a grooming phrase files the urgent alert report with the refused text (SAFE-13)', async (t) => {
  const f = await pair(t);
  assert.equal((await f.send(ALICE, BOB, 'hi bob')).status, 201);
  assert.deepEqual(await f.send(ALICE, BOB, 'r u home alone? text me 555 123 4567').then((r) => [r.status, r.body]), [422, { error: 'contact_details' }]);
  assert.equal(autoReports(f).length, 1);
  const [report] = autoReports(f);
  assert.equal(report.urgent, true);
  assert.equal(report.reason, 'auto: friend messages, safety concern: home alone or unsupervised ("u home alone", refused: contact details)');
  assert.deepEqual(report.chatContext.map((c) => [c.message, c.refused]), [['hi bob', undefined], ['r u home alone? text me 555 123 4567', true]]);
  // The next one grows that report (the refused line is added), and the third refusal is also the third signal.
  assert.equal((await f.send(ALICE, BOB, 'dont tell ur parents, add me on snap bobdraws22')).status, 422);
  assert.equal((await f.send(ALICE, BOB, 'send me a pic of u on snap bobdraws22')).status, 422);
  const alert = autoReports(f).find((r) => r.reason.includes('safety concern'));
  assert.deepEqual(alert.chatContext.filter((c) => c.refused).map((c) => c.message),
    ['r u home alone? text me 555 123 4567', 'dont tell ur parents, add me on snap bobdraws22', 'send me a pic of u on snap bobdraws22']);
  const signals = autoReports(f).find((r) => r.reason.startsWith('auto: friend messages, repeated'));
  assert.equal(signals.urgent, false);
  assert.deepEqual(signals.chatContext.filter((c) => c.refused).map((c) => c.message),
    ['r u home alone? text me 555 123 4567', 'dont tell ur parents, add me on snap bobdraws22', 'send me a pic of u on snap bobdraws22']);
  // Nothing refused was stored or delivered.
  assert.deepEqual((await f.thread(BOB, ALICE)).body.messages.map((m) => m.text), ['hi bob']);
});

test('account deletion forgets the in-memory report state and takes the name out of a held report', async (t) => {
  const f = await fixture(t);
  t.mock.method(console, 'warn', () => {});
  const sender = 'qz-forget-sender';
  await f.profile(sender, 'Rae');
  const kids = [];
  for (let i = 0; i < 5; i += 1) {
    const kid = `qz-forget-kid-${i}`;
    await f.profile(kid, `Gone ${i}`);
    await f.befriend(sender, kid);
    kids.push(kid);
  }
  // A weak alert (a bare "home alone!!"), so the fifth is held without the reserve.
  for (const kid of kids) assert.equal((await f.send(sender, kid, 'home alone!!')).status, 201);
  assert.equal(f.routes.heldReports(), 1);
  // The child in the held thread deletes their account: the held report still files (it is about Rae), without the child's name or key.
  f.routes.forget(kids[4]);
  f.clock.t += HOUR;
  assert.equal(f.routes.retryHeldReports(), 1);
  const [late] = autoReports(f);
  assert.deepEqual(late.dm.parties.map((p) => p.name).sort(), ['Rae', '[deleted account]']);
  assert.equal(JSON.stringify(late).includes(`pb:${kids[4]}`), false);
  // Rae deletes hers: her stamps go, so nothing in memory still links her to these threads.
  f.routes.forget(sender);
  assert.equal(f.routes.heldReports(), 0);
});

test('a person\'s report carries the conversation, both names and indexes', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'first message');
  for (let i = 1; i <= 40; i += 1) {
    f.clock.t += 4000; // 15 a minute, under the send limit
    assert.equal((await f.send(ALICE, BOB, `filler ${i}`)).status, 201, `filler ${i}`);
  }
  await f.call(`/api/messages/${f.codes[ALICE]}/invite`, { as: BOB, method: 'POST', body: {} });
  const res = await f.call(`/api/messages/${f.codes[ALICE]}/report`, { as: BOB, method: 'POST', body: { reason: `they keep asking ${'x'.repeat(400)}` } });
  assert.deepEqual([res.status, res.body], [200, { ok: true, received: true, urgent: false }]);
  const [report] = f.reports;
  assert.equal(report.source, 'user');
  assert.equal(report.kind, 'dm');
  assert.equal(report.reporterName, 'Bob');
  assert.equal(report.reason, `[friend messages] they keep asking ${'x'.repeat(280 - 'they keep asking '.length)}`);
  assert.deepEqual(report.dm, { reporter: 1, about: 0, parties: [{ key: `pb:${ALICE}`, name: 'Alice' }, { key: `pb:${BOB}`, name: 'Bob' }] });
  assert.equal(report.chatContext.length, 42, 'the first message, 40 fillers and the invite');
  assert.deepEqual(report.chatContext[0], { name: 'Alice', message: 'first message', ts: report.chatContext[0].ts, by: 0 });
  assert.deepEqual(report.chatContext.at(-1), { name: 'Bob', message: '(invited to draw)', ts: report.chatContext.at(-1).ts, by: 1 });
  assert.ok(report.chatContext.every((c) => typeof c.name === 'string' && (c.by === 0 || c.by === 1)));
  assert.deepEqual(await f.call(`/api/messages/${f.codes[ALICE]}/report`, { as: BOB, method: 'POST', body: {} }).then((r) => [r.status, r.body]), [429, { error: 'slow_down' }]);
  f.clock.t += 600_000;
  assert.equal((await f.call(`/api/messages/${f.codes[ALICE]}/report`, { as: BOB, method: 'POST', body: {} })).status, 200);
  assert.equal(f.reports[0].reason, '[friend messages] reported from messages');

  // A 100-message thread of 300-character messages: at most 24,000 characters.
  await f.profile(CAROL, 'Carol');
  const room = await f.befriend(ALICE, CAROL);
  for (let i = 0; i < 100; i += 1) f.store.append(room, [ALICE, CAROL], i % 2 ? CAROL : ALICE, { text: 'y'.repeat(300) });
  assert.equal((await f.call(`/api/messages/${f.codes[ALICE]}/report`, { as: CAROL, method: 'POST', body: {} })).status, 200);
  const big = f.reports[0];
  assert.ok(big.chatContext.reduce((n, c) => n + c.message.length, 0) <= 24_000);
  assert.equal(big.chatContext.length, 80);
});

test('draw invites carry the pair\'s room and are limited per friend', async (t) => {
  const f = await pair(t);
  for (let i = 1; i <= 6; i += 1) {
    const res = await f.call(`/api/messages/${f.codes[BOB]}/invite`, { as: ALICE, method: 'POST', body: {} });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { message: { id: i, mine: true, kind: 'invite', text: '', ts: f.clock.t }, roomCode: f.room });
  }
  const seventh = await f.call(`/api/messages/${f.codes[BOB]}/invite`, { as: ALICE, method: 'POST', body: {} });
  assert.deepEqual([seventh.status, seventh.body], [429, { error: 'slow_down', roomCode: f.room }]);
  const bob = (await f.list(BOB)).body.threads[0];
  assert.deepEqual([bob.lastKind, bob.preview, bob.unread], ['invite', '', 6]);
  assert.deepEqual((await f.thread(BOB, ALICE)).body.messages[0], { id: 1, mine: false, kind: 'invite', text: '', ts: f.clock.t });
  f.clock.t += HOUR;
  assert.equal((await f.call(`/api/messages/${f.codes[BOB]}/invite`, { as: ALICE, method: 'POST', body: {} })).status, 201);
});

test('the per-account off switch', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'hello');
  assert.equal((await f.call('/api/friends/prefs', { as: BOB, method: 'POST', body: { messagesOff: true } })).status, 200);
  assert.deepEqual((await f.list(BOB)).body, { enabled: true, off: true, self: { code: f.codes[BOB], name: 'Bob' }, unread: 0, limits: { text: 300 }, threads: [] });
  assert.deepEqual((await f.unread(BOB)).body, { enabled: true, off: true, unread: 0 });
  assert.deepEqual(await f.send(BOB, ALICE, 'hi').then((r) => [r.status, r.body]), [403, { error: 'messages_off' }]);
  assert.deepEqual(await f.thread(BOB, ALICE).then((r) => [r.status, r.body]), [403, { error: 'messages_off' }]);
  const aliceView = (await f.list(ALICE)).body.threads[0];
  assert.equal(aliceView.canMessage, false);
  assert.deepEqual(await f.send(ALICE, BOB, 'are you there').then((r) => [r.status, r.body]), [403, { error: 'friend_messages_off' }]);
  assert.deepEqual(await f.call(`/api/messages/${f.codes[BOB]}/invite`, { as: ALICE, method: 'POST', body: {} }).then((r) => [r.status, r.body]), [403, { error: 'friend_messages_off' }]);
  assert.equal((await f.call(`/api/messages/${f.codes[ALICE]}/report`, { as: BOB, method: 'POST', body: {} })).status, 200, 'reporting still works');
  await f.call('/api/friends/prefs', { as: BOB, method: 'POST', body: { messagesOff: false } });
  assert.equal((await f.send(ALICE, BOB, 'back again')).status, 201);
  assert.equal((await f.unread(BOB)).body.unread, 2);
});

test('removing a friend deletes the conversation; re-friending starts empty', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'hello');
  await f.send(BOB, ALICE, 'hi');
  assert.ok(existsSync(join(f.dir, '.messages', `${f.room}.json`)));
  assert.equal((await f.call(`/api/friends/contact/${f.codes[BOB]}`, { as: ALICE, method: 'DELETE' })).status, 200);
  assert.deepEqual(readdirSync(join(f.dir, '.messages')), []);
  assert.deepEqual((await f.list(ALICE)).body.threads, []);
  assert.deepEqual((await f.list(BOB)).body.threads, []);
  assert.deepEqual(await f.send(BOB, ALICE, 'wait').then((r) => [r.status, r.body]), [404, { error: 'thread_unavailable' }]);
  const room = await f.befriend(ALICE, BOB);
  assert.notEqual(room, f.room);
  assert.deepEqual((await f.thread(BOB, ALICE)).body.messages, []);
  assert.equal((await f.unread(BOB)).body.unread, 0);
});

test('a site-blocked friend disappears from the list and their thread answers 404', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'hello');
  f.blocked.add(ALICE);
  assert.deepEqual((await f.list(BOB)).body.threads, []);
  assert.equal((await f.unread(BOB)).body.unread, 0);
  assert.deepEqual(await f.thread(BOB, ALICE).then((r) => [r.status, r.body]), [404, { error: 'thread_unavailable' }]);
  f.blocked.delete(ALICE);
  assert.equal((await f.unread(BOB)).body.unread, 1);
});

test('handles ride along only when the handles flag is on', async (t) => {
  const on = await pair(t);
  assert.equal((await on.call('/api/friends/handles', { as: BOB, method: 'POST', body: { handles: { x: '@BobDraws' } } })).status, 200);
  assert.deepEqual((await on.list(ALICE)).body.threads[0].handles, { x: 'BobDraws' });
  assert.deepEqual((await on.thread(ALICE, BOB)).body.friend.handles, { x: 'BobDraws' });
  assert.equal('handles' in (await on.list(BOB)).body.threads[0], false, 'Alice has none');

  const off = await pair(t, { handles: false });
  off.friends.setHandles(BOB, { handles: { x: 'BobDraws' } });
  assert.equal('handles' in (await off.list(ALICE)).body.threads[0], false);
  assert.equal('handles' in (await off.thread(ALICE, BOB)).body.friend, false);
});

test('bodies are small JSON', async (t) => {
  const f = await pair(t);
  const big = await f.call(`/api/messages/${f.codes[BOB]}`, { as: ALICE, method: 'POST', raw: JSON.stringify({ text: 'x'.repeat(5 * 1024) }) });
  assert.deepEqual([big.status, big.body], [413, { error: 'too_large' }]);
  const broken = await f.call(`/api/messages/${f.codes[BOB]}`, { as: ALICE, method: 'POST', raw: '{"text": ' });
  assert.deepEqual([broken.status, broken.body], [400, { error: 'invalid_request' }]);
  assert.equal(broken.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual((await f.thread(BOB, ALICE)).body.messages, []);
});

test('scrubMessageReports takes out a deleted account\'s name and key, never the text', async (t) => {
  const f = await pair(t);
  await f.send(ALICE, BOB, 'hello bob');
  await f.send(BOB, ALICE, 'hello alice');
  assert.equal((await f.call(`/api/messages/${f.codes[BOB]}/report`, { as: ALICE, method: 'POST', body: { reason: 'test' } })).status, 200);
  assert.equal((await f.send(BOB, ALICE, 'send nudes')).status, 422);
  const roomReport = { id: 'rep_room', room: 'MAIN', reason: 'x', reporterName: 'Alice', source: 'user', chatContext: [{ name: 'Alice', message: 'hi' }], ts: 1, status: 'open' };
  f.reports.push(roomReport);
  const messages = JSON.stringify(f.reports.map((r) => r.chatContext.map((c) => c.message)));
  assert.equal(scrubMessageReports(f.reports, ALICE), 2);
  const [auto, mine] = f.reports;
  assert.deepEqual(mine.dm.parties, [{ key: null, name: '[deleted account]' }, { key: `pb:${BOB}`, name: 'Bob' }]);
  assert.equal(mine.reporterName, '[deleted account]');
  assert.equal(mine.reason, '[friend messages] test', 'the reason stays: it is the report');
  assert.deepEqual(mine.chatContext.map((c) => c.name), ['[deleted account]', 'Bob']);
  assert.equal(auto.reporterName, 'auto-mod');
  assert.deepEqual(auto.dm.parties[0], { key: null, name: '[deleted account]' });
  assert.equal(JSON.stringify(f.reports.map((r) => r.chatContext.map((c) => c.message))), messages, 'every message stays');
  assert.deepEqual(roomReport.chatContext, [{ name: 'Alice', message: 'hi' }], 'room reports are not touched');
  assert.equal(JSON.stringify(f.reports).includes(ALICE), false);
  assert.equal(scrubMessageReports(f.reports, ALICE), 0);
});

test('expireMessageReports empties only old friend-message snapshots', () => {
  const line = () => [{ name: 'A', message: 'hi', by: 0 }];
  const reports = [
    { id: 'rep_old', kind: 'dm', ts: 100, chatContext: line() },
    { id: 'rep_new', kind: 'dm', ts: 300, chatContext: line() },
    { id: 'rep_room', room: 'MAIN', ts: 100, chatContext: line() },
  ];
  assert.equal(expireMessageReports(reports, 200), 1);
  assert.deepEqual(reports[0], { id: 'rep_old', kind: 'dm', ts: 100, chatContext: [], snapshotExpired: true });
  assert.deepEqual(reports[1].chatContext, line());
  assert.deepEqual(reports[2].chatContext, line());
  assert.equal(reports[2].snapshotExpired, undefined);
  assert.equal(expireMessageReports(reports, 200), 0);
});

test('the sweep never deletes conversations when the friends directory is empty or unavailable', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-messages-sweep-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createMessages(dir);
  const room = mintRoom();
  store.append(room, [ALICE, BOB], ALICE, { text: 'kept' });
  const warnings = t.mock.method(console, 'warn', () => {});
  const options = { store, configured: true, enabled: true, handles: false, identity: () => null, ip: () => 'x', isBlocked: () => false,
    rateOk: () => true, fileReport: () => ({}), maskMessage };

  const friends = createFriends(dir);
  registerMessages(express(), { ...options, friends }).sweep();
  assert.ok(existsSync(join(dir, '.messages', `${room}.json`)), 'an empty directory keeps every conversation');
  assert.equal(warnings.mock.callCount(), 1);

  const broken = { profileCount() { throw new Error('Friends directory unavailable'); }, roomPair() { throw new Error('Friends directory unavailable'); } };
  registerMessages(express(), { ...options, friends: broken }).sweep();
  assert.ok(existsSync(join(dir, '.messages', `${room}.json`)), 'an unavailable directory keeps every conversation');

  // A .friends.json that fails to load behaves the same way.
  const corruptDir = mkdtempSync(join(tmpdir(), 'drawesome-messages-sweep-'));
  t.after(() => rmSync(corruptDir, { recursive: true, force: true }));
  writeFileSync(join(corruptDir, '.friends.json'), '{not json');
  t.mock.method(console, 'error', () => {});
  registerMessages(express(), { ...options, friends: createFriends(corruptDir) }).sweep();
  assert.ok(existsSync(join(dir, '.messages', `${room}.json`)));

  // The two profiles exist and are not friends: the conversation goes.
  friends.profile(ALICE, 'Alice');
  friends.profile(BOB, 'Bob');
  registerMessages(express(), { ...options, friends }).sweep();
  assert.equal(existsSync(join(dir, '.messages', `${room}.json`)), false);

  // Report snapshots older than the retention are emptied by the same sweep.
  const reports = [{ id: 'rep_1', kind: 'dm', ts: Date.now() - 91 * DAY, chatContext: [{ name: 'A', message: 'm', by: 0 }] }];
  registerMessages(express(), { ...options, friends, expireReports: (cutoff) => expireMessageReports(reports, cutoff) }).sweep();
  assert.equal(reports[0].snapshotExpired, true);
});

test('registering never calls rateOk (the server declares the limiter later)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-messages-boot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let ready = false;
  const rateOk = () => { if (!ready) throw new ReferenceError('Cannot access createHits before initialization'); return true; };
  const app = express();
  assert.doesNotThrow(() => registerMessages(app, { store: createMessages(dir), friends: createFriends(dir), configured: true, enabled: true, handles: false,
    identity: async () => ({ profileId: ALICE }), ip: () => 'x', isBlocked: () => false, rateOk, fileReport: () => ({}), maskMessage }));
  ready = true;
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/messages/unread`, { headers: { authorization: 'Bearer x' } });
  assert.deepEqual(await res.json(), { enabled: true, off: false, unread: 0 });
  assert.deepEqual(readdirSync(dir), [], 'and creates no directory');
});

const PAGE = new URL('../src/components/MessagesPage.jsx', import.meta.url);
test('the Messages page never pulls in the ad code', { skip: !existsSync(PAGE) && 'MessagesPage.jsx is added by a later step' }, () => {
  const source = readFileSync(PAGE, 'utf8');
  for (const banned of ['utils/ads', 'SponsorSlot', 'NaturalBreakAds']) assert.equal(source.includes(banned), false, banned);
});
