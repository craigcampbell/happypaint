// The paint buddy service (server/aiBuddy.js) mounted on a bare Express app:
// fake rooms, a fake billing, a fake room-bots engine that records jobs and
// lets the test fire onDone, an injected provider, clock, sleep, hang-guard
// signal and timers. No network beyond 127.0.0.1, no server.js.
//
//   node --test test/ai-buddy-service.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';

import { BUDDY_SYSTEM_LINE, HEADROOM_OPS, createAiBuddy } from '../server/aiBuddy.js';
import { PALETTE, validatePlan } from '../server/aiBuddyPlan.js';
import { createAiBuddyStore } from '../server/aiBuddyStore.js';
import { AI_BUDDY_CONSENT_VERSION as VERSION } from '../src/data/aiBuddy.js';
import { SAMPLE_PLAN } from './fixtures/buddy-plans.mjs';

const START = Date.UTC(2026, 10, 24, 12, 0, 0);
const MINUTE = 60_000;
const DAY = 86_400_000;
const PLAN = validatePlan(SAMPLE_PLAN).plan;
const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const failure = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitFor(check, label = 'condition') {
  const until = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > until) throw new Error('timed out waiting for ' + label);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// The provider the service calls: each call takes the next script, or the
// happy path (61 then 570 micro-dollars, the sample plan).
function fakeProvider() {
  const provider = {
    scripts: [],
    calls: [],
    impl: async (input, options) => {
      provider.calls.push({ input, options });
      const script = provider.scripts.shift();
      if (script) return script(input, options);
      options.onUsage(61);
      options.onUsage(570);
      return { plan: PLAN };
    },
  };
  return provider;
}

function fakeEngine(rooms) {
  const engine = {
    defaultArea: { x: 1500, y: 700, w: 900, h: 900 },
    freeQueue: [],
    findImpl: null,
    enqueueQueue: [],
    enqueueImpl: null,
    finds: [],
    attempts: [],
    jobs: [],
    cancels: [],
    round: false,
    strained: false,
    next: 0,
    findFreeArea(room, want) {
      engine.finds.push({ room: room.code, want });
      if (engine.findImpl) return engine.findImpl(room, want);
      return engine.freeQueue.length ? engine.freeQueue.shift() : { ok: true, area: { ...engine.defaultArea } };
    },
    enqueueBotPainting(room, job) {
      engine.attempts.push(job);
      const scripted = engine.enqueueImpl ? engine.enqueueImpl(room, job) : engine.enqueueQueue.shift();
      if (scripted) return scripted;
      engine.next += 1;
      const accepted = { room, job, jobId: 'job' + engine.next };
      engine.jobs.push(accepted);
      room.bots.set('bot:' + job.botId, { id: 'bot:' + job.botId, name: job.name + ' the bot', color: '#2a62d6' });
      return { ok: true, jobId: accepted.jobId, etaMs: 14_000 };
    },
    cancelBotPainting(room, jobId, reason) {
      engine.cancels.push({ room: room.code, jobId, reason });
      return true;
    },
    roundActive() { return engine.round; },
    adminStatus() { return { strained: engine.strained }; },
    done(index, status = 'done') {
      const { job, jobId } = engine.jobs[index];
      job.onDone({ jobId, status });
    },
  };
  void rooms;
  return engine;
}

async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-buddy-service-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (options.seed) writeFileSync(join(dir, '.ai-buddy.json'), typeof options.seed === 'string' ? options.seed : JSON.stringify(options.seed));
  const clock = { t: START };
  const now = () => clock.t;
  const rooms = new Map();
  const paidPlans = new Map([['owner', 'monthly'], ['other', 'monthly'], ['yearly', 'yearly'], ['unknownplan', null]]);
  for (let i = 1; i <= 6; i += 1) paidPlans.set('owner' + i, 'monthly');
  const billing = {
    aiColoringPaidUntil: (pid) => (paidPlans.has(pid) ? clock.t + DAY : 0),
    paidPlanInterval: (pid) => (paidPlans.has(pid) ? paidPlans.get(pid) : null),
    isProfilePaidForAiColoring: (pid) => paidPlans.has(pid),
  };
  const engine = fakeEngine(rooms);
  const provider = fakeProvider();
  const broadcasts = [];
  const chats = [];
  const identityCalls = [];
  const hits = new Map();
  const rate = { allow: () => true };
  const timers = [];
  const sleeps = [];
  const hangs = [];
  const flags = { paused: false };
  const realStore = options.store === false ? null : createAiBuddyStore(dir, { now });
  const spy = { begin: [], noteRefusal: 0 };
  const store = realStore && {
    ...realStore,
    begin(pid, limits) { spy.begin.push(limits); return (options.begin || realStore.begin)(pid, limits); },
    noteRefusal(pid) { spy.noteRefusal += 1; return realStore.noteRefusal(pid); },
  };
  const fx = {
    dir, clock, rooms, billing, paidPlans, engine, provider, broadcasts, chats, identityCalls, timers, sleeps, hangs,
    flags, rate, spy, store, realStore,
    sleepImpl: async (ms) => { clock.t += ms; },
    ledgerPath: join(dir, '.ai-buddy.json'),
    ledger() { return JSON.parse(readFileSync(fx.ledgerPath, 'utf8')); },
    row(pid, month = '2026-11') { return fx.ledger().months[month]?.owners[sha(pid)] || null; },
    room(code, owner = 'owner', extra = {}) {
      const room = {
        code, audience: 'friends', ownerProfileId: owner, users: new Map(), bots: new Map(), history: [],
        locked: false, ...extra,
      };
      rooms.set(code, room);
      return room;
    },
    join(room, pid, extra = {}) {
      const user = { id: 'sock-' + pid + '-' + room.users.size, profileId: pid, ws: { readyState: 1 }, muted: false, canPaint: true, ...extra };
      room.users.set(user.id, user);
      return user;
    },
  };
  const deps = {
    dataDir: dir,
    enabled: options.enabled ?? true,
    env: options.env ?? {
      AI_BUDDY_ENABLED: 'true', OPENROUTER_API_KEY: 'buddy-test-key', STRIPE_PRODUCT_FAMILY: 'prod_family',
      AI_BUDDY_MODEL: 'test/planner', AI_BUDDY_FALLBACK_MODEL: 'test/fallback',
    },
    rooms,
    billing,
    roomBots: engine,
    botsPaused: () => flags.paused,
    botOpsIn: (room) => room.botOps || 0,
    botBlockReason: (room) => (room.locked ? 'locked' : room.sheetId ? 'room_kind' : null),
    isSkinLikeHex: () => false,
    accountsConfigured: options.accountsConfigured ?? true,
    identity: async (req) => {
      const header = req.get('authorization') || '';
      identityCalls.push(header);
      const token = header.replace(/^bearer\s+/i, '');
      return token.startsWith('tok_') ? { profileId: token.slice(4) } : null;
    },
    eligibleOwner: (room, user) => Boolean(user?.profileId && user.profileId === room?.ownerProfileId && !user.muted
      && user.canPaint && !room.gameEnabled && billing.isProfilePaidForAiColoring(room.ownerProfileId)),
    liveMember: (room, pid) => {
      if (!pid || room?.audience !== 'friends') return null;
      for (const user of room.users.values()) if (user.profileId === pid && user.ws.readyState === 1) return user;
      return null;
    },
    historyCapFor: () => 5000,
    broadcast: (code, message) => broadcasts.push({ code, message }),
    pushSystemChat: (room, code, message) => chats.push({ code, message }),
    rateOk: (key, max, windowMs) => {
      if (!rate.allow(key)) return false;
      const list = (hits.get(key) || []).filter((at) => clock.t - at < windowMs);
      if (list.length >= max) { hits.set(key, list); return false; }
      list.push(clock.t);
      hits.set(key, list);
      return true;
    },
    clientIp: (req) => req.get('x-fixture-ip') || '127.0.0.1',
    adminGuard: (req, res) => {
      if (req.get('x-admin-key') === 'admin') return true;
      res.status(401).json({ error: 'unauthorized' });
      return false;
    },
    now,
    sleep: (ms, signal) => { sleeps.push(ms); return fx.sleepImpl(ms, signal); },
    timeoutSignal: (ms) => { const controller = new AbortController(); hangs.push({ ms, controller }); return controller.signal; },
    timers: {
      set(fn, ms) { const handle = { fn, ms, cleared: false }; timers.push(handle); return handle; },
      clear(handle) { if (handle) handle.cleared = true; },
    },
    planDrawingImpl: provider.impl,
    log: () => {},
    ...(store ? { store } : {}),
    ...(options.deps || {}),
  };
  const service = createAiBuddy(deps);
  const app = express();
  app.use(express.json());
  service.registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  fx.service = service;
  fx.base = `http://127.0.0.1:${server.address().port}`;
  fx.call = async (method, path, { token, body, headers = {} } = {}) => {
    const response = await fetch(fx.base + path, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined && method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: response.status, body: json, headers: response.headers };
  };
  fx.status = (code = 'ROOM1', pid = 'owner') => fx.call('GET', `/api/rooms/${code}/ai-buddy`, { token: 'tok_' + pid });
  fx.ask = (code = 'ROOM1', pid = 'owner', body = {}) => fx.call('POST', `/api/rooms/${code}/ai-buddy`, {
    token: 'tok_' + pid, body: { prompt: 'a cat in a hat', consentVersion: VERSION, ...body },
  });
  fx.stop = (code = 'ROOM1', pid = 'owner') => fx.call('DELETE', `/api/rooms/${code}/ai-buddy`, { token: 'tok_' + pid });
  return fx;
}

