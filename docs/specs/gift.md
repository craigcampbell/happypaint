# Spec: Jam Pass gifts (buy a gift code, share a card, unwrap it on another account)

Feature key: `gift`. Repository `/home/craig/Projects/happypaint-release-20260929`, branch `wip/gift` from `main`
at `65cfff2`. `server.js` is 15,683 lines, `server/billing.js` 1,196, `server/creditPacks.js` 495. Every
`path:line` below was read at `65cfff2`.

The owner's request, verbatim, after being told there is no gift flow: "I'd love that checkout option but one send
someone a code. Please add that". The defaults the owner was told (two one-time gifts, signed-in grown-up buyers,
a shareable card, unwrapping on a grown-up account, high-entropy hashed codes, webhook-only granting, deletion
rules, a setup doc) are binding; where this spec departs from one, or found a real problem with one, it says so
in section 17.

Evidence tags:

- **[read]** I read the cited lines at `65cfff2`.
- **[ran]** I executed it outside the repo in
  `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-gift/`
  (results in Appendix A). Nothing in production, at Stripe or at any outside service was contacted.
- **[design]** New behavior this spec introduces.

---

## 1. Goal

### What ships

1. **Two gifts on sale**: "1 month of Jam Pass" ($2.99) and "1 year of Jam Pass" ($15.00), each a one-time
   Stripe Checkout payment (`mode: 'payment'`), never a subscription. Bought on a new page, `/gift/buy`, by a
   signed-in account behind the same adult confirmation and terms version as Jam Pass (`FamilyPage.jsx:214-218`,
   `billing.js:784-786` [read]).
2. **A code only from Stripe's word.** A gift code is made only from a paid, live-or-test Checkout Session that the
   server has itself retrieved from Stripe (the webhook, or the success page's server-side confirm, both through
   one grant function). The success redirect's query string never grants anything.
3. **A gift card.** After payment the buyer lands on their gift's page, `/gifts/<giftId>`: a Drawesome-style card
   with a ribbon and bow, the plan, an optional "To", "From" and short message (checked by the existing text
   checks), the code, and a link. Copy link, Copy code, Share (Web Share API where the device has it) and Print.
   Drawesome sends no email.
4. **Unwrapping.** The recipient opens `https://drawesome.art/gift#XXXX-XXXX-XXXX-XXXX-XXXX` (the code rides the
   URL fragment, which browsers never send to a server), sees the card, signs in with a grown-up account, ticks
   the adult box and taps **Unwrap my Jam Pass**. A printed card says "go to drawesome.art/gift and enter this
   code", and `/gift` has a code box.
5. **Gift time.** Gift time is Jam Pass with no subscription: the same benefits (ad-free for you and your private
   room guests, postcards, the saved-board limit, and, for a live-mode gift, the AI coloring pages and Buddy that
   need a paid pass). Several gifts stack. If the recipient already pays for Jam Pass, the gift is **saved** and
   takes over the day the subscription stops covering them; nothing is wasted and Drawesome changes nothing at
   Stripe (section 5). When gift time ends, Jam Pass simply ends: no card on file, nothing charged. A gentle note
   shows on My studio and the Jam Pass page from seven days before.
6. **The buyer's list.** My studio (`/me`) gets "Gifts you’ve given", shown only to an account that has bought
   one, with each gift's status: waiting to be unwrapped, unwrapped (with the date, never who), or canceled
   (refunded or disputed).
7. **Refunds and disputes** from Stripe (and Radar early fraud warnings) void a code nobody has unwrapped yet; a refund or dispute after unwrapping is recorded and
   the time is left in place (section 6.7). Codes never expire.
8. **Switched off by default.** With `GIFT_PASS_ENABLED` unset every gift route answers 404, no gift link or page
   content appears, `/api/billing/config` and `/api/billing/me` answer byte for byte as today, and the webhook
   behaves as today (section 12.2 lists exactly what still differs: none of it reachable or visible). Exception:
   once a gift has been sold and not yet unwrapped, turning the switch off keeps unwrapping working (D16).
9. **Owner instructions** in `docs/GIFT_PASS_SETUP.md` (text in Appendix B) and factual additions to the Privacy
   page and the FAQ, shown only while gifts are on.

### Non-goals (v1)

- No email from Drawesome, no scheduled delivery, no "send to this address". The buyer shares the card.
- No gift of page credits, Drops or anything but Jam Pass time. No custom amounts or quantities above one.
- No promotion codes on gift checkout. No resale, transfer between accounts, or cash-out.
- No change to how Jam Pass subscriptions are bought, renewed, priced or canceled. No Stripe write on unwrapping.
- No moderator tool to void a code by hand (the owner refunds in Stripe and the webhook voids it). There is one
  read-only admin lookup by PaymentIntent id (7.10) so the owner can check a gift is unredeemed before refunding it;
  see 17 Q15.
- No QR code on the printed card (it would need a dependency; the short link plus code is enough).

---

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Gifts live in a new module pair, `server/giftStore.js` (store, codes, gift-time maths) and `server/giftPass.js` (Stripe, webhook, routes), attached to billing with a `gifts` option exactly like `creditPacks` (`billing.js:146`, `697-746` [read]) | Billing already owns the Stripe client, the one webhook endpoint, the per-profile lock, the Stripe customer and account deletion; credits proved the attach pattern under test |
| D2 | Storage is one JSON file, `DATA_DIR/.gift-pass.json` (0600, tmp + fsync + rename, like `.billing.json`, `billing.js:217-232` [read]); not PocketBase | One Docker volume keeps everything (AGENTS.md "Server data paths"); a code lookup and the redeem check-and-set must be one synchronous step, which an in-memory map over a local file gives and a PocketBase round trip does not; tests already mock PB only for auth |
| D3 | A separate Stripe Product (`STRIPE_PRODUCT_GIFT`) holds the two one-time Prices | Receipts and the Dashboard read "Jam Pass gift"; the catalog check can require exactly this product (as credits do with `STRIPE_PRODUCT_CREDITS`, `creditPacks.js:54` [read]); one-time prices never sit beside the subscription prices the portal check counts (`billing.js:451-464` [read]). The owner's default named two env price ids; this is a third id (17 Q2) |
| D4 | The plan (months) and the amount always come from the Price id, never from metadata | Same rule as credit packs (`creditPacks.js:1-8` [read]) |
| D5 | One grant function for webhook and confirm, under the buyer's profile lock, idempotent on `sha256(PaymentIntent id)` and on `sha256(session id)` | Replays, a webhook racing the success page, and out-of-order events all end with exactly one gift (6.5) |
| D6 | The success page may call `POST /api/gifts/checkout/confirm`, which retrieves the session **from Stripe** and runs the same grant | The owner's rule is "never from the success redirect alone": the redirect's `session_id` is only a pointer; the server trusts only what Stripe returns. This is how credits and Jam Pass confirm today (`creditPacks.js:445-490`, `billing.js:900-960` [read]). If the owner wants the webhook as the only path, drop the route and the page simply polls (17 Q1) |
| D7 | Codes: 20 characters from a 25-symbol alphabet with no vowels and no look-alikes, `23456789BCDFGHJKMNPQRTVWX`, shown in five groups of four; 92.9 bits [ran] | ≥ 80 bits required; no vowels means random codes cannot spell words; no 0/O, 1/I/L, 5/S, 2/Z |
| D8 | Stored as `sha256("drawesome-gift-code-v1:" + code)`; the buyer's re-show copy is AES-256-GCM under `GIFT_CODE_KEY` (server env), bound to the gift id, deleted at unwrapping, a refund void or buyer deletion (kept, hidden, through a dispute or fraud-warning void so a restored gift can show its code again: the code exists nowhere else) | Hash for lookup and single use; encryption rather than re-derivation so the key can be rotated without changing any live code, and so a copied data file alone shows no code (17 Q7 notes the backup tarball also holds `.env`) |
| D9 | Gift time is a stack: a **running** end date, plus **saved** months/milliseconds that wait while a subscription covers the account | Never wastes a gift, needs no Stripe write, leaves billing's subscription state machine untouched (5.1 compares the alternatives) |
| D10 | Entitlement reads are pure: a projection from the stored stack and billing's subscription coverage, so the moment a subscription stops covering, gift time covers, before any write; writes ("settle") only make the projection durable, with the start back-dated to the coverage end | No gap, no lost minutes, no write inside a read (5.3) |
| D11 | Unwrapping is one synchronous check-and-set in the store (no `await` between "is it unredeemed" and "mark redeemed, add time, persist") | Node runs synchronous code without interleaving, so two parallel unwraps cannot both win (credits rely on the same property, `coloringCredits.js:17-19` [read]) |
| D12 | The code is in the URL **fragment** (`/gift#CODE`), and Google Analytics never loads on any `/gift…` page or on a page whose address mentions `/gift` (the sign-in page's `?return=/gift`), extending the planned-event rule in `index.html:111-116` [read]. Because that rule runs only at page load, the router also sets `window['ga-disable-G-9TG5C3N1YP'] = true` (sticky for the rest of the page load) whenever it renders a gift path reached in-app, and the app never writes a code into the address bar or navigates in-app to an address that carries one (4.5) | Fragments never reach the server, Cloudflare, logs or `Referer`; GA sends the full page address, so it must not run where a code can be in it. GA4's history-change page views would otherwise report an in-app visit to a gift page |
| D13 | Any refund (of any amount), an open/lost dispute or a Stripe Radar early fraud warning voids an **unredeemed** gift; a won or closed-in-our-favor dispute with no refund restores it. After unwrapping, refunds, disputes and fraud warnings are recorded and the time is left; a lost dispute locks the buyer out of further gift purchases | Matches the owner's default; the recipient of a redeemed gift is usually an innocent third party; the purchase lock mirrors credits (`creditPacks.js:219`). Gift codes are the classic way to cash out a stolen card, and an early fraud warning usually arrives days before the dispute, while the code may still be unspent (17 Q17) |
| D14 | Test-mode gifts (`livemode: false`) are made and unwrap into gift time marked `test`, which gives ad-free Jam Pass but never the paid AI features | Same as a test-mode Jam Pass subscription today: `active` does not check livemode but AI coloring does (`billing.js:91-95`, `366-372` [read]) |
| D15 | To/From/message are typed **after** payment on the gift's page, checked with `checkEventText` (`server/eventText.js:26` [read]) field by field and joined, editable until the gift is unwrapped, deleted at unwrapping | Nothing is stored for an abandoned checkout; `checkEventText` passes ordinary card notes and refuses contact details, secrecy and language [ran]; `checkPlanText` would refuse "For Leo, age 7" as a lure [ran] |
| D16 | `GIFT_PASS_ENABLED` is the master switch; `GIFT_PASS_SALES_PAUSED=true` stops new purchases but keeps unwrapping, the buyer's list and cards working. With the master switch off, the site is exactly today's **only while the store holds no unredeemed gift**; once any unredeemed (or dispute-voided) gift exists, switching off falls back to "redeem-only": buying, links and config keys disappear, but `/gift`, preview, redeem, `/gifts/<id>`, `/api/gifts/mine*` and the note-free buyer list keep working (12.2) | The gift terms promise codes never expire (and US gift-card rules forbid early expiry); a switch that makes a sold code unusable is an expiry. Redeemed gift time is honored whatever the switches say |
| D17 | Redemption needs no Stripe call and no `GIFT_CODE_KEY` | A Stripe outage or a key problem never stops someone unwrapping a gift they hold |

---

## 3. Data model and storage

### 3.1 File

`DATA_DIR/.gift-pass.json`, mode 0600, written by `persist(next)`: write `<file>.<pid>.<uuid>.tmp` (0600),
`fsync`, close, `rename` (copy of `billing.js:217-232`). A change is made on a clone; the in-memory state is
replaced only after the write succeeded (same as `billing.js:234-241`). Construction does no I/O unless the file
exists; the first write creates it. A file that does not parse as the schema below makes the store `unavailable`:
every gift route answers 503 `unavailable`, entitlement reads treat gift time as absent, and the file is **never**
overwritten by an empty state (credits rule, `coloringCredits.js:12-14` [read]); the admin status shows
`mode: 'store_unreadable'`.

### 3.2 Schema (version 1)

```js
{
  v: 1,
  gifts: {
    // key: gift id "gft_" + 20 lowercase hex (randomBytes(10))
    "gft_0123456789abcdef0123": {
      id: "gft_0123456789abcdef0123",
      plan: "month" | "year",
      months: 1 | 12,            // from GIFT_PLANS by plan, never metadata
      cents: 299 | 1500,         // session.amount_subtotal, checked equal to the plan's cents
      live: true | false,        // session.livemode
      status: "unredeemed" | "redeemed" | "void",
      voidReason: null | "refunded" | "disputed" | "fraud_warning",
      selfRedeemed: false,       // set at unwrapping: recipient === buyer (kept after both ids are erased)
      codeHash: "<64 hex>",      // sha256("drawesome-gift-code-v1:" + code)
      codeBox: null | { kid: "<8 hex>", iv: "<24 hex>", tag: "<32 hex>", data: "<40 hex>" },
      buyer: "<profileId>" | null,          // null after the buyer's account is deleted
      recipient: "<profileId>" | null,      // set at unwrapping; null after the recipient's account is deleted
      note: null | { to: "", from: "", message: "" },   // each optional; null after unwrapping or buyer deletion
      paymentKey: "<64 hex>",    // sha256("drawesome-gift-pi-v1:" + PaymentIntent id)
      sessionKey: "<64 hex>",    // sha256("drawesome-gift-cs-v1:" + Checkout Session id)
      refunded: 0,               // charge.amount_refunded, cents, latest seen
      disputeStatus: null | "<Stripe dispute status>",
      fraudWarning: false,       // a Radar early fraud warning was seen for the charge
      afterRedeem: null | { refundedAt?: ms, disputedAt?: ms, disputeStatus?: string, fraudWarningAt?: ms },
      createdAt: ms, redeemedAt: ms | null, voidedAt: ms | null, updatedAt: ms
    }
  },
  holders: {
    // key: recipient profileId
    "<profileId>": {
      runningFrom: ms | 0,      // start of the current running stretch
      runningMonths: 0,         // whole months in the running stretch, counted from runningFrom
      runningExtraMs: 0,        // a resumed paused remainder added after those months
      runningUntil: ms | 0,     // derived, never added to: addMonths(runningFrom, runningMonths) + runningExtraMs;
                                // gift time covers [runningFrom, runningUntil)
      savedMonths: 0,           // whole months not started yet
      savedMs: 0,               // a paused remainder, in milliseconds
      savedSince: ms | 0,       // when the saved time began waiting (unwrap or pause time)
      allLive: true,            // false once any test-mode gift is added
      gifts: 1,                 // how many gifts this holder has unwrapped
      endedAt: ms | 0,          // when gift time last ran out (for the "ended" note), cleared on new time
      termsVersion: "<FAMILY_TERMS_VERSION>", adultConfirmedAt: ms,   // from the latest unwrap
      updatedAt: ms
    }
  },
  buyers: {
    // key: buyer profileId; only accounts that have bought or tried to
    "<profileId>": { purchaseLock: null | { reason: "dispute_lost", at: ms }, updatedAt: ms }
  },
  alerts: { unmatchedPayments: 0, erasedAccountPayments: 0, refundedAfterRedeem: 0, disputedAfterRedeem: 0,
            fraudWarnings: 0, selfRedeemedDisputes: 0, notesRefused: 0, notesSevere: 0, refundsFailed: 0,
            lastAt: ms | 0, seen: ["<32 hex>", ...] },   // seen: last 200 alert keys
  lastEventAt: ms | 0
}
```

No raw Stripe id, card detail, email, IP address or code is ever written. The open checkout (session id, plan,
expiry) lives on the buyer's billing record as `giftCheckout`, beside `creditCheckout` (`billing.js:717-724`
[read]), so billing's account deletion can expire it (6.9).

### 3.3 Indexes (memory only, rebuilt on load)

`byCodeHash: Map<codeHash, giftId>`, `byPaymentKey`, `bySessionKey`, `byBuyer: Map<profileId, giftId[]>`.

### 3.4 Invariants

1. Every check-and-change is one synchronous function: `redeem`, `mint`, `syncPayment`, `setNote`, `settle`,
   `scrub`. None awaits.
2. `status` moves only `unredeemed → redeemed`, `unredeemed → void`, and `void → unredeemed` (only when the void
   came from a dispute that Stripe now reports `won`, `warning_closed` or `prevented`, `refunded === 0` and no
   fraud warning was seen). `redeemed` is final. A `fraud_warning` void is final in v1 (the owner refunds it). A
   dispute that ended `lost` is final too (`disputeLostAt`). The restore does not need `codeBox`: the code hash
   alone unwraps a gift, so a gift whose buyer deleted their account during the dispute comes back for the
   recipient (fixer round 2, SEC2-1); only the buyer's re-show copy is gone. A refund void stays void even if the
   refund later fails (Stripe lowers `amount_refunded`): that counts one `refundsFailed` alert per failure so the
   owner refunds again, and the flag clears once Stripe reports the full refund again (SEC2-5, SEC3-3, Q22).
