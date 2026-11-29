/* eslint-env node */
// Unit tests for server/email.js and server/emailTemplates.js (docs/specs/email.md 9.1): the limits and their
// reservation, idempotency keys and retries, the durable log's retention, welcome rules, deletion, and template
// rendering (escaping above all). Resend is a fake fetch here; nothing leaves the process.
//
//   node --test test/email.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

import { createEmail, readEmailConfig, thresholds, parsePocketbaseDate, fromAddress, SEND_CAP } from '../server/email.js';
import { escapeHtml, oneLine, plainTextToHtml, renderAdminEmail, renderTestEmail, renderWelcomeEmail, signInLabel } from '../server/emailTemplates.js';

const KEY = 're_unit_test_key_123456';
const ON = { EMAIL_ENABLED: 'true', RESEND_API_KEY: KEY, NODE_ENV: 'test' };
const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'email-unit-'));
  dirs.push(dir);
  return dir;
}
const quiet = { log() {}, error() {}, warn() {} };
const T0 = Date.parse('2026-11-29T12:00:00Z');

// A fake Resend: answers from `script` (a function of the call) or 200 { id }.
function fakeResend(script = () => null) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    const scripted = await script(call, calls.length);
    if (scripted instanceof Error) throw scripted;
    const { status = 200, json = { id: `rs_${calls.length}` }, headers = {} } = scripted || {};
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json', ...headers } });
  };
  return { calls, fetchImpl, posts: () => calls.filter((c) => c.method === 'POST') };
}

function make({ env = {}, clock, resend = fakeResend(), dataDir = scratch(), ...rest } = {}) {
  const time = clock || { t: T0 };
  const email = createEmail({
    dataDir, env: { ...ON, ...env }, now: () => time.t, fetchImpl: resend.fetchImpl, log: quiet, wait: async () => {},
    accountsConfigured: true, ...rest,
  });
  return { email, resend, dataDir, time };
}
const pbDate = (t) => new Date(t).toISOString().replace('T', ' ');
const record = (id, created, extra = {}) => ({ id, email: `${id}@example.test`, name: `Grown-up ${id}`, verified: true, created: pbDate(created), ...extra });

test('thresholds: admin pauses at 95 %, welcome stops at 98 %, both before the limit', () => {
  assert.deepEqual(thresholds(100), { limit: 100, stop: 98, adminStop: 95 });
  assert.deepEqual(thresholds(3000), { limit: 3000, stop: 2940, adminStop: 2850 });
  const small = thresholds(10);
  assert.ok(small.adminStop < small.stop && small.stop < 10);
});

test('config: off by default, fails closed, the test URL only under NODE_ENV=test, limits from the environment', () => {
  assert.equal(readEmailConfig({}).enabled, false);
  assert.equal(readEmailConfig({}).reason, 'switched_off');
  assert.equal(readEmailConfig({ EMAIL_ENABLED: 'true' }).reason, 'missing_key');
  assert.equal(readEmailConfig({ EMAIL_ENABLED: 'true', RESEND_API_KEY: 're_has space' }).reason, 'bad_key');
  assert.equal(readEmailConfig({ EMAIL_ENABLED: 'true', RESEND_API_KEY: KEY, EMAIL_FROM: 'not an address' }).reason, 'bad_from');
  const on = readEmailConfig({ EMAIL_ENABLED: 'true', RESEND_API_KEY: KEY, CONTACT_EMAIL: 'team@example.test' });
  assert.equal(on.enabled, true);
  assert.equal(on.from, 'Drawesome <hello@drawesome.art>');
  assert.equal(on.replyTo, 'team@example.test');
  assert.equal(on.testAddress, 'team@example.test');
  assert.equal(on.dailyLimit, 100);
  assert.equal(on.monthlyLimit, 3000);
  assert.equal(on.apiUrl, 'https://api.resend.com');
  assert.equal(readEmailConfig({ ...ON, NODE_ENV: 'production', RESEND_API_URL: 'http://127.0.0.1:9' }).apiUrl, 'https://api.resend.com');
  assert.equal(readEmailConfig({ ...ON, RESEND_API_URL: 'http://127.0.0.1:9/' }).apiUrl, 'http://127.0.0.1:9');
  const limits = readEmailConfig({ ...ON, EMAIL_DAILY_LIMIT: '250', EMAIL_MONTHLY_LIMIT: '50000' });
  assert.equal(limits.dailyLimit, 250);
  assert.equal(limits.monthlyLimit, 50000);
  assert.equal(readEmailConfig({ ...ON, EMAIL_DAILY_LIMIT: '-3' }).dailyLimit, 100);
  assert.equal(readEmailConfig({ ...ON, EMAIL_REPLY_TO: 'nope' }).replyToIgnored, true);
  assert.equal(fromAddress('Drawesome <hello@drawesome.art>'), 'hello@drawesome.art');
  assert.equal(fromAddress('hello@drawesome.art'), 'hello@drawesome.art');
  assert.equal(fromAddress('Drawesome <hello@drawesome.art'), '');
});

test('disabled: nothing is sent, nothing is recorded, no folder appears', async () => {
  const resend = fakeResend();
  const dataDir = scratch();
  const email = createEmail({ dataDir, env: {}, fetchImpl: resend.fetchImpl, log: quiet });
  assert.equal(email.enabled, false);
  assert.deepEqual(await email.noteAccount(record('newbie1', Date.now()), 'tok'), { skipped: 'disabled' });
  const sent = await email.deliver({ kind: 'admin', to: 'a@example.test', subject: 's', html: 'h', text: 't', key: 'k' });
  assert.equal(sent.ok, false);
  assert.equal(sent.blocked, true);
  assert.equal(resend.calls.length, 0);
  assert.equal(email.status().enabled, false);
  email.scrub('newbie1', 'newbie1@example.test');
  assert.equal(existsSync(join(dataDir, 'email')), false, 'no folder on a deployment that never switched email on');
});