// The usual scene: owner in ROOM1 with consent.
async function ready(t, options) {
  const fx = await fixture(t, options);
  const room = fx.room('ROOM1');
  fx.join(room, 'owner');
  fx.store?.grantConsent('owner', VERSION);
  return { fx, room };
}

function ledgerRow(micro = 0, extra = {}) {
  return { microUsd: micro, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, day: '2026-11-24', dayRequests: 0, dayRefused: 0, ...extra };
}
function seedLedger(owners, total = {}) {
  const sum = { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, ...total };
  const rows = {};
  for (const [pid, row] of Object.entries(owners)) rows[sha(pid)] = row;
  return { version: 1, consent: {}, months: { '2026-11': { total: sum, owners: rows } } };
}

// ---- Construction ---------------------------------------------------------------------------------

test('construction is harmless: rubbish settings, no calls, no file, no timer', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-buddy-construct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const touched = [];
  const trap = (name) => () => { touched.push(name); throw new Error(name); };
  const timersBefore = process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length;
  let service;
  assert.doesNotThrow(() => {
    service = createAiBuddy({
      dataDir: dir, enabled: true,
      env: {
        AI_BUDDY_CAP_MONTHLY_PLAN_USD: 'abc', AI_BUDDY_CAP_YEARLY_PLAN_USD: '-1', AI_BUDDY_MAX_REQUEST_USD: '99',
        AI_BUDDY_GLOBAL_MONTHLY_USD: 'Infinity', AI_BUDDY_DAILY_REQUESTS: '-5', AI_BUDDY_REASONING_EFFORT: 'extreme',
        AI_BUDDY_MODEL: 'bad model id with spaces', AI_BUDDY_FALLBACK_MODEL: '\u0000',
      },
      rooms: new Proxy(new Map(), { get: trap('rooms') }),
      billing: new Proxy({}, { get: trap('billing') }),
      roomBots: new Proxy({}, { get: trap('roomBots') }),
      botsPaused: trap('botsPaused'), botOpsIn: trap('botOpsIn'), botBlockReason: trap('botBlockReason'),
      isSkinLikeHex: trap('isSkinLikeHex'), accountsConfigured: true, identity: trap('identity'),
      eligibleOwner: trap('eligibleOwner'), liveMember: trap('liveMember'), historyCapFor: trap('historyCapFor'),
      broadcast: trap('broadcast'), pushSystemChat: trap('pushSystemChat'), rateOk: trap('rateOk'),
      clientIp: trap('clientIp'), adminGuard: trap('adminGuard'), now: trap('now'), sleep: trap('sleep'),
      timeoutSignal: trap('timeoutSignal'), planDrawingImpl: trap('planDrawingImpl'), log: () => {},
    });
  });
  const app = { all: () => {}, get: () => {}, post: () => {}, put: () => {}, delete: () => {} };
  service.registerRoutes(app);
  assert.deepEqual(touched, []);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length, timersBefore);
  // A throwing env object and no env at all are harmless too.
  const hostile = new Proxy({}, { get() { throw new Error('env'); } });
  assert.doesNotThrow(() => createAiBuddy({ dataDir: dir, enabled: true, env: hostile }));
  assert.doesNotThrow(() => createAiBuddy());
  assert.doesNotThrow(() => createAiBuddy({ dataDir: undefined, enabled: 'yes' }));
  assert.deepEqual(readdirSync(dir), []);

  // Every rubbish value fell back to its default.
  const status = createAiBuddy({
    dataDir: dir, enabled: true, accountsConfigured: true,
    env: { AI_BUDDY_CAP_MONTHLY_PLAN_USD: 'abc', AI_BUDDY_DAILY_REQUESTS: '-5', AI_BUDDY_REASONING_EFFORT: 'extreme',
      AI_BUDDY_MODEL: 'bad model', AI_BUDDY_MAX_REQUEST_USD: '99' },
  }).adminStatus();
  assert.deepEqual(status.caps, { monthlyPlanUsd: 1, yearlyPlanUsd: 0.5, requestUsd: 0.02, globalUsd: 25, dailyRequests: 40 });
  assert.equal(status.model, 'anthropic/claude-haiku-5.5');
  assert.equal(status.fallbackModel, 'google/gemini-3.1-flash-lite');
  assert.equal(status.reasoningEffort, 'none');
  assert.deepEqual(readdirSync(dir), [], 'reading the admin numbers creates no file');
  // An explicitly empty fallback means none; good values are used.
  const tuned = createAiBuddy({ dataDir: dir, env: { AI_BUDDY_FALLBACK_MODEL: '', AI_BUDDY_REASONING_EFFORT: 'low',
    AI_BUDDY_CAP_YEARLY_PLAN_USD: '0.25', AI_BUDDY_DAILY_REQUESTS: '12' } }).adminStatus();
  assert.equal(tuned.fallbackModel, '');
  assert.equal(tuned.reasoningEffort, 'low');
  assert.equal(tuned.caps.yearlyPlanUsd, 0.25);
  assert.equal(tuned.caps.dailyRequests, 12);
});

// ---- The common gate ----------------------------------------------------------------------------

test('G1: accounts not configured answers 503 on every route', async (t) => {
  const fx = await fixture(t, { accountsConfigured: false });
  fx.join(fx.room('ROOM1'), 'owner');
  for (const [method, path] of [['GET', '/api/rooms/ROOM1/ai-buddy'], ['POST', '/api/rooms/ROOM1/ai-buddy'],
    ['DELETE', '/api/rooms/ROOM1/ai-buddy'], ['PUT', '/api/me/ai-buddy/consent'], ['DELETE', '/api/me/ai-buddy/consent']]) {
    const res = await fx.call(method, path, { token: 'tok_owner', body: { consentVersion: VERSION, prompt: 'a cat' } });
    assert.equal(res.status, 503, method + ' ' + path);
    assert.deepEqual(res.body, { error: 'accounts_unconfigured' });
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  }
  assert.equal(fx.identityCalls.length, 0);
  assert.equal(existsSync(fx.ledgerPath), false);
});

test('G2: the per-address limit answers 429', async (t) => {
  const { fx } = await ready(t);
  fx.rate.allow = (key) => !key.startsWith('buddy:ip:');
  for (const [method, path] of [['GET', '/api/rooms/ROOM1/ai-buddy'], ['POST', '/api/rooms/ROOM1/ai-buddy'],
    ['DELETE', '/api/rooms/ROOM1/ai-buddy'], ['PUT', '/api/me/ai-buddy/consent'], ['DELETE', '/api/me/ai-buddy/consent']]) {
    const res = await fx.call(method, path, { token: 'tok_owner', body: {} });
    assert.equal(res.status, 429, method + ' ' + path);
    assert.equal(res.body.error, 'slow_down');
  }
});

