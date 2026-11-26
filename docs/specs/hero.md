# Spec: homepage poster rounds that rotate into pictures painted by the demo bots

Feature owner files: `src/components/JamPoster.jsx`, `src/components/jam-poster.css` and the new modules listed in section 11.
Base commit for every `path:line` in this document: `1e8e26b` (branch `wip/hero`, which already has `src/data/bots.js`; the same commit is the tip of `bots-buddy-connect`).
Build and test with Node 22: `export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH` (the default Node 18 cannot run Vite 8 or sharp).

Review status: independently reviewed on 2026-11-23. Every `path:line` below was re-opened at `1e8e26b` and is correct there. The prototype generators were re-run and reproduce the author's numbers exactly; figures marked "reviewer run" come from the reviewer's own experiments (Appendix A). What the review changed, and why, is in the Review log at the end of this file.

Everything marked "prototype" was run during design with throwaway code in
`/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/`
(see Appendix A). That folder may be cleaned up; this spec stands on its own without it.

---

## 1. Summary and non-goals

### What ships

The homepage masthead keeps its live poster. Round 0 is still the page's own headline being coloured in by the four demo bots (Pip, Fern, Momo, Zed). After that the poster alternates between a further headline and a **picture**:

| Round | Content |
|---|---|
| 0 | the page's own headline (always) |
| 1 | **Mona Lisa**: an original marker rendition, painted stroke by stroke, with the line PAINT WITH US. |
| 2 | headline "Make a mess / together." |
| 3 | **Snail coloring page** from the site's own library, coloured inside the lines, with COLOR WITH US. |
| 4 | headline "Doodle with / a friend." |
| 5 | **Whale coloring page**, same treatment |
| 6, 8 | the remaining headlines; 7, 9, 11 repeat Mona, snail, whale; round 10 is the page headline again |

Four things change for everything the bots do, letters included:

1. **Motion.** The horizontal zigzag fill is removed. Every fill is made of loops that follow the shape being coloured (the outline first, then inward). Angles vary because the loops take the shape's own directions, each fill starts at a seeded point and runs in a seeded direction, and long regions are cut on seeded slants. Travel between spots follows a curved, eased path and ends with a small pause. Touch-up passes are real strokes, never single dots, so a cursor never stipples.
2. **Pictures.** Stroke plans are generated offline by a script committed to the repo and shipped as small lazily loaded data modules (Mona Lisa about 14 KB gzipped, each sheet 4 to 6 KB plus a 13 to 17 KB line-art image). The photograph of the painting is never shipped.
3. **Layout.** The stage box never changes size between rounds. On phones and tablets the picture sits above a one-line poster-type strip; on wide stages the picture takes the right side (under half the width) next to a three-word poster-type stack. The bots colour the type as well, so the page's message is on screen in every round.
4. **Honesty.** Cursor tags read "Pip the bot", "Fern the bot", "Momo the bot", "Zed the bot", the same label the room bots carry (`specs/bots.md`), and a tag near the right edge flips to the other side of its pointer so the label is never cut off. Every caption variant, including the one shown after the visitor draws, contains the words "demo bots".

Also: the coloring-page captions link to the real sheet on a private canvas (`/draw?sheet=<id>`), a runtime kill switch (`POSTER_PICTURES`), the stale Curator option label is renamed, and `ASSET_CREDITS.md` gets two entries.

### Non-goals

- No Curator schema change, no new stored data, no browser storage, no WebSocket or REST API.
- No picture in reduced-motion mode or in the Curator preview: both show only the finished headline poster, as today.
- No random or category-based sheet choice. Exactly two hand-picked sheets; never `/api/coloring-sheets/today`.
- No `<img>` in the masthead and no change to the `<h1>`, the server-rendered landing HTML or LCP.
- No brush-engine reuse from the studio (`src/utils/brushes.js`); the poster keeps its own tiny canvas renderer.
- No colouring of the sheets' page background (see rejected alternatives), and no doodles on the coloring pages: on a sheet the bots only colour the listed regions, inside the lines.
- Not in scope: reserving stage height before the font loads (the existing 0.12 to 0.18 layout shift), deleting the orphaned `public/media/paint-together.*`, or the dead `.painting-replay` CSS (`src/components/print-masthead.css:93`, `:117`, `:123`).

### Rejected alternatives (one sentence each)

- **Studio brush engine on the homepage**: pulls the studio renderer into the entry chunk for no visible gain; extending the poster's own job plan is enough.
- **Regions computed in the browser from the line art**: the region set changes with resolution, costs CPU at page load and would make the plan differ by viewport, which breaks the resize replay.
- **Hand-authored vector Mona Lisa**: the owner chose an offline plan derived from the painting; hand authoring is not reproducible.
- **Classic painterly rendering (thousands of independent short strokes)**: larger payload, and stroke colours cannot be tied to one bot's ink family.
- **Any back-and-forth scan fill, at any angle**: ruled out by the owner.
- **Centre-line (skeleton) lettering**: junction handling is fiddly; outline-following loops cover Anton's stems in one or two laps.
- **Build-time `VITE_` switch**: needs a rebuild and three shared files; a server env var surfaced as an attribute on `<html>` switches off with a container recreate.
- **A JSON endpoint for the switch**: one more request on the homepage and a version-skew surface for nothing.
- **Caption link to `/join/<code>?color=1`**: that opens the sheet picker, not the sheet.
- **A CSS `min-height` on the caption**: magic numbers per breakpoint; stacking the caption variants in one grid cell is exact at every width.
- **Colouring the full page background of the sheets**: one bot would paint 40 to 55% of the page alone (estimated from the region areas: about 8,700 units of marker path against 2,500 to 5,300 for each of the others) while three stand idle.
- **Hashed `src/assets` import for the line art**: the owner asked for `public/media/poster/`.
- **Doodles in the empty paper of the coloring pages** (cut in review): an extra plan field, a generator step and a placement rule for something that works against "inside the lines". The scheduler simulation in Appendix A shows the bots are busy without it (idle time in a sheet round is 0 to 3 s per bot).
- **Stipple touch-ups, single-dot strokes that close every last gap** (cut in review): measured at up to 33 pen lifts for one letter (W) and about 20 dabs a second in the Mona Lisa's detail phase, which reads as a vibrating cursor, not as painting. Small marker gaps are accepted instead (section 8).
- **Replaying the whole plan on every resize event** (changed in review): a full Mona Lisa replay is 8,000 to 11,000 canvas strokes, so the replay now waits until the width has been stable for 120 ms (section 6.4).
- **A short tag "Pip bot"** (changed in review): room bots are named "Pip the bot", so the homepage uses the same words and the public pages can say one thing about every bot. See open question 3.

---

## 2. User experience

### 2.1 Who sees what

| User | Sees |
|---|---|
| Any visitor, signed in or not, accounts configured or not | The rotation in section 1. Identical in every configuration: nothing here touches accounts. |
| `prefers-reduced-motion: reduce` | Only the finished page headline (`data-still="true"`), no tags, no pause button, no picture ever requested. Unchanged from today except that the letters are filled with the new loop strokes. |
| Curator preview (`/admin/curator`) | Same as reduced motion, for both the draft and the published header. |
| `Save-Data` on (`navigator.connection.saveData === true`) | Headline rounds only, as today (five headlines rotating). No picture data or image is requested. |
| Operator set `POSTER_PICTURES=off` | Headline rounds only. A list such as `POSTER_PICTURES=snail,whale` drops the Mona Lisa only. The switch rides on the server-rendered shell, so it reaches every normal page load; it does not reach a tab that is already open, a visitor who types `/index.html` (served as a plain static file) or the service worker's offline copy of the shell (section 5.2). |
| A tab still running an older cached bundle | The old behaviour (headlines only, old motion) until it reloads. Nothing breaks: no shared state exists. |
| Curator art preset `orbit` or `none` | No poster at all (`src/components/CuratedHeader.jsx:62-73`), unchanged. |

### 2.2 Layout per tier (stage sizes measured with the default headline "Come draw / with us.")

The stage is `width x base.height`, where `base` is the layout of the page's own headline (`src/components/JamPoster.jsx:386-391`). It is the same in every round. Two picture layouts exist, chosen by the existing `narrow = stageWidth < 620` flag (`JamPoster.jsx:61`):

**Stack (narrow stage: phones, tablets, 1024 px laptops).** Picture centred above a single line of poster type.

| Viewport | Stage | Mona Lisa box | Sheet box | Strip type size |
|---|---|---|---|---|
| 320 | 292 x 333 | 181 x 269 | 209 x 271 | 49 / 47 px |
| 375 | 347 x 396 | 215 x 319 | 249 x 322 | 59 / 57 px |
| 390 | 362 x 416 | 226 x 336 | 261 x 339 | 62 / 59 px |
| 768 | 441 x 504 | 273 x 406 | 316 x 410 | 76 / 72 px |
| 1024 | 604 x 693 | 375 x 559 | 435 x 564 | 104 / 99 px |

**Side (wide stage: 1280 px and up).** Three-word stack on the left, picture on the right.

| Viewport | Stage | Mona Lisa box | Sheet box | Type rows |
|---|---|---|---|---|
| 1280 | 755 x 457 | 294 x 438 (39% of width) | 338 x 438 (45%) | PAINT 135, WITH 140, US. 140 px / COLOR 125, WITH 145, US. 145 px |
| 1440 | 840 x 508 | 328 x 488 | 376 x 488 | proportional |

(The 390 and 1280 rows are prototype renders in a real browser with Anton; the others follow from the same formula in section 6.3. The reviewer recomputed the 390, 768 and 1280 rows by hand from those formulas and the measured Anton metrics, and they agree.)

Sharpness on tablets and high-density laptops: the line art is a 540 x 700 image. On phones it is drawn at about its own size (261 CSS px wide on a 2x canvas is 522 device px). At a 1024 px viewport with a 2x screen the sheet box is 435 CSS px wide, which is 870 device px, a 1.6x enlargement, so the lines are a little soft there. That is accepted for this version and has a named visual check (section 10.3) and a ready fallback (section 3.3).

In both layouts:

- The picture is a cream sheet (`#fffdf6`, the letter interior colour) with the same offset print shadow as the letters and a thin ink keyline.
- Mona Lisa: the bots block in big colour shapes, then refine, then one bot adds the dark detail lines for the eyelids, nose, mouth and fingers and a pink lip stroke, slowly, and finishes by dotting the two eyes.
- Coloring pages: the printed line art, frame and `drawesome.art` mark are on top; the bots colour inside the lines region by region. Nothing else is drawn on the page.
- The four name tags follow the cursors; a tag that would run past the right edge of the stage hangs to the left of its pointer instead. The visitor's own marker works on top of everything and their strokes persist across rounds, as today.
- Pause button, off-screen pausing and hidden-tab pausing behave as today.

Timing (targets, see section 8): round 0 paints for 16 to 24 s, holds 9 s, fades 0.5 s. The Mona Lisa therefore starts about 28 s after the poster appears and paints for about 32 s: roughly 5 s of block-in, 7 s of shapes, 15 s of detail and 5 s of dark lines. Each coloring page paints for about 22 s.

### 2.3 Exact copy strings

Canvas text (not in the DOM): `PAINT WITH US.` and `COLOR WITH US.` (from `words: 'Paint with us.'` / `'Color with us.'`, upper-cased like every poster line).

Cursor tags: `Pip the bot`, `Fern the bot`, `Momo the bot`, `Zed the bot` (the words " the bot" are a `<small>` inside the pill, so the tag's `textContent` is exactly the label). This is the format `specs/bots.md` gives room bots, so one sentence can describe every surface. Reviewer run on the built app: the tags are 47, 54, 64 and 51 px wide today and 91, 98, 108 and 95 px wide with the suffix, which is why the flip rule in section 6.4 is required on phones.

Captions (the bold part is `<strong>`; names are generated from `BOTS` as today, `JamPoster.jsx:505`):

| When | Text |
|---|---|
| Headline round (unchanged) | **Pip, Fern, Momo & Zed** are demo bots painting this poster. Grab a marker and draw on it. |
| Mona Lisa round | **Pip, Fern, Momo & Zed** are demo bots painting their own Mona Lisa. Grab a marker and join in. |
| Sheet round, real sheet reachable | **Pip, Fern, Momo & Zed** are demo bots coloring one of our pages. [Color this snail yourself ↗] (or "whale") |
| Sheet round, real sheet not reachable | **Pip, Fern, Momo & Zed** are demo bots coloring one of our pages. Grab a marker and join in. |
| After the visitor has drawn (any round) | **You’re in.** The other markers are demo bots. In a real room, your friends hold them. |
| After the visitor has drawn, sheet round with link | **You’re in.** The other markers are demo bots. [Color this snail yourself ↗] |

The link text is `Color this snail yourself` / `Color this whale yourself`; the arrow is `aria-hidden`. Its `href` is `/draw?sheet=rainbow-shell-snail-coloring-page` / `/draw?sheet=happy-whale-splashing-water-coloring-page`.

Measured on the built app at 320, 360, 375, 390, 430, 768, 1024, 1280 and 1440 px: no variant above is taller than today's default caption (two lines everywhere except three at 320, where today's default is already three; the "You’re in." variants are sometimes a line shorter). Reviewer run at 320, 360, 375, 390, 430, 768, 1024 and 1280 px confirms it: every variant measures exactly today's height (68 px at 320, 45 px from 360 to 430, 49 px from 768 up) except the two "You’re in." variants at 320 px (45 px). The caption box therefore does not grow anywhere, and the stacking rule in section 6.2 means it never changes between rounds, when the visitor joins or when a sheet's link becomes available. This matters most at 390 x 844, where the primary button ends 2 px above the fold today (its box is y 782 to 842); the browser checklist asserts that it still does. Keep any future wording at or under 92 characters and re-measure.

Unchanged strings: pause button `aria-label` "Pause the coloring demo" / "Resume the coloring demo"; ink chip labels.

Curator editor: the home page option for `art: 'ink'` reads **Live poster** (was "Painting replay", `src/components/AdminCurator.jsx:87`).

### 2.4 Entry points

- `/` with the Curator art preset `ink` (the default). No new navigation item.
- Caption link on sheet rounds: opens `/draw?sheet=<id>`, the private local studio with that library sheet loaded as the coloring sheet. Anonymous, nothing shared.

### 2.5 Empty, loading and error states

There is no visible loading or error state by design.

- While a picture loads, the headline round simply continues.
- If a picture is still loading when its turn comes (possible only when the headline before it was very short), that picture slot is skipped (the poster goes from one headline round straight to the next) and the same picture is offered again at the next picture slot, so the order Mona Lisa, snail, whale is kept.
- If the plan module, the line-art image, or validation fails, or loading takes over 12 s, the picture is passed over, the next one in order is loaded at once, and the failed one gets a single retry later. After a second failure it is dropped for the rest of the page view. Nothing is logged to the console by our code.
- If the stage is too small for a picture (picture box under 150 px tall or 100 px wide, only possible with unusual Curator titles, for example a one-word title on a phone), that picture slot is skipped: the fit is tested when the round is chosen, and the poster goes on to the next headline. If a resize makes the stage too small in the middle of a picture round, the rest of that round shows the page headline.
- If the real sheet is not reachable (no coloring library mounted), the caption link is not rendered; the round still plays.
- If anything in a picture round throws, that picture is dropped for the rest of the page view and the round shows the page headline. If the animation loop itself throws, the poster stops where it is (it does not throw again every frame) and marks the stage with `data-error`, which the browser checklist treats as a failure (section 6.4, "Safety net").

---

## 3. Data model and persistence

**No server-side storage, no browser storage, no account data.** Nothing to migrate, nothing to add to `src/utils/accountDeletion.js`, no `scrub(pid)`.

### 3.1 Picture plan module (generated, committed)

Files: `src/data/poster/monaLisa.js`, `src/data/poster/snail.js`, `src/data/poster/whale.js`. Each is one generated line after a two-line header comment:

```js
// GENERATED by scripts/poster/build.mjs. Do not edit; rerun the script.
// Stroke plan only: no photograph or third-party image data is in this file.
export default {"v":1,"id":"mona-lisa","w":672,"h":1000,"inks":["#ffdc9c", ...],"bots":[ ... ]};
```

Shape (all numbers are integers):

| Field | Meaning |
|---|---|
| `v` | Format version, `1`. A client that sees another value treats the picture as failed. |
| `id` | `'mona-lisa'`, `'snail'` or `'whale'`; must equal the manifest id. |
| `w`, `h` | Picture size in **plan units**. Mona Lisa `672 x 1000`; sheets `1080 x 1400` (the source sheet's own pixel grid). Aspect is `w / h`. |
| `inks` | Up to 24 colours, each `#rrggbb` lower case. |
| `bots` | Exactly 4 entries in `BOTS` order (pip, fern, momo, zed). Each is a list of **phases** (1 to 4). Each phase is a list of **jobs** in painting order. |
| job | `[inkIndex, stroke, stroke, ...]`: one region, painted by one bot in one ink. |
| stroke | `[width, x0, y0, dx1, dy1, dx2, dy2, ...]`: marker width, first point, then deltas. A stroke with one point is a dab. |

Rule carried by the data: all picture strokes of phase `p` (from every bot) are painted before any picture stroke of phase `p + 1`. Sheets have one phase. The Mona Lisa has four: block-in, shapes, details, lines.

Limits enforced by `validatePicturePlan` (section 6.3): exactly the keys `v`, `id`, `w`, `h`, `inks`, `bots`; at most 24 inks, 1,500 jobs, 3,000 strokes, 20,000 points; widths within `[1, 0.2 w]`; and every stroke stays on the paper: for every point, `x - width / 2 >= -0.03 w`, `x + width / 2 <= 1.03 w`, `y - width / 2 >= -0.03 w` and `y + width / 2 <= h + 0.03 w`.

Why 3% and not more: picture strokes are drawn with `source-atop`, so they land on any opaque pixel of the fill canvas, and the letters of the message line are opaque pixels too. Both layouts keep the type at least `max(10 px, 0.2 * type size)` (stack) or `max(24 px, 0.04 * stage width)` (side) away from the paper, which is always more than 3% of the paper's width (5 px on a 181 px paper, 13 px on the largest, 435 px). A stroke that respects the limit can therefore never tint a letter. Reviewer run: the largest overshoot in the Mona Lisa plan, half width included, is 1.5% of `w` (the block-in marker's bleed); the sheet plans never leave the page.

### 3.2 Manifest (hand-written)

`src/data/posterPictures.js`:

```js
// The pictures the homepage demo bots paint between headlines. Hand-picked: never
// choose sheets by category, search or /api/coloring-sheets/today (the library
// holds third-party characters that no index flag reliably marks).
export const POSTER_PICTURES = [
  // finale: the last phase (the dark detail lines and the eyes) is drawn this many times slower.
  { id: 'mona-lisa', kind: 'painting', words: 'Paint with us.', caption: 'painting their own Mona Lisa', seconds: 32, finale: 3,
    load: () => import('./poster/monaLisa.js') },
  { id: 'snail', kind: 'sheet', words: 'Color with us.', caption: 'coloring one of our pages', noun: 'snail', seconds: 22,
    art: '/media/poster/snail.webp', sheetId: 'rainbow-shell-snail-coloring-page', load: () => import('./poster/snail.js') },
  { id: 'whale', kind: 'sheet', words: 'Color with us.', caption: 'coloring one of our pages', noun: 'whale', seconds: 22,
    art: '/media/poster/whale.webp', sheetId: 'happy-whale-splashing-water-coloring-page', load: () => import('./poster/whale.js') },
];
export const POSTER_SHEET_IDS = POSTER_PICTURES.filter(entry => entry.sheetId).map(entry => entry.sheetId);
// Only the sheets shown on the poster may be opened by the /draw?sheet= link.
export function posterSheetId(value) { return POSTER_SHEET_IDS.includes(value) ? value : ''; }
// attr: the data-poster-pictures attribute (null when absent). saveData: boolean.
export function selectPosterPictures(attr, saveData) {
  if (saveData) return [];
  if (attr === null || attr === undefined) return POSTER_PICTURES;
  const allow = String(attr).split(',');
  return POSTER_PICTURES.filter(entry => allow.includes(entry.id));
}
```

