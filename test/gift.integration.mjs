/* eslint-env node */
// Jam Pass gifts against a real server.js: docs/specs/gift.md section 13.3.
//
//   node --test test/gift.integration.mjs
//
// Every server listens on a port the OS hands out and keeps its data in its own
// scratch folder under the OS temp folder. It is started with
// `--import test/fixtures/openrouter-redirect.mjs`, which throws on any request to
// an outside host. Every Stripe setting is empty: gifts are seeded into
// DATA_DIR/.gift-pass.json by this process (codes made here, only their hashes in
// the file), so unwrapping needs no Stripe. Accounts come from the mock PocketBase
// harness (tokens tok_<id>). Never point this at a live site.
//
// The "off" test also starts server.js as it was just before gifts (GIFT_COMPARE_REF,
// default 65cfff2, extracted read-only with `git archive` into a scratch folder) and
// compares the answers byte for byte. Set GIFT_COMPARE_REF= (empty) to skip that part
// once main has moved on; the structural checks still run.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGiftStore, giftCodeHash, giftPaymentKey, giftSessionKey } from '../server/giftStore.js';
import { formatGiftCode } from '../src/data/giftPass.js';
import { freePort, sleep } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const ADMIN_KEY = 'gift-integration-admin';
const KEY = randomBytes(32).toString('base64');
const TERMS = 'gift-terms-v1';
const COMPARE_REF = process.env.GIFT_COMPARE_REF ?? '65cfff2';
const DAY = 86400000;

let pocketbase = null;
let mainSnapshot = null;
const running = new Set();
const seededCodes = [];

before(async () => {
  pocketbase = await startMockPocketbase();
});

after(async () => {
  for (const server of [...running]) await server.stop();
  await pocketbase?.close();
  if (mainSnapshot) rmSync(mainSnapshot, { recursive: true, force: true });
});

// server.js as it was before gifts, or null when the ref cannot be read.
function snapshotBeforeGifts() {
  if (!COMPARE_REF) return null;
  if (mainSnapshot) return mainSnapshot;
  if (spawnSync('git', ['cat-file', '-e', `${COMPARE_REF}^{commit}`], { cwd: ROOT }).status !== 0) return null;
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-gift-before-'));
  const out = spawnSync('sh', ['-c', `git archive ${COMPARE_REF} server.js server src public package.json state | tar -x -C "${dir}"`], { cwd: ROOT });
  if (out.status !== 0) { rmSync(dir, { recursive: true, force: true }); return null; }
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(dir, 'node_modules'));
  if (existsSync(join(ROOT, 'dist'))) symlinkSync(join(ROOT, 'dist'), join(dir, 'dist'));
  mainSnapshot = dir;
  return dir;
}

async function startServer(env = {}, { dataDir, seed, cwd = ROOT } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'drawesome-gift-'));
  assert.equal(resolve(dir).startsWith(resolve(tmpdir())), true, 'scratch data stays under the OS temp folder');
  if (!dataDir && seed) seed(dir);
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', FIXTURE, 'server.js'], {
    cwd,
    env: {
      ...process.env,
      PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, THUMB_DIR: join(dir, '.thumbs'), NODE_ENV: 'test', ADMIN_KEY,
      PB_URL: pocketbase.url, POCKETBASE_URL: '', AUTO_CLOSE: 'off', TRUSTED_PROXY_HOSTS: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', STRIPE_PORTAL_CONFIGURATION_ID: '',
      STRIPE_PRODUCT_FAMILY: '', STRIPE_PRICE_FAMILY_MONTHLY: '', STRIPE_PRICE_FAMILY_YEARLY: '',
      STRIPE_PRODUCT_CREDITS: '', STRIPE_PRICE_CREDITS_10: '', STRIPE_PRICE_CREDITS_25: '', STRIPE_PRICE_CREDITS_60: '',
      FAMILY_TERMS_VERSION: TERMS, AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '', AI_BUDDY_ENABLED: '', ROOM_BOTS: 'off',
      COLORING_CREDITS_ENABLED: '', ECONOMY_DROP_PURCHASES_ENABLED: '',
      GIFT_PASS_ENABLED: '', GIFT_PASS_SALES_PAUSED: '', STRIPE_PRODUCT_GIFT: '', STRIPE_GIFT_PRICE_MONTH: '',
      STRIPE_GIFT_PRICE_YEAR: '', GIFT_CODE_KEY: KEY, GIFT_CODE_KEY_PREVIOUS: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exited = once(child, 'exit');
  const server = {
    base: `http://127.0.0.1:${port}`, wsBase: `ws://127.0.0.1:${port}`, dataDir: dir, clients: [],
    output: () => output,
    async stop({ keep = false } = {}) {
      running.delete(this);
      await Promise.all(this.clients.splice(0).map((client) => client.close()));
      if (child.exitCode == null && child.signalCode == null) {
        child.kill('SIGTERM');
        await Promise.race([exited, sleep(9000)]);
        if (child.exitCode == null && child.signalCode == null) { child.kill('SIGKILL'); await exited; }
      }
      // Logs never carry a gift code or its hash (spec 4.5, 13.3.7).
      for (const code of seededCodes) {
        assert.equal(output.includes(code), false, 'a code reached the logs');
        assert.equal(output.includes(formatGiftCode(code)), false, 'a code reached the logs');
        assert.equal(output.includes(giftCodeHash(code)), false, 'a code hash reached the logs');
      }
      if (!keep) rmSync(dir, { recursive: true, force: true });
    },
  };
  running.add(server);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && child.exitCode == null) {
    try {
      if ((await fetch(`${server.base}/healthz`, { cache: 'no-store' })).ok) return server;
    } catch { /* starting */ }
    await sleep(60);
  }
  await server.stop();
  throw new Error(`test server did not become healthy:\n${output.slice(-3000)}`);
}

