# Drawesome: Architecture

A real-time, paint-together drawing studio for kids and friends, hosted at
**drawesome.art**. Mobile/tablet-first. Self-hosted in Docker behind a Cloudflare
tunnel, no cloud bill, all data on disk.

> New here? Read this file, then [AGENTS.md](AGENTS.md) (how to work in the code)
> and [ROADMAP.md](ROADMAP.md) (vision + what's next). Operational guides:
> [docs/OPS.md](docs/OPS.md) (production runbook), [POCKETBASE_SETUP.md](POCKETBASE_SETUP.md),
> [MOVING.md](MOVING.md), [RUNNING.md](RUNNING.md), [DEPLOY.md](DEPLOY.md).

## The big picture

Three containers, one folder, one domain:

```
                         Cloudflare edge
                               │  (tunnel, token auth)
                    ┌──────────┴───────────┐
                    │   cloudflared (3)    │   container, profile "tunnel"
                    └──────────┬───────────┘
        drawesome.art ────────►│ http://app:8787
        pb.drawesome.art ─────►│ http://pocketbase:8090
                    ┌──────────┴───────────┐   ┌──────────────────────────┐
                    │  app (1)             │   │  pocketbase (2)          │
                    │  Node: SPA + /ws +   │──►│  Google accounts, SQLite,│
                    │  REST, port 8787     │   │  file storage, port 8090 │
                    └──────────────────────┘   └──────────────────────────┘
```

- **(1) app**, `server.js`: a single Node process that serves the built Vite SPA
  (`dist/`), a WebSocket relay at `/ws`, and the REST API. All on one port (8787)
  so one tunnel route covers page + socket.
- **(2) pocketbase**, accounts (Google OAuth), the cross-device gallery, file
  storage. The app validates PocketBase tokens but holds **no secrets**.
- **(3) cloudflared**, the Cloudflare tunnel, in the stack (compose profile
  `tunnel`). Routes the two hostnames at the **service names** `app:8787` /
  `pocketbase:8090`.

**Core drawing works as a guest.** With PocketBase unconfigured (`VITE_PB_URL` /
`PB_URL` unset) the whole app runs fully local + anonymous, drawing, rooms,
coloring sheets, play-money drops all work. On a configured deployment, private drawing prompts, invite-only rooms and
friend lists require a verified account. Accounts also add host powers and
cross-device gallery sync. **Every account feature is env-gated** so
nothing breaks when unconfigured. This is the single most important invariant.

## Frontend (React + Vite)

- **Studio component.** `src/App.jsx` exports `StudioApp`, canvas, tools,
  layers, loop/animation, chat, multiplayer, economy, modals.
- **Route loading.** `src/Router.jsx` owns the `pathname` router and lazy-loads
  the studio and supporting pages. `src/main.jsx` loads shared styles once.
  SPA routing uses `pushState` + `popstate`; switching rooms remounts the studio.
  The homepage masthead (`JamPoster.jsx`) is a canvas poster. Four labelled
  demo bots (the identities in `src/data/bots.js`, shared with the room bots)
  color the headline, then alternate between further headlines and three
  pictures (a marker Mona Lisa and two library coloring pages) replayed from
  stroke plans in `src/data/poster/`, generated offline by
  `scripts/poster/build.mjs`. Fills follow each shape's outline
  (`src/utils/posterStrokes.js`); round scheduling is in
  `src/utils/posterPlan.js`. A visitor can draw on it. It pauses off screen,
  has a pause button, renders only the finished headline for reduced motion and
  the Curator preview, skips pictures under Save-Data, and can be limited with
  `POSTER_PICTURES`. Its random-room CTA goes through
  `/api/rooms/quick-join`, which prefers occupied, joinable public canvases.
- **Canvas** lives in `src/utils/layers.js` (CANVAS_WIDTH 4000 × HEIGHT 2500,
  `MAX_LAYERS` 6). The viewport (`viewRef {scale,tx,ty}`) maps world→CSS px;
  pinch/wheel/hand-tool pan+zoom.
  Animation keeps the same world dimensions and an 8-frame scene cap; new
  animation layer stacks are capped at 3 without discarding existing layers.
- **Components** in `src/components/`: `AccountPanel` (sign-in + account delete),
  `HostControlPanel` (per-room moderation), `ColoringSheetModal` (search 6k+
  sheets), `LiveAdmin` (the `/admin` portal), `WalletPanel`/`StorePanel`/
  `CreatorDashboard` (economy), `MarketingSite`.
- **Utils** in `src/utils/`: `auth.js` (PocketBase auth, lazy SDK),
  `sync.js` (gallery ↔ PocketBase `snapshots`), `economy.js` (play-money wallet),
  `accountDeletion.js` (App-Review-grade delete), `paintSpace.js`, `idb.js`, etc.

## Realtime model, one shared canvas

The defining design choice: **one shared canvas** - everyone paints the same
document, and the LAYER a stroke belongs to is shared state. Every op carries
`op.layerId`; each frame owns an ordered layer stack (id, name, visibility,
opacity, lock) that the SERVER mints and owns, echoing it to every client exactly
like the `frame_*` mutations. Pixels are never uploaded: a client rebuilds each
layer by replaying the ops tagged with its id, which is what makes a reload, a
rejoin and a collaborator agree 1:1. There is no per-user overlay. Migration is
implicit - a room written before this has no layer list, so it materializes one
base layer (`L0`) and its untagged ops land there exactly as they always did.
The server is an op-agnostic relay + store:

- Clients send `{type:'op', op:{kind, ...}}`; the server tags it with the author,
  appends to a capped per-room history (`MAX_HISTORY` 20000 for private rooms,
  `MAX_PUBLIC_HISTORY` 12000 for public ones, public rooms wipe every 3 days
  and are the ones that go viral), and rebroadcasts. Ops are the only WS
  mutation with size caps but, until 2026-09, no rate cap: a per-socket token
  bucket (`OP_RATE_PER_SEC` 30, `OP_RATE_BURST` 120) now bounds how MANY, far
  above a human's ~7 batches/s.
- **Late joiners replay the full history** → they see the whole mural. The
  history frame is served from a per-room cache (`sendHistoryCatchUp`): one
  gzipped `history` frame per variant (member / spectator), shared by every
  joiner that advertised `?gz=1` (the web client does when
  `DecompressionStream` exists; `src/utils/wsInflate.js` decodes it in arrival
  order), plus the ops newer than the frame as ordinary `op` messages. The
  frame is rebuilt lazily once that tail passes `HISTORY_CACHE_TAIL_MAX` (400)
  or the history changed shape, `room.history` is an accessor whose setter
  bumps `historyGen`, and `hiddenGen` tracks moderation hides, so a cap-full
  room costs one stringify+gzip per ~400 ops instead of one per joiner.
  Clients without `gz=1` (old builds, the test harness by default) get text.
- **Minutes-long films (2026-09).** Length comes from time and from cold frames:
  - Timing (`src/utils/filmPlan.js`): a frame HOLDS up to 10s, a scene LOOPS up
    to 20× and carries a camera move (pan/tilt/zoom presets; `scene_set`,
    host-only). `buildFilmPlan(scenes)` is the one flat shot list that studio
    playback, `exportVideo`, `exportProduction` and the storyboard runtime walk.
  - Cold frames (`src/utils/frameRasters.js`): in a server-synced room only the
    active frame ± 2 hold live layer canvases. Other frames keep their own op
    list (bucketed from the scene history, appended for every op sent/received)
    plus a 1600×1000 WebP raster, made from the live pixels when a frame cools,
    or by the offline interpreter on idle. Stepping onto a cold frame allocates
    canvases and replays its ops (`hydrateFrame`); playback/scrub/onion/thumbs/
    exports paint cold frames from a small decoded-raster LRU. Local layer
    stacks flatten when a frame cools (the shared truth is flat). Caps: private
    rooms 60 frames/scene, 40 scenes, 120k ops; the public FLIPBOOK (one scene)
    240 frames (~30s at 8fps), 24k ops; the handshake carries `animMaxFrames`.
    Multi-frame rooms are never front-trimmed on reload (`historyCeiling`) -
    that would erase the first frames. `window.__drawesomeFrames()` is a read-only diagnostic.
  - Export (`src/utils/videoExport.js`): past 90s the muxer streams into Blob
    parts (fragmented MP4 / streaming WebM), bitrate scales to keep a film under
    ~220MB, the soundtrack is muxed (AAC in MP4 where the platform encodes it,
    else Opus), `signal` cancels.
  - Soundtrack (`set_soundtrack`, `/api/audio/:id`, `src/utils/soundtrack.js`):
    one audio file per animation room, stored under `DATA_DIR/.audio` (8MB,
    magic-byte sniffed, name through the text filter), same accountability gate
    as a trace photo (private rooms: any member; public: host of an owned room -
    FLIPBOOK never). Meta rides the handshake, `soundtrack` broadcast and
    `/film`; each client fetches + decodes the bytes. Playback starts the track
    at the scene's film offset and restarts when the looped scene wraps.
  - Rotoscope (`src/utils/videoTrace.js`): a LOCAL video clip (object URL on a
    hidden `<video>`; never uploaded, shared or exported) drawn under the layers
    at the active cel's film time + a user offset; "Cels to cover the clip" adds
    blank frames at the current hold.
  The studio replays in elapsed-time slices (8ms target between operations),
  awaits embedded images in order, and defers scene mutations until catch-up
  finishes. A new connection or unmount cancels the previous replay.
- Stroke points batch at 150ms or 256 queued points; pen-up flushes immediately.
  Ordinary brush settings travel on every batch so erasers and partial-history
  replays remain self-contained. Older settings-less batches are repaired using
  the same author, frame, and stroke identity on the server.
- **Client snapshots remain experimental and disabled by default.** Leave
  `ENABLE_CLIENT_SNAPSHOTS` unset. Validation and invalidation checks do not
  solve the live-pixel/watermark race; enabling requires an authoritative frozen
  operation list and a separate fidelity review. Full history is the default.
- Room persistence is split by cost (debounced 2.5s, write-behind): draw ops
  APPEND to `.rooms/<ROOM>.ops.jsonl`; the history base `.rooms/<ROOM>.history.json`
  is rewritten only when the history was reassigned (clear / wipe / restore /
  moderation remove) or the log passes `OPLOG_COMPACT_OPS` (2000); everything
  else (owner, title, chat buffer, frames…) lives in the small `.rooms/<ROOM>.json`.
  Before the split a chat line, a join (mention key) or a leave (engagement
  seconds) re-stringified and rewrote the whole multi-MB mural. Boot merges
  base + log (ops newer than the base's last opId) and trims to the cap; a
  legacy file with `history` inline still loads and migrates on its first save.

### Op kinds (the `op` payload)
`draw` (incremental brush points keyed by `strokeId`), `shape`, `text`, `image`.

## Brush engine (`src/utils/brushes.js`)

Every `draw` op is replayed by three consumers, the studio's local stroke,
the studio's remote strokes, and `opReplay.applyOp` (history, spectators, film
export), and **all three must land byte-identical pixels, forever**: room
history is a stored op list, so an engine change that repaints an old op
repaints every mural on the server. The rules that follow from that:

- **Versioned strokes.** Ops without `v` are the pre-2026 legacy segment path
  (`drawBrushSegment`, verbatim). `v: 2` resolves a dab through the static
  `brushCatalog`; `v: 3` carries its own sanitized inline dab
  (`normalizeInlineDab`, strict clamps, a hostile op degrades to a bounded
  brush) embedded at pen-down from `NATURAL_DABS`, so editing that table only
  changes NEW strokes. Old shape branches are frozen; a new look is a new
  shape id.
- **One entry builder.** `makeStrokeEntryCore` decides the stroke buffer
  (`strokeBuffer.js`, bbox-capped at 2048², overflow = commit + restart), the
  dab renderer (`makeStrokeRenderer`: per-stroke walk state so wire batching
  can't move dabs; dice from `pointRand(seed, x, y)`), the commit passes, the
  pad and the commit composite (`getStrokeComposite`: multiply for marker /
  pencil / watercolor under a luma guard) for every consumer.
- **Sprite dabs** (`brushSprites.js`): the v3 shapes (wash, graphite, wax,
  softOval, matte, loaded, halo) are ONE `drawImage` of a fixed-seed 128²
  atlas variant per dab, tinted through a pre-allocated 32-slot ring. Atlases
  are built from integer / polynomial / sqrt math only (no libm, no
  rasteriser), so every client builds the same bytes; formulas are immutable
  once shipped. Prebuilt in idle time after the studio mounts (one piece per
  idle slice, deferred while a pointer is down), released on unmount / hidden.
- **Pigment mixing** (`pigment.js` + `paintMix.js`, dabs with `mixModel`
  `"km"` or `"vivid"`): a dab's color is a Kubelka-Munk mix of what the
  bristles carry and the paint under it (sampled from the 1/8-scale layer-0
  mix map, `mixMap.js`). `"vivid"` (the presets since 2026-11-28) keeps K-M's
  hue and lightness but lifts the chroma back toward the inputs' own in
  OKLab, so complementary mixes go brown instead of gray; its color math uses
  no `Math.pow`, `cbrt` or trig (literal sRGB tables in `srgbTables.js`,
  frozen data: never regenerate them), so every engine computes the same
  bits. `"km"` and every `"vivid"` constant are frozen for the strokes already
  saved. Sample-free brushes (marker, ink, pencil, crayon, dry watercolor,
  glow) never touch the map; watercolor mixes by its multiply glaze instead.
- **Brush physics** (Stage 5, dab fields that default 0/off so pre-Stage-5
  ops render byte-identical): `tilt` steers a sprite dab with the pen's lean
  (the wire has carried integer tilt as `tx`/`ty` since Stage 3; touch / mouse
  / old ops read lean 0 and paint the pre-tilt stroke), `splay` spreads the
  `loaded` bristle fan with pressure, `charge` drains the wash's water
  reservoir with distance walked (flow fades, dry tooth appears, the commit
  bleed scales with the stroke's average wetness), `diffuse` swells + blooms
  a wash dab that lands on sampled paint (wet-into-wet). All are pure
  functions of the op's points + dab params + the mix-map sample, the same
  determinism class as the Stage-3 pigment mixing.
- **Commit passes** (`prepareStrokeCommit`, order frozen: end → bleed → wet
  edge → impasto → granulation → grain) run inside the buffer before its single
  opacity-stamped commit, on the renderer's **ink bbox** (a tracked superset of
  the stroke's pixels) rather than the whole allocated buffer, pixel-identical
  and several times cheaper on CPU-raster canvases (iPad Safari).
- **Smudge / Blend** (brush id `smudge`, private rooms; `settings.v >= 3` +
  `settings.smudgeMode` "drag" | "blend", one `normalizeSmudgeSettings` for every
  consumer; ops without `v` keep the legacy square sample-and-drag verbatim).
  Both modes copy the dab rect layer 0 → 256² scratch → layer (never a
  self-referential `drawImage` of the 4000×2500 layer, ~8 ms per dab), feather
  it with the soft mask, and land in a stroke buffer sampled from the
  PRE-stroke paper (a live re-sample on a transparent layer recycles its own
  deposits and saturates). Drag carries a fading load of what the finger
  touched on a shared 128² pad; Blend redeposits a box-pyramid blur in place.
  A v3 smudge past a remote consumer's 4-buffer cap is skipped (documented
  with the symmetry-copies divergence below).

**Lab + golden workflow** (`scripts/brush-lab.mjs`): headless Chromium runs
strokes / mixing / determinism / timing / pen-up-pop scenarios and a static
guard on the per-dab hot path (no readbacks, filters, allocation). The golden
gate: `scripts/lab/golden-ops.json` is a frozen op fixture (generated by
`scripts/lab/make-golden-ops.mjs`; `--check` proves the committed file matches
the generator and runs inside every golden run), replayed group by group
through `replayFrameOnto` and SHA-256'd against `scripts/lab/golden.json`.
`node scripts/brush-lab.mjs --golden` must pass before any engine change
lands; `--golden-record` re-baselines, and only groups whose ops legitimately
changed may move (the Stage-0 groups never do). `scripts/sprite-lab.mjs`
checks the atlases (build math, determinism across builds, tint-ring
allocation, rim contrast). The engine is not allowed to add jank to the canvas
for any feature: the lab's timing tables are the budget.

**Known divergences** (local vs remote / replay; bounded, documented, and
pinned by goldens where noted rather than fixed):

- Wet / smudge / goo renderers sample and displace LAYER 0 directly (the 1/8-scale
  `mixMap` mirror is layer-0 only), so those brushes stay layer-0-only and a room
  in `fun` mode is collapsed to a single layer by the server. Source-over
  brushes on a layer above 0 now replay on that same layer everywhere, so the old
  "multiplies over different pixels remotely" class is gone.
- A stroke with no end marker (a legacy client, one cut off by a wipe) commits
  into layer 0 of its frame whichever layer it was tagged with - the edge the
  flat consumer always had.
- Remote / replay consumers cap concurrent buffered strokes at 4
  (`MAX_STROKE_BUFFERS` / `REMOTE_BUFFER_CAP`); a symmetry stroke with ≥ 5
  copies keeps every copy buffered locally but replays copies 5+ on the legacy
  direct-segment path (no dabs, no passes). Pinned by the `symmetry-radial8`
  golden.
- Symmetry + a stroke long enough to overflow the buffer + copies that
  overlap: the local studio banks each copy's chunk the instant that copy
  overflows, in copy order per point, while a replay consumer expands the op
  into per-copy strokes and walks them batch by batch, so overlapping chunks
  can commit in a different order (source-over shapes only).
- Non-hex color strings: the legacy vector branches paint whatever the canvas
  parses, but sprite shapes tint through `parseColorRgb`, whose fallback is
  near-black, deterministic on every consumer, just not the legacy color.

### WebSocket protocol (`/ws?room=CODE&token=…`)
The optional `token` is a PocketBase access token; the server validates it to
learn the user's identity. Message `type`s:

| Client → Server | Server → Client |
|---|---|
| `op`, `cursor`, `chat`, `ping` | `connected`, `userList`, `userJoined`, `userLeft` |
| `set_sheet` (coloring sheet) | `op`, `cursor`, `cursor_leave`, `history`, `clear`, `sheet` |
| `rename` (own name/color) | `chat`, `pong`, `room_full` |
| `clear`, `undo_clear` | `room_state` (locked), `room_renamed`, `role_changed` |
| `wipe_request` (+`sheetId`), `wipe_vote`, `wipe_cancel` | `wipe_req` (live countdown/vote, or `null` + `ended`), `wipe_req_denied` |
| host: `lock`/`unlock`/`kick`/`mute`/`rename_room`/`promote`/`demote` | `muted`, `kicked` |

**Wiping the mural.** A member's Clear is a *request* (`startWipeRequest` in
`server.js`, UI `src/components/WipeCountdown.jsx`): alone → 10s countdown; two
people → 30s countdown; three or more → a 30s room vote that passes only if more
than half the people in the room say yes (people = account > device key > socket,
so two tabs are one vote). The asker can cancel until the last 3s. Member wipes
keep the chat and can't be "brought back" by members. A bare `clear` from a
non-host is treated as a request too; a host's Clear (host panel), the Draw &
Guess drawer's own turn, and flipbook per-frame clears stay instant. A
moderator's Wipe (`moderateResetRoom`) is a reset, mural, sheet **and** chat,
as if new, that only the moderator's Undo can restore (the `.chatlog` audit
trail is never touched). All paths share `wipeMural`.

