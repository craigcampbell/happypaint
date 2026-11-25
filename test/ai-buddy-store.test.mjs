// The paint buddy's ledger and consent file (server/aiBuddyStore.js): lazy
// creation, consent, reserve-then-charge, unknown costs, caps, daily limits,
// the site ceiling, month retention, crash recovery, erasure and damaged files.
// A temp directory per test and an injected clock; no server, no network.
//
//   node --test test/ai-buddy-store.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createAiBuddyStore } from '../server/aiBuddyStore.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const LIMITS = { capMicroUsd: 1_000_000, reserveMicroUsd: 20_000, globalCapMicroUsd: 25_000_000, dailyRequests: 40, dailyRefusals: 5 };
const YEARLY = { ...LIMITS, capMicroUsd: 500_000 };
const NOV_23 = Date.UTC(2026, 10, 23, 12, 0, 0);
const OWNER = 'profile_owner_1234';
const OTHER = 'profile_other_5678';

function setup(t, start = NOV_23) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-buddy-store-'));
  t.after(() => {
    try { chmodSync(dir, 0o700); } catch { /* removed already */ }
    rmSync(dir, { recursive: true, force: true });
  });
  const clock = { t: start };
  const now = () => clock.t;
  const file = join(dir, '.ai-buddy.json');
  return { dir, clock, file, make: () => createAiBuddyStore(dir, { now }) };
}

function seed(file, months, consent = {}) {
  writeFileSync(file, JSON.stringify({ version: 1, consent, months }));
}

function monthOf(owners, total = {}) {
  const sum = { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0 };
  const rows = {};
  for (const [id, row] of Object.entries(owners)) {
    rows[sha(id)] = { microUsd: 0, reserved: 0, requests: 0, drawings: 0, refused: 0, failed: 0, day: '', dayRequests: 0, dayRefused: 0, ...row };
    for (const key of Object.keys(sum)) sum[key] += rows[sha(id)][key];
  }
  return { total: { ...sum, ...total }, owners: rows };
}

function code(fn) {
  try {
    fn();
  } catch (error) {
    return { status: error.status, code: error.code };
  }
  return null;
}

