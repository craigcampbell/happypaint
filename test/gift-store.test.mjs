/* eslint-env node */
// Jam Pass gifts: the store, codes and gift-time maths (server/giftStore.js,
// src/data/giftPass.js), docs/specs/gift.md section 13.1:
//
//   node --test test/gift-store.test.mjs
//
// Scratch folders under the OS temp folder; no network, no Stripe.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomBytes } from 'node:crypto';

import {
  GIFT_CODE_ALPHABET, formatGiftCode, giftTimeWords, normalizeGiftCode,
} from '../src/data/giftPass.js';
import {
  GIFT_FILE, addMonths, createGiftStore, generateGiftCode, giftCodeHash, giftPaymentKey, giftSessionKey,
  parseGiftCodeKey, projectGiftTime,
} from '../server/giftStore.js';

const KEY = randomBytes(32).toString('base64');
const KEY2 = randomBytes(32).toString('base64');
const DAY = 86400000;
const scratch = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'drawesome-gift-store-')); scratch.push(d); return d; };
test.after(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }); });

const UNCOVERED = { covers: false, endMs: null };
let seq = 0;
function setup({ at = Date.UTC(2026, 11, 25, 15, 0, 0), key = KEY, previous = '', folder = dir() } = {}) {
  const clock = { at };
  const store = createGiftStore(folder, { now: () => clock.at, codeKey: key, codeKeyPrevious: previous });
  const mint = (buyer = 'buyer', plan = 'year', live = true) => {
    seq += 1;
    const out = store.mint({ paymentKey: giftPaymentKey('pi_' + seq), sessionKey: giftSessionKey('cs_' + seq), plan,
      cents: plan === 'year' ? 1500 : 299, live, buyer, gate: { erased: false, deletionPending: false } });
    const code = store.card(out.gift.id, buyer)?.code;
    return { ...out, code, paymentKey: giftPaymentKey('pi_' + seq) };
  };
  const redeem = (code, profileId, coverage = UNCOVERED, gate = {}) =>
    store.redeem({ code, profileId, coverage, gate, termsVersion: 'terms-v1' });
  return { store, clock, mint, redeem, folder };
}

// ---- 1, 2. codes

test('codes: 10,000 codes of 20 alphabet symbols, no duplicates, near-uniform symbols', () => {
  const seen = new Set();
  const counts = Object.fromEntries([...GIFT_CODE_ALPHABET].map((c) => [c, 0]));
  for (let i = 0; i < 10000; i += 1) {
    const code = generateGiftCode();
    assert.match(code, /^[23456789BCDFGHJKMNPQRTVWX]{20}$/);
    seen.add(code);
    for (const c of code) counts[c] += 1;
  }
  assert.equal(seen.size, 10000);
  const expected = (10000 * 20) / 25;
  for (const [symbol, count] of Object.entries(counts)) {
    assert.ok(Math.abs(count - expected) / expected < 0.05, `${symbol}: ${count}`);
  }
  assert.ok(20 * Math.log2(25) >= 80, 'at least 80 bits');
});

test('normalizeGiftCode: spaced, hyphenated, lowercase and pasted links; refuses vowels, 0 1 S Z L and wrong lengths', () => {
  const code = '89BBHKMDVDQ8829T97Q2';
  for (const form of ['89BB-HKMD-VDQ8-829T-97Q2', '89bb hkmd vdq8 829t 97q2', '89bbhkmdvdq8829t97q2',
    'https://drawesome.art/gift#89BB-HKMD-VDQ8-829T-97Q2', ' 89BB.HKMD.VDQ8.829T.97Q2 ', '89BB–HKMD_VDQ8·829T 97Q2',
    '８９ＢＢＨＫＭＤＶＤＱ８８２９Ｔ９７Ｑ２']) {
    assert.equal(normalizeGiftCode(form), code, form);
  }
  for (const bad of ['89BBHKMDVDQ8829T97QA', '89BBHKMDVDQ8829T97Q0', '89BBHKMDVDQ8829T97Q1', '89BBHKMDVDQ8829T97QS',
    '89BBHKMDVDQ8829T97QZ', '89BBHKMDVDQ8829T97QL', '89BBHKMDVDQ8829T97Q', '89BBHKMDVDQ8829T97Q22', '89BB\u0000HKMDVDQ8829T97Q2',
    '#', '', null, undefined, 'https://drawesome.art/gift#']) {
    assert.equal(normalizeGiftCode(bad), null, String(bad));
  }
  // A request body can carry anything JSON can: only a string can be a code, and nothing here may throw (SEC1-2).
  for (const bad of [{ toString: 1 }, { toString: () => '89BBHKMDVDQ8829T97Q2' }, ['89BBHKMDVDQ8829T97Q2'], 89, true, Object.create(null)]) {
    assert.equal(normalizeGiftCode(bad), null, typeof bad);
  }
});