test('G3: a disabled service reads no token, spends nothing and writes nothing', async (t) => {
  const fx = await fixture(t, { enabled: false });
  const room = fx.room('ROOM1');
  fx.join(room, 'owner');
  const off = await fx.call('GET', '/api/rooms/ROOM1/ai-buddy');
  assert.equal(off.status, 200);
  assert.deepEqual(off.body, { enabled: false, available: false, reason: 'off', consentVersion: VERSION, consented: false,
    left: 0, limit: null, state: { phase: 'idle' } });
  assert.equal(off.headers.get('cache-control'), 'private, no-store');
  assert.match(off.headers.get('vary'), /Authorization/);
  assert.equal(fx.identityCalls.length, 0, 'identity was not called');
  assert.equal((await fx.ask()).status, 503);
  assert.equal((await fx.ask()).body.error, 'unavailable');
  const put = await fx.call('PUT', '/api/me/ai-buddy/consent', { token: 'tok_owner', body: { consentVersion: VERSION } });
  assert.deepEqual([put.status, put.body.error], [503, 'unavailable']);
  const del = await fx.call('DELETE', '/api/me/ai-buddy/consent', { token: 'tok_owner' });
  assert.deepEqual([del.status, del.body], [200, { consented: false }]);
  const stop = await fx.stop();
  assert.deepEqual([stop.status, stop.body], [200, { ok: true, stopped: false }]);
  assert.equal(fx.spy.begin.length, 0);
  assert.equal(fx.provider.calls.length, 0);
  assert.equal(fx.engine.finds.length, 0);
  assert.equal(existsSync(fx.ledgerPath), false, 'no file appears');
  assert.equal(fx.service.enabled, false);
});

test('G4 and G5: no token is 401; only the room\'s owner with a socket in it gets past', async (t) => {
  const { fx, room } = await ready(t);
  fx.join(room, 'other');
  const pub = fx.room('PUB1', 'owner', { audience: 'kid_safe' });
  fx.join(pub, 'owner');
  fx.room('EMPTY1', 'owner'); // owner has no socket here
  const closed = fx.room('CLOSED1', 'owner');
  fx.join(closed, 'owner', { ws: { readyState: 3 } });

  for (const method of ['GET', 'POST', 'DELETE']) {
    const res = await fx.call(method, '/api/rooms/ROOM1/ai-buddy', { body: {} });
    assert.deepEqual([res.status, res.body.error], [401, 'unauthorized'], method);
    const bad = await fx.call(method, '/api/rooms/ROOM1/ai-buddy', { token: 'nope', body: {} });
    assert.equal(bad.status, 401);
  }
  const cases = [['ROOM1', 'other'], ['PUB1', 'owner'], ['EMPTY1', 'owner'], ['CLOSED1', 'owner'], ['NOPE', 'owner'],
    ['bad*code', 'owner'], ['A'.repeat(17), 'owner']];
  for (const [code, pid] of cases) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await fx.call(method, `/api/rooms/${encodeURIComponent(code)}/ai-buddy`, {
        token: 'tok_' + pid, body: { prompt: 'a cat', consentVersion: VERSION },
      });
      assert.deepEqual([res.status, res.body?.error], [403, 'not_eligible'], `${method} ${code} as ${pid}`);
    }
  }
  // A lower-case code is upper-cased.
  assert.equal((await fx.status('room1')).status, 200);
  assert.equal(fx.provider.calls.length, 0);
});

test('G6: an unpaid owner gets 403 on GET and POST, but can always stop', async (t) => {
  const fx = await fixture(t);
  const room = fx.room('FREE1', 'free');
  fx.join(room, 'free');
  assert.deepEqual([(await fx.status('FREE1', 'free')).status], [403]);
  assert.equal((await fx.ask('FREE1', 'free')).body.error, 'not_eligible');
  const stop = await fx.stop('FREE1', 'free');
  assert.deepEqual([stop.status, stop.body], [200, { ok: true, stopped: false }]);
  assert.equal(fx.provider.calls.length, 0);
});

test('HEAD passes the same gate as GET (G1 to G6) and touches nothing when it should not', async (t) => {
  const head = (fx, code = 'ROOM1', token) => fx.call('HEAD', `/api/rooms/${code}/ai-buddy`, token ? { token } : {});
  // G1: accounts not configured.
  const unconfigured = await fixture(t, { accountsConfigured: false, enabled: false });
  unconfigured.join(unconfigured.room('ROOM1'), 'owner');
  const calls = [];
  const watched = await fixture(t, {
    accountsConfigured: false, enabled: false,
    deps: {
      rateOk: () => { calls.push('rateOk'); return true; },
      liveMember: () => { calls.push('liveMember'); return null; },
      botsPaused: () => { calls.push('botsPaused'); return false; },
      botBlockReason: () => { calls.push('botBlockReason'); return null; },
    },
  });
  for (const fx of [unconfigured, watched]) {
    const res = await head(fx, 'ANYCODE1', 'tok_owner');
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(fx.identityCalls.length, 0);
    assert.equal(existsSync(fx.ledgerPath), false);
  }
  assert.deepEqual(calls, [], 'nothing injected was called');
  // G3: switched off answers like GET's off body, before any token is read.
  const off = await fixture(t, { enabled: false });
  off.join(off.room('ROOM1'), 'owner');
  assert.equal((await head(off)).status, 200);
  assert.equal(off.identityCalls.length, 0);
  assert.equal(existsSync(off.ledgerPath), false);
  // G2, G4, G5, G6 with the switch on.
  const { fx, room } = await ready(t);
  fx.join(room, 'other');
  assert.equal((await head(fx)).status, 401, 'no token');
  assert.equal((await head(fx, 'ROOM1', 'nope')).status, 401, 'bad token');
  assert.equal((await head(fx, 'ROOM1', 'tok_other')).status, 403, 'not the owner');
  const free = fx.room('FREE1', 'free');
  fx.join(free, 'free');
  assert.equal((await head(fx, 'FREE1', 'tok_free')).status, 403, 'unpaid');
  assert.equal((await head(fx, 'ROOM1', 'tok_owner')).status, 200, 'the owner');
  fx.rate.allow = (key) => !key.startsWith('buddy:ip:');
  assert.equal((await head(fx, 'ROOM1', 'tok_owner')).status, 429, 'per-address limit');
  assert.equal(fx.provider.calls.length, 0);
});

// ---- Status --------------------------------------------------------------------------------------

test('GET: status body, consent, reasons and the read limit', async (t) => {
  const fx = await fixture(t);
  const room = fx.room('ROOM1');
  const me = fx.join(room, 'owner');
  let res = await fx.status();
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { enabled: true, available: true, reason: null, consentVersion: VERSION, consented: false,
    left: 981, limit: null, state: { phase: 'idle' } });
  fx.store.grantConsent('owner', VERSION);
  assert.equal((await fx.status()).body.consented, true);
  me.muted = true;
  assert.equal((await fx.status()).body.reason, 'muted');
  me.muted = false;
  room.locked = true;
  assert.equal((await fx.status()).body.reason, 'locked');
  room.locked = false;
  room.sheetId = 'cat';
  assert.equal((await fx.status()).body.reason, 'room_kind');
  delete room.sheetId;
  room.gameEnabled = true;
  res = await fx.status();
  assert.deepEqual([res.body.reason, res.body.available], ['room_kind', false]);
  room.gameEnabled = false;
  fx.flags.paused = true;
  assert.equal((await fx.status()).body.reason, 'resting');
  fx.flags.paused = false;
  fx.engine.strained = true;
  assert.equal((await fx.status()).body.reason, 'resting');
  fx.engine.strained = false;
  assert.equal((await fx.status()).body.reason, null);
  // 90 reads a minute per account.
  fx.clock.t += MINUTE;
  for (let i = 0; i < 90; i += 1) assert.equal((await fx.status()).status, 200);
  res = await fx.status();
  assert.deepEqual([res.status, res.body.error], [429, 'slow_down']);
  fx.clock.t += MINUTE;
  assert.equal((await fx.status()).status, 200);
});