test('limits: admin sends pause first, welcome keeps the headroom, nothing goes past the hard stop', async () => {
  const { email, resend, time } = make({ env: { EMAIL_DAILY_LIMIT: '10', EMAIL_MONTHLY_LIMIT: '1000' } });
  // limit 10: admin pauses at 8, welcome stops at 9.
  for (let i = 0; i < 8; i += 1) {
    const r = await email.deliver({ kind: 'admin', to: `p${i}@example.test`, subject: 's', html: 'h', text: 't', key: `admin-${i}` });
    assert.equal(r.ok, true, `admin ${i}`);
  }
  const ninth = await email.deliver({ kind: 'admin', to: 'p9@example.test', subject: 's', html: 'h', text: 't', key: 'admin-9' });
  assert.deepEqual([ninth.ok, ninth.error], [false, 'daily_limit']);
  assert.equal(email.blockedReason('test'), 'daily_limit');
  assert.equal(email.blockedReason('welcome'), null);
  time.t += 60_000;
  const welcome = await email.noteAccount(record('fresh1', time.t - 1000), 'tok_fresh1');
  assert.equal(welcome.sent, true);
  assert.equal(email.blockedReason('welcome'), 'daily_limit');
  const held = await email.noteAccount(record('fresh2', time.t - 1000), 'tok_fresh2');
  assert.equal(held.skipped, 'daily_limit');
  assert.equal(resend.posts().length, 9);
  const status = email.status();
  assert.deepEqual([status.today.sent, status.today.admin, status.today.welcome, status.today.held], [9, 8, 1, 1]);
  // The next UTC day starts fresh; the month still counts.
  time.t += 24 * 3600_000;
  assert.equal(email.blockedReason('admin'), null);
  assert.equal(email.status().month.sent, 9);
});

test('limits: the monthly limit stops sending too, and two sends racing for the last slot cannot both go', async () => {
  const { email } = make({ env: { EMAIL_DAILY_LIMIT: '1000', EMAIL_MONTHLY_LIMIT: '40' } });
  // monthly 40: admin pauses at 38, welcome stops at 39.
  for (let i = 0; i < 38; i += 1) {
    assert.equal((await email.deliver({ kind: 'admin', to: `p${i}@example.test`, subject: 's', html: 'h', text: 't', key: `a-${i}` })).ok, true);
  }
  assert.equal(email.blockedReason('admin'), 'monthly_limit');
  assert.equal(email.blockedReason('welcome'), null);
  assert.equal((await email.deliver({ kind: 'welcome', to: 'w@example.test', subject: 's', html: 'h', text: 't', key: 'w-1' })).ok, true);
  assert.equal(email.blockedReason('welcome'), 'monthly_limit');

  let release;
  const gate = new Promise((done) => { release = done; });
  const racing = fakeResend(async () => { await gate; return null; });
  const { email: racer } = make({ env: { EMAIL_DAILY_LIMIT: '1000', EMAIL_MONTHLY_LIMIT: '3' }, resend: racing });
  // monthly 3: admin pauses at 1, so of two admin sends started together exactly one may go.
  const first = racer.deliver({ kind: 'admin', to: 'a@example.test', subject: 's', html: 'h', text: 't', key: 'r1' });
  const second = racer.deliver({ kind: 'admin', to: 'b@example.test', subject: 's', html: 'h', text: 't', key: 'r2' });
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  assert.equal(results.find((r) => !r.ok).error, 'monthly_limit');
  assert.equal(racing.posts().length, 1);
});

test('a quota refusal from Resend stops sending until the next UTC day', async () => {
  const resend = fakeResend((call, n) => (n === 1 ? { status: 429, json: { name: 'daily_quota_exceeded', message: 'quota' } } : null));
  const { email, time } = make({ resend });
  const r = await email.deliver({ kind: 'admin', to: 'a@example.test', subject: 's', html: 'h', text: 't', key: 'q1' });
  assert.deepEqual([r.ok, r.error], [false, 'daily_quota_exceeded']);
  assert.equal(email.blockedReason('welcome'), 'resend_daily_quota');
  assert.equal(resend.posts().length, 1, 'a quota refusal is not retried');
  time.t = Date.parse('2026-11-30T00:00:01Z');
  assert.equal(email.blockedReason('welcome'), null);
});

test('idempotency: one key per logical email, reused on retries, never logged with the API key', async () => {
  const resend = fakeResend((call, n) => (n === 1 ? { status: 500, json: { name: 'application_error', message: `bad ${KEY}` } } : null));
  const { email, dataDir } = make({ resend, env: { CONTACT_EMAIL: 'team@example.test' } });
  const r = await email.deliver({ kind: 'admin', to: 'a@example.test', subject: 'Hi', html: '<p>h</p>', text: 'h', key: 'admin-abc' });
  assert.equal(r.ok, true);
  const posts = resend.posts();
  assert.equal(posts.length, 2, 'a 500 is retried once and then succeeds');
  assert.deepEqual(posts.map((p) => p.headers['Idempotency-Key']), ['admin-abc', 'admin-abc']);
  assert.equal(posts[0].headers.Authorization, `Bearer ${KEY}`);
  assert.deepEqual(posts[0].body.to, ['a@example.test']);
  assert.equal(posts[0].body.reply_to, 'team@example.test');
  assert.deepEqual(posts[0].body.tags, [{ name: 'kind', value: 'admin' }]);
  // A definitive refusal is not retried, and its message is kept without the key.
  const refusing = fakeResend(() => ({ status: 422, json: { name: 'validation_error', message: `The key ${KEY} cannot send to this` } }));
  const { email: second, dataDir: dir2 } = make({ resend: refusing });
  const bad = await second.deliver({ kind: 'admin', to: 'b@example.test', subject: 's', html: 'h', text: 't', key: 'admin-def' });
  assert.deepEqual([bad.ok, bad.error, bad.definitive], [false, 'validation_error', true]);
  assert.equal(refusing.posts().length, 1);
  for (const dir of [dataDir, dir2]) {
    const disk = readFileSync(join(dir, 'email', 'log.json'), 'utf8');
    assert.equal(disk.includes(KEY), false, 'the API key never reaches the disk');
  }
  assert.equal(second.status().recent[0].message.includes(KEY), false);
});

