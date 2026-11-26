// The coloring-page credits ledger and site usage meter (server/coloringCredits.js):
// spec section 10.1, items 1 to 15. Scratch folders under the OS temp folder only;
// a fake clock drives the UTC days.
//
//   node --test test/coloring-credits-store.test.mjs
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createColoringCreditsStore, createColoringUsage, creditCheckStatus, dailyCeilingMicroUsd, parseAccount,
} from '../server/coloringCredits.js';
import { CREDIT_LIMITS } from '../src/data/coloringCredits.js';

const sha = (value) => createHash('sha256').update(String(value)).digest('hex');
const page = () => 'ai_' + randomBytes(12).toString('hex');
const HOUR = 3_600_000;

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coloring-credits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A clock that starts at 10:00 UTC on 2026-11-26 and can be moved.
function clock(start = Date.UTC(2026, 10, 26, 10, 0, 0)) {
  const c = { t: start, now: () => c.t, advance(ms) { c.t += ms; } };
  return c;
}

function store(t, options = {}) {
  const dir = options.dir || scratch(t);
  const c = options.clock || clock();
  const s = createColoringCreditsStore(dir, { now: c.now, ...options });
  return { s, dir, c };
}

const pack10 = (pi, extra = {}) => ({ paymentIntentId: pi, sessionId: 'cs_' + pi, packId: 'pages_10', credits: 10, cents: 299, ...extra });
const fileOf = (dir, profile) => join(dir, '.coloring-credits', sha(profile) + '.json');
const readFile = (dir, profile) => JSON.parse(readFileSync(fileOf(dir, profile), 'utf8'));

test('1. a grant is idempotent on the PaymentIntent (confirm then webhook, webhook then confirm)', (t) => {
  const { s, dir } = store(t);
  // confirm first, then the webhook for the same payment
  assert.deepEqual(s.grant('alice', pack10('pi_a')), { granted: true, balance: 10 });
  assert.deepEqual(s.grant('alice', pack10('pi_a')), { granted: false, balance: 10 });
  // webhook first (it may carry no session id), then confirm
  assert.deepEqual(s.grant('alice', pack10('pi_b', { sessionId: undefined })), { granted: true, balance: 20 });
  assert.deepEqual(s.grant('alice', pack10('pi_b')), { granted: false, balance: 20 });
  const v = s.view('alice');
  assert.equal(v.history.filter((row) => row.kind === 'bought').length, 2);
  assert.equal(v.lifetime.bought, 20);
  const file = readFile(dir, 'alice');
  assert.ok(file.grants[sha('pi_a')], 'grants are keyed by the PaymentIntent hash');
  assert.equal(file.grants[sha('pi_a')].session, sha('cs_pi_a'));
  const text = readFileSync(fileOf(dir, 'alice'), 'utf8');
  assert.ok(!text.includes('pi_a') && !text.includes('cs_pi_a') && !text.includes('alice'), 'no raw Stripe id or profile id on disk');
  assert.equal(statSync(fileOf(dir, 'alice')).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, '.coloring-credits')).mode & 0o777, 0o700);
  assert.throws(() => s.grant('alice', pack10('pi_c', { credits: 0 })), /invalid_grant/);
  assert.throws(() => s.grant('alice', pack10('', {})), /invalid_grant/);
});

test('2. reserve, charge and release; a second settle is a no-op', (t) => {
  const { s } = store(t);
  s.grant('bob', pack10('pi_bob'));
  const p1 = page();
  const r1 = s.reserve('bob', p1);
  assert.equal(s.view('bob').balance, 9);
  assert.equal(s.view('bob').held, 1);
  assert.equal(s.charge(r1), 9);
  assert.equal(s.view('bob').held, 0);
  assert.equal(s.charge(r1), null, 'a second charge is a no-op');
  assert.equal(s.release(r1, 'failed'), null, 'a release after a charge is a no-op');
  const r2 = s.reserve('bob', page());
  assert.equal(s.release(r2, 'failed'), 9);
  assert.equal(s.charge(r2), null);
  const v = s.view('bob');
  assert.equal(v.balance, 9);
  assert.deepEqual(v.lifetime, { bought: 10, used: 1, returned: 1, reversed: 0, gifted: 0 });
  assert.equal(v.history[0].kind, 'not_charged');
  assert.equal(v.history[0].reason, 'failed');
  assert.equal(v.history[0].delta, 0);
  assert.equal(v.history[0].balance, 9);
  assert.equal(v.history[1].kind, 'used');
  assert.equal(v.history[1].page, p1);
  assert.equal(v.history[1].delta, -1);
  assert.equal(v.attemptsLeftToday, CREDIT_LIMITS.dailyAttempts - 2);
  assert.throws(() => s.reserve('bob', 'not-a-page'), /invalid_page/);
  assert.equal(s.release(r2, 'not-a-reason'), null);
  // An unknown reason settles as `failed`.
  const r3 = s.reserve('bob', page());
  s.release(r3, 'made-up');
  assert.equal(s.view('bob').history[0].reason, 'failed');
  // No credits: 402, no file is created for an unknown account.
  assert.throws(() => s.reserve('nobody', page()), (err) => err.status === 402 && err.code === 'no_credits');
  assert.equal(s.check('nobody'), 'no_credits');
  assert.equal(creditCheckStatus('review_hold'), 423);
  assert.equal(creditCheckStatus('cooling_off'), 429);
});

