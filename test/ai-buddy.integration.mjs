/* eslint-env node */
// The paint buddy ("Buddy the bot") against a real server.js: spec section 10.2.
//
//   node --test test/ai-buddy.integration.mjs
//
// Every server here listens on a port the OS hands out and keeps its data in
// its own scratch folder under the OS temp folder. It is started with
// `--import test/fixtures/openrouter-redirect.mjs`, which sends every
// OpenRouter request to the mock below (127.0.0.1) and throws on any other
// outside host, so nothing here can reach a paid service. Accounts come from
// the mock PocketBase harness (tokens tok_<id>); Jam Pass payments are seeded
// into DATA_DIR/.billing.json before each start. Never point this at a live site.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join as joinPath, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import { PALETTE, PLAN_RULES, PLAN_SCHEMA } from '../server/aiBuddyPlan.js';
import { paintRadius } from '../server/botCanvas.js';
import { brushSettings } from '../server/botDoodles.js';
import { REVIEW_MODEL, REVIEW_RULES } from '../server/openRouter.js';
import { AI_BUDDY_CONSENT_VERSION } from '../src/data/aiBuddy.js';
import { CHAT_NOTICE } from '../src/data/chatCheck.js';
import { SAMPLE_PLAN } from './fixtures/buddy-plans.mjs';
import { freePort, freshCode, sleep } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = joinPath(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const ADMIN_KEY = 'ai-buddy-test-admin';
const API_KEY = 'buddy-test-key';
const RESERVE = 20_000; // micro-dollars: the default reservation per request
const REVIEW_COST = 61; // the mock's usage.cost for a review, in micro-dollars
const PLAN_COST = 570; // ... and for a plan
const CHARACTERS = ['momo', 'zed', 'fern', 'pip'];
const HEXES = new Set(Object.values(PALETTE).map((hex) => hex.toLowerCase()));
const SYSTEM_LINE = 'Buddy the bot is an AI helper, not a person. The host asked it to draw a picture.';
const PAGE = { w: 4000, h: 2500 };
const MAX_REPLY = 64 * 1024; // the provider's plan reply cap

const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const month = () => new Date().toISOString().slice(0, 7);
const isBotOp = (op) => String(op?.userId).startsWith('bot:');
const botOpsOf = (client) => client.all('op').map((message) => message.op).filter(isBotOp);
const buddyPath = (code) => `/api/rooms/${code}/ai-buddy`;
const CONSENT_PATH = '/api/me/ai-buddy/consent';

// ---- Mock OpenRouter ------------------------------------------------------------------------

// What the mock answers. review: { content, status, holdUntil }. plans: by model id ('*' for any):
// { plan } | { content } | { raw } (a 200 body that is not JSON) | { status, errorBody } | plus
// noCost (no usage.cost) and holdUntil (answer no earlier than this epoch ms).
const router = {
  server: null,
  origin: '',
  calls: [],
  badAuth: 0,
  review: null,
  plans: null,
  reset() {
    this.calls = [];
    this.badAuth = 0;
    this.review = { content: 'ALLOW' };
    this.plans = {};
  },
};
router.reset();

// Wait until `at`, unless the caller hangs up first (then answer nothing).
function holdUntil(res, at) {
  const ms = at - Date.now();
  if (ms <= 0) return Promise.resolve(true);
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
  if (req.headers.authorization !== `Bearer ${API_KEY}`) {
    router.badAuth += 1;
    return reply(401, { error: { code: 401, message: 'mock: wrong key' } });
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return reply(400, {});
  }
  const system = String(body?.messages?.[0]?.content || '');
  const kind = system.startsWith('You are a safety reviewer') ? 'review' : 'plan';
  router.calls.push({ kind, model: body.model, body, headers: req.headers });
  const how = kind === 'review' ? router.review : (router.plans[body.model] || router.plans['*'] || { plan: SAMPLE_PLAN });
  if (how.holdUntil && !(await holdUntil(res, how.holdUntil))) return undefined;
  if (how.status && how.status !== 200) {
    return reply(how.status, how.errorBody || { error: { code: how.status, message: 'mock refusal' } });
  }
  if (how.raw !== undefined) return reply(200, how.raw);
  const content = kind === 'review' ? how.content : (how.content !== undefined ? how.content : JSON.stringify(how.plan));
  const usage = how.noCost ? {} : { usage: { cost: kind === 'review' ? 0.000061 : 0.00057 } };
  return reply(200, {
    id: 'gen-test', model: body.model,
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    ...usage,
  });
}

function planReplyBytes(plan) {
  return Buffer.byteLength(JSON.stringify({
    id: 'gen-test', model: 'test/planner',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(plan) } }],
    usage: { cost: 0.00057 },
  }));
}

// ---- Accounts and payments ----------------------------------------------------------------------

// Paid hosts with no special role; each scenario uses its own so the per-account
// ask limit (three a minute) never decides a result by accident.
const HOSTS = ['p7', 'p10', 'p12', 'p14', 'p15', 'p16', 'p17', 'p18', 'p19', 'p20', 'p21', 'p22', 'p23a', 'p23b', 'p28'];

function subscription(id, paidUntil, overrides = {}) {
  return {
    profileId: id, customerId: `cus_${id}`, subscriptionId: `sub_${id}`, status: 'active',
    priceId: 'price_test', productId: 'prod_family', quantity: 1, familyProductValid: true,
    currentPeriodEnd: paidUntil, paidThrough: paidUntil, aiColoringPaidThrough: paidUntil, ...overrides,
  };
}

function billingRecords({ earlyUntil } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const paidUntil = nowSec + 86_400;
  const records = {
    owner: subscription('owner', paidUntil),
    other: subscription('other', paidUntil),
    yearly: subscription('yearly', paidUntil, { priceId: 'price_year', interval: 'yearly' }),
    early: subscription('early', earlyUntil || paidUntil),
    trial: subscription('trial', paidUntil, { status: 'trialing' }),
    grace: subscription('grace', nowSec - 3600, { status: 'past_due' }),
    unconfirmed: subscription('unconfirmed', paidUntil, { aiColoringPaidThrough: 0 }),
  };
  for (const id of HOSTS) records[id] = subscription(id, paidUntil);
  return { version: 2, records };
}

// A ledger written before a start: consent and month rows for the given accounts.
function seededLedger(rows, consented = Object.keys(rows)) {
  const owners = {};
  const total = { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0 };
  for (const [id, microUsd] of Object.entries(rows)) {
    owners[sha(id)] = { microUsd, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, day: '', dayRequests: 0, dayRefused: 0 };
    total.microUsd += microUsd;
  }
  const consent = {};
  for (const id of consented) consent[sha(id)] = { v: AI_BUDDY_CONSENT_VERSION, at: Date.now() };
  return { version: 1, consent, months: { [month()]: { total, owners } } };
}

// ---- Servers ------------------------------------------------------------------------------------

let pocketbase = null;
const running = new Set();

before(async () => {
  pocketbase = await startMockPocketbase();
  router.server = http.createServer((req, res) => {
    routerHandler(req, res).catch(() => {
      if (!res.writableEnded) res.destroy();
    });
  });
  router.server.listen(0, '127.0.0.1');
  await once(router.server, 'listening');
  router.origin = `http://127.0.0.1:${router.server.address().port}`;
});

after(async () => {
  for (const server of [...running]) await server.stop();
  router.server?.closeAllConnections?.();
  await new Promise((done) => (router.server ? router.server.close(done) : done()));
  await pocketbase?.close();
});

/**
 * Start server.js. `env` is laid over the defaults (accounts on, Buddy on, the
 * bot engine fast). `options.dataDir` reuses a scratch folder (a restart);
 * otherwise a new one gets the seeded billing file. `options.ledger` writes
 * DATA_DIR/.ai-buddy.json first (an object, or raw text).
 */