Client hook: `src/hooks/useMultiplayer.js` (`useMultiplayer(roomId, onMessage,
token)`), returns `send*` emitters + `disconnect()`.

### Advent Calendar 2026 and the winter season

`server/advent.js` (routes, release guard, generation queue + 15-minute tick, inbox
import, publish/hide/replace, SEO for `/advent/N`, the season attribute on `<html>`),
`server/adventStore.js` (`DATA_DIR/advent/`), `server/adventPrompts.js` + the
owner-editable `server/advent2026.json` (25 days; server only, never imported under
`src/`), `scripts/advent-generate.mjs` (CLI, dry run by default). Client: `/advent` and
`/advent/<day>` (`AdventPage`, `AdventDoor`, `adventWraps`), the homepage `SeasonBanner`,
`SeasonEffects` + lazy `SeasonSnow` (homepage, `/advent` and info pages only), all driven
by `src/data/season.js` and `src/data/advent.js`. Rule: the server never sends anything
about day N before Dec N 00:00 in UTC+14 (`releaseAtMs`); doors open on the visitor's
local date. Studio sheet id `advent:N` (`/api/advent/days/N/sheet.png`), refused by
`set_sheet`/`wipe_request` until the day is released, published and not hidden.
Generation reuses `generateColoringPage` with an `artDirection` and both image reviews;
`ADVENT_AI_ENABLED`, `ADVENT_BUDGET_USD` (default $15), `ADVENT_MODEL`. Spec:
[docs/specs/advent.md](docs/specs/advent.md).