test('3. refusal limits: cooling off, the next UTC day, the review hold; failures and misses', (t) => {
  const { s, c } = store(t);
  s.grant('carl', pack10('pi_carl', { credits: 60, cents: 1199, packId: 'pages_60' }));
  for (let i = 0; i < 3; i++) s.release(s.reserve('carl', page()), 'safety_image', { imageBilled: true });
  assert.equal(s.view('carl').balance, 60, 'refused attempts are not charged');
  assert.equal(s.check('carl'), 'cooling_off');
  assert.deepEqual(s.view('carl').hold, { kind: 'cooling_off', until: Date.UTC(2026, 10, 27), cause: 'refusals' });
  assert.throws(() => s.reserve('carl', page()), (err) => err.status === 429 && err.code === 'cooling_off');
  c.advance(14 * HOUR); // 00:00 UTC the next day
  assert.equal(s.check('carl'), null, 'cooling off ends at the next UTC midnight');
  assert.equal(s.view('carl').hold, null);
  // Five more refusals over the next days: eight in 30 days -> review hold.
  for (let i = 0; i < 5; i++) {
    s.release(s.reserve('carl', page()), i % 2 ? 'safety_prompt' : 'safety_image');
    if (s.check('carl') === 'cooling_off') c.advance(24 * HOUR);
  }
  assert.equal(s.check('carl'), 'review_hold');
  assert.equal(s.view('carl').hold.kind, 'review');
  assert.throws(() => s.reserve('carl', page()), (err) => err.status === 423 && err.code === 'review_hold');
  c.advance(10 * 24 * HOUR);
  assert.equal(s.check('carl'), 'review_hold', 'a review hold stays until a moderator clears it');

  // Provider failures before the image call are neither refusals nor misses.
  const { s: f } = store(t);
  f.grant('dan', pack10('pi_dan'));
  for (let i = 0; i < 9; i++) f.release(f.reserve('dan', page()), 'failed', { imageBilled: false });
  assert.equal(f.check('dan'), null, 'failures before the image call never pause page making');

  // Eight image-billed misses in a day -> cooling off for misses.
  const { s: m } = store(t);
  m.grant('eve', pack10('pi_eve', { credits: 60, cents: 1199, packId: 'pages_60' }));
  for (let i = 0; i < 7; i++) m.release(m.reserve('eve', page()), i % 2 ? 'unusable' : 'failed', { imageBilled: true });
  assert.equal(m.check('eve'), null);
  m.release(m.reserve('eve', page()), 'not_eligible', { imageBilled: true });
  assert.equal(m.check('eve'), 'cooling_off');
  assert.equal(m.view('eve').hold.cause, 'misses');
  assert.equal(m.view('eve').balance, 60);

  // 20 attempts a day.
  const { s: d } = store(t);
  d.grant('fay', pack10('pi_fay', { credits: 60, cents: 1199, packId: 'pages_60' }));
  for (let i = 0; i < CREDIT_LIMITS.dailyAttempts; i++) d.charge(d.reserve('fay', page()));
  assert.equal(d.check('fay'), 'daily_limit');
  assert.equal(d.view('fay').attemptsLeftToday, 0);
  assert.throws(() => d.reserve('fay', page()), (err) => err.status === 429 && err.code === 'daily_limit');
});

test('4. 50 parallel spends on 10 credits reserve exactly 10', async (t) => {
  const { s } = store(t);
  s.grant('gil', pack10('pi_gil'));
  let wins = 0;
  let losses = 0;
  await Promise.all(Array.from({ length: 50 }, async () => {
    await new Promise((done) => setTimeout(done, Math.random() * 5));
    if (s.check('gil')) { losses += 1; return; }
    await new Promise((done) => setTimeout(done, Math.random() * 5)); // a gap between check and reserve
    try { s.reserve('gil', page()); wins += 1; } catch { losses += 1; }
  }));
  assert.equal(wins, 10);
  assert.equal(losses, 40);
  assert.equal(s.view('gil').balance, 0);
  assert.equal(s.view('gil').held, 10);
});