test('formatGiftCode and the hash prefix are stable', () => {
  assert.equal(formatGiftCode('89BBHKMDVDQ8829T97Q2'), '89BB-HKMD-VDQ8-829T-97Q2');
  // Golden values: sha256("drawesome-gift-code-v1:" + code) and sha256("drawesome-gift-pi-v1:" + id).
  assert.equal(giftCodeHash('89BBHKMDVDQ8829T97Q2'), '060154e2d3aaca8e47e80cab64b87f0056a002a8eb62ca7af38121d07df6f3f9');
  assert.equal(giftCodeHash('22222222222222222222'), 'b39f15300142b8bbdb747d33316ab254f674f37cf4fa155ae1c38d288dc52485');
  assert.equal(giftPaymentKey('pi_123'), 'c03b0c3628aac8aa82085cb45163baeba351fc8d2f771e4178a72e8794916699');
  assert.match(giftCodeHash('22222222222222222222'), /^[0-9a-f]{64}$/);
  assert.notEqual(giftCodeHash('22222222222222222222'), giftPaymentKey('22222222222222222222'));
  assert.equal(giftTimeWords({ months: 12 }), '1 year');
  assert.equal(giftTimeWords({ months: 3, days: 2 }), '3 months and 2 days');
  assert.equal(giftTimeWords({ days: 1 }), '1 day');
});

// ---- 3. addMonths

test('addMonths: end-of-month clamping, leap days, year rollover, all in UTC', () => {
  assert.equal(new Date(addMonths(Date.UTC(2027, 0, 31, 9), 1)).toISOString(), '2027-02-28T09:00:00.000Z');
  assert.equal(new Date(addMonths(Date.UTC(2028, 1, 29, 9), 12)).toISOString(), '2029-02-28T09:00:00.000Z');
  assert.equal(new Date(addMonths(Date.UTC(2026, 11, 31, 23, 59), 1)).toISOString(), '2027-01-31T23:59:00.000Z');
  assert.equal(new Date(addMonths(Date.UTC(2027, 2, 31, 1, 30), 1)).toISOString(), '2027-04-30T01:30:00.000Z');
  assert.equal(new Date(addMonths(Date.UTC(2026, 10, 15), 14)).toISOString(), '2028-01-15T00:00:00.000Z');
});

// ---- 4. projection

test('projection: the four timelines of spec 5.3 and the edge cases', () => {
  const t = (iso) => Date.parse(iso);
  // A. No subscription, 1 year unwrapped Dec 25 2026 15:00 UTC.
  const a = setup({ at: t('2026-12-25T15:00:00Z') });
  const ga = a.mint();
  assert.equal(a.redeem(ga.code, 'maya').ok, true);
  const pa = a.store.project('maya', UNCOVERED);
  assert.equal(pa.state, 'running');
  assert.equal(new Date(pa.until).toISOString(), '2027-12-25T15:00:00.000Z');

  // B. Subscriber paid through Jan 10 2027 09:00 unwraps 1 month; renewal off; seen 20 minutes late.
  const b = setup({ at: t('2026-12-25T15:00:00Z') });
  const gb = b.mint('buyer', 'month');
  const paid = t('2027-01-10T09:00:00Z');
  b.redeem(gb.code, 'sub', { covers: true, endMs: paid });
  assert.equal(b.store.project('sub', { covers: true, endMs: paid }).state, 'saved');
  assert.equal(b.store.project('sub', { covers: true, endMs: paid }).savedMonths, 1);
  b.clock.at = paid + 20 * 60000;
  const pb = b.store.project('sub', { covers: false, endMs: paid });
  assert.equal(pb.state, 'running');
  assert.equal(new Date(pb.until).toISOString(), '2027-02-10T09:00:00.000Z', 'back-dated to the coverage end');
  assert.equal(b.store.settle('sub', { covers: false, endMs: paid }), true);
  assert.equal(new Date(b.store.holder('sub').runningUntil).toISOString(), '2027-02-10T09:00:00.000Z');

  // C. 1 month then 1 year the same day, no subscription.
  const c = setup({ at: t('2026-12-25T15:00:00Z') });
  c.redeem(c.mint('buyer', 'month').code, 'kid');
  c.redeem(c.mint('buyer', 'year').code, 'kid');
  assert.equal(new Date(c.store.project('kid', UNCOVERED).until).toISOString(), '2028-01-25T15:00:00.000Z');

  // D. 1 month running from Dec 25, subscribes Jan 5 12:00: 20.13 days saved.
  const d = setup({ at: t('2026-12-25T15:00:00Z') });
  d.redeem(d.mint('buyer', 'month').code, 'p');
  d.clock.at = t('2027-01-05T12:00:00Z');
  const covered = { covers: true, endMs: t('2027-02-05T12:00:00Z') };
  const pd = d.store.project('p', covered);
  assert.equal(pd.state, 'saved');
  assert.equal(Math.round((pd.savedMs / DAY) * 100) / 100, 20.13);
  assert.equal(d.store.settle('p', covered), true, 'paused');
  assert.equal(d.store.holder('p').runningUntil, 0);
  assert.equal(Math.round((d.store.holder('p').savedMs / DAY) * 100) / 100, 20.13);

  // Covered with nothing saved, ended, savedSince after the coverage end, endMs null.
  assert.equal(projectGiftTime(null, UNCOVERED, 0).state, 'none');
  const holder = { runningUntil: 1000, savedMonths: 0, savedMs: 0 };
  assert.equal(projectGiftTime(holder, UNCOVERED, 2000).state, 'ended');
  assert.equal(projectGiftTime(holder, UNCOVERED, 2000).endedAt, 1000);
  const late = { runningUntil: 0, savedMonths: 1, savedMs: 0, savedSince: t('2027-03-01T00:00:00Z') };
  assert.equal(new Date(projectGiftTime(late, { covers: false, endMs: t('2027-02-01T00:00:00Z') }, t('2027-03-02T00:00:00Z')).until).toISOString(),
    '2027-04-01T00:00:00.000Z', 'never back-dated before the time was saved');
  const noEnd = { runningUntil: 0, savedMonths: 0, savedMs: DAY, savedSince: 5 };
  assert.equal(projectGiftTime(noEnd, UNCOVERED, 10 * DAY).until, 11 * DAY);
});

