# Spec: paint mixing that stays colourful (oil, palette knife and the other wet brushes)

Feature key `brushmix`. Repository `/home/craig/Projects/happypaint-release-20260929`. Production runs `06b3cfe`;
`main` and the checkout (branch `bots-buddy-connect`) are now at `2e30136`, two commits later that touch only docs, a
footer stylesheet and a verify script. Every engine file (`brushes.js`, `brushSprites.js`, `strokeBuffer.js`,
`mixMap.js`, `pigment.js`, `opReplay.js`, `layers.js`, `symmetry.js`, `shapes.js`, `safeImage.js`) is
byte-identical between the two (review: `cmp`). `src/App.jsx` is 14,405 lines, `src/utils/brushes.js` 3,586,
`src/utils/pigment.js` 487, `src/utils/mixMap.js` 190. Every `path:line` below was checked at that code; a few
have drifted by a line or two, so find code by content. An independent review changed this spec in place; its
findings are in the "Review log" at the end, and the original is kept as
`scratch dir/review/brushmix.before-review.md`.

The owner asked: "Some brushes (namely Oil and others) blend multiple colors and it turns essentially to grey. I'd
like a revisit on the colors in the brush engine for oil paints, palette knife and any others where this issue may
come up."

Evidence tags:

- **[read]** I read the cited lines at HEAD.
- **[ran]** I executed it outside the repo, in
  `/tmp/claude-1000/-home-craig-Projects-happypaint-release-20260929/e4e7232e-d5e0-496d-a699-fe562b939ce8/scratchpad/design-scratch/brushmix/`
  (called "the scratch dir" below). The renderer measurements drive verbatim copies of the engine files through
  headless Chromium 149 (Playwright, no server, no port). Results are in Appendix A. Nothing in the repo or in
  production was changed.
- **[design]** New behaviour this spec introduces.
- **[inferred]** My conclusion from code or documentation, not executed.

---

## 1. Goal

### 1.1 What is wrong today (measured)

The engine already mixes pigment: brushes whose inline dab says `mixModel: "km"` run a Kubelka-Munk (K-M) mix
(`src/utils/pigment.js`, a port of spectral.js, MIT) between the colour the bristles carry and the paint under the
dab [read: `src/utils/brushes.js:52-62`, `:1623-1668`]. Seven shipped presets use it: paint `:288`, gouache `:300`,
watercolor `:335`, Wet Wash `:367`, oil `:402`, palette knife `:425`, acrylic `:449` [read]. The grey has four
measured causes [ran, Appendix A]:

1. **The K-M model itself greys complementary pairs.** At a 50/50 share: red + blue gives `#595658` (3 % of the
   inputs' mean OKLab chroma, essentially grey), red + green `#6f6a56` (16 %), pink + teal `#536488` (37 %).
   Blue + yellow is fine (`#54b73e`, green, 106 %). The palette's red `#e53935` and blue `#1e88e5` reflect in
   nearly disjoint wavelength bands, so a physically "correct" K-M mix absorbs almost everything.
2. **Oil and acrylic bristle ribbons are tinted in sRGB toward white or black.** `LOADED_TINT_GAIN = 3.5`
   [read: `brushes.js:1264`, applied at `:1465`] widens each bristle's ±8 % tint to ±28 %, and the tint is
   `shiftLightness` / `tintRgbString` [read: `:905-923`, `:947-953`], which adds white or black. A tinted ribbon
   keeps on average 88.6 % of the base colour's chroma [ran]. When a later stroke picks the paint up again, the
   lighter and darker ribbons average into a greyer colour, and the loss compounds stroke after stroke.
3. **The oil relief passes darken and clip.** `applyImpasto` stamps `brightness(1.6)` and `brightness(0.45)`
   copies [read: `:3400-3418`], `applyWetEdge` a `brightness(0.55)` copy [read: `:3381-3396`]. Over 16 strokes
   they cost oil about 10 % of its chroma [ran].
4. **Canvas compositing averages in sRGB.** Every dab and every stroke commit blends partial alpha with
   `source-over`, which is an sRGB lerp. This alone limits 16 strokes of pure, unmixed oil to a median pixel
   chroma of 0.120 [ran, `km-nomix`]. It is inherent to Canvas 2D and is not changed here.

The owner's case reproduced [ran]: ten oil strokes back and forth, alternating red and blue, leave **100 % grey
pixels after 2 strokes** (median pixel chroma 0.017). Red/green: 100 % grey after 2 strokes. Four rainbow colours:
98 % grey after 4 strokes. The same happens with knife, acrylic, paint and gouache (Appendix A, table A3).

### 1.2 What ships

1. **A new mix model, `mixModel: "vivid"`** [design], in a new module `src/utils/paintMix.js`. K-M still decides
   the hue and lightness of a mix. When K-M leaves a mix less colourful than the paints that went into it, the
   chroma is lifted back in OKLab to a target set by those paints (section 5.2). Blue + yellow stays the same
   green, byte for byte. Red + blue becomes plum `#7e3972` instead of grey, red + green a mustard-brown `#866400`,
   pink + teal violet `#6b5795`.
2. **Chroma-keeping bristle tints** for the `loaded` sprite shape (oil, acrylic) when the stroke is `vivid`
   [design]: the ±28 % lightness streaks move OKLab lightness and keep chroma (96.7 % kept instead of 88.6 %).
3. **The seven mixing presets switch to `vivid` for new strokes**: paint, gouache, watercolor, Wet Wash, oil,
   palette knife, acrylic. `NATURAL_DABS` values ride in every op [read: `brushes.js:252-257`], so every stroke
   already on a server keeps `mixModel: "km"` and replays byte for byte (proved by the golden fixture, 5.6).
4. **Deterministic, libm-free colour math** [design]: the new path uses only `+ - * /`, `Math.sqrt`, comparisons
   and literal tables. It does not call `Math.pow`, `Math.cbrt`, `Math.hypot` or trig, so every JS engine and
   version computes the same bits from the same samples. Review measured this [ran]: identical digests in V8 11.3,
   12.4 and 14.6 (Node 20, 22, 26), Chromium 149, SpiderMonkey 115 (gjs), Firefox 160 and JavaScriptCore
   (WebKitGTK 2.52.6) (5.5). The tables are written once and then frozen. They are never regenerated (D3, 9).
5. **Lab gates** that fail when a mixing brush turns red + blue grey again, and a golden group that pins the
   vivid pixels.

Measured effect on the real renderer [ran]:

| Case | Before (shipped `km`) | After (`vivid`) |
|---|---|---|
| Oil, red/blue scrubbed 2x | median px chroma 0.017, 100 % grey px | 0.115, 0 % grey, plum `#752540` |
| Oil, red/green scrubbed 2x | 0.028, 100 % grey | 0.102, 0 % grey, brown `#79410c` |
| Oil, 4 rainbow colours scrubbed 4x | 0.011, 98 % grey | 0.074, 0 % grey |
| Oil dry, 16 strokes of 8 colours | 0.062, 12 % grey | 0.092, 2 % grey |
| Acrylic dry, 16 strokes | 0.081, 8 % grey | 0.112, 1 % grey |
| Knife dry, red over blue | 0.012, 99 % grey | 0.095, 0 % grey, purple |
| Paint dry, blue/yellow scrubbed 10x | 0.198 green | 0.198 green, identical bytes |

### 1.3 Non-goals (v1)

- **Smudge.** Smudge moves pixels with `drawImage` compositing [read: `brushes.js:2738-2800`], so its Blend mode
  averages in sRGB (blue + yellow 50/50 is `#8dae73`, 52 % chroma; orange + blue is grey, 1 %) [ran]. Pigment
  mixing per pixel would cost about 1 µs per pixel, 1.6 ms for one 40 px dab. Follow-up (section 13, question 9).
- **Goo.** Goo mixes its pigment blob by sRGB lerp [read: `brushes.js:3190-3202`], but measured mixing zones show
  no greying (zone chroma 0.13 to 0.19 before, about the same with a vivid prototype) because the displacement,
  not the blob, dominates what you see [ran, table A6]. Unchanged.
- **Watercolour glazes.** Dry watercolour and Wet Wash mix by the `multiply` composite (`mix: 0`, they never
  sample when dry) [read: `brushes.js:333-336`, `:604-614`]. Sixteen multiplied layers of eight colours go
  near-black (L 0.34 and 0.21) [ran]. That is how transparent glazes behave; unchanged (question 6). Their *wet*
  pickup does become `vivid`.
- **The wet-mix map**, its 1/8 scale, its sampling and its checkpoint state (`src/utils/mixMap.js`). Unchanged.
- **Canvas compositing** (cause 4 above).
- Any UI, toggle, setting, server logic, WebSocket message, REST route, env var, browser store or account data.

---

## 2. User stories

1. A child in a fun-mode room paints red, then blue, with **Paint**, and sees purple, not grey.
2. An older painter blends **Oil** back and forth across four colours and the patch stays colourful (a warm
   brown-orange), not a grey-green smear.
3. A painter drags yellow into blue with the **Palette Knife** and gets the same green as today.
4. A spectator, a late joiner, the timelapse and a server checkpoint all show the same pixels for those strokes
   as the painter's own screen (the same determinism class as today's mixing, section 5.5).
5. A mural painted before the change looks exactly the same after it.
6. Someone with a tab open from before the deploy sees new mixing strokes unmixed until they reload (bounded,
   section 6.1).

---

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Keep spectral K-M for hue and lightness; add a chroma floor in OKLab ("vivid"). | K-M gets the pigment hues right (blue + yellow green, orange + blue green, white tints). Its only failure is losing chroma on complementary pairs, which a floor fixes without touching the cases it already gets right: 72.6 % of random mixes come out byte-identical to K-M [ran]. |
| D2 | A new value `mixModel: "vivid"`; `"km"` is frozen. | History is a stored op list and must replay byte for byte [read: `ARCHITECTURE.md:166-172`]. A new value is the engine's pattern for a new look ("a new look is a new shape id", `ARCHITECTURE.md:179-180`). |
| D3 | Hot path free of libm. The sRGB tables are literals **written once** by a script and then frozen data: the script's `--verify` checks the committed file against a tolerance and the test pins its digest, but nothing ever regenerates it and compares bytes. | `Math.pow` differs between V8 versions in the last bit: 32 of the 256 sRGB-to-linear entries differ between V8 12.4 (Node 22) and V8 14.x (Chromium 149, Node 26) [ran]. Literal doubles round-trip exactly in every engine. Review [ran]: a byte-for-byte `--check` against a fresh `Math.pow` generation **fails under Node 26** (32 + 21 entries differ by 1 ulp). Node 24, the Docker image's version, was not available to test. Regenerating the file to "fix" that would repaint every vivid stroke ever saved. |
| D4 | Bristle tints keep chroma, gated on `vivid` + shape `loaded`. | Measured second cause of oil greying (about 20 % of chroma over 16 strokes). One switch (`vivid`) means one thing: the colourful pipeline. The frozen legacy `bristle` branch keeps `tintRgbString`. |
| D5 | Relief passes, watercolour multiply, mix map, smudge and goo unchanged. | Each is either the brush's look (questions 5 and 6) or measured as not the problem (goo). |
| D6 | No UI, no toggle, no env var; ship in two deploys. | The owner asked for the colours to be fixed, not for a setting. Deploy A teaches every client to render `vivid`; deploy B, at least 48 hours later, switches the presets (6.1). |
| D7 | `server/botDoodles.js` `BOT_DABS.paint` becomes `vivid` too (data only). | `test/bot-doodles.test.mjs:109-113` pins it to `getAuthoringDab("paint")` [read]. Doodle bots paint in free cells of the occupancy grid, so their strokes almost never sample paint; Messy Bots and the buddy use only marker and crayon (6.3). |

Rejected alternatives (one sentence each):

- **Mixbox**: CC BY-NC, so not allowed in a commercial product; not used, and nothing here is derived from it.
- **Interpolating in OKLCh**: blue + yellow comes out teal-green, red + green comes out yellow (additive-looking),
  and complementary pairs flip hue by 180° with a one-step change of input.
- **Interpolating in linear RGB or OKLab**: still greys complementary pairs (orange + blue sRGB lerp is `#828384`).
- **Refitting the spectral basis** so reds carry some blue reflectance: weeks of validation, every hue moves, and
  no guarantee red + green stops greying.
