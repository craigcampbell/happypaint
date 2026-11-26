// Tolerance-based scanline flood fill operating on a layer's ImageData, and
// the fill op that shares it with the room.
//
// A fill reaches the room as ONE small op in document space:
//   { kind: "fill", v: 1, x, y, color, opacity, tolerance, box, n [, e] [, chain] }
//   (+ layerId, frameId)
// x, y: the tapped pixel, integer world px inside the 4000 x 2500 page;
// color: "#rrggbb"; opacity 0.05..1 and tolerance 0..1, 3 decimals;
// box: [x0, y0, w, h], the box the painter's fill covered (world px, holds
// x, y); n: how many pixels it filled; e: how many of them lie on the box's
// edges (the replay guard below); chain: 1 when the painter checked that
// this fill covers exactly the pixels of the fill just before it on the same
// layer (a recolour, see fillReplayPlan).
// The server never rasterises: it checks the op with normalizeFillOp and
// stores the canonical form. Every consumer (the painter, live peers, late
// joiners, spectators, the moderator view, film export, cold frames, trusted
// checkpoints) runs this same floodFill on its own raster of the op's layer at
// the same point in op order, so they all fill the same pixels, and NEVER
// outside the op's box: a fill whose outline has gone (a moderator hid it, the
// history cap trimmed it, the painter's own local Undo took it off one
// screen) can only fill its own box, never flood the page. And not even its
// box: a replay that would cover clearly more pixels than the painter's fill
// did, reaching the box's edges where the painter's did not (its outline is
// gone or broken), paints nothing (fillReplayGuard). Every consumer replays
// the same raster, so they all agree.
//
// No imports but the page size: the server (validation, server/checkpoints.js)
// and the checkpoint renderer load this file as it is (it is on the pinned
// renderer list, server/checkpointVersion.js).

import { CANVAS_WIDTH, CANVAS_HEIGHT } from "./layers.js";

export const FILL_OP_VERSION = 1;
// The studio's fill tolerance (the share of a channel's range a pixel may
// differ from the tapped one and still be filled).
export const FILL_TOLERANCE = 0.16;
// A fill never paints fainter than a stroke can (brushes.js clamps a stroke's
// commit alpha to 0.05..1 the same way). The opacity slider stops at 8%, so
// this only matters for a hand-made op: zero would turn a fill into an eraser.
const MIN_FILL_OPACITY = 0.05;

// How often a person may fill. Every fill runs on every client in the room,
// live and again on every join: a fill inside a shape costs ~10 ms, but one
// that floods the whole 4000 x 2500 page costs ~200-300 ms (headless Chrome on
// a desktop; more on a phone). So fills get their own token bucket on top of
// the ordinary op rate: a burst for a kid colouring in quickly, then two a
// second. The server keeps one per socket; the studio keeps a slightly
// stricter one, so a fill it shows on the painter's screen is never one the
// server then drops (the spare burst absorbs network jitter).
export const FILL_RATE_SERVER = Object.freeze({ perSec: 2, burst: 10 });
export const FILL_RATE_STUDIO = Object.freeze({ perSec: 1.6, burst: 8 });
// What one fill costs a replay budget, in stroke points (server/checkpoints.js
// counts a job's points against CHECKPOINT_JOB_MAX_POINTS). That budget is 4M
// points for a 45 s job, about 11 us a point; a fill that floods the whole
// page took ~235 ms in headless Chrome (scripts/fill-share-verify.mjs prints
// it), about 21,000 points' worth. Counted at the worst case, with a margin.
export const FILL_REPLAY_POINT_WEIGHT = 25000;

const HEX6 = /^#[0-9a-f]{6}$/i;
const HEX3 = /^#[0-9a-f]{3}$/i;

const round3 = (value) => Math.round(value * 1000) / 1000;

/**
 * The canonical fill op, or null when `op` is not a fill this version can
 * draw: not kind "fill" v1, a point that is not a finite number inside the
 * page, a colour that is not #rgb / #rrggbb, an opacity or tolerance that is
 * not a finite number, a box that is not whole numbers inside the page around
 * the point, a pixel count that does not fit the box. Only the drawing fields
 * are kept (the server adds back the layerId and frameId it has checked;
 * consumers read those from the op).
 */
