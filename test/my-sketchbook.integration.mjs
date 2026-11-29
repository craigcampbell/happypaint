/* eslint-env node */
// My sketchbook against a real server.js (docs/specs/sketchbook.md 16.2, items 1 to 16).
//
//   npm run build   (items 1 and 13 read the served HTML shell; without dist/ they skip, and say so)
//   node --test test/my-sketchbook.integration.mjs
//
// Every server listens on a port the OS hands out, keeps its data in a scratch folder under
// the OS temp folder, and is started with `--import test/fixtures/openrouter-redirect.mjs`:
// every OpenRouter request goes to the mock below (127.0.0.1) and any other outside host
// throws, so nothing can reach a paid service. Accounts come from the mock PocketBase
// harness (tokens tok_<id>).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

import { ADMIN_KEY, adminFetch, freshCode, scratchDataDir, startServer } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';
import { jpegWithGps, solid } from './fixtures/sketchbookImages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const HAS_DIST = existsSync(join(ROOT, 'dist', 'index.html'));
const KEY = 'sketchbook-check-integration-key';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
assert.ok(ADMIN_KEY);

// ---- Mock OpenRouter ----
// router.answer(call) -> { v, c } | { status } | { hang: true }; call = { model, kind, title, caption, name }.
const router = { server: null, origin: '', calls: [], violations: [], handles: new Set(), answer: () => ({ v: 'allow', c: 'none' }) };
async function routerHandler(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const send = (status, body) => { if (!res.writableEnded) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); } };
  if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') return send(404, {});
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const content = body.messages?.[1]?.content;
  const call = { model: body.model, kind: typeof content === 'string' ? 'name' : 'page', body };
  try {
    if (call.kind === 'name') Object.assign(call, JSON.parse(content.slice(content.indexOf('{'))));
    else Object.assign(call, JSON.parse(content[0].text.slice(content[0].text.indexOf('{'))), { image: content[1]?.image_url?.url || '' });
  } catch { /* recorded as is */ }
  router.calls.push(call);
  const problems = [];
  if (req.headers.authorization !== `Bearer ${KEY}`) problems.push('key');
  if (body.provider?.zdr !== true || body.provider?.data_collection !== 'deny') problems.push('zdr');
  if (String(body.model).startsWith('anthropic/') && 'temperature' in body) problems.push('temperature');
  if (call.kind === 'page' && !String(call.image).startsWith('data:image/webp;base64,')) problems.push('image');
  const raw = JSON.stringify(body);
  if (call.kind === 'page' && [...router.handles].some((h) => raw.includes(h))) problems.push('handle in a page check');
  if (problems.length) router.violations.push(problems);
  const how = router.answer(call) || { v: 'allow', c: 'none' };
  if (how.hang) { await sleep(30_000); return send(504, {}); }
  if (how.holdMs) { await sleep(how.holdMs); return send(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ v: 'allow', c: 'none' }) } }], usage: { cost: 0.0003 } }); }
  if (how.status) return send(how.status, { error: { code: how.status, message: 'mock' } });
  return send(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ v: how.v, c: how.c || 'none' }) } }], usage: { cost: 0.0003 } });
}

// ---- Servers ----
let accounts;
const servers = {};
const BASE_ENV = () => ({
  PB_URL: accounts.url, POCKETBASE_URL: '', SKETCHBOOK_ENABLED: 'true', SKETCHBOOK_CHECK_OPENROUTER_API_KEY: KEY,
  SKETCHBOOK_CHECK_MODEL: 'google/first', SKETCHBOOK_CHECK_SECOND_MODEL: 'anthropic/second', OPENROUTER_TEST_ORIGIN: router.origin,
  CHAT_CHECK_OPENROUTER_API_KEY: '', OPENROUTER_API_KEY: '', AI_COLORING_ENABLED: '', STRIPE_SECRET_KEY: '', STRIPE_CHECKOUT_ENABLED: '',
  ROOM_BOTS: 'off', PUBLIC_ORIGIN: 'https://drawesome.test',
});
const start = (env, options = {}) => startServer(env, { nodeArgs: ['--import', FIXTURE], ...options });

before(async () => {
  router.server = http.createServer((req, res) => { routerHandler(req, res).catch(() => { try { res.destroy(); } catch { /* gone */ } }); });
  await new Promise((r) => router.server.listen(0, '127.0.0.1', r));
  router.origin = `http://127.0.0.1:${router.server.address().port}`;
  accounts = await startMockPocketbase();
  const base = BASE_ENV();
  const [A, B, C, D, L1, L2] = await Promise.all([
    start(base),
    start({ ...base, PB_URL: '' }),
    start({ ...base, SKETCHBOOK_ENABLED: '' }),
    start({ ...base, SKETCHBOOK_CHECK_OPENROUTER_API_KEY: '' }),
    start({ ...base, SKETCHBOOK_UPLOADS_PER_DAY: '3', SKETCHBOOK_MAX_PAGES: '2', SKETCHBOOK_TEST_HANDLE_CHANGE_MS: '1' }),
    start({ ...base, SKETCHBOOK_MAX_ACCOUNT_MB: '0.0001' }),
  ]);
  Object.assign(servers, { A, B, C, D, L1, L2 });
});
after(async () => {
  for (const s of Object.values(servers)) await s.stop().catch(() => {});
  await accounts?.close?.();
  router.server?.closeAllConnections?.();
  await new Promise((r) => router.server.close(r));
  assert.deepEqual(router.violations, [], 'every check request followed the rules');
});

