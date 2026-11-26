/* eslint-env node */
// Coloring-page credits against a real server.js: spec section 10.2.
//
//   node --test test/coloring-credits.integration.mjs
//
// Every server listens on a port the OS hands out and keeps its data in its own
// scratch folder under the OS temp folder. It is started with
// `--import test/fixtures/openrouter-redirect.mjs`, which sends every OpenRouter
// request to the mock below (127.0.0.1) and throws on any other outside host, so
// nothing here can reach a paid service. Every Stripe setting is empty. Accounts
// come from the mock PocketBase harness (tokens tok_<id>); Jam Pass payments are
// seeded into DATA_DIR/.billing.json and page credits by writing account files
// before a start. Never point this at a live site.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import { AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION } from '../src/data/aiColoring.js';
import { HISTORY_KINDS } from '../src/data/coloringCredits.js';
import { freePort, sleep } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const ADMIN_KEY = 'coloring-credits-test-admin';
const API_KEY = 'coloring-credits-test-key';
const MODEL = 'x-ai/grok-imagine-image-2.0';
const SECOND = 'anthropic/claude-haiku-5.5';
const PASS = AI_COLORING_CONSENT_VERSION;
const CREDIT = AI_COLORING_CREDIT_CONSENT_VERSION;
const PROMPT = 'A sleepy dragon curled up inside a teacup garden';

const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const svg = (body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="white"/>${body}</svg>`);
const RASTERS = {
  drawing: await sharp(svg('<circle cx="256" cy="256" r="140" fill="none" stroke="black" stroke-width="10"/>')).png().toBuffer(),
  shaded: await sharp(svg('<circle cx="256" cy="256" r="200" fill="#888888"/>')).png().toBuffer(),
};

function deferred() {
  let resolveIt;
  const promise = new Promise((done) => { resolveIt = done; });
  return { promise, resolve: resolveIt };
}

// ---- Mock OpenRouter --------------------------------------------------------------------------

// verdicts: by stage ('reviewPrompt' | 'reviewImage' | 'reviewImage2') -> 'ALLOW' | 'BLOCK' | 'BRAND'.
// raster: 'drawing' or 'shaded'. gate: { arrived, release } holds the next image reply.
const router = {
  server: null, origin: '', calls: [], badAuth: 0, verdicts: {}, raster: 'drawing', gate: null,
  reset() {
    this.calls = [];
    this.verdicts = {};
    this.raster = 'drawing';
    this.gate = null;
  },
  take() { return this.calls.splice(0); },
};

async function routerHandler(req, res) {
  const reply = (status, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.headers.authorization !== `Bearer ${API_KEY}`) {
    router.badAuth += 1;
    return reply(401, { error: { code: 401, message: 'mock: wrong key' } });
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (req.method === 'POST' && req.url === '/api/v1/images') {
    router.calls.push('image');
    const gate = router.gate;
    if (gate) {
      router.gate = null;
      gate.arrived.resolve();
      await gate.release.promise;
    }
    return reply(200, { data: [{ b64_json: RASTERS[router.raster].toString('base64'), media_type: 'image/png' }], usage: { cost: 0.04 } });
  }
  if (req.method === 'POST' && req.url === '/api/v1/chat/completions') {
    const isImage = body.messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'image_url'));
    const stage = !isImage ? 'reviewPrompt' : body.model === SECOND ? 'reviewImage2' : 'reviewImage';
    router.calls.push(stage);
    const verdict = router.verdicts[stage] || 'ALLOW';
    return reply(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: verdict } }], usage: { cost: 0.0001 } });
  }
  return reply(404, {});
}

// ---- Seeds ------------------------------------------------------------------------------------

function subscription(id, paidUntil) {
  return {
    profileId: id, customerId: `cus_${id}`, subscriptionId: `sub_${id}`, status: 'active',
    priceId: 'price_test', productId: 'prod_family', quantity: 1, familyProductValid: true,
    currentPeriodEnd: paidUntil, paidThrough: paidUntil, aiColoringPaidThrough: paidUntil,
  };
}

function billingFile({ paid = [], lapsed = [] } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const records = {};
  for (const id of paid) records[id] = subscription(id, nowSec + 86_400);
  for (const id of lapsed) records[id] = subscription(id, nowSec - 3_600);
  return { version: 2, records };
}

function seedCredits(dir, id, balance) {
  const folder = join(dir, '.coloring-credits');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const account = {
    v: 1, balance, holds: {}, grants: {}, life: { bought: 0, used: 0, returned: 0, reversed: 0, gifted: balance },
    day: '', dayAttempts: 0, dayRefusals: 0, dayMisses: 0, refusals: [], hold: null, purchaseLock: null,
    history: [{ at: Date.now() - 60_000, kind: 'gift', delta: balance, balance }],
  };
  writeFileSync(join(folder, sha(id) + '.json'), JSON.stringify(account), { mode: 0o600 });
}

// An account whose history has a row of every kind (newest first), as the purchase
// side, refunds, disputes and a moderator gift would leave it. `livePage` exists,
// `foreignPage` exists but belongs to another account, the third id does not.
function seedHistory(dir, id, livePage, foreignPage) {
  const gone = 'ai_' + '0'.repeat(24);
  const oldestFirst = [
    { kind: 'bought', delta: 10, pack: 'pages_10', cents: 299 },
    { kind: 'test_purchase', delta: 0, pack: 'pages_25' },
    { kind: 'used', delta: -1, page: livePage },
    { kind: 'used', delta: -1, page: foreignPage },
    { kind: 'used', delta: -1, page: gone },
    { kind: 'not_charged', delta: 0, page: gone, reason: 'safety_image' },
    { kind: 'refunded', delta: -4, pack: 'pages_10' },
    { kind: 'refund_reversed', delta: 4, pack: 'pages_10' },
    { kind: 'disputed', delta: -10, pack: 'pages_10' },
    { kind: 'dispute_won', delta: 10, pack: 'pages_10' },
    { kind: 'gift', delta: 2, note: 'Sorry about the removed page' },
  ];
  let balance = 0;
  const start = Date.now() - 3_600_000;
  const history = oldestFirst.map((row, i) => {
    balance += row.delta;
    return { at: start + i * 1000, balance, ...row };
  }).reverse();
  const folder = join(dir, '.coloring-credits');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, sha(id) + '.json'), JSON.stringify({
    v: 1, balance, holds: {}, grants: {}, life: { bought: 10, used: 3, returned: 1, reversed: 0, gifted: 2 },
    day: '', dayAttempts: 0, dayRefusals: 0, dayMisses: 0, refusals: [], hold: null, purchaseLock: null, history,
  }), { mode: 0o600 });
  return balance;
}

// A delivered page written straight into the page store (as an earlier process would have).
function seedPage(dir, id, room, consent) {
  const folder = join(dir, '.ai-coloring');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const pageId = 'ai_' + randomUUID().replace(/-/g, '').slice(0, 24);
  writeFileSync(join(folder, [pageId, sha(id), room, Date.now() - 120_000, 'none', consent, 'entry'].join('.')), RASTERS.drawing, { mode: 0o600 });
  return pageId;
}

const creditsFile = (server, id) => join(server.dataDir, '.coloring-credits', sha(id) + '.json');
const ledgerNow = (server, id) => JSON.parse(readFileSync(creditsFile(server, id), 'utf8'));
// The account file once no credit is held. A hold is settled right after the
// response is sent, so this process can read the file a moment before that.
async function ledger(server, id) {
  for (let i = 0; i < 100; i++) {
    const account = ledgerNow(server, id);
    if (!Object.keys(account.holds).length) return account;
    await sleep(20);
  }
  throw new Error(`a credit of ${id} is still held`);
}
// The site usage file once no reservation is open (settled after the response too).
async function usageFile(server) {
  for (let i = 0; i < 100; i++) {
    const usage = JSON.parse(readFileSync(join(server.dataDir, '.coloring-usage.json'), 'utf8'));
    if (Object.values(usage.days).every((day) => !day.reserved)) return usage;
    await sleep(20);
  }
  throw new Error('a usage reservation is still open');
}
const entryNames = (server) => {
  const folder = join(server.dataDir, '.ai-coloring');
  return existsSync(folder) ? readdirSync(folder).filter((name) => !name.endsWith('.tmp')) : [];
};

// ---- Servers ------------------------------------------------------------------------------------

let pocketbase = null;
const running = new Set();

before(async () => {
  pocketbase = await startMockPocketbase();
  router.server = http.createServer((req, res) => {
    routerHandler(req, res).catch(() => { if (!res.writableEnded) res.destroy(); });
  });
  router.server.listen(0, '127.0.0.1');
  await once(router.server, 'listening');
  router.origin = `http://127.0.0.1:${router.server.address().port}`;
});

