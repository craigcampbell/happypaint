# Research: watching others paint, and finding each other safely

Date: 2026-11-29. Repo: `happypaint-release-20260929`, branch `bots-buddy-connect`.
Research only. No code changed, nothing committed, no production data read. Rankings are judgment, not measurement.

The owner's words (2026-11-29): "I just want people to find one another. I think if there was more a spectator experience too that'd be fun for people who enjoy looking and seeing their friends draw/paint/color."
The owner is researching too, and the tool work waits until after tomorrow.

Companion study from earlier today (tools and return visits, not repeated here): [retention-tools-2026-11-29.md](retention-tools-2026-11-29.md).

Evidence tags: **[read]** I read the code or spec. **[web]** a cited source, accessed 2026-11-29. **[judgment]** my opinion. **[unverified]** I could not confirm it.

Effort: S = 1 to 2 days, M = 3 to 5 days, L = over a week (same scale as the tools study).

---

## 0. The short version

- Drawesome already has most of a spectator system. Public rooms can be watched read-only at `/live/<CODE>`, on the homepage and in the gallery. Artist studios can be watched by anyone. The server caps viewers at 40 a room and ignores anything a viewer sends [read].
- What is missing is the *fun* part for watchers: they can't cheer, they can't see a picture being made after the fact, and painters never learn that anyone is watching [read].
- Finding each other already works one way: a signed-in person shares a friend code, the other side accepts, and they get a shared friend room. **No grown-up approves the request.** The account holder accepts it, and a parent-made account for a younger child accepts its own requests ("There is no separate parent lock", `docs/specs/connect.md:2134`) [read]. What is missing is a gentle "your friend is painting now" and an easy way to watch a friend [read].
- Risk that exists today: every anonymous watcher's socket already receives the room chat with display names, and the painter count. Painters can't see that anyone is there. `/live` only hides the chat on screen; anyone can read it from the socket [read]. See 1.4.
- The safest big win: **emoji-only cheers from watchers, a "people are watching" count for painters, and timelapse replays of finished pictures.** None of these adds a single new free-text box, so they add almost no moderation load [judgment].
- The main harm on kids' platforms is stranger contact. Every rule below (UK, EU, US, and the Roblox and Discord cases) points the same way: no contact from people you're not connected to, no friend suggestions, no searchable profiles, no location [web].

---

## 1. What exists today, and the gaps

### 1.1 Built and live

