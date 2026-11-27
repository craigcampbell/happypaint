# Spec: Google ads ready to switch on (AdSense only), on the owner's decisions

Feature key: `adsready`. Repository `/home/craig/Projects/happypaint-release-20260929`.

Revision 2 (2026-11-26), after the adversarial review (`design-scratch/adsready/review.md`). Section 14 lists every
finding and what changed. The pre-review text is kept at
`design-scratch/adsready/adsready.before-review.md`.

Base: `main` at `73d29bc` (2026-11-26, "Record the owner's ads decisions"). Production runs `636d825` or later.
`path:line` references are valid at `73d29bc`. `wip/chat` merges first (section 11, step 0) and `wip/pen` rewrites
about 1,550 lines of `App.jsx`, so this spec names `App.jsx` and `server.js` spots by the code to search for (a
function, a variable, a class name). Line numbers are hints only.

Read with: `docs/ads-readiness-2026-11-26.md` (the evaluation, verdict "not yet", the owner's decisions), the research
digest (`scratchpad/ads/digest.txt`), `docs/specs/chat.md` on branch `wip/chat` (the always-on chat check this spec
couples to).

Work in progress this spec builds on:

- `wip/chat` (37 commits, being merged): `server/chatCheck.js` exposes `state()` returning `{ mode, reason, since }`
  with `mode` `'legacy' | 'filters' | 'checked'` [read: `wip/chat:server/chatCheck.js:324-368`]. It also changes
  `fileReport`, the `connected` payload, the "Ad-supported" hint in `App.jsx`, `PrivacyPage.jsx`, `SafetyPage.jsx`,
  and adds the `/inbox` route. **It merges before any step here** (step 0). It branched before `636d825`: its diff
  removes the Google Analytics paragraph from `PrivacyPage.jsx`. The merge keeps that paragraph.
- `wip/pen`: rewrites much of `App.jsx`. This spec's `App.jsx` edits are small and named by code (5.2).
- `wip/brushmix-b`: touches `src/data/news.js` only (the content of placement F). No conflict.
- `wip/bugs` is merged: `src/utils/wipeLists.js` is on `main`.

How to read the evidence tags:

- **[read]** I read the cited lines at `73d29bc` (or on `wip/chat` where named), or a saved Google page in
  `scratchpad/ads/text/`.
- **[ran]** I ran it in a scratch build of `main` with dummy AdSense ids (`ca-pub-0000000000000000`), under
  `scratchpad/design-scratch/adsready/`. Every request to a non-local host was aborted or answered by a local stub.
  The only outside host the pages tried was `pagead2.googlesyndication.com`. Nothing reached Google, production or
  `drawesome.art`.
- **[web]** A public Google help page, read on 2026-11-26 (saved copies in `scratchpad/ads/text/`).
- **[design]** New behaviour this spec introduces.
- **[inference]** My judgement, not a measurement or a quoted rule.

This is not legal advice. Every legal sentence below is a draft for the owner's lawyer.

---

## 0. The owner's decisions this spec implements (final)

1. **Coloring sheets stay**, third-party ones included. No ad shows in a room whose current sheet looks
   third-party. The production `index.json` is never edited; detection is server-side and used only for ads.
2. **Ads go in public rooms and free rooms**, free private rooms included. Never in a room covered by a Jam Pass
   (private rooms, and public rooms people share through invite links), never for a Jam Pass holder. Placements
   should "somehow fit" in those rooms.
3. **The operator is Steady Steps Parenting.** Its legal form, postal address, phone and email are not known yet.
   The owner typed "steadystepsparenting?", so the exact public spelling is also unconfirmed. Nothing with
   placeholder operator details can be published.

## 1. Summary and non-goals

### Plainly, for the owner

On phones and tablets there is **no compliant ad placement inside a room** [inference, from section 2]. The drawing
screen fills the phone, and Google wants 150 px between an ad and a game area. The two sheets the first draft used
(the Rooms list and the Replay screen) are tool and navigation screens, which Google does not allow ads on. So:

- **Public rooms** earn from their **public watch page** (`/live/<CODE>`, placement D), on at launch.
- **Free rooms, public and private**, earn from a **desktop side column** beside the canvas (placement C), only on
  large computer screens with a mouse. It is built but **off at launch**. Switch it on after a few clean weeks.
- **What's new** (`/news`, placement F) carries one unit, on at launch.

Ad views will be low. Jam Pass will earn more than ads.

### What ships

1. **Three placements that meet Google's rules** (section 2.3). Today's banner above the canvas is removed.
   - **C. Desktop side column**: one 160×600 unit at the top left of a room, 150 px from the canvas. Desktop tier,
     no touch screen at all, window at least 1366×680. Built, **off at launch**.
   - **D. Public watch page** `/live/<CODE>`: one 300×250 unit at the end of the page. On at launch.
   - **F. What's new** `/news`: one 300×250 unit after the first month. On at launch.
2. **No ads** on the Rooms sheet, the Replay sheet, My studio, Drawing events, calendar event pages, the home page,
   the Wall, the gallery, artist studios, sketchbooks, the chat panel or the trust pages (section 2.4).
3. **One server-side eligibility module** (`server/adEligibility.js`). The client asks it at the moment of each ad
   request, and the server pushes a removal when a room stops qualifying (section 3.7).
4. **The ad code fixed.** Tag for age treatment = child, non-personalized ads, restricted data processing on every
   request. Label exactly "Advertisements". Fixed-size boxes reserved before the request. One request per screen
   visit. Never covered: overlays are kept off the unit by layout, and a watcher removes the unit if anything still
   lands on it. AdSense ids are runtime settings: no rebuild to switch on or off.
5. **Region gate**: no ad script for the EU, EEA, UK, Switzerland, the EU outermost regions, nearby territories and
   unknown countries (3.5).
6. **Kill switches** in `/admin` (instant) and one env hard-off.
7. **`/ads.txt` with several publisher ids** and an optional `google-adsense-account` meta tag.
8. **Compliance**: a full privacy rewrite, a Terms page, an About line, server-rendered trust pages, real 404s, room
   codes out of Google Analytics, one audience signal, privacy links where children type, a nickname field, and a
   rewritten `MONETIZATION.md` "Advertising" section.
9. **The legal lock** (6.1): the new notice, the Terms page and the operator details live only on the server. They
   are served only when every operator field and every legal decision is filled and passes the same check that
   `npm run release:legal` runs. Ads cannot run before the new notice is live.

### Non-goals (v1)

- Ad Manager, GPT display units, the H5 game interstitial (`NaturalBreakAds`). The code stays dormant and unmounted.
- Ads for visitors in the EU, EEA, UK or Switzerland, or a consent tool.
- Auto ads, anchor, vignette, side-rail or any overlay format.
- Any ad on a phone or tablet inside a room.
- Removing or relicensing third-party coloring sheets (owner's decision).
- Holding Wall posts for review (a separate spec; it would unlock `/events`, `/wall` and `/gallery`).
- Parent dashboards or a verifiable parental consent flow (also a non-goal of `wip/chat`).
- A consent banner, personalized ads, remarketing, any Google Ads tag on the site.

### Rejected alternatives (one sentence each)

- *Keep the banner above the canvas and add space*: 150 px of dead space above every phone canvas, and still a
  "game play screen where users are continuously interacting" [web, 11035030].
- *The Rooms sheet (A)*: a navigation screen, and its box moved up to 787 px after the request (2.4).
- *The Replay sheet (B)*: a tool screen whose first render is an empty state, and its box moved 333 px (2.4).
- *A new "Today in this room" content sheet*: a screen made mainly to carry an ad [inference]; revisit only if such a
  sheet earns its place for drawing first.
- *Hide a covered unit with `visibility:hidden` or `display:none`*: AdSense lists "Hiding ad units at anytime" and
  "where content covers ads" as techniques to avoid [read: `as_1354736.txt:14-16`].
- *Serve in-room ads from a same-origin iframe*: AdSense forbids targeting manipulation "using hidden keywords,
  IFRAMEs, or any other method" [read: `as_1354736.txt:20`].
- *Let the client decide eligibility*: region, passes, reports and the chat check state live on the server.
- *Keep the AdSense ids in `VITE_*` build variables*: every on/off change would need a rebuild.
- *Collapse an unfilled unit*: a visible collapse is a layout shift; the box keeps its size (R5).
- *A deny-list of names only for third-party sheets*: a 300-title sample of what it passed still held about 3%
  third-party sheets (3.3).
- *Enumerate every place that changes a room's sheet and push from each*: about 15 places; one missed push leaves a
  stale plan. A hook in `broadcast()` plus a 5-second sweep catches all of them (3.7).

---

## 2. Placements

### 2.1 Today's room UI, measured [ran]

Unchanged from revision 1. Scratch build of `main`, five sizes: 375×812 and 390×844 (touch, phone tier), 768×1024
(touch, phone tier: portrait is never tablet), 1024×768 (touch, tablet tier), 1440×900 (mouse, desktop tier).

| Size | Tier | Today's banner (ad box) | Banner to canvas | Canvas stage | Chat panel open |
|---|---|---|---|---|---|
| 375×812 | phone | 28,75 320×50 | **9 px** | 0,134 375×678 | 8,328 359×400 |
| 390×844 | phone | 35,75 320×50 | **9 px** | 0,134 390×710 | 8,360 374×400 |
| 768×1024 | phone | 224,75 320×50 | **9 px** | 0,134 768×890 | 8,592 752×348 |
| 1024×768 | tablet | 352,75 320×50 | **9 px** | 0,134 1024×634 | 8,336 1008×348 |
| 1440×900 | desktop | 396,72 320×50 | **9 px** | 0,131 1112×769 | 1088,544 340×344 (floating) |

- The banner is 9 px above the canvas at every size. Layout shift at 5 s with the banner filling: 0.16-0.18 on
  phones, 0.14 at 768 and 1024, 0.06 on desktop, 0.49 in a private room on desktop (the top bar also wraps).
- The welcome card's backdrop and every sheet's backdrop cover the banner.
- The banner re-requests on every socket reconnect: `showRoomBanner` needs `mp.connected`, and `useMultiplayer`
  sets it false on every drop [read].
- Draw & Guess: the round reveal is timed (4.2 s); the match podium sits inside the canvas paper (0 px) for 9.5 s.
- `/me`: the current unit starts at height 0 and opens on fill, moving "My boards" by 142 px.

### 2.2 The rules every placement meets [design]

| # | Rule | Why |
|---|---|---|
| R1 | At least **150 px** between the ad box (label included) and the drawing canvas or any game area **while it can be drawn on**. | "at least 150 pixels between the ads and the edge of a game" [web, 1346295]. |
| R2 | At least **64 px** between the ad box and any button, link, input or tab that can be hit. No link of ours is placed near a unit (the old upsell line is gone). | Google bars ads "adjacent to navigational or other action items" [web, 11035030]; 64 px is a child's fingertip plus margin [inference]. |
| R3 | Never on a screen whose main focus is chat; never inside or beside the chat panel. | "Ads in private communications" [web, 1346295]. |
| R4 | **Never covered.** (a) Layout keeps every overlay off the unit (C: overlays start at the workspace; D, F: the site nav is not sticky on those pages, the page-ink tray hides while the box is in view). (b) A watcher (5.2) checks the box on every mutation and frame. If anything lands on it, the unit is **removed** (not hidden); the box keeps its size and shows the tip; the unit never comes back in that screen visit. | "Implementing AdSense ad code in a way that covers content or where content covers ads", and "Hiding ad units at anytime (e.g., display:none)" [read: `as_1354736.txt:14-16`]. |
| R5 | A fixed-size box (label + unit), reserved before the request. A fill never changes its size. `data-ad-status="unfilled"`: the `ins` gets `display:none` and the box shows a quiet tip (plain text, no link). `"unfill-optimized"` counts as **filled**: label kept, no tip, an incident posted (the owner turns that setting off). | Google documents hiding unfilled units this way, and says `unfill-optimized` means the unit "is now optimized by AdSense" [read: `as_10762946.txt:28-47`]. |
| R6 | One ad request per **screen visit**, started by the visitor's own action (opening the page, entering the room). Never on a socket reconnect, re-render, timer, resize, returning tab or a plan that turns on again. A removed unit never returns in that visit. | "not permitted to refresh a page or an element of a page without the user requesting a refresh" [web, 1346295]. |
| R7 | The label reads exactly **Advertisements**, above the unit, 11 px, nothing else on that line. | Only "Advertisements" or "Sponsored Links" [web, 1346295]. |
| R8 | A unit is requested only when the server says yes **at that moment** (3.7). | One place for every policy, region and safety rule. |
| R9 | No unit in a window without browser navigation (`display-mode: standalone` or `fullscreen`). | No ads in windows "that lack navigational controls" [web, 1346295]; whether an installed web app counts is unconfirmed, so fail closed. |
| R10 | A page unit mounts only after the page has **settled** (every block above the box has its data or has failed; each placement names its condition), and only if the box then sits **entirely below the visible part of the page**. After it mounts, nothing above it changes height except by the visitor's own action. Otherwise no unit in that page view. | A late box never moves anything the visitor can see [design]. |
| R11 | At most one unit per screen. | Thin content [inference]. |
| R12 | Fixed sizes only: 300×250 (D, F) and 160×600 (C). No responsive units. | R5 needs a known size. |
| R13 | Only on screens whose main content is publisher content or the picture the visitor came to see. Never on screens used for navigation, alerts, account management, tool panels, saving, exporting, loading or leaving. | "We do not allow Google-served ads on screens … used for alerts, navigation or other behavioral purposes", and no ads on "dead end" screens [read: `pp_11112688.txt`; `as_48182.txt:110`]. |
| R14 | No unit while a drawing surface is active on that screen. On pages with page ink (`/news`), turning on doodle mode removes the unit for that page view (box keeps the tip). | R1 applied to the page-ink overlay [design]. |

### 2.3 Accepted placements

Distances are edge to edge, from the box that holds the label and the unit. "Measured" values come from a prototype
that injected the box into the scratch build [ran].

#### C. Desktop side column (in rooms; built, off at launch)

- **Where:** a 326 px column on the left of the studio: 16 px margin, the 160×600 unit with its label (a 160×620
  box at x=16, **y=16**), then a 150 px strip with nothing in it. The studio workspace (top bar, canvas, floating
  controls) starts at x = 326. The top bar is inside the workspace, so the column's top is empty [ran:
  `v2/shots/side-d1366.png`].
- **When the column exists:** desktop tier (`data-layout="desktop"`), `matchMedia('(any-pointer: coarse)')` false
  (no touch screen at all, so touchscreen laptops are out), window at least 1366 px wide and 680 px tall, and the
  `connected` frame's preview says `side` is possible. Decided once, while the join curtain still covers the canvas,
  so the canvas never resizes in view. It stays for the whole room visit (a later "no" leaves the column with the
  tip). If the window shrinks below the minimum, the column goes and does not return in that visit.
- **Distances (re-measured, box at y=16)** [ran: `v2/proto-side.mjs`, `v2/side-results.json`]:

  | Window | Box | Canvas | Nearest control | Stage | Fits on screen |
  |---|---|---|---|---|---|
  | 1366×768 | 16,16 160×620 | 150 px | 158 px ("Studio ⋮"), 179 px ("Send a reaction") | 326,105 712×663 (top bar wraps to 105 px) | yes, bottom at 636 |
  | 1440×900 | 16,16 160×620 | 150 px | 158 px ("Studio ⋮"), 264 px | 326,105 786×795 (wraps) | yes |
  | 1920×1080 | 16,16 160×620 | 150 px | 158 px ("Studio ⋮"), 292 px ("Home") | 326,53 1266×1027 (no wrap) | yes |

- **Covering, measured** [ran]: with the Rooms sheet open, its backdrop covered all 9 test points of the box at all
  three sizes. With `left: 326px` on `.modal-backdrop, .confirm-overlay, .tools-backdrop, .hype-layer`, none of the
  9 points was covered (`v2/shots/side-d1366-rooms-offset.png`). So step 9 applies that offset to every fixed
  overlay in the studio, and a CSS scan test keeps the list complete (10.1).
- **When the request is made:** once per room visit, when the shared history is on the canvas (`joinStep >= 3`) and
  the tab is visible. The client sends `ad_plan_req`; only a fresh "yes" mounts the unit (3.7).
- **Cost:** the canvas loses 326 px of width (1112 → 786 px at 1440 with the rail open, −29%), and the top bar wraps
  to two rows at 1366 and 1440.
- **Why off at launch:** it is the only unit on screen while someone draws. It meets the 150 px game distance, but
  Google lists "a game play screen where users are continuously interacting" among places to keep ads apart from
  [web, 11035030]. Switch on after a few weeks with no policy notices (open question 3).
- **Chat stays away:** the desktop chat panel is anchored bottom-right (`src/studio-layout.css:325`), at least 900 px
  away; any drag is clamped to x ≥ 326. Ambient chat lines and every bottom-left floating control anchor to the
  workspace. The save toast is top-centre of the workspace.
- **Private rooms:** C shows in free private rooms too, per the owner's decision, while the admin switch "Ads in
  private rooms" is on. The chat panel is never beside it, and a private room's main focus is the shared canvas,
  not messaging [inference].

#### D. Public watch page `/live/<CODE>` (a public room; on at launch)

- **Where:** `PublicWatch.jsx`, the last element of `<main>`, after the paragraph "Public rooms are open to
  everyone…"; 48 px above the label and below the unit. `/live` serves only listed `kid_safe` rooms
  (`PublicWatch.jsx:1-10`) [read].
- **Distances (measured, confirmed by the reviewer):** nearest link 122 px at 375 and 390 ("Join and draw →",
  "Browse every room →"), 102 px at 768, 96 px at 1024, 126 px at 1440. The mural (read-only, no input) is
  ≥ 300 px above. The box starts below the first screen at every size.
- **Settle condition (R10):** the room list answered (`loaded`), the spectate probe finished (`status === 'live'`),
  the sketchbook-link fetch finished, and the plan answered. Sketchbook rooms never get ads (E8), so the link line
  never sits above a unit.
- **Height reservation:** the "nobody painting / N painting" block toggles with the 10-second poll today
  (`nobody` in `PublicWatch.jsx`). It always renders once `loaded`, with a fixed `min-height` equal to the taller of
  its two variants, so the poll never moves the box.
- **When:** once per page view. The live mural never triggers a request.
- **Re-checks while showing** (review finding 6): the server pushes `ad_plan` with `live: null` over the spectator
  socket the page already opens (`LiveRoomCanvas`, `/ws?room=CODE&spectate=1`) whenever the room stops qualifying:
  a third-party sheet, a bot, a report, a flag or hide, a title change, the chat check stopping (3.7). The unit is
  removed and the box shows the tip for the rest of the page view.
- **The site nav is not sticky** on this page while a box is planned (R4), so the box never scrolls under it.

#### F. What's new `/news` (on at launch)

- **Where:** after the first month's section (`.news-month`), 48 px gaps.
- **Distances (measured):** ≥ 179 px from any link at every size; below the first screen at every size.
- **Settle condition (R10):** none: the page is static (`src/data/news.js`). The box is reserved in the first render
  when the boot plan already said yes; otherwise R10 decides.
- **Page ink:** `/news` has the page-ink tray (`PageInkWorkspace`). The tray hides while the box is in the viewport
  (IntersectionObserver on the box, with the viewport as root), and turning on doodle mode removes the unit (R14).
- **The site nav is not sticky** on this page while a box is planned (R4).
- **When:** once per page view. No room data, so no live re-checks; a unit stays until the visitor leaves.

### 2.4 Rejected placements

| Placement | Measured or read | Why rejected |
|---|---|---|
| Today's banner above the canvas | 9 px from the canvas; CLS 0.06-0.49; covered by backdrops; on screen with chat; re-requested on reconnect [ran, read] | R1, R3, R4, R5, R6. |
| **A. The Rooms sheet** ("Drawing rooms") | A list of rooms with Join buttons. "Your rooms" loads after the sheet opens, so a box placed in the first render moved 67 px (one room, slow answer; CLS 0.035) and 787 px with six visited rooms (CLS 0.35), ending below the first screen [ran, reviewer: `review/measure*.json`]. "Your rooms" also shows other rooms' unchecked pictures, private titles and the viewer's last chat lines [read: `MyRooms.jsx:137-158`]. | R13: a navigation screen; "placements that are intuitively meant for navigation" [read: `as_48182.txt:110`]. Google warns that ads placed under a site heading "might be mistaken for links or listings" [read: `as_1346295.txt:82`]; a box between room cards has the same problem [inference]. R5 and R10 fail. |
| **B. The Replay & Timelapse sheet** | First render always shows "No replay snapshots yet…" because `count` reads decoded images only (`ReplayPlayer.jsx:75`); the box then moved 333 px at 375 and 338 px at 1440 [ran, reviewer]. Replay frames live on the device (IndexedDB) and keep drawings a moderator hid long ago [read]. | R13: a tool screen (export, share, remix) with no publisher content; R5 fails; device replay escapes the report rule. |
| **E. My studio `/me`** | An account dashboard (plan, boards, settings). Its current unit opens on fill (142 px shift). | R13: account management. Today's `SiteSponsorSlot` is removed. |
| **G. Drawing events `/events`** | `FreshFrom` shows up to six Wall posts right after "happening now" (`EventsPage.jsx:320-321`, `:130-143`); both render only after `/api/calendar` answers [read]. | Unreviewed Wall drawings on the page, the same reason `/wall` and `/gallery` have no ads; no stable anchor in the first render (R10). Revisit with the Wall review spec. |
| Calendar event pages `/events/<id>` | Show up to 60 Wall posts for the event (`CalendarEventPage.jsx:95`) [read]. | Same as G. |
| Join curtain (`joinStep` 0-2) | Covers the stage until history lands | A loading screen; the canvas appears where the ad was (R1 = 0 px). |
| First-visit welcome card | One button, the main action | R2, R13. |
| Draw & Guess round, reveal, podium | Podium inside the canvas paper (0 px); reveal 4.2 s; podium 9.5 s; next match starts by itself | R1, R6. |
| H5 game interstitial (`NaturalBreakAds`) | Fires after saves, exports, round ends | Ad Manager only; the owner chose AdSense only. |
| Chat panel, chat-first screens, `/inbox`, `/messages` | — | R3. |
| Tablet side column | 25 px from "Zoom out" at 1024×768 [ran] | R2, touch input. |
| Phone or tablet anywhere in a room | The stage fills the screen below the 56 px top row | R1 needs 150 px of dead space; R13 for every sheet. |
| Save, export, "Saved!", leaving a room | — | R13: "Thank you", "Exit" screens [read: `pp_11112688.txt`]. |
| Home page, trust pages | — | First impression of a kids' site and the pages a parent and a reviewer read [inference]. |
| `/wall`, `/gallery`, `/studios`, artist studio pages and rooms | — | Unreviewed Wall posts; studios depend on an optional event tag for memorial detection (E8). |
| Sketchbook pages, `/draw`, the homepage poster | — | Personal drawing surfaces (R1). |
| Anchor, vignette, side rail, Auto ads | — | Overlay formats; the tripwire treats them as an incident. |

### 2.5 Ad views (qualitative, no production data) [inference]

- **Phones and tablets in rooms:** none, by design.
- **C (desktop rooms):** zero at launch. When switched on, one per desktop room visit with a mouse and a large
  window. Desktop is a minority of a mobile-first audience.
- **D (`/live`):** one per watch-page view. Most come from the home page's live rooms. Modest.
- **F (`/news`):** one per page view, read mostly by parents and teachers. Small.

With child treatment, fill and rates are also low (evaluation, "Money").

### 2.6 Exact copy

- Label: `Advertisements` (R7). Screen readers: `<aside aria-label="Advertisements">`.
- **No upsell link** beside or under any unit (review finding 15).
- Unfilled box tip (R5), one of: "Tip: pinch to zoom in for tiny details." "Tip: Step back shows your whole
  picture." "Tip: the eraser has sizes too." Plain text.
- My studio plan card (`MyStudioPage.jsx`, search "Free rooms show one small ad"): "Draw in any room for free. A few
  screens show an ad, never over the canvas or in chat."
- Home page plans (`HomePage.jsx`, search "Rooms show one small ad"): "A few screens show an ad".
- Pass benefits stay: "No ads for you, in any room" and "No ads for everyone you invite to your room"; My studio's
  "…or for anyone you invite to a room you host" stays, because E7 now covers co-hosts too.
- The room's "Ad-supported" hint under the room name (search `adSupportedRoom` in `App.jsx`) is removed.

---

## 3. Eligibility: one server-side place

### 3.1 The module

`server/adEligibility.js` (new, pure: no I/O, no clock of its own) [design]:

```js
createAdEligibility({
  settings,        // () => adSettings.get()
  chatState,       // () => ({ mode: 'legacy'|'filters'|'checked', since })  (chatCheck.state)
  legalLive,       // () => boolean (6.1)
  isEntitled,      // (profileId) => boolean  (billing.isProfileEntitled)
  accountsConfigured,
  openReport,      // (code) => boolean: any report for this room with status !== 'resolved'
  sheetScreen,     // (sheetId) => { ok, why }  (server/adSheetScreen.js)
  titleOk,         // (title) => boolean
  communityEvent,  // (id) => { sensitive } | null
  calendarEventNow,// (room) => { sensitive } | null
  botOpsIn,        // (room) => number (cached per history generation)
  now,             // () => ms
}) → {
  roomOk(room)                   → { ok, why[] }        // E7-E13, room level, shared by C and D
  viewerOk(viewer)               → { ok, why[] }        // E4-E5
  siteOk()                       → { ok, why[] }        // E1-E3, E6
  plan(placement, viewer, room?) → Unit|null            // all of the above for one placement
}
// viewer: { profileId|null, auth: 'none'|'verified'|'unverified', regionOk: boolean }
// Unit: { slot: '1234567890', size: [300, 250] }
```

Reasons (`why`) go to logs and `/admin` only, never to a client.

### 3.2 The rules (every one must pass)

| # | Rule | Source of truth | Reason code |
|---|---|---|---|
| E1 | AdSense client id set (`ca-pub-` + 16 digits) and this placement's slot id set | `ADSENSE_CLIENT`, `ADSENSE_SLOT_*` (9) | `not_configured` |
| E2 | Hard-off env not set; master switch on; placement switch on | `ADS_FORCE_OFF`, `.ad-settings.json` | `switched_off` |
| E3 | The privacy notice v2 is live | `legalLive()` (6.1) | `notice_not_live` |
| E4 | Viewer holds no Jam Pass, **and** did not send a token that failed to verify | `isEntitled(viewer.profileId)`; `viewer.auth === 'unverified'` fails | `viewer_pass`, `viewer_unverified` |
| E5 | Viewer's region allowed | `viewer.regionOk` (3.5) | `region` |
| E6 | The AI chat check is running: `mode === 'checked'` and `now - since ≥ 5 min` | `chatCheck.state()` (3.4) | `chat_check` |
| E7 | Room not covered by a Jam Pass: neither the owner nor any co-host holds an active pass, **any audience** | `roomCoveredByPass(room)` (3.6) | `room_pass` |
| E8 | Room kind allowed: audience `kid_safe`, or `friends` while `privateRooms` is on. Not `artist_public` (studios), not a sketchbook (`room.sketchbook`), not finger paint (`room.fingerPaint`), not a Messy Bots game (`botPrefs.gameRoom`), not a solo practice room (`botPrefs.soloKey`), not `room.adsBlocked` | room state | `room_kind` |
| E9 | No open report on the room; no moderation hold (`room.adHoldUntil > now`, persisted; 3.9) | `reports`, `room.adHoldUntil` | `report_or_flag` |
| E10 | Not a sensitive event: the room's community event (`room.gallery.event`) or the calendar event holding it now is `sensitive` | `getCommunityEvent(id).sensitive`; new calendar field `sensitive` (5.1) | `sensitive` |
| E11 | No machine-made content: no bot in the room, no bot strokes in the history, no paint buddy active, no AI page (`sheetId` starting `ai_`) | room state | `machine_made` |
| E12 | Room title passes the word scan | `scan(room.title)` | `title` |
| E13 | Current sheet passes the third-party screen (no sheet passes) | `sheetScreen(visibleRoomSheet(room))` (3.3) | `sheet` |

- C uses E1-E13 with its own placement switch. D uses E1-E13 for the watched room. F uses E1-E6.
- The client adds R9 (standalone), C's tier, pointer and window test, and R10.
- Why studios are out (E8): memorial and sensitive studios are recognised only by an optional event tag, so a
  memorial studio made without the tag would get ads (review finding 18). Studios can return when the tag is
  mandatory.

### 3.3 The third-party sheet screen (`server/adSheetScreen.js`) [design, measured]

The production index is never edited and never read by anyone but the running server. At boot the server already
loads the index to serve `/api/coloring-sheets`; the screen runs over that in-memory copy once and keeps a
`Map(sheetId → { ok, why })`. A sheet passes only if all four layers pass:

1. **The index's `ip` field is empty.** Any value fails, false positives included ("adorable" tagged as Dora).
2. **No listed term matches**, on whole words of the id, title and search words. The list is
   `server/data/adSheetTerms.js`: franchises, characters, brands, real people, horror villains. Most entries are
   names or multi-word phrases. **Some single words that are also ordinary English are listed on purpose** because
   they mostly mean a character (stitch, wednesday, trolls, plankton, tangled, venom, joker, hulk, pooh, goofy,
   avatar…). That fails closed. On today's index those ordinary words are the only reason for 48 failures (avatar 20,
   hulk 18, pooh 7, goofy, plankton and tangled 1 each), and only one is clearly harmless ("Santa Tangled In
   Christmas Lights") [ran]. Ordinary words that are rarely a character (rose, up, peach, chase, poppy, frozen, cars,
   woody, brave) are listed only in multi-word forms.