after(async () => {
  for (const server of [...running]) await server.stop();
  router.gate?.release.resolve();
  router.server?.closeAllConnections?.();
  await new Promise((done) => (router.server ? router.server.close(done) : done()));
  await pocketbase?.close();
});

// Start server.js. `env` is laid over the defaults (accounts on, AI pages on,
// credits on). `seed(dir)` writes files before the first start; `dataDir`
// reuses a folder (a restart).
async function startServer(env = {}, { dataDir, seed } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'drawesome-credits-'));
  assert.equal(resolve(dir).startsWith(resolve(tmpdir())), true, 'scratch data stays under the OS temp folder');
  if (!dataDir && seed) seed(dir);
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', FIXTURE, 'server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port), DATA_DIR: dir, THUMB_DIR: join(dir, '.thumbs'), NODE_ENV: 'test', ADMIN_KEY,
      PB_URL: pocketbase.url, POCKETBASE_URL: '', AUTO_CLOSE: 'off',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', STRIPE_PORTAL_CONFIGURATION_ID: '',
      STRIPE_PRODUCT_FAMILY: 'prod_family', STRIPE_PRICE_FAMILY_MONTHLY: 'price_test', STRIPE_PRICE_FAMILY_YEARLY: 'price_year',
      STRIPE_PAST_DUE_GRACE_HOURS: '72',
      AI_COLORING_ENABLED: 'true', OPENROUTER_API_KEY: API_KEY, OPENROUTER_TEST_ORIGIN: router.origin,
      AI_COLORING_MODEL: MODEL, AI_COLORING_SECOND_REVIEW_MODEL: SECOND, AI_COLORING_STORE_MB: '',
      COLORING_CREDITS_ENABLED: 'true', COLORING_CREDITS_PURCHASES_ENABLED: '', COLORING_CREDITS_GLOBAL_DAILY_USD: '',
      STRIPE_PRODUCT_CREDITS: '', STRIPE_PRICE_CREDITS_10: '', STRIPE_PRICE_CREDITS_25: '', STRIPE_PRICE_CREDITS_60: '',
      STRIPE_STATEMENT_SUFFIX: '',
      AI_BUDDY_ENABLED: '', ROOM_BOTS: 'off', ECONOMY_DROP_PURCHASES_ENABLED: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = once(child, 'exit');
  const server = {
    base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, dataDir: dir, child, clients: [],
    output: () => output,
    async closeClients() {
      const list = this.clients.splice(0);
      await Promise.all(list.map((client) => client.close()));
    },
    async kill() { // a crash: no shutdown handlers run
      running.delete(this);
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGKILL');
        await exited;
      }
      await this.closeClients();
    },
    async stop({ keep = false } = {}) {
      running.delete(this);
      await this.closeClients();
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await Promise.race([exited, sleep(9000)]);
        if (child.exitCode == null && child.signalCode == null) {
          child.kill('SIGKILL');
          await exited;
        }
      }
      if (!keep) rmSync(dir, { recursive: true, force: true });
    },
  };
  running.add(server);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child.exitCode == null) {
    try {
      if ((await fetch(`${server.base}/healthz`, { cache: 'no-store' })).ok) return server;
    } catch { /* still starting */ }
    await sleep(60);
  }
  await server.stop({ keep: Boolean(dataDir) });
  throw new Error(`test server did not become healthy:\n${output.slice(-3000)}`);
}

async function enter(server, room, id) {
  const client = new SimClient(server.wsBase, { room, token: id ? `tok_${id}` : null, name: id || 'guest' });
  server.clients.push(client);
  await client.connect({ timeoutMs: 6000 });
  return client;
}

async function leave(server, client) {
  server.clients = server.clients.filter((c) => c !== client);
  await client.close();
}

async function api(server, method, path, { id, body, key, admin, raw } = {}) {
  const headers = {};
  if (id) headers.Authorization = `Bearer tok_${id}`;
  if (admin) headers['x-admin-key'] = ADMIN_KEY;
  if (key) headers['Idempotency-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(server.base + path, {
    method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (raw) return response;
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: json, text, headers: response.headers };
}

const coloringPath = (code) => `/api/rooms/${code}/ai-coloring`;
const status = (server, id, code) => api(server, 'GET', coloringPath(code), { id });
function generate(server, id, code, { funding, prompt = PROMPT, key = randomUUID(), consent } = {}) {
  const body = { prompt, detail: 'simple', consentVersion: consent || (funding === 'credit' ? CREDIT : PASS) };
  if (funding) body.funding = funding;
  return api(server, 'POST', coloringPath(code), { id, body, key });
}

// Poll until the owner is no longer a live member (their socket closed on the server).
async function untilGone(server, id, code) {
  for (let i = 0; i < 100; i++) {
    if ((await status(server, id, code)).status === 403) return;
    await sleep(20);
  }
  throw new Error(`${id} still live in ${code}`);
}

// ---- Scenarios ------------------------------------------------------------------------------------

test('1. accounts unset: nothing about credits is reachable and no model is called', async () => {
  router.reset();
  const server = await startServer({ PB_URL: '' });
  try {
    const config = (await api(server, 'GET', '/api/billing/config')).body;
    assert.equal(config.aiColoringEnabled, false);
    assert.deepEqual(config.coloringCredits, { enabled: false, purchases: false, maxBalance: 200, tax: false, packs: [] },
      'credits are off without accounts');
    // With every new setting empty the config differs from before credits only by this key
    // (and by `boards`, the free-plan board limit, which is null while the limit is off).
    assert.deepEqual(Object.keys(config).sort(), [
      'aiBuddyEnabled', 'aiColoringEnabled', 'boards', 'coloringCredits', 'configured', 'display', 'plans',
      'termsVersion', 'yearlySavingsPercent',
    ]);
    assert.equal(config.boards, null, 'no board limit without accounts');
    const anon = await enter(server, 'MAIN', null);
    assert.equal(anon.connected.coloringCredits, false);
    const signedIn = await enter(server, 'MAIN', 'nobody');
    assert.equal(signedIn.connected.coloringCredits, false, 'a token means nothing without accounts');
    assert.deepEqual([anon.connected.aiPages, signedIn.connected.aiPages], [false, false]);
    // The page credits page is never indexed (fix D18); a discovery landing still is.
    for (const path of ['/credits', '/credits/', '/credits?pack=pages_10', '/credits#history']) {
      assert.equal((await api(server, 'GET', path)).headers.get('x-robots-tag'), 'noindex, nofollow', path);
    }
    assert.equal((await api(server, 'GET', '/jam-pass')).headers.get('x-robots-tag'), null);
    assert.equal((await status(server, 'nobody', 'MAIN')).status, 401);
    assert.equal((await generate(server, 'nobody', 'MAIN', { funding: 'credit' })).status, 401);
    assert.equal((await api(server, 'GET', '/api/me/coloring-book', { id: 'nobody' })).status, 401);
    assert.equal((await api(server, 'GET', '/api/credits/me')).status, 401);
    assert.equal((await api(server, 'GET', '/api/credits/me', { id: 'nobody' })).status, 401);
    const buy = await api(server, 'POST', '/api/credits/checkout', { id: 'nobody', body: { pack: 'pages_10', adultConfirmed: true } });
    assert.equal(buy.status, 503);
    assert.equal(buy.body.error, 'purchases_unavailable');
    assert.equal((await api(server, 'POST', '/api/me/coloring-book/ai_000000000000000000000000/report', { id: 'nobody', body: {} })).status, 401);
    assert.deepEqual(router.take(), []);
    assert.equal(existsSync(join(server.dataDir, '.coloring-credits')), false);
    assert.equal(existsSync(join(server.dataDir, '.coloring-usage.json')), false);
  } finally {
    await server.stop();
  }
});

let economyWithCreditsOff = null;