function readLedger(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function captureWarnings(t) {
  const original = console.warn;
  const lines = [];
  console.warn = (...args) => lines.push(args.join(' '));
  t.after(() => { console.warn = original; });
  return lines;
}

test('nothing is written until a consent, a refusal or a request; the file is private and keyed by hash', (t) => {
  for (const first of ['grant', 'refusal', 'begin']) {
    const { file, make } = setup(t);
    const store = make();
    assert.equal(store.broken(), false);
    assert.equal(store.consent(OWNER), null);
    assert.equal(store.usage(OWNER).requests, 0);
    assert.equal(store.totals().requests, 0);
    assert.equal(store.check(OWNER, LIMITS), null);
    store.revokeConsent(OWNER);
    store.scrub(OWNER);
    store.settle(null, { costMicroUsd: 1 });
    assert.equal(existsSync(file), false);
    if (first === 'grant') store.grantConsent(OWNER, 'paint-buddy-2026-11-23');
    if (first === 'refusal') store.noteRefusal(OWNER);
    if (first === 'begin') store.begin(OWNER, LIMITS);
    assert.equal(existsSync(file), true, first);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const text = readFileSync(file, 'utf8');
    assert.equal(text.includes(OWNER), false);
    assert.equal(text.includes(sha(OWNER)), true);
    assert.equal(existsSync(file + '.tmp'), false);
  }
});

test('consent: grant, read back, revoke; a second instance agrees', (t) => {
  const { clock, make } = setup(t);
  const store = make();
  store.grantConsent(OWNER, 'paint-buddy-2026-11-23');
  assert.deepEqual(store.consent(OWNER), { version: 'paint-buddy-2026-11-23', at: clock.t });
  assert.equal(store.consent(OTHER), null);
  assert.deepEqual(make().consent(OWNER), { version: 'paint-buddy-2026-11-23', at: clock.t });
  store.revokeConsent(OWNER);
  assert.equal(store.consent(OWNER), null);
  assert.equal(make().consent(OWNER), null);
  assert.deepEqual(code(() => store.grantConsent(OWNER, 'bad version!')), { status: 400, code: 'consent_required' });
});

test('begin then settle charges the reported cost', (t) => {
  const { file, make } = setup(t);
  const store = make();
  const reservation = store.begin(OWNER, LIMITS);
  assert.deepEqual(reservation, { owner: sha(OWNER), month: '2026-11', amount: 20_000 });
  assert.equal(store.usage(OWNER).reserved, 20_000);
  assert.equal(readLedger(file).months['2026-11'].owners[sha(OWNER)].reserved, 20_000); // written before any provider call
  store.settle(reservation, { costMicroUsd: 631, outcome: 'drawing' });
  const row = store.usage(OWNER);
  assert.equal(row.microUsd, 631);
  assert.equal(row.reserved, 0);
  assert.equal(row.requests, 1);
  assert.equal(row.drawings, 1);
  const total = store.totals();
  assert.equal(total.microUsd, 631);
  assert.equal(total.reserved, 0);
  assert.equal(total.requests, 1);
  assert.equal(total.drawings, 1);
  assert.equal(total.subscribers, 1);
  assert.equal(readLedger(file).months['2026-11'].total.microUsd, 631);
  // A second settle of the same reservation changes nothing.
  store.settle(reservation, { costMicroUsd: 999, outcome: 'drawing' });
  assert.equal(store.usage(OWNER).microUsd, 631);
});

test('an unknown cost charges the whole reservation, or the reported cost when it is higher', (t) => {
  const { make } = setup(t);
  const store = make();
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 86, unknownCost: true, outcome: 'failed' });
  assert.equal(store.usage(OWNER).microUsd, 20_000);
  assert.equal(store.usage(OWNER).failed, 1);
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 31_000, unknownCost: true, outcome: 'failed' });
  assert.equal(store.usage(OWNER).microUsd, 51_000);
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: NaN, outcome: 'failed' });
  assert.equal(store.usage(OWNER).microUsd, 71_000);
  assert.equal(store.usage(OWNER).reserved, 0);
});

test('caps: monthly and yearly; check agrees with begin and never writes', (t) => {
  const cases = [
    { limits: LIMITS, at: 985_000, expect: 'monthly_limit' },
    { limits: LIMITS, at: 980_000, expect: null },
    { limits: YEARLY, at: 485_000, expect: 'monthly_limit' },
    { limits: YEARLY, at: 480_000, expect: null },
  ];
  for (const c of cases) {
    const { file, make } = setup(t);
    seed(file, { '2026-11': monthOf({ [OWNER]: { microUsd: c.at } }) });
    const before = readFileSync(file);
    const store = make();
    assert.equal(store.check(OWNER, c.limits), c.expect);
    assert.deepEqual(readFileSync(file), before);
    const got = code(() => store.begin(OWNER, c.limits));
    if (c.expect) {
      assert.deepEqual(got, { status: 429, code: 'monthly_limit' });
      assert.deepEqual(readFileSync(file), before);
    } else {
      assert.equal(got, null);
      assert.equal(store.usage(OWNER).reserved, 20_000);
    }
  }
});

test('daily request limit, refusals and the UTC day roll-over', (t) => {
  const { file, clock, make } = setup(t);
  const store = make();
  for (let i = 0; i < 40; i += 1) store.begin(OWNER, LIMITS);
  const before = readFileSync(file);
  assert.equal(store.check(OWNER, LIMITS), 'daily_limit');
  assert.deepEqual(readFileSync(file), before);
  assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 429, code: 'daily_limit' });
  assert.equal(code(() => store.begin(OTHER, LIMITS)), null);
  clock.t = Date.UTC(2026, 10, 24, 0, 0, 0, 1);
  assert.equal(store.check(OWNER, LIMITS), null);
  assert.equal(code(() => store.begin(OWNER, LIMITS)), null);
  assert.equal(store.usage(OWNER).dayRequests, 1);
  assert.equal(store.usage(OWNER).requests, 41);
});