- **Three-band RGB K-M**: cheaper, but red + blue goes near-black.
- **A blanket saturation boost (HSL/HSV)**: moves hues, oversaturates mixes K-M already gets right, and does
  nothing for a mix whose chroma is zero.
- **Changing `mix` / `pickup` / `drag` / `KM_RELOAD`**: changes how much colour is picked up, not what the mix
  looks like; red + blue still greys.

---

## 4. Data and wire formats

### 4.1 The only wire change

`op.settings.dab.mixModel` gains a third value [design]:

| Value | Meaning | Who writes it |
|---|---|---|
| `"km"` | Stage 3 Kubelka-Munk (frozen) | every stroke made before deploy B; hostile or old ops |
| `"vivid"` | K-M hue and lightness + kept chroma + chroma-keeping bristle tints | the seven presets after deploy B |
| `""` (or anything else) | no pigment mix (legacy RGB lerp when `wet`) | everything else |

Example op after deploy B (abridged; the dab is the normalized `NATURAL_DABS.oil` with one changed value):

```json
{"type":"op","op":{"kind":"draw","strokeId":"m3k2-x7q1ab","points":[{"x":1203.25,"y":884.5,"pressure":0.62}],
 "settings":{"brush":"oil","color":"#e53935","size":40,"opacity":0.86,"variation":0.08,"seed":1650512231,
  "v":3,"dab":{"spacing":0.065,"minSize":0.28,"flow":0.9,"shape":"loaded","...":"...","mixModel":"vivid",
  "mix":0.34,"drag":0.18,"tilt":0.6,"splay":0.5,"pickup":0.35},"wet":true}}}
```

The op grows by 3 characters (`"vivid"` against `"km"`). Normalization: `normalizeInlineDab` at
`brushes.js:540` today reads `mixModel: dab.mixModel === "km" ? "km" : ""` [read]; it becomes
`dab.mixModel === "km" ? "km" : dab.mixModel === "vivid" ? "vivid" : ""` [design].

### 4.2 Server

No change in `server.js`. The op path stores and relays `settings.dab` as sent; it only inspects
`dab.stampDataUrl` [read: `server.js:5586-5590`] and a stamp shape in `kid_safe` rooms [read: `:5533`].
`server/botCanvas.js` reads dab fields only for reach [read: `server/botCanvas.js:285-286`], which `mixModel` does
not affect. `server/checkpointVersion.js` must list the two new files (5.7).

### 4.3 Persistence and storage

- Room history: unchanged format; new ops carry `"vivid"`.
- Checkpoints: keyed by the renderer fingerprint, which hashes the renderer source files
  [read: `server/checkpointVersion.js:7-32`]; adding the files makes every old checkpoint stale automatically.
- No new browser store, no account store, nothing for `accountDeletion.js` or the wipe lists (which wip/bugs moves
  to `src/utils/wipeLists.js`; no interaction).

---

## 5. Design

### 5.1 Files

| File | Change |
|---|---|
| `src/utils/paintMix.js` | **new**: the vivid model (5.2), deterministic `cbrtD`, OKLab conversions, `linearToByte`, `bytesToLatent` and `byteToOklab` (both clamp the channel index), `tintKeepChroma`, `makePairMixer` (tests and lab only). |
| `src/utils/srgbTables.js` | **new, generated once, then frozen**: `SRGB_TO_LINEAR` (256 literals), `LINEAR_MIDPOINTS` (255 literals). Never regenerate it after deploy A (9). |
| `scripts/gen-srgb-tables.mjs` | **new**: writes `srgbTables.js` once. It refuses to overwrite an existing file unless given `--force-new-tables`, which is allowed only before deploy A. `--verify` exits 1 unless the committed file parses to 256 and 255 strictly increasing entries, each within 1e-15 relative of this engine's `Math.pow` formula, with `linearToByte(SRGB_TO_LINEAR[i]) === i`. It never compares bytes with a fresh generation, because that differs between V8 versions [ran]. |
| `src/utils/pigment.js` | two new exports, `latentToLinear` and `linearToLatent`; existing exports byte-unchanged. |
| `src/utils/brushes.js` | `normalizeInlineDab` accepts `vivid`; renderer `vivid` branch; tint gate; 7 preset values (deploy B). |
| `server/checkpointVersion.js` | add the two new files. |
| `server/botDoodles.js` | `BOT_DABS.paint.mixModel = 'vivid'` (deploy B). |
| `scripts/lab/make-golden-ops.mjs`, `scripts/lab/golden-2026-11-dabs.json` (new), `scripts/lab/golden-ops.json`, `scripts/lab/golden.json` | freeze the "current" groups, append `v3-vivid`. |
| `scripts/brush-lab.mjs`, `scripts/lab/index.html` | guard covers `paintMix.js`; `kmParams` knows `vivid`; new gates; append-only golden record. |
| tests | `test/paint-mix.test.mjs` (new), `test/pigment.test.mjs`, `test/checkpoint-version.test.mjs` (import-closure check), `test/checkpoint-worker.test.mjs` (a vivid op through the real worker), `test/brushmix-parity.integration.mjs` (new). |
| docs | `ARCHITECTURE.md`, `ASSET_CREDITS.md` (section 12). |

Server code imports only from `server/`, `src/data` and `src/utils`: `paintMix.js` imports only `./srgbTables` and
`./pigment` and touches no DOM, so it loads in Node (tests) and in the checkpoint page.

### 5.2 The vivid model

Inputs to one vivid mix: the K-M result in **linear light** (not companded), and two running statistics of the
paints that went into it, both in OKLab:

- `cbar`, the share-weighted mean chroma of the inputs;
- `(va, vb)`, the share-weighted mean OKLab `a, b` vector of the inputs.

Coherence `coh = |(va, vb)| / cbar` (clamped to 1) is 1 when every input has the same hue and 0 when the hues
cancel exactly. For two inputs of equal chroma it is `cos(Δh / 2)`, and it generalises to the many colours a
long stroke carries. The target chroma is

```
ct = cbar * KEEP * (FLOOR + (1 - FLOOR) * coh)        KEEP = 0.92, FLOOR = 0.5
```

Same-hue mixes keep about 92 % of their chroma; colours whose hues cancel keep 46 % (a rich brown, never grey).

Then, with `(L, am, bm)` the K-M result in OKLab and `cm = |(am, bm)|`:

1. If `cm >= ct`, or `cbar <= 1e-5`, or `L` is outside `(0, 1)`: **output the K-M bytes unchanged** (clamp and
   compand the K-M linear result). This is the 72.6 % of random mixes K-M already handles, and it makes the vivid
   path exactly K-M there (blue + yellow is `#54b73e` in both).
2. Otherwise lift. Direction: K-M's own hue weighted by how much chroma K-M kept, `r = cm / ct`, plus the inputs'
   mean hue for the rest: `d = r * (am, bm)/cm + (1 - r) * (va, vb)/|v|`. New `(a, b) = ct * d/|d|`, `L` kept.
   When K-M collapsed to grey (red + blue, `r` = 0.04) the inputs' mean hue (purple) decides; when K-M kept a
   usable hue (purple + yellow gives ochre with `r` near 1) K-M decides, so purple + yellow stays ochre and does
   not swing pink.
