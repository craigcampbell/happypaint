/* eslint-env node */
// Jam Pass gifts in process with billing and a Stripe double (server/giftPass.js,
// server/giftStore.js and their hooks in server/billing.js), docs/specs/gift.md 13.2:
//
//   node --test test/gift-pass.test.mjs
//
// Real billing, real gift store and real credit packs in scratch folders under the
// OS temp folder, an express app on an OS-assigned port, and a Stripe stand-in that
// answers in memory. Nothing leaves the machine.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import express from 'express';

import { createBilling } from '../server/billing.js';
import { createColoringCreditsStore } from '../server/coloringCredits.js';
import { createCreditPacks } from '../server/creditPacks.js';
import { checkEventText, setGiftCodesLive } from '../server/eventText.js';
import { attemptIpKey, createGiftPass } from '../server/giftPass.js';
import { createGiftStore, giftPaymentKey, giftSessionKey } from '../server/giftStore.js';
import { GIFT_CHECKOUT_NOTE, normalizeGiftCode } from '../src/data/giftPass.js';

const BILLING_ENV = {
  STRIPE_SECRET_KEY: 'sk_test_mock',
  STRIPE_WEBHOOK_SECRET: 'whsec_mock',
  STRIPE_PRODUCT_FAMILY: 'prod_family',
  STRIPE_PRICE_FAMILY_MONTHLY: 'price_monthly',
  STRIPE_PRICE_FAMILY_YEARLY: 'price_yearly',
  STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_family',
  STRIPE_CHECKOUT_ENABLED: 'true',
  PUBLIC_ORIGIN: 'https://drawesome.art',
  STRIPE_ALLOW_PROMOTION_CODES: 'true', // gifts never offer promotion codes, whatever this says
  STRIPE_AUTOMATIC_TAX: 'false',
  STRIPE_CHECKOUT_DISPLAY_NAME: 'Drawesome',
  STRIPE_PAST_DUE_GRACE_HOURS: '72',
  FAMILY_TERMS_VERSION: 'test-terms-v1',
};
const GIFT_ENV = {
  GIFT_PASS_ENABLED: 'true',
  STRIPE_PRODUCT_GIFT: 'prod_gift',
  STRIPE_GIFT_PRICE_MONTH: 'price_gm',
  STRIPE_GIFT_PRICE_YEAR: 'price_gy',
  GIFT_CODE_KEY: randomBytes(32).toString('base64'),
};
const CREDIT_ENV = {
  COLORING_CREDITS_PURCHASES_ENABLED: 'true',
  STRIPE_PRODUCT_CREDITS: 'prod_credits',
  STRIPE_PRICE_CREDITS_10: 'price_c10',
  STRIPE_PRICE_CREDITS_25: 'price_c25',
  STRIPE_PRICE_CREDITS_60: 'price_c60',
};
const PRICE_CENTS = { price_gm: 299, price_gy: 1500, price_c10: 299, price_c25: 599, price_c60: 1199, price_monthly: 299 };
const TERMS = 'test-terms-v1';
const DAY = 86400000;
const scratch = [];

function stripeError(message, code, param) {
  return Object.assign(new Error(message), { code, param });
}

function makeStripe(world) {
  const priceOf = (id, expand = []) => {
    if (id === 'price_monthly' || id === 'price_yearly') {
      const monthly = id === 'price_monthly';
      return {
        id, active: true, currency: 'usd', unit_amount: monthly ? 299 : 1500, billing_scheme: 'per_unit', type: 'recurring',
        recurring: { interval: monthly ? 'month' : 'year', interval_count: 1, usage_type: 'licensed' },
        product: { id: 'prod_family', active: true },
      };
    }
    const gift = id === 'price_gm' || id === 'price_gy';
    const base = {
      id, active: true, currency: 'usd', unit_amount: PRICE_CENTS[id], billing_scheme: 'per_unit', type: 'one_time',
      recurring: null, product: { id: gift ? 'prod_gift' : 'prod_credits', active: true },
      ...(gift ? { currency_options: { usd: { unit_amount: PRICE_CENTS[id] } } } : {}),
    };
    const edits = world.priceEdits[id] || {};
    const price = { ...base, ...edits, product: { ...base.product, ...(edits.product || {}) } };
    if (!expand.includes('product') || edits.unexpanded) price.product = price.product.id;
    delete price.unexpanded;
    return price;
  };
  return {
    prices: {
      async retrieve(id, options = {}) {
        world.calls.prices += 1;
        return priceOf(id, options.expand || []);
      },
    },
    webhooks: {
      constructEvent(body, signature, secret) {
        if (signature !== 'valid' || secret !== 'whsec_mock') throw new Error('bad signature');
        return JSON.parse(Buffer.from(body).toString('utf8'));
      },
    },
    customers: {
      async search({ query }) {
        world.calls.other += 1;
        const profileId = /:'([^']+)'$/.exec(query)?.[1];
        const id = world.customers.get(profileId);
        return { data: id ? [{ id }] : [] };
      },
      async create(params) {
        world.calls.other += 1;
        const id = 'cus_' + params.metadata.profile_id;
        world.customers.set(params.metadata.profile_id, id);
        return { id };
      },
    },
    subscriptions: {
      async list({ customer }) {
        world.calls.other += 1;
        return { data: [...world.subscriptions.values()].filter((sub) => sub.customer === customer) };
      },
      async retrieve(id) {
        world.calls.other += 1;
        const sub = world.subscriptions.get(id);
        if (!sub) throw stripeError('missing', 'resource_missing');
        return structuredClone(sub);
      },
      async cancel(id) {
        world.calls.other += 1;
        if (world.failCancel) throw new Error('stripe is down');
        const sub = world.subscriptions.get(id);
        sub.status = 'canceled';
        return structuredClone(sub);
      },
    },
    invoices: { list: () => [], listLineItems: () => [] },
    checkout: {
      sessions: {
        async create(params, options) {
          world.calls.creates += 1;
          if (world.refuseAdaptive && params.adaptive_pricing) throw stripeError('unknown parameter', 'parameter_unknown', 'adaptive_pricing');
          world.lastCreate = { params: structuredClone(params), options };
          const n = ++world.seq;
          const id = `cs_test_${params.mode === 'payment' ? 'p' : 's'}${String(n).padStart(12, '0')}`;
          const priceId = params.line_items[0].price;
          world.sessions.set(id, {
            id, object: 'checkout.session', mode: params.mode, status: 'open', payment_status: 'unpaid',
            url: `https://checkout.stripe.test/${id}`, expires_at: params.expires_at || Math.floor(world.now() / 1000) + 86400,
            client_reference_id: params.client_reference_id, customer: params.customer, metadata: params.metadata,
            livemode: true, currency: 'usd', amount_subtotal: PRICE_CENTS[priceId] ?? 299, payment_intent: null,
            total_details: { amount_discount: 0 },
            line_items: { data: [{ price: { id: priceId }, quantity: 1 }] },
            _pi: params.payment_intent_data || null,
          });
          return world.view(id);
        },
        async retrieve(id, options = {}) {
          world.calls.sessionReads += 1;
          if (!world.sessions.has(id)) throw stripeError('No such checkout session', 'resource_missing');
          return world.view(id, (options.expand || []).includes('line_items'));
        },
        async expire(id) {
          world.calls.expires += 1;
          world.expired.push(id);
          const session = world.sessions.get(id);
          session.status = 'expired';
          return world.view(id);
        },
      },
    },
    paymentIntents: {
      async retrieve(id, options = {}) {
        world.calls.piReads += 1;
        if (world.failPaymentIntentRead) throw new Error('stripe is down');
        const pi = world.paymentIntents.get(id);
        if (!pi) throw stripeError('No such payment intent', 'resource_missing');
        assert.deepEqual(options.expand, ['latest_charge']);
        return structuredClone(pi);
      },
    },
    charges: {
      async retrieve(id) {
        world.calls.other += 1;
        for (const pi of world.paymentIntents.values()) if (pi.latest_charge.id === id) return structuredClone(pi.latest_charge);
        throw stripeError('missing', 'resource_missing');
      },
    },
    disputes: {
      async list({ payment_intent: id }) {
        world.calls.other += 1;
        const status = world.disputes.get(id);
        return { data: status ? [{ id: 'dp_' + id, status }] : [] };
      },
    },
    radar: {
      earlyFraudWarnings: {
        async list({ payment_intent: id }) {
          world.calls.other += 1;
          return { data: world.warnings.has(id) ? [{ id: 'issfr_' + id, payment_intent: id }] : [] };
        },
      },
    },
    billingPortal: {
      configurations: {
        async retrieve() {
          return {
            active: true,
            features: {
              payment_method_update: { enabled: true },
              subscription_cancel: { enabled: true, mode: 'at_period_end' },
              subscription_update: { enabled: false },
            },
          };
        },
      },
      sessions: { async create() { return { url: 'https://billing.stripe.test/portal' }; } },
    },
  };
}