test('welcome: verified, new since email went on, within 48 h, once per account, with retries keyed safely', async () => {
  const providers = [];
  const failing = new Set(['flaky1']);
  const resend = fakeResend((call) => {
    if (call.method === 'POST' && failing.has(call.body.to[0].split('@')[0])) return { status: 422, json: { name: 'validation_error', message: 'nope' } };
    return null;
  });
  const { email, time, dataDir } = make({
    resend,
    signInProviders: async (token, id) => { providers.push([token, id]); return ['google']; },
    boardLimits: () => ({ free: 10, pass: 100 }),
  });
  const enabledAt = time.t;
  time.t += 5 * 60_000;
  assert.deepEqual(await email.noteAccount(record('older1', enabledAt - 60_000), 't'), { skipped: 'before_enabled' });
  assert.deepEqual(await email.noteAccount(record('unv1', time.t, { verified: false }), 't'), { skipped: 'unverified' });
  assert.deepEqual(await email.noteAccount(record('nocreated', time.t, { created: '' }), 't'), { skipped: 'no_created' });
  const sent = await email.noteAccount(record('new1', time.t - 1000), 'tok_new1', { displayName: 'Sam' });
  assert.equal(sent.sent, true);
  assert.deepEqual(providers, [['tok_new1', 'new1']]);
  const post = resend.posts().at(-1);
  assert.equal(post.headers['Idempotency-Key'], 'welcome-new1-0');
  assert.match(post.body.subject, /Welcome to Drawesome, Sam!/);
  assert.match(post.body.html, /Signed in with/);
  assert.match(post.body.html, /up to 10 boards on the free plan \(100 with Jam Pass\)/);
  assert.deepEqual(post.body.tags, [{ name: 'kind', value: 'welcome' }]);
  assert.deepEqual(await email.noteAccount(record('new1', time.t - 1000), 'tok_new1b'), { skipped: 'already' });
  // A new process reading the same log does not send it again.
  const again = createEmail({ dataDir, env: ON, now: () => time.t, fetchImpl: resend.fetchImpl, log: quiet, wait: async () => {} });
  assert.deepEqual(await again.noteAccount(record('new1', time.t - 1000), 'tok_new1c'), { skipped: 'already' });
  // Too old: created two days and a minute ago (and after email went on).
  time.t = enabledAt + 49 * 3600_000;
  assert.deepEqual(await email.noteAccount(record('late1', enabledAt + 30 * 60_000), 't'), { skipped: 'too_old' });
  // A definitive failure: retried after 10 minutes with a NEW key (Resend may have cached the refusal), at most 3 times.
  time.t = enabledAt + 3600_000;
  assert.equal((await email.noteAccount(record('flaky1', time.t - 1000), 't')).failed, 'validation_error');
  assert.deepEqual(await email.noteAccount(record('flaky1', time.t - 1000), 't'), { skipped: 'retry_later' });
  time.t += 11 * 60_000;
  await email.noteAccount(record('flaky1', time.t - 1000), 't');
  time.t += 11 * 60_000;
  await email.noteAccount(record('flaky1', time.t - 1000), 't');
  time.t += 11 * 60_000;
  assert.deepEqual(await email.noteAccount(record('flaky1', time.t - 1000), 't'), { skipped: 'gave_up' });
  const flakyKeys = resend.posts().filter((p) => p.body.to[0].startsWith('flaky1')).map((p) => p.headers['Idempotency-Key']);
  assert.deepEqual(flakyKeys, ['welcome-flaky1-0', 'welcome-flaky1-1', 'welcome-flaky1-2']);
});

test('welcome: a timeout keeps the same key, so a send Resend did make cannot be repeated', async () => {
  let fail = true;
  const resend = fakeResend((call) => (call.method === 'POST' && fail ? new Error('socket hang up') : null));
  const { email, time } = make({ resend });
  time.t += 1000;
  assert.equal((await email.noteAccount(record('slow1', time.t - 500), 't')).failed, 'network_error');
  fail = false;
  time.t += 11 * 60_000;
  assert.equal((await email.noteAccount(record('slow1', time.t - 500), 't')).sent, true);
  assert.deepEqual([...new Set(resend.posts().map((p) => p.headers['Idempotency-Key']))], ['welcome-slow1-0']);
});