test('botsPaused: GET says resting and POST is 503', async (t) => {
  const { fx } = await ready(t);
  fx.flags.paused = true;
  assert.equal((await fx.status()).body.reason, 'resting');
  const res = await fx.ask();
  assert.deepEqual([res.status, res.body.error], [503, 'unavailable']);
  assert.equal(fx.provider.calls.length, 0);
});

// ---- The POST gate rows -----------------------------------------------------------------------------

test('POST refusals before the provider: every row answers its code, nothing is spent', async (t) => {
  const { fx, room } = await ready(t);
  const me = [...room.users.values()][0];
  const expect = async (want, body, code = 'ROOM1', pid = 'owner') => {
    fx.clock.t += MINUTE; // keep clear of the per-minute limits
    const res = await fx.ask(code, pid, body);
    assert.deepEqual([res.status, res.body.error], want, JSON.stringify(want));
    return res;
  };
  await expect([400, 'consent_required'], { consentVersion: 'old' });
  await expect([400, 'invalid_request'], { prompt: '   ' });
  await expect([400, 'invalid_request'], { prompt: 'x'.repeat(121) });
  await expect([400, 'invalid_request'], { prompt: 'x'.repeat(401) });
  await expect([400, 'invalid_request'], { prompt: 42 });
  me.muted = true;
  await expect([409, 'muted']);
  me.muted = false;
  room.locked = true;
  await expect([409, 'locked']);
  room.locked = false;
  room.sheetId = 'cat';
  await expect([409, 'room_kind']);
  delete room.sheetId;
  fx.engine.round = true;
  await expect([409, 'game_running']);
  fx.engine.round = false;
  fx.engine.strained = true;
  await expect([503, 'unavailable']);
  fx.engine.strained = false;
  assert.equal(HEADROOM_OPS, 270);
  room.history = new Array(5000 - 512 - HEADROOM_OPS + 1);
  await expect([409, 'page_full']);
  room.history = [];
  room.botOps = 2000 - HEADROOM_OPS + 1;
  await expect([409, 'page_full']);
  room.botOps = 2000 - HEADROOM_OPS;
  fx.engine.freeQueue.push({ ok: false, reason: 'no_space' });
  await expect([409, 'no_space']);
  fx.engine.freeQueue.push({ ok: false, reason: 'room_kind' });
  await expect([409, 'room_kind']);
  fx.clock.t += MINUTE;
  assert.equal(fx.spy.begin.length, 0);
  assert.equal(fx.provider.calls.length, 0);
  assert.equal(fx.engine.jobs.length, 0);

  // P4: no stored consent.
  const other = fx.room('ROOM2', 'other');
  fx.join(other, 'other');
  await expect([400, 'consent_required'], {}, 'ROOM2', 'other');
  // P1: 12 POSTs a minute.
  fx.clock.t += MINUTE;
  for (let i = 0; i < 12; i += 1) await fx.ask('ROOM1', 'owner', { prompt: '' });
  const limited = await fx.ask();
  assert.deepEqual([limited.status, limited.body.error], [429, 'slow_down']);
  // P11: three asks a minute reach the lock.
  fx.clock.t += MINUTE;
  for (let i = 0; i < 3; i += 1) {
    fx.engine.freeQueue.push({ ok: false, reason: 'no_space' });
    assert.equal((await fx.ask()).body.error, 'no_space');
  }
  const asks = await fx.ask();
  assert.deepEqual([asks.status, asks.body.error], [429, 'slow_down']);
  assert.equal(fx.provider.calls.length, 0);
});

test('P8: a blocked word is refused at once, counted, and never waits', async (t) => {
  const { fx } = await ready(t);
  for (const prompt of ['a damn cat', 'a da​mn cat', 'mail kid@example.com']) {
    const res = await fx.ask('ROOM1', 'owner', { prompt });
    assert.deepEqual([res.status, res.body], [422, { error: 'content_blocked', stage: 'prompt' }]);
  }
  assert.equal(fx.spy.noteRefusal, 3);
  assert.equal(fx.spy.begin.length, 0);
  assert.equal(fx.engine.finds.length, 0, 'the engine was not asked for an area');
  assert.equal(fx.sleeps.length, 0, 'the answer did not wait for the grid');
  assert.equal(fx.provider.calls.length, 0);
  const row = fx.row('owner');
  assert.deepEqual([row.refused, row.dayRefused, row.requests, row.reserved], [3, 3, 0, 0]);
});

test('P7 and P14: the account and site limits', async (t) => {
  const hash = sha('owner');
  const seed = seedLedger({ owner: ledgerRow(985_000), yearly: ledgerRow(485_000), daily: ledgerRow(0, { dayRequests: 40 }),
    cool: ledgerRow(0, { dayRefused: 5 }) }, { microUsd: 985_000 + 485_000 });
  const fx = await fixture(t, { seed });
  for (const pid of ['owner', 'yearly', 'daily', 'cool']) {
    fx.paidPlans.set(pid, pid === 'yearly' ? 'yearly' : 'monthly');
    const room = fx.room('R' + pid.toUpperCase(), pid);
    fx.join(room, pid);
    fx.store.grantConsent(pid, VERSION);
  }
  const want = { owner: 'monthly_limit', yearly: 'monthly_limit', daily: 'daily_limit', cool: 'cooling_off' };
  for (const [pid, code] of Object.entries(want)) {
    const res = await fx.ask('R' + pid.toUpperCase(), pid);
    assert.deepEqual([res.status, res.body], [429, { error: code, left: 0 }], pid);
    const status = await fx.status('R' + pid.toUpperCase(), pid);
    assert.equal(status.body.limit, { monthly_limit: 'monthly', daily_limit: 'daily', cooling_off: 'cooling' }[code], pid);
  }
  assert.equal(fx.spy.begin.length, 0);
  assert.equal(fx.provider.calls.length, 0);
  assert.ok(readFileSync(fx.ledgerPath, 'utf8').includes(hash));

  // One micro-dollar under the line: the monthly account may ask.
  t.diagnostic('site ceiling');
  const fx2 = await fixture(t, { seed: seedLedger({}, { microUsd: 25_000_000 }) });
  const room2 = fx2.room('ROOM1');
  fx2.join(room2, 'owner');
  fx2.store.grantConsent('owner', VERSION);
  assert.equal((await fx2.status()).body.reason, 'resting');
  assert.deepEqual([(await fx2.ask()).status, (await fx2.ask()).body.error], [503, 'unavailable']);
  assert.equal(fx2.provider.calls.length, 0);

  // P14: the store refuses at begin (a failed write): 503, no provider call.
  const fx3 = await fixture(t, { begin: () => { throw Object.assign(new Error('storage_failed'), { status: 503, code: 'storage_failed' }); } });
  fx3.join(fx3.room('ROOM1'), 'owner');
  fx3.store.grantConsent('owner', VERSION);
  assert.deepEqual([(await fx3.ask()).status, fx3.provider.calls.length], [503, 0]);
  const fx4 = await fixture(t, { begin: () => { throw Object.assign(new Error('daily_limit'), { status: 429, code: 'daily_limit' }); } });
  fx4.join(fx4.room('ROOM1'), 'owner');
  fx4.store.grantConsent('owner', VERSION);
  const late = await fx4.ask();
  assert.deepEqual([late.status, late.body], [429, { error: 'daily_limit', left: 0 }]);
  assert.equal(fx4.provider.calls.length, 0);
});

test('a broken ledger: resting, 503, nothing spent', async (t) => {
  const fx = await fixture(t, { seed: '{' });
  fx.join(fx.room('ROOM1'), 'owner');
  assert.equal((await fx.status()).body.reason, 'resting');
  // No consent can be read from it (P4 comes before P5), and none can be stored.
  assert.deepEqual((await fx.ask()).body, { error: 'consent_required' });
  const put = await fx.call('PUT', '/api/me/ai-buddy/consent', { token: 'tok_owner', body: { consentVersion: VERSION } });
  assert.deepEqual([put.status, put.body.error], [503, 'unavailable']);
  assert.equal(fx.provider.calls.length, 0);
  assert.equal(readFileSync(fx.ledgerPath, 'utf8'), '{');
});

// ---- Happy path ---------------------------------------------------------------------------------

