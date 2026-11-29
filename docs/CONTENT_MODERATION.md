# Content Moderation + Multiple Public Rooms: Architecture Contract

Status: **built + verified** on branch `content-moderation` (server: 6/6 in
`test/harness/run.mjs`; text filter: 40/40 in `server/moderation/textFilter.test.mjs`;
SPA build + studio smoke green). The image detector is **NSFWJS (MobileNetV2)**,
bundled (no external fetch) and lazy-loaded in the worker only for elected
watchers, verified loading + scoring in a real browser worker. The heuristic
remains as an automatic fallback if the model can't load. An admin-opt-in
cloud-escalation tier is still a possible future add-on.
This is the single source of truth for the feature. Server code, client code, the
test harness, and every subagent build against the names and rules below. If an
implementation disagrees with this doc, the doc wins (or the doc is updated first).

> Read [ARCHITECTURE.md](../ARCHITECTURE.md) for the system map and
> [AGENTS.md](../AGENTS.md) for house conventions before touching code.

---

## 0. Non-negotiable: the drawing experience comes first

Moderation must be **invisible to the person drawing.** Every reviewer and every
agent treats this as the top priority, a correct feature that adds jank to the
canvas is a failed feature.

**The drawing hot path (NEVER block, read, or call into it for moderation):**

```
pointerdown/move/up  →  stroke point buffer  →  scheduleStrokeFrame()
   →  requestAnimationFrame  →  renderStrokeFrame()  →  blitToDisplay()
   (stroke flush) →  mp.sendOp({kind:'draw', strokeId, points})
   (remote op)    →  applyRemoteOp()  →  scheduleStrokeFrame()/renderDisplay()
```
Defined in `src/App.jsx` (`renderStrokeFrame` ~752, `scheduleStrokeFrame` ~786,
`renderDisplay` ~692, `handleMpMessage` ~3191). `activePointerRef.current != null`
means a local stroke is live.

**Hard rules for the in-browser watcher (Phase 4):**

1. Runs **only** when the server elects this client (`watcher_role.active`) and
   **only** in `kid_safe` rooms.
2. **Never** samples while `activePointerRef.current != null`. A live stroke
   always wins; the sample is deferred to the next idle window.
3. Sampling is throttled to **at most once per `intervalMs` (default 8000 ms)**,
   scheduled via `requestIdleCallback` (fallback `setTimeout`), and skipped unless
   a dirty flag says the canvas changed since the last sample.
4. The snapshot is a **single `drawImage`** of the document canvas downscaled to
   **≤ 256 px** longest side, handed to the worker via **`createImageBitmap`**
   (async, off the main thread). No `getImageData`/pixel loops on the main thread.
5. **All inference runs in a Web Worker** (`OffscreenCanvas`). The main thread only
   posts an `ImageBitmap` and receives a number. The model is lazy-loaded inside
   the worker after first idle, never during page load.
6. **Capability gate:** a client declines watcher election if
   `navigator.hardwareConcurrency < 4` or `navigator.deviceMemory < 4`. Weak
   devices never scan.
7. The server elects **at most 2 watchers per room** (most-capable, signed-in
   preferred). Everyone else only draws.

Server-side moderation (text scan, opId tagging, flag handling) must be O(1)–O(small)
per message and must not add synchronous work to the `op` relay broadcast beyond a
single integer increment.

---

## 1. Room audience model (server-authoritative)

New persisted room fields (added to `loadRoom` / `persistRoom` / `getRoom` together,
per AGENTS.md). All default safely so existing rooms keep working.

| Field | Type | Default | Meaning |
|---|---|---|---|
| `audience` | `'kid_safe' \| 'friends' \| 'adult_18'` | `'kid_safe'` for `MAIN`; `'friends'` otherwise | server-enforced audience gate |
| `listed` | `boolean` | `true` when `kid_safe`, else `false` | appears in public discovery |
| `hiddenOpIds` | `number[]` | `[]` | ops hidden by moderation (reversible) |
| `opSeq` | `number` (in-memory, derived) | `0` | monotonic per-room op id counter |

Audience semantics:

- **`kid_safe`**, discoverable; the only audience that auto-moderation runs in;
  default for `MAIN` and rooms created public.
- **`friends`**, invite-only (today's `/join/CODE` rooms). Not discoverable, not
  auto-moderated (out of scope per "public spaces only"). This is the default for a
  lazily-created room reached by code.
- **`adult_18`**, **defined but creation-disabled.** Real adult verification does
  not exist in this stack and must not ship for a kid-directed app without legal
  review. The server **rejects** `audience:'adult_18'` on create (`403`) and never
  lists it in discovery. The gate exists so the model is complete and future-safe;
  no normal user can make one. (Matches `docs/social-backend.md`.)

Audience is decided at **creation**, not per-connect:
- `MAIN` is `kid_safe` (a hardcoded default for the legacy room id).
- A room created via `POST /api/rooms` gets the requested audience (subject to the
  adult_18 rejection) + creator becomes `ownerProfileId`.
- A room reached by `/join/CODE` that does not yet exist is created lazily as
  `friends` (private), exactly as today.

### opId tagging
In the `op` WS case, after the existing author tag, assign a stable id:
`op.opId = (room.opSeq = (room.opSeq || 0) + 1)`. Persisted history keeps `opId`s.
On load, `room.opSeq = max(opId in history)`. opId enables selective hide/restore.

---

## 2. REST endpoints

### `POST /api/rooms`  → create a room
Body: `{ audience, title, listed }`. Auth: `Authorization: Bearer <pb token>`
(validated via existing `verifyAccessToken`).
- `audience` defaults `kid_safe`. `audience:'adult_18'` → `403 { error:'adult_disabled' }`.
- Creating a **`kid_safe` (public)** room **requires a signed-in user** (grown-up
  ownership) → anonymous → `401`. `friends` rooms don't need this endpoint (lazy
  create still works for invite codes).
