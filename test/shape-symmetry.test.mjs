// Line, Rectangle and Ellipse in a symmetry room (bugfix spec step 13) and the
// zero-length shape rule (step 14). Pixels in a real browser:
// scripts/view-and-shapes-verify.mjs.
import assert from "node:assert/strict";
import test from "node:test";

import { createGrid, markOp, opBounds, PAINT, FREE, CELL, GRID_W } from "../server/botCanvas.js";
import { contentOf } from "../src/utils/liveCrop.js";
import {
  SHAPE_TAP_SLOP_PX,
  SHAPE_TAP_SLOP_TOUCH_PX,
  drawShapeSymmetric,
  isZeroLengthShape,
  symmetryCopyMatrix,
} from "../src/utils/shapes.js";
import { normalizeSymmetry, transformSymmetryPoint } from "../src/utils/symmetry.js";

const W = 4000;
const H = 2500;
const apply = (m, p) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const near = (a, b, eps = 1e-9) => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

test("each copy's matrix is the map transformSymmetryPoint applies (mirror, quad, radial 2..8)", () => {
  const modes = [
    { mode: "mirror" },
    { mode: "quad" },
    ...[2, 3, 4, 5, 6, 7, 8].map((copies) => ({ mode: "radial", copies })),
  ];
  const points = [{ x: 0, y: 0 }, { x: 123.5, y: 2400 }, { x: 3999, y: 7 }, { x: 2000, y: 1250 }, { x: -50, y: 3000 }];
  for (const value of modes) {
    const sym = normalizeSymmetry(value);
    for (let i = 0; i < sym.copies; i += 1) {
      const m = symmetryCopyMatrix(sym, i, W, H);
      for (const p of points) {
        assert.ok(near(apply(m, p), transformSymmetryPoint(p, sym, i, W, H), 1e-6), `${sym.mode}/${sym.copies} copy ${i} at ${JSON.stringify(p)}`);
      }
    }
  }
  assert.deepEqual(symmetryCopyMatrix("none", 0, W, H), [1, 0, 0, 1, 0, 0]);
});

