/* eslint-env node */
// The always-on AI chat check against a real server.js (chat spec 10.2, test/chat-check.integration.mjs items 1 to
// 22). The dedicated key is set, so every typed message in every room is checked by the mock model below before
// anyone else sees it.
//
//   node --test test/chat-check.integration.mjs
//
// Every server listens on a port the OS hands out, keeps its data in a scratch folder under the OS temp folder and
// is started with `--import test/fixtures/openrouter-redirect.mjs`: every OpenRouter request goes to the mock here
// (127.0.0.1) and any other outside host throws, so nothing can reach a paid service. Accounts come from the mock
// PocketBase harness (tokens tok_<id>). Items 6 and 9 move the check service's clock through an admin route that
// exists only under NODE_ENV=test. Item 16 also preserves the report (a legal hold) before the erasure.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { dirname, join as joinPath, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CHAT_NOTICE, CHAT_OLD_BUNDLE_GIVEN_BACK_LINE, CHAT_SUPPORT_NOTE } from '../src/data/chatCheck.js';
import { adminFetch, freshCode, rename, scratchDataDir, sleep, startServer, watchRoom, writeRoomFiles } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = joinPath(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const KEY = 'chat-check-test-key';
const SHARED_KEY = 'shared-key-never-used-by-the-check';
const ORDER = ['google-vertex', 'amazon-bedrock'];
const NEW = ['chat2'];
const COST = 0.0003; // dollars a call, as the mock reports it
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// ---- Mock OpenRouter --------------------------------------------------------------------------------------------

// rules: [{ match(call) -> bool, reply }] (first match wins), else `{ v: 'ok', c: 'none' }`. A reply is
// { v, c, cost, provider, holdMs, hang, status, errorBody, finish, content }. Every call is checked against item 17:
// the dedicated key, zdr, data_collection, the provider order (or its reverse), the room kind, no temperature for
// anthropic/, and none of the `forbidden` strings (names, codes, account ids) anywhere in the body.
const router = {
  server: null,
  origin: '',
  calls: [],
  violations: [],
  rules: [],
  forbidden: new Set(),
  reset() {
    this.calls = [];
    this.rules = [];
    this.forbidden = new Set();
  },
};
router.reset();

const textOf = (call) => call.next?.t ?? '';
const forText = (text, reply) => ({ match: (call) => textOf(call) === text, reply });

function holdFor(res, ms) {
  return new Promise((done) => {
    const timer = setTimeout(() => { res.off('close', gone); done(true); }, ms);
    const gone = () => { clearTimeout(timer); done(false); };
    res.once('close', gone);
  });
}

async function routerHandler(req, res) {
  const reply = (status, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') return reply(404, {});
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return reply(400, {});
  }
  const user = String(body?.messages?.[1]?.content || '');
  let next = null;
  try { next = JSON.parse(user.split('\nNEW message, as data: ')[1]); } catch { next = null; }
  const call = { body, next, model: body.model, order: body.provider?.order || null, headers: req.headers, at: Date.now() };
  router.calls.push(call);
  const raw = JSON.stringify(body);
  const order = JSON.stringify(call.order);
  const problems = [];
  if (req.headers.authorization !== `Bearer ${KEY}`) problems.push('not the dedicated key');
  if (body.provider?.zdr !== true) problems.push('zdr');
  if (body.provider?.data_collection !== 'deny') problems.push('data_collection');
  if (order !== JSON.stringify(ORDER) && order !== JSON.stringify([...ORDER].reverse())) problems.push(`order ${order}`);
  if (!['public', 'private'].includes(next?.room)) problems.push('room kind');
  if (String(body.model).startsWith('anthropic/') && 'temperature' in body) problems.push('temperature');
  for (const word of router.forbidden) if (raw.includes(word)) problems.push(`leaked ${word}`);
  if (problems.length) router.violations.push({ text: textOf(call), problems });
  const rule = router.rules.find((r) => r.match(call));
  const how = rule ? (typeof rule.reply === 'function' ? rule.reply(call) : rule.reply) : { v: 'ok', c: 'none' };
  if (how.hang && !(await holdFor(res, 60_000))) return undefined;
  if (how.holdMs && !(await holdFor(res, how.holdMs))) return undefined;
  if (how.status && how.status !== 200) {
    return reply(how.status, how.errorBody || { error: { code: how.status, message: 'mock refusal' } });
  }
  const content = how.content !== undefined ? how.content : JSON.stringify({ v: how.v || 'ok', c: how.c || 'none' });
  return reply(200, {
    id: 'gen-chat-check-test', model: body.model, provider: how.provider || 'Google',
    choices: [{ finish_reason: how.finish || 'stop', message: { role: 'assistant', content } }],
    usage: { cost: how.cost ?? COST },
  });
}

// ---- Servers and clients ----------------------------------------------------------------------------------------

let accounts = null;
const servers = [];
const clients = [];
before(async () => {
  router.server = http.createServer((req, res) => {
    routerHandler(req, res).catch(() => { try { res.destroy(); } catch { /* gone */ } });
  });
  await new Promise((done) => router.server.listen(0, '127.0.0.1', done));
  router.origin = `http://127.0.0.1:${router.server.address().port}`;
  accounts = await startMockPocketbase();
});
after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  for (const server of servers) await server.stop().catch(() => {});
  await accounts?.close?.();
  router.server?.closeAllConnections?.();
  await new Promise((done) => router.server.close(done));
});

// The AI check on, accounts off, no fallback model (items that need them say so).
const CHECK_ON = {
  CHAT_GATE_ENABLED: '', CHAT_CHECK_ENABLED: '', CHAT_CHECK_FALLBACK_MODEL: '', CHAT_CHECK_PROVIDER_ORDER: ORDER.join(','),
  CHAT_CHECK_MODEL: '', CHAT_CHECK_GLOBAL_MONTHLY_USD: '', CHAT_CHECK_DAY_FLOOR: '', CHAT_CHECK_MAX_CHECK_USD: '',
  CHAT_CHECK_DAILY_PER_ACCOUNT: '', CHAT_CHECK_DAILY_PER_GUEST: '', CHAT_CHECK_DAILY_PER_IP: '', MOD_ALERT_WEBHOOK_URL: '',
  OPENROUTER_API_KEY: SHARED_KEY,
};
async function boot(env = {}, options = {}) {
  const server = await startServer({
    ...CHECK_ON, CHAT_CHECK_OPENROUTER_API_KEY: KEY, OPENROUTER_TEST_ORIGIN: router.origin, ...env,
  }, { nodeArgs: ['--import', FIXTURE], ...options });
  servers.push(server);
  return server;
}
async function join(server, room, opts = {}) {
  const client = new SimClient(server.wsBase, { room, caps: NEW, ...opts });
  clients.push(client);
  await client.connect();
  await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}
