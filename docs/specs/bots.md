# Spec: room paint bots and the Messy Bots clean-up game

Repository `/home/craig/Projects/happypaint-release-20260929`, HEAD `1e8e26b` (the checkout is on branch
`bots-buddy-connect`; `poster-freestyle` is two commits behind it at `cb2bc85`).
`server.js` (13,005 lines) and `src/App.jsx` (14,092 lines) are unchanged since the subsystem maps were written
at `cb2bc85`, so every `path:line` below is valid for both. `src/data/bots.js` already exists at HEAD
(`BOTS = [{ id, name, tag, inks: [a, b] }]` for Pip, Fern, Momo, Zed).

This spec was reviewed and revised after it was first written. The "Review log" at the end lists every change
and why; Appendix B lists what the review re-checked in the code.

How to read the evidence tags used in this document:

- **[read]** I read the cited lines at HEAD.
- **[ran]** I executed it in a scratch directory outside the repo (results in Appendix A). Nothing in the repo was changed.
- **[design]** New behaviour this spec introduces.

Icons are given as Unicode code points so that every copy string below is exact text. The app's existing copy uses
emoji glyphs for icons; use the named glyph where one is listed.

---

## 1. Summary and non-goals

### What ships

1. **Paint bots in rooms.** The server itself paints ordinary `draw` ops into a room on behalf of the four shared
   characters. A bot is named "Pip the bot" (the label is part of the name), has a reserved id (`bot:pip`), lives in
   `room.bots` beside `room.users`, is announced on its own roster message (`bots_state`), shows a labelled cursor,
   and is never counted as a person anywhere.
2. **Doodle mode ("paint bots").** One to three bots quietly draw small line doodles on empty parts of the page
   while at least one person is in the room.
   - Private rooms: a host toggle, saved with the room.
   - Public rooms: one global admin switch, **off by default**, flipped live from `/admin`. When on, one or two bots
     doodle in the plain featured public rooms.
3. **Messy Bots.** A 60-second co-operative round in a private room: two bots scribble cool-coloured mess on empty
   space, players rub it out with the eraser, a helper bot rubs some out too (a lot when one child plays alone, none
   when five or more play). A HUD shows time, mess left and each player's count; an end card shows the result. When
   the round ends the room's history is put back exactly as it was before the round, plus anything people *painted*
   during it. Nothing rubbed out during a round is lost.
4. **"Play Messy Bots" entry point.** `/play/messy-bots` opens a fresh private room with the start card showing. An
   anonymous visitor can play alone, including on a deployment where accounts are configured (see 3.3).
5. **A never-over-paint guarantee.** A server-side occupancy grid built from op geometry that only ever fills up.
   A bot only ever puts a point where every grid cell under its brush is empty, checked again immediately before
   each batch of points is committed. A bot's stroke in progress is finished before any person's op that reaches
   into it is stored, so where a person and a bot meet, the person's paint is the one on top.
6. **An internal painting API** for other features (the AI paint buddy): `roomBots.enqueueBotPainting(room, job)`
   and `roomBots.findFreeArea(room, want)`.
7. **Honesty and moderation plumbing.** Bot names are reserved, flags are never attributed to bots, hosts and
   moderators can send bots home, public numbers (`ops`, idle lifetime, lobby order) ignore bot ops, Wall posts made
   from a room with bot paint carry a label, and the admin console can pause every bot on the site at once.

### Non-goals (v1)

- Messy Bots in public rooms, and a dedicated public game room (follow-up; the "round is transient" design in 5.5
  is what would make that safe later).
- Bots that chat, react, hype, vote, nominate quests, or write text on the canvas. Bots emit `draw` ops, `cursor`
  and `cursor_leave` only.
- Any AI model. Every doodle comes from hand-authored shapes plus seeded randomness on the Drawesome server.
- Bots in coloring-sheet, flag, sketchbook, storybook, animation, Draw Phone, Draw & Guess, ink-only, finger-paint,
  artist-studio, orchestra, quest, symmetry, film-segment, locked or multi-layer rooms.
- Doodle bots in user-created public rooms (only the featured rooms, and only via the admin switch).
- Pixel-accurate occupancy. The grid is geometric and conservative (see 7.4 for the known blind spots).
- Re-opening rubbed-out space for bots: erasers never free grid cells in v1 (5.2).
- New browser storage, new per-account server stores, real-money anything.

### Rejected alternatives (one sentence each)

- *Bots as sockets or entries in `room.users`*: about seventy sites read `room.users`, several dereference `u.ws`, and
  every public head count comes from it (`server.js:3716-3717`, `:11664`, `:12376-12407`) [read].
- *Client-simulated bots*: not in history, not identical across clients, invisible to late joiners.
- *Occupancy from thumbnails or the checkpoint renderer*: both are client-rendered or optional and off by default
  (`server.js:1421-1463`, `:196-199`) [read].
- *Game ops that are relayed but never stored*: a player who reconnects mid-round would see a clean page while the
  HUD says mess is left, and it creates a second class of op.
- *Budgeting game ops without removing them*: people's own eraser ops are about 7 per second per player; ten
  rounds would add thousands of ops to a private room and evict its oldest art.
- *Removing game ops stroke by stroke*: each removal is a history reassign, a full base rewrite and a full resync.
- *A `bots` field inside `connected` or inside `userList.users`*: old cached bundles would count a bot as a person
  (`src/App.jsx:11690`, `:12739`) [read]; a separate message is ignored by them (`useMultiplayer.js:227-228`) [read].
- *One WebSocket type per action*: one `bots` message with an `action` keeps the hunks in the two giant files to
  one line each.
- *A timer per room*: one global ticker is simpler to stop at shutdown (`server.js:12943-12954`) [read].
- *Dropping every bot op first whenever any room reaches its cap*: in a private room that would delete a painting
  someone asked the AI buddy for ahead of much older art; only public rooms shed bot ops first (5.4).
- *Letting a big eraser free grid cells*: a brush stroke lands when it ends and an eraser cuts as it goes, so op
  order alone cannot say whether paint survived; getting it wrong breaks the one hard promise (5.2).
- *A sign-in-aware "Play Messy Bots" endpoint*: the device key alone decides who may enter, so the endpoint needs
  no token path and awaits nothing (4.3).

---

## 2. User experience

### 2.1 Vocabulary used in copy

