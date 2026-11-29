// Jam Pass gifts (docs/specs/gift.md): the plans, the code alphabet, and the
// copy shared by the server (server/giftStore.js, server/giftPass.js) and the
// gift pages. Browser-safe: no Node imports.
//
// The plan's months and price come from the Stripe Price id the server
// verified, never from metadata (spec D4). `cents` is what the catalog check
// expects; what a page shows comes from GET /api/billing/config.

export const GIFT_PLANS = Object.freeze([
  Object.freeze({ id: 'month', months: 1, cents: 299, priceEnv: 'STRIPE_GIFT_PRICE_MONTH', label: '1 month of Jam Pass' }),
  Object.freeze({ id: 'year', months: 12, cents: 1500, priceEnv: 'STRIPE_GIFT_PRICE_YEAR', label: '1 year of Jam Pass' }),
]);

export const giftPlan = (id) => GIFT_PLANS.find((plan) => plan.id === id) || null;

export const GIFT_LIMITS = Object.freeze({
  dailyPurchases: 5,
  unredeemedPerBuyer: 20,
  noteNameMax: 40,
  noteMessageMax: 200,
  noteJoinedMax: 300,
});

// 25 symbols: no vowels (random codes cannot spell words) and no look-alikes
// (0/O, 1/I/L, 5/S, 2/Z). 20 symbols are 92.9 bits.
export const GIFT_CODE_ALPHABET = '23456789BCDFGHJKMNPQRTVWX';
export const GIFT_CODE_LENGTH = 20;
const CODE_SHAPE = /^[23456789BCDFGHJKMNPQRTVWX]{20}$/;

// What a person typed or pasted: a code in any grouping or case, or a whole
// gift link (only what follows '#' counts). null when it cannot be a code,
// and for anything that is not a string (a request body can hold any JSON).
export function normalizeGiftCode(input) {
  if (typeof input !== 'string') return null;
  let text = input.normalize('NFKC');
  const hash = text.lastIndexOf('#');
  if (hash >= 0) text = text.slice(hash + 1);
  text = text.toUpperCase().replace(/[\s\-‐-―.·_]/g, '');
  return CODE_SHAPE.test(text) ? text : null;
}

export const formatGiftCode = (code) => String(code).match(/.{1,4}/g).join('-');

// Google Analytics never runs on a gift page (spec D12). The router sets this
// flag before it renders one reached in the app; index.html covers a full load.
export const GA_DISABLE_KEY = 'ga-disable-G-9TG5C3N1YP';
export const GIFT_PATH = /^\/gifts?(?:\/|$)/;

export const GIFT_TERMS = 'A Jam Pass gift gives the grown-up account that unwraps it Jam Pass for 1 month or 1 year. ' +
  'It doesn’t renew, and nothing is charged when it ends. Gift codes don’t expire, have no cash value, can’t be ' +
  'exchanged for cash except where the law requires it, and can’t be resold. Anyone with the code can unwrap the ' +
  'gift, so share it only with the person it’s for. To refund a gift that hasn’t been unwrapped, ask us within ' +
  '14 days on our contact page; a refund cancels the code.';
// The words of GIFT_TERMS the gift pages show as a link to /contact.
export const GIFT_TERMS_CONTACT = 'our contact page';
export const GIFT_TERMS_SHORT = 'Unwraps on a grown-up Drawesome account. Doesn’t renew. No cash value. Doesn’t expire.';
// Shown above the pay button in Stripe Checkout (custom_text.submit, at most 1200 characters).
export const GIFT_CHECKOUT_NOTE = 'You’ll get a gift code and a card to share right after paying. The gift doesn’t ' +
  'renew. Gift codes don’t expire, have no cash value and can’t be resold.';

export const GIFT_VOID_REASONS = Object.freeze({
  refunded: 'refunded',
  disputed: 'payment disputed',
  fraud_warning: 'payment flagged by the bank',
});

// "1 year", "3 months", "12 days": a stretch of gift time in words.
export function giftTimeWords({ months = 0, days = 0 } = {}) {
  const parts = [];
  if (months >= 12 && months % 12 === 0) parts.push(months === 12 ? '1 year' : `${months / 12} years`);
  else if (months > 0) parts.push(months === 1 ? '1 month' : `${months} months`);
  if (days > 0) parts.push(days === 1 ? '1 day' : `${days} days`);
  return parts.join(' and ') || '0 days';
}
