// Coloring-page credit packs: the purchase side of page credits.
//
// One-time Stripe Checkout Sessions on three pre-created Prices, bought by a
// signed-in adult (the same adult confirmation and terms version as Jam Pass),
// granted into the ledger (server/coloringCredits.js) only from a freshly
// retrieved, paid, live-mode session whose single line item is a verified
// pack Price. The number of credits always comes from CREDIT_PACKS by Price
// id, never from metadata. Refunds and disputes are reconciled from Stripe's
// own cumulative numbers on every charge event and right after every grant.
//
// Shipped switched off: buying needs COLORING_CREDITS_PURCHASES_ENABLED,
// STRIPE_CHECKOUT_ENABLED, the spend switch and a verified catalog. Turning
// purchases off never stops confirm, webhooks, refunds or disputes.
//
// This module attaches to server/billing.js (`creditPacks` option): billing
// owns the Stripe client, the webhook endpoint, the per-profile lock, the
// customer record and account deletion. Credits never touch Drops.
import { createHash, randomUUID } from 'crypto';
import { CREDIT_LIMITS, CREDIT_PACKS, creditPack, perPageLabel } from '../src/data/coloringCredits.js';

export const CREDIT_KIND = 'coloring_credits';
// The fine print from the Credits page, one sentence shorter (refund requests go through /contact).
export const CREDIT_CHECKOUT_NOTE = 'Credits are for making coloring pages on Drawesome. They don’t expire, have no ' +
  'cash value, and can’t be traded, given to someone else or turned into Drops. You only use a credit when you get a page.';
// Stripe accepts expires_at from 30 minutes to 24 hours after creation; an hour
// leaves room for the request's own travel time.
export const CREDIT_CHECKOUT_TTL_SECONDS = 3600;
const CHARGE_EVENT_TYPES = new Set([
  'charge.refunded', 'charge.refund.updated',
  'charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed',
]);
const SESSION_PAID_TYPES = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const SESSION_CLOSED_TYPES = new Set(['checkout.session.async_payment_failed', 'checkout.session.expired']);

const isOn = (value) => /^(1|true|yes)$/i.test(String(value || ''));
const idOf = (value) => (typeof value === 'string' ? value : value?.id || null);
const money = (cents) => '$' + (cents / 100).toFixed(2);
const alertKey = (value) => createHash('sha256').update('drawesome-credit-alert-v1:' + String(value)).digest('hex').slice(0, 32);

