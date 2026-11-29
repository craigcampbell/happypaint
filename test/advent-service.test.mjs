/* eslint-env node */
// The Advent Calendar service (server/advent.js, docs/specs/advent.md 5.2-5.5):
// the tick window (UTC+14 today + 2), generation off/on, attempt caps and
// backoff, the budget, the auto-publish rule (D5), refusals recorded per day,
// sheetUsable before/after release, and the inbox import while generation is
// off. A fake generate stands in for the AI pipeline: no network.
//
//   node --test test/advent-service.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';

import { ADVENT_PAGE_META, createAdvent } from '../server/advent.js';
import { ADVENT_REVIEW_NOTE, loadAdventContent } from '../server/adventPrompts.js';
import { newCandidateId } from '../server/adventStore.js';
import { outlineDataUrl } from '../server/aiColoringProvider.js';

const content = loadAdventContent();
const outline = await outlineDataUrl(await sharp(Buffer.from('<svg width="900" height="600"><rect width="900" height="600" fill="white"/><circle cx="450" cy="300" r="200" fill="none" stroke="black" stroke-width="8"/></svg>')).png().toBuffer());
const quietLog = { warn() {}, error() {}, log() {} };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-advent-service-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function clock(iso) {
  let t = Date.parse(iso);
  const now = () => t;
  now.set = (next) => { t = Date.parse(next); };
  now.add = (ms) => { t += ms; };
  return now;
}
// A fake pipeline: records calls, reports a cost, returns an outline (or throws).
function fakeGenerate({ cost = 41_000, fail = null } = {}) {
  const calls = [];
  const fn = async (input, options) => {
    calls.push({ input, options });
    options.onUsage(100);
    if (fail) {
      const f = typeof fail === 'function' ? fail(calls.length) : fail;
      if (f) throw Object.assign(new Error(f.code), f);
    }
    options.onUsage(cost - 100);
    return outline;
  };
  fn.calls = calls;
  return fn;
}
function make(t, overrides = {}) {
  const now = overrides.now || clock('2026-11-29T12:00:00Z');
  const generate = overrides.generate || fakeGenerate();
  const advent = createAdvent({
    dataDir: overrides.dataDir || scratch(t), now, content, generationEnabled: true, apiKey: 'k', model: 'x-ai/grok-imagine-image-2.0',
    secondReviewModel: 'anthropic/claude-haiku-5.5', budgetMicroUsd: 15_000_000, generate, log: quietLog, ...overrides,
  });
  t.after(() => advent.stop());
  return { advent, now, generate };
}
const tickAndWait = async (advent) => { const targets = await advent.tick(); await advent.idle(); return targets; };

test('the tick window: UTC+14 today and the next two days', async (t) => {
  const cases = [
    ['2026-11-29T12:00:00Z', [1, 2]], // deploy day
    ['2026-11-30T09:59:59Z', [1, 2]],
    ['2026-11-30T10:00:00Z', [1, 2, 3]],
    ['2026-12-01T10:00:00Z', [1, 2, 3, 4]],
  ];
  for (const [at, expected] of cases) {
    const { advent } = make(t, { now: clock(at), generate: fakeGenerate({ fail: { code: 'provider_unavailable' } }) });
    assert.deepEqual(await advent.tick(), expected, at);
    await advent.idle();
  }
});

test('on Dec 24 only day 25 is left; from Dec 26 nothing is generated', async (t) => {
  const dataDir = scratch(t);
  const { advent, now, generate } = make(t, { dataDir, now: clock('2026-11-20T00:00:00Z') });
  // Publish days 1-24 through the admin path (generate-remaining-like), here directly.
  for (let day = 1; day <= 24; day++) {
    const record = advent.store.addCandidate(day, Buffer.from(outline.slice(outline.indexOf(',') + 1), 'base64'));
    await advent.store.publish(day, record.id);
  }
  now.set('2026-12-24T10:00:00Z');
  assert.deepEqual(await tickAndWait(advent), [25]);
  assert.equal(generate.calls.length, 1);
  assert.equal(advent.store.day(25).status, 'published');
  const late = make(t, { now: clock('2026-12-26T00:00:00Z') });
  assert.deepEqual(await late.advent.tick(), []);
  assert.equal(late.generate.calls.length, 0);
});