test('5. a restart settles holds through statusOf: delivered charged, the rest back as interrupted', (t) => {
  const dir = scratch(t);
  const c = clock();
  const a = createColoringCreditsStore(dir, { now: c.now });
  a.grant('hal', pack10('pi_hal'));
  const delivered = page();
  const lost = page();
  a.reserve('hal', delivered);
  a.reserve('hal', lost); // ...and then the process dies
  const b = createColoringCreditsStore(dir, { now: c.now });
  b.setStatusOf((id) => (id === delivered ? 'delivered' : 'not_delivered'));
  const v = b.view('hal');
  assert.equal(v.balance, 9);
  assert.equal(v.held, 0);
  const rows = v.history.slice(0, 2);
  assert.ok(rows.some((row) => row.kind === 'used' && row.page === delivered));
  assert.ok(rows.some((row) => row.kind === 'not_charged' && row.page === lost && row.reason === 'interrupted'));
  assert.equal(readFile(dir, 'hal').balance, 9, 'the repair is written');
  assert.equal(b.check('hal'), null, 'an interrupted attempt counts as nothing');
});

test('6. an LRU eviction in the middle of a request keeps the hold', (t) => {
  const { s } = store(t, { cacheSize: 2 });
  s.setStatusOf(() => 'not_delivered');
  for (const who of ['f1', 'f2', 'f3']) s.grant(who, pack10('pi_' + who));
  const r = s.reserve('f1', page());
  s.view('f2');
  s.view('f3');
  assert.equal(s.debug.cached('f1'), false, 'f1 was evicted');
  assert.equal(s.view('f1').held, 1, 'reloading keeps the live hold');
  assert.equal(s.charge(r), 9);
  assert.equal(s.view('f1').history[0].kind, 'used');
});

test('7. refunds and disputes converge from cumulative numbers; a lost dispute locks purchases', (t) => {
  const { s } = store(t);
  s.grant('gus', pack10('pi_g'));
  for (let i = 0; i < 8; i++) s.charge(s.reserve('gus', page()));
  assert.equal(s.view('gus').balance, 2);
  assert.deepEqual(s.syncPayment('gus', { paymentIntentId: 'pi_g', chargeAmount: 299, amountRefunded: 100 }), { changed: 4 });
  assert.equal(s.view('gus').balance, -2, 'a partial refund reverses the ceiling of its share');
  assert.equal(s.view('gus').history[0].kind, 'refunded');
  assert.equal(s.view('gus').history[0].delta, -4);
  assert.deepEqual(s.syncPayment('gus', { paymentIntentId: 'pi_g', chargeAmount: 299, amountRefunded: 100 }), { changed: 0 }, 'replay');
  assert.equal(s.check('gus'), 'no_credits', 'a negative balance blocks spending');
  s.syncPayment('gus', { paymentIntentId: 'pi_g', chargeAmount: 299, amountRefunded: 299 });
  assert.equal(s.view('gus').balance, -8, 'full refund');
  // The refund is reversed (it failed): credits come back.
  assert.deepEqual(s.syncPayment('gus', { paymentIntentId: 'pi_g', chargeAmount: 299, amountRefunded: 0 }), { changed: -10 });
  assert.equal(s.view('gus').balance, 2);
  assert.equal(s.view('gus').history[0].kind, 'refund_reversed');
  s.syncPayment('gus', { paymentIntentId: 'pi_g', chargeAmount: 299, amountRefunded: 299 });
  assert.equal(s.view('gus').balance, -8);
  s.grant('gus', pack10('pi_g2'));
  assert.equal(s.view('gus').balance, 2, 'a new pack repays the debt first');
  s.syncPayment('gus', { paymentIntentId: 'pi_g2', chargeAmount: 299, disputeStatus: 'needs_response' });
  assert.equal(s.view('gus').balance, -8, 'an open dispute holds back the pack');
  assert.equal(s.view('gus').history[0].kind, 'disputed');
  s.syncPayment('gus', { paymentIntentId: 'pi_g2', chargeAmount: 299, disputeStatus: 'under_review' });
  assert.equal(s.view('gus').balance, -8, 'a dispute moving along changes nothing');
  s.syncPayment('gus', { paymentIntentId: 'pi_g2', chargeAmount: 299, disputeStatus: 'won' });
  assert.equal(s.view('gus').balance, 2, 'a won dispute gives the pack back');
  assert.equal(s.view('gus').history[0].kind, 'dispute_won');
  s.syncPayment('gus', { paymentIntentId: 'pi_g2', chargeAmount: 299, disputeStatus: 'lost' });
  assert.equal(s.view('gus').balance, -8, 'a lost dispute keeps the pack reversed');
  assert.equal(s.lockPurchases('gus'), true);
  assert.equal(s.lockPurchases('gus'), false, 'already locked');
  assert.equal(s.view('gus').purchaseLock, true);
  assert.equal(s.checkoutAllowed('gus', 10), 'purchase_locked');
  assert.equal(s.view('gus').lifetime.reversed, 20);
  // With tax on the charge: $1.00 of $3.20 reverses 4; a pre-tax-sized full refund reverses all 10.
  s.grant('tia', pack10('pi_tax'));
  s.syncPayment('tia', { paymentIntentId: 'pi_tax', chargeAmount: 320, amountRefunded: 100 });
  assert.equal(s.view('tia').balance, 6);
  s.syncPayment('tia', { paymentIntentId: 'pi_tax', chargeAmount: 320, amountRefunded: 299 });
  assert.equal(s.view('tia').balance, 0);
  assert.throws(() => s.syncPayment('tia', { paymentIntentId: 'pi_tax', chargeAmount: 0 }), /invalid_payment/);
});

