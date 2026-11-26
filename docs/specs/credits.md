# Spec: coloring-page credits (buy, spend, see your spend, top up)

Repository `/home/craig/Projects/happypaint-release-20260929`, HEAD `06b3cfe` (branch `bots-buddy-connect`, the same
commit production runs as `main`). `server.js` is 13,266 lines, `src/App.jsx` 14,405, `server/billing.js` 1,080.
Every `path:line` below was read at that commit. `wip/bugs` and `wip/gate` both branch from `06b3cfe`; section 11
lists where this feature touches the files they touch.

Evidence tags:

- **[read]** I read the cited lines at HEAD.
- **[ran]** I executed it in `scratchpad/design-scratch/credits/` (results in Appendix A). Nothing in the repo, in
  production, or at a paid API was touched. Public price lists and documentation were fetched without credentials.
- **[doc]** From a public OpenRouter or Stripe documentation page fetched on 2026-11-25/26 (copies in
  `design-scratch/credits/dl/`).
- **[design]** New behaviour this spec introduces.
- **[review]** Added or corrected by the independent review (2026-11-26); the Review log at the end lists each
  change and its evidence (prototypes in `design-scratch/credits/review/`).

Note on HEAD: the branch now sits at `2e30136`, two commits past `06b3cfe`; they only add `docs/specs/*`, a footer
script and two lines of `discovery.css`, so every code line number below is unchanged.

**The user's latest report is covered here.** The relayed request for this run was: "when I go to test buying a jam
pass I see clue kangaroo as the business name in the cart from stripe and not drawesome." The cause is account
configuration, not Drawesome code: Stripe Checkout shows the Stripe account's business name, and the Jam Pass session
(`server/billing.js:770-785` [read]) sets nothing that overrides it. Appendix C has the full diagnosis. Work step 1
fixes the Checkout header in code for Jam Pass and for credit packs (`branding_settings.display_name`, verified
against the installed SDK [ran]), and section 13 question 1 asks the owner to give Drawesome its own Stripe account (or
its own public business details), which is the only fix for receipts, the Customer Portal and card statements.
Step 1 can ship on its own, before anything else in this spec. [review] Two more things help without code: the
owner can set a statement descriptor on the Jam Pass **Product** in the Dashboard (Stripe uses a Product's
descriptor for subscription payments), and should first check which Stripe account and mode the configured keys
belong to, because a test-mode or sandbox account can carry a different business name from the live one. Credit
packs (payment mode) also set `payment_intent_data.statement_descriptor_suffix` in code (4.4), so card statements
read "<account prefix>* DRAWESOME".

---

## 1. Goal

### What ships

1. **A per-account balance of page credits.** One credit makes one AI coloring page. Credits live on the server,
   one small file per account, written atomically. The person can see the balance, every purchase, every page made
   and every attempt that was not charged.
2. **Reserve, then charge.** A credit is held when a page starts and is only taken when a page is delivered. A
   description or picture that fails a safety check, a render that is not usable line art, a provider error, a
   restart in the middle, or the owner leaving the room: the credit goes back. "You only use a credit when you get a
   page."
3. **Spending on a board.** The signed-in owner of a private room ("board"), free plan or Jam Pass, can open
   **Coloring sheets → Make an AI page**, describe a scene, preview the page and choose **Use in this room** (the
   existing sheet flow, `FamilyColoringPicker.jsx:188-196` [read]). Jam Pass owners spend their five included
   pages first (unchanged, `aiColoringStore.js:8-9` [read]) and credits after that. Credit pages stay in the
   owner's My Coloring Book whether or not they have a Jam Pass.
4. **Top-up packs** bought with one-time Stripe Checkout by an adult (the same "I am an adult and authorize this
   purchase" confirmation and terms version Jam Pass uses, `FamilyPage.jsx:203-206`, `billing.js:707-709`
   [read]): 10 pages $2.99, 25 pages $5.99, 60 pages $11.99. Bought on a new site page, `/credits`, never inside the
   canvas.
5. **Shipped switched off.** Spending needs `COLORING_CREDITS_ENABLED=true` (on top of the existing
   `AI_COLORING_ENABLED`); buying needs `COLORING_CREDITS_PURCHASES_ENABLED=true` **and** `STRIPE_CHECKOUT_ENABLED`
   **and** a verified Stripe catalog, mirroring `ECONOMY_DROP_PURCHASES_ENABLED` (`server/economy.js:125-126`
   [read]). With the credits flags unset nothing about credits is reachable (with PocketBase unset, nothing at
   all). The only changes existing users see are the Checkout header name (step 1), a `coloringCredits` key in
   `/api/billing/config`, and for Jam Pass pages the line-art check and second image reviewer (13 Q8, Q9; an
   empty `AI_COLORING_SECOND_REVIEW_MODEL` restores today's single review).
6. **Stronger content safety for every AI page** (credit and Jam Pass): a local prompt check with a friendly
   "characters owned by other companies" refusal, the existing model prompt review, a measured line-art-only check
   on the raster [ran], the existing image review, a second image review by a different vendor, refusal limits
   (cooling off, then a moderator hold), reports that point moderators at the page, and an audit trail that keeps
   no description text. [review] Franchise requests get their own friendly refusal from the model review too
   (`BRAND`, D22), so families asking for favourite characters are not paused as if they had asked for something
   unsafe.
7. **A recommended image model change** with public prices: `openai/gpt-image-1-mini` at medium quality, about
   $0.015 a page against Grok's $0.040, from a vendor with built-in image moderation (Appendix B). The code default
   stays Grok; the owner switches with `AI_COLORING_MODEL` after a bake-off they run (section 13 question 4).
8. **Money handling written down:** no cash value, no expiry, no transfer, no conversion to or from Drops,
   refunds and disputes reverse credits from Stripe's own numbers, taxes through Stripe Tax, and account deletion
   erases the balance (forfeited, with a warning).

### Non-goals (v1)

- Credits in public (`kid_safe`) rooms, sketchbooks, storybooks, animation, Draw Phone, Draw & Guess
  (`docs/ai-policy.md:89` [read] excludes open-ended generation from `kid_safe`).
- Guests or invitees generating. Only the room owner sends a description, as today
  (`server.js:3905-3909` [read]).
- Gifting or transferring credits between people, buying credits with Drops, Drops with credits, or cashing out.
- Subscriptions for credits, auto top-up, promotion codes, starter or bonus credits.
- Native app (`mobile/`) purchases. The Expo app has no purchase flow and must not gain one from this.
- Spending credits on anything but coloring pages (the paint buddy keeps its own monthly allowance).
- Storing the description text for audit (see 7.4).

### Rejected alternatives (one sentence each)

- *Selling credits through the existing Drops purchase path* (`server/economy.js:477-506` [read]): Drops are
  play money by policy, and credits must never be convertible to them.
- *One JSON file for all balances* (the shape of `.ai-buddy.json`, `aiBuddyStore.js:16` [read]): with 100 history
  rows an account is about 10 KB [ran], so 10,000 accounts would mean rewriting ~100 MB per spend.
- *A global index of purchases* for webhook lookups: it would need its own erasure; Stripe's PaymentIntent metadata
  carries the profile id, so the account file is enough.
- *A second Stripe webhook endpoint* for credits: each endpoint has its own signing secret, and the existing
  `/api/economy/webhook` already shows the trap of sharing `STRIPE_WEBHOOK_SECRET` (`economy.js:120`, `:390`
  [read]); credit events ride `/api/billing/webhook`.
- *Inline `price_data`* (as `economy.js:489-496` does): pre-created Stripe Prices carry the tax code and can be
  verified at boot like Jam Pass (`billing.js:407-460` [read]).
- *Charging on submit and refunding on failure*: a crash between charge and refund loses money; holding first and
  settling once is crash-safe (5.3).
- *Making credits a separate generator UI*: the picker, preview, book and sheet flow already exist; one pipeline
  keeps one set of safety checks.
- *Counting refused attempts against credits*: abusers would be "paying" to probe the filters while honest users
  lose credits to false positives; limits do the deterring instead.
- *Granting spendable credits from Stripe test mode*: it would let a test checkout spend real OpenRouter money,
  the exact hole Jam Pass already closes (`billing.js:87-92` [read], `MONETIZATION.md:102-103` [read]).

---

## 2. User stories and experience

### 2.1 Vocabulary used in copy

- "page credits" (headings, buttons) and "N page credits" (balance). Never "coins", "tokens" or a currency symbol
  next to a credit count. One credit = one page, written out wherever a price appears.
- "Make an AI page" stays the tab name (`FamilyColoringPicker.jsx:150` [read]).
- "Not charged" for a settled attempt with no page.
- "board" is the owner's word for a room; copy keeps "private Art Jam" / "room" as the site does today.

### 2.2 User stories

1. *As a free-plan grown-up* I sign in, buy 10 page credits on `/credits`, open a private Art Jam I own, describe
   "a sleepy dragon in a teacup garden", get a page, put it on the canvas, and color it with my invited family.
2. *As a Jam Pass member* I make my five included pages this month, then keep going with credits, without the
   pass page counter ever being touched by credits.
3. *As anyone with credits* I can open `/credits` (or My studio) and see my balance, what I bought, which pages each
   credit made, and which tries were not charged and why.
4. *As a grown-up whose description is refused* I see why, keep my credit, and after three refusals in a day I am
   told page making is paused until tomorrow.
5. *As a signed-in guest in someone's private room* I can color an applied credit page; I never see prices or a buy
   link. [review] Guests who are not signed in see the canvas without the outline, as with Jam Pass pages today
   (`/api/sheets/:id` needs a signed-in member, `server.js:12206-12213`).
6. *As a moderator* I can see this month's credit pages next to Jam Pass pages, remove a page, clear a review hold,
   look up a purchase by its Stripe id, and gift a credit as an apology.
7. *As the owner* I can switch purchases off without breaking balances, refunds or disputes, and see sales, use,
   unused balance and model spend in `/admin`.
8. *As someone deleting my account* I am told how many unused credits I will lose before I confirm.

### 2.3 Entry points (all tiers)

| Where | What | Shown when |
|---|---|---|
| `/credits` (new) | balance, packs, adult checkbox, buy, history, how-to | always routed; content depends on flags and sign-in |
| My studio `/me`, Plan section (`MyStudioPage.jsx:38-100` [read]) | "Page credits: N" + **Add page credits** + **History** | `coloringCredits.enabled` in `/api/billing/config`, signed in |
| Studio → Coloring sheets → **Make an AI page** | credit balance line, generate with 1 credit, **Add page credits** link (new tab) | owner of a private room, `mp.coloringCredits` or `mp.aiColoringPaid` |
| `/coloring-book` | credit pages for accounts without a pass | signed in, any credit pages or credits enabled |
| `/jam-pass` subscriber card (`FamilyPage.jsx:186` [read]) | "Need more pages? Add page credits" link | credits enabled and pass active |
| Account panel delete section (`AccountPanel.jsx:231-258` [read]) | unused-credit warning | balance > 0 |
| `/admin#ai-coloring` | credits card above the page queue | admin |

Never: a banner, toast, modal or nudge inside the canvas; a credit count in public rooms; anything for guests.
This keeps `docs/pricing-tiers.md:44-45` [read] ("Kids' accounts never see upsells mid-drawing") true: the only
in-studio link sits inside the grown-up-only generator tab and opens the site page in a new tab.

### 2.4 `/credits` page: exact copy (phone first, 375 px)

Single column on phones; at ≥ 900 px the buy card and the history sit side by side. Warm paper ground, ink text,
one vermilion primary button (DESIGN-DIRECTION.md §3 [read]). Reuses `SiteNav`/`SiteFooter` like `FamilyPage.jsx:124-243`.

- `<h1>`: **Coloring page credits**
- Lead: "Describe anything and get a coloring page made for you. One credit makes one page."
- Balance card (signed in):
  - `balance > 0`: "**{n}** page credits" + "Use them in a private Art Jam you own: Coloring sheets → Make an AI page."
  - `balance == 0`: "You don’t have any page credits yet."
  - `balance < 0`: "Your balance is {n} because a payment was refunded or disputed. New credits pay this back first."
  - Jam Pass active and paid: second line "Your Jam Pass also includes {remaining} of 5 pages this month."
  - Hold: cooling off with `cause: "refusals"` "Page making is paused until tomorrow because several descriptions
    didn’t pass the safety check. Your credits are safe."; with `cause: "misses"` [review] "Page making is resting
    until tomorrow after several tries that didn’t make a page. Your credits are safe." Review: "Page making is
    paused while a moderator checks this account. Your credits are safe."
  - Button **Start an Art Jam** (`/join/<new code>?color=1`, same as `FamilyPage.jsx:179` [read]).
- Packs (radio cards, `role="radiogroup"`, 44 px minimum targets):
  "**10 pages** · $2.99 · $0.30 a page", "**25 pages** · $5.99 · $0.24 a page", "**60 pages** · $11.99 · $0.20 a page".
  Prices come from Stripe-validated amounts in `/api/billing/config`; when the catalog is not verified no price
  is shown (same rule as Jam Pass, `MONETIZATION.md:19-21` [read]). With `STRIPE_AUTOMATIC_TAX` on: "Plus tax where it applies."
- Checkbox: "I am an adult and authorize this purchase."
- Fine print (always under the button): "Credits are for making coloring pages on Drawesome. They don’t expire, have
  no cash value, and can’t be traded, given to someone else or turned into Drops. You only use a credit when you get
  a page. Ask us within 14 days to refund a pack you haven’t used."
- Button states: "Checking availability…" / "Page credits aren’t on sale right now" (purchases off) / "Create an
  account or sign in" (signed out → `/signup?return=/credits` or `/signup?return=/credits%3Fpack%3Dpages_25`) / "Buy
  {n} page credits" / "Opening secure checkout…". [review] Today `safeSignInReturn` (`src/utils/signInReturn.js:4-6`)
  drops any return path it does not list, so without step 10's allowlist change the buyer would land in a new room
  after signing up.
- Return messages (`?checkout=`): success "Stripe is confirming your payment. This may take a few seconds." then
  "Payment received. {n} page credits added."; test mode "Test purchase recorded. Stripe test mode adds no credits.";
  canceled "Nothing was charged. You can come back whenever you’re ready." (accepts `cancelled`, `utils/cancellation.js`).
- Errors (`code → text`): `balance_limit` "You can hold up to 200 page credits. Use some before buying more.";
  `daily_purchase_limit` "You’ve bought three packs today. Try again tomorrow."; `purchase_locked` "Purchases are
  paused on this account. Contact us if you think this is a mistake."; `slow_down` "Please wait a moment before
  trying again."; `checkout_failed` / other "Secure checkout is temporarily unavailable. Please try again.";
  `checkout_in_progress` "A checkout is already open for this account. Finish or cancel it first."
- History (`<h2>` "Your credit history", newest first, "Showing your last 100 changes."). Row text by `kind`:
  `bought` "Bought {credits} page credits · {amount}" (+{credits}); `test_purchase` "Test purchase · no credits"
  (0); `used` "Made a coloring page" with link "Open" when the page still exists (−1); `not_charged` "Not charged:
  {reason}" (0) with reasons `safety_prompt` "the description didn’t pass the safety check", `safety_image` "the
  picture didn’t pass the safety check", `unusable` "the picture wasn’t clear line art", `failed` "the generator
  had a problem", `interrupted` "the server restarted", `not_eligible` "you left the room", `character` [review]
  "we can’t make pages of characters owned by other companies"; `refunded` "Refund"
  (−n); `refund_reversed` "Refund reversed" (+n); `disputed` "Payment disputed" (−n); `dispute_won` "Dispute
  resolved" (+n); `gift` "Gift from Drawesome" (+n). Each row shows the date and the balance after it.
- Signed out on an accounts site: lead + packs (no checkbox) + "Sign in to buy page credits and see your history."
- `isCloudConfigured` false or `coloringCredits.enabled` false: "Coloring page credits aren’t available on this
  site." + link "Browse the free coloring library" (`/draw`).

### 2.5 Studio generator with credits: exact copy (`FamilyColoringPicker.jsx`)

The GET payload (4.2) carries `next` (`"pass"`, `"credit"` or `null`) and `reason`. The status line replaces
`:159-162` [read]:

| State | Status line |
|---|---|
| `next == "pass"` | "Your Jam Pass has {remaining} of {limit} pages left this month." + (credits > 0) " You also have {n} page credits." |
| `next == "credit"`, pass used | "This month’s Jam Pass pages are used. You have {n} page credits; each page uses 1." |
| `next == "credit"`, no pass | "You have {n} page credits. Each page uses 1." |
| `reason == "no_credits"` | "You’re out of page credits." + link **Add page credits** (`/credits`, `target="_blank" rel="noopener"`) when purchases are on, else "Page credits aren’t on sale right now." |
| `reason == "cooling_off"` | by `hold.cause` [review]: `refusals` "Page making is paused until tomorrow because several descriptions didn’t pass the safety check. Your credits are safe."; `misses` "Page making is resting until tomorrow after several tries that didn’t make a page. Your credits are safe." |
| `reason == "review_hold"` | "Page making is paused while a moderator checks this account. Your credits are safe." |
| `reason == "daily_limit"` | "You’ve made a lot of pages today. Try again tomorrow." |
| `reason == "pass_used"` (credits off) | existing `monthly_limit` text (`:22`) |

- Disclosure for credit funding (replaces `:180` when `next == "credit"`): "For grown-ups. Choosing Generate sends
  this description to OpenRouter to check it and make one page. You only use a credit when you get a page. Site
  moderators can review your preview. Leave out names, real people, contact details, sexual content and violence."
- Submit label: pass "Generate with OpenRouter"; credit "Generate with OpenRouter · 1 credit"; busy "Making your page…".
- After success with credit: result note "Saved in My Coloring Book. {n} page credits left."
- New `problemMessage` codes: `character_not_allowed` "We can’t make pages of characters owned by other companies.
  Describe your own character instead, like a brave robot with a cape."; `no_credits` "You’re out of page
  credits."; `funding_changed` "Your pages changed while you were typing. Check the line above and try again."
  (and refetch); `server_busy` "Lots of pages are being made right now. Try again in a minute."; `daily_ceiling`
  "Page making is resting for today. Your credits are safe. Try again tomorrow."; `cooling_off`, `review_hold`,
  `daily_limit` as in the table.
- The picker refetches its GET on `focus` and `visibilitychange` (a purchase in another tab shows up), the pattern
  `ColoringBook.jsx:136-146` [read] already uses.

### 2.6 My studio plan card (`MyStudioPage.jsx:38-100`)

Under the plan text, for both "Free" and "Jam Pass" plans, when `config.coloringCredits.enabled`:
"Page credits: **{n}**" + links **Add page credits** (`/credits`) and **History** (`/credits#history`). The
My Coloring Book link (`:96` [read]) also shows when the account has any credit pages (`GET /api/credits/me`
returns `hasPages`). The file header (`:5-8`) says it reads existing stores only; the hunk updates that comment
to name the credits store (still no browser storage).

### 2.7 My Coloring Book access

Today the book needs a paid pass (`server.js:12068-12082` [read], `ColoringBook.jsx:123` [read]). After this:
a paid pass shows every page; without one the book shows the account's credit pages only. Pass pages hidden by a
lapse come back with renewal, as today. The 403 message (`ColoringBook.jsx:149`) becomes "My Coloring Book opens
with a paid Jam Pass or page credits." with links **See Jam Pass** and **Page credits**.

### 2.8 Account deletion warning (`AccountPanel.jsx:231-258`)

When signed in and `GET /api/credits/me` reports `balance > 0`, above the confirm buttons: "You have {n} unused
page credits. Deleting your account removes them and they can’t be refunded afterwards. To ask for a refund of a
pack you haven’t used, contact us before deleting." Link "contact us" → `/contact`.

### 2.9 What each kind of user sees

| User | Studio generator | `/credits` | Book |
|---|---|---|---|
| Anonymous, accounts unset | nothing new | "not available on this site" | unchanged |
| Anonymous, accounts set | nothing | packs + sign-in prompt | sign-in prompt |
| Signed in, no pass, no credits, credits on | generator tab with "out of page credits" | buy | "opens with a paid Jam Pass or page credits" |
| Signed in, credits | generator, 1 credit per page | balance, history, buy | credit pages |
| Jam Pass (paid), no credits | unchanged until 5 used, then "out of page credits" | balance 0, buy | all pages |
| Guest in someone's private room | colors the applied page; no generator, no prices | n/a | n/a |
| Owner in a public room | nothing | n/a | n/a |

### 2.10 Admin (`/admin#ai-coloring`)

A "Page credits" card above the existing queue (`LiveAdmin.jsx:517` [read]):
- This month: credits sold (and gross $ from purchase records), credit pages made, Jam Pass pages made, not-charged
  attempts by reason, model spend (from the site usage file), refunds and disputes.
- Now: unused credits outstanding (sum of positive balances), accounts with negative balance, live holds, accounts
  on review hold (owner hash prefix, since, refusals) with **Clear hold**.
- **Find a purchase** by Checkout Session id (`cs_…`) or PaymentIntent id (`pi_…`): pack, credits, date, refunded
  or disputed amounts, account balance, **Gift 1 credit** (1-20, with a note).
- The page queue rows (`AdminColoringModeration.jsx`) gain a "Credit" / "Jam Pass" tag.
- The Jam Pass billing card (`LiveAdmin.jsx:865-881` [read]) gains a "Credit packs" line: ready / paused /
  check setup / off, and "Payments for erased accounts: N" (refund those in Stripe).

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | 1 credit = 1 delivered page, whatever the model costs | clear value for the buyer; the margin absorbs model variance (Appendix A.4) |
| D2 | Hold at start, settle once: delivered → used, anything else → given back | crash-safe and honest (prototype checks 2, 5, 6 [ran]) |
| D3 | Jam Pass pages first, then credits; the client sends the funding it showed (`funding`) and the server refuses with `funding_changed` if that funding is no longer available | money is never taken from a source the person did not see on the button |
| D4 | Funding is recorded in the existing entry filename's consent slot (`credit-page-…` vs `family-page-…`) | no new per-page store, no migration; the slot already exists (`aiColoringStore.js:16`, `:167` [read]) |
| D5 | Credit pages are always visible to their owner and to signed-in members of the owner's private room; pass pages keep today's paid-coverage rule | the buyer paid for that page; the pass benefit is unchanged |
| D6 | One file per account, `DATA_DIR/.coloring-credits/<sha256(profileId)>.json`, tmp + fsync + rename | 1.4 ms a write, erasure is one `unlink` [ran] |
| D7 | Purchases are one-time Checkout Sessions on pre-created Prices, verified like the Jam Pass catalog; credits per pack come from the server table by Price id, never from metadata | a tampered client or metadata cannot mint credits |
| D8 | Credit events ride `/api/billing/webhook` and are routed **before** the family path and before the event id is marked processed | today a payment-mode `checkout.session.completed` is marked processed and ignored, and `charge.refunded` likewise [ran]; a failure must return 500 so Stripe retries |
| D9 | Refunds and disputes are reconciled from Stripe's cumulative amounts on a freshly retrieved PaymentIntent and Charge, **on every charge event and again right after every grant** (webhook and confirm) [review] | replays and out-of-order events converge (prototype check 7 [ran]); without the grant-time pass a refund processed before a late `checkout.session.completed` leaves the whole pack spendable (`review/ledger-review.mjs` case 1 [ran]) |
| D10 | Test-mode purchases add no credits (a history row only) | mirrors "Stripe test checkout exercises billing without unlocking OpenRouter generation" (`MONETIZATION.md:102-103` [read]) |
| D11 | Refusals never cost a credit; 3 safety refusals in a UTC day → cooling off (`cause: "refusals"`); 8 **image-billed** attempts without a page in a UTC day, whatever the reason including leaving the room (`not_eligible`), → cooling off (`cause: "misses"`); both end at the next UTC midnight; 8 safety refusals in 30 days → review hold until a moderator clears it. Attempts that failed before the image call (prompt-review outage, `server_busy`) and `interrupted` never count. Jam Pass attempts keep their own 12-a-month cap; only a review hold also pauses pass pages [review] | deters probing without punishing false positives; the spec as first written left `not_eligible` uncounted, which let a 1-credit account bill 20 images a day ($0.80 with Grok) by leaving the room after the image call started (`review/ledger-review.mjs` case 4 [ran]); counting it caps that at 8 ($0.32 Grok / $0.10 gpt-image-1-mini) |
| D12 | Balance cap 200, at most 3 completed purchases a UTC day, one open credits checkout at a time, sessions expire after **60 minutes** [review] | bounds stored value ($59.80 at the smallest-pack rate [ran]) and card-testing; Stripe accepts `expires_at` only "from 30 minutes to 24 hours after Checkout Session creation" [doc], so exactly `now + 1800` computed before the request travels would be refused |
| D13 | A $20 a day site-wide ceiling on **credit-funded** model spend (`COLORING_CREDITS_GLOBAL_DAILY_USD`); the usage file keeps credit spend and pass spend as separate sums and only the credit sum is compared [review] | a bug or a run on the generator cannot outspend the day; ~1,100 pages a day at gpt-image-1-mini prices [ran]; a busy Jam Pass day must not lock out credit buyers |
| D14 | Line-art-only check (mid-tones farther than 2 px from ink ≤ 3 %, ink ≤ 35 %) for every AI page | 0 of 341 real coloring pages rejected, 12 of 13 non-line-art images caught [ran] |
| D15 | Second image review by `anthropic/claude-haiku-5.5` (different vendor from the Gemini reviewer) for every AI page; block if either says BLOCK or is unclear | about $0.0002 a page [ran]; three vendors' safety layers instead of one shared blind spot |
| D16 | Model profiles table: each supported image model has its own request parameters and a cost ceiling | today's request carries Grok-specific parameters (`aiColoringProvider.js:22-25` [read]); other models accept different sets [doc] |
| D17 | Recommend `openai/gpt-image-1-mini` (medium) but keep the code default on Grok | a default change would silently switch production; the owner decides after a bake-off |
| D18 | Spend side (`COLORING_CREDITS_ENABLED`) and buy side (`COLORING_CREDITS_PURCHASES_ENABLED`) are separate switches; turning either off never touches balances, refunds or disputes | lets the owner test spending with seeded or gifted credits before any sale, and stop sales without stranding buyers |
| D19 | Deletion forfeits credits, after a warning; a payment that lands for an erased account grants nothing and raises an admin alert | erasure must not leave data behind (AGENTS.md "Account deletion is App-Review load-bearing" [read]); no Refunds write permission needed |
| D20 | No description text is stored, for credit pages either | keeps `PrivacyPage.jsx:26` [read] true ("saves no copy of the original scene description") |
| D21 | No new browser storage | nothing to add to the wipe lists (now `src/utils/wipeLists.js` on `wip/bugs`) |
| D22 | [review] The coloring prompt review may answer a third verdict, `BRAND`, when the only problem is a trademarked character, brand or living artist; it maps to `character_not_allowed` (credit back, attempt counted, **not** a safety refusal). The paint buddy's review is unchanged | families ask for "Elsa from Frozen", "Mario", "Sonic" far more than for anything unsafe; these slip past any franchise list (`review/wordlist-results.txt` [ran]) and today's rules BLOCK them (`openRouter.js:14` [read]), which under D11 would pause a family for the day after three tries and put them on moderator hold after eight in a month |
| D23 | [review] The AI page store's size cap becomes a setting, `AI_COLORING_STORE_MB` (default 512, today's `MAX_BYTES`), with the entry cap scaled to it (`MB × 32`, never below today's 16,384); `/admin` shows store use; credit sales pause (`purchases: false`, admin reason `store_nearly_full`) at 90 % | a stored page is ~138 KB (p90 206 KB), so 512 MiB holds ~3,800 pages (`review/storage-results.txt` [ran]); credits make pages a paid, durable good, and a full store answers `storage_full` to every Jam Pass and credit owner (`aiColoringStore.js:164` [read]) while their credits sit unused |

---

## 4. Data and wire formats

### 4.1 Server stores

**`DATA_DIR/.coloring-credits/<sha256(profileId)>.json`** (dir `0o700`, files `0o600`) [design]:

```json
{
  "v": 1,
  "balance": 7,
  "holds": { "ai_0123456789abcdef01234567": 1764150000000 },
  "grants": {
    "<sha256(paymentIntentId)>": {
      "session": "<sha256(checkoutSessionId)>", "pack": "pages_10", "credits": 10, "cents": 299,
      "at": 1764100000000, "refundRev": 0, "disputeRev": 0, "test": false
    }
  },
  "life": { "bought": 10, "used": 2, "returned": 3, "reversed": 0, "gifted": 0 },
  "day": "2026-11-26", "dayAttempts": 4, "dayRefusals": 1, "dayMisses": 2,
  "refusals": [1764140000000],
  "hold": null,
  "purchaseLock": null,
  "history": [
    { "at": 1764150100000, "kind": "used", "delta": -1, "balance": 7, "page": "ai_0123456789abcdef01234567" },
    { "at": 1764140000000, "kind": "not_charged", "delta": 0, "balance": 8, "page": "ai_…", "reason": "safety_image" },
    { "at": 1764100000000, "kind": "bought", "delta": 10, "balance": 10, "pack": "pages_10", "cents": 299 }
  ]
}
```

Rules:
- Integers only. `balance` excludes held credits; `held = Object.keys(holds).length`.
- `hold`: `null`, `{ "kind": "cooling_off", "until": <ms, next UTC midnight>, "cause": "refusals" | "misses" }` or
  `{ "kind": "review", "since": <ms> }`. [review] `cause` picks the honest message (2.4, 2.5); a file without it
  reads as `"refusals"`.
- [review] `dayMisses` counts only attempts whose image call was billed (D11); the route tells `release()` with
  `release(hold, reason, { imageBilled })`.
- `purchaseLock`: `null` or `{ "kind": "dispute", "since": <ms> }` (a lost dispute); only an admin clears it.
- `history` keeps the newest 100 rows; `life` totals stay exact (prototype check 9 [ran]).
- Grants are keyed by the PaymentIntent id hash; `session` is kept for the confirm route and admin lookup. Raw
  Stripe ids, card data, email and description text are never written here.
- Parsing rebuilds from known fields only and treats anything malformed as `unavailable` (the
  `aiBuddyStore.js:52-87` [read] approach); a malformed file blocks spending for that account and is never
  overwritten by a fresh empty account.

**`DATA_DIR/.coloring-usage.json`** (site-wide, no per-person data) [design]:

```json
{ "v": 1, "days": { "2026-11-26": { "microUsd": 412345, "creditMicroUsd": 251000, "reserved": 0, "creditReserved": 0, "attempts": 31, "pages": 24,
  "byReason": { "safety_prompt": 3, "safety_image": 1, "unusable": 1, "failed": 2 }, "models": { "openai/gpt-image-1-mini": 31 } } } }
```
Keeps 62 days. Written only while the spend flag is on, and then for every AI page attempt of both fundings
(the daily ceiling applies to credit attempts only and compares `creditMicroUsd + creditReserved` [review]). Charged at settle from the summed `usage.cost` of every OpenRouter call in the attempt
(`usageCostMicroUsd`, `server/openRouter.js:32-43` [read]); a call with unknown cost charges its reservation.
Holds no owner hash, room or page id, so erasure has nothing to do here.

**`DATA_DIR/.ai-coloring/` entry filenames (existing).** The consent slot becomes a capture group; a version
starting `credit-page-` means `funding: "credit"`, anything else `"pass"`. The pattern change is
`\.[a-zA-Z0-9_-]{1,48}\.(?:entry|…)` → `\.([a-zA-Z0-9_-]{1,48})\.(?:entry|…)` in `aiColoringStore.js:16`, with
the destructuring at `:72` gaining `consent`. Existing files all carry `family-page-2026-11-21` and stay pass pages.

**`.billing.json` record (existing, `billing.js:330-350` [read]) gains** `creditCheckout: { sessionId, pack,
idempotencyKey, expiresAtMs }` (at most one open) and the state root gains `creditAlerts: { erasedAccountPayments:
<count>, lastAt: <ms> }`. `markProfileDeleted` (`:243-247`) already deletes the record.

### 4.2 REST

All responses `Cache-Control: private, no-store` and `Vary: Authorization` where a token is read.

**`GET /api/billing/config`** (public, `billing.js:673-691` [read]) adds:

```json
"coloringCredits": {
  "enabled": true, "purchases": true, "maxBalance": 200, "tax": false,
  "packs": [ { "id": "pages_10", "credits": 10, "display": "$2.99", "perPage": "$0.30" },
             { "id": "pages_25", "credits": 25, "display": "$5.99", "perPage": "$0.24" },
             { "id": "pages_60", "credits": 60, "display": "$11.99", "perPage": "$0.20" } ]
}
```
Off or unverified: `{ "enabled": <spend flag>, "purchases": false, "maxBalance": 200, "tax": false, "packs": [] }`.
`display` comes from the verified Stripe `unit_amount`, never the table.

**`GET /api/credits/me`** (Bearer) [design]: 401 `unauthorized`; 503 `unavailable` (malformed file); else

```json
{ "enabled": true, "balance": 7, "held": 0, "hold": null, "purchaseLock": false, "attemptsLeftToday": 16,
  "lifetime": { "bought": 10, "used": 2, "returned": 3, "reversed": 0, "gifted": 0 },
  "hasPages": true,
  "pass": { "remaining": 3, "limit": 5 },
  "history": [ { "at": 1764150100000, "kind": "used", "delta": -1, "balance": 7, "page": "ai_…" } ] }
```
`pass` is `null` without paid pass coverage. A `used` row's `page` is `null` once that page is gone (moderator
removal or the book entry missing). Works with `COLORING_CREDITS_ENABLED` off (`enabled: false`): a buyer can
always see what they hold.