test('generation off: no calls, but the tick still imports the inbox and publishes a passing page', async (t) => {
  const dataDir = scratch(t);
  const generate = fakeGenerate();
  const { advent } = make(t, { dataDir, generate, generationEnabled: false, now: clock('2026-11-30T10:00:00Z') });
  const id = newCandidateId();
  const inbox = join(dataDir, 'advent', 'inbox');
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, `day-01.${id}.png`), Buffer.from(outline.slice(outline.indexOf(',') + 1), 'base64'));
  writeFileSync(join(inbox, `day-01.${id}.json`), JSON.stringify({
    v: 1, day: 1, candidate: id, createdAt: 1, source: 'ai', model: 'x-ai/grok-imagine-image-2.0',
    secondReviewModel: 'anthropic/claude-haiku-5.5', review: 'passed', hold: false, costMicroUsd: 41_000, costUnknown: false,
  }));
  assert.deepEqual(await tickAndWait(advent), []);
  assert.equal(generate.calls.length, 0);
  assert.equal(advent.store.day(1).status, 'published');
  assert.equal(advent.publicDocument().days[0].status, 'ready');
  assert.equal(advent.adminDocument().budget.spentMicroUsd, 41_000);
});

test('a released day without a page is logged once', async (t) => {
  const warnings = [];
  const { advent } = make(t, { generationEnabled: false, now: clock('2026-12-01T12:00:00Z'), log: { ...quietLog, warn: (m) => warnings.push(m) } });
  await advent.tick();
  await advent.tick();
  assert.deepEqual(warnings.filter((w) => w.includes('released without a page')), ['[advent] day 1 is released without a page', '[advent] day 2 is released without a page']);
});

test('auto attempts: at most 3 per day, an hour apart', async (t) => {
  const generate = fakeGenerate({ fail: { code: 'provider_unavailable' } });
  const { advent, now } = make(t, { generate, now: clock('2026-11-29T12:00:00Z') });
  await tickAndWait(advent);
  assert.equal(generate.calls.length, 2, 'days 1 and 2');
  await tickAndWait(advent);
  assert.equal(generate.calls.length, 2, 'the 1-hour backoff');
  for (let i = 0; i < 5; i++) {
    now.add(61 * 60_000);
    await tickAndWait(advent);
  }
  const days = [1, 2].map((d) => advent.store.day(d));
  assert.deepEqual(days.map((d) => d.autoAttempts), [3, 3]);
  assert.ok(generate.calls.filter((c) => c.input.prompt === content.days[0].scene).length === 3);
  assert.equal(days[0].status, 'failed');
  assert.deepEqual(days[0].lastError, { code: 'provider_unavailable', stage: null });
});

test('the budget stops the queue and is shown in the admin document', async (t) => {
  const generate = fakeGenerate({ cost: 41_000 });
  const { advent } = make(t, { generate, budgetMicroUsd: 70_000, now: clock('2026-11-30T10:00:00Z') });
  await tickAndWait(advent);
  assert.equal(generate.calls.length, 1, 'one attempt fits in $0.07');
  const doc = advent.adminDocument();
  assert.equal(doc.budget.exhausted, true);
  assert.equal(doc.budget.spentMicroUsd, 41_000);
  assert.deepEqual(doc.days[1].lastError, { code: 'budget_exhausted', stage: null });
  await tickAndWait(advent);
  assert.equal(generate.calls.length, 1, 'no more attempts');
});