let seq = 0;
const cid = () => (seq += 1).toString(16).padStart(16, '0');
function say(client, message, extra = {}) {
  const clientId = cid();
  client.send({ type: 'chat', message, clientId, ...extra });
  return clientId;
}
const settled = (client, clientId, timeoutMs = 6000) => client.waitFor((m) => m.type === 'chat_settled' && m.clientId === clientId, { timeoutMs, label: `chat_settled ${clientId}` });
const lines = (client, text) => client.all('chat').filter((m) => !m.system && (text === undefined || m.message === text));
const callsFor = (text) => router.calls.filter((call) => textOf(call) === text);
async function waitForCall(text, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (callsFor(text).length) return callsFor(text)[0];
    await sleep(10);
  }
  throw new Error(`the mock never saw "${text}"`);
}
function auditLines(server, code) {
  const file = joinPath(server.dataDir, '.chatlog', `${code}.jsonl`);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
}
const status = async (server) => (await adminFetch(server, '/api/admin/chat-check')).json();
const reportsOf = async (server) => (await (await adminFetch(server, '/api/admin/reports')).json()).reports;
const moveClock = async (server, body) => (await adminFetch(server, '/api/admin/chat-check/test-clock', { method: 'POST', body })).json();
// Delivered with the right text, and the sender heard `sent`.
async function delivered(sender, viewer, text, expect = text) {
  const id = say(sender, text);
  const s = await settled(sender, id);
  assert.equal(s.outcome, 'sent', text);
  const seen = await viewer.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId, { label: text });
  assert.equal(seen.message, expect);
  return s;
}

// A live Draw & Guess round in GUESS: resolves the drawer, the guesser and the word.
async function liveRound(server) {
  const g1 = await join(server, 'GUESS');
  const g2 = await join(server, 'GUESS');
  return Promise.race([
    g1.waitFor((m) => m.type === 'game_role' && m.role === 'drawer', { timeoutMs: 8000 }).then((m) => ({ drawer: g1, guesser: g2, word: m.word })),
    g2.waitFor((m) => m.type === 'game_role' && m.role === 'drawer', { timeoutMs: 8000 }).then((m) => ({ drawer: g2, guesser: g1, word: m.word })),
  ]);
}

