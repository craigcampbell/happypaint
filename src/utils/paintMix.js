// "vivid" pigment mixing (dabs with mixModel "vivid").
//
// The Kubelka-Munk mix (pigment.js) decides HUE and LIGHTNESS, the way paint
// does (blue + yellow -> green, white tints, mixes darken a little). K-M's one
// failure is colorfulness: two paints that reflect in nearly disjoint bands
// (the palette's red and blue) absorb almost everything and mix to gray. So
// the vivid mix keeps the inputs' colorfulness: in OKLab, when the K-M result
// is less chromatic than a target set by the inputs' own chroma, it is pushed
// out to that target, keeping K-M's lightness. The target is
//   ct = cbar * KEEP * (FLOOR + (1 - FLOOR) * coherence)
// cbar = share-weighted mean chroma of what is being mixed; coherence =
// |share-weighted mean ab vector| / cbar (1 when every input has the same
// hue, 0 when the hues cancel exactly). Same hues keep ~KEEP of their chroma,
// complementary pairs keep FLOOR * KEEP: a rich brown, never gray. A mix K-M
// already keeps colorful (blue + yellow) comes out as the K-M bytes exactly.
//
// Determinism: everything here uses only + - * /, Math.sqrt, comparisons and
// literal tables (srgbTables.js). No Math.pow, Math.cbrt, Math.hypot, exp,
// log or trig, so every JS engine and version computes the same bits from
// the same samples (IEEE-754 basic operations and sqrt are correctly rounded).
//
// FROZEN once vivid strokes exist: KEEP, FLOOR, EPS, GAMUT_SLACK, the Newton
// and bisection step counts, the OKLab matrices and the tables. Every vivid
// op replays through these numbers forever; changing any of them repaints
// every vivid stroke ever saved. A retune is a new mixModel value.
//
// The OKLab matrices are Bjorn Ottosson's published OKLab definition (2020);
// the cube root and the sRGB companding are replaced by cbrtD and the tables.

import { LINEAR_MIDPOINTS as MID, SRGB_TO_LINEAR as LIN } from "./srgbTables";
import { linearToLatent } from "./pigment";

export const KEEP = 0.92;
export const FLOOR = 0.5;
const EPS = 1e-5;
// The published OKLab matrices are given to 10 digits, so an in-gamut color
// can come back a few 1e-7 outside [0, 1]; a strict test would then bisect
// primaries such as #00ff00 to #08ff06. 2e-4 in linear light is under 0.7 of
// one sRGB step at the dark end, and linearToByte clamps the rest.
const GAMUT_SLACK = 2e-4;

// Scratch, allocated once at load and ABOVE the dab-path markers (the lab's
// guard forbids typed-array allocation between them).
const SCR = new Float64Array(3); // oklabToLinear output
const LAB = new Float64Array(3); // vividize's K-M result in OKLab
const TL = new Float64Array(3); // tintKeepChroma's input in OKLab
const HL = new Float64Array(3); // labOf / tintLab's held color in OKLab
let heldR = 0;
let heldG = 0;
let heldB = 0;
// linearToByte's start index, derived from MID once at load (not a frozen
// table, it changes no result): BYTE_GUESS[j] = how many thresholds are
// <= j / 4096, i.e. the byte of the bucket's left edge. The narrowest MID
// step (0.000303, the dark end) is wider than a bucket (1 / 4096), so the
// scan from it takes at most one step. The search used to be a binary one
// (8 dependent compares, ~0.09 us); the byte is the same by construction.
const BYTE_GUESS_N = 4096;
const BYTE_GUESS = new Uint8Array(BYTE_GUESS_N);
for (let j = 0, k = 0; j < BYTE_GUESS_N; j++) {
  while (k < 255 && MID[k] <= j / BYTE_GUESS_N) k++;
  BYTE_GUESS[j] = k;
}

// DAB-PATH-BEGIN (scanned by scripts/brush-lab.mjs --guard: no allocation, no readback)

// Table index: an integer 0..255. Sampled bytes already are. A hostile color
// "rgb(999,0,0)" (parseColorRgb does not clamp rgb() channels) must read as
// 255, as pigment.js's sanitizeChannel does, not index past the table; NaN
// and negatives read as 0.
function ch(c) {
  return c >= 255 ? 255 : c > 0 ? c | 0 : 0;
}

/** sRGB bytes -> K-M latent through the literal table (no Math.pow anywhere). */
export function bytesToLatent(r, g, b, out) {
  return linearToLatent(LIN[ch(r)], LIN[ch(g)], LIN[ch(b)], out);
}