test('happy path: one job, the right notices, the lock is freed by onDone', async (t) => {
  const { fx, room } = await ready(t);
  room.bots.set('bot:momo', { id: 'bot:momo', name: 'Momo the bot' }); // a doodle bot is in the room
  fx.engine.defaultArea = { x: 1000, y: 500, w: 900, h: 700 };
  const res = await fx.ask('ROOM1', 'owner', { near: { x: 1300.5, y: 'x' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'drawing');
  assert.deepEqual(res.body.bot, { id: 'bot:zed', name: 'Buddy the bot', color: '#2a62d6' });
  assert.deepEqual(res.body.area, { x: 1100, y: 500, w: 700, h: 700 });
  assert.equal(res.body.etaMs, 14_000);
  assert.ok(Number.isInteger(res.body.left));

  // The provider got the idea and the settings, and nothing else.
  assert.equal(fx.provider.calls.length, 1);
  const { input, options } = fx.provider.calls[0];
  assert.deepEqual(input, { prompt: 'a cat in a hat' });
  assert.equal(options.apiKey, 'buddy-test-key');
  assert.equal(options.model, 'test/planner');
  assert.equal(options.fallbackModel, 'test/fallback');
  assert.equal(options.reasoningEffort, 'none');
  assert.equal(options.timeoutMs, 40_000);
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(fx.engine.finds[0].want.near.x, 1300.5);
  assert.equal(fx.engine.finds[0].want.near.y, 1250, 'a bad coordinate falls back to the page centre');
  assert.deepEqual(fx.engine.finds[0].want, { minW: 480, minH: 480, maxW: 900, maxH: 900, near: { x: 1300.5, y: 1250 } });

  // The engine got one job within its limits.
  assert.equal(fx.engine.jobs.length, 1);
  const { job } = fx.engine.jobs[0];
  assert.equal(job.name, 'Buddy');
  assert.equal(job.botId, 'zed');
  assert.equal('requestedBy' in job, false);
  assert.equal('speed' in job, false);
  assert.deepEqual(job.area, { x: 1100, y: 500, w: 700, h: 700 });
  assert.ok(job.area.x >= 1000 && job.area.y >= 500 && job.area.x + job.area.w <= 1900 && job.area.y + job.area.h <= 1200);
  assert.ok(job.strokes.length >= 1 && job.strokes.length <= 120);
  let total = 0;
  const palette = new Set(Object.values(PALETTE));
  for (const stroke of job.strokes) {
    assert.deepEqual(Object.keys(stroke).sort(), ['brush', 'color', 'points', 'size']);
    assert.ok(['marker', 'crayon'].includes(stroke.brush));
    assert.ok(palette.has(stroke.color));
    assert.ok(stroke.size >= 6 && stroke.size <= 30);
    assert.ok(stroke.points.length >= 2 && stroke.points.length <= 2000);
    total += stroke.points.length;
    for (const p of stroke.points) {
      assert.ok(p.x >= job.area.x && p.x <= job.area.x + job.area.w && p.y >= job.area.y && p.y <= job.area.y + job.area.h);
    }
  }
  assert.ok(total <= 12_000);

  // Notices: buddy_state drawing first, one system line.
  assert.equal(fx.broadcasts.length, 1);
  assert.deepEqual(fx.broadcasts[0], { code: 'ROOM1', message: { type: 'buddy_state', phase: 'drawing',
    bot: { id: 'bot:zed', name: 'Buddy the bot', color: '#2a62d6' }, area: res.body.area, etaMs: 14_000 } });
  assert.deepEqual(fx.chats, [{ code: 'ROOM1', message: BUDDY_SYSTEM_LINE }]);
  assert.equal((await fx.status()).body.state.phase, 'drawing');
  assert.deepEqual((await fx.status()).body.state.area, res.body.area);
  assert.equal(fx.timers.length, 1);
  assert.equal(fx.timers[0].ms, 14_000 + 60_000);

  // A second ask while drawing: busy.
  assert.deepEqual([(await fx.ask()).status, (await fx.ask()).body.error], [409, 'busy']);

  // Done: idle frame, the lock is free, the watchdog is cleared.
  fx.engine.done(0, 'done');
  assert.deepEqual(fx.broadcasts.at(-1).message, { type: 'buddy_state', phase: 'idle', outcome: 'done' });
  assert.equal(fx.timers[0].cleared, true);
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });
  fx.engine.done(0, 'done');
  assert.equal(fx.broadcasts.filter((b) => b.message.phase === 'idle').length, 1, 'one idle per drawing');

  // The ledger: 61 + 570.
  const row = fx.row('owner');
  assert.deepEqual([row.microUsd, row.reserved, row.requests, row.drawings, row.refused, row.failed], [631, 0, 1, 1, 0, 0]);
  const text = readFileSync(fx.ledgerPath, 'utf8');
  // ("owners" is the ledger's own key; the profile id would appear as a quoted string.)
  for (const word of ['"owner"', 'ROOM1', 'cat', 'hat']) assert.equal(text.includes(word), false, word);

  // A second drawing two minutes later: no second system line.
  fx.clock.t += 2 * MINUTE;
  assert.equal((await fx.ask()).status, 200);
  assert.equal(fx.chats.length, 1);
  assert.equal(fx.engine.jobs[1].job.botId, 'fern', 'the next character that is not in the room');
  fx.engine.done(1, 'canceled');
  assert.deepEqual(fx.broadcasts.at(-1).message, { type: 'buddy_state', phase: 'idle', outcome: 'stopped' });
  // Ten minutes after the first: a new system line.
  fx.clock.t += 10 * MINUTE;
  assert.equal((await fx.ask()).status, 200);
  assert.equal(fx.chats.length, 2);
});

test('the grid wait: not_ready twice then an area; always not_ready is 503 with no provider call', async (t) => {
  const { fx } = await ready(t);
  fx.engine.freeQueue.push({ ok: false, reason: 'not_ready' }, { ok: false, reason: 'not_ready' });
  assert.equal((await fx.ask()).status, 200);
  assert.deepEqual(fx.sleeps, [500, 500]);
  fx.engine.done(0);

  fx.clock.t += MINUTE;
  fx.sleeps.length = 0;
  const calls = fx.provider.calls.length;
  fx.engine.findImpl = () => ({ ok: false, reason: 'not_ready' });
  const res = await fx.ask();
  assert.deepEqual([res.status, res.body.error], [503, 'not_ready']);
  assert.equal(fx.sleeps.length, 16, '8 seconds in 500 ms steps');
  assert.equal(fx.provider.calls.length, calls);
  assert.equal(fx.spy.begin.length, 1, 'no second reservation');
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });
});

test('the enqueue retries: busy three times then accepted; budget is cant_draw with the cost settled', async (t) => {
  const { fx } = await ready(t);
  fx.engine.enqueueQueue.push({ ok: false, reason: 'busy' }, { ok: false, reason: 'server_busy' }, { ok: false, reason: 'not_ready' });
  assert.equal((await fx.ask()).status, 200);
  assert.deepEqual(fx.sleeps, [1000, 1000, 1000]);
  fx.engine.done(0);

  fx.clock.t += MINUTE;
  fx.engine.enqueueQueue.push({ ok: false, reason: 'budget' });
  const res = await fx.ask();
  assert.deepEqual([res.status, res.body.error], [503, 'cant_draw']);
  const row = fx.row('owner');
  assert.deepEqual([row.microUsd, row.drawings, row.reserved], [1262, 2, 0]);
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });

  // Busy for longer than ten seconds: cant_draw.
  fx.clock.t += MINUTE;
  fx.sleeps.length = 0;
  fx.engine.enqueueImpl = () => ({ ok: false, reason: 'busy' });
  const slow = await fx.ask();
  assert.deepEqual([slow.status, slow.body.error], [503, 'cant_draw']);
  assert.equal(fx.sleeps.length, 10);
  // No space at queuing time: 409.
  fx.engine.enqueueImpl = null;
  fx.clock.t += MINUTE;
  fx.engine.freeQueue.push({ ok: true, area: { x: 0, y: 0, w: 900, h: 900 } }, { ok: false, reason: 'no_space' });
  assert.deepEqual([(await fx.ask()).body.error], ['no_space']);
});

