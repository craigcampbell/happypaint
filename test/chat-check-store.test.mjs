// The chat check's spend ledger (server/chatCheckStore.js, chat spec 4.5, 5.6, D13, D14, D25): block
// reservations and crash recovery, the month roll written at once, the daily share, the budget alerts, account
// rows and erasure, version-1 files and damaged files. A temp directory per test, an injected clock and timers;
// no server, no network.
//
//   node --test test/chat-check-store.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';

import {
  CHAT_CHECK_FILE, chatCheckDayShare, chatCheckSenderKey, createChatCheckStore,
} from '../server/chatCheckStore.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const NOV_26 = Date.UTC(2026, 10, 26, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 86_400_000;
const CAP = 20_000_000;
const OWNER = 'profile_owner_1234';
const OTHER = 'profile_other_5678';

// A manual timer queue: timers fire only when the test says so.
function manualTimers() {
  const queue = new Map();
  let next = 1;
  return {
    set(fn, ms) { const id = next++; queue.set(id, { fn, ms }); return id; },
    clear(id) { queue.delete(id); },
    fire() { const due = [...queue.values()]; queue.clear(); for (const t of due) t.fn(); return due.length; },
    get size() { return queue.size; },
  };
}

function setup(t, { start = NOV_26, ...options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'chat-check-store-'));
  t.after(() => {
    try { chmodSync(dir, 0o700); } catch { /* removed already */ }
    rmSync(dir, { recursive: true, force: true });
  });
  const clock = { t: start };
  const timers = manualTimers();
  const logs = [];
  const file = join(dir, CHAT_CHECK_FILE);
  const make = (more = {}) => createChatCheckStore(dir, {
    now: () => clock.t, capMicroUsd: CAP, reserveMicroUsd: 1000, timers, log: (line) => logs.push(line), ...options, ...more,
  });
  return { dir, clock, timers, logs, file, make };
}

const readLedger = (file) => JSON.parse(readFileSync(file, 'utf8'));
const onDisk = (file) => { const raw = readLedger(file); return raw.spent + raw.block; };

test('nothing is written until a reservation; the file is private, versioned and keyed by hash only', (t) => {
  const { dir, file, make, timers } = setup(t);
  const store = make();
  assert.equal(existsSync(file), false, 'construction does no I/O');
  assert.equal(store.broken(), false);
  assert.equal(store.check(), null);
  assert.equal(store.usage().spent, 0);
  assert.equal(store.senderChecks(OWNER), 0);
  assert.deepEqual(store.crossedAlerts(), []);
  store.scrub(OWNER);
  store.flush();
  store.stop();
  assert.equal(timers.size, 0);
  assert.equal(existsSync(file), false, 'reading, the day roll, scrub and stop never create the file');
  const { reservation } = store.begin();
  assert.ok(reservation);
  assert.equal(existsSync(file), true);
  store.settle(reservation, { costMicroUsd: 140 });
  store.noteSender(OWNER);
  store.countOutcome('checks');
  store.countOutcome('ok');
  store.stop();
  const raw = readLedger(file);
  assert.equal(raw.version, 2);
  assert.equal(raw.month, '2026-11');
  assert.equal(raw.spent, 140);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, 'utf8');
  assert.equal(text.includes(OWNER), false, 'no raw profile id');
  assert.ok(raw.senders[sha(`chat-check:${OWNER}`)], 'the account row is keyed by sha256("chat-check:" + id)');
  assert.equal(chatCheckSenderKey(OWNER), sha(`chat-check:${OWNER}`));
  assert.deepEqual(raw.days['2026-11-26'], { spent: 140, checks: 1 });
  assert.equal(raw.totals.checks, 1);
  assert.equal(raw.totals.ok, 1);
  assert.ok(existsSync(dir));
});