3. Gamut: convert to linear sRGB; if a channel is outside `[-2e-4, 1 + 2e-4]`, keep `L` and the hue and bisect
   the chroma scale `k` (10 steps). If `k * ct <= cm` (the lifted hue fits the gamut worse than K-M's own),
   output the K-M bytes: **a vivid mix is never less colourful than the K-M mix** (0 of 20,000 random pairs
   [ran]).
4. Linear to byte: binary search in `LINEAR_MIDPOINTS` (the linear value at byte `k + 0.5`). No `Math.pow`.

The 2e-4 slack exists because the published OKLab matrices are given to 10 digits: an in-gamut colour comes back
a few 1e-7 outside `[0, 1]`, and a strict test then bisected primaries such as `#00ff00` to `#08ff06` [ran].
2e-4 in linear light is under 0.7 of one sRGB step at the dark end, and `linearToByte` clamps the rest.

Reference implementation (the prototype in `scratch dir/engine-new/paintMix.js`, minus the prototype comments):

```js
import { LINEAR_MIDPOINTS as MID, SRGB_TO_LINEAR as LIN } from "./srgbTables";
import { linearToLatent } from "./pigment";

// Frozen once shipped: every vivid op replays through these numbers forever.
export const KEEP = 0.92;
export const FLOOR = 0.5;
const EPS = 1e-5;
const GAMUT_SLACK = 2e-4;

// Scratch, allocated once at load and ABOVE the markers: the guard forbids
// `new Float64Array(` between them (review: SCR / LAB / TL inside the region
// were 2-3 forbidden hits with the repo's own --guard).
const SCR = new Float64Array(3);
const LAB = new Float64Array(3);
const TL = new Float64Array(3);

// DAB-PATH-BEGIN (scanned by scripts/brush-lab.mjs --guard: no allocation, no readback)
// Table index: an integer 0..255. Sampled bytes already are. A hostile colour
// "rgb(999,0,0)" (parseColorRgb does not clamp rgb() channels) must read as 255,
// as rgbToLatent's sanitizeChannel does, not index past the table; NaN -> 0.
function ch(c) { return c >= 255 ? 255 : c > 0 ? c | 0 : 0; }
export function bytesToLatent(r, g, b, out) {
  return linearToLatent(LIN[ch(r)], LIN[ch(g)], LIN[ch(b)], out);
}
export function cbrtD(x) {
  // 0, NaN, denormal dust and +-Infinity / absurd magnitudes give 0. The range
  // reduction below never ends on Infinity (review: cbrtD(Infinity) hung the
  // prototype); within 1e-30 < |x| < 1e30 each loop runs at most 34 times.
  if (!((x > 1e-30 && x < 1e30) || (x < -1e-30 && x > -1e30))) return 0;
  let neg = false;
  if (x < 0) { neg = true; x = -x; }
  let s = 1;
  while (x < 0.125) { x *= 8; s *= 0.5; }              // exact powers of two
  while (x >= 1) { x *= 0.125; s *= 2; }
  let y = 0.5 + 0.5 * x;                               // cbrt maps [0.125, 1) onto [0.5, 1)
  y = (2 * y + x / (y * y)) / 3;                       // 5 Newton steps, fixed count
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  return neg ? -y * s : y * s;
}
export function linearToByte(x) {
  if (!(x > MID[0])) return 0;
  if (x >= MID[254]) return 255;
  let lo = 0; let hi = 254;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (MID[m] <= x) lo = m; else hi = m; }
  return lo + 1;
}
export function linearToOklab(lr, lg, lb, out) { /* Ottosson's M1, cbrtD, M2 (prototype lines 59-67) */ }
export function byteToOklab(r, g, b, out) { return linearToOklab(LIN[ch(r)], LIN[ch(g)], LIN[ch(b)], out); }
function oklabToLinear(L, a, b) { /* inverse M2, cube, inverse M1 into SCR (prototype lines 74-81) */ }
function inGamut() { /* every SCR channel in [-GAMUT_SLACK, 1 + GAMUT_SLACK] */ }
export function vividize(lr, lg, lb, va, vb, cbar, out) { /* steps 1-4 above (prototype lines 102-154) */ }
// 5.4. Optional, same bits: split into labOf(r, g, b) once per bucket change
// plus tintLab(amount) per lane, which saves the 3 cbrtD per lane (about a fifth).
export function tintKeepChroma(r, g, b, amount) { /* 5.4 (prototype lines 186-204), TL as scratch */ }
// DAB-PATH-END

// Tests, the lab and any future goo/preview use; allocates its scratch once per mixer.
export function makePairMixer(km) { /* prototype lines 160-177: exact at s=0, s=1 and a===b */ }
```

The OKLab matrices are Björn Ottosson's published OKLab definition (2020); the cube root and the companding are
replaced by `cbrtD` and the tables so no libm call remains. The bounded `cbrtD` guard and `ch()` change no output
for any input the renderer produces: review rebuilt the prototype with both and every digest of 5.5 stayed the same
[ran]. Write the module's comments in US spelling ("color", "gray"), like the rest of `src/` since the
2026-10-01 spelling pass.

### 5.3 Renderer integration (`src/utils/brushes.js`)

Today, per sampled dab, `kmSample` runs drag, reload and pickup as three `mixLatent` calls and converts with
`latentToRgb` [read: `brushes.js:1623-1668`]. The vivid branch runs **the same three `mixLatent` calls with the
same `t` values**, and alongside each one updates the carried OKLab statistics with the same nominal share:

| Step | K-M (unchanged) | Carried stats `vA, vB, vC` (new, plain lerps) |
|---|---|---|
| drag | `mixLatent(carry, under, kmDragT, carry)` | toward the under-paint by `settings.wet ? dragK : dragK * 0.35` (the share `kmDragT` is mapped from at `:1327`) |
| reload | `mixLatent(carry, brush, KM_RELOAD_T, carry)` | toward the brush colour by `KM_RELOAD` (0.08, `:991`) |
| deposit | `mixLatent(carry, under, kmPickupT, out)` | read-only: `v + (u - v) * kmShare` for `va, vb, cbar` |

then `latentToLinear(out, lin)` and `vividize(...)` write the dab colour into `kmRgb`. Over blank paper the carry
relaxes as today (reload only) with `vividize` on the carry's own statistics. Everything after (the 5-bit bucket
`key5`, the snap back to the exact raw colour, `wetColor`, the bristle `wetColor` loop) is the existing code
[read: `:1644-1668`], so a vivid stroke over blank paper lands the exact picked colour, like `km` (spec P4 in the
code comments).

Concrete hunks:

1. **Imports** (`:3`): add `latentToLinear`; import `byteToOklab, bytesToLatent, tintKeepChroma, vividize` from
   `./paintMix`.
2. **`normalizeInlineDab`** (`:540`): accept `"vivid"` (4.1).
3. **`makeStrokeRenderer`** (`:1322`): `const vivid = dab.mixModel === "vivid"; const kmModel = dab.mixModel ===
   "km" || vivid;`. `wetPickup`, `kmShare`, `kmActive`, `kmPickupT`, `kmDragT` (`:1323-1327`) stay as they are,
   so a vivid stroke samples exactly when, where and as often as a km stroke (one shared read per dab,
   `:1739-1742`), and stamp tips stay excluded (`:1324`).
4. **Renderer state**, next to `ensureKmState` (`:1408`), before `DAB-PATH-BEGIN` (`:1576`): `let vA, vB, vC`
   (carried), `bA, bB, bC` (brush), `uA, uB, uC` (under, re-derived only when the 24-bit under key changes, like
   `kmUnder` at `:1628-1632`), two `Float64Array(3)` scratches, and `vividDragS`. `ensureKmState` builds the
   latents with `bytesToLatent` when `vivid` (libm-free) and with `rgbToLatent` otherwise (km stays bit-exact).
5. **`vividSample(sampled)`** inside the dab path, and `if (vivid) { vividSample(sampled); return; }` as the first
   line of `kmSample`. The prototype is `scratch dir/engine-new/brushes.js`, function `vividSample`.
6. **Bristle tints** (5.4): at `:1469`, `entry.color = vivid && isLoaded ? tintKeepChroma(dryR, dryG, dryB,
   entry.tint) : shiftLightness(color, entry.tint)`, where `[dryR, dryG, dryB] = parseColorRgb(color)` is
   parsed once per stroke before the bristle loop (the table lookup clamps it, 5.2). Note that `shiftLightness`
   only tints hex colours and passes anything else through unchanged, while `tintKeepChroma` tints whatever
   `parseColorRgb` returns. That matters only for non-hex colour strings, which no client produces. In the vivid
   bucket loop, `bristleTable[i].wetColor = isLoaded ? tintKeepChroma(...) : tintRgbString(...)`. Nothing else
   in the `loaded` branch changes.
7. **Presets** (deploy B): `mixModel: "vivid"` at `:288, :300, :335, :367, :402, :425, :449`, and the header
   comment `:52-56` gains the `vivid` meaning.

What stays exactly as it is: `WET_PICKUP` / `WET_DRAG` / the legacy RGB-lerp path (`:961-964`, `:1819-1845`), the
`km` branch, every shape branch, the commit passes, the sprite tint ring and its 5-bit buckets
(`src/utils/brushSprites.js:831-845`, `:889`), `makeStrokeEntryCore` (`:2400`), smudge, goo, the mix map, every
consumer (`App.jsx:4543`, `:8598`, `src/utils/opReplay.js:149`, `src/components/LiveRoomCanvas.jsx:142`). All
consumers build strokes through `makeStrokeEntryCore`, so they all pick up the vivid branch with no edit
[read: `brushes.js:2356-2364` comment, and the four call sites].

### 5.4 Chroma-keeping bristle tints

`tintKeepChroma(r, g, b, amount)`: OKLab `L` moves toward 1 (`amount > 0`) or 0 (`amount < 0`) by the same
proportion `shiftLightness` uses per sRGB channel (`L + (1 - L) * amount` or `L + L * amount`), `a, b` are kept,
the gamut is mapped by the 10-step chroma bisection, and the result is the `"rgb(r,g,b)"` string the ribbons
already consume. `amount === 0` returns the input exactly. It runs once per bristle at stroke start and once per
bristle per 5-bit colour-bucket change, never per dab (the same cadence as `tintRgbString` today, `:1659-1666`).

Measured [ran]: mean chroma kept 96.7 % (against 88.6 % for `shiftLightness`); single dry strokes on paper keep
their streaks and gain chroma (oil purple 0.138 to 0.159, red 0.166 to 0.181, yellow unchanged at 0.161); see
`scratch dir/out/singles-compare.png`.

Cost (review [ran], Node 22 on the same Ryzen): `tintKeepChroma` takes 0.74 µs a call against 0.18 µs for
`tintRgbString`. With oil's 10 lanes that is 7.4 µs per bucket change (hostile maximum: 24 lanes, 17.8 µs).
Vivid strokes also change bucket more often, because their colours stay varied (section 8). This tint is the
largest part of the per-dab cost that vivid adds. It is still small next to rasterising a dab. The optional
`labOf` / `tintLab` split in 5.2 keeps the bits and saves `byteToOklab`, 0.16 µs per lane.

### 5.5 Determinism

The contract in `ARCHITECTURE.md:166-172` is that local, remote and replay land the same pixels. For mixing
brushes it already has one documented, accepted class: the sampled under-colour comes from canvas rasterisation
(the 1/8 mix map is a `drawImage` downscale of layer 0, `mixMap.js:106`), so two different GPUs or browsers can
read a value one step apart [read: the `makeStrokeRenderer` doc comment just above `brushes.js:1306`, "accepted,
bounded and cosmetic"]. This feature keeps that class and adds no new one:

- **Same browser build** (a painter, the peers on the same browser, a reload, the timelapse, a spectator): a
  rerun of the same ops and a 1-point versus 7-point batching of the same stroke give 0 differing bytes for all
  seven brushes, dry and wet [ran, A7]. The vivid state is per renderer (like `kmCarry`), is a pure function of
  the op's settings, its points and the samples, rolls no dice and reads no clock.
- **Different JS engines or versions**: the vivid chain (`bytesToLatent` through the literal table,
  `decomposeLinear`, `mixLatent`, `latentToLinear`, `vividize`, `tintKeepChroma`) uses only IEEE-754 basic
  operations, `Math.sqrt` (the hardware square root, correctly rounded, already relied on by `mixLatent`) and
  literal tables. Measured: a 60,000-mix deterministic grid gives identical raw double bits in Node (V8 12.4)
  and Chromium 149 (V8 14.9), while the shipped `Math.pow` table already differs between those two V8 versions in
  32 of its 256 entries [ran]. **Review extended this to the other engines [ran]**, using one script bundle
  (`scratch dir/review/xprobe.js`) that holds 60,000 pair mixes, the tint strings, the raw K-M linear bits, the
  raw OKLab bits and an 8-dab carried chain like `vividSample`. All six digests were identical in Node 20, 22 and
  26 (V8 11.3, 12.4, 14.6), Chromium 149, SpiderMonkey 115 (system `gjs`), Firefox 160 (headless) and
  JavaScriptCore from WebKitGTK 2.52.6 (driven through `gjs` and GObject introspection). The hardened `cbrtD`
  and `ch()` of 5.2 give the same digests. Still untested: ARM hardware, meaning iPads and phones. ECMAScript
  forbids fused multiply-add for `a * b + c`, so the remaining risk is the engine's `Math.sqrt`. Every engine
  uses the correctly rounded hardware instruction, but the language standard only requires an approximation.
  The shipped sprite atlases rely on the same `Math.sqrt` (`ARCHITECTURE.md`, "Sprite dabs"). The pinned digest
  test (10.1, item 7) and the manual iPad check (10.4) cover this.
- **Server checkpoints** render in headless Chromium from the same files (5.7), so they equal any client on the
  same Chromium build and sit in the class above for others.

### 5.6 Old strokes and the golden fixture

- Every persisted op keeps its own dab (`mixModel: "km"`), and the `km` path is untouched. Measured: the
  prototype engine reproduces all 20 stable groups of `scripts/lab/golden-ops.json` with the same SHA-256 as the
  shipped engine [ran, A8], and the many-strokes and pairs sheets drawn through the prototype with `km` dabs are
  byte-identical PNGs to the shipped engine's.
- **Trap 1: two fixture groups follow the live presets.** `v3Settings(..., { current: true })` reads
  `getAuthoringDab(brush)` at generation time [read: `scripts/lab/make-golden-ops.mjs:231-240`]; the
  `v3-september-paint` group uses it at `:591-592` and `v3-physics` at `:626-643`. Changing a preset would change
  the generated ops, fail `make-golden-ops.mjs --check`, and move those hashes. Step 1 of section 11 freezes
  them first: snapshot today's normalized authoring dabs for watercolor, Wet Wash, oil, knife, acrylic and
  gouache into `scripts/lab/golden-2026-11-dabs.json` and point those call sites at it (the same move
  `golden-stage2-dabs.json` made for Stage 2, `:40`, `:232`). `--check` must then pass with `golden-ops.json`
  unchanged.
- **Trap 2: recording rewrites everything.** `--golden-record` rewrites `golden.json` wholesale from whatever
  groups ran [read: `scripts/brush-lab.mjs:434-447`]. On this Linux machine, at `main`, `v2-catalog` and
  `v3-natural-wet` already hash differently from the committed `golden.json` (recorded 2026-09-08, apparently on
  the owner's Windows machine; `scripts/brush-lab.mjs:74` hard-codes a Windows output path) [ran]. A plain
  re-record here would silently overwrite those two baselines. Step 1 adds an append-only record mode
  (`--golden-append`): it keeps every existing group's entry, adds missing groups, updates the fixture hash, and
  refuses if any existing deterministic group's hash differs from the file, unless that group is listed in
  `--allow-baseline-drift <names>` (only for the two pre-existing mismatches, and only when they also mismatch at
  the base commit).
- New group `v3-vivid`, appended last: for each of the seven presets, with a frozen literal of today's authoring
  dabs plus `mixModel: "vivid"`: a dry red stroke over a blue gouache under-layer, the same wet, a wet carry
  recovery through a blue patch onto blank paper, and an oil scrub (six alternating red and blue strokes). Its
  hash is recorded with `--golden-append`.

### 5.7 Checkpoints

`server/checkpointRenderer.mjs` serves only the files in `CHECKPOINT_RENDERER_FILES` to its page, resolving an
extensionless import by trying `<name>.js` [read: `server/checkpointRenderer.mjs:187-195`]. Without
`src/utils/paintMix.js` and `src/utils/srgbTables.js` in that list, `brushes.js` fails to import in the worker and
every checkpoint render fails. Add both directly after `'src/utils/pigment.js'` (`server/checkpointVersion.js:15`),
not at the end, where wip/bugs adds `'src/utils/fill.js'` [read: `git diff main...wip/bugs --
server/checkpointVersion.js`]. The client compiles the same fingerprint at build time
(`vite.config.js:8`) [read], so stale clients see a fingerprint mismatch and fall back to a full replay, as after
any engine deploy [read: `src/utils/checkpointClient.js:290`].

Two checks make a missing file impossible to overlook (added by review):

- **Import-closure test** in `test/checkpoint-version.test.mjs`. It walks the static relative imports of the
  checkpoint page's entry modules (`opReplay.js`, `layers.js`, `checkpointFormat.js`) and asserts that every
  file it reaches is in `CHECKPOINT_RENDERER_FILES`. At `main` this already holds: the closure is a subset of the
  list [ran, `scratch dir/review/closure.mjs`]. With `paintMix.js` imported and not listed, it fails. It also
  covers wip/bugs' `fill.js`.
- **A vivid op through the real worker** in `test/checkpoint-worker.test.mjs`. That test already renders a
  wet-mix v2 oil op through real Chromium with no listening port (`page.route` to `http://checkpoint.render`).
  Add a v3 oil op with `mixModel: "vivid"`, wet, over an under-stroke, and assert the job succeeds. Do **not**
  use `test/checkpoint-server.integration.mjs` for this: it binds the fixed port 19121 [read: `:215`].

---

## 6. Edge cases

### 6.1 Stale tabs

A tab loaded before deploy A has the old `normalizeInlineDab`, which turns `"vivid"` into `""` [read:
`brushes.js:540`]. That tab then draws someone else's vivid stroke **unmixed** when dry (no sample, the raw
colour) and with the **legacy RGB lerp** when wet (`kmModel` false, `settings.wet` true, `dab.pickup` present,
`:1323`, `:1819-1845`). Bounded to that tab until it reloads; the server, other clients and history are correct.
There is no build-version reload prompt in the app [read: no match for a build id in `App.jsx`, `main.jsx`,
`useMultiplayer.js`, `vite.config.js` beyond the checkpoint define]. Two deploys (A: understand `vivid`; B, at
least 48 hours later: write `vivid`) limit this to tabs open for two days or more (question 7). A reload does load
the new build. The shell is served `no-cache` (`server.js`, the SPA fallback), and the service worker fetches
navigations network-first (`public/sw.js`). Only offline use falls back to the cached shell [read]. A home-screen
web app that iOS restores from memory without reloading counts as a stale tab. A stale tab's **own** later
strokes sample its own unmixed pixels, so on that screen they drift further from what everyone else sees. They
are still `km` ops, so every other client and the history replay them correctly. The native `mobile/` app is a
separate Skia app that never renders room ops [read: no WebSocket in `mobile/`], so it is not affected.

### 6.2 Rollback

Once deploy B is live, ops with `"vivid"` exist in rooms. **Never remove the vivid renderer or change its
constants.** To roll back the look, flip the seven presets (and `BOT_DABS.paint`) back to `"km"` in a deploy; old
vivid strokes keep rendering as vivid.

**Image rollback (added by review).** The documented rollback re-tags the previous app image (`RUNNING.md`, "Roll
back the app"; `DEPLOY.md:135`), and `DEPLOY.md:105` keeps a stopped stack on the owner's PC as the cold standby,
the "rollback of last resort". After deploy B, any image or standby older than deploy A renders every vivid
stroke as a stale tab would: unmixed when dry, the legacy lerp when wet. Its checkpoints are built with that old
renderer too. No op is lost, and rolling forward repaints correctly, because checkpoints are keyed by the
renderer fingerprint. So before deploy B, refresh the cold standby to deploy A or later, and keep only rollback
tags from deploy A onward (question 10).

### 6.3 Other cases

| Case | Behaviour |
|---|---|
| A `vivid` dab on a stamp tip | Excluded like `km` (`kmShare` requires `dab.shape !== "stamp"`, `:1324`). |
| A hostile inline dab: `vivid` on a legacy shape (`bristle`, `ellipse`, ...) | The legacy branch calls `kmSample` (`:1997`), which runs the vivid branch; colours are bounded bytes. The chroma-keeping tint is limited to `loaded`, so the frozen `bristle` ribbons keep `tintRgbString`. |
| Mixing with white, black or grey | Grey inputs pull `cbar` down, so the target falls with them; white + red stays the K-M tint `#fc7d79` (K-M already keeps 149 % of the mean). |
| Many colours on one carry | `coh` falls toward 0 and the target toward `0.46 * cbar`: brown-orange or olive, not grey (oil, 4 rainbow colours scrubbed: 0 % grey). |
| `cbar` tiny or `L` at 0 or 1 | K-M bytes unchanged. |
| NaN or out-of-range input | Sampled channels are mix-map bytes. The brush colour comes from `parseColorRgb` (`:925-940`), which does **not** clamp `rgb()` channels: a hostile `"rgb(999,0,0)"` gives `[999, 0, 0]`, and the server does not validate `settings.color`. In the prototype, `LIN[999]` is `undefined`, so the vivid path read that colour as black, while `km` clamps it to red (review [ran]). That is deterministic but inconsistent; `ch()` in 5.2 clamps the index, and then it reads as red. `cbrtD` returns 0 for NaN and ±Infinity (the prototype hung on Infinity; that input is unreachable from bytes or K-M latents, but a hang on the dab path would freeze every tab in the room and the checkpoint worker). `linearToByte` maps NaN to 0. 20,000 random mixes: all outputs integers in 0..255 [ran]. |
| Exact complements in custom colours | Where the inputs' mean hue vector passes near zero **and** K-M has collapsed, the lift direction turns quickly. Review [ran]: red `#e53935` with its OKLab complement `#00a0b0` goes from red-brown (`#834f3c`) at a 60 % share through mauve (`#7a526f`, 65 %) to teal (`#277176`, 70 %). Real paint goes dark brown there. Among the 741 pairs of the shipped palettes the mix stays as smooth as K-M: the largest OKLab step between neighbouring 1/500 shares is at most max(K-M's, 0.044), and no pair goes over 0.067, where K-M also is (black pairs) [ran, `scratch dir/review/palette-sweep.cjs`]. Only custom colours from the colour picker reach the flip. Pinned by a gate (10.1, item 12); see question 1. |
| Cross-client sample differences (the accepted class) | A one-step difference in a sampled byte moves a vivid mix slightly more often than a K-M mix. Over 20,000 random pairs and shares, the share with a one-step under-colour change of more than ΔE_ok 0.02 is 0.26 % for vivid against 0.05 % for K-M. The worst cases are on near-black under-paint, where K-M itself jumps by 0.11 [ran, `scratch dir/review/sensitivity.cjs`]. The class stays bounded and cosmetic, and is a little more visible. |
| Symmetry copies | One renderer per copy (`App.jsx:4565`), each with its own carry, as for `km`. |
| Overflow restarts (stroke longer than the 2048² buffer) | Renderer state survives the buffer restart, like `kmCarry`. |
| Layers above 0 | The mix map mirrors layer 0 only (pre-existing, `ARCHITECTURE.md:243-246`). |
| Fun mode / finger-paint rooms | Wet is forced into the op (`App.jsx:4512-4515`, `server.js:2783-2784`); paint, watercolor, Wet Wash and gouache mix vivid. Goo unchanged. |
| `kid_safe` rooms | No change: the brushes involved are already allowed; smudge and goo stay private-only. |
| Brush chips and cursor tip | `drawSingleDab` builds a renderer with the authoring dab and no sampler (`:2337-2353`), so after deploy B the oil and acrylic chips show the chroma-keeping streaks; no mixing happens there. |
| Custom recipes from the Brush Studio | A recipe on a base brush resolves through `getAuthoringDab` (`App.jsx:4431-4433`), so it follows the preset. Stamp recipes do not mix. |
| Bots and the paint buddy | `BOT_DABS.paint` becomes `vivid` (D7). Doodle bots place strokes in free cells of the occupancy grid, so a bot stroke at most grazes paint at a cell edge. Messy Bots use only marker and crayon (`server/botDoodles.js`, `messBrush`), and the buddy only marker and crayon (`server/aiBuddyPlan.js:23`), so neither ever mixes. |
| Thumbnails, Wall posts, exports, film | Made from canvas pixels or `opReplay`; they follow automatically. |

---

## 7. Safety and privacy

- **Kid safety:** no new surface, no text, no contact, no network. Which brushes a room allows is unchanged.
- **Privacy:** no data collected, stored or sent; no new browser or account store; nothing for account deletion.
- **Anonymous-first:** nothing is gated on accounts; the studio behaves the same signed in or out.
- **Licences:** spectral.js (MIT) is already vendored with its notice (`pigment.js:7-35`) [read]; the OKLab
  matrices are Ottosson's published definition; Mixbox (CC BY-NC) is not used and nothing is derived from it.
  `ASSET_CREDITS.md` does not mention spectral.js today; section 12 adds both credits.
- **No secrets, no real money, no third-party content.**
- **Abuse and cost** (added by review): any op may already carry any `mixModel`, and the server does not inspect
  it. A hostile `vivid` op costs a bounded amount per sampled dab: fixed-count Newton, bisection and binary search,
  and a `cbrtD` that ends on every input once 5.2's guard is in. The tints cost at most 24 lanes x 0.74 µs per
  bucket change. Colours stay bytes, and a hostile `rgb()` colour is clamped (5.2, `ch()`). No server work,
  storage or message is added, and nothing becomes visible to other people that was not before.
- **Public copy honesty:** section 12.1 states only what was measured, and leaves out Watercolor, Wet Wash and
  Smudge, which still go gray in the cases A4 and 1.3 describe.

---

## 8. Performance

Budgets: the lab's pigment budget is 0.3 ms per 100 sampled dabs on a GPU canvas and 0.5 ms on the software
renderer [read: `scripts/brush-lab.mjs:105-106`]; the dab path must not allocate, read back or filter
[read: `:148-166`].

| Measure [ran] | `km` (shipped) | `vivid` |
|---|---|---|
| Colour work per sampled dab, Node 22 on a Ryzen 7 5850U, under-colour changing every dab | 1.89 µs | 2.26 µs |
| Same, under-colour changing every 8 dabs (the common case: the mix map is 8 px per cell) | 1.49 µs | 1.59 µs |
| Full dab walk in headless Chromium (software raster), ms per 100 dabs: oil / knife / acrylic / paint / gouache | 28.2 / 20.9 / 25.6 / 28.3 / 24.6 | 28.0 / 20.6 / 25.6 / 27.4 / 25.4 (within run-to-run noise) |
| Bristle tint per call (review, Node 22, same machine) | `tintRgbString` 0.18 µs | `tintKeepChroma` 0.74 µs |
| 5-bit bucket changes per sampled dab, scrub of oil / acrylic / knife / paint, 10 strokes of each colour set (review, counters in a copy of the prototype) | dry 12.3 %, wet 15.7 % | dry 15.2 %, wet 18.1 % |
| Tint calls per sampled dab, same runs | dry 0.88, wet 1.14 | dry 1.08, wet 1.34 |

So `vivid` adds 0.1 to 0.4 µs per sampled dab for the mix itself. **Review correction:** the chroma-keeping tints
add about another 0.6 to 0.8 µs per sampled dab on average, because each call costs 4x as much and vivid
strokes change bucket about 20 % more often. That makes about +0.7 to +1.2 µs per sampled dab, or 0.07 to 0.12 ms
per 100 dabs, inside the 0.3 ms budget on a desktop. The lab's KM budget gate paints over one solid colour, so it
does not measure the tint churn; the scrub counters above do. A low-end Android phone runs JavaScript about 8 to
12 times slower than this Ryzen [inferred, not 4x as first written], which gives roughly +10 to +15 µs per
sampled dab. At 10 to 30 sampled dabs a frame that is 0.1 to 0.45 ms of a 16.7 ms frame. Rasterising those dabs
costs about 200 to 280 µs each even on this machine (the full-walk row), so it stays a small share. Unlifted mixes
(72.6 %) skip the OKLab return trip. Memory: two 256-entry `Float64Array` tables (4 KB) plus a few scratch arrays
per renderer. Bundle: `paintMix.js` about 8 KB (3.5 KB
gzip), `srgbTables.js` 11 KB (5.4 KB gzip). After deploy A every room's checkpoints are stale until rebuilt, so
the first joins replay more history, as after any engine deploy.

### 8.1 Revision for deploy B (2026-11-26): measured scrub cost, owner decision, the relative gate

The paragraph above under-states the cost on scrubs, and the lab's solid-fill walk could not see it. Deploy A's
final check (tester finding D1) measured it, and the fixer and the deploy B run measured again [ran; all on the
Linux machine, Ryzen 7 5850U, headless Chromium 149, software raster, load average 3 to 6 from other work]:

| Measure | Figure |
|---|---|
| Tester, vivid minus km per stroke, oil (435 sampled dabs) / acrylic (386), four cases, before the D1 trim | 0.7 / 0.5 / 0.6 / 1.4 ms and 0.6 / 0.5 / 0.3 / 0.9 ms |
| Same, after the trim (`linearToByte` index; same bits) | 0.4 / 0.3 / 0.3 / 0.8 ms and 0.3 / 0.3 / 0.1 / 0.6 ms |
| Tester, vivid over no-mix per 100 sampled dabs, worst case (green over a vivid scrub), before -> after the trim | oil 0.76 -> 0.62, acrylic 0.62 -> 0.52; the other cases 0.36 to 0.48 |
| Per sampled dab on oil scrubs (corrects "+0.7 to +1.2 µs" above) | about 0.7 to 1.8 µs |
| Fixer, lab scrub walk, vivid over its own scrub, ms per 100 estimated dabs, sizes 32 / 80 | paint 0.39/0.41, oil 0.33/0.49, knife 0.22/0.27, acrylic 0.31/0.40, gouache 0.23/0.32, watercolor 0.64/0.60, Wet Wash 0.52/0.70 |
| Same walk, km over its own scrub (the shipped engine) | watercolor 0.50/0.60, Wet Wash 0.42/0.64: km alone is at or over the 0.5 solid-fill budget on the washes |
| Deploy B run, six lab runs (5 `--only timing`, 1 full), vivid scrub minus km scrub, 14 brush/size rows | -0.06 to 0.223, median 0.10; worst vivid scrub 0.729 (watercolor 80); worst km scrub 0.639 |
| Same runs, vivid minus km as a share of the stroke's full rendering cost per 100 dabs | 0.26 % to 1.81 % (row medians), worst single run 2.1 % |

What is left after the trim is tint-ring re-tints: vivid strokes keep their colors varied, so they change 5-bit
bucket more often (oil worst case 228 against 206 changes, 322 against 222 canvas calls). That follows from
vivid's colors and cannot be removed without changing pixels. A memo of tint strings per wet color does not help
(the distinct wet colors equal the bucket changes, hit rate about 0).

**Owner decision (2026-11-26): vivid's measured extra cost is accepted**, about 1 to 2 % of a wet stroke's total
rendering work. No pixel-changing speed fix is made.

**The lab's vivid scrub gate is relative** (`scripts/brush-lab.mjs`, `VIVID_SCRUB_MARGIN`,
`VIVID_SCRUB_CEILING`), replacing the absolute 0.5 ms per 100 dabs software budget for the scrub walk. For each
brush and size, in the same run, it fails when:

- vivid's scrub delta exceeds km's scrub delta by more than **0.30 ms per 100 dabs**, or
- vivid's scrub delta exceeds **1.0 ms per 100 dabs** outright, or
- either number is missing (fails closed).

Thresholds, from the six runs above: the worst vivid minus km was 0.223 (one run at 0.204 was under load 6), so
0.30 leaves about 0.08 of noise margin (the timer quantizes these deltas to 0.02 to 0.07 per tick); the worst
vivid scrub was 0.729, so the ceiling leaves 0.27. 0.30 is about 3 µs per estimated dab. Proved in a scratch copy
of the tree: about 4 µs injected into every `vividize` call failed all 14 rows (0.38 to 0.62 over km, or over the
ceiling on the washes); about 4 µs injected into every chroma-keeping tint (`tintLab`) passed the solid-fill gate
(0.26 to 0.29) but failed all four oil and acrylic rows (0.50 over km, or over the ceiling), while paint, which
has no `loaded` tint, passed. The deploy B tester measured the detection threshold: borderline at about 1.2 µs
per sampled dab (4 rows failed), reliable from about 2.5 µs (all 14 scrub rows). Smaller changes, such as one extra
OKLab round trip per dab, are below the timer's noise and are not caught; this gate is for a change of class (per-dab
tint work, an allocation, a second mix per dab). The 1.0 ceiling has a thin margin on a heavily loaded machine (worst
vivid scrub 0.861 at load 10.8): run the timing gate on a quiet machine, and rerun once before acting on a
ceiling-only failure.
The thresholds were measured on the software rasteriser only; on a GPU canvas the ring re-tints are cheaper, so
the same numbers are only looser there.