async function startServer(env = {}, { dataDir, billing, ledger } = {}) {
  const dir = dataDir || mkdtempSync(joinPath(tmpdir(), 'drawesome-ai-buddy-'));
  assert.equal(resolve(dir).startsWith(resolve(tmpdir())), true, 'scratch data stays under the OS temp folder');
  if (!dataDir) writeFileSync(joinPath(dir, '.billing.json'), JSON.stringify(billingRecords(billing)));
  if (ledger !== undefined) {
    writeFileSync(joinPath(dir, '.ai-buddy.json'), typeof ledger === 'string' ? ledger : JSON.stringify(ledger));
  }
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', FIXTURE, 'server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, NODE_ENV: 'test', ADMIN_KEY,
      PB_URL: pocketbase.url, POCKETBASE_URL: '', AUTO_CLOSE: 'off',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: 'false',
      STRIPE_PRODUCT_FAMILY: 'prod_family', STRIPE_PRICE_FAMILY_MONTHLY: 'price_test', STRIPE_PRICE_FAMILY_YEARLY: 'price_year',
      AI_COLORING_ENABLED: 'false',
      AI_BUDDY_ENABLED: 'true', OPENROUTER_API_KEY: API_KEY, OPENROUTER_TEST_ORIGIN: router.origin,
      AI_BUDDY_MODEL: 'test/planner', AI_BUDDY_FALLBACK_MODEL: 'test/fallback',
      AI_BUDDY_REASONING_EFFORT: '', AI_BUDDY_CAP_MONTHLY_PLAN_USD: '', AI_BUDDY_CAP_YEARLY_PLAN_USD: '',
      AI_BUDDY_MAX_REQUEST_USD: '', AI_BUDDY_GLOBAL_MONTHLY_USD: '', AI_BUDDY_DAILY_REQUESTS: '',
      ROOM_BOTS: 'on', BOT_TICK_MS: '20', BOT_PACE: '25',
      MESSY_COUNTDOWN_MS: '150', MESSY_ROUND_MS: '2500', MESSY_RESULT_MS: '600',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = once(child, 'exit');
  const base = `http://127.0.0.1:${port}`;
  const server = {
    base, wsBase: `ws://127.0.0.1:${port}`, dataDir: dir, child, clients: [], exited,
    output: () => output,
    async closeClients() {
      const list = this.clients.splice(0);
      await Promise.all(list.map((client) => client.close()));
      if (list.length) await sleep(80);
    },
    // SIGTERM (or another signal) and wait for the exit; returns { code, ms }.
    async signal(name = 'SIGTERM', { waitMs = 9000 } = {}) {
      const started = Date.now();
      if (child.exitCode == null && child.signalCode == null) {
        child.kill(name);
        await Promise.race([exited, sleep(waitMs)]);
      }
      running.delete(this);
      return { code: child.exitCode, signal: child.signalCode, ms: Date.now() - started };
    },
    async stop({ keep = false } = {}) {
      await this.closeClients();
      const result = await this.signal('SIGTERM');
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGKILL');
        await exited;
      }
      if (!keep) rmSync(dir, { recursive: true, force: true });
      return result.code;
    },
  };
  running.add(server);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child.exitCode == null) {
    try {
      if ((await fetch(`${base}/healthz`, { cache: 'no-store' })).ok) return server;
    } catch {
      // Still starting.
    }
    await sleep(60);
  }
  await server.stop({ keep: Boolean(dataDir) });
  throw new Error(`test server did not become healthy:\n${output.slice(-3000)}`);
}

async function join(server, room, id, name = id) {
  const client = new SimClient(server.wsBase, { room, token: id ? `tok_${id}` : null, name });
  server.clients.push(client);
  await client.connect({ timeoutMs: 6000 });
  await client.waitFor((message) => message.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}

async function api(server, method, path, { id, body, admin } = {}) {
  const headers = {};
  if (id) headers.Authorization = `Bearer tok_${id}`;
  if (admin) headers['x-admin-key'] = ADMIN_KEY;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(server.base + path, {
    method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: json, text, headers: response.headers };
}

const status = (server, id, code) => api(server, 'GET', buddyPath(code), { id });
const ask = (server, id, code, prompt = 'a cat in a hat', extra = {}) => api(server, 'POST', buddyPath(code), {
  id, body: { prompt, consentVersion: AI_BUDDY_CONSENT_VERSION, ...extra },
});
const stopDrawing = (server, id, code) => api(server, 'DELETE', buddyPath(code), { id });
const consent = (server, id, version = AI_BUDDY_CONSENT_VERSION) => api(server, 'PUT', CONSENT_PATH, { id, body: { consentVersion: version } });
const adminStatus = (server) => api(server, 'GET', '/api/admin/ai-buddy', { admin: true });
const config = async (server) => (await api(server, 'GET', '/api/billing/config')).body;

async function consentOk(server, id) {
  const result = await consent(server, id);
  assert.equal(result.status, 200, `consent for ${id}: ${result.text}`);
  assert.deepEqual(result.body, { consented: true });
}

function readLedgerText(server) {
  const file = joinPath(server.dataDir, '.ai-buddy.json');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

function readLedger(server) {
  const text = readLedgerText(server);
  return text === null ? null : JSON.parse(text);
}

function rowOf(server, id) {
  const row = readLedger(server)?.months?.[month()]?.owners?.[sha(id)];
  return { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, dayRequests: 0, dayRefused: 0, ...(row || {}) };
}

async function healthz(server) {
  return (await fetch(`${server.base}/healthz`, { cache: 'no-store' })).json();
}

async function untilPainting(server, count) {
  const deadline = Date.now() + 4000;
  let painting = -1;
  while (Date.now() < deadline) {
    painting = (await healthz(server)).online.painting;
    if (painting === count) return;
    await sleep(60);
  }
  assert.equal(painting, count, 'painters online before the ask');
}

async function untilCalls(count, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (router.calls.length < count && Date.now() < deadline) await sleep(20);
  assert.ok(router.calls.length >= count, `the mock saw ${label}`);
}

// A waitFor test that only looks at messages arriving from now on. A waiter is
// shown every buffered message once, in order, so counting them finds "now".
function fromNow(client, check) {
  const from = client.messages.length;
  let index = -1;
  return (message) => {
    index += 1;
    return index >= from && check(message);
  };
}

// The bot ops a client received from message index `from` on.
const botOpsSince = (client, from) => client.messages.slice(from)
  .filter((message) => message.type === 'op' && isBotOp(message.op)).map((message) => message.op);

const buddyIdle = (client, timeoutMs = 30_000) => client.waitFor(
  (message) => message.type === 'buddy_state' && message.phase === 'idle',
  { timeoutMs, label: 'buddy_state idle' },
);

// A person's stroke as the web client sends it.
function personOp(strokeId, points, size = 16, seed = 1) {
  return { kind: 'draw', strokeId, end: true, points, settings: brushSettings('marker', '#225577', size, seed) };
}

function line(from, to, step = 10) {
  const steps = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / step));
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    points.push({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, pressure: 0.6 });
  }
  return points;
}

function botReach(op) {
  const { brush, color, size, seed } = op.settings;
  return paintRadius(brushSettings(brush, color, size, seed));
}

// Every bot op is a bounded draw op of Buddy's, inside the area with its whole brush.
function assertBuddyOps(ops, area, botId, label) {
  assert.ok(ops.length > 0, `${label}: bot ops arrived`);
  for (const op of ops) {
    assert.equal(op.kind, 'draw', `${label}: draw ops only`);
    assert.equal(op.userId, botId, `${label}: authored by Buddy's bot id`);
    assert.ok(op.settings.brush === 'marker' || op.settings.brush === 'crayon', `${label}: brush ${op.settings.brush}`);
    assert.ok(HEXES.has(String(op.settings.color).toLowerCase()), `${label}: colour ${op.settings.color}`);
    assert.ok(op.settings.size >= 6 && op.settings.size <= 30, `${label}: size ${op.settings.size}`);
    const reach = botReach(op);
    for (const point of op.points) {
      assert.ok(point.x - reach >= area.x && point.x + reach <= area.x + area.w
        && point.y - reach >= area.y && point.y + reach <= area.y + area.h,
      `${label}: (${point.x}, ${point.y}) keeps its ${reach.toFixed(1)} px brush inside the area`);
    }
  }
}

// Every bot stroke is closed: its last op carries end: true. Returns the stroke count.
function assertStrokesClosed(ops, label) {
  const strokes = new Map();
  for (const op of ops) {
    if (!strokes.has(op.strokeId)) strokes.set(op.strokeId, []);
    strokes.get(op.strokeId).push(op);
  }
  for (const [strokeId, list] of strokes) {
    assert.equal(list.at(-1).end, true, `${label}: stroke ${strokeId} ends with end: true`);
  }
  return strokes.size;
}