test('the cap is never exceeded with reservations in flight; an unknown cost is charged whole', (t) => {
  const { make } = setup(t, { capMicroUsd: 2_000_000, dayFloor: 0, blockMicroUsd: 50_000 });
  const store = make();
  let granted = 0;
  let refused = 0;
  const live = [];
  for (let i = 0; i < 30_000; i += 1) {
    const out = store.begin();
    if (out.error) {
      assert.equal(out.error, 'month_limit');
      refused += 1;
      continue;
    }
    granted += 1;
    live.push(out.reservation);
    const u = store.usage();
    assert.ok(u.spent + u.held <= 2_000_000, 'spent plus held stays within the cap');
    if (live.length > 20) {
      const r = live.shift();
      if (i % 50 === 0) store.settle(r, { unknownCost: true });
      else store.settle(r, { costMicroUsd: 210 });
    }
  }
  for (const r of live) store.settle(r, { costMicroUsd: 210 });
  const u = store.usage();
  assert.ok(u.spent <= 2_000_000, `spent ${u.spent} stays within the cap`);
  assert.ok(granted > 8000 && refused > 0);
  // An unknown cost charges the whole reservation, or the reported cost when that is higher.
  const { make: make2 } = setup(t);
  const s2 = make2();
  s2.settle(s2.begin().reservation, { unknownCost: true });
  assert.equal(s2.usage().spent, 1000);
  s2.settle(s2.begin().reservation, { costMicroUsd: null });
  assert.equal(s2.usage().spent, 2000);
  s2.settle(s2.begin().reservation, { costMicroUsd: 1500, unknownCost: true });
  assert.equal(s2.usage().spent, 3500);
  // A settle is applied once.
  const { reservation } = s2.begin();
  assert.equal(s2.settle(reservation, { costMicroUsd: 100 }).charged, 100);
  assert.equal(s2.settle(reservation, { costMicroUsd: 100 }).charged, 0);
  assert.equal(s2.usage().spent, 3600);
  assert.equal(s2.usage().held, 0);
});

test('the file always covers what memory spent plus what is in flight; a crash reload never under-counts', (t) => {
  const { file, make } = setup(t, { dayFloor: 0 });
  const store = make();
  const open = [];
  let trueSpent = 0;
  for (let i = 0; i < 3000; i += 1) {
    const { reservation } = store.begin();
    open.push(reservation);
    if (open.length > 8) {
      const cost = 100 + (i % 200);
      store.settle(open.shift(), { costMicroUsd: cost });
      trueSpent += cost;
    }
    const u = store.usage();
    assert.ok(onDisk(file) >= u.spent + u.held, 'invariant: file spent + block >= memory spent + held');
  }
  // The process dies with 8 checks in flight: their cost is unknown, so the truth is at most spent + held.
  const u = store.usage();
  assert.equal(u.spent, trueSpent);
  const reloaded = make();
  const after = reloaded.usage().spent;
  assert.ok(after >= u.spent + u.held, `never under: ${after} >= ${u.spent + u.held}`);
  assert.ok(after - (u.spent + u.held) <= 50_000 + 8 * 1000, 'over-counts by at most one block and the reservations in flight');
  // The block is charged into today's spend too, and the reload starts with no block on disk.
  assert.equal(reloaded.usage().day.spent, after);
});

test('a crash right after the month roll never under-counts the new month (review case 2)', (t) => {
  const { clock, file, make } = setup(t, { start: Date.UTC(2026, 10, 30, 23, 59, 0), dayFloor: 0 });
  const store = make();
  for (let i = 0; i < 20; i += 1) store.settle(store.begin().reservation, { costMicroUsd: 300 });
  store.stop();
  assert.equal(readLedger(file).month, '2026-11');
  clock.t = Date.UTC(2026, 11, 1, 0, 0, 1);
  // The first look in December writes December at once, before any reservation.
  assert.equal(store.check(), null);
  const rolled = readLedger(file);
  assert.equal(rolled.month, '2026-12');
  assert.equal(rolled.spent, 0);
  assert.deepEqual({ month: rolled.previous.month, spent: rolled.previous.spent }, { month: '2026-11', spent: 6000 });
  let trueSpent = 0;
  const open = [];
  for (let i = 0; i < 60; i += 1) {
    open.push(store.begin().reservation);
    if (open.length > 4) { store.settle(open.shift(), { costMicroUsd: 400 }); trueSpent += 400; }
  }
  const u = store.usage();
  assert.equal(u.month, '2026-12');
  assert.equal(u.spent, trueSpent);
  // No flush: the process dies within 5 s.
  const reloaded = make();
  assert.equal(reloaded.usage().month, '2026-12');
  assert.ok(reloaded.usage().spent >= u.spent + u.held, 'the new month is never under-counted');
  assert.equal(reloaded.usage().previous.spent, 6000);
});

