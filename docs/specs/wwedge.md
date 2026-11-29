# wwedge: Wet Wash's darker edge (the edge pool)

The owner on the wclook renders (2026-11-28): Wet Wash "needs to be more translucent but slightly more opaque at the
edges". The translucent half is preset-only (`1ae8865`, flow 0.16 -> 0.11, see `docs/specs/wclook.md`). This is the
edge half: an engine pass gated by a new inline wash dab field, `edgePool` (strength 0..1), and Wet Wash writing it.
Watercolor is unchanged.

Round 3. Round 1 (`wip/wwedge-engine`) banded a live trail on 4 px cells once, so colouring in back and forth left
steps and arcs; round 2 (`wip/wwedge-engine2`) baked each overflow chunk's band along its own edge (dark stripes when
the next row came back over it), switched the band on with an 8th-power width weight and an 8x gain (steps on pressure
ramps), drew it from a size/8 grid (scalloped outlines) and cost +13..23 % at commit.

## The pass (`src/utils/brushes.js`, `makeEdgePool` / `edgePoolBuild`)
- **S**: the stroke's raw paint on a fine grid of `round(size / 8)` px cells (2..4, world-aligned).
- **M**: the wet area, S's alpha on a `size / 8` mask grid, x 8, so even the thin seams between the rows of a stroke
  colouring in as it runs dry count as wet.
- **B**: M through 3 half-cell 2 x 2 box passes (recentred: an odd count leaves a half-cell shift).
- **E** = `min(1, 4 (1 - B))^2`: 0 where the wet area is wide all round, rising smoothly to the outline.
- **band** = S x E, then over itself (`1 - (1 - b)^2`), laid at the `edgePool` strength. The band's texture and outline
  are the paint's (2..4 px cells), its size factor is a blurred field: no inner line, no scallops, no steps.
- **When**: once, at the stroke's final commit, from the whole stroke, first of the commit passes (raw paint). An
  overflow chunk (the 2048 px buffer cap) bakes no band; it keeps its S (16 MB budget) and the final commit bands every
  chunk and the last buffer together. Cells inside the last buffer (its ink rect for a wet-over stroke) go under its
  paint; the rest goes to the buffer's commit (`strokeBuffer.extra`), laid on the target with multiply just before the
  buffer. `buf.dirtyBounds()` covers it and every final-commit wet-mix mark uses it.
- **Live preview** (`drawEdgePoolPreview`, App `renderStrokeFrame` / `paintRemoteStrokeOverlays` and the lab's pen-up
  probes, before each buffer): the same band, rebuilt around new dabs every 1 x size of walked path, plus the last two
  chunks'. Display only; it never feeds the commit.
- Full-resolution draws only touch the 16-cell tiles the dabs touched. No filter, no readback, no JS per pixel,
  nothing in the guarded dab path.

## Measured (lab, software raster; TRANSLUCENT = `1ae8865`, NEW = edgePool 0.9)
- Edge to centre (peak in 0.45..1.05 of the half-width over the centre, mean of 3 seeds, pressure 0.75):
  0.90..0.95 -> 1.14 / 1.19 / 1.10 / 1.01 / 1.04 / 1.14 / 1.07 at sizes 12 / 20 / 30 / 44 / 60 / 90 / 120. Centre
  darkness unchanged (+1.3 % at 30, 0 % at 60). A light touch (pressure 0.35) is all edge: +23 % darker at size 30,
  +3 % at size 60.
- Colouring in (sizes 20 / 40 / 90, gaps 0.4 / 0.6 / 0.8 x size), circling, a 2300 px colouring-in stroke with 18
  overflow chunks, a 1800 px dry-running scrub: inside the fill NEW equals TRANSLUCENT (row-mean difference 0); the band
  is on the outline and around real gaps only. Overflow cuts: no gap, no arc.
- Pen-up pop (worst of 2, preview every 4 points): 0.0108 / 0.0195 / 0.0233 -> 0.0107 / 0.0184 / 0.0237 at 12 / 32 / 80
  (cap 0.024). The lab's strokes scenario: 0.0107 / 0.0177 / 0.0235.
- Cost (lab wave, which banks one overflow chunk at 32 and 80; 15-21 interleaved rounds): commit +8..10 %, add
  within +2 %. Live preview about 1.2 ms per previewed frame.
- Gates: dry yellow over blue hue 77.1 (gate 70); wet vivid red over blue chroma 0.091, gray 0 %; wetover 244 / 244.
- Parity: Wet Wash scrub, crossing, a document-wide stroke (overflow chunks) and a wet stroke are SHA-256-identical on
  the painter, the live peer and the history reload.

## Golden and tests
- The engine commit leaves every golden group byte-identical (`v4-wclook` `ce01e63baa2d`).
- The preset commit re-freezes `v4-wclook` (the switch has not shipped): `golden-wclook-dabs.json` gets
  `edgePool: 0.9`, and the group gains two Wet Wash strokes that bank overflow chunks (a size-90 meander and a size-70
  colouring-in scrub). `ce01e63baa2d` -> `a81448fa6466`, recorded in `golden.json` `appends[]`.
- `test/edge-pool3.test.mjs` covers the field, the gate, the grids, the preview no-op, `extra` / `dirtyBounds()`, the
  pass placement and the call sites.

## Rollout
1. Engine commit first. It changes no pixels of any existing stroke.
2. The Wet Wash preset (`edgePool: 0.9`) no earlier than 48 h after the engine deploy, and with or after the wclook
   preset switch (it edits the same dabs). A cached old client drops the field and would paint without the band, so
   peers and replay would differ from the painter.
3. Fallback: `1ae8865` alone (translucent, no darker edge).
