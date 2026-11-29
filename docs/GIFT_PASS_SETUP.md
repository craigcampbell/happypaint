# Turning on Jam Pass gifts

Gifts let a grown-up buy 1 month or 1 year of Jam Pass for someone else. They pay once in Stripe Checkout and get a
code, a link and a card to share or print. Drawesome sends no email. Gifts are off until you turn them on, and they
need accounts (PocketBase) to be set up, like Jam Pass itself.

You do every step in Stripe yourself; nobody else needs your Stripe login. Do it in **test mode** first, on the
test environment, then repeat in live mode. (How it works: `docs/specs/gift.md`.)

## 1. Create the product and two prices in Stripe

1. Stripe Dashboard → Product catalog → **Add product**.
2. Name: `Jam Pass gift`. Description: `A one-time gift of Jam Pass on Drawesome. Doesn't renew.`
   Tax code (if you use Stripe Tax): ask your accountant; "Digital services" style codes are the usual choice.
3. Add a price: **One-off**, **$2.99**, **USD**. Optional nickname: `1 month of Jam Pass (gift)`.
4. Add a second price on the same product: **One-off**, **$15.00**, **USD**. Nickname: `1 year of Jam Pass (gift)`.
5. Save. Copy three ids: the product (`prod_…`) and the two prices (`price_…`).
6. Don't add other currencies to these prices. Gifts must be charged in US dollars, and Drawesome asks Stripe for
   US dollars on every gift checkout. **Settings → Payments → Adaptive Pricing** (local-currency pricing) is a
   setting for your whole Stripe account: it also changes your Jam Pass subscription and page-credit checkouts, so
   leave it as it is. Turn it off only if the admin page's Jam Pass gifts card says "Stripe refused the US-dollar
   setting" (your Stripe account turned down that request), knowing that it then changes those other checkouts
   too. Until then a gift paid in another currency never becomes a gift; it shows under "Need a refund in Stripe"
   as unmatched.

The server checks these at startup: each price must be active, one-off (not recurring), USD only, exactly $2.99 or
$15.00, and on that product. If anything is off, gifts stay unavailable and the admin page says why. The Jam Pass
subscription prices must check out too: a Jam Pass gift is never sold where Jam Pass itself isn't.

## 2. Webhook events

Your existing webhook (`https://drawesome.art/api/billing/webhook`) needs these events. Add any that are missing
(page credits may already have added some):

- `checkout.session.expired`
- `charge.refunded`
- `charge.refund.updated`
- `refund.created`
- `refund.updated`
- `refund.failed`
- `charge.dispute.created`
- `charge.dispute.updated`
- `charge.dispute.closed`
- `radar.early_fraud_warning.created`
- `radar.early_fraud_warning.updated`

`checkout.session.completed`, `checkout.session.async_payment_succeeded` and
`checkout.session.async_payment_failed` are already on the list.

Stripe's documentation says `charge.refund.updated` is sent for some payment methods only, while the three
`refund.*` events cover every refund. Drawesome reads all of them, so a refund that fails days later (the money
goes back to your Stripe balance instead of to the buyer) is noticed whatever the buyer paid with. This has not been
checked against real Stripe yet; step 7 of "Check it" below tries it in test mode. If your Dashboard doesn't offer
one of the `refund.*` events, add the ones it does.

If you use a restricted secret key, it also needs **read** access to PaymentIntents, Charges, Disputes and Radar
early fraud warnings (and the Checkout Sessions and Customers access Jam Pass already uses). Without Radar read,
refunds and disputes still cancel codes, but a fraud warning that arrived before the gift was made is missed.

## 3. Make the code key

On the server, run:

    openssl rand -base64 32

Keep the output secret. It lets a buyer see a code again before it is unwrapped. If you ever lose it, existing codes
still work, but buyers can't see them again on their card. To change it later, move the old value to
`GIFT_CODE_KEY_PREVIOUS` and put the new one in `GIFT_CODE_KEY`; buyers' codes stay visible (each is moved to the
new key the next time its card is opened).

## 4. Add these lines to `.env`

    GIFT_PASS_ENABLED=true
    STRIPE_PRODUCT_GIFT=prod_...
    STRIPE_GIFT_PRICE_MONTH=price_...      # the $2.99 one
    STRIPE_GIFT_PRICE_YEAR=price_...       # the $15.00 one
    GIFT_CODE_KEY=...                      # from step 3

Test-mode ids go with your test-mode keys, live ids with live keys. Never mix them. `docker-compose.yml` already
passes these through to the app container.