test('2. credits flags off with accounts set: a Jam Pass owner gets exactly today\'s generator', async () => {
  router.reset();
  let keeperPage = null;
  const server = await startServer({ COLORING_CREDITS_ENABLED: '' }, {
    seed: (dir) => {
      writeFileSync(join(dir, '.billing.json'), JSON.stringify(billingFile({ paid: ['passer'] })));
      seedCredits(dir, 'stranded', 4);
      keeperPage = seedPage(dir, 'keeper', 'MADEROOM', CREDIT); // made while spending was on
    },
  });
  try {
    economyWithCreditsOff = (await api(server, 'GET', '/api/economy/config')).text;
    const owner = await enter(server, 'PASS-ROOM', 'passer');
    assert.equal(owner.connected.aiColoringPaid, true);
    assert.equal(owner.connected.coloringCredits, false);
    const before = await status(server, 'passer', 'PASS-ROOM');
    assert.equal(before.status, 200);
    assert.deepEqual(before.body, {
      enabled: true, remaining: 5, limit: 5, attemptsRemaining: 12, page: null,
      pass: true, credits: null, next: 'pass', reason: null, hold: null,
    });
    const made = await generate(server, 'passer', 'PASS-ROOM');
    assert.equal(made.status, 200, made.text.slice(0, 200));
    assert.deepEqual(Object.keys(made.body).sort(), ['attemptsRemaining', 'credits', 'funding', 'id', 'image', 'limit', 'remaining', 'title']);
    assert.equal(made.body.remaining, 4);
    assert.equal(made.body.attemptsRemaining, 11);
    assert.equal(made.body.funding, 'pass');
    assert.equal(made.body.credits, null);
    assert.deepEqual(router.take(), ['reviewPrompt', 'image', 'reviewImage', 'reviewImage2']);
    const after = (await status(server, 'passer', 'PASS-ROOM')).body;
    assert.equal(after.page.id, made.body.id);
    assert.equal(after.remaining, 4);
    // A credit request is refused while spending is off; no model is called.
    const credit = await generate(server, 'passer', 'PASS-ROOM', { funding: 'credit' });
    assert.equal(credit.status, 503);
    assert.equal(credit.body.error, 'unavailable');
    // An account with credits but no pass cannot reach the generator or the book.
    const stranded = await enter(server, 'STRANDED', 'stranded');
    assert.equal(stranded.connected.coloringCredits, false);
    assert.equal((await status(server, 'stranded', 'STRANDED')).status, 403);
    assert.equal((await api(server, 'GET', '/api/me/coloring-book', { id: 'stranded' })).status, 403);
    // Balances and history stay readable with spending off.
    const held = await api(server, 'GET', '/api/credits/me', { id: 'stranded' });
    assert.equal(held.status, 200);
    assert.equal(held.body.enabled, false);
    assert.equal(held.body.balance, 4);
    assert.equal(held.body.history[0].kind, 'gift');
    assert.equal(held.body.pass, null);
    const passer = (await api(server, 'GET', '/api/credits/me', { id: 'passer' })).body;
    assert.deepEqual([passer.balance, passer.history.length, passer.hasPages], [0, 0, false]);
    assert.deepEqual(passer.pass, { remaining: 4, limit: 5 });
    assert.equal(existsSync(creditsFile(server, 'passer')), false, 'reading never creates an account file');
    const book = await api(server, 'GET', '/api/me/coloring-book', { id: 'passer' });
    assert.equal(book.body.access, 'pass');
    assert.equal(book.body.items[0].funding, 'pass');
    // Fix D16: an owner who already holds credit pages keeps their book, the page in the
    // room and Keep this version with spending off; the socket says so (aiPages).
    const keeper = await enter(server, 'KEEPER', 'keeper');
    assert.deepEqual([keeper.connected.aiPages, keeper.connected.coloringCredits, keeper.connected.aiColoringPaid], [true, false, false]);
    assert.equal(stranded.connected.aiPages, false, 'credits without pages open nothing');
    assert.equal(owner.connected.aiPages, false, 'Jam Pass pages are not credit pages');
    const visiting = await enter(server, 'PASS-ROOM', 'keeper');
    assert.equal(visiting.connected.aiPages, false, 'only in a private room the account owns');
    assert.equal((await status(server, 'keeper', 'KEEPER')).status, 403, 'the generator stays off');
    const kept = await api(server, 'GET', '/api/me/coloring-book', { id: 'keeper' });
    assert.equal(kept.status, 200);
    assert.deepEqual(kept.body.items.map((item) => item.id), [keeperPage]);
    keeper.send({ type: 'set_sheet', sheetId: keeperPage });
    await keeper.waitFor((m) => m.type === 'sheet' && m.sheetId === keeperPage, { timeoutMs: 4000, label: 'credit sheet' });
    assert.deepEqual(router.take(), []);
    assert.equal(existsSync(join(server.dataDir, '.coloring-usage.json')), false, 'the usage file is only written while spending is on');
    assert.ok(entryNames(server).every((name) => !name.includes('credit-page-') || name.startsWith(keeperPage + '.')), 'no new credit entry');
  } finally {
    await server.stop();
  }
});

