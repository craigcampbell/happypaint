/* eslint-env node */
/* global window, document, localStorage */
// The account inbox in a real browser (chat spec 10.3, work breakdown step 14): the nav badge, the /inbox sections
// and their copy, the empty state, dismiss, report, the mentions switch, accepting a request, the "Invite a friend"
// sheet from a room (and "Copy link instead"), the studio's inbox_hint note and its 🔔 "See your Inbox" link, and
// the fallback to today's Messages tile when the server has the inbox off. Phone (375, 390) and desktop (1280).
//
//   TMPDIR=/tmp/<short> node scripts/inbox-ui-verify.mjs [--sizes=375,390,1280] [--shots=<dir>]
//
// Everything runs in a scratch folder under the OS temp folder: one build of the studio that knows a mock account
// service (fake JWTs, never a real account), two server.js starts on ports the OS hands out (the inbox on; the
// inbox off) with every paid or outside service switched off. Nothing is written into the repository.
//
// Keep TMPDIR short: Chrome aborts with "Socket path too long" under a long one.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';
import { build } from 'vite';

import { SimClient } from '../test/harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_KEY = 'inbox-ui-admin-key-not-a-secret';
const ALL_SIZES = [
  { name: '375', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
  { name: '390', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: '1280', viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false },
];
const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const [key, value] = arg.replace(/^--/, '').split('=');
  return [key, value ?? true];
}));
const SIZES = args.sizes ? ALL_SIZES.filter((size) => String(args.sizes).split(',').includes(size.name)) : ALL_SIZES;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let seed = 0;
const freshCode = (prefix) => `${prefix}${Date.now().toString(36).slice(-3)}${(seed += 1).toString(36).padStart(2, '0')}`.toUpperCase();
const results = [];
function check(label, ok, detail = '') {
  results.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
async function until(test, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await test()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(60);
  }
}
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

const TMP = mkdtempSync(join(tmpdir(), 'inboxui-'));
if (!resolve(TMP).startsWith(resolve(tmpdir()))) throw new Error('scratch folder escaped the temp folder');
const SHOTS = typeof args.shots === 'string' ? resolve(args.shots) : join(TMP, 'shots');
mkdirSync(SHOTS, { recursive: true });