Unchanged: the solid-fill KM budget gates (0.3 GPU / 0.5 software per 100 dabs) still gate both km and vivid.
After deploy B the lab's km walks use an explicit `{ mixModel: "km" }` dab, so the km budget keeps measuring the
frozen km path that every older stroke replays through, and the scrub gate keeps a same-run km baseline. The
deploy-B blocker list is gone: no preset writes `"km"` any more.

---

## 9. Env and config

None. No env var, no `.env.example` or `docker-compose.yml` entry, no admin setting, no feature flag. The tuning
constants (`KEEP`, `FLOOR`, `EPS`, `GAMUT_SLACK`, the bisection and Newton step counts, the two tables) live at
the top of `src/utils/paintMix.js` and are **frozen once deploy B ships**: changing any of them repaints every vivid
stroke ever saved. A future retune is a new `mixModel` value. The same holds for `src/utils/srgbTables.js`: it is
data, not a build output. **Never regenerate it** with `scripts/gen-srgb-tables.mjs` after deploy A. A newer
Node's `Math.pow` writes different last bits (Node 26 against Node 22: 53 of 511 entries differ by 1 ulp
[ran]), and every vivid stroke would move.

---

## 10. Test plan

### 10.1 Unit tests (`node --test`, no browser): `test/paint-mix.test.mjs` (new)

