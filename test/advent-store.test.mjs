/* eslint-env node */
// The Advent Calendar's storage (server/adventStore.js, docs/specs/advent.md
// 4.4 and 4.6): atomic state, boot recovery of a crashed attempt, the budget
// ledger, candidate caps, publishing four files per revision, hiding, and the
// CLI inbox import with its idempotency and safety checks. No network.
//
//   node --test test/advent-store.test.mjs
import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, lutimesSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';

import { MAX_CANDIDATES, createAdventStore, newCandidateId, renderPlaceholderPage } from '../server/adventStore.js';
import { outlineDataUrl } from '../server/aiColoringProvider.js';

const CAP = 1_000_000;
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-advent-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const clock = (start = Date.parse('2026-11-29T12:00:00Z')) => {
  let t = start;
  const now = () => t;
  now.set = (iso) => { t = Date.parse(iso); };
  now.add = (ms) => { t += ms; };
  return now;
};
const quiet = () => {};
const stateOf = (dir) => JSON.parse(readFileSync(join(dir, 'advent', 'state.json'), 'utf8'));

// A transparent outline PNG like the pipeline's output (ink as alpha).
const lineArtPng = async (w = 600, h = 400) => {
  const flat = await sharp(Buffer.from(`<svg width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="white"/><circle cx="${w / 2}" cy="${h / 2}" r="${h / 3}" fill="none" stroke="black" stroke-width="8"/><rect x="20" y="20" width="${w / 4}" height="${h / 4}" fill="none" stroke="black" stroke-width="6"/></svg>`)).png().toBuffer();
  const url = await outlineDataUrl(flat);
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
};

function writeInboxPair(dir, day, id, meta = {}, png) {
  const inbox = join(dir, 'advent', 'inbox');
  mkdirSync(inbox, { recursive: true });
  const name = `day-${String(day).padStart(2, '0')}.${id}`;
  if (png !== null) writeFileSync(join(inbox, `${name}.png`), png);
  const full = {
    v: 1, day, candidate: id, createdAt: Date.parse('2026-11-29T12:00:00Z'), source: 'ai', model: 'x-ai/grok-imagine-image-2.0',
    secondReviewModel: 'anthropic/claude-haiku-5.5', review: 'passed', hold: false, costMicroUsd: 41_000, costUnknown: false, ...meta,
  };
  if (meta !== null) writeFileSync(join(inbox, `${name}.json`), JSON.stringify(full));
  return { inbox, name };
}

test('state is created on first write only, 0700/0600, atomic, and survives a new instance', async (t) => {
  const dir = scratch(t);
  const now = clock();
  const store = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  assert.equal(existsSync(join(dir, 'advent')), false, 'nothing on disk at boot');
  store.patchDay(3, { lastError: { code: 'x', stage: null } });
  assert.equal(statSync(join(dir, 'advent')).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, 'advent', 'state.json')).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(dir, 'advent')), ['state.json'], 'no temp file left behind');
  assert.equal(stateOf(dir).days[3].lastError.code, 'x');
  const again = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  assert.equal(again.day(3).lastError.code, 'x');
});

test('a failed write throws persistence_failed and leaves memory as it was', (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  store.patchDay(1, { autoAttempts: 1 });
  chmodSync(join(dir, 'advent'), 0o500); // the rename cannot happen
  t.after(() => { try { chmodSync(join(dir, 'advent'), 0o700); } catch { /* already removed */ } });
  assert.throws(() => store.patchDay(1, { autoAttempts: 2 }), { code: 'persistence_failed' });
  assert.equal(store.day(1).autoAttempts, 1, 'memory unchanged');
  chmodSync(join(dir, 'advent'), 0o700);
  assert.equal(stateOf(dir).days[1].autoAttempts, 1, 'the old file is intact');
});

test('boot settles a leftover reservation as spent and turns generating into failed: interrupted', (t) => {
  const dir = scratch(t);
  const now = clock();
  const store = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  store.reserve(2, 66_000);
  assert.equal(store.day(2).status, 'generating');
  assert.equal(stateOf(dir).ledger.reservation.microUsd, 66_000, 'the reservation is on disk before the attempt');
  // The process dies here. Next boot:
  const errors = [];
  const original = console.error;
  console.error = (m) => errors.push(m);
  t.after(() => { console.error = original; });
  const booted = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  assert.equal(booted.get().ledger.spentMicroUsd, 66_000);
  assert.equal(booted.get().ledger.reservation, null);
  assert.equal(booted.day(2).status, 'failed');
  assert.deepEqual(booted.day(2).lastError, { code: 'interrupted', stage: null });
  assert.equal(stateOf(dir).ledger.spentMicroUsd, 66_000, 'and it is saved');
  assert.equal(booted.get().ledger.history.at(-1).unknown, true);
});