Plain ESM with explicit `.js` extensions, no browser or Node globals (the folder is copied into the server image, `Dockerfile:47`; the server never imports this file).

Lint: `npm run lint` is `eslint . --ext js,jsx` (`package.json`), so the manifest and the three generated plan modules are linted like any other source file. Reviewer run: a generated 56 KB one-line plan module passes the repo's ESLint configuration with no warnings in about a second. Do not put an `eslint-disable` comment in the generated header: the lint script runs with `--report-unused-disable-directives`, which turns an unneeded directive into a warning and fails the zero-warning policy.

### 3.3 Assets

`public/media/poster/snail.webp` and `public/media/poster/whale.webp`: 540 x 700, black RGB with the drawing in alpha, WebP `quality 50, alphaQuality 60` (prototype: 12,614 B and 17,370 B). Served by the existing static handler with `Cache-Control: no-cache` (`server.js:12891-12900`).

Fallback if the tablet check in section 10.3 finds the lines too soft: generate the two images at 720 x 933 instead (reviewer run, same WebP settings: snail 17,690 B, whale 24,316 B) and raise the image budget in section 8 to 25 KB. Nothing else changes, because the plans are in the source sheet's own 1080 x 1400 units and the image is simply drawn into the picture box.

### 3.4 Compatibility

- **Old cached client bundles**: unaffected; they do not know about pictures. The service worker caches only `/assets/*` and five root files (`public/sw.js:2-8`, `:92`), so plan chunks are cached under their hashed names and line art always revalidates.
- **A newer tab after a later deploy removed a chunk**: the dynamic import rejects and the picture is skipped.
- **Stored Curator documents**: untouched (no schema change).
- **Rollback**: redeploying the previous image removes the feature completely; there is no data to clean.

---

## 4. Protocol and API

No WebSocket messages and no new REST endpoints. The feature uses only:

| Request | Purpose | Notes |
|---|---|---|
| `GET /assets/<hash>.js` (three lazy chunks) | Picture plans | Created by the dynamic `import()` calls in the manifest; `immutable` caching (`server.js:12896-12898`). |
| `GET /media/poster/snail.webp`, `GET /media/poster/whale.webp` | Line art | Loaded with `new Image()`, never attached to the DOM. 404 is a JSON 404, not the SPA shell (`server.js:12912`). |
| `HEAD /coloring-sheets/full/<id>.png?v=2` | Is the real sheet there? | Existing static route (`server.js:12515`), URL from `sheetFullUrl()` (`src/utils/sheetAssets.js:12-14`). 200 shows the caption link; anything else hides it. 4 s timeout. |

Two contracts that are not HTTP:

**`<html data-poster-pictures="...">`** (server to client, in the HTML shell). Absent: all pictures enabled. `off`: none. Otherwise a comma-separated list of picture ids to enable. Written once at boot by `server/posterSwitch.js` from the `POSTER_PICTURES` env var. The client reads it once per page view, so the switch takes effect on the next page load, not in tabs that are already open.

**`/draw?sheet=<id>`** (client route parameter). `<id>` must be one of `POSTER_SHEET_IDS`; any other value is ignored and `/draw` opens as usual. No server involvement.

---

## 5. Server changes

### 5.1 New file `server/posterSwitch.js`

```js
// Operator switch for the homepage poster pictures. POSTER_PICTURES is unset or
// "on" (all pictures), "off" (headlines only) or a comma list of picture ids.
// The value reaches the client as an attribute on <html>; no endpoint, no state.
export function posterPicturesAttr(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw || ['on', 'all', 'true', '1'].includes(raw)) return '';
  if (['off', 'none', 'false', '0'].includes(raw)) return ' data-poster-pictures="off"';
  const ids = raw.split(',').map(id => id.trim()).filter(id => /^[a-z0-9-]{1,32}$/.test(id)).slice(0, 8);
  return ` data-poster-pictures="${ids.length ? ids.join(',') : 'off'}"`;
}
export function applyPosterSwitch(html, value) {
  const attr = posterPicturesAttr(value);
  return attr ? html.replace(/<html\b/, () => `<html${attr}`) : html;
}
```

Fails closed: an unparsable value disables pictures. Only `[a-z0-9,-]` can reach the HTML.

### 5.2 `server.js` (two one-line hunks)

1. After `server.js:40` (`import { renderDiscoveryLanding } from './server/discoverySeo.js';`) add:
   `import { applyPosterSwitch } from './server/posterSwitch.js';`
2. Replace `server.js:12885`
   `shellHtml = readFileSync(join(distPath, 'index.html'), 'utf8');`
   with
   `shellHtml = applyPosterSwitch(readFileSync(join(distPath, 'index.html'), 'utf8'), process.env.POSTER_PICTURES);`

The shell is read once at boot (`server.js:12881-12888`), so the attribute is on every server-rendered page; `renderShell` (`server.js:12644`) and the landing injection (`server.js:12924-12925`) only touch `data-seo` tags and `#root`, so they are unaffected. The fallback `res.sendFile` path (`server.js:12917-12919`, used only when the shell could not be read) carries no attribute, which means "on"; acceptable.

Two more places serve the shell without the attribute, both accepted and documented so nobody mistakes the switch for a hard guarantee. (1) `GET /index.html` is answered by `express.static` (`server.js:12891`, `index: false` only disables the directory index), so a visitor who types that address gets the unmodified file; nothing links to it (`public/manifest.webmanifest` has `start_url: "/"`). (2) The service worker's install step fetches `/index.html` and keeps it as the offline shell (`public/sw.js:27-33`); the next online navigation to `/` replaces that copy with the served HTML, attribute included (`public/sw.js:75-79`). The switch is an operator convenience for dropping a picture without a rebuild. The pictures are fixed, hand-picked and harmless, so a stale offline copy that still shows one is not a safety problem.

The server loads the repo-root `.env` by itself and fills only variables that are undefined (`server.js:70-85`), so a developer's `.env` can set `POSTER_PICTURES` for local runs, and every test that spawns the server must pass `POSTER_PICTURES` explicitly (an empty string counts as set) to stay independent of that file.

No other server code changes. Nothing is added to `room.users`, lobby lists, health counts or analytics: the homepage bots have never existed on the server and still do not.

### 5.3 Config files

- `.env.example`: after `.env.example:37` (`CONTACT_EMAIL=`), inside the "Realtime server" block:

  ```
  # Homepage poster pictures (the Mona Lisa and the two coloring pages the demo
  # bots paint between headlines). Empty or "on" = all. "off" = headlines only.
  # Or a comma list of the ids to allow: mona-lisa,snail,whale
  POSTER_PICTURES=
  ```
- `docker-compose.yml`: after `docker-compose.yml:54` (`- CONTACT_EMAIL=${CONTACT_EMAIL:-}`):

  ```
        # Homepage poster pictures: empty/on, off, or a comma list of ids.
        - POSTER_PICTURES=${POSTER_PICTURES:-}
  ```

No `VITE_` variable, so the `Dockerfile` is untouched.

---

## 6. Client changes

### 6.1 New file `src/utils/posterStrokes.js` (pure geometry, shared with the generator)

Plain ESM, no DOM, no Node globals (linted as browser code). Everything works on small rasters: `mask` is a `Uint8Array` of `w * h` with 1 = inside; points are `[x, y]` in pixel-centre coordinates.

This module holds only what the browser needs at run time. The helpers that only the offline generator and the tests use (`components`, `regionMask`, `splitLong`, `thin`, `tracePaths`, `scanTriples`) live in `scripts/poster/raster.mjs` (section 6.9), so they are not shipped in the server image, are not part of the zero-warning lint and cannot reach the entry chunk. `scripts/poster/raster.mjs` imports from this module, never the other way round.

| Export | Contract |
|---|---|
| `seeded(seed)` | The existing generator moved here unchanged (`JamPoster.jsx:34-42`). (`specs/bots.md` keeps its own copy in `server/botDoodles.js`; the two branches do not share the file, and nothing needs to be merged.) |
| `distanceField(mask, w, h)` → `{ field: Float32Array, max }` | Exact Euclidean distance transform (two 1-D lower-envelope passes). Value = distance to the nearest outside pixel centre minus 0.5, so the region edge is level 0. Outside pixels are 0. The grid edge counts as outside. |
| `isoLoops(field, w, h, level)` → loops | Marching squares with linear interpolation; segments chained into closed loops. The field is treated as 0 outside the grid so every loop closes. Saddle cells are resolved by the cell average. Loops under 3 points are dropped. |
| `pathLength(points, closed = false)` | |
| `resample(points, spacing, closed = false)` | Even spacing along the path; a closed loop is returned without a repeated first point and with at least 6 points. |
| `smooth(points, passes = 1, closed = false)` | `(a + 2b + c) / 4` moving average; open ends stay fixed. |
| `contourFill(mask, w, h, brush, options)` → strokes | The fill primitive, below. |
| `keepNeeded(strokes, need, w, h, brush, { bridge = 2, minLength = 0.4 * brush, dots = false })` → strokes | Cuts each stroke down to the runs of points whose marker disc (radius `brush / 2`) touches a pixel set in `need`. Gaps of up to `bridge` points stay in the run; trailing bridge points are trimmed. Runs shorter than `minLength` are dropped unless `dots` is true (then they become dabs). No caller in this spec passes `dots: true`; the option stays for experiments. |
| `layeredFill(mask, w, h, brushes, options)` → `{ strokes: [{ width, points }], bare }` | For each brush, widest first: `contourFill`, then (from the second brush on) `keepNeeded` against what is still uncovered, then `stamp` the result. The touch-up passes use `options.touch = { bridge = 3, minLength = 1 }`, where `minLength` is in multiples of that pass's own brush, and never `dots`: a touch-up is a real stroke at least one marker width long, or it is not drawn. `bare` is the uncovered fraction at the end. Brushes for which `max < brush / 2 - bleed` are skipped. |
| `stamp(grid, w, h, points, width, value)` | Writes `value` into every pixel within `width / 2` of the polyline (disc stepping at most `width / 4`). Used for coverage simulation. |
| `clipBand(strokes, y0, y1)` → strokes | Keeps the parts of each `{ width, points }` stroke with `y0 <= y <= y1`, cutting exactly at the band edge. |
| `boxSpiral(rect, brush, rand)` → points | Fallback letter fill: one stroke of rounded-rectangle loops from inset `brush / 2`, stepping `0.8 * brush` inward, joined, direction seeded. |

**`contourFill(mask, w, h, brush, { step = 0.8, bleed = 0, spacing = 0.35, rand, maxLoops = 40, dist })`**

1. `{ field, max } = dist || distanceField(mask, w, h)`. `first = max(0.3, brush / 2 - bleed)`. If `max < first` return `[]` (too thin for this marker).
2. Levels: `first, first + step * brush, ...` while below `max` (at most `maxLoops`). If `max - lastLevel > 0.5 * brush`, add one more level at `max(lastLevel + 0.4 * brush, max - 0.3 * brush)` so the core of the region is reached.
3. For each level (depth 0 = outermost), `isoLoops`. A loop shorter than `0.6 * brush` at depth above 0 becomes a two-point dab. Every other loop is `smooth(resample(loop, max(1.2, spacing * brush), true), 1, true)`. One seeded direction (clockwise or not) is chosen per call and every loop is oriented that way.
4. Order and join, depth-first from the outermost loops, so one lobe is finished before the next:
   - `reach = 1.75 * step * brush`.
   - Emitting a loop rotates it to start at its point nearest the pen (a seeded point for the very first loop), appends the first point again to close it, and either continues the current stroke (pen stays down) when the hop is at most `reach`, or starts a new stroke.
   - After emitting a loop at depth `d`, look for the unvisited loop at depth `d + 1` nearest the pen; if it lies within `reach` of the loop just drawn (sampled check), emit it next; otherwise stop descending.
   - The outer driver walks depths in order and always emits the nearest unvisited loop of the lowest depth.
5. Return the strokes (arrays of `[x, y]`).

The result reads as a hand outlining the shape, then spiralling inward. It is the only fill used for letters, picture regions and sheet regions.

A property to know before writing tests (reviewer run): the ladder of levels is built from the region's largest distance, so a part of the region that is thinner than its thickest part can be left with a hairline of bare paper along its middle (an L with 20 px arms, a 6 px marker and 1.5 px bleed ends 92.7% covered, the missing 7% being a 1.4 px line down each arm), and with no bleed a sharp corner is never filled. This is by design, not a bug to fix inside `contourFill`: the second marker of `layeredFill` (letters, sheets) and the later phases and the touch-up pass (Mona Lisa) exist to close exactly those places, and they do it with one long stroke along the gap.

**Why touch-ups are strokes, not dots (reviewer run).** The author's draft closed every leftover gap with single-dot strokes. Measured on the prototype at a 96 px em: the letter W got 4 loop strokes and then 33 dots totalling 53 px of path, M got 22 dots, and in the Mona Lisa's detail phase about 80 of one painter's 321 strokes were shorter than half their own width. On screen that is a cursor twitching between spots a few pixels apart, many times a second. With `{ bridge: 3, minLength: 1 }` (letters use `minLength: 1.5`) the same shapes get 0 to 4 real touch-up strokes, and what is left bare is small marker gaps at sharp joints: about 2% of a letter or less for the twenty capitals measured, except X and Y (2.6 and 2.7%), 3.6% for the full stop and 4.0% for the digits 2 and 4. That is the hand-coloured look, and it is the accepted trade.

### 6.2 `src/components/jam-poster.css`

- `jam-poster.css:71-74`: after the `.jam-tag b` rule add:

  ```css
  .jam-tag small { font: inherit; font-weight: 600; opacity: .9; }
  /* Near the right edge the tag hangs to the left of its pointer, so the label
     ("the bot" included) is never clipped by the masthead. */
  .jam-tag[data-flip="true"] { flex-direction: row-reverse; }
  .jam-tag[data-flip="true"] svg { transform: scaleX(-1); margin: -1px -2px 0 0; }
  .jam-tag[data-flip="true"] b { margin: 13px -3px 0 0; }
  /* No tags while a round is being prepared (glyph warm-up, resize settle),
     or after the safety net has stopped the poster. */
  .jam-poster-stage[data-waiting="true"] .jam-tag,
  .jam-poster-stage[data-error="true"] .jam-tag { opacity: 0; }
  ```

  Why the flip is needed: the masthead clips its contents (`print-masthead.css:15`, `overflow: clip`) and on a phone the stage ends 14 px from that edge. A 108 px tag ("Momo the bot") whose pointer is in the right third of a 347 px stage would lose its last word, which is the word that says it is a bot. Reviewer run of exactly these rules on the built page at 375 px (Appendix A, `flip.mjs`, `flip.png`): with `translate(x - width, y)` the mirrored pointer's tip lands on `(x, y)` to within half a pixel, the tag's width is unchanged by the flip, and the whole label stays inside the stage.
- Replace `jam-poster.css:80` (`.jam-poster-caption p { ... }`) with:

  ```css
  /* Every caption variant shares one grid cell, so the box is as tall as the
     tallest one and never changes when the round does. */
  .jam-captions { flex: 1 1 260px; display: grid; }
  .jam-captions > p { grid-area: 1 / 1; margin: 0; color: #24251a; font: 560 .92rem/1.4 var(--body-font); }
  .jam-captions > p[aria-hidden="true"] { visibility: hidden; }
  .jam-caption-link { display: inline-block; padding-block: 6px; margin-block: -6px; font-weight: 760; }
  .jam-caption-link:focus-visible { outline: 2px solid #181916; outline-offset: 2px; }
  ```

  The link's colour and underline come from the homepage link rule (`src/components/artwall-home.css:32-33`), which has higher specificity than a single class; do not fight it.
- `jam-poster.css:106`: change the selector `.jam-poster-caption p` to `.jam-captions > p`.

Nothing else changes: the stage, canvases, drop shadow, fade and reduced-motion rules (`jam-poster.css:59-64`, `:108-110`) stay as they are.

### 6.3 New file `src/utils/posterPlan.js` (pure planning, no DOM)

```js
export const QUANTUM = 12;            // px of marker travel per interleave step
export const TRAVEL_BOOST = 2.6;      // moved here from JamPoster.jsx:32; the component imports it
export const MIN_COST = 0.01;         // the floor every segment cost already has today (JamPoster.jsx:281)
export const PICTURE_MIN = { w: 100, h: 150 };

export function validatePicturePlan(plan)            // -> { ok: true } | { ok: false, error: string }
export function decodePicture(plan)                  // -> { id, w, h, inks, phases } after validation, or throws
export function pictureLayout({ width, height, aspect, words, measure })   // -> { narrow, box, rows } | null
export function nextPicture(entries, cursor, statusOf) // -> { entry, cursor } | null; statusOf(entry) -> status string
export function travel(from, to, bulge)              // -> { ctrl, length }
export function curvePoint(from, ctrl, to, t)        // -> [x, y], eased
export function jobSegments(at, job, unit)           // -> segments for one job, starting from `at`
export function jobCost(at, job, unit)               // -> { cost, end }: the summed cost of jobSegments(at, job, unit)
export function schedulePainters({ phases, fillers, starts, parks, unit }) // -> { lists, barriers, makespan }
export function flattenPainter(items, start, park, unit)   // -> segments
```

**`decodePicture`** returns `phases[p][bot] = [{ ink: '#rrggbb', strokes: [{ width, points }] }]` in plan units (phases padded with empty lists so every bot has the same count).

**`pictureLayout`**. `measure(text, size)` returns `{ width, cap }` for Anton at that size (`cap` = `actualBoundingBoxAscent` of `H`, `0.86 * size` for Anton, reviewer run); the component passes a canvas-backed function, tests pass a fake. Inside, `pad = max(10, 0.025 * width)` as in `layout()` (`JamPoster.jsx:63`). Measured Anton widths at 100 px, for checking (reviewer run confirms them): `PAINT WITH US.` 554, `COLOR WITH US.` 579, `PAINT` 208, `COLOR` 233, `WITH` 184, `US.` 116.

- Narrow (`width < 620`), stack:

  ```
  text   = words.toUpperCase()
  size   = min(0.24 * width, (width - 2 * pad) / measure(text, 100).width * 100)
  cap    = measure('H', size).cap
  bottom = max(6, 0.12 * size)        // room for the print shadow under the type
  gap    = max(10, 0.2 * size)
  top    = max(6, 0.02 * width)
  ph     = height - top - gap - cap - bottom;  pw = ph * aspect
  if (pw > width - 2 * pad) { pw = width - 2 * pad; ph = pw / aspect }
  y0     = top + max(0, (height - top - (ph + gap + cap + bottom)) / 2)   // centre the block when the stage is taller than needed
  box    = { x: (width - pw) / 2, y: y0, w: pw, h: ph }
  rows   = [{ text, size, x: (width - textWidth) / 2, baseline: y0 + ph + gap + cap, capHeight: cap, width: textWidth }]
  ```