test('projection: a test-mode gift marks the holder so AI paid time never counts it', () => {
  const s = setup();
  s.redeem(s.mint('buyer', 'month', false).code, 'tester');
  assert.equal(s.store.holder('tester').allLive, false);
  s.redeem(s.mint('buyer', 'month', true).code, 'tester');
  assert.equal(s.store.holder('tester').allLive, false, 'one test gift is enough');
});

// ---- 5. settle

test('settle: pause, start (back-dated), end, and pruning 30 days after the end', () => {
  const s = setup({ at: Date.UTC(2027, 0, 1) });
  s.redeem(s.mint('buyer', 'month').code, 'p');
  assert.equal(s.store.settle('p', UNCOVERED), false, 'nothing to change');
  s.clock.at += 10 * DAY;
  const cover = { covers: true, endMs: s.clock.at + 30 * DAY };
  assert.equal(s.store.settle('p', cover), true);
  assert.equal(s.store.holder('p').savedMs, Date.UTC(2027, 1, 1) - s.clock.at);
  const end = cover.endMs;
  s.clock.at = end + 3600000;
  assert.equal(s.store.settle('p', { covers: false, endMs: end }), true);
  assert.equal(s.store.holder('p').runningFrom, end, 'starts at the coverage end');
  const until = s.store.holder('p').runningUntil;
  s.clock.at = until + 1;
  assert.equal(s.store.settle('p', UNCOVERED), true);
  assert.equal(s.store.holder('p').endedAt, until);
  assert.equal(s.store.project('p', UNCOVERED).state, 'ended');
  s.clock.at = until + 29 * DAY;
  assert.equal(s.store.settle('p', UNCOVERED), false);
  s.clock.at = until + 31 * DAY;
  assert.equal(s.store.settle('p', UNCOVERED), true);
  assert.equal(s.store.holder('p'), null, 'pruned');
});

// ---- 6. redeem

test('redeem: running stack, saved while covered, start now; already, redeemed by another, canceled, erased', () => {
  const s = setup({ at: Date.UTC(2027, 5, 1) });
  const one = s.mint();
  const first = s.redeem(one.code, 'r1');
  assert.equal(first.ok, true);
  assert.equal(first.already, false);
  assert.equal(first.months, 12);
  assert.deepEqual(s.redeem(one.code, 'r1'), { ok: true, already: true, label: '1 year of Jam Pass', months: 12, test: false });
  assert.deepEqual(s.redeem(one.code, 'r2'), { error: 'gift_already_redeemed' });
  assert.deepEqual(s.redeem(generateGiftCode(), 'r2'), { error: 'gift_not_found' });
  const holder = s.store.holder('r1');
  assert.equal(holder.gifts, 1);
  assert.equal(holder.termsVersion, 'terms-v1');
  assert.equal(holder.adultConfirmedAt, s.clock.at);

  const saved = s.mint('buyer', 'month');
  s.redeem(saved.code, 'sub', { covers: true, endMs: s.clock.at + 5 * DAY });
  assert.equal(s.store.holder('sub').savedMonths, 1);
  assert.equal(s.store.holder('sub').runningUntil, 0);

  const voided = s.mint();
  s.store.syncPayment(voided.paymentKey, { refunded: 1500 });
  assert.deepEqual(s.redeem(voided.code, 'r3'), { error: 'gift_canceled' });
  const fine = s.mint();
  assert.deepEqual(s.redeem(fine.code, 'gone', UNCOVERED, { erased: true }), { error: 'account_deleted' });
  assert.deepEqual(s.redeem(fine.code, 'going', UNCOVERED, { deletionPending: true }), { error: 'account_deletion_pending' });
  assert.equal(s.store.holder('gone'), null, 'an erased profile never gets a holder');
  // Unwrapping clears the note and the box, and returns the note once.
  s.store.setNote(fine.gift.id, 'buyer', { to: 'Maya', from: 'Jo', message: 'Merry Christmas!' });
  const out = s.redeem(fine.code, 'buyer');
  assert.deepEqual(out.note, { to: 'Maya', from: 'Jo', message: 'Merry Christmas!' });
  const raw = JSON.parse(readFileSync(join(s.folder, GIFT_FILE), 'utf8')).gifts[fine.gift.id];
  assert.equal(raw.note, null);
  assert.equal(raw.codeBox, null);
  assert.equal(raw.selfRedeemed, true);
});

// ---- 7. syncPayment

