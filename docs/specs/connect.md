# Connect: social handles, sharing art to X and Instagram, and friends-only messages

Spec for one feature of Drawesome. Written for an engineer who has not seen the design discussion.

- Repository: `/home/craig/Projects/happypaint-release-20260929`, branch `bots-buddy-connect` (the branch was
  `poster-freestyle` when the subsystem maps were written).
- Line numbers are from commit `1e8e26b`. `server.js` (13,005 lines) and `src/App.jsx` (14,092 lines) are
  byte-identical to `cb2bc85`, the commit the subsystem maps were written against. Other features merge in
  parallel, so every hook below is given as `path:line` **and** a code anchor you can search for.
- `src/data/bots.js` already exists at `1e8e26b` (`BOTS = [{ id, name, tag, inks }]` for Pip, Fern, Momo, Zed).
- Node: `export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH` (the default Node 18 is too old).
- Port 8787 on the development machine is live production. Never point a test at it.
- Everything marked "verified" was read in the code or run in a throwaway experiment for this spec
  (message gate patterns, handle validators, the sharp card render and the message store algorithm were
  prototyped and passed their assertions outside the repo).
- Reviewed on 2026-11-23 by a second engineer acting as child-safety reviewer. Every `path:line` in this
  document was re-opened at `1e8e26b`; the send gate was probed, found too weak and rewritten (5.3); the
  report, deletion and sweep rules were changed. Every change is listed with its reason in the Review log
  at the end. The verified gate module and its unit test are kept at
  `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/connect/review/messageGate.js`
  and `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/connect/review/run/message-gate.test.mjs`
  (session scratch; 5.3 holds the same module text, so nothing is lost if scratch is cleared).

---

## 1. Summary and non-goals

### 1.1 What ships, in plain words

Four things, all for signed-in accounts, all invisible when accounts are not configured.

1. **Social handles.** A person with a friends profile can add an Instagram, X, TikTok and YouTube account
   name. The server stores the bare name in that person's row of the friends directory. Accepted friends see
   the names as links on the Friends page and in the message thread header. The owner can also tick one box
   to show them on the in-room profile of the artist studios they own. Nobody else ever receives them.
2. **Share a picture.** One sheet, `ShareArtSheet`, backed by one util, `src/utils/shareArt.js`, opened from
   the studio, from a saved picture on `/me`, and from a Wall post. Instagram gets the image file through
   the phone's share sheet (or a download plus a hint). X gets a web-intent post with the Wall permalink
   when the picture has one; otherwise the image first (share sheet on phones, download plus a text-only
   composer on desktop). The shared image carries a small `drawesome.art` band under the painting, on by
   default, never over the painting.
3. **Wall link previews that work.** A new route outside `/api/` serves each published Wall post as a
   1200 x 630 letterboxed JPEG, and the Wall page's `og:image` points at it. Because the image is now
   exactly 1200 x 630, the existing static `og:image:width` and `og:image:height` tags become true.
4. **Friend messages.** Short text messages between two accounts that have accepted each other as friends.
   Addressed by friend code, stored one file per pair under `DATA_DIR/.messages/`, at most 100 messages per
   pair and 90 days per message. One send gate rejects blocked words, sexual words, contact details and
   attempts to swap accounts on other apps, and flags softer patterns. There is a Report button, a
   per-account off switch, an "Invite to draw" button that uses the existing shared friend room, and an
   unread count in the site navigation. Removing a friend deletes the conversation. Account deletion
   deletes every conversation the account was in. The moderators' copy of a reported conversation is
   removed 90 days after the report. The page is `/messages`; it carries no ads and never runs in a
   browser document that has loaded an ad script.

Two small supporting changes ride along because messages make them matter:

- New friend nicknames can no longer contain staff-like or bot-like words (`moderator`, `admin`, `bot`,
  ...), so nobody can pose as Drawesome or as a paint bot in a message thread.
- Friend codes typed into **public** room chat are masked. This is a speed bump, not a barrier: a code can
  still be typed with spaces, drawn on the canvas or put in a display name, so no public page may promise
  it. (Separable; see open question Q3.)

### 1.2 Non-goals (do not build)

- No pictures, doodles, files, links, voice or reactions in messages. Text and the built-in draw invite only.
- No group conversations, no message search, no editing or deleting single messages, no read receipts, no
  typing indicators.
- No push, email or in-studio notification. The unread count appears only in the site navigation, on
  `/me`, `/friends` and `/messages`. The drawing studio does not mount `SiteNav` and gets no badge.
- No WebSocket changes. Messages are REST plus polling.
- No moderator view of all messages. Moderators see only the snapshot attached to a report.
- No user-to-user block list. "Remove friend" is the block (it already makes the other person unable to
  re-request for 30 days) and the off switch stops everyone.
- No parent lock or PIN on the off switch. The server has no age signal and no rule here depends on age.
- No per-person public page, no handle search, no handle verification, no handles on gallery cards, in
  public rooms, in rosters, or on pending friend requests.
- No posting on anyone's behalf: no OAuth, no X or Instagram API, no API keys, no server-rendered share
  images, no tokenised or key-bearing image URLs.
