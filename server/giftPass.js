// Jam Pass gifts: Stripe, the webhook side and the routes (docs/specs/gift.md
// sections 6 to 8). The store and the gift-time maths are server/giftStore.js.
//
// A grown-up buys "1 month" or "1 year" of Jam Pass in a one-time Stripe
// Checkout payment. A code is made only from a paid session the server
// retrieved from Stripe itself (the webhook, or the success page's confirm,
// through one grant function, D5/D6). The plan and amount come from the
// verified Price id, never from metadata (D4). Refunds, disputes and Radar
// early fraud warnings void a code nobody has unwrapped (D13).
//
// Attached to server/billing.js (`gifts` option) like credit packs: billing
// owns the Stripe client, the webhook endpoint, the per-profile lock, the
// customer and account deletion. The module is always constructed, and the
// webhook side ignores GIFT_PASS_ENABLED and GIFT_PASS_SALES_PAUSED, so a gift
// paid just before the switch went off is still made (6.4). The switches only
// decide routes, pages and config keys. With GIFT_PASS_ENABLED unset and no
// sold code waiting to be unwrapped, every /api/gifts/* route falls through to
// the app's own 404, exactly as before gifts (12.2).
//
// Nothing here logs a code, a code hash, a request body, a note or a Stripe id.
import { randomUUID } from 'crypto';
import { GIFT_CHECKOUT_NOTE, GIFT_LIMITS, GIFT_PLANS, formatGiftCode, giftPlan, normalizeGiftCode } from '../src/data/giftPass.js';
import { statementSuffixFrom } from './creditPacks.js';
import { GIFT_ID, giftPaymentKey, giftSessionKey } from './giftStore.js';

export const GIFT_KIND = 'jam_pass_gift';
export const GIFT_CHECKOUT_TTL_SECONDS = 3600;
// Charge and refund events: each names a PaymentIntent (or a charge that does), which is read again
// for its current refund and dispute numbers (6.7). Stripe documents charge.refund.updated as sent
// for some payment methods only; refund.created, refund.updated and refund.failed carry Refund objects
// (with `charge` and `payment_intent`) for every refund, so a refund that fails later is seen whatever
// the payment method (SEC3-4; taken from Stripe's event docs, not yet checked against real Stripe).
const PAYMENT_EVENT_TYPES = new Set([
  'charge.refunded', 'charge.refund.updated',
  'refund.created', 'refund.updated', 'refund.failed',
  'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed',
]);
const FRAUD_EVENT_TYPES = new Set(['radar.early_fraud_warning.created', 'radar.early_fraud_warning.updated']);
const SESSION_PAID_TYPES = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const SESSION_CLOSED_TYPES = new Set(['checkout.session.async_payment_failed', 'checkout.session.expired']);
// Every webhook event the gift side reads: docs/GIFT_PASS_SETUP.md section 2 lists each one (a test checks).
export const GIFT_WEBHOOK_EVENT_TYPES = Object.freeze([
  ...SESSION_PAID_TYPES, ...SESSION_CLOSED_TYPES, ...PAYMENT_EVENT_TYPES, ...FRAUD_EVENT_TYPES,
]);
const MIN = 60000;
const DAY = 86400000;
const MAX_DELAY = 2 ** 31 - 1;
const SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9]{10,200}$/;
const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]{10,200}$/;

const isOn = (value) => /^(1|true|yes)$/i.test(String(value || ''));
const idOf = (value) => (typeof value === 'string' ? value : value?.id || null);
const money = (cents) => '$' + (cents / 100).toFixed(2);

function errorCode(error) {
  return String(error?.code || error?.type || error?.message || error?.name || 'stripe_error').slice(0, 80);
}

// The address that failed code attempts are counted against (section 8). An IPv6
// address counts by its /64, the block one home, school or phone network hands
// its devices, so stepping through addresses inside it never starts the count
// again. An IPv4 address (also written as IPv4-mapped IPv6) counts whole.
export function attemptIpKey(ip) {
  const text = String(ip || '').trim().toLowerCase().split('%')[0];
  if (!text.includes(':')) return text || 'anon';
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text) || /^::(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) return mapped[1];
  // A dotted IPv4 tail holds the last two groups.
  const groupsOf = (part) => (part ? part.split(':').flatMap((g) => (g.includes('.') ? ['0', '0'] : [g])) : []);
  const [head, tail] = text.includes('::') ? text.split('::') : [text, null];
  const front = groupsOf(head);
  const back = tail == null ? [] : groupsOf(tail);
  const groups = tail == null ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill('0'), ...back];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return text;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

// Failed code attempts (section 8): a short window and a day window per key,
// a few thousand keys at most (least recently used go first).
function attemptLimiter({ now, shortMax, longMax, longFromFirst, maxKeys = 10000 }) {
  const entries = new Map();
  return {
    retryAfterSec(key) {
      const entry = entries.get(key);
      const left = entry ? entry.lockedUntil - now() : 0;
      return left > 0 ? Math.ceil(left / 1000) : 0;
    },
    fail(key) {
      const at = now();
      const entry = entries.get(key) || { hits: [], lockedUntil: 0 };
      entries.delete(key);
      entry.hits = entry.hits.filter((t) => at - t < DAY);
      entry.hits.push(at);
      if (entry.hits.filter((t) => at - t < 15 * MIN).length >= shortMax) entry.lockedUntil = Math.max(entry.lockedUntil, at + 15 * MIN);
      if (entry.hits.length >= longMax) entry.lockedUntil = Math.max(entry.lockedUntil, (longFromFirst ? entry.hits[0] : at) + DAY);
      entries.set(key, entry);
      while (entries.size > maxKeys) entries.delete(entries.keys().next().value);
    },
    drop(key) { entries.delete(key); },
  };
}