test('3 to 11, 13, 14, 16 and /api/credits/me: spending page credits', async (t) => {
  router.reset();
  let historyPage = null;
  let historyBalance = null;
  let server = await startServer({}, {
    seed: (dir) => {
      writeFileSync(join(dir, '.billing.json'), JSON.stringify(billingFile({ paid: ['jammer', 'pal'], lapsed: ['lapsed'] })));
      for (const [id, balance] of [['freebie', 3], ['refuser', 5], ['second', 2], ['shady', 2], ['fan', 2], ['leaver', 10],
        ['jammer', 2], ['lapsed', 2], ['eraser', 2], ['counter', 2]]) seedCredits(dir, id, balance);
      historyPage = seedPage(dir, 'historian', 'HISTORY', CREDIT);
      historyBalance = seedHistory(dir, 'historian', historyPage, seedPage(dir, 'someone-else', 'ELSEWHERE', CREDIT));
      mkdirSync(join(dir, '.coloring-credits'), { recursive: true });
      writeFileSync(join(dir, '.coloring-credits', sha('broken') + '.json'), '{"v":1,"balance":"lots"}');
    },
  });
  const economyBefore = existsSync(join(server.dataDir, '.economy.json')) ? readFileSync(join(server.dataDir, '.economy.json'), 'utf8') : null;
  try {
    let creditPage = null;

    await t.test('3, 7c. a free account with 3 credits makes a page in its own private room', async () => {
      router.reset();
      const owner = await enter(server, 'FREE-ROOM', 'freebie');
      assert.equal(owner.connected.coloringCredits, true);
      assert.equal(owner.connected.aiColoringPaid, false);
      const before = await status(server, 'freebie', 'FREE-ROOM');
      assert.equal(before.status, 200);
      assert.equal(before.body.next, 'credit');
      assert.equal(before.body.reason, null);
      assert.equal(before.body.pass, false);
      assert.equal(before.body.remaining, 0, 'no pass: no pass pages offered');
      assert.equal(before.body.attemptsRemaining, 0);
      assert.equal(before.body.limit, 5);
      assert.deepEqual(before.body.credits, { enabled: true, balance: 3, purchases: false });
      // The pass consent with credit funding is refused.
      const wrongConsent = await generate(server, 'freebie', 'FREE-ROOM', { funding: 'credit', consent: PASS });
      assert.equal(wrongConsent.status, 400);
      assert.equal(wrongConsent.body.error, 'consent_required');
      // Pass funding without a pass: the funding changed (the button would say credit).
      const passTry = await generate(server, 'freebie', 'FREE-ROOM');
      assert.equal(passTry.status, 409);
      assert.equal(passTry.body.error, 'funding_changed');
      assert.equal(passTry.body.status.next, 'credit');
      assert.deepEqual(router.take(), []);
      const key = randomUUID();
      const made = await generate(server, 'freebie', 'FREE-ROOM', { funding: 'credit', key });
      assert.equal(made.status, 200, made.text.slice(0, 200));
      assert.equal(made.body.funding, 'credit');
      assert.deepEqual(made.body.credits, { balance: 2 });
      assert.equal(made.body.remaining, 0);
      assert.match(made.body.image, /^data:image\/png;base64,/);
      assert.deepEqual(router.take(), ['reviewPrompt', 'image', 'reviewImage', 'reviewImage2']);
      creditPage = made.body.id;
      const account = await ledger(server, 'freebie');
      assert.equal(account.balance, 2);
      assert.deepEqual(account.holds, {});
      assert.equal(account.history[0].kind, 'used');
      assert.equal(account.history[0].page, creditPage);
      assert.equal(account.life.used, 1);
      const entry = entryNames(server).find((name) => name.startsWith(creditPage + '.'));
      assert.ok(entry.includes('.' + CREDIT + '.'), `the entry filename carries the credit consent: ${entry}`);
      // A retry with the same key gets the same page and is charged nothing.
      const again = await generate(server, 'freebie', 'FREE-ROOM', { funding: 'credit', key });
      assert.equal(again.status, 200);
      assert.equal(again.body.id, creditPage);
      assert.deepEqual(again.body.credits, { balance: 2 });
      assert.deepEqual(router.take(), []);
      assert.equal((await ledger(server, 'freebie')).balance, 2);
      const usage = await usageFile(server);
      const today = Object.values(usage.days)[0];
      assert.equal(today.creditMicroUsd, 40_000 + 3 * 100, 'the reported costs of the four calls');
      assert.equal(today.pages, 1);
      assert.ok(!JSON.stringify(usage).includes(sha('freebie')));
      const mine = await api(server, 'GET', '/api/credits/me', { id: 'freebie' });
      assert.equal(mine.status, 200);
      assert.match(mine.headers.get('cache-control'), /private, no-store/);
      assert.match(mine.headers.get('vary') || '', /Authorization/i);
      assert.deepEqual(Object.keys(mine.body).sort(), ['attemptsLeftToday', 'balance', 'enabled', 'hasPages', 'held', 'history',
        'hold', 'lifetime', 'pass', 'purchaseLock']);
      assert.equal(mine.body.enabled, true);
      assert.equal(mine.body.balance, 2);
      assert.equal(mine.body.held, 0);
      assert.equal(mine.body.hold, null);
      assert.equal(mine.body.purchaseLock, false);
      assert.equal(mine.body.attemptsLeftToday, 19);
      assert.equal(mine.body.hasPages, true);
      assert.equal(mine.body.pass, null);
      assert.deepEqual(mine.body.lifetime, { bought: 0, used: 1, returned: 0, reversed: 0, gifted: 3 });
      assert.deepEqual(mine.body.history[0], { at: mine.body.history[0].at, kind: 'used', delta: -1, balance: 2, page: creditPage });
    });

    await t.test('7 (step 7). /api/credits/me shows every history kind; gone pages lose their link', async () => {
      router.reset();
      const mine = await api(server, 'GET', '/api/credits/me', { id: 'historian' });
      assert.equal(mine.status, 200);
      assert.equal(mine.body.balance, historyBalance);
      assert.deepEqual([...new Set(mine.body.history.map((row) => row.kind))].sort(), [...HISTORY_KINDS].sort());
      const byKind = (kind) => mine.body.history.filter((row) => row.kind === kind);
      assert.deepEqual(byKind('bought')[0], { at: byKind('bought')[0].at, kind: 'bought', delta: 10, balance: 10, pack: 'pages_10', cents: 299 });
      assert.deepEqual(byKind('test_purchase').map((row) => [row.delta, row.pack]), [[0, 'pages_25']]);
      assert.deepEqual(byKind('used').map((row) => row.page), [null, null, historyPage],
        'a gone page and another account\'s page have no link; the account\'s own live page keeps it');
      assert.deepEqual(byKind('not_charged').map((row) => [row.page, row.reason]), [[null, 'safety_image']]);
      assert.deepEqual(byKind('refunded').map((row) => row.delta), [-4]);
      assert.deepEqual(byKind('refund_reversed').map((row) => row.delta), [4]);
      assert.deepEqual(byKind('disputed').map((row) => row.delta), [-10]);
      assert.deepEqual(byKind('dispute_won').map((row) => row.delta), [10]);
      assert.deepEqual(byKind('gift')[0], { at: byKind('gift')[0].at, kind: 'gift', delta: 2, balance: historyBalance },
        'the moderator note stays private');
      assert.equal(mine.body.history[0].kind, 'gift', 'newest first');
      assert.equal(mine.body.hasPages, true);
      assert.deepEqual(mine.body.lifetime, { bought: 10, used: 3, returned: 1, reversed: 0, gifted: 2 });
      const broken = await api(server, 'GET', '/api/credits/me', { id: 'broken' });
      assert.equal(broken.status, 503);
      assert.equal(broken.body.error, 'unavailable');
      await enter(server, 'BROKEN', 'broken');
      const brokenStatus = (await status(server, 'broken', 'BROKEN')).body;
      assert.deepEqual([brokenStatus.next, brokenStatus.reason], [null, 'unavailable']);
      assert.equal((await generate(server, 'broken', 'BROKEN', { funding: 'credit' })).status, 503);
      assert.equal(readFileSync(creditsFile(server, 'broken'), 'utf8'), '{"v":1,"balance":"lots"}', 'never overwritten');
      const fresh = (await api(server, 'GET', '/api/credits/me', { id: 'newcomer' })).body;
      assert.deepEqual([fresh.balance, fresh.held, fresh.history.length, fresh.hasPages, fresh.attemptsLeftToday], [0, 0, 0, false, 20]);
      assert.deepEqual(router.take(), []);
    });

    await t.test('8. a guest in that room and an owner in a public room cannot generate', async () => {
      router.reset();
      const guest = await enter(server, 'FREE-ROOM', 'pal');
      assert.equal(guest.connected.coloringCredits, true, 'the flag says credits exist, not that this room allows them');
      assert.equal((await status(server, 'pal', 'FREE-ROOM')).status, 403);
      assert.equal((await generate(server, 'pal', 'FREE-ROOM', { funding: 'credit' })).status, 403);
      const created = await api(server, 'POST', '/api/rooms', { id: 'freebie', body: { audience: 'kid_safe' } });
      assert.equal(created.status, 200, created.text);
      await enter(server, created.body.code, 'freebie');
      assert.equal((await status(server, 'freebie', created.body.code)).status, 403);
      assert.equal((await generate(server, 'freebie', created.body.code, { funding: 'credit' })).status, 403);
      assert.deepEqual(router.take(), []);
      assert.equal((await ledger(server, 'freebie')).balance, 2);
    });

    await t.test('10, 14. a credit page applied in a room whose owner has no pass', async () => {
      router.reset();
      const owner = server.clients.find((c) => c.room === 'FREE-ROOM' && c.token === 'tok_freebie');
      const guest = server.clients.find((c) => c.room === 'FREE-ROOM' && c.token === 'tok_pal');
      owner.send({ type: 'set_sheet', sheetId: creditPage });
      await guest.waitFor((m) => m.type === 'sheet' && m.sheetId === creditPage, { timeoutMs: 4000, label: 'credit sheet' });
      const seen = await api(server, 'GET', `/api/sheets/${creditPage}?room=FREE-ROOM`, { id: 'pal' });
      assert.equal(seen.status, 200);
      assert.match(seen.body.image, /^data:image\/png;base64,/);
      assert.equal((await api(server, 'GET', `/api/sheets/${creditPage}?room=FREE-ROOM`)).status, 404, 'not signed in');
      // The room's card picture.
      mkdirSync(join(server.dataDir, '.thumbs'), { recursive: true });
      const thumb = await sharp(RASTERS.drawing).resize(64, 64).jpeg().toBuffer();
      writeFileSync(join(server.dataDir, '.thumbs', 'FREE-ROOM.jpg'), thumb);
      const card = await api(server, 'GET', '/api/me/rooms/FREE-ROOM/thumb', { id: 'freebie', raw: true });
      assert.equal(card.status, 200, 'a credit page does not hide the thumbnail');
      // 14: a report from this room names the page and is urgent; the child's words are kept whole.
      const words = 'w'.repeat(400);
      const reported = await api(server, 'POST', '/api/report', { body: { room: 'FREE-ROOM', reason: words, reporterName: 'kid' } });
      assert.equal(reported.status, 200);
      assert.equal(reported.body.urgent, true);
      const plain = await api(server, 'POST', '/api/report', { body: { room: 'STRANGER', reason: 'they keep scribbling', reporterName: 'kid' } });
      assert.equal(plain.body.urgent, false);
      const reports = (await api(server, 'GET', '/api/admin/reports', { admin: true })).body.reports;
      const aiReport = reports.find((r) => r.room === 'FREE-ROOM');
      assert.equal(aiReport.reason, `[AI coloring page ${creditPage}] ` + 'w'.repeat(253));
      assert.equal(aiReport.reason.length, 300);
      assert.equal(aiReport.urgent, true);
      assert.equal(reports.find((r) => r.room === 'STRANGER').reason, 'they keep scribbling');
    });

    await t.test('14 (step 7). the owner reports their own page: urgent, names the page, five an hour', async () => {
      router.reset();
      const path = `/api/me/coloring-book/${creditPage}/report`;
      assert.equal((await api(server, 'POST', path, { id: 'pal', body: { reason: 'not mine' } })).status, 404, 'only the owner');
      assert.equal((await api(server, 'POST', path, { id: 'freebie', body: { reason: 'x'.repeat(251) } })).status, 400);
      assert.equal((await api(server, 'POST', path, { id: 'freebie', body: { reason: 7 } })).status, 400);
      assert.equal((await api(server, 'POST', '/api/me/coloring-book/not-a-page/report', { id: 'freebie', body: {} })).status, 404);
      const sent = await api(server, 'POST', path, { id: 'freebie', body: { reason: '  The dragon looks scary  ' } });
      assert.equal(sent.status, 200, sent.text);
      assert.deepEqual(sent.body, { ok: true });
      const reports = (await api(server, 'GET', '/api/admin/reports', { admin: true })).body.reports;
      const mine = reports.find((r) => r.reporterName === 'owner');
      assert.equal(mine.reason, `[AI coloring page ${creditPage}] The dragon looks scary`);
      assert.equal(mine.room, 'FREE-ROOM');
      assert.equal(mine.urgent, true);
      assert.equal(mine.source, 'user');
      const long = await api(server, 'POST', path, { id: 'freebie', body: { reason: 'y'.repeat(250) } });
      assert.equal(long.status, 200);
      const longReport = (await api(server, 'GET', '/api/admin/reports', { admin: true })).body.reports
        .find((r) => r.reporterName === 'owner' && r.reason.endsWith('y'));
      assert.equal(longReport.reason, `[AI coloring page ${creditPage}] ` + 'y'.repeat(250), 'nothing of the owner\'s words is cut');
      for (let i = 0; i < 3; i++) assert.equal((await api(server, 'POST', path, { id: 'freebie', body: {} })).status, 200);
      const limited = await api(server, 'POST', path, { id: 'freebie', body: {} });
      assert.equal(limited.status, 429);
      assert.equal(limited.body.error, 'slow_down');
      // A moderator removes the page: the history row keeps no link to it.
      assert.equal((await api(server, 'POST', `/api/admin/ai-coloring/${creditPage}/remove`, { admin: true })).status, 200);
      const after = (await api(server, 'GET', '/api/credits/me', { id: 'freebie' })).body;
      assert.equal(after.history[0].kind, 'used');
      assert.equal(after.history[0].page, null);
      assert.equal(after.hasPages, false);
      assert.equal(after.balance, 2, 'a removed page is not refunded automatically');
      assert.deepEqual(router.take(), []);
    });

    await t.test('10, 11. a lapsed pass hides Jam Pass pages, never credit pages', async () => {
      router.reset();
      // Pages the account made earlier, one of each kind, written by an earlier process.
      const oldPass = seedPage(server.dataDir, 'lapsed', 'LAPSED', PASS);
      const oldCredit = seedPage(server.dataDir, 'lapsed', 'LAPSED', CREDIT);
      // The page store reads its folder once per process: restart to pick the seeds up.
      await server.stop({ keep: true });
      server = await startServer({}, { dataDir: server.dataDir });
      const owner = await enter(server, 'LAPSED', 'lapsed');
      const guest = await enter(server, 'LAPSED', 'pal');
      assert.equal(owner.connected.aiColoringPaid, false);
      owner.send({ type: 'set_sheet', sheetId: oldPass });
      owner.send({ type: 'set_sheet', sheetId: oldCredit });
      await guest.waitFor((m) => m.type === 'sheet' && m.sheetId === oldCredit, { timeoutMs: 4000, label: 'credit sheet' });
      assert.ok(!guest.messages.some((m) => m.type === 'sheet' && m.sheetId === oldPass), 'the Jam Pass page is not installed');
      assert.equal((await api(server, 'GET', `/api/sheets/${oldCredit}?room=LAPSED`, { id: 'pal' })).status, 200);
      assert.equal((await api(server, 'GET', `/api/sheets/${oldPass}?room=LAPSED`, { id: 'lapsed' })).status, 404, 'no owner preview of a lapsed pass page');
      // 11: the book holds credit pages only; the pass page's image is 404 until renewal.
      const book = await api(server, 'GET', '/api/me/coloring-book', { id: 'lapsed' });
      assert.equal(book.status, 200);
      assert.equal(book.body.access, 'credits');
      assert.equal(book.body.paidUntil, null);
      assert.deepEqual(book.body.items.map((item) => [item.id, item.funding]), [[oldCredit, 'credit']]);
      assert.equal((await api(server, 'GET', `/api/me/coloring-book/${oldPass}/image`, { id: 'lapsed', raw: true })).status, 404);
      assert.equal((await api(server, 'GET', `/api/me/coloring-book/${oldCredit}/image`, { id: 'lapsed', raw: true })).status, 200);
      // Credits on: an account with no pass and no pages still opens an (empty) book.
      const empty = await api(server, 'GET', '/api/me/coloring-book', { id: 'nopages' });
      assert.equal(empty.status, 200);
      assert.deepEqual([empty.body.total, empty.body.access], [0, 'credits']);
      // Fix D9: the book says how many credits the account holds and whether packs are on sale.
      assert.deepEqual(empty.body.credits, { balance: 0, purchases: false });
      // After a restart the credit sheet is still shown to a guest joining the cold room.
      await server.stop({ keep: true });
      server = await startServer({}, { dataDir: server.dataDir });
      const late = await enter(server, 'LAPSED', 'pal');
      assert.equal(late.connected.hasSheet, true);
      assert.deepEqual(router.take(), []);
    });

    await t.test('9. Jam Pass pages first, then credits; a pass request after the pass runs out is a funding change', async () => {
      router.reset();
      await enter(server, 'JAM-ROOM', 'jammer');
      const first = (await status(server, 'jammer', 'JAM-ROOM')).body;
      assert.equal(first.next, 'pass');
      assert.equal(first.pass, true);
      assert.equal(first.credits.balance, 2);
      for (let i = 0; i < 5; i++) {
        const made = await generate(server, 'jammer', 'JAM-ROOM', { funding: i % 2 ? 'pass' : undefined });
        assert.equal(made.status, 200, made.text.slice(0, 200));
        assert.equal(made.body.funding, 'pass');
        assert.equal(made.body.remaining, 4 - i);
        assert.deepEqual(made.body.credits, { balance: 2 });
      }
      assert.equal((await ledger(server, 'jammer')).balance, 2, 'pass pages never touch credits');
      const used = (await status(server, 'jammer', 'JAM-ROOM')).body;
      assert.equal(used.next, 'credit');
      assert.equal(used.remaining, 0);
      router.take();
      const passAgain = await generate(server, 'jammer', 'JAM-ROOM', { funding: 'pass' });
      assert.equal(passAgain.status, 409);
      assert.equal(passAgain.body.error, 'funding_changed');
      assert.equal(passAgain.body.status.next, 'credit');
      assert.deepEqual(router.take(), []);
      const credit = await generate(server, 'jammer', 'JAM-ROOM', { funding: 'credit' });
      assert.equal(credit.status, 200);
      assert.deepEqual(credit.body.credits, { balance: 1 });
      const mine = (await api(server, 'GET', '/api/credits/me', { id: 'jammer' })).body;
      assert.deepEqual(mine.pass, { remaining: 0, limit: 5 });
      assert.equal(mine.balance, 1);
      const book = await api(server, 'GET', '/api/me/coloring-book', { id: 'jammer' });
      assert.equal(book.body.access, 'pass');
      assert.equal(book.body.items.length, 6);
      assert.equal(book.body.items[0].funding, 'credit');
      assert.deepEqual(book.body.credits, { balance: 1, purchases: false });
      // Fix D14: the status carries the newest page, except when the quiet refetch asks for page=0.
      const full = (await status(server, 'jammer', 'JAM-ROOM')).body;
      assert.match(full.page?.image || '', /^data:image\/png;base64,/);
      const quiet = await api(server, 'GET', coloringPath('JAM-ROOM') + '?page=0', { id: 'jammer' });
      assert.equal(quiet.status, 200);
      assert.equal(quiet.body.page, null);
      assert.deepEqual([quiet.body.next, quiet.body.credits.balance, quiet.body.remaining], [full.next, full.credits.balance, full.remaining]);
      assert.ok(quiet.text.length < full.page.image.length, 'the quiet answer leaves the picture out');
      router.take();
    });

    await t.test('4. refusals keep the credit; three in a day cool off with zero model calls', async () => {
      router.reset();
      await enter(server, 'REFUSE', 'refuser');
      router.verdicts.reviewPrompt = 'BLOCK';
      for (let i = 0; i < 2; i++) {
        const refused = await generate(server, 'refuser', 'REFUSE', { funding: 'credit' });
        assert.equal(refused.status, 422);
        assert.deepEqual(refused.body, { error: 'content_blocked', stage: 'prompt' });
        assert.deepEqual(router.take(), ['reviewPrompt']);
        const account = await ledger(server, 'refuser');
        assert.equal(account.balance, 5);
        assert.equal(account.history[0].kind, 'not_charged');
        assert.equal(account.history[0].reason, 'safety_prompt');
      }
      router.verdicts = {};
      // The local word list blocks without a model call, and it counts.
      const local = await generate(server, 'refuser', 'REFUSE', { funding: 'credit', prompt: 'a naked lady on a beach' });
      assert.equal(local.status, 422);
      assert.equal(local.body.stage, 'prompt');
      assert.deepEqual(router.take(), []);
      assert.equal((await ledger(server, 'refuser')).balance, 5);
      const cooled = await generate(server, 'refuser', 'REFUSE', { funding: 'credit' });
      assert.equal(cooled.status, 429);
      assert.equal(cooled.body.error, 'cooling_off');
      assert.equal(cooled.body.hold.cause, 'refusals');
      assert.deepEqual(router.take(), [], 'no model call while cooling off');
      const shown = (await status(server, 'refuser', 'REFUSE')).body;
      assert.equal(shown.next, null);
      assert.equal(shown.reason, 'cooling_off');
      assert.equal(shown.hold.cause, 'refusals');
      assert.equal((await ledger(server, 'refuser')).dayRefusals, 3);
    });

    await t.test('5. the second image reviewer alone can refuse; the credit stays', async () => {
      router.reset();
      await enter(server, 'SECOND', 'second');
      router.verdicts.reviewImage2 = 'BLOCK';
      const refused = await generate(server, 'second', 'SECOND', { funding: 'credit' });
      router.verdicts = {};
      assert.equal(refused.status, 422);
      assert.deepEqual(refused.body, { error: 'content_blocked', stage: 'image' });
      assert.deepEqual(router.take(), ['reviewPrompt', 'image', 'reviewImage', 'reviewImage2']);
      const account = await ledger(server, 'second');
      assert.equal(account.balance, 2);
      assert.equal(account.history[0].reason, 'safety_image');
      assert.equal(account.dayRefusals, 1);
      assert.equal(account.dayMisses, 1, 'the image was billed');
    });

    await t.test('6. a shaded render is not line art: no reviews after the check, the credit stays', async () => {
      router.reset();
      await enter(server, 'SHADY', 'shady');
      router.raster = 'shaded';
      const refused = await generate(server, 'shady', 'SHADY', { funding: 'credit' });
      router.raster = 'drawing';
      assert.equal(refused.status, 422);
      assert.equal(refused.body.error, 'unusable_page');
      assert.deepEqual(router.take(), ['reviewPrompt', 'image']);
      const account = await ledger(server, 'shady');
      assert.equal(account.balance, 2);
      assert.equal(account.history[0].reason, 'unusable');
      assert.equal(account.dayRefusals, 0);
      assert.equal(account.dayMisses, 1);
    });

    await t.test('7. franchise characters: a kind refusal that is never a safety refusal', async () => {
      router.reset();
      await enter(server, 'FANS', 'fan');
      const entries = entryNames(server).length;
      const fileBefore = readFileSync(creditsFile(server, 'fan'), 'utf8');
      const listed = await generate(server, 'fan', 'FANS', { funding: 'credit', prompt: 'Pikachu having a picnic' });
      assert.equal(listed.status, 422);
      assert.equal(listed.body.error, 'character_not_allowed');
      assert.deepEqual(router.take(), []);
      assert.equal(entryNames(server).length, entries, 'no attempt recorded');
      assert.equal(readFileSync(creditsFile(server, 'fan'), 'utf8'), fileBefore, 'nothing written to the account');
      router.verdicts.reviewPrompt = 'BRAND';
      const brand = await generate(server, 'fan', 'FANS', { funding: 'credit', prompt: 'Olaf and Sven sledding down a hill' });
      router.verdicts = {};
      assert.equal(brand.status, 422);
      assert.equal(brand.body.error, 'character_not_allowed');
      assert.deepEqual(router.take(), ['reviewPrompt']);
      const added = entryNames(server).filter((name) => name.includes(sha('fan')));
      assert.equal(added.length, 1);
      assert.equal(readFileSync(join(server.dataDir, '.ai-coloring', added[0]), 'utf8'), 'prompt', 'the prompt block marker');
      const account = await ledger(server, 'fan');
      assert.equal(account.balance, 2);
      assert.equal(account.history[0].kind, 'not_charged');
      assert.equal(account.history[0].reason, 'character');
      assert.equal(account.dayRefusals, 0);
      assert.equal(account.dayMisses, 0);
    });

    await t.test('7 (fix D6). a contact shape is blocked locally and records nothing', async () => {
      router.reset();
      await enter(server, 'COUNT', 'counter');
      const entries = entryNames(server).length;
      const fileBefore = readFileSync(creditsFile(server, 'counter'), 'utf8');
      for (let i = 0; i < 4; i++) {
        const blocked = await generate(server, 'counter', 'COUNT', { funding: 'credit', prompt: 'a hopscotch grid with numbers 1 2 3 4 5 6 7 8' });
        assert.equal(blocked.status, 422);
        assert.deepEqual(blocked.body, { error: 'content_blocked', stage: 'contact' });
      }
      assert.deepEqual(router.take(), [], 'never sent to the provider');
      assert.equal(entryNames(server).length, entries, 'no attempt recorded');
      assert.equal(readFileSync(creditsFile(server, 'counter'), 'utf8'), fileBefore, 'nothing written to the account');
      const shown = (await status(server, 'counter', 'COUNT')).body;
      assert.equal(shown.next, 'credit', 'four contact blocks start no cooling off');
      assert.equal(shown.hold, null);
      const made = await generate(server, 'counter', 'COUNT', { funding: 'credit', prompt: 'a hopscotch grid with numbers one to eight' });
      assert.equal(made.status, 200);
      router.take();
    });

    await t.test('7a. leaving the room after a billed image: credit back, a miss; eight cool off', async () => {
      router.reset();
      for (let i = 0; i < 8; i++) {
        const owner = await enter(server, 'LEAVER', 'leaver');
        const gate = { arrived: deferred(), release: deferred() };
        router.gate = gate;
        const pending = generate(server, 'leaver', 'LEAVER', { funding: 'credit' });
        await gate.arrived.promise;
        await leave(server, owner);
        await untilGone(server, 'leaver', 'LEAVER');
        gate.release.resolve();
        const result = await pending;
        assert.equal(result.status, 403, result.text);
        assert.equal(result.body.error, 'not_eligible');
        assert.deepEqual(router.take(), ['reviewPrompt', 'image']);
        const account = await ledger(server, 'leaver');
        assert.equal(account.balance, 10);
        assert.equal(account.history[0].reason, 'not_eligible');
        assert.equal(account.dayMisses, i + 1);
        assert.equal(account.dayRefusals, 0);
      }
      await enter(server, 'LEAVER', 'leaver');
      const cooled = await generate(server, 'leaver', 'LEAVER', { funding: 'credit' });
      assert.equal(cooled.status, 429);
      assert.equal(cooled.body.error, 'cooling_off');
      assert.equal(cooled.body.hold.cause, 'misses');
      assert.deepEqual(router.take(), [], 'no model call on the ninth');
      assert.equal((await status(server, 'leaver', 'LEAVER')).body.hold.cause, 'misses');
    });

    await t.test('13. erasure: the credits file goes, the book goes, a late settle writes nothing', async () => {
      router.reset();
      await enter(server, 'ERASER', 'eraser');
      const kept = await generate(server, 'eraser', 'ERASER', { funding: 'credit' });
      assert.equal(kept.status, 200);
      router.take();
      assert.ok(existsSync(creditsFile(server, 'eraser')));
      const gate = { arrived: deferred(), release: deferred() };
      router.gate = gate;
      const pending = generate(server, 'eraser', 'ERASER', { funding: 'credit' });
      await gate.arrived.promise;
      const scrubbed = await api(server, 'POST', '/api/account/scrub-chat', { id: 'eraser', body: {} });
      assert.equal(scrubbed.status, 200, scrubbed.text);
      assert.equal(existsSync(creditsFile(server, 'eraser')), false);
      gate.release.resolve();
      const late = await pending;
      assert.equal(late.status, 403, late.text);
      assert.equal(existsSync(creditsFile(server, 'eraser')), false, 'the late settle wrote nothing');
      assert.deepEqual(entryNames(server).filter((name) => name.includes(sha('eraser'))), [], 'book entries gone');
      router.take();
    });

    await t.test('16. no economy change: same /api/economy/config, no Drops ledger entry', async () => {
      router.reset();
      const economy = (await api(server, 'GET', '/api/economy/config')).text;
      assert.equal(economy, economyWithCreditsOff, 'byte-identical to a run with credits off');
      const economyNow = existsSync(join(server.dataDir, '.economy.json')) ? readFileSync(join(server.dataDir, '.economy.json'), 'utf8') : null;
      assert.equal(economyNow, economyBefore);
    });

    assert.equal(router.badAuth, 0);
  } finally {
    await server.stop();
  }
});

