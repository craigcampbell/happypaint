// Tolerance-based scanline flood fill operating on a layer's ImageData, and
// the fill op that shares it with the room.
//
// A fill reaches the room as ONE small op in document space:
//   { kind: "fill", v: 1, x, y, color, opacity, tolerance }  (+ layerId, frameId)
// x, y: the tapped pixel, integer world px inside the 4000 x 2500 page;
// color: "#rrggbb"; opacity 0.05..1 and tolerance 0..1, 3 decimals.
// The server never rasterises: it checks the op with normalizeFillOp and
// stores the canonical form. Every consumer (the painter, live peers, late
// joiners, spectators, the moderator view, film export, cold frames, trusted
// checkpoints) runs this same floodFill on its own raster of the op's layer at
// the same point in op order, so they all fill the same pixels.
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
 * not a finite number. Only the drawing fields are kept (the server adds back
 * the layerId and frameId it has checked; consumers read those from the op).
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
  return {
    kind: "fill",
    v: FILL_OP_VERSION,
    x: px,
    y: py,
    color: color.toLowerCase(),
    opacity: round3(Math.max(MIN_FILL_OPACITY, Math.min(1, opacity))),
    tolerance: round3(Math.max(0, Math.min(1, tolerance))),
  };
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
// Returns the filled box { x0, y0, w, h } in canvas px (the wet-mix map's
// dirty-rect shape), or false when nothing changed.
//
// What gets filled: the 4-connected run of pixels around the start whose
// ORIGINAL colour is within the tolerance of the start pixel's (squared RGBA
// distance <= 4 * (tolerance * 255)^2). Every pixel of it is set to the fill
// colour at `opacity` alpha. A fill is shared with the room, so every client
// runs this on every fill, live and again on every join; it costs what the
// filled area costs, not the page:
//   - it fills inside a window around the tapped point first. If the region
//     never reaches an edge of the window that is not the canvas's own edge,
//     it is the whole region (a path out of the window would cross that
//     edge), so the window is written back and that is all;
//   - otherwise it starts again on the whole canvas. Either way the same
//     pixels are filled, on every client, whatever the window.
// `firstWindowHalf` is only for tests.
export function floodFill(canvas, startX, startY, hexColor, { tolerance = 0.12, opacity = 1, firstWindowHalf = FIRST_WINDOW_HALF } = {}) {
  const width = canvas.width;
  const height = canvas.height;
  const x = Math.round(startX);
  const y = Math.round(startY);

  if (x < 0 || y < 0 || x >= width || y >= height) {
    return false;
  }

  const context = canvas.getContext("2d");
  const fill = hexToRgba(hexColor);
  const fillAlpha = Math.round(Math.max(0, Math.min(1, opacity)) * 255);
  const threshold = Math.max(0, Math.min(1, tolerance)) * 255;

  for (const half of [firstWindowHalf, Infinity]) {
    const x0 = Math.max(0, x - half);
    const y0 = Math.max(0, y - half);
    const x1 = Math.min(width, x + half + 1);
    const y1 = Math.min(height, y + half + 1);
    const image = context.getImageData(x0, y0, x1 - x0, y1 - y0);
    const open = { left: x0 > 0, top: y0 > 0, right: x1 < width, bottom: y1 < height };
    const result = floodImage(image, x - x0, y - y0, fill, fillAlpha, threshold, open);
    if (result === NOTHING) {
      return false;
    }
    if (result === ESCAPED) {
      continue;
    }
    // putImageData's dirty-rect overload writes only the filled bounding box
    // back to the canvas, leaving the rest of the (unmodified) buffer alone.
    context.putImageData(image, x0, y0, result.minX, result.minY, result.w, result.h);
    return { x0: x0 + result.minX, y0: y0 + result.minY, w: result.w, h: result.h };
  }
  return false; // unreachable: the second pass has no open edge
}

// The fill itself, on one ImageData (a window, or the whole canvas), in place.
// Works on a 32-bit view of the pixels with a flat stack of pixel indices and
// one filled-mark per pixel: nothing is allocated per span or per pixel.
// Returns NOTHING, ESCAPED (as soon as a filled span touches an `open` edge),
// or the filled box { minX, minY, w, h } inside the image.
function floodImage(image, x, y, fill, fillAlpha, threshold, open) {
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
  if (tr === fill.r && tg === fill.g && tb === fill.b && ta === fillAlpha) {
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

  return { minX, minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
