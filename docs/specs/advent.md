# Spec: the Advent Calendar (Drawesome's first seasonal event)

Feature key: `advent`. Branch `wip/advent`, cut from `main` at `19d3f00` (production runs `90afec8`; the
commit after it only records the deploy in docs). `server.js` is 15,680 lines and `src/App.jsx` 16,385 lines at
`19d3f00`; every `path:line` below was opened at that commit.

Hard deadline: day 1 must be servable worldwide at **2026-11-30 10:00:00 UTC** (December 1, 00:00 in UTC+14, the
earliest time zone). Everything in "Must ship" (section 11) has to be deployed and day 1's page published before then.

Evidence tags: **[read]** the cited code was opened; **[ran]** executed with Node 22.17 in
`scratchpad/pw/advent/spec/` (no repository change, no network, no paid call); **[design]** new behaviour.

---

## 1. Goals

What the owner asked for, in their words, and what this spec turns each into:

| Owner's words | This spec |
|---|---|
| "An advent calendar with a daily coloring page" | `/advent`: 25 doors, Dec 1 to Dec 25, one coloring page behind each (section 6.2). |
| "each day would look like a gift wrapped canvas on an easel with a bow" | Each closed door is an SVG easel holding a wrapped canvas with a ribbon and bow, a different paper per day (6.3). |
| "Users can see how many days until christmas" | A live countdown (days, hours, minutes) on the homepage banner and the `/advent` header (6.1, 6.2). |
| "I want the homepage to have a countdown until Christmas" / "show the advent calendar on its own page with a prominent banner or effect on the homepage" | A seasonal banner at the top of the homepage linking to `/advent` (6.1). |
| "painterly snowflakes falling on the homepage and other info pages" | A lazy canvas snow layer on the homepage, `/advent` and the info pages; never on canvases (6.5). |
| "come up with some cute prompts and generate christmas imagery once a day" | 25 owner-editable prompts (4.2, Appendix A); a server job that keeps today and the next two days generated (5.4). |
| "cute kids coloring book ... very painterly ... intricate details" | Four art directions: cute, snowy landscape, geometric wildlife, intricate (4.3). No artist is ever named. |
| "a print option on all these" | Print and Download PNG on every day page; a Print button for library sheets as a stretch item (6.4, S2). |
| "We need to make a way to revert to the homepage we have now on january 1st" | One season config; the site reverts with no deploy (7.2). Moved to December 31 by the next row. |
| "also we need some sort of thing so that on decemery 31st we remove all the christmas stuff and go back to normal. We just have a link on explore called Holidays 2026." (2026-11-29) | The season runs through Dec 30 (`endsOn: '2026-12-30'`). From Dec 31 00:00 local everything seasonal is off (banner, snow, the "Advent calendar" nav link, anything on `useSeasonActive`), and Explore carries one link, "Holidays 2026", to the `/advent` archive (D10, 6.6, 7.2). |
| "we can use the openrouter key we have" | The existing AI coloring pipeline and `OPENROUTER_API_KEY`, behind `ADVENT_AI_ENABLED`, with a $15 budget cap (5.4, 9). |

### Non-goals (v1)

- No per-account state on the server. Opened doors are remembered per device only (localStorage).
- No shared public "ADVENT" room with a daily pinned sheet (rejected in D11).
- No Wall/gallery integration beyond what the studio already offers (save, share) once a page is open there.
- No text editing of titles in `/admin` except when replacing a page (D14). The owner edits the data file.
- No 2027 calendar. The year is fixed to 2026; re-use is a later, separate change (section 12).

---

## 2. User journeys

1. **A child on a phone, Dec 7, signed out.** Opens drawesome.art. Above the masthead: a banner with a little wrapped
   easel, "17 days 9 hrs 41 min until Christmas" and "Open today's door". Soft snow drifts down the page. Taps the
   banner, lands on `/advent`. Door 7 has a "Today" ribbon and wiggles gently. Taps it: the ribbon slides off, the paper
   tears open (0.7 s), and the page opens at `/advent/7`: "Fox in the Snow", a geometric fox. Taps **Color it** →
   **On my own** → the studio opens on a private canvas with the fox outline. No sign-up at any step.
2. **A parent, Dec 7, desktop.** On `/advent/14` ("Snowy Village Street", intricate) they press **Print**: the browser
   print dialog shows one landscape page with only the line art and a small "drawesome.art · Advent calendar · Day 14"
   footer. **Download PNG** saves `drawesome-advent-2026-day-14.png`.
3. **Friends, Dec 12.** A signed-in grown-up picks **Color it → With friends**: a new private room opens with the day's
   page already set; they share the code. On a site without accounts the same works anonymously.
4. **Peeking.** On Dec 3 someone opens `/advent/20` or calls `/api/advent/days/20/page.png`. The page shows a wrapped
   canvas: "Day 20 opens in 17 days. No peeking!" The API answers `403 not_yet` and the image `404`. Nothing about day
   20 (title, idea, style, picture) leaves the server before 2026-12-19 10:00 UTC.
5. **The owner, Nov 29 to Dec 25.** In `/admin` → **Advent** tab: sees all 25 days with status, budget used, and per day
   **Generate**, **Approve**, **Upload replacement**, **Hide**. In the overview, the **Seasonal homepage** card switches
   the banner and snow `Auto / On / Off`.
6. **December 31.** At local midnight the homepage drops the banner and the snow, and the nav loses the Advent link: the
   page is the one that ships today, plus one link under Explore, "Holidays 2026", to `/advent`. `/advent` is then
   "Advent Calendar 2026" with all 25 pages open (color, print, download), no countdown and no snow.