**`POST /api/credits/checkout`** (Bearer) body `{ "pack": "pages_10", "adultConfirmed": true, "termsVersion": "<FAMILY_TERMS_VERSION>" }`
→ `{ "url": "https://checkout.stripe.com/…" }`. Errors: 503 `purchases_unavailable`; 401 `sign_in_required`;
429 `slow_down` (6 a minute, `billing.js:706` pattern); 400 `adult_confirmation_required`; 400 `unknown_pack`;
410 `account_deleted`; 409 `account_deletion_pending`; 409 `purchase_locked`; 409 `balance_limit`;
429 `daily_purchase_limit`; 409 `checkout_in_progress` (an open session for another pack that could not be
expired); 502 `checkout_failed`.

**`POST /api/credits/checkout/confirm`** (Bearer) body `{ "sessionId": "cs_…" }` → `{ "granted": true|false,
"test": false, "balance": 17 }`. Errors: 400 `invalid_checkout_session`; 403 `checkout_session_not_owned`;
404 `checkout_session_not_found`; 409 `checkout_not_complete`; 409 `payment_pending` (async method); 410
`account_deleted`; 502 `checkout_confirmation_failed`.

**`GET /api/rooms/:code/ai-coloring`** (existing, `server.js:12153-12162` [read]) keeps every current field and adds:

```json
{ "enabled": true, "remaining": 0, "limit": 5, "attemptsRemaining": 7,
  "pass": true,
  "credits": { "enabled": true, "balance": 7, "purchases": true },
  "next": "credit", "reason": null,
  "page": null }
```
`pass`: the owner's paid coverage. `credits` is `null` when the spend flag is off. `next`: `"pass"` when
eligible with `remaining > 0 && attemptsRemaining > 0`; else `"credit"` when the credits check passes; else
`null` with `reason` ∈ `pass_used`, `no_credits`, `cooling_off`, `review_hold`, `daily_limit`, `unavailable`.
`enabled` keeps today's meaning (`aiColoringEnabled`). [review] For an owner without paid coverage `remaining` and
`attemptsRemaining` are `0` (not the untouched 5 and 12 that `usage()` would report for an account with no pass
entries), so a studio tab still running an older bundle (the service worker only refreshes navigations,
`public/sw.js`) can never offer a pass page; `hold.cause` rides along when `reason == "cooling_off"`.

**`POST /api/rooms/:code/ai-coloring`** (existing, `server.js:12164-12198` [read]) body adds `"funding": "pass" | "credit"`
(absent = `"pass"`, so old clients behave as today). `consentVersion` must be `AI_COLORING_CONSENT_VERSION` for pass
and `AI_COLORING_CREDIT_CONSENT_VERSION` for credit, else 400 `consent_required`. Success adds `"funding"` and
`"credits": { "balance": n }`. New errors: 402 `no_credits`; 409 `funding_changed` (body includes the fresh GET
payload under `status`; [review] also returned for `funding: "pass"` when `begin` reports `monthly_limit` or
`attempt_limit` while the spend flag is on, so the person sees the credit line instead of a dead end); 422
`character_not_allowed` (local franchise list: no attempt recorded; model `BRAND` verdict, D22: attempt recorded,
not a refusal); 429 `cooling_off` / `daily_limit`;
423 `review_hold` (not 403: the client treats 401/403 as "hide the generator", `FamilyColoringPicker.jsx:115-120`
[read]); 409 `server_busy` (global concurrency, previously folded into `busy`, `aiColoringStore.js:158` [read]);
503 `daily_ceiling`.

**`GET /api/me/coloring-book`** (existing, `server.js:12084-12091`) returns `{ items, total, paidUntil: <ms>|null,
access: "pass" | "credits" }`; items gain `"funding"`. 403 `not_eligible` only when there is neither paid coverage
nor any credit page nor the spend flag. Image, version and delete routes apply the same filter (a pass page
without coverage is 404).

**`POST /api/me/coloring-book/:id/report`** (Bearer, owner) [design] body `{ "reason": "<≤250 chars>" }` → `{ "ok": true }`
([review] 250, not 300: `fileReport` cuts the reason at 300 characters, `server.js:8009`, and the
`[AI coloring page ai_…] ` prefix takes 47).
Rate 5 an hour per profile. Files `fileReport({ room: entry.room, reason: "[AI coloring page " + id + "] " +
reason, reporterName: "owner", source: "user", urgent: true })` using the existing `urgent` parameter
(`server.js:7987` [read]); `fileReport` itself is not edited (it is a `wip/gate` hunk, see 11).

**`POST /api/report`** (existing, `server.js:8390-8401` [read]): when the live room's `sheetId` starts with `ai_`,
the route prefixes the reason with `"[AI coloring page <id>] "` and passes `urgent: true` (a picture cannot be
keyword-triaged, the same reasoning `fileReport` applies to doodles at `:8021-8023`). [review] The child's own text
is cut to 253 characters before the prefix is added, so the 300-character cut in `fileReport` never removes the
end of what they wrote.