export function normalizeFillOp(op) {
  if (!op || typeof op !== "object" || Array.isArray(op)) return null;
  if (op.kind !== "fill" || op.v !== FILL_OP_VERSION) return null;
  const { x, y, opacity, tolerance } = op;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const px = Math.round(x) || 0; // never -0
  const py = Math.round(y) || 0;
  if (px < 0 || py < 0 || px >= CANVAS_WIDTH || py >= CANVAS_HEIGHT) return null;
  let color = typeof op.color === "string" ? op.color : "";
  if (HEX3.test(color)) color = `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
  if (!HEX6.test(color)) return null;
  if (typeof opacity !== "number" || !Number.isFinite(opacity)) return null;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance)) return null;
  const box = normalizeFillBox(op.box, px, py);
  if (!box) return null;
  const n = op.n;
  if (!Number.isInteger(n) || n < 1 || n > box[2] * box[3]) return null;
  const fill = {
    kind: "fill",
    v: FILL_OP_VERSION,
    x: px,
    y: py,
    color: color.toLowerCase(),
    opacity: round3(Math.max(MIN_FILL_OPACITY, Math.min(1, opacity))),
    tolerance: round3(Math.max(0, Math.min(1, tolerance))),
    box,
    n,
  };
  // How many filled pixels lie on the box's edges (floodFill's `edge`; corners
  // count once per edge). Optional: a fill without it is guarded by its pixel
  // count alone (fillReplayGuard). One that cannot be right is dropped.
  const e = op.e;
  if (Number.isInteger(e) && e >= 0 && e <= 2 * (box[2] + box[3])) fill.e = e;
  if (op.chain === 1 || op.chain === true) fill.chain = 1;
  return fill;
}

// [x0, y0, w, h] in whole world px, inside the page, holding (px, py); or null.
function normalizeFillBox(box, px, py) {
  if (!Array.isArray(box) || box.length !== 4) return null;
  if (!box.every((value) => Number.isInteger(value))) return null;
  const [x0, y0, w, h] = box;
  if (x0 < 0 || y0 < 0 || w < 1 || h < 1 || x0 + w > CANVAS_WIDTH || y0 + h > CANVAS_HEIGHT) return null;
  if (px < x0 || py < y0 || px >= x0 + w || py >= y0 + h) return null;
  return [x0, y0, w, h];
}

// ---- What a room's fills cost to replay ---------------------------------------
//
// Every fill runs again on every join (and on every moderation rebuild), and
// what it costs is its box: a fill inside a petal is nearly free, one around
// the whole picture reads and walks the whole 4000 x 2500 layer (~0.25 s on a
// desktop, over a second on a slow phone). So a frame may hold at most
// FILL_PAGES_PER_FRAME whole pages' worth of fill boxes, and big fills (a box
// over SMALL_FILL_PAGES of the page, such as any fill of the background) may
// use only FILL_BIG_PAGES_PER_FRAME of them: the rest is kept for small fills,
// so colouring in shapes keeps working after a run of background recolours.
// A recolour (a chained fill, see fillReplayPlan) is free: a replay fills its
// pixels once, in the last colour.
export const FILL_PAGES_PER_FRAME = 8;
export const FILL_BIG_PAGES_PER_FRAME = 6;
export const SMALL_FILL_PAGES = 0.05; // a box of about 700 x 700 world px
// And a frame holds at most this many fill ops, recolours and hidden fills
// included, however small: each one is a flood on every join, and the room's
// history cap looks among a layer's fills for the ones poured into each
// stroke it trims (fix round 4, N1: ten thousand 1 px fills cost next to no
// pages but made every trim slow). A child colouring in a busy picture with
// a few tries per shape stays well under it.
export const FILL_OPS_PER_FRAME = 1000;
const PAGE_AREA = CANVAS_WIDTH * CANVAS_HEIGHT;
const EPSILON = 1e-9;

/** A fill's replay weight in whole pages (its box over the page). */
export function fillPageWeight(fill) {
  return (fill.box[2] * fill.box[3]) / PAGE_AREA;
}

/** What `fills` (canonical fill ops a replay floods) cost: { total, big } pages. */
export function fillFrameCost(fills) {
  let total = 0;
  let big = 0;
  for (const fill of fills) {
    const pages = fillPageWeight(fill);
    total += pages;
    if (pages > SMALL_FILL_PAGES) big += pages;
  }
  return { total, big };
}

/**
 * Whether a frame whose fills cost `cost` ({ total, big }, fillFrameCost; with
 * `fills`, the fill ops it holds) can take `more` fills too (`adding` fill ops
 * in all: `more`, the fills that cost pages, plus any recolours). When it
 * cannot, `reason` says what still works: "fill_cap" (big fills are used up;
 * a small fill still fits) or "fill_full" (not even a small fill fits until
 * the page is cleared or fills go: out of pages, or FILL_OPS_PER_FRAME fills).
 */
export function fillBudgetVerdict(cost, more, adding = more.length) {
  if ((cost.fills || 0) + adding > FILL_OPS_PER_FRAME) return { ok: false, reason: "fill_full" };
  if (!more.length) return { ok: true, reason: null }; // recolours only: they cost no pages
  const add = fillFrameCost(more);
  const total = cost.total + add.total;
  const big = cost.big + add.big;
  if (total <= FILL_PAGES_PER_FRAME + EPSILON && big <= FILL_BIG_PAGES_PER_FRAME + EPSILON) return { ok: true, reason: null };
  const smallStillFits = cost.total + SMALL_FILL_PAGES / 5 <= FILL_PAGES_PER_FRAME + EPSILON;
  return { ok: false, reason: smallStillFits ? "fill_cap" : "fill_full" };
}

/**
 * How a replay of `ops` (in op order) can skip recolours. A fill marked
 * `chain` whose layer's previous op is a fill with the same box and pixel
 * count covers exactly that fill's pixels (its painter checked), and a fill
 * SETS every pixel it covers, so only the last colour of such a run shows.
 * The replay then floods the first fill of the run once, in the last fill's
 * colour and opacity (forced: it must also set pixels that already had that
 * colour), and skips the rest.
 *
 * `layerKeyOf(op)` names the layer an op paints on (frame and layer, routed
 * exactly as the caller routes the op; null for an op that paints nothing).
 * Returns { skip: Set<op>, substitute: Map<op, op> } (empty for no chains).
 */
export function fillReplayPlan(ops, layerKeyOf) {
  const skip = new Set();
  const substitute = new Map();
  const last = new Map(); // layer key -> { op, fill, head } (fill/head null for any other op)
  for (const op of ops) {
    if (!op || typeof op !== "object") continue;
    const key = layerKeyOf(op);
    if (key == null) continue;
    if (op.kind !== "fill") {
      last.set(key, { op, fill: null, head: null });
      continue;
    }
    const fill = normalizeFillOp(op);
    if (!fill) continue; // skipped by every consumer: paints nothing
    const prev = last.get(key);
    if (fill.chain && prev && prev.fill && sameFillPixels(prev.fill, fill)) {
      const head = prev.head;
      skip.add(op);
      substitute.set(head.op, { ...head.op, color: fill.color, opacity: fill.opacity, force: true });
      last.set(key, { op, fill, head });
      continue;
    }
    last.set(key, { op, fill, head: { op } });
  }
  return { skip, substitute };
}

function sameFillPixels(a, b) {
  return a.n === b.n && a.box[0] === b.box[0] && a.box[1] === b.box[1] && a.box[2] === b.box[2] && a.box[3] === b.box[3];
}

// ---- The replay guard ---------------------------------------------------------
//
// A replay floods the op's box on its own raster of the layer. With the same
// ops under it that is exactly the painter's fill: n pixels, e of them on the
// box's edges. When the outline the fill was poured into has gone (hidden,
// trimmed by the history cap after or even before the fill was made, taken
// off one screen by its painter's local Undo) or lost a piece, the flood
// spills out through the gap and floods the box around it: a square of colour
// nobody drew. Such a replay covers clearly MORE pixels than n AND clearly
// more of the box's edges than e (the spill reaches the box's sides; the
// painter's fill only touched them where its outline did), and then the fill
// paints nothing. A fill whose region only grew INSIDE (a doodle the
// background fill flowed around is gone) covers more pixels but not more of
// the edges, and still paints, as the room decided in fix round 2. The slack
// covers the few pixels two browsers may draw differently along an outline.
// Every consumer replays the same raster with the same numbers, so every
// screen, joiner, export and checkpoint agrees.
// Measured on rings (test/fill-round3.test.mjs): an outline drawn half a pixel
// wider or narrower moves n by under 2% (4% on a ring 40 px across) and e by
// up to a third; a missing quarter of the ring adds 6% to n and doubles e or
// more. Both limits must be passed, so noise in one never refuses a fill.
const GUARD_AREA_SLACK = 0.02; // of n, plus GUARD_AREA_BOX of half the box's perimeter
const GUARD_AREA_BOX = 0.5;
const GUARD_EDGE_SLACK = 0.25; // of e, plus GUARD_EDGE_BOX of half the box's perimeter
const GUARD_EDGE_BOX = 0.1;
const GUARD_EDGE_PX = 8;

/**
 * The limits a replay of `fill` (canonical) on a canvas sx, sy times the page
 * may reach before it is refused: { maxN, maxEdge } in canvas px. A replay
 * over both paints nothing. maxEdge is -1 for a fill without `e` (its pixel
 * count alone decides).
 */
export function fillReplayGuard(fill, sx = 1, sy = 1) {
  const half = fill.box[2] * sx + fill.box[3] * sy;
  return {
    maxN: fill.n * sx * sy * (1 + GUARD_AREA_SLACK) + half * GUARD_AREA_BOX,
    maxEdge: Number.isInteger(fill.e) ? fill.e * ((sx + sy) / 2) * (1 + GUARD_EDGE_SLACK) + half * GUARD_EDGE_BOX + GUARD_EDGE_PX : -1,
  };
}

/**
 * Apply one fill op to a layer canvas whose size may differ from the page
 * (sx, sy: canvas px per world px). Floods only inside the op's box, and
 * nothing at all when its outline is gone (fillReplayGuard); an op this
 * version cannot read paints nothing. Returns the filled box in canvas px
 * (as floodFill), or false.
 */
export function applyFillOp(canvas, op, sx = 1, sy = 1, { keepMask = false } = {}) {
  const fill = normalizeFillOp(op);
  if (!fill || !canvas) return false;
  const [bx, by, bw, bh] = fill.box;
  const x0 = Math.floor(bx * sx);
  const y0 = Math.floor(by * sy);
  const clip = { x0, y0, w: Math.ceil((bx + bw) * sx) - x0, h: Math.ceil((by + bh) * sy) - y0 };
  return floodFill(canvas, fill.x * sx, fill.y * sy, fill.color, {
    tolerance: fill.tolerance,
    opacity: fill.opacity,
    clip,
    force: op.force === true,
    keepMask,
    guard: fillReplayGuard(fill, sx, sy),
  });
}

/**
 * Whether the region `next` (floodFill's result with keepMask) holds every
 * pixel of `prev` (an earlier result with keepMask, on the same canvas).
 * With equal pixel counts that makes them the same pixels.
 */
export function fillMaskCovers(next, prev) {
  if (!next?.mask || !prev?.mask) return false;
  const a = prev.mask;
  const b = next.mask;
  for (let row = prev.y0; row < prev.y0 + prev.h; row += 1) {
    const aRow = (row - a.y0) * a.w - a.x0;
    const bRow = (row - b.y0) * b.w - b.x0;
    if (row < b.y0 || row >= b.y0 + b.h) return false;
    for (let col = prev.x0; col < prev.x0 + prev.w; col += 1) {
      if (a.bits[aRow + col] && (col < b.x0 || col >= b.x0 + b.w || !b.bits[bRow + col])) return false;
    }
  }
  return true;
}

/**
 * A token bucket: `burst` fills at once, then `perSec`. `ready()` asks without
 * spending (the studio checks before it fills), `spend()` takes one token and
 * answers whether there was one.
 */
export function createFillBudget({ perSec, burst }) {
  let tokens = burst;
  let at = null;
  const refill = (now) => {
    if (at == null || now < at) {
      at = now;
      return;
    }
    tokens = Math.min(burst, tokens + ((now - at) / 1000) * perSec);
    at = now;
  };
  return {
    ready(now = Date.now()) {
      refill(now);
      return tokens >= 1;
    },
    spend(now = Date.now()) {
      refill(now);
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

function hexToRgba(hex) {
  let value = hex.replace("#", "");
  if (value.length === 3) {
    value = value
      .split("")
      .map((char) => char + char)
      .join("");
  }
  const int = parseInt(value, 16);
  return {
    r: (int >> 16) & 255,
    g: (int >> 8) & 255,
    b: int & 255,
    a: 255,
  };
}

// The first look is this many px either side of the tapped point (a
// 1024 x 1024 window, 1/10 of the page): most fills (a petal, a sleeve, a sky
// between two lines) end inside it, and then only the window is read and
// written instead of the whole 4000 x 2500 layer.
const FIRST_WINDOW_HALF = 512;
const NOTHING = 0; // the tapped pixel already has the fill colour
const ESCAPED = 1; // the region reached an edge of the window that is not the canvas's

// Flood fill `canvas` starting at (startX, startY) with `hexColor`.
// tolerance: 0..1 (mapped to a per-channel threshold). opacity: 0..1.
// Returns the filled box { x0, y0, w, h, n, edge } in canvas px (the wet-mix
// map's dirty-rect shape, plus n, the number of pixels filled, and edge, how
// many of them lie on the edges of the filled box, or of the clip when there
// is one; a corner counts once per edge), or false when nothing changed.
//
// What gets filled: the 4-connected run of pixels around the start whose
// ORIGINAL colour is within the tolerance of the start pixel's (squared RGBA
// distance <= 4 * (tolerance * 255)^2), and inside `clip` when one is given
// (canvas px { x0, y0, w, h }: the op's box; its edges are walls). Every
// pixel of it is SET to the fill colour at `opacity` alpha. A fill is shared
// with the room, so every client runs this on every fill, live and again on
// every join; it costs what the filled area costs, not the page:
//   - with a clip (every replay), it works inside the clip only;
//   - without one (the painter), it fills inside a window around the tapped
//     point first. If the region never reaches an edge of the window that is
//     not the canvas's own edge, it is the whole region (a path out of the
//     window would cross that edge), so the window is written back and that
//     is all; otherwise it starts again on the whole canvas. Either way the
//     same pixels are filled, on every client, whatever the window.
// `force` fills even when the tapped pixel already has the fill colour (a
// replay of a recolour run, fillReplayPlan). `keepMask` adds `mask`
// { x0, y0, w, bits } (canvas px; bits[i] = 1 for a filled pixel) to the
// result. `guard` { maxN, maxEdge } (fillReplayGuard) refuses a region over
// both limits: nothing is written and the answer is false. `firstWindowHalf`
// is only for tests.
export function floodFill(canvas, startX, startY, hexColor, { tolerance = 0.12, opacity = 1, firstWindowHalf = FIRST_WINDOW_HALF, clip = null, force = false, keepMask = false, guard = null } = {}) {
  const width = canvas.width;
  const height = canvas.height;
  const x = Math.round(startX);
  const y = Math.round(startY);

  // The area the fill may use: the canvas, cut down to the clip.
  const ax0 = clip ? Math.max(0, clip.x0) : 0;
  const ay0 = clip ? Math.max(0, clip.y0) : 0;
  const ax1 = clip ? Math.min(width, clip.x0 + clip.w) : width;
  const ay1 = clip ? Math.min(height, clip.y0 + clip.h) : height;
  if (x < ax0 || y < ay0 || x >= ax1 || y >= ay1) {
    return false;
  }

  const context = canvas.getContext("2d");
  const fill = hexToRgba(hexColor);
  const fillAlpha = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
  const threshold = Math.max(0, Math.min(1, tolerance)) * 255;

  for (const half of clip ? [Infinity] : [firstWindowHalf, Infinity]) {
    const x0 = Math.max(ax0, x - half);
    const y0 = Math.max(ay0, y - half);
    const x1 = Math.min(ax1, x + half + 1);
    const y1 = Math.min(ay1, y + half + 1);
    const image = context.getImageData(x0, y0, x1 - x0, y1 - y0);
    const open = { left: x0 > ax0, top: y0 > ay0, right: x1 < ax1, bottom: y1 < ay1 };
    const result = floodImage(image, x - x0, y - y0, fill, fillAlpha, threshold, open, force);
    if (result === NOTHING) {
      return false;
    }
    if (result === ESCAPED) {
      continue;
    }
    // The edges: the clip's (a replay: the op's box) or the region's own box
    // (the painter: what the op will carry as `e`).
    const edge = clip
      ? edgeCount(result.filled, image.width, 0, 0, image.width - 1, image.height - 1)
      : edgeCount(result.filled, image.width, result.minX, result.minY, result.minX + result.w - 1, result.minY + result.h - 1);
    if (guard && result.n > guard.maxN && edge > guard.maxEdge) {
      return false; // its outline is gone: nothing is written (the canvas is untouched)
    }
    // putImageData's dirty-rect overload writes only the filled bounding box
    // back to the canvas, leaving the rest of the (unmodified) buffer alone.
    context.putImageData(image, x0, y0, result.minX, result.minY, result.w, result.h);
    const box = { x0: x0 + result.minX, y0: y0 + result.minY, w: result.w, h: result.h, n: result.n, edge };
    if (keepMask) box.mask = { x0, y0, w: x1 - x0, h: y1 - y0, bits: result.filled };
    return box;
  }
  return false; // unreachable: the last pass has no open edge
}

// How many marked pixels lie on the four edges of the rectangle (x0, y0) -
// (x1, y1), inclusive, in a `width`-wide mark array (a corner counts once per
// edge it is on).
function edgeCount(marks, width, x0, y0, x1, y1) {
  let count = 0;
  const top = y0 * width;
  const bottom = y1 * width;
  for (let x = x0; x <= x1; x += 1) count += marks[top + x] + marks[bottom + x];
  for (let row = top; row <= bottom; row += width) count += marks[row + x0] + marks[row + x1];
  return count;
}

// The fill itself, on one ImageData (a window, or the whole canvas), in place.
// Works on a 32-bit view of the pixels with a flat stack of pixel indices and
// one filled-mark per pixel: nothing is allocated per span or per pixel.
// Returns NOTHING, ESCAPED (as soon as a filled span touches an `open` edge),
// or the filled box { minX, minY, w, h } inside the image, with n (pixels
// filled) and filled (the per-pixel marks).
function floodImage(image, x, y, fill, fillAlpha, threshold, open, force = false) {
  const { width, height, data } = image;
  const words = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const start = y * width + x;
  const startOffset = start * 4;
  const tr = data[startOffset];
  const tg = data[startOffset + 1];
  const tb = data[startOffset + 2];
  const ta = data[startOffset + 3];
  const targetWord = words[start];

  // No-op if the clicked pixel already matches the fill exactly.
  if (!force && tr === fill.r && tg === fill.g && tb === fill.b && ta === fillAlpha) {
    return NOTHING;
  }

  // The fill colour as one word in this machine's byte order.
  const fillWord = new Uint32Array(new Uint8Array([fill.r, fill.g, fill.b, fillAlpha]).buffer)[0];
  // Squared distance keeps the test cheap. threshold is 0..255 per channel.
  const limit = threshold * threshold * 4;
  // 1 = filled. A filled pixel is never tested again, so every test reads the
  // pixel's original colour.
  const filled = new Uint8Array(width * height);
  const matches = (index) => {
    if (filled[index]) return false;
    if (words[index] === targetWord) return true;
    const offset = index * 4;
    const dr = data[offset] - tr;
    const dg = data[offset + 1] - tg;
    const db = data[offset + 2] - tb;
    const da = data[offset + 3] - ta;
    return dr * dr + dg * dg + db * db + da * da <= limit;
  };

  let minX = x;
  let minY = y;
  let maxX = x;
  let maxY = y;
  let count = 0;
  const stack = [start];

  while (stack.length > 0) {
    const seed = stack.pop();
    if (filled[seed]) {
      continue; // a run seeded twice, already filled from its other seed
    }
    const row = (seed / width) | 0;
    const rowStart = row * width;
    const rowEnd = rowStart + width - 1;
    // Walk out to the span's ends.
    let left = seed;
    while (left > rowStart && matches(left - 1)) left -= 1;
    let right = seed;
    while (right < rowEnd && matches(right + 1)) right += 1;
    if ((open.left && left === rowStart) || (open.right && right === rowEnd)
      || (open.top && row === 0) || (open.bottom && row === height - 1)) {
      return ESCAPED; // the region may go on outside the window
    }

    for (let index = left; index <= right; index += 1) {
      filled[index] = 1;
      words[index] = fillWord;
    }
    count += right - left + 1;
    if (left - rowStart < minX) minX = left - rowStart;
    if (right - rowStart > maxX) maxX = right - rowStart;
    if (row < minY) minY = row;
    if (row > maxY) maxY = row;

    // One seed per run of matching pixels in the rows above and below.
    if (row > 0) {
      let inRun = false;
      for (let index = left - width; index <= right - width; index += 1) {
        if (matches(index)) {
          if (!inRun) {
            stack.push(index);
            inRun = true;
          }
        } else {
          inRun = false;
        }
      }
    }
    if (row < height - 1) {
      let inRun = false;
      for (let index = left + width; index <= right + width; index += 1) {
        if (matches(index)) {
          if (!inRun) {
            stack.push(index);
            inRun = true;
          }
        } else {
          inRun = false;
        }
      }
    }
  }

  return { minX, minY, w: maxX - minX + 1, h: maxY - minY + 1, n: count, filled };
}