Import the engine with the lab's resolve hook (`register("../scripts/lab/node-esm-hooks.mjs", import.meta.url)`,
as `test/bot-doodles.test.mjs:34-37` does).

1. **Tables**: `node scripts/gen-srgb-tables.mjs --verify` exits 0. The SHA-256 of `src/utils/srgbTables.js`
   equals a constant pinned in the test when the file lands; the file is frozen data (9). `SRGB_TO_LINEAR` has 256
   strictly increasing entries, `[0] === 0`, `[255] === 1`, each within **1e-15** relative of the `Math.pow`
   formula. Review [ran]: the 2e-16 first written here fails under Node 26 at 2.06e-16, because one entry is 1 ulp
   from that engine's `Math.pow`.
   `LINEAR_MIDPOINTS[k]` lies strictly between entries `k` and `k + 1`; `linearToByte(SRGB_TO_LINEAR[i]) === i`
   for all 256; `linearToByte(-1) === 0`, `linearToByte(2) === 255`, `linearToByte(NaN) === 0`.
2. **`cbrtD`**: within 4.5e-16 of `Math.cbrt` (scaled by `max(1, |x|^(1/3))`) on 100,000 points in `[-2, 2]`
   (measured 2.2e-16); `cbrtD(0) === 0`; `cbrtD(8) === 2`; `cbrtD(0.125) === 0.5`; `cbrtD(-x) === -cbrtD(x)`;
   `cbrtD(Infinity)`, `cbrtD(-Infinity)`, `cbrtD(NaN)` and `cbrtD(1e300)` all return 0 **and return at all**: run
   them in a worker thread with a 1 s timeout, because the prototype looped forever on Infinity [ran].
3. **Identity**: for every colour on a 5-step RGB grid, `bytesToLatent` then `latentToLinear` then `vividize` with
   the colour's own statistics returns the colour exactly (measured 0 error).
4. **Pair mixer**: exact at share 0, share 1 and `a === b`; all outputs integers in 0..255 over 20,000
   deterministic random pairs (an inline xorshift; no `Math.random`).
5. **Never greyer than K-M**: over those 20,000 pairs, OKLab chroma of the vivid result `>=` that of
   `pigment.mixRgbFloat` minus 0.002 (measured: 0 cases); and when `vividize` returns 0 (not lifted) the bytes
   equal `latentToRgb` of the same latent.
6. **Named pairs at 50/50** (`t = kmShareToT(0.5)`), OKLab hue h and chroma C, measured value in brackets:
   blue `#1e88e5` + yellow `#fbd400`: bytes equal the K-M bytes `#54b73e` (not lifted); red `#e53935` + blue:
   h in [300, 350], C >= 0.10 [h 334, C 0.121]; red + green `#2ecc71`: h in [60, 100], C >= 0.09 [85, 0.107];
   pink `#e84393` + teal `#0e9c7c`: h in [280, 320], C >= 0.085 [298, 0.098]; red + white: equals K-M
   `#fc7d79`.
7. **Pinned digest**: FNV-1a over 60,000 deterministic mixes equals constants recorded when the module lands.
   Hash the vivid bytes, the `tintKeepChroma` strings, the raw K-M linear bits, the raw OKLab bits and an 8-dab
   carried chain like `vividSample`: `scratch dir/review/xmulti-build.mjs`, `probe`, which extends
   `scratch dir/xengine.mjs`. The same function runs in the brush lab page (10.2), so Node V8 and Chromium V8 must
   agree. Review already found them equal in SpiderMonkey and JavaScriptCore (5.5). On an iPad, run the lab page by
   hand once (10.4).
8. **`tintKeepChroma`**: amount 0 returns the input string exactly; over 3,000 deterministic colours and amounts
   in `[-0.28, 0.28]`, mean chroma kept >= 0.95 (measured 0.967; `shiftLightness` 0.886); lightness moves in
   the sign of the amount.
9. **Normalization**: `normalizeInlineDab({ ...d, mixModel: "vivid" }).mixModel === "vivid"`; `"VIVID"`, `"km2"`,
   `42` give `""`; `"km"` stays `"km"`.
10. **Presets** (after deploy B): `getAuthoringDab(id).dab.mixModel === "vivid"` for paint, gouache, watercolor,
    watercolor-wet, oil, knife, acrylic; every other preset unchanged.
11. **Hostile channels**: `bytesToLatent(999, 0, 0)` equals `bytesToLatent(255, 0, 0)`; `byteToOklab(-5, NaN,
    300.7)` equals `byteToOklab(0, 0, 255)`; `tintKeepChroma(999, 0, 0, 0.2)` equals `tintKeepChroma(255, 0, 0,
    0.2)`. A renderer for a vivid oil stroke with colour `"rgb(999,0,0)"` paints the same pixels as one with
    `"#ff0000"`.
12. **Palette continuity**: sweep every pair of colours from `paletteCatalog` from share 0 to 1 in steps of
    1/500. For each pair, vivid's largest OKLab step between neighbouring shares is at most max(K-M's step on the
    same sweep, 0.05). Review measured this on all 741 pairs [ran]: the worst is 0.044, yellow + lavender
    `#fbd400` + `#c4b5fd`, where K-M gives 0.016. The 0.067 steps are on black pairs, where K-M gives the same.
    This gate catches a future change that makes the near-complement flip (6.3) reach palette colours.

Extend `test/pigment.test.mjs`: `latentToLinear` then clamp and compand equals `latentToRgb` for the grid;
`linearToLatent(SRGB_TO_LINEAR[r], ...)` equals `rgbToLatent(r, g, b)` within 1e-12 per band (the shipped table
and the literal table differ in the last bit for some entries). Extend `test/checkpoint-version.test.mjs`: the
list includes `src/utils/paintMix.js` and `src/utils/srgbTables.js`, plus the import-closure check of 5.7. Extend
`test/checkpoint-worker.test.mjs` with a vivid op (5.7). `test/bot-doodles.test.mjs` and
`test/bot-canvas.test.mjs` must keep passing unchanged.

### 10.2 Brush lab (`node scripts/brush-lab.mjs`, headless Chromium)

- **Guard**: scans `src/utils/paintMix.js` between its markers as well as `brushes.js` (`DAB_PATH_FILE` becomes a
  list, `scripts/brush-lab.mjs:71`, `runGuard` at `:192`): 0 forbidden hits. Each hit names its own file; today
  the report says `brushes.js` for any file. Review ran the repo's guard on the first 5.2 layout, with the
  scratch arrays inside the markers [ran]: it reported 2 forbidden `typed array` hits. The scratch now sits
  above `DAB-PATH-BEGIN`.
- **Golden**: `--golden` shows every pre-existing group with the same status as the base-commit baseline
  (step 0), and `v3-vivid` PASS. `golden.json` was recorded on the owner's Windows machine, and two of its groups
  do not reproduce on this Linux one. So after `--golden-append` records `v3-vivid` here, run `--golden` on the
  owner's machine before deploy A. If `v3-vivid` differs there, record the reason next to the existing two
  rather than re-recording over them.