- No larger capture for new Wall posts in this release (the card upscales today's 384 x 240 frame). See Q4.
- No new browser storage of any kind. No new PocketBase collection. No `VITE_` variable.
- No per-studio handle switch (one account-level opt-in covers all of an owner's studios).
- No environment settings for message retention or the thread cap. They are constants in
  `server/messages.js`: the public copy states "90 days", and a deploy setting must not be able to make
  that false.
- No summary lines about handles or the messages switch on `/me` (cut in review to keep the page calm).

---

## 2. User experience

### 2.1 Who sees what

| Visitor | What changes |
|---|---|
| Any visitor, client built without `VITE_PB_URL` | Nothing visible. No nav link, no badge, no Share picture control, no Message control. `/messages` typed by hand shows one sentence and makes no API call. The Wall share button behaves exactly as today. |
| Signed-out visitor, accounts configured | Nothing new on the site pages. `/messages` shows a sign-in prompt. The Wall share button behaves as today. In the studio the new "Share this picture" entry is visible and, like Export today, leads to the existing sign-in panel. |
| Signed in, no friends profile | The nav shows the Messages tile and `/me` shows the quick links; `/messages` says to set up Friends first. `/friends` behaves as today until a nickname is chosen. Share picture works (it needs an account, not friends). |
| Signed in with friends, flags on | Everything in 2.2 to 2.8. |
| Signed in, server flag `FRIEND_MESSAGES_ENABLED` off | No Messages link, badge or Message buttons. `/messages` says messages are not available. |
| Signed in, server flag `SOCIAL_HANDLES_ENABLED` off | No handles editor, no handles anywhere. |
| Viewer of an artist studio | If the owner opted in, the watcher banner shows the owner's handles as links. |
| Moderator | Friend-message reports appear in the existing Reports list on `/admin` with the conversation snapshot and Block buttons. |

Layout tiers: the site pages use one breakpoint at 900 px (the nav) and their own page breakpoints. "Phone"
below means 375 to 390 px wide, "tablet" 600 to 899 px, "desktop" 900 px and up. Every control listed is
reachable on all three.

### 2.2 Site navigation (`SiteNav`)

- Signed in and the server answers that messages are enabled:
  - A fourth tile **Messages** joins Friends, Gallery and Jam Pass in the menu's primary group. On phone and
    tablet that group is the 2-column tile grid inside the menu sheet, so the grid becomes a clean 2 x 2.
    On desktop the link is shown inline from 1080 px up and hidden between 900 and 1079 px (so the row cannot
    overflow there); the badge on "My studio" covers that range.
  - When the unread count is above zero, a small count badge (`1` to `9`, then `9+`) sits on the Messages
    tile **and** on the "My studio" button, which is always in the bar on every tier. On the "My studio"
    button the badge sits on the top right corner (absolutely positioned), so the phone bar, which is
    already tight at 320 to 390 px (`src/site-nav.css:177-187`), stays exactly as wide as today.
  - Accessible names: `Messages, 3 unread` and `My studio, 3 unread messages`.
  - An account that turned friend messages off still sees the Messages tile (that is where the switch
    is) and never a badge.
- Otherwise: exactly today's nav.
- Polling: one shared poller per page, every 60 s while the tab is visible, plus on window focus and on
  mount (skipped when the last answer is younger than 15 s). On `429`, a network error or any `5xx` that
  is not one of the two named next (a deploy answers `503 server_restarting`, the tunnel answers `502`),
  the interval doubles up to 5 minutes and resets on success. On `401`, `403`, `404`,
  `503 accounts_unconfigured` or `503 messages_disabled` it stops until the page is reloaded or the
  session token changes. (Stopping on every `503` would switch the badge off in every open tab at each
  deploy.)

### 2.3 `/messages`

No ads: the page must not import `src/utils/ads` or mount any sponsor slot. It also never runs in a
browser document that already loaded an ad script. `/me` and the studio load Google's ad library on demand
(`src/utils/adRuntime.js:19-48`), the site is a single-page app, and that third-party script would
otherwise stay in memory beside private messages. So on mount, before any request, the page looks for an
ad script tag and reloads itself once when it finds one (6.6). It is excluded from the page-doodle overlay
and marked `noindex`.

**Phone and tablet (below 900 px):** one pane at a time.

List pane, top to bottom:

1. `SiteNav` (current = `/messages`).
2. `h1` "Messages".
3. Safety note (always shown, not dismissible, so nothing is stored):
   "Messages are just between you and a friend you accepted. Keep your address, school and phone number to
   yourself. If a message worries you, tap Report or tell a grown-up you trust."
4. The list: one row per accepted friend, including friends with no messages yet. Row = friend nickname,
   one-line preview (ellipsis), time of the last message, unread count pill. Rows with messages come first,
   newest first; then the rest by name. The whole row is one 64 px tall button.
   - Preview for a draw invite: "Invited you to draw" or "You sent a draw invite".
   - A friend with messages turned off shows "Not taking messages" instead of a preview.
5. Footer: "Friend messages are on for this account." with a quiet button **Turn off**.
6. Moderation note: "A filter checks every message, and it can miss things. Moderators can read a
   conversation only if one of you reports it or the filter flags a safety concern. Drawesome staff and
   paint bots never send messages here."
7. `SiteFooter`.

Thread pane (replaces the list; the footer is not rendered so the composer stays at the bottom):

1. Header row 1: button "← Messages" (accessible name "Back to all messages"), the friend's nickname.
   If the friend has handles and the handles flag is on: one line of handle links under the name.
2. Header row 2: **Invite to draw** (secondary button), **Report** (quiet), **Remove** (quiet).
3. The message log (`role="log"`, `aria-live="polite"`, scrolls inside the pane, newest at the bottom, day
   separators "Today", "Yesterday" or a date, a short time on each bubble). Mine on the right, theirs on
   the left. Text is rendered as plain text; nothing is turned into a link.
4. The composer: a single-line text input (`maxLength` 300, `enterKeyHint="send"`, accessible name
   "Message NAME"), a **Send** button (44 px tall or more), and under it the hint "No phone numbers,
   emails, links or usernames." When 40 or fewer characters remain, show "N left".

**Desktop (900 px and up):** two columns, list (260 to 340 px) and thread side by side. With no thread
selected the right column shows "Pick a friend to see your messages."

Opening a thread from another page: `/friends` and `/me` call
`onNavigate("/messages", { thread: CODE })`. The friend code travels in `history.state`, never in the URL
(the site loads Google Analytics, which records page URLs). Inside the page, opening a thread does
`history.pushState({ thread: CODE }, "", "/messages")` and the page listens for `popstate` so the
browser's Back button returns to the list. The "← Messages" button calls `history.back()` when the
thread was opened that way. When the page was entered directly on a thread (from `/friends`, from `/me`
or by a reload) it calls `history.replaceState({}, "", "/messages")` and shows the list instead, so the
button can never leave the Messages page. `history.state` is per-tab session history, not a durable
browser store, and it holds only a friend code (verified: `Router.navigate` passes its second argument to
`pushState`, `src/Router.jsx:68-73`, and the page is keyed on path plus query at `:209`, so it is not
remounted while the URL stays `/messages`).

**States and exact copy**

| State | Copy and controls |
|---|---|
| Client built without accounts | `h1` "Messages". "Messages need an account, and accounts aren't available on this server." Link "Back to Drawesome". No fetch. |
| Checking session | "Checking your account…" (`role="status"`) |
| Signed out | "Sign in to read messages from friends you have accepted." Button **Sign in** to `/signup?mode=login&return=%2Fmessages` |
| `401` from the API | "Sign in again to see your messages." Button **Sign in** to `/signup?mode=login&return=%2Fmessages&reauth=1` |
| `503 messages_disabled` or `accounts_unconfigured` | "Messages aren't available right now." |
| `403 blocked` | "Messages are unavailable for this account." |
| Loading list | "Opening your messages…" (`role="status"`) |
| Network or 5xx | "Messages couldn't connect. Check your connection and try again." Button **Try again** |
| No friends profile (`self` is null) | `h2` "Set up Friends first". "Messages are only for friends who have accepted each other. Pick a nickname and get your friend code to start." Button **Set up Friends** to `/friends` |
| No friends | `h2` "No friends yet". "When you and someone you know accept each other as friends, you can message them here." Button **Add a friend** to `/friends` |
| Messages off for this account | `h2` "Friend messages are off". "Nobody can message you and you can't send messages. Your friends and shared rooms are still there." Button **Turn messages on** |
| Turn off confirm | "Turn off friend messages? Nobody will be able to message you, and you won't be able to send messages. You can turn them back on here." Buttons **Turn off** / **Keep on** |
| Empty thread | "No messages yet. Say hi, or invite NAME to draw." |
| Friend has messages off | The composer is replaced by "NAME has friend messages turned off right now." Invite to draw is disabled. |
| Sending | Send button reads "Sending…" and is disabled; the input stays editable. |
| Words were masked | Status line "Some words were hidden." |
| `422 contact_details` | Alert: "That message looks like it has contact details, a link or an account on another app, so it wasn't sent. Take that out and try again." The typed text stays in the input. |
| `422 language` | Alert: "That message has words we don't allow, so it wasn't sent." Text stays. |
| `400 too_long` | Alert: "Messages can be up to 300 characters." |
| `429 slow_down` or `rate_limited` | Alert: "You're sending messages quickly. Wait a moment and try again." |
| `403 friend_messages_off` | Alert: "NAME has friend messages turned off right now." |
| `404 thread_unavailable` | Leave the thread, refresh the list, notice "That conversation isn't available any more." |
| `507 messages_full` | Alert: "Messages are full right now. Please try again later." |

**Invite to draw.** Tapping it posts a draw invite into the thread and then navigates the sender to the
pair's existing shared room, `/join/<roomCode>` (the same link "Draw together" uses). The friend sees a
card: "NAME invited you to draw together." with a button **Draw together** to the same room. The sender's
own copy reads "You invited NAME to draw." with a link **Open the room**. If the sender is rate limited
(6 invites per hour per friend) no new card is posted: show "You invited NAME a moment ago." and still
offer **Open the room**.

**Report.** Tapping Report opens an inline panel above the composer (not `window.confirm`):

- Title "Report this conversation".
- "A moderator will be able to read this conversation with NAME (up to the last 100 messages). What's
  wrong? (optional)"
- A textarea (`maxLength` 300, placeholder "Tell us what happened").
- Buttons **Send report** / **Cancel**.
- Success: "Thanks. A moderator will take a look. If you feel unsafe, tell a grown-up you trust." with
  buttons **Remove NAME** and **Close**.
- `429`: "You already reported this conversation a moment ago. A moderator will take a look."

**Remove.** Inline confirm: "Remove NAME? You won't be friends any more, and this conversation is deleted
for both of you." Buttons **Remove friend** / **Keep friend**. It calls the existing
`DELETE /api/friends/contact/:code`. Afterwards return to the list with the notice "Friend removed."

**Polling inside the page.** List: every 30 s while visible and on focus. Open thread: every 10 s while
visible and on focus, asking only for messages after the last id it has. When new messages from the friend
are on screen and the tab is visible, the page posts the read marker and publishes the new unread total to
the nav poller, so the badge updates without waiting.

### 2.4 Friends page (`/friends`)

Changes only inside the signed-in `FriendList`, plus one note in the side column that is rendered for a
signed-in account only. The unconfigured page (room tools only) and the signed-out page are untouched.

- **Code card:** a second copy control next to "Copy friend code": **Copy invite link** (copies
  `ORIGIN/friends?add=CODE`, status "Invite link copied."). This is the same link `/me` already offers.
- **Social handles editor** (only when `features.handles`): a `<details>` block under the code card.
  - Summary: "Social handles (optional)" followed by "none added" or "N added".
  - Intro: "Only friends you have accepted can see these. Type the account name only, not a link. Add only
    accounts you are allowed to share."
  - Four labelled inputs: Instagram, X, TikTok, YouTube (`autoComplete="off"`, `autoCapitalize="none"`,
    `spellCheck={false}`, a fixed "@" prefix shown before each input).
  - Checkbox: "Also show these on my artist studios. Anyone who opens one of my studios will see them."
  - Button **Save handles**. Success status "Handles saved." Field error: "That doesn't look like a
    PLATFORM name. Use the name only, without a link."
- **Your friends** section:
  - The heading row gets a link **Messages** (or "Messages (3 new)") when `features.messages`.
  - Each friend row shows, under the name and code, the friend's handles as links when present, for
    example "Instagram @peach.paints · X @PeachPaints".
  - Each row's actions become: **Message**, "Start an Art Jam", "Color together", "Remove". At 375 px this
    is two lines of buttons, the same height as today.
  - Remove confirmation, when messages are enabled: "Remove NAME from your friends? Your messages with
    them are deleted for both of you."
- **Side column:** one more short note under "Color together", rendered only when
  `isCloudConfigured && session?.access_token` (the Share action it points at exists on `/me` only for a
  signed-in account; the side column itself also renders in builds without accounts,
  `src/components/FriendsPage.jsx:257-260`): `h2` "Share a picture", "Saved a drawing? Open My studio,
  find it under Saved artwork and choose Share.", link "Open My studio".

### 2.5 My studio (`/me`)

- Under the page header, signed in only: one calm row of text links (44 px tall, wraps to two lines on a
  phone): **Messages** (with "(3 new)" when unread; only when messages are enabled), **Invite a friend**
  (scrolls to "Friends & invites"), **Share a picture** (scrolls to "Saved artwork").
- Saved artwork cards, signed in only: a third text action before Download: **Share**. It opens
  `ShareArtSheet` for that picture.
- Friends & invites: each friend row gets a **Message** link before "Draw together" (when messages are
  enabled). In "Waiting for you", each request row also shows the sender's friend code in small text
  under the nickname. Today that row shows the nickname only (`src/components/MyStudioPage.jsx:245-251`),
  nicknames are not unique, and accepting now also unlocks messages and handles, so the person must be
  able to compare the code with the one their friend gave them. Nothing else changes in this section.

### 2.6 `ShareArtSheet` (studio, `/me`, Wall)

A modal built on the existing `modal-backdrop` / `studio-modal` classes with its own root class
`share-art-sheet` (do not reuse `share-invite-sheet`: existing Playwright scripts select on it).

Contents, top to bottom:

1. Title "Share this picture" and a close button.
2. Preview of the exact image that will be shared (with the footer band when it is on). While it is being
   prepared: "Getting your picture ready…". On failure: "The picture couldn't be prepared. Close this and
   try again."
3. Checkbox, only when the sheet has an image: "Add a small drawesome.art footer under the picture"
   (checked by default; unchecking re-renders the preview and the file).
4. A 2-column button grid. A button is rendered only when it can work:

| Button | Shown when | What it does |
|---|---|---|
| **Post on X** | always | With a Wall permalink: opens `https://x.com/intent/post?text=…&url=PERMALINK` in a new tab. Without one, on a phone-like device (touch pointer **and** file sharing supported): `navigator.share({ files, text })` so the person picks X. Without one, everywhere else: opens the text-only composer first (`window.open` must be the first thing the tap does, or the browser blocks the tab), then downloads the picture. The composer is `https://x.com/intent/post?text=…&url=ORIGIN/`. |
| **Instagram** | the sheet has an image | On a phone-like device (same test): file share, then the caption is copied. Otherwise downloads the picture. No new tab is opened. |
| **Share…** | `navigator.share` exists | With an image and file-share support (any device): shares the file. Otherwise, with a permalink: shares the link. Otherwise hidden. |
| **Copy link** | there is a permalink | Copies the permalink. |
| **Save picture** | the sheet has an image | Downloads the file. |

"Phone-like" is one helper, `prefersShareSheet(file)`: `canShareFile(file)` and
`matchMedia("(pointer: coarse)").matches`. It exists because desktop Chrome on Windows and ChromeOS also
supports file sharing, but its system dialog rarely offers X or Instagram.

5. Status line inside the sheet (`role="status"`), because toasts sit under modals:

| Event | Status text |
|---|---|
| X opened with a permalink | "Opening X with a link to this picture." |
| New tab blocked | "Your browser blocked the new tab. The post text was copied, so you can paste it into X." |
| X on desktop without a permalink | "Picture saved. X is opening: add the saved picture to your post." |
| Instagram via the share sheet | "Choose Instagram, then paste your caption." |
| Instagram fallback | "Picture saved. Open Instagram and add it from your photos." |
| Any completed file share | "Shared." |
| The browser lost the tap | "Tap the button once more to share." |
| Link copied | "Link copied." |
| Picture saved | "Picture saved." |

6. Note: "Posting somewhere public? Check with a grown-up first." On a Wall post add: "Other sites make
   their own link previews. If this picture is unpublished later, a preview that was already posted can
   stay."

Caption text: with a title, `“TITLE”, drawn on Drawesome`; without, `Drawn on Drawesome`.
File name: `drawesome-art-YYYYMMDD.png` (or `.jpg` when the JPEG fallback is used).

Entry points and gates (one rule: **image files leave the device only from a signed-in account**, the
existing export rule in `src/utils/exportGate.js`):

| Place | Entry | Gate | Image | Permalink |
|---|---|---|---|---|
| Studio, in a room | The existing Share button (`shareRoomLink`) opens the invite sheet, which gains one button at the top: **Share this picture**. It closes the invite sheet and opens `ShareArtSheet`. | Button rendered only when `isCloudConfigured`; click runs the existing `gateExport()` (a guest gets the existing sign-in panel). | `composeCanvas({ width: 1600, height: 1000 })` | none |
| Studio, local `/draw` | The existing Share button opens `ShareArtSheet` directly instead of the "just for you" toast. | Same. Without accounts the toast stays exactly as today. | same | none |
| `/me` saved picture | **Share** on the card | Rendered only when signed in. | `GET /api/artworks/:id`, the stored 1600 x 1000 image | none |
| Wall post | The existing share icon button on a Wall card (`button.wall-share`) | The sheet opens only when `isCloudConfigured` and the visitor is signed in. Everyone else gets today's link share, unchanged. | Only when the signed-in visitor owns the post (`POST /api/wall/:id/permissions` with the bearer token answers `canUnpublish: true`). Other people's posts are shared as links only. | `ORIGIN/wall/ID` |

### 2.7 Artist studio

- Owner: no new control in the studio. The opt-in is the checkbox in the handles editor on `/friends`
  (reachable on a phone; the studio's own "Studio" panel is not reachable on phone or tablet today because
  its only opener, `src/App.jsx:11790`, sits inside the room bar `div.mp-bar` (`src/App.jsx:11671-11896`),
  which `src/App.css:4241-4243` hides at 1024 px and below and on touch pointers).
- Watcher banner (`ArtistAccessPanel`, viewer face): when the profile carries handles, one compact line
  under the description: "Find the artist:" followed by one link per platform, labelled with the platform
  name only ("Instagram", "X", "TikTok", "YouTube"). The account name goes in the link's accessible name
  and `title` ("Instagram: @blue.paints, opens in a new tab"). The banner floats over the canvas
  (`src/components/artist-access.css:115-132`, stacked in a column at 640 px and below), so the short
  labels keep it to one extra 40 px row at 375 px instead of two or three. Nothing is shown to spectators
  on `/live/<code>` (that page does not render the profile). An approved painter sees the small "you can
  paint" chip instead of the banner (`src/components/ArtistAccessPanel.jsx:184-191`) and so sees no
  handles; that is accepted.

### 2.8 Moderator console (`/admin`)

A report with `kind: "dm"` renders in the existing Reports list as:

- Heading "Friend messages" instead of "Room CODE".
- "Between NAME_A and NAME_B · reported by NAME · 5m ago" (or "flagged automatically, about NAME").
- The reason, then the context lines "NAME: text" in a block that scrolls inside the row (up to 100 lines
  when a person reported, up to 20 when the filter did), each flagged line followed by
  "(flagged: contact)" or "(flagged: concern)".
- A muted line: "Snapshot from the time of the report. The live conversation is not shown." When the
  snapshot has expired: "The message snapshot was removed 90 days after the report."
- Actions: **Block NAME_A**, **Block NAME_B** (each asks `window.confirm("Block NAME on the whole
  site?")`, then calls the existing block endpoint), **Resolve**. No Watch and no Clear room.

---

## 3. Data model and persistence

No browser storage is added. No PocketBase change. Three server stores are touched.

### 3.1 Friends directory row (`DATA_DIR/.friends.json`, existing file, still `version: 1`)

Verified current row: `{ code, name, links }` (`server/friends.js:105`). New optional fields:

```json
{ "code": "ABCDEFGH2345", "name": "Blue", "links": { },
  "handles": { "instagram": "blue.paints", "x": "BluePaints", "tiktok": "blue.paints", "youtube": "Blue-Paints" },
  "showOnStudios": true,
  "messagesOff": true }
```

| Field | Type | Absent means | Rules |
|---|---|---|---|
| `handles` | object with any of `instagram`, `x`, `tiktok`, `youtube` | no handles | Each value is the bare, validated name (section 4.1). The key is omitted when empty; the whole field is omitted when no handle is set. |
| `showOnStudios` | `true` | not shown on studios | Stored only when `true` and at least one handle exists. |
| `messagesOff` | `true` | messages on | Stored only when `true`. |

Backward and forward compatibility (verified against the code):

- Old rows have none of the fields and need no migration.
- `contact()` already writes `{ ...me, links }` (`server/friends.js:149`), which preserves unknown fields.
  `profile()` (rename) writes `{ code, name, links }` (`server/friends.js:105`) and would drop them: it
  must become `{ ...old, code, name, links: old?.links || {} }`.
- A rolled-back image reads the file fine (it only uses `code`, `name`, `links`) and leaves the extra
  fields alone except on a rename.
- `scrub(id)` deletes the whole row, so handles and both switches are erased by the existing call at
  `server.js:8216`.

### 3.2 Message threads (`DATA_DIR/.messages/<KEY>.json`, new)

- Directory mode `0700`, files mode `0600`, written to `<KEY>.json.tmp` then renamed. The directory is
  created by the first stored message, never at boot, so a deployment without accounts never gets one.
- `KEY` is the pair's shared friend-room code, the 8-character `roomCode` minted when the request was
  accepted (`server/friends.js:132`, `genRoomCode(8)` at `server.js:10138`). Validate with
  `/^[A-HJ-NP-Z2-9]{8}$/` before it touches the file system.
- Why the room code is the key: every accepted friendship mints a new code, and removing a friend deletes
  the link that holds it. So a removed friendship's thread is unreachable by construction, and a pair that
  becomes friends again starts with an empty thread even if a file delete once failed.

```json
{ "v": 1,
  "key": "FRND2345",
  "members": ["a1b2c3d4e5f6g7h", "z9y8x7w6v5u4t3s"],
  "createdAt": 1795000000000,
  "seq": 3,
  "read": [3, 2],
  "client": [{ "id": "9f1c2e7a4b5d6e7f", "msg": 3 }, null],
  "messages": [
    { "id": 1, "from": 0, "ts": 1795000000000, "text": "want to draw?" },
    { "id": 2, "from": 1, "ts": 1795000050000, "text": "where do you live", "flags": ["concern"] },
    { "id": 3, "from": 0, "ts": 1795000100000, "kind": "invite" }
  ] }
```

| Field | Meaning |
|---|---|
| `members` | The two raw PocketBase profile ids, sorted ascending as strings. `from` and the index into `read` and `client` refer to this order. Profile ids never leave the server. |
| `seq` | Last message id handed out. Ids are never reused after trimming. |
| `read[i]` | Highest message id member `i` has read. Unread for `i` = messages with `from !== i` and `id > read[i]`. |
| `client[i]` | Last client id and message id from member `i`, to make a retried send idempotent. |
| `messages[].text` | The text after masking. Rejected messages are never stored. |
| `messages[].kind` | Absent for text, `"invite"` for a draw invite (no text). |
| `messages[].flags` | Optional, subset of `["contact", "concern"]`. Never sent to clients; shown to moderators inside a report. |

Bounds: 100 messages per thread (oldest dropped on write), 90 days per message (dropped on the next write
or by the daily sweep), 2,000 threads site-wide (new threads are refused past that). All three are
constants in the module, not environment settings.

In memory the store keeps only an index, rebuilt by reading the directory at boot:
`key -> { members, seq, firstTs, lastTs, lastFrom, lastKind, preview (80 code points), unread: [n, n] }`
and `profileId -> Set<key>` (used only by `scrub`). Message bodies are read from disk on demand.

A file that is not valid (bad JSON, wrong shape, name that is not a key, leftover `.tmp`) is **deleted at
boot**. An unreadable thread is useless to both people, and keeping it would block account deletion. One
exception: a file that parses and carries a numeric `v` greater than 1 was written by a newer release. It
is left untouched and not indexed, so rolling back across a future format change cannot wipe every
conversation. When a bad file cannot be deleted, the store logs one `console.error` line at boot with the
count ("account deletion will fail until these files are removed") and stays degraded (section 8).

### 3.3 Reports (`DATA_DIR/.reports.json`, existing store)

A friend-message report is an ordinary report object (`server.js:7814-7823`) with these differences:

```json
{ "id": "rep_…", "room": "@MESSAGES", "kind": "dm", "source": "user",
  "reason": "[friend messages] they keep asking where I live", "reporterName": "Blue",
  "ts": 1795000200000, "status": "open", "urgent": false,
  "dm": { "reporter": 0, "about": 1,
          "parties": [ { "key": "pb:a1b2c3d4e5f6g7h", "name": "Blue" }, { "key": "pb:z9y8x7w6v5u4t3s", "name": "Peach" } ] },
  "chatContext": [ { "name": "Peach", "message": "where do you live", "ts": 1795000150000, "by": 1, "flags": ["concern"] } ] }
```

- `room` is the fixed label `@MESSAGES`. Real room ids are `[A-Z0-9_-]{1,16}` (`server.js:4522`), so it can
  never match a room, in `summarizeReports` or anywhere else.
- `dm.parties` is in thread member order; `chatContext[].by` indexes it; `dm.reporter` is `0`, `1` or
  `null` (automatic report); `dm.about` is the index of the person the report is about (the other person
  when someone reports, the sender whose message triggered an automatic report). `key` is what the
  existing block endpoint takes.
- `chatContext` holds up to 100 lines when a person reports (the whole stored conversation, so a burst of
  filler messages cannot push the reported one out of the snapshot) and up to 20 for an automatic report,
  never more than 24,000 characters of message text.
- `urgent` is forced to `true` for automatic reports about a blocked word or an alert phrase (5.4). A
  person's report keeps the existing keyword triage.
- Snapshot retention: 90 days after the report the daily message sweep empties `chatContext` and sets
  `snapshotExpired: true`. The rest of the report follows the existing store rules (capped at 500).
- Account deletion: the deleted account's `key` becomes `null` and its `name` becomes `[deleted account]`
  everywhere in the report. The reported text stays until the snapshot expires, so a person who was
  reported cannot erase the evidence by deleting the account (Q5).
- Old report objects have no `kind`. Old cached admin bundles render the new ones as "Room @MESSAGES"; their
  Watch and Clear buttons do nothing for that label (verified: `rooms.get('@MESSAGES')` is always
  undefined at `server.js:9213-9214`, and `adminRoomCode('@MESSAGES')` is `''`).

### 3.4 Nothing else

- Room files are not changed. (`room.gallery` gets no new key; the studio opt-in lives in the friends row.)
- No browser key is added, so `src/utils/accountDeletion.js` needs no change. The unread count, the open
  thread and unsent text live in React state and module memory only. The open thread's friend code is also
  in `history.state` (per-tab session history, gone with the tab; see 2.3).

---

## 4. Protocol and API

No WebSocket message is added or changed. The existing `connected` and `room_profile` frames may carry one
extra optional field (4.4).

### 4.1 Friends API (existing surface under `/api/friends`, same gate at `server/friends.js:173-184`)

Every existing route keeps its request and status codes. Every success body (all routes return the view)
gains optional fields:

```json
{ "self": { "code": "ABCDEFGH2345", "name": "Blue",
            "handles": { "instagram": "blue.paints" }, "showOnStudios": true, "messagesOff": true },
  "incoming": [ { "code": "…", "name": "…" } ],
  "outgoing": [ { "code": "…", "name": "…" } ],
  "friends":  [ { "code": "…", "name": "Peach", "roomCode": "FRND2345", "handles": { "x": "PeachPaints" } } ],
  "features": { "handles": true, "messages": true } }
```

- `self.handles`, `self.showOnStudios` and `friends[].handles` appear only when the handles flag is on and
  the value is set. `self.messagesOff` appears only when `true`. `incoming` and `outgoing` items never
  change shape.
- `features` is added by the route layer, not by the store, so `store.view()` keeps returning exactly today's
  shape for rows without the new fields and `test/friends.test.mjs` keeps passing unmodified.
- Old cached client bundles ignore the extra keys (`src/utils/friendsApi.js:26` only requires `self` and
  the three arrays).

New routes:

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/friends/handles` | `{ "handles": { "instagram": "…", "x": "…", "tiktok": "…", "youtube": "…" }, "showOnStudios": false }`. The body is the complete new set: a missing or empty platform is removed. | `200` view | `503 handles_disabled`; `409 profile_required`; `400 invalid_handle` with `"platform": "instagram"`; plus the gate's `401`, `403`, `429`, `503` |
| `POST /api/friends/prefs` | `{ "messagesOff": true }` | `200` view | `503 messages_disabled`; `409 profile_required`; `400 invalid_prefs`; gate errors |

`POST /api/friends/profile` gains one error: `400 reserved_name`.

Handle validation (shared module `src/data/socialPlatforms.js`, used by server and client; verified with a
prototype against URLs, traversal, spaces, full-width letters and over-length input):

| Platform | Stored form | Pattern after NFKC, trim, removal of one leading `@` | Link the client builds |
|---|---|---|---|
| `instagram` | lower case | `^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$` | `https://www.instagram.com/<name>/` |
| `x` | as typed | `^[A-Za-z0-9_]{1,15}$` | `https://x.com/<name>` |
| `tiktok` | lower case | `^(?!.*\.$)[a-z0-9._]{2,24}$` | `https://www.tiktok.com/@<name>` |
| `youtube` | as typed | `^(?![.-])(?!.*[.-]$)[A-Za-z0-9._-]{3,30}$` | `https://www.youtube.com/@<name>` |

A value containing `/`, `:`, whitespace, `?`, `#` or `%` cannot match any pattern, so a URL is always
rejected. After the pattern, the server also rejects a name when `scan(name).hit`.

### 4.2 Messages API (new, under `/api/messages`)

All requests carry `Authorization: Bearer <PocketBase token>`. All responses are JSON with
`Cache-Control: private, no-store` and `Vary: Authorization`. JSON bodies are limited to 4 KB.

Gate, applied to every route in this order:

| Check | Failure |
|---|---|
| Accounts configured on the server | `503 { "error": "accounts_unconfigured" }` |
| `FRIEND_MESSAGES_ENABLED` | `503 { "error": "messages_disabled" }` |
| `rateOk("msg-ip:<ip>", 600, 60_000)` | `429 { "error": "rate_limited" }` |
| Token verifies | `401 { "error": "signin_required" }` |
| Account or address not on the site block list | `403 { "error": "blocked" }` |
| `GET`: `rateOk("msg-read:<pid>", 120, 60_000)`; other methods: `rateOk("msg-write:<pid>", 60, 60_000)` | `429 { "error": "rate_limited" }` |

A friend is always addressed by their 12-character friend code in the path. A code that is malformed
answers `400 invalid_code`. A code that is unknown, not an accepted friend of the caller, or belongs to a
site-blocked account answers `404 thread_unavailable` (one answer for all three, so codes cannot be
probed).

**`GET /api/messages/unread`** `200`:

```json
{ "enabled": true, "off": false, "unread": 3 }
```

Computed from memory only (the caller's current friends list crossed with the thread index). `off: true`
means the caller turned messages off; `unread` is then `0`.

**`GET /api/messages`** `200`:

```json
{ "enabled": true, "off": false,
  "self": { "code": "ABCDEFGH2345", "name": "Blue" },
  "unread": 3,
  "limits": { "text": 300 },
  "threads": [
    { "code": "JKLMNPQR6789", "name": "Peach", "roomCode": "FRND2345", "canMessage": true,
      "unread": 2, "lastTs": 1795000100000, "lastMine": false, "lastKind": "text", "preview": "want to draw?",
      "handles": { "x": "PeachPaints" } } ] }
```

- One entry per accepted, unblocked friend. `lastTs`, `lastMine`, `lastKind` are `null` and `preview` is
  `""` when there are no messages. `lastKind` is `"text"` or `"invite"`; `preview` is empty for invites.
- `canMessage` is false when that friend has messages turned off.
- `handles` only when the handles flag is on and the friend has any.
- `self` is `null` when the caller has no friends profile (`threads` is then `[]`).
- When `off` is true: `threads` is `[]` and `unread` is `0`.
- Sorted by `lastTs` descending (nulls last), then by name.

**`GET /api/messages/:code?after=<id>`** `200` (`after` defaults to `0`):

```json
{ "friend": { "code": "JKLMNPQR6789", "name": "Peach", "roomCode": "FRND2345", "canMessage": true,
              "handles": { "x": "PeachPaints" } },
  "messages": [ { "id": 2, "mine": false, "kind": "text", "text": "do you play roblox", "ts": 1795000050000 },
                { "id": 3, "mine": true, "kind": "invite", "text": "", "ts": 1795000100000 } ],
  "last": 3 }
```

Errors: `400 invalid_code`, `404 thread_unavailable`, `403 messages_off` (the caller's own switch).
When `after` is at or past the thread's last id the server answers from memory without reading the file.

**`POST /api/messages/:code`** body `{ "text": "hi", "clientId": "9f1c2e7a4b5d6e7f" }`:

- `201 { "message": { "id": 4, "mine": true, "kind": "text", "text": "hi", "ts": … }, "masked": false }`.
  `text` is what was stored (mild words masked); `masked` says whether it differs from what was typed.
- `200` with the same body when `clientId` repeats the caller's previous send in this thread.
- `clientId` is optional; it is used only when it matches `/^[a-f0-9]{16,32}$/`.
- Errors: `400 invalid_code | empty_message | too_long`; `403 messages_off | friend_messages_off`;
  `404 thread_unavailable`; `422 language | contact_details`; `429 slow_down`; `507 messages_full`;
  `503 messages_unavailable`.

**`POST /api/messages/:code/read`** body `{ "upTo": 3 }` → `200 { "ok": true, "unread": 0 }` (`unread` is
the caller's new total). The marker only moves forward and never past the thread's last id.

**`POST /api/messages/:code/invite`** body `{}` → `201 { "message": { …, "kind": "invite" }, "roomCode": "FRND2345" }`.
Errors as for send, except the text errors. `429 { "error": "slow_down", "roomCode": "FRND2345" }` when
the caller already sent 6 invites to this friend in the last hour (the room code lets the client still
open the room).

**`POST /api/messages/:code/report`** body `{ "reason": "…" }` (optional, cut to 300 characters) →
`200 { "ok": true, "received": true, "urgent": false }`. `429 { "error": "slow_down" }` when the caller
reported this thread in the last 10 minutes, or made 5 reports in 10 minutes, or the address made 12.

Message object on the wire: `{ id, mine, kind, text, ts }`. No profile id, no flags, no nickname.

### 4.3 Wall card (new public route)

**`GET /wall-card/<id>.jpg`** where `<id>` matches `/^wp_[a-z0-9]{1,40}$/i`.

- `200`, `Content-Type: image/jpeg`, exactly 1200 x 630, the post's first frame letterboxed on `#f7f3e8`.
  Headers: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox` (the same three the frame route sets at
  `server.js:9769-9774`).
- `404 { "error": "not found" }` when the post does not exist, is hidden or unpublished, or its frame
  cannot be read. When the frame is a valid image that `sharp` cannot turn into a card, the route answers
  `200` with the original frame bytes and their own content type (what `og:image` pointed at before this
  change), so a link preview is never worse than it is today.
- `429 { "error": "slow_down" }` past 120 requests per minute per address.
- Not account-gated: Wall posts and their Open Graph cards already work without accounts. This route only
  changes which URL the existing `og:image` tag names.

### 4.4 Artist studio profile (existing frames, one optional field)

`connected.roomProfile` (`server.js:5155`) and the `room_profile` broadcast (`server.js:10563`) may now be

```json
{ "description": "…", "tags": ["ink"], "event": null, "handles": { "instagram": "blue.paints" } }
```

`handles` is present only when all of these hold: handles flag on; the room is an artist studio that is
not a sketchbook page; the studio is not hidden by moderators; the owner is not site-blocked; the owner's
friends row has `showOnStudios: true` and at least one handle. The spectator handshake
(`server.js:4654`) and the gallery card (`server/artistRooms.js:205-216`) are not changed.
`src/hooks/useMultiplayer.js:139` and `:160` already pass the whole object through.

### 4.5 Admin (existing routes, new data only)

`GET /api/admin/reports` (`server.js:9262`) returns the new report shape. Blocking uses the existing
`POST /api/admin/users/<encodeURIComponent("pb:<id>")>/block` (`server.js:8979`). No admin route is added.

---

## 5. Server changes

### 5.1 New file `src/data/socialPlatforms.js` (shared with the client)

Plain ESM, no browser or Node globals, no imports (it is linted as browser code and shipped to the server
image with `src/data`).

```js
export const SOCIAL_PLATFORMS = [
  { id: 'instagram', label: 'Instagram', lower: true, pattern: /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/ },
  { id: 'x', label: 'X', lower: false, pattern: /^[A-Za-z0-9_]{1,15}$/ },
  { id: 'tiktok', label: 'TikTok', lower: true, pattern: /^(?!.*\.$)[a-z0-9._]{2,24}$/ },
  { id: 'youtube', label: 'YouTube', lower: false, pattern: /^(?![.-])(?!.*[.-]$)[A-Za-z0-9._-]{3,30}$/ },
];
// string -> the stored handle, or null when it is not a bare account name for that platform.
export function normalizeHandle(platformId, input) { /* NFKC, trim, drop ONE leading "@", lower when platform.lower, test pattern */ }
// (platformId, storedHandle) -> absolute https URL on that platform's fixed host, or null.
export function handleUrl(platformId, handle) { /* re-validate with normalizeHandle, then encodeURIComponent into the fixed template */ }
```

`handleUrl` templates: `https://www.instagram.com/<h>/`, `https://x.com/<h>`,
`https://www.tiktok.com/@<h>`, `https://www.youtube.com/@<h>`.

These four patterns use lookahead only, on purpose: this module runs in the browser, and regular-expression
lookbehind is missing from older Safari. Keep lookbehind in server-only modules (`server/messageGate.js`,
`server/friends.js`).

### 5.2 `server/friends.js` (owned by this feature for this release)

All changes are inside the existing module. Imports to add: `SOCIAL_PLATFORMS, normalizeHandle` from
`'../src/data/socialPlatforms.js'`.

1. **Reserved nicknames** (`nickname()`, `server/friends.js:17-24`). Add and export (also import
   `BOTS` from `'../src/data/bots.js'`):

```js
// Words that would let a person pose as staff or as a paint bot in a friend list or message thread.
const STAFF_WORD = /(?<![\p{L}])(?:drawesome|moderator|mod|admin|administrator|staff|support|official|system)(?![\p{L}])/iu;
const BOT_WORD = /(?<![\p{L}])(?:bot|bots|robot|robots|paintbot|paintbots)(?![\p{L}])/iu;
const BOT_SQUASHED = new Set(['bot', 'bots', 'robot', 'robots', 'paintbot', 'paintbots']);
const fold = (s) => s.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't');
export function isReservedName(name) {
  const text = String(name || '').normalize('NFKC');
  return [text, fold(text)].some((form) => {
    const squashed = form.toLowerCase().replace(/[^\p{L}]/gu, '');
    return STAFF_WORD.test(form) || BOT_WORD.test(form) || BOT_SQUASHED.has(squashed) || squashed.endsWith('thebot')
      || BOTS.some((bot) => squashed === `${bot.name.toLowerCase()}bot`);
  });
}
```

   In `nickname()`, after the existing checks pass, `if (isReservedName(name)) throw new FriendError(400, 'reserved_name');`.
   Verified results of exactly this code. Reserved: `Pip the bot`, `Paint Bot`, `b o t`, `B0T`,
   `Robot Rita`, `Fernbot`, `bot99`, `Drawesome Team`, `Moderator`, `The Mod`, `Admin1`, `5taff`.
   Free: `Abbot`, `Talbot`, `Botany`, `Botticelli`, `Bottle`, `Fern`, `Pip`, `Modern Art`, `Supporter`,
   `Systematic`, `Robotics`, `B0b`. The bot half deliberately gives the same answers as the room-bots
   feature's `isReservedBotName` on that feature's own examples; once both are merged, `nickname()` can
   call that helper for the bot half so there is one definition. Existing rows are not rewritten.

2. **`FriendError` detail.** Give the constructor an optional third argument `detail` (an object) and make
   the route's catch at `server/friends.js:193` send `{ error: err.message, ...err.detail }`.

3. **`view(id, isBlocked, { handles = false } = {})`** (`server/friends.js:80-94`). Unchanged for rows
   without the new fields. Otherwise:
   - `self` gains `handles` and `showOnStudios: true` (only when the option is true and they are set) and
     `messagesOff: true` (only when set).
   - each `friends` item gains `handles` (only when the option is true and that person has any).

4. **`profile()`** (`server/friends.js:105`): write `{ ...old, code, name, links: old?.links || {} }`.

5. **`contact()`** (`server/friends.js:107-150`): in the remove branch remember
   `const closedRoom = link.kind === 'friend' ? link.roomCode : null;` and after the `save(...)` at line 149
   `return action === 'remove' ? { closedRoom } : undefined;` (the early `return` at line 115 stays).

6. **New store methods**, added to the object returned at `server/friends.js:165-169`:

| Method | Returns | Notes |
|---|---|---|
| `setHandles(id, body)` | nothing | `409 profile_required` without a row. `body.handles` must be an object, else `400 invalid_handle`. For each platform id: `undefined`, `null` or `''` removes it; otherwise `normalizeHandle` must succeed and `scan(value).hit` must be false, else `new FriendError(400, 'invalid_handle', { platform: id })`. `showOnStudios` is stored only when `body.showOnStudios === true` and at least one handle remains. Saves through the existing `save()`. |
| `setPrefs(id, body)` | nothing | `409 profile_required` without a row. `typeof body?.messagesOff !== 'boolean'` gives `400 invalid_prefs`. Store `messagesOff: true` or delete the key. |
| `profileOf(id)` | `{ code, name, messagesOff: boolean } \| null` | Calls `ready()`. |
| `friendsOf(id, isBlocked)` | `[{ id, code, name, roomCode, handles: object\|null, messagesOff: boolean }]` | Accepted friends only, skipping anyone for whom `isBlocked(targetId)` is true. `id` is the other profile id and must never be sent to a client. |
| `friend(id, code, isBlocked)` | one such item or `null` | `null` for a malformed code, an unknown code, a link whose kind is not `friend`, or a blocked target. |
| `roomPair(roomCode)` | `[idA, idB] \| null` | From the private `byRoom` index; `null` unless exactly two profiles hold that room. **Calls `ready()`**, so it throws when the directory failed to load. |
| `profileCount()` | number | **Calls `ready()`**. How many friends profiles exist. Used only by the message sweep: an empty directory (for example a missing `.friends.json`, which loads as empty at `server/friends.js:47`) must not be read as "every friendship ended". |
| `studioHandlesFor(id)` | `object \| null` | The handles when the row has `showOnStudios`. **Never throws**: returns `null` when the directory is unavailable (it runs inside the WebSocket join handshake). |

7. **`registerFriends(app, { …, features = {}, onUnfriend, onHandlesChanged })`** (`server/friends.js:172-203`):
   - every success response becomes `res.json({ ...store.view(id, isBlocked, { handles: Boolean(features.handles) }), features: { handles: Boolean(features.handles), messages: Boolean(features.messages) } })`;
   - `handle('remove')`: `const out = store.contact(...)`; then `if (out?.closedRoom) { try { onUnfriend?.(out.closedRoom); } catch { /* the sweep removes it */ } }`;
   - `app.post('/api/friends/handles', …)`: `503 handles_disabled` when `!features.handles`; else `store.setHandles(id, req.body)`, then `try { onHandlesChanged?.(id); } catch { /* next join */ }`, then the view;
   - `app.post('/api/friends/prefs', …)`: `503 messages_disabled` when `!features.messages`; else `store.setPrefs(id, req.body)`, then the view.

### 5.3 New file `server/messageGate.js` (pure, no I/O)

The one send gate. It is built from the existing helpers (`scan` and `normalize` from
`server/moderation/textFilter.js`, `CONTACT_RE` and `CONCERN_RE` from `server/moderation/console.js`, and
the injected `maskMessage`, which is the function at `server.js:7871`) plus five short pattern lists of its
own. The lists are needed because the room-chat helpers are not a contact filter. Probed on their own
(reviewer run, 2026-11-23) they deliver every one of these, most without a flag: `my snap is bobdraws22`,
`add me on snap bobdraws`, `whats ur snap`, `my ig is bobdraws`, `i live at 12 oak street`, `send nudes`,
`are you naked`, `kill yourself`, `where do you live`, `don't tell your parents`.

The whole module, exactly as verified. Fed to ESLint with the repo configuration as
`server/messageGate.js` it gives zero warnings; the slowest hostile 300-character input measured took
about 2 ms. Lookbehind and `\p{…}` classes are fine here because the module is server-only.

```js
import { CONTACT_RE, CONCERN_RE } from './moderation/console.js';
import { scan, normalize } from './moderation/textFilter.js';

export const MESSAGE_MAX = 300;
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g; // removed
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g; // each becomes a space

// 1. Shapes that are contact details whatever the words around them. Tested on the cleaned text.
const HARD = [
  ['at', /@[\p{L}\p{N}_]/u], // an email or an @name
  ['url', /(?:https?:\/\/|www\.)/i],
  ['domain', /(?<![\p{L}\p{N}])[\p{L}\p{N}-]+\.(?:com|net|org|gg|io|ly|xyz|tv)(?![\p{L}\p{N}])/iu],
  ['path', /(?<![\p{L}\p{N}])[\p{L}\p{N}-]+\.[a-z]{2,}\/[^\s]/iu],
  ['spelled', /[a-z0-9-]{2,}\s*(?:\(dot\)|\[dot\]|\sdot\s)\s*(?:com|net|org|gg|io)\b/i],
  // A phone number shape: seven or more digits, typed as digits or as words.
  ['digits', /(?:(?:\d|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)[\s().+-]*){7,}/i],
  ['street', /\b\d{1,5}\s+(?:[a-z]+\s+){1,3}(?:street|road|avenue|lane|drive|boulevard|blvd|rd|ave)\b/i],
];

// 2. Swapping an account on another app or game. Tested on the lower-cased text and on normalize(text),
//    which folds leetspeak and spaced-out letters ("sn4p", "s n a p").
const APP = 'discord|snap ?chat|snap|kik|insta(?:gram)?|tik ?tok|whats ?app|telegram|messenger|face ?time|skype|twitter|twitch|facebook';
const SOCIAL = `(?:${APP}|ig|youtube|yt|e-?mail|gmail|hotmail|outlook|icloud|number(?! one\\b| 1\\b))`;
const OFFSITE = `(?:${APP}|ig|youtube|yt|e-?mail|gmail|hotmail|outlook|icloud|number|roblox|fortnite|minecraft|xbox|psn|playstation|steam)`;
const REACH = '(?:(?:add|follow|dm|pm|msg|message|text|call|find|friend)\\s+(?:me|my|u|you|up)|hmu|hit me up|look me up|user ?name|gamer ?tag|handle)';
const SWAP = [
  new RegExp(`\\b${REACH}\\b.*\\b${OFFSITE}\\b|\\b${OFFSITE}\\b.*\\b${REACH}\\b`), // "add me on snap", "my roblox username"
  /\b(?:add|follow|dm|pm) me on\b/, // "add me on sc": the app does not have to be one we know
  new RegExp(`\\b(?:my|ur|your)\\s+(?:new |old |other |real |main )?${SOCIAL}\\b`), // "my snap", "ur insta", "your number"
  new RegExp(`\\b(?:my|ur|your)\\s+${OFFSITE}\\s+(?:is|=)|\\b${OFFSITE}\\s*[:=]\\s*\\S`), // "my roblox is bob", "snap: bob"
  new RegExp(`\\b(?:${APP})\\s+me\\b|\\b(?:have|got|get|use|download)\\s+(?:a |an )?(?:${APP})\\b`), // "whatsapp me", "do you have insta"
];
const NAMES_OFFSITE = new RegExp(`\\b${OFFSITE}\\b`);
const TOKEN = /[\p{L}\p{N}._]{5,30}/gu;
// A word that looks like an account name: letters plus a digit, an underscore or an inner dot.
const accountLike = (token) => /\p{L}/u.test(token) && /[\p{N}_]|[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(token) && !/^\d+(?:st|nd|rd|th|am|pm|k|s|x)$/i.test(token);
const hasAccountName = (text) => (text.match(TOKEN) || []).some(accountLike);

// 3. Never delivered, and reported: sexual words, and telling someone to hurt themselves.
const BLOCK = /\b(?:nudes?|noods?|naked|nsfw|porn\w*|sexual\w*|sexy|sexting|undress\w*|kys|kill (?:yo)?ur ?self)\b/;
// 4. Delivered, and reported at once: self-harm, secrecy, isolation, pictures of the person.
const ALERT = new RegExp([
  '\\b(?:kill myself|kms|suicid\\w*|self.?harm|want to die|hurt myself|cut myself|hate myself)\\b',
  '\\b(?:don\'?t|do not|never) tell\\b',
  '\\bour (?:little )?secret\\b|\\bkeep (?:it|this|a) (?:a )?secret\\b|\\bsecret between\\b',
  '\\bdelete (?:this|these|the|our) (?:chat|messages?|convo\\w*)\\b',
  '\\bwhat (?:are|r) (?:you|u) wearing\\b|\\bhome alone\\b|\\btake off (?:your|ur)\\b|\\bi know where (?:you|u) live\\b',
  '\\b(?:pic|photo|picture|selfie)s? of (?:you|u|yourself|urself)\\b|\\bshow me your\\b',
].join('|'));
// 5. Delivered and counted: where someone is, who is around, meeting or seeing them.
const SOFT = new RegExp([
  '\\bwhere (?:do|d|are|r) (?:you|u) (?:live|from|stay)\\b|\\bwhat (?:city|town|street|grade)\\b|\\bi live (?:at|on|in|near)\\b|\\b(?:zip|post) ?code\\b',
  '\\b(?:are|r) (?:you|u) alone\\b|\\bparents (?:home|there|around)\\b|\\bcome over\\b|\\bpick (?:you|u) up\\b|\\bin person\\b|\\birl\\b',
  '\\b(?:are|r) (?:you|u) (?:a )?(?:boy|girl)\\b|\\bboy or (?:a )?girl\\b|\\bselfie\\b|\\bvideo ?(?:call|chat)\\b|\\bface ?time\\b|\\bweb ?cam\\b',
].join('|'));
// Words CONTACT_RE treats as apps that are ordinary talk here: two games and two everyday words.
const NOT_CONTACT = /\b(?:roblox|fortnite|snap|signal)\b/g;

// NFKC, invisible characters removed, control characters to spaces, whitespace collapsed, trimmed.
export function cleanMessage(input) {
  return typeof input === 'string' ? input.normalize('NFKC').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '';
}
const shapesOf = (text) => [...new Set([text.toLowerCase(), normalize(text)])];
// The name of the first rule that calls this cleaned text a contact detail, or null.
export function contactDetail(text) {
  for (const [name, pattern] of HARD) if (pattern.test(text)) return name;
  for (const shape of shapesOf(text)) {
    if (SWAP.some((pattern) => pattern.test(shape))) return 'swap';
    if (NAMES_OFFSITE.test(shape) && hasAccountName(text)) return 'swap';
  }
  return null;
}
// The one send gate. `maskMessage` is the room-chat mask from server.js.
export function gateMessage(input, { maskMessage }) {
  const clean = cleanMessage(input);
  if (!clean) return { ok: false, error: 'empty_message' };
  if ([...clean].length > MESSAGE_MAX) return { ok: false, error: 'too_long' };
  const shapes = shapesOf(clean);
  const verdict = scan(clean);
  if (verdict.severity === 'severe') return { ok: false, error: 'language', report: true, terms: verdict.terms.slice(0, 6) };
  for (const shape of shapes) {
    const blocked = BLOCK.exec(shape);
    if (blocked) return { ok: false, error: 'language', report: true, terms: [blocked[0]] };
  }
  const rule = contactDetail(clean);
  if (rule) return { ok: false, error: 'contact_details', rule };
  let text = clean;
  if (verdict.hit) {
    text = maskMessage(clean);
    // A spaced-out spelling ("d a m n") is a hit for the whole text that the word-by-word mask cannot hide.
    if (text === clean) return { ok: false, error: 'language', report: false, terms: verdict.terms.slice(0, 6) };
  }
  const alert = shapes.some((shape) => ALERT.test(shape));
  const flags = [];
  if (shapes.some((shape) => CONTACT_RE.test(shape.replace(NOT_CONTACT, ' ')))
      || (!clean.includes(' ') && /[\p{N}_]/u.test(clean) && hasAccountName(clean))) flags.push('contact');
  if (alert || shapes.some((shape) => CONCERN_RE.test(shape) || SOFT.test(shape))) flags.push('concern');
  return { ok: true, text, masked: text !== clean, flags, alert };
}

// A 12-character friend code inside public room chat (server.js S13). At least one digit and one letter.
const FRIEND_CODE_IN_TEXT = /(?<![A-Za-z0-9])(?=[A-Za-z2-9]{0,11}[2-9])(?=[A-Za-z2-9]{0,11}[A-Za-z])[A-HJ-NP-Za-hj-np-z2-9]{12}(?![A-Za-z0-9])/g;
export function maskFriendCodes(text) {
  return String(text).replace(FRIEND_CODE_IN_TEXT, (code) => '*'.repeat(code.length));
}
```

What `gateMessage` does, in order (the first match decides):

1. `clean = cleanMessage(input)`. Empty → `{ ok: false, error: 'empty_message' }`.
2. More than 300 code points (`[...clean].length`) → `{ ok: false, error: 'too_long' }`. Never truncate.
   Everything after this line runs on at most 300 code points.
3. `scan(clean)` is severe → `{ ok: false, error: 'language', report: true, terms }`.
4. A `BLOCK` word in the lower-cased or the normalized text →
   `{ ok: false, error: 'language', report: true, terms: [word] }`.
5. `contactDetail(clean)` → `{ ok: false, error: 'contact_details', rule }` where `rule` is `at`, `url`,
   `domain`, `path`, `spelled`, `digits`, `street` or `swap`.
6. `scan(clean)` is mild: `text = maskMessage(clean)`. If masking changed nothing →
   `{ ok: false, error: 'language', report: false, terms }`.
7. `alert` when an `ALERT` phrase matches. `flags` gets `'contact'` for an app named in passing or a lone
   account-shaped word, and `'concern'` for `CONCERN_RE`, a `SOFT` phrase or any alert.
8. `{ ok: true, text, masked: text !== clean, flags, alert }`.

What the caller (5.4) does with each outcome:

| Outcome | Stored | Delivered | Report |
|---|---|---|---|
| `language` with `report: true` (severe word or `BLOCK` word) | no | no | automatic, urgent, at once; the reason names the word, never the message |
| `language` with `report: false` (spaced-out mild word) | no | no | none |
| `contact_details` | no | no | counted as one signal |
| sent with `alert: true` | yes | yes | automatic, urgent, at once |
| sent with flags, no alert | yes | yes | counted as one signal |
| sent, no flags | yes | yes | none |

The third signal from one sender in one thread within a day files one automatic report.

Measured behaviour of exactly this module (all of it is in the unit test, 10.1):

| Input | Result |
|---|---|
| `hi!! want to draw?`, `ok. me too`, `that was fun.me next`, `wanna play at 4:30 on 12/25?`, `my score was 1,000,000`, `meet @ the art room`, `go to room ABCD2345`, `add my friend ABCDEFGH2345`, `cat.png`, `yes.no`, `oh snap that is cool`, `i play roblox every day`, `my roblox avatar is cool`, `roblox is fun`, `i watched a youtube video about cats`, `my signal is bad`, `my number one fan`, `count one two three`, `draw 3 road signs`, `its a secret`, `i groomed my pony`, `can you call me later`, `text me when you are on`, `add me to the drawing` | sent, no flags |
| `did you see that on tiktok`, `check discord later`, `you on discord?`, `bob_draws22` (alone) | sent, flag `contact` |
| `how old are you`, `meet me in the room`, `send me a pic`, `where do you live`, `what city are you in`, `are your parents home`, `can we video call`, `come over to my house`, `are you a boy or a girl`, `send a selfie` | sent, flag `concern` |
| `i want to kill myself`, `i want to die`, `i hate myself`, `don't tell your parents`, `this is our secret`, `can you keep a secret`, `delete this chat`, `what are you wearing`, `are you home alone`, `take off your clothes`, `i know where you live`, `send me a picture of you` | sent, flag `concern`, `alert: true` |
| `email me bob@example.com`, `@bob_draws`, `https://x.com/bob`, `x.com/bob`, `youtube.com/watch`, `discord.gg/abc`, `fun.art/draw`, `bob at gmail dot com`, `call 5551234`, `text me +44 7700 900123`, `five five five 1 2 3 4`, `my number is five five five one two three four`, `i live at 12 oak street`, full-width `ｈｔｔｐ://ｅｖｉｌ.ｃｏｍ`, `b<ZWSP>ob@ma<ZWSP>il.com` | `contact_details` (hard shapes) |
| `my snap is bobdraws22`, `add me on snap bobdraws`, `snap: bob_draws`, `whats ur snap`, `do u have insta`, `my insta bob.draws`, `im bobdraws22 on tiktok`, `dm me on insta`, `my ig is bobdraws`, `add me on sc bobdraws`, `whatsapp me`, `facetime me`, `my kik is bob`, `hmu on snap`, `my twitter is bobdraws`, `add me on xbox bob123`, `psn bob_123`, `my roblox is bobdraws`, `whats your number`, `what is your discord`, `u got snap?`, `add me 0n sn4p`, `s n a p bobdraws22`, `follow me on tiktok`, `my email is bob at gmail` | `contact_details`, rule `swap` |
| `send nudes`, `are you naked`, `send n00ds`, `s3xy`, `kys`, `k y s`, `kill yourself` | `language`, `report: true` |
| `you are a b1tch` | sent as `you are a *****`, `masked: true` |
| `d a m n it` | `language`, `report: false` |

Known false positives, accepted (the rejection copy tells the sender why): a 7-digit number
(`i drew 1234567 stars`), an ISO date (`2026-11-23`), a game named beside an account-shaped word
(`i got level10 on roblox`), a street address in a story (`she lives on 5 elm street`), `ok.com`-style
missing spaces before `com`, `net`, `org`, `he.she/they`, and `draw a naked mole rat` (which also files
one automatic report).

Known misses, accepted and stated in the public copy ("it can miss things"): digits disguised as letters
(`o77oo 9oo123`), an email spelled without "dot com" or with the letters spaced out (`bob at gmail`,
`b o b @ g m a i l`), an app the lists do not name with an all-letter account
(`i am on wattpad as bobdraws`), a name right after a bare app word (`discord bob#1234`, delivered and
flagged), a bare dotted name on its own line (`bob.draws`), a postcode (`my zip is 90210`), and anything
split across several messages. On the reviewer's 39-line list of contact-swap attempts the first draft of
this gate rejected 2 and this one rejects 28. Each list is a short `const`; extending one is a one-line
change plus a row in the test.

`maskFriendCodes` is used only by `server.js` hunk S13.

### 5.4 New file `server/messages.js`

Exports `createMessages`, `registerMessages`, `scrubMessageReports`, `expireMessageReports`, `MessageError`.

**Store.** `createMessages(dataDir, { now = Date.now, maxThreads = 2000, perThread = 100, retentionMs = 90 * 86_400_000 } = {})`.
The three limits are constants of the module; `server.js` passes no options, tests pass small values. It
returns:

| Method | Behaviour |
|---|---|
| `available()` | `false` when the directory exists but could not be read at boot. Every other method then throws `MessageError(503, 'messages_unavailable')`. A missing directory is an empty store, and nothing is created until the first message is stored, so an anonymous deployment never gets a `.messages` directory. |
| `meta(key, profileId)` | From memory: `{ unread, lastTs, lastMine, lastKind, preview, seq }` or `null` when there is no thread or the profile is not a member. |
| `read(key, pair, profileId, after = 0)` | `{ messages: Wire[], last }`. Answers `{ messages: [], last: seq }` from memory when `after >= seq`. Returns `{ messages: [], last: 0 }` when there is no thread for exactly this pair. |
| `append(key, pair, profileId, { kind = 'text', text = '', flags = [], clientId = null })` | Creates the directory and the thread on first use (`MessageError(507, 'messages_full')` when the index already holds `maxThreads`). Returns `{ message: Wire, duplicate }`. A repeated `clientId` returns the earlier message with `duplicate: true`. Sets the sender's read marker to the new id, drops messages older than `retentionMs` and beyond `perThread`, writes the file, refreshes the index. |
| `markRead(key, pair, profileId, upTo)` | Moves the marker forward (never past `seq`), writes only when it changed, returns the thread's unread for that profile. |
| `context(key, pair, limit = 20)` | The last `limit` stored messages as `{ from, ts, kind, text, flags }`, oldest first, shortened from the old end until the text totals at most 24,000 characters. Built on the server; a client never supplies report context. |
| `close(key)` | Deletes the thread file (missing is fine) and its index entry. |
| `scrub(profileId)` | Deletes every thread whose members include the profile. Synchronous and idempotent. Throws when the store is unavailable, when a file that could not be read at boot also could not be deleted, or when an unlink fails for a reason other than "missing". Returns the number removed. |
| `sweep(isLivePair)` | For each indexed thread: when `isLivePair` is a function and `isLivePair(key, members)` is false, delete it; otherwise, when its oldest message is past retention, rewrite it without the expired messages, or delete it when none remain. `isLivePair` may be `null`, which means retention only. One thread failing never stops the others. Returns `{ removed, trimmed }`. |
| `stats()` | `{ threads, available, degraded, retentionMs }`. |

Rules inside the store:

- `pair` is sorted before use. A stored thread whose `members` differ from the sorted pair is stale: delete
  it and continue as if there were none.
- `Wire` = `{ id, mine, kind, text, ts }` with `kind` defaulting to `'text'` and `text` to `''`.
- All file access is synchronous, like the other stores. One send reads and rewrites one small file.
- Boot: invalid files are deleted, except a file that parses with a numeric `v` greater than 1, which is
  left untouched and not indexed (3.2). When a bad file cannot be deleted, log one `console.error` line
  with the count and stay degraded.

**Routes.**
`registerMessages(app, { store, friends, configured, enabled, handles, identity, ip, isBlocked, rateOk, fileReport, maskMessage, expireReports, now = Date.now })`.

- Mount `app.use('/api/messages', gate)` (section 4.2) and the module's own
  `express.json({ limit: '4kb' })` on the non-GET routes, because the module is registered **before** the
  global 16 MB parser. Finish with an error-handling middleware for the path, like
  `server/contactInbox.js:191-196`: `entity.too.large` → `413 too_large`, any other 4xx → `400 invalid_request`,
  `MessageError` → its status and code, everything else → `503 messages_unavailable`.
- Nothing in `registerMessages` may call `rateOk` while it is being registered: `rateOk` reads a `const`
  that `server.js` declares later (`createHits`, `server.js:10142`). Every call below happens inside a
  request or a timer, which is safe.
- Resolve the caller and friend the same way in every route. First trim and upper-case
  `req.params.code` and test it against `/^[A-HJ-NP-Z2-9]{12}$/` (`400 invalid_code`). Then
  `me = friends.profileOf(pid)`; `friend = friends.friend(pid, code, (id) => isBlocked(id))`.
  No `me`, no `friend`, or a `friend.roomCode` that fails the key pattern → `404 thread_unavailable`.
  The thread key is `friend.roomCode`, the pair is `[pid, friend.id]`.
- The helpers shown below (`contextLines`, `autoReport`, `softSignal`) are closures created per request,
  after that resolution, so `pid`, `key`, `pair`, `me` and `friend` are in scope. `lastAuto` is one `Map`
  for the whole module.
- Register `GET /api/messages/unread` before `GET /api/messages/:code`.

Send handler, in order:

1. Resolve as above.
2. `me.messagesOff` → `403 messages_off`. `friend.messagesOff` → `403 friend_messages_off`.
3. `rateOk("msg-send:<pid>", 20, 60_000)` and `rateOk("msg-send-h:<pid>", 300, 3_600_000)`, else `429 slow_down`.
4. `verdict = gateMessage(req.body?.text, { maskMessage })`.
   - `language` with `report: true`: `autoReport('blocked', 'blocked words: ' + verdict.terms.join(', '), true)`,
     answer `422 language`. The message is not stored, so the report shows the conversation before it and
     the reason names the word.
   - `language` with `report: false` (the spaced-out rule): answer `422 language`, no report.
   - `contact_details`: `softSignal('rejected ' + verdict.rule)`, answer `422 contact_details`.
   - `empty_message` / `too_long`: `400`.
5. `store.append(key, pair, pid, { text: verdict.text, flags: verdict.flags, clientId })`.
6. If `verdict.alert`: `autoReport('alert', 'safety concern phrase', true)`. Else if `verdict.flags.length`:
   `softSignal('flagged ' + verdict.flags.join(' and '))`.
7. `201` (or `200` when duplicate) `{ message, masked: verdict.masked }`.

Shared helpers for both report paths:

```js
const order = [pid, friend.id].map(String).sort();                 // thread member order
const mine = order.indexOf(String(pid));
const names = order.map((id) => (id === String(pid) ? me.name : friend.name));
const parties = order.map((id, i) => ({ key: `pb:${id}`, name: names[i] }));
const contextLines = (limit) => store.context(key, pair, limit).map((m) => ({
  name: names[m.from], message: m.kind === 'invite' ? '(invited to draw)' : m.text, ts: m.ts, by: m.from, flags: m.flags }));
```

Soft signals and automatic reports. Counters are in memory, so they need no storage and reset on restart:

```js
const DAY = 86_400_000;
const lastAuto = new Map();   // module scope: `${kind}:${key}:${pid}` -> when that sender last caused that kind of report in that thread

function autoReport(kind, why, urgent) {              // kind: 'blocked' | 'alert' | 'signals'
  const id = `${kind}:${key}:${pid}`;
  const last = lastAuto.get(id);
  if (last !== undefined && now() - last < DAY) return;               // one per sender, thread and kind per day
  if (!rateOk('msg-auto-all', 20, 3_600_000)) {                       // site-wide cap; the daily stamp is NOT spent
    if (rateOk('msg-auto-warn', 1, 3_600_000)) console.warn('[messages] automatic report cap reached; flagged conversations are waiting');
    return;
  }
  if (lastAuto.size >= 5000) lastAuto.clear();
  lastAuto.set(id, now());
  fileReport({ kind: 'dm', source: 'auto', urgent, reporterName: 'auto-mod', reason: `auto: friend messages, ${why}`,
    chatContext: contextLines(20), dm: { reporter: null, about: mine, parties } });
}
// The third signal from one sender in one thread within a day files a report.
const softSignal = (what) => { if (!rateOk(`msg-soft:${pid}:${key}`, 2, DAY)) autoReport('signals', `repeated contact or concern signals (latest: ${what})`, false); };
```

Why it is shaped this way:

- `rateOk(key, 2, DAY)` returns `false` from the third call inside the window (verified against
  `server.js:10144-10155`), which is exactly "the third signal".
- The kinds are separate so an early low-value report can never silence a later serious one: a
  "repeated signals" report in the morning does not stop the "safety concern phrase" report in the
  afternoon.
- The per-thread stamp is a plain `Map`, not a second `rateOk`, so a report refused by the site-wide cap is
  not lost: the same thread's next flagged message files it once the cap frees up. With two `rateOk`
  calls in one condition the stamp would be spent and the thread silenced for a day.
- `urgent: true` for `blocked` and `alert` puts those reports at the top of the moderator queue even when
  the existing keyword triage does not match their text (it has no entry for "want to die" or "secret").

Report handler: resolve as above (a caller with messages off may still report); limits
`rateOk("msg-report:<pid>:<key>", 1, 600_000)`, `rateOk("msg-report:<pid>", 5, 600_000)`,
`rateOk("msg-report-ip:<ip>", 12, 600_000)`, else `429 slow_down`; then

```js
const report = fileReport({ kind: 'dm', source: 'user', reporterName: me.name,
  reason: `[friend messages] ${String(req.body?.reason || 'reported from messages').slice(0, 280)}`,
  chatContext: contextLines(100), dm: { reporter: mine, about: 1 - mine, parties } });
res.json({ ok: true, received: true, urgent: Boolean(report.urgent) });
```

A person's report carries the whole stored conversation (up to 100 messages, 24,000 characters), not the
last 20: otherwise twenty filler messages sent after an abusive one would push it out of the snapshot
before the other person opens the thread.

Invite handler: same checks as send steps 1 and 2; `rateOk("msg-invite:<pid>:<key>", 6, 3_600_000)` else
`429 { error: 'slow_down', roomCode }`; `store.append(key, pair, pid, { kind: 'invite' })`;
`201 { message, roomCode: friend.roomCode }`.

List and unread handlers: `friends.friendsOf(pid, (id) => isBlocked(id))` then `store.meta(roomCode, pid)`
per friend. Include `handles` only when the `handles` option is true.

**Sweep timer.** Inside `registerMessages`, when `configured` (even if `enabled` is false, so retention
still applies to old threads): run once 60 s after start and then every 24 h, both timers `.unref()`:

```js
const sweep = () => {
  let isLivePair = null;                                   // null = retention only, delete no conversation
  try {
    // Removing threads whose friendship is gone needs a friends directory that loaded AND is not empty.
    // A missing .friends.json loads as an empty directory; without this check that would delete every
    // conversation 60 s after boot, before anyone could restore the file.
    if (friends.profileCount() > 0) {
      isLivePair = (key, members) => { const pair = friends.roomPair(key); return Boolean(pair) && [...pair].map(String).sort().join('|') === members.join('|'); };
    } else if (store.stats().threads > 0) {
      console.warn('[messages] the friends directory is empty: conversations kept, only retention applied');
    }
  } catch { /* friends directory unavailable: retention only */ }
  try { store.sweep(isLivePair); } catch { /* store unavailable */ }
  try { expireReports?.(now() - store.stats().retentionMs); } catch { /* next sweep */ }
};
```

`friends.profileCount` and `friends.roomPair` throw when the friends directory failed to load. Both are
called inside the first `try`, so that case also falls back to retention only. `registerMessages` returns
`{ sweep }` so a test can run one sweep without waiting for a timer.

**`scrubMessageReports(reports, profileId)`** (pure, exported). An account is being deleted: remove its
identity from friend-message reports. For every report with `kind === 'dm'` whose `dm.parties` holds
`key === 'pb:' + profileId` at index `i`: set that party to `{ key: null, name: '[deleted account]' }`; for
every `chatContext` line with `by === i` set `name` to `'[deleted account]'` (the message text and flags
stay); when `dm.reporter === i` set `reporterName` to `'[deleted account]'` (the reason stays: it is the
report). Returns how many reports changed. It never removes the reported text, so deleting an account
cannot erase an open report; the text leaves through the next function.

**`expireMessageReports(reports, cutoff)`** (pure, exported). For every report with `kind === 'dm'`,
`ts < cutoff` and a non-empty `chatContext`: set `chatContext = []` and `snapshotExpired = true`. Returns
how many changed. `server.js` passes a closure that persists the reports store when the number is above
zero (S3). The cutoff is the message retention (90 days), so no copy of a message outlives 90 days after
it was reported.

### 5.5 New file `server/wallCard.js`

```js
import sharp from 'sharp';
export const WALL_CARD = { width: 1200, height: 630, background: '#f7f3e8', quality: 86, cacheEntries: 64 };
export async function renderWallCard(bytes)   // Buffer of a PNG, JPEG, GIF or WebP -> JPEG Buffer, exactly 1200 x 630
export function registerWallCard(app, { isPublished, readFrame, rateOk, clientIp })
```

`renderWallCard` (verified: 100 ms per render, 17 to 100 KB out, throws on non-image input, handles
portrait, tiny and very wide sources):

```js
sharp(bytes, { limitInputPixels: 4_000_000, failOn: 'error' })
  .rotate().flatten({ background: '#ffffff' })
  .resize({ width: 1200, height: 630, fit: 'contain', background: WALL_CARD.background, kernel: 'cubic' })
  .jpeg({ quality: WALL_CARD.quality, mozjpeg: true }).toBuffer();
```

Route `app.get('/wall-card/:file', …)`:

1. `const m = /^(wp_[a-z0-9]{1,40})\.jpg$/i.exec(req.params.file)`; no match → `404`.
2. `rateOk("wallcard:<ip>", 120, 60_000)` else `429`.
3. `!isPublished(id)` → drop any cached entry for the id, `404`. This runs on **every** request, so an
   unpublished post stops being served at once.
4. Cache hit → send. Otherwise `frame = readFrame(id)` (`null` → `404`; it returns `{ mime, buffer }`),
   render `frame.buffer` (share one in-flight promise per id), check `isPublished(id)` again after the
   await, cache (a `Map` used as an LRU of 64 entries), send with the headers in 4.3. A render error →
   send `frame.buffer` with `Content-Type: frame.mime` and the same three headers, not cached (4.3).
   `frame.mime` comes from the server's own byte sniffing (`decodeWallFrame`, `server.js:9349-9357`), never
   from the upload.

### 5.6 `server/artistRooms.js`

One change, `roomProfileFor` (`server/artistRooms.js:148-156`): add a third parameter and one spread.

```js
export function roomProfileFor(room, eventState = null, handles = null) {
  …
  return { description: …, tags: …, event: …, ...(handles && Object.keys(handles).length ? { handles } : {}) };
}
```

`defaultGallery`, `normalizeGallery` and `galleryCard` are **not** changed.

### 5.7 `server.js` hunks

Thirteen small hunks (S13 is separable). Line numbers at `1e8e26b`; the quoted anchor is what to search
for after other merges.

| # | Where | Change |
|---|---|---|
| S1 | after `server.js:44` (`import { createFriends, registerFriends } from './server/friends.js';`) | Add `import { createMessages, registerMessages, scrubMessageReports, expireMessageReports } from './server/messages.js';`, `import { maskFriendCodes } from './server/messageGate.js';`, `import { registerWallCard } from './server/wallCard.js';` |
| S2 | after `server.js:166` (`const ACCOUNTS_CONFIGURED = pocketbaseConfigured();`) | `const FRIEND_MESSAGES_ENABLED = ACCOUNTS_CONFIGURED && process.env.FRIEND_MESSAGES_ENABLED === 'true';` and `const SOCIAL_HANDLES_ENABLED = ACCOUNTS_CONFIGURED && process.env.SOCIAL_HANDLES_ENABLED === 'true';` |
| S3 | between `server.js:7464` (`contactInbox.registerRoutes(app, { adminGuard, clientIp, rateOk, …`) and `:7465` (`app.use(express.json({ limit: '16mb' }));`) | Create the store and register the routes (code below). It must stay above the global parser. |
| S4 | `server.js:7598-7605` (`function persistReports()`) | `return true;` at the end of the `try`, `return false;` in the `catch`. No caller uses the value today. |
| S5 | `server.js:7798-7830` (`function fileReport({ room, reason, reporterName, source })`) | Accept `kind`, `chatContext`, `dm`, `urgent` (code below). |
| S6 | `server.js:8214-8217` inside `app.post('/api/account/scrub-chat'` | Insert the messages erasure **before** `try { friendDirectory.scrub(pid); }` and a profile refresh after it (code below). |
| S7 | `server.js:8988` (`if (key.startsWith('pb:')) forgetProfileTokens(key.slice(3));`) | `if (key.startsWith('pb:')) { forgetProfileTokens(key.slice(3)); refreshStudioProfiles(key.slice(3)); }` |
| S8 | `server.js:5155` (`roomProfile: roomProfileFor(room, isArtistRoom(room) && room.inktober ? inktoberState() : null),` in the member `connected` frame) and `server.js:10563` (the `room_profile` broadcast in publish) | Add the third argument `studioHandles(room)` to both calls. Leave `server.js:4654` (spectators) alone. |
| S9 | above `server.js:10431` (`function publishInfo(room, code)`) | Add `studioHandles` and `refreshStudioProfiles` (code below). |
| S10 | `server.js:10133-10139` (`registerFriends(app, {`) | Add `accountBlocked` and the new options (code below). |
| S11 | after `server.js:9776` (end of `app.get('/api/wall/:id/frame/:n'`) and at `server.js:12790` | Register the card route (code below). Change `image: \`${SITE_ORIGIN}/api/wall/${post.id}/frame/0\`` to `image: \`${SITE_ORIGIN}/wall-card/${post.id}.jpg\``. |
| S12 | `server.js:12775` and `server.js:12872` | `if (path === '/coloring-book' \|\| path === '/messages') return { ...getPageSeo(path), url: \`${SITE_ORIGIN}${path}\` };` and add `\|\| path === '/messages'` next to `path === '/me'` in the `X-Robots-Tag` condition. |
| S13 (separable, Q3) | `server.js:5936`, directly after `if (verdict.hit && (room.audience === 'kid_safe' \|\| room.audience === ARTIST_AUDIENCE)) message = maskMessage(message);` | `if (ACCOUNTS_CONFIGURED && (room.audience === 'kid_safe' \|\| room.audience === ARTIST_AUDIENCE)) message = maskFriendCodes(message);` |

Do not insert anything between `function featuredSource(` and `function persistRoom(`
(`server.js:1789-1815`) or between `const TRUSTED_PROXY_HOSTS =` and `function clientIp(`
(ends `server.js:9485`): two tests slice the source there. None of the hunks above do.

S3:

```js
// Friend messages: their own store and routes, small JSON bodies, above the 16 MB parser.
const messageStore = createMessages(DATA_DIR);   // 100 messages a thread, 90 days, 2,000 threads: constants in the module
registerMessages(app, {
  store: messageStore, friends: friendDirectory,
  configured: ACCOUNTS_CONFIGURED, enabled: FRIEND_MESSAGES_ENABLED, handles: SOCIAL_HANDLES_ENABLED,
  identity: (req) => verifyAccessToken(bearerToken(req)), ip: clientIp, isBlocked: accountBlocked,
  rateOk, fileReport, maskMessage,
  // Called by the daily sweep, first 60 s after start, so `reports` (declared further down) is ready.
  expireReports: (cutoff) => { if (expireMessageReports(reports, cutoff) > 0) persistReports(); },
});
```

Everything it names exists at that point: `friendDirectory` (`server.js:288`) and the two flags are
earlier `const`s; `bearerToken`, `clientIp`, `rateOk`, `fileReport`, `maskMessage` and `accountBlocked`
are hoisted function declarations that only run at request time. Two things are **not** ready while this
line runs and must only be touched later, inside a request or a timer: `reports` (a `let` at
`server.js:7591`, read only inside the `expireReports` closure) and the limiter's own state (`createHits`,
a `const` at `server.js:10142`, read by `rateOk`). Calling `rateOk` or reading `reports` during
registration throws a `ReferenceError` and the server does not boot; `node --check` does not catch that,
only starting the server does (10.3).

S5 (only the changed lines; the rest of the function is untouched):

```js
function fileReport({ room, reason, reporterName, source, kind, chatContext: givenContext, dm, urgent: forceUrgent }) {
  const isDm = kind === 'dm';
  const roomCode = isDm ? '@MESSAGES' : String(room || '').toUpperCase().slice(0, 16);
  const liveRoom = isDm ? null : rooms.get(roomCode);
  const chatContext = isDm
    ? (Array.isArray(givenContext) ? givenContext.slice(-100) : [])
    : liveRoom ? (/* existing map over liveRoom.chat */) : [];
  const report = { /* existing fields */, ...(isDm ? { kind: 'dm', dm: dm || null } : {}) };
  // ...
  report.urgent = forceUrgent === true || /* existing keyword test on the haystack */ || chatContext.some((c) => c.doodle);
```

The keyword triage (`server.js:7826-7830`) reads `chatContext[].message`, so it works unchanged for
friend-message reports. `forceUrgent` exists because that keyword list has no entry for phrases such as
"want to die" or "our secret", and those automatic reports must still sort to the top. Existing callers
pass no `urgent` and behave exactly as today. Two existing limits apply to the new reports and are
accepted: `reporterName` is cut to 20 characters (a nickname may be 24; the admin row shows the full
names from `dm.parties`) and `reason` to 300.

S6:

```js
  // Friend messages: every thread this account is in, and its name and account
  // key in any reported-conversation snapshot. Before the friends row goes, so a
  // failure leaves the friendship exactly as it was.
  try {
    messageStore.scrub(pid);
    scrubMessageReports(reports, pid);
    // Written every time, not only when something changed: after a failed write the
    // change is already in memory, and a retry must still put it on disk.
    if (!persistReports()) throw new Error('reports');
  } catch { return res.status(503).json({ error: 'messages_erasure_failed' }); }
  try { friendDirectory.scrub(pid); }                                   // existing line 8216
  catch { return res.status(503).json({ error: 'friends_erasure_failed' }); }   // existing line 8217
  refreshStudioProfiles(pid); // the handles left the directory; live studio profiles drop them now
```

S9:

```js
// Connect: the owner's handles for a studio's in-room profile, or null.
function studioHandles(room) {
  if (!SOCIAL_HANDLES_ENABLED || !isArtistRoom(room) || !room.ownerProfileId || room.sketchbook) return null;
  if (normalizeGallery(room.gallery).moderationHidden || accountBlocked(room.ownerProfileId)) return null;
  return friendDirectory.studioHandlesFor(room.ownerProfileId);
}
// Re-send the profile to people inside this owner's live studios after their handles changed.
function refreshStudioProfiles(profileId) {
  if (!SOCIAL_HANDLES_ENABLED) return;
  for (const [code, room] of rooms) {
    if (!isArtistRoom(room) || room.ownerProfileId !== profileId) continue;
    broadcast(code, { type: 'room_profile', audience: room.audience, roomProfile: roomProfileFor(room, room.inktober ? inktoberState() : null, studioHandles(room)) });
  }
}
```

Re-sending `room_profile` has one small side effect. The client handler (`src/App.jsx:8753-8769`)
re-applies the same audience and event, and `broadcast` never forwards that type to spectators (the
allowlist at `server.js:3742-3744`). But in a studio that opted into Inktober, while the event is active,
the handler calls `applyInkOnlyTools(true)` (`src/App.jsx:1281-1292`), which puts each person's selected
tool back on an ink brush. That only happens when the owner saves handles, is blocked or deletes the
account, and only in October, so it is accepted. Old cached bundles handle the frame the same way and
ignore the `handles` key.

S10:

```js
function accountBlocked(id, address) {
  return Boolean(blockFor([`pb:${sanitizeKey(id)}`, address && `ip:${address}`]));
}
registerFriends(app, {
  store: friendDirectory, configured: ACCOUNTS_CONFIGURED, ip: clientIp, rateOk,
  identity: (req) => verifyAccessToken(bearerToken(req)),
  isBlocked: accountBlocked,
  mintRoom: () => genRoomCode(8),
  features: { handles: SOCIAL_HANDLES_ENABLED, messages: FRIEND_MESSAGES_ENABLED },
  onUnfriend: (roomCode) => messageStore.close(roomCode),
  onHandlesChanged: refreshStudioProfiles,
});
```

S11:

```js
registerWallCard(app, {
  rateOk, clientIp,
  isPublished: (id) => wallPublished(wallPosts.get(id)),
  readFrame: (id) => {
    try { return decodeWallFrame(JSON.parse(readFileSync(wallFramesFile(id), 'utf8'))[0]) || null; }   // { mime, buffer }
    catch { return null; }
  },
});
```

`readFrame` is only called for an id that is an exact key of `wallPosts`, so the path is safe.

### 5.8 Config files

- `.env.example`: a new block after the AI coloring block (after line 74), section 9.
- `docker-compose.yml`: a comment and two variables in `services.app.environment` after the AI coloring
  lines (after line 88), section 9. The room-bots feature adds its own block at the same two places in
  both files; when merging, keep both blocks.
- `Dockerfile`: no change (no `VITE_` variable; `server/` and `src/data` are already copied).

---

## 6. Client changes

### 6.1 New files

| File | Purpose |
|---|---|
| `src/utils/shareArt.js` | The one share util (6.2). No imports from `inviteCard.js` or `replayShare.js`, so `/me` and `/wall` do not pull the card renderer or the video encoder. |
| `src/components/ShareArtSheet.jsx`, `src/components/share-art.css` | The one share sheet (2.6). |
| `src/utils/messagesApi.js` | `messagesApi(token, path = '', { method = 'GET', body, signal } = {})` → parsed JSON. On a non-2xx it throws an `Error` with `.status`, `.code` (the server's `error`) and `.data` (the parsed body). Mirrors `src/utils/friendsApi.js`. |
| `src/hooks/useUnreadMessages.js` | The shared nav poller (6.3). |
| `src/components/MessagesPage.jsx`, `src/components/messages-page.css` | The `/messages` page (2.3). |
| `src/components/SocialHandles.jsx`, `src/components/social-handles.css` | Renders a handles object as links. Props `{ handles, label, compact }`. Default link text is "Instagram @name"; with `compact` it is the platform name only and the account name moves to `title` and the accessible name (used in the studio banner, 2.7). Returns `null` when there is nothing to show. Uses `SOCIAL_PLATFORMS` and `handleUrl` from `src/data/socialPlatforms.js`. Every link has `target="_blank"` and `rel="noopener noreferrer nofollow"`. A handle that fails `handleUrl` is skipped. |
| `src/components/SocialHandlesEditor.jsx` | The editor on `/friends` (2.4). Props `{ token, self, onSaved }`. Validates each field with `normalizeHandle` before sending, posts through `friendsApi(token, '/handles', { method: 'POST', body })`, calls `onSaved(view)`. |
| `src/components/AdminDmReport.jsx` | Two small components for a `kind: "dm"` report (2.8). `DmReportHeader({ report })`: the "Between A and B · reported by …" line (for an automatic report, "flagged automatically, about NAME" from `dm.about`) and the snapshot note (the expired wording when `report.snapshotExpired`). `DmReportActions({ report, adminKey, onUnauthorized, onDone })`: one **Block NAME** button per party that still has a `key`, each calling `POST /api/admin/users/<encodeURIComponent(key)>/block` with header `x-admin-key` and body `{ reason: "friend messages report " + report.id }` after a `window.confirm`; `401` calls `onUnauthorized`; success calls `onDone`. Model the request on `src/components/AdminUsers.jsx:187-212`. |

Lint notes: a component file may export only its component, so constants live in
`src/data/socialPlatforms.js` and helpers in `src/utils`. `MessagesPage.jsx` must not import
`../utils/ads`.

### 6.2 `src/utils/shareArt.js`

Nothing at module top level may touch `window`, `document` or `navigator` (a Node test imports it).

```js
export const SHARE_BAND = { ratio: 0.045, min: 44, max: 96, paper: '#fffdf4', ink: '#181916', text: 'drawesome.art' };
export function bandHeight(width)                 // clamp(round(width * ratio), min, max)
export function shareCaption({ title } = {})      // '“TITLE”, drawn on Drawesome' | 'Drawn on Drawesome'
export function xPostIntent({ text, url })        // 'https://x.com/intent/post?text=…' (+ '&url=…' when url is set)
export function shareFileName(base, mime, date = new Date())   // 'drawesome-art-20261123.png'
export async function renderShareImage(source, { footer = true, minWidth = 1080, maxBytes = 4_000_000 } = {})
                                                  // -> { blob, file, width, height }
export function canShareFile(file)                // navigator.canShare({ files: [file] }) === true, never throws
export function prefersShareSheet(file)           // canShareFile(file) && matchMedia('(pointer: coarse)').matches
export async function shareFile(file, data)       // 'shared' | 'aborted' | 'unsupported' | 'needs-gesture' | 'failed'
export function downloadBlob(blob, filename)
export async function copyText(text)              // -> boolean
```

- `source` may be an `HTMLCanvasElement`, a `Blob`, or a `data:image/…` string. Decode blobs and data URLs
  with `createImageBitmap` (fall back to an `Image` element).
- `renderShareImage`: when the source is narrower than `minWidth`, scale it by
  `Math.min(4, Math.ceil(minWidth / width))` with `imageSmoothingQuality = 'high'` (a Wall frame is
  384 x 240). The output canvas is the picture with, when `footer` is on, a band of `bandHeight(width)`
  **added below it**: paper fill, a 2 px ink rule on top, the brand mark (`/icon-192.png`, drawn through
  an `Image`; skip it if it fails to load) and the text `drawesome.art` in
  `700 <0.42 * band>px system-ui, -apple-system, "Segoe UI", sans-serif`. The band never overlaps picture
  pixels. Encode PNG; when the PNG is larger than `maxBytes`, encode JPEG at 0.9 instead.
- Use the PNG icon for the brand mark, not `/brand-mark.svg`: the SVG has a `viewBox` but no `width` or
  `height`, and not every browser will rasterise such an image onto a canvas. `public/icon-192.png` is the
  same mark, is same-origin (it cannot taint the canvas) and is already cached by the service worker
  (`public/sw.js:2-8`).
- `shareFile` copies the contract of `src/utils/replayShare.js:209-230` (same five results). Do not import
  it from there.
- `xPostIntent` generalises `xIntentUrl` in `src/utils/inviteCard.js:28-32`, which stays as it is.

### 6.3 `src/hooks/useUnreadMessages.js`

```js
export function useUnreadMessages(session)   // -> { enabled: boolean, off: boolean, count: number }
export function publishUnread(token, value)  // MessagesPage pushes a fresh { enabled, off, count }
```

- When `!isCloudConfigured` or there is no `session?.access_token`: return
  `{ enabled: false, off: false, count: 0 }` and never fetch.
- Module-level state only (`let cache = { token, at, value }`, `let stopped = false`, a `Set` of
  listeners, one interval shared by all mounted users of the hook). No `localStorage`, `sessionStorage`
  or IndexedDB.
- Fetch `GET /api/messages/unread` with the bearer token. Timing and back-off as in 2.2. `stopped` is set
  by `401`, `403`, `404`, and by a `503` whose `error` is `accounts_unconfigured` or `messages_disabled`,
  and cleared when the token changes. Every other failure (network, `429`, `502`, `503 server_restarting`)
  only backs off.

### 6.4 `ShareArtSheet.jsx`

Props: `{ getImage, title = '', publicUrl = '', fileBase = 'drawesome-art', onClose }`.

- `getImage` is optional. When present it is an async function returning a canvas, a `Blob`, a data URL,
  or `null` ("no image for this viewer": the sheet then shows only link actions).
- On mount and whenever the footer checkbox changes: clear the prepared file, call `getImage()` once (keep
  the decoded source in a ref so toggling the footer does not refetch), `renderShareImage`, store
  `{ blob, file, url }` in a ref and in state. Every click handler reads the ref and calls
  `navigator.share` as its first awaited call (the discipline documented at
  `src/components/ShareInviteSheet.jsx:22-28`). Revoke the object URL on change and on unmount.
- Buttons that need the image are disabled until it is ready. `Escape` closes. Clicking the backdrop
  closes.
- Markup: `div.modal-backdrop` > `section.studio-modal.share-art-sheet[role="dialog"][aria-modal="true"]`,
  `.modal-title-row`, then `.share-invite-grid` with `.share-invite-btn` plus `share-x`,
  `share-instagram`, `share-native`, `share-copy`, `share-save` (those classes are global, in
  `src/App.css:10319-10357`). Reuse the inline X and Instagram glyphs from
  `src/components/ShareInviteSheet.jsx:339-366`. `share-art.css` only sizes the sheet
  (`width: min(460px, 100%)`), the preview (natural aspect ratio, `max-height: 38dvh`, `object-fit: contain`)
  and the status line. Note the existing rule at `src/App.css:10325`: when the grid holds exactly three
  buttons the first one spans the full row. That is fine here (Post on X becomes the wide one).

### 6.5 Existing files

| File | Change |
|---|---|
| `src/Router.jsx` | After `:18` add `const MessagesPage = lazy(() => import("./components/MessagesPage"));`. `:107` add `"/messages"` to the list that opts out of `PageInkWorkspace` (the list is matched with `startsWith` and already holds `"/me"`, so `/messages` is excluded today by accident; list it explicitly so that does not silently change). After the `/me` branch (`:171-172`) add `} else if (path === "/messages") { page = <MessagesPage onNavigate={navigate} />;`. The `privatePath` regex at `:89` needs no change: it only runs for paths without page metadata, and `/messages` gets metadata from the next row (the same arrangement as `/coloring-book`). |
| `src/data/legacyPageMeta.js` | Add next to `/coloring-book` (`:35-38`): `"/messages": { "title": "Messages \| Drawesome", "description": "Private messages between you and friends you have accepted." }`. This gives the tab a title on client navigation and feeds S12 on direct loads. It is not a sitemap source. |
| `src/utils/signInReturn.js` | `:6` add `messages` to the first alternation: `/^\/(family\|jam-pass\|coloring-book\|me\|messages\|friends(?:…` |
| `src/components/SignupPage.jsx` | `:39-45` add `const messagesReturn = returnPath === "/messages";`, include it in the `reauthenticate` condition, and give the signed-in button the label "Open Messages →" for it. Nothing else. |
| `src/utils/friendsApi.js` | Add to `messages` (`:1-12`): `invalid_handle: 'Use the account name only: letters, numbers, dots, dashes or underscores. No links.'`, `reserved_name: 'That nickname is reserved. Please choose another.'`, `handles_disabled: 'Social handles are not available right now.'`, `messages_disabled: 'Friend messages are not available right now.'`, `invalid_prefs: 'That setting could not be saved. Please try again.'`. On error also set `error.code = data?.error` and `error.data = data`. |
| `src/components/SiteNav.jsx` | Import the hook next to `:17`. After the session effect (`:105-113`): `const inbox = useUnreadMessages(session);`. In `.sn-primary` (`:154`) append, when `inbox.enabled`, an anchor to `/messages` with classes `sn-link sn-messages` (plus `is-current` when `current === "/messages"`), text "Messages", a `span.sn-badge` when `inbox.count > 0`, and `<NavInkMark kind="oval" />`. In the "My studio" anchor (`:198-201`) add the same badge and the `aria-label` from 2.2 when `inbox.count > 0`. |
| `src/site-nav.css` | `.site-nav .sn-badge` (min-width 20 px, height 20 px, pill, `#e7472d` on `#fffdf0`, 0.72 rem, bold). `.site-nav .site-nav-account-cta .sn-badge` is `position: absolute; top: -6px; right: -6px` (give the anchor `position: relative` if it has none), so the bar's width at 320 to 390 px does not change. Inside `@media (min-width: 900px) and (max-width: 1079.98px)`: `.site-nav .sn-primary .sn-messages { display: none; }`. |
| `src/components/FriendsPage.jsx` | In `FriendsPage` (`:234-265`): `const inbox = useUnreadMessages(session);` and pass `unread={inbox.count}` to `FriendList`. In `FriendList`: `const features = state?.features \|\| {};`. Code card (`:192-195`): second `CopyValue` for the invite link. After the code card (`:196`): `{features.handles && <SocialHandlesEditor token={token} self={state.self} onSaved={setState} />}`. Friends section (`:215-229`): the heading row with the Messages link, `<SocialHandles handles={person.handles} />` inside the row, the **Message** anchor (`href="/messages"`, plain left click calls `onNavigate("/messages", { thread: person.code })`), and the new remove confirmation copy when `features.messages`. Side column (`:259`): the "Share a picture" note, wrapped in `{isCloudConfigured && session?.access_token ? … : null}` so builds without accounts and signed-out visitors keep today's side column. `SocialHandles` imports its own `./social-handles.css`. |
| `src/components/friends-page.css` | A few rules for `.friends-handles` (the `<details>`), its form grid (one column on phones, two from 600 px), and `.friends-main .friends-rows .social-handles` spacing. |
| `src/components/MyStudioPage.jsx` | `MyStudioPage` (`:272-311`): `const inbox = useUnreadMessages(session);`; under the header (`:295`) render the quick row from 2.5 when `session`. `SavedArt` (`:100-181`): state `shareItem`; a **Share** button before Download (`:176`) when `token`; render a lazily imported `ShareArtSheet` (`lazy(() => import("./ShareArtSheet"))` inside `<Suspense fallback={null}>`) with `getImage={() => fetch('/api/artworks/' + encodeURIComponent(item.id), { cache: 'no-store', headers: headers() }).then(r => r.ok ? r.json() : null).then(d => d?.image?.startsWith('data:image/') ? d.image : null)}`. `Invites` (`:183-270`): a **Message** link in each friend row (`:262-265`) when `state.features?.messages`, and the requester's friend code under the nickname in each "Waiting for you" row (`:245-251`, one `<span>` with `person.code`). The file header comment (`:5-8`) stays true: no durable client data is added. |
| `src/components/my-studio.css` | `.studio-quick` (flex, wrap, `gap: 0 22px`, `margin-top: 14px`). |
| `src/components/WallPage.jsx` | Import `isCloudConfigured` and `onAuthStateChange` (`:14`). Keep the session in a ref and state (the idiom at `src/components/FriendsPage.jsx:236-243`) so `share` stays synchronous. In `share` (`:185-207`): `if (isCloudConfigured && sessionRef.current) { setShareTarget(post); return; }` as the first statement; the rest is untouched. Near the toast (`:372`) render the lazily imported `ShareArtSheet` for `shareTarget` with `title={post.title}`, `publicUrl={origin + '/wall/' + encodeURIComponent(post.id)}` and `getImage` = "ask `POST /api/wall/:id/permissions` with the bearer token and `{}` as the body; when `canUnpublish === true` fetch `/api/wall/<id>/frame/0` as a `Blob`; otherwise return `null`". Do not edit `EventSharingReceipt.jsx` (a test slices its source). |
| `src/components/ShareInviteSheet.jsx` | New optional prop `onSharePicture` (`:59`). When set, render above the postcard button (`:288`): `<button type="button" className="share-invite-btn share-picture" onClick={onSharePicture}>Share this picture</button>`. |
| `src/App.jsx` | (a) `:72` add `isCloudConfigured` to the `./utils/auth` import. (b) after `:171` `import ShareArtSheet from "./components/ShareArtSheet";`. (c) after `:1296` `const [showShareArt, setShowShareArt] = useState(false);`. (d) `:3580-3588`: in `shareRoomLink`, when `initialLocal && isCloudConfigured` call `openShareArt()` and return (the toast stays for builds without accounts); add `const getShareArt = useCallback(() => composeCanvas({ width: 1600, height: 1000 }), [composeCanvas]);` and `const openShareArt = useCallback(async () => { if (!(await gateExport())) return; setShowShareArt(true); }, [gateExport]);` (declare `openShareArt` above `shareRoomLink` and add it to that hook's dependency list). (e) `:13955-13968`: pass `onSharePicture={isCloudConfigured ? () => { setShowShareInvite(false); openShareArt(); } : null}` to `ShareInviteSheet` and add `{showShareArt ? <ShareArtSheet getImage={getShareArt} onClose={() => setShowShareArt(false)} /> : null}` after it. `AccountPanel` still renders last (`:14038-14051`), so the sign-in the gate opens stays on top. Do not touch `loadMyDrawings`, `openDrawing`, `deleteDrawing` or `migrateDeviceArtToAccount` (a test extracts them by name). |
| `src/components/ArtistAccessPanel.jsx` | Viewer face only: directly under the description span (`:202`, `<span className="aap-banner-sub">{profileLine}</span>`) render `<SocialHandles handles={roomProfile?.handles} label="Find the artist:" compact />`. Add the import. Update the prop comment (`:29`) to mention `handles`. |
| `src/components/artist-access.css` | One rule so the handles line wraps inside `.aap-banner-text` and the links are at least 40 px tall. |
| `src/components/LiveAdmin.jsx` | In the report row (`:715-768`): `<strong>{r.kind === "dm" ? "Friend messages" : \`Room ${r.room}\`}</strong>` (`:717`); for `kind === "dm"` render `<DmReportHeader report={r} />` in place of the "by NAME" span (`:718`); show `r.chatContext.slice(r.kind === "dm" ? -100 : -8)` (`:741`), for `kind === "dm"` with the inline style `{ maxHeight: 320, overflowY: "auto" }` on the `.admin-report-chat` block, and append the flag suffix to a line that has `flags`; in `.admin-actions` (`:763-767`) render `<DmReportActions report={r} adminKey={adminKey} onUnauthorized={endSession} onDone={refresh} />` instead of the Watch and Clear room buttons, and keep Resolve. |

### 6.6 `MessagesPage.jsx` structure

```
MessagesPage({ onNavigate })
  session idiom (undefined | null | object), as FriendsPage.jsx:236-243
  not configured -> notice, no fetch
  Inbox({ token, onNavigate })           // key={token}
    state: list (GET /api/messages), view ('list' | 'thread'), open code, error
    effects: list poll 30 s + focus; popstate listener; initial thread from window.history.state?.thread
    Thread({ token, friend, onChanged, onLeave })
      state: messages, last id, draft, sending, error, notice, panel ('report' | 'remove' | null)
      effects: load (after=0), poll 10 s + focus (after=last), mark read when visible
```

- Root classes `site-page discovery-page friends-page messages-page`, `main.friends-main.messages-main`,
  and import `./friends-page.css`, so buttons, inputs and focus rings match `/friends`
  (`friends-primary`, `friends-secondary`, `friends-quiet`). `messages-page.css` adds the layout only
  (prefix its rules with `.friends-page.messages-page` so they outrank the `/friends` rules whatever the
  chunk order): `h1` size `clamp(2.4rem, 7vw, 4rem)`; `.messages-layout` (one column; from 900 px
  `grid-template-columns: minmax(260px, 340px) minmax(0, 1fr)`); `[data-view]` to show one pane below
  900 px; `.messages-thread` as a flex column with `min-height: 60dvh` and
  `max-height: calc(100dvh - 120px)`; `.messages-log` (`flex: 1; overflow-y: auto; overscroll-behavior: contain`);
  bubbles (max-width 80 %, `overflow-wrap: anywhere`); `.messages-compose` pinned to the bottom of the
  pane. `index.html:10` sets `interactive-widget=resizes-content`, which makes `dvh` follow the on-screen
  keyboard on Android Chrome only. iOS Safari ignores it and scrolls the focused field into view instead,
  so the composer must stay in normal flow at the bottom of the flex column (never `position: fixed`,
  which iOS leaves under the keyboard). Check this on a real iPhone; Playwright has no on-screen keyboard.
- After every list load and every successful read marker call
  `publishUnread(token, { enabled: true, off, count })`.
- Send: generate `clientId` once per attempt with `crypto.getRandomValues` (16 bytes as hex). Keep the
  draft on failure, clear it on success, append the returned message, scroll to the bottom.
- Turn off / on: `friendsApi(token, '/prefs', { method: 'POST', body: { messagesOff } })`, then reload the
  list.
- Remove: `friendsApi(token, '/contact/' + encodeURIComponent(code), { method: 'DELETE' })`.
- No analytics events. Never put a friend code, a nickname or a count into `gtag`, the URL or the document
  title.
- The ad-script guard (2.3). It runs once, as the state initialiser of the top-level component, before
  any request and before `Inbox` mounts. When it returns `true` the component renders only
  "Opening your messages…" while the page reloads:

```js
// Not exported (a component file may export only its component).
function reloadIfAdScriptLoaded() {
  if (!document.querySelector('script[src*="googlesyndication.com"], script[src*="doubleclick.net"]')) return false;
  const state = window.history.state || {};
  if (Date.now() - (state.adFreeAt || 0) < 5000) return false;   // reloaded a moment ago and it is back: do not loop
  window.history.replaceState({ ...state, adFreeAt: Date.now() }, "");
  window.location.reload();
  return true;
}
// const [reloading] = useState(reloadIfAdScriptLoaded);
```

  The two hosts are the ones `src/utils/adRuntime.js:27` and `:43` load. A reload keeps `history.state`,
  so the thread that was being opened still opens. After the reload the document holds no ad script,
  because nothing on `/messages` mounts a slot. The time stamp only stops a reload loop in case something
  outside this codebase injects such a tag on every load. It is a time, not a flag, on purpose: the mark
  stays on the history entry, and a person who later comes back to that entry with the Back button from
  a page that loaded ads must still get the reload.
- Back button rule (2.3): keep a ref that is `true` only when this page instance pushed the thread entry
  itself. "← Messages" calls `history.back()` when it is `true`, otherwise
  `history.replaceState({}, "", "/messages")` and shows the list.

---

## 7. Safety, moderation, privacy and honesty

### 7.1 Project rules

| Rule | How this design meets it |
|---|---|
| 1. Anonymous-first, env-gated | Server: `/api/messages/*` answers `503 accounts_unconfigured` without `PB_URL` and `503 messages_disabled` without the flag; the handles and prefs routes answer `503`; `studioHandles` returns `null`. Client: every new control is behind `isCloudConfigured` and a session; the nav hook never fetches without both; the Wall button and the studio Share button keep today's behaviour for builds without accounts. Painting, rooms, the Wall, saving and the friend-room flow are untouched. The Wall card route is deliberately not gated (4.3). |
| 2. No fake people, no fake counts | No bot can hold an account, a friend code or a thread. New nicknames cannot contain "bot" or staff words (5.2), and the Messages page states that staff and paint bots never send messages. The unread count is the server's count of real stored messages. The nav poll is a real request from a visible tab; it keeps that device in the "visitors" window like the Friends page poll already does (`server.js:316-326`). That window feeds the admin console and one public number, `online.visitors5m` in the `/healthz` probe (`server.js:12610-12624`), which no page displays. It counts a real person with the site open, so it is truthful. Nothing touches `room.users`, room lists or head counts. |
| 3. Kid safety | Messages exist only between two accounts that both accepted a friend request, re-checked on every request through the friends directory. Text only. One gate (5.3) rejects blocked words, sexual words, contact details and attempts to swap accounts on other apps, and flags softer patterns. Mild words are masked as in public rooms. Friend codes typed into public room chat are masked (S13, a speed bump only). Reporting uses `fileReport`, blocking uses the existing block list and endpoint, text checks use `scan`, `CONTACT_RE`, `CONCERN_RE`, `maskMessage`. Handles go only to accepted friends and, by explicit opt-in, to the owner's own studio profile. |
| 4. Data under `DATA_DIR`, scrub on deletion, no browser stores | Threads live in `DATA_DIR/.messages/`. `messageStore.scrub(pid)` and the removal of the account's name and key from friend-message reports run near the top of `POST /api/account/scrub-chat` and return `503 messages_erasure_failed` on any failure, before anything else is erased (S6). The text of a reported conversation is the one thing deletion does not remove at once: it leaves with the report snapshot, 90 days after the report (3.3, Q5). Handles and switches are in the friends row, erased by the existing `friendDirectory.scrub`. No browser key is added. |
| 5. No secrets in the bundle, no purchases | No key or token is introduced. Sharing uses public web intents and the browser's share sheet. Nothing is sold. |
| 6. Server imports and env plumbing | New server modules import only from `server/`, `src/data` and npm packages already in `dependencies` (`sharp`, `express`). `sharp` is already imported at server start by `server/featuredRooms.js:2`, so the card module adds no new boot dependency. Two env variables, both in `.env.example` and `docker-compose.yml` (section 9). No `VITE_` variable. |
| 7. Lint, build, phone first | Constants and helpers are kept out of component files. Every control is specified for 375 px: the 2 x 2 nav tiles, the badge on the always-visible "My studio" button, one-pane messages, the handles editor on `/friends` (not in the studio panel, which phones cannot open today). |
| 8. New modules, small hook-ins | Four new server and shared modules and eleven new client files; `server.js` gets thirteen hunks of 1 to 12 lines; `src/App.jsx` gets five. |
| 9. Shared bot identity | `server/friends.js` imports `BOTS` from `src/data/bots.js` for one purpose: refusing nicknames such as `Fernbot`. Connect never creates, shows or messages a bot. |
| 10. Truthful pages | Section 12 lists every sentence that becomes false or incomplete and the replacement facts. |
| 11. Robust, bounded, switchable | Two server flags, off by default, switch messages and handles off without a rebuild. Every store and loop has a cap (section 8). A failure of the message store cannot affect painting. |

### 7.2 Abuse cases

| Case | What stops or limits it |
|---|---|
| A stranger messages a child | Impossible without the child's 12-character code **and** the child accepting the request. Requests carry no text. A request row shows the sender's friend code beside the nickname, on `/friends` today (`src/components/FriendsPage.jsx:88-93`) and on `/me` from this release (2.5), so a copied nickname alone does not pass for a known friend. A declined or removed person cannot re-request for 30 days (existing `quiet` link). Residual risk, accepted by the owner: a child who hands a code to a stranger (spoken, drawn, posted elsewhere, or typed in chat in a way S13 does not catch) and then accepts the request has given that stranger messages and any handles. The limits after that point are the gate, the reports, Remove and the off switch. |
| Moving the child off the site (phone, email, link, `@name`, "my snap is …", "add me on …") | Rejected by the hard shapes and the account-swap rules in the gate (5.3); the third rejected or flagged attempt by one sender in one thread within a day files an automatic report with the last 20 messages. Measured gaps: an app the lists do not name with an all-letter account ("i am on wattpad as bobdraws"), digits disguised as letters, and anything split across messages are delivered. A bare account-shaped word on its own line is delivered and flagged. |
| Grooming-style questions ("how old are you", "where do you live", "are you alone") | Delivered and flagged; the third flag in a day files a report. Secrecy, isolation and self-harm phrases ("don't tell your parents", "our secret", "what are you wearing", "delete this chat", "i want to die") are delivered and file an urgent report at once. The filter is a word list, not a classifier; the public copy must say it can miss things. |
| Sexual words or "kill yourself" | Never delivered: `send nudes`, `are you naked`, `kys` and their leetspeak or spaced-out forms are rejected, and an urgent automatic report names the word. |
| Slurs or explicit words | Severe words are rejected and reported, as in every room today. Mild words are masked. Spaced-out mild words are rejected. |
| Posing as staff or a bot | New nicknames cannot contain those words. Fixed copy on the page says staff and bots never write here. Existing rows are not rewritten (see Q8). |
| Flooding | 20 messages a minute and 300 an hour per sender, 6 draw invites an hour per friend, 600 requests a minute per address, 120 reads a minute per account. |
| Harass, then remove the friend to destroy the evidence | Limited, not eliminated: removal deletes the thread for both. What was blocked, alarming or repeatedly flagged was already copied into an automatic report when it was sent, and a report that was already filed keeps its snapshot. See Q2. |
| Bury an abusive message under filler before the other person reports | A person's report snapshots the whole stored conversation (up to 100 messages), so whatever the reporter can still see is in the report. To push a message out, the sender would have to flood it out of the thread itself, at 20 messages a minute. |
| Get reported, then delete the account to erase the evidence | Deletion removes the account's name and key from the report, not the reported text, which stays until the snapshot expires 90 days after the report (3.3, Q5). |
| Silence the filter by using up the automatic-report budget | The site-wide cap (20 an hour) does not spend a thread's daily stamp, so a report it refused is filed on that thread's next flagged message, and the server logs a warning when the cap is hit (5.4). |
| A third-party ad script in the same page as private messages | `/messages` mounts no ad slot and reloads itself once when an ad script was loaded earlier in the same document (6.6). Google Analytics still loads site-wide; it records the URL and title only, and neither ever holds a code, a name or a count. |
| Reading someone else's thread | The thread is derived from the caller's verified id and their own accepted-friend link; stored members must equal that pair; an unknown, non-friend or blocked code gives the same `404`. Profile ids never leave the server. Being signed in with a friend-room code does not help: room membership is never consulted. |
| Probing friend codes | Same `404` for unknown, non-friend and blocked, plus the rate limits. |
| Malicious report to expose a friend's messages | The reporter is a participant and could already show them to anyone. Limited to one report per thread per 10 minutes. |
| A moderator browsing private messages | No endpoint lists or reads threads. Moderators see only the snapshot inside a report: up to 100 messages when a person reported, up to 20 when the filter did. |
| A handle used as an injection | Only names matching the per-platform pattern are stored; a URL cannot match. The client rebuilds each link from a fixed host with `encodeURIComponent` and revalidates before rendering. |
| An offensive or impersonating handle | `scan` rejects listed words. Handles are self-declared and unverified (say so in the copy). A moderator can block the account (handles vanish from friends and from studio profiles at once, S7) or hide the studio (`moderationHidden`, which drops them for everyone who joins after that). A studio owner could already write an account name in the studio description or on the canvas; the new part is that it is a link. |
| Handles leaking to strangers | `view()` adds them only to accepted-friend items, never to `incoming` or `outgoing`. They are absent from rosters, public rooms, gallery cards and the spectator handshake. The studio profile shows them only after the owner ticks the box. |
| Sharing someone else's picture as a file | On the Wall, the image file is offered only to the signed-in owner. Everyone else shares the link, which stops resolving when the owner unpublishes. |
| A share that exposes a private room | The art sheet never prints a room code or join link and never reuses the invite card. |
| A cached preview after unpublish | The card route is `no-store` and checks publication on every request, but X and others keep their own copy. The sheet says so. |
| Friend codes in Google Analytics | The open thread travels in `history.state`, not the URL. API paths are not page views. |
| A shared Wall link shows more than the sharer expects | Existing behaviour, made more visible by sharing: a signed-in poster's Wall byline is the account display name (`server.js:9905`), which can be an email local part, and the byline is part of the page title that link previews show (`server.js:12787`). Connect's own captions never include the byline. See Q13. |

### 7.3 Privacy facts to keep true

- Stored for messages: the text after masking, the time, which of the two sent it, soft flags, and each
  person's read marker. Not stored: rejected messages, addresses, device data. When a message is rejected
  for a blocked word, the automatic report names that word and nothing else of the message.
- Retention: the newest 100 messages per pair, 90 days at most. A daily sweep enforces it even while the
  feature flag is off. Both numbers are constants; no deploy setting can change them.
- Moderators: only through a report. A person's report carries up to 100 messages, an automatic report up
  to 20, plus both nicknames and both account keys so a moderator can block. The message snapshot is
  removed 90 days after the report; the rest of the report follows the existing reports store rules
  (capped at 500). So a message can exist for up to 90 days in the conversation and, if it was reported,
  for up to 90 more days in the moderators' copy.
- Deletion: removing a friend deletes the thread for both at once. Deleting an account deletes every
  thread it was in for both people, and removes its name and account key from any friend-message report.
  The reported text itself stays until that report's snapshot is removed. This is deliberate (a reported
  person must not be able to erase the evidence) and the Privacy page must say it (section 12).
- Backups of `DATA_DIR` contain threads like every other store.
- Third-party scripts: the Messages page runs with no ad script in the document (6.6). Google Analytics
  is loaded site-wide by `index.html` and sees the path `/messages` and the title "Messages | Drawesome".

---

## 8. Budgets and failure modes

| Budget | Value | Where enforced |
|---|---|---|
| Message length | 300 code points | gate; client `maxLength` |
| JSON body | 4 KB | module parser |
| Messages per thread | 100 | store, on write |
| Message age | 90 days (constant) | store on write, daily sweep |
| Threads site-wide | 2,000 (constant) | store, `507 messages_full` for a new thread |
| Threads per account | 64 (the existing friends limit) | friends directory |
| Requests per address | 600 per minute | gate |
| Reads per account | 120 per minute | gate |
| Writes per account | 60 per minute | gate |
| Sends per sender | 20 per minute, 300 per hour | send route |
| Draw invites | 6 per hour per sender per friend | invite route |
| User reports | 1 per thread per 10 min, 5 per account per 10 min, 12 per address per 10 min | report route |
| Automatic reports | 1 per sender, thread and kind (blocked, alert, signals) per day; 20 per hour site-wide | `autoReport` |
| Report snapshot | 100 lines (a person's report) or 20 (automatic), 24,000 characters, removed 90 days after the report | store `context`, `fileReport`, daily sweep |
| Gate cost | about 2 ms for the slowest hostile 300-character input measured | `gateMessage`, after the length check |
| Handles and prefs writes | 30 per minute per account | existing friends gate |
| Wall card | 120 per minute per address, 64 cached renders (about 6 MB at worst) | card route |
| Client polling | nav 60 s, list 30 s, open thread 10 s, only while the tab is visible | hook and page |

Disk at the caps: a typical thread is about 10 KB, so 2,000 threads are about 20 MB. The absolute worst
case (every message 300 four-byte characters) is about 250 MB. Boot reads every thread file once
(typically well under a second at the cap).

| Situation | Behaviour |
|---|---|
| Server restart | Threads, read markers and switches persist. In-memory windows (rate limits, soft-signal counts, the one-per-day automatic report stamps) reset, so at worst one extra automatic report per sender, thread and kind. Requests during shutdown get the existing `503 server_restarting`; the page shows the connection message, the nav poller backs off instead of stopping, and the next poll recovers. |
| Message store directory unreadable | Every messages route answers `503 messages_unavailable`; account deletion answers `503 messages_erasure_failed` and the client keeps the account (existing behaviour). Painting and friends are unaffected. |
| One thread file corrupt | Deleted at boot. If it cannot be deleted, the store is marked degraded, logs one `console.error` line, and `scrub` throws until an operator removes the file. That blocks **every** account deletion (`503 messages_erasure_failed`) until it is fixed, which is the fail-closed behaviour rule 4 asks for; the log line is how the operator finds out. |
| Friends directory unavailable (file corrupt) | Messages routes answer `503 messages_unavailable`; the sweep applies retention only and deletes no conversation; `studioHandlesFor` returns `null`. |
| Friends directory loads but is empty (`.friends.json` missing, for example a bad volume mount) | Nobody has friends, so every thread is unreachable and the routes answer normally. The sweep applies retention only, keeps every conversation and logs one warning, so restoring the file and restarting brings the conversations back. Without that check all of them would be deleted 60 s after boot. |
| A thread file written by a newer release (`v` above 1) after a rollback | Left untouched and not indexed. The older code neither serves nor deletes it. |
| Disk full on send | `503 messages_unavailable`; nothing is half-written (temp file plus rename). |
| Thread cap reached | Existing threads keep working; a first message to a new friend gets `507 messages_full`. Log one warning at 90 %. |
| Client offline or slow | Polls fail quietly and back off; the typed draft is kept; a retried send with the same `clientId` is not duplicated. |
| Overload | `429` everywhere above the limits; the nav poller doubles its interval up to 5 minutes. |
| Old cached client bundle, new server | Works as before. Extra JSON keys are ignored. It shows no messages UI. |
| New client, old server (during deploy or rollback) | `GET /api/messages/unread` gets the SPA fallback's JSON `404` (`server.js:12912-12915`); the hook stops and hides everything. Friends responses have no `features`, so handles and Message buttons stay hidden. |
| Rollback to the previous image | It ignores `.messages/` and the new friends fields. Its account deletion does not erase threads; the friends scrub still removes the links, so those threads are unreachable, and the first sweep after rolling forward deletes them. If the rollback is permanent, delete `DATA_DIR/.messages` by hand. |
| `sharp` failure on a card | The route sends the post's original frame instead (what previews used before this release). Only a frame that cannot be read at all gives `404`; the page still unfurls with its title and description. |
| Automatic-report cap reached | The report is not filed and the thread's daily stamp is not spent, so the thread's next flagged message files it. One warning per hour in the server log. |
| Flags switched off after use | Routes answer `503`, the UI disappears on the next load, handles stop being returned. Stored threads keep aging out; stored handles stay in the directory until the account is deleted. |

---

## 9. Env and config

Server runtime variables only. Both are read once at start.

| Name | Default | Meaning |
|---|---|---|
| `FRIEND_MESSAGES_ENABLED` | `false` (**off**) | `true` turns on `/api/messages`, the per-account switch route and the `messages` feature bit. Needs `PB_URL`. |
| `SOCIAL_HANDLES_ENABLED` | `false` (**off**) | `true` turns on the handles route, handles in friends and thread responses, and handles on opted-in studio profiles. Needs `PB_URL`. |

Retention (90 days), messages per thread (100) and the thread cap (2,000) are constants in
`server/messages.js`, not variables: the public copy states the first two, and a deploy setting must not
be able to make it false. Fewer variables also means fewer compose pass-through lines to forget.

Not flagged: the share sheet (client only, already behind `isCloudConfigured` and a session), the Wall
card route (public art, no account data), the reserved-nickname rule, and the public-chat friend-code
mask (active only when accounts are configured).

`.env.example`, new block after the AI coloring block:

```
# --- Connect: friend messages and social handles (server.js, runtime) ---
# Both need accounts (PB_URL) and both stay OFF unless set to true.
# Text messages between two accounts that accepted each other as friends.
FRIEND_MESSAGES_ENABLED=false
# Optional Instagram, X, TikTok and YouTube names on a friends profile.
SOCIAL_HANDLES_ENABLED=false
```

`docker-compose.yml`, `services.app.environment`, after the AI coloring lines:

```yaml
      # Connect: friends-only messages and social handles. Off unless enabled.
      - FRIEND_MESSAGES_ENABLED=${FRIEND_MESSAGES_ENABLED:-false}
      - SOCIAL_HANDLES_ENABLED=${SOCIAL_HANDLES_ENABLED:-false}
```

Recommended rollout, in this order:

1. Deploy with both flags off. With the flags off the release still changes four things: the share sheet,
   the Wall card and its `og:image`, the reserved-nickname rule, and (if S13 ships) the friend-code mask
   in public room chat.
2. Smoke-check production the usual way (`/healthz`, an anonymous stroke in a fresh private room) plus
   three read-only checks: `GET /api/messages/unread` answers `503 messages_disabled` (with or without a
   token; the flag is checked first), `/wall-card/<an existing post id>.jpg` is a 1200 x 630 JPEG, and
   `/wall/<id>` names it in `og:image`. Never run the test suites against production.
3. Post one Wall link in a private X draft or a chat app and look at the preview. Whether a given crawler
   fetches the card can only be seen with a real post (the old image URL was under `/api/`, which
   `robots.txt` disallows; the new one is not).
4. Before switching messages on: look at `DATA_DIR/.friends.json` for nicknames that the new
   reserved-name rule would refuse (Q8), and confirm AdSense Auto ads is off or excludes `/messages`
   (Q10).
5. Set the two flags in the compose project's `.env` (the folder that holds `docker-compose.yml`, not the
   repo checkout) and recreate only the app container. Turning either flag off again needs only another
   recreate.

---

## 10. Test plan

Environment for every command (never bare `node --test`, never port 8787):

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH
export AI_COLORING_ENABLED=false OPENROUTER_API_KEY=
```

Every spawned `server.js` must be given `PORT` (from the OS), `DATA_DIR` (`mkdtemp(os.tmpdir())`),
`HOST=127.0.0.1`, `PB_URL` (mock URL or `''`), `POCKETBASE_URL=''`, `AUTO_CLOSE=off`,
`STRIPE_SECRET_KEY=''`, `STRIPE_CHECKOUT_ENABLED=false`, `AI_COLORING_ENABLED=false`,
`OPENROUTER_API_KEY=''`, `NODE_ENV=test`, because `server.js` loads the repo `.env` by itself. Tests that
read `/api/admin/reports` or block an account also pass `ADMIN_KEY=<a test value>` and send it as
`x-admin-key` (the raw key is accepted while no TOTP file exists in that `DATA_DIR`,
`server.js:8161-8165`). Every server variable Connect adds must be set explicitly too
(`FRIEND_MESSAGES_ENABLED`, `SOCIAL_HANDLES_ENABLED`), for the same reason.

### 10.1 Unit tests (node:test, `node:assert/strict`)

**`test/social-platforms.test.mjs`**

- Accepts and normalises: `bob.draws`, `@Bob.Draws` → `bob.draws` (Instagram); `BobDraws`, `@bob_draws`
  (X); `bob.draws_22` (TikTok); `Bob-Draws.Art` (YouTube); full-width `ｂｏｂ` → `bob` (X).
- Rejects: `https://instagram.com/bob`, `bob..draws`, `.bob`, `bob.`, 31 characters, `bob draws`, `''`
  (Instagram); `x.com/bob`, `bob-draws`, 16 characters (X); `b`, `bob.`, `@@bob` (TikTok); `ab`, `-bob`,
  `bob/../x`, `bob?x=1`, `bob#frag`, `bob%2F` (YouTube); an unknown platform; a non-string;
  `javascript:alert(1)`.
- `handleUrl` returns exactly the four fixed-host URLs and `null` for anything `normalizeHandle` rejects.

**`test/message-gate.test.mjs`**

- Start from the reviewer's test file (path in the header of this document; 10 tests, all passing against
  the module text in 5.3). Change its two imports to `../server/messageGate.js` and
  `../server/moderation/textFilter.js`.
- The whole table in 5.3, each row as an assertion on `ok`, `error`, `flags`, `alert`, `masked`, and for
  rejections on `rule` (contact details), `report` and `terms` (language).
- The known false positives and the known misses listed under the table, pinned as they are today, so a
  later edit to a list shows up as a deliberate test change.
- `cleanMessage`: NFKC, zero-width removal, control characters to spaces, whitespace collapse.
- `too_long` at 301 code points and not at 300, counting an emoji as one.
- Cost: `gateMessage` on `'a'.repeat(300)`, `'a-'.repeat(150)` and `'one '.repeat(75)` each returns in
  under 50 ms (measured: about 2 ms; the bound only catches a pattern that goes quadratic or worse).
- `maskFriendCodes`: masks `ABCDEFGH2345`, lower case `abcdefgh2345`, and the code inside
  `drawesome.art/friends?add=ABCDEFGH2345`; leaves `extravaganza`, `ABCDEFGHJKLM` (no digit),
  `222222222222` (no letter), the 8-character room code in `room ABCD2345 now`, a 13-character token, and
  `A1CDEFGH2345` (a character outside the alphabet) unchanged.

**`test/messages-store.test.mjs`** (temp dir, injected clock; the algorithm was prototyped with these)

- Append returns `{ id: 1, mine: true, kind: 'text', text, ts }`; a repeated `clientId` returns
  `duplicate: true` and adds nothing.
- Unread: after B sends two, `meta(key, A).unread === 2`, `meta(key, B).unread === 0`,
  `meta(key, 'stranger') === null`.
- `read(..., after)` returns only newer messages; `after >= last` returns `{ messages: [], last }`.
- `markRead` moves forward only and never past `seq`.
- The file has mode `0600`. A new store over the same directory reproduces unread counts, `lastMine`
  and `context()`, including `flags`.
- A different pair asking for the same key reads nothing; appending with a different pair replaces the
  stale thread.
- With `perThread: 3`, five sends keep the last three. With `retentionMs` small, `sweep(() => true)` trims
  expired messages and deletes a thread whose messages all expired. `sweep(() => false)` deletes the thread.
  `sweep(null)` deletes no live thread and still trims expired messages.
- `maxThreads: 2`: the third pair gets `messages_full`; existing threads still accept sends.
- `close(key)` removes the file. `scrub(id)` removes every thread of that id, returns the count, and is
  idempotent.
- Boot removes a corrupt `KEY.json`, a file with a non-key name and a leftover `.tmp`. A well-formed file
  with `"v": 2` is still on disk after boot and is not served.
- An unreadable directory: `available() === false`, `append` and `scrub` throw `messages_unavailable`.
- Creating a store over an empty data directory creates nothing; the `.messages` directory appears with
  the first `append`.
- `context(key, pair, 100)` returns every stored message oldest first; with long messages it drops from
  the old end until the text is at most 24,000 characters; `context(key, pair, 20)` returns the last 20.

**`test/friends.test.mjs`** (extend; the two existing tests must pass unchanged)

- `setHandles` stores normalised values, drops empty ones, rejects a URL with `invalid_handle` and
  `detail.platform`, rejects a `scan` hit; `showOnStudios` needs at least one handle.
- `view(id, unblocked)` without the option shows no handles; with `{ handles: true }` the friend item has
  them and `incoming` / `outgoing` items never do.
- `setPrefs` round trip; `profileOf`, `friendsOf`, `friend` (null for pending, unknown, blocked, malformed).
- `contact(..., 'remove')` on a friend returns `{ closedRoom }` with the room code; on a pending request
  `closedRoom` is `null`.
- Renaming through `profile()` keeps `handles`, `showOnStudios` and `messagesOff`.
- `roomPair` returns both ids; `studioHandlesFor` returns `null` without the opt-in; `profileCount()` is 0
  for a new directory and 2 after two profiles.
- `isReservedName` and `profile()`: the reserved and free names listed in 5.2 item 1, each asserted;
  `profile('x', 'Paint Bot')` throws `reserved_name`.
- A store over a file written by the **current** code (no new fields) loads and behaves as before.

**`test/share-art.test.mjs`**

- `shareCaption`, `xPostIntent` (text only, text plus URL, correct encoding of quotes, `&`, `#` and
  emoji), `shareFileName` (date and extension by mime), `bandHeight` (clamps at 44 and 96; 72 at 1600).
- Importing the module in Node does not throw.

**`test/wall-card.test.mjs`** (an Express app on an ephemeral port, fake `isPublished` / `readFrame`,
PNG bytes from `test/harness/syntheticPng.mjs`)

- `200`, `image/jpeg`, `no-store`, `nosniff`; `sharp(body).metadata()` gives 1200 x 630.
- `readFrame` is called once for two requests (cache), and the second request after `isPublished` flips
  to false is `404` (and a later republish renders again).
- `404` for `wp_x.png`, `../x.jpg`, an unknown id and a `readFrame` that returns `null`. `429` when the
  injected `rateOk` refuses.
- Fallback: when `readFrame` returns `{ mime: 'image/png', buffer }` whose bytes `sharp` rejects, the
  answer is `200` with `Content-Type: image/png`, the same bytes, `no-store`, and it is not cached (the
  next request calls `readFrame` again).

**`test/messages-routes.test.mjs`** (an Express app with `createFriends`, `createMessages`,
`registerFriends`, `registerMessages`; identity = the bearer token is the profile id; a capturing
`fileReport`; a local copy of the sliding-window `rateOk` from `server.js:10144-10155` with an injectable
clock, because several assertions depend on real window behaviour; the pattern of
`test/contact-inbox.test.mjs`)

- Gate: `503 accounts_unconfigured` with `configured: false`; `503 messages_disabled` with
  `enabled: false`; `401` without a token; `403 blocked`; `Cache-Control` is `private, no-store`.
- Not friends yet (pending request): list has no thread, send is `404 thread_unavailable`. After accept:
  send `201`; the friend's `unread` is 1 on `/unread` and on the list; the thread shows `mine` correctly
  for each side; `read` brings it to 0.
- The response never contains either profile id (search the JSON text).
- `422 contact_details` and `422 language` store nothing (thread length unchanged).
- A severe word and a `BLOCK` word (`send nudes`) each file one report with `kind: 'dm'`, `source: 'auto'`,
  `urgent: true`, `dm.about` = the sender's index, two `parties` with `pb:` keys, the blocked word in the
  reason, and no rejected text in `chatContext`. A second blocked message the same day files none.
- Three signals (two flagged sends and one `contact_details` rejection) file exactly one automatic report
  with `urgent` not forced; a fourth signal files none.
- An `alert` phrase files an urgent report on the first send, **also when** the same sender already caused
  a signals report in that thread that day (separate kinds). The other member's alert the same day files
  its own.
- Cap: after 20 automatic reports inside an hour, an alert in a new thread files nothing; advance the
  clock one hour; the next flagged message in that same thread files the report (the stamp was not spent).
- Report: `200 { ok, received, urgent }`; the captured call has the `reporter` index, `about` = the other
  index, both names and `by` on each line; a second report inside 10 minutes is `429`.
- Flood: one member sends one message, then 40 more; the other member reports; the captured context has
  41 lines and the first message is in it.
- A 100-message thread of 300-character messages reports at most 24,000 characters of text.
- Invite: `201` with `kind: 'invite'` and the pair's `roomCode`; the seventh in an hour is `429` and still
  carries `roomCode`.
- `messagesOff`: the owner gets `off: true`, an empty list and `403 messages_off` on send; the friend sees
  `canMessage: false` and gets `403 friend_messages_off`.
- Unfriend through `DELETE /api/friends/contact/:code`: the thread file is gone, both lists are empty,
  and after re-friending the new thread is empty.
- Handles appear on `threads[]` and `friend` only when `handles: true`.
- A 5 KB body is `413`.
- `scrubMessageReports` on the captured reports sets the deleted party's `key` to `null` and its name
  (party, lines, and `reporterName` when it was the reporter) to `[deleted account]`, keeps every
  `message`, returns the number of reports changed, and returns 0 when run again.
- `expireMessageReports(reports, cutoff)` empties `chatContext` and sets `snapshotExpired` only on
  `kind: 'dm'` reports older than the cutoff; a room report of the same age keeps its context.
- Sweep safety valve: with a friends store that has no profiles and a message store that holds a thread,
  `registerMessages(...).sweep()` leaves the thread on disk; after the two profiles exist and are no
  longer friends, the next `sweep()` deletes it. A friends store whose `profileCount` throws (a directory
  that failed to load) also leaves the thread on disk.
- Registration does not call `rateOk`: pass a `rateOk` that throws until the test flips a flag after
  `registerMessages` returns (this is the boot-order trap described under S3).

**`test/sign-in-return.test.mjs`**: `safeSignInReturn('/messages') === '/messages'`;
`'/messages?x=1'`, `'/messages/ABC'` and `'/messages#x'` are rejected.

**Source pin (in `test/messages-routes.test.mjs` or its own file):** `src/components/MessagesPage.jsx`
does not contain the strings `utils/ads`, `SponsorSlot` or `NaturalBreakAds`.

### 10.2 Integration test against the real server

**`test/connect.integration.mjs`** (node:test; spawn `server.js` three times, servers A and C with
`test/harness/mockPocketbase.mjs` and tokens `tok_<id>`; raw HTTP only, no build needed)

Server A, `PB_URL` = mock, both flags `true`:

1. `tok_alice` and `tok_bob` create friends profiles, request, accept.
2. Alice sets handles; Bob's `GET /api/friends` shows them on Alice; a third account that only sent Alice a
   request does not see them anywhere in its response text.
3. Alice sends; Bob's `/api/messages/unread` is 1; Bob reads; it is 0. Alice sends `my snap is bobdraws22`
   and gets `422 contact_details`; she sends `send nudes` and gets `422 language`, and
   `GET /api/admin/reports` now holds one automatic `kind: "dm"` report with `urgent: true` whose text
   does not contain "nudes" outside the reason.
4. Bob reports; `GET /api/admin/reports` (header `x-admin-key`) contains a report with `kind: "dm"`,
   `room: "@MESSAGES"`, both `pb:` keys, `dm.about` pointing at Alice, and the message text.
5. `POST /api/admin/users/pb%3Aalice/block`: Alice gets `403 blocked`; Bob's list no longer shows Alice
   and his unread is 0. Unblock.
6. Restart: stop server A and start it again over the same `DATA_DIR`. The thread, Bob's read marker and
   the reports are intact, and Alice can send again (the in-memory limits started fresh).
7. `POST /api/account/scrub-chat` as Alice: `200 ok`; no file remains in `DATA_DIR/.messages`; in Bob's
   report Alice's party has `key: null` and the name `[deleted account]`, and the reported message text
   is still there; Bob's friends list is empty; `.reports.json` on disk shows the same.
8. `/healthz` `online.painting` stayed 0 throughout (nothing here joins a room).
9. Wall card: post a drawing with `POST /api/wall` (device key, frames from `syntheticPng`);
   `GET /wall-card/<id>.jpg` is a 1200 x 630 JPEG; after `POST /api/wall/<id>/unpublish` it is `404`.
10. Public chat mask (when S13 ships): two `SimClient`s in `MAIN`; one sends `add me ABCDEFGH2345`; the
    other receives twelve asterisks in place of the code. The same line in a private room arrives intact.

That server A reaches `/healthz` at all is itself a check: a `rateOk` call or a read of `reports` during
registration (S3) crashes the process at boot, and `node --check` cannot see it.

Server B, `PB_URL=''` (anonymous deployment):

1. `GET /api/messages/unread`, `GET /api/messages`, `POST /api/friends/handles` all answer
   `503 accounts_unconfigured`.
2. A guest still joins `MAIN`, draws an op and a second guest receives it. A guest still joins a fresh
   private room. Chat lines containing a 12-character token are not masked.
3. `GET /wall-card/<id>.jpg` works for a post made with a device key.
4. After all of that, `DATA_DIR` contains no `.messages` entry.

Server C, `PB_URL` = mock, both flags unset: `/api/messages/*` answers `503 messages_disabled`,
`POST /api/friends/handles` answers `503 handles_disabled`, `GET /api/friends` has
`features: { handles: false, messages: false }` and no `handles` key anywhere.

**`scripts/seo-verify.mjs`** (existing, needs a built `dist/`): change the assertion at `:125` to expect
`/wall-card/<id>.jpg` in `og:image`, and add: the card URL answers `200 image/jpeg`; `/messages` is served
with `X-Robots-Tag: noindex, nofollow` and the title "Messages | Drawesome".

### 10.3 Commands before calling it done

```bash
node --check server.js
npm run lint
npm run build
node --experimental-vm-modules --test $(ls test/*.test.mjs | grep -v 'checkpoint-worker\.test') \
  test/community-events.mjs scripts/device-ownership-client.test.mjs
node --test test/connect.integration.mjs
npm run test:family          # exercises POST /api/account/scrub-chat
node scripts/shutdown-verify.mjs   # the new timers are unref'd; this proves shutdown still drains
```

### 10.4 Playwright UI checklist

Setup (the recipe proven in the admin and testing map): a mock PocketBase with CORS that accepts a fake
JWT (`scripts/artist-studio-verify.mjs:49-87`), a scratch runtime (copy `server.js` and `package.json`,
symlink `server`, `src`, `node_modules`), a Vite build with `VITE_PB_URL` pointing at the mock written to
the scratch runtime's `dist/`, the server started with the env list above plus both flags `true`, and
`pocketbase_auth` seeded with `addInitScript`. Two browser contexts (Alice, Bob) that are already friends.
Stub `navigator.share` and `navigator.canShare` the way `scripts/seasonal-replay-verify.mjs` does (the
share-card script first named here was retired with the October event on 2026-11-29).

At **375 x 812** (touch) and at **1280 x 800**, unless a line says otherwise:

Navigation
- [ ] Signed in, no unread: the menu has a Messages tile (phone: the tile grid is 2 x 2); no badge.
- [ ] Bob has one unread: "1" on the My studio button in the bar and on the Messages tile; the accessible
      names match 2.2. No horizontal overflow of the nav at 375, 900, 1024, 1080 and 1280 px.
- [ ] At 1024 px the inline Messages link is hidden and the badge is on My studio; at 1280 px it is inline.

Messages
- [ ] `/messages` on a phone shows the list; tapping a friend shows the thread; the browser Back button
      returns to the list; the URL never contains a friend code.
- [ ] Desktop shows list and thread side by side.
- [ ] Entering from `/friends` with **Message**: the thread opens; "← Messages" shows the list and the URL
      is still `/messages`; the browser Back button then returns to `/friends`. Opening a thread from the
      list and tapping "← Messages" leaves no extra history entry (one Back press leaves the page).
- [ ] Alice sends "hi"; within 10 s it appears for Bob; Bob's badge clears after he opens the thread.
- [ ] Manual, on a real iPhone and a real Android phone (Playwright has no on-screen keyboard): with the
      keyboard open, the composer and Send stay visible.
- [ ] "call 5551234" and "my snap is bobdraws22" show the contact-details alert and keep the text;
      "send nudes" shows the words alert; "you are a b1tch" is delivered masked with "Some words were
      hidden."
- [ ] Ad script guard. Answer every request to `googlesyndication.com` and `doubleclick.net` from the test
      with an empty script (no outside traffic). On `/me`, add
      `<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js">` to `document.head`
      with `page.evaluate` (this stands in for a sponsor slot having mounted), then follow the Messages
      link: the page reloads once, and afterwards
      `document.querySelector('script[src*="googlesyndication.com"]')` is `null` and the list is shown.
      Repeat with a friend's **Message** link: the thread is open after the reload. Go to `/me`, add the
      tag again, wait 6 s, press the browser Back button into `/messages`: it reloads again. Add the tag
      to `/messages` itself with an init script on every load: the page reloads once and then stays (no
      loop).
- [ ] Invite to draw posts the card and lands the sender in `/join/<roomCode>`; Bob's card opens the same
      room.
- [ ] Report: the panel copy matches 2.3; after sending, `/admin` shows a "Friend messages" report with
      both names, the lines in a block that scrolls inside the row, two Block buttons and no Watch or
      Clear room. An automatic report reads "flagged automatically, about NAME".
- [ ] Remove from the thread: confirm copy matches; afterwards neither list shows the other.
- [ ] Turn off: the page shows the off state; Alice sees "Not taking messages" and cannot send. Turn on
      restores it.
- [ ] No element with class `site-sponsor`, `room-sponsor` or `adsbygoogle` exists on `/messages`.
- [ ] The page-doodle tray is absent on `/messages`.

Friends and My studio
- [ ] `/friends`: Copy invite link works; the handles editor saves `@Bob.Draws` as `bob.draws`, rejects
      `https://instagram.com/bob` with the field message; Alice sees Bob's handle as a link whose `href` is
      `https://www.instagram.com/bob.draws/` with `rel` containing `noopener`.
- [ ] A third account with only a pending request to Bob sees no handle.
- [ ] Each friend row shows Message; on a phone the row's buttons take two lines.
- [ ] `/friends` signed in shows the "Share a picture" note in the side column; signed out it does not.
- [ ] `/me`: the quick row shows Messages, Invite a friend, Share a picture; friend rows show Message;
      saved pictures show Share; a "Waiting for you" request shows the sender's friend code under the
      nickname. No horizontal scroll at 375 px.

Sharing
- [ ] `/me` Share: the preview shows the footer band under the picture; unticking the box removes it;
      Save picture downloads a PNG whose height is the picture height plus the band (or exactly the
      picture height when off).
- [ ] Phone context (`hasTouch`, `isMobile`) with file sharing stubbed on: Instagram and Post on X call
      `navigator.share` with one file and no awaited call before it; cancelling (`AbortError`) changes
      nothing.
- [ ] Desktop context (fine pointer), with file sharing stubbed on **or** off: Post on X downloads the
      file and opens `https://x.com/intent/post?text=…` (capture `window.open`); Instagram downloads and
      opens no tab. With it stubbed on, the Share… button still shares the file.
- [ ] Wall, signed in, someone else's post: the sheet has Post on X, Copy link (and Share…), no Instagram
      and no Save picture; the X URL contains `url=` with `/wall/<id>`.
- [ ] Wall, signed in, own post: Instagram and Save picture appear.
- [ ] Wall, signed out: the share icon button does today's link share or copy (no sheet).
- [ ] Studio in a room: Share → invite sheet → "Share this picture" → art sheet; the shared file contains
      no room code. Studio on `/draw`: Share opens the art sheet. As a guest: the sign-in panel opens
      instead.
- [ ] `curl` the built server: `/wall/<id>` has `og:image` ending `/wall-card/<id>.jpg`; the image is
      1200 x 630.

Artist studio
- [ ] The owner ticks "Also show these on my artist studios"; a guest opening `/join/<studio>` sees
      "Find the artist:" with one link per platform (the platform name as text, the account name in the
      accessible name); unticking removes them for a viewer who is already inside, within a second,
      without a reload. At 375 px the banner is one row taller than without handles, not more.
- [ ] `/live/<studio>` (the spectator page) shows no handles.

Anonymous path (a second build **without** `VITE_PB_URL`, server with `PB_URL=''`)
- [ ] Home, `/friends`, `/me`, `/wall`, `/draw` and a room render with no Messages link, no badge, no
      Message button, no handles editor, no Share on saved pictures, no "Share this picture" in the invite
      sheet.
- [ ] No request to `/api/messages` is made on any of those pages (assert with request interception).
- [ ] `/messages` shows the one-sentence notice and makes no API request.
- [ ] Painting, saving, a private room, the invite sheet and posting to the Wall all still work.

---

## 11. Work breakdown

Each step leaves the tree green (`node --check server.js`, lint, build, the unit command in 10.3).

| # | Step | Verify on its own |
|---|---|---|
| 1 | `src/data/socialPlatforms.js` and its test | unit test |
| 2 | `server/friends.js`: reserved names, error detail, `view` option, `profile` spread, `closedRoom`, new store methods, new routes and options | `test/friends.test.mjs` (old tests unchanged plus new ones) |
| 3 | `server.js` S2 and the first part of S10 (the `accountBlocked` function and the `features` option only); `.env.example`; `docker-compose.yml` | spawn with flags off and on, `GET /api/friends` shows `features` |
| 4 | `SocialHandles`, `SocialHandlesEditor`, `friendsApi.js` copy, handles in `FriendsPage` | Playwright: save, reject, friend sees link |
| 5 | Studio profile: `artistRooms.js`, `server.js` S7, S8, S9, `onHandlesChanged` in S10, the scrub refresh line of S6, `ArtistAccessPanel` viewer line | Playwright: opt in, viewer sees links, untick removes live |
| 6 | `server/messageGate.js` and its test | unit test |
| 7 | `server/messages.js` store and its test | unit test |
| 8 | `server/messages.js` routes, `scrubMessageReports`, `expireMessageReports`; `server.js` S1 (the `messages.js` import only), S3, S4, S5, `onUnfriend` in S10, the rest of S6 | `test/messages-routes.test.mjs`, `test/connect.integration.mjs` steps 1 to 8, `npm run test:family` |
| 9 | `messagesApi.js`, `MessagesPage` (with the ad-script guard and the back rule), `Router.jsx`, `legacyPageMeta.js`, `signInReturn.js`, `SignupPage.jsx`, `server.js` S12 | Playwright messages section |
| 10 | `useUnreadMessages.js`, `SiteNav.jsx`, `site-nav.css` | Playwright navigation section |
| 11 | Connect surfaces on `/friends` and `/me` (Message links, invite link, quick row, the request code on `/me`, the side note) | Playwright friends section at 375 px |
| 12 | `AdminDmReport.jsx`, `LiveAdmin.jsx` | Playwright report check |
| 13 | `shareArt.js`, `ShareArtSheet` and its test | unit test, sheet opened from `/me` |
| 14 | Hook the sheet into `/me`, `WallPage`, `ShareInviteSheet`, `App.jsx` | Playwright sharing section |
| 15 | `server/wallCard.js`, `server.js` S1 (the `wallCard.js` import) and S11, `scripts/seo-verify.mjs` | `test/wall-card.test.mjs`, integration step 9 |
| 16 | Public chat friend-code mask: `server.js` S1 (the `maskFriendCodes` import) and S13 (separable) | integration step 10 and server B step 2 |
| 17 | Full pass: 10.3 commands, the whole Playwright list including the anonymous build | all green |

Steps 1 to 5 (handles), 6 to 12 (messages) and 13 to 15 (sharing) are independent of each other after
step 2 and can be built by different people.

Two hunks are split across steps on purpose, because lint is zero-warning and the tree must stay green
after every step: an import that nothing uses yet fails `no-unused-vars`, and an option that names a
function which does not exist yet fails `no-undef` and crashes the server at boot. So S1 lands as three
separate imports (steps 8, 15, 16) and S10 grows in three steps (3, 5, 8); the code block under S10 in
5.7 shows its final form.

### Files this feature owns (new)

`src/data/socialPlatforms.js`, `server/messageGate.js`, `server/messages.js`, `server/wallCard.js`,
`src/utils/shareArt.js`, `src/utils/messagesApi.js`, `src/hooks/useUnreadMessages.js`,
`src/components/ShareArtSheet.jsx`, `src/components/share-art.css`, `src/components/MessagesPage.jsx`,
`src/components/messages-page.css`, `src/components/SocialHandles.jsx`,
`src/components/social-handles.css`, `src/components/SocialHandlesEditor.jsx`,
`src/components/AdminDmReport.jsx`, `test/social-platforms.test.mjs`, `test/message-gate.test.mjs`,
`test/messages-store.test.mjs`, `test/messages-routes.test.mjs`, `test/share-art.test.mjs`,
`test/wall-card.test.mjs`, `test/connect.integration.mjs`.

### Files this feature touches (shared; plan merges around these)

| File | Size of change |
|---|---|
| `server/friends.js` | large; treat as owned by Connect this release. The room-bots spec does not edit this file; it adds its own `isReservedBotName` for room names. After both merge, `nickname()` can call it (one line) instead of the bot half of `isReservedName`. |
| `server.js` | 13 hunks: lines 44, 166, 5155, 5936, 7464, 7598, 7798, 8214, 8988, 9776, 10133, 10431 (new functions above it), 10563, 12775, 12790, 12872 |
| `server/artistRooms.js` | 2 lines in `roomProfileFor` |
| `src/App.jsx` | 5 hunks: lines 72, 171, 1296, 3580, 13955 |
| `src/Router.jsx` | 3 lines. The room-bots feature adds its own branch two lines further down the same `else if` chain (before `/rooms`); both apply. |
| `src/components/SiteNav.jsx`, `src/site-nav.css` | about 20 lines, 12 lines |
| `src/components/FriendsPage.jsx`, `src/components/friends-page.css` | about 40 lines, 20 lines |
| `src/components/MyStudioPage.jsx`, `src/components/my-studio.css` | about 45 lines, 3 lines |
| `src/components/WallPage.jsx` | about 30 lines (lines 14, 185-207, 372). The room-bots feature adds one line after line 65; no overlap. |
| `src/components/ShareInviteSheet.jsx` | 2 lines |
| `src/components/ArtistAccessPanel.jsx`, `src/components/artist-access.css` | 4 lines, 6 lines |
| `src/components/LiveAdmin.jsx` | about 15 lines in the report row (715-768) and one import. The room-bots feature adds an import and one line after line 706; the imports are the only place the two touch. |
| `src/components/SignupPage.jsx` | 3 lines |
| `src/utils/friendsApi.js`, `src/utils/signInReturn.js`, `src/data/legacyPageMeta.js` | a few lines each |
| `.env.example`, `docker-compose.yml` | one block each. The room-bots feature appends at the same two places; keep both blocks. |
| `server.js` near line 7464 | Connect's S3 sits between lines 7464 and 7465; the room-bots feature registers its modules after line 7467. Adjacent, not overlapping. |
| `scripts/seo-verify.mjs`, `test/friends.test.mjs`, `test/sign-in-return.test.mjs` | assertions |

Not touched: `index.html`, `Dockerfile`, `src/utils/accountDeletion.js`, `src/hooks/useMultiplayer.js`,
`src/components/EventSharingReceipt.jsx`, `src/utils/ads.jsx`, `src/utils/adRuntime.js` (the ad-script
guard looks at the document, it imports nothing from the ad code), `server/aiColoringProvider.js`,
`server/moderation/*` (the gate imports `scan`, `normalize`, `CONTACT_RE` and `CONCERN_RE` and changes
none of them), and every public page and doc listed in section 12.

---

## 12. Copy notes (for the single docs pass after all features merge)

Facts first, then the sentences. Each location quotes what is there today.

### Facts that must be stated somewhere a parent will read them

1. Signed-in friends can send each other short text messages. Only two accounts that have both accepted a
   friend request can message each other. There are no pictures, links or files in messages.
2. An automatic filter checks every message. It blocks messages with phone numbers, email addresses,
   street addresses, links, account names for other apps, sexual words or other blocked words, and hides
   milder words. It can miss things.
3. Moderators cannot browse messages. They can read a conversation (up to its last 100 messages) when one
   of the two people reports it, and up to the last 20 messages when the filter blocks a message or flags
   a possible safety concern.
4. Removing a friend deletes the conversation for both people. Friend messages can be turned off for an
   account on the Messages page. There is no separate parent lock.
5. Messages are kept for at most 90 days and at most the newest 100 per conversation. Messages the filter
   rejects are not stored. The moderators' copy of a reported conversation is removed 90 days after the
   report. If an account is deleted, its name and account identifier are removed from that copy at once;
   the reported messages stay until the copy is removed.
6. Drawesome staff and paint bots never send friend messages.
7. An account can add Instagram, X, TikTok and YouTube names. Only accepted friends see them. The owner
   can choose to also show them on the profile inside the artist studios they own, where anyone who opens
   the studio can see them. They never appear in public rooms, on gallery cards or to someone whose friend
   request is still pending. Drawesome does not verify them.
8. Sharing a picture to X or Instagram happens in the visitor's browser. Drawesome hands the picture or
   link to the app the person picks; it does not post for them and never receives their social account.
   A shared picture can carry a small "drawesome.art" band under it.
9. A link to a Wall post shows a preview image that other sites fetch and may keep after the post is
   unpublished.
10. The Messages page shows no ads and loads no advertising script.
11. Do **not** publish a claim about friend codes in public chat. S13 masks a code typed in one piece, but a
    code can still be spaced out, drawn or put in a name, so a promise on a public page would be false.
    The house rule to state instead: "Share your friend code only with people you know in real life."
12. Accepting a friend request lets that person message you and see any social account names you added.
    A request shows the sender's friend code; compare it with the code your friend gave you before
    accepting.

### Sentence-level changes

| Location | Today | Needed |
|---|---|---|
| `src/components/FaqPage.jsx:97` | "Never share your real name, address, school, phone, or socials, and don’t ask others for theirs." | "Never share your real name, address, school or phone number in drawings, chat or messages, and don’t ask others for theirs. If you’re allowed to share a social account, add it in the Social handles box on the Friends page, where only friends you accepted can see it." |
| `src/components/FaqPage.jsx:44` and `server.js:12745` (`FAQ_JSON_LD`, must mirror it) | "Use a nickname and do not share personal details in drawings or chat." / "Use a nickname and do not share personal details." | Add "or messages" after "chat" in the page copy. The JSON-LD sentence stays true as written. |
| `src/components/FaqPage.jsx:57` | "On a site with accounts enabled, sign in to use friend lists and invite-only rooms or sync your gallery across devices." | "On a site with accounts enabled, sign in to use friend lists, friend messages and invite-only rooms, or to sync your gallery across devices." |
| `src/components/FaqPage.jsx:86-90` | "Yes. You can hide a specific person’s chat and cursor just for you, without waiting for a host. Room hosts can also mute or remove someone for everyone." | Append: "If a friend is bothering you in messages, remove them as a friend. The conversation is deleted for both of you and they can’t message you. You can also turn friend messages off on the Messages page." |
| `src/components/FaqPage.jsx:105` and `src/components/SiteFooter.jsx:73` | "Use Report in the room to flag a drawing or chat message." / "To flag a drawing or chat message, use Report in the studio." | Add: "To flag friend messages, use Report inside the conversation." |
| `src/components/FaqPage.jsx` (new question) | none | Q "Can people message me?" A "Only friends you have accepted, and only if friend messages are on for your account. Messages are text only. A filter blocks phone numbers, emails, addresses, links, account names for other apps and blocked words, and it can miss things. Moderators can read a conversation only if one of you reports it or the filter flags a safety concern. Before you accept a friend request, check that the friend code on it is the one your friend gave you." |
| `src/components/SafetyPage.jsx:29` | "… Use nicknames and keep personal details out of shared art and chat." | "… Use nicknames and keep personal details out of shared art, chat and messages." (The bot-count sentence in the same card belongs to the bots features.) |
| `src/components/SafetyPage.jsx` (new card) | none | Title "Friend messages". Body: facts 1 to 6 and 12 in that order, ending "This is not an emergency service. If someone is in danger, contact local emergency services." |
| `src/components/SafetyPage.jsx` "Anyone can report" card | "Use the report control in any room to send a concern to the moderation console for review. …" | Add "or the Report button in a friend conversation" after "in any room". |
| `src/components/ParentsPage.jsx:26` | "Use a nickname and keep real names, school names, contact details, and personal photos out of shared art and chat." | Add "and messages" at the end. |
| `src/components/ParentsPage.jsx:31` | "Kids can draw as guests. Signed-in artists can exchange an exact friend code and accept a request to draw together. Younger artists should use a guardian-managed account and share their code with people they know." | Append: "Accepted friends can send each other filtered text messages and can see any social account names the other person chose to add. Friend messages can be turned off for an account on the Messages page. There is no separate parent lock, so keep the sign-in for a younger artist’s account with a grown-up. A friend request shows the sender’s friend code; check it against the code your child’s friend gave them before accepting." |
| `src/components/PrivacyPage.jsx:27` | "**Friends.** If you set up Friends, we store the nickname you choose, your friend code, requests, accepted connections and shared room codes. People you exchange requests with can see your friend nickname and code. Account deletion removes your friend profile and connections." | Append: "If you add social handles, we store those names with your friend profile. Only friends you have accepted can see them, unless you choose to show them on artist studios you own, where anyone who opens the studio can see them. We also store whether you turned friend messages off." |
| `src/components/PrivacyPage.jsx` (new item after Friends) | none | "**Friend messages.** We store the text of messages between you and an accepted friend, when each was sent, and which ones each of you has read. We keep at most the newest 100 messages per conversation and nothing older than 90 days. Messages the filter rejects are not stored. Removing a friend deletes the conversation for both of you. The Messages page shows no ads and loads no advertising script." |
| `src/components/PrivacyPage.jsx:28` | "**Chat and reports.** … Reports may keep the reported reason, reporter nickname and recent chat, including shared doodle images, for moderator review." | Append: "A report about friend messages keeps the reason, both friend nicknames, both account identifiers and a copy of the conversation: up to its last 100 messages when one of you reports it, up to the last 20 when the automatic filter blocks a message or flags a possible safety concern. That copy is removed 90 days after the report. Moderators cannot read friend messages outside a report." |
| `src/components/PrivacyPage.jsx` "What other people can see" (`:36-41`) | "… avoid putting personal information in drawings, nicknames or chat." | Add "or messages", and one sentence: "Sharing a picture to X or Instagram happens in your browser: Drawesome hands the picture or link to the app you pick, does not post for you and never receives your social account. Other sites make their own preview of a shared Wall link and may keep it after you unpublish." |
| `src/components/PrivacyPage.jsx:61` | "No public people-search, you find *rooms*, not individual kids." | Still true. No change. |
| `src/components/PrivacyPage.jsx:73-75` | "When signed in, the same control also requests cloud account deletion and cleanup of account-owned server saves and wall posts, identifiable account-linked chat, and account links in usage records. …" | Insert "your friend messages and social handles," after "wall posts,". Add: "If a conversation of yours was reported to the moderators, your name and account identifier are removed from their copy when you delete your account. The reported messages stay in that copy until it is removed, 90 days after the report." (If the owner chooses the other answer to Q5, this becomes: "…your name, your account identifier and your messages are replaced with a deleted marker.") |
| `src/components/PrivacyPage.jsx:31` advertising item | "Free spaces may request ads from Google Ad Manager. …" | Add: "The Messages page shows no ads and loads no advertising script." |
| `src/utils/friendsApi.js:2` | "Choose a nickname of up to 24 characters without contact details or links." | Still true (the nickname rule is unchanged; handles are a separate field). |
| `ARCHITECTURE.md:384-420` (Storage layout), `:395-396` | "`.friends.json`, opt-in friend nicknames, codes, requests, and accepted pairs with shared room codes." | Add "optional social handles, the studio opt-in and the messages-off switch" to that line. New line: "`.messages/<ROOMCODE>.json`, one file per accepted friend pair: up to 100 text messages (90 days), read markers. Erased by `messageStore.scrub` during account deletion and when the pair unfriends." Add to the `.reports.json` line (`:399`): "friend-message reports (`kind: 'dm'`) carry a conversation snapshot that the message sweep removes after 90 days." Also list the routes `/api/messages/*`, `/wall-card/<id>.jpg`, the modules `server/messages.js`, `server/messageGate.js`, `server/wallCard.js`, and the two env variables. |
| `docs/ARTIST-ROOMS-CONTRACT.md:11`, `:21` | "No public account directory, profile IDs, email addresses, or location data." / "No per-user details." | Both stay true for the gallery index. Add one sentence to the contract: "A studio's in-room profile may carry the owner's self-declared social handles when the owner opted in; the gallery index and the spectator handshake never carry them." |
| `server/artistRooms.js:203-204` and `src/components/ArtistGalleryPage.jsx:10-12` | comments about the card carrying no names or account identifiers | Still true. No change. |
| `docs/profiles-spec.md:48` | "These fields are PII-entry vectors, kids type school names and social handles into anything." | Add a note that handles now have a dedicated, validated field visible to accepted friends only, and remain rejected in free text. |
| `docs/social-backend.md:53` | "Under-13 users should use guardian-managed accounts before email, phone, contact matching, chat, or friend lists." | Add "friend messages or social handles" to the list. |
| `docs/CONTENT_MODERATION.md` | describes room chat only (and `:178` is already stale) | Add a section "Friend messages": the gate order in 5.3, the automatic report rules in 5.4, and that reports use `kind: "dm"`. |
| `MONETIZATION.md:146` | "Google restricts ads on screens whose primary purpose is private communication …" | Add: "`/messages` mounts no ad slot and reloads itself once if an ad script was loaded earlier in the same browser document, so no ad library runs beside private messages. Keep AdSense Auto ads off, or exclude `/messages`, as a second line of defence at the account level." |
| `docs/ai-policy.md`, `DESIGN-DIRECTION.md` | | No change needed for Connect: no AI is involved, and no person or count is invented. |
| `RUNNING.md` (env list) | | Add the two variables and the rollout steps from section 9. Add one operator note: "If the server log says friend-message files could not be removed, account deletion fails for everyone until those files are deleted from `DATA_DIR/.messages`." |
| `docs/CONTENT_MODERATION.md` (same new section) | | State the three report kinds (blocked, alert, signals), that blocked and alert reports are forced urgent, and the two retention rules: messages 90 days, report snapshot 90 days after the report. |

---

## 13. Open questions for the owner

Implementation is never blocked: build the default unless told otherwise.

| # | Question | Recommended default |
|---|---|---|
| Q1 | Turn the two flags on at the first deploy, or deploy inert and enable after a smoke test? | Deploy with both off, verify, then enable both with a container recreate. |
| Q2 | When a person removes a friend, the conversation is deleted for both at once, so the other person can no longer report it. Keep a closed conversation readable for 7 days instead? | No. Delete at once (simplest, most private, and what "removing a friend closes the thread" says). Blocked, alarming or repeatedly flagged messages were already reported automatically when sent, and a report that was filed keeps its copy. Revisit if reports show hit-and-run harassment. |
| Q3 | Mask friend codes typed into public room chat (S13)? It changes public chat slightly: a 12-character code with at least one digit becomes asterisks (so does a 12-character gamer tag such as `sunnyday2345`). | Yes, as a speed bump: it stops the easiest way of handing a code to a stranger, and nothing more (spaces, drawing or a display name get around it). It is one line, can be dropped without affecting anything else, and no public page may mention it. |
| Q4 | Capture a larger image for new Wall posts so link previews are sharp (today's stored frame is 384 x 240 and is upscaled to the 1200 x 630 card)? | Defer. `server/wallCard.js` takes its source through `readFrame`, so a later "share frame" needs no change to the route. |
| Q5 | When an account is deleted, what happens to its messages inside a moderator report? Two answers are possible: (a) remove its name and account identifier at once and keep the reported text until the report's copy expires, 90 days after the report; (b) replace the text with a deleted marker at once. | **(a), changed in review.** With (b) a person who was reported can erase the evidence by deleting the account before a moderator looks, and re-register. (a) matches what room reports already do (their chat context is not removed on deletion, `server.js:8436-8443` only clears the watcher identity) and what the Privacy page already says about reports. It costs one Privacy sentence (section 12). To choose (b), change `scrubMessageReports` to also blank `message` and use the alternative sentence. |
| Q6 | Retention: 100 messages per pair, 90 days; a reported copy 90 days after the report. | Keep. They are constants, because the public copy states them. |
| Q7 | Should signed-out visitors also get the new share sheet on Wall posts? | No. They keep today's link share; the sheet with X and Instagram buttons is for signed-in accounts, matching the existing export rule. |
| Q8 | Existing friend nicknames that already contain a reserved word (for example "Moderator") are not changed. Check for them before enabling messages? | Yes, a one-off look at `DATA_DIR/.friends.json` on the server before turning the flag on; expected count is zero. No automatic rename. |
| Q9 | Friend messages are on for every account until the person turns them off. Start them off instead? | Keep on, as decided. The off switch is one tap on the Messages page. |
| Q10 | AdSense "Auto ads" could place an ad on `/messages` regardless of the code. | The page now makes sure no ad library is loaded in its document (6.6), which removes the practical route. Still confirm Auto ads is off for the site, or add `/messages` to its exclusions, before enabling messages. |
| Q11 | Show handles to spectators on `/live/<code>` too? | No. Only inside the studio (`/join/<code>`), where the profile is already shown. |
| Q12 | The artist "Studio" panel (approvals and publishing) cannot be opened on phones or tablets today (`src/App.jsx:11790` is inside the hidden room bar). Not part of Connect, but found while designing. Fix it separately? | Yes, as its own small task; Connect avoids the problem by putting the handles opt-in on `/friends`. |
| Q13 | A signed-in poster's Wall byline is the account display name, which can be an email local part (`server.js:9905`), and link previews show it in the title. Sharing to X makes that more visible. Change the byline rule? | Not inside Connect. Recommended small follow-up: prefer the name typed in the Wall form (it is already filtered) and fall back to the display name. Until then, Connect's captions leave the byline out. |
| Q14 | A person's report now gives moderators the whole stored conversation (up to 100 messages) instead of the last 20, so filler messages cannot hide the reported one. The panel copy says so. Is 100 acceptable? | Yes. The reporter chooses to show the conversation, and an automatic report still carries 20. If you prefer 20, the hole is: an abusive message followed by 20 short ones is invisible to the moderator. |
| Q15 | The stricter gate rejects some ordinary sentences: `draw a naked mole rat`, `i got level10 on roblox`, a date written `2026-11-23`, a seven-digit number. It also rejects any message that pairs "my / your / add me / follow me" with another app. Too strict? | Keep. Each rejection tells the sender why and keeps the text. The alternative (the first draft of the gate) delivered `my snap is bobdraws22` and `send nudes`. Each list is one line to edit, with a test row. |
| Q16 | Moderator workload. Each sender can cause at most one automatic report of each kind per conversation per day, and the site at most 20 an hour. Blocked-word and alert reports are marked urgent. Is someone going to read the queue daily once messages are on? | Needed before the flag goes on: without a reader the reports protect nobody. If the queue is too noisy, raise the signals threshold (`msg-soft`, 3 a day) first. |
| Q17 | Law and policy. The server has no age signal, messages are on by default for every account, and a parent-made account for a younger child gets them too. Private messaging and clickable social links for children can carry duties that depend on where your users are (parental consent rules for under-13s, platform policies, reporting duties when a moderator sees evidence of exploitation). | Not a code question and not answered here. Read the Parents and Privacy copy in section 12 with that in mind, and decide who a moderator escalates to, before `FRIEND_MESSAGES_ENABLED=true` in production. The flags let the rest of the release ship first. |

---

## Review log

Independent review on 2026-11-23 at commit `1e8e26b` (branch `bots-buddy-connect`), by a second engineer
acting as child-safety reviewer. The repository was not changed. The original text of this spec is kept at
`/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/connect/review/connect.before-review.md`
(session scratch) for a line-by-line comparison.

### What was checked

- All 107 distinct `path:line` references in this document were opened at `1e8e26b`. Every file exists and
  every range holds what the text says. Four were wrong by a line or two in text added during the review
  and were corrected before this log was written; none of the original references was wrong.
- Re-run and reproduced: the handle validators, the reserved-nickname lists, the `sharp` card render
  (1200 x 630, 103 to 134 ms, 17 to 101 KB), the Express mounting order (a module registered above the
  16 MB parser with its own 4 KB parser and error handler) and the author's message store prototype tests
  (3 pass). The store rules added in this review (retention-only sweep, files with `v` above 1, the
  character cap on report context) are specified but were not prototyped.
- Newly run: a probe of the original send gate (below), a 10-test unit file for the rewritten gate, an
  ESLint pass of the rewritten gate with the repo configuration (zero warnings), a timing run on hostile
  inputs (about 2 ms worst case), and a simulation of the automatic-report logic with a copy of
  `rateOk` (which caught a bug in the reviewer's own first draft, also below).
- Not run: anything in a browser (the share sheet, the ad-script reload and every layout claim are
  untested designs until the Playwright checklist is done), `npm run build`, and the repository's own test
  suites (nothing in the repository changed).

### Changes, each with its reason

Safety of messages

1. **The send gate was rewritten (5.3).** Probed as specified, the original gate delivered
   `my snap is bobdraws22`, `add me on snap bobdraws`, `whats ur snap`, `my ig is bobdraws`,
   `i live at 12 oak street` and `my number is five five five one two three four`, and it delivered
   `send nudes`, `are you naked` and `kill yourself` to the other person. The owner's decision is "reject
   severe text and contact details outright". The original text listed the first case as a known gap; it
   is the sentence a groomer types first. The new gate adds account-swap rules, spelled-out digits, street
   addresses, a blocked list for sexual words and "kill yourself", an alert list (self-harm, secrecy,
   isolation, pictures of the person) and a few location and meeting questions as flags. It runs the word
   rules on `normalize(text)` as well, so `sn4p` and `s n a p` are caught by the existing helper. On the
   same 39-line probe of contact-swap attempts the original gate rejected 2 and the new one rejects 28;
   the 11 that still pass are listed as known misses. Measured false positives are listed too.
2. **Game names alone no longer count as a contact signal** (`roblox`, `fortnite`, and the everyday words
   `snap` and `signal`). Reason: with the original rule three ordinary "i play roblox" lines in a day filed
   a report, which would bury real ones. A game name beside an account-shaped word is still rejected.
3. **Automatic reports are one per sender, thread and kind per day, not one per thread per day (5.4).**
   Reason: with a single daily stamp, a low-value "repeated signals" report in the morning silenced a
   "safety concern phrase" report the same afternoon.
4. **The site-wide cap no longer spends the thread's stamp (5.4).** Reason: the original condition called
   two limiters in one expression, so a report refused by the cap also used up the thread's one report for
   the day. An attacker with a handful of threads could have silenced the filter site-wide.
5. **Blocked-word and alert reports are forced urgent (S5, 5.4).** Reason: the existing keyword triage has
   no entry for "want to die", "our secret" or "what are you wearing", so those reports would have sorted
   below ordinary ones.
6. **A person's report carries the whole stored conversation, up to 100 messages (2.3, 3.3, 5.4).**
   Reason: with the last 20, an abusive message followed by 20 short ones was invisible to the moderator.
   Automatic reports stay at 20. The panel copy and the public copy say 100.
7. **Deleting an account no longer blanks reported text (3.3, 5.4, S6, Q5).** It removes the account's name
   and key at once; the text leaves when the snapshot expires. Reason: a reported person could erase the
   evidence by deleting the account before a moderator looked, then sign up again. This matches what room
   reports already do. Flagged for the owner as Q5 with the alternative sentence ready.
8. **Report snapshots now expire 90 days after the report (3.3, 5.4, S3).** Reason: the original design
   kept reported private messages until 500 newer reports pushed them out, which is unbounded in time and
   contradicted "at most 90 days" in the public copy.
9. **S6 persists the reports store every time, and the redaction retry hole is closed.** Reason: the
   original wrote only when the scrub changed something; after one failed write the change was already in
   memory, so the retry changed nothing, wrote nothing and still answered success.
10. **`/me` now shows the sender's friend code on a waiting request (2.5, 6.5).** Reason: `/me` shows the
    nickname only, nicknames are not unique, and accepting now unlocks messages and handles.
11. **The Messages page reloads itself when an ad script is already in the document (2.3, 6.6).** Reason:
    `/me` and the studio load Google's ad library on demand and the site is a single-page app, so without
    this a third-party ad script stays loaded beside private messages. "Mounts no slot" did not cover it.
12. **S13 is described as a speed bump and may not be mentioned in public copy (1.1, 7, 12).** Reason: a
    code can be spaced out, drawn or put in a display name. The original fact 11 would have been a false
    safety claim on a public page.

Robustness

13. **The sweep no longer deletes conversations when the friends directory is empty (5.2, 5.4, 8).**
    Reason: a missing `.friends.json` loads as an empty directory (`server/friends.js:47`), and the original
    sweep would then have deleted every conversation 60 s after boot.
14. **Files written by a newer release (`v` above 1) are left alone at boot (3.2, 5.4).** Reason: the
    original "delete anything invalid" would wipe every conversation on a rollback across a future format
    change.
15. **The store creates nothing until the first message (3.2, 5.4).** Reason: rule 1; an anonymous
    deployment should not grow a `.messages` directory.
16. **The nav poller backs off on `503 server_restarting` and `502` instead of stopping (2.2, 6.3).**
    Reason: stopping on every `503` switched the badge off in every open tab at each deploy.
17. **Retention and the thread cap are constants, not environment variables (1.2, 5.7 S3, 8, 9).** Reason:
    the public copy states 90 days; a deploy setting up to 365 would have made it false. Two fewer
    variables to pass through compose.
18. **The Wall card falls back to the original frame when `sharp` cannot render it (4.3, 5.5).** Reason: a
    `404` there would make link previews worse than they are today.
19. **The share band draws `/icon-192.png`, not `/brand-mark.svg` (6.2).** Reason: the SVG has no `width`
    or `height`, which not every browser will rasterise onto a canvas; the PNG is the same mark.
20. **Boot-order trap documented and tested (5.4, 5.7 S3, 10).** `rateOk` reads a `const` declared at
    `server.js:10142` and `reports` is declared at `:7591`, both after the registration point at `:7464`.
    Touching either during registration crashes the server at boot, and `node --check` cannot see it.

Rules, phones, honesty

21. **The "Share a picture" note on `/friends` is signed-in only (2.4, 6.5).** Reason: the side column also
    renders in builds without accounts and for signed-out visitors, where the Share action does not exist.
22. **The unread badge on "My studio" is absolutely positioned (2.2, 6.5).** Reason: the phone bar is
    already tight at 320 to 390 px; an inline badge would widen it.
23. **Studio handles use platform names as link text (2.7, 6.1).** Reason: the banner floats over the
    canvas; four "Instagram @name" links would add two or three rows at 375 px.
24. **The back-button rule for a thread is spelled out (2.3, 6.6).** Reason: entering directly on a thread
    and pressing "← Messages" would otherwise leave the page or add a dead history entry.
25. **The keyboard claim was corrected (6.6).** `interactive-widget=resizes-content` works on Android
    Chrome only; iOS needs the composer in normal flow, and the check is manual.
26. **Rule 2 wording corrected (7.1).** The nav poll does feed one public number, `online.visitors5m` in
    `/healthz`. It counts a real visible tab, so it is truthful, but "feeds no public number" was wrong.
27. **`room_profile` re-send: the side effect is stated (5.7 S9).** In an Inktober studio during the event
    it resets each person's tool to an ink brush. Accepted, but the original "safe" was too strong.

Scope and plan

28. **Cut:** the two summary lines on `/me`, and the two environment tunables (17).
29. **Work breakdown fixed (11).** S1 and S10 are now split across steps. As written, step 3 referenced
    `messageStore` and `refreshStudioProfiles` before the steps that create them, and step 8 imported names
    that nothing used until steps 15 and 16; both fail zero-warning lint, and the first crashes at boot.
30. **Test plan extended (10)** so it would catch each failure above: the gate table with rule names,
    per-kind reports, the cap not spending a stamp, the 41-message flood, identity-only scrub, snapshot
    expiry, the empty-directory sweep, a `v: 2` file, no directory before the first message, the card
    fallback, a restart in the middle of the integration run, registration that must not call `rateOk`, the
    ad-script reload (including the no-loop case), and the anonymous server leaving no `.messages` entry.
31. **Copy notes updated (12)** for all of the above, with the Q5 alternative sentence, and four new
    owner questions (Q14 snapshot size, Q15 gate strictness, Q16 who reads the queue, Q17 law and policy).
32. **Merge notes added (5.8, 11)** for the places the room-bots spec also touches: `.env.example` and
    `docker-compose.yml` (same insertion point, keep both blocks), `server.js` near line 7464 (adjacent),
    `src/Router.jsx` (two lines apart), `WallPage.jsx` and `LiveAdmin.jsx` (different lines).

### Found by the review's own experiments

- The first draft of the new `autoReport` compared `now() - (stamp || 0)` with one day. With no stamp that
  reads as "reported at time zero", which a real clock survives and an injected test clock does not. The
  simulation failed on its first assertion; the snippet in 5.4 uses an explicit `undefined` check.
- The first draft of the ad-script guard used a flag in `history.state`. A flag stays on the history
  entry, so coming back to it later with the Back button from a page that had loaded ads would have
  skipped the reload. It is a time stamp now.

### Not changed, and why

- The thread key (the pair's room code), the store layout, the friends-row fields, the handle patterns,
  the reserved-nickname rule, the share sheet's behaviour and the Wall card route are sound as designed.
- "Removing a friend deletes the conversation at once" stays (owner decision; Q2).
- Messages stay on by default (owner decision; Q9).
- The live `room_profile` refresh stays: it makes a block or an untick take effect for people already
  inside a studio.