3. `codeBox` exists only while `buyer !== null` and either `status === 'unredeemed'` or `status === 'void'` with
   `voidReason === 'disputed'` (kept hidden so a won dispute restores a showable code). It is deleted on
   unwrapping, on a refund void, on a fraud-warning void, when a dispute ends `lost`, and on buyer deletion. It is
   only ever **shown** while `status === 'unredeemed'`.
4. A gift row is made at most once per PaymentIntent and once per session (`paymentKey`, `sessionKey` unique).
5. A holder's time is never reduced except by its own expiry, by the owner's lost-dispute option if ever chosen
   (17 Q3, off in v1), or by account deletion.
6. A profile that billing reports erased (`deletedProfileHashes`) or deletion-pending never gets a holder or buyer
   row (checked inside `redeem` and `mint` via `ctx.profileGate`).

### 3.5 Size

About 700 bytes a gift row, 200 a holder. 10,000 gifts is about 9 MB rewritten on each change, written a few
times a minute at most; fine on this server. If sales ever pass 20,000 gifts, move to one file per gift (section
16 step 6 note). The admin status reports the row count.

---

## 4. Codes

### 4.1 Generation

`GIFT_CODE_ALPHABET = '23456789BCDFGHJKMNPQRTVWX'` (25 symbols). `code = 20 × alphabet[crypto.randomInt(25)]`
(unbiased). Entropy: 20 × log2(25) = **92.9 bits** [ran]. Display and links: five groups of four joined by `-`, for
example `89BB-HKMD-VDQ8-829T-97Q2`. On the vanishingly unlikely event of a `codeHash` collision with an existing
row, generate again.

Guessing: with a billion live codes and a million guesses a day for ten years the chance of one hit is about
4.0 × 10⁻¹⁰, before any rate limit [ran].

### 4.2 Normalizing what a person types or pastes (shared, `src/data/giftPass.js`)

```js
export function normalizeGiftCode(input) {
  let text = String(input ?? '').normalize('NFKC');
  const hash = text.lastIndexOf('#');           // a pasted link: keep what follows '#'
  if (hash >= 0) text = text.slice(hash + 1);
  text = text.toUpperCase().replace(/[\s\-‐-―.·_]/g, '');
  return /^[23456789BCDFGHJKMNPQRTVWX]{20}$/.test(text) ? text : null;
}
export const formatGiftCode = (code) => code.match(/.{4}/g).join('-');
```

### 4.3 Hashing and comparing