test('syncPayment: refunds, disputes (void, restore, lost), redeemed records, purchase lock, missing rows', () => {
  const s = setup();
  assert.deepEqual(s.store.syncPayment(giftPaymentKey('pi_nobody'), { refunded: 100 }), { changed: false, missing: true });

  const refunded = s.mint();
  const r = s.store.syncPayment(refunded.paymentKey, { refunded: 1 });
  assert.equal(r.voided, true);
  assert.equal(r.gift.voidReason, 'refunded');
  assert.equal(r.gift.codeBox, null);
  assert.equal(s.store.syncPayment(refunded.paymentKey, { refunded: 1 }).changed, false, 'a replay changes nothing');

  const disputed = s.mint();
  let d = s.store.syncPayment(disputed.paymentKey, { disputeStatus: 'needs_response' });
  assert.equal(d.gift.status, 'void');
  assert.equal(d.gift.voidReason, 'disputed');
  assert.ok(d.gift.codeBox, 'the box is kept hidden through a dispute');
  assert.equal(s.store.card(disputed.gift.id, 'buyer').code, null, 'never shown while void');
  d = s.store.syncPayment(disputed.paymentKey, { disputeStatus: 'won' });
  assert.equal(d.restored, true);
  assert.equal(d.gift.status, 'unredeemed');
  assert.equal(s.store.card(disputed.gift.id, 'buyer').code, disputed.code, 'shown again after a won dispute');
  assert.ok(s.store.card(disputed.gift.id, 'buyer').restoredAt);

  const lost = s.mint('loser');
  s.store.syncPayment(lost.paymentKey, { disputeStatus: 'under_review' });
  const l = s.store.syncPayment(lost.paymentKey, { disputeStatus: 'lost' });
  assert.equal(l.gift.codeBox, null);
  assert.equal(l.locked, true);
  assert.deepEqual(Object.keys(s.store.buyerLock('loser')), ['reason', 'at']);

  const used = s.mint('buyer');
  s.redeem(used.code, 'recipient');
  const holderBefore = s.store.holder('recipient');
  s.store.syncPayment(used.paymentKey, { refunded: 1500 });
  s.store.syncPayment(used.paymentKey, { refunded: 1500 });
  const after = s.store.findByPaymentKey(used.paymentKey);
  assert.equal(after.status, 'redeemed');
  assert.ok(after.afterRedeem.refundedAt);
  assert.deepEqual(s.store.holder('recipient'), holderBefore, 'the time is left alone');
  assert.equal(s.store.alerts().refundedAfterRedeem, 1, 'counted once');

  const self = s.mint('selfie');
  s.redeem(self.code, 'selfie');
  s.store.syncPayment(self.paymentKey, { disputeStatus: 'needs_response' });
  assert.equal(s.store.alerts().selfRedeemedDisputes, 1);
  assert.equal(s.store.alerts().disputedAfterRedeem, 1);

  const warned = s.mint();
  const w = s.store.syncPayment(warned.paymentKey, { fraudWarning: true });
  assert.equal(w.gift.voidReason, 'fraud_warning');
  assert.equal(w.gift.codeBox, null);
  s.store.syncPayment(warned.paymentKey, { fraudWarning: true });
  assert.equal(s.store.alerts().fraudWarnings, 1);
  // A fraud warning on a disputed void ends it for good.
  const both = s.mint();
  s.store.syncPayment(both.paymentKey, { disputeStatus: 'needs_response' });
  const b = s.store.syncPayment(both.paymentKey, { disputeStatus: 'won', fraudWarning: true });
  assert.equal(b.gift.status, 'void');
  assert.equal(b.gift.voidReason, 'fraud_warning');
});

// ---- 8, 13. codeBox

test('codeBox: round trip, AAD bound to the gift, wrong key hides the code, previous key re-boxes', () => {
  const folder = dir();
  const s = setup({ folder });
  const g = s.mint();
  assert.equal(normalizeGiftCode(g.code), g.code);
  const file = join(folder, GIFT_FILE);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(JSON.stringify(raw).includes(g.code), false, 'the code is never written in the clear');
  // Swap two boxes: authenticated data is the gift id, so neither opens.
  const g2 = s.mint();
  const swapped = JSON.parse(readFileSync(file, 'utf8'));
  [swapped.gifts[g.gift.id].codeBox, swapped.gifts[g2.gift.id].codeBox] = [swapped.gifts[g2.gift.id].codeBox, swapped.gifts[g.gift.id].codeBox];
  writeFileSync(file, JSON.stringify(swapped));
  const reopened = createGiftStore(folder, { codeKey: KEY });
  assert.equal(reopened.card(g.gift.id, 'buyer').code, null);
  assert.equal(reopened.card(g.gift.id, 'buyer').codeShown, false);
  writeFileSync(file, JSON.stringify(raw));
  // Another key: no code, still valid by hash.
  const wrong = createGiftStore(folder, { codeKey: KEY2 });
  assert.equal(wrong.card(g.gift.id, 'buyer').code, null);
  assert.equal(wrong.redeem({ code: g.code, profileId: 'x', coverage: UNCOVERED, gate: {} }).ok, true);
  writeFileSync(file, JSON.stringify(raw));
  // Rotation: the old key as previous opens and re-boxes under the new one.
  const rotated = createGiftStore(folder, { codeKey: KEY2, codeKeyPrevious: KEY });
  assert.equal(rotated.card(g.gift.id, 'buyer').code, g.code);
  const fresh = createGiftStore(folder, { codeKey: KEY2 });
  assert.equal(fresh.card(g.gift.id, 'buyer').code, g.code, 're-boxed under the current key');
  // No key: nothing can be sold.
  const keyless = createGiftStore(dir(), { codeKey: '' });
  assert.equal(keyless.keyReady(), false);
  assert.deepEqual(keyless.mint({ paymentKey: giftPaymentKey('pi_k'), sessionKey: giftSessionKey('cs_k'), plan: 'year', cents: 1500, live: true, buyer: 'b' }),
    { error: 'code_key_missing' });
  assert.equal(parseGiftCodeKey('short'), null);
  assert.equal(parseGiftCodeKey(KEY).length, 32);
});

// ---- 9. persistence