3. **No unknown word in the title.** A title word that is not a lowercase dictionary word, not a number and not on a
   short list of common proper nouns (holidays, months, days, zodiac signs, places, `santa`, `kawaii`, `chibi`…)
   puts the sheet in a **review queue**, and it fails until a moderator allows it. `patrick` counts as known only
   after `st` or `saint`. The dictionary ships in the repo as `server/data/adSheetWords.txt`: the lowercase entries
   of SCOWL (the `wamerican` list), with SCOWL's copyright and permission notice in
   `server/data/adSheetWords.LICENSE` (the licence requires that notice; it is not public domain) [read:
   `/usr/share/doc/wamerican/copyright`].
4. **No moderator deny**, and, when `requireReviewedSheets` is on, a moderator allow. Decisions live in
   `DATA_DIR/.ad-sheet-review.json` (`{ version: 1, sheets: { [id]: { decision: 'allow'|'deny', by, at } } }`),
   written atomically. `/admin` → Ads shows the queue sorted by how often each sheet is installed in a room (counted
   in memory), with the picture and Allow / Deny.

`ai_` sheets and ids missing from the index always fail. A room with no sheet passes E13.

Re-measured on the public index the research stream saved from the live API (`scratchpad/ads/coloring-index-public.json`,
6,294 sheets; `v2/sheets-v2.mjs`, `v2/sheets-v2-result.json`) [ran]:

| Layer | Sheets failed | Examples |
|---|---|---|
| 1. `ip` field | 770 | Italian Brainrot 147, Sanrio 63, Disney 60, Spider-Man 52 |
| 2. terms (not already in 1) | +266 | Elon Musk 21, Avatar 20, Grinch 20, Winnie the Pooh 20, BLACKPINK 19, Ronaldo 19, LEGO 18, Keroppi 18, Hulk 18, Zootopia 16, Pac-Man 11, ZOMBIES 4 |
| 3. unknown title word (review queue) | +365 | Frankenstein 22, Henry 20, Columbus 20, Larry Ellison 19, Selena Gomez 18, Bolofofos 14, Patrick 9, Cinamoroll 5, Rudolph 5, Charmander 4 |
| Passing (ads allowed) | **4,893 (77.7%)** | — |

What changed since revision 1 (finding 17): terms added (`avatar`, `nightmare before christmas`, `jack skellington`,
`sally and jack`, `brain rot`, `zombies 2/3/4`, `dawn of the vampires`, `nova bright`, `addison and zed`,
`slender man`, `slenderman`); `the rock` and `slender` removed (they matched "Seal On The Rock" and ordinary
titles); `patrick` no longer a common word. The reviewer's residual finds now fail: "Zombies 4", "Nova Bright And
Victor Zombies 4", "Zombies 4 Dawn Of The Vampires" (terms) and "Grumpy Patrick", "Beach Day Patrick" (review queue);
all 14 "St Patricks Day" sheets still pass [ran].

**Residual risk** [inference]: third-party characters spelled only with ordinary words will still slip through at
some low rate (revision 1's sample: 3 in 300 before its fixes). **The rights doubt is wider than characters**: the
owner bought the whole library from a seller whose own rights are uncertain, and many titles and descriptions look
machine-made ("Larry Ellison Beside The Tower Of Data") [inference]. If the art is AI-made, Google's "Don't place
ads on automatically generated content without manual review or curation" [read: `pp_11112688.txt`] may apply to
every sheet. So the owner asks the seller three things (section 12, step 1), and turns on `requireReviewedSheets` if
the answers are weak (open question 6). With it on, only moderator-approved sheets carry ads; start with the 200
most-installed sheets.

The tests use a fixture index of 40 invented entries, never the production index.

### 3.4 The chat check coupling and its fallback [design]

- **What it is:** ads run only while the always-on AI chat check runs: `chatCheck.state().mode === 'checked'` for
  at least 5 minutes (E6). The owner wanted this coupling: ads only while the strongest chat protection runs.
- **What it is not** (review finding 11): it is not a cure for COPPA's condition that contextual ads are allowed "so
  long as no other personal information is collected" (FTC FAQ J.5, digest). Other children's text is never
  AI-checked, at any time: friend messages (Connect; a stated non-goal, `wip/chat:docs/specs/chat.md:195`),
  nicknames, room titles, Wall labels, doodle-only chat messages and the canvas itself. The lawyer reviews these
  channels with chat, ads and Analytics together (12, step 2). The notice says exactly what is checked (6.2).
- **Scope:** E6 covers every placement, site-wide [inference: a simple rule the owner can explain].
- **Stopping:** any other state (`legacy` before switch-on, `filters` for any reason: no key, switched off, ledger,
  cost guard, breaker, monthly budget, daily share) stops new requests at once (the plan answers `null`), and the
  server pushes removals to every socket or watched room showing a unit (3.7). The chat check's state change calls
  `adPlans.recheckAll()`; the 5-second sweep (3.7) is the backstop.
- **Mounted units:** C and D units are removed (the box shows the tip). An F unit already showing stays until the
  visitor leaves (no chat and no room on that page).
- **No reason leaks:** `ad_plan` carries units or `null`, never a reason, so the chat spec's promise that state
  changes are announced to no room holds.
- **Cost link:** the check's monthly cap ($20) and daily share pause ads too. On a busy day ads may stop late in the
  UTC day (open question 5).
- **Fallback alert:** the chat check's own red banner and webhook fire after 10 minutes on the strict filters (chat
  spec 5.4). `/admin` → Ads shows "Ads paused: chat check not running" beside it.

### 3.5 The region gate (`server/adRegion.js`) [design]

`adRegionOk(country)` is false for:

- **Unknown:** no `cf-ipcountry`, `XX`, `T1` (`cleanCountry` returns `null`). Also when the request did not come
  through a trusted proxy: the region reads `cf-ipcountry` only when `peerIsTrustedProxy(peer)` holds, the same
  rule `forwardedClientIp` uses for `cf-connecting-ip` [read: `server.js:10636-10642`]. Today `countryFromReq`
  trusts the header from any peer.
- **EU 27:** AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE.
- **EEA (non-EU):** IS LI NO. **UK:** GB. **Switzerland:** CH.
- **EU outermost regions and Åland:** GP GF MQ YT RE MF AX. The Canary Islands, Azores and Madeira report as ES or
  PT [inference].
- **Nearby territories, conservative default** (open question 8): GG JE IM GI AD MC SM VA; and, after the review,
  FO (Faroe Islands), GL (Greenland), SJ (Svalbard and Jan Mayen), BL (Saint-Barthélemy), PM (Saint-Pierre-et-
  Miquelon), NC (New Caledonia), PF (French Polynesia), WF (Wallis and Futuna), TF (French Southern Territories)
  [inference: Danish, Norwegian or French data law reaches them in part].

`ADS_REGION_BLOCK_EXTRA` adds codes; nothing removes the fixed set. The same list gates Google Analytics (6.8).

### 3.6 Jam Pass coverage [design]

- **Viewer (E4):** a signed-in viewer with an active pass sees no unit anywhere. A viewer who **sent a token that
  could not be verified** (PocketBase slow or down, token expired) also sees none: at the socket join,
  `user.adAuth = token ? (identity ? 'verified' : 'unverified') : 'none'` (`server.js`, search
  `identity = token ? await verifyAccessToken(token)`); `/api/ads/plan` does the same with its bearer. Pages wait
  for the session to resolve before asking, so a pass holder never sees a unit while signing in.
- **Room (E7):** `roomCoveredByPass(room) = accountsConfigured && [room.ownerProfileId, ...room.coHosts].some(isEntitled)`,
  for **every** audience. This keeps the promise "No ads … for anyone you invite to a room you host"
  (`MyStudioPage.jsx:121`) for co-hosts too. Today's `roomHasFamilyEntitlement` (`server.js:4466-4472`, `friends`
  rooms only) stays as it is for postcards and AI pages.
- **Changes:** `refreshFamilyRoomEntitlement(profileId)` also rechecks every live room where the profile is owner or
  co-host, and that profile's own sockets. Adding or removing a co-host rechecks the room.
- **Legacy field:** the `connected` and `billing_entitlement` frames keep `adFree`, now always `true`, so a cached
  old bundle never renders its old banner (`useMultiplayer.js`, search `adFree`).

### 3.7 How the client learns, and how plans stay fresh [design]

The rule: **ask at the moment of the request; push only removals.** (Review finding 7.)

- **C (rooms):**
  - The `connected` frame carries a preview `adPlan: { client, side: Unit|null }`. It decides only whether the
    column exists (so the canvas never resizes in view). It never starts a request.
  - At `joinStep >= 3` with the tab visible, the client sends `{ type: 'ad_plan_req', placement: 'side' }` once.
    The server answers at once with `{ type: 'ad_plan', adPlan: { client, side, pt } }` computed from current state.
    Only a non-null `side` mounts the unit. At most one `ad_plan_req` per socket per 10 s; extras are ignored.
  - The server marks the socket `user.adShowing = 'side'` when it answers yes.
- **D (`/live`):** `GET /api/ads/plan?placements=live&room=CODE` at mount (after the session resolves), computed
  from current state. When it answers yes, the server sets `room.adWatchedUntil = now + 30 min` (memory only).
- **F (`/news`):** `GET /api/ads/plan?placements=news` at mount, or the boot fetch if it already answered (3.7,
  last bullet).
- **Removals, three ways, all idempotent:**
  1. **Direct calls** after the things that matter most: `fileReport`, a classifier flag, any hide
     (`hideOpsAndTheirFills`), `refreshFamilyRoomEntitlement`, co-host changes, bot join and leave
     (`server/roomBots.js` hooks), the paint buddy starting, the admin rooms and settings routes, the chat check's
     state change.
  2. **A hook in `broadcast()`** (`server.js`, `function broadcast(roomId, message`): when `message.type` is
     `sheet`, `history`, `resync`, `clear` or `room_renamed`, it schedules `adPlans.recheck(roomId)` with
     `setImmediate`. Every one of the ~15 places that change a sheet broadcasts `sheet` [read: `grep "type: 'sheet'"`
     lists `:3670`, `:3884`, `:4554`, `:4697`, `:4964`, `:6445`, `:6515`, `:8937`, `:9015`, `:9403`, `:13298`,
     `:13873`; the per-socket sends at `:5379`, `:5484`, `:6045` are joins, not changes].
  3. **A 5-second sweep** over rooms that have a socket with `adShowing` or `adWatchedUntil > now`. It recomputes
     `roomOk(room)`; on a flip to false it sends removals. This catches anything the first two miss.
  - `adPlans.recheck(roomId)`: if `roomOk(room)` is false, send `{ type: 'ad_plan', adPlan: { side: null } }` to
    each member socket with `adShowing`, clear the flag, and send `{ type: 'ad_plan', adPlan: { live: null } }` to
    every spectator socket. A viewer-level change (a pass starting) sends `side: null` to that viewer's sockets.
  - Nothing is ever pushed "on". A unit comes back only on the next screen visit (R6).
- **Boot fetch:** `src/main.jsx` starts `GET /api/ads/plan?placements=news` at boot (after the session resolves, or
  at once when accounts are not configured), so `/news` usually knows its plan at first render. It is never used
  for C or D.
- **Unknown or failed plan:** nothing renders and no script loads.

### 3.8 Machine-made content [design]

Google: "Don't place ads on automatically generated content without manual review or curation" [read:
`pp_11112688.txt`].

| Source | Where it appears | Rule |
|---|---|---|
| Paint bots (Pip, Fern, Momo, Zed) | private rooms on a host's call; public rooms when `publicRoomBots` is on | E11: no ads while a bot is in the room or its strokes are in the history. A public room wiped on its 3-day cycle becomes eligible again. |
| Messy Bots game | game rooms (`botPrefs.gameRoom`) and solo practice rooms (`soloKey`) | E8: never. |
| Paint buddy (AI) | Jam Pass rooms only | E7 blocks; E11 blocks too if that changes. |
| AI coloring pages (`ai_` sheets) | Jam Pass rooms; credit pages in a signed-in owner's private room | E11 and E13: never. |
| The coloring library | any room | E13 screens it; if the seller says it is AI-made, `requireReviewedSheets` (3.3). |
| Draw & Guess words, prompts, daily themes | server lists written by people | allowed. |

### 3.9 The moderation hold (`room.adHoldUntil`) [design]

Review finding 7 found `room.flags` lives only in memory and its window is 30 s (`FLAG_WINDOW_MS`,
`server.js:201`) [read]. So E9 uses one persisted timestamp instead:

- A classifier flag (`case 'flag'`): `adHoldUntil = max(adHoldUntil, now + 1 h)`.
- Any hide (auto or moderator; `hiddenGen` changes): `now + 24 h`.
- An automatic chat-check report (`wip/chat`): `now + 24 h`.
- Open reports block through `openReport(code)` while open; resolving one does not clear a hold.
- Persisted in `loadRoom`, `persistRoom` and `getRoom` together (4.4), so a deploy never clears it.
- One flag from a griefer can pause a public room's ads for an hour. That costs revenue only [inference].

---

## 4. Data, wire formats and settings

### 4.1 Settings

`DATA_DIR/.ad-settings.json` (new, mode 0600, temp file then rename, like `server/siteSettings.js`). A separate
file, because `siteSettings` keeps other keys only as they were at its own boot [read:
`server/siteSettings.js:10-12`, `:37-55`].

```json
{ "version": 1,
  "enabled": false,
  "placements": { "side": false, "live": true, "news": true },
  "privateRooms": true,
  "requireReviewedSheets": false,
  "disabledReason": null, "disabledAt": null }
```

A missing or unreadable file means `enabled: false`. Only `/admin` changes it, and every change writes one log line.
An automatic switch-off (4.2) sets `enabled: false` with `disabledReason: 'incidents'`.

### 4.2 REST