### Paint bots and Messy Bots

`server/roomBots.js` (engine: one ticker, job runner, `enqueueBotPainting`),
`server/messyBots.js` (the round), `server/botCanvas.js` (occupancy grid),
`server/botDoodles.js` (doodle and mess shapes), `server/siteSettings.js`
(admin switches in `DATA_DIR/.site-settings.json`: `publicRoomBots`,
`botsPaused`, and the advent's `seasonOverride` auto/on/off, which never reaches the bots), `src/utils/botIdentity.js`. Bots live in `room.bots` (an
ephemeral `Map`, never in `room.users`) with author ids `bot:<id>` and
`bot:<id>:messy`; `userId.startsWith('bot:')` is the only bot test, and stroke
ids starting with `bot-` are a bot's alone. Persisted room key: `botPrefs`
(`{ doodle, gameRoom, soloKey }`). Messages: `bots` (client to server; actions
`state`, `doodle_on`, `doodle_off`, `home`, `messy_start`, `messy_stop`),
`bots_state`, `bots_denied`, `messy_state`, `messy_tick`, and the
`room_blocked` reason `solo_room`. REST: `POST /api/bots/messy-room`, `GET` and
`PUT /api/admin/bots`. Invariants: bots never write `room.lastActivity`;
`opCount` and the lobby `ops` count people's ops only; in a public room bot ops
are dropped before people's at the history cap; a bot stroke is closed before a
person's op that reaches into it is stored; the occupancy grid only fills up
(erasers never free it); a Messy Bots round removes its own ops when it ends,
and at the next load if the server died mid-round. `ROOM_BOTS=off` makes the
engine inert.