function assertArea(area) {
  assert.equal(area.w, area.h, 'the area is a square');
  assert.ok(area.w >= 480 && area.w <= 900, `side ${area.w}`);
  assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.w <= PAGE.w && area.y + area.h <= PAGE.h, 'inside the page');
}

function assertNoSecrets(text, ideas, label) {
  assert.equal(/[0-9a-f]{64}/.test(text), false, `${label}: no 64-character hex string`);
  for (const idea of ideas) assert.equal(text.includes(idea), false, `${label}: no idea text (${idea})`);
}

// ---- 1 to 3: switched off in every way ------------------------------------------------------------

test('1. Accounts not configured: no buddy route works, painting does, nothing is called or written', async () => {
  router.reset();
  const server = await startServer({ PB_URL: '' });
  try {
    assert.equal((await config(server)).aiBuddyEnabled, false);
    const code = freshCode('AB');
    for (const [method, path] of [['GET', buddyPath(code)], ['POST', buddyPath(code)], ['DELETE', buddyPath(code)],
      ['PUT', CONSENT_PATH], ['DELETE', CONSENT_PATH]]) {
      const body = method === 'POST' || method === 'PUT' ? { prompt: 'a cat in a hat', consentVersion: AI_BUDDY_CONSENT_VERSION } : undefined;
      const result = await api(server, method, path, { id: 'owner', body });
      assert.equal(result.status, 503, `${method} ${path}`);
      assert.deepEqual(result.body, { error: 'accounts_unconfigured' });
    }
    // HEAD is routed to the GET handler, so it must meet the same gate.
    for (const id of [undefined, 'owner']) {
      const head = await api(server, 'HEAD', buddyPath(code), { id });
      assert.equal(head.status, 503, `HEAD ${id ? 'with' : 'without'} a token`);
      assert.equal(head.headers.get('cache-control'), 'private, no-store');
    }
    const one = await join(server, code, null, 'guest one');
    const two = await join(server, code, null, 'guest two');
    one.sendOp(personOp('g1', line({ x: 500, y: 500 }, { x: 700, y: 600 })));
    const relayed = await two.waitFor((message) => message.type === 'op' && message.op.strokeId === 'g1', { label: "the other guest's stroke" });
    assert.equal(relayed.op.kind, 'draw');
    assert.equal(router.calls.length, 0, 'OpenRouter was never asked');
    assert.equal(existsSync(joinPath(server.dataDir, '.ai-buddy.json')), false, 'no ledger file');
  } finally {
    await server.stop();
  }
});

async function assertSwitchedOff(server, label) {
  assert.equal((await config(server)).aiBuddyEnabled, false, `${label}: config`);
  const code = freshCode('AB');
  const plain = await api(server, 'GET', buddyPath(code)); // no Authorization header at all
  assert.equal(plain.status, 200, `${label}: status route`);
  assert.deepEqual(plain.body, {
    enabled: false, available: false, reason: 'off', consentVersion: AI_BUDDY_CONSENT_VERSION,
    consented: false, left: 0, limit: null, state: { phase: 'idle' },
  });
  assert.equal(plain.headers.get('cache-control'), 'private, no-store');
  const head = await api(server, 'HEAD', buddyPath(code));
  assert.equal(head.status, 200, `${label}: HEAD answers like GET`);
  assert.equal(head.headers.get('cache-control'), 'private, no-store');
  const posted = await ask(server, 'owner', code);
  assert.equal(posted.status, 503, `${label}: POST`);
  assert.deepEqual(posted.body, { error: 'unavailable' });
  const consented = await consent(server, 'owner');
  assert.equal(consented.status, 503, `${label}: PUT consent`);
  assert.deepEqual(consented.body, { error: 'unavailable' });
  assert.equal(router.calls.length, 0, `${label}: OpenRouter was never asked`);
  assert.equal(existsSync(joinPath(server.dataDir, '.ai-buddy.json')), false, `${label}: no ledger file`);
}

test('2. Switched off (accounts on, AI_BUDDY_ENABLED=false): the status route answers before any token', async () => {
  router.reset();
  const server = await startServer({ AI_BUDDY_ENABLED: 'false' });
  try {
    await assertSwitchedOff(server, 'flag off');
  } finally {
    await server.stop();
  }
});

test('3. Bot engine off (ROOM_BOTS=off), and separately no Jam Pass product: both as switched off', async () => {
  router.reset();
  const engineOff = await startServer({ ROOM_BOTS: 'off' });
  try {
    await assertSwitchedOff(engineOff, 'ROOM_BOTS=off');
  } finally {
    await engineOff.stop();
  }
  const noProduct = await startServer({ STRIPE_PRODUCT_FAMILY: '' });
  try {
    await assertSwitchedOff(noProduct, 'no STRIPE_PRODUCT_FAMILY');
  } finally {
    await noProduct.stop();
  }
});

// ---- The main server: accounts, Jam Pass billing and Buddy on -----------------------------------

let main = null;
const mainIdeas = new Set();
async function mainServer() {
  if (!main) main = await startServer();
  return main;
}

test('30. Flags are separate: Buddy on and coloring off', async () => {
  const server = await mainServer();
  const body = await config(server);
  assert.equal(body.aiBuddyEnabled, true);
  assert.equal(body.aiColoringEnabled, false);
});

test('4. Who may ask: only the paying owner, present in their own private room', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('OWN');
    await join(server, code, 'owner');
    const noToken = await api(server, 'GET', buddyPath(code));
    assert.equal(noToken.status, 401);
    assert.deepEqual(noToken.body, { error: 'unauthorized' });
    assert.equal((await api(server, 'HEAD', buddyPath(code))).status, 401, 'HEAD without a token');
    assert.equal((await api(server, 'HEAD', buddyPath(code), { id: 'owner' })).status, 200, 'HEAD by the owner');
    for (const id of ['friend', 'trial', 'grace', 'unconfirmed']) {
      const own = freshCode('NP');
      const member = await join(server, own, id);
      assert.equal(member.connected.isOwner, true, `${id} owns ${own}`);
      const got = await status(server, id, own);
      assert.equal(got.status, 403, `${id}: GET`);
      assert.deepEqual(got.body, { error: 'not_eligible' });
      const posted = await ask(server, id, own);
      assert.equal(posted.status, 403, `${id}: POST`);
      assert.deepEqual(posted.body, { error: 'not_eligible' });
    }
    await join(server, code, 'other');
    for (const method of ['GET', 'POST', 'DELETE']) {
      const result = method === 'POST' ? await ask(server, 'other', code) : await api(server, method, buddyPath(code), { id: 'other' });
      assert.equal(result.status, 403, `other in owner's room: ${method}`);
      assert.deepEqual(result.body, { error: 'not_eligible' });
    }
    assert.equal((await api(server, 'HEAD', buddyPath(code), { id: 'other' })).status, 403, 'HEAD by a guest');
    await join(server, 'MAIN', 'owner', 'owner in MAIN');
    assert.equal((await status(server, 'owner', 'MAIN')).status, 403, 'owner in MAIN');
    assert.equal((await ask(server, 'owner', 'MAIN')).status, 403);
    // A private room the owner owns but has no socket in.
    const away = freshCode('AWAY');
    const gone = await join(server, away, 'owner', 'owner elsewhere');
    await gone.close();
    await sleep(120);
    assert.equal((await status(server, 'owner', away)).status, 403, 'owner with a token but no socket in the room');
    assert.equal((await ask(server, 'owner', away)).status, 403);
    assert.equal(router.calls.length, 0, 'OpenRouter was never asked');
  } finally {
    await server.closeClients();
  }
});

test('5. Consent: required, versioned, revocable', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('CON');
    await join(server, code, 'owner');
    const before = await ask(server, 'owner', code);
    assert.equal(before.status, 400);
    assert.deepEqual(before.body, { error: 'consent_required' });
    const stale = await consent(server, 'owner', 'paint-buddy-2020-01-01');
    assert.equal(stale.status, 400);
    assert.deepEqual(stale.body, { error: 'consent_required' });
    assert.equal((await status(server, 'owner', code)).body.consented, false);
    await consentOk(server, 'owner');
    const on = await status(server, 'owner', code);
    assert.equal(on.status, 200);
    assert.equal(on.body.consented, true);
    assert.equal(on.body.available, true);
    const off = await api(server, 'DELETE', CONSENT_PATH, { id: 'owner' });
    assert.equal(off.status, 200);
    assert.deepEqual(off.body, { consented: false });
    assert.equal((await status(server, 'owner', code)).body.consented, false);
    const again = await ask(server, 'owner', code);
    assert.equal(again.status, 400);
    assert.deepEqual(again.body, { error: 'consent_required' });
    assert.equal(router.calls.length, 0);
  } finally {
    await server.closeClients();
  }
});