| Method and path | Who | Body / query | Answer |
|---|---|---|---|
| `GET /api/ads/plan` | anyone, 30 a minute per IP | `placements` (`live`, `news`), `room?`; bearer optional | `{ client, placements: { live?, news? }, pt }`, `Cache-Control: private, no-store`. `room` is honoured only for listed `kid_safe` rooms; any other room answers `null`. |
| `POST /api/ads/incident` | anyone, 5 a minute per IP | `{ kind: 'auto_ads'\|'foreign_unit'\|'fill_optimized'\|'covered', path, pt }` | `204`. See below. |
| `GET /api/admin/ads` | admin | — | settings, ids present (not values), chat state, region list, eligible live rooms per reason, last 20 incidents |
| `PUT /api/admin/ads` | admin | partial settings | new settings |
| `GET /api/admin/ads/sheets?queue=review` | admin | — | review queue (id, title, uses, why) |
| `PUT /api/admin/ads/sheets/:id` | admin | `{ decision: 'allow'\|'deny'\|null }` | the entry |
| `PUT /api/admin/rooms/:code/ads` | admin | `{ blocked: boolean }` | `{ blocked }` |

**Incidents** (review finding 16):

- `pt` is a plan token the server issued with a "yes" plan: `<issuedAt base36>.<placement>.<16 hex>`, the hex being
  an HMAC-SHA256 over `issuedAt|placement|netPrefix` with a key in `DATA_DIR/.ad-secret` (32 random bytes, created
  at first boot, mode 0600). `netPrefix` is the client's /24 (IPv4) or /48 (IPv6) from `rawClientIp`.