test('7b. the AI page store at its cap: storage_full before any hold, purchases paused', async () => {
  router.reset();
  const server = await startServer({ AI_COLORING_STORE_MB: '4' }, {
    seed: (dir) => {
      seedCredits(dir, 'full', 3);
      seedPage(dir, 'someone', 'ELSEWHERE', PASS); // a few KB: one more 4 MiB page no longer fits
    },
  });
  try {
    const config = (await api(server, 'GET', '/api/billing/config')).body;
    assert.equal(config.coloringCredits.enabled, true);
    assert.equal(config.coloringCredits.purchases, false);
    assert.deepEqual(config.coloringCredits.packs, []);
    await enter(server, 'FULL', 'full');
    const before = readFileSync(creditsFile(server, 'full'), 'utf8');
    const refused = await generate(server, 'full', 'FULL', { funding: 'credit' });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'storage_full');
    assert.deepEqual(router.take(), []);
    assert.equal(readFileSync(creditsFile(server, 'full'), 'utf8'), before, 'no hold and no history row');
  } finally {
    await server.stop();
  }
});

test('12. a server killed mid-generation gives the credit back as interrupted on the next load', async () => {
  router.reset();
  const server = await startServer({}, { seed: (dir) => seedCredits(dir, 'crash', 3) });
  let restarted = null;
  try {
    await enter(server, 'CRASH', 'crash');
    const gate = { arrived: deferred(), release: deferred() };
    router.gate = gate;
    const pending = generate(server, 'crash', 'CRASH', { funding: 'credit' }).catch(() => null);
    await gate.arrived.promise;
    const held = ledgerNow(server, 'crash');
    assert.equal(held.balance, 2);
    assert.equal(Object.keys(held.holds).length, 1);
    await server.kill();
    gate.release.resolve();
    await pending;
    restarted = await startServer({}, { dataDir: server.dataDir });
    await enter(restarted, 'CRASH', 'crash');
    const shown = await status(restarted, 'crash', 'CRASH');
    assert.equal(shown.body.credits.balance, 3);
    const account = await ledger(restarted, 'crash');
    assert.equal(account.balance, 3);
    assert.deepEqual(account.holds, {});
    assert.equal(account.history[0].kind, 'not_charged');
    assert.equal(account.history[0].reason, 'interrupted');
    assert.equal(account.dayMisses, 0, 'an interrupted attempt is not a miss');
  } finally {
    if (restarted) await restarted.stop();
    else await server.stop();
  }
});