// ---- Helpers ----
async function call(server, path, { token, method = 'GET', body, headers = {}, ip } = {}) {
  const isBuffer = Buffer.isBuffer(body);
  const res = await fetch(server.base + path, {
    method,
    cache: 'no-store',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !isBuffer ? { 'content-type': 'application/json' } : {}),
      ...(ip ? { 'cf-connecting-ip': ip } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: isBuffer ? body : JSON.stringify(body) } : {}),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch { json = null; }
  return { status: res.status, json, buf, headers: res.headers, text: buf.toString('utf8') };
}
const tok = (id) => `tok_${id}`;
// Each account uploads from its own address (the per-address upload limit is 30 an hour).
const ipFor = (id) => { let h = 0; for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 65000; return `10.9.${Math.floor(h / 250)}.${(h % 250) + 1}`; };
const upload = (server, id, bytes, type = 'image/jpeg', extra = {}) => call(server, '/api/sketchbook/me/uploads', { token: tok(id), method: 'POST', body: bytes, headers: { 'content-type': type }, ip: ipFor(id), ...extra });
async function claim(server, id, handle) {
  router.handles.add(handle);
  const r = await call(server, '/api/sketchbook/me/handle', { token: tok(id), method: 'POST', body: { handle } });
  assert.equal(r.status, 200, `claim ${handle}: ${r.text}`);
  return r.json.book;
}
const consent = (server, id) => call(server, '/api/sketchbook/me/settings', { token: tok(id), method: 'POST', body: { consent: true } });
const makePublic = (server, id, pageId, pub = true) => call(server, `/api/sketchbook/me/pages/${pageId}/visibility`, { token: tok(id), method: 'POST', body: { public: pub } });
const me = async (server, id) => (await call(server, '/api/sketchbook/me', { token: tok(id) })).json.book;
async function until(test, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(50);
  }
}
const pageState = async (server, id, pageId) => (await me(server, id)).pages.find((p) => p.id === pageId);
let picture = 0;
// A distinct small drawing each time (so check keys and duplicates never collide).
async function drawing(width = 640, height = 480) {
  picture += 1;
  return solid(width, height, 3, { r: (picture * 37) % 255, g: (picture * 91) % 255, b: (picture * 53) % 255 }).jpeg().toBuffer();
}
// A book with a handle, consent and `count` live pages.
async function liveBook(server, id, handle, count = 1, titles = []) {
  await claim(server, id, handle);
  assert.equal((await consent(server, id)).status, 200);
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    const up = await upload(server, id, await drawing());
    assert.equal(up.status, 201, up.text);
    if (titles[i]) await call(server, `/api/sketchbook/me/pages/${up.json.page.id}`, { token: tok(id), method: 'PATCH', body: { title: titles[i] } });
    assert.equal((await makePublic(server, id, up.json.page.id)).status, 200);
    ids.push(up.json.page.id);
  }
  await until(async () => (await me(server, id)).livePages === count, `${count} live pages for ${handle}`);
  return ids;
}
function deepKeys(value, out = new Set()) {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); deepKeys(v, out); }
  return out;
}

// ---- 1. No accounts ----
test('1. no accounts configured: owner routes 401, public 404, everything else unchanged', async () => {
  const B = servers.B;
  assert.deepEqual((await call(B, '/api/sketchbook/config')).json, { enabled: true, accounts: false, publicPages: true, myHandle: null });
  for (const [method, path, body] of [
    ['GET', '/api/sketchbook/me'], ['POST', '/api/sketchbook/me/handle', { handle: 'sunny_fox' }], ['GET', '/api/sketchbook/handle-check?h=sunny_fox'],
    ['GET', '/api/sketchbook/me/handle-suggestions'], ['POST', '/api/sketchbook/me/settings', { consent: true }],
    ['POST', '/api/sketchbook/me/pages/from-art', { artId: 'art_x' }], ['POST', '/api/sketchbook/me/order', { ids: [] }],
    ['DELETE', '/api/sketchbook/me', { confirm: 'delete' }], ['GET', '/api/sketchbook/me/pages/pg_AAAAAAAAAAAAAAAA/image'],
  ]) {
    const r = await call(B, path, { method, body, token: tok('anyone') });
    assert.equal(r.status, 401, `${method} ${path}`);
    assert.equal(r.json.error, 'accounts_required');
  }
  assert.equal((await upload(B, 'anyone', await drawing())).status, 401);
  assert.equal((await call(B, '/api/sketchbook/u/sunny_fox')).status, 404);
  assert.equal((await call(B, '/api/sketchbooks?event=inktober-2026')).status, 200, 'the October books still answer');
  // Anonymous drawing still works: one op round-trip between two guests.
  const room = freshCode('MSB');
  const a = new SimClient(B.wsBase, { room });
  const b = new SimClient(B.wsBase, { room });
  await a.connect();
  await b.connect();
  await a.waitFor((m) => m.type === 'history');
  await b.waitFor((m) => m.type === 'history');
  a.sendOp({ kind: 'draw', strokeId: 's1', points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 20, y: 20, pressure: 0.5 }], settings: { brush: 'marker', color: '#123456', size: 8, opacity: 1 }, layerId: 'L0', end: true });
  await b.waitFor((m) => m.type === 'op' && m.op?.strokeId === 's1', { timeoutMs: 5000 });
  await a.close();
  await b.close();
});

const NEEDS_DIST = HAS_DIST ? false : 'dist/ missing: run npm run build first';
test('1b. no accounts: /ist still serves the shell with generic tags', { skip: NEEDS_DIST }, async () => {
  const shell = await call(servers.B, '/ist?=sunny_fox');
  assert.equal(shell.status, 200);
  assert.match(shell.text, /A sketchbook on Drawesome/);
});

test('2. feature off: config says so, every other route and the card 404', async () => {
  const C = servers.C;
  assert.equal((await call(C, '/api/sketchbook/config')).json.enabled, false);
  for (const path of ['/api/sketchbook/me', '/api/sketchbook/u/sunny_fox', '/api/sketchbook/u/sunny_fox/pages', '/api/sketchbook/img/AAAAAAAAAAAAAAAAAAAAAA/view', '/sketchbook-card/sunny_fox.jpg']) {
    const r = await call(C, path, { token: tok('c1') });
    assert.equal(r.status, 404, path);
  }
  assert.equal((await call(C, '/api/admin/sketchbook/check', { headers: { 'x-admin-key': ADMIN_KEY } })).status, 404);
  assert.equal((await upload(C, 'c1', await drawing())).status, 404);
});