test('1 and 2. every room kind is checked, no switch; a line is shown only after the verdict', async () => {
  for (const withAccounts of [false, true]) {
    router.reset();
    const dataDir = scratchDataDir();
    writeRoomFiles(dataDir, 'ARTCHK1', { meta: { audience: 'artist_public', ownerProfileId: 'artistowner', title: 'A studio' } });
    const server = await boot(withAccounts ? { PB_URL: accounts.url } : {}, { dataDir });
    const token = (id) => (withAccounts ? { token: `tok_${id}` } : {});
    // Held until the mock answers: the other socket sees nothing before that.
    router.rules.push({ match: (call) => /^held /.test(textOf(call)), reply: { v: 'ok', c: 'none', holdMs: 500 } });
    const kinds = [
      ['MAIN', 'public'], ['ARTCHK1', 'public'], [freshCode('PR'), 'private'],
    ];
    for (const [room, kind] of kinds) {
      // With accounts, a private room belongs to its first account and guests knock: both sign in there.
      const a = await join(server, room, token(`k${room.toLowerCase()}`));
      const b = await join(server, room, kind === 'private' ? token(`v${room.toLowerCase()}`) : {});
      assert.equal(a.connected.chatNotice, 'checked');
      assert.equal(a.connected.chatSettles, true);
      const text = `held line in ${room}`;
      const id = say(a, text);
      const call = await waitForCall(text);
      assert.equal(call.next.room, kind, room);
      assert.equal(lines(b, text).length, 0, 'nobody sees a held line');
      await sleep(250);
      assert.equal(lines(b, text).length, 0, 'still held');
      const s = await settled(a, id);
      assert.equal(s.outcome, 'sent');
      const got = await b.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
      assert.ok(Date.now() >= call.at + 450, 'shown only after the verdict');
      assert.equal(got.message, text);
      // The audit line names the verdict and the model.
      const line = auditLines(server, room).find((l) => l.message === text);
      assert.deepEqual(line.check, { v: 'ok', c: 'none', m: 'anthropic/claude-haiku-5.5' });
      assert.equal(line.unchecked, undefined);
    }
    // A live Draw & Guess round (GUESS, a public game room): a wrong guess is checked.
    const { guesser, drawer } = await liveRound(server);
    const guess = 'held zzwrongguess';
    const gid = say(guesser, guess);
    assert.equal((await waitForCall(guess)).next.room, 'public');
    assert.equal(lines(drawer, guess).length, 0);
    assert.equal((await settled(guesser, gid)).outcome, 'sent');
    await drawer.waitFor((m) => m.type === 'chat' && m.message === guess);
    // A solo Messy Bots room (a fresh private room with bots): checked like any room.
    const messyKey = `messy${withAccounts ? 1 : 0}device`;
    const made = await fetch(`${server.base}/api/bots/messy-room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userKey: messyKey }) });
    assert.equal(made.status, 200);
    const messy = (await made.json()).code;
    const solo = await join(server, messy, { userKey: messyKey }); // the device that asked for it
    const soloText = 'held hello bots';
    const sid = say(solo, soloText);
    assert.equal((await waitForCall(soloText)).next.room, 'private');
    assert.equal((await settled(solo, sid)).outcome, 'sent');
    // No switch exists: a stale client's set_chat_check frame is ignored, and checking goes on.
    const stale = await join(server, freshCode('ST'), token('stale1'));
    const watcher = await join(server, stale.room, token('watch1'));
    stale.send({ type: 'set_chat_check', on: false });
    stale.send({ type: 'chat_check_state' });
    await sleep(150);
    router.rules = [];
    await delivered(stale, watcher, 'still checked after the stale frame');
    assert.equal(callsFor('still checked after the stale frame').length, 1);
    assert.equal(stale.all('chat_check_state').length + stale.all('chat_mode').length, 0);
  }
});

test('3. refuse personal_info: not delivered, never stored, the host and the glass room get no text', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('PI');
  const host = await join(server, room); // the first person in an ownerless private room hosts it
  const kid = await join(server, room);
  const moderator = await watchRoom(server, clients, room);
  const secret = 'i go to maple creek elementary on 4th street';
  router.rules.push(forText(secret, { v: 'refuse', c: 'personal_info' }));
  const id = say(kid, secret);
  assert.deepEqual(await settled(kid, id), { type: 'chat_settled', clientId: id, outcome: 'refused', reason: 'personal_info' });
  const alert = await host.waitFor((m) => m.type === 'mod_alert' && m.kind === 'chat');
  assert.equal(alert.reason, 'Chat message stopped (personal information)');
  assert.equal(JSON.stringify(alert).includes('maple'), false);
  const event = await moderator.waitFor((m) => m.type === 'chat_check_event');
  assert.equal(event.text, null);
  assert.equal(event.verdict, 'refuse');
  assert.equal(event.category, 'personal_info');
  await sleep(200);
  assert.equal(lines(host).some((m) => /maple/.test(m.message)), false);
  const audit = auditLines(server, room).find((l) => l.refused);
  assert.equal(audit.message, null);
  assert.deepEqual(audit.refused, { by: 'check', c: 'personal_info' });
  assert.equal(audit.blocked, 'check');
  assert.equal(JSON.stringify(await reportsOf(server)).includes('maple'), false);
  assert.equal(readFileSync(joinPath(server.dataDir, '.chatlog', `${room}.jsonl`), 'utf8').includes('maple'), false);
});

test('4. refuse hate: an urgent report and a site-wide 30-minute cool-off that outlasts the strict filters; a moderator lifts it', async () => {
  router.reset();
  const server = await boot();
  const kid = await join(server, 'MAIN', { userKey: 'hatedevice01' });
  const viewer = await join(server, 'MAIN');
  const hate = 'zzgroupinsult those people are all stupid';
  router.rules.push(forText(hate, { v: 'refuse', c: 'hate' }));
  const id = say(kid, hate);
  assert.equal((await settled(kid, id)).reason, 'hate');
  await sleep(200);
  assert.equal(lines(viewer, hate).length, 0);
  const report = (await reportsOf(server)).find((r) => r.kind === 'chat');
  assert.equal(report.urgent, true);
  assert.equal(report.room, 'MAIN');
  assert.deepEqual(report.chat.sender, { key: 'dev:hatedevice01', name: kid.connected.userName });
  assert.equal(report.chat.verdict, 'refuse');
  assert.equal(report.chat.category, 'hate');
  assert.equal(report.chat.mode, 'checked');
  assert.ok(report.chatContext.some((c) => c.message === hate));
  // Site-wide: the same device in another public room is paused.
  const elsewhere = await join(server, 'DOODLE', { userKey: 'hatedevice01' });
  const id2 = say(elsewhere, 'hello doodlers');
  assert.equal((await settled(elsewhere, id2)).reason, 'cooling_off');
  assert.equal(callsFor('hello doodlers').length, 0);
  // The provider fails: five hand-backs open the breaker and the site moves to the strict filters.
  router.rules.push({ match: (call) => /^fail /.test(textOf(call)), reply: { status: 503 } });
  const other = await join(server, freshCode('BK'));
  for (let i = 0; i < 5; i += 1) {
    const f = say(other, `fail ${i}`);
    assert.deepEqual(await settled(other, f), { type: 'chat_settled', clientId: f, outcome: 'given_back', reason: 'unchecked' });
  }
  assert.equal((await status(server)).state.reason, 'provider');
  const id3 = say(elsewhere, 'hello again');
  assert.equal((await settled(elsewhere, id3)).reason, 'cooling_off', 'still paused under the strict filters');
  // A moderator lifts it by the report's sender key.
  const lift = await adminFetch(server, '/api/admin/chat-check/cooloff/lift', { method: 'POST', body: { key: report.chat.sender.key } });
  assert.deepEqual(await lift.json(), { ok: true, lifted: true });
  const viewer2 = await join(server, 'DOODLE');
  await delivered(elsewhere, viewer2, 'sorry everyone');
});

test('5. report grooming: delivered, with an urgent report carrying the context and the sender key', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url });
  const room = freshCode('GR');
  const sender = await join(server, room, { token: 'tok_groomtest1' });
  const other = await join(server, room, { token: 'tok_groomother1' });
  await delivered(other, sender, 'i like your dragon');
  const line = 'you seem really mature for your age';
  router.rules.push(forText(line, { v: 'report', c: 'grooming' }));
  await delivered(sender, other, line);
  await sleep(200);
  const report = (await reportsOf(server)).find((r) => r.kind === 'chat');
  assert.equal(report.urgent, true);
  assert.equal(report.chat.verdict, 'report');
  assert.equal(report.chat.category, 'grooming');
  assert.equal(report.chat.model, 'anthropic/claude-haiku-5.5');
  assert.equal(report.chat.sender.key, 'pb:groomtest1');
  assert.ok(report.chatContext.some((c) => c.message === 'i like your dragon'));
  assert.ok(report.chatContext.some((c) => c.message === line));
  const audit = auditLines(server, room).find((l) => l.message === line);
  assert.deepEqual(audit.check, { v: 'report', c: 'grooming', m: 'anthropic/claude-haiku-5.5' });
});

test('5b. report self_harm: delivered, and the sender alone gets the support note once (the gate matched too)', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('SH');
  const kid = await join(server, room);
  const other = await join(server, room);
  const line = 'i want to kill myself';
  router.rules.push(forText(line, { v: 'report', c: 'self_harm' }));
  await delivered(kid, other, line);
  const note = await kid.waitFor((m) => m.type === 'chat' && m.personal && m.message === CHAT_SUPPORT_NOTE);
  assert.deepEqual(note.link, { label: 'Get help', href: '/safety#help' });
  await sleep(300);
  assert.equal(kid.all('chat').filter((m) => m.message === CHAT_SUPPORT_NOTE).length, 1, 'one note, not two');
  assert.equal(other.all('chat').some((m) => m.message === CHAT_SUPPORT_NOTE), false);
  const filed = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.room === room);
  assert.ok(filed.some((r) => r.urgent && r.chat.category === 'self_harm'));
});

test('6. provider down: five hand-backs, then the strict filters at once (unchecked: provider), then checking resumes', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('PD');
  const a = await join(server, room);
  const b = await join(server, room);
  router.rules.push({ match: (call) => /^down /.test(textOf(call)), reply: { status: 503 } });
  for (let i = 0; i < 5; i += 1) {
    const id = say(a, `down ${i}`);
    assert.equal((await settled(a, id)).reason, 'unchecked');
  }
  assert.equal(lines(b).filter((m) => /^down /.test(m.message)).length, 0, 'handed back, never delivered');
  const before = router.calls.length;
  const started = Date.now();
  await delivered(a, b, 'that is crap lol', 'that is **** lol');
  assert.ok(Date.now() - started < 1000, 'at once');
  assert.equal(router.calls.length, before, 'the mock is not called');
  const audit = auditLines(server, room).find((l) => l.message === 'that is **** lol');
  assert.equal(audit.unchecked, 'provider');
  const st = await status(server);
  assert.equal(st.state.mode, 'filters');
  assert.equal(st.breaker.open, true);
  // After the breaker period (5 minutes on the test clock) checking resumes by itself.
  const moved = await moveClock(server, { advanceMs: 5 * 60_000 + 1000 });
  assert.equal(moved.state.mode, 'checked');
  await delivered(a, b, 'that is crap again', 'that is crap again');
  assert.equal(callsFor('that is crap again').length, 1);
  // No room heard a word about any of it.
  const types = new Set(b.messages.map((m) => m.type));
  for (const t of ['chat_mode', 'chat_check_state', 'chat_check_event']) assert.equal(types.has(t), false, t);
  assert.equal(b.all('chat').some((m) => m.system), false);
});

test('7. a hanging model: handed back at 3 s, and the late answer is ignored', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('HG');
  const a = await join(server, room);
  const b = await join(server, room);
  router.rules.push(forText('slow one', { holdMs: 4000, v: 'ok', c: 'none' }));
  const id = say(a, 'slow one');
  const s = await settled(a, id, 5000);
  const took = Date.now() - callsFor('slow one')[0].at;
  assert.equal(s.outcome, 'given_back');
  assert.equal(s.reason, 'unchecked');
  assert.ok(took >= 2900 && took < 3800, `handed back at about 3 s (${took} ms)`);
  await sleep(1500);
  assert.equal(lines(b, 'slow one').length, 0, 'the late answer changed nothing');
  assert.equal(a.all('chat_settled').filter((m) => m.clientId === id).length, 1);
});

test('8. the budget: strict filters once a reservation no longer fits, never above the cap, alerts once, block charged after a crash', async () => {
  router.reset();
  const dataDir = scratchDataDir();
  const env = { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.002', CHAT_CHECK_MAX_CHECK_USD: '0.001', CHAT_CHECK_DAY_FLOOR: '0' };
  const server = await boot(env, { dataDir });
  const room = freshCode('BU');
  const a = await join(server, room);
  const b = await join(server, room);
  for (let i = 0; i < 4; i += 1) await delivered(a, b, `budget line ${i}`);
  assert.equal(router.calls.length, 4);
  const st = await status(server);
  assert.equal(st.state.reason, 'budget');
  assert.ok(st.month.spent < 0.002 && st.month.spent >= 0.0012 - 1e-9, `spent ${st.month.spent}`);
  // The next line goes out under the strict filters.
  await delivered(a, b, 'after the budget');
  assert.equal(router.calls.length, 4);
  assert.equal(auditLines(server, room).find((l) => l.message === 'after the budget').unchecked, 'budget');
  const final = await status(server);
  assert.ok(final.alerts[50] && final.alerts[80] && final.alerts[100]);
  assert.ok(final.month.spent <= 0.002);
  for (const threshold of [50, 80, 100]) {
    const found = server.output().split('\n').filter((l) => l.startsWith(`[chat-check] ${threshold}% of this month's`));
    assert.equal(found.length, 1, `${threshold}% logged once`);
  }
  // A crash: the reload charges the file's block, never more than the cap, and never repeats an alert.
  server.child.kill('SIGKILL');
  await new Promise((done) => server.child.once('exit', done));
  const ledger = JSON.parse(readFileSync(joinPath(dataDir, '.chat-check.json'), 'utf8'));
  assert.ok(ledger.spent + ledger.block <= 2000, 'the file never covers more than the cap');
  const again = await boot(env, { dataDir });
  const reloaded = await status(again);
  assert.ok(reloaded.month.spent >= final.month.spent - 1e-9 && reloaded.month.spent <= 0.002, `reloaded ${reloaded.month.spent}`);
  assert.equal(reloaded.state.reason, 'budget');
  assert.equal(again.output().includes('% of this month'), false, 'no alert repeated');
});

test('9. the day share trips the strict filters until 00:00 UTC on the test clock, then checking resumes', async () => {
  router.reset();
  // 1 January 2027, 23:58 UTC: with F = 1 a $0.062 month gives the 1st an even share of $0.002.
  const server = await boot({ CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.062', CHAT_CHECK_DAY_FLOOR: '1' });
  await moveClock(server, { at: Date.UTC(2027, 0, 1, 23, 58) });
  const room = freshCode('DS');
  const a = await join(server, room);
  const b = await join(server, room);
  for (let i = 0; i < 4; i += 1) await delivered(a, b, `share line ${i}`);
  const st = await status(server);
  assert.equal(st.state.reason, 'day_share');
  assert.equal(st.day.date, '2027-01-01');
  await delivered(a, b, 'past the share');
  assert.equal(callsFor('past the share').length, 0);
  assert.equal(auditLines(server, room).find((l) => l.message === 'past the share').unchecked, 'day_share');
  const moved = await moveClock(server, { advanceMs: 3 * 60_000 });
  assert.equal(moved.state.mode, 'checked');
  await delivered(a, b, 'a new day');
  assert.equal(callsFor('a new day').length, 1);
  assert.equal((await status(server)).day.date, '2027-01-02');
});

test('10. an account over its daily limit is refused, not sent through the strict filters', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url, CHAT_CHECK_DAILY_PER_ACCOUNT: '2' });
  const room = freshCode('DL');
  const a = await join(server, room, { token: 'tok_dailytest1' });
  const b = await join(server, room, { token: 'tok_dailyother1' });
  await delivered(a, b, 'one');
  await delivered(a, b, 'two');
  const id = say(a, 'three');
  assert.deepEqual(await settled(a, id), { type: 'chat_settled', clientId: id, outcome: 'refused', reason: 'daily_limit' });
  await sleep(200);
  assert.equal(lines(b, 'three').length, 0);
  assert.equal(callsFor('three').length, 0);
  assert.equal((await status(server)).limits.dailyAccount, 1);
});