function makeWorld(now) {
  const world = {
    now, seq: 0, sessions: new Map(), paymentIntents: new Map(), disputes: new Map(), customers: new Map(),
    subscriptions: new Map(), warnings: new Set(), priceEdits: {}, lastCreate: null, expired: [],
    refuseAdaptive: false, failPaymentIntentRead: false, failCancel: false,
    calls: { prices: 0, creates: 0, expires: 0, sessionReads: 0, piReads: 0, other: 0 },
    view(id, withLines = true) {
      const { _pi, line_items: lines, ...session } = structuredClone(world.sessions.get(id));
      void _pi;
      return withLines ? { ...session, line_items: lines } : session;
    },
    pay(id, { livemode = true, async = false } = {}) {
      const session = world.sessions.get(id);
      const pi = 'pi_test' + id.slice(8);
      session.status = 'complete';
      session.payment_status = async ? 'unpaid' : 'paid';
      session.livemode = livemode;
      session.payment_intent = pi;
      world.paymentIntents.set(pi, {
        id: pi, object: 'payment_intent', metadata: structuredClone(session._pi?.metadata || session.metadata), livemode,
        latest_charge: { id: 'ch_test' + id.slice(8), amount: session.amount_subtotal, amount_refunded: 0, disputed: false, payment_intent: pi },
      });
      return pi;
    },
    charge(pi) { return world.paymentIntents.get(pi).latest_charge; },
  };
  return world;
}

function familySub(id, customer, profileId, status, periodEnd) {
  return {
    id, object: 'subscription', customer, status, livemode: true, cancel_at_period_end: false, current_period_end: periodEnd,
    metadata: { profile_id: profileId },
    items: { data: [{ id: 'si_' + id, quantity: 1, current_period_end: periodEnd, price: { id: 'price_monthly', product: 'prod_family', currency: 'usd', unit_amount: 299, billing_scheme: 'per_unit', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } }] },
    latest_invoice: { id: 'in_' + id, status: 'paid', livemode: true, amount_paid: 299, lines: { data: [] }, subscription: id },
  };
}

