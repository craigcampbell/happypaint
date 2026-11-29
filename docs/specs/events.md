# Spec: the events calendar (Drawesome's public days and people's own planned events)

Feature key: `events`. Repository `/home/craig/Projects/happypaint-release-20260929`, HEAD `06b3cfe` on branch
`bots-buddy-connect` (the same commit as `main`, which is what production runs). `server.js` is 13,266 lines and
`src/App.jsx` 14,405 lines at HEAD; every `path:line` below was opened at HEAD unless it names a worktree. The
subsystem maps under `scratchpad/maps/` were used as a guide only; their line numbers have drifted and none is quoted
here without re-checking.

Work in progress this feature must not collide with, and builds on where noted:

Reviewed 2026-11-26 by an independent critic (see "Review log" at the end; the pre-review text is kept as
`scratchpad/design-scratch/events/review/events.before-review.md`). `bots-buddy-connect` has since moved to `2e30136`,
which changes only docs and `src/components/discovery.css` against `06b3cfe`, so every `server.js` and `src/App.jsx`
line below still holds.

- `wip/bugs` (worktree `scratchpad/wt/bugs`, now `437487f`, one commit after `b3a0c96`): moves the account-deletion wipe lists to
  `src/utils/wipeLists.js` with a test that fails on any unlisted browser store (`test/account-wipe-lists.test.mjs`),
  adds the `fill` op kind, and touches `server.js` and `src/App.jsx` in many places (hunk list in 11, "Merge
  planning"). This feature adds **no** browser store, so it needs nothing from that test except that it keeps passing.
- `wip/gate` (worktree `scratchpad/wt/gate`, `4a0b6d7`): grows `server/messageGate.js` from 153 to about 1,000 lines.
  `gateMessage(input, { maskMessage })` keeps the same signature and result shape on both branches
  (`server/messageGate.js:122` at HEAD, `scratchpad/wt/gate/server/messageGate.js:949`). The event text check in this
  spec calls that function and so gets the stronger gate automatically when `wip/gate` merges.

Evidence tags:

- **[read]** the cited lines were opened at HEAD (or in the named worktree).
- **[ran]** executed in `scratchpad/design-scratch/events/` with Node 22.17 (results in Appendix A). Nothing in the
  repository or in production was changed, and no paid API was called.
- **[design]** new behaviour this spec introduces.

---

## 1. Goal

The owner asked for "a calendar of events to let people plan an event of their own or participate in public events",
with holidays (New Year's, MLK Day and others) and Drawesome's own "pop culture" events around films (Avengers:
Doomsday) and great books, so that "people who are fans of another thing [can] come to Drawesome to draw pictures
about it".

### What ships

1. **A public calendar at `/events`** (the existing URL, `src/Router.jsx:186-187` [read]), phone first, with a
   "Happening now" poster block, a List view (default) and a Month view, followed by the existing "anytime"
   invitations (`EventInvitations`, `src/components/DiscoveryPage.jsx:26-35` [read]). Every day on it is Drawesome's
   own: holidays, faith festivals, world days, season changes, fan weeks and Drawesome days.
2. **A page per public event at `/events/<id>`** (for example `/events/valentines-day`), one evergreen URL per
   yearly event: what the day is, the drawing idea, "Draw my own" (private, no account), "Join the room" where the
   event has a shared room, "Add to calendar" (`.ics`), and the drawings people shared to it.
3. **A year of seeded events computed correctly**: fixed dates, nth-weekday rules (MLK Day is the third Monday of
   January), Western Easter by computus, and dated tables for lunisolar festivals (Lunar New Year, Eid, Hanukkah,
   Passover, Diwali, Holi) and the equinoxes and solstices, every table cross-checked [ran].
4. **A themed public room for the day**: a new always-open featured room `EVENTS` ("Event Jam") whose prompt follows
   the calendar, and a calendar override of the prompt in a short list of existing plain featured rooms (Halloween in
   `SPOOKY`, World Oceans Day in `OCEAN`, International Cat Day in `PETS` and so on).
5. **Sharing to an event**: a drawing from "Draw my own" or from the event's room can be published to the Fridge Wall
   with the event's label, exactly like today's community invitations, and appears on the event page.
6. **An owner-editable schedule** at `/admin/events` behind the existing admin login and 2FA: publish or hide any
   seeded event, edit its words, room and dates, add fan weeks and Drawesome days, and switch faith festivals off as a
   group. Fan weeks are seeded as unpublished drafts that the owner verifies.
7. **People planning their own event** for one of their rooms (a private room they own or co-host, or their artist
   studio): title, theme, date, time and time zone, length. The plan gets an unguessable link `/plan/<id>` that shows
   the time in each viewer's own time zone, offers an `.ics` reminder, and lets signed-in invitees save it. It shows on
   the planner's and the invitees' calendars on `/events`. Plans are never listed publicly. Planning is off unless
   `EVENT_PLANNING_ENABLED=true` (the Connect convention), so steps 1 to 8 can ship as a calendar-only release.
8. **Reminders**: an `.ics` file with a 15-minute alarm for any plan or public event, and a subscribable feed of all
   public events (`webcal://drawesome.art/api/calendar/feed.ics`). No push and no email.

### Non-goals (v1)

- Anyone but Drawesome listing an event publicly, searching plans, or browsing other people's plans.
- RSVP lists, attendee names, attendee counts, comments or any message between invitees.
- Push notifications, emails or SMS reminders.
- Associating artist studios with calendar events (studios keep associating with community invitations only,
  `server/artistRooms.js:42-55` [read]); a follow-up.
- Sensitive (tribute) calendar events. Tributes stay hand-written community invitations in
  `src/data/communityEvents.js` with their own register (DESIGN-DIRECTION.md section 5 [read]).
- Changing the Daily Challenge, the Inktober machinery, the weekly "event nights" behind `GET /api/events`
  (`server.js:9884-9915` [read]) or the homepage (owned by the homepage feature).
- Any AI call. Event text is checked by the local gates only (decision D10).
- Any real-money element. Planning is free for every account.

### Rejected alternatives (one sentence each)

- *Adding calendar events to `COMMUNITY_EVENTS`*: fourteen synchronous call sites assume a short static list
  (`grep getCommunityEvent`, listed in Appendix B), including the sign-in return allowlist and the sensitive-post rules.
- *Computing festival dates with ICU at runtime*: Node 22's ICU 77 puts Lunar New Year 2027 on February 7 and 2030 on
  February 2; both are a day off [ran], and the production image's ICU is a different build.
- *A new public room per event*: lobby churn, a new exception in the idle sweep and the 3-day cycle, and about fifty
  room files a year.
- *Wiping the event room when the event changes*: back-to-back days (New Year's Eve, New Year's Day) and a holiday
  inside a fan week would wipe twice in a day; the ordinary 3-day public cycle already bounds the mural.
- *Letting people list events publicly*: user text on a public children's surface, behind a gate that let 17 of 40
  (architect's corpus) and 27 of 39 (reviewer's corpus) realistic risky titles through [ran].
- *A browser list of saved plans for guests*: a new store for the wipe lists, for what an `.ics` file already does.
- *Using `/api/events` for the calendar*: it already serves the weekly event nights (`server.js:9894` [read]).
- *One JSON file for all plans*: one atomic write of a 5,000-plan file blocks the event loop for about 33 ms [ran].
- *Reusing the AI review rules for event text*: `REVIEW_RULES` blocks "a recognizable trademarked character"
  (`server/openRouter.js:14` [read]), which every fan event names.
- *Storing a plan as wall-clock time plus zone*: daylight-saving gaps and overlaps would be resolved again on every
  read; the instant is resolved once, by the person, when they choose it.

---

## 2. User stories

Each story names the surfaces it touches; the exact copy is in 5.7 and section 12.

1. *A child on a phone, no account*, taps "Events" in the menu (`src/components/SiteNav.jsx:35` [read]), sees
   "Happening now: Valentine's Day. Draw a kindness card for someone.", taps "Draw my own", draws on a private canvas with the idea
   pinned above it, and shares the finished card "to Valentine's Day". The card appears on `/events/valentines-day`
   and the Fridge Wall. Nothing needed an account.
2. *The same child* taps "Join the room" instead and draws in the public `EVENTS` room ("Event Jam"), whose prompt chip
   says "💌 Valentine's Day: Draw a kindness card for someone."
3. *A Marvel fan, 11*, finds "Superhero Week" on the calendar (published by the owner after checking the release
   date). The page says what the film is and when it opens, says Drawesome is not connected to the film's makers, and
   invites them to invent their own hero. They draw Spider-Man anyway; that is their fan art (7.6).
4. *A parent* plans "Dragon drawing party" for Saturday 4:00 PM in their own private room, theme "Dragons who bake
   cookies", time zone America/Los_Angeles. They copy the link into the family group chat.
5. *Grandma in New York* opens the link signed out: "Saturday, December 12 · 7:00 to 8:00 PM your time (EST)". The
   page does not say where the host lives. She taps "Add to my calendar" and her phone imports the `.ics` with a
   15-minute alarm. At 6:45 her
   phone reminds her; she taps the link, then "Go to the room", signs in (private rooms need an account on this site,
   `server.js:5104-5132` [read]) and joins.
6. *A cousin with an account* taps "Save to my Drawesome calendar"; the party now shows under "My events" and in the
   calendar views on `/events`, marked "Invited · 4:00 PM".
7. *The host* invites two accepted friends from their friends list; the party shows on those friends' `/events`.
   Because that puts the host's words in front of a friend who did not open a link, it counts as a friend message:
   it exists only while friend messages are on (`FRIEND_MESSAGES_ENABLED=true`) and only for friends who have not
   turned messages off (4.11).
8. *A teacher* with an artist studio plans "Class art hour" and shares the link with families; anyone can watch, only
   approved painters draw (`server/artistRooms.js:139-145` [read]). A studio can be watched by anyone and listed on
   `/studios`, so the plan's words stay on the plan page and never replace the studio's room prompt (4.9).
9. *Someone receives a plan link with a rude title* and taps "Report this event"; after a second report it is held
   for review and the page says so; a moderator removes or restores it from `/admin/events`.
10. *The owner* opens `/admin/events`, verifies a film's release date, edits the words of "Superhero Week", sets its
    room to `EVENTS`, publishes it, and checks the live page.
11. *A self-hosted Drawesome with no accounts* shows the full public calendar, event pages, rooms and sharing; the
    "Plan your own" block is absent and `/plan/<id>` says planning is not switched on. The same holds on any site
    where `EVENT_PLANNING_ENABLED` is not `true`.

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Calendar rules and dated tables live in a shared pure module `src/data/eventCalendar.js`; the seed in `src/data/eventCalendarSeed.js`; the owner's edits in `DATA_DIR/.event-calendar.json`. | Server code may import `src/data` (Dockerfile copies it, `Dockerfile:47` [read]); the admin UI validates with the same functions. |
| D2 | Festival dates come from shipped tables, not runtime ICU. A test re-derives them with ICU where ICU is right and pins the two known ICU misses. | ICU 77 is a day off for Lunar New Year 2027 and 2030 [ran]; Eid uses the Umm al-Qura civil calendar, which ICU computes and the table matches [ran]. |
| D3 | Public events are floating, all-day dates ("2027-02-14"), shown as dates with no time. The viewer's own date decides "Happening now". | A holiday starts at local midnight everywhere; no time zone belongs in the data. |
| D4 | A room follows the event whose UTC date range contains now; when none does, an event that is still that date somewhere on Earth (from UTC+14 to UTC−12) keeps the room. | Matches the UTC rollover of `DAILY` and `INKTOBER` (`server/dailyChallenges.js:107-126`, `server/inktober.js:67-95` [read]) and keeps Valentine's in the room through a US evening [ran]. |
| D5 | Calendar events are a separate namespace from community invitations. Wall posts carry `calendarEvent`, never `event`. Series ids may not equal a community id. Inktober appears on the calendar as a link to `/inktober`. | Every existing community-event path keeps its exact behaviour; no call site changes meaning. |
| D6 | One new featured room `EVENTS` ("Event Jam", 📅) plus calendar prompt overrides in eight plain featured rooms. Faith festivals and civic days of remembrance get no shared room by default. No event-triggered wipe. | One lobby card; the rooms that already fit (Halloween in `SPOOKY`) are reused; a themed public chat about a religion or civil rights invites abuse a word list will not catch. |
| D7 | Only Drawesome lists events publicly. A person's plan is reachable only by its link, which the server never lists, indexes or unfurls with user text. | The brief's recommendation; same rule as private `/join` links (`server.js:13059-13061`, `:13079-13083` [read]). |
| D8 | Planning requires a signed-in account (a valid PocketBase token; accounts are 13+ or parent-made, `src/components/SignupPage.jsx:61-78` [read]) that owns or co-hosts the room, and the room must be a private room or an artist studio. Never a public `kid_safe` room. Off unless accounts are configured **and** `EVENT_PLANNING_ENABLED=true` (default false, like `FRIEND_MESSAGES_ENABLED`, `server.js:180` [read]). | Accountability; no scheduled stranger meet-ups in public rooms; the golden rule (account features fail closed); the codebase's convention that account features carrying user text ship off. |
| D9 | A plan stores a UTC instant, the planner's IANA zone and a length. The zone is shown to the planner only; everyone else sees the time in their own zone and never the planner's city (7.8). The browser turns the chosen local time into the instant with `Intl` alone. `.ics` files use UTC. | No library; DST gaps and overlaps resolved once, visibly, by the planner [ran: 175,200 conversions, no mismatch]; a child planner's zone is a location. |
| D10 | Plan text is a title (≤ 48) and a theme (≤ 100), refused unless the message gate delivers it untouched with no flag, plus the AI-prompt contact pattern, friend codes and an invitation-specific "lure" rule (prizes and money, age or gender targeting, "no grown-ups", secrecy, "text me"/"my server", dating and body words). No model review in v1. | Measured on two corpora (79 risky, 80 benign titles): the gate alone lets 46 of 79 (HEAD) or 44 of 79 (`wip/gate`) through; with the lure rule 25 and 21, for 1 or 2 benign refusals [ran]. What still passes is mostly hate, drug, violence and self-harm wording; the residual risk is limited by link-only reach, reports with a hold, and accountable hosts (7.3). |
| D11 | Reminders are `.ics` files (with a 15-minute alarm) and a public subscription feed. | "Reminders if cheap": the person's own calendar app does the reminding; no contact data collected. |
| D12 | No new browser store. The view (list or month) and the month shown live in the URL. Saved plans live on the server for signed-in people only. | Nothing to add to the wipe lists (`wip/bugs` `src/utils/wipeLists.js`). |
| D13 | Plans are stored one file per plan under `DATA_DIR/.plans/`, with one saved-list file per account. Plans are deleted 7 days after they end; account deletion deletes them. A room with an upcoming plan is skipped by the idle sweep until the plan ends. | O(1) writes at any size [ran]; a plan must not outlive its purpose or lose its room. |
| D14 | Wall posts shared to a calendar event follow the existing event retention (`WALL_EVENT_RETENTION_DAYS`, default 120, `server.js:9602` [read]), the publish dialog says so, and the sweep runs daily instead of only at boot (`server.js:9610` [read]). | The Wall holds at most 500 posts and refuses new ones when full (`server.js:9526`, `:10156-10161` [read]); event posts are what retention frees. |
| D15 | Drawesome's event names are generic ("Superhero Week"); a film or book is named only in the description, factually, with its date and a fixed non-affiliation line. No logos, posters, stills, character art or "official". Film weeks ship as drafts, and their pages carry no link to the studio's site: the source the owner checked the date against is an admin-only `verifySource`. Public-domain book days may link to the book's free text. | Trademark and copyright (7.6); a link to a studio's marketing page (trailers, merchandise) reads as a tie-in and sends children off-site. |
| D16 | Published series get crawlable landing pages at `/events/<id>` and sitemap entries; `/events` keeps its URL and Curator header; `DISCOVERY_PATHS` is unchanged. | DESIGN-DIRECTION.md section 7 [read]: add landings, never remove; unknown event URLs still 404. |
| D17 | A Wall post is associated with a calendar event only when the client sends `calendarEvent` explicitly, after a dialog that names the event. The server never stamps a calendar event from the room code alone (unlike `INKTOBER`). | DESIGN-DIRECTION.md section 4 [read]: "Shared-room publication must disclose its event association". An old cached bundle in `EVENTS` then posts an ordinary Wall post instead of an undisclosed event post. |
| D18 | `/plan/<id>` pages never load Google Analytics, and links into a plan page from pages that do are full navigations, so the capability id never reaches a third party. | The site-wide gtag sends the full page URL (`index.html:78-118` [read]); "never logged" would otherwise be false. |


---

## 4. Data and wire formats

### 4.1 A calendar series [design]

A *series* is one yearly (or one-off) event; an *occurrence* is one dated instance of it. Seed series live in
`src/data/eventCalendarSeed.js`; the owner's additions and edits live in `DATA_DIR/.event-calendar.json` (4.4).

```js
{
  id: 'valentines-day',      // /^[a-z0-9]+(?:-[a-z0-9]+)*$/, 3..40 chars; not a community-event id
                              // (draw-for-rhoam, inktober-2026, little-joys) and not in RESERVED_IDS
  title: "Valentine's Day",   // plain text, 1..48 chars
  emoji: '💌',                // one grapheme (Intl.Segmenter), at most 8 UTF-16 units
  kind: 'holiday',            // 'holiday' | 'faith' | 'day' | 'season' | 'fan' | 'drawesome'
  region: 'world',            // 'world' or an ISO 3166-1 alpha-2 code ('US'); shown as "In the US"
  rule: { type: 'fixed', month: 2, day: 14 },   // 4.2
  days: 1,                    // 1..31, the length in calendar days
  blurb: '...',               // 1..240: what the day is, neutral and factual (5.7, 7.5)
  prompt: '...',              // 1..120: the drawing idea shown everywhere
  more: ['...'],              // 0..3 extra ideas, 1..120 each
  note: null,                 // 0..160: "Begins at sundown the evening before." etc.
  room: 'EVENTS',             // null or one of CALENDAR_ROOMS (4.5)
  path: null,                 // null, or a link-out from LINK_PATHS ('/inktober', and '/advent' since the advent calendar): the row links
                              // there and there is no /events/<id> page
  sourceUrl: null,            // null or an https URL (≤ 200), shown as "Learn more ↗"; public-domain book days
                              // link to the free text (Project Gutenberg); film weeks keep it null (D15)
  sourceLabel: null,          // ≤ 60, required when sourceUrl is set
  priority: 0,                // 0..9; a higher number wins a shared room (4.5)
  published: true,            // false = draft: invisible everywhere public
  verifyBy: null,             // admin-only 'YYYY-MM-DD' reminder to re-check a date; never served publicly
  verifySource: null,         // admin-only https URL (≤ 200): where the owner checked the date (a film week's
                              // studio announcement); never served publicly; required to publish a film week
}
```

`RESERVED_IDS = ['feed', 'plan', 'plans', 'new', 'mine', 'calendar', 'admin', 'today']`. Text fields are cleaned
like artist-studio text (control and bidi characters removed, whitespace collapsed; `server/artistRooms.js:91-101`
[read]) and must pass `scan()` (`server/moderation/textFilter.js:182` [read]); they are owner-written, so the strict
plan gate (4.10) is not applied. For `kind: 'fan'` the title may not contain `official`, `presents`, `presented by`,
`sponsored`, `partner`, `™`, `©` or `®` (case-insensitive) (7.6). A `fan` series may be published only with a
`verifySource` or a `sourceUrl` (film weeks use the first, book days the second).

`validateSeries(raw, { custom })` in `src/data/eventCalendar.js` returns `{ ok: true, series }` or
`{ ok: false, error, field }`; unknown keys are refused (the Curator rule, `src/data/curatorContent.js:23` [read]).

### 4.2 Rules [design] [ran]

| `rule.type` | Fields | Start date in year Y |
|---|---|---|
| `fixed` | `month` 1..12, `day` 1..31 (must exist in every year: February 29 is refused) | Y-month-day |
| `nth` | `month`, `weekday` 0..6 (0 = Sunday), `n` 1..4 or -1 (last) | The nth weekday; null when it does not exist |
| `easter` | `offset` −60..60 days | Western Easter (anonymous Gregorian computus) + offset |
| `dates` | `dates: { "YYYY": "YYYY-MM-DD" }`, at most 12 years | That year's entry, or null |
| `once` | `start: "YYYY-MM-DD"` | `start` when its year is Y |

An occurrence runs from its start date for `days` days, inclusive. `occurrencesBetween(series, from, to)` returns
every occurrence that touches `[from, to]` (inclusive ISO dates), sorted by start then id; it looks one year back so
a span that crosses New Year (Kwanzaa, Hanukkah 2027) is found [ran]. Orthodox Easter (Julian computus + 13 days) is
implemented and tested but not seeded.

The dated tables (`TABLES` in `src/data/eventCalendar.js`), checked in Appendix A:

| Table | 2026 | 2027 | 2028 | 2029 | 2030 | 2031 | Source of truth |
|---|---|---|---|---|---|---|---|
| `lunarNewYear` | 02-17 | 02-06 | 01-26 | 02-13 | 02-03 | 01-23 | Published Chinese calendar; ICU agrees except 2027 and 2030 |
| `eidAlFitr` | 03-20 | 03-09 | 02-26 | 02-14 | 02-04 | 01-24 | Umm al-Qura (ICU `islamic-umalqura`, 1 Shawwal) |
| `eidAlAdha` | 05-27 | 05-16 | 05-05 | 04-24 | 04-13 | 04-02 | Umm al-Qura (10 Dhu al-Hijjah) |
| `hanukkah` | 12-05 | 12-25 | 12-13 | 12-02 | 12-21 | 12-10 | Hebrew calendar 25 Kislev (ICU agrees) |
| `passover` | 04-02 | 04-22 | 04-11 | 03-31 | 04-18 | 04-08 | Hebrew calendar 15 Nisan (ICU agrees) |
| `diwali` | 11-08 | 10-29 | 10-17 | 11-05 | 10-26 | none | Published Hindu calendars; **owner to verify** (no ICU calendar) |
| `holi` | 03-04 | 03-22 | 03-11 | 03-01 | 03-20 | none | Published Hindu calendars; **owner to verify** |
| `marchEquinox` | 03-20 | 03-20 | 03-20 | 03-20 | 03-20 | none | Meeus ch. 27 (UTC date) |
| `juneSolstice` | 06-21 | 06-21 | 06-20 | 06-21 | 06-21 | none | same |
| `septemberEquinox` | 09-23 | 09-23 | 09-22 | 09-22 | 09-22 | none | same |
| `decemberSolstice` | 12-21 | 12-22 | 12-21 | 12-21 | 12-21 | none | same |

Eid dates depend on the sighting of the moon and differ by a day between countries, so the two Eids run for 3 and 4
days from the Umm al-Qura date (the festivals last that long anyway) and carry the note in 12.2. Jewish festivals
begin at sundown the evening before the first day shown; their `note` says so. A test fails when any table covers
less than the next 18 months (10.1), so the tables cannot silently run out.

### 4.3 The seed [design] [ran]

Forty-eight series (13 holidays, 8 faith festivals, 4 seasons, 14 days, 3 Drawesome days, 6 fan weeks); forty-three
published, five drafts: the four film weeks, and `inktober`, which stays a draft until the Inktober machinery is
updated for 2027 (`server/inktober.js:32-39` and `src/data/inktober2026.json` are fixed to 2026 [read], so a 2027 row
linking to `/inktober` would land on "Inktober has wrapped for this year"). Dates are the occurrences from December
2026 to December 2027 computed by the prototype (Appendix A). "Room" is the shared room the event drives (4.5); "-"
means prompt only.

| Date(s) | Series | id | kind, region | Room |
|---|---|---|---|---|
| 2026-12-05 to 12-12 | 🕎 Hanukkah | `hanukkah` | faith, world | - |
| 2026-12-14 to 12-20 | 🦸 Superhero Week (**draft**: Avengers: Doomsday opens 2026-12-18; a `once` series, almost certainly missed because steps 1 to 8 and the DMCA agent must come first, open question 7) | `superhero-week` | fan | `EVENTS` |
| 2026-12-21 | ❄️ December solstice | `december-solstice` | season | - |
| 2026-12-25 | 🎄 Christmas | `christmas` | faith | - |
| 2026-12-26 to 2027-01-01 | 🕯️ Kwanzaa | `kwanzaa` | holiday, US | - |
| 2026-12-31 | 🎉 New Year's Eve | `new-years-eve` | holiday | `EVENTS` |
| 2027-01-01 | 🎆 New Year's Day | `new-years-day` | holiday | `EVENTS` (priority 2) |
| 2027-01-16 | 🐉 Dragon Day | `dragon-day` | drawesome | `CASTLE` |
| 2027-01-18 | 🕊️ Martin Luther King Jr. Day (third Monday of January) | `mlk-day` | holiday, US | - |
| 2027-02-06 | 🏮 Lunar New Year (Year of the Goat) | `lunar-new-year` | holiday | `EVENTS` |
| 2027-02-14 | 💌 Valentine's Day | `valentines-day` | holiday | `EVENTS` |
| 2027-03-08 | 💜 International Women's Day | `womens-day` | day | - |
| 2027-03-09 to 03-11 | 🌙 Eid al-Fitr | `eid-al-fitr` | faith | - |
| 2027-03-14 | 🥧 Pi Day | `pi-day` | day | `EVENTS` |
| 2027-03-17 | ☘️ St. Patrick's Day | `st-patricks-day` | holiday | `RAINBOW` |
| 2027-03-20 | 🌱 March equinox | `march-equinox` | season | - |
| 2027-03-22 | 🎨 Holi | `holi` | faith | - |
| 2027-03-28 | 🥚 Easter | `easter` | faith | - |
| 2027-04-02 | 📖 International Children's Book Day | `childrens-book-day` | day | - |
| 2027-04-15 | 🖌️ World Art Day | `world-art-day` | day | `EVENTS` |
| 2027-04-22 | 🌍 Earth Day | `earth-day` | day | `EVENTS` |
| 2027-04-22 to 04-29 | 🫓 Passover | `passover` | faith | - |
| 2027-04-23 | 📚 World Book Day | `world-book-day` | day | - |
| 2027-05-09 | 💐 Mother's Day (second Sunday of May) | `mothers-day` | holiday, US | - |
| 2027-05-16 to 05-19 | 🌙 Eid al-Adha | `eid-al-adha` | faith | - |
| 2027-05-17 | 🌪️ Wizard of Oz Day (published 1900, public domain) | `oz-day` | fan | `EVENTS` |
| 2027-05-20 | 🐝 World Bee Day | `world-bee-day` | day | `EVENTS` |
| 2027-06-08 | 🐳 World Oceans Day | `world-oceans-day` | day | `OCEAN` |
| 2027-06-14 to 06-20 | 🕷️ Spider Hero Week (**draft**: the next Spider-Verse film, dated June 18 or 25, 2027 by different sources) | `spider-hero-week` | fan | `EVENTS` |
| 2027-06-19 | 🌟 Juneteenth | `juneteenth` | holiday, US | - |
| 2027-06-20 | 💙 Father's Day (third Sunday of June) | `fathers-day` | holiday, US | - |
| 2027-06-21 | ☀️ June solstice | `june-solstice` | season | - |
| 2027-06-28 to 07-04 | 🧅 Swamp Ogre Week (**draft**: Shrek 5, June 30, 2027) | `ogre-week` | fan | `EVENTS` |
| 2027-07-04 | 🎇 Fourth of July | `independence-day-us` | holiday, US | `EVENTS` |
| 2027-07-19 to 07-25 | 👾 Friendly Monster Week (third Monday of July) | `monster-week` | drawesome | `EVENTS` |
| 2027-07-30 | 🤝 International Day of Friendship | `friendship-day` | day | `EVENTS` |
| 2027-08-08 | 🐈 International Cat Day | `cat-day` | day | `PETS` |
| 2027-08-12 | 🐘 World Elephant Day | `elephant-day` | day | `EVENTS` |
| 2027-09-21 | ☮️ International Day of Peace | `peace-day` | day | `EVENTS` |
| 2027-09-23 | 🍂 September equinox | `september-equinox` | season | - |
| 2027-10-01 to 10-31 | 🖋️ Inktober (links to `/inktober`; **draft** until the 2027 prompts and machinery ship, `verifyBy` 2027-09-01) | `inktober` | drawesome | - |
| 2027-10-04 | 🐾 World Animal Day | `animal-day` | day | `PETS` |
| 2027-10-29 | 🪔 Diwali | `diwali` | faith | - |
| 2027-10-31 | 🎃 Halloween | `halloween` | holiday | `SPOOKY` |
| 2027-11-13 | 💛 World Kindness Day | `kindness-day` | day | `EVENTS` |
| 2027-11-22 to 11-28 | ❄️ Snow Queen Week (**draft**: Frozen III, November 24, 2027) | `snow-queen-week` | fan | `EVENTS` |
| 2027-11-23 to 11-29 | 🐇 Wonderland Week (Alice published November 26, 1865, public domain) | `wonderland-week` | fan | `EVENTS` |
| 2027-11-25 | 🦃 Thanksgiving (fourth Thursday of November) | `thanksgiving-us` | holiday, US | `EVENTS` (priority 2) |

Priorities: `holiday` 2, `day` and `drawesome` 1, `fan` 1, everything else 0. The full words of every seeded series
(blurb, prompt, more, note) are in 12.2; the builder copies them verbatim. `oz-day` and `wonderland-week` carry
`sourceUrl` `https://www.gutenberg.org/ebooks/55` and `https://www.gutenberg.org/ebooks/11` with `sourceLabel` "Read the
original book ↗"; the four film weeks carry `sourceUrl: null` and get a `verifySource` when the owner checks them.

### 4.4 The calendar store `DATA_DIR/.event-calendar.json` [design]

```js
{
  version: 1,
  revision: 0,                       // safe integer, +1 per accepted write (the Curator pattern)
  settings: { faith: true },         // false hides every kind:'faith' series everywhere public
  overrides: {                       // seed id -> partial series; `id` and `kind` cannot be overridden;
    'superhero-week': { published: true, blurb: '...' },   // `rule` only for 'dates' and 'once' seeds
  },
  custom: [ /* full series objects, validated with { custom: true } */ ],   // at most 60
  updatedAt: null,                   // ISO string
}
```

Loaded once; a missing file means the seed alone; an invalid file logs `[events] Invalid calendar store; using the
seed` and serves the seed (`server/curator.js:38-55` [read] does the same). Writes are synchronous, bounded (8 KB
body, at most 60 custom series), revision-checked and atomic (temp file, `fsync`, rename; `server/curator.js:59-72`
[read]); memory changes only after the rename. A seed series that a later release removes simply stops being
merged; its override is kept and ignored.

### 4.5 Occurrences, windows and rooms [design] [ran]

A public occurrence, as every API returns it:

```js
{
  key: 'valentines-day:2027-02-14',  // series id + ':' + start
  id: 'valentines-day', title, emoji, kind, region,
  start: '2027-02-14', end: '2027-02-14',  // inclusive floating dates
  prompt, note,
  href: '/events/valentines-day',     // or the series' `path` ('/inktober')
  room: { code: 'EVENTS', title: 'Event Jam' } | null,
}
```

Three windows per occurrence, all in UTC milliseconds:

| Window | From | Until | Used for |
|---|---|---|---|
| UTC window | `start` 00:00Z | `end` + 1 day 00:00Z | First choice for a room |
| Anywhere window | `start` 00:00Z − 14 h | `end` + 1 day 00:00Z + 12 h | Second choice for a room |
| Sharing window | Anywhere `from` − 7 days | Anywhere `until` + 7 days | `calendarEvent` accepted on a Wall post |

`CALENDAR_ROOMS = ['EVENTS', 'DOODLE', 'SPOOKY', 'SPACE', 'OCEAN', 'PETS', 'RAINBOW', 'CASTLE', 'KALEIDO']`: the
featured rooms that are plain canvases with ordinary rotating prompts (`server.js:1879-1920` [read]). `MAIN` is left
alone (it is the quick-join hall), and every room with rules of its own (`INKTOBER`, `DAILY`, `FLIPBOOK`, `FINGERS`,
the game rooms, `QUEST`, `ORCHSTRA`) is excluded.

`roomOccurrence(code, nowMs)`: among published occurrences whose `room` is `code`, take those whose UTC window holds
now; if none, those whose anywhere window holds now; order by `priority` descending, then fewer `days`, then later
`start`; return the first or null. Measured on the seed: at 2026-12-31 12:00Z New Year's Eve and New Year's Day
both hold their anywhere windows; New Year's Eve wins until 00:00Z on January 1 (its UTC window), then New Year's
Day; Valentine's Day holds `EVENTS` until 2027-02-15 12:00Z, i.e. through the whole US evening [ran].

The room prompt (4.9) for a calendar room: `${emoji} ${title}: ${prompt}` while an occurrence holds the room. For
`EVENTS` with nothing on: `📅 Next up: ${title}, ${Mon D}. Warm up: ${prompt}` when a published `EVENTS` occurrence
starts within 21 days, otherwise its own rotating prompts (5.2, S5). Other calendar rooms fall back to their usual
`dailyPromptFor` rotation.

A theme-vote winner (`room.customPrompt`, persisted, `server.js:4595`, `:2668` [read]) still beats the calendar
prompt, but never outlives the event: when the occurrence holding a calendar room changes (including to or from
none), `ensureCalendarFresh` (S6) sets `room.customPrompt = null` and persists the room, as `ensureDailyFresh` does at
midnight for `DAILY` (`server.js:3122` [read]). Without this, a vote on February 13 would hide Valentine's Day in
`EVENTS` for the whole day.

### 4.6 Public calendar API [design]

All under `/api/calendar`; JSON responses carry `Cache-Control: public, max-age=300`; `.ics` responses
`text/calendar; charset=utf-8` and `Cache-Control: public, max-age=3600`. Rate limit 120 per minute per IP
(`rateOk`, `server.js:10385` [read]).

| Route | Response |
|---|---|
| `GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD` | `{ from, to, today, occurrences: [Occurrence], planning: boolean }`. Defaults: `from` = first day of the current UTC month, `to` = `from` + 13 months − 1 day. 400 `bad_range` when either is malformed, `to < from`, the span is over 400 days, or `from` is before 2026-01-01. `today` is the UTC date (clients use their own). `planning` is true when plans can be made on this server (D8). The `/events` page always sends `from` = the first day of the **viewer's** current month, so a viewer whose month differs from UTC's at a month boundary still gets their month. |
| `GET /api/calendar/:id` | `{ series: PublicSeries, current: Occurrence\|null, next: Occurrence\|null, previous: Occurrence\|null, sharing: { open: boolean, opens: ISO\|null, until: ISO\|null }, disclaimer: string\|null }`. 404 `not_found` for an unknown, draft or hidden-faith series and for a series with a `path` link-out. `PublicSeries` = the series minus `published`, `verifyBy`, `verifySource` and `priority`. `sharing.opens` is the start of the next sharing window when sharing is closed. `disclaimer` is the fixed fan line (12.2) for `kind: 'fan'`. |
| `GET /api/calendar/:id/event.ics` | One VEVENT for `current` or else `next` (4.12). 404 as above, or when the series has no current or future occurrence. `Content-Disposition: attachment; filename="drawesome-<id>.ics"`. |
| `GET /api/calendar/feed.ics` | Every published occurrence from 31 days ago to 365 days ahead, as all-day events, `X-WR-CALNAME:Drawesome drawing days`, `REFRESH-INTERVAL;VALUE=DURATION:P1D`. Inline (no attachment) so `webcal://` subscribes. |

### 4.7 Admin calendar API [design]

Behind `adminGuard` (`server.js:8377` [read]) with its own `express.json({ limit: '8kb' })`, registered before the
16 MB parser (`server.js:7606` [read]). Every write takes `{ revision }` and answers 409
`{ error: 'revision_conflict', revision }` when stale, 503 `persistence_failed` when the write fails (memory
untouched), else the full admin document.

| Route | Body | Effect |
|---|---|---|
| `GET /api/admin/event-calendar` | | `{ revision, settings, series: [AdminSeries], occurrences: [Occurrence + published], updatedAt }` for the next 13 months; `AdminSeries` = merged series + `{ source: 'seed'\|'custom', overridden: [field] , tableEndsIn: 'YYYY'\|null }`. |
| `PUT /api/admin/event-calendar/series/:id` | `{ revision, series }` | Seed id: stores the difference from the seed as its override. New id: adds a custom series. Validated with `validateSeries`. |
| `DELETE /api/admin/event-calendar/series/:id` | `{ revision }` | Seed id: drops its override (back to the seed). Custom id: removes it. |
| `PUT /api/admin/event-calendar/settings` | `{ revision, settings: { faith } }` | |

### 4.8 Wall posts [design]

`POST /api/wall` (`server.js:10060` [read]) accepts one new optional body field, `calendarEvent: '<series id>'`.

- Refused with 400 `bad_calendar_event` when the id is not a published, visible series, or now is outside the
  sharing window of its current or most recent occurrence.
- Refused with 400 `bad_event` when `calendarEvent` is set and the post also carries a community event: an explicit
  non-null `event` (today's client always sends the key, `event: event?.id || null`, `src/components/WallPostModal.jsx:72`
  [read], so "present" would refuse every post) or an automatic one (`studioEvent` or the `INKTOBER` room,
  `server.js:10116-10119` [read]). One association per post.
- No implicit stamping (D17): a post from `EVENTS` that sends no `calendarEvent` is an ordinary Wall post. The new
  dialog in a calendar room shows "Add it to {title}", ticked, and sends the id (5.5, C7).
- The title of a post that names a calendar event must also pass `checkEventText` (4.10, without the plan-only lure
  rule), else 400 `language` with the existing message. Its title is shown on the event page and in that page's
  crawlable HTML, and today's Wall check (`scan()`, `server.js:10140-10146` [read]) passes "nazi", "swastika", "KKK",
  "naked" and "kill yourself" [ran, `review/scan-probe.mjs`].
- Stored meta gains `calendarEvent` (series id), `calendarDate` (occurrence start) and `calendarPrompt`; `event`,
  `eventDay`, `eventPrompt` and `challenge` stay null, so community-event filters, `/api/daily` counts
  (`server.js:9792-9802` [read]) and sensitive-post rules are untouched.
- The response becomes `{ ok, id, event, calendarEvent: { id, href } | null }`.

`publicWallPost` (`server.js:9736` [read]) adds `calendarEvent: { id, title, href } | null`, looked up at read time;
a deleted, unpublished or hidden series gives `null`, so no card ever links to a 404. `GET /api/wall` accepts
`calendar=<id>` (same pattern as `event`, `server.js:9932` [read]) and filters on `calendarEvent`.

Retention: `sweepWallEventRetention` (`server.js:9603-9610` [read]) also removes posts with `calendarEvent` older
than `WALL_EVENT_RETENTION_DAYS`, and runs once a day as well as at boot (D14).

### 4.9 WebSocket additions [design]

No new client-to-server message. Server-to-client:

| Message | Field | Meaning |
|---|---|---|
| `connected` (member, `server.js:5255-5275` region; spectator, `server.js:4736-4745` [read]) | `calendarEvent: { id, title, emoji, href } \| null` | The occurrence holding this room now (calendar rooms only). |
| `connected` (member only) | `canPlan: boolean` | True when this person may plan an event for this room (D8). |
| `seasonal_prompt` (existing, `src/App.jsx:8923-8937` [read]; relayed to spectators, `server.js:3826-3829` [read]) | `prompt` (existing), `calendarEvent` (new key, same shape or null) | Pushed when a calendar room's prompt changes, or a plan's theme starts or stops showing (4.11). No `event` key is sent, so the Inktober state on the client is untouched. |

The handshake `prompt` gains two sources: a calendar room's prompt (through `dailyPromptFor`, `server.js:2504-2521`
[read]) and, in a **private (`friends`) room** during a **scheduled** plan, `🎉 ${title}: ${theme}` from 30 minutes
before the plan starts until it ends. Not in an artist studio: a studio is watchable by anyone and may be listed on
`/studios`, so a plan's words there would reach strangers (7.3). A theme-vote winner (`room.customPrompt`) still wins
over both (`server.js:4968` [read]). The member handshake already lets a sketchbook page and an Inktober studio
override `roomPrompt` (`server.js:5262` [read]); S6, S9 and S10 compute the prompt through one shared function
`roomPromptNow(room, roomId)` so the 60-second push and the handshake never disagree.

### 4.10 A planned event [design]

One file per plan, `DATA_DIR/.plans/<id>.json` (mode 0600, temp + `fsync` + rename), and one per account that saved
plans, `DATA_DIR/.plans/saved/<profileId>.json` (`{ version: 1, ids: [id] }`, at most 50 ids).

```js
{
  version: 1,
  id: 'Qm9vQmFyQmF6UXV4eXp6eQ',   // 16 random bytes, base64url (22 chars): the capability
  owner: 'pbRecordId',             // PocketBase profile id; never sent to anyone but admins
  room: 'K7QX2M',                  // room code, fixed at creation
  title: 'Dragon drawing party',   // 1..48, passed checkPlanText
  theme: 'Dragons who bake cookies', // 1..100, passed checkPlanText
  themeRef: null,                  // or { kind: 'calendar', id } when picked from the calendar
  startsAt: 1797120000000,         // UTC ms; now + 5 min .. now + 90 days at creation and edit
  durationMin: 60,                 // 30, 45, 60, 90, 120, 180 or 240
  tz: 'America/Los_Angeles',       // IANA zone (valid for Intl.DateTimeFormat, ≤ 64 chars)
  sequence: 0,                     // +1 per edit or cancel (the .ics SEQUENCE)
  status: 'scheduled',             // 'scheduled' | 'cancelled' | 'held' | 'removed'
  statusReason: null,              // 'host' | 'room_closed' | 'host_left' | 'reports' | 'moderator'
  invited: [],                     // profile ids of accepted friends, at most 20
  reporters: [],                   // hashed reporter keys, at most 10
  createdAt, updatedAt,            // ms
}
```

Limits (constants at the top of `server/plannedEvents.js`): 10 scheduled plans per owner whose end is in the future;
2,000 plan files in all (503 `planning_full` beyond); a plan file is deleted 7 days after its end (sweep at boot and
hourly), and every saved list drops ids whose file is gone.

`checkEventText(input, { max })` in `server/eventText.js` (pure): `cleanMessage` then
`gateMessage(text, { maskMessage: identity })` from `server/messageGate.js`; refused unless the result is `ok`, not
`masked`, has no `flags` and no `alert`; then refused when `CONTACT_DETAIL` (`server/openRouter.js:25` [read])
matches or `maskFriendCodes` (`server/messageGate.js:151` [read]) changes the text; then the length cap. Returns
`{ ok: true, text }` or `{ ok: false, reason: 'language'|'contact_details'|'flagged'|'too_long'|'empty', report }`,
where `report` is the gate's own `report` flag (a severe word). The identity mask is deliberate: with it any word-list
hit comes back as `ok: false, error: 'language'` (`server/messageGate.js:136-140` at HEAD, the same in `wip/gate`
through `maskWords`, [read]), so mild words are refused rather than starred.

`checkPlanText(input, { max })` = `checkEventText`, then refused with `reason: 'lure'` when `EVENT_LURE` matches
(accents folded, lowercased). `EVENT_LURE` is the four patterns of `review/lure-rule.mjs` [ran]: prizes, money and
game currency (`robux`, `v-bucks`, `gift card`, `prize`, `giveaway`, `cash app`, `venmo`, `paypal`, `money`,
`pay you`, `win <n>`, a currency sign before a number); age, gender or "no grown-ups" targeting (`ages 9`, `13+`,
`under 12`, `kids only`, `girls only`, `no adults`, `parents not allowed`); secrecy and moving the talk elsewhere
(`secret`, `don't tell`, `between us`, `text me`, `call me`, `dm me`, `add me`, `find me`, `video call`, `my server`,
`my bio`, `my number`); relationships and bodies (`boyfriend`, `girlfriend`, `gf`, `bf`, `crush`, `dating`, `cutie`,
`sexy`, `spicy`, `thicc`, `naked`, `nude`, `18+`). An invitation is a lure's natural shape, and none of these has a
place in a family drawing event's name; the cost is a refused "Draw your crush as a cat". The patterns were written
while looking at the corpora, so their measured effect (7.3) is an upper bound; the regression test pins it.

### 4.11 Plans API [design]

Mounted with `express.json({ limit: '4kb' })` before the 16 MB parser. `Cache-Control: private, no-store` and
`Vary: Authorization` on every response. Identity is `verifyAccessToken(bearerToken(req))` (`server.js:29`,
`:10421` [read]); blocked accounts and addresses get 403 (`accountBlocked`, `server.js:10368` [read]). When accounts
are unconfigured every route but `GET /api/plans/:id` answers 503 `accounts_unconfigured`, and that one 503
`planning_disabled`; unless `EVENT_PLANNING_ENABLED=true` all answer 503 `planning_disabled`.

Plans stay true to their room and their owner after creation. Whenever a plan is read, ticked or edited, it is
cancelled with reason `host_left` when `canPlanFor(plan.room, plan.owner)` no longer holds (the creator was removed as
co-host, or the room became public), and it reads as `removed` while its owner is on the block list
(`accountBlocked`). A demoted co-host can therefore never push words into a room they no longer host.

| Route | Who | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/plans` | signed in, host of the room | `{ room, title, theme, themeRef?, startsAt, durationMin, tz }` | 201 `{ plan: OwnerView }` | 400 `bad_room`, `bad_time`, `bad_duration`, `bad_tz`, `bad_theme_ref`; 403 `not_host`; 409 `too_many_plans`; 422 `{ error: 'text_refused', field, reason }`; 429; 503 |
| `GET /api/plans/:id` | anyone with the link | | `{ plan: PublicView }` | 404 for unknown, malformed or `removed`; 429 (120/min/IP) |
| `PATCH /api/plans/:id` | owner | any of `title, theme, themeRef, startsAt, durationMin, tz` | `{ plan: OwnerView }` (sequence +1) | as POST; 409 `not_editable` when cancelled, held or ended |
| `DELETE /api/plans/:id` | owner | | `{ plan: OwnerView }` (`cancelled`, reason `host`) | 404 |
| `GET /api/plans/:id/event.ics` | anyone with the link | | `.ics` (4.12) | 404 as GET |
| `PUT /api/plans/:id/save`, `DELETE ...` | signed in | | `{ saved: boolean }` | 404; 409 `too_many_saved` (50) |
| `POST /api/plans/:id/invite` | owner | `{ codes: [friend code] }` (≤ 20) | `{ plan: OwnerView }` | 503 `invites_off` unless `FRIEND_MESSAGES_ENABLED` (`server.js:180` [read]); 400 `not_friends` naming the codes that are not accepted friends (`server/friends.js:263-283` [read]); friends with `messagesOff` (`server/friends.js:270` [read]) are skipped and named in `{ skipped }` |
| `GET /api/plans/rooms` | signed in | | `{ rooms: [{ code, title, kind: 'private'\|'studio' }] }`: the rooms from `myRoomsFor(pid)` (`server.js:10450` [read]) for which `canPlanFor` holds | 401 |
| `POST /api/plans/:id/report` | anyone | `{ reason }` (≤ 300) | `{ ok: true }` | 429 (5 per 10 min per IP). The plan's owner never counts as a reporter. |
| `GET /api/me/plans` | signed in | | `{ created: [OwnerView], saved: [PublicView], invited: [PublicView] }`, plans ending after now − 7 days, by `startsAt` | 401 |
| `GET /api/admin/plans?filter=reported\|upcoming` | admin | | `{ plans: [AdminView] }` (≤ 200) | |
| `POST /api/admin/plans/:id/remove`, `.../restore` | admin | | `{ plan: AdminView }` | |

`PublicView` = `{ id, title, theme, themeRef: { kind, id, title, href } | null, startsAt, endsAt, status,
statusReason, room: { code, title, kind: 'private'|'studio' }, mine, saved, invited }` (`mine`, `saved`, `invited`
are false without a valid token). It carries **no time zone**: viewers see the time in their own zone only (D9,
7.8). A `held` plan's `PublicView` carries no title, theme or room (5.6).
`OwnerView` = `PublicView` + `{ tz, invitedFriends: [{ code, name }], sequence }`. `AdminView` = the stored plan minus
`reporters`, plus `reports: reporters.length`. The owner's profile id is never in a public view.

Reports call `fileReport({ room: '@PLANS', reason: '[plan:<id> room:<code>] "<title>" ...', reporterName:
'plan-report', source: 'user' })` (`server.js:7987` [read]). `@PLANS` is a fixed label that can never match a room
code, like the `@MESSAGES` label of friend-message reports (`server.js:7984-7988` [read]); passing the plan's room
instead would make `fileReport` copy that private room's last 20 chat lines into the report on the word of anyone
holding the link. A refused severe text calls it with `source: 'auto'` as the Wall does (`server.js:10140-10146`
[read]). The second distinct reporter (account, else hashed IP; never the plan's owner) moves the plan to `held`.

Who is a host: `canPlanFor(code, profileId)` in `server.js` (S12) reads the live room or its meta file; the room
must exist, must not be featured, a flag room, retired, a sketchbook page or a solo Messy Bots room (`soloGuestDoor`,
`server.js:5119` [read]; nobody else can enter it), its audience must be `friends` or `artist_public`, and the
profile must be its `ownerProfileId` or in `coHosts` (`server.js:3657-3664` [read]).

### 4.12 Calendar files (`src/utils/ics.js`, pure, shared) [design] [ran]

RFC 5545: CRLF line ends; lines folded at 75 octets without splitting a UTF-8 sequence; TEXT values escape `\`, `;`,
`,` and newlines. `PRODID:-//Drawesome//Events//EN`, `METHOD:PUBLISH`.

- Public occurrence: `UID:<id>-<start>@drawesome.art`, `DTSTART;VALUE=DATE:YYYYMMDD`,
  `DTEND;VALUE=DATE:<end + 1 day>` (exclusive), `TRANSP:TRANSPARENT`, `SUMMARY:<emoji> <title>`,
  `DESCRIPTION:<prompt>\n<https://drawesome.art/events/id>`, `URL:` the page.
- Plan: `UID:plan-<id>@drawesome.art`, `SEQUENCE:<sequence>`, `DTSTART:<UTC>Z`, `DTEND:<UTC>Z`, `SUMMARY:<title>`,
  `DESCRIPTION:Theme: <theme>\n<https://drawesome.art/plan/id>`, `STATUS:CANCELLED` when cancelled, and
  `BEGIN:VALARM` / `ACTION:DISPLAY` / `TRIGGER:-PT15M` / `END:VALARM`. The room code is not written into the file;
  the plan link leads to it. (The prototype `ics.mjs` still writes a `Room:` line; the port drops it and 10.1 tests
  that.)

Single-event files are served `Content-Disposition: attachment` as above. Whether a phone then offers "Add to
Calendar" or only saves a file differs between iOS Safari and Android Chrome; 10.3 item 13 checks it on real devices
and, if iOS only saves the file, switches the two single-event routes to `inline` (the feed is already inline).

### 4.13 Browser storage and account deletion

No new `localStorage`, `sessionStorage` or IndexedDB key (D12). Server side, `POST /api/account/scrub-chat`
(`server.js:8407` [read]) gains, after `aiBuddy.scrub(pid)` (`server.js:8544` [read]),
`try { const gone = plannedEvents.scrub(pid); redactPlanReports(reports, gone); persistReports(); } catch { return
res.status(503).json({ error: 'plans_erasure_failed' }); }`. `scrub` deletes every plan file the account owns, its
saved-list file, the account from every plan's `invited`, and the account's hashed key from every plan's
`reporters`, and returns the ids of the plans it deleted. `redactPlanReports` (in `server/plannedEvents.js`, pure)
replaces the quoted title in every `@PLANS` report whose reason starts with `[plan:<deleted id>` by `[deleted]`, the
same treatment friend-message reports get (`scrubMessageReports`, `server/messages.js:561-574` [read]). Wall posts
shared to calendar events are the account's posts and are already deleted with them (`server.js:8532-8537` region
[read]).