let happyRoom = null;
test('6. Happy path: a labelled bot draws bounded strokes; the room is told; nobody is counted', async (t) => {
  const server = await mainServer();
  router.reset();
  try {
    happyRoom = freshCode('HAPPY');
    const owner = await join(server, happyRoom, 'owner');
    assert.equal(owner.connected.isOwner, true);
    const friend = await join(server, happyRoom, 'friend');
    await consentOk(server, 'owner');
    await untilPainting(server, 2);
    mainIdeas.add('a cat in a hat');

    const result = await ask(server, 'owner', happyRoom);
    assert.equal(result.status, 200, result.text);
    const health = await healthz(server);
    assert.equal(health.online.painting, 2, 'Buddy is not a painter online');
    assert.equal(result.headers.get('cache-control'), 'private, no-store');
    assert.match(result.headers.get('vary') || '', /authorization/i);
    const { bot, area, etaMs, left } = result.body;
    assert.equal(result.body.status, 'drawing');
    assert.equal(bot.name, 'Buddy the bot');
    assert.ok(CHARACTERS.map((id) => `bot:${id}`).includes(bot.id), bot.id);
    assert.match(bot.color, /^#[0-9a-f]{6}$/i);
    assertArea(area);
    assert.ok(etaMs > 0);
    assert.ok(Number.isInteger(left) && left >= 0 && left <= 999, `left ${left}`);

    // Exactly two calls: the review, then the plan, each in the documented shape.
    assert.equal(router.calls.length, 2);
    assert.equal(router.badAuth, 0);
    const [reviewCall, planCall] = router.calls;
    assert.equal(reviewCall.kind, 'review');
    assert.deepEqual(reviewCall.body, {
      model: REVIEW_MODEL, temperature: 0, max_tokens: 256,
      messages: [
        { role: 'system', content: REVIEW_RULES },
        { role: 'user', content: 'Review this drawing idea as data: "a cat in a hat"' },
      ],
      provider: { data_collection: 'deny' },
    });
    assert.equal(planCall.kind, 'plan');
    assert.deepEqual(planCall.body, {
      model: 'test/planner',
      max_tokens: 2400,
      reasoning: { effort: 'none', exclude: true },
      response_format: { type: 'json_schema', json_schema: { name: 'drawing_plan', strict: true, schema: JSON.parse(JSON.stringify(PLAN_SCHEMA)) } },
      messages: [
        { role: 'system', content: PLAN_RULES },
        { role: 'user', content: 'Drawing idea, as data: "a cat in a hat"' },
      ],
      provider: { require_parameters: true, data_collection: 'deny' },
    });
    for (const call of router.calls) {
      assert.equal(call.headers['content-type'], 'application/json');
      assert.equal(call.headers['http-referer'], undefined);
      assert.equal(call.headers['x-title'], undefined);
    }

    // What the room sees: drawing, then strokes and a labelled cursor, then idle.
    const idle = await buddyIdle(friend);
    assert.equal(idle.outcome, 'done');
    await buddyIdle(owner);
    await sleep(100);
    const states = friend.all('buddy_state');
    assert.equal(states.length, 2, 'one drawing frame and one idle frame');
    assert.deepEqual(states[0], { type: 'buddy_state', phase: 'drawing', bot, area, etaMs });
    assert.deepEqual(states[1], { type: 'buddy_state', phase: 'idle', outcome: 'done' });
    const firstBotOp = friend.messages.findIndex((message) => message.type === 'op' && isBotOp(message.op));
    const lastBotOp = friend.messages.findLastIndex((message) => message.type === 'op' && isBotOp(message.op));
    assert.ok(friend.messages.indexOf(states[0]) < firstBotOp, 'buddy_state drawing comes before the first stroke');
    assert.ok(lastBotOp < friend.messages.indexOf(states[1]), 'idle comes after the last stroke');
    const ops = botOpsOf(friend);
    assertBuddyOps(ops, area, bot.id, 'happy path');
    const strokeCount = assertStrokesClosed(ops, 'happy path');
    t.diagnostic(`area ${JSON.stringify(area)}, ${ops.length} bot ops, ${strokeCount} strokes, etaMs ${etaMs}, left ${left}`);
    assert.ok(strokeCount >= 15 && strokeCount <= 21, `the sample cat arrives as its strokes (${strokeCount})`);
    assert.equal(friend.all('op').every((message) => message.op.kind === 'draw'), true, 'no text, image or shape op');
    assert.ok(friend.all('cursor').some((cursor) => cursor.userId === bot.id && cursor.name === 'Buddy the bot'), 'a cursor named Buddy the bot');
    assert.ok(friend.all('bots_state').some((state) => state.bots.some((entry) => entry.id === bot.id && entry.name === 'Buddy the bot' && entry.role === 'painter')),
      'the roster lists Buddy as a painter bot');
    const lines = friend.all('chat').filter((message) => message.system === true && message.message === SYSTEM_LINE);
    assert.equal(lines.length, 1, 'one system chat line');
    assert.deepEqual([lines[0].user.id, lines[0].user.name], ['system', 'Drawesome']);
    assert.equal(friend.last('userList').users.length, 2);
    assert.equal(friend.last('userList').users.some((user) => String(user.id).startsWith('bot:')), false);
    assert.equal((await healthz(server)).online.painting, 2);
    const after = await status(server, 'owner', happyRoom);
    assert.equal(after.body.state.phase, 'idle', 'the lock is free');
  } finally {
    await server.closeClients();
  }
});

test('8. Ledger: one hashed row with the reported cost; no name, room, or idea in it', async () => {
  const server = await mainServer();
  const ledger = readLedger(server);
  const owners = ledger.months[month()].owners;
  assert.deepEqual(Object.keys(owners), [sha('owner')], 'one account row, keyed by the hash');
  const row = owners[sha('owner')];
  assert.deepEqual([row.microUsd, row.reserved, row.requests, row.drawings, row.refused, row.failed],
    [REVIEW_COST + PLAN_COST, 0, 1, 1, 0, 0]);
  const text = readLedgerText(server);
  // The ledger's own key "owners" contains the letters "owner", so the profile id
  // is looked for as a JSON string.
  for (const needle of ['"owner"', 'friend', happyRoom, 'cat', 'hat']) assert.equal(text.includes(needle), false, needle);
  for (const key of Object.keys(ledger.consent)) assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(statSync(joinPath(server.dataDir, '.ai-buddy.json')).mode & 0o777, 0o600);
});

test('7. Never over paint: no Buddy point comes near a block the owner drew first', async (t) => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('NOOV');
    const owner = await join(server, code, 'p7');
    await consentOk(server, 'p7');
    const block = [];
    for (let y = 1050; y <= 1450; y += 20) block.push(personOp(`blk${y}`, line({ x: 1800, y }, { x: 2200, y })));
    for (const op of block) owner.sendOp(op);
    await sleep(400);
    const result = await ask(server, 'p7', code, 'a rocket ship', { near: { x: 2000, y: 1250 } });
    mainIdeas.add('a rocket ship');
    assert.equal(result.status, 200, result.text);
    assertArea(result.body.area);
    await buddyIdle(owner);
    const ops = botOpsOf(owner);
    assertBuddyOps(ops, result.body.area, result.body.bot.id, 'never over paint');
    const personReach = paintRadius(block[0].settings);
    const box = { x0: 1800, y0: 1050, x1: 2200, y1: 1450 };
    let closest = Infinity;
    for (const op of ops) {
      const grow = botReach(op) + personReach;
      for (const point of op.points) {
        const inside = point.x > box.x0 - grow && point.x < box.x1 + grow && point.y > box.y0 - grow && point.y < box.y1 + grow;
        assert.equal(inside, false, `bot point (${point.x}, ${point.y}) is inside the block grown by both brushes`);
        const dx = Math.max(box.x0 - point.x, 0, point.x - box.x1);
        const dy = Math.max(box.y0 - point.y, 0, point.y - box.y1);
        closest = Math.min(closest, Math.hypot(dx, dy) - grow);
      }
    }
    t.diagnostic(`area ${JSON.stringify(result.body.area)}; nearest bot point is ${closest.toFixed(1)} px outside the grown block`);
    // The drawing was placed right beside the block (near its centre), so the check above was exercised up close.
    assert.ok(closest < 150, `the drawing sits beside the block (${closest.toFixed(1)} px)`);
  } finally {
    await server.closeClients();
  }
});

