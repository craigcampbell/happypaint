# Spec: holiday flourish on the homepage poster and the Jam Pass blocks

Branch `wip/holiday`, cut from `wip/advent` at `7c6f5d8` (the Christmas season switch: `src/data/season.js`,
`src/hooks/useSeason.js`, `<html data-season-override>`, `SeasonBanner`, `SeasonSnow`; spec `docs/specs/advent.md`).
Every `path:line` below is at `7c6f5d8`. Node 22: `export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH`.

Owner request (2026-11-29, verbatim): "can you a bow to the jam pass block. Make it fun like give the gift of a jam
pack. add the draw bots to the page drawing snow flakes, christmas lights and a santa hat on the whale. just more
flourish for the holidays. On the home page have the draw bots pain christmas lights and a christmas tree. On the mona
lisa option have them draw a santa hat on her. Do the same christmas embelishment on the jam pass block."

Measured during design (this branch, `npm run build`): the homepage entry (JS + CSS linked from `dist/index.html`) is
**158,760 B gzip**; the pre-advent baseline `19d3f00` is **154,070 B**; advent item 14 allows +5,120 B, so the
**headroom is 430 B gzip**. Everything below is shaped around that number (section 8).

---

## 1. What ships, in one table

Everything exists **only while the Christmas season is on** for this visitor (`seasonActive(localParts(),
readSeasonOverride())`: 2026-11-28 to 2026-12-31 local, or the admin override `on`; `off` forces it away). From
2027-01-01 local (or with override `off`) the site is byte-identical to `7c6f5d8`: no holiday chunk is requested, the
DOM and every poster frame match (section 9, H1).

| Where | What | Painted by |
|---|---|---|
| A. Homepage poster | A string of Christmas lights swagged across the top of the poster; each bulb painted in by a bot, then twinkling gently. Stays up through every round. | the 4 poster bots, in the round's own schedule |
| A. Homepage poster | A new **picture round: a Christmas tree** (an original drawing, stroke plan built offline), first in the picture rotation. | the 4 poster bots |
| B. Mona Lisa round | After the portrait (eyes included) is finished, the bots paint a **Santa hat** on her, then the round ends as usual. | Pip (red), Momo (fur, pompom), Zed (outline) |
| C. Homepage Jam Pass card | Wrapped like a present: a red ribbon round the card's corner, a big bow, and a paper gift tag "Unwrap Jam Pass / this holiday". Next to it the bots paint snowflakes on the card, a string of lights across the postcard and a **Santa hat on the whale** in the postcard. | the 4 bots, labelled cursors like the poster's |
| C. /jam-pass | The same ribbon and bow on the "Get a Jam Pass" card, two lines of holiday copy, and the same lights, snowflakes and whale hat on the hero postcard. | the 4 bots |

Non-goals: no gift purchase, gift code, "send a pass" or redeem flow (none exists, none is implied); no price change, no
discount, no countdown urgency on the Jam Pass blocks; no change to rooms, canvases, the Curator preview
(`JamPoster preview` stays exactly as today), the server, accounts or storage keys.

---

## 2. Season gating and loading (the only code in the homepage entry)

### 2.1 One loader, one import site

`src/hooks/useSeason.js` (entry) gains exactly this, and nothing else in the entry imports holiday code:

```js
let holidayLoad = null;
// The holiday chunk (docs/specs/holiday.md 2.1): one import() site, fetched only in season.
export const loadHoliday = () => holidayLoad
  || (computeActive() ? (holidayLoad = import("../holiday/index.js").catch(() => null)) : null);

// The holiday module while the season is on for this visitor, else null.
export function useHoliday(skip = false) {
  const on = useSeasonActive() && !skip;
  const [mod, setMod] = useState(null);
  useEffect(() => { if (on) loadHoliday()?.then(setMod); }, [on]);
  return on ? mod : null;
}
```

- `computeActive()` is the file's existing helper (the same test `useSeasonActive` uses); do not inline a second copy.
- Off season `loadHoliday()` returns `null` and nothing is fetched. A failed import resolves to `null` (no retry, no
  error UI): the page is simply the normal page.
- `useSeasonActive()` already re-checks every 30 s, so a tab open across 2026-12-31 → 2027-01-01 returns `null` within
  30 s and every holiday React layer unmounts. The poster adapter (2.3) runs the same check itself on a 30 s timer and
  disposes itself.
- The chunk is requested as soon as the homepage (or /jam-pass) mounts in season, not at idle: it is small (≤ 10 KB JS +
  ≤ 2 KB CSS gzip, section 8) and the poster's first round waits for it (2.3) so the lights are in round 0.

### 2.2 HomePage (entry): one hook, one line

```jsx
const xmas = useHoliday();
...
<div className="plan plan-pass">
  {xmas && <xmas.PassWrap />}          {/* first child: the gift tag is read first by a screen reader */}
  <p className="plan-name">Jam Pass</p>
  ...
```

`PassWrap` renders only absolutely positioned elements (inline `style={{ position: 'absolute' }}` on its root, so even
a missing stylesheet can never put it in flow), and portals the postcard overlay and the bot tags into `.plans-sheet`
(`createPortal`, the card's `parentElement`). Nothing else in HomePage changes: the bullets, the CTA, `.plan-small`
("A grown-up buys it. Cancel any time.") and the price markup stay byte-for-byte.

### 2.3 JamPoster (entry): four small hooks

The poster engine is not exported, so the holiday code talks to it through an **adapter** that the holiday module
creates (`m.poster(...)`, section 3.4). In `JamPoster.jsx`:

1. **Wait for the chunk before the first round.** `const xmas = preview ? null : loadHoliday();` and the existing
   start becomes `Promise.race([Promise.all([fonts, xmas]), timeout1800]).then(begin)` (the 1800 ms cap is unchanged,
   so the first round is never later than today; off season `xmas` is `null` and `Promise.all([fonts, null])` resolves
   exactly when `fonts` does).
2. **Create the adapter when the module arrives.** `const pictures` becomes `let pictures`, and
   `xmas?.then(m => { if (m && !state.disposed) state.x = m.poster({ host, state, paused: pausedRef, pictures, setPictures: list => { pictures = list; } }); });`
   The adapter calls `setPictures` once with the season list (3.1) and once with the original list when it disposes.
3. **A third layer for the engine.** In `advance()`: `stroke(segment.layer === 'fill' ? fillCtx : segment.layer === 'top' ? topCtx : state.x.ctx, ...)`.
   Only jobs the adapter made ever carry `layer: 'lights'`. After dispose `state.x.ctx` stays a valid context of a
   detached canvas, so a round in flight finishes harmlessly.
4. **Lights phases in a headline round.** `headlineJobs(view, seed, tagWidths, x)` passes `x?.lights(view) || []` as
   `phases` to `painters()` (today it passes `[]`). `proceed()` passes `state.x`.

That is all. The Mona hat and the tree need **no** entry code (they arrive as picture entries, 3.1/4.3), captions need
none (4.4), pause/visibility/snow/disposal need none (the adapter watches them itself, 7). Caption render code is
untouched.

Off season every one of these is a no-op that consumes no randomness: `state.x` is never set, `phases` is `[]` as
today, `pictures` is never reassigned. That is what makes H1 (byte-identical frames) possible; keep it that way.

### 2.4 FamilyPage (/jam-pass, already a lazy chunk)

`FamilyPage.jsx` imports `useSeasonActive` and `useHoliday` (both already in the entry). The two copy lines (6.2, lines
3 and 4) are written **inline in `FamilyPage.jsx`** and render **synchronously on the first render** from
`useSeasonActive()` (no fetch, so no layout shift). They must not come from a module the holiday chunk also imports:
Rollup would split such a shared module into its own chunk, statically imported by FamilyPage, so /jam-pass would
request it **off season too** and fail H1(a). `src/holiday/copy.js` holds lines 1 and 2 (the gift tag) and is imported
only by the holiday chunk. The ribbon, bow and the hero-postcard overlay come from
`<xmas.CardWrap />` (first child of `.family-card`) and `<xmas.PostcardDecor />` (inside `figure.family-example`, after
the `img`), both absolutely positioned.

---

## 3. A. Homepage poster: lights and the tree

### 3.1 The season picture list

`src/holiday/pictures.js` (lazy) builds the list the adapter hands to `setPictures(list)`:

```
season = [ XMAS_TREE, monaWithHat, ...rest ]      // rest = the base list minus the Mona Lisa, in its order
```

- `XMAS_TREE = { id: 'xmas-tree', kind: 'painting', words: 'Deck the page.', caption: 'painting their own Christmas tree',
  seconds: 26, finale: 2, beats: 1, load: () => import('../data/poster/xmasTree.js') }`.
- The tree is included when `<html data-poster-pictures>` is absent or its comma list names `xmas-tree`; the Save-Data
  rule is unchanged (Save-Data: `pictures` is `[]` and stays `[]`).
- `monaWithHat` is the base Mona entry with `seconds: 38` and a `load` that returns the merged plan (4.3). It replaces
  Mona only if Mona is in the base list.
- The list is adopted the moment the adapter is created, which with 2.3 step 1 is before round 0 for nearly every visit
  (the first picture slot is round 1). If the chunk arrives later, `state.cursor` simply keeps indexing the new list
  modulo its length; a one-off reorder at the switch is acceptable.
- Rotation in season: headline, **tree**, headline, Mona (+hat), headline, snail, headline, whale, ... Off season it is
  exactly today's.

### 3.2 The Christmas lights layer: visuals

A layer element the adapter appends as the stage's last child:

```html
<div class="xmas-poster" aria-hidden="true" data-lights="waiting|painting|lit">
  <canvas class="xmas-lights"></canvas>
  <span class="xmas-glow" style="--x;--y;--c;--d;--t"></span> x bulbs
</div>
```

Positioned `absolute; left: 0; right: 0; top: -lift; height: calc(100% + lift); pointer-events: none; z-index: 1`
(name tags are `z-index: 2`, so they pass over it). The explicit height matters: the entry rule `.jam-poster-stage canvas
{ position: absolute; inset: 0; width: 100%; height: 100%; transition: opacity .5s }` also matches `.xmas-lights`, so
the canvas fills this box; size its backing store with the same device-pixel-ratio rule the poster uses for its own two
canvases (read once per layout, never per frame). The visitor's marker is unaffected (pointer events go through to `.jam-poster-top`). The poster's
round fade must not touch it: `.jam-poster-stage[data-fading="true"] .xmas-poster canvas { opacity: 1; }`.

Geometry, all from the stage width `W` and the page headline's type size `U = state.unit` (both fixed for a width, so a
resize can redraw the finished lights without replanning anything):

