# Drawesome: Vision, Status & Roadmap

## What we're building
A **real-time, paint-together studio for kids and friends**, live at
**drawesome.art**. Mobile/tablet-first. Fun, safe, and self-hosted so it costs
nothing to run and the family owns all the data. An iOS app (Expo) shares the
same backend later.

**Guiding principles**
- **Anonymous-first**: you can paint immediately, no account. Sign-in only adds
  ownership, hosting, and a cross-device gallery.
- **Kid-safe**: a grown-up signs in and owns/hosts a room; per-room moderation
  (lock/clear/kick/mute); a report flow to a `/admin` portal. Real-money features
  are deliberately off.
- **Self-hosted & portable**: one folder, three Docker containers, your Cloudflare
  tunnel. Move it to any machine by copying the folder.
- **Nothing precious is lost**: room murals persist; signed-in art syncs to a
  per-account gallery.

## Current status (updated 2026-11-28) 📍
Production runs `main` at `3a82342` on a **Hostinger VPS** (moved from the home machine on 2026-11-29 18:51 UTC; images are built on the build machine and shipped, data snapshots every 12 hours are pulled home). Deployed 2026-11-29 20:44 UTC: Gift Jam Pass (on sale: 1 month $2.99, 1 year $15, one-time Stripe payments with a code to send), Resend email (built, switched off until `EMAIL_ENABLED`), the personal sketchbook (switched off, `SKETCHBOOK_ENABLED`), the season end (from Dec 31 local the Christmas extras go and Explore keeps a "Holidays 2026" link), and the advent calendar (18:46 UTC: countdown, painterly snow, 25 wrapped doors opening on each visitor's local date, 25 reviewed AI coloring pages including two Santa pages; no AI notice on the calendar by owner decision). Design specs for shipped and upcoming work
are in [docs/specs/](docs/specs/).

**Live:** the redesigned site and pen path tool; shape previews that follow the
view; labelled room paint bots (private rooms; public-room doodles off until an
admin turns them on in `/admin`); the Messy Bots clean-up game and the
`/play/messy-bots` practice room; the homepage poster painting the Mona Lisa and
two coloring pages; sharing art to X and Instagram; Wall link preview cards;
reserved bot/staff nicknames; friend codes masked in public chat; a readable
footer on every page; "Drawesome" at the top of the Jam Pass checkout page; the
drawing-bug batch (two-finger pinches leave no paint, fills shared with the
room, 8:5 replays and thumbnails, the `/live` crop following new art, symmetric
shapes, account-deletion wipe of every browser store). Paint mixing part A is live
(2026-11-26 12:13 UTC): the engine understands the new vivid model, no brush
uses it yet. Part B is live too (2026-11-28): Paint, Gouache, Oil, Palette Knife, Acrylic,
Watercolor and Wet Wash and the paint bots mix on the vivid model, so opaque paints no longer
mix to gray. Also live since 2026-11-28 19:57 UTC: the editable pen path (Done/Cancel and corner
handles; on phones its buttons dock in the bottom row and never cover Undo) and the wet-wash engine
(wetfix part A2: a new dab field, no brush preset changed yet). The engine for smoother Watercolor and Wet Wash strokes (wclook: a rimless `washSoft` stamp, so a
stroke reads as one wash and not a chain of circles) is live since 2026-11-28 22:27 UTC with no look
change; the preset switch follows no earlier than 2026-11-30 22:27 UTC, with or right after wetfix B2. Coloring-page credits are deployed
switched off (`COLORING_CREDITS_ENABLED`, `COLORING_CREDITS_PURCHASES_ENABLED`);
their safety checks already protect Jam Pass AI pages (description check,
franchise refusals, line-art check, a second image reviewer).
The "What's new" page (`/news`); a free-plan limit of 10 saved boards (100 with
Jam Pass; `FREE_BOARD_LIMIT=0` switches it off); Your rooms and Jump back in on
My studio; the events calendar (`/events`: Drawesome's public drawing days, each
with its own page and a calendar feed at `/api/calendar/feed.ics`). Six horror and gore
coloring sheets are hidden from the library; the Privacy page discloses Google Analytics
(Google signals and ad personalization off, `?ga=off` opts out). Chat in every room, public
and private, runs the strict filters (2026-11-27): emails, links, phone numbers, social
handles and contact requests are refused before anyone else sees them, and three refusals in
ten minutes pause the sender. Since 2026-11-27 08:44 UTC every message is also checked by
an AI model before others see it (Claude Haiku 5.5 through OpenRouter, zero-retention
endpoints only, the owner's dedicated key, a $20 monthly cap; the strict filters take over
whenever it cannot run). Its prompt passed a paid evaluation on hate (98 % refused) and on two
fresh held-out sets (ordinary chat 0 to 0.7 % refused).

**Built but switched off (env flags):** email through Resend (`EMAIL_ENABLED` +
`RESEND_API_KEY`, branch `wip/email`: one welcome email per new account and the `/admin`
Email page with monthly counts, a test send and one-person emails; the owner's steps are in
[docs/EMAIL_SETUP.md](docs/EMAIL_SETUP.md)); the AI paint buddy (`AI_BUDDY_ENABLED`,
needs the owner's real-key trial first), social handles
(`SOCIAL_HANDLES_ENABLED`), friend messages and the inbox (`FRIEND_MESSAGES_ENABLED`,
`INBOX_ENABLED`; staying off until the AI check runs, although they already go
through the same strict filters as room chat);
people planning events for their own rooms (`EVENT_PLANNING_ENABLED`; event
titles refuse body-word bird names without filing a report).

**Being built (one branch each, deployed as each passes its checks):** the bots' snow day on `/advent` (`wip/advent-snow`), holiday decorations (bow on the Jam Pass block, Santa hats, lights; `wip/holiday`), an ad spot on the advent pages (`wip/ads-advent`, off until AdSense ids are set; no ads for Jam Pass holders or EU/UK/CH visitors), and a design study on return visits and mouse/trackpad drawing tools. Known chat filter limits (production behaved the same
before): addresses spelled with an unusual dot such as an emoji or five full stops still pass the
filters and are left to the AI check. Designed and reviewed
([docs/specs/wetfix.md](docs/specs/wetfix.md)): wet Watercolor and Wet Wash stop
turning gray (16 strokes of 8 colors: median 6.5 % and 1 % gray instead of about 58 %
and 83 %; the worst of the tested layouts is still 44.7 % gray; ten-stroke wet scrubs no longer go black), keeping lines under them; a new
dab field, engine first after part B, presets 48 hours later, earliest
2026-11-30 19:57 UTC (48 hours after the engine went live); approved by the owner on 2026-11-27. The engine (part A2) is live; the
two preset lines (part B2) follow no earlier than 48 hours after it. Smudge is held for one more design round
(its best prototype fixes orange into blue but still grays 8-color drags). The Google ads
evaluation is done, see
[docs/ads-readiness-2026-11-26.md](docs/ads-readiness-2026-11-26.md) (not yet: the AI chat check, a
COPPA privacy rewrite, the third-party coloring sheets, ad placement off the drawing screens
and a Europe/UK/Swiss gate come first).

**Waiting on the owner:** a Drawesome Stripe account (receipts and card
statements still name the other business); the zero-retention guardrail on the chat key (Workspaces > Default > Guardrails in
OpenRouter, assigned to that key only) and a press of "Try one check" on the `/admin` Chat
checks card; the buddy's real-key trial; whether to switch on social handles and
people's own event planning;
registering a DMCA designated agent (film fan weeks wait for it); deciding the
about 930 third-party character and celebrity coloring sheets (the library is Drawesome's own
content, so the DMCA safe harbor does not cover it); the operator details and a lawyer for the
COPPA privacy notice (also needed for Google Analytics today); approving the
AGENTS.md wording for credit purchases; a legal review of chat checking
(COPPA, UK Children's Code and Online Safety Act).

## Status, what's built ✅
- **Realtime multiplayer** on one shared canvas (op relay + history replay); rooms
  persist across restarts; public `MAIN` + private invite rooms.
- **Big mobile-first studio**: huge pan/zoom canvas, brushes/colors/size/opacity,
  layers (capped), animation loop + GIF export, draggable/resizable chat, tools
  drawer + quickbar, avatar/profile.
- **Accounts via PocketBase** (Google OAuth, optional), bridged into the live
  socket; **per-room host controls** (own/host, lock/clear/kick/mute/rename/promote)
  enforced server-side and hardened (kick-ban, persistent mute, auto-unlock, no PII).
- **Coloring sheets**: a **6,294-sheet searchable library** (filename-derived
  search, no AI classifier), served from a volume with generated thumbnails; a
  studio search modal (search/preview/add); one-sheet-per-room with wipe-on-change;
  "Today's theme" (admin → holiday → daily rotation). Plus admin custom uploads.
- **Play-money "drops"**: earn by painting, spend on cosmetics; real-money OFF.
- **Monetization foundation**: adult-owned Drawesome Jam Pass ($2.99/month or
  $15/year, with legacy monthly prices honored) with Stripe-hosted checkout/portal,
  personal ad-free painting, private room benefits including Art postcards for
  invitees, child-treated room display inventory, and manual
  interstitials triggered only at saves/exports/game-round breaks. All rails are
  env-gated; Jam Pass prices are verified against Stripe, webhook state is
  durable/order-safe, payment failure has a bounded grace window, and account
  deletion queues cancellation until Stripe confirms it. Paid coins, tips,
  payouts, and child-facing purchases remain OFF.
- **Save & return**: anonymous "My Art" + a signed-in gallery synced to PocketBase
  `snapshots`.
- **Moderation**: `/admin` portal (live metrics, peak users, CPU%, event-loop lag,
  per-room activity, reports, room clear, sheet management).
- **Self-hosting**: Dockerized stack (Node app + PocketBase + cloudflared), one
  `DATA_DIR` volume + `pb_data` + `coloring-library`, a backup script, full
  portability docs.

## In-flight / next ⏳
(Tracked in the session task list; pick up here.)
- **Advent Calendar 2026 (built on `wip/advent`, not deployed yet)**: `/advent` with 25
  gift-wrapped canvases on easels, a coloring page a day from December 1 to 25 (print,
  download, color it alone / with friends / in a public room), a homepage banner with a
  Christmas countdown, painterly falling snow on the homepage and info pages, and the
  whole season switching itself off on December 31, leaving one "Holidays 2026" link under
  Explore to the archive (admin override in `/admin`). Pages come
  from 25 owner-written scenes in four styles through the AI coloring pipeline and its two
  image reviews, $15 cap. Must be deployed and day 1 published before 2026-11-30 10:00 UTC
  (Dec 1 in UTC+14). Spec: [docs/specs/advent.md](docs/specs/advent.md); operator steps in
  RUNNING.md ("Advent Calendar").
- **My sketchbook** (built on `wip/sketchbook`, 2026-11-29; [spec](docs/specs/sketchbook.md)):
  a signed-in person's own sketchbook at `drawesome.art/ist?=<name>`, managed at
  `/me/sketchbook`: saved art and photos of paper drawings (re-encoded without metadata),
  every page private until made public after a two-model AI check (fail closed), a
  paper-and-spiral viewer that loads the current page plus three and then one at a time,
  share link/QR, reports and moderator actions. Ships inert (`SKETCHBOOK_ENABLED` unset);
  public pages also need `SKETCHBOOK_CHECK_OPENROUTER_API_KEY` after the owner's paid
  evaluation of the check (spec 19.2). Not deployed.
- **Gallery autosave + live cross-device verify**, the signed-in `snapshots`
  sync is wired but needs verification against a live PocketBase + a "My Gallery"
  view and autosave-on-save polish. (#36)
- **New-room modal**: Blank canvas / Today's theme / Pick a coloring sheet, plus
  a **copyable short join link** to text a friend. (requested, not yet built)
- **Admin: set Today's theme**, endpoint exists (`POST /api/admin/sheet-theme`);
  needs a button in `LiveAdmin`.
- **Harden WS auth transport**, move the token out of the `/ws` URL (first-message
  auth or subprotocol), register the message listener synchronously, keep the token
  in a ref so hourly refresh doesn't force a reconnect, and add a full owner-reclaim
  path beyond auto-unlock. (#40)
- **Watermark swap (done)**: all 6,294 sheets carry the site's own drawesome.art
  mark. (#41)

## Deferred / future 🔭
- **Apple sign-in**: PocketBase supports it; needs the $99/yr Apple Developer
  Program + a Services ID. Google ships first.
- **iOS app**, the Expo target under `mobile/` shares the PocketBase backend.
- **A real economy**, explicitly NOT without legal review. In-app purchases,
  creator payouts, and cashable tips involve minors + money = app-store rules,
  COPPA, and money-transmission obligations. A safe **play-money** "drops" stand-in
  is what ships.
- **Coloring sheets at scale**, move sheet images to a CDN/object store + signed
  URLs if the library grows well beyond ~6k or traffic spikes.

## Key product decisions (the "why")
- **PocketBase over Supabase**, the repo originally shipped a (dormant) Supabase
  backend; we switched to self-hosted PocketBase to avoid a monthly bill + a 1 GB
  storage cap that collides with the coloring-sheet library. The Supabase schema
  remains under `backend/supabase/` as reference only.
- **Tunnel in the Docker stack**, cloudflared runs as a compose service so the
  whole thing is one command + portable. Its public hostnames must point at the
  **service names** (`app:8787`, `pocketbase:8090`), not `localhost`.
- **Filenames, not a classifier**, the coloring-sheet filenames are descriptive
  English, so search is free and instant; no vision model needed.
- **Owner-confirmed content**, the 6,294 sheets are the owner's and carry the
  site's own drawesome.art mark.