test('five refused settles, or five word-filter refusals, cool an account off until tomorrow', (t) => {
  {
    const { file, make } = setup(t);
    const store = make();
    for (let i = 0; i < 5; i += 1) store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 61, outcome: 'refused' });
    const before = readFileSync(file);
    assert.equal(store.check(OWNER, LIMITS), 'cooling_off');
    assert.deepEqual(readFileSync(file), before);
    assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 429, code: 'cooling_off' });
    assert.equal(store.usage(OWNER).refused, 5);
    assert.equal(store.usage(OWNER).microUsd, 305);
  }
  {
    const { clock, make } = setup(t);
    const store = make();
    for (let i = 0; i < 5; i += 1) store.noteRefusal(OWNER);
    assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 429, code: 'cooling_off' });
    const row = store.usage(OWNER);
    assert.equal(row.requests, 0);
    assert.equal(row.reserved, 0);
    assert.equal(row.refused, 5);
    assert.equal(store.totals().refused, 5);
    assert.equal(store.totals().requests, 0);
    clock.t = Date.UTC(2026, 10, 24, 0, 0, 0, 1);
    assert.equal(store.check(OWNER, LIMITS), null);
    assert.equal(make().usage(OWNER).refused, 5);
  }
});

test('the site ceiling stops every account with 503 global_limit', (t) => {
  const { file, make } = setup(t);
  seed(file, { '2026-11': monthOf({ [OTHER]: {} }, { microUsd: 25_000_000 }) });
  const store = make();
  for (const id of [OWNER, OTHER, 'someone_new']) {
    assert.equal(store.check(id, LIMITS), 'global_limit');
    assert.deepEqual(code(() => store.begin(id, LIMITS)), { status: 503, code: 'global_limit' });
  }
});

test('months: a new month reads zero, the previous one is kept, older ones go', (t) => {
  const { file, clock, make } = setup(t, Date.UTC(2026, 11, 1, 0, 0, 0));
  seed(file, {
    '2026-10': monthOf({ [OWNER]: { microUsd: 5_000, drawings: 3 } }),
    '2026-11': monthOf({ [OWNER]: { microUsd: 7_000, drawings: 4, day: '2026-11-30', dayRequests: 4 } }),
  });
  const store = make();
  const row = store.usage(OWNER);
  assert.equal(row.month, '2026-12');
  assert.equal(row.microUsd, 0);
  assert.equal(row.dayRequests, 0);
  assert.equal(store.totals().microUsd, 0);
  store.begin(OTHER, LIMITS);
  const ledger = readLedger(file);
  assert.deepEqual(Object.keys(ledger.months).sort(), ['2026-11', '2026-12']);
  assert.equal(ledger.months['2026-11'].owners[sha(OWNER)].microUsd, 7_000);
  assert.equal(clock.t, Date.UTC(2026, 11, 1));
});

test('a reservation begun in November and settled in December is charged to November', (t) => {
  const { file, clock, make } = setup(t, Date.UTC(2026, 10, 30, 23, 59, 59));
  const store = make();
  const reservation = store.begin(OWNER, LIMITS);
  clock.t = Date.UTC(2026, 11, 1, 0, 0, 5);
  store.settle(reservation, { costMicroUsd: 631, outcome: 'drawing' });
  const ledger = readLedger(file);
  assert.equal(ledger.months['2026-11'].owners[sha(OWNER)].microUsd, 631);
  assert.equal(ledger.months['2026-11'].owners[sha(OWNER)].reserved, 0);
  assert.equal(ledger.months['2026-11'].total.microUsd, 631);
  assert.equal(ledger.months['2026-12'], undefined);
  assert.equal(store.usage(OWNER).microUsd, 0);
});

test('crash recovery: a reservation left by a dead process is charged on load', (t) => {
  const { file, make } = setup(t);
  make().begin(OWNER, LIMITS);
  const after = make();
  const row = after.usage(OWNER);
  assert.equal(row.microUsd, 20_000);
  assert.equal(row.reserved, 0);
  assert.equal(after.totals().microUsd, 20_000);
  assert.equal(after.totals().reserved, 0);
  after.noteRefusal(OTHER);
  const ledger = readLedger(file);
  assert.equal(ledger.months['2026-11'].owners[sha(OWNER)].microUsd, 20_000);
  assert.equal(ledger.months['2026-11'].total.reserved, 0);
});