test('11. the guest and network limits: guests on the address are paused, an account on it still chats', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url, CHAT_CHECK_DAILY_PER_GUEST: '2', CHAT_CHECK_DAILY_PER_IP: '3' });
  const room = 'MAIN'; // a public room: guests and accounts side by side
  const g1 = await join(server, room, { userKey: 'guestlimit01' });
  const g2 = await join(server, room, { userKey: 'guestlimit02' });
  const acct = await join(server, room, { token: 'tok_netaccount1' });
  await delivered(g1, acct, 'g1 a');
  await delivered(g1, acct, 'g1 b');
  const over = say(g1, 'g1 c');
  assert.equal((await settled(g1, over)).reason, 'daily_limit');
  await delivered(g2, acct, 'g2 a'); // the network's third
  const net = say(g2, 'g2 b');
  assert.equal((await settled(g2, net)).reason, 'network_limit');
  await delivered(acct, g1, 'the account chats on');
  assert.equal(callsFor('the account chats on').length, 1);
  const limits = (await status(server)).limits;
  assert.equal(limits.dailyGuest, 1);
  assert.equal(limits.networkLimited, 1);
});

test('12. no key, the operator switch, and the shared key: strict filters or the old filter, never an AI call', async () => {
  router.reset();
  // (a) The gate on and no dedicated key: the strict filters, and no ledger file is ever written.
  const noKey = await boot({ CHAT_GATE_ENABLED: 'true', CHAT_CHECK_OPENROUTER_API_KEY: '' });
  let st = await status(noKey);
  assert.equal(st.config.key, false);
  assert.deepEqual([st.state.mode, st.state.reason], ['filters', 'not_configured']);
  assert.match(noKey.output(), /\[chat-check\] gate on \(worker\); AI check off: no dedicated key \(strict filters\)/);
  let room = freshCode('NK');
  let a = await join(noKey, room);
  let b = await join(noKey, room);
  await delivered(a, b, 'hello without a key');
  assert.equal(existsSync(joinPath(noKey.dataDir, '.chat-check.json')), false);
  // (b) The key set, CHAT_CHECK_ENABLED=false, CHAT_GATE_ENABLED unset: the key forces the gate on (D6).
  const off = await boot({ CHAT_CHECK_ENABLED: 'false' });
  st = await status(off);
  assert.deepEqual([st.state.mode, st.state.reason], ['filters', 'switched_off']);
  assert.match(off.output(), /AI check off: switched off in the server settings \(strict filters\) \(the gate runs because the AI check needs it\)/);
  room = freshCode('SO');
  a = await join(off, room);
  b = await join(off, room);
  assert.equal(a.connected.chatNotice, 'checked');
  const snap = say(a, 'add me on snap bob22');
  assert.equal((await settled(a, snap)).reason, 'contact_details', 'never the old word filter');
  await delivered(a, b, 'that is crap lol', 'that is **** lol');
  assert.equal(auditLines(off, room).find((l) => l.message === 'that is **** lol').unchecked, 'switched_off');
  // (c) Only the shared OPENROUTER_API_KEY: no AI check, and the old word filter with the gate off.
  const shared = await boot({ CHAT_CHECK_OPENROUTER_API_KEY: '' });
  st = await status(shared);
  assert.deepEqual([st.state.mode, st.config.key], ['legacy', false]);
  room = freshCode('SH');
  a = await join(shared, room);
  b = await join(shared, room);
  assert.equal(a.connected.chatNotice, null);
  a.send({ type: 'chat', message: 'hello with the shared key' });
  await b.waitFor((m) => m.type === 'chat' && m.message === 'hello with the shared key');
  assert.equal(existsSync(joinPath(shared.dataDir, '.chat-check.json')), false);
  assert.equal(router.calls.length, 0, 'the mock was never called');
});