## Identity, ownership & host control

- **Client** `auth.js`: lazy-loads the PocketBase JS SDK, Google OAuth
  (`authWithOAuth2`, Safari-safe popup), normalizes to a `session {access_token,
  user:{id,...}}`. `getSession`/`onAuthStateChange`/`signInWithProvider`/`signOut`.
- The session's `access_token` rides the `/ws` URL. **Server** validates it in
  `server/pocketbaseAuth.js` via `POST {PB_URL}/api/collections/users/auth-refresh`
  (raw `Authorization` header, no secret) → `{profileId, displayName}`. Fails
  closed to anonymous.
- **Studio join waits for a stored sign-in** (`hasStoredSession` in `auth.js` +
  `useMultiplayer`'s `enabled` flag): with a `pocketbase_auth` record present
  the room socket opens only once the session has loaded (5s fallback), so a
  signed-in person never joins a private room as a guest first (that raced
  into the sign-in gate = the "sign in → back to sign in" loop). The gate
  clears on `connected`, its exits carry `return=/join/CODE`, and the server
  flags `tokenRejected` so a stale token gets "sign in again".
- **My rooms**: `GET /api/me/rooms` (Bearer) → rooms the account owns/co-hosts
  or has been in (analytics visits), newest first, with liveness, size and the
  person's OWN last chat line; `/api/me/rooms/:code/thumb` serves a card
  picture only for a room in that list. UI: `MyRooms.jsx` on `/rooms` (where a
  log-in lands) and in the studio's Rooms modal. Derived from existing stores
  (analytics, `.chatlog`, room files), nothing new to wipe on deletion.
- **My studio** (`/me`, `MyStudioPage.jsx`, where a log-in lands and where the
  nav's signed-in link goes): the person's plan (Jam Pass status, Stripe portal),
  My boards (`MyRooms`), saved artwork (`/api/artworks`, download and delete)
  and friends and invites (`/api/friends`). An invite link is
  `/friends?add=<friend code>`; it survives sign-up through `safeSignInReturn`
  and pre-fills the request. Signed out or unconfigured, the page shows this
  device's rooms and device-saved art. It reads existing stores only.
- **Room ownership**: the first signed-in user to enter an unowned room becomes
  `ownerProfileId` (persisted). Owner + `coHosts` = hosts. Host-only WS actions
  (lock/clear/kick/mute/rename/promote) are enforced **server-side** behind
  `isHost(room,user)`. Hardened: kick adds a short `kickedProfiles` ban, mute is
  bound to `mutedProfileIds` (survives reconnect), and a locked room **auto-unlocks
  when the last host leaves** (no bricked canvases). Only the opaque profile id is
  persisted, never a display name (PII).
- **Jam Pass entitlement**: Stripe webhooks maintain an atomic, event-deduplicated
  profile-to-subscription mapping in `.billing.json`. Access is bounded by the
  last paid-through time (plus a short configured past-due grace), reconciled
  against Stripe. A subscriber paints ad-free in any drawing room. Every
  invitee in a subscriber-owned `friends` room inherits ad-free painting and
  postcard export. Entitlement changes update the connected members’ personal
  `adFree` and room-wide `familyRoom` flags. Account deletion durably queues failed Stripe
  cancellations and retains only a short-lived one-way profile hash after
  cleanup so late webhook retries cannot recreate erased mappings.
- **Two orthogonal trust tiers**: site-wide `ADMIN_KEY` (the `/admin` REST portal)
  and per-room host (profileId). Admins outrank hosts. The key also opens the
  **glass room** (`/watch/<code>`, WS `?modwatch=1` + a first-frame
  `{type:'mod_auth'}`, never a URL param): a moderator socket that lives in
  `room.mods` instead of `room.users`, so it is invisible to the room's roster,
  headcount, beacons and analytics, works in PRIVATE rooms, and is allowlisted to
  moderation actions only, it cannot draw, chat or impersonate. Moderation
  actions themselves are shared with the host paths (`moderateClear`,
  `moderateHideOps`, …) and attributed to "a moderator". See
  [docs/CONTENT_MODERATION.md](docs/CONTENT_MODERATION.md) §7.

## Coloring-sheet library (6,294 sheets)

- Source PNGs (transparent line art) live in `coloring-library/full/`
  (~1.2 GB, git-ignored, a Docker volume). `scripts/prep-sheets.mjs` moves them
  there, generates 256px webp thumbnails (`thumbs/`), and builds `index.json`
  ({id, title, searchable text}) **straight from the descriptive filenames, no AI
  classifier**.
- Server static-serves `/coloring-sheets/full` + `/thumbs`; `GET
  /api/coloring-sheets` returns the index (client searches in-browser);
  `GET /api/coloring-sheets/today` = Today's theme (admin pick → holiday match →
  daily rotation); `POST /api/admin/sheet-theme` sets it.
- Studio: `ColoringSheetModal` (search/grid/preview/Add). A room has **one**
  active sheet; changing it clears the canvas (confirm). Library sheet ids are
  prefixed `lib:` in the `set_sheet` protocol and loaded as static PNGs.
- Private room owners with Jam Pass can also request an AI coloring page at
  `GET|POST /api/rooms/:code/ai-coloring`. The Node server checks a submitted
  scene description through OpenRouter, generates one image, reviews the
  raster and converts it to black ink on transparency. The owner can preview
  the page before sharing it through the room's sheet/wipe flow. Site
  moderators can inspect previews and applied sheets at `/admin#ai-coloring`.
  AI access requires a signed-in owner and a positive Stripe invoice payment
  covering the current Jam Pass period. The ordinary subscription grace period only
  applies to other benefits. Each provider call and delivery rechecks access.
  A signed-in invitee can paint on the owner's applied page while that paid
  period lasts. A billing update or expiry hides the outline and preserves
  strokes. The server resumes the selected outline when paid coverage returns.
  Applied `ai_` sheets load through the authenticated `/api/sheets/:id`
  route with an explicit room code when reused. My Coloring Book at
  `/coloring-book` lists the owner’s saved originals and colored versions via
  `/api/me/coloring-book`. Both survive room closure. Moderator takedowns and
  account erasure cascade to the private book. Assets and monthly accounting live under `DATA_DIR/.ai-coloring`
  and are scrubbed on account erasure. See [MONETIZATION.md](MONETIZATION.md#custom-coloring-pages)
  for the runtime flags and Jam Pass allowance.

## Economy, play-money only

`economy.js` is a local-first wallet (IndexedDB `economy:v1`). `PLAY_MONEY_ONLY =
true`: **Drops are earned by painting** (`earnDropsForPainting`, throttled), spent
on cosmetic items. The real-money rails (in-app purchase catalog, $-equivalence
display, creator payouts, tips-as-cash) are **OFF and must stay off**, real money
+ minors = app-store/COPPA/money-transmission obligations. See [ROADMAP.md](ROADMAP.md).
Messy Bots credits 1 to 3 play Drops per finished round to the device's local
wallet (ledger source `game_earn`); it uses no server economy route.

## Storage layout

All mutable server state lives under **`DATA_DIR`** (default `.data/` inside the
app dir, never the app dir itself, so chat logs and the admin key are not one
careless `express.static` away from being served; a pre-existing root-level
layout is moved across on boot. `/data` in Docker) so one volume persists
everything:
- `.rooms/<ID>.json`, per-room meta: owner, coHosts, locked, mutes, sheet, chat
  buffer, `opCount`/`savedAt` (the idle sweep reads these instead of parsing art).
  `.rooms/<ID>.history.json`, the op history base; `.rooms/<ID>.ops.jsonl` -
  ops appended since (see "Realtime model").
- `.friends.json`, opt-in friend nicknames, codes, requests, and accepted pairs with
  shared room codes. Account erasure removes the profile and its relationships.
- `.artworks/<key>.json`, anonymous per-device saved art (capped `MAX_SAVES`).
- `.sheets.json`, admin-uploaded custom sheets. `.sheet-theme.json`, today's pick.
- `.admin-key`, `.reports.json`, `.metrics.json`, `.analytics.json`.
- `.contact-inbox.json` holds messages from the public `/contact` form for up to
  90 days. Only the authenticated `/admin#contact` inbox can read, resolve, or
  delete them. A short-lived, server-verified human check protects submissions
  and the direct email address reveal on the same page. Direct email opens
  the visitor's email app. The private inbox works independently of mail
  delivery and PocketBase.
- `.admin-totp.json` (2FA secret + hashed recovery codes + replay counter, see
  `server/adminAuth.js` and RUNNING.md) and `.admin-sessions.json` (hashed
  admin session tokens with expiry). Once the first exists, `x-admin-key` must
  carry a session token from `POST /api/admin/login`, never the raw key.
- `.presence.json`, site presence for /admin's "Who's on" (server/presence.js):
  hashed device keys (ip|ua, no PII) with last-seen / last-painted /
  last-watched stamps plus per-minute event buckets, 36h deep, so "today so
  far" survives a deploy.
- `.billing.json`, opaque Stripe ids, Jam Pass paid-through state, processed
  webhook ids, pending cancellation retries, and adult-attestation version,
  keyed by the PocketBase profile id. Card data and billing email never enter
  this store.
- `.chat-check.json` (0600), the AI chat check's spend ledger
  (`server/chatCheckStore.js`): this and last UTC month's spend in micro-dollars,
  the crash-safe block reservation, today's share, the 50/80/100% alerts already
  sent, daily totals, and per-account daily check counts under
  sha256(`chat-check:` + profile id). Account erasure removes the row. Created by
  the first check; never without the dedicated key.
- `.inbox/` (0700; files 0600), the account inbox (`server/inbox.js`, only with
  `INBOX_ENABLED` and accounts): one file per account (first 32 hex of a hash of the
  profile id) with mentions from private rooms and friends' room invitations, at
  most 100 items, 30 days; `away.json`, the 14-day roster of who was in which
  private room. Friend requests and messages are read live from their own stores.
  Erasure removes the account's file and rows and renames it in others' items.
- `.legal-holds/<reportId>.json` (0600, `server/legalHolds.js`), reports a
  moderator preserved (with copies of their evidence and doodle images), the
  reason, the expiry and any CyberTipline report number. Exempt from account
  erasure by design; deleted by a daily sweep when they expire (a year for a
  CyberTipline report).
- `advent/` (0700; files 0600), the Advent Calendar 2026 (`server/adventStore.js`):
  `state.json` (the one index: per-day status, published revision, candidates, hidden,
  and the event's spend ledger with a crash-safe reservation), `pages/` (four files per
  published revision: `sheet.png`, `page.png`, `view.webp`, `thumb.webp`), `candidates/`
  (outlines waiting for review, at most 8 a day) and `inbox/` (the drop folder of
  `scripts/advent-generate.mjs`; the server imports it on every tick). Site-authored, no
  identity and no account rows, so nothing to cascade on account erasure.
- `.my-sketchbooks/` (0700; files 0600), personal sketchbooks (`server/mySketchbook*.js`,
  only with `SKETCHBOOK_ENABLED` and accounts; docs/specs/sketchbook.md 15):
  `books/<ownerKey>.json` (first 32 hex of sha256(`msb:` + profile id); the handle,
  title, consent, name check and the ordered pages with their check and moderation
  state), `img/<2>/<imageId>.{full,view,thumb}.webp` (metadata-free re-encodes, random
  128-bit ids), `quarantine.json` (hashed released handles; a moderator's reset is
  permanent), `check-ledger.json` (the image check's spend, per-account rows hashed),
  `secret` (the reporter-hash HMAC key). Account erasure removes the book, every file,
  the ledger row and the report evidence of its pages, and quarantines the handle.
- `email/` (0700; files 0600, `server/email.js`, only once `EMAIL_ENABLED` and
  `RESEND_API_KEY` are set): `log.json`, day and month counts by kind, the sends of
  the last 90 days (500 at most: recipient, subject, Resend id, status), welcome
  marks for 7 days and when email was first switched on; `accounts.json`, accounts
  that signed in while email was on (address and name, for the /admin composer),
  dropped after 180 days without a sign-in. Erasure removes the account's rows.
  See [docs/specs/email.md](docs/specs/email.md).
- `.chatlog/<CODE>.jsonl`, the moderation audit log of room chat, now trimmed to
  the last 90 days per line in every room. A line refused for personal
  information or contact details is written with `message: null`.

Separate, large, read-only: **`coloring-library/`** (its own volume). PocketBase
data: **`pb_data/`** (its own volume). All three folders are git-ignored.

## REST endpoints (server.js)
`/healthz` (liveness + an aggregate `online` headcount: painters, spectators,
sockets, devices seen in 5 min; what the host's hp* monitors read);
`/api/friends` (verified account, opt-in profile and mutual requests);
`/api/artworks` (CRUD, anon device key); `/api/report` (public);
`/api/admin/auth-mode` + `/api/admin/login` + `/api/admin/logout` (2FA session);
`/api/admin/*` (session-gated: rooms, reports, sheets, metrics, presence
(now / 30m / 4h / today windows), sheet-theme);
`/api/sheets` (custom uploads); `/api/coloring-sheets` + `/today` (library);
`/api/billing/config|me|checkout|checkout/confirm|portal|webhook` (env-gated
Stripe Jam Pass plan); `/api/admin/billing` (non-secret billing health and retry
counts behind the admin key);
`/api/admin/chat-check` (+ `/try`, `/cooloff/lift`; the chat check's state, spend,
alerts, latency and one test check, `server/chatCheck.js`);
`/api/admin/reports/:id/preserve` + `/api/admin/legal-holds[/:id]` (legal holds);
`/api/inbox`, `/unread`, `/read`, `/items/:id` (+ `/report`), `/invite`, `/prefs`
(the account inbox, 503 `inbox_disabled` when off);
`/api/sketchbook/...` (singular: personal sketchbooks, `server/mySketchbookRoutes.js`; owner
routes under `/me`, public `/u/:handle`, `/u/:handle/pages`, `/img/:imageId/:variant` checked
live on every request; 404 except `/config` unless `SKETCHBOOK_ENABLED=true`) +
`/api/admin/sketchbook/...` + `/sketchbook-card/<handle>.jpg` (link preview). The October
books keep `/api/sketchbooks` (plural; closed to new books and pages since 2026-11-29, see
docs/specs/october-event-retired.md);
`/api/admin/email` (+ `/accounts`, `/preview`, `/send`, `/test`, `/refresh-status`;
Resend sends and limits, `server/email.js`, 503 `email_disabled` when off);
`/coloring-sheets/full|thumbs/*` (static). SPA fallback 404s on `/api/` +
`/coloring-sheets/` misses.

## Build & deploy

- **Dev**: `node server.js` runs the local API on port 8787. In a second
  terminal, `npm run dev` serves the site on port 5175 and proxies `/api`,
  `/ws`, and `/coloring-sheets/` to the local server.
- **Prod build**: `npm run build` → `dist/`, served by `server.js`.
- **Docker**: `Dockerfile` (Node app, multi-stage; bakes `VITE_PB_URL`),
  `pocketbase.Dockerfile` (binary), `docker-compose.yml`. `docker compose
  --profile tunnel up -d --build` = app + pocketbase + cloudflared.
- **Production**: a Hostinger VPS (`/srv/drawesome`) runs the compose stack
  from images built on the dev machine and shipped by `ops/deploy-vps.sh`
  (it never builds there). Runbook: [docs/OPS.md](docs/OPS.md).
- **Portability**: the project folder *is* the app, copy it (with `.env` +
  `pb_data`/`app_data`/`coloring-library`) to any Docker host. Tunnel token, DNS,
  and Google OAuth are account-side (cloud), not machine-bound. See
  [MOVING.md](MOVING.md).

## Key files map
| Path | Role |
|---|---|
| `server.js` | Node: WS relay + static host + REST + room persistence + coloring lib |
| `server/pocketbaseAuth.js` | Validate a PocketBase token (secret-free) |
| `src/App.jsx` / `src/Router.jsx` | Studio (`StudioApp`) / lazy pathname router |
| `src/utils/replayQueue.js` | Ordered, cancellable history slices |
| `src/utils/penPath.js` / `penEdit.js` / `penGuide.js` | Pen path: sampling (shared with the server), editing model, guide drawing |
| `src/hooks/useMultiplayer.js` | WS client + host emitters |
| `src/utils/auth.js` / `sync.js` / `economy.js` / `accountDeletion.js` | Account, gallery sync, play-money, delete |
| `server/mySketchbook*.js` | My sketchbook: pure rules and views, store, image pipeline (sharp), the AI check (provider + queue/ledger), routes |
| `src/components/MySketchbookViewer.jsx` / `MySketchbookPage.jsx` / `Loader.jsx` | `/ist?=<handle>` viewer, `/me/sketchbook` owner page, the Drawesome loader |
| `src/utils/istUrl.js` / `mySketchbookPreload.js` / `uploadPrep.js` / `qrCode.js` | The `/ist` address (shared with the server), the image planner, on-device photo prep, the QR generator |
| `src/components/*` | AccountPanel, HostControlPanel, ColoringSheetModal, LiveAdmin, economy panels |
| `scripts/prep-sheets.mjs` | One-time coloring-library build (thumbs + index) |
| `docker-compose.yml` / `Dockerfile` / `pocketbase.Dockerfile` | The stack |
| `backend/supabase/` | **Legacy** Supabase schema (reference only, we use PocketBase) |