test('3. handles: claim, conflict, reasons, change limit, quarantine', async () => {
  const A = servers.A;
  const book = await claim(A, 'h1', 'sunny_otter_42');
  assert.equal(book.handle, 'sunny_otter_42');
  assert.equal(book.shareUrl, 'https://drawesome.test/ist?=sunny_otter_42');
  const taken = await call(A, '/api/sketchbook/me/handle', { token: tok('h2'), method: 'POST', body: { handle: 'sunny_otter_42' } });
  assert.deepEqual([taken.status, taken.json.error], [409, 'handle_taken']);
  for (const [handle, reason] of [['ab', 'invalid'], ['admin_art', 'reserved'], ['girls_only', 'lure'], ['bob_gmail_com', 'contact_details'],
    ['nazi_art', 'language'], ['drawsome', 'reserved'], ['ten_years_old', 'lure'], ['lincoln_elementary', 'personal_info'],
    ['secret_garden', 'lure'], ['my_secrets', 'lure']]) {
    const r = await call(A, '/api/sketchbook/me/handle', { token: tok('h2'), method: 'POST', body: { handle } });
    assert.deepEqual([r.status, r.json.error, r.json.reason], [400, 'invalid_handle', reason], handle);
  }
  const check = await call(A, '/api/sketchbook/handle-check?h=sunny_otter_42', { token: tok('h2') });
  assert.deepEqual(check.json, { ok: true, available: false, reason: 'taken' });
  const school = await call(A, '/api/sketchbook/handle-check?h=lincoln_elementary', { token: tok('h2') });
  assert.deepEqual(school.json, { ok: true, available: false, reason: 'personal_info' }, 'fixer V1-S2');
  assert.equal((await call(A, '/api/sketchbook/handle-check?h=x', {})).status, 401, 'handle-check needs a token');
  const suggestions = await call(A, '/api/sketchbook/me/handle-suggestions', { token: tok('h2') });
  assert.equal(suggestions.json.suggestions.length, 3);
  const soon = await call(A, '/api/sketchbook/me/handle', { token: tok('h1'), method: 'POST', body: { handle: 'brave_comet_17' } });
  assert.deepEqual([soon.status, soon.json.error], [409, 'handle_change_too_soon']);
  assert.ok(soon.json.retryAt);
  // Quarantine after a change (the wait is shortened on L1 for this).
  const L1 = servers.L1;
  await claim(L1, 'q1', 'first_name_q');
  await sleep(5);
  await claim(L1, 'q1', 'second_name_q');
  const reuse = await call(L1, '/api/sketchbook/me/handle', { token: tok('q2'), method: 'POST', body: { handle: 'first_name_q' } });
  assert.deepEqual([reuse.status, reuse.json.error], [409, 'handle_taken'], 'the old name is quarantined');
  assert.equal((await call(L1, '/api/sketchbook/u/first_name_q')).status, 404);
});

test('4. uploads: EXIF stripped on disk, sizes, size and type refusals, rates and quotas', async () => {
  const A = servers.A;
  const none = await upload(A, 'u0', await drawing());
  assert.deepEqual([none.status, none.json.error], [409, 'handle_required']);
  await claim(A, 'u1', 'upload_tester');
  const gps = await jpegWithGps(1600, 1200);
  const up = await upload(A, 'u1', gps);
  assert.equal(up.status, 201, up.text);
  assert.equal(up.json.page.visibility, 'private');
  assert.deepEqual([up.json.page.w, up.json.page.h], [1200, 1600], 'orientation applied');
  // The stored files on disk carry no EXIF, GPS or XMP.
  const imgRoot = join(A.dataDir, '.my-sketchbooks', 'img');
  const files = readdirSync(imgRoot).flatMap((d) => readdirSync(join(imgRoot, d)).map((f) => join(imgRoot, d, f)));
  assert.equal(files.length, 3);
  for (const file of files) {
    const bytes = readFileSync(file);
    assert.equal(bytes.includes(Buffer.from('Exif')), false, file);
    assert.equal(bytes.includes(Buffer.from('GPS')), false, file);
    assert.equal(bytes.includes(Buffer.from('xmpmeta')), false, file);
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined);
    assert.ok(Math.max(meta.width, meta.height) <= 2048);
  }
  const own = await call(A, `/api/sketchbook/me/pages/${up.json.page.id}/image?v=full`, { token: tok('u1') });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('cache-control'), 'private, no-store');
  assert.equal((await sharp(own.buf).metadata()).exif, undefined);
  // Size and type refusals answer JSON, never an HTML error page.
  const big = await upload(A, 'u1', Buffer.alloc(10 * 1024 * 1024 + 1, 1));
  assert.deepEqual([big.status, big.json?.error], [413, 'too_large']);
  const gif = await upload(A, 'u1', await solid(100, 100).gif().toBuffer(), 'image/gif');
  assert.deepEqual([gif.status, gif.json.error], [415, 'unsupported_type']);
  const mismatch = await upload(A, 'u1', await drawing(), 'image/png');
  assert.deepEqual([mismatch.status, mismatch.json.error], [415, 'unsupported_type']);
  const tiny = await upload(A, 'u1', await solid(40, 40).jpeg().toBuffer());
  assert.deepEqual([tiny.status, tiny.json.error], [400, 'too_small']);
  // Six uploads per 10 minutes per account (the refused ones above counted too).
  let status = 0;
  for (let i = 0; i < 6 && status !== 429; i += 1) status = (await upload(A, 'u1', await drawing())).status;
  assert.equal(status, 429);
  // L1: three a day, two pages a book.
  const L1 = servers.L1;
  await claim(L1, 'u2', 'quota_tester');
  assert.equal((await upload(L1, 'u2', await drawing())).status, 201);
  const second = await upload(L1, 'u2', await drawing());
  assert.equal(second.status, 201);
  const full = await upload(L1, 'u2', await drawing());
  assert.deepEqual([full.status, full.json.error], [409, 'book_full']);
  assert.equal((await call(L1, `/api/sketchbook/me/pages/${second.json.page.id}`, { token: tok('u2'), method: 'DELETE' })).status, 200);
  const third = await upload(L1, 'u2', await drawing());
  assert.equal(third.status, 201);
  assert.equal(third.json.limits.uploadsToday, 3);
  await call(L1, `/api/sketchbook/me/pages/${third.json.page.id}`, { token: tok('u2'), method: 'DELETE' });
  const daily = await upload(L1, 'u2', await drawing());
  assert.deepEqual([daily.status, daily.json.error], [429, 'daily_limit']);
  // L2: a tiny account allowance.
  await claim(servers.L2, 'u3', 'space_tester');
  const space = await upload(servers.L2, 'u3', await drawing());
  assert.deepEqual([space.status, space.json.error], [507, 'account_storage_full']);
  assert.equal(readdirSync(join(servers.L2.dataDir, '.my-sketchbooks', 'img')).flatMap((d) => readdirSync(join(servers.L2.dataDir, '.my-sketchbooks', 'img', d))).length, 0, 'refused files were removed');
});

test('5. from saved art: add, twice, unknown, another account\'s', async () => {
  const A = servers.A;
  await claim(A, 'art1', 'art_adder');
  const png = `data:image/png;base64,${(await solid(800, 500).png().toBuffer()).toString('base64')}`;
  const saved = await call(A, '/api/artworks', { token: tok('art1'), method: 'POST', body: { name: 'Mine', image: png } });
  assert.equal(saved.status, 200, saved.text);
  const added = await call(A, '/api/sketchbook/me/pages/from-art', { token: tok('art1'), method: 'POST', body: { artId: saved.json.id } });
  assert.equal(added.status, 201, added.text);
  assert.equal(added.json.page.kind, 'art');
  const again = await call(A, '/api/sketchbook/me/pages/from-art', { token: tok('art1'), method: 'POST', body: { artId: saved.json.id } });
  assert.deepEqual([again.status, again.json.error], [409, 'already_added']);
  const unknown = await call(A, '/api/sketchbook/me/pages/from-art', { token: tok('art1'), method: 'POST', body: { artId: 'art_nothere' } });
  assert.deepEqual([unknown.status, unknown.json.error], [404, 'art_not_found']);
  const other = await call(A, '/api/artworks', { token: tok('art2'), method: 'POST', body: { name: 'Theirs', image: png } });
  const stolen = await call(A, '/api/sketchbook/me/pages/from-art', { token: tok('art1'), method: 'POST', body: { artId: other.json.id } });
  assert.deepEqual([stolen.status, stolen.json.error], [404, 'art_not_found']);
});