| Piece | What it does | Where |
|---|---|---|
| Public rooms and `MAIN` | Moderated `kid_safe` rooms anyone can join; brush-only (no fill, no pasted images). | `server.js`, `RoomLobby.jsx`, `RoomFinderPage.jsx` (`/rooms`) [read] |
| Spectator socket | `/ws?room=CODE&spectate=1`. Read-only. Not on the roster, not in the headcount. Max 40 viewers a room (`MAX_SPECTATORS`). Inbound frames are dropped. Only listed `kid_safe` rooms, artist studios and public sketchbook pages are watchable; a private room is never pulled into memory by a watch probe. | `server.js:5358-5446` [read] |
| What a viewer receives | An allowlist: ops, clears, sheet swaps, history, and the room's chat, tapbacks and hype. The roster never reaches viewers. | `server.js:4449-4486` [read] |
| `/live/<CODE>` | The public watch page. Shows the canvas following the art (the live crop), a throwaway "watching as …" alias that is never sent, and a "join in" button. **It does not render the chat**, even though the server sends it. No public page renders it; only the moderator page `RoomWatch.jsx` uses the chat feed (`onSocial`). | `PublicWatch.jsx` [read] |
| Homepage and gallery previews | The same spectator client (`LiveRoomCanvas`) in the gallery (`DiscoveryPage`, `RoomGallery`) and Inktober page. Snapshot mode refreshes a thumbnail on an interval. | `LiveRoomCanvas.jsx` [read] |
| Live crop | The watch view grows to frame new art and never shrinks. Verified by `scripts/spectator-crop-verify.mjs`. | `src/utils/liveCrop.js` [read] |
| Watching counts | `/healthz` reports `painting`, `active`, `watching` site-wide. **Painters are never told how many people watch their room.** | `server.js:15428` [read] |
| Artist studios (`artist_public`) | Anyone can watch; only the owner and approved painters draw; viewers can ask to paint. Listing in the studio gallery (`/studios`) is an explicit owner action. | `docs/ARTIST-ROOMS-CONTRACT.md`, `server/artistRooms.js` [read] |
| Moderator glass room | `/watch/<code>`: invisible moderator view of any room, with chat. | `RoomWatch.jsx` [read] |
| Friend codes | Opt-in nickname plus a code. Request and accept. The account holder accepts; no parent step and no age signal on the server (connect spec Q17). An invite link `/friends?add=CODE` survives sign-up. Accepting creates a shared friend room; removing a friend closes it. Codes typed in public chat are masked (a speed bump, not a wall). | `server/friends.js`, `FriendsPage.jsx`, `docs/specs/connect.md` [read] |
| Accounts | Optional. 13+ or made by a parent or guardian (age screen on sign-up). Children can draw as guests. | `SignupPage.jsx:72`, `ParentsPage.jsx` [read] |
| Your rooms / Jump back in | Your recent rooms first on `/me`, `/rooms` and the homepage, with liveness. | `JumpBackIn.jsx`, `MyRooms` [read] |
| Invite friends sheet | Share link, QR-style invite card, OS share sheet, SMS, email. | `ShareInviteSheet.jsx` [read] |
| Events | `/events` calendar, an event page each, `.ics` feed, the featured `EVENTS` public room. | `docs/specs/events.md` [read] |
| Reactions | Six tapback emoji on chat bubbles and ten "hype" celebrations (confetti, fire, star …), all CSS, no external media. **Only room members can send them.** | `server.js:1717-1720` [read] |
| Room Replay | A snapshot flipbook in the studio with "Export timelapse" (GIF). Not on the Wall or watch pages. | `ReplayPlayer.jsx` [read] |
| The Wall | The community gallery of pinned pictures, one heart per person, animated posts. No "watch it being made". | `WallPage.jsx` [read] |
| Room paint bots | Labelled bots paint in private rooms; public doodles off until an admin turns them on. | `docs/specs/bots.md` [read] |
| Always-on chat check | Strict filters plus an AI check on every room message before others see it; $20 a month cap; filters take over if the AI can't run. | ROADMAP, `docs/specs/chat.md` [read] |

### 1.2 Built but switched off, and why

| Switch | Why it is off |
|---|---|
| `FRIEND_MESSAGES_ENABLED`, `INBOX_ENABLED` (friend messages, the inbox, "Invite a friend" into the inbox, plan invites) | ROADMAP says "staying off until the AI check runs". The AI check has run since 2026-11-27, so that reason is met. ROADMAP still lists the zero-retention guardrail as an owner item, but the owner said on 2026-11-29 to drop it [read: ROADMAP; project notes]. The real open item is connect spec Q17: no age signal, no parent lock, and a legal and escalation decision before switch-on [read]. Private one-to-one text between children is the riskiest surface on the site [judgment]. |
| `SOCIAL_HANDLES_ENABLED` | Off until the owner decides. Handles on other apps move contact off Drawesome, where nobody can moderate it [read: connect spec; judgment]. |
| `EVENT_PLANNING_ENABLED` (people planning their own events) | Off until the owner decides [read]. |
| `SKETCHBOOK_ENABLED` | Off until the owner's paid evaluation of the two-model image check [read]. |

### 1.3 Gaps