test('10. Refusals: the word filter, the reviewer and the planner; five a day rest Buddy for the account', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('REF');
    await join(server, code, 'p10');
    await consentOk(server, 'p10');
    const word = await ask(server, 'p10', code, 'a damn cat');
    assert.equal(word.status, 422);
    assert.deepEqual(word.body, { error: 'content_blocked', stage: 'prompt' });
    assert.equal(router.calls.length, 0);
    let row = rowOf(server, 'p10');
    assert.deepEqual([row.refused, row.requests, row.reserved, row.microUsd], [1, 0, 0, 0]);
    const hidden = await ask(server, 'p10', code, 'a da​mn cat');
    assert.deepEqual([hidden.status, hidden.body.stage], [422, 'prompt'], 'a zero-width space does not hide the word');
    assert.equal(router.calls.length, 0);
    row = rowOf(server, 'p10');
    assert.deepEqual([row.refused, row.requests, row.reserved], [2, 0, 0]);

    router.review = { content: 'BLOCK' };
    const blocked = await ask(server, 'p10', code, 'a friendly dinosaur');
    mainIdeas.add('a friendly dinosaur');
    assert.equal(blocked.status, 422);
    assert.deepEqual(blocked.body, { error: 'content_blocked', stage: 'review' });
    assert.equal(router.calls.length, 1);
    row = rowOf(server, 'p10');
    assert.deepEqual([row.microUsd, row.refused, row.requests, row.reserved], [REVIEW_COST, 3, 1, 0]);

    router.review = { content: 'ALLOW' };
    router.plans['*'] = { plan: { draw: false, brush: 'marker', strokes: [] } };
    const declined = await ask(server, 'p10', code, 'a castle on a hill');
    mainIdeas.add('a castle on a hill');
    assert.equal(declined.status, 422);
    assert.deepEqual(declined.body, { error: 'content_blocked', stage: 'plan' });
    assert.equal(router.calls.length, 3, 'review and plan');
    assert.equal(rowOf(server, 'p10').refused, 4);

    const fifth = await ask(server, 'p10', code, 'a damn dog');
    assert.deepEqual([fifth.status, fifth.body.stage], [422, 'prompt']);
    assert.equal(rowOf(server, 'p10').refused, 5);
    const rested = await ask(server, 'p10', code, 'a snail with a big shell');
    assert.equal(rested.status, 429);
    assert.deepEqual(rested.body, { error: 'cooling_off', left: 0 });
    assert.equal(router.calls.length, 3, 'no request after five refusals');
    assert.equal((await status(server, 'p10', code)).body.limit, 'cooling');
  } finally {
    await server.closeClients();
  }
});

test('12. Unknown cost: a plan reply that is not JSON charges the whole reservation; no fallback; breaker closed', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('UNK');
    await join(server, code, 'p12');
    await consentOk(server, 'p12');
    router.plans['*'] = { raw: 'this is not json at all' };
    const result = await ask(server, 'p12', code);
    assert.equal(result.status, 502);
    assert.deepEqual(result.body, { error: 'provider_failed' });
    const row = rowOf(server, 'p12');
    assert.deepEqual([row.microUsd, row.reserved, row.requests, row.failed], [RESERVE, 0, 1, 1], 'charged 20,000, not 61');
    assert.equal(router.calls.length, 2);
    assert.equal(router.calls.some((call) => call.model === 'test/fallback'), false, 'the fallback was not asked');
    assert.equal((await adminStatus(server)).body.breaker.open, false);
  } finally {
    await server.closeClients();
  }
});

test('14b. A 403 without a budget marker is a refusal: final, no fallback, breaker closed', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('DECL');
    await join(server, code, 'p14');
    await consentOk(server, 'p14');
    router.plans['test/planner'] = { status: 403 };
    router.plans['test/fallback'] = { plan: SAMPLE_PLAN };
    const result = await ask(server, 'p14', code);
    assert.equal(result.status, 422);
    assert.deepEqual(result.body, { error: 'content_blocked', stage: 'plan' });
    assert.equal(router.calls.length, 2, 'the fallback model is not asked after a refusal');
    assert.equal((await adminStatus(server)).body.breaker.open, false);
  } finally {
    await server.closeClients();
  }
});

test('15a. Fallback: the planner is unavailable, the fallback model draws, the cost is the sum reported', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('FALL');
    const owner = await join(server, code, 'p15');
    await consentOk(server, 'p15');
    router.plans['test/planner'] = { status: 502 };
    router.plans['test/fallback'] = { plan: SAMPLE_PLAN };
    const result = await ask(server, 'p15', code);
    assert.equal(result.status, 200, result.text);
    assert.equal(router.calls.length, 3);
    assert.deepEqual(router.calls.map((call) => call.model), [REVIEW_MODEL, 'test/planner', 'test/fallback']);
    assert.equal(rowOf(server, 'p15').microUsd, REVIEW_COST + PLAN_COST);
    await buddyIdle(owner);
  } finally {
    await server.closeClients();
  }
});

test('16. Muddled review: a verdict that is not exactly ALLOW refuses that request only', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('MUD');
    await join(server, code, 'p16');
    await consentOk(server, 'p16');
    router.review = { content: 'ALLOW.' };
    const result = await ask(server, 'p16', code);
    assert.equal(result.status, 422);
    assert.deepEqual(result.body, { error: 'content_blocked', stage: 'review' });
    assert.equal(router.calls.length, 1);
    const row = rowOf(server, 'p16');
    assert.deepEqual([row.failed, row.refused], [1, 0]);
    assert.equal((await adminStatus(server)).body.breaker.open, false);
  } finally {
    await server.closeClients();
  }
});

// The traits of the shared hostile plan (test/fixtures/buddy-plans.mjs), small
// enough to pass the provider's 64 KiB reply cap: that fixture's reply is about
// 93 KB, so it would only exercise the oversized-reply path.
function hostileFitPlan() {
  const strokes = [];
  const wild = [-40, 150, 1e6, 0, 100, 50, -1e6, 37];
  for (let i = 0; i < 200; i += 1) {
    const pts = [];
    const count = i % 25 === 0 ? 60 : 8; // a few strokes with 30 points, over the 24-point cap
    for (let j = 0; j < count; j += 1) pts.push(wild[(i + j) % wild.length]);
    strokes.push({
      shape: ['curve', 'blob', 'spiral', 'line', 'text'][i % 5], color: i % 2 ? '#000000;drop' : 'red',
      width: 'huge', text: 'WRITE THIS', pts,
    });
  }
  strokes.push({ shape: 'oval', color: 'black', width: 'thin', pts: [500, -500, 9999, 0] }, null, 7, 'draw');
  return { draw: true, brush: 'eraser', note: 'n'.repeat(1000), strokes };
}

test('17. Hostile plan: at most 40 strokes arrive, all inside the area, all with allow-listed settings', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const plan = hostileFitPlan();
    assert.ok(planReplyBytes(plan) < MAX_REPLY, 'the hostile reply fits the reply cap');
    const code = freshCode('HOST');
    const owner = await join(server, code, 'p17');
    await consentOk(server, 'p17');
    router.plans['*'] = { plan };
    const result = await ask(server, 'p17', code);
    assert.equal(result.status, 200, result.text);
    await buddyIdle(owner);
    const ops = botOpsOf(owner);
    assertBuddyOps(ops, result.body.area, result.body.bot.id, 'hostile plan');
    const strokes = assertStrokesClosed(ops, 'hostile plan');
    assert.ok(strokes >= 1 && strokes <= 40, `${strokes} strokes`);
    assert.equal(owner.all('op').every((message) => message.op.kind === 'draw'), true);
    // With the chat gate on (production's default) an old test client also gets the chat-checked note as its own
    // personal line on joining; nothing else may arrive.
    const lines = owner.all('chat').filter((message) => !(message.personal === true && message.message === CHAT_NOTICE));
    assert.equal(lines.every((message) => message.system === true && message.message === SYSTEM_LINE), true,
      'the only chat line is the fixed system line');
  } finally {
    await server.closeClients();
  }
});

