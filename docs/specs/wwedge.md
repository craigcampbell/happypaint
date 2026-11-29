# wwedge: Wet Wash, more translucent with slightly more opaque edges

Owner (2026-11-28, on the wclook renders): "The watercolor and wet wash are way better. Just one thing on wet wash it
needs to be more translucent but slightly more opaque at the edges."

- **Translucent** (preset only, `1ae8865`, branch `wip/wwedge-presets`): Wet Wash `flow` 0.16 -> 0.11. Ships with the
  wclook preset switch. See `docs/specs/wclook.md`, "Follow-up: wwedge".
- **Edges** (this spec, round 4, branch `wip/wwedge-engine4`): an engine pass gated by a new inline wash dab field,
  `edgePool`, then the Wet Wash preset writes `edgePool: 0.7`.

## Rollout
1. Deploy the engine commit (`wwedge engine round 4`, no preset change). Every stored op and every brush is unchanged
   (all golden groups byte-identical).
2. No earlier than 48 h later, deploy the preset commit (Wet Wash `edgePool: 0.7`). A cached old client drops the
   field and would paint the stroke without the band, so peers and replay would differ from the painter until then.
3. Fallback: `1ae8865` alone (the translucent half).

## Design (src/utils/brushes.js, makeEdgePool / edgePoolBuild)
The band is more of the stroke's own raw paint, laid where its wet area has an outer edge, weighted by how wet the
stroke was there:
- **Wet area**: the stroke's dabs swept as discs (round-capped polylines), never the paint's alpha. The edge sits at the
  same place for a dark or a light, a dense or a thin film, and rows of a stroke colouring in that touch leave no seam.
- **E** (where): the wet area on a size / 8 grid through six half-cell passes, ramped from 0.97 down to 0.5. 0 inside
  any stroke or coloured-in area, rising smoothly to 1 at the outline. No cut-out core, so no inner line.
- **Wc** (taps): the wet area on a size / 2 grid through eight passes, ramped up from 0.15 to 0.28. 0 around a tap or a
  dot (a ring would read as a donut), 1 along a stroke.
- **Wd** (light strokes): each dab's disc scaled by 1.5 x smoothstep(dab width / size, 0.62 .. 0.8), two passes. No band
  under pressure ~0.5 (a narrow light line is all edge), the whole band from ~0.75. A ramp in the dab's own width, so a
  pressure ramp has no step. A stroke with no heavy dab has no band and costs nothing.
- **Band** = raw paint (fine grid, 2..4 px) x E x Wc x Wd, over itself twice, at the edgePool strength. First of the
  commit passes. For a multiply stroke (Wet Wash) it is laid on the target with multiply just before the buffer
  (strokeBuffer `extra`, covered by `dirtyBounds()`), the same over the buffer and over overflow chunks; for a
  source-over stroke (the wet floor, a near-white color) under the buffer's paint.
- **Overflow** (the 2048 px buffer cap): a chunk bakes no band; the final commit bands the whole stroke. A stroke that
  banks a third chunk drops its band for good, so the live view never shows a band that later appears or vanishes, and
  memory stays bounded. A stroke whose last buffer is empty still lays its chunks' band.
- **Live preview** (`drawEdgePoolPreview`, App's three preview sites and the lab probes): one canvas over the stroke's
  whole extent so far, rebuilt around new dabs every size of path, drawn with the buffer's composite. The commit lays
  the same band, so pen-up does not pop.
- **Determinism**: world-aligned grids, exact half-cell shifts, the discs a function of the dab sequence, no filter, no
  readback, no per-pixel JS, nothing in the guarded dab path.

## Measured (lab, headless Chromium software raster; TR = 1ae8865, NEW = edgePool 0.7)
- Edge to centre (peak in 0.45..1.05 of the half-width over the centre, 3 seeds): pressure 0.75 0.90..0.94 ->
  1.07..1.10 at sizes 12..120; pressure 1 0.91..0.95 -> 1.02..1.10. Centre darkness unchanged. Total ink +19..26% on
  those strokes (the shoulders of the stroke fill in), x1.00 at pressure 0.3 and 0.5.
- Taps (sizes 20/40/90, single and overlapping): unchanged (rim / centre 1.02..1.05 both).
- Colouring in (sizes 20/40/90, row gaps 0.4/0.6/0.8 x size) and circling: inside the fill NEW equals TR; the band is
  on the outline and around holes only, smooth contours. Strokes banking 3..18 overflow chunks: identical to TR.
- Pressure ramps (20/44/90): the band fades in from pressure ~0.5 to ~0.75 with no step.
- Pen-up pop (lab strokes scenario, cap 0.024): 0.0097 / 0.0178 / 0.0225 at 12 / 32 / 80 (TR 0.0108 / 0.0195 / 0.0233).
  Live last frame vs final on 2-chunk strokes: mean 0.0065 / 0.0030 (TR 0.0059 / 0.0029).
- Gates: dry yellow over blue hue 80 (gate 70); wet vivid red over blue C 0.099, gray 0%; wetover 244 / 244, pen-up
  fence 1.08x.
- Cost (judge `t.js`, lab wave, CPU raster): add +0..+3%, commit about +10..+13% at sizes 32 and 80 (over the +10% aim
  by ~1.5 points; the band's full-resolution lay is one more pass over the stroke). GPU and device costs unmeasured.

## Tests and golden
- `test/edge-pool4.test.mjs`: the field, the gate, the grids, the dab weight, the preview no-op, strokeBuffer
  extra / dirtyBounds, the pass placement, the chunk cap, the call sites, the preset.
- Golden: the engine commit leaves every group byte-identical (v4-wclook `ce01e63baa2d`). The preset commit re-freezes
  v4-wclook (the switch has not shipped): `golden-wclook-dabs.json` (Wet Wash `edgePool: 0.7`), two appended Wet Wash
  strokes that bank overflow chunks (a size-90 meander with the band across its chunks, a size-70 colouring-in scrub
  past the chunk cap), `golden-ops.json` regenerated, `golden.json` `appends[]` records `ce01e63baa2d` ->
  `c1834340245e`.
- Parity (real `server.js` on a free port): Wet Wash scrubs, crossing, a document-wide stroke, slow heavy strokes and a
  wet stroke hash SHA-256-identical on the painter, the live peer and the history reload.