test('P18: eligibility lost while thinking is 403 and nothing is queued', async (t) => {
  const { fx, room } = await ready(t);
  const me = [...room.users.values()][0];
  fx.provider.scripts.push(async (input, options) => {
    options.onUsage(61);
    options.onUsage(570);
    me.ws.readyState = 3; // the owner's socket closed
    return { plan: PLAN };
  });
  const res = await fx.ask();
  assert.deepEqual([res.status, res.body.error], [403, 'not_eligible']);
  assert.equal(fx.engine.jobs.length, 0);
  assert.equal(fx.row('owner').microUsd, 631, 'the calls made are charged');
});

// ---- Caps and allowance ----------------------------------------------------------------------------

test('caps: monthly reserves against 1,000,000; yearly and unknown against 500,000', async (t) => {
  const fx = await fixture(t);
  for (const pid of ['owner', 'yearly', 'unknownplan']) {
    fx.join(fx.room('R' + pid.toUpperCase(), pid), pid);
    fx.store.grantConsent(pid, VERSION);
    assert.equal((await fx.ask('R' + pid.toUpperCase(), pid)).status, 200, pid);
  }
  assert.deepEqual(fx.spy.begin.map((l) => l.capMicroUsd), [1_000_000, 500_000, 500_000]);
  assert.deepEqual(fx.spy.begin[0], { capMicroUsd: 1_000_000, reserveMicroUsd: 20_000, globalCapMicroUsd: 25_000_000,
    dailyRequests: 40, dailyRefusals: 5 });
});

test('left: zero without a whole reservation of headroom; the account\'s own average after three drawings', async (t) => {
  const seed = seedLedger({
    full: ledgerRow(985_000), avg: ledgerRow(30_000, { drawings: 3 }), few: ledgerRow(30_000, { drawings: 2 }),
    edge: ledgerRow(980_000),
  }, { microUsd: 2_025_000, drawings: 5 });
  const fx = await fixture(t, { seed });
  for (const pid of ['full', 'avg', 'few', 'edge']) {
    fx.paidPlans.set(pid, 'monthly');
    fx.join(fx.room('R' + pid.toUpperCase(), pid), pid);
  }
  const left = async (pid) => (await fx.status('R' + pid.toUpperCase(), pid)).body;
  assert.deepEqual([(await left('full')).left, (await left('full')).limit], [0, 'monthly']);
  assert.equal((await left('avg')).left, 96, '950,000 free at 10,000 a drawing');
  // Fewer than three drawings: the site average (2,025,000 / 5 = 405,000, capped at the reservation).
  assert.equal((await left('few')).left, Math.floor(950_000 / 20_000) + 1);
  assert.equal((await left('edge')).left, 1, 'exactly one reservation of headroom');
});

// ---- Metering and the breaker -----------------------------------------------------------------------

test('metering: known costs, an unknown cost with a failure, and an unknown cost with a plan', async (t) => {
  const { fx } = await ready(t);
  fx.provider.scripts.push(async (input, o) => {
    o.onUsage(61);
    o.onUsage(null);
    throw failure('provider_unavailable');
  });
  let res = await fx.ask();
  assert.deepEqual([res.status, res.body.error], [502, 'provider_failed']);
  assert.equal(fx.row('owner').microUsd, 20_000);
  assert.equal(fx.row('owner').failed, 1);
  assert.equal(fx.service.adminStatus().breaker.open, false, 'one failure leaves the breaker closed');

  fx.clock.t += MINUTE;
  fx.provider.scripts.push(async (input, o) => {
    o.onUsage(61);
    o.onUsage(null);
    return { plan: PLAN };
  });
  res = await fx.ask();
  assert.equal(res.status, 200, 'the drawing happens');
  assert.equal(fx.row('owner').microUsd, 40_000);
  assert.equal(fx.engine.jobs.length, 1);
  const admin = fx.service.adminStatus();
  assert.deepEqual([admin.breaker.open, admin.breaker.reason, admin.breaker.until], [true, 'no_cost', fx.clock.t + 15 * MINUTE]);
  fx.engine.done(0);
  const calls = fx.provider.calls.length;
  fx.clock.t += MINUTE;
  assert.deepEqual([(await fx.ask()).status], [503]);
  assert.equal((await fx.status()).body.reason, 'resting');
  assert.equal(fx.provider.calls.length, calls);
  fx.clock.t += 15 * MINUTE;
  assert.equal((await fx.ask()).status, 200);
});

test('breaker: each status opens it for its time; zero provider calls while open', async (t) => {
  const rows = [
    [{ httpStatus: 402, limitSource: null }, 'credits', 30 * MINUTE],
    [{ httpStatus: 403, limitSource: 'openrouter_key_limit' }, 'budget', 30 * MINUTE],
    [{ httpStatus: 401, limitSource: null }, 'key', 60 * MINUTE],
    [{ httpStatus: 429, limitSource: null }, 'rate', MINUTE],
  ];
  for (const [extra, reason, ms] of rows) {
    const { fx } = await ready(t);
    assert.equal(fx.service.adminStatus().breaker.open, false);
    fx.provider.scripts.push(async () => { throw failure('provider_unavailable', extra); });
    assert.equal((await fx.ask()).status, 502);
    const breaker = fx.service.adminStatus().breaker;
    assert.deepEqual([breaker.open, breaker.reason, breaker.until], [true, reason, fx.clock.t + ms], reason);
    assert.equal(fx.row('owner').microUsd, 0, 'an error status costs nothing');
    const calls = fx.provider.calls.length;
    fx.clock.t += ms - 1;
    const closed = await fx.ask();
    assert.deepEqual([closed.status, closed.body.error], [503, 'unavailable'], reason);
    assert.equal(fx.provider.calls.length, calls);
    fx.clock.t += 1;
    assert.equal((await fx.ask()).status, 200, reason + ' flows again');
  }
});

test('breaker: five provider failures open it for 5, then 15, then 60 minutes; a success resets it', async (t) => {
  const { fx } = await ready(t);
  const fail = () => fx.provider.scripts.push(async () => { throw failure('provider_unavailable', { httpStatus: 503 }); });
  const step = async () => {
    fail();
    fx.clock.t += MINUTE;
    return (await fx.ask()).status;
  };
  for (let i = 0; i < 4; i += 1) assert.equal(await step(), 502);
  assert.equal(fx.service.adminStatus().breaker.open, false);
  assert.equal(await step(), 502);
  let breaker = fx.service.adminStatus().breaker;
  assert.deepEqual([breaker.reason, breaker.until - fx.clock.t], ['provider', 5 * MINUTE]);
  fx.clock.t += 5 * MINUTE;
  for (let i = 0; i < 5; i += 1) assert.equal(await step(), 502);
  breaker = fx.service.adminStatus().breaker;
  assert.equal(breaker.until - fx.clock.t, 15 * MINUTE);
  fx.clock.t += 15 * MINUTE;
  for (let i = 0; i < 5; i += 1) assert.equal(await step(), 502);
  assert.equal(fx.service.adminStatus().breaker.until - fx.clock.t, 60 * MINUTE);
  fx.clock.t += 60 * MINUTE;
  for (let i = 0; i < 5; i += 1) assert.equal(await step(), 502);
  assert.equal(fx.service.adminStatus().breaker.until - fx.clock.t, 60 * MINUTE, 'stays at 60');
  fx.clock.t += 60 * MINUTE;
  // A success resets the run and the escalation.
  fx.clock.t += DAY; // a new day for the daily limit
  assert.equal((await fx.ask()).status, 200);
  fx.engine.done(fx.engine.jobs.length - 1);
  for (let i = 0; i < 4; i += 1) assert.equal(await step(), 502);
  assert.equal(fx.service.adminStatus().breaker.open, false);
  assert.equal(await step(), 502);
  assert.equal(fx.service.adminStatus().breaker.until - fx.clock.t, 5 * MINUTE);
  // A timeout counts as a provider failure too, without a status.
  const { fx: other } = await ready(t);
  for (let i = 0; i < 5; i += 1) {
    other.provider.scripts.push(async () => { throw failure('provider_unavailable'); });
    other.clock.t += MINUTE;
    assert.equal((await other.ask()).status, 502);
  }
  assert.equal(other.service.adminStatus().breaker.reason, 'provider');
});