test('persistence: 0600, survives a restart, a failed write leaves memory unchanged, a corrupt file is never overwritten', () => {
  const folder = dir();
  const s = setup({ folder });
  const g = s.mint();
  const file = join(folder, GIFT_FILE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const again = createGiftStore(folder, { codeKey: KEY });
  assert.equal(again.card(g.gift.id, 'buyer').code, g.code);
  assert.equal(again.counts().sold, 1);

  // A failed write: the folder turns read-only.
  chmodSync(folder, 0o500);
  try {
    assert.throws(() => again.setNote(g.gift.id, 'buyer', { to: 'Sam' }));
    assert.equal(again.card(g.gift.id, 'buyer').note, null, 'memory unchanged');
  } finally {
    chmodSync(folder, 0o700);
  }

  writeFileSync(file, '{"v":2,"gifts":{}}');
  const broken = createGiftStore(folder, { codeKey: KEY });
  assert.equal(broken.available(), false);
  assert.deepEqual(broken.preview(g.code), { error: 'unavailable' });
  assert.equal(broken.hasHeld(), true, 'an unreadable store keeps gifts live');
  assert.throws(() => broken.scrub('buyer'));
  assert.deepEqual(broken.mint({ paymentKey: giftPaymentKey('pi_x'), sessionKey: giftSessionKey('cs_x'), plan: 'month', cents: 299, live: true, buyer: 'b' }), { error: 'unavailable' });
  assert.equal(readFileSync(file, 'utf8'), '{"v":2,"gifts":{}}', 'never overwritten');
  const empty = createGiftStore(dir(), { codeKey: KEY });
  assert.equal(empty.fileExists(), false, 'construction does no I/O');
  assert.equal(empty.hasHeld(), false);
});

// ---- 10. scrub

test('scrub: buyer side keeps codes valid, recipient side removes gift time, idempotent, throws on a failed write', () => {
  const folder = dir();
  const s = setup({ folder });
  const kept = s.mint('buyer');
  s.store.setNote(kept.gift.id, 'buyer', { to: 'Maya', from: 'Grandma', message: 'Love you' });
  const used = s.mint('buyer');
  s.redeem(used.code, 'recipient');
  assert.deepEqual(s.store.scrub('buyer'), { holderRemoved: false });
  const raw = JSON.parse(readFileSync(join(folder, GIFT_FILE), 'utf8'));
  assert.equal(raw.gifts[kept.gift.id].buyer, null);
  assert.equal(raw.gifts[kept.gift.id].note, null);
  assert.equal(raw.gifts[kept.gift.id].codeBox, null);
  assert.equal(raw.buyers.buyer, undefined);
  assert.equal(s.store.list('buyer').length, 0);
  assert.equal(s.redeem(kept.code, 'friend').ok, true, 'still unwraps for whoever holds the code');
  assert.deepEqual(s.store.scrub('recipient'), { holderRemoved: true });
  assert.equal(s.store.holder('recipient'), null);
  assert.equal(JSON.parse(readFileSync(join(folder, GIFT_FILE), 'utf8')).gifts[used.gift.id].recipient, null);
  assert.deepEqual(s.store.scrub('recipient'), { holderRemoved: false }, 'idempotent');
  const other = s.mint('another');
  chmodSync(folder, 0o500);
  try {
    assert.throws(() => s.store.scrub('another'));
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(s.store.list('another')[0].id, other.gift.id, 'a failed scrub changes nothing');
  assert.deepEqual(s.store.scrub('another'), { holderRemoved: false });
});

// ---- 11. logging

test('logging: no store function prints a code, its hash or a note', () => {
  const lines = [];
  const saved = {};
  for (const name of ['log', 'error', 'warn', 'info', 'debug']) {
    saved[name] = console[name];
    console[name] = (...args) => lines.push(args.map(String).join(' '));
  }
  let code;
  try {
    const s = setup();
    const g = s.mint();
    code = g.code;
    s.store.preview(code);
    s.store.setNote(g.gift.id, 'buyer', { to: 'SENTINELNOTE' });
    s.store.syncPayment(g.paymentKey, { disputeStatus: 'needs_response' });
    s.store.syncPayment(g.paymentKey, { disputeStatus: 'won' });
    s.redeem(code, 'r');
    s.redeem(code, 'r');
    s.store.scrub('r');
    s.store.scrub('buyer');
  } finally {
    Object.assign(console, saved);
  }
  const text = lines.join('\n');
  assert.equal(text.includes(code), false);
  assert.equal(text.includes(giftCodeHash(code)), false);
  assert.equal(text.includes('SENTINELNOTE'), false);
  const source = readFileSync(new URL('../server/giftStore.js', import.meta.url), 'utf8');
  assert.equal(/console\./.test(source), false, 'the store never logs');
});

// ---- 12. anchored stacking

test('anchored stacking: three 1-month gifts from Dec 31 end on Mar 31, a year on top on Mar 31 of the next year', () => {
  const s = setup({ at: Date.UTC(2026, 11, 31, 10) });
  assert.equal(s.redeem(s.mint('b', 'month').code, 'p').stacked, false, 'the first gift starts a stretch');
  s.clock.at = Date.UTC(2027, 0, 10, 10);
  assert.equal(s.redeem(s.mint('b', 'month').code, 'p').stacked, true, 'the next one is added to it');
  s.clock.at = Date.UTC(2027, 1, 3, 10);
  s.redeem(s.mint('b', 'month').code, 'p');
  assert.equal(new Date(s.store.project('p', UNCOVERED).until).toISOString(), '2027-03-31T10:00:00.000Z');
  s.redeem(s.mint('b', 'year').code, 'p');
  assert.equal(new Date(s.store.project('p', UNCOVERED).until).toISOString(), '2028-03-31T10:00:00.000Z');
});

test('buyer counts and the list never show a recipient or a code', () => {
  const s = setup();
  for (let i = 0; i < 3; i += 1) s.mint('counted');
  const g = s.mint('counted');
  s.redeem(g.code, 'someone');
  assert.deepEqual(s.store.buyerCounts('counted'), { madeToday: 4, unredeemed: 3 });
  const list = s.store.list('counted');
  assert.equal(list.length, 4);
  assert.equal(JSON.stringify(list).includes('someone'), false);
  assert.equal(JSON.stringify(list).includes(g.code), false);
  s.clock.at += DAY;
  assert.equal(s.store.buyerCounts('counted').madeToday, 0, 'a new UTC day');
  assert.ok(existsSync(join(s.folder, GIFT_FILE)));
});

// ---- 14. gift codes in public chat and public text (7.11)

test('maskGiftCodes: whole codes in any grouping and three groups are masked; two groups, friend codes with vowels, room codes, phones and sentences are not', async () => {
  const { maskGiftCodes } = await import('../server/messageGate.js');
  const { checkEventText, setGiftCodesLive } = await import('../server/eventText.js');
  for (const [text, masked] of [
    ['i got you a present 89BB-HKMD-VDQ8-829T-97Q2', 'i got you a present ****-****-****-****-****'],
    ['89bb hkmd vdq8 829t 97q2', '**** **** **** **** ****'],
    ['89BBHKMDVDQ8829T97Q2', '********************'],
    ['here: 89BB-HKMD-VDQ8 ok', 'here: ****-****-**** ok'],
    ['89bb.hkmd_vdq8 829t-97q2!', '****.****_**** ****-****!'],
  ]) assert.equal(maskGiftCodes(text), masked, text);
  for (const text of ['89BB-HKMD', 'my friend code is ABCD2345EFGH', 'join room K7QF2D', 'call 555-123-4567',
    'Merry Christmas Maya, love you lots', 'TV DVD 4K BBC', 'gg wp 2 ez', 'drawesome.art/gift']) {
    assert.equal(maskGiftCodes(text), text, text);
  }
  // checkEventText: only while gifts are live.
  setGiftCodesLive(() => false);
  const off = checkEventText('Our tree 89BB HKMD VDQ8', { max: 200 });
  assert.equal(off.ok, true, 'with gifts off three groups pass as today');
  setGiftCodesLive(() => true);
  try {
    assert.deepEqual(checkEventText('Our tree 89BB HKMD VDQ8', { max: 200 }), { ok: false, reason: 'contact_details', report: false });
    assert.equal(checkEventText('Merry Christmas, Maya!', { max: 200 }).ok, true);
  } finally {
    setGiftCodesLive(null);
  }
  assert.deepEqual(checkEventText('Our tree 89BB HKMD VDQ8', { max: 200 }), off, 'off: the answer is as before gifts');
});

test('maskGiftCodes: any punctuation, symbols, words or look-alike writing between the groups is still a code (SEC1-1)', async () => {
  const { maskGiftCodes } = await import('../server/messageGate.js');
  const { checkEventText, setGiftCodesLive } = await import('../server/eventText.js');
  const c = '89BBHKMDVDQ8829T97Q2';
  const g = c.match(/.{4}/g);
  const fullwidth = [...c].map((ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).join('');
  const cyrillic = '89\u0412\u0412-\u041D\u041A\u041CD-VDQ8-829\u0422-97Q2';
  for (const [text, masked] of [
    ['a present ' + g.join('/'), 'a present ****/****/****/****/****'],
    ['a present ' + g.join(','), 'a present ****,****,****,****,****'],
    ['a present ' + g.join(' + '), 'a present **** + **** + **** + **** + ****'],
    ['a present ' + g.join('|'), 'a present ****|****|****|****|****'],
    ['a present ' + g.join(':'), 'a present ****:****:****:****:****'],
    ['a present ' + g.join('\u{1F381}'), 'a present ****\u{1F381}****\u{1F381}****\u{1F381}****\u{1F381}****'],
    ['a present ' + g.join('    '), 'a present ****    ****    ****    ****    ****'],
    ['a present ' + g.join(' then '), 'a present **** then **** then **** then **** then ****'],
    ['a present ' + g.slice(0, 2).join('-') + ' and then ' + g.slice(2).join('-'), 'a present ****-**** and then ****-****-****'],
    ['a present ' + [...c].join(' '), 'a present ' + Array(20).fill('*').join(' ')],
    ['a present ' + fullwidth, 'a present ' + '*'.repeat(20)],
    ['a present ' + [...c].join('\u200B'), 'a present ' + Array(20).fill('*').join('\u200B')],
    ['a present ' + cyrillic, 'a present ****-****-****-****-****'],
    ['drawesome.art/gift#' + g.join('-'), 'drawesome.art/gift#****-****-****-****-****'],
    ['first ' + g.slice(0, 3).join(' / '), 'first **** / **** / ****'],
  ]) {
    assert.equal(maskGiftCodes(text), masked, JSON.stringify(text));
  }
  // Ordinary lines and titles stay as typed: dates, times, a palette, scores, text-speak.
  for (const text of ['Art jam on the 23rd, 24th & 25th at 7pm', 'Dec 23rd 7pm to Dec 25th 9pm', 'Palette: #ff8822, #22ccdd and #ddff99',
    'Draw 3 cats & 2 dogs', 'Room 4B, seat 7C', 'brb gtg 2 c my mom', 'k thx 4 the gg wp', 'Meet me at 8:45 on the 2nd',
    'Level 99 boss: 3 hp left!', 'TV, DVD, 4K', '89BB/HKMD', 'join room K7QF2D, ok?', 'Merry Christmas, Maya \u{1F381}\u{1F384}']) {
    assert.equal(maskGiftCodes(text), text, text);
  }
  // Public text refuses the same shapes while gifts are live, and only then.
  setGiftCodesLive(() => true);
  try {
    for (const text of ['Our tree ' + g.slice(0, 3).join('/'), 'Our tree ' + g.join(' then '), 'Our tree ' + fullwidth]) {
      assert.deepEqual(checkEventText(text, { max: 200 }), { ok: false, reason: 'contact_details', report: false }, text);
    }
    assert.equal(checkEventText('Art jam on the 23rd, 24th & 25th at 7pm', { max: 200 }).ok, true);
  } finally {
    setGiftCodesLive(null);
  }
  assert.equal(checkEventText('Our tree ' + g.slice(0, 3).join('/'), { max: 200 }).ok, true, 'off: as before gifts');
});

test('maskGiftCodes: letters or digits outside the alphabet inside a code do not hide it (SEC2-3)', async () => {
  const { maskGiftCodes } = await import('../server/messageGate.js');
  const { checkEventText, setGiftCodesLive } = await import('../server/eventText.js');
  const c = '89BBHKMDVDQ8829T97Q2';
  const g = c.match(/.{4}/g);
  // One extra letter anywhere, a joiner between every group (letters, 0 and 1, words, accents), in a sentence.
  for (const text of ['89BBoHKMDVDQ8829T97Q2', '89BBHKMDoVDQ8829T97Q2', c.slice(0, 19) + 'o' + c.slice(19), 'o' + c,
    ...['a', 'e', 'i', 'o', 'u', 'A', 'E', 'L', 'S', 'Z', 'O', 'I', '0', '1', 'Y', 'aa', 'xo', 'oo', 'lol', 'yo', 'and', 'A1', 'é', 'ä'].map((j) => g.join(j))]) {
    assert.equal(maskGiftCodes(text), '*'.repeat([...text].length), JSON.stringify(text));
  }
  assert.equal(maskGiftCodes('free jam pass code ' + g.join('o') + ' first to use it wins'),
    'free jam pass code ' + '*'.repeat(24) + ' first to use it wins');
  assert.equal(maskGiftCodes('code: 89bbéhkmdvdq8829t97q2'), 'code: ' + '*'.repeat(21));
  // A joiner in each group: every group that still reads as one is masked (16 of the 20 symbols here).
  assert.equal(maskGiftCodes('89BBo HKoMD VDQ8o 8o29T 97Q2o'), '***** HKoMD ***** ***** *****');
  // Names with numbers, words and ordinals stay as typed.
  for (const text of ['Batman123 Tommy99 Kitty77 come here', 'bluebird22 redfox33 greenowl44', 'Minecraft2 Fortnite3 Roblox4',
    'abc123 def456 ghi789', 'I might watch the night match at 8 tonight', 'the background needs 2 more colors',
    'change the background to 25 shades of green', 'strength strength 2026', 'the 21st century 100th day 10am',
    'xbox360 ps5 and iphone15 are cool', 'MrBeast6000 PewDiePie2', 'THX 1138 R2D2 C3PO BB8', 'covid19 was in 2020',
    'Palette: #a3b4c5 and #ff8822', 'I drew 3 cats and 2 dogs with my brother', 'gr8 job b4 2day h8 u 4ever']) {
    assert.equal(maskGiftCodes(text), text, text);
  }
  setGiftCodesLive(() => true);
  try {
    assert.deepEqual(checkEventText('Our tree ' + g.join('o'), { max: 200 }), { ok: false, reason: 'contact_details', report: false });
    assert.equal(checkEventText('Batman123 and Tommy99 draw a background', { max: 200 }).ok, true);
  } finally {
    setGiftCodesLive(null);
  }
});

test('a won dispute brings back a gift whose buyer deleted their account; a lost one never comes back (SEC2-1)', () => {
  const s = setup();
  const g = s.mint('leaver');
  s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'needs_response' });
  assert.equal(s.store.preview(g.code).status, 'void');
  s.store.scrub('leaver');
  assert.equal(s.store.hasHeld(), true, 'still held while the dispute may be won');
  const won = s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'won' });
  assert.equal(won.restored, true);
  assert.equal(won.gift.codeBox, null, 'the buyer copy left with the buyer');
  assert.equal(s.store.preview(g.code).status, 'unredeemed');
  assert.equal(s.redeem(g.code, 'friend').ok, true, 'the recipient can unwrap it');

  // Lost straight from unredeemed, or after under_review: final, not held, and never restored.
  for (const steps of [['lost'], ['under_review', 'lost']]) {
    const t = setup();
    const lost = t.mint('loser');
    for (const step of steps) t.store.syncPayment(lost.paymentKey, { refunded: 0, disputeStatus: step });
    const row = t.store.findByPaymentKey(lost.paymentKey);
    assert.equal(row.codeBox, null, steps.join('>'));
    assert.ok(row.disputeLostAt, steps.join('>'));
    assert.equal(t.store.hasHeld(), false, steps.join('>'));
    assert.equal(t.store.syncPayment(lost.paymentKey, { refunded: 0, disputeStatus: 'won' }).restored, false, steps.join('>'));
    assert.equal(t.store.preview(lost.code).status, 'void');
  }
  // The held count survives a reload: a disputed void without its box keeps gifts live.
  const again = setup();
  const kept = again.mint('gone');
  again.store.syncPayment(kept.paymentKey, { refunded: 0, disputeStatus: 'needs_response' });
  again.store.scrub('gone');
  assert.equal(createGiftStore(again.folder, { now: () => again.clock.at, codeKey: KEY }).hasHeld(), true);
});