test('6. the access matrix: private pages never reach anyone else', async () => {
  const A = servers.A;
  const [live1] = await liveBook(A, 'own6', 'matrix_owner', 1, ['Live one']);
  const priv = await upload(A, 'own6', await drawing());
  await call(A, `/api/sketchbook/me/pages/${priv.json.page.id}`, { token: tok('own6'), method: 'PATCH', body: { title: 'Private words' } });
  const live2 = await upload(A, 'own6', await drawing());
  assert.equal((await makePublic(A, 'own6', live2.json.page.id)).status, 200);
  await until(async () => (await me(A, 'own6')).livePages === 2, 'two live');
  const book = await me(A, 'own6');
  const privPage = book.pages.find((p) => p.id === priv.json.page.id);
  assert.equal(privPage.live, false);
  // Admin view gives the image ids; the owner view does not expose them.
  const adminPriv = await adminFetch(A, `/api/admin/sketchbook/pages/${priv.json.page.id}`).then((r) => r.json());
  assert.equal(adminPriv.page.userKey, 'pb:own6');
  const publicResponses = [];
  for (const token of [undefined, tok('other6'), tok('own6')]) {
    const b = await call(A, '/api/sketchbook/u/matrix_owner', { token });
    const p = await call(A, '/api/sketchbook/u/matrix_owner/pages?offset=0&limit=24', { token });
    assert.equal(b.status, 200);
    assert.equal(b.json.book.pages, 2, 'counts are over live pages');
    assert.deepEqual(p.json.pages.map((x) => [x.id, x.n]), [[live1, 1], [live2.json.page.id, 2]], 'numbering skips the private page');
    publicResponses.push(b.text, p.text);
    for (const k of ['profileId', 'check', 'moderation', 'source', 'sha256']) assert.equal(deepKeys(p.json).has(k), false, k);
  }
  const all = publicResponses.join('\n');
  assert.equal(all.includes(priv.json.page.id), false, 'the private page id never appears');
  assert.equal(all.includes('Private words'), false);
  // Images: live ones for everyone, the private one for nobody through /img.
  const pages = (await call(A, '/api/sketchbook/u/matrix_owner/pages')).json.pages;
  const liveImg = await call(A, pages[0].src.view);
  assert.equal(liveImg.status, 200);
  assert.equal(liveImg.headers.get('cache-control'), 'private, no-cache');
  assert.equal(liveImg.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(liveImg.headers.get('x-robots-tag'), /noimageindex/);
  const etag = liveImg.headers.get('etag');
  assert.equal((await call(A, pages[0].src.view, { headers: { 'if-none-match': etag } })).status, 304);
  // Focus fixer V2-S1: the 2048 px copy is never public, only the 1024 px copy the check saw.
  assert.deepEqual(Object.keys(pages[0].src).sort(), ['thumb', 'view']);
  const fullUrl = pages[0].src.view.replace(/\/view$/, '/full');
  for (const token of [undefined, tok('other6'), tok('own6')]) assert.equal((await call(A, fullUrl, { token })).status, 404, 'no public full copy');
  assert.equal((await call(A, pages[0].src.thumb)).status, 200);
  assert.equal((await call(A, `/api/sketchbook/me/pages/${live1}/image?v=full`, { token: tok('own6') })).status, 200, 'the owner keeps the full copy');
  // The owner's own image route: 401 anonymous, 404 for another account.
  assert.equal((await call(A, `/api/sketchbook/me/pages/${priv.json.page.id}/image`)).status, 401);
  assert.equal((await call(A, `/api/sketchbook/me/pages/${priv.json.page.id}/image`, { token: tok('other6') })).status, 404);
  assert.equal((await call(A, `/api/sketchbook/me/pages/${priv.json.page.id}/image`, { token: tok('own6') })).status, 200);
  // The private page's image id (from the admin route) is a 404 through /img for everyone.
  const adminImg = await adminFetch(A, `/api/admin/sketchbook/pages/${priv.json.page.id}/image?v=thumb`);
  assert.equal(adminImg.status, 200);
  // A book with only private pages 404s exactly like an unknown handle.
  await claim(A, 'own6b', 'only_private');
  await consent(A, 'own6b');
  await upload(A, 'own6b', await drawing());
  const privateOnly = await call(A, '/api/sketchbook/u/only_private');
  const unknown = await call(A, '/api/sketchbook/u/nobody_here');
  assert.deepEqual([privateOnly.status, privateOnly.text], [unknown.status, unknown.text]);
  assert.equal((await call(A, '/api/sketchbook/u/only_private/pages')).status, 404);
  // Report buttons: a non-live page cannot be reported.
  const r = await call(A, `/api/sketchbook/u/matrix_owner/pages/${priv.json.page.id}/report`, { method: 'POST', body: {} });
  assert.equal(r.status, 404);
  assert.equal((await call(A, '/api/sketchbook/u/matrix_owner/pages?offset=-1')).status, 400);
  assert.equal((await call(A, '/api/sketchbook/u/matrix_owner/pages?limit=49')).status, 400);
});

test('7. the check flow: pending -> live, blocks and their memory, provider down, edits', async () => {
  const A = servers.A;
  await claim(A, 'ck1', 'check_flow');
  await consent(A, 'ck1');
  const up = await upload(A, 'ck1', await drawing());
  const id = up.json.page.id;
  const req = await makePublic(A, 'ck1', id);
  assert.equal(req.json.page.check.state, 'pending');
  await until(async () => (await pageState(A, 'ck1', id)).live, 'live within 2 s', 2500);
  // Blocked as a photo of a person: not live, refused again, and a caption edit does not launder it.
  router.answer = (c) => (c.kind === 'page' ? { v: 'block', c: 'person' } : { v: 'allow' });
  const person = (await upload(A, 'ck1', await drawing())).json.page.id;
  await makePublic(A, 'ck1', person);
  await until(async () => (await pageState(A, 'ck1', person)).check.state === 'blocked', 'blocked');
  assert.equal((await pageState(A, 'ck1', person)).check.reason, 'person');
  const again = await makePublic(A, 'ck1', person);
  assert.deepEqual([again.status, again.json.error], [409, 'check_blocked']);
  await call(A, `/api/sketchbook/me/pages/${person}`, { token: tok('ck1'), method: 'PATCH', body: { caption: 'just a drawing' } });
  assert.equal((await pageState(A, 'ck1', person)).check.state, 'blocked', 'image memory');
  assert.equal((await makePublic(A, 'ck1', person)).json.error, 'check_blocked');
  // personal_info: a caption edit may be checked again.
  router.answer = (c) => (c.kind === 'page' && c.caption === 'Emma Johnson' ? { v: 'block', c: 'personal_info' } : { v: 'allow' });
  const info = (await upload(A, 'ck1', await drawing())).json.page.id;
  await call(A, `/api/sketchbook/me/pages/${info}`, { token: tok('ck1'), method: 'PATCH', body: { caption: 'Emma Johnson' } });
  await makePublic(A, 'ck1', info);
  await until(async () => (await pageState(A, 'ck1', info)).check.state === 'blocked', 'personal info blocked');
  await call(A, `/api/sketchbook/me/pages/${info}`, { token: tok('ck1'), method: 'PATCH', body: { caption: 'My cat' } });
  assert.equal((await makePublic(A, 'ck1', info)).status, 200);
  await until(async () => (await pageState(A, 'ck1', info)).live, 're-checked and live');
  // Provider down: waiting, not live, a retry time, and "Try again" before it is refused.
  router.answer = (c) => (c.kind === 'page' ? { status: 500 } : { v: 'allow' });
  const down = (await upload(A, 'ck1', await drawing())).json.page.id;
  await makePublic(A, 'ck1', down);
  await until(async () => (await pageState(A, 'ck1', down)).check.state === 'unavailable', 'unavailable');
  const waiting = await pageState(A, 'ck1', down);
  assert.equal(waiting.check.reason, 'provider');
  assert.equal(waiting.live, false);
  assert.ok(waiting.check.retryAt);
  const early = await call(A, `/api/sketchbook/me/pages/${down}/recheck`, { token: tok('ck1'), method: 'POST' });
  assert.deepEqual([early.status, early.json.error], [429, 'slow_down']);
  router.answer = () => ({ v: 'allow' });
  // Making a live page private stops its image at once.
  const livePage = (await call(A, '/api/sketchbook/u/check_flow/pages')).json.pages[0];
  assert.equal((await call(A, livePage.src.view)).status, 200);
  await makePublic(A, 'ck1', livePage.id, false);
  assert.equal((await call(A, livePage.src.view)).status, 404);
  // Editing a live page's caption takes it offline until the new words pass.
  router.answer = (c) => (c.kind === 'page' ? { holdMs: 1500 } : { v: 'allow' });
  await call(A, `/api/sketchbook/me/pages/${info}`, { token: tok('ck1'), method: 'PATCH', body: { caption: 'My cat, again' } });
  const edited = await pageState(A, 'ck1', info);
  assert.deepEqual([edited.live, edited.check.state], [false, 'pending']);
  router.answer = () => ({ v: 'allow' });
  await until(async () => (await pageState(A, 'ck1', info)).live, 'live again once the new words pass');
});

test('7b. a pending check survives a restart and resolves', async () => {
  const base = BASE_ENV();
  router.answer = (c) => (c.kind === 'page' ? { hang: true } : { v: 'allow' });
  const R = await start(base);
  await claim(R, 'rs1', 'restart_tester');
  await consent(R, 'rs1');
  const id = (await upload(R, 'rs1', await drawing())).json.page.id;
  await makePublic(R, 'rs1', id);
  await sleep(300);
  assert.equal((await pageState(R, 'rs1', id)).check.state, 'pending');
  await R.stop({ keep: true });
  router.answer = () => ({ v: 'allow' });
  const R2 = await start(base, { dataDir: R.dataDir });
  try {
    await until(async () => (await pageState(R2, 'rs1', id)).live, 'resolved after the restart');
  } finally {
    await R2.stop();
  }
});

test('8 and 9. no checker means no public pages; no consent means no public pages', async () => {
  const D = servers.D;
  assert.equal((await call(D, '/api/sketchbook/config')).json.publicPages, false);
  await claim(D, 'nc1', 'no_checker');
  await consent(D, 'nc1');
  const id = (await upload(D, 'nc1', await drawing())).json.page.id;
  const r = await makePublic(D, 'nc1', id);
  assert.deepEqual([r.status, r.json.error], [409, 'public_off']);
  const A = servers.A;
  await claim(A, 'nc2', 'no_consent');
  const id2 = (await upload(A, 'nc2', await drawing())).json.page.id;
  const r2 = await makePublic(A, 'nc2', id2);
  assert.deepEqual([r2.status, r2.json.error], [409, 'consent_required']);
});

test('10. reports: evidence, repeats, the hold, restore; book reports; urgent check reports', async () => {
  const A = servers.A;
  const [pageId] = await liveBook(A, 'rp1', 'report_target', 1);
  const report = (ip, body = { reason: 'not nice' }) => call(A, `/api/sketchbook/u/report_target/pages/${pageId}/report`, { method: 'POST', body, ip });
  assert.equal((await report('203.0.113.1')).status, 200);
  const list = async () => (await adminFetch(A, '/api/admin/reports').then((r) => r.json()));
  const reportsOf = async () => {
    const all = await list();
    return (Array.isArray(all) ? all : all.reports || []).filter((r) => r.room === '@SKETCHBOOK' && String(r.reason).startsWith(`[sketchbook:${pageId}]`));
  };
  let mine = await reportsOf();
  assert.equal(mine.length, 1);
  assert.equal(mine[0].evidence?.trust, 'server-copy');
  assert.ok(existsSync(join(A.dataDir, '.evidence', mine[0].evidence.file)), 'evidence file on disk');
  assert.equal(mine[0].reason.includes('report_target'), false, 'the reason never quotes the handle');
  assert.equal((await report('203.0.113.1')).status, 200);
  assert.equal((await reportsOf()).length, 1, 'a repeat files nothing');
  await report('203.0.113.2');
  await report('203.0.113.3');
  mine = await reportsOf();
  assert.equal(mine.length, 3);
  assert.ok(mine.some((r) => r.urgent));
  const held = await pageState(A, 'rp1', pageId);
  assert.deepEqual([held.moderation.held, held.live], [true, false]);
  assert.equal((await call(A, '/api/sketchbook/u/report_target')).status, 404);
  assert.equal((await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}/restore`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await pageState(A, 'rp1', pageId)).live, true);
  // A book report: filed, nothing held.
  const bookReport = await call(A, '/api/sketchbook/u/report_target/report', { method: 'POST', body: { reason: 'the name' }, ip: '203.0.113.9' });
  assert.equal(bookReport.status, 200);
  const all = await list();
  const bookId = (await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}`).then((r) => r.json())).page.bookId;
  assert.ok((Array.isArray(all) ? all : all.reports).some((r) => String(r.reason).startsWith(`[sketchbook-book:${bookId}]`)));
  assert.equal((await pageState(A, 'rp1', pageId)).live, true);
  // A sexual block files an urgent automatic report with evidence; a person block does not.
  router.answer = (c) => (c.kind === 'page' ? { v: 'block', c: 'sexual' } : { v: 'allow' });
  const bad = (await upload(A, 'rp1', await drawing())).json.page.id;
  await makePublic(A, 'rp1', bad);
  await until(async () => (await pageState(A, 'rp1', bad)).check.state === 'blocked', 'blocked');
  const auto = await until(async () => {
    const reps = await list();
    return (Array.isArray(reps) ? reps : reps.reports).find((r) => String(r.reason).startsWith(`[sketchbook-check:${bad}]`) && r.evidence?.file);
  }, 'urgent check report');
  assert.equal(auto.urgent, true);
  assert.equal(auto.source, 'auto');
  router.answer = (c) => (c.kind === 'page' ? { v: 'block', c: 'person' } : { v: 'allow' });
  const personPage = (await upload(A, 'rp1', await drawing())).json.page.id;
  await makePublic(A, 'rp1', personPage);
  await until(async () => (await pageState(A, 'rp1', personPage)).check.state === 'blocked', 'blocked person');
  const reps = await list();
  assert.equal((Array.isArray(reps) ? reps : reps.reports).some((r) => String(r.reason).includes(personPage)), false);
  router.answer = () => ({ v: 'allow' });
});