- Wide, side:

  ```
  top = max(8, 0.02 * height);  shadow = 10
  ph  = height - top - shadow;  pw = ph * aspect
  if (pw > 0.5 * width) { pw = 0.5 * width; ph = pw / aspect }
  box = { x: width - pad - pw - 4, y: top + (height - top - shadow - ph) / 2, w: pw, h: ph }
  column = box.x - max(24, 0.04 * width) - pad
  build(shrink): one word per row, left aligned at x = pad, y = 0;
        size = min(0.5 * column, column / measure(word, 100).width * 100) * shrink
        cap  = measure('H', size).cap
        first row only: y = 0.16 * size
        baseline = y + cap;  row = { text: word, size, x: pad, baseline, capHeight: cap, width }
        y = baseline + 0.17 * size                               (same rhythm as layout(), JamPoster.jsx:74, :91)
        stackHeight = y + 0.06 * (size of the last row)          // the last row's descent and print shadow
  rows = build(1);  if (stackHeight > height) rows = build(height / stackHeight)
  ```

  Worked example for a test (755 x 457 stage, Mona Lisa): `column` is 388.7; unshrunk sizes are 186.9, 194.4 and 194.4, `stackHeight` 634.6, so `shrink` is 0.72 and the rows come out at 135, 140 and 140 px, which is the table in section 2.2.
- Every row object has the same fields as a row from `layout()` (`JamPoster.jsx:77`): `{ text, size, x, baseline, width, capHeight }`.
- Return `null` when `box.h < 150` or `box.w < 100`.

**`nextPicture(entries, cursor, statusOf)`** keeps the owner's order. There are four statuses: `'idle'` (never requested), `'loading'`, `'ready'` and `'failed'`. Starting at `cursor`, look at `entries[i % entries.length]` for `i = cursor .. cursor + entries.length - 1`: `'ready'` returns `{ entry, cursor: i + 1 }`; `'failed'` is passed over; `'idle'` and `'loading'` return `null`, which means "skip this picture slot and ask again next time" without advancing. Empty `entries` returns `null`. (Whether a failed picture gets its one retry is the loader's business, not this function's: section 6.4.)

**Travel.** `travel(from, to, bulge)`: for hops shorter than 12 px `ctrl` is the midpoint. Otherwise `ctrl = mid + normal * distance * (0.12 + 0.2 * |b|) * sign(b)` with `b = 2 * bulge - 1`; `length` is the length of the quadratic curve sampled at 8 steps. `curvePoint` evaluates the quadratic at `e = t * t * (3 - 2 * t)` (slow out, slow in).

**Job shape** (headline letters, doodles and picture regions alike):
`{ layer: 'fill' | 'top', color | paint, strokes: [{ width, points }], bulge, pause, slow?: number, picture?: true }`, where `bulge` and `pause` are two numbers in 0..1 drawn from the round's seeded generator when the job is created, so cost is a pure function of position. `slow` (default 1) multiplies the cost of the job's draw segments; it is how the Mona Lisa's last phase is drawn slowly.

Colour of fillers. A picture job has its `color` from the plan. A filler does not know who will paint it until the scheduler has run, and its colour depends on that painter, so a filler carries `paint` instead: `0` or `1` (that index of the painter's `inks`), `'tag'` (the painter's tag colour) or a fixed `'#rrggbb'` (the underline's vermilion). `schedulePainters` never looks at colour. After it returns, the component sets `job.color` for every filler in `lists[bot]` from `BOTS[bot]`, then calls `flattenPainter`. Letters use `paint: rand() < 0.62 ? 0 : 1` (today's choice, `JamPoster.jsx:221`), margin doodles `'tag'` (`:236`), freestyle `rand() < 0.5 ? 'tag' : 0` (`:251`).

**One cost model, in one place.** `jobSegments(at, job, unit)` builds the segments of one job and is the only code that prices marker travel:

1. A travel segment `{ from: at, to: first, ctrl, draw: false, cost: max(MIN_COST, travel(at, first, job.bulge).length / TRAVEL_BOOST) }`, where `first` is the job's first point.
2. Only when the straight distance of that hop is longer than `0.6 * unit`: a pause segment `{ from: first, to: first, draw: false, cost: unit * (0.06 + 0.12 * job.pause) }`.
3. For every stroke: draw segments `{ from, to, draw: true, layer, color, width, cost: max(MIN_COST, length * (job.slow || 1)) }`, exactly the shape used today (`JamPoster.jsx:273`). A one-point stroke (a dab) becomes one draw segment from the point to itself plus 0.1 px, as the visitor's own dots are drawn today (`JamPoster.jsx:460`).
4. Between two strokes of the same job: a straight travel segment (no `ctrl`), `cost: max(MIN_COST, distance / TRAVEL_BOOST)`.

`jobCost(at, job, unit)` returns the sum of those costs and the last point. It must not have its own arithmetic: the scheduler's clocks and the engine's segment costs have to agree to the last bit, otherwise a painter reaches a phase barrier late and the phase order breaks. (To keep the scheduler cheap, cache on each job the part of the sum that does not depend on `at`: everything except segments 1 and 2.) `unit` is the mean type size of the page headline layout (`base.mean`), so pauses feel the same in every round.

**`schedulePainters`** builds the four painters' lists so that phase order holds and nobody stands idle while there is type to colour.

- Input: `phases[p][bot]` = picture jobs in painting order; `fillers` = letter jobs, then doodle jobs, then the underline, in a seeded order; `starts[bot]`; `parks[bot]`, the existing step-aside point `[width * (0.12 + bot * 0.25), height - 8]` (`JamPoster.jsx:278`); `unit`.
- Output: `lists[bot]` is an ordered list of items, each `{ job }`, `{ park: point }` or `{ wait: cost }`.
- For each phase `p` in order:
  1. Every painter appends its picture jobs for `p` (clock advances by `jobCost` from wherever it is).
  2. `barrier[p] = max` of the four clocks.
  3. Fill the slack. Repeat: order the painters by slack (`barrier[p] - clock`), largest first, ties by painter index; for the first painter in that order for whom some queued filler's `jobCost` from its current position fits in its slack, give it the first such filler in queue order, and start over. Stop when no filler fits any painter.
  4. Every painter whose clock is below `barrier[p]` gets the difference as a wait. If the wait is longer than `3 * unit` (about a second and a half) and the travel to its parking spot costs less than the wait, the painter first travels there (`{ park }`, a curved hop priced like any other) and waits out the rest, so an idle name tag never sits on the picture. After this step every painter's clock equals `barrier[p]` exactly: set it, do not add to it.
- After the last phase, hand out the remaining fillers one by one to the painter with the smallest clock (ties by painter index).
- `makespan = max` clock. `barriers` are the phase end times.

With `phases = []` (headline rounds) the function reduces to "give each filler to the least busy painter", which replaces today's round-robin deal (`JamPoster.jsx:205-222`).

Reviewer run (a throwaway implementation of exactly these rules against the prototype plans with synthetic letter jobs, Appendix A): the rules are implementable as written and give sensible rounds. Mona Lisa on a 362 px stage: barriers at 5.9, 13.9 and 29.1 s of a 32 s round, the twelve letters are coloured between 3 s and 22 s, and the painters wait 3 to 11 s in total each (Momo, who has the least to paint, the most). Snail on a phone: one barrier at 19 s, letters between 11 s and 22 s, under 1 s of waiting each. So a parked bot is a normal sight in the Mona Lisa round, and that is acceptable: each bot only paints its own inks.

**`flattenPainter(items, start, park, unit)`** turns a list into the engine's segments by concatenating `jobSegments` for each `{ job }`, one curved travel segment for each `{ park }`, and one segment `{ from: at, to: at, draw: false, cost }` for each `{ wait }`, then appends the existing step-aside move to `park` (`JamPoster.jsx:278`). A wait shorter than 1e-9 is not emitted, so every segment has a positive cost; the engine divides by it (`JamPoster.jsx:362`). The sum of the costs up to and including the wait that ends phase `p` equals `barriers[p]` (tested).

### 6.4 `src/components/JamPoster.jsx`

Imports (after `JamPoster.jsx:11`): `POSTER_PICTURES`-related helpers from `../data/posterPictures`, the functions above from `../utils/posterPlan` and `../utils/posterStrokes`, and `sheetFullUrl` from `../utils/sheetAssets`. The file keeps exporting only the component (the `react-refresh/only-export-components` rule fails the zero-warning lint otherwise); every helper that tests need lives in the two utility modules.

**Constants.** Keep `HOLD_MS = 9000` and `PACE = 1.75` (`JamPoster.jsx:30-31`); `TRAVEL_BOOST` (`:32`) moves to `posterPlan.js` and is imported. Add `PREPARE_AFTER_S = 4`, `LOAD_TIMEOUT_MS = 12000`, `PROBE_TIMEOUT_MS = 4000`, `SETTLE_MS = 120`, `GLYPH_CELL = 96`, `LETTER_BRUSH = 0.09`, `LETTER_TOUCH = 0.05`.

**Delete** `scribble`, `scribbleTall`, `stripes` and `FILLS` (`JamPoster.jsx:97-137`). Move `seeded` to `posterStrokes.js`.

**`wander`** (`JamPoster.jsx:140-152`): return `[smooth(points, 2)]` so the line is curved.

**`DOODLES`** (`JamPoster.jsx:155-201`): remove the "lightning zigzag" entry (`:186-187`). The other nine are curves or loops and stay.

**Underline** (`JamPoster.jsx:257-264`): replace the two passes (the second is reversed, which is a back-and-forth) with one left-to-right wavy stroke over `[0.02, 0.95]` of the row width that ends in a single small curl of radius `0.07 * size` looping back under itself. Draw it in headline rounds and in the side layout; skip it in the stack layout (no room under the strip).

**`layout()`** (`JamPoster.jsx:60-95`): keep the row logic. Split out `glyphsFor(ctx, rows)` so picture rounds can reuse it, and make each glyph `{ char, x, y, w, h, size, baseline }` with the pen position measured as `measure(text.slice(0, i + 1)).width - measure(text[i]).width` (this includes kerning before the glyph; today's `measure(text.slice(0, i))` does not).

**Letter fill (new).** A module-level `Map` caches the fill of each character, keyed by `char + '|' + fontReady()`, where `fontReady()` is `document.fonts?.check ? document.fonts.check('400 100px Anton') : true`, so a fill computed before the poster face arrived is not reused after it. `glyphsCached(glyphs)` tests the cache with the key for the font state at that moment.

```
glyphFill(char):                                   // the whole body in try/catch; any exception returns null
  scratch canvas (getContext('2d', { willReadFrequently: true })), font 400 96px Anton
  m = measureText(char); canvas = (ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight) + 8) x (ceil(ascent + descent) + 8)
  fillText(char, 4 + m.actualBoundingBoxLeft, 4 + ascent)
  mask = alpha >= 128
  if the mask covers under 8% or over 92% of the canvas, or its distance maximum is under 2: return null   // canvas read-back blocked or blank glyph
  { strokes } = layeredFill(mask, w, h, [LETTER_BRUSH * 96, LETTER_TOUCH * 96],
                            { bleed: 0.011 * 96, spacing: 0.3, rand: seeded(char.codePointAt(0)), touch: { bridge: 3, minLength: 1.5 } })
  if strokes is empty: return null                 // a face too thin for both markers
  return strokes in em units relative to (pen x, baseline): ((x - originX) / 96, (y - baselineY) / 96), width / 96
```

A letter job scales those strokes by the glyph's size and offsets them by `(glyph.x, glyph.baseline)`; stroke width is `max(3, width_em * size)`. Per round, each letter's strokes are reversed with probability 0.5 (direction variety). When `glyphFill` returns `null`, use `boxSpiral(glyphRect, max(4, LETTER_BRUSH * size), rand)`. The `source-atop` mask (`JamPoster.jsx:347`) still keeps colour inside the letter, so overshoot never shows.

Prototype with Anton (stage 362 px): stems are 0.16 to 0.20 em wide (distance maximum 0.078 to 0.099 em; M and W reach 0.12 to 0.134 at the joints). A 0.09 em marker gives two nested laps per stem; the 0.05 em pass adds a few real strokes where the joints of M, W and N leave more than a marker width bare. Reviewer run over 68 characters (A-Z, 0-9, punctuation, lower case, É, ß, a star, an emoji, a CJK character and a full block): the mask covers 26% to 81% of its canvas and the distance maximum is at least 5.2 px, so the 8% / 92% / 2 px guards never misfire on real glyphs. With the touch-up rule above the measured characters end at most 4.0% uncovered (the digits 2 and 4), the default headline about 1%. Total letter path for the default headline: about 9,400 px at 362 px wide and about 14,000 px at 755 px.

**Glyph warm-up (required: the fill is too slow to compute in one task).** Measured with the unoptimised prototype in Chromium (reviewer run reproduces it: 110 ms and 423 ms): the 14 distinct characters of the default headline take about 110 ms on a desktop CPU and about 420 ms at 4x CPU throttling (roughly 8 ms and 30 ms per character). So:

- `warmGlyphs(chars)` is an async function that never rejects and computes the missing characters **one per task**, awaiting `new Promise(resolve => setTimeout(resolve, 0))` between them (plain `setTimeout`, so a faked test clock still drives it; reviewer run: a 14-step chain completes inside `page.clock.runFor(50)`). It checks the cache again before each character, so two overlapping calls do not compute a character twice.
- `start()` paints the base first and, if any character of the round is not cached, holds the round (next paragraph) until `warmGlyphs` resolves. The stage shows the white outlined letters (and the paper, in a picture round) meanwhile.
- The cache is in em units, so a resize never recomputes anything, and a later `start()` is synchronous.
- Reduced motion and the Curator preview use the same path: base first, finished strokes as soon as the glyphs are ready (well under a second).
- At the same moment the next picture starts loading (see "When loading starts"), also call `warmGlyphs` for the next headline's characters and for the characters of the picture message lines, so every later round starts without a wait.

If the implementer makes the fill several times faster (typed arrays instead of maps in `isoLoops`, a precomputed disc for `stamp` and `keepNeeded`), keep the one-character-per-task rule anyway; it costs nothing.

**Holding a round (one mechanism for the warm-up and for resizes).** `state.waiting` is 0 or the token of the `start()` call that is waiting; `state.token` counts `start()` calls; `state.forward` remembers the fast-forward the waiting call was given.

```js
const hold = (token) => { state.waiting = token; host.dataset.waiting = 'true'; };       // CSS hides the tags (section 6.2)
const release = () => { state.waiting = 0; delete host.dataset.waiting; };
```

While `state.waiting` is set, `state.bots` is empty and `tick` does nothing at all (it must not advance `elapsed`, and it must not read the empty plan as "finished"). Only the `start()` call that owns the current token may release the hold, so a second resize or a font arriving in the middle simply supersedes the first wait. Without the `data-waiting` rule the four tags would sit stacked at the stage's top-left corner for the length of the first warm-up, because nothing has positioned them yet.

**Shared letters** (`JamPoster.jsx:212-219`): keep the idea. With probability 0.3 for a tall glyph, pick `split = glyph.y + glyph.h * (0.42 + rand() * 0.16)` and make two jobs with `clipBand(strokes, -Infinity, split)` (`paint: 0`) and `clipBand(strokes, split, Infinity)` (`paint: 1`). The scheduler usually gives the halves to two painters; when one painter gets both they still differ, because they use its two inks. This is the first thing to drop if the work runs long: without it every letter is one job and nothing else changes.

**`plan(view, seed)` becomes `headlineJobs(view, seed)`** (`JamPoster.jsx:203-285`): build letter jobs as above, margin doodles (`:225-239`), freestyle (`:241-255`) and the underline, each as a filler with `paint`, `bulge` and `pause`; then `schedulePainters({ phases: [], fillers, starts, parks, unit: view.mean })`, resolve the fillers' colours, and `flattenPainter`. Returns `{ bots, barriers: [], rate: view.mean * PACE }`. Painter start points are unchanged (`[view.width * (0.15 + i * 0.23), -30]`).

**`pictureJobs(view, round, seed)`** (new):

- `k = view.picture.box.w / scene.w`. Every picture stroke maps to `box.x + x * k`, `box.y + y * k`, width `max(1.4, width * k)`; jobs are `layer: 'fill'`, `picture: true`, colour from `scene.inks`.
- Slow finale: when the scene has more than one phase and the manifest entry has `finale`, every job of the last phase gets `slow: entry.finale`. For the Mona Lisa that is the dark lines and the two eye dabs, which would otherwise flash by in about 2.5 s (32 strokes); at `finale: 3` they take about 5 s.
- Fillers, in this order: letter jobs for the message rows (seeded shuffle); in the side layout, margin doodles beside short rows by today's rule (`JamPoster.jsx:225-239`) with the free width measured to the paper, `gap = box.x - 12 - (row.x + row.width)`; one small freestyle doodle per painter (today's sizes, `JamPoster.jsx:246-253`, with `view.mean`), placed by rejection sampling (12 tries each, skipped if none fits) so its box does not touch the picture box inflated by 6 px; the underline in the side layout. Nothing is ever placed on the paper.
- `schedulePainters({ phases: scene.phases mapped as above, fillers, starts, parks, unit: state.unit })`, then resolve the fillers' colours as in a headline round and `flattenPainter`.
- `rate = clamp(makespan / round.entry.seconds, 0.5 * natural, 2 * natural)` with `natural = state.unit * PACE`.
- Returns `{ bots, barriers, rate }`.

**Engine state** (`JamPoster.jsx:313`): add `n: 0`, `cursor: 0`, `round: { kind: 'headline', index: 0 }`, `rate: 0`, `clock: 0`, `barriers: []`, `unit: 0`, `prepared: false`, `waiting: 0`, `token: 0`, `forward: 0`, `settle: 0`, `broken: false`. `state.seed` is always `7 + state.n`.

**Which pictures this page may show** (module level, read once per page view):

```js
const NO_PICTURES = [];
let pagePicturesMemo = null;
const pagePictures = () => {
  if (!pagePicturesMemo) pagePicturesMemo = selectPosterPictures(
    document.documentElement.getAttribute('data-poster-pictures'), navigator.connection?.saveData === true);
  return pagePicturesMemo;
};
```

Both the render (for the caption variants) and the effect (for the rounds) use `preview ? NO_PICTURES : pagePictures()`. Compute it again inside the effect; do not use the render's variable there. The value has a stable identity and `preview` is already a dependency, so the effect's dependency list stays the primitive pair `[text, preview]` and the `react-hooks/exhaustive-deps` rule has nothing to warn about.

**Picture cache and loading** (module level, shared by every mount):

```js
const pictureCache = new Map();   // id -> { status: 'idle' | 'loading' | 'ready' | 'failed', tries, scene, art, link }
async function loadPicture(entry) {
  // status -> 'loading'; tries += 1
  // Promise.all([entry.load(), entry.art ? loadImage(entry.art) : null, entry.sheetId ? probe(sheetFullUrl(entry.sheetId)) : false])
  //   raced against LOAD_TIMEOUT_MS; probe = fetch(url, { method: 'HEAD' }) with a PROBE_TIMEOUT_MS abort, resolving false on any error
  // scene = decodePicture(module.default); require scene.id === entry.id
  // success -> { status: 'ready', scene, art, link }; any failure or timeout -> status 'failed'
  // never rejects: every path settles the cache entry
}
```

`loadImage` creates `new Image()` with `decoding = 'async'`, resolves on `load` and, where `image.decode` exists, waits for it too (ignoring its rejection), so the first `drawImage` at the start of a round does not decode on the main thread; the image is never attached to the document. A picture may be loaded when its status is `'idle'`, or `'failed'` with `tries < 2` (the single retry). With an empty picture list (preview, Save-Data, the switch) nothing in this paragraph or the next ever runs.