async function api(server, method, path, { id, body, admin, ip, headers: extra = {} } = {}) {
  const headers = { ...extra };
  if (id) headers.Authorization = `Bearer tok_${id}`;
  if (admin) headers['x-admin-key'] = ADMIN_KEY;
  if (ip) headers['cf-connecting-ip'] = ip;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(server.base + path, { method, headers, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

// Gifts made in this process: { id, code } each; the server only ever sees the hash.
function seedGifts(dir, list) {
  const store = createGiftStore(dir, { codeKey: KEY });
  return list.map(({ buyer = 'buyer', plan = 'year', live = true, note = null } = {}, i) => {
    const salt = randomBytes(6).toString('hex');
    const { gift } = store.mint({ paymentKey: giftPaymentKey(`pi_${salt}${i}`), sessionKey: giftSessionKey(`cs_${salt}${i}`), plan,
      cents: plan === 'year' ? 1500 : 299, live, buyer, gate: {} });
    if (note) store.setNote(gift.id, buyer, note);
    const code = store.card(gift.id, buyer).code;
    seededCodes.push(code);
    return { id: gift.id, code };
  });
}

const redeem = (server, id, code, extra = {}) => api(server, 'POST', '/api/gifts/redeem', { id, body: { code, adultConfirmed: true, termsVersion: TERMS }, ...extra });

async function enter(server, room, id) {
  const client = new SimClient(server.wsBase, { room, token: id ? `tok_${id}` : null, name: id || 'guest' });
  server.clients.push(client);
  await client.connect({ timeoutMs: 6000 });
  return client;
}

const GIFT_ROUTES = [
  ['GET', '/api/gifts/mine'],
  ['GET', '/api/gifts/mine/gft_0123456789abcdef0123'],
  ['PUT', '/api/gifts/mine/gft_0123456789abcdef0123/note', { to: 'Maya' }],
  ['POST', '/api/gifts/preview', { code: '22222222222222222222' }],
  ['POST', '/api/gifts/redeem', { code: '22222222222222222222', adultConfirmed: true, termsVersion: TERMS }],
  ['POST', '/api/gifts/checkout', { plan: 'year', adultConfirmed: true, termsVersion: TERMS }],
  ['POST', '/api/gifts/checkout/confirm', { sessionId: 'cs_test_aaaaaaaaaaaaaaaa' }],
];
const PAGES = ['/gift', '/gift/buy', '/gift/thanks?session_id=cs_test_aaaaaaaaaaaa', '/gifts/gft_0123456789abcdef0123'];
const SHOWN_HEADERS = ['content-type', 'cache-control', 'x-robots-tag', 'referrer-policy', 'vary', 'etag'];
const headerView = (res) => Object.fromEntries(SHOWN_HEADERS.map((name) => [name, res.headers.get(name)]));

// ---- 1. switch off

test('switch off, nothing sold: every gift route and page answers exactly as before gifts', async () => {
  const off = await startServer();
  try {
    const unknown = await api(off, 'GET', '/api/no-such-route', { id: 'a' });
    for (const [method, path, body] of GIFT_ROUTES) {
      const res = await api(off, method, path, { id: 'a', body });
      assert.equal(res.status, 404, path);
      if (method === 'GET') {
        assert.equal(res.text, unknown.text, path);
        assert.deepEqual(headerView(res), headerView(unknown), path);
      } else {
        assert.equal(res.text, '', `${path}: the app's own 404 for a non-GET`);
      }
    }
    // The admin lookup too, with and without the admin key (SEC1-4).
    for (const admin of [false, true]) {
      const res = await api(off, 'POST', '/api/admin/gifts/lookup', { admin, body: { paymentIntent: 'pi_0123456789abcdef' } });
      assert.deepEqual([res.status, res.text], [404, ''], `admin lookup, admin key ${admin}`);
    }
    const config = await api(off, 'GET', '/api/billing/config');
    assert.equal('gifts' in config.body, false);
    const me = await api(off, 'GET', '/api/billing/me', { id: 'a' });
    assert.equal('gift' in me.body, false);
    assert.equal('source' in me.body, false);
    const robots = await api(off, 'GET', '/robots.txt');
    assert.equal(robots.text.includes('/gift'), false);
    const plain = await api(off, 'GET', '/no-such-page');
    for (const page of PAGES) {
      const res = await api(off, 'GET', page);
      assert.equal(res.headers.get('x-robots-tag'), plain.headers.get('x-robots-tag'), page);
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', page);
      assert.equal(res.text, plain.text, `${page}: the default shell`);
    }

    const beforeDir = snapshotBeforeGifts();
    if (!beforeDir) {
      console.log(`# before-gifts comparison skipped (ref "${COMPARE_REF}" not readable)`);
      return;
    }
    const before = await startServer({}, { cwd: beforeDir });
    try {
      const compare = async (method, path, options = {}) => {
        const [a, b] = await Promise.all([api(off, method, path, options), api(before, method, path, options)]);
        assert.equal(a.status, b.status, `${method} ${path}`);
        assert.equal(a.text, b.text, `${method} ${path}`);
        assert.deepEqual(headerView(a), headerView(b), `${method} ${path}`);
      };
      await compare('GET', '/api/billing/config');
      await compare('GET', '/api/billing/me', { id: 'a' });
      await compare('GET', '/api/admin/billing', { admin: true });
      await compare('GET', '/robots.txt');
      for (const [method, path, body] of GIFT_ROUTES) await compare(method, path, { id: 'a', body });
      for (const admin of [false, true]) await compare('POST', '/api/admin/gifts/lookup', { admin, body: { paymentIntent: 'pi_0123456789abcdef' } });
      for (const page of PAGES) await compare('GET', page);
    } finally {
      await before.stop();
    }
  } finally {
    await off.stop();
  }
});

// ---- 2, 6. switch on: preview, unwrap, entitlement, headers

test('switch on: preview shows the note to anyone, unwrapping needs an account and pushes the pass to open rooms', async () => {
  let gift;
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' }, {
    seed: (dir) => { [gift] = seedGifts(dir, [{ note: { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' } }]); },
  });
  try {
    const config = (await api(on, 'GET', '/api/billing/config')).body.gifts;
    assert.deepEqual(config, { enabled: true, redeemOnly: false, purchases: false, tax: false, plans: [] }, 'no Stripe, so nothing on sale');
    const preview = await api(on, 'POST', '/api/gifts/preview', { body: { code: formatGiftCode(gift.code) } });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.body.note, { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' });
    assert.equal(preview.headers.get('cache-control'), 'private, no-store');
    assert.equal((await api(on, 'POST', '/api/gifts/redeem', { body: { code: gift.code, adultConfirmed: true, termsVersion: TERMS } })).status, 401);

    const room = `GF${Date.now().toString(36).slice(-5).toUpperCase()}`;
    const owner = await enter(on, room, 'maya');
    assert.equal(owner.connected.isOwner, true);
    assert.equal(owner.connected.adFree, false);
    const pushed = owner.waitFor((m) => m.type === 'billing_entitlement' && m.adFree === true && m.familyRoom === true, { timeoutMs: 5000 });
    const out = await redeem(on, 'maya', gift.code);
    assert.equal(out.status, 200, out.text);
    assert.equal(out.body.gift.state, 'running');
    await pushed;
    const me = (await api(on, 'GET', '/api/billing/me', { id: 'maya' })).body;
    assert.equal(me.active, true);
    assert.equal(me.source, 'gift');
    assert.equal(me.gift.state, 'running');
    assert.equal(me.aiColoringPaid, true);
    const guest = await enter(on, room, 'cousin');
    assert.equal(guest.connected.adFree, true, 'guests in the holder\'s private room are ad-free too');

    // Headers and the shell while live (6).
    for (const page of PAGES) {
      const res = await api(on, 'GET', page);
      assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', page);
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer', page);
    }
    assert.match((await api(on, 'GET', '/robots.txt')).text, /\nDisallow: \/gift\n/);
    if (existsSync(join(ROOT, 'dist', 'index.html'))) {
      const shell = (await api(on, 'GET', '/gift')).text;
      assert.match(shell, /<title[^>]*>You’ve been sent a Drawesome gift 🎁<\/title>/);
      assert.equal(/data-seo="(?:og:url|canonical)"/.test(shell), false, 'no og:url or canonical: an unfurler keeps the link it was given');
      assert.match((await api(on, 'GET', '/gift/buy')).text, /<title[^>]*>Give Jam Pass as a gift: Drawesome<\/title>/);
      assert.match((await api(on, 'GET', '/gifts/gft_0123456789abcdef0123')).text, /<title[^>]*>You’ve been sent a Drawesome gift 🎁<\/title>/);
    } else {
      console.log('# dist/ missing: shell title checks skipped (run npm run build)');
    }
  } finally {
    await on.stop();
  }
});

// ---- 3. race

test('race: 20 parallel unwraps of one code from two accounts, exactly one wins and the months are added once', async () => {
  let gift;
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' }, { seed: (dir) => { [gift] = seedGifts(dir, [{ plan: 'month' }]); } });
  try {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => redeem(on, i % 2 ? 'racer_b' : 'racer_a', gift.code)));
    const winners = results.filter((r) => r.status === 200 && r.body.already === false);
    assert.equal(winners.length, 1, results.map((r) => `${r.status} ${r.text}`).join('\n'));
    const winner = results.indexOf(winners[0]) % 2 ? 'racer_b' : 'racer_a';
    for (const [i, r] of results.entries()) {
      const account = i % 2 ? 'racer_b' : 'racer_a';
      if (r === winners[0]) continue;
      if (account === winner) assert.deepEqual([r.status, r.body.already], [200, true], 'the winner hears "already"');
      else assert.deepEqual([r.status, r.body.error], [409, 'gift_already_redeemed'], account);
    }
    const file = JSON.parse(readFileSync(join(on.dataDir, '.gift-pass.json'), 'utf8'));
    const row = file.gifts[gift.id];
    assert.equal(row.recipient, winner);
    assert.equal(Object.keys(file.holders).length, 1);
    assert.equal(file.holders[row.recipient].gifts, 1);
    assert.equal(file.holders[row.recipient].runningMonths, 1);
  } finally {
    await on.stop();
  }
});

// ---- 4. lockout

test('lockout: 10 bad codes lock an IP (even for a valid code), other IPs still work; 5 failures lock an account; IPv6 counts by /64', async () => {
  let gifts;
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' }, { seed: (dir) => { gifts = seedGifts(dir, [{}, {}, {}]); } });
  try {
    for (let i = 0; i < 10; i += 1) {
      const res = await api(on, 'POST', '/api/gifts/preview', { ip: '203.0.113.7', body: { code: i % 2 ? 'NOPE' : '2'.repeat(20) } });
      assert.equal(res.status, i % 2 ? 400 : 404);
    }
    const locked = await api(on, 'POST', '/api/gifts/preview', { ip: '203.0.113.7', body: { code: gifts[0].code } });
    assert.equal(locked.status, 423);
    assert.equal(locked.body.error, 'too_many_attempts');
    assert.ok(locked.body.retryAfterSec > 800 && locked.body.retryAfterSec <= 900);
    assert.equal((await redeem(on, 'victim', gifts[0].code, { ip: '203.0.113.7' })).status, 423);
    assert.equal((await redeem(on, 'other', gifts[0].code, { ip: '198.51.100.20' })).status, 200, 'another account on another IP');

    for (let i = 0; i < 5; i += 1) {
      assert.equal((await redeem(on, 'guesser', '3'.repeat(20), { ip: `192.0.2.${10 + i}` })).status, 404);
    }
    const accountLocked = await redeem(on, 'guesser', gifts[1].code, { ip: '192.0.2.99' });
    assert.equal(accountLocked.status, 423, 'the account is locked whatever the IP');
    assert.equal((await redeem(on, 'fresh', gifts[1].code, { ip: '192.0.2.98' })).status, 200);

    // IPv6 counts by the /64: stepping through addresses inside one network never starts the count again (SEC1-3).
    for (let i = 0; i < 10; i += 1) {
      const res = await api(on, 'POST', '/api/gifts/preview', { ip: `2001:db8:7:9::${(i + 1).toString(16)}`, body: { code: '4'.repeat(20) } });
      assert.equal(res.status, 404);
    }
    const sameNetwork = await api(on, 'POST', '/api/gifts/preview', { ip: '2001:db8:7:9:abcd:ef01:2345:6789', body: { code: gifts[2].code } });
    assert.equal(sameNetwork.status, 423, 'another address in the same /64 is locked too');
    const nextNetwork = await api(on, 'POST', '/api/gifts/preview', { ip: '2001:db8:7:a::1', body: { code: gifts[2].code } });
    assert.equal(nextNetwork.status, 200, 'the next /64 is not');
  } finally {
    await on.stop();
  }
});

// ---- 5. deletion cascade

test('account deletion: the buyer\'s codes keep working without the buyer\'s data; the recipient loses gift time; a failed write is retried', async () => {
  let gifts;
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' }, {
    seed: (dir) => { gifts = seedGifts(dir, [{ buyer: 'grandma', note: { to: 'Maya', from: 'Grandma Jo', message: 'Love you' } }, { buyer: 'grandma', plan: 'month' }]); },
  });
  const file = () => JSON.parse(readFileSync(join(on.dataDir, '.gift-pass.json'), 'utf8'));
  try {
    assert.equal((await api(on, 'GET', '/api/gifts/mine', { id: 'grandma' })).body.gifts.length, 2);
    assert.equal((await redeem(on, 'leo', gifts[1].code)).status, 200);
    const erased = await api(on, 'POST', '/api/account/scrub-chat', { id: 'grandma', body: {} });
    assert.equal(erased.status, 200, erased.text);
    const row = file().gifts[gifts[0].id];
    assert.equal(row.buyer, null);
    assert.equal(row.note, null);
    assert.equal(row.codeBox, null);
    assert.equal(row.codeHash, giftCodeHash(gifts[0].code));
    assert.equal((await api(on, 'POST', '/api/gifts/preview', { body: { code: gifts[0].code } })).body.note, null);
    assert.equal((await redeem(on, 'maya', gifts[0].code)).status, 200, 'still unwraps for whoever holds it');

    // Recipient deletion with a failing write: 503, then a retry succeeds.
    const path = join(on.dataDir, '.gift-pass.json');
    const saved = readFileSync(path);
    rmSync(path);
    mkdirSync(path);
    writeFileSync(join(path, 'block'), 'x');
    const failed = await api(on, 'POST', '/api/account/scrub-chat', { id: 'maya', body: {} });
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error, 'gifts_erasure_failed');
    rmSync(path, { recursive: true, force: true });
    writeFileSync(path, saved, { mode: 0o600 });
    const retried = await api(on, 'POST', '/api/account/scrub-chat', { id: 'maya', body: {} });
    assert.equal(retried.status, 200, retried.text);
    assert.equal(file().holders.maya, undefined);
    assert.equal(file().gifts[gifts[0].id].recipient, null);
    const me = (await api(on, 'GET', '/api/billing/me', { id: 'maya' })).body;
    assert.equal('gift' in me, false);
    assert.equal(me.active, false);
  } finally {
    await on.stop();
  }
});

// ---- 8. gift time ends on time

test('gift time ending: an open room hears adFree false right after the gift runs out, with no Stripe involved', async () => {
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' }, {
    seed: (dir) => {
      const [gift] = seedGifts(dir, [{ plan: 'month' }]);
      const path = join(dir, '.gift-pass.json');
      const data = JSON.parse(readFileSync(path, 'utf8'));
      const at = Date.now();
      data.gifts[gift.id].status = 'redeemed';
      data.gifts[gift.id].recipient = 'ending';
      data.gifts[gift.id].codeBox = null;
      data.holders.ending = { runningFrom: at - 1000, runningMonths: 0, runningExtraMs: 9000, runningUntil: at + 8000, savedMonths: 0, savedMs: 0,
        savedSince: 0, allLive: true, gifts: 1, endedAt: 0, termsVersion: TERMS, adultConfirmedAt: at - DAY, updatedAt: at };
      writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    },
  });
  try {
    const room = `GE${Date.now().toString(36).slice(-5).toUpperCase()}`;
    const owner = await enter(on, room, 'ending');
    assert.equal(owner.connected.adFree, true);
    const ended = await owner.waitFor((m) => m.type === 'billing_entitlement' && m.adFree === false, { timeoutMs: 15000 });
    assert.equal(ended.familyRoom, false);
    const me = (await api(on, 'GET', '/api/billing/me', { id: 'ending' })).body;
    assert.equal(me.active, false);
    assert.equal(me.gift.state, 'ended');
  } finally {
    await on.stop();
  }
});