test('8. erasure deletes the file; a late settle writes nothing; a malformed file is unavailable and still erased', (t) => {
  const { s, dir } = store(t);
  s.grant('ida', pack10('pi_ida'));
  const r = s.reserve('ida', page());
  s.scrub('ida');
  assert.equal(existsSync(fileOf(dir, 'ida')), false);
  assert.equal(s.charge(r), null);
  assert.equal(s.release(r, 'failed'), null);
  assert.deepEqual(readdirSync(join(dir, '.coloring-credits')), [], 'no file is recreated after erasure');
  assert.throws(() => s.grant('ida', pack10('pi_ida2')), (err) => err.status === 410);
  assert.deepEqual(s.syncPayment('ida', { paymentIntentId: 'pi_ida', chargeAmount: 299, amountRefunded: 299 }), { changed: 0 });
  assert.deepEqual(readdirSync(join(dir, '.coloring-credits')), []);
  assert.equal(s.view('ida').balance, 0);
  s.scrub('ida'); // twice is fine

  // A malformed file blocks that account and is never replaced by an empty one.
  s.grant('jon', pack10('pi_jon'));
  const fresh = createColoringCreditsStore(dir);
  writeFileSync(fileOf(dir, 'jon'), '{"v":1,"balance":"lots"}');
  assert.equal(fresh.check('jon'), 'unavailable');
  assert.throws(() => fresh.view('jon'), (err) => err.status === 503 && err.code === 'unavailable');
  assert.throws(() => fresh.reserve('jon', page()), (err) => err.status === 503);
  assert.throws(() => fresh.grant('jon', pack10('pi_jon2')), (err) => err.status === 503);
  assert.equal(readFileSync(fileOf(dir, 'jon'), 'utf8'), '{"v":1,"balance":"lots"}', 'left untouched');
  assert.equal(fresh.checkoutAllowed('jon', 10), 'unavailable');
  assert.equal(fresh.totals({ fresh: true }).malformed, 1);
  fresh.scrub('jon');
  assert.equal(existsSync(fileOf(dir, 'jon')), false, 'an unreadable file is simply unlinked');
});

