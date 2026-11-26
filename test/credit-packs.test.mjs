/* eslint-env node */
// Credit packs, the purchase side of page credits (server/creditPacks.js and
// its hooks in server/billing.js), in process with a Stripe double:
//
//   node --test test/credit-packs.test.mjs
//
// Real billing, real ledger (server/coloringCredits.js) in scratch folders
// under the OS temp folder, an express app on an OS-assigned port, and a
// Stripe stand-in that answers in memory. Nothing leaves the machine.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';

import { createBilling } from '../server/billing.js';
import { createColoringCreditsStore } from '../server/coloringCredits.js';
import { CREDIT_CHECKOUT_NOTE, createCreditPacks, statementSuffixFrom } from '../server/creditPacks.js';

// Billing reads its own settings from the environment.
const BILLING_ENV = {
  STRIPE_SECRET_KEY: 'sk_test_mock',
  STRIPE_WEBHOOK_SECRET: 'whsec_mock',
  STRIPE_PRODUCT_FAMILY: 'prod_family',
  STRIPE_PRICE_FAMILY_MONTHLY: 'price_monthly',
  STRIPE_PRICE_FAMILY_YEARLY: 'price_yearly',
  STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_family',
  STRIPE_CHECKOUT_ENABLED: 'true',
  PUBLIC_ORIGIN: 'https://drawesome.art',
  STRIPE_ALLOW_PROMOTION_CODES: 'true', // packs never offer promotion codes, whatever this says
  STRIPE_AUTOMATIC_TAX: 'false',
  STRIPE_CHECKOUT_DISPLAY_NAME: 'Drawesome',
  FAMILY_TERMS_VERSION: 'test-terms-v1',
};
const CREDIT_ENV = {
  COLORING_CREDITS_PURCHASES_ENABLED: 'true',
  STRIPE_PRODUCT_CREDITS: 'prod_credits',
  STRIPE_PRICE_CREDITS_10: 'price_c10',
  STRIPE_PRICE_CREDITS_25: 'price_c25',
  STRIPE_PRICE_CREDITS_60: 'price_c60',
};
const PRICE_CENTS = { price_c10: 299, price_c25: 599, price_c60: 1199 };
const TERMS = 'test-terms-v1';
const scratch = [];

function stripeError(message, code) {
  return Object.assign(new Error(message), { code });
}

// The Stripe stand-in. `world` holds what Stripe knows; tests poke it.
function makeStripe(world) {
  const priceOf = (id) => {
    if (id === 'price_monthly' || id === 'price_yearly') {
      const monthly = id === 'price_monthly';
      return {
        id, active: true, currency: 'usd', unit_amount: monthly ? 299 : 1500, billing_scheme: 'per_unit', type: 'recurring',
        recurring: { interval: monthly ? 'month' : 'year', interval_count: 1, usage_type: 'licensed' },
        product: { id: 'prod_family', active: true },
      };
    }
    const base = {
      id, active: true, currency: 'usd', unit_amount: PRICE_CENTS[id], billing_scheme: 'per_unit', type: 'one_time',
      recurring: null, product: { id: 'prod_credits', active: true },
    };
    return { ...base, ...(world.priceEdits[id] || {}), product: { ...base.product, ...(world.priceEdits[id]?.product || {}) } };
  };
  return {
    calls: world.calls,
    prices: {
      async retrieve(id) {
        world.calls.prices += 1;
        return priceOf(id);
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
        const profileId = /:'([^']+)'$/.exec(query)?.[1];
        const id = world.customers.get(profileId);
        return { data: id ? [{ id }] : [] };
      },
      async create(params) {
        const id = 'cus_' + params.metadata.profile_id;
        world.customers.set(params.metadata.profile_id, id);
        return { id };
      },
    },
    subscriptions: {
      async list({ customer }) {
        return { data: [...world.subscriptions.values()].filter((sub) => sub.customer === customer) };
      },
      async retrieve(id) {
        const sub = world.subscriptions.get(id);
        if (!sub) throw stripeError('missing', 'resource_missing');
        return structuredClone(sub);
      },
      async cancel(id) {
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
          world.lastCreate = { params: structuredClone(params), options };
          const n = ++world.seq;
          const id = params.mode === 'payment' ? `cs_credits_${n}` : `cs_family_${n}`;
          const priceId = params.line_items[0].price;
          world.sessions.set(id, {
            id, object: 'checkout.session', mode: params.mode, status: 'open', payment_status: 'unpaid',
            url: `https://checkout.stripe.test/${id}`, expires_at: params.expires_at || Math.floor(world.now() / 1000) + 86400,
            client_reference_id: params.client_reference_id, customer: params.customer, metadata: params.metadata,
            livemode: true, currency: 'usd', amount_subtotal: PRICE_CENTS[priceId] ?? 299, payment_intent: null,
            line_items: { data: [{ price: { id: priceId }, quantity: 1 }] },
            _pi: params.payment_intent_data || null,
          });
          return world.view(id);
        },
        async retrieve(id, options = {}) {
          world.calls.sessionReads += 1;
          if (world.failSessionRead) throw new Error('stripe is down');
          if (!world.sessions.has(id)) throw stripeError('No such checkout session', 'resource_missing');
          return world.view(id, (options.expand || []).includes('line_items'));
        },
        async expire(id) {
          world.calls.expires += 1;
          if (world.refuseExpire) throw new Error('cannot expire');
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
        // What Stripe knew when it read; a slow reply can arrive after newer ones.
        const snapshot = structuredClone(pi);
        if (world.piReadGate) await world.piReadGate(world.calls.piReads);
        return snapshot;
      },
    },
    charges: {
      async retrieve(id) {
        for (const pi of world.paymentIntents.values()) if (pi.latest_charge.id === id) return structuredClone(pi.latest_charge);
        throw stripeError('missing', 'resource_missing');
      },
    },
    disputes: {
      async list({ payment_intent: id }) {
        const status = world.disputes.get(id);
        return { data: status ? [{ id: 'dp_' + id, status }] : [] };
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
    subscriptions: new Map(), priceEdits: {}, lastCreate: null, refuseExpire: false, failPaymentIntentRead: false,
    failSessionRead: false, piReadGate: null,
    calls: { prices: 0, creates: 0, expires: 0, sessionReads: 0, piReads: 0 },
    view(id, withLines = true) {
      const { _pi, line_items: lines, ...session } = structuredClone(world.sessions.get(id));
      void _pi;
      return withLines ? { ...session, line_items: lines } : session;
    },
    // The buyer pays: the session completes and a PaymentIntent with its charge exists.
    pay(id, { livemode = true, async = false } = {}) {
      const session = world.sessions.get(id);
      const pi = 'pi_' + id.slice(3);
      session.status = 'complete';
      session.payment_status = async ? 'unpaid' : 'paid';
      session.livemode = livemode;
      session.payment_intent = pi;
      world.paymentIntents.set(pi, {
        id: pi, object: 'payment_intent', metadata: structuredClone(session._pi.metadata), livemode,
        latest_charge: { id: 'ch_' + id.slice(3), amount: session.amount_subtotal, amount_refunded: 0, disputed: false, payment_intent: pi },
      });
      return pi;
    },
  };
  return world;
}

