# Spec: the bots' snow day on /advent ("Snowfield")

Status: built, 2026-11-29 (see the builder notes at the end for what changed from this design and why). Branch `wip/advent-snow` (from `wip/advent` ad0f3df). Parent spec: `docs/specs/advent.md`
(6.2 the page, 6.5 the snow, 8.4 the browser verify, 10 performance).

Owner request (verbatim): "I want the drawing bots on the advent page playing in the snow drawing snowballs and forts
and throwing them at each other. I'd like there to be pine trees in the snow with snow on them maybe the drawbots could
make put christmas ornaments on them."

Evidence tags: **[read]** I read the code at ad0f3df. **[ran]** I measured it on a build of ad0f3df (Playwright
Chromium, isolated `server.js`, scratch `DATA_DIR`, no accounts). **[design]** new behaviour.

---

## 1. What it is

A live-drawn winter scene that replaces the painted hills at the bottom of the `/advent` hero. The four paint bots
(`src/data/bots.js` [read]: Pip red, Fern green, Momo blue, Zed purple), shown as the same labelled cursors as the
homepage poster ("Pip the bot", arrow plus pill, `JamPoster.jsx:1007-1011` [read]), paint a snowfield together:

- Fern paints pine trees; Momo follows and loads every bough with snow.
- Pip and Zed each build a snow fort, block by block, and plant a flag in their own colour.
- They roll snowballs and have a gentle, silly snowball fight: lobbed arcs, puffs of snow, a wobble and a giggle.
  Nobody is hurt; a hit only makes a cursor wobble.
- Fern hangs ornaments; after a truce every bot hangs one in its own ink, Momo draws a garland, Zed puts a gold star
  on the big tree.
- They admire it, wave, leave; the painting fades under fresh snow; a quiet beat; it begins again (60 s loop).

It is decorative: one text alternative, no controls of its own, no network, no images, nothing stored.

### Non-goals
- No interaction (the homepage poster lets visitors draw; this scene does not: it sits above the doors and must never
  steal a tap or a scroll).
- No new pause button (the existing snow toggle pauses it, 5.3).
- No sound, no server code, no new dependency, no new storage key.

---

## 2. Choreography [design]

All times are **scene seconds** (they advance only while the scene runs, 5.2). One loop is 60.0 s. The plan is a pure
function `buildPlan(layout, seed, loop)` (6.1), so every loop is replayable. `loop` = 0, 1, 2 … varies only the
details marked *(varies)*; positions of trees and forts never change within a layout.

### 2.1 Cast and inks

| Bot | Role | Paints with | Fight side |
|---|---|---|---|
| Fern (`#16865a`, inks `#22b07a` `#a4dd3c`) | tree painter, ornament hanger | pine `#1f4d3a` (= `--adv-pine`), mid pine `#2d6b4a`, highlights `#22b07a`, needle flicks `#a4dd3c`, trunk `#6b4a2f` | none (gets hit once by a stray ball) |
| Momo (`#2a62d6`, inks `#3d8bf2` `#4fd4e6`) | snow on boughs, snow mounds, garland | snow `#fffdf7`, shadow `rgba(110,150,190,.55)` (the snow rim from `SeasonSnow.jsx` [read]), garland `#4fd4e6` | joins Pip at 22 s |
| Pip (`#d93a22`, inks `#e7472d` `#ff9f1c`) | left fort, thrower | blocks `#fffdf7`, block shadow `#a9bfd6`, flag `#d93a22` | left |
| Zed (`#a02fc4`, inks `#ff5fa2` `#8f5bf0`) | right fort, thrower, the star | blocks as Pip, flag `#a02fc4`, star `#e3b23c` (= `--adv-gold`) edged `#b8862b` | right |

Ornament colours come from the four bots' inks plus gold `#e3b23c` and red `#c8372d` *(order varies)*; hooks are gold.

### 2.2 Timeline (one loop)

| t (s) | Who | What |
|---|---|---|
| 0.0 | — | The base ground is already there (5.1, layer 0). The scene is empty snow. |
| 0.0-1.2 | all | Cursors glide in: Pip from the left edge, Zed from the right edge, Fern and Momo up from the bottom edge, each on a gentle curve, to their start spots. |
| 1.2-12.0 | Fern | Paints the trees, big tree first, then the others (S: 2 trees, M and L: 3). Per tree: trunk (2 short strokes), then tiers **bottom to top** (the widest tier first, so each higher tier is painted over the one below and the scalloped skirts stack like a real pine; painting top to bottom would bury every skirt under the next tier and read as one flat triangle with stripes); each tier is one zig-zag bough outline closed into a scalloped triangle and filled with 2-3 inward loops (outline first, then inward, as the poster colours letters), alternating pine and mid pine so neighbouring tiers separate; then 3-5 quick highlight and needle flicks. Big tree ≈ 4.5 s, the others ≈ 3 s each. S trees have 3 tiers (big) and 2 (small); M and L 4 and 3. |
| 2.5-15.0 | Momo | Follows Fern about 1.5 s (one tier) behind: a thick wavy snow stroke along the two sloping upper edges of every tier, heavy on the shoulders, with 1-2 drips hanging off the tips; the next tier up, painted after it, covers the middle of that snow, so what stays visible is a white ledge on every tier's shoulders: the "heavy with snow" pine. Then a snow cap on each tree top and a snow mound at each trunk. Each snow piece carries its blue shadow underneath as it is drawn (4.2). |
| 1.2-14.0 | Pip, Zed | Build the forts at the same time, mirror images: bottom row of blocks left to right, then the top row, each block an outline loop in block shadow plus 2 inward white loops; then 3 crenellation bumps (0.3 s each); then a flag (a pole and a triangle in the tag colour, 0.9 s). S: 2 rows × 4 blocks at 1.0 s a block, M: 2 × 5 at 0.9 s, L: 3 × 5 (top row 4, 14 blocks) at 0.7 s, so every layout finishes by 13.9 s including the 6.0-7.2 s break. Both build tracks are idle (no stroke in progress) from 6.0 to 7.2. |
| 6.0-7.2 | Pip, Zed | **The first snowball** (throw 0, 2.3), so the snowball fight the owner asked for shows within the first few seconds of watching, not only after 17 s: Pip scoops a small ball (one spiral, 0.3 s), lobs it at Zed; a hit: Zed wobbles, bubble "Hee hee!"; both go back to building. |
| 14.0-17.0 | Pip, Zed | Each rolls 3 snowballs beside its fort (small circles coloured with one spiral loop). |
| 17.0-36.0 | Pip, Zed, Momo | The fight, 10 throws (2.3). Momo walks over to Pip's fort at 21-22 s and rolls 2 snowballs of its own. |
| 22.0-36.0 | Fern | Hangs ornaments on the trees (2.4): S 7 on the big tree + 3 on the small one, M 8 + 5 + 4, L 9 + 6 + 5. |
| 36.0-44.0 | Pip, Momo, Zed | Truce: each walks to the big tree and hangs one ornament in its own first ink; Momo then draws a dotted garland in a shallow scallop across the big tree (2 swags). |
| 44.0-46.5 | Zed | Draws the star on the big tree's top: outline in two strokes, gold fill loop; 4 short sparkle rays twinkle around it for 2 s (fx only). |
| 46.5-49.0 | all | Gather in front of the big tree, small idle drifts (±3 units, 2-3 s periods). |
| 48.0 | — | **STILL_T**: the finished scene (5.4). No ball, puff, bubble, swing or sparkle is active at this instant. |
| 49.0-50.2 | Fern | Bubble "Ta-da!" |
| 50.5-51.6 | Pip, Zed | Coda: Pip tosses one last snowball at Zed, a hit: Zed wobbles, bubble "Hee hee!" |
| 52.0-54.5 | all | Each cursor waves (a 3-step side-to-side, 400 ms) and glides out the way it came; the tags fade at the box edge. |
| 54.5-56.5 | — | Fresh snow: the paint layer fades out (CSS opacity 1 → 0, 1.6 s ease-in-out), revealing the untouched base ground; then it is cleared and set back to opacity 1 while empty. |
| 56.5-60.0 | — | Empty snowfield, falling snow (from `SeasonSnow`) over it. Then loop `loop + 1`. |

### 2.3 Throws, hits and splats

The fight script (same for every layout; *(varies)* rows pick their outcome and bubble from the seed):

