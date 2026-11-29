import express from 'express';
import Stripe from 'stripe';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { createHash, randomUUID } from 'crypto';
import { join } from 'path';

const BILLING_VERSION = 2;
const STRIPE_API_VERSION = '2026-08-26.dahlia';
const PROCESSED_EVENT_LIMIT = 2048;
const BLOCKING_SUBSCRIPTION_STATUSES = new Set([
  'active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete',
]);
const FAMILY_EVENT_TYPES = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
]);
export const EXPECTED_PRICES = {
  monthly: { amount: 299, interval: 'month' },
  yearly: { amount: 1500, interval: 'year' },
};
const LEGACY_MONTHLY_CENTS = 199;

function matchesRate(price, amount, interval) {
  return price?.currency === 'usd' && price.unit_amount === amount &&
    price.recurring?.interval === interval && price.recurring.interval_count === 1 &&
    price.recurring.usage_type === 'licensed' && price.billing_scheme === 'per_unit' &&
    !price.transform_quantity;
}

function cleanOrigin(value) {
  try {
    const url = new URL(String(value || '').trim());
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function cleanProfileId(value) {
  const id = String(value || '').slice(0, 64);
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

function cleanCheckoutSessionId(value) {
  const id = String(value || '').slice(0, 128);
  return /^cs_[A-Za-z0-9_]{3,125}$/.test(id) ? id : null;
}

function periodEnd(subscription) {
  const direct = Number(subscription?.current_period_end) || 0;
  if (direct) return direct;
  const itemEnds = subscription?.items?.data?.map((item) => Number(item.current_period_end) || 0) || [];
  return Math.max(0, ...itemEnds);
}

function firstItem(subscription) {
  return subscription?.items?.data?.[0] || null;
}

function priceIdFrom(subscription) {
  return firstItem(subscription)?.price?.id || null;
}

function productIdFrom(subscription) {
  const product = firstItem(subscription)?.price?.product;
  return typeof product === 'string' ? product : product?.id || null;
}

function subscriptionIdFromInvoice(invoice) {
  const legacy = invoice?.subscription;
  if (typeof legacy === 'string') return legacy;
  if (legacy?.id) return legacy.id;
  const parent = invoice?.parent?.subscription_details?.subscription;
  return typeof parent === 'string' ? parent : parent?.id || null;
}

function receivedSubscriptionPayment(subscription, invoice) {
  return subscription.livemode === true && invoice?.livemode === true &&
    invoice.status === 'paid' && !invoice.paid_out_of_band &&
    invoice.amount_paid > (invoice.amount_paid_off_stripe || 0) &&
    subscriptionIdFromInvoice(invoice) === subscription.id;
}

// A paid invoice may be $0, cover an unrelated charge, or arrive after a
// renewal failed. Use only the service dates of the paid Family line itself.
function paidFamilyLineEnd(subscription, invoice, at) {
  if (!receivedSubscriptionPayment(subscription, invoice)) return 0;
  const item = firstItem(subscription);
  let end = 0;
  for (const line of invoice.lines?.data || []) {
    const source = line.parent?.subscription_item_details;
    const linePrice = line.pricing?.price_details?.price || line.price;
    const priceId = typeof linePrice === 'string' ? linePrice : linePrice?.id;
    const lineSub = typeof line.subscription === 'string' ? line.subscription : line.subscription?.id;
    if ((!source && line.type !== 'subscription') ||
        (lineSub && lineSub !== subscription.id) ||
        (source && source.subscription !== subscription.id) || priceId !== item.price.id) continue;
    const credits = line.pretax_credit_amounts?.length ? line.pretax_credit_amounts : line.discount_amounts;
    const discounted = (credits || []).reduce((sum, credit) => sum + credit.amount, 0);
    if (!((line.subtotal ?? line.amount) > discounted)) continue;
    if (Number.isSafeInteger(line.period?.start) && line.period.start <= at &&
        Number.isSafeInteger(line.period.end) && line.period.end > at) end = Math.max(end, line.period.end);
  }
  return end;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function emptyState() {
  return { version: BILLING_VERSION, records: {}, processedEvents: {}, pendingCancellations: {}, deletedProfileHashes: {} };
}

function errorCode(error) {
  return String(error?.code || error?.type || error?.message || error?.name || 'stripe_error').slice(0, 80);
}

class BillingHttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function createBilling({
  dataDir,
  verifyAccessToken,
  stripeClient = null,
  now = () => Date.now(),
  startMaintenance = true,
  onEntitlementChange = null,
  aiColoringEnabled = false,
  aiBuddyEnabled = false,
  creditPacks = null,
  // Jam Pass gifts (server/giftPass.js): attached like credit packs. Null leaves
  // every billing answer exactly as it was before gifts.
  gifts = null,
  // Saved-board limits for /api/billing/config: () => ({ free, pass }) while
  // the free-plan board limit is on, else null (server.js, server/boards.js).
  boardLimits = () => null,
}) {
  const secretKey = process.env.STRIPE_SECRET_KEY || '';
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
  const familyProductId = process.env.STRIPE_PRODUCT_FAMILY || '';
  const portalConfigurationId = process.env.STRIPE_PORTAL_CONFIGURATION_ID || '';
  const prices = {
    monthly: process.env.STRIPE_PRICE_FAMILY_MONTHLY || '',
    yearly: process.env.STRIPE_PRICE_FAMILY_YEARLY || '',
  };
  const publicOrigin = cleanOrigin(process.env.PUBLIC_ORIGIN || process.env.APP_ORIGIN || '');
  const checkoutEnabled = /^(1|true|yes)$/i.test(process.env.STRIPE_CHECKOUT_ENABLED || '');
  const allowPromotionCodes = /^(1|true|yes)$/i.test(process.env.STRIPE_ALLOW_PROMOTION_CODES || '');
  const automaticTax = /^(1|true|yes)$/i.test(process.env.STRIPE_AUTOMATIC_TAX || '');
  // Stripe Checkout shows the Stripe account's public business name at the top of the page.
  // display_name overrides that header only (receipts, card statements and the customer
  // portal still show the account's own name). Empty turns the override off.
  const checkoutDisplayName = String(process.env.STRIPE_CHECKOUT_DISPLAY_NAME ?? 'Drawesome').trim().slice(0, 100);
  const graceDaysValue = Number(process.env.STRIPE_PAST_DUE_GRACE_DAYS);
  const graceDays = Number.isFinite(graceDaysValue) ? graceDaysValue : 3;
  const graceHoursValue = Number(process.env.STRIPE_PAST_DUE_GRACE_HOURS);
  const graceHours = process.env.STRIPE_PAST_DUE_GRACE_HOURS !== '' && Number.isFinite(graceHoursValue)
    ? graceHoursValue
    : graceDays * 24;
  const pastDueGraceMs = Math.max(0, Math.min(14 * 24, graceHours)) * 3600000;
  const termsVersion = String(process.env.FAMILY_TERMS_VERSION || '2026-09-04').slice(0, 40);
  const stripe = stripeClient || (secretKey ? new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION }) : null);
  const paidAiEnabled = Boolean(aiColoringEnabled || aiBuddyEnabled); // either feature needs the paid-invoice reads
  const file = join(dataDir, '.billing.json');
  let state = emptyState();
  let catalogValidation = { checked: false, checkedAt: 0, ok: false, error: null };
  const profileLocks = new Map();
  const rateHits = new Map();

  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const records = parsed?.records && typeof parsed.records === 'object' ? parsed.records : {};
    // v1 stored currentPeriodEnd but not paidThrough or product validation.
    // Only a configured Family price at quantity one survives migration.
    for (const record of Object.values(records)) {
      if (!record || typeof record !== 'object') continue;
      if (!Number(record.paidThrough)) record.paidThrough = Number(record.currentPeriodEnd) || 0;
      if (!Number(record.quantity)) record.quantity = 1;
      if (record.familyProductValid == null) {
        record.familyProductValid = Boolean(
          record.priceId && (record.priceId === prices.monthly || record.priceId === prices.yearly) && record.quantity === 1,
        );
      }
    }
    state = {
      version: BILLING_VERSION,
      records,
      processedEvents: parsed?.processedEvents && typeof parsed.processedEvents === 'object' ? parsed.processedEvents : {},
      pendingCancellations: parsed?.pendingCancellations && typeof parsed.pendingCancellations === 'object' ? parsed.pendingCancellations : {},
      deletedProfileHashes: parsed?.deletedProfileHashes && typeof parsed.deletedProfileHashes === 'object' ? parsed.deletedProfileHashes : {},
      ...(parsed?.creditAlerts && typeof parsed.creditAlerts === 'object' && !Array.isArray(parsed.creditAlerts)
        ? { creditAlerts: parsed.creditAlerts } : {}),
      ...(Number(parsed?.lastCreditEventAt) ? { lastCreditEventAt: Number(parsed.lastCreditEventAt) } : {}),
    };
  } catch {
    state = emptyState();
  }

  function persistState(next) {
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    let fd = null;
    try {
      fd = openSync(temp, 'w', 0o600);
      writeFileSync(fd, JSON.stringify(next, null, 2));
      fsyncSync(fd);
      closeSync(fd);
      fd = null;
      renameSync(temp, file);
    } catch (error) {
      try { if (fd != null) closeSync(fd); } catch { /* best effort */ }
      try { if (existsSync(temp)) unlinkSync(temp); } catch { /* best effort */ }
      throw error;
    }
  }

  function commit(mutator) {
    const next = clone(state);
    const result = mutator(next);
    next.version = BILLING_VERSION;
    persistState(next);
    state = next;
    return result;
  }

  function rateOk(key, max, windowMs) {
    const at = now();
    const hits = (rateHits.get(key) || []).filter((value) => at - value < windowMs);
    if (hits.length >= max) {
      rateHits.set(key, hits);
      return false;
    }
    hits.push(at);
    rateHits.set(key, hits);
    return true;
  }

  function profileHash(profileId) {
    return createHash('sha256').update(`drawesome-deleted-profile-v1:${profileId}`).digest('hex');
  }

  function markProfileDeleted(draft, profileId) {
    draft.deletedProfileHashes[profileHash(profileId)] = now();
    delete draft.pendingCancellations[profileId];
    delete draft.records[profileId];
  }

  async function withProfileLock(profileId, fn) {
    const prior = profileLocks.get(profileId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const queued = prior.catch(() => {}).then(() => gate);
    profileLocks.set(profileId, queued);
    await prior.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (profileLocks.get(profileId) === queued) profileLocks.delete(profileId);
    }
  }

  async function identityFrom(req) {
    const auth = req.headers.authorization || '';
    const token = /^Bearer /i.test(auth) ? auth.slice(7) : '';
    try {
      return token ? await verifyAccessToken(token) : null;
    } catch {
      return null;
    }
  }

  function findProfileForObject(object, records = state.records) {
    const fromMeta = cleanProfileId(object?.metadata?.profile_id);
    const subscriptionId = typeof object?.subscription === 'string' ? object.subscription : object?.subscription?.id || object?.id;
    const customerId = typeof object?.customer === 'string' ? object.customer : object?.customer?.id;
    const boundProfile = Object.keys(records).find((profileId) =>
      (subscriptionId && records[profileId]?.subscriptionId === subscriptionId) ||
      (customerId && records[profileId]?.customerId === customerId),
    );
    // Once a Stripe object is bound, its durable server-side relationship wins
    // over mutable metadata. Metadata is only the bootstrap link for first sync.
    return boundProfile || fromMeta || null;
  }

  function subscriptionIsFamily(subscription) {
    const item = firstItem(subscription);
    const priceId = priceIdFrom(subscription);
    const productId = productIdFrom(subscription);
    return Boolean(
      item && subscription.items.data.length === 1 && item.quantity === 1 &&
      familyProductId && productId === familyProductId &&
      (priceId === prices.monthly || priceId === prices.yearly ||
        // Stripe subscriptions retain their old price ID after the catalog moves.
        matchesRate(item.price, LEGACY_MONTHLY_CENTS, 'month')),
    );
  }

  function latestInvoicePaid(subscription) {
    return subscription?.latest_invoice && typeof subscription.latest_invoice === 'object' && subscription.latest_invoice.status === 'paid';
  }

  function syncSubscriptionDraft(draft, profileId, subscription, options = {}) {
    if (!profileId || !subscription) return false;
    const previous = draft.records[profileId] || {};
    // An in-flight Stripe read can finish after cancellation was recorded.
    // Stripe can only resubscribe this customer under a new subscription ID.
    if (previous.subscriptionId === subscription.id && previous.status === 'canceled' && subscription.status !== 'canceled') return false;
    const eventCreated = Number(options.eventCreated) || 0;
    if (!options.freshFromStripe && eventCreated && eventCreated < Number(previous.lastEventCreated || 0)) return false;
    const familyProductValid = subscriptionIsFamily(subscription);
    const end = periodEnd(subscription);
    const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id;
    const samePlan = previous.subscriptionId === subscription.id && previous.customerId === customerId &&
      previous.priceId === priceIdFrom(subscription) && previous.familyProductValid === true;
    const at = Math.floor(now() / 1000);
    const liveFamily = familyProductValid && subscription.livemode === true && customerId && subscription.id;
    const aiColoringPaidThrough = liveFamily
      ? Math.min(end, Math.max(
        samePlan ? Number(previous.aiColoringPaidThrough) || 0 : 0,
        paidFamilyLineEnd(subscription, subscription.latest_invoice, at),
        paidFamilyLineEnd(subscription, options.paidInvoice, at),
      )) : 0;
    let paidThrough = Number(previous.paidThrough) || 0;
    if (familyProductValid && (options.invoicePaid || latestInvoicePaid(subscription))) {
      paidThrough = Math.max(paidThrough, end);
    }
    if (!familyProductValid) paidThrough = 0;
    draft.records[profileId] = {
      ...previous,
      profileId,
      customerId: customerId || previous.customerId || null,
      subscriptionId: subscription.id || previous.subscriptionId || null,
      status: familyProductValid ? (subscription.status || 'inactive') : 'invalid_product',
      productId: productIdFrom(subscription),
      priceId: priceIdFrom(subscription),
      interval: familyProductValid ? (priceIdFrom(subscription) === prices.yearly ? 'yearly' : 'monthly') : null,
      quantity: Number(firstItem(subscription)?.quantity || 1),
      familyProductValid,
      currentPeriodEnd: end,
      paidThrough,
      aiColoringPaidThrough,
      aiColoringHistoryCheckedThrough: liveFamily ? Math.max(aiColoringPaidThrough,
        options.paidHistoryChecked ? end : 0, samePlan ? previous.aiColoringHistoryCheckedThrough || 0 : 0) : 0,
      cancelAtPeriodEnd: !!subscription.cancel_at_period_end,
      lastEventCreated: Math.max(eventCreated, Number(previous.lastEventCreated) || 0),
      lastEventId: options.eventId || previous.lastEventId || null,
      updatedAt: now(),
    };
    delete draft.records[profileId].pendingCheckout;
    return true;
  }

  function subscriptionAiPaidUntil(profileId) {
    const record = profileId && state.records[profileId];
    if (!record?.subscriptionId || !record.customerId || record.familyProductValid !== true || record.quantity !== 1 ||
        (record.status !== 'active' && record.status !== 'past_due') || state.pendingCancellations[profileId]) return 0;
    const end = Number(record.aiColoringPaidThrough) * 1000;
    return Number.isSafeInteger(end) && end > now() ? end : 0;
  }

  // Gift time that pays for the AI features counts too (docs/specs/gift.md 5.6).
  function aiColoringPaidUntil(profileId) {
    return Math.max(subscriptionAiPaidUntil(profileId), gifts && profileId ? gifts.aiPaidUntil(profileId) : 0);
  }

  // The Jam Pass subscription alone. Admin counts use this, so gift holders
  // never inflate the subscriber numbers.
  function subscriptionStatus(profileId) {
    const record = state.records[profileId];
    if (!record) return { active: false, aiColoringPaid: false, status: 'none', interval: null, renewsAt: null, cancelAtPeriodEnd: false, manageable: false };
    const at = now();
    const paidThroughMs = (Number(record.paidThrough) || 0) * 1000;
    const active = record.familyProductValid !== false && (
      (record.status === 'active' && paidThroughMs > at) ||
      (record.status === 'past_due' && paidThroughMs + pastDueGraceMs > at)
    );
    const configuredInterval = record.priceId && Object.keys(prices).find(key => prices[key] === record.priceId);
    const interval = record.familyProductValid ? (record.interval || configuredInterval || null) : null;
    return {
      active,
      aiColoringPaid: Boolean(subscriptionAiPaidUntil(profileId)),
      status: record.status || 'none',
      interval,
      renewsAt: paidThroughMs || null,
      cancelAtPeriodEnd: !!record.cancelAtPeriodEnd,
      manageable: Boolean(record.customerId && record.subscriptionId && !['canceled', 'incomplete_expired'].includes(record.status)),
    };
  }

  // The subscription merged with gift time. Unchanged for an account with no gift time.
  function publicStatus(profileId) {
    const subscription = subscriptionStatus(profileId);
    const gift = gifts ? gifts.statusFor(profileId, subscription) : null;
    return gift ? { ...subscription, ...gift } : subscription;
  }

  // What gift time needs from the subscription (gift spec 5.2): does it cover the
  // account now, and when does (or did) its paid time end.
  function subscriptionCoverage(profileId) {
    const record = state.records[profileId];
    if (!record) return { covers: false, endMs: null };
    const paidThroughMs = (Number(record.paidThrough) || 0) * 1000;
    const endMs = record.status === 'past_due' && paidThroughMs ? paidThroughMs + pastDueGraceMs : paidThroughMs;
    return { covers: subscriptionStatus(profileId).active, endMs: endMs || null };
  }

  let settlingGifts = false;
  function notifyEntitlementChange(profileId) {
    if (!profileId) return;
    // Gift time takes over (or pauses) as the subscription changes; settle first so
    // the push below and the stored stack agree. The guard stops re-entry.
    if (gifts && !settlingGifts) {
      settlingGifts = true;
      try { gifts.settle(profileId); } finally { settlingGifts = false; }
    }
    if (typeof onEntitlementChange !== 'function') return;
    try {
      onEntitlementChange(profileId, publicStatus(profileId).active);
    } catch (error) {
      console.error('[billing] Entitlement notification failed:', errorCode(error));
    }
  }

  function commitSubscription(profileId, subscription, options = {}) {
    if (state.pendingCancellations[profileId] || state.deletedProfileHashes[profileHash(profileId)]) return;
    commit((draft) => syncSubscriptionDraft(draft, profileId, subscription, options));
    notifyEntitlementChange(profileId);
  }

  function baseConfigured() {
    return Boolean(
      stripe && webhookSecret && publicOrigin && familyProductId && portalConfigurationId &&
      prices.monthly && prices.yearly,
    );
  }

  async function ensureCatalogValidated() {
    if (!baseConfigured()) return false;
    if (catalogValidation.checked && (catalogValidation.ok || now() - catalogValidation.checkedAt < 5 * 60000)) {
      return catalogValidation.ok;
    }
    try {
      const amounts = {};
      for (const [interval, priceId] of Object.entries(prices)) {
        const price = await stripe.prices.retrieve(priceId, { expand: ['product'] });
        const expected = EXPECTED_PRICES[interval];
        const productId = typeof price.product === 'string' ? price.product : price.product?.id;
        const supportedRate = matchesRate(price, expected.amount, expected.interval) ||
          (interval === 'monthly' && matchesRate(price, LEGACY_MONTHLY_CENTS, 'month'));
        if (
          price.active !== true || !supportedRate || productId !== familyProductId ||
          (typeof price.product === 'object' && price.product.active === false)
        ) {
          throw new Error(`invalid_${interval}_price`);
        }
        amounts[interval] = price.unit_amount;
      }
      const portal = await stripe.billingPortal.configurations.retrieve(portalConfigurationId, {
        expand: ['features.subscription_update.products'],
      });
      const features = portal.features || {};
      if (
        portal.active !== true ||
        features.payment_method_update?.enabled !== true ||
        features.subscription_cancel?.enabled !== true ||
        features.subscription_cancel?.mode !== 'at_period_end'
      ) {
        throw new Error('invalid_portal_configuration');
      }
      if (features.subscription_update?.enabled) {
        const products = features.subscription_update.products || [];
        const configuredProduct = products.length === 1 ? products[0] : null;
        const configuredPrices = new Set(configuredProduct?.prices || []);
        if (
          configuredProduct?.product !== familyProductId ||
          configuredPrices.size !== 2 ||
          !configuredPrices.has(prices.monthly) ||
          !configuredPrices.has(prices.yearly) ||
          configuredProduct.adjustable_quantity?.enabled === true
        ) {
          throw new Error('unsafe_portal_products');
        }
      }
      catalogValidation = { checked: true, checkedAt: now(), ok: true, error: null, amounts };
    } catch (error) {
      catalogValidation = { checked: true, checkedAt: now(), ok: false, error: errorCode(error) };
      console.error('[billing] Stripe catalog validation failed:', errorCode(error));
    }
    return catalogValidation.ok;
  }

  async function getOperationalStatus() {
    const configured = await ensureCatalogValidated();
    const anyConfiguration = Boolean(
      secretKey || webhookSecret || familyProductId || portalConfigurationId ||
      prices.monthly || prices.yearly,
    );
    const profiles = Object.keys(state.records);
    const statuses = profiles.map((profileId) => subscriptionStatus(profileId));
    const processedAt = Object.values(state.processedEvents)
      .map((value) => Number(value) || 0)
      .filter(Boolean);
    return {
      mode: configured ? (checkoutEnabled ? 'ready' : 'paused') : anyConfiguration ? 'misconfigured' : 'disabled',
      configured: configured && checkoutEnabled,
      catalogValidated: configured,
      checkoutEnabled,
      validationError: configured ? null : catalogValidation.error,
      activeFamilies: statuses.filter((status) => status.active).length,
      needsAttention: statuses.filter((status) => status.manageable && !status.active).length,
      cancelAtPeriodEnd: statuses.filter((status) => status.cancelAtPeriodEnd).length,
      pendingCheckouts: profiles.filter((profileId) => state.records[profileId]?.pendingCheckout).length,
      pendingCancellations: Object.keys(state.pendingCancellations).length,
      processedEvents: processedAt.length,
      lastStripeEventAt: processedAt.length ? Math.max(...processedAt) * 1000 : null,
      ...(creditPacks ? { credits: await creditPacks.operationalStatus() } : {}),
      ...(await giftsOperationalStatus()),
    };
  }

  async function giftsOperationalStatus() {
    const status = gifts ? await gifts.operationalStatus() : null;
    return status ? { gifts: status } : {};
  }

  async function includePaidFamilyLine(subscription, invoice) {
    if (!paidAiEnabled || !invoice?.lines?.has_more || !receivedSubscriptionPayment(subscription, invoice) ||
        !subscriptionIsFamily(subscription)) return invoice;
    const at = Math.floor(now() / 1000);
    if (paidFamilyLineEnd(subscription, invoice, at)) return invoice;
    const last = invoice.lines.data.at(-1)?.id;
    const options = last ? { limit: 100, starting_after: last } : { limit: 100 };
    for await (const line of stripe.invoices.listLineItems(invoice.id, options)) {
      const candidate = { ...invoice, lines: { data: [line] } };
      if (paidFamilyLineEnd(subscription, candidate, at)) return candidate;
    }
    return invoice;
  }

  async function retrieveSubscription(subscriptionId) {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['items.data.price.product', 'latest_invoice'],
    });
    subscription.latest_invoice = await includePaidFamilyLine(subscription, subscription.latest_invoice);
    return subscription;
  }

  function markProcessed(draft, event) {
    draft.processedEvents[event.id] = Number(event.created) || Math.floor(now() / 1000);
    const ids = Object.keys(draft.processedEvents);
    if (ids.length > PROCESSED_EVENT_LIMIT) {
      ids.sort((a, b) => draft.processedEvents[a] - draft.processedEvents[b]);
      ids.slice(0, ids.length - PROCESSED_EVENT_LIMIT).forEach((id) => delete draft.processedEvents[id]);
    }
  }

  async function resolveEvent(event) {
    const object = event.data.object;
    let profileId = findProfileForObject(object);
    let subscriptionId = null;
    let invoicePaid = false;

    if (event.type.startsWith('checkout.session.')) {
      profileId = profileId || cleanProfileId(object.client_reference_id);
      subscriptionId = typeof object.subscription === 'string' ? object.subscription : object.subscription?.id;
    } else if (event.type.startsWith('customer.subscription.')) {
      subscriptionId = object.id;
      profileId = profileId || findProfileForObject(object);
    } else if (event.type.startsWith('invoice.')) {
      subscriptionId = subscriptionIdFromInvoice(object);
      invoicePaid = event.type === 'invoice.paid';
    }

    if (!subscriptionId) return { profileId, subscription: null, invoicePaid, freshFromStripe: false };
    try {
      const subscription = await retrieveSubscription(subscriptionId);
      profileId = profileId || findProfileForObject(subscription);
      const paidInvoice = invoicePaid ? await includePaidFamilyLine(subscription, object) : null;
      return { profileId, subscription, invoicePaid, paidInvoice, freshFromStripe: true };
    } catch (error) {
      if (event.type === 'customer.subscription.deleted') {
        profileId = profileId || findProfileForObject(object);
        return { profileId, subscription: object, invoicePaid: false, freshFromStripe: false };
      }
      throw error;
    }
  }

  async function handleWebhook(req, res) {
    if (!stripe || !webhookSecret) return res.status(503).json({ error: 'billing_not_configured' });
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], webhookSecret);
    } catch {
      return res.status(400).json({ error: 'invalid_signature' });
    }
    if (!event?.id || !event?.type) return res.status(400).json({ error: 'invalid_event' });
    if (state.processedEvents[event.id]) return res.json({ received: true, duplicate: true });

    try {
      // Credit pack and gift events (server/creditPacks.js, server/giftPass.js).
      // A charge event can belong to either, so each claiming handler runs; each
      // re-reads the PaymentIntent and ignores other kinds. A throw falls to the
      // catch below: 500 and not marked processed, so Stripe retries, and the
      // handler that already ran converges again.
      const creditClaims = Boolean(creditPacks?.claims(event));
      const handlers = [creditClaims ? creditPacks : null, gifts?.claims(event) ? gifts : null].filter(Boolean);
      if (handlers.length) {
        for (const handler of handlers) await handler.handleEvent(event);
        commit((draft) => {
          markProcessed(draft, event);
          if (creditClaims) draft.lastCreditEventAt = now();
        });
        return res.json({ received: true });
      }
      if (!FAMILY_EVENT_TYPES.has(event.type)) {
        commit((draft) => markProcessed(draft, event));
        return res.json({ received: true, ignored: true });
      }
      const resolved = await resolveEvent(event);
      commit((draft) => {
        if (draft.processedEvents[event.id]) return;
        if (resolved.profileId && resolved.subscription) {
          const deleted = draft.deletedProfileHashes[profileHash(resolved.profileId)];
          const cancellationPending = draft.pendingCancellations[resolved.profileId];
          if (deleted) {
            // A late Stripe retry must never recreate a profile mapping after
            // account erasure. The one-way hash is retained only for this gate.
          } else if (cancellationPending && resolved.subscription.status === 'canceled') {
            markProfileDeleted(draft, resolved.profileId);
          } else if (!cancellationPending) {
            syncSubscriptionDraft(draft, resolved.profileId, resolved.subscription, {
              eventCreated: event.created,
              eventId: event.id,
              invoicePaid: resolved.invoicePaid,
              paidInvoice: resolved.paidInvoice,
              freshFromStripe: resolved.freshFromStripe,
            });
          }
        }
        markProcessed(draft, event);
      });
      if (resolved.profileId) notifyEntitlementChange(resolved.profileId);
      return res.json({ received: true });
    } catch (error) {
      console.error('[billing] Webhook processing failed:', event.id, errorCode(error));
      return res.status(500).json({ error: 'webhook_failed' });
    }
  }

  function registerWebhook(app) {
    // Must be registered before the app-wide JSON parser: Stripe verifies the
    // signature against these exact raw bytes.
    app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), handleWebhook);
  }

  function customerIdempotencyKey(profileId) {
    const hash = createHash('sha256').update(profileId).digest('hex').slice(0, 32);
    return `drawesome-family-customer-v1-${hash}`;
  }

  async function findBlockingSubscription(customerId) {
    const listed = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 20 });
    for (const candidate of listed.data || []) {
      if (!BLOCKING_SUBSCRIPTION_STATUSES.has(candidate.status)) continue;
      const subscription = await retrieveSubscription(candidate.id);
      if (subscriptionIsFamily(subscription)) return subscription;
    }
    return null;
  }

  async function getOrCreateCustomer(profileId) {
    const existing = state.records[profileId];
    if (existing?.customerId) return existing.customerId;
    if (typeof stripe.customers.search === 'function') {
      const found = await stripe.customers.search({
        query: `metadata['profile_id']:'${profileId}'`,
        limit: 2,
      });
      if (found.data?.[0]?.id) {
        commit((draft) => {
          const previous = draft.records[profileId] || {};
          draft.records[profileId] = {
            ...previous,
            profileId,
            customerId: found.data[0].id,
            status: previous.status || 'none',
            updatedAt: now(),
          };
        });
        return found.data[0].id;
      }
    }
    const customer = await stripe.customers.create(
      { metadata: { profile_id: profileId } },
      { idempotencyKey: customerIdempotencyKey(profileId) },
    );
    commit((draft) => {
      const previous = draft.records[profileId] || {};
      draft.records[profileId] = {
        ...previous,
        profileId,
        customerId: customer.id,
        status: previous.status || 'none',
        updatedAt: now(),
      };
    });
    return customer.id;
  }

  function recordTermsAcceptance(profileId) {
    commit((draft) => {
      const previous = draft.records[profileId] || {};
      draft.records[profileId] = {
        ...previous,
        profileId,
        adultTermsVersion: termsVersion,
        adultTermsAcceptedAt: now(),
        updatedAt: now(),
      };
    });
  }

  // Credit packs reuse billing's Stripe client, customer, lock and deletion
  // gate. Only a record that already exists (made by getOrCreateCustomer)
  // carries the open credits checkout, so an erased account is never recreated.
  creditPacks?.attach({
    stripe,
    now,
    publicOrigin,
    termsVersion,
    automaticTax,
    checkoutEnabled,
    displayName: checkoutDisplayName,
    webhookReady: Boolean(stripe && webhookSecret),
    rateOk,
    identityFrom,
    cleanProfileId,
    cleanCheckoutSessionId,
    withProfileLock,
    getOrCreateCustomer,
    recordTermsAcceptance,
    getCreditCheckout: (profileId) => state.records[profileId]?.creditCheckout || null,
    setCreditCheckout(profileId, value) {
      if (!state.records[profileId]) return;
      commit((draft) => {
        if (!draft.records[profileId]) return;
        if (value) draft.records[profileId].creditCheckout = { ...value, updatedAt: now() };
        else delete draft.records[profileId].creditCheckout;
      });
    },
    profileGate: (profileId) => ({
      erased: Boolean(state.deletedProfileHashes[profileHash(profileId)]),
      deletionPending: Boolean(state.pendingCancellations[profileId]),
      customerId: state.records[profileId]?.customerId || null,
    }),
    // A paid credit pack that granted nothing, counted once per payment.
    noteCreditAlert(key, kind) {
      const seen = state.creditAlerts?.seen || [];
      if (seen.includes(key)) return;
      commit((draft) => {
        const alerts = draft.creditAlerts || {};
        const field = kind === 'erased' ? 'erasedAccountPayments' : 'unmatchedPayments';
        draft.creditAlerts = {
          ...alerts,
          [field]: (Number(alerts[field]) || 0) + 1,
          lastAt: now(),
          seen: [...(Array.isArray(alerts.seen) ? alerts.seen : []), key].slice(-200),
        };
      });
    },
    creditAlerts: () => state.creditAlerts || {},
    lastCreditEventAt: () => state.lastCreditEventAt || null,
    BillingHttpError,
  });

  // Gifts reuse the same pieces, plus what gift time needs from the subscription.
  gifts?.attach({
    stripe,
    now,
    publicOrigin,
    termsVersion,
    automaticTax,
    checkoutEnabled,
    displayName: checkoutDisplayName,
    webhookReady: Boolean(stripe && webhookSecret),
    ensureBillingCatalog: () => ensureCatalogValidated(),
    rateOk,
    identityFrom,
    cleanProfileId,
    withProfileLock,
    getOrCreateCustomer,
    recordTermsAcceptance,
    getGiftCheckout: (profileId) => state.records[profileId]?.giftCheckout || null,
    setGiftCheckout(profileId, value) {
      if (!state.records[profileId]) return;
      commit((draft) => {
        if (!draft.records[profileId]) return;
        if (value) draft.records[profileId].giftCheckout = { ...value, updatedAt: now() };
        else delete draft.records[profileId].giftCheckout;
      });
    },
    profileGate: (profileId) => ({
      erased: Boolean(state.deletedProfileHashes[profileHash(profileId)]),
      deletionPending: Boolean(state.pendingCancellations[profileId]),
      customerId: state.records[profileId]?.customerId || null,
    }),
    coverage: subscriptionCoverage,
    notify: (profileId) => notifyEntitlementChange(profileId),
    BillingHttpError,
  });

  // The `gifts` key appears only while gifts are live (gift spec 7.8).
  async function giftsConfig() {
    const config = gifts ? await gifts.publicConfig() : null;
    return config ? { gifts: config } : {};
  }

  function registerRoutes(app) {
    app.get('/api/billing/config', async (_req, res) => {
      res.set('Cache-Control', 'no-store');
      const catalogValidated = await ensureCatalogValidated();
      const configured = catalogValidated && checkoutEnabled;
      res.json({
        configured,
        aiColoringEnabled,
        aiBuddyEnabled,
        plans: { monthly: configured, yearly: configured },
        display: catalogValidated ? {
          monthly: `$${catalogValidation.amounts.monthly / 100}/month`,
          yearly: `$${catalogValidation.amounts.yearly / 100}/year`,
        } : null,
        yearlySavingsPercent: catalogValidated
          ? Math.round(100 * (1 - catalogValidation.amounts.yearly / (12 * catalogValidation.amounts.monthly)))
          : null,
        termsVersion,
        ...(creditPacks ? { coloringCredits: await creditPacks.publicConfig() } : {}),
        boards: currentBoardLimits(),
        ...(await giftsConfig()),
      });
    });

    app.get('/api/billing/me', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const identity = await identityFrom(req);
      if (!identity?.profileId) return res.status(401).json({ error: 'unauthorized' });
      return res.json(publicStatus(identity.profileId));
    });

    app.post('/api/billing/checkout', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!checkoutEnabled || !(await ensureCatalogValidated())) return res.status(503).json({ error: 'billing_not_configured' });
      const identity = await identityFrom(req);
      const profileId = cleanProfileId(identity?.profileId);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!rateOk(`checkout:${profileId}`, 6, 60000)) return res.status(429).json({ error: 'slow_down' });
      if (req.body?.adultConfirmed !== true || req.body?.termsVersion !== termsVersion) {
        return res.status(400).json({ error: 'adult_confirmation_required' });
      }
      const interval = req.body?.interval === 'yearly' ? 'yearly' : 'monthly';
      const price = prices[interval];

      try {
        const result = await withProfileLock(profileId, async () => {
          if (state.deletedProfileHashes[profileHash(profileId)]) {
            throw new BillingHttpError(410, 'account_deleted');
          }
          recordTermsAcceptance(profileId);
          const customerId = await getOrCreateCustomer(profileId);
          const blocking = await findBlockingSubscription(customerId);
          if (blocking) {
            commitSubscription(profileId, blocking, { freshFromStripe: true });
            throw new BillingHttpError(409, 'subscription_exists');
          }

          const record = state.records[profileId] || {};
          let pending = record.pendingCheckout;
          if (pending?.sessionId && Number(pending.expiresAtMs) > now()) {
            const existingSession = await stripe.checkout.sessions.retrieve(pending.sessionId);
            if (existingSession.status === 'open' && pending.priceId === price && existingSession.url) {
              return { url: existingSession.url };
            }
            if (existingSession.subscription) {
              const subscriptionId = typeof existingSession.subscription === 'string' ? existingSession.subscription : existingSession.subscription.id;
              const subscription = await retrieveSubscription(subscriptionId);
              commitSubscription(profileId, subscription, { freshFromStripe: true });
              throw new BillingHttpError(409, 'subscription_exists');
            }
            if (existingSession.status === 'open' && pending.priceId !== price) {
              await stripe.checkout.sessions.expire(existingSession.id);
            }
            commit((draft) => { delete draft.records[profileId].pendingCheckout; });
            pending = null;
          }
          if (pending && pending.priceId !== price && Number(pending.expiresAtMs) > now()) {
            throw new BillingHttpError(409, 'checkout_in_progress');
          }
          if (pending && Number(pending.expiresAtMs) <= now()) {
            commit((draft) => { delete draft.records[profileId].pendingCheckout; });
            pending = null;
          }

          const idempotencyKey = pending?.priceId === price && pending?.idempotencyKey
            ? pending.idempotencyKey
            : `drawesome-family-checkout-v2-${randomUUID()}`;
          commit((draft) => {
            const previous = draft.records[profileId] || {};
            draft.records[profileId] = {
              ...previous,
              pendingCheckout: {
                priceId: price,
                interval,
                idempotencyKey,
                createdAt: now(),
                expiresAtMs: now() + 24 * 3600000,
              },
            };
          });

          const sessionParams = {
            mode: 'subscription',
            customer: customerId,
            client_reference_id: profileId,
            line_items: [{ price, quantity: 1 }],
            allow_promotion_codes: allowPromotionCodes,
            automatic_tax: { enabled: automaticTax },
            ...(automaticTax ? { customer_update: { address: 'auto' } } : {}),
            success_url: `${publicOrigin}/jam-pass?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${publicOrigin}/jam-pass?checkout=canceled`,
            metadata: { profile_id: profileId },
            subscription_data: {
              metadata: { profile_id: profileId },
              billing_mode: { type: 'flexible' },
            },
          };
          let session;
          try {
            session = await stripe.checkout.sessions.create(
              checkoutDisplayName ? { ...sessionParams, branding_settings: { display_name: checkoutDisplayName } } : sessionParams,
              { idempotencyKey },
            );
          } catch (error) {
            // A Stripe account or API version that refuses the header override must not
            // block a purchase: retry once without it, under its own idempotency key.
            if (!checkoutDisplayName || !error || !String(error.param || '').startsWith('branding_settings')) throw error;
            console.error('[billing] Checkout display name refused, retrying without it:', errorCode(error));
            session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey: `${idempotencyKey}:nobrand` });
          }
          if (!session.url) throw new Error('checkout_session_missing_url');
          commit((draft) => {
            const previous = draft.records[profileId] || {};
            draft.records[profileId] = {
              ...previous,
              pendingCheckout: {
                ...previous.pendingCheckout,
                sessionId: session.id,
                url: session.url,
                expiresAtMs: Number(session.expires_at) ? session.expires_at * 1000 : now() + 24 * 3600000,
              },
              updatedAt: now(),
            };
          });
          return { url: session.url };
        });
        return res.json(result);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        console.error('[billing] Checkout creation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_failed' });
      }
    });

    app.post('/api/billing/checkout/confirm', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!(await ensureCatalogValidated())) return res.status(503).json({ error: 'billing_not_configured' });
      const identity = await identityFrom(req);
      const profileId = cleanProfileId(identity?.profileId);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!rateOk(`confirm:${profileId}`, 12, 60000)) return res.status(429).json({ error: 'slow_down' });
      const sessionId = cleanCheckoutSessionId(req.body?.sessionId);
      if (!sessionId) return res.status(400).json({ error: 'invalid_checkout_session' });

      try {
        const status = await withProfileLock(profileId, async () => {
          if (state.deletedProfileHashes[profileHash(profileId)]) {
            throw new BillingHttpError(410, 'account_deleted');
          }
          if (state.pendingCancellations[profileId]) {
            throw new BillingHttpError(409, 'account_deletion_pending');
          }

          const session = await stripe.checkout.sessions.retrieve(sessionId);
          if (!session?.id) throw new BillingHttpError(404, 'checkout_session_not_found');
          const sessionProfileId = cleanProfileId(session.client_reference_id) || cleanProfileId(session.metadata?.profile_id);
          if (sessionProfileId !== profileId) throw new BillingHttpError(403, 'checkout_session_not_owned');

          const record = state.records[profileId] || {};
          const sessionCustomerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
          if (record.customerId && (!sessionCustomerId || sessionCustomerId !== record.customerId)) {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }
          if (session.status !== 'complete') throw new BillingHttpError(409, 'checkout_not_complete');

          const subscriptionId = typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription?.id;
          if (!subscriptionId) throw new BillingHttpError(409, 'subscription_pending');
          const subscription = await retrieveSubscription(subscriptionId);
          const subscriptionCustomerId = typeof subscription.customer === 'string'
            ? subscription.customer
            : subscription.customer?.id;
          if (!sessionCustomerId || subscriptionCustomerId !== sessionCustomerId) {
            throw new BillingHttpError(403, 'checkout_session_not_owned');
          }

          commitSubscription(profileId, subscription, { freshFromStripe: true });
          return publicStatus(profileId);
        });
        return res.json(status);
      } catch (error) {
        if (error instanceof BillingHttpError) return res.status(error.status).json({ error: error.code });
        if (error?.code === 'resource_missing') return res.status(404).json({ error: 'checkout_session_not_found' });
        console.error('[billing] Checkout confirmation failed:', errorCode(error));
        return res.status(502).json({ error: 'checkout_confirmation_failed' });
      }
    });

    app.post('/api/billing/portal', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!(await ensureCatalogValidated())) return res.status(503).json({ error: 'billing_not_configured' });
      const identity = await identityFrom(req);
      const profileId = cleanProfileId(identity?.profileId);
      if (!profileId) return res.status(401).json({ error: 'sign_in_required' });
      if (!rateOk(`portal:${profileId}`, 12, 60000)) return res.status(429).json({ error: 'slow_down' });
      const record = state.records[profileId];
      if (!record?.customerId) return res.status(404).json({ error: 'no_subscription' });
      try {
        const session = await stripe.billingPortal.sessions.create({
          customer: record.customerId,
          configuration: portalConfigurationId,
          return_url: `${publicOrigin}/jam-pass`,
        });
        return res.json({ url: session.url });
      } catch (error) {
        console.error('[billing] Portal creation failed:', errorCode(error));
        return res.status(502).json({ error: 'portal_failed' });
      }
    });

    creditPacks?.registerRoutes(app);
    gifts?.registerRoutes(app);
  }

  async function retryCancellation(profileId, pending) {
    if (!stripe) return false;
    let current = { ...pending };
    try {
      const subscriptionIds = new Set([
        ...(Array.isArray(current.subscriptionIds) ? current.subscriptionIds : []),
        ...(current.subscriptionId ? [current.subscriptionId] : []),
      ]);
      const customerIds = new Set(current.customerId ? [current.customerId] : []);
      if (current.checkoutSessionId) {
        try {
          const session = await stripe.checkout.sessions.retrieve(current.checkoutSessionId);
          if (session.status === 'open') await stripe.checkout.sessions.expire(session.id);
          const sessionSubscriptionId = typeof session.subscription === 'string'
            ? session.subscription
            : session.subscription?.id;
          if (sessionSubscriptionId) subscriptionIds.add(sessionSubscriptionId);
        } catch (error) {
          if (error?.code !== 'resource_missing') throw error;
        }
        current.checkoutSessionId = null;
      }
      if (current.creditCheckoutSessionId) {
        try {
          const session = await stripe.checkout.sessions.retrieve(current.creditCheckoutSessionId);
          if (session.status === 'open') await stripe.checkout.sessions.expire(session.id);
        } catch (error) {
          if (error?.code !== 'resource_missing') throw error;
        }
        current.creditCheckoutSessionId = null;
      }
      if (current.giftCheckoutSessionId) {
        try {
          const session = await stripe.checkout.sessions.retrieve(current.giftCheckoutSessionId);
          if (session.status === 'open') await stripe.checkout.sessions.expire(session.id);
        } catch (error) {
          if (error?.code !== 'resource_missing') throw error;
        }
        current.giftCheckoutSessionId = null;
      }

      // Search by the server-authenticated profile metadata as well as the
      // locally stored customer. This catches an old duplicate subscription or
      // a locally lost mapping before erasing the account that could manage it.
      if (typeof stripe.customers.search === 'function') {
        const found = await stripe.customers.search({
          query: `metadata['profile_id']:'${profileId}'`,
          limit: 20,
        });
        for (const customer of found.data || []) customerIds.add(customer.id);
      }
      for (const customerId of customerIds) {
        const listed = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
        for (const candidate of listed.data || []) {
          if (['canceled', 'incomplete_expired'].includes(candidate.status)) continue;
          const subscription = await retrieveSubscription(candidate.id);
          if (subscriptionIsFamily(subscription)) subscriptionIds.add(subscription.id);
        }
      }
      current.subscriptionIds = [...subscriptionIds];
      current.subscriptionId = current.subscriptionIds[0] || null;
      for (const subscriptionId of current.subscriptionIds) {
        try {
          await stripe.subscriptions.cancel(subscriptionId);
        } catch (error) {
          if (error?.code !== 'resource_missing') throw error;
        }
      }
      commit((draft) => {
        markProfileDeleted(draft, profileId);
      });
      notifyEntitlementChange(profileId);
      return true;
    } catch (error) {
      commit((draft) => {
        const saved = draft.pendingCancellations[profileId] || current;
        draft.pendingCancellations[profileId] = {
          ...saved,
          ...current,
          attempts: Number(saved.attempts || 0) + 1,
          lastAttemptAt: now(),
          lastError: errorCode(error),
        };
      });
      return false;
    }
  }

  async function cancelAndDeleteProfile(profileIdValue) {
    const profileId = cleanProfileId(profileIdValue);
    // Response field is US-spelled `canceled` (canonical); `pending` is the
    // field the web client keys on and is unchanged.
    if (!profileId) return { removed: false, canceled: false, pending: false };
    return withProfileLock(profileId, async () => {
      const record = state.records[profileId];
      if (!record && !stripe) return { removed: false, canceled: false, pending: false };
      if (!record) {
        const lookupPending = {
          customerId: null,
          subscriptionId: null,
          subscriptionIds: [],
          checkoutSessionId: null,
          requestedAt: now(),
          attempts: 0,
        };
        commit((draft) => {
          draft.records[profileId] = {
            profileId,
            status: 'cancellation_pending',
            paidThrough: 0,
            updatedAt: now(),
          };
          draft.pendingCancellations[profileId] = lookupPending;
        });
        const canceled = await retryCancellation(profileId, lookupPending);
        return { removed: canceled, canceled, pending: !canceled };
      }
      const checkoutSessionId = record.pendingCheckout?.sessionId || null;
      const creditCheckoutSessionId = record.creditCheckout?.sessionId || null;
      const giftCheckoutSessionId = record.giftCheckout?.sessionId || null;
      if ((!record.subscriptionId || record.status === 'canceled') && !checkoutSessionId && !creditCheckoutSessionId &&
          !giftCheckoutSessionId) {
        commit((draft) => {
          markProfileDeleted(draft, profileId);
        });
        notifyEntitlementChange(profileId);
        return { removed: true, canceled: record.status === 'canceled', pending: false };
      }

      const pending = {
        customerId: record.customerId || null,
        subscriptionId: record.status === 'canceled' ? null : record.subscriptionId || null,
        subscriptionIds: record.status === 'canceled' || !record.subscriptionId ? [] : [record.subscriptionId],
        checkoutSessionId,
        ...(creditCheckoutSessionId ? { creditCheckoutSessionId } : {}),
        ...(giftCheckoutSessionId ? { giftCheckoutSessionId } : {}),
        requestedAt: now(),
        attempts: 0,
      };
      // Revoke access and durably retain the cancellation target before calling
      // Stripe. Account deletion may proceed because retries no longer need PB.
      commit((draft) => {
        draft.records[profileId] = {
          ...draft.records[profileId],
          status: 'cancellation_pending',
          paidThrough: 0,
          updatedAt: now(),
        };
        draft.pendingCancellations[profileId] = pending;
      });
      notifyEntitlementChange(profileId);
      const canceled = await retryCancellation(profileId, pending);
      return { removed: canceled, canceled, pending: !canceled };
    });
  }

  async function runMaintenance() {
    const tombstoneCutoff = now() - 90 * 86400000;
    if (Object.values(state.deletedProfileHashes).some((value) => Number(value) < tombstoneCutoff)) {
      commit((draft) => {
        for (const [hash, deletedAt] of Object.entries(draft.deletedProfileHashes)) {
          if (Number(deletedAt) < tombstoneCutoff) delete draft.deletedProfileHashes[hash];
        }
      });
    }
    for (const [profileId, pending] of Object.entries(clone(state.pendingCancellations))) {
      await withProfileLock(profileId, () => retryCancellation(profileId, pending));
    }
    // Gift time ends without any Stripe event; settle every holder (gift spec 5.4).
    try { gifts?.sweep(); } catch { /* logged inside */ }
    if (!stripe || !(await ensureCatalogValidated())) return;
    for (const [profileId, record] of Object.entries(clone(state.records))) {
      if (!record.subscriptionId || state.pendingCancellations[profileId]) continue;
      try {
        const subscription = await retrieveSubscription(record.subscriptionId);
        let paidInvoice;
        let paidHistoryChecked = false;
        const at = Math.floor(now() / 1000);
        // The newest invoice can be an adjustment. Check the subscription's
        // invoice history once per unverified service period.
        if (paidAiEnabled && subscription.livemode === true &&
            (record.aiColoringHistoryCheckedThrough || 0) < periodEnd(subscription) &&
            ['active', 'past_due'].includes(subscription.status) && subscriptionIsFamily(subscription) &&
            !paidFamilyLineEnd(subscription, subscription.latest_invoice, at)) {
          for await (const invoice of stripe.invoices.list({ subscription: subscription.id, status: 'paid', limit: 100 })) {
            const complete = await includePaidFamilyLine(subscription, invoice);
            if (paidFamilyLineEnd(subscription, complete, at)) {
              paidInvoice = complete;
              break;
            }
          }
          paidHistoryChecked = true;
        }
        commitSubscription(profileId, subscription, { freshFromStripe: true, paidInvoice, paidHistoryChecked });
      } catch (error) {
        console.error('[billing] Subscription reconciliation failed:', profileId, errorCode(error));
      }
    }
  }

  if (startMaintenance) {
    setTimeout(() => { runMaintenance().catch(() => {}); }, 5000).unref?.();
    setInterval(() => { runMaintenance().catch(() => {}); }, 30 * 60000).unref?.();
  }

  function currentBoardLimits() {
    try {
      return boardLimits() || null;
    } catch {
      return null;
    }
  }

  return {
    registerWebhook,
    registerRoutes,
    // The Jam Pass catalog is set in the environment (no network, no Stripe
    // call). The saved-board limit needs it; STRIPE_CHECKOUT_ENABLED is
    // deliberately not part of it, so pausing new purchases never lifts the
    // free limit for a day (docs/specs/site.md 5.6).
    planConfigured: () => Boolean(secretKey && familyProductId && prices.monthly && prices.yearly),
    isProfileEntitled: (profileId) => Boolean(profileId && publicStatus(profileId).active),
    isProfilePaidForAiColoring: (profileId) => Boolean(aiColoringPaidUntil(profileId)),
    aiColoringPaidUntil,
    paidPlanInterval: (profileId) => (aiColoringPaidUntil(profileId) ? publicStatus(profileId).interval : null),
    getOperationalStatus,
    cancelAndDeleteProfile,
    runMaintenance,
    storageFileExists: () => existsSync(file),
  };
}