// ---- A mock PocketBase that accepts fake JWTs (never a real account) ------------------------------------------

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = (id) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ id, type: 'auth', collectionId: '_pb_users_auth_', exp: Math.floor(Date.now() / 1000) + 7200 })}.sig`;
const idOf = (token) => {
  try { return JSON.parse(Buffer.from(String(token).replace(/^Bearer\s+/i, '').split('.')[1], 'base64url').toString()).id; } catch { return null; }
};
const pocketbase = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (req.method === 'POST' && req.url === '/api/collections/users/auth-refresh') {
    const id = idOf(req.headers.authorization);
    if (id) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ token: req.headers.authorization, record: { id, name: `Tester ${id}`, email: `${id}@example.test`, verified: true } }));
    }
    return res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
  }
  if (req.url === '/api/collections/users/auth-methods') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ oauth2: { providers: [] } }));
  return res.writeHead(404, { 'Content-Type': 'application/json' }).end('{}');
});

// ---- Build and servers ---------------------------------------------------------------------------------------

async function buildRuntime(pbUrl) {
  const runtime = join(TMP, 'runtime');
  const envDir = join(TMP, 'env');
  mkdirSync(runtime, { recursive: true });
  mkdirSync(envDir, { recursive: true });
  writeFileSync(join(envDir, '.env'), `VITE_PB_URL=${pbUrl}\n`);
  for (const file of ['server.js', 'package.json']) copyFileSync(join(ROOT, file), join(runtime, file));
  for (const dir of ['server', 'src']) symlinkSync(join(ROOT, dir), join(runtime, dir));
  symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(runtime, 'node_modules'));
  const { checkpointRendererVersion } = await import(pathToFileURL(join(ROOT, 'server/checkpointVersion.js')).href);
  await build({
    configFile: false, root: ROOT, envDir, cacheDir: join(TMP, 'vite-cache'), publicDir: join(ROOT, 'public'),
    logLevel: 'error', plugins: [react()],
    define: { __CHECKPOINT_RENDERER_VERSION__: JSON.stringify(checkpointRendererVersion()) },
    worker: { format: 'es' }, resolve: { dedupe: ['tslib'] },
    build: { outDir: join(runtime, 'dist'), emptyOutDir: true },
  });
  return runtime;
}

async function startServer(runtime, env) {
  const dataDir = mkdtempSync(join(TMP, 'data-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: runtime,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: TMP, TMPDIR: tmpdir(), NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port),
      DATA_DIR: dataDir, ADMIN_KEY, AUTO_CLOSE: 'off', ROOM_BOTS: 'off',
      POCKETBASE_URL: '', AI_COLORING_ENABLED: '', OPENROUTER_API_KEY: '',
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_CHECKOUT_ENABLED: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', CHAT_GATE_ENABLED: '', FRIEND_MESSAGES_ENABLED: 'true',
      ...env,
    },
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const base = `http://127.0.0.1:${port}`;
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`server exited:\n${output.slice(-2000)}`);
    try { return (await fetch(`${base}/healthz`)).ok; } catch { return false; }
  }, 'the server to start', 30_000);
  return {
    base, ws: `ws://127.0.0.1:${port}`, output: () => output,
    async stop() {
      if (child.exitCode === null && !child.signalCode) {
        const gone = once(child, 'exit');
        child.kill('SIGTERM');
        await Promise.race([gone, sleep(10_000)]);
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function api(server) {
  return async (path, { id, method = 'GET', body, admin = false } = {}) => {
    const res = await fetch(server.base + path, {
      method,
      headers: { ...(id ? { authorization: `Bearer ${jwt(id)}` } : {}), ...(admin ? { 'x-admin-key': ADMIN_KEY } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
  };
}

const sockets = [];
async function joinRoom(server, room, id) {
  const client = new SimClient(server.ws, { room, token: jwt(id), name: id });
  sockets.push(client);
  await client.connect({ timeoutMs: 8000 });
  await client.waitFor((m) => m.type === 'history', { timeoutMs: 8000, label: `history of ${room}` });
  return client;
}

// ---- Browser helpers -----------------------------------------------------------------------------------------

let browser;
const contexts = [];
async function newPage(size, id) {
  const context = await browser.newContext({ viewport: size.viewport, isMobile: size.isMobile, hasTouch: size.hasTouch });
  contexts.push(context);
  if (id) {
    const token = jwt(id);
    await context.addInitScript(([tok, who]) => {
      localStorage.setItem('pocketbase_auth', JSON.stringify({
        token: tok, record: { id: who, collectionId: '_pb_users_auth_', collectionName: 'users', name: `Tester ${who}`, email: `${who}@example.test` },
      }));
    }, [token, id]);
  }
  // Every toast the studio shows, in order.
  await context.addInitScript(() => {
    window.__toasts = [];
    const seen = () => {
      const node = document.querySelector('.save-toast');
      const text = node?.textContent || '';
      if (text && window.__toasts[window.__toasts.length - 1] !== text) window.__toasts.push(text);
    };
    document.addEventListener('DOMContentLoaded', () => new window.MutationObserver(seen).observe(document.body, { subtree: true, childList: true, characterData: true }));
  });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('request', (request) => requests.push(new URL(request.url()).pathname));
  return { context, page, errors, requests };
}
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function tapSizes(locator) {
  return locator.evaluateAll((nodes) => nodes.filter((n) => n.offsetParent !== null).map((n) => {
    const r = n.getBoundingClientRect();
    return { text: (n.textContent || '').trim().slice(0, 24), h: Math.round(r.height), right: Math.round(r.right), vw: window.innerWidth };
  }));
}

// ---- Scenarios -----------------------------------------------------------------------------------------------

// Bob (per size) gets one of everything: a request from Cleo, an invitation and a mention from Ann, a message.
async function seedInbox(server, size) {
  const call = api(server);
  const s = size.name;
  const ids = { ann: `ann${s}`, bob: `bob${s}`, cleo: `cleo${s}` };
  const names = { ann: `Ann ${s}`, bob: `Bob ${s}`, cleo: `Cleo ${s}` };
  for (const who of ['ann', 'bob', 'cleo']) {
    const made = await call('/api/friends/profile', { id: ids[who], method: 'POST', body: { name: names[who] } });
    if (made.status !== 200) throw new Error(`profile ${who}: ${made.text}`);
    ids[`${who}Code`] = made.body.self.code;
  }
  await call('/api/friends/request', { id: ids.ann, method: 'POST', body: { code: ids.bobCode } });
  const accepted = await call('/api/friends/accept', { id: ids.bob, method: 'POST', body: { code: ids.annCode } });
  const friendRoom = accepted.body.friends[0].roomCode;
  await call('/api/friends/request', { id: ids.cleo, method: 'POST', body: { code: ids.bobCode } });
  // The mention: Bob visits the friend room and leaves; Ann names him there.
  const bobSock = await joinRoom(server, friendRoom, ids.bob);
  const annSock = await joinRoom(server, friendRoom, ids.ann);
  await bobSock.close();
  await sleep(150);
  const line = `hi @${names.bob} come see my dragon`;
  annSock.sendChat(line);
  await annSock.waitFor((m) => m.type === 'chat' && m.message === line, { timeoutMs: 6000 });
  // The invitation: Ann is in another room and invites Bob there.
  const inviteRoom = freshCode('INV');
  await joinRoom(server, inviteRoom, ids.ann);
  const invited = await call('/api/inbox/invite', { id: ids.ann, method: 'POST', body: { friend: ids.bobCode, room: inviteRoom } });
  if (invited.status !== 201) throw new Error(`invite: ${invited.text}`);
  const sent = await call(`/api/messages/${ids.bobCode}`, { id: ids.ann, method: 'POST', body: { text: 'see you soon' } });
  if (sent.status !== 201) throw new Error(`message: ${sent.text}`);
  await until(async () => (await call('/api/inbox', { id: ids.bob })).body?.mentions?.length === 1, 'the seeded mention');
  return { ids, names, friendRoom, inviteRoom, line };
}

async function navTile(page) {
  // Below 900 px the tile is inside the menu sheet: open it.
  const toggle = page.locator('button.site-nav-toggle');
  if (await page.evaluate(() => window.innerWidth < 900)) await toggle.click().catch(() => {});
  return page.locator('a.sn-messages');
}

async function inboxPage(server, size) {
  const tag = `[${size.name}]`;
  const data = await seedInbox(server, size);
  const call = api(server);
  const { ids, names } = data;
  const { page, errors, context } = await newPage(size, ids.bob);
  await page.goto(`${server.base}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.inbox-body', { timeout: 20_000 });
  const body = page.locator('.inbox-body');
  const text = await body.textContent();
  const headings = await body.locator('h2').allTextContents();
  check(`${tag} sections in order`, JSON.stringify(headings) === JSON.stringify(['Friend requests', 'Invitations', 'Mentions', 'Messages']), headings.join('|'));
  check(`${tag} request copy`, text.includes(`${names.cleo} wants to be friends.`));
  check(`${tag} invitation copy`, text.includes(`${names.ann} invited you to paint in a room.`));
  check(`${tag} mention copy and line`, text.includes(`${names.ann} mentioned you in a private room`) && text.includes(`“${data.line}”`));
  check(`${tag} messages row`, text.includes(names.ann) && text.includes('1 new') && text.includes('see you soon'));
  check(`${tag} the switch is on by default`, await page.locator('.inbox-toggle input').isChecked());
  check(`${tag} page title`, (await page.title()).startsWith('Inbox'), await page.title());
  const sizes = await tapSizes(page.locator('.inbox-body button, .inbox-body a.friends-primary, .inbox-toggle'));
  check(`${tag} every control is at least 44 px tall and on screen`, sizes.length >= 8 && sizes.every((b) => b.h >= 44 && b.right <= b.vw), JSON.stringify(sizes.filter((b) => b.h < 44 || b.right > b.vw)));
  check(`${tag} no sideways scroll`, (await sideways(page)) <= 0);
  await page.screenshot({ path: join(SHOTS, `inbox-page-${size.name}.png`), fullPage: true });
  // The nav: the Inbox tile with its badge (the read mark was posted, so the count is requests + message = 2).
  const tile = await navTile(page);
  await until(async () => (await tile.count()) === 1 && /Inbox/.test(await tile.textContent()), 'the Inbox tile');
  await until(async () => /2/.test(await tile.locator('.sn-badge').textContent().catch(() => '')), 'the badge after reading', 8000).catch(() => {});
  const badge = await tile.locator('.sn-badge').textContent().catch(() => '');
  check(`${tag} the nav shows Inbox with its badge, not Messages`, (await tile.getAttribute('href')) === '/inbox' && badge === '2', `badge ${badge}`);
  await page.screenshot({ path: join(SHOTS, `inbox-nav-${size.name}.png`) });
  if (await page.evaluate(() => window.innerWidth < 900)) await page.keyboard.press('Escape').catch(() => {});
  await page.goto(`${server.base}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.inbox-body', { timeout: 20_000 });
  // Dismiss the invitation.
  await page.locator('#inbox-invites ~ ul button', { hasText: 'Dismiss' }).click();
  await until(async () => (await page.locator('#inbox-invites').count()) === 0, 'the invitation to go');
  check(`${tag} Dismiss removes the invitation`, true);
  // Report the mention: a kind 'chat' user report for the room.
  await page.locator('.inbox-report').click();
  await until(async () => (await page.locator('.inbox-reported').count()) === 1, 'the Reported mark');
  const reports = (await call('/api/admin/reports', { admin: true })).body.reports.filter((r) => r.kind === 'chat' && r.source === 'user' && r.room === data.friendRoom);
  check(`${tag} Report files a chat report for the room`, reports.length === 1 && reports[0].chat.category === 'mention');
  // The switch.
  await page.locator('.inbox-toggle input').click();
  await until(async () => (await call('/api/inbox', { id: ids.bob })).body.prefs.mentions === false, 'the switch to save');
  await until(async () => !(await page.locator('.inbox-toggle input').isChecked()), 'the switch to show off', 6000).catch(() => {});
  check(`${tag} the mentions switch saves`, !(await page.locator('.inbox-toggle input').isChecked()));
  // Accept the request.
  await page.locator('#inbox-requests ~ ul button', { hasText: 'Accept' }).click();
  await until(async () => (await page.locator('#inbox-requests').count()) === 0, 'the request to go');
  check(`${tag} Accept makes friends and the request goes`, (await call('/api/friends', { id: ids.bob })).body.friends.some((f) => f.name === names.cleo));
  // The messages row opens /messages on that thread.
  await page.locator('.inbox-thread').click();
  await until(async () => new URL(page.url()).pathname === '/messages', 'the messages page');
  check(`${tag} a message row opens Messages on the thread`, await page.evaluate(() => window.history.state?.thread) === ids.annCode);
  // An account with nothing: the empty state.
  const empty = await newPage(size, `none${size.name}`);
  await empty.page.goto(`${server.base}/inbox`, { waitUntil: 'domcontentloaded' });
  await empty.page.waitForSelector('.inbox-body', { timeout: 20_000 });
  check(`${tag} the empty state`, (await empty.page.locator('.inbox-empty').textContent()) === 'Nothing new. 🎨');
  await empty.page.screenshot({ path: join(SHOTS, `inbox-empty-${size.name}.png`) });
  check(`${tag} no page errors on /inbox`, errors.length === 0 && empty.errors.length === 0, [...errors, ...empty.errors].join(' | '));
  await empty.context.close();
  await context.close();
  return data;
}

async function inviteSheet(server, size, data) {
  const tag = `[${size.name}] studio`;
  const { ids, names } = data;
  const room = freshCode('PRV');
  const { page, errors, context, requests } = await newPage(size, ids.ann);
  await page.goto(`${server.base}/join/${room}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('canvas'), null, { timeout: 30_000 });
  // Wait for the inbox state to be known (one ask per session, no timer).
  await until(async () => requests.includes('/api/inbox/unread'), 'the studio to ask the inbox once', 20_000);
  await sleep(800);
  const invite = page.locator('button.mp-chat-invite, button.mp-invite, button.fab-invite').filter({ visible: true }).first();
  await invite.click();
  const sheet = page.locator('.invite-friend-sheet');
  await sheet.waitFor({ timeout: 10_000 });
  check(`${tag}: Invite friends opens "Invite a friend"`, (await sheet.locator('h2').textContent()) === 'Invite a friend');
  await until(async () => (await sheet.locator('.invite-friend-list li').count()) >= 1, 'the friends list');
  const row = sheet.locator('.invite-friend-list li', { hasText: names.bob });
  check(`${tag}: the friend is listed with Send invite`, (await row.count()) === 1 && /Send invite/.test(await row.locator('button').textContent()));
  await row.locator('button').click();
  await until(async () => (await sheet.textContent()).includes(`Invitation sent to ${names.bob}.`), 'the sent note');
  check(`${tag}: Invitation sent`, true);
  const bobBox = (await api(server)('/api/inbox', { id: ids.bob })).body;
  check(`${tag}: the invitation is in the friend's inbox`, bobBox.invites.some((i) => i.room === room));
  const sizes = await tapSizes(sheet.locator('button'));
  check(`${tag}: sheet controls are tap-sized and on screen`, sizes.every((b) => b.h >= 44 && b.right <= b.vw), JSON.stringify(sizes));
  check(`${tag}: no sideways scroll with the sheet`, (await sideways(page)) <= 0);
  await sheet.screenshot({ path: join(SHOTS, `inbox-invite-sheet-${size.name}.png`) });
  await sheet.locator('button', { hasText: 'Copy link instead' }).click();
  await page.locator('.share-invite-sheet').waitFor({ timeout: 10_000 });
  check(`${tag}: Copy link instead opens the share sheet`, (await sheet.count()) === 0);
  await page.locator('.share-invite-close').click();
  // inbox_hint: Bob invites Ann while her studio is open; the frame carries nothing and a short note shows.
  const bobRoom = freshCode('BOB');
  await joinRoom(server, bobRoom, ids.bob);
  await api(server)('/api/inbox/invite', { id: ids.bob, method: 'POST', body: { friend: ids.annCode, room: bobRoom } });
  await until(async () => (await page.evaluate(() => window.__toasts)).includes('📬 Something new in your Inbox'), 'the inbox note', 8000);
  check(`${tag}: inbox_hint shows a short note`, true);
  // The 🔔 panel (desktop profile menu) links to the inbox.
  if (size.name === '1280') {
    await page.locator('.avatar-btn').click();
    const link = page.locator('.avatar-notifs-inbox').filter({ visible: true }).first();
    await link.waitFor({ timeout: 6000 });
    check(`${tag}: the 🔔 panel links to the inbox`, (await link.getAttribute('href')) === '/inbox' && /See your Inbox/.test(await link.textContent()), await link.textContent());
    await page.locator('.avatar-notifs').filter({ visible: true }).first().screenshot({ path: join(SHOTS, `inbox-bell-${size.name}.png`) });
  }
  check(`${tag}: the studio never polls the inbox on a timer`, requests.filter((p) => p === '/api/inbox/unread').length <= 3, String(requests.filter((p) => p === '/api/inbox/unread').length));
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await context.close();
}

// One poller per page (focus round 2, N5): with the inbox on, a signed-in site page asks the inbox and never friend
// messages, not even once while the session is first read.
async function onePoller(server, size, data) {
  const tag = `[${size.name}] one poller`;
  for (const path of ['/me', '/']) {
    const { page, errors, context, requests } = await newPage(size, data.ids.bob);
    await page.goto(`${server.base}${path}`, { waitUntil: 'domcontentloaded' });
    await until(async () => requests.includes('/api/inbox/unread'), `${path} to ask the inbox`, 20_000);
    await sleep(1500);
    const asked = { inbox: requests.filter((p) => p === '/api/inbox/unread').length, messages: requests.filter((p) => p === '/api/messages/unread').length };
    check(`${tag}: ${path} asks the inbox once and never friend messages`, asked.inbox === 1 && asked.messages === 0, JSON.stringify(asked));
    check(`${tag}: no page errors on ${path}`, errors.length === 0, errors.join(' | '));
    await context.close();
  }
}

async function inboxOff(server, size) {
  const tag = `[${size.name}] inbox off`;
  const call = api(server);
  const a = `offa${size.name}`;
  const b = `offb${size.name}`;
  const pa = await call('/api/friends/profile', { id: a, method: 'POST', body: { name: 'Off Ann' } });
  const pb = await call('/api/friends/profile', { id: b, method: 'POST', body: { name: 'Off Bob' } });
  await call('/api/friends/request', { id: a, method: 'POST', body: { code: pb.body.self.code } });
  await call('/api/friends/accept', { id: b, method: 'POST', body: { code: pa.body.self.code } });
  await call(`/api/messages/${pb.body.self.code}`, { id: a, method: 'POST', body: { text: 'hello' } });
  const { page, errors, context, requests } = await newPage(size, b);
  await page.goto(`${server.base}/inbox`, { waitUntil: 'domcontentloaded' });
  await page.locator('.inbox-state', { hasText: 'The inbox isn’t available right now.' }).waitFor({ timeout: 20_000 });
  check(`${tag}: /inbox says it is not available`, true);
  const tile = await navTile(page);
  await until(async () => (await tile.count()) === 1, 'the Messages tile', 10_000);
  check(`${tag}: the nav keeps Messages with its badge`, (await tile.getAttribute('href')) === '/messages' && (await tile.locator('.sn-badge').textContent().catch(() => '')) === '1');
  check(`${tag}: the inbox was asked once, then friend messages`, requests.filter((p) => p === '/api/inbox/unread').length === 1 && requests.includes('/api/messages/unread'));
  check(`${tag}: no page errors`, errors.length === 0, errors.join(' | '));
  await context.close();
}

let on;
let off;
try {
  await new Promise((done) => pocketbase.listen(0, '127.0.0.1', done));
  const pbUrl = `http://127.0.0.1:${pocketbase.address().port}`;
  const runtime = await buildRuntime(pbUrl);
  on = await startServer(runtime, { PB_URL: pbUrl, INBOX_ENABLED: 'true' });
  off = await startServer(runtime, { PB_URL: pbUrl, INBOX_ENABLED: '' });
  browser = await chromium.launch();
  for (const size of SIZES) {
    const data = await inboxPage(on, size);
    await inviteSheet(on, size, data);
    await onePoller(on, size, data);
    await inboxOff(off, size);
  }
} catch (error) {
  check('the run finished', false, error.stack || String(error));
  let n = 0;
  for (const context of contexts) for (const open of context.pages()) await open.screenshot({ path: join(SHOTS, `inbox-failure-${(n += 1)}.png`) }).catch(() => {});
} finally {
  for (const client of sockets) await client.close().catch(() => {});
  for (const context of contexts) await context.close().catch(() => {});
  await browser?.close().catch(() => {});
  await on?.stop();
  await off?.stop();
  pocketbase.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\ninbox-ui-verify: ${results.length - failed.length} of ${results.length} checks passed. Screenshots: ${SHOTS}`);
for (const dir of ['runtime', 'env', 'vite-cache']) rmSync(join(TMP, dir), { recursive: true, force: true });
if (typeof args.shots === 'string') rmSync(TMP, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