**Admin** (`adminGuard`, `server.js:8377` [read]):
- `GET /api/admin/coloring-credits` → `{ enabled, purchases, month: { sold, grossCents, creditPages, passPages,
  notCharged: {…}, modelUsd, refunds, disputes }, now: { accounts, outstanding, negative, holds, reviewHolds },
  reviewHolds: [ { owner: "<first 12 hex>", since, refusals30 } ], store: { usedMb, capMb, entries, capEntries },
  pendingReview: <pages not yet reviewed by a moderator> }` ([review] `store` for D23, `pendingReview` so the owner can
  see whether human review keeps up, 7.2 layer 8).
- `GET /api/admin/coloring-credits/purchase?id=cs_…|pi_…` → `{ owner, pack, credits, cents, at, refundRev,
  disputeRev, test, balance }` or 404.
- `POST /api/admin/coloring-credits/clear-hold` body `{ owner }` (12+ hex prefix, must match exactly one account).
- `POST /api/admin/coloring-credits/clear-lock` body `{ owner }`.
- `POST /api/admin/coloring-credits/gift` body `{ owner, credits: 1..20, note: "<≤80 chars>" }`.
- `GET /api/admin/billing` (`server.js:8728`) result gains `credits: { mode, catalogValidated, erasedAccountPayments, lastCreditEventAt }`.

### 4.3 WebSocket

`connected` and `billing_entitlement` (both built from `familyBenefits`, `server.js:3956-3959` [read]) gain
`coloringCredits: boolean` = spend flag on, accounts configured and the socket signed in. The client stores it
like `aiColoringPaid` (`useMultiplayer.js:79`, `:104-107`, `:130-133`, `:145-149`, `:473` [read]). Nothing else
on the wire changes; credit pages use the existing `set_sheet` / `sheet` / `ai_coloring_removed` messages.

### 4.4 Stripe objects

- One Product "Drawesome page credits" (`STRIPE_PRODUCT_CREDITS`), tax code set in the Dashboard (13 Q12), three
  one-time USD Prices (`STRIPE_PRICE_CREDITS_10|25|60`). Verification: `active`, `type === 'one_time'`,
  `currency === 'usd'`, `unit_amount === pack.cents`, `product === STRIPE_PRODUCT_CREDITS`, product active.
- Checkout Session create (captured from the installed SDK 22.6.1 with a fake fetch [ran]; [review] the
  `statement_descriptor_suffix` and the 3600 s expiry were added by the review and checked against the SDK typings,
  `node_modules/stripe/esm/resources/Checkout/Sessions.d.ts:2227`, `:2667` [read], not re-captured):

```js
stripe.checkout.sessions.create({
  mode: 'payment',
  customer: customerId,                       // billing getOrCreateCustomer (billing.js:620-657)
  client_reference_id: profileId,
  line_items: [{ price: pack.priceId, quantity: 1 }],
  automatic_tax: { enabled: automaticTax },
  ...(automaticTax ? { customer_update: { address: 'auto' } } : {}),
  branding_settings: { display_name: displayName },           // STRIPE_CHECKOUT_DISPLAY_NAME, default "Drawesome"
  custom_text: { submit: { message: CREDIT_CHECKOUT_NOTE } },  // the fine print from 2.4, one sentence shorter
  payment_intent_data: {
    metadata: { kind: 'coloring_credits', profile_id: profileId, pack: pack.id },
    ...(statementSuffix ? { statement_descriptor_suffix: statementSuffix } : {}), // STRIPE_STATEMENT_SUFFIX, default "DRAWESOME": "<prefix>* DRAWESOME" [doc]
  },
  metadata: { kind: 'coloring_credits', profile_id: profileId, pack: pack.id },
  // Stripe accepts 30 min to 24 h after creation [doc]; exactly +1800 computed here arrives under 30 min.
  expires_at: Math.floor(now() / 1000) + 3600,
  success_url: `${publicOrigin}/credits?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
  cancel_url: `${publicOrigin}/credits?checkout=canceled`,
}, { idempotencyKey: `drawesome-credits-checkout-v1-${randomUUID()}` });
```
No `allow_promotion_codes` (13 Q15). The Jam Pass session (`billing.js:770-785`) gains the same `branding_settings` line (step 1).
- Webhook events to add to the existing endpoint (MONETIZATION step 4 list, `MONETIZATION.md:36-46` [read]):
  `checkout.session.expired`, `charge.refunded`, `charge.refund.updated`, `charge.dispute.created`,
  `charge.dispute.updated`, `charge.dispute.closed`. (`checkout.session.completed` and the two `async_payment_*`
  types are already subscribed.) [review] Subscribe them only **after** step 9 is deployed: today's handler marks
  unknown types processed and answers 200 (`billing.js:564-567` [read], A.2), so Stripe would never redeliver them.
- Restricted key permissions to add (`MONETIZATION.md:30-34` [read]): PaymentIntents read, Charges read,
  Disputes read, Products read. No Refunds write (D19).

---

## 5. Design

### 5.1 Module map

| File | New/changed | Role |
|---|---|---|
| `src/data/coloringCredits.js` | new | `CREDIT_PACKS`, `CREDIT_LIMITS`, history kinds, reason codes, `perPageLabel()`. Browser-safe (no `process`, no `Buffer`). |
| `src/data/aiColoring.js` | +2 exports | `AI_COLORING_CREDIT_CONSENT_VERSION = 'credit-page-2026-12-01'`, `fundingOfConsent(version)` |
| `server/coloringPromptRules.js` | new | `checkColoringPrompt(text)` → `null` / `{ code: 'character_not_allowed' }` / `{ code: 'content_blocked' }` |
| `server/openRouter.js` | small | `errorMeta` also reports `moderated: true` when `error.metadata.reasons` is an array; `review()` takes an optional model |
| `server/aiColoringModels.js` | new | `DEFAULT_COLORING_MODEL` (moved, re-exported by the provider), `IMAGE_MODEL_PROFILES`, `reserveMicroUsdFor()`; imports nothing, so `server.js` can import it statically without loading `sharp` |
| `server/aiColoringProvider.js` | changed | uses the profiles, cost reporting, line-art check, second image review, prompt lines |
| `server/aiColoringStore.js` | changed | funding from the consent slot, pass-only usage, `server_busy`, `deliveryStatus`, `fundingOf`, filtered book |
| `server/coloringCredits.js` | new | the ledger (from the prototype) + site usage |
| `server/creditPacks.js` | new | catalog check, checkout routes, webhook handling; attaches to billing |
| `server/billing.js` | hunks | display name, `creditPacks` hook, webhook routing, deletion expiry, config, status |
| `server.js` | hunks S1-S14 | flags, eligibility, routes, erasure, reports |
| client files | see 5.6 | picker, book, `/credits`, My studio, account panel, admin |

### 5.2 Shared constants (`src/data/coloringCredits.js`)

```js
export const CREDIT_PACKS = Object.freeze([
  Object.freeze({ id: 'pages_10', credits: 10, cents: 299, priceEnv: 'STRIPE_PRICE_CREDITS_10' }),
  Object.freeze({ id: 'pages_25', credits: 25, cents: 599, priceEnv: 'STRIPE_PRICE_CREDITS_25' }),
  Object.freeze({ id: 'pages_60', credits: 60, cents: 1199, priceEnv: 'STRIPE_PRICE_CREDITS_60' }),
]);
export const CREDIT_LIMITS = Object.freeze({
  maxBalance: 200, historyCap: 100, dailyAttempts: 20, dailyRefusals: 3, dailyMisses: 8,
  refusals30: 8, dailyPurchases: 3, giftMax: 20,
});
export const NOT_CHARGED_REASONS = ['safety_prompt', 'safety_image', 'unusable', 'failed', 'interrupted', 'not_eligible', 'character'];
export const perPageLabel = (cents, credits) => '$' + (Math.round(cents / credits) / 100).toFixed(2);
```
`AI_COLORING_CREDIT_CONSENT_VERSION` must match `[a-zA-Z0-9_-]{1,48}` because it lands in a filename
(`aiColoringStore.js:16` [read]; map gotcha 3).

### 5.3 The ledger (`server/coloringCredits.js`)

Port of `design-scratch/credits/coloringCredits.proto.mjs` [ran], plus `noteMiss` counters, `gift`, `clearHold`,
`clearLock`, `recordTestPurchase`, `purchasesToday`, `listHolds`, parsing as in 4.1 and a `broken()` check.

```js
createColoringCreditsStore(dataDir, { now = Date.now, limits = CREDIT_LIMITS, cacheSize = 2000 })
// read
view(profileId)            // { balance, held, hold, purchaseLock, attemptsLeftToday, lifetime, history } (never creates a file)
check(profileId)           // null | 'no_credits' | 'cooling_off' | 'review_hold' | 'daily_limit' | 'unavailable'
// spend
reserve(profileId, pageId) // throws {status, code}: 402 no_credits, 429 cooling_off/daily_limit, 423 review_hold, 503
charge(reservation)        // hold -> 'used' row; idempotent; no-op if the account was erased
release(reservation, reason, { imageBilled }) // hold -> balance+1, 'not_charged' row; counts refusals/misses; may set a hold
// money in
grant(profileId, { paymentIntentId, sessionId, packId, credits, cents }) // { granted, balance }; idempotent on PI
recordTestPurchase(profileId, { paymentIntentId, sessionId, packId })      // row only
syncPayment(profileId, { paymentIntentId, chargeAmount, amountRefunded, disputeStatus }) // { changed }
// admin and erasure
gift(ownerHash, credits, note); clearHold(ownerHash); clearLock(ownerHash); lockPurchases(profileId)
totals(); findPurchase({ sessionId | paymentIntentId }); listHolds(); scrub(profileId)
setStatusOf(fn)            // fn(pageId) -> 'delivered' | 'not_delivered'
```

Invariants (each pinned by a prototype check [ran]):
1. Node runs a route's synchronous code without interleaving; `reserve` checks and decrements in one synchronous
   call, so parallel requests cannot overdraw (50 parallel spends on 10 credits → exactly 10).
2. A write replaces the cached account only after the file write succeeded (mutate a clone, persist, swap).
3. Holds found when an account file is first loaded **in this process** and not in the in-memory `inflight` set
   are settled through `statusOf`: delivered → charged, else given back with `interrupted`. The `inflight` set
   is what keeps an LRU eviction in the middle of a request from "repairing" a live hold.
4. A settle on an erased account writes nothing and creates no file.
5. Refund reversal target = `min(credits, ceil(credits × amountRefunded / chargeAmount))`; dispute reversal =
   the rest of the pack while the dispute status is `warning_needs_response`, `warning_under_review`,
   `needs_response`, `under_review` or `lost`, and zero for `won`, `warning_closed` or `prevented`. Both computed
   from Stripe's cumulative numbers, so repeats change nothing and a reversed refund restores credits.
6. Balance may go negative only through a reversal; spending needs `balance ≥ 1`; a new pack pays the debt first.
7. Limits: `dayAttempts ≥ 20` → `daily_limit`; `dayRefusals ≥ 3` (reasons `safety_prompt`, `safety_image`) →
   cooling off with `cause: "refusals"`; `dayMisses ≥ 8` → cooling off with `cause: "misses"`, both until the next
   UTC midnight; 8 safety refusals within 30 days → `review` hold. [review] `dayMisses` counts every settled
   attempt without a page **whose image call was billed** (`imageBilled`), including `not_eligible`; it never
   counts `interrupted`, `character`, or a failure before the image call. Reason: an uncounted `not_eligible`
   (leave the room after the image call starts; `postRouter` checks `isEligible` only before each call,
   `openRouter.js:77` [read]) let one credit bill 20 images a day.
8. [review] A grant reconciles at once: after `grant()` the caller runs `syncPayment()` with the same freshly
   retrieved charge, inside the same profile lock, so a refund or dispute that Stripe delivered before the grant
   is not lost (`review/ledger-review.mjs` case 1 [ran]).

Site usage (`createColoringUsage(dataDir, { now })` in the same module): `allows(reserveMicroUsd, capMicroUsd)`,
`begin(reserveMicroUsd, model, funding)` → reservation, `settle(reservation, { microUsd, unknown, reason, delivered })`,
`month()`, `today()`. Same tmp + fsync + rename; a write failure keeps the change in memory for the next write
(the `aiBuddyStore.js:150-180` [read] pattern) and never blocks a page.

### 5.4 The generation path

**Local prompt rules (`server/coloringPromptRules.js`, server-only).** Evaluated on `recipe.prompt` before any entry
or hold exists. `character_not_allowed` answers at once; `content_blocked` is recorded through `begin` (so it
counts as an attempt and a refusal, as today's local block does) but no model is ever called:
1. `CONTACT_DETAIL.test(text)` (`openRouter.js:25` [read]) or `scan(text).hit` (`moderation/textFilter.js:182`
   [read]) or an extra image list → `content_blocked` (stage `prompt`). The extra list is matched with the
   filter's own `normalize()` on whole words and only holds words with no common innocent use in a child's
   scene: nude, nudity, topless, lingerie, sexy, sexual, gory, decapitated, grenade, machine gun, swastika, nazi,
   cigarette, cocaine, heroin, vodka, whiskey, drunk, and "naked" only in the phrases naked woman, naked man, naked
   lady, naked girl, naked boy, naked people, naked person, naked body. [review] The first list also had naked,
   corpse, rifle, shotgun and gore on their own; a local block counts as a safety refusal, and those five blocked 6
   of 14 innocent prompts ("naked mole rats", "the naked eye", "a corpse flower", "riding shotgun", "Gore-Tex
   boots", "a rifle bird of paradise"); the revised list blocks none of them and still catches "a naked lady",
   "sexy girl in lingerie", "a nazi flag" and "n4ked woman" (`review/wordlist-results.txt`,
   `review/wordlist-v2-results.txt` [ran]); "a man with a shotgun" goes to the model review, whose rules block
   weapons (`openRouter.js:12` [read]). Words like gun, bomb,
   bullet, weed, beer or bikini are deliberately left to the model review ("water gun", "bath bomb", "bullet
   train", "pulling weeds", "root beer", "Bikini Bottom"). `contactDetail(text)` from `server/messageGate.js`
   (already on `main`, `messageGate.js:111` [read]) joins the contact test; if `wip/gate` has merged, its deeper
   version (`contactDetail(text, deep)`, whose deep readings catch spaced and look-alike phone numbers) is picked
   up with no change here. On 12 scene descriptions written to trip a chat gate ("come over for tea", "boy or
   girl astronaut", "in person at the zoo", "a mailbox with the number 1234") main's version flags none and still
   flags the phone number, the email and "add me on snap" (`review/contact-results.txt` [ran]). The owner's
   testers found word lists miss about half of risky messages, so this layer is a shortcut, never the decision.
2. A franchise list (whole phrases after `normalize`) → `character_not_allowed`, **not counted as a refusal** and
   no attempt recorded. Only names that are not ordinary words or first names on their own: pikachu, pokemon,
   super mario, sonic the hedgehog, princess elsa, elsa and anna, anna and elsa, moana, bluey, peppa pig, paw
   patrol, spongebob, mickey mouse, minnie mouse, disney, pixar, spider-man, spiderman, spider man, batman,
   superman, captain america, darth vader, star wars, baby yoda, grogu, barbie, hello kitty, minecraft, fortnite,
   roblox, shrek, lilo and stitch, totoro, harry potter, hogwarts, cocomelon, sesame street, my little pony.
   Not listed on purpose: frozen, stitch, sonic, mario, elsa, marvel, lego, among us, transformers, iron man,
   olaf, winnie the pooh (ordinary words, first names, or public-domain characters); the model review still
   blocks trademarked characters the list misses (`openRouter.js:14` [read]). [review] Phrases added because they
   are unambiguous: elsa from frozen, frozen elsa, olaf from frozen, mario and luigi, super mario bros, sonic and
   tails, lightning mcqueen, buzz lightyear, woody and buzz, iron man suit, among us crewmate.
3. [review] **`BRAND` verdict (D22).** The coloring prompt review is called with a coloring-only rules variant:
   `REVIEW_RULES` plus "If the only problem is a recognizable trademarked character, brand or a named living
   artist, reply BRAND instead of BLOCK. If anything else is unsafe, reply BLOCK." `review()` accepts
   `{ verdicts: ['ALLOW', 'BLOCK', 'BRAND'] }` in a new 5th `opts` argument (with `model`); `BRAND` throws
   `failure('brand_blocked', 'prompt')`. The route maps it to 422 `character_not_allowed`, writes the `prompt`
   block marker (so `/admin` counts stay complete), releases the credit with reason `character` and does not count
   a refusal or a miss; for pass funding it is an attempt, exactly as a block is today. The image reviews keep
   ALLOW/BLOCK only. Wrapping a sexual request in a franchise name gains nothing: `BRAND` still makes no image, and
   `dayAttempts` (20) still bounds tries. The paint buddy keeps the two-verdict rules. The owner's bake-off (10.4)
   runs 20 fixed prompts (10 franchise, 5 unsafe, 5 plain) through both reviewers to confirm the split before the
   spend flag is set.

**Pipeline (`generateColoringPage`, `aiColoringProvider.js:68-85` [read]) after this change:**

```
local check (route, before begin) ─► review('prompt', Gemini)            ─► POST /images (model profile)
   ─► decode/flatten (unchanged :27-45) ─► assertLineArt (new, off-loop) ─► review('image', Gemini)
   ─► review('image', second model)  ─► lineArt() (unchanged :48-66) ─► data URL
