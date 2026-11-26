# Spec: footer contrast and page accessibility, a "What's new" page, a free-plan saved-board limit, and "Your rooms"

Feature key: `site`. Repository `/home/craig/Projects/happypaint-release-20260929`.

Base: production runs `main` at `06b3cfe` (deployed 2026-11-25, `ROADMAP.md:21`). Since then `main` gained
docs (`a7503b7`: `ROADMAP.md` and `docs/specs/`) and `2e30136` ("Make the footer readable on the homepage and the
discovery pages"), which removes the two `discovery.css` rules that caused the owner's footer complaint and adds
`scripts/footer-contrast-verify.mjs`. (Reviewer, 2026-11-26: `main` was fast-forwarded to `2e30136`
(`git reflog show main`: "fetch -q . bots-buddy-connect:main"), so `main` and `bots-buddy-connect` are the same
commit and step 1 has nothing to merge. Production still runs `06b3cfe`, so the footer bug is live until the next
deploy.) Code at `2e30136` equals `06b3cfe` except those two files, so every `path:line` below is valid at both,
except `src/components/discovery.css` lines 169-170, which exist at `06b3cfe` and are gone at `2e30136`.

Work in progress this spec builds on and must not collide with:

- `wip/bugs` (touch pinches, the `fill` op, 8:5 replays and thumbnails, the `/live` crop, first-view centring,
  image import placement, symmetric shapes, and the wipe lists moved to `src/utils/wipeLists.js`). It edits
  `server.js` in 26 hunks, `src/App.jsx` in 73 hunks and `src/App.css` in 3 hunks; section 11 lists where this
  spec's hunks sit relative to them.
- `wip/gate` (`server/messageGate.js`, `server/messages.js`, `MessagesPage.jsx`, four `server.js` hunks around
  lines 7595 to 8423). Nothing here touches those files or lines.

How to read the evidence tags:

- **[read]** I read the cited lines at `2e30136` (and `06b3cfe` where noted).
- **[ran]** I executed it outside the repo, in
  `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/site/`
  (results in Appendix A). Nothing in the repo or in production was changed or contacted.
- **[design]** New behaviour this spec introduces.

---

## 1. Summary and non-goals

### What ships

1. **Readable footer and page shells, with a reusable contrast check.**
   - The footer bug: at `06b3cfe` every footer link and heading on `/`, `/gallery`, `/events`, `/events/<id>`,
     `/studios`, `/friends` and `/messages` measured **1.24:1** (`#181916` text on `#252c29`) [ran]. Cause:
     `public-pages.css:51-54` paints every footer dark, discovery pages included, while the older
     `discovery.css:169-170` (at `06b3cfe`) still colored those pages' footer text near-black for the light footer
     they used to have; the discovery rule wins on text color by specificity [read]. `2e30136` removes the two
     rules. This spec keeps that fix and finishes the job:
   - Four smaller AA failures in the page shells around the footer (the vermilion "Join an Art Jam" and
     "See Jam Pass" buttons at 3.85:1, two blue links at 4.39 and 4.40:1, a grey-green note at 3.74:1) [ran].
   - The floating "Doodle here" tray covers the footer's last line ("To flag a drawing or chat message, use Report
     in the studio.") at phone width on every page that has it [ran].
   - Keyboard focus on footer links is hard to see: the ring is the page's blue (`#2d6cdf`, `App.css:5811-5818`, or
     `#23566c`, `discovery.css:51`) on the dark footer, **2.94:1** and **1.78:1**, under the 3:1 that WCAG 1.4.11
     asks of a focus indicator [ran]. The footer gets the brand's acid yellow ring (`#e9f35a`, 11.85:1). One card
     ring outside the footer fails the same way (the vermilion Inktober invitation card on `/gallery` and `/events`,
     2.04:1) and gets an ink ring.
   - `scripts/contrast-verify.mjs`: a general version of the committed footer script that measures every text on
     every public page (or only the footer), at 390 and 1440 px, light and dark color schemes, with real
     alpha compositing, pixel sampling over gradients and images, the WCAG exemption for disabled controls, and a
     `--focus` pass that tabs through the page and measures each focus ring. After the fixes it reports
     **0 text failures across 27 routes x 2 widths x 2 schemes** and **0 focus-ring failures in the footer on 21
     routes** [ran].