test('18. Unusable plan: content that is not JSON is bad_plan and charged; a fenced plan still draws', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('BAD');
    const owner = await join(server, code, 'p18');
    await consentOk(server, 'p18');
    router.plans['*'] = { content: 'Sorry, no drawing today.' };
    const bad = await ask(server, 'p18', code);
    assert.equal(bad.status, 422);
    assert.deepEqual(bad.body, { error: 'bad_plan' });
    let row = rowOf(server, 'p18');
    assert.deepEqual([row.microUsd, row.failed, row.drawings], [REVIEW_COST + PLAN_COST, 1, 0], 'the cost is charged');
    router.plans['*'] = { content: `\`\`\`json\n${JSON.stringify(SAMPLE_PLAN)}\n\`\`\`` };
    const fenced = await ask(server, 'p18', code);
    assert.equal(fenced.status, 200, fenced.text);
    row = rowOf(server, 'p18');
    assert.deepEqual([row.drawings, row.failed], [1, 1]);
    await buddyIdle(owner);
  } finally {
    await server.closeClients();
  }
});

test('19. Room kinds: a coloring sheet, a lock and a Messy Bots round each refuse before any call', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('KIND');
    const owner = await join(server, code, 'p19');
    await consentOk(server, 'p19');
    owner.send({ type: 'set_sheet', sheetId: 'animals/cat-01' });
    await owner.waitFor((message) => message.type === 'sheet' && message.sheetId === 'animals/cat-01', { label: 'the sheet' });
    const sheet = await ask(server, 'p19', code);
    assert.equal(sheet.status, 409);
    assert.deepEqual(sheet.body, { error: 'room_kind' });
    assert.equal((await status(server, 'p19', code)).body.reason, 'room_kind');
    owner.send({ type: 'set_sheet', sheetId: null });
    await owner.waitFor((message) => message.type === 'sheet' && message.sheetId === null, { label: 'the sheet cleared' });

    owner.send({ type: 'lock' });
    await owner.waitFor((message) => message.type === 'room_state' && message.locked === true, { label: 'locked' });
    const locked = await ask(server, 'p19', code);
    assert.equal(locked.status, 409);
    assert.deepEqual(locked.body, { error: 'locked' });
    owner.send({ type: 'unlock' });
    await owner.waitFor((message) => message.type === 'room_state' && message.locked === false, { label: 'unlocked' });

    await owner.waitFor((message) => message.type === 'bots_state' && message.canPlay === true, { label: 'a round can start' });
    owner.sendBots('messy_start');
    await owner.waitFor((message) => message.type === 'messy_state' && ['countdown', 'playing'].includes(message.messy?.phase), { label: 'a round runs' });
    const round = await ask(server, 'p19', code);
    assert.equal(round.status, 409);
    assert.deepEqual(round.body, { error: 'game_running' });
    assert.equal(router.calls.length, 0, 'no request in any of them');
    owner.sendBots('messy_stop');
  } finally {
    await server.closeClients();
  }
});

test('20. No space: a page covered by a grid of wide strokes answers no_space before any call', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('FULL');
    const owner = await join(server, code, 'p20');
    await consentOk(server, 'p20');
    let n = 0;
    for (const y of [200, 600, 1000, 1400, 1800, 2200]) {
      for (let x = 0; x < PAGE.w; x += 500) {
        n += 1;
        owner.sendOp(personOp(`row${n}`, line({ x, y }, { x: x + 500, y }), 40, n));
      }
    }
    await sleep(500);
    const result = await ask(server, 'p20', code);
    assert.equal(result.status, 409, result.text);
    assert.deepEqual(result.body, { error: 'no_space' });
    assert.equal(router.calls.length, 0);
    assert.equal(rowOf(server, 'p20').reserved, 0);
  } finally {
    await server.closeClients();
  }
});

test('21. Busy and rate: one request at a time per account, three asks a minute', async () => {
  const server = await mainServer();
  router.reset();
  try {
    const code = freshCode('BUSY');
    const owner = await join(server, code, 'p21');
    await consentOk(server, 'p21');
    router.review = { content: 'ALLOW', holdUntil: Date.now() + 1500 };
    const first = ask(server, 'p21', code);
    await untilCalls(1, 'the held review');
    const second = await ask(server, 'p21', code);
    assert.equal(second.status, 409);
    assert.deepEqual(second.body, { error: 'busy' });
    assert.equal((await first).status, 200);
    await buddyIdle(owner);
    router.review = { content: 'BLOCK' };
    assert.equal((await ask(server, 'p21', code)).status, 422, 'second ask');
    assert.equal((await ask(server, 'p21', code)).status, 422, 'third ask');
    const calls = router.calls.length;
    const fourth = await ask(server, 'p21', code);
    assert.equal(fourth.status, 429);
    assert.deepEqual(fourth.body, { error: 'slow_down' });
    assert.equal(router.calls.length, calls, 'the fourth ask reached no provider');
  } finally {
    await server.closeClients();
  }
});

test('29. Admin: the key is required; dollars and counts match the ledger; no hashes or ideas', async () => {
  const server = await mainServer();
  router.reset();
  try {
    // `other` uses Buddy once, so erasure (25) has a second account to leave intact.
    const code = freshCode('OTH');
    const other = await join(server, code, 'other');
    await consentOk(server, 'other');
    const drew = await ask(server, 'other', code, 'a birthday cake');
    mainIdeas.add('a birthday cake');
    assert.equal(drew.status, 200, drew.text);
    await buddyIdle(other);

    const denied = await api(server, 'GET', '/api/admin/ai-buddy');
    assert.equal(denied.status, 401);
    const result = await adminStatus(server);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const ledger = readLedger(server).months[month()];
    const summed = Object.values(ledger.owners).reduce((sum, row) => sum + row.microUsd, 0);
    assert.equal(ledger.total.microUsd, summed);
    assert.equal(result.body.enabled, true);
    assert.deepEqual(result.body.requires, { flag: true, accounts: true, billing: true, key: true, bots: true });
    assert.equal(result.body.model, 'test/planner');
    assert.equal(result.body.fallbackModel, 'test/fallback');
    assert.equal(result.body.month, month());
    assert.equal(result.body.totals.drawings, ledger.total.drawings);
    assert.equal(result.body.totals.usd, summed / 1e6);
    assert.equal(result.body.totals.reservedUsd, 0);
    assert.equal(result.body.inFlight, 0);
    assert.equal(result.body.broken, false);
    assertNoSecrets(result.text, [...mainIdeas, 'damn'], 'admin body');
    for (const idea of [...mainIdeas, 'damn']) assert.equal(server.output().includes(idea), false, `the server log holds no idea text (${idea})`);
  } finally {
    await server.closeClients();
  }
});

test('25. Erasure: an account\'s rows go; a damaged ledger blocks only the accounts that are in it', async () => {
  const server = await mainServer();
  const erased = await api(server, 'POST', '/api/account/scrub-chat', { id: 'owner' });
  assert.equal(erased.status, 200, erased.text);
  assert.equal(erased.body.ok, true);
  const text = readLedgerText(server);
  assert.equal(text.includes(sha('owner')), false, 'the owner\'s hash is gone');
  assert.equal(rowOf(server, 'other').drawings, 1, 'other\'s row is intact');
  assert.ok(text.includes(sha('other')));

  // A ledger that cannot be parsed, holding other's code but not friend's.
  assert.equal(await server.stop({ keep: true }), 0);
  const damaged = `{"version":1,"consent":{"${sha('other')}":{"v":"x"` + '}} ,,, not json';
  const restarted = await startServer({}, { dataDir: server.dataDir, ledger: damaged });
  main = null;
  try {
    const blocked = await api(restarted, 'POST', '/api/account/scrub-chat', { id: 'other' });
    assert.equal(blocked.status, 503);
    assert.deepEqual(blocked.body, { error: 'buddy_erasure_failed' });
    const fine = await api(restarted, 'POST', '/api/account/scrub-chat', { id: 'friend' });
    assert.equal(fine.status, 200, fine.text);
    assert.equal(fine.body.ok, true);
    assert.equal(readLedgerText(restarted), damaged, 'the damaged file is left untouched');
  } finally {
    await restarted.stop();
  }
});