- An incident counts only with a valid `pt` issued in the last 30 minutes to the same network prefix.
- `covered` and `fill_optimized` are logged and shown in `/admin`; they never switch anything off.
- `auto_ads` and `foreign_unit` from **three different network prefixes within 10 minutes** set `enabled: false`
  and alert (webhook, like the chat check's). Fewer: logged and shown in `/admin` only.
- So one person with made-up device keys can no longer switch ads off; they would need three networks and real
  plan tokens. It still fails closed (revenue only).

### 4.3 WebSocket

| Direction | Type | Fields |
|---|---|---|
| server → joiner | `connected` (existing) | adds `adPlan: { client, side }` (a preview); `adFree` always `true` (legacy) |
| client → server | `ad_plan_req` (new) | `{ placement: 'side' }`; once per room visit; ≤ 1 per 10 s per socket |
| server → socket | `ad_plan` (new) | `{ adPlan: { client, side, pt } }` as the answer; `{ adPlan: { side: null } }` as a removal |
| server → spectator | `ad_plan` (new, removal only) | `{ adPlan: { live: null } }` |
| server → socket | `billing_entitlement` (existing) | `adFree` always `true`; a removal follows when the viewer gained a pass |

Old bundles ignore unknown types (`useMultiplayer.js` passes them to `handleMpMessage`, which has no case for them)
[read]. `ad_plan_req` follows the WS pattern: `sendAdPlanRequest` in `useMultiplayer.js`, a `case` in the
`server.js` message switch, the answer in `handleMpMessage`. Spectator sockets drop every inbound frame today; they
send nothing new.

### 4.4 Persisted room fields

`room.adsBlocked` (boolean, admin-only) and `room.adHoldUntil` (ms, 0 = none) in `loadRoom`, `persistRoom` and
`getRoom` together, per AGENTS.md (`server.js`, search `coHosts: Array.isArray(data.coHosts)` in `loadRoom`, the
serialised block in `persistRoom`, and the defaults object in `getRoom`). `adShowing` and `adWatchedUntil` are
memory only.

Calendar events (`server/eventCalendar.js`) gain an optional `sensitive: boolean` (default `false`), validated and
saved by the calendar store and editable in the admin calendar form.

### 4.5 Browser storage

- `sessionStorage['drawesome:ads-off:v1']` = `'1'`, set by the tripwire (5.2): no ad script loads again in this
  tab. It holds no personal data and ends with the tab. It goes into `KEPT_STORAGE_KEYS` in
  `src/utils/wipeLists.js` with that reason, like the admin console's session keys [read: `wipeLists.js:72-81`].
- No other ad storage. Revision 1's 2-minute cap key is gone with A and B.
- Google's own cookies (`__gads`, `__gpi`, `__eoi`) are set by Google's script [inference from Google's
  partner-sites page]; account deletion cannot remove Google's data, and the notice says so.

---

## 5. Code changes

### 5.1 Server

- `server/adSettings.js` (new): load, validate, save `.ad-settings.json`; `get()`, `set(patch)`.
- `server/adRegion.js` (new): the code list (3.5), `adRegionOk(country)`.
- `server/adSheetScreen.js`, `server/data/adSheetTerms.js`, `server/data/adSheetWords.txt`,
  `server/data/adSheetWords.LICENSE` (new); `DATA_DIR/.ad-sheet-review.json` (new store).
- `server/adEligibility.js` (new, 3.1-3.2) and `server/adPlans.js` (new: `recheck(roomId)`, `recheckAll()`, the
  sweep, plan tokens, incidents).
- `server.js` hunks (by code):
  - Wire the modules after `siteSettings`; `chatState` reads `chatCheck.state` (on `main` after step 0).
  - Socket join (search `identity = token ? await verifyAccessToken(token)`): set `user.adAuth` (3.6) and
    `user.adRegionOk = adRegionOk(trustedCountry(req))`.
  - `familyBenefits` (search `adFree: familyRoom ||`): `adFree: true`. The `connected` payload adds the preview.
  - `roomCoveredByPass` next to `roomHasFamilyEntitlement`; `refreshFamilyRoomEntitlement` and co-host changes call
    `adPlans.recheck`.
  - `case 'ad_plan_req'` in the message switch.
  - The `broadcast()` hook and the direct calls listed in 3.7; the `case 'flag'` and hide paths set
    `adHoldUntil` (3.9).
  - Removals to spectators: a new `sendToSpectators(room, message)` (the spectator allowlist in `broadcast()` stays
    unchanged).
  - Word scan on public room titles at `POST /api/rooms` and `case 'rename_room'` (mask or refuse, as chat does in
    public rooms), and masking of failing titles in `/api/rooms/public` (step 5).
  - Routes in 4.2.
  - `/ads.txt` (search `ads.txt`): ids from `ADS_TXT_PUBLISHER_IDS` (comma-separated) plus legacy
    `GAM_ADS_TXT_PUBLISHER_ID` plus the id inside `ADSENSE_CLIENT`; each accepts `pub-` or `ca-pub-`, must be
    16 digits, is de-duplicated, and becomes `google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0`. No valid
    id: 404 as today. Served whether or not ads are on.
  - The shell (`renderShell` and the SPA fallback, search `SPA fallback`): add
    `<meta name="google-adsense-account" content="ca-pub-…">` when `ADSENSE_CLIENT` is set; add
    `<meta name="drawesome-legal" content="v1|v2">` (6.1); strip the Google Analytics block when the region fails
    (6.8); unknown paths get 404 (6.7).
  - `GET /index.html` goes through the same shell path as `/` (before `express.static`), so the raw file never
    skips the region strip, the legal meta or the server text (finding 18). The service worker's install fetch
    of `/index.html` then caches a rendered shell.
- `server/eventCalendar.js`: the `sensitive` field (4.4).
- `server/legal.js` (new, 6.1): `legalLive()`, `/api/legal`, the v2 and Terms renderers.
- Retention (6.3, step 15): guest server saves deleted 12 months after the last read or write from that device;
  analytics session and user records older than 90 days dropped at the daily sweep; report text emptied after
  90 days. `server/retention.js` exports `RETENTION_VERSION = 2`, which the legal lock checks.
- `/api/contact` accepts an optional `deviceCode` (10 hex characters) with `topic: 'privacy'` and stores it with the
  note (6.2, parents' rights). `/admin` → Contact gains "Find this device's data": it hashes the known device keys
  (guest save files, analytics `userKey`s) the same way and lists matches.

### 5.2 Client

- `src/utils/ads.jsx`: replace `RoomSponsorSlot`, `SiteSponsorSlot` and `AdSenseUnit` with one `AdSlot`:
  ```jsx
  <AdSlot placement="live" unit={unit} pt={pt} />
  ```
  - Renders `<aside class="ad-slot" aria-label="Advertisements">` with a fixed-size box from `unit.size`, the label
    line, and `<ins class="adsbygoogle" data-ad-client data-ad-slot data-tag-for-age-treatment="1"
    data-restrict-data-processing="1" data-drawesome-slot="live" style="display:inline-block;width;height">`.
  - Pushes once per mount (`node.dataset.requested`). Never keyed on `mp.connected`.
  - Watches `data-ad-status` (R5): `unfilled` → `ins` `display:none` + tip; `filled` and `unfill-optimized` →
    label kept; `unfill-optimized` also posts a `fill_optimized` incident.
  - **The cover watcher** (R4, finding 3), `useAdCoverWatch(boxRef, onCovered)`:
    - Test 1, hit test: `document.elementsFromPoint` at 9 points of the box (corners inset 2 px, edge midpoints,
      centre; points outside the viewport skipped). Covered if the first element at any point is not the box or
      inside it.
    - Test 2, floating layers: `elementsFromPoint` skips elements with `pointer-events: none` (hype bursts, ambient
      lines, some toasts). So every such layer carries `data-floating`, and the watcher checks its rect against the
      box's rect. A CSS scan test keeps the list complete (10.1).
    - When: a `MutationObserver` on `document.body` (child list, subtree, `class`, `style`, `hidden`, `open`) runs
      the check in a microtask, before the next paint; a `requestAnimationFrame` loop runs it while the box is in
      the viewport (IntersectionObserver with the viewport as root, its proper use), which catches CSS animations.
    - On cover: unmount the `ins` (React state), keep the box with the tip, never remount in that screen visit, post
      a `covered` incident (logged only). Removing an ad when the screen changes is leaving it, not hiding it
      [inference; owner asks AdSense support, 12 step 7].
  - Returns `null` in standalone or fullscreen display mode (R9), when `unit` is null, and (pages) when R10 says
    no.
  - Sets `data-ad-page` on the page root while a page box is planned, which turns the site nav static (R4).
- `src/utils/adRuntime.js`:
  - `ensureAdsense(client)`: the client id comes from the plan. Sets `requestNonPersonalizedAds = 1` before the
    script tag, as today. Loads `adsbygoogle.js?client=` once. Does nothing when `drawesome:ads-off:v1` is set.
  - Removes the `ADSENSE_CLIENT`, `ADSENSE_SLOT_ROOM`, `ADSENSE_SLOT_SITE` build constants.
  - Dormant GPT: `applyChildSafeSettings` adds `tagForAgeTreatment: CHILD`, keeps `nonPersonalizedAds` and
    `restrictDataProcessing`, drops the deprecated `childDirectedTreatment` and `underAgeOfConsent` [web, 3671211].
  - **Tripwire** (finding 3: report, never hide): after the script loads, a `MutationObserver` looks for
    `ins.adsbygoogle` without `data-drawesome-slot`, `.google-auto-placed`, `ins[data-anchor-status]` and
    `ins[data-vignette-loaded]`. On a hit it posts `/api/ads/incident`, sets `drawesome:ads-off:v1`, and reloads
    the current address once (the `MessagesPage.jsx:31-38` loop guard), so the reloaded document has no ad script
    and no Google-placed ad. It never sets `display:none` on Google's elements.
- `src/utils/adPlan.js` (new): the boot fetch, `usePagePlan(placement, room?)` (waits for the session), and
  `useRoomAdPlan(mp)` (preview, `ad_plan_req`, removals).
- `src/hooks/useMultiplayer.js`: store the preview; `sendAdPlanRequest()`; pass `ad_plan` on.
- `src/components/LiveRoomCanvas.jsx`: an `onAdPlan` prop, called for `ad_plan` frames.
- `src/App.jsx` (by code, not line):
  - Remove the banner (search `showRoomBanner`), the `NaturalBreakAds` mount and the "Ad-supported" hint (search
    `adSupportedRoom`); keep the dormant modules unimported.
  - Side column: when the C test passes at `connected` (desktop tier, no coarse pointer, ≥ 1366×680, preview
    `side`), set `data-ad-column="on"` on `document.documentElement` for the visit and render `AdSlot` in a new
    `.ad-column` before `.studio-workspace`. Send `ad_plan_req` when `joinStep >= 3` and the tab is visible.
  - The name field in the avatar menu (search `placeholder="Your name"` and `placeholder={mp.self?.name || "Your name"}`):
    label "Nickname", placeholder "A nickname", hint "Not your real name." (6.13).
- `src/studio-layout.css`: `html[data-ad-column="on"] .studio-shell[data-layout="desktop"]` grid `326px 1fr auto`;
  `html[data-ad-column="on"]` offsets every fixed overlay (`.modal-backdrop`, `.confirm-overlay`, `.tools-backdrop`,
  `.hype-layer`, and the rest found by the CSS scan) with `left: 326px`; the chat panel's drag clamps at x ≥ 326.
- `src/App.css` `.room-sponsor*` and `my-studio.css` `.site-sponsor*`: delete. Add `.ad-slot` styles (label
  11 px/16 px, `#545449`, 4 px gap, box centred). Add `.site-page[data-ad-page] .site-nav { position: static; }`.
- `src/components/PublicWatch.jsx`: mount `AdSlot` (D), the settle condition, the fixed-height status block, the
  `onAdPlan` removal.
- `src/components/NewsPage.jsx`: mount `AdSlot` (F).
- `src/components/PageInkWorkspace.jsx`: hide the tray while an ad box is in the viewport; doodle mode removes the
  unit (R14).
- `src/components/MyStudioPage.jsx`: remove `SiteSponsorSlot`; copy (2.6).
- `src/Router.jsx` (finding 9): once an ad script has loaded in this document, both `navigate()` and the
  `popstate` handler send any move into `/studio`, `/join/`, `/draw` or `/sketchbook` through a full page load
  (`location.assign` for `navigate`, `location.reload()` for `popstate`, with `MessagesPage.jsx`'s loop guard).
- `Dockerfile`, `docker-compose.yml`, `.env.example`: drop the `VITE_ADSENSE_*` build args; add the runtime env (9).
  `VITE_GAM_*` stay, documented as dormant.

---

## 6. Compliance and crawlability

### 6.1 The legal lock [design] (review finding 4)

**Where the text lives.** The v2 privacy notice, the Terms page, the About line and the operator details live in
server-only modules under `src/data/legal/` (copied into the runtime image with `src/data`, `Dockerfile:47`
[read]). **No client file imports them**, so the client bundle never contains v2 text or operator details. A unit
test asserts that no file under `src/` outside `src/data/legal/` imports from it, and the build check (below) fails
if a built asset contains a v2-only sentence.

```js
// src/data/legal/operator.js — every null blocks v2.
export const OPERATOR = {
  name: null,              // the public name; owner typed "steadystepsparenting"; proposed "Steady Steps Parenting"
  legalName: null,         // the registered name (a person's name for a sole proprietorship)
  legalForm: null,         // 'LLC' | 'corporation' | 'sole proprietorship' | 'partnership' | 'nonprofit'
  postalAddress: null,     // array of lines, a real mailing address
  phone: null,             // E.164, e.g. '+1…'
  email: null,             // for privacy and parent requests
  governingLaw: null,      // a US state
  parentRequestDays: null, // days to answer a parent (open question 13)
  effectiveDate: null,     // ISO date
};

// src/data/legal/decisions.js — the lawyer's and the owner's answers; every null blocks v2.
export const DECISIONS = {
  audience: null,              // 'child_directed' (proposed)
  under13Accounts: null,       // 'guests_only' | 'parent_creates'
  priorVisitsSentences: null,  // 'keep' | 'drop'
  gaInEurope: null,            // 'off' | 'on'
  gaHistoryEventsOff: null,    // true once the owner confirms the GA setting (6.8)
  hostingSentence: null,       // the exact hosting sentence and providers to name
  zdrWording: null,            // 'as_configured' (proposed) or 'zdr_everywhere' after a code change
  refundWording: null,         // text from the owner
  warrantyAndLiability: null,  // text from the lawyer
  lawyerReviewedOn: null,      // ISO date
};
```

`legalProblems({ operator, decisions, pages, retentionVersion })` (in `src/data/legal/lock.js`) returns a list of
strings; `[]` means complete. It checks:

1. Every `OPERATOR` field is set and well-formed: not empty; a phone that is E.164 and not a fictional 555-0100 to
   555-0199 number; a plain email address not ending in `example.com`, `.test` or `.invalid`; a postal address of at
   least two lines; a real ISO `effectiveDate`. **No check compares `legalName` with `name`** (finding 4e).
2. Every `DECISIONS` field is set to an allowed value, and every decision a page block depends on is answered.
3. Every rendered string of every legal page (privacy v2, Terms, About line) contains no marker: `[decision`,
   `TODO`, `TBD`, `FIXME`, `XXX`, `lorem`, `placeholder`, `example.com`, `{`, `}`, `(The table`, `(Today's`,
   `555-01`. Markdown links (`[text](/path)`) are parsed into link nodes before the scan, so they never trip it.
4. `retentionVersion >= 2` (the retention fixes the notice describes are deployed).

**The four parts of the lock:**

1. **The server decides.** At boot: `legalLive = process.env.LEGAL_PAGES === 'v2' && legalProblems(real).length
   === 0`. If `LEGAL_PAGES=v2` but problems remain, it logs
   `[legal] LEGAL_PAGES=v2 ignored: <n> problems (<list>)` and serves v1. `legalLive` feeds E3.
2. **The client follows the server only.** Every shell carries `<meta name="drawesome-legal" content="v1">` or
   `"v2"`. `PrivacyPage.jsx` renders today's v1 page unless the meta says `v2`; then it fetches `GET /api/legal`
   (`{ live: true, privacy, terms, aboutLine, org }`, or `{ live: false }`) and renders the blocks. A missing meta
   (an old cached shell) means v1. `/terms`, the footer's Terms link and the About line exist only when live.
3. **The test that fails while any placeholder remains:** `npm run release:legal` (new; `scripts/release-legal.mjs`)
   runs `legalProblems` on the real modules, prints each problem, and exits 1 while any remains. The deploy recipe
   runs it before setting `LEGAL_PAGES=v2`. Because the server runs the **same function** at boot, skipping the
   script cannot publish anything: the live page stays v1 until the check passes.
4. **Checks that run on every build and every step:**
   - `npm run build` runs a Vite plugin (`legalLockPlugin` in `vite.config.js`; `scripts/` is excluded from the
     Docker build context by `.dockerignore`, `vite.config.js` is not [read]) that (a) runs the marker scan (part 3
     of `legalProblems`) on the legal modules and fails on any marker, and (b) fails if a built asset contains a
     v2-only sentence or any non-null `OPERATOR` value. It never fails just because fields are still `null`.
   - `npm run test:ads` (new script; the repo has no `npm test` and no CI [read: `package.json:6-14`]) runs
     `test/legal-lock.test.mjs`: with the real modules, `legalLive` is false even with `LEGAL_PAGES=v2`; with
     fixture modules **passed as function parameters**, it is true and every `OPERATOR` value appears in the
     rendered v2 HTML exactly; a fixture with any marker fails.

**No override exists outside tests** (finding 4d). Fixtures enter only as parameters in unit tests, or through the
test-only loader hook (10.0), which lives in `test/` and is not in the runtime image.

### 6.2 The privacy notice v2 (full draft for the lawyer)

Rendered by the server from `src/data/legal/privacy.js`. `{…}` are `OPERATOR` fields. **[decision: id]** marks a
`DECISIONS` field; the module holds each variant, and the page renders only the chosen one. Nothing in brackets ever
reaches the page (the marker scan fails on it).

> # Privacy
>
> **Effective {effectiveDate}.** This notice explains what Drawesome collects, why, who else receives it, how long
> we keep it, and the choices you and your parents have.
>
> ## Who runs Drawesome
>
> Drawesome is operated by {legalName}, a {legalForm}, as {name}. Mailing address: {postalAddress}. Phone: {phone}.
> Email: {email}. Write to us about privacy at any of these, or use the [privacy form](/contact?topic=privacy).
>
> ## Drawesome is made for children
>
> Drawesome is made for children and the grown-ups who draw with them **[decision: audience]**. Children can draw
> without an account, as guests. We do not ask children for their real name, email, address, phone number, photo
> or school. Rooms use a nickname; please choose one that is not your real name.
> *Variant `guests_only`:* Children under 13 draw as guests. Accounts are for teens 13 and up and adults.
> *Variant `parent_creates`:* Children under 13 draw as guests, or a parent or guardian can make an account for
> them. **[decision: under13Accounts]**
>
> Please keep personal details out of drawings, nicknames and chat. When our AI check is running, every room chat
> message with words is checked by it and by our own filters before it is shown. When the AI check is not running,
> our strict filters check every message. Filters and checks can miss things. Pictures, drawings, nicknames, room
> titles and messages between friends are checked by our filters only, never by the AI check.
>
> ## What we collect and why
>
> | What | From whom | Why |
> |---|---|---|
> | A random device id saved in your browser, and a session id for each room visit | every visitor | to keep your drawing session working, connect guest saves to this device, keep room limits and stop abuse |
> | The drawings, nicknames and chat you share in rooms | every visitor who shares them | to show them to the people in the room and to moderators |
> | Pictures you save to our server | visitors who choose Save | to keep them for you |
> | Usage records: rooms visited and the room's code, session times, drawing and chat counts, brushes and saves, the guest nickname or the account id, country when known, language, time zone, device and input type, rough screen size | every visitor | to understand how the site is used and keep it fast |
> | Your network address | every visitor | to connect you, keep you safe, and set abuse limits. It is not saved in usage records. |
> | Account details: email, name, account id | people who make an account | to sign you in and keep your gallery, rooms and friends |
> | Friend nickname, friend code, requests, connections and messages | people who set up Friends | to let friends find and message each other |
> | Messages you send us, and a device code if you add it | anyone who writes to us | to answer you and find a guest's information |
> | Billing ids, subscription status and the adult purchase confirmation | adults who buy a Jam Pass | to run the subscription. Card details go to Stripe, never to us. |
> | Coloring page descriptions and paint buddy requests | Jam Pass holders | to check them and to draw the page or the buddy's strokes; we keep the picture, not the description |
>
> ## Ids we use only to run the site (internal operations)
>
> Drawesome and Google use persistent identifiers (a random id saved in your browser, cookies, and your network
> address) **only** for these internal operations: keeping the site and your session working; remembering settings
> on your device; security, abuse prevention and legal compliance; counting visits (site analytics); serving
> contextual ads; limiting how often an ad repeats; measuring ads in total; and stopping ad fraud.
>
> We do not use them, and we do not let anyone use them, to build a profile of a child, to show ads based on a
> child's past activity, or to contact a child. Every ad request we send asks Google for child treatment ("tag for
> age treatment: child"), non-personalized ads and restricted data processing. Our Google Analytics tag turns off
> Google signals and ad personalization. We do not link Analytics to Google Ads, and we build no audiences or
> remarketing lists.
>
> ## Who else receives information
>
> | Who | What they receive | Why |
> |---|---|---|
> | **Google** (AdSense) | the page address, device and browser details, network address, and cookies or local storage set by Google | to show contextual ads, limit repeats, measure ads and stop fraud. See [how Google uses information from sites that use its services](https://policies.google.com/technologies/partner-sites). |
> | **Google** (Analytics) | the page address with room codes removed, a random browser id in a cookie, browser and device details; Google uses your network address to estimate your city and says it does not store it | to count page views |
> | **Cloudflare** | all traffic passes through Cloudflare's network | to deliver the site, protect it from attacks, tell us your country, and count visits without cookies |
> | **OpenRouter** and the AI providers it routes to | for the chat check: each chat message as typed, with up to 12 earlier lines, without saying who wrote them (no names, account ids, room codes or network addresses); for Jam Pass holders: coloring page descriptions and paint buddy requests | to check chat before it is shown; to check and draw coloring pages; to plan the paint buddy's strokes |
> | **Stripe** | the adult buyer's payment details | to take Jam Pass payments |
>
> *Variant `zdrWording: as_configured`:* For the chat check we require providers that keep no data (zero data
> retention). For coloring pages and the paint buddy we require providers that do not use requests to train their
> models; they may keep requests for a short time under their own policies. **[decision: zdrWording]**
>
> {hostingSentence} **[decision: hostingSentence]** We do not sell or rent personal information, and we do not share
> it for advertising beyond what this notice says.
>
> ## Advertising
>
> Some pages show ads from Google AdSense: the public watch page of public rooms and the What's new page.
> **[decision: when C is on, add "and, on large computer screens, a column beside the canvas in free rooms"]**
> Ads never cover the canvas or appear in chat. There are no ads for Jam Pass holders, in a room a Jam Pass holder
> hosts, or for visitors in the European Union, the European Economic Area, the United Kingdom or Switzerland.
>
> *Variant `priorVisitsSentences: keep`:* Third-party vendors, including Google, use cookies to serve ads based on a
> person's prior visits to this website or other websites, and Google's advertising cookies let it and its partners
> serve ads based on visits to this and other sites. **On Drawesome this is turned off:** every request asks for
> child treatment and non-personalized ads, so the ads you see are chosen from the page and your rough location,
> not from your past visits. **[decision: priorVisitsSentences]**
>
> Google still uses cookies or similar storage, web beacons and your network address to limit repeats, report on ads
> in total and stop fraud. No other ad network serves ads here. You can learn about and turn off personalized ads at
> [Ads Settings](https://adssettings.google.com) or [aboutads.info](https://www.aboutads.info).
>
> ## Website analytics
>
> We use Google Analytics to count page views and see which pages people use. It sets cookies and sends Google the
> page address (with room codes removed), a random browser id, and browser and device details. It does not load
> for visitors in the European Union, the EEA, the UK or Switzerland **[decision: gaInEurope]**, nor when your
> browser sends Global Privacy Control or Do Not Track. To stop it in a browser, open any page once with `?ga=off`
> at the end of the address (`?ga=on` turns it back on). Cloudflare also counts visits for us without cookies.
>
> ## Do Not Track and Global Privacy Control
>
> If your browser sends Do Not Track or Global Privacy Control, Drawesome does not load Google Analytics. Ads are
> already non-personalized and restricted for every visitor. Google may still collect information across sites
> over time when you visit other sites that use Google services.
>
> ## How long we keep things
>
> - **A room's canvas and chat:** rooms nobody owns are kept at least 12 hours after the last visit, longer for busy
>   rooms, and never more than 30 days. Rooms an account owns: 30 days after the last visit, at most 90 days. Artist
>   studios: 180 days after the last visit, at most a year. The open public rooms are wiped every 3 days.
> - **Chat moderation logs:** 90 days.
> - **Reports and the chat copied into them:** 90 days. Pictures kept as report evidence: 30 days after the report
>   is closed.
> - **Usage records:** 90 days. Daily visit totals, with no names or ids: 60 days.
> - **Pictures a guest saves to our server:** up to 12 per browser, deleted 12 months after that browser last used
>   them.
> - **Wall posts:** until the poster removes them or deletes the account. Posts for an event: 120 days.
> - **Messages to the team:** 90 days.
> - **Chat check records:** cost records for the current and previous month; the safety inbox 30 days; records kept
>   for a legal duty, one year.
> - **Accounts, friends and billing ids:** until the account is deleted (billing ids until a cancellation goes
>   through).
> - **AI coloring pages:** until the owner removes them or deletes the account.
> - **Network addresses** are not written to usage records.
>
> ## What other people can see
>
> Public-room previews and the public watch page can show artwork, nicknames and chat. Art you post on the Fridge
> Wall is public. Private rooms are excluded from public previews, but people with the room link or code can try to
> join. Share invitations only with people you mean to invite. Moderators can read chat in every room, including
> private rooms. Sharing a picture to another app happens in your browser: Drawesome hands the picture or link to
> the app you pick, does not post for you and never receives your social account. Public rooms use automated
> moderation, and moderators review reports and chat logs. Filters can miss harmful content. Paint bots are part of
> Drawesome's own server; they use no AI service and send nothing to anyone else.
>
> ## Parents' rights
>
> A parent or guardian can: ask to see the personal information we hold about their child; ask us to delete it;
> and tell us to stop collecting or using it. Write to {email}, call {phone}, write to {postalAddress}, or use the
> [privacy form](/contact?topic=privacy). We answer within {parentRequestDays} days. We will ask you to show you are
> the child's parent or guardian before we share or delete anything.
>
> For a guest, we can find information only through the random id in the browser the child used. Open the privacy
> form in that browser and tick "Add this browser's device code". Shared canvas strokes cannot be traced to one
> guest and stay with the room until it closes. Account holders can delete their account and its data with the free
> control in the Account panel.
>
> ## Changes
>
> We will post changes here with a new effective date. If a change means collecting more from children or using it
> in a new way, we will ask a parent first where the law requires it.
>
> ## Questions
>
> {legalName} ({name}), {postalAddress}, {phone}, {email}.

Notes for the build:

- The retention section describes the code after step 15; the lock checks `RETENTION_VERSION >= 2`.
- "Room codes removed" holds only with the owner's GA setting; the lock requires `gaHistoryEventsOff: true` (6.8).
- The device code is the first 10 hex characters of SHA-256 of `"privacy-code:" + deviceKey`; the form shows it and
  sends it only when the box is ticked (5.1).
- Friend messages are listed because `wip/chat` adds the inbox; if friend messaging is not live when v2 ships, the
  row drops "and messages".

### 6.3 Retention: what the code really keeps [read]

| Data | Where | Kept today | After step 15 |
|---|---|---|---|
| Room canvas and chat buffer, unowned room | `ROOM_DIR` | 12 h idle floor + 20 s per stroke + 2 s per painter-second, at most 30 days (`server.js:263-267`) | same |
| Account-owned private room | `ROOM_DIR` | 30 days idle floor, at most 90 days (`:276-277`) | same |
| Artist studio | `ROOM_DIR` | 180 days idle floor, at most 365 days (`:281-282`) | same |
| Featured public rooms | `ROOM_DIR` | the commons wipe every 3 days (`:3799-3802`) | same |
| Chat audit log | `.chatlog/<CODE>.jsonl` | 90 days after the last line (`:1682`); on `wip/chat`, 90 days per line | 90 days per line |
| Reports: text and chat snapshot | `.reports.json` | until 500 newer reports push them out (`:8551`, `:8815`) | 90 days |
| Report evidence images | `EVIDENCE_DIR` | 30 days after resolve (`:8613`) | same |
| Usage statistics (sessions, visitors, rooms; includes nickname, account id, room code, `:991-994`) | `.analytics.json` | newest 2,000 sessions, 1,000 visitors, 500 rooms; no time limit | records older than 90 days dropped daily |
| Daily traffic counts | `.analytics.json` | 60 days (`:743`) | same |
| Guest saved pictures | `.artworks/<device>.json` | 12 per device (`:8309`); no time limit | deleted 12 months after last use |
| Wall posts | wall store | until unpublished or account deletion; event posts 120 days (`:10540`) | same |
| Messages to the team | `contactInbox` | 90 days (`server/contactInbox.js:10`) | same |
| Chat check ledger, inbox, legal holds | `wip/chat` stores | current and previous month; inbox 30 days; holds one year | same |
| Account, friends, billing ids | PocketBase, `friends`, `billing` | until account deletion | same |
| AI coloring pages | `aiColoringStore` | until removed or account deletion | same |
| Network addresses | memory | not in usage records; daily unique counts use a one-way hash in memory (`:738-742`) | same |
| Ad settings, sheet review, ad secret | `.ad-settings.json`, `.ad-sheet-review.json`, `.ad-secret` | no personal information | — |

The "no time limit" rows conflict with COPPA §312.10 [web, digest]; step 15 fixes them (open question 10).

### 6.4 Terms and community rules (`/terms`, full draft for the lawyer)

Rendered by the server from `src/data/legal/terms.js`; behind the same lock.

> # Terms and community rules
>
> **Effective {effectiveDate}.** Drawesome is operated by {legalName} ("{name}", "we"). By using Drawesome you agree
> to these terms. If you are under 18, read them with a parent or guardian.
>
> ## Community rules (for everyone)
>
> 1. Be kind. Add to other people's art; don't scribble over it on purpose.
> 2. Keep personal details private: no real names, addresses, phone numbers, schools, social media names or photos
>    of people, in drawings, nicknames or chat.
> 3. No hateful, sexual, violent or scary content, no bullying, no threats.
> 4. Don't pretend to be someone else, and don't say you are a moderator or a bot.
> 5. Don't share a private room's code in public places.
> 6. No ads, spam or links to other sites.
> 7. If something feels wrong, leave the room, tell a grown-up you trust, and use Report.
>
> Moderators and automated checks may hide drawings or chat, mute or remove painters, close rooms and block devices
> or accounts that break these rules.
>
> ## Ages and accounts
>
> Children can draw as guests. Teens 13 and up can make an account. **[decision: under13Accounts, variant
> `parent_creates` adds "A parent or guardian can make one for a younger child."]** Keep your sign-in private.
>
> ## Your art
>
> You own what you draw. When you draw in a shared room or post to the Wall, you let us store it and show it to the
> people in that room, in the room's replays and pictures, and (for public rooms and Wall posts) to visitors of the
> site, for as long as the room or post exists. Other painters may add to a shared canvas. Don't draw things you
> don't have the right to share.
>
> ## Jam Pass
>
> A Jam Pass is an optional subscription for adults, paid through Stripe. It renews until cancelled; you can cancel
> in My studio and it runs to the end of the paid period. {refundWording} **[decision: refundWording]** Drops are play
> money: they cannot be bought, sold or exchanged for anything.
>
> ## Ads
>
> Some free pages show contextual, non-personalized ads from Google, as the [Privacy notice](/privacy) describes.
>
> ## AI features
>
> When our AI check is running, chat messages with words are checked by an AI service before they are shown, and
> checks can be wrong. Coloring pages made from descriptions are checked twice and shown to the Jam Pass holder
> before anyone else sees them.
>
> ## The service
>
> Drawesome is offered as it is, and may change or stop. {warrantyAndLiability} **[decision: warrantyAndLiability]**
> These terms are governed by the laws of {governingLaw}.
>
> ## Changes and contact
>
> We post changes here with a new effective date. Questions: {email}, {phone}, {postalAddress}.

### 6.5 About line and organization data (inside the lock)

Nothing ships before v2 is live (finding 4f). When live, `/api/legal` returns `aboutLine`: "Drawesome is made and
operated by {legalName} ({name}), {city and state from postalAddress}. [Contact us](/contact)." `AboutPage.jsx`
renders it after the lead paragraph, and the server text for `/about` includes it. The shell's JSON-LD
`Organization` (`index.html:57-62`) gains `"parentOrganization": { "@type": "Organization", "name": "{name}",
"legalName": "{legalName}" }`, injected by the server only when live.

### 6.6 Server-rendered text for `/privacy /about /faq /safety /parents /contact /terms`

- Move each page's words into a data module (`src/data/pages/{about,faq,safety,parents,contact}.js`; privacy v1 too,
  as `src/data/pages/privacyV1.js`): headings, paragraphs, lists, with a tiny link syntax (`[text](/path)` and
  `https://` links only). v2 and Terms come from `src/data/legal/` on the server only.
- The React pages render from the modules (no visible change); `server/pageSeo.js` (new) renders the same modules to
  escaped HTML inside `<div id="root">`, like `server/newsSeo.js`, chained after `renderNewsLanding` in the SPA
  fallback.
- `/contact` server text: the topics, the privacy and safety links, and the operator email (v2 only).
- Tests (finding 14: the repo has no JSX loader): `test/ads-page-seo.test.mjs` renders every module with the server
  renderer and checks escaping and safe links only. The parity check (server text equals what the browser shows)
  runs in the UI script against the built app, comparing the server HTML's text with `main.innerText` after
  hydration.

### 6.7 Real 404s

- `src/data/routes.js` (new): `isKnownPath(path)`, one table of exact paths and patterns that mirrors `Router.jsx`,
  including `/inbox` from `wip/chat` (merged first) and `/terms` only when v2 is live.
- **Dynamic paths are decided by pattern only** (finding 18): `/join/<code>`, `/watch/<code>`, `/live/<code>`,
  `/sketchbook/<id>`, `/wall/<id>`, `/events/<id>` return 200 when the shape matches, whether or not the code
  exists, so a 404 never reveals which private codes are real.
- `Router.jsx`: the final `else` renders `NotFoundPage` (new: "We couldn't find that page" with links to Home, Rooms
  and Draw) instead of `HomePage`.
- `server.js` SPA fallback: unknown paths get status 404, `X-Robots-Tag: noindex`, and the shell with a NotFound text.
- `test/ads-routes-404.test.mjs`: every `PAGE_META` key, `DISCOVERY_PATHS`, sample dynamic paths → 200;
  `/coloring-pages`, `/foo`, `/join` subpaths with junk → 404; a made-up valid-shaped code → 200; Router and server
  share the table.
- `/sitemap.xml` drops `/signup` and `/paintjar` (a duplicate of `/planet`) [digest].

### 6.8 Private room codes out of Google Analytics

`index.html` (the GA block):

- `gtag('config', GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false, send_page_view:
  false, page_location: clean(location.href), page_referrer: clean(document.referrer), page_title: cleanTitle() })`,
  then one manual `page_view` with the same fields.
- `clean(url)`: same-origin only; `/join/<code>` → `/join/room`; `/watch/<code>` → `/watch/room`;
  `/sketchbook/invite/<token>` → `/sketchbook/invite`; `/plan/…` already skips GA; drop `?code=`, `?room=`,
  `?invite=` and any query value matching the room-code alphabet of 6 or 8 characters; drop the hash.
- `Router.jsx` `navigate()` and `popstate` send a `page_view` with cleaned fields on each path change.
- **Owner step, checked by the lock:** in the GA web stream, turn off "Page changes based on browser history events"
  (enhanced measurement can send the raw address on history changes). The owner records it as
  `DECISIONS.gaHistoryEventsOff = true`; v2 cannot go live without it (finding 12).
- Skip GA when `navigator.globalPrivacyControl === true` or `navigator.doNotTrack === '1'`.
- Region: the server removes the GA block from the shell when `adRegionOk` is false (open question 9). `/index.html`
  now goes through the same path (5.1).
- `test/ads-ga-clean-url.test.mjs`: a table of addresses → cleaned. The UI script checks that `window.dataLayer`
  holds no room code after visiting `/join/<private code>` and moving to `/` in the SPA.

### 6.9 One audience signal (default: child-directed; lawyer to confirm)

- `index.html` JSON-LD: `"audience": { "@type": "PeopleAudience", "suggestedMinAge": 13 }` becomes
  `"audience": { "@type": "Audience", "audienceType": "children, with their parents and teachers" }`.
- Every ad request: TFAT child. Search Console: the site-level child-directed tag (owner step).
- `ParentsPage.jsx` "Ages": "Drawesome is made for children, with their grown-ups. Children draw as guests without
  an account. Teens 13 and up can make their own account. Start a family or class session in a private room with
  an adult present." (No "manage" wording: there are no parent tools, finding 12.)

### 6.10 Safety and Parents page alignment

- `SafetyPage.jsx` "If you sign in": drop "Free spaces may load a third-party advertising service when ads are
  configured." (wrong card).
- `SafetyPage.jsx` "How free rooms are funded": "A few pages show contextual, non-personalized Google ads marked for
  children. Ads never cover the canvas or appear in chat, and there are none for Jam Pass holders, in rooms they
  host, or in Europe, the UK and Switzerland. Drops are play money earned by drawing; an adult can buy an optional
  Jam Pass outside the canvas."
- `ParentsPage.jsx` "Free Art Jams, optional Jam Pass": same ad sentence.
- `src/data/discoverySeo.js`: "Public rooms are free and ad-supported." stays true (their watch pages carry ads).
- `FaqPage.jsx`: add "Are there ads?" with the Safety sentence and a link to `/privacy#advertising`.
- Today's v1 notice says "Free spaces may request ads from Google Ad Manager." Step 11 corrects that sentence in v1
  too (AdSense, the placements, child treatment), so v1 is accurate until v2 replaces it.

### 6.11 `MONETIZATION.md` "Advertising" (replace `:147-190`)

Rewrite to: AdSense only (Ad Manager and the H5 interstitial dormant, why); the three placements and the rules (2.2-
2.3); why phones and tablets have no room ad; eligibility (3.2); settings and env (4.1, 9); the owner's order
(section 12); the smoke test (`scripts/ads-ui-verify.mjs`, `rdp=1` check).

### 6.12 robots.txt and crawlers

No change to `/robots.txt`: Mediapartners-Google ignores `User-agent: *` and must reach the ad pages [digest]. When
C is on in a private room, the ad request's page address contains the room code; the crawler gets the opaque private-room
shell (`server.js`, search `Private rooms stay opaque`). The notice says Google receives page addresses (open question 2).

### 6.13 Privacy links where children type (COPPA §312.4(d)) [design]

The rule asks for a notice link "at each area … where personal information is collected from children" [digest,
reviewer: `ecfr_312.txt`]. Today the studio has none [read: only `PaintBuddyPanel.jsx:100`]. Add a small "Privacy"
link (opens `/privacy` in a new tab) in: the chat panel header, the nickname field in the avatar menu (both
copies), the Wall post dialog (`WallPostModal`), and the Friends page (`FriendsPage.jsx`). Rooms assign a nickname
without asking, so the avatar menu is where a child types one. The nickname field is renamed (5.2).

---

## 7. Safety, privacy and the project rules

| Rule (AGENTS.md) | How this spec keeps it |
|---|---|
| Anonymous-first, env-gated | No ids or switch off → no script, no box, no request; anonymous painting, rooms, sheets and drops unchanged. With accounts unconfigured, E4 and E7 are false (no pass exists); `adAuth` is `none`. |
| Never require sign-in | Nothing here needs an account. |
| Single shared canvas; server as op relay | No canvas change; the side column only moves the workspace. |
| Layout tiers in the hook and CSS together | C keys on `data-layout="desktop"` plus the width, height and pointer test, exported from `useLayoutTier.js` as `useAdColumn()`. |
| WS protocol pattern | `ad_plan_req` (client → server) and `ad_plan` (server → client), each in `useMultiplayer.js`, the `server.js` switch and `handleMpMessage`. |
| Persisted room fields together | `adsBlocked` and `adHoldUntil` in all three (4.4). |
| Data under `DATA_DIR` | All three new stores. |
| Account deletion wipe lists | The one session key is in `KEPT_STORAGE_KEYS` with its reason (4.5). |
| No secrets in the client | AdSense ids are public values served at runtime; `.ad-secret` stays on the server. |
| No real-money economy | Unchanged. |
| No Cloudflare or credential actions | Owner steps only. |
| No third-party content hosted without rights | Sheets stay by the owner's decision; ads avoid third-party-looking sheets (3.3); the seller questions go to the owner. |
| Pen path tool stays an ordinary stroke | Untouched. |

Children: no unit anywhere while a child draws on a phone or tablet; no unit next to chat; no unit is ever covered
or hidden; ads stop whenever chat is not AI-checked, whenever a room is reported, flagged or held, and in studios.

## 8. Budgets and failure modes

- `roomOk` is O(1) per room (sheet lookup in a `Map`, `botOpsIn` cached per history generation). The sweep touches
  only rooms with a unit showing or watched: a few hundred at most, every 5 s [inference].
- `/api/ads/plan`: no disk reads; rate-limited.
- The sheet screen at boot: 6,294 sheets in well under a second [ran].
- The cover watcher: 9 hit tests per frame while the box is in view; under 0.1 ms on a desktop [inference].
- Failure modes: settings unreadable → ads off; chat check absent → ads off; `cf-ipcountry` missing or untrusted →
  no ads for that visitor; token unverifiable → no ads for that viewer; plan request fails → no box; content
  blocker → the tip; tripwire → that tab reloads without ads and an incident is logged (site-wide off only from
  three networks); an old cached bundle → `adFree: true` keeps it ad-free.

## 9. Env and config

```bash
# --- Ads (runtime; no rebuild) ---
# The AdSense publisher id (ca-pub- + 16 digits). Empty = no ad script anywhere.
ADSENSE_CLIENT=
# One display unit per placement (numeric slot ids). A placement without a slot id never shows.
ADSENSE_SLOT_SIDE=          # C, 160x600
ADSENSE_SLOT_LIVE=          # D, 300x250
ADSENSE_SLOT_NEWS=          # F, 300x250
# Hard off for operators without /admin access (restart to apply). true wins over every switch.
ADS_FORCE_OFF=
# Extra two-letter country codes with no ads (the fixed set cannot be removed).
ADS_REGION_BLOCK_EXTRA=
# ads.txt: comma-separated publisher ids (pub- or ca-pub-). The id in ADSENSE_CLIENT is added automatically.
ADS_TXT_PUBLISHER_IDS=
GAM_ADS_TXT_PUBLISHER_ID=   # legacy, still read
# Legal pages: v2 serves the new privacy notice and /terms, only when src/data/legal/ passes the lock.
LEGAL_PAGES=
# Dormant (Ad Manager, not used): VITE_GAM_AD_UNIT_CHAT, VITE_GAM_AD_UNIT_INTERSTITIAL, VITE_AD_BREAK_MINUTES.
```

The master and placement switches live in `/admin` → Ads (4.1). No env var turns ads, the notice or a test fixture
on.

## 10. Test plan

### 10.0 Test hooks without a production backdoor (finding 14)

- The pure modules (`adEligibility`, `adSheetScreen`, `adRegion`, `adPlans` with an injected clock and room map,
  `legal/lock`) take every input as a parameter. Most checks are unit tests.
- Integration tests spawn `node --import ./test/harness/adsHooks.mjs server.js`. That file uses `module.register` to
  swap `server/chatCheck.js` for `test/harness/chatCheckStub.mjs` and `src/data/legal/{operator,decisions}.js` for
  `test/fixtures/legal/`. The stub reads its state from a JSON file named by `ADS_TEST_CHAT_STATE`; only the stub
  reads that variable, and production never loads the stub. `adsHooks.mjs` throws when `NODE_ENV=production`.
- The runtime image contains only `dist`, `server.js`, `server/`, `src/data`, `src/utils` [read: `Dockerfile:43-49`],
  so `test/` never reaches production.
- The stub reports `since` six minutes in the past, so E6's 5-minute rule needs no fake clock in integration; the
  unit tests cover the boundary.
- The rate-limit test runs on its own server instance; the other integration tests stay under 30 plan requests a
  minute.
- Billing: the mock PocketBase (`test/harness/mockPocketbase.mjs`) and the entitlement pattern in
  `scripts/test-family-entitlement.mjs`.
- `npm run test:ads` (new) = `node --test "test/ads-*.test.mjs" "test/legal-*.test.mjs"`;
  `npm run test:ads-int` = `node --test test/ads.integration.mjs`.

### 10.1 Unit (`npm run test:ads`)

- `ads-region.test.mjs`: every listed code false; `US`, `CA`, `MX`, `AU`, `JP`, `BR` true; `null`, `XX`, `T1`, `''`,
  lower case handled; the untrusted-peer case is unknown; `ADS_REGION_BLOCK_EXTRA` adds.
- `ads-sheet-screen.test.mjs` (fixture index): `ip` fails; whole-word terms (no "adorable" → Dora, no "trumpet" →
  Trump, no "watermelon" → Elon, no "Seal On The Rock"); multi-word terms; `zombies 4`; `patrick` only after `st`;
  unknown-word queue; allow and deny; `requireReviewedSheets`; `ai_` and missing ids fail; accents folded.
- `ads-eligibility.test.mjs`: one case per rule E1-E13 flipping a passing context to failing; `unverified` viewer;
  co-host pass; studios; `explain` reasons never in a plan; E6 at 4:59 and 5:00.
- `ads-plans.test.mjs` (injected clock and rooms): the sweep removes a unit when `room.sheetId` changes with no
  broadcast; removals are idempotent; nothing is ever pushed "on"; plan tokens verify only for the same network
  prefix and within 30 minutes; incidents need three prefixes.
- `ads-txt.test.mjs`: several ids, `ca-` stripped, de-duplicated, bad ids ignored, 404 with none.
- `ads-settings.test.mjs`: missing file off; junk values off; atomic write; unknown keys kept.
- `ads-floating-layers.test.mjs`: scans `src/**/*.css` for `position: fixed` and `position: sticky`; each selector
  must be listed in `src/utils/adFloating.js` as "offset for the column", "marked `data-floating`", or "never on a
  screen with a unit" (with a reason).
- `ads-routes-404.test.mjs`, `ads-ga-clean-url.test.mjs`, `ads-page-seo.test.mjs` (6.6-6.8).
- `legal-lock.test.mjs` (6.1, part 4).

### 10.2 Integration (`npm run test:ads-int`; spawned `server.js` with the hooks; `SimClient` from `test/harness/client.mjs`)

1. No ids: preview `side` null, `adFree: true`, `/api/ads/plan` null, `/ads.txt` 404.
2. Ids set, master off: all null. Master on, chat stub `filters`: all null.
3. Chat stub `checked`, legal fixtures complete: a `kid_safe` room's preview has `side`; `ad_plan_req` answers a unit
   and a `pt`; a second request within 10 s is ignored.
4. `cf-ipcountry: DE`, `GB`, `CH`, `RE`, `FO`, `XX`, missing → null; `US` → unit.
5. Jam Pass (mock billing): holder sees none; a non-holder in a holder-owned public unlisted room, listed room and
   private room sees none; a co-host's pass covers the room; a lapse makes the next visit eligible; a token the mock
   rejects → `unverified` → none.
6. `POST /api/report` → `ad_plan side:null` to the showing socket and `live:null` to a spectator, within one push.
7. Sheet changes by `case 'sheet'`, by `wipeMural` with a next sheet, and by the daily reset → removal each time
   (the `broadcast()` hook).
8. A flag → `adHoldUntil` set; restart the server → the room still has no plan (persisted).
9. Bot joins (host call in a private room) → removal; bot leaves → still none while bot strokes remain; wiped → the
   next visit is eligible.
10. Sketchbook, `FINGERS`, Messy Bots game room, solo room, `adsBlocked`, an artist studio, a room held by a
    `sensitive` calendar event → null.
11. Chat stub `checked` → `filters` → every showing socket gets a removal in one push; the plan stays null.
12. A reconnect changes nothing and sends no `ad_plan`.
13. `/api/ads/plan?placements=live&room=<private code>` → null; `room=MAIN` → unit (own server instance: 31st request
    in a minute → 429).
14. Incidents: two network prefixes → logged only; three prefixes with valid `pt` → `enabled: false`; made-up `pt`
    → ignored.
15. `LEGAL_PAGES=v2` with the real (incomplete) modules → `/privacy` shell meta `v1`, `/api/legal` `{ live: false }`,
    `/terms` 404, log line; with complete fixtures → `v2`, `/terms` 200, E3 true.

### 10.3 UI (`scripts/ads-ui-verify.mjs` against the built app; 375×812 first, then 390×844, 768×1024, 1024×768, 1440×900, 1366×768, 1920×1080)

Every non-local host is answered by the recording stub or aborted (the audit's `stubs.mjs` pattern). The stub fills
a striped box of the unit's size and logs each request with its attributes.

1. D and F at each size: box rect; nearest hit-testable control ≥ 64 px; box below the first screen at mount; CLS
   added by the fill = 0; the site nav is static; screenshot.
2. D with the 10-second poll flipping "nobody" both ways: the box never moves. A removal over the spectator socket
   swaps the unit for the tip with no shift.
3. C at 1366×768, 1440×900, 1920×1080 (mouse): workspace x = 326; canvas 150 px; nearest control ≥ 150 px; box
   fully on screen. Open every studio modal and sheet in turn: the watcher never fires (the offsets hold). With
   `hasTouch` or `any-pointer: coarse` emulated: no column.
4. Each request carries `data-tag-for-age-treatment="1"`, `data-restrict-data-processing="1"`; the stub saw
   `requestNonPersonalizedAds = 1` at load.
5. One request per screen visit: drop the socket 5 times while C shows → one request; resize 1440 → 1200 → 1440 →
   no new request and no column after the shrink; a removal then a plan that would say yes again → no new request.
6. Cover watcher: inject a fixed element over the box → the `ins` is removed in the same frame, the box keeps its
   size with the tip, a `covered` incident is posted; inject a `pointer-events:none` element marked `data-floating`
   → same.
7. R5: the stub answers `unfilled` → tip; `unfill-optimized` → label kept, `fill_optimized` incident.
8. R9: `display-mode: standalone` (emulated) → no box, no script.
9. R10: delay `/api/ads/plan` by 3 s on `/news` with the box in view → no box this view, no shift.
10. Region and pass (scratch server behind a header-injecting proxy): no `adsbygoogle.js` request at all.
11. Tripwire: inject a `.google-auto-placed` element → incident posted, `drawesome:ads-off:v1` set, one reload, no
    script after it; nothing got `display:none`.
12. Router: from `/news` (script loaded) click "Join"-style links into a room → full load; press Back from `/news`
    into `/join/CODE` → full reload; no `adsbygoogle.js` in the room document while C is off.
13. Page ink on `/news`: the tray hides while the box is in view; doodle mode removes the unit.
14. 404: `/coloring-pages` shows NotFound with status 404; `/join/ZZZZZZ` (valid shape, no room) → 200.
15. GA: `window.dataLayer` holds no room code after `/join/<private>` → `/`.
16. Trust pages: server text equals `main.innerText` after hydration.

Screenshots go to `scratchpad/design-scratch/adsready/verify/` and are read before sign-off.

### 10.4 Policy checklist (run before the owner sets `enabled: true`)

- [ ] Label "Advertisements" only; nothing else on its line; no link of ours within 64 px.
- [ ] No unit within 150 px of a drawable canvas or game area (10.3.3).
- [ ] No unit on a navigation, tool, account, save, export, loading or exit screen (2.4).
- [ ] No overlap with any modal, sheet, menu, toast, tray, sticky header or chat; the watcher never fired in
      10.3.3 (10.3.1-3).
- [ ] No unit ever hidden by CSS while filled; only `unfilled` units hidden, per Google's own page.
- [ ] CLS from fills = 0 (10.3.1-2).
- [ ] One request per screen visit; none on reconnect, timer, resize or plan flip (10.3.5).
- [ ] TFAT child, NPA, RDP on every request; in production DevTools, ad requests show `rdp=1` (owner, after go-live).
- [ ] No unit in chat screens, sketchbooks, finger paint, Messy Bots, studios, sensitive event rooms, rooms with
      bots or AI pages, reported or held rooms.
- [ ] No unit for EU/EEA/UK/CH/outermost/nearby/unknown, a standalone window, a touch device in a room.
- [ ] No unit in a room or for a viewer covered by a Jam Pass, or with an unverifiable token.
- [ ] Auto ads, Auto optimize, overlay formats, ad intents, "Fill empty in-page ads" off in AdSense (owner).
- [ ] Sensitive categories blocked in AdSense (owner).
- [ ] Privacy v2 live (`npm run release:legal` passed); `/terms` live; `/ads.txt` shows every id.
- [ ] Chat check `checked`; its fallback alert reaches the owner.

---

## 11. Rollout and work breakdown

Everything stays inert until the owner sets `ADSENSE_CLIENT`, the slot ids and the master switch, and that switch
cannot take effect until the notice v2 is live (E3) and the chat check is running (E6). Each step is one commit on a
short branch off `main`, merged back after its checks. At every step: `npm run build`, `npm run lint` (zero
warnings), `node --check server.js`, `npm run test:ads`, and the anonymous path with nothing set (a room, a sheet,
drops) in the scratch build.

| # | Step | Files | Its own check (needs no later step) |
|---|---|---|---|
| 0 | **Merge `wip/chat`** (keep the GA paragraph in `PrivacyPage.jsx`) | `wip/chat` | the chat spec's own checks; `/inbox` loads |
| 1 | `test:ads` scripts; `/ads.txt` with several ids; optional `google-adsense-account` meta | `package.json`, `server.js`, `test/ads-txt.test.mjs` | unit; `curl` on a scratch server |
| 2 | Region gate (with the trusted-peer rule and the extended list) | `server/adRegion.js`, test | unit |
| 3 | Ad settings store + `/admin` Ads card (switches only) | `server/adSettings.js`, routes, `AdminAds.jsx` | unit; admin screenshot at 1440 |
| 4 | Sheet screen + terms + words + licence + review store + admin queue | `server/adSheetScreen.js`, `server/data/*`, `AdminAds.jsx` | unit (fixture); admin queue screenshot |
| 5 | Room title word scan on create and rename; mask failing public titles in the room list | `server.js` | integration: a failing title is masked or refused, and masked in `/api/rooms/public` |
| 6 | Eligibility, `adPlans` (pull, removals, `broadcast()` hook, sweep, tokens, incidents), `adHoldUntil`, `adsBlocked`, `roomCoveredByPass`, `adAuth`, calendar `sensitive`, `/api/ads/plan`, `ad_plan_req`; the admin card gains chat state and counts | `server/adEligibility.js`, `server/adPlans.js`, `server.js`, `server/eventCalendar.js` | unit; integration 1-15 (legal via fixtures) |
| 7 | Client runtime + placement F: `AdSlot`, the cover watcher, `adPlan.js`, `adRuntime.js` fixes, the tripwire; remove the banner, `NaturalBreakAds` mount, `SiteSponsorSlot`, the hint; drop `VITE_ADSENSE_*`; page-ink rules; static nav | `src/utils/*`, `App.jsx`, `NewsPage.jsx`, `PageInkWorkspace.jsx`, `MyStudioPage.jsx`, CSS, build files | build; UI 1, 4, 6-9, 11, 13 on `/news` |
| 8 | Placement D: settle rule, fixed status block, spectator removals | `PublicWatch.jsx`, `LiveRoomCanvas.jsx` | UI 1, 2 |
| 9 | Placement C (built off): column, overlay offsets, `adFloating.js`, CSS scan test, chat drag clamp, `useAdColumn()` | `App.jsx`, `studio-layout.css`, `useLayoutTier.js` | unit (CSS scan); UI 3, 5 |
| 10 | Router full-load rule (`navigate` and `popstate`); NotFound page; pattern 404s; `/index.html` through the shell; sitemap trim | `Router.jsx`, `src/data/routes.js`, `NotFoundPage.jsx`, `server.js` | unit; UI 12, 14 |
| 11 | Copy: Safety, Parents, FAQ, MyStudio, Home (2.6, 6.10); v1 notice's ad sentence; audience signal (6.9) | components, `index.html` | build; screenshots at 375 |
| 12 | Studio privacy links and the nickname field (6.13); privacy form device code + admin lookup (5.1) | `App.jsx`, chat panel, `ContactPage.jsx`, `server.js`, admin | UI: each link present; a device code round-trip |
| 13 | GA: cleaned addresses, GPC/DNT skip, region strip | `index.html`, `Router.jsx`, `server.js` | unit; UI 15 |
| 14 | Server-rendered text for the trust pages (data modules) | `src/data/pages/*`, `server/pageSeo.js`, pages | unit; UI 16; `curl` with JS off |
| 15 | Retention fixes; `RETENTION_VERSION = 2` | `server.js`, `server/retention.js` | unit with an injected clock |
| 16 | The legal lock + privacy v2 + Terms + About line + JSON-LD, served only when complete; `release:legal`; Vite plugin | `src/data/legal/*`, `server/legal.js`, `PrivacyPage.jsx`, `TermsPage.jsx`, `AboutPage.jsx`, `SiteFooter.jsx`, `vite.config.js`, `scripts/release-legal.mjs`, tests | `legal-lock` passes; `release:legal` fails until the owner's details are in; integration 15 |
| 17 | `MONETIZATION.md`, `RUNNING.md`, `ARCHITECTURE.md`, `ROADMAP.md` | docs | read-through |
| 18 | Policy checklist (10.4) on a scratch build with dummy ids, using the test hooks for E3 and E6 | `scripts/ads-ui-verify.mjs` | all boxes ticked, screenshots read |

Deploy order: steps 0-15 and 17 can deploy as they merge (ads stay off: no ids, master off, E3 false). Step 16
deploys with `LEGAL_PAGES` unset. When the owner's details and the lawyer's answers are in, `npm run release:legal`
passes, the owner sets `LEGAL_PAGES=v2` and restarts. Ads switch on last (section 12).

---

## 12. Owner steps, in order

1. **Ask the coloring-sheet seller**, in writing: (a) a copy of the licence that lets you show the sheets publicly
   and in an ad-supported site; (b) a warranty that the seller had the rights to grant it; (c) whether the
   artwork, titles or descriptions were made with AI and whether a person reviewed them. Weak answers → turn on
   "reviewed sheets only" before ads (open question 6).
2. **Lawyer** (or an FTC-approved COPPA Safe Harbor) reviews chat, ads and Analytics together, with section 13, the
   evaluation's lawyer questions, and the list of child text that is never AI-checked (3.4). Answer the `DECISIONS`
   fields (6.1).
3. **Supply the operator details**: the exact public name (confirm "Steady Steps Parenting"), legal name, legal
   form, postal address, phone, email, governing-law state, days to answer a parent, effective date.
4. **Supply the Jam Pass refund wording** and approve the Terms draft (6.4).
5. **Search Console**: verify drawesome.art, submit the sitemap, submit the site-level "Tag for Child Directed
   Treatment".
6. **Google Analytics admin**: Google signals and ads personalization off; no Google Ads link; shortest retention;
   enhanced measurement "Page changes based on browser history events" off. Tell the developer, who records
   `gaHistoryEventsOff: true`.
7. **Ask AdSense support** two questions: does an installed web app window count as a window without navigation
   controls; and is removing an ad unit from the page when a dialog opens (and reloading a page when an
   unrequested Auto ad appears) acceptable.
8. Fill `src/data/legal/` (or send the details); run `npm run release:legal` until it passes; set `LEGAL_PAGES=v2`;
   restart.
9. **AdSense**: create the account with an adult's Google account; add payment details; add drawesome.art; verify by
   Search Console or ads.txt (`ADS_TXT_PUBLISHER_IDS=pub-…`, restart, check `/ads.txt`); request review; at the
   consent-tool prompt choose none (Europe is gated off).
10. After "Ready": Auto ads off, Auto optimize off, overlay formats off, ad intents off, "Fill empty in-page ads"
    off; block every standard sensitive category; Limited ads as the lawyer advises.
11. Create three fixed-size display units (side 160×600, live 300×250, news 300×250); set `ADSENSE_CLIENT` and
    `ADSENSE_SLOT_*`; restart (no rebuild).
12. Confirm the chat check shows "Checking every message" in `/admin`.
13. `/admin` → Ads: master on (C stays off). Watch the Policy center and Ad review center weekly; check `rdp=1` in
    an ad request; confirm the payment-address PIN when it arrives.
14. After a few weeks without policy notices, decide on C (open question 3).

---

## 13. Open questions for the owner (each with the default the build uses)

1. **Which rooms does a Jam Pass cover?** Default: every room the holder owns or co-hosts, any audience: no ads for
   anyone in it.
2. **Free private rooms and Google:** an ad request sends Google the page address, and a private room's address
   contains its code. Default: private rooms get C (when C is on) as you decided; the notice says Google receives
   page addresses; the admin switch "Ads in private rooms" turns them off at once.
3. **Desktop side column (C):** default built but off at launch; switch on after a few weeks without policy notices.
4. **Phones and tablets in rooms:** default no ad at all. No new screen is built just to carry an ad.
5. **Ads follow the chat check everywhere:** default yes, site-wide, including pauses when the check's monthly $20 or
   daily share runs out.
6. **Third-party sheets:** default automatic screen plus a review queue (about 365 sheets today); "reviewed sheets
   only" stays off unless the seller's answers are weak or the art is AI-made.
7. **Memorial and sensitive events, and artist studios:** default no ads in studios at all in v1, and none in rooms
   held by a sensitive event.
8. **Region list:** default no ads in the EU, EEA, UK, Switzerland, the EU outermost regions, unknown countries, and
   GG JE IM GI AD MC SM VA FO GL SJ BL PM NC PF WF TF.
9. **Google Analytics in Europe, the UK and Switzerland:** default off there.
10. **Retention for data with no time limit today:** default guest saved pictures 12 months after last use, usage
    records 90 days, report text 90 days.
11. **Accounts for children under 13:** default `guests_only` wording; the lawyer may choose `parent_creates`.
12. **The AdSense "prior visits" sentences:** default keep them, followed by "On Drawesome this is turned off".
13. **How fast you answer a parent's request:** default 30 days.
14. **Hosting:** default the notice names Cloudflare and says Drawesome runs on its own server; you confirm where
    production runs and whether any other host or email service must be named.
15. **Ads on `/events`, `/wall` and `/gallery`:** default none until Wall posts are held for review.
16. **Refund wording for Jam Pass in the Terms:** no default; needed before v2 ships.
17. **The public name:** default "Steady Steps Parenting" (you typed "steadystepsparenting"); confirm the spelling.
18. **Zero data retention for coloring pages and the paint buddy:** default leave the code as is and say exactly
    what is set (`as_configured`); you may ask for ZDR there too, which may limit the image models available.
19. **Automatic ads-off from incidents:** default after three different networks report an Auto ad within
    10 minutes; otherwise alert only.

---

## 14. Review changes

Each finding from `design-scratch/adsready/review.md`, and what changed.

1. **A is a navigation screen and moves after the request (HIGH): accepted.** A is removed. It is listed in 2.4 with
   the reviewer's measurements (67 px and 787 px moves, CLS 0.035 and 0.35) and the policy quotes. New rule R13
   bars navigation, tool, account and exit screens. Section 1 tells the owner plainly that phones and tablets have
   no compliant room placement.
2. **B moves about 330 px and is a tool screen (HIGH): accepted, and B is not built.** Turning B off but building it
   would still leave code for a screen R13 bars. The device replay problem (hidden drawings kept in IndexedDB) is
   recorded in 2.4.
3. **Hiding covered units breaks AdSense's code rules (HIGH): accepted.** R4 now keeps overlays off the unit by
   layout (C: overlay offsets, measured: the Rooms sheet backdrop covered all 9 points without the offset and none
   with it; D, F: static nav, tray hidden), and a watcher removes the unit (never hides it) if anything still lands
   on it. The watcher uses `elementsFromPoint` as suggested, plus a rect check for `pointer-events:none` layers,
   which hit testing cannot see; a CSS scan test keeps that list complete. The tripwire no longer sets
   `display:none`: it reports, turns ads off for the tab and reloads. Hiding *unfilled* units stays, because Google
   documents it (`as_10762946.txt:41-47`). The owner asks AdSense support about removal and reload (12, step 7).
4. **The operator lock has holes (HIGH): accepted, all six parts.** (a) v2 text and operator details now live only
   on the server; the client renders v2 only on the server's shell meta and `/api/legal`. (b) A `DECISIONS` object
   joins the lock, and a marker scan covers `[decision`, `(The table`, braces and the rest; the retention and "what
   other people can see" sections are written out in full. (c) New `npm run test:ads`, and the build runs the
   marker scan through a Vite plugin (the Docker context excludes `scripts/`). (d) No env override: fixtures enter
   only as parameters or through the test-only loader hook. (e) The `legalName`-contains-`name` check is gone, and
   `name` is now a required, unconfirmed field. (f) The About line and the JSON-LD `parentOrganization` moved inside
   the lock.
5. **G sits above unreviewed Wall drawings and loads late (HIGH): accepted.** G and calendar event pages
   (`/events/<id>` shows up to 60 Wall posts) are removed, with the same reason as `/wall` and `/gallery`.
6. **D is never re-checked (MEDIUM-HIGH): accepted.** The spectator socket now carries removals (3.7). D also gets a
   settle condition and a fixed-height status block, because the 10-second poll toggles a section above the box
   (found while fixing this).
7. **Plans go stale (MEDIUM-HIGH): accepted, with a different mechanism.** Plans are now pulled at the moment of the
   request (`ad_plan_req` for C, REST at mount for D and F). Removals come from direct calls, a `broadcast()` hook
   that sees every `sheet` broadcast, and a 5-second sweep, so no list of 15 call sites has to stay complete. The
   flag state moved to a persisted `room.adHoldUntil` (3.9). The reviewer's "ask when A or B opens" is moot with A
   and B gone.
8. **Pass holders get ads when their token can't be verified; co-hosts (MEDIUM): accepted.** E4 fails on an
   unverifiable token (sockets and REST). E7 covers co-hosts, which keeps the "a room you host" copy true.
9. **Requests repeat without a user action; Back keeps the script (MEDIUM): accepted.** R6 now says a removed unit
   never returns in that visit, for every placement. The Router rule covers `popstate` with `MessagesPage.jsx`'s
   reload pattern.
10. **`unfill-optimized` means filled (MEDIUM): accepted.** Treated as filled; an incident tells the owner the
    setting is on.
11. **E6 claims more than it covers (MEDIUM): accepted.** 3.4 now says what E6 is and is not, lists the child text
    that is never AI-checked for the lawyer, and the notice and Terms describe the check only when it runs.
12. **The privacy draft overstates the code (MEDIUM): accepted, all items.** Usage records list nickname, account id
    and room code. ZDR is claimed only for the chat check (a `zdrWording` decision covers the rest). The paint
    buddy is listed. The "Account → Device id" screen is replaced by a device code on the privacy form, with an
    admin lookup (step 12). The name field becomes "Nickname". "Manage an account" is gone. The GA setting is a
    lock condition. Privacy links go where children type (6.13).
13. **Merge order (MEDIUM): accepted.** `wip/chat` merges first (step 0); `/inbox` is in the route table;
    `App.jsx` and `server.js` spots are named by code; the stale `wipeLists.js` reference is fixed;
    `wip/brushmix-b` noted as no conflict.
14. **Steps can't be checked alone; no safe test hooks (MEDIUM): accepted.** The breakdown is reordered so each step
    has a check that needs no later step (the title scan checks itself in step 5; the client runtime ships with F
    in step 7; the admin card gains chat state in step 6). Test hooks are a loader file in `test/`, which the
    runtime image never contains (10.0). The JSX render test is replaced by a module renderer test and a browser
    parity check. The rate-limit test gets its own server.
15. **The upsell link is 24 px under page units (MEDIUM-LOW): accepted.** The line is removed (2.6).
16. **Anyone can switch ads off (MEDIUM-LOW): accepted.** Incidents need a server-issued plan token bound to the
    network prefix, and auto-off needs three different prefixes; `covered` and `fill_optimized` never switch off.
17. **The sheet screen leaks; the term list and dictionary don't match the text; rights doubt is wider (LOW-MEDIUM):
    accepted.** Re-run with fixes (`v2/sheets-v2-result.json`): 770 / +266 / +365 / 4,893 passing (77.7%); the
    reviewer's Zombies 4 and Patrick sheets now fail. The text now says ordinary words are listed on purpose and
    measures the cost (48 sheets, one clearly harmless). The dictionary is named as SCOWL, shipped with its licence
    notice. The owner asks the seller about licence, warranty and AI (12, step 1).
18. **Smaller gaps (LOW): accepted.** C's box moved to y=16 and re-measured: it fits at 1366×768 (bottom 636), 150 px
    to the canvas, 158 px to the nearest control; minimum height now 680. Any touch screen excludes C. Calendar
    events gain `sensitive`, and studios are out of ads entirely. 404s decide dynamic paths by pattern only. FO, GL,
    SJ, BL, PM (and NC, PF, WF, TF) join the region list. `/index.html` goes through the shell.

Nothing was rejected. Two suggestions were superseded: "ask for the plan when A or B opens" (A and B are gone; C and D
pull at request time instead) and "ask AdSense support before hiding Google-placed units" (the tripwire no longer
hides anything; the support question stays as an owner step).

---

## Appendix A. Measurements and prototypes [ran]

All under `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/adsready/`:

- `app/`: scratch copy of `main` (`git archive`), built with dummy ids (`VITE_ADSENSE_CLIENT=ca-pub-0000000000000000`,
  slots `1111111111`, `2222222222`); servers on ports 9570-9575 and 9578 with their own `data-<port>/` folders;
  accounts, Stripe and AI unset.
- Revision 1: `measure.mjs` → `measure-*.json`, `shots/`; `proto.mjs` → `proto-results*.json`, `proto/`;
  `sheets/screen.mjs`, `sheets/unknown.mjs` → `sheets/*-result.json`.
- The review: `review/measure-review.mjs` → `review/measure.json`, `review/measure-replay-last_lobby-visited.json`,
  `review/shots/`; `review/sheets/residual.mjs` → `review/sheets/residual-result.json`.
- Revision 2:
  - `v2/proto-side.mjs` → `v2/side-results.json`, `v2/shots/side-*.png`: C at 1366×768, 1440×900, 1920×1080 with
    the box at y=16, and the Rooms sheet open with and without the overlay offset.
  - `v2/sheets-v2.mjs` → `v2/sheets-v2-result.json`: the sheet screen with the review's fixes, over the public
    index copy.
- Google hosts were stubbed or aborted in every run; the external host list in each JSON shows only
  `pagead2.googlesyndication.com`.