test('the budget refuses a reservation past the cap, at the boundary', (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: 132_000, warn: quiet });
  store.reserve(1, 66_000);
  store.finishAttempt(1, { png: null, model: 'm', review: 'passed', costMicroUsd: 66_000, error: { code: 'provider_unavailable', stage: null } });
  assert.equal(store.canReserve(66_000), true, 'exactly the cap is allowed');
  store.reserve(2, 66_000);
  assert.equal(store.canReserve(1), false, 'an open reservation counts');
  store.finishAttempt(2, { png: null, model: 'm', review: 'passed', costMicroUsd: 10, unknownMicroUsd: 66_000, error: null });
  assert.equal(store.get().ledger.spentMicroUsd, 132_000, 'an unknown cost settles the whole reservation');
  assert.throws(() => store.reserve(3, 1), { code: 'budget_exhausted' });
  assert.equal(store.day(1).status, 'failed');
});

test('candidates are capped at 8: the oldest unpublished one goes, the published one stays', async (t) => {
  const dir = scratch(t);
  const now = clock();
  const store = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  const png = await lineArtPng();
  const first = store.addCandidate(4, png);
  await store.publish(4, first.id);
  const ids = [];
  for (let i = 0; i < MAX_CANDIDATES + 2; i++) {
    now.add(1000);
    ids.push(store.addCandidate(4, png, { review: 'needs_review', source: 'upload' }).id);
  }
  const kept = store.day(4).candidates.map((c) => c.id);
  assert.equal(kept.length, MAX_CANDIDATES);
  assert.ok(kept.includes(first.id), 'the published candidate is never pruned');
  assert.ok(!kept.includes(ids[0]) && !kept.includes(ids[1]) && !kept.includes(ids[2]), 'the oldest unpublished went first');
  const onDisk = readdirSync(join(dir, 'advent', 'candidates')).filter((n) => n.startsWith('day-04.'));
  assert.equal(onDisk.length, MAX_CANDIDATES, 'and their files with them');
  assert.throws(() => store.deleteCandidate(4, first.id), { code: 'published' });
  assert.throws(() => store.deleteCandidate(4, 'c_000000000000'), { code: 'no_candidate' });
  store.deleteCandidate(4, ids.at(-1));
  assert.equal(store.day(4).candidates.length, MAX_CANDIDATES - 1);
});

test('publish writes four files of the right size on white, then deletes the previous revision', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const png = await lineArtPng(1536, 1024);
  const a = store.addCandidate(7, png);
  await store.publish(7, a.id);
  const pages = join(dir, 'advent', 'pages');
  assert.deepEqual(readdirSync(pages).sort(), ['day-07.r1.page.png', 'day-07.r1.sheet.png', 'day-07.r1.thumb.webp', 'day-07.r1.view.webp']);
  for (const name of readdirSync(pages)) assert.equal(statSync(join(pages, name)).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(join(pages, 'day-07.r1.sheet.png')), png, 'the sheet is the outline as is');
  const meta = async (name) => sharp(readFileSync(join(pages, name))).metadata();
  assert.equal((await meta('day-07.r1.thumb.webp')).width, 480);
  assert.equal((await meta('day-07.r1.view.webp')).width, 960);
  assert.equal((await meta('day-07.r1.page.png')).width, 1536);
  const corner = await sharp(readFileSync(join(pages, 'day-07.r1.view.webp'))).extract({ left: 0, top: 0, width: 4, height: 4 }).removeAlpha().raw().toBuffer();
  assert.ok(corner.every((v) => v >= 245), 'flattened on white');
  assert.equal(store.day(7).published.width, 1536);
  assert.equal(store.day(7).published.height, 1024);
  assert.match(store.day(7).published.etags['page.png'], /^[0-9a-f]{16}$/);
  assert.equal(store.day(7).status, 'published');
  assert.equal(store.day(7).source, 'upload');

  const b = store.addCandidate(7, await lineArtPng(900, 600), { source: 'ai', via: 'server' });
  await store.publish(7, b.id);
  assert.deepEqual(readdirSync(pages).sort(), ['day-07.r2.page.png', 'day-07.r2.sheet.png', 'day-07.r2.thumb.webp', 'day-07.r2.view.webp']);
  assert.equal(store.day(7).rev, 2);
  assert.equal(store.day(7).source, 'ai');
  assert.equal(store.publishedFile(7, 'thumb.webp'), join(pages, 'day-07.r2.thumb.webp'));
  assert.equal(store.publishedFile(7, 'other.png'), null);
  assert.equal(store.publishedFile(8, 'page.png'), null);
});

test('hide and unhide', (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  store.setHidden(5, true);
  assert.equal(store.day(5).hidden, true);
  assert.equal(stateOf(dir).days[5].hidden, true);
  store.setHidden(5, false);
  assert.equal(store.day(5).hidden, false);
});