test('scrub erases consent and rows in both months, leaves others and totals, and stays erased', (t) => {
  const { file, clock, make } = setup(t, Date.UTC(2026, 10, 20));
  const store = make();
  store.grantConsent(OWNER, 'paint-buddy-2026-11-23');
  store.grantConsent(OTHER, 'paint-buddy-2026-11-23');
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 100, outcome: 'drawing' });
  clock.t = Date.UTC(2026, 11, 2);
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 200, outcome: 'drawing' });
  store.settle(store.begin(OTHER, LIMITS), { costMicroUsd: 300, outcome: 'drawing' });
  const inFlight = store.begin(OWNER, LIMITS);
  store.scrub(OWNER);
  store.scrub(OWNER);
  const text = readFileSync(file, 'utf8');
  assert.equal(text.includes(sha(OWNER)), false);
  assert.equal(store.consent(OWNER), null);
  assert.deepEqual(store.consent(OTHER).version, 'paint-buddy-2026-11-23');
  const ledger = readLedger(file);
  assert.equal(ledger.months['2026-12'].owners[sha(OTHER)].microUsd, 300);
  assert.equal(ledger.months['2026-11'].total.microUsd, 100);
  assert.equal(ledger.months['2026-12'].total.microUsd, 500);
  store.settle(inFlight, { costMicroUsd: 50, outcome: 'drawing' });
  assert.equal(readFileSync(file, 'utf8').includes(sha(OWNER)), false);
  assert.equal(readLedger(file).months['2026-12'].total.microUsd, 550);
  assert.equal(readLedger(file).months['2026-12'].total.reserved, 0);
  assert.equal(make().usage(OWNER).microUsd, 0);
});

test('scrub on a missing file succeeds without creating one', (t) => {
  const { file, make } = setup(t);
  make().scrub(OWNER);
  assert.equal(existsSync(file), false);
});

test('a file that cannot be parsed: broken, refuses, untouched; scrub succeeds when the account is not in it', (t) => {
  const warnings = captureWarnings(t);
  const { file, make } = setup(t);
  writeFileSync(file, '{');
  const store = make();
  assert.equal(store.broken(), true);
  assert.equal(store.check(OWNER, LIMITS), 'unavailable');
  assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 503, code: 'unavailable' });
  assert.doesNotThrow(() => store.noteRefusal(OWNER));
  assert.equal(store.consent(OWNER), null);
  assert.deepEqual(code(() => store.grantConsent(OWNER, 'paint-buddy-2026-11-23')), { status: 503, code: 'unavailable' });
  assert.deepEqual(code(() => store.revokeConsent(OWNER)), { status: 503, code: 'storage_failed' });
  store.settle({ owner: sha(OWNER), month: '2026-11', amount: 20_000 }, { costMicroUsd: 5, outcome: 'drawing' });
  assert.doesNotThrow(() => store.scrub(OWNER));
  assert.doesNotThrow(() => store.scrub(OTHER));
  assert.equal(readFileSync(file, 'utf8'), '{');
  assert.deepEqual(warnings, ['[ai-buddy] ledger unreadable']);
  // A well-formed JSON file with the wrong shape is broken too.
  writeFileSync(file, JSON.stringify({ version: 1, consent: {}, months: { '2026-11': { total: { microUsd: 1.5 }, owners: {} } } }));
  assert.equal(make().broken(), true);
});

test('a cut-off file that holds the account: scrub refuses for it and succeeds for another', (t) => {
  captureWarnings(t);
  const { file, make } = setup(t);
  const text = '{ "consent": { "' + sha(OTHER) + '"';
  writeFileSync(file, text);
  const store = make();
  assert.equal(store.broken(), true);
  assert.deepEqual(code(() => store.scrub(OTHER)), { status: 503, code: 'storage_failed' });
  assert.doesNotThrow(() => store.scrub(OWNER));
  assert.equal(readFileSync(file, 'utf8'), text);
});