test('8c. an erasure that cannot delete the file keeps the account as it is on disk (fix D11)', (t) => {
  const { s, dir } = store(t);
  s.grant('kim', pack10('pi_kim'));
  const r = s.reserve('kim', page());
  const folder = join(dir, '.coloring-credits');
  chmodSync(folder, 0o500);
  try {
    assert.throws(() => s.scrub('kim'), (err) => err.status === 503 && err.code === 'storage_failed');
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(existsSync(fileOf(dir, 'kim')), true, 'the file is still there');
  // The kept account still reads its credits, can spend, and its in-flight hold still settles.
  assert.equal(s.view('kim').balance, 9);
  assert.equal(s.view('kim').held, 1);
  assert.equal(s.check('kim'), null);
  assert.equal(s.charge(r), 9);
  assert.equal(s.view('kim').held, 0);
  const r2 = s.reserve('kim', page());
  assert.equal(s.release(r2, 'failed'), 9);
  // A retry after the fault clears erases it.
  s.scrub('kim');
  assert.equal(existsSync(fileOf(dir, 'kim')), false);
  assert.equal(s.view('kim').balance, 0);
  assert.throws(() => s.grant('kim', pack10('pi_kim2')), (err) => err.status === 410);
});

test('8b. parsing rebuilds from known fields only', () => {
  const base = {
    v: 1, balance: 3, holds: {}, grants: {}, life: { bought: 3, used: 0, returned: 0, reversed: 0, gifted: 0 },
    day: '2026-11-26', dayAttempts: 0, dayRefusals: 0, dayMisses: 0, refusals: [], hold: null, purchaseLock: null,
    history: [{ at: 1, kind: 'gift', delta: 3, balance: 3, note: 'sorry', extra: 'dropped' }], extra: true,
  };
  const parsed = parseAccount(base);
  assert.equal(parsed.extra, undefined);
  assert.equal(parsed.history[0].extra, undefined);
  assert.equal(parsed.history[0].note, 'sorry');
  const noCause = parseAccount({ ...base, hold: { kind: 'cooling_off', until: 5 } });
  assert.equal(noCause.hold.cause, 'refusals', 'a stored hold without a cause reads as refusals');
  const noMisses = { ...base };
  delete noMisses.dayMisses;
  assert.equal(parseAccount(noMisses).dayMisses, 0);
  for (const bad of [
    { ...base, v: 2 }, { ...base, balance: 1.5 }, { ...base, holds: { nope: 1 } }, { ...base, hold: { kind: 'other' } },
    { ...base, history: [{ at: 1, kind: 'stolen', delta: 1, balance: 1 }] }, { ...base, refusals: ['x'] },
    { ...base, grants: { [sha('pi')]: { session: null, pack: 'pages_10', credits: -1, cents: 1, at: 1, refundRev: 0, disputeRev: 0, test: false } } },
    { ...base, purchaseLock: { kind: 'other', since: 1 } }, { ...base, day: 'yesterday' }, null, [],
  ]) {
    assert.equal(parseAccount(bad), null, JSON.stringify(bad)?.slice(0, 80));
  }
});

test('9. history keeps the newest 100 rows, lifetime totals stay exact; the 200 cap at checkout', (t) => {
  const { s, dir } = store(t, { limits: { ...CREDIT_LIMITS, dailyAttempts: 1000 } });
  s.grant('ivy', { paymentIntentId: 'pi_ivy', sessionId: 'cs_ivy', packId: 'pages_60', credits: 200, cents: 1199 });
  for (let i = 0; i < 150; i++) s.charge(s.reserve('ivy', page()));
  const v = s.view('ivy');
  assert.equal(v.history.length, 100);
  assert.equal(v.lifetime.used, 150);
  assert.equal(v.balance, 50);
  assert.ok(statSync(fileOf(dir, 'ivy')).size < 12_000, 'about 10 KB with 100 rows');
  // Cap: balance + held + pack <= 200.
  assert.equal(s.checkoutAllowed('ivy', 60), null);
  s.grant('kim', { paymentIntentId: 'pi_kim', packId: 'pages_60', credits: 150, cents: 1199 });
  assert.equal(s.checkoutAllowed('kim', 60), 'balance_limit');
  assert.equal(s.checkoutAllowed('kim', 25), null);
  s.reserve('kim', page());
  assert.equal(s.checkoutAllowed('kim', 50), null, 'held credits still count: 149 + 1 + 50 = 200');
  assert.equal(s.checkoutAllowed('kim', 51), 'balance_limit');
  assert.equal(s.checkoutAllowed('newcomer', 60), null, 'an account with no file may buy');
  // Three completed purchases a UTC day.
  s.grant('lou', pack10('pi_l1'));
  s.grant('lou', pack10('pi_l2'));
  assert.equal(s.purchasesToday('lou'), 2);
  assert.equal(s.checkoutAllowed('lou', 10), null);
  s.recordTestPurchase('lou', { paymentIntentId: 'pi_l3', packId: 'pages_10' });
  assert.equal(s.purchasesToday('lou'), 3);
  assert.equal(s.checkoutAllowed('lou', 10), 'daily_purchase_limit');
});

test('10. a test purchase adds a row and no credits', (t) => {
  const { s } = store(t);
  assert.deepEqual(s.recordTestPurchase('max', { paymentIntentId: 'pi_t', sessionId: 'cs_t', packId: 'pages_25', cents: 599 }),
    { recorded: true, balance: 0 });
  assert.deepEqual(s.recordTestPurchase('max', { paymentIntentId: 'pi_t', packId: 'pages_25' }), { recorded: false, balance: 0 });
  const v = s.view('max');
  assert.equal(v.balance, 0);
  assert.equal(v.history.length, 1);
  assert.equal(v.history[0].kind, 'test_purchase');
  assert.equal(v.history[0].delta, 0);
  assert.equal(v.history[0].pack, 'pages_25');
  assert.deepEqual(s.syncPayment('max', { paymentIntentId: 'pi_t', chargeAmount: 599, amountRefunded: 599 }), { changed: 0 },
    'a test grant is never reversed');
  assert.equal(s.findPurchase({ sessionId: 'cs_t' }).test, true);
  assert.equal(s.findPurchase({ paymentIntentId: 'pi_t' }).credits, 0);
});

test('11. gifts (1 to 20, with a note), clear hold, clear lock; owner by hash prefix', (t) => {
  const { s, c, dir } = store(t);
  s.grant('ned', pack10('pi_ned'));
  const prefix = sha('ned').slice(0, 12);
  assert.throws(() => s.gift(prefix, 0, 'x'), /invalid_gift/);
  assert.throws(() => s.gift(prefix, 21, 'x'), /invalid_gift/);
  assert.throws(() => s.gift(prefix, 1, 'x'.repeat(81)), /invalid_note/);
  assert.throws(() => s.gift(prefix, 1, 'bad\u0007note'), /invalid_note/);
  assert.throws(() => s.gift('abc', 1, 'x'), /invalid_owner/);
  assert.throws(() => s.gift('0'.repeat(12), 1, 'x'), (err) => err.status === 404);
  assert.deepEqual(s.gift(prefix, 2, 'Sorry about the removed page'), { owner: prefix, balance: 12 });
  const v = s.view('ned');
  assert.equal(v.history[0].kind, 'gift');
  assert.equal(v.history[0].delta, 2);
  assert.equal(v.history[0].note, undefined, 'the moderator note is not shown to the person');
  assert.equal(v.lifetime.gifted, 2);
  assert.equal(readFile(dir, 'ned').history[0].note, 'Sorry about the removed page', 'the note stays in the file');
  // Clear a review hold (and its refusal counts).
  for (let i = 0; i < 8; i++) {
    s.release(s.reserve('ned', page()), 'safety_prompt');
    if (s.check('ned') === 'cooling_off') c.advance(24 * HOUR);
  }
  assert.equal(s.check('ned'), 'review_hold');
  assert.deepEqual(s.listHolds().map((row) => [row.owner, row.kind, row.refusals30]), [[prefix, 'review', 8]]);
  assert.equal(s.totals({ fresh: true }).reviewHolds, 1);
  assert.deepEqual(s.clearHold(prefix), { owner: prefix, cleared: true });
  assert.equal(s.check('ned'), null);
  s.release(s.reserve('ned', page()), 'safety_prompt');
  assert.equal(s.check('ned'), null, 'one refusal after a cleared hold does not hold the account again');
  assert.deepEqual(s.clearLock(prefix), { owner: prefix, cleared: false });
  s.lockPurchases('ned');
  assert.deepEqual(s.clearLock(prefix), { owner: prefix, cleared: true });
  assert.equal(s.view('ned').purchaseLock, false);
});

test('11b. the hold list shares the cached totals pass; a new hold or a moderator action shows at once (fix D13)', (t) => {
  const { s, dir, c } = store(t, { cacheSize: 1 });
  const prefixOf = (who) => sha(who).slice(0, 12);
  for (const who of ['h1', 'h2', 'h3']) s.grant(who, pack10('pi_' + who));
  assert.deepEqual(s.listHolds(), []);
  // A new hold clears the cache, so it is listed at once.
  while (s.check('h1') !== 'cooling_off') s.release(s.reserve('h1', page()), 'safety_prompt');
  assert.deepEqual(s.listHolds().map((row) => [row.owner, row.kind]), [[prefixOf('h1'), 'cooling_off']]);
  assert.equal(s.totals().coolingOff, 1);
  // A cached read does not touch the files: remove one behind the store's back.
  rmSync(fileOf(dir, 'h1'));
  assert.equal(s.listHolds().length, 1, 'served from the cached pass');
  assert.equal(s.totals().accounts, 3);
  assert.equal(s.listHolds({ fresh: true }).length, 0, 'a fresh pass re-reads the folder');
  assert.equal(s.totals().accounts, 2, 'and refreshes the totals with it');
  // A moderator action clears the cache.
  while (s.check('h2') !== 'cooling_off') s.release(s.reserve('h2', page()), 'safety_prompt');
  assert.equal(s.listHolds().length, 1);
  s.clearHold(prefixOf('h2'));
  assert.deepEqual(s.listHolds(), []);
  // A cooling-off that ends while the pass is still cached is left out of the list.
  c.t = Date.UTC(2026, 10, 27) - 10_000; // 10 s before the next UTC midnight
  while (s.check('h3') !== 'cooling_off') s.release(s.reserve('h3', page()), 'safety_prompt');
  const rows = s.listHolds();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].until, Date.UTC(2026, 10, 27));
  rmSync(fileOf(dir, 'h2')); // proves the next read is the cached pass
  c.advance(10_000);
  assert.deepEqual(s.listHolds(), []);
  assert.equal(s.totals().accounts, 2, 'still the cached pass');
});