Then restart the app container.

## 5. Check it

1. Admin page → **Jam Pass gifts** should say **ready** (the first box says "On sale").
2. Visit `/gift/buy`, buy a 1-month gift (in test mode use Stripe's test card `4242 4242 4242 4242`).
3. On the card page, add a note, copy the link.
4. Open the link in another browser, sign in with a different account, unwrap it. That account should now have Jam
   Pass "until" a date a month from now, and see no ads. (A test-mode gift gives ad-free Jam Pass but not AI
   coloring pages or Buddy, the same as a test-mode subscription.)
5. Your own My studio page should list the gift as **Unwrapped on** that day.
6. Buy another gift, then refund it in Stripe (Payments → the payment → Refund). Its card should change to
   **Canceled: refunded** and the code should be refused.
7. A refund that fails later is the one case that could not be tried without real Stripe. Buy one more gift with
   Stripe's test card whose refunds fail after a while (Stripe's testing page lists it under Refunds; at the time
   of writing it is `4000 0000 0000 5126`), then refund it. The card changes to **Canceled: refunded** at once.
   Once Stripe shows the refund as failed, the admin card should show **failed refunds 1** and "Check a payment
   before refunding" should say "Its refund failed in Stripe". If it stays at 0, failed refunds aren't being
   noticed: keep an eye on failed refunds in Stripe yourself until that is fixed.

Once buying is open, the "Give Jam Pass as a gift" links appear by themselves on the homepage Jam Pass card and the
Jam Pass page, and buyers see "Gifts you've given" in My studio. The Privacy page shows its gift paragraph whenever
`GIFT_PASS_ENABLED` is on, and so does the FAQ: while buying is open its answer says how to buy a gift; while sales
are paused (or the gift prices don't check out) it says gifts aren't on sale right now and how to unwrap a code.

## Pausing and turning off

- Stop selling but keep codes working: `GIFT_PASS_SALES_PAUSED=true`, restart.
- Turn it off: remove `GIFT_PASS_ENABLED` (or set it to `false`), restart. Buying and every gift link disappear.
  Gift time people already unwrapped keeps working, and while any sold gift hasn't been unwrapped yet, the unwrap
  page and buyers' cards keep working too (codes never expire; the admin card then says "unwrap only"). Once every
  sold gift is unwrapped or refunded, the site is exactly as it was before gifts.
- A payment that finishes after you switch off still becomes a gift: nothing paid is lost.
- While any sold gift is waiting to be unwrapped, keep `GIFT_CODE_KEY` (buyers need it to see their codes again)
  and keep the webhook events above. Refunds and disputes still cancel waiting codes even if you also take out the
  `STRIPE_PRODUCT_GIFT` and `STRIPE_GIFT_PRICE_*` lines, but a gift checkout that was still open when you took them
  out can't become a gift: it shows up under "Need a refund in Stripe" as unmatched.

## Refunds and disputes

- **Before refunding, check it:** copy the payment id (`pi_…`) from the payment's page in Stripe, paste it into
  "Check a payment before refunding" on the admin page's Jam Pass gifts card. It says whether the gift is waiting,
  unwrapped or canceled.
- Refund a gift in Stripe as usual. If it hasn't been unwrapped yet, the code is canceled automatically.
- If it was already unwrapped, the recipient keeps the time; the admin page counts it.
- If Stripe sends an early fraud warning for a gift payment, a code that has not been unwrapped is canceled
  automatically and the admin page counts it under "Need a refund in Stripe" (Stripe recommends refunding these to
  avoid a chargeback). Drawesome never refunds by itself.
- A lost dispute stops that account buying more gifts.
- If "Need a refund in Stripe" shows unmatched or erased-account payments, a payment arrived that couldn't become a
  gift (for example, the buyer deleted their account mid-checkout). Find it in Stripe, check it with "Check a
  payment before refunding" (it should say "No gift was made from this payment"), and refund it.
- If it shows a failed refund, a refund you made in Stripe failed after it had already canceled the gift's code
  (the code stays canceled). Refund the payment again in Stripe, or contact the buyer. The payment check says
  "Its refund failed in Stripe" for that payment. Once the new refund goes through in full, the count goes down
  (the card notes it as "refunded again") and the check stops saying it failed. If a refund fails again, it is
  counted again.

## What the gift says it is

Codes never expire, have no cash value and can't be resold. Gifts don't renew. Please have a lawyer look over the
gift terms on the buy page and the Privacy page addition before you launch.