2. **"What's new" at `/news`.** A public page with dated entries of shipped changes, newest first, and a short
   "Coming next" list that names only work that exists on a branch or in a reviewed spec, with no dates. The
   entries live in one data file, `src/data/news.js`, that a unit test checks for honesty (every entry cites the
   commit or release record it describes, and its date must equal that commit's date). Linked from the footer and
   the nav's "Explore" group, with its own title, description, canonical URL, sitemap entry and crawlable HTML.
3. **A saved-board limit on the free plan.** A *board* is a private canvas an account owns (the "My boards" list on
   `/me`, `MyStudioPage.jsx:344-350`). Free accounts may own up to `FREE_BOARD_LIMIT` (default **10**) boards at a
   time; Jam Pass holders up to `JAM_PASS_BOARD_LIMIT` (default **100**). The limit stops only the *creation* of a
   new board. Nothing is ever deleted because of it: boards above the limit (from before the limit, or after a Jam
   Pass lapses) all stay and keep working. To free a slot, an owner can now delete a board they own. The limit is
   active only where accounts and the Jam Pass catalog are configured; anonymous painting, public rooms, `/draw`,
   device saves and saved pictures are unchanged. Two things never use up a board (reviewer): a "Play Messy Bots"
   game room (`botPrefs.gameRoom`), and a board nobody has drawn on once it is a day old (open question 13).
4. **"Your rooms".** The account list of rooms you've been in already exists (`GET /api/me/rooms`,
   `server.js:10430-10567`, shown by `MyRooms.jsx` on `/me`, `/rooms` and in the studio's Rooms panel) [read]. This
   spec makes it dependable and brings it to the homepage:
   - A dedicated, capped per-account store of rooms visited (replacing the analytics records it reads today, which
     are evicted after the 1,000 most recent visitors, `server.js:448`, `:722-726`) [read], erased on account
     deletion.
   - For anonymous visitors, the existing device list (`happypaint:recent-rooms:v1`) gains whether anyone is
     painting there, when it fades and (for private rooms only, see 7.5) the room's picture, through a capability
     check that reuses the per-room key each visitor already holds (`mentionKey`, `server.js:4472-4502`) [read]. No
     new browser store.
   - Room pictures are baked by whichever member the server asks, and the server only checks that the bytes are a
     JPEG of the right size (`server.js:1467-1476`, `:5678-5692`) [read]; any member can send any image (the
     architect's prototype check K does exactly that in `MAIN`). So pictures are shown only for private rooms
     (audience `friends`), whose members are invited; public rooms, artist studios and sketchbook pages show their
     title or emoji tile instead, in every list including today's account list (7.5, open question 14).
   - On `/me`, "My boards" (owned, with the limit counter and Delete) and "Rooms you've been in" (everything else,
     with Remove from list) become two sections.
   - On the homepage, a "Jump back in" row of up to four of your rooms, shown only when there is something to show.
   - Private-room rules hold everywhere: a room appears only to someone who has been inside it, only while it
     exists, never to a signed-out device when entering it would need an account, and never with anyone else's chat.

### Non-goals (v1)

- A dark color scheme for the site. Nothing in `src/` reacts to `prefers-color-scheme` today [read: grep finds no
  rule]; the audit confirms dark-scheme visitors get the same light pages, with the same results. Browser-imposed
  dark modes (Chrome Android "auto-darken web pages", Samsung Internet's dark mode) are NOT covered: the reviewer
  found that the audit's forced-dark run never engaged in headless Chromium (Appendix A), so step 1 adds a manual
  check on a real Android phone with auto-dark on.
- Changing the footer's design, its links (other than adding "What's new") or its dark ground.
- Limits on saved pictures (`/api/artworks`, `MAX_SAVES = 12` for everyone, `server.js:7539`), on the device
  gallery (`MAX_GALLERY_ITEMS = 10`, `src/App.jsx:218`), on sketchbooks, artist studios (their own quota of 5,
  `server.js:269`), My Coloring Book, films or public rooms.
- A news feed (RSS or Atom), email updates, a "new" badge in the nav, or comments on entries.
- An editor for news entries in `/admin/curator`. Entries are edited in a data file and shipped with a deploy.
- Undo for a deleted board, or a "recently deleted" bin (open question 7).
- Showing rooms someone has only watched (spectators of `/live/<CODE>`) in "Your rooms".

### Rejected alternatives (one sentence each)

- *Make the footer light again on discovery pages*: the dark footer is the current design everywhere else
  (`b9dfb0e`, 2026-11-21); one footer look is simpler and the dark one measures 10.59:1 at its lowest [ran].
- *Count boards with a full scan of the room folder on each check*: 60 ms per check at 5,000 room files and 225 ms
  at 20,000, blocking every live canvas while it runs [ran]; an in-memory index costs 0.05 to 0.12 ms per check
  after a one-time boot build [ran].
- *When the limit is reached, let the new board open but leave it unowned*: an unowned private room ages out after
  12 hours plus a little per stroke (`server.js:247-250`), so art made there would silently disappear.
- *Hide or lock boards above the limit*: that takes away art people already made, which the owner ruled out.
- *Keep "rooms you've been in" in analytics*: analytics keeps the 1,000 most recently seen visitors, anonymous
  devices included, and 2,000 sessions (`server.js:447-448`, `:718-726`) [read], so a returning child's list empties
  without warning; product data should not depend on analytics retention.
- *Store room thumbnails on the device for anonymous visitors*: needs a new browser store, a capture step inside the
  studio (the engine has a strict no-jank budget), and shows a stale picture; the server already keeps a 320 x 200
  picture of each room (`server.js:1446-1490`, `src/App.jsx:9423-9440`) [read].
- *A public thumbnail route for any room code*: turns room codes, which are passwords for private rooms, into
  something that can be probed; the capability check answers "unknown" identically for a wrong key, a missing room
  and an expired room [ran].
- *Show the member-baked picture of public rooms on the homepage* (reviewer): any member of `MAIN`, a guest
  included, can be the one asked for the picture and can send any JPEG; it would then sit on the homepage of every
  child who visited `MAIN`. A trustworthy picture of a public room needs the server to render it (the trusted
  checkpoint renderer, `server/checkpointRenderer.mjs`); that is a follow-up, not v1.
- *Count every owned board, empty or not* (reviewer): a dead invite link or a curious tap on "Start a new board"
  claims an empty board that then lives 30 days (`server.js:2968-2970`) and would use a slot the whole time.
- *Put `/news` in `DISCOVERY_PATHS`*: `test/discovery-seo.test.mjs:7` pins that list exactly and
  `renderDiscoveryLanding` would render the discovery landing for it; `/news` goes with the other plain pages in
  `PAGE_META` (`server.js:12943-12985`) and `LEGACY_PAGE_META` (`src/data/legacyPageMeta.js`) instead [read].
- *Dates for news entries typed by hand*: the owner asked for no invented dates; each entry cites its commit and a
  test compares the date with git.

---

## 2. User experience

### 2.1 Vocabulary used in copy

| Word | Meaning | Never |
|---|---|---|
| board | a private canvas you own (shown under "My boards") | "room" for an owned board in plan copy, "project", "file" |
| room | any shared canvas, public or private | |
| Rooms you've been in | rooms you opened in the studio (not `/live` watching) | "history", "visited rooms" |
| What's new | the `/news` page | "changelog", "release notes", "blog" |
| Coming next | the short list of work underway | "roadmap", "soon", any date |
| delete | remove a board for good | "archive" |
| Remove from this list | hide a room from your own list; the room is untouched | "delete" |

US spelling everywhere ("color", "center"), as the 2026-10-01 spelling pass did (`ca57a33`).

### 2.2 Footer and page shells

What changes on screen:

- The footer text is light on the dark ground on every page (done by `2e30136`).
- The footer gains one link, **What's new** (`/news`), as the first link of "Around the studio"
  (`SiteFooter.jsx:26-36`).
- When the floating "Doodle here" tray is on the page (every page wrapped by `PageInkWorkspace`,
  `Router.jsx:110`, `:225`), the footer keeps 64 px of extra room under its last line so the tray never covers it.
- Three vermilion buttons get a slightly deeper vermilion, `#c93a22` instead of `#e7472d`: the masthead
  "Join an Art Jam" (`jam-poster.css:50-54`), the homepage plan "See Jam Pass / Get Jam Pass"
  (`home-plans.css:38-41`) and My studio's "See Jam Pass" (`my-studio.css:25`). Their cream label then measures
  5.00:1. `#e7472d` stays the accent everywhere it is not the ground of small text (open question 2).
- Two blue texts move from `#2d6cdf` to `#2457b8` (6.06:1): the Inktober "Browse all Inktober artist studios →"
  link (`seasonal.css:352-358`) and the room-code pill on `/live/<CODE>` (`PublicWatch.jsx:199-206`, border and
  text).
- `/planet`'s "Last updated" note moves from `#6b8a7c` to `#4b6a5d` (5.86:1) (`seasonal.css:600`).
- Footer links and buttons show an acid yellow focus ring (`#e9f35a`, 3 px, offset 3 px) instead of the page's
  blue one. The Inktober invitation card (`discovery.css:120-121`, vermilion ground) shows an ink ring (`#181916`,
  4.49:1).

Nothing else on these pages changes.

### 2.3 What's new (`/news`)

Shell: the `field-guide` page shell used by About and FAQ (`public-pages.css:71-80`): paper ground, one readable
column on phones. `SiteNav current="/news"`, `SiteFooter`. Inside `PageInkWorkspace` like the other guides.

Phone (390 px), top to bottom:

```
WHAT'S NEW                                   <- kicker, small caps body font
Drawesome, changed and changing.             <- h1, poster font
What we changed, newest first, and the       <- deck
short list of what we're building now.

[ Coming next ] -------------------------------------------
  Being built now. Plans can change, and we only list work
  that is already underway.
  • Fill that everyone in the room sees
    When you pour paint with Fill, friends in the room will see it too.
  • Lines and shapes that follow symmetry
    ...
-----------------------------------------------------------

November 2026                                 <- h2 per month
  NOV 25  Share a picture to X or Instagram   <- <time> + h3
          It all happens in your browser...   <- p
          See the Wall ↗                       <- optional link
  NOV 24  Paint bots and the Messy Bots game
  ...
October 2026
  ...
```

Desktop (>= 900 px): two columns, the dated list on the left (about two thirds), "Coming next" as an `<aside>` on
the right that scrolls with the page (not sticky). Month headings in the poster font; entry titles in the body
font, weight 760; dates in small caps. No cards, no icons, no images: the page is text set as a poster, per
`DESIGN-DIRECTION.md` "Typography that creates the composition".

Each entry is an `<article id="<entry id>">` so `/news#pen-path-tool` links to it. Dates render as
`<time dateTime="2026-11-24">Nov 24</time>`. Exact copy for the initial entries and coming-next items is the data
in section 3.2; section 12 has the rules for writing more.

Empty states: the data file always has entries. If `COMING_NEXT` is empty, the aside is not rendered (no "nothing
planned" box; `DESIGN-DIRECTION.md` "Empty modules that ... announce they are empty").

Links: nav "Explore" group gains **What's new** as its last item (`SiteNav.jsx:31-41`); footer as in 2.2.

### 2.4 Saved boards

Limits apply only where the limit is *enforced* (section 9: accounts configured, Jam Pass catalog configured and
`FREE_BOARD_LIMIT > 0`). Where it is not enforced, nothing in this subsection appears.

**My studio (`/me`), signed in.** The "My boards" section (`MyStudioPage.jsx:344-350`) becomes:

```
My boards                                   3 of 10 boards    [ Start a new board + ]
[card] [card] [card]
```

- The counter: free `"{owned} of {limit} boards"`; Jam Pass `"{owned} of {limit} boards"`; over the limit
  `"{owned} boards · free accounts keep {limit}"`; Jam Pass with `JAM_PASS_BOARD_LIMIT=0`: `"{owned} boards"`.
  `{owned}` counts only boards that use a slot (3.3): an owned board nobody has drawn on that is more than a day
  old shows the meta line `Nothing drawn yet · doesn't use a board` and keeps its Delete button; an owned Messy
  Bots game room is listed under "Rooms you've been in", not here.
- Each owned card (the existing `MyRooms` card) gains a quiet **Delete** button. Two steps, inline, like saved
  pictures (`MyStudioPage.jsx:184-191`):
  - Step 1: **Delete**.
  - Step 2: `Delete "{title}" for good? Everyone's drawings on it go too.` **Yes, delete** · **Keep**
  - While anyone is in the board: `Someone is painting here right now. Try again when the board is empty.`
  - Done: status line `Board deleted.` and the counter updates.
- **Start a new board** while full does not navigate. It opens an inline note under the heading (role `status`):
  > Your {limit} free boards are full. Delete a board you're finished with to start another.
  > Jam Pass, the plan for grown-ups, keeps up to {pass} boards. **About Jam Pass ↗**
  For a Jam Pass holder at the cap: `You have {limit} boards, the most a Jam Pass keeps. Delete one you're finished
  with to start another.` (no upgrade link). Over the limit after a lapse: `Your {owned} boards are all safe.
  Free accounts keep {limit} at a time, so to start a new one, delete boards until you have fewer than {limit}.`
- The link goes to `/jam-pass` (adult checkout is already enforced there). The Jam Pass sentence and link appear
  only when `/api/billing/config` answers `configured: true` (catalog validated AND checkout enabled,
  `server/billing.js:676`); while checkout is paused or the catalog fails validation the note stops after the
  first sentence, so a child is never pointed at a plan nobody can buy. No other upgrade prompt appears on the
  page while not full; the existing Plan block (`MyStudioPage.jsx:38-102`) stays as it is plus one line in its
  free-plan text: `Free accounts keep {limit} boards; Jam Pass keeps up to {pass}.`
- Reviewer: the architect's link label "Show a grown-up Jam Pass" is a direct exhortation to a child to get a
  parent to buy, which the UK CAP Code (rule 5.9) forbids and the FTC's guidance on marketing to children warns
  against; `ROADMAP.md` already lists a UK Children's Code legal review. Upgrade copy states a fact and links to
  information, it never asks the child to do anything.

**In the studio and elsewhere.** Every place that mints a private board (reviewer: the architect listed two; there
are eleven call sites):

| Entry point | How it mints | At the limit |
|---|---|---|
| `createPrivateRoom` (`src/App.jsx:11662-11674`), called by the chat panel's "Create a private room" (`:13039`) and the blocked card's "Start my own room" (`:14250`) | client code, then `/join/<CODE>` | pre-checks `GET /api/me/boards` (C5) and opens the board limit card without navigating |
| My studio "Start a new board" (`MyStudioPage.jsx:347`) | `createInviteCode()` then `/join/` | pre-checks; inline full note (above) |
| Studio Rooms panel "Create" (`RoomLobby.jsx:40-76`) | `POST /api/rooms` `{audience:'friends'}` | today any non-OK answer toasts "Couldn't make the room, please try again", which would mislead a full account; new: a 409 `board_limit` closes the lobby and opens the board limit card (C7) |
| `ParentsPage.jsx:91`, `:146`; `FamilyPage.jsx:120`, `:179`; `MarketingSite.jsx:75`; `ColoringBookPage.jsx:17` | `createInviteCode()` then `/join/` | no pre-check; the door refuses and the studio shows the board limit card (C6) |
| `FriendsPage.jsx:64` "Make a room code", `TogetherPanel.jsx:21`, `:44` | a code shown to share before anyone joins | no pre-check: the first signed-in person to enter owns the board (today's rule, `server.js:5213-5230`), so a full maker's friend may end up owning it; the maker is admitted without claiming |

The board limit card opens whenever the server refuses a join with `room_blocked` reason `board_limit` (a stale
tab, a typed code, a link from any page above). If a pre-check fails (offline, 5xx), the page navigates as today:
the server decides.

Board limit card (reuses `modal-backdrop` / `studio-modal`, z-index 200):

```
Your boards are full
Free accounts keep 10 boards at a time, and you have 10. Nothing has been deleted.
To start a new board, delete one you're finished with in My studio.
[ Open My studio ]  [ Draw in a public room ]  [ Draw on my own ]
Jam Pass, the plan for grown-ups, keeps up to 100 boards. About Jam Pass ↗
```

When the refused join came from a link or a typed code rather than from `createPrivateRoom` (the studio knows
which), the first line reads `Room {code} is empty now` and the second `Opening it would start a new board, and
your {limit} free boards are full. Nothing has been deleted.` (an old invite to a board that has since faded or
been deleted is the common case).

"Open My studio" → `/me#studio-boards-title`; "Draw in a public room" → the existing lobby (`setShowLobby(true)`);
"Draw on my own" → `/draw`. The Jam Pass line only for the free plan and only when `/api/billing/config` answers
`configured: true`.

**Taking a public room private** (`fork_private`, `server.js:6416-6470`) at the limit: toast
`Your {limit} free boards are full. Delete one in My studio to make a private copy.` (new `fork_denied` reason).

**Jam Pass page and homepage plans.** When `/api/billing/config` returns `boards`:

- `/jam-pass`, "What's in a Jam Pass?" (`FamilyPage.jsx:142-160`), new pair before "Art postcards":
  `<dt>More saved boards</dt><dd>Keep up to {pass} private boards at a time. Free accounts keep {free}. A board
  you haven't opened for a month or more can still fade, on every plan.</dd>` (reviewer: this is a paid benefit,
  so the fade rule a parent is paying around must be on the same line, not only in the FAQ).
- Homepage plans (`HomePage.jsx:125-156`): Free list `Keep {free} private boards`; Jam Pass list
  `Keep up to {pass} private boards`.

**Copy that must not appear**: "unlimited" (unless `JAM_PASS_BOARD_LIMIT=0`, then "as many boards as you like"),
"forever", any countdown, any copy telling a child to buy or to ask, show or persuade a grown-up ("Show a
grown-up", "Ask your parents"). Boards still fade after 30 to 90 days without a visit exactly as today
(`server.js:252-260`, the "Fades in Xd, draw to keep it" line in `MyRooms.jsx:24-29`).

### 2.5 Your rooms

**`/me`.** Below "My boards", a new section:

```
Rooms you've been in
[card] [card] [card] ...
```

- Signed in: every room from `GET /api/me/rooms` whose `role` is not `owner` (co-hosted and visited), newest first.
- Signed out or unconfigured: this device's recent rooms, enriched (2.6). On a deployment with accounts, private
  rooms are left out for a signed-out device and one line explains it:
  `Sign in to see the private rooms you've been in.` (only when at least one was left out).
- Each card keeps today's content (picture, title, Private/Public badge, "You were here 2d ago" or
  "3 here now", your own last chat line for accounts, "Fades in" for private rooms), except that the picture is
  shown only for private rooms (7.5): public rooms, artist studios and sketchbook pages get the featured emoji or
  a plain title tile in the same 8:5 box. A room this account is currently kicked from (`room.kickedProfiles`,
  `server.js:5144-5154`) is left out while the kick lasts. Owned Messy Bots game rooms and friend-pair rooms are
  listed here, not under "My boards". Cards for rooms you only
  visited (not co-hosted) gain a quiet **Remove from this list** button (one step, no confirm; undo is a fresh visit). For accounts it calls
  `DELETE /api/me/rooms/:code`; for a device it removes the entry from `happypaint:recent-rooms:v1`.
- Empty: the section is not rendered for accounts with no rooms; for devices the existing line
  `Rooms you visit will show up here.` stays (`MyRooms.jsx:85-91`).

When the limit is not enforced (no accounts, or no Jam Pass catalog), `/me` keeps one combined list under
"My boards" exactly as today, plus Remove from this list on visited (not owned, not co-hosted) cards.

**`/rooms`.** Unchanged layout ("Pick up where you left off" / "Your recent rooms", `RoomFinderPage.jsx:70-75`);
device cards now carry liveness too, and pictures for private rooms on a no-accounts deployment (7.5); public
rooms lose the picture they show today for accounts (S20).

**Studio Rooms panel.** Unchanged (`RoomLobby.jsx:104-110`); benefits from the same data.

**Homepage "Jump back in".** A new section directly after the masthead (`HomePage.jsx:80`, after
`<CuratedHeader>`), before "Pick a public canvas":

```
Jump back in                                   All your rooms ↗
[pic]  Castle mural          [pic]  Room K7QW2M
       You were here 2d ago         3 painting now
```

- Up to 4 rooms, newest first: 2 columns on phones, 4 from 900 px. Card: the room's picture (private rooms only,
  7.5; otherwise the emoji or title tile) in an 8:5 box (`object-fit: cover` is safe because room pictures are
  baked at 320 x 200, 8:5, `src/App.jsx:9433-9434`), title (or `Room {code}`), one meta line. The whole card is
  the link (`/join/{code}`, SPA-routed via `DiscoveryLink`).
- "All your rooms ↗" → `/me#studio-rooms-title`.
- Shown only when at least one room is confirmed (2.6). First-time visitors (no device entries and no stored
  session, both known synchronously from `localStorage`) get no section and no request. Returning visitors get the
  section's height reserved (`min-height` of one card row) from the first render, collapsed if nothing is
  confirmed, so the row arriving late never pushes "Pick a public canvas" under a tapping finger (reviewer:
  the architect's "mount when the data arrives" moved content after load).
- Not shown in the Curator preview (`AdminCurator.jsx` renders `CuratedHeader` only, so nothing to do) and never
  shown to crawlers (the server landing render is unchanged).

### 2.6 What a device's list shows (anonymous)

The device list (`getRecentRooms`, `src/utils/recentRooms.js:14-21`) is sent, code + name + key only, to
`POST /api/rooms/recent`. Only rooms the server confirms are shown, with its facts:

| Room state | Account deployment, signed out | No-accounts deployment |
|---|---|---|
| Public room, artist studio or public sketchbook page, valid key | shown with title or emoji tile and live count, no picture (7.5) | same |
| Private room, valid key | hidden; counted for the "Sign in to see" line | shown with picture and title (private rooms are open to guests there) |
| Expired, deleted, wrong key, unknown, or a private sketchbook page | hidden | hidden |
| Entry without a key (visited before keys existed) | hidden | hidden |
| Server unreachable | today's plain list, private entries hidden when accounts exist | today's plain list |

An entry the server does not confirm stays in local storage (it may be a room whose name key rotated; the next
visit refreshes it); it is just not shown.

### 2.7 What each kind of person sees

| Person | Footer, `/news` | Boards | Your rooms |
|---|---|---|---|
| Anonymous, no accounts on this deployment | fixed footer, `/news` | no limit, no counter | device list (2.6; pictures for private rooms only), homepage row |
| Anonymous, accounts on | same | "Sign in or create an account" (unchanged) | device list, public rooms only, homepage row |
| Signed in, free, under the limit | same | counter, Delete | account list, homepage row |
| Signed in, free, at the limit | same | counter, Delete, full note, studio card on new-board attempts | same |
| Signed in, over the limit (lapsed pass, or older boards) | same | all boards kept, counter, Delete, full note | same |
| Jam Pass | same | counter `of 100` | same |
| Accounts on but no Jam Pass catalog | same | no limit, no counter (as today) | account list |

---

## 3. Data model and persistence

### 3.1 Footer and page shells

No data. CSS and one inline style.

### 3.2 `src/data/news.js` (new) [design]

Pure data plus no imports, so the server (`server/newsSeo.js`), the page and the tests share it. Server code may
import from `src/data` (`Dockerfile:47` copies it into the runtime image) [read].

```js
// What's new at /news. Newest first. Every entry cites what shipped it:
//   source: a commit on main (7+ hex chars), several commits (the date is the newest one's day),
//   or a release record in docs/ whose file name carries the date.
// Dates are YYYY-MM-DD, the day the cited commit landed (git log -1 --format=%cd --date=short <sha>:
// the COMMITTER date; a rebased commit keeps its older author date).
// COMING_NEXT names only work that exists on a branch or in a reviewed spec, never a date.
// test/news-data.test.mjs checks all of this; read section 12 of docs/specs/site.md before editing.
export const NEWS_ENTRIES = [ /* entries below */ ];
export const COMING_NEXT = [ /* items below */ ];
export const NEWS_META = {
  title: "What's New on Drawesome | Updates and What's Coming",
  description: "What changed on Drawesome, newest first: new drawing tools, room games, fixes and safety updates, plus the short list of what we're building now.",
};
```

Entry shape: `{ id, date, title, body, link?: { href, label }, source: string | string[] }`.
Coming-next shape: `{ id, title, body, source }` (source: a branch name like `wip/bugs` or `docs/specs/<name>.md`).

**Initial entries** (dates are the cited commits' committer dates on `main`, checked with
`git log -1 --format=%cd --date=short`, or the release record's own date; the reviewer re-checked all 16 cited
commits: author and committer dates agree for every one, and every one is an ancestor of `main`) [read]. Bodies
marked (rev) were changed by the reviewer; the reasons are in the Review log.

| id | date | title | body | link | source |
|---|---|---|---|---|---|
| `share-art` | 2026-11-25 | Share a picture to X or Instagram | (rev) Share a finished picture from the studio, the Wall or your saved art. It all happens in your browser: X opens its own post page, and on a phone Instagram gets the picture through your share sheet. Nothing is posted for you. Posting somewhere public? Check with a grown-up first. | `/wall` "See the Wall" | `92fa246` |
| `paint-bots` | 2026-11-24 | Paint bots and the Messy Bots game | Pip, Fern, Momo and Zed are paint bots, and their names always end in "the bot". A host can invite them to doodle in a private room, only ever on empty space. In Messy Bots, the bots scribble for 60 seconds and you rub it out with the eraser; when the round ends, the page goes back to how it was. | `/play/messy-bots` "Play Messy Bots" | `b416652` |
| `poster-pictures` | 2026-11-24 | The homepage poster paints pictures | Between headlines, the poster's labelled demo bots now paint a pop-art Mona Lisa and two pages from the coloring library. | `/` "See the poster" | `0e5cf75` |
| `drawing-fixes-nov` | 2026-11-24 | Shapes and strokes land where you draw them | Line, rectangle and ellipse previews now stay under your pointer while you drag, symmetry guides sit on the page's real center lines, and strokes stay put after you fit the canvas or the toolbar moves. | none | `["04489a9", "ae114a7"]` |
| `pen-path-tool` | 2026-11-23 | A pen tool for mouse and keyboard painters | (rev) Click to place points, drag to bend the curve and press Enter to ink the path with your brush. Pick it from the toolbar on a computer, or press P. | `/draw` "Try it" | `eedc184` |
| `live-poster-my-studio` | 2026-11-23 | A live poster homepage and My studio | The homepage headline is now a coloring page that labelled bots color in, and you can draw on it too. My studio puts your plan, boards, saved art and friend invites in one place. | `/me` "Open My studio" | `9421bf4` |
| `contact` | 2026-11-22 | Write to the Drawesome team | A private contact form reaches the team directly, with a quick check that keeps robots out. | `/contact` "Contact us" | `["677e658", "7c1fe32"]` |
| `jam-pass` | 2026-11-21 | Jam Pass and art postcards | (rev) The Family plan is now called Jam Pass, a plan for grown-ups. It adds art postcards: turn a drawing you made together into a card, for you and the friends you invite to your room. | `/jam-pass` "About Jam Pass" | `["b9dfb0e", "6402491"]` |
| `doodle-pages` | 2026-11-18 | A new look you can doodle on | (rev) New poster lettering, and most pages of the site are now a sketchbook: tap Doodle here to draw on the page with three inks. | none | `["389d72a", "e3de824", "397c0cf"]` |
| `art-wall` | 2026-10-28 | The art wall | The homepage became an art wall, with artwork people chose to share right after the headline. | `/gallery` "See the gallery" | `docs/curator-release-2026-10-28.md` |
| `discovery` | 2026-10-26 | Gallery, events and artist studios | Separate pages to find artwork, drawing invitations and artist studios. Joining an invitation starts on your own canvas, and nothing is shared until you choose to. | `/events` "See events" | `docs/discovery-release-2026-10-26.md` |
| `faster-rooms` | 2026-10-04 | Rooms open faster | Big shared rooms open much faster when you join, and pages no longer hang for seconds now and then. | none | `docs/DEPLOYMENT_2026-10-04_LOADTIME.md` |
| `inktober` | 2026-10-01 | Inktober sketchbooks and a spinning Painted Planet | Draw the daily Inktober prompt in your own sketchbook, and color the world's flags on a globe you can spin. | `/planet` "Spin the planet" | `docs/DEPLOYMENT_2026-10-01_INK_GLOBE.md` |

Check before shipping, entry by entry, that the body still matches the running site (the reviewer's job in step
2): Connect's friend messages and social handles and the AI paint buddy are switched off by env flags
(`ROADMAP.md:31-35`, compose defaults `docker-compose.yml:92-107`) [read]. AI coloring pages are NOT listed as
switched off in `ROADMAP.md`; only the compose default (`AI_COLORING_ENABLED:-false`) is known, and the production
`.env` was not read, so their state in production is unknown (reviewer correction). No entry mentions any of the
four until the owner says which are on (open question 4).

Reviewer notes on the bodies: the original `jam-pass` body sold "no ads for you or for anyone you invite", but no
ads run in production (`ROADMAP.md:48`, "After those: an evaluation of turning on Google ads"; ads need
`VITE_GAM_AD_UNIT_CHAT` or `VITE_ADSENSE_*` in the build, `MONETIZATION.md:149-164`), so announcing ad-free as a
benefit would be misleading; the `doodle-pages` body said "every public page", but the tray is off on `/planet`,
`/contact`, `/me`, `/messages`, `/coloring-book` and `/live` (`src/Router.jsx:110`); the `share-art` body now carries
the same grown-up note the share sheet shows (`ShareArtSheet.jsx:332`), because X and Instagram are 13+ services.

**Initial coming-next items** (all on `wip/bugs`, `ROADMAP.md:37-40`) [read]:

| id | title | body | source |
|---|---|---|---|
| `shared-fill` | Fill that everyone in the room sees | When you pour paint with Fill, friends in the room will see it too, and it stays after a reload. | `wip/bugs` |
| `symmetric-shapes` | Lines and shapes that follow symmetry | Lines, rectangles and ellipses will mirror like brush strokes do in a symmetry room. | `wip/bugs` |
| `clean-pinch` | Pinch to zoom without a stray dot | Zooming with two fingers will stop leaving a dot of paint where your first finger landed. | `wip/bugs` |
| `true-shape-replays` | Replays in the page's real shape | Replays, GIFs and videos will keep the canvas's real proportions instead of looking stretched. | `wip/bugs` |

When a `wip/bugs` item merges, the person merging moves it from `COMING_NEXT` to `NEWS_ENTRIES` with the merge
commit as source. This spec's own features get entries on the day they merge (section 12.2), not before
(open question 5).

### 3.3 The board index (memory only) [design]

`boardIndex: Map<profileId, Set<code>>` of rooms that are *boards*:

```
isBoard(code, facts) =
  facts.ownerProfileId
  && facts.audience === 'friends'
  && !facts.sketchbook            // sketchbook pages belong to books
  && !facts.productionId          // film segments belong to films
  && !facts.gameRoom              // "Play Messy Bots" rooms (botPrefs.gameRoom, set only by POST /api/bots/messy-room)
  && !facts.solo                  // solo Messy Bots rooms (botPrefs.soloKey); redundant with gameRoom, kept as a guard
  && !isFriendPairRoom(code)      // friendDirectory.roomPair(code) !== null; on error: treat as a pair (not counted)

usesSlot(facts, now) =            // reviewer: what the counter and the limit count
  facts.peopleOps > 0             // live: peopleOpCount(room) (O(1), server/roomBots.js:198); dormant: meta.opCount
  || now - facts.createdAt < 24h  // a fresh empty board counts, so nobody can mint many empties at once
```

Artist studios have `audience 'artist_public'`, public rooms `kid_safe`, so both are excluded by the audience test.
Storybook rooms and private copies of public rooms (`fork_private`) are boards.

Reviewer correction (Messy Bots): the architect excluded solo rooms by `botPrefs.soloKey`, but a signed-in person
who opens "Play Messy Bots" is admitted by the solo door, claims the room in the join claim block, and the bots
engine then clears the solo key because "an owned room is never a solo room" (`server/roomBots.js:2404-2412`;
pinned by `test/messy-bots.integration.mjs:1258-1267`). From then on the room is an owned `friends` room with
`soloKey: null` and `gameRoom: true`, so the original rule counted every game as a board, and inconsistently: the
live index skipped it at claim time (the key was still set), the next rebuild counted it. Reproduced with the
architect's own prototype server (`review/messy-board-count.mjs`): two Messy Bots games, then a restart, and a free
account with `FREE_BOARD_LIMIT=2` is refused its first real board with `board_limit {owned: 2}`. `gameRoom` is set
only at creation (`server/roomBots.js:3098`) and never by a client message (`normalizeBotPrefs` is the only reader,
`:150-157`; the only other writes are the doodle switch `:2161` and the solo-key clear `:2410`), so it cannot be
used to hide a real board.

Reviewer addition (empty boards): an owned board lives 30 days even with nothing on it
(`server.js:2968-2970`), and boards get claimed by accident: a dead invite link (a faded or deleted board's code
mints a fresh empty room for whoever opens it first), a curious tap on "Start a new board", a code made on
`/friends` and never used. `usesSlot` stops such a board from using a slot a day after it was made; it still exists,
is listed with `Nothing drawn yet · doesn't use a board`, can be deleted, and fades as today. The bypass this opens
(mint up to `limit` empties per day, paint in them later) is slow, bounded by the limit per day and by the 30-day
fade, and gains nothing a Jam Pass cares about; open question 13.

- Built at boot before `server.listen` (`server.js:13195`) from `rooms` plus `dormantRoomMetas()`
  (`server.js:8793-8838`); 212 ms for 5,000 room files, 707 ms for 20,000 [ran]. The server does not serve until it
  is built, so no live canvas waits on it.
- Updated where ownership changes or rooms go away: the join claim (`server.js:5216-5230`), `POST /api/rooms`
  (`server.js:10634`), `fork_private` (`server.js:6464`), `closeRoom` (`server.js:2983`, which admin delete, the
  idle sweep and the new owner delete all call), and the idle sweep's file deletion (`server.js:3068-3075`).
- Verified on read: `ownedBoards(pid)` drops a code whose live room is no longer this account's board or whose room
  file is gone. That makes a missed removal self-healing and costs one `Map` lookup or one cached meta lookup per
  code; `quota(pid)` then counts the codes for which `usesSlot` holds (the same lookup gives `peopleOps` and
  `createdAt`).
- A missed ADD is not self-healing (the account would be under-counted), so a unit test (10.1) lists every
  `ownerProfileId =` assignment in `server.js` and fails if a new one appears outside the known set (join claim
  `:5228`, `fork_private` `:6464`, `POST /api/rooms` `:10634`, which call `boards.add`; film segments `:7052` and
  sketchbook pages `:11089-11162`, which are never boards).
- Rebuilt in full at the end of `autoCloseSweep` (every 30 minutes, `server.js:3040-3082`). Reviewer correction:
  the sweep does NOT use `dormantRoomMetas()`' parse cache; it `JSON.parse`s every dormant room file itself
  (`server.js:3064`). So the rebuild is fed from the facts that loop already parsed (collect `audience`,
  `ownerProfileId`, `sketchbook`, `productionId`, `botPrefs`, `opCount`, `createdAt` per file, plus the live rooms)
  and really adds no file reads. With `AUTO_CLOSE=off` there is no sweep and no periodic rebuild; the boot build,
  the add calls and read-time verification still hold.
- Not persisted, holds only opaque profile ids already stored in room files: no new store to erase.

`dormantRoomMetas()` gains two fields, `solo: Boolean(normalizeBotPrefs(data.botPrefs).soloKey)` and
`gameRoom: normalizeBotPrefs(data.botPrefs).gameRoom`, so both can be excluded for dormant files too (`opCount` and
`createdAt` are already there, `server.js:8823`, `:8829`).

### 3.4 Recent rooms store, server (new) [design]

`server/recentRooms.js`, files under `DATA_DIR/.recent-rooms/<sanitizeKey(profileId)>.json`, mode 0600:

```json
{ "v": 1, "rooms": [["K7QW2M", 1795674062620], ["MAIN", 1795600000000]] }
```

- Newest first, at most `RECENT_ROOMS_PER_ACCOUNT = 30` (equals `MY_ROOMS_MAX`, `server.js:10437`), codes
  `[A-Z0-9_-]{1,16}`.
- Recorded on every member join of a signed-in person, right after `analyticsStartSession`
  (`server.js:5208`): `recentRooms.note(profileId, roomId, Date.now())`. Spectators, moderators and the notify
  socket never reach that line [read: `server.js:4625-4670` returns earlier for notify; spectators and mods are
  separate branches].
- In memory: a `Map` of loaded accounts (LRU, 2,000 accounts), dirty accounts written 5 s after their last change
  (tmp + rename), all dirty accounts written by `persistNow()` in `shutdown()` (`server.js:13253-13255`).
- `hide(pid, code)` removes one code; `scrub(pid)` deletes the file and the memory entry.
- **Migration**, once: at boot, if `DATA_DIR/.recent-rooms/.imported` is missing, import every
  `analytics.users['pb:<pid>'].rooms` code (`server.js:920`) with the newest matching `analytics.sessions` time,
  else the room's own last activity, then write the marker. Accounts whose analytics record was already evicted
  keep only their owned and co-hosted rooms, as today.
- After migration `computeMyRooms` (`server.js:10458-10541`) stops reading analytics for visits.

### 3.5 Browser storage

No new key. The existing entry in `happypaint:recent-rooms:v1` (`recentRooms.js:11-43`, already in the wipe list
at `src/utils/accountDeletion.js` on `main` and `src/utils/wipeLists.js:28` on `wip/bugs`) gains one optional field:

```js
{ code, title, ts, watchName, mentionKey, private }   // private: true | false | undefined (older entries)
```

`recordRecentRoom(code, title, when, watch, facts)` takes `facts = { private }`; the `connected` handler passes
`{ private: data.audience ? data.audience === 'friends' : undefined }` (`src/App.jsx:8852-8857`). Reviewer: the
architect wrote `!== 'kid_safe'`, which marks artist studios private and hides them from signed-out devices
although anyone may watch them; "private" means audience `friends` everywhere in this spec (the server's
capability answer uses the same test). A new `removeRecentRoom(code)` supports Remove from this list.

### 3.6 Account deletion

| Store | Erased how |
|---|---|
| `DATA_DIR/.recent-rooms/<pid>.json` (new) | `recentRooms.scrub(pid)` in `POST /api/account/scrub-chat` beside `aiBuddy.scrub` (`server.js:8544`); a failure answers 503 `recent_rooms_erasure_failed` before the account is deleted, like the stores before it |
| board index (memory) | derived from room files; nothing to erase. Rooms the account owned keep their stamped owner id and age out as today (`server.js:8546-8551`, "Ownership itself is NEVER released") [read] |
| `happypaint:recent-rooms:v1` | already wiped; new field rides along |
| analytics visits | already scrubbed (`analyticsScrubProfile`, `server.js:1122-1149`) |

### 3.7 Migration and compatibility

- Boards that exist when the limit ships all stay; counters may read "14 boards · free accounts keep 10".
- Old cached bundles: a `room_blocked` with an unknown reason shows the generic "This room isn't available" card
  (`src/App.jsx:10214-10218`, `:14229-14254`) [read]; a `fork_denied` with an unknown reason shows "Couldn't make
  your copy, try again in a bit." (`src/App.jsx:10186-10195`) [read]. Both are safe.
- The new `/api/me/rooms` fields (`boards`) are additive; old `MyRooms` ignores them.
- Reviewer, old bundles in practice: `ROADMAP.md:50-52` says an 85-day-old `sw.js` is cached at Cloudflare's edge,
  so old bundles will be around for a while. On an old bundle the generic blocked card's "Start my own room" calls
  `createPrivateRoom` again and is refused again: a child at the limit sees "This room isn't available" with no
  reason, in a loop (safe, but unhelpful). `/news` on an old bundle renders the HOMEPAGE, because the router's
  final `else` is `HomePage` (`src/Router.jsx:212-213`; measured: the 06b3cfe build at `/news` shows the homepage and
  its footer). Both clear once the stale worker is purged, which is why step 5 waits for it (section 11).

---

## 4. Protocol and API

### 4.1 WebSocket

| Direction | Message | Change |
|---|---|---|
| server → client | `room_blocked` | new reason `board_limit` with `{ owned, limit, plan: 'free' \| 'jam_pass' }`; the socket closes 1008 `board limit` |
| server → client | `fork_denied` | new reason `board_limit` |

No new client → server message.

**The join rule** (inserted before the capacity re-check at `server.js:5135`, after the last `await` at
`server.js:5058`, so the decision and the claim run in one synchronous turn and two tabs cannot both pass) [read]:

```
if signed in && room has no owner && room.audience === 'friends' && limits enforced
   && wouldBeBoard(room, code):            // isBoard's tests minus the owner: not a game room, solo room,
                                           // friend-pair room, sketchbook page or film segment
    quota = boardQuota(pid)
    if quota.full:
        if isBrandNewBoard(room, code):   refuse with room_blocked board_limit
        else:                             admit, but do not claim (boardClaimAllowed = false)
claim block (server.js:5216-5230) adds `&& boardClaimAllowed`, and on claim adds the code to the index when isBoard
```

Reviewer: the `wouldBeBoard` guard keeps today's behaviour for rooms that never count. Without it, a full account
opening "Play Messy Bots" was admitted without claiming, so its game room stayed unowned and solo, unlike every
other signed-in game; friend-pair rooms likewise lost their first-arrival owner.

`isBrandNewBoard(room, code)` = no owner, audience `friends`, `!room.everJoined`, `!room.fromDisk`,
`room.history.length === 0`, nobody in it, not a sketchbook page, not a film segment, not a solo room, not a friend
pair room. A room with art or people in it, a friend's board, a friend-pair room or a solo game room is never
refused.

### 4.2 REST

| Route | Auth | Answer |
|---|---|---|
| `GET /api/me/boards` (new) | Bearer | `{ owned, limit, enforced, full, plan }`; `limit` null when not enforced. Same rate limit and 401s as `/api/me/rooms` (`myRoomsIdentity`, `server.js:10438-10445`). |
| `DELETE /api/me/boards/:code` (new) | Bearer | Owner only. 404 `not_found` (not yours, not a board, gone), 409 `in_use` (anyone inside), 409 `busy` (reviewer: a moderator is watching it, `room.mods.size > 0`, or a report that is not resolved names this room; the page says only `This board can't be deleted right now. Try again later.`, never why), 429. Else `closeRoom(code, 'deleted by its owner', { keepEvidence: true })`, drop the code from every recent list's cache (`myRoomsCache.clear()` is enough), answer `{ ok: true, ...quota }`. Rate: 20 per 10 minutes per account. |
| `GET /api/me/rooms` | Bearer | unchanged rooms list, now built from owned (index) + co-hosted (live) + visited (store) instead of a scan of every room file; adds `boards: { owned, limit, enforced, full, plan }` and per room `usesSlot` (true only for a board that counts, 3.3) so "My boards" and the counter agree; `thumb` is false unless the room's audience is `friends` (7.5); drops solo rooms and rooms with a live kick for this account. `visits` (an analytics count no client reads; only the admin views use analytics directly) becomes 0. |
| `GET /api/me/rooms/:code/thumb` | Bearer | reviewer change to an existing route (S20): 404 `no_thumbnail` unless the room's audience is `friends`, closing today's path by which a forged public-room picture reaches every account that visited `MAIN` (7.5). |
| `DELETE /api/me/rooms/:code` (new) | Bearer | removes the code from this account's recent store; 404 if absent; an owned board answers 409 `owned` (it is deleted, not hidden) and a co-hosted room 409 `cohost` (it is listed because of the role, not a visit). |
| `POST /api/rooms/recent` (new) | none | body `{ userKey, rooms: [{ code, name, key }] }`, at most 8. Answers `{ rooms: [...] }` with one item per entry the server can vouch for: not private (audience other than `friends`) `{ code, private: false, title, emoji, users, lastActivity, expiresInMs, thumb: false }`; private on a deployment without accounts `{ code, private: true, title, emoji, users, lastActivity, expiresInMs, thumb }`; private on an accounts deployment `{ code, private: true, signin: true }`. Unknown codes, wrong keys, expired rooms, unreadable sketchbook pages: absent. Rate (reviewer): two levels, as `POST /api/bots/messy-room` does for classrooms behind one address (`server/roomBots.js:3083-3086`): 30 per minute per `userKey` and 120 per minute per IP (the architect's single 30 per IP would 429 a class of 30 loading the homepage together). `Cache-Control: private, no-store`. |
| `POST /api/rooms/recent-thumb` (new) | none | body `{ code, name, key }`; `image/jpeg` of the room picture only when the same check passes, accounts are off, and the room's audience is `friends`; it also applies the AI-coloring gate of the existing thumb route (`server.js:10560-10562`) so the two can never disagree; else 404. Rate: 60 per minute per IP. |
| `POST /api/rooms` | as today | audience `friends` by a signed-in account at its limit: 409 `{ error: 'board_limit', owned, limit, plan }`. |
| `GET /api/billing/config` | none | adds `boards: { free, pass }` when enforced, else `null` (`server/billing.js:673-690`). |

The capability check is `mentionKeyValid(room, name, key)` (`server.js:4498-4502`) for a live room; for a dormant
room the meta file is read and its saved `mentionKeys` pairs compared the same way (they are persisted with the room,
`server.js:1653`, `:1768`) [read]. 0.25 to 0.32 ms for 8 dormant files [ran]. Reviewer: read dormant files through
the mtime-keyed per-file reader 5.3 already introduces (`dormantRoomMeta(id)`, extended to keep the room's
`mentionKeys` pairs), and skip a file over 1 MB that is not already cached: the key is compared only after the
parse, so with a plain `readFileSync` + `JSON.parse` anyone could make the server parse big legacy room files
(history still inline, `server.js:3061-3063`) by naming known public room codes with junk keys, 8 per request. Keys are per room and per display name,
issued to every member on join (`server.js:5282`) and on rename (`mention_key`, `src/App.jsx:10121-10127`), never
shown to anyone else [read].

### 4.3 SEO for `/news`

- Server `PAGE_META['/news'] = NEWS_META` (`server.js:12943-12985`): title, description, canonical and `og:*` via
  `seoOverridesFor` (`server.js:13020`), and the sitemap picks it up from `PAGE_META` keys
  (`server.js:13113-13124`) [read].
- Client `LEGACY_PAGE_META['/news']` (`src/data/legacyPageMeta.js`) for SPA navigation (`Router.jsx:87-106`).
- Crawlable body: `server/newsSeo.js` exports `renderNewsLanding(path)` that returns, for `/news` only, a
  `<main class="route-status" data-news-landing>` with the h1, the coming-next list and every entry (h2 month,
  `<article>` with `<time>`, h3, p, link), all text escaped; `server.js:13183` becomes
  `const landing = renderDiscoveryLanding(...) || renderNewsLanding(req.path);`.
- No JSON-LD in v1. Indexable (not in the `noindex` list at `server.js:13128-13136`).

---

## 5. Server changes

### 5.1 `server/boards.js` (new): the board index and the limit rule

A factory with no import from `server.js`, so it can be unit-tested with fakes (the pattern of `server/roomBots.js`
and `server/friends.js`):

```js
export function createBoards({
  liveRooms,          // () => Map<code, room>            (server.js `rooms`)
  dormantMetas,       // () => [{ id, audience, ownerProfileId, sketchbook, productionId, solo, gameRoom, opCount, createdAt }]
  dormantMeta,        // (code) => that meta or null      (the cached per-file reader of 5.3; replaces roomFileExists)
  peopleOps,          // (room) => number                 (peopleOpCount, server/roomBots.js:198)
  now,                // () => ms                         (for usesSlot's 24 h)
  isPairRoom,         // (code) => boolean, never throws  (friendDirectory.roomPair, errors read as true)
  isEntitled,         // (pid) => boolean                 (billing.isProfileEntitled)
  enforced,           // () => boolean                    (ACCOUNTS_CONFIGURED && freeLimit > 0 && (billing.planConfigured()
                      //   || (NODE_ENV === 'test' && BOARD_LIMIT_TEST_PLAN === '1')))
  freeLimit, passLimit,
}) {
  return { enforced, isBoardFacts, wouldBeBoard, isBrandNewBoard, usesSlot, rebuild, rebuildFrom, add, drop, owned, quota, limitFor };
}
```

- `isBoardFacts(code, facts)`, `wouldBeBoard(room, code)`, `isBrandNewBoard(room, code)` and `usesSlot(facts)`:
  sections 3.3 and 4.1.
- `rebuild()` (boot) and `rebuildFrom(liveRooms, parsedFacts)` (end of `autoCloseSweep`) return the milliseconds
  they took (logged once at boot: `[boards] index built: N boards, M ms`).
- `owned(pid)`: verified on read (3.3), returns codes with their `usesSlot` flag.
- `quota(pid)`: `{ owned, limit, enforced, full, plan }` where `owned` counts only codes whose `usesSlot` holds;
  `limit` is `passLimit || null` for an entitled account (`0` means no cap), `freeLimit` otherwise, `null` when not
  enforced; `full = limit != null && owned >= limit`.

### 5.2 `server.js` hunks

Line numbers are at `2e30136`. "After N" means insert after line N.

| # | Where | Change |
|---|---|---|
| S1 | after 269 | `FREE_BOARD_LIMIT` and `JAM_PASS_BOARD_LIMIT` (integers, `?? 10` and `?? 100`, negative or junk read as 0). |
| S2 | import block (near 69-70) | `import { createBoards } from './server/boards.js'; import { createRecentRooms } from './server/recentRooms.js'; import { renderNewsLanding } from './server/newsSeo.js'; import { NEWS_META } from './src/data/news.js';` |
| S3 | after `billing.registerWebhook(app)` (366) | `const boards = createBoards({...})` and `const recentRooms = createRecentRooms(DATA_DIR)`; `friendDirectory` (303) and `billing` (359-365) exist by then. `rooms`, `dormantRoomMetas` and `roomFile` are read through the callbacks, so their later definitions are fine. |
| S4 | `createBilling({` (359) | pass `boardLimits: () => (boards.enforced() ? { free: FREE_BOARD_LIMIT, pass: JAM_PASS_BOARD_LIMIT } : null)`; since `boards` is created after billing, read it lazily (the option is a function). |
| S5 | `dormantRoomMetas` meta object (8812-8834) | add `solo: Boolean(normalizeBotPrefs(data.botPrefs).soloKey)` and `gameRoom: normalizeBotPrefs(data.botPrefs).gameRoom`; factor the per-file body into `dormantRoomMeta(id)` (5.3) and keep `mentionKeys` in its cache entry (4.2). |
| S6 | `closeRoom(roomId, reason)` (2983) | signature `closeRoom(roomId, reason, { keepEvidence = false } = {})`; first line `boards.drop(roomId)`; guard `dropRoomEvidence(roomId)` (3035) with `if (!keepEvidence)`. (`events.md` S8 also inserts a first line here; whichever lands second keeps both.) |
| S7 | `autoCloseSweep` file branch (3060-3075) | collect each parsed file's board facts in the loop; `boards.drop(id)` beside the unlinks; at the end of the sweep (before 3077) `boards.rebuildFrom(rooms, collected)` (3.3: no second parse). |
| S8 | before 5135 (the capacity re-check) | the join rule of 4.1: `room_blocked` `board_limit` or `boardClaimAllowed = false`. |
| S9 | claim block 5216-5230 | `&& boardClaimAllowed` in the condition; after `room.ownerProfileId = user.profileId` add `boards.add(user.profileId, roomId, room)` (adds only when `isBoardFacts`). |
| S10 | after 5208 (`analyticsStartSession`) | `if (user.profileId) recentRooms.note(user.profileId, roomId, Date.now());` |
| S11 | `fork_private` (6416-6470) | before `genRoomCode()` (6432): if `user.profileId` and `boards.quota(pid).full`, `denyFork(user, 'board_limit')` and break; after 6464 `boards.add(...)`. |
| S12 | `POST /api/rooms` (10569-10660) | after the rate limit (10610): for `audience === 'friends'` with an identity, 409 `board_limit` when full; after 10634 `boards.add(...)` for `friends`. |
| S13 | before `app.get('/api/me/rooms'` (10544) | the new routes of 4.2: `GET /api/me/boards`, `DELETE /api/me/boards/:code`, `DELETE /api/me/rooms/:code`, `POST /api/rooms/recent`, `POST /api/rooms/recent-thumb`, and the helper `roomCapabilityFacts(code, name, key)`. |
| S14 | `computeMyRooms` (10458-10541) | v2 (5.3). |
| S15 | erasure, after 8544 (`aiBuddy.scrub`) | `try { recentRooms.scrub(pid); } catch { return res.status(503).json({ error: 'recent_rooms_erasure_failed' }); }` |
| S16 | `PAGE_META` (before 12985) | `'/news': { title: NEWS_META.title, description: NEWS_META.description },` |
| S17 | 13183 | `const landing = renderDiscoveryLanding(...) \|\| renderNewsLanding(req.path);` |
| S18 | before `server.listen` (13195) | `recentRooms.importFromAnalytics(analytics, roomLastActivity)` (once, 3.4), then `boards.rebuild()`. |
| S19 | `shutdown()` after 13255 | `recentRooms.persistNow();` |
| S20 | `/api/me/rooms/:code/thumb` (10552-10567) | reviewer: 404 `no_thumbnail` unless the room's audience is `friends` (7.5). |

The prototype of S1, S3 (inline), S6, S7 (drop), S8, S9, S13 (without the rooms hide route) passed 17 checks
(Appendix A; the reviewer re-ran it: 17/17). The prototype predates the reviewer's `gameRoom`, `usesSlot`,
`wouldBeBoard`, delete-guard and picture changes, which 10.2 tests.

### 5.3 `computeMyRooms` v2

Today it walks every live room and every room file on each call (`server.js:10471-10504`) [read]; with 5,000 room
files that is about 60 ms per `/me` visit even with the parse cache [ran: same scan in the benchmark]. v2 looks only
at candidate codes:

```
candidates = boards.owned(pid)
           ∪ codes of live rooms whose coHosts include pid
           ∪ recentRooms.list(pid)            // [code, lastVisit]
for each candidate: facts from the live room, else from one meta file (a per-file cached reader that
  dormantRoomMetas already maintains: factor its body into dormantRoomMeta(id) and reuse it)
drop: missing rooms, solo rooms (facts.solo), rooms !canReadSourceBook(code, pid) (as today, 10508),
      live rooms whose kickedProfiles holds pid with an unexpired kick (reviewer)
lastVisit = the store's time (no analytics.sessions scan)
thumb     = audience === 'friends' && the thumbnail file exists (reviewer, 7.5)
usesSlot  = role === 'owner' && boards.usesSlot(facts) (reviewer, 3.3)
```

Output shape unchanged, plus solo rooms gone; the route adds `boards: boards.quota(pid)`. Target: under 5 ms at
5,000 room files for an account with 40 candidates (checked in 10.2).

### 5.4 `server/recentRooms.js` (new)

```js
export function createRecentRooms(dataDir, { max = 30, now = () => Date.now(), writeDelayMs = 5000, cacheSize = 2000 } = {})
// note(pid, code, at)  list(pid) -> [[code, at]]  hide(pid, code) -> boolean  scrub(pid)
// persistNow()  importFromAnalytics(analytics, roomLastActivity)
```

Writes `tmp` then `rename`, mode 0600, under `DATA_DIR/.recent-rooms/`. Ids pass through `sanitizeKey`-equivalent
`[A-Za-z0-9_-]{1,64}`; anything else is ignored. A corrupt file reads as empty and is overwritten on the next note.
`importFromAnalytics` writes `.imported` last, so a crash mid-import repeats it (idempotent: notes merge by code).

### 5.5 `server/newsSeo.js` (new)

`renderNewsLanding(rawPath)` returns `''` unless the normalized path is `/news`. Output as in 4.3, every string
through the same `escape` as `server/discoverySeo.js:5`. Links: `<a href="/">Drawesome</a>` plus each entry's
internal link.

### 5.6 `server/billing.js`

- Option `boardLimits = () => null` in `createBilling` (`server/billing.js:137-146`).
- `/api/billing/config` (673-690) adds `boards: boardLimits()`.
- New export `planConfigured: () => Boolean(secretKey && familyProductId && prices.monthly && prices.yearly)`
  (sync, no network), used by `boards.enforced()`. It deliberately ignores `STRIPE_CHECKOUT_ENABLED`: pausing new
  purchases must not lift the free limit for a day (open question 6).

---

## 6. Client changes

### 6.1 New files

| File | What |
|---|---|
| `src/data/news.js` | 3.2 |
| `src/utils/newsData.js` | `validateNews(entries, coming, { today })` returning a list of problems (pure; used by the unit test and, in dev builds only, logged once by the page) and `groupByMonth(entries)` |
| `src/components/NewsPage.jsx` + `news-page.css` | 2.3 |
| `src/hooks/useMyRooms.js` | one data source for every rooms list (6.3) |
| `src/components/JumpBackIn.jsx` + `jump-back-in.css` | 2.5 homepage row |
| `src/components/BoardLimitCard.jsx` | 2.4 studio card |
| `src/utils/boardsApi.js` | `fetchBoardQuota(token)`, `deleteBoard(token, code)`, `hideAccountRoom(token, code)`, `confirmDeviceRooms(entries)`, `deviceRoomThumb(entry)` |
| `scripts/contrast-verify.mjs` | 6.5 |
| `scripts/site-ui-verify.mjs` | the Playwright checklist of 10.3 |

### 6.2 Existing files

| File | Change |
|---|---|
| `src/components/SiteFooter.jsx:27-35` | first link of "Around the studio": `{ href: "/news", label: "What's new" }` |
| `src/components/SiteNav.jsx:34-40` | last link of "Explore": `{ href: "/news", label: "What's new" }` |
| `src/Router.jsx` | lazy `NewsPage` (after 43) and `else if (path === "/news") page = <NewsPage onNavigate={navigate} />;` before the final `else` (212) |
| `src/data/legacyPageMeta.js` | `"/news"` entry, same title and description as `NEWS_META` (a test checks they match) |
| `src/public-pages.css` (after 69) | the tray room rule and the footer focus ring: `.page-ink-workspace footer.site-footer, .page-ink-workspace .site-page.discovery-page footer.site-footer { padding-bottom: calc(26px + 64px + env(safe-area-inset-bottom, 0px)); }` and `footer.site-footer :is(a, button):focus-visible, .site-page.discovery-page footer.site-footer :is(a, button):focus-visible { outline: 3px solid #e9f35a; outline-offset: 3px; }`. The second selector of each pair is needed: `.site-page.discovery-page footer.site-footer` (`public-pages.css:51`) and `discovery.css:51` are more specific than the first [ran: with only the first selector the tray still covered the note on `/` and `/gallery`]. |
| `src/components/discovery.css` (after 121) | `.site-page.discovery-page .discovery-event[data-accent=ink] :is(a, button):focus-visible { outline-color: #181916; }` |
| `src/components/jam-poster.css:52`, `home-plans.css:39`, `my-studio.css:25` | `#e7472d` → `#c93a22` as the button ground only |
| `src/seasonal.css:355`, `:600` | `#2d6cdf` → `#2457b8`; `#6b8a7c` → `#4b6a5d` |
| `src/components/PublicWatch.jsx:202`, `:205` | `#2d6cdf` → `#2457b8` (border, text) |
| `src/utils/recentRooms.js` | `private` field, `removeRecentRoom(code)` (3.5) |
| `src/components/MyRooms.jsx` | data from `useMyRooms`; new props `roles` (`['owner']`, `['cohost', 'visited']` or all), `onDelete`, `onHide`; Delete (two-step) on owner cards when `onDelete` is given; Remove from this list on others when `onHide` is given. "My boards" shows owner rooms that are boards (game rooms and friend-pair rooms go to the other list); a board whose `usesSlot` is false shows `Nothing drawn yet · doesn't use a board`. A card without a picture (any non-`friends` room) shows the emoji or title tile. |
| `src/components/RoomLobby.jsx:62-66` | reviewer: before the generic `!res.ok` toast, a 409 whose body is `{ error: 'board_limit' }` calls a new `onBoardLimit(body)` prop instead (App opens the board limit card, C7) |
| `src/components/MyStudioPage.jsx:335-350` | 2.4 and 2.5: counter, full note, "Rooms you've been in" section (`id="studio-rooms-title"`), plan line; the copy at 335-337 keeps "boards" |
| `src/components/HomePage.jsx` | `<JumpBackIn onNavigate={onNavigate} />` after line 80; plan list lines (2.4) |
| `src/components/FamilyPage.jsx` (before "Art postcards", 157) | the boards `<dt>/<dd>` pair |
| `src/App.jsx` | 6.4 |
| `scripts/footer-contrast-verify.mjs` | becomes a 6-line wrapper that runs `contrast-verify.mjs --scope footer` with its old route list, so the name in `2e30136`'s message still works |
| `.env.example`, `docker-compose.yml` | section 9 |

### 6.3 `useMyRooms({ token, roles, limit })`

```
token:  GET /api/me/rooms → rooms (+ boards); then card pictures one at a time from /api/me/rooms/:code/thumb
        (as MyRooms.jsx:50-73 does today), at most `limit` (default 12)
device: entries = getRecentRooms(); caps = entries with code, watchName, mentionKey
        POST /api/rooms/recent {rooms: caps}  → confirmed facts; merged with the entry's ts as lastVisit
        pictures: POST /api/rooms/recent-thumb one at a time for confirmed rooms with thumb:true
                  (the server sets thumb only for private rooms on a no-accounts deployment, 7.5)
        hiddenPrivate = confirmed {signin:true} count + unconfirmed entries flagged private when isCloudConfigured
        on fetch failure: the plain local list (today's behaviour), private entries hidden when isCloudConfigured
returns { status, source, rooms, boards, thumbs, hiddenPrivate, remove(code) }
```

Object URLs are revoked on unmount (as today). The hook makes no request for a device with no entries, so
first-time homepage visitors cost nothing extra.

### 6.4 `src/App.jsx` hunks

| # | Line | Change |
|---|---|---|
| C1 | 1209 | `const [roomBlocked, setRoomBlocked] = useState(false)` gains a sibling `roomBlockedInfo` (`{ reason, owned, limit, plan }` or null). |
| C2 | 8852-8857 | `recordRecentRoom(..., { private: data.audience ? data.audience !== 'kid_safe' : undefined })`. |
| C3 | 10186-10195 | `fork_denied` reason `board_limit`: the toast of 2.4. |
| C4 | 10214-10218 | `room_blocked`: keep today's lines, plus `setRoomBlockedInfo(data.reason === 'board_limit' ? data : null)`. |
| C5 | 11662-11674 | `createPrivateRoom` becomes `async`: when `isCloudConfigured` and a session exists, `fetchBoardQuota`; if `full`, `setRoomBlockedInfo({ reason: 'board_limit', ...quota })` and return; on any error continue to navigate. |
| C6 | 14229 | when `roomBlockedInfo?.reason === 'board_limit'` render `<BoardLimitCard ...>` instead of the generic card; its "Start my own room" button is never shown. The card gets `fromLink` (true unless C5 started this join) for the "Room {code} is empty now" variant of 2.4. |
| C7 | the `RoomLobby` render | reviewer: pass `onBoardLimit={(info) => { setShowLobby(false); setRoomBlockedInfo({ reason: 'board_limit', ...info }); }}`. |

`wip/bugs` edits `src/App.jsx` near 8777-8783, 10124-10130 and 10229-10235 [read: `git diff main wip/bugs`]; C2 is
69 lines from the first, C4 ends 11 lines before the last. None overlaps.

### 6.5 `scripts/contrast-verify.mjs`

Prototype: `.../design-scratch/site/proto/contrast-audit.mjs` and `focus-audit.mjs` [ran].

```
node scripts/contrast-verify.mjs http://127.0.0.1:<port> [--scope footer|page] [--light-only|--dark-only]
     [--focus] [--out report.json] [route ...]
```

- Refuses `drawesome.art`, `:8787`, `:8090` and `:8931` (like the committed script).
- Default routes: every route that renders `SiteFooter` (the 25 components listed by
  `grep -rln "<SiteFooter onNavigate" src`) with one concrete path each: `/ /about /privacy /contact /signup /me
  /messages /friends /rooms /studios /gallery /events /events/little-joys /events/draw-for-rhoam /wall /sketchbook
  /sketchbook/abc123 /sketchbook/invite/xyz /inktober /planet /play/messy-bots /safety /parents /coloring-book
  /jam-pass /faq /live/MAIN /news`.
- Viewports 390 x 844 and 1440 x 900; `colorScheme` light and dark; `reducedMotion: 'reduce'`; cross-origin
  requests aborted.
- Text: every visible text node's element; foreground alpha-composited over the background stack and multiplied by
  ancestor opacity; background = the composited stack of ancestor background colors; WCAG 2.x ratio; large text
  = 24 px, or 18.66 px at weight 700+; elements inside a disabled control are reported but not failed (WCAG 1.4.3
  exception); elements with any ancestor background image or gradient are re-measured from pixels (text hidden,
  screenshot of each line box via `getClientRects()`, 10th percentile ratio).
- `--focus`: presses Tab up to 70 times, records each focused element's outline width/color against the
  composited ground of its parent; fails a ring under 3:1; reports elements with no outline as "check" (they may use
  a border or shadow).
- Exit 1 on any failure; prints one line per route x width x scheme and, with `--out`, the full JSON.
- Runtime: 267 s for the full page scope on 27 routes x 2 x 2 [ran]; footer scope is the same page loads with fewer
  measurements.

---

## 7. Safety, privacy and honesty

### 7.1 The project rules, one by one

| Rule | How this spec keeps it |
|---|---|
| Anonymous-first | The limit exists only with accounts and a Jam Pass catalog; it gates only private boards, which already need an account there (`server.js:5104-5133`). Public rooms, `/draw`, device saves and saved pictures are untouched. The device rooms list works with no account and no PocketBase. |
| No fake people or counts | "3 painting now" comes from `room.users.size` (people only; bots live in `room.bots`, `ARCHITECTURE.md:299-301`). News entries cite commits; no "thousands of artists". |
| Kid safety first | No new contact surface. Lists show only your own chat line (as today). Member-baked room pictures are shown only for private rooms (7.5), so a stranger in a public room cannot put an image on other children's homepages. Upgrade copy states a fact and links to information; it never asks a child to buy or to get a grown-up to buy (2.4). Owners cannot delete a board a moderator is looking at or that has an open report (7.3). |
| Every per-account store erased | `.recent-rooms/<pid>.json` scrubbed in the erasure route (S15); the board index is derived memory. |
| Every browser store in the wipe lists | No new key; the changed entry lives under an already-listed key. |
| No secrets in the bundle | No `VITE_` variable. |
| Server imports only from `server/`, `src/data`, `src/utils` | `server/boards.js`, `server/recentRooms.js`, `server/newsSeo.js`, `src/data/news.js`. |
| New env vars in `.env.example` and compose | Section 9. |
| Zero-warning lint, phone first | Every step runs `npm run lint`; every UI check runs at 390 px first. |
| No real money | Jam Pass is the existing adult-only Stripe plan; the board limit only adds a reason to have it. No new purchase path. |

### 7.2 Private-room rules for "Your rooms"

- Accounts see a room only if they own it, co-host it, or joined it (the store records joins, never spectating);
  only while it exists; never a sketchbook page they cannot read (`canReadSourceBook`, `server.js:11309-11316`);
  never a solo Messy Bots room (its door admits one device only, `server/roomBots.js:352`).
- Devices see a room only with a key the server issued to that device in that room, and on an accounts deployment
  never a private room while signed out (the server answers only `{private, signin}` and the page does not show
  it).
- The capability endpoints give an identical "nothing" for wrong key, unknown code and expired room [ran], are
  rate limited, never accept a key in a URL, and never return chat, names or member lists.
- Picture and liveness of a room you were once in can change after you leave; that is the same view the account
  list gives today (`/api/me/rooms/:code/thumb`, `server.js:10552-10567`), now limited to private rooms (7.5).
- Reviewer: an account under a live host kick from a room does not see it listed. A device cannot be kicked
  reliably (`server.js:5144-5146`) and keeps its key; on a no-accounts deployment a kicked guest's device can still
  see a private room's picture and live count until the 300-name key map ages its name out (`server.js:4490`).
  Accepted: on such a deployment the same guest can simply rejoin with the code.

### 7.3 Deleting a board

- Owner only, never while anyone is inside, two-step confirm that says friends' drawings go too.
- Keeps moderation's evidence: `closeRoom(..., { keepEvidence: true })` skips `dropRoomEvidence`, and the chat audit
  log under `.chatlog` is never touched by `closeRoom` [read: 2983-3036]. Reports about the room stay. Kept evidence
  files still expire through the existing TTL sweep once their report is resolved (`EVIDENCE_TTL_MS`, 30 days,
  `server.js:7834`, `:7914-7927`), so keeping them leaks nothing forever.
- Reviewer: refused (409 `busy`, a neutral message) while a moderator is watching the room (`room.mods`; the idle
  sweep already spares such rooms, `server.js:3045`) or while any report that is not resolved names the room. The
  frozen evidence image is one picture; the room's full history is what a moderator reviews, and an owner who is
  the subject of a report must not be able to wipe it. `closeRoom` would otherwise disconnect the watching
  moderator too (`server.js:3002-3016`).
- An admin can still delete any room as today (`server.js:9456`).

### 7.4 Honest copy

- The limit never deletes, hides or locks a board; the copy says so ("Nothing has been deleted", "all safe").
- Boards still fade after 30 to 90 days without a visit; plan copy never says "forever".
- "Coming next" has no dates and names only branch or spec work; the test enforces the `source` field.
- No news entry describes a feature that is switched off on the running site (3.2 and open question 4), and no
  entry sells a benefit that has no effect today (the original `jam-pass` entry's "no ads", 3.2).
- Paid-benefit copy carries its limits on the same line ("can still fade, on every plan", 2.4).
- The upgrade line only appears when Jam Pass can actually be bought (`configured: true`), and every upgrade link
  leads to a Stripe checkout that, today, shows another business's name (12.4): step 5 waits for that.

### 7.5 Room pictures are member-baked (reviewer)

The server asks one connected, unmuted member of a room for a 320 x 200 JPEG every 15 s while the room changes
(`sweepRoomThumbs`, `server.js:1477-1490`) and stores whatever valid JPEG that member sends (`server.js:5678-5692`,
`validThumbImage` `:1467-1476` checks only type and size). In a public room the member can be any guest, and in an
artist studio or a public sketchbook page any viewer (view-only members are in `room.users` too). The architect's
own prototype check K sends a plain yellow 160 x 100 JPEG for `MAIN` and gets it served back as `MAIN`'s picture.
Today that picture reaches only `/admin` and the "My rooms" lists of accounts that visited `MAIN`; this feature
would have put it on the homepage of every device that ever painted in `MAIN`. So:

- Pictures are shown only for rooms with audience `friends`: their members are invited (and, on an accounts
  deployment, signed in), the same people who can already draw anything on that canvas.
- Every other room shows its featured emoji or a title tile, in "Jump back in", the device list, and the existing
  account list (S20 closes the existing path too).
- Moderation still works as today for private pictures: a clear, wipe or hide deletes the stored picture
  (`invalidateRoomSnapshot`, `server.js:1492-1505`).
- Follow-up (open question 14): render public-room pictures on the server with the trusted checkpoint renderer
  (`server/checkpointRenderer.mjs`), then show them again.

---

## 8. Budgets and failure modes

### 8.1 Budgets

| Path | Budget | Measured |
|---|---|---|
| Board index build at boot | under 1 s at 20,000 room files | 212 ms (5,000), 707 ms (20,000) [ran] |
| `boards.quota(pid)` (join gate, `/api/me/boards`) | under 1 ms | 0.04 to 0.12 ms at 0, 5,000 and 20,000 files [ran] |
| `POST /api/rooms/recent`, 8 entries | under 5 ms | 2.8 ms live (first call), 0.97 ms dormant [ran]; 8 meta reads 0.25 to 0.32 ms [ran]; files over 1 MB not in the meta cache are skipped (4.2) |
| Periodic index rebuild | no extra file reads | fed from `autoCloseSweep`'s own parse (3.3); the architect's "reuses the parse cache" was wrong |
| `GET /api/me/rooms` v2 | under 5 ms at 5,000 files | today's full scan 59 ms warm at 5,000 [ran]; v2 checked in 10.2 |
| Homepage, first-time visitor | no extra request | the hook skips an empty device list |
| Homepage, returning visitor | 1 list request + up to 4 picture requests | |
| Recent store writes | one small file per active account per 5 s | |

### 8.2 Failure modes

| Failure | Behaviour |
|---|---|
| Billing not configured (Jam Pass catalog env empty) | limit off (no counter, no refusals), as today |
| Catalog env set but Stripe rejects it, or checkout paused (reviewer correction: `planConfigured()` only checks that the env values are present, so the limit stays ON here) | limit on; `/api/billing/config` answers `configured: false`, so every upgrade line is hidden and the full note and card end at "delete one you're finished with" |
| Old cached bundle at the limit | generic "This room isn't available" card, whose "Start my own room" is refused again (3.7); goes away with the `sw.js` purge |
| Friends directory unavailable | a room is treated as a friend-pair room (not counted, never refused): fails open for children (`roomPair` calls `ready()`, which can throw, `server/friends.js:285-289`) |
| Index missed an update | read-time verification drops stale codes; the 30-minute sweep rebuilds |
| `/api/me/boards` fails in the studio | navigate as today; the server's door decides |
| `/api/rooms/recent` fails | today's plain device list, private entries hidden when accounts exist |
| Recent store write fails | logged; the in-memory list still serves; the next note retries |
| Erasure of the recent store fails | 503 before the account is deleted (S15), so nothing is left behind silently |
| News data invalid | the unit test fails the build step; the page still renders what it has |

---

## 9. Env and config

| Name | Default | Where | Purpose |
|---|---|---|---|
| `FREE_BOARD_LIMIT` | `10` | `.env.example`, `docker-compose.yml` (`- FREE_BOARD_LIMIT=${FREE_BOARD_LIMIT:-10}`), `server.js` S1 | Boards a free account may own at once. `0` turns the limit off. |
| `JAM_PASS_BOARD_LIMIT` | `100` | same (`${JAM_PASS_BOARD_LIMIT:-100}`) | Boards a Jam Pass holder may own. `0` means no cap; copy then says "as many boards as you like". |

The limit is enforced only when all hold: `PB_URL` set (`ACCOUNTS_CONFIGURED`, `server.js:177`), the Jam Pass
catalog env set (`STRIPE_SECRET_KEY`, `STRIPE_PRODUCT_FAMILY`, both `STRIPE_PRICE_FAMILY_*`,
`server/billing.js:147-155`), and `FREE_BOARD_LIMIT > 0`. Put both new lines next to the Jam Pass block in
`.env.example` with a one-line comment each, and in the compose `app.environment` list after the Stripe lines (`docker-compose.yml:78-82`, `.env.example:65-71`).
No `VITE_` variable, so the `Dockerfile` is unchanged. Test-only knobs, read only when `NODE_ENV === 'test'` and
documented in one comment in `.env.example` (not in compose): `BOARD_LIMIT_TEST_PLAN=1` (stands in for
`planConfigured()`) and, reviewer, `BOARDS_TEST_NOW_OFFSET_MS` (moves the board module's clock for `usesSlot`).

---

## 10. Test plan

Environment for every command (the default `node` is too old):

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH
```

Every test that spawns `server.js` sets `PORT` (from the OS; never 8787, 8090 or 8931), `DATA_DIR` (a `mkdtemp`),
`HOST=127.0.0.1`, `NODE_ENV=test`, `ADMIN_KEY`, `PB_URL` (`''` or the harness mock, `test/harness/mockPocketbase.mjs`,
tokens `tok_<id>`), `POCKETBASE_URL=''`, `AUTO_CLOSE=off`, `STRIPE_SECRET_KEY=''`, `STRIPE_CHECKOUT_ENABLED=false`,
`AI_COLORING_ENABLED=false`, `OPENROUTER_API_KEY=''`, because `server.js` loads the repo `.env` itself. No test may
set real-looking Stripe keys: billing maintenance would call Stripe 5 s after boot (`server/billing.js:1063-1066`).
Board tests therefore set the test knob `BOARD_LIMIT_TEST_PLAN=1`, read only when `NODE_ENV === 'test'`, which
stands in for `billing.planConfigured()`, plus `FREE_BOARD_LIMIT=2 JAM_PASS_BOARD_LIMIT=3`. Jam Pass holders come
from a seeded `DATA_DIR/.billing.json` record, as `scripts/test-family-entitlement.mjs:12-35` does.

### 10.1 Unit tests (`node --test`, no server)

`test/news-data.test.mjs`
- `validateNews(NEWS_ENTRIES, COMING_NEXT, { today })` returns no problems.
- Rules, each with a failing fixture: unique slug ids (`^[a-z0-9-]{3,40}$`); `date` is a real `YYYY-MM-DD` not
  after today; entries sorted newest first; title at most 70 characters, body at most 360, plain text (no `<`, no
  URL); `link.href` is internal (`^/[a-z0-9/-]*$`, not `/admin`, `/watch`, `/join/`); `source` present (a 7 to 40
  character hex string, an array of them, or `docs/*.md`); coming-next items have no `date`, at most 6 items,
  `source` matches `^wip/[a-z0-9-]+$` or `^docs/specs/[a-z0-9-]+\.md$`.
- Honest dates, only when `.git` exists and `git rev-parse --is-shallow-repository` prints `false` (skipped in the
  Docker image, which has no `.git`, and in a shallow CI clone, where old commits are missing and every check
  would fail falsely): for each hex source, `git cat-file -e <sha>` succeeds, `git merge-base --is-ancestor <sha>
  HEAD` succeeds, and `git log -1 --format=%cd --date=short <sha>` equals the entry date (for an array, the
  newest); for a `docs/` source, the file exists and its name contains the date.
- `NEWS_META` equals `LEGACY_PAGE_META['/news']` (title, description).

`test/news-seo.test.mjs`
- `renderNewsLanding('/news')` has one `<h1>`, an `<article id>` per entry, `<time datetime>` per entry, escapes a
  fixture title `<script>`; `renderNewsLanding('/about')` is `''`; `/news/` and `/news?x=1` render.

`test/boards.test.mjs` (pure `server/boards.js` with fakes)
- `isBoardFacts`: true for an owned `friends` room; false for `kid_safe`, `artist_public`, a sketchbook page, a film
  segment, a solo room, a Messy Bots game room (`gameRoom: true, soloKey: null`, the state after its maker signs
  in), a friend-pair room, a pair check that throws.
- `usesSlot`: true with one person's op; true for an empty board made 23 h ago; false for an empty board made
  25 h ago; bot-only ops do not count as people's ops.
- Ownership guard (reviewer): read `server.js`, find every `ownerProfileId =` assignment, and assert the set of
  enclosing contexts equals the known list of 3.3 (each board-making one followed by `boards.add`); a new
  assignment fails the test until it is classified.
- `isBrandNewBoard`: false when any of owner, `everJoined`, `fromDisk`, history, people, sketchbook, production,
  solo, pair is present.
- `rebuild` counts live and dormant rooms once each (a live room shadows its file); `owned` drops a code whose file
  vanished and one whose live owner changed; `quota` for free, entitled, `passLimit = 0`, not enforced.

`test/recent-rooms-store.test.mjs` (temp dir, fake clock)
- `note` keeps newest first, caps at 30, dedupes by code; `list` after a reload from disk; `hide`; `scrub` removes
  the file; a corrupt file reads as empty; ids outside `[A-Za-z0-9_-]{1,64}` are ignored; `importFromAnalytics`
  imports once (marker) and is idempotent when re-run without the marker.

`test/recent-rooms-client.test.mjs` (sets `globalThis.window = { localStorage: <Map-backed shim> }` before
importing `src/utils/recentRooms.js`)
- `recordRecentRoom` stores `private`; an older entry without it still reads; `removeRecentRoom`.

### 10.2 Integration tests (spawn `server.js`, `SimClient` from `test/harness/client.mjs`)

`test/boards.integration.mjs`, the prototype's 17 checks (`.../design-scratch/site/proto/boards-proto.mjs`) plus:
1. Mint 2 boards; the 3rd new code gets `room_blocked` `board_limit` `{ owned: 2, limit: 2, plan: 'free' }`.
2. At the limit, joining a friend's board works (not owner); joining an unowned room with art works and does not
   claim it (a later under-limit account claims it).
3. Two new codes opened at once at `limit - 1`: exactly one minted.
4. `GET /api/me/boards`; `DELETE` by a non-owner 404, while occupied 409, by the owner frees a slot.
5. `POST /api/rooms` `{audience:'friends'}` at the limit: 409 `board_limit`; under it: owned and counted.
6. `fork_private` from a public room at the limit: `fork_denied` `board_limit`; under it: `fork_ready`, counted.
7. A friend-pair room (made through `/api/friends` accept with `FRIEND_*` off) and a solo room
   (`POST /api/bots/messy-room`) never count and are never refused.
7a. (reviewer, from `review/messy-board-count.mjs`) A signed-in account under the limit plays Messy Bots twice
   (`POST /api/bots/messy-room` with its device key, then joins signed in): it owns both rooms, both room files
   show `gameRoom: true, soloKey: null`, `GET /api/me/boards` stays `owned: 0` before AND after a restart, and its
   next real board is admitted. A full account playing Messy Bots also becomes the game room's owner (today's
   behaviour, `wouldBeBoard` false).
7b. (reviewer) Empty boards: a board claimed and left empty counts at once (a second empty one at limit 2 is
   refused); with the clock moved 25 h (a `BOARDS_TEST_NOW_OFFSET_MS` knob read only under `NODE_ENV=test`) it no
   longer counts and a new board is admitted; drawing one stroke in the old empty board makes it count again.
7c. (reviewer) Delete guard: with a moderator watching (`/watch` with the admin key) `DELETE` answers 409 `busy`
   and the moderator's socket stays open; after filing a report naming the board, 409 `busy` until an admin
   resolves it, then OK.
7d. (reviewer) `POST /api/rooms` at the limit answers 409 `board_limit` and the studio Rooms panel opens the board
   limit card, not the "please try again" toast (UI item 6).
8. A seeded Jam Pass holder (limit 3) mints 3; a lapsed holder (record removed, server restarted) keeps all 3,
   sees `owned 3, limit 2, full`, can draw in all of them, cannot mint a 4th.
9. With `PB_URL=''`: no limit, no `boards` in `/api/billing/config`, `/api/me/boards` 401.
10. Restart: the index rebuilds from disk (owned count unchanged); `[boards] index built` logged once.
11. Deleting a board keeps its flag evidence (file a report with evidence first) and its `.chatlog`.
12. Perf: seed 5,000 room files; `GET /api/me/boards` under 1 ms server time, `GET /api/me/rooms` under 5 ms
    (both measured with an `x-response-time`-style log line only under `NODE_ENV=test`).

`test/recent-rooms.integration.mjs`
1. A signed-in member join records the room; a spectator (`?spectate=1`) and the notify socket do not.
2. `GET /api/me/rooms` lists owned, co-hosted and visited rooms; a visited room that is deleted drops out; a solo
   room never appears; a private sketchbook page the account cannot read never appears.
3. `DELETE /api/me/rooms/:code` hides a visited room (gone on next GET, back after a new visit); 409 for an owned
   board.
4. Migration: seed `.analytics.json` with `users['pb:alice'].rooms` and sessions; first boot imports and writes the
   marker; the list matches; second boot does not re-import.
5. Erasure: `POST /api/account/scrub-chat` for alice removes `.recent-rooms/alice.json`.
6. Anonymous capability, accounts on: valid key for a public room returns facts; wrong key, unknown code and an
   expired room return nothing (same body); a private room returns `{ code, private: true, signin: true }` only;
   `recent-thumb` 404 for the public room even after a member answered `thumb_request` (reviewer, 7.5; the
   architect had 200 here), 404 for a wrong key and for the private room; after a restart the dormant path gives
   the same answers.
7. Anonymous capability, accounts off (`PB_URL=''`): a private room returns full facts and its picture.
8. Rate limits: the 31st `POST /api/rooms/recent` in a minute from one `userKey` is 429; 30 requests each from four
   different `userKey`s on one IP all pass; the 121st from one IP is 429.
9. (reviewer) Pictures: a guest in `MAIN` answers `thumb_request` with an unrelated JPEG (prototype check K);
   `POST /api/rooms/recent` for `MAIN` says `thumb: false`, `recent-thumb` for `MAIN` is 404 on both deployments,
   and `GET /api/me/rooms/MAIN/thumb` for an account that visited `MAIN` is 404 `no_thumbnail`; a private room's
   picture is still served to its members (accounts) and to a key holder (accounts off).
10. (reviewer) A signed-in member kicked from a private board (host kick) no longer sees it in `GET /api/me/rooms`
   until the kick expires.
11. (reviewer) Dormant capability on a 2 MB legacy room file (history inline) with a wrong key: answered absent
   without a parse (timing under 1 ms; a spy on the reader).

Regressions to re-run before each step is done: `npm run lint`, `npm run build`, `node --check server.js`, the unit
suite (`node --test test/*.test.mjs` except the four that need extra setup, as `docs/specs/bugfix.md` section 10
lists), `test/discovery-seo.test.mjs`, `test/room-bots.integration.mjs`, `test/messy-bots.integration.mjs`,
`test/connect.integration.mjs`, `scripts/history-perf-verify.mjs`, `scripts/shutdown-verify.mjs`,
`scripts/discovery-seo-verify.mjs` (the sitemap must keep every old URL and gain only `/news`),
`node scripts/test-family-entitlement.mjs`.

### 10.3 Playwright UI checklist (`scripts/site-ui-verify.mjs`, built app, scratch server, 390 x 844 first, then 1440 x 900)

1. `scripts/contrast-verify.mjs --scope page` and `--focus`: exit 0 (text and footer rings).
2. Footer on `/` at the bottom of the page: the note's box does not intersect the floating tray's box.
3. `/news`: h1, coming-next list, entries grouped by month, `<time datetime>`; `#pen-path-tool` scrolls to the
   entry; no horizontal scroll at 375 and 390 px; title and canonical set after SPA navigation from the nav.
4. Nav (sheet on phone, Explore dropdown on desktop) and footer each have one "What's new" link that routes without
   a reload.
5. `/me`, accounts on (mock PB, signed in through the stored-session shim the existing UI checks use), free at the
   limit: counter "2 of 2 boards", Start a new board shows the full note and does not navigate; Delete two-step
   works and the counter drops; "Rooms you've been in" lists the visited room with Remove from this list.
6. Studio: in a room, "Create a private room" at the limit opens the board limit card; its three buttons work;
   a typed new code at the limit shows the same card from `room_blocked`, in its "Room {code} is empty now"
   variant; the Rooms panel's "Create" (private) at the limit opens the card, not a "try again" toast; the
   `/parents` "Create an activity room" button at the limit lands on the same card.
6a. (reviewer) With checkout paused (`STRIPE_CHECKOUT_ENABLED=false`, catalog env set via the test knob) the full
   note and the card show no Jam Pass line; no string on any page matches `/show a grown-up|ask (a|your) (grown-up|parent)/i`.
7. Homepage, device with two recent rooms (one public, one private; accounts on, signed out): "Jump back in" shows
   only the public one, with its emoji or title tile and no picture; signed in, it shows both from the account
   list, the private one with its picture.
8. Homepage, first visit (empty storage): no "Jump back in" section and no request to `/api/rooms/recent`.
9. `/jam-pass` and homepage plans show the board lines only when `boards` is in the billing config.
10. Screenshots of `/news`, `/me` and the homepage row at 390 px for the review.
11. (reviewer) `contrast-verify --scope page` also on the accounts-configured scratch server (mock PocketBase,
   signed-in session shim) for `/me` (plan block, counter, full note, Delete steps, "Nothing drawn yet" cards),
   `/jam-pass` and `/`: the architect's 108 runs all had accounts and billing off, so none of the new signed-in
   states was measured. The studio board limit card is checked with the card open (one extra route).
12. (reviewer) Homepage, returning device: the "Pick a public canvas" heading's top does not move by more than
   4 px between first paint and the row resolving (layout-shift check).

---

## 11. Work breakdown and file list

Each step ends with `npm run lint` (zero warnings), `npm run build`, `node --check server.js` when the server
changed, and the step's tests. No step depends on a later one; after every step the site runs, and the board limit
is not enforced in production until step 5 lands (and then only where the catalog is configured).

1. **Footer and page-shell accessibility.**
   Files: `2e30136` (`discovery.css`, `scripts/footer-contrast-verify.mjs`) is already on `main` (reviewer:
   fast-forwarded 2026-11-26), so nothing to merge; `src/public-pages.css` (tray room, footer ring), `src/components/discovery.css` (ink card ring),
   `jam-poster.css`, `home-plans.css`, `my-studio.css`, `src/seasonal.css`, `PublicWatch.jsx`; new
   `scripts/contrast-verify.mjs`; `scripts/footer-contrast-verify.mjs` becomes the wrapper.
   Tests: `contrast-verify.mjs --scope page` (light and dark) and `--focus` on a scratch server built from the step.
   Check: 0 text failures on the 28 routes (27 + `/news` once step 3 lands), 0 footer ring failures, the tray clear
   of the note on `/`, `/gallery`, `/about`; screenshots of the homepage footer and the masthead button at 390 px.
   Manual (reviewer): open `/`, `/gallery` and `/about` on a real Android phone with Chrome's "auto-darken web
   pages" on, and in Samsung Internet with its dark mode on, and confirm the footer and the vermilion buttons stay
   readable; headless Chromium does not apply forced dark (Appendix A), so no script covers this. This step can
   ship to production on its own and should go first: the 1.24:1 footer is live on `06b3cfe` today.
2. **News data and its test.**
   Files: `src/data/news.js`, `src/utils/newsData.js`, `test/news-data.test.mjs`.
   Check: the test passes in the git checkout; re-read every entry against the running build (3.2's last paragraph).
3. **`/news` page, links and SEO.**
   Files: `NewsPage.jsx`, `news-page.css`, `Router.jsx`, `SiteNav.jsx`, `SiteFooter.jsx`, `legacyPageMeta.js`,
   `server/newsSeo.js`, `server.js` S2 (news imports), S16, S17; `test/news-seo.test.mjs`.
   Tests: `news-seo`, `discovery-seo`, `scripts/discovery-seo-verify.mjs`, UI items 3 and 4, `contrast-verify` with
   `/news`. Check: `curl /news` on the scratch server has the entries in the HTML and the right `<title>` and
   canonical; `/sitemap.xml` gains exactly `https://drawesome.art/news`.
4. **Board index (no enforcement yet).**
   Files: `server/boards.js` (with `gameRoom`, `wouldBeBoard`, `usesSlot`), `server.js` S1, S2, S3 (boards only),
   S5, S6, S7, S9 (index add only), S18 (rebuild), `test/boards.test.mjs` (with the ownership guard).
   Tests: `boards` unit; integration items 7a (count only, limits off) and 10; `test/messy-bots.integration.mjs`
   unchanged and green; `history-perf-verify`, `shutdown-verify`.
   Check: boot log line; `closeRoom` callers unchanged in behaviour (admin delete still drops evidence).
5. **Enforcement.**
   Preconditions (reviewer; the owner decides, the step does not start without them): (a) Stripe checkout shows
   Drawesome, not another business (12.4; every upgrade link in this feature leads there, and a parent who sees a
   stranger's name at checkout on a children's site has every reason to stop or dispute the charge); (b) the stale
   `https://drawesome.art/sw.js` is purged at Cloudflare (`ROADMAP.md:50-52`), or the owner accepts the old-bundle
   loop of 3.7.
   Files: `server.js` S4, S8, S9 (condition), S11, S12; `server/billing.js` (option, config field,
   `planConfigured`); the `BOARD_LIMIT_TEST_PLAN` and `BOARDS_TEST_NOW_OFFSET_MS` knobs (comment in `.env.example`,
   not in compose).
   Tests: `boards.integration` items 1 to 3, 5 to 9 and 7a to 7b; `test-family-entitlement`.
   Check: with `PB_URL=''` and with no catalog, behaviour is byte-for-byte today's (integration item 9).
6. **Owner delete and quota routes.**
   Files: `server.js` S13 (`/api/me/boards`, `DELETE /api/me/boards/:code` with the `busy` guard of 7.3), S6 option.
   Tests: `boards.integration` items 4, 7c and 11.
7. **Recent rooms store, account list v2.**
   Files: `server/recentRooms.js`, `server.js` S3 (store), S10, S13 (`DELETE /api/me/rooms/:code`), S14, S15,
   S18 (import), S19; `test/recent-rooms-store.test.mjs`.
   Tests: `recent-rooms.integration` items 1 to 5 and 10; `boards.integration` item 12 (perf).
   Check: `/api/me/rooms` output for a migrated account equals the old output minus solo rooms.
8. **Anonymous capability endpoints and the picture rule.**
   Files: `server.js` S13 (`POST /api/rooms/recent`, `/recent-thumb`, `roomCapabilityFacts` on the cached reader),
   S20 (existing thumb route: `friends` rooms only).
   Tests: `recent-rooms.integration` items 6 to 9 and 11.
9. **Client data layer.**
   Files: `src/utils/recentRooms.js`, `src/hooks/useMyRooms.js`, `src/utils/boardsApi.js`, `MyRooms.jsx`,
   `test/recent-rooms-client.test.mjs`; `src/App.jsx` C2.
   Tests: unit; `/rooms` and the studio Rooms panel look as before with an account (except public rooms now show a
   tile, not a picture), and show liveness for a device (manual screenshot).
10. **My studio, Jam Pass page, homepage plans.**
    Files: `MyStudioPage.jsx`, `my-studio.css`, `FamilyPage.jsx`, `HomePage.jsx` (plan lines only).
    Tests: UI items 5 and 9; `contrast-verify` on `/me` and `/jam-pass`.
11. **Studio card.**
    Files: `BoardLimitCard.jsx`, `src/App.jsx` C1, C3 to C7, `src/components/RoomLobby.jsx` (409 `board_limit`).
    Tests: UI items 6 and 6a; integration 7d; the generic blocked card still shows for other reasons (`solo_room`
    from a second device).
12. **Homepage "Jump back in".**
    Files: `JumpBackIn.jsx`, `jump-back-in.css`, `HomePage.jsx` (one line after 80).
    Tests: UI items 7 and 8; `contrast-verify` on `/`; the poster's own checks (`test/poster-*.test.mjs`) unchanged.
13. **Config and final pass.**
    Files: `.env.example`, `docker-compose.yml`, `scripts/site-ui-verify.mjs`.
    Tests: everything in 10.2's regression list and 10.3.

Steps 1, 2 and 4 are independent. Step 3 needs 2. Step 5 needs 4; 6 needs 4; 7 needs 4; 8 is independent of 4 to 7;
9 needs 7 and 8; 10 needs 6 and 9; 11 needs 5 and 6; 12 needs 9. Steps 1 to 3 can ship alone (the footer fix and
`/news`). Step 12 can be dropped without affecting anything else.

### Files this feature owns (new)

```
server/boards.js
server/recentRooms.js
server/newsSeo.js
src/data/news.js
src/utils/newsData.js
src/utils/boardsApi.js
src/hooks/useMyRooms.js
src/components/NewsPage.jsx
src/components/news-page.css
src/components/JumpBackIn.jsx
src/components/jump-back-in.css
src/components/BoardLimitCard.jsx
scripts/contrast-verify.mjs
scripts/site-ui-verify.mjs
test/news-data.test.mjs
test/news-seo.test.mjs
test/boards.test.mjs
test/recent-rooms-store.test.mjs
test/recent-rooms-client.test.mjs
test/boards.integration.mjs
test/recent-rooms.integration.mjs
```

### Existing files this feature touches (for merge planning)

| File | Hunks | Collision risk |
|---|---|---|
| `server.js` | S1 to S20 | `wip/bugs` hunks start at 69, 1624-1744 (loadRoom/save), 2056-2627 (history), 3131, 3295, 5531-7414 (op paths), 8183-8257 (moderation); `wip/gate` at 7595-8423. Closest: S2 near 69 (imports; append after theirs), S8/S9 (5135, 5216) are 300 lines before their 5531 hunk; S11 (6432, 6464) sits between their 6190 and 6938 hunks. No overlap. (Reviewer re-derived the hunk lists from `git diff -U0 06b3cfe wip/bugs` / `wip/gate`: they match; S7's larger edit of the sweep loop, 3060-3075, is 56 lines before `wip/bugs`' 3131 hunk.) Parallel specs not yet on branches also touch this file: `events.md` S8 inserts the same first line of `closeRoom` as S6, `credits.md` extends `createBilling` and `/api/billing/config` as S4 and 5.6 do; whichever lands second rebases (textual conflicts only). |
| `src/App.jsx` | C1 to C6 | See 6.4: nearest `wip/bugs` hunks 69 and 11 lines away. |
| `src/components/discovery.css` | 1 line after 121 | `2e30136` removed 169-170; no other branch edits it. |
| `src/public-pages.css` | 2 rules after 69 | none known. |
| `src/seasonal.css`, `jam-poster.css`, `home-plans.css`, `my-studio.css`, `PublicWatch.jsx` | 1 to 2 values each | `wip/bugs` edits `LiveRoomCanvas.jsx`, not `PublicWatch.jsx`. |
| `src/components/MyRooms.jsx`, `MyStudioPage.jsx`, `HomePage.jsx`, `FamilyPage.jsx`, `SiteNav.jsx`, `SiteFooter.jsx`, `Router.jsx`, `RoomLobby.jsx` | small | no branch edits them; the homepage feature (`hero.md`) is merged. Parallel specs: `chat.md` edits `SiteNav.jsx` (Inbox link) and `MyStudioPage.jsx`, `credits.md` edits the Plan block of `MyStudioPage.jsx` and `FamilyPage.jsx`, `events.md` edits `SiteNav.jsx` and `HomePage.jsx`. |
| `server/roomBots.js` | none | `wip/bugs` edits it; this spec only imports `normalizeBotPrefs` and `peopleOpCount`, which already exist. |
| `src/utils/recentRooms.js` | 2 functions | none. |
| `server/billing.js` | 3 small | none. |
| `.env.example`, `docker-compose.yml` | 2 lines each | next to the Stripe block. |

Not touched: `src/utils/accountDeletion.js` and `src/utils/wipeLists.js` (no new browser key),
`server/messageGate.js`, `server/messages.js`, `MessagesPage.jsx`, `LiveRoomCanvas.jsx`, `JamPoster.jsx`,
`src/App.css`, `src/studio-layout.css`.

---

## 12. Copy notes (for the single docs pass after the features merge)

### 12.1 Facts that must be true wherever these features are mentioned

1. Free accounts keep up to 10 private boards at a time; Jam Pass keeps up to 100 (or the configured numbers).
2. The limit never deletes, hides or locks a board. Boards above it all stay and can be drawn on.
3. Boards still fade after 30 to 90 days without a visit, as before.
4. Only the owner can delete a board, never while someone is in it, and it cannot be undone.
5. "Rooms you've been in" lists rooms you opened in the studio (watching a `/live` page doesn't count), and only
   while they exist. Signed out, it lives on the device; signed in, on the server, and deleting the account erases
   it. (Reviewer: the architect wrote "joined to paint", but view-only visitors of artist studios and public
   sketchbook pages are members too, and both the server store and the device list record every member join.)
6. The homepage row shows a signed-out visitor only public rooms on a deployment with accounts.
7. "What's new" dates are the day the change was finished on `main` (or the release record's date).
8. Pictures appear only for private rooms; public rooms show their name or emoji.
9. A board nobody has drawn on stops using a slot a day after it was made; Messy Bots games never use one.
10. Only the owner can delete a board, and not while someone is in it or while it is being looked into.

### 12.2 Exact sentences per file

- `src/data/news.js`, on the day each part merges (newest first; source = the merge commit):
  - Footer: id `readable-footer`, title `A footer you can read everywhere`, body `The links at the bottom of every page
    are easy to read again, including on the homepage and the gallery, and keyboard users can see where they are.`
  - News: id `whats-new`, title `This page`, body `What changed on Drawesome, newest first, and the short list of what
    we're building now.`
  - Boards: id `saved-boards`, title `Saved boards on the free plan`, body `Free accounts keep 10 private boards at a
    time, and Jam Pass keeps up to 100. Every board you already have stays, even if you have more than 10. You can
    now delete a board you're finished with in My studio.` link `/me` `Open My studio`.
  - Boards body, reviewer addition after the second sentence: `Boards with nothing drawn on them and Messy Bots
    games don't use one up.`
  - Rooms: id `your-rooms`, title `Jump back into your rooms`, body (rev) `The homepage and My studio show the rooms
    you've been in, newest first, with a picture of each of your private boards, so you can carry on where you left
    off.` link `/me` `See your rooms`. (The architect's "with a picture of each one" is no longer true: 7.5.)
- `src/components/PrivacyPage.jsx`, the storage section: `Signed in, we keep a list of up to 30 rooms you opened so
  My studio can show them. Deleting your account deletes the list. Signed out, the list stays on your device.`
- `src/components/FaqPage.jsx`: Q `How many boards can I keep?` A `A free account keeps 10 private boards at a time.
  Jam Pass keeps up to 100. If you have more than that, nothing is deleted; you just need to delete one before you
  start a new one. A board with nothing drawn on it stops counting after a day, and Messy Bots games never count.
  A board you haven't opened in a month or more can fade, so open it to keep it.`
- `MONETIZATION.md`, "Jam Pass subscriptions": a paragraph with the two env vars, the enforcement condition
  (section 9) and fact 2.
- `ARCHITECTURE.md:331-343` ("My rooms", "My studio"): replace "Derived from existing stores (analytics, ...)
  nothing new to wipe on deletion" with the recent-rooms store and its erasure; add the board index and the limit.
- `AGENTS.md`, "How to verify a change": `UI color or layout changes on public pages: run
  scripts/contrast-verify.mjs against a scratch server (text, both schemes, and --focus).`
- `RUNNING.md`: the two env vars.
- `ROADMAP.md`: move the four items from "Being designed" to "Live" when deployed.

### 12.3 Strings that live in code and need no docs edit

The board limit card, the full note, the counters, the delete steps, the fork toast, "Jump back in", "Rooms you've
been in", "Remove from this list" and the news data itself.

### 12.4 Seen in passing (older than this feature; for the docs and clean-up pass, not fixed here)

- **Stripe checkout shows another business's name** (the owner reported it on 2026-11-26: the cart says "Clue
  Kangaroo", not Drawesome). `ROADMAP.md:50-51` lists "a separate Stripe account for Drawesome (checkout shows the
  other business's name)" as waiting on the owner. Nothing in `server/billing.js` sets a name: the Checkout Session
  (`server/billing.js:770-785`) passes no branding, so Stripe shows the account's own public business name.
  Reviewer correction: it is not purely account-side. Stripe's Checkout Session API has
  `branding_settings.display_name`, "a string to override the business name shown on the Checkout Session. This
  only shows at the top of the Checkout page, and your business name still appears in terms, receipts, and other
  places" (docs.stripe.com/api/checkout/sessions/create; the installed `stripe@22.6.1` types include it,
  `node_modules/stripe/esm/resources/Checkout/Sessions.d.ts:2437`; added in SDK 19.0.0, so the pinned API version
  `2026-08-26.dahlia` has it). Adding `branding_settings: { display_name: 'Drawesome' }` to that call is a one-line
  stopgap for the page header only; receipts, the terms line, the card statement and the customer portal would
  still name the other business. The real fix stays with the owner: a Drawesome Stripe account (or that account's
  public details changed). It is a precondition of step 5 (section 11), because every upgrade link here ends there.
- Reviewer: `/jam-pass` sells "Ad-free painting for you" and "Host an ad-free Art Jam" (`FamilyPage.jsx:130`,
  `:160-163`), but no ads run in production (`ROADMAP.md:48`). Free visitors get the same ad-free painting, so this
  sells a paid benefit with no effect today; worth rewording until ads are on.
- Reviewer: the architect's "forced dark does not change the footer" was a no-op test (Appendix A); real-device
  auto-dark behaviour is unknown. If the manual check of step 1 finds trouble, test
  `<meta name="color-scheme" content="only light">` as an opt-out before anything bigger.
- `src/App.css:9559-9595` still holds the old light footer styles, all overridden by `public-pages.css:51-69`;
  harmless, worth deleting in a CSS clean-up.
- The disabled "Subscriptions opening soon" button on `/jam-pass` measures 1.88:1 (WCAG exempts disabled controls,
  but it is the only message there when checkout is paused) [ran].
- Inputs on `/contact`, `/rooms` and `/wall` show no outline on keyboard focus; they may rely on a border change.
  `contrast-verify --focus` lists them as "check".
- Account erasure leaves the account's owned boards on the server until they age out (`server.js:8546-8551`). With
  owner delete available, the account panel could offer "Delete my boards too".
- `computeMyRooms` today scans every room file per call (fixed by 5.3).

---

## 13. Open questions for the owner (each with the default the implementation uses)

1. **What is a "saved board"?** **Default: a private board an account owns** (the "My boards" list on `/me`, which
   the server keeps for 30 to 90 days after the last visit). Saved pictures (`/api/artworks`, 12 for everyone),
   the device gallery, sketchbooks and My Coloring Book are not limited. If you meant saved pictures, say so: the
   same counter, plan lines and upgrade copy would move to "Saved artwork" instead.
2. **Vermilion buttons.** **Default: `#c93a22`** for the three buttons with small cream labels (5.00:1). Keeping
   `#e7472d` passes only if the label is at least 24 px (it is 21.6 px on phones); the alternative is a larger label.
3. **The numbers.** **Default: free 10, Jam Pass 100.** `JAM_PASS_BOARD_LIMIT=0` gives "as many boards as you like";
   100 bounds storage (a full private board is up to 20,000 operations, `ARCHITECTURE.md:94-95`).
4. **Switched-off features on `/news`.** **Default: no entry** for friend messages, social handles, the AI paint buddy
   or AI coloring pages until they are switched on in production (this spec cannot see the production `.env`). Tell
   us which are on and they get dated entries from their merge commits (`92fa246`, `3e4db22`, `2c7740c`).
5. **Announce the board limit before it ships?** **Default: no**; it gets a dated entry on the day it ships, saying
   every existing board stays. Alternative: add it to "Coming next" a week ahead.
6. **Limit without a Jam Pass catalog.** **Default: off**: a deployment that cannot sell Jam Pass has no free plan to
   limit (self-hosters, test servers). Pausing checkout (`STRIPE_CHECKOUT_ENABLED=false`) does not lift the limit,
   but it hides every upgrade line (reviewer), so nobody is pointed at a plan that cannot be bought.
7. **Undo for deleting a board.** **Default: none**, a two-step confirm that names the board and says friends'
   drawings go too. A 7-day "recently deleted" bin is a follow-up if children delete by mistake.
8. **Which date for an entry.** **Default: the day the change landed on `main`** (or the release record's date).
   The production commit `06b3cfe` was deployed the day it landed (`ROADMAP.md:21`), but older batches may have
   gone out later; if you want deploy dates, the data file gains a `deployed` field and the test checks it against the
   release records instead.
9. **"Been in" or "painted in".** **Default: rooms you opened in the studio** (your words: "rooms I've been in"),
   not only rooms where you made a stroke; watching from a `/live` page never counts. (Reviewer: the architect's
   "joined as a painter" did not match the recording rule, which also records view-only visits to artist studios.)
10. **Signed-out homepage row on an accounts deployment.** **Default: public rooms only**, with "Sign in to see the
    private rooms you've been in" on `/me`. A shared family tablet then never shows one child's private boards to
    another child who is signed out.
11. **Friend-pair rooms and Messy Bots game rooms.** **Default: never counted** (a friendship or a game should not
    use up a board) and never refused; they keep today's first-arrival owner. Reviewer: a signed-in player owns
    every Messy Bots room they open (`server/roomBots.js:2404-2412`), so the original solo-key rule counted every
    game. The cost: a Messy Bots room is an ordinary private room once owned, so a determined child could paint in
    game rooms as uncounted boards (6 new game rooms per device per 10 minutes, `server/roomBots.js:3083-3086`).
    Alternative: count game rooms that have people's strokes left after the round.
12. **Nav placement.** **Default: "What's new" last in Explore and first in the footer's "Around the studio"**, with
    no "new" badge.
13. **Empty boards** (reviewer). **Default: a board nobody has drawn on stops using a slot one day after it was
    made** (it is still listed and can still be deleted; it fades as today). Protects children from losing slots to
    dead invite links and curious taps. Alternative: count every owned board (simpler, and children clear empties
    with Delete).
14. **Pictures of public rooms** (reviewer). **Default: no picture for public rooms, artist studios and sketchbook
    pages anywhere in "Your rooms" or "Jump back in", including the existing account list**, because the picture
    comes from one member's browser and is not checked against the canvas (7.5). Follow-up: server-rendered
    pictures from the trusted checkpoint renderer. Alternative: keep today's pictures in the account list only
    (accepting the existing forgery path) and leave them off the homepage.
15. **Stripe business name before the limit ships** (reviewer). **Default: the limit's enforcement (step 5) waits
    until checkout shows Drawesome.** Steps 1 to 4 (footer, What's new, the board index) do not depend on it. The
    one-line `branding_settings.display_name` stopgap (12.4) fixes only the page header; whether that is enough for
    launch is your call.

Follow-ups, not in v1: an Atom feed for `/news`; a Curator editor for entries; JSON-LD for entries; a recently
deleted bin; "Delete my boards too" on account deletion; a dark color scheme; server-rendered pictures for public
rooms (14); tombstones for deleted boards, so an old invite link says "deleted" instead of opening an empty room.

---

## Appendix A. What was measured or probed [ran]

All in `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/site/`
with Node 22.17 and Playwright's Chromium, against copies of the `06b3cfe` build served on OS-assigned ports with
their own `DATA_DIR`, no `.env`, accounts/AI/billing off (except the board prototype's mock PocketBase). Scripts:
`proto/contrast-audit.mjs`, `proto/focus-audit.mjs`, `proto/tray.mjs`, `proto/shots*.mjs`,
`proto/bench/count-bench.mjs`, `proto/boards-proto.mjs`; servers `serve.sh` (as built), `serve-after.sh` (built
CSS/JS patched with the section 6.2 fixes), `app-proto/` (`server.js` patched with the board limit and capability
routes). Reports: `proto/footer-before.json`, `proto/page-before.json`, `proto/page-after-final.json`.

| Check | Result |
|---|---|
| Footer text, `06b3cfe`, 27 routes x 2 widths x 2 schemes | 8 routes fail (`/`, `/messages`, `/friends`, `/studios`, `/gallery`, `/events`, two event pages): 21 of 23 footer texts at **1.24:1** (`#181916` on `#252c29`); the other 19 routes pass at 10.59:1 minimum; light and dark identical (no `prefers-color-scheme` rule exists) |
| Footer screenshot, homepage, phone | dark text on near-black, confirming the complaint (`proto/shots/footer-home.png`) |
| Chromium forced dark mode (`WebContentsForceDark`) | footer pixels identical to normal (mean RGB 39,46,43 on `/` both ways). Reviewer: this proves nothing, because forced dark never engaged: the LIGHT top of `/about` is also identical (mean 233,230,218 with and without `--enable-features=WebContentsForceDark --force-dark-mode`, `review/forcedark.mjs`). Real-device auto-dark is unmeasured (step 1 manual check) |
| Whole pages, `06b3cfe`, besides the footer | vermilion buttons 3.85:1 (`/`, twice; `/me`); `/inktober` link 4.39:1; `/live/MAIN` code 4.40:1; `/planet` note 3.74:1; disabled controls (exempt) 1.88 to 3.61:1 |
| Text over gradients (Inktober hero) | pixel-sampled 5.87 to 13.13:1: passes (the color-only measure wrongly said 1.01) |
| Whole pages after the fixes (removed discovery rules + section 6.2 values) | **0 failures**, 108 page runs, 267 s |
| Focus rings, `06b3cfe`, 21 routes | footer ring 2.94:1 (field-guide pages) and 1.78:1 (discovery pages) everywhere; Inktober card ring 2.04:1 on `/gallery`, `/events` |
| Focus rings after the footer ring rule | footer 0 failures on 21 routes; card ring remains until its rule (6.2) |
| Floating tray vs footer note, phone | overlapped on `/`, `/gallery`, `/about`; a rule with only `.page-ink-workspace footer.site-footer` fixed `/about` but not the discovery pages; with the second selector, no overlap anywhere |
| Board count by full scan (benchmark) | cold 42/181/651 ms, warm 14/59/225 ms at 1,000/5,000/20,000 room files |
| Board prototype (`app-proto`, mock PocketBase, limit 2) | 17/17 checks pass: mint 2, refuse the 3rd with `board_limit`, friend's board and unowned room with art admitted without claiming, simultaneous mints race-free (1 of 2), quota route, delete 404/409/ok, mint after delete, capability valid/wrong/unknown, private `{signin}`, thumbnail 200/404, index after restart, dormant capability |
| Index build at boot | 2.85 ms (a few rooms), 212 ms (5,000 files), 707 ms (20,000 files) |
| `GET /api/me/boards` after the build | 0.04 to 0.12 ms at every size |
| `POST /api/rooms/recent` | 2.8 ms live, 0.97 ms dormant (8 entries) |
| Room picture size | 320 x 200 JPEG baked by a member (`src/App.jsx:9433-9434`): 8:5 |
| News data (`proto/news/news.mjs`, the 13 entries and 4 items of 3.2) through the prototype validator (`proto/news/validate.mjs`) | all rules pass; every cited commit exists, is an ancestor of `main`, and its date equals the entry date; every cited release record exists and carries the date; `wip/bugs` resolves |
| Reviewer re-runs (2026-11-26, `review/`) | footer scope on 11 routes x 2 widths x 2 schemes: before 672 failing runs at 1.24:1 on `/`, `/gallery`, `/events`, `/studios`, `/friends`, `/messages`, `/events/little-joys` and `/news` (which renders the homepage on 06b3cfe), after 0; tray probe: no overlap on `/`, `/gallery`, `/about` (note ends 754 px, tray starts 780 px); focus audit: the footer is reached by Tab on all 4 routes tried (18 to 45 footer stops) and its rings go from 1.78/2.94:1 to passing; board prototype 17/17 |
| Reviewer probe: Messy Bots and the board count (`review/messy-board-count.mjs`, architect's `app-proto`, limit 2) | two signed-in Messy Bots games: both rooms owned by the player, files `gameRoom: true, soloKey: null`; live count 0, after a restart 2 (full); the player's first real board refused `board_limit {owned: 2}` |
| Reviewer reading: picture forgery | prototype check K already shows a guest's arbitrary JPEG stored and served as `MAIN`'s picture; the server checks only JPEG type and size (`server.js:1467-1476`) |

## Appendix B. Contrast numbers used in this spec

| Pair | Ratio |
|---|---|
| `#fff9e8` on `#252c29` (footer links) | 13.57 |
| `#dfdfce` on `#252c29` (footer copy) | 10.59 |
| `#dbe9aa` on `#252c29` (footer headings) | 11.05 |
| `#181916` on `#252c29` (the bug) | 1.24 |
| `#fffdf0` on `#e7472d` / on `#c93a22` | 3.85 / 5.00 |
| `#2d6cdf` / `#2457b8` on `#f6f3ee` | 4.39 / 6.06 |
| `#2457b8` on `#eef4ff` | 6.08 |
| `#6b8a7c` / `#4b6a5d` on `#fcfdfd` | 3.71 / 5.86 |
| ring `#2d6cdf` / `#23566c` / `#e9f35a` on `#252c29` | 2.94 / 1.78 / 11.85 |
| ring `#181916` on `#e7472d` | 4.49 |
| reviewer: ring `#10110f` (the ink card's own `--discovery-ink`, `discovery.css:120`) on `#e7472d` | 4.81 (either ink passes the 3:1 a ring needs) |

Reviewer: all pairs above recomputed with the WCAG 2.x formula (`review/cr.mjs`); every value matches.

---

## Review log (independent critic, 2026-11-26)

The original is kept as
`/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/site/review/site.before-review.md`.
Reviewer scripts and outputs are in `.../design-scratch/site/review/`. Nothing in the repository or production was
edited or contacted; scratch servers ran on OS-assigned ports with no `.env`; no paid API was called (Stripe's public
API reference was read for 12.4).

### What I checked

- **Base.** `git reflog show main`: `main` was fast-forwarded to `2e30136`; `git diff --stat 06b3cfe 2e30136`
  touches only docs, `scripts/footer-contrast-verify.mjs` and `discovery.css` (2 lines), as the spec says.
- **Every code reference I could tie to a claim**, at the working tree (= `2e30136`): footer CSS
  (`public-pages.css:51-54`, `discovery.css:169-170` at `06b3cfe`, specificity of both), focus rules
  (`App.css:5811-5818`, `discovery.css:51`), the button and text colors (`jam-poster.css:50-54`,
  `home-plans.css:38-41`, `my-studio.css:25`, `seasonal.css:355`, `:600`, `PublicWatch.jsx:199-206`), the tray
  (`PageInkWorkspace.jsx`, `page-ink-workspace.css:23-27`), `Router.jsx:110`, `:213`, `:225`; the join flow
  (`server.js:5058`, `5104-5133`, `5138`, `5147`, `5208`, `5222-5230`, `5282`) and that it has no `await` between the
  capacity check and the claim; `closeRoom`, `autoCloseSweep`, `dormantRoomMetas`, `computeMyRooms`, `myRoomsIdentity`,
  the thumb routes, `fork_private`, `POST /api/rooms`, every `ownerProfileId =` assignment, every `room.audience =`
  assignment, `issueMentionKey` / `mentionKeyValid`, analytics caps, idle limits, evidence handling and TTL, the
  erasure route, `PAGE_META`, sitemap, noindex list, landing render, `Dockerfile:47`, `billing.js` (env names,
  `isProfileEntitled` is synchronous, `/api/billing/config`, checkout session parameters, maintenance timer),
  `roomBots.js` (solo door, `onJoin`, `gameRoom`, room route limits, `normalizeBotPrefs`), `friends.js:285-289`,
  `recentRooms.js`, the wipe lists on `main` and `wip/bugs`, `MyStudioPage.jsx`, `MyRooms.jsx`, `RoomLobby.jsx`,
  `FamilyPage.jsx`, `HomePage.jsx`, `ShareArtSheet.jsx`, test harness files. Nearly all held; the exceptions are
  the changes below.
- **Contrast numbers**: recomputed all of Appendix B (`review/cr.mjs`): exact.
- **Prototypes re-run** against the architect's `app` (06b3cfe build) and `app-after` (patched) servers: footer
  scope on 11 routes x 2 widths x 2 schemes (before 672 failing runs, after 0), the tray probe (no overlap), the
  focus audit with a dump (the footer really is reached by Tab, so the "0 footer ring failures" is not vacuous),
  and `boards-proto.mjs` (17/17).
- **New probes**: `review/forcedark.mjs` (forced dark never engages in headless Chromium), and
  `review/messy-board-count.mjs` (Messy Bots games fill the free limit).
- **News entries**: all 16 cited commits exist, are ancestors of `main`, and have matching author and committer
  dates; bodies checked against the code (bot names and the 60 s round, the empty-space rule, the pen tool's
  shortcut, the share sheet, the tray's routes) and against `ROADMAP.md` (what is live, what is off, ads).
- **Merge collisions**: re-derived `wip/bugs` (53 files) and `wip/gate` (10 files) hunk lists with
  `git diff -U0 06b3cfe <branch>`; also grepped the parallel specs in `scratchpad/specs/` for shared files.
- **Missing cases** looked for: anonymous path, phone width, old cached bundles, account deletion, moderation,
  abuse and cost, kid safety, honest copy, low-end phones.

### What I changed, and why

1. **Messy Bots games counted as boards (bug, confirmed).** The solo-key exclusion fails for signed-in players,
   whose game rooms become owned and lose the key (`server/roomBots.js:2404-2412`). Reproduced: two games, a
   restart, and a free account (limit 2) is refused its first real board. Now excluded by `botPrefs.gameRoom`
   (server-set only), the join rule only withholds claims for rooms that would count (`wouldBeBoard`), new tests
   7a and an `isBoardFacts` case. 3.3, 4.1, 5.1, 5.2 S5, 10, 13 Q11.
2. **Room pictures are forgeable by any member (kid safety).** The architect's own check K stores a guest's
   arbitrary JPEG as `MAIN`'s picture; the spec would have put it on every visitor's homepage. Pictures are now
   shown only for private rooms, including in today's account list (new S20). New 7.5, 2.5, 2.6, 4.2, 6.3, tests
   9, Q14.
3. **Upgrade copy told children to get a grown-up to buy.** "Show a grown-up Jam Pass" is the exhortation UK CAP
   5.9 forbids. Replaced with a factual line and an "About Jam Pass" link, shown only when Jam Pass can be bought
   (`configured: true`); banned phrases listed; UI check 6a. 2.4, 7.1, 7.4.
4. **The Stripe business name (the owner's report today) blocks enforcement.** Added the verified
   `branding_settings.display_name` stopgap and its limits to 12.4, made a Drawesome checkout a precondition of
   step 5, and Q15. The spec still changes no billing code; the owner decides.
5. **Eight more places mint boards than the spec listed**, and one of them (`RoomLobby.jsx`) would tell a full
   account "please try again". Added the full entry-point table, C7 and a `RoomLobby` hunk, a "Room {code} is
   empty now" card variant for dead links. 2.4, 6.2, 6.4, step 11, tests 6 and 7d.
6. **Empty boards used a slot for 30 days.** Added `usesSlot` (a board nobody has drawn on stops counting a day
   after it was made), the "Nothing drawn yet" card line, tests 7b and Q13.
7. **Owner delete could wipe a board under investigation** and disconnect a watching moderator. Refused with a
   neutral 409 `busy` while a moderator watches or a report is open. 4.2, 7.3, test 7c.
8. **Index rebuild claim was wrong.** `autoCloseSweep` does not use the parse cache; the rebuild is now fed from
   the sweep's own parse; with `AUTO_CLOSE=off` there is no periodic rebuild; a missed add is not self-healing, so
   a unit test now guards every `ownerProfileId =` assignment. 3.3, 5.2 S7, 8.1, 10.1.
9. **Parse amplification on the anonymous endpoint.** Dormant capability checks parsed whole files before
   comparing keys; now through the cached reader with a 1 MB cap. **Classroom rate limit**: two levels (device
   and IP) instead of 30 per IP. 4.2, tests 8 and 11.
10. **News honesty.** `jam-pass` no longer sells "no ads" (no ads run); `doodle-pages` says "most pages";
    `share-art` carries the share sheet's grown-up note; `pen-path-tool` reworded; AI coloring's production state
    is stated as unknown rather than off; dates use the committer date and the git checks skip shallow clones.
    3.2, 10.1, 12.4 (the `/jam-pass` "ad-free" claim).
11. **Forced-dark evidence was a no-op**; added a real-device check to step 1 and corrected Non-goals and
    Appendix A.
12. **Smaller fixes**: `main` already contains `2e30136` (header, step 1); "private" means audience `friends`
    (artist studios stay visible to signed-out devices); kicked accounts don't see the room; copy fact 5 and Q9
    ("rooms you opened"); homepage row reserves its height for returning visitors; old-bundle behaviour (the
    blocked-card loop; `/news` renders the homepage) and a step 5 wait for the `sw.js` purge; checkout-paused and
    misconfigured catalog rows in 8.2; parallel-spec collisions (`events.md` `closeRoom`, `credits.md` billing,
    `chat.md` nav) in section 11; accounts-configured contrast runs (10.3 item 11); the Jam Pass benefit line now
    says boards can still fade.

### What I did not change

- The footer diagnosis, the color fixes, the tray rule, the focus rings and `contrast-verify.mjs`: verified and
  kept.
- `/news` structure, SEO plan, data file, test design and "Coming next" list: kept (only the bodies and the date
  rule changed).
- The recent-rooms store, migration and erasure; the key-based capability for devices; the 10/100 defaults.

### Verdict

**Ready with noted risks.** Steps 1 to 3 (footer and page accessibility, `/news`) are ready now, and step 1 should
ship first because the 1.24:1 footer is live in production. The board limit and "Your rooms" are ready to build
with the corrections above, but step 5 (turning the limit on) should not start until the owner settles the Stripe
business name (Q15) and, ideally, the stale `sw.js` purge. Remaining risks:

- Messy Bots rooms are an uncounted way to keep private rooms once owned (Q11); bounded by the room route's rate
  limit.
- `usesSlot` opens a slow bypass (paint later in day-old empties), bounded by the limit per day and the 30-day fade
  (Q13).
- Public-room pictures disappear from today's account lists until a server-rendered picture exists (Q14).
- Real-device auto-dark behaviour is unmeasured until the manual check in step 1.
- `server.js` and `App.jsx` are busy; hunk placement was re-derived against `wip/bugs` and `wip/gate`, but three
  parallel specs not yet on branches touch `closeRoom`, billing and the nav.
- News honesty still depends on someone checking each entry against what is switched on in production (Q4).