export function createGiftPass({
  env = process.env,
  store,
  now = Date.now,
  checkText = null, // server/eventText.js checkEventText
  fileReport = null, // server.js automatic report, for a severe word on a note
  clientIp = (req) => req.socket?.remoteAddress || 'anon',
  sweepMs = 10 * MIN,
  startTimers = true,
} = {}) {
  if (!store) throw new Error('createGiftPass needs the gift store');
  const enabled = isOn(env.GIFT_PASS_ENABLED);
  const salesPaused = isOn(env.GIFT_PASS_SALES_PAUSED);
  const productId = String(env.STRIPE_PRODUCT_GIFT || '').trim();
  const priceIds = Object.fromEntries(GIFT_PLANS.map((plan) => [plan.id, String(env[plan.priceEnv] || '').trim()]));
  const planByPrice = new Map(GIFT_PLANS.filter((plan) => priceIds[plan.id]).map((plan) => [priceIds[plan.id], plan]));
  const statementSuffix = statementSuffixFrom(env.STRIPE_STATEMENT_SUFFIX);
  let ctx = null;
  let catalog = { checked: false, checkedAt: 0, ok: false, error: null, amounts: null };
  let validating = null;
  let adaptivePricingParam = true;
  let timer = null;
  let sweeper = null;
  const ipAttempts = attemptLimiter({ now, shortMax: 10, longMax: 30, longFromFirst: true });
  const accountAttempts = attemptLimiter({ now, shortMax: 5, longMax: 15, longFromFirst: false });
  let siteFailures = [];
  let attemptSpikes = 0;
  const noteReports = new Map();

  function attach(context) {
    ctx = context;
    if (startTimers) {
      armTimer();
      sweeper = setInterval(() => { try { sweep(); } catch { /* logged inside */ } }, sweepMs);
      sweeper.unref?.();
    }
  }

  // Gifts are live while switched on, or while a sold code can still be unwrapped (D16).
  const live = () => enabled || store.hasHeld();
  const redeemOnly = () => !enabled && store.hasHeld();

  function configured() {
    const ids = Object.values(priceIds);
    return Boolean(ctx?.stripe && ctx.webhookReady && ctx.publicOrigin && productId &&
      ids.every(Boolean) && new Set(ids).size === ids.length);
  }
  const anyConfiguration = () => Boolean(enabled || productId || Object.values(priceIds).some(Boolean));

  // Each gift Price: an active one-time USD price of exactly the plan's amount, on
  // the gift Product (expanded and active), with no other currency and no custom
  // amount (6.1). A good answer holds for the process; a bad one is retried after five minutes.
  async function ensureCatalogValidated() {
    if (!configured()) return false;
    if (catalog.checked && (catalog.ok || now() - catalog.checkedAt < 5 * MIN)) return catalog.ok;
    if (validating) return validating;
    validating = (async () => {
      try {
        const amounts = {};
        for (const plan of GIFT_PLANS) {
          const price = await ctx.stripe.prices.retrieve(priceIds[plan.id], { expand: ['product', 'currency_options'] });
          const product = price?.product;
          if (price?.active !== true || price.type !== 'one_time' || price.recurring || price.currency !== 'usd' ||
              price.unit_amount !== plan.cents || price.custom_unit_amount ||
              (price.billing_scheme && price.billing_scheme !== 'per_unit') || price.transform_quantity ||
              !Object.keys(price.currency_options || {}).every((currency) => currency === 'usd') ||
              idOf(product) !== productId || !product || typeof product !== 'object' || product.active !== true) {
            throw new Error(`invalid_${plan.id}_gift_price`);
          }
          amounts[plan.id] = price.unit_amount;
        }
        catalog = { checked: true, checkedAt: now(), ok: true, error: null, amounts };
      } catch (error) {
        catalog = { checked: true, checkedAt: now(), ok: false, error: errorCode(error), amounts: null };
        console.error('[gifts] Stripe gift catalog validation failed:', catalog.error);
      } finally {
        validating = null;
      }
      return catalog.ok;
    })();
    return validating;
  }

  // Buying is open (6.2).
  async function purchasesAvailable() {
    if (!enabled || salesPaused || !ctx?.checkoutEnabled || !configured() || !store.keyReady() || !store.available()) return false;
    if (!(await ctx.ensureBillingCatalog())) return false;
    return ensureCatalogValidated();
  }

  // The `gifts` key of GET /api/billing/config, or null while gifts are not live.
  async function publicConfig() {
    if (!live()) return null;
    const purchases = await purchasesAvailable();
    return {
      enabled: true,
      redeemOnly: redeemOnly(),
      purchases,
      tax: purchases && Boolean(ctx?.automaticTax),
      plans: purchases ? GIFT_PLANS.map((plan) => ({
        id: plan.id, label: plan.label, months: plan.months, display: money(catalog.amounts[plan.id]),
      })) : [],
    };
  }

  // ---- gift time and the Jam Pass merge (5.6)

  function coverage(profileId) {
    try { return ctx?.coverage?.(profileId) || { covers: false, endMs: null }; } catch { return { covers: false, endMs: null }; }
  }

  // The gift part of /api/billing/me, or null when the account has no gift time to show.
  function statusFor(profileId, subscription) {
    const holder = store.available() ? store.holder(profileId) : null;
    if (!holder) return null;
    const cover = coverage(profileId);
    const projection = store.project(profileId, cover);
    if (projection.state === 'none') return null;
    if (projection.state === 'ended' && now() - projection.endedAt > 14 * DAY) return null;
    const pending = Boolean(ctx?.profileGate?.(profileId)?.deletionPending);
    const running = projection.state === 'running';
    const aiPaid = running && holder.allLive !== false && !pending;
    return {
      active: Boolean(subscription.active) || running || projection.state === 'saved',
      aiColoringPaid: Boolean(subscription.aiColoringPaid) || aiPaid,
      source: subscription.active ? 'subscription' : running ? 'gift' : null,
      gift: {
        state: projection.state,
        until: running ? projection.until : null,
        savedMonths: projection.savedMonths,
        savedDays: Math.round(projection.savedMs / DAY),
        endingSoon: running && projection.until - now() <= 7 * DAY,
        endedAt: projection.state === 'ended' ? projection.endedAt : null,
        test: holder.allLive === false,
        ...(projection.state === 'saved' && cover.endMs ? { takesOverAt: cover.endMs } : {}),
      },
    };
  }

  // Gift time that pays for the AI features: running, live-mode gifts only (D14).
  function aiPaidUntil(profileId) {
    const holder = store.available() ? store.holder(profileId) : null;
    if (!holder || holder.allLive === false || ctx?.profileGate?.(profileId)?.deletionPending) return 0;
    const projection = store.project(profileId, coverage(profileId));
    return projection.state === 'running' ? projection.until : 0;
  }

  function settle(profileId) {
    try {
      const changed = store.settle(profileId, coverage(profileId));
      armTimer();
      return changed;
    } catch (error) {
      console.error('[gifts] Gift time settle failed:', errorCode(error));
      return false;
    }
  }

  // One timer for the earliest edge across holders: a running end, or the end of
  // the subscription that keeps saved time waiting (5.5).
  function armTimer() {
    if (!startTimers || !ctx) return;
    if (timer) clearTimeout(timer);
    timer = null;
    if (!store.available()) return;
    const at = now();
    let earliest = Infinity;
    for (const profileId of store.holderIds()) {
      const cover = coverage(profileId);
      const projection = store.project(profileId, cover);
      if (projection.state === 'running') earliest = Math.min(earliest, projection.until);
      else if (projection.state === 'saved' && Number(cover.endMs) > at) earliest = Math.min(earliest, cover.endMs);
    }
    if (!Number.isFinite(earliest)) return;
    timer = setTimeout(() => { timer = null; try { sweep(); } catch { /* logged inside */ } }, Math.min(MAX_DELAY, Math.max(0, earliest - at) + 50));
    timer.unref?.();
  }

  // Settle every holder and tell billing about any whose shape changed.
  function sweep() {
    if (!store.available()) return;
    for (const profileId of store.holderIds()) {
      let changed = false;
      try { changed = store.settle(profileId, coverage(profileId)); } catch (error) {
        console.error('[gifts] Gift time settle failed:', errorCode(error));
      }
      if (changed) ctx?.notify?.(profileId);
    }
    armTimer();
  }

  function scrub(profileId) {
    const result = store.scrub(profileId);
    accountAttempts.drop(profileId);
    armTimer();
    return result;
  }

  // ---- admin

  async function operationalStatus() {
    if (!anyConfiguration() && !store.hasRows()) return null;
    let mode = 'off';
    let reason = null;
    let validated = false;
    if (!store.available()) {
      mode = 'store_unreadable';
    } else if (enabled) {
      if (!configured()) { mode = 'misconfigured'; reason = 'incomplete_settings'; }
      else if (!store.keyReady()) { mode = 'misconfigured'; reason = 'code_key_missing'; }
      else if (!(validated = await ensureCatalogValidated())) { mode = 'misconfigured'; reason = catalog.error; }
      else if (!(await ctx.ensureBillingCatalog())) { mode = 'misconfigured'; reason = 'jam_pass_catalog_invalid'; }
      else if (salesPaused) { mode = 'paused'; reason = 'sales_paused'; }
      else if (!ctx.checkoutEnabled) { mode = 'paused'; reason = 'checkout_off'; }
      else mode = 'ready';
    } else if (store.hasHeld()) {
      mode = 'redeem_only';
    }
    const alerts = store.alerts();
    let holdersRunning = 0;
    let holdersSaved = 0;
    if (store.available()) {
      for (const profileId of store.holderIds()) {
        const state = store.project(profileId, coverage(profileId)).state;
        if (state === 'running') holdersRunning += 1;
        if (state === 'saved') holdersSaved += 1;
      }
    }
    return {
      mode, reason, catalogValidated: Boolean(validated), salesPaused, adaptivePricingParam,
      ...store.counts(), holdersRunning, holdersSaved,
      unmatchedPayments: alerts.unmatchedPayments || 0, erasedAccountPayments: alerts.erasedAccountPayments || 0,
      fraudWarnings: alerts.fraudWarnings || 0, refundsFailed: alerts.refundsFailed || 0, refundedAfterRedeem: alerts.refundedAfterRedeem || 0,
      disputedAfterRedeem: alerts.disputedAfterRedeem || 0, selfRedeemedDisputes: alerts.selfRedeemedDisputes || 0,
      notesRefused: alerts.notesRefused || 0, notesSevere: alerts.notesSevere || 0, attemptSpikes,
      lastAlertAt: alerts.lastAt || null, lastGiftEventAt: store.lastEventAt() || null,
    };
  }

  // ---- webhook

  function claims(event) {
    const type = String(event?.type || '');
    if (type.startsWith('checkout.session.')) {
      const object = event.data?.object;
      return object?.mode === 'payment' && object?.metadata?.kind === GIFT_KIND;
    }
    // Charge, refund and fraud-warning events are read where gift prices exist or any gift
    // was ever made, so a deployment that never sold one keeps today's routing (6.4), and a
    // refund still cancels a sold code after the gift prices were taken out (SEC2-4).
    return (PAYMENT_EVENT_TYPES.has(type) || FRAUD_EVENT_TYPES.has(type)) &&
      Boolean((productId && priceIds.month && priceIds.year) || store.hasRows());
  }

  function closeCheckout(profileId, sessionId) {
    if (!profileId || !sessionId) return;
    if (ctx.getGiftCheckout(profileId)?.sessionId === sessionId) ctx.setGiftCheckout(profileId, null);
  }

  async function chargeOf(paymentIntent) {
    const latest = paymentIntent?.latest_charge;
    if (!latest) return null;
    return typeof latest === 'string' ? ctx.stripe.charges.retrieve(latest) : latest;
  }

  async function warnedAbout(paymentIntentId) {
    const list = ctx.stripe.radar?.earlyFraudWarnings?.list;
    if (typeof list !== 'function') return false;
    try {
      const found = await ctx.stripe.radar.earlyFraudWarnings.list({ payment_intent: paymentIntentId, limit: 1 });
      return Boolean(found?.data?.length);
    } catch (error) {
      // A key without Radar read must not stop refunds and disputes from voiding codes.
      console.error('[gifts] Early fraud warning read failed:', errorCode(error));
      return false;
    }
  }

  // Apply Stripe's current refund, dispute and fraud-warning numbers (6.7). `read` is the
  // store ticket taken before the PaymentIntent was read.
  async function reconcile(paymentIntent, { warned = false, read = null } = {}) {
    const charge = await chargeOf(paymentIntent);
    if (!charge) return { changed: false };
    let disputeStatus = null;
    if (charge.disputed) {
      const listed = await ctx.stripe.disputes.list({ payment_intent: paymentIntent.id, limit: 1 });
      disputeStatus = listed?.data?.[0]?.status || null;
    }
    const fraudWarning = warned || await warnedAbout(paymentIntent.id);
    return store.syncPayment(giftPaymentKey(paymentIntent.id), {
      refunded: Number.isSafeInteger(charge.amount_refunded) ? charge.amount_refunded : null, disputeStatus, fraudWarning, read,
    });
  }

  // Every reconcile of one payment, from a charge, refund or fraud-warning event or from the grant,
  // runs under one lock, `gift:<paymentKey>`, and reads Stripe inside it, so each holder sees a state
  // at least as new as the one before; the store's read ticket also drops a read that began before
  // the one already applied (SEC3-1). The grant calls this while holding the buyer's lock (always in
  // that order, buyer then payment; nothing takes them the other way round). Resolves { gift: false }
  // for a PaymentIntent of another kind.
  async function syncFromStripe(paymentIntentId, { warned = false, requireStore = false } = {}) {
    return ctx.withProfileLock(`gift:${giftPaymentKey(paymentIntentId)}`, async () => {
      const read = store.beginPaymentRead();
      const paymentIntent = await ctx.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
      if (paymentIntent?.metadata?.kind !== GIFT_KIND) return { gift: false };
      // An unreadable store cannot cancel a code: answer 500 so Stripe sends the event again.
      if (requireStore && !store.available()) throw new Error('gift_store_unavailable');
      await reconcile(paymentIntent, { warned, read });
      return { gift: true };
    });
  }

  function sessionProblem(session) {
    const items = session?.line_items?.data;
    const profileId = ctx.cleanProfileId(session?.client_reference_id);
    if (session?.mode !== 'payment' || session.metadata?.kind !== GIFT_KIND) return { code: 'not_gift' };
    if (!profileId || ctx.cleanProfileId(session.metadata?.profile_id) !== profileId) return { code: 'profile_mismatch' };
    if (!Array.isArray(items) || items.length !== 1 || items[0]?.quantity !== 1) return { code: 'line_items' };
    const plan = planByPrice.get(idOf(items[0].price));
    if (!plan) return { code: 'unknown_price' };
    if (session.amount_subtotal !== plan.cents || session.currency !== 'usd') return { code: 'amount_mismatch' };
    if (Number(session.total_details?.amount_discount) > 0) return { code: 'discounted' };
    return { code: null, plan, profileId };
  }

  // A paid gift session that made no gift: the owner refunds it by hand (counted once per payment).
  function alert(session, paymentKeyValue, field, why) {
    console.error('[gifts] Gift payment needs a manual refund in Stripe:', why);
    if (session?.livemode !== true) return;
    try { store.noteAlert(paymentKeyValue, field); } catch { /* the log line stands */ }
  }

  // The one grant path, for the webhook and for confirm (6.5). Call it holding the
  // buyer's lock with a session retrieved fresh with its line items.
  async function grantSession(session) {
    const paymentIntentId = idOf(session?.payment_intent);
    const paymentKeyValue = paymentIntentId ? giftPaymentKey(paymentIntentId) : giftSessionKey(String(session?.id || ''));
    // A payment that already made a gift is answered with that gift before any other check: a
    // late or repeated completion after the buyer deleted their account (or after the gift
    // prices were changed) is never a payment that "needs a manual refund" (SEC2-2).
    const made = store.findPaid(paymentKeyValue, giftSessionKey(String(session?.id || '')));
    if (made) {
      if (paymentIntentId) await syncFromStripe(paymentIntentId);
      if (made.buyer) closeCheckout(made.buyer, session.id);
      return { giftId: made.id, test: made.live !== true, created: false };
    }
    const checked = sessionProblem(session);
    if (checked.code) {
      if (checked.code !== 'not_gift' && session?.payment_status === 'paid') alert(session, paymentKeyValue, 'unmatchedPayments', checked.code);
      return { problem: checked.code };
    }
    const { plan, profileId } = checked;
    if (session.payment_status !== 'paid') return { problem: 'payment_pending' };
    if (!paymentIntentId) throw new Error('gift_session_without_payment_intent');
    const gate = ctx.profileGate(profileId);
    if (gate.erased || gate.deletionPending) {
      alert(session, paymentKeyValue, 'erasedAccountPayments', 'erased account');
      return { problem: 'account_deleted' };
    }
    if (gate.customerId && idOf(session.customer) !== gate.customerId) {
      alert(session, paymentKeyValue, 'unmatchedPayments', 'customer mismatch');
      return { problem: 'customer_mismatch' };
    }
    const paymentIntent = await ctx.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    if (paymentIntent?.metadata?.kind !== GIFT_KIND || ctx.cleanProfileId(paymentIntent.metadata.profile_id) !== profileId) {
      alert(session, paymentKeyValue, 'unmatchedPayments', 'payment metadata mismatch');
      return { problem: 'payment_mismatch' };
    }
    const minted = store.mint({
      paymentKey: paymentKeyValue, sessionKey: giftSessionKey(session.id), plan: plan.id, cents: session.amount_subtotal,
      live: session.livemode === true, buyer: profileId, gate,
    });
    if (minted.error === 'account_deleted') {
      alert(session, paymentKeyValue, 'erasedAccountPayments', 'erased account');
      return { problem: 'account_deleted' };
    }
    if (minted.error === 'code_key_missing') {
      alert(session, paymentKeyValue, 'unmatchedPayments', 'code key missing');
      return { problem: 'code_key_missing' };
    }
    if (minted.error) throw Object.assign(new Error('gift_store_unavailable'), { code: minted.error });
    // A refund, dispute or fraud warning Stripe recorded before this grant applies now, read
    // again under the payment's lock (a charge event may have come in since the read above).
    await syncFromStripe(paymentIntentId);
    closeCheckout(profileId, session.id);
    return { giftId: minted.gift.id, test: minted.gift.live !== true, created: minted.created };
  }

  // Throws on any Stripe read or store write failure, so billing answers 500 and Stripe retries.
  async function handleEvent(event) {
    if (!ctx?.stripe) throw new Error('billing_not_configured');
    const object = event.data?.object || {};
    const type = String(event.type);
    if (type.startsWith('checkout.session.')) {
      const profileId = ctx.cleanProfileId(object.client_reference_id) || ctx.cleanProfileId(object.metadata?.profile_id);
      if (SESSION_CLOSED_TYPES.has(type)) {
        if (profileId) await ctx.withProfileLock(profileId, async () => closeCheckout(profileId, object.id));
      } else if (SESSION_PAID_TYPES.has(type)) {
        const session = await ctx.stripe.checkout.sessions.retrieve(object.id, { expand: ['line_items'] });
        const owner = ctx.cleanProfileId(session?.client_reference_id);
        if (!owner) {
          if (session?.payment_status === 'paid') {
            alert(session, giftPaymentKey(idOf(session.payment_intent) || session.id), 'unmatchedPayments', 'profile_mismatch');
          }
        } else {
          await ctx.withProfileLock(owner, () => grantSession(session));
        }
      }
      store.noteEvent();
      return;
    }
    if (!PAYMENT_EVENT_TYPES.has(type) && !FRAUD_EVENT_TYPES.has(type)) return;
    const warned = FRAUD_EVENT_TYPES.has(type);
    let paymentIntentId = idOf(object.payment_intent);
    if (!paymentIntentId && object.charge) {
      const charge = await ctx.stripe.charges.retrieve(idOf(object.charge));
      paymentIntentId = idOf(charge?.payment_intent);
    }
    if (!paymentIntentId) return;
    // The payment's own lock, whoever bought it and whether or not they deleted their
    // account since: the grant takes the same one (SEC3-1).
    const { gift } = await syncFromStripe(paymentIntentId, { warned, requireStore: true });
    if (gift) store.noteEvent();
  }

  // ---- routes (registered by billing after the JSON parser)

  function registerRoutes(app) {
    const { BillingHttpError } = ctx;
    const noStore = (res) => res.set('Cache-Control', 'private, no-store').vary('Authorization');
    // Not live: fall through to the app's own 404, byte for byte as before gifts.
    const gate = (handler) => (req, res, next) => {
      if (!live()) return next();
      noStore(res);
      return handler(req, res, next);
    };
    const profileOf = async (req) => ctx.cleanProfileId((await ctx.identityFrom(req))?.profileId);
    const siteFailure = () => {
      const at = now();
      siteFailures = siteFailures.filter((t) => at - t < 60 * MIN);
      siteFailures.push(at);
      if (siteFailures.length === 501) attemptSpikes += 1;
      if (siteFailures.length > 2000) siteFailures = siteFailures.slice(-600);
    };
    const failAttempt = (ip, profileId) => {
      ipAttempts.fail(ip);
      if (profileId) accountAttempts.fail(profileId);
      siteFailure();
    };
    const lockedFor = (ip, profileId) => Math.max(ipAttempts.retryAfterSec(ip), profileId ? accountAttempts.retryAfterSec(profileId) : 0);

    app.post('/api/gifts/checkout', gate(async (req, res) => {
      if (!(await purchasesAvailable())) {
        return res.status(redeemOnly() ? 404 : 503).json({ error: redeemOnly() ? 'not found' : 'purchases_unavailable' });
      }
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`gift-checkout:${profileId}`, 6, MIN)) return res.status(429).json({ error: 'slow_down' });
      if (req.body?.adultConfirmed !== true || req.body?.termsVersion !== ctx.termsVersion) {
        return res.status(400).json({ error: 'adult_confirmation_required' });
      }
      const plan = typeof req.body?.plan === 'string' ? giftPlan(req.body.plan) : null;
      if (!plan) return res.status(400).json({ error: 'unknown_plan' });

      try {
        const result = await ctx.withProfileLock(profileId, async () => {
          const profile = ctx.profileGate(profileId);
          if (profile.erased) throw new BillingHttpError(410, 'account_deleted');
          if (profile.deletionPending) throw new BillingHttpError(409, 'account_deletion_pending');
          if (store.buyerLock(profileId)) throw new BillingHttpError(423, 'purchases_locked');
          const counts = store.buyerCounts(profileId);
          if (counts.madeToday >= GIFT_LIMITS.dailyPurchases) throw new BillingHttpError(429, 'daily_gift_limit');
          if (counts.unredeemed >= GIFT_LIMITS.unredeemedPerBuyer) throw new BillingHttpError(409, 'too_many_unredeemed');

          ctx.recordTermsAcceptance(profileId);
          const customerId = await ctx.getOrCreateCustomer(profileId);

          // One open gift checkout per account: reuse it for the same plan, expire it for the other.
          const open = ctx.getGiftCheckout(profileId);
          if (open?.sessionId && Number(open.expiresAtMs) > now()) {
            let existing = null;
            try {
              existing = await ctx.stripe.checkout.sessions.retrieve(open.sessionId);
            } catch (error) {
              if (error?.code !== 'resource_missing') throw error;
            }
            if (existing?.status === 'open' && open.plan === plan.id && existing.url) return { url: existing.url };
            if (existing?.status === 'open') {
              try {
                await ctx.stripe.checkout.sessions.expire(existing.id);
              } catch {
                const again = await ctx.stripe.checkout.sessions.retrieve(existing.id);
                if (again?.status === 'open') throw new BillingHttpError(409, 'checkout_in_progress');
              }
            }
          }
          if (open) ctx.setGiftCheckout(profileId, null);

          const idempotencyKey = `drawesome-gift-checkout-v1-${randomUUID()}`;
          const expiresAt = Math.floor(now() / 1000) + GIFT_CHECKOUT_TTL_SECONDS;
          const metadata = { kind: GIFT_KIND, profile_id: profileId, plan: plan.id };
          ctx.setGiftCheckout(profileId, { plan: plan.id, idempotencyKey, createdAt: now(), expiresAtMs: expiresAt * 1000 });
          const params = {
            mode: 'payment',
            customer: customerId,
            client_reference_id: profileId,
            line_items: [{ price: priceIds[plan.id], quantity: 1 }],
            automatic_tax: { enabled: Boolean(ctx.automaticTax) },
            ...(ctx.automaticTax ? { customer_update: { address: 'auto' } } : {}),
            custom_text: { submit: { message: GIFT_CHECKOUT_NOTE } },
            payment_intent_data: {
              metadata,
              ...(statementSuffix ? { statement_descriptor_suffix: statementSuffix } : {}),
            },
            metadata,
            expires_at: expiresAt,
            success_url: `${ctx.publicOrigin}/gift/thanks?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${ctx.publicOrigin}/gift/buy?checkout=canceled`,
          };
          // Charge in US dollars only: Adaptive Pricing would charge some buyers in
          // another currency, which the grant then refuses (6.3). A refused optional
          // parameter is retried without it, under its own idempotency key.
          let withAdaptive = adaptivePricingParam;
          let withBrand = Boolean(ctx.displayName);
          let session = null;
          for (let attempt = 0; attempt < 3 && !session; attempt += 1) {
            const body = {
              ...params,
              ...(withAdaptive ? { adaptive_pricing: { enabled: false } } : {}),
              ...(withBrand ? { branding_settings: { display_name: ctx.displayName } } : {}),
            };
            const suffix = `${withAdaptive ? '' : ':noadaptive'}${withBrand || !ctx.displayName ? '' : ':nobrand'}`;
            try {
              session = await ctx.stripe.checkout.sessions.create(body, { idempotencyKey: idempotencyKey + suffix });
            } catch (error) {
              const param = String(error?.param || '');
              if (withAdaptive && param.startsWith('adaptive_pricing')) {
                withAdaptive = false;
                adaptivePricingParam = false;
                console.error('[gifts] Checkout adaptive_pricing refused, retrying without it:', errorCode(error));
              } else if (withBrand && param.startsWith('branding_settings')) {
                withBrand = false;
                console.error('[gifts] Checkout display name refused, retrying without it:', errorCode(error));
              } else {
                throw error;
              }
            }
          }
          if (!session?.url || !session.id) throw new Error('checkout_session_missing_url');
          ctx.setGiftCheckout(profileId, {
            sessionId: session.id, plan: plan.id, idempotencyKey,
            expiresAtMs: Number(session.expires_at) ? session.expires_at * 1000 : expiresAt * 1000,
          });
          return { url: session.url };
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        console.error('[gifts] Checkout creation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_failed' });
      }
    }));

    // The success page's fast path; the webhook makes the same gift if this never runs.
    app.post('/api/gifts/checkout/confirm', gate(async (req, res) => {
      if (!configured()) return res.status(503).json({ error: 'billing_not_configured' });
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`gift-confirm:${profileId}`, 12, MIN)) return res.status(429).json({ error: 'slow_down' });
      const sessionId = typeof req.body?.sessionId === 'string' && SESSION_ID.test(req.body.sessionId) ? req.body.sessionId : null;
      if (!sessionId) return res.status(400).json({ error: 'invalid_checkout_session' });

      try {
        const result = await ctx.withProfileLock(profileId, async () => {
          const profile = ctx.profileGate(profileId);
          if (profile.erased) throw new BillingHttpError(410, 'account_deleted');
          if (profile.deletionPending) throw new BillingHttpError(409, 'account_deletion_pending');
          const session = await ctx.stripe.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
          if (!session?.id) throw new BillingHttpError(404, 'checkout_session_not_found');
          if (session.mode !== 'payment' || session.metadata?.kind !== GIFT_KIND) throw new BillingHttpError(400, 'invalid_checkout_session');
          const owner = ctx.cleanProfileId(session.client_reference_id) || ctx.cleanProfileId(session.metadata?.profile_id);
          if (owner !== profileId) throw new BillingHttpError(403, 'checkout_session_not_owned');
          const sessionCustomer = idOf(session.customer);
          if (profile.customerId && (!sessionCustomer || sessionCustomer !== profile.customerId)) {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }
          if (session.status !== 'complete') throw new BillingHttpError(409, 'checkout_not_complete');
          if (session.payment_status !== 'paid') throw new BillingHttpError(409, 'payment_pending');
          const granted = await grantSession(session);
          if (granted.problem === 'account_deleted') throw new BillingHttpError(410, 'account_deleted');
          if (['customer_mismatch', 'profile_mismatch', 'payment_mismatch'].includes(granted.problem)) {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }
          if (granted.problem === 'payment_pending') throw new BillingHttpError(409, 'payment_pending');
          if (granted.problem) throw new Error('gift_session_not_granted');
          return { giftId: granted.giftId, test: granted.test };
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        if (error?.code === 'resource_missing') return res.status(404).json({ error: 'checkout_session_not_found' });
        console.error('[gifts] Checkout confirmation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_confirmation_failed' });
      }
    }));

    app.get('/api/gifts/mine', gate(async (req, res) => {
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      const fields = ['id', 'plan', 'label', 'status', 'voidReason', 'test', 'createdAt', 'redeemedAt', 'voidedAt', 'hasNote', 'to'];
      const gifts = store.list(profileId).map((gift) => Object.fromEntries(fields.map((field) => [field, gift[field]])));
      return res.json({ gifts });
    }));

    app.get('/api/gifts/mine/:giftId', gate(async (req, res) => {
      const giftId = String(req.params.giftId || '');
      if (!GIFT_ID.test(giftId)) return res.status(404).json({ error: 'not_found' });
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`gift-card:${profileId}`, 60, MIN)) return res.status(429).json({ error: 'slow_down' });
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      const card = store.card(giftId, profileId);
      if (!card) return res.status(404).json({ error: 'not_found' });
      const { months, ...rest } = card;
      return res.json({ ...rest, months, code: card.code ? formatGiftCode(card.code) : null });
    }));

    app.put('/api/gifts/mine/:giftId/note', gate(async (req, res) => {
      const giftId = String(req.params.giftId || '');
      if (!GIFT_ID.test(giftId)) return res.status(404).json({ error: 'not_found' });
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`gift-note:${profileId}`, 20, 60 * MIN)) return res.status(429).json({ error: 'slow_down' });
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      const card = store.card(giftId, profileId);
      if (!card) return res.status(404).json({ error: 'not_found' });
      if (!card.editable) return res.status(409).json({ error: 'gift_not_editable' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const limits = { to: GIFT_LIMITS.noteNameMax, from: GIFT_LIMITS.noteNameMax, message: GIFT_LIMITS.noteMessageMax };
      const note = {};
      const refuse = (field, reason, report = false) => {
        try { store.noteAlert(null, 'notesRefused'); } catch { /* counted best effort */ }
        if (report) {
          try { store.noteAlert(null, 'notesSevere'); } catch { /* counted best effort */ }
          const day = new Date(now()).toISOString().slice(0, 10);
          if (noteReports.get(giftId) !== day && typeof fileReport === 'function') {
            noteReports.set(giftId, day);
            // The gift id only: never the refused words or a name.
            try { fileReport({ room: 'GIFTS', reason: `gift note refused for a severe word (gift ${giftId})`, reporterName: 'gift-filter', source: 'auto' }); } catch { /* best effort */ }
          }
        }
        return res.status(400).json({ error: 'note_refused', field, reason });
      };
      for (const field of ['to', 'from', 'message']) {
        const value = body[field];
        if (value != null && typeof value !== 'string') return res.status(400).json({ error: 'note_refused', field, reason: 'too_long' });
        const text = String(value || '').trim();
        if (!text) { note[field] = ''; continue; }
        if ([...text].length > limits[field] * 2 || (!checkText && [...text].length > limits[field])) return refuse(field, 'too_long');
        const checked = checkText ? checkText(text, { max: limits[field] }) : { ok: true, text };
        if (!checked.ok) return refuse(field, checked.reason === 'empty' ? 'flagged' : checked.reason === 'lure' ? 'flagged' : checked.reason, checked.report === true);
        note[field] = checked.text;
      }
      const joined = [note.to, note.from, note.message].filter(Boolean).join(' \n ');
      if (joined && checkText) {
        const checked = checkText(joined, { max: GIFT_LIMITS.noteJoinedMax });
        if (!checked.ok) return refuse('all', checked.reason === 'empty' || checked.reason === 'lure' ? 'flagged' : checked.reason, checked.report === true);
      }
      const saved = store.setNote(giftId, profileId, note);
      if (saved.error === 'gift_not_editable') return res.status(409).json({ error: 'gift_not_editable' });
      if (saved.error) return res.status(404).json({ error: 'not_found' });
      return res.json({ note: saved.note });
    }));

    app.post('/api/gifts/preview', gate(async (req, res) => {
      const ip = attemptIpKey(clientIp(req));
      if (!ctx.rateOk(`gift-code-ip:${ip}`, 30, MIN)) return res.status(429).json({ error: 'slow_down' });
      const locked = ipAttempts.retryAfterSec(ip);
      if (locked) return res.status(423).json({ error: 'too_many_attempts', retryAfterSec: locked });
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      const code = normalizeGiftCode(req.body?.code);
      if (!code) {
        failAttempt(ip, null);
        return res.status(400).json({ error: 'invalid_code' });
      }
      const viewer = req.headers.authorization ? await profileOf(req) : null;
      const preview = store.preview(code, viewer);
      if (preview.error === 'gift_not_found') {
        failAttempt(ip, null);
        return res.status(404).json({ error: 'gift_not_found' });
      }
      if (preview.error) return res.status(503).json({ error: 'unavailable' });
      return res.json(preview);
    }));

    app.post('/api/gifts/redeem', gate(async (req, res) => {
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      const ip = attemptIpKey(clientIp(req));
      if (!ctx.rateOk(`gift-code-ip:${ip}`, 30, MIN)) return res.status(429).json({ error: 'slow_down' });
      const locked = lockedFor(ip, profileId);
      if (locked) return res.status(423).json({ error: 'too_many_attempts', retryAfterSec: locked });
      if (req.body?.adultConfirmed !== true || req.body?.termsVersion !== ctx.termsVersion) {
        return res.status(400).json({ error: 'adult_confirmation_required' });
      }
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      const code = normalizeGiftCode(req.body?.code);
      if (!code) {
        failAttempt(ip, profileId);
        return res.status(400).json({ error: 'invalid_code' });
      }
      let result;
      try {
        result = store.redeem({
          code, profileId, coverage: coverage(profileId), gate: ctx.profileGate(profileId), termsVersion: ctx.termsVersion,
        });
      } catch (error) {
        console.error('[gifts] Unwrap failed:', errorCode(error));
        return res.status(503).json({ error: 'unavailable' });
      }
      if (result.error) {
        if (result.error === 'gift_not_found') failAttempt(ip, profileId);
        const status = { gift_not_found: 404, gift_already_redeemed: 409, gift_canceled: 410, account_deleted: 410,
          account_deletion_pending: 409, unavailable: 503 }[result.error] || 400;
        return res.status(status).json({ error: result.error });
      }
      if (!result.already) {
        armTimer();
        ctx.notify(profileId);
      }
      const cover = coverage(profileId);
      const projection = store.project(profileId, cover);
      const gift = {
        state: projection.state, until: projection.state === 'running' ? projection.until : null,
        savedMonths: projection.savedMonths, savedDays: Math.round(projection.savedMs / DAY),
        ...(projection.state === 'saved' && cover.endMs ? { takesOverAt: cover.endMs } : {}),
      };
      if (result.already) return res.json({ redeemed: true, already: true, label: result.label, gift });
      return res.json({
        redeemed: true, already: false, label: result.label, months: result.months, test: result.test, note: result.note,
        stacked: result.stacked === true, gift,
      });
    }));
  }

  // POST /api/admin/gifts/lookup (7.10): answers while the switch is on or the store holds any gift or gift
  // time (sold before the switch went off, refunds can still arrive). Otherwise, as before gifts, it falls
  // through to the app's own 404 before the admin check (12.2).
  function registerAdmin(app, adminGuard) {
    app.post('/api/admin/gifts/lookup', (req, res, next) => {
      if (!enabled && !store.hasRows()) return next();
      if (!adminGuard(req, res)) return undefined;
      res.set('Cache-Control', 'private, no-store');
      if (ctx?.rateOk && !ctx.rateOk('gift-admin-lookup', 30, MIN)) return res.status(429).json({ error: 'slow_down' });
      const paymentIntent = typeof req.body?.paymentIntent === 'string' ? req.body.paymentIntent.trim() : '';
      if (!PAYMENT_INTENT_ID.test(paymentIntent)) return res.status(400).json({ error: 'invalid_payment_intent' });
      if (!store.available()) return res.status(503).json({ error: 'unavailable' });
      return res.json(store.lookupPayment(giftPaymentKey(paymentIntent)));
    });
  }

  function stop() {
    if (timer) clearTimeout(timer);
    if (sweeper) clearInterval(sweeper);
    timer = null;
    sweeper = null;
  }

  return {
    attach, claims, handleEvent, registerRoutes, registerAdmin, publicConfig, operationalStatus, ensureCatalogValidated,
    statusFor, aiPaidUntil, settle, sweep, scrub, live, redeemOnly, enabled: () => enabled, stop,
    purchasesAvailable,
  };
}