test('12. site usage: the ceiling, unknown cost charges the reservation, 62 days kept, no owner data', (t) => {
  const dir = scratch(t);
  const c = clock();
  const u = createColoringUsage(dir, { now: c.now });
  const cap = 100_000;
  assert.equal(u.allows(66_000, cap), true);
  const a = u.begin(66_000, 'x-ai/grok-imagine-image-2.0', 'credit');
  assert.equal(u.allows(66_000, cap), false, 'a held reservation counts against the ceiling');
  assert.equal(u.settle(a, { microUsd: 40_123, delivered: true }), 40_123);
  assert.equal(u.allows(66_000, cap), false, '40,123 + 66,000 is over the cap');
  assert.equal(u.allows(59_000, cap), true);
  const b = u.begin(46_000, 'openai/gpt-image-1-mini', 'credit');
  assert.equal(u.settle(b, { microUsd: 100, unknown: true, reason: 'failed' }), 46_000, 'an unknown cost charges the reservation');
  assert.equal(u.settle(b, { microUsd: 1 }), 0, 'a second settle is a no-op');
  assert.equal(u.allows(1, cap), true);
  assert.equal(u.allows(1, 0), false, 'a cap of 0 stops credit spending');
  const today = u.today();
  assert.equal(today.creditMicroUsd, 86_123);
  assert.equal(today.reserved, 0);
  assert.equal(today.attempts, 2);
  assert.equal(today.pages, 1);
  assert.deepEqual(today.byReason, { failed: 1 });
  assert.deepEqual(today.models, { 'x-ai/grok-imagine-image-2.0': 1, 'openai/gpt-image-1-mini': 1 });
  assert.equal(u.month().microUsd, 86_123);
  // Reservations left by a crashed process are not carried into a new one.
  u.begin(66_000, 'x-ai/grok-imagine-image-2.0', 'credit');
  const reloaded = createColoringUsage(dir, { now: c.now });
  assert.equal(reloaded.today().creditReserved, 0);
  // 62 days kept.
  for (let i = 0; i < 70; i++) {
    c.advance(24 * HOUR);
    reloaded.settle(reloaded.begin(10, 'x-ai/grok-imagine-image-2.0', 'pass'), { microUsd: 10, delivered: true });
  }
  const file = JSON.parse(readFileSync(join(dir, '.coloring-usage.json'), 'utf8'));
  assert.equal(Object.keys(file.days).length, 62);
  const text = JSON.stringify(file);
  assert.ok(!/[0-9a-f]{64}/.test(text) && !text.includes('ai_') && !text.includes('ROOM'), 'no owner, page or room in the file');
  assert.equal(statSync(join(dir, '.coloring-usage.json')).mode & 0o777, 0o600);
  // An unwritable folder never blocks a page; counts stay in memory.
  const locked = join(dir, 'locked');
  const w = createColoringUsage(locked, { now: c.now });
  w.begin(5, 'm', 'credit');
  try {
    rmSync(locked, { recursive: true, force: true });
    writeFileSync(locked, 'not a folder');
    const r = w.begin(5, 'm', 'credit');
    assert.equal(w.settle(r, { microUsd: 5 }), 5);
    assert.equal(w.today().creditMicroUsd, 5);
  } finally {
    rmSync(locked, { force: true });
  }
});