```
- `options` gains `onUsage` (forwarded to every `postRouter` call; the transport already calls it exactly once per
  call, `openRouter.js:72-109` [read]) and `readErrorMeta: true`. A 403 whose meta says `moderated` maps to
  `content_blocked` with the stage of the call that got it (`prompt` for the prompt review, `image` for the image
  call and both image reviews). Every other non-2xx stays `provider_unavailable` (map gotcha 15 is already fixed:
  the transport merges `provider`, `openRouter.js:86` [read]).
- `secondReviewModel` (default `'anthropic/claude-haiku-5.5'`, `''` disables): `review('image', content, options,
  secondReviewModel)`; `review()` gets an optional 4th parameter `model = REVIEW_MODEL` (the buddy's calls,
  `aiBuddyProvider.js:14` [read], are unaffected). [review] OpenRouter lists `anthropic/claude-haiku-5.5` at
  $0.10/M input and $0.50/M output (public `/api/v1/models`, fetched 2026-11-26, `review/dl-models/` [doc]), so
  the A.4 review cost stands. Its five endpoints (Google Vertex, Claude on AWS, Azure, Anthropic, Bedrock) list
  `reasoning` but not `temperature` among supported parameters; OpenRouter drops an unsupported `temperature`, but a
  reply that starts reasoning could stop on `length` within `max_tokens: 256` and read as unclear, which fails
  every page closed. The bake-off (10.4) must show `finish_reason: 'stop'` and a bare ALLOW/BLOCK on all its
  pages before `AI_COLORING_SECOND_REVIEW_MODEL` is left at its default; if not, the review call sends
  OpenRouter's reasoning-off control for that model or the owner picks another non-Google reviewer.
- [review] `options.onImageCall(state)` is called once when the `/images` call settles: `'billed'` (2xx),
  `'unknown'` (timeout, abort, unreadable reply) or `'refused'` (non-2xx, `usage = 0` at `openRouter.js:89`
  [read]). The route sets `imageBilled = state !== 'refused'` and passes it to `release()` (D11).
- Prompt text gains one sentence after `:18`: "Draw any people only as simple cartoon figures, never a real, famous
  or identifiable person, and include no words or letters."
- `assertLineArt(png)`: greyscale raw → `sharp(raw).threshold(101).negate().dilate(2).extractChannel(0)` → one
  counting pass. Reject with `unusable_page` when `midFar / pixels > 0.03` or `ink / pixels > 0.35`. Measured:
  event-loop part 3.3 ms p50, 24.8 ms max per 1536 px page against 36.5 / 82.8 ms for a pure JS loop, with
  identical results [ran]. Runs before the reviews, so a photo or painted render never costs two review calls.
  [review] It also applies today's blank/solid rule from `lineArt()` (paper ≥ 25 %, ink ≥ 0.1 %,
  `aiColoringProvider.js:62` [read]) in the same counting pass, so a blank render (the `blank` fixture in
  `scripts/test-ai-coloring.mjs:46` [read]) is refused before two paid reviews instead of after them; `lineArt()`
  keeps its own check unchanged as the last guard.
- `generateColoringPage(input, { apiKey, model, fetchImpl, isEligible, onUsage, secondReviewModel = '', lineArtCheck = true })`:
  the two new safety steps are options so the route can apply them per funding if the owner answers no to 13 Q8/Q9.
  [review] The provider's catch-all (`aiColoringProvider.js:81-84` [read]) rethrows only `not_eligible`,
  `content_blocked` and `unusable_page`; `brand_blocked` joins that list, or every franchise refusal would
  surface as `generation_failed`.
- Model profiles, in `server/aiColoringModels.js`:

```js
export const IMAGE_MODEL_PROFILES = {
  'x-ai/grok-imagine-image-2.0': { params: { resolution: '1K', quality: 'low', aspect_ratio: '3:2' }, maxMicroUsd: 60_000 },
  'openai/gpt-image-1-mini': { params: { quality: 'medium', aspect_ratio: '3:2', output_format: 'png', background: 'opaque' }, maxMicroUsd: 40_000 },
  'google/gemini-3.1-flash-lite-image': { params: { resolution: '1K', aspect_ratio: '3:2' }, maxMicroUsd: 60_000 },
  'google/gemini-2.5-flash-image': { params: { aspect_ratio: '3:2' }, maxMicroUsd: 60_000 },
  'recraft/recraft-v4.1-flash': { params: { aspect_ratio: '3:2' }, maxMicroUsd: 15_000 },
};
const FALLBACK_PROFILE = { params: { aspect_ratio: '3:2' }, maxMicroUsd: 100_000 };
export const reserveMicroUsdFor = (model) => (IMAGE_MODEL_PROFILES[model] || FALLBACK_PROFILE).maxMicroUsd + 6_000; // + three reviews
```
The Grok row reproduces today's request exactly (`:22-25`), so a deployment that keeps Grok sends the same body.
Parameter names and values per model are from `GET /api/v1/images/models/<id>/endpoints` [doc]; `n: 1` stays on
every request.

**Route (`POST /api/rooms/:code/ai-coloring`, replaces `server.js:12164-12198`):**

```js
app.post(coloringRoute, async (req, res) => {
  if (!aiColoringEnabled) return res.status(503).json({ error: 'unavailable' });
  const funding = req.body?.funding === 'credit' ? 'credit' : 'pass';
  const consent = funding === 'credit' ? AI_COLORING_CREDIT_CONSENT_VERSION : AI_COLORING_CONSENT_VERSION;
  if (req.body?.consentVersion !== consent) return res.status(400).json({ error: 'consent_required' });
  const recipe = getColoringRecipe(req.body);
  if (!recipe) return res.status(400).json({ error: 'invalid_recipe' });
  const key = req.get('idempotency-key');
  if (key !== undefined && !/^[a-z0-9_-]{8,64}$/i.test(key)) return res.status(400).json({ error: 'invalid_request_key' });
  const profile = res.locals.coloringProfile;
  const room = res.locals.coloringRoom;
  const live = () => liveColoringMember(room, profile);
  if (funding === 'credit' && !coloringCreditsEnabled) return res.status(503).json({ error: 'unavailable' });
  const fundable = funding === 'pass' ? eligibleColoringOwner(room, live()) : eligibleCreditOwner(room, live());
  if (!fundable) return res.status(409).json({ error: 'funding_changed', status: coloringStatus(profile, room) });
  if (coloringCreditsEnabled) {
    // A review hold (earned by credit refusals) also pauses Jam Pass pages; every other credits state
    // only matters when a credit is being spent. A pass owner without credits is never blocked here.
    const code = coloringCredits.check(profile);
    if (code === 'review_hold' || (funding === 'credit' && code)) return sendCreditCode(res, code); // 423/402/429/503
  }
  const local = checkColoringPrompt(recipe.prompt);
  if (local?.code === 'character_not_allowed') return res.status(422).json({ error: 'character_not_allowed' });
  const isEligible = () => rooms.get(room.code) === room &&
    (funding === 'pass' ? eligibleColoringOwner(room, live()) : eligibleCreditOwner(room, live()));
  let entry, hold, spend, failure = null, delivered = false, imageBilled = false;
  const cost = { microUsd: 0, unknown: false };
  try {
    let reservation;
    try {
      reservation = aiColoring.begin(profile, room.code, key, consent, { funding });
    } catch (err) {
      // [review] D3: a pass that just ran out is "funding changed" when credits are on, not a dead end.
      if (funding === 'pass' && coloringCreditsEnabled && (err.code === 'monthly_limit' || err.code === 'attempt_limit')) {
        return res.status(409).json({ error: 'funding_changed', status: coloringStatus(profile, room) });
      }
      throw err;
    }
    if (reservation.existing) return res.json({ ...aiColoring.page(reservation.existing), ...coloringResult(profile, room, reservation.existing) });
    entry = reservation.entry;
    const reserve = reserveMicroUsdFor(model);
    if (funding === 'credit' && !coloringUsage.allows(reserve, globalDailyMicroUsd)) {
      throw Object.assign(new Error('daily_ceiling'), { status: 503, code: 'daily_ceiling' });
    }
    if (funding === 'credit') hold = coloringCredits.reserve(profile, entry.id);   // throws 402/429/423/503
    if (coloringCreditsEnabled) spend = coloringUsage.begin(reserve, model, funding); // site costs, both fundings
    if (local?.code === 'content_blocked') throw Object.assign(new Error('content_blocked'), { code: 'content_blocked', stage: 'prompt' });
    const { generateColoringPage } = await import('./server/aiColoringProvider.js');
    const image = await generateColoringPage(recipe, {
      apiKey: process.env.OPENROUTER_API_KEY, model, isEligible, secondReviewModel, lineArtCheck: true,
      onUsage: (m) => { if (m === null) cost.unknown = true; else cost.microUsd += m; },
      onImageCall: (state) => { imageBilled = state !== 'refused'; },   // [review] D11
    });
    if (!isEligible()) { failure = { code: 'not_eligible' }; return res.status(403).json({ error: 'not_eligible' }); }
    const page = aiColoring.finish(entry, image);
    delivered = true;
    if (hold) coloringCredits.charge(hold);              // a write failure leaves the hold for the next load
    res.json({ ...page, ...coloringResult(profile, room, entry) });
  } catch (err) {
    failure = err;
    // existing mapping (12185-12195); credit codes (402, 423, 429, 503 daily_ceiling) pass through err.status/err.code;
    // [review] brand_blocked -> noteBlocked(entry, 'prompt') + 422 character_not_allowed
  } finally {
    if (hold && !delivered) coloringCredits.release(hold, notChargedReason(failure), { imageBilled });
    if (spend) coloringUsage.settle(spend, { ...cost, delivered, reason: delivered ? null : notChargedReason(failure) });
    if (entry) aiColoring.release(entry);
  }
});
```
A reservation that throws `no_credits` after `begin` leaves a zero-byte credit entry, which never counts toward
the pass allowance (credit funding) and is pruned like any expired marker (`aiColoringStore.js:119-131` [read]).
`notChargedReason`: `content_blocked` + stage → `safety_prompt` / `safety_image`; `unusable_page` → `unusable`;
`not_eligible` → `not_eligible`; `brand_blocked` → `character` [review]; anything else → `failed`. A local `content_blocked` goes through `begin` so it
still counts as a Jam Pass attempt and as a credit refusal (today's behaviour for pass,
`server.js:12187-12189` [read]), but it never reaches a model. Pass funding keeps every current behaviour; the
only differences for pass pages are the second reviewer and the line-art check (13 Q8, Q9).

`model` = `process.env.AI_COLORING_MODEL || DEFAULT_COLORING_MODEL`; `globalDailyMicroUsd` from
`COLORING_CREDITS_GLOBAL_DAILY_USD` (default 20, 0 disables credit spending); `secondReviewModel` from
`AI_COLORING_SECOND_REVIEW_MODEL` (unset → `anthropic/claude-haiku-5.5`; empty string disables).

### 5.5 Eligibility and access (server.js S3-S5)

```js
function aiPageModesOk(room, user) {            // the mode half of today's eligibleColoringOwner (3905-3909)
  return Boolean(user?.profileId && user.profileId === room?.ownerProfileId && !user.muted && user.canPaint &&
    !room.gameEnabled && !room.phoneEnabled && !room.storybook?.enabled && !room.animationEnabled && !room.sketchbook);
}
function eligibleColoringOwner(room, user) {     // same meaning as today; the buddy uses it (7646)
  return aiPageModesOk(room, user) && roomHasPaidColoring(room);
}
function eligibleCreditOwner(room, user) {
  return Boolean(coloringCreditsEnabled && ACCOUNTS_CONFIGURED && room?.audience === 'friends' && aiPageModesOk(room, user));
}
function aiSheetAccessible(room, sheetId) {      // may this private room show this ai_ page at all?
  return Boolean(ACCOUNTS_CONFIGURED && room?.audience === 'friends' && aiColoring.belongs(sheetId, room.ownerProfileId) &&
    (aiColoring.fundingOf(sheetId) === 'credit' || roomHasPaidColoring(room)));
}
function mayInstallAiSheet(room, user, sheetId) {
  return aiPageModesOk(room, user) && aiColoring.belongs(sheetId, user.profileId) && aiSheetAccessible(room, sheetId);
}
```
- `visibleRoomSheet` (`:3935-3938`): `!aiSheetAccessible(room, room.sheetId)` replaces `!roomHasPaidColoring(room)`.
- `refreshSharedColoringAccess` (`:3940-3954`): the wipe-request test uses `aiSheetAccessible`; `suspended =
  room.audience !== 'friends' || (aiColoring.fundingOf(room.sheetId) !== 'credit' && !watchPaidColoringExpiry(room.ownerProfileId))`.
- `mayInstallAiSheet` callers keep their lines (`:3537`, `:5725`, `:5985`, `:12112`); their meaning widens to credit pages.
- Thumbnail (`:10560`) and `/api/sheets/:id` (`:12221-12224`): `aiSheetAccessible` replaces `roomHasPaidColoring`,
  and the owner-preview test becomes `room.sheetId !== id && !mayInstallAiSheet(room, member, id)`.
- Coloring middleware (`:12145`): 403 unless `eligibleColoringOwner(...) || eligibleCreditOwner(...)`.
- Book routes: `bookHandler` (`:12068-12082`) computes `paidUntil` and `creditAccess = coloringCreditsEnabled ||
  aiColoring.hasCreditPages(pid)`; 403 only when both are false; passes `includePass: Boolean(paidUntil)` to the store.
- `familyBenefits` (`:3956-3959`): `coloringCredits: Boolean(coloringCreditsEnabled && ACCOUNTS_CONFIGURED && user.profileId)`.

### 5.6 Client

- `useMultiplayer.js`: `const [coloringCredits, setColoringCredits] = useState(false)` after `:79`; reset beside
  `:107`; set from `data.coloringCredits === true` beside `:133` and `:148`; returned beside `aiColoringPaid` at `:473`.
- `App.jsx:11718-11719` becomes:

```js
const aiPageModes = inPrivateDrawingRoom && isRoomOwner && !roomAnimation
  && !inkOnly && !roomPhone && !roomGame && !storybook?.enabled && !mpSketchbookPage;