// "<account prefix>* DRAWESOME" on card statements. Stripe allows letters,
// digits, spaces and a little punctuation, and needs at least one letter.
export function statementSuffixFrom(value) {
  const text = String(value ?? 'DRAWESOME').replace(/[^A-Za-z0-9 .,-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 22).trim();
  return /[A-Za-z]/.test(text) ? text : '';
}

function errorCode(error) {
  return String(error?.code || error?.type || error?.message || error?.name || 'stripe_error').slice(0, 80);
}

export function createCreditPacks({ env = process.env, credits, spendEnabled = false, now = Date.now, storeUse = null } = {}) {
  if (!credits) throw new Error('createCreditPacks needs the credits ledger');
  const purchasesFlag = isOn(env.COLORING_CREDITS_PURCHASES_ENABLED);
  const productId = String(env.STRIPE_PRODUCT_CREDITS || '').trim();
  const priceIds = Object.fromEntries(CREDIT_PACKS.map((pack) => [pack.id, String(env[pack.priceEnv] || '').trim()]));
  const packByPrice = new Map(CREDIT_PACKS.filter((pack) => priceIds[pack.id]).map((pack) => [priceIds[pack.id], pack]));
  const statementSuffix = statementSuffixFrom(env.STRIPE_STATEMENT_SUFFIX);
  let ctx = null;
  let catalog = { checked: false, checkedAt: 0, ok: false, error: null, amounts: null };
  let validating = null;

  // Billing hands over its Stripe client and helpers once it has made them.
  function attach(context) {
    ctx = context;
  }

  // Product and all three distinct Prices set, and billing able to take the webhook.
  function configured() {
    const ids = Object.values(priceIds);
    return Boolean(ctx?.stripe && ctx.webhookReady && ctx.publicOrigin && productId &&
      ids.every(Boolean) && new Set(ids).size === ids.length);
  }

  function anyConfiguration() {
    return Boolean(productId || Object.values(priceIds).some(Boolean) || purchasesFlag);
  }

  function storeNearlyFull() {
    try { return Boolean(storeUse?.()?.nearlyFull); } catch { return true; }
  }

  // Each pack Price must be an active one-time USD price of exactly the pack's
  // amount on the credits Product. Cached like the Jam Pass catalog: a good
  // answer holds for the process, a bad one is retried after five minutes.
  async function ensureCatalogValidated() {
    if (!configured()) return false;
    if (catalog.checked && (catalog.ok || now() - catalog.checkedAt < 5 * 60000)) return catalog.ok;
    if (validating) return validating;
    validating = (async () => {
      try {
        const amounts = {};
        for (const pack of CREDIT_PACKS) {
          const price = await ctx.stripe.prices.retrieve(priceIds[pack.id], { expand: ['product'] });
          const product = price?.product;
          if (price?.active !== true || price.type !== 'one_time' || price.recurring || price.currency !== 'usd' ||
              price.unit_amount !== pack.cents || (price.billing_scheme && price.billing_scheme !== 'per_unit') ||
              price.transform_quantity || idOf(product) !== productId ||
              (product && typeof product === 'object' && product.active !== true)) {
            throw new Error(`invalid_${pack.id}_price`);
          }
          amounts[pack.id] = price.unit_amount;
        }
        catalog = { checked: true, checkedAt: now(), ok: true, error: null, amounts };
      } catch (error) {
        catalog = { checked: true, checkedAt: now(), ok: false, error: errorCode(error), amounts: null };
        console.error('[credits] Stripe credit pack catalog validation failed:', catalog.error);
      } finally {
        validating = null;
      }
      return catalog.ok;
    })();
    return validating;
  }

  function switchesOn() {
    return Boolean(spendEnabled && ctx?.checkoutEnabled && purchasesFlag);
  }

  // Are packs on sale right now? Answers from the cached catalog check (the
  // studio's GET is synchronous) and starts a check when one is due.
  function purchasesOpen() {
    if (!switchesOn() || !configured()) return false;
    if (!catalog.checked || (!catalog.ok && now() - catalog.checkedAt >= 5 * 60000)) {
      ensureCatalogValidated().catch(() => {});
    }
    return catalog.ok && !storeNearlyFull();
  }

  async function purchasesAvailable() {
    if (!switchesOn()) return false;
    return (await ensureCatalogValidated()) && !storeNearlyFull();
  }

  // The coloringCredits key of GET /api/billing/config. Prices come from the
  // Stripe-verified amounts and appear only while packs are on sale.
  async function publicConfig() {
    const off = { enabled: Boolean(spendEnabled), purchases: false, maxBalance: CREDIT_LIMITS.maxBalance, tax: false, packs: [] };
    if (!(await purchasesAvailable())) return off;
    return {
      enabled: true,
      purchases: true,
      maxBalance: CREDIT_LIMITS.maxBalance,
      tax: Boolean(ctx.automaticTax),
      packs: CREDIT_PACKS.map((pack) => ({
        id: pack.id, credits: pack.credits,
        display: money(catalog.amounts[pack.id]), perPage: perPageLabel(catalog.amounts[pack.id], pack.credits),
      })),
    };
  }

  // For GET /api/admin/billing.
  async function operationalStatus() {
    const validated = await ensureCatalogValidated();
    let mode = 'off';
    let reason = null;
    if (validated) {
      if (!spendEnabled) reason = 'spending_off';
      else if (!ctx.checkoutEnabled) reason = 'checkout_off';
      else if (!purchasesFlag) reason = 'purchases_off';
      else if (storeNearlyFull()) reason = 'store_nearly_full';
      mode = reason ? 'paused' : 'ready';
    } else if (anyConfiguration()) {
      mode = 'misconfigured';
      reason = configured() ? catalog.error : 'incomplete_settings';
    }
    const alerts = ctx?.creditAlerts?.() || {};
    return {
      mode,
      reason,
      catalogValidated: Boolean(validated),
      purchasesEnabled: purchasesFlag,
      erasedAccountPayments: Number(alerts.erasedAccountPayments) || 0,
      unmatchedPayments: Number(alerts.unmatchedPayments) || 0,
      lastAlertAt: Number(alerts.lastAt) || null,
      lastCreditEventAt: Number(ctx?.lastCreditEventAt?.()) || null,
    };
  }

  // ---- webhook

  function claims(event) {
    const type = String(event?.type || '');
    if (type.startsWith('checkout.session.')) {
      const object = event.data?.object;
      return object?.mode === 'payment' && object?.metadata?.kind === CREDIT_KIND;
    }
    // Charge events are read only when credit packs exist on this deployment,
    // so a key without PaymentIntents read never turns a refund into retries.
    return CHARGE_EVENT_TYPES.has(type) && Boolean(productId && packByPrice.size);
  }

  function closeCheckout(profileId, sessionId) {
    if (!profileId || !sessionId) return;
    if (ctx.getCreditCheckout(profileId)?.sessionId === sessionId) ctx.setCreditCheckout(profileId, null);
  }

  async function disputeStatusOf(paymentIntentId, charge) {
    if (!charge?.disputed) return null;
    const listed = await ctx.stripe.disputes.list({ payment_intent: paymentIntentId, limit: 1 });
    return listed?.data?.[0]?.status || null;
  }

  async function chargeOf(paymentIntent) {
    const latest = paymentIntent?.latest_charge;
    if (!latest) return null;
    return typeof latest === 'string' ? ctx.stripe.charges.retrieve(latest) : latest;
  }

  // Bring a pack in line with its charge: refunds and disputes as Stripe
  // reports them now. A lost dispute also locks further purchases.
  async function reconcile(profileId, paymentIntent) {
    const charge = await chargeOf(paymentIntent);
    if (!charge || !Number.isSafeInteger(charge.amount) || charge.amount <= 0) return 0;
    const disputeStatus = await disputeStatusOf(paymentIntent.id, charge);
    const { changed } = credits.syncPayment(profileId, {
      paymentIntentId: paymentIntent.id, chargeAmount: charge.amount,
      amountRefunded: Number.isSafeInteger(charge.amount_refunded) ? charge.amount_refunded : 0, disputeStatus,
    });
    if (disputeStatus === 'lost') credits.lockPurchases(profileId);
    return changed;
  }

  // Why a session cannot grant, or null. Everything is read from the session
  // Stripe just returned; the pack comes from the Price id.
  function sessionProblem(session) {
    const items = session?.line_items?.data;
    const profileId = ctx.cleanProfileId(session?.client_reference_id);
    if (session?.mode !== 'payment' || session.metadata?.kind !== CREDIT_KIND) return { code: 'not_credits' };
    if (!profileId || ctx.cleanProfileId(session.metadata?.profile_id) !== profileId) return { code: 'profile_mismatch' };
    if (!Array.isArray(items) || items.length !== 1 || items[0]?.quantity !== 1) return { code: 'line_items' };
    const pack = packByPrice.get(idOf(items[0].price));
    if (!pack) return { code: 'unknown_price' };
    if (session.amount_subtotal !== pack.cents || session.currency !== 'usd') return { code: 'amount_mismatch' };
    return { code: null, pack, profileId };
  }

  // A paid pack that granted nothing: the owner refunds it by hand in Stripe.
  // kind "erased" (the account was deleted) or "unmatched" (it did not match
  // its account or the catalog). Counted once per payment.
  function alert(key, kind, why) {
    console.error('[credits] Payment needs a manual refund in Stripe:', why);
    ctx.noteCreditAlert(alertKey(key), kind);
  }

  // The one grant path, for the webhook and for confirm. Call it holding the
  // profile lock with a session retrieved fresh with its line items.
  // { granted, test, balance } or { granted: false, problem }.
  async function grantSession(session) {
    const checked = sessionProblem(session);
    if (checked.code) {
      if (checked.code !== 'not_credits' && session?.payment_status === 'paid' && session.livemode === true) {
        alert(idOf(session.payment_intent) || session.id, 'unmatched', checked.code);
      } else {
        console.error('[credits] Checkout session not granted:', checked.code);
      }
      return { granted: false, problem: checked.code };
    }
    const { pack, profileId } = checked;
    if (session.payment_status !== 'paid') return { granted: false, problem: 'payment_pending' };
    const paymentIntentId = idOf(session.payment_intent);
    if (!paymentIntentId) throw new Error('credit_session_without_payment_intent');
    const gate = ctx.profileGate(profileId);
    if (gate.erased || gate.deletionPending) {
      alert(paymentIntentId, 'erased', 'erased account');
      return { granted: false, problem: 'account_deleted' };
    }
    const sessionCustomer = idOf(session.customer);
    if (gate.customerId && sessionCustomer !== gate.customerId) {
      alert(paymentIntentId, 'unmatched', 'customer mismatch');
      return { granted: false, problem: 'customer_mismatch' };
    }
    const paymentIntent = await ctx.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    if (paymentIntent?.metadata?.kind !== CREDIT_KIND || ctx.cleanProfileId(paymentIntent.metadata.profile_id) !== profileId) {
      alert(paymentIntentId, 'unmatched', 'payment metadata mismatch');
      return { granted: false, problem: 'payment_mismatch' };
    }
    const base = { paymentIntentId, sessionId: session.id, packId: pack.id, cents: session.amount_subtotal };
    let result;
    try {
      if (session.livemode !== true) {
        // Stripe test mode exercises checkout without unlocking paid generation.
        const recorded = credits.recordTestPurchase(profileId, base);
        result = { granted: false, test: true, balance: recorded.balance };
      } else {
        const granted = credits.grant(profileId, { ...base, credits: pack.credits });
        // A refund or dispute Stripe processed before this grant is applied now.
        await reconcile(profileId, paymentIntent);
        result = { granted: granted.granted, test: false, balance: credits.view(profileId).balance };
      }
    } catch (error) {
      if (error?.code === 'account_deleted') {
        alert(paymentIntentId, 'erased', 'erased account');
        return { granted: false, problem: 'account_deleted' };
      }
      throw error;
    }
    closeCheckout(profileId, session.id);
    return result;
  }

  // Throws on any Stripe read or ledger write failure, so billing answers 500
  // and Stripe retries; returns once the event needs nothing more.
  async function handleEvent(event) {
    if (!ctx?.stripe) throw new Error('billing_not_configured');
    const object = event.data?.object || {};
    if (String(event.type).startsWith('checkout.session.')) {
      const profileId = ctx.cleanProfileId(object.client_reference_id) || ctx.cleanProfileId(object.metadata?.profile_id);
      if (SESSION_CLOSED_TYPES.has(event.type)) {
        if (profileId) await ctx.withProfileLock(profileId, async () => closeCheckout(profileId, object.id));
        return;
      }
      if (!SESSION_PAID_TYPES.has(event.type)) return;
      const session = await ctx.stripe.checkout.sessions.retrieve(object.id, { expand: ['line_items'] });
      const owner = ctx.cleanProfileId(session?.client_reference_id);
      if (!owner) {
        console.error('[credits] Checkout session not granted: profile_mismatch');
        return;
      }
      await ctx.withProfileLock(owner, () => grantSession(session));
      return;
    }
    if (!CHARGE_EVENT_TYPES.has(event.type)) return;
    const paymentIntentId = idOf(object.payment_intent);
    if (!paymentIntentId) return;
    // This first read only finds the account. Refunds and disputes change
    // the charge cumulatively, and two events can be answered out of order,
    // so the charge is read again inside the account's lock: each holder
    // then sees a state at least as new as the one before it.
    const found = await ctx.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    if (found?.metadata?.kind !== CREDIT_KIND) return;
    const profileId = ctx.cleanProfileId(found.metadata.profile_id);
    if (!profileId || ctx.profileGate(profileId).erased) return;
    await ctx.withProfileLock(profileId, async () => {
      const paymentIntent = await ctx.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
      if (paymentIntent?.metadata?.kind !== CREDIT_KIND || ctx.cleanProfileId(paymentIntent.metadata.profile_id) !== profileId) return;
      if (ctx.profileGate(profileId).erased) return;
      await reconcile(profileId, paymentIntent);
    });
  }

  // ---- routes (registered by billing after the JSON parser)

  function registerRoutes(app) {
    const { BillingHttpError } = ctx;
    const noStore = (res) => res.set('Cache-Control', 'private, no-store').vary('Authorization');

    app.post('/api/credits/checkout', async (req, res) => {
      noStore(res);
      if (!(await purchasesAvailable())) return res.status(503).json({ error: 'purchases_unavailable' });
      const identity = await ctx.identityFrom(req);
      const profileId = ctx.cleanProfileId(identity?.profileId);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`credits-checkout:${profileId}`, 6, 60000)) return res.status(429).json({ error: 'slow_down' });
      if (req.body?.adultConfirmed !== true || req.body?.termsVersion !== ctx.termsVersion) {
        return res.status(400).json({ error: 'adult_confirmation_required' });
      }
      const pack = typeof req.body?.pack === 'string' ? creditPack(req.body.pack) : null;
      if (!pack) return res.status(400).json({ error: 'unknown_pack' });

      try {
        const result = await ctx.withProfileLock(profileId, async () => {
          const gate = ctx.profileGate(profileId);
          if (gate.erased) throw new BillingHttpError(410, 'account_deleted');
          if (gate.deletionPending) throw new BillingHttpError(409, 'account_deletion_pending');
          const refused = credits.checkoutAllowed(profileId, pack.credits);
          if (refused === 'daily_purchase_limit') throw new BillingHttpError(429, refused);
          if (refused === 'unavailable') throw new BillingHttpError(503, 'unavailable');
          if (refused) throw new BillingHttpError(409, refused);

          ctx.recordTermsAcceptance(profileId);
          const customerId = await ctx.getOrCreateCustomer(profileId);

          // One open credits checkout per account: reuse it for the same pack,
          // expire it for another.
          const open = ctx.getCreditCheckout(profileId);
          if (open?.sessionId && Number(open.expiresAtMs) > now()) {
            let existing = null;
            try {
              existing = await ctx.stripe.checkout.sessions.retrieve(open.sessionId);
            } catch (error) {
              if (error?.code !== 'resource_missing') throw error;
            }
            if (existing?.status === 'open' && open.pack === pack.id && existing.url) return { url: existing.url };
            if (existing?.status === 'open') {
              try {
                await ctx.stripe.checkout.sessions.expire(existing.id);
              } catch {
                const again = await ctx.stripe.checkout.sessions.retrieve(existing.id);
                if (again?.status === 'open') throw new BillingHttpError(409, 'checkout_in_progress');
              }
            }
          }
          if (open) ctx.setCreditCheckout(profileId, null);

          const idempotencyKey = `drawesome-credits-checkout-v1-${randomUUID()}`;
          const expiresAt = Math.floor(now() / 1000) + CREDIT_CHECKOUT_TTL_SECONDS;
          const metadata = { kind: CREDIT_KIND, profile_id: profileId, pack: pack.id };
          ctx.setCreditCheckout(profileId, { pack: pack.id, idempotencyKey, createdAt: now(), expiresAtMs: expiresAt * 1000 });
          const params = {
            mode: 'payment',
            customer: customerId,
            client_reference_id: profileId,
            line_items: [{ price: priceIds[pack.id], quantity: 1 }],
            automatic_tax: { enabled: Boolean(ctx.automaticTax) },
            ...(ctx.automaticTax ? { customer_update: { address: 'auto' } } : {}),
            custom_text: { submit: { message: CREDIT_CHECKOUT_NOTE } },
            payment_intent_data: {
              metadata,
              ...(statementSuffix ? { statement_descriptor_suffix: statementSuffix } : {}),
            },
            metadata,
            expires_at: expiresAt,
            success_url: `${ctx.publicOrigin}/credits?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${ctx.publicOrigin}/credits?checkout=canceled`,
          };
          let session;
          try {
            session = await ctx.stripe.checkout.sessions.create(
              ctx.displayName ? { ...params, branding_settings: { display_name: ctx.displayName } } : params,
              { idempotencyKey },
            );
          } catch (error) {
            // Same fallback as Jam Pass: a refused header override must not block a purchase.
            if (!ctx.displayName || !error || !String(error.param || '').startsWith('branding_settings')) throw error;
            console.error('[credits] Checkout display name refused, retrying without it:', errorCode(error));
            session = await ctx.stripe.checkout.sessions.create(params, { idempotencyKey: `${idempotencyKey}:nobrand` });
          }
          if (!session?.url || !session.id) throw new Error('checkout_session_missing_url');
          ctx.setCreditCheckout(profileId, {
            sessionId: session.id, pack: pack.id, idempotencyKey,
            expiresAtMs: Number(session.expires_at) ? session.expires_at * 1000 : expiresAt * 1000,
          });
          return { url: session.url };
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        console.error('[credits] Checkout creation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_failed' });
      }
    });

    // The success page's fast path; the webhook grants the same pack if this
    // never runs. Works with purchases switched off.
    app.post('/api/credits/checkout/confirm', async (req, res) => {
      noStore(res);
      if (!configured()) return res.status(503).json({ error: 'billing_not_configured' });
      const identity = await ctx.identityFrom(req);
      const profileId = ctx.cleanProfileId(identity?.profileId);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!ctx.rateOk(`credits-confirm:${profileId}`, 12, 60000)) return res.status(429).json({ error: 'slow_down' });
      const sessionId = ctx.cleanCheckoutSessionId(req.body?.sessionId);
      if (!sessionId) return res.status(400).json({ error: 'invalid_checkout_session' });

      try {
        const result = await ctx.withProfileLock(profileId, async () => {
          const gate = ctx.profileGate(profileId);
          if (gate.erased) throw new BillingHttpError(410, 'account_deleted');
          if (gate.deletionPending) throw new BillingHttpError(409, 'account_deletion_pending');
          const session = await ctx.stripe.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
          if (!session?.id || session.mode !== 'payment' || session.metadata?.kind !== CREDIT_KIND) {
            throw new BillingHttpError(404, 'checkout_session_not_found');
          }
          const owner = ctx.cleanProfileId(session.client_reference_id) || ctx.cleanProfileId(session.metadata?.profile_id);
          if (owner !== profileId) throw new BillingHttpError(403, 'checkout_session_not_owned');
          const sessionCustomer = idOf(session.customer);
          if (gate.customerId && (!sessionCustomer || sessionCustomer !== gate.customerId)) {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }
          if (session.status !== 'complete') throw new BillingHttpError(409, 'checkout_not_complete');
          if (session.payment_status !== 'paid') throw new BillingHttpError(409, 'payment_pending');
          const granted = await grantSession(session);
          if (granted.problem === 'account_deleted') throw new BillingHttpError(410, 'account_deleted');
          if (granted.problem === 'customer_mismatch' || granted.problem === 'profile_mismatch' || granted.problem === 'payment_mismatch') {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }
          if (granted.problem === 'payment_pending') throw new BillingHttpError(409, 'payment_pending');
          if (granted.problem) throw new Error('credit_session_not_granted');
          return { granted: granted.granted, test: granted.test, balance: granted.balance };
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        if (error?.code === 'resource_missing') return res.status(404).json({ error: 'checkout_session_not_found' });
        console.error('[credits] Checkout confirmation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_confirmation_failed' });
      }
    });
  }

  return {
    attach, claims, handleEvent, registerRoutes, publicConfig, operationalStatus, ensureCatalogValidated,
    purchasesOpen,
  };
}