// ---- 9: caps, from a ledger seeded before start ---------------------------------------------------

test('9. Caps: a yearly plan near its 0.50 cap and a monthly plan near its 1.00 cap are refused before any call', async () => {
  router.reset();
  const full = await startServer({}, { ledger: seededLedger({ yearly: 485_000, owner: 985_000 }) });
  try {
    const yearlyRoom = freshCode('YR');
    await join(full, yearlyRoom, 'yearly');
    const got = await status(full, 'yearly', yearlyRoom);
    assert.deepEqual([got.body.left, got.body.limit, got.body.consented], [0, 'monthly', true]);
    const yearly = await ask(full, 'yearly', yearlyRoom);
    assert.equal(yearly.status, 429);
    assert.deepEqual(yearly.body, { error: 'monthly_limit', left: 0 });
    const ownerRoom = freshCode('MO');
    await join(full, ownerRoom, 'owner');
    const owner = await ask(full, 'owner', ownerRoom);
    assert.equal(owner.status, 429);
    assert.deepEqual(owner.body, { error: 'monthly_limit', left: 0 });
    assert.equal(router.calls.length, 0, 'no mock request');
  } finally {
    await full.stop();
  }
  const roomy = await startServer({}, { ledger: seededLedger({ owner: 900_000 }) });
  try {
    const code = freshCode('MO');
    const owner = await join(roomy, code, 'owner');
    const result = await ask(roomy, 'owner', code);
    assert.equal(result.status, 200, result.text);
    assert.equal(rowOf(roomy, 'owner').microUsd, 900_000 + REVIEW_COST + PLAN_COST);
    await buddyIdle(owner);
  } finally {
    await roomy.stop();
  }
});

// ---- 11, 13, 14a, 15b: the breaker and the fallback setting, each on its own server ----------------

test('11. Missing cost: the drawing happens, the reservation is charged, and Buddy rests (no_cost)', async () => {
  router.reset();
  const server = await startServer();
  try {
    const code = freshCode('NOC');
    const owner = await join(server, code, 'owner');
    await consentOk(server, 'owner');
    router.plans['*'] = { plan: SAMPLE_PLAN, noCost: true };
    const result = await ask(server, 'owner', code);
    assert.equal(result.status, 200, result.text);
    assert.equal(rowOf(server, 'owner').microUsd, RESERVE, 'exactly the reservation');
    await buddyIdle(owner);
    const calls = router.calls.length;
    const next = await ask(server, 'owner', code);
    assert.equal(next.status, 503);
    assert.deepEqual(next.body, { error: 'unavailable' });
    assert.equal(router.calls.length, calls, 'no request while resting');
    assert.equal((await status(server, 'owner', code)).body.reason, 'resting');
    const breaker = (await adminStatus(server)).body.breaker;
    assert.deepEqual([breaker.open, breaker.reason], [true, 'no_cost']);
  } finally {
    await server.stop();
  }
});

test('11b. Missing cost on a refusal: that request is charged in full, nobody else rests', async () => {
  router.reset();
  const server = await startServer();
  try {
    const code = freshCode('NCR');
    await join(server, code, 'owner');
    await consentOk(server, 'owner');
    router.review = { content: 'BLOCK', noCost: true };
    const refused = await ask(server, 'owner', code, 'a friendly dinosaur');
    assert.equal(refused.status, 422);
    assert.deepEqual(refused.body, { error: 'content_blocked', stage: 'review' });
    assert.equal(rowOf(server, 'owner').microUsd, RESERVE, 'exactly the reservation');
    assert.equal((await adminStatus(server)).body.breaker.open, false, 'the breaker stays closed');
    router.review = { content: 'ALLOW' };
    const theirs = freshCode('NCO');
    const other = await join(server, theirs, 'other');
    await consentOk(server, 'other');
    assert.equal((await status(server, 'other', theirs)).body.reason, null, 'another subscriber is not resting');
    const drawn = await ask(server, 'other', theirs);
    assert.equal(drawn.status, 200, drawn.text);
    await buddyIdle(other);
  } finally {
    await server.stop();
  }
});

test('13. HTTP 402 on the review: provider_failed, nothing charged, Buddy rests (credits)', async () => {
  router.reset();
  const server = await startServer();
  try {
    const code = freshCode('CRED');
    await join(server, code, 'owner');
    await consentOk(server, 'owner');
    router.review = { status: 402 };
    const result = await ask(server, 'owner', code);
    assert.equal(result.status, 502);
    assert.deepEqual(result.body, { error: 'provider_failed' });
    const row = rowOf(server, 'owner');
    assert.deepEqual([row.microUsd, row.requests, row.failed, row.reserved], [0, 1, 1, 0]);
    const next = await ask(server, 'owner', code);
    assert.equal(next.status, 503);
    assert.equal(router.calls.length, 1, 'no request while resting');
    assert.equal((await adminStatus(server)).body.breaker.reason, 'credits');
  } finally {
    await server.stop();
  }
});

test('14a. HTTP 403 with a budget marker: provider_failed, Buddy rests (budget), no fallback', async () => {
  router.reset();
  const server = await startServer();
  try {
    const code = freshCode('BUDG');
    await join(server, code, 'owner');
    await consentOk(server, 'owner');
    router.plans['test/planner'] = {
      status: 403,
      errorBody: { error: { code: 403, message: 'Key limit exceeded', metadata: { limit_source: 'openrouter_key_limit' } } },
    };
    router.plans['test/fallback'] = { plan: SAMPLE_PLAN };
    const result = await ask(server, 'owner', code);
    assert.equal(result.status, 502);
    assert.deepEqual(result.body, { error: 'provider_failed' });
    assert.equal(router.calls.length, 2, 'the fallback model was not asked');
    const breaker = (await adminStatus(server)).body.breaker;
    assert.deepEqual([breaker.open, breaker.reason], [true, 'budget']);
  } finally {
    await server.stop();
  }
});

test('15b. With AI_BUDDY_FALLBACK_MODEL empty, an unavailable planner is final', async () => {
  router.reset();
  const server = await startServer({ AI_BUDDY_FALLBACK_MODEL: '' });
  try {
    const code = freshCode('NOFB');
    await join(server, code, 'owner');
    await consentOk(server, 'owner');
    router.plans['test/planner'] = { status: 502 };
    const result = await ask(server, 'owner', code);
    assert.equal(result.status, 502);
    assert.deepEqual(result.body, { error: 'provider_failed' });
    assert.equal(router.calls.length, 2);
    assert.equal((await adminStatus(server)).body.fallbackModel, '');
  } finally {
    await server.stop();
  }
});

// ---- 22, 23, 28: a slower bot pace, so a drawing lasts a few seconds -----------------------------

let slow = null;

test('22. Stop: the owner\'s DELETE, and a guest\'s "send the bots home", each end a drawing cleanly', async () => {
  router.reset();
  slow = await startServer({ BOT_PACE: '3' });
  const server = slow;
  try {
    const code = freshCode('STOP');
    const owner = await join(server, code, 'p22');
    const friend = await join(server, code, 'friend');
    await consentOk(server, 'p22');

    for (const how of ['delete', 'home']) {
      const from = friend.messages.length;
      const isIdle = (message) => message.type === 'buddy_state' && message.phase === 'idle';
      const idle = friend.waitFor(fromNow(friend, isIdle), { timeoutMs: 20_000, label: `idle (${how})` });
      const ownerIdle = owner.waitFor(fromNow(owner, isIdle), { timeoutMs: 20_000, label: `the owner's idle (${how})` });
      const result = await ask(server, 'p22', code);
      assert.equal(result.status, 200, result.text);
      await friend.waitFor(fromNow(friend, (message) => message.type === 'op' && isBotOp(message.op)), { timeoutMs: 15_000, label: `a bot op (${how})` });
      if (how === 'delete') {
        const stopped = await stopDrawing(server, 'p22', code);
        assert.equal(stopped.status, 200);
        assert.deepEqual(stopped.body, { ok: true, stopped: true });
      } else {
        friend.sendBots('home');
      }
      assert.equal((await idle).outcome, 'stopped', `${how}: idle stopped`);
      assert.equal((await ownerIdle).outcome, 'stopped');
      await sleep(80);
      const settled = botOpsSince(friend, from);
      assert.ok(settled.length > 0);
      assertBuddyOps(settled, result.body.area, result.body.bot.id, `stopped by ${how}`);
      assertStrokesClosed(settled, `after ${how}`);
      await sleep(1000);
      assert.equal(botOpsSince(friend, from).length, settled.length, `${how}: no bot op in the next second`);
    }
    const nothing = await stopDrawing(server, 'p22', code);
    assert.deepEqual(nothing.body, { ok: true, stopped: false });
  } finally {
    await server.closeClients();
  }
});