// A context that records what is drawn, through its current transform.
function recorder() {
  const calls = [];
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const mul = (a, b) => [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  const ctx = {
    save() { stack.push(m); },
    restore() { m = stack.pop(); },
    transform(...t) { m = mul(m, t); },
    beginPath() {},
    moveTo(x, y) { calls.push(["moveTo", apply(m, { x, y })]); },
    lineTo(x, y) { calls.push(["lineTo", apply(m, { x, y })]); },
    stroke() { calls.push(["stroke"]); },
    fill() { calls.push(["fill"]); },
    strokeRect(x, y, w, h) { calls.push(["rect", apply(m, { x, y }), apply(m, { x: x + w, y: y + h })]); },
    fillRect(x, y, w, h) { calls.push(["fillRect", apply(m, { x, y }), apply(m, { x: x + w, y: y + h })]); },
    ellipse(cx, cy) { calls.push(["ellipse", apply(m, { x: cx, y: cy })]); },
  };
  return { ctx, calls, depth: () => stack.length };
}

test("drawShapeSymmetric draws one shape per copy, where the copies go; none = one shape", () => {
  const start = { x: 400, y: 300 };
  const end = { x: 900, y: 700 };
  let r = recorder();
  drawShapeSymmetric(r.ctx, "line", start, end, { size: 8 }, W, H);
  assert.equal(r.calls.filter((c) => c[0] === "stroke").length, 1);

  r = recorder();
  drawShapeSymmetric(r.ctx, "line", start, end, { size: 8, symmetry: { mode: "quad", copies: 4 } }, W, H);
  const moves = r.calls.filter((c) => c[0] === "moveTo").map((c) => c[1]);
  const sym = normalizeSymmetry("quad");
  assert.equal(moves.length, 4);
  for (let i = 0; i < 4; i += 1) assert.ok(near(moves[i], transformSymmetryPoint(start, sym, i, W, H)));
  assert.equal(r.depth(), 0, "every save is restored");

  r = recorder();
  drawShapeSymmetric(r.ctx, "ellipse", start, end, { size: 8, symmetry: { mode: "radial", copies: 6 } }, W, H);
  const centres = r.calls.filter((c) => c[0] === "ellipse").map((c) => c[1]);
  assert.equal(centres.length, 6);
  const radial = normalizeSymmetry({ mode: "radial", copies: 6 });
  for (let i = 0; i < 6; i += 1) assert.ok(near(centres[i], transformSymmetryPoint({ x: 650, y: 500 }, radial, i, W, H), 1e-6));

  // Junk symmetry fails closed to one copy.
  r = recorder();
  drawShapeSymmetric(r.ctx, "rect", start, end, { size: 8, symmetry: { mode: "bogus" } }, W, H);
  assert.equal(r.calls.filter((c) => c[0] === "rect").length, 1);
});

test("the paint bots' grid marks every copy of a symmetric shape (and its bounds hold them all)", () => {
  const shape = { kind: "shape", tool: "rect", start: { x: 400, y: 300 }, end: { x: 700, y: 500 }, opts: { size: 10 } };
  const plain = createGrid();
  markOp(plain, shape);
  const quad = createGrid();
  markOp(quad, { ...shape, opts: { size: 10, symmetry: { mode: "quad", copies: 4 } } });
  const cellAt = (grid, x, y) => grid.cells[Math.floor(y / CELL) * GRID_W + Math.floor(x / CELL)];
  for (const [x, y] of [[550, 400], [W - 550, 400], [550, H - 400], [W - 550, H - 400]]) {
    assert.equal(cellAt(quad, x, y), PAINT, `quad copy at ${x},${y}`);
  }
  assert.equal(cellAt(plain, W - 550, 400), FREE, "without symmetry only the shape itself");
  assert.equal(cellAt(quad, 2000, 1250), FREE, "the copies, not the whole box around them");
  const b = opBounds({ ...shape, opts: { size: 10, symmetry: { mode: "quad", copies: 4 } } });
  assert.ok(b.x0 <= 400 && b.y0 <= 300 && b.x1 >= W - 400 && b.y1 >= H - 300, JSON.stringify(b));
  // A radial copy is turned: the grid holds the turned rectangle's corners
  // (on an 8:5 page some turned copies fall off it and paint nothing).
  const radial = createGrid();
  markOp(radial, { ...shape, start: { x: 1400, y: 900 }, end: { x: 1700, y: 1100 }, opts: { size: 10, symmetry: { mode: "radial", copies: 8 } } });
  const sym = normalizeSymmetry({ mode: "radial", copies: 8 });
  let checked = 0;
  for (let i = 0; i < 8; i += 1) {
    for (const corner of [{ x: 1400, y: 900 }, { x: 1700, y: 1100 }, { x: 1400, y: 1100 }, { x: 1700, y: 900 }]) {
      const p = transformSymmetryPoint(corner, sym, i, W, H);
      if (p.x < 0 || p.y < 0 || p.x >= W || p.y >= H) continue;
      checked += 1;
      assert.equal(cellAt(radial, p.x, p.y), PAINT, `radial copy ${i} corner ${JSON.stringify(p)}`);
    }
  }
  assert.equal(checked, 32, "this shape's copies all fall on the page");
});

test("the live view frames every copy of a symmetric shape, turned corners included", () => {
  const rect = { kind: "shape", tool: "rect", start: { x: 400, y: 300 }, end: { x: 700, y: 500 }, opts: { size: 10, symmetry: { mode: "radial", copies: 8 } } };
  const box = contentOf([rect]);
  const sym = normalizeSymmetry({ mode: "radial", copies: 8 });
  for (let i = 0; i < 8; i += 1) {
    for (const corner of [{ x: 400, y: 500 }, { x: 700, y: 300 }]) {
      const p = transformSymmetryPoint(corner, sym, i, W, H);
      assert.ok(p.x >= box.x0 && p.x <= box.x1 && p.y >= box.y0 && p.y <= box.y1, `copy ${i} corner ${JSON.stringify(p)} in ${JSON.stringify(box)}`);
    }
  }
  // A line is framed by its two ends.
  assert.deepEqual(contentOf([{ kind: "shape", tool: "line", start: { x: 100, y: 200 }, end: { x: 300, y: 400 }, opts: { size: 10, symmetry: "mirror" } }]),
    { x0: 95, y0: 195, x1: 3905, y1: 405 });
});

test("a tap is not a shape: under the slop on screen, mouse and pen tighter than a finger", () => {
  const p = { x: 1000, y: 1000 };
  assert.equal(isZeroLengthShape(p, p, 1.9, "mouse"), true);
  assert.equal(isZeroLengthShape(p, { x: 1000.5, y: 1000 }, 1.9, "mouse"), true); // 0.95 CSS px
  assert.equal(isZeroLengthShape(p, { x: 1000, y: 1002 }, 1.9, "mouse"), false); // 3.8 CSS px
  assert.equal(isZeroLengthShape(p, { x: 1000, y: 1002 }, 1.9, "touch"), true);
  assert.equal(isZeroLengthShape(p, { x: 1000, y: 1004 }, 1.9, "touch"), false); // 7.6 CSS px
  // Zoomed far out a short screen drag spans many document px: still a tap.
  assert.equal(isZeroLengthShape(p, { x: 1010, y: 1000 }, 0.1, "pen"), true);
  assert.equal(isZeroLengthShape(p, { x: 1000, y: 1000 + 1 }, 8, "pen"), false);
  assert.equal(isZeroLengthShape(null, p, 1, "mouse"), true);
  assert.equal(isZeroLengthShape(p, { x: NaN, y: 0 }, 1, "mouse"), true);
  assert.ok(SHAPE_TAP_SLOP_PX < SHAPE_TAP_SLOP_TOUCH_PX);
});