test('a reservation that straddles the month roll settles into nothing', (t) => {
  const { clock, make } = setup(t, { start: Date.UTC(2026, 10, 30, 23, 59, 59), dayFloor: 0 });
  const store = make();
  const { reservation } = store.begin();
  clock.t = Date.UTC(2026, 11, 1, 0, 0, 1);
  assert.equal(store.usage().month, '2026-12');
  assert.equal(store.settle(reservation, { costMicroUsd: 700 }).charged, 0);
  assert.equal(store.usage().spent, 0);
  assert.equal(store.usage().held, 0);
});

test('day share: the floor rule on day 1, day 29 and the last day; a lowered cap; F = 0; the 00:00 UTC roll', (t) => {
  // The formula itself, in micro-dollars.
  assert.equal(chatCheckDayShare({ left: 20_000_000, capMicroUsd: 20_000_000, floor: 0.5, daysLeft: 30, daysInMonth: 30 }), 10_333_333);
  // The spec's worked example: $17.09 left on the 26th of November keeps 4 x $0.33 (15,758,211.67 rounded down:
  // the share is always rounded toward the floor that is kept).
  assert.equal(chatCheckDayShare({ left: 17_091_545, capMicroUsd: 20_000_000, floor: 0.5, daysLeft: 5, daysInMonth: 30 }), 15_758_211);
  // Day 29 of 30 with $3 left keeps one later day's floor; the last day may spend everything left.
  assert.equal(chatCheckDayShare({ left: 3_000_000, capMicroUsd: 20_000_000, floor: 0.5, daysLeft: 2, daysInMonth: 30 }), 2_666_666);
  assert.equal(chatCheckDayShare({ left: 1_234_567, capMicroUsd: 20_000_000, floor: 0.5, daysLeft: 1, daysInMonth: 30 }), 1_234_567);
  // A cap lowered mid-month: the floor term goes negative, so the share is an even split, never negative.
  assert.equal(chatCheckDayShare({ left: 1_000_000, capMicroUsd: 10_000_000, floor: 0.5, daysLeft: 16, daysInMonth: 30 }), 62_500);
  assert.equal(chatCheckDayShare({ left: -5, capMicroUsd: 10_000_000, floor: 0.5, daysLeft: 16, daysInMonth: 30 }), 0);
  // F = 0: the whole of what is left.
  assert.equal(chatCheckDayShare({ left: 20_000_000, capMicroUsd: 20_000_000, floor: 0, daysLeft: 30, daysInMonth: 30 }), 20_000_000);

  // In the store: November 1st gets $10.33 of $20.
  const { clock, file, make } = setup(t, { start: Date.UTC(2026, 10, 1, 9, 0, 0), dayFloor: 0.5 });
  const store = make();
  assert.equal(store.usage().day.share, 10_333_333);
  assert.equal(store.usage().day.date, '2026-11-01');
  // The last day of the month may spend all that is left.
  const { make: makeLast } = setup(t, { start: Date.UTC(2026, 10, 30, 9, 0, 0), dayFloor: 0.5 });
  assert.equal(makeLast().usage().day.share, CAP);

  // begin refuses with day_limit once the share cannot fit one reservation, and the day is marked tripped.
  const { make: makeSmall, clock: smallClock } = setup(t, { start: Date.UTC(2026, 10, 1, 9, 0, 0), capMicroUsd: 30_000, dayFloor: 0.5 });
  const small = makeSmall();
  // 30 days: day 1 keeps 29 x 0.5 x 30,000 / 30 = 14,500, so its share is 15,500.
  assert.equal(small.usage().day.share, 15_500);
  let n = 0;
  for (;;) {
    const out = small.begin();
    if (out.error) { assert.equal(out.error, 'day_limit'); break; }
    small.settle(out.reservation, { costMicroUsd: 1000 });
    n += 1;
  }
  assert.equal(n, 15);
  assert.equal(small.usage().day.tripped, true);
  assert.equal(small.check({ withHeld: false }), 'day_limit');
  // The roll at 00:00 UTC gives the next day its own share.
  smallClock.t = Date.UTC(2026, 10, 2, 0, 0, 0);
  const share2 = small.usage().day.share;
  // Left 15,000 with 29 days left: keep 28 x 500 = 14,000, so 1,000.
  assert.equal(share2, 1_000);
  assert.equal(small.usage().day.tripped, false);
  assert.equal(small.check(), null);
  assert.ok(small.begin().reservation);

  // F = 0 disables the daily share.
  const { make: makeFree } = setup(t, { start: Date.UTC(2026, 10, 1, 9, 0, 0), dayFloor: 0 });
  assert.equal(makeFree().usage().day.share, CAP);

  // The share is written with the next flush.
  store.settle(store.begin().reservation, { costMicroUsd: 200 });
  store.flush();
  assert.equal(readLedger(file).day.share, 10_333_333);
  clock.t += DAY;
  store.countOutcome('checks');
  store.flush();
  assert.equal(readLedger(file).day.date, '2026-11-02');
});