async function start(t, { env = {}, giftEnv = {}, withGifts = true, withPacks = false, seedBilling = null, seedGifts = null, at = Date.UTC(2026, 11, 20, 12, 0, 0) } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, BILLING_ENV, env);
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const dataDir = await mkdtemp(join(tmpdir(), 'drawesome-gift-pass-'));
  scratch.push(dataDir);
  if (seedBilling) await writeFile(join(dataDir, '.billing.json'), JSON.stringify(seedBilling));
  if (seedGifts) await writeFile(join(dataDir, '.gift-pass.json'), JSON.stringify(seedGifts));
  const clock = { at };
  const now = () => clock.at;
  const world = makeWorld(now);
  const stripe = makeStripe(world);
  const mergedGiftEnv = { ...GIFT_ENV, ...giftEnv };
  const store = withGifts ? createGiftStore(dataDir, { now, codeKey: mergedGiftEnv.GIFT_CODE_KEY, codeKeyPrevious: mergedGiftEnv.GIFT_CODE_KEY_PREVIOUS }) : null;
  const reports = [];
  const gifts = withGifts ? createGiftPass({
    env: mergedGiftEnv, store, now, checkText: checkEventText, startTimers: false,
    fileReport: (report) => reports.push(report),
  }) : null;
  const credits = withPacks ? createColoringCreditsStore(dataDir, { now }) : null;
  const creditPacks = withPacks ? createCreditPacks({ env: CREDIT_ENV, credits, spendEnabled: true, now }) : null;
  const notified = [];
  const billing = createBilling({
    dataDir, stripeClient: stripe, verifyAccessToken: async (token) => ({ profileId: token }), now,
    startMaintenance: false, creditPacks, gifts, onEntitlementChange: (profileId, active) => notified.push([profileId, active]),
  });
  const app = express();
  billing.registerWebhook(app);
  app.use(express.json());
  billing.registerRoutes(app);
  gifts?.registerAdmin(app, (req, res) => {
    if (req.headers['x-admin-key'] === 'admin') return true;
    res.status(401).json({ error: 'unauthorized' });
    return false;
  });
  app.use((req, res) => res.status(404).json({ error: 'not found' }));
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, profileId, body) => {
    const headers = {};
    if (profileId) headers.Authorization = `Bearer ${profileId}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text, headers: res.headers };
  };
  let eventSeq = 0;
  const send = (type, object, id = `evt_${++eventSeq}_${Math.random().toString(36).slice(2, 8)}`) => fetch(origin + '/api/billing/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 'valid' },
    body: JSON.stringify({ id, type, created: Math.floor(clock.at / 1000), data: { object } }),
  });
  const buy = (profileId, plan = 'year') => call('POST', '/api/gifts/checkout', profileId, { plan, adultConfirmed: true, termsVersion: TERMS });
  // Buy, pay and deliver the webhook: the gift id and code as the buyer sees them.
  const purchase = async (profileId, plan = 'year', { livemode = true, via = 'webhook' } = {}) => {
    const res = await buy(profileId, plan);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const sessionId = billingRecord(await readBilling(), profileId).giftCheckout.sessionId;
    const pi = world.pay(sessionId, { livemode });
    if (via === 'webhook') {
      assert.equal((await send('checkout.session.completed', world.view(sessionId, false))).status, 200);
    } else {
      assert.equal((await call('POST', '/api/gifts/checkout/confirm', profileId, { sessionId })).status, 200);
    }
    const mine = await call('GET', '/api/gifts/mine', profileId);
    const giftId = mine.body.gifts[0].id;
    const card = await call('GET', `/api/gifts/mine/${giftId}`, profileId);
    return { sessionId, pi, giftId, code: card.body.code ? normalizeGiftCode(card.body.code) : null, card: card.body };
  };
  const redeem = (profileId, code) => call('POST', '/api/gifts/redeem', profileId, { code, adultConfirmed: true, termsVersion: TERMS });
  const readBilling = async () => JSON.parse(await readFile(join(dataDir, '.billing.json'), 'utf8'));
  const billingRecord = (state, profileId) => state.records[profileId];
  const readGifts = async () => JSON.parse(await readFile(join(dataDir, '.gift-pass.json'), 'utf8'));
  return { world, stripe, store, gifts, billing, clock, origin, call, send, buy, purchase, redeem, readBilling, readGifts, notified, reports, dataDir, credits };
}

test.after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

// ---- 1, 19. catalog

test('catalog: the two one-time prices pass; every unsafe price, product or setting keeps buying closed with a reason', async (t) => {
  const ok = await start(t);
  const config = (await ok.call('GET', '/api/billing/config')).body;
  assert.deepEqual(config.gifts, {
    enabled: true, redeemOnly: false, purchases: true, tax: false,
    plans: [
      { id: 'month', label: '1 month of Jam Pass', months: 1, display: '$2.99' },
      { id: 'year', label: '1 year of Jam Pass', months: 12, display: '$15.00' },
    ],
  });
  assert.equal((await ok.billing.getOperationalStatus()).gifts.mode, 'ready');

  const cases = [
    ['wrong amount', { price_gy: { unit_amount: 1400 } }, 'invalid_year_gift_price'],
    ['recurring', { price_gm: { type: 'recurring', recurring: { interval: 'month' } } }, 'invalid_month_gift_price'],
    ['currency', { price_gm: { currency: 'eur' } }, 'invalid_month_gift_price'],
    ['inactive price', { price_gm: { active: false } }, 'invalid_month_gift_price'],
    ['other product', { price_gy: { product: { id: 'prod_other' } } }, 'invalid_year_gift_price'],
    ['inactive product', { price_gy: { product: { active: false } } }, 'invalid_year_gift_price'],
    ['unexpanded product', { price_gm: { unexpanded: true } }, 'invalid_month_gift_price'],
    ['transform_quantity', { price_gm: { transform_quantity: { divide_by: 2 } } }, 'invalid_month_gift_price'],
    ['currency_options', { price_gy: { currency_options: { usd: {}, eur: { unit_amount: 1400 } } } }, 'invalid_year_gift_price'],
    ['custom amount', { price_gm: { custom_unit_amount: { minimum: 100 } } }, 'invalid_month_gift_price'],
  ];
  for (const [label, edits, reason] of cases) {
    const s = await start(t);
    s.world.priceEdits = edits;
    assert.equal((await s.call('GET', '/api/billing/config')).body.gifts.purchases, false, label);
    assert.deepEqual((await s.call('GET', '/api/billing/config')).body.gifts.plans, [], label);
    const status = (await s.billing.getOperationalStatus()).gifts;
    assert.equal(status.mode, 'misconfigured', label);
    assert.equal(status.reason, reason, label);
    const res = await s.buy('buyer');
    assert.equal(res.status, 503, label);
    assert.equal(res.body.error, 'purchases_unavailable', label);
    // A bad answer is retried after five minutes.
    const reads = s.world.calls.prices;
    s.world.priceEdits = {};
    await s.call('GET', '/api/billing/config');
    assert.equal(s.world.calls.prices, reads, `${label}: cached`);
    s.clock.at += 5 * 60000;
    assert.equal((await s.call('GET', '/api/billing/config')).body.gifts.purchases, true, `${label}: retried`);
  }

  const same = await start(t, { giftEnv: { STRIPE_GIFT_PRICE_YEAR: 'price_gm' } });
  assert.equal((await same.billing.getOperationalStatus()).gifts.reason, 'incomplete_settings');
  const keyless = await start(t, { giftEnv: { GIFT_CODE_KEY: '' } });
  assert.equal((await keyless.billing.getOperationalStatus()).gifts.reason, 'code_key_missing');
  assert.equal((await keyless.call('GET', '/api/billing/config')).body.gifts.purchases, false);
  const paused = await start(t, { giftEnv: { GIFT_PASS_SALES_PAUSED: 'true' } });
  const pausedStatus = (await paused.billing.getOperationalStatus()).gifts;
  assert.equal(pausedStatus.mode, 'paused');
  assert.equal(pausedStatus.reason, 'sales_paused');
  assert.equal((await paused.buy('buyer')).body.error, 'purchases_unavailable');
  const taxed = await start(t, { env: { STRIPE_AUTOMATIC_TAX: 'true' } });
  assert.equal((await taxed.call('GET', '/api/billing/config')).body.gifts.tax, true);
  // No Jam Pass catalog, no gifts.
  const noPass = await start(t, { env: { STRIPE_PORTAL_CONFIGURATION_ID: '' } });
  assert.equal((await noPass.call('GET', '/api/billing/config')).body.gifts.purchases, false);
});

// ---- 2. checkout

test('checkout: the session body, adult and terms gate, plan, limits, lock, reuse and expiry', async (t) => {
  const s = await start(t);
  const noAdult = await s.call('POST', '/api/gifts/checkout', 'buyer', { plan: 'year', adultConfirmed: false, termsVersion: TERMS });
  assert.equal(noAdult.status, 400);
  assert.equal(noAdult.body.error, 'adult_confirmation_required');
  assert.equal((await s.call('POST', '/api/gifts/checkout', 'buyer', { plan: 'year', adultConfirmed: true, termsVersion: 'old' })).body.error, 'adult_confirmation_required');
  const badPlan = await s.call('POST', '/api/gifts/checkout', 'buyer', { plan: 'forever', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(badPlan.status, 400);
  assert.equal(badPlan.body.error, 'unknown_plan');
  const anon = await s.call('POST', '/api/gifts/checkout', null, { plan: 'year', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(anon.status, 401);
  assert.equal(anon.body.error, 'sign_in_required');

  const first = await s.buy('buyer', 'year');
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.match(first.headers.get('vary'), /Authorization/);
  const metadata = { kind: 'jam_pass_gift', profile_id: 'buyer', plan: 'year' };
  assert.deepEqual(s.world.lastCreate.params, {
    mode: 'payment',
    customer: 'cus_buyer',
    client_reference_id: 'buyer',
    line_items: [{ price: 'price_gy', quantity: 1 }],
    automatic_tax: { enabled: false },
    custom_text: { submit: { message: GIFT_CHECKOUT_NOTE } },
    payment_intent_data: { metadata, statement_descriptor_suffix: 'DRAWESOME' },
    metadata,
    expires_at: Math.floor(s.clock.at / 1000) + 3600,
    success_url: 'https://drawesome.art/gift/thanks?session_id={CHECKOUT_SESSION_ID}',
    cancel_url: 'https://drawesome.art/gift/buy?checkout=canceled',
    adaptive_pricing: { enabled: false },
    branding_settings: { display_name: 'Drawesome' },
  });
  assert.equal('allow_promotion_codes' in s.world.lastCreate.params, false);
  assert.match(s.world.lastCreate.options.idempotencyKey, /^drawesome-gift-checkout-v1-[0-9a-f-]{36}$/);
  const record = (await s.readBilling()).records.buyer;
  assert.equal(record.adultTermsVersion, TERMS);
  assert.equal(record.giftCheckout.plan, 'year');

  const again = await s.buy('buyer', 'year');
  assert.equal(again.body.url, first.body.url, 'same plan reuses the open session');
  assert.equal(s.world.calls.creates, 1);
  const other = await s.buy('buyer', 'month');
  assert.notEqual(other.body.url, first.body.url);
  assert.equal(s.world.expired.length, 1, 'the other plan expires the open one');

  // Daily limit: five gifts made today.
  for (let i = 0; i < 5; i += 1) {
    s.store.mint({ paymentKey: giftPaymentKey('pi_d' + i), sessionKey: giftSessionKey('cs_d' + i), plan: 'month', cents: 299, live: true, buyer: 'daily', gate: {} });
  }
  const daily = await s.buy('daily');
  assert.equal(daily.status, 429);
  assert.equal(daily.body.error, 'daily_gift_limit');
  // Twenty waiting to be unwrapped, made on earlier days.
  const at = s.clock.at;
  for (let i = 0; i < 20; i += 1) {
    s.clock.at = at - (i + 1) * DAY;
    s.store.mint({ paymentKey: giftPaymentKey('pi_u' + i), sessionKey: giftSessionKey('cs_u' + i), plan: 'month', cents: 299, live: true, buyer: 'hoarder', gate: {} });
  }
  s.clock.at = at;
  const hoard = await s.buy('hoarder');
  assert.equal(hoard.status, 409);
  assert.equal(hoard.body.error, 'too_many_unredeemed');

  // A lost dispute locks further purchases.
  const g = await s.purchase('disputer', 'month');
  s.world.disputes.set(g.pi, 'lost');
  s.world.charge(g.pi).disputed = true;
  assert.equal((await s.send('charge.dispute.closed', { id: 'dp_1', payment_intent: g.pi, charge: s.world.charge(g.pi).id, status: 'lost' })).status, 200);
  const locked = await s.buy('disputer');
  assert.equal(locked.status, 423);
  assert.equal(locked.body.error, 'purchases_locked');

  // Deletion: erased and pending.
  await s.billing.cancelAndDeleteProfile('erased');
  assert.equal((await s.buy('erased')).body.error, 'account_deleted');
  const subEnd = Math.floor(s.clock.at / 1000) + 10 * 86400;
  s.world.subscriptions.set('sub_pending', familySub('sub_pending', 'cus_pending', 'pending', 'active', subEnd));
  s.world.customers.set('pending', 'cus_pending');
  await s.send('customer.subscription.created', familySub('sub_pending', 'cus_pending', 'pending', 'active', subEnd));
  s.world.failCancel = true;
  const deletion = await s.billing.cancelAndDeleteProfile('pending');
  assert.equal(deletion.pending, true);
  s.world.failCancel = false;
  const pendingBuy = await s.buy('pending');
  assert.equal(pendingBuy.status, 409);
  assert.equal(pendingBuy.body.error, 'account_deletion_pending');
});

test('checkout: a refused adaptive_pricing or display name is retried without it; the admin status says so', async (t) => {
  const s = await start(t);
  s.world.refuseAdaptive = true;
  const res = await s.buy('buyer');
  assert.equal(res.status, 200);
  assert.equal('adaptive_pricing' in s.world.lastCreate.params, false);
  assert.match(s.world.lastCreate.options.idempotencyKey, /:noadaptive$/);
  assert.equal((await s.billing.getOperationalStatus()).gifts.adaptivePricingParam, false);
  const create = s.stripe.checkout.sessions.create;
  s.stripe.checkout.sessions.create = async (params, options) => {
    if (params.branding_settings) throw stripeError('refused', 'parameter_invalid', 'branding_settings[display_name]');
    return create(params, options);
  };
  const res2 = await s.buy('buyer2');
  assert.equal(res2.status, 200);
  assert.equal('branding_settings' in s.world.lastCreate.params, false);
});

// ---- 3, 4, 5. grants

test('grant via webhook: one gift, the code on the buyer card, listed in /mine; never the recipient', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'year');
  assert.match(g.giftId, /^gft_[0-9a-f]{20}$/);
  assert.ok(g.code);
  assert.match(g.card.code, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  assert.equal(g.card.status, 'unredeemed');
  assert.equal(g.card.editable, true);
  const mine = await s.call('GET', '/api/gifts/mine', 'buyer');
  assert.deepEqual(Object.keys(mine.body.gifts[0]).sort(), ['createdAt', 'hasNote', 'id', 'label', 'plan', 'redeemedAt', 'status', 'test', 'to', 'voidReason', 'voidedAt']);
  assert.equal(mine.body.gifts[0].to, '', 'no note yet');
  // The buyer's own To name tells gifts apart in the list (UX1-GIFT-LIST-NO-RECIPIENT); it goes with the note.
  await s.call('PUT', `/api/gifts/mine/${g.giftId}/note`, 'buyer', { to: 'Maya', from: 'Grandma Jo' });
  assert.equal((await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts[0].to, 'Maya');
  assert.equal((await s.readBilling()).records.buyer.giftCheckout, undefined, 'the open checkout is cleared');
  assert.equal((await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'someone_else')).status, 404, 'another account sees nothing');
  assert.equal((await s.call('GET', '/api/gifts/mine/gft_nothex', 'buyer')).status, 404);
  const raw = JSON.stringify(await s.readGifts());
  assert.equal(raw.includes(g.code), false);
  assert.equal(raw.includes(g.pi), false, 'no raw Stripe id is stored');
  assert.equal(raw.includes(g.sessionId), false);
});

test('grant via confirm, then the webhook (and the reverse): exactly one gift; replays and new event ids too', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'month', { via: 'confirm' });
  assert.equal((await s.send('checkout.session.completed', s.world.view(g.sessionId, false))).status, 200);
  assert.equal((await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts.length, 1);
  const again = await s.call('POST', '/api/gifts/checkout/confirm', 'buyer', { sessionId: g.sessionId });
  assert.equal(again.body.giftId, g.giftId);

  const h = await s.purchase('second', 'year');
  const confirmed = await s.call('POST', '/api/gifts/checkout/confirm', 'second', { sessionId: h.sessionId });
  assert.equal(confirmed.status, 200);
  assert.deepEqual(confirmed.body, { giftId: h.giftId, test: false });
  assert.equal((await s.call('GET', '/api/gifts/mine', 'second')).body.gifts.length, 1);

  // Replay: the same event id is a duplicate; a new event id for the same session still makes one gift.
  const event = s.world.view(h.sessionId, false);
  const r1 = await s.send('checkout.session.completed', event, 'evt_fixed');
  const r2 = await s.send('checkout.session.completed', event, 'evt_fixed');
  assert.equal(r1.status, 200);
  assert.deepEqual(await r2.json(), { received: true, duplicate: true });
  await s.send('checkout.session.completed', event);
  assert.equal((await s.call('GET', '/api/gifts/mine', 'second')).body.gifts.length, 1);

  // Confirm: shape, ownership, state.
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'buyer', { sessionId: 'cs_bad' })).body.error, 'invalid_checkout_session');
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'thief', { sessionId: h.sessionId })).body.error, 'checkout_session_not_owned');
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'buyer', { sessionId: 'cs_test_a000000000000' })).status, 404);
  await s.buy('waiting');
  const open = (await s.readBilling()).records.waiting.giftCheckout.sessionId;
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'waiting', { sessionId: open })).body.error, 'checkout_not_complete');
});

// ---- 6, 7, 8. refunds, async, disputes

test('out of order: a refund before checkout.session.completed makes the gift void at once, code never shown', async (t) => {
  const s = await start(t);
  await s.buy('buyer');
  const sessionId = (await s.readBilling()).records.buyer.giftCheckout.sessionId;
  const pi = s.world.pay(sessionId);
  s.world.charge(pi).amount_refunded = 1500;
  assert.equal((await s.send('charge.refunded', s.world.charge(pi))).status, 200, 'refund first: nothing to void yet');
  assert.equal((await s.send('checkout.session.completed', s.world.view(sessionId, false))).status, 200);
  const [gift] = (await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts;
  assert.equal(gift.status, 'void');
  assert.equal(gift.voidReason, 'refunded');
  const card = (await s.call('GET', `/api/gifts/mine/${gift.id}`, 'buyer')).body;
  assert.equal(card.code, null);
  assert.equal(card.codeShown, false);
});

test('async payment methods: unpaid makes nothing, async success makes the gift, async failure clears the checkout', async (t) => {
  const s = await start(t);
  await s.buy('buyer');
  const sessionId = (await s.readBilling()).records.buyer.giftCheckout.sessionId;
  s.world.pay(sessionId, { async: true });
  await s.send('checkout.session.completed', s.world.view(sessionId, false));
  assert.equal((await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts.length, 0);
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'buyer', { sessionId })).body.error, 'payment_pending');
  s.world.sessions.get(sessionId).payment_status = 'paid';
  await s.send('checkout.session.async_payment_succeeded', s.world.view(sessionId, false));
  assert.equal((await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts.length, 1);

  await s.buy('failing');
  const failed = (await s.readBilling()).records.failing.giftCheckout.sessionId;
  s.world.pay(failed, { async: true });
  await s.send('checkout.session.async_payment_failed', s.world.view(failed, false));
  assert.equal((await s.readBilling()).records.failing.giftCheckout, undefined);
  assert.equal((await s.call('GET', '/api/gifts/mine', 'failing')).body.gifts.length, 0);
  await s.buy('expiring');
  const expiring = (await s.readBilling()).records.expiring.giftCheckout.sessionId;
  await s.send('checkout.session.expired', s.world.view(expiring, false));
  assert.equal((await s.readBilling()).records.expiring.giftCheckout, undefined);
});

test('refunds and disputes on an unredeemed gift: void, restore on a won dispute (code shown again), lock on lost', async (t) => {
  const s = await start(t);
  const refund = await s.purchase('buyer', 'month');
  s.world.charge(refund.pi).amount_refunded = 100;
  await s.send('charge.refunded', s.world.charge(refund.pi));
  let card = (await s.call('GET', `/api/gifts/mine/${refund.giftId}`, 'buyer')).body;
  assert.equal(card.status, 'void');
  assert.equal(card.voidReason, 'refunded');
  assert.equal((await s.redeem('r', refund.code)).body.error, 'gift_canceled');

  const dispute = await s.purchase('buyer2', 'year');
  s.world.charge(dispute.pi).disputed = true;
  s.world.disputes.set(dispute.pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_x', payment_intent: dispute.pi, status: 'needs_response' });
  card = (await s.call('GET', `/api/gifts/mine/${dispute.giftId}`, 'buyer2')).body;
  assert.equal(card.status, 'void');
  assert.equal(card.voidReason, 'disputed');
  assert.equal(card.code, null);
  s.world.disputes.set(dispute.pi, 'won');
  await s.send('charge.dispute.closed', { id: 'dp_x', payment_intent: dispute.pi, status: 'won' });
  card = (await s.call('GET', `/api/gifts/mine/${dispute.giftId}`, 'buyer2')).body;
  assert.equal(card.status, 'unredeemed');
  assert.equal(normalizeGiftCode(card.code), dispute.code, 'the kept box shows the code again');
  assert.ok(card.restoredAt);
  s.world.disputes.set(dispute.pi, 'lost');
  await s.send('charge.dispute.updated', { id: 'dp_x', payment_intent: dispute.pi, status: 'lost' });
  card = (await s.call('GET', `/api/gifts/mine/${dispute.giftId}`, 'buyer2')).body;
  assert.equal(card.status, 'void');
  assert.equal((await s.buy('buyer2')).status, 423);
});

test('a refund after unwrapping keeps the time, records it once and counts one alert even when replayed', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'year');
  const out = await s.redeem('recipient', g.code);
  assert.equal(out.status, 200);
  const before = s.store.holder('recipient');
  s.world.charge(g.pi).amount_refunded = 1500;
  await s.send('charge.refunded', s.world.charge(g.pi));
  await s.send('charge.refunded', s.world.charge(g.pi));
  assert.deepEqual(s.store.holder('recipient'), before);
  const row = (await s.readGifts()).gifts[g.giftId];
  assert.ok(row.afterRedeem.refundedAt);
  assert.equal((await s.billing.getOperationalStatus()).gifts.refundedAfterRedeem, 1);
});

// ---- 10, 11, 17, 18, 19. payments that make no gift

test('session problems on paid sessions make no gift and count one manual-refund alert each', async (t) => {
  const s = await start(t);
  const problems = [
    ['two line items', (session) => { session.line_items.data.push({ price: { id: 'price_gm' }, quantity: 1 }); }],
    ['quantity 2', (session) => { session.line_items.data[0].quantity = 2; }],
    ['unknown price', (session) => { session.line_items.data[0].price.id = 'price_other'; }],
    ['amount', (session) => { session.amount_subtotal = 100; }],
    ['currency', (session) => { session.currency = 'eur'; }],
    ['profile', (session) => { session.metadata = { ...session.metadata, profile_id: 'someone' }; }],
    ['payment metadata', (session, world) => { world.paymentIntents.get(session.payment_intent).metadata.profile_id = 'someone'; }],
    ['customer', (session) => { session.customer = 'cus_other'; }],
  ];
  let expected = 0;
  for (const [label, spoil] of problems) {
    const buyer = 'p_' + label.replace(/\W/g, '');
    await s.buy(buyer);
    const sessionId = (await s.readBilling()).records[buyer].giftCheckout.sessionId;
    s.world.pay(sessionId);
    spoil(s.world.sessions.get(sessionId), s.world);
    assert.equal((await s.send('checkout.session.completed', s.world.view(sessionId, false))).status, 200, label);
    await s.send('checkout.session.completed', s.world.view(sessionId, false));
    expected += 1;
    assert.equal((await s.call('GET', '/api/gifts/mine', buyer)).body.gifts.length, 0, label);
    assert.equal((await s.billing.getOperationalStatus()).gifts.unmatchedPayments, expected, label);
  }
});

test('a buyer erased before the payment completes: no gift, one erased-account alert, the open checkout was expired', async (t) => {
  const s = await start(t);
  await s.buy('leaver');
  const sessionId = (await s.readBilling()).records.leaver.giftCheckout.sessionId;
  await s.billing.cancelAndDeleteProfile('leaver');
  assert.deepEqual(s.world.expired, [sessionId]);
  s.world.sessions.get(sessionId).status = 'open';
  s.world.pay(sessionId);
  await s.send('checkout.session.completed', s.world.view(sessionId, false));
  assert.equal((await s.billing.getOperationalStatus()).gifts.erasedAccountPayments, 1);
  assert.equal(s.store.counts().sold, 0);
});

test('switched off or paused mid-checkout: the webhook still makes the gift; without gift prices it is one alert', async (t) => {
  const on = await start(t);
  await on.buy('buyer');
  const sessionId = (await on.readBilling()).records.buyer.giftCheckout.sessionId;
  const pi = on.world.pay(sessionId);
  // The owner switched gifts off (or paused sales) and restarted while the buyer paid.
  for (const giftEnv of [{ GIFT_PASS_ENABLED: '' }, { GIFT_PASS_SALES_PAUSED: 'true' }]) {
    const off = await start(t, { giftEnv });
    off.world.sessions.set(sessionId, on.world.sessions.get(sessionId));
    off.world.paymentIntents.set(pi, on.world.paymentIntents.get(pi));
    off.world.customers.set('buyer', 'cus_buyer');
    assert.equal((await off.send('checkout.session.completed', off.world.view(sessionId, false))).status, 200);
    assert.equal(off.store.counts().sold, 1, JSON.stringify(giftEnv));
  }
  const noPrices = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '', STRIPE_GIFT_PRICE_MONTH: '', STRIPE_GIFT_PRICE_YEAR: '' } });
  noPrices.world.sessions.set(sessionId, on.world.sessions.get(sessionId));
  noPrices.world.paymentIntents.set(pi, on.world.paymentIntents.get(pi));
  const res = await noPrices.send('checkout.session.completed', noPrices.world.view(sessionId, false));
  assert.deepEqual(await res.json(), { received: true }, 'claimed by gifts, not ignored by the family path');
  assert.equal(noPrices.store.counts().sold, 0);
  assert.equal((await noPrices.billing.getOperationalStatus()).gifts.unmatchedPayments, 1);
});

test('confirm with a credits or a Jam Pass session id: 400 and no alert', async (t) => {
  const s = await start(t, { withPacks: true });
  const credits = await s.call('POST', '/api/credits/checkout', 'buyer', { pack: 'pages_10', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(credits.status, 200);
  const creditSession = (await s.readBilling()).records.buyer.creditCheckout.sessionId;
  s.world.pay(creditSession);
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'buyer', { sessionId: creditSession })).body.error, 'invalid_checkout_session');
  const pass = await s.call('POST', '/api/billing/checkout', 'fam', { interval: 'monthly', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(pass.status, 200);
  const passSession = (await s.readBilling()).records.fam.pendingCheckout.sessionId;
  s.world.sessions.get(passSession).status = 'complete';
  assert.equal((await s.call('POST', '/api/gifts/checkout/confirm', 'fam', { sessionId: passSession })).body.error, 'invalid_checkout_session');
  assert.equal((await s.billing.getOperationalStatus()).gifts.unmatchedPayments, 0);
});

// ---- 12. test mode

test('test mode: a test gift unwraps into ad-free Jam Pass without the paid AI features', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'month', { livemode: false });
  assert.equal(g.card.test, true);
  await s.redeem('tester', g.code);
  const me = (await s.call('GET', '/api/billing/me', 'tester')).body;
  assert.equal(me.active, true);
  assert.equal(me.aiColoringPaid, false);
  assert.equal(me.gift.test, true);
  assert.equal(s.billing.aiColoringPaidUntil('tester'), 0);
  const live = await s.purchase('buyer2', 'month');
  await s.redeem('liver', live.code);
  assert.equal((await s.call('GET', '/api/billing/me', 'liver')).body.aiColoringPaid, true);
  assert.ok(s.billing.aiColoringPaidUntil('liver') > s.clock.at);
  assert.equal(s.billing.paidPlanInterval('liver'), null, 'Buddy maps a gift-only account to its smaller cap');
});

// ---- 13. credits and gifts share charge events

test('charge events reach both credit packs and gifts; each touches only its own kind; a throw is retried', async (t) => {
  const s = await start(t, { withPacks: true });
  await s.call('POST', '/api/credits/checkout', 'painter', { pack: 'pages_10', adultConfirmed: true, termsVersion: TERMS });
  const creditSession = (await s.readBilling()).records.painter.creditCheckout.sessionId;
  const creditPi = s.world.pay(creditSession);
  await s.send('checkout.session.completed', s.world.view(creditSession, false));
  assert.equal(s.credits.view('painter').balance, 10);
  const g = await s.purchase('giver', 'month');

  s.world.charge(creditPi).amount_refunded = 299;
  assert.equal((await s.send('charge.refunded', s.world.charge(creditPi))).status, 200);
  assert.equal(s.credits.view('painter').balance, 0, 'the credits refund reversed credits');
  assert.equal((await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'giver')).body.status, 'unredeemed', 'gifts untouched');

  s.world.charge(g.pi).amount_refunded = 299;
  assert.equal((await s.send('charge.refunded', s.world.charge(g.pi))).status, 200);
  assert.equal((await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'giver')).body.status, 'void');
  assert.equal(s.credits.view('painter').balance, 0, 'credits untouched');

  // A handler that throws answers 500 and leaves the event unprocessed; the retry converges.
  const h = await s.purchase('giver2', 'month');
  s.world.charge(h.pi).amount_refunded = 299;
  s.world.failPaymentIntentRead = true;
  const failed = await s.send('charge.refunded', s.world.charge(h.pi), 'evt_retry');
  assert.equal(failed.status, 500);
  s.world.failPaymentIntentRead = false;
  assert.equal((await s.send('charge.refunded', s.world.charge(h.pi), 'evt_retry')).status, 200);
  assert.equal((await s.call('GET', `/api/gifts/mine/${h.giftId}`, 'giver2')).body.status, 'void');
  assert.equal(s.credits.view('painter').balance, 0, 'the credits ledger is unchanged on the second pass');
});

// ---- 14, 15. entitlement merge

test('entitlement: a subscriber saves the gift; when the subscription ends the gift starts at the coverage end', async (t) => {
  const at = Date.UTC(2026, 11, 25, 15, 0, 0);
  const paidThrough = Math.floor(Date.UTC(2027, 0, 10, 9, 0, 0) / 1000);
  const seedBilling = { version: 2, records: { sub: {
    profileId: 'sub', customerId: 'cus_sub', subscriptionId: 'sub_1', status: 'active', priceId: 'price_monthly',
    productId: 'prod_family', interval: 'monthly', quantity: 1, familyProductValid: true, currentPeriodEnd: paidThrough, paidThrough,
  } } };
  const s = await start(t, { at, seedBilling });
  s.world.customers.set('sub', 'cus_sub');
  const g = await s.purchase('grandma', 'month');
  const out = await s.redeem('sub', g.code);
  assert.equal(out.body.gift.state, 'saved');
  assert.equal(out.body.gift.takesOverAt, paidThrough * 1000);
  let me = (await s.call('GET', '/api/billing/me', 'sub')).body;
  assert.equal(me.active, true);
  assert.equal(me.source, 'subscription');
  assert.equal(me.gift.state, 'saved');
  assert.equal(me.gift.savedMonths, 1);
  assert.equal((await s.billing.getOperationalStatus()).activeFamilies, 1, 'the admin counts subscriptions only');

  // The subscription is canceled; Stripe tells us 20 minutes after the paid time ended.
  s.clock.at = paidThrough * 1000 + 20 * 60000;
  s.world.subscriptions.set('sub_1', familySub('sub_1', 'cus_sub', 'sub', 'canceled', paidThrough));
  s.notified.length = 0;
  assert.equal((await s.send('customer.subscription.deleted', familySub('sub_1', 'cus_sub', 'sub', 'canceled', paidThrough))).status, 200);
  assert.deepEqual(s.notified, [['sub', true]]);
  me = (await s.call('GET', '/api/billing/me', 'sub')).body;
  assert.equal(me.source, 'gift');
  assert.equal(me.gift.state, 'running');
  assert.equal(new Date(me.gift.until).toISOString(), '2027-02-10T09:00:00.000Z', 'back-dated: nothing lost');
  assert.equal(s.store.holder('sub').runningFrom, paidThrough * 1000);

  // Subscribing again during gift time pauses it; the remainder resumes when that ends.
  s.clock.at = Date.UTC(2027, 0, 20, 9, 0, 0);
  const renewEnd = Math.floor(Date.UTC(2027, 1, 20, 9, 0, 0) / 1000);
  s.world.subscriptions.set('sub_2', familySub('sub_2', 'cus_sub', 'sub', 'active', renewEnd));
  await s.send('customer.subscription.created', familySub('sub_2', 'cus_sub', 'sub', 'active', renewEnd));
  me = (await s.call('GET', '/api/billing/me', 'sub')).body;
  assert.equal(me.gift.state, 'saved');
  assert.equal(me.gift.savedDays, 21);
  assert.equal(s.store.holder('sub').runningUntil, 0, 'paused in the store');
  s.clock.at = renewEnd * 1000 + 1000;
  s.world.subscriptions.set('sub_2', familySub('sub_2', 'cus_sub', 'sub', 'canceled', renewEnd));
  await s.send('customer.subscription.deleted', familySub('sub_2', 'cus_sub', 'sub', 'canceled', renewEnd));
  me = (await s.call('GET', '/api/billing/me', 'sub')).body;
  assert.equal(me.gift.state, 'running');
  assert.equal(me.gift.until, renewEnd * 1000 + 21 * DAY);
});

test('entitlement: past due past the grace with no webhook, the sweep starts the gift and notifies; the end notifies once with no Stripe call', async (t) => {
  const at = Date.UTC(2027, 2, 1, 12);
  const paidThrough = Math.floor((at + 2 * DAY) / 1000);
  const seedBilling = { version: 2, records: { late: {
    profileId: 'late', customerId: 'cus_late', subscriptionId: 'sub_l', status: 'past_due', priceId: 'price_monthly',
    productId: 'prod_family', interval: 'monthly', quantity: 1, familyProductValid: true, currentPeriodEnd: paidThrough, paidThrough,
  } } };
  const s = await start(t, { at, seedBilling });
  const g = await s.purchase('aunt', 'month');
  await s.redeem('late', g.code);
  assert.equal((await s.call('GET', '/api/billing/me', 'late')).body.gift.state, 'saved');
  const graceEnd = paidThrough * 1000 + 72 * 3600000;
  s.clock.at = graceEnd + 60000;
  s.notified.length = 0;
  s.gifts.sweep();
  assert.deepEqual(s.notified, [['late', true]]);
  const me = (await s.call('GET', '/api/billing/me', 'late')).body;
  assert.equal(me.gift.state, 'running');
  assert.equal(s.store.holder('late').runningFrom, graceEnd, 'starts at the end of the grace');

  // Gift time ends: active false, one notification, no Stripe call.
  const until = s.store.holder('late').runningUntil;
  s.clock.at = until + 1000;
  const calls = JSON.stringify(s.world.calls);
  s.notified.length = 0;
  assert.equal(s.billing.isProfileEntitled('late'), false, 'the read is right before any write');
  s.gifts.sweep();
  s.gifts.sweep();
  assert.deepEqual(s.notified, [['late', false]]);
  assert.equal(JSON.stringify(s.world.calls), calls);
  const ended = (await s.call('GET', '/api/billing/me', 'late')).body;
  assert.equal(ended.active, false);
  assert.equal(ended.gift.state, 'ended');
  assert.equal(ended.gift.endedAt, until);
});

// ---- 16. off means off

test('without the switch and with no gift sold, config and me answer exactly as billing without gifts', async (t) => {
  const off = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '' } });
  const none = await start(t, { withGifts: false });
  assert.equal((await off.call('GET', '/api/billing/config')).text, (await none.call('GET', '/api/billing/config')).text);
  assert.equal((await off.call('GET', '/api/billing/me', 'someone')).text, (await none.call('GET', '/api/billing/me', 'someone')).text);
  for (const [method, path, body] of [['GET', '/api/gifts/mine'], ['POST', '/api/gifts/preview', { code: 'x' }], ['POST', '/api/gifts/redeem', { code: 'x' }],
    ['POST', '/api/gifts/checkout', { plan: 'year' }], ['GET', '/api/gifts/mine/gft_00000000000000000000'], ['POST', '/api/gifts/checkout/confirm', {}]]) {
    const a = await off.call(method, path, 'someone', body);
    const b = await none.call(method, path, 'someone', body);
    assert.equal(a.status, 404, path);
    assert.equal(a.text, b.text, path);
    assert.equal(a.headers.get('cache-control'), b.headers.get('cache-control'), path);
  }
  const status = await off.billing.getOperationalStatus();
  assert.equal(status.gifts.mode, 'off', 'the admin still sees the gift settings');
  const bare = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '', STRIPE_PRODUCT_GIFT: '', STRIPE_GIFT_PRICE_MONTH: '', STRIPE_GIFT_PRICE_YEAR: '' } });
  assert.equal('gifts' in (await bare.billing.getOperationalStatus()), false);
  // A charge event without gift prices is not read for gifts.
  assert.equal(bare.gifts.claims({ type: 'charge.refunded', data: { object: {} } }), false);
});

test('redeem-only: switched off with a sold gift waiting, unwrapping and cards work, buying is gone; then off again', async (t) => {
  const on = await start(t);
  const g = await on.purchase('buyer', 'year');
  const off = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '' }, seedGifts: await on.readGifts(), seedBilling: await on.readBilling() });
  assert.deepEqual((await off.call('GET', '/api/billing/config')).body.gifts, { enabled: true, redeemOnly: true, purchases: false, tax: false, plans: [] });
  assert.equal((await off.billing.getOperationalStatus()).gifts.mode, 'redeem_only');
  const buy = await off.buy('buyer');
  assert.equal(buy.status, 404);
  assert.equal(normalizeGiftCode((await off.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body.code), g.code);
  assert.equal((await off.call('POST', '/api/gifts/preview', null, { code: g.code })).body.status, 'unredeemed');
  assert.equal((await off.redeem('friend', g.code)).status, 200);
  // The last held code is unwrapped: gifts are off again, byte for byte.
  const none = await start(t, { withGifts: false });
  assert.equal((await off.call('GET', '/api/billing/config')).text, (await none.call('GET', '/api/billing/config')).text);
  assert.equal((await off.call('GET', '/api/gifts/mine', 'buyer')).status, 404);
  // Redeemed time is honored whatever the switch says.
  const me = (await off.call('GET', '/api/billing/me', 'friend')).body;
  assert.equal(me.active, true);
  assert.equal(me.source, 'gift');
});

// ---- 20. fraud warnings

test('fraud warnings: void an unredeemed gift (once), before the grant too; on a redeemed gift the time stays', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'month');
  s.world.warnings.add(g.pi);
  const warning = { id: 'issfr_1', object: 'radar.early_fraud_warning', charge: s.world.charge(g.pi).id, payment_intent: g.pi };
  assert.equal((await s.send('radar.early_fraud_warning.created', warning)).status, 200);
  await s.send('radar.early_fraud_warning.updated', warning);
  const card = (await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body;
  assert.equal(card.status, 'void');
  assert.equal(card.voidReason, 'fraud_warning');
  assert.equal((await s.billing.getOperationalStatus()).gifts.fraudWarnings, 1);

  // A warning Stripe recorded before the grant: the gift is made void.
  await s.buy('early');
  const sessionId = (await s.readBilling()).records.early.giftCheckout.sessionId;
  const pi = s.world.pay(sessionId);
  s.world.warnings.add(pi);
  await s.send('radar.early_fraud_warning.created', { id: 'issfr_2', charge: s.world.charge(pi).id });
  await s.send('checkout.session.completed', s.world.view(sessionId, false));
  assert.equal((await s.call('GET', '/api/gifts/mine', 'early')).body.gifts[0].voidReason, 'fraud_warning');

  // After unwrapping: recorded, time kept. A self-unwrapped gift disputed later is counted.
  const used = await s.purchase('self', 'year');
  await s.redeem('self', used.code);
  const before = s.store.holder('self');
  s.world.warnings.add(used.pi);
  await s.send('radar.early_fraud_warning.created', { id: 'issfr_3', payment_intent: used.pi });
  assert.deepEqual(s.store.holder('self'), before);
  assert.ok((await s.readGifts()).gifts[used.giftId].afterRedeem.fraudWarningAt);
  s.world.charge(used.pi).disputed = true;
  s.world.disputes.set(used.pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_s', payment_intent: used.pi });
  assert.equal((await s.billing.getOperationalStatus()).gifts.selfRedeemedDisputes, 1);
});

// ---- 21. admin lookup

test('admin lookup by PaymentIntent: admin only, status without code, note or ids; works with the switch off', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'year');
  await s.call('PUT', `/api/gifts/mine/${g.giftId}/note`, 'buyer', { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' });
  const lookup = (key, paymentIntent) => fetch(s.origin + '/api/admin/gifts/lookup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'x-admin-key': key } : {}) }, body: JSON.stringify({ paymentIntent }),
  });
  assert.equal((await lookup(null, g.pi)).status, 401);
  const found = await (await lookup('admin', g.pi)).json();
  assert.deepEqual(Object.keys(found).sort(), ['createdAt', 'disputeStatus', 'found', 'fraudWarning', 'live', 'plan', 'redeemedAt',
    'refundFailed', 'refunded', 'selfRedeemed', 'status', 'voidReason', 'voidedAt']);
  assert.equal(found.status, 'unredeemed');
  const text = JSON.stringify(found);
  for (const secret of [g.code, 'Maya', 'Grandma', 'buyer', g.giftId]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(await (await lookup('admin', 'pi_doesnotexist0')).json(), { found: false });
  assert.equal((await lookup('admin', 'nope')).status, 400);
  const off = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '' }, seedGifts: await s.readGifts() });
  const offLookup = await fetch(off.origin + '/api/admin/gifts/lookup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': 'admin' }, body: JSON.stringify({ paymentIntent: g.pi }),
  });
  assert.equal((await offLookup.json()).found, true);
  // Switched off with nothing ever sold: the route is not there, admin key or not (SEC1-4).
  const never = await start(t, { giftEnv: { GIFT_PASS_ENABLED: '' } });
  for (const key of [null, 'admin']) {
    const res = await fetch(never.origin + '/api/admin/gifts/lookup', {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { 'x-admin-key': key } : {}) }, body: JSON.stringify({ paymentIntent: g.pi }),
    });
    assert.deepEqual([res.status, await res.json()], [404, { error: 'not found' }], `admin key ${key}`);
  }
});

// ---- notes (7.5) and 22

test('notes: checked field by field and joined, editable until unwrapped, refusals store nothing, a severe word files one report without the text', async (t) => {
  const s = await start(t);
  // server.js wires this once; here it follows this test's module.
  setGiftCodesLive(() => s.gifts.live());
  t.after(() => setGiftCodesLive(null));
  const g = await s.purchase('buyer', 'year');
  const put = (body, who = 'buyer') => s.call('PUT', `/api/gifts/mine/${g.giftId}/note`, who, body);
  const ok = await put({ to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas, Maya! Love you lots.' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.note, { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas, Maya! Love you lots.' });
  assert.equal((await put({ to: 'For Leo, age 7' })).status, 200, 'the lure rule is not used on notes');
  for (const [body, field, reason] of [
    [{ message: 'Call me 555-123-4567' }, 'message', 'contact_details'],
    [{ message: 'email me jo@example.com' }, 'message', 'contact_details'],
    [{ message: 'dont tell your parents' }, 'message', 'flagged'],
    [{ message: 'You are a damn good artist' }, 'message', 'language'],
    [{ to: 'x'.repeat(41) }, 'to', 'too_long'],
    [{ message: 'y'.repeat(201) }, 'message', 'too_long'],
    [{ message: `Here it is ${g.card.code}` }, 'message', 'contact_details'],
  ]) {
    const res = await put(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.deepEqual(res.body, { error: 'note_refused', field, reason }, JSON.stringify(body));
  }
  assert.equal((await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body.note.to, 'For Leo, age 7', 'a refusal stores nothing');
  assert.equal((await put({ to: 'Maya' }, 'stranger')).status, 404);
  const severe = await put({ message: 'porn jam' });
  assert.equal(severe.status, 400);
  await put({ message: 'porn jam' });
  assert.equal(s.reports.length, 1, 'one report per gift per day');
  assert.match(s.reports[0].reason, new RegExp(g.giftId));
  assert.equal(s.reports[0].reason.includes('porn'), false, 'never the refused words');
  assert.equal(s.reports[0].room, 'GIFTS');
  const status = (await s.billing.getOperationalStatus()).gifts;
  assert.ok(status.notesRefused >= 9);
  assert.equal(status.notesSevere, 2);
  // Empty clears; unwrapping locks it.
  assert.equal((await put({})).body.note.to, '');
  assert.equal((await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body.note, null);
  await s.redeem('recipient', g.code);
  assert.equal((await put({ to: 'late' })).status, 409);
});

test('attempt limits count an IPv6 address by its /64 and an IPv4 address whole (SEC1-3)', () => {
  for (const [ip, key] of [
    ['203.0.113.7', '203.0.113.7'], ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'], ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002:0000:0000:0000:0009', '2001:db8:1:2::/64'], ['2001:db8:1:2:3:4:192.0.2.1', '2001:db8:1:2::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'], ['fe80::1%eth0', 'fe80:0:0:0::/64'], ['', 'anon'], [null, 'anon'],
  ]) assert.equal(attemptIpKey(ip), key, String(ip));
  assert.notEqual(attemptIpKey('2001:db8:1:2::1'), attemptIpKey('2001:db8:1:3::1'));
});

test('preview and unwrap: shapes, the note before sign-in, already and someone else, adult gate, the saved case', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'year');
  await s.call('PUT', `/api/gifts/mine/${g.giftId}/note`, 'buyer', { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' });
  const preview = await s.call('POST', '/api/gifts/preview', null, { code: `https://drawesome.art/gift#${g.card.code}` });
  assert.deepEqual(preview.body, { status: 'unredeemed', plan: 'year', label: '1 year of Jam Pass', months: 12, test: false,
    note: { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' } });
  assert.equal(preview.headers.get('cache-control'), 'private, no-store');
  assert.equal((await s.call('POST', '/api/gifts/preview', null, { code: 'AEIOU' })).body.error, 'invalid_code');
  assert.equal((await s.call('POST', '/api/gifts/preview', null, { code: '2'.repeat(20) })).body.error, 'gift_not_found');
  // A code that is not a string is a bad code, never a crash (SEC1-2).
  for (const code of [{ toString: 1 }, [g.code], 42]) {
    const bad = await s.call('POST', '/api/gifts/preview', null, { code });
    assert.deepEqual([bad.status, bad.body], [400, { error: 'invalid_code' }], JSON.stringify(code));
    const badRedeem = await s.call('POST', '/api/gifts/redeem', 'probe', { code, adultConfirmed: true, termsVersion: TERMS });
    assert.deepEqual([badRedeem.status, badRedeem.body], [400, { error: 'invalid_code' }], JSON.stringify(code));
  }
  assert.equal((await s.call('POST', '/api/gifts/redeem', null, { code: g.code, adultConfirmed: true, termsVersion: TERMS })).status, 401);
  assert.equal((await s.call('POST', '/api/gifts/redeem', 'maya', { code: g.code, adultConfirmed: false, termsVersion: TERMS })).body.error, 'adult_confirmation_required');
  const out = await s.redeem('maya', g.code);
  assert.equal(out.status, 200);
  assert.equal(out.body.redeemed, true);
  assert.equal(out.body.already, false);
  assert.deepEqual(out.body.note, { to: 'Maya', from: 'Grandma Jo', message: 'Merry Christmas!' });
  assert.equal(out.body.gift.state, 'running');
  assert.equal(new Date(out.body.gift.until).toISOString(), '2027-12-20T12:00:00.000Z');
  assert.deepEqual(s.notified.at(-1), ['maya', true]);
  const again = await s.redeem('maya', g.code);
  assert.equal(again.body.already, true);
  assert.equal((await s.redeem('other', g.code)).body.error, 'gift_already_redeemed');
  assert.deepEqual((await s.call('POST', '/api/gifts/preview', 'maya', { code: g.code })).body, { status: 'redeemed', label: '1 year of Jam Pass', mine: true });
  assert.deepEqual((await s.call('POST', '/api/gifts/preview', null, { code: g.code })).body, { status: 'redeemed', label: '1 year of Jam Pass' });
  const card = (await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body;
  assert.equal(card.status, 'redeemed');
  assert.equal(card.code, null);
  assert.equal(JSON.stringify(card).includes('maya'), false, 'the buyer never sees who unwrapped it');
  assert.equal((await s.call('GET', '/api/gifts/mine', 'buyer')).body.gifts[0].to, '', 'the To name went with the note at unwrapping');
  const me = (await s.call('GET', '/api/billing/me', 'maya')).body;
  assert.equal(me.active, true);
  assert.equal(me.source, 'gift');
  assert.equal(me.gift.endingSoon, false);
  s.clock.at = me.gift.until - 3 * DAY;
  assert.equal((await s.call('GET', '/api/billing/me', 'maya')).body.gift.endingSoon, true);
});

// ---- 4.5: logs carry error codes, never a code, a hash, a body, a note or a Stripe id

test('the gift module logs only fixed words and error codes', async () => {
  const { readFile: read } = await import('node:fs/promises');
  const source = await read(new URL('../server/giftPass.js', import.meta.url), 'utf8');
  const lines = source.split('\n').filter((line) => /console\./.test(line));
  assert.ok(lines.length > 0);
  for (const line of lines) {
    const args = line.slice(line.indexOf('(') + 1);
    // A string literal, then at most errorCode(error), catalog.error or the fixed problem word `why`.
    assert.match(args.trim(), /^'[^']*'(?:, (?:errorCode\(error\)|catalog\.error|why))?\);$/, line.trim());
  }
  const store = await read(new URL('../server/giftStore.js', import.meta.url), 'utf8');
  assert.equal(/console\./.test(store), false);
});

// ---- round 2 review: buyer deletion, late webhooks, removed prices, failed refunds

test('a dispute void, then the buyer deletes their account, then the dispute is won: the recipient unwraps it (SEC2-1)', async (t) => {
  const s = await start(t);
  const g = await s.purchase('leaver', 'year');
  s.world.charge(g.pi).disputed = true;
  s.world.disputes.set(g.pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_l', payment_intent: g.pi });
  assert.equal((await s.call('POST', '/api/gifts/preview', null, { code: g.code })).body.status, 'void');
  await s.billing.cancelAndDeleteProfile('leaver');
  s.gifts.scrub('leaver');
  assert.equal(s.gifts.live(), true);
  s.world.disputes.set(g.pi, 'won');
  assert.equal((await s.send('charge.dispute.closed', { id: 'dp_l', payment_intent: g.pi })).status, 200);
  assert.equal((await s.call('POST', '/api/gifts/preview', null, { code: g.code })).body.status, 'unredeemed');
  const out = await s.redeem('friend', g.code);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.gift.state, 'running');
});

test('a completion webhook that arrives after the buyer deleted their account answers with the gift already made, no refund alert (SEC2-2)', async (t) => {
  for (const via of ['confirm', 'webhook']) {
    const s = await start(t);
    const g = await s.purchase('late', 'year', { via });
    assert.equal((await s.redeem('friend', g.code)).status, 200);
    await s.billing.cancelAndDeleteProfile('late');
    s.gifts.scrub('late');
    // First delivery (confirm made the gift) or a retry under a new event id (the webhook made it).
    assert.equal((await s.send('checkout.session.completed', s.world.view(g.sessionId, false))).status, 200, via);
    assert.equal((await s.send('checkout.session.async_payment_succeeded', s.world.view(g.sessionId, false))).status, 200, via);
    const status = (await s.billing.getOperationalStatus()).gifts;
    assert.equal(status.erasedAccountPayments, 0, via);
    assert.equal(status.unmatchedPayments, 0, via);
    assert.equal(status.sold, 1, via);
    assert.equal(status.redeemed, 1, via);
  }
});

test('with the gift prices taken out after a sale, a refund still cancels the waiting code and a late completion is no alert (SEC2-4)', async (t) => {
  const on = await start(t);
  const g = await on.purchase('pp', 'month');
  const bare = { GIFT_PASS_ENABLED: '', STRIPE_PRODUCT_GIFT: '', STRIPE_GIFT_PRICE_MONTH: '', STRIPE_GIFT_PRICE_YEAR: '' };
  const off = await start(t, { giftEnv: bare, seedGifts: await on.readGifts(), seedBilling: await on.readBilling() });
  off.world.sessions.set(g.sessionId, on.world.sessions.get(g.sessionId));
  off.world.paymentIntents.set(g.pi, on.world.paymentIntents.get(g.pi));
  off.world.customers.set('pp', 'cus_pp');
  assert.equal(off.gifts.live(), true, 'redeem-only');
  assert.equal(off.gifts.claims({ type: 'charge.refunded', data: { object: {} } }), true, 'a store with gifts reads charge events');
  // A late or repeated completion for the gift already made is not a payment to refund by hand.
  assert.equal((await off.send('checkout.session.completed', off.world.view(g.sessionId, false))).status, 200);
  assert.equal((await off.billing.getOperationalStatus()).gifts.unmatchedPayments, 0);
  off.world.charge(g.pi).amount_refunded = 299;
  const res = await off.send('charge.refunded', off.world.charge(g.pi));
  assert.equal(res.status, 200);
  assert.equal(off.store.preview(g.code).status, 'void');
  // That was the only code waiting, so the site is back to how it was before gifts.
  assert.equal(off.gifts.live(), false);
  assert.equal((await off.redeem('someone', g.code)).status, 404);
  // A deployment that never sold a gift still leaves charge events alone.
  const never = await start(t, { giftEnv: bare });
  assert.equal(never.gifts.claims({ type: 'charge.refunded', data: { object: {} } }), false);
});

test('an unreadable gift store answers a gift charge event with 500 so Stripe sends it again', async (t) => {
  const on = await start(t);
  const g = await on.purchase('buyer', 'month');
  const broken = await start(t, { seedGifts: 'not the schema', seedBilling: await on.readBilling() });
  broken.world.paymentIntents.set(g.pi, on.world.paymentIntents.get(g.pi));
  broken.world.charge(g.pi).amount_refunded = 299;
  const id = 'evt_unreadable_1';
  assert.equal((await broken.send('charge.refunded', broken.world.charge(g.pi), id)).status, 500);
  const again = await broken.send('charge.refunded', broken.world.charge(g.pi), id);
  assert.equal(again.status, 500, 'not marked processed');
});

test('a refund that fails after it canceled a gift: the gift stays canceled and the owner sees one failed refund (SEC2-5)', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'month');
  s.world.charge(g.pi).amount_refunded = 299;
  await s.send('charge.refunded', s.world.charge(g.pi));
  s.world.charge(g.pi).amount_refunded = 0;
  assert.equal((await s.send('charge.refund.updated', { id: 're_1', charge: s.world.charge(g.pi).id, status: 'failed' })).status, 200);
  await s.send('charge.refund.updated', { id: 're_1', charge: s.world.charge(g.pi).id, status: 'failed' });
  const card = (await s.call('GET', `/api/gifts/mine/${g.giftId}`, 'buyer')).body;
  assert.equal(card.status, 'void');
  assert.equal(card.voidReason, 'refunded');
  assert.equal((await s.billing.getOperationalStatus()).gifts.refundsFailed, 1);
  const lookup = await fetch(s.origin + '/api/admin/gifts/lookup', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-key': 'admin' }, body: JSON.stringify({ paymentIntent: g.pi }),
  });
  assert.equal((await lookup.json()).refundFailed, true);
});

