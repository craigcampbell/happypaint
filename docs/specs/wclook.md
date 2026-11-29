# Spec: Watercolor and Wet Wash paint one stroke, not a chain of circles

Feature key `wclook`. Status: built on `wip/wclook-sprite`, 2026-11-28. Nothing is deployed yet; production runs
`main`. Two commits: `e7b8a4e` (engine, no pixel change) and the preset switch on top of it (Watercolor and Wet Wash
write `sprite: "washSoft"`).

Numbers are from headless Chromium 149 (SwiftShader software raster) on the Linux dev machine. None are from a real
device yet (see "Must check before the preset switch").

## The problem
On the owner's Android tablet, Watercolor and Wet Wash strokes read as rows of overlapping rings. The target is one
continuous wash with soft, even edges and soft paper grain inside, with no visible dabs.

## Cause (measured)
About 7 to 8 dabs land on every pixel of a wash stroke, and each dab carried a visible outline: the wash sprite's pooled
rim, plus a different position, size, alpha and step for every dab from the random rolls (scatter 0.09, sizeJitter
0.22, flowJitter 0.35, spacingJitter 0.3, bloom 0.33, 8 variants). The bloom also added a second stamp at 1.3x size,
which drew the big circles.

An ablation showed that switching off any one roll still leaves rings, but switching off all of them makes even the old
wash sprite smooth. So the jitters are the main cause and the rim makes it worse. A new sprite is not needed to remove
the rings; it is needed to get a soft edge without them.

## What ships
1. **Engine (`e7b8a4e`)**: a new, appended atlas family `washSoft` in `src/utils/brushSprites.js` (8 variants, 4 to 7
   drybrush): a soft, rimless, flat-topped blotch whose alpha falls off smoothly from 0.72 to 1.1 radii, with a +-4%
   outline wobble and a faint mottle. `normalizeInlineDab` keeps `sprite: "washSoft"` only on a wash dab with exactly
   that value; an absent field means the old wash atlas, so every stored op replays byte-identically. The `washSoft`
   formula is frozen from the moment any stroke uses it.
2. **Presets (the switch)**, `src/utils/brushes.js` `NATURAL_DABS`:

| Field | Watercolor (main -> wclook) | Wet Wash (main -> wclook) |
|---|---|---|
| `sprite` | (none) -> `"washSoft"` | (none) -> `"washSoft"` |
| `spacing` | 0.13 -> 0.11 | 0.12 -> 0.11 |
| `flow` | 0.17 -> 0.12 | 0.22 -> 0.16 -> 0.11 (wwedge, below) |
| `scatter` | 0.09 -> 0.015 | 0.08 -> 0.015 |
| `sizeJitter` | 0.22 -> 0.03 | 0.22 -> 0.03 |
| `flowJitter` | 0.35 -> 0.1 | 0.3 -> 0.1 |
| `spacingJitter` | 0.3 -> 0.2 | 0.25 -> 0.2 |
| `bloom` | 0.33 -> 0 | 0.3 -> 0 |
| `granulation` | 0.3 -> 0.45 | 0.32 -> 0.45 |
| `grain` | 0 -> 0.15 | 0 -> 0.15 |
| `diffuse` | 0.3 (unchanged) | 0.45 -> 0.35 |

   Unchanged: `minSize`, `rotJitter`, `dry`, `startFlow`, `bleed`, `wetEdge`, `blend`, `mixModel`, `mix`, `pickup`,
   `drag`, `charge`, `pool`.

Why these values:
- **Jitters down, bloom off**: with a soft dab the stroke sums to one film, so the jitters only need to keep the edge
  alive. `sizeJitter` 0.03 and `scatter` 0.015 (the sprite draft had 0.06 and 0.025) lower the edge scallop a further
  10% at size 30 and 90 without bringing back banding.
- **Spacing 0.11**: at 0.13 a faint banding showed above size 80.
- **Grain**: both judges found the paper grain barely visible on the smooth film. `granulation` (the soft paper mottle)
  and `grain` (the paper tooth) are existing commit passes, world-aligned, so no engine change is needed. `grain` thins
  the film where `granulation` darkens it, so together they pop *less* at pen-up than before. `granulation` stops at
  0.45: at 0.5 the wet red-over-blue vivid chroma fell to 0.083 (gate 0.08).
- **Wet Wash diffuse 0.45 -> 0.35**: without the base bloom, a stroke over blank paper is thinner than one swelling and
  blooming over damp paint, and at 0.45 the lab's dry yellow-over-blue glaze read hue 69 (gate 70). Wet-into-wet swells
  a bit less. **The owner should sign off on this.**