`codeHash = sha256("drawesome-gift-code-v1:" + normalized)`. Lookup: `byCodeHash.get(hash)`, then
`crypto.timingSafeEqual(Buffer.from(row.codeHash, 'hex'), Buffer.from(hash, 'hex'))` before anything is
believed. (The map lookup's timing depends only on a hash of the attacker's own guess, so it leaks nothing about
stored codes; the explicit compare is the owner's requested constant-time check.)

### 4.4 The buyer's re-show copy

`GIFT_CODE_KEY` is 32 random bytes, base64 (`openssl rand -base64 32`). `kid = sha256(key).slice(0, 8)`.
`codeBox = AES-256-GCM(key, iv = randomBytes(12), aad = giftId, plaintext = code)`. The buyer's card view decrypts
it; a `kid` that does not match the current key, or a failed decrypt, shows the card without the code and copy
C-CARD-17. The code stays valid because only `codeHash` decides validity. Nobody, the owner included, can recover a
code that the box cannot show (only its hash is kept), so the copy never promises that support can; it offers a
refund of an unredeemed gift instead.

Key rotation: the builder supports `GIFT_CODE_KEY_PREVIOUS` (optional, same format): a box whose `kid` matches the
previous key is decrypted with it and re-boxed under the current key on the next card view. Without that, rotating
the key hides every unredeemed code from its buyer.

Without `GIFT_CODE_KEY` (or with one that is not 32 bytes) **buying** is unavailable (`mode: 'misconfigured',
reason: 'code_key_missing'`), because a gift whose code could never be shown again must not be sold; unwrapping
still works (D17).

### 4.5 Never logged, never in analytics

- No `console.*` call in the gift modules receives a code, a `codeHash`, `req.body`, a note or a Stripe id; logs
  carry gift ids and error codes only. A unit test greps the two server modules for `console.` lines and runs every
  route with a sentinel code, asserting the sentinel never appears in captured stdout/stderr.
- The code is never in a path or query string sent to the server: the recipient link uses the fragment; preview and
  redeem send it in a POST body; the buyer's card page is `/gifts/<giftId>` and fetches the code with a Bearer
  request.
- `index.html` skips GA on `/gift…` paths (`^/gifts?(/|$)`) and when the query or fragment, raw or decoded,
  contains `/gift` (D12). The server's own page-view counter (`recordPageView`, `server.js:792` [read]) records
  only a route class, never the fragment.
- **In-app navigation** (the load-time rule above does not cover it): when the router renders any gift page it
  sets `window['ga-disable-' + GA_ID] = true` before the first render, and never clears it for that page load. The
  code box on `/gift` keeps what is typed in component state only: it never writes the code into the address
  (no `pushState`/`replaceState`/`location.hash` carrying a code). No in-app `<a>` or `navigate()` targets a
  code-bearing address; the buyer card's link is text to copy or share, not a link the SPA router follows.
- **No third-party script on gift pages.** Gift pages request no ad slot and load no ad, embed or tracking script
  (Google Ad Manager runs in free spaces, `PrivacyPage.jsx:32` [read]; an ad script can read `location.href`,
  fragment included). The UI test asserts no request to any host but the page's own origin and Google Fonts on
  `/gift#…`.
- After a successful unwrap the page calls `history.replaceState(null, '', '/gift')` so the code leaves the
  address bar and the history entry.

---

## 5. Gift time and the merge with Jam Pass subscriptions

### 5.1 The choice

| Option | Problem |
|---|---|
| Stripe customer-balance credit worth the gift | Turns months into dollars: a $15 year gift on a $2.99 monthly subscription buys five months, not twelve; legacy $1.99 subscribers get more; the balance is stranded if they cancel; needs a Stripe write on every unwrap |
| Extend the subscription with `trial_end` or `pause_collection` | Changes the live subscription's status (`trialing`) or voids invoices, which billing's state machine reads as not paid (`billing.js:374-394`, `paidFamilyLineEnd` `96-121` [read]); risky in a live money path; needs Stripe writes |
| **Stack a gift-until date; saved time takes over when the subscription ends (chosen)** | None of the above. The only cost: a subscriber who keeps renewing keeps paying, and the gift waits. The unwrap screen tells them, and **Manage billing** (the existing portal, which already offers "cancel at period end", `billing.js:443-449` [read]) is one tap away |

### 5.2 The stack

Per recipient: a running stretch (`runningFrom`, `runningMonths`, `runningExtraMs`, and the derived
`runningUntil`), `savedMonths` (whole months not started), `savedMs` (a paused remainder), `savedSince`. Months
are calendar months in UTC with end-of-month clamping (`addMonths(Jan 31, 1) = Feb 28`; `addMonths(Feb 29 2028,
12) = Feb 28 2029` [ran]).

Months are always counted **from the stretch's anchor**, never added to an already-clamped end date: stacking a
gift onto running time does `runningMonths += months` and recomputes `runningUntil = addMonths(runningFrom,
runningMonths) + runningExtraMs`. Chaining `addMonths(runningUntil, 1)` would lose days at every month end
(Dec 31 + 1 → Jan 31, + 1 → Feb 28, + 1 → Mar 28, three days short of Dec 31 + 3 = Mar 31).

`coverage(profileId)` comes from billing (new internal, 7.6): `{ covers, endMs }` where `covers` is today's
`publicStatus(profileId).active` (subscription only, including the past-due grace), and `endMs` is
`paidThrough × 1000` plus the grace for `past_due`, or `null` when there is no record.

### 5.3 The projection (pure, `projectGiftTime(holder, coverage, now)`)

```text
if no holder                      -> { state: 'none' }
if coverage.covers:
    left = max(0, runningUntil - now)
    saved = savedMonths > 0 || savedMs + left > 0
    -> { state: saved ? 'saved' : 'none', savedMonths, savedMs: savedMs + left }
else:
    until = runningUntil
    if savedMonths > 0 || savedMs > 0:
        start = max(savedSince, min(now, coverage.endMs ?? now), runningUntil)
        until = addMonths(start, savedMonths) + savedMs
    -> until > now ? { state: 'running', until } : { state: until ? 'ended' : 'none', endedAt: until }
```

Every read (entitlement, AI coloring, `/api/billing/me`) uses this, so gift time covers the very moment a
subscription stops covering, before any write. Prototype timelines [ran]:

| Case | Result |
|---|---|
| A. No subscription, 1 year unwrapped Dec 25 2026 15:00 UTC | running until Dec 25 2027 15:00 |
| B. Subscriber paid through Jan 10 2027 09:00 unwraps 1 month Dec 25; turns off renewal; seen 20 minutes late | saved while covered; then running until Feb 10 2027 09:00 (start back-dated to the coverage end, nothing lost) |
| C. 1 month then 1 year unwrapped the same day, no subscription | running until Jan 25 2028 15:00 (stacked) |
| D. 1 month running from Dec 25, subscribes Jan 5 12:00 | 20.13 days saved as `savedMs`; they resume whenever the subscription stops covering |

### 5.4 Settling (the only writes besides unwrapping and scrub)

`settle(profileId)` writes the projection when it changed the shape:

- covered and `runningUntil > now`: pause. `savedMs += runningUntil - now`, the running fields go to 0,
  `savedSince = now` (a subscription bought during gift time pauses the gift, D9).
- not covered and saved time > 0: start. `runningFrom = start`, `runningMonths = savedMonths`,
  `runningExtraMs = savedMs`, `runningUntil` derived (equal to the projection's `until`),
  `savedMonths = savedMs = 0`, `endedAt = 0`.
- not covered, `runningUntil <= now`, nothing saved: `endedAt = runningUntil`, `runningUntil = 0`; delete the
  holder 30 days after `endedAt` (the "ended" note shows for 14 days).

Settle runs: inside `redeem`; from billing's `notifyEntitlementChange` before it calls `onEntitlementChange`
(`billing.js:396-403` [read]; a guard stops re-entry); from the gift timer (5.5); from a sweep every 10 minutes and
from billing's `runMaintenance` (`billing.js:1124` [read]).

### 5.5 Timer and pushes

Gift time ends without any Stripe event, so the gift module keeps **one** timer for the earliest edge across
holders: a running end, or (for holders with saved time) the billing coverage end. On fire it settles the
affected holders and calls billing's `notifyEntitlementChange(profileId)`, which reaches
`refreshFamilyRoomEntitlement` (`server.js:4602-4612` [read]) so open rooms drop ads-off, family-room and AI
pages on time. Delays are capped at 2³¹−1 ms and re-armed (as `watchPaidColoringExpiry`, `server.js:4541-4558`
[read]). `watchPaidColoringExpiry` needs no change: it reads `aiColoringPaidUntil`, which now includes gift time.

### 5.6 What the merge changes in billing

| Function (`server/billing.js`) | Change |
|---|---|
| `publicStatus` (`374`) | renamed `subscriptionStatus`; a new `publicStatus` returns it unchanged when the account has no holder row; otherwise adds `source` and `gift` and sets `active = subscription.active || gift.state === 'running' || gift.state === 'saved'` (7.5) |
| `isProfileEntitled` (`1187`) | unchanged code; now sees gift time through `publicStatus` |
| `aiColoringPaidUntil` (`366`) | `max(subscription value, gift.until)` where the gift counts only if `state === 'running'`, `holder.allLive`, and the account is not deletion-pending |
| `paidPlanInterval` (`1190`) | unchanged; for gift-only accounts it returns `null`, which Buddy already maps to the smaller of its two caps (`aiBuddy.js:223-229` [read]) |
| `notifyEntitlementChange` (`396`) | calls `gifts.settle(profileId)` first |
| `getOperationalStatus` (`480`) | keeps counting subscriptions with `subscriptionStatus`, so gift holders never inflate the admin subscriber counts; gift counts go in the separate `gifts` key |
| `POST /api/billing/checkout` (`776-800`) | unchanged: it blocks on a Stripe subscription (`findBlockingSubscription`), not on `publicStatus().active`, so a gift holder can still subscribe ("Subscribe to Jam Pass", C-FAM-4) [read] |

Benefits a gift holder gets, all through the existing checks: ad-free in any room and for guests in rooms they host
(`server.js:4490-4496`, `4582-4590`), postcards, the Jam Pass board limit (`server.js:474`), and for live gifts AI
coloring pages within the monthly allowance and Buddy (`server.js:4505-4508`, `aiBuddy.js:656`). [read]

---

## 6. Stripe

### 6.1 Catalog check

`ensureGiftCatalogValidated()` (cached exactly like credits, `creditPacks.js:85-115`: a good answer holds for the
process, a bad one is retried after five minutes). For each plan:

```js
price.active === true && price.type === 'one_time' && !price.recurring && price.currency === 'usd' &&
price.unit_amount === GIFT_PLANS[plan].cents && !price.custom_unit_amount &&
(!price.billing_scheme || price.billing_scheme === 'per_unit') && !price.transform_quantity &&
Object.keys(price.currency_options || {}).every((c) => c === 'usd') &&
idOf(price.product) === STRIPE_PRODUCT_GIFT && typeof price.product === 'object' && price.product.active === true
```

Retrieved with `expand: ['product', 'currency_options']`. The product must come back expanded and active (credits'
stricter rule, `creditPacks.js:95-97` [read]; `active !== false` would pass a product Stripe did not expand). A
price with extra `currency_options` is refused: Checkout would charge some buyers in another currency, and the
grant (6.5) would then refuse the paid session.

`GIFT_PLANS` (`src/data/giftPass.js`):

```js
export const GIFT_PLANS = Object.freeze([
  Object.freeze({ id: 'month', months: 1,  cents: 299,  priceEnv: 'STRIPE_GIFT_PRICE_MONTH', label: '1 month of Jam Pass' }),
  Object.freeze({ id: 'year',  months: 12, cents: 1500, priceEnv: 'STRIPE_GIFT_PRICE_YEAR',  label: '1 year of Jam Pass' }),
]);
```

The two Price ids must differ. Buying also requires billing's own Jam Pass catalog to validate
(`ensureCatalogValidated`, `billing.js:418`): a Jam Pass gift is not sold where Jam Pass is not.

### 6.2 When buying is open

`purchasesOpen = GIFT_PASS_ENABLED && !GIFT_PASS_SALES_PAUSED && STRIPE_CHECKOUT_ENABLED && billing catalog ok &&
gift catalog ok && webhook secret set && PUBLIC_ORIGIN set && GIFT_CODE_KEY valid && store readable`.

### 6.3 `POST /api/gifts/checkout`

Order, all inside `withProfileLock(profileId)`:

1. gates: erased → 410 `account_deleted`; deletion pending → 409 `account_deletion_pending`; buyer `purchaseLock` →
   423 `purchases_locked`; 5 gifts already made for this buyer in this UTC day → 429 `daily_gift_limit`; 20
   unredeemed gifts held by this buyer → 409 `too_many_unredeemed`.
2. `recordTermsAcceptance(profileId)`, `getOrCreateCustomer(profileId)` (billing's, `billing.js:642-692` [read]).
3. one open gift checkout per account: reuse it for the same plan (return its URL), expire it for the other plan
   (credits' code, `creditPacks.js:373-392`).
4. create the session:

```js
{
  mode: 'payment',
  customer: customerId,
  client_reference_id: profileId,
  line_items: [{ price: priceIds[plan], quantity: 1 }],
  automatic_tax: { enabled: automaticTax },
  ...(automaticTax ? { customer_update: { address: 'auto' } } : {}),
  custom_text: { submit: { message: GIFT_CHECKOUT_NOTE } },          // copy C-STRIPE-1
  payment_intent_data: {
    metadata: { kind: 'jam_pass_gift', profile_id: profileId, plan },
    ...(statementSuffix ? { statement_descriptor_suffix: statementSuffix } : {}),   // statementSuffixFrom(), creditPacks.js:42
  },
  metadata: { kind: 'jam_pass_gift', profile_id: profileId, plan },
  expires_at: nowSeconds + 3600,
  adaptive_pricing: { enabled: false },        // charge in USD only; see below
  success_url: `${publicOrigin}/gift/thanks?session_id={CHECKOUT_SESSION_ID}`,
  cancel_url: `${publicOrigin}/gift/buy?checkout=canceled`,
  // + branding_settings: { display_name } with the same refused-param retry as billing.js:864-876
}
```

`adaptive_pricing: { enabled: false }`: with Stripe's Adaptive Pricing on (an account setting), Checkout may charge
a foreign buyer in their own currency, and the session's `currency`/`amount_subtotal` then fail the USD check in
6.5, so a paid buyer would get no code. If Stripe refuses the parameter (older API version), the session is
created without it (same refused-param retry as `branding_settings`), the admin status shows
`adaptivePricingParam: false`, the admin card says "Stripe refused the US-dollar setting", and only then does the
setup doc (step 1.6) tell the owner to turn Adaptive Pricing off. That setting is account-wide (it also changes the
Jam Pass subscription and page-credit checkouts), so the doc no longer asks for it otherwise (focused round 1, UX3-3).
A paid session that still arrives in another currency is an `unmatched` alert for a manual refund, never a gift
whose amount was not checked. (Credit packs have the same exposure today; see Review notes.)

No `allow_promotion_codes` (never offered on gifts, whatever `STRIPE_ALLOW_PROMOTION_CODES` says). Idempotency key
`drawesome-gift-checkout-v1-<uuid>`, stored on the buyer's `giftCheckout` before the call (credits pattern).

### 6.4 Webhook routing (a change to `billing.js:564-600`)

Today credit packs claim every `charge.*` event when packs are configured and the event is then marked processed
(`billing.js:578-585`, `creditPacks.js:181-191` [read]); a gift refund would never reach gift code. New dispatch,
before the family path:

```js
const handlers = [creditPacks, gifts].filter((h) => h?.claims(event));
if (handlers.length) {
  for (const h of handlers) await h.handleEvent(event);     // each re-reads the PaymentIntent and ignores other kinds
  commit((draft) => { markProcessed(draft, event); if (creditPacks?.claims(event)) draft.lastCreditEventAt = now(); });
  return res.json({ received: true });
}
```

A throw from either handler answers 500 and leaves the event unprocessed, so Stripe retries; both handlers are
idempotent, so the one that already ran converges again.

`gifts.claims(event)`: a `checkout.session.*` event whose object has `mode === 'payment'` and
`metadata.kind === 'jam_pass_gift'`; or a `charge.refunded`, `charge.refund.updated`, `refund.created`,
`refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
`radar.early_fraud_warning.created` or `radar.early_fraud_warning.updated` event (focused round 1, SEC3-4:
Stripe's event docs say `charge.refund.updated` is sent for some payment methods only, and Refund objects carry
`charge` and `payment_intent` for every refund; read from the docs, not yet checked against real Stripe; the setup
doc's step 5.7 tries a failing refund in test mode. `GIFT_WEBHOOK_EVENT_TYPES` in `server/giftPass.js` is the list,
and a test checks the setup doc names each one) while `STRIPE_PRODUCT_GIFT` and both gift prices are set, or while the
store holds any gift or gift time (`store.hasRows()`, fixer round 2, SEC2-4: a refund must still cancel a sold code
after the owner took the gift prices out). A deployment that never sold a gift never reads PaymentIntents for
gifts: today's behavior. A gift-kind charge event while the store is unreadable answers 500 (not processed), so
Stripe sends it again once the file is fixed. None of these types is in
`FAMILY_EVENT_TYPES` (`billing.js:13-19` [read]), so claiming them takes nothing from the subscription path.

The gift module (store + webhook handler) is **always constructed**, and `claims`/`handleEvent` do **not** look at
`GIFT_PASS_ENABLED` or `GIFT_PASS_SALES_PAUSED`: a buyer who paid in a checkout opened just before the owner
switched gifts off or paused sales still gets the gift (or, if the gift prices were removed from the env, an
`unmatched` alert for a manual refund). Without this, the event would fall to the family path, be marked processed
and ignored, and the payment would be lost silently. The switch only decides routes, pages and config keys.

### 6.5 The grant (`grantSession(session)`, under the buyer's lock, session retrieved with `expand: ['line_items']`)

1. `sessionProblem(session)`: `mode`, `metadata.kind`, `client_reference_id === metadata.profile_id`, exactly one
   line item at quantity 1, its Price in the gift map, `amount_subtotal === plan.cents`, `currency === 'usd'`, no
   `total_details.amount_discount`. A problem on a paid session **whose `metadata.kind` is `jam_pass_gift`** →
   alert `unmatched` (counted once per payment) and no gift. A session of any other kind is not a gift: the
   webhook never claims it, and confirm answers 400 `invalid_checkout_session` without an alert (so a buyer
   pasting a credits or Jam Pass session id into the gift confirm cannot inflate the manual-refund counter).
2. `payment_status !== 'paid'` → `payment_pending`, no gift (async methods finish through
   `checkout.session.async_payment_succeeded`).
3. buyer gate: erased or deletion pending → alert `erased`, no gift (the owner refunds it in Stripe; the admin
   status counts it). Customer mismatch with the buyer's billing record → alert `unmatched`.
4. retrieve the PaymentIntent (`expand: ['latest_charge']`); its metadata must carry the same kind and profile.
5. `store.mint({ paymentKey, sessionKey, plan, cents, live: session.livemode === true, buyer })`: if a row exists
   for `paymentKey` or `sessionKey`, return it (replay, confirm racing webhook); else generate the code, write the
   row with `codeBox`, persist.
6. reconcile at once (6.7), under the payment's own lock with a fresh read of the PaymentIntent: a refund or
   dispute Stripe processed before this grant voids the new row immediately.
7. clear the buyer's `giftCheckout` if it names this session.

Returns `{ giftId, test }` or `{ problem }`.

### 6.6 Other session events

`checkout.session.expired` and `checkout.session.async_payment_failed`: clear the buyer's `giftCheckout` if it
names that session. `checkout.session.completed` and `async_payment_succeeded`: retrieve and grant (6.5).

### 6.7 Refunds and disputes (`reconcile`, cumulative, order-safe)

For a charge, refund or fraud-warning event: find the PaymentIntent named by the object (or by its `charge`), then
inside the payment's own lock, `gift:<paymentKey>`, retrieve it with `latest_charge`, read `charge.amount_refunded`
and, when `charge.disputed`, the latest dispute's status (`stripe.disputes.list({ payment_intent, limit: 1 })`, as
`creditPacks.js:197-201`). Every reconcile of one payment takes that same lock and reads Stripe inside it: charge,
refund and fraud-warning events, and the grant (which holds the buyer's lock first; nothing takes the two the other
way round), whoever bought it and whether or not they have deleted their account since. Before focused round 1 the
events took the buyer's lock, or `gift:<paymentKey>` once the buyer was erased, while the grant held the buyer's
lock, so after an erasure a late completion and a dispute close never waited for each other and a stale read could
cancel again a gift whose dispute was won (SEC3-1), or flag a refund that went through as failed (SEC3-2). Each read
also takes a store ticket (`store.beginPaymentRead()`) just before it starts, and `syncPayment` ignores a read that
began before the one already applied to that payment (`{ changed: false, stale: true }`; in memory only, since
every read in a process began after every read of an earlier one). That is read order, not a ranking of statuses:
a newer read that sees a dispute open again still applies. Then the synchronous
`store.syncPayment(paymentKey, { refunded, disputeStatus, fraudWarning, read })`:

- `unredeemed` and (`refunded > 0` or dispute status in `warning_needs_response, warning_under_review,
  needs_response, under_review, lost`, or a fraud warning) → `void`, `voidReason` = `refunded` if refunded,
  else `fraud_warning` if warned, else `disputed`; `voidedAt = now`. `codeBox = null` except for a `disputed`
  void (kept hidden, invariant 3).
- `void` with `voidReason 'disputed'`, `refunded === 0`, no fraud warning, and dispute now `won`,
  `warning_closed` or `prevented` → back to `unredeemed`; the kept `codeBox` lets the buyer's card show the code
  again. A disputed void that turns into a refund or `lost` deletes the box.
- `redeemed` and (refund > 0, any dispute, or a fraud warning) → set `afterRedeem` (first time only), bump the
  alert counter (and `selfRedeemedDisputes` when `selfRedeemed`), leave the holder's time alone (D13, 17 Q3).
- dispute `lost` → buyer `purchaseLock = { reason: 'dispute_lost' }` (whatever the gift's status).
- no row for `paymentKey` yet (refund before the grant) → nothing; the grant's step 6 applies it.
- `amount_refunded` now lower than the refund already recorded (a refund that failed or was canceled) → the gift
  stays as it is and one `refundsFailed` alert is counted (once per failure: `refundFailures` numbers them); the
  admin card lists it under "Need a refund in Stripe" and the lookup says the refund failed (fixer round 2,
  SEC2-5). When Stripe reports the recorded amount again (the owner refunded it again in full) the flag clears; a
  later failure is a new alert. The admin status' `refundsFailedOpen` counts the failures not yet refunded again,
  and the card's "Need a refund in Stripe" uses it (focused round 1, SEC3-3). An unknown amount is never read as 0.

The grant (6.5) first looks for a gift already made from the payment or the session and, if there is one, answers
with it (after reconciling) before any other check, so a late or repeated `checkout.session.completed` after the
buyer deleted their account, or after the gift prices changed, never counts a "manual refund" alert for a payment
that already became a gift (fixer round 2, SEC2-2).

Fraud warnings: for a `radar.early_fraud_warning.*` event the object names `payment_intent` (or `charge`, whose
PaymentIntent is read); the reconcile also lists `stripe.radar.earlyFraudWarnings.list({ payment_intent, limit: 1
})` inside the lock so a warning that came before the grant is applied by grant step 6. A warning voids an
unredeemed gift and counts `fraudWarnings` as a manual-refund alert: Drawesome never refunds by itself; Stripe's
guidance is to refund a warned charge to avoid the dispute. The setup doc says so. The restricted key needs read
access to Radar early fraud warnings.

Replays and out-of-order delivery converge because every call reads Stripe's current cumulative numbers inside the
lock, so each later holder of the lock sees a state at least as new as the previous one (`creditPacks.js:325-329`
[read]).

### 6.8 Races and their outcomes

| Race | Outcome |
|---|---|
| Webhook and confirm grant the same session | Serialized by the buyer lock; the second finds the row by `paymentKey` and returns it |
| Same `checkout.session.completed` delivered twice | `processedEvents` short-circuits (`billing.js:575`); even without it, `mint` is idempotent |
| `charge.refunded` before `checkout.session.completed` | Refund finds no row; the grant mints and immediately voids (6.5 step 6) |
| Two unwraps of one code at once (same or different accounts) | `redeem` is synchronous; exactly one succeeds; the other sees `redeemed` (409, or 200 `already` for the same account) |
| Unwrap and refund at once | Whichever commits first wins: unwrap first → refund recorded after redeem, time kept; void first → unwrap answers 410 `gift_canceled` |
| Unwrap while the recipient's account deletion runs | `redeem` checks billing's erased/pending gate; `scrub` runs after billing marks the profile; a holder row is never recreated for an erased profile |

### 6.9 Account deletion and Stripe

`cancelAndDeleteProfile` (`billing.js:1059-1122`) and `retryCancellation` (`980-1057`) gain
`giftCheckoutSessionId` beside `creditCheckoutSessionId`: an open gift checkout is expired before the account is
erased. A gift paid after the buyer's erasure becomes an `erased` alert for a manual refund (6.5 step 3).

### 6.10 Test mode

A `livemode: false` session mints a gift with `live: false`. Its card shows a "Test gift" ribbon (C-CARD-6), and
unwrapping it adds time with `allLive = false` (ad-free Jam Pass, never the paid AI features, D14).

---

## 7. Routes

All `/api/gifts/*` routes answer only when gifts are **live**: `GIFT_PASS_ENABLED` is on, or the store holds an
unredeemed or dispute-voided gift ("redeem-only", D16). In redeem-only mode `POST /api/gifts/checkout` answers
404 and everything else works; the check is made per request (not at boot) so the routes disappear on their own
once the last held code is unwrapped. When not live, the SPA fallback answers `404 {"error":"not found"}`
(`server.js:15559-15561` [read]). Every response sets
`Cache-Control: private, no-store` and `Vary: Authorization`. Auth is billing's `identityFrom` (Bearer PocketBase
token, `billing.js:275-283`). Errors are `{ "error": "<code>" }` unless shown.

### 7.1 `POST /api/gifts/checkout` (Bearer)

Body `{ "plan": "month" | "year", "adultConfirmed": true, "termsVersion": "<FAMILY_TERMS_VERSION>" }` →
`200 { "url": "https://checkout.stripe.com/..." }`.

Errors: 503 `purchases_unavailable`; 401 `sign_in_required`; 429 `slow_down` (6/min/account); 400
`adult_confirmation_required`; 400 `unknown_plan`; 410 `account_deleted`; 409 `account_deletion_pending`; 423
`purchases_locked`; 429 `daily_gift_limit`; 409 `too_many_unredeemed`; 409 `checkout_in_progress`; 502
`checkout_failed`.

### 7.2 `POST /api/gifts/checkout/confirm` (Bearer)

Body `{ "sessionId": "cs_..." }`. Works while sales are paused. Retrieves the session from Stripe, checks owner and
customer as `creditPacks.js:455-470`, runs `grantSession` →
`200 { "giftId": "gft_…", "test": false }`.

`sessionId` must match `^cs_(test|live)_[A-Za-z0-9]{10,200}$` before any Stripe call. A retrieved session that is
not `mode: 'payment'` with `metadata.kind === 'jam_pass_gift'` answers 400 `invalid_checkout_session` and raises no
alert (6.5 step 1).

Errors: 503 `billing_not_configured`; 401; 429 `slow_down` (12/min); 400 `invalid_checkout_session`; 404
`checkout_session_not_found`; 403 `checkout_session_not_owned`; 409 `checkout_not_complete`; 409
`payment_pending`; 410 `account_deleted`; 409 `account_deletion_pending`; 502 `checkout_confirmation_failed`.

### 7.3 `GET /api/gifts/mine` (Bearer)

`200 { "gifts": [ { "id", "plan", "label", "status", "voidReason", "test", "createdAt", "redeemedAt",
"voidedAt", "hasNote", "to" } ] }`, newest first, at most 100. `to` is the buyer's own To name while the note lasts
('' without one, and after unwrapping), so a buyer can tell same-day gifts apart (fixer round 1). Never the
recipient's account, never the code. 401 when signed out;
503 `unavailable` when the store is unreadable.

### 7.4 `GET /api/gifts/mine/:giftId` (Bearer, buyer only)

`:giftId` must match `^gft_[0-9a-f]{20}$` (else 404). Another account's gift answers 404 (not 403: existence is
not revealed). `200`:

```json
{ "id": "gft_…", "plan": "year", "label": "1 year of Jam Pass", "months": 12, "status": "unredeemed",
  "voidReason": null, "test": false, "createdAt": 0, "redeemedAt": null, "voidedAt": null,
  "code": "89BB-HKMD-VDQ8-829T-97Q2", "codeShown": true,
  "note": { "to": "Maya", "from": "Grandma Jo", "message": "Merry Christmas!" }, "editable": true }
```

`code` is `null` (and `codeShown: false`) when the gift is not `unredeemed`, the box is missing, or decryption
fails. Rate limit 60/min/account.

### 7.5 `PUT /api/gifts/mine/:giftId/note` (Bearer, buyer only)

Body `{ "to": "", "from": "", "message": "" }` (each optional string; empty clears). Limits: `to` and `from` ≤ 40
characters, `message` ≤ 200 (after `cleanMessage`). Each non-empty field goes through
`checkEventText(field, { max })`, then the three joined with `" \n "` go through `checkEventText(joined,
{ max: 300 })` so a phone number split across fields is still caught. Only `unredeemed` gifts are editable.
Rate limit 20/hour/account.

`200 { "note": { … } }` | 400 `{ "error": "note_refused", "field": "to"|"from"|"message"|"all", "reason":
"language"|"contact_details"|"flagged"|"too_long" }` | 409 `gift_not_editable` | 404. A refusal stores nothing
and bumps `alerts.notesRefused`. When `checkEventText` returns `report: true` (a severe word: someone tried to
write it on a card that may well be for a child), it also bumps `alerts.notesSevere` and files one automatic
report the way the Wall does (`server.js:11902-11906` [read]): `fileReport({ room: 'GIFTS', reason: 'gift note
refused for a severe word (gift <giftId>)', reporterName: 'gift-filter', source: 'auto' })`. The report carries
the gift id but **not** the refused text or any name, so it holds no buyer-typed personal data and needs no
redaction on deletion; at most one report per gift per day.

### 7.6 `POST /api/gifts/preview` (no auth needed)

Body `{ "code": "<as typed or pasted>" }`. `200`:

```json
{ "status": "unredeemed", "plan": "year", "label": "1 year of Jam Pass", "months": 12, "test": false,
  "note": { "to": "Maya", "from": "Grandma Jo", "message": "Merry Christmas!" } }
```

For a redeemed gift `200 { "status": "redeemed", "label", "mine": true|false }` (`mine` only when a Bearer token
for the recipient came with the request); for a void gift `200 { "status": "void", "label" }`. No note for
either. Errors: 400 `invalid_code` (shape), 404 `gift_not_found`, 423 `{ "error": "too_many_attempts",
"retryAfterSec": n }`, 503 `unavailable`. Shape errors and not-found count as failed attempts (8).

### 7.7 `POST /api/gifts/redeem` (Bearer)

Body `{ "code": "…", "adultConfirmed": true, "termsVersion": "<FAMILY_TERMS_VERSION>" }`. Synchronously:
lockout check, gate (erased 410 `account_deleted`, pending 409 `account_deletion_pending`), lookup,
compare, status check, then mark `redeemed` (`recipient`, `redeemedAt`, `selfRedeemed = recipient === buyer`,
`codeBox = null`, `note = null`), add the months to the holder (running → `runningMonths += months`, `runningUntil`
recomputed from the anchor (5.2); covered by a subscription → `savedMonths += months`, `savedSince = savedSince ||
now`; otherwise start now with `runningFrom = now`, `runningMonths = months`), record the adult confirmation on
the holder (`termsVersion`, `adultConfirmedAt`), settle, persist, then notify entitlement (outside the sync step).

`200`:

```json
{ "redeemed": true, "already": false, "label": "1 year of Jam Pass", "months": 12, "test": false,
  "note": { "to": "Maya", "from": "Grandma Jo", "message": "Merry Christmas!" },
  "gift": { "state": "running", "until": 1798210800000, "savedMonths": 0, "savedDays": 0 } }
```

(`note` is the note as it was just before it was deleted, so the success screen can show it once.) The same
account sending the same code again gets `200 { "redeemed": true, "already": true, "label", "gift" }`.

Errors: 401 `sign_in_required`; 400 `adult_confirmation_required`; 400 `invalid_code`; 404 `gift_not_found`;
409 `gift_already_redeemed`; 410 `gift_canceled`; 423 `too_many_attempts` (+ `retryAfterSec`); 410
`account_deleted`; 409 `account_deletion_pending`; 503 `unavailable`.

### 7.8 Changes to billing routes

- `GET /api/billing/config` (`billing.js:748-768`): adds `gifts` **only while gifts are live** (7, D16):
  `{ "enabled": true, "redeemOnly": false, "purchases": true|false, "tax": true|false, "plans": [ { "id": "month",
  "label": "1 month of Jam Pass", "months": 1, "display": "$2.99" }, { "id": "year", …, "display": "$15.00" } ] }`;
  `plans` is `[]` and `purchases` false unless buying is open (6.2). In redeem-only mode `redeemOnly: true`,
  `purchases: false`, `plans: []`, and the client shows no buy link anywhere. Display amounts come from the
  verified Stripe prices.
- `GET /api/billing/me` (`770-775`): unchanged for accounts without a holder row. With one:
  `{ …today's fields, "active": <merged>, "aiColoringPaid": <merged>, "source": "subscription"|"gift"|null,
  "gift": { "state": "running"|"saved"|"ended", "until": ms|null, "savedMonths": n, "savedDays": n,
  "endingSoon": bool, "endedAt": ms|null, "test": bool } }`. `source` is `subscription` when the subscription
  covers, `gift` when gift time is running, `null` otherwise. `savedDays = round(savedMs / 86,400,000)`.
  `endingSoon` = running and `until - now ≤ 7 days`. An account with gift time but no billing record gets today's
  "no record" object plus these keys.
- `GET /api/admin/billing` (`getOperationalStatus`, `billing.js:473-501`): adds `gifts: { mode: 'off'|'paused'|
  'ready'|'redeem_only'|'misconfigured'|'store_unreadable', reason, catalogValidated, salesPaused,
  adaptivePricingParam, sold, unredeemed, redeemed, voided, holdersRunning, holdersSaved, unmatchedPayments,
  erasedAccountPayments, fraudWarnings, refundsFailed, refundsFailedOpen, refundedAfterRedeem, disputedAfterRedeem,
  selfRedeemedDisputes, notesRefused, notesSevere, lastAlertAt, lastGiftEventAt, rows }` only when the gift module is configured
  or holds rows. `LiveAdmin.jsx` (around `874-905`) shows one "Jam Pass gifts" card when `billing.gifts` exists.

### 7.9 Page shell and headers (`server.js`)

- New middleware (its own, like the credits one at `server.js:15520-15524`, to stay off the shared line other
  branches extend): for paths matching `^/gifts?(?:/|$)`, **while gifts are live**, `X-Robots-Tag: noindex,
  nofollow` and `Referrer-Policy: no-referrer`. When not live these paths get today's headers.
- `seoOverridesFor` (`15388`): `/gift` → `{ title: "You’ve been sent a Drawesome gift 🎁", description: "Open the
  link to unwrap it.", omitUrl: true }`; `/gift/buy` → `{ title: "Give Jam Pass as a gift: Drawesome",
  description: "Give a grown-up 1 month or 1 year of Jam Pass: ad-free Art Jams, coloring pages and postcards.",
  omitUrl: true }`; `/gifts/*` and `/gift/thanks` → the `/gift` override. (Only while gifts are on; otherwise
  these paths render today's default shell.)
- `robots.txt` (`server.js:15472-15476`, one template string): add `Disallow: /gift` (which also covers
  `/gifts/` by prefix) **only while gifts are live**, so with the switch off and no held codes `robots.txt` is byte
  for byte today's (the owner's "rest of the site byte-identical"). Gift pages also carry the noindex header, so a
  crawler that read an older `robots.txt` still does not index them.

### 7.10 `POST /api/admin/gifts/lookup` (admin, `adminGuard` as `server.js:10362-10364` [read])

Body `{ "paymentIntent": "pi_…" }` (shape `^pi_[A-Za-z0-9]{10,200}$`). The server hashes it into `paymentKey` and
answers `200 { "found": true, "status", "voidReason", "plan", "live", "createdAt", "redeemedAt", "voidedAt",
"selfRedeemed", "refunded", "disputeStatus", "fraudWarning", "refundFailed" }` or `200 { "found": false }`. Never the code, the
note, the buyer or the recipient. Rate limit 30/min. Answers while the switch is on, and with the switch off
while the store holds any gift or gift time (`store.hasRows()`), since refunds can arrive at any time; with the
switch off and nothing ever sold it falls through to the app's own 404 before the admin check, as before gifts. `LiveAdmin.jsx`'s gifts card gets one input ("Check a payment
before refunding: paste the Stripe payment id") and shows the status line.

Why: the gift terms promise a refund of an unredeemed gift within 14 days, and a refund of a redeemed gift is money
lost with the time kept (D13). Without this the owner cannot tell which case a payment is before pressing Refund
in Stripe; the PaymentIntent id is what the Stripe Dashboard shows on the payment page.

### 7.11 Gift codes in public chat and public text

A gift code is a bearer value worth money, and "I got you a present" is a grooming lure's natural shape. Today the
room chat gate passes a gift code in its printed form: `i got you a present 89BB-HKMD-VDQ8-829T-97Q2` and
`89bb hkmd vdq8 829t 97q2` both come back `ok` from `gateMessage` [ran, Appendix A.3] (the `/gift#…` link form is
already refused as a path). Friend codes have the same problem and are masked in public rooms
(`maskFriendCodes`, `server.js:9447`, `server/messageGate.js:1850-1854` [read]); gift codes get the same rule:

- `maskGiftCodes(text)` in `server/messageGate.js` (beside `maskFriendCodes`): replaces with `*` every symbol of a
  run of the gift alphabet, case-insensitive, of **12 or more** symbols that holds at least one letter and one digit
  (a full code, or three or more of its groups). Fixer round 1 (SEC1-1) widened what counts as one run, since
  ordinary punctuation got around the first version: the text is read with marks, zero-width and other format
  characters dropped, NFKC applied (fullwidth, circled, styled forms) and look-alike letters folded to Latin
  (`server/lookalikes.js`); groups joined by up to 8 characters that are neither letters nor digits (any
  punctuation, symbol, emoji or space: `/ , + | :`, single spaced-out characters) are one stretch; stretches of 4 or
  more symbols with up to 24 characters of anything between them (`89BB then HKMD`, `89BB-HKMD and then VDQ8…`)
  are one run. Ordinals and clock times (`23rd`, `25th`, `9pm`) and a 3- or 6-digit hex colour after `#` are never
  groups, so dates and palettes in titles still pass. Fixer round 2 (SEC2-3): a letter or digit outside the
  alphabet inside a code (`89BBoHKMD…`, `g.join('lol')`, `0`, `1`, `é`) made the whole word not count. Now a word
  with such joiners is one group of its symbols when it has at most one joiner per three symbols and 4 or more
  symbols with a digit 2-9 (7 or more without one); otherwise a word with a digit gives its runs of 3 or more
  symbols, runs at most 3 characters apart joined. Plain words never count (fragments like `NGTH`, `GHT`, `TCH`
  are everywhere in English), and names like `Batman123`, `Tommy99`, `bluebird22` do not add up. Known limits: a
  code split across several chat lines, spelled out in words ("eight nine bee bee"), or with a joiner after every
  symbol or two (`8o9oBoB…`) is not caught; three or more short names with digits in a row (`Max99 Bob22 Ted33`)
  are starred (Q21). The code's 92.9 bits, the unwrap lockout and the AI chat check are the real defense; the mask
  stops casual sharing.
- `maskPublic` (`server.js:9447`) applies it in public rooms whenever gifts are live, after `maskFriendCodes`.
  Private rooms (people who invited each other) are not masked, so "here's your gift, Mum" works in a family room.
- `checkEventText` refuses text that `maskGiftCodes` would change as `contact_details` (beside the friend-code line,
  `server/eventText.js:67` [read]) whenever gifts are live, so Wall titles, plan names and gift notes cannot carry a
  code either.
- Off (not live): neither rule runs, so chat and public text are byte for byte today's.
- Tests: the gift-code forms above are masked in a public room and passed in a private one; the existing chat test
  corpus (`node --test test/chat-gate.test.mjs test/chat-gate-perf.test.mjs test/event-text.test.mjs`)
  shows no new refusals or masks, and the gate's speed budget still holds.

---

## 8. Rate limits and abuse

| Limit | Value | Key | Store |
|---|---|---|---|
| Checkout create | 6 / minute | account | billing `rateOk` (memory) |
| Confirm | 12 / minute | account | memory |
| Card view | 60 / minute | account | memory |
| Note save | 20 / hour | account | memory |
| Preview + redeem requests | 30 / minute | IP (`clientIp`, `server.js:11441`) | memory |
| Failed code attempts (bad shape, not found) | 10 in 15 minutes → locked 15 minutes; 30 in 24 hours → locked until 24 hours after the first | IP | memory, LRU 10,000 keys |
| Failed code attempts | 5 in 15 minutes → locked 15 minutes; 15 in 24 hours → locked 24 hours | account (redeem only) | memory, LRU 10,000 keys |
| Site-wide failed attempts | over 500 in an hour → admin alert counter (no lock, so an attack cannot lock everyone out) | site | memory |
| Gifts bought | 5 per UTC day; 20 unredeemed at once | buyer | from the store |

A locked request answers 423 with `retryAfterSec` without looking the code up. Valid lookups never count. The
counters are in memory and reset on restart; with 92.9-bit codes they are a courtesy against noise, not the
defense (4.1). The IP key is the client address from `clientIp` (Cloudflare header only when trusted); an IPv6
address counts by its /64 (`attemptIpKey` in `server/giftPass.js`, fixer round 1, SEC1-3), since one home or
phone network hands out many addresses inside it. Known cost, kept on purpose: the IP lock also refuses a valid
code from that address (a lock that let the right code through would tell a guesser which code is right), so
ten bad codes from one shared address (a school, a carrier's shared IPv4) hold every family behind it for 15
minutes, thirty for a day. See open question Q20.

---

## 9. Pages

### 9.1 Routes (client, `src/Router.jsx`)

| Path | Page | Who |
|---|---|---|
| `/gift/buy` (`?plan=month|year`, `?checkout=canceled`) | Buy | signed-in grown-ups buy; signed out see "Create an account or sign in" |
| `/gift/thanks?session_id=cs_…` | Wrapping (confirm + poll) | the buyer |
| `/gifts/<giftId>` | The buyer's gift card, note form, share, print | the buyer |
| `/gift` and `/gift#<code>` | Unwrap | anyone with the code; unwrapping needs a grown-up account |
| `/me` | "Gifts you’ve given" list; gift-time lines in "Your plan" | signed in |
| `/jam-pass` | gift-time card state; "Give Jam Pass as a gift" link | everyone |

One lazy chunk, `src/components/GiftPages.jsx` (with `GiftCard.jsx`, `gift.css`), picks the page from the path.
While `/api/billing/config` has no `gifts` key (gifts not live) the router does **not** match gift paths at all:
they fall through to today's unknown-path branch (`Router.jsx:242`, the homepage [read]), the gift chunk is never fetched, and nothing
links to them, so the off site looks exactly like today's. C-OFF-1 is used only while gifts are live but the store
is unreadable (503 `unavailable`). `"/gift"` joins the `pageInk` exclusion list
(`Router.jsx:118`, prefix match also covers `/gifts`) so the doodle layer never lands on a card or a print, and the
canonical regex at `Router.jsx:100` gains `gifts?` so these pages canonicalize to `/`.

Sign-in round trip: `safeSignInReturn` (`src/utils/signInReturn.js:4-27`) gains its own line (not an edit of the
long regex, which `wip/sketchbook` also edits):
`if (/^\/gift(?:\/buy(?:\?plan=(?:month|year))?)?$/.test(requested)) return requested;`.
The unwrap page sends a signed-out visitor to `/signup?return=/gift#<CODE>` (the code stays in the sign-in page's
fragment); `SignupPage.jsx` carries `window.location.hash` onto the return path only when `returnPath === '/gift'`
and the hash normalizes to a code (`normalizeGiftCode`). The "continue" button label for `/gift` and `/gift/buy` is
C-SIGNUP-1/2. Google sign-in uses a popup (`src/utils/auth.js:138-150` [read]), so the page and its fragment stay.

No new `localStorage`, `sessionStorage` or IndexedDB key: the code lives only in the fragment and in memory, so
`src/utils/wipeLists.js` is unchanged and `test/account-wipe-lists.test.mjs` must still pass. If the builder finds
it needs one, it goes in the wipe lists in the same commit.

### 9.2 The gift card (`GiftCard.jsx`, shared by buy preview, buyer card, unwrap and print)

- 7:5 landscape box. Cream paper `#fffdf4`, 2px ink border `#26281f`, offset shadow `5px 5px 0 #d9d691` (the
  Jam Pass card's look, `App.css:9494` [read]). A vertical ribbon band in `var(--brand-blue)` (#0878d1) at 30% from
  the left and a horizontal band at 38% from the top; an inline SVG bow (two loops, two tails, a knot) where they
  cross, in `#0878d1` with a `#064d86` outline. Decorative SVG is `aria-hidden`.
- Text on the paper area right of the ribbon (on phones below the horizontal band): kicker (C-CARD-1/2), title =
  plan label in the display font, message in body font italic, "From …" line, and on the buyer's card and print the
  code in a monospace box with `letter-spacing: 0.08em`. All text `#101010` on `#fffdf4` (contrast > 15:1).
- Status stamps: "Unwrapped" (green ink `#1d6b3a`) or "Canceled" (`#b91c1c`), rotated −8°, over the card; the code is
  not shown under a stamp.
- "Test gift" ribbon in the top-right corner for `test`.
- Unwrap animation (recipient page, on success): the bow scales to 0 and the ribbon bands slide out over 600 ms;
  none under `prefers-reduced-motion: reduce`.
- Long names wrap and the whole message always shows (fixer round 2, UX2-1: the first version clamped it to 6
  lines, which hid the end of a 200-character note from the recipient, who cannot read it anywhere else after
  unwrapping). In the landscape layout the card is at least 7:5 and grows taller when the tag needs it; the
  printed card with the longest note (200 characters, 40-character names) still fits 7 in × 5 in on one page.

### 9.3 Layouts

All pages use `SiteNav` and `SiteFooter`, 16px side gutters, no sideways scroll at 375.

| Page | 375 | 768 | 1280 |
|---|---|---|---|
| Buy | hero text; plan radio cards stacked; card preview (updates with the plan); "What they get" list; adult check; full-width button; fine print | plan cards side by side; preview 560px centered below | two columns: left plan chooser, check, button, fine print; right sticky preview card 560px and "What they get" |
| Wrapping | centered status text and a spinner (static dots under reduced motion) | same | same, max width 560 |
| Buyer card | card full width (343px); status pill; code box; buttons stacked full width (min 44px tall): Copy link, Copy code, Share, Print; note form below; fine print | card 560 centered; buttons in a 2×2 grid; form below | two columns: card left (560, sticky top 96px); right: status, buttons, note form, fine print |
| Unwrap | card full width; panel below with sign-in or adult check and button; or the code box form | card 560 centered, panel 560 | same as 768, page max width 720 |
| My studio list | rows full width: label, date, status, "Open card" link on its own line | one row each, link at the end | same inside the existing column |

Print (`@media print` on the buyer card page): only `.gift-print-area`: the card at 7in × 5in centered on the page
with a dashed cut line, plus below it C-PRINT-1..3 and the short terms. Nav, footer, buttons, form and the
`PageInkWorkspace` layer are hidden. `@page { margin: 0.5in; }`. **Print card** calls `window.print()`.

### 9.4 Share

**Share** shows only when `navigator.share` exists: `navigator.share({ title: C-SHARE-1, text: C-SHARE-2, url:
`${location.origin}/gift#${code}` })`; an `AbortError` is silent; any other error falls back to copying the link
with C-CARD-12. **Copy link** and **Copy code** use `navigator.clipboard.writeText`, falling back to selecting the
text in a read-only input (the `useCopy` pattern in `MyStudioPage.jsx:35-46`).

### 9.5 Accessibility

Headings in order; the plan choice is a `role="radiogroup"` with labelled radios; status messages use
`role="status"`, errors `role="alert"`; the code input has `autocomplete="off" autocapitalize="characters"
spellcheck="false" inputmode="text"` and a visible label; focus moves to the result heading after unwrapping;
buttons ≥ 44px tall on phones; every color pair meets WCAG AA (checked by `scripts/contrast-verify.mjs` in the UI
run).

### 9.6 Kid safety in the UI

No gift link appears in the drawing studio, the room UI, chat, the Wall, sketchbooks or any page aimed at kids.
Buying entry points: `/jam-pass` (grown-up page), the homepage Jam Pass card ("A grown-up buys it", existing line),
and My studio only as the list of gifts an account already bought. The unwrap page tells a child to ask a grown-up
(C-UNWRAP-6). Gift codes are masked in public room chat and refused in public text (7.11), so a stranger cannot
hand a child a code in a room. Accounts are 13+ by self-declared age band (`SignupPage.jsx:67-103` [read]) and the
adult box is self-attested, exactly as for Jam Pass today (17 Q16).

---

## 10. Copy (every string)

US spelling. Curly apostrophes as the site uses. `{…}` are values. Strings live in `src/data/giftPass.js`
(`GIFT_COPY`) or inline where noted.

### 10.1 Shared

| Id | Text |
|---|---|
| C-PLAN-month | 1 month of Jam Pass |
| C-PLAN-year | 1 year of Jam Pass |
| C-TERMS | A Jam Pass gift gives the grown-up account that unwraps it Jam Pass for 1 month or 1 year. It doesn’t renew, and nothing is charged when it ends. Gift codes don’t expire, have no cash value, can’t be exchanged for cash except where the law requires it, and can’t be resold. Anyone with the code can unwrap the gift, so share it only with the person it’s for. To refund a gift that hasn’t been unwrapped, ask us within 14 days on our contact page; a refund cancels the code. ("our contact page" links to `/contact`, fixer round 2) |
| C-TERMS-SHORT (print) | Unwraps on a grown-up Drawesome account. Doesn’t renew. No cash value. Doesn’t expire. |
| C-STRIPE-1 (Checkout submit text) | You’ll get a gift code and a card to share right after paying. The gift doesn’t renew. Gift codes don’t expire, have no cash value and can’t be resold. |
| C-OFF-1 (title) | Gifts aren’t available right now |
| C-OFF-2 | You can still draw together for free. |
| C-OFF-3 (button) | Back to Drawesome |
| C-ERR-NET | Something went wrong. Check your connection and try again. |

### 10.2 Buy page (`/gift/buy`)

| Id | Text |
|---|---|
| C-BUY-1 (h1) | Give a Jam Pass |
| C-BUY-2 (lead) | A gift for a grown-up who loves to draw with their people: ad-free Art Jams, coloring pages and art postcards. You get a code and a card to share. Without AI coloring (`aiColoringEnabled` false): "ad-free Art Jams and art postcards" (fixer round 1). |
| C-BUY-3 (radiogroup label) | Choose a gift |
| C-BUY-4 (radio) | {C-PLAN-month} · {display} |
| C-BUY-5 (radio) | {C-PLAN-year} · {display} |
| C-BUY-6 (h2) | What they get |
| C-BUY-7 | No ads for them, in any room |
| C-BUY-8 | No ads for everyone they invite to a room they host |
| C-BUY-9 | Art postcards from a shared drawing |
| C-BUY-10 (only with `boards`) | More saved boards ({pass} instead of {free}) |
| C-BUY-10b (only with `boards`, pass 0) | As many saved boards as they like |
| C-BUY-11 (only with AI coloring) | Up to five AI coloring pages a month |
| C-BUY-12 (only with Buddy) | Buddy the bot, to sketch pictures to color in |
| C-BUY-13 | It doesn’t renew: when the gift ends, Jam Pass simply ends. If they already have a Jam Pass subscription, the gift waits and starts when their subscription ends. |
| C-BUY-14 (checkbox) | I am an adult and authorize this purchase. |
| C-BUY-15 (button) | Continue to secure checkout |
| C-BUY-16 (button, busy) | Opening secure checkout… |
| C-BUY-17 (button, signed out) | Create an account or sign in |
| C-BUY-18 (button, loading) | Checking availability… |
| C-BUY-19 (button, not on sale) | Gifts opening soon |
| C-BUY-20 (tax, when `tax`) | Plus tax where it applies. |
| C-BUY-21 (canceled return) | Nothing was charged. You can come back whenever you’re ready. |
| C-BUY-22 (preview kicker) | A gift for you |
| C-BUY-23 (link under button) | Your gifts are listed in My studio. |
| C-BUY-ERR purchases_unavailable | Gifts can’t be bought right now. Please try again later. |
| C-BUY-ERR slow_down | Please wait a moment before trying again. |
| C-BUY-ERR adult_confirmation_required | Please confirm you’re an adult first. |
| C-BUY-ERR daily_gift_limit | You’ve bought five gifts today, the most for one day. You can buy more tomorrow. |
| C-BUY-ERR too_many_unredeemed | You have 20 gifts that haven’t been unwrapped yet. Once some are unwrapped, you can buy more. |
| C-BUY-ERR purchases_locked | Gift purchases are paused for this account. Contact us if you think this is a mistake. |
| C-BUY-ERR checkout_in_progress | A gift checkout is already open for this account. Finish it or wait a few minutes. |
| C-BUY-ERR account_deletion_pending | This account is being deleted, so it can’t buy gifts. |
| C-BUY-ERR checkout_failed / other | Secure checkout is temporarily unavailable. Please try again. |

### 10.3 Wrapping page (`/gift/thanks`)

| Id | Text |
|---|---|
| C-THANKS-1 (h1) | Wrapping your gift… |
| C-THANKS-2 | Stripe is confirming your payment. This usually takes a few seconds. |
| C-THANKS-3 (after 15 s without a gift) | This is taking longer than usual. Your gift will appear under “Gifts you’ve given” in My studio as soon as Stripe confirms the payment. |
| C-THANKS-4 (button) | Open My studio |
| C-THANKS-5 (payment pending, async method) | Your payment is still being processed. We’ll make your gift as soon as it clears; it will appear in My studio. |
| C-THANKS-6 (signed out on return) | Sign in with the account you used to buy the gift to see it. |
| C-THANKS-7 (not owned / not found) | We couldn’t find that gift on this account. Check you’re signed in with the account that bought it. |

### 10.4 Buyer card page (`/gifts/<id>`)

| Id | Text |
|---|---|
| C-CARD-1 (kicker with To) | A gift for {to} |
| C-CARD-2 (kicker without To) | A gift for you |
| C-CARD-3 (from line) | From {from} |
| C-CARD-4 (code label) | Gift code |
| C-CARD-5 (link label) | Gift link |
| C-CARD-6 (test ribbon) | Test gift |
| C-CARD-7 (h1, new gift) | Your gift is ready |
| C-CARD-8 (h1, existing) | Your Jam Pass gift |
| C-CARD-9 (status unredeemed) | Waiting to be unwrapped |
| C-CARD-10 (status redeemed) | Unwrapped on {date} |
| C-CARD-11 (status void) | Canceled: {refunded → “refunded”, disputed → “payment disputed”, fraud_warning → “payment flagged by the bank”} |
| C-CARD-12 (copied) | Copied. |
| C-CARD-13 (buttons) | Copy link · Copy code · Share · Print card |
| C-CARD-14 (intro) | Share the link, or print the card and give it in person. Whoever has the code can unwrap the gift, so send it only to the person it’s for. |
| C-CARD-15 (unwrap hint) | They open the link, or go to drawesome.art/gift and type the code, then sign in with a grown-up account. |
| C-CARD-16 (redeemed/void, no code) | This gift’s code isn’t shown any more. |
| C-CARD-17 (decrypt failed) | We can’t show this code right now. If you saved it, it still works. If you didn’t, contact us and we can refund this gift while it hasn’t been unwrapped. ("contact us" links to `/contact`) |
| C-CARD-18 (restored after dispute) | Good news: this gift works again. |
| C-CARD-19 (stamp) | Unwrapped |
| C-CARD-20 (stamp) | Canceled |
| C-NOTE-1 (h2) | Add a note |
| C-NOTE-2 (label) | To (optional) |
| C-NOTE-3 (label) | From (optional) |
| C-NOTE-4 (label) | Message (optional) |
| C-NOTE-5 (hint) | Short and sweet: up to 200 characters. Please leave out phone numbers, addresses and other contact details. |
| C-NOTE-6 (button) | Save note |
| C-NOTE-7 (busy) | Saving… |
| C-NOTE-8 (saved) | Note saved. |
| C-NOTE-9 (locked) | The note can’t be changed after the gift is unwrapped. |
| C-NOTE-ERR contact_details | Please take out contact details like phone numbers, emails or usernames. |
| C-NOTE-ERR language | Please choose different words. Drawesome is for all ages. |
| C-NOTE-ERR flagged | Please rephrase this. Notes can’t ask anyone to keep secrets or meet up. |
| C-NOTE-ERR too_long | That’s a bit long. To and From can be 40 characters, the message 200. |
| C-NOTE-ERR gift_not_editable | This gift has already been unwrapped, so its note can’t be changed. |
| C-CARD-ERR not_found | We couldn’t find that gift on this account. |
| C-SHARE-1 (share title) | A Jam Pass gift for you |
| C-SHARE-2 (share text) | I got you a Jam Pass on Drawesome! Open this link to unwrap it. |

### 10.5 Print

| Id | Text |
|---|---|
| C-PRINT-1 | To unwrap your gift, go to drawesome.art/gift and enter this code: |
| C-PRINT-2 | {code} |
| C-PRINT-3 | {C-TERMS-SHORT}; on the recipient's print after unwrapping (a keepsake, no code): A Jam Pass gift, unwrapped on {date}. (fixer round 1) |

### 10.6 Unwrap page (`/gift`)

| Id | Text |
|---|---|
| C-UNWRAP-1 (h1, no code) | Unwrap a gift |
| C-UNWRAP-2 (label) | Gift code |
| C-UNWRAP-3 (hint) | 20 letters and numbers, like 7KQX-BCDF-… You can paste the whole link too. |
| C-UNWRAP-4 (button) | Check code |
| C-UNWRAP-5 (h1, valid) | Someone sent you a gift! |
| C-UNWRAP-6 (signed out) | A grown-up unwraps this gift with their Drawesome account. If you’re a kid, ask a grown-up to help. |
| C-UNWRAP-7 (button, signed out) | Sign in or create an account to unwrap |
| C-UNWRAP-8 (checkbox) | I am an adult, and this Jam Pass is for my account. |
| C-UNWRAP-9 (button) | Unwrap my Jam Pass |
| C-UNWRAP-10 (busy) | Unwrapping… |
| C-UNWRAP-11 (what it is) | Jam Pass means no ads for you in any room, and no ads for everyone you invite to a room you host. It doesn’t renew and nothing is ever charged. |
| C-UNWRAP-12 (h1, success running) | Your Jam Pass is on! |
| C-UNWRAP-13 (success running) | It lasts until {date}. When it ends, Jam Pass simply ends; nothing is charged. |
| C-UNWRAP-14 (h1, success saved) | Your gift is saved |
| C-UNWRAP-15 (success saved) | You already have a Jam Pass subscription, so your {N months / 1 year} of gift time will start when your subscription ends. If you turn off renewal in Manage billing, your gift takes over on {renewsAt date}. (fixer round 2: the date holds only if renewal is turned off) |
| C-UNWRAP-16 (buttons) | Start an Art Jam · Manage billing (saved case only) · Print this card |
| C-UNWRAP-17 (success, stacked) | Added to your Jam Pass. It now lasts until {date}. |
| C-UNWRAP-18 (already, mine) | This gift is already on your account. |
| C-UNWRAP-19 (test) | This is a test gift from Stripe test mode. It gives ad-free Jam Pass for testing, without AI coloring pages or Buddy. |
| C-UNWRAP-20 (note gone hint) | Keep this card if you’d like it: the note isn’t saved after you unwrap. |
| C-UNWRAP-ERR invalid_code | That doesn’t look like a gift code. Codes have 20 letters and numbers (no vowels, and no 0, 1, L, S, Y or Z). |
| C-UNWRAP-ERR empty (client only, fixer round 1) | Type or paste the gift code first. |
| C-UNWRAP-ERR gift_not_found | We couldn’t find a gift with that code. Check it and try again. |
| C-UNWRAP-ERR gift_already_redeemed | This gift has already been unwrapped. |
| C-UNWRAP-ERR gift_canceled | This gift was canceled, so it can’t be unwrapped. Ask the person who sent it. |
| C-UNWRAP-ERR too_many_attempts | Too many tries. Please wait {minutes} minutes and try again. |
| C-UNWRAP-ERR account_deletion_pending | This account is being deleted, so it can’t unwrap gifts. |
| C-UNWRAP-ERR unavailable | Gifts can’t be unwrapped right now. Please try again later. Your code still works. |

### 10.7 My studio (`/me`), Jam Pass page, homepage, sign-in

| Id | Text |
|---|---|
| C-ME-1 (h2) | Gifts you’ve given |
| C-ME-2 (row) | {C-PLAN-…} · bought {date}; with a To name: {C-PLAN-…} for {To} · bought {date}. The row's "Open card" link is named "Open card: {plan}[ for {To}], bought {date}. {status}" for screen readers (fixer round 1) |
| C-ME-3 (row status) | {C-CARD-9 / C-CARD-10 / C-CARD-11} |
| C-ME-4 (row link) | Open card |
| C-ME-5 (section foot, when on sale) | Give another gift |
| C-ME-6 (plan, running) | Jam Pass, a gift, until {date}. Nothing is charged when it ends. |
| C-ME-7 (plan, ending soon) | Your gift Jam Pass ends on {date}. Nothing will be charged. A grown-up can keep Jam Pass going with a subscription. |
| C-ME-8 (plan, saved) | You have {N months / 1 year / N days} of gift Jam Pass saved. It starts when your subscription ends. |
| C-ME-9 (plan, ended, 14 days) | Your gift Jam Pass ended on {date}. Thanks for painting with us! |
| C-ME-10 (plan heading, gift running) | Jam Pass (gift) |
| C-FAM-1 (badge) | Gift Jam Pass |
| C-FAM-2 (h2) | Your Jam Pass is a gift |
| C-FAM-3 | It lasts until {date}. It doesn’t renew, and nothing is charged when it ends. Ending soon: Your gift Jam Pass ends on {date}. It doesn’t renew, and nothing is charged when it ends. |
| C-FAM-3a (ending soon, below C-FAM-3) | Ending soon. A grown-up can keep Jam Pass going with a subscription. (fixer round 2: the date and the promise once each) |
| C-FAM-4 (button on the gift card; My studio's plan link too) | Subscribe to Jam Pass (focused round 1, UX3-2: was "Keep Jam Pass after your gift", which read like a subscription that starts after the gift; it starts billing now) |
| C-FAM-5 (on the gift card just above C-FAM-4, so it is read before the click, and again under the revealed buy box, headed C-FAM-4) | Subscribing now pauses your gift time. It picks up again whenever your subscription ends, so none of it is lost. |
| C-FAM-6 (saved, under the subscription card) | {C-ME-8} To start it sooner, turn off renewal in Manage billing. |
| C-FAM-7 (link, buy and active cards, when on sale) | Give Jam Pass as a gift |
| C-HOME-1 (homepage plan card link, when on sale) | Give Jam Pass as a gift |
| C-SIGNUP-1 (return `/gift`) | Back to your gift → |
| C-SIGNUP-2 (return `/gift/buy`) | Continue to the gift → |
| C-SIGNUP-3 (h1: return `/gift`, `/gift/buy`, `/gifts/…`; fixer round 2) | Sign in to unwrap your gift · Sign in to give a Jam Pass · Sign in to see your gift |
| C-SIGNUP-4 (lead, return `/gift`) | A Jam Pass gift is unwrapped on a grown-up’s Drawesome account. Sign in, or create a free account, and you’ll come straight back to your gift. (signed in: Continue to unwrap your Jam Pass gift.) |
| C-SIGNUP-5 (lead, return `/gift/buy`) | A Jam Pass gift is bought by a grown-up on their own Drawesome account. Sign in or create a free account, then choose 1 month or 1 year. (signed in: Continue to choose a gift and pay securely through Stripe.) |
| C-SIGNUP-6 (lead, return `/gifts/…`) | Sign in with the account you used to buy the gift to see its code and card. |
| C-SIGNUP-7 (guest exit) | Back to the gift → (to `/gift#CODE`, a full page load) · Back to the gift choices → (to `/gift/buy?plan=…`); never a room |

### 10.8 FAQ (shown only while gifts are on)

The answer below shows only while buying is open (`gifts.purchases`). While gifts are on but not on sale (sales
paused, or the prices or checkout not ready) the answer is instead (focused round 1, UX3-1): "Gifts aren’t on sale
right now. If someone gave you a Jam Pass gift, open the link they sent (or go to drawesome.art/gift and type the
code) and unwrap it with your own grown-up account. Codes don’t expire, so a gift you were given still works."

**Q:** Can I give Jam Pass as a gift?
**A:** Yes. A grown-up with a Drawesome account can buy 1 month or 1 year of Jam Pass as a gift on the
[gift page](/gift/buy). You get a code, a link and a card you can share or print; Drawesome doesn’t send any email.
The person you give it to opens the link (or goes to drawesome.art/gift and types the code) and unwraps it with
their own grown-up account. A gift doesn’t renew and nothing is charged when it ends. If they already have a Jam
Pass subscription, the gift waits and starts when their subscription ends. Codes don’t expire and have no cash
value. You can see whether your gifts have been unwrapped in My studio.

### 10.9 Privacy page (shown only while gifts are on; added after the Jam Pass billing bullet, `PrivacyPage.jsx:31`)

**Jam Pass gifts, when available.** Stripe handles gift checkout and card details. For each gift Drawesome keeps
the plan, the price, when it was bought and unwrapped, a one-way fingerprint of the code and of the Stripe
payment (not the payment details), the buyer’s account, an encrypted copy of the code so the buyer can see it
again, and the optional To, From and message the buyer writes. The note and the encrypted code are deleted when the
gift is unwrapped. The buyer never sees who unwrapped a gift. The account that unwraps a gift keeps a record of its
gift time and its adult confirmation. If the buyer deletes their account, a gift that hasn’t been unwrapped still works for its
recipient, but the buyer’s link, note and encrypted code are erased. If the recipient deletes their account, their
gift time is removed. Gift pages never load Google Analytics. The code is kept out of page addresses, so it is not
sent to us or to analytics when a page loads; it is sent to our server only to check or unwrap the gift, and is
never stored or logged in readable form.

(Fixer round 1: the first wording said the code "is never sent to our server", which was false: checking and
unwrapping send it in the request body, 7.6 and 7.7. Only the address-bar fragment stays off the server.)

And in the analytics bullet (`PrivacyPage.jsx:30`): "Pages for planned events never load it." becomes "Pages for
planned events and gifts never load it." (only while gifts are on; otherwise the sentence is unchanged).

Both legal additions are factual statements of what the code does; the owner should have the Privacy page and the
gift terms (C-TERMS) reviewed (17 Q5).

---

## 11. Privacy and account deletion

### 11.1 What is kept, and for how long

| Data | Where | Kept until |
|---|---|---|
| Gift row (plan, cents, status, dates, `codeHash`, `paymentKey`, `sessionKey`, refund/dispute numbers) | `.gift-pass.json` | indefinitely (codes never expire; redeemed and void rows stay for support and counts; 17 Q13) |
| Buyer profile id on the row | same | buyer deletion (→ `null`) |
| Encrypted code | same | unwrapping, a refund or fraud-warning void, a lost dispute, or buyer deletion (kept hidden during an open dispute) |
| To / From / message | same | unwrapping or buyer deletion |
| Recipient profile id on the row | same | recipient deletion (→ `null`) |
| Holder row (gift time, adult confirmation time and terms version) | same | recipient deletion, or 30 days after gift time ends |
| Buyer purchase lock | same | buyer deletion |
| Open gift checkout | buyer's billing record | session closes, or buyer deletion (expired at Stripe first) |
| Rate-limit counters (IP, account) | memory | at most 24 hours, or restart |

### 11.2 `gifts.scrub(profileId)` (synchronous, idempotent; throws if the write fails)

In the account-deletion handler right after `billing.cancelAndDeleteProfile(pid)` (`server.js:10151`) and before
the credits scrub (`10168`):
`try { gifts.scrub(pid); } catch { return res.status(503).json({ error: 'gifts_erasure_failed' }); }`.

1. As buyer: every row with `buyer === pid` gets `buyer = null`, `note = null`, `codeBox = null`. Unredeemed codes
   stay valid for whoever holds them (the owner's rule). The buyer row (purchase lock) is deleted.
2. As recipient: the holder row is deleted (gift time removed, entitlement notified); every row with
   `recipient === pid` gets `recipient = null`.
3. Memory rate-limit entries keyed by the account are dropped.

Billing's own deletion (6.9) has already expired an open gift checkout; a late payment for it becomes an `erased`
alert and no gift.

**Warn before deleting.** `AccountPanel.jsx` already reads unused page credits when deletion is opened
(`AccountPanel.jsx:39` [read]); it does the same for gifts (only while gifts are live): from `GET
/api/gifts/mine` the count of unredeemed gifts, and from `/api/billing/me` the gift time. Copy:

- C-DEL-1 (buyer with unredeemed gifts): "You have {n} gift(s) that haven’t been unwrapped. They keep working for
  whoever has the code, but after you delete your account you can’t see the codes again. Copy or print them first
  from My studio."
- C-DEL-2 (recipient with gift time running or saved): "Your gift Jam Pass ({until date / N months saved}) ends
  when you delete your account."

Without the first warning, a buyer who deletes before sharing loses the only copy of a code they paid for.

### 11.3 Browser stores

None added (9.1). `test/account-wipe-lists.test.mjs` is a gate.

### 11.4 What other people can see

The recipient sees the plan, To, From and message (that is the card). The buyer sees status and the unwrap date,
never the recipient. Moderators see only counts in the admin billing card.

---

## 12. Switches and settings

### 12.1 Environment (all server-side; nothing gift-related is a `VITE_*` value)

| Name | Default | Meaning |
|---|---|---|
| `GIFT_PASS_ENABLED` | unset (off) | `1/true/yes` turns on gift routes, pages, config key and links |
| `GIFT_PASS_SALES_PAUSED` | unset | `1/true/yes` stops new gift purchases; unwrapping, cards and the list keep working |
| `STRIPE_PRODUCT_GIFT` | empty | the "Jam Pass gift" Product id (`prod_…`) |
| `STRIPE_GIFT_PRICE_MONTH` | empty | one-time $2.99 USD Price on that Product |
| `STRIPE_GIFT_PRICE_YEAR` | empty | one-time $15.00 USD Price on that Product |
| `GIFT_CODE_KEY` | empty | 32 random bytes, base64; encrypts the buyer's re-show copy; needed to sell, not to unwrap |
| `GIFT_CODE_KEY_PREVIOUS` | empty | optional; the key before a rotation, so buyers' codes stay showable (4.4) |

Reused unchanged: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CHECKOUT_ENABLED`, `PUBLIC_ORIGIN`,
`STRIPE_AUTOMATIC_TAX`, `STRIPE_CHECKOUT_DISPLAY_NAME`, `STRIPE_STATEMENT_SUFFIX`, `FAMILY_TERMS_VERSION`.
`docker-compose.yml` passes variables explicitly (`docker-compose.yml:78-125` [read]); the builder adds:

```yaml
      - GIFT_PASS_ENABLED=${GIFT_PASS_ENABLED:-false}
      - GIFT_PASS_SALES_PAUSED=${GIFT_PASS_SALES_PAUSED:-false}
      - STRIPE_PRODUCT_GIFT=${STRIPE_PRODUCT_GIFT:-}
      - STRIPE_GIFT_PRICE_MONTH=${STRIPE_GIFT_PRICE_MONTH:-}
      - STRIPE_GIFT_PRICE_YEAR=${STRIPE_GIFT_PRICE_YEAR:-}
      - GIFT_CODE_KEY=${GIFT_CODE_KEY:-}
      - GIFT_CODE_KEY_PREVIOUS=${GIFT_CODE_KEY_PREVIOUS:-}
```

### 12.2 Off means off

With `GIFT_PASS_ENABLED` unset and no unredeemed or dispute-voided gift in the store (always true before the
first sale):

- `/api/gifts/*` and `POST /api/admin/gifts/lookup` → the app's own 404 (the lookup answers only while the switch
  is on or the store holds any gift or gift time, 7.10; fixer round 1, SEC1-4); `/gift…` paths show
  today's unknown-path page (the homepage) with today's headers, and the gift chunk is never fetched;
- `/api/billing/config`, `/api/billing/me`, `/api/admin/billing` answer byte for byte as today (the gift module
  adds keys only when on or holding rows); the integration test compares them with a server started from `main`'s
  `server.js` semantics (13.3);
- the webhook: `gifts.claims` is false for everything (no gift product or prices set), so routing is today's;
- no homepage, Jam Pass, My studio, FAQ or Privacy difference;
- room chat and public text checks: unchanged (7.11 runs only while live);
- `robots.txt`: unchanged (7.9);
- what does differ, all invisible to people: the new client chunk exists in `dist/`; FAQ and Privacy pages make one
  extra `GET /api/billing/config` to decide (17 Q8); `index.html`'s GA rule also skips `/gift…` addresses (it
  can only drop analytics, never add any); the gift webhook handler claims gift-kind checkout events (none exist
  before a sale) and, if the gift price env lines are set (or a gift was ever sold), charge and fraud-warning
  events (6.4).

With the switch off but a `.gift-pass.json` holding redeemed time (turned off after selling), gift time is still
honored and still shows in `/api/billing/me` and My studio's plan line; refunds and disputes still process if the
gift Stripe settings remain. If the store also holds an unredeemed (or dispute-voided) gift, gifts stay **live in
redeem-only mode** (D16): unwrap, cards and the buyer's list keep working, buying and every buy link are gone.

---

## 13. Test plan

Every test names its file, runs on OS-assigned ports in scratch folders under the OS temp folder, and uses only the
in-memory Stripe double (the `makeStripe(world)` pattern of `test/credit-packs.test.mjs:52-200` [read]) or seeded
store files. Nothing calls Stripe or any outside host. Chrome runs with `TMPDIR=/tmp/claude-1000/gift-tmp`.

### 13.1 Unit: `test/gift-store.test.mjs`

1. Code generation: 10,000 codes, all 20 characters from the alphabet, no duplicates; per-symbol frequency within
   5% of uniform; `normalizeGiftCode` accepts spaced, hyphenated, lowercase and pasted-link forms and refuses
   vowels, `0 1 S Z L`, 19/21 characters, control characters and a lone `#`.
2. `formatGiftCode` and the hash prefix are stable (golden values).
3. `addMonths`: Jan 31 + 1, Feb 29 + 12, Dec 31 + 1, Mar 31 − DST irrelevance (UTC), year rollover.
4. Projection: the four timelines of 5.3 exactly; covered with running time; ended; `savedSince` later than the
   coverage end; `coverage.endMs` null; `allLive` false hides AI paid-until.
5. Settle: pause, start (back-dated), end, holder pruning after 30 days.
6. `redeem` sync semantics: running stack, saved while covered, start now; second redeem of the same code by the
   same account → `already`; by another → `gift_already_redeemed`; void → `gift_canceled`; erased gate.
7. `syncPayment`: every row of 6.7 including void → restore on dispute won, `afterRedeem` set once, purchase lock
   on `lost`, no row → no change.
8. `codeBox`: encrypt/decrypt round trip; AAD mismatch fails; wrong key → `code: null`; box removed on redeem, void
   and buyer scrub.
9. Persistence: tmp + rename; a failed write leaves memory unchanged; a corrupt file → `unavailable`, never
   overwritten; file mode 0600.
10. `scrub`: buyer side, recipient side, both, idempotent, throws on write failure.
11. Logging: run every store function with a sentinel code; captured console output never contains it.
12. Anchored stacking: Dec 31 start, three 1-month gifts unwrapped on different days → until Mar 31 (not Mar 28);
    a 1-year gift on top → Mar 31 of the next year.
13. `codeBox` lifecycle: kept hidden on a `disputed` void, shown again after `won`; deleted on refund void,
    fraud-warning void, dispute `lost`, redeem, buyer scrub; `GIFT_CODE_KEY_PREVIOUS` decrypts and re-boxes.
14. `maskGiftCodes`: the forms of 7.11 masked (full code with hyphens, spaces, none, lowercase, three groups);
    two groups, friend codes, room codes, phone numbers and ordinary sentences untouched.

### 13.2 In process with billing and the Stripe double: `test/gift-pass.test.mjs`

Real `createBilling` + real gift modules + express on port 0 (credits' harness).

1. Catalog: valid; each of wrong amount, recurring price, wrong currency, inactive, other product, same id for
   both plans, `transform_quantity` → `purchases: false` and admin `misconfigured` with the reason; retried after 5
   minutes of mocked time; missing `GIFT_CODE_KEY` → `code_key_missing`; `GIFT_PASS_SALES_PAUSED` → `paused`.
2. Checkout: params exactly as 6.3 (mode, metadata on session and PaymentIntent, no promotion codes,
   `expires_at`, success/cancel URLs, display name and the `branding_settings` retry), adult and terms gate,
   unknown plan, deletion gates, daily limit 5, unredeemed limit 20, purchase lock, reuse of an open session for
   the same plan, expiry for the other.
3. Grant via webhook (`checkout.session.completed`, paid, live): one gift; code shown to the buyer; `/mine` lists it.
4. Grant via confirm, then the webhook for the same session → one gift (and the reverse order).
5. Replay: the same event id twice → second is `duplicate`; a **new** event id for the same session → still one gift.
6. Out of order: `charge.refunded` before `completed` → after `completed` the gift is `void/refunded`, the code is
   never shown.
7. Async: `completed` with `payment_status: 'unpaid'` → no gift; `async_payment_succeeded` → gift;
   `async_payment_failed` → open checkout cleared, no gift.
8. Refund after mint (unredeemed) → void; dispute `needs_response` → void/disputed; then `won` → unredeemed again,
   code not re-shown; dispute `lost` → purchase lock, next checkout 423.
9. Refund after redeem → holder time unchanged, `afterRedeem.refundedAt` set, alert count 1 even when replayed.
10. Session problems on paid sessions (two line items, quantity 2, unknown price, amount mismatch, profile mismatch,
    PaymentIntent metadata mismatch, customer mismatch) → no gift, `unmatchedPayments` counted once each.
11. Buyer erased before payment completes → `erasedAccountPayments` 1, no gift; billing deletion expired the open
    gift checkout (the double records `sessions.expire`).
12. Test mode: `livemode: false` → `test: true` gift; unwrapping gives `active: true`, `aiColoringPaid: false`.
13. Credit pack charge events still reach credits: a credits refund with gifts configured reverses credits and does
    not touch gifts; a gift refund with credits configured voids the gift and does not touch credits; a handler
    throwing → 500 and not processed; the retry converges (credits ledger unchanged on the second pass).
14. Entitlement merge through billing: subscription active + gift unwrapped → `saved`, `source: 'subscription'`;
    `customer.subscription.deleted` webhook → gift starts at the coverage end (back-dated), `onEntitlementChange`
    called with `true`; past-due past grace with no webhook → the timer settles and notifies; subscribing during gift
    time pauses it (`savedMs`), canceling resumes it.
15. Gift time end: mocked clock past `until` → `active: false`, notification fired once, no Stripe call made.
16. `/api/billing/config` and `/api/billing/me` without the switch: deep-equal to the same calls on a billing
    instance created with `gifts: null`.
17. Switch off or sales paused mid-checkout: the webhook for that paid session still mints the gift; with the gift
    price env removed it is one `unmatched` alert, and the event is never handled by the family path.
18. Confirm with a credits session id and with a Jam Pass subscription session id → 400
    `invalid_checkout_session`, `unmatchedPayments` unchanged.
19. Catalog: a price with `currency_options` for `eur`, a `custom_unit_amount` price, and an unexpanded or
    inactive product are each refused. Checkout params include `adaptive_pricing: { enabled: false }`; a double
    that refuses the parameter → session created without it, admin `adaptivePricingParam: false`. A paid session
    in `eur` → `unmatched`, no gift.
20. Fraud warning: `radar.early_fraud_warning.created` on an unredeemed gift → `void/fraud_warning`, alert counted
    once on replay; arriving before `completed` → minted void; on a redeemed gift → `afterRedeem.fraudWarningAt`,
    time kept; `selfRedeemed` gift disputed → `selfRedeemedDisputes` 1.
21. Admin lookup: admin token required; known PaymentIntent → status without code, note or ids; unknown →
    `found: false`; works with the switch off.
22. Severe note word → 400 `note_refused`, one auto report whose reason holds the gift id and not the text.

### 13.3 Against a real `server.js`: `test/gift.integration.mjs`

Started with `--import test/fixtures/openrouter-redirect.mjs` (throws on any outside host), the mock PocketBase
harness (`test/harness/mockPocketbase.mjs`), every Stripe setting empty, and a seeded `.gift-pass.json` (codes
generated in the test, hashes written into the file) so unwrapping needs no Stripe.

1. Switch off: every `/api/gifts/*` route → 404; `/api/billing/config` and `/api/billing/me` bodies equal a run of
   the same server with the gift module absent (byte compare of the JSON text); `/gift` serves the default shell.
2. Switch on: preview (anonymous) returns the note; redeem without a token → 401; with a token and adult
   confirmation → running time; `GET /api/billing/me` shows `source: 'gift'`; a WS client in a private room the
   recipient owns receives `billing_entitlement` with `adFree: true`, `familyRoom: true`.
3. **Race:** 20 parallel redeem requests for one code from two accounts → exactly one 200 `redeemed`, the rest 409
   (or 200 `already` for the winner's account); the file shows one recipient; the holder got the months once.
4. Lockout: 10 bad codes from one IP → 423 with `retryAfterSec`; a valid code from that IP is also refused while
   locked; a different account from another IP still works; per-account lockout after 5 failures.
5. Deletion cascade: buyer deletion → row keeps `codeHash`, loses buyer, note and box, and the code still unwraps
   for someone else; recipient deletion → holder gone, `/api/billing/me` back to no gift, row's recipient `null`;
   a failing write (read-only file) → 503 `gifts_erasure_failed` and a retry succeeds.
6. Headers: `/gift`, `/gift/buy`, `/gifts/gft_…` carry `X-Robots-Tag: noindex, nofollow` and
   `Referrer-Policy: no-referrer`; the `/gift` shell has the gift title and no `og:url`.
7. Logs: the server's captured stdout/stderr never contains any seeded code or its hash.
8. Gift time ending: seeded `runningUntil` 3 seconds ahead → the WS client receives `adFree: false` after it.
9. Redeem-only: switch off with a seeded unredeemed gift → preview, redeem, `/api/gifts/mine*` work,
   `POST /api/gifts/checkout` 404, config has `gifts.redeemOnly: true`; after that gift is unwrapped, every gift
   route 404s and `robots.txt` and `/api/billing/config` equal the off run byte for byte.
10. Public chat: with gifts live, a public-room message holding a gift code arrives masked; the same message in a
    private room arrives unchanged; with gifts not live both arrive unchanged.

### 13.4 UI: `scripts/gift-ui-verify.mjs` (Playwright, the `site-ui-verify.mjs` harness)

Cloud build against the mock account service; `/api/billing/config` answered in the browser for the "on sale"
states (as `site-ui-verify.mjs` does for Jam Pass); unwrapping against the real server with a seeded store.

1. 375, 768, 1280: buy page, wrapping page, buyer card (unredeemed, redeemed, void, test, decrypt failed), unwrap
   (no code, valid signed out, valid signed in, success running, success saved, each error), My studio list, Jam
   Pass page gift states, homepage card link. No sideways scroll; buttons ≥ 44px on 375; screenshots to `--shots`.
2. Print emulation (`page.emulateMedia({ media: 'print' })`): only the print area is visible; the card is 7in wide.
3. `prefers-reduced-motion: reduce`: no animation on unwrap.
4. Share: with `navigator.share` stubbed, the call carries the `/gift#…` URL; without it the button is absent.
5. GA: on `/gift#…`, `/gift/buy`, `/gifts/…` and `/signup?return=/gift#…`, no request to
   `googletagmanager.com` and `window['ga-disable-G-9TG5C3N1YP'] === true` (served from a non-localhost host name
   mapped in Chrome, since localhost already skips GA). In-app: load `/` (GA loads), click through to `/gift/buy`
   and to `/me` → "Open card" → the ga-disable flag is true before the gift page renders and no collect request
   names a gift path; typing a code into the `/gift` box never changes `location.href`. On `/gift#…` no request
   goes to any host but the page's origin and Google Fonts.
6. Sign-in round trip: signed out at `/gift#CODE` → sign in → back on `/gift#CODE` with the card.
7. After a successful unwrap, `location.hash === ''`.
8. Contrast: `scripts/contrast-verify.mjs --scope page` on the gift pages.
9. Switch off: homepage, Jam Pass page, My studio, FAQ and Privacy show no gift text (DOM text search); `/gift`
   shows today's homepage and no request for the gift chunk is made.
10. Account panel: deletion opened by a buyer with an unredeemed gift shows C-DEL-1; by a gift holder, C-DEL-2.

### 13.5 Gates (the builder and fixer run all of these and report each result)

`npm run lint` (zero warnings) · `npm run build` · `node --check server.js` · `npm run test:family` ·
`npm run test:credits` · `node --test test/gift-store.test.mjs test/gift-pass.test.mjs test/gift.integration.mjs` ·
`node --test test/chat-gate.test.mjs test/chat-gate-perf.test.mjs test/event-text.test.mjs` (7.11) ·
`node --test --test-concurrency=1 test/boards.integration.mjs test/connect.integration.mjs` ·
`node scripts/site-ui-verify.mjs` · `node scripts/gift-ui-verify.mjs` · `node --test test/account-wipe-lists.test.mjs`
· `node --test test/sign-in-return.test.mjs test/signup-return.test.mjs` (extended for `/gift`).

---

## 14. Files

| File | Change |
|---|---|
| `src/data/giftPass.js` (new) | `GIFT_PLANS`, `GIFT_LIMITS`, alphabet, `normalizeGiftCode`, `formatGiftCode`, `GIFT_COPY`; browser-safe |
| `server/giftStore.js` (new) | store, indexes, codes, `codeBox`, projection, settle, redeem, mint, syncPayment, setNote, scrub, timer |
| `server/giftPass.js` (new) | catalog, checkout, confirm, webhook `claims/handleEvent`, routes, rate limits, admin status |
| `server/billing.js` | `gifts` option and attach; webhook routing (6.4); `publicStatus` merge; `aiColoringPaidUntil` merge; `notifyEntitlementChange` settle; `giftCheckout` on the record; deletion expiry; config, me and admin keys; maintenance hook |
| `server.js` | create store and module, pass `checkEventText`, `clientIp`, accounts flag, `fileReport`; scrub in deletion; headers middleware and `robots.txt` (live only); SEO overrides; `maskPublic` gift-code mask (live only); admin lookup route |
| `server/messageGate.js`, `server/eventText.js` | `maskGiftCodes` and its use in `checkEventText`, both behind a "gifts live" flag passed in (7.11); small hunks beside the friend-code lines, since `wip/chat` work lands in these files |
| `src/components/AccountPanel.jsx` | deletion warnings C-DEL-1/2 |
| `src/Router.jsx` | lazy `GiftPages` (next to `CreditsPage`), route branch after `/credits`, `pageInk` and canonical lists |
| `src/components/GiftPages.jsx`, `GiftCard.jsx`, `gift.css` (new) | the pages of 9 |
| `src/components/GiftsGiven.jsx` (new) + one line in `MyStudioPage.jsx` after `<Plan …/>` | the list; plan-card gift lines in `Plan` |
| `src/components/FamilyPage.jsx` | gift states, Manage billing only when `manageable`, the gift link |
| `src/components/HomePage.jsx` | one line after `plan-small` (`HomePage.jsx:164`): C-HOME-1 when `plans?.gifts?.purchases` |
| `src/components/FaqPage.jsx`, `PrivacyPage.jsx`, `src/utils/giftConfig.js` (new hook) | conditional entries |
| `src/utils/signInReturn.js`, `src/components/SignupPage.jsx` | `/gift` returns, hash carry, button labels |
| `index.html` | GA skip for `/gift` (D12) |
| `src/components/LiveAdmin.jsx` | the gifts card |
| `docker-compose.yml` | seven env lines |
| `docs/GIFT_PASS_SETUP.md` (new) | Appendix B |
| tests | 13.1–13.4 |

Merge notes: `wip/holiday`, `wip/advent*` and `wip/season-end` edit `HomePage.jsx`, `Router.jsx` and
`wipeLists.js`; `wip/sketchbook` edits `Router.jsx`, `MyStudioPage.jsx`, `FaqPage.jsx`, `PrivacyPage.jsx` and the
`safeSignInReturn` regex [read via `git diff main...<branch> --stat`]. Keep each hunk small and next to the
credits lines; the homepage change is one JSX line; do not touch `wipeLists.js`; add the sign-in return as its own
`if` line.

---

## 15. Owner setup (summary; full text in Appendix B)

Create the "Jam Pass gift" Product and its two one-time USD Prices ($2.99, $15.00) in Stripe (test mode first),
add the charge, dispute and early-fraud-warning webhook events if they are not already there, keep Adaptive
Pricing off, check the restricted key can read PaymentIntents, Charges, Disputes and early fraud warnings, generate `GIFT_CODE_KEY`, put the six lines in `.env`, restart, check the admin card says
"ready", buy one gift, unwrap it on a second account, refund one in Stripe and see it canceled.

---

## 16. Rollout

1. Builder implements on `wip/gift` behind the switch; every gate in 13.5 passes; reviewer and fixer as usual.
2. Merge to `main` and deploy with `GIFT_PASS_ENABLED` unset. Check on production: `/api/gifts/mine` answers
   404, `/api/billing/config` and `robots.txt` unchanged (compare with the responses captured before deploy),
   homepage unchanged.
3. Owner, in Stripe **test mode** on the test environment (never production ports): create the test Product and
   Prices, set the test env, buy a test gift with a Stripe test card, unwrap it on a second test account, refund
   it, try an expired session.
4. Owner, live mode: create the live Product and Prices, set the live env lines, `GIFT_PASS_ENABLED=true`, restart.
   Admin card "Jam Pass gifts: ready". Buy one $2.99 gift with a real card, unwrap on a second account, check the
   recipient is ad-free and the buyer's list says "Unwrapped"; buy a second, refund it in Stripe, check
   "Canceled: refunded" and that the code is refused.
5. The homepage and Jam Pass links appear automatically once buying is open.
6. Watch the admin card for `unmatchedPayments`, `erasedAccountPayments` (each needs a manual refund in Stripe)
   and the row count (3.5).

Rollback: `GIFT_PASS_SALES_PAUSED=true` stops selling and keeps everything else; `GIFT_PASS_ENABLED` unset hides
buying and every link but keeps redeemed time, the file, and (while any sold code is unredeemed) unwrapping (D16). No data migration either way; deleting
`.gift-pass.json` is never part of a rollback.

---

## 17. Open questions for the owner

1. **Confirm route.** D6 lets the success page confirm by asking Stripe directly (as credits and Jam Pass do), so
   the card appears in seconds even if a webhook is slow. The redirect alone never grants. If you want the webhook
   as the only path, say so and the page will poll instead.
2. **A third Stripe id.** The gifts get their own Product (`STRIPE_PRODUCT_GIFT`) so receipts read "Jam Pass gift"
   and the price check is strict. Fine?
3. **Lost dispute on a gift the buyer unwrapped themselves.** Default (yours): the time stays. Option: remove the
   remaining time when buyer and recipient are the same account (a common stolen-card pattern, and the "buy a year,
   unwrap it yourself, then charge it back" trick). Default kept; the store now records `selfRedeemed` at
   unwrapping (it survives both accounts' deletion) and the admin card counts `selfRedeemedDisputes`, so you can
   see whether the trick happens before deciding.
4. **Gift while subscribed.** The gift waits until the subscription ends; Drawesome changes nothing at Stripe. The
   person can turn off renewal in Manage billing to use the gift next. An optional one-tap "turn off renewal so my
   gift is used next" (a Stripe write) could come later.
5. **Legal review.** There is no Terms page on the site today; the gift terms (C-TERMS) appear on the buy page,
   the card, the print and Stripe Checkout. Please have them and the Privacy addition reviewed. Two points to ask
   about: (a) the "Ask us within 14 days to refund a gift that hasn’t been unwrapped" line copies the credits
   promise; (b) some states (California, for one) require gift certificates under $10 to be redeemable for cash on
   request, which is why the terms say "except where the law requires it" (several other states have similar
   small-balance cash-back rules; in practice a refund to the card through Stripe is how you would honor one). Also
   whether gifts are taxed differently from subscriptions for Stripe Tax; and (c) **unclaimed property**: codes
   that never expire and are never unwrapped may count as unclaimed property in some states after a number of
   years (rules vary and many exempt gift certificates); your accountant should say whether anything must be
   reported. (d) The federal gift card rules (the CARD Act's Regulation E) forbid expiry within five years and
   inactivity fees; v1 has neither, and redeem-only mode (D16) keeps codes usable even if gifts are switched off.
6. **Test-mode gifts** give ad-free Jam Pass time but not AI pages or Buddy, the same as a test-mode subscription
   today.
7. **The re-show key.** `GIFT_CODE_KEY` protects the buyer's copy if the data folder alone is copied, but
   `scripts/backup.sh` puts `.env` and the data in the same tarball, so a leaked backup reveals unredeemed codes.
   Alternative: never show a code again after the first view (no key needed). Default: keep the copy.
8. **FAQ and Privacy** show the gift text only while gifts are on, which costs one small config request on those
   two pages. Alternatively write them with "when available" wording, always shown (like the Jam Pass billing
   bullet).
9. **Turning gifts off after selling.** *Changed from your default* ("unset = everything gift 404s"): once a gift
   has been sold and not unwrapped, unsetting `GIFT_PASS_ENABLED` hides buying and every link but keeps the unwrap
   page, the buyer's cards and list working ("redeem-only", D16), because the terms promise codes never expire and
   a switch that strands a paid code is an expiry. Before the first sale, and again once every sold code is
   unwrapped or canceled, unset still means byte-identical to today. If you truly need everything gone, the honest
   path is to refund the unredeemed gifts in Stripe first (each refund cancels its code).
10. **The "ending soon" note** shows only on the site (My studio, Jam Pass page). Drawesome sends no email and the
    inbox has no system notices today (`server/inbox.js:1-8` [read]).
11. **Stripe receipts.** Stripe may email the buyer a receipt if receipts are on in the Dashboard. That is Stripe's
    email, not Drawesome's.
12. `robots.txt` gains its `/gift` line only while gifts are live (7.9), so the off site is unchanged; the noindex
    header covers the gap after you switch on.
13. **Retention.** Redeemed and canceled gift rows are kept (without names or notes) for support and counts.
    Should they be anonymized further after, say, two years? Related: the To/From names and message on a gift that
    is never unwrapped are kept as long as the code lives (forever). Option: erase the note 13 months after
    purchase if still unwrapped (the code keeps working; the card loses its note). Default: kept until unwrapping or
    the buyer's deletion, as you said.
14. **Limits.** 5 gifts a day and 20 unredeemed per buyer. Enough for a teacher buying for a class?
15. **Support tools.** v1 adds one read-only check (7.10): paste a Stripe payment id on the admin page and see
    whether its gift is waiting, unwrapped or canceled, so you never refund an already-unwrapped gift by mistake.
    There is still no way to look up or void by code (deliberately: nobody, you included, can see a code after the
    buyer's copy is gone). Want more later?
16. **Age.** Unwrapping uses the same self-attested adult checkbox as buying Jam Pass; there is no verified-adult
    account type. Accounts are 13+ by a self-declared age band at sign-up, so a teen can tick the box, as for Jam
    Pass today.
17. **Fraud warnings (added in review).** A Stripe Radar early fraud warning on a gift payment voids the code if it
    hasn't been unwrapped, and the admin card asks you to refund that payment (Drawesome never refunds on its own).
    Gift codes are how stolen cards are usually cashed out, and the warning tends to arrive days before the
    chargeback. Default: on. Needs one more webhook event (Appendix B).
18. **Gift-code masking in chat (added in review).** While gifts are live, gift codes are starred out in public
    room chat (like friend codes) and refused in public text such as Wall titles, so a stranger can't hand a child
    a code in a room. Private rooms are not masked. Fine?
19. **Note shown before sign-in.** Anyone who opens the gift link sees the card's To, From and message before
    signing in (the owner's card idea). The note passes the same checks as event names (no contact details,
    secrecy or meet-ups, no rude words), but mild phrases like "From your secret friend" pass. Option: show only
    the plan before sign-in and the note after a grown-up signs in. Default: show it.
20. **Shared-address lockout (added in fixer round 1).** Ten bad codes from one network address lock code checks
    from that address for 15 minutes (thirty in a day: 24 hours), and the lock also refuses a valid code, because a
    lock that let the right code through would tell a guesser when they had it. At a school or behind a phone
    carrier's shared IPv4 address, one person typing junk can therefore hold up every family behind that address.
    IPv6 is counted by network (/64), so an attacker can't dodge the count by changing address there. Option: a
    higher IP limit for signed-in unwraps (the per-account limit of 5 still applies), which trades a little noise
    protection for fewer shared-address lockouts; the codes' 92.9 bits are the real defense either way. Default:
    keep the limits as specified.
21. **Mask side effects (added in fixer round 1).** The wider gift-code mask (7.11) can also star out an ordinary
    public chat line made of many short consonant-and-number words joined by punctuation (for example a chess line
    or "gg wp 2 thx brb hmm"), and refuses such a line as a Wall title. Dates ("23rd, 24th & 25th"), times
    ("7pm"), hex colours ("#ff8822") and normal sentences pass. A code split over several chat lines or spelled
    out in words still gets through; the mask stops casual sharing, not a determined adult. Fixer round 2 also
    reads codes with stray letters inside (`89BBoHKMD…`); the cost is that three or more short names with
    numbers in a row ("Max99 Bob22 Ted33") are starred while gifts are live. Single names, words and sentences
    with numbers pass.
22. **A refund that fails (added in fixer round 2).** A refund cancels a code that hasn't been unwrapped at once. If the
    refund then fails in Stripe (the money stays with Drawesome), the code stays canceled and the admin card counts
    it under "Need a refund in Stripe" as a failed refund, so you can refund again or contact the buyer. Option:
    bring the code back when a refund fails. Default: keep it canceled, since the buyer asked for their money back.
23. **Owner review of the gift terms' refund line (added in fixer round 2).** The terms now say to ask for a refund
    "on our contact page" (linked). Have it read with the rest of the terms (Q5).

---

## Appendix A: what was run

All in `scratchpad/design-gift/` with Node 22.17.0.

**A.1 Text checks (`textcheck.mjs`, output `textcheck.out`)**: `checkEventText` and `checkPlanText` from
`server/eventText.js` on 21 sample notes, `max: 200`.

| Sample | `checkEventText` | `checkPlanText` |
|---|---|---|
| Merry Christmas, Maya! Love you lots. | ok | ok |
| Happy birthday! Here is a little gift for you. | ok | ok |
| Grandma Jo / Maya / Nana & Pop / Love, Mom and Dad | ok | ok |
| Happy 8th birthday, sweetheart! | ok | ok |
| Feliz Navidad, Sofía 🎄 / Merry Xmas from Santa 🎅 | ok | ok |
| Enjoy a year of ad-free painting! | ok | ok |
| For Leo, age 7 | ok | **lure** |
| Win a prize! | ok | **lure** |
| Call me 555-123-4567 | contact_details | contact_details |
| email me jo@example.com | contact_details | contact_details |
| Add me on snap: jojo123 | contact_details | contact_details |
| dont tell your parents | flagged | flagged |
| You are a damn good artist | language | language |

Conclusion: `checkEventText` (D15).

**A.2 Codes and gift time (`proto.mjs`, output `proto.out`)**: alphabet size, bits, sample code, guessing odds,
`addMonths` edge cases and the projection on the four timelines of 5.3. Output: 25 symbols, 4.644 bits each,
92.9 bits for 20; sample `27G4-PB3G-V2MN-42RG-2JPQ`; one hit in a billion live codes at a million guesses a day for
ten years: 4.01 × 10⁻¹⁰; Jan 31 + 1 month = Feb 28 2027; Feb 29 2028 + 12 months = Feb 28 2029. Timelines: A running until 2027-12-25T15:00; B saved, then running until 2027-02-10T09:00 when seen
20 minutes late; C until 2028-01-25T15:00; D 20.13 days saved.

**A.3 Spec critic's runs (`scratchpad/critic-gift/notecheck.mjs`, `chatcheck.mjs`, outputs `*.out`)**, Node
22.17.0, importing `server/eventText.js` and `server/messageGate.js` from the work copy, nothing else contacted:

| Input | Result |
|---|---|
| `gateMessage("i got you a present 89BB-HKMD-VDQ8-829T-97Q2")` | `ok`, no flag (the gap 7.11 closes) |
| `gateMessage("89bb hkmd vdq8 829t 97q2")` | `ok`, no flag |
| `gateMessage("89BBHKMDVDQ8829T97Q2")` | `ok`, flag `contact` only |
| `gateMessage("drawesome.art/gift#89BBHKMDVDQ8829T97Q2")` | refused `contact_details` (path rule) |
| `checkEventText`: "Our little secret, ok?", "Meet me at the park on Saturday", "Send me a picture of yourself", "Don't show your mom", "Delete this after you read it" | `flagged` |
| `checkEventText`: "find me at jojo dot com", "insta @jojo_draws", "my discord is jojo#1234", "text me five five five …", "Visit freerobux.com", "go to bit.ly/abc123" | `contact_details` |
| `checkEventText`: "From your secret friend", "From your friend in the Art Jam room", "I love you baby girl" | `ok` (17 Q19) |
| `checkPlanText`: "From your secret Santa", "To my boyfriend", "Enjoy your prize!" | `lure` (why notes keep `checkEventText`) |

---

## Appendix B: `docs/GIFT_PASS_SETUP.md` (the builder writes this file; adjust only if the build differs)

The shipped `docs/GIFT_PASS_SETUP.md` is the text to follow: it has grown through the review rounds (refund events,
failed refunds, Adaptive Pricing only when the admin card reports Stripe refused US dollars). The draft below is
kept as the designer wrote it, with step 1.6 and the event list brought in line.

```markdown
# Turning on Jam Pass gifts

Gifts let a grown-up buy 1 month or 1 year of Jam Pass for someone else. They pay once in Stripe Checkout and get a
code, a link and a card to share or print. Drawesome sends no email. Gifts are off until you turn them on.

You do every step in Stripe yourself; nobody else needs your Stripe login. Do it in **test mode** first, on the
test environment, then repeat in live mode.

## 1. Create the product and two prices in Stripe

1. Stripe Dashboard → Product catalog → **Add product**.
2. Name: `Jam Pass gift`. Description: `A one-time gift of Jam Pass on Drawesome. Doesn't renew.`
   Tax code (if you use Stripe Tax): ask your accountant; "Digital services" style codes are the usual choice.
3. Add a price: **One-off**, **$2.99**, **USD**. Optional nickname: `1 month of Jam Pass (gift)`.
4. Add a second price on the same product: **One-off**, **$15.00**, **USD**. Nickname: `1 year of Jam Pass (gift)`.
5. Save. Copy three ids: the product (`prod_…`) and the two prices (`price_…`).
6. Don't add other currencies to these prices. **Settings → Payments → Adaptive Pricing** is account-wide (it
   also changes the Jam Pass subscription and page-credit checkouts): leave it as it is, and turn it off only if
   the admin card says "Stripe refused the US-dollar setting".

The server checks these at startup: each price must be active, one-off (not recurring), USD only, exactly $2.99 or
$15.00, and on that product. If anything is off, gifts stay unavailable and the admin page says why.

## 2. Webhook events

Your existing webhook (`https://drawesome.art/api/billing/webhook`) needs these events. Add any that are missing
(page credits may already have added them):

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

If you use a restricted secret key, it also needs **read** access to PaymentIntents, Charges, Disputes and Radar
early fraud warnings.

## 3. Make the code key

On the server, run:

    openssl rand -base64 32

Keep the output secret. It lets a buyer see a code again before it is unwrapped. If you ever lose it, existing codes still
work, but buyers can't see them again on their card. To change it later, move the old value to
`GIFT_CODE_KEY_PREVIOUS` and put the new one in `GIFT_CODE_KEY`; buyers' codes stay visible.

## 4. Add these lines to `.env`

    GIFT_PASS_ENABLED=true
    STRIPE_PRODUCT_GIFT=prod_...
    STRIPE_GIFT_PRICE_MONTH=price_...      # the $2.99 one
    STRIPE_GIFT_PRICE_YEAR=price_...       # the $15.00 one
    GIFT_CODE_KEY=...                      # from step 3

Test-mode ids go with your test-mode keys, live ids with live keys. Never mix them.

Then restart the app container.

## 5. Check it

1. Admin page → **Jam Pass gifts** should say **ready**.
2. Visit `/gift/buy`, buy a 1-month gift (in test mode use Stripe's test card `4242 4242 4242 4242`).
3. On the card page, add a note, copy the link.
4. Open the link in another browser, sign in with a different account, unwrap it. That account should now have Jam
   Pass "until" a date a month from now, and see no ads.
5. Your own My studio page should list the gift as **Unwrapped**.
6. Buy another gift, then refund it in Stripe (Payments → the payment → Refund). Its card should change to
   **Canceled: refunded** and the code should be refused.

## Pausing and turning off

- Stop selling but keep codes working: `GIFT_PASS_SALES_PAUSED=true`, restart.
- Turn it off: remove `GIFT_PASS_ENABLED` (or set it to `false`), restart. Buying and every gift link disappear.
  Gift time people already unwrapped keeps working, and while any sold gift hasn't been unwrapped yet, the unwrap
  page and buyers' cards keep working too (codes never expire). Once every sold gift is unwrapped or refunded, the
  site is exactly as it was before gifts.

## Refunds and disputes

- **Before refunding, check it:** copy the payment id (`pi_…`) from the payment's page in Stripe, paste it into
  "Check a payment" on the admin page's Jam Pass gifts card. It says whether the gift is waiting, unwrapped or
  canceled.
- Refund a gift in Stripe as usual. If it hasn't been unwrapped yet, the code is canceled automatically.
- If it was already unwrapped, the recipient keeps the time; the admin page counts it.
- If Stripe sends an early fraud warning for a gift payment, a code that has not been unwrapped is canceled automatically and
  the admin page asks you to refund that payment (Stripe recommends refunding these to avoid a chargeback).
- A lost dispute stops that account buying more gifts.
- If the admin page shows "payments that need a manual refund", a payment arrived that couldn't become a gift (for
  example, the buyer deleted their account mid-checkout). Find it in Stripe and refund it.

## What the gift says it is

Codes never expire, have no cash value and can't be resold. Gifts don't renew. Please have a lawyer look over the
gift terms on the buy page and the Privacy page addition before you launch.
```

---

## Review notes (spec critic: payments, security, child safety; 2026-11-29)

I read the spec end to end, read the code it leans on at `65cfff2` (`billing.js` persist/commit, webhook routing
and `FAMILY_EVENT_TYPES`, checkout guard, `publicStatus` callers; `creditPacks.js` claims, catalog and
`sessionProblem`; `server.js` `clientIp`/trusted proxy, deletion handler, `maskPublic`, Wall auto-report,
`robots.txt`, admin billing route; `index.html` GA block; `Router.jsx` fallback; `eventText.js`;
`messageGate.js` friend-code mask; `SignupPage.jsx` age band), and ran the text and chat checks in Appendix A.3. I
changed no code; no gate was run (spec-only change).

**Held up under attack (no change):** 92.9-bit codes make brute force and enumeration moot even before the
limits; the IP key uses `cf-connecting-ip` only from a trusted proxy, so the tunnel cannot lump every visitor into
one lockout. Double redeem: `persistState` is fully synchronous (`writeFileSync` + `fsyncSync` + `renameSync`,
`billing.js:212-236`), so the copied pattern really is a no-`await` check-and-set. Webhook spoofing: billing
verifies the signature and the grant re-reads the session and PaymentIntent from Stripe; success-URL forgery is
covered by the server-side retrieve and owner check. Replay and out-of-order: event dedupe plus `paymentKey`/
`sessionKey` idempotency and cumulative refund/dispute reads under the lock. Gift charge events take nothing from
the subscription path (`FAMILY_EVENT_TYPES` has no `charge.*`). Subscription checkout blocks on a Stripe
subscription, not on `active`, so gift holders can still subscribe. No request logging of bodies or URLs exists in
`server.js`. Stacking-with-subscriptions design (saved time, back-dated start, no Stripe write) is sound.

**Changed in the spec:**

1. **Turning gifts off stranded paid codes** (an expiry, against the terms and US gift-card rules): new
   redeem-only mode (D16, 7, 7.8, 12.2, Q9, Appendix B). Departs from the owner's "unset = everything 404s" only
   after a sale; flagged in Q9.
2. **Webhook during switch-off/pause** would have fallen to the family path and been marked processed, losing a
   paid gift silently: the gift handler is always constructed and ignores the switches (6.4).
3. **Env-off not byte-identical:** `robots.txt` lines and the noindex/referrer headers were unconditional and
   `/gift` showed a new "not available" page; now all live-only, and off gift paths fall through to today's
   router fallback without fetching the chunk (7.9, 9.1, 12.2).
4. **GA leak via in-app navigation:** the `index.html` rule runs only at load; GA4 history-change page views would
   report an in-app visit. Router now sets the sticky `ga-disable` flag on any gift page; the code box never
   writes the code into the URL; no ad/third-party script on gift pages (D12, 4.5, UI test 5).
5. **Gift codes passed the public room chat gate** (ran: hyphenated and spaced forms `ok`): a stranger could hand a
   child a code. New `maskGiftCodes` in public rooms and in `checkEventText`, live-only, mirroring friend codes
   (7.11, Q18).
6. **Dispute-void destroyed the only copy of the code**, so a won dispute "restored" a code nobody could show, and
   C-CARD-17/18 promised support could help when nobody can: box kept hidden through a dispute void; copy
   rewritten to offer a refund (D8, 3.4, 4.4, 6.7, copy).
7. **Owner could not tell whether a payment's gift was unwrapped before refunding** (the 14-day refund promise
   depends on it): read-only admin lookup by PaymentIntent id (7.10, Appendix B).
8. **Stolen-card cash-out:** Radar early fraud warnings now void unredeemed codes and raise a manual-refund alert;
   `selfRedeemed` recorded so the owner can see the buy-unwrap-chargeback pattern (D13, 6.4, 6.7, Q3, Q17).
9. **Currency hole:** Adaptive Pricing or multi-currency prices could charge non-USD, which the grant refuses, so a
   paid buyer would get nothing: `adaptive_pricing: { enabled: false }`, catalog refuses `currency_options` and
   `custom_unit_amount`, product must be expanded and `active === true` (the spec had the weaker
   `active !== false`) (6.1, 6.3, Appendix B). **Pre-existing:** credit packs (`creditPacks.js:233`) have the same
   Adaptive Pricing exposure today; worth a follow-up outside this branch.
10. **Alert pollution:** confirm with a credits/Jam Pass session id would have counted an `unmatched` manual-refund
    alert; now 400 without an alert, and session ids are shape-checked first (6.5, 7.2).
11. **Chained month clamping lost days** when stacking (Dec 31 + 1 + 1 + 1 = Mar 28): months now count from the
    stretch anchor (`runningMonths`) (3.2, 5.2, 5.4, 7.7, test 13.1.12).
12. **Severe words on a gift note** were refused silently; now an auto report like the Wall's, carrying the gift id
    but not the text (7.5).
13. **Deletion lost the buyer's only copy without warning:** AccountPanel warns buyers with unredeemed gifts and
    recipients with gift time (11.2).
14. **Key rotation** would have hidden every buyer's code: optional `GIFT_CODE_KEY_PREVIOUS` (4.4, 12.1, App. B).
15. Smaller: admin subscriber counts keep using `subscriptionStatus`; legal question adds unclaimed property and
    Reg E; note retention for never-unwrapped gifts raised (Q13); note-before-sign-in raised (Q19); "↗" removed
    from internal links; privacy text said "an unwrapped gift still works" where it meant one *not* unwrapped.

**Left as is, on purpose:** refund/dispute after unwrapping keeps the time (owner's default, Q3 now has data);
notes use `checkEventText` rather than the lure rule (the lure rule refuses "secret Santa" and "To my boyfriend";
mild phrases like "From your secret friend" pass, Q19); limits stay in memory (codes, not limits, are the defense).