test('a restart with a different cap works today\'s share out again from what the month had at 00:00', (t) => {
  const { file, make } = setup(t, { start: Date.UTC(2026, 10, 1, 9, 0, 0), dayFloor: 0.5 });
  const store = make();
  store.settle(store.begin().reservation, { costMicroUsd: 2_000_000 });
  store.stop();
  assert.equal(readLedger(file).block, 0, 'a clean stop leaves no headroom block to charge on the next start');
  const lower = make({ capMicroUsd: 10_000_000 });
  // At 00:00 the month had $10 of the new cap left: keep 29 x 0.5 x 10 / 30 = 4.8333.
  assert.equal(lower.usage().day.share, 5_166_666);
  assert.equal(lower.usage().day.spent, 2_000_000);
});

test('alerts: 50, 80 and 100 once each a month; they survive a reload; 100 fires while spent is below the cap', (t) => {
  const { clock, file, make } = setup(t, { capMicroUsd: 10_000, dayFloor: 0 });
  const store = make();
  const take = (cost) => store.settle(store.begin().reservation, { costMicroUsd: cost });
  take(4000);
  assert.deepEqual(store.crossedAlerts(), []);
  take(1000); // 5,000 = 50%
  assert.deepEqual(store.crossedAlerts(), [50]);
  assert.deepEqual(store.crossedAlerts(), []);
  take(2900); // 7,900
  assert.deepEqual(store.crossedAlerts(), []);
  take(100); // 8,000 = 80%
  assert.deepEqual(store.crossedAlerts(), [80]);
  take(1000); // 9,000: one more 1,000 reservation still fits exactly
  assert.deepEqual(store.crossedAlerts(), []);
  take(1); // 9,001: the month can no longer fit one reservation, though spent is below the cap
  assert.ok(store.usage().spent < 10_000);
  assert.deepEqual(store.crossedAlerts(), [100]);
  assert.equal(store.check({ withHeld: false }), 'month_limit');
  assert.ok(readLedger(file).alerts['100'] > 0, 'written at once');
  // A reload does not repeat them.
  const again = make();
  assert.deepEqual(again.crossedAlerts(), []);
  assert.deepEqual(Object.keys(again.usage().alerts).sort(), ['100', '50', '80']);
  // A new month starts over.
  clock.t = Date.UTC(2026, 11, 1, 1, 0, 0);
  assert.deepEqual(again.crossedAlerts(), []);
  assert.deepEqual(again.usage().alerts, {});
  // A small cap that runs out before 80%: 100 brings the lower thresholds with it, in order.
  const { make: makeTiny } = setup(t, { capMicroUsd: 2_000, dayFloor: 0 });
  const tiny = makeTiny();
  for (let i = 0; i < 4; i += 1) tiny.settle(tiny.begin().reservation, { costMicroUsd: 300 });
  assert.equal(tiny.usage().spent, 1_200);
  assert.deepEqual(tiny.crossedAlerts(), [50, 80, 100]);
  // A cap of 0 has no budget to alert about.
  const { make: makeZero } = setup(t, { capMicroUsd: 0 });
  const zero = makeZero();
  assert.equal(zero.check(), 'month_limit');
  assert.deepEqual(zero.crossedAlerts(), []);
});

test('per-account daily rows: counted per UTC day, pruned at the roll, erased by scrub', (t) => {
  const { clock, file, make } = setup(t);
  const store = make();
  store.settle(store.begin().reservation, { costMicroUsd: 100 });
  assert.equal(store.noteSender(OWNER), 1);
  assert.equal(store.noteSender(OWNER), 2);
  store.noteSender(OWNER, { checked: false, refused: true });
  assert.equal(store.noteSender(OTHER), 1);
  assert.equal(store.senderChecks(OWNER), 2);
  store.flush();
  assert.deepEqual(readLedger(file).senders[chatCheckSenderKey(OWNER)], { day: '2026-11-26', checks: 2, refusedDay: 1 });
  // A second instance reads the rows back.
  assert.equal(make().senderChecks(OWNER), 2);
  // Erasure removes the hashed row from memory and from the file at once.
  store.scrub(OWNER);
  assert.equal(store.senderChecks(OWNER), 0);
  const text = readFileSync(file, 'utf8');
  assert.equal(text.includes(chatCheckSenderKey(OWNER)), false);
  assert.equal(text.includes(chatCheckSenderKey(OTHER)), true);
  // The next UTC day starts at zero and drops yesterday's rows with the next write.
  clock.t += DAY;
  assert.equal(store.senderChecks(OTHER), 0);
  store.flush();
  assert.deepEqual(readLedger(file).senders, {});
});