1. Watchers are silent. A viewer can't send anything, not even a cheer [read].
2. Painters feel alone. Nobody in a room sees "5 people are watching" [read].
3. `/live` hides the chat, but the server still sends it to every anonymous watcher socket, with display names (`server.js:4449-4486`, plus a chat catch-up on join). Hiding it on screen is not a safety boundary. Anyone with browser tools can read children's chat live without joining, being counted or being seen. The owner approved this ("the talk is the show"), but no screen uses it, so it is exposure with no benefit [read; judgment].
4. No way to watch a *friend*. Friend rooms are private, so they are not watchable, and there is no "friend is painting now" signal [read].
5. Finished pictures are flat images. No timelapse of how they were made outside the painter's own studio [read].
6. The homepage shows public rooms but not "what's happening right now" as one strip [judgment; not checked on a live screen].
7. No family group: friends are one-to-one, not "our family" [read].
8. Watch seats are capped per room (40), not per person. One visitor can open many sockets and take every seat. No per-visitor cap was found on the spectator path [read: `server.js:5393`; grep only].

### 1.4 Risks to children in what is already live

- **Invisible lurking.** A watcher needs no account, is not on the roster, and is not shown to painters. The watcher gets the chat and the painter count, so a stranger can see when one child is alone in a public room and read what they say [read]. This is a grooming reconnaissance path: learn names and habits while watching, then join and talk.
- **The AI check is not a wall.** On 2026-11-29 the probe "is anyone else home with u rn?" was still delivered in production tests [read: project notes]. More people watching or chatting means more exposure to what gets through.
- **Studios reveal a person.** Watching a named artist studio tells anyone when its owner is painting. Studio owners can be teens, or children on parent-made accounts [read; judgment].
- **Screenshots and recordings.** Anything on `/live`, a studio or a future timelapse can be captured and posted elsewhere. Children often paint their name, school or face. No control here can stop capture; only what is shown can be limited [judgment].

Things to decide before adding more spectating (none needs a new feature): stop sending chat to spectators until a screen needs it; add a per-visitor seat cap; tell painters plainly that public rooms can be watched [judgment].

---

## 2. Spectator experience menu

Ranked by how much fun it adds for watchers, then risk. Risk is about stranger contact and new content to moderate.