test('a file that cannot be read at all: broken, and scrub throws', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads any file');
  captureWarnings(t);
  const { file, make } = setup(t);
  seed(file, {});
  chmodSync(file, 0o000);
  t.after(() => { try { chmodSync(file, 0o600); } catch { /* removed already */ } });
  const store = make();
  assert.equal(store.broken(), true);
  assert.deepEqual(code(() => store.scrub(OTHER)), { status: 503, code: 'storage_failed' });
});

test('a failing write: begin throws storage_failed and nothing changes; three failures break the store', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes anywhere');
  const warnings = captureWarnings(t);
  const { dir, file, make } = setup(t);
  const store = make();
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 631, outcome: 'drawing' });
  const before = store.usage(OWNER);
  const totalBefore = store.totals();
  const bytes = readFileSync(file);
  chmodSync(dir, 0o500);
  t.after(() => { try { chmodSync(dir, 0o700); } catch { /* removed already */ } });
  assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 503, code: 'storage_failed' });
  assert.deepEqual(store.usage(OWNER), before);
  assert.deepEqual(store.totals(), totalBefore);
  assert.deepEqual(code(() => store.begin(OTHER, LIMITS)), { status: 503, code: 'storage_failed' });
  assert.equal(store.usage(OTHER).requests, 0);
  assert.equal(store.totals().subscribers, 1);
  assert.deepEqual(code(() => store.grantConsent(OWNER, 'paint-buddy-2026-11-23')), { status: 503, code: 'storage_failed' });
  assert.equal(store.consent(OWNER), null);
  assert.equal(store.broken(), true); // three failed writes in a row
  assert.deepEqual(code(() => store.begin(OWNER, LIMITS)), { status: 503, code: 'unavailable' });
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(warnings, ['[ai-buddy] ledger write failed']);
  // An account can still be erased once the disk is writable again.
  chmodSync(dir, 0o700);
  store.scrub(OWNER);
  assert.equal(readFileSync(file, 'utf8').includes(sha(OWNER)), false);
});

test('a failed write after a refusal or a settle keeps the numbers in memory and the next write carries them', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes anywhere');
  captureWarnings(t);
  const { dir, file, make } = setup(t);
  const store = make();
  const reservation = store.begin(OWNER, LIMITS);
  chmodSync(dir, 0o500);
  store.settle(reservation, { costMicroUsd: 631, outcome: 'drawing' });
  assert.doesNotThrow(() => store.noteRefusal(OWNER));
  assert.equal(store.usage(OWNER).microUsd, 631);
  assert.equal(store.usage(OWNER).refused, 1);
  chmodSync(dir, 0o700);
  store.noteRefusal(OTHER);
  const row = readLedger(file).months['2026-11'].owners[sha(OWNER)];
  assert.equal(row.microUsd, 631);
  assert.equal(row.refused, 1);
  assert.equal(row.reserved, 0);
});

test('revoking consent takes effect at once even when the write fails', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes anywhere');
  captureWarnings(t);
  const { dir, make } = setup(t);
  const store = make();
  store.grantConsent(OWNER, 'paint-buddy-2026-11-23');
  chmodSync(dir, 0o500);
  assert.deepEqual(code(() => store.revokeConsent(OWNER)), { status: 503, code: 'storage_failed' });
  assert.equal(store.consent(OWNER), null);
  chmodSync(dir, 0o700);
  store.revokeConsent(OWNER); // retried: memory still differs from the file
  assert.equal(make().consent(OWNER), null);
});

test('every number in the stored file is a whole number', (t) => {
  const { file, clock, make } = setup(t);
  const store = make();
  store.grantConsent(OWNER, 'paint-buddy-2026-11-23');
  store.settle(store.begin(OWNER, LIMITS), { costMicroUsd: 630.2, outcome: 'drawing' });
  store.settle(store.begin(OTHER, LIMITS), { costMicroUsd: 0.000001, outcome: 'refused' });
  store.noteRefusal(OWNER);
  clock.t += 0.5;
  store.settle(store.begin(OWNER, { ...LIMITS }), { costMicroUsd: 61, unknownCost: true, outcome: 'failed' });
  const walk = (value) => {
    if (typeof value === 'number') assert.ok(Number.isSafeInteger(value), String(value));
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(readLedger(file));
  assert.equal(store.usage(OWNER).microUsd, 631 + 20_000);
});
