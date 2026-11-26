/* eslint-env node */
// Fill fix round 3, D2: the replay guard (src/utils/fill.js fillReplayGuard,
// applied by applyFillOp in every replay). A fill whose outline has gone, or
// lost a piece (the history cap trimmed it, even before the fill was made; a
// moderator hid it; the painter's own local Undo), paints nothing on a replay
// instead of a square of colour nobody drew, while a background fill whose
// doodles went still paints, and a drawing's small differences between
// browsers never refuse a fill.
//
//   node --test test/fill-guard.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { applyFillOp, fillReplayGuard, floodFill, normalizeFillOp } from "../src/utils/fill.js";

// ---- The replay guard -----------------------------------------------------------

// A tiny stand-in for a 2D canvas (the bytes floodFill reads and writes).
function fakeCanvas(width, height, paint = () => null) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const rgba = paint(x, y);
      if (rgba) data.set(rgba, (y * width + x) * 4);
    }
  }
  const context = {
    getImageData: (x, y, w, h) => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
      return { width: w, height: h, data: out };
    },
    putImageData: (image, dx, dy, sx, sy, sw, sh) => {
      for (let row = sy; row < sy + sh; row += 1) {
        for (let col = sx; col < sx + sw; col += 1) {
          const from = (row * image.width + col) * 4;
          data.set(image.data.subarray(from, from + 4), ((dy + row) * width + dx + col) * 4);
        }
      }
    },
  };
  return { width, height, data, getContext: () => context };
}

const INK = [30, 136, 229, 255];
const BLOB = [67, 160, 71, 255];
// A ring of radius r and thickness t around (cx, cy); `gap` leaves out the
// arc between those angles (radians), as when its first ops were trimmed.
const ring = (cx, cy, r, t, gap = null) => (x, y) => {
  const d = Math.hypot(x - cx, y - cy);
  if (Math.abs(d - r) > t / 2) return null;
  if (gap) {
    const a = (Math.atan2(y - cy, x - cx) + 2 * Math.PI) % (2 * Math.PI);
    if (a >= gap[0] && a <= gap[1]) return null;
  }
  return INK;
};
const both = (...paints) => (x, y) => paints.reduce((hit, paint) => hit || paint(x, y), null);
const painted = (canvas, rgb) => {
  let count = 0;
  for (let i = 0; i < canvas.data.length; i += 4) {
    if (canvas.data[i] === rgb[0] && canvas.data[i + 1] === rgb[1] && canvas.data[i + 2] === rgb[2] && canvas.data[i + 3] === 255) count += 1;
  }
  return count;
};
const RED = [255, 0, 0];

// The painter's fill: flood from (x, y), and the op it sends.
function paintersFill(canvas, x, y) {
  const box = floodFill(canvas, x, y, "#ff0000", { tolerance: 0.16, opacity: 1, keepMask: true });
  assert.ok(box, "the painter filled something");
  return normalizeFillOp({ kind: "fill", v: 1, x, y, color: "#ff0000", opacity: 1, tolerance: 0.16, box: [box.x0, box.y0, box.w, box.h], n: box.n, e: box.edge });
}

test("normalizeFillOp keeps the edge count e when it can be right, and drops it otherwise", () => {
  const base = { kind: "fill", v: 1, x: 120, y: 340, color: "#12ab9f", opacity: 1, tolerance: 0.16, box: [100, 300, 50, 60], n: 2400 };
  assert.equal(normalizeFillOp({ ...base, e: 0 }).e, 0);
  assert.equal(normalizeFillOp({ ...base, e: 220 }).e, 220, "at most every pixel on the four edges: 2 * (w + h)");
  for (const bad of [221, -1, 3.5, "12", null, Infinity]) assert.equal("e" in normalizeFillOp({ ...base, e: bad }), false, `e ${bad}`);
  assert.equal("e" in normalizeFillOp(base), false, "optional");
});

test("a replay of a fill with its outline in place paints exactly the painter's pixels", () => {
  const paint = ring(170, 170, 150, 4);
  const live = fakeCanvas(340, 340, paint);
  const op = paintersFill(live, 170, 170);
  assert.ok(op.n > 60000 && op.e > 0 && op.e < op.box[2], `n ${op.n}, e ${op.e}`);
  const replay = fakeCanvas(340, 340, paint);
  const box = applyFillOp(replay, op);
  assert.equal(box.n, op.n);
  assert.equal(box.edge, op.e, "the same raster gives the same edge count");
  assert.deepEqual(replay.data, live.data);
});