**When loading starts.** In `tick` (`JamPoster.jsx:399-422`), during a headline round: once `state.elapsed >= PREPARE_AFTER_S`, or as soon as the round's painting has finished (very short headlines), and `!state.prepared`, set `prepared = true` and start `loadPicture` for the first entry, searching from `state.cursor` and wrapping once, that may be loaded. If that load fails and the effect is still alive, start the next such entry at once (one chained attempt per round), so a broken picture does not delay the one after it. Because `elapsed` only advances while the poster is on screen, the tab is visible, the demo is not paused and motion is allowed, nothing is fetched otherwise. When a load settles and the effect is still alive, write `host.dataset.pictures = <ready ids joined by spaces>` and update a `links` React state (`{ [id]: boolean }`) so the caption can show the link.

**Round transition** (`JamPoster.jsx:408-414`): replace `state.seed += 1` with:

```js
state.n += 1;
let pick = null;
if (state.n % 2 === 1) {                                   // odd rounds are picture slots
  pick = nextPicture(pictures, state.cursor, entry => pictureCache.get(entry.id)?.status || 'idle');
  if (pick && !fits(pick.entry)) pick = null;              // stage too small right now: skip the slot, keep the cursor
  if (pick) state.cursor = pick.cursor; else state.n += 1; // nothing to show: go straight to the next headline
}
state.round = pick ? { kind: 'picture', entry: pick.entry } : { kind: 'headline', index: (state.n / 2) % headlines.length };
state.seed = 7 + state.n; state.elapsed = 0; state.prepared = false;
```

`fits(entry)` lays out the page headline at the current width and returns `pictureLayout({ width, height: base.height, aspect, words: entry.words, measure }) !== null`. The chosen round is **pinned** in `state.round`, so a resize replays the same content even if another picture finished loading in the meantime.

**`start(fastForward = 0, settle = false)`** (`JamPoster.jsx:381-397`):

```js
const width = host.clientWidth;
if (!width) return;
window.clearTimeout(state.settle);
const token = ++state.token;
state.forward = fastForward;
const base = layout(topCtx, headlines[0], width);
let round = instant() ? { kind: 'headline', index: 0 } : state.round;
let view = null;
if (round.kind === 'picture') {
  const cached = pictureCache.get(round.entry.id);
  const fit = pictureLayout({ width, height: base.height, aspect: cached.scene.w / cached.scene.h, words: round.entry.words, measure });
  if (fit) view = { rows: fit.rows, glyphs: glyphsFor(topCtx, fit.rows), width, height: base.height, mean: <mean row size>, narrow: fit.narrow, picture: { box: fit.box, scene: cached.scene, art: cached.art } };
  else round = { kind: 'headline', index: 0 };          // a resize made the stage too small: page headline for the rest of this round (state.round is untouched)
}
if (!view) { /* today's headline branch, lines 387-389, using headlines[round.index] */ }
view.height = base.height; host.style.height = base.height + 'px';
state.view = view; state.unit = base.mean;
host.dataset.round = round.kind === 'picture' ? round.entry.id : 'headline';
setShown(host.dataset.round);                             // React state for the caption; a no-op when unchanged
paintBase();
tagWidths = tags.current.map(node => node?.offsetWidth || 110);   // `let tagWidths = []` in the effect; one layout read per start(), never per frame
state.bots = []; state.barriers = []; state.clock = 0; state.doneAt = 0;
if (settle) {                                             // called by the ResizeObserver: replay once the width is stable
  hold(token);
  state.settle = window.setTimeout(() => { if (!state.disposed && state.waiting === token) start(fastForward); }, SETTLE_MS);
  return;
}
if (!glyphsCached(view.glyphs)) {
  hold(token);
  warmGlyphs(charsOf(view.glyphs)).then(() => { if (!state.disposed && state.waiting === token) start(fastForward); });
  return;
}
release();
const planned = round.kind === 'picture' ? pictureJobs(view, round, state.seed) : headlineJobs(view, state.seed);
state.bots = planned.bots; state.barriers = planned.barriers; state.rate = planned.rate;
if (instant()) { advance(Infinity); state.elapsed = 0; return; }
if (fastForward > 0 && !advance(fastForward * state.rate)) state.doneAt = performance.now();
```

`measure` is `(text, size) => { topCtx.font = '400 ' + size + 'px ' + FONT; return { width: topCtx.measureText(text).width, cap: topCtx.measureText('H').actualBoundingBoxAscent || size * 0.73 }; }`. `mean` is the average of the rows' sizes.

In `tick`, `advance((delta / 1000) * state.view.mean * PACE)` (`JamPoster.jsx:418`) becomes `advance((delta / 1000) * state.rate)`, and the condition at `JamPoster.jsx:404` gains `&& !state.waiting && !state.broken`.

On effect start, seed `links` and `host.dataset.pictures` from `pictureCache`, because a remount (leaving the homepage and coming back) finds pictures already loaded.