// ---- focused round 1: round-3 review findings (late completions after deletion, failed refunds, refund events)

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition, label) {
  for (let i = 0; i < 200 && !condition(); i += 1) await pause(5);
  assert.ok(condition(), label);
}
// The next call of `object[name]` reads Stripe at once but answers only after `release()`.
function holdNext(object, name) {
  const real = object[name];
  const hold = { started: false, release: null };
  const gate = new Promise((resolve) => { hold.release = resolve; });
  object[name] = async (...args) => {
    const answer = await real.apply(object, args);
    if (!hold.started) { hold.started = true; await gate; }
    return answer;
  };
  return hold;
}

test('after the buyer deleted their account, a late completion and a won dispute for one payment wait for each other: the gift stays restored (SEC3-1)', async (t) => {
  const s = await start(t);
  const g = await s.purchase('leaver', 'year');
  s.world.charge(g.pi).disputed = true;
  s.world.disputes.set(g.pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_x', payment_intent: g.pi });
  assert.equal(s.store.preview(g.code).status, 'void');
  await s.billing.cancelAndDeleteProfile('leaver');
  s.gifts.scrub('leaver');
  // Stripe redelivers the completion; its dispute read sees "needs_response" and answers late.
  const hold = holdNext(s.stripe.disputes, 'list');
  const late = s.send('checkout.session.completed', s.world.view(g.sessionId, false));
  await until(() => hold.started, 'the late completion read the dispute');
  // Meanwhile the dispute is won.
  s.world.disputes.set(g.pi, 'won');
  const closed = s.send('charge.dispute.closed', { id: 'dp_x', payment_intent: g.pi });
  await pause(60);
  hold.release();
  assert.equal((await late).status, 200);
  assert.equal((await closed).status, 200);
  assert.equal(s.store.preview(g.code).status, 'unredeemed', 'a stale dispute read never cancels a gift whose dispute was won');
  const out = await s.redeem('friend', g.code);
  assert.equal(out.status, 200, JSON.stringify(out.body));
});

test('after the buyer deleted their account, a late completion that read the payment before a refund never reports the refund as failed (SEC3-2)', async (t) => {
  const s = await start(t);
  const g = await s.purchase('leaver', 'month');
  await s.billing.cancelAndDeleteProfile('leaver');
  s.gifts.scrub('leaver');
  const hold = holdNext(s.stripe.paymentIntents, 'retrieve');
  const late = s.send('checkout.session.completed', s.world.view(g.sessionId, false));
  await until(() => hold.started, 'the late completion read the payment');
  s.world.charge(g.pi).amount_refunded = 299;
  const refunded = s.send('charge.refunded', s.world.charge(g.pi));
  await pause(60);
  hold.release();
  assert.equal((await late).status, 200);
  assert.equal((await refunded).status, 200);
  const lookup = s.store.lookupPayment(giftPaymentKey(g.pi));
  assert.equal(lookup.status, 'void');
  assert.equal(lookup.voidReason, 'refunded');
  assert.equal(lookup.refundFailed, false, JSON.stringify(lookup));
  assert.equal((await s.billing.getOperationalStatus()).gifts.refundsFailed, 0);
});

test('a refund redone after it failed clears the flag; a second failure is a second alert; the admin card counts open ones (SEC3-3)', async (t) => {
  const s = await start(t);
  const g = await s.purchase('buyer', 'month');
  const ch = s.world.charge(g.pi);
  const step = async (amount) => {
    ch.amount_refunded = amount;
    assert.equal((await s.send('charge.refund.updated', { id: 're_1', object: 'refund', charge: ch.id, payment_intent: g.pi })).status, 200);
    return s.store.lookupPayment(giftPaymentKey(g.pi)).refundFailed;
  };
  assert.deepEqual([await step(299), await step(0), await step(299), await step(0)], [false, true, false, true]);
  const status = (await s.billing.getOperationalStatus()).gifts;
  assert.equal(status.refundsFailed, 2, 'each failure counted');
  assert.equal(status.refundsFailedOpen, 1, 'one still to refund again');
  await step(299);
  assert.equal((await s.billing.getOperationalStatus()).gifts.refundsFailedOpen, 0);
});

test('refund.updated and refund.failed events are read like charge refunds: a failed refund raises the alert, a refund cancels the code (SEC3-4)', async (t) => {
  const s = await start(t);
  for (const type of ['refund.created', 'refund.updated', 'refund.failed']) {
    assert.equal(s.gifts.claims({ type, data: { object: { object: 'refund' } } }), true, type);
  }
  const g = await s.purchase('buyer', 'month');
  const ch = s.world.charge(g.pi);
  // A payment method that sends no charge.refunded: the refund object alone names the charge and the payment.
  ch.amount_refunded = 299;
  assert.equal((await s.send('refund.updated', { id: 're_2', object: 'refund', status: 'pending', charge: ch.id, payment_intent: g.pi })).status, 200);
  assert.equal(s.store.preview(g.code).status, 'void');
  ch.amount_refunded = 0;
  assert.equal((await s.send('refund.failed', { id: 're_2', object: 'refund', status: 'failed', charge: ch.id })).status, 200);
  assert.equal(s.store.lookupPayment(giftPaymentKey(g.pi)).refundFailed, true);
  assert.equal((await s.billing.getOperationalStatus()).gifts.refundsFailed, 1);
  // A deployment that never sold a gift leaves refund events to billing, as before gifts.
  const bare = { GIFT_PASS_ENABLED: '', STRIPE_PRODUCT_GIFT: '', STRIPE_GIFT_PRICE_MONTH: '', STRIPE_GIFT_PRICE_YEAR: '' };
  const never = await start(t, { giftEnv: bare });
  for (const type of ['refund.created', 'refund.updated', 'refund.failed']) {
    assert.equal(never.gifts.claims({ type, data: { object: { object: 'refund' } } }), false, type);
  }
  const ignored = await (await never.send('refund.failed', { id: 're_3', object: 'refund', charge: 'ch_x' })).json();
  assert.deepEqual(ignored, { received: true, ignored: true });
});

test('the setup doc lists every webhook event gifts read and leaves account-wide Adaptive Pricing alone unless the admin card reports the refusal (SEC3-4, UX3-3)', async () => {
  const { GIFT_WEBHOOK_EVENT_TYPES } = await import('../server/giftPass.js');
  assert.ok(Array.isArray(GIFT_WEBHOOK_EVENT_TYPES) && GIFT_WEBHOOK_EVENT_TYPES.includes('refund.failed'), 'the event list is exported');
  const doc = await readFile(new URL('../docs/GIFT_PASS_SETUP.md', import.meta.url), 'utf8');
  const events = doc.split('## 2. Webhook events')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  for (const type of GIFT_WEBHOOK_EVENT_TYPES) assert.ok(events.includes('`' + type + '`'), `${type} in the setup doc`);
  assert.match(events, /not (?:been )?checked against real Stripe/i, 'the refund-event reading is marked unverified');
  const step = doc.split('## 1. ')[1].split('\n## ')[0].replace(/\s+/g, ' ');
  assert.doesNotMatch(step, /is on for your account, turn it off/, 'no unconditional instruction to turn it off');
  assert.match(step, /Adaptive Pricing[^.]*whole Stripe account/, 'it says the setting is account-wide');
  assert.match(step, /Jam Pass subscription/);
  assert.match(step, /page.credit/);
  const card = await readFile(new URL('../src/components/AdminGifts.jsx', import.meta.url), 'utf8');
  const phrase = 'Stripe refused the US-dollar setting';
  assert.ok(card.includes(phrase), 'the admin card says when Stripe refused it');
  assert.ok(step.includes(phrase), 'the doc quotes the card');
});