| Quantity | Value |
|---|---|
| `lift` (how far the tie points sit above the stage top) | `round(clamp(8, 0.022·W, 18))` px |
| swags | 2 when `W < 620`, else 3 |
| tie points | x = `0.02·W` to `0.98·W`, evenly spaced; y = `lift / 2` in layer coordinates |
| sag of each swag (parabola) | `min(0.08 · span, max(10, 0.12 · U))` px below the tie line |
| bulb length `L` | `clamp(11, 0.03·W, 22)` px; width `0.62·L` |
| bulbs per swag | `max(3, round(span / (2.6·L)))`, evenly spaced along the swag, none on a tie point |
| wire | ink `#181916`, width `max(2, 0.0045·W)` px, a seeded wobble of ±0.6 px; a little loop (r = `0.18·L`) at each tie point |
| bulb | hangs from the wire along the wire's normal ± a seeded 8° tilt: a socket (ink, width `0.4·L`, length `0.25·L`), a teardrop body painted as two loops (outer ellipse `0.30·L × 0.50·L`, inner `0.12·L × 0.25·L`, marker `0.34·L`), and a highlight dab `#fffdf6` (width `0.14·L`) at the upper left of the body |
| colours | cycle `#e7472d` red, `#ff9f1c` gold, `#22b07a` green, `#3d8bf2` blue, `#ff5fa2` pink, from a seeded offset |

At 375 px (W ≈ 347, U ≈ 90): lift 8, 2 swags, sag ≈ 11 px, L = 11 px, 6 bulbs a swag. At 1280 px (W ≈ 755, U ≈ 160):
lift 17, 3 swags, sag ≈ 19 px, L = 22 px, 4 bulbs a swag. The lowest bulb tip stays within the top ~15% of the first
row's cap height: the bulbs drape over the tops of the first line of letters, the way fairy lights hang over a sign.
That is intended; H15 bounds it.

**Twinkle**: one `.xmas-glow` per bulb, centred on the bulb body, `2.6·L` across, `background: radial-gradient(circle,
var(--c) 0, transparent 68%)`, `opacity` animated by `@keyframes xmas-twinkle { 0%, 100% { opacity: .22 } 50% { opacity: .78 } }`,
duration `--d` seeded in 2.4 to 3.6 s, negative delay `--t` seeded, `ease-in-out`, infinite. Opacity only (composited,
no main-thread work), never more than one cycle per 2.4 s and a low contrast change, so nothing reads as flashing
(WCAG 2.3.1). Glows are hidden (`opacity: 0`, no animation) until `data-lights="lit"`.

### 3.3 The lights layer: choreography

- In the **first headline round after the adapter exists** (normally round 0), `x.lights(view)` returns two phases and
  clears the lights canvas:
  - phase L0, the wire: one job per swag, `layer: 'lights'`, `color: '#181916'`; swag 1 to Zed, swag 2 to Momo, swag 3
    to Fern (`phases[0][bot]`).
  - phase L1, the bulbs: per bulb three jobs (socket in ink, body in its colour, highlight) given to the bulb's
    **colour owner**: red and gold to Pip, green to Fern, blue to Momo, pink to Zed; each bot's bulbs left to right.
  The scheduler's slack filling (posterPlan.js `schedulePainters`, `7c6f5d8` `src/utils/posterPlan.js:200`) keeps
  idle bots colouring letters meanwhile, so the round opens with the bots hanging the lights and colouring the first
  letters at once. Measured by plan arithmetic: lights done ≈ 2.5 s into round 0 on a phone, ≈ 3 s on desktop.
- The adapter watches the stage's `data-phase` (a `MutationObserver` on that one attribute): when it reaches `"2"` in the
  lights round, `data-lights="lit"` and the twinkle starts.
- Every later round: `x.lights()` returns `[]`; the lights stay on the layer canvas (it is not repainted by
  `paintBase`, and the round fade leaves it alone).
- Resize: the adapter's own `ResizeObserver` on the stage redraws the **finished** lights at the new width, or, while
  the lights round is still painting, does nothing (the poster's own resize replay calls `x.lights(view)` again, which
  clears the canvas and returns the same phases, and the fast-forward repaints them).
- `state.calm` (reduced motion, the still poster) or Save-Data: `x.lights()` draws the finished lights directly,
  returns `[]`, `data-lights="lit"` with no animation.

### 3.4 The adapter (`src/holiday/posterLights.js`, lazy)

`poster({ host, state, paused, pictures, setPictures })` returns `{ ctx, lights(view), dispose() }` and on its own:

- computes and sets the season list (3.1);
- runs one 4 Hz timer **only while `data-lights="lit"`**, which pauses the twinkle (`data-still` on `.xmas-poster`,
  CSS `animation-play-state: paused`) whenever any of these holds: `paused.current` (the poster's pause button), the
  snow preference is off (`snowPreference()` from `src/utils/adventLocal.js`, already in the entry), the stage is off
  screen (its own `IntersectionObserver`), `document.hidden`; and resumes when none holds;
- every 30 s re-checks the season (same functions as `loadHoliday`) and `host.isConnected`; when either is false it
  disposes: removes its element, disconnects its observers, clears its timers, calls `setPictures(original)`.
  `lights()` returns `[]` from then on. (React's effect cleanup is not needed for this.)

### 3.5 The Christmas tree picture (an original drawing)

Paper `672 × 1000` plan units (the Mona Lisa's aspect, so `pictureLayout` places it identically). Painted in the
Mona Lisa's layered marker style (block-in, shapes, details, outlines, then the star alone), from a vector scene authored in
`scripts/poster/build.mjs` (5.2). Coordinates are fractions of the paper (x right, y down).

| Phase | Element | Shape | Ink (owner) |
|---|---|---|---|
| 0 block-in | dusk sky, top | rect y 0 to 0.34 | `#5b34c0` deep purple (Zed) |
| 0 | sky, lower | rect y 0.30 to 0.72, soft edge with the top | `#3d8bf2` blue (Momo) |
| 0 | horizon glow behind the hill | band y 0.62 to 0.72 | `#ffbb5c` warm (Pip) |
| 0 | snowy hill | curve y 0.70 at centre, 0.76 at the edges, down to the bottom | left as paper `#fffdf6` (unpainted) |
| 0 | tree, three tiers | rounded triangles with scalloped bottoms, apexes on x 0.50: tier 1 apex y 0.17, base y 0.36, half-width 0.17; tier 2 apex 0.27, base 0.52, half-width 0.26; tier 3 apex 0.40, base 0.70, half-width 0.35 | `#22b07a` green (Fern) |
| 0 | trunk | rect x 0.46 to 0.54, y 0.69 to 0.79 | `#a93a22` sienna (Pip) |
| 1 shapes | tier shading | bottom 30% and right flank of each tier | `#16865a` deep green (Fern) |
| 1 | tier highlights | short strokes along each tier's left flank | `#a4dd3c` lime (Fern) |
| 1 | moon | circle (0.83, 0.11), r 0.055 | `#ffdc9c` pale gold (Pip) |
| 1 | presents | A: x 0.24 to 0.38, y 0.75 to 0.85; B: x 0.60 to 0.72, y 0.77 to 0.85; C: x 0.39 to 0.47, y 0.80 to 0.86 | A `#e7472d` (Pip), B `#8f5bf0` (Zed), C `#4fd4e6` (Momo) |
| 1 | snow shadow | ellipse under the tree (0.50, 0.86) rx 0.30 ry 0.03, and strokes along the hill's crest | `#bfecf3` pale (Momo) |
| 2 details | garland | two swooping lines, across tier 2 (0.30,0.44)→(0.70,0.49) and tier 3 (0.22,0.60)→(0.78,0.66), each sagging 0.03 | `#ffdc9c` (Pip) |
| 2 | ornaments | dabs r 0.022 at tier 1 (0.45,0.30) red, (0.55,0.33) cyan; tier 2 (0.40,0.45) pink, (0.52,0.41) gold, (0.62,0.48) blue; tier 3 (0.33,0.64) gold, (0.45,0.58) purple, (0.58,0.62) red, (0.68,0.66) cyan | each by its colour's owner: red `#e7472d`/gold `#ff9f1c` Pip, cyan `#4fd4e6`/blue `#3d8bf2` Momo, pink `#ff5fa2`/purple `#8f5bf0` Zed |
| 2 | present ribbons | a cross on each box plus two-loop bows | A `#ff9f1c` (Pip), B `#ff5fa2` (Zed), C `#3d8bf2` (Momo) |
| 2 | snowflakes in the sky | 7 small six-armed flakes (3 crossing strokes each) at (0.12,0.10) (0.30,0.06) (0.20,0.28) (0.08,0.48) (0.70,0.24) (0.90,0.36) (0.78,0.52), sizes 0.030 to 0.045 | `#fffdf6` (Momo) |
| 3 outlines | outline lines | each tier's scalloped bottom edge, the trunk's sides, the boxes' outlines | `#2d1668` dark violet (Zed, the Mona Lisa's own detail ink) |
| 4 star | **the star** (last mark) | five-pointed star centred (0.50, 0.135), outer r 0.075, inner r 0.032: filled with loops in `#ff9f1c`, centre `#ffdc9c` | Pip alone (the other bots have no phase-4 jobs and colour letters or park). Its own phase, so the barrier guarantees it is the last mark (inside one phase the scheduler does not order different bots' last jobs). The plan carries `slowPhase: 4`: `finale: 2` draws the star twice as slowly and `beats: 1` gives it a rest before it; the outlines in phase 3 run at normal speed |

Words: **DECK THE PAGE.** (14 characters, the same as PAINT WITH US.). Budgets (build.mjs and `test/poster-plan.test.mjs`):
gzip ≤ 12 KB, raw ≤ 40 KB, pen-downs ≤ 16 per second, strokes shorter than half their width ≤ 8%, every bot ≥ 12% of
the stroke length (the lowest by design is Pip; the horizon glow and the star are what keep it above 12%), 5 phases
(`slowPhase: 4`),
fixed seed `20261225`, reruns write the same bytes. ASSET_CREDITS.md gets a line: "Christmas tree poster picture,
Santa hats: original drawings made for Drawesome (scripts/poster/build.mjs)".

---

## 4. B. The Santa hat on the Mona Lisa

### 4.1 Visual

Measured on `node scripts/poster/render.mjs mona-lisa` (plan units of the 672 × 1000 paper): the top of her hair is at
y ≈ 56, the hairline across the forehead at y ≈ 150, the brows at y ≈ 205 to 215 and the eye dabs at y 233
(`EYES` in build.mjs). The hat sits on the crown like a real one, tilted −5° with her head:

| Part | Geometry (plan units, before the −5° tilt about (339, 142)) | Ink (owner) |
|---|---|---|
| fur trim | a band 228 wide and 50 tall centred on (339, 142), bowed 10 down at its middle so it hugs the head; its lower edge ≤ y 172 | `#fffdf6` (Momo), loops along the band, bumpy (a ±4 unit seeded wobble on the outer loop) |
| trim shade | one stroke along the trim's lower edge | `#bfecf3` (Momo) |
| hat body | from the trim's top edge (x 232 to 446, y ≈ 120) up to a rounded crown (316 to 370, y 30 to 35), the tip flopping to the right and down to (480, 105) | `#e7472d` (Pip) |
| folds | two curved strokes on the underside of the flop | `#a93a22` (Pip) |
| pompom | a loop-filled circle, centre (494, 118), r 22 | `#fffdf6` with a `#bfecf3` shade arc (Momo) |
| outline | a fine line round the body, the trim's lower edge and the pompom | `#2d1668` (Zed) |

Eyes and brows stay clear: no hat stroke (marker width included) below y 178, which leaves the brows and the eye dabs
untouched (H4 checks pixels). The pompom sits on the pale sky right of her hair; the dark outline keeps it readable
there.

### 4.2 Choreography

Three phases appended **after** the Mona Lisa's four: H0 Pip paints the red body; H1 Momo the trim, its shade and the
pompom while Pip adds the folds; H2 Zed draws the outline. Idle bots colour the remaining letters of PAINT WITH US. or
park (the scheduler's normal behaviour). The hat takes ≈ 6 s at the Mona Lisa's pace, which is why `monaWithHat` has
`seconds` ≈ 38. Do not guess it: the engine's rate is `makespan / seconds` (clamped), so set `seconds = 32 × merged
makespan / Mona makespan` measured from the plans at 375 and 1280 px (one decimal, the same at both widths within 3%),
and the portrait itself is then painted at the same speed as off season (H4 checks the rate is within 3%). Then the round holds and fades as usual. `data-phase` runs 0 to 7 instead of 0 to 4.

### 4.3 Plan format change (lazy code only)

The hat is its own generated module, `src/data/poster/monaHat.js` (`{ v: 1, id: 'mona-hat', w: 672, h: 1000, inks, bots }`,
three phases, idle bots `[[], [], []]`). `monaWithHat.load()` fetches both modules and merges them in
`src/holiday/pictures.js`:

```
merged = { v: 1, id: 'mona-lisa', w, h, inks: union(mona.inks, hat.inks), slowPhase: 3,
           bots: mona.bots.map((phases, i) => [...phases, ...remapInks(hat.bots[i])]) }
```

If the hat module fails, `load()` returns the plain Mona plan (the round then runs at 38 s without a hat; acceptable).
If Mona was already cached before the adapter arrived, that cached scene (no hat) is used for this page view.

`src/utils/posterPicture.js` (a lazy chunk, not the entry) learns one optional key: `slowPhase` (integer). It is
**not** called `finale`: the picture entry's `finale` (posterPictures.js, passed as `picturePhases(scene, box,
entry.finale, rand, entry.beats)`) is already the slow-down *factor* (3 for the Mona Lisa), and a plan key of the same
name holding a phase *index* would be a trap. `readPlan` accepts the key set `bots,h,id,inks,v,w` **or**
`bots,h,id,inks,slowPhase,v,w`; without `slowPhase` a bot may have 1 to 4 phases (unchanged), with it 1 to 8 and
`0 ≤ slowPhase < phases`. `decodePicture` returns `slowPhase`, and `picturePhases` uses `scene.slowPhase ??
scene.phases.length - 1` as the phase that is slowed by the entry's `finale` factor and whose last `beats` jobs rest
(so the eyes still get their slow finale and their beats; the hat is drawn at normal speed). Every existing plan has
no `slowPhase`, so its decode and phases are unchanged (unit test).

### 4.4 Captions

Unchanged. The Mona round keeps "… are demo bots painting their own Mona Lisa. Grab a marker and join in." The tree
round's `id` is unknown to the caption code, so it shows the headline caption "… are demo bots painting this poster.
Grab a marker and draw on it.", which is true. No caption node is added, so the caption box cannot change height.

---

## 5. Authoring the stroke plans offline

### 5.1 One pipeline for every new picture

`scripts/poster/build.mjs` gains three commands; `all` runs them too:

```
node scripts/poster/build.mjs tree         → src/data/poster/xmasTree.js
node scripts/poster/build.mjs hats         → src/data/poster/monaHat.js, src/data/poster/whaleHat.js
```

Refactor first, without changing output: lift the part of `buildMona()` that turns an **ink-target map** (one ink
index per grid pixel, or "none") into phased, ordered jobs (region components, `layeredFill`/`contourFill` loops,
`keepNeeded`, `joinStrokes`, the per-bot `tour`) into `paintTarget(target, { markers, minArea, bridge, ... })`, and call
it from `buildMona()`. **Gate: `node scripts/poster/build.mjs mona` writes a `monaLisa.js` whose sha256 equals the
committed file's.**

### 5.2 Vector scenes

New pictures are authored as vector scenes in build.mjs (`TREE_SCENE`, `MONA_HAT`, `WHALE_HAT`): a list of shapes
`{ ink, phase, kind: 'poly' | 'ellipse' | 'band' | 'line' | 'dab', ... }` in paper fractions (or plan units for the
hats), with the tilt applied as one transform. A shape is either:

- an **area** (poly, ellipse, band): rasterised in order (later over earlier) onto the 336 × 500 working grid (the
  Mona's `GRID`; the whale hat uses a 540 × 360 grid, half the postcard) and filled by `paintTarget` with that phase's
  marker (block-in 28, shapes 13, details 6 grid px, as `MARKER`);
- a **line** (garland, outline, folds, flake arms): a direct stroke at the `LINE` widths, smoothed with `smooth()` and
  resampled with `resample()` (raster.mjs);
- a **dab** (ornaments): a two-loop spiral, like the Mona's eye dabs.

Each ink has one owner bot (table 3.5/4.1), exactly the Mona's rule (`MONA_INKS`), and `encodePlan` writes the
format of `src/utils/posterPicture.js`. Budgets in `BUDGET`: tree as 3.5; `monaHat` gzip ≤ 3 KB; `whaleHat` gzip ≤
2.5 KB; pen-downs ≤ 16/s for all three.

### 5.3 Looking at the result

`scripts/poster/render.mjs` gains `--hat` (render `mona-lisa` with the hat merged, also `--frames`), `xmas-tree` as a
picture id, and `whale-hat --on public/media/family-postcard.webp` (the hat composited on the postcard at 1080 × 720 and
at the phone size, 339 px wide). The builder looks at all of them before committing and may nudge the hat numbers by a
few units; the numbers that ship are the ones in build.mjs, and the spec's tables are the intent.

---

## 6. C. The Jam Pass blocks

### 6.1 The present: ribbon, bow and tag (static, crisp SVG/CSS, not bot-painted)

**Ribbon** (`.xmas-ribbon`, two absolutely positioned bands inside the card, behind nothing it could cover):
- a horizontal band along the card's top inner edge and a vertical band down its right inner edge, crossing at the
  top-right corner where the bow sits. Width: 12 px up to 600 px viewport, 14 px to 860 px, 18 px above. Both bands lie
  inside the card's padding (homepage pass card padding is 20 to 38 px, and its right padding is 27% above 860 px;
  /jam-pass card padding is 18 to 32 px), so they never cover text (H15).
- look: `#c93a22` (the site's CTA red) with a 3 px centre stripe `#e7472d` and 1.5 px ink `#181916` edges; at the end
  away from the bow each band "turns round the box": it runs 6 px past the card's edge in a darker `#8e2616`.
- On the homepage at 861 px and up, the postcard image overlaps the card's right side and sits **over** the vertical
  band, as if the postcard were tucked under the ribbon (it is a later sibling; nothing to do).

**Bow** (`.xmas-bow`, inline SVG `viewBox="0 0 120 86"`, `aria-hidden`): two teardrop loops in `#c93a22` with an
`#e7472d` highlight curve and a `#7e1f12` inner shadow, a white highlight stroke (`#fffdf6`, 60% opacity) on each loop,
a rounded knot (18 × 20) and two tails with V-cut ends, all with a 2 px ink outline, rotated −8°. Size 58 × 42 px up to
600 px, 70 × 50 to 860 px, 84 × 60 above. The knot sits on the ribbon crossing, 30 px (phone) to 44 px (desktop) in
from the card's right edge, so the bow never passes the card's right edge (no horizontal scroll at 375 px) and reaches
at most 14 px (phone) to 22 px (desktop) above the card's top edge (into the Free card's bottom padding on phones, into
the 18 to 30 px margin under the "Free to draw." heading on wide screens; H15 asserts no overlap).

When the card first comes into view (and only then, once per page view), the bow "ties": `@keyframes xmas-bow-tie`
0% `scale(.7) rotate(-14deg)`, 60% `scale(1.06) rotate(-6deg)`, 100% `scale(1) rotate(-8deg)`, 650 ms ease-out. None
under the calm conditions (7).

**Gift tag** (homepage only, `.xmas-tag`, real text, not `aria-hidden`): a cream paper tag (`#fffdf0`, notched left
corners by `clip-path`, an ink ring for the hole), rotated −6°, hanging from the bow's knot by a 1.5 px cream string,
to the bow's left. Text: line 1 Anton uppercase `#181916` 0.95 rem (phone) / 1.05 rem; line 2 body font 650 weight
0.78 rem `#a52f1b` (contrast on the tag ≥ 4.5:1, H15). Box ≈ 112 × 46 px on a phone, 150 × 56 above 860 px. It sits in
the empty band right of the yellow JAM PASS label and above the price (phone: card-relative x ≈ 140 to 255, y 6 to 54;
wide: left of the bow, bottom edge above the postcard's top), and must not overlap any text, the price, the CTA, the
label, the bow's tails or the postcard picture (H15 at 375, 768, 861, 1024, 1280 px).

On /jam-pass the card gets ribbon and bow only (no tag: the copy is in flow, 6.2), and only the ribbon and bow when
the visitor already has a pass (`billing.active || billing.manageable`).

### 6.2 Copy (every string, final)

Rules applied: true; aimed at grown-ups; Jam Pass is bought by a grown-up **for their own account**; there is no gift
purchase, gift code, sending or redeeming, so none is said or implied (and line 4 says nothing either way about gift
codes, so it stays true if the Gift Jam Pass work on `wip/gift` ships); benefits named are exactly the existing ones
(no ads for the holder in any room, no ads for their signed-in guests in the Art Jams they host, art postcards); no
prices other than the existing ones, no urgency, no discount; nothing addressed to a child, nothing telling a child to
ask anyone. The site-ui-verify `BANNED` list (`show a grown-up|ask (a|your) (grown-up|parent)|unlimited|forever`)
holds.

Homepage Jam Pass card (in season), the gift tag:

1. `Unwrap Jam Pass`
2. `this holiday`

(Screen readers get "Unwrap Jam Pass this holiday" before "Jam Pass, $4.99/month…". Every existing string on the card is
unchanged, including "A grown-up buys it. Cancel any time.")

/jam-pass, the "Get a Jam Pass" card (in season, not for an active or manageable pass), right under its heading:

3. `A gift for the whole family’s drawing time: no ads for you in any room, no ads for your signed-in guests in the Art Jams you host, and art postcards of the pictures you paint together.`
4. `A grown-up buys Jam Pass, signed in to their own account.`

**Release 4 (2026-11-30): line 4 is gone.** Gift Jam Pass is on sale on main, so a line saying a grown-up buys Jam Pass
for (or signed in to) their own account reads as the only way to get it. Line 3 stays, not for a gift holder who opened
"Subscribe to Jam Pass"; the card's existing "Give Jam Pass as a gift" link speaks for gifts. See "Integration notes,
release 4" at the end.

Line 3 is `p.family-gift` (the card's body text style, `#494c42`); line 4 is `p.family-gift-note` (0.86 rem). Lines 3
and 4 are inline in `FamilyPage.jsx` (2.4 says why); lines 1 and 2 live in `src/holiday/copy.js`. Each string exists in
exactly one place. Poster type for the tree: `Deck the page.` (5). No other new visible text.
Bot labels are the existing "Pip the bot" etc.

### 6.3 What the bots paint next to it

Painted on two overlays, `aria-hidden`, `pointer-events: none`:

- **Postcard overlay** `.xmas-postcard` (a canvas plus glow spans), exactly over the postcard image's content box.
  Instead of copying the image's CSS per breakpoint, it mirrors the image: on mount and on every `ResizeObserver` call
  on the image (never per frame) it sets `left = img.offsetLeft + img.clientLeft`, `top = img.offsetTop + img.clientTop`,
  `width = img.clientWidth`, `height = img.clientHeight`, `transform = getComputedStyle(img).transform` and
  `transform-origin` = the image's border-box centre expressed in the overlay's own box. On the homepage the offset
  parent is `.plans-sheet` (already `position: relative`); on /jam-pass the holiday CSS adds `position: relative` to
  `.family-example` (no layout effect; the figure's own 2° rotation then carries the overlay with it). Drawing happens
  in postcard pixels (1080 × 720) scaled to the overlay. H5 checks the overlay against the image within 0.5 px at five
  widths.
  - **Santa hat on the whale** (stroke plan `whaleHat.js`, 5.2), in postcard px, tilted −10° about the trim centre
    (305, 178) to follow the whale's back (the back line runs from (258, 190) to (352, 173); the eye is at (372, 218)):
    fur trim 98 × 20 centred on (305, 178), sitting on the head just behind the forehead; red body rising to a crown
    near (300, 100) and flopping back towards the tail; pompom r 12 near (366, 122), left of the sun's edge
    (the sun's left edge is at x ≈ 376 there); folds; ink outline `#181916`. The whale's eye stays uncovered.
    Inks/owners as 4.1 (Pip red, Momo fur, Zed outline). Why left of the eye and not above it: above the eye the hat
    would sit on the orange-red sun and vanish; the birds rule out a forward flop. Legibility floor: on the phone
    postcard (339 CSS px wide, scale 0.314) the trim must be at least 30 CSS px wide and the whole hat at least 34 × 26
    CSS px; if the render at that size does not read as a Santa hat at a glance, scale the whole hat up about the trim
    centre (up to 1.25×) before nudging anything else, keeping the pompom clear of the sun and the eye uncovered.
  - **Lights across the postcard's top**: tie points on the airmail border at y 22 to 30 postcard px across the full
    width, 4 swags sagging to y ≈ 52 (into the cream sky, above the stamp's top at y 65 and the sun's top at y 105),
    built by the same geometry code as 3.2 with `L` = 10 CSS px when the postcard is ≤ 400 px wide, else 12; bulbs
    `min(14, round(cssWidth / 34))`; same colours, owners, sockets, highlights and twinkle.
  - **Snowflakes in the postcard sky**: 4 flakes at (115, 80) 34, (705, 68) 28, (100, 335) 30, (770, 335) 26
    (centre and size in postcard px, size never under 12 CSS px), each a rim pass in `#3d8bf2` (width + 2) then a core
    pass in `#fffdf6`, so they read on the cream sky.
- **Card flakes** (homepage only) `.xmas-card-flakes`, a canvas over `.plan-pass`, under its text
  (`.plan-pass { isolation: isolate }`, canvas `z-index: -1`): white `#fffdf6` flakes with a `#4fd4e6` rim, six arms
  with V branches, sizes 16 to 28 px up to 600 px and 22 to 40 px above. Places are found, never fixed: the rectangles
  taken are the text extents of every child (`Range.getClientRects()` on its text, so a short bullet leaves room
  beside it), the tag, the bow and the ribbon, each grown by 10 px; seeded tries on a 12-cell grid pick up to 6 clear
  spots (at 375 px expect 3 to 4: right of the CTA, right of the short bullets, right of the small print). Fewer clear
  spots, fewer flakes; never a flake on text. One layout read per placement (at start and after a resize).
- **Bot tags**: the existing `.jam-tag` markup and CSS (`src/components/jam-poster.css`, global in the entry CSS) in a
  container `.xmas-bots` portalled into `.plans-sheet` (homepage) or `.family-example` (/jam-pass), positioned like the
  poster's `placeTags` (clamped to the container, labels slide left at the right edge, `data-idle` hides a parked tag).

### 6.4 The card's choreography

A small engine in `src/holiday/cardPaint.js` (lazy) reuses the poster's planner (`schedulePainters`, `flattenPainter`,
`curvePoint`, `QUANTUM` from `src/utils/posterPlan.js`, already in the entry, and `picturePhases` from the shared lazy
`posterPicture.js` chunk for the whale-hat plan). It draws to the two overlay canvases.

- **Trigger**: once per page view, when `.plans-sheet` (homepage) or the hero figure (/jam-pass) is ≥ 35% in view
  (`IntersectionObserver`), the tab is visible, and none of the calm conditions holds (7). The whale-hat plan is fetched
  when the block is within 600 px of the viewport; the run waits for it at most 1.5 s, then starts without the hat.
- **Bots enter** from 30 px below the block's bottom edge (spread across its width) and **park** along that edge.
- **Phases** (barriers like the poster's):
  - P0: the postcard wire swags (Zed, Momo, Fern, Zed), the hat's red body (Pip);
  - P1: the bulbs by colour owner (as 3.3), the hat's trim and pompom (Momo), its folds (Pip);
  - P2: the hat outline (Zed).
  - fillers (any bot, slack first): the snowflakes, card flakes first, then postcard sky flakes.
- **Pace**: `rate = clamp(makespan / 8 s, 120, 900)` px/s, so the whole decoration takes about 8 s at any width. Then
  the tags fade (`data-idle`), the glows start twinkling, `data-xmas="done"`.
- **Pause**: off screen, the rAF loop stops and resumes when back; tab hidden, the same; the snow preference turned off
  mid-run: everything is drawn finished at once and the tags leave. On /jam-pass there is no snow button, but the
  stored preference is honoured the same way.
- **Resize** mid-run: finish instantly at the new geometry. After the run: redraw finished at the new geometry.
- The rAF loop exists only while painting; afterwards the only motion is the CSS twinkle (paused by the same rules
  via a 4 Hz check that runs only while lit and visible).

---

## 7. Calm, pause, visibility, Save-Data

| Condition | Poster lights | Tree / Mona hat | Card + /jam-pass | Twinkle, bow tie |
|---|---|---|---|---|
| `prefers-reduced-motion: reduce` | drawn finished, no bots | the still poster shows the headline only (as today) | everything drawn finished at mount, no bots, no tags | off |
| Save-Data (`navigator.connection.saveData`) | drawn finished | no pictures at all (as today), so neither is fetched | drawn finished (the whale-hat plan, ≤ 2.5 KB, is still fetched; the tree and Mona hat are not) | off |
| snow paused (`snowPreference() === false`) | bots paint them as usual (the poster's own pause governs the poster) | as usual | drawn finished at trigger, no bots | off |
| poster pause button | the bots stop (as today) | stop | n/a | poster twinkle paused |
| off screen / tab hidden | as today | as today | painting paused | paused |
| Curator preview (`preview`) | none (no chunk) | none | n/a | n/a |

Decorative layers (`.xmas-poster`, `.xmas-postcard`, `.xmas-card-flakes`, `.xmas-ribbon`, `.xmas-bow`, `.xmas-bots`) are
`aria-hidden="true"`. The gift tag and the /jam-pass lines are ordinary text. No new localStorage, IndexedDB or cookie
keys (so `accountDeletion.js` wipe lists are unchanged); the snow preference is only read.

---

## 8. Lazy chunks and the homepage budget

| Chunk | Contents | Cap (gzip) |
|---|---|---|
| entry (index JS + CSS) | 2.1, 2.2, 2.3 only | **+380 B** against a `dist/` built from `7c6f5d8` (headroom 430 B, keep 50 B spare); advent item 14 must still PASS against `19d3f00` |
| `holiday-*.js` (`src/holiday/index.js` and its imports) | adapter, lights geometry, card engine, PassWrap / CardWrap / PostcardDecor, season list + plan merge, the gift-tag copy (lines 1 and 2 only) | 10 KB (9 KB until fixer round 2, item 6) |
| `holiday-*.css` (`src/holiday/holiday.css`) | ribbon, bow, tag, overlays, glows, keyframes, the fade override | 2 KB |
| `xmasTree-*.js` | the tree plan | 12 KB |
| `monaHat-*.js` | the Mona hat plan | 3 KB |
| `whaleHat-*.js` | the whale hat plan | 2.5 KB |
| `FamilyPage-*.js` growth | hooks, the two inline `<p>` lines (6.2, 3 and 4), two JSX lines; no new static import of any `src/holiday/*` module | 0.6 KB |

When each is fetched: `holiday` on homepage or /jam-pass mount, in season only; `xmasTree` when the tree's slot is next
(the poster's existing `prepare()` at 4 s of a headline round; never under Save-Data or reduced motion); `monaHat`
with Mona's own load; `whaleHat` near the block (6.4). No other network: no fonts, images or third-party requests
(the bow is inline SVG, the tag uses the already loaded Anton and body fonts).

**The wiring costs entry bytes too, and they are easy to miss.** Besides the code of 2.1 to 2.3, the entry grows by
(a) the `__vite__mapDeps` file names of the new dynamic import (the holiday JS and CSS and any shared chunk, about 25 B
gzip each, hashes do not compress), and (b) one `export { x as Y }` binding for **every entry-resident name the
holiday chunk imports** (`schedulePainters`, `flattenPainter`, `curvePoint`, `QUANTUM`, `BOTS`, `seeded`, `smooth`,
`snowPreference`, `localParts`, `readSeasonOverride`, `seasonActive`, React's hooks and `createPortal` if not already
exported, …; about 5 to 8 B gzip each). A rough estimate is ≈ 150 B (2.1) + ≈ 200 B (2.3) + ≈ 30 B (2.2) + ≈ 60 B
(a) + ≈ 80 B (b), i.e. **at or over the 380 B cap**. So build order step 4 measures with a **stub
`src/holiday/index.js` that already has its final import list** (every name it will import from the entry, each used
once) and the real `holiday.css` import, not an empty stub. Keep the chunk's entry imports few: import each needed
entry name once in `index.js` and pass it down, and prefer the chunk's own small copy of a trivial helper over a new
entry export when the helper is under ~100 B.

If the entry cap is missed, cut in this order: (1) shorten names and comments the minifier keeps (none should
survive); (2) move `useHoliday` out of `useSeason.js` into the HomePage call site as a plain effect; (3) drop the
"wait for the chunk" race in 2.3 step 1 (the lights then start at the next headline round when the chunk is late);
(4) drop the card engine's use of the entry planner (`schedulePainters`/`flattenPainter`) for a simple fixed per-bot
job list in the chunk, which removes their entry exports. Do not move holiday logic into the entry to "save a
request", and do not raise the 380 B cap: the remaining 50 B belong to the advent work.

---

## 9. Test plan

All browser checks run against `npm run build` output with an isolated `node server.js` (OS-assigned port, scratch
`DATA_DIR`, `PB_URL= POCKETBASE_URL= AI_COLORING_ENABLED= OPENROUTER_API_KEY= STRIPE_SECRET_KEY= STRIPE_CHECKOUT_ENABLED=`,
`NODE_ENV=test`, an in-memory `ADMIN_KEY` for the override endpoint `PUT /api/admin/advent/season`), every request not
for the test server aborted and counted, `TMPDIR=/tmp/claude-1000/holiday-tmp`. "Buyable" prices use site-ui-verify's
`buyable(context)` route (configured: true, `$4.99/month`, `$49/year`). The **season clock** is Playwright's
`page.clock.install({ time })` with a local time zone per case; poster determinism is the poster's own (seeded plans,
fake clock), as `scripts/poster-verify.mjs` already does.

### 9.1 New: `scripts/holiday-ui-verify.mjs` (add it to the release gates next to poster-verify)

- **H1 Off season is byte-identical.** Build a baseline `dist/` from `7c6f5d8` in a scratch folder (`git archive` +
  symlinked `node_modules`), serve it and this branch's `dist/` from two servers with identical data. For clocks
  `2027-01-01T00:00:05`, `2027-01-15T12:00`, `2026-11-27T23:59` (local, two time zones) and for `2026-12-10` with
  override `off`, at 375 × 667 and 1280 × 800: (a) no request matches `/holiday|xmasTree|monaHat|whaleHat/` and the
  request count equals the baseline's; (b) `document.body.outerHTML` after 3 s, with asset hashes normalised, is
  identical (homepage and /jam-pass, plain and buyable); (c) sha256 of both poster canvases (`toDataURL`) at fake-clock
  t = 2 s, 6 s, the end of round 0, and 50% of the Mona round are identical; (d) screenshots of `.home-plans` and of
  /jam-pass `main` have 0 differing pixels (sharp raw compare).
- **H2 Lights.** Clock `2026-12-07T09:00` local: `.xmas-poster` exists before round 0 starts (chunk not delayed);
  `data-lights` goes waiting → painting → lit within round 0; bulb count matches 3.2 for the width; each bulb's body is
  drawn by its colour owner (test hook `data-bulbs-by="p,f,m,z counts"`); glows animate only after lit. Frames:
  `lights-25`, `lights-100`, `lights-round2` (the lights survived the fade). With the chunk route delayed 3 s: the
  first round starts by 1.8 s as today and the lights arrive in the next headline round.
- **H3 Tree round.** Season order `xmas-tree, mona-lisa, snail, whale` (`data-pictures`, `data-round`); frames at
  18%, 45%, 100%; `data-phase` reaches 5; only Pip draws in phase 4; the star is the last drawn mark (the last lights-free segment colour is
  `#ff9f1c` or `#ffdc9c` at the star's box); the caption is the headline caption; the caption box height is the same
  as off season (± 0 px) at 375 and 1280.
- **H4 Mona hat.** `data-phase` runs to 7; frames `mona-hat-0` (portrait done, no hat), `mona-hat-50`, `mona-hat-100`;
  no hat-ink pixels inside the eye dab boxes or below y 178 plan units; the portrait's phase barriers 0 to 3 fall at
  the same fractions of their phase as off season (±3%: same pace); with `monaHat` blocked, the Mona round still runs.
- **H5 Overlay geometry.** At 375, 768, 861, 1024, 1280 px on both pages: the postcard overlay's four corners (from its
  box and computed transform) match the image's content box within 0.5 px; the hat's trim centre lands within 2% of
  the postcard width of the whale-head point (305, 178) mapped through the same transform.
- **H6 Card run.** Scroll the homepage to `.plans-sheet`: nothing is painted before 35% visibility; then tags labelled
  "<Name> the bot" move, `data-xmas="painting"`, `"done"` within 10 s of fake clock; tags idle and hidden after;
  frames `card-0`, `card-50`, `card-100` at 375 and 1280. Same on /jam-pass for the hero postcard.
- **H7 Copy.** Exact strings 1 to 5 of 6.2 present in season, absent off season; the /jam-pass lines absent for an
  active pass (seed `.billing.json` as site-ui-verify `seedJamPass` does, with a mock auth endpoint as its cloud runs);
  `.plan-pass li` texts and `.plan-small` identical to off season; the price text identical with `buyable`; holiday
  strings match none of `/gift (code|card)s? (to|for)|send (it|a|the|jam)|redeem|buy (it )?for (someone|a friend|them|your)|limited|hurry|only \d|sale|% off|discount|deal|free trial|ask (a|your) (grown-up|parent)|show a grown-up|unlimited|forever|\$|\d/i`
  and none says "gift card" or "gift code".
- **H8 Calm.** `reducedMotion: 'reduce'`: everything finished at first paint; `document.getAnimations()` on holiday
  elements is empty; rAF calls counted by an init-script wrapper are 0 after 1 s on a scrolled-to card (the poster is
  still, as today). Save-Data (init script defining `navigator.connection = { saveData: true }`): no `xmasTree` or
  `monaHat` request, lights and card finished, no animation.
- **H9 Pause.** Poster pause button → glows `animation-play-state: paused` within 300 ms; snow toggle off mid card run
  → finished instantly, tags gone, twinkle paused; card scrolled off screen → rAF stops; `visibilitychange` to hidden →
  paused; each resumes.
- **H10 New Year in an open tab.** Clock `2026-12-31T23:59:20` local, run 70 s: every `.xmas-*` element is gone, the
  /jam-pass lines are gone, the next picture slot is not the tree; no errors.
- **H11 Layout shift.** `layout-shift` entries (buffered) over load + 12 s, with the page scrolled to `.home-plans`
  before the chunk arrives (chunk route delayed 2 s) and again after: no entry whose sources are inside `.home-plans`,
  `.jam-poster`, `.family-card` or `.family-example`; total no higher than the H1 baseline + 0.001 at 375 × 667 and
  1280 × 800.
- **H12 Performance (Android-like).** 375 × 667, DPR 2.625, CDP `Emulation.setCPUThrottlingRate { rate: 4 }`, real clock:
  wrap `requestAnimationFrame` callbacks in an init script and record durations during round 0 (lights painting) and
  during the card run: median < 4 ms, p95 < 10 ms; `longtask` observer: none over 50 ms from the moment the chunk is
  requested to 15 s later (chunk evaluation included).
- **H13 Bundles.** Entry growth vs `7c6f5d8` ≤ 380 B gzip; each chunk within its cap (section 8); run
  `node scripts/advent-ui-verify.mjs --baseline-dist <dist from 19d3f00>` and require its item 14 PASS.
- **H14 Network.** In season: exactly the chunks of section 8 at the moments stated; zero aborted off-site requests.
- **H15 Placement and contrast.** No overlap between ribbon, bow, tag, card flakes and any text rect (Range rects),
  the price, the CTA, the JAM PASS label, the heading above the sheet, or the postcard picture area (tag); no
  horizontal scroll at 375 px; tag text contrast ≥ 4.5:1; the poster bulbs and wire cover ≤ 6% of the first row's
  letter pixels (mask from the frame capture) and reach no lower than 15% of its cap height plus one bulb; the part of
`.xmas-poster` above the stage (the `lift`) overlaps no text or control rect of the masthead above it at 375, 768 and
1280 px.

Frames go to `SHOTS=<dir>` (default under the OS temp folder) for a human look at 375 × 667 and 1280 × 800.

### 9.2 Changes to existing gates

- `scripts/poster-verify.mjs`: install its fake clock at `2027-01-12T12:00:00` local by default (the season would
  otherwise reorder its pictures from 2026-11-28 on), plus `HOLIDAY=1` to run its tour in season as a smoke test.
  Its expectations do not change.
- `scripts/site-ui-verify.mjs`, `scripts/events-ui-verify.mjs`, `scripts/advent-ui-verify.mjs`: must pass unchanged
  in season (today's date) and with `--baseline-dist` for advent. site-ui-verify's `.plan-pass li` checks keep passing
  because the holiday adds no `li`.
- `npm run lint` (zero warnings), `npm run build`, `node --check server.js` (server untouched).

### 9.3 Unit tests (name them when reporting)

`node --test test/holiday.test.mjs test/poster-plan.test.mjs test/poster-strokes.test.mjs test/poster-switch.test.mjs test/season.test.mjs`

`test/holiday.test.mjs` (new): the three plans validate and fit their gzip/raw caps; the merged Mona plan validates
with `slowPhase: 3`, and `picturePhases` slows only phase 3 and rests only its last `beats` jobs; the tree validates
with `slowPhase: 4` and only Pip has phase-4 jobs; a plan without `slowPhase`
decodes exactly as before (deep-equal against the `7c6f5d8` decoder output for monaLisa, snail, whale); a plan with 5
phases and no `slowPhase` is rejected; lights geometry (counts, sag, every bulb inside the layer, owners by colour) at
widths 320 to 1400; flake placement never intersects a taken rect over 500 seeded layouts; the season list order and
the `data-poster-pictures` rule; `loadHoliday` returns null off season and with override `off`; the copy strings
against the H7 rules (lines 1 and 2 from `copy.js`; lines 3 and 4 by reading `FamilyPage.jsx` as text). `test/poster-plan.test.mjs`: budgets for the three new plan files. The regenerated
`monaLisa.js` is byte-identical (sha256) to the committed one.

---

## 10. Files to touch

Entry (budgeted, 8): `src/hooks/useSeason.js` (`loadHoliday`, `useHoliday`), `src/components/JamPoster.jsx` (2.3),
`src/components/HomePage.jsx` (2.2).

Lazy: `src/components/FamilyPage.jsx` (2.4, 6.1, 6.2), `src/utils/posterPicture.js` (4.3), new `src/holiday/index.js`
(exports `poster`, `PassWrap`, `CardWrap`, `PostcardDecor`), `src/holiday/posterLights.js` (3.2 to 3.4),
`src/holiday/cardPaint.js` (6.4), `src/holiday/geometry.js` (pure: lights, flakes, placement, the postcard mirror
maths; imported by the Node tests), `src/holiday/pictures.js` (3.1, 4.3), `src/holiday/copy.js` (6.2),
`src/holiday/holiday.css`, generated `src/data/poster/xmasTree.js`, `monaHat.js`, `whaleHat.js`.

Offline and tests: `scripts/poster/build.mjs` (5.1, 5.2), `scripts/poster/render.mjs` (5.3),
`scripts/poster-verify.mjs` (9.2), new `scripts/holiday-ui-verify.mjs`, new `test/holiday.test.mjs`,
`test/poster-plan.test.mjs`, `ASSET_CREDITS.md`, this spec.

Not touched: `server.js` and `server/*`, `src/data/season.js`, `src/data/posterPictures.js` (off-season list stays
the source of truth), `SeasonBanner`, `SeasonSnow`, `SeasonEffects`, `accountDeletion.js`, any canvas/room code.

## 11. Build order

1. `paintTarget` refactor; monaLisa.js sha gate. 2. Tree and hat scenes; render and look; budgets. 3. posterPicture
`slowPhase` key + unit tests. 4. Entry hooks (2.1 to 2.3) with the stub chunk of section 8 (final import list)
and measure the entry growth before writing anything else in
the chunk. 5. Poster adapter and lights. 6. Card engine, ribbon, bow, tag, /jam-pass. 7. holiday-ui-verify H1 first
(byte identity), then the rest; the existing gates; commit on `wip/holiday`.

---

## Review notes (spec critic, 2026-11-29)

Checked against the code at `7c6f5d8` (`useSeason.js`, `JamPoster.jsx`, `posterPicture.js`, `posterPlan.js`,
`posterPictures.js`, `HomePage.jsx`, `home-plans.css`, `jam-poster.css`, `FamilyPage.jsx`, `adventLocal.js`) and the
postcard image (the whale's eye is at (371, 217) postcard px, as 6.3 says; the back runs at y ≈ 172 to 182 between
x 280 and 330, so the trim centre (305, 178) sits on the head). No build, lint, test or verify script was run for this
review; only the spec changed. What changed and why:

1. **Plan key renamed `finale` → `slowPhase` (4.3, 9.3).** The picture entry already has `finale`, the slow-down
   factor passed to `picturePhases` (`JamPoster.jsx:518`, Mona `finale: 3`). A plan key of the same name holding a
   phase index (also 3 for the merged Mona) would read as the same thing and break silently when they differ.
2. **The tree's star is its own phase (3.5, H3, 9.3).** Inside one phase the scheduler does not order different bots'
   last jobs, so "the star is the last mark" in a shared phase 3 with Zed's outlines was not guaranteed. Now phase 3
   is the outlines at normal speed and phase 4 is Pip's star alone (`slowPhase: 4`, entry `finale: 2`, `beats: 1`);
   the barrier makes it last. `data-phase` reaches 5.
3. **Copy module split (2.4, 6.2, 8).** `copy.js` imported by both FamilyPage (statically) and the holiday chunk would
   become its own shared chunk that FamilyPage loads statically, so /jam-pass would request it **off season** and fail
   H1(a). Lines 3 and 4 are now inline in `FamilyPage.jsx`; `copy.js` keeps the tag lines for the holiday chunk only.
4. **Entry budget accounting (8, build order).** The +380 B plan left out two costs that land in the entry: the
   `__vite__mapDeps` file names of the new import and one `export` binding per entry-resident name the chunk imports
   (posterPlan, bots, strokes, season, adventLocal, React). A rough estimate puts the total at or over 380 B, so step 4
   now measures with a stub chunk that has its final import list. Added cut (4) (the card engine without the entry
   planner) and kept the cap. `loadHoliday` reuses the existing `computeActive()` instead of inlining its body again.
5. **Poster lights layer box (3.2).** The entry rule `.jam-poster-stage canvas { inset: 0; height: 100%; transition }`
   also matches `.xmas-lights`, so `.xmas-poster` needs an explicit height (`calc(100% + lift)`) and DPR sizing like the
   poster's own canvases. H15 now also checks that the lift does not cover anything above the stage.
6. **Mona hat timing (4.2).** `seconds: 38` is now derived from the measured makespans (the engine's rate is
   `makespan / seconds`), not guessed, so H4's ±3% pace check can pass at both widths.
7. **Whale hat legibility at 375 px (6.3).** At the phone postcard width (scale 0.314) the specified hat is about
   31 × 28 CSS px. Added a floor (trim ≥ 30 CSS px, hat ≥ 34 × 26) and a rule to scale it up to 1.25× if the render
   does not read as a hat. Recorded why it sits forward of the eye: the sun is directly above the eye and a red hat on
   it would vanish.

Checked and left as written:
- **Copy is true.** The benefits named match the existing ones: "No ads for you, in any room" (HomePage), signed-in
  guests ad-free in an Art Jam you host and art postcards (FamilyPage). No gift purchase, code, sending or redeeming is
  stated or implied, and line 4 says so outright. "A grown-up buys it. Cancel any time." stays. The tag "Unwrap Jam Pass
  / this holiday" is the wording the task gave as an example; it gives a child no instruction and has no price, urgency
  or discount.
- **Jan 1 revert.** Every entry hook is a no-op off season that uses no randomness, no chunk is requested, and H1
  compares DOM, canvas hashes, pixels and request counts against a `7c6f5d8` build. H10 covers a tab that is open over
  New Year.
- **Placement.** On wide screens the postcard (`.plans-sheet > img`, absolute and vertically centred) leaves the top of
  the card's right side clear, so the bow and tag fit there. On phones the card stacks under Free, and the 20 px
  padding takes the ribbon. H15 asserts both.


---

## Builder notes (2026-11-29)

Built on `wip/holiday` as specified, with these departures (each measured, not guessed):

1. **Chunk entry `src/holiday/holiday.js`** (not `index.js`): Rolldown names a chunk after its entry file, so this
   gives `holiday-*.js` / `holiday-*.css` (what H1/H14 look for) instead of a second `index-*.js`. It re-exports
   `poster` (`posterLights.js`) and the three components, which live in `card.jsx` (a file exporting only
   components, for the lint's fast-refresh rule); the season's picture list is `pictures.js`, the glows `glow.js`.
2. **JamPoster has its own `import()` site.** Importing `loadHoliday` from `useSeason.js` in `JamPoster.jsx` made
   Rolldown move `useSeason.js` out of the entry into the NavDoodles shared chunk (+500 B gzip on its own). JamPoster
   instead runs the same test inline (`seasonActive(localParts(), readSeasonOverride())`, both already in shared
   chunks) and imports the chunk itself; `useSeason.js` keeps `loadHoliday`/`useHoliday` for HomePage and FamilyPage.
   The module system loads the chunk once. Entry growth against `7c6f5d8`: **+269 B gzip** (cap 380; H13).
   **No wait for the chunk (2.3 step 1 replaced).** Waiting for it before the first round left the stage at its
   150 px placeholder until the chunk came, and sizing it then shifted the page (H11: CLS 0.069 at 375 px with the
   chunk 2 s late, against 0 for `7c6f5d8`). The poster starts on the font exactly as before; the adapter, when it
   arrives, puts the lights in the round being planned, or, when round 0 began less than a second ago, starts round 0
   again with them through a `replay` callback (the resize fast-forward); later than that, they come with the next
   headline round. H2 covers all three.
3. **Cut (4) taken from the start**: the card engine (`cardPaint.js`) has its own small scheduler (phases with
   barriers, snowflakes in the slack, a park), so the chunk imports nothing from the entry (React comes from the
   shared jsx-runtime chunk, bots/season/advent from their own chunks). The snow preference reader and the seeded
   generator are copies in the chunk (`calm.js`, `geometry.js`).
4. **Glows**: three canvases (a third of the bulbs each, twinkling out of step like a chaser string) instead of one
   span per bulb, and the poster's lights layer is only the band the lights hang in, with **no z-index**. A trace at
   4x CPU throttle showed the 12 animated spans plus `z-index: 1` over the poster's ever-changing canvases made each
   compositor commit 3 to 4 times dearer (59 long tasks in 9 s against 11 for `7c6f5d8`); now it is close to the
   baseline (see H12 below).
5. **Lift**: `posterLightsSize(width, unit, room)` keeps the layer out of the room above the stage (up to the
   masthead kicker, less 2 px), never below what the tie loops need. At 1280 px the rotated kicker reaches 2.5 px
   into the spec's 17 px lift.
6. **Gift tag and bow placement**: the tag's notch and hole are at its right end, towards the bow, with a cream
   string to the knot (`.xmas-string`); it hangs left end down (-4 deg). On wide screens (861 px and up) the top band
   runs just above the JAM PASS label (`--ry: clamp(...) - 11px`) and the bow sits on the card's corner (knot at 30 px,
   76 px wide), reaching at most about 6 px above the card: the heading's own text box ("Better with a pass.", Anton
   at up to 5.4 rem) comes within 7 to 8 px of the card's top at 861 to 1280 px, so a bow 22 px up would sit on it.
7. **Tree**: the scene's areas go through `paintTarget` (the Mona Lisa's three marker passes, phases 0 to 2); the lines
   and dabs (lit edges, garlands, baubles, ribbons, snowflakes, outlines, two snow drifts) are phase 3; the star is
   phase 4, Pip's alone. Stroke share: Pip 15%, Fern 26%, Momo 27%, Zed 32%; 5.96 KB gzip.
8. **Hats**: the whale's hat is scaled 1.18 about the trim centre (the legibility floor: its trim is 36 CSS px wide at
   339 px); its trim centre lands 6 to 8 postcard px from (305, 178) at every width (H5). Mona's hat: lowest mark at
   plan y 177.
9. **`MONA_HAT_SECONDS` = 36.7**: the plans' makespans gave 36.3 s; in the browser the portrait's barriers then came
   1.3% early (letters fill the hat phases' slack), so 36.7 s. H4 measures 0.987 to 0.995 of the off-season times.
10. **poster-verify**: every server it starts gets the season override `off`, and its fake clock starts on
    2027-01-12 12:00 local, except on admin pages (their session, stamped by an init script with the real date, read
    as expired in 2027). `HOLIDAY=1` skips both.
11. **H12 as written cannot hold for the page**: `7c6f5d8` itself, in season, has long tasks over 50 ms on a 4x slowed
    CPU at 2.625 DPR (compositor commits of the poster's canvases and the advent snow). The check compares medians of
    three runs against `7c6f5d8` with the season on: no long task at all while the bots paint the Jam Pass block, and
    at most two more (none longer than the baseline's longest + 30 ms) while the page starts and round 0 plays.
    Animation-frame callbacks are measured as specified (median well under 1 ms). **Open**: in the last full run
    (machine shared with other agents' browser checks, load average about 6) the block window had a median of 1 long
    task against 1 for `7c6f5d8`, and the start window 3 against 3 but its longest task was 94 ms against 55 ms. A
    trace puts the extra one in a timer task: most likely the round-0 replay when the chunk lands after the poster
    started (one more round planning, as a resize does). Dropping the replay (lights from the next headline round
    when the chunk is late, the spec's own cut 3) would remove it; left for the reviewer to decide.
12. **Card flakes and the card run**: one small canvas per card flake (not a whole-card canvas), and the plan is
    made in a task of its own after measuring; a trace of the card run at 4x throttle showed the whole-card canvas,
    repainted every frame, in most of its long commits.
13. **Verify clocks**: wall-clock times are converted to instants in each case's time zone (a plain `new Date(...)` is
    read in the test machine's zone, which put "2026-11-27 23:59 Tokyo" in season).

## Fixer notes, round 1 (2026-11-29)

Defects from the first verification (visual V1 to V6, performance D1 to D4), each reproduced before and after.

1. **D1, long tasks while the bots paint the Jam Pass block.** Traces of the card run at 4x CPU throttle (375 px,
   2.625 DPR) found the cost was not the card's own canvases: while anything on the page painted (the bots' tags
   moving, the card's ink), the browser copied the poster's off-screen canvases out again on every frame
   (`Canvas2DResourceProviderSharedImage::ProduceCanvasResource`), which kept the main thread busy 99% of the time
   (`7c6f5d8`: 63%). With the stage's canvases hidden, those copies stopped and frames ran at 60 per second again. So
   `posterLights.js` marks the stage `data-xmas-away` while it is more than a screen from view (an
   IntersectionObserver with `rootMargin: 100% 0px`) and `holiday.css` gives its canvases `visibility: hidden` then;
   they are back a screen before they can be seen. H9 checks both directions. Tried and dropped: the card's ink as SVG
   paths revealed with `stroke-dasharray` (its paint cost more than the canvases once the poster was quiet), and
   `will-change` on the card layers or on the poster's canvases (no change). Measurements: item 9.
2. **D2, the round-0 replay.** In season the poster now holds the first round's plan for the holiday chunk, at most
   0.7 s after the font (`xWait` in `JamPoster.jsx`, inside `proceed`, after the stage is sized, so nothing moves and
   H11 holds). When the chunk is in time, round 0 is planned once, with the lights, and is never replayed; when it is
   later, the round starts without it and the builder's replay (under 1 s) or next-round rules apply as before (H2's
   late-chunk cases). Off season `xWait` is null and nothing waits: poster-verify's path is unchanged.
3. **V3, a small reflow mid-run.** `cardPaint.js` used to finish at once (no bots) on any size change. Now a change of
   at most 1 px in the postcard's size, 6 px in its position and 12 px in the card's height only lays the overlay
   again and the bots go on; anything bigger finishes as before. The sheet is observed too, so the overlay follows the
   postcard when something above it grows. New H6 check (the card 2 px taller 0.6 s into the run): `3044b8d` went
   straight to `done`; now the bots keep painting and the overlay ends exactly on the postcard.
4. **V1/D3, the gift tag over the JAM PASS label under 375 px.** Below 375 px the tag is squarer (UNWRAP / JAM PASS /
   this holiday, `width: 4.3em`), without the string, its hole end tucked under the bow's left loop. H15 now runs at
   320, 360, 375, 414, 768, 861, 1024 and 1280 px (3044b8d failed 320 and 360).
5. **V4, a bigger bow** where the card has room: 76 px from 400 to 600 px (was 64), 84 px from 601 px (was 70), 96 px on
   the homepage card from 861 px (was 76) and 92 px on /jam-pass (was 76); the knots, strings and the tag's place move
   with it. Under 400 px it stays 64 px: the tag needs that room.
6. **V6, name tags on top of each other.** In the card run a working bot's label that would cover another working
   bot's drops a line (22 px) below it, eased over a few frames, and comes back up once they part. Sampled every
   100 ms of a run, a label covered another in 57 of 80 samples at 1280 px and 68 of 80 at 375 px before; now 12 and 8
   (the rest are labels passing each other mid-ease).
7. **V2, /jam-pass line 4** is now `A grown-up buys Jam Pass, signed in to their own account.` It says nothing either way
   about gift codes, so it stays true if the Gift Jam Pass work (`wip/gift`: signed-in grown-up buyers) ships. When the
   two branches meet, the gift work may want its own holiday line; this one needs no change for it.
8. **Not changed**: V5 (bulbs hanging over the top of the picture frame and the letters at 1280 px: a taste call the
   verifier accepted as lights hung in front) and D4 (poster-verify's 600 ms start-up limit: the season is off there,
   and the holiday's only code in that path is the `seasonActive` test and a null `xWait`).
9. **Measurements** (375 x 667, 2.625 DPR, 4x CPU throttle, season on by the override, machine load about 3 to 4).
   A trace of 6 s of the card run: main thread busy 5933 ms (`3044b8d`), 5716 ms (now), 3777 ms (`7c6f5d8`, no card);
   frames 298, 350, 360; canvas copies 2133, 1426, 1208 ms; longest task 31, 26, 19 ms. What the card run still costs
   is about 5 ms a frame at 4x (layer updates for the moving name tags about 2 ms, style and script about 2 ms, its own
   canvases under 1 ms). Long tasks over 50 ms in the 10 s after scrolling to the block, four runs each without
   tracing: `3044b8d` 1, 1, 1, 0 (each about 80 ms after the scroll); now 0, 0, 0, 0. H12 (three runs each against
   `7c6f5d8`): the block 0, 0, 0 against 0, 0, 0; the start a median of 4 long tasks against 2, the longest 81 ms against
   71 ms (the first verification had 104 against 61). In the full gate run H12 passed again (start 4 against 2, longest
   77 against 54 ms; block median 0), but its first run had three block tasks of 57 to 64 ms in the same run as a 218 ms
   start task, a load spike from other runs on the machine; runs 2 and 3 had none. H13: the homepage entry +289 to
   +306 B gzip against `7c6f5d8` across builds (cap 380), the holiday JS 8895 B, its CSS 1451 B. H2: the lights layer
   is now in place before round 0 is released (no replay).

## Fixer notes, round 2 (2026-11-29)

Defects from the second verification: VJ2-1 (medium), P1 (medium), P2 (low). Each was reproduced on `6d06393` and
checked again after the fix. Measurements are in item 8.

1. **VJ2-1: a postcard flake left as a flat blue blob on /jam-pass.** Each flake is a thick blue rim and then a thin
   paper core. The two were handed out one at a time from the filler queue, so the core could go to a bot whose clock
   was ahead of the rim's bot. The core was then painted first and the rim covered it. Seen at 375, 768 and 1280 px
   (the flake at (115, 80), and at 1280 px also the one at (770, 335)). The queue now holds whole flakes: rim then
   core, given to one bot together (`costOf` counts both). New H6 check on /jam-pass at 375, 768 and 1280 px: each of
   the four flakes has its white core after the run, against the reduced-motion render. `6d06393` fails it at all
   three widths (core 0 px against 13 to 39); now it passes.
2. **P1: the name tags.** A trace of the /jam-pass run (375 px, 4x) put the cost in Chrome re-layerizing the page on
   every frame (`Layerize`, plus style and pre-paint) because each tag's inline `transform` changed on every frame.
   `will-change`, containment and moving the labels did not help. Hiding the tags took the frame from 5.9 to 3.1 ms.
   The tags now move by Web Animations on the compositor: `motion()` turns each bot's timed segments into keyframes.
   Points that lie within a pixel of the straight, even-paced line between their neighbours are dropped (`simplify`).
   The labels' nudges (kept inside the right edge, dropping a line below another working label, eased) are worked out
   ahead at 60 steps a second. A label gets an animation only if it ever moves. The run's clock is still the frame
   clock. On the first frame (and again after a pause) the animations' `startTime` is set to that clock, so the
   compositor's tags and the canvas ink keep in step. Off screen or in a hidden tab the animations pause with the
   run. On a page whose frame clock is not the animation timeline (Playwright's paused clock) the tags follow the
   frames (`currentTime` each frame), so the fake-time checks and their frames still show them on the ink. When the
   run ends or is finished early, `commitStyles()` keeps each tag where it is and the animation is cancelled. Tried and
   dropped: tags drawn into a canvas (dearer: a canvas the size of the block copied every frame), a shadow root
   (little gain), and animating a label only while it is nudged (many short animations, no gain).
3. **P1: the overlay canvas.** In the same trace, `ProduceCanvasResource` (the copy of a changed canvas, paid on the
   main thread on a phone without a GPU canvas) cost about 1.3 ms a frame for the full postcard. The canvas is now only
   as tall as the lights and the hat reach (about 30% of the postcard). A flake below that band gets a small canvas of
   its own, as the card's flakes do. H5's hat check reads the same first canvas and passes.
4. **P1: start-up.** The keyframes made the run's one planning task about 120 to 230 ms long at 4x. The start now
   runs as a series of tasks: measure, then plan, then timing, then keyframes, then one task per tag's animations. The
   longest is under 40 ms at 4x (1280 and 375 px, 2 to 3 runs). The hat observer disconnects once the hat plan is
   fetched (an observer left on is worked out again on every frame). A resize while the run is still being planned is
   now looked at again once planning is done (it used to be dropped).
5. **Found while checking P1: the tags were 70 px too high.** `.xmas-bots` reaches 70 px above and below the sheet,
   but the tags were placed in the sheet's coordinates. Every arrow sat 70 px above the ink it was painting, and the
   bots "stepped aside" 78 px above the block's bottom edge. They are now placed in the layer's coordinates (`ROOM` in
   `cardPaint.js`, next to the CSS). New H6 check: the tags end on the block's bottom edge, in the layer's
   untransformed coordinates. `6d06393`: -70 px for all four at 375 and 1280 px on both pages; now 0.
6. **P2: round 0 with the lights at 1280 px.** The three glow canvases were made when the lights were planned. They
   sat at opacity 0 through round 0 and made each frame's layerization dearer (Layerize over 7 s: 794 ms for
   `7c6f5d8`, 966 to 993 with the glows there, 912 to 915 with them hidden). They are now made when the bulbs are lit
   (and remade on a later re-plan). The postcard's three glow canvases do the same: they are made when its bulbs are
   lit, at the end of the run. H2's "no twinkle before lit" check now expects no glow layers before lit and three
   twinkling groups after. What round 0 still adds is the lights canvas itself and the lights' strokes, about 1 ms a
   frame at 4x on a poster that is already far over budget (item 8).
7. **Budget.** The compositor-driven tags, the task split and the flake grouping cost about 0.8 KB gzip in the lazy
   holiday chunk (8895 to 9710 B). Its cap is now 10 KB (H13, section 8). Only `src/holiday/*` changed, so the
   homepage entry is unchanged in content: 159057 B gzip against 158760 for `7c6f5d8` (+297, cap 380; `6d06393`
   159049, the difference is the chunk file names).
8. **Measurements.** 4x CPU throttle, real clock (in season), PB, Stripe and OpenRouter env empty, scratch data.
   375 x 667 runs at 2.625 DPR, 1280 x 800 at 1. Machine load about 1.5 to 3. Script: `pw/holiday/fix2/exp.mjs`, the
   verifier's method (main-thread RunTask summed between BeginMainThreadFrame, 7 s). Two runs each, interleaved,
   median ms per frame:
   - /jam-pass card run, 375 px: now 3.27 and 3.04 (p95 4.62, 4.54); `6d06393` 4.85, 4.75; `7c6f5d8` 0.56, 0.55.
     Layerize 482 to 15 ms over 7 s.
   - Homepage block, 375 px: now 8.95, 8.37; `7c6f5d8` 8.96, 8.12; `6d06393` 11.67, 11.43.
   - Homepage block, 1280 px: now 12.87, 12.34 (11.91, 12.76 once the postcard glows wait for lit); `7c6f5d8` 8.97,
     9.14; `6d06393` 15.3, 14.82.
   - Round 0, 1280 px: now 19.77, 19.27 (345 and 350 frames); `7c6f5d8` 18.81, 18.46 (371, 353); `6d06393` 19.8,
     19.5 (350, 354).
   - Round 0, 375 px: now 15.11, 16.09; `7c6f5d8` 14.94, 17.8.

   The verifier's `perf.mjs` (CDP TaskDuration per rAF frame, three runs) agrees:
   - /jam-pass run: 2.68, 3.0 and 2.93 ms a frame at 375 px; 2.45 to 2.96 at 1280 px; `7c6f5d8` 0.3.
   - Homepage block: 7.85 to 8.3 at 375 px against 6.47 to 6.81; 10.57 to 11.49 at 1280 px against 7.79 to 8.34.
   - Round 0: 14.3 to 14.8 at 375 px against 13.3 to 13.6; 17.5 to 18.2 at 1280 px against 16.3 to 17.0.

   What the 1280 px block still adds over `7c6f5d8`, about 3 ms a frame:
   - style and pre-paint for the 8 animated tag and label elements, about 1 ms;
   - layer updates in the commit, about 0.75 ms;
   - the card engine's script, about 0.4 ms;
   - the holiday canvases' copies, 0.42 ms.

   The page without the holiday is already 8 to 9 ms a frame there. Most of that is the advent snow canvas (1280 x
   800), copied on every frame for about 5 ms.

   Long tasks:
   - Card run: none over 50 ms in the traces. One task of exactly 50 ms showed in perf.mjs run 1 at 375 px.
   - Start of the run: each planning task is under 40 ms (was one task of 120 to 230 ms with keyframes, about 50
     without).
   - Round 0 at 1280 px: [86] and [59, 58, 88] against `7c6f5d8` [77] and [102].

## Integration notes, release 4 (2026-11-30)

Merged `wip/holiday` fb4f3fb into `release/r4` (from main 146a527). Main had moved on from 7c6f5d8: season-end
(`endsOn` 2026-12-30), Gift Jam Pass on sale, sketchbook, email, the advent snow day, dormant advent ads and the
Inktober takedown.

1. **Conflict, `FamilyPage.jsx`**: kept main's gift card states (`showGiftBuy`, the gift holder copy, "Give Jam Pass as
   a gift") and the holiday hooks, ribbon, bow and postcard decorations. `CardWrap` stays first in `.family-card`.
2. **Copy**: line 4 dropped (see 6.2). Line 3 shows in season on the "Get a Jam Pass" card, not for a gift holder who
   opened "Subscribe to Jam Pass". The homepage tag ("Unwrap Jam Pass / this holiday") is unchanged; it names no buyer,
   the card still says "A grown-up buys it.", and H15 now runs with the gift link on the card (no overlap at 320 to
   1280 px).
3. **Season-end**: `loadHoliday` called `computeActive`, which season-end removed (after a plain merge it
   is an undefined name, a ReferenceError at the first in-season call). It now asks `computeNavLink() === "advent"`, the same clock as
   `useSeasonActive`. The poster adapter has its own 30 s check (`seasonActive`), so from local midnight on December 31
   everything goes, open tabs included (H10 now crosses Dec 30 to Dec 31; H1 has a Dec 31 case).
4. **holiday-ui-verify**: the baseline is `146a527` (env `HOLIDAY_BASE` overrides); H7 checks the one /jam-pass line
   and the homepage gift link; H15 runs with Gift Jam Pass on sale.
5. **Sizes against 146a527**: homepage entry +291 B gzip; FamilyPage +117 B; holiday JS 9709 B, CSS 1451 B, xmasTree
   5805 B, monaHat 935 B, whaleHat 691 B (all lazy, in season only).
6. **poster-verify**: the default run (clock 2027-01-12, override off) passes 47/47. `HOLIDAY=1` fails at the tour
   (item 1: "timed out waiting for the picture "mona-lisa" to arrive"): in season the first picture is the tree, and
   the tour's expectations are off-season ones (builder note above). fb4f3fb fails the same way on its own.

## Focus fix notes, round 1 (2026-11-30)

Release gate for 2026-11-30: poster-verify item 20 failed in season at 1280 px, and `HOLIDAY=1` poster-verify stopped
at the tour. The owner's direction: the homepage's first load matters more than when the decorations come; they
may start after the poster's first cursor moves or its first round.

1. **The poster's start is the off-season start (replaces 2.3 step 1, Builder note 2 and Fixer round 1 item 2).**
   Before, JamPoster held round 0's plan for the holiday chunk (up to 0.7 s) and HomePage fetched the same chunk on
   mount, so the chunk's evaluation, its CSS, the lights layer and the card's first render all fell between the font
   being ready and the first cursor move. Item 20 at 1280 px on d69176b: 603 to 620 ms (cap 600), two long tasks each
   load (59 to 70 ms).
   Now:
   - JamPoster asks for the chunk once round 0 has painted for a second (`joinX` in the frame loop; a still poster
     asks once it is drawn). It fires a window event `xmas` then.
   - HomePage's `useHoliday(8000)` fetches the chunk on that event, or after 8 s (a poster that never plays: scrolled
     away, paused, broken). /jam-pass (`useHoliday()`) fetches it at once as before.
   - posterLights: the lights are painted in the first headline round after the adapter exists, which is now the
     round after the tree (round 2). Round 0 is never replayed for them. A still (reduced-motion) poster is drawn again
     at once with them finished, as before. For a visitor saving data they are drawn finished when their round comes.
   - The season's pictures are adopted at about 1 s into round 0, before the next picture is fetched (4 s), so the
     order is unchanged: headline, tree, headline (lights), the Mona Lisa with her hat, then the sheets.
   Item 20 in season, same machine, same script: 1280 px 508 to 519 ms, one long task (58 to 65 ms); 375 px 440 to
   460 ms, none. Main 146a527: 1280 px 507 to 531 ms, one (56 to 66 ms); 375 px 449 to 460 ms, none. Entry +41 B gzip
   against d69176b's build (still under 7c6f5d8's).
2. **poster-verify `HOLIDAY=1`** now expects the season's order in the tour: the tree's round is checked as a full
   picture round (heights, tags, the headline caption, 26 s, phases 0 to 5), the lights are still unpainted at the end of
   round 0 and lit by the end of the next headline round, and the Mona Lisa takes 36.7 s with phases 0 to 7. The checks
   about the Mona Lisa as the first picture (8 to 14, fallback, safety, timeout, 21, 22) run in season on a server whose
   operator list (`POSTER_PICTURES=mona-lisa,snail,whale`) leaves the tree out; the default run is unchanged.
3. **holiday-ui-verify** follows the new timing:
   - H2: nothing of the holiday's is requested or added when round 0 starts; the chunk is requested after a second of
     round 0 (none at 0.9 s); the layer comes unpainted; round 0 is started once (fails on d69176b); the lights are
     painted and lit in the headline round after the tree; they stay up into the Mona Lisa round.
   - H12: round 0 now has the lights unpainted (`waiting`); the lights' own round is measured once on the same frame
     budget (median < 4 ms, p95 < 10 ms at 4x).
   - H6 (paused clock) runs fake time until the homepage's wrap is in; H7 waits for the tag; H8 Save-Data and H9 wait
     for the lights' round; H15's masthead check waits until the lights are planned (the layer is laid out then).
4. **Gates on this dist** (built from 1dc9eb9; the later commits change only scripts and this file; a rebuild into a
   scratch folder was byte-identical): lint 0 warnings; build; `node --check server.js`; `node --test
   test/holiday.test.mjs` 9/9; poster-verify default 47/47 and `HOLIDAY=1` 49/49 (run at the same time on a load of
   about 2.5; item 20 in season 375 px 464-472 ms, none; 1280 px 514-532 ms, one long task 56-65 ms);
   holiday-ui-verify 278/278 (`--baseline-root` a build of 146a527; entry +332 B gzip against it, cap 380; H12 lights
   round median 0.30 ms, p95 1.00 ms); site-ui-verify 176/176; advent-ui-verify 259/259; gift-ui-verify 225/225.
   The new H2 checks fail on d69176b (chunk and layer there at release; lights already painting at 0.9 s).