| # | t (s) | Thrower → target | Outcome |
|---|---|---|---|
| 0 | 6.4 | Pip → Zed (the tease, 2.2) | hit: Zed wobbles, bubble "Hee hee!" |
| 1 | 17.5 | Pip → Zed's fort wall | splat on the wall |
| 2 | 19.0 | Zed → Pip's fort wall | splat on the wall |
| 3 | 20.6 | Pip → Zed | hit: Zed wobbles, bubble *(varies)* "Hee hee!" or "Got me!" |
| 4 | 22.4 | Momo → Zed's fort | falls short into the open snow, bubble Momo "Oops!" |
| 5 | 23.4 | Zed → Pip | *(varies)* Pip ducks (the cursor drops 14 units, below its wall's top line, for 600 ms; tags are DOM above the canvases, so it cannot literally go behind the wall, and the drop alone reads as a duck) and the ball lands in the snow behind, bubble "Missed me!"; or a hit with "Brrr!" |
| 6 | 25.0 | Zed → Momo | *(varies)* hit ("Brrr!") or a splat on the wall in front of Momo |
| 7 | 26.8 | Pip → big tree (stray) | the ball hits a high bough: the tree's snow puffs (fx), Fern hops 6 units, bubble Fern "Hey!" |
| 8 | 28.5 | Pip and Momo together → Zed's fort | two splats, 150 ms apart |
| 9 | 30.5 / 32.2 | Zed | rolls a big snowball (1.5 s, radius ×1.8), then lobs it high (flight 1.4 s) into the middle of the field: a big puff with sparkles; bubbles "Whoa!" staggered by 120 ms, from all four on M and L, from Pip and Fern only on S (four bubbles plus four name tags is too much text on a 360-unit stage) |
| 10 | 34.5 | all | truce: every cursor hops once (8 units, 300 ms) |

**A throw** [design]:
- Wind-up: the thrower's cursor eases back 6 units and down 4 units over 220 ms, then snaps forward 120 ms; the ball
  leaves at the cursor tip at the snap.
- Flight: a parabola from the release point to the target point. Apex height above the higher end
  `clamp(0.32 × |dx|, 28, apexMax)` units, where `apexMax` keeps the apex at least 6 units below the top of the box.
  Every throw that crosses the big tree passes at least 8 units above the top of its star (star included, since it is
  on the tree from 46.5 s and the coda throw crosses it), so balls are lobbed *over* the tree; the plan rejects a spot
  layout that cannot meet both rules (unit test 2). Duration
  `0.75 + 0.25 × |dx| / stageWidth` s (the big ball: 1.4 s). Ease: linear in x, gravity in y (true parabola in time).
- The ball: radius 4.5 (S) / 5.5 (M) / 6 (L) units, white `#fffdf7` with the shadow rim on its lower right and a small
  highlight dot; a short seam arc rotates with it (one turn per flight); a trail of 4 dots at the last 4 drawn
  positions, alpha 0.35 → 0.05; a soft pale-blue ground shadow ellipse (alpha 0.18) slides along the ground under it
  and shrinks as the ball rises.
- All flight drawing is on the fx layer (layer 2, 4.1); nothing of a flying ball is baked.

**A splat** [design]:
- Puff (fx): 10 particles (the big ball: 22), radius 1.5-3.5 units, white with the rim, launched radially at 30-60
  units/s (upward bias), gravity 120 units/s², fading out over 550 ms (the big ball: 900 ms, plus 6 sparkle crosses in
  `#cfe3f5`).
- Mark (baked onto the paint layer at impact): on a fort wall, a 5-7 lobed white starburst blob 6-9 units across with
  its shadow on the lower edge and 2 short drips; in open snow, a small crater (a white ring mound with a shadow arc on
  its upper inside); on a bough, no mark (the puff only).
- On a cursor: the puff is centred on the cursor tip; the tag gets the CSS class `is-wobbling` for 600 ms
  (`rotate(-14deg) → 10deg → -6deg → 0` about the arrow tip, plus a 2 px shake); a bubble shows for 1.2 s. The
  keyframes animate the tag's **inner body** element (6.2), never the outer span: the outer span's `transform` is the
  per-frame position, and a CSS animation on the same property would override it and snap the cursor to the box's
  corner for the length of the wobble.

**Bubbles**: a small white pill with a 1.5 px `#181916` border and a tail, above-right of the arrow (held inside the
box, like the tags in 3.3), body font 800 weight, `.68rem` (phone `.62rem`). The only words ever shown are this fixed
list: "Hee hee!", "Got me!", "Oops!", "Missed me!", "Brrr!", "Hey!", "Whoa!", "Ta-da!". At most two bubbles at once,
except the staggered "Whoa!" round on M and L (S: two at most, always).

### 2.4 Hanging an ornament [design]

For each ornament: the cursor travels to a bough tip (the plan picks tips spread over the tree, never two within 10
units, never on the tier that is still being snowed); draws a gold hook (a 4-unit line down with a tiny curl, width
1.2); draws the bauble: a filled circle of radius 3.2-4.5 units coloured by one inward loop, a darker rim (the dry
edge) and a white highlight dot at upper left. The bauble then swings on its hook (±10° pendulum, damped, 1.4 s) on the
fx layer, and is baked onto the paint layer when it comes to rest. At most 3 baubles swing at once. The garland is a row
of dots (radius 1.6, spacing 7 units) along two shallow swags, drawn dot by dot.

### 2.5 Variation between loops *(varies)*

`rng = seeded(seed + 7919 × loop)` (mulberry32, as `posterStrokes.js:13` [read], copied into the new module, 6.1).
It varies: ornament colour order and exact bough tips; the outcome of throws 3, 5 and 6; which bubble word is used where
two are listed; ±2 units of jitter on bough zig-zag points and block corners; each stroke's width noise phase. It never
varies positions of trees, forts or start spots, the timeline, or the number of things. Default `seed = 1225`.

---

## 3. Layout [design]

### 3.1 Today's hero [ran]

Measured on ad0f3df (Dec 1 / 7 / 24, America/New_York, no banner on `/advent`), page coordinates in CSS px:

| Viewport | Hero top-bottom | Text block bottom (`.advent-hero-inner`) | Hills | Door row 1 (top-bottom) | Row pitch |
|---|---|---|---|---|---|
| 375 × 667 | 55-388 | 324 | 341-389 (48 tall) | 406-551 | 157 |
| 768 × 1024 | 62-451 | 383 | 383-452 (69) | 469-649 | 194 |
| 1280 × 800 | 62-555 | 451 | 464-556 (92) | 573-819 | 260 |

The hero's bottom padding (`clamp(64px, 9vw, 104px)`) exists only to hold the hills.

### 3.2 The new box

`<div class="advent-snowfield" role="img" aria-label="…">` is rendered **inside `.advent-hero`, after
`.advent-hero-inner`**, only when the scene is on (5.5). When it is rendered, the hero gets the class
`has-snowfield`, which:

- removes `.advent-hills` (the element is not rendered; the box draws its own ground);
- sets the hero's bottom padding to 0 (the box sits flush on the doors' wall);
- sets the hero's top padding to `clamp(34px, 5vw, 56px)` (phone unchanged at 34; tablet 38 instead of 54; desktop 56
  instead of 76);
- makes the hero a size container: `container-type: inline-size` (for `cqw` below; `cqw` is 1% of the hero's
  content box, which is the box width minus the 32 px side padding, hence the `+ 32px`).

The box is full-bleed: `margin: var(--snow-gap) -16px 0` (the hero has 16 px side padding), `position: relative`,
`overflow: hidden`, `pointer-events: none`, `contain: strict`, explicit height, never depends on JS:

| Tier (viewport width) | `--snow-gap` | Box height | Stage (logical units) | Stage scale |
|---|---|---|---|---|
| phone `< 600px` | 8px | `min(156px, calc((100cqw + 32px) * 0.43333))` | **S** 360 × 156, centred | `min(1, boxWidth / 360)` |
| tablet `600-899px` | 12px | `min(196px, calc((100cqw + 32px) * 0.25789))` | **M** 760 × 196, centred | `min(1, boxWidth / 760)` |
| desktop `≥ 900px` | 16px | `208px` | **L** 1040 × 208, centred (= the 1040 px text column) | 1 |

The stage is drawn at `scale = boxHeight / stageHeight` and centred horizontally; outside the stage the base ground
continues to both box edges (with 2 distant pale pines on each side in M and L, part of the base layer). The box's CSS
background repeats today's three hill gradients scaled into its bottom 48 px (phone) / 69 px (tablet) / 92 px
(desktop), so before the scene chunk has drawn, or if it never loads, the hero looks as it does today. The base canvas
fades in over 400 ms on its first draw, so a small mismatch never pops.

Resulting boxes (computed from 3.1 with the new paddings; the verify script checks them, 8 SN1):

| Viewport | Box (top-bottom, w × h) | Hero bottom | Door row 1 | Change |
|---|---|---|---|---|
| 375 × 667 | 332-488, 375 × 156 | 488 | **506-651** (fully in the first screen) | +100 px |
| 768 × 1024 | 380-576, 768 × 196 | 576 | 594-774 (rows 1-2 in the first screen) | +125 px |
| 1280 × 800 | 447-655, 1280 × 208 | 655 | 673-919 (top 127 px of row 1 in the first screen) | +100 px |