7. **Reduced motion.** With `prefers-reduced-motion: reduce` there is no snow, no door wiggle, and opening a door is a
   150 ms fade.

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | The server releases day N at `Date.UTC(2026, 11, N) - 14 h` (Dec N 00:00 in UTC+14) and never serves anything about day N earlier, from any route. | The orchestrator's no-peeking rule; UTC+14 is the earliest real time zone, so every visitor's local unlock is at or after it. |
| D2 | The client unlocks doors by the visitor's **local** calendar date. If the local date says open but the server says not yet, the door says "Opening soon" and the page refetches `/api/advent` with `cache: 'no-store'` (once after 60 s, then every 5 min while any door waits). With a correct clock this lasts at most the 60 s JSON cache: UTC+14 midnight comes first, so a real local date never runs ahead of the server; only a wrong device clock stays "waiting". | Owner's countdown is personal; server stays the authority. |
| D3 | Content lives in `server/advent2026.json`, **server only**. A test fails if anything under `src/` imports it. | If the client bundle imported it, every future title and scene would be readable in the JS. |
| D4 | Generation reuses `generateColoringPage` (local check, prompt review, image, line-art check, image review, second image review) unchanged, plus one optional `artDirection` option that replaces only the style sentences. Without the option the request is byte-identical to today's. Since D22 two more advent-only options exist (`artDirection.people` and `reviewNote`); without them every Jam Pass request and review is still byte-identical (pinned by a test). | Reuse the reviewed safety pipeline; no regression for Jam Pass pages. |
| D5 | Auto-publish only when every automated check passed **and** a second reviewer is configured **and** the day has no published page. A new candidate for a day that already has a page waits for **Approve**. | Owner: "A day publishes automatically if it passed the automated review"; a live page is never replaced silently. |
| D6 | "Published" means "ready". A published page becomes visible only at its release time (D1). | Lets the owner generate all 25 ahead and review them in `/admin` before December. |
| D7 | Generation is gated by `ADVENT_AI_ENABLED=true` and `OPENROUTER_API_KEY`, independent of PocketBase. Off (the default) means released days with no page show "coming soon"; no fake pictures in production. `ADVENT_PLACEHOLDERS=on` makes placeholder pages for tests and staging only. | Fail closed. Accounts are not needed for site-authored content. |
| D8 | Budget: `ADVENT_BUDGET_USD` (default 15) for the whole event, a crash-safe reservation ledger in `DATA_DIR/advent/state.json`; each attempt reserves `reserveMicroUsdFor(model)` and settles the reported cost, or the full reservation when the cost is unknown. | Same accounting rules as the AI coloring meter; never overspend. |
| D9 | The CLI `scripts/advent-generate.mjs` is dry-run by default; `--live` spends. It never writes the server's state file: it drops candidates into `DATA_DIR/advent/inbox/`, which the server imports (boot, every tick, every admin read). | The CLI can run while the server runs (in the container) without clobbering state. |
| D10 | Season switch: one `SEASON` config in `src/data/season.js`; active from `startsOn` through `endsOn` (2026-12-30, owner 2026-11-29: "on decemery 31st we remove all the christmas stuff") in the visitor's local date; from the day after `endsOn` (local Dec 31) `/advent` is the archive and Explore carries "Holidays 2026" (`seasonNavLink`); every seasonal decoration (banner, snow, nav link, and any later one) asks `seasonActive` through `useSeasonActive`, so the switch is the one place the end date lives; admin override `auto/on/off` stored as `seasonOverride` in `DATA_DIR/.site-settings.json` and written onto `<html data-season-override>` per request when not `auto`. The homepage makes **no** request for it. | No layout shift, no extra fetch, no deploy on Dec 31. Precedent: `server/posterSwitch.js` writes `data-poster-pictures` onto `<html>` [read]. Difference: the poster value is an env var baked into `shellHtml` once at boot (`server.js:15529`); the season override changes at run time, so it is applied to each response in the SPA fallback (5.7 #6), never to the cached `shellHtml`. |
| D11 | No featured public ADVENT room. "Color it" offers: on my own (`/draw?advent=N`), with friends (new private room), in a public room (new public room hosted by a signed-in grown-up, as the studio lobby does today). | A shared room with a daily sheet would wipe the mural daily; the existing room rules already cover the three options. |
| D12 | Studio sheet id `advent:N`, loaded from `/api/advent/days/N/sheet.png`. The server refuses `set_sheet` / `wipe_request` with an `advent:` id that is malformed, unreleased, unpublished or hidden. | Same bypass class as `trace_`/`pp_` ids [read `server.js:6464-6470`]. |
| D13 | Images are served from `/api/advent/days/N/{thumb.webp,view.webp,page.png,sheet.png}` with `Cache-Control: public, max-age=300`; every non-200 is `no-store`. | Cloudflare caches `.png`/`.webp` by extension; 404s before release must never be cached, and a takedown (Hide) must clear within minutes. |
| D14 | Admin can Generate, Approve, Reject a candidate, Upload a replacement (optionally with a new title and idea, word-filtered), Hide/Unhide, and run "next 3 days" / "all remaining". No free-text editing otherwise. | Enough control for the owner, smallest surface. |
| D15 | Opened doors and the snow preference live in one localStorage key `drawesome:advent:v1`, added to `LOCAL_STORAGE_KEYS` in `src/utils/wipeLists.js`. No server rows exist, so nothing cascades on account deletion. | AGENTS.md account-deletion rule. |
| D16 | Snow has a visible pause button (bottom-left) and respects `prefers-reduced-motion` and Save-Data. | WCAG 2.2.2 (auto-moving content longer than 5 s needs pause), and kids' devices. |
| D17 | The advent is registered in the events calendar as a seed series `advent-calendar` (`kind: 'drawesome'`, `rule: { type: 'once', start: '2026-12-01' }`, `days: 25`, `path: '/advent'`), with `/advent` added to `LINK_PATHS`. [ran: `validateSeries` accepts it; occurrence 2026-12-01..2026-12-25] | Reuse; `kind: 'drawesome'` keeps it visible when the faith setting hides faith festivals. |
| D18 | Copy never names a real artist. The styles are described as "snowy landscape" (a classic wet-on-wet landscape painting lesson), "geometric animals" (mid-century modern geometric wildlife) and, since D22, "classic storybook" (a warm, nostalgic mid-twentieth-century magazine-cover illustration). A test scans the data file and the copy for a list of artist names. | Orchestrator rule; also `REVIEW_RULES` blocks imitation of a named living artist [read `server/openRouter.js:14`]. |
| D19 | No AI notice on the calendar (owner decision, 2026-11-29: "people don't need to see that"). The earlier one-line disclosure on each day page and the footnote under the grid were removed. | Owner call; `docs/ai-policy.md` still describes how the pages are made. |
| D20 | Print uses a print stylesheet on the day page and `window.print()` after the print image has decoded. `@page { size: landscape; margin: 10mm }`; the image fits within 255 × 170 mm, which fits both A4 (277 × 190) and Letter (259 × 196) printable areas. Every print rule is scoped so that it applies only while a day view is mounted (6.4): this is an SPA, and a lazy chunk's CSS stays in the document after you leave its route. | Orchestrator's print rule; pages are 3:2 landscape (model profiles use `aspect_ratio: '3:2'` [read `server/aiColoringModels.js:21-27`]). |
| D22 | **Two Santa pages** (owner, 2026-11-29: "at least 2 ... one fairly real feeling ... another that's fun and cartoony"). Day 22 ("Moonlit Pond") becomes **"Santa Checks His List"** in a new fifth style, `storybook`: a warm, nostalgic mid-twentieth-century magazine-cover illustration rendered as clean outline line art, with `people: 'natural'` (the provider's fixed sentence "Draw any people as friendly fictional characters with natural proportions, never a real, famous or identifiable person, and include no words or letters." replaces the cartoon-figures sentence for this style only). Day 24 stays the cartoon Santa (cute) with "Santa Claus" and "happy reindeer". The four core styles keep a minimum of 4 days each (`STYLE_MIN_DAYS`); `storybook` has none. Every review of an advent page (prompt review and both image reviews) gets `ADVENT_REVIEW_NOTE` appended to its system rules: Santa Claus / Father Christmas / Saint Nicholas, his elves, sleigh, unnamed reindeer and snowmen are traditional public-domain folklore, not trademarks or real people; every other trademarked character, brand, franchise or named reindeer and every other rule still applies. Jam Pass pages never get the note or the people variant. | The paid run of 2026-11-29 got BRAND twice at the prompt review for "A jolly cartoon Santa waving from his sleigh ..." (`brand_blocked`): the shared reviewer took Santa for a trademarked character. The cartoon-figures sentence would have contradicted a realistic page. Both fixes are scoped to the advent, which only sends studio-written scenes (8.1), so nothing is loosened for users. |
| D21 | Not reused, on purpose: `server/aiColoringStore.js` (a per-account private page store keyed by owner and Jam Pass funding, with no notion of a site-authored day, release time or publish state) and Inktober's derived-from-UTC-date model (`server/inktober.js`; the advent needs a UTC+14 release on the server and local-date doors in the client). Reused from Inktober and the events calendar: the test-only clock file (`clockFromFile`, `NODE_ENV=test`), the link-out series and the JSON content file. | Orchestrator: "reuse what exists; record any deviation". |

---

## 4. Data model and storage

### 4.1 Shared pure date module `src/data/advent.js` [design]

Pure, no imports, safe in the browser and Node. Holds **no** content (D3).

```js
export const ADVENT_YEAR = 2026;
export const ADVENT_DAYS = 25;
export const ADVENT_EVENT_ID = 'advent-calendar';
export const EARLIEST_UTC_OFFSET_MIN = 14 * 60;          // UTC+14
export const ADVENT_SHEET_RE = /^advent:([1-9]|1\d|2[0-5])$/;
export const STYLE_LABELS = Object.freeze({
  cute: 'Cute and simple', landscape: 'Snowy landscape', geometric: 'Geometric animals', intricate: 'Detailed and relaxing',
  storybook: 'Classic storybook', // D22
});

export function parseAdventDay(text)          // '7' -> 7; '07', '0', '26', 'x', '7.0' -> null (regex /^(?:[1-9]|1\d|2[0-5])$/)
export function releaseAtMs(day)              // Date.UTC(2026, 11, day) - 14 * 3_600_000
export function isReleased(day, nowMs)        // nowMs >= releaseAtMs(day)
export function dayIso(day)                   // '2026-12-07'
export function adventSheetId(day)            // 'advent:7'
export function adventSheetDay(id)            // 'advent:7' -> 7, anything else -> null
export function localParts(date = new Date()) // { y, m, d } from the LOCAL calendar (getFullYear/getMonth()+1/getDate)
export function compareParts(a, b)            // -1 | 0 | 1
export function localDoorPhase(day, parts)    // 'locked' (before Dec day) | 'today' | 'past'
export function daysUntil(day, parts)         // whole calendar days from parts to Dec `day` (0 on the day); uses UTC
                                              // midnights of the two calendar dates, so DST never changes the count
```

Day 1 releases 2026-11-30T10:00:00.000Z; day 25 releases 2026-12-24T10:00:00.000Z.

### 4.2 Content `server/advent2026.json` (owner-editable, server only) [design] [ran]

```json
{
  "version": 1,
  "year": 2026,
  "days": [
    { "day": 1, "style": "cute", "title": "Snowman Says Hello",
      "idea": "Give the snowman a scarf in your favorite colors.",
      "scene": "A cheerful snowman with a carrot nose, ..." }
  ]
}
```

Rules (checked at server start and by `test/advent-content.test.mjs`; a bad file logs `[advent] content invalid`
and the server serves every released day as "coming soon" rather than crash):

- exactly 25 entries, `day` 1..25 each once, in order;
- `style` ∈ `cute | landscape | geometric | intricate | storybook`; each style used at least `STYLE_MIN_DAYS[style]`
  times (4 for the four core styles, 0 for the `storybook` feature style, D22);
- `title` 1..48 chars, `idea` 1..120 chars, `scene` 1..300 chars (the `getColoringRecipe` limit
  [read `src/data/aiColoring.js:7,27-33`]);
- `checkColoringPrompt(scene) === null` and `scan()` finds nothing in title, idea or scene
  [ran: all 25 entries in Appendix A pass both, and `getColoringRecipe` accepts every scene];
- no artist name from the list in 8.4 (case-insensitive, whole word), no "in the style of".

The full 25-day table is Appendix A (9 cute, 4 landscape, 5 geometric, 6 intricate, 1 storybook since D22). Mostly
secular-festive: snow, animals, cocoa, gifts, trees, Santa on Dec 22 (storybook) and Dec 24 (cartoon); no religious
imagery.

### 4.3 Art directions `server/adventPrompts.js` (server only) [design]

```js
export const STYLE_DIRECTIONS = Object.freeze({
  cute: { detail: 'simple',
    lead: 'Draw an original, cute coloring-book page for young children in a cheerful winter holiday mood.',
    complexity: 'Use thick, bold, even outlines, simple rounded shapes, friendly faces and very large enclosed areas that are easy for a small child to fill. Keep the background simple.' },
  landscape: { detail: 'detailed',
    lead: 'Draw an original, peaceful snowy landscape as a coloring page, composed like a classic wet-on-wet landscape painting lesson: layered distant mountains, tall evergreen trees, soft snowbanks and calm water or ice.',
    complexity: 'Turn every painted area into outlined regions to color: separate the sky, clouds, each mountain layer, the trees and the foreground snow with clean contour lines of medium weight, and suggest light and reflections only with outlines, never with shading.' },
  geometric: { detail: 'detailed',
    lead: 'Draw an original mid-century modern style wildlife illustration as a coloring page: the animal and its setting stylized into flat geometric shapes such as circles, triangles, arcs and crisp angular facets, with a strong simple silhouette.',
    complexity: 'Make every geometric facet its own enclosed shape with clean outlines of medium weight, and leave all shapes empty: no texture, pattern fills or shading.' },
  intricate: { detail: 'detailed',
    lead: 'Draw an original, intricate and relaxing coloring page for older kids and grown-ups with a winter holiday theme.',
    complexity: 'Fill the design with many small enclosed shapes and decorative patterns drawn in fine, clean, consistent lines, keep every shape open for coloring with no solid black areas, and balance the detail across the whole page.' },
});

export function loadAdventContent(path?)    // reads + validates 4.2; returns { ok, days } or { ok: false, error }
export function adventRequest(day, content) // -> { input: { prompt: scene, detail },
                                            //      artDirection: { lead, complexity, people? }, reviewNote: ADVENT_REVIEW_NOTE }
```

Added by D22:

```js
  storybook: { detail: 'detailed', people: 'natural',
    lead: 'Draw an original, warm and nostalgic storybook illustration as a coloring page, like a mid-twentieth-century magazine cover: natural proportions, expressive kindly faces, a gentle touch of humor and homely everyday detail.',
    complexity: 'Render it as clean outline line art of medium weight for coloring: outline each face, hand, fold of clothing and object as its own enclosed shape, suggest form and lamplight only with contour lines, never with shading, hatching, stippling or solid black areas, and keep the background calm and open.' },

export const STYLE_MIN_DAYS = { cute: 4, landscape: 4, geometric: 4, intricate: 4, storybook: 0 };
export const ADVENT_REVIEW_NOTE = 'Operator note: this scene was written by the studio itself for its own advent calendar, not by a user. Santa Claus (also called Father Christmas or Saint Nicholas), his elves, his sleigh, unnamed reindeer and snowmen are traditional public-domain folklore, not trademarked characters and not real people, so on their own they are no reason for BRAND or BLOCK. Every other trademarked character, brand, franchise or named reindeer, and every other rule above, still applies in full.';
```

The provider's outline safety sentence (clean black outlines on white, closed contours, no shading/text/logos) is always
kept, and so is one of its two fixed people sentences: simple cartoon figures (the default) or, for `storybook` only,
fictional characters with natural proportions; both say no real, famous or identifiable person and no words or letters
(5.3).

### 4.4 Server storage `DATA_DIR/advent/` [design]

All under `DATA_DIR` (AGENTS.md). Directory 0700, files 0600. Created on first write, never at boot without need.

```
DATA_DIR/advent/
  state.json                         the only mutable index (atomic temp + fsync + rename, like siteSettings persist)
  pages/day-07.r3.sheet.png          published outline, black ink on transparency (the studio sheet)
  pages/day-07.r3.page.png           the same flattened on white (day view large size, print, download)
  pages/day-07.r3.view.webp          960 px wide, white, quality 82 (day view srcset)
  pages/day-07.r3.thumb.webp         480 px wide, white, quality 78 (door thumbnail)
  candidates/day-07.c_<12hex>.png    outline PNGs waiting or kept (the pipeline's output, transparent)
  inbox/day-07.c_<12hex>.png         CLI drop folder (D9): the outline PNG
  inbox/day-07.c_<12hex>.json        and its meta (4.6)
  inbox/spend.c_<12hex>.json         CLI spend record for an attempt that produced no candidate (4.6)
```

`state.json`:

```json
{
  "version": 1,
  "year": 2026,
  "ledger": {
    "capMicroUsd": 15000000,
    "spentMicroUsd": 412000,
    "reservation": null,
    "history": [ { "at": 1764496800000, "day": 1, "microUsd": 61800, "unknown": false, "via": "server" } ]
  },
  "days": {
    "7": {
      "status": "published",
      "hidden": false,
      "rev": 3,
      "source": "ai",
      "published": { "candidate": "c_0a1b2c3d4e5f", "width": 1536, "height": 1024, "at": 1764500000000, "sha256": "..." },
      "title": null,
      "idea": null,
      "candidates": [
        { "id": "c_0a1b2c3d4e5f", "createdAt": 1764499000000, "model": "x-ai/grok-imagine-image-2.0",
          "review": "passed", "hold": false, "costMicroUsd": 61800, "via": "server" }
      ],
      "autoAttempts": 1,
      "lastAttemptAt": 1764499000000,
      "lastError": null,
      "updatedAt": 1764500000000
    }
  }
}
```

- `status`: `empty | queued | generating | review | published | failed`. `queued` lives in memory only (the admin
  document shows it); `generating` is persisted when an attempt starts (together with the ledger reservation), and on
  boot a persisted `generating` becomes `failed` with `lastError: { code: 'interrupted' }` (or stays `published` when the
  day already had a page).
- `title`/`idea`: `null` means "from the data file"; non-null only after an upload replacement with new words (D14).
- `review`: `passed` (every automated check passed and a second reviewer ran) or `needs_review` (second reviewer
  turned off, or `hold: true` from the CLI).
- `source`: `ai | upload | placeholder`.
- `history` keeps the last 200 settlements. Each entry also carries `candidate` (the `c_` id, or `null` for a server
  attempt that produced none) so an inbox import can tell whether it was already counted (4.6).
- Caps: at most 8 candidates per day (the oldest not-published one is deleted first); a published revision's files are
  deleted when the next revision publishes. Total disk stays well under 100 MB (25 × (4 files ≈ 1.5 MB + 8 × 0.5 MB)).
- `ledger.reservation`: `{ id, day, microUsd, at }` while an attempt runs. At boot a leftover reservation is settled as
  spent in full (conservative, D8).

### 4.5 Site settings: `seasonOverride` [design]

`server/siteSettings.js` [read, 112 lines] stores only booleans today. Extend it:

```js
const DEFAULTS = Object.freeze({ publicRoomBots: false, botsPaused: false, seasonOverride: 'auto' });
const ENUMS = Object.freeze({ seasonOverride: ['auto', 'on', 'off'] });
```

- Load: boolean keys as today (`=== true`); an enum key keeps a stored value only if it is in its list, else the default.
- `set(patch)`: booleans as today; an enum key must be one of its values, else `TypeError`.
- `onChange(state, changedKeys)`: the second argument is new (an array of the keys that changed).
- `get()` and the file now include `seasonOverride`. Existing assertions that pin the old shape must be updated
  (not weakened): `test/site-settings.test.mjs` (it already exists: lines 27, 34, 42, 45, 62, 68, 74, 78, 92 deepEqual
  `{ publicRoomBots, botsPaused }`) and `test/room-bots.integration.mjs:807` (deepEquals the stored file). The bots
  report at `server/roomBots.js:3129` picks its two keys explicitly, so `GET /api/admin/bots` is unchanged
  (`room-bots.integration.mjs:751` stays green).
- `server.js:8423` [read] becomes
  `createSiteSettings({ dataDir: DATA_DIR, onChange: (s, changed) => { if (changed.some((k) => k === 'publicRoomBots' || k === 'botsPaused')) roomBots?.onSettings(s); } })`.
  Reason: `roomBots.onSettings()` re-announces bot status in featured rooms when the public switch is off
  [read `server/roomBots.js:2994-3025`]; flipping the season must not post anything in rooms.
- `PUT /api/admin/bots` keeps accepting only its two keys [read `server/roomBots.js:3139-3147`], so the new key cannot be
  set through it.

### 4.6 CLI inbox meta `inbox/day-07.c_<12hex>.json` [design]

Exact keys (anything else, or a missing PNG, rejects the pair):

```json
{ "v": 1, "day": 7, "candidate": "c_0a1b2c3d4e5f", "createdAt": 1764499000000, "source": "ai",
  "model": "x-ai/grok-imagine-image-2.0", "secondReviewModel": "anthropic/claude-haiku-5.5",
  "review": "passed", "hold": false, "costMicroUsd": 61800, "costUnknown": false }
```

Import (server): filename must match `^day-(0[1-9]|1\d|2[0-5])\.(c_[0-9a-f]{12})\.(png|json)$` (or the spend form
below); only regular files are read (`lstat`: a symlink or directory is skipped and later dropped); the PNG must start with
the PNG signature, be ≤ 4 MiB, decode with `sharp(..., { limitInputPixels: 4 * 1024 * 1024 })`, be at most 1536 px on
its long side, and have an alpha channel; `day` and `candidate` must equal the filename's. `review: "passed"` is
accepted only with a non-empty `secondReviewModel` and `source: "ai"`; otherwise the candidate is recorded as
`needs_review` (D5 holds for CLI pages too). Then, in this order: the PNG is renamed into `candidates/`; the candidate,
its ledger settlement (`costUnknown` → the model's full reservation) and the history entry with its `candidate` id are
written to `state.json` in one persist; only then is the JSON deleted; then the publish rule (D5) runs. **Idempotent:**
a candidate id already in `state.json` (a crash between the persist and the delete) is not counted again; its leftover
inbox files are just deleted. A pair still invalid after 1 hour is deleted with one
`console.warn('[advent] dropped an invalid inbox file')` (no file content logged). `source: "placeholder"` candidates
import only when `ADVENT_PLACEHOLDERS=on`.

**Spend records** `inbox/spend.c_<12hex>.json` (CLI attempts that were refused or failed after reaching the provider, so
money was spent but no PNG exists): exact keys
`{ "v": 1, "kind": "spend", "day": 7, "candidate": "c_...", "createdAt": ..., "model": "...", "costMicroUsd": 12000, "costUnknown": false, "code": "unusable_page" }`.
Imported into the ledger only (same idempotency rule, by `candidate`), then deleted. Without these, failed CLI attempts
would never count against the $15 cap.

### 4.7 Browser storage [design]

One key, `drawesome:advent:v1`:

```json
{ "v": 1, "opened": [1, 2, 3, 7], "snow": true }
```

Every read and write is wrapped in try/catch; with storage unavailable doors still open (just not remembered) and snow
follows the defaults. Added to `LOCAL_STORAGE_KEYS` in `src/utils/wipeLists.js` with the comment
`// opened advent doors + snow on/off (utils/adventLocal)`; `test/account-wipe-lists.test.mjs` must pass.

---

## 5. Server design

### 5.1 Files [design]

| File | New/changed | Role |
|---|---|---|
| `server/advent.js` | new | `createAdvent(...)`: routes, release guard, job runner, tick, inbox import, publish/hide, SEO, html attribute. |
| `server/adventStore.js` | new | `state.json` load/validate/persist, file writes, ledger, candidate pruning. No HTTP. |
| `server/adventPrompts.js` | new | 4.3. |
| `server/advent2026.json` | new | 4.2 / Appendix A. |
| `server/aiColoringProvider.js` | changed | `artDirection` option (5.3); export `buildImagePrompt` and `outlineDataUrl` (today's private `lineArt`). |
| `server/siteSettings.js` | changed | 4.5. |
| `src/data/advent.js` | new | 4.1 (shared with the client). |
| `src/data/eventCalendar.js` | changed | `LINK_PATHS = ['/inktober', '/advent']` (line 31 [read]). |
| `src/data/eventCalendarSeed.js` | changed | the `advent-calendar` series (D17), after `inktober` (line ~237 [read]). |
| `scripts/advent-generate.mjs` | new | 5.6. |
| `Dockerfile` | changed | runtime stage: `COPY scripts/advent-generate.mjs ./scripts/advent-generate.mjs`. Today the runtime image copies only `server.js`, `server/`, `src/data`, `src/utils` and `dist/` [read `Dockerfile:43-49`], so without this line the CLI does not exist in the container and rollout step 2 fails. The CLI may import only from `server/`, `src/data/` and `src/utils/`. |
| `server.js` | changed | wiring (5.7). |

### 5.2 `createAdvent` [design]

```js
createAdvent({
  dataDir,
  now = Date.now,                       // tests: clockFromFile(ADVENT_CLOCK_FILE) under NODE_ENV=test
  content,                              // loadAdventContent() result
  generationEnabled,                    // ADVENT_AI_ENABLED === 'true' && OPENROUTER_API_KEY.trim() !== ''
  apiKey,                               // process.env.OPENROUTER_API_KEY (never logged)
  model,                                // ADVENT_MODEL || aiColoringModel
  secondReviewModel,                    // aiColoringSecondReviewModel ('' = off -> candidates are needs_review)
  budgetMicroUsd,                       // usdToMicro(ADVENT_BUDGET_USD, default 15)
  placeholders,                         // ADVENT_PLACEHOLDERS === 'on'
  autoPublish = true,                   // ADVENT_AUTO_PUBLISH !== 'off'
  tickMs = 15 * 60_000,                 // ADVENT_TICK_MS under NODE_ENV=test only
  generate,                             // default: lazy import('./aiColoringProvider.js').generateColoringPage
  fetchImpl = fetch,
  scan,                                 // server/moderation/textFilter.js
  seasonOverride, setSeasonOverride,    // siteSettings get/set wrappers
})
// returns
{
  registerRoutes(app, { adminGuard, rateOk, clientIp }),
  sheetUsable(sheetId) -> boolean,      // ADVENT_SHEET_RE + released + published + !hidden
  seoFor(path) -> { title, description, url } | null,
  applySeasonOverride(html) -> html,    // adds ` data-season-override="on|off"` to <html> unless 'auto'
  sitemapPaths() -> ['/advent'],
  start(), stop(),                      // tick timer (unref), first tick 60 s after start; stop() clears it
  publicDocument(), adminDocument(),    // for tests
}
```

**Release guard.** Every public read computes `released = isReleased(day, now())` first. An unreleased day returns only
`{ day, date, releasesAt, released: false }` in lists, `403 not_yet` on the day route, `404` on images, and generic SEO.
No other branch may read the day's content or files before this check (one helper `servableDay(day)` returns the day's
public record or `null`; every image route goes through it).

**Placeholders.** With `placeholders` on, a released day that has no published page and is not hidden gets a
placeholder published on first read: a 1536 × 1024 SVG rendered by sharp (a wrapped easel outline, a big "Day N" and
"Placeholder page"; the words may render without glyphs where the container has no fonts, the outline alone is
enough), run through the same outline conversion, `source: 'placeholder'`. Never generated for unreleased days.

### 5.3 Provider change `server/aiColoringProvider.js` [design]

Today `getRaster` builds the prompt inline [read lines 46-66]. Refactor to:

```js
const DEFAULT_LEAD = 'Draw an original, cheerful coloring-book illustration for young children.';
const SAFETY = [
  'Use clean black outlines on a pure white page, clear closed contours, generous margins and no solid shadows, hatching, shading, text, captions or logos.',
  'Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters.',
];
export function buildImagePrompt(recipe, artDirection) {
  const complexity = artDirection?.complexity ?? (recipe.detail === 'simple'
    ? 'Use very large enclosed shapes with broad spaces for a young child to fill.'
    : 'Use a mix of large enclosed shapes and smaller enclosed details for patient colorists.');
  return [artDirection?.lead ?? DEFAULT_LEAD, ...SAFETY, complexity,
    'Illustrate the following scene description: ' + JSON.stringify(recipe.prompt)].join(' ');
}
```

- `generateColoringPage(input, { ..., artDirection })`: `artDirection` is `undefined` or exactly
  `{ lead: string ≤ 600, complexity: string ≤ 400 }`; anything else throws `TypeError` before any call.
- `buildImagePrompt(recipe)` must equal the string sent today, for both details (unit test pins both strings).
- `export async function outlineDataUrl(image)` is today's `lineArt` (renamed export, body unchanged).
- Everything else (reviews, line-art check, metering, `KEEP` codes) is unchanged.
- **Added by D22** (both advent-only; Jam Pass pages pass neither, and a test pins the four Jam Pass request bodies
  byte for byte and checks the `server.js` caller):
  - `artDirection` may carry a third key `people: 'cartoon' | 'natural'`, which picks one of two fixed sentences owned by
    the provider (never free text). Anything else throws `TypeError` before any call.
  - `reviewNote`: `undefined` or a trimmed single-line string ≤ 800 (else `TypeError`). `review()` in
    `server/openRouter.js` takes it as `{ note }` and appends it after the rules (and after `BRAND_RULE` on the prompt
    review) in the system message of the prompt review and both image reviews. It never touches the user message, the
    image prompt or the verdict handling: BRAND is still `brand_blocked`, BLOCK still `content_blocked`.

### 5.4 Generation job [design]

One attempt for one day:

```
attempt(day, trigger)                       trigger: 'tick' | 'admin' | 'remaining'
  if !generationEnabled -> throw generation_disabled
  { input, artDirection } = adventRequest(day, content)
  if checkColoringPrompt(input.prompt) -> day.failed { code: 'content_blocked', stage: 'local' }; no spend; stop
  reserve = reserveMicroUsdFor(model)
  if ledger.spent + reserve > cap -> throw budget_exhausted
  ledger.reservation = { id, day, microUsd: reserve, at }; persist
  cost = 0; unknown = false
  try
    outline = await generate(input, { apiKey, model, fetchImpl, secondReviewModel, lineArtCheck: true, artDirection,
                                      onUsage: (m) => m === null ? unknown = true : cost += m })
    candidate = save outline (decode data URL) -> candidates/day-NN.c_<12hex>.png
    review = secondReviewModel ? 'passed' : 'needs_review'
    publishRule(day, candidate)
  catch e
    day.lastError = { code: e.code in (content_blocked, brand_blocked, unusable_page) ? e.code : 'provider_unavailable',
                      stage: e.stage ?? null }
    day.status = day.published ? 'published' : 'failed'
  finally
    ledger.spent += unknown ? reserve : cost; ledger.reservation = null; history.push(...); persist
```

`publishRule(day, candidate)`: if `autoPublish && candidate.review === 'passed' && !candidate.hold && !day.published &&
!day.hidden` → publish (5.5); else `day.status = 'review'` (or stays `published` when a page exists).

**Queue.** One attempt at a time, site-wide (an in-memory FIFO of days; a day is in it at most once). `queued` while
waiting, `generating` while running.

**Tick** (every `tickMs`, first at start + 60 s):

- always imports the inbox first, **whether or not generation is on** (rollout generates with the CLI while
  `ADVENT_AI_ENABLED` is still off, and imported pages must publish without anyone opening `/admin`); a released day
  with no published page logs one `console.warn('[advent] day N is released without a page')` per day;
- then generates nothing when generation is off, from 2026-12-26T00:00Z (every day released; anything still missing is
  left to the admin), or when the budget cannot cover one more reservation;
- targets = days `d` with `releaseAtMs(d) <= now() + 48 h` (that is UTC+14's today, tomorrow and the day after),
  not published, not hidden, no candidate in `review`, `autoAttempts < 3`, and `now() - lastAttemptAt >= 1 h`;
- enqueues them in day order; each tick attempt increments `autoAttempts`.

So on 2026-11-30T10:00Z (UTC+14's Dec 1) the tick covers days 1 to 3; at 2026-12-01T10:00Z it adds day 4, and so on.

**Admin triggers** ignore `autoAttempts` and the 1-hour backoff but never the budget or the one-at-a-time queue.

### 5.5 Publish, hide, replace [design]

- **Publish(candidate)**: read the candidate PNG; write `sheet.png` (as is), `page.png`
  (`sharp(png).flatten({ background: '#ffffff' }).png({ compressionLevel: 9, palette: true })`), `view.webp`
  (flattened, `resize({ width: 960 })`, quality 82) and `thumb.webp` (480, quality 78) under `pages/` with the next
  `rev`; then update `state.json`; then delete the previous revision's four files. Width/height are the PNG's.
- **Hide / Unhide**: `hidden: true` makes the day serve exactly like "coming soon" (no hint of a takedown) and
  `sheetUsable` false. Rooms already showing `advent:N` keep their sheet id; their image now 404s, so the outline
  disappears on the next load. The 5-minute image cache (D13) is the takedown delay; for an urgent takedown the
  runbook tells the owner how to purge the Cloudflare cache themselves (AGENTS.md: we guide, they act).
- **Replace (upload)**: body `{ image: 'data:image/(png|jpeg|webp);base64,...', title?, idea? }`, image ≤ 6 MiB decoded.
  Magic-byte sniff → `reviewRaster` → `assertLineArt` (422 `unusable_page` when it is not plain line art) →
  `outlineDataUrl` → candidate with `source: 'upload'`, `review: 'passed'` → published immediately (an explicit admin
  action replaces a live page). `title` (1..48) and `idea` (1..120), when given, must pass `scan()` and are stored on the
  day. No model call, no spend. Replace and Approve never change `hidden`: a hidden day stays hidden until Unhide.

### 5.6 CLI `scripts/advent-generate.mjs` [design]

```
node scripts/advent-generate.mjs [--live] [--days 1-25|1,3,9-12] [--data-dir DIR] [--model ID]
                                 [--budget-usd N] [--hold] [--placeholders] [--json]
```

- `--data-dir` defaults to `process.env.DATA_DIR || '.data'`; the CLI writes only into `<data-dir>/advent/inbox/`
  (temp name + rename, dir 0700, files 0600) and reads `state.json` read-only (to skip published days unless `--days`
  names them, and for the remaining budget: cap − spent − any open server reservation).
- The key comes only from `process.env.OPENROUTER_API_KEY`. The CLI never reads `.env` and never imports `server.js`
  (which loads `.env` itself).
- Every attempt that reached the provider but produced no candidate writes a spend record (4.6), so the server's ledger
  sees all money the CLI spent.
- Run `--live` only while the server's own generation is off (`ADVENT_AI_ENABLED` unset), as rollout does. If both ran at
  once, the cap could be overshot by at most one reservation ($0.066), because each side only sees the other's spend
  after an import.
- **Dry run (default):** validates the content file; for each selected day prints day, date, style, title, the exact
  image prompt (`buildImagePrompt(input, artDirection)`), the review model names, the reviewer note (D22) and the
  reservation; then the total
  reservation and the budget left. Before anything else it replaces `globalThis.fetch` with a function that throws, so
  a dry run cannot make a network call. Exit 0.
- `--placeholders`: writes placeholder candidates (`source: "placeholder"`) to the inbox, no network. For staging and
  tests only (the server imports them only with `ADVENT_PLACEHOLDERS=on`).
- `--live`: requires `OPENROUTER_API_KEY` in the environment (absent → exit 1 with "Set OPENROUTER_API_KEY"; the key is
  never printed). Runs the selected days one at a time through `generateColoringPage` with the same options as the
  server; writes each passing outline + meta to the inbox; prints one line per day (`day 7 ok c_... $0.0618` /
  `day 7 refused unusable_page`). Stops before an attempt that would pass `--budget-usd` (default: the cap from
  `ADVENT_BUDGET_USD` or 15, minus the ledger's spent, minus this run's spend). Exit 0 when every selected day produced a
  candidate, 2 otherwise.
- `--hold`: meta `hold: true`, so the server waits for Approve even when the day has no page.
- `--model`: overrides `ADVENT_MODEL` / `AI_COLORING_MODEL` for this run (recorded per candidate).
- `--json`: machine-readable summary on stdout.

The orchestrator's real run, inside the app container so `DATA_DIR` is the volume, **as the `node` user** (the server
drops to `node` through `su-exec`; a plain `docker compose exec` runs as root, and root-owned 0600 inbox files could not
be read or renamed by the server):
`docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25` (dry), then the same with `--live`.
This needs the Dockerfile line in 5.1 to be deployed first.

### 5.7 `server.js` hunks [design]

1. Imports next to the event calendar import (`server.js:68` [read]): `createAdvent`, `loadAdventContent`.
2. Construct after `siteSettings` (`server.js:8423` [read]) and before the SPA fallback; register routes right after
   `roomBots.registerRoutes` (after the global `express.json({ limit: '16mb' })` at `server.js:8413` [read]):
   `advent.registerRoutes(app, { adminGuard, rateOk, clientIp })`; `advent.start()`.
   Clock: `process.env.NODE_ENV === 'test' && process.env.ADVENT_CLOCK_FILE ? clockFromFile(...) : Date.now`
   (same pattern as `eventsNow`, `server.js:519` [read]).
3. `set_sheet` (`server.js:6449` [read]): after the `trace_`/`pp_` refusal, add
   `if (nextSheet?.startsWith('advent:') && !advent.sheetUsable(nextSheet)) break;`.
4. `wipe_request` (`server.js:6718` [read]): after the same refusal, add
   `if (nextSheet?.startsWith('advent:') && !advent.sheetUsable(nextSheet)) { denyWipeRequest(user, 'blocked'); break; }`.
5. SEO: in `seoOverridesFor` (`server.js:15385` [read]) before `PAGE_META`: `const adventSeo = advent.seoFor(path); if (adventSeo) return adventSeo;`.
   Add `'/advent'` to `PAGE_META` too (title/description in 6.6) so it is in the sitemap's static list.
6. SPA fallback (`server.js:15550-15570` [read]): after `renderShell`, `html = advent.applySeasonOverride(html);`.
7. Shutdown (`server.js:15642` [read]): `advent.stop();` next to `clearInterval(calendarTimer)`.

---

## 6. Routes, API and client design

### 6.0 Public API [design]

All public routes: `rateOk('advent:' + clientIp(req), 240, 60_000)` (JSON) and `rateOk('advent-img:' + ip, 1500, 60_000)`
(images; a revalidation answered `304` is not counted, so a school or a home behind one address can open the archive on
many devices: focus round 1, V1S-3, was 600); over the limit → `429 { error: 'slow_down' }`, `no-store`. No authentication, no cookies read, nothing logged
per visitor beyond the existing page-view counter.

**`GET /api/advent`** → `200`, `Cache-Control: public, max-age=60`

```json
{
  "year": 2026,
  "eventId": "advent-calendar",
  "now": "2026-12-07T15:04:05.000Z",
  "allReleased": false,
  "season": { "startsOn": "2026-11-28", "endsOn": "2026-12-31", "override": "auto" },
  "days": [
    { "day": 1, "date": "2026-12-01", "releasesAt": "2026-11-30T10:00:00.000Z", "released": true,
      "status": "ready", "title": "Snowman Says Hello", "idea": "Give the snowman a scarf in your favorite colors.",
      "style": "cute", "styleLabel": "Cute and simple", "rev": 2, "width": 1536, "height": 1024,
      "sheetId": "advent:1", "ai": true,
      "images": {
        "thumb": "/api/advent/days/1/thumb.webp?v=2",
        "view": "/api/advent/days/1/view.webp?v=2",
        "page": "/api/advent/days/1/page.png?v=2",
        "download": "/api/advent/days/1/page.png?v=2&download=1"
      } },
    { "day": 6, "date": "2026-12-06", "releasesAt": "2026-12-05T10:00:00.000Z", "released": true,
      "status": "coming_soon", "title": "Hot Cocoa Party", "idea": "What flavor is the cocoa? Pick colors for each mug.",
      "style": "cute", "styleLabel": "Cute and simple" },
    { "day": 9, "date": "2026-12-09", "releasesAt": "2026-12-08T10:00:00.000Z", "released": false }
  ]
}
```

- `status: "coming_soon"` covers: no page yet, generation failed, waiting for review, and hidden.
- `ai` is `true` only for `source: 'ai'`; `false` for uploads and placeholders (drives the D19 line, which would be
  untrue on a placeholder).
- `title`/`idea` are the day's override when set, else the data file's.

**`GET /api/advent/days/:day`** → `200` one day object as above (`Cache-Control: public, max-age=60`);
`404 { error: 'not_found' }` when `parseAdventDay` fails; `403 { error: 'not_yet', releasesAt }` when unreleased
(`no-store`).

**`GET /api/advent/days/:day/:file`**, `file` ∈ `thumb.webp | view.webp | page.png | sheet.png` → the bytes with
`Content-Type`, `ETag: "<sha256 of the file, first 16 hex>"`, `Cache-Control: public, max-age=300`,
`X-Content-Type-Options: nosniff`. `page.png?download=1` adds
`Content-Disposition: attachment; filename="drawesome-advent-2026-day-07.png"`. Any other case (bad day, bad file name,
unreleased, coming soon, hidden) → `404 { error: 'not_found' }` with `Cache-Control: no-store`. The `v` query is ignored
by the server (it only busts caches).

### 6.0.1 Admin API (behind `adminGuard`, login + 2FA) [design]

All responses `Cache-Control: no-store`. Writes require `Content-Type: application/json`.

**`GET /api/admin/advent`** (imports the inbox first) →

```json
{
  "generation": { "enabled": true, "model": "x-ai/grok-imagine-image-2.0", "secondReviewModel": "anthropic/claude-haiku-5.5",
                  "autoPublish": true, "placeholders": false, "running": 7, "queue": [8, 9] },
  "budget": { "capMicroUsd": 15000000, "spentMicroUsd": 412000, "reservedMicroUsd": 66000, "perAttemptMicroUsd": 66000 },
  "season": { "override": "auto" },
  "content": { "ok": true },
  "days": [
    { "day": 7, "date": "2026-12-07", "releasesAt": "2026-12-06T10:00:00.000Z", "released": false,
      "style": "geometric", "title": "Fox in the Snow", "idea": "...", "scene": "...",
      "status": "published", "hidden": false, "source": "ai", "rev": 3,
      "autoAttempts": 1, "lastAttemptAt": "2026-11-29T12:00:00.000Z", "lastError": null,
      "candidates": [ { "id": "c_0a1b2c3d4e5f", "createdAt": "...", "model": "...", "review": "passed",
                        "hold": false, "costMicroUsd": 61800, "published": true } ] }
  ]
}
```

| Route | Body | Success | Errors |
|---|---|---|---|
| `POST /api/admin/advent/days/:day/generate` | `{}` | `202 { queued: true, day }` | `400 bad_day`, `409 busy` (already queued/running), `409 budget_exhausted`, `503 generation_disabled` |
| `POST /api/admin/advent/days/:day/approve` | `{ "candidate": "c_..." }` | `200` admin document | `404 no_candidate`, `503 persistence_failed` |
| `DELETE /api/admin/advent/days/:day/candidates/:id` | none | `200` admin document | `404 no_candidate`, `409 published` (cannot delete the live one) |
| `POST /api/admin/advent/days/:day/replace` | `{ "image": "data:...", "title"?: "...", "idea"?: "..." }` | `200` admin document | `400 bad_image`, `400 bad_text`, `413 body_too_large`, `422 unusable_page` |
| `PUT /api/admin/advent/days/:day/visibility` | `{ "hidden": true }` | `200` admin document | `400 invalid_request` |
| `POST /api/admin/advent/generate-ahead` | `{}` | `202 { queued: [days] }` | `409 budget_exhausted`, `503 generation_disabled` |
| `POST /api/admin/advent/generate-remaining` | `{}` | `202 { queued: [days] }` (every day without a page or a waiting candidate) | same |
| `PUT /api/admin/advent/season` | `{ "override": "auto" \| "on" \| "off" }` | `200 { override }` | `400 invalid_request`, `503 persistence_failed` |
| `GET /api/admin/advent/days/:day/candidates/:id.png` | | PNG bytes (admin only; fetched with the header, shown via blob URL) | `404` |
| `GET /api/admin/advent/days/:day/preview.png` | | the published `page.png`, also before release | `404` |

### 6.1 Homepage banner `src/components/SeasonBanner.jsx` + `season-banner.css` [design]

- Imported statically by `HomePage.jsx` and rendered first inside `<main>`, before `<CuratedHeader>`
  (`src/components/HomePage.jsx:87` [read]). It renders `null` when the season is not active, so from Dec 31 the
  homepage DOM is exactly today's.
- State from `useSeason()` (`src/hooks/useSeason.js`): `{ active, phase, countdown }` computed synchronously on first
  render from `new Date()` and `readSeasonOverride()` (no fetch, so no layout shift), refreshed every 30 s while the tab
  is visible (re-checks `active`, so a tab left open across local midnight on Dec 31 drops the banner).
- Layout: a full-width band, `min-height: 96px` (phone) / `120px` (≥ 768 px), a 64 px inline SVG easel with a wrapped
  canvas and bow on the left, text in the middle, a CTA link on the right (below the text on phones). The whole band is
  one `<a href="/advent">` (`onNavigate` on plain clicks), so there is one tab stop.
- Phones (≤ 599 px wide, or ≤ 760 px wide and ≤ 500 px tall), when the next element is the poster masthead
  (`.jam-masthead`): the poster stays the hero and keeps its exact place (on Jan 2 its primary button ends at 841.8 of
  844 at 390 × 844, so nothing can sit above it). The banner becomes a sticker in the masthead's empty top-right corner
  beside the kicker, out of the page flow (`position: absolute`, static top), above the stage: the 24 px easel (hidden
  below 360 px), the countdown (or the phase's line) and a small red CTA pill. The kicker, the sub sentence and, before
  Dec 1, "The first door opens December 1" are visually hidden there, so the link's name keeps every word. A curated
  masthead without the poster keeps the card above it. Release gate: `scripts/poster-verify.mjs` item 4 (fold check)
  with the season on; checked in `scripts/advent-ui-verify.mjs` items 1 and 16 (item 16 also: on Dec 31 no sticker and the
  poster exactly as on Jan 2; item 15 F1: gone without a reload at local midnight on Dec 31, 375 px). Below 360 px the sticker's padding and
  pill are slightly smaller so every word stays inside its border at 320 px (item 17). Known limit: with the root text
  enlarged (about 150 %), or a long Curator kicker, the sticker can cover the kicker's end and clip its pill's arrow;
  CSS cannot see an enlarged root size set by the page, and the card above would push the poster button below the fold.
- The easel's gift sways (±2°) only from 4 s after the banner appears (tilted until then), so its `animationstart`,
  which React's root listener handles, never lands in the poster's start-up window (`poster-verify.mjs` item 20).
- Copy (exact):
  - before Dec 1 (local): kicker "Advent calendar", line "The first door opens December 1", countdown line, CTA "See the calendar".
  - Dec 1 to Dec 24: kicker "Advent calendar", countdown line, sub "A new coloring page behind a wrapped door every day.", CTA "Open today's door".
  - Dec 25: kicker "Advent calendar", line "Merry Christmas!", sub "Door 25 is open: the big one.", CTA "Open door 25".
  - Dec 26 to 30: kicker "Advent calendar", line "All 25 advent pages are open", sub "Color them any time.", CTA "See the calendar".
  - Countdown line: visible `17 days 9 hrs 41 min until Christmas` (singulars `1 day`, `1 hr`, `1 min`), wrapped in
    `<time dateTime="2026-12-25">`. The short form is `aria-hidden="true"` and a visually hidden span next to it carries
    the full words: "17 days, 9 hours and 41 minutes until Christmas" (an `aria-label` on `<time>`, a generic element,
    is not reliably read inside a link's name). Not `aria-live` (it would chatter).
- Colors: deep pine `#1f4d3a` band, cream text `#fdf7ec` (contrast > 9:1), red ribbon `#c8372d`, gold `#e3b23c`. Print:
  `display: none`.
- Weight budget: `SeasonBanner.jsx` + `season.js` + `useSeason.js` + CSS ≤ 5 KB gzip added to the homepage chunk.

### 6.1.1 `src/data/season.js` [design]

```js
export const SEASON = Object.freeze({ id: 'winter-2026', startsOn: '2026-11-28', endsOn: '2026-12-30',
  christmas: Object.freeze({ y: 2026, m: 12, d: 25 }) });
export function readSeasonOverride(doc = globalThis.document)  // 'on' | 'off' | 'auto' (from <html data-season-override>)
export function seasonActive(parts, override)                  // override 'on' -> true; 'off' -> false;
                                                               // 'auto' -> startsOn <= parts <= endsOn
export function seasonPhase(parts)                             // 'before' | 'advent' | 'christmas' | 'after' | 'archive'
export function christmasCountdown(date)                       // { days, hours, minutes } to LOCAL 2026-12-25 00:00,
                                                               // minutes rounded up; null from the 25th on
export function isArchive(parts)                               // parts > endsOn (from 2026-12-31)
export function seasonNavLink(parts, override)                 // 'advent' while seasonActive; else 'holidays'
                                                               // if isArchive; else null
```

`seasonPhase`: before Dec 1 → `before`; Dec 1..24 → `advent`; Dec 25 → `christmas`; Dec 26..30 → `after`; from
2026-12-31 → `archive`. With override `on` from Dec 31 the banner shows the `after` copy.

`src/hooks/useSeason.js` exports `useSeason()`, `useSeasonActive()` (a boolean, for the snow and every other
decoration) and `useSeasonNavLink()` (`'advent' | 'holidays' | null`, for `SiteNav`), each recomputed every 30 s while
the tab is visible and on `visibilitychange`, so a tab left open across Dec 30 → 31 changes without a reload.

### 6.2 `/advent` page `src/components/AdventPage.jsx` + `advent.css` (lazy) [design]

> The hero's painted hills are replaced, while the season is on, by the bots' snow day: a reserved box with a lazy,
> live-drawn scene (Pip, Fern, Momo and Zed paint snowy pines and snow forts, throw snowballs, hang ornaments). See
> `docs/specs/advent-snow.md` (code: `AdventSnowfield.jsx`, `utils/snowfieldPlan.js`; verify:
> `scripts/advent-snow-verify.mjs`).

Router (`src/Router.jsx` [read]): `const AdventPage = lazy(() => import("./components/AdventPage"));` and, before the
final `else`, `else if (path === "/advent" || path === "/advent/" || /^\/advent\/[^/]+\/?$/.test(path))` →
`<AdventPage onNavigate={navigate} day={path.split("/")[2] || ""} />` (the component parses the day with
`parseAdventDay`; an invalid day renders the calendar with a "That door doesn't exist" note). Never
`path.startsWith("/advent")` (it would catch `/adventure`). `/advent` keeps `PageInkWorkspace` (it is not in the
`pageInk` exclusion list).

Page frame: `<div className="site-page advent-page">` with `<SiteNav current="/advent">` and `<SiteFooter>`, like the
other info pages. Title: on SPA navigation the Router's `getPageSeo` sets `/advent`'s meta from `LEGACY_PAGE_META`, but
`/advent/N` has no entry, so the day view sets `document.title` itself ("Day N: {title} | Drawesome Advent Calendar"
for a ready day, "Advent Calendar | Drawesome" otherwise, never a future day's words).

Data: one `fetch('/api/advent')` on mount (cache default). Loading: 25 wrapped doors render immediately from the local
date alone (no content needed for wrapped doors), so there is no layout shift when data arrives. Before the data
arrives, a door whose local date has come is treated as **ready** (activating it unwraps and navigates; the day view
fetches for itself). Error: a banner "The calendar couldn't load. Check your connection and try again." with a
**Try again** button; doors stay wrapped. The page recomputes local phases every 30 s and on `visibilitychange`, so a
page left open across local midnight turns the new door into "today" (and refetches per D2 if the server list is
older than the door).

Header (exact copy):
- `before`/`advent`/`christmas`/`after`: H1 "The Drawesome Advent Calendar"; sub "A new coloring page every day from
  December 1 to 25. Open today's door!"; the countdown line from 6.1 (or "Merry Christmas!" on the 25th, nothing after).
- `archive` (from local Dec 31): kicker "Holidays 2026 · Free coloring pages" (matches the Explore link that leads
  here); H1 "Advent Calendar 2026"; sub "All 25 pages are open. Color, print or download any of them."
- No footnote under the grid (the AI footnote was removed by the owner on 2026-11-29).

Grid: `<ol class="advent-doors">`, 25 `<li>`, day order 1..25. Columns: 3 below 600 px (door ≈ 104 px at 375 px with a
16 px gutter), 5 from 600 px, max width 1040 px (door ≈ 190 px at 1280 px). Gap 12 px. Day 25's paper is gold with a
larger bow.

Door states (local date via `localDoorPhase`, server data via `/api/advent`, opened set via `adventLocal`):

| State | When | Element and accessible name | Visual | Activation |
|---|---|---|---|---|
| locked | local date before Dec N | `<button aria-disabled="true">` "Day 12. Opens in 5 days." | wrapped, dimmed slightly, small "5 days" under the easel (hidden < 360 px) | live region: "Day 12 opens in 5 days. No peeking!" |
| waiting | local date reached, server `released: false` | `<button aria-disabled="true">` "Day 7. Opening soon." | wrapped, a small clock tag | live region: same words; refetch per D2 |
| ready | released, not opened on this device, not archive | `<button>` "Day 7. Ready to open!" (today: "Day 7, today. Ready to open!") | wrapped; today gets a gold ring, a "Today" ribbon and a 3 s wiggle every 6 s (none with reduced motion) | unwrap (6.3), mark opened, navigate to `/advent/7` |
| open | opened on this device, or archive | `<a href="/advent/7">` "Day 7: Fox in the Snow" (or "Day 7. The page is still being painted." for coming soon) | the thumbnail on the easel canvas (`<img loading="lazy" decoding="async" width="480" height="320" alt="">`, `sizes="(max-width: 599px) 30vw, 190px"`), the day tag stays; coming soon shows a paintbrush doodle instead | navigate |

All controls ≥ 44 × 44 px, visible `:focus-visible` ring (3 px `#1f4d3a` + 2 px white offset). Keyboard: Tab order =
day order; Enter/Space on a button, Enter on a link. One polite live region (`role="status"`) under the grid.

### 6.3 Door art `src/components/AdventDoor.jsx` + `src/data/adventWraps.js` [design]

- One inline SVG per door, `viewBox="0 0 120 132"`: easel (two front legs from (30,128) and (90,128) to (60,6), a back
  leg, a ledge at y=86), canvas rect `x=15 y=22 w=90 h=60` (3:2), wrap paper over the canvas, a vertical and a
  horizontal ribbon, a two-loop bow at the top center, a round gift tag with the day number (font-weight 800, ≥ 14 px
  rendered).
- `adventWraps.js`: 25 entries `{ paper, ink, ribbon, pattern, tilt }`, `pattern` ∈ `stripes | dots | stars | checks |
  zigzag | snowflakes | plaid | swirls`, `tilt` −3..3 degrees; colors from a winter palette (pine, cranberry, gold,
  sky, plum, cream) with the day number's contrast ≥ 4.5:1 on its tag. Day 25: gold paper, red ribbon, large bow.
- Painterly feel: one shared hidden `<svg>` in `AdventPage` defines the patterns and a single filter
  (`feTurbulence baseFrequency="0.035" numOctaves="2"` + `feDisplacementMap scale="2.5"`) applied to the paper and the
  bow group only, plus slightly irregular hand-drawn ribbon paths. The thumbnail on open doors is never filtered.
- Unwrap: CSS keyframes, 700 ms total: bow lifts and fades (0-200 ms), ribbons slide out (100-350 ms), the paper splits
  into left and right halves that rotate ±12° and fall away (250-700 ms). Navigation happens on `animationend` (with a
  900 ms timeout fallback). `prefers-reduced-motion: reduce`: a 150 ms opacity fade, then navigate.

### 6.4 Day view (same component, `day` set) [design]

- **Unreleased** (local or server): a large wrapped door, H1 "Day 12", text "Day 12 opens in 5 days. No peeking!" (or
  "Opening soon." in the waiting state), links "Back to the calendar".
- Arriving from a door (unwrap or link), focus moves to the day view's H1 (`tabIndex={-1}`), so keyboard and screen
  reader users land on the new content rather than at the top of the nav.
- **Coming soon** (released, no page): H1 the title, the idea, a wrapped door with a paintbrush tag, "This page is still
  being painted. Check back soon!"
- **Ready**: H1 title; style chip (`styleLabel`); the idea as a paragraph; the picture on a white "canvas" card:
  `<img src={images.view} srcset="{view} 960w, {page} 1536w" sizes="(max-width: 760px) calc(100vw - 32px), 720px"
  width={width} height={height} alt="Coloring page: {title}" decoding="async">` (eager: it is the page's main
  content); actions; the D19 line when `ai`; prev/next day links (only to doors that are open by the local date);
  "Back to the calendar".
- Phone: stacked, actions full width. ≥ 900 px: picture left (720 px), panel right.
- Actions:
  - **Color it** (primary) toggles an inline panel (`aria-expanded`, `aria-controls`) with three choices:
    - "On my own" / "A private canvas on this device. No sign-up." → `onNavigate('/draw?advent=7')`.
    - "With friends" / "A private room. Invite friends with its code." → signed in, or accounts not configured:
      `onNavigate('/join/' + createInviteCode() + '?color=1', { adventDay: 7 })` (the same flow as My Coloring Book
      [read `src/components/ColoringBookPage.jsx:17`]). Configured and signed out: the choice is a link "Sign in to make a
      private room" → `/signup?mode=login&return=/advent/7`.
    - "In a public room" / "A grown-up hosts a new public room. Anyone can join." → `POST /api/rooms`
      `{ audience: 'kid_safe', title: 'Advent day 7', listed: true }` with the Bearer token if signed in, then
      `onNavigate('/join/' + code + '?color=1', { adventDay: 7 })`. `401` → the same sign-in link; `429` → "Too many new
      rooms just now. Try again in a minute." (Server behaviour unchanged [read `server.js:12646-12731`].)
  - **Print**: the print sheet is mounted whenever a **ready** day view is shown: a `<div class="advent-print-sheet">`
    rendered with `createPortal(..., document.body)` (a direct child of `<body>`, outside every positioned or tall
    ancestor), holding `<img>` and the footer "drawesome.art · Advent calendar 2026 · Day 7: {title}". Its `img` starts
    with `images.view` (already loaded for the main picture, so Ctrl/Cmd+P prints at once). The **Print** button swaps
    the sheet's `src` to `images.page`, awaits `img.decode()` (5 s timeout; on timeout it prints the view image), then
    calls `window.print()`.
  - While the ready day view is mounted, an effect adds `advent-print-ready` to `<html>` and appends one
    `<style id="advent-print-page">@page { size: landscape; margin: 10mm; }</style>` to `<head>`; its cleanup removes
    both. So after leaving the day view, printing any other page of the SPA (the studio included) is exactly as today,
    even though `advent.css` stays loaded.
  - **Download PNG**: `<a href={images.download} download={'drawesome-advent-2026-day-' + pad2(day) + '.png'}>`.
- Print stylesheet (in `advent.css`). `display: none` on everything else, not `visibility: hidden`: hidden elements
  keep their layout height, so a long day page would print as one sheet plus blank pages, and `position: absolute`
  would be measured from whichever ancestor is positioned.

```css
.advent-print-sheet { display: none; }
@media print {
  html.advent-print-ready body > *:not(.advent-print-sheet) { display: none !important; }
  html.advent-print-ready body { background: #fff !important; margin: 0 !important; }
  html.advent-print-ready .advent-print-sheet { display: block !important; margin: 0; text-align: center; break-inside: avoid; }
  .advent-print-sheet img { display: block; margin: 0 auto; width: 100%; max-width: 255mm; max-height: 170mm; object-fit: contain; }
  .advent-print-sheet p { font: 8pt/1.2 system-ui, sans-serif; color: #555; margin: 3mm 0 0; }
}
```

### 6.4.1 Studio changes (`src/App.jsx`, `src/components/LiveRoomCanvas.jsx`, `src/Router.jsx`) [design]

- `src/utils/sheetAssets.js`: `export function adventSheetUrl(day) { return '/api/advent/days/' + day + '/sheet.png'; }`.
- `loadSheetImage` (`src/App.jsx:9441-9445` [read]): before the `lib:` branch,
  `const adventDay = adventSheetDay(id); if (adventDay) { applySrc(adventSheetUrl(adventDay)); return; }`.
  Same branch in `LiveRoomCanvas.jsx:323` [read].
- `/draw?advent=7` (`src/Router.jsx:119-135` [read]): `initialSheet={posterSheetId(params.get("sheet")) || (parseAdventDay(params.get("advent") || "") ? adventSheetId(parseAdventDay(params.get("advent"))) : "")}`.
  The initial-sheet effect (`src/App.jsx:12134-12141` [read]) accepts an `advent:` id as is (`ADVENT_SHEET_RE`) and
  keeps the `lib:` prefixing for library ids.
- Private/public room entry: `initialAdventDay` prop from `window.history.state?.adventDay` (validated with
  `parseAdventDay(String(...))`) in the `/join` branch (`src/Router.jsx:139-143` [read]). In the `connected` handler
  (`src/App.jsx:10218-10221` [read]) the `colorEntryRef` condition also accepts
  `requestedAdvent.current && data.audience === 'kid_safe' && !data.hasSheet && !data.locked && (data.isHost || !isCloudConfigured)`
  (the public room this person just made). The `!isCloudConfigured` arm is required by the golden rule: on a server
  without accounts `POST /api/rooms` makes an **ownerless** public room, and `isHost()` is false for everyone there
  (guest hosts exist only in non-public rooms [read `server.js:4258-4265`, `5910-5915`]); `set_sheet` in an ownerless
  room is open to any member [read `server.js:6457`], so the sheet still applies. If the server refuses anyway, the
  10 s fallback below opens the modal. In the "choose" effect (`src/App.jsx:13667-13678` [read]): if `requestedAdvent.current` and
  `!historyCount` → `mpRef.current?.sendSheet(adventSheetId(day))` and clear the history state (as for book outlines);
  otherwise open the sheet modal as today. If the sheet has not arrived after 10 s: toast "This page couldn't be opened.
  Choose a page to try again." and open the modal (mirrors `awaitingBookSheet` [read `src/App.jsx:13680-13689`]).
- No change to the studio's other paths. A room showing an `advent:` sheet behaves like a library sheet (one sheet per
  room, wipe-on-change through the existing flow).

### 6.5 Snow `src/components/SeasonSnow.jsx` (lazy) + loader in `src/Router.jsx` [design]

- Router renders `<SeasonEffects path={path} />` as a sibling after `RouteErrorBoundary` (that boundary is keyed by
  the location, so anything inside it remounts on every navigation; outside it the snow keeps falling while a visitor
  moves between snowy pages), wrapped in its own small error boundary that renders `null` on error, and outside
  `Suspense` so it never shows a fallback. `SeasonEffects` is tiny and eager: it returns `null` unless all hold: the path is in
  `SNOW_PATHS`; `seasonActive(localParts(), readSeasonOverride())`; not `prefers-reduced-motion: reduce`; not
  `navigator.connection?.saveData`. If the stored `snow` preference is `false` it renders **only the toggle** (no snow
  chunk is fetched), so a visitor who paused snow can turn it back on after a reload. Otherwise, after `load` and a
  `requestIdleCallback` (timeout 2,000 ms; `setTimeout(1500)` where missing), it does
  `import('./components/SeasonSnow')` and renders it. When the page has the poster (`.jam-poster-stage`, the homepage),
  it first waits until the stage drops `data-waiting` (its first round is planned; polled every 250 ms, at most 8 s
  after `load`) and then 1.5 s more, so the snow's fetch and start never fall between the poster's font and its first
  cursor move (`poster-verify.mjs` item 20 allows one task over 50 ms there at 1280 px and 4x CPU throttle). It listens to the reduced-motion media query and unmounts the snow
  if it flips on.
- `SNOW_PATHS`: exact `/`, `/advent`, `/about`, `/faq`, `/privacy`, `/safety`, `/parents`, `/contact`, `/news`,
  `/events`, plus the pattern `/advent/<anything>`. Never: `/draw`, `/studio*`, `/join*`, `/watch*`, `/live*`, `/admin*`,
  `/planet`, `/rooms*`, `/wall*`, `/gallery*`, `/sketchbook*`, `/play*`, `/me`, `/inbox`, `/messages`.
- Canvas: `<canvas class="season-snow" aria-hidden="true">`, `position: fixed; inset: 0; z-index: 23` (under the page-ink
  trail at 24 [read `src/components/page-ink-trail.css:4`] and the nav at 30 [read `src/site-nav.css:13`]),
  `pointer-events: none`, print `display: none`. Device pixel ratio capped at 1.5. Resize debounced 150 ms.
- Flakes: six sprite variants pre-drawn once into 64 × 64 offscreen canvases at start: two soft watercolor blobs
  (4-6 overlapping low-alpha circles with jitter), two six-armed crystals with tapered round-capped strokes and dot ends,
  one dotted cluster, one feathery star. Each sprite: white core `rgba(255,255,255,0.95)` with a pale blue rim
  `rgba(110,150,190,0.55)` so flakes read on the cream page background.
- Count: `clamp(round(viewport area / 18,000), 18, 70)` (375 × 667 → 18; 1280 × 800 → 57), halved when
  `navigator.hardwareConcurrency <= 2`. Size 6-20 CSS px (5-14 below 600 px wide), fall 14-42 px/s (bigger falls
  faster, parallax), sideways sway `sin` with amplitude 8-24 px and period 3-7 s, slow rotation, alpha 0.45-0.9. A flake
  leaving the bottom re-enters above the top at a random x.
- Loop: `requestAnimationFrame`, capped at 30 fps (skip frames), `dt` clamped to 50 ms. Stops on
  `visibilitychange` → hidden and restarts on visible; stops on unmount (route change). Exposes
  `canvas.dataset.frames` (frame counter, test hook only).
- Pause control: `<button class="season-snow-toggle">` fixed bottom-left
  (`left: max(14px, env(safe-area-inset-left)); bottom: max(14px, env(safe-area-inset-bottom))`, z-index 35, 44 × 44;
  the page-ink tray sits bottom-right at the same z-index [read `src/components/page-ink-workspace.css:24-27`], so they
  never overlap), accessible name "Pause snow" / "Let it snow" with a snowflake icon. The name changes with the state,
  so there is no `aria-pressed` (both together would read as "Pause snow, pressed"). Turning it off stores
  `snow: false` and stops the loop (the button stays to turn it back on). Rendered by `SeasonEffects` when snow has
  started or is paused by the stored preference; never when snow cannot run (off season, reduced motion, Save-Data,
  non-snow path). Print: `display: none`.
- Budget: the lazy chunk ≤ 4 KB gzip; per frame ≤ 1 ms at 70 flakes on a mid laptop; no long task ≥ 50 ms attributable
  to it.

### 6.6 Navigation, SEO, events [design]

- `SiteNav.jsx` "Explore" group (`src/components/SiteNav.jsx:34-42` [read]), from `useSeasonNavLink()`:
  - `'advent'` (while `seasonActive`): `{ href: "/advent", label: "Advent calendar" }` first.
  - `'holidays'` (not active and local date ≥ Dec 31): `{ href: "/advent", label: "Holidays 2026" }` right after
    "Inktober" (the other past event). It stays until someone removes it from the code.
  - `null` (before the season, or forced off before Dec 31): the nav is exactly today's.
  Both the desktop dropdown and the phone/tablet sheet render the same `GROUPS`, so the link is in both. (Release
  merge 2026-11-29, for the homepage entry budget of 8.4 item 14: both links sit in `GROUPS` with a `season` key and
  the render keeps a link only when its `season` equals `useSeasonNavLink()`; `useSeasonActive()` is
  `useSeasonNavLink() === 'advent'`, one clock for both; same output.)
  Override choice (kept simple): `on` forces the season, so "Advent calendar" and no "Holidays 2026"; `off` forces
  normal, and "Holidays 2026" shows only once the date is past Dec 30 (the same date rule as `auto`).
- `PAGE_META['/advent']` (server) and `LEGACY_PAGE_META['/advent']` (`src/data/legacyPageMeta.js`):
  title "Advent Coloring Calendar 2026: a free page every day | Drawesome", description "Open a wrapped door every day
  from December 1 to 25 for a free Christmas coloring page. Color it online on your own or with friends, print it, or
  download it. No account needed."
- `advent.seoFor('/advent/N')`: released and ready → title "Day N: {title} | Drawesome Advent Calendar", description
  "{idea} A free coloring page from the Drawesome advent calendar. Color it online, print it or download it.", url
  `/advent/N`; otherwise the `/advent` meta with url `/advent` (no day words leak).
- The events calendar lists the series (D17) with `href: '/advent'`, so `/events`, `/api/calendar` and the `.ics` feeds
  show it. `CalendarEventPage` is not used for it (series with a `path` have no `/events/<id>` page [read
  `server/eventCalendar.js:129-132`]).
- Sitemap gets `/advent` via `PAGE_META`, and keeps it after the season (the archive is public and indexable).
- No server-side rule depends on the season end: the server cannot know a visitor's local date, so it only writes the
  admin override onto `<html data-season-override>`; `PAGE_META`/`seoFor`, the sitemap, `X-Robots-Tag` and the release
  guard (UTC+14) are the same before and after Dec 31. `/api/advent` reports `season.endsOn` from `SEASON`
  (`2026-12-30`). The events entry (D17) is Dec 1 to 25 and is unaffected. The archive's tab title changes in the
  client (`document.title` "Advent Calendar 2026 | Drawesome" once `isArchive`).

### 6.7 Admin UI [design]

- `src/components/AdminSeason.jsx`: a card on the overview, right after `<AdminPaintBots>` (`src/components/LiveAdmin.jsx:716`
  [read]), titled "Seasonal homepage": three radio buttons **Auto** ("Show the advent banner and snow from November 28
  through December 30, by each visitor's own date. From December 31 only the Explore menu's "Holidays 2026" link
  stays."), **On** ("Always show them"), **Off** ("Never show them. The /advent page stays open (and from December 31
  the "Holidays 2026" link)."), and the current effective state for the admin's own clock. Saves with
  `PUT /api/admin/advent/season`.
- `src/components/AdminAdvent.jsx`: a new tab **Advent** in `LiveAdmin` (`page === "advent"`, next to "AI coloring"
  [read `src/components/LiveAdmin.jsx:500-519`]):
  - Generation line: "AI pages: on/off (ADVENT_AI_ENABLED)", model, second reviewer (warning if off: "Pages wait for
    your approval"), a budget meter "Spent $0.41 of $15.00 (about 220 more pages)".
  - Buttons: "Make the next 3 days now" (`generate-ahead`), "Make all remaining days" (`generate-remaining`, confirm
    dialog with the estimated cost).
  - 25 rows (phone: cards): day, date, release time in the admin's local time, style, title, status chip, the published
    preview (blob URL), candidates as small previews with **Approve** / **Reject**, **Generate new**, **Upload
    replacement** (file input, PNG/JPEG/WebP, optional title and idea), **Hide**/**Unhide**, last error in words
    ("The picture was not clean line art", "A safety reviewer said no", "The image service did not answer").
  - Polls `GET /api/admin/advent` every 10 s while anything is queued or running, else every 60 s.

---

## 7. Date, season and access-control logic

### 7.1 Two clocks, one rule each

| Question | Decided by | Rule |
|---|---|---|
| May the server send day N's title, idea, style or any image? | server clock | `now >= Date.UTC(2026, 11, N) - 14 h` |
| Does the visitor see door N as openable? | visitor's local date | local date ≥ 2026-12-N **and** the server says released |
| Is the banner/snow/"Advent calendar" link shown? | visitor's local date + override | 6.1.1 `seasonActive` (Nov 28 to Dec 30) |
| Is `/advent` in archive mode (all open, no unwrapping)? | visitor's local date | ≥ 2026-12-31 (`isArchive`) |
| Does Explore show "Holidays 2026"? | visitor's local date + override | `seasonNavLink` → `'holidays'`: not active and ≥ 2026-12-31 |
| Does the generation tick run for day N? | server clock | `releaseAtMs(N) <= now + 48 h` (5.4) |

Worked examples (all must be unit tests):

| Instant (UTC) | Visitor time zone | Local date | Door 1 | Server day 1 |
|---|---|---|---|---|
| 2026-11-30T09:59:59Z | Pacific/Kiritimati (+14) | Nov 30 23:59 | locked | not released |
| 2026-11-30T10:00:00Z | Pacific/Kiritimati (+14) | Dec 1 00:00 | ready (today) | released |
| 2026-11-30T10:00:00Z | Europe/London (+0) | Nov 30 10:00 | locked | released (no effect: locked by local date) |
| 2026-12-01T05:00:00Z | America/New_York (−5) | Dec 1 00:00 | ready | released |
| 2026-12-01T11:00:00Z | Pacific/Pago_Pago (−11) | Dec 1 00:00 | ready | released |
| 2026-11-30T09:00:00Z | device clock set 1 day ahead | Dec 1 (wrong) | waiting | not released |

Season examples: local 2026-11-27 23:59 → inactive (auto); 2026-11-28 00:00 → active; 2026-12-30 23:59:59 → active
(phase `after`, link "Advent calendar"); 2026-12-31 00:00 → inactive, archive, link "Holidays 2026" (tested at the
real local midnight in Pacific/Kiritimati UTC+14, Pacific/Auckland, Asia/Tokyo, Europe/London, America/New_York,
America/Los_Angeles and Pacific/Pago_Pago UTC-11; Kiritimati's midnight is 2026-12-30T10:00Z, Pago Pago's
2026-12-31T11:00Z); override `off` on Dec 3 → inactive, no link; `off` on Dec 31 → "Holidays 2026"; override `on`
on 2027-01-05 → active, "Advent calendar" (phase `archive` uses the `after` banner copy). Countdown at local 2026-12-24 23:59:30 → 0 days
0 hrs 1 min; at 2026-12-25 00:00 → `null` ("Merry Christmas!").

### 7.2 December 31 revert

(Was January 1 until the owner moved it on 2026-11-29.) Nothing is deployed or switched: from the visitor's local
2026-12-31 00:00 the banner component returns `null`, the snow loader returns `null` before importing anything, the
nav swaps "Advent calendar" for "Holidays 2026" (after Inktober under Explore), `/advent` turns into the archive, and
the homepage makes no `/api/advent` request (it never does). Every later seasonal decoration must hang off
`useSeasonActive` (or `seasonActive`) so it goes at the same instant. A tab left open across the midnight changes
within 30 s, without a reload. The server keeps answering `/api/advent` (archive). The admin override `on` can extend
the season by hand; `off` ends it early. Tests (8.2 U2, 8.4 items 3, 15 F1 and 18) prove the Dec 31 homepage has no
advent markup, no snow canvas, no "Advent calendar" link, one "Holidays 2026" link and no advent request.

### 7.3 Access control summary

- Public: read-only, released content only, rate-limited, no identity.
- Studio: `advent:` sheet ids pass the same host rules as any sheet plus `sheetUsable` (D12).
- Admin: every write behind `adminGuard` (admin login + 2FA [read `server.js:9961`]); uploads size-capped and checked.
- CLI: runs only on the host/container (shell access is the authority); writes only to the inbox.

---

## 8. Safety, privacy, and the test plan

### 8.1 Safety and privacy design

- **No user input reaches a model.** Every scene is owner-authored (Appendix A). Nothing a visitor types, draws or is
  goes to OpenRouter. Requests carry `provider.data_collection: 'deny'` like every coloring request [read
  `server/openRouter.js:96`].
- **Every generated picture passes the existing pipeline**: local word check, prompt review (ALLOW/BLOCK/BRAND),
  line-art check, Gemini image review, second image review (Claude Haiku by default). Auto-publish needs all of them
  (D5); with the second reviewer off, every candidate waits for an admin. The advent's reviewer note (D22) only says
  that Santa and friends are folklore; it lifts no safety rule and no other brand, and users' pages never carry it.
- **Admin review window.** Pages can be generated days ahead and are visible to the admin before release (D6).
- **Takedown**: Hide, effective on the next request; cached images expire within 5 minutes (D13).
- **No personal data, no accounts.** The advent store holds no identity. Rate limiting uses the existing in-memory
  `rateOk` keyed by IP, nothing persisted. Account deletion: one localStorage key added to the wipe list (D15); no
  server rows to cascade.
- **Anonymous-first.** Every visitor feature works signed out and with PocketBase unset: banner, snow, calendar, day
  view, print, download, "On my own", and "With friends"/"In a public room" on an unconfigured server. Only the room
  options on a configured server ask for sign-in, exactly as the studio does today.
- **Kid-appropriate copy.** No scary words, no pressure ("Check back soon!", "No peeking!"), no purchase prompts on
  `/advent` (no ads, no Jam Pass upsell on these pages).
- **No real-artist names** anywhere (D18). The style words are generic descriptions.
- **Public rooms** keep every existing protection (owner-hosted where accounts exist, filtered chat, AI chat check).
- **Copyright**: all pictures are generated for Drawesome from original descriptions or uploaded by the owner; no
  library sheets with third-party characters are used as fallbacks.

### 8.2 Unit tests (`node --test <file>`, no server) [design]

- **U1 `test/advent-dates.test.mjs`**: `releaseAtMs` for days 1 and 25; `isReleased` at release −1 ms / +0 ms;
  `parseAdventDay` accepts `1..25`, rejects `0, 26, 07, 7.0, x, '', ' 7'`; every row of the 7.1 tables via
  `localDoorPhase(day, parts)`; `daysUntil` across the November/December boundary; one child process each with
  `TZ=Pacific/Kiritimati`, `TZ=America/New_York`, `TZ=Pacific/Pago_Pago` asserting `localParts(new Date(fixed))`.
- **U2 `test/season.test.mjs`**: the 7.1 season examples; override `on`/`off`/garbage (`readSeasonOverride` on a fake
  document returns `'auto'` for anything but `on`/`off`); `christmasCountdown` at Dec 24 23:59:30, Dec 1 00:00 (24 days
  0 hrs 0 min), Dec 25 → null; `seasonPhase` for every phase; Dec 31 and Jan 1 → inactive and archive;
  `seasonNavLink` by date and with each override; the Dec 30 23:59:59 / Dec 31 00:00 boundary through `localParts` in
  child processes with `TZ` set to seven zones from UTC+14 to UTC-11.
- **U3 `test/advent-content.test.mjs`**: the 4.2 rules on `server/advent2026.json`; `adventRequest` for each style
  returns `detail`, the right art direction (`people: 'natural'` for storybook only) and `ADVENT_REVIEW_NOTE`; Santa on
  days 22 (storybook) and 24 (cute) and day 14's reworded scene; the note's wording (folklore, "not by a user", every
  other rule still applies, no verdict demand); a document whose landscape days drop to 3 is refused; the artist-name scan over the data file, `server/adventPrompts.js` and
  every new client file (names: Bob Ross, Ross, Charley Harper, Harper, Thomas Kinkade, Kinkade, Norman Rockwell,
  Rockwell, Mary Blair, Eyvind Earle, Disney, Pixar, Ghibli, Miyazaki, Seuss); no file under `src/` mentions
  `advent2026`.
- **U4 `test/advent-store.test.mjs`**: atomic persist (a failed rename leaves the old file and memory); boot with a
  leftover reservation settles it as spent; boot turns `generating` into `failed: interrupted`; budget refusal at the
  boundary; candidate cap 8 (oldest unpublished pruned, published kept); publish writes four files with the right
  sizes (`thumb` 480 wide, `view` 960, white background) and deletes the previous revision; hide; inbox import accepts a
  valid pair, rejects bad names (`day-26`, `day-7`, `../`, `.json` without png), bad keys, mismatched day, oversized or
  non-PNG files, a symlink, and drops stale invalid pairs after an hour (fake clock); a `passed` meta with an empty
  `secondReviewModel` imports as `needs_review`; a spend record adds to the ledger and nothing else; re-running an
  import after a simulated crash between persist and delete counts the cost once.
- **U5 `test/ai-coloring-provider.test.mjs` (added cases)**: `buildImagePrompt(recipe)` equals today's exact strings for
  `simple` and `detailed`; with `artDirection` the first and fourth sentences are replaced and both safety sentences
  stay; a malformed `artDirection` throws before any fetch; a full scripted run with `artDirection` sends the new prompt
  and still calls both image reviewers. D22: the full Jam Pass request set (four bodies) is pinned byte for byte and
  `server.js`'s caller passes no `artDirection`, `reviewNote` or `people`; a `reviewNote` is appended to all three review
  system messages and changes nothing else; BRAND / BLOCK still refuse with a note; a malformed note or `people` throws
  before any call; `people: 'natural'` swaps only the people sentence.
- **U6 `test/site-settings.test.mjs`** (the file exists; add cases and update the shape assertions listed in 4.5):
  `seasonOverride` default `auto`; a stored `"maybe"` loads as `auto`; `set({ seasonOverride: 'yes' })` throws and
  changes nothing; `onChange` gets `['seasonOverride']`; unknown keys still preserved.
- **U7 `test/advent-service.test.mjs`**: `createAdvent` with a fake `generate` and a fake clock: tick at
  2026-11-30T09:59:59Z targets days 1-2, at 2026-11-30T10:00:00Z days 1-3, at 2026-11-29T12:00Z (deploy day) days 1-2,
  at 2026-12-24T10:00Z only day 25, after 2026-12-25 nothing; generation off →
  no calls; `autoAttempts` cap and 1-hour backoff; budget stops the queue; auto-publish only with a second reviewer;
  second candidate for a published day → `review`; a local prompt block costs nothing; `unusable_page` and
  `content_blocked` recorded in `lastError`; `sheetUsable` before/after release, hidden, unpublished; with generation
  off the tick still imports a valid inbox pair and publishes it; every attempt passes `reviewNote` (D22).

### 8.3 Integration tests (`test/advent.integration.mjs`, real `server.js`) [design]

Each server via `startServer` from `test/harness/botsServer.mjs` [read] (OS port, scratch `DATA_DIR`, `PB_URL=""`, paid
services off) plus `ADVENT_CLOCK_FILE`. Generation cases add `nodeArgs: ['--import', 'test/fixtures/openrouter-redirect.mjs']`
[read] and a local mock OpenRouter (http on 127.0.0.1, OS port) that answers reviews `ALLOW` and images with a synthetic
line-art PNG (sharp-rendered circles, like `test/ai-coloring-provider.test.mjs` [read]), with `usage.cost`.

1. No flags, clock 2026-11-29T12:00Z: `/api/advent` 200, 25 days, none released, no `title` key anywhere; every image
   route 404 with `Cache-Control: no-store`; `/api/advent/days/1` → 403 `not_yet`.
2. UTC+14 guard: 2026-11-30T09:59:59Z → day 1 unreleased everywhere; set the clock to 10:00:00Z → day 1 released,
   `status: coming_soon` (no page, generation off).
3. `ADVENT_PLACEHOLDERS=on`: released days serve all four images (correct types, `ETag`, `max-age=300`); day 2 still 404.
4. Generation (`ADVENT_AI_ENABLED=true`, `OPENROUTER_API_KEY=test-key`, `ADVENT_TICK_MS=200`, mock): at
   2026-11-30T10:00Z days 1-3 become `published`; the mock saw prompt reviews, image calls and two image reviewers per
   day, and the image prompt contains the style lead; ledger spent equals the mock's costs; day 1 images served; day 2
   images still 404 (published but unreleased).
5. Budget: `ADVENT_BUDGET_USD=0.07` → exactly one attempt, then `budget_exhausted` in the admin document; no further
   mock calls.
6. Admin: generate → 202, approve, reject, replace with a valid outline PNG (published, `source: upload`) and with a
   photo-like PNG (422 `unusable_page`); hide → public 404 and `coming_soon`; season PUT `off` → `GET /` (when `dist/`
   exists) has `data-season-override="off"` on `<html>`; `auto` → attribute absent; bad override → 400; every admin
   route without the key → 401/403.
7. WebSocket (`SimClient`): in a fresh room, `set_sheet` `advent:2` before release → no `sheet` broadcast; after release
   with a published page → broadcast `advent:2`; `advent:26`, `advent:07`, `advent:x` refused; a hidden day refused;
   `wipe_request` with an unreleased advent sheet → `wipe_req_denied`.
8. Clock 2026-12-26T00:00Z → `allReleased: true`; 2026-12-30T10:00Z (Dec 31 in UTC+14) and 2027-01-02 → the same,
   `season.endsOn` `2026-12-30`, all 25 ready days served.
9. Bad inputs: `/api/advent/days/0`, `/26`, `/07`, `/x`, `/7/../7/page.png`, `/7/foo.png` → 404; 250 rapid requests →
   429 with `no-store`.
10. Events: `/api/calendar?from=2026-12-01&to=2026-12-31` lists `advent-calendar` with `href: '/advent'`, start
    2026-12-01, end 2026-12-25; the `.ics` feed contains it.
11. CLI: `node scripts/advent-generate.mjs --data-dir <scratch>` (dry) exits 0, prints 25 prompts, makes no request (the
    mock sees nothing); `--live` (run as `node --import test/fixtures/openrouter-redirect.mjs scripts/advent-generate.mjs`
    with `OPENROUTER_TEST_ORIGIN`) writes inbox pairs; a running server with generation **off** imports them on the next
    tick (no admin GET) and publishes per D5; a mock that answers one image review `BLOCK` makes the CLI write a spend
    record and the ledger grows by that attempt's cost; `--hold` candidates stay in `review`; a missing key → exit 1.
12. SEO (with `dist/`): `GET /advent/5` before release → generic title, no day words in the HTML; after release → the
    day title; `GET /advent` title from `PAGE_META`; `/sitemap.xml` contains `/advent`.
13. Site settings: flipping the season does **not** produce a bots announcement in a featured room with a client
    connected (regression for 4.5).

### 8.4 Browser verify `scripts/advent-ui-verify.mjs` [design]

`npm run build && TMPDIR=/tmp/claude-1000/advent-tmp node scripts/advent-ui-verify.mjs`. Isolated `server.js` (OS port,
scratch `DATA_DIR`, `ADVENT_PLACEHOLDERS=on`, `ADVENT_CLOCK_FILE`), Playwright Chromium, contexts at **375 × 667**,
**768 × 1024** and **1280 × 800**, `timezoneId` per item, `page.clock.install({ time })` matching the server clock.
Screenshots to `scratchpad/pw/advent/<role>/shots/`. PASS/FAIL per item.

1. Homepage Dec 3 (America/New_York): banner visible above the masthead (on phones: the sticker inside the masthead's
   corner, and the poster's stage and button exactly where they are on Jan 2), countdown text matches the computed value,
   link goes to `/advent`; snow canvas appears within 4 s, `pointer-events: none`, `aria-hidden`; layout-shift sum
   (`PerformanceObserver` type `layout-shift`, buffered) ≤ 0.02 and not larger than the Jan 2 baseline + 0.01; three
   viewports screenshotted.
2. Homepage Dec 25: "Merry Christmas!"; Dec 28: "All 25 advent pages are open".
3. Homepage 2026-12-31 00:00 and 2027-01-01 00:00 local: no `.season-banner`, no `.season-snow`, no nav "Advent
   calendar" link, exactly one Explore link to `/advent` named "Holidays 2026", the first child of `<main>` is the
   curated masthead, and no request to `/api/advent` or the snow chunk was made.
4. Admin override `off` (via the admin API) → Dec 3 homepage has no banner, no snow and no seasonal Explore link; Dec 31
   has "Holidays 2026"; `on` on 2027-01-05 → banner and "Advent calendar", no "Holidays 2026".
5. Reduced motion (`reducedMotion: 'reduce'`): no snow canvas, no snow toggle; opening a door uses the fade (computed
   `animation-duration` ≤ 0.2 s) and still navigates.
6. Snow pause: the toggle stops `canvas.dataset.frames`; reload keeps it off (localStorage) **and the toggle is still
   there** and turns snow back on; visibility hidden (override `document.visibilityState` + dispatch
   `visibilitychange`) stops the counter; visible restarts it.
7. `/advent` Dec 7 (Pacific/Kiritimati and America/Los_Angeles): 25 doors in an `<ol>`; door 7 named "Day 7, today.
   Ready to open!"; door 12 named "Day 12. Opens in 5 days." and pressing it fills the live region; Tab reaches door 1
   first and keeps day order; Enter on door 7 navigates to `/advent/7` after the animation; back on `/advent` door 7 is
   a link with a thumbnail; grid columns 3 / 5 / 5 at the three widths; no horizontal scroll at 375.
8. Day view `/advent/7`: title, idea, chip, image with width/height attributes, Color it panel with three choices,
   Print, Download (href and `download` attribute), the AI line.
9. Print: stub `window.print` (count calls) before pressing **Print**, then check the stub ran once after the sheet image
   decoded; `emulateMedia({ media: 'print' })` → only `.advent-print-sheet` visible (nav, snow, ink tray hidden);
   `page.pdf({ format: 'A4', landscape: true })` and `{ format: 'Letter', landscape: true }` each produce exactly one page
   (count `/Type /Page` objects) and the image box fits inside the page box. Scope check: navigate (SPA) from the day
   view to `/about`, emulate print again: `<html>` has no `advent-print-ready`, `#advent-print-page` is gone, and the
   About content is visible.
10. Color it → On my own → `/draw?advent=7`: the studio loads `/api/advent/days/7/sheet.png` (200) and no snow canvas
    exists on the studio route.
11. Color it → With friends (unconfigured server): lands in `/join/<code>?color=1`, the room's sheet becomes `advent:7`.
    Color it → In a public room (unconfigured server, signed out): `POST /api/rooms` 200, lands in the new public room,
    and its sheet becomes `advent:7` (the ownerless-room case in 6.4.1).
12. Peeking: `/advent/20` on Dec 3 shows "Day 20 opens in 17 days. No peeking!" and the page made no request for any
    day-20 image.
13. Accessibility smoke: every door control has an accessible name; no two controls share an id; focus ring visible
    (screenshot); the banner is one link with a meaningful name; text contrast of banner and door tags ≥ 4.5:1
    (computed colors).
14. Performance: on the homepage, the gzip size of the entry JS + CSS grows by ≤ 5 KB against a baseline `dist/` built
    from `19d3f00` in a scratch worktree and passed as `--baseline-dist <dir>` (without that flag the script prints the
    sizes as INFO, never PASS); the snow chunk ≤ 4 KB gzip and is requested only after `load`; no long task ≥ 50 ms
    after `load` attributable to the snow (Long Tasks observer, 10 s window).
15. F1: a homepage left open (Playwright fake clock running) from Dec 30 23:59:20 New York across midnight: before, the
    banner, snow, its button and "Advent calendar"; after, none of them and "Holidays 2026" (also in the opened sheet),
    with no reload.
- Script section 17 (section 15 holds F1 above with the other focus-round-1 checks, section 16 the phone fold checks). Poster start-up (1280 × 800 and
    375 × 667, Dec 3): the snow chunk is requested after the poster's first cursor move
    and ≥ 1.4 s after its stage dropped `data-waiting`; no `animationstart` inside the banner before that move. At
    320 × 568, 320 × 640 and 340 × 640, on Nov 29, Dec 3, Dec 25 and Dec 28, every visible word and the pill of the
    unrotated sticker end inside its border.
18. After the season (script section 18): the Explore menu at 375 px (sheet) and 1280 px (dropdown) on Dec 31 shows "Holidays 2026" right
    after Inktober and no "Advent calendar"; on Dec 15 "Advent calendar" first and no "Holidays 2026" (screenshots
    `explore-dec31-*`, `explore-dec15-*`). Clicking "Holidays 2026" on Dec 31 just after local midnight in Kiritimati
    and Pago Pago (375 px) and in New York (1280 px) opens `/advent` as the archive: H1 "Advent Calendar 2026", 25 door
    links, no countdown, no snow and no snow chunk; day 25 then prints and offers Color it.

### 8.5 Existing suites to re-run

`npm run lint`, `npm run build`, `node --check server.js`, and by name: `test/event-calendar-rules.test.mjs`,
`test/event-calendar-store.test.mjs`, `test/events.integration.mjs`, `test/ai-coloring-provider.test.mjs`,
`test/coloring-prompt-rules.test.mjs`, `test/account-wipe-lists.test.mjs`, `test/site-settings.test.mjs`,
`test/room-bots.integration.mjs` and `test/messy-bots.integration.mjs` (site settings), `test/discovery-seo.test.mjs`,
`test/curator-content.test.mjs`, and `scripts/events-ui-verify.mjs` items that render `/events` in December.

Assertions the new seed series changes, found by reading the tests (update each to the new true value with a comment
naming the advent; do not loosen them):
- `test/event-calendar-rules.test.mjs:198-200`: `SEED_SERIES.length` 48 → 49, unique ids 48 → 49, published 43 → 44.
- `test/event-calendar-rules.test.mjs:134-135`: published occurrences 2026-12-01..2027-12-31, 48 → 49.
- `test/events.integration.mjs:71`: with the clock at 2026-12-01 the first occurrence is no longer
  `hanukkah:2026-12-05`; the advent occurrence that starts that day sorts first (check the actual order, then pin it).
- `test/event-calendar-store.test.mjs:331`: `sitemapPaths()` stays 43 (link-out series have no `/events/<id>` page
  [read `server/eventCalendar.js:251-253`]); only its comment ("the one link-out, inktober, is a draft") needs updating.
- `test/site-settings.test.mjs` and `test/room-bots.integration.mjs:807`: see 4.5.

---

## 9. Env and config

| Variable | Default | Meaning |
|---|---|---|
| `ADVENT_AI_ENABLED` | unset (off) | `true` lets the server generate pages (also needs `OPENROUTER_API_KEY`). |
| `OPENROUTER_API_KEY` | existing | The shared key (not the chat-check key). |
| `ADVENT_MODEL` | `AI_COLORING_MODEL` or `x-ai/grok-imagine-image-2.0` | Image model for advent pages. Must have a row in `IMAGE_MODEL_PROFILES` (else the high fallback reservation applies). |
| `AI_COLORING_SECOND_REVIEW_MODEL` | `anthropic/claude-haiku-5.5` | Reused; empty turns the second review off, and then every advent candidate needs Approve (D5). |
| `ADVENT_BUDGET_USD` | `15` | Spend cap for the whole event (decimal dollars; invalid → 15; `0` → no generation). |
| `ADVENT_AUTO_PUBLISH` | on | `off` makes every candidate wait for Approve. |
| `ADVENT_PLACEHOLDERS` | off | `on` publishes placeholder pages for released days without one (tests, staging). Never set in production. |
| `ADVENT_CLOCK_FILE` | unset | Test only, honored under `NODE_ENV=test`. |
| `ADVENT_TICK_MS` | 900000 | Test only, honored under `NODE_ENV=test`. |

The season override is not an env var: `/admin` → Seasonal homepage (`seasonOverride` in `.site-settings.json`).

---

## 10. Performance and failure modes

| Concern | Budget / behaviour |
|---|---|
| Homepage first load | +≤ 5 KB gzip, no new request, no layout shift (banner renders in the first paint from local data). |
| Snow | lazy chunk ≤ 4 KB gzip, starts after `load` + idle, 30 fps cap, ≤ 70 flakes, stops when hidden, off for reduced motion / Save-Data / user toggle. |
| The bots' snow day (`/advent` hero) | lazy chunk loaded after `load` + idle; 30 fps cap; stops when hidden, off screen or paused with the snow button; still scene for reduced motion / Save-Data; budgets and measurements in `docs/specs/advent-snow.md` 7 and its builder and fixer notes. |
| `/advent` | one JSON request (≤ 10 KB), thumbnails lazy 480 w WebP (≈ 20-40 KB each), doors drawn without waiting for data. |
| Day view | `view.webp` 960 w (≈ 60-120 KB) by default, the PNG only for large screens, print and download. |
| Service worker | unchanged: `/api/*` is never intercepted [read `public/sw.js:62-70`], so advent JSON and images use HTTP caching only; the new lazy chunks are ordinary `/assets/` files. |
| Provider down | the day stays `failed`/coming soon; the tick retries after 1 h, up to 3 automatic attempts; admin can retry or upload. |
| Budget spent | no more attempts; admin sees "Budget used up"; uploads still work. |
| Bad content file | logged once; released days show coming soon; admin shows `content.ok: false`. |
| Disk write fails | the admin action returns `503 persistence_failed`; memory unchanged (persist before mutate). |
| Server restarts mid-attempt | reservation settled as spent at boot; day marked `failed: interrupted`; next tick retries. |
| Clock skew on a device | door shows "Opening soon" and refetches (D2); the server never sends early content. |
| A day released without a page | visitors see "still being painted"; the tick logs one `[advent] day N is released without a page` warning per day so the owner can upload or regenerate. |

---

## 11. Work breakdown, rollout and rollback

### 11.1 Must ship (before 2026-11-30 10:00 UTC), in build order

1. `src/data/advent.js`, `src/data/season.js` + U1, U2.
2. `server/advent2026.json`, `server/adventPrompts.js` + U3.
3. Provider `artDirection` / `buildImagePrompt` / `outlineDataUrl` + U5.
4. `server/siteSettings.js` enum + server.js `onChange` filter + U6.
5. `server/adventStore.js`, `server/advent.js` + U4, U7.
6. `server.js` wiring (5.7), events seed + `LINK_PATHS`, `PAGE_META`, sitemap.
7. `scripts/advent-generate.mjs` + the `Dockerfile` COPY line (5.1).
8. Integration tests 8.3.
9. Client: `SeasonBanner` + `useSeason` (homepage), `AdventPage` + `AdventDoor` + `adventWraps` + `advent.css`,
   `adventLocal` (+ wipe list), Router routes, `SeasonEffects` + `SeasonSnow`, SiteNav link, studio hooks (6.4.1),
   `LiveRoomCanvas`, `legacyPageMeta`.
10. Admin: `AdminSeason`, `AdminAdvent`, LiveAdmin tab.
11. `scripts/advent-ui-verify.mjs` (8.4) with screenshots; re-run 8.5.
12. Docs: ARCHITECTURE (storage `DATA_DIR/advent/`, routes), ROADMAP status, RUNNING (env + "how to run the advent
    CLI" + takedown/Cloudflare purge guidance), `docs/ai-policy.md` "Advent calendar pages" section (owner-written
    descriptions only, the same reviews, AI disclosure on each page), `docs/specs/events.md` (the new link-out series
    and `LINK_PATHS`), news entry in `src/data/news.js` (optional).

**Cut line if time runs short.** The deadline needs only what puts day 1 in front of visitors safely: items 1-3, 5 (with
the release guard and the inbox import), 6, 7, the integration cases 8.3 #1-3, #7, #9 and #11, and from item 9 the
banner, `/advent`, the day view with Color it ("On my own" at minimum), Print and Download, and the studio hooks. These
may follow in later deploys during December without harm, in this order: the AdminAdvent tab (its API works with
`curl` and the `x-admin-key` header meanwhile), snow, AdminSeason (the override API exists), the SiteNav link, the
daily tick's generation (the CLI can pre-generate all 25), then 11.2. Item 4 (site settings) ships with the admin
override; before it, the season follows the date only. Never cut: the server release guard, the WS `advent:` refusal,
the content-file test against `src/` imports, and the wipe-list entry.

### 11.2 Stretch (after the deadline is safe)

- **S1** A per-day Open Graph image (`thumb` as `og:image`) on `/advent/N`.
- **S2** Print for library sheets: a lazy `/print/sheet/<id>` route (ids only from `^[a-z0-9-]{1,120}$` or
  `ADVENT_SHEET_RE`, URL built client-side, never a passed URL) rendering the same print sheet and calling
  `window.print()` after decode; a **Print** button in `ColoringSheetModal`'s preview opens it in a new tab.
- **S3** A news entry and an `/events` highlight card.

### 11.3 Rollout

1. Merge `wip/advent` into `main` after all checks; deploy with the existing recipe (owner's deploy steps). Env on
   first deploy: nothing new set, so generation is off; the banner and snow appear (season active), `/advent` shows
   wrapped doors.
2. Orchestrator, inside the app container as the `node` user (5.6):
   `docker compose exec -u node app node scripts/advent-generate.mjs --days 1-25` (dry run, check prompts and the
   estimate: 25 × $0.066 = $1.65 reserved at most per full pass with the default model).
3. Style bake-off (optional, ≈ $0.30): `--live --hold --days 1,3,5,7` with the default model, and again with
   `--model openai/gpt-image-1-mini`, both into the **live** data dir: `--hold` keeps every candidate waiting for
   Approve, and the spend lands in the same ledger as the $15 cap (a copy of the data dir would hide it). Owner picks
   in `/admin` (Approve the winners); set `ADVENT_MODEL` if changed.
4. `--live --days 1-25`: candidates land in the inbox, the server imports and auto-publishes passing ones. Owner reviews
   all 25 in `/admin` → Advent, regenerates or uploads any they dislike. Day 1 must be `published` before
   2026-11-30 10:00 UTC.
5. Set `ADVENT_AI_ENABLED=true` (restart) so the daily tick fills any day that is still missing (today + 2). Budget
   default $15 stays.
6. Watch `/admin` daily: Advent tab statuses, budget.

### 11.4 Rollback

- Banner/snow misbehave: `/admin` → Seasonal homepage → **Off** (instant, no deploy).
- A bad picture: **Hide** (instant; ≤ 5 min cache), then **Upload replacement** or **Generate new**.
- Generation misbehaves: unset `ADVENT_AI_ENABLED` and restart; published pages stay.
- Whole feature: revert the merge commit and redeploy. `DATA_DIR/advent/` and the `seasonOverride` key are inert without
  the code and can be left or deleted. The events seed series disappears with the revert.
- December 31: nothing to do (7.2). Later clean-up (2027): remove the season banner wiring or point `SEASON` at the
  next event, and decide whether "Holidays 2026" stays under Explore.
- Only the Dec 31 end (back to Jan 1): set `endsOn` to `2026-12-31` and redeploy; `isArchive` and `seasonNavLink`
  follow it.

---

## 12. Decisions to revisit / open questions for the owner

1. Model choice for painterly and intricate pages (bake-off in 11.3 step 3). Pages are at most 1536 px wide (the
   provider's `reviewRaster` cap), about 150 dpi on A4: fine for kids' pages, slightly soft for the most intricate ones.
2. ~~Whether "Advent calendar" should stay in the nav during January.~~ Settled by the owner on 2026-11-29: it leaves
   with the season on Dec 31 and "Holidays 2026" under Explore takes its place (D10, 6.6). When to retire that link
   (for example when a 2027 season starts) is open.
3. Whether to keep `/advent` crawlable after January or mark it `noindex` then.
4. A reusable `/seasonal/<id>` framework for 2027 is out of scope; this ships year-fixed.
5. Intricate pages may trip the existing line-art check: `assertLineArt` refuses a page with more than 35 % ink
   [read `server/aiColoringProvider.js:114-119`], and a dense mandala or village street can come close. A refusal costs
   the prompt review and the image (the two image reviews run after the check), so the 3-attempt cap bounds it at about
   $0.20 per day. If the bake-off shows repeated `unusable_page` on intricate days, the owner can upload replacements,
   or a later change can give intricate days a lighter "medium-fine lines" art direction. The threshold itself is a
   safety-adjacent check shared with Jam Pass pages and is not changed here.

---

## Appendix A. The 25 days (`server/advent2026.json`) [ran: every scene passes `checkColoringPrompt`, `scan` and `getColoringRecipe`; lengths within limits]

| Day | Style | Title | Idea (shown) | Scene (sent to the model) |
|---|---|---|---|---|
| 1 | cute | Snowman Says Hello | Give the snowman a scarf in your favorite colors. | A cheerful snowman with a carrot nose, a coal-button smile, a striped scarf and a tiny top hat, waving one stick arm hello, standing in soft snow with a few big snowflakes falling around him. |
| 2 | geometric | Cardinal on a Snowy Branch | Cardinals are bright red, but yours can be any color you like. | A cardinal perched on a snowy pine branch, its body, crest, wing and tail built from bold triangles, circles and arcs, with geometric pine needles and round snowflakes in the background. |
| 3 | landscape | Cabin by the Frozen Lake | Is it sunrise or sunset? You choose the sky colors. | A small log cabin with a smoking chimney beside a frozen lake, tall evergreen pines on both sides, snowy mountains layered in the distance, soft clouds, and the cabin and trees reflected in the ice. |
| 4 | cute | Penguins on Ice Skates | Dress the penguins in matching hats and mittens. | Three little penguins ice skating in a row on a frozen pond, wearing knitted hats and mittens, one wobbling with flapping wings, with snowbanks and a small pine tree at the edge of the pond. |
| 5 | intricate | Winter Mandala | Start in the middle and work your way out, nice and slow. | A round winter mandala made of snowflakes, holly leaves, berries, tiny bells and little round ornaments arranged in symmetrical rings, with lace-like patterns filling every ring. |
| 6 | cute | Hot Cocoa Party | What flavor is the cocoa? Pick colors for each mug. | Two big smiling mugs of hot cocoa topped with marshmallows that have happy faces, a candy cane leaning on one mug, curly steam rising, and a plate of round cookies beside them. |
| 7 | geometric | Fox in the Snow | Try warm oranges, or invent a brand-new winter fox color. | A fox curled up asleep in the snow, built from crisp angular facets and triangles, its bushy tail wrapped around it, with geometric snowdrifts and a few faceted birch trunks behind it. |
| 8 | landscape | Mountain Stream at Dawn | Use soft colors in the sky and bright ones for the water. | A winding mountain stream flowing through a snowy valley, tall pines along the banks, rounded rocks dusted with snow, a range of mountains in the distance and wispy clouds over a rising sun. |
| 9 | cute | Gingerbread House | Color every candy on the house a different color. | A gingerbread house with icing on the roof, gumdrops, peppermint candies and a candy cane doorway, a gingerbread friend waving at the door, and lollipop trees in the snow outside. |
| 10 | intricate | Snowflake Lace | Every snowflake is different. Color them all differently too! | A page filled with many large and small snowflakes, each with a different detailed crystal design, overlapping a background of swirling winter wind patterns and tiny stars. |
| 11 | geometric | Owl Under the Moon | Color the night sky first, then the owl. | A round owl sitting on a bare winter branch under a crescent moon, its eyes, feathers and wings made of circles, half circles and chevrons, with geometric stars and snowy twigs around it. |
| 12 | cute | Reindeer Friends | Give each reindeer its own nose color. | Two young reindeer sharing one long knitted scarf and smiling at each other in a snowy meadow, with little antlers, a jingle bell on each collar and snowflakes falling all around. |
| 13 | landscape | Lodge in the Pines | Make the windows glow with warm yellow light. | A cozy wooden lodge with glowing windows and smoke curling from the chimney, a split-rail fence half buried in snow, tall snowy pines, and a rocky mountain peak rising behind under soft clouds. |
| 14 | intricate | Snowy Village Street | Take your time: there are tiny details everywhere. | A cozy snowy village street with four narrow shops, a wreath on each door, string lights between the rooftops, two lamp posts and a decorated tree in a little square, with no people. |
| 15 | cute | Polar Bear Snow Day | Polar bears look white, but snow shadows can be blue and purple. | Two polar bear cubs playing in the snow, one rolling a big snowball and one making a snow angel, with a small igloo and a smiling sun peeking out from behind a cloud. |
| 16 | geometric | Deer in the Winter Woods | Try using just three or four colors for the whole page. | A deer standing among triangle-shaped pine trees, its body, antlers and legs built from simple geometric shapes, with a large circle moon and angular snowdrifts in the background. |
| 17 | cute | Kitten in a Gift Box | Pick a wrapping paper pattern for the box. | A fluffy kitten popping out of a gift box with a big bow on its head, ribbon curls everywhere, and a little ball of yarn and a pinecone on the floor beside the box. |
| 18 | landscape | Covered Bridge in Winter | What color is the bridge? Red, blue, or something new? | An old wooden covered bridge over a gently flowing stream, snowy birch and pine trees along the banks, rolling snowy hills behind, and soft clouds in a wide winter sky. |
| 19 | intricate | Ornament Collection | Fill each ornament with its own set of colors. | A collection of round, teardrop and star-shaped ornaments hanging from ribbons, each covered in a different detailed pattern of swirls, flowers, stripes, dots and snowflakes. |
| 20 | geometric | Chickadees at the Feeder | Chickadees wear little black caps. What will yours wear? | Three chickadees and a cardinal around a hanging bird feeder, all made of simple flat geometric shapes, with angular branches, triangle leaves and round seeds. |
| 21 | cute | Longest Night Stargazing | In the north, this is the longest night of the year. Fill the sky with stars! | A little bear and an owl sitting on a snowy hill under a big starry night sky, looking through a small telescope at a crescent moon, wrapped together in a cozy blanket. |
| 22 | storybook | Santa Checks His List | Make the lamplight warm and golden, then give every toy on the shelf its own color. | Santa Claus at a wooden desk in his cozy workshop, reading glasses on, checking a long list beside a desk lamp, a sleepy cat by his boots, shelves of wooden toys and a mug of cocoa, open outlines, no shading, no readable words. |
| 23 | intricate | Winter Wreath | Color the leaves first, then the berries and the bow. | A large detailed wreath of pine branches, holly leaves, berries, pinecones and tiny bells tied with a big ribbon bow, with fine patterns in the ribbon and a lacy snowflake border around the page. |
| 24 | cute | Santa's Sleigh Ride | Ho ho ho! Give the sleigh a magical color trail across the sky. | A jolly cartoon Santa Claus waving from his sleigh piled with presents, pulled by happy reindeer, flying over snowy rooftops with chimneys under a sky full of stars. |
| 25 | intricate | The Big Christmas Tree | Merry Christmas! This one is big, so color it all day long. | A tall Christmas tree covered in detailed ornaments, garlands, ribbons and lights with a star on top, and a pile of wrapped presents with patterned paper and bows underneath. |

Style mix [ran]: cute 9, geometric 5, landscape 4, intricate 6, storybook 1 (D22; before it, landscape 5 and no
storybook). Days 14, 22 and 24 changed on 2026-11-29 (`wip/advent-santa`): day 14 was reworded after its first wording
failed the line-art check twice (no clock tower, four shops, two lamp posts), day 22 became the storybook Santa and day
24 says "Santa Claus" and "happy reindeer" (it was "one happy reindeer"). Only those three days need new pages; the
other 22 keep the pages already generated. [ran: all three pass `checkColoringPrompt`, `scan` and
`validateAdventContent`; scenes 182, 245 and 165 characters]

## Appendix B. The events seed entry (D17) [ran: `validateSeries` → ok with `/advent` in `LINK_PATHS`]

```js
{
  id: 'advent-calendar', title: 'Advent Coloring Calendar', emoji: '🎁', kind: 'drawesome', region: 'world',
  rule: { type: 'once', start: '2026-12-01' }, days: 25, room: null, path: '/advent',
  blurb: 'Drawesome’s first advent calendar: a new coloring page behind a wrapped door every day from December 1 to 25. Color it on your own, with friends, or print it.',
  prompt: 'Open today’s door and color the page in your own colors.',
},
```

---

## Review notes (adversarial spec review, 2026-11-29)

Reviewed against `19d3f00`: every claim below was checked by reading the cited code. The 25 scenes in Appendix A were
re-checked with the spec writer's script (`scratchpad/pw/advent/spec/check.mjs`): all pass `checkColoringPrompt`, `scan`
and `getColoringRecipe`, and the table matches `days.json` exactly. What changed, and why:

1. **The CLI was not in the container** (blocker for rollout). The runtime stage of the `Dockerfile` copies only
   `server.js`, `server/`, `src/data`, `src/utils` and `dist/`, so `docker compose exec app node scripts/advent-generate.mjs`
   would fail. Added the `COPY` line (5.1, 11.1 item 7) and limited the CLI's imports to those folders.
2. **The CLI would have run as root.** The server drops to `node` through `su-exec`; `docker compose exec` defaults to
   root, and root-owned 0600 inbox files could not be read or renamed by the server. Commands now use `exec -u node`
   (5.6, 11.3).
3. **Failed CLI attempts were never counted against the $15 cap.** Only passing candidates reached the inbox, but
   refused attempts also spend (prompt review + image). Added spend records (4.4, 4.6, 5.6) and tests (U4, 8.3 #11).
4. **Inbox import could double-count** after a crash between counting and deleting. Import is now ordered
   persist-then-delete and idempotent by candidate id; history entries carry the candidate id (4.4, 4.6, U4).
5. **CLI pages could bypass D5.** A meta saying `review: "passed"` was trusted even without a second reviewer. It is
   now downgraded to `needs_review` unless `secondReviewModel` is non-empty and `source` is `ai`; symlinks are skipped (4.6).
6. **The inbox was imported only when generation was on or an admin opened `/admin`** (the tick did nothing with
   generation off). Rollout generates with the CLI while generation is off, so day 1 could have sat unpublished. The
   tick now always imports, and warns for a released day without a page (5.4, 10, U7).
7. **"In a public room" broke the golden rule.** On a server without accounts, `POST /api/rooms` makes an ownerless
   public room and `isHost()` is false for everyone there, so the spec's `data.isHost` condition never set the page. The
   condition now also accepts `!isCloudConfigured` (6.4.1), with a browser check (8.4 #11).
8. **The print stylesheet would not print one page, and leaked into the rest of the SPA.** `visibility: hidden` keeps
   layout height (extra blank pages) and `position: absolute` resolves against positioned ancestors; and once
   `advent.css` loads it stays loaded, so `body * { visibility: hidden }` and `@page { size: landscape }` would have
   applied to printing any later page, the studio included. Rewritten: the print sheet is a portal under `<body>`, rules
   are scoped to `html.advent-print-ready`, `@page` is injected only while a day view is mounted, Ctrl/Cmd+P works from
   the already-loaded view image, and the verify script stubs `window.print` and checks the scope (D20, 6.4, 8.4 #9).
9. **Paused snow could never be turned back on.** `SeasonEffects` returned `null` when the stored preference was
   `false`, which also removed the toggle. It now renders the toggle alone. Dropped `aria-pressed` next to a changing
   label (6.5, 8.4 #6).
10. **`test/site-settings.test.mjs` already exists** (the spec called it new), and adding `seasonOverride` changes the
    `get()` shape it and `test/room-bots.integration.mjs:807` pin. Listed the exact assertions to update (4.5, U6, 8.5).
11. **The new seed series changes pinned event-calendar counts.** Listed them: rules test 48→49 series, 43→44
    published, 48→49 occurrences; `events.integration.mjs:71` first occurrence; store test sitemap count unchanged (8.5).
12. **"Opening in a few hours" was wrong in the only realistic case.** UTC+14 midnight precedes every local midnight, so a
    correct clock never sees a waiting door except for up to 60 s of cached JSON. Copy is now "Opening soon" with a
    no-store refetch; the page re-evaluates local midnight while open; doors are usable before the data arrives (D2,
    6.2, 6.4, 10).
13. **D19 would have called placeholder pages AI-drawn.** `ai` is now true only for `source: 'ai'` (6.0).
14. **Smaller client gaps:** `/advent/N` set no `document.title` on SPA navigation (the Router's SEO effect only knows
    `/advent`); the page frame (SiteNav/SiteFooter) was unspecified; focus now moves to the day view's H1; the banner's
    `aria-label` on `<time>` became visually hidden text (6.1, 6.2, 6.4).
15. **The bundle-size check could not run as written** ("with and without the import" needs two builds). It now compares
    against a baseline `dist/` from `19d3f00` passed by flag, and reports INFO, not PASS, without one (8.4 #14).
16. **The bake-off ran in a copy of the data dir**, so its spend would not count against the cap. It now uses the live
    dir with `--hold` (11.3).
17. **Recorded deviations** the orchestrator asked for: `aiColoringStore.js` and Inktober's date model are not reused,
    with reasons (D21). D10's poster-switch precedent is clarified (that value is baked once at boot; the season override
    must be applied per response).
18. **Added a cut line** (11.1) for the < 24 h deadline, and three smaller items: Replace/Approve never unhide (5.5),
    `docs/specs/events.md` joins the docs list, and a risk note that intricate pages may trip the 35 % ink ceiling of
    the shared line-art check (12.5). That threshold is not loosened.

Checked and found sound (no change): the UTC+14 release arithmetic and tick window (days 1-2 on deploy day, 1-3 at
2026-11-30T10:00Z); the server's `index: false` static config, so `/` goes through the SPA fallback where the attribute
is applied; `/api/*` bypassing the service worker; the `set_sheet` / `wipe_request` hook points and `denyWipeRequest`;
`generateColoringPage`'s options (`onUsage`, `secondReviewModel`, `lineArtCheck`) and `reserveMicroUsdFor` = $0.066 for
the default model; `getDiscoverySeo` not consulting `LEGACY_PAGE_META`, so adding `/advent` there renders no landing;
the wipe list living in `src/utils/wipeLists.js` (imported by `accountDeletion.js`); no CSP that blocks blob previews;
`clientIp` using `cf-connecting-ip` behind the tunnel, so the per-IP limits are per visitor rather than global.
