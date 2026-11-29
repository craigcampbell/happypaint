# Spec: Wet Wash, more translucent and slightly more opaque at the edges (wwedge)

Feature key `wwedge`. Branch `wip/wwedge-engine2` (round 2), on top of `1ae8865` (`wip/wwedge-presets`: Wet Wash
flow 0.16 -> 0.11, the translucent half). Two commits: the engine (the inline dab field `edgePool`, no preset change)
and the preset (Wet Wash writes `edgePool: 0.6`). Nothing is deployed.

The owner, on the wclook renders (2026-11-28): "The watercolor and wet wash are way better. Just one thing on wet wash
it needs to be more translucent but slightly more opaque at the edges."

Numbers are from headless Chromium (software raster) on the Linux dev machine, through the engine's real path
(`makeStrokeEntryCore` -> `addPoints` -> `prepareStrokeCommit` -> `buf.commit`); the lab page is
`scripts/lab/wwedge2.html`. None are from a device yet.

## Round 1 and why it was rejected
`wip/wwedge-engine` banded the stroke LIVE, into the buffer, on 4 px cells, each cell once, about every `size` px of
path. Colouring in back and forth banded a row's cells before the next row arrived, so the band froze at tile
boundaries: hard rectangular steps and an outlined arc inside the filled area. The band was also a cut-out core (a crisp
inner line, ratio 1.28 at size 90), popped 0.031 at size 80, added 12-15 % to the stroke, and left a gap at the
overflow seam.

## What round 2 does
1. **The band comes from the whole stroke's coverage, never baked mid-stroke.** `applyEdgePool` (first of the commit
   passes, gated on `fx.edgePool > 0`) works on a world-aligned grid of `q = round(size / 8)` px (at least 2):
   - `S` the buffer at 1/q; `M` = S's alpha x 4 (the wet area, ~1 inside);
   - `B` = M through four half-cell 2 x 2 box passes (one bilinear draw each);
   - `E` = M^2 (1 - B): ~0 inside, rising smoothly toward the outline (the second M keeps it off the faint fringe);
   - `W`, a width weight: B at quarter resolution, one more box pass, (1.9 x)^8, back up. High where the wet area is
     wide, low across a narrow line or a light touch (all edge, it would darken all over);
   - band = 8 x S x E x W, drawn upscaled UNDER the paint (destination-over) at the dab's `edgePool` strength.
   It is the stroke's own paint made denser, a smooth falloff inward, no cut-out core. Colouring in and circling leave no
   band inside the filled area: only the outline of the wet area and the rims of holes left in it.
2. **No pen-up pop: the preview shows the same band.** The band is a pure function of the buffer's pixels, so
   `drawEdgePoolPreview` keeps it over the cells new dabs dirtied (an update every 2 x size of walked path) and draws it
   under the live buffer. `App.jsx` calls it before drawing each live buffer (`renderStrokeFrame`: the stroke and its
   symmetry copies; `paintRemoteStrokeOverlays`: peers). The brush lab's pen-up probes (`scripts/lab/index.html`
   `measurePenUpPop`, the wetover `rawPreview`) model the same frame. It is a no-op for every stroke without the field.
3. **Overflow seam.** A chunk bakes everything but the cells around its cut and hands the next chunk its wet area and
   its paint there (+2 cells); the next chunk unions the wet area (its start is not an edge) and lays the cut's band
   (band-only paint over the committed tail, clipped to the cut). Both sides resample the same cells: no gap, no arc.
4. **Determinism.** Grids aligned to world multiples of 4 cells, whole-cell source rects in bounds, integer or exact
   half-cell shifts, no filter, no readback, no JS per pixel, nothing in the guarded dab path. `normalizeInlineDab` keeps
   the field only as a positive number on a wash dab (clamped to 1), so every stored op and every other brush is
   unchanged.