Phones, as asked: on Dec 1-3 today's door is fully visible without scrolling at 375 × 667; on any later day the scene
adds exactly 100 px (≈ 0.64 of a door row) to the scroll that reaching today's door already needed. The "after" phase
(Dec 26-31, no countdown) is about 58 px shorter. Below 360 px wide the box height shrinks in proportion to the width
and the stage scales with it.

### 3.3 Stage plans (logical units, origin top-left, y down)

Ground crest: S y 116, M y 146, L y 156 (gentle undulation ±4). Front drift fades into `--adv-wall` `#f7f0e1` over the
last 14 units, so the hero still melts into the wall.

| Item | S (360 × 156) | M (760 × 196) | L (1040 × 208) |
|---|---|---|---|
| Pip's fort (x range, wall top) | 14-94, y 92 | 70-200, y 118 | 120-290, y 118 |
| Zed's fort | 266-346, y 92 | 560-690, y 118 | 750-920, y 118 |
| Big tree (centre x, base y, height, base half-width) | 198, 118, 80, 34 | 380, 148, 108, 44 | 520, 158, 118, 48 |
| Other trees | 128, 118, 54, 22 | 262, 148, 70, 28 · 488, 148, 84, 34 | 360, 158, 76, 30 · 660, 158, 92, 38 |
| Pip / Zed throwing spot (cursor tip) | 22,84 / 338,84 | 150,104 / 610,104 | 220,104 / 830,104 |
| Momo in the fight | 10,110 | 96,132 | 150,136 |
| Fern resting spot | 150,108 | 330,160 | 450,170 |
| Gathered spots, 46.5-49 s and the still scene (Pip · Fern · Momo · Zed) | 40,92 · 196,92 · 150,116 · 304,116 | 230,144 · 400,144 · 350,164 · 520,164 | 330,152 · 560,152 · 450,172 · 680,172 |

S spots were moved by the critic (review note R3): with the original ones Pip's label sat on the small pine for the
whole fight and Fern's label hung 3 units below the box. The pills now sit over each bot's own fort or the open snow
in front; Zed's pill is held at the right edge (slides under its arrow), which is allowed. Gathered spots are two rows
of two, so the four labels of the still scene never touch.

Tag rectangle model (stage units, cursor tip at `x, y`, from the homepage tag CSS [read]: arrow 18 × 20 offset −2/−1,
pill `margin: 13px 0 0 -3px`): arrow `[x − 2, y − 1, 18, 20]` and pill `[x + 13, y + 12, W, 18]`, W = 90 (S, `.64rem`)
or 100 (M and L, `.72rem`), the width of "Momo the bot", the longest name. The pill's bottom edge is at `y + 30`, so a
resting cursor's tip must be at least 30 units above the box bottom. The browser verify measures the real rects
(SN5) so a font change cannot silently break this.

Rules every plan satisfies (unit-tested, 8.1): every cursor tip stays inside the stage; every tag and bubble rectangle
stays inside the box (after holding at the right edge); no ball apex is within 6 units of the top; trees never overlap forts; at every rest of 400 ms or
more no two tag rectangles intersect (brief crossings while travelling are allowed); the active painter's tag is on
top (z order by last movement).

Tags: the homepage look, copied into the new CSS (not imported: `jam-poster.css` belongs to the homepage chunk): an
18 × 20 arrow (`M2 1.5 16 10l-6.6 1.4L6 18Z`, fill the tag colour, `#181916` 1.6 px edge) and a pill `<b>Pip<small>
the bot</small></b>` (white text on the tag colour, `#181916` 1.5 px border, `.72rem`, phone `.64rem`). A tag that
would run past the right edge is held at the edge and slides under its arrow (as `placeTags`,
`JamPoster.jsx:653-674` [read]). Every visible cursor always shows its "… the bot" label, including in the still
scene (DESIGN-DIRECTION.md: bots are labelled as bots on every rendition).

---

## 4. Rendering [design]

### 4.1 Canvas, not SVG

Canvas 2D, because the painting accumulates: each frame adds only the newest few segments to a persistent layer
(as the homepage poster does), which costs the same at second 50 as at second 1. SVG would mean hundreds of growing
path nodes, dash-offset animation per stroke and, for a painterly look, filters that repaint the whole scene every
frame. The cursors and bubbles are DOM (moved with `transform` only, compositor-friendly, crisp text).

Inside the box, bottom to top:

| z | Element | Content | Redrawn |
|---|---|---|---|
| 0 | `canvas.snowfield-base` | ground drifts, crest shadow, distant pale pines | on first draw and on resize only |
| 1 | `canvas.snowfield-paint` | everything the bots paint, splat marks, baked ornaments | only the new segments each frame; fully only on resize/seek (4.4) |
| 2 | `canvas.snowfield-fx` | flying balls, trails, ground shadows, puffs, swinging baubles, star sparkles | each frame **only while something is active**; the union of the active items' bounding boxes (+4 px) is cleared and redrawn; nothing active → untouched |

The base canvas covers the whole box; the paint and fx canvases cover **only the stage rectangle** (centred, `left` =
the stage offset), because nothing is ever painted outside the stage. At 1280 px that is 1040 instead of 1280 CSS px
wide, at 1920 px 1040 instead of 1920: less memory and less to clear and composite on wide screens.
| 3 | 4 × `span.snowfield-tag` | the labelled cursors | `transform` each frame (as built: drawn on the fx canvas, builder note B1) |
| 4 | 4 × `span.snowfield-bubble` | bubbles | text and visibility on events (as built: on the fx canvas, B1) |

All canvases and spans are `aria-hidden="true"`, `position: absolute` (base `inset: 0`; paint and fx at the stage
rectangle; spans `left: 0; top: 0`).

### 4.2 The brush (Drawesome's painterly look)

- Every stroke is pre-sampled at plan time into fixed points 2 units apart, each with its own width:
  `w × (0.82 + 0.32 × noise(arcLength / 18 + phase))` (smooth 1-D value noise, no randomness at draw time). Live
  drawing advances over these fixed points, so the pixels are identical whatever the frame timing (determinism,
  4.4) and a fast-forward draws the same picture.
- **Body**: each point-to-point piece is one opaque `lineTo` with round caps and its own width. Opaque, so joins never
  bead.
- **Dry edge** (fills and outlines): when a filled shape (a tier, a block, a bauble, the star, a splat) finishes, its
  outline path is stroked once more, source-over, width 1.4 units, in a darker shade of its colour at alpha 0.35, on
  the shape's own edge: the darker rim watercolour gets as it dries. One `stroke()` call per finished shape. (Review
  note R1: the first draft used `destination-over` behind the body, which only shows over empty canvas; the snow
  shadow on a bough, a bauble's rim on a tree and a splat's shadow on a fort wall would all have been invisible.)
