# Email: the welcome email and the /admin Email page

Spec for one feature of Drawesome. Written for an engineer who has not seen the design discussion.

- Branch `wip/email` from `main` at `65cfff2` (2026-11-29).
- Owner request (2026-11-29): a very friendly welcome email with all the sign-up details when someone signs up;
  an /admin page that shows how many emails were sent per month against the Resend free tier and what is
  happening; and a way to send an email directly to a user.
- Owner setup steps (Resend account, domain, DNS in Cloudflare, key, switching it on): [docs/EMAIL_SETUP.md](../EMAIL_SETUP.md).
- Node 22: `export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH`. Port 8787 on the development
  machine is live production; the tests use 9580 to 9589.

---

## 1. What ships

1. **`server/email.js`**: Resend's REST API through `fetch` (no SDK, no new dependency), the limits, the
   durable log, the welcome rule, deletion, and the admin routes.
2. **`server/emailTemplates.js`**: three emails (welcome, a note from the team, the setup test), each
   `{ subject, html, text }`, pure functions that escape every input.
3. **`server/pocketbaseAuth.js`**: `onVerifiedRecord(listener)` (every freshly verified PocketBase record,
   never on the deletion path) and `lookupSignInProviders(token, id)` (the OAuth providers linked to the
   account, read with the account's own token).
4. **`/admin` > Email** (`src/components/AdminEmail.jsx`, `AdminEmail.css`, tab `#email` in `LiveAdmin.jsx`).
5. **Account deletion**: `POST /api/account/scrub-chat` calls `emailService.scrub(pid, verifiedEmail)` and
   answers 503 `email_erasure_failed` when it cannot, so the client retries (as every other store does).
6. **Privacy page**: names Resend, what is sent, what is kept and for how long.

Not in this round: **bulk email** (newsletters, "everyone who signed up this month"). Bulk mail to people
who did not ask for each message needs an unsubscribe link and an unsubscribe list honoured by every send
(and the `List-Unsubscribe` headers mail providers now require for bulk senders). That is the next step if
the owner wants it; the composer is deliberately one person at a time.

## 2. Switches (all server-side, read at boot)

| Variable | Default | Meaning |
|---|---|---|
| `EMAIL_ENABLED` | off | `true` switches email on. Anything else: off. |
| `RESEND_API_KEY` | empty | A Resend key. Use a **sending-only** key for `drawesome.art`. |
| `EMAIL_FROM` | `Drawesome <hello@drawesome.art>` | Sender of friendly mail: the welcome email. |
| `EMAIL_FROM_ADMIN` | `Drawesome <admin@drawesome.art>` | Sender of serious mail: everything sent from /admin, the test email, and future account notices (bans). |
| `EMAIL_SENDER_DOMAINS` | empty | Extra sender domains (comma separated) besides `drawesome.art`. Each must be verified in Resend. |
| `EMAIL_REPLY_TO` | `CONTACT_EMAIL` | Where replies go. Invalid: ignored, and the card says so. |
| `EMAIL_DAILY_LIMIT` | 100 | Resend's daily quota for the plan. |
| `EMAIL_MONTHLY_LIMIT` | 3000 | Resend's monthly quota for the plan. |
| `RESEND_API_URL` | `https://api.resend.com` | Honoured **only** with `NODE_ENV=test` (the local mock). Never in docker-compose. |

Email is on only when `EMAIL_ENABLED=true`, the key is set (no spaces, 8+ characters) and both senders are
valid. Otherwise it is off and `reason` is one of `switched_off`, `missing_key`, `bad_key`, `bad_from`,
`bad_from_admin`.

**Senders** (owner decision, 2026-11-29). The welcome email goes out as `EMAIL_FROM`; admin and test sends
(and any future account notice) as `EMAIL_FROM_ADMIN`. A sender is `Name <address>` or a bare address. It is
valid only when the address is at exactly `drawesome.art` or a domain in `EMAIL_SENDER_DOMAINS` (no
subdomain matching), it has no control character anywhere (no header injection), and the display name has no
`<`, `>`, `"`, `,`, `;`, `:`, `\` or `@` (no second address smuggled in). Reply-To is the same for both
(`EMAIL_REPLY_TO`, else `CONTACT_EMAIL`). The status carries `from`, `fromAdmin` and `senders` (kind ->
sender), and the card says which sender each kind uses. **Off means**: nothing is sent, the welcome listener is never installed, nothing about accounts
is recorded, no `DATA_DIR/email` folder is created, and every sending route answers 503 `email_disabled`.
The status card still loads (it explains why) and the composer's preview still works, so the look can be
checked before switching on. The app, sign-in and every core feature work exactly as before (the golden rule
in AGENTS.md: nothing here is required for painting).

Welcome emails also need accounts (`PB_URL`); without them there are no records, so none are sent.

## 3. Limits

Resend's free plan (checked against resend.com/docs on 2026-11-29): **100 emails a day and 3,000 a month**,
each recipient counts as one email, received emails count too, the day is a UTC calendar day, and the API
allows 10 requests a second per team. When a quota is used up Resend answers 429 with
`daily_quota_exceeded` or `monthly_quota_exceeded`.

Our counts cover only mail this server sent. Two stop lines per window:

| | Admin and test sends stop at | Welcome emails stop at |
|---|---|---|
| Rule | limit − 5 % (at least 2) | limit − 2 % (at least 1) |
| Daily (100) | 95 | 98 |
| Monthly (3,000) | 2,850 | 2,940 |

- The top 2 % is never used by us: it is headroom for mail this log never sees (a test from the Resend
  dashboard, PocketBase's own mail if it is ever pointed at Resend's SMTP, received mail).
- The owner's own sends stop first, so a busy day of manual email cannot stop new families' welcomes.
- A send **reserves** its slot before the request and releases it when Resend answers, with the check and
  the reservation in one synchronous step: two sends at once cannot both take the last slot.
- A quota refusal from Resend stops every kind until the next UTC day (daily) or calendar month (monthly).
  Resend does not document when the free monthly quota resets; if it is not the 1st, the first send of the
  new month is refused again and the stop is set again. Resend's dashboard is the final word.
- A welcome email held back by a limit is counted once per account per day as **held** and is sent on the
  account's next sign-in if that is still within its 48 hours.
- A send that never connected (connection refused, no such host, no route, connect timeout:
  `connect_failed`) cannot have reached Resend: it is a **definite** failure and does not count toward the
  limits, so an outage never blocks sending. It is definite only when every try in that attempt failed this
  way; one try that may have reached Resend makes the whole attempt unclear.
- A send with no clear answer (any other network error, a timeout, a 5xx, or a 409 about the key: Resend may
  have sent it) is counted as **uncertain** and counts toward the limits like a sent email. A later send that goes
  through under the same Idempotency-Key settles it (Resend sent at most one email for all of them), so the
  email is counted once, as sent. Counting it until then keeps us under Resend's real count, which is the one
  that refuses.
- Admin sends are also rate limited: 20 an hour in total and **3 a day to the same address**. Test sends:
  5 an hour.

## 4. The welcome email

**When.** On the first sign-in the server sees for a new account. `verifyAccessToken` (server/pocketbaseAuth.js)
already asks PocketBase's `auth-refresh` on every fresh token; its answer is the account's own record,
which carries `email`, `verified` and `created`. Every fresh verification (not cache hits, never the
deletion path) is handed to `emailService.noteAccount(record, token, profile)`, which is never awaited and
cannot change the sign-in verdict. In practice the studio's socket connects with the token right after
sign-up, so the email goes within seconds.

**Who gets one** (all must hold):

1. Email is on and the log is readable.
2. `record.verified === true` and the address is valid. (Google and Discord sign-ups are verified. An email
   and password sign-up is not until it confirms its address in PocketBase; without that it never gets a
   welcome. This is deliberate: an unverified address could be anyone's, and welcome mail to strangers is how
   a sending domain gets blocked.)
3. `created` is at or after **`firstEnabledAt`**, the moment email was first switched on (kept in the log
   for good), **and** within the last **48 hours**. Switching email on never mails the existing accounts.
4. No welcome was sent to this account id before (`welcomed[id].status === 'sent'`), none is on the wire,
   and fewer than 3 attempts failed (the next try waits 10 minutes).

**Idempotency.** Key `welcome-<accountId>-<n>`. `n` goes up only after Resend **definitely refused** the email
(a 4xx answer, or no connection at all), because Resend may remember a refused key for 24 hours, and never
while an earlier try under the key may have sent (the mark's `open` flag; the same rule holds for admin and
test request ids). A retry under the same key is built from what the first try was built from (address, name,
sign-in methods, board limits, kept on the welcome mark as `meta`), so its body is identical: a changed
display name or a PocketBase hiccup can no longer turn a delivered welcome into 409s and a "failed" mark. A 409 about the key itself
(`concurrent_idempotent_requests`, `invalid_idempotent_request`) is **not** a definite refusal: Resend holds a
request under that key which may still send, so the key stays. After a timeout or a 5xx the key stays
the same, so if Resend did send it, the retry cannot send it again. Inside one attempt, up to three tries
share the key (429 `rate_limit_exceeded`, 5xx, 409 `concurrent_idempotent_requests`, network errors; waits
of 1 s, 2 s, or `Retry-After` up to 5 s).

**What it says** (truthful to what is live on 2026-11-29, ROADMAP.md):

- Subject: `Welcome to Drawesome, <name>! Your account is ready`.
- "Your sign-up": name, email, signed in with (Google, Discord, or Email and password, from PocketBase's
  `_externalAuths` read with the account's own token; left out when PocketBase cannot say), joined (UTC),
  account ID (for support).
- "What your account gives you": saved boards ("up to 10 boards on the free plan (100 with Jam Pass)" only
  while the board limit is enforced, read live from `boards.enforced()` and `FREE_BOARD_LIMIT` /
  `JAM_PASS_BOARD_LIMIT`; otherwise no number), private rooms (only people with the link can join), host
  controls (lock, mute, remove, clear, rename, co-host for another signed-in grown-up), the gallery.
- "How kids paint safely": no account for kids, filtered chat with the automatic check, grown-up controls and
  reports.
- Links: studio, `/news`, `/events`, `/parents`, `/privacy`; how to delete the account (studio > picture >
  Account > Delete my data); reply to this email (or `/contact` when no reply address is set).
- Look: the site's paint colors as a stripe and dots, warm paper, an ink-bordered card, a pink pill button
  with an offset shadow. Tables and inline styles; a `<style>` block adds the phone layout and dark mode
  (`prefers-color-scheme` and Outlook.com's `[data-ogsc]`). No web fonts, no scripts, **no tracking pixel and no
  remote image except `https://drawesome.art/icon-192.png`**. A plain-text part with the same content.
- Addressed to the grown-up (accounts are owned by grown-ups); it never asks a child to do anything.

## 5. /admin > Email

Tab `#email`. All routes under `/api/admin/email` go through the same `adminGuard` as every other admin route
(session token or, before 2FA enrolment, the admin key in `x-admin-key`), with `Cache-Control: no-store`.

| Route | What |
|---|---|
| `GET /api/admin/email` | State and why, sender, reply-to, test address, limits and stop lines, today and this month by kind (welcome, admin, test, failed, held), 14 days, 6 months, what each kind is blocked by, the 50 newest sends, the 10 newest failures, number of known accounts, delivery-status access. |
| `GET /api/admin/email/accounts?q=` | Known accounts matching name or email (50 at most, newest sign-in first). |
| `POST /api/admin/email/preview` | `{ profileId \| to, subject, body }` → the branded email (`html`, `text`). Works while email is off. |
| `POST /api/admin/email/send` | Same plus `requestId` and `confirm: true`. A `requestId` stands for one recipient and one message: its fingerprint (16 hex characters of SHA-256 over the address, subject and words) is kept on the row, and the same `requestId` with anything else is refused with 409 `request_changed` before anything is sent. Idempotency key `admin-<requestId>-<fingerprint>`, so one key never carries two different emails (Resend would answer 409 and might already have sent the first). The same `requestId` again returns the send if one went out (`duplicate: true`); after a failure it tries again with the same body (the first attempt's greeting name), under `...-<n>` only after Resend definitely refused (after a timeout the key stays, so a send Resend did make cannot repeat); three tries per `requestId`, then 429 `too_many_attempts`. |
| `POST /api/admin/email/test` | `{ requestId, to? }` → the setup test to `to`, else `CONTACT_EMAIL`, else the reply-to address. Kind `test`, same rules; the fingerprint covers the address, and a retry reuses the first attempt's sent time and usage line (kept on the row as `meta`) so it is the very same email. |
| `POST /api/admin/email/refresh-status` | Reads `last_event` (delivered, bounced, ...) for the 10 newest sends from `GET /emails/{id}`, each cached 5 minutes, 150 ms apart. |

The card: on/off pill and the reason in plain words; two meters (today, this month) with the two stop lines
marked; a note on what the limits count; by-kind and past-month tables; "Send a test email to me"; the
composer; the recent sends (kind, status or delivery event, time, name and address, subject) with "Check
delivery status"; retention.

**Composer.** One person: pick a known account (search by name or email; only results for what is typed
now are clickable) or type an address. Subject (150), plain-text message (5,000; blank lines make
paragraphs, `https://` links become links, everything else is escaped). Preview renders the real email in a
sandboxed iframe; the confirm step names the address; Send. A typed address that belongs to a known account is
tied to that account, so deletion finds it.

**Request ids in the page.** The composer keeps one request id per message (recipient, subject and words) and
the test send one per address, until that email is sent. So after a lost answer, going back to editing (or
typing another address and then the first one again) and sending the same thing reuses the id, and the
server answers with the send it already made instead of sending twice. A changed message gets a new id.
When the server answers `request_changed` (the same draft now means another email, say the account's address
changed), the composer gives the draft a new id and fetches the preview again, so the next Send is a new
email to what is shown.

**Known accounts** are accounts that signed in while email was on (id, verified address, display name,
created, first and last seen). The composer cannot reach anyone else except by typing an address.

**Delivery status and the key.** Resend's sending-only key cannot read emails (`restricted_api_key`). That
is the key we recommend, so with it the card says delivery status lives in the Resend dashboard, and checks
again at most every 6 hours. A full-access key would show it here, at the cost of a key that can also read and
change the whole Resend account; we do not recommend it.

## 6. Data kept

Under `DATA_DIR/email/` (folder 0700, files 0600, written with temp file + rename + flush):

- `log.json`: `firstEnabledAt`; counts per UTC day (120 days) and month (24 months) by kind, failed, held and
  uncertain; sends, newest first, **90 days and 500 rows at most**: id, kind, time, recipient address, display
  name, subject, Resend id, status, error name and Resend's message (any API key in it replaced), account id,
  request id, Idempotency-Key, fingerprint, whether it is still uncertain, for a test send its sent time and
  usage line, last delivery event; welcome marks per account id for **7 days** (longer than the 48-hour window, so a
  pruned mark can never cause a second welcome); the quota stops; delivery-status access.
- `accounts.json`: known accounts, **dropped after 180 days without a sign-in**, at most 5,000 (least recently
  seen go first). Written on a 2-second timer, not on every sign-in (a row is refreshed at most once an hour).
- The API key is never written anywhere, and never logged. Console lines name only the kind and the outcome,
  never an address.
- A log or accounts file that exists but cannot be read **stops sending** (the counts could be wrong) and
  makes deletion answer 503 `email_erasure_failed` (so it is retried): a damaged `log.json` might still name
  the account, and it cannot be edited. Deletion still clears the file that can be read first, so the
  account's row in `accounts.json` goes straight away. The card says sending and deletions wait, and
  [EMAIL_SETUP.md](../EMAIL_SETUP.md) ("If the email log cannot be read") tells the owner to delete
  `log.json` (no copy kept) and restart; this month's counts start again from 0, and Resend's dashboard has the
  real numbers. Failing closed here is deliberate: deleting the damaged file automatically would also lose the
  counts the limits rely on.

Resend keeps its own copy of each email and its delivery events under its privacy policy.

## 7. Account deletion

`scrub(profileId, verifiedEmail)` removes: every send whose account id is the account's or whose recipient is
its verified address (any case); its welcome mark; its known-account row and any row with the same address.
Both files are written every time (a retry after a failed write still reaches the disk), each on its own: one
that cannot be read or written does not stop the other from being cleared, and the call then throws. The day and month
counts stay: they are numbers that name nobody. The process also remembers the id, so a sign-in during the
deletion (the token is still valid until PocketBase deletes the record) records nothing again; a welcome on the
wire when the deletion lands has its row removed when it settles. A deployment that never switched email on has
no folder and deletion creates none.

There is no browser storage in this feature, so `src/utils/wipeLists.js` is unchanged.

## 8. Hosting

Nothing about hosting changes. Resend is an outbound HTTPS API (`api.resend.com:443`); the app container
already makes outbound HTTPS calls (Stripe, OpenRouter). The Cloudflare tunnel only carries incoming traffic
and is not involved. The domain's DNS stays in Cloudflare; Resend's records are added there (EMAIL_SETUP.md).
The same is true on any other host the app moves to: only `RESEND_API_KEY` and `EMAIL_ENABLED` travel with
`.env`, and the log moves with `DATA_DIR`.

## 9. Tests

1. `node --test test/email.test.mjs` (unit): thresholds; config and fail-closed reasons; the test URL only
   under `NODE_ENV=test`; off path creates nothing; admin pauses first, welcome keeps the headroom, held
   counts; the monthly limit and two racing sends for the last slot; a quota refusal stops until the next UTC
   day; idempotency keys reused on retries, a new key only after a definite refusal, the same key after a
   timeout; the API key never on disk; welcome rules (verified, before switch-on, 48 hours, once, across a new
   process, 3 attempts); retention (500 rows, 90 days, 7-day marks, 180-day accounts); deletion; an unreadable
   log, which still lets deletion clear the accounts file, and the docs that say how to fix it; a 409 about the
   key keeps the key; uncertain sends count toward the limits and are settled by a send under the same key;
   the two senders (welcome from hello@, admin and test from admin@, allowed domains, header injection
   refused); a send that never connected is definite and uncounted, unless an earlier try may have sent; a
   welcome retry built from the first try's inputs; a definite refusal after an unclear try keeps the key; on
   an in-process server, a request id bound to its recipient and words (409 `request_changed`, the
   fingerprint in the key) and a test-send retry with the same body and key; the Privacy wording; the contact
   page as a link; template escaping of display names, addresses and ids (HTML and header injection), only the logo
   remote, dark styles, facts that follow configuration, admin text to HTML (links, no `javascript:`, no
   attribute break-out).
2. `node --test test/email.integration.mjs` (real `server.js`, mock PocketBase with `created` and
   `_externalAuths`, mock Resend; ports 9580 to 9587): off and keyless paths; admin auth on every route
   (no key, wrong key, a user token); welcome once, never for an older, pre-switch-on or unverified account, not
   again with a fresh token or after a restart, Google vs Email and password; limits (admin and test pause,
   welcome goes, then is held); composer validation, confirm, duplicate request id, the 3-a-day recipient
   limit, a refused send and its retry under a new key, three tries per request id, test send addresses,
   delivery status, its cache and a restricted key; account
   deletion wipes rows and files and keeps counts.
3. `TMPDIR=/tmp/<short> node scripts/email-ui-verify.mjs [--shots <dir>]` (after `npm run build`; ports 9587
   to 9589): the welcome email in Chromium, light and dark, 640 and 375 wide (no request but the logo, no
   sideways scroll, dark styles apply); /admin > Email at 375 and 1280 (on state, meters, tables, sends,
   failure, the composer from search to sent, no page errors) and the off state at 375; then, with the answer
   lost on the way back (the email did go out), a test send retried after typing another address and the
   first one again, and a composer send retried after going back to editing: each reuses its request id and
   Resend gets one email, not two; after a `request_changed` answer the composer's next Send carries a new
   valid id and goes out; the card names the sender of each kind.

## 10. Next

- Bulk email with an unsubscribe flow (section 1).
- Resend webhooks for bounces and complaints (needs a public endpoint and a signing secret); today a bounce is
  visible only with "Check delivery status" and a full-access key, or in Resend's dashboard.
- PocketBase's own mail (address verification for email and password sign-ups, password resets) could use
  Resend's SMTP; it would count against the same quota but not in this log (the 2 % headroom is for that).
