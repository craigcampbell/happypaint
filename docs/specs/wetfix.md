# Spec: wet Watercolor and Wet Wash that stay colorful and keep what is under them; where Smudge stands

Feature key `wetfix`. Revision 2 (after the adversarial review; what changed is in section 14). Repository
`/home/craig/Projects/happypaint-release-20260929`. `main` is at `35c258f`; no engine file changed since `73d29bc`
or since `0712e80`, where the investigators measured (`git diff --stat 73d29bc main -- src/utils scripts src/App.jsx
src/hooks server/checkpointVersion.js src/components/LiveRoomCanvas.jsx` is empty), and my engine copies equal
`git show main:src/utils/<file>`. Paint mixing part A (`mixModel: "vivid"` in the engine) is live since 2026-11-26
12:13 UTC. Part B (the seven mixing presets switch to `vivid`) is on `wip/brushmix-b` (head `c8b181d`, three commits,
not merged, not touched here) and may deploy no earlier than 2026-11-28 12:13 UTC. That branch adds 3 lines to the
header comment of `src/utils/brushes.js`, so every `brushes.js` line after 57 moves down by 3 once it merges. Find
code by content.

The owner asked on 2026-11-25 that oil, palette knife "and any others where this issue may come up" stop mixing to
gray, and on 2026-11-26: "if you think that this will fix all wet brushes then yes please switch all over."

Evidence tags:

- **[ran]** I ran it for this revision, outside the repo, in
  `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/wetfix/rev/`
  ("the rev dir"; its `README.md` lists every file). Engine copies run in headless Chromium 149.0.7827.55 (software
  raster), bundled with the repo's rolldown and loaded with `page.addScriptTag`. No server, no port. Commands are in
  Appendix A.
- **[ran, v1 of this spec]** I ran it for the pre-review spec in `wetfix/arch/`, and the reviewer reproduced it byte
  for byte. Used only where nothing in this revision changes it.
- **[review]** The reviewer measured it (`wetfix/review/`) and I did not re-run it.
- **[inv]** An investigator measured it (`wetfix/washes/` or `wetfix/smudge/`) and I did not re-run it.
- **[read]** I read the cited lines at `main`.
- **[design]** New behavior this spec introduces.
- **[inferred]** My conclusion, not executed.

---

## 0. Decision needed before anything is built

The owner's "yes" was conditional: "if you think that this will fix all wet brushes". **It does not fix all wet
brushes.** Smudge is not fixed (1.1). So that "yes" does not approve this spec. Nothing in it is built or deployed until
the owner answers question 0 (section 13) with a plain yes. The defaults listed in section 13 are what a build would use
**after** that yes; they are not approvals.

---

## 1. Goal

### 1.1 The short answer to the owner

Switching the presets to `vivid` (deploy B) does **not** fix every wet brush:

- It fixes Paint, Gouache, Oil, Palette Knife and Acrylic (v1's measurements, `docs/specs/brushmix.md` A2 to A4).
- It barely helps wet Watercolor and Wet Wash [ran]. Over 10 stroke layouts of 16 wet strokes in 8 colors, the
  median is 59 % gray pixels for Watercolor and 83 % for Wet Wash (78 % and 92 % before vivid in the first layout).
  Every 10-stroke wet scrub of two or four colors ends black (`#020202`, 100 % gray).
- It does nothing for Smudge, which does not use the mix model at all.

This spec is **part 1**, a fix for wet Watercolor and Wet Wash [ran]:

- Over the same 10 layouts, the median is 6.5 % gray for Watercolor and 1 % for Wet Wash. The worst layout is 16 %
  and 8 % (vivid: 72 % and 96 %). Correction (2026-11-28): a wider re-run found a worst tested layout of 44.7 % gray
  (median 4.1 %); the 16 % / 8 % figures are the worst of these 10 layouts only.
- Every wet scrub stays colored (0 % gray). Scrubbing red and blue back and forth makes plum after about 10 strokes.
- Lines, outlines and fine patterns under the wash stay visible, as they do today.

**Smudge is not fixed.** Its best prototype cuts the gray a lot, but when 8 colors are dragged together it still
leaves 12 % gray, and early in a 4-color scrub 16 % (Appendix B). Goo was measured as not graying (v1 A6).

### 1.2 The bar

"Gray" means a painted pixel (alpha > 128), composited on white, with OKLab chroma C < 0.04. All gates are wet, size 40.

| Gate | Test | Pass |
|---|---|---|
| G1 pairs | stroke B over stroke A along one wave (v1's pair geometry), 6 pairs | <= 5 % gray in the overlap |
| G2 scrubs | 10 strokes back and forth over one band: red/blue, blue/yellow, red/green, rainbow4 | <= 5 % gray after strokes 2, 4 and 10 |
| G3 many colors | 16 strokes cycling 8 palette colors over one region, in **10 layouts** (seed, color order, offset, wave phase), opacity 1 and 0.86 | median of the 10 <= 10 % gray, and no layout above 20 % |
| G4 lines and detail (new) | a 3 px and an 8 px black line under 1 and 4 wet passes; 2 px stripes and a 4 px checker under 3 passes | line OKLab L rises by at most 0.03; stripes and checker keep >= 25 % of their L contrast |
| G5 thin under-paint (new) | a 0.15 / 0.3 alpha film and a 0.3 / 0.5 opacity under-wash, then one wet wash | no cell darker than vivid by more than 0.01 L, and no cell grayer than vivid |
| G6 pen-up | the lab's pop strip; bytes outside the stroke | pop <= 0.024 (the existing gate); 0 bytes changed outside the stroke |

G3 was one layout in v1 of this spec. Over 10 layouts that single number (8 %) was luck: 2 of 10 layouts were above
10 % (finding 3, section 14). The bar now states the median and the worst.

| Part | G1 | G2 | G3 (op 1 / op 0.86) | G4 | G5 | G6 | Verdict |
|---|---|---|---|---|---|---|---|
| Washes, this spec | 0 % in all 12 cells | 0 % in all 24 checks | Watercolor median 6.5 % / 7 %, worst 16 % / 18 %; Wet Wash median 1 % / 2 %, worst 8 % / 10 % | line rise <= +0.011; stripes and checker keep 31 to 57 % | lighter than vivid in all 12 film and all 48 under-wash cells; grayer in none | pop 0.010 to 0.015; 0 bytes outside | **meets the bar** |
| Washes, v1 of this spec ("S") | 0 % | 0 % | 6 % / 7.5 %, worst 16 % / 18 % | **fails**: line rise up to +0.69, stripes keep 3 to 10 % | **fails**: up to 0.06 darker than vivid | passes | superseded |
| Smudge, best candidate | <= 1 % (mixed pixels) | rainbow4 Drag after 2 strokes 16 % (today 16 %); every other set and checkpoint <= 2 % | Drag 12 % (today 54 %, one layout) | not run | not run | not run | **misses G2 and G3, follow-up** |

In 2 of the 10 layouts, wet Watercolor is still 16 % and 18 % gray after 16 strokes (vivid: 58 % to 72 % in those
same layouts). That is the honest edge of this fix. (Correction, 2026-11-28: across a wider set of layouts the worst is 44.7 % gray, median 4.1 %.)

### 1.3 What is wrong today with the washes (measured)

All numbers are wet, 16 strokes of 8 colors, layout 0, unless stated. "km" is what production paints today;
"vivid" is what deploy B will paint.

The gray does not come from the color mix. It comes from how a wet wash stroke is **committed** [inv, the causes; ran,
the before and after]:

1. **Wet strokes still commit with `multiply`.** `getStrokeComposite` (`src/utils/brushes.js:605-612`) picks multiply
   from `dab.blend` and the color's luma. It never reads `settings.wet` [read]. But a wet dab's color already is a
   pigment mix with the paint under it (pickup 0.48 and 0.55). Multiply then applies the under-color a second time.
   So wet ends darker than dry: L 0.27 against 0.34 for Watercolor, 0.15 against 0.21 for Wet Wash [ran].
2. **The granulation pass darkens every stroke with a black paper tile** (`applyGranulation`, `:3576-3600`:
   `source-atop` at `strength * 0.55`, then `destination-out` at `strength * 0.25`) [read]. Under multiply this
   compounds stroke after stroke, and the next wet stroke picks the darkened film up.
3. Smaller factors: `diffuse` (more coverage, so more multiply layers), bleed and drag [inv].
4. Proof that the mix is fine: in strokes 13 to 16 the dab colors vivid deposited were 9 % gray (median C 0.063) for
   Watercolor, while the canvas was 61 % gray [inv].

### 1.4 What ships (part 1)

1. **A new inline-dab field `wetBlend: "over"`** [design]. A stroke whose op has `settings.wet`, a dab with
   `blend: "multiply"` and this field, and a color dark enough to multiply (luma < 0.92):
   - commits **source-over** instead of multiply (the dab color already is the vivid mix with the paint under it);
   - runs granulation as **thinning only** (the black `source-atop` loop is skipped);
   - runs a **lightness floor** just before the commit: per pixel, the wash's color is lowered so it is never lighter
     (canvas luminosity) than the layer under it as seen on white paper, keeping the wash's hue and chroma. Its
     alpha is not touched. This is what keeps lines and detail (4.4).
2. **Dry strokes and near-white colors are untouched.** Dry Watercolor and Wet Wash still glaze with multiply, byte
   for byte; a near-white wet wash is source-over today and stays exactly as it is.
3. **No change to `paintMix.js`, `pigment.js`, `mixMap.js` or `srgbTables.js`.** v1 of this spec added a lightness cap
   to the dab color (`capLightness`); this revision drops it (the per-pixel floor does its job better, 3, W3).
4. **The Watercolor and Wet Wash presets write the field** (deploy B2), after the engine that reads it (deploy A2) has
   been live for at least 48 hours, after vivid's deploy B, and only after the owner's yes (section 0).
5. **Lab gates G1 to G6**, a golden group, and two lab scripts committed to the repo (10.2, 10.5).

Measured effect on the real renderer [ran] (Chromium 149, software raster, size 40, opacity 1, layout 0 unless stated):

| Case | km (production today) | vivid (after deploy B) | **this spec** |
|---|---|---|---|
| Watercolor, 16 strokes of 8 colors | median px C 0.025, 78 % gray, L 0.27 | 0.035, 61 %, L 0.27 | **0.075, 8 %, L 0.62** (`#888b66`) |
| Wet Wash, 16 strokes | 0.011, 92 %, L 0.15 | 0.014, 88 %, L 0.15 | **0.082, 7 %, L 0.57** (`#7c7a4c`) |
| Same, 10 layouts, median / worst (Watercolor; Wet Wash) | not run | 58.5 % / 72 %; 83 % / 96 % | **6.5 % / 16 %; 1 % / 8 %** |
| Same, opacity 0.86 (the app default), 10 layouts | not run | 48.5 % / 66 %; 75.5 % / 90 % | **7 % / 18 %; 2 % / 10 %** |
| Same, 32 strokes (layout 0) | not run | 92 % / 98 % (L 0.14 / 0.10) | **0 % / 0 %** (L 0.60 / 0.55) |
| Wet scrub x10, red/blue (Watercolor) | 100 %, `#020202` | 100 %, `#020202` | **0 %**: `#b7484b` after 2, `#9a3d4d` after 4, plum `#6f4666` after 10 |
| Wet scrub x10, blue/yellow; red/green; rainbow4 (Watercolor) | 100 % each | 100 % each | **0 % each**: green `#4ea13c`, olive `#676e22`, ochre `#97601b` |
| Wet scrub x10, the same four (Wet Wash) | 100 % each | 100 % each | **0 % each**: `#6c2a3d`, `#33a230`, `#615a12`, `#974505` |
| Black 3 px line under one wet pass, line L (before 0.178) | not run | 0.155 to 0.169 | **0.178 to 0.181** (v1 of this spec: 0.417 to 0.684) |
| Same line under 4 wet passes | not run | 0.083 to 0.136 | **0.179 to 0.189** (v1: 0.519 to 0.867) |
| 2 px stripes and 4 px checker under 3 passes, contrast kept | not run | 20 to 45 % | **31 to 57 %** (v1: 3 to 10 %) |
| Yellow wash over a 0.15-alpha navy film, visible L (film 0.904) | not run | 0.684 | **0.715** (v1: 0.627) |
| Light wet wash over dark paint patches, change in L | not run | -0.023 to -0.161 | **-0.023 to +0.012** |
| Pen-up pop (the lab's strip, mean stroke delta) | not run | 0.021 to 0.030 | **0.010 to 0.015** |
| Dry, every case | (reference) | identical bytes | **identical bytes** |
| Pen-up cost, 1100 px stroke over paint, 4x CPU throttle (Watercolor / Wet Wash) | not run | 83 / 88 ms | **90 / 95 ms** (+7 to +8 ms; section 8) |

Pictures [ran]: `rev/out/cmp-line4-vivid-S-W.png` (lines under 4 passes), `rev/out/cmp-tex3-vivid-S-W.png` (stripes,
checker, oil and pencil under 3 passes), `rev/out/cmp-scrub-vivid-S-W.png`, `rev/out/cmp-many-vivid-S-W.png`. In each,
the top block is vivid, the middle is v1 of this spec, the bottom is this spec.

### 1.5 Non-goals and known limits

- **Smudge.** Held as a measured follow-up (1.1, Appendix B).
- **Goo.** Not graying (v1 A6).
- **Dry glazes.** Dry Watercolor and Wet Wash keep multiply; 16 dry strokes of 8 colors still go dark (45 % and 63 %
  gray, L 0.34 and 0.21) [ran]. That is how layered glazes behave (v1, question 6).
- **Low-chroma palettes.** With a palette of browns and navy, wet Watercolor ends 24 % gray and Wet Wash 15 % (vivid:
  94 % and 98 %) [ran]. The same strokes with no mixing at all give 12 % and 8 % [ran, v1 of this spec]. Vivid's chroma
  target follows the inputs' own chroma (v1 D1), so mixes of dull paints stay dull (question 5).
- **A light wash over a thin, dull under-wash stays gray.** Yellow Watercolor at 0.86 over a navy Watercolor stroke
  painted at opacity 0.3 or 0.5 is 100 % gray with vivid and still 100 % gray with this spec (Wet Wash: 100 % to 42 to
  44 %) [ran]. The cause is older than this spec: the mix map hands the mixer the full-strength color of any pixel
  with alpha >= 32 (`mixMap.js`, `MIX_ALPHA_FLOOR`) [read], so a faint navy film mixes like solid navy. Fixing it means
  changing what the mixer is given, which would need its own new op value (Appendix C).
- **Light texture under a wash.** The floor keeps dark detail (lines, stripes, checker), but light highlights under a
  wet wash still take the wash's color: the impasto texture of Oil keeps 46 to 50 % of its contrast after one pass and
  34 to 68 % after three (vivid 79 to 173 %) [ran]. Pencil hatching keeps 41 to 67 % after one pass (vivid 62 to 83 %).
- **The vivid model, its constants and `srgbTables.js`.** Frozen since deploy B; not touched.
- **The mix map, every other brush, any UI, server, env var, store or account data.**

---

## 2. User stories

1. A child in a fun-mode room (always wet) scrubs red and blue back and forth with **Watercolor** and gets plum, not a
   black smear. One blue stroke over red stays mostly red, as before.
2. A child draws an outline with Marker, then fills it with wet **Watercolor**. The outline stays where the wash
   crosses it.
3. A painter washes eight colors over one spot with **Wet Wash** in a wet room and gets an olive, layered wash, not
   black mud.
4. A painter washes light yellow over a dark navy patch while the canvas is wet. The navy takes a greenish tint and
   does not turn lighter or chalky.
5. In a dry room, Watercolor glazes exactly as it does today.
6. A spectator, a late joiner, the timelapse and a server checkpoint show the same pixels as the painter's own screen
   (the same determinism class as today's wet mixing, 4.5).
7. A picture painted before deploy B2 looks exactly the same after it.
8. Someone with a tab open from before deploy A2 sees new wet wash strokes the old, darker way until they reload
   (bounded, 6.2).

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| W1 | Fix the **commit**, not the mix: wet washes commit source-over. | Committing wet strokes source-over alone takes 61 % / 88 % to 17 % / 14 % [inv]. Multiply cannot reach 10 %: keeping multiply with thin granulation gives 34 % / 71 % [inv]. |
| W2 | Granulation **thins only** on those strokes (no black tile). | Under source-over the next wet stroke picks up the black film: 17 % / 14 % gray with it, 9 % / 7 % without [inv]. |
| W3 | A **per-pixel lightness floor** at commit: the wash is never lighter (canvas luminosity) than the layer under it, seen on white paper. | Source-over alone lays one mixed color per 8 px mix-map cell over everything under the dab, so it paints over lines and fine detail (review finding 1): a black 3 px line rises to L 0.42 to 0.68 under one pass. The floor works per pixel and keeps it at 0.178 to 0.181 (vivid 0.155 to 0.169) [ran]. |
| W4 | The floor recolors the **stroke buffer before the commit** (`source-atop`), never after it. | A floor drawn onto the layer after the commit (`darken`) also raised alpha wherever the paint is translucent, which is every watercolor pixel: +0.12 to +0.15 alpha at pen-up, a pop of 0.038 to 0.048 and darker results [ran, engine-F]. Recoloring the buffer leaves alpha exactly as v1 of this spec: alpha change 0, pop 0.010 to 0.015 [ran]. |
| W5 | The floor compares with the layer **as seen on white paper**. | A faint film then counts as the pale color it shows, so it is not darkened: yellow over a 0.15-alpha navy film is L 0.715 (vivid 0.684; a floor on the full-strength film color gave 0.637) [ran]. |
| W6 | **No per-dab cap** (v1's `capLightness`). | With a per-pixel floor the cap changed little (after-commit prototype, many 16: 5 % / 6 % with it, 4 % / 5 % without; the same line L) [ran, engine-R], and on its own it pulled thin films darker than vivid (review finding 4). Dropping it also leaves `paintMix.js`, its digest and the dab path untouched. |
| W7 | A new **inline-dab field** `wetBlend: "over"`, not a new `mixModel` value. | A tab that knows vivid but not the field drops it and draws today's vivid look, byte for byte [ran]. An unknown `mixModel` becomes `""` there, a third look: the legacy lerp plus multiply, 28 % / 76 % gray and every scrub black [ran]. |
| W8 | The field acts **only on a wet stroke that would otherwise multiply** (wet, `blend: "multiply"`, luma < 0.92). | Dry glazing is the brush's look (1.5); a near-white wash is source-over today and keeps its bytes. v1 of this spec also changed near-white wet washes (thin grain and cap); this one does not. |
| W9 | **B2 after deploy B.** | The field with `km` is 35 % / 26 % gray and a red/blue scrub is still 100 % gray [ran]. |
| W10 | Two deploys: A2 (engine) then B2 (presets), at least 48 hours apart, and only after the owner's yes. | The project's rule for any new look (v1 D6, 6.1); section 0. |
| W11 | The floor runs in **tiles of at most 512 x 512**, on two scratch canvases made for the commit (sized to the first tile) and freed right after. | Never a stroke-sized scratch (the iOS canvas-memory rule in `strokeBuffer.js`'s header [read]): at most 2 MB, only during the pen-up. Tiled and untiled give identical bytes, including 1500 px strokes at size 80 with buffer restarts [ran]. Two 512 x 512 canvases kept at module level were measured slower: pen-up +7 ms at 1x and +35 ms at 4x over vivid, against +2 ms and +7 to +8 ms for per-commit canvases [ran, engine-W2 / W3 against W4]. |
| W12 | **Smudge is held** as a follow-up. | Its best candidate misses G2 and G3 (1.2). Its pull constants would freeze forever, and its texture and cost questions are open (Appendix B). |

Rejected alternatives (one sentence each, all [ran] unless tagged):

- **v1 of this spec ("S": source-over, thin grain, per-cell cap)**: meets G1 to G3 but paints over lines and fine
  detail (G4) and darkens thin films (G5).
- **Source-over with no cap and no floor ("B")**: 9 % / 7 % gray, but loses lines like S and lifts dark paint by up
  to +0.198 L.
- **A darken floor after the commit (engine-F)**: keeps lines, but thickens every translucent wash (W4).
- **Fewer boost draws**: with 1 the 4-pass line rises to L 0.27 to 0.47, with 2 to 0.19 to 0.26; 3 and 4 keep it at
  0.18 to 0.19, and 4 is a little less gray (many 16: 8 % / 7 % against 10 % / 8 %).
- **A floor on the visible lightness of the result instead of recoloring the wash**: tried as `Rb3nv`; it needs the
  same alpha-growing `darken` step and was grayer at opacity 0.86 (4 of 10 layouts above 10 %).
- **Self-colored granulation (candidate C)**: 8 % / 8 %, but a retained scratch canvas up to 2048 x 2048 at pen-up [inv].
- **glazeDiv** (keep multiply, divide the deposit by the under-paint): 30 % / 18 % gray and halos at cell edges [inv].
- **A new `mixModel` value**: stale tabs draw a third, worse look (W7).
- **Lower `pickup`**: pickup 0 reproduces the dry glaze (45 % / 63 % gray) [inv].

---

## 4. The model

### 4.1 The only wire change

`op.settings.dab` may carry `wetBlend: "over"` [design]. Nothing else is accepted.

| Value in the op | After `normalizeInlineDab` | Meaning |
|---|---|---|
| `"over"` | `wetBlend: "over"` | when the stroke is wet and would multiply: source-over commit, thin-only granulation, lightness floor |
| absent, or anything else (`"OVER"`, `"source-over"`, `true`, `1`) | no `wetBlend` key | today's behavior |

The key is copied only when present, like `pickup` [read: `brushes.js:559-561`], so no other brush's authoring dab and no
stored op changes shape. Example op after deploy B2 (abridged; the dab is the normalized `NATURAL_DABS.watercolor`):

```json
{"type":"op","op":{"kind":"draw","strokeId":"m3k2-x7q1ab","points":[{"x":1203.25,"y":884.5,"pressure":0.62}],
 "settings":{"brush":"watercolor","color":"#e53935","size":40,"opacity":0.86,"variation":0.08,"seed":1650512231,
  "v":3,"dab":{"spacing":0.13,"shape":"wash","...":"...","blend":"multiply","mixModel":"vivid","mix":0,
  "drag":0.15,"charge":34,"diffuse":0.3,"pool":0.5,"pickup":0.48,"wetBlend":"over"},"wet":true}}}
```

The dab grows by 18 characters (`,"wetBlend":"over"`), once per stroke.

### 4.2 Which strokes, and the commit composite

```js
// brushes.js, just above getStrokeComposite (today :605)
// wetBlend "over" (wetfix, wet Watercolor / Wet Wash): a WET stroke that would commit with multiply
// commits source-over instead (its dab color already is the pigment mix with the paint under it),
// its granulation only thins, and strokeBuffer.commit() runs the lightness floor so no pixel of the
// layer ends lighter than it was. Dry strokes, near-white colors (already source-over) and every
// dab without the field are untouched. FROZEN once B2 ships.
export function isWetOverStroke(settings, dab) {
  if (!settings || !settings.wet || !dab || dab.blend !== "multiply" || dab.wetBlend !== "over") {
    return false;
  }
  const [r, g, b] = parseColorRgb(settings.color);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.92;
}

export function getStrokeComposite(settings, dab = getStrokeDab(settings)) {
  if (!dab || dab.blend !== "multiply") {
    return "source-over";
  }
  if (isWetOverStroke(settings, dab)) {
    return "source-over";
  }
  // ... today's luma test, unchanged
}
```

`getStrokeComposite` is the one place every consumer gets its commit and preview composite from
(`makeStrokeEntryCore`, `:2599`; App's live preview `App.jsx:2460` and `:2604`; `LiveRoomCanvas.jsx:226`) [read].

In `makeStrokeEntryCore` (`:2601`): `buf.floor = isWetOverStroke(settings, dab);` next to `buf.composite`, and
`fx: { ...dab, size, wetOver: isWetOverStroke(settings, dab) }` (`:2610`).

### 4.3 Thin-only granulation, and the floor rect

```js
// runCommitPasses (today :3670): first line
buf.floorRect = null;
// ... (today :3700)
applyGranulation(ctx, PASS_RECT, fx.granulation, fx.wetOver === true);
// ... after the grain pass, last lines: the rect the floor works on (the ink plus what the passes added)
if (buf.floor && passRect(bounds, ink, grow + 2)) {
  buf.floorRect = { x0: PASS_RECT.x0, y0: PASS_RECT.y0, w: PASS_RECT.w, h: PASS_RECT.h };
}

// applyGranulation (today :3576-3600)
function applyGranulation(ctx, rect, strength, thinOnly = false) {
  // ... tile, startX, startY as today ...
  ctx.save();
  if (!thinOnly) {           // the black source-atop loop at strength * 0.55, exactly as today
    // (unchanged loop)
  }
  ctx.globalCompositeOperation = "destination-out";
  ctx.globalAlpha = strength * 0.25;  // the thinning loop, exactly as today
  // (unchanged loop)
  ctx.restore();
}
```

Pass order (`renderer.end` → bleed → wet edge → impasto → granulation → grain) is unchanged (spec P3 in the code).
The floor rect is set only on strokes with `buf.floor`; every other stroke leaves `floorRect` null.

### 4.4 The lightness floor (`src/utils/strokeBuffer.js`)

In `commit()`, before today's single `drawImage`, and only for a floor stroke:

```js
// after const MIN_SIZE (today :30)
// wetfix lightness floor: how many times the wash copy is drawn over itself, so its alpha a
// becomes 1 - (1 - a)^16 with its colors unchanged. FROZEN once wetBlend ops exist.
const FLOOR_BOOST = 4;
// The floor works in tiles of at most FLOOR_TILE x FLOOR_TILE on two scratch canvases made for
// the commit and freed after it (2 MB at most): never a stroke-sized scratch (iOS canvas memory,
// see above).
const FLOOR_TILE = 512;
function floorTiles(buf, bufCtx, x0, y0, tc, rx, ry, rw, rh) {
  const floorD = document.createElement("canvas"); // the wash, made near-opaque, colors kept
  floorD.width = Math.min(rw, FLOOR_TILE);
  floorD.height = Math.min(rh, FLOOR_TILE);
  const floorY = document.createElement("canvas"); // the floored wash color
  floorY.width = floorD.width;
  floorY.height = floorD.height;
  const dc = floorD.getContext("2d");
  const yc = floorY.getContext("2d");
  bufCtx.save();
  bufCtx.setTransform(1, 0, 0, 1, 0, 0);
  bufCtx.globalAlpha = 1;
  bufCtx.filter = "none";
  for (let ty = ry; ty < ry + rh; ty += FLOOR_TILE) {
    for (let tx = rx; tx < rx + rw; tx += FLOOR_TILE) {
      const w = Math.min(FLOOR_TILE, rx + rw - tx);
      const h = Math.min(FLOOR_TILE, ry + rh - ty);
      dc.clearRect(0, 0, w, h);
      dc.drawImage(buf, tx - x0, ty - y0, w, h, 0, 0, w, h);
      for (let i = 0; i < FLOOR_BOOST; i += 1) {
        dc.drawImage(floorD, 0, 0, w, h, 0, 0, w, h); // alpha a -> 1 - (1 - a)^2 each time
      }
      yc.globalCompositeOperation = "source-over";
      yc.fillStyle = "#ffffff";
      yc.fillRect(0, 0, w, h); // paper (opaque: covers the previous tile)
      yc.drawImage(tc, tx, ty, w, h, 0, 0, w, h); // U as seen on white paper
      yc.globalCompositeOperation = "color"; // the wash's hue and chroma at U's luminosity
      yc.drawImage(floorD, 0, 0, w, h, 0, 0, w, h);
      yc.globalCompositeOperation = "darken"; // never lighter than the wash itself either
      yc.drawImage(floorD, 0, 0, w, h, 0, 0, w, h);
      yc.save();
      yc.beginPath();
      yc.rect(0, 0, w, h);
      yc.clip(); // destination-in clears outside the drawn image; an edge tile is smaller
      yc.globalCompositeOperation = "destination-in"; // weight: the boosted wash alpha
      yc.drawImage(floorD, 0, 0, w, h, 0, 0, w, h);
      yc.restore();
      bufCtx.globalCompositeOperation = "source-atop"; // recolor the wash, keep its alpha
      bufCtx.drawImage(floorY, 0, 0, w, h, tx - x0, ty - y0, w, h);
    }
  }
  bufCtx.restore();
  floorD.width = 0; // free both backing stores now (iOS)
  floorY.width = 0;
}

// createStrokeBuffer(), next to composite: "source-over"
floor: false,      // true on a wet-over stroke (makeStrokeEntryCore)
floorRect: null,   // set by the commit passes (prepareStrokeCommit)

// commit(), after the `if (!this.canvas) return;`
const fr = this.floor && composite === "source-over" ? this.floorRect : null;
if (fr && targetCtx.canvas) {
  this.floorRect = null; // once per buffer
  const tc = targetCtx.canvas;
  const rx = Math.max(fr.x0, 0);
  const ry = Math.max(fr.y0, 0);
  const rw = Math.min(fr.x0 + fr.w, tc.width) - rx;
  const rh = Math.min(fr.y0 + fr.h, tc.height) - ry;
  if (rw > 0 && rh > 0) {
    floorTiles(this.canvas, this.ctx, this.x0, this.y0, tc, rx, ry, rw, rh);
  }
}
// ... today's save / globalAlpha / composite / drawImage / restore, unchanged
```

What it does, per pixel of the floor rect (D = the wash's color, a = its alpha, U = the layer pixel on white paper):

- `floorD` is the wash with alpha `1 - (1 - a)^16` and the same color D (drawing an image over itself keeps its color).
- `color` gives D's hue and chroma at U's luminosity; `darken` with D gives, per channel, the smaller of that and D.
  So where D is darker than U the wash keeps D; where D is lighter, it is lowered to U's luminosity with its hue.
- `destination-in` weights that by the boosted alpha, and `source-atop` writes it into the buffer: the buffer's alpha
  is unchanged and a pixel the stroke does not cover stays transparent.
- Over blank paper U is white, so nothing changes except byte rounding (mean 0.004 of 255 on white, measured [ran]).

Measured [ran]: alpha change at pen-up 0 in all 12 pop cells; 0 of 125,565 pixels outside the stroke changed. The
tiled engine (`engine-W4`, this code) and the untiled one (`engine-W`, one rect-sized pair of canvases) give the same
bytes on every sheet and JSON compared (many, many 0.86, many 32, scrub, pairs, lines 1, 4 and 8, texture, films,
under-washes, lighten, self, earth, edge halo, pop, recovery, determinism, outside), and on a 1600 x 1200 canvas with
1100 px and 1500 px strokes at sizes 40 and 80, which crosses tile edges and buffer restarts (`big`, hashes `bc1780b0`
/ `ae2b57d7` both ways).

"Canvas luminosity" is the compositing spec's `Lum` (0.3 R + 0.59 G + 0.11 B on the sRGB bytes), not OKLab L. The
gates measure OKLab L, so the floor is checked where it matters (G4, G5, `lighten`).

### 4.5 Determinism and what is frozen

- **No new JS math.** The floor is canvas compositing only: `clearRect`, `source-over`, `fillRect`, `color`, `darken`,
  `destination-in` (inside a rect clip), `source-atop`. No readback, no per-pixel JS, no libm. `paintMix.js` is untouched, so
  `PAINT_MIX_PROBE_DIGEST` and v1's cross-engine digests are unaffected. There is no new JS digest to pin.
- **Same browser build**: a rerun and 1-point against 7-point batching give 0 differing bytes for both brushes, wet
  [ran]. Tiled equals untiled (4.4).
- **Across browsers** it is in the accepted "canvas compositing" class, like today's multiply (v1 5.5). `color` and
  `darken` are new to the engine (no `src/` file uses them at `main` [read]). Firefox 160 runs the floor and keeps the
  lines: line L after 4 passes 0.179 to 0.189, Chromium 0.179 to 0.189; rerun and batching 0 bytes in Firefox [ran,
  `rev/ff/ff-engine-W4.png`]. The bytes differ slightly between the two browsers (texture contrast kept 0.60 / 0.60 /
  0.80 in Firefox against 0.57 / 0.57 / 0.68 in Chromium for the first three cells), which is the accepted class.
  Safari and phones are untested (10.4). Server checkpoints render in headless Chromium (`server/checkpointRenderer.mjs`
  loads `playwright-core`) [read].
- **The target must have the identity transform.** The floor reads the target at world coordinates. Every commit
  target today is a layer or an off-screen canvas used with the identity transform; the transformed contexts in
  `App.jsx` (`:2212`, `:2282`) are the display, which only previews [read]. A dev assert in `commit()` is not added
  (it would cost a `getTransform()` per commit); the lab and the integration test cover the real call sites.
- **The accepted mix class is unchanged.** The mix still reads the same 1/8 mix-map sample (v1 5.5).
- **Frozen once B2 ships**: the field name and value; which strokes it applies to (`isWetOverStroke`); the three
  effects (source-over, the skipped `source-atop` loop, the floor); the floor's recipe and order (`FLOOR_BOOST` 4, white
  paper, `color` then `darken` then `destination-in` then `source-atop`, before the commit, on the floor rect). The tile
  size does not change bytes and may change. A retune is a new field value (for example `wetBlend: "over2"`), rolled
  out the same two-deploy way.

---

## 5. Integration in the engine

### 5.1 Files

| File | Change |
|---|---|
| `src/utils/brushes.js` | `normalizeInlineDab` copies `wetBlend` (after the `pickup` block, `:559-561`); `isWetOverStroke` and `getStrokeComposite` (`:605`); `buf.floor` and `fx.wetOver` in `makeStrokeEntryCore` (`:2601`, `:2610`); `applyGranulation` (`:3576-3600`) and its call (`:3700`); `buf.floorRect` in `runCommitPasses` (`:3670`, after the grain pass); header comment for `blend` (`:39-41`). Deploy B2 only: the two presets (`blend: "multiply"` at `:335` and `:367`). |
| `src/utils/strokeBuffer.js` | `FLOOR_BOOST`, `FLOOR_TILE`, `floorTiles`, the two buffer fields and the hook in `commit()` (4.4). |
| `scripts/lab/index.html` | new scenario `wetover` (10.2) and its gates. |
| `scripts/brush-lab.mjs` | runs `wetover` in the full lab; wash timing rows with the field (8). |
| `scripts/lab/wetover-timing.mjs` (new) | the 4x pen-up check (8, 10.2), so no step depends on a scratch file. |
| `scripts/lab/wetover-oldclient.mjs` (new) | the old-client check (10.5). |
| `scripts/lab/make-golden-ops.mjs`, `scripts/lab/golden-wetover-dabs.json` (new), `golden-ops.json`, `golden.json` | append group `v4-wetover` with frozen literal dabs, via `--golden-append` (5.3). |
| `test/wet-wash.test.mjs` (new) | 10.1. A new file, so it does not collide with `wip/brushmix-b`'s edits to `test/paint-mix.test.mjs`. |
| `test/checkpoint-worker.test.mjs` | one wet Watercolor op with `wetBlend` through the real worker (no port). |
| `ARCHITECTURE.md`, `ROADMAP.md` | section 12. |

Not touched: `src/utils/paintMix.js`, `pigment.js`, `mixMap.js`, `srgbTables.js`, `opReplay.js`, `src/App.jsx`,
`server.js` (it relays `settings.dab` as sent and inspects only stamp fields, `server.js:1094`, `:6187`, `:6274-6277`
[read]), `server/checkpointVersion.js` (`brushes.js` and `strokeBuffer.js` are already in `CHECKPOINT_RENDERER_FILES`,
so the fingerprint changes by itself [read]), `accountDeletion.js` and the wipe lists, `.env.example`,
`docker-compose.yml`, every public page.

### 5.2 Consumers

Every consumer builds strokes through `makeStrokeEntryCore` (`App.jsx:4807` local, `:4829` symmetry copies, `:8952`
remote; `src/utils/opReplay.js:155` history, spectators, timelapse, film and checkpoints) and commits with
`entry.buf.commit(...)` (`App.jsx:2780`, `:4126`, `:4139`, `:4270`, `:4294`, `:8753`, `:8977`; `opReplay.js:171`,
`:196`, `:317`; `LiveRoomCanvas.jsx:123`, `:534`) [read], always after `prepareStrokeCommit`. So all of them get the
composite, the thin grain and the floor with no edit.

The live preview draws the raw buffer with `entry.composite` (`App.jsx:2456-2460`, `:2600-2610`) [read]; it does not
run the floor. So a wet wash stroke shows a little lighter while it is drawn, and settles at pen-up. Measured on the
lab's pop strip: 0.010 to 0.015 mean stroke delta (vivid 0.021 to 0.030, today's gate 0.024) [ran]. Where the wash
crosses a dark line, the line is covered in the preview and comes back at pen-up [inferred from the code: the preview
has no floor; not measured as a pop number].

### 5.3 Old strokes and the golden fixture

- No stored op carries `wetBlend`, and every path without it is today's code. Measured [ran]: all 21 deterministic
  groups of `scripts/lab/golden-ops.json` give the same SHA-256 through this spec's engine as through `main`
  (`legacy-unseeded` is random by design). On this Linux machine `v2-catalog` and `v3-natural-wet` differ from
  `golden.json` for both engines and `text` is machine-bound, exactly as v1 found (pre-existing).
- No golden group follows a live preset (v1 froze them into `golden-2026-11-dabs.json` and
  `golden-2026-11-vivid-dabs.json`, `make-golden-ops.mjs:47`, `:601-652` [read]), so B2's preset change cannot move a
  hash.
- New group **`v4-wetover`**, appended after whatever `wip/brushmix-b` leaves last, with a frozen literal of the two
  authoring dabs plus `mixModel: "vivid"` and `wetBlend: "over"` (`scripts/lab/golden-wetover-dabs.json`): for each
  wash, wet: (a) 16 strokes cycling the 8 colors, (b) a 10-stroke red/blue scrub, (c) a yellow stroke over a navy patch,
  (d) a 3 px black line under 2 passes, (e) a 0.3-opacity navy under-wash with a yellow wash; and (f) (a) and (b) dry.
  Recorded with `--golden-append` on this Linux machine, like `v3-vivid` (`golden.json` `appends[]`, 2026-11-26) [read].
- **If `v4-wetover` differs on the owner's machine** (review finding 6): it is the same family as `v3-natural-wet`,
  and the floor adds two compositing modes, so a difference between machines is plausible [inferred]. The rule: never
  re-record it there. Run `node scripts/brush-lab.mjs --golden --allow-baseline-drift
  v2-catalog,v3-natural-wet,text,v4-wetover` (the flag that already exists for known machine mismatches,
  `brush-lab.mjs:46-57`, `:134-136` [read]); add `v4-wetover` to that comment's list of known machine mismatches; and
  record the owner's hash in the PR description. The group still guards this Linux machine, where it was recorded. If
  it differs on the owner's machine **and** the lab's `wetover` gates fail there, stop: that is a real difference, not
  drift.

### 5.4 Edge cases

| Case | Behavior |
|---|---|
| Dry stroke with the field | Untouched: multiply, black-grain granulation, no floor. Byte-identical [ran]. |
| Near-white wash color (luma >= 0.92) | Untouched: source-over and black grain, as today (W8). |
| One wet stroke on blank paper | Multiply and source-over give the same color over a transparent pixel; only the grain changes, and the floor changes nothing but rounding. Blue `#1e88e5`: Watercolor L 0.953 → 0.957, Wet Wash 0.936 → 0.942 [ran]. |
| The same color over itself, wet | Still deepens, more slowly: 6 blue strokes end at L 0.771 (vivid 0.652) for Watercolor, 0.718 (0.520) for Wet Wash [ran]. Dry is unchanged (0.672, 0.568). |
| Light wash over dark paint | Tints, does not lighten: L change -0.023 to +0.012 over navy, purple, green, brown, near-black and blue patches [ran]. |
| A dark line or fine pattern under a wet wash | Kept (G4). The line takes the wash's hue at its own lightness. A darker smear about one mix-map cell (8 px) wide forms beside the line where dabs sampled it; vivid shows one too [ran, seen in `cmp-line4-vivid-S-W.png`, not measured]. |
| Thin under-paint | The floor does not darken it (it sees the film on white paper). A light wash over a thin dull wash can still mix gray (1.5). |
| Stamp tips, hostile dabs | `wetBlend` is accepted on any dab, but acts only when `isWetOverStroke` is true (a `blend: "multiply"` dab). Bounded: the floor's cost is fixed per pixel of the stroke's rect. |
| `wetBlend` with `km` | Source-over, thin grain, floor: 35 % / 26 % gray, red/blue scrub 100 % gray [ran]. No preset writes this pair (W9). |
| Fun mode and finger-paint rooms | Wet is forced into the op (`App.jsx:4762`, `server.js:3287`) [read], so after B2 Watercolor and Wet Wash there always wet-mix and never glaze darker (question 2). |
| Coloring sheets | They are an overlay, not layer 0 [review, read: `App.jsx:1101`, `drawSheet`], so the wash neither mixes with nor covers the sheet's lines. Unchanged. |
| Layers above 0 (studio only) | The mix samples layer 0 only (pre-existing). The floor reads the layer the stroke commits to, so a wash cannot lighten that layer's own pixels. Over an empty upper layer nothing changes. |
| Symmetry copies, buffer restarts | Each copy has its own buffer and floor; a restart (`final = false`) floors its chunk before it is committed [ran: `big`, size 80]. |
| Brush chips, cursor tip | `drawSingleDab` is never wet; unchanged. |
| Brush Studio recipes | Cannot use Watercolor or Wet Wash as a base (`RECIPE_BASE_BRUSHES` is marker, pencil, paint, spray, glow, stamp, `src/utils/brushStudio.js:20-27`) [read]; unaffected. |
| Bots, the buddy | Use paint, marker and crayon only (v1 6.3); unaffected. |
| `kid_safe` rooms | No change in which brushes are allowed. |

---

## 6. Rollout

### 6.1 Order and dates

0. **The owner's yes to question 0.** Without it, nothing below happens.
1. **Deploy B** (vivid presets, `wip/brushmix-b`, someone else's branch) on or after 2026-11-28 12:13 UTC.
2. **A2, the engine** (sections 4 and 5 without the two preset lines). Built on a branch off `main` **after
   `wip/brushmix-b` has merged**: both touch `brushes.js`'s header, `scripts/brush-lab.mjs` and `scripts/lab/index.html`.
   A2 changes no existing op, so it may deploy the same day as deploy B or later.
3. **B2, the presets**: `wetBlend: "over"` on `watercolor` and `watercolor-wet`. Merge no earlier than 48 hours after
   A2 is live **and** after deploy B is live. If A2 deploys right after deploy B, the earliest B2 is 2026-11-30 12:13 UTC.

Note (2026-11-28, `wclook`, `docs/specs/wclook.md`): once wclook's preset switch ships (rebased onto B2, ideally in
the same preset deploy), B2's Watercolor and Wet Wash dabs also carry `sprite: "washSoft"`, along with wclook's jitter,
flow, spacing, grain and granulation values. Golden group `v4-wclook` freezes exactly those dabs with `wetBlend: "over"`;
`v4-wetover` stays frozen to the deploy-B dabs.

### 6.2 Stale tabs and old images

| Who renders a B2 wash stroke | What they show |
|---|---|
| A2 or later | the fix |
| A tab or image with deploy A or B but not A2 | today's vivid look, byte-identical [ran]: dark, scrubs black; its own later wet strokes sample those darker pixels, so that screen drifts further |
| A tab or image older than deploy A | the legacy RGB lerp plus multiply (v1 6.1) |
| Server checkpoints | rebuilt after A2: the renderer fingerprint hashes `brushes.js` and `strokeBuffer.js` (`server/checkpointVersion.js`) [read] |

The server, history and every current client stay correct; a reload fixes a stale tab (the shell is `no-cache`, the
service worker fetches navigations network-first, v1 6.1). The 48-hour wait limits this to tabs open for two days or
more.

### 6.3 Rollback rules

- **Before B2**: A2 can be rolled back freely; no op carries the field.
- **After B2, the look**: remove `wetBlend` from the two presets in a deploy. Strokes already saved keep the fix.
  **Never remove the engine path, never change `isWetOverStroke` or the floor.**
- **After B2, the image**: any app image older than A2, and the cold standby on the owner's PC, draw B2 strokes the old
  dark way until rolled forward. No op is lost. Before B2, refresh the cold standby to A2 or later, and from then on
  keep rollback tags from A2 onward (as v1 did for deploy A, question 7).
- Deploy B must not be rolled back once B2 is live: the field with `km` is 35 % / 26 % gray (W9).

---

## 7. Safety and honesty

- **Kid safety**: no new surface, text, contact or network. Which brushes a room allows is unchanged.
- **Privacy**: nothing collected, stored or sent; no new browser or account store; nothing for account deletion.
- **Anonymous-first**: nothing is gated on accounts.
- **No secrets, no real money, no third-party content.** No new license.
- **Abuse and cost**: any op may already carry any dab field; the server does not inspect it. A hostile `wetBlend`
  acts only on a multiply dab, and its cost is a fixed number of compositing draws per pixel of the stroke's rect (one
  more pen-up pass of the same kind the commit already runs). Memory is bounded: two scratch canvases of at most
  512 x 512, made for the commit and freed after it.
- **Honest copy** (section 12): claim only the measured cases. Do not say "every wet brush" until Smudge is fixed. Do
  not say Watercolor "never turns gray" (1.2, 1.5).

---

## 8. Performance

Budgets in force [read]: the lab's pigment budget, 0.3 ms per 100 sampled dabs on a GPU canvas and 0.5 ms on the
software renderer (`scripts/brush-lab.mjs:146-148`); after `wip/brushmix-b`, the vivid scrub walk may exceed km's by at
most `VIVID_SCRUB_MARGIN` 0.3 and never `VIVID_SCRUB_CEILING` 1.0 ms per 100 dabs. The dab path must not allocate,
read back or filter.

**The dab path does not change at all** in this revision (v1's per-dab cap is gone): no line between the
`DAB-PATH-BEGIN` and `DAB-PATH-END` markers is edited, and the guard reports 0 forbidden, 0 warnings on the copies
[ran]. The cost is at pen-up.

Interleaved in one page, rotating order, so all configs see the same machine load. "This spec" is `engine-W4`, the
code of 4.4 [ran]:

| Measure, Watercolor / Wet Wash | vivid (after deploy B) | v1 of this spec | **this spec** |
|---|---|---|---|
| Dab walk, ms per 100 dabs, 1x (7 rounds) | 38.4 / 41.1 | 39.4 / 41.8 (9 rounds) | 37.8 / 41.2 |
| Pen-up commit of an 1100 px stroke over paint, ms, 1x (7 rounds) | 17.8 / 18.7 | 17.5 / 18.5 against vivid 18.3 / 19.6 (9 rounds) | **19.6 / 20.8** |
| Dab walk, 4x CPU throttle (CDP `Emulation.setCPUThrottlingRate` 4, 5 rounds) | 177.1 / 191.5 | 182.5 / 194.0 | 181.8 / 190.8 |
| Pen-up commit, 4x (5 rounds) | 82.9 / 87.5 | 79.2 / 84.0 | **89.8 / 95.3** |
| The rejected tilings, pen-up 1x / 4x (Watercolor) | | | module canvases 25.0 / 117.2; with clips 24.2 / not run |

The load average was 1.6 to 3.3 from processes that were not mine; per-round spreads at 4x were up to 27 ms per 100
dabs for the walk and up to 18 ms for the pen-up. So:

- **The dab walk is unchanged within noise** at 1x and 4x (it runs the same code as vivid).
- **The pen-up costs +1.8 to +2.1 ms at 1x (+10 to +11 %) and +6.9 to +7.8 ms at 4x (+8 to +9 %)** for an 1100 px
  stroke in software raster, once per stroke. Inferred for a low-end Android at 8 to 12x: +14 to +24 ms at pen-up; a
  phone GPU rasterizes these draws much faster than this software path [inferred].
- Memory: two scratch canvases of at most 512 x 512 (2 MB), made at a floored pen-up and freed right after. Bundle:
  under 1 KB [inferred]. After A2 every room's checkpoints are stale until rebuilt, as after any engine deploy.

**Budgets for this feature**: the wash scrub walk with the field passes the same `VIVID_SCRUB_*` gates as vivid (a lab
gate, 10.2). Pen-up with the field: no more than 1.2 x the same stroke without it, at 1x in the lab and at 4x with
`scripts/lab/wetover-timing.mjs` (measured 1.10 to 1.11 at 1x and 1.08 to 1.09 at 4x). v1 of this spec set 1.1 x at
4x; the floor's draws need a little more room.

---

## 9. Env and config

None. No env var, no `.env.example` or `docker-compose.yml` entry, no admin setting, no feature flag. What freezes once
B2 ships is listed in 4.5. `srgbTables.js` and every vivid constant stay frozen (never regenerate the tables).

---

## 10. Test plan

### 10.1 Unit tests: `test/wet-wash.test.mjs` (new; `node --test`, Node 22)

Import the engine with the lab's resolve hook (`register("../scripts/lab/node-esm-hooks.mjs", import.meta.url)`).

1. **Normalization**: `normalizeInlineDab({ ...d, wetBlend: "over" }).wetBlend === "over"`; `"OVER"`, `"source-over"`,
   `true`, `1`, `""` and absent give no `wetBlend` key at all (`!("wetBlend" in out)`).
2. **Authoring dabs before B2**: no preset's `getAuthoringDab(id).dab` has a `wetBlend` key. After B2 (step 6): exactly
   `watercolor` and `watercolor-wet` have `wetBlend: "over"`, and every other preset is deep-equal to before.
3. **`isWetOverStroke` and the composite truth table** for a dark color (`#1e88e5`) and a near-white one (`#fafafa`),
   with and without `wet`, with and without the field, on the Watercolor dab and on Paint's dab (no `blend`): only
   (multiply dab, dark, wet, field) is true and changes the composite, from `"multiply"` to `"source-over"`.
4. **The floor and thin grain** need a canvas, so the lab covers them (10.2).
5. **Guard**: `node scripts/brush-lab.mjs --guard`: 0 forbidden, 0 warnings, and the guarded regions' text is unchanged
   from `main` (the dab path is not edited).

### 10.2 Brush lab: new scenario `wetover` (`scripts/lab/index.html`, run by `scripts/brush-lab.mjs`)

Watercolor and Wet Wash, wet, painted with an explicit override `{ mixModel: "vivid", wetBlend: "over" }` (so it runs
before B2 and after), measured in OKLab on pixels composited on white, as the `vivid` scenario does. Gates (all measured
on the software rasterizer; the measured value in brackets):

- **G1 pairs**: the six v1 pairs, overlap gray <= 5 % [0 %].
- **G2 scrubs**: red/blue, blue/yellow, red/green, rainbow4: gray <= 5 % after strokes 2, 4 and 10 [0 % everywhere];
  mean OKLab L after 10 strokes >= 0.30 [lowest 0.386; today 0.085].
- **G3 many**: 16 strokes cycling `MANY_COLORS` in the 10 layouts of Appendix A3, opacity 1 and 0.86: median <= 10 %,
  no layout above 20 % [median 6.5 % / 7 % and 1 % / 2 %; worst 16 % / 18 % and 8 % / 10 %].
- **G4 lines and detail**: a 3 px `#111111` line on paper and on a light ground under 1 wet pass (yellow and pink) and 4
  passes (yellow and blue), and an 8 px line under 1 pass: line L rises by at most 0.03 [at most +0.011]. 2 px stripes
  and a 4 px checker under 3 passes keep >= 25 % of their L standard deviation [31 to 57 %; vivid 20 to 45 %].
- **G5 thin under-paint**: navy, purple and red films at alpha 0.15 and 0.3 under a wet yellow wash, and six
  under-washes at opacity 0.3 and 0.5 under a wet yellow and a wet pink wash at 0.86: L >= vivid's - 0.01 and gray <= vivid's, cell by cell [W lighter than vivid in
  all 12 film cells, by 0.028 to 0.068, and in all 48 under-wash cells, by 0.017 to 0.062; gray <= vivid in all 48].
- **lighten**: a yellow and a pink wash over six dark or mid patches: L change <= +0.04 [largest +0.012].
- **G6 pop**: the existing `penUpPop` gate (<= 0.024) still passes [0.0097 to 0.0123 for Watercolor].
- **G6 outside**: a striped, partly translucent ground; bytes of every pixel the final buffer does not cover are
  unchanged [0 of 125,565].
- **dry identity**: the many case dry, with and without the field: identical hash.
- **no field**: the wet many and scrub cases without the field equal the plain vivid hash (the path every stored op
  takes) [identical].
- **carry recovery**: the existing strip, with the field: ends closer to the brush color than to blue [140 / 113 from
  yellow, 250 / 256 from blue].
- **determinism**: rerun and 1-point against 7-point batching, 0 differing bytes [0].
- **timing**: the vivid scrub walk rows for `watercolor` and `watercolor-wet` also run with the field and pass the same
  `VIVID_SCRUB_*` gates; the pen-up row with the field is <= 1.2 x the row without it.

Run once with `--gpu` on the owner's machine before A2 deploys. G3's worst layouts have 2 to 4 points of margin.

`scripts/lab/wetover-timing.mjs` (new, committed): one headless page, the current engine, the wash pen-up of the lab's
1100 px stroke with and without the field, interleaved in rotating order, `Emulation.setCPUThrottlingRate` 4, 5
rounds, medians; exits non-zero above 1.2 x. It is a port of `rev/timing-rev.mjs` (Appendix A), so no step depends on a
scratch file.

### 10.3 Golden

`node scripts/brush-lab.mjs --golden-append` records `v4-wetover` (5.3). `--golden` shows every pre-existing group with
the same status as the step-0 baseline. Run `--golden` on the owner's machine before A2 deploys, with the drift rule of
5.3.

### 10.4 Determinism across engines

- Chromium: 10.2 determinism. Firefox: measured once here (4.5).
- By hand once, before B2: the UI check (10.7, items 1 to 3) in Safari on an iPad and in Chrome on an Android phone.
  Lines must stay and scrubs must not go black. There is no JS digest to compare any more (4.5).

### 10.5 Old-client behavior

`scripts/lab/wetover-oldclient.mjs <git ref>` (new, committed): extracts `src/utils` at the given ref (the deploy-B
commit) into a temporary directory under `os.tmpdir()`, bundles it, replays the `v4-wetover` ops through it, replays
the same ops with `wetBlend` stripped through the current engine, and compares the two hashes. They must be equal.
Run before A2 deploys. Measured on the copies [ran]: `main` with the field equals `main` without it, and this spec's
engine without the field equals `main` (many and scrub, both washes).

### 10.6 Integration

After B2, extend `test/brushmix-parity.integration.mjs` (added by `wip/brushmix-b`; free port probe, throwaway
`DATA_DIR`, `PB_URL` unset): wet room, page 1 draws a 3 px line with Marker and paints a 6-stroke red/blue Watercolor
scrub across it; the display hash on page 1, page 2 live and page 2 after reload are equal; the op page 2 receives
carries `settings.dab.wetBlend === "over"`. Never use ports 8787, 8090 or 8931.

### 10.7 UI check (Preview MCP, 375 px phone viewport)

Signed out, a private room:

1. Wet canvas on. Watercolor red, then blue, back and forth ten times over one band. Screenshot: plum, not black.
2. Same with Wet Wash and blue/yellow: green.
3. Draw a black outline with Marker, then a wet yellow Watercolor wash across it: the outline stays after pen-up.
4. A dark navy patch with Gouache, then a wet yellow Watercolor wash across it: the navy turns greenish and does not
   get lighter.
5. Wet canvas off: two overlapping Watercolor strokes still glaze darker where they cross (multiply).
6. Fun mode: Paint and Watercolor in a scrub; no black.
7. The Watercolor and Wet Wash chips in the brush grid look as before.

### 10.8 Always

`npm run lint` (zero warnings), `npm run build`, `node --check server.js`, `node --test test/*.test.mjs` (Node 22, never
a bare `node --test`).

---

## 11. Work breakdown

Starts only after the owner's yes (section 0). Every step ends with lint, build and the unit tests, plus its own
checks. Until step 6 the app behaves exactly as at `main` plus deploy B.

0. **Baseline.** After `wip/brushmix-b` has merged, branch `wip/wetfix` off `main`. Run
   `node scripts/lab/make-golden-ops.mjs --check` and `node scripts/brush-lab.mjs --golden --port <free port in 9550-9559
   or OS-assigned>`; save each group's status. Expect `v2-catalog` and `v3-natural-wet` to differ and `text` to be
   machine-bound on this Linux machine. Files: none.
1. **The engine hooks.** Files: `src/utils/brushes.js` (`normalizeInlineDab`, `isWetOverStroke`,
   `getStrokeComposite`, `buf.floor`, `fx.wetOver`, `applyGranulation` and its call, `buf.floorRect`, the header
   comment), `src/utils/strokeBuffer.js` (4.4). Tests: 10.1 items 1, 3 and 5; `--golden` equals the step-0 baseline;
   `node --test test/checkpoint-worker.test.mjs` with one wet Watercolor op carrying the field. Check: a studio stroke
   still carries no `wetBlend`; `git diff main -- src/utils/paintMix.js` is empty.
2. **Lab gates.** Files: `scripts/lab/index.html` (scenario `wetover`), `scripts/brush-lab.mjs` (run it; timing rows),
   `scripts/lab/wetover-timing.mjs`. Tests: the full lab run passes, including every pre-existing gate. Checks: in a
   scratch copy, (a) put the black granulation back and see G3 fail; (b) remove the floor and see G4 fail; (c) floor
   after the commit with `darken` instead of before it and see G6 pop fail.
3. **Golden group.** Files: `scripts/lab/golden-wetover-dabs.json`, `scripts/lab/make-golden-ops.mjs`,
   `scripts/lab/golden-ops.json`, `scripts/lab/golden.json` (`--golden-append`), `scripts/lab/wetover-oldclient.mjs`.
   Tests: `--check`; `--golden`; the old-client check (10.5). Check: every pre-existing entry of `golden.json`
   byte-unchanged. Then the owner's `--gpu` and `--golden` runs (5.3 drift rule) and `wetover-timing.mjs`.
4. **Deploy A2.** The owner deploys steps 1 to 3. Nothing visible changes. Wait at least 48 hours; refresh the cold
   standby and the rollback tags to A2 or later (6.3). Confirm deploy B is live.
5. **Phones.** The UI check items 1 to 3 on an iPad (Safari) and an Android phone (Chrome), against a test room on A2
   with the field forced in a scratch build of the presets (never on production data).
6. **The presets (B2 content).** Files: `src/utils/brushes.js` (`wetBlend: "over",` after `blend: "multiply",` in
   `watercolor` and `watercolor-wet`, with a one-line comment). Tests: 10.1 item 2; the full lab (now also on the
   authoring dabs); `make-golden-ops.mjs --check` (unchanged); `--golden` (unchanged); 10.6; the UI check (10.7).
   Check: a fresh wet Watercolor stroke carries `"wetBlend":"over"`.
7. **Docs, then deploy B2.** `ARCHITECTURE.md`, `ROADMAP.md` (section 12).

Step 1 must land before step 2. Step 6 must not merge before A2 has been live for the agreed wait and deploy B is live. (2026-11-29: with no users yet, the owner waived the wait; B2 shipped with the wclook presets about 36 h after A2.)

### Files this feature owns (new)

```
scripts/lab/golden-wetover-dabs.json
scripts/lab/wetover-timing.mjs
scripts/lab/wetover-oldclient.mjs
test/wet-wash.test.mjs
```

### Existing files this feature touches (merge planning)

| File | Hunks | Collision risk |
|---|---|---|
| `src/utils/brushes.js` | as listed in 5.1 | `wip/brushmix-b` edits the header comment and the seven preset lines; build on top of it (step 0). |
| `src/utils/strokeBuffer.js` | constants, `floorTiles`, two fields, the `commit()` hook | None open. |
| `scripts/brush-lab.mjs`, `scripts/lab/index.html` | new scenario, timing rows, the drift comment | `wip/brushmix-b` edits both; build on top of it. |
| `scripts/lab/make-golden-ops.mjs`, `golden-ops.json`, `golden.json` | one appended group | Any other engine change in flight appends after `v4-wetover` or rebases. |
| `test/checkpoint-worker.test.mjs` | one op | Low. |
| `ARCHITECTURE.md`, `ROADMAP.md` | one bullet; one line | Low. |

---

## 12. Copy facts (for the docs pass; US spelling)

### 12.1 Facts that must be true wherever this is mentioned

1. With the wet canvas on (always on in fun mode and finger-paint rooms), Watercolor and Wet Wash mix like the other
   paints. Scrubbing red and blue back and forth makes plum; blue and yellow make green. One stroke over another mixes
   only a little (one blue stroke over red stays mostly red).
2. Washing many colors over one spot gives an olive or brown wash instead of black. Measured over 10 stroke layouts:
   a median of 1 to 7 % gray pixels after 16 strokes of 8 colors, the worst layout 16 to 18 %, against a median of 49
   to 83 % before. Scrubs of two or four colors: 0 % gray, against 100 % (black) before.
3. A wet wash keeps the lines and dark detail under it, and does not make paint lighter. It can tint light texture
   under it more than before.
4. Dry, they still layer as see-through glazes, and many dry layers still go dark.
5. Smudge is not changed by this. Do not say "every brush" or "all wet brushes stop going gray".
6. Mixes of dull colors (browns, navy) stay dull, and a light wash over a thin dull wash can still look gray. Do not
   promise that every mix stays "bright".
7. Drawings made before the change look exactly as they did.
8. Do not call it "physically accurate", "realistic" or "real watercolor".

### 12.2 Exact text per file

- `ARCHITECTURE.md`, at the end of the pigment bullet (`:194-198` at `main`; `wip/brushmix-b` may have rewritten it, so
  add to whatever is there): "A watercolor dab with `wetBlend: "over"` (the Watercolor and Wet Wash presets since <B2
  date>) commits **source-over** when the stroke is wet and would multiply, because its color already is the pigment
  mix with the paint under it. Its granulation then only thins, and `strokeBuffer.commit()` first runs a lightness
  floor: per pixel, the wash is never lighter than the layer under it (seen on white paper), so lines and dark detail
  stay. Dry, it still glazes with multiply. Frozen, like `vivid`."
- `src/utils/brushes.js` header (`:39-41`), after the `blend` line: "`wetBlend: "over"`: when the stroke is wet and would
  multiply, commit source-over, thin-only granulation, and the lightness floor at commit (wet Watercolor and Wet Wash;
  `isWetOverStroke`)."
- `ROADMAP.md` (`:60-62`): replace "Design under way: a follow-up so wet Watercolor, Wet Wash and Smudge stop turning
  gray too" with "Wet Watercolor and Wet Wash stop turning gray and keep what is under them (wetfix, deploys A2 and
  B2). Smudge still averages colors; a measured prototype is ready as a follow-up."

### 12.3 Optional announcement line (only if the owner wants one)

"Watercolor and Wet Wash mix better on a wet canvas: scrub red and blue together for plum, blue and yellow for green,
and piling up colors no longer turns them black. Your outlines stay put."

---

## 13. Open questions for the owner

Question 0 has no default. The others give the default a build would use **after** a yes to question 0.

0. **Ship the wash fix without Smudge?** Your yes said "if you think that this will fix all wet brushes". It does not:
   Smudge still turns colors gray (Appendix B). What the wash fix does and costs:
   - wet Watercolor and Wet Wash stop going gray and black (median 1 to 7 % gray, worst layout 16 to 18 %; scrubs 0 %);
   - lines, outlines and fine patterns under a wet wash stay, as they do today;
   - a wet wash is lighter and more colorful than today where colors pile up, and tints light texture under it more;
   - lifting the pen costs about 2 ms more on a fast computer, and an estimated 14 to 24 ms more on a slow phone, once
     per stroke;
   - it is frozen once it ships (a later change needs a new version of the field).

   Answer: yes (ship the washes, Smudge later), or no (ship nothing now), or wait for Smudge too.
1. **May a wet wash ever lighten paint?** Default: **no** (the floor). Frozen once B2 ships.
2. **Fun mode and finger-paint rooms** force wet, so Watercolor and Wet Wash there wet-mix and never glaze darker.
   Default: **accept.**
3. **Same color over itself, wet**, deepens more slowly (6 strokes: L 0.77 against 0.65 for Watercolor). Default:
   **accept.**
4. **The black grain is gone on wet wash strokes** (thinning stays). Default: **accept** (candidate C keeps a darker
   grain but needs a large scratch canvas at pen-up).
5. **Dull palettes and thin dull washes stay gray** (24 % / 15 % with browns and navy; 100 % for yellow over a pale navy
   wash, as today). Default: **accept** (fixing the thin-wash case needs its own new op value, Appendix C).
6. **Timing.** Default: **A2 after `wip/brushmix-b` merges, on or after deploy B; B2 at least 48 hours after A2 and
   after deploy B**, earliest 2026-11-30 12:13 UTC, and never before your yes to question 0.
7. **Rollback images.** Default: **before B2, refresh the cold standby to A2 or later; keep rollback tags from A2
   onward.**
8. **Phones.** Default: **check lines and scrubs by hand on an iPad and an Android phone before B2** (10.4, step 5).
9. **Smudge.** Default: **hold** (Appendix B). Its best prototype takes the orange/blue drag scrub from 100 % gray to 0 %
   (green) and the 8-color drag case from 54 % to 12 %, but misses the bar (12 % > 10 %; 16 % after 2 strokes of a
   4-color scrub), turns 4-color scrubs browner and darker, flattens detail finer than 8 px, and was never timed on a
   phone. If you would rather have it now, it can ship as its own A3 and B3 deploys, frozen forever.

---

## 14. Review changes

The review is `wetfix/review.md`. Each finding, and what changed.

| # | Finding | Valid? | What changed |
|---|---|---|---|
| 1 | HIGH: wet washes become opaque; they paint over lines, fine detail and texture | Yes. Re-measured [ran]: a 3 px line rose to L 0.417 to 0.684 under one pass and 0.519 to 0.867 under four; stripes and checker kept 3 to 10 % after three passes. | **Redesigned.** A per-pixel lightness floor recolors the wash before the commit (W3, W4, 4.4); the per-cell cap is gone (W6). Lines stay at L 0.178 to 0.189 after 1 to 4 passes; stripes and checker keep 31 to 57 % (vivid 20 to 45 %). New gate G4. The remaining trade-off (light texture is tinted more, 1.5) goes to the owner in question 0. User story 2, 5.4 and 12.1 #3 now say what was measured. The note about painted upper layers (5.4) now says the floor reads that layer's own pixels. |
| 2 | HIGH (process): the owner's yes was conditional and the condition fails | Yes. | New section 0 and question 0 with no default; the defaults are labeled as "after a yes"; 6.1 and 11 start with the yes. |
| 3 | MEDIUM: G3 came from one layout | Yes. Re-measured [ran], 10 layouts: v1 of this spec 0 to 16 % (2 of 10 above 10 %), this spec 0 to 16 % (op 1) and 0 to 18 % (op 0.86), Wet Wash 0 to 10 %. | G3 restated as median and worst over 10 layouts at both opacities; the lab gate uses all 10; the copy quotes the median and the worst. |
| 4 | MEDIUM: the cap uses the full-strength under color, so thin paint got darker than today; thin dull washes stay gray | Yes. Reproduced [ran]: yellow over a 0.15 navy film 0.627 against vivid 0.684. | The cap is removed; the floor compares with the layer on white paper (W5). Every film cell is now lighter than vivid (0.715 against 0.684 in that case). The thin-dull-wash grays remain (100 % in the worst cell, as vivid) and are reported in 1.5 and question 5, with their cause (the mix map's full-strength sample, Appendix C). New gate G5. |
| 5 | MEDIUM: the copy over-claims | Yes. | 12.1 rewritten: "scrubbing red and blue back and forth makes plum" and "one blue stroke over red stays mostly red" [ran: pair overlap hue 18 to 22, scrub `#b7484b` after 2, plum `#6f4666` after 10]; the "does not make it lighter" claim is now true for lines (G4) and stated with its limit (light texture); gray numbers are medians and worst over 10 layouts. |
| 6 | LOW: no plan if `v4-wetover` differs on the owner's machine | Yes. | 5.3: never re-record; use the existing `--allow-baseline-drift`, list it as a known machine mismatch, record the owner's hash; stop if the `wetover` gates fail there too. |
| 7 | LOW: build steps point at scratch scripts | Yes. | The 4x timing check and the old-client check become committed scripts (`scripts/lab/wetover-timing.mjs`, `scripts/lab/wetover-oldclient.mjs`), with their algorithms restated in 10.2 and 10.5. The cap digest script is no longer needed. |
| 8 | LOW: Smudge's G2 used other color sets | Yes. Measured [ran] on the gate's sets: red/blue, blue/yellow, red/green 0 % gray today and with the candidate, both modes, at 2, 4 and 10; rainbow4 Drag 16 % after 2 both. | Appendix B.3 adds those rows and states that today's Blend misses G2 on orange/blue (7 % after 10). The verdict (held) is unchanged. |
| 9 | NIT: factual slips | Yes, all five checked. | `wip/brushmix-b` adds 3 header lines, head `c8b181d`, 3 commits [read]. The example op shows Watercolor's spacing 0.13 [read]. The Brush Studio row now says recipes cannot use Watercolor [read]. The cap's 0.0062 bound and the 18.7° hue rounding no longer apply: the cap is removed. |

What the review confirmed and this revision keeps: the inline-dab field and its stale-tab behavior, source-over plus
thin grain, dry and old ops byte-identical, the golden replay, the Smudge numbers and the decision to hold it.

---

## Appendix A. What was measured (washes)

All [ran] in the rev dir unless tagged. Node 22.17 (`export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH`),
`TMPDIR=/tmp/claude-1000/wetfix-tmp`, headless Chromium 149.0.7827.55, software raster. Engine copies, all from
`engine-main/` (verbatim `main`):

- `engine-S/` v1 of this spec (`make-engine-s.mjs`, equal to `arch/washes/engine-S` by `cmp`).
- `engine-R/` prototype with knobs (floor after the commit, cap on or off, boost, passes): configs `R`, `Rn`, `Rb*`.
- `engine-F/` the floor after the commit, clean (rejected, W4).
- `engine-G/` the floor before the commit, with a boost knob (`Gb1`, `Gb2`, `G` = 3, `Gb4`).
- `engine-W/` this spec's floor on one rect-sized pair of canvases (untiled).
- `engine-W4/` **this spec, the code of 4.4** (`make-engine-w4.mjs`): tiles of at most 512, canvases per commit. It
  equals `W` byte for byte on every sheet and JSON compared (4.4); the tables below are from `W` runs.
- `engine-W2/` and `engine-W3/` the same tiles on two module-level 512 x 512 canvases (W3 also clips): same bytes,
  but slower (section 8); rejected.

Configs: `km` = `main` with the authoring dabs; `vivid` = `main` with `{ mixModel: "vivid" }`; `S`, `W`, `W2`, `W3`, `W4` = their
engine with `{ mixModel: "vivid", wetBlend: "over" }`; `stale` = `main` with that dab; `Wabs` = `engine-W` with
`{ mixModel: "vivid" }`; `Wkm` = `engine-W` with `{ mixModel: "km", wetBlend: "over" }`; `Wkmabs` = `engine-W` with the
authoring dabs; `unk` = `main` with `{ mixModel: "vivid2" }`. Strokes go through `makeStrokeEntryCore`, one point per
`addPoints`, `prepareStrokeCommit`, `buf.commit` and a mix-map `markDirty`, as `App.jsx` does. Size 40.

**A1. Many strokes, layout 0** (16 strokes cycling `#e53935 #fbd400 #1e88e5 #2ecc71 #8e44ad #e67e22 #e84393 #0e9c7c`,
centre region), gray share at 1, 2, 4, 8, 12, 16 strokes, then L and median px C at 16:

| Config | Watercolor wet | Wet Wash wet |
|---|---|---|
| km | 0, 0, 23, 45, 52, 78 %; L 0.27, C 0.025 | 0, 0, 22, 48, 78, 92 %; L 0.15, C 0.011 |
| vivid | 0, 0, 14, 21, 32, 61 %; L 0.27, C 0.035 | 0, 0, 9, 23, 63, 88 %; L 0.15, C 0.014 |
| S | 0, 0, 9, 11, 5, 8 %; L 0.62, C 0.074 | 0, 0, 6, 3, 3, 7 %; L 0.58, C 0.083 |
| **W** | 0, 0, 9, 10, 6, 8 %; L 0.62, C 0.075 | 0, 0, 6, 4, 3, 7 %; L 0.57, C 0.082 |
| Wkm | 0, 0, 24, 37, 26, 35 % | 0, 0, 20, 20, 18, 26 % |
| unk | 28 % at 16 | 76 % at 16 |

Dry: one PNG hash for km, vivid, S and W. `stale` and `Wabs` equal vivid; `Wkmabs` equals km (PNG bytes).
Opacity 0.86, 16 strokes: vivid 48 % / 83 %, S 9 % / 7 %, W 9 % / 6 %. 32 strokes (8, 16, 24, 32): vivid 21, 61, 84, 92 %
and 23, 88, 93, 98 %; W 10, 8, 10, 0 % (L 0.60) and 4, 7, 0, 0 % (L 0.55).

Earth palette (`#8b5a2b #3a2a1a #27406b #e0a96d #a9744f #e53935 #0e9c7c #f9a825`; `#3a2a1a` itself has C 0.036), 16
strokes wet: vivid 94 % / 98 %, S 26 % / 12 %, W 24 % / 15 %; dry 53 % / 75 % for all.

**A2. Scrub, wet** (10 strokes back and forth over one band), gray after strokes 2, 4, 10 and the final mean color:

| Brush, set | km | vivid | W |
|---|---|---|---|
| Watercolor red/blue | 0, 2, 100 % `#020202` | 0, 0, 100 % | 0, 0, 0 %: `#b7484b`, `#9a3d4d`, `#6f4666` |
| Watercolor blue/yellow | 0, 52, 100 % | 0, 51, 100 % | 0, 0, 0 %: `#40aa7f`, `#40a657`, `#4ea13c` |
| Watercolor red/green | 0, 0, 100 % | 0, 0, 100 % | 0, 0, 0 %: `#bd4f36`, `#a1570b`, `#676e22` |
| Watercolor rainbow4 | 0, 0, 100 % | 0, 0, 100 % | 0, 0, 0 %: `#ef6748`, `#b35b32`, `#97601b` |
| Wet Wash red/blue | 0, 94, 100 % | 0, 0, 100 % | 0, 0, 0 %: `#b43436`, `#942d32`, `#6c2a3d` |
| Wet Wash blue/yellow | 0, 100, 100 % | 0, 100, 100 % | 0, 0, 0 %: `#1fa372`, `#24a550`, `#33a230` |
| Wet Wash red/green | 0, 44, 100 % | 0, 0, 100 % | 0, 0, 0 %: `#bc3b2b`, `#9d3f11`, `#615a12` |
| Wet Wash rainbow4 | 0, 0, 100 % | 0, 0, 100 % | 0, 0, 0 %: `#ee523a`, `#b6452c`, `#974505` |

OKLab L of the final W colors: 0.452, 0.635, 0.516, 0.538, 0.386, 0.627, 0.462, 0.487 (S: 0.423 to 0.695); of
`#020202`: 0.085. `Wkm` red/blue ends 100 % gray (`#5c6c72`); `unk` ends `#020202` in all 8 cells.

**A3. Ten layouts** (`manyVar`, the reviewer's scenario: seed base, color rotation, offset shift, wave phase; layout 0
= A1): `{6221056,0,0,0} {1234567,0,0,0} {6221056,3,0,0} {6221056,5,0,0} {6221056,0,4,0} {6221056,0,0,1.7}
{777777,2,1,0.6} {99991,6,7,2.9} {424242,1,3,4.1} {31337,7,5,5.3}`. Gray at 16 strokes, sorted:

| Config, opacity | Watercolor | Wet Wash |
|---|---|---|
| vivid, 1 | 37 47 52 58 58 59 61 64 70 72 (median 58.5) | 78 79 79 80 82 84 84 88 89 96 (83) |
| S, 1 | 0 0 1 4 6 6 7 8 15 16 (6) | 0 0 0 0 1 2 2 7 7 8 (1.5) |
| **W, 1** | 0 0 1 4 6 7 7 8 16 16 (6.5) | 0 0 0 0 1 1 2 7 7 8 (1) |
| vivid, 0.86 | 18 33 43 43 48 49 51 53 63 66 (48.5) | 69 70 71 73 74 77 78 83 84 90 (75.5) |
| S, 0.86 | 0 0 1 4 7 8 9 9 14 18 (7.5) | 0 0 0 0 1 2 2 6 7 11 (1.5) |
| **W, 0.86** | 0 0 1 4 7 7 8 9 16 18 (7) | 0 0 0 0 2 2 3 5 6 10 (2) |

Worst at any checkpoint 8, 12, 16, 20, 24: W 24 % (Watercolor), 19 % (Wet Wash); vivid 94 % and 100 %. W L at 16:
median 0.649 and 0.605.

**A4. Lines** (`lineArt`: a 3 px line drawn with `fillRect` on layer 0, on paper or a light ground, one wet stroke
across it; line pixels' mean OKLab L, before 0.178 for `#111111` and 0.289 for `#1b2a49`):

- One pass, 24 cells (2 brushes x yellow and pink x 3 grounds x 2 lines): W change -0.008 to +0.011; vivid -0.087 to
  -0.009; S up to +0.506.
- Yellow over `#111111`: W 0.178 to 0.181; vivid 0.155 to 0.169; S 0.417 to 0.684.
- Four passes (yellow and blue, paper and `#fde9a8`): W 0.179 to 0.189; vivid 0.083 to 0.136; S 0.519 to 0.867.
- 8 px line, one pass: W 0.178 to 0.180; vivid 0.148 to 0.167; S 0.354 to 0.619.
- Boost count (4-pass line L): 1 → 0.27 to 0.47; 2 → 0.19 to 0.26; 3 → 0.18 to 0.19; 4 → 0.18 to 0.19.

**A5. Detail** (`texture`: OKLab L standard deviation in the region after / before; 16 cells = 2 brushes x yellow and
pink x stripes, checker, 3 Oil strokes, pencil hatching):

| | 1 pass: min, max, mean | 3 passes: min, max, mean | stripes and checker, 3 passes |
|---|---|---|---|
| vivid | 0.62, 1.36, 0.82 | 0.20, 1.73, 0.63 | 0.20 to 0.45 |
| S | 0.28, 0.67, 0.46 | 0.03, 0.41, 0.18 | 0.03 to 0.10 |
| **W** | 0.41, 0.81, 0.62 | 0.14, 0.68, 0.42 | 0.31 to 0.57 |

W's lowest cells are pencil hatching under pink Wet Wash (0.14 after 3 passes; S 0.20, vivid 0.23) and Oil (0.34 to
0.68 after 3; vivid 1.24 to 1.73).

**A6. Thin under-paint.** `faintFilm` (a `fillRect` at alpha 0.15 or 0.3, then one wet yellow wash; visible L after):
W 0.576 to 0.777, always lighter than vivid (0.508 to 0.749) by 0.028 to 0.068; S 0.466 to 0.759 (down to 0.058 darker than vivid). `lowOp` (an under-wash of the
same brush at opacity 0.3 or 0.5, then a wet wash at 0.86; 6 under colors; yellow and pink): cells above 10 % gray:
yellow vivid 4, S 4, W 4 (W 100, 100, 44, 42 %; vivid 100 % each); pink vivid 6, S 5, W 5 (W 100, 87, 41, 88, 47 %;
vivid 100, 100, 86, 99, 98 %). Mean L yellow 0.697 (vivid), 0.708 (S), 0.737 (W).

**A7. Lighten, pop, outside, recovery, determinism.** `lighten` (a yellow or pink wet stroke across flat patches
`#1b2a49 #3d1f5c #1e4d2b #4a2c17 #111111 #1e88e5`), change in the patch's L: vivid -0.161 to -0.023; S -0.020 to
+0.025; W -0.023 to +0.012 (yellow over `#111111`: `#121208`). Pop (mean stroke delta, preview = the raw buffer as
`App.jsx` draws it): vivid 0.0211 to 0.0298, S 0.0106 to 0.0154, W 0.0097 to 0.0154 (Watercolor at most 0.0123),
engine-F 0.038 to 0.048. `popdiag` (what changes at pen-up): W alpha change 0; engine-F +0.117 to +0.151 alpha on every
changed pixel (all of them translucent). `outside`: 0 of 125,565 pixels outside the stroke changed (S, W). Carry
recovery: W 140 / 250 and 113 / 256 (vivid 138 / 241, 111 / 243). Rerun and batch 1 against 7: 0 differing bytes.

**A8. Golden replay** (`golden.mjs engine-main`, `golden.mjs engine-W`, `golden.mjs engine-W4`; the repo's
`golden-ops.json` through `replayFrameOnto`): 22 groups; 21 have identical hashes in all three engines;
`legacy-unseeded` differs run to run by design.
Against `golden.json`: `v2-catalog`, `v3-natural-wet` differ for both (pre-existing on Linux), `text` machine-bound, the
other 18 match.

**A9. Guard and other engines.** `guard.mjs` on `engine-W4/brushes.js`, `paintMix.js`, `strokeBuffer.js`: 0 forbidden,
0 warnings; `strokeBuffer.js` has no guarded region. The three `DAB-PATH` regions of `brushes.js` (890 lines) are
identical to `main`'s, and `paintMix.js`, `pigment.js`, `mixMap.js`, `srgbTables.js`, `opReplay.js` equal `main` (`cmp`). Firefox 160 (headless screenshot of a
page with the W4 bundle, `rev/ff/ff-engine-W4.png`): line L after 4 passes 0.18, 0.179, 0.187, 0.187, 0.181, 0.18, 0.189,
0.189; rerun and batch 0 bytes; the sheets are pixel-identical to the W bundle's screenshot (below the text header).

**A10. Cost** (section 8): `timing-rev.mjs 7 vivid,W,W4 1` (pen-up vivid 17.8 / 18.7, W 19.6 / 21.1, W4 19.6 / 20.8
ms) and `timing-rev.mjs 5 vivid,S,W4 4` (`rev/out/timing-W4-x4.log`). Earlier runs: `9 vivid,S,W 1` (vivid 18.3 /
19.6, S 17.5 / 18.5, W 19.5 / 21.0), `5 vivid,S,W 4` (vivid 80.1 / 86.7, S 81.7 / 85.1, W 91.7 / 96.1),
`9 vivid,S,W2 1` and `5 vivid,S,W2 4` (W2 25.0 / 26.1 and 117.2 / 121.6, `rev/out/timing-W2.log`), `7 vivid,W,W3 1`
(W3 24.2 / 25.7), `5 vivid,S,Rb3n 4` (the after-commit floor, 94.7 / 100.5).

**A11. Factor isolation** [inv] (`wetfix/washes/out/iso-a-table.txt`, `isob-table.txt`, `isoc-table.txt`), many wet,
Watercolor / Wet Wash gray: vivid 61 / 88 %; source-over only 17 / 14 %; no granulation (multiply) 37 / 75 %; no diffuse
36 / 60 %; no bleed 47 / 84 %; no drag 53 / 78 %; exact full-resolution sampler 60 / 88 %; deposit the carry only 61 /
83 %; pickup 0 45 / 63 % (= dry); multiply with thin granulation 34 / 71 %; glazeDiv 30 / 18 %.

### Commands (from the rev dir)

```bash
export PATH=/home/craig/.nvm/versions/node/v22.17.0/bin:$PATH TMPDIR=/tmp/claude-1000/wetfix-tmp
node make-engine-s.mjs; node make-engine-r.mjs; node make-engine-f.mjs; node make-engine-g.mjs
node make-engine-w.mjs; node make-engine-w2.mjs; node make-engine-w3.mjs; node make-engine-w4.mjs
node rrun.mjs vivid,S,W manyWet,manyWet86,manyDry,many32,scrubWet,pairsWet,lighten,self,line1,line4,line8,tex1,tex3,film,lowOpY,lowOpP,pop,popdiag,determinism,recovery,outside,earth,manyVar,manyVar86
node rrun.mjs km,stale,Wabs,Wkm,Wkmabs,unk manyWet,scrubWet
node rrun.mjs R,Rn,R2,Rb1,Rb2,Rb3,Rb3n,Rb3nv,F,G,Gb1,Gb2,Gb4 manyWet,scrubWet,line1,line4,outside   # the rejected variants
node rrun.mjs W,W4 big; node rrun.mjs W4 manyWet,scrubWet,line1,line4,line8,tex3,pop,outside,film,lowOpY,lowOpP,lighten,determinism,recovery,pairsWet,many32,manyWet86,self,earth,edgeHalo,popdiag
for s in manyWet scrubWet line4 tex3; do cmp out/W-$s.png out/W4-$s.png; done; cmp out/W-pop.json out/W4-pop.json   # (and the other JSON)
python3 summ.py vivid,S,W; python3 mv.py vivid,S,W; python3 tab.py vivid,S,W scrubWet,line4
node timing-rev.mjs 7 vivid,W,W4 1; node timing-rev.mjs 5 vivid,S,W4 4
node golden.mjs engine-main; node golden.mjs engine-W4
node guard.mjs engine-W4/brushes.js engine-W4/paintMix.js engine-W4/strokeBuffer.js
node ff/build.mjs && firefox --headless --no-remote --profile /tmp/claude-1000/wetfix-tmp/ffprof-rev --window-size 1300,1700 --screenshot $PWD/ff/ff-engine-W4.png file://$PWD/ff/engine-W4.html
cd smudge && node run.mjs engine-T out/T-scrubgate scrub "{\"sets\":$(cat sets-gate.json),\"mixes\":[\"\",\"vivid\"]}"
```

---

## Appendix B. Smudge: the measured follow-up

### B.1 Why it grays

Smudge does no color math; every mix is an 8-bit sRGB canvas composite [inv, read: `makeSmudgeV3Renderer`,
`brushes.js:2857`]. Drag builds the finger's load as an sRGB running average (`destination-out` fade at
`SMUDGE_PICKUP_LIGHT..HARD`, 0.07 to 0.02, then `destination-over`) and lays it down with `drawImage`; Blend is a box
pyramid of half-size `drawImage` calls. The 50/50 sRGB mix of orange and blue is `#828384`, gray; the vivid mix is
`#528743`. Smudge ignores the mix sampler: `makeStrokeEntryCore` receives `getMix` but does not pass it to
`makeSmudgeRenderer` (`:2557`) [read].

### B.2 The candidate ("hybrid", shipped value would be `smudgeMix: "vivid"`)

A JS model of what the finger carries, fed by the 1/8 mix map, in sRGB (what the canvas holds) and in pigment (the K-M
latent plus vivid's OKLab statistics). Each dab pulls the canvas toward the pigment color with a `source-atop` fill
(pad), a tinted soft-mask stamp (Drag deposit) or a one-pixel-per-cell image scaled up (Blend, per 8-px cell). Pull
strength = `kMax * min(1, (gap - 0.01) / 0.05)` for an OKLab gap above 0.01, with `kMax` 0.6 (pad), 0.4 (deposit), 0.5
(Blend cell). Libm-free (`+ - * /`, `Math.sqrt`, `Math.imul` for cache hashes). Prototype:
`wetfix/smudge/engine-new/smudgeMix.js` and `brushes.js` [inv]; the spec-shaped copy `arch/smudge/engine-T/`
(`make-engine-t.mjs`: one accepted value, constants not exported, the unused per-cell Drag path removed, the cell canvas
a module singleton, the cell grid 25 x 25 so a 160 px Blend dab keeps its pull). `engine-T` reproduces the prototype's
"hybrid" numbers exactly at size 40 [ran, v1 of this spec; review reproduced the PNGs byte for byte].

### B.3 Measured (`engine-T`, size 40, strength 0.5)

"Mixed px" = pixels more than 0.06 OKLab from both paints. [ran, v1 of this spec] unless tagged.

| Case | Today | Candidate |
|---|---|---|
| orange into blue, Drag, mixed px | C 0.069, 28 % gray, `#997f68` | 0.102, 1 %, `#937d3d` |
| orange into blue, Blend | 0.083, 23 % | 0.095, 0 % |
| red into blue, Drag / Blend | 0.120 / 0.133, 0 % | 0.138 / 0.136, 0 % |
| blue into yellow, Drag / Blend | 0.088 `#6ca193` / 0.115 | 0.108 `#2d9a89` / 0.149 `#67a96c` |
| orange/blue scrub, Drag, after 2, 4, 10 | 77 %, 92 %, 100 % gray (C 0.014) | 0 %, 0 %, 0 % (C 0.114, green `#367337`) |
| orange/blue scrub, Blend, after 10 | C 0.169, **7 %** (misses G2 today) | 0.112, 0 % |
| **G2's own sets** [ran, this revision, `rev/smudge/out/T-scrubgate.json`]: red/blue, blue/yellow, red/green, Drag and Blend, after 2, 4, 10 | 0 % in all 18 checks (red/blue Drag ends `#754777`, C 0.094) | 0 % in all 18 checks (red/blue Drag `#5b2d56`; blue/yellow Drag `#4da52e`, C 0.176 against 0.097) |
| rainbow4 scrub, Drag, after 2, 4, 10 | 16 %, 1 %, 0 % (C 0.097, `#a05853`, L 0.544) | **16 %**, 2 %, 0 % (C 0.082, `#7d492d`, L 0.460) |
| rainbow4 scrub, Blend, after 2, 4, 10 | 0 %, 0 %, 0 % | 0 %, 0 %, 0 % |
| 8 stripes, 16 strokes, Drag, after 4, 8, 16 | 26 %, 34 %, 54 % (C 0.038) | 9 %, 10 %, **12 %** (C 0.063) |
| 8 stripes, 16 strokes, Blend | 0 % (C 0.174) | 0 % (0.170) |

So on G2's own sets Smudge today misses only rainbow4 Drag after 2 strokes (16 %); the candidate does not fix that, and
fixes orange/blue (a set outside G2). Also [ran, v1]: rerun and batch 1 against 7, 0 differing bytes in all 12 cells; the
lab's carry strip hashes the same as today; the golden replay through `engine-T` equals `main` in every deterministic
group; the color-math digest `ec9b330d` in Node 20, 22, 26, SpiderMonkey and JavaScriptCore. [inv]: the same digest in
Chromium 149 and Firefox 160; `opReplay` against the live path 0 bytes in 24 of 24 cases; texture (OKLab L correlation
with today) 0.22 to 0.50 for Drag over 6 to 12 px stripes.

Cost [ran, v1], Chromium, ms per dab, median: 1x (9 runs) 900 x 600 Drag 0.755 → 0.803, Blend 0.439 → 0.449; 4000 x
2500 Drag 0.705 → 0.725, Blend 0.428 → 0.449. 4x throttle (5 runs, noisy): 900 x 600 Drag 3.72 → 4.77 (min 3.60 →
4.33), Blend 2.15 → 2.23; 4000 x 2500 Drag 3.78 → 3.76, Blend 2.22 → 1.97. [inv] JS color work 2 to 5 µs per dab in
Node; inferred 15 to 65 µs on a low-end phone.

### B.4 Why it is held, and what would unblock it

- It misses G3 (Drag 12 % > 10 %, one layout) and G2 (rainbow4 Drag after 2 strokes 16 %, unchanged from today).
- The per-cell Drag variant reaches 9 % but costs +35 to 40 % per dab and up to 65 µs of desktop JS over busy paint
  [inv]; too heavy for phones.
- The pull constants freeze forever once shipped, and the owner has not chosen between the strong setting (12 % gray,
  detail flattens) and the milder one (32 % gray, more detail) [inv].
- 4-color scrubs get browner and darker (C 0.097 → 0.082, L 0.544 → 0.460).
- Never timed on a phone or a GPU canvas, and never run against G4 (lines) or over 10 layouts.

To ship it later: a new `smudgeMix` settings field (App sets it next to `smudgeMode`, `App.jsx:4743`), engine deploy A3
then App deploy B3 at least 48 hours apart, `smudgeMix.js` added to `CHECKPOINT_RENDERER_FILES` (the import-closure test
in `test/checkpoint-version.test.mjs:38-53` would catch it), the color cache (512 x 77 doubles, about 315 KB) allocated
on first use rather than at module load, lab gates G1 to G4 for Smudge plus "one-color field and carry strip unchanged",
and a phone timing run.

---

## Appendix C. Seen in passing (older than this feature; not fixed here)

1. `scripts/lab/golden.json`'s `v2-catalog` and `v3-natural-wet` still do not reproduce on this Linux machine at `main`
   (v1 Appendix B.1).
2. The mix map hands the mixer the full-strength (un-premultiplied) color of any pixel with alpha >= 32
   (`mixMap.js`, `MIX_ALPHA_FLOOR`, `getImageData` of the 1/8 canvas) [read]. So a faint film mixes like solid paint:
   a light wash over a pale navy wash mixes as if the navy were solid, and goes gray (1.5). Changing what the mixer is
   given would change every existing wet stroke over translucent paint, so it would need its own new op value.
3. The Smudge prototype skipped the Blend pull for dabs of about 153 px and wider (its 24 x 24 cell grid; fixed in
   `engine-T`). Relevant only to the follow-up.
4. The Smudge prototype allocates its color cache (about 315 KB) at module load, for every client, even one that never
   smudges. Relevant only to the follow-up.
5. Smudge Blend darkens and saturates a one-color field today: orange (230, 126, 34) becomes about (227, 113, 13) after 4
   strokes [inv]. Fixing it would need its own new op value.
6. `scripts/brush-lab.mjs` still hard-codes a Windows scratch path as the default `--out` (v1 Appendix B.2).
