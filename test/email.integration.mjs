/* eslint-env node */
// Email against a real server.js (docs/specs/email.md 9.2): a mock PocketBase (accounts, with `created` and the
// sign-in links) and a mock Resend, both on 127.0.0.1. Covers the off path, admin auth, the welcome email (once,
// never a backlog, never unverified, across a restart), the limits, the /admin composer and test send, delivery
// status, and the account-deletion wipe.
//
//   node --test test/email.integration.mjs
//
// Ports 9580-9587 (EMAIL_TEST_PORT_BASE moves them). Every server keeps its data in a scratch folder under the OS
// temp folder and runs with NODE_ENV=test, the only mode in which RESEND_API_URL is honoured; the real Resend API
// is never called, and every other paid or outside service is switched off.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PORT = Number(process.env.EMAIL_TEST_PORT_BASE) || 9580;
const PB_PORT = BASE_PORT + 6;
const RESEND_PORT = BASE_PORT + 7;
const ADMIN_KEY = 'email-integration-admin-key';
const RESEND_KEY = 're_integration_not_a_real_key';
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const pbDate = (t) => new Date(t).toISOString().replace('T', ' ');

// ---- Mock PocketBase: tokens "tok_<id>" or "tok_<id>.<n>" (a fresh token for the same account) ---------------
function startMockPocketbase() {
  const created = new Map();
  const server = http.createServer((req, res) => {
    const token = String(req.headers.authorization || '');
    const m = /^tok_([A-Za-z0-9_-]{1,40})(?:\.\d+)?$/.exec(token);
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh') {
      if (!m) return send(400, { code: 400, message: 'Failed to authenticate.' });
      const id = m[1];
      if (!created.has(id)) created.set(id, Date.now());
      return send(200, {
        token: `refreshed_${id}`,
        record: { id, name: `Grown-up ${id}`, username: `grownup_${id}`, email: `${id}@example.test`, verified: !id.startsWith('unv'), created: pbDate(created.get(id)) },
      });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/collections/_externalAuths/records')) {
      if (!m) return send(401, { message: 'no' });
      const providers = m[1].startsWith('pw') ? [] : [{ provider: 'google' }];
      return send(200, { page: 1, perPage: 20, totalItems: providers.length, items: providers });
    }
    return send(404, { error: 'not found' });
  });
  return new Promise((done) => server.listen(PB_PORT, '127.0.0.1', () => done({
    url: `http://127.0.0.1:${PB_PORT}`,
    setCreated: (id, at) => created.set(id, at),
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }),
  })));
}

// ---- Mock Resend: POST /emails (idempotent by key, 409 for a key reused with another body), GET /emails/:id ----
function startMockResend() {
  const sends = [];
  const byKey = new Map();
  const bodyByKey = new Map();
  const conflicts = [];
  const failTo = new Set();
  let restricted = false;
  let gets = 0;
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${RESEND_KEY}`) return send(401, { statusCode: 401, name: 'missing_api_key', message: 'Missing API key' });
    if (req.method === 'POST' && req.url === '/emails') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      const key = req.headers['idempotency-key'];
      if (key && bodyByKey.has(key) && bodyByKey.get(key) !== raw) {
        conflicts.push(key);
        return send(409, { statusCode: 409, name: 'invalid_idempotent_request', message: 'Same idempotency key used with a different request payload.' });
      }
      if (key) bodyByKey.set(key, raw);
      if (key && byKey.has(key)) return send(200, { id: byKey.get(key) });
      if (failTo.has(body.to[0])) return send(422, { statusCode: 422, name: 'validation_error', message: 'The recipient was refused.' });
      const id = `rs_${sends.length + 1}`;
      sends.push({ id, key, body, headers: req.headers });
      if (key) byKey.set(key, id);
      return send(200, { id });
    }
    const got = /^\/emails\/([^/?]+)$/.exec(req.url);
    if (req.method === 'GET' && got) {
      gets += 1;
      if (restricted) return send(401, { statusCode: 401, name: 'restricted_api_key', message: 'This API key is restricted to only send emails' });
      return send(200, { object: 'email', id: got[1], last_event: 'delivered' });
    }
    return send(404, { name: 'not_found' });
  });
  return new Promise((done) => server.listen(RESEND_PORT, '127.0.0.1', () => done({
    url: `http://127.0.0.1:${RESEND_PORT}`,
    sends,
    conflicts,
    failTo,
    setRestricted: (value) => { restricted = value; },
    gets: () => gets,
    to: (address) => sends.filter((s) => s.body.to[0] === address),
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); }),
  })));
}