**Resize** (`JamPoster.jsx:435-441`): the observer calls `start(state.waiting ? state.forward : (state.doneAt ? Infinity : state.elapsed), true)`. The base (letters, paper, line art, the visitor's strokes) is repainted at once at the new size; the bots' strokes are replayed once, `SETTLE_MS` after the last resize event. Cleanup clears `state.settle`. Also set `lastWidth = host.clientWidth` inside `begin()`: the observer's first callback arrives after `begin()` when the font is already cached, and with `lastWidth` still 0 (`:435`) it would be mistaken for a resize and hold the very first round for 120 ms.

Why (reviewer run, headless Chromium with software raster, 362 px stage at 2x): replaying the Mona Lisa plan the way `advance` draws it, one canvas stroke per segment, is 8,300 strokes and takes about 80 ms to the next frame on a desktop CPU, about 340 ms at 4x CPU throttle and about 520 ms at 6x; the letters add about 3,000 more. Today's whole plan is roughly 1,400 strokes. A `ResizeObserver` fires on every frame of a window drag, so without the wait a desktop resize during a picture round would stall the page for its whole duration, and a phone rotation would pay the cost twice. With the wait it is one replay per gesture. Most of that time is rasterisation, not script, so a `longtask` observer does not see it; the check in section 10.2 (item 9) therefore tests the one-replay rule itself instead of timing it.

**`paintBase()`** (`JamPoster.jsx:326-353`): after the canvases are sized and before the letters are drawn, when `view.picture` exists:

```js
const { box, art } = view.picture;
fillCtx.globalCompositeOperation = 'source-over';
fillCtx.fillStyle = '#fffdf6';
fillCtx.fillRect(box.x, box.y, box.w, box.h);            // the paper is the mask for picture strokes, and gets the print shadow from CSS
```

then the existing letter loop (`:341-346`), then `source-atop` (`:347`), then on the top canvas:

```js
topCtx.strokeStyle = INK; topCtx.lineWidth = Math.max(1.5, box.w * 0.006);
topCtx.strokeRect(box.x, box.y, box.w, box.h);            // keyline
if (art) { topCtx.imageSmoothingQuality = 'high'; topCtx.drawImage(art, box.x, box.y, box.w, box.h); }   // printed line art, frame and mark
```

and finally the visitor's strokes as today (`:348-352`). The layouts in section 6.3 keep the message rows clear of the paper, and the plan validation in section 3.1 keeps picture strokes on the paper, so neither kind of colour can land on the other's mask.

**`advance(budget)`** (`JamPoster.jsx:355-379`): four changes.

1. Curved travel: when the segment has `ctrl`, the position is `curvePoint(segment.from, segment.ctrl, segment.to, t)`; pause and wait segments leave the cursor where it is.
2. Deterministic interleave: process the budget in steps of at most `QUANTUM` px, and never across a barrier:

   ```js
   let left = budget; let busy = true;
   while (left > 0 && busy) {
     let step = Math.min(left, QUANTUM);
     const barrier = state.barriers.find(time => time > state.clock + 1e-6);
     if (barrier !== undefined) step = Math.min(step, barrier - state.clock);
     busy = false;
     state.bots.forEach((bot) => { /* the existing per-bot loop with `step` as its budget, without the tag update */ });
     state.clock += step; left -= step;
   }
   ```

   Why: today one call paints painter 0's whole budget, then painter 1's, and so on. That is harmless for letters but wrong for a layered picture, where a resize fast-forward would paint painter 0's detail strokes before painter 1's block-in. With barrier-aligned steps no stroke of phase `p + 1` is ever painted before a stroke of phase `p`, live or replayed. Inside one phase the order in which two painters' strokes overlap can differ by up to one step between a live round and a replay, which changes at most a few edge pixels where two colours meet.
3. Tags are positioned once per call, after the loop (a replay runs hundreds of steps), with the flip rule:

   ```js
   state.bots.forEach((bot, index) => {
     const tag = tags.current[index];
     if (!tag) return;
     const w = tagWidths[index];
     const was = tag.dataset.flip === 'true';
     const flip = bot.at[0] + w > state.view.width - (was ? 24 : 0);   // 24 px of hysteresis so a tag does not flutter at the threshold
     if (flip !== was) { if (flip) tag.dataset.flip = 'true'; else delete tag.dataset.flip; }
     tag.style.transform = `translate(${(flip ? bot.at[0] - w : bot.at[0]).toFixed(1)}px, ${bot.at[1].toFixed(1)}px)`;
   });
   ```
4. After the loop, publish the phase for the tests and for frame capture: `const phase = state.barriers.filter(time => time <= state.clock + 1e-6).length;` and, only when it differs from what is there, `host.dataset.phase = String(phase)`. `start()` sets it back to `'0'` together with `state.clock`. Headline rounds have no barriers, so they always read 0. One attribute write per phase change costs nothing and lets the browser checklist time the phases without reaching into the component.

**Safety net.** This is the homepage of a live site and the new code is an order of magnitude more than what it replaces, so two guards make every failure end in a still poster and never in a broken page:

- The body of `start()` runs in `try`/`catch`. If it throws during a picture round, set that picture's cache entry to `{ status: 'failed', tries: 2 }`, set `state.round = { kind: 'headline', index: 0 }` and call `start(0)` once more. If it throws during a headline round (or again), set `state.broken = true` and `host.dataset.error = 'true'`.
- The body of `tick` runs in `try`/`catch`; on an exception set `state.broken = true` and `host.dataset.error = 'true'` and stop requesting frames. The poster keeps whatever is painted.

Nothing is logged. Because a swallowed exception no longer produces a `pageerror`, the browser checklist asserts that `data-error` is absent after every scenario.

**Tags and caption (JSX, `JamPoster.jsx:491-520`).**

- `JamPoster.jsx:495`: key by `bot.id`. `JamPoster.jsx:498`: `<b>{bot.name}<small> the bot</small></b>`. (`specs/bots.md` adds `botLabel()` in `src/utils/botIdentity.js` on another branch; this branch writes the two words literally so it does not depend on that file. After both are merged the literal can be replaced by `botLabel(bot.name)`, which yields the same text.)
- New props and state: `export default function JamPoster({ lines, preview = false, onNavigate })`; `const [shown, setShown] = useState('headline')`; `const [links, setLinks] = useState({})`. The effect's dependency list stays `[text, preview]` (`:489`); `onNavigate` is used only in the click handler.
- Replace the single `<p>` (`:502-506`) with `<div className="jam-captions">` that always contains every variant the page can ever show, so the box has its final height from the first render and never moves when a round changes, when the visitor joins or when a sheet's probe answers. With `pictures = preview ? NO_PICTURES : pagePictures()` the paragraphs are: `headline`; one per painting in `pictures`; one per sheet in `pictures`, with its link; one shared sheet paragraph without a link (only if `pictures` has a sheet); `joined`; and one `joined` paragraph with the link per sheet in `pictures`. With all three pictures that is eight paragraphs.
- Exactly one paragraph is active. When `joined`: the sheet-joined paragraph if the current round is that sheet and `links[id]` is true, else `joined`. Otherwise: for a sheet round, the paragraph with the link if `links[id]` is true, else the one without; for any other round, the paragraph named by `shown`. Inactive paragraphs get `aria-hidden="true"` (CSS hides them with `visibility: hidden`, which also takes their links out of the tab order).
- The words "demo bots" are literal text in this file for every variant; only the phrase after them (`entry.caption`) and the noun come from the manifest.
- The link: `<a className="jam-caption-link" href={'/draw?sheet=' + entry.sheetId} onClick={...}>Color this {entry.noun} yourself <span aria-hidden="true">↗</span></a>`, with the same plain-left-click test as `HeaderLink` (`src/components/CuratedHeader.jsx:10-13`): call `onNavigate(href)` and `preventDefault()`, otherwise let the browser navigate.

Everything else in the component is unchanged: font wait (`:432-433`), `IntersectionObserver` (`:443-444`), reduced-motion listener (`:445-446`), pointer handlers (`:449-475`), and the rest of cleanup (`:477-488`). `motionChanged` already calls `begin()`, and `start()` now falls back to the page headline whenever `instant()` is true.

### 6.5 `src/components/CuratedHeader.jsx`

`CuratedHeader.jsx:52`: `<JamPoster lines={content.title.split('\n')} preview={preview} onNavigate={onNavigate} />`. `onNavigate` is the router's stable `navigate` callback (`src/Router.jsx:68-73`), and it is not an effect dependency, so the animation does not restart.

### 6.6 `src/components/AdminCurator.jsx`

`AdminCurator.jsx:87`: change the literal `'Painting replay'` to `'Live poster'`. No other change; no test or script references the old label.

### 6.7 `src/Router.jsx`

- After `Router.jsx:6` add `import { posterSheetId } from "./data/posterPictures";` (the manifest is already in the entry chunk through `JamPoster`).
- `Router.jsx:117`: add one prop:
  `page = <StudioApp initialLocal initialEvent={event?.id || ""} initialPrompt={dailyInk ? prompt : event?.prompt || ""} initialSheet={posterSheetId(params.get("sheet"))} />;`

The `idea` / `prompt` branch (`Router.jsx:112-113`) is untouched.

### 6.8 `src/App.jsx` (two small hunks)

- `App.jsx:649`: add `initialSheet = ""` to the destructured props.
- After the `applySheet` callback (`App.jsx:10417-10430`) add:

  ```js
  // Homepage poster link (/draw?sheet=<id>): open that library sheet on the private canvas.
  const openedInitialSheet = useRef(false);
  useEffect(() => {
    if (!initialLocal || openedInitialSheet.current || !/^[a-z0-9-]{1,120}$/.test(initialSheet)) return;
    openedInitialSheet.current = true;
    setSheetId(`lib:${initialSheet}`);
    loadSheetImage(`lib:${initialSheet}`);
  }, [initialLocal, initialSheet, loadSheetImage]);
  ```

This is the same pair of calls the picker makes in local mode (`App.jsx:10445-10446`); `lib:` ids load `/coloring-sheets/full/<id>.png?v=2` (`App.jsx:7985-7987`). It does not clear the canvas and nothing is restored automatically (bringing back a draft is a button the visitor presses, `App.jsx:12621-12627`), so nothing the visitor has is destroyed; the visitor can remove the sheet from the existing Coloring sheet panel (`App.jsx:13102-13116`). The local studio never opens the room socket (`App.jsx:10053`, the multiplayer hook is enabled only when `!initialLocal`), so the "clear the sheet on rejoin" branch at `App.jsx:8609-8614` cannot undo it. No new import is needed (`useRef`, `useEffect` are already imported).

### 6.9 The offline generator (committed, not shipped)

`scripts/` is excluded from the Docker build context (`.dockerignore`) and `.mjs` files are not covered by `npm run lint` (it lints only `.js` and `.jsx`; verified: 223 files, none `.mjs`). The generated plan modules are `.js` files under `src/data/` and are linted (section 3.2).

Files: `scripts/poster/build.mjs` (the generator), `scripts/poster/render.mjs` (plan to PNG) and `scripts/poster/raster.mjs`, the raster helpers that only the generator and the tests need. `raster.mjs` imports the shared geometry from `src/utils/posterStrokes.js` and adds:

| Export of `scripts/poster/raster.mjs` | Contract |
|---|---|
| `components(values, w, h, skip)` → `{ labels: Int32Array, regions }` | 4-connected components of equal value; `regions[i] = { id, value, area, x0, y0, x1, y1 }`, `labels` holds `id + 1`. |
| `regionMask(labels, w, region, pad = 2)` → `{ mask, w, h, ox, oy }` | Crops one region with padding. |
| `splitLong(mask, w, h, { brush, rand, ratio = 2.2, target = 1.5, overlap = brush / 2 })` → masks | If the bounding box is at least `8 * brush` long and `long / short >= ratio`, cut it into `max(2, round(long / short / target))` patches with cuts across the long axis. Cut `k` sits at fraction `(k + (rand() - 0.5) * 0.3) / parts` and leans by slope `(rand() - 0.5) * 0.7`. Patches overlap by `overlap` px. Otherwise returns `[mask]`. |
| `thin(mask, w, h)` → `Uint8Array` | Zhang-Suen thinning to a one-pixel skeleton. |
| `tracePaths(skeleton, w, h, minLength = 3)` → paths | Walks the skeleton from end points first, then leftovers; prefers 4-connected steps. |
| `scanTriples(points, width, { minRun = 3, maxStep = 1.2 })` → number | The regression guard for the motion rule, below. |
| `rgbToLab(r, g, b)` | sRGB to CIE Lab (D65). |

**`scanTriples`**: for each axis, split the stroke into runs of consecutive segments within about 20 degrees of that axis (`|d| > 2.75 * |other|`) with the same sign, at least `minRun * width` long. A triple is three consecutive runs that alternate direction while their mean cross-axis positions step the same way by at most `maxStep * width` each time. Prototype: the old `scribble` scores 11, `scribbleTall` 8; all three picture plans score 0 (reviewer run: still 0 with the generator settings changed in review). Concentric loops never score because their cross-axis steps alternate sign.

```
node scripts/poster/build.mjs mona  [--ref scripts/poster/refs/mona-lisa-960.jpg]
node scripts/poster/build.mjs sheet snail|whale [--library <dir>]     # default: $COLORING_LIB or ./coloring-library
node scripts/poster/build.mjs all   [--library <dir>]
node scripts/poster/render.mjs <mona-lisa|snail|whale> [--at 0.45] [--scale 0.352] [--frames] [--trace] [--out file.png]
```

`build.mjs` writes the plan modules and the two `.webp` files, prints per-painter path lengths, coverage, stroke counts, pen-downs per second and byte sizes (raw and gzip), validates every plan with `validatePicturePlan`, and exits non-zero if a budget in section 8 is exceeded. It checks the SHA-256 of each source and warns when it differs from the recorded value:

| Source | SHA-256 |
|---|---|
| Mona Lisa reference (960 x 1431 JPEG) | `5f223c31ba0a477eb7cbe5e5f959d822cbfc46081b19b96498cbd5601d9ac81d` |
| `full/rainbow-shell-snail-coloring-page.png` (1080 x 1400) | `157317f3f8314ac5e6b0bc3b60a009767bbde189fc431052030e60aae40bda5f` |
| `full/happy-whale-splashing-water-coloring-page.png` (1080 x 1400) | `6415e72209c554654e4351b2df8ebbdab295400c5aa68d84faf77882f65d62c3` |

The sheets are read from the production library, which on this machine is `/home/craig/Projects/happypaint/coloring-library` (read-only; never write there). The reviewer checked all three hashes and sizes against the files, and the library index lists both sheets as easy, ages 3-6, `ip: null`.

Where the Mona Lisa reference is now: `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/refs/mona-probe.jpg` (517,340 B). That folder is session scratch and can disappear, so work step 1 (section 11) begins by copying it to `scripts/poster/refs/mona-lisa-960.jpg` and checking the hash. If the file is gone, download the 960 px wide rendition of the Commons file again and compare the hash; if Commons now serves different bytes, record the new hash, regenerate, and let the acceptance checks in section 10.3 decide. Its size, 960 x 1431, is what a 960 px rendition of a 7,479 x 11,146 original would be (960 x 1430.7); the reviewer recalls those as the dimensions of the "C2RMF retouched" photograph on Commons, which would support the author's belief about the origin, but this was not checked online and neither the author nor the reviewer confirmed the file page (open question 2).

`render.mjs` needs no browser: it writes an SVG (paper rectangle, shadow, one round-capped `<polyline>` per stroke clipped to the paper, the line art composited on top for sheets) and rasterises it with sharp. `--at` cuts the timeline at that fraction (phase barriers respected), `--frames` writes a six-frame contact sheet (15, 30, 45, 60, 80, 100%), `--trace` overlays stroke centre lines and start dots for checking the motion.

sharp gotchas found while prototyping: the sheets are black RGB with the drawing in alpha, so read `extractChannel(3)`; resizing a one-channel raw buffer returns three channels unless `.toColourspace('b-w')` is called before `.raw()`.

#### 6.9.1 Coloring sheets

1. **Derive the asset.** Read the alpha channel at 1080 x 1400. Whale only: thicken the lines with a grey dilation (per-pixel maximum over a disc of radius 1.6 px) so they survive phone size (its lines are about 6 px against the snail's 10). Resize to 540 x 700 with Lanczos. Write RGBA (RGB 0, alpha = line) as WebP `{ quality: 50, alphaQuality: 60, effort: 6 }`. The frame and the `drawesome.art` mark are kept.
2. **Find regions** on that 540 x 700 alpha. Line = alpha >= 100. Find the printed frame (outermost rows and columns that are at least 60% line: rows 13 and 685, columns 14 and 525 for the snail; 12 and 685 for the whale) and seal it by marking those four lines as line, because the bottom rule has gaps beside the mark and the page background otherwise leaks into the margin. Label the non-line pixels (`components`); keep regions strictly inside the frame.
3. **Assign painters.** A table of points (540 x 700 pixels, any point inside the region) maps regions to a bot and one of that bot's two inks from `src/data/bots.js` (index 0 or 1). Regions not listed stay paper. The script fails if a point hits no region or two points hit the same one.

   Snail (`rainbow-shell-snail-coloring-page`):

   | Point | Bot, ink | Region |
   |---|---|---|
   | (142, 474) | Fern 1 lime | body |
   | (333, 374) | Fern 0 green | shell centre |
   | (255, 459) | Fern 0 green | small lower wedge |
   | (280, 234) | Pip 0 red | wedge with the heart (upper left) |
   | (327, 305) | Pip 1 orange | wedge with the star (top) |
   | (280, 403) | Pip 0 red | inner wedge |
   | (409, 415) | Pip 0 red | heart (lower right) |
   | (332, 450) | Pip 1 orange | sun |
   | (372, 335) | Momo 0 blue | wedge with the star (right) |
   | (455, 391) | Momo 1 cyan | wedge with the heart (right) |
   | (256, 285) | Momo 1 cyan | heart (upper left) |
   | (380, 474) | Zed 1 purple | wedge with the sun |
   | (240, 349) | Zed 0 pink | left wedge |
   | (348, 257) | Zed 1 purple | star (top) |
   | (418, 318) | Zed 0 pink | star (right) |
   | (63, 396), (179, 399) | Zed 0 pink | cheeks |

   Whale (`happy-whale-splashing-water-coloring-page`):

   | Point | Bot, ink | Region |
   |---|---|---|
   | (218, 643) | Momo 0 blue | sea |
   | (73, 528), (486, 531) | Momo 1 cyan | sea bands left and right |
   | (194, 265), (314, 259) | Momo 1 cyan | drops |
   | (315, 447) | Fern 0 green | whale (body, tail and fin are one region) |
   | (220, 528), (186, 523), (269, 536), (156, 512), (359, 542), (131, 495), (362, 553) | Fern 1 lime | belly stripes |
   | (416, 112), (79, 317) | Zed 0 pink | clouds (top right, left) |
   | (441, 255) | Zed 1 purple | cloud (right) |
   | (124, 121) | Pip 1 orange | sun |
   | (297, 189) | Pip 0 red | spout heart |
   | (212, 469) | Pip 0 red | tongue |

   The sky and the snail's page background stay paper. No two touching regions share an ink.
4. **Fill each region.** `dmax` = the region's distance maximum. Marker: `dmax >= 30 ? 20 : clamp(0.9 * dmax, 6, 14)` (asset px). Two passes for every region: `[brush, max(4, 0.55 * brush)]`; the second only draws where paper still shows. For each patch of `splitLong(mask, { brush })`: `layeredFill(patch, brushes, { bleed: 1.5, spacing: 0.4, touch: { bridge: 3, minLength: 1 } })`. The 1.5 px bleed lets colour run under the printed line (which is drawn on top), so no white halo appears. One job per region, its strokes in the order `layeredFill` returned them, patch after patch. Regions whose `dmax` is under 2.2 are too thin to paint and are skipped.
5. **Order and encode.** Per bot, order jobs by a greedy nearest-neighbour tour from the bot's entry point `[w * (0.15 + 0.23 * bot), -40]` (distance from the pen to a job's first point; after a job the pen is at that job's last point). Convert asset px to plan units (multiply by 2) and encode as in 3.1.

Use one fixed seed per picture for every `rand` in the generator, so a rerun on the same machine writes identical files.

Author's prototype results (stipple touch-ups, `dots: true`): snail 238 strokes, 2,383 points, plan 15.2 KB raw / 4.8 KB gzip, per-painter path (asset px) Pip 2,485, Fern 5,268, Momo 2,520, Zed 2,572; every region at most 2.2% uncovered. Whale 277 strokes, 3,230 points, 20.4 KB / 6.1 KB, Pip 1,743, Fern 6,091, Momo 7,370, Zed 1,992; every region at most 3.5% uncovered except one 31-unit sliver of belly stripe (7%). In those plans 82 of the snail's strokes and 91 of the whale's were shorter than half their own width.

Reviewer run with the touch-up rule specified above (`{ bridge: 3, minLength: 1 }`, no dots), same prototype otherwise: snail **116 strokes**, 2,183 points, 12.9 KB raw / **4.0 KB gzip**, per-painter path Pip 2,328, Fern 5,161, Momo 2,260, Zed 2,473, 3 strokes shorter than half their width, the three worst regions 4.5%, 3.6% and 2.6% uncovered. Whale **160 strokes**, 3,041 points, 18.2 KB / **5.3 KB**, Pip 1,661, Fern 5,804, Momo 7,098, Zed 1,933, 8 short strokes, worst regions 8.2% (the same 31-unit sliver), 4.1% and 3.8%. At a 22 s round no painter puts its pen down more than 5 times a second. The finished pages were viewed at full and phone size: the extra bare paper reads as small marker gaps inside the shapes, and no region looks unfinished (Appendix A). `scanTriples` is 0 for every stroke of both, before and after the change. Painters with less picture work colour most of the type, which evens the round out. Line-art sizes at WebP alpha quality 60: 12,614 B and 17,370 B (lossless would be 30,898 B and 51,258 B; at 3x zoom the mark and lines are indistinguishable).

Payload per sheet, plan plus image: snail about 16.6 KB, whale about 22.7 KB. The whale is a little over the owner's "about 20 KB" aim because its image is the larger one; alpha quality 50 would bring the image to 16,274 B (reviewer run) if the owner wants it under.

#### 6.9.2 Mona Lisa

Working grid: the reference resized to **336 x 500** (Lanczos, exact fit). "Grid px" below; plan units are grid px times 2.

1. **Colour space.** Convert sRGB to CIE Lab (D65).
2. **Target map.** Two blurred copies (sharp `blur(sigma)`): sigma 1.3 inside the detail areas, sigma 2.6 elsewhere. Detail areas are two ellipses in normalised coordinates `[cx, cy, rx, ry]`: face `[0.455, 0.265, 0.15, 0.125]`, hands `[0.42, 0.81, 0.24, 0.10]`.
3. **Classify** every pixel to the nearest reference colour (plain squared Lab distance), then take the ink for the pixel's zone. Zones: `hair` inside the ellipse `[0.47, 0.30, 0.27, 0.235]`; otherwise `far` above `y = 0.43 * H`; otherwise `near`.

   | Reference Lab | hair | far | near |
   |---|---|---|---|
   | (4, 6, -10) | Z2 | Z2 | Z2 |
   | (8, 10, -12) | Z2 | Z2 | Z2 |
   | (10, 10, -5) | Z1 | F3 | F3 |
   | (17, 9, -5) | Z1 | F2 | F2 |
   | (17, 12, 5) | Z1 | F2 | F2 |
   | (25, 9, 11) | Z0 | F1 | F1 |
   | (32, 14, 24) | P3 | P2 | P2 |
   | (44, 11, 34) | P1 | P1 | P1 |
   | (58, 9, 45) | P4 | P4 | P4 |
   | (75, 3, 50) | P0 | P0 | P0 |
   | (37, -7, 14) | M2 | M2 | F1 |
   | (47, -9, 20) | M1 | M1 | F0 |
   | (56, -11, 27) | M0 | M0 | F0 |

   Inks, each owned by one bot (its own family):

   | Key | Colour | Bot | Role |
   |---|---|---|---|
   | P0 | `#ffdc9c` | Pip | skin light |
   | P4 | `#ffbb5c` | Pip | skin shade |
   | P1 | `#ff9f1c` | Pip | Pip's orange: sleeves, warm lights |
   | P2 | `#e7472d` | Pip | Pip's vermilion: sleeve shadow, earth |
   | P3 | `#a93a22` | Pip | dark sienna: hair edge by the face |
   | F0 | `#a4dd3c` | Fern | Fern's lime: near landscape lights |
   | F1 | `#22b07a` | Fern | Fern's green: dress lights, landscape |
   | F2 | `#16865a` | Fern | deep green: dress |
   | F3 | `#0d5540` | Fern | darkest green: dress folds |
   | M0 | `#bfecf3` | Momo | pale sky |
   | M1 | `#4fd4e6` | Momo | Momo's cyan: haze, water |
   | M2 | `#3d8bf2` | Momo | Momo's blue: far mountains |
   | Z0 | `#8f5bf0` | Zed | Zed's purple: hair lights |
   | Z1 | `#5b34c0` | Zed | deep purple: hair and veil |
   | Z2 | `#2d1668` | Zed | dark violet: deepest shadows and all detail lines |
   | Z3 | `#ff5fa2` | Zed | Zed's pink: the lips |

   The result is a pop-art rendition in the bots' colours: peach face, purple hair, green dress with violet shadows, cyan sky over blue mountains, orange and vermilion sleeves and earth.
4. **Clean.** Two passes of a 3 x 3 majority vote (a pixel changes only to a value with at least two more votes than its own). Then fold every 4-connected component under 12 px (under 4 px inside the detail areas) into its most common neighbour.
5. **Paint in three phases against a simulated sheet.** Keep a `canvas` grid (ink index per pixel, -1 = bare paper). For phase `p` with marker `[28, 13, 6][p]` grid px, `bleed = 0.16 * brush`, minimum region area `[200, 50, 14][p]`:
   - For every component of the target map with at least the minimum area (in phase 2 also skip components under 60 px outside the detail areas): compute `need` = its pixels whose `canvas` value differs from the target; skip if `need` has fewer than half the minimum area.
   - For each patch of `splitLong(mask, { brush })`: `contourFill(patch, brush, { bleed })`; in phases 1 and 2 pass the result through `keepNeeded(..., need, brush, { bridge: [0, 4, 6][p], minLength: [0, 0.6, 1][p] * brush, dots: false })`. (The author's draft used `bridge: 2` then `0` and `dots: true` in phase 2, which produced the stippling described in section 6.1. A longer bridge only makes the pen stay down across pixels that already have this region's own colour, so it is free.)
   - One job per component per phase. After the whole phase, `stamp` every stroke into `canvas`.

   Each phase therefore paints only final colours in their final places: the big marker covers the interiors of big shapes, the medium marker the narrower shapes and the rims, the fine marker what is left in the face and hands.
6. **Touch-up** (part of phase 2): label the pixels that are still bare; for each component of at least 14 px, `thin` it, `tracePaths` with a minimum length of 2 (not the default 3), `smooth(resample(path, 2.5), 1)`, and paint that centre line with the 6 px marker in the majority target ink under it. This closes thin seams. Each path is its own single-stroke job for the bot that owns the ink.
7. **Lines** (phase 3, Zed only). On the Lab L channel: `valley = L(blur 1.98) - L(blur 0.9)`. Mark pixels with `valley > 3.2` inside the detail areas or `> 7.5` elsewhere. `thin`, `tracePaths` (minimum 5 px), `smooth(resample(path, 2.2), 2)`, drop paths under 6 px. Marker 2.4 grid px in Z2. A path whose midpoint lies within `|x / W - 0.447| < 0.05` and `|y / H - 0.327| < 0.012` (the mouth) is drawn in Z3 at 3.0 grid px instead. One single-stroke job per path.
8. **Eyes** (phase 3, Zed only; added in review). The valley tracing turns each eye into three horizontal lines (brow fold, upper lid, lower lid) and no iris, so the finished face looks asleep and the picture loses its best-known feature. Add two dabs in Z2, marker 5 grid px, each a two-point stroke from `(x, y)` to `(x + 0.5, y)`, at the normalised centres `(0.402, 0.233)` and `(0.506, 0.233)`, which are grid px (135.1, 116.5) and (170.0, 116.5): the reviewer read the iris centres off the reference at the working grid and checked the result on the rendered plan (Appendix A, `face-ref.png`, `face-monaE.png`). Each dab is its own job.
9. **Order.** Per bot and phase, a greedy nearest-neighbour tour over jobs from the bot's last position (entry point `[W * (0.15 + 0.23 * bot), -20]`); a single-stroke job may be reversed if its far end is nearer. The two eye jobs are not part of the tour: they are appended after it, left eye then right eye, so dotting the eyes is the last thing that happens in the picture.
10. **Encode** with coordinates and widths multiplied by 2 and rounded.

Author's prototype results (seed `20261123`, stipple touch-ups, no eyes): 1,003 strokes, 9,304 points, **56.2 KB raw, 15.4 KB gzip**. Uncovered paper 40% after block-in, 16% after shapes, 0.6% at the end. Per-painter path per phase in grid px: Pip 672 / 1,678 / 4,455 / 0, Fern 827 / 2,703 / 5,320 / 0, Momo 1,901 / 1,925 / 1,951 / 0, Zed 2,012 / 1,567 / 2,071 / 902 (shares of the total: 24%, 32%, 21%, 23%). Phase barriers fall at 18%, 42%, 91% and 100% of the picture timeline. `scanTriples` is 0 for every stroke. At a 32 s target the marker moves at about 250 px/s on a phone and 330 px/s on desktop, against a natural letter pace of 210 and 333. In that plan Fern alone has 321 strokes in the detail phase, about 20 pen-downs a second, about 80 of them shorter than half the marker's width.

Reviewer run with the settings specified above (longer bridges, no dots, the two eye dabs), same prototype otherwise: **622 strokes**, 9,602 points, **54.0 KB raw, 14.0 KB gzip**. Uncovered paper 40% after block-in, 17% after shapes, 0.8% at the end. 17 strokes (2.7%) are shorter than half their width. Per-painter path per phase in grid px: Pip 672 / 1,636 / 4,518 / 0, Fern 827 / 2,745 / 5,955 / 0, Momo 1,901 / 1,956 / 2,058 / 0, Zed 2,012 / 1,544 / 2,172 / 923. `scanTriples` is still 0 for every stroke. With `finale: 3` the phases take about 5, 7, 15 and 5 s of a 32 s round, and the busiest painter in the busiest phase puts its pen down about 13 times a second (Pip, detail phase), about 6 times a second in the finale. The finished picture was compared with the author's at full and phone size: same likeness, and the eyes now read as open (Appendix A).

The exact numbers will shift a little with the implementer's code and libvips version, and because the committed generator groups strokes into one job per region where the prototype ordered single strokes. The committed output is the source of truth; the acceptance checks in section 10.3 decide whether a regenerated plan is good.

---

## 7. Safety, moderation, privacy and honesty

| Rule | How it is met |
|---|---|
| 1. Anonymous-first, env-gated | Nothing here reads accounts or cloud config. The poster, the pictures and `/draw?sheet=` work with PocketBase unset. The only env var defaults to "on" and can only remove pictures. |
| 2. No fake people, no fake counts | The bots exist only on the homepage canvas; they are not in any room, list or count (no server code involved). Every cursor tag now reads "<name> the bot", the same visible name the room bots carry, and the flip rule keeps those words on screen at the right edge of a phone; every caption variant, including the joined one that today drops the label (`JamPoster.jsx:504`), says "demo bots". The Mona Lisa caption says it is the bots' own painting, so nothing poses as community artwork. |
| 3. Kid safety, bots never write | The poster type is the page's own lettering, printed by the page and only coloured by the bots. Doodles are the existing shapes (no glyphs). The Mona Lisa lines are traced from the painting's shading, not text. Content: a 500-year-old portrait and two toddler-level coloring pages (index: difficulty easy, ages 3-6, `ip: null`, both viewed in full). No contact between people is created. |
| 4. Data under `DATA_DIR`, deletion lists | No store of any kind is added, on the server or in the browser. The visitor's strokes on the poster stay in memory as today. |
| 5. No secrets, no money | Only public static data. Nothing is sold; the caption link leads to the free private canvas. |
| 6. Server imports, env plumbing | `server/posterSwitch.js` imports nothing. `POSTER_PICTURES` is added to `.env.example` and `docker-compose.yml`. Shared data lives in `src/data` and `src/utils` with explicit `.js` extensions. |
| 7. Lint, build, phone first | New `.js`/`.jsx` files pass the zero-warning lint; layouts were designed at 362 x 416 first; the one new control (the caption link) is in the caption on every tier with a 31 px tall hit area. |
| 8. New modules, small hooks | Logic is in new modules (`posterStrokes.js`, `posterPlan.js`, `posterPictures.js`, three plan modules, `server/posterSwitch.js`); the two giant files get four small hunks in total: `src/App.jsx` one prop and a seven-line effect, `server.js` one import and one changed line (section 11). |
| 9. Shared bot identity | Names, tag colours and inks come from `src/data/bots.js`; the sheet plans use exactly those inks (tested), each bot's two base inks are in its Mona Lisa family (tested), and the tag label is the room bots' label. |
| 10. Truthful pages | Copy notes in section 12, written to agree with the copy notes of `specs/bots.md`, which rewrites two of the same sentences. |
| 11. Deployable | Fails closed everywhere (including a `try`/`catch` safety net around the new engine), bounded payloads, a runtime kill switch, one replay per resize gesture. |

Rights. The Mona Lisa is in the public domain; the site ships derived stroke coordinates, not the photograph. The two sheets are the owner's own (AGENTS.md), chosen by hand, and carry the site's own mark. Neither picture set is chosen dynamically, so the third-party characters elsewhere in the library can never reach the homepage.

Abuse cases.

- **Crafted `/draw?sheet=` links.** Only the two allowlisted ids pass `posterSheetId`; the studio effect re-checks the shape. Anything else opens the normal private canvas. The parameter never reaches the server.
- **`POSTER_PICTURES` injection.** Only `[a-z0-9,-]` survives; the value is an operator setting, not user input.
- **Visitor scribbles something rude on the poster.** Unchanged from today: memory only, visible to nobody else, gone on reload.
- **Hot-linking the line art.** Two small files of the owner's own art with the site mark on them; no mitigation needed.

Accessibility. Canvases stay `aria-hidden`; the caption describes what is being painted. Reduced motion shows a still poster. The pause button remains. Hidden caption variants are out of the accessibility tree and tab order. The link has a visible focus ring.

---

## 8. Budgets and failure modes

### Budgets (the generator and the tests enforce the byte limits)

| Item | Budget | Prototype |
|---|---|---|
| Mona Lisa plan module | 20 KB gzip, 64 KB raw | 14.0 KB, 54.0 KB (reviewer run; author's draft 15.4 KB, 56.2 KB) |
| Each sheet plan module | 8 KB gzip | 4.0 KB, 5.3 KB (reviewer run; author's draft 4.8 KB, 6.1 KB) |
| Each line-art image | 20 KB (25 KB if the 720 x 933 fallback in 3.3 is used) | 12.6 KB, 17.4 KB |
| Strokes shorter than half their own width, per plan | 8% of the plan's strokes | Mona Lisa 2.7%, snail 2.6%, whale 5.0% (reviewer run; author's draft 20%, 34%, 33%) |
| Pen-downs per second, any painter in any phase, counted over the time that painter is busy, at the target duration | 16 | Mona Lisa 13 (Pip, detail phase), 6 (finale); sheets under 5 (reviewer run; author's draft 17 to 21 in the detail phase) |
| Picture stroke overshoot past the paper, half width included | 3% of `w` (validation, section 3.1) | Mona Lisa 1.5%, sheets 0 (reviewer run) |
| Entry chunk growth (JS, gzip) | 8 KB over the baseline of 68,781 B (`dist/assets/index-*.js` built from `1e8e26b`: 215,192 B raw) | not built; the author estimated 4 to 5 KB, the reviewer expects 6 to 8 KB |
| Requests added to first paint | 0 | everything is fetched after 4 s of watched painting |
| Stroke replays per resize gesture | 1, `SETTLE_MS` after the last resize event | the Mona Lisa plan alone is 8,300 canvas strokes: about 80 ms to the next frame on a desktop CPU, 340 ms at 4x throttle (reviewer run, headless Chromium, software raster); the letters add about 3,000 strokes |
| Longest main-thread task caused by the poster, 4x CPU throttle | 50 ms | glyph fills run one character per task: about 30 ms each at 4x throttle (unoptimised), cached for the page lifetime |
| Delay before the bots start once the font is ready, 4x CPU throttle | 0.6 s | about 0.45 s for the default headline's 14 characters; later rounds are pre-warmed |
| Round 0 painting time | 16 to 24 s at 390 and 1280 px | estimate 18 s and 16 s; tune `PACE` if outside |
| Mona Lisa painting time | 28 to 36 s | target 32 s by construction (`rate = makespan / seconds`) |
| Sheet painting time | 19 to 25 s | target 22 s |
| Hold / fade | 9 s / 0.52 s (unchanged) | |
| Picture load timeout / sheet probe timeout | 12 s / 4 s | |
| Plan validation caps | 24 inks, 1,500 jobs, 3,000 strokes, 20,000 points | Mona Lisa: 16 inks, about 620 strokes in fewer jobs, 9,602 points |

There are no rate limits because there is no API: the feature adds five cacheable static files.

How the percentages above were counted for the author's draft, on the encoded plans: Mona Lisa 197 of 1,003 strokes, snail 82 of 238, whale 91 of 277 were shorter than half their own width.

### Failure modes

| Situation | Behaviour |
|---|---|
| Picture still loading when its slot arrives | The slot is skipped; the same picture is shown at the next picture slot. |
| Plan chunk 404, network error, or timeout | Picture passed over, the next one loads at once; one retry in a later round; then dropped for the page view. |
| Plan fails validation or has the wrong `id` / `v` | Same as a failed load. |
| Line-art image fails or cannot be decoded | That sheet is skipped (a sheet never plays without its lines). |
| Sheet probe fails | The round plays; the caption has no link. |
| Coloring library not mounted | Probe is 404, so no link. Pictures still play (their assets are in the build). |
| Canvas read-back blocked (strict privacy modes) | Letters use the `boxSpiral` fallback; pictures are unaffected. |
| Font not loaded within 1.8 s | As today the round starts in a fallback face; letter fills are cached per font state and recomputed once Anton is in. |
| Stage too small for a picture | The picture slot is skipped and the next headline plays; the picture keeps its place in the order. If a resize causes it mid-round, the rest of that round shows the page headline. |
| An exception in the new planning or painting code | In a picture round: that picture is dropped for the page view and the page headline plays. Anywhere else: the poster stops where it is, sets `data-error` on the stage and stops requesting frames. No error reaches the page. |
| Tab hidden, poster off screen, paused | Nothing advances and nothing is fetched. |
| Resize or rotation mid-round | The base is repainted at once; 120 ms after the last resize event the same round is replayed with the same seed to the same elapsed time at the new size. Phase order is always kept. Which painter colours which letter is decided by the scheduler from costs at that size, so after a change of proportions (above all a rotation, which also switches between the stack and side layouts) some letters can come back in another bot's ink. That is accepted. |
| A font arrives after the 1.8 s wait and the stage is resized before the round ends | `start()` lays the round out again in Anton, finds the fills for the new font state missing, warms them and replays; the round is held for well under a second. |
| `prefers-reduced-motion` switched on mid-round | The poster snaps to the finished page headline. |
| `Save-Data`, `POSTER_PICTURES=off` | Headline rotation only; no picture requests. |
| Old client bundle | Old behaviour; ignores the attribute and the new files. |
| Server restart or redeploy | No state. A tab opened before a deploy may fail to load a renamed chunk and simply keeps rotating headlines. |
| Server rolled back to the previous image | The previous bundle is served; the feature is gone. `.env` may keep `POSTER_PICTURES`; it is ignored. |
| `POSTER_PICTURES=off`, but the visitor opens `/index.html` or is offline on the service worker's stored shell | The attribute is missing, so pictures are enabled for that page view (section 5.2). Offline, the sheets still cannot play because their images are not cached; the Mona Lisa can if its chunk was cached earlier. |

### Risks the reviewer wants named (none blocks the work)

1. **The motion has only been judged from still frames.** The prototype renders finished pictures and progress frames, not animation. The review removed the two things that were measurably wrong (stippling, a full replay per resize event) and slowed the finale, but whether 32 seconds of four cursors reads as "special" is decided by the screen captures in section 10.3. The knobs, in the order to reach for them: `seconds` and `finale` in the manifest, the `keepNeeded` bridges in 6.9.2, `PACE`.
2. **The Mona Lisa's detail phase is busy.** About 15 s in which Pip and Fern each make eleven to thirteen short strokes a second while Momo and Zed have a third as much to do and wait at the bottom edge between phases (3 to 11 s of waiting per bot over the round). If it reads as frantic, raise the phase 2 minimum areas in 6.9.2 before touching the engine.
3. **Low-end phones.** The glyph warm-up (one character per task) and the one-replay-per-gesture rule bound the worst cases, but the numbers were taken in headless Chromium on a desktop CPU with emulated throttling, not on a real budget phone. Check one before the deploy if one is at hand; the kill switch is the fallback.
4. **Soft line art at 1024 px on 2x screens** (section 2.2), with the 720 x 933 fallback in 3.3.
5. **Size.** About 1,300 lines of new shipped code and 900 of generator behind one component on the most visited page. The safety net and the switch make a failure cheap, not impossible.

---

## 9. Env and config

| Name | Where | Default | Values | Notes |
|---|---|---|---|---|
| `POSTER_PICTURES` | server runtime (`server/posterSwitch.js`) | empty = all pictures on | empty / `on`; `off`; or a comma list of `mona-lisa`, `snail`, `whale` | On by default because the owner wants the feature live. Change it in the compose `.env` and recreate the app container; no rebuild. Must be passed through in `docker-compose.yml`. |
| `COLORING_LIB` | generator script only | `./coloring-library` | path | Existing convention of the library scripts (`scripts/regen-thumbs.mjs:27`). Not read by the server. |

No `VITE_` variables, no Dockerfile change, no Curator setting.

---

## 10. Test plan

Use `export TMPDIR=<scratch>`, `AI_COLORING_ENABLED=false`, `OPENROUTER_API_KEY=` for anything that spawns the server (the repo `.env` otherwise arms AI in child servers). For the same reason pass `POSTER_PICTURES` explicitly in every spawn, as an empty string when the default is wanted: `server.js:70-85` fills any variable that is undefined from the repo `.env`, and an empty string counts as set. Port 8787 on this machine is live production: never point a test at it.

Baselines to record before the first code change, on a build of `1e8e26b` (the reviewer's values in brackets): gzip size of `dist/assets/index-*.js` (68,781 B); at 390 x 844 the primary button's box (y 782 to 842) and the caption paragraph's height (45 px); at 320 px the caption paragraph's height (68 px).

### 10.1 Unit tests (`node --test test/poster-*.test.mjs`)

`test/harness/` is a WebSocket room harness; this feature has no room or socket behaviour, so the harness is not used. That is deliberate.

**`test/poster-strokes.test.mjs`** (pure geometry; items 9, 10 and the detector in 8 and 12 import from `scripts/poster/raster.mjs`, the rest from `src/utils/posterStrokes.js`):

1. `distanceField`: a 10 x 10 square inside a 20 x 20 grid has maximum 4.5; outside pixels are 0; a mask touching the grid edge still gets a finite field.
2. `isoLoops`: a disc of radius 12 at level 4 gives one closed loop whose points are within 0.75 px of radius 8; a ring gives two loops; no loop has fewer than 3 points.
3. `contourFill` coverage with `brush: 8, bleed: 1` on a 100 x 100 grid: stamping the returned strokes covers at least 99% of a disc (radius 30) and of a ring (radii 20 and 38), 95% of a 40 x 12 bar, 96% of an L with 20 px arms and 88% of a five-pointed star (radii 42 and 17), and paints no pixel farther than `bleed + 1.5` px outside the mask. (Reviewer run on the prototype: 100, 100, 97.5, 99.0 and 92.4%. The author's draft asked for 97% with no bleed, which the algorithm does not reach: with `bleed: 0` the bar is 83 to 89% covered and the star 79 to 84%, because a round marker held half a width inside a sharp corner cannot fill it. Every real caller passes a bleed.)
4. `contourFill` returns `[]` when the region is thinner than the marker.
5. `layeredFill` with `[10, 5]`, `bleed: 1.5` and the default touch-up rule, for the same five shapes and eight seeds: `bare` is at most 3% (reviewer run: at most 1.9%, the star); no stroke of the second pass is shorter than 5 px, one width of that pass's marker (reviewer run: shortest 7.0 px); a 60 x 2 sliver, too thin for both markers, returns no strokes.
6. `keepNeeded`: empty `need` returns `[]`; full `need` keeps the total length within 1%; with `dots: false` no returned stroke is shorter than `minLength`.
7. Determinism: the same seed gives deep-equal output; a different seed changes the start point or direction.
8. Motion guard: `scanTriples` is 0 for every stroke of `contourFill` on 120 x 40 and 40 x 120 rectangles, and greater than 0 for a hand-built 6-row zigzag (positive control).
9. `splitLong`: a 200 x 40 bar with brush 10 gives at least 3 patches whose union is the mask; a 50 x 40 block is returned whole.
10. `thin` + `tracePaths`: a 3 px thick L gives one path within 10% of the centre-line length.
11. `clipBand`: every returned point lies in the band; total length is at most the input length.
12. `boxSpiral`: stays inside the rectangle; `scanTriples` is 0.

**`test/poster-plan.test.mjs`** (planning and the committed data):

1. `validatePicturePlan` accepts all three committed plans (loaded through `POSTER_PICTURES[i].load()`) and rejects: wrong `v`, three bots, a non-integer, an unknown top-level key, a point whose marker reaches more than 3% of `w` past the paper, more than 20,000 points, a malformed ink.
2. Byte budgets: gzip of each plan module file and the size of each `.webp` are within section 8; both images are 540 x 700 with an alpha channel (sharp metadata).
3. Mona Lisa: four phases; every ink index is used by exactly one bot; `BOTS[b].inks` (both) are among the inks bot `b` uses; each bot paints at least 12% of the total stroke length; `scanTriples` is 0 for every stroke; the last two strokes of Zed's last phase are the eye dabs, within 2 plan units of (270, 233) and (340, 233).
4. Sheets: exactly one phase; every ink used by bot `b` is one of `BOTS[b].inks` from `src/data/bots.js`; every point lies inside the page; `scanTriples` is 0.
5. No stippling, for all three plans: at most 8% of the strokes are shorter than half their own width; and with the manifest's `seconds` and `finale`, costs computed as in section 6.3 (travel divided by `TRAVEL_BOOST`), no painter in any phase averages more than 16 pen-downs a second over the time it is busy.
6. `jobCost` agrees with `jobSegments`: for 50 seeded random jobs and start points (some with `slow`, some with one-point strokes, some with hops shorter and longer than `0.6 * unit`), `jobCost(at, job, unit).cost` equals the sum of `jobSegments(at, job, unit)` costs to within 1e-9, and `end` is the last point.
7. `schedulePainters` and `flattenPainter` together, synthetic input with three phases and ten fillers: for every painter, the running sum of the flattened segment costs at the end of the wait that closes phase `p` equals `barriers[p]` to within 1e-6; no draw segment of a phase `p + 1` picture job starts before `barriers[p]`; each filler is placed exactly once; `makespan >= barriers[barriers.length - 1]`; same input gives the same output; a painter whose wait is longer than `3 * unit` has a park item before it.
8. `schedulePainters` with no phases balances fillers (largest painter total minus smallest is at most the largest single filler cost).
9. `pictureLayout` with a fake `measure` built from the real Anton metrics (`width = table[text] * size / 100` with `PAINT WITH US.` 554, `COLOR WITH US.` 579, `PAINT` 208, `COLOR` 233, `WITH` 184, `US.` 116; `cap = 0.86 * size`). It reproduces the table in section 2.2 to within 1 px: 362 x 416 gives a 226 x 336 Mona Lisa box and 62 px type, and a 261 x 339 sheet box and 59 px type; 755 x 457 gives 294 x 438 with rows 135, 140, 140, and 338 x 438 with rows 125, 145, 145. For stages 292 x 333, 362 x 416, 441 x 504, 604 x 693, 755 x 457, 840 x 508 and both aspects: the box is inside the stage with at least 4 px to spare, never wider than half a wide stage, rows do not intersect the box inflated by 10 px, rows stay inside the stage. A 300 x 120 stage and a 362 x 176 stage (a one-word title on a phone) return `null`.
10. `nextPicture`: all ready gives mona-lisa, snail, whale, mona-lisa; first `'loading'` or `'idle'` gives `null` without moving the cursor; a `'failed'` entry is passed over and the next ready one is returned; all failed gives `null`; empty list gives `null`.
11. `travel` / `curvePoint`: end points exact; the control point is at most 0.35 of the hop length from the chord; the step from `t = 0.45` to `0.55` is longer than from `0` to `0.1` (eased).
12. `selectPosterPictures`: `null` gives all three; `'off'` gives none; `''` gives none; `'snail,whale'` gives those two in manifest order; `saveData` true gives none. `posterSheetId` passes the two ids and returns `''` for `'../x'`, `''` and `null`.

**`test/poster-switch.test.mjs`**: `posterPicturesAttr` for `undefined`, `''`, `'on'`, `'OFF'`, `'snail, whale'`, `'<script>'` (gives `off`), a 9-item list (truncated to 8); `applyPosterSwitch` leaves the HTML byte-identical when on and adds exactly one attribute to `<html lang="en">` otherwise.

Existing suites that must still pass: `node --test test/curator-content.test.mjs`, `node scripts/curator-server-verify.mjs`, `node scripts/curator-built-ui-verify.mjs`, `node scripts/discovery-seo-verify.mjs`, `node scripts/seo-verify.mjs`, `SHOTS=<scratch> node scripts/nav-verify.mjs` (the last one clicks near the bottom of the homepage and may draw a dot on the poster; that must stay harmless). Plus `npm run lint`, `npm run build`, `node --check server.js`.

### 10.2 Browser checklist (`scripts/poster-verify.mjs`, Playwright, built `dist/`)

Spawn `node server.js` on port 9271 (no script or spec in this repository uses it) with a scratch `DATA_DIR`, `PB_URL=''` and `POCKETBASE_URL=''` (the unconfigured anonymous path is the default for the whole run), `POSTER_PICTURES=''`, `STRIPE_CHECKOUT_ENABLED=false`, `AI_COLORING_ENABLED=false`, `OPENROUTER_API_KEY=''`, and optionally `COLORING_DIR=/home/craig/Projects/happypaint/coloring-library` (read-only). Run every numbered item at **375 x 812** and at **1280 x 800** unless it names a size; save the named frames for the human review in 10.3. After every scenario assert that the stage has no `data-error` attribute and that no `pageerror` fired.

Use Playwright's clock to move through rounds quickly. What the reviewer checked with Playwright 1.61.1 in this repository (Appendix A, `clock.mjs`): after `page.clock.install()` time still flows normally; `pauseAt(t)` stops timers, `requestAnimationFrame` and `performance.now()`; `runFor(ms)` then fires animation frames every 16 ms of fake time (62 frames for 1,000 ms, in about 0.3 s of real time) and a chain of fourteen `setTimeout(0)` calls completes inside `runFor(50)`; a real `fetch`, a real dynamic `import()` and `page.waitForFunction` all still work while the clock is paused. So: install the clock before navigating, let the page load in real time, pause, then alternate `runFor` with `waitForFunction` on the stage's `data-pictures` attribute before running the clock past a headline round. `pauseAt` jumps the clock forward to the given time; the poster caps a frame's time step at 50 ms (`JamPoster.jsx:402`), so a jump of a second costs nothing, but do not jump by more than the 9 s hold while a finished round is on screen.

1. Load `/`. Exactly one `<h1>`; `document.querySelectorAll('.jam-masthead img').length === 0`; no `pageerror`; `scrollWidth <= innerWidth`.
2. Round 0: `.jam-poster-stage[data-round="headline"]`; four `.jam-tag` whose `textContent` is `Pip the bot`, `Fern the bot`, `Momo the bot`, `Zed the bot`; the visible caption `innerText` contains "demo bots". No request to `/media/poster/` and no plan chunk has been made in the first 3 s of fake time. Save frames `r0-50`, `r0-100`.
3. Finished round 0: among opaque pixels of the fill canvas, at most 4% are still paper colour (letters are covered). Painting took 16 to 24 s of fake time.
4. Record the stage height `H0` and the caption box height `C0`. `C0` equals the baseline recorded before the change. At **390 x 844** the primary button's bottom edge is still at or above 844.
5. After 4 s of painting, `data-pictures` comes to contain `mona-lisa`. Run to the next round: `data-round="mona-lisa"`; stage height equals `H0` and caption height equals `C0` (within 0.5 px); the caption reads "...demo bots painting their own Mona Lisa..."; the pixel at the centre of the picture box on the fill canvas is opaque. Save frames at 18% and 45% of the round, at the moment `data-phase` becomes 3, and at the end (`mona-18`, `mona-45`, `mona-90`, `mona-100`). At 100%, at least 97% of sampled pixels inside the picture box are not paper colour. Painting took 28 to 36 s; `data-phase` went 0, 1, 2, 3 in order; and the last phase (from `data-phase="3"` to the end of painting) took at least 4 s.
6. Next round is `headline`; then `snail`: heights unchanged; the top canvas has dark line-art pixels inside the picture box; caption contains "demo bots coloring one of our pages". If `HEAD /coloring-sheets/full/rainbow-shell-snail-coloring-page.png?v=2` is 200 the link "Color this snail yourself" is present, visible and has `href="/draw?sheet=rainbow-shell-snail-coloring-page"`; otherwise no visible link exists and the caption ends "Grab a marker and join in." In both cases the caption height is still `C0`. Save `snail-55`, `snail-100`. At 100%, nothing but the printed lines is on the paper: every non-transparent top-canvas pixel inside the picture box, keyline included, is near black. Then `headline`, then `whale` (`whale-100`).
7. Tags stay readable, at 375 x 812: sample every 250 ms of fake time through round 0 and the Mona Lisa round; for every visible tag, `getBoundingClientRect()` lies within `[0, innerWidth]` horizontally. At least one sample shows a tag with `data-flip="true"`.
8. Resize determinism, at 45% of the Mona Lisa round: click pause (so nothing advances), read both canvases, change the viewport width by 15 px, `runFor(200)`, change it back, `runFor(200)` (each wait lets the settle timer fire and the replay run), and read the canvases again. Count a pixel as different when any channel differs by more than 24; at most 0.5% of the fill canvas's pixels differ. Resume.
9. One replay per gesture, at 80% of the Mona Lisa round: change the viewport width eight times, 16 ms of fake time apart. Until 100 ms after the last change the stage has `data-waiting="true"` and the centre of the picture box is paper colour; 300 ms after the last change `data-waiting` is gone and at least 90% of sampled picture pixels are coloured again.
10. Pause: click the pause button; 3 s of fake time later the canvas hash is unchanged; resume and it changes.
11. Visitor marker: drag across the picture during a picture round; the stroke appears; the caption switches to the "You’re in." variant and still contains "demo bots"; the stroke is still there in the next round.
12. Tap targets at 375 px: the four ink chips, the pause button and the caption link are inside the viewport width and not covered by another element (`elementFromPoint`).
13. Skip on failure: in a context that aborts every request for `/media/poster/snail.webp`, the rounds go `headline`, `mona-lisa`, `headline`, `whale` (the snail is passed over, the whale was loaded in the same headline round), the snail never appears in two full cycles, and there is no `pageerror`. (The "still loading at its slot" path cannot be reached end to end here, because the load timeout runs on the same faked clock as the rounds; the `nextPicture` unit test covers it.)
14. Broken plan: in a context that answers the Mona Lisa plan chunk with `export default { v: 1, id: 'mona-lisa', w: 672, h: 1000, inks: [], bots: [] };`, the Mona Lisa never appears, the snail is the first picture, no `data-error`, no `pageerror`.
15. Reduced motion (`reducedMotion: 'reduce'`): `data-still="true"`, zero tags, no pause button, `data-round="headline"` after 120 s of fake time, zero requests to `/media/poster/` or plan chunks.
16. Save-Data (init script defining `navigator.connection = { saveData: true }`): 120 s of fake time, only headline rounds, zero picture requests.
17. Kill switch: a second server with `POSTER_PICTURES=off`: the HTML of `/` contains `data-poster-pictures="off"`; only headline rounds. With `POSTER_PICTURES=snail,whale` the first picture round is `snail`.
18. Curator preview: with an admin session (same fixture approach as `scripts/curator-built-ui-verify.mjs:13-24`), `/admin/curator` shows `.curator-preview .jam-poster[data-still="true"]`, zero tags, no picture requests after 60 s, and the art select shows "Live poster".
19. Deep link: `/draw?sheet=rainbow-shell-snail-coloring-page` opens the studio without errors and requests `/coloring-sheets/full/rainbow-shell-snail-coloring-page.png?v=2`; `/draw?sheet=some-other-sheet` and `/draw?sheet=../x` request nothing under `/coloring-sheets/`. Clicking the caption link on the homepage (when present) lands on the same studio page without a full reload.
20. Start-up cost (real clock, CDP `Emulation.setCPUThrottlingRate` 4, three runs, take the median): from the moment the font is ready until the first cursor moves, a `PerformanceObserver` for `longtask` reports at most one task over 50 ms whose start falls in that window (allow one for React's own work) and none over 100 ms, and the first cursor moves within 0.6 s. During those 0.6 s no tag is visible at the stage's top-left corner (`data-waiting`).
21. Longest valid Curator title (publish three lines of 40 characters mixing letters, digits and `.,!?&'` through the admin flow used in item 18, then restore defaults): no horizontal overflow at 375 and 1280; the stage height is the same in rounds 0, 1 and 2; the picture slot either plays with a box of at least 150 px or is skipped; under reduced motion the finished poster leaves at most 6% of the letter interiors uncovered. Repeat with a one-word title ("Draw."): at 375 px no picture round ever plays (the stage is too short) and the headlines keep rotating.
22. Every Curator palette (`paper`, `acid`, `vermilion`): the picture's keyline and shadow are visible against the cover colour (screenshot each for review).
23. Tablet sharpness frame: at 1024 x 768 with `deviceScaleFactor: 2`, save `snail-100-tablet` and `whale-100-tablet` for section 10.3.

### 10.3 Visual acceptance (a person looks at the saved frames; phone frames first)

| Frame | Must be true |
|---|---|
| `r0-50` at 375 | Letters are being filled by strokes that follow the letter shapes; no letter shows parallel horizontal stripes. Cursor tags read "... the bot" and none is cut off. |
| `r0-100` at 375 and 1280 | Every letter fully coloured apart from small marker gaps at sharp joints; the underline is one flourish. |
| `mona-18` | Bold colour blobs only: a pale sky band, blue mid band, dark lower mass, a pale blob where the chest is. |
| `mona-45` at 375 (picture about 215 px wide) | Recognisable as a portrait: pale face oval, purple hair on both sides, pale chest, dark dress, blue mountain band behind. |
| `mona-90` | Fully coloured but no dark lines yet: the finale has something left to add. |
| `mona-100` at 375 and 1280 | Recognisably the Mona Lisa to someone who is not told what it is: two open eyes (a dark dot under each lid line; she must not look asleep), nose, a mouth line with a pink lip stroke, folded hands with finger lines. Bare paper only as thin seams. The line PAINT WITH US. is fully coloured. On 1280 the picture is on the right and under half the stage width. |
| `snail-55` | Several shell wedges coloured by different bots, colour inside the lines, lines on top. |
| `snail-100`, `whale-100` | Every listed region coloured, with at most small marker gaps; no colour visibly outside its outline; the frame and the `drawesome.art` mark are present (readable at 1280; present at 375); the page background is clean paper, with nothing drawn on it. |
| `snail-100-tablet`, `whale-100-tablet` | The lines are acceptably crisp at 1.6x enlargement. If not, switch to the 720 x 933 images (section 3.3). |
| Any two consecutive frames | Nothing below the stage has moved. |
| `node scripts/poster/render.mjs mona-lisa --frames` and `--trace` | The contact sheet shows the same progression; the trace shows loops and curves, no raster scan, and no clusters of isolated dots. |

Also record a 10 s screen capture of round 0, of the Mona Lisa round's detail phase and of its last 6 s, at 375 px, and confirm by eye: cursors move on curves, slow into and out of each hop, and pause briefly before starting a shape; no name tag vibrates or flickers between two spots; the detail phase reads as quick short strokes, not as dots; the dark lines are drawn deliberately and the two eyes are the last marks made.

After the deploy, once: open the production homepage on a phone, watch until the Mona Lisa round has finished (about a minute), and confirm in the console of a desktop browser that `document.querySelector('.jam-poster-stage').dataset` shows a `pictures` value and no `error`.

---

## 11. Work breakdown and files

Each step builds, lints and can be checked on its own. `scripts/poster-verify.mjs` is started in step 3 and grows with each later step; it is not left to the end.

1. **Baselines, reference, geometry.** Record the baselines listed at the top of section 10. Copy the reference photograph from the scratch folder into `scripts/poster/refs/` and check its hash (section 6.9). Then `src/utils/posterStrokes.js`, `scripts/poster/raster.mjs` and `test/poster-strokes.test.mjs`. Check: tests pass, lint passes.
2. **Planning module.** `src/utils/posterPlan.js` with `travel`, `curvePoint`, `jobSegments`, `jobCost`, `schedulePainters`, `flattenPainter` and their tests (plan tests 6, 7, 8 and 11). Check: tests pass. No browser is needed yet.
3. **New motion for headline rounds.** In `JamPoster.jsx`: glyph fills with the warm-up and the hold, the `boxSpiral` fallback, shared letters via `clipBand`, curved travel and pauses, doodle and underline changes, quantum-stepped `advance`, the tag label and flip, the new joined caption, the resize settle and the safety net. Start `scripts/poster-verify.mjs` with checklist items 1 to 4, 7, 10, 11, 15, 18 and 20, as far as they apply before pictures exist (item 11 on a headline, item 18 without the renamed label). Check: those items, frames `r0-50` and `r0-100`, the existing curator and SEO scripts. This step is shippable alone and already satisfies the motion rule.
4. **Switch.** `server/posterSwitch.js`, `server.js`, `.env.example`, `docker-compose.yml`, `test/poster-switch.test.mjs`. Check: the unit test, `node --check server.js`, and the attribute in the served HTML (first half of item 17). It lands before any picture can play.
5. **Generator and data.** `scripts/poster/build.mjs`, `scripts/poster/render.mjs`, the three plan modules, the two `.webp` files, `src/data/posterPictures.js`, `ASSET_CREDITS.md`, `validatePicturePlan` and `decodePicture`, and plan tests 1 to 5 and 12. Check: the generator's budgets, `render.mjs --frames` and `--trace`, and the rows of the acceptance table that can be judged from rendered frames (likeness, open eyes, no clusters of dots, clean page background).
6. **Picture rounds.** `pictureLayout` and `nextPicture` (plan tests 9 and 10); in `JamPoster.jsx` the cache and loader, round sequence, `start`, `paintBase`, `pictureJobs`, the caption stack; CSS. Check: checklist items 5 to 9, 12 to 14, 16, 17, 21 to 23 and the visual table.
7. **Link.** `CuratedHeader.jsx:52`, `Router.jsx`, `App.jsx`, the sheet probe. Check: items 6 and 19.
8. **Curator label and full verification.** `AdminCurator.jsx:87`; the whole of `scripts/poster-verify.mjs`; lint, build, every script in 10.1; the entry chunk's growth against the baseline; the screen captures in 10.3; reduced motion and the Curator preview.

### Files this feature owns (new)

`src/utils/posterStrokes.js`, `src/utils/posterPlan.js`, `src/data/posterPictures.js`, `src/data/poster/monaLisa.js`, `src/data/poster/snail.js`, `src/data/poster/whale.js`, `public/media/poster/snail.webp`, `public/media/poster/whale.webp`, `server/posterSwitch.js`, `scripts/poster/build.mjs`, `scripts/poster/raster.mjs`, `scripts/poster/render.mjs`, `scripts/poster/refs/mona-lisa-960.jpg`, `scripts/poster-verify.mjs`, `test/poster-strokes.test.mjs`, `test/poster-plan.test.mjs`, `test/poster-switch.test.mjs`.

### Files this feature owns (existing, rewritten in place)

`src/components/JamPoster.jsx`, `src/components/jam-poster.css`.

### Shared files touched (merge planning)

| File | Hunk |
|---|---|
| `src/App.jsx` | `:649` one prop; after `:10430` a seven-line effect |
| `server.js` | `:40` one import; `:12885` one line |
| `src/Router.jsx` | `:6` one import; `:117` one prop |
| `src/components/CuratedHeader.jsx` | `:52` one prop |
| `src/components/AdminCurator.jsx` | `:87` one string |
| `.env.example` | four lines after `:37` |
| `docker-compose.yml` | two lines after `:54` |
| `ASSET_CREDITS.md` | two appended sections |

Merge notes: `App.jsx:649` is the single line that holds every `StudioApp` prop, so any other branch that adds a prop will conflict on it; keep both props. `Router.jsx:117` is the `/draw` branch only; the `/join` branch (`Router.jsx:122-127`), where room features are more likely to land, is untouched. The `.env.example` and `docker-compose.yml` lines sit next to `CONTACT_EMAIL`, away from the Stripe and AI blocks other features extend.

Checked against the other specs in review (`specs/bots.md` and `specs/connect.md` as they stood at the end of their own reviews; no buddy spec existed):

- `server.js`: this feature edits `:40` and `:12885`. Connect's hunks run from `:44` to `:12872`; bots' hunks are elsewhere (its spec lists them and names `:40` and `:12885` as this feature's). No two share a line, and an insertion after `:40` and one after `:44` are separate hunks.
- `src/Router.jsx`: this feature edits `:6` and `:117`. Connect adds a lazy import after `:18`, edits the list at `:107` and adds a branch after `:171-172`; bots adds a lazy import after `:40` and a branch before the final `else` (`:204`).
- `.env.example`: this feature inserts after `:37`, bots after `:42`, connect after `:74`. `docker-compose.yml`: after `:54`, `:68` and `:88` respectively. The bots spec chose its lines with these in mind.
- Neither spec touches `JamPoster.jsx`, `jam-poster.css`, `CuratedHeader.jsx`, `AdminCurator.jsx`, `ASSET_CREDITS.md` or the `StudioApp` props line (`App.jsx:649`).
- `seeded()`: bots keeps its own copy in `server/botDoodles.js` and cites `JamPoster.jsx:34-42` only as the source of the algorithm, so moving the function out of `JamPoster.jsx` breaks nothing there.
- Bot label: bots names every room bot "<name> the bot" and adds `botLabel()` in `src/utils/botIdentity.js`. This spec uses the same words on the homepage tags (section 6.4) without importing that file. The bots spec's public copy was written assuming the homepage tags stay bare ("on the homepage the caption under the poster says they are bots"); that sentence stays true, and the stronger "every bot's name ends in 'the bot'" becomes true as well.
- Public copy: both specs rewrite `FaqPage.jsx:47-49` and `SafetyPage.jsx:29`. Section 12 gives one merged wording for each.

Not touched: `src/data/bots.js`, `src/data/curatorContent.js`, `server/curator.js`, `src/utils/accountDeletion.js`, `Dockerfile`, `index.html`, `public/sw.js`, every public page and doc in section 12.

`ASSET_CREDITS.md` text to append:

```md
## Homepage poster: Mona Lisa stroke plan

`src/data/poster/monaLisa.js` is an original marker rendition generated by `scripts/poster/build.mjs` from a photograph of Leonardo da Vinci's Mona Lisa (painted about 1503 to 1519, public domain). The reference is a 960 px copy fetched from Wikimedia Commons, kept at `scripts/poster/refs/mona-lisa-960.jpg` for reproducibility only. The site ships the generated stroke coordinates and colours, never the photograph.

## Homepage poster: coloring pages

`public/media/poster/snail.webp` and `public/media/poster/whale.webp` are 540 x 700 line-art copies of two sheets from the project owner's coloring library (`rainbow-shell-snail-coloring-page` and `happy-whale-splashing-water-coloring-page`), with the drawesome.art mark kept. The whale's lines were thickened slightly so they stay visible at phone size. `src/data/poster/snail.js` and `src/data/poster/whale.js` hold the colouring plans generated from those copies by the same script.
```

(Add the exact Commons file page URL to the first entry once the owner confirms it; see open question 2.)

---

## 12. Copy notes (for the single docs pass after all features merge)

Facts that are true once this ships:

- The homepage poster is painted by four scripted demo bots named Pip, Fern, Momo and Zed. They are not people, they are not in any room, and they are not counted anywhere.
- Each bot's cursor on the poster is labelled with its name followed by "the bot" ("Pip the bot"), the same label the room bots carry, and the caption under the poster always says they are demo bots.
- The bots colour the page headline, then alternate between other headlines and three pictures: a marker rendition of the Mona Lisa and two coloring pages (a snail and a whale) from Drawesome's own coloring library.
- The pictures are replayed from stroke plans computed in advance by a script. No AI model, no live service and no recording of a real person's drawing is involved. Nothing is generated at view time.
- The Mona Lisa rendition was derived from a photograph of the public-domain painting; the photograph is not on the site.
- A visitor can draw on the poster. That drawing stays in the page's memory: it is not uploaded, not stored and not shown to anyone else.
- The link under a coloring page opens that sheet on a private canvas on the visitor's own device. No account is needed.
- Reduced-motion visitors get a still poster; Save-Data visitors do not download the pictures.

Two wordings to keep straight when this is merged with `specs/bots.md`. First, that spec calls the four characters "paint bots" in public copy, while the homepage caption must keep the words "demo bots" (owner decision). Both are true: they are Drawesome's paint bots, and on the homepage they run a scripted demo. Second, that spec's sentences are written for bare homepage tags ("In a room their names always end in 'the bot'; on the homepage the caption under the poster says they are bots"). They stay true with this spec, and because the homepage tags now carry the same label, the docs pass may shorten them to "Their names always end in 'the bot'" everywhere. If the owner picks another tag wording (open question 3), keep the longer form.

Exact sentences:

- **`src/components/FaqPage.jsx:47-49`** ("Who are Pip and Fern?"). The current answer says "the recorded homepage demo", which is no longer accurate. `specs/bots.md` replaces the same entry, so apply one merged answer. If both features ship:
  Q: "Who are Pip, Fern, Momo and Zed?"
  A: "They are Drawesome's paint bots: computer helpers, not people. On the homepage they run a scripted demo: they color the poster, paint a marker Mona Lisa and color two of our coloring pages. A host can invite them to doodle in a private room, and they play the Messy Bots game. Their names always end in "the bot". They never chat, and they are never counted as painters. To paint with other people, choose **Join an Art Jam**."
  If only this feature ships:
  A: "They’re demo bots. On the homepage they color the poster, paint a marker Mona Lisa and color two of our coloring pages, following a script. They aren’t people and they can’t chat. To paint with other visitors, choose **Join an Art Jam**. Open Rooms inside the studio to try another public canvas."
- **`src/components/SafetyPage.jsx:29`** currently ends "The homepage replay uses two drawing bots." That is wrong on both counts (four bots, and it is not a replay of a recording). `specs/bots.md` replaces the sentence with one that already covers the homepage ("... In a room their names always end in "the bot"; on the homepage the caption under the poster says they are bots. ..."); that replacement is correct with this spec and can be applied as written. If only this feature ships, replace the sentence with: "The four painters on the homepage poster are scripted demo bots, and each one is labelled as a bot."
- **`ParentsPage`** (add if absent): "The painters on the homepage poster are scripted demo bots, and each one is labelled as a bot. Anything you draw on the homepage poster stays on your device and disappears when you leave the page."
- **`PrivacyPage`**: "Drawing on the homepage poster is not uploaded or saved."
- **`docs/ai-policy.md`**: "The homepage poster uses no AI. Its bots replay stroke plans that a script computed in advance; the Mona Lisa plan was derived from a photograph of the public-domain painting, and the two coloring pages are sheets from our own library."
- **`ARCHITECTURE.md:54-57`**, replace the masthead sentences (keep the sentence about the random-room CTA and `/api/rooms/quick-join` that follows them) with: "The homepage masthead (`JamPoster.jsx`) is a canvas poster. Four labelled demo bots color the headline, then alternate between further headlines and three pictures (a marker Mona Lisa and two library coloring pages) replayed from stroke plans in `src/data/poster/`, generated offline by `scripts/poster/build.mjs`. Fills follow each shape's outline (`src/utils/posterStrokes.js`); round scheduling is in `src/utils/posterPlan.js`. A visitor can draw on it. It pauses off screen, has a pause button, renders only the finished headline for reduced motion and the Curator preview, skips pictures under Save-Data, and can be limited with `POSTER_PICTURES`."
- **`DESIGN-DIRECTION.md:317`** (file table row): "Homepage masthead (headline and pictures colored in live by labelled demo bots, Anton poster type) | `src/components/JamPoster.jsx`, `src/components/jam-poster.css`, `src/utils/posterStrokes.js`, `src/utils/posterPlan.js`, `src/data/posterPictures.js`".
- **`DESIGN-DIRECTION.md`**, illustration guidance (`:86`): add "The homepage poster's Mona Lisa is the site's own marker rendition, painted by labelled demo bots; it is never presented as community artwork."
- **`RUNNING.md`** (env notes): "`POSTER_PICTURES`: empty or `on` shows every homepage poster picture; `off` shows headlines only; a comma list (`mona-lisa,snail,whale`) allows only those. Recreate the app container after changing it. It takes effect on the next page load; tabs that are already open keep what they have."
- **`MONETIZATION.md`**: no change; the feature involves no money.
- **Pre-existing stale text that this feature makes visible** (`ROADMAP.md:64-66`, `:89-90`): these still say the sheets carry a "DirectColoring.com" watermark pending a swap. The swap is done (all 6,294 sheets carry `drawesome.art`), and the homepage now shows two of them with that mark. Suggested replacement for `:64-66`: "**Watermark swap (done)**: all 6,294 sheets carry the site's own drawesome.art mark."

---

## 13. Open questions for the owner (each has a default, so nothing blocks)

1. **Mona Lisa colours.** The rendition is pop-art in the bots' own colours (peach face, purple hair, green dress with violet shadows, cyan sky, blue mountains) rather than the painting's browns. Default: ship it as prototyped (finished picture: `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/mona5-done.png`; phone stage: `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-mona-362.png`; desktop stage: `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-mona-755.png`; with the review's open eyes and smoother strokes: `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/done-xa0a9.png`). Alternative: a muted palette closer to the original, at the cost of the "each bot has its own inks" look.
2. **Reference photo in the repo.** Default: commit the unmodified 960 x 1431 Commons copy (517 KB) under `scripts/poster/refs/` so the plan can be regenerated from the repo alone; it is never shipped to visitors (`scripts/` is outside the Docker build context). Please also confirm the Commons file page it came from so `ASSET_CREDITS.md` can cite it (the author believes it is the C2RMF retouched photograph; the image's proportions fit that, but nobody verified the file name). Alternative: do not commit it; the script takes `--ref` and checks the SHA-256.
3. **Tag wording.** Default (changed in review): "Pip the bot", with " the bot" in slightly lighter type, the same visible name the room bots get in `specs/bots.md`, so that "every bot's name ends in 'the bot'" is true on every surface. Cost: the tags grow from 47 to 64 px wide today to 91 to 108 px, which is why they flip at the right edge. Alternative: the shorter "Pip bot" (69 to 86 px), but then the room bots should be renamed the same way or the public pages must describe two formats. Not offered: bare names on the tags, which would leave the cursors unlabelled.
4. **Sheet backgrounds.** Default (changed in review): the page background stays clean paper and nothing is drawn on it; the bots colour inside the lines only. Alternatives: let idle bots add two or three doodles in the empty paper (the author's draft; cut as extra machinery that works against "inside the lines"), or colour the whole page, which makes one bot paint about half of it alone.
5. **Whale line weight.** Default: thicken the whale's lines slightly in the derived copy (they are about 2 px on a phone otherwise). The library sheet itself is untouched. Alternative: ship it unmodified.
6. **Time to the first picture.** Default: keep the 9 s hold, so the Mona Lisa starts about 28 s after the poster appears. Alternative: hold round 0 for 6 s (first picture at about 25 s).
7. **Where the caption link goes.** Default: `/draw?sheet=<id>`, a private canvas with that sheet, no account. Alternative: open a new private room for colouring together.
8. **Joined caption.** Default: "You’re in. The other markers are demo bots. In a real room, your friends hold them." (the current text drops the bot label once the visitor draws). Alternative wording welcome; it must keep "demo bots" and stay within two lines at 360 px.
9. **Poster lines.** Default: PAINT WITH US. for the Mona Lisa and COLOR WITH US. for both sheets, US spelling to match "coloring" across the site.
10. **Kill switch.** Default: include `POSTER_PICTURES` (two config lines and a 15-line server module). Alternative: no switch; removing a picture then needs a code change and a rebuild.
11. **After the whale.** Default: the three pictures keep cycling in the same order between the remaining headlines. Alternative: show each picture once per visit and then rotate headlines only.

---

## Appendix A. Prototype material (non-normative, may be deleted)

Throwaway design prototypes. Treat them as reference only; the implementation is written fresh from this spec.

| File | What it is |
|---|---|
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/strokes.mjs` | Working draft of `posterStrokes.js` (distance field, iso-loops, `contourFill`, `keepNeeded`, `layeredFill`, `splitLong`, thinning, tracing, stamping). |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/mona.mjs` | The Mona Lisa generator with the constants in 6.9.2. It orders single strokes rather than region jobs; the job grouping in this spec is the intended form. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/mona-kmeans.mjs` | Lab conversion and the colour clustering that produced the reference colours. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/sheet.mjs` | The sheet generator with the tables in 6.9.1. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/sheet-regions.mjs` | Asset derivation, frame sealing and region labelling for the sheets. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/render.mjs` | Plan to PNG through SVG and sharp. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/frames.mjs` | Progress contact sheets. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/scan.mjs` | `scanTriples` and its positive controls. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/web/letters.html` | Browser prototype (real Anton): letter loop fills. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/web/scene.html` | Browser prototype: full-stage mock-ups of picture rounds in both layouts. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/web/timing.html` | Glyph fill timing under CPU throttling. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/mona5-done.png` | Finished Mona Lisa. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/mona5-frames.png` | Mona Lisa progression at phone size (15, 30, 45, 60, 80, 100%). |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-mona-362.png` | Phone stage, Mona Lisa round, finished. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-mona-362-45.png` | Phone stage, Mona Lisa round, mid-way, with the bot tags. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-mona-755.png` | Desktop stage, Mona Lisa round, finished. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/snail-done.png` | Finished snail page. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/snail-frames.png` | Snail progression at phone size. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-snail-362.png` | Phone stage, snail round, mid-way, with the bot tags. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/whale-done.png` | Finished whale page. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/whale-trace.png` | Whale page with stroke centre lines and start dots: the loops follow the shapes. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/scene-whale-755.png` | Desktop stage, whale round, finished. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/letters-362-b0.09.png` | Headline letters filled with a 0.09 em marker, centre lines drawn. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero/out/alpha-compare.png` | Line-art quality at WebP alpha quality 100, 80, 60, 40, 20 (3x zoom). |


### Reviewer's material (non-normative, may be deleted)

Everything the review ran, read-only against the repository. The author's prototype was copied before any variant was made, so the author's files are untouched.

| File | What it is |
|---|---|
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/proto/` | Copy of the author's prototype. Re-run unchanged it reproduces the author's numbers exactly. Variants: `mona-x.mjs` (bridge, dots and minimum-length settings and the eye dabs, through `MONA_CFG` and `EYES`), `strokes-x.mjs` and `sheet-x.mjs` (touch-up options), `rates.mjs` and `rates-orig.mjs` (short strokes, pen-downs per second, overshoot), `lens.mjs`, `unit-check.mjs`, `unit-check2.mjs`, `unit-check3.mjs` (what the unit-test thresholds can be). |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/proto/web/cover.mjs` | Glyph mask coverage, distance maximum and fill result for 68 characters in real Anton; also the Anton widths and cap height. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/proto/web/dabs.mjs` | Letter touch-up options compared: dots, no dots, long strokes only. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/sched.mjs` | Throwaway implementation of the `schedulePainters` rules, run against the prototype plans with synthetic letter jobs. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/replay-bench.mjs` | Cost of replaying the whole Mona Lisa plan one canvas stroke per segment, at 1x, 4x and 6x CPU throttle. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/measure.mjs` | Tag widths, caption heights for every variant and the primary button's position, on the current build served from disk. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/clock.mjs` | What Playwright's fake clock does and does not stop. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/flip.mjs` | The tag flip rules applied to the built page; output picture `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/flip.png`. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/webp.mjs` | Line-art sizes at 540 x 700 and 720 x 933 for alpha qualities 80 to 30. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/face-ref.png` | The face of the reference at the working grid, with grid coordinates: where the irises are. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/face-plan.png` | The same crop of the author's plan: three lines per eye, no iris. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/face-monaE.png` | The same crop with the two eye dabs. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/done-xa0a9.png` | Mona Lisa with the review's generator settings, finished. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/phone-xa0a9.png` | The same at phone size, enlarged. |
| `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/hero-review/sheets-nodots.png` | Both coloring pages with the review's touch-up rule, finished. |

---

## Review log

Reviewed 2026-11-23 by an independent engineer acting as staff engineer and child-safety reviewer. The repository was not changed.

### What was verified and found correct

- Every `path:line` in the spec, at `1e8e26b`: `JamPoster.jsx` (all 40 or so references), `jam-poster.css`, `CuratedHeader.jsx`, `AdminCurator.jsx:87`, `Router.jsx`, `App.jsx` (`:649`, `:7960-8013`, `:10417-10446`, `:13102-13116`), `server.js` (`:40`, `:12515`, `:12644`, `:12881-12927`), `.env.example:37`, `docker-compose.yml:54`, `public/sw.js`, `sheetAssets.js`, `artwall-home.css:32-33`, `print-masthead.css`, `Dockerfile:43-49`, `.dockerignore`, the lint script, and the doc lines quoted in section 12.
- The three source hashes and image sizes, and the library index entries for the two sheets (easy, ages 3-6, `ip: null`).
- The prototype: the Mona Lisa and sheet generators and the scan detector were re-run from a copy and give the author's numbers to the byte (1,003 strokes, 9,304 points, 56,228 B, 15,389 B gzip; snail 4,779 B; whale 6,096 B; zero scan triples). The glyph timing was re-run (110 ms, 423 ms at 4x throttle). The Anton metrics, the layout table, the caption heights and the WebP sizes were re-measured and agree.
- Project rules 1 to 11 and every owner decision were checked one by one. Nothing in the design touches accounts, rooms, counts, stores, money or secrets; the bots exist only on a canvas in the visitor's browser.
- The other specs (`bots.md`, `connect.md`) for shared files, names and helpers: no hunk collides (section 11).

### What was changed, and why

1. **Tags read "Pip the bot", not "Pip bot", and flip at the right edge** (sections 1, 2.3, 6.2, 6.4, 7, 10, 12, 13). The bots spec names every room bot "<name> the bot" and builds reserved-name checks, server messages and public copy on it; two label formats for the same four characters would break rule 9 and make the shared FAQ and Safety sentences awkward. Measured, the longer tag is 91 to 108 px wide, and on a phone the masthead would clip exactly the words "the bot" whenever a cursor is in the right third of the stage, so the tag now hangs to the left of its pointer there. Without the flip the change would have made the label less visible, not more.
2. **No stippling** (6.1, 6.4, 6.9, 8, 10). The draft closed every small gap with single-dot strokes. Measured: 33 dots for one W, 20% to 34% of each plan's strokes shorter than half their own width, about 20 pen-downs a second for one bot in the Mona Lisa's detail phase. That contradicts the owner's motion rule in spirit (it is neither a loop nor a stroke) and would show as a vibrating name tag. Touch-ups are now real strokes with longer bridges; plans shrink (Mona Lisa 15.4 to 14.0 KB gzip, 1,003 to 622 strokes) and the pictures look the same. Two new budgets keep it from coming back.
3. **The Mona Lisa gets eyes** (6.9.2 step 8, 10). The traced lines drew eyelids but no irises; she looked asleep. Two dabs at coordinates read off the reference fix it for 16 bytes, and they are the last strokes of the picture.
4. **Slow finale** (3.2 `finale`, 6.3 `slow`, 6.4). The dark lines that make the picture recognisable would have been drawn in about 2.5 s out of 32. They now take about 5 s.
5. **One replay per resize gesture** (6.4 "Resize", 8, 10.2 item 9). Every resize event replayed the whole plan; that is 8,300 canvas strokes for the Mona Lisa alone (about 80 ms a time on a desktop CPU in headless Chromium, 340 ms at 4x throttle), on every frame of a window drag. The base is still repainted at once; the strokes are replayed 120 ms after the last event. The draft's own test could not have caught this: it resized at the start of round 0 and watched for long script tasks, while the cost is rasterisation late in a picture round.
6. **One "hold" mechanism** for the glyph warm-up and the resize wait, with the tags hidden while it lasts (6.2, 6.4). In the draft the four tags would have sat stacked in the stage's top-left corner during the first warm-up. With the resize wait added, the observer's first callback must not count as a resize, so `lastWidth` is now set in `begin()`.
7. **Safety net** (2.5, 6.4, 8, 10.2). The feature replaces about 500 lines with several times that on the homepage of a live site. An exception in a picture round now drops that picture; one anywhere else stops the poster where it is and sets `data-error`. Because that hides errors from `pageerror` listeners, every browser scenario asserts the attribute is absent, and a new scenario feeds the page a broken plan.
8. **One cost model** (6.3 `jobSegments`). The draft priced marker travel in `jobCost` and again in `flattenPainter`, and only the second had the existing 0.01 floor. Any disagreement makes a painter reach a phase barrier late, which is exactly the ordering bug the barriers exist to prevent. `jobCost` is now defined as the sum of the segments, and a test checks the flattened timeline against the barriers.
9. **No doodles on the coloring pages; the `spots` field is gone** (1, 2.2, 3.1, 6.4, 6.9.1, 13). It was extra format, generator and placement work for something that reads as scribbling outside the lines on a page whose point is colouring inside them. A simulation of the scheduler shows the bots are not idle without it. Plans now have exactly six keys and validation rejects any other.
10. **Tighter plan validation** (3.1). Coordinates were allowed 10% outside the paper. Picture strokes are masked with `source-atop`, and the letters of the message line are part of the same mask 10 px away, so a stroke that far out would tint the type. The limit is now 3% of the width with the marker's half width included; the real plans stay within 1.5%.
11. **"Stage too small" made consistent** (2.5, 6.4, 8). The draft said the slot is skipped in one place and showed the page headline in another, which would have replayed the page headline every other round for a short Curator title. The fit is now tested when the round is chosen.
12. **The side layout is fully specified** (6.3). `stackHeight` was used but not defined; the prototype's value (the last row's advance plus 0.06 of its size) is now in the spec with a worked example that reproduces the table in 2.2.
13. **Four loading statuses instead of five** (6.3, 6.4). `'retry'` was a second kind of `'failed'`; the retry is now a counter in the loader.
14. **Caption stack always holds every variant** (6.4). In the draft the sheet paragraph changed content when the HEAD probe answered, which could change the box height after the page had settled, the thing the stack exists to prevent. The picture list is read once per page from a module-level function so the effect's dependencies stay `[text, preview]` without tripping `react-hooks/exhaustive-deps`.
15. **Generator-only helpers moved to `scripts/poster/raster.mjs`** (6.1, 6.9, 11). Six functions the browser never calls no longer ship in the server image, go through the zero-warning lint or rely on tree-shaking to stay out of the entry chunk.
16. **Unit-test thresholds corrected** (10.1). Two were unreachable as written. `contourFill` does not cover 97% of a bar or 90% of a star without bleed (measured 83 to 89% and 79 to 84%); the thresholds now name a bleed and are below measured values. The fake `measure` in the layout test was wrong by a factor of seven (`0.0554 * size * chars` gives 78 px for a line that is 554 px wide); it now uses the measured Anton widths and pins the layout table. A property of `contourFill` that would surprise a test author (hairlines in the thinner parts of a region) is documented in 6.1.
17. **Browser checklist extended** (10.2): explicit `POSTER_PICTURES=''` in every spawn (the server reads the repo `.env`); the primary button stays above the fold at 390 x 844; tags never leave the viewport; the resize comparison is done paused, with a per-channel tolerance, because a replay and a live round differ at anti-aliased edges; one replay per gesture; a broken plan; `data-error`; a tablet frame at 2x; phase timing through a new `data-phase` attribute. The fake-clock behaviour the checklist relies on was verified with the repository's Playwright.
18. **Work breakdown reordered** (11). The verify script starts in step 3 (the draft checked step 2 with a script written in step 7); the kill switch lands before any picture can play; baselines are recorded first; the reference photograph is copied out of session scratch in step 1.
19. **Kill switch limits and the `.env` loader documented** (2.1, 5.2, 8). `/index.html` and the service worker's offline shell do not carry the attribute. Accepted, but written down.
20. **Reference photograph** (6.9, 13). The spec did not say where the file is. It is in session scratch, which can be wiped; the path and the recovery steps are now in 6.9.
21. **Copy notes merged with the bots spec** (12): one FAQ answer and one Safety sentence that are true with both features, the exact stale sentence at `SafetyPage.jsx:29`, and a note on "paint bots" versus "demo bots".
22. **Smaller corrections**: `glyphFill` returns `null` when a face is too thin for both markers (the letter would otherwise never be coloured) and guards `document.fonts`; `TRAVEL_BOOST` moves to the module that prices travel; tags are positioned once per `advance` call; `loadImage` waits for `decode()`; the claim that a resize replays "in the same paint order" is replaced by what is true (phase order always, letter inks may change after a change of proportions); budgets gain a baseline for the entry chunk (68,781 B gzip) and a more honest growth figure (8 KB); the generated modules are linted and must not carry an `eslint-disable` comment; the whale's payload (22.7 KB with its image) is stated against the owner's "about 20 KB" aim.
23. **Filler colours are bound after scheduling, and zero-length waits are not emitted** (6.3, 6.4). The draft fixed a job's colour when the job was created but let the scheduler decide which painter gets each letter, and a letter's ink is its painter's, so the two could not both hold. Fillers now carry `paint` (ink 0, ink 1, the tag colour or a fixed colour) and the component resolves it per painter after scheduling. Separately, a painter that is exactly on a barrier would have been given a wait of cost 0, and the engine divides by a segment's cost.
24. **The tag flip rules were tried on the built page** (6.2): pointer tip within half a pixel of the target, width unchanged, label inside the stage.

### What was considered and left as designed

- The server-side switch (`<html data-poster-pictures>`): two lines in `server.js`, fails closed, no endpoint. The id list is three extra lines and lets one picture be dropped without a rebuild.
- The HEAD probe before showing the caption link: without it a deployment without the library volume would offer a link to a blank canvas.
- Computing letter fills in the browser from the rendered glyphs (with the one-character-per-task warm-up): Curator titles are free text and the fallback face differs, so precomputed fills would not cover them.
- The barrier scheduler and the 12 px interleave: needed for a layered picture; the rules were implemented as a throwaway and behave as described.
- Shared letters and off-paper freestyle doodles in picture rounds: kept as existing charm; shared letters are marked as the first thing to drop.
- The pop-art palette, the 540 x 700 line art, the 9 s hold, the round order: owner questions or owner decisions.

### What the reviewer could not verify

- The Commons file page of the reference photograph (no network access was used). Its proportions fit the file the author named.
- Behaviour on a real low-end phone; all timings are from headless Chromium with emulated CPU throttling.
- How the animation feels. Nobody has seen it move; section 10.3 says what to look for and section 8 lists the knobs.
- The plan numbers after strokes are grouped into region jobs (the prototype orders single strokes). They should move by a few percent; the generator's budgets decide.