/**
 * Deterministic cube root: range-reduce by exact powers of 8, then a fixed 5
 * Newton steps. 0, NaN, denormal dust and +-Infinity / absurd magnitudes give
 * 0, so the reduction loops always end (within 1e-30 < |x| < 1e30 each runs
 * at most 34 times).
 */
export function cbrtD(x) {
  if (!((x > 1e-30 && x < 1e30) || (x < -1e-30 && x > -1e30))) return 0;
  let neg = false;
  if (x < 0) {
    neg = true;
    x = -x;
  }
  let s = 1;
  while (x < 0.125) {
    x *= 8; // exact powers of two
    s *= 0.5;
  }
  while (x >= 1) {
    x *= 0.125;
    s *= 2;
  }
  let y = 0.5 + 0.5 * x; // cbrt maps [0.125, 1) onto [0.5, 1)
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  y = (2 * y + x / (y * y)) / 3;
  return neg ? -y * s : y * s;
}

/**
 * Linear light -> sRGB byte: how many of the k + 0.5 thresholds are <= x
 * (exact, pow-free). x * 4096 is exact (a power of two), so the bucket's left
 * edge is <= x and the scan only moves up; MID[254] > x stops it.
 */
export function linearToByte(x) {
  if (!(x > MID[0])) return 0; // also NaN
  if (x >= MID[254]) return 255;
  let n = BYTE_GUESS[(x * BYTE_GUESS_N) | 0];
  while (MID[n] <= x) n++;
  return n;
}

/** Linear RGB -> OKLab, written into out[0..2]. */
export function linearToOklab(lr, lg, lb, out) {
  const l = cbrtD(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = cbrtD(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = cbrtD(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  out[0] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return out;
}

/** sRGB bytes -> OKLab through the literal table (channels clamped like bytesToLatent). */
export function byteToOklab(r, g, b, out) {
  return linearToOklab(LIN[ch(r)], LIN[ch(g)], LIN[ch(b)], out);
}

// OKLab -> linear RGB into SCR.
function oklabToLinear(L, a, b) {
  const l = L + 0.3963377774 * a + 0.2158037573 * b;
  const m = L - 0.1055613458 * a - 0.0638541728 * b;
  const s = L - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l * l * l;
  const m3 = m * m * m;
  const s3 = s * s * s;
  SCR[0] = 4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  SCR[1] = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  SCR[2] = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
}

// Every SCR channel inside [-GAMUT_SLACK, 1 + GAMUT_SLACK].
function inGamut() {
  const lo = -GAMUT_SLACK;
  const hi = 1 + GAMUT_SLACK;
  return SCR[0] >= lo && SCR[0] <= hi && SCR[1] >= lo && SCR[1] <= hi && SCR[2] >= lo && SCR[2] <= hi;
}

/**
 * The vivid step. (lr, lg, lb) = the K-M mix in linear light (pigment.js
 * latentToLinear, NOT companded). (va, vb) = share-weighted mean OKLab a, b
 * of the inputs, cbar = their share-weighted mean chroma. Writes integer sRGB
 * into out[0..2]. Returns 1 when the chroma was lifted, 0 when the K-M bytes
 * were kept (then out is EXACTLY the clamped, companded K-M result).
 */
export function vividize(lr, lg, lb, va, vb, cbar, out) {
  linearToOklab(lr, lg, lb, LAB);
  const L = LAB[0];
  const am = LAB[1];
  const bm = LAB[2];
  const cm = Math.sqrt(am * am + bm * bm);
  let ct = 0;
  if (cbar > EPS && L > 0 && L < 1) {
    let coh = Math.sqrt(va * va + vb * vb) / cbar;
    if (coh > 1) coh = 1;
    ct = cbar * KEEP * (FLOOR + (1 - FLOOR) * coh);
  }
  if (cm < ct) {
    // Direction: K-M's own hue, trusted in proportion to how much chroma it
    // kept (r = cm / ct), plus the inputs' mean hue for the rest. When K-M
    // collapsed to gray (red + blue) the inputs' mean hue decides; when K-M
    // kept a usable hue (purple + yellow -> ochre) K-M decides.
    const r = cm / ct;
    const vn = Math.sqrt(va * va + vb * vb);
    let da = 0;
    let db = 0;
    if (cm > EPS) {
      da = (am / cm) * r;
      db = (bm / cm) * r;
    }
    if (vn > EPS) {
      da += (va / vn) * (1 - r);
      db += (vb / vn) * (1 - r);
    }
    const dn = Math.sqrt(da * da + db * db);
    if (dn > EPS) {
      const a = (da / dn) * ct;
      const b = (db / dn) * ct;
      let k = 1;
      oklabToLinear(L, a, b);
      if (!inGamut()) {
        // Keep L and the hue, shrink the chroma: 10 bisection steps.
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 10; i++) {
          const mid = (lo + hi) * 0.5;
          oklabToLinear(L, a * mid, b * mid);
          if (inGamut()) lo = mid;
          else hi = mid;
        }
        k = lo;
        oklabToLinear(L, a * k, b * k);
      }
      if (k * ct > cm) {
        out[0] = linearToByte(SCR[0]);
        out[1] = linearToByte(SCR[1]);
        out[2] = linearToByte(SCR[2]);
        return 1;
      }
      // The lifted hue fits the gamut worse than K-M's own: never end up
      // LESS colorful than plain K-M, fall through to the K-M bytes.
    }
  }
  out[0] = linearToByte(lr);
  out[1] = linearToByte(lg);
  out[2] = linearToByte(lb);
  return 0;
}

// Shared by tintKeepChroma and tintLab: lightness moved by `amount`, a and b
// kept, gamut-mapped by the 10-step chroma bisection; returns "rgb(r,g,b)".
function tintFromLab(L, a, b, amount) {
  L += amount >= 0 ? (1 - L) * amount : L * amount;
  oklabToLinear(L, a, b);
  if (!inGamut()) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) * 0.5;
      oklabToLinear(L, a * mid, b * mid);
      if (inGamut()) lo = mid;
      else hi = mid;
    }
    oklabToLinear(L, a * lo, b * lo);
  }
  return "rgb(" + linearToByte(SCR[0]) + "," + linearToByte(SCR[1]) + "," + linearToByte(SCR[2]) + ")";
}