- "paint bots" for the four characters; "Pip the bot", "Fern the bot", "Momo the bot", "Zed the bot" as names.
- "Messy Bots" for the game; "round", "mess", "spots" (the unit a player's count is shown in).
- Never "player", "artist", "friend" or "someone" for a bot.

### 2.2 Entry points (all tiers)

| Entry point | Where | Tiers | Who sees it |
|---|---|---|---|
| **Paint bots** button (icon U+1F916) | Tool rail, Actions grid, after "Art postcard" (`src/App.jsx:12963`). The Actions grid is shown on every tier (`src/studio-layout.css:92-99`, `src/App.css:4250`) [read]. Phone: quick bar "Tools" then the button (two taps). | phone, tablet, desktop | Anyone in a room where bots may run or are present (`bots_state.allowed` or `bots.length > 0`). Hidden in every other room and in local "Just you" drawings. |
| **Paint bots** rows in the participants list | Chat panel, under the people rows (`src/App.jsx:12856`) | all | Anyone, when bots are in the room |
| Messy Bots start card | Centre of the canvas, automatic | all | Everyone who enters a room created by "Play Messy Bots", while no round is running |
| `/play/messy-bots` page | Linked from `/rooms` (button beside "Join an Art Jam", `src/components/RoomFinderPage.jsx:64`) and from the Paint bots panel | all | Everyone |
| Admin switches | `/admin` Overview, new "Paint bots" section after "Server health" (`src/components/LiveAdmin.jsx:706`) | desktop, tablet | Admin |

The button opens the **Paint bots panel**, a `modal-backdrop` + `studio-modal` rendered through `createPortal` to
`document.body` (a modal inside `.canvas-paper` would inherit `touch-action: none`, `src/App.css:119-130` [read]).

### 2.3 Paint bots panel: exact copy

Title: `Paint bots`. Close button: `Close`.

Intro paragraph (always):
`Pip, Fern, Momo and Zed are Drawesome's paint bots. They are computer helpers, not people. They never chat, and they only draw on empty parts of the page.`

Then one of these blocks.

**A. Private room, viewer is host** (`isRoomHost && roomAudience === "friends"`)

- Toggle row, label `Let paint bots doodle here`, helper text `Up to three bots draw small doodles on empty space while someone is in the room.` States: `On` / `Off` (`aria-pressed`).
- When bots are present: `In this room now: Pip the bot, Fern the bot.`
- When doodle is on but the page has no free space: `The bots are resting. There is no empty space left on this page.`
- Button `Send the bots home` (shown when doodle is on or any bot is present). No confirm dialog.
- Primary button `Play Messy Bots`, helper text `Two bots make a mess. You rub it out. 60 seconds.`
  Disabled with one of these reasons under it:
  - `too_big`: `This picture is too big for a messy round. Play in a fresh room instead.` plus link button `Open a fresh room` (goes to `/play/messy-bots`).
  - `locked`: `Unlock the canvas to play.`
  - `room_kind`: `Messy Bots needs a plain drawing room. Play in a fresh room instead.` plus `Open a fresh room`.
  - round running: `A round is running.`

**B. Private room, viewer is not host**

`Only the host can call the bots or start a game.` plus the "In this room now" line when bots are present, and
the button `Send the bots home` when doodle bots are present (any member of a private room may stop them, 4.1).

**C. Featured public room with the admin switch on**

`Paint bots sometimes doodle in this room when it is quiet. They are never counted as people here.`
Button `Play Messy Bots in your own room` (goes to `/play/messy-bots`).

**D. Bots paused or switched off** (`why` is `paused` or `off`)

`The paint bots are having a rest right now.`

**Loading and error states**

- Socket not connected: controls disabled, line `Reconnecting...`.
- A refused action shows a toast (2.8) and leaves the panel open.

### 2.4 When bots arrive

- Toast, once per connection, the first time `bots_state.bots` becomes non-empty:
  `Paint bots Pip and Fern are here to doodle. They are bots, not people.` (names joined with "and" or commas;
  icon U+1F916 first).
- Each bot's cursor uses the existing remote-cursor DOM (`src/App.jsx:12003-12016`); the pill reads `Pip the bot` in
  the bot's `tag` colour. This needs no client change and works on old cached bundles (`src/App.jsx:9710-9720`) [read].
- Participants list gets a sub-heading `Paint bots (not people)` and one row per bot: a dot in the bot's colour
  containing the glyph U+1F916, the name, and a find button titled `Find Pip the bot on the canvas`. If the bot has
  not sent a cursor yet the toast is `Pip the bot is resting right now.` There is no hide toggle and no other action.
- The people counts stay people only: `N painting together` (`src/App.jsx:11690`) and `N painting`
  (`src/App.jsx:12739`) are not touched.

### 2.5 Messy Bots: start card

Shown centred inside the canvas (`role="dialog"`, `aria-labelledby`), width `min(420px, calc(100% - 24px))`.

- Title: `Messy Bots` (icon U+1F9FD sponge).
- Body: `Two paint bots are about to scribble on the empty space. Grab the eraser and rub out the mess before the timer runs out. A helper bot cleans up too.`
- Fine print: `Nothing you rub out is lost. When the round ends, your picture comes back.`
- Host: primary button `Start the round`, secondary `Not now`.
- Not host: line `Waiting for the host to start...`, button `Not now`.
- Solo guest room (see 3.3): extra line `You are playing on your own. Sign in to invite friends.` with the words "Sign in"
  linking to `/signup?mode=login&return=/join/<CODE>` (the pattern at `src/App.jsx:12235`).

The card is shown at most once per page load: `Not now` hides it, and it does not come back after a round has
started. The Paint bots button and the end card's `Play again` are the ways to play again.

### 2.6 Messy Bots: HUD and round flow

The HUD is absolutely positioned inside `.canvas-paper`, top centre, `top: 12px` (`top: 60px` on compact tiers so it
clears the rooms FAB, the same offset `.wipe-req` uses at `src/App.css:10024-10027`), width
`min(560px, calc(100% - 24px))`, z-index 34, opaque background, **no `backdrop-filter`** (`src/App.css:8545-8547`).

| Phase | What everyone sees | Client side effects for players |
|---|---|---|
| `countdown` (4 s) | HUD line `Messy Bots starts in 3` (counting down), sub-line `Rub out the mess with the eraser!` | The view fits the play area as soon as `area` is known. |
| `playing` (60 s) | Row 1: title `Messy Bots`, clock `0:42`, progress bar with text `Mess left 63%`. Row 2: score chips, people first, `You 124`, `Mia 80`, then the helper `Zed the bot (helper) 96`. Phone: at most three chips plus `+2`. Host also sees a small `Stop` button. Before the first scribble lands: `The bots are getting messy...` | Once per round: remember the current brush and size, select the eraser (`activateEraser`, `src/App.jsx:11304`), raise the size to at least 120 (the size slider's maximum, `src/App.jsx:13373-13380`), fit the view to `area`. Undo and Redo are disabled; pressing them toasts `Undo is off during a Messy Bots round.` |
| `sweeping` (up to 3 s) | HUD line `Time! The bots are sweeping up...` | Finish the stroke in progress, whatever the tool (`abortActiveStroke`, `src/App.jsx:4576`), and stop the canvas taking touches until the picture has been reloaded (the input shield, 6.2). Then, only if the eraser is still the active tool, restore the remembered brush and size. A player who switched to another brush during the round keeps it. |
| `done` (20 s, or until dismissed) | End card (below). When `result.reload` is true the canvas reloads behind it. | Clear the local undo and redo stacks (they hold pixels from the round), now and again when the reload arrives. Credit play Drops once per `roundId`. |

End card, title and first line by `result.outcome`:

| Outcome | Rule | Title | Line |
|---|---|---|---|
| `win` | 10% or less of the mess left | `Sparkling clean!` (icon U+2728) | `You rubbed out 94% of the mess.` |
| `close` | 35% or less left | `So close!` (icon U+1F9FD) | `You rubbed out 78% of the mess.` |
| `loss` | more than 35% left | `The mess won this time` | `You rubbed out 41% of the mess. Try again?` |
| `stopped` | host stop, clear, room change, full room, pause | `Round stopped` | by `reason`: `host`: `The host stopped the round.` / `changed`: `This room changed, so the round ended.` / `no_room`: `There was not enough empty space for a mess.` / `empty`: `Everyone left.` / `full`: `This room is full of paint.` / `paused`: `The paint bots are having a rest right now.` |

Then: a list of rows, highest first, `1. You  312 spots`, `2. Mia  204 spots`, `Zed the bot (helper)  180 spots`;
a line `+3 play Drops` when `result.drops > 0`; the fine print `Your picture is back the way it was.`; buttons
`Play again` (host only) and `Done`. Motion: a short confetti burst on `win` only, skipped under
`prefers-reduced-motion`.

### 2.7 `/play/messy-bots` page

New page with `SiteNav` and `SiteFooter`.

- Heading `Messy Bots`.
- Lead: `Two paint bots scribble a mess on your page. Rub it out with the eraser before the timer runs out. One minute, on your own or with friends.`
- Three short lines: `The bots are computer helpers, not people.` / `Nothing you rub out is lost: your picture comes back when the round ends.` / `Playing on your own needs no account.`
- Primary button `Play Messy Bots`. While the request runs: `Opening a fresh room...` (disabled).
- Errors under the button (`role="alert"`):
  - 429: `You have started a lot of games. Wait a few minutes and try again.`
  - 503: `The paint bots are having a rest right now. Come back soon.`
  - 403: `This device cannot open rooms right now.`
  - 400: `This browser cannot start a game here. Try a different browser.`
  - anything else or network failure: `Could not start a game. Check your connection and try again.`

The room is only created on the button press (never on page load, so link previews and crawlers create nothing).
The request is `POST /api/bots/messy-room` with `{ userKey: getDeviceKey() }` (`src/utils/deviceIdentity.js`) in the
JSON body and no `Authorization` header: the endpoint does not look at sign-in (4.3). The device key goes in the
body, never in a URL: the repo treats it as a capability (`scripts/device-ownership-client.test.mjs`). On success
the page calls `onNavigate('/join/' + code)`, a client-side navigation (`src/Router.jsx:68-73`), so a device key
that only lives in memory because storage is blocked is still the same key when the socket opens.

### 2.8 Toasts for refused actions (`bots_denied.reason`)

| Reason | Toast |
|---|---|
| `not_host` | `Only the host can do that.` |
| `not_private` | `Messy Bots is played in private rooms. Open a fresh room to play.` |
| `room_kind` | `Paint bots cannot come into this kind of room.` |
| `locked` | `Unlock the canvas first.` |
| `too_big` | `This picture is too big for a messy round. Play in a fresh room instead.` |
| `no_room` | `There is not enough empty space for a mess here.` |
| `busy` | `A round is already running.` |
| `cooldown` | `Give it a few seconds, then start again.` |
| `server_busy` | `The paint bots are busy elsewhere. Try again in a minute.` |
| `off`, `paused` | `The paint bots are having a rest right now.` |
| `slow_down` | `Slow down a little.` |

### 2.9 What each kind of user sees

| User | Doodle mode | Messy Bots |
|---|---|---|
| Anonymous visitor, accounts not configured | Guest host of any private room can toggle bots. | Can start rounds in any private room they host; `/play/messy-bots` gives an ordinary anonymous private room that friends can join by code. |
| Anonymous visitor, accounts configured (production) | Sees bots in featured public rooms only if the admin switch is on. Cannot enter ordinary private rooms (`server.js:5024-5032`) [read]. | `/play/messy-bots` gives a **solo** room that only their device can enter. They are its guest host. |
| Signed-in user | Host of their private rooms: toggle, send home. | Host: start and stop. Friends with accounts join and play together. |
| Non-host member | Sees bots, labels, panel block B. In a private room can send doodle bots home. | Plays, sees the HUD, cannot start or stop. |
| Spectator on `/live/CODE` (public rooms) | Sees bot strokes (no cursors reach spectators, `server.js:3742-3744`). A caption appears under the canvas once a bot op has been seen: `Paint bots are doodling here too. They are bots, not people.` | n/a (private rooms have no spectators, `server.js:4625-4630`) [read]. |
| Moderator on `/watch/CODE` | Bots listed under the people with `paint bot` as the role and a `Send home` button; strokes by bots are named in the stroke list. | Same; sees the round's messages. |
| Old cached client bundle | Bot strokes and labelled cursors; no panel, no roster rows. | Mess appears, erasing works and is scored, no HUD; the canvas reloads clean at the end. |

### 2.10 Admin: "Paint bots" section in `/admin`

- Heading `Paint bots`.
- Toggle 1: `Doodle bots in public rooms`, state `Off` / `On`. Help: `When on, one or two labelled paint bots doodle on empty space in the featured public rooms while at least one person is there. Bots are never counted as people. Their doodles also show in those rooms' thumbnails and replay previews.`
- Toggle 2: `Pause all paint bots`, state `Off` / `On`. Help: `Stops every bot on the site at once, including private rooms and Messy Bots rounds.`
- Status line: `Bots active now: 3 in 2 rooms` or `No bots are active.`; when the engine is disabled by env: `The bot engine is switched off on this server (ROOM_BOTS=off).` and both toggles disabled.
- A table of active rooms: code, `public` / `private`, people, bot names, `doodling` / `Messy Bots` / `painting`.
- Loading: `Checking the bots...`. Save failure: `Could not save. Try again.` A 401 calls `onUnauthorized`.

---

## 3. Data model and persistence

### 3.1 Room object

| Field | Kind | Type | Notes |
|---|---|---|---|
| `room.bots` | ephemeral | `Map<botId, { id, charId, name, color, role, x, y }>` | Created in the `getRoom` literal beside `spectators` and `mods` (`server.js:2569-2573`). Never persisted, never iterated by any head count. `role` is `doodle`, `messy`, `helper` or `painter`. |
| `room.botPrefs` | **persisted** | `{ doodle: boolean, gameRoom: boolean, soloKey: string or null }` | One key, `botPrefs`, on disk and in memory (same name, so it cannot be confused the way `game`/`gameEnabled` are). `doodle`: private-room host toggle. `gameRoom`: created by "Play Messy Bots", drives the start card. `soloKey`: 32 hex chars (see 3.3), or null. |
| `room.botRun` | ephemeral | engine state (grid, jobs, recent people points, rate window) | Exists only while a room is active for bots; deleted when idle. |
| `room.messy` | ephemeral | live round (5.5) | Never persisted. |
| `room.botOps`, `room.botOpsGen` | ephemeral cache | number, number | Count of bot-authored ops in `room.history`, valid while `botOpsGen === room.historyGen`; kept exact in between by `commitBotOp` (+1) and `noteTrimmedOps` (-1 for each bot op the front trim removes). |

Persisting `botPrefs` uses the four-place pattern (`loadRoom` main literal, its fallback literal, `saveRoomNow`,
`getRoom`; exact lines in 5.7). Every change made in a room that someone has joined calls `persistRoom(roomId)`.
The one exception is deliberate: the room created by `POST /api/bots/messy-room` is not saved until its first
join (4.3).

### 3.2 Ops

Bot ops are ordinary stored ops. The only difference is the server-stamped author:

| Author id | Used for |
|---|---|
| `bot:pip`, `bot:fern`, `bot:momo`, `bot:zed` | Doodle mode and `enqueueBotPainting` jobs |
| `bot:pip:messy` (and the other three) | Everything a bot does inside a Messy Bots round |

`userId` is always server-stamped after the client's fields are spread (`server.js:5528`) [read], and a person's
session id always starts with `u` (`server.js:3554-3557`) [read]. I confirmed against a running server that an op sent
with `userId: 'bot:pip'` is relayed with a `u...` id [ran]. So `op.userId.startsWith('bot:')` is the one
unforgeable "a bot drew this" test. No marker field is added to ops.

### 3.3 The solo practice room

On a deployment with accounts configured, a private room refuses guests at the door (`server.js:5024-5032`) [read].
To let an anonymous visitor play alone without opening anonymous private rooms in general, "Play Messy Bots"
creates a room that only the creating device can open. A device key acting as a capability in the join path is
not new: an unsaved sketchbook page lets only the device that started it draw (`server.js:5098-5101`) [read].

- `POST /api/bots/messy-room` stores `botPrefs.soloKey` = hash of the caller's device key **whenever accounts are
  configured**. The device key is the same `userKey` every client already sends in its `auth` frame
  (`src/hooks/useMultiplayer.js:242`, `server.js:4961`) [read]. The endpoint never looks at sign-in.
- While `soloKey` is set and the room has no owner, the room admits **only** a socket whose device key hashes to
  it, signed in or not. Every other socket, guest or account, gets `room_blocked` with reason `solo_room`, which
  every client (old bundles included) shows as the existing "This room isn't available" card
  (`src/App.jsx:10026-10030`, `:13920-13927`) [read]. It is never sent to the sign-in card: signing in would not
  open the door, and a sign-in prompt that leads to a refusal is a trap.
- If the matching device joins signed in, the existing auto-claim makes it the owner (`server.js:5117-5126`)
  [read]. An owned room is never solo: `soloGuestDoor` returns null as soon as `room.ownerProfileId` is set, and
  the join hook clears `soloKey`, so from then on it is an ordinary owned private room that friends with accounts
  can join.
- The stored value is `sha256('solo-room:' + roomCode + ':' + deviceKey)`, first 32 hex characters, so two rooms
  opened by one device cannot be linked from their files and the device key itself is never written.
- With accounts **not** configured no `soloKey` is stored: the room is an ordinary anonymous private room that
  friends can join by code. A `soloKey` found on a deployment without accounts is ignored by the door, so the
  golden rule holds even for a data directory moved between deployments.
- The room is unlisted, never spectatable (`server.js:4625-4630`), and ages out under the ordinary unowned-room
  rule (12 h idle floor plus the per-op and per-user bonus, `server.js:2874-2893`) [read].
- The room is **not written to disk when it is created** and has no owner. A room nobody ever joins is therefore
  a phantom room and the existing sweep drops it from memory after five minutes (`server.js:3011-3026`) [read].
  The first join persists it (the join mints a mention key, which calls `persistRoom`, `server.js:4395-4408`)
  [read]. If the server restarts in the seconds between the button press and the join, the room is gone: the
  visitor lands on the ordinary sign-in card and presses the button again.
- A browser that blocks storage keeps its device key only in memory (`src/utils/deviceIdentity.js:14-35`) [read].
  The game works until that page is reloaded; after a reload the room answers "This room isn't available".
- What the solo guest can do is what any member of a private room can do (every tool, chat, a trace photo).
  Nobody else can see any of it. An anonymous visitor can already draw the same things in a "Just you" drawing
  and publish them to the Wall; the only new fact is that this room's history sits on the server until the room
  ages out. Section 12 carries the sentence the Privacy page needs.

### 3.4 Global admin settings

New file `DATA_DIR/.site-settings.json`, mode `0600`, written to a temp file then renamed:

```json
{ "version": 1, "publicRoomBots": false, "botsPaused": false }
```

Missing or invalid file means both `false`. A previous server image ignores the file. Keys the module does not
know are kept when it writes, so another feature can add a switch of its own later.

### 3.5 Wall posts

New optional boolean `withBots` on wall post meta (set at post time, 5.7). Old posts have no field and show no label.

### 3.6 Browser storage

No new `localStorage`, `sessionStorage` or IndexedDB key. The play-money reward reuses the existing economy record
(`economy:v1` / `happypaint:economy:v1`, both already in the wipe lists, `src/utils/accountDeletion.js:36`, `:64`)
[read] and its existing `questReceipts` array. `src/utils/accountDeletion.js` needs no change.

### 3.7 Account deletion

The feature creates no per-account store. `botPrefs` holds no profile id; `soloKey` is a salted hash of a device
key and dies with the room; `.site-settings.json` holds two booleans. Nothing to add to
`POST /api/account/scrub-chat` (`server.js:8202-8446`). A solo room that its maker later claimed by signing in is
an ordinary owned private room, handled by account deletion exactly like any other room that account owns.

### 3.8 Migration and compatibility

| Case | Behaviour |
|---|---|
| Existing room files | No `botPrefs` key: `normalizeBotPrefs(undefined)` gives all-off. |
| Rollback to the previous image | Unknown `botPrefs` is ignored on load and dropped at the next meta save; `.site-settings.json` is ignored; bot ops in histories are plain draw ops and render normally. |
| Hard crash in the middle of a round | On the next load `dropCrashedRoundOps` strips the game bots' ops and that round's eraser strokes (5.4; 5.7, H6). A graceful stop (SIGTERM) removes the round properly first. |
| Old cached client bundles | Ignore `bots_state`, `messy_state`, `messy_tick`, `bots_denied` (`src/App.jsx:10040`, `useMultiplayer.js:227-228`) [read]; render bot ops and labelled cursors; handle the end-of-round `history` frame as they handle any moderation rebuild (`src/App.jsx:8845`); show a refused solo room with the `room_blocked` card they already have (`src/App.jsx:10026`). |
| New client, old server | The `bots` message is ignored and the socket stays open [ran]; no `bots_state` ever arrives, so the Paint bots button never renders. |

---

## 4. Protocol and API

### 4.1 Client to server (WebSocket)

One new type.

```json
{ "type": "bots", "action": "state" }
{ "type": "bots", "action": "doodle_on" }
{ "type": "bots", "action": "doodle_off" }
{ "type": "bots", "action": "home" }
{ "type": "bots", "action": "messy_start" }
{ "type": "bots", "action": "messy_stop" }
```

Server rules, in order:

1. Rate limit `rateOk('bots:' + user.id, 12, 60_000)`, else `bots_denied` `slow_down`.
2. `state` (any member): reply **to the sender only** with the current `bots_state` and, when a round exists,
   `messy_state`. Nothing else happens. The panel sends it when it opens, so what the panel shows is never stale
   (an idle room has no ticker work, so a lock or a new layer does not push a fresh `bots_state` by itself).
3. The three **stop** actions (`doodle_off`, `home`, `messy_stop`) are accepted even when the engine is off,
   paused or shutting down. They can only remove bots.
4. The two **start** actions (`doodle_on`, `messy_start`) are refused with `off` when `ROOM_BOTS=off` or the
   server is shutting down, and with `paused` when the admin pause is on.

| Action | Who | Extra conditions | Effect |
|---|---|---|---|
| `doodle_on` | host (`isHost(room, user)`, else `not_host`) | `room.audience === 'friends'` (else `not_private`); `botBlockReason(room) === null` (else `room_kind` or `locked`) | `botPrefs.doodle = true`, persist, wake the room, broadcast `bots_state`. |
| `doodle_off` | host | `friends` room | `botPrefs.doodle = false`, persist; doodle bots close their current stroke and leave; broadcast `bots_state`. |
| `home` | a host, in any room. In a `friends` room also **any member**: stopping a bot is never a privileged act there (the "any member may" half of the `set_wet` power model, `server.js:6060-6062`). Otherwise `not_host`. | none | Host: `sendHome` in 5.4 (every bot leaves now, a running round stops with `stopped`, `host`, and `doodle` goes off in a private room). Non-host member of a private room: doodle and painter bots leave and `doodle` goes off; a running round is **not** stopped (it ends by itself within 67 s). |
| `messy_start` | host | `friends` room (else `not_private`); no block reason; no round in `countdown`, `playing` or `sweeping`, and no member wipe countdown running (`room.wipeReq`) (else `busy`); at least 5 s since the last round ended (else `cooldown`); `visibleHistory(room).length <= 4000` (else `too_big`); engine not strained and fewer than 40 rooms active for bots (else `server_busy`) | Starts a round (5.5). |
| `messy_stop` | host | a round is running | Ends it with outcome `stopped`, reason `host`. |

### 4.2 Server to client (WebSocket)

**`bots_state`**: broadcast to members and moderator sockets (not on the spectator allowlist) whenever it changes,
and sent to each joiner. It is not sent at join when `allowed` is false and no bot is present, so most rooms never
see it. It is also the answer to the `state` action (4.1), to that sender only, whatever it contains.

```json
{
  "type": "bots_state",
  "allowed": true,
  "why": null,
  "doodle": true,
  "canPlay": true,
  "playWhy": null,
  "invite": false,
  "solo": false,
  "resting": false,
  "bots": [
    { "id": "bot:pip", "name": "Pip the bot", "color": "#d93a22", "role": "doodle" },
    { "id": "bot:fern", "name": "Fern the bot", "color": "#16865a", "role": "doodle" }
  ]
}
```

| Field | Meaning |
|---|---|
| `allowed` | Bots may run in this room right now. |
| `why` | When not allowed: `off` (env), `paused` (admin), `public_off` (featured room, switch off), `room_kind`, `locked`. |
| `doodle` | Private: `botPrefs.doodle`. Public: the admin switch applies to this room. |
| `canPlay`, `playWhy` | Messy Bots can be started here; else `not_private`, `room_kind`, `locked`, `too_big`, `off`, `paused`. |
| `invite` | `botPrefs.gameRoom`: show the start card while no round runs. |
| `solo` | `botPrefs.soloKey` is set and the room has no owner: only the device that made it can enter (3.3). |
| `resting` | Doodle is on but no bot can find free space, or the room is in a moderation quiet period. |
| `bots[].color` | The character's `tag` from `src/data/bots.js`. |

Whether the viewer may manage is not in the message: the client already knows `isRoomHost` and `roomAudience`.

**`bots_denied`** to the sender only: `{ "type": "bots_denied", "action": "messy_start", "reason": "too_big" }`.

**`messy_state`**: broadcast on every phase change, sent to each joiner while a round exists, `messy: null` when
the result expires.

```json
{
  "type": "messy_state",
  "messy": {
    "roundId": "mbm3k9x2a7qf",
    "phase": "playing",
    "msLeft": 41250,
    "totalMs": 60000,
    "area": { "x": 1200, "y": 450, "w": 1600, "h": 1600 },
    "spots": { "total": 1412, "left": 890 },
    "scores": [
      { "id": "umwu0j5e71", "name": "Neon Fox", "color": "#4ECDC4", "count": 312 },
      { "id": "bot:zed:messy", "name": "Zed the bot", "color": "#a02fc4", "count": 180, "bot": true, "role": "helper" }
    ],
    "startedBy": "Neon Fox",
    "result": null
  }
}
```

- `phase`: `countdown`, `playing`, `sweeping`, `done`.
- `msLeft` is milliseconds left in the current phase when the message was built, never a timestamp, so a skewed
  device clock cannot lie (the wipe card's convention, `server.js:3320-3334`) [read]. The client stamps
  `receivedAt = Date.now()` and ticks locally.
- `scores[].id` is the person's current session id (to mark `You`), or null if they have left. At most 8 rows.
- `result` (only in `done`): `{ "outcome": "win", "reason": null, "cleanedPct": 94, "drops": 3, "reload": true }`.
  `reload` is true when the server removed round ops and is re-sending the room (5.5). `reason` is set when
  `outcome` is `stopped`: `host`, `changed`, `no_room`, `empty`, `full` or `paused`.

**`messy_tick`**: progress between phase changes, at most every 500 ms and only when something changed. It is
added to `EPHEMERAL_BROADCAST_TYPES` so a back-pressured socket drops it instead of queueing it.

```json
{ "type": "messy_tick", "roundId": "mbm3k9x2a7qf", "msLeft": 38800, "spots": { "total": 1412, "left": 861 }, "scores": [ ... ] }
```

**Existing types the bots use unchanged**

- `op`: `{ type: 'op', op: { kind: 'draw', strokeId, points, settings, layerId, end?, userId: 'bot:...', opId } }`.
- `cursor`: `{ type: 'cursor', userId: 'bot:pip', name: 'Pip the bot', color: '#d93a22', x, y, drawing }` with
  `x`, `y` normalised 0..1 (`server.js:5589-5592`) [read].
- `cursor_leave`: `{ type: 'cursor_leave', userId: 'bot:pip' }`.
- `history`: the end-of-round baseline, delivered per socket through `catchup.sendRoomCatchUp(ws, room, 'full')`,
  the same call the checkpoint nack path uses mid-session (`server/checkpoints.js:769-779`) [read]. If the room
  has become an animation room by then, `resync` is broadcast instead (5.5).

A bot op, exactly as stored and relayed (marker shown; the eraser variant has no `v` and no `dab`):

```json
{
  "kind": "draw",
  "strokeId": "bot-m3k9x2a7-1f",
  "points": [ { "x": 1200, "y": 900, "pressure": 0.12 }, { "x": 1206.5, "y": 895.25, "pressure": 0.21 } ],
  "settings": { "brush": "marker", "color": "#22b07a", "size": 18, "opacity": 1, "variation": 0, "seed": 123456,
                "v": 3, "dab": { "spacing": 0.1, "minSize": 0.22, "flow": 1, "shape": "round", "blend": "multiply" } },
  "layerId": "L0",
  "end": true,
  "userId": "bot:fern",
  "opId": 4812
}
```

`settings` rides on every op of the stroke; every stroke ends with `end: true`; `settings.seed` is always present
(the checkpoint builder refuses unseeded strokes, `server/checkpoints.js:226-228`). A 42-point op of this shape is
1,908 characters on the wire [ran].

### 4.3 REST

**`POST /api/bots/messy-room`** (public, no sign-in involved). Body `{ "userKey": "<device key>" }`.

| Status | Body | When |
|---|---|---|
| 200 | `{ "code": "K7M2QX", "solo": true }` | Room created **in memory only**: `audience: 'friends'`, `listed: false`, `title: 'Messy Bots'`, `botPrefs.gameRoom: true`, no owner. `solo` is true when accounts are configured (the room then carries a `soloKey`, 3.3). |
| 400 | `{ "error": "device_key_required" }` | Accounts configured and `sanitizeKey(userKey)` is shorter than 8 characters or starts with `pb_`. |
| 403 | `{ "error": "blocked" }` | The device key or the address is on the global block list (`blockFor`, `server.js:8836`). |
| 429 | `{ "error": "rate_limited" }` | More than 6 rooms in 10 minutes for this device key, or more than 30 in 10 minutes for this address. |
| 503 | `{ "error": "bots_off" }` | `ROOM_BOTS=off`, the admin pause is on, or the server is shutting down. |

`Cache-Control: no-store`. Room codes come from `genRoomCode()` (`server.js:10116`).

Handler steps, in order. The handler is synchronous: no token is read, so nothing is awaited.

1. Engine check (503).
2. `deviceKey = sanitizeKey(req.body?.userKey)` (`server.js:7410`). When accounts are configured it must be 8 or
   more characters and must not start with `pb_` (400). Without accounts the key is optional.
3. Block list with the keys the socket door uses for a guest (`dev:<deviceKey>` and `ip:<address>`,
   `server.js:4984-4988`) (403). An account block is enforced at the socket door as it is for every room.
4. Rate limits, the Wall's two-level pattern (`server.js:9838`): `rateOk('botroom:dev:' + deviceKey, 6, 600_000)`
   when there is a key, and `rateOk('botroom:ip:' + clientIp(req), 30, 600_000)` always (429). A classroom behind
   one address is thirty children with thirty device keys; a single per-address limit of 6 would refuse the
   seventh child.
5. `code = genRoomCode()`, `room = getRoom(code)`, `room.audience = 'friends'`, `room.listed = false`,
   `room.title = 'Messy Bots'`,
   `room.botPrefs = { doodle: false, gameRoom: true, soloKey: accountsConfigured ? soloKeyFor(code, deviceKey) : null }`.
6. Answer. **No `persistRoom` call and no `ownerProfileId`.** A room that is never joined must stay a phantom
   room (`isPhantomRoom` requires no owner and no file, `server.js:3011-3016`) so that the five-minute sweep
   reclaims it; otherwise every press of the button would leave a room behind for 12 hours (or 30 days for an
   owned one).

A signed-in visitor needs no special path: their device opens the door, the existing auto-claim makes them the
owner on join (`server.js:5117-5126`), and the join hook clears `soloKey`.

**`GET /api/admin/bots`** (admin, `x-admin-key`): 200

```json
{
  "settings": { "publicRoomBots": false, "botsPaused": false },
  "engine": { "enabled": true, "strained": false, "activeRooms": 2, "activeBots": 3, "opsLastMinute": 41,
              "rooms": [ { "code": "DOODLE", "audience": "kid_safe", "people": 1, "bots": ["Pip the bot", "Fern the bot"], "mode": "doodle" } ] }
}
```

`rooms` lists at most 40 entries (the active-room cap).

**`PUT /api/admin/bots`** (admin): body with either or both booleans, `{ "publicRoomBots": true }`.
200 returns the same shape as GET; 400 `{ "error": "invalid_request" }` for any other body; 401 `unauthorized`;
503 `{ "error": "persistence_failed" }` when the file cannot be written (memory is left unchanged).

### 4.4 Internal painting API (for the AI paint buddy and any later feature)

```js
/**
 * Queue strokes for one paint bot to draw at a human pace. Never throws.
 * The engine paints only on cells that were empty when the job started (strokes of ONE job may
 * cross each other; nothing that was on the page before the job is ever painted over), and it
 * closes its open stroke before any person's op that reaches the stroke being drawn is stored,
 * then carries on from the next point as a new stroke (5.4).
 * It does not judge what the strokes depict: that is the caller's job.
 *
 * @param {object} room            live room object, rooms.get(code)
 * @param {object} job
 * @param {'pip'|'fern'|'momo'|'zed'} job.botId
 * @param {string} [job.name]      visible label: one of the CALLER'S OWN fixed strings, never text a
 *                                 person typed and never model output. Must match
 *                                 /^[A-Za-z][A-Za-z ]{0,22}$/ or the job is refused (bad_name).
 *                                 " the bot" is appended unless the name already ends with the word
 *                                 "bot". Default "<Name> the bot".
 * @param {Array}  job.strokes     1..120 strokes, each
 *        { brush: 'marker'|'crayon'|'paint'|'pencil', color: '#rrggbb', size: 2..80,
 *          nodes?: [{ x, y, ox?, oy? }],       // 2..40 pen-path nodes in world px (samplePenPath input);
 *                                              // every x, y inside job.area, |ox| and |oy| <= 600
 *          points?: [{ x, y, pressure? }],     // or 2..2000 ready points in world px
 *          closed?: boolean, taper?: boolean }
 *        Exactly one of nodes or points per stroke. At most 1,200 nodes in the whole job.
 * @param {{x:number,y:number,w:number,h:number}} job.area   world px, inside the page, at least
 *        100 x 100; points outside it are dropped
 * @param {number} [job.speed]     world px per ms, clamped 0.6..2.4, default 1.3
 * @param {string} [job.requestedBy]  session id of the person who asked; the job is canceled if they leave
 * @param {(result: { jobId, status: 'done'|'canceled', painted, skipped, reason? }) => void} [job.onDone]
 *        `painted` and `skipped` count points. `status` uses the repo's canonical spelling
 *        (src/utils/cancellation.js). Called at most once, from a later tick, never from inside
 *        enqueueBotPainting, and inside a try/catch (a throwing callback cannot hurt the ticker).
 * @returns {{ ok: true, jobId: string, etaMs: number } | { ok: false, reason: string }}
 */
roomBots.enqueueBotPainting(room, job)

/** Cancel a queued or running job. The current stroke is closed with end:true. */
roomBots.cancelBotPainting(room, jobId, reason)

/**
 * The best empty rectangle for a drawing. Sizes in world px.
 * @param {{ minW, minH, maxW?, maxH?, near?: {x, y} }} want
 * @returns {{ ok: true, area: { x, y, w, h } }
 *          | { ok: false, reason: 'not_ready' | 'no_space' | 'room_kind' }}
 *          not_ready: the grid is still being built (this call starts the build; ask again after 2 s).
 */
roomBots.findFreeArea(room, want)
```

`reason` values for a refused job: `off`, `paused`, `no_people`, `room_kind` (the room fails `botBlockReason`),
`not_private` (jobs are accepted only in `friends` rooms), `busy` (a round is running or the room already has a
painter job), `bad_bot`, `bad_name`, `bad_strokes`, `bad_area`, `too_large`, `warm_fill` (see 7.3), `budget`,
`server_busy`, `not_ready` (the grid is still being built; retry after 2 s).

**Cost bounds.** The strokes may come from a model, so every number is checked before any work is done and the
work itself is spread out:

- Every number must be finite; brushes, colours and sizes are allow-listed as above; anything else is
  `bad_strokes`. No text, image, shape or stamp can be expressed at all.
- Nodes are turned into points **one stroke at a time, when that stroke is about to be drawn**, never all at
  enqueue time. `samplePenPath` flattens each segment in up to 1,500 steps (`src/utils/penPath.js:42-52`) [read],
  so the worst stroke costs 60,000 steps (about a millisecond) and the worst job never costs more than that in
  one tick.
- A job is refused `too_large` when its declared points plus 150 per node (an upper estimate at 7 px spacing)
  exceed 12,000. A stroke that samples to more than 2,000 points, or would take more than 6 s to draw, is split
  into consecutive strokes at that boundary, each closed with `end: true`.
- One painter job per room, 40 rooms active for bots site-wide, 12 open bot strokes site-wide (5.4).

**History.** Painter ops are ordinary private-room ops. They count against the room's cap like a person's ops and
are trimmed in the same first-in-first-out order; they are **never dropped ahead of older art** (only public
rooms shed bot ops first, and painter jobs are not accepted there; see "At the cap" in 5.4). A job is refused
`budget` when `room.history.length` plus the job's estimated ops would pass `historyCapFor(room) - 512`, or when
the room already holds 2,000 bot ops.

Doodle mode and the game are built on the same job runner, so this API is exercised from day one.

---

## 5. Server changes

### 5.1 `src/utils/botIdentity.js` (new, shared by server and client)

Plain ESM, no Node or browser globals (it is linted as browser code). It imports `'../data/bots.js'` **with the
extension** so Node resolves it (`Dockerfile:44-49` ships `src/data` and `src/utils`).

```js
export const BOT_ID_PREFIX = 'bot:';
export const GAME_BOT_SUFFIX = ':messy';
export function isBotId(id)            // typeof id === 'string' && id.startsWith('bot:')
export function isGameBotId(id)        // isBotId(id) && id.endsWith(':messy')
export function botUserId(charId, game = false)   // 'bot:pip' | 'bot:pip:messy'
export function botLabel(name)         // 'Pip' -> 'Pip the bot'; unchanged if it already ends with the word "bot"
export function botFromUserId(userId)  // { charId, name: 'Pip the bot', color: '#d93a22', game: boolean } | null
export function isReservedBotName(name)
```

`isReservedBotName(name)`: split the raw name into tokens at every non-letter **and at every lower-to-upper case
change** (`CoolBot` is `cool`, `bot`), after NFKD with combining marks and zero-width characters stripped, and
lower-case them. Separately build `squashed`: the whole name folded (`0@` to `o`, `1!|` to `i`, `3` to `e`,
`5$` to `s`, `7` to `t`) with everything that is not a letter removed. Reserved when any token, or `squashed`,
is one of `bot, bots, robot, robots, paintbot, paintbots, messybot, messybots, drawesome`; or `squashed` ends
with `thebot`; or `squashed` equals a character name followed by `bot` (`pipbot`). Expected results:
`Pip the bot`, `Paint Bot`, `b o t`, `B0T`, `R0b0t`, `Bot3000`, `CoolBot`, `Robot Rita`, `Drawesome Team`,
`Fernbot` are reserved; `Abbot`, `Talbot`, `Botany`, `Robin`, `Fern`, `Pip`, `Botticelli` are not.

### 5.2 `server/botCanvas.js` (new, pure): the occupancy grid

A `Uint8Array` of 160 x 100 cells, 25 world px each, over the 4000 x 2500 page.

```js
export const CELL = 25, GRID_W = 160, GRID_H = 100;
export const FREE = 0, PAINT = 1, MESS = 2, FIRST_SLOT = 3;   // 3..255: cells reserved by a running job

export function createGrid()                         // { cells: Uint8Array(16000), blind: false, open: Map }
export function dabExtentOf(dab)                     // port of dabExtent(normalizeInlineDab(dab)), see below
export function paintRadius(settings)                // world px, see below
export function opBounds(op, settings)               // { x0, y0, x1, y1 } of everything markOp would touch, or null
export function markOp(grid, op, value = PAINT)      // fold one op into the grid, by kind
export function markRect(grid, rect, value)
export function reserveBox(grid, box, slot)          // every FREE cell in the box becomes `slot`
export function releaseSlot(grid, slot)              // every cell === slot becomes FREE
export function discIsOwn(grid, x, y, r, slot)       // every cell under the disc is `slot`
export function discIsMessOrFree(grid, x, y, r)      // for bot erasers
export function freeWindows(grid, cw, ch, within)    // top-left cell indexes of fully FREE cw x ch windows
export function createGridBuilder()                  // { lastOpId: 0, done: false }
export function advanceBuilder(builder, grid, history, budgetMs)   // true when the grid is complete
export function createSpots()                        // mess sample points: add(points, spacing) / eraseAlong(points, r, by) / total / left
```

**The grid only ever fills up.** This is the rule that makes the guarantee easy to prove:

- `markOp(..., PAINT)` sets every cell it touches to `PAINT`, whatever the cell held.
- `MESS` and slot values are only ever written onto cells that are `FREE` or already hold that same slot.
- Nothing turns a cell back to `FREE` except `releaseSlot` (the unused part of a bot's own reservation) and
  throwing the whole grid away when `room.historyGen` changes (`server.js:1314-1324`) [read].
- **Erasers never free cells in v1**, people's or bots'. The reason is the buffered commit order: a brush stroke
  lands on every client's layer only when its `end` op arrives, while an eraser cuts the layer as each op arrives
  (stroke-wire map, section 3 and 4.1). So "paint A, eraser over A" in op order can still end with A's paint on
  the canvas when A's stroke was open across the eraser. Freeing cells correctly would need per-stroke
  bookkeeping; not freeing is always safe. The cost is listed in 7.4: space that was drawn on and rubbed out
  stays off limits to bots until the canvas is cleared.

Because marking is idempotent and never undone, **the order in which ops are folded does not matter**, and
folding an op twice is harmless. The builder and the live path rely on this.

**`paintRadius(settings)`**: how far from a point this stroke can put a pixel on any client, in world px. It has
to cover three renderers, because the same op is drawn by the dab renderer on most clients and by the legacy
segment renderer on a client that already has four strokes open (`src/App.jsx:8456-8463`) [read]:

```js
const size = clamp(Number(settings.size) || 24, 1, 160);
const vary = Math.min(1, Math.abs(Number(settings.variation) || 0));
const base = Math.min(160, size * (1 + vary));                     // the legacy renderer's jittered size
// Legacy segment renderer, per brush id (src/utils/brushes.js:1083-1215): half the widest line,
// plus fleck throw (crayon), dot scatter (spray) or shadow blur (glow). Rounded up.
const LEGACY_REACH = { glow: 1.45, crayon: 1.05, spray: 0.72, paint: 0.67, pencil: 0.54 };   // default 0.67
const legacyR = (LEGACY_REACH[settings.brush] ?? 0.67) * base;
const dabR = settings.v >= 3 && isPlainObject(settings.dab) ? (dabExtentOf(settings.dab) / 2) * size
           : settings.v >= 2 ? 1.5 * size                           // catalog dabs: widest is glow, 2.7 x size across
           : 0;
const smearR = settings.brush === 'smudge' || settings.brush === 'goo' ? 1.5 * size : 0;
return Math.min(906, Math.max(legacyR, dabR, smearR)) + 12;         // 906 = 640 * sqrt(2), the stroke buffer's hard edge
```

- `dabExtentOf(dab)` is a line-for-line port of `dabExtent` (`src/utils/brushes.js:647-709`) applied to the same
  clamps `normalizeInlineDab` applies to the eleven fields it reads (`shape`, `stretch`, `aspect`,
  `aspectJitter`, `sizeJitter`, `bloom`, `tilt`, `diffuse`, `pool`, `scatter`, `roundness`;
  `src/utils/brushes.js:497-575`) [read]. `brushes.js` cannot be imported by the server (extensionless imports),
  so the port lives here and a unit test pins it to the original (10.1). It returns the dab's widest reach as a
  multiple of `size` **across**, so the radius is half of it.
- Why this and not a rule of thumb: the shipped dabs are much wider than a marker. Measured with the real
  `dabExtent` [ran]: marker 1.00, pencil 1.46, crayon 1.70, paint 1.90, gouache 1.54, glow 2.40, watercolor 2.50,
  knife 2.50, watercolor-wet 2.69, acrylic 2.75, **oil 3.53**. A flat "0.75 x size" (the first draft of this
  spec) would let a bot draw inside the fringe of an oil, acrylic or paint stroke. A hand-made inline dab can
  reach 18 x size across; the client's stroke buffer cuts everything off 640 px from the points
  (`MAX_PAD`, `src/utils/brushes.js:725-729`), which is where the 906 comes from.
- A `draw` op **without `settings`** is a continuation in the old settings-once protocol (imported stamp tips
  still use it, `src/App.jsx:3794-3808`). `grid.open` remembers the last `settings` seen per
  `userId + ':' + strokeId` (dropped at that stroke's `end` op, capped at 64 entries); a continuation uses them.
  If none are known the op is marked with the maximum radius (918).

Marking rules (all conservative; a cell is marked when its square touches the shape; anything outside the page
is ignored):

| Op | What is marked |
|---|---|
| `draw`, any brush except the eraser | A disc of `paintRadius` at each point and along each segment (stamp every `max(12, 0.5 r)` px). When `settings.symmetry` has more than one copy, every copy is marked using `transformPointsBySymmetry` from `src/utils/symmetry.js` (imports cleanly in Node [ran]); the server lets any client send `settings.symmetry` in any room (`server.js:5437-5442`) [read], so this is not limited to symmetry rooms. |
| `draw`, eraser | Nothing (see above). |
| `shape` | The bounding box of `start`/`end`, grown by `max(1, opts.size) / 2 + 20` (the client draws the outline with `lineWidth = max(1, size)`, unclamped, `src/utils/shapes.js:12`) [read]. A non-finite size or coordinate sets `blind`. |
| `image` | The rectangle from `min(x, x + w)` to `max(x, x + w)` and the same in y (a negative size flips the picture), grown by 20. |
| `text` | With `fs = max(8, opts.fontSize)` and `lines = text.split('\n')` (`src/utils/shapes.js:48-66`) [read]: from `point.x - fs` to `point.x + fs * (1.25 * longestLine + 2)`, and from `point.y - fs` to `point.y + fs * (1.2 * lines.length + 1)`. A non-finite number, or a text longer than 2,000 characters, sets `blind`. |
| any other kind, or non-finite geometry | `grid.blind = true`. A blind grid means "no free space": bots do not paint in that room until its history changes. |

The grid is built from `room.history` (hidden ops included: they may be restored). Ops authored by
`bot:*:messy` with a non-eraser brush mark `MESS` (onto `FREE` cells only); every other op marks `PAINT`.

**Lifecycle.** Built lazily the first time a bot needs it. `advanceBuilder` folds ops from the front of
`room.history` until its time budget is spent; the engine gives all rooms together **4 ms of building per tick**
(5.4), so a restart or the admin switch cannot stall the event loop however many rooms wake at once. While a
grid is being built, live ops are folded into it as they arrive, exactly as after it is complete (double folding
is harmless). The builder remembers the last `opId` it folded and re-locates it with a binary search at the
start of each slice (as `opIndexOf` does, `server.js:2731-2741`): a front trim between slices shifts every index,
and continuing from a remembered index would skip ops. If that op is gone it starts again from index 0. The
grid is thrown away whenever `room.historyGen` changes. Measured cost of the first draft's marking loop: 5
microseconds per op, 10 ms for 2,000 ops, 58 ms for 12,000 ops; a free-window search is under 0.5 ms [ran]. The
wider radii above mark more cells per stamp; re-measure in step 2 of the work breakdown and keep one
`markOp` under 50 microseconds for a 42-point op.

### 5.3 `server/botDoodles.js` (new, pure): shapes, pacing, brushes

```js
export const BOT_DABS = {            // equal to getAuthoringDab(brush).dab after normalizeInlineDab [ran]
  marker: { spacing: 0.1, minSize: 0.22, flow: 1, shape: 'round', blend: 'multiply' },
  crayon: { spacing: 0.14, minSize: 0.25, flow: 0.85, shape: 'wax', scatter: 0.08, rotJitter: 0.25, aspect: 1.05, aspectJitter: 0.25, grain: 0.22 },
  paint:  { spacing: 0.12, minSize: 0.2, flow: 0.9, shape: 'softOval', aspect: 1.6, rotJitter: 0.3, mixModel: 'km', mix: 0.15, pickup: 0.3, drag: 0.15 },
  pencil: { spacing: 0.16, minSize: 0.12, flow: 0.72, shape: 'graphite', scatter: 0.05, aspect: 1.15, grain: 0.14, blend: 'multiply' },
};
export const MESS_INKS = ['#7ed957', '#8f5bf0', '#6b7c93'];     // slime green, purple, blue-grey
export function seeded(seed)                           // the mulberry32 used by JamPoster.jsx:34-42
export const DOODLES                                   // name -> (rnd) => [{ nodes, closed, taper, ink }]
export const MESSES                                    // name -> (rnd) => [{ nodes, closed: false, taper: false }]
export function placeStrokes(strokes, box, { spacing, rot })   // unit box -> world px points via samplePenPath
export function wanderLine(rnd, isFree, box)           // a meandering line through free space
export function timeStroke(points, speed)              // adds t (ms) to each point, returns { points, durationMs, length }
export function brushSettings(brush, color, size, seed)        // full settings object, v:3 + dab (eraser: no v, no dab)
export function isSkinLikeHex(hex)                     // the fallback detector's per-pixel rule
export function strokeArea(points, size)               // px^2, for the warm-fill cap
```

**Stroke shaping.** Every stroke is a list of pen nodes `{ x, y, ox, oy }` in a unit box, mapped into its world box
(with a small random rotation and 2% node jitter) and sampled by `samplePenPath(nodes, { closed, taper, spacing })`
from `src/utils/penPath.js:71-98`, which already returns quarter-pixel points with two-decimal pressure and a taper
from 0.12 to 0.85 [read][ran]. Spacing is 7 px for doodles and 9 px for mess.

**Pacing** (`timeStroke`). Speed along the stroke is `base * ease * curve`: `ease` rises from 0.45 to 1 over the
first and last `min(25% of the length, 140 px)`; `curve = 1 / (1 + 2.2 * turnAngle)` slows the pen in tight bends.
Base speeds in world px per ms: doodle 1.3, mess 1.9, helper eraser 1.1, sweep 2.4, pen-up travel 2.6.

**Doodle templates.** Ship at least twelve from: star (ten-point outline, not a self-crossing pentagram), heart,
smiley, sun, spiral, cloud, squiggle, flower, fish, house, balloon, cat face, rainbow (three nested arcs), snail,
lightning bolt, plus the procedural `wanderLine`. Rules, enforced by a unit test:

- Line work only. No fills, no back-and-forth hatching, no left-to-right-and-back scanning. Measured: the line's
  own area (length times brush width) is at most 45% of the doodle's bounding box.
- Strokes of one doodle never touch each other, **endpoints included**: at the smallest box (220 px) and the
  largest brush (22), no point of one stroke lies within 1.6 brush widths of any point of another stroke. A shape
  that needs a joint (a house, a kite) is drawn as one continuous stroke or with a visible gap. The run-time grid
  cannot enforce this, because the strokes of one job share the job's reservation (5.4), so the unit test is the
  guard.
- A doodle stroke never crosses itself; a closed outline may meet its own start point.
- Every point stays inside the unit box.

Doodle brush: marker (70%) size 14 to 20, or crayon (30%) size 16 to 22, opacity 1, in the bot's own
`inks[0]` or `inks[1]`.

**Mess templates.** `coil` (loops along a wavy axis), `tangle` (smooth random loops inside a blob), `swirl` (a
wobbly spiral), `splat` (a spiky star-burst outline). One stroke each; a mess stroke may cross itself (that is
what a scribble is). Marker size 26 to 32 or crayon 28 to 34, colour from `MESS_INKS`, never a bot's own inks.
Measured for a 520 x 380 box: about 3,500 px of line, 2.3 to 2.5 s to draw, 10 or 11 ops [ran]. The round uses
boxes of at most 480 x 360 (5.5), so a little less of each.

### 5.4 `server/roomBots.js` (new): the engine

Module-level pure exports (safe during `server.js` module evaluation, where `getRoom` already runs at
`server.js:2713`):

```js
export function normalizeBotPrefs(value)       // { doodle: bool, gameRoom: bool, soloKey: 32-hex string | null }
export function botOpsIn(room)                 // count of bot ops in room.history (recounted when historyGen moved)
export function peopleOpCount(room)            // room.history.length - botOpsIn(room), never below 0
export function noteTrimmedOps(room, removed)  // front trim removed these ops: keep room.botOps exact
export function dropCrashedRoundOps(history)   // same array when there is nothing to drop, else a filtered copy
export function splitBotOps(room, opIds)       // { people: number[], bots: number[] } in one pass over history
export function soloGuestDoor(room, deviceKey) // null (not a solo room, or it has an owner) | 'open' | 'closed'
export function soloKeyFor(roomCode, deviceKey) // sha256('solo-room:' + roomCode + ':' + deviceKey), 32 hex chars
export function botBlockReason(room, deps)     // null when bots may run, else a reason
export function createRoomBots(deps)           // the engine (below)
```

`dropCrashedRoundOps(history)` is the crash repair for a round that never reached `finishRound` (5.5). A
`bot:*:messy` op can only be in a stored history when the process died mid-round, so: if there is none, return
the same array. Otherwise let `first` be the `opId` of the first such op and drop (a) every op authored by a
game bot and (b) every person's `draw` op with `settings.brush === 'eraser'` and `opId > first`, unless its
stroke (`userId + ':' + strokeId`) already had an op before `first` (a rub that began before the round). It runs
on the hydrated history `loadRoom` returns, so continuation ops already carry their settings
(`server.js:2393-2406`) [read].

**The one predicate**, re-evaluated on every tick for every active room and before every action:

```js
export function botBlockReason(room, { isFeatured, isFlagRoom, inkEnforcedFor }) {
  if (!room) return 'room_kind';
  const priv = room.audience === 'friends';
  if (!priv && !(room.audience === 'kid_safe' && isFeatured(room.code))) return 'room_kind';
  if (room.locked) return 'locked';
  if (room.sheetId) return 'room_kind';                         // coloring sheet, photo, AI sheet, flag
  if (room.sketchbook || room.storybook?.enabled) return 'room_kind';
  if (room.animationEnabled || room.frames.length !== 1) return 'room_kind';
  const layers = room.frames[0].layers || [];
  if (layers.length !== 1 || layers[0].locked || layers[0].visible === false) return 'room_kind';
  if (room.gameEnabled || room.phoneEnabled) return 'room_kind';
  if (room.inkOnly || room.inktober === true || inkEnforcedFor(room)) return 'room_kind';
  if (room.fingerPaint || room.orchestraEnabled || room.quests || room.productionId) return 'room_kind';
  if (room.symmetry && room.symmetry.mode !== 'none') return 'room_kind';
  if (room.code === 'DAILY' || isFlagRoom(room.code)) return 'room_kind';
  return null;
}
```

With the current `FEATURED_ROOMS` (`server.js:1848-1890`) the public rooms that pass are MAIN, DOODLE, SPOOKY,
SPACE, OCEAN, PETS, RAINBOW, CASTLE, MEMEWALL, VIBES, OCCORNER and GRAFFITI [read: each of the other nine is
excluded by a flag above]. Artist studios are excluded by the audience test. Two softer conditions pause
doodling without sending the bots away: a member wipe countdown (`room.wipeReq`, no point adding paint that is
about to be wiped) and a moderation quiet period.

**Factory.**

```js
roomBots = createRoomBots({
  rooms,
  enabled: process.env.ROOM_BOTS !== 'off',
  env: process.env.NODE_ENV === 'test' ? process.env : {},   // test knobs only under NODE_ENV=test (section 9)
  settings: () => siteSettings.get(),            // { publicRoomBots, botsPaused }
  appendRoomOp, broadcast, catchup,
  visibleHistory, historyCapFor, recountFrameOps, invalidateRoomSnapshot, persistRoom,
  isHost, inkEnforcedFor, isFlagRoom, wipePersonKey,
  isFeatured: (code) => FEATURED_CODES.has(code),
  isShuttingDown: () => shuttingDown,
  // Optional, for tests: now = () => Date.now(), random = Math.random, autoStart = true.
});
```

`now`, `random` and `autoStart` exist so the engine can be unit-tested in process with fake dependencies and a
fake clock: with `autoStart: false` no interval is created and the test calls `roomBots.tick(now)` itself. The
interval simply calls `tick(now())`. The factory is created even when `enabled` is false: the hooks that keep
counts honest (`shedForCap`, `onLeave`, `dropRoom`) must keep working for bot ops already in a room.

**Engine API** (every hook is O(1) and returns at once when the room has no `botRun` and nothing to announce):

| Method | Called from | Does |
|---|---|---|
| `onJoin(room, user)` | join path | Clears `soloKey` when the room now has an owner; sends `bots_state` and `messy_state` to the joiner; wakes doodle mode. |
| `onWatcherJoin(ws, room)` | modwatch join | Sends `bots_state` and `messy_state` to the moderator socket. |
| `onLeave(room, user)` | close handler | Cancels jobs requested by that user; when `room.users.size === 0`, every bot stops immediately, a round ends (`stopped`, `empty`, no resync), `botRun` is dropped. |
| `onPeopleOp(room, user, op)` | op path, **immediately before the op is stored** | See "People's ops" below: closes a bot stroke the op would touch, folds the op into the grid, records where people are painting, scores eraser ops in a round, ends a round that would overflow the room. |
| `onMessage(room, user, data)` | `case 'bots'` | 4.1. |
| `shedForCap(room)` | top of `trimHistoryFront` | **Public (`kid_safe`) rooms only.** If the room holds bot ops: bots leave, then **every** bot op is removed from `room.history` in one filter, `recountFrameOps`, drop a snapshot. No broadcast. After this the ordinary front trim runs on what is left. Returns at once in every other room and when `botOpsIn(room) === 0`. |
| `noteModerated(room, opIds)` | `moderateHideOps`, `moderateRemoveOps` | If any id is a bot op: `rest(room, 'moderated')`. |
| `rest(room, reason, ms = 600_000)` | flag auto-hide, above | Bots leave now and stay away from this room for `ms`; a running round stops (`stopped`, `changed`). |
| `sendHome(room, byName)` | `home` action, `moderateKick` with a bot id | Bots leave now; private room: `botPrefs.doodle = false` and persist; public room: quiet for 30 min; a round stops (`stopped`, `host`). Returns true. |
| `isBot(id)`, `hasBotPaint(room)`, `roundActive(room)` | various | Cheap tests. `hasBotPaint` is `botOpsIn(room) > 0`. |
| `dropRoom(room)` | `closeRoom` | Forget the room. |
| `stopAll()` | shutdown | Clear the ticker; end every round with the removal step (no resync: sockets are closing); empty every `room.bots`. Idempotent. |
| `onSettings(settings)` | admin switch change | Pause: every bot leaves and every round stops (`stopped`, `paused`), immediately. Public switch off: public bots leave. Public switch on: wake featured rooms that have people. |
| `adminStatus()` | `GET /api/admin/bots` | The `engine` object in 4.3. |
| `enqueueBotPainting`, `cancelBotPainting`, `findFreeArea` | other features | 4.4. |
| `registerRoutes(app, deps)` | once | The three REST routes in 4.3. |
| `tick(now)` | the interval, and tests | One engine step. |

**The ticker.** One `setInterval(tick, 100)` with `.unref()`, created by the factory when `enabled`. `tick` returns
at once when no room is active, when `isShuttingDown()`, or when paused (the pause itself already sent every bot
home through `onSettings`). It carries one grid-building budget of **4 ms for all rooms together** and starts
from a different room each tick so the budget is shared. For each active room, inside its own `try/catch`:

1. `room.users.size === 0` or the room object is no longer `rooms.get(room.code)`: stop and drop.
2. `botBlockReason(room)` is not null: the bots leave at once (see "Leaving"), a round stops (`stopped`, `changed`).
3. Grid: if `room.historyGen` moved, cancel running paint jobs and start a new grid and builder; advance the
   builder with whatever is left of the shared budget.
4. Advance running strokes (below).
5. Round step (5.5) if a round exists.
6. Doodle step if doodle applies to this room and no round is running.
7. Broadcast `bots_state` if its JSON changed since the last broadcast; drop `botRun` when nothing is left to do.

**Committing a batch of points.** A stroke holds its timed points. On a tick, the points whose time has come are
emitted as one op when at least 240 ms passed since the stroke's last op, or when the stroke is finished:

```js
function commitBotOp(room, bot, raw) {
  // 64 ops of headroom are kept for closing ops, so an open stroke can always be closed and stored.
  if (!raw.end && room.history.length >= historyCapFor(room) - 64) return null;
  const op = { ...raw, layerId: room.frames[0].layers[0].id, userId: bot.id,
               opId: (room.opSeq = (room.opSeq || 0) + 1) };
  appendRoomOp(room.code, room, op, room.frames[0].id, null);                  // null: nobody is excluded
  if (room.botOpsGen === room.historyGen) room.botOps += 1;
  return op;
}
```

Before a batch is committed, each point is tested with `discIsOwn(grid, x, y, r, job.slot)`, with `r` the
`paintRadius` of the bot's own settings (eraser jobs: `discIsMessOrFree` with the eraser's widest radius,
`0.6 * size`). The batch is cut before the first point that fails and the stroke is closed there with `end: true`
(an op with `points: []` and `end: true` when nothing new can be sent; if no op was sent yet the stroke is simply
dropped). After the commit the engine broadcasts a `cursor` for the bot at the last point with `drawing: true`
and records the time in the room's rate window. Every op of a stroke carries `settings`, and **every stroke
that sent an op is closed by a stored `end` op**, whatever stops it.

No analytics, no `featuredContributors`, no `room.lastActivity`, no `presence.mark`, no `notePeak`: the bot path
calls none of them. `analyticsRecordDraw` stays on the people path only (`server.js:5532`).

Stroke ids: `bot-<Date.now().toString(36)>-<process-wide counter in base 36>`. Unique across rooms and authors,
which matters because every client keys open strokes by `strokeId` alone (`src/App.jsx:8290`) [read]. Never contains
`:sym`.

**People's ops: `onPeopleOp(room, user, op)`.** It is called from the socket path after the op is validated and
stamped and **before `appendRoomOp` stores and relays it** (5.7, H15). Returns at once when the room has no
`botRun`. Otherwise, in this order:

1. **Yield first.** If `opBounds(op)` intersects a running paint job's reach (a doodle's box grown by 150 px; a
   mess scribble's box grown by 60 px; for a painter job the bounding box of the stroke being drawn, grown by
   60 px), that job's open stroke is closed **now**: its `end` op goes through `commitBotOp` and is therefore
   stored and relayed *before* the person's op. A doodle job is then abandoned. A mess scribble ends where it
   is. A painter job resumes the same stroke from its next point as a new stroke with a new id (at most eight
   such splits per stroke; after that the rest of that stroke is skipped), so a child drawing beside the
   buddy's picture does not cut holes in it.
   Why the order matters: a brush stroke only lands on a client's layer when its `end` op arrives. If the bot's
   stroke were still open when the person's op was applied, the bot's paint would land *on top of* the person's
   on every screen, and a player's eraser would cut nothing because the scribble under it was not on the layer
   yet. Closing first makes "people always paint over bots, never the other way round" and "what you rub is
   what is counted" true by construction.
2. Fold the op into the grid (`markOp`, `PAINT`): a reserved cell it touches stops being the bot's.
3. Remember the op's last point and the time (the last 64 ops, used for the "painting right now" margin).
4. In a round: score an eraser op, remember its op id for removal, and end the round with `stopped`, `full`
   when `room.history.length >= historyCapFor(room) - 256` (5.5).

**Open strokes.** At most one buffered bot stroke is open per room in doodle mode (bots take turns), two in a round
(the two messy bots; erasers are not buffered), and twelve across the site. Clients buffer only four remote strokes
(`src/App.jsx:223`); this leaves people's strokes their slots. A stroke is planned to last at most 6 s with at most
400 ms between ops, far inside the 8 s idle sweep (`src/App.jsx:226`). If the event loop stalls and a stroke has
not been able to send for 3 s, it is closed with `end: true` on the next tick instead of being resumed.

**Leaving.** Whenever a bot stops for any reason (send home, toggle off, room changed, pause, last person left,
moderation rest), a stroke it has open is closed first with one last **stored** op carrying `points: []` and
`end: true`, so every client commits its buffer and the checkpoint scan never sees an open bot stroke
(`server/checkpoints.js:292-298`). Then `cursor_leave` is broadcast, the roster entry is removed and `bots_state`
is sent.

**History reassigned.** When `room.historyGen` changes, running paint jobs are cancelled (their reservations lived
in the old grid) and the grid is rebuilt before any bot paints again. An open stroke is still closed: its closing
op is stored when the stroke's earlier ops are still in the history (looked up with `opIndexOf`,
`server.js:2731-2741`) and only relayed when a clear took them, so a cleared room never holds a stray bot op and
`hasBotPaint` stays truthful.

**Cursors.** While a bot's pen is up between strokes it sends a `cursor` (`drawing: false`) at most 8 times a
second along an eased straight line to the next start. After a doodle it sends a heartbeat every 3 s for 9 s,
then `cursor_leave`; the pill reappears when it next draws. Clients drop a cursor after 4 s of silence
(`src/App.jsx:10547`).

**Jobs and reservations.** Everything a bot draws is a job: `{ id, kind: 'doodle'|'mess'|'erase'|'painter', bot,
slot, box, strokes, requestedBy, onDone }`. Starting a paint job reserves its box **grown by the job's largest
`paintRadius`, rounded up to whole cells** (`reserveBox`: every `FREE` cell in it becomes the job's slot value),
so a point at the very edge of the box still has its whole brush disc on the job's own cells. For a doodle or a
scribble that is the two-cell ring their placement already requires to be empty (a size-22 crayon doodle
reaches 35 px, a size-34 crayon scribble 48 px). A person's op that lands on a reserved cell turns it into `PAINT` (the
ordinary `markOp`), which is exactly what makes the next `discIsOwn` test fail there. When the job ends, the cells
under its committed ops are re-marked `PAINT` (or `MESS` for a mess job) and the rest of the slot is released.
Strokes of one job see the job's own earlier strokes as "own" cells; that is what lets a painter job layer its
strokes and a scribble loop over itself. Doodle templates are therefore forbidden from touching themselves by a
unit test (5.3), not by the grid.

**Doodle step.** A room's doodle bots are chosen from `BOTS` in an order seeded by the room code.

| | Private room (`botPrefs.doodle`) | Featured public room (admin switch on) |
|---|---|---|
| Bots present | 3 with one person, 2 with two, 1 with three or more | 2 with one or two people, 1 with three to five, none with six or more |
| Gap between a bot's doodles | 35 to 80 s | 45 to 100 s |
| First doodle after a person arrives or the toggle goes on | 5 to 10 s | 8 to 15 s |
| Bot ops allowed in the room's history | 1,200 | 400 |
| Bot ops per minute | 90 | 45 |
| Stops adding when `room.history.length` reaches | 60% of the cap (12,000 of 20,000) | 50% of the cap (6,000 of 12,000) |

When a bot's time comes and the budgets allow, it plans one doodle:

1. Pick a template and a box size (220 to 420 px square; the wander line uses 600 x 350).
2. `freeWindows(grid, cw + 4, ch + 4)`: the box plus a two-cell (50 px) empty ring on every side.
3. Drop windows within 320 px of any point a person painted in the last 12 s.
4. Score the rest: prefer a centre 150 to 600 px from the nearest paint, and inside the default start view
   (x 950 to 3050, y 590 to 1910, the region `startView` shows, `src/App.jsx:2040-2051`); in an empty room prefer the
   centre. Pick at random among the best fifth. No window: the bot rests and tries again after its next gap
   (`bots_state.resting` when no bot can place anything).
5. Reserve the window (box and ring), build and time the strokes, run them one at a time with 250 to 700 ms
   pen-up pauses.
6. A person's op that reaches into the box grown by 150 px closes the current stroke at once and abandons the
   rest of the doodle ("People's ops" above).

Keeping doodles near existing art also keeps spectator previews from zooming out to far corners
(`src/components/LiveRoomCanvas.jsx:33-70`).

**At the cap.** Two different rules, on purpose:

- *Public rooms*: `shedForCap`. The first time a person's op would push the room past its cap, every bot op is
  removed from history in one filter, before any person's op is trimmed. This is what makes "bot ops never push
  people's art out of a public room" exact rather than approximate. It is one `historyGen` bump (a base rewrite
  and a join-cache rebuild, `server.js:1674-1686`), once, because doodling already stopped at 50% and does not
  resume until the room is cleared or wiped. Present clients keep the pixels, exactly as they do for the existing
  front trim.
- *Private rooms*: bot ops are ordinary ops in the first-in-first-out trim. The host asked for them, the doodle
  budget is 6% of the cap, and a painting the AI buddy made for someone must not disappear ahead of older art.
  `noteTrimmedOps` keeps the bot-op count exact when a trimmed op was a bot's. A round can never cause a trim:
  it only starts at 4,000 visible ops and ends itself 256 ops before the cap (5.5).

**Load shedding.** The ticker measures its own lateness (an exponential average of `now - expectedAt`). Above 60 ms
for 2 s the engine is `strained`: no new doodles, no new rounds (`server_busy`), running rounds continue. It clears
after 10 s under 20 ms. Hard caps: 40 active rooms, 12 open strokes site-wide, 4 ms of grid building per tick.

### 5.5 `server/messyBots.js` (new): the round

`createMessyBots(engine)` is created inside `createRoomBots` and driven by the same tick. State on `room.messy`:

```js
{
  roundId, phase, phaseEndsAt, totalMs, startedBy, startedAt, endedAt,
  gen,                 // room.historyGen when the round began
  area,                // { x, y, w, h } or null
  scribbles: [],       // { box, botId, color, size, path, spotFrom, spotTo, closed }
  spots,               // botCanvas.createSpots()
  players: new Map(),  // key -> { name, color, count, userId }
  helper: { botId, count },
  eraserOpIds: new Set(), preOpen: new Set(),
  botOps: 0, result: null, dirty: false, lastTickAt: 0,
}
```

Three characters are picked per round (seeded by `roundId`): two with role `messy`, one with role `helper`. Their
ids carry the `:messy` suffix. Doodle bots step aside for the whole round (their roster entries are replaced).

**Phases.**

1. **`countdown`** (4,000 ms). Doodle bots close their current stroke and step aside; a painter job in the room
   makes `messy_start` answer `busy` instead. The grid is built if it is not ready. As soon as it is, the play
   area is chosen: the fully free **square** window closest to the page centre, trying 1600, then 1400, 1200 and
   1000 px. At the end of the countdown, no area means `done` with `stopped`, `no_room`.
   Why a square and not a wide rectangle: every player's screen has to fit the whole area, and the primary
   screen is a phone held upright. A 1600 px square fitted into a 375 px wide canvas (6.3, C3) is drawn at 0.20
   screen px per world px, so a scribble is 75 to 95 px across, its line 6 px thick and the size-120 eraser
   24 px wide. The first draft's 2400 x 1500 area gave 70 px scribbles with 4 px lines and a 15 px eraser on the
   same phone.
2. **`playing`** (60,000 ms). At entry: `gen = room.historyGen`; `preOpen` = the stroke keys
   (`userId + ':' + strokeId`) in the last 300 ops that have no `end` op yet.
   - *Mess.* Each messy bot draws a scribble (one stroke), pauses 1.2 to 2.0 s, and repeats, the second bot
     starting 1.6 s after the first. A scribble's box is 380 to 480 px by 280 to 360 px, placed on a free window
     inside the area with a two-cell ring (a size-34 crayon reaches 48 px, 5.2), at least 200 px from where a
     person erased in the last 2 s when possible. Mess stops being added after 62% of the round, after 10
     scribbles (one that was cut short before a third of its length does not count; at most 24 are started in
     all), when the area has no free window, or at 400 mess ops. When a mess op is committed its points are
     sampled every 30 px into `spots` (about 100 per scribble); when the scribble ends its cells become `MESS`.
   - *A scribble a player reaches is finished first.* A person's op that reaches into the scribble's box closes
     the bot's stroke before the op is stored ("People's ops" in 5.4), so the scribble is on everybody's layer
     before the eraser touches it and every spot the server counts is paint the players can actually rub out.
     The bot rests and starts its next scribble somewhere else. Shooing a bot away is part of the game.
   - *Scoring.* In `onPeopleOp`, an op with `kind === 'draw'` and `settings.brush === 'eraser'` is walked along its
     points (stepping at most half the radius) and every uncleaned spot within `0.45 * size + 4` px is cleaned and
     credited to the sender. The sender's key is `pb_<profileId>`, else `dk:<deviceKey>`, else `u:<session id>`
     (`wipePersonKey`, `server.js:3269-3273`), so a reconnect keeps the count. The op id is added to
     `eraserOpIds` unless its stroke key is in `preOpen`. Measured cost: 37 microseconds for a 40-point op against
     1,800 spots [ran].
   - *Helper.* Starts 6 s in. Its share of all spots created so far is 45% with one person in the room, 30% with
     two, 18% with three, 10% with four, 0% with five or more (people are counted by `wipePersonKey`, so two tabs
     are one person). While it is under its share it picks the **finished** scribble with the most spots left that
     nobody erased near in the last 4 s, and traces that scribble's own path with an eraser of size
     `max(70, 2.4 * messSize)` (at most 82), then rests 2 s. It never touches a cell that is `PAINT`. Its count
     is shown as a score row with `bot: true`.
   - *Early end.* When no mess will be added any more and no spot is left.
   - *Full room.* When `room.history.length >= historyCapFor(room) - 256` the round ends at once with `stopped`,
     `full` (checked on every tick and in `onPeopleOp`, so before the op that would trigger a trim). A round
     therefore never makes the room trim anybody's art.
   - `messy_tick` at most every 500 ms when `dirty`.
3. **`sweeping`** (at most 3,000 ms). At entry any scribble still being drawn is closed. `result` is computed from
   the spots at the moment `playing` ended: `cleanedPct = round(100 * (1 - left / total))`; `win` at 10% or less
   left, `close` at 35% or less, else `loss`; `drops` 3, 2, 1. All three bots then rub out what is left by
   **tracing each remaining scribble's own path** (most spots left first) at sweep speed: curved, eased eraser
   strokes like the helper's, never a raster or zigzag pass over the area. People's eraser ops are still recorded
   for removal but no longer scored. The phase ends early when nothing is left.
4. **`done`**. `finishRound(room)` below, then `messy_state` with `result` (which carries `reload: true` when
   anything was removed). The state is kept for 20 s for late joiners, then `messy_state: null`.

**`finishRound(room)`: the one-off removal.**

```js
function finishRound(room, { resync = true } = {}) {
  const m = room.messy;
  const drop = (op) => isGameBotId(op.userId) || m.eraserOpIds.has(op.opId);
  // An undo-clear must never bring the mess back (wipeMural keeps the pre-clear history, server.js:7933).
  if (Array.isArray(room.lastCleared) && room.lastCleared.some(drop)) {
    room.lastCleared = room.lastCleared.filter((op) => !drop(op));
  }
  const kept = room.history.filter((op) => !drop(op));
  if (kept.length === room.history.length) return false;         // nothing of the round is in history: no reload
  let hiddenChanged = false;
  for (const op of room.history) if (drop(op) && room.hiddenOpIds.delete(op.opId)) hiddenChanged = true;
  room.history = kept;                                           // one reassign: historyGen += 1
  if (hiddenChanged) room.hiddenGen = (room.hiddenGen || 0) + 1;
  recountFrameOps(room);
  invalidateRoomSnapshot(room);
  persistRoom(room.code);
  if (resync) {
    if (room.animationEnabled) {
      broadcast(room.code, { type: 'resync' });   // scene-paged clients refetch their scene (as server.js:8065 does)
    } else {
      for (const u of room.users.values()) void catchup.sendRoomCatchUp(u.ws, room, 'full');
      for (const ws of room.mods) void catchup.sendRoomCatchUp(ws, room, 'full');
    }
  }
  return true;                                                   // becomes result.reload
}
```

Game ops are found by **author** (`isGameBotId`), not by a list of ids kept in memory, so a stray game op can
never survive a round. What stays: everything that was in the room before the round, and every op people made
during it that was not an eraser stroke. What goes: every bot op of the round and every eraser stroke a person
began during `playing` or `sweeping`. So the page returns to what it was, plus what people painted.

**Why removal rather than budgeting, against the rebroadcast cost.** A full rebuild is the expensive path the maps
warn about: it reassigns `room.history` (a full base rewrite on disk, `server.js:1674-1686`) and makes every client
clear and replay (`src/App.jsx:8912-8920`, `:9073`). Three things keep it cheap here:

- It happens **once per round**, never per stroke, and only when something was actually removed.
- It is **bounded by the start gate**: a round only starts when the room holds 4,000 visible ops or fewer, and the
  history sent back is that plus whatever people painted in 67 seconds. (The gate is a third of the public cap
  and a fifth of the private one: the reload is a visible clear-and-redraw on every screen, and phones are the
  primary screen. A fresh "Play Messy Bots" room reloads in a blink.)
- It goes through `catchup.sendRoomCatchUp`, not a plain `broadcast`: one sliced, asynchronous stringify and gzip
  shared by every member (`server/catchup.js:298-333`, budget 8 ms per slice, `server.js:109`), sent as a binary
  frame without per-socket deflate, with live ops gated behind it exactly as on a join. Rooms under 200 ops take the
  small text path. `handleNack` already calls it mid-session (`server/checkpoints.js:769-779`) [read].

Budgeting alone cannot meet "must not stay bloated": the bots' ops can be capped (400 per round) but each player
adds about 7 eraser ops per second, so one three-player round is over a thousand ops, and the eraser ops would also
keep whatever art they clipped erased for good. Removal makes a round cost the room nothing.

**Abort paths.** All of them run `finishRound` and then publish `done` with `stopped`:

| Trigger | Reason |
|---|---|
| `messy_stop`, a host's `home`, a moderator sending the bots home | `host` |
| `room.historyGen !== m.gen` seen on a tick (a host cleared, undo-clear, a moderator removed ops) | `changed` |
| `botBlockReason(room)` became non-null (layer added, sheet set, room locked, animation on), or a corroborated flag put the bots to rest | `changed` |
| No free area at the end of the countdown | `no_room` |
| Last person left | `empty` (no resync, no broadcast) |
| The room is within 256 ops of its cap | `full` |
| Admin pause | `paused` |
| `stopAll()` at shutdown | none (no resync, no broadcast; clients reconnect to a clean room) |

A member's wipe request is refused with `game` while a round runs (5.7, H10), and a round does not start while a
wipe countdown is running (4.1). A host's instant Clear is allowed and ends the round.

**A crash in a round.** Nothing above runs when the process is killed. The repair is at load:
`dropCrashedRoundOps` (5.4, used by H6) removes the game bots' ops and the eraser strokes that followed the
first of them, so a crashed round is cleaned up the same way a finished one is.

### 5.6 `server/siteSettings.js` (new)

```js
export function createSiteSettings({ dataDir, onChange = () => {} })
// -> { get(): { publicRoomBots, botsPaused }, set(patch): state }
```

Modelled on `server/curator.js:36-72`: validated load with safe defaults, write to a temp file with mode `0o600`,
`fsync`, rename, and only then replace the in-memory state and call `onChange`. `set` throws when the write fails.
Keys it does not know are carried through a write unchanged. The admin routes live in `roomBots.registerRoutes`
because they also report engine status.

### 5.7 `server.js`: every hunk

All line numbers are HEAD `1e8e26b` [read: every anchor line below was printed and compared during review].
`roomBots` is a `let` assigned late, so every call site uses `roomBots?.` (the pattern `featuredRooms` uses,
`server.js:372`, `:1822`); this matters because `getRoom` runs during module evaluation (`server.js:2713`,
`:3063`, `:3238`).

| # | Where | Change |
|---|---|---|
| H1 | after `server.js:61` | `import { createRoomBots, normalizeBotPrefs, peopleOpCount, noteTrimmedOps, dropCrashedRoundOps, splitBotOps, soloGuestDoor } from './server/roomBots.js';` `import { createSiteSettings } from './server/siteSettings.js';` `import { isReservedBotName } from './src/utils/botIdentity.js';` |
| H2 | `server.js:138` | Add `'messy_tick'` to `EPHEMERAL_BROADCAST_TYPES`. |
| H3 | after `server.js:372` | `let roomBots = null;` |
| H4 | `server.js:1606` and the fallback literal `server.js:1642` | `botPrefs: normalizeBotPrefs(data.botPrefs),` and `botPrefs: normalizeBotPrefs(null)` in the fallback. |
| H5 | `server.js:1718`, `:1748` | `botPrefs: normalizeBotPrefs(room.botPrefs),` and `opCount: peopleOpCount(room),`. |
| H6 | after `server.js:2475`; literal `:2573`, `:2591` | After `const saved = loadRoom(roomId);`: `{ const kept = dropCrashedRoundOps(saved.history); if (kept !== saved.history) { saved.history = kept; saved.historyOnDisk = false; } }` (forces a clean base on the first save, `server.js:2535`; it runs before the op-id counter is recovered at `:2501-2504`). In the literal: `bots: new Map(),` after `mods` and `botPrefs: normalizeBotPrefs(saved.botPrefs),` beside `wetCanvas`. |
| H7 | `server.js:2412`, after `:2427`, after `:2445` | First statement of `trimHistoryFront`: `roomBots?.shedForCap(room);` (it must run before `const history = room.history;`). After the `for (const op of removed)` loop (`:2418-2427`): `noteTrimmedOps(room, removed);`. After the function, add `appendRoomOp` (below). |
| H8 | `server.js:2875` | `const ops = Number.isFinite(room.opCount) ? room.opCount : (Array.isArray(room.history) ? (room.historyGen != null ? peopleOpCount(room) : room.history.length) : 0);` (plain objects read from disk have no `historyGen`). |
| H9 | after `server.js:2942` | `roomBots?.dropRoom(room);` |
| H10 | after `server.js:3306` | `if (roomBots?.roundActive(room)) return 'game';` |
| H11 | after `server.js:4784` | `roomBots?.onWatcherJoin(ws, live);` (after the `mod_log` frame, the last line of the moderator handshake). |
| H12 | before `server.js:5024` | The solo door (below). |
| H13 | `server.js:5058` | `const wantedName = friendNickname \|\| (identity && identity.displayName);` `const name = wantedName && !isReservedBotName(wantedName) ? wantedName : guestNameFor(room);` |
| H14 | before `server.js:5344` | `roomBots?.onJoin(room, user);` |
| H15 | `server.js:5539-5549` | Replace the eleven lines with `roomBots?.onPeopleOp(room, user, op);` **then** `appendRoomOp(roomId, room, op, countKey, id);`. The order is load-bearing (5.4, "People's ops"). |
| H16 | `server.js:5712-5721` | `const botName = isReservedBotName(proposed);`, add it to the `if (severe \|\| impersonates \|\| duplicate)` test, and add the reason `"that name is saved for the paint bots"` ahead of the duplicate reason. |
| H17 | after `server.js:6067` | `case 'bots': roomBots?.onMessage(room, user, data); break;` |
| H18 | `server.js:7101`, `:7166`, `:7167` | `const flagged = splitBotOps(room, implicated);` then `culpritOp = room.history.find((op) => flagged.people.includes(op.opId))`; first line inside `if (corroborated) {`: `roomBots?.rest(room, 'flag');` (bots leave for ten minutes whenever a flag is corroborated, even if nothing of a person's is hidden); `toHide = flagged.people.filter((opId) => !room.hiddenOpIds.has(opId))`. The Tier 1 report at `:7108` keeps the full `implicated` list. |
| H19 | after `server.js:7341` | `roomBots?.onLeave(room, user);` |
| H20 | after `server.js:7467` | Create settings, engine and routes (below). |
| H21 | `server.js:8031`, `:8058`, `:8073` | First line of `moderateHideOps` and `moderateRemoveOps`: `roomBots?.noteModerated(room, opIds);`. First line of `moderateKick`: `if (roomBots?.isBot(targetId)) { noteMod(room, 'bots_home', actor); return roomBots.sendHome(room, actor.name); }` |
| H22 | `server.js:9932-9953`, `:9520-9541` | In the wall meta literal: `withBots: Boolean(roomName && rooms.get(roomName) && roomBots?.hasBotPaint(rooms.get(roomName))),`. In `publicWallPost`: `withBots: meta.withBots === true,`. |
| H23 | `server.js:10238`, `:11672` | `strokes: peopleOpCount(room),` and `ops: peopleOpCount(room),`. |
| H24 | `server.js:12966` | First line inside `stopRoomTimers`: `roomBots?.stopAll();` (it runs before and after the sockets close, `server.js:12974`, `:12987`, both before `flushRoomPersistence`). |

`appendRoomOp` (H7), the shared tail of every accepted op:

```js
// People and bots both end here, so the two paths can never drift apart.
function appendRoomOp(roomId, room, op, countKey, exceptId = null) {
  room.history.push(op);
  room.frameOpCounts.set(countKey, (room.frameOpCounts.get(countKey) || 0) + 1);
  const multiFrame = room.animationEnabled || room.frames.length > 1;
  if (!multiFrame && room.history.length > historyCapFor(room)) trimHistoryFront(room);
  broadcast(roomId, { type: 'op', op }, exceptId);
  persistOp(roomId, op);
  maybePrebuildHistoryCache(room);
  checkpoints.noteOp(room, countKey);
}
```

It is line-for-line what `server.js:5539-5549` does today (the only `room.history.push` in the file is that one,
and `trimHistoryFront` has no other caller [read: grep]). `analyticsRecordDraw` and the `featuredContributors`
bookkeeping (`server.js:5532-5538`) stay in the socket path above the call.

The op case after H15 ends like this:

```js
        // (unchanged) stamp, analytics, featuredContributors ...
        roomBots?.onPeopleOp(room, user, op);            // may store a bot's closing op first (server/roomBots.js)
        appendRoomOp(roomId, room, op, countKey, id);
        break;
```

The solo door (H12), inserted immediately above the existing private-room gate:

```js
// A solo Messy Bots room admits only the device that opened it (server/roomBots.js).
// Only where accounts exist: without them every private room is open to guests anyway.
const soloDoor = ACCOUNTS_CONFIGURED ? soloGuestDoor(room, deviceKey) : null;   // null | 'open' | 'closed'
if (soloDoor === 'closed') {
  ws.send(JSON.stringify({ type: 'room_blocked', reason: 'solo_room' }));
  ws.close(1008, 'solo room');
  return;
}
if (room.audience === 'friends' && !identity && ACCOUNTS_CONFIGURED && soloDoor !== 'open') {
  // ...existing body, unchanged (signin_required)...
}
```

`soloGuestDoor(room, deviceKey)`: null when `room.botPrefs?.soloKey` is not set **or the room has an owner**;
`'open'` when `deviceKey` is set and `soloKeyFor(room.code, deviceKey)` equals the stored value; `'closed'`
otherwise (including a missing device key).

Creation (H20):

```js
// ---- Paint bots: doodle bots, Messy Bots, admin switches (server/roomBots.js) ----
const siteSettings = createSiteSettings({ dataDir: DATA_DIR, onChange: (s) => roomBots?.onSettings(s) });
roomBots = createRoomBots({ /* deps listed in 5.4 */ });
roomBots.registerRoutes(app, {
  adminGuard, siteSettings, rateOk, clientIp, sanitizeKey, blockFor,
  genRoomCode, getRoom, accountsConfigured: ACCOUNTS_CONFIGURED,
});
```

This sits after the global JSON parser (`server.js:7465`), so the routes get a parsed body. Every dependency is a
hoisted function declaration or a `const` declared earlier in the file. `persistRoom`, `bearerToken` and
`verifyAccessToken` are **not** passed to the routes: the room endpoint neither saves nor reads a token (4.3).

Do not insert anything between `function featuredSource(` and `function persistRoom(` (`server.js:1789-1815`) or
between `const TRUSTED_PROXY_HOSTS =` and `function clientIp(`: two existing tests slice the file there. None of
the hunks above do.

### 5.8 Other server-side files

| File | Change |
|---|---|
| `.env.example` | New lines **after line 42** (`PB_URL=...`, the end of the "Realtime server" block): a comment and `ROOM_BOTS=on`, then the test knobs as comments (section 9). The homepage feature inserts after line 37 and the Connect feature after line 74, so the three do not collide. |
| `docker-compose.yml` | Under `services.app.environment`, **after line 68** (`- PB_URL=http://pocketbase:8090`): a comment line and `- ROOM_BOTS=${ROOM_BOTS:-on}`. The other two features insert after lines 54 and 88. |
| `test/harness/client.mjs` | `SimClient` accepts `opts.userKey` and includes it in the auth frame (`test/harness/client.mjs:88`); add `sendBots(action)`. Backward compatible. |

`server/artistRooms.js` needs no change: bots never run in artist rooms and a viewer's `bots` message is dropped
before the switch (`server.js:5376-5378`).

---

## 6. Client changes

### 6.1 New files

| File | What it is |
|---|---|
| `src/hooks/useRoomBots.js` | All bot and round state plus the round's side effects. Keeps the logic out of `App.jsx`. |
| `src/components/RoomBotsLayer.jsx` | Rendered inside `.canvas-paper`: start card, countdown, HUD, end card and the input shield (6.2). Also exports `BotRosterRows` (participants list rows) and renders `BotsPanel` through a portal. |
| `src/components/BotsPanel.jsx` | The Paint bots modal (2.3). |
| `src/components/room-bots.css` | All styles for the three components, imported by `RoomBotsLayer.jsx` (the `jam-poster.css` pattern). `App.css` is not touched. |
| `src/components/MessyBotsStartPage.jsx` | The `/play/messy-bots` page (2.7). |
| `src/components/AdminPaintBots.jsx` | The admin section (2.10); props `{ adminKey, onUnauthorized }` like `AdminContactInbox.jsx:15`. Polls `GET /api/admin/bots` every 10 s while mounted, and once after each save. |
| `src/utils/botIdentity.js` | Shared with the server (5.1). |

### 6.2 `src/hooks/useRoomBots.js`

```js
export function useRoomBots({ send, connected, isHost, audience, apiRef })
```

- `send(action)` is `mp.sendBots`.
- `apiRef.current` is filled by `App.jsx` on every render (so the hook never needs App's closures as dependencies):
  `{ showToast, activateEraser, activatePaint, eraserActive, brushSize, setBrushSize, abortActiveStroke, fitViewToRect, clearUndo, economyRef, persistEconomy, focusUser, hasCursor }`
  (`eraserActive` is App's `isEraserActive`, `src/App.jsx:11316`).

State: `state` (last `bots_state` or null), `messy` (last round state with `receivedAt`), `panelOpen`,
`cardDismissed`, `shield` (true while the canvas must not take input, see below).

Returned object:

```js
{
  onMessage(data),        // true when the message was consumed
  state, messy,
  list,                   // state?.bots || []
  available,              // Boolean(state && (state.allowed || state.bots.length))
  canManage,              // isHost && audience === 'friends'
  canSendHome,            // audience === 'friends' || isHost
  roundLive,              // messy?.phase === 'playing' || messy?.phase === 'sweeping'
  shield,
  panelOpen, openPanel, closePanel,      // openPanel also sends the `state` action
  cardDismissed, dismissCard,
  setDoodle(on), sendHome(), startMessy(), stopMessy(),
  find(botId),            // focusUser, or the "resting" toast
  blockUndo(),            // true (and a toast) while a round is live
}
```

`onMessage` (it is shown every message before App's own switch, C5):

| `data.type` | Action | Returns |
|---|---|---|
| `connected` | Reset `state`, `messy`, `cardDismissed`, `shield`; if a round's tool swap is still in force, undo it. | false (App's own case still runs) |
| `history` | If a round's reload is pending (set at `sweeping`, or at a `done` whose `result.reload` is true): `clearUndo()` and drop the shield. | false (App's own case still runs) |
| `bots_state` | Store. The first time `bots` goes from empty to non-empty on this connection: the arrival toast (2.4). | true |
| `messy_state` | Store with `receivedAt`. Run the phase side effects in 2.6 when `phase` changes for a `roundId`. `messy: null` clears. | true |
| `messy_tick` | Merge `msLeft`, `spots`, `scores` into the stored round if `roundId` matches; refresh `receivedAt`. | true |
| `bots_denied` | Toast from 2.8. | true |
| anything else | nothing | false |

The side effects for `playing` keep `{ brushWasEraser, size }` in a ref so the restore at `sweeping`, `done`, a
`null` state or a reconnect is exact. The restore only happens while the eraser is still the active tool; if the
player picked another brush themselves, only the saved size is forgotten.

**The end of a round on the client.** The server removes the round's ops and re-sends the room. A stroke that is
half-drawn when that reload arrives is the one thing the existing reload path handles badly (its already-sent
part comes back as a remote stroke), so the hook makes sure there is none:

- At `sweeping` (or at a `done` that arrives without a `sweeping`, when `result.reload` is true):
  `abortActiveStroke()` whatever the tool is, set `shield`, mark the reload as pending.
- `shield` renders a transparent element over the whole canvas (6.1, `RoomBotsLayer`). The canvas pointer
  handlers are on the overlay `<canvas>` (`src/App.jsx:11949-11962`) [read], so a sibling above it takes the
  touches and no stroke, fill or pinch can start. No `App.jsx` change is needed for this.
- The shield comes down when the reload's `history` message arrives, on `connected`, or 4 s after `done`,
  whichever is first. It is never up during `playing`.
- `clearUndo()` runs at `done` **and** when that `history` message arrives. The `done` state is sent before the
  reload (which is built asynchronously), so clearing only at `done` would leave room for one more snapshot of
  the mess to be pushed in between.

The reward is credited when a `done` state first arrives for a `roundId` with `result.drops > 0`:
`const cur = api.economyRef.current; if (cur) { const next = earnDropsForGameRound(cur, 'messy-bots', roundId, result.drops); if (next !== cur) api.persistEconomy(next); }`.
The hook imports `earnDropsForGameRound` itself, so `App.jsx` needs no new economy import.

### 6.3 `src/App.jsx` hunks

| # | Where | Change |
|---|---|---|
| C1 | after `src/App.jsx:160` (`import DrawPhonePanel ...`) | Two import lines: `import { useRoomBots } from "./hooks/useRoomBots";` and `import RoomBotsLayer, { BotRosterRows } from "./components/RoomBotsLayer";`. (The Connect feature adds its import after line 171.) |
| C2 | after `src/App.jsx:1397` | `const roomBotsRef = useRef(null);` and `const roomBotsApiRef = useRef({});` |
| C3 | after `src/App.jsx:2051` | `fitViewToRect(rect)`: like `startView`, with `scale = Math.min(w / rect.w, h / rect.h) * 0.86` (leaves room for the quick bar), `rot: 0`, centred on the rect, then `clampView`, `syncZoomLabel`, and a repaint as `focusUser` does (`src/App.jsx:3311-3313`). |
| C4 | first statement of `undo` (`src/App.jsx:2633`) and of `redo` (`:2645`) | `if (roomBotsRef.current?.blockUndo()) return;` The hook's `blockUndo()` returns true and shows the toast `Undo is off during a Messy Bots round.` while a round is live. Reading a ref adds no dependency to either `useCallback`. |
| C5 | before `src/App.jsx:8590` | `if (roomBotsRef.current?.onMessage(data)) return;` No new dependency: it is a ref. None of the new types belongs in `DEFERRED_MP_TYPES` (`src/App.jsx:239-242`). |
| C6 | after `src/App.jsx:10053` | `const roomBots = useRoomBots({ send: mp.sendBots, connected: mp.connected, isHost: isRoomHost, audience: roomAudience, apiRef: roomBotsApiRef });` `roomBotsRef.current = roomBots;` |
| C7 | after `src/App.jsx:11316` | Fill `roomBotsApiRef.current` (6.2), every render, the way `earnPaintDropsRef.current` is assigned at `src/App.jsx:11218`. `clearUndo` is the three lines at `src/App.jsx:10890-10892`. `economyRef` and `persistEconomy` (`src/App.jsx:11201-11205`) are passed as they are. `hasCursor(id)` is `userPosRef.current.has(id)`. |
| C8 | after `src/App.jsx:12403` | `<RoomBotsLayer bots={roomBots} myId={mp.self?.id} isHost={isRoomHost} roomId={roomId} ready={joinStep >= 3} />` |
| C9 | after `src/App.jsx:12856` (inside `.mp-participants`, after the people rows) | `<BotRosterRows bots={roomBots.list} onFind={roomBots.find} />` |
| C10 | after `src/App.jsx:12963` | `{roomBots.available && !initialLocal ? <button type="button" onClick={roomBots.openPanel}>{"\u{1F916}"} Paint bots</button> : null}` (the robot glyph, written in the source the way its neighbours write theirs). |

The mp-bar, the chat room row, `HostControlPanel.jsx`, the handshake case, the `mpRef` effect and its
one-line dependency array (`src/App.jsx:10308`) are deliberately **not** touched: the hook takes `mp.sendBots`
directly, which avoids the line every other feature also has to edit. The other two features touch
`src/App.jsx` at lines 72, 171, 649, 1296, 3580, 10430 and 13955; none of the ten hunks above shares a line with
those (the nearest pair is the two import insertions, after lines 160 and 171).

### 6.4 Other existing client files

| File | Change |
|---|---|
| `src/hooks/useMultiplayer.js` | After line 467: `const sendBots = useCallback((action) => send({ type: "bots", action }), [send]);`. Add `sendBots,` on its own new line at the end of the returned object (`:484`). |
| `src/utils/economy.js` | After `earnDropsForQuest` (`:373-387`): `earnDropsForGameRound(state, gameId, roundId, amount = 2)`, same body with `receipt = gameId + ':' + roundId`, `source: "game_earn"`, amount clamped 1..3, reusing the `questReceipts` list (no change to the state shape or its normaliser at `:185`, `:260`). In `describeLedgerSource` (`:473-484`) add `game_earn: "Game reward"` and `quest_earn: "Quest reward"`. |
| `src/Router.jsx` | Lazy import `MessyBotsStartPage` **after line 40** (the last lazy import; the Connect feature adds its own after line 18). A branch **immediately before the final `else`** (`:204`, the homepage fallback): `} else if (path.startsWith("/play/messy-bots")) { page = <MessyBotsStartPage onNavigate={navigate} />;`. |
| `src/components/RoomFinderPage.jsx` | After line 64: `<a className="directory-shuffle" href="/play/messy-bots">Play Messy Bots</a>`. |
| `src/components/LiveAdmin.jsx` | Import, and after line 706 (inside the `page === "overview"` fragment, between "Server health" and "Reports"): `<AdminPaintBots adminKey={adminKey} onUnauthorized={endSession} />`. |
| `src/components/LiveRoomCanvas.jsx` | One more branch at the end of the message `else if` chain (after the `room_state` / `room_renamed` branch, `:429-430`): `} else if (data.type === "bots_state") { onModState?.({ bots: data.bots \|\| [] });`. |
| `src/components/RoomWatch.jsx` | `onModState` (`:152`): `if (partial.bots) setBots(partial.bots);`. `nameOf` (`:195`): try `botFromUserId(userId)?.name` before the raw id. People tab (`:407-436`): after the people rows, one row per bot: the name, `paint bot`, and a `Send home` button that sends `{ type: "kick", targetId: bot.id }`. The people count is unchanged. |
| `src/components/WallPage.jsx` | After line 65, inside `.wall-meta`: `{post.withBots ? <span className="wall-bots">Painted with Drawesome paint bots</span> : null}`. |
| `src/components/PublicWatch.jsx` | Pass `onOps` to `LiveRoomCanvas` (`:257`), set a flag when any op has `isBotId(op.userId)`, reset it when a batch of more than one op (a history rebuild) has none; render the caption from 2.9 under the status line (`:202`). |

`src/utils/accountDeletion.js`: no change (3.6).

---

## 7. Safety, moderation, privacy and honesty

### 7.1 The project rules, one by one

| Rule | How it is met |
|---|---|
| 1. Anonymous-first, env-gated | Nothing here depends on accounts. With `PB_URL` unset: any guest host can toggle bots and start rounds; `/api/bots/messy-room` returns an ordinary anonymous private room. With accounts configured the only account-dependent behaviour is existing (private rooms need sign-in); the solo room keeps anonymous play possible. No route answers 503 `accounts_unconfigured` because none needs accounts. |
| 2. No fake people, no fake counts | Bots are in `room.bots`, never `room.users`, `room.spectators`, `room.mods` or `wss.clients`. `userList`, `userJoined`, `userLeft` are untouched, so `N painting` on every surface is people. Names always end in "the bot" (enforced by `botLabel`). Bots never write `room.lastActivity`, so they cannot float a room up the lobby (`server.js:11676`, `:11691`) or refresh a thumbnail; they stop the instant the last person leaves, so they cannot keep a room alive (`server.js:2963`); `ops` in `/api/rooms/public` and the saved `opCount` exclude bot ops, so they cannot inflate the published number, the `/rooms` ranking (`RoomFinderPage.jsx:53`) or the idle lifetime (`server.js:2877`). |
| 3. Kid safety | Bots emit only `draw` ops with catalog brushes that `kid_safe` rooms already allow, plus cursors. No chat line, no system chat line, no reaction, no text op. No contact is created between people. The solo room admits one device. |
| 4. Server data under `DATA_DIR`; scrub; wipe lists | `.site-settings.json` and `botPrefs` in room files, both under `DATA_DIR`. No per-account store, so no scrub; no browser key, so no wipe-list entry (3.6, 3.7). |
| 5. No secrets, no real money | No secret anywhere. The reward is client-side play Drops through the existing local wallet; `server/economy.js` is not touched. |
| 6. Server imports and env | New server code lives in `server/` and `src/utils/`; it imports `src/data/bots.js` and `src/utils/penPath.js`, `symmetry.js`. `ROOM_BOTS` is added to `.env.example` and `docker-compose.yml`. The six test knobs are read only under `NODE_ENV=test` and are documented but deliberately not passed through (question 9). No `VITE_` variable. |
| 7. Lint, build, phone first | New components are plain function components; the hook file exports only a hook; component files export only components (`react-refresh/only-export-components`). Every control is reachable on the phone tier: Tools, Paint bots (2.2). |
| 8. New modules, small hook-ins | Six new server and shared modules, seven new client files; 24 one-to-twelve-line hunks in `server.js`, 10 in `App.jsx`. |
| 9. Shared bot identity | `src/data/bots.js` is imported, never copied. |
| 10. Truthful public pages | Section 12 lists every sentence; no implementer edits those files. |
| 11. Robust, bounded, switchable off | `ROOM_BOTS=off`, admin "Pause all paint bots", admin public switch (default off), per-room host toggle (default off), per-room and site-wide caps (section 8). |

### 7.2 Never over existing paint

- The grid marks every stored op with a radius at least as large as any client can render it (5.2; the
  dab-extent port is pinned to the client's renderer by a unit test), and **it only ever fills up**: nothing a
  person or a bot does can make a painted cell look empty again. Only a cleared or rebuilt canvas starts a new
  grid.
- A bot reserves its box before drawing and tests every point against the grid immediately before the batch is
  committed. The server is single-threaded and ops are totally ordered, so at commit time no stored paint lies
  under the bot's brush.
- A bot stroke in progress is closed **before** any person's op that reaches into its box is stored (5.4). A
  brush stroke lands on the layer when its `end` op arrives, so this is what guarantees that where a person and
  a bot meet, the person's paint is on top on every screen, and that a player's eraser always meets mess that is
  already on the layer.
- Bots keep a 50 px empty ring around every doodle and stay 320 px from where anyone painted in the last 12 s.
  Measured on a synthetic 900-op drawing with the first draft's narrower radii: 33 doodles placed, smallest
  edge-to-edge gap to people's paint 125 px [ran]. With the radii of 5.2 the gaps only grow.
- Bot erasers (helper, sweep) only pass over cells that are `MESS` or `FREE`.
- A doodle's strokes never touch each other or themselves (template rule, unit-tested, no exemption at
  endpoints). A single mess stroke may loop over itself: a stroke is built in one buffer and lands once, so a
  loop inside one stroke covers nothing that was on the page before that stroke (stroke-wire map, 4.1).
- Mess is never drawn on mess: `MESS` cells are never reused during a round.
- The one thing no server rule can cover is a person's own screen during the network round trip: someone who
  starts a stroke inside a bot's box before the bot's closing op reaches them sees their own stroke first
  locally, as happens today when two people draw in the same spot at once. Every other screen, and every later
  reload, shows the server's order.

### 7.3 Image moderation

- The fallback detector is a skin-tone rule (`src/workers/nsfwWatcher.worker.js:139-240`). Mess uses only
  `#7ed957`, `#8f5bf0`, `#6b7c93`, none of which the rule accepts [ran]. Of the bots' own inks, Pip's `#e7472d` and
  `#ff9f1c` and Zed's `#ff5fa2` do pass the per-pixel rule [ran]; doodles are thin lines of at most about
  1,500 px x 20 px, about 0.3% of the page, against a threshold that needs a connected region of roughly a quarter
  of the sampled canvas.
- `enqueueBotPainting` refuses a job whose strokes in skin-like colours cover more than 300,000 px^2 (3% of the
  page), estimated as path length times size (`warm_fill`).
- Flags are never attributed to a bot: the culprit is the first implicated op by a person, the auto-hide hides
  only people's ops, and bots leave the room for ten minutes after a corroborated flag (H18). A Tier 1 report is
  still filed when only bot ops are in the flagged range, with no author, so a missed human drawing is not lost.

### 7.4 Known limits (state them plainly)

- **Flood fill is local.** The fill tool sends no op (`src/App.jsx:4169-4205`) [read], so neither the server nor the
  other painters ever see a fill. A bot can doodle on a region that one person sees as filled, and the reload at
  the end of a round (like any reload) removes fills from the screen of the person who made them. Public rooms
  have no fill tool (`src/App.jsx:13005-13008`).
- **Rubbed-out space stays off limits.** Erasers never free grid cells (5.2). A page that was drawn on and rubbed
  out can look empty while the bots report no space, and Messy Bots may answer "not enough empty space" in a
  much-edited room. A Clear resets it; a fresh "Play Messy Bots" room never has the problem.
- **Bots keep a wide berth.** The radii in 5.2 are worst cases (a size-60 oil stroke blocks 118 px on each side).
  On a busy page the bots rest sooner than the eye would expect.
- **Rubbing a scribble while it is still being drawn.** The eraser acts on the player's own screen at once, a
  moment before the server finishes the bot's stroke for everyone. For that moment the player can rub "wet" mess
  that then lands anyway; rubbing it again removes it. The count never credits mess that is not on the layer.
- **Old bundles** show no HUD and no roster rows, and have no input shield at the end of a round: a stroke they
  are half-way through when the canvas reloads can show a doubled or missing segment until their next reload.
- **The end-of-round reload resets local undo.** Every client rebuilds its canvas from the server's history, as it
  does after a moderation removal, so a player cannot undo strokes made before the round.
- **A timelapse recorded on the device** (`src/utils/replay.js`) keeps the frames it captured while the mess was on
  screen.
- **Pictures of a public room include the doodles.** While the admin switch is on, a featured room's thumbnail,
  its replay preview on the gallery page and any featured picture an admin captures show bot doodles like any
  other paint. Only the room itself (cursor labels, roster, arrival toast) and `/live` (caption) say which
  strokes were a bot's. The admin toggle's help text says so (2.10).
- **An account whose display name contains a reserved word** ("Robot Rita") is shown under a generated guest name
  in rooms (H13).
- **`rename_rejected` is not handled by the client today** (`server.js:5718-5723` sends it, nothing in `src/` reads
  it), so a person who types a reserved name keeps seeing it locally while everyone else sees the old name. This
  is pre-existing; fixing it is a follow-up outside this feature.
- **A guest host who leaves is not replaced until someone joins** (`server.js:5132-5134`) [read]. The people left
  in the room can send doodle bots home (4.1) but cannot start a round.

### 7.5 Abuse cases

| Abuse | What stops it |
|---|---|
| A person names themselves "Pip the bot" or "Helper Bot" | `isReservedBotName` in the rename case and on the join name (H13, H16). |
| A client sends ops claiming `userId: 'bot:pip'` | The server overwrites `userId` [ran]. |
| A client spams `bots` messages | 12 per minute per socket; every start action is host-only. |
| Minting rooms through `/api/bots/messy-room` | 6 per 10 minutes per device key and 30 per 10 minutes per address. A room nobody joins exists only in memory and is swept after five minutes. A joined one is an ordinary unowned private room that ages out after 12 h idle. |
| Using a solo room as an anonymous private meeting place or message drop | Only the creating device's key opens it; the key is never returned by any API; everyone else, signed in or not, gets "This room isn't available". |
| Making bots erase or cover someone's art | Bots cannot be directed by members at all; hosts can only switch them on, off, or start a round; the grid rule holds regardless. |
| Starting rounds to wipe people's work with erasers | Every eraser stroke begun in a round is undone at its end, and at the next load if the server died mid-round. |
| Blocking bots with an unknown op kind, a giant shape or a hostile brush | Possible and harmless: the room's grid goes blind or full and the bots stay home. |
| Thirty scripted sockets erasing for a whole round | Ops are bounded by the per-socket bucket (`server.js:97-98`); the round ends itself 256 ops before the cap (`full`) and its ops are removed, so nobody's art is trimmed. |
| A flood of geometry through the painting API (a model told to draw forever) | Hard caps checked before any work: 120 strokes, 40 nodes per stroke, 1,200 nodes, 12,000 points; nodes are sampled one stroke at a time (4.4). |
| A painter bot labelled with words a person chose | `job.name` must be one of the calling feature's fixed strings, letters and spaces only; the engine appends " the bot" (4.4). |
| Farming play Drops | Play money only, stored on the device, already self-editable; at most 3 per round. |

### 7.6 Privacy

No new personal data. The solo key is a salted SHA-256 of a random device id, kept in the room file and deleted
with the room. Bot activity is not logged per person. The admin status shows room codes, people counts and bot
names only.

---

## 8. Budgets and failure modes

### 8.1 Budgets

| Budget | Value |
|---|---|
| Engine tick | 100 ms, one interval for the whole server |
| Grid building | 4 ms per tick for all rooms together |
| Points per op batch | 240 ms of drawing, at most 400 points |
| Stroke length in time | at most 6 s; at most 400 ms between ops of a stroke |
| Open buffered bot strokes | 1 per room (doodle), 2 per room (round), 12 site-wide |
| Active rooms | 40 |
| Bot cursor messages | at most 8 per second per bot |
| Bot ops per minute per room | 90 private, 45 public (rounds are bounded per round instead) |
| Bot ops held in a room's history | 1,200 private doodle, 400 public; 2,000 hard ceiling for any private room (leaves room for painter jobs) |
| Doodling stops when the room's history reaches | 60% of the cap (private), 50% (public) |
| At the cap | Public: every bot op is dropped from history before any person's op is trimmed (`shedForCap`). Private: ordinary first-in-first-out; a round ends itself 256 ops before the cap |
| Painter job | 120 strokes, 40 nodes per stroke, 1,200 nodes, 12,000 points, one job per room |
| Round | 4 s countdown, 60 s play, 3 s sweep, 20 s result, 5 s cooldown; 400 mess ops and 600 bot ops in all; 10 scribbles; a square play area of 1600 px or less; start only at 4,000 visible ops or fewer |
| `bots` messages | 12 per minute per socket |
| `/api/bots/messy-room` | 6 per 10 minutes per device key, 30 per 10 minutes per address; a room nobody joins lives 5 minutes, in memory only |
| `messy_tick` | at most 2 per second per room, droppable |

A typical doodle is 4 to 10 ops and 100 to 220 points; a mess scribble 10 or 11 ops [ran]. A round is therefore
about 110 mess ops, about 90 helper ops and up to 60 sweep ops.

### 8.2 Failure modes

| Situation | Behaviour |
|---|---|
| Server strained (ticker lateness above 60 ms for 2 s) | No new doodles or rounds until it recovers; `messy_start` answers `server_busy`. |
| Too many active rooms or open strokes | New doodles wait; `messy_start` and painter jobs answer `server_busy`. |
| Many rooms wake at once (restart, admin switch) | Their grids share 4 ms of building per tick; bots simply start a few seconds later. |
| A member's socket is slow | Bot ops are durable and use the existing bounded outbox (`server.js:3686-3710`); cursors and `messy_tick` are dropped under back-pressure. |
| Someone joins while a bot is mid-stroke | The joiner's catch-up gate queues the bot's ops like anyone's (`server/catchup.js:185-208`). |
| Reconnect during a round | `connected` resets the client; `onJoin` re-sends `bots_state` and `messy_state`; history replay carries the mess; the count is kept by device key. |
| Graceful restart (SIGTERM) | `stopAll()` runs inside `stopRoomTimers` before the persistence flush: rounds are removed from history, the ticker is cleared, so `flushRoomPersistence` settles (`server.js:12943-12954`). Rooms come back clean. Doodle bots return when people rejoin if the room's toggle is on. |
| Hard crash | Rounds are lost. On the next load the game bots' ops and that round's eraser strokes are stripped (`dropCrashedRoundOps`), so the room comes back as it was before the round plus what people painted. |
| Hard crash while a doodle stroke is open | The stroke has no `end` op, exactly like a person's stroke cut off by a crash: clients land it when the replay finishes (`src/App.jsx:9076`). With trusted checkpoints switched on (they are off by default) that frame's checkpoint prefix stops at it until the op is trimmed or the canvas is cleared. |
| A public room reaches its history cap | Bot ops go first, silently (present clients keep the pixels, exactly like the existing front trim); bots stay away while the room is above the doodle threshold. |
| A private room reaches its history cap | Ordinary first-in-first-out trim; bot ops are trimmed in their turn. Doodling stopped at 60%. A running round ends (`full`) before any trim. |
| History reassigned under the bots (clear, wipe, undo-clear, moderation) | The grid is rebuilt; a round ends (`changed`). |
| Room changes kind (layer added, sheet set, lock, animation, symmetry) | Detected within one tick; bots leave; a round ends (`changed`). If the room became an animation room the reload is a `resync`. |
| Unknown op kind in history | Grid blind; bots rest in that room. |
| Admin pause or `ROOM_BOTS=off` | Nothing starts; start actions answer `paused` or `off`; stop actions still work; the client hides the button or shows block D. |
| Settings file unwritable | `PUT` answers 503 and memory is unchanged. |
| Old client in the room | Sees ops and labelled cursors; unknown messages ignored. |
| Old server, new client | `bots` ignored; no UI appears. |
| Exception inside a tick | Each room's step is wrapped in `try/catch`; on a throw that room's bots are sent home (a round is finished with the removal step, inside its own `try/catch`) and `botRun` dropped, one line is logged, other rooms continue. |
| The device key is missing or has changed (storage blocked and the page reloaded, site data cleared) | The solo room answers "This room isn't available"; the visitor starts a new game. |
| Server restarts between "Play Messy Bots" and the join | The room was only in memory. Without accounts the join makes an ordinary private room (no start card; the Paint bots button still starts a round). With accounts the visitor sees the sign-in card. Pressing the button again works. |
| The end-of-round reload arrives while a stroke is in progress | New clients abort the stroke and shield the canvas first (6.2). Old bundles can show a doubled or missing segment until their next reload. |

---

## 9. Env and config

| Name | Default | Where | Purpose |
|---|---|---|---|
| `ROOM_BOTS` | `on` | `.env.example`, `docker-compose.yml`, `server.js` (H20) | `off` disables the whole engine: no ticker, every start action refused, `/api/bots/messy-room` 503. Stop actions and the honesty hooks (`shedForCap`, people-only counts) keep working. |
| `publicRoomBots` | `false` | `DATA_DIR/.site-settings.json`, `/admin` | Doodle bots in featured public rooms. **Off by default.** |
| `botsPaused` | `false` | same | Live stop for every bot. |
| `botPrefs.doodle` | `false` | each room file | Private-room host toggle. **Off by default.** |

Test knobs, read once by `createRoomBots` from `deps.env`, which `server.js` only fills when
`NODE_ENV === 'test'` (5.4). They exist so tests do not wait for real time; they are documented as comments in
`.env.example` and are deliberately **not** passed through `docker-compose.yml`. Production cannot be
mis-tuned by them even if someone adds them to the compose file (see open question 9).

| Name | Default | Effect |
|---|---|---|
| `BOT_TICK_MS` | 100 | Ticker period. |
| `BOT_PACE` | 1 | Multiplies drawing speed and divides pauses and doodle gaps. |
| `MESSY_COUNTDOWN_MS` | 4000 | |
| `MESSY_ROUND_MS` | 60000 | |
| `MESSY_RESULT_MS` | 20000 | |
| `MESSY_MAX_ROOM_OPS` | 4000 | Start gate. |

Two existing knobs matter to the tests and need no change: `PHANTOM_ROOM_GRACE_MS` (`server.js:3010`) and
`MAX_PUBLIC_HISTORY` (`server.js:92`).

No `VITE_` variable, so the `Dockerfile` is unchanged.

---

## 10. Test plan

Environment for every command (the default `node` is v18 and too old):

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH
```

Every test that spawns `server.js` must set `PORT` (from the OS, never 8787 or 8931: 8787 is production on this
machine), `DATA_DIR` (a `mkdtemp` under `os.tmpdir()`), `HOST=127.0.0.1`, `NODE_ENV=test` (also what arms the
bot test knobs, section 9), `ADMIN_KEY`, `PB_URL=''` (or the mock URL), `POCKETBASE_URL=''`, `AUTO_CLOSE=off`,
`STRIPE_CHECKOUT_ENABLED=false`, `AI_COLORING_ENABLED=false`, `OPENROUTER_API_KEY=''`, because `server.js` loads
the repo `.env` itself (`server.js:70-85`). Bot tests add
`BOT_TICK_MS=20 BOT_PACE=25 MESSY_COUNTDOWN_MS=150 MESSY_ROUND_MS=2500 MESSY_RESULT_MS=600`. Tests that send
hundreds of ops also set the existing knobs `OP_RATE_PER_SEC=5000 OP_RATE_BURST=5000` (`server.js:97-98`).

### 10.1 Unit tests (`node --test`, no server)

`test/bot-identity.test.mjs`
- `isBotId`, `isGameBotId`, `botUserId`, `botFromUserId` round-trip for the four characters.
- `botLabel('Pip') === 'Pip the bot'`; `botLabel('Buddy bot') === 'Buddy bot'`.
- The reserved-name table in 5.1, both columns.

`test/bot-canvas.test.mjs` (register `scripts/lab/node-esm-hooks.mjs` first for the parity cases)
- A marker stroke marks the cells within `paintRadius` of its path and none 3 cells beyond it.
- **Radius parity with the real renderer.** For every brush in `brushCatalog`: `dabExtentOf(dab)` equals
  `dabExtent(getAuthoringDab(id).dab)` to 1e-9 when the brush has a v3 dab, and every catalog (v2) dab's
  `dabExtent` is at most 3. For 2,000 seeded random dabs (every field random inside and outside its legal range,
  plus strings, nulls and `NaN`): `dabExtentOf(d) >= dabExtent(normalizeInlineDab(d)) - 1e-9` whenever
  `normalizeInlineDab(d)` is not null. This is the test that fails when someone widens a brush in `brushes.js`.
- `paintRadius` table: v3 marker size 24, variation 0: 28.08. v3 oil (shipped dab) size 60: at least 117.
  Legacy glow (no `v`) size 40: 70. A wash dab with every field at its maximum, size 160: 918.
- **The grid only fills.** `[paint A, eraser over A]` leaves A's cells `PAINT` in both orders; folding any op
  twice changes nothing; folding a list of 200 mixed ops in reverse order gives the same cells.
- `shape`, `image` (also with a negative width) and `text` (two lines) mark their boxes; an op of kind `x` sets
  `blind`; a shape with `size: NaN` sets `blind`.
- A stroke with `settings.symmetry = { mode: 'quad', copies: 4 }` marks all four copies.
- Settings carry: `[op with settings, op without settings]` of one author and stroke marks the second op with the
  first op's radius; an orphan op without settings is marked with radius 918.
- `MESS` never overwrites `PAINT`; `PAINT` overwrites `MESS` and slot cells; `reserveBox` takes only `FREE`
  cells; `releaseSlot` frees only that slot's cells; `discIsOwn` fails when one cell under the disc is `PAINT`.
- `freeWindows` returns nothing on a full grid and every position on an empty one; the ring is honoured.
- `advanceBuilder` with a 0 ms budget still makes progress and finishes with the same cells as a one-shot build;
  removing the first 100 ops of the history between two slices (a front trim) still ends with every remaining
  op marked.
- Spots: `eraseAlong` credits each spot once, to the first eraser; `left` reaches 0 when a path is retraced.

`test/bot-doodles.test.mjs` (register `scripts/lab/node-esm-hooks.mjs` first, as `scripts/lab/make-golden-ops.mjs:34-35` does)
- For each brush, `normalizeInlineDab(BOT_DABS[brush])` deep-equals `getAuthoringDab(brush).dab`.
- For every doodle template and 50 seeds: at least one stroke; every point finite, inside the box, on a
  quarter-pixel, pressure in `[0.06, 1]`; **no point of one stroke lies within 1.6 brush widths of any point of
  another stroke** (smallest box, largest brush; no exemption at endpoints); no stroke crosses itself except a
  closed outline at its own start; the line's own area (length times brush width) is at most 45% of the
  doodle's bounding box, which is what a hatched or raster-scanned fill would break.
- For every mess template and 50 seeds: one stroke, inside the box, at least 60 spots at 30 px spacing.
- `timeStroke`: times strictly increase; no gap between consecutive points over 400 ms; duration at most 6 s for
  every template at its largest box.
- `brushSettings('eraser', ...)` has no `v` and no `dab`; every other brush has `v: 3`, a `dab` and an integer seed.
- `isSkinLikeHex` is false for all of `MESS_INKS`.

`test/room-bots-pure.test.mjs`
- `normalizeBotPrefs` for `undefined`, garbage, a full object, a bad `soloKey`.
- `dropCrashedRoundOps` returns the same array when there is no game-bot op. For
  `[A, E0 (an eraser stroke begun before the round), M1 (bot:pip:messy), E0 continued, E1 (eraser), P (marker), M2, E2]`
  it returns `[A, E0, E0 continued, P]`.
- `botOpsIn` counts, caches, and recounts after the history is reassigned through the `trackHistory` setter;
  `noteTrimmedOps` lowers it by exactly the number of bot ops removed; `peopleOpCount` is never negative.
- `soloGuestDoor`: null without a key; null when the room has an owner; `open` for the matching key; `closed`
  otherwise and for a missing key.
- `botBlockReason` for a table of room shapes (each excluded kind, each allowed public code, a user-made public room).

`test/room-bots-engine.test.mjs` (the engine in process: `createRoomBots` with `autoStart: false`, a fake clock,
a seeded `random`, an `appendRoomOp` fake that stamps, pushes and records the order, and a `broadcast` fake that
records)
- Doodle: with one person and `botPrefs.doodle`, stepping the clock produces a roster of three bots, strokes that
  each end with `end: true`, and never more than one open bot stroke at a time.
- Never over paint: seed the room with a block of people's ops (marker, paint, oil and glow strokes), run ten
  minutes of fake time, and assert that no bot point lies within the sum of the two radii (`paintRadius` for the
  person's stroke) of any people's point.
- **Yield order.** With a doodle stroke open, call `onPeopleOp` with an op inside its box and then the fake
  `appendRoomOp` for that op, as `server.js` will: the stored order is `[..., bot op with end: true, person's op]`
  and no later bot op belongs to that doodle.
- Budgets: the per-room bot-op cap, the per-minute rate and the 60% history threshold each stop new doodles.
- No side effects: `room.lastActivity` and `room.users` are untouched after any number of ticks.
- `shedForCap`: in a `kid_safe` room it removes every bot op and nothing else, and `botOpsIn` then reads 0; in a
  `friends` room it changes nothing.
- `enqueueBotPainting`: two strokes inside `area` are painted and `onDone` reports `status: 'done'`, once, and not
  from inside the call; a job whose strokes cross each other is painted in full; a job laid over a person's
  stroke skips exactly the points on it; refusals for `bad_bot`, `bad_name` (`"Pip 2"`, a 24-letter name),
  `bad_area`, `not_private`, `warm_fill`, `too_large` (41 nodes in one stroke; 1,201 nodes; 12,001 points) and
  `busy` during a round; a throwing `onDone` does not stop the next tick. `findFreeArea` answers `not_ready`
  before the grid is built and afterwards an area that `freeWindows` agrees is empty.
- Round: the four phases in order under the fake clock; spots fall when eraser ops are fed in; **an eraser op
  into a scribble that is still being drawn closes the bot's stroke first (stored order) and the spots it covers
  are credited**; the helper's share for one, two and five people; the helper only ever picks a finished
  scribble; `finishRound` leaves exactly the pre-round ops plus people's non-eraser ops; an eraser stroke that
  was open before `playing` is not removed; `finishRound` returns false and sends nothing when the history holds
  no round op (a clear came first), and `room.lastCleared` holds no round op afterwards; in an animation room it
  broadcasts `resync`; the round ends with `full` when the history is 256 ops from the cap and no op was
  trimmed.
- `stopAll()` during a round removes the round's ops and sends nothing afterwards; calling it twice is harmless.
- Grid budget: with 20 rooms that each need a 5,000-op build, no `tick` spends more than the shared budget in
  `advanceBuilder` (count the calls through an injected clock) and every grid completes.

`test/site-settings.test.mjs` (the shape of `test/contact-inbox.test.mjs`)
- Defaults when the file is missing or invalid; `set` persists and survives a new instance; a failed write throws
  and leaves memory unchanged; `onChange` fires once per change; a key it does not know is kept on write.

`test/game-drops.test.mjs` (register the lab resolve hook first: `src/utils/economy.js` has extensionless imports
and loads in Node only with it [ran]; start from a minimal state `{ ledger: [], questReceipts: [] }`)
- `earnDropsForGameRound` credits once per `roundId`, clamps to 1..3, leaves `questReceipts` capped at 50.

### 10.2 Integration tests (`node --test`, spawn `server.js`, `SimClient`)

`test/room-bots.integration.mjs` (accounts not configured)
1. **Toggle.** A guest host joins a new private code and sends `doodle_on`. Expect `bots_state` with `doodle: true`
   and one to three bots, every name ending ` the bot`, every id starting `bot:`. Expect `op` messages whose
   `userId` starts `bot:`, with `settings.seed`, `settings.v === 3`, a `dab`, `layerId`, points inside the page;
   every bot `strokeId` receives an op with `end: true`; a `cursor` with the bot's name arrives with each stroke.
2. **Not people.** While bots draw: the last `userList` has one user; `/healthz` reports `online.painting === 1`;
   the room is absent from `/api/rooms/public` (it is private).
3. **Never over paint.** The host first draws a block of strokes. For every bot point received afterwards, the
   distance to every host point is at least the sum of the two brush radii.
4. **Yielding, and its order.** The host draws a stroke through the box of a doodle in progress (use the points
   just received). A second member, who receives both authors' ops, sees that bot stroke's `end: true` op
   **before** the host's op, and no later bot point inside the host stroke's radius.
5. **Who may do what.** A second member sends `doodle_on`: `bots_denied` with `not_host`, no state change. The
   same member sends `home`: the bots leave and `bots_state.doodle` is false.
6. **Send home.** The host sends `home`: `bots_state` with no bots and `doodle: false`, a `cursor_leave` per bot,
   and no bot op for the next two seconds.
7. **Empty room.** Everyone leaves; a new client joins a second later and records the number of bot ops in its
   history; it leaves; a third client joins later and sees the same number.
8. **Persistence.** With `doodle` on, stop the server with SIGTERM (exit code 0), start it on the same `DATA_DIR`,
   join: `bots_state.doodle` is true.
9. **Room kinds.** Locking the room sends the bots home (`allowed: false`, `why: 'locked'`); `set_symmetry` to
   `mirror` likewise (`room_kind`); `doodle_on` in a room with a coloring sheet is refused (`room_kind`).
10. **Names.** `rename` to `Pip the bot` and `Paint Bot` is rejected (the roster keeps the old name); `Abbot` and
    `Fern` are accepted.
11. **Public switch.** Join `DOODLE` and draw three ops: no bot op and no `bots_state` for two seconds. Record
    `lastActivity` and the room order from `/api/rooms/public`.
    `PUT /api/admin/bots { publicRoomBots: true }`: bots appear without a restart; while bot ops keep arriving
    and the person stays silent, `/api/rooms/public` shows `users: 1`, `ops: 3`, the same `lastActivity` and the
    same order; `PUT ... false`: bots leave within a second. `PUT { botsPaused: true }` stops a private room's
    bots too.
12. **History cap, public.** With `MAX_PUBLIC_HISTORY=400` and the switch on in `DOODLE`, let the bots add ops
    while the room is under 200, then send people's ops until the cap is passed: a fresh joiner's history holds
    no bot op, and the number of people's ops in it equals the number sent (up to 400). No person's op was
    trimmed to make room for a bot's.
13. **History cap, private.** With `MAX_HISTORY=400` and doodle on in a private room, people's ops pass the cap:
    a joiner's history has 400 ops and still holds the newest bot ops (bot ops are trimmed in their turn, not
    first).
14. **Forged author.** A member sends an op with `userId: 'bot:pip'`: peers receive it with a `u...` id.
15. **Shutdown.** With bots drawing in two rooms, SIGTERM exits with code 0 inside 8 seconds.
16. **Engine off.** With `ROOM_BOTS=off`: no `bots_state` arrives on join, `doodle_on` answers `bots_denied` with
    `off`, `home` is accepted, and `POST /api/bots/messy-room` answers 503.
17. **Fresh state on request.** The host locks an idle room (no bots running); a member's `state` action is
    answered with `allowed: false`, `why: 'locked'`.

`test/messy-bots.integration.mjs` (accounts not configured unless stated)
1. **Phases.** The host sends `messy_start`: `messy_state` arrives with `countdown`, `playing`, `sweeping`, `done`
   in that order; `area` is a square of at most 1600 px inside the page; ops arrive from two ids ending `:messy`
   with colours from `MESS_INKS`; `spots.total > 0`.
2. **Scoring.** The client retraces the mess points it received with eraser ops of size 120: `spots.left` falls
   and its own score row rises; a marker stroke over the mess scores nothing.
3. **Helper.** A solo round with no erasing: the helper row ends above 0 and at or below 45% of `spots.total`.
   A round with five members (five different `userKey`s): the helper row is 0.
4. **Removal.** Before the round the host draws strokes A; during it, a marker stroke B and eraser strokes E.
   After `done` (`result.reload === true`) the client receives a `history` frame: it contains A and B, no `bot:`
   author, and none of E. A new joiner's history is identical.
5. **Joining mid-round.** A second client that joins during `playing` receives `messy_state` with `playing` and a
   history that contains the mess.
6. **Refusals.** Non-host `messy_start`: `not_host`. In `DOODLE`: `not_private`. Locked room: `locked`. During a
   round: `busy`. While a member's wipe countdown runs: `busy`. Straight after a round: `cooldown`. With
   `MESSY_MAX_ROOM_OPS=5` and six ops drawn: `too_big`.
7. **Clear in a round.** The host sends `clear`: `done` with `stopped`, `changed`. `undo_clear` then restores a
   history with no `bot:` author and no round eraser op.
8. **Stop.** `messy_stop`: `done` with `stopped`, `host`; the history has no `bot:` author.
9. **Wipe requests.** A member's `wipe_request` during a round gets `wipe_req_denied` with `game`.
10. **Entry point, unconfigured.** `POST /api/bots/messy-room` returns `{ code, solo: false }`; no file
    `<CODE>.json` exists under `DATA_DIR/.rooms` until someone joins; two guests can join it; the first is host
    and receives `bots_state.invite === true`.
11. **Entry point, accounts configured** (`test/harness/mockPocketbase.mjs`). A `userKey` and no token:
    `{ code, solo: true }`. Joining with the same `userKey` and no token gives `connected` with `isHost: true`
    and `bots_state.solo === true`. Joining with another `userKey` and no token gives `room_blocked` with
    `solo_room` (never `signin_required`). Joining with a valid token and another key gives `room_blocked`.
    Joining with a valid token and the same key gives `connected` with `isOwner: true`, after which
    `bots_state.solo` is false and a second account can join. No `userKey`: 400.
12. **Rate limits.** Seven `POST`s with seven different `userKey`s all succeed (one address, a classroom); the
    seventh `POST` in a row with one and the same `userKey` answers 429.
13. **A game nobody joins leaves nothing.** With `PHANTOM_ROOM_GRACE_MS=1000`: `/healthz` `rooms` rises by one
    after a `POST` and is back within five seconds; a room that was joined once is still there.
14. **Moderation.** A moderator socket (`modwatch=1`) receives `bots_state` at join and can send
    `{ type: 'kick', targetId: 'bot:pip' }`: the bots leave. A flag whose range holds a person's op and bot ops,
    corroborated by a report sent to `POST /api/report` for that room (two guests on one address cannot corroborate
    each other, `server.js:7086`), hides the person's op only; the host alert's `author` is the person; the bots
    leave. At the end of a round the moderator socket receives the same reload the members do.
15. **Wall label.** Post to `/api/wall` with `room` set to a room that holds bot paint: the post in
    `GET /api/wall` has `withBots: true`; from a room without bot paint: `false`.
16. **Rubbing a scribble in progress.** A player sends an eraser op over the points of a mess stroke that has no
    `end` op yet: a second client receives that stroke's `end: true` op before the eraser op, and `spots.left`
    falls by the spots under it.
17. **A crash in a round** (this test sets `MESSY_ROUND_MS=20000`). During `playing`, after eraser strokes E and a marker stroke B and a three-second wait
    (the op log is flushed every 2.5 s), kill the server with SIGKILL and start it on the same `DATA_DIR`. A
    joiner's history contains the pre-round strokes and B, no `bot:` author and none of E.
18. **Reconnect keeps the count.** A guest with `userKey` K scores, drops its socket and joins again with K: its
    score row has the same count and a new `id`.
19. **A round never trims the room.** With `MAX_HISTORY=700`: a round started at 100 ops ends with `stopped`,
    `full` once scripted eraser ops take the history to 444, and a joiner's history still begins with the first
    pre-round op.
20. **Animation switched on mid-round.** The host sends `set_animation` on during `playing`: `done` with
    `stopped`, `changed`, and the members receive `resync`, not a `history` frame.

Also re-run the existing guards because the op path and the timers change: the one-command unit run in
`admin-testing.md` section 2.8, `scripts/history-perf-verify.mjs`, `scripts/shutdown-verify.mjs`,
`test/creative-five.integration.mjs`, `npm run test:family`, `node --check server.js`, `npm run lint`, `npm run build`.

### 10.3 Playwright UI checklist

Run against a scratch build and server (the recipe in `admin-testing.md` section 3), never against port 8787.
Do each item at **375 x 667**, **390 x 844**, **1024 x 768 with touch** (tablet tier) and **1440 x 900**.

Anonymous, accounts not configured:

1. `/rooms` shows `Play Messy Bots`; it opens `/play/messy-bots`; the page's button is fully visible and at least
   44 px tall at 375 px.
2. Pressing it lands in `/join/<CODE>`; after the canvas loads the start card is centred, fully on screen, and
   does not sit under the rooms FAB or the quick bar.
3. `Start the round`: the countdown shows; the view zooms so the **whole play area is on screen**; the eraser
   becomes the active tool in the quick bar at size 120; the HUD does not overlap the rooms FAB (phone) and has
   no horizontal scroll. At 375 x 667 a finished scribble measures at least 70 px across on screen.
4. Scribbles appear; cursors read `... the bot`; rubbing with a finger (touch emulation) lowers `Mess left` and
   raises `You`. Rubbing a scribble that is still being drawn stops that bot and the scribble it left can be
   rubbed out.
5. Pressing Undo during the round shows the toast and changes nothing.
6. At `Time!` the canvas ignores touches until the picture is back. At the end: the end card appears, the
   previous brush and size are back, the canvas shows no mess, a marker stroke drawn during the round is still
   there, something rubbed out during the round is back, and the wallet's activity list shows exactly one
   `Game reward` entry for the round. Undo is empty.
7. `Play again` starts a second round in the same room and finds a play area; `Done` closes the card.
8. Tools, `Paint bots` opens the panel; it scrolls with a finger; the toggle turns bots on; the participants list
   in chat shows `Paint bots (not people)` with one row per bot; tapping a row pans to the bot; the people count
   still reads `1 painting`.
9. `Send the bots home` empties the list. In a second context (a non-host member) the panel shows block B with
   `Send the bots home` and no toggle.
10. In `/join/MAIN` with the admin switch off there is no `Paint bots` button. With it on, the button appears, the
    panel shows block C, and `/live/MAIN` shows the caption once a bot has drawn while its count stays at the
    number of people.
11. `prefers-reduced-motion: reduce`: no confetti.
12. Keyboard at desktop width: the panel and both cards are reachable and closable with Tab and Escape; focus
    returns to the Paint bots button.

Accounts configured (fake-JWT mock, `admin-testing.md` section 3):

13. Signed out: `/play/messy-bots` works, the start card shows the solo line, and opening the same URL in a second
    browser context shows "This room isn't available" (not the sign-in card).
14. Signed in: the created room is owned; a second signed-in context can join and both see the HUD.

Admin:

15. `/admin` Overview shows `Paint bots` with both switches off; flipping the public switch updates the status
    line within 10 s; with a 401 the page returns to the sign-in form.
16. `/watch/<CODE>` lists bots under People with `Send home`; the stroke list names bot strokes.

Motion, judged by a person (the owner disliked the old demo's scanning):

17. Record 30 seconds of doodle mode and one whole round at 375 px and at 1440 px. Every bot stroke is a curved
    line drawn at a steady, human pace with pauses between strokes; no bot fills an area, hatches, or sweeps
    left-to-right-and-back, including the helper and the end-of-round sweep. Keep the two recordings with the
    screenshots.

Capture a screenshot of items 2, 3, 6, 8 and 15 at 375 px and at 1440 px as proof.

---

## 11. Work breakdown and file list

Each step ends with `node --check server.js` (when the server changed), `npm run lint` and the listed tests. No
step depends on a later one, and after every step the server still runs with the feature dark (nothing can start
a bot until step 6).

1. **Identity.** `src/utils/botIdentity.js`; hunks H1 (import), H13, H16. Tests: `bot-identity`, integration item
   10.
2. **Grid.** `server/botCanvas.js`, including `dabExtentOf` and `paintRadius`. Test: `bot-canvas` (the parity
   case is the gate: do not go on while it fails). Re-measure `markOp` cost (5.2).
3. **Shapes.** `server/botDoodles.js`. Test: `bot-doodles`.
4. **Op tail and plumbing.** `appendRoomOp`, `noteTrimmedOps` and the `shedForCap` call site (H7; the method
   itself arrives in step 7 and the call is a no-op until then), H15 with `roomBots` still null,
   `let roomBots` (H3), pure exports of `server/roomBots.js`, `botPrefs` persistence and the crash repair (H4,
   H5, H6), people-only counts (H8, H23). Tests: `room-bots-pure`, then `scripts/history-perf-verify.mjs`,
   `scripts/shutdown-verify.mjs` and `test/creative-five.integration.mjs` to prove the op path is unchanged.
5. **Engine core.** Ticker, job runner, `onPeopleOp` (yield, fold, margin), cursors, `bots_state`, the `state`
   action, `enqueueBotPainting`, `findFreeArea`; hooks H9, H14, H17, H19, H20 (without routes), H24; `SimClient`
   additions. Tests: the yield-order, painting-API, grid-budget and no-side-effects cases of `room-bots-engine`;
   integration item 15.
6. **Doodle mode, private.** Toggle, budgets, `home`. Tests: the doodle, never-over-paint and budget cases of
   `room-bots-engine`; integration items 1 to 9, 13, 14, 16, 17.
7. **Admin switches and public doodles.** `server/siteSettings.js`, admin routes, the `shedForCap` method,
   `AdminPaintBots.jsx`, `LiveAdmin.jsx` hunk. Tests: `site-settings`, the `shedForCap` case, integration items
   11 and 12, UI item 15.
8. **Moderation.** H11, H18, H21; `LiveRoomCanvas.jsx` and `RoomWatch.jsx` hunks. Tests: Messy item 14 (its
   round-end part waits for step 9), UI item 16.
9. **Messy Bots, server.** `server/messyBots.js`, H2, H10. Tests: the round cases of `room-bots-engine`, Messy items
   1 to 9 and 16 to 20.
10. **Studio UI.** `useRoomBots.js`, `RoomBotsLayer.jsx`, `BotsPanel.jsx`, `room-bots.css`, `useMultiplayer.js`
    hunk, `App.jsx` hunks C1 to C10. Tests: UI items 2 to 12 and 17.
11. **Entry point.** `/api/bots/messy-room`, the solo door (H12), `MessyBotsStartPage.jsx`, `Router.jsx`,
    `RoomFinderPage.jsx`. Tests: Messy items 10 to 13, UI items 1, 13, 14.
12. **Honesty extras.** Wall label (H22, `WallPage.jsx`), reward (`economy.js`), spectator caption
    (`PublicWatch.jsx`). Tests: Messy item 15, `game-drops`, UI items 6, 10.
13. **Config and final pass.** `.env.example`, `docker-compose.yml`; the full list in 10.2; `npm run build`.

Steps 1 to 3 are independent of each other. Step 12 can be dropped without affecting anything else. Step 11 can
be dropped too (the game then starts only from the Paint bots panel in a private room); it is the only step that
touches the join gate.

### Files this feature owns (new)

```
src/utils/botIdentity.js
server/botCanvas.js
server/botDoodles.js
server/roomBots.js
server/messyBots.js
server/siteSettings.js
src/hooks/useRoomBots.js
src/components/RoomBotsLayer.jsx
src/components/BotsPanel.jsx
src/components/room-bots.css
src/components/MessyBotsStartPage.jsx
src/components/AdminPaintBots.jsx
test/bot-identity.test.mjs
test/bot-canvas.test.mjs
test/bot-doodles.test.mjs
test/room-bots-pure.test.mjs
test/room-bots-engine.test.mjs
test/site-settings.test.mjs
test/game-drops.test.mjs
test/room-bots.integration.mjs
test/messy-bots.integration.mjs
```

### Existing files this feature touches (for merge planning)

| File | Hunks | Collision risk |
|---|---|---|
| `server.js` | H1 to H24 | High traffic file. H15 (op path) and H12 (join gate) are the two another branch is most likely to touch; H20 sits where other features will also register modules (the Connect feature registers above line 7465, this one below 7467). The Connect hunks are at 44, 166, 5155, 5936, 7464, 7598, 7798, 8214, 8988, 9776, 10133, 10431, 10563, 12775, 12790, 12872 and the homepage hunks at 40 and 12885: none shares a line with H1 to H24. |
| `src/App.jsx` | C1 to C10 | C5 (top of `handleMpMessage`) and C10 (Actions grid) are the likely overlaps. See 6.3 for the other features' lines. |
| `src/hooks/useMultiplayer.js` | 2 lines | The returned object literal; kept to a new last line. |
| `src/utils/economy.js` | 1 function, 2 map entries | Low. |
| `src/Router.jsx` | 1 import (after line 40), 1 branch (before line 204) | Low; the other features edit lines 6, 18, 107, 117 and 171. |
| `src/components/RoomFinderPage.jsx` | 1 line | Low. |
| `src/components/LiveAdmin.jsx` | 1 import, 1 line after 706 | The Connect feature edits the report rows from line 715: nine lines away, no overlap. |
| `src/components/LiveRoomCanvas.jsx` | 2 lines | Low. |
| `src/components/RoomWatch.jsx` | about 20 lines | Low. |
| `src/components/WallPage.jsx` | 1 line after 65 | The Connect feature edits lines 14, 185 to 207 and 372: no overlap. |
| `src/components/PublicWatch.jsx` | about 12 lines | Low. |
| `test/harness/client.mjs` | 2 small additions | Other features may add senders too. |
| `.env.example`, `docker-compose.yml` | after line 42; after line 68 | Chosen so the three features insert at three different places (5.8). |

Not touched: `src/data/bots.js`, `src/components/JamPoster.jsx`, `src/utils/accountDeletion.js`, `src/App.css`,
`src/studio-layout.css`, `HostControlPanel.jsx`, `server/economy.js`, `server/artistRooms.js`, `server/friends.js`,
`Dockerfile`, and every public page and doc listed in section 12.

---

## 12. Copy notes (for the single docs pass after all features merge)

### 12.1 Facts that must be true wherever bots are mentioned

1. Drawesome has four paint bots: Pip, Fern, Momo and Zed. They are computer programs, not people.
2. In a room a bot's name always ends in "the bot", on its cursor, in the participants list and in the game.
3. Bots only draw. They cannot chat, react, vote, send messages or be added as friends.
4. Bots are never counted in "painting" numbers, on any page.
5. Bots only draw on empty space. They do not paint over anyone's drawing, another bot's doodle, or an earlier
   doodle of their own. They also stay off space that was painted and later rubbed out, until the canvas is
   cleared.
6. Bots are scripted. No AI model is involved and nothing is sent to another company.
7. Where bots appear: on the homepage poster; in a private room when its host turns them on; in the featured
   public rooms only while Drawesome has the public switch turned on (it is off unless the owner turns it on, so
   public copy must say "may").
8. A host can send the bots home at any time, and in a private room so can anyone in the room. Drawesome can
   pause every bot at once.
9. Bots stop as soon as the last person leaves a room.
10. Messy Bots is a one-minute clean-up game in private rooms. When a round ends the mess is removed and anything
    rubbed out during the round comes back.
11. An anonymous visitor can play Messy Bots alone. On a site with accounts, that practice room can only be opened
    by the device that created it: nobody else can enter, signed in or not, until its maker signs in on that
    device and so becomes its owner.
12. A Wall post made from a room that contains bot paint is labelled "Painted with Drawesome paint bots".
13. Winning a round gives 3 play Drops, a close round 2, any finished round 1. Play Drops cannot be bought with
    this feature or cashed out.
14. The words "bot", "robot" and "Drawesome" cannot be used in a display name.
15. While Drawesome has public doodles switched on, pictures of those public rooms (lobby thumbnails, replay
    previews, featured pictures) can include bot doodles. Only the room itself and the watch page say which
    strokes were a bot's.

### 12.2 Exact sentences per file

**`src/components/SafetyPage.jsx`**

- Line 29 currently says "The homepage replay uses two drawing bots." Replace with:
  `Pip, Fern, Momo and Zed are Drawesome's paint bots. They are computer programs, not people. In a room their names always end in "the bot"; on the homepage the caption under the poster says they are bots. They never chat, and they are never counted as painters.`
- The same card says anyone with a private room's link or code can join. Add:
  `A Messy Bots practice room opened without an account is the exception: only the device that opened it can enter.`
- Add to the hosts card (line 24): `Hosts can also call the paint bots into a private room and send them home again. Anyone in a private room can send them home.`
- New card, title `Paint bots and Messy Bots`:
  `Paint bots draw small doodles on empty parts of a page and never paint over anyone's art. They are scripted, with no AI. In the Messy Bots game they scribble a mess for you to rub out; when the round ends the mess is removed and anything rubbed out during the round comes back. Paint bots may also doodle in public rooms when Drawesome turns that on; their doodles can then appear in pictures of that room too.`

**`src/components/FaqPage.jsx`**

- Replace the question at line 47 `Who are Pip and Fern?` and its answer with:
  Q: `Who are Pip, Fern, Momo and Zed?`
  A: `They are Drawesome's paint bots: computer helpers, not people. They paint the poster on the homepage, a host can invite them to doodle in a private room, and they play the Messy Bots game. In a room their names always end in "the bot". They never chat, and they are never counted as painters. To paint with other people, choose Join an Art Jam.`
- New question: `What is Messy Bots?`
  A: `A one-minute clean-up game. Two paint bots scribble on the empty space in your room and you rub the mess out with the eraser before time runs out. A helper bot cleans up too. When the round ends, the mess is gone and anything you rubbed out comes back. You can play on your own without an account from the Play Messy Bots page.`
- Line 57 ("...sign in to use friend lists and invite-only rooms...") add:
  `A Messy Bots practice room opened without an account is single-player: only the device that opened it can enter it.`

**`src/components/ParentsPage.jsx`**

- Add to the card at line 16 or as a new card titled `Bots are labelled`:
  `Drawesome's four paint bots are computer programs. Each is labelled as a bot wherever it appears (in a room its name ends in "the bot"), cannot chat or contact anyone, and is never counted as a person in a room. A room host can send them home at any time, and in a private room so can anyone in the room.`
- Line 47 (invite-only rooms need sign-in on a site with accounts) add:
  `The one exception is a Messy Bots practice room, which is single-player and opens only on the device that created it.`

**`src/components/PrivacyPage.jsx`**

- Add near the room data paragraphs (line 39 to 45):
  `Paint bots are part of Drawesome's own server. They use no AI service and send nothing to third parties. Their doodles are stored with the room like any other drawing. A Messy Bots practice room opened without an account stores a one-way code derived from your device's random Drawesome id, only to recognise the same device again; it is deleted with the room. What you draw or type in that room is stored with the room like in any other room, can be seen by Drawesome's moderators, and is deleted when the room expires after it has gone unused (twelve hours at the shortest).`

**`docs/ai-policy.md`**

- New short section `Paint bots are not AI`:
  `Room paint bots and the Messy Bots game use no model. Every doodle is generated on the Drawesome server from a fixed set of hand-authored shapes with seeded randomness. Nothing is sent to a provider, nothing is learned from user art, and no consent version applies. Bots never produce text. This is why they may run in kid_safe rooms, where open-ended generation is excluded.`
- Note for the AI paint buddy's own section: the buddy paints through `roomBots.enqueueBotPainting`, which only
  accepts private (`friends`) rooms and never paints over existing art.

**`MONETIZATION.md`**

- `Messy Bots can credit 1 to 3 play Drops per finished round to the device's local play wallet (ledger source game_earn). It uses no server economy route, no purchase and no payout.`
- `Paint bots and Messy Bots are free for everyone and are not a Jam Pass benefit.`

**`ARCHITECTURE.md`**

- Line 55 (homepage poster bots): add that the same four identities come from `src/data/bots.js` and are used by
  room bots.
- Storage layout list (lines 384 to 420): add `DATA_DIR/.site-settings.json` (`{ version, publicRoomBots, botsPaused }`,
  admin switches) and the room-file key `botPrefs` (`{ doodle, gameRoom, soloKey }`).
- Room model: add `room.bots` (ephemeral `Map`, never counted), the reserved author ids `bot:<id>` and
  `bot:<id>:messy`, and the rule that `userId.startsWith('bot:')` is the only bot test.
- WebSocket protocol: add `bots` (client to server; actions `state`, `doodle_on`, `doodle_off`, `home`,
  `messy_start`, `messy_stop`), `bots_state`, `bots_denied`, `messy_state`, `messy_tick`, and the `room_blocked`
  reason `solo_room`.
- REST: add `POST /api/bots/messy-room`, `GET` and `PUT /api/admin/bots`.
- Modules: `server/roomBots.js`, `server/messyBots.js`, `server/botCanvas.js`, `server/botDoodles.js`,
  `server/siteSettings.js`, `src/utils/botIdentity.js`.
- Invariants: bots never write `room.lastActivity`; `opCount` and the lobby `ops` are people's ops only; in a
  public room bot ops are dropped before people's at the history cap; a bot stroke is closed before a person's op
  that reaches into it is stored; the bots' occupancy grid only fills up (erasers never free it); a Messy Bots
  round removes its own ops when it ends, and at the next load if the server died mid-round.
- Correct in passing: the op tail now lives in `appendRoomOp`.

**`DESIGN-DIRECTION.md`**

- Under "What to avoid" (line 113, fake artists and invented live counts) add the positive rule:
  `Bots are allowed only when they are labelled as bots in their visible name on every surface, kept out of every people count, and unable to keep a room open or lift it in a list.`

**`RUNNING.md`** (operator notes)

- `ROOM_BOTS=off` disables the engine; `/admin` has "Doodle bots in public rooms" (off by default) and
  "Pause all paint bots".
- Deploy check: in a fresh private room, turn the bots on, see one doodle, send them home; never test in a
  community room.

### 12.3 Strings that live in code and need no docs edit

All UI strings in section 2 ship with the feature's own components.

### 12.4 Seen in passing (older than this feature; for the docs and clean-up pass, not fixed here)

- `src/utils/deviceIdentity.js:2` says the device key `drawesome:userkey:v1` is covered by the account-deletion
  wipe, but `src/utils/accountDeletion.js:31-67` does not list it. This feature only reads that key and adds no
  browser key of its own, so its wipe lists are unchanged; the gap should be closed by whoever owns that file.
- `rename_rejected` is sent by the server (`server.js:5718-5723`) and handled nowhere in `src/`.
- `SafetyPage.jsx:24` says a guest host's role "can pass to another painter when the guest host leaves". In the
  code it passes at the next join (`server.js:5132-5134`), not at the leave.

---

## 13. Open questions for the owner (each with the default the implementation uses)

1. **Anonymous play on the account-enabled site.** Private rooms refuse guests there, so "an anonymous visitor
   can play alone" needs an exception. **Default: ship the solo practice room** (it opens only on the device that
   made it, for guests and accounts alike; nobody else can ever enter; unlisted; expires like any unowned room).
   This is the one place where this feature changes who may be in a private room, so it deserves an explicit
   yes. What it gives an anonymous child that they do not have today: a private canvas whose history is kept on
   the server until the room ages out, with the private-room tools (text, fill, picture import, trace photo).
   Nobody else can see it. Alternative: leave step 11 out and send anonymous visitors to sign up, which
   contradicts the decision.
2. **Is the engine on at deploy?** **Default: `ROOM_BOTS=on`**, so private-room hosts get the toggle and the game
   at once; public bots still need the admin switch. Set `ROOM_BOTS=off` in the compose `.env` for a silent first
   deploy.
3. **How many bots, how often.** **Default:** private 3, 2 or 1 bots (for 1, 2, 3 or more people) with 35 to 80 s
   between a bot's doodles; public 2, 1 or 0 (for 1 to 2, 3 to 5, 6 or more people) with 45 to 100 s. All are
   constants at the top of `server/roomBots.js`.
4. **Which public rooms.** **Default: every featured room that is a plain canvas** (MAIN, DOODLE, SPOOKY, SPACE,
   OCEAN, PETS, RAINBOW, CASTLE, MEMEWALL, VIBES, OCCORNER, GRAFFITI). A per-room allowlist in the admin settings
   is a small follow-up if MAIN should be excluded. While the switch is on, those rooms' thumbnails and replay
   previews show the doodles too (7.4).
5. **May one scribble loop over itself?** **Default: yes for a mess stroke** (a scribble is loops, and inside one
   stroke a loop covers nothing); doodles never touch their own strokes, and nothing is ever drawn over paint
   from an earlier stroke.
6. **Undoing eraser strokes at the end of a round.** **Default: every eraser stroke begun during a round is undone**,
   including one a child meant as a real correction. This is what makes "nothing you rub out is lost" true.
7. **Reward.** **Default: 3, 2, 1 play Drops** for win, close, loss; none for a stopped round. Set `drops` to 0 in
   `server/messyBots.js` to switch it off.
8. **Names.** **Default: "Pip the bot"**, and no display name may contain `bot`, `robot` or `Drawesome` as a word.
   An account whose name does is shown under a guest name in rooms.
9. **Test knobs and the env rule.** **Default: only `ROOM_BOTS` goes into `docker-compose.yml`**; the six test
   knobs are documented in `.env.example` as comments and are read only under `NODE_ENV=test`, so they are
   intentionally unreachable in the container. This is a deliberate reading of project rule 6.
10. **Who may send bots home.** **Default:** in a private room, **any member** may send doodle bots home (only the
    host may switch them on, start or stop a round); in a public room only an admin can (featured rooms have no
    host).
11. **Wall label wording.** **Default: "Painted with Drawesome paint bots"**, shown whenever the room named in the
    post holds bot paint at post time.
12. **Doodle time limit.** **Default: none.** Bots stop when their per-room budget or the free space runs out, not
    after a number of minutes without a person drawing.
13. **Round length and play area.** **Default: 60 s** with a 4 s countdown, in a square of up to 1600 px chosen to
    fit an upright phone.
14. **Rubbed-out space.** **Default: bots treat anything that was ever painted as taken until the canvas is
    cleared**, even after it has been rubbed out. It is the price of a guarantee that can be proved; re-opening
    erased space is a follow-up.
15. **Undo during a round.** **Default: disabled with a toast**, because undo is local-only and would bring mess
    back on one screen.

Follow-ups, not in v1: a dedicated public Messy Bots room; a per-room public allowlist; an SEO entry for
`/play/messy-bots`; handling `rename_rejected` on the client; a homepage link to the game (belongs to the
homepage feature); letting a large eraser re-open space for bots; re-electing a guest host when the host leaves.

---

## Appendix A. What was measured or probed [ran]

All in a scratch directory with Node 22.17; a throwaway server was started on an OS-assigned port with its own
`DATA_DIR`, `PB_URL=''` and AI disabled, and stopped after a few seconds (exit code 0).

| Check | Result |
|---|---|
| `src/utils/penPath.js`, `src/utils/symmetry.js`, `src/data/bots.js` import in plain Node | Yes |
| Compact `BOT_DABS` versus `getAuthoringDab()` after `normalizeInlineDab` | Equal for marker, crayon, paint, pencil; 74 to 141 characters instead of about 500 |
| Grid rebuild | 5 microseconds per op: 10 ms for 2,000 ops, 30 ms for 6,000, 58 ms for 12,000 |
| Free-window search on a 67% full grid | 0.2 to 0.5 ms |
| Doodles (300 px box, 7 px spacing, 1.3 px/ms, 240 ms batches) | 99 to 222 points, 4 to 10 ops, 0.8 to 1.5 s |
| Mess scribbles (520 x 380 box) | about 400 points, 10 to 11 ops, 2.3 to 2.5 s, about 3,500 px of line |
| Placement on a 900-op synthetic drawing | 33 doodles placed, smallest gap to people's paint 125 px |
| Eraser scoring | 37 microseconds per 40-point op against 1,800 spots |
| Fallback skin rule | False for `#7ed957`, `#8f5bf0`, `#6b7c93` and the bots' green, blue, cyan and purple inks; true for `#e7472d`, `#ff9f1c`, `#ff5fa2` |
| Guest host election with `PB_URL=''` | First joiner of a new private code: `isHost: true`; second: false |
| Forged author | An op sent with `userId: 'bot:pip'`, `opId: 999999` was relayed with a `u...` id and `opId: 1` |
| Unknown message type | `{ type: 'bots' }` ignored by today's server, socket stays open |
| `/healthz` | `{ ok, rooms, online: { painting, active, watching, sockets, visitors5m } }` |
| Moderation remove by a guest host | Peers receive `{ type: 'history', ops, frames }`; the base layer id is `L0` |
| Wire size | A 42-point marker op with the compact dab is 1,908 characters |

---

## Appendix B. What the review re-checked

[read] means the cited lines were opened at HEAD `1e8e26b`; [ran] means a throwaway script outside the repo.

| Check | Result |
|---|---|
| Every anchor line of H1 to H24 (`server.js`) and C1 to C10 (`src/App.jsx`), and the cited lines in `RoomFinderPage.jsx`, `RoomWatch.jsx`, `LiveRoomCanvas.jsx`, `PublicWatch.jsx`, `useMultiplayer.js`, `LiveAdmin.jsx`, `economy.js` [read] | All correct except two: the moderator handshake ends at `server.js:4784`, not `:4772` (H11), and `earnPaintDropsRef.current` is assigned at `src/App.jsx:11218`, not `:11219`. Both fixed. |
| History mutation sites [ran: grep] | Exactly one `room.history.push` (`server.js:5539`) and one caller of `trimHistoryFront` (`:5544`); every other change reassigns `room.history` and so bumps `historyGen`. The grid's "discard on `historyGen`" rule is therefore complete. |
| `server/catchup.js`, whole file [read] | `sendRoomCatchUp` may be called again on a live socket (a newer call supersedes an older one by epoch); the tail it sends includes ops stored while the frame was being built, the receiver's own included. That is why a stroke in progress at the reload is a problem and why 6.2 aborts it and shields the canvas. |
| Client `history` case, `src/App.jsx:8845-9133` [read] | Clears every layer and replays; only a *buffered local* stroke is skipped; local undo snapshots are not cleared by it. |
| Canvas input [read] | The pointer handlers are on the overlay `<canvas>` (`src/App.jsx:11949-11962`), so a sibling element above it intercepts touches. |
| Buffered commit order [read: stroke-wire map 3, 4.1; `src/App.jsx:8215-8216`] | A brush stroke lands at its `end` op; an eraser cuts per op. Basis for "erasers never free cells" and for closing a bot stroke before a person's op is stored. |
| `dabExtent` for every catalog brush [ran, with `scripts/lab/node-esm-hooks.mjs`] | Across, as a multiple of size: marker 1.00, pencil 1.46, gouache 1.54, crayon 1.70, paint 1.90, glow 2.40, watercolor 2.50, knife 2.50, watercolor-wet 2.69, acrylic 2.75, oil 3.53. Catalog (v2) dabs: at most 2.7 (glow). Worst inline dab the normaliser allows: 18.04 (wash). `strokeBufferPad` caps at 640 px. |
| Legacy segment renderer, `src/utils/brushes.js:1083-1215` [read] | Reach as a multiple of the jittered size: default line 0.665, paint 0.67, pencil 0.54, spray 0.71, crayon 1.05, glow about 1.44, eraser 0.435 to 0.6. |
| Shapes and text, `src/utils/shapes.js` [read] | Shape outline width is `max(1, size)`, unclamped; text is top-left anchored, multi-line, `max(8, fontSize)`, unclamped. |
| Op symmetry [read] | `server.js:5437-5442` normalises whatever `settings.symmetry` a client sends, in any room. |
| Join gate, guest host, auto-claim, device key [read] | `server.js:4921-5134`, `:5098-5101` (a device key already gates drawing on an unsaved sketchbook page). |
| Phantom rooms [read] | `server.js:3011-3026`: a room with no owner, no file, no join and no ops is dropped after `PHANTOM_ROOM_GRACE_MS` (5 min). `issueMentionKey` persists on first join (`:4395-4408`). |
| Room thumbnails [read] | `sweepRoomThumbs` (`server.js:1451-1463`) is keyed on `room.lastActivity`, which bots never write, so bots cannot trigger a thumbnail bake. |
| Flag ladder and moderation helpers [read] | `server.js:7067-7186`, `:7905-8112`. `moderateRemoveOps` uses `resync` in animation rooms (`:8065`), which `finishRound` now mirrors. |
| Shutdown [read] | `server.js:12943-13005`; `stopRoomTimers` runs at `:12974` and `:12987`. |
| Wall meta [read] | `server.js:9369-9375` loads each stored meta whole, so `withBots` survives a restart; `WallPostModal.jsx:71` sends `room`. |
| Account-deletion wipe list [read] | `src/utils/accountDeletion.js:31-67` has no entry for `drawesome:userkey:v1` (see 12.4). |
| The other two specs (`hero.md`, `connect.md`) | No shared message type, store or helper. Shared files and the lines each feature touches are listed in 5.8, 6.3 and section 11; two insertion points that would have collided (`.env.example` after line 74, `docker-compose.yml` after line 88) were moved. |

Not re-run by the review: the measurements in Appendix A (grid build cost, doodle and scribble op counts, scoring
cost, the throwaway server probes). They are quoted as the author reported them.

---

## Review log

Each entry: what changed, and why. Section numbers are those of this document.

**Defects against the owner's hard rules**

1. **5.2 `paintRadius` rewritten; `dabExtentOf` added; parity test added (10.1).** The draft's radius was
   `size x 0.75` plus terms for a few named brushes, with an instruction to "check against `brushes.js` when
   implementing". Measured, the shipped paint, acrylic and oil dabs reach 0.95, 1.37 and 1.76 x size from the
   path, so at larger brush sizes (an oil stroke of size 120 reaches 211 px, the draft allowed for 152 with its
   ring) a bot could have drawn inside the fringe of those strokes. The radius is now derived from a port of the
   client's own `dabExtent`, the legacy renderer's per-brush reach and the stroke buffer's hard edge, and a
   fuzz test ties the port to the real function.
2. **5.2 erasers never free grid cells.** The draft freed a cell when a large eraser covered it, relying on op
   order. A brush stroke lands when its `end` op arrives while an eraser cuts per op, so "paint, then eraser" in
   op order can leave paint on the canvas. The grid is now monotone, which also removes the need to build it in
   op order. Cost: rubbed-out space stays off limits until a Clear (7.4, question 14).
3. **5.4 / H15 a bot stroke is closed before a person's op that reaches into it is stored** (`onPeopleOp` moved
   in front of `appendRoomOp`). In the draft the bot's stroke closed "at its next batch", after the person's op.
   Because strokes land at their `end` op, the bot's paint would then have landed on top of the person's on every
   screen, and in a round a player's eraser would have cut nothing while the server counted the spots as cleaned
   (the HUD would say "clean" over visible mess). This is the most important behavioural fix.
4. **5.3 doodle strokes may no longer meet at endpoints**, and may not cross themselves. Strokes of one job
   share the job's reservation, so only the template test can keep a doodle from painting over its own earlier
   stroke; the draft's exemption allowed exactly that at joints.
5. **5.2 shape, text and image boxes corrected**; a missing-`settings` continuation is handled. Shape outline
   width and font size are unclamped in the client, text is multi-line, an image can have a negative size; the
   draft's boxes under-marked each case.
6. **5.5 the helper and the sweep are stated to trace scribble paths, never raster**; a visual acceptance item
   was added (10.3, item 17). The owner's dislike of scanning motion had no test.

**Robustness**

7. **5.5 `finishRound` finds game ops by author, reassigns history only when something is removed, and uses
   `resync` in an animation room.** The draft reassigned and re-sent the room whenever its id set was non-empty
   (a needless second reload after a clear or undo-clear) and sent a whole-room `history` frame to scene-paged
   clients if the host switched animation on mid-round.
8. **5.4 / 5.5 a round ends itself 256 ops before the cap (`full`)**, checked in `onPeopleOp` and on the tick.
   In the draft this was a side effect of `shedForCap` inside the trim. With that hook now limited to public
   rooms (next entry) a round needs its own guard, and ending before the cap is easier to reason about than a
   repair inside the trim.
9. **5.4 `shedForCap` applies to public rooms only; `noteTrimmedOps` keeps the bot-op count exact** (H7). The
   owner's rule is about public rooms. In a private room, shedding every bot op first would delete a painting
   the AI buddy made for someone ahead of years-old art.
10. **5.4 crash repair: `dropCrashedRoundOps`** (was `dropGameBotOps`) also removes the crashed round's eraser
    strokes. The draft listed "eraser strokes remain after a crash" as a known limit, which broke "nothing you
    rub out is lost" for no good reason: any game-bot op in a stored history proves a crash, and everything
    erased after the first one belongs to that round.
11. **5.4 closing ops are always stored.** The draft relayed a closing op without storing it near the cap, which
    leaves an open stroke in history (it stalls trusted checkpoints for that frame). The 64-op headroom exists
    precisely so closing ops fit.
12. **5.2 / 5.4 one 4 ms grid-building budget per tick for all rooms** (was 3 ms per room). Forty rooms waking at
    once (a restart, the admin switch) would have spent 120 ms of every 100 ms tick.
13. **6.2 the end of a round on the client**: abort the stroke in progress whatever the tool, shield the canvas
    until the reload arrives, clear undo again when it does; `result.reload` added (4.2). The reload's tail
    replays the receiver's own in-flight ops as a remote stroke, and the `done` message arrives before the
    reload, so the draft could double a stroke and could push one more undo snapshot of the mess.
14. **4.1 `state` action.** An idle room has no ticker work, so a lock or a new layer never refreshed
    `bots_state`; the panel now asks when it opens.
15. **4.1 `messy_start` is refused while a member's wipe countdown runs**; start gate lowered from 6,000 to 4,000
    visible ops (the reload is a visible redraw on phones).
16. **4.4 painting API hardened**: nodes capped (40 per stroke, 1,200 per job), sampled one stroke at a time,
    `name` restricted to the caller's fixed strings, `onDone` asynchronous and guarded, `findFreeArea` returns a
    reason. `samplePenPath` costs up to 1,500 steps per segment and the draft had no node limit, so one job from
    a model could block the event loop; a free-text `name` would have let a bot carry words a person chose.
17. **4.1 start actions are refused while shutting down; stop actions always work**, even with the engine off.
18. **5.4 a job reserves its box plus its brush's reach; scribbles get a two-cell ring** (was one cell). A size-34
    crayon reaches 48 px, so with a 25 px ring every stroke that came near the edge of its box would have failed
    its own "is this cell mine" test and been cut.
19. **5.4 a painter job splits a stroke instead of dropping the rest of it** when someone draws beside it (at most
    eight splits per stroke), and yields only for the stroke being drawn, not for its whole area. Otherwise a
    child drawing next to the buddy's picture would cut holes in it.
20. **5.4 after a clear, a bot's closing op is relayed but not stored**, so a freshly cleared room holds no bot op
    and the Wall label (`hasBotPaint`) stays truthful.
21. **5.5 a scribble cut short before a third of its length does not count toward the ten** (24 starts at most),
    so shooing the bots away does not end the mess early.

**Child safety, honesty and abuse**

22. **3.3 / 4.3 / H12 the solo practice room simplified and tightened.** The endpoint no longer reads a token
    (the device key alone decides; a signed-in visitor claims the room on join as today). Every other device,
    guest or account, gets `room_blocked`; the draft sent guests to the sign-in card, which would have led them
    to sign in and then be refused. An owned room is never solo.
23. **4.3 no disk write and no owner at creation.** A never-joined room is now a phantom room, swept after five
    minutes. In the draft every press left a saved room for 12 hours, or 30 days when signed in.
24. **4.3 rate limit: 6 per 10 minutes per device key and 30 per address** (was 6 per address). A classroom
    shares one address.
25. **4.1 any member of a private room may send doodle bots home.** Stopping a bot should not need a host, and a
    guest host who leaves is not replaced until someone joins.
26. **5.1 reserved names also catch `CoolBot`, `Bot3000` and `R0b0t`** (case-change tokens, digits as
    separators).
27. **7.4 / 2.10 / 12 pictures of a public room include bot doodles** while the admin switch is on (thumbnails,
    replay previews, featured pictures). Stated in the admin help text and the copy notes; the draft was silent.
28. **12.2 Safety page sentence corrected.** "Always labelled 'the bot'" is not true of the homepage poster,
    whose tags read "Pip" under a caption that says they are bots.
29. **7.4 local flood fills are lost at the end-of-round reload**, and the Privacy sentence now says the solo
    room's content is stored with the room and visible to moderators.

**Phones**

30. **5.5 play area is a square of at most 1600 px** (was 2400 x 1500), scribble boxes 380 to 480 by 280 to 360,
    ten scribbles, eraser raised to 120 (the slider's maximum). On a 375 px wide canvas the draft's area gave
    70 px scribbles with 4 px lines and a 15 px eraser.
31. **2.3 non-host block shows `Send the bots home`.**

**Merge planning and corrections**

32. **H11 moved to `server.js:4784`; `src/App.jsx:11219` corrected to `:11218`; header branch name corrected.**
33. **`.env.example` and `docker-compose.yml` anchors moved** (after lines 42 and 68): the Connect spec inserts at
    the draft's positions.
34. **`Router.jsx` anchors moved** (import after line 40, branch before the final `else`); **`App.jsx` imports
    after line 160**; the reward no longer needs an economy import in `App.jsx` (the hook imports it).
35. **Test knobs are read only under `NODE_ENV=test`** (5.4, 9), so the deliberate exception to rule 6 cannot
    mis-tune production.
36. **Reasons simplified**: `cleared` and `room_changed` became `changed`; `paused` added.

**Tests added (section 10)**

37. Radius parity and fuzz; grid monotonicity; settings carry; front trim between builder slices; yield order
    (unit and integration); rubbing a scribble in progress; public and private cap behaviour; `full` round;
    animation mid-round; crash repair with SIGKILL; reconnect keeps the count; classroom rate limit; a
    never-joined game leaves nothing; `ROOM_BOTS=off`; the `state` action; unchanged `lastActivity` and lobby
    order while bots paint; painting-API caps; shared grid budget.

**Kept as written** (checked, no change needed): bots outside `room.users`; `bot:` author ids as the only bot
test; the one predicate and its twelve public rooms; `appendRoomOp` as the shared op tail; the one-off removal
versus budgeting argument; `kick` with a bot id as the moderator's send-home; flag attribution (H18); people-only
`opCount`, `ops` and `strokes`; the Wall label; the reward; no new browser key and no per-account store.