- **Mixing scenario** (`scripts/lab/index.html`): `kmParams` (`:510-514`) treats `vivid` like `km`; add `knife`
  and `watercolor-wet` to `MIX_BRUSHES` (`:588`). Existing gates stay (yellow over blue: HSL hue 70 to 170, sat
  >= 0.2; carry recovery; sample-free brushes hash-identical with and without a mix map). New gates for vivid
  brushes, all measured in OKLab on pixels composited on white (`regionStats` in `scratch dir/page.js`):
  - **red over blue** (`#e53935` over `#1e88e5`, the existing pair geometry): dry for brushes with `mix > 0` and
    wet for all: median pixel chroma >= 0.08 and grey pixels (C < 0.04) <= 5 %. Measured after: 0.095 to 0.144
    and 0 %; before: 0.004 to 0.058 and up to 99 %.
  - **scrub**: ten strokes alternating red and blue over one band, and four rainbow colours (`#e53935, #fbd400,
    #1e88e5, #8e44ad`) four times: grey pixels <= 5 % after strokes 2, 4 and 10. Measured after: 0 %; before:
    96 to 100 % after 2 or 4 strokes.
  - **many**: 16 strokes cycling 8 colours, oil dry: median pixel chroma >= 0.08 (after 0.092, before 0.062).
  - Every threshold above was measured on the software rasteriser. Run the lab once with `--gpu` on the
    owner's machine before deploy A. The many-strokes gate has only 0.012 of margin.
- **Determinism**: the km determinism pair, extended to vivid oil and paint: rerun and batch 1 versus 7 give 0
  differing bytes (pre-size the buffer as `preEnsure` does, so a buffer grow cannot add AA differences).
- **KM budget**: unchanged thresholds, vivid brushes included. The scrub walk's vivid gate is relative to km's
  (section 8.1, deploy B).
- **mixPrefetch equivalence**: unchanged, must pass.
- **Pinned digest** (10.1 item 7) evaluated in the page.

### 10.3 Integration: `test/brushmix-parity.integration.mjs` (new)

Modelled on `test/room-fidelity-phase1.integration.mjs`, but the server port comes from a free-port probe
(`listen(0)`, read the port, close, pass `PORT`), as `test/harness/run.mjs` does; never 8787, 8090 or 8931.
Needs `npm run build`. Spawn `server.js` with a throwaway `DATA_DIR`, `PB_URL` unset (the anonymous path), open
two headless pages in one private room, turn the wet canvas on, and on page 1 paint a blue oil stroke, then a red
oil stroke along it, then a dry red knife stroke across both. SHA-256 the display rect on page 1 (local), page 2
(live remote) and page 2 after a reload (history replay): all three equal. Also assert that the op page 2
receives carries `settings.dab.mixModel === "vivid"`.

### 10.4 UI check (Preview MCP, 375 px phone viewport)

Studio at `/studio`, signed out: pick Oil, paint red, then blue across it, back and forth; screenshot: purple, not
grey. Repeat with Palette Knife and Paint; switch a private room to fun mode and repeat with Paint. Check the oil
and acrylic chips in the brush grid still show streaks. Check a `kid_safe` public room still offers the same
brushes. Run the lab page by hand once in Safari on an iPad and compare the pinned digest.

### 10.5 Always

`npm run lint` (zero warnings), `npm run build`, `node --check server.js`, `node --test test/*.test.mjs`.

---

## 11. Work breakdown

Every step ends with `npm run lint`, `npm run build`, `node --test test/*.test.mjs` and the step's own checks.
After every step the app behaves exactly as at `main` until step 6 lands.

0. **Baseline (no code).** On a branch off `main`. Run `node scripts/lab/make-golden-ops.mjs --check` and
   `node scripts/brush-lab.mjs --golden --port <free port>`; save the per-group status. On this Linux machine
   expect `v2-catalog` and `v3-natural-wet` to differ from `golden.json` and `text` to be machine-bound [ran];
   those three are the baseline exceptions for every later step. Files: none.
1. **Freeze the fixture and make recording append-only.**
   Files: `scripts/lab/golden-2026-11-dabs.json` (new; `getAuthoringDab(id).dab` for watercolor,
   watercolor-wet, oil, knife, acrylic, gouache at `main`), `scripts/lab/make-golden-ops.mjs` (`v3Settings` takes
   `frozen: NOV_DABS`; the `current: true` call sites at `:591-592` and `:626-643` use it),
   `scripts/brush-lab.mjs` (`--golden-append`, `--allow-baseline-drift`).
   Tests: `make-golden-ops.mjs --check` passes with `golden-ops.json` **byte-unchanged**; `--golden` matches the
   step-0 baseline.
   Check: `git diff --stat scripts/lab/golden-ops.json scripts/lab/golden.json` is empty.
2. **Tables and the model.**
   Files: `scripts/gen-srgb-tables.mjs` (writes once, plus `--verify`), `src/utils/srgbTables.js` (generated
   **once** here, then frozen; pin its SHA-256 in the test), `src/utils/paintMix.js` (the 5.2 layout: scratch
   above the markers, `ch()`, bounded `cbrtD`), `src/utils/pigment.js` (`latentToLinear`, `linearToLatent`
   appended; nothing else touched), `test/paint-mix.test.mjs`, `test/pigment.test.mjs`.
   Tests: 10.1 items 1 to 8, 11 and 12; `node scripts/brush-lab.mjs --guard` with `paintMix.js` in the list.
   Check: `git diff src/utils/pigment.js` shows additions only; the golden is still at baseline (no renderer
   uses the module yet); `--verify` passes under Node 22 **and** a second Node major version, if one is
   installed (this machine has 26).
3. **Checkpoints know the files.**
   Files: `server/checkpointVersion.js` (two lines after `:15`), `test/checkpoint-version.test.mjs` (list
   entries and the import-closure check, 5.7).
   Tests: `node --test test/checkpoint-version.test.mjs test/checkpoint-worker.test.mjs`. Do not run
   `test/checkpoint-server.integration.mjs` here: it binds the fixed port 19121.
   Check: remove one of the two new lines on purpose and see the closure check fail. Once step 4 lands,
   brushes.js imports `paintMix.js`.
4. **Engine understands `vivid` (deploy A content).**
   Files: `src/utils/brushes.js` (hunks 1 to 6 of 5.3; presets still `"km"`), `scripts/brush-lab.mjs` (guard
   list), `scripts/lab/index.html` (`kmParams`, `MIX_BRUSHES`, new gates driven by an explicit `vivid` dab
   override, digest), `scripts/lab/make-golden-ops.mjs` (append `v3-vivid` with frozen literal dabs),
   `scripts/lab/golden-ops.json`, `scripts/lab/golden.json` (via `--golden-append`), `test/checkpoint-worker.test.mjs`
   (the vivid op, 5.7).
   Tests: 10.1 item 9; full lab run (10.2), golden at baseline plus `v3-vivid` PASS; `test/bot-doodles.test.mjs`;
   `node --test test/checkpoint-worker.test.mjs` (renders the vivid op in the real worker); the owner's `--golden`
   and `--gpu` runs (10.2).
   Check: a stroke made in the studio still carries `"km"` (presets unchanged); the lab's vivid gates pass; the
   km gates and every old group are unchanged.
5. **Deploy A.** The owner deploys steps 1 to 4. Nothing visible changes. Wait at least 48 hours (question 7).
   During the wait, refresh the cold-standby stack and the rollback tags to deploy A or later (6.2, question 10).
6. **Switch the presets (deploy B content).**
   Files: `src/utils/brushes.js` (the seven `mixModel` values at `:288, :300, :335, :367, :402, :425, :449` and
   the header comment `:52-56`), `server/botDoodles.js:22`.
   Tests: 10.1 item 10; `test/bot-doodles.test.mjs`, `test/bot-canvas.test.mjs`, `test/room-bots-pure.test.mjs`;
   `make-golden-ops.mjs --check` (unchanged thanks to step 1); `--golden` (unchanged); full lab run, now with the
   mixing gates on the authoring dabs; `test/brushmix-parity.integration.mjs` (10.3); UI check (10.4).
   Check: `node --check server.js`; a fresh studio stroke with Oil carries `"vivid"`.
7. **Docs.** `ARCHITECTURE.md` (pigment bullet), `ASSET_CREDITS.md` (section 12). Then deploy B.

Steps 2 and 3 are independent of each other. Step 1 must land before step 4 and before step 6. Step 6 must not be
merged before deploy A has been live for the agreed wait.

### Files this feature owns (new)

```
src/utils/paintMix.js
src/utils/srgbTables.js
scripts/gen-srgb-tables.mjs
scripts/lab/golden-2026-11-dabs.json
test/paint-mix.test.mjs
test/brushmix-parity.integration.mjs
```

### Existing files this feature touches (for merge planning)

| File | Hunks | Collision risk |
|---|---|---|
| `src/utils/brushes.js` | imports, `:540`, renderer state near `:1408`, `vividSample` in the dab path, `kmSample` first line, bristle tint `:1469`, seven preset lines, header comment | None of the wip branches touch it [read: `git diff --stat main...wip/<each>`]. |
| `src/utils/pigment.js` | two appended exports | None. |
| `server/checkpointVersion.js` | two lines after `:15` | wip/bugs adds `fill.js` at the end of the same list: different lines. |
| `server/botDoodles.js` | one value at `:22` | wip/bots is merged; none open. |
| `scripts/brush-lab.mjs`, `scripts/lab/index.html`, `scripts/lab/make-golden-ops.mjs`, `golden-ops.json`, `golden.json` | as listed | wip/bugs touches none of them. Any other engine change in flight must append its own golden group after `v3-vivid`, or rebase onto it. |
| `test/pigment.test.mjs`, `test/checkpoint-version.test.mjs`, `test/checkpoint-worker.test.mjs` | additions | Low. wip/bugs edits none of them (it edits `test/bot-canvas.test.mjs`, `server/checkpointRenderer.mjs` and `src/utils/opReplay.js`, none of which this feature touches) [read: `git diff --stat main...wip/bugs`]. Its fills become marked writes on the mix map, so vivid strokes sample fills like any paint, with no code interaction. |
| `ARCHITECTURE.md`, `ASSET_CREDITS.md` | one bullet; one section | Low. |

Not touched: `src/App.jsx`, `server.js`, `src/utils/mixMap.js`, `src/utils/brushSprites.js`,
`src/utils/opReplay.js`, `src/components/*`, `src/hooks/*`, `accountDeletion.js` / `wipeLists.js`,
`.env.example`, `docker-compose.yml`, every public page.

---

## 12. Copy notes (for the single docs pass after all features merge)

### 12.1 Facts that must be true wherever mixing is mentioned

All user-facing text uses US spelling ("color", "colorful", "gray"). The site has used it since the 2026-10-01
spelling pass (`docs/DEPLOYMENT_2026-10-01_US_SPELLINGS.md`). Review rewrote this section: the first version said
"colours" and "grey", and promised more than was measured.

1. Paint, Gouache, Oil, Palette Knife and Acrylic mix like paint: blue and yellow make green, red and blue make
   purple, and mixing two colors no longer turns them gray. Measured: 0 to 2 % gray pixels after, in cases
   that were up to 100 % gray before (A2 to A4). Red and green make a mustard brown, and many colors make brown or olive, so do not
   promise that every mix stays "bright".
2. Watercolor and Wet Wash mix the same way only while the canvas is wet. Dry, they layer as see-through glazes.
   Many layers of either still go dark and grayish: 61 % and 88 % gray pixels after 16 wet strokes, even with
   this change (A4). Do not include them in a "never turns gray" line.
3. Smudge is unchanged. Its Blend mode still averages colors, and orange smudged into blue still goes gray. Do not
   say "blending stays colorful", because readers will take "blending" to include Smudge.
4. Mixing happens when a brush crosses paint that is already there. With the wet canvas on (always on in fun
   mode), the picked-up color is dragged further along the stroke, and Watercolor and Wet Wash mix too. Do **not**
   say wet brushes "pick up more": the Palette Knife picks up less wet (0.18) than dry (0.22), and Oil about the
   same (0.35 against 0.34).
