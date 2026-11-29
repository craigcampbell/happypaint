# Drawesome monetization launch

The implementation is deliberately anonymous-first. With every value below
empty, drawing, rooms, invitations, saves, and games behave exactly as before.

Paint bots and Messy Bots are free for everyone and are not a Jam Pass benefit.
Messy Bots can credit 1 to 3 play Drops per finished round to the device's local
play wallet (ledger source `game_earn`). It uses no server economy route, no
purchase and no payout.

## Jam Pass subscriptions

1. Use the existing subscription product in Stripe, or create **Drawesome Jam Pass** for a new catalog. The supported prices are
   - monthly price: **$2.99 USD**
   - yearly price: **$15 USD**
2. Copy the `prod_...` id to `STRIPE_PRODUCT_FAMILY` and the two `price_...`
   ids to `STRIPE_PRICE_FAMILY_MONTHLY` and
   `STRIPE_PRICE_FAMILY_YEARLY`. The server verifies that both prices are
   active, billed per unit in USD, and belong to that product. The Jam Pass
   page shows the verified price. An invalid or unavailable catalog suppresses
   the price and disables checkout.

   To move an existing $1.99 monthly offer, add a new $2.99 monthly Price
   to the same Stripe product, update the portal configuration’s allowed
   monthly Price and `STRIPE_PRICE_FAMILY_MONTHLY`, then restart. Existing
   subscriptions keep their original price, including after the old price is
   archived. A deployment still pointing to $1.99 will display and charge
   $1.99. Check checkout, renewal and cancellation in Stripe test mode first.
   [Stripe pricing guide](https://docs.stripe.com/products-prices/manage-prices#edit-a-price)
3. Put a restricted production secret in `STRIPE_SECRET_KEY`. It needs only the
   permissions used here: read Prices; read/write Customers, Checkout Sessions,
   Subscriptions, and Billing Portal Sessions. Keep sandbox and live keys,
   product/price ids, portal configuration ids, and webhook secrets strictly
   paired by mode.
4. Create a Stripe webhook for
   `https://drawesome.art/api/billing/webhook`, listening for:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `customer.subscription.paused`
   - `customer.subscription.resumed`
   - `invoice.paid`
   - `invoice.payment_failed`
   - `checkout.session.async_payment_succeeded`
   - `checkout.session.async_payment_failed`
   Pin the endpoint to API version `2026-08-26.dahlia`, matching the server's
   Stripe client, and update both deliberately when upgrading Stripe.
5. Copy the webhook signing secret to `STRIPE_WEBHOOK_SECRET`.
6. Create a dedicated Customer Portal configuration that exposes only the two
   Jam Pass prices, payment-method updates, and cancellation at period
   end, with quantity adjustment disabled. Put its `bpc_...` id in
   `STRIPE_PORTAL_CONFIGURATION_ID`; the server validates these safety settings
   before enabling checkout.
7. In Billing revenue recovery, enable Smart Retries, failed-payment emails,
   and automatic card updates. The app grants a three-day past-due grace period
   by default (`STRIPE_PAST_DUE_GRACE_DAYS`); the optional
   `STRIPE_PAST_DUE_GRACE_HOURS` value overrides it for finer control. Access
   never extends beyond the last paid period plus that grace.
8. Assign the correct digital-services tax category and enable Stripe Tax
   threshold monitoring. Leave `STRIPE_AUTOMATIC_TAX=false` until registrations
   are confirmed; then enable it to collect tax in Checkout.
9. Leave `STRIPE_ALLOW_PROMOTION_CODES=false` unless a campaign is planned. If
   enabled, constrain every promotion code by duration, redemption count,
   expiration, and first-time-customer rules in Stripe.
10. Set `FAMILY_TERMS_VERSION` to the version shown with the adult purchase
    attestation, then rebuild/restart the app.
11. Complete the test-mode Checkout, webhook, and Portal smoke tests, then set
    `STRIPE_CHECKOUT_ENABLED=true`. Turning the flag off later blocks only new
    purchases; webhooks, existing entitlements, and Portal management continue.

Checkout is adult-confirmed and hosted by Stripe. The application stores only
opaque Stripe ids, subscription state, adult-attestation timestamp/version,
processed webhook ids, and the PocketBase profile id in
`DATA_DIR/.billing.json`; it does not store card data or billing email. Writes
are atomic, and failed account-deletion cancellations stay in a durable retry
queue so an erased account cannot remain silently billed.

After Stripe returns to `/jam-pass`, the signed-in client confirms that exact
Checkout Session with the server. The server verifies both the owning profile
and Stripe customer before refreshing entitlement, so a delayed webhook does
not leave a subscriber waiting. Webhooks remain the durable source of truth.
The admin overview shows catalog readiness, active/attention counts, the last
processed Stripe event, and any deletion-cancellation retries without exposing
keys or customer identifiers.

A signed-in subscriber paints ad-free in any drawing room. Private rooms owned
by subscribers also give every invited painter ad-free drawing and the Art
postcard export. The server sends each member their individual `adFree`
status and the separate `familyRoom` flag, including after webhook changes.
Other visitors to a public room keep the ordinary free experience.

Existing Stripe product and price IDs and the `STRIPE_*_FAMILY*` deployment settings
continue to identify the same subscription. Existing bookmarks and Checkout returns
to `/family` still work.

## Custom coloring pages

The signed-in owner of a private room with Jam Pass can describe a scene in
**Coloring sheets**, preview the generated line art, download a PNG and share
it on the canvas. These controls require a live Stripe payment covering the
current Jam Pass subscription period. Stripe test checkout exercises billing
without unlocking OpenRouter generation. Free accounts, trials, fully discounted periods and
past-due grace after paid coverage ends have access to the ordinary sheet library.
Signed-in invitees can paint on an applied page while the owner's paid coverage
is current. If coverage lapses, the shared outline is hidden and brushstrokes
remain. Renewing coverage restores the outline if the room still has it selected.
Creating a preview uses one of five pages per
Jam Pass owner per UTC calendar month, shared across their rooms. There is also
a ceiling of twelve generation attempts in that month, including rejected
or interrupted requests. Opening, printing or applying an existing page uses no additional generation allowance.

Every approved outline is kept in the creator’s private **My Coloring Book** at
`/coloring-book`. The owner can reuse it in another private Art Jam and choose
**Keep this version** to store a finished picture beside the original. Closing a
room leaves the book intact. The book remains stored during a subscription lapse,
and access resumes with paid coverage. A moderator takedown or account deletion
removes the affected stored outlines and their versions.

A page holds up to 24 finished versions. The owner can download a version
and delete it from the book to free a slot. The server limits outlines to
512 MiB and saved versions to 1 GiB total. At capacity it declines new saves
and preserves existing artwork. Include `DATA_DIR/.ai-coloring` in backups.

Set `OPENROUTER_API_KEY` and `AI_COLORING_ENABLED=true` in the project-root
`.env` on the machine running the app. Docker Compose reads the file when you
run `docker compose up -d --build app`. For a direct Node launch, use
`node --env-file=.env server.js` with the usual PocketBase settings. The provider
account pays for generation and safety reviews. The default image model
is Grok Imagine Image 2.0. `AI_COLORING_MODEL` can select another model
that supports the same OpenRouter image request. The standard library
works with all three settings unset.

The server checks the submitted description, generates one image, and checks
its content before releasing a page. Only the description and generated image
are used for these calls. Drawesome keeps the resulting page and usage data
under `DATA_DIR`. The submitted description is omitted from the stored
record. [OpenRouter image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation)

In `/admin#ai-coloring`, moderators can preview pages that passed both checks,
mark a page reviewed or remove it. Removal deletes the stored image and lifts
the coloring sheet from the shared canvas, preserving the painters’ strokes.
A removed page still counts toward the owner’s monthly allowance. The dashboard
also counts descriptions and images rejected by the automated checks this UTC
month. These counts begin when the moderation dashboard is deployed.

## Advertising

Drawesome has one responsive Google Ad Manager display placement above the free-room canvas. To launch the banner:

1. In your publisher account, add `drawesome.art` and complete the site review for the actual drawing-room placement. Review the child-directed and user-generated content requirements. Google restricts ads on screens whose primary purpose is private communication or that have insufficient publisher content. Confirm the appropriate consent or limited-ads setup for your audience with Google before sending traffic. [Manage sites](https://support.google.com/admanager/answer/10130765) · [Placement policies](https://support.google.com/adsense/answer/1346295) · [Publisher content policy](https://support.google.com/publisherpolicies/answer/11112688) · [Consent requirements](https://support.google.com/admanager/answer/13554116)
2. Under **Inventory → Ad units**, create a display unit such as `free_room_banner`. Its supported sizes are 300×50, 300×100, and 320×50. Enable eligible AdSense backfill or target the unit with an active line item and matching creative. A newly created unit alone has no guaranteed fill. [Create an ad unit](https://support.google.com/admanager/answer/10477477) · [AdSense demand in Ad Manager](https://support.google.com/admanager/answer/1670087)
3. Put the full ad unit path from the generated Google Publisher Tag in the production `.env` as `VITE_GAM_AD_UNIT_CHAT`. Its shape is `/NETWORK_CODE/free_room_banner`; copy Google's exact path if it includes parent units. Put the separate seller ID from Google's ads.txt entry in `GAM_ADS_TXT_PUBLISHER_ID`. It starts with `pub-` and has 16 digits. The publisher ID can be deployed first if Google requests ads.txt for verification. [Google's ads.txt guide](https://support.google.com/admanager/answer/9422161)
4. Rebuild and recreate the app to pick up the unit path. Check `https://drawesome.art/ads.txt` for the authorized Google seller line, then check an eligible free room with Google's publisher console. The banner stays collapsed when there is no fill. Jam Pass participants and rooms covered by their host's pass receive no room ad. [Publisher Console](https://developers.google.com/publisher-tag/guides/publisher-console)

### AdSense instead of Ad Manager

A plain AdSense account works too, and is the shorter path for a new site. The step-by-step for the
owner is in [docs/ADS_SETUP.md](docs/ADS_SETUP.md). In short:

1. Create one fixed 300×250 display unit under **Ads → By ad unit**. It is the site unit, shown on the
   advent calendar pages only (the old **My studio** slot is removed: account pages carry no ads, per
   `docs/specs/adsready.md`).
2. Put the publisher id in `VITE_ADSENSE_CLIENT` (`ca-pub-` plus 16 digits) and the unit id in
   `VITE_ADSENSE_SLOT_SITE`. Put the same publisher id in `GAM_ADS_TXT_PUBLISHER_ID` (`pub-` or `ca-pub-`)
   so `/ads.txt` serves Google's seller line. Leave `VITE_ADSENSE_SLOT_ROOM` empty: the banner above the
   canvas fails Google's placement rules (`docs/ads-readiness-2026-11-26.md`, blocker 4).
3. Rebuild the app.

Every AdSense unit carries `data-tag-for-age-treatment="1"` (Google's child treatment tag) and
`data-restrict-data-processing="1"`, and the page requests non-personalized ads. The site unit is shown
only where `GET /api/ads/eligibility` allows it: never to Jam Pass holders, never in the EU, EEA, UK or
Switzerland, never when the country is unknown. Unfilled units go away. [Age treatment tag](https://support.google.com/adsense/answer/3248194) · [Non-personalized ad code](https://support.google.com/adsense/answer/9042142) · [ads.txt guide](https://support.google.com/adsense/answer/12171612)

The historic `CHAT` setting controls the canvas banner. Finger-paint rooms, sketchbooks, and local drawing skip the banner. Child-directed, under-age-of-consent, non-personalized and restricted-data-processing flags are applied before GPT requests ads. With both unit paths empty, the app does not load GPT. The optional `VITE_GAM_AD_UNIT_INTERSTITIAL` can stay empty for a banner-only launch; it requires Google's limited-access H5 game manual interstitial format.

Interstitials are prefetched but can display only at natural breaks after at
least ten minutes: a save, PNG export, or completed Draw & Guess round. The app
also caps them at three per hour; Google applies its own fill and frequency
rules. No ad interrupts an active stroke or pauses the shared WebSocket room.

## Chat checks (a capped site cost)

The AI check of room chat is a running cost the owner pays, capped each month. It
is not sold, it is not a Jam Pass benefit, and free and paying people are checked
the same way. Settings and the operator switch are in RUNNING.md ("Chat checks");
the moderator runbook is in docs/CONTENT_MODERATION.md section 12.

- `CHAT_CHECK_OPENROUTER_API_KEY`: a dedicated OpenRouter key with a guardrail that
  enforces Zero Data Retention. Give the key its own monthly limit (OpenRouter's
  smallest is $50, 2026-11-27) so the app's ledger (`CHAT_CHECK_GLOBAL_MONTHLY_USD=20`)
  stops first and the key limit only catches a bug. Set `18.95` instead for $20 of card spend: OpenRouter adds a 5.5% fee when
  credits are bought, so $20 of checks costs about $21.10.
- Planning cost with `anthropic/claude-haiku-5.5` at the 2026-11-26 list price:
  about $0.000138 a message with twelve lines of context, hedged second requests
  and stalled calls included, so **$20 checks about 145,000 messages a month**
  (about 4,800 a day; about 88,000 if the model's reasoning cannot be turned off).
  The last 30 days of measured chat would have cost about $0.32; the two busiest
  days on record, every day, about $4.65 a month.
- When the month's budget or the day's share is used up, chat keeps working on the
  strict word filters until the 1st (or 00:00 UTC). The `/admin` Chat checks card
  shows the spend, the checks left and a projection, and alerts at 50%, 80% and
  100%.
- The owner's eval (`scripts/chat-check-eval.mjs`, about $0.21 a model) is charged
  to the same key but not to the app's ledger, so in that month the key's limit
  has that much less headroom.

Smoke test: with no key, chat works (strict filters when `CHAT_GATE_ENABLED=true`,
the old word filter otherwise) and `GET /api/admin/chat-check` reports
`config.key: false`. With the key, `Try one check` on the card returns a verdict, a
cost of a fraction of a cent and a zero-retention provider, and the spend line
moves.

## Smoke test

- With all billing/ad variables blank: open a fresh private room anonymously,
  draw, invite another browser, save/export, and confirm there are no ad calls.
- With Stripe test keys: subscribe from `/jam-pass`, replay the webhook, reopen
  the owner’s private room, and confirm both owner and invitee receive
  `adFree: true` and `familyRoom: true` in the WebSocket `connected` payload.
- In a public room, confirm the subscriber receives `adFree: true`, another
  visitor receives `adFree: false` and both receive `familyRoom: false`.
- Use a Stripe test clock to exercise renewal success, payment failure, the
  past-due grace boundary, cancellation at period end, and webhook retries.
- With Google test inventory: join an ordinary free room and confirm the banner above the canvas; shorten
  `VITE_AD_BREAK_MINUTES` only in a local build to exercise natural breaks.
- `node scripts/price-ads-verify.mjs`, isolated boot that asserts the served
  Jam Pass prices, the `/ads.txt` 404-when-unset / GAM-line-when-set gate, and
  that no stale price leaks into the `/jam-pass` HTML.
