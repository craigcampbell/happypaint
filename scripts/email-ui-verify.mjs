/* eslint-env node */
/* global document, window, getComputedStyle */
// Email in a real browser (docs/specs/email.md 9.3):
//   welcome  the welcome email rendered in Chromium, light and dark, at 640 and 375 wide: no request leaves the
//            page except the logo (served here from public/), nothing overflows sideways, the dark styles apply.
//            Writes welcome-light.png, welcome-dark.png and welcome.png (both side by side).
//   admin    /admin's Email page at 375 and 1280 wide against server.js with a mock PocketBase and a mock Resend:
//            the on state with sends, failures and counts, the composer (find an account, preview, confirm,
//            send) and the off state. Writes admin-375.png, admin-1280.png, admin-preview-375.png, admin-off-375.png.
//            Then, with the answer lost on the way back (the email did go out), a test send retried after typing
//            another address and the first one again, and a composer send retried after going back to editing:
//            each must reuse its request id, so Resend gets one email, not two.
//
//   npm run build
//   TMPDIR=/tmp/<short> node scripts/email-ui-verify.mjs [--shots <dir>] [welcome|admin ...]
//
// Ports 9587-9589 (EMAIL_UI_PORT_BASE moves them). server.js runs from this checkout (it serves dist/) with a
// scratch DATA_DIR, NODE_ENV=test (the only mode in which RESEND_API_URL is honoured) and every paid or outside
// service switched off. Nothing reaches the real Resend API or drawesome.art.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';
import sharp from 'sharp';

import { renderWelcomeEmail } from '../server/emailTemplates.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let SHOTS = null;
const parts = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--shots') SHOTS = resolve(args[++i] || '');
  else parts.push(args[i]);
}
const PARTS = new Set(parts.length ? parts : ['welcome', 'admin']);
const TMP = mkdtempSync(join(tmpdir(), 'email-ui-'));
if (!SHOTS) SHOTS = join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });
const PORT_BASE = Number(process.env.EMAIL_UI_PORT_BASE) || 9587;
const SERVER_PORT = PORT_BASE;
const PB_PORT = PORT_BASE + 1;
const RESEND_PORT = PORT_BASE + 2;
const ADMIN_KEY = 'email-ui-admin-key-not-a-secret';
const RESEND_KEY = 're_ui_verify_not_a_real_key';
const LOGO = readFileSync(join(ROOT, 'public', 'icon-192.png'));

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const results = [];
const check = (label, ok, detail = '') => { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); };
const pbDate = (t) => new Date(t).toISOString().replace('T', ' ');

let browser;

// ---- The welcome email --------------------------------------------------------------------------------------

async function welcome() {
  const { html, subject } = renderWelcomeEmail({
    name: 'Sam Rivera', email: 'sam.rivera@example.com', providers: ['google'], createdAt: Date.parse('2026-11-29T15:42:00Z'),
    accountId: 'k3n8w2q9x1v7m4p', boardLimits: { free: 10, pass: 100 }, replyTo: 'hello@drawesome.art',
  });
  check('welcome: subject', /^Welcome to Drawesome, Sam Rivera!/.test(subject), subject);
  const shots = {};
  for (const scheme of ['light', 'dark']) {
    for (const width of [640, 375]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const outside = [];
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url === 'https://drawesome.art/icon-192.png') return route.fulfill({ status: 200, contentType: 'image/png', body: LOGO });
        outside.push(url);
        return route.abort();
      });
      await page.setContent(html, { waitUntil: 'load' });
      await sleep(150);
      const facts = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        bg: getComputedStyle(document.body).backgroundColor,
        logo: document.querySelector('img')?.naturalWidth || 0,
        h1: getComputedStyle(document.querySelector('h1')).color,
      }));
      const tag = `welcome ${scheme} ${width}`;
      check(`${tag}: no request but the logo`, outside.length === 0, outside.join(', '));
      check(`${tag}: the logo loads`, facts.logo > 0);
      check(`${tag}: no sideways scroll`, facts.overflow <= 0, `${facts.overflow}px`);
      if (scheme === 'dark') check(`${tag}: dark styles apply`, facts.bg === 'rgb(22, 18, 29)' && facts.h1 === 'rgb(247, 240, 228)', `${facts.bg} / ${facts.h1}`);
      else check(`${tag}: warm paper background`, facts.bg === 'rgb(255, 246, 232)', facts.bg);
      const path = join(SHOTS, `welcome-${scheme}${width === 375 ? '-375' : ''}.png`);
      await page.screenshot({ path, fullPage: true });
      if (width === 640) shots[scheme] = path;
      await context.close();
    }
  }
  // Light and dark side by side.
  const [a, b] = await Promise.all([sharp(shots.light).metadata(), sharp(shots.dark).metadata()]);
  const gap = 24;
  await sharp({ create: { width: a.width + b.width + gap * 3, height: Math.max(a.height, b.height) + gap * 2, channels: 3, background: '#8a8494' } })
    .composite([{ input: shots.light, left: gap, top: gap }, { input: shots.dark, left: a.width + gap * 2, top: gap }])
    .png()
    .toFile(join(SHOTS, 'welcome.png'));
  check('welcome: light and dark side by side written', existsSync(join(SHOTS, 'welcome.png')));
}

