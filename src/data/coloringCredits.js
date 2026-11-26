// Coloring-page credits: the pack table, the limits, and the history and
// reason codes shared by the server ledger (server/coloringCredits.js), the
// purchase side (server/creditPacks.js) and the pages. Browser-safe: no
// `process`, no `Buffer`.
//
// One credit makes one delivered AI coloring page. Credits have no cash value,
// never expire, can't be transferred and never convert to or from Drops.
//
// `cents` is what the catalog check requires each Stripe Price to say, and the
// number of credits a pack grants always comes from this table by Price id,
// never from Checkout metadata. The price a person sees comes from the
// Stripe-verified amount in GET /api/billing/config, never from `cents`.
export const CREDIT_PACKS = Object.freeze([
  Object.freeze({ id: 'pages_10', credits: 10, cents: 299, priceEnv: 'STRIPE_PRICE_CREDITS_10' }),
  Object.freeze({ id: 'pages_25', credits: 25, cents: 599, priceEnv: 'STRIPE_PRICE_CREDITS_25' }),
  Object.freeze({ id: 'pages_60', credits: 60, cents: 1199, priceEnv: 'STRIPE_PRICE_CREDITS_60' }),
]);

// maxBalance: most credits an account may hold when it opens a checkout.
// historyCap: rows kept in an account's history (lifetime totals stay exact).
// dailyAttempts: credit attempts per UTC day. dailyRefusals: safety refusals a
// UTC day before page making cools off until midnight UTC. dailyMisses:
// image-billed attempts without a page a UTC day before the same rest.
// refusals30: safety refusals within 30 days before a moderator review hold.
// dailyPurchases: completed packs per UTC day. giftMax: most a moderator may
// gift at once.
export const CREDIT_LIMITS = Object.freeze({
  maxBalance: 200, historyCap: 100, dailyAttempts: 20, dailyRefusals: 3, dailyMisses: 8,
  refusals30: 8, dailyPurchases: 3, giftMax: 20,
});

// Every `kind` an account history row can have.
export const HISTORY_KINDS = Object.freeze([
  'bought', 'test_purchase', 'used', 'not_charged', 'refunded', 'refund_reversed', 'disputed', 'dispute_won', 'gift',
]);

// Why an attempt settled without using its credit ("Not charged: …").
export const NOT_CHARGED_REASONS = Object.freeze([
  'safety_prompt', 'safety_image', 'unusable', 'failed', 'interrupted', 'not_eligible', 'character',
]);

// The not-charged reasons that count as safety refusals.
export const SAFETY_REASONS = Object.freeze(['safety_prompt', 'safety_image']);

// What started a cooling-off hold; each has its own honest message.
export const HOLD_CAUSES = Object.freeze(['refusals', 'misses']);

export const creditPack = (id) => CREDIT_PACKS.find((pack) => pack.id === id) || null;

// "$0.30" for 299 cents over 10 credits. Only ever given verified amounts.
export const perPageLabel = (cents, credits) => '$' + (Math.round(cents / credits) / 100).toFixed(2);

// The honest line for a paused account, shared by the studio generator and the
// Credits page. A cooling-off hold without a cause reads as "refusals".
export function holdMessage(hold) {
  if (hold?.kind === 'review') return 'Page making is paused while a moderator checks this account. Your credits are safe.';
  if (hold?.cause === 'misses') return 'Page making is resting until tomorrow after several tries that didn’t make a page. Your credits are safe.';
  return 'Page making is paused until tomorrow because several descriptions didn’t pass the safety check. Your credits are safe.';
}