---

## 5. Design

### 5.1 Shared pure modules (new) [design]

**`src/data/eventCalendar.js`** (no imports except `./communityEvents.js` for the id collision list; safe in Node and
the browser; the builder ports `scratchpad/design-scratch/events/calendar.mjs` [ran]):

```js
export const EVENT_KINDS, KIND_LABELS, CALENDAR_ROOMS, LINK_PATHS, RESERVED_IDS, LIMITS, TABLES;
export function isoOf(ms), msOf(iso);
export function nthWeekday(year, month, weekday, n), westernEaster(year), orthodoxEaster(year);
export function startFor(rule, year);
export function occurrencesBetween(seriesList, fromIso, toIso);   // 4.2
export function windowsOf(occurrence);                             // { utc, anywhere, sharing } (4.5)
export function pickForRoom(occurrences, code, nowMs);             // 4.5 ordering
export function validateSeries(raw, { custom = false } = {});      // 4.1
export function mergeSeries(seed, store);                          // seed + overrides + custom, validated
export function regionLabel(region);                               // 'world' -> 'Around the world', 'US' -> 'In the US'
export const FAN_DISCLAIMER;                                       // 12.2
```

**`src/data/eventCalendarSeed.js`**: `export const SEED_SERIES = [...]` with the words of 12.2. Imported by the server
and by `AdminEvents.jsx` only (the public pages read the API), so it never enters the public page bundles.