test('15. a daily ceiling of 0 stops credit pages and leaves Jam Pass pages alone', async () => {
  router.reset();
  const server = await startServer({ COLORING_CREDITS_GLOBAL_DAILY_USD: '0' }, {
    seed: (dir) => {
      writeFileSync(join(dir, '.billing.json'), JSON.stringify(billingFile({ paid: ['jam'] })));
      seedCredits(dir, 'capped', 3);
    },
  });
  try {
    await enter(server, 'CAPPED', 'capped');
    const before = readFileSync(creditsFile(server, 'capped'), 'utf8');
    const refused = await generate(server, 'capped', 'CAPPED', { funding: 'credit' });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'daily_ceiling');
    assert.deepEqual(router.take(), []);
    assert.equal(readFileSync(creditsFile(server, 'capped'), 'utf8'), before);
    // Fix D15: a refused request writes no attempt marker, and a burst from one
    // account is cut off (12 tries a minute), so nobody can fill the page store.
    const answers = [];
    for (let i = 0; i < 15; i++) answers.push((await generate(server, 'capped', 'CAPPED', { funding: 'credit' })).body.error);
    assert.deepEqual(entryNames(server).filter((name) => name.includes(`.${sha('capped')}.`)), [], 'no marker for the refused account');
    assert.deepEqual(answers, [...Array(11).fill('daily_ceiling'), ...Array(4).fill('rate_limited')]);
    assert.equal(readFileSync(creditsFile(server, 'capped'), 'utf8'), before);
    assert.deepEqual(router.take(), []);
    await enter(server, 'JAMMING', 'jam');
    const pass = await generate(server, 'jam', 'JAMMING');
    assert.equal(pass.status, 200, pass.text.slice(0, 200));
    assert.equal(pass.body.funding, 'pass');
  } finally {
    await server.stop();
  }
});