test('scrub finds a row the day roll dropped from memory but the file still holds', (t) => {
  const { clock, file, make } = setup(t);
  const store = make();
  store.settle(store.begin().reservation, { costMicroUsd: 100 });
  store.noteSender(OWNER);
  store.flush();
  clock.t += DAY;
  store.senderChecks(OTHER); // the roll: memory drops yesterday's rows, the file still has them
  assert.equal(readFileSync(file, 'utf8').includes(chatCheckSenderKey(OWNER)), true);
  store.scrub(OWNER);
  assert.equal(readFileSync(file, 'utf8').includes(chatCheckSenderKey(OWNER)), false);
});

test('a version-1 file keeps its month, spent, block (charged) and totals, and drops the rest', (t) => {
  const { file, make } = setup(t);
  writeFileSync(file, JSON.stringify({
    version: 1, month: '2026-11', spent: 120_000, block: 50_000, checks: 900, refused: 4, reported: 7, failed: 2,
    hosts: { [sha('h')]: { spent: 5, held: 0, checks: 1 } }, senders: { [sha('s')]: { day: '2026-11-26', checks: 3 } },
    consent: { [sha('h')]: { v: 'x', at: 1 } },
  }));
  const store = make();
  assert.equal(store.broken(), false);
  const u = store.usage();
  assert.equal(u.month, '2026-11');
  assert.equal(u.spent, 170_000, 'the version-1 block is charged like any block');
  assert.equal(u.totals.checks, 900);
  assert.equal(u.totals.refused, 4);
  assert.equal(u.totals.reported, 7);
  assert.equal(u.totals.failed, 2);
  store.settle(store.begin().reservation, { costMicroUsd: 1 });
  store.flush();
  const raw = readLedger(file);
  assert.equal(raw.version, 2);
  assert.equal(raw.hosts, undefined);
  assert.equal(raw.consent, undefined);
  assert.deepEqual(raw.senders, {});
});

test('a file that cannot be parsed fails closed: broken, refuses, untouched; scrub refuses only when the row is in it', (t) => {
  for (const text of ['{"version":2,"month":"2026-11","spent":-1,"block":0}', '{"version":3,"month":"2026-11","spent":1,"block":0}', 'not json', `{"version":2,"month":"2026-11","spent":1,"block":0,"senders":{"${chatCheckSenderKey(OWNER)}":{"day":"2026-11-26","checks":2}`]) {
    const { file, logs, make } = setup(t);
    writeFileSync(file, text);
    const store = make();
    assert.equal(store.broken(), true);
    assert.equal(store.check(), 'broken');
    assert.deepEqual(store.begin(), { error: 'broken' });
    assert.deepEqual(store.crossedAlerts(), []);
    store.countOutcome('checks');
    store.flush();
    store.stop();
    assert.equal(readFileSync(file, 'utf8'), text, 'a damaged file is never overwritten');
    assert.deepEqual(logs, ['[chat-check] ledger unreadable']);
    const holdsOwner = text.includes(chatCheckSenderKey(OWNER));
    assert.equal((() => { try { store.scrub(OWNER); return null; } catch (e) { return e.code; } })(), holdsOwner ? 'storage_failed' : null);
    assert.doesNotThrow(() => store.scrub(OTHER));
  }
});

test('a file that cannot be read at all: broken, and scrub refuses', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads any file');
  const { file, make } = setup(t);
  writeFileSync(file, '{}');
  chmodSync(file, 0o000);
  t.after(() => { try { chmodSync(file, 0o600); } catch { /* removed already */ } });
  const store = make();
  assert.equal(store.broken(), true);
  assert.equal(store.check(), 'broken');
  assert.throws(() => store.scrub(OTHER), { code: 'storage_failed', status: 503 });
  return undefined;
});