/**
 * Chroma-keeping lightness tint for bristle ribbons (vivid strokes): OKLab L
 * moves toward 1 (amount > 0) or 0 (amount < 0) by the same proportion
 * shiftLightness uses per sRGB channel, a and b are kept (gamut-mapped), and
 * the result is the "rgb(r,g,b)" string the ribbons consume. amount === 0
 * returns the input exactly. Runs per bristle at stroke start and per bristle
 * per 5-bit color-bucket change, never per dab.
 */
export function tintKeepChroma(r, g, b, amount) {
  if (amount === 0) return "rgb(" + r + "," + g + "," + b + ")";
  byteToOklab(r, g, b, TL);
  return tintFromLab(TL[0], TL[1], TL[2], amount);
}

/**
 * The same tint split in two, same bits as tintKeepChroma(r, g, b, amount):
 * labOf(r, g, b) once per color (bucket change), then tintLab(amount) per
 * lane, which saves the three cbrtD per lane. tintLab always tints the color
 * the last labOf call held.
 */
export function labOf(r, g, b) {
  heldR = r;
  heldG = g;
  heldB = b;
  byteToOklab(r, g, b, HL);
}
export function tintLab(amount) {
  if (amount === 0) return "rgb(" + heldR + "," + heldG + "," + heldB + ")";
  return tintFromLab(HL[0], HL[1], HL[2], amount);
}

// DAB-PATH-END

/**
 * A two-color vivid mix of sRGB bytes (tests, the lab, any future preview):
 * share `s` of b by the carried statistics, K-M weight `t` (the renderer maps
 * a share to t with kmShareToT). Exact at s <= 0, s >= 1 and a === b.
 * `km` = pigment.js's { mixLatent, latentToLinear, LATENT_SIZE }. Allocates
 * its scratch once per mixer.
 */
export function makePairMixer(km) {
  const la = new Float64Array(km.LATENT_SIZE);
  const lb = new Float64Array(km.LATENT_SIZE);
  const lo = new Float64Array(km.LATENT_SIZE);
  const A = new Float64Array(3);
  const B = new Float64Array(3);
  const LINO = new Float64Array(3);
  return (ar, ag, ab, br, bg, bb, s, t, out) => {
    if (s <= 0 || (ar === br && ag === bg && ab === bb)) {
      out[0] = ar;
      out[1] = ag;
      out[2] = ab;
      return 0;
    }
    if (s >= 1) {
      out[0] = br;
      out[1] = bg;
      out[2] = bb;
      return 0;
    }
    bytesToLatent(ar, ag, ab, la);
    bytesToLatent(br, bg, bb, lb);
    km.mixLatent(la, lb, t, lo);
    km.latentToLinear(lo, LINO);
    byteToOklab(ar, ag, ab, A);
    byteToOklab(br, bg, bb, B);
    const ca = Math.sqrt(A[1] * A[1] + A[2] * A[2]);
    const cb = Math.sqrt(B[1] * B[1] + B[2] * B[2]);
    const va = A[1] + (B[1] - A[1]) * s;
    const vb = A[2] + (B[2] - A[2]) * s;
    return vividize(LINO[0], LINO[1], LINO[2], va, vb, ca + (cb - ca) * s, out);
  };
}
