# Spec: Wet Wash, more translucent with a slightly darker edge

Feature key `wwedge`. Status: built on `wip/wwedge-engine`, 2026-11-28, on top of `wip/wclook-sprite` (7dc73be). Nothing
is deployed. Two commits: the engine (`edgePool`, no pixel change) and the Wet Wash preset on top of it.

Numbers are from headless Chromium 149 (SwiftShader software raster) on the Linux dev machine, not from a device.

## The request
The owner, after the wclook renders: "The watercolor and wet wash are way better. Just one thing on wet wash it needs to
be more translucent but slightly more opaque at the edges." Only Wet Wash changes. Watercolor stays exactly as wclook
left it, and the rings must not come back: the edge has to come from the stroke as a whole, never from a per-dab rim.

## What ships
1. **Engine**: an inline wash dab field `edgePool` (strength, 0..0.8; `normalizeInlineDab` keeps it only as a positive
   number on a wash dab, so no stored op and no other brush changes). With it, `applyEdgePool` (in `brushes.js`) puts a
   band of denser pigment along the outer edge of the whole stroke:
   - The mask is the stroke's own coverage on a coarse grid (4 world px per cell, world-aligned): the alpha boosted to a
     solid sheet ("lighter" x4, so 8a), then eroded (the product over the corners of a 2e-cell square, e = round(0.16 x
     size / 4) cells, 1..5). A cell is in the band when the stroke covers it but not everything around it, so the band
     runs only along the outline, never across the body, and a dab has no rim of its own.
   - The band is the stroke's own paint made denser (the grid copy multiplied by itself: colors squared, alpha 2a - a^2),
     drawn source-over inside the stroke at `edgePool`, upscaled and clipped to whole cells.
   - **Live, not at pen-up**: every `size` px of walked path (at least 48 px) the renderer bands the cells the stroke has
     left behind (farther from the last point than a dab can reach plus the erosion's reach), each cell exactly once
     (the calls' clips tile the stroke), and the commit bands the rest. So the live preview already shows the edge and
     only the tail near the last point appears at pen-up.
   - **Overflow seams** (a stroke whose buffer passes 2048 px banks a chunk mid-stroke): the chunk's commit feathers out
     the cells around the cut (ahead of the last point along the last segment), and hands the next buffer a ghost of its
     wet area there, which the next buffer's erosion unions in. The seam is then a short soft gap in the band, not an arc
     across the stroke.
   - Determinism: integer cell shifts and clip rects, whole-canvas scaled draws (no fractional or out-of-bounds source
     rects, the risk that sank the buffer prototype), no `ctx.filter`, no readback, nothing in the guarded dab path.
     Triggered per point off the walked length, like the dab walk, so every consumer bands the same cells.
2. **Preset** (`NATURAL_DABS["watercolor-wet"]`): `flow` 0.16 -> 0.1, `edgePool` 0.5. Everything else as wclook.

## Measured (CURRENT = 7dc73be, NEW = this branch)
Cross-section of a straight stroke at pressure 0.75 (`scripts/lab/wwedge.html` `profile`: darkness = 1 - luminance on
white, averaged along x 200..840; centre = |dy| <= 0.12 half-width; edge = the peak in 0.45..1.05 half-width):

| Case | centre CURRENT -> NEW | edge / centre CURRENT -> NEW |
|---|---|---|
| pink, size 30 | 0.221 -> 0.166 | 0.95 -> 1.11 |
| ochre, size 90 | 0.247 -> 0.177 | 0.93 -> 1.28 |
| blue, size 44 | 0.336 -> 0.252 | 0.93 -> 1.13 |
| pink, size 30, pressure 0.3 | 0.147 -> 0.115 | 0.93 -> 1.20 |

OLD (main today) reads 0.180 / 0.197 / 0.276 / 0.112 centre, edge / centre 0.97..0.98.

Rings (`ringStats`, same metric as wclook; lower = smoother): size 30 centre 0.046 -> 0.047, half 0.044 -> 0.052, near
edge 0.121 -> 0.095, edge RMS 0.24 -> 0.23 px; size 90 centre 0.055 -> 0.062, half 0.058 -> 0.073, near edge 0.091 ->
0.094, edge RMS 0.69 -> 0.58 px (OLD: 0.096 / 0.112 / 0.242 / 3.38 px). No rings in the renders.

Pen-up pop (lab `strokes`, stroke-mean, worst of 2): Wet Wash 0.0135 / 0.0227 / 0.0253 -> 0.0102 / 0.0203 / 0.0309 at
sizes 12 / 32 / 80. Size 80 is worse (its tail, about 1.5 sizes, gets its band at pen-up) and was already above the 0.024
cap Watercolor meets. A commit-only band measured 0.044 to 0.069, which is why the band goes on live. wetover G6 pop (the
gate, 0.024): 0.010 to 0.014 -> 0.014 to 0.019. Watercolor unchanged (0.0095 / 0.0159 / 0.0195).

Mixing: dry yellow over blue hue 72.9 -> 73.3 (gate 70), vivid wet red over blue median chroma 0.101 -> 0.095 (gate
0.08), gray 0%. Mixing 4/4, vivid 5/5, wetover 244/244 checks pass.

Cost (lab `timing`, the 1300 px wave, median ms): add 90.2 -> 103.7 at size 32, 110.8 -> 124.5 at 80 (+15% / +12%);
commit 49.3 -> 50.3 and 51.3 -> 52.5 (+2%). With a preview read every 6 points (the app's per-frame draw): add +13% /
+11%. Each trail call costs about 0.4 ms here, mostly per-draw overhead on small canvases. The wetfix pen-up fence: 1.07x.

Parity: `scripts/brush-parity-test.mjs` with its Watercolor rect swapped for two crossing Wet Wash strokes, against a
local `server.js` serving this build: local, live remote and history reload SHA-256-identical. Golden: every group
byte-identical; v4-wclook re-frozen (below).

## Renders
(`scratchpad` = `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad`)
- OLD / CURRENT / NEW, Wet Wash only: `scratchpad/wwedge/engine/compare.png`
- 3x crops (pink 30, size 90, the overlap, the pressure ramp): `scratchpad/wwedge/engine/zoom.png`
- A size-90 stroke that banks an overflow chunk (CURRENT above, NEW below): `scratchpad/wwedge/engine/size90-overflow.png`

## Golden
v4-wclook re-frozen before the preset switch ships, as the polish round did: `golden-wclook-dabs.json` (Wet Wash flow
0.1, edgePool 0.5), plus one stroke appended to the group (`wcWashSeam`, a size-90 Wet Wash stroke that banks an
overflow chunk, so the live trail, the pen-up rest and the seam are pinned). Hash `943cbac7fd54` -> `fdad13cdcc66`;
`golden.json` `appends[]` records it. Run `node scripts/brush-lab.mjs --golden --allow-baseline-drift
v2-catalog,v3-natural-wet,text`.

## Must check before the preset switch
1. **Real device**: Wet Wash at sizes 30, 60 and 90 on the owner's tablet and an iPad (stroke smoothness while painting,
   pen-up, the look of the edge). The per-call cost is SwiftShader per-draw overhead; a GPU canvas may instead pay a
   readback when the GPU stroke buffer is drawn into the small work canvases. Not measurable here (no GPU).
2. **The owner** looks at `compare.png` and signs off on the strength (0.5) and the thinner film.
3. **Long strokes**: an overflow seam leaves a short soft gap in the band; check it is acceptable on device.

## Rollout
1. **Engine commit only, first.** It changes no pixels (every golden group byte-identical). The preset may not ship until
   it has been live 48 hours: a cached old client drops `edgePool` and would paint the strokes without the band.
2. **Preset commit**, with or after the wclook preset switch and B2, at the later of those and engine + 48 h. If it
   cannot make that window, ship the wclook presets without it (flow 0.16, no edgePool) and re-freeze v4-wclook back.