test('retention: sends past 90 days or 500 rows, old day buckets, welcome marks and idle accounts are dropped', async () => {
  const { email, time, dataDir } = make({ env: { EMAIL_DAILY_LIMIT: '100000', EMAIL_MONTHLY_LIMIT: '1000000' } });
  const start = time.t;
  for (let i = 0; i < SEND_CAP + 20; i += 1) {
    await email.deliver({ kind: 'test', to: `p${i}@example.test`, subject: `s${i}`, html: 'h', text: 't', key: `t-${i}` });
  }
  let log = JSON.parse(readFileSync(join(dataDir, 'email', 'log.json'), 'utf8'));
  assert.equal(log.sends.length, SEND_CAP);
  assert.equal(log.sends[0].subject, `s${SEND_CAP + 19}`, 'newest first');
  time.t += 1000;
  await email.noteAccount(record('keep1', time.t - 100), 't');
  // 91 days later: every row is past retention; the welcome mark and the account are gone after their windows.
  time.t = start + 91 * 24 * 3600_000;
  await email.deliver({ kind: 'test', to: 'now@example.test', subject: 'now', html: 'h', text: 't', key: 't-now' });
  log = JSON.parse(readFileSync(join(dataDir, 'email', 'log.json'), 'utf8'));
  assert.deepEqual(log.sends.map((r) => r.subject), ['now']);
  assert.deepEqual(log.welcomed, {});
  assert.ok(Object.keys(log.days).length <= 120);
  time.t = start + 200 * 24 * 3600_000;
  const later = createEmail({ dataDir, env: ON, now: () => time.t, fetchImpl: async () => new Response('{}'), log: quiet });
  assert.equal(later.status().accounts, 0, 'an account not seen for 180 days is dropped');
});

test('deletion: scrub removes the account, its welcome mark and every send to it, and keeps the counts', async () => {
  const { email, time, dataDir } = make();
  time.t += 1000;
  await email.noteAccount(record('gone1', time.t - 100), 'tok');
  await email.deliver({ kind: 'admin', to: 'gone1@example.test', subject: 'About your room', html: 'h', text: 't', key: 'a1', profileId: 'gone1' });
  await email.deliver({ kind: 'admin', to: 'GONE1@example.test', subject: 'Typed address', html: 'h', text: 't', key: 'a2' });
  await email.deliver({ kind: 'admin', to: 'stay@example.test', subject: 'Someone else', html: 'h', text: 't', key: 'a3' });
  await new Promise((done) => setTimeout(done, 2100)); // the accounts file is written on a short timer
  assert.match(readFileSync(join(dataDir, 'email', 'accounts.json'), 'utf8'), /gone1@example\.test/);
  const out = email.scrub('gone1', 'gone1@example.test');
  assert.deepEqual(out, { sends: 3, accounts: 1 });
  for (const file of ['log.json', 'accounts.json']) {
    const disk = readFileSync(join(dataDir, 'email', file), 'utf8');
    assert.equal(/gone1/i.test(disk), false, `${file} no longer names the account`);
  }
  const status = email.status();
  assert.equal(status.month.sent, 4, 'counts are numbers with no person in them, and stay');
  assert.deepEqual(status.recent.map((r) => r.to), ['stay@example.test']);
  // The process never records the deleted account again.
  assert.deepEqual(await email.noteAccount(record('gone1', time.t - 100), 'tok'), { skipped: 'deleted' });
  assert.deepEqual(email.findAccounts('gone'), []);
});

test('an unreadable log stops sending and makes deletion fail so it is retried', async () => {
  const dataDir = scratch();
  mkdirSync(join(dataDir, 'email'), { recursive: true });
  writeFileSync(join(dataDir, 'email', 'log.json'), '{ not json');
  const resend = fakeResend();
  const { email } = make({ dataDir, resend });
  assert.equal(email.blockedReason('welcome'), 'log_unreadable');
  assert.equal(email.status().storage, 'unreadable');
  assert.equal(email.status().enabled, false);
  const r = await email.deliver({ kind: 'admin', to: 'a@example.test', subject: 's', html: 'h', text: 't', key: 'x' });
  assert.equal(r.ok, false);
  assert.equal(resend.calls.length, 0);
  assert.throws(() => email.scrub('someone', 'someone@example.test'));
});

test('ids that name the prototype are never used as keys', async () => {
  const { email, time } = make();
  time.t += 1000;
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.deepEqual(await email.noteAccount(record(id, time.t - 100), 't'), { skipped: 'no_id' });
  }
  assert.deepEqual(email.findAccounts(''), []);
  assert.equal({}.email, undefined);
});

test('dates: PocketBase timestamps parse', () => {
  assert.equal(parsePocketbaseDate('2026-11-29 12:34:56.789Z'), Date.parse('2026-11-29T12:34:56.789Z'));
  assert.equal(parsePocketbaseDate(''), null);
  assert.equal(parsePocketbaseDate('soon'), null);
});

// ---- Templates ----------------------------------------------------------------------------------------------

const HOSTILE = '"><img src=x onerror=alert(1)><script>alert(2)</script>&amp;';