test('the attempt sends the day scene with its art direction and settles the reported cost', async (t) => {
  const generate = fakeGenerate({ cost: 52_000 });
  const { advent } = make(t, { generate, now: clock('2026-11-30T10:00:00Z') });
  await tickAndWait(advent);
  const first = generate.calls[0];
  assert.equal(first.input.prompt, content.days[0].scene);
  assert.equal(first.input.detail, 'simple');
  assert.match(first.options.artDirection.lead, /cute coloring-book page/);
  assert.equal(first.options.artDirection.people, undefined, 'cartoon people by default');
  assert.equal(first.options.reviewNote, ADVENT_REVIEW_NOTE, 'every advent attempt carries the folklore note');
  assert.equal(first.options.secondReviewModel, 'anthropic/claude-haiku-5.5');
  assert.equal(first.options.lineArtCheck, true);
  assert.equal(advent.adminDocument().budget.spentMicroUsd, 52_000 * 3);
  assert.equal(advent.store.get().ledger.reservation, null);
});

test('auto-publish needs a second reviewer; a second candidate for a published day waits', async (t) => {
  const off = make(t, { secondReviewModel: '', now: clock('2026-11-30T10:00:00Z') });
  await tickAndWait(off.advent);
  assert.equal(off.advent.store.day(1).status, 'review');
  assert.equal(off.advent.store.day(1).candidates[0].review, 'needs_review');
  assert.equal(off.advent.publicDocument().days[0].status, 'coming_soon');

  const on = make(t, { now: clock('2026-11-30T10:00:00Z') });
  await tickAndWait(on.advent);
  assert.equal(on.advent.store.day(1).status, 'published');
  const published = on.advent.store.day(1).published.candidate;
  // The admin asks for a new one: it waits for Approve, the live page stays.
  const second = on.advent.store.day(1).candidates.length;
  const enqueue = await fetchAdmin(on.advent, 'POST', '/api/admin/advent/days/1/generate', {});
  assert.equal(enqueue.status, 202);
  await on.advent.idle();
  assert.equal(on.advent.store.day(1).candidates.length, second + 1);
  assert.equal(on.advent.store.day(1).published.candidate, published);
  assert.equal(on.advent.store.day(1).status, 'published');

  const manual = make(t, { autoPublish: false, now: clock('2026-11-30T10:00:00Z') });
  await tickAndWait(manual.advent);
  assert.equal(manual.advent.store.day(1).status, 'review');
});

test('refusals are recorded per day; a local prompt block costs nothing', async (t) => {
  const generate = fakeGenerate({ fail: (n) => (n === 1 ? { code: 'unusable_page' } : { code: 'content_blocked', stage: 'image' }) });
  const { advent } = make(t, { generate, now: clock('2026-11-29T12:00:00Z') });
  await tickAndWait(advent);
  assert.deepEqual(advent.store.day(1).lastError, { code: 'unusable_page', stage: null });
  assert.deepEqual(advent.store.day(2).lastError, { code: 'content_blocked', stage: 'image' });
  assert.equal(advent.adminDocument().budget.spentMicroUsd, 200, 'the reported costs');

  // A content file whose scene trips the local check: no spend, no call.
  const blocked = structuredClone(content);
  blocked.days = blocked.days.map((d) => ({ ...d }));
  blocked.days[0].scene = 'A snowman holding a cigarette';
  const local = make(t, { content: blocked, now: clock('2026-11-29T12:00:00Z') });
  await tickAndWait(local.advent);
  assert.deepEqual(local.advent.store.day(1).lastError, { code: 'content_blocked', stage: 'local' });
  assert.equal(local.generate.calls.filter((c) => c.input.prompt.includes('cigarette')).length, 0);
  assert.equal(local.advent.adminDocument().budget.spentMicroUsd, 41_000, 'only day 2 spent');
});