**`src/utils/ics.js`**: `escapeText`, `fold`, `calendarFile(events, { name, now })`, `occurrenceEvent(occ, origin)`,
`planEvent(plan, origin)` (4.12). Port of `scratchpad/design-scratch/events/ics.mjs` [ran]. The server imports it
(`Dockerfile:49` copies `src/utils` [read]).

**`src/utils/zonedTime.js`** (browser, also unit-tested in Node): `offsetMinutes(ms, tz)`, `isTimeZone(name)`,
`zonedToUtc({ year, month, day, hour, minute }, tz)` returning `{ ms, shifted: null|'gap'|'overlap' }`,
`browserTimeZone()` (`Intl.DateTimeFormat().resolvedOptions().timeZone`, falling back to `'UTC'`),
`timeZoneList()` (`Intl.supportedValuesOf('timeZone')` when present, else a 30-zone list), and
`formatPlanTime(plan, viewerTz)` returning `{ when, hostNote }` strings (5.7); `hostNote` is non-null only for the
owner's view (`plan.tz` present and different from `viewerTz`). Port of
`scratchpad/design-scratch/events/zoned.mjs` [ran]. `dateStyle` cannot be combined with `timeZoneName` in
`Intl.DateTimeFormat` (it throws, [ran]); use explicit `weekday`, `month`, `day`, `hour`, `minute`.

### 5.2 `server/eventCalendar.js` (new) [design]

```js
export function eventsRoomCodeFree(roomDir);   // S4
export function clockFromFile(path);           // () => ms; re-reads an ISO time from `path` (test only)
export function createEventCalendar({ dataDir, now, roomTitle, roomAvailable }) -> {
  publicOccurrences(fromIso, toIso),           // published, visible, rooms resolved (4.5)
  publicSeries(id),                            // the 4.6 detail object, or null
  roomOccurrence(code, ms = now()),            // 4.5
  roomPrompt(code, ms = now()),                // string or null (4.5)
  roomEvent(code, ms = now()),                 // { id, title, emoji, href } or null (4.9)
  sharingOccurrence(id, ms = now()),           // occurrence whose sharing window holds now, or null (4.8)
  postLabel(id),                               // { id, title, href } or null (4.8)
  seoFor(path), renderLanding(path, posts), isPublicPath(path), sitemapPaths(), upcomingForLanding(n),
  registerRoutes(app, { adminGuard, rateOk, clientIp, planning: () => boolean }),
}
```

- `now` is `Date.now` unless `NODE_ENV === 'test'` and `EVENTS_CLOCK_FILE` is set (`clockFromFile`), the same idea
  as `INKTOBER_CLOCK_FILE` (`server/inktober.js:20-22`, `:54-63` [read]) but unreachable in production.