// Every URL an element would load (src or background on a real tag, not escaped text).
function remoteSources(html) {
  return [...html.matchAll(/<[a-z][^>]*?\b(?:src|background)\s*=\s*["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
}

test('welcome template: names, addresses and ids are escaped; only the logo is remote; light and dark styles', () => {
  // Display names are cut to 40 characters, so the hostile parts are short.
  const { subject, html, text } = renderWelcomeEmail({
    name: '<img src=x onerror=1>\r\nBcc:x&amp;', email: 'ann@example.test', providers: ['google'], createdAt: T0,
    accountId: 'abc123', boardLimits: { free: 10, pass: 100 }, replyTo: 'team@example.test',
  });
  assert.equal(/[\r\n]/.test(subject), false, 'no header injection through the subject');
  assert.equal(html.includes('<img src=x'), false);
  assert.match(html, /&lt;img src=x onerror=1&gt; Bcc:x&amp;amp;/, 'the name survives as text, escaped');
  const other = renderWelcomeEmail({ name: '<script>', email: `a"><script>x</script>@example.test`, accountId: `"><script>`, createdAt: T0 });
  assert.equal(other.html.includes('<script'), false);
  assert.match(other.html, /a&quot;&gt;&lt;script&gt;x&lt;\/script&gt;@example\.test/);
  assert.deepEqual(remoteSources(html), ['https://drawesome.art/icon-192.png']);
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /Signed in with/);
  assert.match(html, /Google/);
  assert.match(html, /Sunday, November 29, 2026 at 12:00 PM UTC/);
  assert.match(html, /abc123/);
  assert.match(html, /https:\/\/drawesome\.art\/studio/);
  for (const path of ['/news', '/events', '/privacy', '/parents']) assert.ok(html.includes(`https://drawesome.art${path}`), path);
  assert.match(html, /Delete my data/);
  assert.match(html, /Just reply to this email/);
  assert.match(text, /Email: ann@example\.test/);
  assert.match(text, /Keep up to 10 boards on the free plan \(100 with Jam Pass\)/);
  assert.equal(/<(?:p|a|br|table|td|tr|strong|span|div|h1|h2)\b/i.test(text), false, 'the text part has no template markup');
  assert.equal((html.match(/<img\b/g) || []).length, 1, 'one image: the logo');
});

test('welcome template: the parts that depend on facts follow them', () => {
  const noLimit = renderWelcomeEmail({ name: 'Bo', email: 'bo@example.test', providers: null, createdAt: null, boardLimits: null, replyTo: '' });
  assert.equal(noLimit.html.includes('free plan'), false, 'no board limit is promised when it is off');
  assert.equal(noLimit.html.includes('Signed in with'), false, 'an unknown sign-in method is left out');
  assert.equal(noLimit.html.includes('Joined'), false);
  assert.match(noLimit.html, /drawesome\.art\/contact/, 'with no reply address, the contact page instead');
  assert.equal(signInLabel([]), 'Email and password');
  assert.equal(signInLabel(['discord', 'google']), 'Discord and Google');
  assert.equal(signInLabel(null), '');
  const blank = renderWelcomeEmail({ name: '   ', email: 'c@example.test', createdAt: T0 });
  assert.match(blank.subject, /Welcome to Drawesome, there!/);
});

test('admin template: plain text becomes escaped paragraphs; https links are linked, nothing else', () => {
  const html = plainTextToHtml(`Hi ${HOSTILE}\nsecond line\n\nSee https://drawesome.art/events?a=1&b=2. And javascript:alert(1) and https://x.test/"onmouseover=alert(1)`);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<script'), false);
  assert.match(html, /second line/);
  assert.match(html, /<br>second line/);
  assert.equal((html.match(/<p /g) || []).length, 2);
  assert.match(html, /href="https:\/\/drawesome\.art\/events\?a=1&amp;b=2"/);
  assert.equal(html.includes('href="javascript'), false);
  assert.equal(/href="[^"]*"onmouseover/.test(html), false);
  assert.equal(html.includes('" onmouseover'), false);
  const message = renderAdminEmail({ subject: `Room news\r\n${HOSTILE}`, body: 'Hello!', name: '<b>Ann</b>', replyTo: '' });
  assert.equal(/[\r\n]/.test(message.subject), false);
  assert.equal(message.html.includes('<b>Ann</b>'), false);
  assert.deepEqual(remoteSources(message.html), ['https://drawesome.art/icon-192.png']);
  assert.match(message.text, /Hello!/);
});

test('test template and helpers', () => {
  const t = renderTestEmail({ from: 'Drawesome <hello@drawesome.art>', replyTo: 'team@example.test', sentAt: T0, usage: '1 of 100 today' });
  assert.match(t.subject, /sending works/);
  assert.match(t.html, /Drawesome &lt;hello@drawesome\.art&gt;/);
  assert.match(t.text, /1 of 100 today/);
  assert.equal(escapeHtml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(oneLine('a\r\nb c\td', 10), 'a b c d');
});

// ---- Fixes after review (docs/specs/email.md 3, 5, 6, 7) -------------------------------------------------------

test('a 409 about the Idempotency-Key is never a definite refusal: the next welcome try keeps the key', async () => {
  for (const name of ['concurrent_idempotent_requests', 'invalid_idempotent_request']) {
    const resend = fakeResend(() => ({ status: 409, json: { name, message: 'key busy' } }));
    const { email, time } = make({ resend });
    const r = await email.deliver({ kind: 'admin', to: 'a@example.test', subject: 's', html: 'h', text: 't', key: `k-${name}` });
    assert.deepEqual([r.ok, r.error, r.definitive], [false, name, false], name);
    time.t += 1000;
    const id = `stall${name.length}`;
    assert.equal((await email.noteAccount(record(id, time.t - 500), 't')).failed, name);
    time.t += 11 * 60_000;
    await email.noteAccount(record(id, time.t - 500), 't');
    const keys = [...new Set(resend.posts().filter((p) => p.body.to[0].startsWith(id)).map((p) => p.headers['Idempotency-Key']))];
    assert.deepEqual(keys, [`welcome-${id}-0`], `${name}: Resend may still send the first request, so the key stays`);
  }
});

test('unclear sends (timeout, 5xx) count toward the limits until a send under the same key settles them', async () => {
  let down = true;
  const resend = fakeResend(() => (down ? new Error('timeout') : null));
  const { email, dataDir } = make({ resend, env: { EMAIL_DAILY_LIMIT: '10', EMAIL_MONTHLY_LIMIT: '1000' } });
  const send = (key) => email.deliver({ kind: 'admin', to: `${key}@example.test`, subject: 's', html: 'h', text: 't', key });
  const first = await send('k1');
  assert.deepEqual([first.ok, first.definitive], [false, false]);
  let s = email.status();
  assert.deepEqual([s.today.sent, s.today.uncertain, s.today.used, s.month.used], [0, 1, 1, 1], 'Resend may have sent it: counted');
  down = false;
  assert.equal((await send('k1')).ok, true);
  s = email.status();
  assert.deepEqual([s.today.sent, s.today.uncertain, s.today.used], [1, 0, 1], 'the retry under the same key settles it: one email, not two');
  down = true;
  await send('k2');
  down = false;
  // limit 10: admin pauses at 8. One sent + one unclear + six more = 8.
  for (let i = 3; i <= 8; i += 1) assert.equal((await send(`k${i}`)).ok, true, `k${i}`);
  assert.equal(email.blockedReason('admin'), 'daily_limit');
  const disk = JSON.parse(readFileSync(join(dataDir, 'email', 'log.json'), 'utf8'));
  assert.equal(Object.values(disk.days)[0].uncertain, 1, 'the unclear count is on disk');
});

test('a damaged log still lets deletion clear the accounts file before it fails, and the docs say what to do', async () => {
  const dataDir = scratch();
  mkdirSync(join(dataDir, 'email'), { recursive: true });
  writeFileSync(join(dataDir, 'email', 'log.json'), '{ not json');
  writeFileSync(join(dataDir, 'email', 'accounts.json'), JSON.stringify({ version: 1, accounts: {
    gone2: { email: 'gone2@example.test', name: 'Gone', createdAt: T0, firstSeenAt: T0, seenAt: T0 },
    stay2: { email: 'stay2@example.test', name: 'Stay', createdAt: T0, firstSeenAt: T0, seenAt: T0 },
  } }));
  const { email } = make({ dataDir });
  assert.throws(() => email.scrub('gone2', 'gone2@example.test'), 'the deletion still fails, so it is retried');
  const accounts = readFileSync(join(dataDir, 'email', 'accounts.json'), 'utf8');
  assert.equal(accounts.includes('gone2'), false, 'the file that could be read no longer names the account');
  assert.match(accounts, /stay2/);
  const root = join(import.meta.dirname, '..');
  for (const doc of ['docs/EMAIL_SETUP.md', 'docs/specs/email.md']) {
    const text = readFileSync(join(root, doc), 'utf8');
    assert.match(text, /email_erasure_failed/, `${doc} names the deletion error`);
    assert.match(text, /log\.json/, `${doc} names the file to fix or remove`);
  }
  assert.match(readFileSync(join(root, 'src/components/AdminEmail.jsx'), 'utf8'), /log_unreadable: "[^"]*deletions?/i, 'the card says deletions wait too');
});

test('privacy page: what the email record holds is worded as it is kept', () => {
  const page = readFileSync(join(import.meta.dirname, '..', 'src/components/PrivacyPage.jsx'), 'utf8');
  assert.equal(page.includes('whether it was delivered'), false, 'a sending-only key records only sent or failed');
  assert.match(page, /whether Resend accepted it for delivery/);
});

test('templates: with no reply address the contact page is a link', () => {
  const welcome = renderWelcomeEmail({ name: 'Bo', email: 'bo@example.test', createdAt: T0, replyTo: '' });
  assert.match(welcome.html, /<a class="dw-link" href="https:\/\/drawesome\.art\/contact"[^>]*>drawesome\.art\/contact<\/a>/);
  assert.match(welcome.text, /https:\/\/drawesome\.art\/contact/);
  const note = renderAdminEmail({ subject: 'Hi', body: 'Hello', replyTo: '' });
  assert.match(note.html, /href="https:\/\/drawesome\.art\/contact"/);
  const replying = renderWelcomeEmail({ name: 'Bo', email: 'bo@example.test', createdAt: T0, replyTo: 'team@example.test' });
  assert.equal(replying.html.includes('/contact"'), false, 'with a reply address, replying is the way');
});

// The admin routes on an in-process server (port EMAIL_UNIT_PORT, 9589 by default), guard and rate limits open.
async function withRoutes(email, fn) {
  const { default: express } = await import('express');
  const app = express();
  // No keep-alive: the next test's server takes the same port, and a pooled socket to this one would fail.
  app.use((_req, res, next) => { res.set('Connection', 'close'); next(); });
  email.registerRoutes(app, { adminGuard: () => true, rateOk: () => true });
  const port = Number(process.env.EMAIL_UNIT_PORT) || 9589;
  const server = await new Promise((done, fail) => { const s = app.listen(port, '127.0.0.1', () => done(s)); s.once('error', fail); });
  const post = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/email/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  try { await fn(post); } finally { server.closeAllConnections?.(); await new Promise((done) => server.close(done)); }
}

test('admin send: a request id stands for one recipient and one message; the key carries both', async () => {
  const { email, resend } = make({ env: { CONTACT_EMAIL: 'team@example.test' } });
  await withRoutes(email, async (post) => {
    const draft = { to: 'a@example.test', subject: 'Hello', body: 'A note', confirm: true, requestId: 'rid-bound-0001' };
    const first = await post('send', draft);
    assert.equal(first.status, 200);
    assert.match(resend.posts().at(-1).headers['Idempotency-Key'], /^admin-rid-bound-0001-[0-9a-f]{16}$/);
    for (const changed of [{ to: 'b@example.test' }, { subject: 'Hello again' }, { body: 'Another note' }]) {
      const r = await post('send', { ...draft, ...changed });
      assert.deepEqual([r.status, r.body.error], [409, 'request_changed'], JSON.stringify(changed));
    }
    assert.equal(resend.posts().length, 1, 'nothing more was sent');
    const same = await post('send', draft);
    assert.deepEqual([same.status, same.body.duplicate, same.body.send.to], [200, true, 'a@example.test']);
    // The test send: the same request id to another address is a different email.
    assert.equal((await post('test', { requestId: 'rid-test-0001' })).status, 200);
    const other = await post('test', { requestId: 'rid-test-0001', to: 'me@example.test' });
    assert.deepEqual([other.status, other.body.error], [409, 'request_changed']);
    assert.equal(resend.posts().length, 2);
  });
});

test('test send: trying one request id again sends exactly the same email under the same key', async () => {
  let down = true;
  const resend = fakeResend((call) => (call.method === 'POST' && down ? new Error('timeout') : null));
  const { email, time } = make({ resend, env: { CONTACT_EMAIL: 'team@example.test' } });
  await withRoutes(email, async (post) => {
    const failed = await post('test', { requestId: 'rid-retry-0001' });
    assert.deepEqual([failed.status, failed.body.reason], [502, 'network_error']);
    // Time passes and another email goes out, so the sent time and the usage line would both differ.
    time.t += 5 * 60_000;
    down = false;
    assert.equal((await email.deliver({ kind: 'admin', to: 'x@example.test', subject: 's', html: 'h', text: 't', key: 'other-1' })).ok, true);
    const retried = await post('test', { requestId: 'rid-retry-0001' });
    assert.equal(retried.status, 200);
    const tries = resend.posts().filter((p) => p.body.subject.startsWith('Drawesome test email'));
    assert.equal(new Set(tries.map((p) => p.headers['Idempotency-Key'])).size, 1, 'one key');
    assert.equal(new Set(tries.map((p) => JSON.stringify(p.body))).size, 1, 'one payload: Resend would answer 409 to a new one under the same key');
  });
});

// ---- Two senders and the round-2 fixes (docs/specs/email.md 2, 5, 7) -------------------------------------------

test('senders: welcome from hello@, admin and test from admin@; both at drawesome.art or a configured domain', async () => {
  const on = readEmailConfig(ON);
  assert.deepEqual([on.from, on.fromAdmin], ['Drawesome <hello@drawesome.art>', 'Drawesome <admin@drawesome.art>']);
  assert.equal(readEmailConfig({ ...ON, EMAIL_FROM_ADMIN: 'Team <team@drawesome.art>' }).fromAdmin, 'Team <team@drawesome.art>');
  assert.equal(readEmailConfig({ ...ON, EMAIL_FROM: 'Drawesome <hello@elsewhere.test>' }).reason, 'bad_from');
  assert.equal(readEmailConfig({ ...ON, EMAIL_FROM_ADMIN: 'Drawesome <admin@elsewhere.test>' }).reason, 'bad_from_admin');
  assert.equal(readEmailConfig({ ...ON, EMAIL_FROM_ADMIN: 'Drawesome <admin@drawesome.art.evil.test>' }).reason, 'bad_from_admin');
  assert.equal(readEmailConfig({ ...ON, EMAIL_FROM_ADMIN: 'not an address' }).reason, 'bad_from_admin');
  const extra = readEmailConfig({ ...ON, EMAIL_SENDER_DOMAINS: ' Mail.Elsewhere.test , bad domain ', EMAIL_FROM: 'Hi <hello@mail.elsewhere.test>', EMAIL_FROM_ADMIN: 'admin@drawesome.art' });
  assert.equal(extra.enabled, true);
  assert.deepEqual(extra.senderDomains, ['drawesome.art', 'mail.elsewhere.test']);
  // Header injection: a line break, a second address in the display name, or a quoted one is refused.
  for (const bad of ['Drawesome\r\nBcc: x@evil.test <hello@drawesome.art>', 'Drawesome <hello@drawesome.art>\nBcc: x@evil.test',
    'x@evil.test, Drawesome <hello@drawesome.art>', '"x@evil.test" <hello@drawesome.art>', 'Drawesome\t<hello@drawesome.art>',
    'Drawesome: <hello@drawesome.art>', 'Draw;esome <hello@drawesome.art>']) {
    assert.equal(readEmailConfig({ ...ON, EMAIL_FROM: bad }).reason, 'bad_from', JSON.stringify(bad));
    assert.equal(readEmailConfig({ ...ON, EMAIL_FROM_ADMIN: bad }).reason, 'bad_from_admin', JSON.stringify(bad));
  }
  const { email, resend } = make({ env: { CONTACT_EMAIL: 'team@example.test' } });
  for (const kind of ['welcome', 'admin', 'test']) await email.deliver({ kind, to: `${kind}@example.test`, subject: 's', html: 'h', text: 't', key: `from-${kind}` });
  assert.deepEqual(resend.posts().map((p) => [p.body.tags[0].value, p.body.from]), [
    ['welcome', 'Drawesome <hello@drawesome.art>'], ['admin', 'Drawesome <admin@drawesome.art>'], ['test', 'Drawesome <admin@drawesome.art>'],
  ]);
  assert.deepEqual(email.status().senders, { welcome: 'Drawesome <hello@drawesome.art>', admin: 'Drawesome <admin@drawesome.art>', test: 'Drawesome <admin@drawesome.art>' });
  assert.equal(email.status().replyTo, 'team@example.test', 'replies still go where they did');
  const t = renderTestEmail({ from: 'Drawesome <admin@drawesome.art>', welcomeFrom: 'Drawesome <hello@drawesome.art>', sentAt: T0 });
  assert.match(t.text, /From: Drawesome <admin@drawesome\.art>/);
  assert.match(t.text, /Welcome emails from: Drawesome <hello@drawesome\.art>/);
});

const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }) });
const refusedBoth = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new AggregateError([
  Object.assign(new Error('a'), { code: 'ECONNREFUSED' }), Object.assign(new Error('b'), { code: 'ENETUNREACH' })]), { code: 'ECONNREFUSED' }) });