test('sheetUsable: released, published and not hidden', async (t) => {
  const { advent, now } = make(t, { now: clock('2026-11-29T12:00:00Z') });
  await tickAndWait(advent);
  assert.equal(advent.store.day(1).status, 'published', 'generated ahead');
  assert.equal(advent.sheetUsable('advent:1'), false, 'not released yet');
  assert.equal(advent.publicDocument().days[0].title, undefined, 'no words before release');
  now.set('2026-11-30T10:00:00Z');
  assert.equal(advent.sheetUsable('advent:1'), true);
  assert.equal(advent.sheetUsable('advent:3'), false, 'released later and unpublished');
  for (const bad of ['advent:01', 'advent:26', 'advent:x', 'lib:advent:1', null]) assert.equal(advent.sheetUsable(bad), false);
  advent.store.setHidden(1, true);
  assert.equal(advent.sheetUsable('advent:1'), false, 'hidden');
  assert.equal(advent.publicDocument().days[0].status, 'coming_soon');
});

test('SEO and the season attribute never leak a future day', async (t) => {
  let override = 'auto';
  const { advent, now } = make(t, { now: clock('2026-11-29T12:00:00Z'), seasonOverride: () => override, siteOrigin: () => 'https://x.test' });
  await tickAndWait(advent);
  const early = advent.seoFor('/advent/1');
  assert.deepEqual(early, { ...ADVENT_PAGE_META, url: 'https://x.test/advent' }, 'published but unreleased: the generic page meta');
  assert.equal(JSON.stringify(early).includes('Snowman'), false);
  assert.equal(advent.seoFor('/advent'), null, 'the plain page uses PAGE_META');
  assert.equal(advent.seoFor('/adventure'), null);
  now.set('2026-11-30T10:00:00Z');
  assert.equal(advent.seoFor('/advent/1').title, 'Day 1: Snowman Says Hello | Drawesome Advent Calendar');
  assert.equal(advent.seoFor('/advent/1').url, 'https://x.test/advent/1');
  assert.equal(advent.seoFor('/advent/07').url, 'https://x.test/advent');
  const shell = '<!doctype html>\n<html lang="en"><head></head></html>';
  assert.equal(advent.applySeasonOverride(shell), shell);
  override = 'off';
  assert.match(advent.applySeasonOverride(shell), /<html data-season-override="off" lang="en">/);
  override = 'on';
  assert.match(advent.applySeasonOverride(shell), /<html data-season-override="on" lang="en">/);
});

test('placeholders: only released days get one, and never in the AI disclosure', async (t) => {
  const { advent } = make(t, { generationEnabled: false, placeholders: true, now: clock('2026-11-30T10:00:00Z') });
  await advent.tick();
  await advent.idle();
  const doc = advent.publicDocument();
  assert.equal(doc.days[0].status, 'ready');
  assert.equal(doc.days[0].ai, false);
  assert.equal(doc.days[1].released, false);
  assert.equal(advent.store.day(2).published, null);
});

// A tiny in-process call into the admin routes (no HTTP server needed).
async function fetchAdmin(advent, method, path, body) {
  const routes = [];
  const app = new Proxy({}, { get: (_t, verb) => (route, handler) => routes.push({ verb, route, handler }) });
  advent.registerRoutes(app, { adminGuard: () => true, rateOk: () => true, clientIp: () => '1' });
  const route = routes.find((r) => r.verb === method.toLowerCase() && new RegExp('^' + r.route.replace(/:[a-z]+/g, '[^/]+') + '$').test(path));
  const params = {};
  const names = [...route.route.matchAll(/:([a-z]+)/g)].map((m) => m[1]);
  const values = new RegExp('^' + route.route.replace(/:[a-z]+/g, '([^/]+)') + '$').exec(path).slice(1);
  names.forEach((n, i) => { params[n] = values[i]; });
  const result = { status: 200, body: null };
  const res = {
    set() { return res; },
    status(code) { result.status = code; return res; },
    json(value) { result.body = value; return res; },
    end() { return res; },
  };
  await route.handler({ params, body, query: {}, is: () => true, get: () => undefined }, res);
  return result;
}