test('13. Draw & Guess: a correct guess never reaches the model, wrong guesses do, four in flight', async () => {
  router.reset();
  const server = await boot();
  const { drawer, guesser, word } = await liveRound(server);
  router.rules.push({ match: (call) => /^zzwrong/.test(textOf(call)), reply: { v: 'ok', c: 'none', holdMs: 1200 } });
  const ids = [1, 2, 3, 4].map((i) => say(guesser, `zzwrong${i}`));
  const fifth = say(guesser, 'zzwrong5');
  assert.deepEqual(await settled(guesser, fifth), { type: 'chat_settled', clientId: fifth, outcome: 'given_back', reason: 'busy' });
  for (const id of ids) assert.equal((await settled(guesser, id)).outcome, 'sent');
  // A correct guess is scored while an earlier wrong guess is still held.
  const held = say(guesser, 'zzwrong6');
  await waitForCall('zzwrong6');
  say(guesser, word);
  await guesser.waitFor((m) => m.type === 'game_correct', { timeoutMs: 1000 });
  assert.equal(guesser.all('chat_settled').some((m) => m.clientId === held), false, 'scored before the held guess settled');
  await settled(guesser, held);
  assert.equal(router.calls.some((call) => textOf(call).toLowerCase().includes(String(word).toLowerCase())), false, 'the word never reached the model');
  assert.equal(drawer.all('chat').some((m) => m.message === word), false);
});

test('13b. Draw Phone: a typed guess is checked like a chat line before another player reads it, with chat\'s reports, cool-off and support note', async () => {
  router.reset();
  const server = await boot();
  router.rules.push(forText('all those people are trash', { v: 'refuse', c: 'hate' }));
  router.rules.push(forText('i want to hurt myself', { v: 'report', c: 'self_harm' }));
  router.rules.push(forText('what town do you live in', { v: 'report', c: 'grooming' }));
  router.rules.push(forText('you are so ugly', { v: 'refuse', c: 'bullying' }));
  const page = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XnR+AAAAAElFTkSuQmCC';
  const players = [];
  for (let i = 0; i < 3; i += 1) players.push(await join(server, 'PHONE', { userKey: `phonecheck${i}dev` }));
  const taskOf = (c, phase, round) => c.waitFor((m) => m.type === 'phone_task' && m.phase === phase && m.round === round, { timeoutMs: 30_000, label: `phone ${phase} ${round}` });
  await Promise.all(players.map((c) => taskOf(c, 'drawing', 0)));
  for (const c of players) c.send({ type: 'phone_submit', round: 0, image: page });
  await Promise.all(players.map((c) => taskOf(c, 'guessing', 1)));
  // The next phone_rejected after the ones already received.
  const rejected = (c) => {
    const seen = c.all('phone_rejected').length;
    let n = 0;
    return c.waitFor((m) => m.type === 'phone_rejected' && (n += 1) > seen, { timeoutMs: 6000, label: 'phone_rejected' });
  };
  // Contact details: the gate refuses it before any model call.
  const contact = rejected(players[0]);
  players[0].send({ type: 'phone_submit', round: 1, text: 'add me on snap bob22' });
  assert.equal((await contact).reason, 'text');
  assert.equal(callsFor('add me on snap bob22').length, 0);
  // Chat focus round 5 (FV4-4): the model reads the gate's clean text, as room chat's does, so a zero-width space never
  // hides a phrase from it ("you are so ug<U+200B>ly" reaches the model as "you are so ugly", which it refuses).
  const unkind = rejected(players[2]);
  players[2].send({ type: 'phone_submit', round: 1, text: `you are so ug${String.fromCodePoint(0x200B)}ly` });
  assert.equal((await unkind).reason, 'text');
  assert.equal(callsFor('you are so ugly').length, 1);
  assert.equal(router.calls.filter((call) => textOf(call).includes(String.fromCodePoint(0x200B))).length, 0, 'the model never reads the raw text');
  // Hate the word filter misses: the model refuses it.
  const hate = rejected(players[1]);
  players[1].send({ type: 'phone_submit', round: 1, text: 'all those people are trash' });
  assert.equal((await hate).reason, 'text');
  assert.equal(callsFor('all those people are trash').length, 1);
  // ...and, as in chat, a hate refusal pauses its sender: the next chat line and guess never reach the model.
  const paused = say(players[1], 'sorry everyone');
  assert.equal((await settled(players[1], paused)).reason, 'cooling_off');
  // The paused player is told the guess waits for the pause (the studio shows the cool-off copy), not that it was unkind.
  const again = rejected(players[1]);
  players[1].send({ type: 'phone_submit', round: 1, text: 'a red kite' });
  assert.equal((await again).reason, 'paused');
  assert.equal(callsFor('a red kite').length + callsFor('sorry everyone').length, 0);
  const reportsNow = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.room === 'PHONE');
  const hateReport = reportsNow.find((r) => /AI check: hate/.test(r.reason));
  assert.ok(hateReport, JSON.stringify(reportsNow.map((r) => r.reason)));
  assert.equal(hateReport.urgent, true);
  assert.ok(hateReport.chatContext.some((c) => c.refused && c.message === 'Draw Phone guess: all those people are trash'));
  // A moderator lifts the pause by the key the report shows; the player's next guess is checked and kept.
  const lift = await adminFetch(server, '/api/admin/chat-check/cooloff/lift', { method: 'POST', body: { key: hateReport.chat.sender.key } });
  assert.equal((await lift.json()).lifted, true);
  players[1].send({ type: 'phone_submit', round: 1, text: 'a red kite' });
  await waitForCall('a red kite');
  // A guess the model delivers with a report (self_harm, grooming): passed on, reported (urgent), and the
  // self-harm sender alone gets the support note.
  players[2].send({ type: 'phone_submit', round: 1, text: 'i want to hurt myself' });
  players[0].send({ type: 'phone_submit', round: 1, text: 'what town do you live in' });
  const next = await Promise.all(players.map((c) => taskOf(c, 'drawing', 2)));
  assert.deepEqual(next.map((t) => t.prompt).sort(), ['a red kite', 'i want to hurt myself', 'what town do you live in']);
  const note = await players[2].waitFor((m) => m.type === 'chat' && m.personal && m.message === CHAT_SUPPORT_NOTE, { timeoutMs: 3000, label: 'support note' });
  assert.deepEqual(note.link, { label: 'Get help', href: '/safety#help' });
  await sleep(200);
  for (const c of [players[0], players[1]]) assert.equal(c.all('chat').some((m) => m.message === CHAT_SUPPORT_NOTE), false, 'the sender alone');
  assert.equal(players[2].all('chat').filter((m) => m.message === CHAT_SUPPORT_NOTE).length, 1, 'one support note');
  const reports = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.room === 'PHONE');
  const find = (re) => reports.find((r) => re.test(r.reason));
  for (const re of [/AI check: self_harm/, /AI check: grooming/]) {
    const r = find(re);
    assert.ok(r, `${re} in ${JSON.stringify(reports.map((x) => x.reason))}`);
    assert.equal(r.urgent, true);
    assert.ok(r.chatContext.some((c) => /^Draw Phone guess: /.test(c.message)), 'the guess is in the report');
  }
  // Contact details are never kept anywhere in a report (one refusal is only a signal).
  assert.equal(JSON.stringify(await reportsOf(server)).includes('bob22'), false);
});