const noHost = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.resend.com'), { code: 'ENOTFOUND' }) });

test('a send that never connected (refused, no such host) is a definite failure and does not count toward the limits', async () => {
  for (const fail of [refused, refusedBoth, noHost]) {
    const resend = fakeResend(() => fail());
    const { email } = make({ resend, env: { EMAIL_DAILY_LIMIT: '10', EMAIL_MONTHLY_LIMIT: '1000' } });
    for (let i = 0; i < 9; i += 1) {
      const r = await email.deliver({ kind: 'admin', to: `p${i}@example.test`, subject: 's', html: 'h', text: 't', key: `down-${i}` });
      assert.deepEqual([r.ok, r.error, r.definitive], [false, 'connect_failed', true], fail.name);
    }
    const s = email.status();
    assert.deepEqual([s.today.used, s.today.uncertain, s.today.failed], [0, 0, 9], `${fail.name}: nothing went out, nothing is counted`);
    assert.equal(email.blockedReason('admin'), null, `${fail.name}: an outage never blocks sending`);
  }
  // A reset or a timeout may have reached Resend: still unclear. So is a refusal after a try that timed out.
  const reset = fakeResend(() => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }));
  const { email: e2 } = make({ resend: reset });
  assert.equal((await e2.deliver({ kind: 'admin', to: 'r@example.test', subject: 's', html: 'h', text: 't', key: 'reset-1' })).definitive, false);
  const mixed = fakeResend((call, n) => (n === 1 ? new Error('The operation was aborted due to timeout') : refused()));
  const { email: e3 } = make({ resend: mixed });
  const m = await e3.deliver({ kind: 'admin', to: 'm@example.test', subject: 's', html: 'h', text: 't', key: 'mixed-1' });
  assert.deepEqual([m.definitive, e3.status().today.uncertain], [false, 1], 'the first try may have sent it');
});

