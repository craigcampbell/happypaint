// The always-on chat check service (server/chatCheck.js, chat spec 5.4 to 5.8) with a fake clock and timers, a fake
// provider (no network), the real ledger in a temp directory, the real cool-offs and the real automatic reports:
// the state machine, the breaker, the limits, the in-flight caps, the hedge and the fallback model, the deadline,
// the reports and their urgency, the webhook, the budget and fallback alerts, stop() and scrub(), and the admin
// routes on a bare Express app.
//
//   node --test test/chat-check-service.test.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';

import { createAutoReports } from '../server/autoReports.js';
import {
  CHAT_CHECK_TRY_SENTENCE, chatCheckAuditField, createChatCheck, readChatCheckSettings,
} from '../server/chatCheck.js';
import { CHAT_CHECK_FILE, chatCheckSenderKey } from '../server/chatCheckStore.js';
import { createChatCoolOffs } from '../server/chatCoolOffs.js';

const START = Date.UTC(2026, 10, 10, 12, 0, 0);
const MIN = 60_000;
const KEY = 'chat-check-dedicated-test-key';

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise((resolve) => { setImmediate(resolve); });
};

// Fake time: timers fire only inside advance(), in time order, with promises settled after each.
function fakeClock(start = START) {
  let t = start;
  let seq = 0;
  const queue = new Map();
  return {
    now: () => t,
    set: (ms) => { t = ms; },
    timers: {
      set(fn, ms) { const id = ++seq; queue.set(id, { at: t + Math.max(0, ms), fn }); return id; },
      clear(id) { queue.delete(id); },
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let pick = null;
        for (const [id, item] of queue) if (item.at <= end && (!pick || item.at < pick[1].at)) pick = [id, item];
        if (!pick) break;
        queue.delete(pick[0]);
        t = Math.max(t, pick[1].at);
        pick[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
    pending: () => queue.size,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// The provider: each call is held until the test answers it, unless `auto` answers at once.
function fakeProvider() {
  const p = {
    calls: [],
    auto: { verdict: 'ok', category: 'none', cost: 150 },
    impl(input, options) {
      const call = { input, options, ...deferred() };
      p.calls.push(call);
      options.signal?.addEventListener('abort', () => {
        options.onUsage?.(null);
        call.reject(Object.assign(new Error('aborted'), { code: 'provider_unavailable', timeout: true }));
      }, { once: true });
      if (p.auto) {
        const a = p.auto;
        if (a.status) p.fail(call, a.status, a.extra);
        else if (a.unclear) p.unclear(call, a.truncated);
        else p.answer(call, a.verdict, a.category, a.cost, a.extra);
      }
      return call.promise;
    },
    answer(call, verdict, category, cost = 150, extra = {}) {
      call.options.onUsage(cost);
      call.resolve({ verdict, category, model: call.options.model, provider: extra.provider ?? 'Google', reasoningTokens: 0, ...extra });
    },
    fail(call, httpStatus, extra = {}) {
      call.options.onUsage(0);
      call.reject(Object.assign(new Error('provider_unavailable'), { code: 'provider_unavailable', httpStatus, ...extra }));
    },
    unclear(call, truncated = false) {
      call.options.onUsage(150);
      call.reject(Object.assign(new Error('unclear'), { code: 'unclear', ...(truncated ? { truncated: true } : {}) }));
    },
  };
  return p;
}

function memoryRateOk(clock) {
  const hits = new Map();
  return (key, max = 8, windowMs = 60_000) => {
    const t = clock.now();
    const list = (hits.get(key) || []).filter((ts) => t - ts < windowMs);
    if (list.length >= max) { hits.set(key, list); return false; }
    list.push(t);
    hits.set(key, list);
    return true;
  };
}

const senderKeys = (u) => {
  const keys = [];
  if (u?.profileId) keys.push(`pb:${u.profileId}`);
  if (u?.deviceKey) keys.push(`dev:${u.deviceKey}`);
  if (!keys.length && u?.ip) keys.push(`ip:${u.ip}`);
  return keys;
};

function makeRoom(code, extra = {}) {
  return { code, audience: 'kid_safe', users: new Map(), chat: [], ...extra };
}
const guest = (id, extra = {}) => ({ id, name: `Guest ${id}`, deviceKey: `dev-${id}`, ip: '10.0.0.1', ...extra });
const account = (id, extra = {}) => ({ id, name: `Kid ${id}`, profileId: `pid_${id}`, ip: '10.0.0.2', ...extra });

function setup(t, { env = {}, key = KEY, auto, ...over } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-check-service-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = fakeClock(over.start ?? START);
  const provider = fakeProvider();
  if (auto !== undefined) provider.auto = auto;
  const logs = { info: [], warn: [] };
  const seen = { modEvents: [], hostAlerts: [], supportNotes: [], webhooks: [], filed: [], broadcasts: [] };
  const reports = createAutoReports({
    now: clock.now,
    fileReport: (args) => { seen.filed.push(args); return { id: seen.filed.length }; },
    updateReport: () => true,
    warn: () => {},
    label: 'room chat',
    fileArgs: (ctx, kind, parts, urgent, lines, reason) => ({ kind: 'chat', autoKind: kind, urgent, reason, chatContext: lines, chat: ctx.chat }),
  });
  const coolOffs = createChatCoolOffs({ now: clock.now });
  const rooms = new Map();
  const reportCtx = (msg, chat) => {
    const pid = msg.user.profileId || senderKeys(msg.user)[0];
    return {
      pid, key: `chat:${msg.room.code}`, room: msg.room.code, mine: 0, order: [pid], names: [msg.user.name],
      parties: [{ key: senderKeys(msg.user)[0] || null, name: msg.user.name }], contextLines: () => [], chat,
    };
  };
  const options = {
    dataDir: dir,
    env: { ...(key ? { CHAT_CHECK_OPENROUTER_API_KEY: key } : {}), ...env },
    now: clock.now,
    timers: clock.timers,
    checkImpl: provider.impl,
    coolOffs,
    senderKeys,
    reports,
    reportCtx,
    rooms,
    modEvent: (...args) => seen.modEvents.push(args),
    hostAlert: (...args) => seen.hostAlerts.push(args),
    supportNote: (msg) => seen.supportNotes.push(msg.user.id),
    broadcast: (...args) => seen.broadcasts.push(args), // never used: rooms are never told
    rateOk: memoryRateOk(clock),
    isHost: (room, u) => Boolean(u?.profileId && u.profileId === room.ownerProfileId),
    fetchImpl: async (url, init) => { seen.webhooks.push({ url, body: JSON.parse(init.body), init }); return new Response('ok'); },
    log: { info: (line) => logs.info.push(line), warn: (line) => logs.warn.push(line) },
    ...over,
  };
  delete options.start;
  const service = createChatCheck(options);
  return { dir, clock, provider, logs, seen, coolOffs, rooms, service, file: join(dir, CHAT_CHECK_FILE) };
}

test('construction does no I/O; legacy only with the gate off and no key; the key forces the gate on', async (t) => {
  // Every env unset: legacy, no file, no timer.
  const a = setup(t, { key: '' });
  assert.equal(a.service.gateOn, false);
  assert.equal(a.clock.pending(), 0);
  assert.deepEqual(readdirSync(a.dir), []);
  assert.deepEqual(a.service.state(), { mode: 'legacy', reason: null, since: START });
  assert.deepEqual(await a.service.check(makeRoom('AAAAAA'), guest('g1'), 'hi'), { fallback: 'not_configured' });
  const status = a.service.adminStatus();
  assert.equal(status.config.key, false);
  assert.equal(status.state.text, 'Old word filter (gate off)');
  a.service.noteUnchecked();
  a.service.scrub('pid_x');
  await a.service.stop();
  assert.deepEqual(readdirSync(a.dir), [], 'with no key nothing is ever written');
  assert.equal(a.provider.calls.length, 0);
  assert.deepEqual(a.service.bootLines('worker'), []);

  // The gate flag alone: the strict filters, not configured.
  const b = setup(t, { key: '', env: { CHAT_GATE_ENABLED: 'true' } });
  assert.equal(b.service.gateOn, true);
  assert.equal(b.service.state().mode, 'filters');
  assert.equal(b.service.state().reason, 'not_configured');
  assert.equal(b.service.adminStatus().state.text, 'no dedicated OpenRouter key');
  assert.deepEqual(b.service.bootLines('worker'), ['[chat-check] gate on (worker); AI check off: no dedicated key (strict filters)']);
  assert.deepEqual(readdirSync(b.dir), []);

  // Only the shared OPENROUTER_API_KEY: no AI check (it never borrows that key).
  const c = setup(t, { key: '', env: { OPENROUTER_API_KEY: 'shared-key', CHAT_GATE_ENABLED: 'true' } });
  assert.equal(c.service.keySet, false);
  assert.equal(c.service.state().reason, 'not_configured');

  // The key with CHAT_GATE_ENABLED=false and CHAT_CHECK_ENABLED=false: the gate still runs (D6).
  const d = setup(t, { env: { CHAT_GATE_ENABLED: 'false', CHAT_CHECK_ENABLED: 'false' } });
  assert.equal(d.service.gateOn, true);
  assert.deepEqual(d.service.state(), { mode: 'filters', reason: 'switched_off', since: START });
  assert.deepEqual(d.service.bootLines('worker'), ['[chat-check] gate on (worker); AI check off: switched off in the server settings (strict filters) (the gate runs because the AI check needs it)']);
  assert.deepEqual(await d.service.check(makeRoom('AAAAAA'), guest('g1'), 'hi'), { fallback: 'switched_off' });
  assert.equal(d.provider.calls.length, 0, 'switched off: the provider is never called');
  assert.equal(existsSync(d.file), false);

  // The key: the AI check.
  const e = setup(t);
  assert.equal(e.clock.pending(), 0, 'no timer until the first look');
  assert.deepEqual(readdirSync(e.dir), []);
  assert.equal(e.service.state().mode, 'checked');
  assert.deepEqual(readdirSync(e.dir), [], 'a look does not create the ledger');
  assert.deepEqual(e.service.bootLines('worker'), ['[chat-check] gate on (worker); AI check on (anthropic/claude-haiku-5.5, fallback openai/gpt-oss-safeguard-20b, providers google-vertex,amazon-bedrock); $20.00 a month (the gate runs because the AI check needs it)']);
  const f = setup(t, { env: { CHAT_GATE_ENABLED: 'true', CHAT_CHECK_MODEL: 'google/gemini-3.1-flash-lite' } });
  assert.equal(f.service.bootLines('inline').length, 2);
  assert.match(f.service.bootLines('inline')[1], /Safety Retention/);
  assert.match(f.service.bootLines('inline')[0], /^\[chat-check\] gate on \(inline\); AI check on \(google\/gemini-3\.1-flash-lite,/);
});

test('settings: defaults, ranges, an empty fallback, provider slugs, https webhooks, test-only small limits', () => {
  const logs = [];
  const s = readChatCheckSettings({}, (l) => logs.push(l));
  assert.deepEqual({ ...s, providerOrder: [...s.providerOrder] }, {
    gateFlag: false, enabled: true, apiKey: '', model: 'anthropic/claude-haiku-5.5', fallbackModel: 'openai/gpt-oss-safeguard-20b',
    providerOrder: ['google-vertex', 'amazon-bedrock'], capMicroUsd: 20_000_000, dayFloor: 0.5, dailyAccount: 600, dailyGuest: 400,
    dailyIp: 5000, reserveMicroUsd: 1000, webhookUrl: '',
  });
  assert.deepEqual(logs, []);
  const odd = readChatCheckSettings({
    CHAT_CHECK_ENABLED: 'nope', CHAT_CHECK_GLOBAL_MONTHLY_USD: '5000', CHAT_CHECK_DAY_FLOOR: '2', CHAT_CHECK_DAILY_PER_ACCOUNT: '2',
    CHAT_CHECK_MAX_CHECK_USD: '1', CHAT_CHECK_MODEL: 'bad model', CHAT_CHECK_FALLBACK_MODEL: '', CHAT_CHECK_PROVIDER_ORDER: 'a,b,c,d,e',
    MOD_ALERT_WEBHOOK_URL: 'http://hooks.example/x', OPENROUTER_API_KEY: 'shared',
  }, (l) => logs.push(l));
  assert.equal(odd.enabled, true);
  assert.equal(odd.capMicroUsd, 20_000_000);
  assert.equal(odd.dayFloor, 0.5);
  assert.equal(odd.dailyAccount, 600);
  assert.equal(odd.reserveMicroUsd, 1000);
  assert.equal(odd.model, 'anthropic/claude-haiku-5.5');
  assert.equal(odd.fallbackModel, '', 'an explicitly empty fallback means no fallback');
  assert.deepEqual(odd.providerOrder, ['google-vertex', 'amazon-bedrock']);
  assert.equal(odd.webhookUrl, '', 'only https');
  assert.equal(odd.apiKey, '', 'never the shared key');
  assert.equal(logs.length, 8);
  const test1 = readChatCheckSettings({ NODE_ENV: 'test', CHAT_CHECK_DAILY_PER_ACCOUNT: '2', CHAT_CHECK_DAILY_PER_GUEST: '1', CHAT_CHECK_DAILY_PER_IP: '3', CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.002', CHAT_CHECK_PROVIDER_ORDER: 'amazon-bedrock, google-vertex', MOD_ALERT_WEBHOOK_URL: 'https://ntfy.example/topic' });
  assert.deepEqual([test1.dailyAccount, test1.dailyGuest, test1.dailyIp, test1.capMicroUsd], [2, 1, 3, 2000]);
  assert.deepEqual(test1.providerOrder, ['amazon-bedrock', 'google-vertex']);
  assert.equal(test1.webhookUrl, 'https://ntfy.example/topic');
  assert.equal(readChatCheckSettings({ CHAT_CHECK_ENABLED: 'false' }).enabled, false);
});

test('the state machine, row by row, in order', async (t) => {
  // Row 4: a ledger that cannot be read fails closed.
  const broken = setup(t);
  writeFileSync(broken.file, 'not json');
  assert.deepEqual(broken.service.state().reason, 'ledger');
  assert.equal(broken.service.adminStatus().state.text, "the spend ledger can't be written");
  // Row 3 comes before row 4.
  const off = setup(t, { env: { CHAT_CHECK_ENABLED: 'false' } });
  writeFileSync(off.file, 'not json');
  assert.equal(off.service.state().reason, 'switched_off');
  // Row 7: a cap of 0 means no AI check at all.
  const zero = setup(t, { env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0' } });
  assert.equal(zero.service.state().reason, 'budget');
  // Row 5: a reported cost above the reservation latches the cost guard until a restart.
  const guard = setup(t, { auto: { verdict: 'ok', category: 'none', cost: 5000 } });
  const room = makeRoom('PUBLIC');
  assert.equal((await guard.service.check(room, guest('g1'), 'hi')).verdict, 'ok', 'the verdict that cost too much still counts');
  assert.equal(guard.service.state().reason, 'cost_guard');
  assert.ok(guard.logs.warn.some((l) => l.includes('cost more than its reservation')));
  await guard.clock.advance(24 * 60 * MIN);
  assert.equal(guard.service.state().reason, 'cost_guard');
  // Row 8: the day's share. A $0.03 month with F = 1 on November 10 keeps 20 even days of $0.001 for later, so
  // today may spend $0.01: ten checks of $0.001. Tomorrow keeps 19 and may spend the one left over.
  const share = setup(t, { env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.03', CHAT_CHECK_DAY_FLOOR: '1' }, auto: { verdict: 'ok', category: 'none', cost: 1000 } });
  assert.equal(share.service.state().mode, 'checked');
  for (let i = 0; i < 10; i += 1) assert.equal((await share.service.check(room, guest(`g${i}`), `m${i}`)).verdict, 'ok');
  assert.deepEqual(share.service.state().reason, 'day_share');
  assert.equal(share.service.adminStatus().state.text, "today's share is used up; back at 00:00 UTC");
  assert.equal(share.service.adminStatus().day.share, 0.01);
  assert.deepEqual(await share.service.check(room, guest('g1'), 'eleven'), { fallback: 'day_share' });
  assert.equal(share.provider.calls.length, 10);
  await share.clock.advance(12 * 60 * MIN); // past 00:00 UTC
  assert.equal(share.service.state().mode, 'checked');
  assert.ok(share.logs.info.includes('[chat-check] checking every message again'));
  assert.ok(share.logs.info.some((l) => /^\[chat-check\] strict filters: day_share \(2026-11-10T12:00Z\)$/.test(l)));
  // Nothing was ever sent to a room.
  for (const s of [broken, off, zero, guard, share]) assert.deepEqual(s.seen.broadcasts, []);
});

test('the breaker: 402 and 403 with a limit source 30 min, 401 60 min, 429 1 min, five failures 5, 15, then 60 min', async (t) => {
  const room = makeRoom('PUBLIC');
  const cases = [
    [402, {}, 'key_limit', 30],
    [403, { limitSource: 'key' }, 'key_limit', 30],
    [401, {}, 'bad_key', 60],
    [429, {}, 'provider', 1],
  ];
  for (const [status, extra, reason, minutes] of cases) {
    const s = setup(t, { auto: { status, extra } });
    assert.deepEqual(await s.service.check(room, guest('g1'), 'hi'), { givenBack: 'unchecked' });
    // A 429 is an availability status, so the fallback model was asked too; 401, 402 and 403 never are.
    assert.equal(s.provider.calls.length, status === 429 ? 2 : 1);
    assert.equal(s.service.state().reason, reason, `${status}`);
    assert.equal(s.service.adminStatus().breaker.reason, reason);
    const calls = s.provider.calls.length;
    assert.deepEqual(await s.service.check(room, guest('g1'), 'hi'), { fallback: reason });
    assert.equal(s.provider.calls.length, calls, 'no call while it is open');
    await s.clock.advance(minutes * MIN - 1000);
    assert.equal(s.service.state().reason, reason);
    await s.clock.advance(1000);
    assert.equal(s.service.state().mode, 'checked', `${status} closes after ${minutes} min`);
  }
  // Five other failures (a timeout or a 503) in a row.
  const s = setup(t, { auto: { status: 503 }, env: { CHAT_CHECK_FALLBACK_MODEL: '' } });
  const fiveFailures = async () => {
    for (let i = 0; i < 5; i += 1) assert.deepEqual(await s.service.check(room, guest(`g${i}`), 'hi'), { givenBack: 'unchecked' });
  };
  await fiveFailures();
  assert.equal(s.service.state().reason, 'provider');
  await s.clock.advance(5 * MIN);
  assert.equal(s.service.state().mode, 'checked');
  await fiveFailures();
  await s.clock.advance(15 * MIN - 1000);
  assert.equal(s.service.state().reason, 'provider', 'the second opening lasts 15 minutes');
  await s.clock.advance(1000);
  await fiveFailures();
  await s.clock.advance(60 * MIN - 1000);
  assert.equal(s.service.state().reason, 'provider', 'the third lasts 60');
  await s.clock.advance(1000);
  // A success resets the steps.
  s.provider.auto = { verdict: 'ok', category: 'none', cost: 100 };
  assert.equal((await s.service.check(room, guest('ok'), 'hi')).verdict, 'ok');
  s.provider.auto = { status: 503 };
  await fiveFailures();
  await s.clock.advance(5 * MIN);
  assert.equal(s.service.state().mode, 'checked', 'back to 5 minutes after a success');
  // An unclear verdict never counts toward the breaker.
  const u = setup(t, { auto: { unclear: true } });
  for (let i = 0; i < 8; i += 1) assert.deepEqual(await u.service.check(room, guest(`g${i}`), 'hmm'), { givenBack: 'unclear' });
  assert.equal(u.service.state().mode, 'checked');
  // No room hears of any of it: no broadcast, no event, no host alert, no note.
  assert.deepEqual([s.seen.broadcasts, s.seen.modEvents, s.seen.hostAlerts, s.seen.supportNotes], [[], [], [], []]);
});

test('limits: account, guest device, a deviceless guest counted by address, the network for guests only; refused, never filtered', async (t) => {
  const s = setup(t, { env: { NODE_ENV: 'test', CHAT_CHECK_DAILY_PER_ACCOUNT: '2', CHAT_CHECK_DAILY_PER_GUEST: '2', CHAT_CHECK_DAILY_PER_IP: '5' } });
  const room = makeRoom('PUBLIC');
  const kid = account('a1', { ip: '10.9.9.9' });
  assert.equal((await s.service.check(room, kid, 'one')).verdict, 'ok');
  assert.equal((await s.service.check(room, kid, 'two')).verdict, 'ok');
  assert.deepEqual(await s.service.check(room, kid, 'three'), { refused: 'daily_limit' }, 'D26: paused, not sent to the strict filters');
  assert.equal(s.provider.calls.length, 2);
  // The account's row is in the ledger by hash.
  s.service.stop();
  await s.service.stop();
  assert.equal(JSON.parse(readFileSync(s.file, 'utf8')).senders[chatCheckSenderKey('pid_a1')].checks, 2);

  const n = setup(t, { env: { NODE_ENV: 'test', CHAT_CHECK_DAILY_PER_ACCOUNT: '50', CHAT_CHECK_DAILY_PER_GUEST: '2', CHAT_CHECK_DAILY_PER_IP: '5' } });
  const ip = '10.1.1.1';
  // A guest's device: 2 a day.
  const g = guest('gd', { ip });
  await n.service.check(room, g, '1');
  await n.service.check(room, g, '2');
  assert.deepEqual(await n.service.check(room, g, '3'), { refused: 'daily_limit' });
  // Two guests without a device key on one address share the guest rate.
  const d1 = { id: 'd1', name: 'Guest d1', ip };
  const d2 = { id: 'd2', name: 'Guest d2', ip };
  await n.service.check(room, d1, '1');
  await n.service.check(room, d2, '2');
  assert.deepEqual(await n.service.check(room, d1, '3'), { refused: 'daily_limit' });
  // The network: 5 guest checks from the address, then every guest there is paused...
  await n.service.check(room, guest('gx', { ip }), '5');
  assert.deepEqual(await n.service.check(room, guest('gy', { ip }), '6'), { refused: 'network_limit' });
  // ...but an account on the same address chats on.
  assert.equal((await n.service.check(room, account('acc', { ip }), 'hi')).verdict, 'ok');
  assert.equal(n.provider.calls.length, 6);
  const limits = n.service.adminStatus().limits;
  assert.deepEqual(limits, { dailyAccount: 0, dailyGuest: 2, networkLimited: 1, busy: 0 });
  // Guest counters live in memory only: nothing about them is on disk.
  await n.service.stop();
  const text = readFileSync(n.file, 'utf8');
  assert.equal(text.includes(ip), false);
  assert.equal(text.includes('dev-gd'), false);
  // The next UTC day starts over.
  await n.clock.advance(24 * 60 * MIN);
  const fresh = setup(t, { env: { NODE_ENV: 'test', CHAT_CHECK_DAILY_PER_GUEST: '1' } });
  await fresh.service.check(room, g, '1');
  assert.deepEqual(await fresh.service.check(room, g, '2'), { refused: 'daily_limit' });
  await fresh.clock.advance(12 * 60 * MIN);
  assert.equal((await fresh.service.check(room, g, '3')).verdict, 'ok');
});

test('in-flight caps: per sender 3 (4 in a live round), per room 12, per address 24, site 64; a full cap hands back busy', async (t) => {
  const s = setup(t, { auto: null });
  const room = makeRoom('ROOMAA');
  const kid = guest('k');
  const held = [];
  for (let i = 0; i < 3; i += 1) held.push(s.service.check(room, kid, `m${i}`));
  await flush();
  assert.deepEqual(await s.service.check(room, kid, 'm3'), { givenBack: 'busy' });
  // In a live Draw & Guess round, four.
  const game = makeRoom('GAMEAA', { audience: 'friends', gameEnabled: true, game: { phase: 'playing' } });
  const player = guest('p');
  for (let i = 0; i < 4; i += 1) held.push(s.service.check(game, player, `guess ${i}`));
  await flush();
  assert.deepEqual(await s.service.check(game, player, 'guess 4'), { givenBack: 'busy' });
  // A room: 12 (three senders' worth already in ROOMAA).
  for (let i = 0; i < 9; i += 1) held.push(s.service.check(room, guest(`r${i}`, { ip: `10.2.0.${i}` }), 'hi'));
  await flush();
  assert.deepEqual(await s.service.check(room, guest('r-late', { ip: '10.2.1.1' }), 'hi'), { givenBack: 'busy' });
  // An address: 24 (3 + 4 already on 10.0.0.1).
  for (let i = 0; i < 17; i += 1) held.push(s.service.check(makeRoom(`IP${i}`), guest(`ip${i}`), 'hi'));
  await flush();
  assert.deepEqual(await s.service.check(makeRoom('IPNEXT'), guest('ip-late'), 'hi'), { givenBack: 'busy' });
  // The site: 64.
  const inFlight = s.service.adminStatus().inFlight;
  assert.equal(inFlight, 3 + 4 + 9 + 17);
  for (let i = inFlight; i < 64; i += 1) held.push(s.service.check(makeRoom(`S${i}`), guest(`s${i}`, { ip: `10.3.${i}.1` }), 'hi'));
  await flush();
  assert.equal(s.service.adminStatus().inFlight, 64);
  assert.deepEqual(await s.service.check(makeRoom('LAST'), guest('last', { ip: '10.4.0.1' }), 'hi'), { givenBack: 'busy' });
  assert.equal(s.service.adminStatus().limits.busy, 5);
  // Answering frees the slots.
  for (const call of s.provider.calls) s.provider.answer(call, 'ok', 'none', 100);
  await flush();
  for (const result of await Promise.all(held)) assert.equal(result.verdict, 'ok');
  assert.equal(s.service.adminStatus().inFlight, 0);
  assert.equal((await Promise.all([s.service.check(room, kid, 'again'), (async () => { await flush(); s.provider.answer(s.provider.calls.at(-1), 'ok', 'none'); })()]))[0].verdict, 'ok');
});

test('cool-offs are site-wide: a pause that began elsewhere refuses the check; the service never counts refusals itself', async (t) => {
  const s = setup(t);
  const kid = guest('g1');
  // The pipeline counted a hate refusal in room A (30 minutes on every key of the sender).
  assert.ok(s.coolOffs.noteRefusal(senderKeys(kid), 'hate'));
  assert.deepEqual(await s.service.check(makeRoom('ROOMBB'), kid, 'hello'), { refused: 'cooling_off' });
  assert.equal(s.provider.calls.length, 0);
  await s.clock.advance(30 * MIN);
  assert.equal((await s.service.check(makeRoom('ROOMBB'), kid, 'hello')).verdict, 'ok');
  // A refusal verdict does not start a cool-off here (the pipeline does that at release).
  s.provider.auto = { verdict: 'refuse', category: 'hate', cost: 100 };
  assert.deepEqual(await s.service.check(makeRoom('ROOMBB'), kid, 'x'), { verdict: 'refuse', category: 'hate', model: 'anthropic/claude-haiku-5.5', provider: 'Google' });
  assert.equal(s.coolOffs.coolingOff(senderKeys(kid)), 0);
});

test('the hedge: the primary slower than the hedge time gets one hedge with the order reversed; the first verdict wins; both are charged', async (t) => {
  const s = setup(t, { auto: null, env: { CHAT_CHECK_PROVIDER_ORDER: 'google-vertex,amazon-bedrock,azure' } });
  const room = makeRoom('HEDGEA');
  const pending = s.service.check(room, guest('g1'), 'hello there');
  await flush();
  assert.equal(s.provider.calls.length, 1);
  assert.deepEqual(s.provider.calls[0].options.order, ['google-vertex', 'amazon-bedrock', 'azure']);
  assert.equal(s.provider.calls[0].options.apiKey, KEY);
  await s.clock.advance(1499);
  assert.equal(s.provider.calls.length, 1, 'no hedge before 1,500 ms while fewer than 20 latencies are known');
  await s.clock.advance(1);
  assert.equal(s.provider.calls.length, 2);
  const hedge = s.provider.calls[1];
  assert.deepEqual(hedge.options.order, ['azure', 'amazon-bedrock', 'google-vertex']);
  assert.equal(hedge.options.model, 'anthropic/claude-haiku-5.5');
  s.provider.answer(hedge, 'report', 'contact_request', 160, { provider: 'Amazon Bedrock' });
  const result = await pending;
  assert.deepEqual(result, { verdict: 'report', category: 'contact_request', model: 'anthropic/claude-haiku-5.5', provider: 'Amazon Bedrock' });
  // The slower call is left to finish and charged its real cost.
  s.provider.answer(s.provider.calls[0], 'ok', 'none', 140);
  await flush();
  const status = s.service.adminStatus();
  assert.equal(status.month.spent, 0.0003);
  assert.equal(status.month.hedged, 1);
  assert.equal(status.month.checks, 1);
  assert.equal(status.month.reported, 1);
  assert.equal(status.month.held, 0);

  // A provider that never answers: the deadline aborts both calls at 3 s and charges their whole reservations.
  const pending2 = s.service.check(room, guest('g2'), 'are you there');
  await flush();
  await s.clock.advance(3000);
  assert.deepEqual(await pending2, { givenBack: 'unchecked' });
  assert.equal(s.provider.calls.length, 4);
  // A late answer is ignored.
  s.provider.answer(s.provider.calls[2], 'ok', 'none', 1);
  await flush();
  assert.equal(s.service.adminStatus().month.spent, 0.0003 + 0.002);
  assert.equal(s.service.adminStatus().month.failed, 1);
});

test('the hedge time is the running p90 of recent latencies, between 600 and 1,500 ms; no hedge above 48 in flight or 80% spent', async (t) => {
  const s = setup(t, { auto: null });
  const room = makeRoom('P90AAA');
  // Twenty quick checks at 100 ms: the p90 is 100, so the hedge time is the 600 ms floor.
  for (let i = 0; i < 20; i += 1) {
    const pending = s.service.check(room, guest(`q${i}`, { ip: `10.5.0.${i}` }), 'hi');
    await flush();
    await s.clock.advance(100);
    s.provider.answer(s.provider.calls.at(-1), 'ok', 'none', 100);
    await pending;
  }
  const before = s.provider.calls.length;
  const slow = s.service.check(room, guest('slow', { ip: '10.6.0.1' }), 'hi');
  await flush();
  await s.clock.advance(599);
  assert.equal(s.provider.calls.length, before + 1);
  await s.clock.advance(1);
  assert.equal(s.provider.calls.length, before + 2, 'hedged at 600 ms');
  s.provider.answer(s.provider.calls.at(-1), 'ok', 'none', 100);
  await slow;
  s.provider.answer(s.provider.calls.at(-2), 'ok', 'none', 100);
  await flush();

  // Twenty slow checks at 2,900 ms push the p90 above the 1,500 ms ceiling.
  const t2 = setup(t, { auto: null });
  for (let i = 0; i < 20; i += 1) {
    const pending = t2.service.check(room, guest(`s${i}`, { ip: `10.7.0.${i}` }), 'hi');
    await flush();
    await t2.clock.advance(2900);
    for (const call of t2.provider.calls.slice(-2)) t2.provider.answer(call, 'ok', 'none', 100);
    await pending;
  }
  const n = t2.provider.calls.length;
  const p = t2.service.check(room, guest('z', { ip: '10.8.0.1' }), 'hi');
  await flush();
  await t2.clock.advance(1499);
  assert.equal(t2.provider.calls.length, n + 1);
  await t2.clock.advance(1);
  assert.equal(t2.provider.calls.length, n + 2, 'never later than 1,500 ms');
  for (const call of t2.provider.calls.slice(-2)) t2.provider.answer(call, 'ok', 'none', 100);
  await p;

  // Past 80% of the month: no hedge.
  const rich = setup(t, { auto: { verdict: 'ok', category: 'none', cost: 1000 }, env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.01', CHAT_CHECK_DAY_FLOOR: '0' } });
  for (let i = 0; i < 8; i += 1) await rich.service.check(room, guest(`r${i}`, { ip: `10.9.0.${i}` }), 'hi');
  rich.provider.auto = null;
  const late = rich.service.check(room, guest('late', { ip: '10.9.1.1' }), 'hi');
  await flush();
  await rich.clock.advance(2000);
  assert.equal(rich.provider.calls.length, 9, 'no hedge at 80% spent');
  rich.provider.answer(rich.provider.calls.at(-1), 'ok', 'none', 100);
  await late;

  // 48 or more in flight: no hedge.
  const busy = setup(t, { auto: null });
  const held = [];
  for (let i = 0; i < 48; i += 1) held.push(busy.service.check(makeRoom(`B${i}`), guest(`b${i}`, { ip: `10.10.${i}.1` }), 'hi'));
  await flush();
  await busy.clock.advance(1600);
  assert.equal(busy.provider.calls.length, 48, 'no hedges while 48 are in flight');
  for (const call of busy.provider.calls) busy.provider.answer(call, 'ok', 'none', 100);
  await Promise.all(held);
});

test('the fallback model: once, under its own reservation, after an error status before 1,950 ms; never after 401/402/403 or a timeout', async (t) => {
  const s = setup(t, { auto: null });
  const room = makeRoom('FALLBK');
  const pending = s.service.check(room, guest('g1'), 'hi');
  await flush();
  await s.clock.advance(300);
  s.provider.fail(s.provider.calls[0], 503);
  await flush();
  assert.equal(s.provider.calls.length, 2);
  assert.equal(s.provider.calls[1].options.model, 'openai/gpt-oss-safeguard-20b');
  assert.deepEqual(s.provider.calls[1].options.order, ['google-vertex', 'amazon-bedrock']);
  s.provider.answer(s.provider.calls[1], 'ok', 'none', 90);
  assert.deepEqual(await pending, { verdict: 'ok', category: 'none', model: 'openai/gpt-oss-safeguard-20b', provider: 'Google' });
  assert.equal(s.service.adminStatus().month.spent, 0.00009);
  assert.equal(s.service.state().mode, 'checked', 'the check succeeded: nothing counts toward the breaker');
  // After 1,950 ms (a hedge went out at 1,500 and fails too), or after a 401: no fallback; handed back.
  for (const [delay, status] of [[1950, 503], [100, 401]]) {
    const r = setup(t, { auto: null });
    const p = r.service.check(room, guest('g2'), 'hi');
    await flush();
    await r.clock.advance(delay);
    for (const c of r.provider.calls) r.provider.fail(c, status);
    assert.deepEqual(await p, { givenBack: 'unchecked' });
    assert.equal(r.provider.calls.filter((c) => c.options.model.startsWith('openai/')).length, 0, `no fallback (${delay} ms, ${status})`);
  }
  // A timeout is never retried on the fallback model: the deadline ends the check.
  const slow = setup(t, { auto: null });
  const ps = slow.service.check(room, guest('g5'), 'hi');
  await flush();
  await slow.clock.advance(3000);
  assert.deepEqual(await ps, { givenBack: 'unchecked' });
  assert.equal(slow.provider.calls.filter((c) => c.options.model.startsWith('openai/')).length, 0);
  // A 403 without a limit source comes back from the provider as a declined refusal: refused, no breaker count.
  const d = setup(t, { auto: { verdict: 'refuse', category: 'other', cost: 0, extra: { declined: true, provider: null } } });
  assert.deepEqual(await d.service.check(room, guest('g3'), 'x'), { verdict: 'refuse', category: 'other', model: 'anthropic/claude-haiku-5.5', provider: null, declined: true });
  assert.equal(d.service.adminStatus().month.declined, 1);
  assert.equal(d.service.adminStatus().month.refused, 1);
  // A cut reply: unclear and truncated.
  const cut = setup(t, { auto: { unclear: true, truncated: true } });
  assert.deepEqual(await cut.service.check(room, guest('g4'), 'x'), { givenBack: 'unclear' });
  const m = cut.service.adminStatus().month;
  assert.deepEqual([m.unclear, m.truncated, m.givenBack, m.failed], [1, 1, 1, 0]);
});

test('the input: letters and host flags from the room buffer, the room kind, no names or ids', async (t) => {
  const s = setup(t);
  const owner = account('own');
  const room = makeRoom('PRIVAT', { audience: 'friends', ownerProfileId: owner.profileId });
  room.users.set(owner.id, owner);
  room.chat.push({ id: 1, user: { id: owner.id, name: owner.name }, message: 'welcome to my room', ts: START - 5 * MIN });
  room.chat.push({ id: 2, user: { id: 'gone', name: 'Old Friend' }, message: 'thanks!', ts: START - 4 * MIN });
  room.chat.push({ id: 3, user: { id: 'sys', name: 'Drawesome' }, message: 'Round 1', ts: START - 3 * MIN, system: true });
  const kid = account('kid');
  await s.service.check(room, kid, 'what should we draw');
  const input = s.provider.calls[0].input;
  assert.deepEqual(input, {
    lines: [{ p: 'A', host: true, t: 'welcome to my room' }, { p: 'B', host: false, t: 'thanks!' }],
    next: { room: 'private', p: 'C', host: false, t: 'what should we draw' },
  });
  const raw = JSON.stringify(input);
  for (const secret of ['PRIVAT', owner.name, 'Old Friend', 'pid_', kid.name]) assert.equal(raw.includes(secret), false);
  // The pipeline's own room kind wins when it passes one.
  await s.service.check(makeRoom('ARTIST', { audience: 'artist_public' }), guest('g'), 'nice');
  assert.equal(s.provider.calls[1].input.next.room, 'public');
  await s.service.check(room, guest('g2'), 'nice', { publicRoom: true });
  assert.equal(s.provider.calls[2].input.next.room, 'public');
});

test('reports: kinds and urgency, hate urgent; personal information never stored; hosts get labels only', async (t) => {
  const s = setup(t, { env: { MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  const room = makeRoom('FRIEND', { audience: 'friends' });
  const kid = guest('g1');
  const msg = (message) => ({ room, roomId: room.code, user: kid, message, state: { mode: 'checked' } });
  const refuse = (category, extra = {}) => ({ refused: category, by: 'check', check: { verdict: 'refuse', category, model: 'anthropic/claude-haiku-5.5', ...extra }, clean: '' });

  s.service.noteRefused(msg('you are all [slur]'), refuse('hate'));
  let r = s.seen.filed.at(-1);
  assert.equal(r.autoKind, 'blocked');
  assert.equal(r.urgent, true, 'hate is urgent');
  assert.equal(r.chatContext.at(-1).message, 'you are all [slur]');
  assert.equal(r.chat.category, 'hate');
  assert.deepEqual(s.seen.modEvents.at(-1).slice(1), ['Guest g1', 'you are all [slur]', 'refuse', 'hate', 'check']);
  assert.deepEqual(s.seen.hostAlerts.at(-1).slice(1), [kid, 'Chat message stopped (unkind)']);
  await flush();
  assert.equal(s.seen.webhooks.length, 1);
  assert.deepEqual(s.seen.webhooks[0].body, { text: 'Drawesome: an urgent chat report is waiting in the moderation console.' });

  for (const category of ['sexual', 'grooming', 'threat', 'contact_request']) {
    s.service.noteRefused(msg(`line ${category}`), refuse(category));
    assert.equal(s.seen.filed.at(-1).urgent, true, category);
  }
  // Each kind and sender files once; later lines grow the open report. A new sender files anew.
  const other = guest('g2', { deviceKey: 'dev-g2' });
  s.service.noteRefused({ ...msg('mean'), user: other }, refuse('bullying'));
  assert.equal(s.seen.filed.at(-1).urgent, false, 'bullying is not urgent');
  s.service.noteRefused({ ...msg('hmm'), user: guest('g3') }, refuse('other'));
  assert.equal(s.seen.filed.at(-1).urgent, false);
  await flush();
  assert.equal(s.seen.webhooks.length, 1, 'the urgent webhook waits 5 minutes');

  // Personal information: no text anywhere; a signals report after the third in a day.
  const before = s.seen.filed.length;
  const pi = guest('pi');
  for (let i = 0; i < 3; i += 1) s.service.noteRefused({ ...msg(`i live at ${i} oak street`), user: pi }, refuse('personal_info'));
  assert.equal(s.seen.filed.length, before + 1);
  r = s.seen.filed.at(-1);
  assert.equal(r.autoKind, 'signals');
  assert.equal(r.urgent, false);
  assert.ok(r.chatContext.every((line) => line.message === '[personal information removed]'));
  assert.equal(JSON.stringify(s.seen.filed).includes('oak street'), false, 'D15: never stored');
  assert.deepEqual(s.seen.modEvents.at(-1).slice(1), ['Guest pi', null, 'refuse', 'personal_info', 'check']);
  assert.equal(s.seen.hostAlerts.at(-1)[2], 'Chat message stopped (personal information)');
  // A declined refusal is reported as such.
  s.service.noteRefused({ ...msg('weird'), user: guest('dc') }, refuse('other', { declined: true }));
  assert.match(s.seen.filed.at(-1).reason, /declined by the checking service/);

  // Delivered with a report: grooming and self_harm are urgent; self_harm sends the support note.
  const deliver = (category, user) => s.service.noteDelivered({ ...msg('a line'), user }, { id: 9, user: { name: user.name }, message: 'a line' }, { deliver: 'a line', check: { verdict: 'report', category, model: 'm' } });
  deliver('grooming', guest('gr'));
  assert.deepEqual([s.seen.filed.at(-1).autoKind, s.seen.filed.at(-1).urgent], ['alert', true]);
  assert.equal(s.seen.hostAlerts.at(-1)[2], 'Chat message flagged (not OK here)');
  deliver('self_harm', guest('sh'));
  assert.equal(s.seen.filed.at(-1).urgent, true);
  assert.deepEqual(s.seen.supportNotes, ['sh']);
  deliver('none', guest('nn'));
  assert.equal(s.seen.filed.at(-1).urgent, false);
  // An ok verdict, or a delivery without a check, files nothing here.
  const count = s.seen.filed.length;
  s.service.noteDelivered(msg('fine'), { id: 1 }, { deliver: 'fine', check: { verdict: 'ok', category: 'none' } });
  s.service.noteDelivered(msg('fine'), { id: 1 }, { deliver: 'fine', unchecked: 'provider' });
  s.service.noteRefused(msg('x'), { refused: 'contact_details', by: 'gate' });
  assert.equal(s.seen.filed.length, count);
  // Host alerts never carry the text or a category word.
  for (const [, , reason] of s.seen.hostAlerts) assert.match(reason, /^Chat message (stopped|flagged) \((personal information|contact details|unkind|not OK here)\)$/);
  // The audit field of a checked delivery.
  assert.deepEqual(chatCheckAuditField({ verdict: 'report', category: 'grooming', model: 'm' }), { check: { v: 'report', c: 'grooming', m: 'm' } });
  assert.deepEqual(chatCheckAuditField(null), {});
  assert.deepEqual(s.seen.broadcasts, []);
});

test('the webhook: https only, one fixed sentence, at most one urgent per 5 minutes; failures logged once an hour', async (t) => {
  const failing = setup(t, { env: { MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' }, fetchImpl: async () => { throw new Error('down'); } });
  failing.service.noteUrgentReport();
  await flush();
  await failing.clock.advance(5 * MIN);
  failing.service.noteUrgentReport();
  await flush();
  assert.deepEqual(failing.logs.warn.filter((l) => l.includes('webhook')), ['[chat-check] the moderator alert webhook failed']);
  const s = setup(t, { env: { MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  s.service.noteUrgentReport();
  s.service.noteUrgentReport();
  await flush();
  assert.equal(s.seen.webhooks.length, 1);
  assert.equal(s.seen.webhooks[0].url, 'https://hooks.example/x');
  assert.equal(s.seen.webhooks[0].init.method, 'POST');
  assert.equal(s.seen.webhooks[0].init.redirect, 'error');
  await s.clock.advance(5 * MIN);
  s.service.noteUrgentReport();
  await flush();
  assert.equal(s.seen.webhooks.length, 2);
  const none = setup(t, { env: { MOD_ALERT_WEBHOOK_URL: 'http://hooks.example/x' } });
  none.service.noteUrgentReport();
  await flush();
  assert.equal(none.seen.webhooks.length, 0);
});

test('budget alerts: 50, 80 and 100% each once, in the log and the webhook; 100% while spent is under the cap', async (t) => {
  // A $0.002 cap, $0.001 reservations and $0.0003 a check (spec 10.2 item 8).
  const s = setup(t, {
    auto: { verdict: 'ok', category: 'none', cost: 300 },
    env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.002', CHAT_CHECK_DAY_FLOOR: '0', MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' },
  });
  const room = makeRoom('BUDGET');
  const results = [];
  for (let i = 0; i < 6; i += 1) results.push(await s.service.check(room, guest(`g${i}`), 'hi'));
  await flush();
  assert.deepEqual(results.map((r) => r.verdict || r.fallback), ['ok', 'ok', 'ok', 'ok', 'budget', 'budget']);
  const status = s.service.adminStatus();
  assert.equal(status.month.spent, 0.0012);
  assert.ok(status.month.spent < status.month.cap, 'spent stays under the cap');
  assert.equal(status.state.reason, 'budget');
  assert.match(status.state.text, /^this month's \$0\.00 is used up; back on December 1$/);
  assert.ok(status.alerts[50] && status.alerts[80] && status.alerts[100]);
  const lines = s.logs.warn.filter((l) => / chat-check budget used /.test(l));
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^\[chat-check\] 50% of this month's \$0\.00 chat-check budget used \(\$0\.00\); about \d[\d,]* checks left; at this rate/);
  assert.match(lines[2], /^\[chat-check\] 100% .* AI checks are paused until 2026-12-01: chat uses the strict filters\.$/);
  const texts = s.seen.webhooks.map((w) => w.body.text);
  assert.deepEqual(texts, [
    "Drawesome: chat checks have used 50% of this month's budget.",
    "Drawesome: chat checks have used 80% of this month's budget.",
    "Drawesome: chat checks have used 100% of this month's budget. Chat now uses the strict filters until the 1st.",
  ]);
  for (const w of s.seen.webhooks) assert.deepEqual(Object.keys(w.body), ['text']);
  // A restart does not repeat them.
  await s.service.stop();
  const again = createChatCheck({
    dataDir: s.dir, env: { CHAT_CHECK_OPENROUTER_API_KEY: KEY, CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.002', CHAT_CHECK_DAY_FLOOR: '0' },
    now: s.clock.now, timers: s.clock.timers, checkImpl: s.provider.impl, log: { info: () => {}, warn: (l) => s.logs.warn.push(l) },
  });
  assert.equal(again.state().reason, 'budget');
  assert.equal(s.logs.warn.filter((l) => / chat-check budget used /.test(l)).length, 3);
  // A real-size month: the log line names the checks left (at this month's own average) and when it runs out.
  const big = setup(t, { auto: { verdict: 'ok', category: 'none', cost: 40_000 }, env: { CHAT_CHECK_MAX_CHECK_USD: '0.05', CHAT_CHECK_DAY_FLOOR: '0' } });
  for (let i = 0; i < 250; i += 1) await big.service.check(room, guest(`b${i}`, { ip: `10.11.${i % 200}.${i}` }), 'hi');
  const fifty = big.logs.warn.find((l) => l.startsWith('[chat-check] 50%'));
  assert.match(fifty, /^\[chat-check\] 50% of this month's \$20\.00 chat-check budget used \(\$10\.00\); about 250 checks left; at this rate it runs out on 2026-11-(19|20)\.$/);
});

test('the fallback alert: 10 minutes on the strict filters for a provider outage, after checking; none for day_share or switched_off', async (t) => {
  const s = setup(t, { auto: { status: 503 }, env: { CHAT_CHECK_FALLBACK_MODEL: '', MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  const room = makeRoom('OUTAGE');
  assert.equal(s.service.state().mode, 'checked');
  for (let i = 0; i < 5; i += 1) await s.service.check(room, guest(`g${i}`), 'hi');
  assert.equal(s.service.state().reason, 'provider');
  // The 5-minute breaker closes and opens again, so the outage lasts.
  await s.clock.advance(5 * MIN);
  for (let i = 0; i < 5; i += 1) await s.service.check(room, guest(`h${i}`), 'hi');
  await s.clock.advance(9 * MIN);
  assert.equal(s.service.adminStatus().fallbackAlert, null);
  await s.clock.advance(MIN);
  const status = s.service.adminStatus();
  assert.equal(status.fallbackAlert.reason, 'provider');
  assert.equal(status.fallbackAlert.text, "the checking service isn't answering");
  assert.deepEqual(s.logs.warn.filter((l) => l.startsWith('[chat-check] AI checks are not running')), ["[chat-check] AI checks are not running: the checking service isn't answering. Chat uses the strict filters."]);
  assert.deepEqual(s.seen.webhooks.map((w) => w.body), [{ text: "Drawesome: chat checks are not running (the checking service isn't answering); chat uses the strict filters." }]);
  assert.deepEqual([s.seen.broadcasts, s.seen.modEvents, s.seen.hostAlerts, s.seen.supportNotes], [[], [], [], []]);
  // At most once an hour: a second episode within the hour logs but sends no second webhook.
  s.provider.auto = { verdict: 'ok', category: 'none', cost: 100 };
  await s.clock.advance(60 * MIN);
  assert.equal(s.service.state().mode, 'checked');
  s.provider.auto = { status: 503 };
  for (let i = 0; i < 5; i += 1) await s.service.check(room, guest(`k${i}`), 'hi');
  await s.clock.advance(5 * MIN);
  for (let i = 0; i < 5; i += 1) await s.service.check(room, guest(`l${i}`), 'hi');
  await s.clock.advance(15 * MIN);
  assert.equal(s.logs.warn.filter((l) => l.startsWith('[chat-check] AI checks are not running')).length, 2);
  assert.equal(s.seen.webhooks.length, 2, 'more than an hour after the first, so it goes');

  // The operator's switch and the day's share never raise it.
  const off = setup(t, { env: { CHAT_CHECK_ENABLED: 'false', MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  off.service.state();
  await off.clock.advance(30 * MIN);
  assert.equal(off.service.adminStatus().fallbackAlert, null);
  const share = setup(t, { auto: { verdict: 'ok', category: 'none', cost: 1000 }, env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.0105', CHAT_CHECK_DAY_FLOOR: '1', MOD_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  for (let i = 0; i < 3; i += 1) await share.service.check(room, guest('g'), 'hi');
  assert.equal(share.service.state().reason, 'day_share');
  await share.clock.advance(11 * MIN);
  assert.equal(share.service.adminStatus().fallbackAlert, null);
  assert.equal(share.seen.webhooks.length, 0);
});

test('stop() aborts the calls, hands every held message back as resting, and flushes the ledger', async (t) => {
  const s = setup(t, { auto: null });
  const room = makeRoom('STOPPP');
  const held = [s.service.check(room, guest('g1'), 'a'), s.service.check(room, guest('g2'), 'b'), s.service.check(makeRoom('OTHERR'), account('a'), 'c')];
  await flush();
  assert.equal(s.provider.calls.length, 3);
  const stopping = s.service.stop();
  assert.equal(s.service.stop(), stopping, 'idempotent');
  await stopping;
  assert.deepEqual(await Promise.all(held), [{ givenBack: 'resting' }, { givenBack: 'resting' }, { givenBack: 'resting' }]);
  assert.deepEqual(await s.service.check(room, guest('g3'), 'late'), { givenBack: 'resting' });
  const raw = JSON.parse(readFileSync(s.file, 'utf8'));
  assert.equal(raw.spent, 3000, 'the aborted calls are charged their whole reservations');
  assert.equal(raw.block, 0, 'a clean stop leaves no headroom block');
  assert.equal(s.clock.pending(), 0, 'no timer left behind');
});

test('scrub erases the ledger row and the cool-offs of the account; it refuses while the row may remain', async (t) => {
  const s = setup(t);
  const kid = account('erase');
  await s.service.check(makeRoom('ERASEE'), kid, 'hi');
  s.coolOffs.start(senderKeys(kid), 10 * MIN);
  await s.service.stop();
  assert.ok(readFileSync(s.file, 'utf8').includes(chatCheckSenderKey('pid_erase')));
  s.service.scrub('pid_erase');
  assert.equal(readFileSync(s.file, 'utf8').includes(chatCheckSenderKey('pid_erase')), false);
  assert.equal(s.coolOffs.coolingOff(['pb:pid_erase']), 0);
  // A damaged file holding the row: erasure refuses (the client keeps the account).
  const d = setup(t);
  writeFileSync(d.file, `{"broken": "${chatCheckSenderKey('pid_x')}"`);
  assert.throws(() => d.service.scrub('pid_x'), { code: 'storage_failed', status: 503 });
  assert.doesNotThrow(() => d.service.scrub('pid_y'));
});

test('admin routes: the status, Try one check (charged, 6 an hour) and lifting a cool-off, all behind the admin guard', async (t) => {
  const s = setup(t, {
    adminGuard: (req, res) => {
      if (req.get('x-admin-key') === 'admin') return true;
      res.status(401).json({ error: 'unauthorized' });
      return false;
    },
    gateStats: () => ({ mode: 'worker', queue: 2, restarts: 1, served: 99 }),
  });
  const app = express();
  app.use(express.json());
  s.service.registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, admin = true) => {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', ...(admin ? { 'x-admin-key': 'admin' } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
  };
  assert.equal((await call('GET', '/api/admin/chat-check', null, false)).status, 401);
  assert.equal((await call('POST', '/api/admin/chat-check/try', null, false)).status, 401);
  assert.equal((await call('POST', '/api/admin/chat-check/cooloff/lift', { key: 'dev:x' }, false)).status, 401);

  const room = makeRoom('BUSYRM', { users: new Map([['u1', {}], ['u2', {}]]) });
  s.rooms.set(room.code, room);
  await s.service.check(room, guest('g1'), 'hi');
  let r = await call('GET', '/api/admin/chat-check');
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'private, no-store');
  const b = r.body;
  assert.deepEqual(b.state, { mode: 'checked', reason: null, since: START, text: 'Checking every message' });
  assert.deepEqual(b.config.models, { primary: 'anthropic/claude-haiku-5.5', fallback: 'openai/gpt-oss-safeguard-20b' });
  assert.equal(b.config.key, true);
  assert.equal(b.config.gate, true);
  assert.equal(b.month.cap, 20);
  assert.equal(b.month.checks, 1);
  assert.equal(b.month.ok, 1);
  assert.equal(b.day.date, '2026-11-10');
  assert.deepEqual(b.rooms, [{ code: 'BUSYRM', kind: 'public', people: 2, lastHour: 1 }]);
  assert.deepEqual(b.gate, { mode: 'worker', queue: 2, restarts: 1, inlineReason: null });
  assert.equal(b.latency.n, 1);
  assert.ok(b.latency.byProvider.Google);
  for (const field of ['alerts', 'projected', 'breaker', 'limits', 'previous', 'today', 'recentProviders', 'reasoningTokens']) assert.ok(field in b, field);
  assert.equal(JSON.stringify(b).includes('Guest g1'), false, 'no names on the card');

  // Try one check: the fixed sentence, charged in the ledger.
  r = await call('POST', '/api/admin/chat-check/try');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { verdict: 'ok', category: 'none', ms: 0, costUsd: 0.00015, provider: 'Google', model: 'anthropic/claude-haiku-5.5' });
  assert.equal(s.provider.calls.at(-1).input.next.t, CHAT_CHECK_TRY_SENTENCE);
  assert.equal(s.provider.calls.at(-1).input.next.room, 'public');
  assert.equal(s.service.adminStatus().month.spent, 0.0003);
  for (let i = 0; i < 5; i += 1) assert.equal((await call('POST', '/api/admin/chat-check/try')).status, 200);
  assert.deepEqual((await call('POST', '/api/admin/chat-check/try')).body, { error: 'slow_down' });

  // Lifting a cool-off by a report's sender key.
  s.coolOffs.start(['dev:dev-g9'], 30 * MIN);
  assert.deepEqual((await call('POST', '/api/admin/chat-check/cooloff/lift', { key: 'dev:dev-g9' })).body, { ok: true, lifted: true });
  assert.equal(s.coolOffs.coolingOff(['dev:dev-g9']), 0);
  assert.deepEqual((await call('POST', '/api/admin/chat-check/cooloff/lift', { key: 'dev:dev-g9' })).body, { ok: true, lifted: false });
  assert.equal((await call('POST', '/api/admin/chat-check/cooloff/lift', { key: 'nonsense' })).status, 400);

  // No pause switch exists: no PUT, no pause route.
  assert.equal((await fetch(base + '/api/admin/chat-check', { method: 'PUT', headers: { 'x-admin-key': 'admin' } })).status, 404);

  // Try with no key, or switched off.
  const nokey = setup(t, { key: '', env: { CHAT_GATE_ENABLED: 'true' } });
  assert.deepEqual(await nokey.service.tryOnce(), { status: 409, body: { error: 'not_configured' } });
  const off = setup(t, { env: { CHAT_CHECK_ENABLED: 'false' } });
  assert.deepEqual(await off.service.tryOnce(), { status: 409, body: { error: 'switched_off' } });
  assert.equal(nokey.service.adminStatus().month.spent, 0);
  assert.deepEqual(readdirSync(nokey.dir), []);
});

test('through the real provider: the dedicated key, zero retention, the order, the charge from usage.cost', async (t) => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ provider: 'Google', choices: [{ finish_reason: 'stop', message: { content: '{"v":"report","c":"contact_request"}' } }], usage: { cost: 0.000117 } }), { status: 200 });
  };
  const s = setup(t, { checkImpl: undefined, fetchImpl, env: { OPENROUTER_API_KEY: 'the-shared-key' } });
  const owner = account('own');
  const room = makeRoom('FAXHUN', { audience: 'friends', ownerProfileId: owner.profileId });
  room.chat.push({ id: 1, user: { id: owner.id, name: owner.name }, message: 'hi all', ts: START - MIN });
  room.users.set(owner.id, owner);
  const result = await s.service.check(room, guest('g1'), 'which town do you live in');
  assert.deepEqual(result, { verdict: 'report', category: 'contact_request', model: 'anthropic/claude-haiku-5.5', provider: 'Google' });
  assert.equal(requests.length, 1);
  const [req] = requests;
  assert.equal(req.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(req.auth, `Bearer ${KEY}`, 'the dedicated key, never OPENROUTER_API_KEY');
  assert.deepEqual(req.body.provider, { zdr: true, require_parameters: true, order: ['google-vertex', 'amazon-bedrock'], allow_fallbacks: true, data_collection: 'deny' });
  assert.equal('temperature' in req.body, false);
  assert.match(req.body.messages[1].content, /"room":"private","p":"B","host":false,"t":"which town do you live in"/);
  assert.match(req.body.messages[1].content, /\[\{"p":"A","host":true,"t":"hi all"\}\]/);
  for (const secret of ['FAXHUN', owner.name, 'Guest g1', 'pid_own', 'dev-g1']) assert.equal(JSON.stringify(req.body).includes(secret), false, secret);
  const status = s.service.adminStatus();
  assert.equal(status.month.spent, 0.000117);
  assert.deepEqual(status.recentProviders, { Google: 1 });
});

test('the card: no checks left once a reservation no longer fits, and the projection never passes the cap', async (t) => {
  // 600 micro-dollars a check against a 10,000 cap and a 1,000 reservation: paused at 9,600 spent, when the old
  // figure (what is left over the planning cost) still read "about 2 checks left".
  const s = setup(t, { auto: { verdict: 'ok', category: 'none', cost: 600 }, env: { CHAT_CHECK_GLOBAL_MONTHLY_USD: '0.01', CHAT_CHECK_DAY_FLOOR: '0' } });
  const room = makeRoom('SPENDR');
  for (let i = 0; i < 5; i += 1) await s.service.check(room, guest(`s${i}`, { ip: `10.11.0.${i}` }), 'hi');
  let b = s.service.adminStatus();
  assert.ok(b.month.checksLeft > 0, 'checks are still left at a third of the cap');
  let answer = null;
  for (let i = 5; i < 19 && !answer?.fallback; i += 1) answer = await s.service.check(room, guest(`s${i}`, { ip: `10.11.0.${i}` }), 'hi');
  assert.equal(answer.fallback, 'budget');
  b = s.service.adminStatus();
  assert.equal(b.month.spent, 0.0096);
  assert.equal(b.month.checksLeft, 0);
  assert.equal(b.projected.usd, 0.01, 'this rate would pass the cap: the figure stops at it');
  assert.ok(b.projected.runsOutOn, 'and the day it runs out is still given');
  assert.ok(b.alerts[100], 'the 100% alert fired');
});