test('a refund that fails after it canceled a gift is counted once for the owner; the gift stays canceled (SEC2-5)', () => {
  const s = setup();
  const g = s.mint('buyer', 'month');
  assert.equal(s.store.syncPayment(g.paymentKey, { refunded: 299 }).voided, true);
  const failed = s.store.syncPayment(g.paymentKey, { refunded: 0 });
  assert.equal(failed.refundFailed, true);
  assert.equal(failed.gift.status, 'void');
  assert.equal(failed.gift.voidReason, 'refunded');
  assert.equal(s.store.alerts().refundsFailed, 1);
  s.store.syncPayment(g.paymentKey, { refunded: 0 });
  assert.equal(s.store.alerts().refundsFailed, 1, 'once');
  assert.equal(s.store.lookupPayment(g.paymentKey).refundFailed, true);
  // Unknown numbers (null) and dispute-only updates never count as a failed refund.
  const other = s.mint('buyer', 'month');
  s.store.syncPayment(other.paymentKey, { refunded: 299 });
  s.store.syncPayment(other.paymentKey, { disputeStatus: 'needs_response' });
  s.store.syncPayment(other.paymentKey, { refunded: null });
  assert.equal(s.store.alerts().refundsFailed, 1);
});

// ---- focused round 1: round-3 review findings