test('13. a refund or dispute that Stripe processed before the grant is reversed by the grant-time sync', (t) => {
  const { s } = store(t);
  s.grant('ora', pack10('pi_seed')); // the account exists
  // The refund event arrives first: the grant does not exist yet, nothing changes.
  assert.deepEqual(s.syncPayment('ora', { paymentIntentId: 'pi_late', chargeAmount: 299, amountRefunded: 299 }), { changed: 0 });
  // Unknown account: nothing is created.
  assert.deepEqual(s.syncPayment('nobody', { paymentIntentId: 'pi_x', chargeAmount: 299, amountRefunded: 299 }), { changed: 0 });
  assert.equal(s.check('nobody'), 'no_credits');
  // The late grant, then the sync from the same freshly retrieved charge.
  s.grant('ora', pack10('pi_late'));
  assert.equal(s.view('ora').balance, 20, 'without the grant-time sync the refunded pack would stay spendable');
  s.syncPayment('ora', { paymentIntentId: 'pi_late', chargeAmount: 299, amountRefunded: 299 });
  assert.equal(s.view('ora').balance, 10);
  // Dispute before grant.
  s.grant('ora', pack10('pi_disp'));
  s.syncPayment('ora', { paymentIntentId: 'pi_disp', chargeAmount: 299, disputeStatus: 'warning_needs_response' });
  assert.equal(s.view('ora').balance, 10);
  // Partial refund then a dispute on the rest, then won.
  s.grant('pat', { paymentIntentId: 'pi_b', packId: 'pages_25', credits: 25, cents: 599 });
  s.syncPayment('pat', { paymentIntentId: 'pi_b', chargeAmount: 599, amountRefunded: 200 });
  assert.equal(s.view('pat').balance, 16);
  s.syncPayment('pat', { paymentIntentId: 'pi_b', chargeAmount: 599, amountRefunded: 200, disputeStatus: 'needs_response' });
  assert.equal(s.view('pat').balance, 0);
  s.syncPayment('pat', { paymentIntentId: 'pi_b', chargeAmount: 599, amountRefunded: 200, disputeStatus: 'won' });
  assert.equal(s.view('pat').balance, 16);
});

test('14. misses count only image-billed attempts; interrupted and character never count; causes', (t) => {
  const { s, dir, c } = store(t);
  s.grant('quin', pack10('pi_q', { credits: 60, cents: 1199, packId: 'pages_60' }));
  s.release(s.reserve('quin', page()), 'not_eligible', { imageBilled: true });
  assert.equal(readFile(dir, 'quin').dayMisses, 1, 'not_eligible after a billed image is a miss');
  s.release(s.reserve('quin', page()), 'not_eligible', { imageBilled: false });
  s.release(s.reserve('quin', page()), 'not_eligible');
  s.release(s.reserve('quin', page()), 'interrupted', { imageBilled: true });
  s.release(s.reserve('quin', page()), 'character', { imageBilled: true });
  assert.equal(readFile(dir, 'quin').dayMisses, 1, 'unbilled, interrupted and character attempts never count');
  assert.equal(readFile(dir, 'quin').dayRefusals, 0);
  for (let i = 0; i < 7; i++) s.release(s.reserve('quin', page()), 'unusable', { imageBilled: true });
  assert.equal(s.check('quin'), 'cooling_off');
  assert.equal(s.view('quin').hold.cause, 'misses');
  c.advance(24 * HOUR);
  assert.equal(s.check('quin'), null);
  for (let i = 0; i < 3; i++) s.release(s.reserve('quin', page()), 'safety_prompt');
  assert.equal(s.view('quin').hold.cause, 'refusals');
  // A file whose hold has no cause reads as refusals.
  const file = readFile(dir, 'quin');
  delete file.hold.cause;
  writeFileSync(fileOf(dir, 'quin'), JSON.stringify(file));
  const fresh = createColoringCreditsStore(dir, { now: c.now });
  assert.equal(fresh.view('quin').hold.cause, 'refusals');
  assert.equal(fresh.check('quin'), 'cooling_off');
});

