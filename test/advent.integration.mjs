/* eslint-env node */
// The Advent Calendar against a real server.js (docs/specs/advent.md 8.3): the
// UTC+14 release guard on every route, placeholders, generation through a local
// mock OpenRouter (never the real one), the budget cap, the admin API, the WS
// sheet guard, bad inputs and rate limits, the events calendar entry, the CLI
// inbox, SEO, and the season switch staying out of the rooms.
//
// Every server: OS port, scratch DATA_DIR under the OS temp folder, no accounts,
// paid services off, a test clock file (ADVENT_CLOCK_FILE, NODE_ENV=test).
// SEO and <html> attribute cases need dist/ (npm run build) and are skipped without it.
//
//   node --test test/advent.integration.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import { ADMIN_KEY, freshCode, sleep, startServer } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'test', 'fixtures', 'openrouter-redirect.mjs');
const HAS_DIST = existsSync(join(ROOT, 'dist', 'index.html'));
const content = JSON.parse(readFileSync(join(ROOT, 'server', 'advent2026.json'), 'utf8'));

// ---- A local mock OpenRouter ------------------------------------------------------------------
const lineArt = await sharp(Buffer.from(`<svg width="1536" height="1024"><rect width="1536" height="1024" fill="white"/>${
  Array.from({ length: 6 }, (_, i) => `<circle cx="${256 + (i % 3) * 512}" cy="${256 + Math.floor(i / 3) * 512}" r="180" fill="none" stroke="black" stroke-width="10"/>`).join('')
}</svg>`)).png().toBuffer();
const photo = await sharp(Buffer.from(`<svg width="900" height="600"><defs><linearGradient id="g"><stop offset="0" stop-color="#333"/><stop offset="1" stop-color="#ccc"/></linearGradient></defs><rect width="900" height="600" fill="url(#g)"/><circle cx="450" cy="300" r="200" fill="#777"/></svg>`)).png().toBuffer();

const router = { calls: [], costMicro: 0, blockImageReviews: 0, server: null, origin: '' };
async function routerHandler(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  const reply = (value, cost) => {
    router.costMicro += Math.round(cost * 1e6);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...value, usage: { cost } }));
  };
  if (req.url.endsWith('/images')) {
    router.calls.push({ kind: 'image', prompt: body.prompt, model: body.model });
    return reply({ data: [{ b64_json: lineArt.toString('base64') }] }, 0.04);
  }
  const system = body.messages?.[0]?.content || '';
  const isPrompt = typeof body.messages?.[1]?.content === 'string';
  const kind = isPrompt ? 'prompt' : `image-review:${body.model}`;
  router.calls.push({ kind, system });
  let verdict = 'ALLOW';
  if (!isPrompt && router.blockImageReviews > 0) { router.blockImageReviews -= 1; verdict = 'BLOCK'; }
  return reply({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: verdict } }] }, 0.0001);
}

const servers = new Set();
before(async () => {
  router.server = http.createServer((req, res) => { routerHandler(req, res).catch(() => res.destroy()); });
  router.server.listen(0, '127.0.0.1');
  await once(router.server, 'listening');
  router.origin = `http://127.0.0.1:${router.server.address().port}`;
});
after(async () => {
  for (const s of [...servers]) await s.stop();
  router.server.closeAllConnections?.();
  await new Promise((done) => router.server.close(done));
});