test('fix D15: a credit attempt the ledger cannot record leaves no attempt marker', async () => {
  router.reset();
  const server = await startServer({}, { seed: (dir) => seedCredits(dir, 'stuck', 2) });
  const folder = join(server.dataDir, '.coloring-credits');
  const markers = () => entryNames(server).filter((name) => name.includes(`.${sha('stuck')}.`));
  try {
    await enter(server, 'STUCK', 'stuck');
    assert.equal((await status(server, 'stuck', 'STUCK')).body.next, 'credit'); // the account is read (and cached) now
    chmodSync(folder, 0o500); // the hold cannot be written
    const refused = await generate(server, 'stuck', 'STUCK', { funding: 'credit' });
    chmodSync(folder, 0o700);
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'storage_failed');
    assert.deepEqual(router.take(), []);
    assert.deepEqual(markers(), [], 'the attempt left nothing in the page store');
    const made = await generate(server, 'stuck', 'STUCK', { funding: 'credit' });
    assert.equal(made.status, 200, made.text.slice(0, 200));
    assert.equal(markers().length, 1);
    assert.equal((await ledger(server, 'stuck')).balance, 1);
  } finally {
    try { chmodSync(folder, 0o700); } catch { /* already writable */ }
    await server.stop();
  }
});

// Step 11: the admin credits routes. Accounts appear only as owner-hash prefixes.
function seedAccount(dir, id, fields) {
  const folder = join(dir, '.coloring-credits');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, sha(id) + '.json'), JSON.stringify({
    v: 1, balance: 0, holds: {}, grants: {}, life: { bought: 0, used: 0, returned: 0, reversed: 0, gifted: 0 },
    day: '', dayAttempts: 0, dayRefusals: 0, dayMisses: 0, refusals: [], hold: null, purchaseLock: null, history: [],
    ...fields,
  }), { mode: 0o600 });
}