## Preset (second commit)
Wet Wash (`watercolor-wet`): `edgePool: 0.6`. Every other field as in `1ae8865` (flow 0.11). Watercolor is unchanged.
v4-wclook re-frozen (see "Tests and golden").

## Measured
See the preset commit message and the build report for the full table. In short (Wet Wash, pressure 0.75):
- Edge-to-centre ratio (peak in 0.45..1.05 of the half-width over the centre): TRANSLUCENT 0.93 at every size. NEW
  size 20: 1.07, 30: 1.09, 44: 1.03, 60: 1.07, 90: 1.16, 120: 1.11. Size 12 and light touches (pressure 0.35): no band
  by design (0.92..0.95). Centre darkness within +1..3 % of TRANSLUCENT.
- Pen-up pop (lab strokes, worst of 2, cap 0.024) at 12 / 32 / 80: TRANSLUCENT 0.0108 / 0.0195 / 0.0233; NEW 0.0113 /
  0.0186 / 0.0213 (0.0217 at 80 with the preview run every 4 points, as the App would). Without the live preview it
  would be 0.0234 / 0.0398 / 0.0459: the preview is what keeps the pop down.
- Cost (software raster, wave stroke): addPoints unchanged; commit +14 % at size 32 (38 -> 43.5 ms) and +7 % at size 80
  (56 -> 60 ms), over the +10 % target at 32. The live preview adds about 2.4 / 3.2 ms per previewed frame at 32 / 80
  in the same raster (the buffer draw it sits under costs about 1.1 / 1.25 ms).
- Lab gates (`brush-lab --only strokes,mixing,vivid,wetover --brushes watercolor,watercolor-wet`), all pass: pen-up
  pop 0.0113 / 0.0186 / 0.0213; dry yellow over blue hue 76.6 sat 0.266 (gate 70; was 72.5); wet vivid red over blue
  chroma 0.096, gray 0 % (gate 0.08; was 0.088); wetover 244 / 244 (G6 pop 0.0084 .. 0.0104, 0 px outside, the wetfix
  pen-up fence 1.11x, gate 1.2x). Watercolor unchanged.
- Parity (`scratchpad/wwedge2/build/parity-ww.mjs`, the real server.js and two clients): a dry Wet Wash scrub, a
  crossing stroke, a stroke across the whole 4000 px document (it banks overflow chunks) and a wet stroke over paint
  hash SHA-256-identical on the painter, the live peer and the peer after a history reload; every op carries
  `dab.edgePool: 0.6`.

## Tests and golden
- `test/edge-pool2.test.mjs`: the field's normalization, the renderer gate, the preview's no-op for other strokes, the
  pass outside the guarded dab path and first in the commit passes, the three App preview sites and the lab probes,
  and the presets.
- v4-wclook re-frozen once more (the switch has not shipped): `golden-wclook-dabs.json` (Wet Wash `edgePool: 0.6`), one
  appended size-90 Wet Wash stroke down the free right-hand column that banks overflow chunks (`wcWashSeam`),
  `golden-ops.json` regenerated, `golden.json` appends[] records it (`ce01e63baa2d` -> `2c83c6fdede3`). Every other
  group is byte-identical, on the engine commit too (where v4-wclook is still `ce01e63baa2d`).

## Must check before the preset ships
1. **Device.** Paint Wet Wash on the owner's Android tablet and an iPad with a build of the preset commit on a test
   server: frame rate while painting (the live preview's updates draw the GPU buffer into small canvases, a possible
   readback), pen-up time, and the look at sizes 20-90.
2. The owner signs off on the strength (0.6) from the renders.

## Rollout
1. **Engine deploy** (the engine commit only; it changes no pixels of any existing or new stroke until a preset writes
   the field). Record the time.
2. **Preset**, no earlier than 48 h after the engine deploy, and after the wclook preset switch it builds on. A cached
   old client drops `edgePool` and would paint Wet Wash without the band, so peers and replay would differ.
3. **Fallback.** Ship `1ae8865` alone (translucent, no edge band) if the device check fails.