async function advent(t, at, env = {}, options = {}) {
  const clockDir = mkdtempSync(join(tmpdir(), 'drawesome-advent-clock-'));
  const clockFile = join(clockDir, 'now.txt');
  writeFileSync(clockFile, at);
  const s = await startServer({
    ADVENT_CLOCK_FILE: clockFile, ADVENT_AI_ENABLED: '', ADVENT_PLACEHOLDERS: '', ADVENT_BUDGET_USD: '', ADVENT_TICK_MS: '',
    ADVENT_MODEL: '', AI_COLORING_MODEL: '', AI_COLORING_SECOND_REVIEW_MODEL: '', OPENROUTER_TEST_ORIGIN: router.origin, ...env,
  }, options);
  const stop = s.stop;
  s.stop = async (o) => { servers.delete(s); const code = await stop(o); rmSync(clockDir, { recursive: true, force: true }); return code; };
  servers.add(s);
  t.after(() => s.stop());
  s.setClock = (iso) => writeFileSync(clockFile, iso);
  s.get = (path, init = {}) => fetch(s.base + path, { cache: 'no-store', ...init });
  s.admin = (path, { method = 'GET', body, key = ADMIN_KEY } = {}) => fetch(s.base + path, {
    method,
    headers: { ...(key ? { 'x-admin-key': key } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  s.adminDoc = async () => (await s.admin('/api/admin/advent')).json();
  return s;
}

async function until(check, { timeoutMs = 20_000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(100);
  }
}
const IMAGE_FILES = ['thumb.webp', 'view.webp', 'page.png', 'sheet.png'];

// A raw request that keeps "..": fetch() would normalize the path first.
function rawGet(base, path) {
  const { hostname, port } = new URL(base);
  return new Promise((done, fail) => {
    const req = http.request({ hostname, port, path, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => done({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', fail);
    req.end();
  });
}

test('1-2. no flags: nothing before release, the UTC+14 instant, coming soon after it', async (t) => {
  const s = await advent(t, '2026-11-29T12:00:00Z');
  let res = await s.get('/api/advent');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=60');
  let doc = await res.json();
  assert.equal(doc.days.length, 25);
  assert.equal(doc.eventId, 'advent-calendar');
  assert.equal(doc.allReleased, false);
  assert.deepEqual(doc.season, { startsOn: '2026-11-28', endsOn: '2026-12-30', override: 'auto' });
  assert.equal(doc.days.some((d) => d.released), false);
  const text = JSON.stringify(doc);
  for (const word of ['"title"', '"idea"', '"style"', 'Snowman', 'images']) assert.equal(text.includes(word), false, word);
  for (const day of [1, 7, 25]) {
    for (const file of IMAGE_FILES) {
      const img = await s.get(`/api/advent/days/${day}/${file}`);
      assert.equal(img.status, 404, `${day}/${file}`);
      assert.equal(img.headers.get('cache-control'), 'no-store');
    }
  }
  res = await s.get('/api/advent/days/1');
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { error: 'not_yet', releasesAt: '2026-11-30T10:00:00.000Z' });

  s.setClock('2026-11-30T09:59:59Z');
  doc = await (await s.get('/api/advent')).json();
  assert.equal(doc.days[0].released, false);
  assert.equal((await s.get('/api/advent/days/1')).status, 403);
  s.setClock('2026-11-30T10:00:00Z');
  doc = await (await s.get('/api/advent')).json();
  assert.deepEqual(doc.days[0], {
    day: 1, date: '2026-12-01', releasesAt: '2026-11-30T10:00:00.000Z', released: true, status: 'coming_soon',
    title: content.days[0].title, idea: content.days[0].idea, style: 'cute', styleLabel: 'Cute and simple',
  });
  assert.deepEqual(doc.days[1], { day: 2, date: '2026-12-02', releasesAt: '2026-12-01T10:00:00.000Z', released: false });
  res = await s.get('/api/advent/days/1');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'coming_soon');
  assert.equal((await s.get('/api/advent/days/1/page.png')).status, 404, 'no page, no generation');
});

test('3, 7, 8, 12. placeholders: released days serve four images; WS sheet guard; archive; SEO', async (t) => {
  const s = await advent(t, '2026-12-01T09:00:00Z', { ADVENT_PLACEHOLDERS: 'on' });
  const doc = await (await s.get('/api/advent')).json();
  const day1 = doc.days[0];
  assert.equal(day1.status, 'ready');
  assert.equal(day1.ai, false, 'a placeholder is not called AI-drawn');
  assert.equal(day1.sheetId, 'advent:1');
  assert.equal(day1.images.download, `/api/advent/days/1/page.png?v=${day1.rev}&download=1`);
  const types = { 'thumb.webp': 'image/webp', 'view.webp': 'image/webp', 'page.png': 'image/png', 'sheet.png': 'image/png' };
  for (const file of IMAGE_FILES) {
    const res = await s.get(`/api/advent/days/1/${file}?v=1`);
    assert.equal(res.status, 200, file);
    assert.equal(res.headers.get('content-type'), types[file]);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('etag'), /^"[0-9a-f]{16}"$/);
    const again = await s.get(`/api/advent/days/1/${file}`, { headers: { 'if-none-match': res.headers.get('etag') } });
    assert.equal(again.status, 304);
  }
  const download = await s.get('/api/advent/days/1/page.png?download=1');
  assert.equal(download.headers.get('content-disposition'), 'attachment; filename="drawesome-advent-2026-day-01.png"');
  const thumb = await sharp(Buffer.from(await (await s.get('/api/advent/days/1/thumb.webp')).arrayBuffer())).metadata();
  assert.equal(thumb.width, 480);
  assert.equal((await s.get('/api/advent/days/2/page.png')).status, 404, 'day 2 is not released yet');
  assert.equal(doc.days[1].released, false);

  // 7. The WS guard: set_sheet / wipe_request with advent: ids.
  const code = freshCode('ADV');
  const client = new SimClient(s.wsBase, { room: code, name: 'kid' });
  await client.connect();
  t.after(() => client.close());
  const sheetCount = () => client.all('sheet').length;
  for (const id of ['advent:2', 'advent:26', 'advent:07', 'advent:x']) client.send({ type: 'set_sheet', sheetId: id });
  await sleep(400);
  assert.equal(sheetCount(), 0, 'unreleased and malformed advent ids are refused');
  client.send({ type: 'wipe_request', sheetId: 'advent:2' });
  const denied = await client.waitFor((m) => m.type === 'wipe_req_denied', { label: 'wipe denied' });
  assert.equal(denied.reason, 'blocked');
  s.setClock('2026-12-01T10:00:00Z');
  await s.get('/api/advent'); // the first read after release makes day 2's placeholder
  client.send({ type: 'set_sheet', sheetId: 'advent:2' });
  const sheet = await client.waitFor((m) => m.type === 'sheet', { label: 'sheet broadcast' });
  assert.equal(sheet.sheetId, 'advent:2');
  // A hidden day is refused.
  const hide = await s.admin('/api/admin/advent/days/1/visibility', { method: 'PUT', body: { hidden: true } });
  assert.equal(hide.status, 200);
  const room2 = new SimClient(s.wsBase, { room: freshCode('ADH'), name: 'kid2' });
  await room2.connect();
  t.after(() => room2.close());
  room2.send({ type: 'set_sheet', sheetId: 'advent:1' });
  await sleep(400);
  assert.equal(room2.all('sheet').length, 0, 'hidden day refused');
  // Hidden reads exactly like coming soon: no hint of a takedown.
  const hidden = await (await s.get('/api/advent/days/1')).json();
  assert.equal(hidden.status, 'coming_soon');
  assert.equal(hidden.images, undefined);
  assert.equal((await s.get('/api/advent/days/1/page.png')).status, 404);
  await s.admin('/api/admin/advent/days/1/visibility', { method: 'PUT', body: { hidden: false } });

  // 12. SEO (needs dist/).
  if (HAS_DIST) {
    s.setClock('2026-12-03T09:00:00Z');
    let html = await (await s.get('/advent/5')).text();
    assert.match(html, /<title[^>]*>Advent Coloring Calendar 2026: a free page every day \| Drawesome<\/title>/);
    assert.equal(html.includes('Winter Mandala'), false, 'no day words before release');
    s.setClock('2026-12-04T10:00:00Z');
    await s.get('/api/advent');
    html = await (await s.get('/advent/5')).text();
    assert.match(html, /<title[^>]*>Day 5: Winter Mandala \| Drawesome Advent Calendar<\/title>/);
    html = await (await s.get('/advent')).text();
    assert.match(html, /<title[^>]*>Advent Coloring Calendar 2026: a free page every day \| Drawesome<\/title>/);
    assert.match(await (await s.get('/sitemap.xml')).text(), /\/advent</);
  } else {
    t.diagnostic('dist/ missing: SEO cases skipped');
  }

  // 8. After Christmas: all released; the archive serves every ready day.
  s.setClock('2026-12-26T00:00:00Z');
  let late = await (await s.get('/api/advent')).json();
  assert.equal(late.allReleased, true);
  // Dec 31 is the first day back to normal (the season ends Dec 30): the /advent archive
  // behind the "Holidays 2026" link serves every ready day, and so it does in January.
  for (const at of ['2026-12-30T10:00:00Z', '2027-01-02T00:00:00Z']) {
    s.setClock(at);
    late = await (await s.get('/api/advent')).json();
    assert.equal(late.allReleased, true, at);
    assert.equal(late.season.endsOn, '2026-12-30', at);
    assert.equal(late.days.filter((d) => d.status === 'ready').length, 25, at);
  }
  assert.equal((await s.get('/api/advent/days/25/view.webp')).status, 200);
});

test('9b. images behind one shared address: 700 a minute load, revalidations are free, the limit still holds', async (t) => {
  // A school or a home on one public address opening the calendar on many devices in the
  // same minute (the archive shows 25 thumbnails each). Every response body is drained.
  const s = await advent(t, '2026-12-01T09:00:00Z', { ADVENT_PLACEHOLDERS: 'on' });
  await (await s.get('/api/advent')).arrayBuffer();
  const thumb = async (headers = {}) => {
    const res = await s.get('/api/advent/days/1/thumb.webp', { headers });
    await res.arrayBuffer();
    return { status: res.status, etag: res.headers.get('etag'), cache: res.headers.get('cache-control') };
  };
  const first = [];
  for (let i = 0; i < 700; i++) first.push(await thumb());
  assert.deepEqual([...new Set(first.map((r) => r.status))], [200], '700 full images in a minute are all served');
  const etag = first[0].etag;
  const again = [];
  for (let i = 0; i < 700; i++) again.push(await thumb({ 'if-none-match': etag }));
  assert.deepEqual([...new Set(again.map((r) => r.status))], [304], 'revalidations are answered 304 and not limited');
  assert.equal(again[0].etag, etag);
  assert.equal(again[0].cache, 'public, max-age=300');
  let limitedAt = 0;
  let last = null;
  for (let i = 1; i <= 1000 && !limitedAt; i++) {
    last = await thumb();
    if (last.status === 429) limitedAt = 700 + i;
  }
  assert.ok(limitedAt > 1400 && limitedAt <= 1501, `full images are still limited per address (429 at request ${limitedAt})`);
  assert.equal(last.cache, 'no-store');
  const wrong = await s.get('/api/advent/days/2/thumb.webp', { headers: { 'if-none-match': etag } });
  assert.equal(wrong.status, 429, 'an unreleased day is never answered 304 and still counts');
});

test('4, 6. generation through the mock: today + 2 published, ledger = mock costs; the admin API', async (t) => {
  router.calls = [];
  router.costMicro = 0;
  const s = await advent(t, '2026-11-30T10:00:00Z', {
    ADVENT_AI_ENABLED: 'true', OPENROUTER_API_KEY: 'test-key', ADVENT_TICK_MS: '200', AI_COLORING_SECOND_REVIEW_MODEL: 'anthropic/claude-haiku-5.5',
  }, { nodeArgs: ['--import', FIXTURE] });
  const doc = await until(async () => {
    const d = await s.adminDoc();
    return [1, 2, 3].every((n) => d.days[n - 1].status === 'published') && d.generation.running === null && d.generation.queue.length === 0 ? d : null;
  }, { label: 'days 1-3 published' });
  assert.equal(doc.days[3].status, 'empty', 'day 4 is outside the window');
  const images = router.calls.filter((c) => c.kind === 'image');
  assert.equal(images.length, 3);
  assert.equal(router.calls.filter((c) => c.kind === 'prompt').length, 3);
  assert.equal(router.calls.filter((c) => c.kind === 'image-review:google/gemini-3.1-flash-lite').length, 3);
  assert.equal(router.calls.filter((c) => c.kind === 'image-review:anthropic/claude-haiku-5.5').length, 3, 'two image reviewers per day');
  assert.ok(images.some((c) => c.prompt.startsWith('Draw an original, cute coloring-book page')), 'day 1 cute lead');
  assert.ok(images.some((c) => c.prompt.includes('mid-century modern')), 'day 2 geometric lead');
  assert.ok(images.some((c) => c.prompt.includes('wet-on-wet landscape painting lesson')), 'day 3 landscape lead');
  for (const c of images) assert.ok(c.prompt.includes('never a real, famous or identifiable person'), 'the safety sentence stays');
  assert.equal(doc.budget.spentMicroUsd, router.costMicro, 'the ledger equals what the mock charged');
  assert.equal(doc.days[0].candidates[0].review, 'passed');
  const pub = await (await s.get('/api/advent')).json();
  assert.equal(pub.days[0].status, 'ready');
  assert.equal(pub.days[0].ai, true);
  assert.equal((await s.get('/api/advent/days/1/page.png')).status, 200);
  assert.equal((await s.get('/api/advent/days/2/page.png')).status, 404, 'published but unreleased');
  assert.equal(pub.days[1].title, undefined);

  // 6. Admin: every route needs the key.
  for (const [path, method, body] of [
    ['/api/admin/advent', 'GET'], ['/api/admin/advent/days/1/generate', 'POST', {}], ['/api/admin/advent/days/1/approve', 'POST', { candidate: 'c_000000000000' }],
    ['/api/admin/advent/days/1/candidates/c_000000000000', 'DELETE'], ['/api/admin/advent/days/1/replace', 'POST', {}],
    ['/api/admin/advent/days/1/visibility', 'PUT', { hidden: true }], ['/api/admin/advent/generate-ahead', 'POST', {}],
    ['/api/admin/advent/generate-remaining', 'POST', {}], ['/api/admin/advent/season', 'PUT', { override: 'off' }],
    ['/api/admin/advent/days/1/preview.png', 'GET'], ['/api/admin/advent/days/1/candidates/c_000000000000.png', 'GET'],
  ]) {
    for (const key of [null, 'wrong-key']) {
      const res = await s.admin(path, { method, body, key });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }
  }
  // Generate a second candidate for day 1: it waits, the live page stays.
  const live = doc.days[0].candidates.find((c) => c.published).id;
  let res = await s.admin('/api/admin/advent/days/1/generate', { method: 'POST', body: {} });
  assert.equal(res.status, 202);
  assert.deepEqual(await res.json(), { queued: true, day: 1 });
  const second = await until(async () => {
    const d = await s.adminDoc();
    return d.days[0].candidates.length === 2 && d.generation.running === null ? d.days[0].candidates.find((c) => !c.published) : null;
  }, { label: 'second candidate' });
  assert.equal((await s.adminDoc()).days[0].status, 'published');
  res = await s.admin('/api/admin/advent/days/1/generate', { method: 'POST', body: {} });
  assert.equal(res.status, 202);
  const third = await until(async () => {
    const d = await s.adminDoc();
    return d.days[0].candidates.length === 3 && d.generation.running === null ? d.days[0].candidates.find((c) => !c.published && c.id !== second.id) : null;
  }, { label: 'third candidate' });
  assert.equal((await s.admin(`/api/admin/advent/days/1/candidates/${second.id}.png`)).headers.get('content-type'), 'image/png');
  // Approve the second: a new revision goes live.
  const revBefore = (await s.adminDoc()).days[0].rev;
  res = await s.admin('/api/admin/advent/days/1/approve', { method: 'POST', body: { candidate: second.id } });
  assert.equal(res.status, 200);
  const approved = await res.json();
  assert.equal(approved.days[0].rev, revBefore + 1);
  assert.equal(approved.days[0].candidates.find((c) => c.published).id, second.id);
  // Reject the third; the live one cannot be deleted.
  res = await s.admin(`/api/admin/advent/days/1/candidates/${third.id}`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).days[0].candidates.some((c) => c.id === third.id), false);
  res = await s.admin(`/api/admin/advent/days/1/candidates/${second.id}`, { method: 'DELETE' });
  assert.equal(res.status, 409);
  res = await s.admin('/api/admin/advent/days/1/approve', { method: 'POST', body: { candidate: 'c_ffffffffffff' } });
  assert.equal(res.status, 404);
  assert.ok(live);
  // Replace with an outline: published at once, source upload, new words filtered.
  const upload = 'data:image/png;base64,' + lineArt.toString('base64');
  res = await s.admin('/api/admin/advent/days/1/replace', { method: 'POST', body: { image: upload, title: 'Snowman Waves', idea: 'Color his mittens.' } });
  assert.equal(res.status, 200);
  const replaced = (await res.json()).days[0];
  assert.equal(replaced.source, 'upload');
  assert.equal(replaced.title, 'Snowman Waves');
  const after = await (await s.get('/api/advent/days/1')).json();
  assert.equal(after.title, 'Snowman Waves');
  assert.equal(after.ai, false, 'an upload carries no AI line');
  res = await s.admin('/api/admin/advent/days/1/replace', { method: 'POST', body: { image: 'data:image/png;base64,' + photo.toString('base64') } });
  assert.equal(res.status, 422);
  assert.deepEqual(await res.json(), { error: 'unusable_page' });
  res = await s.admin('/api/admin/advent/days/1/replace', { method: 'POST', body: { image: upload, title: 'damn snowman' } });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'bad_text' });
  res = await s.admin('/api/admin/advent/days/1/replace', { method: 'POST', body: { image: 'data:image/gif;base64,R0lGODlh' } });
  assert.equal(res.status, 400);
  res = await s.admin('/api/admin/advent/days/0/generate', { method: 'POST', body: {} });
  assert.equal(res.status, 400);
  // Hide: public 404 and coming soon.
  res = await s.admin('/api/admin/advent/days/1/visibility', { method: 'PUT', body: { hidden: true } });
  assert.equal(res.status, 200);
  assert.equal((await s.get('/api/advent/days/1/view.webp')).status, 404);
  assert.equal((await (await s.get('/api/advent/days/1')).json()).status, 'coming_soon');
  res = await s.admin('/api/admin/advent/days/1/visibility', { method: 'PUT', body: { hidden: 'yes' } });
  assert.equal(res.status, 400);
  assert.equal((await s.admin('/api/admin/advent/days/1/preview.png')).status, 200, 'the admin still sees it');
  // The season override.
  for (const bad of [{ override: 'maybe' }, {}, { override: 'on', extra: 1 }]) {
    assert.equal((await s.admin('/api/admin/advent/season', { method: 'PUT', body: bad })).status, 400);
  }
  res = await s.admin('/api/admin/advent/season', { method: 'PUT', body: { override: 'off' } });
  assert.deepEqual(await res.json(), { override: 'off' });
  assert.equal((await (await s.get('/api/advent')).json()).season.override, 'off');
  if (HAS_DIST) {
    assert.match(await (await s.get('/')).text(), /<html data-season-override="off"/);
    await s.admin('/api/admin/advent/season', { method: 'PUT', body: { override: 'auto' } });
    assert.equal((await (await s.get('/')).text()).includes('data-season-override'), false);
  }
  // generate-ahead and generate-remaining queue only days that need a page.
  res = await s.admin('/api/admin/advent/generate-ahead', { method: 'POST', body: {} });
  assert.equal(res.status, 202);
  assert.deepEqual((await res.json()).queued, [], 'days 1-3 have pages; day 1 is hidden');
});

test('5. the budget: one attempt fits in $0.07, then budget_exhausted', async (t) => {
  router.calls = [];
  const s = await advent(t, '2026-11-30T10:00:00Z', {
    ADVENT_AI_ENABLED: 'true', OPENROUTER_API_KEY: 'test-key', ADVENT_TICK_MS: '200', ADVENT_BUDGET_USD: '0.07',
  }, { nodeArgs: ['--import', FIXTURE] });
  const doc = await until(async () => {
    const d = await s.adminDoc();
    return d.budget.exhausted && d.generation.running === null ? d : null;
  }, { label: 'budget exhausted' });
  await sleep(800); // a few more ticks
  assert.equal(router.calls.filter((c) => c.kind === 'image').length, 1, 'exactly one attempt');
  assert.equal(doc.budget.capMicroUsd, 70_000);
  const later = await s.adminDoc();
  assert.ok(later.days.some((d) => d.lastError?.code === 'budget_exhausted'));
  const res = await s.admin('/api/admin/advent/days/5/generate', { method: 'POST', body: {} });
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'budget_exhausted' });
});