// ---- 9. redeem-only

test('redeem-only: switched off with a sold code waiting, unwrapping works and buying is gone; after the last unwrap it is off again', async () => {
  let gift;
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-gift-'));
  [gift] = seedGifts(dir, [{ buyer: 'giver' }]);
  const off = await startServer({}, { dataDir: dir });
  try {
    assert.deepEqual((await api(off, 'GET', '/api/billing/config')).body.gifts, { enabled: true, redeemOnly: true, purchases: false, tax: false, plans: [] });
    assert.equal((await api(off, 'POST', '/api/gifts/checkout', { id: 'giver', body: { plan: 'year', adultConfirmed: true, termsVersion: TERMS } })).status, 404);
    assert.equal((await api(off, 'GET', '/api/gifts/mine', { id: 'giver' })).body.gifts.length, 1);
    assert.equal((await api(off, 'GET', `/api/gifts/mine/${gift.id}`, { id: 'giver' })).body.code, formatGiftCode(gift.code));
    assert.equal((await api(off, 'POST', '/api/gifts/preview', { body: { code: gift.code } })).body.status, 'unredeemed');
    assert.match((await api(off, 'GET', '/robots.txt')).text, /Disallow: \/gift/);
    assert.equal((await redeem(off, 'lucky', gift.code)).status, 200);
    // Nothing waits any more: every gift route is gone, robots.txt and config are as before.
    for (const [method, path, body] of GIFT_ROUTES) assert.equal((await api(off, method, path, { id: 'giver', body })).status, 404, path);
    const plain = await startServer();
    try {
      assert.equal((await api(off, 'GET', '/robots.txt')).text, (await api(plain, 'GET', '/robots.txt')).text);
      assert.equal((await api(off, 'GET', '/api/billing/config')).text, (await api(plain, 'GET', '/api/billing/config')).text);
    } finally {
      await plain.stop();
    }
    // Unwrapped time is honored whatever the switch says.
    assert.equal((await api(off, 'GET', '/api/billing/me', { id: 'lucky' })).body.source, 'gift');
  } finally {
    await off.stop();
  }
});