test('a payment read that began before the one already applied changes nothing: a stale read never re-voids a won gift or flags a good refund (SEC3-1, SEC3-2)', () => {
  const s = setup();
  const g = s.mint('buyer', 'year');
  s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'needs_response', read: s.store.beginPaymentRead() });
  assert.equal(s.store.preview(g.code).status, 'void');
  // Two reads of one payment: the first saw the open dispute, the second the won one; the first answers last.
  const stale = s.store.beginPaymentRead();
  const fresh = s.store.beginPaymentRead();
  assert.ok(fresh > stale, 'tickets only go up');
  assert.equal(s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'won', read: fresh }).restored, true);
  const late = s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'needs_response', read: stale });
  assert.equal(late.changed, false);
  assert.equal(late.stale, true);
  assert.equal(s.store.preview(g.code).status, 'unredeemed', 'the older read is ignored');
  // Read order, not a ranking of statuses: a newer read that sees the dispute open again still voids.
  s.store.syncPayment(g.paymentKey, { refunded: 0, disputeStatus: 'needs_response', read: s.store.beginPaymentRead() });
  assert.equal(s.store.preview(g.code).status, 'void');

  const r = s.mint('buyer', 'month');
  const before = s.store.beginPaymentRead();
  const after = s.store.beginPaymentRead();
  assert.equal(s.store.syncPayment(r.paymentKey, { refunded: 299, read: after }).voided, true);
  const old = s.store.syncPayment(r.paymentKey, { refunded: 0, read: before });
  assert.equal(old.stale, true);
  assert.equal(old.refundFailed, false);
  assert.equal(s.store.lookupPayment(r.paymentKey).refundFailed, false, 'a refund that went through is never reported as failed');
  assert.equal(s.store.alerts().refundsFailed, 0);
  // A caller without a ticket (tests, tools) is applied as before.
  assert.equal(s.store.syncPayment(r.paymentKey, { refunded: 0 }).refundFailed, true);
});