// ---- Mocks for the admin page -------------------------------------------------------------------------------

function listen(server, port) {
  return new Promise((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', () => done(server)); });
}

function mockPocketbase() {
  const server = http.createServer((req, res) => {
    const m = /^tok_([A-Za-z0-9_-]{1,40})(?:\.\d+)?$/.exec(String(req.headers.authorization || ''));
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const names = { sam1: 'Sam Rivera', priya1: 'Priya Shah', leo1: 'Leo Martin' };
    if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh' && m) {
      const id = m[1];
      return send(200, { token: 'x', record: { id, name: names[id] || `Grown-up ${id}`, email: `${id.replace(/\d+$/, '')}@example.com`, verified: true, created: pbDate(Date.now()) } });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/collections/_externalAuths/records') && m) return send(200, { items: [{ provider: 'google' }] });
    return send(400, { message: 'no' });
  });
  return listen(server, PB_PORT);
}

function mockResend() {
  let n = 0;
  const posts = [];
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${RESEND_KEY}`) return send(401, { name: 'missing_api_key' });
    if (req.method === 'POST' && req.url === '/emails') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      posts.push({ to: body.to[0], key: req.headers['idempotency-key'] });
      if (body.to[0].startsWith('bounce')) return send(422, { name: 'validation_error', message: 'The recipient address was refused.' });
      n += 1;
      return send(200, { id: `0f1e2d3c-${String(n).padStart(4, '0')}-4abc-9def-123456789abc` });
    }
    if (req.method === 'GET' && req.url.startsWith('/emails/')) return send(200, { id: req.url.slice(8), last_event: 'delivered' });
    return send(404, { name: 'not_found' });
  });
  server.posts = posts;
  return listen(server, RESEND_PORT);
}

// The first request to `path` reaches the server, but its answer never reaches the page (as if the connection
// dropped on the way back); later ones go through. Collects the request ids the page sent.
async function loseFirstAnswer(page, path) {
  const ids = [];
  await page.route(`**${path}`, async (route) => {
    ids.push(JSON.parse(route.request().postData() || '{}').requestId);
    if (ids.length === 1) {
      await route.fetch();
      return route.abort('failed');
    }
    return route.continue();
  });
  return ids;
}

async function lostAnswers(server, resend, size) {
  const tag = `[${size.name}] admin email, lost answer`;
  const { context, page, card, errors } = await openEmailPage(server, size);
  const postsTo = (address) => resend.posts.filter((p) => p.to === address).length;

  // Test send: the answer is lost; the admin types another address, changes their mind, and presses Send again.
  const testIds = await loseFirstAnswer(page, '/api/admin/email/test');
  const testsBefore = postsTo('hello@drawesome.art');
  const box = card.locator('.admin-email-test');
  await box.locator('button.admin-email-primary').click();
  await box.locator('.admin-email-warn', { hasText: 'Could not reach the server' }).waitFor({ timeout: 8000 });
  check(`${tag}: the first test did go out`, postsTo('hello@drawesome.art') === testsBefore + 1);
  await box.locator('input[type=email]').fill('someone-else@example.com');
  await box.locator('input[type=email]').fill('');
  await box.locator('button.admin-email-primary').click();
  await box.locator('.admin-email-ok').waitFor({ timeout: 8000 });
  check(`${tag}: test retry reuses the request id`, testIds.length === 2 && testIds[0] === testIds[1], testIds.join(' / '));
  check(`${tag}: test retry says sent, Resend got one test`, /Test sent to hello@drawesome\.art/.test(await box.locator('.admin-email-ok').textContent()) && postsTo('hello@drawesome.art') === testsBefore + 1, `${postsTo('hello@drawesome.art') - testsBefore} sent`);

  // Composer: the answer is lost; the admin goes back to editing, previews the same message and sends again.
  const sendIds = await loseFirstAnswer(page, '/api/admin/email/send');
  const composer = card.locator('.admin-email-composer');
  await composer.locator('.admin-email-modes button', { hasText: 'An email address' }).click();
  await composer.locator('.admin-email-field input[type=email]').fill('lost@example.com');
  await composer.locator('.admin-email-field input[type=text]').fill('About your room');
  await composer.locator('textarea').fill('Hi,\n\nJust checking in.');
  await composer.locator('button', { hasText: 'Preview' }).click();
  const sendButton = composer.locator('.admin-email-actions button', { hasText: 'Send to lost@example.com' });
  await sendButton.click();
  await composer.locator('.admin-email-warn', { hasText: 'Could not reach the server' }).waitFor({ timeout: 8000 });
  check(`${tag}: the first note did go out`, postsTo('lost@example.com') === 1);
  await composer.locator('button', { hasText: 'Back to editing' }).click();
  await composer.locator('button', { hasText: 'Preview' }).click();
  await sendButton.click();
  await composer.locator('.admin-email-ok').waitFor({ timeout: 8000 });
  check(`${tag}: composer retry reuses the request id`, sendIds.length === 2 && sendIds[0] === sendIds[1], sendIds.join(' / '));
  check(`${tag}: composer retry says sent, Resend got one note`, /Sent to lost@example\.com/.test(await composer.locator('.admin-email-ok').textContent()) && postsTo('lost@example.com') === 1, `${postsTo('lost@example.com')} sent`);

  // Composer: the server answers request_changed (say the account's address changed between tries). The
  // composer must not get stuck: the next Send carries a fresh, valid request id and goes out.
  await page.unroute('**/api/admin/email/send');
  const changedIds = [];
  await page.route('**/api/admin/email/send', async (route) => {
    changedIds.push(JSON.parse(route.request().postData() || '{}').requestId);
    if (changedIds.length === 1) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'request_changed' }) });
    return route.continue();
  });
  await composer.locator('.admin-email-field input[type=email]').fill('changed@example.com');
  await composer.locator('.admin-email-field input[type=text]').fill('About your board');
  await composer.locator('textarea').fill('Hi,\n\nA second note.');
  await composer.locator('button', { hasText: 'Preview' }).click();
  const changedSend = composer.locator('.admin-email-actions button', { hasText: 'Send to changed@example.com' });
  await changedSend.click();
  await composer.locator('.admin-email-warn', { hasText: 'different email' }).waitFor({ timeout: 8000 });
  await changedSend.click();
  await composer.locator('.admin-email-ok').waitFor({ timeout: 8000 }).catch(() => {});
  const okText = (await composer.locator('.admin-email-ok').count()) ? await composer.locator('.admin-email-ok').textContent() : '';
  check(`${tag}: after request_changed the next Send has a new valid request id`, changedIds.length === 2 && typeof changedIds[1] === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(changedIds[1]) && changedIds[1] !== changedIds[0], changedIds.join(' / '));
  check(`${tag}: after request_changed the composer sends`, /Sent to changed@example\.com/.test(okText) && postsTo('changed@example.com') === 1, okText || 'no success note');
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await context.close();
}

async function startServer(env) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(SERVER_PORT),
      DATA_DIR: dataDir, ADMIN_KEY, AUTO_CLOSE: 'off', ROOM_BOTS: 'off', PB_URL: `http://127.0.0.1:${PB_PORT}`, POCKETBASE_URL: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_GATE_ENABLED: '', CONTACT_EMAIL: 'hello@drawesome.art', RESEND_API_URL: `http://127.0.0.1:${RESEND_PORT}`,
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (c) => { output += c; });
  child.stderr.on('data', (c) => { output += c; });
  const base = `http://127.0.0.1:${SERVER_PORT}`;
  const end = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output.slice(-2000)}`);
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* starting */ }
    if (Date.now() > end) throw new Error('server did not start');
    await sleep(100);
  }
  return {
    base,
    async stop() {
      if (child.exitCode === null) {
        const gone = new Promise((done) => child.once('exit', done));
        child.kill('SIGTERM');
        await Promise.race([gone, sleep(10_000)]);
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const api = (server, path, { method = 'GET', body, token } = {}) => fetch(server.base + path, {
  method,
  headers: { 'x-admin-key': ADMIN_KEY, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

async function openEmailPage(server, size) {
  const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`${server.base}/admin`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[type=password]', { timeout: 20_000 });
  await page.fill('input[type=password]', ADMIN_KEY);
  await page.click('text=Unlock');
  await page.waitForSelector('.admin-portal', { timeout: 20_000 });
  await page.locator('nav.admin-tabs button', { hasText: 'Email' }).click();
  const card = page.locator('section.admin-email');
  await card.waitFor({ timeout: 15_000 });
  await page.waitForSelector('.admin-email-meter', { timeout: 15_000 }).catch(() => {});
  return { context, page, card, errors };
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

async function admin() {
  const pb = await mockPocketbase();
  const resend = await mockResend();
  const sizes = [
    { name: '375', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
    { name: '1280', viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false },
  ];
  try {
    // On, with some history: three new accounts welcomed, two of your own sends, a test and one refusal.
    const server = await startServer({ EMAIL_ENABLED: 'true', RESEND_API_KEY: RESEND_KEY });
    try {
      for (const token of ['tok_sam1', 'tok_priya1', 'tok_leo1']) await api(server, '/api/me/boards', { token });
      for (let i = 0; i < 50; i += 1) {
        const s = await (await api(server, '/api/admin/email')).json();
        if (s.today.welcome >= 3) break;
        await sleep(100);
      }
      const rid = (n) => `ui-verify-${Date.now().toString(36)}-${n}`;
      await api(server, '/api/admin/email/send', { method: 'POST', body: { profileId: 'priya1', subject: 'Your room is on the homepage this week', body: 'Hi Priya,\n\nYour room was picked!', confirm: true, requestId: rid(1) } });
      await api(server, '/api/admin/email/test', { method: 'POST', body: { requestId: rid(2) } });
      await api(server, '/api/admin/email/send', { method: 'POST', body: { to: 'bounce@example.com', subject: 'About your message', body: 'Thanks for writing in.', confirm: true, requestId: rid(3) } });
      await api(server, '/api/admin/email/refresh-status', { method: 'POST' });

      // Five sent and one refused so far; the composer at 375 adds one more of each.
      let sentToday = 5;
      let rows = 6;
      for (const size of sizes) {
        const tag = `[${size.name}] admin email`;
        const { context, page, card, errors } = await openEmailPage(server, size);
        const text = await card.textContent();
        check(`${tag}: switched on`, (await card.locator('.admin-email-pill').textContent()) === 'On');
        check(`${tag}: sender and reply-to`, /Drawesome <hello@drawesome\.art>/.test(text) && /Replies go to hello@drawesome\.art/.test(text));
        check(`${tag}: which sender each kind uses`, /Welcome emails come from Drawesome <hello@drawesome\.art>/.test(text) && /Emails you send here and test emails come from Drawesome <admin@drawesome\.art>/.test(text));
        check(`${tag}: two meters with limits`, (await card.locator('[role=meter]').count()) === 2 && /of 100/.test(text) && /of 3,000/.test(text));
        check(`${tag}: today counts ${sentToday} sent`, (await card.locator('.admin-email-meter').first().locator('strong').textContent()).startsWith(`${sentToday} `));
        check(`${tag}: by kind`, (await card.locator('.admin-email-table').first().locator('tbody tr').count()) === 5);
        check(`${tag}: recent sends with recipients and delivery status`, (await card.locator('.admin-email-list li').count()) === rows && /priya@example\.com/.test(text) && (await card.locator('.admin-email-chip.is-event').count()) >= 4);
        check(`${tag}: the failure is shown`, /1 recent failure/.test(text) && (await card.locator('.admin-email-chip.is-failed').count()) === 1);
        check(`${tag}: no sideways scroll`, (await overflow(page)) <= 0, `${await overflow(page)}px`);
        await card.screenshot({ path: join(SHOTS, `admin-${size.name}.png`) });

        if (size.name === '375') {
          // Compose: find Sam, write, preview, confirm, send.
          await card.locator('.admin-email-modes button', { hasText: 'An account' }).click();
          await card.locator('.admin-email-search input').fill('sam');
          const sam = card.locator('.admin-email-results button', { hasText: 'sam@example.com' });
          await sam.waitFor({ timeout: 5000 });
          check(`${tag}: the search shows only matches`, (await card.locator('.admin-email-results button').count()) === 1);
          await sam.click();
          check(`${tag}: picked account prefills a greeting`, (await card.locator('textarea').inputValue()).startsWith('Hi Sam Rivera,'));
          await card.locator('.admin-email-field input[type=text]').fill('A quick hello from Drawesome');
          await card.locator('textarea').fill('Hi Sam,\n\nThanks for joining! The holiday drawing day is on https://drawesome.art/events.\n\nCraig');
          await card.locator('button', { hasText: 'Preview' }).click();
          const frame = card.locator('iframe.admin-email-frame');
          await frame.waitFor({ timeout: 5000 });
          await sleep(400);
          check(`${tag}: preview shows the branded email`, /A quick hello from Drawesome/.test(await frame.contentFrame().locator('h1').textContent()));
          check(`${tag}: confirm step names the address`, /Send this email to sam@example\.com\?/.test(await card.locator('.admin-email-confirm').textContent()));
          check(`${tag}: preview has no sideways scroll`, (await overflow(page)) <= 0);
          await card.locator('.admin-email-composer').screenshot({ path: join(SHOTS, `admin-preview-${size.name}.png`) });
          await card.locator('.admin-email-actions button', { hasText: 'Send to sam@example.com' }).click();
          await card.locator('.admin-email-composer .admin-email-ok').waitFor({ timeout: 8000 });
          check(`${tag}: sent`, /Sent to sam@example\.com/.test(await card.locator('.admin-email-composer .admin-email-ok').textContent()));
          sentToday += 1;
          rows += 1;
          await page.waitForFunction((n) => document.querySelectorAll('.admin-email-list li').length === n, rows, { timeout: 8000 }).catch(() => {});
          check(`${tag}: the new send is listed`, (await card.locator('.admin-email-list li').count()) === rows);
        }
        check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
        await context.close();
      }
      await lostAnswers(server, resend, sizes[0]);
    } finally {
      await server.stop();
    }

    // Off: the card says why, the composer cannot send.
    const off = await startServer({ EMAIL_ENABLED: '' });
    try {
      const size = sizes[0];
      const { context, page, card, errors } = await openEmailPage(off, size);
      const text = await card.textContent();
      check('[375] admin email off: says why', (await card.locator('.admin-email-pill').textContent()) === 'Off' && /Email is off\. To switch it on/.test(text));
      check('[375] admin email off: test button disabled', await card.locator('.admin-email-test button.admin-email-primary').isDisabled());
      check('[375] admin email off: no sideways scroll', (await overflow(page)) <= 0);
      check('[375] admin email off: no page errors', errors.length === 0, errors.join(' | '));
      await card.screenshot({ path: join(SHOTS, 'admin-off-375.png') });
      await context.close();
    } finally {
      await off.stop();
    }
  } finally {
    await new Promise((done) => pb.close(done));
    await new Promise((done) => resend.close(done));
  }
}

if (PARTS.has('admin') && !existsSync(join(ROOT, 'dist', 'index.html'))) {
  console.error('dist/index.html is missing: run npm run build first');
  process.exit(2);
}
browser = await chromium.launch({ headless: true });
try {
  if (PARTS.has('welcome')) await welcome();
  if (PARTS.has('admin')) await admin();
} catch (error) {
  check('run finished', false, error.stack || String(error));
} finally {
  await browser.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed. Screenshots: ${SHOTS}`);
process.exit(failed ? 1 : 0);