test('inbox import: a valid pair becomes a candidate, settles its cost once and leaves the inbox empty', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const id = newCandidateId();
  const { inbox } = writeInboxPair(dir, 7, id, {}, await lineArtPng());
  const gained = await store.importInbox();
  assert.deepEqual(gained.map((g) => [g.day, g.candidate.id, g.candidate.review, g.candidate.via]), [[7, id, 'passed', 'cli']]);
  assert.deepEqual(readdirSync(inbox), []);
  assert.ok(existsSync(join(dir, 'advent', 'candidates', `day-07.${id}.png`)));
  assert.equal(store.get().ledger.spentMicroUsd, 41_000);
  assert.equal(store.get().ledger.history.at(-1).candidate, id);
  assert.equal(store.day(7).status, 'review');
  assert.equal(stateOf(dir).days[7].candidates[0].id, id);
  // Importing again finds nothing to do.
  assert.deepEqual(await store.importInbox(), []);
  assert.equal(store.get().ledger.spentMicroUsd, 41_000);
});

test('inbox import: a crash between persist and delete counts the cost once', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const id = newCandidateId();
  const png = await lineArtPng();
  const { inbox, name } = writeInboxPair(dir, 9, id, {}, png);
  const metaText = readFileSync(join(inbox, `${name}.json`), 'utf8');
  await store.importInbox();
  // Simulate the crash: the JSON is still there (and even the PNG reappears).
  writeFileSync(join(inbox, `${name}.json`), metaText);
  writeFileSync(join(inbox, `${name}.png`), png);
  const restarted = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  assert.deepEqual(await restarted.importInbox(), []);
  assert.equal(restarted.get().ledger.spentMicroUsd, 41_000, 'counted once');
  assert.equal(restarted.day(9).candidates.length, 1);
  assert.deepEqual(readdirSync(inbox), [], 'the leftovers are just deleted');
});

test('inbox import: a crash between the rename and the persist recovers the PNG from candidates/', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const id = newCandidateId();
  const png = await lineArtPng();
  const { inbox, name } = writeInboxPair(dir, 10, id, {}, png);
  mkdirSync(join(dir, 'advent', 'candidates'), { recursive: true });
  writeFileSync(join(dir, 'advent', 'candidates', `day-10.${id}.png`), png);
  rmSync(join(inbox, `${name}.png`));
  const gained = await store.importInbox();
  assert.deepEqual(gained.map((g) => g.candidate.id), [id]);
  assert.equal(store.get().ledger.spentMicroUsd, 41_000);
});

test('inbox import: "passed" without a second reviewer, or held, waits for approval', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const png = await lineArtPng();
  const a = newCandidateId();
  const b = newCandidateId();
  writeInboxPair(dir, 1, a, { secondReviewModel: '' }, png);
  writeInboxPair(dir, 2, b, { hold: true, costUnknown: true, costMicroUsd: 0 }, png);
  const gained = await store.importInbox();
  const byDay = Object.fromEntries(gained.map((g) => [g.day, g.candidate]));
  assert.equal(byDay[1].review, 'needs_review');
  assert.equal(byDay[2].review, 'passed');
  assert.equal(byDay[2].hold, true);
  assert.equal(byDay[2].costMicroUsd, 66_000, 'an unknown cost counts the full reservation');
  assert.equal(store.get().ledger.spentMicroUsd, 41_000 + 66_000);
});

test('inbox import: placeholders only when allowed', async (t) => {
  const dir = scratch(t);
  const now = clock();
  const store = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: quiet });
  const id = newCandidateId();
  writeInboxPair(dir, 3, id, { source: 'placeholder', costMicroUsd: 0, secondReviewModel: '' }, await lineArtPng());
  assert.deepEqual(await store.importInbox(), []);
  const gained = await store.importInbox({ placeholders: true });
  assert.equal(gained[0].candidate.source, 'placeholder');
  assert.equal(gained[0].candidate.review, 'needs_review', 'a placeholder never claims a second review');
});