5. Drawings made before the change look exactly as they did.
6. Do not call it "physically accurate", "realistic" or "real paint simulation", and do not mention Mixbox.

### 12.2 Exact text per file

- `ARCHITECTURE.md:194-197`, replace the pigment bullet with: "**Pigment mixing** (`pigment.js` +
  `paintMix.js`, dabs with `mixModel` `"km"` or `"vivid"`): a dab's color is a Kubelka-Munk mix of what the
  bristles carry and the paint under it (sampled from the 1/8-scale layer-0 mix map, `mixMap.js`). `"vivid"` (the
  presets since <deploy B date>) keeps K-M's hue and lightness but lifts the chroma back toward the inputs' own
  in OKLab, so complementary mixes go brown instead of gray; its color math uses no `Math.pow`, `cbrt` or trig
  (literal sRGB tables in `srgbTables.js`, frozen data: never regenerate them), so every engine computes the same
  bits. `"km"` and every `"vivid"` constant are frozen for the strokes already saved. Sample-free brushes
  (marker, ink, pencil, crayon, dry watercolor, glow) never touch the map; watercolor mixes by its multiply glaze
  instead."
- `ASSET_CREDITS.md`, new section "Paint mixing": "`src/utils/pigment.js` uses the Kubelka-Munk mixing method
  and data tables of spectral.js v3.0.0 by Ronald van Wijnen (MIT license; the notice is in the file).
  `src/utils/paintMix.js` uses the OKLab color space published by Björn Ottosson (2020)."
- `src/utils/brushes.js:52-56` (header comment): add "`vivid`: the same mix, with the chroma lost to K-M lifted
  back in OKLab (`paintMix.js`), plus chroma-keeping bristle tints on `loaded`".

### 12.3 Strings in code that need no edit