## Measured results (main -> final presets)
Ring metric (`scripts/lab/wclook.html` `ringStats`; a straight 820 px stroke at pressure 0.75, measured over x 200..840).
The lengthwise numbers are the scallop RMS divided by the mean darkness (lower = smoother). The edge number is the RMS
of the edge position.

| Case | centre | half-width | near edge | edge RMS |
|---|---|---|---|---|
| Watercolor size 30 | 0.101 -> 0.047 | 0.137 -> 0.056 | 0.248 -> 0.082 | 1.44 -> 0.24 px |
| Wet Wash size 30 | 0.064 -> 0.046 | 0.082 -> 0.044 | 0.236 -> 0.121 | 0.83 -> 0.24 px |
| Watercolor size 90 | 0.134 -> 0.063 | 0.192 -> 0.068 | 0.325 -> 0.076 | 3.83 -> 0.78 px |
| Wet Wash size 90 | 0.096 -> 0.055 | 0.112 -> 0.058 | 0.242 -> 0.091 | 3.38 -> 0.69 px |

The centre and half-width figures are about 0.008 higher than the grain-free sprite draft (0.039 and 0.046 for
Watercolor size 30). That is the paper grain itself, which this band-pass also counts: the share of the energy at the
dab period did not rise (Watercolor size 30 centre: 0.67 in the draft, 0.60 final), the near-edge and edge-position numbers went down,
and no rings show in the renders.

Grain inside the stroke (size 90, centre band, fine = RMS of the 5 px high-pass over the mean darkness): Watercolor
0.033 (main) / 0.021 (draft without grain) / 0.051 (final); Wet Wash 0.025 / 0.017 / 0.049.

Pen-up pop (lab `strokes` scenario, stroke-mean, worst of 2 strokes; cap 0.024):

| Brush | size 12 | size 32 | size 80 |
|---|---|---|---|
| Watercolor, draft without grain | 0.0122 | 0.0199 | 0.0265 (over the cap) |
| Watercolor, final | 0.0095 | 0.0159 | 0.0195 |
| Wet Wash, draft without grain | 0.0182 | 0.0305 | 0.0338 |
| Wet Wash, final | 0.0135 | 0.0227 | 0.0253 |

Main reads Watercolor 0.016 at size 32 and 0.022 at size 80. With B2's `wetBlend: "over"` (the `wetover` scenario) the
pop is 0.008 to 0.010 for Watercolor and 0.010 to 0.014 for Wet Wash.

Mixing (lab `mixing`, dry yellow over blue, gate hue 70..170 and saturation >= 0.08 for the washes): Watercolor hue 75.8
sat 0.253, Wet Wash hue 72.9 sat 0.275. Vivid wet red over blue: median chroma 0.087 / 0.101 (gate 0.08), gray 0%.
All 25 mixing, 53 vivid, 244 wetover and 8 smudge checks pass.

Cost (lab timing, size 32 / 80): Watercolor add 34.0 / 32.2 ms, commit 56.5 / 53.4 ms (main 39.5 / 35.8 and
56.5 / 55.1). The bloom is gone, so there is one draw per dab instead of 1.29, and the extra dabs from spacing 0.11 cost
nothing overall. The two added commit passes cost nothing measurable. The wetfix pen-up fence is 1.08 to 1.09x (gate
1.2x). Memory: one more 512 KB atlas and 8 more idle prebuild pieces (about +7 ms warm, spread out).

Size-90 pressure ramp (`ramp90.png`): the edge lumps at the heavy end are reduced but not gone. The lump that remains is
at the pressure peak of the ramp (the stroke is widest there and the width has a kink), and it stays the same with
`sizeJitter`, `scatter`, `spacingJitter` or `rotJitter` at zero. Spacing 0.09 smooths it slightly but costs 22% more
dabs and raises pop, so it was not taken.