test('inbox import refuses bad names, keys, days, sizes, formats and symlinks, and drops them after an hour', async (t) => {
  const dir = scratch(t);
  const now = clock();
  const warnings = [];
  const store = createAdventStore({ dataDir: dir, now, capMicroUsd: CAP, warn: (m) => warnings.push(m) });
  const png = await lineArtPng();
  const inbox = join(dir, 'advent', 'inbox');
  mkdirSync(inbox, { recursive: true });
  const id = () => newCandidateId();
  // Bad names.
  writeFileSync(join(inbox, `day-26.${id()}.png`), png);
  writeFileSync(join(inbox, `day-7.${id()}.png`), png);
  writeFileSync(join(inbox, `..%2fday-07.${id()}.json`), '{}');
  // A JSON without its PNG.
  writeInboxPair(dir, 4, id(), {}, null);
  // Bad keys, mismatched day, wrong types.
  writeInboxPair(dir, 5, id(), { extra: true }, png);
  writeInboxPair(dir, 6, id(), { day: 7 }, png);
  writeInboxPair(dir, 8, id(), { review: 'great' }, png);
  writeInboxPair(dir, 11, id(), { costMicroUsd: -1 }, png);
  // Not a PNG, an opaque PNG, an oversized PNG, too large in pixels.
  writeInboxPair(dir, 12, id(), {}, Buffer.from('GIF89a not really'));
  writeInboxPair(dir, 13, id(), {}, await sharp({ create: { width: 300, height: 200, channels: 3, background: 'white' } }).png().toBuffer());
  writeInboxPair(dir, 14, id(), {}, Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024 + 1)]));
  writeInboxPair(dir, 15, id(), {}, await sharp({ create: { width: 2000, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
  // A symlink posing as the PNG.
  const sym = id();
  writeFileSync(join(dir, 'outside.png'), png);
  writeInboxPair(dir, 16, sym, {}, null);
  symlinkSync(join(dir, 'outside.png'), join(inbox, `day-16.${sym}.png`));
  // A spend record with bad keys.
  writeFileSync(join(inbox, `spend.${id()}.json`), JSON.stringify({ v: 1, kind: 'spend' }));

  assert.deepEqual(await store.importInbox(), []);
  assert.equal(store.get().ledger.spentMicroUsd, 0);
  assert.equal(Object.values(store.get().days).some((d) => d.candidates.length), false);
  const before = readdirSync(inbox).length;
  assert.ok(before >= 20, 'nothing is deleted within the hour');
  assert.deepEqual(warnings, []);

  // Make every file two hours old (file times are wall-clock times).
  const old = (Date.now() - 2 * 60 * 60_000) / 1000;
  for (const name of readdirSync(inbox)) {
    try { lutimesSync(join(inbox, name), old, old); } catch { /* not supported here */ }
  }
  assert.deepEqual(await store.importInbox(), []);
  assert.deepEqual(readdirSync(inbox), [], 'stale invalid files are dropped');
  assert.ok(warnings.length > 0 && warnings.every((w) => w === '[advent] dropped an invalid inbox file'), 'no file content logged');
  assert.ok(existsSync(join(dir, 'outside.png')), 'a symlink is removed, never followed');
});

test('a spend record adds to the ledger and nothing else, once', async (t) => {
  const dir = scratch(t);
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  const inbox = join(dir, 'advent', 'inbox');
  mkdirSync(inbox, { recursive: true });
  const id = newCandidateId();
  const record = { v: 1, kind: 'spend', day: 7, candidate: id, createdAt: 1, model: 'x-ai/grok-imagine-image-2.0', costMicroUsd: 12_000, costUnknown: false, code: 'unusable_page' };
  writeFileSync(join(inbox, `spend.${id}.json`), JSON.stringify(record));
  assert.deepEqual(await store.importInbox(), []);
  assert.equal(store.get().ledger.spentMicroUsd, 12_000);
  assert.equal(store.day(7).candidates.length, 0);
  assert.equal(store.day(7).status, 'empty');
  assert.deepEqual(readdirSync(inbox), []);
  writeFileSync(join(inbox, `spend.${id}.json`), JSON.stringify(record)); // replayed after a crash
  await store.importInbox();
  assert.equal(store.get().ledger.spentMicroUsd, 12_000, 'counted once');
  const unknown = newCandidateId();
  writeFileSync(join(inbox, `spend.${unknown}.json`), JSON.stringify({ ...record, candidate: unknown, costUnknown: true, costMicroUsd: 0 }));
  await store.importInbox();
  assert.equal(store.get().ledger.spentMicroUsd, 12_000 + 66_000);
});

test('an unreadable state file is kept aside and the budget fails closed', (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'advent'), { recursive: true });
  writeFileSync(join(dir, 'advent', 'state.json'), '{not json');
  const original = console.error;
  const errors = [];
  console.error = (m) => errors.push(m);
  t.after(() => { console.error = original; });
  const store = createAdventStore({ dataDir: dir, now: clock(), capMicroUsd: CAP, warn: quiet });
  assert.equal(store.canReserve(1), false);
  assert.equal(errors.length, 1);
  assert.ok(readdirSync(join(dir, 'advent')).some((n) => n.startsWith('state.json.unreadable-')));
});

test('the placeholder page is plain line art the outline encoding accepts', async () => {
  const flat = await renderPlaceholderPage(7);
  const meta = await sharp(flat).metadata();
  assert.deepEqual([meta.width, meta.height], [1536, 1024]);
  const url = await outlineDataUrl(flat);
  assert.match(url, /^data:image\/png;base64,/);
});