test('breaker: cost_guard is latched until restart', async (t) => {
  const { fx } = await ready(t);
  fx.provider.scripts.push(async (input, o) => { o.onUsage(61); o.onUsage(25_000); return { plan: PLAN }; });
  assert.equal((await fx.ask()).status, 200, 'the paid drawing still happens');
  assert.equal(fx.row('owner').microUsd, 25_061, 'the actual cost is charged');
  fx.engine.done(0);
  fx.clock.t += DAY;
  const admin = fx.service.adminStatus();
  assert.deepEqual(admin.breaker, { open: true, reason: 'cost_guard', until: null });
  const calls = fx.provider.calls.length;
  assert.equal((await fx.ask()).status, 503);
  assert.equal(fx.provider.calls.length, calls);
});

test('the words never move the breaker: unclear verdicts, bad plans and refusals', async (t) => {
  const { fx } = await ready(t);
  for (const code of ['review_unclear', 'bad_plan', 'content_blocked']) {
    for (let i = 0; i < 10; i += 1) {
      fx.provider.scripts.push(async (input, o) => {
        o.onUsage(61);
        if (code !== 'review_unclear') o.onUsage(570);
        throw failure(code, { stage: code === 'content_blocked' ? 'plan' : 'review' });
      });
      fx.clock.t += DAY;
      const res = await fx.ask();
      assert.equal(res.status, 422, code);
      if (code === 'bad_plan') assert.deepEqual(res.body, { error: 'bad_plan' });
      else assert.deepEqual(res.body, { error: 'content_blocked', stage: code === 'content_blocked' ? 'plan' : 'review' });
    }
  }
  assert.equal(fx.service.adminStatus().breaker.open, false);
  fx.clock.t += DAY;
  assert.equal((await fx.ask()).status, 200);
});

test('an unknown cost on a word-decided outcome is charged in full but rests nobody else', async (t) => {
  const { fx } = await ready(t);
  fx.join(fx.room('ROOM2', 'other'), 'other');
  fx.store.grantConsent('other', VERSION);
  for (const code of ['content_blocked', 'review_unclear', 'bad_plan']) {
    fx.provider.scripts.push(async (input, o) => {
      o.onUsage(null); // the reviewer's or planner's reply reported no cost
      throw failure(code, { stage: code === 'content_blocked' ? 'review' : 'plan' });
    });
    const before = fx.row('owner')?.microUsd || 0;
    const res = await fx.ask();
    assert.equal(res.status, 422, code);
    assert.equal(fx.row('owner').microUsd - before, 20_000, `${code}: the whole reservation is charged`);
    assert.equal(fx.service.adminStatus().breaker.open, false, `${code}: the breaker stays closed`);
    const other = await fx.status('ROOM2', 'other');
    assert.equal(other.body.reason, null, `${code}: another subscriber is not resting`);
    fx.clock.t += MINUTE;
  }
  assert.equal((await fx.ask('ROOM2', 'other')).status, 200, 'another subscriber can still ask');
});

test('outcomes are recorded: refused for content_blocked, failed for the rest', async (t) => {
  const { fx } = await ready(t);
  fx.provider.scripts.push(async (input, o) => { o.onUsage(61); throw failure('content_blocked', { stage: 'review' }); });
  assert.deepEqual((await fx.ask()).body, { error: 'content_blocked', stage: 'review' });
  fx.clock.t += MINUTE;
  fx.provider.scripts.push(async (input, o) => { o.onUsage(61); throw failure('review_unclear', { stage: 'review' }); });
  assert.deepEqual((await fx.ask()).body, { error: 'content_blocked', stage: 'review' });
  const row = fx.row('owner');
  assert.deepEqual([row.refused, row.failed, row.microUsd, row.dayRefused], [1, 1, 122, 1]);
});

// ---- Stopping -----------------------------------------------------------------------------------

test('DELETE while drawing cancels the job; while thinking it fails the next eligibility check without aborting', async (t) => {
  const { fx, room } = await ready(t);
  assert.equal((await fx.ask()).status, 200);
  const stop = await fx.stop();
  assert.deepEqual([stop.status, stop.body], [200, { ok: true, stopped: true }]);
  assert.deepEqual(fx.engine.cancels, [{ room: 'ROOM1', jobId: 'job1', reason: 'owner' }]);
  fx.engine.done(0, 'canceled');
  assert.deepEqual(fx.broadcasts.at(-1).message, { type: 'buddy_state', phase: 'idle', outcome: 'stopped' });

  fx.clock.t += MINUTE;
  const gate = deferred();
  let seen = null;
  fx.provider.scripts.push(async (input, o) => {
    o.onUsage(61);
    await gate.promise;
    seen = { eligible: o.isEligible(), aborted: o.signal.aborted };
    if (!seen.eligible) throw failure('not_eligible');
    return { plan: PLAN };
  });
  const pending = fx.ask();
  await waitFor(() => fx.provider.calls.length === 2, 'the provider call');
  assert.equal((await fx.status()).body.state.phase, 'thinking');
  const during = await fx.stop();
  assert.deepEqual(during.body, { ok: true, stopped: true });
  gate.resolve();
  const res = await pending;
  assert.deepEqual([res.status, res.body.error], [403, 'not_eligible']);
  assert.deepEqual(seen, { eligible: false, aborted: false });
  assert.equal(fx.engine.jobs.length, 1, 'nothing more was queued');
  assert.equal(fx.row('owner').microUsd, 631 + 61);
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });
  void room;
});

test('turning consent off and erasure also stop a request in progress', async (t) => {
  const { fx } = await ready(t);
  const gate = deferred();
  let eligible = null;
  fx.provider.scripts.push(async (input, o) => {
    o.onUsage(61);
    await gate.promise;
    eligible = o.isEligible();
    return eligible ? { plan: PLAN } : Promise.reject(failure('not_eligible'));
  });
  const pending = fx.ask();
  await waitFor(() => fx.provider.calls.length === 1);
  const off = await fx.call('DELETE', '/api/me/ai-buddy/consent', { token: 'tok_owner' });
  assert.deepEqual([off.status, off.body], [200, { consented: false }]);
  gate.resolve();
  assert.equal((await pending).status, 403);
  assert.equal(eligible, false);
  assert.equal(fx.realStore.consent('owner'), null);

  // Erasure during a request: canceled, and the rows are gone.
  fx.store.grantConsent('owner', VERSION);
  fx.clock.t += MINUTE;
  const gate2 = deferred();
  fx.provider.scripts.push(async (input, o) => {
    o.onUsage(61);
    await gate2.promise;
    return o.isEligible() ? { plan: PLAN } : Promise.reject(failure('not_eligible'));
  });
  const pending2 = fx.ask();
  await waitFor(() => fx.provider.calls.length === 2);
  fx.service.scrub('owner');
  assert.equal(readFileSync(fx.ledgerPath, 'utf8').includes(sha('owner')), false);
  gate2.resolve();
  assert.equal((await pending2).status, 403);
  assert.equal(readFileSync(fx.ledgerPath, 'utf8').includes(sha('owner')), false, 'a settle after erasure does not bring the row back');
  assert.equal(fx.engine.jobs.length, 0);
  // Erasure while drawing cancels the job.
  fx.store.grantConsent('owner', VERSION);
  fx.clock.t += MINUTE;
  assert.equal((await fx.ask()).status, 200);
  fx.service.scrub('owner');
  assert.deepEqual(fx.engine.cancels.at(-1), { room: 'ROOM1', jobId: 'job1', reason: 'owner' });
});

test('the watchdog ends a drawing whose onDone never comes', async (t) => {
  const { fx } = await ready(t);
  assert.equal((await fx.ask()).status, 200);
  const [watchdog] = fx.timers;
  assert.equal(watchdog.ms, 74_000);
  fx.clock.t += watchdog.ms;
  watchdog.fn();
  assert.deepEqual(fx.engine.cancels, [{ room: 'ROOM1', jobId: 'job1', reason: 'timeout' }]);
  assert.deepEqual(fx.broadcasts.at(-1).message, { type: 'buddy_state', phase: 'idle', outcome: 'stopped' });
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });
  fx.engine.done(0, 'canceled');
  assert.equal(fx.broadcasts.filter((b) => b.message.phase === 'idle').length, 1);
  // A very long estimate is capped at five minutes.
  fx.clock.t += MINUTE;
  fx.engine.enqueueQueue.push({ ok: true, jobId: 'long', etaMs: 10 * MINUTE });
  assert.equal((await fx.ask()).status, 200);
  assert.equal(fx.timers.at(-1).ms, 5 * MINUTE);
});