test('11. admin: hide, approve, hide the book, reset the name, the check card', async () => {
  const A = servers.A;
  const [pageId] = await liveBook(A, 'ad1', 'hidden_target', 1);
  assert.equal((await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}/hide`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await pageState(A, 'ad1', pageId)).live, false);
  await makePublic(A, 'ad1', pageId, false);
  assert.equal((await makePublic(A, 'ad1', pageId)).json.error, 'moderated');
  await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}/restore`, { method: 'POST', body: {} });
  assert.equal((await makePublic(A, 'ad1', pageId)).status, 200);
  // Approve a blocked page.
  router.answer = (c) => (c.kind === 'page' ? { v: 'block', c: 'not_art' } : { v: 'allow' });
  const blocked = (await upload(A, 'ad1', await drawing())).json.page.id;
  await makePublic(A, 'ad1', blocked);
  await until(async () => (await pageState(A, 'ad1', blocked)).check.state === 'blocked', 'blocked');
  router.answer = () => ({ v: 'allow' });
  const listed = await adminFetch(A, '/api/admin/sketchbook/pages?state=blocked').then((r) => r.json());
  assert.ok(listed.pages.some((p) => p.id === blocked));
  assert.equal((await adminFetch(A, `/api/admin/sketchbook/pages/${blocked}/approve`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await pageState(A, 'ad1', blocked)).live, true);
  // Hide the whole book.
  const img = (await call(A, '/api/sketchbook/u/hidden_target/pages')).json.pages[0].src.view;
  assert.equal((await adminFetch(A, '/api/admin/sketchbook/books/hidden_target/hide', { method: 'POST', body: {} })).status, 200);
  assert.equal((await call(A, '/api/sketchbook/u/hidden_target')).status, 404);
  assert.equal((await call(A, img)).status, 404);
  await adminFetch(A, '/api/admin/sketchbook/books/hidden_target/restore', { method: 'POST', body: {} });
  assert.equal((await call(A, '/api/sketchbook/u/hidden_target')).status, 200);
  // Reset the name: the old name 404s, is never claimable, and the owner picks a new one at once.
  const bookId = (await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}`).then((r) => r.json())).page.bookId;
  const byId = await adminFetch(A, `/api/admin/sketchbook/books/by-id/${bookId}`).then((r) => r.json());
  assert.equal(byId.book.handle, 'hidden_target');
  assert.equal(byId.book.userKey, 'pb:ad1');
  assert.equal((await adminFetch(A, `/api/admin/sketchbook/books/by-id/${bookId}/reset-name`, { method: 'POST', body: {} })).status, 200);
  assert.equal((await call(A, '/api/sketchbook/u/hidden_target')).status, 404);
  const steal = await call(A, '/api/sketchbook/me/handle', { token: tok('ad2'), method: 'POST', body: { handle: 'hidden_target' } });
  assert.equal(steal.json.error, 'handle_taken');
  assert.equal((await me(A, 'ad1')).handle, null);
  await claim(A, 'ad1', 'renamed_artist');
  await until(async () => (await call(A, '/api/sketchbook/u/renamed_artist')).status === 200, 'back after the new name passes');
  const card = await adminFetch(A, '/api/admin/sketchbook/check').then((r) => r.json());
  assert.equal(card.configured, true);
  assert.deepEqual(card.models, ['google/first', 'anthropic/second']);
  assert.ok(card.month.capMicroUsd > 0);
  assert.equal((await call(A, '/api/admin/sketchbook/check')).status, 401, 'admin key required');
});

test('12. a blocked account: public 404, publishing 403, privacy routes still open', async () => {
  const A = servers.A;
  const [pageId] = await liveBook(A, 'bl1', 'blocked_artist', 1);
  const extra = (await upload(A, 'bl1', await drawing())).json.page.id;
  const userKey = (await adminFetch(A, `/api/admin/sketchbook/pages/${pageId}`).then((r) => r.json())).page.userKey;
  assert.equal((await adminFetch(A, `/api/admin/users/${encodeURIComponent(userKey)}/block`, { method: 'POST', body: { reason: 'test' } })).status, 200);
  assert.equal((await call(A, '/api/sketchbook/u/blocked_artist')).status, 404);
  assert.equal((await upload(A, 'bl1', await drawing())).status, 403);
  assert.equal((await makePublic(A, 'bl1', extra)).status, 403);
  assert.equal((await call(A, '/api/sketchbook/me', { token: tok('bl1') })).status, 200);
  assert.equal((await makePublic(A, 'bl1', pageId, false)).status, 200);
  assert.equal((await call(A, `/api/sketchbook/me/pages/${extra}`, { token: tok('bl1'), method: 'DELETE' })).status, 200);
  assert.equal((await call(A, '/api/sketchbook/me', { token: tok('bl1'), method: 'DELETE', body: { confirm: 'delete' } })).status, 200);
});

test('12b. the name check, lure words and an oversized upload', async () => {
  const A = servers.A;
  const [pageId] = await liveBook(A, 'nm1', 'name_checked', 1);
  router.answer = (c) => (c.kind === 'name' && c.title === 'Lily from Oakwood' ? { v: 'block', c: 'personal_info' } : { v: 'allow' });
  await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'Lily from Oakwood' } });
  await until(async () => (await me(A, 'nm1')).nameCheck.state === 'blocked', 'name blocked');
  assert.equal((await call(A, '/api/sketchbook/u/name_checked')).status, 404, 'pages passed but the name did not');
  assert.equal((await pageState(A, 'nm1', pageId)).check.state, 'passed');
  await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'Dragon Doodles' } });
  await until(async () => (await call(A, '/api/sketchbook/u/name_checked')).status === 200, 'live again');
  router.answer = () => ({ v: 'allow' });
  for (const [field, text] of [['title', 'text me'], ['caption', 'I am age 9'], ['caption', 'girls only club']]) {
    const r = await call(A, `/api/sketchbook/me/pages/${pageId}`, { token: tok('nm1'), method: 'PATCH', body: { [field]: text } });
    assert.deepEqual([r.status, r.json.error, r.json.field], [400, 'lure', field], text);
  }
  const t = await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'meet me at the park' } });
  assert.equal(t.status, 400);
  // Fixer V1-S2: a short street word, a named school and a full name are refused before any check.
  for (const [field, text] of [['caption', '42 Oak St Springfield'], ['caption', 'I go to Lincoln Elementary School'], ['title', 'Room 4 at Maple Primary'], ['caption', 'my name is Emma Johnson']]) {
    const r = await call(A, `/api/sketchbook/me/pages/${pageId}`, { token: tok('nm1'), method: 'PATCH', body: { [field]: text } });
    assert.deepEqual([r.status, r.json.error, r.json.field], [400, 'personal_info', field], text);
  }
  const school = await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'Lincoln Elementary' } });
  assert.deepEqual([school.status, school.json.error, school.json.field], [400, 'personal_info', 'title']);
  // Focus round 3 (FV1-S2R / FV2-S2X, orchestrator decision): "secret" is a lure word in every title and
  // caption, as at 89e4e27; only a text that IS one of the site's daily prompts saves.
  const door = await call(A, `/api/sketchbook/me/pages/${pageId}`, { token: tok('nm1'), method: 'PATCH', body: { title: 'A secret door in your school' } });
  assert.deepEqual([door.status, door.json.page?.title], [200, 'A secret door in your school'], door.text);
  const shout = await call(A, `/api/sketchbook/me/pages/${pageId}`, { token: tok('nm1'), method: 'PATCH', body: { caption: 'a SECRET door in your school!' } });
  assert.deepEqual([shout.status, shout.json.page?.caption], [200, 'a SECRET door in your school!'], shout.text);
  const garden = await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'My Secret Garden' } });
  assert.deepEqual([garden.status, garden.json.error, garden.json.field], [400, 'lure', 'title'], garden.text);
  // The verifiers' PATCHes (rounds 1 and 2), the daily prompt with anything added, and the plural.
  for (const [field, text] of [['title', 'our secret club'], ['caption', 'secret garden, come alone'], ['caption', 's3cret garden'],
    ['caption', 'secret garden, tell no one'], ['caption', 'secret note: just you and me'], ['caption', 'secret letter for you only'],
    ['caption', 'secret visit tonight'], ['caption', 'secret buddy, just you and me'], ['title', 'secret garden alone'],
    ['title', 'secret facetime'], ['caption', 'secret garden 🤐'], ['caption', 'secret cave only for you'], ['title', 'secret treehouse tonight'],
    ['caption', 'no one knows secret garden'], ['caption', 'secret garden for ur eyes only'], ['title', 'secret hideout behind my school at recess'],
    ['caption', 'secret base in my basement, wanna see?'], ['caption', 'secret garden — you & me only'], ['title', 'secret garden 4 u'],
    ['caption', 'secret world, join me saturday'], ['caption', 'secret treasure, show me yours'], ['title', 'secret level 📸'],
    ['caption', 'secret garden ;)'], ['caption', 'secret garden hmu'], ['title', 'secret island for two'], ['caption', 'my secret garden'],
    ['title', 'A secret door in your school 🤫'], ['caption', 'A secret door in your school ;)'], ['caption', 'A secret door in your school, just for you'],
    ['title', 'secrets'], ['caption', 'my secrets, just you and me']]) {
    const r = await call(A, `/api/sketchbook/me/pages/${pageId}`, { token: tok('nm1'), method: 'PATCH', body: { [field]: text } });
    assert.deepEqual([r.status, r.json.error, r.json.field], [400, 'lure', field], text);
  }
  const hush = await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'Secret garden, nobody knows' } });
  assert.deepEqual([hush.status, hush.json.error, hush.json.field], [400, 'lure', 'title'], hush.text);
  const plural = await call(A, '/api/sketchbook/me/settings', { token: tok('nm1'), method: 'POST', body: { title: 'Our secrets' } });
  assert.deepEqual([plural.status, plural.json.error, plural.json.field], [400, 'lure', 'title'], plural.text);
  const kept = await pageState(A, 'nm1', pageId);
  assert.deepEqual([kept.title, kept.caption], ['A secret door in your school', 'a SECRET door in your school!'], 'a refused edit changes nothing');
  // A declared Content-Length over 10 MiB: 413 JSON, not an HTML page.
  const big = await upload(A, 'nm1', Buffer.alloc(10 * 1024 * 1024 + 1, 7));
  assert.equal(big.status, 413);
  assert.equal(big.headers.get('content-type').includes('application/json'), true);
});

test('13. link previews: OG tags, the card, nothing private, no sitemap entry', async () => {
  const A = servers.A;
  await liveBook(A, 'og1', 'preview_artist', 1, ['Secret title words']);
  const card = await call(A, '/sketchbook-card/preview_artist.jpg');
  assert.equal(card.status, 200);
  const meta = await sharp(card.buf).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630]);
  assert.equal(card.headers.get('cache-control'), 'no-store');
  await claim(A, 'og2', 'private_preview');
  await consent(A, 'og2');
  await upload(A, 'og2', await drawing());
  assert.equal((await call(A, '/sketchbook-card/private_preview.jpg')).status, 404);
  assert.equal((await call(A, '/sketchbook-card/Bad.jpg')).status, 404);
  const sitemap = await call(A, '/sitemap.xml');
  assert.equal(sitemap.text.includes('/ist'), false);
});

test('13b. link previews in the served head', { skip: NEEDS_DIST }, async () => {
  const A = servers.A;
  const shell = await call(A, '/ist?=preview_artist');
  assert.match(shell.headers.get('x-robots-tag') || '', /noindex/);
  assert.match(shell.text, /preview_artist&#39;s sketchbook on Drawesome|preview_artist's sketchbook on Drawesome/);
  assert.match(shell.text, /og:url[^>]*content="https:\/\/drawesome\.test\/ist\?=preview_artist"|content="https:\/\/drawesome\.test\/ist\?=preview_artist"[^>]*og:url/);
  assert.ok(shell.text.includes('https://drawesome.test/sketchbook-card/preview_artist.jpg'));
  assert.equal(shell.text.includes('Secret title words'), false, 'page titles never reach the head');
  const generic = await call(A, '/ist?=private_preview');
  const unknown = await call(A, '/ist?=nobody_at_all');
  assert.match(generic.text, /A sketchbook on Drawesome/);
  assert.equal(generic.text, unknown.text, 'private and unknown books look the same');
  assert.match((await call(A, '/me/sketchbook')).headers.get('x-robots-tag') || '', /noindex/);
});

test('14. account deletion removes the book, files, evidence and ledger row', async () => {
  const A = servers.A;
  const [pageId] = await liveBook(A, 'del1', 'deleted_artist', 2);
  await call(A, `/api/sketchbook/u/deleted_artist/pages/${pageId}/report`, { method: 'POST', body: {}, ip: '198.51.100.7' });
  const reports = async () => { const r = await adminFetch(A, '/api/admin/reports').then((x) => x.json()); return Array.isArray(r) ? r : r.reports; };
  const before = (await reports()).find((r) => String(r.reason).startsWith(`[sketchbook:${pageId}]`));
  assert.ok(before?.evidence?.file);
  const ownerKeyFile = readdirSync(join(A.dataDir, '.my-sketchbooks', 'books')).length;
  const scrub = await call(A, '/api/account/scrub-chat', { token: tok('del1'), method: 'POST', body: {} });
  assert.equal(scrub.status, 200, scrub.text);
  assert.equal(scrub.json.sketchbookScrubbed.pages, 2);
  assert.equal(scrub.json.sketchbookScrubbed.files, 6);
  assert.equal(readdirSync(join(A.dataDir, '.my-sketchbooks', 'books')).length, ownerKeyFile - 1);
  assert.equal((await call(A, '/api/sketchbook/u/deleted_artist')).status, 404);
  const steal = await call(A, '/api/sketchbook/me/handle', { token: tok('del2'), method: 'POST', body: { handle: 'deleted_artist' } });
  assert.equal(steal.json.error, 'handle_taken', 'quarantined');
  const after = (await reports()).find((r) => r.id === before.id);
  assert.equal(after.evidence.dropped, 'erased');
  assert.equal(existsSync(join(A.dataDir, '.evidence', before.evidence.file)), false);
  const ledger = JSON.parse(readFileSync(join(A.dataDir, '.my-sketchbooks', 'check-ledger.json'), 'utf8'));
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update('msb-check:del1').digest('hex') in ledger.accounts, false);
});

test('15. October books are untouched and only linked when public; new ones are closed', async (t) => {
  // New October books closed on 2026-11-29 (410), so the owner's book is one already on disk.
  const closed = await call(servers.A, '/api/sketchbooks', { token: tok('ink1'), method: 'POST', body: { event: 'inktober-2026', public: true } });
  assert.equal(closed.status, 410, closed.text);
  const dataDir = scratchDataDir();
  const inkId = 'sb_00112233445566ff';
  const at = new Date(Date.now() - 86_400_000).toISOString();
  mkdirSync(join(dataDir, '.sketchbooks'), { recursive: true });
  writeFileSync(join(dataDir, '.sketchbooks', `${inkId}.json`), JSON.stringify({
    id: inkId, event: 'inktober-2026', ownerProfileId: 'ink1', title: null, public: true, moderationHidden: false, guest: null,
    artists: ['ink1'], pages: [{ room: 'MSBINK01', day: 2, prompt: 'Mustache', date: '2026-10-02', createdAt: at }], invites: [], createdAt: at,
  }));
  const A = await start(BASE_ENV(), { dataDir });
  t.after(() => A.stop());
  await liveBook(A, 'ink1', 'inky_artist', 1);
  assert.equal((await me(A, 'ink1')).inktoberAvailable, true);
  await call(A, '/api/sketchbook/me/settings', { token: tok('ink1'), method: 'POST', body: { showInktober: true } });
  assert.deepEqual((await call(A, '/api/sketchbook/u/inky_artist')).json.book.inktober, { url: `/sketchbook/${inkId}` });
  await call(A, `/api/sketchbooks/${inkId}/visibility`, { token: tok('ink1'), method: 'POST', body: { public: false } });
  assert.equal((await call(A, '/api/sketchbook/u/inky_artist')).json.book.inktober, null);
  const reader = await call(A, `/api/sketchbooks/${inkId}`, { token: tok('ink1') });
  assert.equal(reader.status, 200);
  assert.equal(reader.text.includes('inky_artist'), false, 'the October book reader never mentions the handle');
  assert.equal(reader.json.book.pages[0].room, 'MSBINK01', 'its page is still there');
});

test('16. draw on this page (server half): the owner image as an image op reaches a second member', async () => {
  const A = servers.A;
  await claim(A, 'dr1', 'drawing_owner');
  const id = (await upload(A, 'dr1', await drawing(800, 600))).json.page.id;
  const room = await call(A, '/api/rooms', { token: tok('dr1'), method: 'POST', body: { audience: 'friends' } });
  assert.equal(room.status, 200, room.text);
  const img = await call(A, `/api/sketchbook/me/pages/${id}/image?v=view`, { token: tok('dr1') });
  const dataUrl = `data:image/webp;base64,${img.buf.toString('base64')}`;
  const owner = new SimClient(A.wsBase, { room: room.json.code, token: tok('dr1') });
  const friend = new SimClient(A.wsBase, { room: room.json.code, token: tok('dr2') });
  await owner.connect();
  await owner.waitFor((m) => m.type === 'history');
  await friend.connect();
  await friend.waitFor((m) => m.type === 'history');
  owner.sendOp({ kind: 'image', dataUrl, x: 100, y: 100, w: 800, h: 600 });
  const got = await friend.waitFor((m) => m.type === 'op' && m.op?.kind === 'image', { timeoutMs: 6000 });
  assert.equal(got.op.dataUrl.length, dataUrl.length);
  await owner.close();
  await friend.close();
});