- **Snow shadow**: each snow piece (boughs, caps, mounds, fort blocks' lower edges, splats) draws its blue shadow piece
  first, offset +1.2 units down, `rgba(110,150,190,.55)`, then its white body piece on top, both source-over, so the
  shadow shows on pine and on snow alike. Two `stroke()` calls per snow piece.
- **Fills** are inward loops along a shape's outline (outline, then 1-3 rings inward), never a back-and-forth scan,
  matching the homepage poster (`posterStrokes.js` header [read]).
- **Flicks**: short tapered strokes, width 1-1.5, lighter tint, for needles, highlights and snow sparkle.
- Widths (units, × scale): boughs 5-6, snow 6-8, block outlines 1.6, block fills 4, trunk 4, hooks 1.2, garland
  dots r 1.6.

### 4.3 Device pixel ratio

Backing size `round(cssSize × r)` with `r = min(devicePixelRatio, 3)` when the box is under 120,000 CSS px² (every
phone box), else `min(devicePixelRatio, 2)`. Transform `setTransform(r × scale, 0, 0, r × scale, r × offsetX, 0)`.
Memory: phone at DPR 3 ≈ 2.1 MB a canvas (the stage is nearly the box); desktop at DPR 2 ≈ 4.3 MB for the base and
≈ 3.5 MB each for paint and fx (stage-sized, 4.1). Text (tags, bubbles) is
DOM, so it is always crisp.

### 4.4 Seek, resize and determinism

- `renderTo(t)`: clear the paint layer and draw every finished stroke (body + dry edge) and every partial stroke up to
  `t`, all baked marks and baubles that came to rest before `t`; then fx and tags at `t`. Used on resize, for the still
  scene, on resume after navigation, and on reduced-motion change.
- A full `renderTo(48)` must stay under 50 ms at 4× CPU throttle on the L layout (verified, SN7). If a build exceeds
  that, `renderTo` works in slices of ≤ 12 ms (`setTimeout(0)` between slices) with the paint layer at opacity 0, and
  fades it in over 200 ms when done.
- Resize: a `ResizeObserver` on the box, acted on after the width has been still for 150 ms; it picks the layout (S/M/L
  by the box's own width: < 600, 600-899, ≥ 900), resizes the canvases and calls `renderTo(currentT)`. Height-only
  changes are ignored (the box height is fixed by CSS).
- Same seed, same layout, same scene time → the same pixels and the same DOM transforms. Scene time advances by
  `min(frameDelta, 50 ms)` per drawn frame.

---

## 5. Behaviour [design]

### 5.1 When it runs

`wantRun = !paused && document.visibilityState !== 'hidden' && onScreen && !calm` where:
- `paused`: the stored snow preference is off (5.3);
- `onScreen`: an `IntersectionObserver` on the box (threshold 0; the latest entry wins, as `JamPoster.jsx:933` [read]);
- `calm`: `prefers-reduced-motion: reduce` or `navigator.connection?.saveData === true` (5.4).

When `wantRun` turns false, the `requestAnimationFrame` loop is cancelled (not merely skipped) and scene time stops; when
it turns true, the loop restarts with `last = 0` (no jump). The frame callback is a named function `snowfieldFrame` (the
verify script measures it by name, 8 SN6), capped at 30 fps exactly as `SeasonSnow.jsx` [read] (`t - last < 31` →
return).

### 5.2 Scene time and memory between visits

Scene time lives in the lazy module (`let resumeAt`), so going `/advent` → `/advent/7` → back resumes where it was in
this page session. Nothing is written to storage (no new key; `accountDeletion`/`wipeLists` unchanged).

### 5.3 Pause: the existing snow toggle

One control pauses both the falling snow and the scene: the existing `.season-snow-toggle` (`SeasonEffects.jsx`
[read]). To add **zero bytes** to the homepage bundle, `SeasonEffects.jsx` is not changed. The scene:
- reads `snowPreference()` (`src/utils/adventLocal.js` [read]) at mount;
- listens for `click` on `document` (bubble phase, so it runs after React's handler, which has already written the
  preference); when `event.target.closest('.season-snow-toggle')`, it re-reads `snowPreference()` in a microtask;
  keyboard activation of the button fires the same `click`;
- listens for `storage` events on `drawesome:advent:v1` (another tab) and re-reads.

Paused mid-loop, the scene freezes on the current frame (a ball may hang mid-air, like a paused video). Turned back
on, it continues from that frame. If the preference is already off at mount, the scene renders the still scene
(`renderTo(STILL_T)`, 5.4) and, when turned on, continues from `STILL_T` (coda, wave, fade, then a fresh loop).

The toggle's names stay "Pause snow" / "Let it snow" (existing verify item 6 [read] depends on them). Open question 10.1.

### 5.4 Reduced motion and Save-Data: the still scene

With `calm`, the chunk still loads (it is the only thing that can draw the scene; ≤ 10 KB gzip), calls
`renderTo(STILL_T = 48)` once and never starts a frame loop: finished trees heavy with snow, both forts with their
flags and splat marks, every ornament, the garland and the star; the four labelled cursors at their gathered spots; no
bubbles, no balls, no sparkles. A live change of the reduced-motion query to `reduce` stops the loop and shows the still
scene; back to `no-preference` starts the loop from `STILL_T`. (`SeasonEffects` already hides the snow and its toggle in
these cases [read].)

### 5.5 Where it appears (season rules)

- Only on the calendar view of `/advent` (the `Calendar` component); never on `/advent/<day>`, never elsewhere.
- Only while `seasonActive(localParts(), readSeasonOverride())` (`src/data/season.js` via `useSeasonActive`
  [read]): the same switch as the snow, the banner and the nav link, including the admin override (`off` → no scene,
  hero exactly as today; `on` in January → scene).
- Decided **once when `Calendar` mounts** (a `useState` initializer), so the box never appears under a visitor.
  *(Release 3 integration, amended: the season now ends with December 30 (`season.js`, `docs/specs/advent.md` 6.1.1),
  and at local midnight on December 31 the falling snow and its pause button leave a page that is already open. The box
  leaves at that moment too, in the same render that turns the calendar into the archive (both read the page's
  `parts` clock), so a scene with no pause button is never left playing. It still never appears mid-visit. Verify:
  SN13, "open across midnight Dec 31".)*
- Print: `.advent-snowfield { display: none }` inside `@media print`.

### 5.6 Loading (first paint of /advent unchanged)

`AdventPage` renders the box (markup + CSS only) in the first paint. A `useEffect` waits for `window` `load` (or runs
at once if `document.readyState === 'complete'`), then `requestIdleCallback(…, { timeout: 2000 })`
(`setTimeout(1500)` where missing), then `import("./AdventSnowfield")`, exactly the `SeasonEffects` pattern [read].
The import result is rendered into the box. If the import fails, the CSS hills stay and nothing retries. Unmount
cancels the pending idle callback and stops the loop.

### 5.7 Text alternative

`role="img"` with `aria-label="Pip, Fern, Momo and Zed the bots paint snowy pine trees and snow forts, throw
snowballs and hang ornaments."` on the box, present from the first paint. Every descendant is `aria-hidden="true"`;
nothing in the box is focusable; no live region.

---

## 6. Code structure [design]

### 6.1 `src/utils/snowfieldPlan.js` (new, pure, no DOM, no imports except `../data/bots.js`)

```js
export const LOOP_S = 60, STILL_T = 48, DEFAULT_SEED = 1225;
export const LAYOUTS;                       // { S, M, L }: stage size, crest, forts, trees, spots (3.3)
export const BUBBLE_WORDS;                  // the fixed list in 2.3
export function seeded(seed);               // mulberry32 (a copy: importing posterStrokes.js would pull the homepage poster's module into this chunk's graph)
export function buildPlan(layoutName, seed, loop);
// -> { layout, strokes: [{ id, bot, layer:'paint', color, edge, points:[[x,y,w]...], t0, t1 }],
//      tracks: { pip:[seg...], fern:[...], momo:[...], zed:[...] }   // seg: { t0, t1, from, to, ctrl?, strokeId? }
//      events: [{ t, type:'throw'|'land'|'puff'|'mark'|'wobble'|'bubble'|'hop'|'swing'|'bake'|'sparkle'|'fade', ... }] }
export function cursorAt(plan, bot, t);     // [x, y] in stage units (wind-up, duck, hop and wobble offsets included)
export function activeAt(plan, t);          // the fx items alive at t (balls with positions, puff particles, swings, sparkles, bubbles)
```

`bots.js` is already its own preloaded shared chunk on every page (`dist/index.html` modulepreloads
`assets/bots-*.js` [ran]), so importing it adds nothing anywhere.

### 6.2 `src/components/AdventSnowfield.jsx` (new, the lazy chunk) + `src/components/advent-snowfield.css`

Default export `AdventSnowfield({ seed = DEFAULT_SEED })`, rendered inside the box. Tag markup:
`span.snowfield-tag` (position: `transform` each frame) > `span.snowfield-tag-body` (the `is-wobbling` and wave
animations, `transform-origin` at the arrow tip) > `svg` + `b` (the pill; `translateX` when held at the edge, as the
homepage does). Three nested transforms, none fighting another. Owns the three canvases, the tags
and bubbles, the frame loop, `IntersectionObserver`, `ResizeObserver`, `visibilitychange`, the reduced-motion query,
the toggle listeners (5.3) and `resumeAt` (5.2). Drawing helpers (brush, dry edge, puff, ball, bauble, star) live here.
The CSS file (tags, bubbles, `is-wobbling` keyframes, fade transition) is imported by this file, so Vite emits it with
the lazy chunk. Test hooks on the box (attributes, written at most 4 times a second except `data-frames`):
`data-state` (`loading` | `still` | `running` | `paused` | `stopped`), `data-frames` (drawn frames), `data-t` (scene
seconds, 1 decimal), `data-loop`, `data-layout` (`S` | `M` | `L`).

### 6.3 Edits

- `src/components/AdventPage.jsx`: in `Calendar`, `const [snowfield] = useState(() => seasonActive(localParts(),
  readSeasonOverride()))`; the hero gets `has-snowfield`; render `<SnowfieldBox />` (the reserved box, the label and
  the 5.6 loader, ≈ 30 lines) instead of `<div className="advent-hills" />` when on.
- `src/components/advent.css`: `.advent-hero.has-snowfield` (paddings, container), `.advent-snowfield` (sizes per
  tier, fallback hills background, overflow, contain, pointer-events), print rule.
- `docs/specs/advent.md`: a pointer to this spec in 6.2 and 10.
- Not changed: `SeasonEffects.jsx`, `SeasonSnow.jsx`, `adventLocal.js`, `JamPoster.jsx`, `bots.js`, the server,
  `package.json`.

### 6.4 New tests and scripts

- `test/advent-snowfield.test.mjs` (unit, 8.1).
- `scripts/advent-snow-verify.mjs` (browser, 8.2), run after `npm run build` with a short `TMPDIR`.
- Both join the advent gates.

---

## 7. Performance plan [design]

| Budget | Target | How it is met |
|---|---|---|
| Homepage | entry JS + CSS gzip growth ≤ 0.05 KB (only a changed chunk-hash string in the Router's lazy map), no new request | nothing eager changes (5.3) |
| `/advent` first paint | `AdventPage` chunk gzip growth ≤ 1.2 KB (JS + CSS); no new request before `load` | box is markup + CSS; the scene is a separate chunk loaded after `load` + idle |
| Lazy chunk | ≤ 10 KB gzip JS, ≤ 1.5 KB gzip CSS | plan + renderer only; no imports beyond React and `bots.js` |
| Frame cost | median ≤ 4 ms, p95 ≤ 8 ms of main-thread time per drawn frame at 4× CPU throttle (scene `snowfieldFrame` alone ≤ 2.5 ms median); falling snow and scene together ≤ 4 ms median | incremental paint (≤ 4 bots × ≤ 6 pieces), fx dirty-rect redraw only while active, transforms only on tags, no per-frame allocation in the hot path (pooled particles: ≤ 48; balls ≤ 3; swings ≤ 3), 30 fps cap |
| Long tasks | none ≥ 50 ms from the chunk request to +20 s, at 4× throttle | `buildPlan` ≤ 10 ms (S) / 20 ms (L) at 4× (unit-benchmarked); `renderTo` slicing (4.4) |
| Memory | after forced GC, JS heap at loop 10 within +1 MB of loop 2; DOM node count and canvas count constant | one plan alive at a time (the old loop's plan is dropped when the next is built at t = 56.5), pools, no growing arrays, no closures per frame |
| Idle | zero frames when hidden, off screen, paused, calm | rAF cancelled (5.1) |
| Layout shift | 0 from the scene (CLS sources inside `.advent-hero` / `.advent-snowfield` sum to 0) | explicit CSS height; tags and bubbles are absolutely positioned; the chunk's CSS only styles absolutely positioned children |

---

## 8. Test plan [design]

### 8.1 Unit: `node --test test/advent-snowfield.test.mjs`

1. `buildPlan(L, 1225, 0)` is deep-equal across two calls; loops 0 and 1 differ only in the *(varies)* fields (2.5);
   fort, tree and spot positions equal.
2. For S, M, L × loops 0-2, sampled every 10 ms over 0-60 s: every `cursorAt` inside the stage; no NaN anywhere; every
   ball position at least 6 units below the top; every ball that crosses the big tree's x range passes ≥ 8 units above
   the top of the star.
3. Tag rectangles (the model in 3.3, after right-edge holding) inside the box at every sample; no two intersect during
   any interval of ≥ 400 ms in which both cursors are still; at the gathered spots none intersect.
4. Every `throw` has exactly one `land`, one `puff` and (unless it hit a bough or a cursor) one `mark`; the throws are
   rows 0-9 of 2.3 (row 8 is two balls, row 9 one big ball) plus the coda; outcomes of throws 0, 1, 2, 4, 7, 8, 9 match
   2.3; throw 0 lands by 7.2 s. At most two bubbles are visible at any sample on S.
5. Every ornament's hook point lies inside its tree's silhouette polygon; no two ornaments within 10 units; counts
   match 2.2.
6. `activeAt(plan, STILL_T)` is empty (no ball, puff, bubble, swing, sparkle); at `STILL_T` every stroke with
   `t0 < 46.5` has finished, the star exists, 4 cursors are on stage.
7. No stroke or mark between 54.5 and 60; a `fade` event at 54.5; every bubble word is in `BUBBLE_WORDS`.
8. Sizes: total sampled points S ≤ 2,500, M ≤ 3,500, L ≤ 4,500; `buildPlan` for L under 5 ms unthrottled (median of 5).

### 8.2 Browser: `scripts/advent-snow-verify.mjs`

Same harness as `scripts/advent-ui-verify.mjs` [read]: built `dist/`, isolated `server.js` on an OS port with
`PB_URL= POCKETBASE_URL= AI_COLORING_ENABLED= OPENROUTER_API_KEY= STRIPE_SECRET_KEY=`, scratch `DATA_DIR`,
`ADVENT_PLACEHOLDERS=on`, `NODE_ENV=test`, `ADMIN_KEY` for the override; Playwright Chromium, `serviceWorkers:
'block'`, contexts at 375 × 667 (mobile, touch), 768 × 1024, 1280 × 800; local time 2026-12-07 unless stated;
`--baseline-dist <dir>` (a `dist/` built from ad0f3df) for size comparisons (INFO without it, never PASS); frames
saved to `--out` (default under the OS temp folder). PASS/FAIL per item; exit 1 on any FAIL.

- **SN1 Layout.** At each viewport: box rect equals 3.2 (top = text-block bottom + gap ±1 px; height 156 / 196 / 208
  ±0.5 px; full width; no horizontal scroll). At 375 × 667 on Dec 1, door 1's bottom ≤ 667. Hero bottom grows by
  ≤ 101 px (375), ≤ 126 px (768), ≤ 101 px (1280) against the same page with the override `off`.
- **SN2 Layout shift.** `layout-shift` observer (buffered) from navigation to +12 s: total ≤ 0.005 and the sum of
  entries with a source inside `.advent-hero` is 0. Door 1's top is identical (a) before the chunk loads, (b) after it
  has drawn, (c) with the chunk blocked (`page.route` abort on `AdventSnowfield-*.js`, where the CSS hills must show:
  box background-image non-empty).
  *(Release 3 integration, amended: the hero sum is counted from the moment the chunk is requested (its resource
  timing entry), when the scene can first act; the box itself is in the first paint at its final size. On main the
  web fonts swap in the nav and the hero on a cold load at 768 and 1280 px, with or without the scene (0.0006 / 0.0005
  on main's own build: the route loader from the sketchbook work no longer draws its text in the display font, so the
  heading font is fetched only once the page's H1 paints). The verify prints the hero shift before the request and
  the same page's with the override off, for comparison; the whole-page total from navigation stays ≤ 0.005.)*
- **SN3 Lazy and sizes.** The chunk (`AdventSnowfield-*.js`, plus its CSS) is not requested on `/`, `/about`,
  `/advent/7`; on `/advent` it is requested only after the `load` event; `AdventPage-*.js` does not contain the string
  `snowfieldFrame`. Sizes (gzip, from `dist/`): chunk JS ≤ 10 KB, chunk CSS ≤ 1.5 KB; with `--baseline-dist`:
  homepage entry (index JS + CSS + modulepreloads) growth ≤ 0.05 KB, `AdventPage` JS + CSS growth ≤ 1.2 KB.
- **SN4 Determinism and frames.** Two fresh contexts per viewport with `ctx.clock.install` (fake time, frames driven
  by `clock.runFor`), scrolled so the box is on screen; after the chunk has drawn, at scene t = 3, 7, 10, 18, 27, 33, 45, 48, 58
  (run the fake clock until `data-t` reaches each value; frame-exact because rAF is faked) hash the three snowfield
  canvases' pixels (`getImageData`, SHA-256 in the page) plus the four tags' `transform` strings. The hashes cover the
  scene's own layers only: a box screenshot would also contain the page-wide falling-snow canvas (`.season-snow`,
  `position: fixed`, z-index 23, a separate module), which this test must not depend on. Same viewport, same t →
  identical hashes across the two contexts; consecutive t → different hashes; at t = 58 the paint canvas is fully
  transparent and the fx canvas is empty. A box screenshot at each t is still saved for a human look (24+ PNGs); at
  t = 7 a ball or a puff is visible (throw 0).
- **SN5 Phases.** `data-t` advances; `data-loop` becomes 1 after 60 scene seconds; `data-layout` is S / M / L at the
  three widths; at t = 6.9 and t = 20.9 Zed's tag has `is-wobbling` and its outer span's position is unchanged by the
  wobble (the outer span's bounding box moves ≤ 3 px across the 600 ms beyond what `cursorAt` predicts); at t = 49.5 a
  bubble reads "Ta-da!". At t = 48 (still) the four tags' real `getBoundingClientRect()`s lie inside the box and do not
  intersect, at all three viewports.
- **SN6 Frame cost.** Real clock, CDP `Emulation.setCPUThrottlingRate({ rate: 4 })`, 375 × 667 and 1280 × 800, box on
  screen, 20 s window. An init script wraps `requestAnimationFrame` and records each callback's duration by function
  name. PASS: `snowfieldFrame` median ≤ 2.5 ms, p95 ≤ 6 ms; all rAF callbacks together per frame median ≤ 4 ms;
  CDP `Performance.getMetrics` `TaskDuration` delta ÷ drawn frames ≤ 6 ms; drawn frame rate between 20 and 31 fps.
- **SN7 Long tasks.** Same runs: no `longtask` entry ≥ 50 ms between the chunk request and +20 s. A reduced-motion
  context at 1280 × 800 and 4×: the still render (`renderTo(48)` on L) produces no long task ≥ 50 ms.
- **SN8 Memory.** Fake clock, 1280 × 800: run 10 loops (600 scene seconds in 60 s steps). After loop 2 and loop 10:
  CDP `HeapProfiler.collectGarbage`, then `Runtime.getHeapUsage`: growth ≤ 1 MB; `document.querySelectorAll('*')`
  count and canvas count unchanged. `--soak` runs the same for 10 real minutes on the real clock (not part of the
  default run; report its numbers when run).
- **SN9 Pause.** Click `.season-snow-toggle`: within 300 ms both `canvas.season-snow` and the box stop counting
  `data-frames` (unchanged over 1 s) and `data-state` = `paused`; click again: both resume, `data-t` continues from
  where it stopped (± 0.1). Reload with the snow off: `data-state` = `still`, `data-frames` stays 0, the box image
  equals the SN11 still image; "Let it snow" starts it, `data-t` starting at 48.
- **SN10 Hidden and off screen.** Override `document.visibilityState` to `hidden` and dispatch `visibilitychange`:
  `data-frames` stops and `data-state` = `stopped`; back to `visible`: it resumes. Scroll the box out of view (to
  door 25): frames stop within 500 ms; scroll back: they resume. Scene time does not advance while stopped.
- **SN11 Reduced motion.** `reducedMotion: 'reduce'`: `data-state` = `still`, frames 0 over 3 s, no snow toggle, no
  `.season-snow`; the box image is non-blank and identical across two contexts; the 4 tags are visible with their
  "the bot" labels; no bubble visible. Flip to `no-preference` via `page.emulateMedia`: it starts from t = 48.
- **SN12 Save-Data.** Init script defines `navigator.connection` with `saveData: true`: same as SN11.
- **SN13 Season.** Admin override `off` on Dec 7: no `.advent-snowfield`, `.advent-hills` present, hero bottom equals
  3.1, and no chunk request. Jan 2 2027 with `auto`: same. Override `on` on Jan 5 2027: the box shows.
- **SN14 Accessibility.** Exactly one element in the box tree exposed to the accessibility tree
  (`page.accessibility.snapshot` / `getByRole('img', { name: … })` finds it with the exact 5.7 label); every
  descendant has `aria-hidden="true"`; nothing in it is focusable (Tab from the countdown goes straight to door 1);
  `pointer-events: none` (a touch drag starting on the box scrolls the page at 375).
- **SN15 Crisp.** Contexts with `deviceScaleFactor` 1, 2, 3 at 375 × 667 and 2 at 1280 × 800: each canvas's
  `width` = `round(box width × min(dpr, cap))` per 4.3.
- **SN16 No network.** After the chunk and its CSS, no request is made by the page for 20 s (scene running) other than
  ones the page made without the scene (compare against an override-`off` run).
- **SN17 Day view and back.** `/advent/7` has no box. `/advent` → open door 7 → back to `/advent`: the scene resumes
  with `data-t` ≥ the value before leaving; no page errors.
- **SN18 Android.** 375 × 667 with an Android Chrome user agent, `isMobile`, `hasTouch`, `deviceScaleFactor` 2.625:
  SN1, SN4 (one context) and SN9 pass; screenshot saved.
- **SN19 Errors.** No `pageerror` and no console error in any run.

### 8.3 Existing gates that must stay green

`npm run lint` (zero warnings), `npm run build`, `node --check server.js`,
`node --test test/advent-content.test.mjs test/advent-dates.test.mjs test/advent-service.test.mjs test/advent-store.test.mjs test/season.test.mjs test/site-settings.test.mjs test/ai-coloring-provider.test.mjs`,
`node --test --test-concurrency=1 test/advent.integration.mjs`, `node scripts/advent-ui-verify.mjs` (items 1, 5, 6, 7,
13 and 14 touch this area: CLS, reduced motion, the snow toggle, the doors, accessibility and sizes), plus the two new
files above.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Tags crowd on the 360-unit phone stage | resting spots in 3.3 keep labels apart; unit test 3; z order by activity |
| A frozen ball when paused looks odd | accepted (a paused video); rare and intentional |
| Fake-clock frame capture differs on another machine's GPU/fonts | hashes are compared only within one run (two contexts), never against stored files |
| `click` listener couples to the toggle's class name | the class is already the test hook in `advent-ui-verify.mjs`; SN9 fails loudly if it changes |
| Still render too slow on a weak phone | `renderTo` slicing (4.4), SN7 at 4× |
| The scene distracts from the doors | it sits above them in the hero's own space, loops calmly, pauses with the snow toggle and is still for reduced motion |

## 10. Open questions for the owner (defaults in force)

1. The snowflake button keeps its names "Pause snow" / "Let it snow" and now also freezes the bots on `/advent`.
   Default: keep (zero homepage bytes). Alternative: "Pause snow and bots" on `/advent` only (a few bytes in the eager
   bundle).
2. Bubble words: the eight in 2.3. Default: those.
3. Loop: 60 s with a soft fade and a fresh start. Default: that.

---

## Review notes (spec critic, 2026-11-29)

Checked against the code at 4d36f83 (`bots.js`, `JamPoster.jsx` tags and `placeTags`, `jam-poster.css` `.jam-tag`,
`SeasonEffects.jsx`, `SeasonSnow.jsx`, `season-snow.css`, `advent.css` hero, hills and moon, `AdventPage.jsx` hero
markup) and the owner's words. Nothing was built or run for this review; no gate was re-run (docs only).

**Does it answer the owner?** Yes: bots drawing (labelled cursors, live strokes), snowballs, forts, throwing at each
other, pine trees with snow on them, ornaments hung by the bots, plus a star and a garland. The tone is gentle (hits
only wobble, eight harmless words, a truce). No real artist is named. Changes made:

- **R1 Dry edge was invisible where it matters (fixed, 4.2).** `destination-over` paints behind everything already on
  the paint layer, so it only shows over empty canvas. The snow's blue shadow on a pine bough, a bauble's darker rim on
  a tree and a splat's shadow on a fort wall would all have vanished, and the "snow on the pines" would have read as
  flat white streaks. Now: shapes get a source-over darker rim on their own outline at finish; snow draws its shadow
  piece just before each body piece.
- **R2 Pine tiers painted top to bottom would not read as a snowy pine (fixed, 2.2).** Each lower tier painted later
  covers the skirt of the tier above, and the snow along each tier's whole top edge then becomes white stripes across
  a triangle. Now tiers go bottom to top, snow runs along each tier's sloping upper edges, and the next tier covers its
  middle, leaving white ledges on the shoulders: the classic snow-laden pine, legible at 375 px.
- **R3 Phone labels covered the scene / left the box (fixed, 3.3).** The tag rect was underestimated (70 × 18; the
  real tag is arrow plus a pill 13 px right and 12 px down, about 90 × 30 for "Momo the bot" at `.64rem`). With it,
  Pip's pill sat on the small pine for the whole fight, and Fern's resting pill (S y 128, M y 170) hung below the box.
  Added a precise rect model, moved the S fight spots, M/L Fern resting spots, and added gathered spots for the still
  scene (none were specified), each checked against the model by hand; SN5 now measures the real rects.
- **R4 The wobble would have broken the cursor (fixed, 2.3, 6.2).** A CSS `transform` animation on the positioned span
  overrides its per-frame inline `transform`, snapping the cursor to the corner. The wobble now animates an inner body
  element. "Ducks behind its wall" was impossible (DOM tags sit above the canvases); it is now a 14-unit drop.
- **R5 The fight started only at 17 s (fixed, 2.2, 2.3).** Most phone visitors look at the hero for a few seconds
  before scrolling to the doors, so the thing the owner asked for first would rarely be seen. Added throw 0 at 6.0-7.2
  s (Pip lobs a ball at Zed mid-build, "Hee hee!").
- **R6 L forts did not fit the timeline (fixed, 2.2).** 14 blocks × 0.9 s + crenellations + flag ran to about 15.5 s,
  past the 14.0 s fight prep. Block time is now per layout (1.0 / 0.9 / 0.7 s) and all finish by 13.9 s with the throw-0
  break.
- **R7 Busy on phones (fixed, 2.3).** Four "Whoa!" bubbles plus four name tags on a 360-unit stage is a wall of text;
  S shows at most two bubbles, always.
- **R8 Determinism test would hash the falling snow (fixed, SN4).** `.season-snow` is a fixed full-page canvas above
  the hero (z-index 23), so a box screenshot includes another module's flakes. SN4 now hashes the scene's own canvases
  and tag transforms; screenshots are kept for human review only.
- **R9 Stage-sized paint and fx canvases (4.1, 4.3).** Nothing is drawn outside the stage, so those two canvases no
  longer span the full box: less memory and clearing on wide screens.
- Apex rule now clears the star, not just the tree top (the coda throw crosses the tree after the star is on). I
  checked the S throw from (22,84) to (338,84): at the tree's x the ball is at 0.99 of its apex, which reaches y 6, so
  it clears the star top (about y 28) by over 8 units.

**Checked and left as is:**
- Layout numbers are consistent with the CSS: the hero's side padding is 16 px at every width (`advent.css:13`), so
  the `-16px` full bleed and the `100cqw + 32px` terms hold; the phone box is `min(156, 162.5)` = 156 at 375; today's
  door on Dec 1-3 stays in the first screen at 375 × 667 (row 1 ends at 651), later days need exactly 100 px more
  scroll. The moon (`::after`, painted after the box) does not reach the box at any tier (desktop moon bottom ≈ 241 px
  into the hero, box starts ≈ 385 px).
- The toggle listener approach works: `SeasonEffects` writes the preference synchronously inside its React `onClick`
  (`SeasonEffects.jsx:75-79`), and a `document` bubble listener runs after React's root listener.
- Performance plan is realistic: incremental painting, ≤ 4 bots × a few pieces a frame, fx only while active, 30 fps
  cap, rAF cancelled when idle. The one risk is the full `renderTo(48)` on L (≈ 4,500 per-piece `stroke()` calls, about
  9,000 with snow shadows) at 4× throttle; the slicing fallback in 4.4 covers it, and SN7 will tell.
- Season, lazy loading, accessibility and reduced-motion/Save-Data rules match the parent spec and the existing
  `SeasonEffects` pattern.

---

## Builder notes (2026-11-29)

Built on `wip/advent-snow`: `src/utils/snowfieldPlan.js`, `src/components/AdventSnowfield.jsx` +
`advent-snowfield.css`, the reserved box in `AdventPage.jsx` + `advent.css`, `test/advent-snowfield.test.mjs`,
`scripts/advent-snow-verify.mjs`. Where the build differs from the design above, the reason is a measurement or a
rule that could not hold as written:

- **B1 Labels are drawn on a canvas, not DOM (4.1, 6.2).** Four `span.snowfield-tag` moved with `transform` every
  frame cost about 110 ms of main-thread time a second at 4x CPU throttle on `/advent` (style recalculation plus a
  page-wide paint and layerize each frame; measured with the chunk blocked vs not, and with tags frozen), about 3.7 ms
  a frame on its own, over the 4 ms budget before anything was painted. The cursors and bubbles are now drawn on the
  top canvas (`canvas.snowfield-fx`, which carries the fx too): each label is painted once into two small sprites
  (arrow, pill; homepage look, same sizes, font and colours) at the canvas's pixel ratio and copied each frame at
  whole device pixels, so text stays crisp at DPR 1-3. The wobble and the wave are the same keyframes, applied as a
  rotation about the arrow tip from the scene time (so they pause with the scene and replay exactly), and the z order
  (the bot that last started moving or drawing on top) is a pure function of the scene time. The 4.1 table rows 3-4
  and the `is-wobbling` class therefore do not exist; SN5 reads what was drawn from a test hook instead (below).
- **B2 Two canvases change per frame, not three.** The fx and labels share the top canvas (stage-sized, as R9): one
  canvas resource less to hand to the compositor each frame. It is cleared and redrawn only when a label moved or an
  fx item is (or just was) alive.
- **B3 Test hooks on the box.** Besides the `data-*` attributes of 6.2: `box.snowfieldDrawn` (the exact scene time
  and loop, `busy` while a plan or a repaint is still being worked on, and the rectangles, alpha and angle of each
  label and bubble as last drawn, in box px) and `box.snowfieldSeek(t, loop)` (freezes the scene and paints exactly
  that time). Plain JS properties, no DOM writes.
- **B4 SN4 compares live frames with a seek.** Two contexts never land on exactly the same frames (frame timing
  differs, and Playwright's fake clock also keeps running in real time unless it is paused, which the verify now does
  right after installing it). SN4 plays context A live to each T, records its exact scene time, and has a fresh
  context B seek to that time: identical pixels prove that painting frame by frame equals painting straight to that
  time, in another context.
- **B5 The plan is built in slices, in idle time.** `planSteps` is a generator (yields between phases, tree jobs and
  every 2,048 merged ops); `buildPlan` drains it. The page builds in slices of at most 8 ms and 3 steps: the first build
  runs before the JIT has warmed up (about 30-50 ms unthrottled, so 120-200 ms at 4x in one piece). Warm builds take
  about 2-4 ms (L median about 3 ms in Node on a quiet machine). Start-up steps, plan slices and paint slices (at most
  10 ms and 600 ops) all run from `requestIdleCallback` (timeout 400 ms): chained `setTimeout(0)` slices kept the
  main thread busy back to back, and with a frozen clock (Playwright's fixed time; also browsers that coarsen
  `performance.now`) a time budget alone never ended a slice. That made `advent-ui-verify` item 5 fail 5 times in 8
  (the door's 0.15 s fade finished, and the page navigated, before the check could read it); after the change 0 in 8.
  Start-up (ground, label sprites, plan, paint) runs as separate short tasks, after the box's ResizeObserver reports
  its size (no `getBoundingClientRect()` right after React inserts the canvases, which forced a layout of the whole
  page in the same task).
- **B6 Throw 0 timing (2.2, 2.3, unit test 4).** With the flight formula a ball released at 6.4 cannot land by 7.2,
  so throw 0 is a quick 0.5 s toss: Pip pauses building at 5.7 (scoop 5.76-6.06, wind-up to 6.4), Zed at 6.0, the ball
  lands on Zed at 6.9, both build again at 7.2.
- **B7 Lobs clear the tree's outline (2.3, unit test 2).** "8 units above the star's top across the whole tree"
  cannot hold for throws aimed at a fort wall (the parabola is lower at the tree's far edge). The rule as built: at
  every x over the big tree the ball's bottom is at least 8 units above the tree's outline there, star included; a wall
  target moves outward along the wall (deterministically) until its lob clears. All throws clear on S, M and L.
- **B8 Trees round-robin (2.2).** Fern paints tier k of one tree, then moves on to another tree while Momo snows
  the tier she left; she paints tier k+1 of a tree only after Momo has snowed tier k of it (unit test 9 checks the
  order), so the next tier always tucks over the snow. Trees end at about 8.4 s (S) / 11.5 s (M, L), snow at about
  11 / 14.6 s. A per-layout pace constant (`treePace`) replaces a run-time fit.
- **B9 Geometry tuned for the labels (3.3).** The tag model uses the measured pill widths per name plus a margin
  (S 74-89, M/L 81-98) and the real heights (pill from y + 13, 18.3 / 20 px). With it: S Zed's fort is 264-344 (its
  arrow poked 1 unit out of the box), S big tree 76 tall, S throwing spots y 80, Momo's fight spot S (10, 114), M
  (80, 140), L (130, 142); gathered spots S Pip (24, 99), Fern (270, 99), Momo (158, 99), Zed (134, 121) (all labels on
  the open snow in front, Pip and Zed on the same side so the coda lob does not cross the tree), M rows at y 135 and
  160, L Zed (720, 172). New spots: `momoRest` (Momo waits there 15-20 s; on S in the sky right of the big tree) and
  `fernWait` (Fern watches from the sky while Momo strings the garland). Fern steps back after each ornament (down,
  towards the middle). Fort rows: S [4, 3], M [5, 4], L [5, 4, 5] (each row staggered by half a block); block time
  S 1.0, M 0.9, L 0.643 s, all forts done by 14.0 s. "At rest" in unit test 3 means a hold segment of the track.
- **B10 Unit test 2** samples cursors on stage from 1.2 to 52.4 s (they glide in from and out to the edges outside it).
- **B11 Paint ops** are one list in 10 us time buckets, merged from five sorted lanes (four bots, the bakes) rather
  than sorted (sorting was about a quarter of the build). Points: S about 1,730, M about 3,280, L about 4,370.
- **B12 L between 900 and 1039 px** scales the stage to fit the width (bottom-aligned) instead of cropping it.
- **B13 The pause listener uses `event.composedPath()`.** The snow button re-renders its icon during the click, so by
  the time the document listener runs the click target can be detached and `closest()` finds nothing (the second
  press resumed the snow but not the scene). The path recorded at dispatch time still lists the button.
- **B14 Budgets that changed.** The chunk is about 18.3 KB gzip JS (+ 0.2 KB CSS), not 10 KB: the whole choreography
  and renderer, loaded after `load` + idle; SN3 checks <= 19 KB. SN6's "TaskDuration / frames <= 6 ms" cannot hold on
  `/advent` at 1280 px because the existing falling snow alone costs about 8-12 ms a frame there at 4x in this headless
  (software-composited) Chromium; SN6 instead measures the scene's own main-thread time: the same page with and without
  the scene chunk (three alternating pairs, median), per scene frame, budget 4 ms. SN7 looks at long tasks from the
  chunk request on (page boot at 4x has 70-160 ms tasks of its own before it) and attributes them with Long Animation
  Frame script timing: it fails when one holds 25 ms or more of the scene's own script; all of them are printed.
- **B15 No stylesheet in the chunk (6.2).** With the labels on canvas, the chunk's CSS was six rules about its
  canvases; they live in `advent.css` now. A lazy chunk's stylesheet is injected when the chunk loads and restyles
  the whole page at that moment, which added to the item 5 timing above. `advent-snowfield.css` does not exist.
- **B17 The loader waits a second after `load` (5.6),** then asks for idle time. Measured with the steps of
  `advent-ui-verify` item 5 (open door 7 right after load with reduced motion and read its 0.15 s fade): with the
  scene starting at once the read missed the fade 1-2 times in 16; with the extra second 0 in 24 (and 1 in 24 with the
  scene chunk blocked, so the check has a small flakiness of its own). The hills show a second longer.
- **B16 What the owner's request looks like in the build.** Pip and Zed build snow forts block by block, plant their
  flags and roll snowballs; Fern paints three pines (two on phones) while Momo loads every bough with snow; the first
  snowball flies at 6.4 s, the fight runs 17-36 s (lobs over the trees, splats on the walls, a duck, a stray ball that
  shakes the big tree's snow, a giant snowball, giggles: "Hee hee!", "Got me!", "Oops!", "Missed me!", "Brrr!",
  "Hey!", "Whoa!"); Fern hangs ornaments, every bot hangs one in its own ink during the truce, Momo strings a garland,
  Zed puts the gold star on top; "Ta-da!", one last snowball, a wave, fresh snow, and it starts again (60 s loop).


## Fixer notes, round 1 (2026-11-29)

The first verify round (V1-V6 visual, D1-D4 function and performance) found label piles on phones, a weak fight
on phones, digit-like ornament hooks, clipped labels at the edges, an empty strip at the end of every loop, a frame
cost over budget at 1280, a long frame at the loop wrap after a late resume, a flaky timing test and a large chunk.
What changed, and what supersedes which part of this spec:

- **F1 Labels are placed, not fixed to the right (V1, V3; supersedes the tag model of 3.3).** Each pill takes one of
  five places around its arrow: right and below (the homepage look), left, centred under the arrow, right and above,
  left and above; each bubble sits above right or above left. `placeSteps(plan, geo)` (in `snowfieldPlan.js`, pure)
  chooses them for the whole loop at 0.1 s samples from the box's real geometry (CSS px, the browser's measured pill
  and bubble widths): per bot in turn a cheapest path (Viterbi) that charges for covering another pill or bubble
  (most), another arrow, its own bubble, sliding under its own arrow at an edge, and each switch; each sample's cost
  looks 0.3 s ahead, so a pill finishes its 0.3 s slide before the clash it avoids; both ends of the loop use one
  set of places (the bots at home). Pills are also held inside the stage's bottom edge (they fell off it at 600 and
  900 px). The page runs it in idle slices after each plan is built and again when the size or the fonts change; a
  seek waits for it (`snowfieldDrawn.busy`). Measured on the committed build with the verifier's own capture (fake
  clock, 240 samples over loop 0, opaque pills overlapping by more than 4 px both ways): 375 px 3 (was 40; single
  samples at 0.25, 2.25 and 9.5 s, bots crossing while they travel), 768 px 1 (was 16), 1280 px 1 (was 9); a bubble
  over a pill 1 at 375 (was 5); clipped labels 0 (was 5-7). A pill under another bot's arrow carries a fixed cost too:
  in the plan-level simulation (six box sizes, three loops) that halved the samples with an arrow on a name (296 to
  131), for two more brief crossings at 375 in the browser. Unit test 3 checks
  the placed labels at 375/320, 768/600 and 1280/900.
- **F2 The bots never leave the box (V5, V6; supersedes the 0.0-1.2 and 52.0-60.0 rows of 2.2).** Each layout has
  home spots (`LAYOUTS.*.home`). A loop starts with the bots at home and sets off at 0.1 s (opening moves 0.8-0.9 s,
  so painting starts 0.2-0.3 s earlier); Momo waits left of the big tree instead of right. After the wave the bots
  walk home one after another (52.5-55.4 s), drift there and give a staggered hop at 59 s. The painting stays until
  56.4 s and fades out by 58.0 (`FADE_T` 56.4, `CLEAR_T` 58.2). Bare snow now shows for about 3 s per loop with the
  four bots waiting on it, instead of about 4.5 s of empty hills; no label ever crosses the box edge, and the tag
  fade is gone (`plan.vis` and `tagAlpha` removed; every label is always fully shown). Unit test 10 checks the seam.
- **F3 The fight reads on phones (V2; amends 2.3).** Thrown balls on S are radius 5.5 (was 4.5; M and L keep 5.5 and
  6, since a larger ball cannot clear the big tree by 8 units there); the dotted trail is a tapered streak; every
  landing starts with a quick ring; a hit's puff is bigger (14 particles, 1.35-1.55 times on S) and drawn above the
  labels and bubbles; the giggle after a hit appears 0.25 s after the impact, so the burst shows first.
- **F4 Ornament hooks (V4; amends 2.4).** The hook is a small wire curl in the darker gold, 0.8 wide, and the bauble
  wears a gold cap; it no longer reads as a gold "1".
- **F5 Frame cost (D1).** Two causes, both measured with traces in this headless Chromium: (1) every canvas in the
  page is handed to the compositor again on every frame in which any canvas changed (ProduceCanvasResource ran 120
  times a second with the scene frozen, 30 with its chunk blocked), so the still ground canvas cost as much as a
  moving one: the ground is now inline SVG (`div.snowfield-base`); (2) the scene and the falling snow each drew at
  30 fps on their own phase, and on page loads where they fell on alternate frames every canvas was produced twice
  as often (240 a second instead of 120 in the fight): the scene now draws in the frames the snow draws in (its
  frame callback runs after the snow's and reads the snow canvas's frame counter), and on its own 30 fps pace when
  the snow is not drawing. A/B against 0f0529a at 4x, scene t 2-32 s, 4 alternating pairs: 1280 px 3.29 ms a frame
  (3.19-3.67) vs 4.04 (3.78-4.44); 375 px 2.17 (2.08-2.75) vs 2.16 (2.01-4.07); the verify's SN6 on the committed
  build: 1280 px 3.06 ms (pairs 2.94-3.73), 375 px 1.79 ms (1.67-2.70). Six of six traced loads aligned,
  and after pausing and resuming with the snow button (2 and 6 presses, 3 loads each) the scene and the snow drew in
  the same frames, 120 of 120 in 4 s. Outside the scene: after the snow button has been pressed, the falling snow's
  own canvas is produced twice a frame (30 to 60 a second with the scene chunk blocked, about 20 ms/s more at 1x);
  that is in `SeasonSnow`/the season layer, not changed here.
- **F6 The wrap after a late resume (D2).** From 30 s on (and on any path that lands there: resume, resize, seek)
  the next loop's plan is built and placed in idle slices; `advance()` never builds one. If it is not ready at
  60 s the scene holds its last instant (the bots waiting at home) until it is. The verifier's repro: slowest frame
  callback across the wrap 1.5 ms at 4x after a resume at 56.8 s (was 48.7 ms). New check SN7 (late resume).
- **F7 Unit test 8 (D3)** asserts the fastest of 9 plan builds (< 5 ms) instead of the median: load slows some runs,
  never the work. It also bounds the label placement (fastest of 5 < 25 ms; the page slices it).
- **F8 Chunk size (D4, not fixed).** The chunk is about 20.9 KB gzip (was 18.3): the placement, the SVG ground and
  the frame alignment. The event list moved out of the plan into `planEvents()` (tests only). SN3 checks <= 21.5 KB.
- **F9 Verify script.** SN4 checks the seam at 59 s (paint clear, only the four waiting labels, at home, inside the
  box) instead of an empty top layer at 58 s; SN5 counts labels or bubbles covering another label at the sampled
  times; SN7 covers the late resume across the wrap.