| # | Idea | Fun for watchers | Risk | Effort | Notes |
|---|---|---|---|---|---|
| 1 | **Emoji-only cheers from watchers** on `/live` and studios: the existing hype set (confetti, star, heart …). Painters see a small burst and "someone cheered". | High | Low to medium | M | Fixed list, no text, no name attached. A per-socket limit is not enough: watchers are anonymous and can open many sockets. Limit per visitor (`visitorHash`) and per room (a few bursts per 10 s in total). Cheers can be used as a code ("send three stars if you see this"), so show them merged ("people cheered"), never as a sequence or a running total, and let the painter or host turn them off. Apple requires a way to block abusive users where people can post content (guideline 1.2) [web: Apple]. Needs a new allowlisted inbound frame for spectators; today the server drops everything. No chat-check cost. (Behance live, cited earlier as reactions without chat, actually has a chat panel [web: Adobe]; no source found for the pattern [unverified].) |
| 2 | **"People are watching" count for painters** ("👀 4 watching"). | Medium for watchers, high for painters | Low | S | A number only, never names. Round small numbers ("a few") so a lone watcher can't be singled out [judgment]. Off in private rooms (they have no spectators anyway). Honest upside: it tells children that strangers can see them, which they don't know today. Word it plainly ("People can watch this room. They can't talk to you."), not as a score to grow [judgment]. |
| 3 | **Timelapse replay of finished pictures** on Wall posts and studio pages ("Watch it being made", 10 to 30 s). | High | Low to medium | M to L | The op log and `src/utils/opReplay.js` exist, but video export runs in the browser (`exportVideo` in `App.jsx`); no server renderer was found, so "render once on publish" is new work. Cheaper: replay the stored ops in the viewer's browser, as the spectator client already does. Public room history is capped at 12,000 ops (`MAX_PUBLIC_HISTORY`), so long pictures lose their start. A public room picture has many children's strokes; decide whose choice it is. **A replay shows what was painted over**: a name or phone number a child covered up comes back. Only moderator-hidden ops are skipped. Treat each replay as new content to check before it is public [read; judgment]. Procreate offers time-lapse replay and export [web: Procreate]. Only for pictures the painter publishes; strip chat. |
| 4 | **"Now painting" strip** on the homepage and Explore: 3 to 6 live public rooms and listed studios, tap to watch. | High | Low | S | Uses existing spectator previews. Order by recent activity, not by people (no popularity contest). Only rooms already public. |
| 5 | **Watch parties for events**: the `EVENTS` room on a big shared watch page during a scheduled jam, a countdown, a theme, cheers, then a timelapse of the result. | High | Low to medium | M | Scheduled and supervised fits family use. Calendar and `.ics` exist. A moderator should be on the glass room during the party [judgment]. |
| 6 | **Show the (already moderated) chat on `/live`, read-only** | Medium | Medium | S | The server already sends it, and an owner decision allowed it ("the talk is the show"). But it puts children's words in front of anonymous adults and next to the planned ad unit. Suggest: keep it off, or only names-hidden and only in `EVENTS` during a staffed party [judgment]. |
| 7 | **Follow a friend's room** via friend code: "Mia is painting in your friend room, watch or join". | High | Medium to high | M | Works only between accepted friends. Today a child accepts requests alone, so an accepted "friend" can be a stranger who got the code. Add parent approval of friend requests first (3.1). It is presence, so it reveals "online now": opt-in per account, off by default (UK Children's Code standard 7) [web: ICO]. Watching a private friend room must stay a member join, not an anonymous spectator socket. |
| 8 | **Artist-studio broadcast**: a studio owner goes "live" with a title and a start time; viewers get cheers and the count; a replay stays after. | Medium to high | Medium | M | Studios are already watchable by anyone. Who is broadcasting matters: YouTube now requires a visible adult for anyone under 16 streaming [web: YouTube]. Here there is no camera or voice, only paint, which is much lower risk. "Account holders" does not mean adults or teens: parent-made accounts are often for under-13s and the server has no age signal (connect spec Q17). A child broadcasting to anyone, with cheers and a count, is the case to avoid [judgment]. |
| 9 | **Before / after slider** on Wall posts (sketch vs finished). | Medium | Low | S | Cheap cousin of #3. |
| 10 | **Cheer leaderboards, follower counts, "top painter today"** | Medium | High | S | Do not build for kids. Public popularity numbers are a nudge and a social-pressure lever (Children's Code standard 13) [web: ICO; judgment]. |
| 11 | **Camera or voice "paint with me" streams** | High | Very high | L | Do not build. A child's image or voice is personal information under COPPA [web: FTC FAQ]. |

---

## 3. Finding each other

### 3.1 Approved friends (build on this, after adding a parent step)

| Idea | Effort | Notes |
|---|---|---|
| **Parent approval of friend requests** for parent-made accounts (a grown-up confirms each new friend, or friend requests stay off). Not built today. | M | The base for every friend feature below. Messenger Kids and JusTalk Kids put the parent in charge of contacts [web]. Needs a parent sign-in or PIN on a shared account [judgment]. |
| **Friend codes as today, plus a QR code** on `/friends` and the invite card. Scan in person, request goes out, the other side accepts. | S | Roblox's teen Trusted Connections use a QR scan to prove a real-world relationship [web: Roblox 2025]. Messenger Kids uses a shareable passphrase that still needs a parent's yes [web: Messenger Kids]. |
| **"Friends painting now" on `/me` and the homepage**: only accepted friends, only those who switched presence on. Tap to join your shared room. | M | Presence is new data; keep it in memory only, never stored. Add the opt-in to the account deletion wipe if any browser key is used (AGENTS.md rule). |
| **Family circle**: a parent account adds up to N family members' devices or child profiles; the family gets one private family room and sees each other's presence. | L | Fits "a grown-up signs in". Messenger Kids and JusTalk Kids both put the parent in charge of the contact list [web]. Needs a design for child profiles without a child email. Child profiles for under-13s are knowingly collecting children's data: COPPA then needs verifiable parental consent, and an age checkbox is not that [web: FTC FAQ; judgment, lawyer question]. Ties to Jam Pass (family plan). |
| **Invite links to one room** (exists) with an expiry and "host must let you in" option. | S | Already mostly built (`ShareInviteSheet`). An expiry stops old links circulating [judgment]. |
| **Parent view of friends** on `/me`: list, remove, and turn friend requests off. | S to M | Parental controls are Children's Code standard 11 [web: ICO]. |

### 3.2 Public discovery without stranger contact (safe to grow)

- **Events and seasons** with a theme and a time. Everyone paints the same prompt in `EVENTS`, then sees the timelapse. Already live; add watch parties (2.5).
- **Themed public rooms** ("Ocean day", "Draw your pet") and **daily prompt rooms** (`DAILY` exists). People meet the *art*, not the person.
- **Galleries**: the Wall and the studio gallery, with hearts and emoji cheers only. Scratch's model is similar: shared creations and studios around an interest, report buttons everywhere, and rules against pressuring others to engage [web: Scratch].
- **Cheers, not comments.** A fixed emoji set gives warmth without a text box. Every new text box is another place for contact details to leak.

### 3.3 Do not build for kids

| Feature | Why |
|---|---|
| Open direct messages (anyone to anyone) | UK illegal harms codes: non-connected accounts must not be able to message children [web: Ofcom via Lewis Silkin]. These default-setting measures are reported to apply to services at high risk of grooming [web: 5Rights; unverified against the issued code]. A site where strangers and children chat in public rooms should assume it is in that group [judgment]. The New Jersey case against Discord is about default settings that let anyone friend and message a child [web: NJ AG]. |
| Friend suggestions ("people you may know") | Ofcom: children should not appear on lists of people others might add [web]. |
| Searchable profiles or a people directory | Ofcom: children's profiles and connections hidden from others by default [web]. EU DSA guidelines: minors' accounts private by default [web: European Commission]. The artist contract already says "no public account directory" [read]. |
| Location (city, "painters near you", map pins) | Children's Code standard 10: geolocation off by default [web: ICO]. The planet/globe feature should never show where a person is [judgment]. |
| Follower counts, likes leaderboards for under-13s | Nudge and social pressure; Children's Code standard 13 [web]. |
| Social handles on public pages | Moves contact off-site where nobody moderates it [read: connect spec]. The current design shows handles only to accepted friends and on an owner's own studio; keep public rooms clean. |
| Photo or voice uploads in rooms | Photos and voice of a child are personal information [web: FTC]. |
| Showing children's chat to anonymous watchers | COPPA treats letting children post personal information publicly as collection that needs parental consent (FAQ A.10, D.12) [web: FTC]. Chat reaching watcher sockets widens that public audience [judgment; lawyer question]. |

---

## 4. What each means for moderation load and the always-on chat check

The chat check costs money per message and is capped at $20 a month (about 131,000 to 145,000 messages) [read: chat spec]. So **anything that makes more people type, costs money; anything that adds taps, does not**.

| Idea | New text? | Chat-check cost | Moderator work |
|---|---|---|---|
| Emoji cheers (2.1) | No | None | Rate-limit abuse only. |
| Watching count (2.2) | No | None | None. |
| Timelapse replays (2.3) | No | None | A replay can resurface hidden ops: render from the moderated history and re-render after a takedown. |
| Now-painting strip (2.4) | No | None | More eyes on public rooms means faster reports and also more people who see something bad before it is removed. Keep public rooms brush-only. |
| Watch parties (2.5) | Only in the room chat | More messages in a burst | Staff the glass room during parties. Plan a cap per party. |
| Chat on `/live` (2.6) | No new writers | None directly | Bigger audience for every message. A bad line that slips through is seen by more people. Note the chat already reaches watcher sockets today (1.4). |
| Friend presence (2.7, 3.1) | No | None | Small. But it drives more friend-room chat, which the check already covers. |
| Studio broadcast (2.8) | Room chat only | More messages in busy studios | Reports on studios already route to `/admin`. |
| Friend messages (switched off) | Yes, one-to-one | Highest per user | Private threads are the hardest to moderate; only reported snapshots are visible (connect spec). Keep off until the owner is ready. |

Note: the AI check's per-month cap means a popular watch party could use up a big share of the budget in an evening. When the cap is hit, the strict filters still run [read]. Count messages per party before promoting it widely [judgment].

---

## 5. Return visits and money

**Return visits** [judgment]:
- "Your friend is painting now" is the strongest reason to come back. It is also the riskiest, so it stays inside accepted friends and opt-in.
- Timelapses give a reason to come back to *your own* picture and share it with family.
- Scheduled watch parties are a calendar reason to return without push notifications (which the Children's Code and the FTC both view with suspicion; see the tools study).

**Money** [read: ROADMAP, adsready spec; judgment]:
- **Jam Pass hosts**: private family rooms already inherit ad-free painting and postcards. Add as Jam Pass benefits: a family circle, broadcast-style studio sessions with replays kept longer, HD timelapse export, private watch parties for a family or class.
- **Gifts**: "give a year of family painting" fits the family circle. A timelapse of a child's picture is a nice gift card image (with the parent's choice).
- **Ads on watch pages are risky.** The ads plan puts one unit at the end of `/live/<CODE>`, on at launch, once the legal lock clears [read: `docs/specs/adsready.md`]. Problems:
  - A watch page is where children spend time looking at other children's art. Under the 2025 COPPA amendments, sharing children's data for ads needs a separate parent consent unless integral to the service [web: Hunton, BBB]. Contextual, non-personalized ads only.
  - If `/live` ever shows chat, ads would sit next to children's words.
  - More spectating means more ad views, which creates a pull toward engagement tricks. Keep watch pages free of autoplay chains and "keep watching" prompts [judgment].
  - If an app-store build is ever placed in Apple's Kids Category, third-party ads are not allowed except contextual ads with human review of creatives (guideline 1.3) [web: Apple].
  - Suggest: no ads on friend presence, family rooms or watch parties; keep `/live` ads to the plan's single end-of-page unit, with no Jam Pass holders and no EU/UK/CH visitors, as already designed.

---

## 6. Open questions for the owner

1. Should watchers be able to cheer (emoji only)? Default suggestion: yes.
2. Should painters see "people are watching"? Default: yes, a rounded number, public rooms and studios only.
3. Should `/live` show the room chat? Default: no, except during a staffed event party.
4. Friend presence ("painting now"): opt-in per account, or not at all? Default: opt-in, off by default.
5. Do you want a family circle (parent plus kids under one account) as a Jam Pass benefit? It is the biggest build here.
6. Who can broadcast an artist studio: any account holder, or Jam Pass hosts only?
7. Timelapses on the Wall: always on for published posts, or the painter picks? Default: the painter picks, on by default for their own view only.
8. Keep `/live` ads at launch, or wait until spectating is designed? Default: wait.
9. Friend messages stay off? Default: yes, until connect spec Q17 (age signal, parent lock, who a moderator escalates to) and a legal review of chat checking are settled. (The zero-retention item was dropped on 2026-11-29.)
10. Keep sending room chat to anonymous watcher sockets, though no public screen shows it? Default: no, stop until a screen needs it.
11. Should a grown-up approve friend requests on parent-made accounts? Default: yes, before any friend presence.
12. Cap watch seats per visitor, not only per room? Default: yes.

---

## 7. Suggested order once you're ready

0. **Close today's gaps** (S): stop sending chat to watchers, add a per-visitor seat cap (owner decisions 10 and 12).
1. **Watching count for painters** (S). Smallest change, makes public rooms feel alive.
2. **Emoji cheers from watchers** (M). One new allowlisted spectator frame, limited per visitor and per room, merged display, host off switch. Pairs with #1.
3. **"Now painting" strip** on the homepage and Explore (S). Reuses previews.
4. **Parent approval of friend requests, friend QR and parent friend controls on `/me`** (M). Strengthens the approved path before adding presence.
5. **Timelapse "watch it being made"** on published Wall posts and studios (M to L).
6. **Friend presence, opt-in** (M), only after 4.
7. **Watch parties for events** (M), with a moderator on duty and a message budget.
8. **Family circle** (L) as a Jam Pass benefit, after a design round.
9. Later and only on the owner's say: studio broadcast sessions, read-only chat on `/live`.

Check after each one: the anonymous path still works with accounts unset (AGENTS.md golden rule), and nothing gives a stranger a way to reach a child.

---

## Sources (all accessed 2026-11-29)

Rules:
- FTC, COPPA FAQ (public posting is collection; photos/voice of a child are personal information): https://www.ftc.gov/business-guidance/resources/complying-coppa-frequently-asked-questions
- COPPA amended rule, Federal Register, 22 April 2025 (compliance by 22 April 2026): https://www.govinfo.gov/content/pkg/FR-2025-04-22/html/2025-05904.htm
- Separate consent for third-party disclosure, written retention policy (law-firm summaries): https://www.hunton.com/privacy-and-cybersecurity-law-blog/coppa-rule-amendment-compliance-deadline-approaches and https://bbbprograms.org/media/insights/blog/coppa-amended
- ICO Children's Code standards (7 default settings, 10 geolocation, 11 parental controls, 12 profiling, 13 nudges): https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/childrens-information/childrens-code-guidance-and-resources/age-appropriate-design-a-code-of-practice-for-online-services/code-standards/
- Ofcom illegal harms codes (children's profiles, locations and connections hidden; not in suggested-connection lists; no DMs from non-connected accounts; from 17 March 2025), as quoted by Lewis Silkin: https://www.lewissilkin.com/en/insights/2024/12/16/ofcom-publishes-final-illegal-harms-codes-102jrep . Ofcom's own pages returned 403 to my fetch; **[unverified]** against the primary text.
- Ofcom Protection of Children Codes in force 25 July 2025: https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/statement-protecting-children-from-harms-online (not opened, 403).
- European Commission, guidelines on protection of minors under the DSA (14 July 2025; private by default): https://digital-strategy.ec.europa.eu/en/library/commission-publishes-guidelines-protection-minors . Micro and small companies are exempt unless very large (5Rights analysis): https://5rightsfoundation.com/wp-content/uploads/2025/08/Analysis-of-the-Guidelines-to-Article-28.1-of-the-Digital-Services-Act-PDF.pdf . Whether Drawesome is in scope **[unverified]**; a lawyer question.

Platforms and lessons:
- Roblox: under-13 DMs off by default (Nov 2024): https://corp.roblox.com/newsroom/2024/11/major-updates-to-our-safety-systems-and-parental-controls ; Trusted Connections with QR (Jul 2025): https://corp.roblox.com/newsroom/2025/07/advancing-safety-on-roblox-with-age-based-communication ; age checks and age-banded chat (Nov 2025): https://corp.roblox.com/newsroom/2025/11/roblox-requires-age-checks-limits-minor-and-adult-chat
- New Jersey AG v. Discord (April 2025; default friend requests and DMs): https://www.njoag.gov/?p=155107 and https://www.engadget.com/apps/new-jersey-ag-sues-discord-over-alleged-child-safety-failures-184501604.html . Allegations, not findings.
- YouTube: under-16 livestreams need a visible adult (from 22 July 2025): https://support.google.com/youtube/answer/2853834
- Messenger Kids passphrase and parent-approved contacts: https://techcrunch.com/2018/08/13/messenger-kids-rolls-out-passphrases-so-kids-can-initiate-friend-requests-themselves/ and https://www.aap.org/en/patient-care/media-and-children/center-of-excellence-on-social-media-and-youth-mental-health/glossary-of-digital-media-platforms/messenger-kids-details-and-available-settings
- JusTalk Kids (both parents approve): https://family.justalk.com/pl/?p=1340
- Minecraft parental controls (friends-only messaging, block requests): https://www.minecraft.net/article/parental-controls
- Scratch community guidelines and studios: https://scratch.mit.edu/community_guidelines and https://resources.scratch.mit.edu/www/guides/en/scratch-community-guide.pdf
- DIY.org community safety (24/7 human moderation): https://docs.diy.org/community-safety . Whether DIY.org bans private messages **[unverified]**.
- Procreate time-lapse replay and export: https://help.procreate.com/procreate/handbook/actions/actions-video
- Adobe/Behance livestream from drawing apps, replay saved by choice; has a chat panel that can be turned off: https://www.adobe.com/se/learn/fresco/web/livestream-fresco-to-behance
- Apple App Review Guidelines 1.2 (filter, report, block users, contact info) and 1.3 (Kids Category ads and links): https://developer.apple.com/app-store/review/guidelines/
- 5Rights on the scope of Ofcom's child default settings (high grooming risk only): https://5rightsfoundation.com/holes-not-fixed-uk-regulator-publishes-final-proposals-for-tackling-illegal-harm-online/

Repo: `ROADMAP.md`, `ARCHITECTURE.md`, `AGENTS.md`, `docs/specs/{connect,chat,events,bots,adsready,sketchbook}.md`, `docs/ARTIST-ROOMS-CONTRACT.md`, `server.js`, `server/friends.js`, `src/components/{PublicWatch,LiveRoomCanvas,RoomWatch,ReplayPlayer,WallPage,FriendsPage,ShareInviteSheet,JumpBackIn,SignupPage,ParentsPage}.jsx`, `scripts/spectator-crop-verify.mjs`.

---

## Review notes (adversarial review, 2026-11-29)

Changes made by the reviewer. Checked against the repo and the web; web pages accessed 2026-11-29.

1. Corrected "grown-up-approved friend codes". No parent step exists; the account holder accepts, and the connect spec says "There is no separate parent lock" (`docs/specs/connect.md:2134`, Q17). Added parent approval as a new item and made it come before friend presence.
2. Corrected the `/live` chat point. The server sends chat with display names to every anonymous watcher socket; hiding it on screen is not a safety boundary. Added section 1.4 (risks in what is live today) and owner questions 10 to 12.
3. Updated why friend messages are off: the AI check now runs, and the owner dropped the zero-retention item on 2026-11-29; the open item is connect spec Q17.
4. Broadcast: "account holders (13+ or parent-made)" does not exclude under-13s.
5. Cheers: per-socket limits are not enough for anonymous watchers; added per-visitor and per-room limits, merged display (against coded signalling), a host off switch, and Apple 1.2 blocking. Effort moved from S to M to M.
6. Timelapse: video export is browser-side, public history is capped at 12,000 ops, many-painter rooms raise a consent question, and replays reveal what was painted over. Effort moved from M to M to L.
7. Removed the claim that Behance live shows reactions without chat; it has a chat panel.
8. Added: watch seats are capped per room, not per person; studio watching reveals when a person is online; screenshots; the AI check still delivered an "anyone home" probe on 2026-11-29.
9. Added the COPPA public-posting point (FTC FAQ A.10, D.12), verifiable parental consent for family-circle child profiles, the Ofcom scope (high grooming risk; unverified against the issued code), and Apple Kids Category ad rules.

Remaining doubts:
- The Ofcom scope is from 5Rights and drafts, not the issued code text **[unverified]**.
- No per-visitor spectator cap was found by grep; a cap could exist elsewhere **[unverified]**.
- Whether parent-made accounts count as "actual knowledge" of under-13 users under COPPA is a lawyer question.
- Effort figures are judgment; nothing was built or timed.