test('9, 10, 13. bad inputs and rate limits; the events calendar; the season flip stays out of rooms', async (t) => {
  const s = await advent(t, '2026-12-07T12:00:00Z');
  for (const path of ['/api/advent/days/0', '/api/advent/days/26', '/api/advent/days/07', '/api/advent/days/x', '/api/advent/days/7/foo.png',
    '/api/advent/days/7/page.PNG', '/api/advent/days/07/page.png']) {
    const res = await s.get(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
  }
  // Paths no advent route matches fall through to the server's own 404 (503 "build missing" without dist/).
  const unmatched = HAS_DIST ? 404 : 503;
  assert.equal((await s.get('/api/advent/days/7/page.png/x')).status, unmatched);
  assert.equal((await rawGet(s.base, '/api/advent/days/7/../7/page.png')).status, unmatched);
  assert.equal((await rawGet(s.base, '/api/advent/days/7/%2e%2e/7/page.png')).status, unmatched);

  // 10. The events calendar lists the advent with its link.
  let res = await s.get('/api/calendar?from=2026-12-01&to=2026-12-31');
  const cal = await res.json();
  const entry = cal.occurrences.find((o) => o.id === 'advent-calendar');
  assert.ok(entry, 'listed');
  assert.equal(entry.href, '/advent');
  assert.equal(entry.start, '2026-12-01');
  assert.equal(entry.end, '2026-12-25');
  const ics = await (await s.get('/api/calendar/feed.ics')).text();
  assert.match(ics, /SUMMARY:[^\r\n]*Advent Coloring Calendar/);

  // 13. Flipping the season posts nothing in a featured room (only the bot switches reach the bots).
  const kid = new SimClient(s.wsBase, { room: 'DOODLE', name: 'kid' });
  await kid.connect();
  t.after(() => kid.close());
  await sleep(300);
  const before = kid.all('bots_state').length;
  for (const override of ['off', 'on', 'auto']) {
    res = await s.admin('/api/admin/advent/season', { method: 'PUT', body: { override } });
    assert.equal(res.status, 200);
  }
  await sleep(500);
  assert.equal(kid.all('bots_state').length, before, 'no bot announcement from a season flip');
  // Control: the bot switch itself is still heard in the room.
  await s.admin('/api/admin/bots', { method: 'PUT', body: { publicRoomBots: true } });
  await kid.waitFor((m) => m.type === 'bots_state' && kid.all('bots_state').length > before, { label: 'bots_state after the bot switch' });
  assert.deepEqual(JSON.parse(readFileSync(join(s.dataDir, '.site-settings.json'), 'utf8')), { version: 1, publicRoomBots: true, botsPaused: false, seasonOverride: 'auto' });

  // 9. 250 rapid requests: the limit answers 429, never cached.
  const statuses = [];
  for (let i = 0; i < 250; i++) {
    const r = await s.get('/api/advent');
    statuses.push({ status: r.status, cache: r.headers.get('cache-control') });
    await r.arrayBuffer();
  }
  const limited = statuses.filter((x) => x.status === 429);
  assert.ok(limited.length > 0, 'some requests were limited');
  assert.ok(limited.every((x) => x.cache === 'no-store'));
});

test('11. the CLI: dry run sends nothing; --live drops pairs the server imports with generation off; spend records; --hold; no key', async (t) => {
  const s = await advent(t, '2026-11-30T10:00:00Z', { ADVENT_TICK_MS: '200', AI_COLORING_SECOND_REVIEW_MODEL: 'anthropic/claude-haiku-5.5' });
  const cli = (args, env = {}, nodeArgs = []) => new Promise((done) => {
    const child = spawn(process.execPath, [...nodeArgs, 'scripts/advent-generate.mjs', '--data-dir', s.dataDir, ...args], {
      cwd: ROOT,
      env: {
        ...process.env, OPENROUTER_API_KEY: '', OPENROUTER_TEST_ORIGIN: router.origin, ADVENT_MODEL: '', AI_COLORING_MODEL: '',
        AI_COLORING_SECOND_REVIEW_MODEL: 'anthropic/claude-haiku-5.5', ADVENT_BUDGET_USD: '', DATA_DIR: '', ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('exit', (code) => done({ code, out }));
  });
  router.calls = [];
  let run = await cli([]);
  assert.equal(run.code, 0, run.out);
  assert.equal((run.out.match(/ {2}prompt: /g) || []).length, 25, '25 prompts printed');
  assert.equal(router.calls.length, 0, 'a dry run makes no request');
  assert.equal(run.out.includes('test-key'), false);
  run = await cli(['--live', '--days', '1']);
  assert.equal(run.code, 1);
  assert.match(run.out, /Set OPENROUTER_API_KEY/);
  assert.equal(router.calls.length, 0);

  // --live days 1-2: pairs land in the inbox; the server (generation off) imports and publishes them.
  router.costMicro = 0;
  run = await cli(['--live', '--days', '1-2'], { OPENROUTER_API_KEY: 'test-key' }, ['--import', FIXTURE]);
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /day 1 ok c_[0-9a-f]{12} \$0\.0403/);
  assert.equal(run.out.includes('test-key'), false, 'the key is never printed');
  const cliCost = router.costMicro;
  const doc = await until(async () => {
    const d = await s.adminDoc();
    return d.days[0].status === 'published' && d.days[1].status === 'published' ? d : null;
  }, { label: 'CLI pages published by the tick' });
  assert.equal(doc.generation.enabled, false);
  assert.equal(doc.budget.spentMicroUsd, cliCost);
  assert.equal(doc.days[0].candidates[0].via, 'cli');
  assert.equal(readdirSync(join(s.dataDir, 'advent', 'inbox')).length, 0);
  const pub = await (await s.get('/api/advent')).json();
  assert.equal(pub.days[0].status, 'ready');

  // A blocked image review: a spend record, and the ledger grows by that attempt's cost.
  router.costMicro = 0;
  router.blockImageReviews = 1;
  run = await cli(['--live', '--days', '4'], { OPENROUTER_API_KEY: 'test-key' }, ['--import', FIXTURE]);
  assert.equal(run.code, 2, run.out);
  assert.match(run.out, /day 4 refused content_blocked/);
  const blockedCost = router.costMicro;
  assert.ok(blockedCost > 0);
  await until(async () => (await s.adminDoc()).budget.spentMicroUsd === cliCost + blockedCost, { label: 'spend record imported' });
  assert.equal((await s.adminDoc()).days[3].candidates.length, 0);

  // --hold: the candidate waits for Approve even though the day has no page.
  run = await cli(['--live', '--days', '5', '--hold'], { OPENROUTER_API_KEY: 'test-key' }, ['--import', FIXTURE]);
  assert.equal(run.code, 0, run.out);
  const held = await until(async () => {
    const d = await s.adminDoc();
    return d.days[4].candidates.length === 1 ? d.days[4] : null;
  }, { label: 'held candidate imported' });
  await sleep(500);
  assert.equal((await s.adminDoc()).days[4].status, 'review');
  assert.equal(held.candidates[0].hold, true);
});