test("a replay whose outline is gone paints nothing: no square of colour nobody drew (D2)", () => {
  const live = fakeCanvas(340, 340, ring(170, 170, 150, 4));
  const op = paintersFill(live, 170, 170);
  // The whole ring is gone (hidden, or trimmed before or after the fill).
  const blank = fakeCanvas(340, 340);
  assert.equal(applyFillOp(blank, op), false);
  assert.equal(painted(blank, RED), 0);
  // A quarter of it is gone (its first ops trimmed): the flood spills to the box's corner.
  for (const gap of [[0, Math.PI / 2], [Math.PI, 1.2 * Math.PI], [1.6 * Math.PI, 1.75 * Math.PI]]) {
    const broken = fakeCanvas(340, 340, ring(170, 170, 150, 4, gap));
    assert.equal(applyFillOp(broken, op), false, `gap ${gap.map((a) => a.toFixed(2))}`);
    assert.equal(painted(broken, RED), 0);
  }
  // A fill without e is guarded by its pixel count alone.
  const { e, ...noEdge } = op;
  assert.ok(e > 0);
  const blank2 = fakeCanvas(340, 340);
  assert.equal(applyFillOp(blank2, noEdge), false);
  // The guard's numbers, scaled.
  const guard = fillReplayGuard(op, 0.5, 0.5);
  assert.ok(guard.maxN < op.n && guard.maxEdge < op.e);
});

test("a replay at half size follows the same rule", () => {
  const live = fakeCanvas(340, 340, ring(170, 170, 150, 4));
  const op = paintersFill(live, 170, 170);
  const half = fakeCanvas(170, 170, ring(85, 85, 75, 2));
  assert.ok(applyFillOp(half, op, 0.5, 0.5), "intact outline at half size: painted");
  const halfBlank = fakeCanvas(170, 170);
  assert.equal(applyFillOp(halfBlank, op, 0.5, 0.5), false, "no outline at half size: nothing");
});

test("small differences along the outline (another browser's anti-aliasing) still paint", () => {
  const live = fakeCanvas(340, 340, ring(170, 170, 150, 4));
  const op = paintersFill(live, 170, 170);
  for (const [r, t] of [[150, 3], [150, 5], [149.5, 4], [150.6, 4]]) {
    const other = fakeCanvas(340, 340, ring(170, 170, r, t));
    const box = applyFillOp(other, op);
    assert.ok(box && Math.abs(box.n - op.n) < 0.05 * op.n, `ring r ${r} t ${t}: painted (${box && box.n} vs ${op.n})`);
  }
});

test("a background fill whose doodles went still paints: it only grew inside (fix round 2's rule)", () => {
  // A page-wide background fill around a big blob and a ring.
  const blob = (x, y) => (Math.hypot(x - 60, y - 60) < 40 ? BLOB : null);
  const doodles = both(blob, ring(150, 100, 30, 4));
  const live = fakeCanvas(220, 170, doodles);
  const op = paintersFill(live, 5, 5);
  assert.deepEqual(op.box, [0, 0, 220, 170]);
  // The blob (14% of the page) and the ring are hidden: the fill covers their spots too.
  const gone = fakeCanvas(220, 170);
  const box = applyFillOp(gone, op);
  assert.ok(box && box.n > op.n * 1.1, "it grew well past n, and still painted");
  assert.equal(painted(gone, RED), 220 * 170);
  // Only the blob: the ring's inside stays out of it.
  const half = fakeCanvas(220, 170, ring(150, 100, 30, 4));
  assert.ok(applyFillOp(half, op));
});

test("a fill inside a rectangle keeps its pixels when the rectangle goes", () => {
  const rect = (x, y) => ((x === 20 || x === 120) && y >= 20 && y <= 90) || ((y === 20 || y === 90) && x >= 20 && x <= 120) ? INK : null;
  const live = fakeCanvas(160, 120, rect);
  const op = paintersFill(live, 60, 50);
  const gone = fakeCanvas(160, 120);
  const box = applyFillOp(gone, op);
  assert.ok(box, "the same region (it was its own box)");
  assert.equal(box.n, op.n);
});