let pb;
let resend;
let portSeq = 0;
const running = [];
before(async () => {
  pb = await startMockPocketbase();
  resend = await startMockResend();
});
after(async () => {
  for (const server of running) await server.stop().catch(() => {});
  await pb?.close();
  await resend?.close();
});

// server.js with a minimal environment (nothing inherited but PATH), on the next port of the range.
async function boot(env = {}, { dataDir } = {}) {
  const dir = dataDir || mkdtempSync(join(tmpdir(), 'email-int-'));
  const port = BASE_PORT + (portSeq++ % 6);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: dir, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dir, ADMIN_KEY, AUTO_CLOSE: 'off', ROOM_BOTS: 'off', PB_URL: pb.url, POCKETBASE_URL: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_GATE_ENABLED: '', CONTACT_EMAIL: 'team@example.test',
      EMAIL_ENABLED: 'true', RESEND_API_KEY: RESEND_KEY, RESEND_API_URL: resend.url,
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output.slice(-2000)}`);
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline) throw new Error(`server did not start:\n${output.slice(-2000)}`);
    await sleep(80);
  }
  const server = {
    base, dataDir: dir, output: () => output,
    async stop({ keep = false } = {}) {
      if (child.exitCode === null && !child.signalCode) {
        const gone = new Promise((done) => child.once('exit', done));
        child.kill('SIGTERM');
        await Promise.race([gone, sleep(10_000)]);
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }
      if (!keep) rmSync(dir, { recursive: true, force: true });
    },
  };
  running.push(server);
  return server;
}

async function call(server, path, { method = 'GET', body, admin = false, key = ADMIN_KEY, token } = {}) {
  const res = await fetch(server.base + path, {
    method,
    cache: 'no-store',
    headers: {
      ...(admin ? { 'x-admin-key': key } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, body: json, text };
}
const signIn = async (server, token) => {
  const r = await call(server, '/api/me/boards', { token });
  assert.equal(r.status, 200, r.text);
};
async function until(check, label, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(40);
  }
  throw new Error(`timed out: ${label}`);
}
let idSeq = 0;
const requestId = () => `req-${Date.now().toString(36)}-${(idSeq += 1)}`;

test('email off: nothing is sent or recorded, the card says why, the preview still works', async () => {
  const server = await boot({ EMAIL_ENABLED: '' });
  const before = resend.sends.length;
  await signIn(server, 'tok_offnew1');
  await sleep(600);
  assert.equal(resend.sends.length, before);
  assert.equal(existsSync(join(server.dataDir, 'email')), false);
  const status = await call(server, '/api/admin/email', { admin: true });
  assert.equal(status.status, 200);
  assert.deepEqual([status.body.enabled, status.body.reason], [false, 'switched_off']);
  const t = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId() } });
  assert.deepEqual([t.status, t.body.error], [503, 'email_disabled']);
  const s = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { requestId: requestId(), confirm: true, to: 'a@example.test', subject: 'Hi', body: 'Hello' } });
  assert.deepEqual([s.status, s.body.error], [503, 'email_disabled']);
  const p = await call(server, '/api/admin/email/preview', { admin: true, method: 'POST', body: { to: 'a@example.test', subject: 'Hi', body: 'Hello' } });
  assert.equal(p.status, 200);
  assert.match(p.body.html, /Hello/);
  await server.stop();

  // Switched on without a key: still off, and the log says why. No folder either.
  const keyless = await boot({ RESEND_API_KEY: '' });
  await signIn(keyless, 'tok_offnew2');
  await sleep(400);
  assert.equal(resend.sends.length, before);
  assert.equal((await call(keyless, '/api/admin/email', { admin: true })).body.reason, 'missing_key');
  assert.match(keyless.output(), /EMAIL_ENABLED is set but email stays off: missing_key/);
  assert.equal(existsSync(join(keyless.dataDir, 'email')), false);
  await keyless.stop();
});

test('admin email routes need the admin key', async () => {
  const server = await boot();
  const routes = [['GET', '/api/admin/email'], ['GET', '/api/admin/email/accounts?q=a'], ['POST', '/api/admin/email/preview', { to: 'a@example.test', subject: 's', body: 'b' }],
    ['POST', '/api/admin/email/send', { requestId: requestId(), confirm: true, to: 'a@example.test', subject: 's', body: 'b' }],
    ['POST', '/api/admin/email/test', { requestId: requestId() }], ['POST', '/api/admin/email/refresh-status']];
  const before = resend.sends.length;
  for (const [method, path, body] of routes) {
    for (const opts of [{}, { admin: true, key: 'wrong-key' }, { token: 'tok_someone1' }]) {
      const r = await call(server, path, { method, body, ...opts });
      assert.equal(r.status, 401, `${method} ${path} ${JSON.stringify(opts)}`);
    }
  }
  assert.equal(resend.sends.length, before);
  await server.stop();
});

test('welcome: once per new account, never a backlog or an unverified address, and not again after a restart', async () => {
  const bootAt = Date.now();
  pb.setCreated('oldacct1', bootAt - 3 * 24 * 3600_000);
  pb.setCreated('beforeon1', bootAt - 60_000);
  const server = await boot();
  await signIn(server, 'tok_oldacct1');
  await signIn(server, 'tok_beforeon1');
  await signIn(server, 'tok_unvnew1');
  await signIn(server, 'tok_welcome1');
  await signIn(server, 'tok_pwwelcome1');
  await until(() => resend.to('welcome1@example.test').length === 1 && resend.to('pwwelcome1@example.test').length === 1, 'two welcome emails');
  await sleep(500);
  for (const address of ['oldacct1@example.test', 'beforeon1@example.test', 'unvnew1@example.test']) assert.equal(resend.to(address).length, 0, address);
  const [mail] = resend.to('welcome1@example.test');
  assert.equal(mail.key, 'welcome-welcome1-0');
  assert.equal(mail.body.from, 'Drawesome <hello@drawesome.art>');
  assert.equal(mail.body.reply_to, 'team@example.test');
  assert.match(mail.body.subject, /^Welcome to Drawesome, Grown-up welcome1!/);
  assert.match(mail.body.html, /Signed in with/);
  assert.match(mail.body.html, />Google</);
  assert.match(mail.body.text, /Email: welcome1@example\.test/);
  assert.match(resend.to('pwwelcome1@example.test')[0].body.html, /Email and password/);
  // The same account again with a fresh token (a new verification), then after a restart.
  await signIn(server, 'tok_welcome1.2');
  await sleep(500);
  assert.equal(resend.to('welcome1@example.test').length, 1);
  await server.stop({ keep: true });
  const again = await boot({}, { dataDir: server.dataDir });
  await signIn(again, 'tok_welcome1.3');
  await sleep(600);
  assert.equal(resend.to('welcome1@example.test').length, 1);
  const status = (await call(again, '/api/admin/email', { admin: true })).body;
  assert.equal(status.today.welcome, 2);
  assert.equal(status.welcome.on, true);
  assert.ok(status.welcome.since <= bootAt + 5000 && status.welcome.since >= bootAt - 5000, 'the first switch-on time is kept');
  const log = readFileSync(join(again.dataDir, 'email', 'log.json'), 'utf8');
  assert.equal(log.includes(RESEND_KEY), false, 'the key is never written');
  await again.stop();
});

test('limits: admin and test sends pause first, welcome emails stop at the hard stop', async () => {
  // A daily limit of 4: admin and test pause at 2, welcome stops at 3.
  const server = await boot({ EMAIL_DAILY_LIMIT: '4' });
  const before = resend.sends.length;
  for (let i = 0; i < 2; i += 1) {
    const r = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId() } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.send.to, 'team@example.test');
  }
  const third = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId() } });
  assert.deepEqual([third.status, third.body.error, third.body.reason], [429, 'over_limit', 'daily_limit']);
  const admin = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { requestId: requestId(), confirm: true, to: 'x@example.test', subject: 'Hi', body: 'Hello' } });
  assert.deepEqual([admin.status, admin.body.reason], [429, 'daily_limit']);
  await signIn(server, 'tok_limitnew1');
  await until(() => resend.to('limitnew1@example.test').length === 1, 'the welcome still goes');
  await signIn(server, 'tok_limitnew2');
  await sleep(600);
  assert.equal(resend.to('limitnew2@example.test').length, 0, 'held back at the hard stop');
  assert.equal(resend.sends.length - before, 3);
  const status = (await call(server, '/api/admin/email', { admin: true })).body;
  assert.deepEqual([status.today.sent, status.today.test, status.today.welcome, status.today.held], [3, 2, 1, 1]);
  assert.deepEqual(status.blocked, { welcome: 'daily_limit', admin: 'daily_limit' });
  assert.deepEqual(status.limits.daily, { limit: 4, stop: 3, adminStop: 2 });
  await server.stop();
});

test('admin composer: preview, confirm, one send per request id, recipient limit, failures and delivery status', async () => {
  const server = await boot();
  await signIn(server, 'tok_palone1');
  await until(() => resend.to('palone1@example.test').length === 1, 'welcome for palone1');
  const found = await call(server, '/api/admin/email/accounts?q=palone', { admin: true });
  assert.equal(found.status, 200);
  assert.equal(found.body.accounts.length, 1);
  assert.deepEqual([found.body.accounts[0].id, found.body.accounts[0].email, found.body.accounts[0].welcomed], ['palone1', 'palone1@example.test', 'sent']);

  const draft = { profileId: 'palone1', subject: 'Your <b>room</b> is featured', body: 'Hi <there>,\n\nSee https://drawesome.art/events soon.' };
  const preview = await call(server, '/api/admin/email/preview', { admin: true, method: 'POST', body: draft });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.to, 'palone1@example.test');
  assert.match(preview.body.html, /Your &lt;b&gt;room&lt;\/b&gt; is featured/);
  assert.match(preview.body.html, /Hi &lt;there&gt;,/);
  assert.match(preview.body.html, /href="https:\/\/drawesome\.art\/events"/);
  const before = resend.sends.length;
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, requestId: requestId() } })).body.error, 'confirm_required');
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, confirm: true } })).body.error, 'invalid_request_id');
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { to: 'not-an-address', subject: 's', body: 'b', confirm: true, requestId: requestId() } })).body.error, 'invalid_to');
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, body: 'x'.repeat(5001), confirm: true, requestId: requestId() } })).body.error, 'invalid_body');
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, profileId: 'nobody99', confirm: true, requestId: requestId() } })).body.error, 'unknown_account');
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, profileId: '__proto__', confirm: true, requestId: requestId() } })).body.error, 'unknown_account');
  assert.equal((await call(server, '/api/admin/email/preview', { admin: true, method: 'POST', body: { ...draft, profileId: 'constructor' } })).body.error, 'unknown_account');
  assert.equal(resend.sends.length, before);

  const id = requestId();
  const sent = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, confirm: true, requestId: id } });
  assert.equal(sent.status, 200, sent.text);
  assert.equal(sent.body.send.kind, 'admin');
  assert.equal(resend.sends.length, before + 1);
  const mail = resend.sends.at(-1);
  assert.match(mail.key, new RegExp(`^admin-${id}-[0-9a-f]{16}$`), 'the key carries the request id and what it stands for');
  assert.equal(mail.body.subject, 'Your <b>room</b> is featured', 'the subject header is plain text');
  assert.deepEqual(mail.body.tags, [{ name: 'kind', value: 'admin' }]);
  const repeat = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, confirm: true, requestId: id } });
  assert.deepEqual([repeat.status, repeat.body.duplicate], [200, true]);
  assert.equal(resend.sends.length, before + 1, 'the same request id never sends twice');
  // The same request id for another person or other words is a different email: refused, nothing sent.
  for (const changed of [{ profileId: undefined, to: 'someone-else@example.test' }, { subject: 'Another subject' }]) {
    const r = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { ...draft, ...changed, confirm: true, requestId: id } });
    assert.deepEqual([r.status, r.body.error], [409, 'request_changed'], JSON.stringify(changed));
  }
  assert.equal(resend.sends.length, before + 1);

  // Three a day to one address: two more typed, then the fourth is refused.
  for (let i = 0; i < 2; i += 1) {
    const r = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { to: 'PalOne1@example.test', subject: `Note ${i}`, body: 'Hello', confirm: true, requestId: requestId() } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.send.profileId, 'palone1', 'a typed address that belongs to an account is tied to it');
  }
  const fourth = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { to: 'palone1@example.test', subject: 'Again', body: 'Hello', confirm: true, requestId: requestId() } });
  assert.deepEqual([fourth.status, fourth.body.error], [429, 'rate_limited_recipient']);

  // A refused send is logged as a failure.
  resend.failTo.add('bounce@example.test');
  const bounceId = requestId();
  const bounce = { to: 'bounce@example.test', subject: 'Hi', body: 'Hello', confirm: true, requestId: bounceId };
  const failed = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: bounce });
  assert.deepEqual([failed.status, failed.body.error, failed.body.reason], [502, 'send_failed', 'validation_error']);
  // Pressing Send again tries again, under a new key after a definite refusal; once sent, it stays sent.
  resend.failTo.delete('bounce@example.test');
  const retried = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: bounce });
  assert.equal(retried.status, 200, retried.text);
  assert.match(resend.sends.at(-1).key, new RegExp(`^admin-${bounceId}-[0-9a-f]{16}-1$`));
  const sentBefore = resend.sends.length;
  assert.equal((await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: bounce })).body.duplicate, true);
  assert.equal(resend.sends.length, sentBefore);
  // Three refused tries of one request id, then it stops (the attempt count is checked before the per-address limit).
  const stuckId = requestId();
  resend.failTo.add('stuck@example.test');
  const stuck = { ...bounce, to: 'stuck@example.test', requestId: stuckId };
  for (let i = 1; i <= 3; i += 1) {
    const r = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: stuck });
    assert.equal(r.status, 502, r.text);
  }
  const fourthTry = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: stuck });
  assert.deepEqual([fourthTry.status, fourthTry.body.error], [429, 'too_many_attempts']);

  // The test send goes to CONTACT_EMAIL, or a typed address.
  const t1Request = requestId();
  const t1 = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: t1Request } });
  assert.equal(t1.body.send.to, 'team@example.test');
  const t2 = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId(), to: 'me@example.test' } });
  assert.equal(t2.body.send.to, 'me@example.test');
  const t3 = await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: t1Request, to: 'me@example.test' } });
  assert.deepEqual([t3.status, t3.body.error], [409, 'request_changed'], 'a test request id belongs to its address');
  assert.match(resend.sends.at(-1).key, /^test-req-/);

  let status = (await call(server, '/api/admin/email', { admin: true })).body;
  assert.deepEqual([status.month.welcome, status.month.admin, status.month.test, status.month.failed], [1, 4, 2, 4]);
  assert.deepEqual(status.failures.map((r) => r.to), ['stuck@example.test', 'stuck@example.test', 'stuck@example.test', 'bounce@example.test']);
  assert.equal(status.month.uncertain, 0, 'definite refusals are not counted as possibly sent');
  assert.deepEqual(resend.conflicts, [], 'no Idempotency-Key ever carried two different emails');
  assert.equal(status.recent[0].to, 'me@example.test', 'the admin sees recipients');

  const refreshed = await call(server, '/api/admin/email/refresh-status', { admin: true, method: 'POST' });
  assert.equal(refreshed.status, 200, refreshed.text);
  status = refreshed.body.status;
  assert.ok(status.recent.filter((r) => r.resendId).every((r) => r.lastEvent === 'delivered'));
  assert.equal(status.statusAccess, 'ok');
  // Cached: a second check right away asks Resend nothing.
  const gets = resend.gets();
  await call(server, '/api/admin/email/refresh-status', { admin: true, method: 'POST' });
  assert.equal(resend.gets(), gets);
  // A sending-only key cannot read status: remembered and reported.
  resend.setRestricted(true);
  await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId() } });
  const restricted = await call(server, '/api/admin/email/refresh-status', { admin: true, method: 'POST' });
  assert.equal(restricted.body.restricted, true);
  assert.equal(restricted.body.status.statusAccess, 'restricted');
  resend.setRestricted(false);
  await server.stop();
});

test('account deletion wipes the email rows and the known account', async () => {
  const server = await boot();
  await signIn(server, 'tok_delme1');
  await until(() => resend.to('delme1@example.test').length === 1, 'welcome for delme1');
  const sent = await call(server, '/api/admin/email/send', { admin: true, method: 'POST', body: { profileId: 'delme1', subject: 'Hello', body: 'A note', confirm: true, requestId: requestId() } });
  assert.equal(sent.status, 200, sent.text);
  await call(server, '/api/admin/email/test', { admin: true, method: 'POST', body: { requestId: requestId(), to: 'keepme@example.test' } });
  await sleep(2300); // the known-accounts file is written on a short timer
  assert.match(readFileSync(join(server.dataDir, 'email', 'accounts.json'), 'utf8'), /delme1/);

  const wiped = await call(server, '/api/account/scrub-chat', { method: 'POST', token: 'tok_delme1.2' });
  assert.equal(wiped.status, 200, wiped.text);
  assert.equal(wiped.body.ok, true);
  assert.deepEqual(wiped.body.emailScrubbed, { sends: 2, accounts: 1 });
  const status = (await call(server, '/api/admin/email', { admin: true })).body;
  assert.equal(JSON.stringify(status.recent).includes('delme1'), false);
  assert.deepEqual(status.recent.map((r) => r.to), ['keepme@example.test']);
  assert.equal(status.month.sent, 3, 'the counts stay: they name nobody');
  assert.deepEqual((await call(server, '/api/admin/email/accounts?q=delme', { admin: true })).body.accounts, []);
  for (const file of ['log.json', 'accounts.json']) {
    assert.equal(readFileSync(join(server.dataDir, 'email', file), 'utf8').includes('delme1'), false, file);
  }
  // A late verification of the deleted account (its token still works until PocketBase deletes it) records nothing.
  await signIn(server, 'tok_delme1.3');
  await sleep(2300);
  assert.equal(readFileSync(join(server.dataDir, 'email', 'accounts.json'), 'utf8').includes('delme1'), false);
  assert.equal(resend.to('delme1@example.test').length, 2);
  await server.stop();
});