// One billing + credit packs + ledger, listening on an OS port.
async function start(t, { env = {}, creditEnv = {}, spendEnabled = true, nearlyFull = false, withPacks = true } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, BILLING_ENV, env);
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  const dataDir = await mkdtemp(join(tmpdir(), 'drawesome-credit-packs-'));
  scratch.push(dataDir);
  const clock = { at: Date.UTC(2026, 10, 26, 12, 0, 0) };
  const now = () => clock.at;
  const world = makeWorld(now);
  const stripe = makeStripe(world);
  const credits = createColoringCreditsStore(dataDir, { now });
  const store = { nearlyFull };
  const creditPacks = withPacks ? createCreditPacks({
    env: { ...CREDIT_ENV, ...creditEnv }, credits, spendEnabled, now, storeUse: () => ({ nearlyFull: store.nearlyFull }),
  }) : null;
  const billing = createBilling({
    dataDir, stripeClient: stripe, verifyAccessToken: async (token) => ({ profileId: token }), now,
    startMaintenance: false, creditPacks,
  });
  const app = express();
  billing.registerWebhook(app);
  app.use(express.json());
  billing.registerRoutes(app);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, profileId, body = {}) => fetch(origin + path, {
    method: 'POST', headers: { Authorization: `Bearer ${profileId}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let eventSeq = 0;
  const send = (type, object, id = `evt_${++eventSeq}`) => fetch(origin + '/api/billing/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 'valid' },
    body: JSON.stringify({ id, type, created: Math.floor(clock.at / 1000), data: { object } }),
  });
  const state = async () => JSON.parse(await readFile(join(dataDir, '.billing.json'), 'utf8'));
  const config = () => fetch(origin + '/api/billing/config').then((res) => res.json());
  const buy = async (profileId, pack = 'pages_10') => {
    const res = await post('/api/credits/checkout', profileId, { pack, adultConfirmed: true, termsVersion: TERMS });
    return { res, body: await res.json() };
  };
  return { world, stripe, credits, billing, creditPacks, store, clock, origin, post, send, state, config, buy, dataDir };
}

test.after(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

// ---- 1. catalog

test('catalog: the three one-time prices pass; a wrong amount, a recurring price, another product or an inactive price or product fail', async () => {
  const cases = [
    [{}, true],
    [{ price_c25: { unit_amount: 499 } }, false],
    [{ price_c10: { type: 'recurring', recurring: { interval: 'month' } } }, false],
    [{ price_c60: { product: { id: 'prod_other' } } }, false],
    [{ price_c10: { active: false } }, false],
    [{ price_c10: { product: { active: false } } }, false],
    [{ price_c10: { currency: 'eur' } }, false],
  ];
  for (const [edits, ok] of cases) {
    const world = makeWorld(() => Date.now());
    world.priceEdits = edits;
    const credits = createColoringCreditsStore(await mkdtemp(join(tmpdir(), 'drawesome-credit-catalog-')));
    const packs = createCreditPacks({ env: CREDIT_ENV, credits, spendEnabled: true });
    packs.attach({ stripe: makeStripe(world), webhookReady: true, publicOrigin: 'https://drawesome.art', checkoutEnabled: true });
    assert.equal(await packs.ensureCatalogValidated(), ok, JSON.stringify(edits));
    assert.equal(packs.purchasesOpen(), ok, 'the synchronous answer follows the cached check');
  }
  // Incomplete settings never call Stripe.
  const world = makeWorld(() => Date.now());
  const packs = createCreditPacks({ env: { ...CREDIT_ENV, STRIPE_PRICE_CREDITS_60: '' }, credits: {}, spendEnabled: true });
  packs.attach({ stripe: makeStripe(world), webhookReady: true, publicOrigin: 'https://drawesome.art', checkoutEnabled: true });
  assert.equal(await packs.ensureCatalogValidated(), false);
  assert.equal(world.calls.prices, 0);
});

test('statement suffix: default DRAWESOME, empty turns it off, unsafe characters are dropped', () => {
  assert.equal(statementSuffixFrom(undefined), 'DRAWESOME');
  assert.equal(statementSuffixFrom(''), '');
  assert.equal(statementSuffixFrom('  Draw*esome\'s <b> '), 'Drawesomes b');
  assert.equal(statementSuffixFrom('1234'), '');
});

// ---- config and switches

test('config: prices only from the verified catalog while packs are on sale; every switch off gives the closed shape', async (t) => {
  const on = await start(t);
  const config = await on.config();
  assert.deepEqual(config.coloringCredits, {
    enabled: true, purchases: true, maxBalance: 200, tax: false,
    packs: [
      { id: 'pages_10', credits: 10, display: '$2.99', perPage: '$0.30' },
      { id: 'pages_25', credits: 25, display: '$5.99', perPage: '$0.24' },
      { id: 'pages_60', credits: 60, display: '$11.99', perPage: '$0.20' },
    ],
  });
  assert.equal(on.creditPacks.purchasesOpen(), true);
  const closed = { purchases: false, maxBalance: 200, tax: false, packs: [] };
  for (const [label, options, enabled] of [
    ['purchases flag off', { creditEnv: { COLORING_CREDITS_PURCHASES_ENABLED: 'false' } }, true],
    ['spending off', { spendEnabled: false }, false],
    ['checkout off', { env: { STRIPE_CHECKOUT_ENABLED: 'false' } }, true],
    ['no catalog', { creditEnv: { STRIPE_PRODUCT_CREDITS: '' } }, true],
    ['store nearly full', { nearlyFull: true }, true],
  ]) {
    const off = await start(t, options);
    assert.deepEqual((await off.config()).coloringCredits, { enabled, ...closed }, label);
    const res = await off.post('/api/credits/checkout', 'buyer', { pack: 'pages_10', adultConfirmed: true, termsVersion: TERMS });
    assert.equal(res.status, 503, label);
    assert.equal((await res.json()).error, 'purchases_unavailable', label);
    assert.equal(off.creditPacks.purchasesOpen(), false, label);
  }
  const taxed = await start(t, { env: { STRIPE_AUTOMATIC_TAX: 'true' } });
  assert.equal((await taxed.config()).coloringCredits.tax, true);
});

test('config: without credit packs passed in, billing config is unchanged', async (t) => {
  const plain = await start(t, { withPacks: false });
  const config = await plain.config();
  assert.equal('coloringCredits' in config, false);
  assert.equal(config.configured, true);
});

// ---- 2. checkout

test('checkout: the session body, adult confirmation, reuse and expiry of an open session', async (t) => {
  const s = await start(t);
  const noAdult = await s.post('/api/credits/checkout', 'prober', { pack: 'pages_10', adultConfirmed: false, termsVersion: TERMS });
  assert.equal(noAdult.status, 400);
  assert.equal((await noAdult.json()).error, 'adult_confirmation_required');
  const staleTerms = await s.post('/api/credits/checkout', 'prober', { pack: 'pages_10', adultConfirmed: true, termsVersion: 'old' });
  assert.equal((await staleTerms.json()).error, 'adult_confirmation_required');
  const badPack = await s.post('/api/credits/checkout', 'prober', { pack: 'pages_1000', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(badPack.status, 400);
  assert.equal((await badPack.json()).error, 'unknown_pack');
  const anon = await fetch(s.origin + '/api/credits/checkout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack: 'pages_10', adultConfirmed: true, termsVersion: TERMS }),
  });
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error, 'sign_in_required');

  const first = await s.buy('buyer', 'pages_25');
  assert.equal(first.res.status, 200);
  assert.match(first.body.url, /^https:\/\/checkout\.stripe\.test\/cs_credits_/);
  assert.equal(first.res.headers.get('cache-control'), 'private, no-store');
  const metadata = { kind: 'coloring_credits', profile_id: 'buyer', pack: 'pages_25' };
  assert.deepEqual(s.world.lastCreate.params, {
    mode: 'payment',
    customer: 'cus_buyer',
    client_reference_id: 'buyer',
    line_items: [{ price: 'price_c25', quantity: 1 }],
    automatic_tax: { enabled: false },
    branding_settings: { display_name: 'Drawesome' },
    custom_text: { submit: { message: CREDIT_CHECKOUT_NOTE } },
    payment_intent_data: { metadata, statement_descriptor_suffix: 'DRAWESOME' },
    metadata,
    expires_at: Math.floor(s.clock.at / 1000) + 3600,
    success_url: 'https://drawesome.art/credits?checkout=success&session_id={CHECKOUT_SESSION_ID}',
    cancel_url: 'https://drawesome.art/credits?checkout=canceled',
  });
  assert.equal('allow_promotion_codes' in s.world.lastCreate.params, false);
  assert.match(s.world.lastCreate.options.idempotencyKey, /^drawesome-credits-checkout-v1-[0-9a-f-]{36}$/);
  const record = (await s.state()).records.buyer;
  assert.equal(record.adultTermsVersion, TERMS, 'the adult terms are recorded before checkout');
  assert.equal(record.creditCheckout.pack, 'pages_25');
  assert.match(record.creditCheckout.sessionId, /^cs_credits_/);

  // Same pack: the open session is reused. Another pack: the open one is expired first.
  const again = await s.buy('buyer', 'pages_25');
  assert.equal(again.body.url, first.body.url);
  assert.equal(s.world.calls.creates, 1);
  const other = await s.buy('buyer', 'pages_10');
  assert.notEqual(other.body.url, first.body.url);
  assert.equal(s.world.calls.expires, 1);
  assert.equal(s.world.sessions.get(record.creditCheckout.sessionId).status, 'expired');
  assert.equal((await s.state()).records.buyer.creditCheckout.pack, 'pages_10');

  // An open session that cannot be expired blocks a third pack.
  s.world.refuseExpire = true;
  const blocked = await s.buy('buyer', 'pages_60');
  assert.equal(blocked.res.status, 409);
  assert.equal(blocked.body.error, 'checkout_in_progress');
  s.world.refuseExpire = false;

  // The Jam Pass checkout still names Drawesome at the top (step 1).
  const pass = await s.post('/api/billing/checkout', 'family', { interval: 'monthly', adultConfirmed: true, termsVersion: TERMS });
  assert.equal(pass.status, 200);
  assert.deepEqual(s.world.lastCreate.params.branding_settings, { display_name: 'Drawesome' });
  assert.equal(s.world.lastCreate.params.mode, 'subscription');
});

test('checkout: STRIPE_STATEMENT_SUFFIX empty leaves the suffix out; a refused display name retries without it', async (t) => {
  const s = await start(t, { creditEnv: { STRIPE_STATEMENT_SUFFIX: '' } });
  await s.buy('quiet');
  assert.deepEqual(s.world.lastCreate.params.payment_intent_data, { metadata: { kind: 'coloring_credits', profile_id: 'quiet', pack: 'pages_10' } });
  const create = s.stripe.checkout.sessions.create;
  let refused = 0;
  s.stripe.checkout.sessions.create = async (params, options) => {
    if (params.branding_settings) {
      refused += 1;
      throw Object.assign(new Error('unknown parameter'), { param: 'branding_settings[display_name]' });
    }
    return create(params, options);
  };
  const res = await s.buy('branded', 'pages_10');
  assert.equal(res.res.status, 200);
  assert.equal(refused, 1);
  assert.match(s.world.lastCreate.options.idempotencyKey, /:nobrand$/);
});

test('checkout: balance cap, daily purchases and a purchase lock refuse before Stripe', async (t) => {
  const s = await start(t);
  s.credits.grant('rich', { paymentIntentId: 'pi_seed_rich', packId: 'pages_60', credits: 195, cents: 1199 });
  const capped = await s.buy('rich', 'pages_10');
  assert.equal(capped.res.status, 409);
  assert.equal(capped.body.error, 'balance_limit');
  for (let i = 0; i < 3; i++) s.credits.grant('daily', { paymentIntentId: `pi_seed_daily_${i}`, packId: 'pages_10', credits: 10, cents: 299 });
  const daily = await s.buy('daily', 'pages_10');
  assert.equal(daily.res.status, 429);
  assert.equal(daily.body.error, 'daily_purchase_limit');
  s.credits.grant('locked', { paymentIntentId: 'pi_seed_locked', packId: 'pages_10', credits: 10, cents: 299 });
  s.credits.lockPurchases('locked');
  const locked = await s.buy('locked', 'pages_10');
  assert.equal(locked.res.status, 409);
  assert.equal(locked.body.error, 'purchase_locked');
  assert.equal(s.world.calls.creates, 0);
  // Six a minute per account.
  const results = [];
  for (let i = 0; i < 7; i++) results.push((await s.buy('hasty', 'pages_10')).res.status);
  assert.deepEqual(results.slice(-1), [429]);
});

test('checkout: purchases pause while the AI page store is 90 % full', async (t) => {
  const s = await start(t);
  assert.equal((await s.config()).coloringCredits.purchases, true);
  s.store.nearlyFull = true;
  assert.equal((await s.config()).coloringCredits.purchases, false);
  assert.equal(s.creditPacks.purchasesOpen(), false);
  assert.equal((await s.buy('buyer')).body.error, 'purchases_unavailable');
  const status = await s.billing.getOperationalStatus();
  assert.equal(status.credits.mode, 'paused');
  assert.equal(status.credits.reason, 'store_nearly_full');
});

// ---- 3. webhook routing

test('webhook: a credits session is handled before the family path and marked processed only after it succeeds', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('buyer');
  const sessionId = /cs_credits_\d+/.exec(body.url)[0];
  s.world.pay(sessionId);
  s.world.failPaymentIntentRead = true;
  const failed = await s.send('checkout.session.completed', s.world.view(sessionId, false), 'evt_credit_1');
  assert.equal(failed.status, 500);
  assert.equal((await s.state()).processedEvents.evt_credit_1, undefined, 'a failure is not marked processed');
  assert.equal(s.credits.view('buyer').balance, 0);
  s.world.failPaymentIntentRead = false;
  const ok = await s.send('checkout.session.completed', s.world.view(sessionId, false), 'evt_credit_1');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { received: true });
  const state = await s.state();
  assert.ok(state.processedEvents.evt_credit_1);
  assert.ok(state.lastCreditEventAt);
  assert.equal(state.records.buyer.creditCheckout, undefined, 'the open checkout is cleared');
  assert.equal(state.records.buyer.subscriptionId, undefined, 'the family path never saw it');
  assert.equal(s.credits.view('buyer').balance, 10);
  const dup = await s.send('checkout.session.completed', s.world.view(sessionId, false), 'evt_credit_1');
  assert.equal((await dup.json()).duplicate, true);
  assert.equal(s.credits.view('buyer').balance, 10);

  // A family subscription event still reaches the family path.
  s.world.subscriptions.set('sub_family', {
    id: 'sub_family', livemode: true, customer: 'cus_fam', status: 'active', current_period_end: Math.floor(s.clock.at / 1000) + 3600,
    cancel_at_period_end: false, metadata: { profile_id: 'fam' }, latest_invoice: null,
    items: { data: [{ quantity: 1, current_period_end: Math.floor(s.clock.at / 1000) + 3600, price: { id: 'price_monthly', product: { id: 'prod_family', active: true } } }] },
  });
  const family = await s.send('customer.subscription.updated', { id: 'sub_family', customer: 'cus_fam', metadata: { profile_id: 'fam' } });
  assert.equal(family.status, 200);
  assert.equal((await s.state()).records.fam.subscriptionId, 'sub_family');

  // An unrelated charge event: the PaymentIntent is read, nothing changes.
  s.world.paymentIntents.set('pi_family', { id: 'pi_family', metadata: {}, latest_charge: { id: 'ch_f', amount: 299, amount_refunded: 299 } });
  const unrelated = await s.send('charge.refunded', { id: 'ch_f', payment_intent: 'pi_family' });
  assert.equal(unrelated.status, 200);
});

test('webhook: session expired or failed clears the open checkout; a Jam Pass session is not claimed', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('buyer');
  const sessionId = /cs_credits_\d+/.exec(body.url)[0];
  assert.equal(s.creditPacks.claims({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', metadata: { profile_id: 'x' } } } }), false);
  assert.equal(s.creditPacks.claims({ type: 'invoice.paid', data: { object: {} } }), false);
  s.world.sessions.get(sessionId).status = 'expired';
  const res = await s.send('checkout.session.expired', s.world.view(sessionId, false));
  assert.equal(res.status, 200);
  assert.equal((await s.state()).records.buyer.creditCheckout, undefined);
});

// ---- 4. price mapping and amount checks

test('grant: credits come from the price, never from metadata; amount, currency or price mismatches grant nothing', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('liar', 'pages_10');
  const sessionId = /cs_credits_\d+/.exec(body.url)[0];
  const session = s.world.sessions.get(sessionId);
  session.metadata = { ...session.metadata, pack: 'pages_60' };
  s.world.pay(sessionId);
  await s.send('checkout.session.completed', s.world.view(sessionId, false));
  assert.equal(s.credits.view('liar').balance, 10, 'the 10-page price grants 10 whatever metadata says');

  for (const [label, edit] of [
    ['amount', (x) => { x.amount_subtotal = 1; }],
    ['currency', (x) => { x.currency = 'eur'; }],
    ['price', (x) => { x.line_items.data[0].price.id = 'price_monthly'; }],
    ['quantity', (x) => { x.line_items.data[0].quantity = 2; }],
    ['owner', (x) => { x.metadata = { ...x.metadata, profile_id: 'someone_else' }; }],
  ]) {
    const who = 'mismatch_' + label;
    const bought = await s.buy(who, 'pages_10');
    const id = /cs_credits_\d+/.exec(bought.body.url)[0];
    edit(s.world.sessions.get(id));
    s.world.pay(id);
    const res = await s.send('checkout.session.completed', s.world.view(id, false));
    assert.equal(res.status, 200, label);
    assert.equal(s.credits.view(who).balance, 0, label);
  }
  const status = await s.billing.getOperationalStatus();
  assert.equal(status.credits.unmatchedPayments, 5, 'each paid mismatch asks for a manual refund');
  assert.equal(status.credits.erasedAccountPayments, 0);
});

// ---- 5. test mode, erased accounts, customer mismatch

test('grant: a test-mode session records a row and adds no credits; erased and mismatched customers grant nothing', async (t) => {
  const s = await start(t);
  const test1 = await s.buy('tester');
  const testId = /cs_credits_\d+/.exec(test1.body.url)[0];
  s.world.pay(testId, { livemode: false });
  const confirm = await s.post('/api/credits/checkout/confirm', 'tester', { sessionId: testId });
  assert.equal(confirm.status, 200);
  assert.deepEqual(await confirm.json(), { granted: false, test: true, balance: 0 });
  const view = s.credits.view('tester');
  assert.equal(view.balance, 0);
  assert.equal(view.history[0].kind, 'test_purchase');

  // Erased: the account is deleted after paying, before the webhook arrives.
  const gone = await s.buy('gone');
  const goneId = /cs_credits_\d+/.exec(gone.body.url)[0];
  s.world.pay(goneId);
  s.world.sessions.get(goneId).status = 'complete';
  const deleted = await s.billing.cancelAndDeleteProfile('gone');
  assert.equal(deleted.removed, true);
  s.credits.scrub('gone');
  const late = await s.send('checkout.session.completed', s.world.view(goneId, false));
  assert.equal(late.status, 200);
  const again = await s.send('checkout.session.async_payment_succeeded', s.world.view(goneId, false));
  assert.equal(again.status, 200);
  const status = await s.billing.getOperationalStatus();
  assert.equal(status.credits.erasedAccountPayments, 1, 'counted once per payment');
  assert.equal((await s.state()).records.gone, undefined, 'no record comes back');
  const goneConfirm = await s.post('/api/credits/checkout/confirm', 'gone', { sessionId: goneId });
  assert.equal(goneConfirm.status, 410);

  // Customer mismatch: the session's customer is not the account's.
  const other = await s.buy('mixed');
  const otherId = /cs_credits_\d+/.exec(other.body.url)[0];
  s.world.sessions.get(otherId).customer = 'cus_stranger';
  s.world.pay(otherId);
  await s.send('checkout.session.completed', s.world.view(otherId, false));
  assert.equal(s.credits.view('mixed').balance, 0);
  assert.equal((await s.billing.getOperationalStatus()).credits.unmatchedPayments, 1);
  const mixedConfirm = await s.post('/api/credits/checkout/confirm', 'mixed', { sessionId: otherId });
  assert.equal(mixedConfirm.status, 403);
});

test('confirm: one grant whichever of confirm and webhook comes first; errors for the wrong owner, open, pending or unknown sessions', async (t) => {
  const s = await start(t);
  const a = await s.buy('buyer', 'pages_10');
  const aId = /cs_credits_\d+/.exec(a.body.url)[0];
  const open = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: aId });
  assert.equal(open.status, 409);
  assert.equal((await open.json()).error, 'checkout_not_complete');
  s.world.pay(aId);
  const notMine = await s.post('/api/credits/checkout/confirm', 'intruder', { sessionId: aId });
  assert.equal(notMine.status, 403);
  assert.equal((await notMine.json()).error, 'checkout_session_not_owned');
  const first = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: aId });
  assert.deepEqual(await first.json(), { granted: true, test: false, balance: 10 });
  await s.send('checkout.session.completed', s.world.view(aId, false));
  const second = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: aId });
  assert.deepEqual(await second.json(), { granted: false, test: false, balance: 10 });

  const b = await s.buy('buyer', 'pages_25');
  const bId = /cs_credits_\d+/.exec(b.body.url)[0];
  s.world.pay(bId);
  await s.send('checkout.session.completed', s.world.view(bId, false));
  const afterHook = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: bId });
  assert.deepEqual(await afterHook.json(), { granted: false, test: false, balance: 35 });
  assert.equal(s.credits.view('buyer').lifetime.bought, 35);

  const c = await s.buy('slowpay', 'pages_10');
  const cId = /cs_credits_\d+/.exec(c.body.url)[0];
  s.world.pay(cId, { async: true });
  const pending = await s.post('/api/credits/checkout/confirm', 'slowpay', { sessionId: cId });
  assert.equal(pending.status, 409);
  assert.equal((await pending.json()).error, 'payment_pending');
  await s.send('checkout.session.completed', s.world.view(cId, false));
  assert.equal(s.credits.view('slowpay').balance, 0, 'completed but unpaid grants nothing yet');
  s.world.sessions.get(cId).payment_status = 'paid';
  await s.send('checkout.session.async_payment_succeeded', s.world.view(cId, false));
  assert.equal(s.credits.view('slowpay').balance, 10);

  const missing = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: 'cs_nothing_here' });
  assert.equal(missing.status, 404);
  const bad = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: 'not-a-session' });
  assert.equal(bad.status, 400);
  const family = await s.post('/api/billing/checkout', 'buyer', { interval: 'monthly', adultConfirmed: true, termsVersion: TERMS });
  const familyId = /cs_family_\d+/.exec((await family.json()).url)[0];
  const wrongKind = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: familyId });
  assert.equal(wrongKind.status, 404, 'a Jam Pass session is not a credits session');
  s.world.failSessionRead = true;
  const down = await s.post('/api/credits/checkout/confirm', 'buyer', { sessionId: aId });
  assert.equal(down.status, 502);
  assert.equal((await down.json()).error, 'checkout_confirmation_failed');
  s.world.failSessionRead = false;

  // Confirm keeps working with purchases switched off.
  const off = await start(t, { creditEnv: { COLORING_CREDITS_PURCHASES_ENABLED: 'false' } });
  const seeded = off.world;
  const sessionId = 'cs_credits_99';
  seeded.sessions.set(sessionId, {
    id: sessionId, mode: 'payment', status: 'complete', payment_status: 'paid', url: null, client_reference_id: 'late',
    customer: 'cus_late', metadata: { kind: 'coloring_credits', profile_id: 'late', pack: 'pages_10' }, livemode: true, currency: 'usd',
    amount_subtotal: 299, payment_intent: null, line_items: { data: [{ price: { id: 'price_c10' }, quantity: 1 }] },
    _pi: { metadata: { kind: 'coloring_credits', profile_id: 'late', pack: 'pages_10' } },
  });
  seeded.pay(sessionId);
  const lateConfirm = await off.post('/api/credits/checkout/confirm', 'late', { sessionId });
  assert.equal(lateConfirm.status, 200);
  assert.equal((await lateConfirm.json()).balance, 10);
});

// ---- 6. refunds and disputes

test('refunds and disputes: re-read from Stripe, converge on replays, and a refund before the grant still reverses the pack', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('buyer', 'pages_10');
  const id = /cs_credits_\d+/.exec(body.url)[0];
  const pi = s.world.pay(id);
  await s.send('checkout.session.completed', s.world.view(id, false));
  assert.equal(s.credits.view('buyer').balance, 10);
  const charge = s.world.paymentIntents.get(pi).latest_charge;

  charge.amount_refunded = 100; // $1.00 of $2.99 -> ceil(3.34) = 4 credits
  await s.send('charge.refunded', { id: charge.id, payment_intent: pi });
  assert.equal(s.credits.view('buyer').balance, 6);
  await s.send('charge.refunded', { id: charge.id, payment_intent: pi });
  assert.equal(s.credits.view('buyer').balance, 6, 'a replay changes nothing');
  charge.amount_refunded = 0; // the refund failed or was reversed
  await s.send('charge.refund.updated', { id: 're_1', payment_intent: pi });
  assert.equal(s.credits.view('buyer').balance, 10);

  charge.disputed = true;
  s.world.disputes.set(pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_1', payment_intent: pi });
  assert.equal(s.credits.view('buyer').balance, 0);
  s.world.disputes.set(pi, 'won');
  await s.send('charge.dispute.closed', { id: 'dp_1', payment_intent: pi });
  assert.equal(s.credits.view('buyer').balance, 10);
  s.world.disputes.set(pi, 'lost');
  await s.send('charge.dispute.closed', { id: 'dp_1', payment_intent: pi });
  const view = s.credits.view('buyer');
  assert.equal(view.balance, 0);
  assert.ok(view.purchaseLock, 'a lost dispute locks purchases');
  assert.equal((await s.buy('buyer')).body.error, 'purchase_locked');
  const kinds = view.history.map((row) => row.kind);
  for (const kind of ['bought', 'refunded', 'refund_reversed', 'disputed', 'dispute_won']) assert.ok(kinds.includes(kind), kind);

  // Refund processed before checkout.session.completed (and before confirm).
  const early = await s.buy('early', 'pages_10');
  const earlyId = /cs_credits_\d+/.exec(early.body.url)[0];
  const earlyPi = s.world.pay(earlyId);
  s.world.paymentIntents.get(earlyPi).latest_charge.amount_refunded = 299;
  const refundFirst = await s.send('charge.refunded', { id: 'ch_x', payment_intent: earlyPi });
  assert.equal(refundFirst.status, 200);
  assert.equal(s.credits.view('early').balance, 0);
  await s.send('checkout.session.completed', s.world.view(earlyId, false));
  assert.equal(s.credits.view('early').balance, 0, 'the refunded pack never becomes spendable');
  assert.equal(s.credits.view('early').lifetime.bought, 10);

  // Dispute opened before the grant, through confirm.
  const disputed = await s.buy('disputed', 'pages_10');
  const disputedId = /cs_credits_\d+/.exec(disputed.body.url)[0];
  const disputedPi = s.world.pay(disputedId);
  s.world.paymentIntents.get(disputedPi).latest_charge.disputed = true;
  s.world.disputes.set(disputedPi, 'warning_needs_response');
  const confirmed = await s.post('/api/credits/checkout/confirm', 'disputed', { sessionId: disputedId });
  assert.deepEqual(await confirmed.json(), { granted: true, test: false, balance: 0 });

  // A charge event whose Stripe read fails is retried.
  s.world.failPaymentIntentRead = true;
  const retry = await s.send('charge.refunded', { id: charge.id, payment_intent: pi }, 'evt_retry');
  assert.equal(retry.status, 500);
  assert.equal((await s.state()).processedEvents.evt_retry, undefined);
});

test('refunds: a slow, older PaymentIntent read never wins over a newer one (the charge is read inside the lock)', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('racer', 'pages_10');
  const id = /cs_credits_\d+/.exec(body.url)[0];
  const pi = s.world.pay(id);
  await s.send('checkout.session.completed', s.world.view(id, false));
  assert.equal(s.credits.view('racer').balance, 10);
  const charge = s.world.paymentIntents.get(pi).latest_charge;

  // E1: a $1.00 partial refund, whose Stripe read answers slowly.
  charge.amount_refunded = 100;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let slowRead = 0;
  let readTaken;
  const taken = new Promise((resolve) => { readTaken = resolve; });
  s.world.piReadGate = async (n) => {
    if (slowRead) return;
    slowRead = n;
    readTaken();
    await held;
  };
  const first = s.send('charge.refunded', { id: charge.id, payment_intent: pi }, 'evt_slow');
  await taken;
  // E2: the rest is refunded and answered at once.
  charge.amount_refunded = 299;
  const second = await s.send('charge.refunded', { id: charge.id, payment_intent: pi }, 'evt_fast');
  assert.equal(second.status, 200);
  assert.equal(s.credits.view('racer').balance, 0);
  release();
  assert.equal((await first).status, 200);
  const view = s.credits.view('racer');
  assert.equal(view.balance, 0, 'a fully refunded pack stays reversed: ' + JSON.stringify(view.history.map((row) => row.kind + row.delta)));
  assert.ok(!view.history.some((row) => row.kind === 'refund_reversed'), 'no stale reversal row');

  // The same for a dispute: a stale "not disputed" read cannot add "Dispute resolved".
  s.world.piReadGate = null;
  charge.amount_refunded = 0;
  await s.send('charge.refund.updated', { id: 're_r', payment_intent: pi });
  assert.equal(s.credits.view('racer').balance, 10);
  let release2;
  const held2 = new Promise((resolve) => { release2 = resolve; });
  let taken2;
  const takenP2 = new Promise((resolve) => { taken2 = resolve; });
  let slow2 = 0;
  s.world.piReadGate = async (n) => {
    if (slow2) return;
    slow2 = n;
    taken2();
    await held2;
  };
  const staleDispute = s.send('charge.dispute.updated', { id: 'dp_r', payment_intent: pi }, 'evt_slow_dispute');
  await takenP2;
  charge.disputed = true;
  s.world.disputes.set(pi, 'needs_response');
  await s.send('charge.dispute.created', { id: 'dp_r', payment_intent: pi }, 'evt_dispute');
  assert.equal(s.credits.view('racer').balance, 0);
  release2();
  assert.equal((await staleDispute).status, 200);
  const after = s.credits.view('racer');
  assert.equal(after.balance, 0);
  assert.ok(!after.history.some((row) => row.kind === 'dispute_won'), 'no stale Dispute resolved row');
});

// ---- 7. account deletion

test('deletion: an open credits checkout is expired; the fast path is unchanged with nothing open', async (t) => {
  const s = await start(t);
  const { body } = await s.buy('leaver');
  const id = /cs_credits_\d+/.exec(body.url)[0];
  const before = s.world.calls.expires;
  const result = await s.billing.cancelAndDeleteProfile('leaver');
  assert.equal(result.removed, true);
  assert.equal(s.world.sessions.get(id).status, 'expired');
  assert.equal(s.world.calls.expires, before + 1);
  assert.equal((await s.state()).records.leaver, undefined);
  const after = await s.buy('leaver');
  assert.equal(after.res.status, 410);

  // A buyer with a completed purchase and nothing open: deleted without asking Stripe.
  const done = await s.buy('settled');
  const doneId = /cs_credits_\d+/.exec(done.body.url)[0];
  s.world.pay(doneId);
  await s.send('checkout.session.completed', s.world.view(doneId, false));
  assert.equal((await s.state()).records.settled.creditCheckout, undefined);
  const reads = s.world.calls.sessionReads;
  const fast = await s.billing.cancelAndDeleteProfile('settled');
  assert.deepEqual(fast, { removed: true, canceled: false, pending: false });
  assert.equal(s.world.calls.sessionReads, reads, 'the fast path calls nothing');
});