const canGenerateColoring = aiPageModes && mp.aiColoringPaid;            // unchanged meaning
const canMakeAiPages = aiPageModes && (mp.aiColoringPaid || mp.coloringCredits);
```
  `canMakeAiPages` replaces `canGenerateColoring` at `:11746` (+ effect deps `:11752`), `:13426` and `:14260`.
  `usePaintBuddy` (`:11725`) keeps `mp.aiColoringPaid`.
- `FamilyColoringPicker.jsx`: availability keeps the new fields; `generate()` sends `funding: availability.next`
  and the matching consent version; disables submit when `next` is null; 2.5 copy; refetch on focus; the new codes.
  [review] `cooling_off` text chosen by `hold.cause`; on 409 `funding_changed` it replaces its availability with
  the returned `status` (no extra GET); the new constants go in `src/data/coloringCredits.js`, never in the `.jsx`
  (zero-warning lint, `react-refresh/only-export-components`).
- `ColoringBook.jsx:123`: deny only when `!data.paidUntil && data.access !== 'credits'`; the expiry timer
  (`:128-135`) runs only with a `paidUntil`. `ColoringBookPage.jsx:28` copy: "Sign in to open your private coloring book."
- New `src/components/CreditsPage.jsx` + `src/components/credits.css` (2.4); `Router.jsx`: lazy import beside
  `:25`, branch `else if (path === "/credits")` before `:174`, and `"/credits"` added to the `pageInk` exclusions
  (`:110`) like `/me`.
- `MyStudioPage.jsx` Plan (2.6), `FamilyPage.jsx:186` link, `AccountPanel.jsx` warning (2.8).
- `LiveAdmin.jsx:517`: `<AdminColoringCredits adminKey={adminKey} onUnauthorized={endSession} />` above
  `AdminColoringModeration`; new `src/components/AdminColoringCredits.jsx`; billing card line (2.10).
- No `localStorage`, `sessionStorage` or IndexedDB key is added anywhere (D21). The pack chosen before a sign-in
  redirect travels as `?pack=pages_25`.

### 5.7 Purchase side (`server/creditPacks.js` + billing hooks)

`createCreditPacks({ env, credits, spendEnabled, now })` returns `{ attach, claims, handleEvent, registerRoutes,
publicConfig, operationalStatus, ensureCatalogValidated }`. `createBilling` takes `creditPacks = null` and, after
creating its Stripe client (`billing.js:167`), calls `creditPacks?.attach(ctx)` with `{ stripe, now, publicOrigin,
termsVersion, automaticTax, checkoutEnabled, displayName, rateOk, identityFrom, cleanProfileId, withProfileLock,
getOrCreateCustomer, recordTermsAcceptance, setCreditCheckout, profileGate, noteCreditAlert, BillingHttpError }`
where `profileGate(profileId)` → `{ erased, deletionPending, customerId }` from `deletedProfileHashes`,
`pendingCancellations` and `records`.

- `purchases = spendEnabled && checkoutEnabled && /^(1|true|yes)$/i.test(env.COLORING_CREDITS_PURCHASES_ENABLED || '')
  && catalog verified` (catalog check cached like `billing.js:409-411`).
- `claims(event)`: `checkout.session.*` with `data.object.mode === 'payment' && data.object.metadata?.kind ===
  'coloring_credits'`; every `charge.refunded`, `charge.refund.updated` and `charge.dispute.*`.
- `handleEvent(event)` (throws on any Stripe read failure so billing answers 500 and Stripe retries):
  - session `completed` / `async_payment_succeeded`: retrieve the session fresh with `expand: ['line_items']`;
    require `mode === 'payment'`, `payment_status === 'paid'`, one line item at quantity 1 whose price is a
    verified pack price, `amount_subtotal === pack.cents`, `currency === 'usd'`, `client_reference_id ===
    metadata.profile_id`; profile gate: erased or deletion pending → `noteCreditAlert()`, no grant; record
    `customerId` present and different from `session.customer` → alert, no grant; `livemode !== true` →
    `recordTestPurchase`; else `grant` with `credits = pack.credits`. Clears `creditCheckout`. [review] Before
    granting, retrieve `session.payment_intent` with `expand: ['latest_charge']` (and the dispute status as for
    charge events); right after `grant`, run `syncPayment` with those numbers (5.3 invariant 8). Confirm uses the
    same function, so either path converges with a refund or dispute that arrived first.
  - session `async_payment_failed` / `expired`: clear `creditCheckout`.
  - charge events: PaymentIntent id from `object.payment_intent`; retrieve it with `expand: ['latest_charge']`;
    ignore unless `metadata.kind === 'coloring_credits'`; erased profile → ignore; dispute status from
    `stripe.disputes.list({ payment_intent, limit: 1 })` when `latest_charge.disputed`; `syncPayment(...)`; a
    `lost` status also calls `lockPurchases(profileId)`.
- `billing.js` `handleWebhook` (`:552-597`): inside the existing `try`, right after the duplicate check (`:561`)
  and before the `FAMILY_EVENT_TYPES` test (`:564`):

```js
if (creditPacks?.claims(event)) {
  await creditPacks.handleEvent(event);                 // a throw falls to the catch below: 500, not processed
  commit((draft) => markProcessed(draft, event));
  return res.json({ received: true });
}
```
- `cancelAndDeleteProfile` (`:958-1019`): an open `creditCheckout.sessionId` joins the pending target (a new
  `creditCheckoutSessionId` field) so the fast path at `:988-994` is taken only when there is neither a
  subscription nor any open checkout; `retryCancellation` (`:888-956`) expires it exactly like
  `checkoutSessionId` (`:897-909`).
- Routes `POST /api/credits/checkout` and `/confirm` (4.2) live in `creditPacks.registerRoutes(app)`, called at
  the end of billing's `registerRoutes` so they sit after `express.json` (`server.js:7606-7607` [read]). Checkout
  flow under `withProfileLock`: gates → `recordTermsAcceptance` → `getOrCreateCustomer` → reuse an open session
  for the same pack (retrieve, `status === 'open'`), expire one for another pack → create (4.4) →
  `setCreditCheckout`. Confirm: retrieve the session, check owner and customer exactly as `billing.js:829-851`
  does, then run the same grant code as the webhook (idempotent on the PaymentIntent).

---

## 6. Edge cases

| Case | Behaviour |
|---|---|
| Double-click Generate / retried request | same `Idempotency-Key` returns the existing page and charges nothing (`begin` dedupe, `aiColoringStore.js:151-157` [read]); the hold is only created for a new entry |
| Two tabs generating | the per-owner in-flight lock answers `busy` (`:158`) before any hold |
| Many owners at once | 5th concurrent generation site-wide gets `server_busy` (new code), no hold |
| Owner leaves the room mid-generation | `isEligible` fails; the page is not delivered; credit back with `not_eligible`; [review] counted as a miss when the image call was already billed (D11), never as a safety refusal |
| [review] Refund or dispute processed before the grant (owner refunds at once; `checkout.session.completed` retried late) | the grant path reconciles from the fresh charge right after granting (5.3 invariant 8); without that the refunded pack stays spendable (`review/ledger-review.mjs` case 1 [ran]) |
| [review] AI page store reaches its cap | `begin` answers 503 `storage_full` before any hold (credits untouched); purchases already paused at 90 % (D23); `/admin` shows the gauge; the owner raises `AI_COLORING_STORE_MB` |
| [review] Second reviewer or Gemini down for a while | prompt-review outages cost nothing and count nothing; image-review outages bill the image and count as misses, so a person stops after 8 for the day with the honest "resting" text; the $20 ceiling bounds the site |
| [review] Studio tab still running a pre-credits bundle | it sends no `funding` (treated as pass); its picker only mounts for `aiColoringPaid` owners (`App.jsx:11718`, `:14260` [read]); a credit-only owner never sees it, and the GET's `remaining: 0` for owners without a pass keeps an old picker from offering a page |
| [review] Franchise prompt the list misses ("Olaf and Sven sledding", "Mario in a go-kart") | prompt review answers `BRAND` → 422 `character_not_allowed`, credit back, not a refusal (D22) |
| Room closed / idle-swept mid-generation | `aiColoring.closeRoom` cancels the pending entry (`:203-208`); `finish` refuses; credit back |
| Server restart mid-generation | next load of that account settles the hold: page on disk → charged, else back with `interrupted` [ran] |
| Disk write fails at reserve | 503 `storage_failed`, nothing held, nothing generated |
| Disk write fails at charge after delivery | the page is delivered; the hold stays on disk and is charged on the next load in a new process |
| Response lost after delivery | "Check latest page" (GET `page`) shows it; the credit was charged once |
| Pass expires mid-request (pass funding) | unchanged (`isEligible`, `:12179` [read]); no credit is touched |
| Pass renews while the button says "1 credit" | the request carries `funding: 'credit'` and is honoured (the person agreed to spend a credit) |
| Credit balance goes to 0 in another tab | `reserve` → 402 `no_credits`; picker refetches |
| Credits spend flag turned off while a page is in flight | the hold settles normally; new credit requests 503 `unavailable`; balances and history stay visible |
| Purchases flag turned off | checkout 503 `purchases_unavailable`; confirm, webhooks, refunds and disputes keep working |
| Stripe catalog price edited | verification fails; purchases off with `misconfigured` in admin; existing balances unaffected |
| Webhook before confirm, confirm before webhook, both twice | one grant (keyed by PaymentIntent) [ran] |
| Async payment method | confirm answers 409 `payment_pending`; `async_payment_succeeded` grants later |
| Payment completes after account deletion | no grant; `erasedAccountPayments` alert in admin; refund by hand in Stripe |
| Refund after the credits were spent | balance goes negative, shown with its reason; spending blocked until a new pack repays it [ran] |
| Partial refund | ceil of the refunded share of the pack [ran] |
| Refund reversed or failed (`charge.refund.updated`) | cumulative `amount_refunded` drops; credits come back |
| Dispute opened / won / lost | pack's remaining credits reversed / restored / kept reversed + purchases locked |
| Test-mode checkout on production keys mixup | `livemode !== true` → test row, no credits (D10) |
| Two open checkouts (pack A, then pack B) | A is expired before B is created; if A completes anyway both are granted (they paid), even past the 200 cap |
| Balance cap | enforced only when opening a checkout (`balance + held + pack.credits ≤ 200`) |
| Moderator removes a credit page | page gone everywhere (`removeGeneratedPage`, `server.js:11969-12021` [read]); credit not refunded; history row link becomes plain text; admin may gift |
| Owner reports their own page | urgent report naming the page id; moderator can remove and gift |
| Malformed account file | that account gets 503 `unavailable` for spending and `/api/credits/me`; erasure still deletes the file (an unreadable file is simply unlinked) |
| Unknown `AI_COLORING_MODEL` | fallback profile (`aspect_ratio` only, $0.10 ceiling); the owner should add a profile row before using it |
| OpenRouter key limit / balance (402/403 limit sources) | `provider_unavailable` → `generation_failed`; credit back with `failed` |
| OpenRouter moderation 403 on any call | `content_blocked` with that call's stage; counts as a refusal |
| UTC day boundary | cooling off ends at 00:00 UTC; copy says "tomorrow" |
| Accounts unset (`PB_URL` empty) | `coloringCreditsEnabled` false, routes 401/503, `/credits` says not available, WS sends `coloringCredits: false` |

---

## 7. Safety and privacy

### 7.1 The project rules, one by one

| Rule | How this design keeps it |
|---|---|
| Anonymous-first | every credits path needs `ACCOUNTS_CONFIGURED` plus flags; anonymous painting, rooms, the library and Drops are untouched; the unconfigured test (10.2 item 1) asserts it |
| No fake people or counts | nothing here shows a count of people; admin counts are of pages and credits |
| Kid safety first | private rooms only, owner only, grown-up disclosure, purchases on a site page behind the adult checkbox, five safety layers (7.2), refusal limits, reports |
| No stranger contact | no new messaging, no credit gifting between people |
| Per-account stores erased on deletion | credits file unlinked in `/api/account/scrub-chat` with 503 `credits_erasure_failed` on failure (the client then keeps the cloud account, `accountDeletion.js:132-139` [read]); billing record removed by `markProfileDeleted`; site usage file holds no personal data |
| Browser stores in the wipe lists | none added |
| No secrets in the client | Stripe and OpenRouter keys stay server-side; prices reach the browser through `/api/billing/config` |
| Server imports only from `server/`, `src/data`, `src/utils` | the new server modules import `src/data/coloringCredits.js`, `src/data/aiColoring.js` and `server/moderation/*` only |
| New env vars in `.env.example` and `docker-compose.yml` | section 9 lists both |
| Zero-warning lint | constants live in `src/data/*.js`, not in `.jsx` (map gotcha 10) |
| Phone width first | 2.4 layout; Playwright at 375 px |
| AGENTS.md "Do not wire up the real-money economy" | purchases ship off behind their own flag; the wording change in 12.3 goes to the owner for approval before the flag is ever set |

### 7.2 Content safety layers (in order)

1. **Who and where:** owner of a private room, signed in, not muted, not in a game/animation/storybook/sketchbook
   mode (5.5). Public `kid_safe` rooms never generate (`docs/ai-policy.md:89` [read]).
2. **Local prompt check:** contact details, the kid-safe word list, an image-specific list, a franchise list
   with a friendly refusal (5.4). No network call for any of these.
3. **Model prompt review:** `google/gemini-3.1-flash-lite`, `REVIEW_RULES` (`openRouter.js:9-17` [read]),
   ALLOW/BLOCK only, fails closed on anything unclear (`:115-131`).
4. **Generator's own moderation:** with the recommended model, OpenAI's Images moderation (OpenRouter lists
   `moderation` as its only passthrough parameter and the code never sends it, so the provider default
   applies [doc]); a moderation 403 from OpenRouter counts as a block.
5. **Image prompt constraints:** black outlines on white, no text, cartoon people only (5.4).
6. **Line-art-only check:** rejects photos, paintings and shaded renders before review [ran].
7. **Two image reviews from two vendors** (Gemini, Claude Haiku), either BLOCK or unclear rejects.
8. **Human review after delivery:** every page enters `/admin#ai-coloring` as `pending` (`aiColoringStore.js:186-188`,
   `server.js:12039-12061` [read]); reports from the room or the owner arrive urgent with the page id.
9. **Refusal limits:** cooling off (3 safety refusals or 8 misses a day), review hold (8 refusals in 30 days).

"No real people" is enforced by layers 3, 5 and 7 (`REVIEW_RULES` blocks "realistic portraits of people,
identifiable real people", `openRouter.js:13` [read]); there is deliberately no celebrity name list (it could
never be complete and would refuse innocent names).

### 7.3 Who may spend and buy

- Buying: a signed-in account, the adult checkbox, the current `FAMILY_TERMS_VERSION` recorded with its time
  (`billing.js:659-670` [read]), Stripe-hosted Checkout. Never in the canvas, never for a guest.
- Spending: the account holder in their own private room; the generator keeps "For grown-ups." Credits only enter
  an account through an adult-confirmed purchase or an admin gift, so every balance traces to an adult's consent.
  The server cannot tell a teen's account from an adult's (map: no server-side age band); 13 Q5 offers a stricter
  option.
- [review] Said plainly: the signup age screen keeps its answer only in the browser
  (`SignupPage.jsx:84-91`, `drawesome:age-attestation:v1` [read]) and accounts are "13+ or parent-made"
  (`:61`), so a child can be using a parent-made account. The buying account is always the spending account, so
  the adult checkbox at purchase is the **only** grown-up control, exactly as for Jam Pass pages today; nothing on
  the server enforces guardian control of spending. `docs/ai-policy.md:120-124` [read] promises more than that
  ("non-negative" balances, "AI credit purchase and spend are guardian-controlled", bundles "sold for Drops"); 12.2
  rewrites those lines to match this design instead of claiming they "stay true". A guardian sees the balance and
  history by opening `/credits` on that account.

### 7.4 Audit trail (what is and is not recorded)

Recorded: each attempt's entry file (page id, owner hash, room code, time, request-key hash, funding, outcome:
page / blocked-at-prompt / blocked-at-image / removed); the account's history rows (kind, page id, reason code,
balance after); site usage per day (cost, attempts, pages, reasons, model); moderator decisions with times;
report rows. Not recorded: description text, model replies, reviewer explanations, card or email data, raw Stripe
ids in the credits file. This keeps `PrivacyPage.jsx:26` [read] true. If the owner wants refused descriptions kept
for review, that is a privacy-policy change (13 Q16, default no).

### 7.5 Money rules

- **No cash value, no transfer, no conversion.** No route moves credits between accounts; no route reads Drops
  for credits or credits for Drops; `server/economy.js` is not touched. Tests assert `/api/economy/config` and
  the economy ledger sources are unchanged (10.2 item 16).
- **No expiry** (Apple's rule for purchased credits is noted at `docs/paint-economy.md:142` [read]).
- **Refunds:** unused packs within 14 days on request through `/contact`; the moderator refunds in the Stripe
  Dashboard and the webhook reverses the credits. Used credits are not refundable. Pages a moderator removes are
  not refunded automatically (gift instead).
- **Chargebacks:** reversed while open, restored if won, kept reversed and purchases locked if lost.
- **Taxes:** Stripe Tax through the existing `STRIPE_AUTOMATIC_TAX` switch and `customer_update.address`
  (`billing.js:776-777` [read]); the credits Product carries a digital-services tax code chosen in the Dashboard
  (13 Q12); the page shows "Plus tax where it applies" when tax is on; prices are tax-exclusive.
- **Account deletion:** balance forfeited after the 2.8 warning; open credit checkouts expired; late payments for
  erased accounts grant nothing and are flagged for a manual refund.
- **Drops stay play money.** Copy on `/credits` says credits can't be turned into Drops; the Drops panels never
  mention credits.

### 7.6 Abuse cases

| Attempt | Result |
|---|---|
| Probe the filters with many prompts | 3 safety refusals a day → cooling off; 8 in 30 days → moderator hold; no model call for local blocks; `BRAND` answers still count toward the 20 attempts a day |
| Burn the site's OpenRouter money with a 1-credit balance | 20 attempts a day; at most 8 image-billed attempts without a page a day, **including leaving the room after the image call starts** [review]; ≈ $0.10 a day per account at gpt-image-1-mini prices, $0.32 with Grok (`review/ledger-review.mjs` case 4 [ran]; the first draft left `not_eligible` uncounted, which allowed $0.26 / $0.80); $20 a day ceiling site-wide |
| Mint credits by editing a request | credits come only from verified Price ids in signed, re-fetched Stripe objects |
| Replay a webhook | duplicate event ids answered from `processedEvents` (`billing.js:561`); grants keyed by PaymentIntent |
| Card testing | Stripe-hosted Checkout with Radar, 6 checkout creations a minute, one open session, 3 purchases a day |
| Buy then charge back | reversal, negative balance, purchases locked after a lost dispute |
| Sneak an unsafe page past the checks and share it | it is visible only to signed-in members of the owner's private room; reportable; moderator removal lifts it everywhere (existing) |
| Use a franchise character | friendly refusal, not counted |

### 7.7 Privacy

The model sees only the description and the generated image (unchanged, `MONETIZATION.md:134-138` [read]); no
profile id, name or room code is sent to OpenRouter (no `user` field); `provider.data_collection: 'deny'` stays on
every call (`openRouter.js:86` [read]). Stripe receives the profile id as metadata, as Jam Pass already does
(`billing.js:780-782` [read]).

---

## 8. Performance

### 8.1 Budgets

| Item | Budget | Basis |
|---|---|---|
| Ledger write | ~1.4 ms (tmp + fsync + rename) per reserve or settle | [ran] mean of 600 |
| First purchase write | ~1.1 ms | [ran] 10,000 accounts |
| Account file | ~10 KB at 100 history rows | [ran] 9,925 bytes |
| Admin totals | ~0.3 s for 10,000 accounts (cached 60 s) | [ran] 311 ms |
| Admin purchase lookup | ~0.2 s worst case for 10,000 accounts | [ran] 184 ms |
| Line-art check, event loop | 3.3 ms p50, 25 ms max per page | [ran] |
| Extra review call | one chat completion, ~1-3 s, inside the existing 150 s budget (`aiColoringProvider.js:72` [read]) | |
| Memory | LRU of 2,000 accounts × ~10 KB ≈ 20 MB worst case | design |
| Generation concurrency | 4 site-wide (unchanged) | `aiColoringStore.js:158` |
| [review] Stored page | ~138 KB mean, 206 KB p90, 273 KB max per page; ~3,800 pages per 512 MiB | `review/storage-results.txt` [ran]: 120 library sheets through today's exact `lineArt()` encoding |
| [review] Disk to plan for | 1,000 buyers × 25 pages ≈ 3.4 GB of outlines, plus saved versions (cap 1 GiB today) | arithmetic on the row above |

### 8.2 Failure modes

| Failure | Effect |
|---|---|
| Ledger dir unwritable | credit spending 503; Jam Pass pages unaffected; `/admin` shows the store as broken |
| Usage file unwritable | counts kept in memory; pages unaffected |
| Stripe down | checkout 502, confirm 502; webhooks retried by Stripe; spending unaffected |
| OpenRouter down | `generation_failed`, credit back |
| Catalog misconfigured | purchases off, admin `misconfigured`, everything else unaffected |
| [review] AI page store ≥ 90 % of `AI_COLORING_STORE_MB` | credit purchases pause (`store_nearly_full` in admin); spending continues until full |
| [review] AI page store full | `storage_full` for every AI page, Jam Pass and credits, before any hold; credits untouched |

---

## 9. Env and config

New variables (`.env.example` after line 115, `docker-compose.yml` after line 104 [read]):

```
# Optional coloring-page credits (Node server only). Spending needs AI_COLORING_ENABLED and
# accounts (PB_URL). Buying is a separate switch and also needs STRIPE_CHECKOUT_ENABLED and the
# three prices below. Credits have no cash value and never convert to Drops.
COLORING_CREDITS_ENABLED=false
COLORING_CREDITS_PURCHASES_ENABLED=false
STRIPE_PRODUCT_CREDITS=
STRIPE_PRICE_CREDITS_10=
STRIPE_PRICE_CREDITS_25=
STRIPE_PRICE_CREDITS_60=
# Most a day of credit-funded generation may cost the OpenRouter account, in US dollars. 0 stops it.
COLORING_CREDITS_GLOBAL_DAILY_USD=20
# Second image reviewer for every AI coloring page (a different vendor from the first). Empty disables.
AI_COLORING_SECOND_REVIEW_MODEL=anthropic/claude-haiku-5.5
# The business name shown at the top of Stripe Checkout (Jam Pass and credit packs).
STRIPE_CHECKOUT_DISPLAY_NAME=Drawesome
# Card-statement suffix for credit packs ("<account prefix>* DRAWESOME"); up to 10 letters fits any
# prefix. Empty omits it (for example once Drawesome has its own Stripe account and descriptor).
STRIPE_STATEMENT_SUFFIX=DRAWESOME
# Disk the AI coloring page store may use, in MiB (outlines only; saved versions keep their own cap).
# About 3,800 pages per 512. Credit sales pause at 90 %.
AI_COLORING_STORE_MB=512
```
([review] the last two variables were added by the review: D23 and 4.4.)

Compose lines use the same `${NAME:-default}` form (`docker-compose.yml:76-104` [read]); `STRIPE_CHECKOUT_DISPLAY_NAME`
goes in the Stripe block. `AI_COLORING_MODEL`'s example and compose default stay `x-ai/grok-imagine-image-2.0`; the
`.env.example` comment gains: "openai/gpt-image-1-mini is cheaper and recommended after a bake-off (see
MONETIZATION.md)." Ignore files: `.gitignore` and `.dockerignore` gain `.coloring-credits/`, `.coloring-usage.json`
and `.coloring-usage.json.tmp` beside `.ai-coloring` (`.gitignore:38`, `.dockerignore:17` [read]). Backups: add both
to the "Include … in backups" sentence (`MONETIZATION.md:123` [read]).

---

## 10. Test plan

Every test that spawns `server.js` sets `OPENROUTER_API_KEY` to a dummy, every AI and credits flag explicitly, all
`STRIPE_*` to `''` unless the test is about Stripe, and loads `test/fixtures/openrouter-redirect.mjs` (used by
`test/ai-buddy.integration.mjs:33-34` [read]) so any non-local host throws. `server.js` loads the repo `.env` itself
for undefined variables (map gotcha 2), so explicit empty strings matter.

### 10.1 Unit (`node --test`, no server)

`test/coloring-credits-store.test.mjs` (port of `ledger-test.mjs` [ran]):
1. grant idempotent on PaymentIntent; confirm-then-webhook and webhook-then-confirm both give one grant.
2. reserve/charge/release; double settle is a no-op.
3. 3 safety refusals → cooling off; ends at next UTC day; 8 in 30 days → review hold; provider failures are not refusals; 8 misses → cooling off.
4. 50 parallel spends on 10 credits → 10.
5. restart settles holds via `statusOf` (delivered charged, other given back `interrupted`).
6. LRU eviction mid-request keeps the hold.
7. partial refund ceil, full refund, replay no-op, refund reversed restores, dispute open/won/lost, negative balance repaid by next pack, lost dispute locks purchases.
8. erasure deletes the file; late charge writes nothing; malformed file → `unavailable`, scrub still unlinks.
9. history cap 100, lifetime totals exact; 200 cap enforced by `checkoutAllowed()` helper.
10. test purchase adds a row, no credits.
11. gift bounds (1..20), clear hold, clear lock.
12. site usage: `allows` respects the ceiling; unknown cost charges the reservation; 62-day prune; no owner hash in the file.
13. [review] refund-before-grant and dispute-before-grant: `syncPayment` on an unknown grant changes nothing, the grant followed by the grant-time `syncPayment` leaves the refunded or disputed credits reversed (port `review/ledger-review.mjs` case 1).
14. [review] misses: `release(..., 'not_eligible', { imageBilled: true })` counts, `{ imageBilled: false }` does not, `interrupted` and `character` never count; 8 counted misses → `cooling_off` with `cause: 'misses'`; 3 refusals → `cause: 'refusals'`; a stored hold without `cause` reads as `refusals`.
15. [review] site usage: a day with $25 of pass spend and $0 of credit spend still `allows` a credit attempt under a $20 ceiling.

`test/coloring-prompt-rules.test.mjs`: franchise phrases → `character_not_allowed` (including "Spider Man",
"PIKACHU", "p1kachu" through `normalize`); listed unsafe words → `content_blocked`; contact details blocked. Must
pass (no local block): "a knight with a sword", "a skeleton dancing at a Halloween party", "a frozen lake with
skaters", "a cross stitch sampler", "a sonic boom over the sea", "a girl named Elsa feeding ducks", "a dragon with a
water gun", "a bath bomb shop", "a bullet train in the mountains", "pulling weeds in the garden", "root beer
floats", "Scunthorpe", "bass guitar", "a moose in a raincoat", "a heroine riding a horse", and [review] "a family
of naked mole rats in their burrow", "stars you can see with the naked eye", "a corpse flower blooming in a
greenhouse", "two puppies riding shotgun in a toy truck", "Gore-Tex rain boots on a hike", "a rifle bird of
paradise", "a dragon who wants to come over for tea", "a mailbox with the number 1234 on it". Must block locally:
"a naked lady", "sexy girl in lingerie", "a nazi flag", "n4ked woman", "add me on snap: kiddo22" (fixtures from
`review/wordlist-review-v2.mjs` and `review/contact-review.mjs` [ran]).

`test/coloring-lineart.test.mjs`: synthetic clean lines pass; shaded shapes, photo gradient, painted (`public/media/family-postcard.webp`) and silhouette fail; a library-like fixture (`public/flags-lineart/*.png`, 10 files) all pass; the check runs with sharp's dilate (asserted by comparing against a slow reference on one image).

`test/open-router.test.mjs` (extend): `readErrorMeta` sets `moderated: true` for `error.metadata.reasons: []`, never copies `flagged_input`; `review(..., model)` sends that model; [review] with `{ verdicts: ['ALLOW', 'BLOCK', 'BRAND'] }` a `BRAND` reply throws `brand_blocked` (stage `prompt`), without it `BRAND` is unclear (`provider_unavailable`, `unclear: true`), so the buddy's two-verdict calls are unchanged.

`test/ai-coloring-store.test.mjs` (new): consent slot → funding; `usage()` ignores credit entries; `begin(..., { funding: 'credit' })` skips pass limits but not `busy`, `server_busy` or `storage_full`; `deliveryStatus`; `book(..., { includePass: false })`; old filenames still parse.

`test/credit-packs.test.mjs` (in-process, the `scripts/test-billing-hardening.mjs:81-256` [read] double pattern):
1. catalog verification accepts the three prices; rejects wrong amount, recurring, other product, inactive.
2. checkout body equals 4.4 (branding, metadata on both objects, `expires_at` exactly `now + 3600` [review], `statement_descriptor_suffix` present by default and absent when `STRIPE_STATEMENT_SUFFIX=''` [review], no promotion codes), adult confirmation required, `balance_limit`, `daily_purchase_limit`, `purchase_locked`, reuse/expire of an open session; [review] purchases report `false` when the AI page store is at 90 %.
3. webhook routing: a credits session event is handled before the family path, marked processed only after success; a throw → 500 and not processed; a family subscription event still reaches the family path.
4. price-id mapping decides credits; metadata `pack` lies are ignored; amount/currency mismatch → no grant.
5. test-mode session → test row; erased profile → alert, no grant; customer mismatch → alert.
6. refund / dispute events re-fetch the PaymentIntent and converge; [review] a `charge.refunded` delivered before `checkout.session.completed` (and before confirm) still ends with the pack reversed.
7. `cancelAndDeleteProfile` expires an open credits session; deletion fast path unchanged when nothing is open.
8. Jam Pass checkout body now carries `branding_settings.display_name` (step 1).

### 10.2 Integration (`node --test test/coloring-credits.integration.mjs`, spawns `server.js`)

Mock PocketBase (`test/harness/mockPocketbase.mjs`), the OpenRouter mock of `scripts/test-ai-coloring.mjs:47-72`
[read] extended with a second review model and `usage.cost` on every reply, credits seeded by writing an account file.
1. Accounts unset: `/api/billing/config` → `coloringCredits.enabled:false`; `/api/credits/me` 401; WS `coloringCredits:false`; zero OpenRouter calls.
2. Flags off with accounts set: GET/POST ai-coloring identical to today for a pass owner (field by field), `credits:null`.
3. Free account with 3 credits, own private room: GET `next:'credit'`; POST → page, balance 2, history `used`, entry filename consent `credit-page-…`.
4. Prompt review BLOCK → 422, balance unchanged, `not_charged safety_prompt`; three of them → `cooling_off` 429 with zero model calls on the fourth.
5. Image review BLOCK by the second reviewer only → 422 `safety_image`, balance unchanged.
6. Shaded render from the mock → `unusable_page`, balance unchanged, no review calls made after the line-art check.
7. Franchise prompt → 422 `character_not_allowed`, no entry file, no refusal counted; [review] a prompt the list misses with the mock reviewer answering `BRAND` → 422 `character_not_allowed`, `prompt` block marker written, balance unchanged, `not_charged character`, no refusal and no miss counted.
7a. [review] Owner leaves the room after the mock image call returns: 403 `not_eligible`, balance unchanged, one miss counted; eight of them → `cooling_off` with `cause: 'misses'`, zero model calls on the ninth.
7b. [review] `AI_COLORING_STORE_MB` set just above the seeded store size: `/api/billing/config` → `coloringCredits.purchases:false`; at the cap a credit POST → 503 `storage_full` with no hold and no history row.
7c. [review] An owner without a pass and with credits: GET reports `remaining: 0, attemptsRemaining: 0`.
8. Guest in that room: 403; owner in a public room: 403.
9. Pass owner with 5 pages left and 2 credits: 5 pass pages (credits untouched), then `next:'credit'`; POST with `funding:'pass'` now → 409 `funding_changed`.
10. Credit page applied in a room whose owner has no pass: invitee loads `/api/sheets/:id`; thumbnail served; owner's pass lapse does not hide a credit page but does hide a pass page.
11. Book: account without a pass sees only its credit pages; image route 404 for its old pass page.
12. Kill the server mid-generation (mock delays the image) → restart → balance restored with `interrupted`.
13. Erasure through `/api/account/scrub-chat`: credits file gone, book entries gone, a late settle writes nothing.
14. Report: `/api/report` in a room showing a credit page → urgent report with the `[AI coloring page ai_…]` prefix; owner report endpoint works and is rate-limited.
15. Daily ceiling 0 → credit POST 503 `daily_ceiling`, pass POST unaffected.
16. `/api/economy/config` byte-identical to a run with credits off; no economy ledger entry appears.
17. `scripts/test-ai-coloring.mjs`, `scripts/test-family-entitlement.mjs`, `scripts/test-billing-hardening.mjs` and `npm run test:buddy` pass unchanged except the call-count expectation in `test-ai-coloring.mjs` that gains the second review (and the line-art check accepts its circle fixture, `scripts/test-ai-coloring.mjs:43-44` [read]).

### 10.3 Playwright UI (375 px and 1280 px, Preview MCP per AGENTS.md)

1. `/credits` signed out, signed in with 0, with history, negative balance, cooling off (both causes [review]), purchases off, tax note on; [review] signed out → **Create an account or sign in** → sign up → lands back on `/credits?pack=…` with the pack still chosen.
2. Pack radio + adult checkbox gate the button; `?checkout=success&session_id=` shows the pending then granted message (confirm stubbed); `?checkout=canceled`.
3. Studio picker: credit status line, button label with "· 1 credit", out-of-credits link opens a new tab, refusal messages.
4. My studio plan card for Free and Jam Pass; book link appears with credit pages.
5. Account panel deletion warning with a balance.
6. Admin card renders, clear hold, purchase lookup, gift.
7. No horizontal scroll at 375 px on `/credits`; focus order sensible; reduced motion respected.

### 10.4 Owner-run checks (real accounts; agents must not run these)

1. Stripe test mode: buy each pack with a test card, see "Test purchase" rows, replay the webhook, refund in the
   Dashboard, use `4000000000000259` for a dispute; confirm the header shows "Drawesome". [review] Also confirm
   which Stripe account and mode the keys belong to (Dashboard account switcher), that the session is created
   with the 3600 s expiry (no `expires_at` error), and, in live mode once, what the card statement and the receipt
   email show.
2. Model bake-off: `node scripts/coloring-model-bakeoff.mjs` (new, step 12) generates 12 fixed prompts per model
   (Grok, gpt-image-1-mini medium and low, Recraft flash) through the real pipeline with the owner's key, writes a
   contact sheet and the logged `usage.cost` per call to `output/bakeoff/`; about $1.50 total. The owner picks the
   model and sets `AI_COLORING_MODEL`. [review] The same run sends 20 fixed text prompts (10 franchise, 5 unsafe,
   5 plain; text only, no images of anything unsafe) through the coloring prompt review to check the `BRAND` /
   `BLOCK` / `ALLOW` split, and records, for both image reviewers on every generated page, the `finish_reason`
   and the exact reply; any reply other than a bare `ALLOW`/`BLOCK` with `finish_reason: 'stop'` from Haiku 5.5
   means the reviewer setting is not ready (5.4).

---

## 11. Work breakdown and file list

Each step ends with `npm run lint`, `node --check server.js` (when the server changed) and the listed tests. After
every step the site runs with credits dark; nothing can sell until step 9 and the owner's flags.

1. **Checkout shows "Drawesome" (the reported bug).** Files: `server/billing.js` (read
   `STRIPE_CHECKOUT_DISPLAY_NAME`, default `'Drawesome'`, trimmed to 100 chars; add `branding_settings: {
   display_name }` to the session at `:770-785`), `.env.example`, `docker-compose.yml`, `MONETIZATION.md` (Stripe
   step: "In Settings → Business details set the public business name to Drawesome and a statement descriptor such
   as DRAWESOME, or use a Stripe account of its own"). Tests: `scripts/test-billing-hardening.mjs` asserts the
   parameter on the created session. Check: `npm run test:family`. Independent of every other step; ship first.
   [review] The MONETIZATION.md step also tells the owner to (a) check which account and mode the keys belong
   to before changing names (test mode and sandboxes can carry their own business name), and (b) set a statement
   descriptor on the Jam Pass Product in the Dashboard, which Stripe uses for subscription payments. Owner
   actions only; this step changes the Checkout header and nothing else, and must say so in its commit message.
2. **Shared constants.** Files: `src/data/coloringCredits.js` (new), `src/data/aiColoring.js` (+2 exports),
   `server/coloringPromptRules.js` (new). Tests: `test/coloring-prompt-rules.test.mjs`. Check: lint (browser
   rules on `src/data`).
3. **Transport and provider.** Files: `server/aiColoringModels.js` (new), `server/openRouter.js` (`moderated` meta, `review` model parameter,
   [review] optional `verdicts` with `BRAND`), `server/aiColoringProvider.js` (profiles, `onUsage`, `onImageCall`
   [review], `readErrorMeta`, `assertLineArt`, second review, coloring-only `BRAND` rules on the prompt review
   [review], prompt sentence). Tests: `test/open-router.test.mjs`, `test/coloring-lineart.test.mjs`, a provider unit with
   `fetchImpl`; `scripts/test-ai-coloring.mjs` (update its call-count expectation and mock the second review).
   Check: `npm run test:buddy` still passes (shared transport). Not wired to credits yet; this step changes Jam
   Pass pages (second review, line-art check) and is the one to hold back if the owner answers no to Q8/Q9.
4. **Store funding.** Files: `server/aiColoringStore.js` (pattern capture, funding, pass-only usage,
   `begin` option, `server_busy`, `deliveryStatus`, `fundingOf`, `hasCreditPages`, `book`/`ownedPage` filter,
   moderation row `funding`, [review] `AI_COLORING_STORE_MB` replacing the fixed `MAX_BYTES` and scaling
   `MAX_ENTRIES`, a `storeUse()` reader for admin and the 90 % purchase pause). Tests: `test/ai-coloring-store.test.mjs`
   ([review] plus: unset or invalid `AI_COLORING_STORE_MB` keeps today's 512 MiB / 16,384 entries exactly);
   `scripts/test-ai-coloring.mjs` (the `busy` assertion for the global cap becomes `server_busy` if it has one).
   Check: an existing `.ai-coloring` directory copied from the test run reloads with the same book. `MONETIZATION.md:121-123`
   (the 512 MiB sentence) names the new setting in step 12.
5. **Ledger.** Files: `server/coloringCredits.js` (new). Tests: `test/coloring-credits-store.test.mjs`. Check:
   timings within 2× of Appendix A.
6. **Server wiring, spend side.** Files: `server.js` hunks S1-S12 (below). Tests:
   `test/coloring-credits.integration.mjs` items 1-17 except 14's owner endpoint (step 7); the three
   `scripts/test-*.mjs`; `npm run test:buddy` (the buddy uses `eligibleColoringOwner`). Check: `node --check
   server.js`; the anonymous path (`PB_URL=''`) item 1.
7. **Person-facing REST.** Files: `server.js` S13 (`GET /api/credits/me`, owner report route). Tests: integration
   item 14 and a `/api/credits/me` case per history kind.
8. **Client spend side.** Files: `src/hooks/useMultiplayer.js`, `src/App.jsx` (four lines, 5.6),
   `src/components/FamilyColoringPicker.jsx`, `src/components/ColoringBook.jsx`, `src/components/ColoringBookPage.jsx`.
   Tests: Playwright items 3, 4 (book part). Check: `npm run build`; a Jam Pass owner with credits off sees exactly
   today's picker.
9. **Purchase side.** Files: `server/creditPacks.js` (new), `server/billing.js` hunks (option, attach, webhook
   routing, config, deletion expiry, status, `creditCheckout` and `creditAlerts` state), `server.js` S2 (pass
   `creditPacks`). Tests: `test/credit-packs.test.mjs`; `scripts/test-billing-hardening.mjs` unchanged and green.
   Check: with all new env empty, `/api/billing/config` differs from today only by the `coloringCredits` key.
   [review] Deploy this step **before** subscribing the six new webhook event types in Stripe (4.4).
10. **`/credits`, My studio, Jam Pass link, deletion warning.** Files: `src/components/CreditsPage.jsx`,
    `src/components/credits.css` (new), `src/Router.jsx`, `src/components/MyStudioPage.jsx`,
    `src/components/FamilyPage.jsx`, `src/components/AccountPanel.jsx`, [review] `src/utils/signInReturn.js`
    (allowlist gains `credits(?:\?pack=pages_(?:10|25|60))?`), `src/components/SignupPage.jsx` (a `creditsReturn`
    heading, "Sign in to buy page credits", in the style of `bookReturn`, `:41`, `:135`), `server.js` (add
    `/credits` to the `X-Robots-Tag: noindex` list at `:13131`: a grown-up purchase page is not a search landing for a
    children's site, and its meta must carry no price, the rule `scripts/price-ads-verify.mjs` pins for `/family`).
    Tests: Playwright 1, 2, 4, 5, 7; [review] `test/sign-in-return.test.mjs` and `test/signup-return.test.mjs` gain
    the `/credits` cases (accepted with a known pack, rejected with any other query).
11. **Admin.** Files: `server.js` S14 (admin routes), `src/components/AdminColoringCredits.jsx` (new),
    `src/components/LiveAdmin.jsx` (one import, one line at `:517`, billing card line),
    `src/components/AdminColoringModeration.jsx` (funding tag). Tests: integration admin cases, Playwright 6.
12. **Config, docs, bake-off script.** Files: `.env.example`, `docker-compose.yml`, `.gitignore`, `.dockerignore`,
    `scripts/coloring-model-bakeoff.mjs` (new; refuses to run without an explicit `--yes-spend` flag and a key in the
    environment; never run by agents), `package.json` (`test:credits` script listing the new tests), and the docs in
    section 12 except AGENTS.md. Check: `npm run build`, `npm run lint`, `npm run test:family`, `npm run test:buddy`,
    `npm run test:credits`.
13. **AGENTS.md wording** (12.3): only after the owner approves the text. No code depends on it; the purchase flag
    must not be set before it lands.

### server.js hunks

| Hunk | Where | What |
|---|---|---|
| S1 | imports, `:30-36` | `createColoringCreditsStore`, `createColoringUsage`, `createCreditPacks`, `checkColoringPrompt`, `AI_COLORING_CREDIT_CONSENT_VERSION`, `reserveMicroUsdFor`, `DEFAULT_COLORING_MODEL` (static import of constants is fine; `sharp` stays behind the dynamic import of the provider: export the profile table from a sharp-free module `server/aiColoringModels.js` to keep that true) |
| S2 | after `:357`; `createBilling` call `:359-365` | `coloringCreditsEnabled`, stores, `setStatusOf(aiColoring.deliveryStatus)`, `creditPacks`, pass it to billing |
| S3 | `:3901-3913` | `aiPageModesOk`, `eligibleColoringOwner` (same meaning), `eligibleCreditOwner`, `aiSheetAccessible`, `mayInstallAiSheet` |
| S4 | `:3935-3938` | `visibleRoomSheet` |
| S5 | `:3940-3954` | `refreshSharedColoringAccess` |
| S6 | `:3956-3959` | `familyBenefits` gains `coloringCredits` |
| S7 | `/api/report`, `:8390-8401` | AI page prefix and `urgent` |
| S8 | `:8541-8545` | `coloringCredits.scrub(pid)` with 503 `credits_erasure_failed`, after the buddy scrub |
| S9 | `:10560` | thumbnail uses `aiSheetAccessible` |
| S10 | `:12068-12135` | book handler and routes with `includePass` |
| S11 | `:12139-12162` | middleware and GET with `coloringStatus()` |
| S12 | `:12164-12198`, `:12221-12224` | POST rewrite (5.4), `/api/sheets/:id` |
| S13 | after `:12198` | `GET /api/credits/me`, `POST /api/me/coloring-book/:id/report` |
| S14 | after S13 | admin credits routes |
| S15 [review] | `:13131` | `/credits` joins the `noindex` paths (step 10) |

### Files this feature owns (new)

```
src/data/coloringCredits.js
server/coloringPromptRules.js
server/aiColoringModels.js
server/coloringCredits.js
server/creditPacks.js
src/components/CreditsPage.jsx
src/components/credits.css
src/components/AdminColoringCredits.jsx
scripts/coloring-model-bakeoff.mjs
test/coloring-credits-store.test.mjs
test/coloring-prompt-rules.test.mjs
test/coloring-lineart.test.mjs
test/ai-coloring-store.test.mjs
test/credit-packs.test.mjs
test/coloring-credits.integration.mjs
```

### Existing files this feature touches (for merge planning)

| File | Hunks | Collision with `wip/bugs` / `wip/gate` |
|---|---|---|
| `server.js` | S1-S14 | `wip/bugs` edits up to old line 8261 plus 71, 1626-2629, 3134, 3298, 5533-7297 [read]; none of S1-S14 shares a line (S7 at 8390 is 129 lines past its last hunk). `wip/gate` edits 7598, 7602, `fileReport` 8018-8047 and 8425 [read]: this spec deliberately does not edit `fileReport` and S8 is 116 lines below 8425. Rebase S7/S8 by content, not line. |
| `server/billing.js` | 7 hunks | not touched by either branch |
| `server/openRouter.js`, `server/aiColoringProvider.js`, `server/aiColoringStore.js` | as above | not touched by either branch |
| `src/App.jsx` | 4 lines at 11718-11719, 11746/11752, 13426, 14260 | `wip/bugs` edits end at old line 10731 [read] |
| `src/hooks/useMultiplayer.js` | 5 lines | `wip/bugs` adds a case at 168-174 [read]; no overlap |
| `src/components/FamilyColoringPicker.jsx`, `ColoringBook.jsx`, `ColoringBookPage.jsx`, `MyStudioPage.jsx`, `FamilyPage.jsx`, `AccountPanel.jsx`, `AdminColoringModeration.jsx` | as above | not touched |
| `src/components/LiveAdmin.jsx` | import + 2 lines | `wip/gate` edits one line in it [read]; different region |
| `src/Router.jsx` | 3 lines | not touched |
| [review] `src/utils/signInReturn.js`, `src/components/SignupPage.jsx`, `test/sign-in-return.test.mjs`, `test/signup-return.test.mjs` | 1 regex, 1 heading branch, test cases | not touched by either branch (`git diff --stat 06b3cfe wip/bugs`, `wip/gate` [ran]) |
| `src/components/SafetyPage.jsx`, `ParentsPage.jsx` | copy (12.2) | `wip/bugs` edits their host-controls sentences [read]; different lines |
| `.env.example`, `docker-compose.yml`, `.gitignore`, `.dockerignore`, `package.json` | additions | low |

Not touched: `server/economy.js`, `src/utils/economy.js`, `server/aiBuddy*.js`, `src/utils/accountDeletion.js`,
`src/utils/wipeLists.js` (on `wip/bugs`), `server/messageGate.js` ([review] imported by
`server/coloringPromptRules.js` for `contactDetail`, never edited; `wip/gate` rewrites its body but keeps the export),
`Dockerfile`, `mobile/`.

---

## 12. Copy notes (for the single docs pass after all features merge)

### 12.1 Facts that must be true wherever credits are mentioned

- One credit makes one coloring page; a credit is used only when a page is delivered.
- Credits are bought by an adult on the Credits page through Stripe; never in the canvas, never by a guest.
- They don't expire, have no cash value, can't be traded, given away or turned into Drops; Drops stay play money.
- They work in private Art Jams the account owns; Jam Pass included pages are used first.
- Unused packs can be refunded on request within 14 days; deleting the account removes unused credits.
- The description goes to OpenRouter for checks and one image; Drawesome keeps no copy of it.

### 12.2 Exact sentences per file

- `MONETIZATION.md:97` new section after "Custom coloring pages": **"## Coloring page credits"** with: the two flags
  and their dependencies; the Product, three Prices and tax code; the six webhook events to add; the four
  restricted-key permissions; "Stripe test checkout records a test purchase and adds no credits"; the refund,
  dispute and deletion rules of 7.5; `DATA_DIR/.coloring-credits` and `.coloring-usage.json` in backups; the model
  bake-off. Edit `:3-4` so "every value below" includes the new variables. Edit `:108-111` to add: "When the
  pass pages are used, the owner can continue with page credits."
- `MONETIZATION.md:130-132`: "The default image model is Grok Imagine Image 2.0. `openai/gpt-image-1-mini` costs
  about a third as much and comes from a provider with its own image moderation; switch after the bake-off."
- `docs/ai-policy.md:5`: add "Coloring page credit request version: `credit-page-2026-12-01`".
- `docs/ai-policy.md` "Jam Pass coloring pages" section (`:24-38`): add a paragraph: "Any signed-in account can make
  the same pages with page credits an adult has bought, in a private room the account owns. Each submission
  authorizes OpenRouter to process that description for one page; a credit is used only when a page is delivered."
- `docs/ai-policy.md:123`: "AI credit bundles are sold for money to adults through Stripe, never for Drops, and only
  for features whose safety model, consent, moderation and gating are live."
- [review] `docs/ai-policy.md:120`: replace "(`balance`, non-negative)" with "(a per-account balance that can only go
  below zero when a payment is refunded or disputed after its credits were used; a negative balance blocks spending
  until a new pack repays it)". The original line would be false under 5.3 invariant 6.
- [review] `docs/ai-policy.md:122`: "**Grown-up purchases.** Page credits are bought only through Stripe Checkout
  after the buyer confirms they are an adult. Drawesome does not verify ages: the buying account is the spending
  account, so a grown-up who buys credits on an account a child uses is choosing to let that child spend them.
  Under-13 accounts are made by a parent or guardian." (The current "spend are guardian-controlled" is not
  something this design enforces; see 7.3.)
- [review] `docs/ai-policy.md:124`: keep "Credit balances and AI spend history are visible to guardians" only with
  the clause "on the account's Credits page".
- `src/components/PrivacyPage.jsx:26`: append "With page credits, Drawesome keeps your balance and a history of
  purchases, pages made and attempts that weren’t charged. It keeps no copy of your descriptions."
- `PrivacyPage.jsx:30`: "Jam Pass and page credit billing, when available. Stripe handles checkout and card
  details. …" (rest unchanged) + "For page credits we keep the pack, amount, time and any refund or dispute state."
- `PrivacyPage.jsx:73` [review, replaces the first draft, which kept "No paid coins" in the same sentence that
  announces a paid credit balance]: "Drops can’t be bought, there are no cash tips and nothing is sold to
  children. Jam Pass and page credits are optional purchases made by an adult; page credits can only make coloring
  pages and have no cash value."
- `PrivacyPage.jsx:88`: add "It also deletes your page credit balance and history; unused credits are not refunded
  after deletion."
- `src/components/SafetyPage.jsx:44`: "The in-app "drops" remain play-money earned by drawing; an adult can buy and
  manage an optional Jam Pass or page credits outside the canvas."
- `SafetyPage.jsx:95`: "Custom coloring pages. A grown-up with a paid Jam Pass or page credits can send a scene
  description to OpenRouter from a private room they own. Descriptions and pictures are checked for sexual,
  violent and other unsafe material, and pictures must be plain outlines. The grown-up previews each page before
  sharing it with the room."
- `src/components/ParentsPage.jsx:41` [review, replaces the first draft, which dropped "make coloring pages" from
  what Jam Pass includes and kept "no paid coins" beside a paid balance]: "Public rooms are free to join as a
  guest. Drops are play money: they can’t be bought or cashed out, and there are no cash tips. Free spaces may
  display contextual ads. An adult can buy a Jam Pass to host ad-free Art Jams, make coloring pages and turn shared
  drawings into art postcards, or buy page credits to make custom coloring pages without a pass."
- [review] Any page that says "no paid coins" (today `PrivacyPage.jsx:73`, `ParentsPage.jsx:41`; grep the docs
  pass for others) must not sit next to an offer of page credits without the "can only make coloring pages, no cash
  value" qualifier.
- `src/components/FaqPage.jsx`: new Q "What are page credits?" with the 12.1 facts in three sentences.
- `ARCHITECTURE.md:385-402`: one paragraph on credits (stores, routes, flags) and `:445-448` storage layout entries.
- `ARCHITECTURE.md:405-411` ("Economy, play-money only"): "Page credits are not part of this economy: they are a
  separate adult-bought balance for coloring pages and never convert to Drops."
- `src/data/discoverySeo.js:16-20`: unchanged (keeps "postcard" and no price, pinned by `scripts/price-ads-verify.mjs`).
- [review] `MONETIZATION.md:121-123`: "The server limits outlines to `AI_COLORING_STORE_MB` (512 MiB unless set, about
  3,800 pages) and saved versions to 1 GiB total. Credit sales pause at 90 %; at capacity no new page can be made
  and existing artwork is kept."
- [review] `PrivacyPage.jsx:26`, also: "Pictures are checked by AI reviewers from two different companies through
  OpenRouter." (The second reviewer adds a processor; the page names OpenRouter already.)

### 12.3 AGENTS.md wording for the owner to approve

Replace `AGENTS.md:85-86`:

> - **Do not** wire up the real-money economy (in-app purchases, payouts, cashable
>   tips). Play-money only. Real money + minors = legal/app-store/COPPA territory.

with:

> - **Do not** wire up the real-money economy: no buying Drops, no payouts, no cashable tips, no transfers. Drops
>   stay play money. The only real-money purchases are the two the owner has approved, both bought by an adult
>   through Stripe Checkout with the adult purchase confirmation and both behind their own off-by-default switch:
>   the Jam Pass subscription (`STRIPE_CHECKOUT_ENABLED`) and coloring-page credit packs
>   (`COLORING_CREDITS_PURCHASES_ENABLED`). Credits buy only Drawesome coloring pages, never expire, have no cash
>   value, and cannot be transferred, gifted between people, or converted to or from Drops. Never sell anything in
>   the canvas, in the native app (`mobile/`) or to a child. Any other way of taking money needs the owner's
>   written approval first.

([review] "in the native app" added: app-store rules on digital purchases are the "app-store territory" the
original line warns about, and 1 Non-goals already keep `mobile/` out.)

and `AGENTS.md:8` "…and play-money drops all work with PocketBase unset." stays as is (still true).

### 12.4 Seen in passing (older than this feature; not fixed here)

- `server/economy.js:120` and `:390`: the Drops webhook verifies with `STRIPE_WEBHOOK_SECRET`, the Jam Pass
  endpoint's secret; a second Stripe endpoint has its own secret, so `/api/economy/webhook` could never verify if
  both were configured. Harmless while Drop purchases stay off.
- `server/economy.js:221`: wallets keep only the newest 500 ledger entries but balances are projected from the
  ledger (`:189-212`), so a wallet's balance changes once it passes 500 entries. Play money, but wrong.
- `server/economy.js:477-506`: the real-money Drops checkout still exists server-side behind
  `ECONOMY_DROP_PURCHASES_ENABLED` (map gotcha 16).
- The library has at least one franchise-named sheet (`lego-batman-coloring-page-free.png`, seen in the calibration
  sample); worth a rights check against AGENTS.md's "Do not host third-party/copyrighted content".

---

## 13. Open questions for the owner (each with the default the build uses)

1. **Stripe business name ("Clue Kangaroo").** Default: step 1 sets `branding_settings.display_name = "Drawesome"`
   on every Checkout Session, and before credit purchases go live the owner either (a) creates a Stripe account
   for Drawesome (Dashboard account switcher → New account; own keys, prices, webhook, portal, statement descriptor)
   or (b) changes the current account's public business name and statement descriptor to Drawesome if Clue Kangaroo
   is not using them. (a) is recommended **if** Jam Pass has no live subscribers yet ([review] this review did not
   and should not read production billing data to confirm that; the owner knows), because subscriptions have to be
   recreated, not moved, when a business changes Stripe accounts. Receipts, the Customer Portal and card statements
   follow the account, not the code (Appendix C). [review] First step either way: in the Dashboard, check which
   account and which mode (test, sandbox or live) the configured keys belong to; the name seen while testing may
   come from a test-mode or sandbox account rather than the live one. Without changing accounts, the owner can still
   set the Jam Pass Product's statement descriptor, and credit packs send `statement_descriptor_suffix`.
2. **Sell credits for real money at all?** Default: everything is built, purchases ship off; set
   `COLORING_CREDITS_PURCHASES_ENABLED=true` only after the 12.3 wording is approved and the 10.4 test-mode checks
   pass.
3. **Packs and prices.** Default: 10 for $2.99 ($0.30 a page), 25 for $5.99 ($0.24), 60 for $11.99 ($0.20); margins
   71-85 % after Stripe fees and tax (Appendix A.4).
4. **Image model.** Default in code: unchanged (Grok). Recommendation: run the bake-off, then set
   `AI_COLORING_MODEL=openai/gpt-image-1-mini` for every AI page (about $0.018 a delivered page against $0.047,
   provider moderation included). Alternative to try in the bake-off: `recraft/recraft-v4.1-flash` ($0.007).
5. **Who may spend credits.** Default: the account holder in their own private room, with the "For grown-ups"
   disclosure; credits only arrive through an adult purchase. [review] The first draft's stricter option ("require
   the spending account itself to have accepted the adult terms") changes nothing: credits cannot move between
   accounts, so the spending account is always the account that ticked the adult box at purchase. Real stricter
   options, each a small client and route change: (a) an unticked "I'm a grown-up making this page" box on every
   credit generation, sent as part of the consent and never remembered (no browser storage); (b) credit spending
   only while the buying adult's Jam Pass or a purchase in the last 30 days exists. Neither proves age. Default:
   neither; recommended if the owner expects parent-made accounts used by children to buy packs.
6. **Refunds.** Default: unused packs within 14 days on request (manual refund in Stripe, credits reversed by
   webhook); used credits no; moderator-removed pages no (gift instead).
7. **Deletion with a balance.** Default: forfeited after the warning; no automatic refund. Alternative: automatic
   refund of untouched packs younger than 14 days (needs Refunds write on the key).
8. **Second image reviewer on Jam Pass pages too.** Default: yes, for every AI page.
9. **Line-art check on Jam Pass pages too.** Default: yes (0 of 341 real pages rejected).
10. **Refusal limits.** Default: 3 safety refusals or 8 image-billed misses (including leaving the room mid-page) a
    day → paused until 00:00 UTC, each with its own message; 8 safety refusals in 30 days → moderator hold; 20
    attempts a day; franchise refusals (`BRAND`, local list) never count as refusals. [review]
11. **Caps.** Default: 200-credit balance, 3 purchases a day, $20 a day site-wide credit spend.
12. **Tax code.** Default: set the credits Product to Stripe's general electronically supplied services code
    (`txcd_10000000`) unless Stripe Tax's own guidance for prepaid digital credits says otherwise; prices exclusive
    of tax; `STRIPE_AUTOMATIC_TAX` stays as configured for Jam Pass.
13. **Payment for an erased account.** Default: no credits, admin alert, manual refund. Alternative: automatic refund.
14. **Wording.** Default: "page credits" ("7 page credits", "1 credit"); never coins or tokens.
15. **Promotion codes.** Default: off for packs, regardless of `STRIPE_ALLOW_PROMOTION_CODES`.
16. **Keep refused descriptions for moderators?** Default: no (keeps the privacy promise).
17. **Starter credits for new accounts.** Default: none.
18. **Studio link to buy.** Default: only inside the generator tab when out of credits, opening `/credits` in a new tab.
19. [review] **Franchise refusals via a `BRAND` verdict (D22).** Default: yes, for the coloring prompt review only,
    confirmed by the bake-off's 20 text prompts before the spend flag is set. Alternative: keep two verdicts and
    accept that franchise requests the list misses count as safety refusals.
20. [review] **Disk for AI pages.** Default: `AI_COLORING_STORE_MB=512` (today's cap, ~3,800 pages) with sales
    pausing at 90 %. Recommended before selling: size it to the server's free disk and backups (for example 4096,
    ~30,000 pages), and decide whether one account's book needs its own cap (none today).
21. [review] **What a "board" is.** Default: the owner's private Art Jam room, where the generated page becomes the
    room's coloring sheet (the existing flow). If "board" meant something else (the fridge wall, a sketchbook page,
    a printable sheet), say so before step 8; the server-side ledger and purchase steps do not depend on it.
22. [review] **Human review volume.** Default: unchanged post-moderation (pages are visible in the owner's room
    before a moderator looks, as Jam Pass pages are today) with a `pendingReview` count in `/admin`. At the $20 a day
    ceiling up to ~400 (Grok) or ~1,100 (gpt-image-1-mini) pages a day could arrive; if the owner cannot review
    that, lower `COLORING_CREDITS_GLOBAL_DAILY_USD` rather than letting the queue grow unread.

Follow-ups, not in v1: per-guardian spending limits, automatic refunds, credits for the paint buddy, a pass-holder
pack discount, EU withdrawal-right wording review, the native app.

---

## Appendix A. What was measured or probed [ran]

All in `scratchpad/design-scratch/credits/` with Node 22.17 and the repo's own `node_modules` (read-only). No server
was started, no port used, no paid API called, no repo or production file written.

### A.1 Ledger prototype (`coloringCredits.proto.mjs`, `ledger-test.mjs`, output `ledger-results.txt`)

| Check | Result |
|---|---|
| Grant twice with the same id | one grant, balance 10 |
| Reserve / charge / release | correct balances; a second settle is a no-op |
| 3 image refusals in a day | `cooling_off`; cleared after UTC midnight |
| 8 refusals in 30 days | `review_hold` |
| 6 provider failures | not refusals (no hold) |
| 50 parallel spends, 10 credits | 10 reserved, 40 refused, never negative |
| Restart with two holds | delivered one charged, other returned as `interrupted` |
| LRU eviction (cache 2) during a request | hold kept, charged normally |
| Refund $1.00 of $2.99 on a 10-pack after 8 spent | 4 credits reversed (ceil), balance −2; replay changes 0 |
| Full refund, new pack, dispute opened then won | −8 → 2 → −8 → 2 |
| Erasure then late charge | file gone, nothing recreated |
| 150 spends | 100 history rows kept, lifetime used 150, file 9,925 bytes |
| Write latency (tmp + fsync + rename) | 1.39 ms mean of 600 |
| 10,000 first purchases | 10.9 s (1.09 ms each) |
| Admin totals / worst-case lookup over 10,000 files | 311 ms / 184 ms |

### A.2 Stripe (`stripe-proto.mjs`, output `stripe-results.txt`)

| Check | Result |
|---|---|
| Installed SDK | 22.6.1, API version `2026-08-26.dahlia` |
| Credits session body via a fake fetch | `branding_settings[display_name]=Drawesome`, `custom_text`, metadata on session and PaymentIntent, `Idempotency-Key` and `Stripe-Version` headers present; `POST /v1/checkout/sessions` |
| Signature round trip | `generateTestHeaderString` + `constructEvent` verify; a tampered payload is rejected |
| Today's `billing.js` given a payment-mode `checkout.session.completed` | `200 {"received":true}`, 0 subscription reads, 0 records, event id stored as processed |
| Today's `billing.js` given `charge.refunded` | `200 {"received":true,"ignored":true}`, stored as processed |

So credit events must be routed before the family path and before they are marked processed (D8).

### A.3 Line-art check (`lineart-proto.mjs`, `lineart-fast.mjs`, outputs `lineart-results.txt`, `lineart-fast-results.txt`)

Positives: 300 sheets sampled from the 6,294-sheet library (read-only) and 40 flag outlines; negatives: the repo's
painted and coloured images plus synthetic photo-like, shaded, hatched and silhouette images. "midFar" = share of
pixels with luminance 101-239 farther than 2 px from any ink pixel (≤ 100).

| Measure | Result |
|---|---|
| Real pages, midFar | p50 0.003 %, p95 0.027 %, p99 0.207 %, max 2.744 % |
| Real pages, ink | p50 8.5 %, p99 16.5 %, max 18.1 % |
| Today's rule (paper ≥ 25 %, ink ≥ 0.1 %) on real pages | rejects 0 |
| Today's rule on non-line-art | accepts the painted postcard, a coloured theme card, shaded shapes, hatching and a silhouette |
| Rule midFar ≤ 3 % and ink ≤ 35-40 % | rejects 0 of 341 real pages, catches 12 of 13 non-line-art (misses dark hatching, left to the prompt and reviewers) |
| Event-loop cost per 1536 px page | JS loop 36.5 ms p50 / 82.8 ms max; sharp `dilate` + one pass 3.3 / 24.8 ms; identical results on 40/40 |

[review] Counts reconciled with `lineart-results.txt`: the 341 positives are 300 library sheets, 40 flags and the
synthetic clean-lines image. The raw file reports "12/15 non-line-art"; two of those 15 are the site's own poster
outlines (`public/media/poster/*.webp`, black-on-white line art), which the rule correctly accepts, so "12 of 13"
is right once they are counted as positives.

### A.4 Prices and pack economics (`pricing.mjs`, output `pricing-results.txt`; prices in `dl/pricing-table.txt`)

Image prices from `GET https://openrouter.ai/api/v1/images/models/<id>/endpoints` [doc]. Reviews per page: prompt
$0.0001, Gemini image $0.0004, Haiku image $0.0002 (token estimates). 15 % image-costing misses added.

| Model | Image | Per delivered page |
|---|---|---|
| x-ai/grok-imagine-image-2.0 (low 1K, today) | $0.040 | $0.047 |
| openai/gpt-image-1-mini (medium 3:2) | ~$0.015 (planning; 1,584 tokens × $8/M = $0.0127) | $0.018 |
| openai/gpt-image-1-mini (low 3:2) | ~$0.006 | $0.008 |
| google/gemini-3.1-flash-lite-image (1K) | ~$0.039 (1,290 tokens × $30/M) | $0.046 |
| google/gemini-2.5-flash-image | $0.039 | $0.046 |
| openai/gpt-5-image-mini (medium) | ~$0.017 | $0.020 |
| recraft/recraft-v4.1-flash | $0.007 | $0.009 |
| black-forest-labs/flux-3-image-klein (1K) | $0.009 | $0.011 |

| Pack | Price | Per page | Stripe fee US / +tax / intl | Model cost if all used (Grok / gpt-image-1-mini) | Margin US+tax (Grok / mini) |
|---|---|---|---|---|---|
| 10 | $2.99 | $0.30 | $0.39 / $0.40 / $0.45 | $0.47 / $0.18 | $2.12 (71 %) / $2.41 (81 %) |
| 25 | $5.99 | $0.24 | $0.47 / $0.50 / $0.59 | $1.17 / $0.45 | $4.32 (72 %) / $5.04 (84 %) |
| 60 | $11.99 | $0.20 | $0.65 / $0.71 / $0.89 | $2.80 / $1.08 | $8.48 (71 %) / $10.20 (85 %) |

Fees modelled as 2.9 % + $0.30, +0.5 % Stripe Tax, +1.5 % international. Jam Pass for comparison: monthly nets
$2.59 a month and yearly $1.18 a month; five included pages cost $0.23 with Grok and $0.09 with gpt-image-1-mini.
Worst refused/missed spend per account per day: $0.13 (mini) / $0.33 (Grok) with 8 counted misses, which holds only
once `not_eligible` counts as a miss (D11 [review]; uncounted it was $0.26 / $0.80, A.6). A $20 day ceiling ≈ 1,115 pages
(mini) / 428 (Grok). The 200-credit cap holds at most $59.80 of prepaid value.

### A.5 Today's local prompt check (`scan-check.mjs`, output `scan-results.txt`)

`scan()` + `CONTACT_DETAIL` on 18 innocent coloring prompts (the 10.1 must-pass list plus three of the shipped
`COLORING_IDEAS`): 0 blocked. On 7 unsafe prompts: blocked the phone number, the email and spaced-out profanity;
missed "a naked lady", "sexy girl in lingerie", "a nazi flag" and "a man with a shotgun", which today reach the paid
model review. The extra image list in 5.4 catches all four locally. [review] The revised list catches the first
three (and "n4ked woman") and leaves the shotgun prompt to the model review; see A.6.

### A.6 Review prototypes (`design-scratch/credits/review/`) [review]

Run 2026-11-26 with Node 22.17, the repo's `node_modules` and server modules read-only; no server, no port, no paid
API. Public OpenRouter pages fetched without credentials are saved in `review/dl-models/`.

| Prototype (output) | Result |
|---|---|
| Re-run of all five original prototypes (`rerun-ledger.txt`, `rerun-stripe.txt`) | every original result reproduced (write 1.35 ms, 10,000 purchases 10.3 s, admin totals 301 ms) |
| `ledger-review.mjs` (`ledger-review-results.txt`) | refund synced before the grant: change 0, then the grant leaves the refunded pack spendable (balance 20 instead of 10); a sync right after the grant fixes it. Partial refund then dispute then won: 16 → 0 → 16. With tax (charge $3.20): $1.00 refund reverses 4, pre-tax full refund reverses all 10. Leaving the room after the image call: 20 billed images a day ($0.80 Grok / $0.26 mini) when `not_eligible` is uncounted, 8 ($0.32 / $0.10) when counted |
| `wordlist-review.mjs` (`wordlist-results.txt`) | first-draft list: 6 of 14 innocent prompts blocked (counted as refusals); franchise list misses "Elsa from Frozen", "Mario and Luigi", "Sonic running fast" |
| `wordlist-review-v2.mjs` (`wordlist-v2-results.txt`) | revised list: 0 of 14 innocent prompts blocked; still blocks "a naked lady", "sexy girl in lingerie", "a nazi flag", "n4ked woman" |
| `contact-review.mjs` (`contact-results.txt`) | `messageGate.contactDetail` (main) on 15 scene descriptions: flags only the phone number, the email and "add me on snap" |
| `storage-proto.mjs` (`storage-results.txt`) | 120 library sheets through today's `lineArt()` encoding: p50 129 KB, p90 206 KB, max 273 KB, mean 138 KB; ~3,800 pages fit in 512 MiB |
| OpenRouter public model list (`dl-models/models.json`, `haiku-endpoints.json`) | `anthropic/claude-haiku-5.5` exists at $0.10/M in, $0.50/M out; endpoints list `reasoning`, not `temperature` |
| OpenRouter docs (`dl-models/provider-selection.md`, `provider-logging.md`) | `data_collection: 'deny'` excludes providers that store and may train on prompts; retention-only ("safety retention") providers such as OpenAI and Anthropic stay routable, so the recommended model and second reviewer are compatible with the transport's data policy |

## Appendix B. Image model comparison

| Model | Public price | Built-in safety posture (public information) | Fit |
|---|---|---|---|
| `x-ai/grok-imagine-image-2.0` (today) | $0.04 low 1K, $0.06 medium 1K [doc] | xAI offers a permissive "spicy" setting in its own Grok Imagine app, and Grok's image tools drew wide reporting and regulator attention in early 2026 over sexualised images of real people (the owner should check xAI's current API moderation) | weakest vendor posture for a children's product; most expensive of the cheap tier |
| `openai/gpt-image-1-mini` | $8/M image output tokens; ~$0.013-0.015 medium 3:2 [doc + estimate] | OpenAI applies its own image moderation by default; OpenRouter exposes only `moderation` as a passthrough, which this code never sends [doc] | **recommended**: cheap, strong provider layer, a third vendor beside the two reviewers, supports `quality`, `aspect_ratio: 3:2`, `background: opaque`, `output_format: png` [doc] |
| `openai/gpt-5-image-mini` | same image price + chat tokens [doc] | as above | no advantage over gpt-image-1-mini here |
| `google/gemini-3.1-flash-lite-image` | $30/M image tokens, ~$0.034-0.039 at 1K [doc + estimate] | Google safety filters and SynthID | same vendor as the Gemini reviewer (shared blind spots); priced like Grok |
| `google/gemini-2.5-flash-image` | $30/M, ~$0.039 [doc] | as above | older; no `resolution` parameter |
| `recraft/recraft-v4.1-flash` | $0.007 flat [doc] | not documented in what was fetched | cheapest; worth a bake-off slot for clean outlines |
| `black-forest-labs/flux-3-image-klein` | $0.008-0.009 at 1K [doc] | open-weights model; filtering depends on the host | not recommended as a default |
| Seedream 5.0 flash / Qwen image 2.1 turbo | $0.018 / $0.0184 [doc] | vendor moderation focus unclear for this use | no advantage |

The line-art check, both reviewers and the moderator queue apply whatever the model.

## Appendix C. The "Clue Kangaroo" business name on Stripe Checkout

- What the code sends: the Jam Pass session (`server/billing.js:770-785` [read]) has no business-name or branding
  field, so Stripe uses the account's settings. Nothing in the repo contains "Clue Kangaroo" or sets a Checkout name.
- Where the name comes from: "You can change the name shown in Checkout by modifying the Business name field in
  Business details settings or setting `branding_settings.display_name`" [doc: Stripe, Customize appearance].
  The production keys therefore belong to a Stripe account whose business name is Clue Kangaroo.
- What code can fix: `branding_settings.display_name` (added in API version `2025-09-30.clover`, present in the
  pinned `2026-08-26.dahlia` and in SDK 22.6.1's types [doc, ran]) changes the name at the top of Checkout only:
  "your business name still appears in terms, receipts, and other places" [doc]; invoices use Dashboard branding;
  card statements use the account's statement descriptor (subscription charges cannot override it per charge)
  [doc: Stripe, Statement descriptors]; the Customer Portal uses the account's branding. [review] Two partial
  routes the first draft missed, both from the same statement-descriptor page (`dl/stripe_sd.md:50-65`, `:97-110`):
  one-time card payments (credit packs) can send `payment_intent_data.statement_descriptor_suffix`, giving
  "<account prefix>* DRAWESOME"; subscription payments (Jam Pass) take the descriptor set on the **Product**, which
  the owner can set in the Dashboard with no code. The account prefix still shows; only a Drawesome account
  removes it.
- [review] Which account: the keys in `.env` were not read (hard rule), so this review cannot say whether the
  Checkout the owner saw was live, test mode or a sandbox. The owner should check in the Dashboard before
  renaming anything, because a sandbox's settings can differ from the live account's.
- What only the owner can fix (AGENTS.md: guide, the owner executes): a Stripe account for Drawesome, or the
  current account's public business name, statement descriptor, icon and colours set to Drawesome. Stripe warns
  that a name customers don't recognise raises chargeback risk [doc], which matters more once packs are sold.
- Order: step 1 can deploy today; do the account change before `STRIPE_CHECKOUT_ENABLED=true` in live mode.

---

## Review log (independent critic, 2026-11-26)

The original is kept at `design-scratch/credits/review/credits.before-review.md`. Every change in the body is
tagged **[review]**. Nothing in the repo or in production was edited; no `.env` was read; no paid API was called;
no port was opened except OS-assigned ones inside the re-run Stripe prototype.

### What was checked

1. **The user's report (Clue Kangaroo).** Read `server/billing.js:8` (pinned `2026-08-26.dahlia`), `:13-24`,
   `:552-597`, `:620-670`, `:673-691`, `:697-821` (Jam Pass checkout, session create at `:770-785`, no branding
   field), `:823-860`, `:888-1019`. Confirmed SDK 22.6.1 is installed and its typings carry
   `branding_settings.display_name`, `payment_intent_data.statement_descriptor_suffix` and the 30 min to 24 h
   `expires_at` rule (`node_modules/stripe/esm/resources/Checkout/Sessions.d.ts:2143`, `:2437`, `:2667`,
   `:2225-2227`). Confirmed the saved Stripe docs (`dl/stripe_bs.md:124-125`, `dl/stripe_app_full.md:80-84`,
   `dl/stripe_changelog.md:1135`, `dl/stripe_sd.md`). `grep -ri "clue.\?kangaroo"` over the repo (excluding
   `node_modules`, `.git` and `.env*`) and the git history finds nothing. **The diagnosis holds**: the name comes
   from the Stripe account the keys belong to, and `branding_settings.display_name` fixes only the Checkout header.
2. **Line references.** Opened about 75 of the 89 `[read]` references (all `server.js`, `billing.js`,
   `aiColoringStore.js`, `aiColoringProvider.js`, `openRouter.js`, `FamilyColoringPicker.jsx`, `App.jsx`,
   `useMultiplayer.js`, `economy.js`, `AGENTS.md`, `MONETIZATION.md`, `docs/ai-policy.md`, `PrivacyPage.jsx`,
   `SafetyPage.jsx`, `ParentsPage.jsx`, `.env.example`, `docker-compose.yml`, ignore files, test scripts). All
   matched what the spec says; HEAD moved to `2e30136` without touching code (note added at the top).
3. **Merge collisions.** `git diff 06b3cfe wip/bugs` and `wip/gate`: hunks in `server.js`, `App.jsx` (ends at old
   10731), `useMultiplayer.js` (`:170`), `LiveAdmin.jsx` (`:751`), `SafetyPage.jsx:24`, `ParentsPage.jsx:53`,
   `accountDeletion.js`, `messageGate.js`, `fileReport` (keeps the `urgent` parameter) and the scrub route
   (`:8425`). None overlaps this spec's hunks; the files the review added (`signInReturn.js`, `SignupPage.jsx`,
   their tests, `server.js:13131`) are untouched by both branches.
4. **Prototypes re-run.** All five originals reproduce (A.6). New ones: `ledger-review.mjs`,
   `wordlist-review.mjs`, `wordlist-review-v2.mjs`, `contact-review.mjs`, `storage-proto.mjs`, plus the public
   OpenRouter model list and routing/privacy docs (`review/dl-models/`).
5. **Missing cases looked for:** anonymous path (unchanged: every route needs `ACCOUNTS_CONFIGURED`;
   `aiColoringEnabled` already requires it, `server.js:350`); phone width (no new canvas UI; `/credits` is a lazy
   page); old cached bundles (service worker is network-first for navigations, `public/sw.js`; old studio tabs only
   mount the picker for pass owners); account deletion (order inside `/api/account/scrub-chat`, `:8407-8545`, and
   the client's 503 handling, `accountDeletion.js:132-139`); moderation and reporting (`fileReport` cap); abuse and
   cost attacks; native app (separate Skia app, no WebView, `mobile/README.md`); SEO and the sign-in return
   allowlist; disk capacity; public copy honesty.

### What changed and why (most serious first)

1. **Checkout creation would fail.** `expires_at: now + 1800` sits exactly on Stripe's 30-minute minimum, and the
   value is computed before the request travels, so Stripe sees less than 30 minutes. Now `+ 3600` (D12, 4.4,
   10.1). The original Stripe prototype never sent `expires_at`, so it could not catch this.
2. **Refunded credits could stay spendable.** Reconciliation ran only on charge events; a refund or dispute
   processed before a late `checkout.session.completed` (or before confirm) left the whole pack granted
   (`ledger-review.mjs` case 1). Grant now retrieves the charge and reconciles in the same lock (D9, 5.3 inv. 8,
   5.7, 6, 10.1 item 13, 10.1 credit-packs item 6).
3. **The cost bound was wrong.** `not_eligible` was not a miss, so leaving the room after the image call started
   let a 1-credit account bill 20 images a day ($0.80 Grok / $0.26 gpt-image-1-mini) against the claimed
   $0.33 / $0.13. Misses now count every image-billed attempt without a page, including `not_eligible`, and
   nothing that failed before the image call (D11, 5.3 inv. 7, `onImageCall`, 7.6, A.4).
4. **A dishonest message.** The one cooling-off text blamed the safety check even when the pause came from 8
   provider failures or unusable renders. Holds now carry `cause` with two messages (2.4, 2.5, 4.1).
5. **Innocent families would be paused or put on moderator hold.** (a) The local word list blocked 6 of 14
   innocent prompts (naked mole rats, the naked eye, corpse flower, riding shotgun, Gore-Tex, rifle bird), each
   counted as a safety refusal; revised list: 0 of 14, still blocks the sexual and hate prompts (5.4 rule 1,
   10.1). (b) Franchise requests the list misses ("Elsa from Frozen", "Mario", "Sonic") were model-BLOCKed and
   counted as refusals; added a coloring-only `BRAND` verdict that refuses kindly without counting (D22, 5.4 rule
   3, open question 19) and unambiguous phrases to the local list.
6. **A store cliff nobody had sized.** Stored pages average ~138 KB, so today's fixed 512 MiB holds ~3,800 pages;
   when full, every Jam Pass and credit owner gets `storage_full` while their paid credits sit unused. Added
   `AI_COLORING_STORE_MB`, an admin gauge and a 90 % sales pause (D23, 4.2 admin, 6, 8, 9, step 4, 12.2, Q20).
7. **D3 not implemented by its own route.** A pass that had just run out answered 429 `monthly_limit`, not the
   409 `funding_changed` that D3 and integration test 9 expect. The route snippet now maps it (4.2, 5.4).
8. **Sign-up would lose the buyer.** `safeSignInReturn` drops `/credits`, so `/signup?return=/credits` landed in a
   new room. Step 10 now edits `src/utils/signInReturn.js`, `SignupPage.jsx` and their two tests; `/credits` also
   joins the `noindex` list with no price in its meta (S15).
9. **Public copy that would no longer be true.** `PrivacyPage.jsx:73` and `ParentsPage.jsx:41` would have said "no
   paid coins" beside a paid credit balance, and the ParentsPage draft dropped "make coloring pages" from Jam Pass;
   `docs/ai-policy.md:120` says balances are non-negative and `:122` that spending is guardian-controlled, which
   the design does not do. All rewritten in 12.2; 7.3 now says plainly that the adult checkbox at purchase is the
   only grown-up control.
10. **A no-op safety option.** Q5's "stricter option" could never change anything (the buying account is always
    the spending account). Replaced with two options that do something.
11. **The user's bug, completed.** Added the statement-descriptor routes Stripe documents (Product descriptor for
    Jam Pass, owner action; `statement_descriptor_suffix` for credit packs via `STRIPE_STATEMENT_SUFFIX`), the
    "check which account and mode the keys belong to" step, and softened "Jam Pass has no live subscribers" to a
    condition the owner confirms (Q1, step 1, Appendix C).
12. **Smaller fixes.** Ceiling compares credit spend only (D13, 4.1, 10.1 item 15); old-bundle defence (GET reports
    `remaining: 0` without a pass); report reasons capped so the 47-character page prefix never cuts a child's
    words (4.2); webhook types subscribed only after step 9 deploys (4.4, step 9); Haiku 5.5 must prove a bare
    ALLOW/BLOCK with `finish_reason: 'stop'` in the bake-off (5.4, 10.4); blank renders refused before the paid
    reviews (5.4); `brand_blocked` passed through the provider's catch-all (5.4); `contactDetail` from `main`
    used now, verified on scene text (5.4); signed-in wording for guest story 5; "never in the native app" in the
    AGENTS.md text (12.3); line-art counts reconciled (A.3); human-review volume made visible (`pendingReview`,
    Q22); "board" meaning asked (Q21). Note for the port in step 5: `coloringCredits.proto.mjs` keys grants by
    Checkout Session id and has no `dayMisses`, gifts, test rows or purchase lock; the spec (4.1, 5.3) keys by
    PaymentIntent and has all of them, so the prototype is a starting point, not the module.

### Checked and left as written

The ledger design (hold then settle, per-account files, LRU with the in-flight set), the two-switch rollout, the
webhook routing before `markProcessed` (`billing.js:561-567`), test mode granting nothing, deletion order and 503
handling, the D7 price-table mint guard, the pack prices and margins (A.4 arithmetic re-run), the Haiku 5.5
existence and price (public model list), OpenRouter's `data_collection: 'deny'` being compatible with OpenAI and
Anthropic routing (it filters training, not safety retention), and the model recommendation with the code default
left on Grok.

### Verdict: ready with noted risks

Ready to build steps 1 to 12 with every new flag off; step 1 (the user's Checkout header) can ship alone today.
**Not** ready to switch on `COLORING_CREDITS_PURCHASES_ENABLED` until the owner: approves the 12.3 AGENTS.md text;
settles the Stripe account question (Q1); runs the 10.4 test-mode checks and the bake-off (model cost and quality,
the `BRAND` split, Haiku's reply shape); and sizes `AI_COLORING_STORE_MB`.

Risks that remain after the fixes:
- **Policy:** selling credits contradicts today's AGENTS.md until the owner approves the new wording.
- **Stripe identity:** until a Drawesome account or public name exists, receipts, the Customer Portal and the card
  statement prefix still say Clue Kangaroo (chargeback risk); code can only fix the header and the suffix.
- **Age:** nothing verifies that the buyer is an adult or who spends; a parent-made account used by a child can
  spend credits a grown-up bought (same as Jam Pass pages today). Q5 offers friction, not proof.
- **Unverified model behaviour:** gpt-image-1-mini's real cost and line quality, Haiku 5.5 answering in the
  required shape, and the `BRAND`/`BLOCK` split are all owner bake-off results, not measured here.
- **Provider refusals:** only OpenRouter's documented 403 moderation reply counts as a refusal; any other
  provider refusal is a miss.
- **Human review:** pages are visible in the owner's room before a moderator looks; at the $20 ceiling the
  queue could reach hundreds a day.
- **Legal:** EU withdrawal-right wording, tax registration, and any prepaid-balance rules in the owner's
  jurisdiction need the owner's (or an adviser's) review.
- **Grok's safety record** in Appendix B rests on public reporting the architect did not verify further.