test('failing writes: a reservation that needs the disk is refused; three failures break the store until writes work again', (t) => {
  if (process.getuid?.() === 0) return t.skip('root writes anywhere');
  const { dir, file, logs, make } = setup(t, { blockMicroUsd: 1_000 });
  const store = make();
  store.settle(store.begin().reservation, { costMicroUsd: 500 });
  store.flush();
  const bytes = readFileSync(file);
  const before = store.usage();
  chmodSync(dir, 0o500);
  t.after(() => { try { chmodSync(dir, 0o700); } catch { /* removed already */ } });
  // The block still covers one more reservation without a write.
  const inBlock = store.begin();
  assert.ok(inBlock.reservation);
  assert.deepEqual(store.begin(), { error: 'write_failed' });
  assert.deepEqual(store.begin(), { error: 'write_failed' });
  assert.equal(store.usage().held, 1000, 'a refused reservation changes nothing');
  assert.equal(store.broken(), false);
  assert.deepEqual(store.begin(), { error: 'broken' }); // the third failed write
  assert.equal(store.broken(), true);
  assert.equal(store.check(), 'broken');
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(logs, ['[chat-check] ledger write failed']);
  // Settling still counts in memory while broken.
  store.settle(inBlock.reservation, { costMicroUsd: 300 });
  assert.equal(store.usage().spent, before.spent + 300);
  // The disk is writable again: the next flush carries everything and the store works again.
  chmodSync(dir, 0o700);
  assert.equal(store.flush(), true);
  assert.equal(store.broken(), false);
  assert.equal(readLedger(file).spent, before.spent + 300);
  assert.ok(store.begin().reservation);
  assert.ok(logs.includes('[chat-check] ledger writes work again'));
  return undefined;
});

test('the flush timer arms only when something changed, writes once, and stop() flushes', (t) => {
  const { file, make, timers } = setup(t);
  const store = make();
  const { reservation } = store.begin();
  const fsyncsAfterBegin = store.usage().fsyncs;
  assert.equal(timers.size, 0, 'a reservation inside the block needs no flush');
  store.settle(reservation, { costMicroUsd: 321 });
  store.countOutcome('checks');
  store.countOutcome('nonsense');
  assert.equal(timers.size, 1, 'one flush timer, however many changes');
  assert.equal(readLedger(file).spent, 0);
  timers.fire();
  assert.equal(readLedger(file).spent, 321);
  assert.equal(store.usage().fsyncs, fsyncsAfterBegin + 1);
  assert.equal(timers.size, 0);
  store.countOutcome('ok');
  store.stop();
  assert.equal(readLedger(file).totals.ok, 1);
  assert.equal(timers.size, 0);
});

test('every number in the stored file is a whole number, and only this month\'s days are kept', (t) => {
  const { clock, file, make } = setup(t, { start: Date.UTC(2026, 10, 29, 12, 0, 0) });
  const store = make();
  store.settle(store.begin().reservation, { costMicroUsd: 123.4 });
  store.countOutcome('checks');
  clock.t += DAY;
  store.settle(store.begin().reservation, { costMicroUsd: 0.2 });
  store.countOutcome('checks');
  store.flush();
  let raw = readLedger(file);
  assert.deepEqual(Object.keys(raw.days).sort(), ['2026-11-29', '2026-11-30']);
  clock.t += DAY;
  store.countOutcome('checks');
  store.flush();
  raw = readLedger(file);
  assert.deepEqual(Object.keys(raw.days), ['2026-12-01']);
  const walk = (value) => {
    if (typeof value === 'number') assert.ok(Number.isSafeInteger(value), `${value} is whole`);
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, v]) => { if (key !== 'floor') walk(v); });
  };
  assert.equal(raw.day.floor, 0.5); // the day floor setting the share was worked out with
  walk(raw);
  assert.equal(raw.previous.spent, 124 + 1);
});

test('block ledger cost: 2,000 checks need far fewer than 20 fsyncs', (t) => {
  const { make } = setup(t, { dayFloor: 0 });
  const store = make();
  const open = [];
  const t0 = performance.now();
  for (let i = 0; i < 2000; i += 1) {
    open.push(store.begin().reservation);
    if (open.length > 8) store.settle(open.shift(), { costMicroUsd: 210 });
  }
  for (const r of open) store.settle(r, { costMicroUsd: 210 });
  const ms = (performance.now() - t0) / 2000;
  assert.ok(store.usage().fsyncs < 20, `${store.usage().fsyncs} fsyncs`);
  assert.ok(ms < 1, `${ms.toFixed(3)} ms per check`);
  assert.equal(HOUR, 3_600_000);
});