test('admin (step 11): totals, holds, purchase lookup, clear hold, clear lock, gift', async () => {
  router.reset();
  const t = Date.now();
  const ids = { holder: 'admin-holder-qq7', buyer: 'admin-buyer-qq7', debtor: 'admin-debtor-qq7', passer: 'admin-passer-qq7' };
  let creditPage = null;
  const server = await startServer({}, {
    seed: (dir) => {
      seedAccount(dir, ids.holder, {
        balance: 2, refusals: [t - 5000, t - 4000, t - 3000, t - 2000, t - 1000, t - 900, t - 800, t - 700],
        hold: { kind: 'review', since: t - 700 },
        history: [{ at: t - 700, kind: 'not_charged', delta: 0, balance: 2, reason: 'safety_prompt' }],
      });
      creditPage = seedPage(dir, ids.buyer, 'ADMROOM', CREDIT);
      seedAccount(dir, ids.buyer, {
        balance: 10, purchaseLock: { kind: 'dispute', since: t - 1000 },
        grants: { [sha('pi_live_admin123')]: { session: sha('cs_live_admin123'), pack: 'pages_10', credits: 10, cents: 299, at: t - 2000, refundRev: 0, disputeRev: 0, test: false } },
        life: { bought: 10, used: 1, returned: 1, reversed: 0, gifted: 0 },
        history: [
          { at: t - 1100, kind: 'not_charged', delta: 0, balance: 10, page: null, reason: 'unusable' },
          { at: t - 1200, kind: 'used', delta: -1, balance: 10, page: creditPage },
          { at: t - 2000, kind: 'bought', delta: 10, balance: 10, pack: 'pages_10', cents: 299 },
        ],
      });
      seedAccount(dir, ids.debtor, { balance: -3 });
      seedPage(dir, ids.passer, 'PASSROOM', PASS);
    },
  });
  const owner = (id) => sha(id).slice(0, 12);
  const admin = (method, path, body) => api(server, method, '/api/admin/coloring-credits' + path, { admin: true, body });
  try {
    for (const [method, path] of [['GET', ''], ['GET', '/purchase?id=cs_live_admin123'], ['POST', '/clear-hold'], ['POST', '/clear-lock'], ['POST', '/gift']]) {
      const denied = await api(server, method, '/api/admin/coloring-credits' + path, { body: method === 'POST' ? { owner: owner(ids.buyer), credits: 1 } : undefined });
      assert.equal(denied.status, 401, `${method} ${path}`);
    }
    // A signed-in person is not an admin.
    assert.equal((await api(server, 'GET', '/api/admin/coloring-credits', { id: ids.buyer })).status, 401);

    const view = await admin('GET', '');
    assert.equal(view.status, 200, view.text.slice(0, 300));
    assert.equal(view.headers.get('cache-control'), 'private, no-store');
    const body = view.body;
    assert.equal(body.enabled, true);
    assert.equal(body.purchases, false);
    assert.equal(body.broken, false);
    assert.equal(body.month.sold, 10);
    assert.equal(body.month.purchases, 1);
    assert.equal(body.month.grossCents, 299);
    assert.equal(body.month.creditPages, 1);
    assert.equal(body.month.passPages, 1);
    assert.deepEqual(body.month.notCharged, { safety_prompt: 1, unusable: 1 });
    assert.equal(body.month.modelUsd, 0);
    assert.equal(body.today.ceilingUsd, 20);
    assert.deepEqual(body.now, { accounts: 3, outstanding: 12, negative: 1, holds: 0, reviewHolds: 1, coolingOff: 0, purchaseLocks: 1, malformed: 0 });
    assert.deepEqual(body.reviewHolds, [{ owner: owner(ids.holder), since: t - 700, refusals30: 8 }]);
    assert.equal(body.holdList.length, 1);
    assert.equal(body.store.capMb, 512);
    assert.equal(body.store.entries, 2);
    assert.equal(body.pendingReview, 2);
    for (const id of Object.values(ids)) assert.equal(view.text.includes(id), false, 'no profile id leaves the server');
    assert.equal(view.text.includes(sha(ids.buyer)), false, 'only a 12-hex prefix of an owner hash');

    // Purchase lookup by either Stripe id.
    for (const id of ['cs_live_admin123', 'pi_live_admin123']) {
      const found = await admin('GET', '/purchase?id=' + id);
      assert.equal(found.status, 200, id);
      assert.deepEqual(found.body, { owner: owner(ids.buyer), pack: 'pages_10', credits: 10, cents: 299, at: t - 2000, refundRev: 0, disputeRev: 0, test: false, balance: 10 });
    }
    assert.equal((await admin('GET', '/purchase?id=pi_live_nothing')).status, 404);
    for (const bad of ['', 'ch_123', 'cs_', 'cs_a%20b', 'https://evil.test']) {
      assert.equal((await admin('GET', '/purchase?id=' + bad)).status, 400, bad);
    }

    // Clear a review hold: the account can spend again and the refusal count starts over.
    assert.equal((await api(server, 'GET', '/api/credits/me', { id: ids.holder })).body.hold.kind, 'review');
    const cleared = await admin('POST', '/clear-hold', { owner: owner(ids.holder) });
    assert.deepEqual(cleared.body, { owner: owner(ids.holder), cleared: true });
    assert.equal((await api(server, 'GET', '/api/credits/me', { id: ids.holder })).body.hold, null);
    assert.deepEqual((await admin('POST', '/clear-hold', { owner: owner(ids.holder) })).body, { owner: owner(ids.holder), cleared: false });
    const afterClear = (await admin('GET', '')).body;
    assert.deepEqual(afterClear.reviewHolds, []);
    assert.equal(afterClear.now.reviewHolds, 0);

    // Clear the purchase lock left by a lost dispute.
    assert.equal((await api(server, 'GET', '/api/credits/me', { id: ids.buyer })).body.purchaseLock, true);
    assert.deepEqual((await admin('POST', '/clear-lock', { owner: owner(ids.buyer) })).body, { owner: owner(ids.buyer), cleared: true });
    assert.equal((await api(server, 'GET', '/api/credits/me', { id: ids.buyer })).body.purchaseLock, false);
    assert.equal((await admin('GET', '')).body.now.purchaseLocks, 0);

    // Gift: 1 to 20 credits, a note of at most 80 characters, one matching account.
    for (const [payload, code] of [
      [{ owner: owner(ids.buyer), credits: 0 }, 'invalid_gift'],
      [{ owner: owner(ids.buyer), credits: 21 }, 'invalid_gift'],
      [{ owner: owner(ids.buyer), credits: '3' }, 'invalid_gift'],
      [{ owner: owner(ids.buyer), credits: 1, note: 'x'.repeat(81) }, 'invalid_note'],
      [{ owner: owner(ids.buyer), credits: 1, note: 'two\nlines' }, 'invalid_note'],
      [{ owner: 'abc', credits: 1 }, 'invalid_owner'],
    ]) {
      const refused = await admin('POST', '/gift', payload);
      assert.equal(refused.status, 400, JSON.stringify(payload));
      assert.equal(refused.body.error, code);
    }
    const unknownPrefix = '0123456789ab' === owner(ids.buyer) ? 'ba9876543210' : '0123456789ab';
    assert.equal((await admin('POST', '/gift', { owner: unknownPrefix, credits: 1 })).status, 404);
    const gifted = await admin('POST', '/gift', { owner: owner(ids.buyer), credits: 3, note: 'Sorry about the removed page' });
    assert.equal(gifted.status, 200, gifted.text);
    assert.deepEqual(gifted.body, { owner: owner(ids.buyer), balance: 13 });
    const mine = (await api(server, 'GET', '/api/credits/me', { id: ids.buyer })).body;
    assert.equal(mine.balance, 13);
    assert.equal(mine.history[0].kind, 'gift');
    assert.equal(mine.history[0].delta, 3);
    assert.equal('note' in mine.history[0], false, 'the moderator note never reaches the person');
    assert.equal(mine.lifetime.gifted, 3);
    const totals = (await admin('GET', '')).body;
    assert.equal(totals.month.gifted, 3);
    assert.equal(totals.now.outstanding, 15);

    // The billing status carries the credit-pack line; the page queue carries the funding tag.
    const billingStatus = await api(server, 'GET', '/api/admin/billing', { admin: true });
    assert.equal(billingStatus.status, 200);
    assert.equal(billingStatus.body.credits.mode, 'off');
    assert.equal(billingStatus.body.credits.erasedAccountPayments, 0);
    const queue = await api(server, 'GET', '/api/admin/ai-coloring?status=all', { admin: true });
    assert.deepEqual(queue.body.items.map((row) => row.funding).sort(), ['credit', 'pass']);
    assert.deepEqual(router.take(), [], 'no model call');
  } finally {
    await server.stop();
  }
});