- Generates a unique 6-char code (alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`),
  writes the room file with `ownerProfileId`, `audience`, `title`, `listed`.
- Returns `{ code }`. Client then navigates to `/join/CODE`.
- Rate-limited per token/IP (basic in-memory token bucket).

### `GET /api/rooms/public`  → sanitized discovery list
Returns live, `listed`, `kid_safe` rooms only:
```
{ rooms: [ { code, title, users, sheetId, lastActivity, hasHost } ] }
```
**Never** returns participant names, chat, raw strokes, owner ids, or `friends`/
`adult_18` rooms (per `docs/social-backend.md` discovery rules). Sorted by activity,
capped (e.g. 60). `Cache-Control: no-store`.

---

## 3. WebSocket protocol additions

Existing protocol is in [ARCHITECTURE.md](../ARCHITECTURE.md). Additions:

### Client → Server
| Type | Who | Payload | Effect |
|---|---|---|---|
| `flag` | any client (acted on only in `kid_safe`) | `{ kind:'image'\|'text', score, sinceOpId, toOpId, evidence? }` | record a moderation flag; corroboration may trigger Tier 1/2. `evidence` (image flags only): `{ image:dataURL, w, h, model, threshold, capturedAt }`, the frozen classifier frame, accepted only from an elected watcher, only when the flag produces a report, only as a validated small PNG/JPEG |
| `mod_hide` | host/admin | `{ opIds:number[] }` | hide ops (reversible) → rebroadcast filtered history |
| `mod_restore` | host/admin | `{ opIds:number[] }` | unhide ops → rebroadcast history |
| `mod_remove` | host/admin | `{ opIds:number[] }` | permanently splice ops from history |
| `watcher_ack` | elected client | `{ capable:boolean }` | accept/decline watcher role |

### Server → Client
| Type | Payload | Effect |
|---|---|---|
| `history` *(existing)* | `{ ops, restored? }` | full canvas rebuild, **reused** for hide/restore/remove (server sends history minus `hiddenOpIds`) |
| `watcher_role` | `{ active:boolean, intervalMs, maxDim }` | start/stop local scanning |
| `mod_alert` | `{ level:'info'\|'warn', reason, opIds?, author?, source:'auto'\|'host'\|'admin' }` | toast to **hosts + admins only**; drives the HostControlPanel moderation list |
| `mod_state` | `{ flags:[...], hidden:[...] }` | snapshot of open flags + hidden ops for host UI (sent to hosts on connect + on change) |

Note: `op` payloads now carry `opId`. Clients should keep the latest seen `opId`
(the watcher needs `sinceOpId`/`toOpId`); no other client behavior changes.

---

## 4. Text moderation (`server/moderation/textFilter.js`)

Pure, dependency-free, synchronous, unit-tested.

```
normalize(s)  → lowercased, diacritics stripped, common leetspeak folded
                (4→a 3→e 1→i/l 0→o 5→s @→a $→s), separators between repeated
                letters collapsed (b.a.d → bad, b a d → bad).
scan(s)       → { hit:boolean, severity:'severe'|'mild'|null, terms:string[] }
```
- Two curated lists: **`severe`** (slurs, sexual terms) and **`mild`** (light
  profanity). Boundary/whole-token matching to avoid the **Scunthorpe problem**
  (`class`, `grass`, `assassin`, `Scunthorpe`, `analysis`, `cockpit`, `Dick` as a
  name, etc. must NOT trip). Adversarially reviewed.
- Lists live in a small data module; easy to extend. Documented as
  best-effort, not exhaustive.

Server hooks (only when `room.audience === 'kid_safe'`):
- **`chat`** case: `scan(message)`. `severe` → drop the message + auto-report +
  `mod_alert`. `mild` → mask (`****`) and deliver, no report.
- **`op` where `kind === 'text'`**: `scan(op.text)`. `severe` → do **not** append/
  broadcast; auto-report + `mod_alert`. `mild` → allow (drawn text is softer than
  chat; tune later).

In `friends` / `adult_18` rooms text moderation does **not** run.

---

## 5. Enforcement ladder (decision: report + alert + reversible hide)

Conservative by default because false positives on a child's real art are harmful.

- **Tier 1, report + alert (single signal):** auto-create a report
  (`source:'auto'`) and `mod_alert` hosts + admins. **Non-destructive.** Fires on a
  single image flag or a `severe` text hit.
- **Tier 2, reversible hide + mute (corroborated, or severe text):** auto-hide the
  implicated ops (`hiddenOpIds`, reversible) and mute the author in chat. Triggers
  on **(≥2 independent watcher flags in a window)** OR **(1 watcher flag + 1 human
  report)** OR a `severe` drawn-text/chat hit. Host/admin sees a Restore action.
- **Tier 3, kick / permanent remove:** **never automatic.** A host/admin does it
  with one click in HostControlPanel / LiveAdmin. (A future admin opt-in may allow
  full-auto Tier 3; off by default.)

For an image flag, the hidden op set = ops with `sinceOpId < opId ≤ toOpId` (the
delta that turned a clean canvas lewd). The watcher tracks `lastCleanOpId`.

All actions append to an in-memory `room.modLog` (capped) and the global reports
store gains a `source` field. Reversible by design end-to-end.

### Immutable flag evidence (frozen classifier pixels)

Before this, an image-flag report carried only a score in free text, by review
time the room (and its rotating thumbnail) had moved on, so there was nothing to
review. Now, when a watcher's scan crosses the threshold:

1. The **worker** seals its scan canvas (scan generation guard) and encodes the
   EXACT frame the classifier read as **PNG** (lossless, the stored pixels are
   bit-identical to the analyzed ones; JPEG was rejected because it is not).
   The sampling loop pauses until the encode resolves, and any encode answer
   whose generation no longer matches is dropped, so a newer frame can never be
   bound to an older score. If the encode fails or times out, the flag still
   goes out, without pixels.
2. The evidence rides the `flag` WS frame. The server accepts it **only** when
   the flag produces a report (Tier 1/2), **only** from a server-elected watcher
   (any client may still flag for corroboration, but pixel upload is a watcher
   privilege, otherwise the server becomes anonymous image hosting), and
   **only** after hard validation: allowlisted data URL, strict base64, size
   caps (chars + decoded bytes), magic-byte sniff that must match the claimed
   type, real dimensions that must match the declared `w`/`h`, and a
   classifier-sized frame (≤ `WATCH_MAX_DIM` + margin). SVG/GIF/WEBP/URLs are
   refused, no format spoofing, no stored XSS, no SSRF.
3. Bytes are written to `DATA_DIR/.evidence/<reportId>.png|jpg` (tmp + rename;
   server-minted name, traversal-proof) with a sha256 recorded in the report
   alongside the op watermark (`sinceOpId`/`toOpId`), score, model, watcher
   (profile id or hashed IP, never raw), `receivedAt` (server-authoritative),
   and `trust:'client-captured'`. The report also gains `opIds`.
4. **Trust framing:** the snapshot is client-supplied corroboration, NOT proof -
   a tampered client can forge pixels. The admin UI labels it exactly so and
   attributes the image to "the room canvas between op N–M", never to a person;
   authorship stays "suspected, review required" (Tier 3 remains human-only).
5. **Lifecycle:** per-room cap (12) and global caps (400 files / 40 MB) evict
   the oldest evidence (the report survives, marked `dropped:'quota'`);
   report-queue eviction unlinks the file; `closeRoom` (idle or moderator
   delete) drops the room's evidence; resolved reports keep evidence 30 days
   then the file is swept (`expired:true`, text record stays); account deletion
   nulls `evidence.watcher` for that profile, the pixels are the room's shared
   canvas, not the watcher's data.
6. **Retrieval:** `GET /api/admin/evidence/:reportId`, admin key only,
   `no-store`, `nosniff`, served with the sniffed Content-Type; 404 when
   missing/refused/evicted/expired. Evidence never appears in any non-admin
   payload.

---

## 6. Corroboration & watcher election (server)

- Server tracks per-room `watchers` (elected client ids) and `flags` (recent, with
  ts, kind, score, sinceOpId/toOpId, reporterId). 
- On join/leave, server (re)elects up to 2 watchers among capable, preferably
  signed-in clients, and sends `watcher_role`. If a watcher leaves, re-elect.
- Flags older than the window (e.g. 30 s) are pruned. Tier 2 needs the corroboration
  rule in §5. A single client cannot, by itself, cause destructive (even reversible)
  action unless it also has a human report, defends against a tampered client
  spamming flags **and** against a tampered client suppressing them (other watchers
  + human reports still catch it).

---

## 7. Admin moderator watch (the "glass room")

`/watch/<code>` + `GET /ws?room=<code>&modwatch=1` is how the owner inspects a
room without being seen. It exists because the console's old "View room" opened
`/join/<code>`, a real join: listed in the roster, counted in the headcount, and
holding a brush.

**Invisible by construction.** A watcher socket is never added to `room.users`.
It lives in `room.mods` (ephemeral, like `spectators`), so it is absent from
`userListOf`, the `userJoined`/`userLeft` beacons, presence, `room.users.size`,
`totalUsers()`/peak metrics, analytics sessions, host election, watcher/NSFW
election, snapshot election, game and Draw Phone seating, and the auto-close TTL.
The room cannot observe it; only the server's own logs can.

**Read-only by construction.** The socket's first frame must carry the admin key
(`{type:'mod_auth', key}`), never the URL, which lands in proxy/CDN access logs.
Until it is authenticated the socket is bound to nothing, and it is hung up after
5 s of silence. Once attached, its message handler is an ALLOWLIST: `clear`,
`undo_clear`, `mod_hide`, `mod_restore`, `mod_remove`, `kick`, `mute`,
`lock`/`unlock`, `ping`. `op`, `chat`, `cursor`, `rename`, `vote` and the rest are
dropped, so the observer can moderate but can never paint, talk, or impersonate.
CLIENTS must not be trusted for this: the `/watch` page also mounts no studio, no
brush, no composer and no chat box, but that is the honest UI, not the boundary.

**Private rooms included.** Homepage spectators are a public-room privilege
(`spectate=1` still refuses private/listed=false rooms). Watching is not: abuse
hides in private rooms, and the watcher is the owner, authenticated by key.
Rooms that do not exist are refused rather than created, and each IP gets 8 auth
attempts a minute.

**What the room sees.** Watchers receive everything a member would, the mural,
roster with names, chat, hype, mod alerts, because seeing it is the job. Mod
actions route through the same helpers hosts use (`moderateClear`,
`moderateHideOps`, `moderateKick`, …) so a host action and an admin action can
never drift apart, and they are attributed to the neutral `MOD_ACTOR`
("a moderator"), never to a person. A wipe is therefore visible; who did it is
not. Animation rooms page by scene: a watcher follows scene 1.

Flags filed with `POST /api/admin/rooms/:id/flag` land in the same reports queue
`/admin` reviews, with the implicated op ids in the reason, so the record outlives
the watch session.

---

## 8. Surfaces

- **HostControlPanel** (`src/components/HostControlPanel.jsx`): a "Moderation"
  section, open flags + hidden strokes with **Restore** / **Remove permanently** /
  **Remove painter**; live `mod_alert` toasts.
- **LiveAdmin** (`src/components/LiveAdmin.jsx`): moderation queue (auto-reports +
  flags + hidden ops), an `audience` column on rooms, and the public-room list.
- **Discovery/lobby**: a browse surface listing `GET /api/rooms/public`, with a
  "Create a public room" entry (the New-room modal). Reuses the `DiscoveryHub` shell.
- **RoomWatch** (`src/components/RoomWatch.jsx`, route `/watch/<code>`): the glass
  room. The console's room/report rows open it with **🕵️ Watch** (the old
  "View room" opened a real join). Read-only mural (`LiveRoomCanvas` in modwatch
  mode) beside a four-tab panel: **Strokes** (grouped per artist, with
  Flag-and-hide / Restore), **Chat**, **People** (Mute / Remove), **Log** (mod
  alerts + the room's moderation trail). Header actions: Wipe, Undo wipe,
  Lock/Unlock. It cannot draw, chat or appear in the room.

## 9. Phasing

0. Room audience model + opId (server). 1. Public rooms + discovery (REST + UI).
2. Text moderation. 3. Reversible hide / selective undo + host/admin surfaces.
4. In-browser NSFW watcher + corroboration. Phases 0–3 are deterministic and
independent of the image-model choice; Phase 4 ships **NSFWJS (MobileNetV2)**,
bundled + lazy-loaded in the worker for elected watchers only, with the
dependency-free heuristic as an automatic fallback.

## 10. Verification

`node test/harness/run.mjs` boots `server.js` with a mock PocketBase auth endpoint
and simulated WS clients, asserting: audience gating on join, `POST /api/rooms` +
`GET /api/rooms/public`, text auto-report + hide, `mod_hide`/`mod_restore`/
`mod_remove` by opId, and watcher election + flag corroboration. `npm run build`
and `node --check server.js` must pass. The anonymous (PocketBase-unset) path must
not regress.

Two suites cover the glass room (§7):

- `node scripts/modwatch-verify.mjs`, raw WS against a private room: a watcher
  attaches and reads the mural/roster/chat, the room sees no join beacon and still
  counts one person, a watcher's `op` and `chat` are dropped (never relayed, never
  in history), hide/restore/wipe/undo/kick land on the members, a bad key, an
  unknown room and a silent socket are refused, the public spectator path still
  refuses private rooms, and the flag reaches the reports queue.
- `node scripts/modwatch-ui-verify.mjs`, a real browser: the key gate, the watch
  layout, no studio shell / brush / composer on the page, the stroke list
  attributing paint to its author, flag-and-hide and wipe reaching the painter's
  canvas, and the painter's screen showing only "a moderator". Screenshots land in
  `output/modwatch/`.


## 11. Friend messages (`server/messageGate.js`, `server/messages.js`)

Text messages between two accounts that accepted each other as friends. They are
off unless `FRIEND_MESSAGES_ENABLED=true` and accounts are configured. Every
message goes through one gate, `gateMessage`, which sorts it into the owner's
three classes. The classes, not word lists, are the contract; every phrase the
review rounds named is pinned in `test/fixtures/message-gate-corpus.mjs`.

- **Refused** (not delivered, the sender keeps the text and is told why): contact
  details and account swaps (phone numbers in any separator style or as number
  words, emails, addresses, links, an account name on another app or game, moving
  to another app), sexual requests and words, telling the other person to hurt or
  kill themselves, and wishing them dead. A refused blocked word files an urgent
  automatic report, so no refuse rule may fire on art, game or school talk.
- **Alert** (delivered, and an urgent automatic report): pictures or video of the
  person, secrecy about grown-ups or the friendship, home alone and unsupervised,
  self-harm about oneself, crisis talk ("please dont kill yourself"), where they
  live or go to school, meeting in person, body and puberty questions, and death
  phrases games use too unless the same clause is about the game. A laugh (or a
  skull or crying face) turns the everyday-exaggeration ones into a soft signal;
  it never excuses secrecy about the friendship.
- **Flag** (delivered and counted): milder signals, such as a bare "dont tell ur
  sis". The third in a day from one sender in one thread files a non-urgent
  "repeated signals" report, and later signals that day grow it.

Each phrase rule sees several readings of the message: lower case, `normalize()`
(leetspeak, spaced letters) and a deep reading (look-alike letters from other
scripts and small capitals, a capital I inside a word read as l, text-speak,
symbols inside words, a `*` read as a vowel, stretched letters, a spaced-out run,
a glued or dotted phrase re-read as words, and one-letter text-speak such as
"me n u" and "2 know").

**Automatic reports** (`kind: "dm"`, `source: "auto"`) carry up to 20 lines of
the conversation. Their reason names the matched words (blocked) or each alert
class and its words (alert), so a child's own self-harm disclosure reads
differently from grooming. Their urgency is set here, not by the room-chat
keyword triage. A later alert or blocked word from the same sender in the same
thread the same day grows the report that is still open (up to 100 lines); a
closed report is not reopened. New reports have an hourly budget per kind, per
sender account and site-wide; a report the budget holds back is filed by the
thread's next message or by the retry every five minutes. The gate marks each
alert and blocked word strong unless it came only from a known-ambiguous rule
(everyday exaggeration, a bare disclosure, a death phrase games use too); a
strong report may use a second budget (`STRONG_REPORT_RESERVE`) once its kind's
usual one is full, so ordinary talk that trips the ambiguous rules, from many
children or from one, never delays a clear grooming, self-harm or contact
report. Stamps, held reports and refused lines live in memory only, and account
deletion forgets them.

**What is kept.** A refused message is never stored with the conversation or
delivered. Its text is kept in the moderators' copy of the automatic report it
causes (a blocked word, a contact detail that is also an alert phrase, or the
sender's last three refused messages in a repeated-signals report), and that
copy is removed 90 days after the report like every other report snapshot. The
public copy must say so: "Messages the filter rejects are not stored" is not
true as written. Suggested wording for the docs pass: "Messages the filter
rejects are not delivered or kept in the conversation. If one causes a report
to the moderators, its text is kept in their copy of that report, which is
removed 90 days after the report."

**Known gaps** (the public copy says the filter "can miss things"): digits
disguised as letters (`555 l23 4567`), an app the lists do not name with an
all-letter account name, other languages beyond common Spanish asks and number
words, anything split across several messages, and phrasings no rule names yet.
Accepted false positives (a seven-digit number, a story address, `fun.gg`) are
pinned in `test/message-gate.test.mjs`.


## 12. Room chat checks (`server/chatPipeline.js`, `server/chatCheck.js`)

Every typed chat line in every room that has chat (public kid_safe rooms, artist
studios, private rooms, solo Messy Bots rooms, Draw & Guess rounds) can go
through two checks before anyone else sees it. There is no switch for hosts,
owners, members, visitors or moderators; the only controls are the operator's
server settings (RUNNING.md, "Chat checks"). Sketchbook pages and finger-paint
rooms have no chat. The full design is `docs/specs/chat.md`.

**The states.** One state for the whole site, shown on the `/admin` "Chat checks"
card:

- `legacy` ("Old word filter (gate off)"): `CHAT_GATE_ENABLED` is not `true` and
  no `CHAT_CHECK_OPENROUTER_API_KEY` is set. Room chat runs the section 4 path
  unchanged.
- `filters` ("Strict filters: {reason}"): the gate runs, the AI check does not.
- `checked` ("Checking every message"): the gate, then the AI check.

**The gate** (the friend-message gate of section 11, run in a worker thread,
`server/chatGate.js`) runs in `filters` and `checked`, and whenever the key is set,
even with `CHAT_CHECK_ENABLED=false`. In room chat it:

- refuses contact details and account swaps (`contact_details`; the text is not
  kept) and blocked words (`language`), and delivers its alert phrases with an
  urgent report, as section 11 describes; an app or provider word reads the same
  in fancy-text letters, parenthesized letters, Greek accented vowels or split by a
  space ("my \u{1F173}\u{1F178}\u{1F182}\u{1F172}\u{1F17E}\u{1F181}\u{1F173} is sam", "my d\u03AFscord is sam",
  "my dis cord is sam");
- judges exactly the text the room receives: the line is cleaned first (every
  character that prints as nothing is removed, letter symbols such as circled letters
  become letters), and every rule reads that clean line;
- reads `@name` of someone the room has seen (present, in the recent chat, or on
  the inbox's away roster) or of a visible paint bot ("Pip the bot", "Pip"), and the
  first word of a multi-word name present ("@Crispy" for "Crispy Lynx"), without the
  `@`, so mentions work; a bot that left in the last 10 minutes still counts as
  present. Only an `@` that starts a word is read this way, never the `@` inside an
  email address (glued to a letter, digit or mark on its left, or to a letter and a
  symbol such as "lily~@mac", also when an invisible character sat between them),
  and never a name an `@` turns into an address (a dotted word with any real ending:
  "proton.me", "lily.art") or an email provider ("Gmail Pal"), read with look-alike
  letters and dots folded ("Gma\u0456l" with a Cyrillic i, "H0tmail", "lilyart\u0660com",
  GMAIL in circled letters, "G\u1D6Fail" with a middle-tilde m, "G-mail"), and never a mostly
  Latin name with a letter the fold cannot read that could then be a provider ("Gmai"
  and a letter no table knows; "xX\u0394rkXx" and "\u041E\u043B\u0435\u0433" stay mentions),
  so "sam@hotmail.co.uk" is refused even with a "Hotmail Kid" in the room. A name
  excuses only the handle rule: emails, links, phone numbers and contact words are
  always read on the delivered text with the `@` kept. Other dotted names, and names
  in any script, are mentions ("@A.J", "@Mr.Bean", "@\u041C\u0430\u0440\u0438\u044F"). A line refused
  only because a friend's name is provider- or address-shaped ("@Gmail Pal look",
  "write to sam @lily.art" with a "lily.art" here) does not count toward a cool-off
  or the signals report unless the rest of the line is contact talk ("@Gmail Pal
  email me" counts), also after that friend left the room, and neither does one
  that names, without the `@`, a friend whose name the gate reads on its own as a
  contact detail ("lilyartdotcom look" with a "lilyartdotcom" here; "sam at gee mail"
  with a "Gee Mail" here still counts). A Chinese, Japanese or Korean friend's name
  never excuses an address request: "email sam @\u5C0F\u660E\u3002\u4E2D\u56FD" and
  "mail me @\u5C0F\u660E\u3002\u4E2D\u56FD" are refused and counted with a \u5C0F\u660E here or seen, while
  "@\u5C0F\u660E\u3002\u6211\u7231\u4F60" and "hi @\u5C0F\u660E\u3002\u4E2D\u56FD" are mentions (focus round 9); "sam \u{1F642}\u{1F642}\u{1F642} @\u5C0F\u660E\u3002\u4E2D\u56FD" and "hit me up
  @\u5C0F\u660E\u3002\u4E2D\u56FD" are refused too, while "@\u5C0F\u660E\u3002\u4E2D\u56FD send me the picture" is a mention and a request for a picture (focus
  round 10), and so is a name part behind any number of symbols ("sam \u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642} @\u5C0F\u660E\u3002\u4E2D\u56FD":
  focus round 11). Any other `@word` is refused as a possible handle. A bare `@word` with nothing else contact-like in the line (no
  account-shaped name, no "add me", no app name, no contact words in a contact
  sense such as "@x follow me", "@x dms open", "@x ping me", "my tag is @x", no
  other contact detail, alert or flag) is refused but does not count toward a
  cool-off or the signals report; an email provider after the `@` is a contact detail
  ("write to sam @hotmail" counts, as "@gmail" always did); its audit line says `atOnly` ("@Sam follow the
  arrow" and "@Ava ping pong?" are such lines, "@x follow pls" and "@x dm 4 collab"
  are not); "my @ is ..." is refused as a contact detail;
- refuses plain addresses with no name involved: an `@` (with any symbols or spaces
  around it) or "at", "(at)", "(a)", "a t", "at symbol", "at-sign", "@ symbol", "*at*" between a name and a domain
  with any real ending of the IANA list ("kid at pm.me", "sam @ lilyart.art",
  "write to sam at lilyart.club"), also with the dot spelled out ("write to sam at
  lilyart dot club", "lily.parker @ samdraws (dot) club", "go to lilyart dot club",
  "visit lilyart punto com", "sam at lilyart dawt com", "sam at lilyart full stop
  com", "sam at lilyartdotcom", "sam at lilyart dot dot", wrapped in symbols:
  "sam at lilyart -dot- com", "*dot*", "/dot/", "~~~dot~~~", "sam *at* lilyart *dot* com") or as
  an emoji circle or square with a space beside it before a final ".com" ("sam at
  lilyart \u{1F534} com"), or as a round full-stop look-alike (a circle, a bullet, a middle
  dot) with a space beside it ("sam at lilyart \u26AA com", "go to lilyart \u2022 club", bare
  "lilyart \u26AA com"),
  an email provider after either ("lily @ proton",
  also "gma1l", "sam at out look", "sam at gee mail"), a bare site whose ending is no everyday word ("lilyart.co.uk",
  "lilyart.uk"), a site with an everyday-word ending after a site word, before
  "is my site" or on a free host ("go to lilyart.live", "lilyart.carrd.co"), bare
  .gg, .tv, .app, .cc and .fm links ("join lilyart.gg"), a spelled dot ("lilyart d o
  t com", "d-o-t", "period", "dot c o m", "dot c-o-m", "lilyart[.]com",
  "lilyart-dot-com", "lilyart_dot_com", "lilyart~dot~com", "lilyartdawtcom"), an emoji
  circle or small square glued before ".com" and the like ("visit lilyart\u{1F534}com"), a
  digit in an ending ("lilyart.c0m") and a phone number with letters for digits ("555
  l23 4567", "555 OOO 1234"). Look-alike letters (every letter Unicode's confusables
  data reads as a Latin letter, letters with a stroke, hook or middle tilde, fancy-text
  alphabets including the currency signs, circled and bracketed letters) and full-stop
  look-alikes (the braille dots too) count as the letters and dots they look like
  ("lilyart\u16EBcom", "gmai\uA749"). A glued full stop before an
  everyday word in a sentence stays delivered ("meet at school.it was fun", "yay so
  fun.uk is where i live", "lets go.shopping", "\u043F\u0440\u0438\u0432\u0435\u0442.\u0434\u0435\u0442\u0438"), and so does a bare "lilyart.art"
  with no site word; "look at Aoi's drawing" and "we are at 401 points" are no "aol",
  "look at the dot art" and "i got 100 lol 2000 is the max" are ordinary, and so
  are "see you at lunch \u{1F535} com on", "good point com on", "tell me an anecdote",
  "this dis cord is broken" and "can we chat", "look at this \u{1F534} com" and "the
  full stop com on" ("com" for "come": focus round 9), and "the-dot-com bubble" (focus
  round 10). A line that could be an address or "come" after an ellipsis or a round
  full-stop look-alike ("look at this... com on", "im at home... com play", "look at
  this \u26AA com on", "look at the moon \u26AA com see", "lily \u2022 com see", delivered in round
  10) is refused but marked `ambiguous`: it counts toward neither a cool-off nor the
  signals report, and its audit line says `ambiguous`; so is "com" after "at me" or
  "at my" with any dot ("look at me \u{1F7E5} com"), and a bare "the dot com bubble". An
  address at me.com or my.com is never delivered, whatever the dot and whatever follows
  "com": "sam at me \u2022 com email me", "sam at me... com email me", "sam at my *dot* com
  email me" and "sam at me \u{1F534} com email me" are refused and counted (with an address
  word or at the end of the line; "sam at me \u25CF com add me" is refused, not counted),
  and a round mark before an internationalised ending reads as the ideographic full stop
  ("email sam @\u041C\u0438\u0448\u0430 \u00B7 \u0440\u0444" with a \u041C\u0438\u0448\u0430 here is refused and counted) (focus round 11).
  After an email's name part and "at" (not an object pronoun such as "me" or "you"), an
  address reading survives, so "com" is never "come" there and an article, a
  determiner or "my" before a spelled dot is a label: "sam at my-dot-net email me",
  "sam at your-dot-com email me", "sam at my period com email me", "sam at home
  \u{1F534} com" and "sam at lilyart \u{1F534} com email me" are refused and counted, "lily at
  lunch \u{1F535} com on" is refused, not counted, and "see you at lunch \u{1F535} com on",
  "meet me at the \u{1F534} com" and "my team is at red \u{1F534} com on" are delivered. The
  midline and other ellipses read as "...", the heavy circles (\u2B55) as round marks,
  diamonds as emoji dots, and after "me" or "my" stars and hearts too ("sam at me \u22EF
  com", "sam at me \u2B55 com email me", "sam at me \u2B50 com email me"); "c o m", "c0m"
  and "kom" after such a dot read as "com" ("sam at lilyart \u2022 c o m", "sam at me \u2022
  c0m"); \u043E\u043D\u043B\u0430\u0439\u043D and \u0441\u0430\u0439\u0442 after a round mark are endings ("email sam @\u041C\u0438\u0448\u0430 \u00B7
  \u043E\u043D\u043B\u0430\u0439\u043D" with a \u041C\u0438\u0448\u0430 here); and after a name part "at me.de", "at me\u00B7de"
  and a place word's ending that ends the line ("sam at me.art") are addresses ("sam at
  me.de hi" is refused, not counted; "throw the ball at me.it hurt" is delivered);
  a site word's name and ending around an ellipsis ("go to lilyart... com", "discord...
  gg slash abc") are refused without counting, as "go to the park... com on" is
  (focus round 12).
  Friend messages share these rules;
- masks mild words in public rooms always, and in private rooms whenever the AI
  check is not running (in `checked`, private rooms get the unmasked text, as
  before);
- in public rooms, masks the code of an existing private room in any case, and any
  ALL-CAPS 6- or 8-character word made of room-code letters (A-H, J-N, P-Z, 2-9)
  that has a digit. Shouted words ("PLEASE", "HAHAHA") are left alone. This is a
  speed bump, not a wall: a lower-case or letters-only code that does not exist yet,
  a spaced or drawn code, a code in a display name, and codes typed with I, O, 0 or
  1 (any `[A-Z0-9_-]` code can be minted by URL) get through.

A gate worker that hangs on one line is restarted at once; the line is refused
("Chat is taking a short break") and its sender is paused for 10 minutes. Three
failed starts switch the gate to inline mode for the rest of the process. One worker
serves every room, so every pattern it runs takes time linear in the line (focus
round 7): a committed test keeps each 300-character line of any one character, or of
any two alternating, under 10 ms, as a plain line and as a mention line (focus round 8),
and another checks that sockets flooding other rooms with the slowest lines do not
slow a child's line in a quiet room.

**The AI check** (`checked` only) holds the line, sends it to the model with up to
12 earlier lines from the last 30 minutes (letters for people, a host flag,
`public` or `private`; no names, ids or room code) and acts on the verdict:

| Verdict | What happens |
|---|---|
| `ok` | delivered |
| `report` | delivered, and a report (urgent for `self_harm` and `grooming`) |
| `refuse` | not delivered; the sender reads why and gets the text back |

A self-harm report (or the gate's self-harm alert) also sends the sender alone a
note pointing to `/safety#help`. A check that fails, times out or comes back
unclear hands the line back to the sender ("Couldn't check that message"); it is
never delivered unchecked and never sent through the filters instead. The model
reads the clean line, the text the room receives, for chat lines, Draw Phone
guesses and storybook captions alike. A refusal
for personal information is never stored: the audit line has `message: null`, and
a report shows `[personal information removed]`. Other refused text is kept in the
report snapshot, which is emptied 90 days after the report (a legal hold keeps a
copy longer). Chat log lines older than 90 days are trimmed in every room.

**Reports** are `kind: 'chat'`, titled `Room {code} · chat` in `/admin`, with up to
20 lines of context (the held line marked) and the sender's block key (`pb:` for an
account, `dev:` for a guest's device; never an address). Kinds and urgency:

- refused by the model: urgent for `sexual`, `grooming`, `threat`,
  `contact_request`, `hate` and `self_harm`; not urgent for `bullying` and `other`.
  The reason reads `auto: room chat, blocked words: AI check: {category}`;
- reported by the model: `auto: room chat, safety concern: AI check: {category}`;
- gate refusals and alerts as in section 11 (a `contact_details` refusal keeps its
  words only when it was also an alert phrase);
- signals: gate flags, and `personal_info` refusals after the third in a day from
  one sender in one room, file one non-urgent report.

New reports share the hourly budgets of `server/autoReports.js` (per kind, per
sender, site-wide, with the strong reserve), separately from friend messages.
Private-room hosts get a `mod_alert` with the sender's name and a child-safe label
(`personal information`, `contact details`, `unkind`, `not OK here`), never the text
or the category, because co-hosts can be children. Moderators watching a room in
the glass room get a live `chat_check_event` for every held, refused or reported
line (text omitted for personal information).

**Cool-offs** are site-wide and live in memory (`server/chatCoolOffs.js`): three
refusals within 10 minutes (gate or model; a bare `@word` does not count) pause the
sender's chat for 10 minutes in every room (a Draw Phone guess or storybook caption
sent meanwhile is answered with the pause, not as unkind); one model refusal for `sexual`, `grooming`, `threat` or `hate`
pauses it for 30 minutes. A cool-off is checked before the gate in every state. A
sender over their daily allowance (600 checked lines an account, 400 a guest
device) or a guest network over 5,000 is paused until 00:00 UTC, never moved to
the filters. A restart lifts every cool-off; a moderator block is the durable tool.