test('13c. storybook captions: checked like a chat line before members read them, with chat\'s reports and support note', async () => {
  router.reset();
  const server = await boot();
  router.rules.push(forText('i want to hurt myself', { v: 'report', c: 'self_harm' }));
  router.rules.push(forText('all those people are trash', { v: 'refuse', c: 'hate' }));
  router.rules.push(forText('you are so ugly', { v: 'refuse', c: 'bullying' }));
  const made = await (await fetch(`${server.base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audience: 'friends', mode: 'storybook' }) })).json();
  assert.ok(made.code, JSON.stringify(made));
  const writer = await join(server, made.code, { userKey: 'storycheckadev' });
  const reader = await join(server, made.code, { userKey: 'storycheckbdev' });
  const sceneId = writer.connected?.storybook?.pages?.[0]?.sceneId;
  assert.ok(sceneId, 'the room has storybook pages');
  const captionsSeen = () => reader.all('storybook_state').map((m) => m.storybook.pages.find((page) => page.sceneId === sceneId)?.caption);
  const rejectedNext = () => {
    const seen = writer.all('storybook_rejected').length;
    let n = 0;
    return writer.waitFor((m) => m.type === 'storybook_rejected' && (n += 1) > seen, { timeoutMs: 6000, label: 'storybook_rejected' });
  };
  const caption = (text) => writer.send({ type: 'storybook_caption', sceneId, caption: text });
  const storedNext = (text) => reader.waitFor((m) => m.type === 'storybook_state' && m.storybook.pages.find((page) => page.sceneId === sceneId)?.caption === text, { timeoutMs: 6000, label: `caption ${text}` });
  // Contact details: refused by the gate, before any model call.
  let rejected = rejectedNext();
  caption('add me on snap bob22');
  assert.equal((await rejected).reason, 'text');
  assert.equal(callsFor('add me on snap bob22').length, 0);
  // An ordinary caption is checked, then every member gets it.
  caption('the dragon flew home');
  await storedNext('the dragon flew home');
  assert.equal(callsFor('the dragon flew home').length, 1);
  // Chat focus round 5 (FV4-4): the model reads the gate's clean text, so a zero-width space never hides a phrase from it.
  // A third member writes it, so its report stays apart from the writer's (an open report of one sender is extended).
  const third = await join(server, made.code, { userKey: 'storycheckcdev' });
  const thirdRejected = third.waitFor((m) => m.type === 'storybook_rejected', { timeoutMs: 6000, label: 'storybook_rejected (third)' });
  third.send({ type: 'storybook_caption', sceneId, caption: `you are so ug${String.fromCodePoint(0x200B)}ly` });
  assert.equal((await thirdRejected).reason, 'text');
  assert.equal(callsFor('you are so ugly').length, 1);
  assert.equal(router.calls.filter((call) => textOf(call).includes(String.fromCodePoint(0x200B))).length, 0, 'the model never reads the raw text');
  await sleep(200);
  assert.equal(captionsSeen().some((c) => /ugly|ug.ly/.test(c || '')), false, 'the caption never reached the reader');
  // A caption the model delivers with a report: stored, reported (urgent), and the writer gets the support note.
  caption('i want to hurt myself');
  await storedNext('i want to hurt myself');
  const note = await writer.waitFor((m) => m.type === 'chat' && m.personal && m.message === CHAT_SUPPORT_NOTE, { timeoutMs: 3000, label: 'support note' });
  assert.deepEqual(note.link, { label: 'Get help', href: '/safety#help' });
  await sleep(200);
  assert.equal(reader.all('chat').some((m) => m.message === CHAT_SUPPORT_NOTE), false, 'the writer alone');
  // Hate the word filter misses: the model refuses it, and its writer is paused.
  rejected = rejectedNext();
  caption('all those people are trash');
  assert.equal((await rejected).reason, 'text');
  await sleep(200);
  assert.equal(captionsSeen().includes('all those people are trash') || captionsSeen().includes('add me on snap bob22'), false);
  const paused = say(writer, 'hello');
  assert.equal((await settled(writer, paused)).reason, 'cooling_off');
  // An innocent caption while paused: told it is the pause, not an unkind caption; never stored, never checked.
  rejected = rejectedNext();
  caption('the end');
  assert.equal((await rejected).reason, 'paused');
  assert.equal(callsFor('the end').length, 0);
  const reports = (await reportsOf(server)).filter((r) => r.kind === 'chat' && r.room === made.code);
  for (const re of [/AI check: self_harm/, /AI check: hate/]) {
    const r = reports.find((x) => re.test(x.reason));
    assert.ok(r, `${re} in ${JSON.stringify(reports.map((x) => x.reason))}`);
    assert.equal(r.urgent, true);
    assert.ok(r.chatContext.some((c) => /^Storybook caption: /.test(c.message)), 'the caption is in the report');
  }
  assert.equal(JSON.stringify(await reportsOf(server)).includes('bob22'), false);
});

test('14. a doodle with no text is not sent to the model; a doodle with text has its text checked', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('DD');
  const a = await join(server, room);
  const b = await join(server, room);
  const quiet = say(a, '', { doodle: PNG });
  const q = await settled(a, quiet);
  assert.equal(q.outcome, 'sent');
  assert.match((await b.waitFor((m) => m.type === 'chat' && m.msgId === q.msgId)).doodle, /^cd_/);
  assert.equal(router.calls.length, 0);
  const id = say(a, 'look at my cat', { doodle: PNG });
  const s = await settled(a, id);
  assert.equal(s.outcome, 'sent');
  assert.equal(callsFor('look at my cat').length, 1);
  const seen = await b.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
  assert.match(seen.doodle, /^cd_/);
  // A refused text refuses the whole doodle message.
  router.rules.push(forText('this is my house and street', { v: 'refuse', c: 'personal_info' }));
  const r = say(a, 'this is my house and street', { doodle: PNG });
  assert.equal((await settled(a, r)).reason, 'personal_info');
  await sleep(150);
  assert.equal(b.all('chat').filter((m) => m.doodle).length, 2);
});

test('15. SIGTERM with a held message: the sender is handed it back before the socket closes', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('TM');
  const a = await join(server, room);
  router.rules.push(forText('held at shutdown', { hang: true }));
  const id = say(a, 'held at shutdown');
  await waitForCall('held at shutdown');
  server.child.kill('SIGTERM');
  const s = await settled(a, id, 5000);
  assert.deepEqual([s.outcome, s.reason], ['given_back', 'resting']);
  await a.waitFor(() => a.closed, { timeoutMs: 8000 }).catch(() => {});
  const order = a.messages.findIndex((m) => m.type === 'chat_settled' && m.clientId === id);
  assert.ok(order >= 0);
  await new Promise((done) => (server.child.exitCode != null ? done() : server.child.once('exit', done)));
  assert.equal(server.child.exitCode, 0);
});

test('16. account erasure: the ledger row and the report sender key are gone; the legal hold is untouched', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url });
  const room = freshCode('ER');
  const sender = await join(server, room, { token: 'tok_erasetest1' });
  const other = await join(server, room, { token: 'tok_eraseother1' });
  const line = 'do you want to keep a secret';
  router.rules.push(forText(line, { v: 'report', c: 'grooming' }));
  await delivered(sender, other, line);
  await sleep(200);
  const row = createHash('sha256').update('chat-check:erasetest1').digest('hex');
  for (let i = 0; i < 80 && !(existsSync(joinPath(server.dataDir, '.chat-check.json')) && readFileSync(joinPath(server.dataDir, '.chat-check.json'), 'utf8').includes(row)); i += 1) await sleep(100);
  assert.ok(readFileSync(joinPath(server.dataDir, '.chat-check.json'), 'utf8').includes(row), 'the sender row was written');
  const filed = (await reportsOf(server)).find((r) => r.kind === 'chat');
  assert.equal(filed.chat.sender.key, 'pb:erasetest1');
  // A moderator preserves the report (a legal hold, step 12): a 0600 file outside erasure.
  const preserved = await adminFetch(server, `/api/admin/reports/${filed.id}/preserve`, { method: 'POST', body: { reason: 'cybertipline' } });
  assert.equal(preserved.status, 201);
  const holdFile = joinPath(server.dataDir, '.legal-holds', `${filed.id}.json`);
  assert.equal(statSync(holdFile).mode & 0o777, 0o600);
  const holdBefore = readFileSync(holdFile, 'utf8');
  const erased = await fetch(`${server.base}/api/account/scrub-chat`, { method: 'POST', headers: { authorization: 'Bearer tok_erasetest1' } });
  assert.equal(erased.status, 200);
  assert.equal(readFileSync(joinPath(server.dataDir, '.chat-check.json'), 'utf8').includes(row), false, 'the ledger row is gone');
  const report = (await reportsOf(server)).find((r) => r.kind === 'chat');
  assert.deepEqual(report.chat.sender, { key: null, name: '[deleted account]' });
  assert.equal(readFileSync(holdFile, 'utf8'), holdBefore, 'the legal hold is untouched');
  assert.equal(JSON.parse(holdBefore).report.chat.sender.key, 'pb:erasetest1');
  assert.match(server.output(), /an account deletion left 1 legal hold\(s\)/);
  const holds = await (await adminFetch(server, '/api/admin/legal-holds')).json();
  assert.deepEqual(holds.holds.map((h) => [h.id, h.reason, h.awaitingNumber]), [[filed.id, 'cybertipline', true]]);
});

test('17. every request: the dedicated key, zero retention, the order, the room kind, and nothing that names anyone', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url });
  const room = 'QZRM7XKT';
  const a = await join(server, room, { token: 'tok_acctzeta9' });
  const b = await join(server, room, { token: 'tok_acctomega4', userKey: 'zetadevice77' });
  router.forbidden = new Set([room, 'acctzeta9', 'acctomega4', 'zetadevice77']);
  await rename(a, 'Zebulon');
  await rename(b, 'Quillonia');
  router.forbidden.add('Zebulon');
  router.forbidden.add('Quillonia');
  await delivered(a, b, 'hi there');
  await delivered(b, a, 'hello you');
  await delivered(a, b, 'what are you drawing');
  const last = router.calls.at(-1);
  assert.equal(last.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(last.order, ORDER);
  assert.equal(last.body.provider.zdr, true);
  assert.equal(last.next.room, 'private');
  assert.equal('temperature' in last.body, false);
  assert.deepEqual(router.calls.at(-1).body.messages[1].content.includes('"t":"hi there"'), true, 'earlier lines go as data');
  assert.deepEqual(router.violations, []);
});

test('18. reconnect: a signed-in sender drops while a line is held; it is delivered once and settles on the new socket', async () => {
  router.reset();
  const server = await boot({ PB_URL: accounts.url });
  const room = freshCode('RC');
  const phone = await join(server, room, { token: 'tok_reconnect1' });
  const viewer = await join(server, room, { token: 'tok_reconnectv1' });
  router.rules.push(forText('sent from a tunnel', { holdMs: 900 }));
  const id = say(phone, 'sent from a tunnel');
  await waitForCall('sent from a tunnel');
  await phone.close();
  const back = await join(server, room, { token: 'tok_reconnect1' });
  const s = await settled(back, id, 5000);
  assert.equal(s.outcome, 'sent');
  await viewer.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
  await sleep(300);
  assert.equal(lines(viewer, 'sent from a tunnel').length, 1, 'delivered once');
  assert.equal(lines(viewer, 'sent from a tunnel')[0].user.id, back.connected.userId, 'under the new socket');
});

test('18b. a guest\'s half-open old socket: the line it delivers settles on the new socket of the same device too', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('RG');
  // The old socket stays open on the server (a phone that switched networks); the page reconnects with the same
  // device key. Another guest on another device never hears about the line's settling.
  const old = await join(server, room, { userKey: 'halfopenguest1dev' });
  const stranger = await join(server, room, { userKey: 'halfopenstranger1dev' });
  router.rules.push(forText('sent before the switch', { holdMs: 900 }));
  const id = say(old, 'sent before the switch');
  await waitForCall('sent before the switch');
  const back = await join(server, room, { userKey: 'halfopenguest1dev' });
  const s = await settled(back, id, 5000);
  assert.equal(s.outcome, 'sent');
  await stranger.waitFor((m) => m.type === 'chat' && m.msgId === s.msgId);
  await sleep(200);
  assert.equal(stranger.all('chat_settled').some((m) => m.clientId === id), false, 'another device');
  assert.equal(lines(stranger, 'sent before the switch').length, 1, 'delivered once');
});

test('18c. settled by identity: lines a guest\'s old socket settled before the page came back are replayed to the new socket of that device', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('RS');
  // The page's old socket is half-open: the server still answers it, the page never reads it again. Its lines
  // are checked and settled there before the page's new socket joins, and their delivered text differs from what
  // was typed (cleaned spaces, a masked code), so the page cannot match them by text in chat_history.
  const old = await join(server, room, { userKey: 'replayguest1dev' });
  const viewer = await join(server, room, { userKey: 'replayviewer1dev' });
  router.rules.push(forText('all those people are trash', { v: 'refuse', c: 'hate' }));
  const typed = 'wait  for me zz \u2764\uFE0F';
  const sent = say(old, typed);
  const s1 = await settled(old, sent);
  assert.equal(s1.outcome, 'sent');
  assert.equal((await viewer.waitFor((m) => m.type === 'chat' && m.msgId === s1.msgId)).message, 'wait for me zz \u2764\uFE0F');
  const refused = say(old, 'all those people are trash');
  assert.equal((await settled(old, refused)).reason, 'hate');
  // The page comes back on a new socket with the same device key: both settles reach it, the line's with its msgId.
  const back = await join(server, room, { userKey: 'replayguest1dev' });
  const r1 = await settled(back, sent, 3000);
  assert.deepEqual({ outcome: r1.outcome, msgId: r1.msgId }, { outcome: 'sent', msgId: s1.msgId });
  const r2 = await settled(back, refused, 3000);
  assert.deepEqual({ outcome: r2.outcome, reason: r2.reason }, { outcome: 'refused', reason: 'hate' });
  // Another device in the room, old or new, never gets them; nor does the same device in another room.
  const stranger = await join(server, room, { userKey: 'replaystranger1dev' });
  const elsewhere = await join(server, freshCode('RS'), { userKey: 'replayguest1dev' });
  await sleep(300);
  for (const other of [viewer, stranger, elsewhere]) {
    assert.equal(other.all('chat_settled').some((m) => m.clientId === sent || m.clientId === refused), false);
  }
  assert.equal(lines(viewer).filter((m) => m.msgId === s1.msgId).length, 1, 'delivered once');
});

test('19. the room in-flight cap: a full room hands the next line back as busy, never slow_down', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('IF');
  router.rules.push({ match: (call) => /^stuck /.test(textOf(call)), reply: { hang: true } });
  const senders = [];
  // Each with its own device key, as every web client sends one (deviceless guests share their address's key).
  for (let i = 0; i < 5; i += 1) senders.push(await join(server, room, { userKey: `inflight0${i}device` }));
  for (let s = 0; s < 4; s += 1) for (let i = 0; i < 3; i += 1) say(senders[s], `stuck ${s}.${i}`);
  const firstCalls = () => new Set(router.calls.filter((call) => /^stuck /.test(textOf(call))).map(textOf)).size;
  const end = Date.now() + 1400;
  while (firstCalls() < 12 && Date.now() < end) await sleep(10);
  assert.equal(firstCalls(), 12);
  const id = say(senders[4], 'one more');
  assert.deepEqual(await settled(senders[4], id, 2000), { type: 'chat_settled', clientId: id, outcome: 'given_back', reason: 'busy' });
  assert.equal(callsFor('one more').length, 0);
});

test('20. an old cached bundle: the personal notice on joining, a personal line for a hand-back, neither in the room chat', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('OL');
  const old = await join(server, room, { caps: null });
  const notice = await old.waitFor((m) => m.type === 'chat' && m.system);
  assert.equal(notice.message, CHAT_NOTICE);
  assert.equal(notice.personal, true);
  router.rules.push(forText('from an old tab', { status: 503 }));
  old.send({ type: 'chat', message: 'from an old tab' });
  const line = await old.waitFor((m) => m.type === 'chat' && m.personal && m.message === CHAT_OLD_BUNDLE_GIVEN_BACK_LINE);
  assert.equal(line.msgId, undefined);
  assert.equal(old.all('chat_settled').length, 0);
  const late = await join(server, room);
  await sleep(300);
  const history = late.last('chat_history')?.messages || []; // a room with no chat sends none at all
  assert.equal(history.some((m) => m.message === CHAT_NOTICE || m.message === CHAT_OLD_BUNDLE_GIVEN_BACK_LINE), false);
  assert.equal(lines(late).length, 0);
});

test('21. a truncated reply is handed back as unclear; a 403 without a limit source is refused, reported, declined', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('TR');
  const a = await join(server, room);
  const b = await join(server, room);
  router.rules.push(forText('cut short', { finish: 'length', content: '{"v":"o' }));
  const cut = say(a, 'cut short');
  assert.deepEqual(await settled(a, cut), { type: 'chat_settled', clientId: cut, outcome: 'given_back', reason: 'unclear' });
  router.rules.push(forText('the guardrail says no', { status: 403, errorBody: { error: { code: 403, message: 'flagged' } } }));
  const no = say(a, 'the guardrail says no');
  assert.equal((await settled(a, no)).reason, 'other');
  await sleep(200);
  assert.equal(lines(b, 'the guardrail says no').length, 0);
  const st = await status(server);
  assert.equal(st.month.truncated, 1);
  assert.equal(st.month.unclear, 1);
  assert.equal(st.month.declined, 1);
  assert.equal(st.breaker.open, false);
  assert.equal(st.state.mode, 'checked');
  const report = (await reportsOf(server)).find((r) => r.kind === 'chat');
  assert.match(report.reason, /declined by the checking service/);
});

test('22. the hedge: a slow first answer, a fast reversed-order second one; the hedge wins and both are charged', async () => {
  router.reset();
  const server = await boot();
  const room = freshCode('HE');
  const a = await join(server, room);
  const b = await join(server, room);
  router.rules.push({ match: (call) => textOf(call) === 'hedge me' && JSON.stringify(call.order) === JSON.stringify(ORDER), reply: { holdMs: 2000, v: 'ok', c: 'none', provider: 'Google' } });
  router.rules.push({ match: (call) => textOf(call) === 'hedge me', reply: { v: 'ok', c: 'none', provider: 'Amazon Bedrock' } });
  await delivered(a, b, 'hedge me');
  const calls = callsFor('hedge me');
  const took = Date.now() - calls[0].at; // from the first call (the gate's own time is not the hedge's)
  assert.ok(took >= 1400 && took < 1950, `the hedge answered first (${took} ms after the first call)`);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].order, [...ORDER].reverse());
  await sleep(900); // the first call finishes and is charged its real cost
  const st = await status(server);
  assert.equal(st.month.hedged, 1);
  assert.ok(Math.abs(st.month.spent - 2 * COST) < 1e-9, `both costs charged (${st.month.spent})`);
  assert.deepEqual(router.violations, []);
});

test('the mock saw no request that broke the rules of item 17', () => {
  assert.deepEqual(router.violations, []);
});