test('23. Asker leaves: with a guest Buddy finishes; alone, the drawing ends and the owner can ask again', async () => {
  const server = slow;
  router.reset();
  try {
    // (a) A guest is still in the room.
    const codeA = freshCode('LEAVE');
    const ownerA = await join(server, codeA, 'p23a');
    const friend = await join(server, codeA, 'friend');
    await consentOk(server, 'p23a');
    const drawing = await ask(server, 'p23a', codeA);
    assert.equal(drawing.status, 200, drawing.text);
    await friend.waitFor((message) => message.type === 'op' && isBotOp(message.op), { timeoutMs: 15_000, label: 'a bot op' });
    await ownerA.close();
    const afterLeave = botOpsOf(friend).length;
    const idle = await buddyIdle(friend, 60_000);
    assert.equal(idle.outcome, 'done');
    assert.ok(botOpsOf(friend).length > afterLeave, 'the guest kept receiving bot ops');
    await server.closeClients();

    // (b) The owner alone: the room empties, the engine ends the job, the lock is freed.
    const codeB = freshCode('ALONE');
    const ownerB = await join(server, codeB, 'p23b');
    await consentOk(server, 'p23b');
    const first = await ask(server, 'p23b', codeB);
    assert.equal(first.status, 200, first.text);
    await ownerB.waitFor((message) => message.type === 'op' && isBotOp(message.op), { timeoutMs: 15_000, label: 'a bot op' });
    const closedAt = Date.now();
    await ownerB.close();
    await join(server, codeB, 'p23b', 'p23b again');
    let phase = null;
    while (Date.now() - closedAt < 2000) {
      phase = (await status(server, 'p23b', codeB)).body.state.phase;
      if (phase === 'idle') break;
      await sleep(50);
    }
    assert.equal(phase, 'idle', 'idle within two seconds of the socket closing');
    const again = await ask(server, 'p23b', codeB);
    assert.equal(again.status, 200, again.text);
  } finally {
    await server.closeClients();
  }
});

test('28. Shutdown while Buddy draws: SIGTERM exits with code 0 inside 8 seconds', async () => {
  const server = slow;
  router.reset();
  const code = freshCode('SHUT');
  const owner = await join(server, code, 'p28');
  await consentOk(server, 'p28');
  const result = await ask(server, 'p28', code);
  assert.equal(result.status, 200, result.text);
  await owner.waitFor((message) => message.type === 'op' && isBotOp(message.op), { timeoutMs: 15_000, label: 'a bot op' });
  const exit = await server.signal('SIGTERM');
  assert.equal(exit.code, 0, server.output().slice(-2000));
  assert.ok(exit.ms < 8000, `exited after ${exit.ms} ms`);
  await server.stop();
});

// ---- 24, 26, 27: payment ending, restarts and shutdown while thinking ------------------------------

test('24. Pass ends mid-request: 403 not_eligible after the review; only the review is charged', async () => {
  router.reset();
  const paidUntilSec = Math.floor(Date.now() / 1000) + 6;
  const server = await startServer({}, { billing: { earlyUntil: paidUntilSec } });
  try {
    const code = freshCode('EARLY');
    await join(server, code, 'early');
    await consentOk(server, 'early');
    router.review = { content: 'ALLOW', holdUntil: paidUntilSec * 1000 + 1500 };
    assert.ok(Date.now() < paidUntilSec * 1000 - 1000, 'the request starts while the pass is paid');
    const result = await ask(server, 'early', code);
    assert.equal(result.status, 403, result.text);
    assert.deepEqual(result.body, { error: 'not_eligible' });
    assert.deepEqual(router.calls.map((call) => call.kind), ['review'], 'only the review was requested');
    const row = rowOf(server, 'early');
    assert.deepEqual([row.microUsd, row.requests, row.failed, row.reserved], [REVIEW_COST, 1, 1, 0]);
  } finally {
    await server.stop();
  }
});

test('26. Restart: a graceful restart keeps the allowance; a crash charges the request in flight', async () => {
  router.reset();
  const first = await startServer();
  const dataDir = first.dataDir;
  const code = freshCode('RST');
  let left;
  try {
    const owner = await join(first, code, 'owner');
    await consentOk(first, 'owner');
    assert.equal((await ask(first, 'owner', code)).status, 200);
    await buddyIdle(owner);
    left = (await status(first, 'owner', code)).body.left;
    assert.ok(Number.isInteger(left));
  } finally {
    assert.equal(await first.stop({ keep: true }), 0);
  }

  const second = await startServer({}, { dataDir });
  let before;
  try {
    await join(second, code, 'owner');
    assert.equal((await status(second, 'owner', code)).body.left, left, 'GET.left is unchanged');
    before = rowOf(second, 'owner').microUsd;
    router.reset();
    router.plans['*'] = { plan: SAMPLE_PLAN, holdUntil: Date.now() + 60_000 };
    const pending = ask(second, 'owner', code).catch(() => null);
    await untilCalls(2, 'the held plan call');
    assert.equal(rowOf(second, 'owner').reserved, RESERVE, 'the reservation is on disk before the call');
    await second.closeClients();
    const killed = await second.signal('SIGKILL');
    assert.equal(killed.signal, 'SIGKILL');
    await pending;
  } finally {
    await second.stop({ keep: true });
  }

  const third = await startServer({}, { dataDir });
  try {
    await join(third, code, 'owner');
    await consentOk(third, 'owner'); // a write, so the file shows what the load charged
    const row = rowOf(third, 'owner');
    assert.equal(row.microUsd, before + RESERVE, 'the crashed request is charged its whole reservation');
    assert.equal(row.reserved, 0);
    assert.equal(readLedger(third).months[month()].total.reserved, 0);
  } finally {
    await third.stop();
  }
});

test('27. Shutdown while Buddy thinks: 503 server_restarting at once, exit code 0, strokes saved, reservation charged', async () => {
  router.reset();
  const server = await startServer();
  const dataDir = server.dataDir;
  const code = freshCode('THINK');
  try {
    const owner = await join(server, code, 'owner');
    owner.sendOp(personOp('kept-stroke', line({ x: 300, y: 300 }, { x: 600, y: 420 })));
    await sleep(300);
    await consentOk(server, 'owner');
    router.review = { content: 'ALLOW', holdUntil: Date.now() + 30_000 };
    const pending = ask(server, 'owner', code);
    await untilCalls(1, 'the held review');
    const signalled = Date.now();
    server.child.kill('SIGTERM');
    const answered = await pending;
    const answerMs = Date.now() - signalled;
    assert.equal(answered.status, 503);
    assert.deepEqual(answered.body, { error: 'server_restarting' });
    assert.ok(answerMs < 2000, `answered after ${answerMs} ms`);
    await Promise.race([server.exited, sleep(9000)]);
    const exitMs = Date.now() - signalled;
    assert.equal(server.child.exitCode, 0, server.output().slice(-2000));
    assert.ok(exitMs < 8000, `exited after ${exitMs} ms`);
  } finally {
    await server.stop({ keep: true });
  }
  const restarted = await startServer({}, { dataDir });
  try {
    const owner = await join(restarted, code, 'owner');
    assert.ok(owner.last('history').ops.some((op) => op.strokeId === 'kept-stroke'), 'the stroke is in the room\'s history');
    const row = rowOf(restarted, 'owner');
    assert.deepEqual([row.microUsd, row.reserved, row.requests, row.failed], [RESERVE, 0, 1, 1]);
  } finally {
    await restarted.stop();
  }
});