test('the hang guard: a provider that never settles fails at 50 s, charged in full; a late result changes nothing', async (t) => {
  const { fx } = await ready(t);
  const late = deferred();
  let usage = null;
  fx.provider.scripts.push((input, o) => {
    usage = o.onUsage;
    o.onUsage(61);
    return late.promise;
  });
  const pending = fx.ask();
  await waitFor(() => fx.hangs.length === 1, 'the hang guard');
  assert.equal(fx.hangs[0].ms, 50_000);
  fx.hangs[0].controller.abort();
  const res = await pending;
  assert.deepEqual([res.status, res.body.error], [502, 'provider_failed']);
  assert.deepEqual((await fx.status()).body.state, { phase: 'idle' });
  const before = readFileSync(fx.ledgerPath, 'utf8');
  assert.equal(fx.row('owner').microUsd, 20_000);
  usage(570);
  late.resolve({ plan: PLAN });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(readFileSync(fx.ledgerPath, 'utf8'), before);
  assert.equal(fx.engine.jobs.length, 0);
});

test('stop(): grid wait, provider and enqueue retry all answer 503 server_restarting at once', async (t) => {
  const fx = await fixture(t);
  for (const pid of ['owner1', 'owner2', 'owner3']) {
    fx.join(fx.room('R' + pid.toUpperCase(), pid), pid);
    fx.store.grantConsent(pid, VERSION);
  }
  fx.sleepImpl = () => new Promise(() => {}); // no sleep ever resolves
  fx.engine.findImpl = (room) => (room.code === 'ROWNER1' ? { ok: false, reason: 'not_ready' } : { ok: true, area: { ...fx.engine.defaultArea } });
  fx.engine.enqueueImpl = () => ({ ok: false, reason: 'busy' });
  const hung = deferred();
  fx.provider.scripts.push((input, o) => { o.onUsage(61); return hung.promise; }); // owner2
  const a = fx.ask('ROWNER1', 'owner1');
  await waitFor(() => fx.sleeps.length === 1, 'owner1 waiting for the grid');
  const b = fx.ask('ROWNER2', 'owner2');
  await waitFor(() => fx.provider.calls.length === 1, 'owner2 inside the provider');
  const c = fx.ask('ROWNER3', 'owner3');
  await waitFor(() => fx.engine.attempts.length === 1 && fx.sleeps.length === 2, 'owner3 retrying the enqueue');
  assert.equal(fx.service.adminStatus().inFlight, 3);
  fx.service.stop();
  const answers = await Promise.all([a, b, c]);
  for (const res of answers) assert.deepEqual([res.status, res.body], [503, { error: 'server_restarting' }]);
  assert.equal(fx.row('owner1'), null, 'no reservation before the grid');
  assert.equal(fx.row('owner2').microUsd, 20_000, 'the call in flight is charged the whole reservation');
  assert.equal(fx.row('owner2').reserved, 0);
  assert.equal(fx.row('owner3').microUsd, 631, 'what was reported');
  assert.equal(fx.service.adminStatus().inFlight, 0, 'every lock is free');
  assert.doesNotThrow(() => fx.service.stop());
  assert.equal(fx.sleeps.length, 2, 'no further sleep');
  hung.resolve({ plan: PLAN });
});

// ---- Consent ---------------------------------------------------------------------------------------

test('consent: PUT and DELETE', async (t) => {
  const fx = await fixture(t);
  const room = fx.room('ROOM1');
  fx.join(room, 'owner');
  const put = (pid, body) => fx.call('PUT', '/api/me/ai-buddy/consent', { token: pid && 'tok_' + pid, body });
  assert.equal((await put(null, { consentVersion: VERSION })).status, 401);
  assert.deepEqual([(await put('free', { consentVersion: VERSION })).status], [403]);
  assert.deepEqual((await put('owner', { consentVersion: 'old' })).body, { error: 'consent_required' });
  const ok = await put('owner', { consentVersion: VERSION });
  assert.deepEqual([ok.status, ok.body], [200, { consented: true }]);
  assert.equal(ok.headers.get('cache-control'), 'private, no-store');
  assert.equal((await fx.status()).body.consented, true);
  assert.equal(fx.realStore.consent('owner').version, VERSION);
  const off = await fx.call('DELETE', '/api/me/ai-buddy/consent', { token: 'tok_owner' });
  assert.deepEqual([off.status, off.body], [200, { consented: false }]);
  assert.equal((await fx.status()).body.consented, false);
  assert.deepEqual((await fx.ask()).body, { error: 'consent_required' });
  assert.equal((await fx.call('DELETE', '/api/me/ai-buddy/consent', {})).status, 401);
  // Six changes in ten minutes per account (three were made above).
  for (let i = 0; i < 3; i += 1) assert.equal((await put('owner', { consentVersion: VERSION })).status, 200);
  assert.deepEqual([(await put('owner', { consentVersion: VERSION })).status], [429]);
  fx.clock.t += 10 * MINUTE;
  assert.equal((await put('owner', { consentVersion: VERSION })).status, 200);
});

// ---- Operator numbers ---------------------------------------------------------------------------------

test('admin: the key is required; numbers, no hashes, no text', async (t) => {
  const { fx } = await ready(t);
  assert.equal((await fx.ask('ROOM1', 'owner', { prompt: 'a secret unicorn idea' })).status, 200);
  assert.equal((await fx.call('GET', '/api/admin/ai-buddy')).status, 401);
  const res = await fx.call('GET', '/api/admin/ai-buddy', { headers: { 'x-admin-key': 'admin' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = res.body;
  assert.equal(body.enabled, true);
  assert.deepEqual(body.requires, { flag: true, accounts: true, billing: true, key: true, bots: true });
  assert.equal(body.model, 'test/planner');
  assert.equal(body.month, '2026-11');
  assert.deepEqual(body.totals, { usd: 0.000631, reservedUsd: 0, requests: 1, drawings: 1, refused: 0, failed: 0,
    subscribers: 1, averageDrawingUsd: 0.000631 });
  assert.deepEqual(body.breaker, { open: false, reason: null, until: null });
  assert.equal(body.inFlight, 1);
  assert.equal(body.broken, false);
  const text = JSON.stringify(body) + JSON.stringify(fx.service.adminStatus());
  assert.equal(/[0-9a-f]{64}/.test(text), false, 'no 64-character hex string');
  for (const word of ['unicorn', 'secret', 'ROOM1', 'owner"']) assert.equal(text.includes(word), false, word);
});

test('P9 and P10: one request per account, four thinking site-wide', async (t) => {
  const fx = await fixture(t);
  const gate = deferred();
  for (let i = 1; i <= 5; i += 1) {
    const pid = 'owner' + i;
    fx.join(fx.room('R' + i, pid), pid);
    fx.store.grantConsent(pid, VERSION);
  }
  for (let i = 0; i < 4; i += 1) {
    fx.provider.scripts.push(async (input, o) => { o.onUsage(61); await gate.promise; o.onUsage(570); return { plan: PLAN }; });
  }
  const pending = [1, 2, 3, 4].map((i) => fx.ask('R' + i, 'owner' + i));
  await waitFor(() => fx.provider.calls.length === 4, 'four requests thinking');
  const busy = await fx.ask('R1', 'owner1');
  assert.deepEqual([busy.status, busy.body.error], [409, 'busy']);
  const full = await fx.ask('R5', 'owner5');
  assert.deepEqual([full.status, full.body.error], [503, 'server_busy']);
  assert.equal(fx.provider.calls.length, 4);
  assert.equal(fx.row('owner5'), null, 'nothing reserved');
  gate.resolve();
  for (const res of await Promise.all(pending)) assert.equal(res.status, 200);
  // Drawing does not count as thinking.
  assert.equal((await fx.ask('R5', 'owner5')).status, 200);
});