test('15. a day of Jam Pass spend never closes credit spending', (t) => {
  const dir = scratch(t);
  const u = createColoringUsage(dir, { now: clock().now });
  const cap = 20_000_000; // $20
  for (let i = 0; i < 25; i++) u.settle(u.begin(66_000, 'x-ai/grok-imagine-image-2.0', 'pass'), { microUsd: 1_000_000, delivered: true });
  assert.equal(u.today().microUsd, 25_000_000);
  assert.equal(u.today().creditMicroUsd, 0);
  assert.equal(u.allows(66_000, cap), true);
});

test('a failed write changes nothing and is reported; broken() sees an unwritable ledger', (t) => {
  if (process.getuid?.() === 0) return t.skip('root ignores file modes');
  const { s, dir } = store(t);
  s.grant('ray', pack10('pi_ray'));
  assert.equal(s.broken(), false);
  chmodSync(join(dir, '.coloring-credits'), 0o500);
  try {
    assert.throws(() => s.reserve('ray', page()), (err) => err.status === 503 && err.code === 'storage_failed');
    assert.equal(s.view('ray').balance, 10, 'nothing held after a failed write');
    assert.equal(s.view('ray').held, 0);
    assert.equal(s.debug.inflight(), 0);
    assert.equal(s.broken(), true);
  } finally {
    chmodSync(join(dir, '.coloring-credits'), 0o700);
  }
  // A settle whose write fails leaves the hold for the next load, which settles it.
  const r = s.reserve('ray', page());
  s.setStatusOf(() => 'delivered');
  chmodSync(join(dir, '.coloring-credits'), 0o500);
  try {
    assert.equal(s.charge(r), null, 'charge never throws');
  } finally {
    chmodSync(join(dir, '.coloring-credits'), 0o700);
  }
  const v = s.view('ray');
  assert.equal(v.held, 0, 'the next load settled the orphaned hold');
  assert.equal(v.balance, 9);
  assert.equal(v.history[0].kind, 'used');
  assert.equal(s.broken(), false);
});

test('totals and purchase lookup scan every account', (t) => {
  const { s } = store(t);
  s.grant('a1', pack10('pi_1'));
  s.grant('a2', { paymentIntentId: 'pi_2', sessionId: 'cs_2', packId: 'pages_25', credits: 25, cents: 599 });
  s.recordTestPurchase('a3', { paymentIntentId: 'pi_3', packId: 'pages_10' });
  s.syncPayment('a1', { paymentIntentId: 'pi_1', chargeAmount: 299, amountRefunded: 299 });
  s.charge(s.reserve('a2', page()));
  s.release(s.reserve('a2', page()), 'unusable', { imageBilled: true });
  s.release(s.reserve('a2', page()), 'safety_prompt');
  const sum = s.totals({ fresh: true });
  assert.equal(sum.accounts, 3);
  assert.equal(sum.outstanding, 24);
  assert.equal(sum.negative, 0);
  assert.deepEqual(sum.month, { purchases: 2, sold: 35, grossCents: 898, testPurchases: 1, refunded: 10, disputed: 0, gifted: 0,
    used: 1, notCharged: { unusable: 1, safety_prompt: 1 } });
  const found = s.findPurchase({ sessionId: 'cs_2' });
  assert.deepEqual(found, { owner: sha('a2').slice(0, 12), pack: 'pages_25', credits: 25, cents: 599, at: found.at,
    refundRev: 0, disputeRev: 0, test: false, balance: 24 });
  assert.equal(s.findPurchase({ paymentIntentId: 'pi_1' }).refundRev, 10);
  assert.equal(s.findPurchase({ paymentIntentId: 'pi_missing' }), null);
  assert.equal(s.findPurchase({}), null);
});

test('COLORING_CREDITS_GLOBAL_DAILY_USD: default $20, 0 stops, odd values keep the default', () => {
  for (const value of [undefined, null, '', ' ', 'abc', '-5', '1e3', 'Infinity', '20 dollars']) {
    assert.equal(dailyCeilingMicroUsd(value), 20_000_000, String(value));
  }
  assert.equal(dailyCeilingMicroUsd('0'), 0);
  assert.equal(dailyCeilingMicroUsd(' 12.5 '), 12_500_000);
  assert.equal(dailyCeilingMicroUsd('0.000001'), 1);
  assert.equal(dailyCeilingMicroUsd(5), 5_000_000);
});