test('welcome: a retry is built from what the first try was built from, so a delivered welcome never ends as failed', async () => {
  // Like Resend: a key replays its first body's answer and refuses a different body with 409.
  const seen = new Map();
  let lose = true;
  const resend = fakeResend((call) => {
    if (call.method !== 'POST') return null;
    const key = call.headers['Idempotency-Key'];
    const body = JSON.stringify(call.body);
    if (seen.has(key) && seen.get(key) !== body) return { status: 409, json: { name: 'invalid_idempotent_request', message: 'different body' } };
    seen.set(key, body);
    if (lose) return new Error('The operation was aborted due to timeout'); // sent, answer lost
    return null;
  });
  let providers = ['google'];
  let limits = { free: 10, pass: 100 };
  const { email, time } = make({ resend, signInProviders: async () => providers, boardLimits: () => limits });
  time.t += 1000;
  const created = time.t - 500;
  assert.equal((await email.noteAccount(record('kept1', created), 't', { displayName: 'Alpha' })).failed, 'network_error');
  // Before the retry the name, the sign-in lookup (a hiccup: null) and the board limits all change.
  lose = false;
  providers = null;
  limits = { free: 12, pass: 120 };
  time.t += 11 * 60_000;
  const retried = await email.noteAccount(record('kept1', created), 't', { displayName: 'Beta' });
  assert.equal(retried.sent, true, JSON.stringify(retried));
  const posts = resend.posts().filter((p) => p.body.to[0] === 'kept1@example.test');
  assert.equal(new Set(posts.map((p) => JSON.stringify(p.body))).size, 1, 'one body under one key');
  assert.match(posts.at(-1).body.subject, /Alpha/);
  const s = email.status();
  assert.deepEqual([s.today.welcome, s.today.uncertain], [1, 0], 'counted once, settled');
});