## Follow-up: wwedge (owner review, 2026-11-28)
The owner: "The watercolor and wet wash are way better. Just one thing on wet wash it needs to be more translucent but
slightly more opaque at the edges." Preset-only answer (branch `wip/wwedge-presets`): Wet Wash `flow` 0.16 -> 0.11.
Watercolor is unchanged.
- **Translucent: done.** Mean centre darkness (straight stroke on white, pressure 0.75) 0.223 -> 0.178 at size 30,
  0.329 -> 0.256 at size 90 (about main's pre-wclook Wet Wash, 0.177 / 0.255). Pen-up pop (stroke-mean, worst of 2)
  0.0135 / 0.0227 / 0.0253 -> 0.0108 / 0.0195 / 0.0233 at size 12 / 32 / 80, so Wet Wash now meets the 0.024 cap.
  Dry yellow over blue hue 72.9 -> 72.5; wet vivid red over blue chroma 0.101 -> 0.088. Flow 0.10 read hue 70.9 and
  chroma 0.084, too close to the gates. Rings unchanged (ringStats and renders).
- **Darker outer edge: not possible with live fields.** The edge-to-centre darkness ratio (outer band 0.6..0.95 of the
  half-width over the centre band) stays 0.68..0.78 for every combination tried. `wetEdge` stamps a darkened copy at
  (+1.5, +1.5) inside the stroke's alpha, so it darkens the whole body and leaves a lighter crescent on one side; it adds
  21-33% to the commit on the software raster (size 32 / 80) with no edge gain. `bleed` draws copies behind the stroke,
  which thickens the middle more than the edge. A pooled edge needs a new commit pass that knows where the stroke's
  boundary is (an engine deploy and a new 48 h clock).
- **Darker outer edge, round 2 (engine): `wip/wwedge-engine2`**, spec `docs/specs/wwedge.md`. The inline dab field
  `edgePool` (a commit-time band from the whole stroke's coverage, shown live under the buffer, so no pen-up pop), and
  Wet Wash `edgePool: 0.6`. v4-wclook re-frozen once more for it (with an overflow stroke, `wcWashSeam`).

## Renders
(`scratchpad` = `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad`)
- Before/after, dry: `scratchpad/wclook/polish/before-after.png` (wet-mode pass and 3x zoom in `scratchpad/wclook/polish/render/`)
- Size-90 pressure ramp: `scratchpad/wclook/polish/ramp90.png`
- The ablation that found the cause: `scratchpad/wclook/tune/r2/m.png`

## Tests and golden
- Golden group `v4-wclook` (appended): frozen literals in `scripts/lab/golden-wclook-dabs.json`, which equal the final
  presets plus B2's `wetBlend: "over"`. It was re-frozen before the preset switch shipped, when grain and the
  jitters were tuned (hash `49e2212580ba` -> `943cbac7fd54`), and again for the wwedge Wet Wash flow 0.16 -> 0.11
  (`943cbac7fd54` -> `ce01e63baa2d`); `golden.json` `appends[]` records each. Once the switch ships, never refresh it
  again: a later preset change needs a new appended group.
- Every other golden group is byte-identical. The three known machine drifts (`v2-catalog`, `v3-natural-wet`, `text`)
  are as before; run `node scripts/brush-lab.mjs --golden --allow-baseline-drift v2-catalog,v3-natural-wet,text`.
- `test/wash-soft.test.mjs`, `test/wet-wash.test.mjs`, `test/paint-mix.test.mjs`,
  `test/brushmix-parity.integration.mjs`: 29 of 29 pass (the parity run 14 of 14). `make-golden-ops.mjs --check`, lint
  and build pass.

## Must check before the preset switch
1. **Real device.** Paint both brushes with the stylus on the owner's Android tablet and on an iPad, using a build of the
   preset commit on a test server (not prod). Time the stroke and the pen-up, look for rings at sizes 30, 60 and 90, and
   check that the grain reads as paper and not as dirt on light colors.
2. **Cold prebuild and iOS memory** with the extra atlas, on a device. The sprite lab's 80 ms cold-prebuild gate already
   fails on the base (about 159 ms here), so it cannot catch a regression.
3. **The owner signs off on Wet Wash diffuse 0.45 -> 0.35.**
4. **After rebasing onto B2**, re-run `node scripts/brush-lab.mjs --golden` (v4-wclook must pass with the live presets),
   and the four tests above.

## Rollout (follows the brushmix and wetfix rule)
1. **Engine deploy: `e7b8a4e` only, as early as possible.** It changes no pixels. Record the deploy time. The preset
   switch may not ship until 48 hours after it.
2. **B2 (wetfix)** as planned, earliest 2026-11-30 19:57 UTC.
3. **Preset switch, rebased onto B2.** It ships at the later of B2 and the engine deploy + 48 hours. If both line up,
   ship it in the same preset deploy as B2 (one preset change for users; the live dabs then match the frozen v4-wclook
   literals). Otherwise ship it as a separate preset deploy after B2.
   - Never ship it before the 48 hours are up. A cached old client drops the unknown `sprite` field and would draw the
     new low-jitter strokes with the old ringed atlas, so peers and replay would differ from the painter.
   - Never ship it without B2. The frozen literals assume `wetBlend: "over"`.
4. **Fallback.** If the engine deploy slips, or the device check fails on the washSoft look, ship `wip/wclook-tune`
   (presets only) instead, in the same preset commit as B2, after its own size 80-120 banding check. Do not ship both:
   each one becomes a permanent stroke format.

Old strokes are unaffected in all cases: v3 ops carry their dab inline and replay byte-identically.
