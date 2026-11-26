// The AI coloring page store (server/aiColoringStore.js): funding from the
// entry filename's consent slot, the pass-only allowance, credit attempts,
// the in-flight locks, the delivery status a credit hold is settled by, the
// book filter, and the AI_COLORING_STORE_MB cap. Scratch folders only.
//
//   node --test test/ai-coloring-store.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';

import { createAiColoringStore, storeLimits } from '../server/aiColoringStore.js';
import { AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION } from '../src/data/aiColoring.js';

const PASS = AI_COLORING_CONSENT_VERSION;
const CREDIT = AI_COLORING_CREDIT_CONSENT_VERSION;
const png = await sharp({ create: { width: 64, height: 48, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
const image = 'data:image/png;base64,' + png.toString('base64');
const sha = (value) => createHash('sha256').update(value).digest('hex');

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-coloring-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// One finished page (or a settled attempt when `deliver` is false).
function make(store, profile, consent, { room = 'ROOM', key, deliver = true, block } = {}) {
  const { entry } = store.begin(profile, room, key, consent);
  try {
    if (block) store.noteBlocked(entry, block);
    else if (deliver) store.finish(entry, image);
  } finally {
    store.release(entry);
  }
  return entry;
}

test('storeLimits: unset or invalid keeps 512 MiB and 16,384 entries exactly', () => {
  const original = { mb: 512, maxBytes: 512 * 1024 * 1024, maxEntries: 16384 };
  for (const value of [undefined, null, '', '  ', '0', '-5', '12.5', 'abc', '1e3', '0512', '99999999', 'Infinity', NaN]) {
    assert.deepEqual(storeLimits(value), original, String(value));
  }
  assert.deepEqual(storeLimits('512'), original);
  assert.deepEqual(storeLimits(' 4096 '), { mb: 4096, maxBytes: 4096 * 1024 * 1024, maxEntries: 131072 });
  assert.deepEqual(storeLimits('1'), { mb: 1, maxBytes: 1024 * 1024, maxEntries: 16384 });
  assert.deepEqual(storeLimits(2048), { mb: 2048, maxBytes: 2048 * 1024 * 1024, maxEntries: 65536 });
});

test('funding comes from the consent slot; filenames written before credits stay Jam Pass pages', (t) => {
  const dir = scratch(t);
  const folder = join(dir, '.ai-coloring');
  mkdirSync(folder, { recursive: true });
  const owner = sha('old-owner');
  const created = Date.now() - 60_000;
  // An entry and a reviewed entry exactly as the previous version wrote them.
  writeFileSync(join(folder, ['ai_' + 'a'.repeat(24), owner, 'ROOM', created, 'none', 'family-page-2026-11-21', 'entry'].join('.')), png);
  writeFileSync(join(folder, ['ai_' + 'b'.repeat(24), owner, 'ROOM', created + 1, sha('k'), 'family-page-2026-11-21', 'r' + (created + 5).toString(36)].join('.')), png);
  const store = createAiColoringStore(dir);
  assert.equal(store.fundingOf('ai_' + 'a'.repeat(24)), 'pass');
  assert.equal(store.fundingOf('ai_' + 'b'.repeat(24)), 'pass');
  assert.equal(store.fundingOf('ai_' + 'c'.repeat(24)), null);
  const book = store.book('old-owner', 0, 10);
  assert.equal(book.total, 2);
  assert.deepEqual(book.items.map((item) => item.funding), ['pass', 'pass']);
  assert.equal(store.usage('old-owner').remaining, 3);

  const credit = make(store, 'old-owner', CREDIT);
  assert.equal(store.fundingOf(credit.id), 'credit');
  assert.ok(readdirSync(folder).some((name) => name.startsWith(credit.id + '.') && name.includes('.' + CREDIT + '.')));
  // A fresh store over the same folder reads the same book.
  const reloaded = createAiColoringStore(dir);
  assert.deepEqual(reloaded.book('old-owner', 0, 10), store.book('old-owner', 0, 10));
  assert.equal(reloaded.fundingOf(credit.id), 'credit');
});

test('credit pages and attempts never touch the Jam Pass allowance', (t) => {
  const store = createAiColoringStore(scratch(t));
  for (let i = 0; i < 3; i++) make(store, 'p1', CREDIT);
  make(store, 'p1', CREDIT, { deliver: false });
  make(store, 'p1', CREDIT, { block: 'prompt' });
  assert.deepEqual(store.usage('p1'), { remaining: 5, limit: 5, attemptsRemaining: 12 });
  make(store, 'p1', PASS);
  make(store, 'p1', PASS, { block: 'image' });
  assert.deepEqual(store.usage('p1'), { remaining: 4, limit: 5, attemptsRemaining: 10 });
});

test('a used-up pass stops pass attempts but not credit attempts', (t) => {
  const store = createAiColoringStore(scratch(t));
  for (let i = 0; i < 5; i++) make(store, 'p2', PASS);
  assert.throws(() => store.begin('p2', 'ROOM', undefined, PASS), { status: 429, code: 'monthly_limit' });
  assert.throws(() => store.begin('p2', 'ROOM', undefined, PASS, { funding: 'pass' }), { code: 'monthly_limit' });
  const entry = make(store, 'p2', CREDIT);
  assert.equal(entry.funding, 'credit');

  const attempts = createAiColoringStore(scratch(t));
  for (let i = 0; i < 12; i++) make(attempts, 'p3', PASS, { deliver: false });
  assert.throws(() => attempts.begin('p3', 'ROOM', undefined, PASS), { status: 429, code: 'attempt_limit' });
  make(attempts, 'p3', CREDIT);
});

test('begin checks the funding against the consent version and refuses a version that cannot be a filename', (t) => {
  const store = createAiColoringStore(scratch(t));
  assert.throws(() => store.begin('p4', 'ROOM', undefined, CREDIT, { funding: 'pass' }), { status: 400, code: 'consent_required' });
  assert.throws(() => store.begin('p4', 'ROOM', undefined, PASS, { funding: 'credit' }), { status: 400, code: 'consent_required' });
  for (const bad of ['credit.page', 'has space', '', undefined, 'x'.repeat(49)]) {
    assert.throws(() => store.begin('p4', 'ROOM', undefined, bad), { status: 400, code: 'consent_required' }, String(bad));
  }
  const { entry } = store.begin('p4', 'ROOM', undefined, CREDIT, { funding: 'credit' });
  assert.equal(entry.funding, 'credit');
  store.release(entry);
});

test('credit attempts keep the per-owner lock, the site-wide lock (server_busy) and the storage cap', (t) => {
  const store = createAiColoringStore(scratch(t));
  const first = store.begin('owner-1', 'ROOM', undefined, CREDIT).entry;
  assert.throws(() => store.begin('owner-1', 'ROOM', undefined, CREDIT), { status: 409, code: 'busy' });
  assert.throws(() => store.begin('owner-1', 'ROOM', undefined, PASS), { status: 409, code: 'busy' });
  const others = ['owner-2', 'owner-3', 'owner-4'].map((profile) => store.begin(profile, 'ROOM', undefined, PASS).entry);
  assert.throws(() => store.begin('owner-5', 'ROOM', undefined, CREDIT), { status: 409, code: 'server_busy' });
  assert.throws(() => store.begin('owner-5', 'ROOM', undefined, PASS), { status: 409, code: 'server_busy' });
  assert.throws(() => store.begin('owner-1', 'ROOM', undefined, CREDIT), { code: 'busy' }, 'the owner lock answers first');
  for (const entry of [first, ...others]) store.release(entry);
  store.release(store.begin('owner-5', 'ROOM', undefined, CREDIT).entry);

  // 1 MiB cannot hold one more 4 MiB page: every funding gets storage_full before any entry exists.
  const dir = scratch(t);
  const tiny = createAiColoringStore(dir, { storeMb: '1' });
  for (const consent of [CREDIT, PASS]) {
    assert.throws(() => tiny.begin('owner-6', 'ROOM', undefined, consent), { status: 503, code: 'storage_full' });
  }
  assert.equal(tiny.storeUse().entries, 0);
});

test('the idempotency key returns the existing page for either funding', (t) => {
  const store = createAiColoringStore(scratch(t));
  const entry = make(store, 'p5', CREDIT, { key: 'request-key-1' });
  assert.equal(store.begin('p5', 'ROOM', 'request-key-1', CREDIT).existing, entry);
});

test('deliveryStatus tells a delivered page from an attempt that made none', (t) => {
  const dir = scratch(t);
  const store = createAiColoringStore(dir);
  const delivered = make(store, 'p6', CREDIT);
  const blocked = make(store, 'p6', CREDIT, { block: 'image' });
  const empty = make(store, 'p6', CREDIT, { deliver: false });
  const inFlight = store.begin('p6', 'ROOM', undefined, CREDIT).entry;
  assert.equal(store.deliveryStatus(delivered.id), 'delivered');
  assert.equal(store.deliveryStatus(blocked.id), 'not_delivered');
  assert.equal(store.deliveryStatus(empty.id), 'not_delivered');
  assert.equal(store.deliveryStatus(inFlight.id), 'not_delivered');
  assert.equal(store.deliveryStatus('ai_' + 'f'.repeat(24)), 'not_delivered');
  store.release(inFlight);
  store.moderate(delivered.id, 'removed');
  assert.equal(store.deliveryStatus(delivered.id), 'delivered', 'a page removed later was still delivered');
  // After a restart the same answers come from the files.
  const reloaded = createAiColoringStore(dir);
  assert.equal(reloaded.deliveryStatus(delivered.id), 'delivered');
  assert.equal(reloaded.deliveryStatus(blocked.id), 'not_delivered');
  assert.equal(reloaded.deliveryStatus(inFlight.id), 'not_delivered');
});

test('the book, images and versions hide Jam Pass pages when asked; credit pages always show', async (t) => {
  const store = createAiColoringStore(scratch(t));
  const pass = make(store, 'p7', PASS);
  const credit = make(store, 'p7', CREDIT);
  make(store, 'other', CREDIT);
  const all = store.book('p7', 0, 10);
  assert.equal(all.total, 2);
  assert.deepEqual(all.items.map((item) => [item.id, item.funding]).sort(), [[credit.id, 'credit'], [pass.id, 'pass']].sort());
  const creditOnly = store.book('p7', 0, 10, { includePass: false });
  assert.equal(creditOnly.total, 1);
  assert.equal(creditOnly.items[0].id, credit.id);
  assert.equal(creditOnly.items[0].funding, 'credit');

  const hidden = { includePass: false };
  assert.deepEqual(store.bookImage('p7', credit.id, undefined, hidden), png);
  assert.deepEqual(store.bookImage('p7', pass.id), png);
  assert.throws(() => store.bookImage('p7', pass.id, undefined, hidden), { status: 404, code: 'page_not_found' });
  assert.throws(() => store.saveVersion('p7', pass.id, 'version-key-1', png, hidden), { status: 404 });
  assert.throws(() => store.versionForKey('p7', pass.id, 'version-key-1', hidden), { status: 404 });
  const version = store.saveVersion('p7', credit.id, 'version-key-2', png, hidden);
  assert.deepEqual(store.versionForKey('p7', credit.id, 'version-key-2', hidden), version);
  const passVersion = store.saveVersion('p7', pass.id, 'version-key-3', png);
  assert.throws(() => store.deleteVersion('p7', pass.id, passVersion.id, hidden), { status: 404 });
  store.deleteVersion('p7', credit.id, version.id, hidden);
  // belongs() keeps its meaning for both fundings (room access is decided elsewhere).
  assert.equal(store.belongs(pass.id, 'p7'), true);
  assert.equal(store.belongs(credit.id, 'p7'), true);
  assert.equal(store.belongs(credit.id, 'other'), false);
});

test('hasCreditPages and moderation rows know the funding', (t) => {
  const store = createAiColoringStore(scratch(t));
  assert.equal(store.hasCreditPages('p8'), false);
  make(store, 'p8', PASS);
  make(store, 'p8', CREDIT, { deliver: false });
  assert.equal(store.hasCreditPages('p8'), false, 'an attempt without a page is not a page');
  const credit = make(store, 'p8', CREDIT);
  assert.equal(store.hasCreditPages('p8'), true);
  assert.equal(store.hasCreditPages(''), false);
  const rows = store.listModeration({ status: 'all' }).items;
  assert.deepEqual(rows.map((row) => row.funding).sort(), ['credit', 'pass']);
  assert.equal(rows.find((row) => row.id === credit.id).funding, 'credit');
  store.moderate(credit.id, 'removed');
  assert.equal(store.hasCreditPages('p8'), false, 'a removed page is gone from the book');
});

test('storeUse reports disk use against the cap and flags 90 %', (t) => {
  const dir = scratch(t);
  const store = createAiColoringStore(dir);
  make(store, 'p9', CREDIT);
  make(store, 'p9', PASS, { block: 'prompt' });
  const use = store.storeUse();
  assert.equal(use.capMb, 512);
  assert.equal(use.capBytes, 512 * 1024 * 1024);
  assert.equal(use.capEntries, 16384);
  assert.equal(use.entries, 2);
  assert.equal(use.usedBytes, png.length + 'prompt'.length);
  assert.equal(use.full, false);
  assert.equal(use.nearlyFull, false);

  // The same folder under a cap that cannot take one more 4 MiB page.
  const small = createAiColoringStore(dir, { storeMb: '4' }).storeUse();
  assert.equal(small.full, true);
  assert.equal(small.nearlyFull, true);

  // One 45.5 MiB outline written straight to disk, read under three caps.
  const busy = scratch(t);
  mkdirSync(join(busy, '.ai-coloring'), { recursive: true });
  const name = ['ai_' + 'd'.repeat(24), sha('x'), 'ROOM', Date.now(), 'none', CREDIT, 'entry'].join('.');
  writeFileSync(join(busy, '.ai-coloring', name), Buffer.alloc(45.5 * 1024 * 1024, 1));
  const under = createAiColoringStore(busy, { storeMb: '51' }).storeUse(); // 89 %, a page still fits
  assert.deepEqual([under.full, under.nearlyFull], [false, false]);
  const ninety = createAiColoringStore(busy, { storeMb: '50' }).storeUse(); // 91 %, a page still fits
  assert.deepEqual([ninety.full, ninety.nearlyFull], [false, true]);
  assert.equal(ninety.usedMb, 45.5);
  const full = createAiColoringStore(busy, { storeMb: '49' }).storeUse(); // 45.5 + 4 > 49
  assert.deepEqual([full.full, full.nearlyFull], [true, true]);
});

test('replay: a delivered page for the same request key, before any allowance check', (t) => {
  const store = createAiColoringStore(scratch(t));
  assert.equal(store.replay('ann', 'ROOM', undefined), null);
  assert.equal(store.replay('ann', 'ROOM', 'key-00000001'), null);
  const entry = make(store, 'ann', CREDIT, { key: 'key-00000001' });
  assert.equal(store.replay('ann', 'ROOM', 'key-00000001'), entry);
  assert.equal(store.replay('ann', 'OTHER', 'key-00000001'), null, 'scoped to the room');
  assert.equal(store.replay('bob', 'ROOM', 'key-00000001'), null, 'scoped to the owner');
  const attempt = make(store, 'ann', CREDIT, { key: 'key-00000002', deliver: false });
  assert.ok(attempt);
  assert.equal(store.replay('ann', 'ROOM', 'key-00000002'), null, 'an attempt without a page is not replayed');
  store.moderate(entry.id, 'removed');
  assert.throws(() => store.replay('ann', 'ROOM', 'key-00000001'), (err) => err.status === 410 && err.code === 'page_removed');
  assert.deepEqual(store.begin('ann', 'ROOM', 'key-00000003', CREDIT).entry.funding, 'credit');
});

test('monthPages counts this month\'s delivered pages by funding and the pages awaiting review', (t) => {
  const dir = scratch(t);
  const store = createAiColoringStore(dir);
  make(store, 'p1', CREDIT, { room: 'R1' });
  make(store, 'p1', CREDIT, { room: 'R2' });
  const reviewed = make(store, 'p2', PASS, { room: 'R3' });
  store.moderate(reviewed.id, 'reviewed');
  const removed = make(store, 'p2', PASS, { room: 'R4' });
  store.moderate(removed.id, 'removed');
  make(store, 'p3', CREDIT, { room: 'R5', block: 'prompt' });
  make(store, 'p3', PASS, { room: 'R6', deliver: false });
  assert.deepEqual(store.monthPages(), { credit: 2, pass: 2, pendingReview: 2 });
  // Next month nothing counts as made this month; the queue is unchanged.
  const next = new Date();
  next.setUTCMonth(next.getUTCMonth() + 1, 1);
  assert.deepEqual(store.monthPages(next), { credit: 0, pass: 0, pendingReview: 2 });
});

// Fix D15: one account must not be able to fill the store with empty credit markers.
test('discard drops only an empty credit attempt, with its lock', (t) => {
  const dir = scratch(t);
  const store = createAiColoringStore(dir);
  const folder = join(dir, '.ai-coloring');
  const { entry } = store.begin('d1', 'ROOM', undefined, CREDIT);
  assert.equal(readdirSync(folder).length, 1);
  assert.equal(store.discard(entry), true);
  assert.deepEqual(readdirSync(folder), [], 'the zero-byte marker is gone');
  assert.equal(store.storeUse().entries, 0);
  assert.equal(store.deliveryStatus(entry.id), 'not_delivered');
  store.release(store.begin('d1', 'ROOM', undefined, CREDIT).entry); // the owner lock went with it
  assert.equal(store.discard(entry), false, 'twice is a no-op');

  // A pass attempt still counts toward the pass, so it stays; so do blocks and pages.
  const pass = store.begin('d2', 'ROOM', undefined, PASS).entry;
  assert.equal(store.discard(pass), false);
  store.release(pass);
  const blocked = store.begin('d3', 'ROOM', undefined, CREDIT).entry;
  store.noteBlocked(blocked, 'prompt');
  assert.equal(store.discard(blocked), false);
  store.release(blocked);
  const page = make(store, 'd3', CREDIT);
  assert.equal(store.discard(page), false);
  assert.equal(store.usage('d2').attemptsRemaining, 11);
  assert.equal(store.storeUse().entries, 4);
  assert.equal(store.discard(null), false);
});

test('prune drops empty credit markers after a day; pass markers wait for the month', (t) => {
  const dir = scratch(t);
  const folder = join(dir, '.ai-coloring');
  mkdirSync(folder, { recursive: true });
  const now = Date.now();
  const old = now - 25 * 3600_000;
  const recent = now - 3600_000;
  const write = (letter, created, consent, body) => {
    const id = 'ai_' + letter.repeat(24);
    writeFileSync(join(folder, [id, sha('pruner'), 'ROOM', created, 'none', consent, 'entry'].join('.')), body);
    return id;
  };
  const oldCredit = write('a', old, CREDIT, '');
  const recentCredit = write('b', recent, CREDIT, '');
  const oldPass = write('c', old, PASS, '');
  const oldCreditBlock = write('d', old, CREDIT, 'prompt');
  const oldCreditPage = write('e', old, CREDIT, png);
  const store = createAiColoringStore(dir);
  assert.equal(store.storeUse().entries, 5);
  store.release(store.begin('someone', 'ROOM', undefined, CREDIT).entry); // begin prunes
  const left = new Set(readdirSync(folder).map((name) => name.slice(0, 27)));
  assert.equal(left.has(oldCredit), false, 'an empty credit attempt older than a day is pruned');
  assert.equal(left.has(recentCredit), true, 'a fresh one stays until it is a day old');
  assert.equal(left.has(oldCreditPage), true, 'pages are never pruned');
  // Pass markers and block markers keep the month (the counts in /admin and the pass use them).
  const start = new Date(now);
  const inMonth = old >= Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
  assert.equal(left.has(oldPass), inMonth);
  assert.equal(left.has(oldCreditBlock), inMonth);
});