test('a definite refusal after a try that may have sent never moves the key on (welcome and admin)', async () => {
  let step = 0;
  const steps = [() => new Error('The operation was aborted due to timeout'), refused, () => null];
  const resend = fakeResend((call) => (call.method === 'POST' ? steps[Math.min(step, steps.length - 1)]() : null));
  const { email, time } = make({ resend, wait: async () => {} });
  // Each deliver makes three tries; make every try in a round behave the same.
  time.t += 1000;
  const created = time.t - 500;
  step = 0; await email.noteAccount(record('open1', created), 't');
  time.t += 11 * 60_000; step = 1; await email.noteAccount(record('open1', created), 't');
  time.t += 11 * 60_000; step = 2; assert.equal((await email.noteAccount(record('open1', created), 't')).sent, true);
  assert.deepEqual([...new Set(resend.posts().filter((p) => p.body.to[0].startsWith('open1')).map((p) => p.headers['Idempotency-Key']))], ['welcome-open1-0']);
  await withRoutes(email, async (post) => {
    const draft = { to: 'open@example.test', subject: 'Hi', body: 'A note', confirm: true, requestId: 'rid-open-0001' };
    step = 0; await post('send', draft);
    step = 1; await post('send', draft);
    step = 2; assert.equal((await post('send', draft)).status, 200);
    const keys = new Set(resend.posts().filter((p) => p.body.to[0] === 'open@example.test').map((p) => p.headers['Idempotency-Key']));
    assert.equal(keys.size, 1, [...keys].join(' '));
  });
});