The wet-canvas toast and tooltips ("Wet canvas ON, paints mix and smear!", `App.jsx:10081`; "Wet canvas is ON,
paints mix and smear. Tap to dry.", `:12058`, `:13073`) stay true. The About page brush paragraph
(`src/components/AboutPage.jsx:21-22`) makes no mixing claim. No public page describes oil or knife mixing
[read: grep of `src/components/*Page*.jsx`].

### 12.4 Optional announcement line (only if the owner wants one)

"Paint, Oil, Acrylic, Gouache and the Palette Knife mix better now: red and blue make purple, blue and yellow make
green, and mixing no longer turns your colors gray." This is US spelling, and it names only the brushes the
measurements back (12.1).

---

## 13. Open questions for the owner (each with the default the build uses)

1. **How colourful should mixes stay?** Default: **`KEEP 0.92`, `FLOOR 0.5`** as prototyped. Lower `FLOOR`
   (say 0.35) gives browner, more "real paint" complementary mixes; higher gives brighter ones. Frozen once
   deploy B ships. `FLOOR` also sets how colourful the quick turn is when exact complements meet (6.3: red and
   its complement go red-brown, then mauve, then teal within about 10 % of share). A lower `FLOOR` makes that
   turn less visible. No shipped palette pair reaches it.
2. **Red + green.** Default: **accept the mustard-brown** (`#866400` at 50/50; in strokes, olive to brown). Real
   paint goes darker brown; a darker result needs a lower `FLOOR` (question 1).
3. **Which brushes.** Default: **all seven mixing presets** (paint, gouache, watercolor, Wet Wash, oil, palette
   knife, acrylic). Oil and knife only is possible, but paint and gouache grey just as badly (Appendix A).
4. **Oil and acrylic streaks.** Default: **chroma-keeping tints** (5.4). The streaks stay; light streaks are a
   lighter version of the colour instead of a whitened one. Alternative: keep the old tints (oil then keeps about
   20 % less colour after many strokes).
5. **Oil relief (impasto and wet edge).** Default: **unchanged.** It costs about 10 % of chroma over 16 strokes;
   lowering the presets' `impasto` / `wetEdge` would buy it back at the cost of flatter ridges.
6. **Watercolour glazes going dark.** Default: **unchanged** (multiply glazing; sixteen overlapping colours go
   near-black, as real glazes do). Only the wet pickup changes. It helps little there: after 16 wet strokes, wet
   Watercolor is still 61 % grey pixels (78 % before) and Wet Wash 88 % (92 % before) (A4). That is why the
   copy (12.1) leaves both out of any "never turns gray" line.
7. **Rollout.** Default: **two deploys at least 48 hours apart** (6.1). One deploy is simpler; then tabs open
   before it show new mixing strokes unmixed until they reload.
8. **A "real mud" option for older artists.** Default: **no toggle.** It would need a room or brush setting, a
   new op value and copy.
9. **Smudge.** Default: **unchanged in v1**; its Blend mode still averages in sRGB (blue + yellow goes greyish
   green). A pigment-aware smudge is a separate, larger piece of work.
10. **Rollback images once vivid strokes exist** (added by review, 6.2). Default: **before deploy B, refresh the
    cold-standby stack on the owner's PC to deploy A or later, and keep only rollback tags from deploy A
    onward.** An older image still runs, but until it is rolled forward it shows every vivid stroke unmixed.

Follow-ups, not in v1: pigment-aware smudge; a darker brown option; refreshing `golden.json` on the machine that
recorded it so the two Linux mismatches (Appendix B) are understood.

---

## Appendix A. What was measured [ran]

All runs: Node 22.17, headless Chromium 149.0.7827.55 (software raster), engine files copied verbatim from `main`
into `scratch dir/engine-base/`, prototype in `scratch dir/engine-new/`, bundled with the repo's rolldown into an
IIFE and loaded with `page.addScriptTag` (no dev server, no port). Strokes go through `makeStrokeEntryCore`, one
point per `addPoints`, `prepareStrokeCommit`, one opacity commit and a mix-map `markDirty`, as App.jsx does.
Stroke opacity 1 unless stated; size 40; colours from the starter palette (`brushes.js:852-865`). Chroma is
OKLab chroma; "median px C" is the median over painted pixels composited on white; "grey" is the share of painted
pixels with C < 0.04. Before/after sheets are in `scratch dir/out/`: `compare-scrub.png`, `compare-many.png`,
`compare-pairs-oil-knife-acrylic.png`, `singles-compare.png`, `chips.png`; tables in `final-*-table.txt`.

**A1. Pure-math pair mixes at 50/50** (`chips.mjs`; columns A, B, sRGB lerp, shipped K-M, vivid in `chips.png`).
Percent = chroma kept relative to the inputs' mean.

| Pair | sRGB lerp (canvas, smudge, goo) | Shipped K-M | Vivid |
|---|---|---|---|
| blue + yellow | `#8dae73` 52 % | `#54b73e` 106 %, green | same bytes |
| red + blue | `#82618d` 41 % | `#595658` 3 %, grey | `#7e3972` 64 %, plum (h 334) |
| red + green | `#8a8353` 34 % | `#6f6a56` 16 %, grey-olive | `#866400` 55 %, mustard-brown |
| orange + blue | `#828384` 1 %, grey | `#528743` 70 %, green | same bytes |
| yellow + purple | `#c58c57` 56 % | `#c7903a` 69 %, ochre | same bytes |
| pink + teal | `#7b7088` 24 % | `#536488` 37 % | `#6b5795` 59 %, violet |
| red + yellow | `#f0871b` 85 % | `#f77226` 94 % | same bytes |
| red + blue 25/75 | `#5074b9` 65 % | `#4a6774` 23 % | `#3361a8` 70 % |

**A2. Pairs on the real renderer** (`page.js` `pairs`: stroke A along a wave, stroke B dives on and rides it),
median px C and grey share in the overlap, before → after:

| Brush | red over blue, dry | red over blue, wet | red + green, dry | blue + yellow, dry |
|---|---|---|---|---|
| oil | 0.015, 97 % → 0.113, 0 % | 0.038, 63 % → 0.131, 0 % | 0.027, 94 % → 0.104, 0 % | 0.144 → 0.163 |
| knife | 0.012, 99 % → 0.095, 0 % | 0.032, 93 % → 0.113, 0 % | 0.035, 98 % → 0.097, 0 % | 0.159 → 0.159 |
| acrylic | 0.004, 94 % → 0.114, 0 % | 0.040, 51 % → 0.140, 0 % | 0.029, 92 % → 0.104, 0 % | 0.167 → 0.179 |
| paint | 0.012, 88 % → 0.122, 0 % | 0.058, 0 % → 0.144, 0 % | 0.039, 75 % → 0.107, 0 % | 0.181 → 0.181 |
| gouache | 0.010, 97 % → 0.115, 0 % | 0.054, 0 % → 0.144, 0 % | 0.027, 97 % → 0.108, 0 % | 0.184 → 0.184 |
| watercolor (wet) | n/a (dry is multiply) | 0.071, 2 % → 0.101, 0 % | n/a | unchanged |

**A3. Scrub** (`scrub`: strokes back and forth over one band), median px C and grey share, before → after:

| Brush | red/blue x2 | red/blue x10 | red/green x2 | rainbow4 x4 |
|---|---|---|---|---|
| oil | 0.017, 100 % → 0.115, 0 % | 0.046 → 0.087 | 0.028, 100 % → 0.102, 0 % | 0.011, 98 % → 0.074, 0 % |
| knife | 0.011, 100 % → 0.097, 0 % | 0.052 → 0.087 | 0.036, 100 % → 0.097, 0 % | 0.012, 99 % → 0.073, 0 % |
| acrylic | 0.005, 100 % → 0.116, 0 % | 0.057 → 0.104 | 0.028, 97 % → 0.100, 0 % | 0.014, 98 % → 0.085, 0 % |
| paint | 0.011, 100 % → 0.123, 0 % | 0.059 → 0.106 | 0.038, 95 % → 0.107, 0 % | 0.009, 96 % → 0.086, 0 % |
| gouache | 0.009, 100 % → 0.116, 0 % | 0.062 → 0.097 | 0.027, 100 % → 0.108, 0 % | 0.009, 98 % → 0.083, 0 % |

**A4. Many strokes** (`many`: 16 strokes cycling 8 colours over one region), after 16 strokes, before → after:
oil dry 0.062 (12 % grey) → 0.092 (2 %); oil wet 0.051 (29 %) → 0.084 (2 %); knife dry 0.082 → 0.104; acrylic
dry 0.081 → 0.112; paint dry 0.092 → 0.114; gouache dry 0.093 → 0.115; watercolor wet 0.025 (78 %) → 0.035
(61 %); Wet Wash wet 0.011 (92 %) → 0.014 (88 %) (added by review from `out/final-many-table.txt`); watercolor
dry and Wet Wash dry unchanged (multiply).

**A5. Where oil's grey comes from** (oil dry, 16 strokes, median px C; `iso-*` runs): shipped 0.062; no bristle
tint 0.076; no relief passes 0.068; no mixing, no tint, no passes (the compositing ceiling) 0.120; vivid 0.072;
vivid + no tint 0.091; vivid + chroma-keeping tint 0.091; vivid + no tint + no passes 0.102. At the app's default
opacity 0.86: shipped 0.058, vivid + chroma-keeping tint 0.085.

**A6. Goo** (`gooStrip`: a goo stroke from paper into a colour field, first 60 px), zone median px C, before →
vivid prototype: yellow into blue 0.135 → 0.108, blue into red 0.189 → 0.183, blue into orange 0.142 → 0.125
(3 % → 0 % grey). No greying to fix.

**A7. Determinism**: rerun and batch 1 versus 7, vivid, wet and dry, all seven brushes: 0 differing bytes.
Carry recovery (the lab's gate, wet yellow through a blue patch then 300 px of paper): every brush ends closer to
yellow than to blue, identical to `km` within 2 RGB units.

**A8. Golden replay** (`golden.mjs`, the repo's `golden-ops.json` through `replayFrameOnto`, SHA-256 against
`golden.json`): shipped copy and prototype give identical hashes for all 20 stable groups; 17 match `golden.json`;
`v2-catalog` and `v3-natural-wet` differ from `golden.json` for both (pre-existing on this machine); `text` is
machine-bound; `legacy-unseeded` is nondeterministic by design.

**A9. Cross-version bits** (`xengine.mjs`, `powdiff.mjs`): 60,000 deterministic mixes, Node V8 12.4 versus
Chromium V8 14.9: shipped K-M bytes identical; the shipped `Math.pow` sRGB table differs in 32 of 256 entries and
`Math.pow` companding in 425 of 4,097 sample points (no byte flipped in that sweep); the vivid chain's raw double
bits identical. `Math.cbrt` agreed on all 4,096 points tested, but the design does not rely on it.

**A10. Cost** (`bench.mjs`, `timing`): see section 8. Never less chroma than K-M: 0 of 20,000 random pairs;
lifted share 27.4 %; endpoint and identity error 0.

---

## Appendix B. Seen in passing (older than this feature; for the clean-up pass, not fixed here)

1. `scripts/lab/golden.json` was recorded 2026-09-08 and two of its stable groups (`v2-catalog`,
   `v3-natural-wet`) do not reproduce on this Linux machine with Chromium 149 at `main` [ran]. Either they are
   platform-sensitive (the legacy glow `shadowBlur` and the legacy wet lerp are the likely suspects [inferred]) or
   the file needs a re-record on its original machine.
2. `scripts/brush-lab.mjs:74` hard-codes a Windows scratch path as the default `--out`.
3. `src/utils/pigment.js` builds `LINEAR_LUT` (`:194-195`) and companding (`:205-207`) with `Math.pow`, which
   differs between V8 versions in the last bit [ran]. No byte flip was seen in 60,000 mixes, but it is a latent
   cross-client divergence source for the frozen `km` path.
4. `ASSET_CREDITS.md` does not credit spectral.js (fixed by 12.2).
5. In the harness, a goo stroke that starts on paint takes on the under-colour within a few dabs (`dragRate` 0.19
   per dab at gooiness 0.5, no reload, `brushes.js:3056`) and never shows its own colour [ran]. Possibly intended
   ("a picked-up hue persists like a dirty finger", `:3185-3188`); worth a look with the owner.
6. `scripts/checkpoint-mix-verify.mjs` binds the fixed port 19124; the project's test rule prefers OS-assigned
   ports.
7. (Review.) `test/checkpoint-server.integration.mjs` binds the fixed port 19121 (`:215`), and
   `test/room-fidelity-phase1.integration.mjs` defaults to 19101 (`:27`).
8. (Review.) `parseColorRgb` (`brushes.js:925-940`) does not clamp `rgb()` channels, and the server does not
   validate `op.settings.color`. `km` copes, because `sanitizeChannel` clamps, and `shiftLightness` passes non-hex
   strings through unchanged. Vivid copes once 5.2 adds `ch()`.
9. (Review.) UK spellings have come back in copy written after the 2026-10-01 US pass: "colour in"
   (`src/components/AccountPanel.jsx:221`, `src/components/HomePage.jsx:149`) and "colours them in"
   (`src/components/FamilyPage.jsx:152`).
10. (Review, on B.3.) The 60,000-mix `km` byte digest was also identical in SpiderMonkey 115, Firefox 160,
    JavaScriptCore (WebKitGTK 2.52.6) and V8 11.3/14.6 [ran]. The latent divergence is real in the bits, but no
    byte flipped in that sweep in any engine.

---

## Review log (independent critic, 2026-11-26)

All review scripts and outputs are in `scratch dir/review/`. The spec as it was before review is
`scratch dir/review/brushmix.before-review.md`. Nothing in the repository or in production was changed (`git status`
is clean). No server ran and no port was bound; every browser run used a Playwright route or a `file://` page. No
paid API was called.

### What I checked

1. **Every `path:line` reference** against the code at `2e30136`. All ten engine files are byte-identical to
   `06b3cfe` and to the architect's `engine-base/` copies (`cmp`). The references hold; a few are a line or two
   off. Checked by content: the seven preset lines; `normalizeInlineDab` `:540`; `getStrokeDab`, which takes a
   v3 dab only from the op, so an old stroke can never follow a preset; `kmShareToT` (sqrt only); `kmSample`;
   `LOADED_TINT_GAIN` `:1264` and `:1465`; `shiftLightness` and `tintRgbString`; the relief passes; smudge and
   goo; `checkpointVersion.js:15`; the resolver in `checkpointRenderer.mjs`; the `vite.config.js` define;
   `checkpointClient.js:290`; the op path in `server.js`, which inspects only stamp fields and validates neither
   `mixModel` nor `color`; `botDoodles.js:22` and the test that pins it; the `current: true` golden call sites; the
   guard, budget and golden code in `brush-lab.mjs`; `kmParams` and `MIX_BRUSHES` in the lab page; and the
   `ARCHITECTURE.md` lines.
2. **Merge collisions.** `git diff --stat main...<branch>` for wip/bugs, wip/gate and every local branch,
   limited to the files this feature touches. Only wip/bugs touches one of them: it adds `fill.js` at the end of
   the checkpoint list. wip/gate touches none.
3. **Old cached bundles, the anonymous path, account deletion and moderation.** The shell is served `no-cache`
   and the service worker fetches navigations network-first. The Expo app in `mobile/` never renders room ops.
   Nothing is gated on accounts. No store is added. No text or contact surface is added.
4. **Other writers of dabs.** Brush Studio recipes snapshot no dab except stamps (`recipeToBrushSettings`), so
   they follow the presets. Messy Bots and the buddy use only marker and crayon.
5. **Re-ran the prototype [ran].** The golden replay through `engine-new` matches the architect's log exactly:
   17 groups match, the two pre-existing Linux mismatches remain, `text` is machine-bound and `legacy-unseeded`
   is nondeterministic. The scrub sheets reproduce to the byte. For example oil red/blue x2 goes from 0.017 with
   100 % grey to 0.115 with 0 % grey.
6. **New measurements [ran]:**
   - Cross-engine digests in seven engine builds (`xmulti-build.mjs`, `run-*.{cjs,js,mjs}`, `ff.png`).
   - `gen-tables.mjs` under Node 20, 22 and 26 (`tables-*.js`, `cmp-tables.mjs`, `reltol.mjs`).
   - The repo's own `--guard` on the 5.2 layout (`paintMix.spec-layout.js`).
   - Edge inputs (`edge.cjs`).
   - The hardened module (`eng-hard/`, `xprobe-hard.js`).
   - Bucket-change counters on a copy of the prototype (`engine-count/`, `rrun.mjs`, `out/cnt-*.json`).
   - Tint and OKLab micro-benchmarks (`bench-tint.cjs`, `bench-hoist.cjs`).
   - Sensitivity and palette sweeps (`sensitivity.cjs`, `sweep.cjs`, `palette-sweep.cjs`).
   - The checkpoint import closure (`closure.mjs`).

### What I changed, and why

1. **The sRGB tables are frozen data, not a build output** (D3, 5.1, 9, 10.1 item 1, step 2). The planned
   `gen-srgb-tables.mjs --check` regenerates with `Math.pow` and compares bytes, and it **fails under Node 26**:
   53 of the 511 literals differ by 1 ulp [ran]. The planned 2e-16 tolerance also fails there (2.06e-16). Worse,
   the natural "fix" is to regenerate the file, which would repaint every vivid stroke ever saved. Now the
   script writes the file once, `--verify` checks it within 1e-15, and the test pins the file's SHA-256.
2. **Scratch arrays moved above `DAB-PATH-BEGIN`** (5.2, 10.2). In the first layout, the repo's own guard
   reported 2 forbidden `typed array` hits [ran], so the spec's "0 forbidden hits" gate could not pass.
3. **`cbrtD` returns on every input** (5.2, 10.1 item 2). The prototype looped forever on ±Infinity [ran]. Today
   no byte or K-M latent can produce that input. But a hang on the dab path would freeze every tab in the room and
   the checkpoint worker, and the guard costs nothing. All digests are unchanged with it [ran].
4. **Hostile colours are clamped** (5.2 `ch()`, 6.3, 10.1 item 11). `parseColorRgb` passes `"rgb(999,0,0)"`
   through unclamped, and the server does not validate `color`. The prototype indexed past the table and painted
   that colour as black, while `km` paints it red [ran]. With the clamp it reads as red, and the digests are
   unchanged.
5. **Cost corrected** (5.4, 8). The chroma-keeping tint costs 0.74 µs a call against 0.18 µs, and vivid strokes
   change bucket about 20 % more often [ran]. The real addition is about +0.7 to +1.2 µs per sampled dab, not
   0.1 to 0.4. A low-end phone is about 8 to 12x slower than the test machine, not 4x. That is still small next to
   rasterising a dab. I added the optional same-bits hoist (`labOf` plus `tintLab`).
6. **Checkpoint checks replaced** (5.7, 10.1, step 3, step 4). Step 3 ran `checkpoint-server.integration.mjs`,
   which binds the fixed port 19121. Instead there is now an import-closure test, which already holds at `main`
   [ran], and a vivid op through the real worker in `checkpoint-worker.test.mjs`, which binds no port.
7. **Public copy made honest and US-spelled** (12.1, 12.2, 12.4, 7). The site has used US spelling since
   2026-10-01, and the copy said "colours" and "grey". It also claimed that Watercolor and Wet Wash "stay bright
   instead of turning grey", but they are 61 % and 88 % grey after 16 wet strokes even with vivid (A4). It said
   wet brushes "pick up more", but the knife picks up less wet. And "blending" invites readers to include
   Smudge, which is unchanged. The facts and the announcement now name only Paint, Gouache, Oil, Palette Knife
   and Acrylic.
8. **Image rollback and the cold standby** (6.2, step 5, new question 10). An image older than deploy A renders
   every vivid stroke unmixed.
9. **Cross-engine determinism upgraded from [inferred] to [ran]** (1.2, 5.5). The digests were identical in V8
   11.3, 12.4 and 14.6, Chromium 149, SpiderMonkey 115, Firefox 160 and JavaScriptCore (WebKitGTK 2.52.6). ARM
   hardware is still untested.
10. **New edge cases** (6.1, 6.3, 10.1 item 12, question 1):
    - The flip between exact complements in custom colours.
    - The slightly more visible accepted class of cross-client sample differences: 0.26 % of random pairs move
      by more than ΔE 0.02 for a one-step sample change, against 0.05 % with K-M.
    - A stale tab's own strokes drift on that tab's screen.
    - A palette-continuity gate, which holds on all 741 palette pairs [ran].
11. **Smaller fixes.** The header gives the right HEAD (`2e30136`; production `06b3cfe`; engine identical). The op
    grows by 3 characters, not 2. `dryR/G/B` in hunk 6 is defined. `v3-vivid` must be confirmed on the owner's
    machine, and the lab gates on a GPU run. The bot rows in D7 and 6.3 are made precise. Appendix A4 gains Wet
    Wash wet. Appendix B gains items 7 to 10.

Not changed, after checking: the model (`KEEP`, `FLOOR`, the direction rule), the choice of seven presets, the
two-deploy rollout, the golden freeze and the append-only recording, and the decision to change no server, UI,
env or store. These hold up, and the measurements behind them reproduce.

### Verdict: **ready with noted risks**

The design is sound and its central claims reproduce on the real renderer:
- Oil, knife, acrylic, paint and gouache stop going grey: 0 to 2 % grey pixels after, in cases that were up to 100 % grey before.
- Blue + yellow is unchanged for paint, gouache and knife.
- Old strokes replay byte-identical, so every golden group keeps its hash.
- The colour math gives the same bits in every engine tested.
- The added cost is small.

The defects were all in the plan around the model, and each is now fixed in this text: a tables check that would
fail on another Node and invite a repainting regeneration, a layout that fails the repo's guard, a possible hang,
an unclamped hostile colour, under-reported cost, a test step on a fixed port, and dishonest or misspelt copy.
Remaining risks:

1. The look is **permanent** once deploy B ships: constants, tables, and rollback images from deploy A onward.
2. **ARM devices (iPad, phones) are untested** for bit equality. That relies on `Math.sqrt` being correctly
   rounded, which it is in practice but which the language does not require. The manual iPad digest check
   (10.4) is the gate.
3. **Exact complements in custom colours** flip quickly through mauve instead of going dark brown (6.3). The
   palette is unaffected, and a gate pins that.
4. **The accepted cross-client sample class** is slightly more visible: 0.26 % against 0.05 % of random pairs.
5. **Stale tabs and pre-deploy-A images** show vivid strokes unmixed until they reload or roll forward.
6. **Lab thresholds and `v3-vivid` were measured only on Linux software raster.** The owner's `--gpu` and
   `--golden` runs are required before deploy A.