### Reviewing a chat report

1. Open urgent reports first. Read the context; the held line is marked
   `(held, not shown to the room)` or `(refused)`.
2. `Watch (invisible)` opens the room in the glass room.
3. `Block {sender}` blocks the account, or the guest's device key, on the whole
   site. `Lift chat pause` ends an automatic cool-off that was a mistake (also
   `POST /api/admin/chat-check/cooloff/lift { key }` with the report's sender key).
4. `Resolve` when nothing more is needed.
5. If the report shows apparent child sexual exploitation (abuse material,
   enticement of a minor, trafficking), preserve it first, then file with NCMEC
   (below).

### Legal holds and CyberTipline reports

`Preserve` on a chat report (`POST /api/admin/reports/:id/preserve { reason }`; the
route accepts any report id, the button is on chat reports) copies the report, its
evidence image and doodles to `DATA_DIR/.legal-holds/<reportId>.json` (0600).
Holds are listed under the Chat checks card and are read only through
`adminGuard` routes. Reasons:

- `cybertipline`: kept 365 days from the day the CyberTipline report number is
  recorded (18 U.S.C. 2258A(h)). Until a number is recorded the hold expires 30 days
  after it was made, and the list says `Record the CyberTipline number by {date}`.
- `law_enforcement` (a preservation request) and `legal_claim`: 90 days, with
  `Renew` for another 90.

A daily sweep deletes expired holds. Account erasure never touches a hold; it logs
only how many holds mention the account. Backups of `DATA_DIR` include the holds,
so they need the same care (MOVING.md).

Filing (a person decides; the app never reports to NCMEC or the police on its
own):

1. Before switch-on, the owner registers Drawesome with NCMEC for electronic
   service provider reporting and names who files.
2. `Preserve` with reason `cybertipline`.
3. `Download copy` on the hold gives the preserved report for the filing. Do not
   copy the material anywhere else.
4. File the CyberTipline report as soon as reasonably possible (2258A applies once
   there is actual knowledge of apparent abuse material, enticement or
   trafficking).
5. Type the report number (digits) into the hold's CyberTipline field within 30
   days, which keeps the copy for a year.
6. Block the sender.

### The budget and its alerts

The AI check's provider cost is capped per UTC month by
`CHAT_CHECK_GLOBAL_MONTHLY_USD` (default $20) in the ledger
`DATA_DIR/.chat-check.json`, with a daily share that keeps half an even day's budget
for every later day (`CHAT_CHECK_DAY_FLOOR`). The card shows the spend, the checks
left, the projection and the date the budget runs out at this rate. Alerts fire once
each per month, on the card, as one server log line, and through
`MOD_ALERT_WEBHOOK_URL` when set (one fixed sentence, no names or text):

| Alert | What to do |
|---|---|
| 50% (amber banner) | Look at the projection and the busiest rooms. If the budget runs out before the month ends, decide now: raise `CHAT_CHECK_GLOBAL_MONTHLY_USD` (and the key's own OpenRouter limit, kept about 5% above it), or accept the strict filters for the end of the month. One room or network burning checks: block the devices. |
| 80% (orange banner) | The same, sooner. Check the limit hits (`daily_limit`, `network_limit`, `busy`) for abuse. |
| 100% (red banner) | The month can no longer fit one check: chat uses the strict filters for everyone until 00:00 UTC on the 1st, then the checks resume by themselves. To resume now, raise both the setting and the key's limit and recreate the app. Otherwise nothing to do. |

`day_share` (today's share used up) is planned pacing, not an alert: chat uses the
strict filters until 00:00 UTC. If it trips every day, the month is busier than the
budget; raise it, or lower `CHAT_CHECK_DAY_FLOOR` (0.25 favours busy days).

### The fallback alert

When chat has run on the strict filters for 10 minutes for one of these reasons,
after the check had been running, the card shows a red banner, the log gets one
line and the webhook (when set) one sentence, at most once an hour:

| Reason (card text) | What to do |
|---|---|
| `provider` (the checking service isn't answering) | Check OpenRouter's status. The breaker retries by itself after 5, 15, then 60 minutes (1 minute after a 429). If one provider is down, put the other first in `CHAT_CHECK_PROVIDER_ORDER`. |
| `key_limit` (the OpenRouter key's limit was reached) | The key's limit or credit ran out before the ledger's cap. Add credit or raise the key's limit in OpenRouter; then find out what else spent on the key (the eval does). |
| `bad_key` (the OpenRouter key was refused) | The key was revoked or mistyped. Create a new dedicated key with the ZDR-only guardrail and a monthly limit, set it, recreate the app. |
| `cost_guard` (a check cost more than expected) | A reported cost was above the reservation. Check the model's price; raise `CHAT_CHECK_MAX_CHECK_USD` or change the model; then restart (the latch clears only on restart). |
| `ledger` (the spend ledger can't be written) | Check disk space and `DATA_DIR` permissions; writes recover by themselves once they succeed. An unreadable file stays broken: restore it from the backup. Never delete it mid-month: that forgets the month's spend. |
| `not_configured` (no dedicated OpenRouter key) | Set `CHAT_CHECK_OPENROUTER_API_KEY`. |

`switched_off` (the operator's `CHAT_CHECK_ENABLED=false`) raises no alert.

### Known limits

The checks can miss things. The strict filters do not stop a child typing their own
school or address in words (27 of 40 hand-written risky lines pass the gate with no
signal), so periods on the filters only are real. The canvas, doodle pictures and
display names are not checked. Mentions match display names, which are not unique.
The strict filters deliver a bare site whose ending is an everyday word when no
site word goes with it ("lilyart.art" alone), and an address whose ending is an
everyday word when the line reads as a sentence around it ("meet at
lilyart.club so fun"); the AI check reads those lines when it runs. They also miss a
phone number typed with two letter-only groups ("lo| lol 9973"), a look-alike letter
that no table knows inside a word of its own script, "see oh em" for "com", a circled
A (cleaned into a plain "A") for an at sign, turned letters or symbols with
everyday uses (box-drawing bars, check marks, "$", "\u20AC") used as letters, an app name
followed by a plain word with no request ("discord samdraws"), an emoji dot with
a space beside it before "com" when more words follow and no name part comes before
"at" ("lilyart \u{1F534} com for art"; "sam at lilyart \u{1F534} com email me" is refused since focus
round 12, and with a round full-stop look-alike the line is refused without counting
since focus round 11), an emoji dot with a space beside it before an everyday-word
ending with no address word in the line ("sam at lilyart \u{1F534} art"; "sam at lilyart \u{1F534}
art email me" is refused), an ellipsis or a full stop with a space after it before one
("sam at lilyart... art"), a determiner and a spelled dot before one with no address
word ("sam at my dot art"), "me" and a full stop before one when more words follow
("sam at me.art hi"), \u24DE and \u00BA for a dot after a name that is no mail provider
(NFKC makes them the letter o, so the line reads "sam at me o com"; "sam at gmail\u00BA
com" is refused), a bare name and an ellipsis before an ending with no "at", @ or site
word ("lilyart... com", which "wait... com on" cannot be told from), "dot" between spaced
symbols ("- - dot - -") or in a chain of glued ones ("lilyart -dot-co-dot-uk"), a bare glued
"dot" before an everyday-word ending ("lilyart-dot-club"),
dot words the filters do not know ("doot", "dotte", "dot komm", "nokta", "\u0442\u043E\u0447\u043A\u0430",
"\u70B9"), hearts and stars used as dots after any name but "me" or "my", and a spaced
emoji dot before an everyday-word ending with no address word ("sam at lilyart \u{1F534} club")
or, with no name part before "at", before an ending other than com, net, org, edu, gov,
info or biz, and, with a
Chinese, Japanese or Korean friend here, "sam... @\u5C0F\u660E\u3002\u4E2D\u56FD", "i am @\u5C0F\u660E\u3002\u4E2D\u56FD" and "go to
@\u5C0F\u660E\u3002\u4E2D\u56FD" ("go to @\u5C0F\u660E\u3002\u6211\u7231\u4F60" is a mention and ".\u6211\u7231\u4F60" is an ending too);
they refuse "good game.gg" as a link, a Russian "\u0440\u044B\u0431\u0443.\u0441\u043E\u043C" (it folds to ".com"),
"my tele gram arrived" (as "my telegram arrived"), "look at this. com on", "nice. com
look" and "look at me . com see" (a plain full stop with a space after it, as
production), "my brother says dot com a lot" and "go to the park \u26AA com on" (a site
word before "park.com"), and refuse without counting "@\u5C0F\u660E\u3002\u4E2D\u56FD write a story with
me" with a \u5C0F\u660E here (an address word anywhere beside a CJK name and ending) and every
line that could be an address or "come" after an ellipsis or a round mark ("look at
this... com on": focus round 11, so a child is never paused for it, but it is not
delivered either).
Guest limits rely on a device key that can be reset and on addresses schools share;
the monthly cap and the daily share are the hard stops. Report review depends on
people: nothing promises a response time.