- Occurrence lists are memoized per (UTC date, store revision, `settings.faith`); a request costs a map lookup.
- `roomAvailable(code)` lets the module drop `room` when `EVENTS` was not seeded (S4).
- `seoFor('/events/<id>')`: `{ title: '<title>: Drawing Ideas and Community Art | Drawesome', description: <blurb>,
  path }` for a public series page, else null. `renderLanding(path, posts)`: the crawlable HTML of 5.7.3 (title,
  dates, blurb, prompt, links, up to 12 of the event's shared drawings), escaped like `server/discoverySeo.js:5`
  [read].

### 5.3 `server/plannedEvents.js` and `server/eventText.js` (new) [design]

```js
export function createPlannedEvents({ dataDir, now, enabled, invitesEnabled }) -> {
  enabled,                                     // accounts configured && EVENT_PLANNING_ENABLED === 'true'
  registerRoutes(app, { identity, isBlocked, ip, rateOk, fileReport, adminGuard, canPlanFor,
                        roomInfo, friends, calendarLabel, myRooms }),
  holdsRoom(code, ms),                         // a scheduled or held plan for `code` ends after ms - 24 h
  roomClosed(code),                            // scheduled plans for `code` -> cancelled, 'room_closed'
  liveTheme(code, ms, audience),               // '🎉 <title>: <theme>' for a SCHEDULED plan, from start - 30 min
                                               // to end, only when audience === 'friends'; else null (4.9)
  liveRooms(ms),                               // codes whose liveTheme is not null (for the 60 s tick)
  scrub(profileId),                            // 4.13; returns the deleted plan ids; throws on a failed write
  redactPlanReports(reports, ids),             // 4.13, pure
  sweep(ms), stop(),
}
```

- Loads `DATA_DIR/.plans/*.json` at start into a `Map` (an unreadable file is skipped and logged, like the Wall
  loader, `server.js:9587-9595` [read]); keeps `byRoom` and `byOwner` indexes.
- Writes one file per change (temp, `fsync`, rename) and changes memory only after the rename; a failed write answers
  503 `persistence_failed`.
- `friends` is `{ friend: (ownerId, code) => friendDirectory.friend(ownerId, code, accountBlocked) }`
  (`server/friends.js:278-283` [read]); invites keep only codes it resolves. `GET /api/me/plans` shows an `invited`
  plan only while the two are still friends (`friendDirectory.friendsOf`, `:272-277` [read]), while
  `FRIEND_MESSAGES_ENABLED` is on, and while the friend has not turned messages off (`messagesOff`, `:270` [read]).
  An invitation puts the host's words in front of someone who opened no link, which is what a friend message does,
  so it follows the friend-message switch (default off, `.env.example:120` [read]; the brief says production has
  Connect switched off, so invites are dormant at launch).
- `myRooms(pid)` is `myRoomsFor` (`server.js:10450` [read]) for `GET /api/plans/rooms`.
- `roomInfo(code)` returns `{ title, kind }` for the public view.

`server/eventText.js`: `checkEventText(input, { max })`, `checkPlanText(input, { max })` and `EVENT_LURE`, exactly as
4.10. It imports only `server/messageGate.js` and `server/openRouter.js` (which imports nothing,
`server/openRouter.js:4` [read]). `checkEventText` ships in step 5 (calendar post titles), `checkPlanText` in step 9.

### 5.4 `server.js` hunks [design]

Anchors are content first, line second (lines are HEAD's). `wip/bugs` changes `server.js` at 27 places; the nearest
to these hunks are noted in section 11, "Merge planning".

| Hunk | Where | Change |
|---|---|---|
| S1 | Imports, after `server.js:52` | `import { createEventCalendar, eventsRoomCodeFree, clockFromFile } from './server/eventCalendar.js';`, `import { createPlannedEvents } from './server/plannedEvents.js';`, `import { checkEventText } from './server/eventText.js';`, `import { CALENDAR_ROOMS } from './src/data/eventCalendar.js';` |
| S2 | After `let roomBots = null;` (`server.js:398`) | `const eventsNow = process.env.NODE_ENV === 'test' && process.env.EVENTS_CLOCK_FILE ? clockFromFile(process.env.EVENTS_CLOCK_FILE) : Date.now;` then `const eventCalendar = createEventCalendar({ dataDir: DATA_DIR, now: eventsNow, roomTitle: (code) => FEATURED_ROOMS[FEATURED_INDEX.get(code)]?.title \|\| null, roomAvailable: (code) => FEATURED_CODES.has(code) });` and `const plannedEvents = createPlannedEvents({ dataDir: DATA_DIR, now: eventsNow, enabled: ACCOUNTS_CONFIGURED && process.env.EVENT_PLANNING_ENABLED === 'true', invitesEnabled: FRIEND_MESSAGES_ENABLED });` (the callbacks are only called after boot, so the later `const`s are initialized; `ACCOUNTS_CONFIGURED` and `FRIEND_MESSAGES_ENABLED` are defined by `server.js:180` [read]). |
| S3 | Before `const FEATURED_ROOMS` (`server.js:1879`) | `const EVENTS_ROOM_FREE = eventsRoomCodeFree(ROOM_DIR); if (!EVENTS_ROOM_FREE) console.warn('[events] The room code EVENTS belongs to someone else\'s room; the Event Jam room is off.');` |
| S4 | In `FEATURED_ROOMS`, after the `DAILY` entry (`server.js:1917`), and right after the array | A **plain one-line entry** `{ code: 'EVENTS', title: 'Event Jam', emoji: '📅', calendar: true, prompts: ['Invent a brand-new holiday and draw its decorations', 'Draw a poster for your favorite day of the year', 'Draw a parade for something worth celebrating'] },` with a comment; then, after the closing `];` and before `FEATURED_CODES`: `if (!EVENTS_ROOM_FREE) FEATURED_ROOMS.splice(FEATURED_ROOMS.findIndex((r) => r.code === 'EVENTS'), 1);`. Not a conditional spread: `test/room-bots-pure.test.mjs:261-283` [read] reads the list from the source line by line (`/^\s*\{ code: '([A-Z0-9]+)'/`) and would silently skip a `...(` line, leaving the bot-eligibility test blind to a room where bots will in fact run. That test's expected list (`:331-333`) gains `"EVENTS"` at its end, after `"GRAFFITI"` (13 rooms, in list order), and its title changes from "twelve" to "thirteen". `eventsRoomCodeFree` is true when `.rooms/EVENTS.json` does not exist, or exists with `audience === 'kid_safe'` and no `ownerProfileId` (the seeded room on a later boot: `getRoom` strips any owner from a featured code, `server.js:2616-2621` [read], which is also why a private room called EVENTS must never become featured; seeding forces `kid_safe` and `listed`, `server.js:2767-2772` [read]). Private room codes are minted in the browser and created on first join (`src/App.jsx:11662-11673`, `server.js:5104-5110` [read]), so anyone who types `/join/EVENTS` before the deploy creates that private room; production had no `.rooms/EVENTS.json` on 2026-11-26 (checked read-only). |
| S5 | `dailyPromptFor` (`server.js:2504-2521`), after the `featured.inktober` branch | `const fromCalendar = eventCalendar.roomPrompt(featured.code); if (fromCalendar) return fromCalendar;` |
| S6 | After the Inktober rollover timer (`server.js:3175-3176`) | `function ensureCalendarFresh()`: for every code in `CALENDAR_ROOMS` plus `plannedEvents.liveRooms(eventsNow())` plus codes whose last pushed theme is still set, that has a live room with users or spectators: when `eventCalendar.roomEvent(code)?.id` differs from `room.calendarEventId`, store it and, if `room.customPrompt` is set, clear it and `persistRoom(code)` (4.5); then compute `prompt = roomPromptNow(room, code)` (the one function S9 and S10 also use, 4.9) and `calendarEvent = eventCalendar.roomEvent(code)`; when `prompt` differs from `room.calendarPushed`, store it and `broadcast(code, { type: 'seasonal_prompt', prompt, calendarEvent })`. `const calendarTimer = setInterval(ensureCalendarFresh, CALENDAR_TICK_MS); calendarTimer.unref?.();` where `CALENDAR_TICK_MS` is 60000, or `EVENTS_TICK_MS` under `NODE_ENV=test` (section 9). Only the cleared `customPrompt` is persisted. |
| S7 | `autoCloseSweep` (`server.js:3040-3080`) | Live loop, after the `productionId` line: `if (plannedEvents.holdsRoom(id, now)) return;`. File loop, after the `productionId` line: `if (plannedEvents.holdsRoom(id, now)) continue;`. |
| S8 | `closeRoom` (`server.js:2983`), first line | `plannedEvents.roomClosed(roomId);` |
| S9 | Join handshake | New `function roomPromptNow(room, roomId)` next to `dailyPromptFor`: `room.sketchbook ? room.sketchbook.prompt : isArtistRoom(room) && room.inktober ? inktoberState().prompt : (room.customPrompt \|\| plannedEvents.liveTheme(roomId, eventsNow(), room.audience) \|\| (featured ? dailyPromptFor(featured) : null) \|\| flag prompt)`, i.e. today's two expressions (`server.js:4968` and `:5262` [read]) folded together with the live theme added. `server.js:4968` and the `prompt:` field at `:5262` both use it. In the `connected` object: `calendarEvent: eventCalendar.roomEvent(roomId),` and `canPlan: plannedEvents.enabled && !!user.profileId && canPlanFor(roomId, user.profileId).ok,`. |
| S10 | Spectator handshake | `server.js:4726` and the `prompt:` field at `:4739` use `roomPromptNow(live, roomId)` (the same function, so spectators of a private room see the live theme and spectators of a studio do not); in the object at `server.js:4736-4745`: `calendarEvent: eventCalendar.roomEvent(roomId),`. One visible side effect: today's spectator expression has no sketchbook branch, so watchers of a sketchbook page will now see the page's own pinned prompt, as its members already do. These are the only two uses of `roomPrompt`/`specPrompt` (`grep`, [read]). |
| S11 | Before `const curator = createCurator` (`server.js:7590`) | `eventCalendar.registerRoutes(app, { adminGuard, rateOk, clientIp, planning: () => plannedEvents.enabled });` and `plannedEvents.registerRoutes(app, { identity: (req) => verifyAccessToken(bearerToken(req)), isBlocked: accountBlocked, ip: clientIp, rateOk, fileReport, adminGuard, canPlanFor, roomInfo: planRoomInfo, myRooms: myRoomsFor, friends: { friend: (id, code) => friendDirectory.friend(id, code, accountBlocked), friendsOf: (id) => friendDirectory.friendsOf(id, accountBlocked) }, calendarLabel: (id) => eventCalendar.postLabel(id) });`. Both modules mount their own small JSON parsers, so they sit above the 16 MB parser (`server.js:7606`) like Curator and messages (`server.js:7590-7605` [read]). `wip/gate`'s nearest hunk begins at 7595; this insertion sits above line 7590, so the two never touch. |
| S12 | After `myRoomsFor` (`server.js:10458` region), new function declarations | `function canPlanFor(code, pid)` (4.11 rules; reads `rooms.get(code)` or `JSON.parse(readFileSync(roomFile(code)))`; returns `{ ok, title, kind }`) and `function planRoomInfo(code)`. |
| S13 | Account erasure, after `try { aiBuddy.scrub(pid); }` (`server.js:8544`) | 4.13 line. |
| S14a | `sweepWallEventRetention` (`server.js:9603-9610`) | Condition becomes `(p.event \|\| p.calendarEvent) && Number(p.createdAt) < cutoff`; add `const wallRetentionTimer = setInterval(sweepWallEventRetention, 86_400_000); wallRetentionTimer.unref?.();`. |
| S14b | `publicWallPost` (`server.js:9736-9768`) | `calendarEvent: meta.calendarEvent ? eventCalendar.postLabel(meta.calendarEvent) : null,` |
| S14c | `GET /api/wall` (`server.js:9932-9938`) | `const calendar = <same regex>(req.query.calendar)`; `if (calendar) list = list.filter((p) => p.calendarEvent === calendar);` |
| S14d | `POST /api/wall` (`server.js:10073-10077`, `:10119`, `:10140-10146`, `:10172-10192`) | 4.8: read `body.calendarEvent`; after `contributionEvent` is known (`:10119`), refuse 400 `bad_event` when both are set; resolve `calendarOccurrence = body.calendarEvent ? eventCalendar.sharingOccurrence(id) : null` (else 400 `bad_calendar_event`), with no room-code fallback (D17); when it is set, also run `checkEventText(title, { max: 60 })` next to the `scan()` loop and answer 400 `language` on refusal (filing an `auto` report for a severe word, as the loop does); add the three meta fields; return `calendarEvent` in the response. |
| S15 | SEO and crawl (`server.js:13020-13130`) | `seoOverridesFor`: after the `discovery` line, `const cal = eventCalendar.seoFor(path); if (cal) return { ...cal, url: \`${SITE_ORIGIN}${cal.path}\` };` and `if (/^\/plan\/[A-Za-z0-9_-]{22}$/.test(path)) return { title: "You're invited to a drawing event on Drawesome 🎨", description: 'Open the link to see when it starts where you are.', url: \`${SITE_ORIGIN}/plan\` };`. `robots.txt`: add `Disallow: /plan/`. Sitemap: `for (const p of eventCalendar.sitemapPaths()) add(\`${SITE_ORIGIN}${p}\`, 'weekly', '0.7');`. The noindex middleware: `invalidEvent` also requires `!eventCalendar.isPublicPath(path)`, and `path.startsWith('/plan/')` joins the noindex list and also gets `Referrer-Policy: no-referrer`, so the next page's `document.referrer` (which GA reports) never carries the plan id (D18). SPA fallback (`server.js:13183`): `renderDiscoveryLanding(req.path, posts, curator.published().pages, { upcoming: eventCalendar.upcomingForLanding(12) }) \|\| eventCalendar.renderLanding(req.path, posts)`. |
| S16 | `shutdown` (`server.js:13232-13233`) | `clearInterval(calendarTimer); clearInterval(wallRetentionTimer); plannedEvents.stop();` |

`server/discoverySeo.js`: `renderDiscoveryLanding(rawPath, posts = [], publishedContent = {}, extras = {})`; for
`meta.path === '/events'` and a non-empty `extras.upcoming`, a `<section><h2>Coming up on Drawesome</h2><ul>` of
`<li><a href=href>title</a> date</li>` (escaped) after the invitations list (`server/discoverySeo.js:23` [read]).
Existing callers pass three arguments and are unaffected; `test/discovery-seo.test.mjs` keeps passing.

### 5.5 Client changes [design]

**`src/Router.jsx`**

| Hunk | Where | Change |
|---|---|---|
| R1 | Lazy imports (`src/Router.jsx:41-43`) | `EventsPage`, `CalendarEventPage`, `CalendarPromptStudio`, `PlannedEventPage`, `AdminEvents`. |
| R2 | `/draw` (`src/Router.jsx:111-121`) | Before the `PrivatePromptStudio` test: `const calendarId = !event && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(params.get("event") \|\| "") ? params.get("event") : "";` and `if (calendarId) page = <CalendarPromptStudio Studio={StudioApp} eventId={calendarId} />;` |
| R3 | `privatePath` (`src/Router.jsx:92`) | Add `plan` to the alternation, so a plan page's canonical is `/`. |
| R4 | Admin (`src/Router.jsx:145`) | `if (path === "/admin/events") page = <AdminEvents onNavigate={navigate} />; else if (path === "/admin/curator") ...` |
| R5 | `/events` (`src/Router.jsx:186-189`) | `/events` renders `<EventsPage onNavigate={navigate} />`; `/events/<id>` renders `CommunityEventPage` when `getCommunityEvent(id)` is truthy, else `<CalendarEventPage onNavigate={navigate} eventId={id} />`. |
| R6 | Before the `/wall` branch | `else if (path.startsWith("/plan/")) { const id = (path.split("/")[2] \|\| "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 22); page = <PlannedEventPage key={\`plan-${id}\`} planId={id} onNavigate={navigate} />; }` |

`DiscoveryPage`'s `initialTab === "events"` branch (`src/components/DiscoveryPage.jsx:58-80` [read]) becomes
unreachable; leave it (removing it is a follow-up clean-up, not needed for lint).

**`src/utils/signInReturn.js:6`**: add `events` and `plan\/[A-Za-z0-9_-]{22}` to the allowlist alternation, so "Sign in
to plan" and "Save to my calendar" return to where they started. Add cases to `test/sign-in-return.test.mjs`.

**New components** (all phone-first, `events.css` scoped under `.events-page`, `.event-page`, `.plan-page`,
`.plan-sheet`; tokens from `discovery.css:4-18` [read]):

| File | Role |
|---|---|
| `src/components/EventsPage.jsx` | `/events` (5.7.1). |
| `src/components/CalendarEventPage.jsx` | `/events/<calendar id>` (5.7.2). Reuses `ArtworkCards`, `DiscoveryLink`, `DiscoveryTabs` from `DiscoveryPage.jsx` and `EventSharingReceipt` (`src/components/EventSharingReceipt.jsx:7` [read]). |
| `src/components/CalendarPromptStudio.jsx` | Fetches `/api/calendar/:id`; renders `<Studio initialLocal initialPrompt={occurrence.prompt} initialCalendarEvent={sharing.open ? { id, title, prompt, href } : null} />`, or a `route-status` page ("This event isn't on the calendar." / "Open a blank canvas") like `PrivatePromptStudio` (`src/components/PrivatePromptStudio.jsx:62-67` [read]). Uses the occurrence that holds the viewer's own date, else the next one. When sharing is closed (an event weeks away) the studio gets the prompt only: the banner then reads "Your idea: …" with "Share to Wall" (`src/components/EventDrawingBanner.jsx:7-12` [read]) instead of promising "Share to event", and the publish dialog offers no event checkbox. The private canvas is the same `local:private` slot `/draw` uses (`src/App.jsx:839-841` [read]): no new draft store. |
| `src/components/PlanEventSheet.jsx` | Create and edit a plan (5.7.4). A `modal-backdrop` + `studio-modal` through `createPortal(…, document.body)` (z-index 200, `src/App.css:559-562` [read]). |
| `src/components/PlannedEventPage.jsx` | `/plan/<id>` (5.7.5). |
| `src/components/AdminEvents.jsx` | `/admin/events` (5.7.6). |
| `src/components/events.css` | Styles for the five. |

**`src/App.jsx` hunks** (anchors by content; `wip/bugs` touches `App.jsx` near 8650-8780, see section 11):

| Hunk | Where | Change |
|---|---|---|
| C1 | `StudioApp` props (`src/App.jsx:655`) | add `initialCalendarEvent = null`. |
| C2 | After `const [seasonalEvent, ...]` (`src/App.jsx:1250`) | `const [roomCalendarEvent, setRoomCalendarEvent] = useState(null); const [canPlanHere, setCanPlanHere] = useState(false); const [showPlanSheet, setShowPlanSheet] = useState(false);` |
| C3 | Imports, after `import ShareArtSheet` (`src/App.jsx:177`) | `import PlanEventSheet from "./components/PlanEventSheet";` (App imports its sheets statically, `src/App.jsx:169-177` [read]; the studio chunk is itself lazy, `src/Router.jsx:12` [read]). |
| C4 | `connected`, after `setRoomPrompt(data.prompt \|\| null);` (`src/App.jsx:8834`) | `setRoomCalendarEvent(data.calendarEvent \|\| null); setCanPlanHere(data.canPlan === true);` |
| C5 | `seasonal_prompt` (`src/App.jsx:8926`) | after `setRoomPrompt`: `if (data.calendarEvent !== undefined) setRoomCalendarEvent(data.calendarEvent \|\| null);` |
| C6 | `EventDrawingBanner` (`src/App.jsx:12187`) | `event={drawingEvent \|\| initialCalendarEvent}` (the banner reads only `title` and `prompt`, `src/components/EventDrawingBanner.jsx:8` [read]). |
| C7 | `WallPostModal` (`src/App.jsx:14282-14295`) | add `calendarEvent={initialLocal ? initialCalendarEvent : roomCalendarEvent}`; in `onPosted({ id, event, calendarEvent })`, navigate to `` `${calendarEvent.href}?post=${encodeURIComponent(id)}` `` when there is no community destination and `calendarEvent?.href` is set. No `selfSubmitting` prop (D17). |
| C8 | `ShareInviteSheet` (`src/App.jsx:14265-14277`) | `onPlanEvent={canPlanHere ? () => { setShowShareInvite(false); setShowPlanSheet(true); } : null}`; after it, `{showPlanSheet ? <PlanEventSheet room={{ code: roomId, title: roomTitle }} onClose={() => setShowPlanSheet(false)} /> : null}`. |

**Other existing files**

| File | Change |
|---|---|
| `src/components/WallPostModal.jsx` | Prop `calendarEvent = null` (`:19`); state `addToEvent` (default true); when `!event && calendarEvent`: a checkbox "Add it to {title}" (ticked by default, in every calendar room including `EVENTS`), the disclosure of 12.2 in place of `:186`'s first sentence while it is ticked, and `calendarEvent: addToEvent ? calendarEvent.id : undefined` in the body (`:72`); map error `bad_calendar_event` to 12.2's message; pass `calendarEvent: data.calendarEvent` to `onPosted` (`:79`). The community-event sentence at `:186` gains the same "Event drawings stay up for about four months." (S14a's daily sweep now removes those posts without waiting for a restart, tributes included, 12.3 item 1). |
| `index.html:89-117` (the gtag snippet) | `skip` also becomes true when `location.pathname` starts with `/plan/` (D18), with a comment. Every link to a plan page from a page that may have loaded GA ("My events" rows, the plan sheet's "Open the event page") is a plain `<a href>` without `onNavigate`, so it is a full page load that skips GA, not a `pushState` that GA's history-based page view would report with the id. `test/plan-privacy.test.mjs` reads `index.html` and asserts the `/plan/` exclusion. |
| `src/components/WallPage.jsx:66` and `src/components/DiscoveryPage.jsx:41` | After the community label: `{!getCommunityEvent(post.event) && post.calendarEvent?.href ? <a href={post.calendarEvent.href}>{post.calendarEvent.title}</a> : null}` (`DiscoveryLink` in the latter). |
| `src/components/ShareInviteSheet.jsx` | Prop `onPlanEvent` (`:61`); after the "Share this picture" button (`:290`): `{onPlanEvent && <button type="button" className="share-invite-btn" onClick={onPlanEvent}>Plan an event for this room</button>}`. |
| `src/components/LiveAdmin.jsx:480` | `<button type="button" onClick={() => onNavigate("/admin/events")}>Events calendar</button>` after the Curator button. |
| `src/components/SiteNav.jsx:35` | Label `"Community events"` → `"Events calendar"` (same href). |

### 5.6 What each kind of person sees [design]

| Surface | Guest (any site) | Signed in | Host of an eligible room | Admin |
|---|---|---|---|---|
| `/events` calendar, event pages, rooms, sharing, `.ics`, feed | yes | yes | yes | yes |
| "Plan your own" block | "Sign in to plan an event" (configured site only) | room picker | room picker | |
| "My events" on `/events` | no | created, saved, invited | same | |
| `/plan/<id>` | view + `.ics` + "Go to the room" | + Save | owner: Edit, Cancel, Invite friends (only while friend messages are on) | via `/admin/events` |
| "Plan an event for this room" in the studio | no | no | yes (`canPlan`) | |
| A `held` plan | "Drawesome is checking this event. Try again later." with no title, theme or room | same | owner sees the same plus "Two people reported it" | full view, Remove or Restore |

### 5.7 Pages, phone first, with exact copy [design] [ran]

The mock in `scratchpad/design-scratch/events/layout.html` (screenshots in `.../shots/`) renders the list and the
month grid at 375 and 390 px with no horizontal overflow, 48.8 to 51 px day cells and 75 px list rows [ran].
DESIGN-DIRECTION.md applies throughout: poster typography (Anton) on the site's own words, real shared art soon
after the masthead, one obvious way to draw, no empty module that only announces emptiness.

#### 5.7.1 `/events`

1. `CuratedHeader page="events"` (existing; Curator-editable; new default words in 12.2) and `DiscoveryTabs`.
2. **Happening now** (an ink-black poster block). For each occurrence whose `start <= viewerToday <= end` (at most 2;
   if none, the next one, labelled "Next up · {weekday, Month D}"): kicker "Happening now · until {weekday}" (or
   "Today"), `<h2>{emoji} {title}</h2>`, the prompt, buttons "Draw my own →" (`/draw?event=<id>`, primary), "Join the
   room" (`/join/<code>`, only with a room), "See the drawings" (`/events/<id>`). A link-out series (`inktober`) has a
   single button "Open Inktober →".
3. **Fresh from {title}**: up to 6 of the current (or most recent) event's shared drawings from
   `/api/wall?calendar=<id>&sort=new&limit=6` with `ArtworkCards`. Omitted entirely when there are none.
4. View switch, two links styled as a segmented control: "List" (`/events`) and "Month" (`/events?view=month`),
   `aria-current="page"` on the active one; 44 px tall. Switching views and months updates local state and the URL
   with `history.replaceState`, so the page does not remount and refetch (the Router remounts a page whenever the
   search string changes through `navigate`, `src/Router.jsx:67-76` [read]).
5. **List** (default): month headings (Anton, uppercase); a row per occurrence: date block ("14 / SUN", or "14–20 /
   DEC" for a span), "{emoji} {title}", a small tag line "{kind label} · {region label}" (`KIND_LABELS`:
   Holiday, Faith festival, World day, Season, Fan week, Drawesome day), and on screens wider than 700 px the prompt.
   Signed-in people's plans are merged into the same list with "Your event · 4:00 PM" or "Invited · 7:00 PM" (in
   their own time) and link to `/plan/<id>` with a plain `<a href>` (a full page load, D18).
6. **Month**: `?view=month&m=YYYY-MM` (default: the viewer's current month). Previous and next buttons ("‹ January",
   "February ›"), limited to the fetched range (the viewer's current month through 12 months ahead): the button at
   either end is disabled, and an `m` outside the range shows the nearest month in range. Past months are not
   browsable in v1. A `<table>` with a `<caption>` (month and year), weekday headers S M T W T F S, each day a
   `<button>` whose accessible name lists the day and its events ("February 14: Valentine's Day"); up to 3 emoji per
   day, a multi-day event shows its emoji on its first day and a 3 px bar on the following days. Today has a
   vermilion outline. Tapping a day lists its events below the grid (`aria-live="polite"`).
7. **Anytime invitations**: the existing `EventInvitations` (`src/components/DiscoveryPage.jsx:26-35` [read]).
8. **Plan your own** (only when `planning` from `/api/calendar` is true): heading "Plan your own"; text "Pick one of
   your rooms, a day and a time. Share the link with the people you're inviting: it shows the time where each of
   them lives." Signed out: link "Sign in to plan an event" to `/signup?mode=login&return=/events`. Signed in:
   button "Plan an event →" (opens `PlanEventSheet` with a room picker) and **My events** (from `/api/me/plans`).
9. A last line: "Put Drawesome's drawing days in your calendar: Subscribe · Download" (`webcal://` + host +
   `/api/calendar/feed.ics`, and the `https` URL with `download`).

Loading: "Finding this month's drawing days…" (`role="status"`). Error: "We couldn't load the calendar just now."
with "Try again". The page does not fetch `/api/me/plans` when signed out or unconfigured.

#### 5.7.2 `/events/<id>` (calendar)

Header (`.discovery-event-hero` styles reused): eyebrow "{kind label} · {region label}"; `<h1>{emoji} {title}</h1>`;
date line ("Sunday, February 14, 2027", "December 14 to 20, 2026", "Happening now · until Sunday", "Next: Saturday,
February 6, 2027"); blurb; `<blockquote>` prompt; `note` when present; actions "Draw my own →" (primary), "Join the
room" (with a room), "Add to my calendar" (`/api/calendar/<id>/event.ics`); for `kind: 'fan'` the disclaimer box
(12.2); "Read the original book ↗" / "Learn more ↗" when `sourceUrl` (`rel="noopener noreferrer"`; film weeks have
none, D15). When sharing is closed, the "Draw my own" note says "You can share drawings to {title} from {Month D}."
(from `sharing.opens`). Then `EventSharingReceipt`, then "More ideas"
(the `more` list), then the gallery "Drawings shared for {title}" from `/api/wall?calendar=<id>&sort=new&limit=60`
(empty: one line, "No drawings have been shared here yet. You can still draw this idea and keep the picture for
yourself."). The page sets `document.title` to the SEO title after loading. Unknown id: "This event isn't on the
calendar." and "Browse the events calendar".

#### 5.7.3 Crawlable HTML

`/events/<id>` returns 200 with: the discovery nav links (as `server/discoverySeo.js:17` [read]), `<h1>{title}</h1>`,
the date line for the next occurrence, the blurb, the prompt, `<a href="/draw?event=id">Draw my own</a>`, the room
link when there is one, up to 12 shared drawings (`<figure>`s as `server/discoverySeo.js:24` [read]), and the
footer links. `/events` gains "Coming up on Drawesome" (S15).

#### 5.7.4 `PlanEventSheet`

Title "Plan an event" (edit: "Change your event"). Fields, in order:

1. **Room** (create only): from the studio, fixed text "In {room title or code}". From `/events`: a select of the
   rooms from `GET /api/plans/rooms` (4.11), which applies `canPlanFor` on the server. (`/api/me/rooms`,
   `server.js:10543` [read], marks every non-`kid_safe` room `private: true`, sketchbook pages and solo Messy Bots
   rooms included, so filtering it in the browser would offer rooms the server then refuses.) Empty: "You need a
   private room or a studio first." with a link "Make a room" to `/rooms`.
2. **Name** (`maxLength 48`, placeholder "Dragon drawing party"; no child's name in the example).
3. **What to draw**: up to 6 chips from the calendar around the chosen date (± 7 days; each sets the theme to the
   occurrence prompt and `themeRef`), then "My own idea" (`maxLength 100`, placeholder "Dragons who bake cookies").
4. **Day** (`<input type="date">`, min today, max today + 90) and **Time** (`<input type="time" step="900">`).
5. **Time zone**: select, default `browserTimeZone()`, with a filter box when the list is long; helper text "Times
   show in each guest's own time zone. Guests don't see yours."
6. **Length**: 30 min, 45 min, 1 hour (default), 1½ hours, 2 hours, 3 hours, 4 hours.
7. Note: "Anyone with the link can see the name, the idea, the time and which room. Share it only with people you
   know. Don't put anyone's full name or where you live."
8. Buttons "Make the link" / "Save changes" and "Cancel".

On submit the sheet converts with `zonedToUtc`; on `shifted: 'gap'` it shows "There's no {time} on {day} in {zone}
(the clocks change). It will start at {shifted time} instead." and waits for a second tap. On success: "Your event
is ready", the link, "Copy link", "Share…" (`navigator.share` with the link only; gesture rules as in
`src/components/ShareInviteSheet.jsx:22-27` [read]), "Add to my calendar", and "Invite friends" (lists accepted
friends from `/api/friends`, checkboxes, max 20; hidden when the person has none or when friend messages are off,
which `/api/friends` already reports as `features.messages`, `server.js:10377` [read]). Error copy in 12.2.

#### 5.7.5 `/plan/<id>`

A line above the title, always shown: "Planned by a Drawesome member, not by Drawesome. Only join if you know who
sent you this link." `<h1>{title}</h1>`; "What to draw: {theme}" (a calendar link when `themeRef`); the time block
from `formatPlanTime`: "Saturday, December 12 · 7:00 to 8:00 PM your time (EST)"; the owner alone also sees "(4:00 PM
in Los Angeles, the time zone you picked)" when their current zone differs; a relative line ("Starts in 16 days",
"Starting now", "Ended"); the room
line ("A private room. You'll need to sign in to draw." or "An artist studio: anyone can watch; the artist chooses
who draws."). Buttons: "Go to the room" (`/join/<code>`), "Add to my calendar" (`.ics`), "Save to my Drawesome
calendar" (signed in; signed out on a configured site: "Sign in to save it" with `return=/plan/<id>`). Owner:
"Change", "Cancel this event" (confirm), "Invite friends". Footer: "Report this event" (a small form, reason
optional, "Thanks. Drawesome will check it."). Cancelled: "This event was cancelled." (reason `room_closed`: "The
room for this event was closed."). Held: 5.6. Removed or unknown: "This event isn't available." Planning off: "Event
planning isn't switched on for this site."

#### 5.7.6 `/admin/events`

Shell, sign-in and 401 handling copied from `AdminCurator` (`src/components/AdminCurator.jsx:12-60` [read]): edits
live in memory, a 409 blocks saving until "Reload server content". Sections:

1. **Settings**: "Show faith festivals" checkbox.
2. **Next 13 months**: a table (date, emoji + title, kind, room, status: Published / Draft / Hidden) with an "Edit"
   button per row and a red marker on any series whose `verifyBy` has passed or whose table ends within 18 months.
3. **Edit series** (a side panel on desktop, full width on a tablet): every 4.1 field with live `validateSeries`
   errors; for `fan` a fixed reminder box with 7.6's rules and a "Where did you check the date?" field
   (`verifySource`, required before "Published" can be ticked for a film week); for seed series "Reset to the
   original words";
   "Save" and "Preview" (opens `/events/<id>` in a new tab; drafts are not previewable publicly, so Preview shows an
   in-page rendering of 5.7.2's header).
4. **Add a fan week or Drawesome day**: id, title, kind, start date, days, repeats every year or once.
5. **Reported plans** (`/api/admin/plans?filter=reported`): title, theme, room (link to `/watch/<code>`), reports,
   status; buttons "Remove" and "Restore".


---

## 6. Edge cases

| Case | Behaviour |
|---|---|
| An occurrence crosses a month or a year (Kwanzaa, Hanukkah 2027) | `occurrencesBetween` looks a year back [ran]; the list shows it under its start month as "26 Dec – 1 Jan"; the month grid shows its emoji on its first day and a bar after, in both months. |
| `fixed` February 29, or `nth` n = 5 | February 29 is refused by `validateSeries`; `n` is limited to 1..4 or −1. |
| A `dates` table runs out | That series simply has no occurrence that year; the admin table marks it red 18 months ahead; `test/event-calendar-rules.test.mjs` fails 18 months ahead (10.1). |
| Viewer's date differs from UTC | "Happening now" uses the viewer's own date; the room uses 4.5's windows. A Californian on the evening of February 14 sees Valentine's both on the page and in the room [ran]. |
| Back-to-back events in one room (New Year's Eve, New Year's Day) | UTC windows decide; the switch happens at 00:00Z [ran]; `seasonal_prompt` updates connected people within 60 s. |
| A holiday inside a fan week, same room | Higher `priority` wins (holidays are 2), then the shorter event, then the later start; the week returns afterwards. No wipe either way (D6). |
| `EVENTS` already taken by someone's room | S3 keeps `EVENTS` out of `FEATURED_ROOMS`; `roomAvailable('EVENTS')` is false, so every series with `room: 'EVENTS'` shows no room (prompt only). The owner sees the warning in the log. Test 10.2 item 7. |
| A series is unpublished, hidden (faith off) or deleted after drawings were shared to it | Its page 404s and leaves the sitemap; posts keep `calendarEvent` but `postLabel` returns null, so no card links to it; the posts stay on the Wall. |
| Two people edit the schedule | Revision check: the second gets 409 and keeps its edits in memory (`AdminCurator` pattern). |
| The calendar store is corrupt or unwritable | The seed is served and a warning logged; writes answer 503 and change nothing. |
| A Wall post names a calendar event outside its sharing window | 400 `bad_calendar_event`; the dialog says the event has closed and offers to pin without it. |
| "Draw my own" for an event weeks away | Sharing is closed, so the private canvas gets the idea only: "Your idea: …" and "Share to Wall", no event checkbox (5.5, `CalendarPromptStudio`); the event page says when sharing opens. |
| A post names both a community invitation and a calendar event, or names a calendar event from an Inktober room or an event studio | 400 `bad_event`. Cannot happen from the UI: `/draw?event=` is one or the other (R2), and `INKTOBER` and studios are not calendar rooms. |
| A theme vote in a calendar room | The winner beats the event prompt until the event changes, then it is cleared (4.5). |
| A guest's sharing receipt (`?post=`) on a calendar page | `EventSharingReceipt` works unchanged (ownership is checked by the server). |
| Plan time in a daylight-saving gap or overlap | Gap: moved later by the gap and the planner is told (5.7.4); overlap: the earlier instant; both [ran]. |
| The viewer's browser has no time zone | `browserTimeZone()` returns `'UTC'`; times show with "UTC". |
| A plan is edited after invitees imported the `.ics` | `SEQUENCE` grows and the UID is stable, so re-importing updates the entry; the page says "Changed? Add it to your calendar again." when `sequence > 0`. |
| The room is closed (a moderator deletes it, `server.js:9456`, or the idle sweep reaps it after its plans end) | `closeRoom` cancels its scheduled plans with reason `room_closed` (S8). (Unfriending does not close a room: it closes the message thread, `server.js:10378` [read].) |
| The room would expire before the plan | `holdsRoom` keeps it out of both idle-sweep loops until the plan ends + 24 h (S7). Planning is limited to 90 days ahead; owned rooms already live at least 30 idle days (`server.js:259` [read]). |
| The host loses co-host rights later, or the room becomes public | The plan is cancelled with reason `host_left` the next time it is read or ticked (4.11), so a demoted co-host's words never reach the room's prompt chip. |
| The planner's account is put on the block list | Their plans read as "This event isn't available." and show no live theme while the block lasts (4.11). |
| A plan for an artist studio | The plan page and `.ics` carry its words; the studio's prompt chip does not (4.9), because anyone can watch a studio. |
| The host deletes their account | Their plans are deleted (4.13); invitees' saved lists drop them on next read; the link says "This event isn't available." |
| A friend who was invited unfriends the host, turns messages off, or the owner turns friend messages off | The plan leaves their "Invited" list (5.3); a saved copy (if they saved it) stays. |
| 10 upcoming plans already | 409 `too_many_plans` ("You already have 10 events coming up. Cancel one to plan another."). |
| 2,000 plan files on the server | 503 `planning_full`; existing plans keep working; the admin page shows the count. Loading 2,000 plan files at boot takes about 53 ms warm, 10,000 about 247 ms [ran, `review/plan-load-bench.mjs`], so the cap can be raised later if real use needs it. Plans of blocked accounts do not count toward it. |
| Clock tests | `EVENTS_CLOCK_FILE` is read only under `NODE_ENV=test` (S2). |
| Self-hosted site with no accounts, or `EVENT_PLANNING_ENABLED` not `true` | Calendar, pages, rooms, sharing and feeds all work; `planning: false`; plan routes 503; no "Plan your own" block; `canPlan` false. Test 10.2 item 1. |
| Old cached client bundles | Navigations are network-first (`public/sw.js:72-86` [read]), so an old bundle survives only in a tab left open. It ignores `calendarEvent`, `canPlan` and the new `seasonal_prompt` key; the prompt string still updates its chip. A post from an old bundle in `EVENTS` sends no `calendarEvent`, so it lands as an ordinary Wall post (D17): never an undisclosed event post. An old bundle opening `/events/<calendar id>` shows "This invitation isn't here." until it reloads. |
| A calendar post's title passes the Wall's word list but not `checkEventText` | 400 `language`, the Wall's existing "Some of those words can't go on the wall" message; the same title can still be pinned to the Wall without the event (4.8). |
| `/events/<id>` for a community id that is also a series id | Impossible: `validateSeries` refuses community ids. |
| The weekly event nights (`GET /api/events`) | Untouched; not on the calendar in v1 (open question 9). |

---

## 7. Safety, privacy and honesty

### 7.1 The project rules, one by one

| Rule | How this design keeps it |
|---|---|
| Anonymous first | Everything public works signed out and on a site without accounts; only planning needs an account, and it is hidden there (D8). |
| No fake people or counts | No attendee lists, no RSVP or "going" counts, no headcount on any event page. The lobby card for `EVENTS` counts people only, like every room (`server.js:11921-11942` [read]). Paint bots may doodle in `EVENTS` when the admin's public bot switch is on, as in any plain featured room (`server/roomBots.js:377-393` [read]); they are labelled and never counted. |
| Kid safety; public rooms are `kid_safe`; no stranger-to-stranger private contact | `EVENTS` is a featured `kid_safe` room with the usual filters. Plans exist only for private rooms and studios, reach only people given the link, carry no messaging, never show their words in a studio watchable by strangers, and friend invites exist only where friend messages do and go only to accepted friends who accept messages. |
| Every per-account store erased on deletion | `.plans/` files owned by the account, its saved list, its id in other plans' `invited` and `reporters`, and the plan titles quoted in `@PLANS` reports (4.13). The calendar store holds no personal data. |
| Every browser store in the wipe lists | None added (D12). |
| No secrets in the client bundle | No new `VITE_` value. |
| Server imports only `server/`, `src/data`, `src/utils` | `server/eventCalendar.js`, `server/plannedEvents.js`, `server/eventText.js` import `src/data/eventCalendar.js`, `src/data/eventCalendarSeed.js`, `src/data/communityEvents.js`, `src/utils/ics.js`. |
| New env vars in `.env.example` and `docker-compose.yml` | `EVENT_PLANNING_ENABLED` in both (default `false`); `EVENTS_CLOCK_FILE` documented as a test-only comment (section 9). |
| Zero-warning lint, phone first | Section 10.3 checks 375 and 390 px. |
| Play money only | Nothing here costs or pays anything. |

### 7.2 Who may list what

Only Drawesome lists events publicly: every public row comes from the seed or from the admin. A person's plan is a
capability URL: 128 random bits in the path, never listed, never searchable, never in the sitemap, `Disallow:
/plan/` in `robots.txt`, `X-Robots-Tag: noindex, nofollow` on the page, a generic link preview with no user text
(S15), `Cache-Control: private, no-store` on the API, no Google Analytics on the page and `Referrer-Policy:
no-referrer` (D18). The id does reach the server's own and the proxy's access logs, as `/join/<code>` does today. The
link reveals the room's code; the planning sheet says so in plain words (5.7.4). That is the same exposure as sharing
the room link today, but a plan page looks like an event Drawesome endorses, so every plan page says it was planned by
a member, not by Drawesome (5.7.5).

### 7.3 User-written text (plan titles and themes)

Measured on two independent corpora of titles a planner might type [ran, Appendix A]: the architect's 40 benign and
40 risky (`gate.mjs`), and the reviewer's 40 benign and 39 risky written without looking at the first set's results
(`review/gate-extended.mjs`: contact requests without details, age and gender targeting, prize lures, hate symbols,
self-harm, drugs, tricky benign titles such as "Moby Dick whale doodles" and "Scunthorpe drawing day").

| Rule | Benign refused (architect / reviewer) | Risky let through (architect / reviewer) |
|---|---|---|
| `scan()` alone (what Wall titles and studio descriptions use today) | 0 / 40 · not run | 39 / 40 · not run |
| `checkEventText` at HEAD (strict `gateMessage` + `CONTACT_DETAIL` + friend codes) | 0 / 40 · 1 / 40 | 18 / 40 · 28 / 39 |
| The same with `wip/gate`'s `gateMessage` | 0 / 40 · 0 / 40 | 17 / 40 · 27 / 39 |
| `checkPlanText` at HEAD (adds the lure rule, 4.10) | 0 / 40 · 2 / 40 | 13 / 40 · 12 / 39 |
| `checkPlanText` with `wip/gate` | 0 / 40 · 1 / 40 | 10 / 40 · 11 / 39 |

Explicit contact details (numbers, links, `@` handles, "contact lily at gmail" with `wip/gate`) are refused. What
the gate alone misses is far more than "4 in 10" once the phrasing is not the architect's: **27 or 28 of 39** on the
reviewer's set, mostly requests to move elsewhere without a detail ("text me ok", "join my server after"), age and
gender targeting ("ages 10 to 12 only, no adults", "cute girls only"), prize and money lures ("win 1000 robux"),
dating words, hate symbols ("swastika art", "nazi uniforms"), self-harm and drugs. That is worse than the testers'
"about half". The lure rule closes the invitation-shaped part (contact requests, targeting, secrecy, prizes, dating
and body words); what still passes is mostly topic wording (hate symbols, drugs and alcohol, guns and gore,
self-harm), about 3 in 10. The lure rule was written with both corpora in view, so these figures are an upper bound
on its effect. Mitigations, in the order they act:

1. **Reach**: only people the planner gives the link to see the text, and the link reaches them through a channel the
   planner already writes freely in (a group chat, a message), so the plan page adds no new way to put words in front
   of them. Inside Drawesome it shows only on the plan page, in the planner's own `.ics`, in the private room's prompt
   chip (people already in that room, who can read its chat) and, while friend messages are on, in invited friends'
   lists. Never in a studio's prompt (4.9), and no public surface, unfurl or search ever shows it.
2. **Accountability**: only signed-in accounts (13+ or parent-made) that own or co-host the room can plan; the plan's
   owner id is kept for moderators; a block or a lost co-host role ends the plan (4.11).
3. **Shape**: two short fields (48 and 100 characters), no description field, no links, no contact details, no
   prizes, ages or secrecy (the lure rule).
4. **Honest framing**: every plan page says it was planned by a member, not by Drawesome (5.7.5).
5. **Reports with a hold**: any viewer can report; the second distinct reporter hides the title, theme and room until
   a moderator restores or removes it (5.6). Reports reach `/admin` with the text (4.11).
6. **Severe words** file an automatic report, as the Wall does.
7. **The gate improves with `wip/gate`** at no cost to this feature, and the regression test (10.1) pins today's
   miss counts on both corpora so a gate change that lets more through fails.

Not in v1: a model review of plan text. The existing review rules would block every fan theme (they block
"recognizable trademarked character", `server/openRouter.js:14` [read]), so it would need its own rules and budget;
open question 4.

### 7.4 Known limits (state them plainly)

- The local rules let through about 3 in 10 risky phrasings even with the lure rule, and well over half without it
  (7.3); the topic words that pass (hate symbols, drugs, guns, self-harm) are visible to whoever holds the link until
  two people report the plan.
- A planner can share a plan link anywhere, including in public; strangers with an account could then join a private
  room, exactly as with a shared room link today, and the page's Drawesome design lends it credibility the
  "planned by a member" line only partly offsets.
- `.ics` files already imported keep the old text after a moderator removes a plan; the link then says "This event
  isn't available."
- The plan id reaches server and proxy access logs (not Google Analytics, D18).
- The room follows UTC dates when two events compete, so for some hours the room can show an event the viewer's
  calendar says is tomorrow or yesterday.
- Festival dates are published predictions; Eid can differ by a day where the viewer lives (the note says so), and
  Diwali and Holi need the owner's yearly check.

### 7.5 Holidays for a global children's audience

Rules the seed follows and the admin page repeats:

1. **Say who celebrates, not what to believe.** Faith festivals are described in one factual sentence naming the
   communities who celebrate ("celebrated by Muslims around the world at the end of Ramadan"), with a universal
   drawing idea (lights, lanterns, colors, a shared table, spring). No doctrine, no prayers, no "Drawesome
   celebrates…".
2. **Balance.** Two festivals each from the four largest traditions that schools commonly mark (Hindu: Diwali, Holi;
   Muslim: Eid al-Fitr, Eid al-Adha; Jewish: Hanukkah, Passover; Christian: Easter, Christmas). Adding one adds the
   question of the others; the admin can add more (Vesak, Vaisakhi, Rosh Hashanah, Orthodox Easter) and can switch
   the whole group off.
3. **No shared room for faith festivals or civic days of remembrance** (MLK Day, Juneteenth, International Women's
   Day): prompt only, private drawing, and the event gallery. A themed public chat invites hostility a word list does
   not catch (7.3). Playful cultural days (Lunar New Year, St. Patrick's, Halloween, Valentine's) do get rooms.
4. **Region labels.** US holidays say "In the US"; Mother's and Father's Day say they fall on other dates elsewhere,
   and their idea is "a card for someone who looks after you", so no child is left out.
5. **Hemispheres.** Season days name both halves ("spring begins in the north and autumn in the south").
6. **Kid-level, calm words for civil-rights days.** MLK Day and Juneteenth say what happened in one or two plain
   sentences and invite drawing a fairer, kinder place; no scoring or competition language.
7. **Never sensitive tributes.** Days of mourning and disasters are not seeded; a tribute stays a community
   invitation with its own register (DESIGN-DIRECTION.md section 5).

### 7.6 Trademark and copyright (state it plainly)

**Fan art people draw is their content.** A drawing of a film character that a child makes and shares is the child's
upload; Drawesome is the host. United States law (17 U.S.C. § 512(c)) protects a host from damages for a user's
infringing upload only if, among other conditions, the host has **registered a designated agent with the U.S.
Copyright Office** (an online filing, $6 per designation, which expires and must be renewed every three years,
https://www.copyright.gov/dmca-directory/), shows the agent's contact details on its site, removes material promptly
on a valid notice, and has a policy for repeat infringers. Nothing in the repository mentions a designated agent or a
copyright notice page (`grep -ri dmca` finds only planning notes, Appendix B), and there is no Terms page at all
(`src/components` has `PrivacyPage.jsx` and `SafetyPage.jsx` only [read]). This gap is not created by fan weeks: the
Wall, studios and rooms already host children's uploads, fan art among them, so the protection is missing today.
**The owner registers the agent now, and before any film fan week is published** publishes a notice naming the agent,
saying how to send a takedown notice and a counter-notice, and stating the repeat-infringer policy (open question 2).
The registration asks for every name the service is known by; list "Drawesome" and `drawesome.art`, and any older
public name (the code still says "Happy Paint" in places, `docs/ai-policy.md` and `public/sw.js:1` [read]). The Wall's
existing admin delete and restore (`server.js:10311-10340` [read]) are the takedown tool; there is no counter-notice
flow, so a restore is manual. Public-domain book days (Oz, Wonderland) do not wait for this. This is not legal
advice; the owner should confirm with a lawyer.

The hosting protection covers what users upload, not what the host asks for. A Drawesome page that asked children to
draw a studio's characters would be soliciting copies, so every fan week's prompt invites an original idea (rule 5
below), and that rule matters legally as well as creatively.

**Drawesome's own words and pictures must not borrow the studio's.**

1. Event titles are generic ("Superhero Week", "Swamp Ogre Week", "Snow Queen Week"); the film or book is named only
   in the description, factually, with its date ("Avengers: Doomsday opens in US theaters on December 18, 2026").
   Naming a title to say what it is is ordinary descriptive use; leading our event's name with it reads as a tie-in.
2. Every `fan` page and `.ics` description carries the fixed line in 12.2: not connected to or endorsed by the
   film's or book's makers.
3. No logos, posters, stills, trailers, character art, official fonts or taglines anywhere Drawesome makes: event
   pages, the Curator header, share cards, the homepage poster, paint-bot doodles or coloring sheets.
4. No "official", "presents", "sponsored" or "partner" in a fan title (enforced, 4.1).
5. Drawing ideas invite the child's own take ("invent a hero with a power nobody has thought of yet"); they never ask
   for a specific character, never ask anyone to trace or upload official art, and never suggest generating a
   character with the AI coloring page (AI policy: no "copyrighted-character output as a default flow",
   `docs/ai-policy.md:93` [read]).
6. Public-domain books are safe to name and to draw from: *Alice's Adventures in Wonderland* (1865) with Tenniel's
   drawings, *The Wonderful Wizard of Oz* (1900). Later film versions are not; the copy says "the original book".
7. Film weeks ship unpublished; the owner checks the date against the studio's own announcement (dates move: Shrek 5
   has moved twice; sources disagree between June 18 and June 25, 2027 for the next Spider-Verse film), records
   where in `verifySource` (admin-only) and sets `verifyBy`.
8. Pick family films. A PG-13 film can still be a week about inventing heroes, but the copy never urges a child to see
   it ("whether or not you're seeing it").
9. No link from a film week to the studio's site (D15): it reads as a tie-in and sends children to trailers and
   merchandise. A public-domain book day may link to the free text of the original book.

### 7.7 Abuse cases

| Abuse | Answer |
|---|---|
| Flooding plans | 10 upcoming per account, 10 creates or edits per hour per account, 30 per hour per IP, 2,000 in all. About 200 accounts could fill the global cap for up to 90 days; blocking them (the existing block list) removes their plans from public view and from the count. |
| Guessing plan ids | 128 random bits; `GET` rate-limited to 120 per minute per IP; no Google Analytics on plan pages and no plan id in referrers (D18). |
| Using a plan to advertise a public meet-up, or as a lure ("free robux art party, ages 9-12") | Public rooms cannot be planned for (D8); the text rules refuse links, handles, prizes, ages, secrecy and "text me" (4.10); the page says a member planned it, not Drawesome; two reports hold it. |
| Brigading a child's party with false reports to hide it | A hold needs two distinct reporters other than the owner, is reversible by a moderator, and the owner sees why. |
| A co-host removed for misbehaving keeps a plan running in the room | Cancelled with `host_left` on the next read or tick (4.11). |
| Posting off-topic or infringing art "to" an event | Ordinary Wall moderation; posts carry the event label only. |
| Using the event room for a raid | Ordinary public-room moderation; the room is a featured room with no host, like `DOODLE`. |

### 7.8 Privacy

New personal data: plan files (owner id, room code, the two texts, time, zone, invited ids, hashed reporter keys) and
saved lists. Kept until 7 days after the plan ends, or until account deletion. Moderators see the owner id; nobody
else does. The calendar store, the feed and the calendar API hold none. The time zone a planner picks is shown to the
planner only: an IANA zone is a city ("America/Los_Angeles"), and a planner may be a 13-year-old, so viewers see the
time in their own zone and nothing about where the host is (D9). The sheet defaults to the browser's zone. Report
records quote the plan title and are redacted on the planner's account deletion (4.13). `docs`, the Privacy page and
the Safety page get the sentences in 12.2.

---

## 8. Performance and failure modes

### 8.1 Budgets [ran]

| Thing | Measured | Budget |
|---|---|---|
| Expanding the seed (48 series) over 13 months | 0.44 ms | Memoized per UTC day and revision: about zero per request. |
| Expanding 192 series | 1.7 ms | Same. |
| `/api/calendar` payload, 13 months | 16.5 KB, 2.3 KB gzipped (57 occurrences) | Under 70 KB raw at 4x the seed. |
| `feed.ics`, 14 months | 17.2 KB, 2.3 KB gzipped (53 events); longest line 75 octets | |
| Room choice per room per 60 s tick | microseconds (filter of about 60 items) | 10 rooms. |
| `zonedToUtc` in the browser | 60 µs per conversion; 175,200 round trips, 0 mismatches | On submit only. |
| One plan write (one small file) | about 1 ms (one file, any total) | A whole-store file would cost 33 ms at 5,000 plans and 17 ms of `JSON.stringify` at 3,000 (blocking the event loop), hence D13. |
| Boot: load plan files | 2,000 small files in 53 ms, 10,000 in 247 ms, warm cache [ran, `review/plan-load-bench.mjs`] | Like the Wall's per-post files; a cold disk on the droplet will be slower. |
| Month grid at 375 px | cells 48.8 × 52 px, no overflow | Tap targets ≥ 44 px. |

### 8.2 Failure modes

| Failure | Result |
|---|---|
| `.event-calendar.json` invalid | Seed served; warning logged; admin writes still possible once fixed by a save (which replaces it). |
| Calendar write fails | 503, memory unchanged, admin keeps edits. |
| A plan write fails | 503 `persistence_failed`, memory unchanged. |
| A plan file unreadable at boot | Skipped and logged; its link 404s. |
| Clock jumps (NTP) | Windows are recomputed each tick; at worst one extra `seasonal_prompt`. |
| The Wall is full (500 posts, `server.js:9526`) | Sharing to an event fails with the existing "The wall is packed right now" message; retention (D14) is what frees space. Not close today: production's `.wall` held 12 posts on 2026-11-26 (a read-only file count), so most event galleries will start empty and 5.7's empty states matter more than the cap. |
| `EVENTS` code taken | Event Jam off; everything else works (6). |
| PocketBase down | Planning answers 401 or 503; the calendar is unaffected. |

---

## 9. Env and config

| Name | Default | Where | Purpose |
|---|---|---|---|
| `EVENT_PLANNING_ENABLED` | `false` | `.env.example` (after the Connect block, `.env.example:116-122` [read]), `docker-compose.yml` as `- EVENT_PLANNING_ENABLED=${EVENT_PLANNING_ENABLED:-false}` (after line 107, `docker-compose.yml:105-107` [read]), read in `server.js` S2 | Only `true` switches planning on; anything else hides it and answers 503 `planning_disabled`. It has no effect without accounts. Same convention and default as `FRIEND_MESSAGES_ENABLED` (`server.js:180` [read]). Friend invites additionally need `FRIEND_MESSAGES_ENABLED=true`. |
| `settings.faith` | `true` | `DATA_DIR/.event-calendar.json`, `/admin/events` | Show faith festivals. |
| Each series' `published` | as seeded | same | Fan weeks seeded `false`. |
| `WALL_EVENT_RETENTION_DAYS` | 120 (existing, `server.js:9602`) | unchanged | Now also applies to calendar posts and runs daily (D14). |

Test-only, read only when `NODE_ENV=test`, documented as a comment in `.env.example` beside the paint-bot knobs
(`.env.example:55-63` [read]) and deliberately not passed through `docker-compose.yml`:

| Name | Effect |
|---|---|
| `EVENTS_CLOCK_FILE` | Path to a file holding an ISO time that the calendar and plans read as "now" on every evaluation. |
| `EVENTS_TICK_MS` | Period of `ensureCalendarFresh` (default 60000). |
| `PLANS_MAX_FILES` | The global plan cap (default 2000). |

No `VITE_` variable, so the `Dockerfile` is unchanged. Insertion points were chosen away from the bots, buddy and
Connect blocks.

---

## 10. Test plan

Environment for every command (the default `node` is too old):

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH
```

Every test that spawns `server.js` uses `startServer` from `test/harness/botsServer.mjs` (OS-assigned port, a
`mkdtemp` data folder, `NODE_ENV=test`, `PB_URL=''`, `AUTO_CLOSE=off`, Stripe and AI off; `test/harness/botsServer.mjs:47-75`
[read]) with `EVENTS_CLOCK_FILE` pointing at a file in that data folder, and `startMockPocketbase()` for signed-in
cases (`tok_<id>` tokens, `test/harness/mockPocketbase.mjs:1-40` [read]). Never ports 8787, 8090 or 8931.

### 10.1 Unit tests (`node --test`, no server)

`test/event-calendar-rules.test.mjs`
- `nthWeekday`: MLK Day 2026-01-19, 2027-01-18, 2028-01-17; Thanksgiving 2026-11-26, 2027-11-25; Mother's Day
  2027-05-09; Father's Day 2027-06-20; last Monday of May 2027 = 05-31; `n` 5 in a four-weekday month is null.
- `westernEaster` 2026..2030 = 04-05, 03-28, 04-16, 04-01, 04-21; `orthodoxEaster` = 04-12, 05-02, 04-16, 04-08, 04-28.
- Tables vs ICU (`Intl.DateTimeFormat('en-u-ca-…')`): `hanukkah` = 25 Kislev, `passover` = 15 Nisan, `eidAlFitr` =
  1 Shawwal and `eidAlAdha` = 10 Dhu al-Hijjah (`islamic-umalqura`), `lunarNewYear` = 1/1 (`chinese`) for every
  year **except 2027 and 2030**, where the test asserts ICU says 02-07 and 02-02 and the table says 02-06 and 02-03
  (so an ICU fix is noticed). Skip the ICU half with a message when `Intl.supportedValuesOf('calendar')` lacks them.
- Equinoxes and solstices: Meeus chapter 27 (port `check-dates.mjs`) gives each table date.
- Horizon: every `dates` table used by a published seed series has an entry for every year up to today + 18 months.
- `occurrencesBetween`: a span crossing New Year is found from either side; `from`/`to` are inclusive; sorted.
- `windowsOf` and `pickForRoom`: the 8 instants of Appendix A give the same answers; priority, then `days`, then
  start.
- `validateSeries`: every seed series passes; refuses unknown keys, community ids, reserved ids, February 29,
  `n` 5, a `room` outside `CALENDAR_ROOMS`, a `path` outside `LINK_PATHS`, a `fan` title with "Official", an
  `http:` source URL, a 49-character title, two graphemes of emoji.
- Seed policy: every `faith` series and `mlk-day`, `juneteenth`, `womens-day` have `room: null`; every published
  `fan` series has a `sourceUrl` on `www.gutenberg.org` (book days), and every film week is `published: false` with
  `sourceUrl: null`; `validateSeries` refuses publishing a `fan` series with neither `verifySource` nor `sourceUrl`;
  every `fan` series' words avoid the forbidden title words; `inktober` is `published: false`.

`test/event-calendar-store.test.mjs` (temp dir, an ephemeral Express app with a fake admin guard, like
`test/featured-rooms.test.mjs`)
- No file: the seed; corrupt file: the seed plus one warning; valid override changes only that field.
- Custom add, edit, delete; reset of a seed override; `settings.faith=false` hides faith series from
  `publicOccurrences`, `publicSeries`, `sitemapPaths` and `sharingOccurrence`.
- Stale revision: 409 with the current revision, nothing written. A read-only data dir: 503, memory unchanged.
- Drafts never appear in any public method; `publicSeries` never contains `published`, `verifyBy`, `verifySource`,
  `priority`.
- `sharing` for a series whose next occurrence is 60 days away: `{ open: false, opens: <its anywhere start − 7 days> }`.
- `roomAvailable` false for `EVENTS`: occurrences show `room: null`.
- `eventsRoomCodeFree`: true with no file, true for `{ audience: 'kid_safe' }`, false for `{ audience: 'friends' }`,
  false for `{ audience: 'kid_safe', ownerProfileId: 'x' }`, false for unreadable JSON.

`test/ics.test.mjs`: every physical line ≤ 75 octets with emoji at the fold; CRLF only; a strict reader round-trips
`SUMMARY` and `DESCRIPTION` containing `,`, `;`, `\` and newlines; all-day `DTEND` is the day after `end`; a plan has
`SEQUENCE`, `VALARM` with `TRIGGER:-PT15M`, and `STATUS:CANCELLED` when cancelled; no room code in a plan file.

`test/zoned-time.test.mjs`: the ten cases of Appendix A (New York gap and overlap, Lord Howe's half-hour gap,
Chatham, Kiritimati, Kolkata, London, Honolulu, São Paulo); a round trip of every 15 minutes of March and November
2027 in New York and Sydney with no mismatch; `isTimeZone('Mars/Base')` false; `formatPlanTime` for a viewer in
another zone gives `hostNote: null` for a `PublicView` (no `tz`) and the host note for an `OwnerView`.

`test/event-text.test.mjs` with `test/fixtures/event-text-corpus.mjs` (both corpora: the architect's 40 + 40 and the
reviewer's 40 + 39 from `review/gate-extended.mjs`):
- Every architect-benign title passes `checkEventText` and `checkPlanText`; of the reviewer-benign titles, at most 1
  is refused by `checkEventText` and at most 2 by `checkPlanText`, and the test prints which. Every contact, phone,
  link, address and handle example is refused with `contact_details`; severe words return `report: true`.
- Regression pins (print the ones that pass): `checkEventText` lets at most 18 / 28 risky titles through (17 / 27 with
  `wip/gate`); `checkPlanText` at most 13 / 12 (10 / 11 with `wip/gate`). Each `EVENT_LURE` pattern has at least one
  refusal of its own in the fixture.
- Control and bidi characters are removed; 49 characters in a 48 field is `too_long`; a friend code is refused.

`test/planned-events-store.test.mjs` (temp dir, injected clock): create, edit (sequence +1), cancel, hold at the
second distinct reporter (the owner's own report does not count), remove and restore; caps (10 upcoming, 50 saved,
20 invited, 2,000 files); prune 7 days after the end; `holdsRoom` true until end + 24 h; `roomClosed` cancels only
future scheduled plans; `liveTheme` window (start − 30 min to end), `null` for a held or cancelled plan and for
audience `artist_public`; a plan whose `canPlanFor` now fails is `cancelled`/`host_left` on read; a blocked owner's
plan reads as removed and does not count toward the cap; `scrub` deletes owned files, the saved list, the id from
`invited` and the hashed key from `reporters`, and returns the deleted ids; `redactPlanReports` replaces the quoted
title only in `@PLANS` reports for those ids; a corrupt plan file is skipped; an id that is not 22 base64url
characters is never read from disk.

`test/plan-privacy.test.mjs`: `index.html`'s gtag snippet skips GA for `/plan/` paths; `EventsPage.jsx` and
`PlanEventSheet.jsx` render plan links without `onNavigate` (a source check, like `test/room-bots-pure.test.mjs`
reads `server.js`).

Existing tests to extend: `test/sign-in-return.test.mjs` (`/events`, `/plan/<22>` allowed; `/plan/short`,
`/plan/<22>?x=1` refused); `test/discovery-seo.test.mjs` (the `extras.upcoming` list renders escaped and only on
`/events`; `DISCOVERY_PATHS` unchanged); `test/room-bots-pure.test.mjs` (expected bot rooms gain `EVENTS`, S4).

### 10.2 Integration tests (`node --test`, spawn `server.js`)

`test/events.integration.mjs` (no accounts unless stated)
1. With `PB_URL=''`: `/api/calendar` 200 with `planning: false`; `/events`, `/events/valentines-day`, `/draw` and
   `/join/EVENTS` render; every `/api/plans` route 503 `accounts_unconfigured`; `/plan/<22 chars>` returns the shell.
2. `/api/calendar` default range, explicit range, 400 for a 401-day span, a reversed range and `from` before 2026.
3. `/api/calendar/superhero-week` 404 (draft); `/api/calendar/inktober` 404 (link-out); `/api/calendar/valentines-day`
   has `next.start === '2027-02-14'` and `sharing.open === false` at clock 2026-12-01; `/api/calendar/oz-day` has a
   Gutenberg `sourceUrl` and no `verifySource`.
4. `event.ics` and `feed.ics`: `text/calendar`, parse with the strict reader of `test/ics.test.mjs`.
5. `/api/rooms/public` lists `EVENTS` with `prompt` "💌 Valentine's Day: …" at clock 2027-02-14T20:00Z and the
   next-up prompt at 2027-02-01T12:00Z.
6. A WebSocket member and a spectator in `EVENTS`: `connected.calendarEvent.id === 'valentines-day'`; moving the
   clock file to 2027-02-15T13:00Z produces one `seasonal_prompt` with `calendarEvent: null` within 65 s
   (`ensureCalendarFresh` may be triggered sooner by a test-only `EVENTS_TICK_MS`, read only under `NODE_ENV=test`).
   With a theme-vote winner stored in `EVENTS` on 2027-02-13, the handshake on 2027-02-14 carries the Valentine's
   prompt and the room file's `customPrompt` is null.
7. A data folder with `.rooms/EVENTS.json` `{ audience: 'friends', ownerProfileId: 'p1' }`: `EVENTS` is not featured,
   the room stays private on join, `/api/calendar` shows `room: null` for `valentines-day`, the log has the warning.
8. `SPOOKY` on 2027-10-31: handshake prompt is the Halloween prompt; on 2027-11-02 its usual rotation.
9. `DAILY`, `INKTOBER`, `MAIN`, `GUESS` handshakes and lobby prompts are byte-identical to a run without the
   feature's routes (compare against a recorded baseline from HEAD).
10. `POST /api/wall` with `calendarEvent: 'valentines-day'` at 2027-02-10: stored meta has `calendarEvent`,
    `calendarDate`, null `event`; `GET /api/wall?calendar=valentines-day` returns it with
    `calendarEvent.href === '/events/valentines-day'`; `/api/daily` entries unchanged.
11. The same at 2027-03-01 (outside the sharing window): 400 `bad_calendar_event`. With `event: 'little-joys'` and
    `calendarEvent`: 400 `bad_event`; with `event: null` and `calendarEvent`: accepted (today's client always sends
    the `event` key). With `room: 'INKTOBER'` and `calendarEvent`: 400 `bad_event`. With `room: 'EVENTS'` and no
    `calendarEvent` at 2027-02-14: an ordinary post, `calendarEvent` null (D17). With `calendarEvent` and the title
    "swastika art": 400 `language` (the same title without `calendarEvent` is accepted, as today).
12. Retention: write a post meta with `calendarEvent` and `createdAt` 121 days ago, restart: gone; an ordinary post
    of the same age stays.
13. Unpublish `valentines-day` through the admin API: its posts' `calendarEvent` reads `null`, the page 404s.
14. `/events/valentines-day` HTML: 200, `<title>` from `seoFor`, the prompt text and `href="/draw?event=valentines-day"`
    in the landing; `/events/not-a-real-event`: 404 and `X-Robots-Tag: noindex, nofollow`.
15. `/sitemap.xml`: a superset of the HEAD URL set (recorded) plus the published series paths; no draft, no
    `/inktober` duplicate, no `/plan/`.
16. `robots.txt` contains `Disallow: /plan/`; `/plan/<id>` HTML has the generic title, `noindex` and
    `Referrer-Policy: no-referrer`.
17. Admin: 401 without the key; `PUT` a series, then `/api/calendar/<id>` reflects it; stale revision 409.
18. `/events` landing contains "Coming up on Drawesome" with escaped titles.

`test/planned-events.integration.mjs` (mock PocketBase; `EVENT_PLANNING_ENABLED=true` unless stated; item 8 also
sets `FRIEND_MESSAGES_ENABLED=true`)
1. `tok_host` owns private room `PL1` (join once signed in): `POST /api/plans` 201; the id is 22 characters; a second
   account gets 403 `not_host`; a guest 401. `GET /api/plans/rooms` for `tok_host` lists `PL1` and no sketchbook page.
2. Studio: an artist studio created through `POST /api/rooms` (`server.js:10569` region) accepts a plan; a public
   room created by the host gets 400 `bad_room`; `MAIN` and `FLAGUS` 400.
3. Times: now + 4 min and now + 91 days 400 `bad_time`; `durationMin: 50` 400; `tz: 'Mars/Base'` 400.
4. Text: a risky corpus title 422 `text_refused` with `field`; "win 1000 robux party" 422 with `reason: 'lure'`; a
   severe word also files an `auto` report visible in `/api/admin/reports`.
5. `GET /api/plans/:id` signed out: no `owner`, no `tz`, `mine: false`; signed in as host: `mine: true` and `tz`.
6. `event.ics`: UTC times, `SEQUENCE:0`; after `PATCH`, `SEQUENCE:1`; after `DELETE`, `STATUS:CANCELLED`.
7. Save and unsave as a third account; `/api/me/plans` lists it under `saved`; 51st save 409.
8. Friends: make `tok_host` and `tok_friend` friends through `/api/friends`; invite by code; `tok_friend` sees it
   under `invited`; `tok_friend` turns messages off: gone from `invited` and a new invite lists it in `skipped`;
   unfriend: gone; inviting a non-friend code: 400 `not_friends`. Restarted without `FRIEND_MESSAGES_ENABLED`: the
   invite route answers 503 `invites_off` and `invited` lists are empty.
9. Reports: one report leaves it `scheduled`; the owner's own report changes nothing; a second from another IP or
   account makes it `held` (public view has no title, theme or room); the report in `/api/admin/reports` has room
   `@PLANS` and no `chatContext` lines from `PL1`; admin restore and remove.
10. Handshake: `canPlan: true` for the host in `PL1`, false for a guest member and in `MAIN`.
11. Live theme: clock at start − 10 min: handshake prompt "🎉 …" in `PL1` for a member and a spectator; at end + 1 min
    a `seasonal_prompt` restores the previous prompt. The studio from item 2 at the same time: its handshake prompt
    is unchanged. A co-host who made a plan for `PL1` and is then demoted: the plan reads `cancelled`/`host_left` and
    the handshake has no live theme.
12. Hold: `AUTO_CLOSE=on`, tiny `AUTO_CLOSE_OWNED_BASE_MS`, `AUTO_CLOSE_SWEEP_MS`: `PL1` (with a plan) survives two
    sweeps, an identical room without a plan is closed; after the plan ends + 24 h it is closed.
13. Admin delete of `PL1` (`server.js:9456` path): the plan is `cancelled`, reason `room_closed`.
14. Erasure: `POST /api/account/scrub-chat` as the host: plan files gone; the third account's saved list no longer
    returns it; the `@PLANS` report from item 9 quotes `[deleted]` instead of the title; as the friend: removed from
    `invited`; as a reporter: their key gone from `reporters`.
15. `EVENT_PLANNING_ENABLED` unset (and set to `on`, `1`, `yes`): every plan route 503 `planning_disabled`;
    `/api/calendar` `planning: false`; `canPlan` false.
16. Caps: 11th upcoming plan 409; 2,001st file 503 (use a test-only `PLANS_MAX_FILES`, read only under
    `NODE_ENV=test`).

Existing suites that must still pass after each server step: `node --test test/community-events.mjs` (its name
lacks `.test`, so `test/*.test.mjs` misses it), `test/discovery-seo.test.mjs`, `test/discovery-privacy.test.mjs`,
`test/curator-content.test.mjs`, `test/sharing-receipt.test.mjs`, `test/message-gate.test.mjs`,
`test/room-bots-pure.test.mjs`, `test/creative-five.integration.mjs`, `scripts/discovery-seo-verify.mjs` (it uses
ports 9181..; run it with `TMPDIR` set to the scratch folder), and, once `wip/bugs` is merged,
`test/account-wipe-lists.test.mjs` (no new store, so no change).

### 10.3 Playwright checklist (`scripts/events-ui-verify.mjs`, built app, isolated server)

Phone 375 × 812 and 390 × 844 first, then 1280 × 800. On every page: `document.documentElement.scrollWidth ===
clientWidth`, no console error, focus visible on Tab, reduced motion respected.

1. `/events` at clock 2027-02-14T18:00Z: "Happening now" shows Valentine's Day with three buttons; list view is
   default; a row is ≥ 44 px tall.
2. Tap "Month": URL `?view=month`; the table has a caption; day 14's button name includes "Valentine's Day"; tapping
   it lists the event below; "February ›" changes month.
3. "Draw my own →" opens `/draw?event=valentines-day`; the banner reads "Valentine's Day — {prompt}". At clock
   2026-12-01 the same link shows "Your idea: {prompt}" with "Share to Wall", and the event page says when sharing
   opens.
4. Draw a stroke, "Share to event", confirm: the dialog says "This picture will appear publicly in Valentine's Day
   and on the Fridge Wall" and the retention sentence; after posting the browser is on
   `/events/valentines-day?post=wp_…` with the receipt.
5. The post appears in the gallery and on `/wall` with the "Valentine's Day" link.
6. `/join/EVENTS`: the prompt chip shows the Valentine's prompt; Share to Wall shows "Add it to Valentine's Day",
   ticked, with the disclosure; unticking it removes the event sentence and the post lands on `/wall/<id>`.
7. `/events/superhero-week` (draft): "This event isn't on the calendar."
8. An unpublished-then-published film week shows the disclaimer box and no outbound link; `/events/oz-day` shows
   "Read the original book ↗".
9. `/admin/events` (admin session as in `scripts/admin-verify.mjs`): edit a title, save, see it on `/events`; a
   second tab's stale save shows the conflict message.
10. Signed in as a host (mock PocketBase, `pocketbase_auth` in `localStorage` as `scripts/buddy-ui-verify.mjs:257`
    does; `EVENT_PLANNING_ENABLED=true`): "Plan an event →" opens the sheet; the room picker lists only rooms
    `GET /api/plans/rooms` returns.
11. Plan at a DST-gap time: the shift message appears; second tap creates; the link copies.
12. Open the link in a second context with `timezoneId: 'America/New_York'` while the planner used
    `America/Los_Angeles`: "7:00 to 8:00 PM your time (EST)", the "Planned by a Drawesome member" line, and no
    "Los Angeles" anywhere in the DOM; the planner's own context shows "the time zone you picked".
13. "Add to my calendar" downloads a `.ics` whose `DTSTART` matches. By hand, once, on a real iPhone (Safari) and an
    Android phone (Chrome): note whether the phone offers to add the event or only saves a file (4.12).
14. In the studio, the host sees "Plan an event for this room" in the Invite sheet; a guest does not.
15. Report twice from two contexts: the page shows the held message.
16. With `PB_URL=''`: `/events` has no "Plan your own" block; `/plan/<id>` says planning is not switched on.

---

## 11. Work breakdown

Each step ends with `npm run lint`, `node --check server.js` when the server changed, the step's tests, and the
existing suites in 10.2's last paragraph. After every step the site still runs and nothing user-visible changes
until the step that says so.

1. **Calendar rules and seed.** Files: `src/data/eventCalendar.js`, `src/data/eventCalendarSeed.js` (words from 12.2).
   Tests: `test/event-calendar-rules.test.mjs`. Check: the ICU and Meeus cases pass; the seed validates.
2. **Calendar files and time zones.** Files: `src/utils/ics.js`, `src/utils/zonedTime.js`. Tests:
   `test/ics.test.mjs`, `test/zoned-time.test.mjs`. Check: the Appendix A numbers reproduce.
3. **Calendar store and public API.** Files: `server/eventCalendar.js`; `server.js` S1, S2 (calendar line), S11
   (calendar line); `.env.example` (the test-only comment for `EVENTS_CLOCK_FILE` and `EVENTS_TICK_MS`). Tests: `test/event-calendar-store.test.mjs`; integration items 1 to 4 and 17. Check:
   `curl` of `/api/calendar` on an isolated server; nothing else changes (no page uses it yet).
4. **The event room and prompts.** Files: `server.js` S3, S4, S5, S6, S9 (`roomPromptNow` without the live theme,
   and `calendarEvent`), S10, S16 (calendar timer); `test/room-bots-pure.test.mjs` (expected list gains `EVENTS`).
   Tests: integration items 5 to 9. Check: the `EVENTS` card in `/rooms`; existing rooms' prompts unchanged (item 9);
   `room-bots-pure` (with its one-line update) and `creative-five` pass.
5. **Sharing to calendar events.** Files: `server/eventText.js` (`checkEventText` only), `server.js` S1 (its import),
   S14a to S14d; `src/components/WallPostModal.jsx`, `WallPage.jsx`, `DiscoveryPage.jsx`; `src/App.jsx` C1, C2
   (calendar state), C4, C5, C6, C7; `src/Router.jsx` R1 (`CalendarPromptStudio`), R2;
   `src/components/CalendarPromptStudio.jsx`. Tests: integration items 10 to 13; `sharing-receipt`; the
   `checkEventText` half of `test/event-text.test.mjs` with the fixture; UI items 3 to 6 (with a temporary link).
   Check: a guest can draw and share to Valentine's Day from `/draw?event=valentines-day`; an `EVENTS` post without
   the checkbox ticked is an ordinary Wall post.
6. **SEO.** Files: `server.js` S15; `server/discoverySeo.js`. Tests: integration items 14 to 16 and 18;
   `discovery-seo` tests; `scripts/discovery-seo-verify.mjs`. Check: the sitemap URL set before ⊆ after (record
   HEAD's set first).
7. **The public pages.** Files: `src/components/EventsPage.jsx`, `CalendarEventPage.jsx`, `events.css`;
   `src/Router.jsx` R1, R5; `src/components/SiteNav.jsx`. Tests: UI items 1 to 8. Check: 375/390 px screenshots of
   `/events` (list and month) and one event page, compared with `design-scratch/events/shots/`.
8. **Admin schedule.** Files: `src/components/AdminEvents.jsx`; `src/Router.jsx` R4; `LiveAdmin.jsx` button. Tests:
   UI item 9. Check: publish a draft on an isolated server and see it on `/events`.
9. **Plan text rules.** Files: `server/eventText.js` (`checkPlanText`, `EVENT_LURE`, ported from
   `review/lure-rule.mjs`), the plan half of `test/fixtures/event-text-corpus.mjs`. Tests: the rest of
   `test/event-text.test.mjs`. Check: the 7.3 counts reproduce on this branch's gate (and on `wip/gate`'s once merged).
10. **Plans on the server.** Files: `server/plannedEvents.js`; `server.js` S2 (plans line), S7, S8, S9 (`canPlan`,
    live theme inside `roomPromptNow`), S11 (plans line), S12, S13 (with `redactPlanReports`), S15 (`Referrer-Policy`
    for `/plan/`), S16 (plans). Tests: `test/planned-events-store.test.mjs`; `test/planned-events.integration.mjs`
    items 1 to 7 and 9 to 16. Check: with `PB_URL=''` and with `EVENT_PLANNING_ENABLED` unset everything 503s and
    the anonymous studio is unchanged (10.2, first file item 1; second file item 15). Also in this step:
    `EVENT_PLANNING_ENABLED=false` in `.env.example` and `docker-compose.yml` (section 9), and the test-only
    `PLANS_MAX_FILES` comment.
11. **Plans in the browser.** Files: `src/components/PlanEventSheet.jsx`, `PlannedEventPage.jsx`; `events.css`;
    `src/Router.jsx` R3, R6; `src/utils/signInReturn.js`; `ShareInviteSheet.jsx`; `src/App.jsx` C2 (plan state),
    C3, C8; `EventsPage.jsx` "Plan your own" and "My events"; `index.html` (GA skip, D18). Tests: UI items 10 to
    16; `sign-in-return`; `test/plan-privacy.test.mjs`. Check: a plan made on a phone viewport opens correctly in a
    second time zone and shows no host city.
12. **Friend invites** (droppable; dormant while `FRIEND_MESSAGES_ENABLED` is off). Files: `server/plannedEvents.js`
    invite route and `invited` list; `PlanEventSheet.jsx` and `PlannedEventPage.jsx` invite UI. Tests: integration
    item 8. Check: an invited friend sees it on `/events` with friend messages on, and nothing shows with them off.
13. **Copy and final pass.** Files: `src/data/curatorContent.js`
    events defaults and `server/curator.js` `previousCopy.events` (12.2); `npm run build`. Tests: `curator-content`.
    Check: full 10.1, 10.2, 10.3 on the built app.

Steps 1 and 2 are independent. Steps 3 to 8 are the public calendar and can ship without 9 to 12 (and with
`EVENT_PLANNING_ENABLED` unset, 9 to 12 can ship dark). Step 12 can be dropped. The docs and public pages (12.2,
"Docs and pages") go in the single docs pass after merge, but the copyright notice (open question 2) must be live
before any film fan week is published.

### Files this feature owns (new)

```
src/data/eventCalendar.js            src/data/eventCalendarSeed.js
src/utils/ics.js                     src/utils/zonedTime.js
server/eventCalendar.js              server/plannedEvents.js            server/eventText.js
src/components/EventsPage.jsx        src/components/CalendarEventPage.jsx
src/components/CalendarPromptStudio.jsx  src/components/PlanEventSheet.jsx
src/components/PlannedEventPage.jsx  src/components/AdminEvents.jsx     src/components/events.css
test/event-calendar-rules.test.mjs   test/event-calendar-store.test.mjs test/ics.test.mjs
test/zoned-time.test.mjs             test/event-text.test.mjs           test/fixtures/event-text-corpus.mjs
test/planned-events-store.test.mjs   test/events.integration.mjs        test/planned-events.integration.mjs
test/plan-privacy.test.mjs           scripts/events-ui-verify.mjs
```

### Existing files this feature touches (merge planning)

| File | Hunks | `wip/bugs` / `wip/gate` nearby | Risk |
|---|---|---|---|
| `server.js` | S1 to S16 | Re-measured at `wip/bugs` `437487f` (`git diff -U0 main...wip/bugs`): hunks at 71, 1626, 1670, 1741, 2058, 2249, 2260, 2293, 2448, 2450, 2472, 2481, 2486, 2541, 2629, 3134, 3298, 5533, 5555, 5635, 6192, 6940, 6972, 6997, 7297, 8186, 8232, 8245, 8259, 8261; `wip/gate` at 7598, 8018, 8020, 8041, 8425. Nearest: S5 (inside `dailyPromptFor`, 2504-2521) sits after `wip/bugs`' 200-line insertion at 2481 (the fill ledger, which shifts every later line by about 200 after the merge) and before 2541; S6 sits 40 lines after `wip/bugs`' one-line change at 3134 (in `ensureDailyFresh`); S11 inserts above 7590, 8 lines before `wip/gate`'s 7598 hunk. No shared or adjacent line. | Medium (file size); anchor by content. |
| `src/App.jsx` | C1 655, C2 1250, C3 177, C4 8834, C5 8926, C6 12187, C7 14282, C8 14265 | `wip/bugs` (`437487f`) hunks end at 10731; nearest are 126 (imports, 51 lines before C3), 819 and 943 (C1 and C2 are clear), 8780 (C4 is 54 lines later) and 9482 (after C5). | Low. |
| `test/room-bots-pure.test.mjs` | 1 line in the expected list, 1 word in a test title | none | Low. |
| `index.html` | 1 condition in the gtag snippet | none | Low. |
| `src/Router.jsx` | R1 to R6 | none | Low. |
| `src/components/WallPostModal.jsx`, `WallPage.jsx`, `DiscoveryPage.jsx`, `ShareInviteSheet.jsx`, `SiteNav.jsx` | small | none | Low. |
| `src/components/LiveAdmin.jsx` | 1 line at 480 | `wip/gate` adds 1 line at 749 | Low. |
| `src/utils/signInReturn.js` | 1 regex | none | Low. |
| `server/discoverySeo.js` | 1 parameter, 1 section | none | Low. |
| `src/data/curatorContent.js`, `server/curator.js` | defaults, `previousCopy` | none | Low. |
| `.env.example`, `docker-compose.yml` | after the Connect blocks | none | Low. |
| `test/sign-in-return.test.mjs`, `test/discovery-seo.test.mjs` | new cases | none | Low. |

Not touched: `src/data/communityEvents.js`, `server/artistRooms.js`, `server/inktober.js`,
`server/dailyChallenges.js`, `src/components/CommunityEventPage.jsx`, `EventDrawingBanner.jsx`,
`EventSharingReceipt.jsx`, `HomePage.jsx`, `JamPoster.jsx`, `src/utils/accountDeletion.js` (and `wipeLists.js`),
`src/hooks/useMultiplayer.js` (`seasonal_prompt` and `connected` already reach `handleMpMessage`), the weekly
`/api/events` route, `Dockerfile`, `public/sw.js`.

---

## 12. Copy notes (for the docs pass and for the builder)

### 12.1 Facts that must be true wherever events are mentioned

1. The events calendar lists Drawesome's own drawing days: holidays, faith festivals, world days, season changes,
   fan weeks and Drawesome days. Only Drawesome puts events on it.
2. Every public event has a drawing idea, can be drawn privately without an account, and can be shared to its page
   by choice. Some have a shared public room for the day.
3. Where the site has switched planning on, people with an account can plan an event for a private room or a studio
   they host. A planned event is only seen by people who are given its link, and (where friend messages are on)
   friends the host invites. It is never listed or searchable, and its page says a member planned it, not Drawesome.
4. Planned events show the time in each viewer's own time zone, never where the host lives. Reminders are calendar
   files people add to their own calendar app; Drawesome sends no emails or notifications.
5. Drawings shared to an event stay on the Wall for about four months (120 days), like other event drawings.
   Sharing to an event is always a choice in the publish dialog, also in the Event Jam room.
6. Fan weeks are independent. Drawesome is not connected to or endorsed by any film's or book's makers, and does not
   link to their sites.
7. A planned event's details are deleted a week after it ends, or when the planner deletes their account.

### 12.2 Exact strings

**Fixed lines**

- `FAN_DISCLAIMER`: "An independent fan week. Drawesome isn't connected to or endorsed by the film's or book's makers. Draw your
  own ideas, and please don't upload posters, screenshots or traced official art."
- Publish dialog, calendar event: "This picture will appear publicly in {title} and on the Fridge Wall. Event
  drawings stay up for about four months." Checkbox: "Add it to {title}" (ticked by default, in every calendar room
  and on a private canvas while sharing is open). Error `bad_calendar_event`: "{title} has closed for sharing. Untick
  “Add it to {title}” to pin your picture to the Wall."
- Event page when sharing is closed: "You can share drawings to {title} from {Month D}."
- Plan page, above the title: "Planned by a Drawesome member, not by Drawesome. Only join if you know who sent you
  this link." Time line: "{Weekday, Month D} · {start} to {end} your time ({zone abbreviation})"; owner only: "({start}
  in {city}, the time zone you picked)".
- Plan sheet errors: `text_refused` + `language`: "Some of those words can't be used in an event. Try different
  ones." `contact_details`: "Event names and ideas can't include links, @names, phone numbers or other ways to
  contact someone." `flagged`: "That wording can't be used in an event. Try describing what you'll draw." `lure`:
  "Event names and ideas can't mention prizes, money, ages, secrets or ways to talk somewhere else. Try describing
  what you'll draw." `invites_off`: "Inviting friends isn't switched on for this site."
  `too_many_plans`: "You already have 10 events coming up. Cancel one to plan another." `not_host`: "Only the
  room's host can plan an event for it." `bad_time`: "Pick a time between five minutes and 90 days from now."
  `planning_full`: "Event planning is full right now. Try again later."
- Curator default for `events` (`src/data/curatorContent.js:15` [read]): kicker "A reason to pick up a brush",
  title "Drawing\ndays.", description "Holidays, fan weeks and Drawesome days, each with an idea to draw. Draw your
  own privately, or join the shared room when a day has one.", note "", ctaLabel "Open a blank canvas", ctaHref "/draw", palette
  "paper", art "ink". The current default goes into `previousCopy.events` (`server/curator.js:32` [read]) so an
  unedited header upgrades.

**Seed words** (blurb ≤ 240 · prompt ≤ 120 · more · note). Region labels come from `regionLabel`.

| id | blurb | prompt | more | note |
|---|---|---|---|---|
| `new-years-day` | The first day of the year on the calendar most of the world uses. A day for fresh starts and big wishes. | Draw your wish for the new year. | Draw the year ahead as a creature. | |
| `new-years-eve` | The last night of the year, when many people stay up to welcome the new one with lights and noise. | Draw a countdown party for animals who can't stay up late. | Draw fireworks that make no noise at all. | |
| `mlk-day` | A US holiday on the third Monday of January. It honors Dr. Martin Luther King Jr., who worked for equal rights for Black Americans through peaceful protest. Many people spend it helping their community. | Draw a neighborhood where everyone is welcome. | Draw one way you could help someone this week. | |
| `lunar-new-year` | The start of the year on the lunar calendar, celebrated in China, Korea, Vietnam and by many families around the world with lanterns, food and family visits. Each year has a zodiac animal. | Draw a lantern parade for this year's zodiac animal. | Draw a dragon dance that winds down your street. | |
| `valentines-day` | A day for cards and kindness, for friends and family as much as anyone. | Draw a kindness card for someone. | Draw two unlikely best friends. | |
| `st-patricks-day` | Ireland's national holiday, named after a saint, celebrated around the world with green, music and parades. | Draw something green and lucky. | Draw a rainbow with something surprising at the end. | |
| `mothers-day` | Mother's Day in the US, Canada, Australia and many other countries. Others celebrate on different days. | Draw a card for someone who looks after you. | | |
| `fathers-day` | Father's Day in the US, Canada, the UK and many other countries. Others celebrate on different days. | Draw a card for someone who looks after you. | | |
| `juneteenth` | A US holiday on June 19. It celebrates the end of slavery in the United States, remembering June 19, 1865, when the news of freedom reached enslaved people in Texas. | Draw what freedom looks like to you. | Draw a celebration in your neighborhood. | |
| `independence-day-us` | The US celebrates its independence on July 4 with parades, picnics and fireworks. | Draw a parade float for your town. | Draw fireworks for pets who don't like loud bangs. | |
| `halloween` | A night of costumes and pumpkins, celebrated in the US and many other countries. On Drawesome, spooky means cute. | Draw a friendly ghost's costume party. | Draw a pumpkin with the biggest smile. | |
| `thanksgiving-us` | A US holiday on the fourth Thursday of November, for sharing a meal and saying thank you. | Draw a thank-you feast for your favorite animals. | Draw something you're thankful for. | |
| `kwanzaa` | A week-long celebration of African American culture and family, from December 26 to January 1, with seven candles for seven principles. | Draw a kinara with its seven candles: three red, one black and three green. | Draw a family feast with fruit and corn. | |
| `holi` | Holi is a Hindu spring festival of colors. People throw bright colored powder, share sweets and welcome spring. | Make the most colorful picture you can: no color left out. | | Check the date each year. |
| `eid-al-fitr` | Eid al-Fitr is celebrated by Muslims around the world at the end of Ramadan, the month of fasting. Families share meals, wear new clothes and visit friends. | Draw a night sky with a thin crescent moon and glowing lanterns. | Draw a table full of sweets to share. | The date depends on the moon and can differ by a day where you live. |
| `easter` | Easter is the most important festival for Christians. Many families also celebrate spring with painted eggs. | Design the fanciest painted egg. | Draw a spring garden waking up. | |
| `passover` | Passover is a Jewish festival that remembers the story of the Exodus, with a special family meal called a seder. | Draw a table set for a big family meal. | | Begins at sundown the evening before. |
| `eid-al-adha` | Eid al-Adha is a Muslim festival celebrated with prayers, family meals and sharing food with people in need. | Draw a big table where everyone is welcome. | | The date depends on the moon and can differ by a day where you live. |
| `diwali` | Diwali, the festival of lights, is celebrated by Hindus, Sikhs, Jains and some Buddhists. Families light little lamps, share sweets and make colorful rangoli patterns. | Draw a rangoli pattern or a street full of little lamps. | | Check the date each year. |
| `hanukkah` | Hanukkah is the Jewish festival of lights. For eight nights, families light candles on a menorah, play dreidel and eat fried treats. | Draw eight little lights and something cozy to go with them. | | Begins at sundown the evening before. |
| `christmas` | Christmas is celebrated by Christians and by many other families as a winter holiday, or a summer one in the south. | Draw the coziest winter scene you can imagine, or a beach Christmas. | | |
| `march-equinox` | Day and night are almost the same length everywhere. Spring begins in the north and autumn in the south. | Draw the season that's starting where you live. | | |
| `june-solstice` | The longest day of the year in the north and the shortest in the south. | Draw the longest day or the longest night. | | |
| `september-equinox` | Day and night are almost equal again. Autumn begins in the north and spring in the south. | Draw leaves falling or flowers popping up, depending on where you are. | | |
| `december-solstice` | The shortest day of the year in the north and the longest in the south. | Draw a cozy long night or a sunny long day. | | |
| `world-art-day` | A UNESCO day for art, on Leonardo da Vinci's birthday. | Draw anything, in a way you've never tried before. | Draw with only three colors. | |
| `earth-day` | A day around the world for looking after the planet. | Draw an invention that helps the planet. | Draw your favorite place outside. | |
| `childrens-book-day` | A day for children's books, held on the birthday of the storyteller Hans Christian Andersen. | Draw the cover of a book you wish existed. | | |
| `world-book-day` | A UNESCO day for books and reading. | Draw your favorite book character in a brand-new place. | | |
| `womens-day` | A United Nations day that celebrates women and girls and their rights. | Draw a woman or girl who inspires you. | | |
| `pi-day` | March 14, or 3.14: a day for the number pi, and for circles of every kind. | Draw a picture made only of circles. | Draw the biggest pie in the world. | |
| `world-bee-day` | A United Nations day for bees and the flowers they help grow. | Draw a busy day in a beehive. | | |
| `world-oceans-day` | A United Nations day for the oceans and everything that lives in them. | Draw a creature from the deepest part of the sea. | | |
| `friendship-day` | A United Nations day for friendship between people, countries and cultures. | Draw two friends who live very far apart. | | |
| `cat-day` | A day for cats, big and small. | Draw a cat doing a very important job. | | |
| `elephant-day` | A day for elephants and the places they live. | Draw an elephant's birthday party. | | |
| `peace-day` | A United Nations day for peace around the world. | Draw what a peaceful day looks like to you. | | |
| `animal-day` | A day for every animal, from pets to the wildest creatures. | Draw an animal that doesn't exist yet. | | |
| `kindness-day` | A day for small kind acts. | Draw a kind thing you saw someone do. | | |
| `dragon-day` | A Drawesome day for dragons of every size and mood. | Draw a dragon with an unusual hobby. | Draw the smallest dragon in the world. | |
| `inktober` | Inktober: a month of daily ink drawing prompts. Independent community participation, not affiliated with or endorsed by Inktober. | Try an Inktober prompt in your own style. | | |
| `monster-week` | A Drawesome week of friendly monsters. | Draw a monster who is scared of something silly. | Draw a monster's lunchbox. | |
| `superhero-week` (draft) | Avengers: Doomsday opens in US theaters on December 18, 2026. Whether or not you're seeing it, this is a week for heroes. | Invent a hero with a power nobody has thought of yet. | Draw your hero's sidekick. | |
| `wonderland-week` | Alice's Adventures in Wonderland was published on November 26, 1865. Lewis Carroll's story and John Tenniel's drawings are now free for everyone to use. | Draw the strangest tea party you can imagine. | Draw a door that's too small for you. | Draw from the original book. |
| `oz-day` | The Wonderful Wizard of Oz by L. Frank Baum was published on May 17, 1900, and is now free for everyone to use. | Draw your own road to somewhere magical. | | Draw from the original book. |
| `ogre-week` (draft) | Shrek 5 is due in US theaters on June 30, 2027. A week for swamps, ogres and unlikely heroes. | Draw the coziest swamp house. | | |
| `spider-hero-week` (draft) | The next Spider-Verse film is due in US theaters in June 2027. A week for heroes from every universe. | Draw yourself as a hero from a different universe. | | |
| `snow-queen-week` (draft) | Frozen III is due in theaters on November 24, 2027. A week for ice, snow and magic. | Draw a palace made entirely of ice. | | |

**Docs and pages** (the single docs pass after merge)

- `ARCHITECTURE.md`: a section "Events calendar" (modules, stores `.event-calendar.json` and `.plans/`, routes, the
  `EVENTS` room, `calendarEvent` on Wall posts) and the storage-layout bullets.
- `AGENTS.md`: under conventions, "Calendar events are not community invitations: they live in
  `src/data/eventCalendar*.js` and the admin store; Wall posts carry `calendarEvent`."
- `ROADMAP.md`: shipped item and follow-ups (13).
- `docs/CONTENT_MODERATION.md`: planned-event text, reports and holds.
- Privacy page: "If you plan an event, we keep its name, idea, time, time zone and room, and who you invited, until
  a week after it ends or until you delete your account. People you give the link to can see the name, idea, time and
  room, but not your time zone." Safety page and FAQ: 12.1 facts 3 and 6, and a "Copyright and fan art" section
  naming the designated agent, how to send a takedown notice and a counter-notice, and the repeat-infringer policy
  (open question 2).
- `RUNNING.md`: how to publish a fan week (verify the date, record `verifySource`, set `verifyBy`, check the page),
  and that `inktober` stays a draft until the Inktober year is updated.

### 12.3 Seen in passing (older than this feature; for the docs and clean-up pass)

1. `WALL_EVENT_RETENTION_DAYS` deletes community-event posts (including the Draw for Rhoam tributes) after 120 days
   at the next restart (`server.js:9602-9610` [read]); no page tells the artist. D14 discloses it for calendar posts,
   and because D14's daily sweep makes it happen without a restart, step 5 also adds the sentence to the
   community-event dialog (`src/components/WallPostModal.jsx:186` [read]). Whether tributes should age out at all is
   the owner's call; this feature does not change it.
2. The coloring "Today's theme" holiday table (`server.js:12801-12810` [read]) compares against the same year's
   January 1, so it never matches on December 30 and 31 (Christmas's window covers those days, so nothing visible
   breaks) [ran]; Thanksgiving and Easter are approximated by wide windows. A follow-up can drive it from the
   calendar's occurrences.
3. `GET /api/events` (weekly event nights, `server.js:9884-9915` [read]) has no caller in `src/` or `mobile/`.
4. `src/components/EventsPanel.jsx` and `TogetherPanel.jsx` are mock UIs reachable only through `MarketingSite`;
   do not build on them.
5. `test/community-events.mjs` is not picked up by `test/*.test.mjs` globs.
6. (Reviewer) The public word list `scan()` (`server/moderation/textFilter.js:182`), which guards Wall titles and
   artist names today, passes "nazi", "swastika", "KKK", "hitler", "white power", "weed", "cocaine", "suicide",
   "kill yourself", "naked", "nude", "sexy" and "boobs" on both HEAD and `wip/gate` [ran, `review/scan-probe.mjs`].
   4.8 applies the stronger check to calendar posts only; the Wall as a whole needs the moderation owner's fix.
7. (Reviewer) `wip/gate`'s `gateMessage` newly lets "naked" phrasings through that HEAD refuses ("draw naked people"
   in the architect's corpus, "drawing your crush naked" in the reviewer's). For the `wip/gate` owner.
8. (Reviewer) The site-wide gtag sends full URLs to Google Analytics (`index.html:78-118` [read]), including
   `/join/<code>` (a private room's only secret) and `/sketchbook/invite/<token>`. D18 keeps `/plan/` out; the same
   skip would close the older two.
9. (Reviewer) `/api/rooms/public` shows a featured room's `dailyPromptFor` prompt (`server.js:11939` [read]) while
   the room itself shows a theme-vote winner; 4.5 clears the winner when a calendar event changes, which narrows but
   does not remove that mismatch.

---

## 13. Open questions for the owner (each with the default the build uses)

1. **Who may list events publicly?** **Default: only Drawesome** (the seed and `/admin/events`). People's events are
   link-only. A future "suggest an event" form could feed the admin page.
2. **Copyright agent.** **Default: register a DMCA designated agent with the U.S. Copyright Office now ($6, renew
   every three years; list "Drawesome", `drawesome.art` and any older public name), because the Wall and studios
   already host children's uploads; film weeks stay drafts until the Safety page names the agent and explains
   takedown, counter-notice and repeat infringers.** The public calendar, holidays, Drawesome days and the two
   public-domain book days ship without waiting.
3. **Faith festivals.** **Default: on, two each for Hindu, Muslim, Jewish and Christian traditions, neutral wording,
   no shared room.** Alternatives: secular only (switch them off in `/admin/events`), or add more (Vesak, Vaisakhi,
   Rosh Hashanah, Orthodox Easter).
4. **A model check on planned-event text.** **Default: no, with the lure rule (4.10) and planning off until you switch
   it on (question 15).** The gate alone missed 27 or 28 of 39 risky titles in an independent set; with the lure rule
   about 3 in 10 still pass, mostly hate, drug and self-harm wording, seen only by people the planner sends the link
   to (7.3). If you want that last part closed before switching planning on, a model check needs its own rules (the
   current ones refuse every fan theme, `server/openRouter.js:14`) and a small budget: plan text is at most 148
   characters and an account makes at most 10 creates or edits an hour.
5. **Report hold threshold.** **Default: 2 distinct reporters hold a plan** until a moderator decides.
6. **Fan-week titles.** **Default: generic titles ("Superhero Week"), the film named only in the description.**
   Naming the film in the title ("Doomsday Week") is likely lawful descriptive use but reads as a tie-in.
7. **Which film weeks.** **Default: the four drafts in 4.3**, each published by you after checking the studio's date.
   Avengers: Doomsday opens December 18, 2026, 22 days after this review; Superhero Week would need steps 1 to 8
   built, reviewed and deployed and the agent registered by December 14, which is not realistic. **Default: let it
   pass and delete the draft**; the first film week is then Spider Hero Week or Swamp Ogre Week in June 2027.
8. **Room for civic days of remembrance** (MLK Day, Juneteenth, International Women's Day). **Default: prompt only,
   no shared public room.**
9. **Show the weekly event nights** (Cozy Sunday, Meme Monday… from `GET /api/events`) on the calendar.
   **Default: no** (seven repeating rows would crowd the calendar); a one-line "Every week" strip is a follow-up.
10. **Event room code and place in the lobby.** **Default: `EVENTS`, titled "Event Jam", listed right after "Today's
    Challenge".** It did not exist on production on 2026-11-26 (read-only check of `app_data/.rooms/`), but anyone
    who types `/join/EVENTS` before the deploy creates it as a private room, so check again just before deploying
    (the code refuses to take it over if it exists, and logs a warning).
11. **Retention of event drawings.** **Default: calendar posts follow the existing 120-day event retention, said in
    the publish dialog.** Keeping them forever would fill the 500-post Wall, which then refuses every new post.
12. **Planning lead time and size.** **Default: up to 90 days ahead, 30 minutes to 4 hours, 10 upcoming per account.**
13. **Reminder alarm.** **Default: 15 minutes before**, in the `.ics` only.
14. **Who can plan.** **Default: any signed-in account (13+ or parent-made) that owns or co-hosts a private room or
    studio; free, not a Jam Pass benefit.**
15. **`EVENT_PLANNING_ENABLED` at deploy.** **Default: `false`** (the Connect convention: account features that carry
    user text ship off). Ship the public calendar first; switch planning on once you have read a few real plans in
    `/admin/events` on a test deploy and decided on question 4.
16. **Friend invites.** **Default: they exist only while friend messages are on (`FRIEND_MESSAGES_ENABLED=true`) and
    skip friends who turned messages off**, because an invitation shows the host's words to someone who opened no
    link. With Connect off, invites are dormant and plans travel by link only.
17. **Host's time zone on the plan page.** **Default: hidden from everyone but the planner** (a zone is a city, and a
    planner may be 13). Guests see the time in their own zone only.
18. **Inktober on the calendar.** **Default: a draft** until the Inktober machinery and prompts are updated for 2027;
    publish it then.
19. **A shared public room for Valentine's Day.** A romance-themed day in a public room with free chat among
    strangers can draw "be my valentine" lines aimed at children, the same reasoning that keeps faith and civic days
    out of shared rooms (7.5). **Default: keep the `EVENTS` room for it, framed as cards and kindness for friends and
    family (12.2), with a moderator watching it on the day**; setting its `room` to none is one edit in
    `/admin/events`.

Follow-ups, not in v1: artist studios joining calendar events; a homepage "Happening now" strip (homepage feature);
"Today's theme" coloring sheets from the calendar; coloring-library suggestions per event; an "Every week" strip;
a suggestion form; a model check on plan text; removing `DiscoveryPage`'s dead events branch.

---

## Appendix A. What was measured or probed [ran]

All in `scratchpad/design-scratch/events/` with Node 22.17.0 (ICU 77.1, tz 2025b); the repository and the
`wip/gate` worktree were imported read-only; no server was started and no paid API was called.

| Check (script) | Result |
|---|---|
| Rule dates (`check-dates.mjs`) | MLK Day 2026/27/28, Thanksgiving 2026/27, Mother's and Father's Day 2027, last Monday of May 2027, Western Easter 2026-2030, Orthodox Easter 2026-2030: all match published dates. |
| Tables vs ICU (`check-dates.mjs`) | Hanukkah, Passover, Rosh Hashanah (not seeded), Eid al-Fitr and Eid al-Adha (Umm al-Qura) 2026-2031 match. Lunar New Year matches except 2027 (ICU 02-07, published 02-06) and 2030 (ICU 02-02, published 02-03). My first Eid table (2027-03-10, 05-17) was the commonly predicted observance, a day after Umm al-Qura; the table now uses Umm al-Qura and spans 3 and 4 days. |
| Equinoxes and solstices (Meeus ch. 27 in `check-dates.mjs`) | All 20 table dates 2026-2030 match (e.g. March 2027 14:2x UTC, December 2026 20:5x UTC). |
| Seed, Dec 2026 to Dec 2027 (`check-dates.mjs`, `table.mjs`) | 49 published occurrences (holiday 15, day 14, faith 10, season 5, drawesome 3, fan 2); at most 3 on one day (2027-12-31); 16 of December 2026's 31 days have something on. (With `inktober` a draft after review: 48, drawesome 2.) |
| Room choice (`bench.mjs`) | 2026-12-31 08:00Z New Year's Eve; 12:00Z both events live, NYE holds (UTC window) until 00:00Z; 2027-01-02 06:00Z New Year's Day (anywhere window); 13:00Z none; Valentine's holds `EVENTS` until 2027-02-15 12:00Z. (The bench's simpler "latest start wins" order picked New Year's Day at 12:00Z on Dec 31; that is why 4.5 tries UTC windows first.) |
| Expansion cost and payload (`bench.mjs`) | 48 series: 0.44 ms, 57 occurrences, 16.5 KB, 2.3 KB gzipped. 192 series: 1.7 ms, 67 KB, 4.3 KB gzipped. |
| Time zones (`zoned.mjs`) | 10 named cases pass (gap moved later, overlap takes the earlier instant, +05:30, +13:45, +14, Lord Howe's 30-minute DST); 175,200 round trips in 5 DST zones with 0 mismatches; 60 µs per conversion. `dateStyle` + `timeZoneName` throws. |
| Calendar files (`ics.mjs`) | A plan with emoji, commas and semicolons round-trips through a strict reader; the 14-month feed is 53 events, 17.2 KB, 2.3 KB gzipped, longest line 75 octets; Hanukkah 2026 is `20261205` to `20261213` (exclusive). |
| Text gates (`gate.mjs`) | 40 benign titles (birthday parties, "Doomsday fan art jam", "Spider-Verse doodles", "Zombie dance party", "Killer whale ocean day", "Roblox avatar drawing"…) and 40 risky ones. `scan()` only: 0 benign refused, 39 risky passed. HEAD gate strict: 0 / 18. `wip/gate` strict: 0 / 17 (it newly refuses "f*ck school…", "tell me where you live", "contact lily at gmail"; it newly lets "our secret club, no grownups allowed" and "draw naked people" through). |
| Store writes (`store-bench.mjs`) | One file of 5,000 plans: 2.5 MB, atomic write 33 to 49 ms; `JSON.stringify` 0.7 ms at 200 plans, 17 ms at 3,000, 27 ms at 5,000. |
| Phone layout (`build-layout.mjs`, Playwright Chromium) | 375 and 390 px: no horizontal overflow in list or month view; day cells 48.8 × 52 and 51 × 52 px; list rows ≥ 75 px; no emoji overflow. Screenshots in `shots/`. |
| Facts checked on the web | Avengers: Doomsday, December 18, 2026 (Marvel and Disney pages); Shrek 5, June 30, 2027; Spider-Man: Beyond the Spider-Verse, June 18 or 25, 2027 (sources disagree); Frozen III, November 24, 2027; Lunar New Year 2027-02-06 and 2030-02-03; the DMCA designated agent fee ($6) and three-year expiry (copyright.gov FAQ and tutorials; the newest source found is from 2020, so the owner should confirm the fee). |
| Reviewer re-runs (same scripts, same Node) | `check-dates.mjs` "all date checks passed"; `gate.mjs` benign refused / risky passed 0/39 (`scan()`), 0/18 (HEAD), 0/17 (`wip/gate`) as stated; `zoned.mjs` 10 cases and 175,200 round trips, 0 mismatches, 62 µs; `ics.mjs` 53 events, 17,223 B, longest line 75; `bench.mjs` 0.447 ms, 16,463 B; `store-bench.mjs` 32.4 ms median, 49.0 ms worst. All reproduce. |
| Independent text corpus (`review/gate-extended.mjs`, the spec's exact `checkEventText` with the identity mask) | 40 benign, 39 risky titles not seen by the architect. HEAD: 1 benign refused ("Cock-a-doodle-doo farm"), 28 risky passed. `wip/gate`: 0 and 27. |
| Lure rule (`review/lure-rule.mjs`) | `checkPlanText` on both corpora (80 benign, 79 risky): HEAD 2 benign refused, 25 risky passed; `wip/gate` 1 and 21. Written with the corpora in view, so an upper bound. |
| Word list probe (`review/scan-probe.mjs`) | `scan()` misses nazi, swastika, kkk, hitler, white power, weed, cocaine, suicide, kill yourself, naked, nude, sexy, boobs on HEAD and `wip/gate`; catches porn. |
| Plan file boot load (`review/plan-load-bench.mjs`) | 2,000 one-plan files 53 ms, 10,000 files 247 ms, synchronous, warm cache. |
| Production, read only (2026-11-26) | `app_data/.rooms/EVENTS.json` absent; `app_data/.wall` holds 12 post files. Nothing read beyond file names. |

## Appendix B. What I read

| Area | Lines |
|---|---|
| Community invitations and their consumers | `src/data/communityEvents.js:1-55`; `getCommunityEvent` callers: `src/Router.jsx:5,113`, `ArtistGalleryPage.jsx:38,54,65,491`, `WallPostModal.jsx:9,20`, `CommunityEventPage.jsx:5,10`, `WallPage.jsx:15,30,66,275,320,334,335,352`, `src/data/discoverySeo.js:1,48,60`, `src/utils/signInReturn.js:1,24`, `DiscoveryPage.jsx:7,27,41`, `server/discoverySeo.js:1,15,23`, `server/artistRooms.js:10,50,156`, `src/App.jsx:171,656,14291`, `server.js:41,9733,10057,10073,10119,10615,10772`. |
| Event pages and the private prompt flow | `CommunityEventPage.jsx:1-43`, `DiscoveryPage.jsx:1-90`, `EventDrawingBanner.jsx:1-16`, `EventSharingReceipt.jsx:1-69`, `PrivatePromptStudio.jsx:1-68`, `src/Router.jsx:1-229`. |
| Seasonal machinery | `server/inktober.js:1-125`, `server/dailyChallenges.js:1-128`, `server/drawingPrompts.js`, `server.js:2504-2521` (prompts), `:3116-3176` (rollovers), `:3224-3234` (wipe cycle), `:9884-9915` (weekly nights), `:9807-9815` (`/api/community-events`, `/api/inktober`), `:12798-12860` ("Today's theme"). |
| Featured rooms and the lobby | `server.js:1871-1927`, `:1979-1982`, `:2616-2621`, `:2767-2788`, `:11919-11945`; `server/roomBots.js:368-393`. |
| Wall | `server.js:9526`, `:9583-9610`, `:9732-9768`, `:9918-9960`, `:10060-10192`. |
| Joins, handshakes, hosts | `server.js:3657-3664`, `:4720-4745`, `:4960-4972`, `:4975-5132`, `:5255-5275`; `src/App.jsx:655-656`, `:1170-1176`, `:1240-1311`, `:8776-8850`, `:8915-8960`, `:12187`, `:14265-14295`. |
| Rooms, idle sweep, my rooms | `server.js:246-266`, `:2949-2990`, `:3040-3080`, `:10458-10550`, `:10569-10600`. |
| SEO and crawl | `server.js:12943-13140`, `:13160-13190`; `src/data/discoverySeo.js:1-67`; `server/discoverySeo.js:1-26`; `test/discovery-seo.test.mjs`. |
| Admin and Curator | `server/curator.js:1-111`, `src/data/curatorContent.js:1-32`, `src/components/AdminCurator.jsx:1-60`, `LiveAdmin.jsx:465-500`. |
| Moderation | `server/messageGate.js:1-153` (HEAD) and `scratchpad/wt/gate/server/messageGate.js:900-985`; `server/openRouter.js:1-30`, `:115-131`; `server.js:7987-8020`, `:8064-8070`. |
| Accounts, friends, erasure | `server/friends.js:71-160`, `:263-364`; `server.js:7569-7606`, `:8400-8640`, `:10368`; `src/utils/signInReturn.js:1-27`; `wip/bugs` `src/utils/wipeLists.js:1-30` and `test/account-wipe-lists.test.mjs:1-40`. |
| Config | `.env.example:1-132`, `docker-compose.yml:1-120`, `Dockerfile:1-60`, `package.json`. |
| Test harness | `test/harness/botsServer.mjs:1-140`, `test/harness/mockPocketbase.mjs:1-40`, `test/community-events.mjs`, `test/sign-in-return.test.mjs`. |
| Docs | `AGENTS.md`, `ARCHITECTURE.md`, `DESIGN-DIRECTION.md`, `MONETIZATION.md`, `docs/ai-policy.md`, `scratchpad/specs/bots.md` (structure). |
| Copyright notices | `grep -ri 'dmca\|copyright\|designated agent'` over `src/components`, `docs/` and the root `*.md`: only planning notes (`docs/animation-rooms-spec.md:59,147`, `docs/pricing-tiers.md:39-40`, `docs/product-research.md:162,292`) and `docs/ai-policy.md:93,140`; no notice page and no agent. |
| Branch overlap | `git diff --stat main...wip/bugs` and `main...wip/gate`, hunk lists for `server.js` and `src/App.jsx`. |


---

## Review log (independent critic, 2026-11-26)

The original is kept as `scratchpad/design-scratch/events/review/events.before-review.md`. Reviewer scripts and their
outputs are in `scratchpad/design-scratch/events/review/`. Nothing in the repository or in production was changed;
production was only listed (two file-name checks); no paid API was called; no server was started on 8787, 8090 or
8931.

### What I checked

| Area | How | Result |
|---|---|---|
| `path:line` references | Opened every cited range in `server.js`, `src/App.jsx`, `src/Router.jsx`, the components, `server/*.js`, `Dockerfile`, `.env.example`, `docker-compose.yml`, the test harness. `server.js` and `src/App.jsx` are identical at `06b3cfe` and the current `2e30136`. | All hold. Two drifted by one line and were corrected (`fileReport` 7987, lobby prompt 11939). |
| Prototypes | Re-ran `check-dates.mjs`, `gate.mjs`, `zoned.mjs`, `ics.mjs`, `bench.mjs`, `store-bench.mjs` with Node 22.17.0. | Every figure in Appendix A reproduces. |
| Text gate | Wrote an independent corpus (`gate-extended.mjs`) against the spec's exact rule; prototyped a lure rule (`lure-rule.mjs`); probed the public word list (`scan-probe.mjs`). | The "4 in 10" claim held only on the architect's own corpus: 28 of 39 passed on mine. Changes below. |
| `wip/bugs` and `wip/gate` | Re-diffed both against `main`; `wip/bugs` has moved to `437487f`. | No shared or adjacent hunks; hunk list refreshed in 11. `wip/bugs`' 200-line insertion at 2481 shifts later anchors, which the spec already anchors by content. |
| Anonymous path | Router `/draw`, `CalendarPromptStudio`, Wall posting with a device key (`server.js:7569-7588`), private-canvas draft slot. | Holds; no socket or upload before consent; no new browser store. |
| Old cached bundles | `public/sw.js` (network-first navigations), `seasonal_prompt` handler, Wall posting. | Old bundles in `EVENTS` would have posted undisclosed event posts (fixed by D17). |
| Account deletion | `scrub-chat` flow, report store, friend-message report scrubbing. | Plan titles quoted in reports and reporter keys were left behind (fixed). |
| Kid safety and privacy | Studio audiences, friend messages switch, signup age screen, GA snippet, host time zone. | Four gaps (studio prompt, friend invites, GA, host city); fixed. |
| Tests that would break | `test/room-bots-pure.test.mjs` source parser, `creative-five`, discovery SEO scripts. | The conditional spread would have hidden `EVENTS` from the bot test (fixed). |
| Copy and facts | Every 12.2 row; holiday dates; Inktober year; DMCA facts. | Kwanzaa prompt was wrong; Inktober 2027 would link to an "ended" page; DMCA gap exists today, not only for fan weeks. |
| Production (read only) | `app_data/.rooms/EVENTS.json` existence; count of `app_data/.wall` post files. | No `EVENTS` room; 12 Wall posts. |

### What I changed and why

1. **No implicit event stamping in `EVENTS` (D17, 4.8, S14d, C7, WallPostModal).** DESIGN-DIRECTION section 4 requires
   shared-room publication to disclose its event association, and an old cached bundle would have posted to the event
   without saying so. The checkbox now appears in every calendar room; the `selfSubmitting` prop is gone.
2. **`bad_event` rule corrected (4.8).** Today's client always sends `event: null`, so "both present" would have
   refused every calendar post; automatic community events (Inktober room, event studios) now also exclude a
   calendar event.
3. **Calendar post titles get the stricter check (4.8, S14d, step 5).** `scan()` passes "nazi", "swastika", "naked"
   and "kill yourself"; event galleries put titles in crawlable HTML.
4. **A plan's words never become a studio's room prompt (4.9, 5.3, S9, S10).** Studios are watchable by anyone and
   may be listed, which contradicted "no public surface ever shows it". One shared `roomPromptNow` keeps the
   handshake and the 60-second push in agreement.
5. **Friend invites follow the friend-message switch and `messagesOff` (4.11, 5.3, story 7, Q16).** An invite shows
   the host's words to someone who opened no link: that is a message, and Connect messages are off in production.
6. **Lure rule for plan text (D10, 4.10, 7.3, Q4).** Independent measurement: the gate alone let 27 or 28 of 39 risky
   titles through. The lure rule (prizes, ages, secrecy, "text me", dating words) brings both corpora to about 3 in 10,
   for 1 or 2 benign refusals. 7.3 and 7.4 now state the real numbers.
7. **Planning ships off: `EVENT_PLANNING_ENABLED=false` (D8, section 9, Q15).** Same convention as
   `FRIEND_MESSAGES_ENABLED`; the calendar ships first.
8. **No host city on plan pages (D9, 4.11 `PublicView`, 5.7.5, story 5, Q17).** An IANA zone is a city and a planner
   can be 13.
9. **"Planned by a Drawesome member, not by Drawesome" on every plan page, and no child's name in placeholders
   (5.7.4, 5.7.5, 7.2).** A Drawesome-designed page lends a stranger's link credibility.
10. **No Google Analytics on plan pages and `Referrer-Policy: no-referrer` (D18, `index.html`, S15).** The site-wide
    gtag sends full URLs, so "ids are never logged in analytics" was false.
11. **Plans end when the host is demoted or blocked (4.11, edge cases).** A removed co-host could otherwise keep
    pushing words into the room.
12. **Reports use the `@PLANS` label and are redacted on erasure (4.11, 4.13).** Passing the room code would copy a
    private room's chat into a report on a link holder's word; the quoted title and reporter keys must cascade on
    account deletion. The owner's own report no longer counts toward a hold.
13. **`EVENTS` is a plain line in `FEATURED_ROOMS`, spliced out when taken (S4).** The conditional spread would have
    been invisible to `test/room-bots-pure.test.mjs`, whose expected list gains `EVENTS`.
14. **Sharing closed means no "Share to event" (5.5 `CalendarPromptStudio`, 5.7.2, 4.6 `sharing.opens`).** "Draw my
    own" for an event weeks away promised sharing and then failed with "has closed".
15. **A theme vote never outlives a calendar event (4.5, S6).** Otherwise a vote the day before hides the holiday.
16. **Room picker uses `GET /api/plans/rooms` (4.11, 5.7.4).** `/api/me/rooms` marks sketchbook pages and solo Messy
    Bots rooms as private; solo rooms are now excluded from planning.
17. **Film weeks carry no studio link; `verifySource` is admin-only; book days link to Project Gutenberg (D15, 4.1,
    7.6, 10.1).**
18. **DMCA: register now, not only before fan weeks (7.6, Q2).** The Wall already hosts children's uploads; list
    alternate names; publish takedown, counter-notice and repeat-infringer text; prompts must invite original
    characters (soliciting copies is outside the hosting protection).
19. **`inktober` seeded as a draft (4.3, Q18).** The Inktober machinery is fixed to 2026.
20. **Superhero Week 2026 marked as almost certainly missed (4.3, Q7).**
21. **Smaller fixes:** Kwanzaa prompt (kinara colors); month navigation bounded and `from` sent in the viewer's month
    (4.6, 5.7.1); Curator description no longer promises a room every day; `.ics` disposition checked on real phones
    (4.12, 10.3); the community-event dialog gains the retention sentence because the sweep now runs daily
    (12.3 item 1); unfriending does not close a room (edge case corrected); boot-load cost measured; production facts
    recorded; pipes inside table code spans escaped so every table renders; new findings for other owners in 12.3
    items 6 to 9 (word list gap, `wip/gate` "naked" regression, GA on `/join/`, lobby/room prompt mismatch).

### Verdict: ready with noted risks

The public calendar (steps 1 to 8) is ready to build: its dates are right, its references hold, it collides with
neither work branch, and the anonymous path is intact. Planning (steps 9 to 12) is ready to build but should ship dark
(`EVENT_PLANNING_ENABLED` unset) until the owner answers questions 4 and 15. Risks that remain:

- Plan text: about 3 in 10 risky phrasings still pass the local rules (mostly hate, drug, violence and self-harm
  words), visible to link holders until two reports hold the plan. A model check (Q4) is the only further step.
- The public word list (`scan()`) misses common hate and sexual words site-wide; this feature only hardens its own
  surfaces.
- No DMCA designated agent and no Terms page today; film weeks must wait for both (Q2).
- Film release dates move; Diwali and Holi need a yearly check; the Eid dates can differ by a day locally.
- `src/App.jsx` and `server.js` are shared with `wip/bugs`, whose 200-line insertion will shift every later line
  number; build by content anchors.
- A plan link posted publicly still opens a private room to any signed-in stranger, as a room link does today.


## Addendum (2026-11-29): the advent calendar

`LINK_PATHS` is now `['/inktober', '/advent']`, and the seed has one more link-out series,
`advent-calendar` (`kind: 'drawesome'`, `rule: { type: 'once', start: '2026-12-01' }`, 25 days,
`path: '/advent'`, published). Like every link-out it has no `/events/<id>` page and is not
in the events sitemap; `/advent` is in the site sitemap through `PAGE_META`. Pinned counts in
the tests moved from 48 to 49 series (44 published). See [advent.md](advent.md) D17.