// ---- 10. public chat

async function chatLineSeen(server, room, text, tokens = []) {
  const speaker = new SimClient(server.wsBase, { room, name: 'speaker', token: tokens[0] });
  const listener = new SimClient(server.wsBase, { room, name: 'listener', token: tokens[1] });
  try {
    await speaker.connect();
    await listener.connect();
    speaker.sendChat(text);
    const got = await listener.waitFor((m) => m.type === 'chat' && !m.system && /^a present /.test(String(m.message || '')), { label: `chat in ${room}`, timeoutMs: 6000 });
    return String(got.message);
  } finally {
    await Promise.all([speaker.close(), listener.close()]);
  }
}

test('public chat: while gifts are live a gift code is starred out in public rooms, kept in private rooms; off, both as today', async () => {
  const line = 'a present 89BB-HKMD-VDQ8-829T-97Q2';
  const on = await startServer({ GIFT_PASS_ENABLED: 'true' });
  try {
    assert.equal(await chatLineSeen(on, 'MAIN', line), 'a present ****-****-****-****-****');
    // Other punctuation or words between the groups make no difference (SEC1-1).
    for (const [typed, seen] of [['a present 89BB/HKMD/VDQ8/829T/97Q2', 'a present ****/****/****/****/****'],
      ['a present 89BB, HKMD, VDQ8, 829T, 97Q2', 'a present ****, ****, ****, ****, ****'],
      ['a present 89BB then HKMD then VDQ8 then 829T then 97Q2', 'a present **** then **** then **** then **** then ****']]) {
      assert.equal(await chatLineSeen(on, 'MAIN', typed), seen, typed);
    }
    assert.equal(await chatLineSeen(on, `GP${Date.now().toString(36).slice(-5).toUpperCase()}`, line, ['tok_mum', 'tok_kid']), line);
  } finally {
    await on.stop();
  }
  const off = await startServer();
  try {
    assert.equal(await chatLineSeen(off, 'MAIN', line), line);
  } finally {
    await off.stop();
  }
});