test('a failed refund clears once the payment is refunded again, and every new failure is a new alert (SEC3-3)', () => {
  const s = setup();
  const g = s.mint('buyer', 'month');
  const step = (refunded) => { s.store.syncPayment(g.paymentKey, { refunded }); return s.store.lookupPayment(g.paymentKey); };
  assert.equal(step(299).refundFailed, false);
  assert.equal(step(0).refundFailed, true);
  assert.equal(s.store.alerts().refundsFailed, 1);
  assert.equal(s.store.counts().refundsFailedOpen, 1);
  assert.equal(step(0).refundFailed, true, 'the same failure read again');
  assert.equal(s.store.alerts().refundsFailed, 1, 'is not counted again');
  assert.equal(step(150).refundFailed, true, 'part of it refunded again is still short');
  const redone = step(299);
  assert.equal(redone.refundFailed, false, 'refunded again in full: no longer failed');
  assert.equal(redone.status, 'void');
  assert.equal(redone.voidReason, 'refunded');
  assert.equal(redone.refunded, 299);
  assert.equal(s.store.counts().refundsFailedOpen, 0);
  assert.equal(step(0).refundFailed, true, 'the second refund failed too');
  assert.equal(s.store.alerts().refundsFailed, 2, 'a new failure is a new alert');
  assert.equal(s.store.counts().refundsFailedOpen, 1);
  // It survives a restart.
  const again = createGiftStore(s.folder, { now: () => s.clock.at, codeKey: KEY });
  assert.equal(again.lookupPayment(g.paymentKey).refundFailed, true);
  assert.equal(again.counts().refundsFailedOpen, 1);
  // Unknown numbers never clear or raise it.
  s.store.syncPayment(g.paymentKey, { refunded: null, disputeStatus: 'needs_response' });
  assert.equal(s.store.lookupPayment(g.paymentKey).refundFailed, true);
  assert.equal(s.store.alerts().refundsFailed, 2);
});
