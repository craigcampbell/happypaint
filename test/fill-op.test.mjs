/* eslint-env node */
// The fill op (bugfix spec step 7): a fill is shared with the room as one op
// in document space, { kind: "fill", v: 1, x, y, color, opacity, tolerance,
// box, n [, chain] },
// and every consumer floods its own raster of the op's layer from that point.
// These are the pure parts: the normalizer the server and every client run,
// the fill budgets, the flood fill's dirty box, the paint bots' grid, the
// trusted-checkpoint prefix rules and the renderer's pinned module list.
//
//   node --test test/fill-op.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  FILL_BIG_PAGES_PER_FRAME,
  FILL_OP_VERSION,
  FILL_PAGES_PER_FRAME,
  FILL_RATE_SERVER,
  FILL_RATE_STUDIO,
  FILL_REPLAY_POINT_WEIGHT,
  FILL_TOLERANCE,
  applyFillOp,
  SMALL_FILL_PAGES,
  createFillBudget,
  fillBudgetVerdict,
  fillFrameCost,
  fillMaskCovers,
  fillPageWeight,
  fillReplayPlan,
  floodFill,
  normalizeFillOp,
} from "../src/utils/fill.js";
import { fillDependents, scanFills } from "../server/fillDeps.js";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../src/utils/layers.js";
import { FREE, GRID_H, GRID_W, PAGE_H, PAGE_W, PAINT, createGrid, markOp, opBounds } from "../server/botCanvas.js";
import { createCheckpointService } from "../server/checkpoints.js";
import { CHECKPOINT_RENDERER_FILES } from "../server/checkpointVersion.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const good = { kind: "fill", v: 1, x: 120, y: 340, color: "#12ab9f", opacity: 0.86, tolerance: 0.16, box: [100, 300, 50, 60], n: 2400 };

test("normalizeFillOp keeps exactly the drawing fields, canonicalised", () => {
  assert.equal(FILL_OP_VERSION, 1);
  assert.deepEqual(normalizeFillOp(good), good);
  // Rounded point, lower-case six-digit colour, 3-decimal numbers.
  assert.deepEqual(
    normalizeFillOp({ ...good, x: 12.4, y: 99.6, color: "#ABC", opacity: 0.861234, tolerance: 0.1666, box: [0, 90, 20, 20], n: 7 }),
    { kind: "fill", v: 1, x: 12, y: 100, color: "#aabbcc", opacity: 0.861, tolerance: 0.167, box: [0, 90, 20, 20], n: 7 },
  );
  // A recolour claim is kept as 1 (true reads as 1); anything else is dropped.
  assert.equal(normalizeFillOp({ ...good, chain: true }).chain, 1);
  assert.equal(normalizeFillOp({ ...good, chain: 1 }).chain, 1);
  assert.equal("chain" in normalizeFillOp({ ...good, chain: "yes" }), false);
  assert.equal("force" in normalizeFillOp({ ...good, force: true }), false, "force is a replay's own flag, never stored");
  // Everything that is not a drawing field goes (the server adds back the
  // layerId and frameId it has checked itself).
  const stripped = normalizeFillOp({
    ...good, strokeId: "s1", points: [{ x: 1, y: 1 }], settings: { brush: "marker" }, dataUrl: "data:image/png;base64,AAAA",
    userId: "u1", opId: 9, layerId: "L1", frameId: "f1", end: true,
  });
  assert.deepEqual(Object.keys(stripped).sort(), ["box", "color", "kind", "n", "opacity", "tolerance", "v", "x", "y"]);
});

test("normalizeFillOp clamps opacity (never an erasing fill) and tolerance", () => {
  assert.equal(normalizeFillOp({ ...good, opacity: 0 }).opacity, 0.05);
  assert.equal(normalizeFillOp({ ...good, opacity: -3 }).opacity, 0.05);
  assert.equal(normalizeFillOp({ ...good, opacity: 7 }).opacity, 1);
  assert.equal(normalizeFillOp({ ...good, tolerance: -1 }).tolerance, 0);
  assert.equal(normalizeFillOp({ ...good, tolerance: 9 }).tolerance, 1);
  // The studio's own lowest opacity (the slider stops at 8%) passes as it is.
  assert.equal(normalizeFillOp({ ...good, opacity: 0.08 }).opacity, 0.08);
});

test("normalizeFillOp refuses what no consumer can draw", () => {
  const bad = [
    null, undefined, 5, "fill", [good],
    { ...good, kind: "draw" }, { ...good, kind: "Fill" },
    { ...good, v: undefined }, { ...good, v: 2 }, { ...good, v: "1" }, { ...good, v: 0 },
    { ...good, x: "12" }, { ...good, y: null }, { ...good, x: NaN }, { ...good, y: Infinity }, { ...good, x: undefined },
    { ...good, x: -0.6 }, { ...good, y: -1 }, { ...good, x: CANVAS_WIDTH }, { ...good, y: CANVAS_HEIGHT }, { ...good, x: CANVAS_WIDTH - 0.4 },
    { ...good, color: "red" }, { ...good, color: "#12345" }, { ...good, color: "#gggggg" }, { ...good, color: " #112233" },
    { ...good, color: "#1122334" }, { ...good, color: "rgb(1,2,3)" }, { ...good, color: null }, { ...good, color: 0x112233 },
    { ...good, opacity: "1" }, { ...good, opacity: NaN }, { ...good, opacity: undefined },
    { ...good, tolerance: "0.2" }, { ...good, tolerance: Infinity }, { ...good, tolerance: null },
    // The box: whole numbers, inside the page, around the point; n fits it.
    { ...good, box: undefined }, { ...good, box: [100, 300, 50] }, { ...good, box: [100.5, 300, 50, 60] },
    { ...good, box: [100, 300, 0, 60] }, { ...good, box: [-1, 300, 50, 60] }, { ...good, box: [3990, 300, 11, 60] },
    { ...good, box: [0, 2490, 10, 11] }, { ...good, box: [121, 300, 50, 60] }, { ...good, box: [100, 341, 50, 60] },
    { ...good, box: [70, 300, 50, 60] }, { ...good, box: "100,300,50,60" },
    { ...good, n: undefined }, { ...good, n: 0 }, { ...good, n: 3001 }, { ...good, n: 12.5 }, { ...good, n: "5" },
  ];
  for (const op of bad) assert.equal(normalizeFillOp(op), null, JSON.stringify(op));
  // The last pixel of the page is still the page.
  const corner = [CANVAS_WIDTH - 10, CANVAS_HEIGHT - 10, 10, 10];
  assert.deepEqual(normalizeFillOp({ ...good, x: CANVAS_WIDTH - 0.6, y: CANVAS_HEIGHT - 1, box: corner, n: 100 }), { ...good, x: CANVAS_WIDTH - 1, y: CANVAS_HEIGHT - 1, box: corner, n: 100 });
  assert.deepEqual(normalizeFillOp({ ...good, x: -0.4, y: 0, box: [0, 0, 5, 5], n: 25 }), { ...good, x: 0, y: 0, box: [0, 0, 5, 5], n: 25 });
});

test("the studio's tolerance is the one it always used", () => {
  assert.equal(FILL_TOLERANCE, 0.16);
});

test("a fill budget gives its burst, then its rate, and ready() spends nothing", () => {
  const budget = createFillBudget({ perSec: 2, burst: 3 });
  const t0 = 1_000_000;
  assert.equal(budget.ready(t0), true);
  assert.equal(budget.ready(t0), true);
  for (let i = 0; i < 3; i += 1) assert.equal(budget.spend(t0), true, `burst fill ${i + 1}`);
  assert.equal(budget.ready(t0), false);
  assert.equal(budget.spend(t0), false);
  assert.equal(budget.spend(t0 + 400), false, "0.8 of a token after 400 ms");
  assert.equal(budget.spend(t0 + 500), true, "one token after 500 ms at 2 per second");
  assert.equal(budget.spend(t0 + 500), false);
  // It never stores more than its burst, and a clock going backwards gives nothing.
  assert.equal(budget.ready(t0 + 60_000), true);
  for (let i = 0; i < 3; i += 1) assert.equal(budget.spend(t0 + 60_000), true);
  assert.equal(budget.spend(t0 + 60_000), false);
  assert.equal(budget.spend(t0 + 59_000), false);
});

test("every fill the studio's budget lets through, the server's budget accepts too, despite jitter", () => {
  assert.ok(FILL_RATE_STUDIO.perSec < FILL_RATE_SERVER.perSec && FILL_RATE_STUDIO.burst < FILL_RATE_SERVER.burst);
  // A seeded random walk of taps: bursts of quick taps and pauses. The wire
  // keeps order, each fill takes 20 to 170 ms to arrive.
  let seed = 12345;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let run = 0; run < 200; run += 1) {
    const studio = createFillBudget(FILL_RATE_STUDIO);
    const server = createFillBudget(FILL_RATE_SERVER);
    let t = 5_000_000;
    let arrival = 0;
    for (let tap = 0; tap < 120; tap += 1) {
      t += rand() < 0.7 ? rand() * 120 : rand() * 3000;
      if (!studio.ready(t)) continue;
      studio.spend(t);
      arrival = Math.max(arrival, t + 20 + rand() * 150);
      assert.equal(server.spend(arrival), true, `run ${run}, tap ${tap}: the server dropped a fill the studio showed`);
    }
  }
});

// A tiny stand-in for a 2D canvas: the RGBA bytes floodFill reads and writes,
// with the sub-rectangle getImageData / dirty-rect putImageData it uses.
function fakeCanvas(width, height, paint = () => null) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const rgba = paint(x, y);
      if (rgba) data.set(rgba, (y * width + x) * 4);
    }
  }
  const reads = [];
  const puts = [];
  const context = {
    getImageData: (x, y, w, h) => {
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height, `read ${[x, y, w, h]}`);
      reads.push([x, y, w, h]);
      const out = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row += 1) out.set(data.subarray(((y + row) * width + x) * 4, ((y + row) * width + x + w) * 4), row * w * 4);
      return { width: w, height: h, data: out };
    },
    putImageData: (image, dx, dy, sx, sy, sw, sh) => {
      puts.push([dx + sx, dy + sy, sw, sh]);
      for (let row = sy; row < sy + sh; row += 1) {
        for (let col = sx; col < sx + sw; col += 1) {
          const from = (row * image.width + col) * 4;
          data.set(image.data.subarray(from, from + 4), ((dy + row) * width + dx + col) * 4);
        }
      }
    },
  };
  return { width, height, data, reads, puts, getContext: () => context };
}

test("floodFill answers with the box it filled, or false", () => {
  // A 20 x 10 sheet with an opaque black wall at x = 10.
  const canvas = fakeCanvas(20, 10, (x) => (x === 10 ? [0, 0, 0, 255] : null));
  const box = floodFill(canvas, 2.4, 2.6, "#ff8000", { tolerance: 0.16, opacity: 0.5 });
  // edge: the filled pixels on the box's four edges (corners once per edge).
  assert.deepEqual(box, { x0: 0, y0: 0, w: 10, h: 10, n: 100, edge: 40 });
  assert.deepEqual(canvas.puts, [[0, 0, 10, 10]]);
  assert.deepEqual([...canvas.data.subarray(0, 4)], [255, 128, 0, 128]);
  assert.deepEqual([...canvas.data.subarray(10 * 4, 10 * 4 + 4)], [0, 0, 0, 255], "the wall is untouched");
  assert.deepEqual([...canvas.data.subarray(11 * 4, 11 * 4 + 4)], [0, 0, 0, 0], "beyond the wall is untouched");
  // The tapped pixel already has exactly this colour: nothing changes.
  assert.equal(floodFill(canvas, 1, 1, "#ff8000", { tolerance: 0.16, opacity: 128 / 255 }), false);
  // Off the canvas: nothing.
  assert.equal(floodFill(canvas, -1, 3, "#ff8000"), false);
  assert.equal(floodFill(canvas, 20, 3, "#ff8000"), false);
  assert.equal(canvas.puts.length, 1);
});

test("a small fill reads and writes only a window around the tap, not the page", () => {
  // A 3000 x 2000 sheet with a closed 41 x 41 box drawn around (1500, 1000).
  const wall = (x, y) => (Math.abs(x - 1500) === 20 && Math.abs(y - 1000) <= 20) || (Math.abs(y - 1000) === 20 && Math.abs(x - 1500) <= 20);
  const canvas = fakeCanvas(3000, 2000, (x, y) => (wall(x, y) ? [0, 0, 0, 255] : null));
  assert.deepEqual(floodFill(canvas, 1500, 1000, "#3366cc", { tolerance: 0.16, opacity: 1 }), { x0: 1481, y0: 981, w: 39, h: 39, n: 39 * 39, edge: 4 * 39 });
  assert.deepEqual(canvas.reads, [[988, 488, 1025, 1025]], "one 1025 x 1025 window");
  assert.deepEqual(canvas.puts, [[1481, 981, 39, 39]]);
  // Outside the box the region reaches the window's edge: the fill starts
  // again on the whole canvas, and fills all of it but the box.
  const box = floodFill(canvas, 100, 100, "#cc6633", { tolerance: 0.16, opacity: 1 });
  assert.deepEqual(box, { x0: 0, y0: 0, w: 3000, h: 2000, n: 3000 * 2000 - 41 * 41, edge: 2 * (3000 + 2000) });
  assert.deepEqual(canvas.reads.slice(1), [[0, 0, 613, 613], [0, 0, 3000, 2000]]);
});

// The plain definition of a fill: breadth-first over the 4-connected pixels
// whose original colour is within the tolerance of the tapped pixel's.
function referenceFill(width, height, source, x, y, rgba, tolerance) {
  const data = source.slice();
  const at = (y * width + x) * 4;
  const target = [...source.subarray(at, at + 4)];
  if (target.every((value, i) => value === rgba[i])) return { data, box: false };
  const limit = (tolerance * 255) ** 2 * 4;
  const near = (i) => {
    let sum = 0;
    for (let c = 0; c < 4; c += 1) sum += (source[i * 4 + c] - target[c]) ** 2;
    return sum <= limit;
  };
  const seen = new Uint8Array(width * height);
  const queue = [y * width + x];
  seen[queue[0]] = 1;
  let minX = x;
  let minY = y;
  let maxX = x;
  let maxY = y;
  let n = 0;
  while (queue.length) {
    const i = queue.shift();
    n += 1;
    data.set(rgba, i * 4);
    const px = i % width;
    const py = (i / width) | 0;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
    for (const [nx, ny] of [[px - 1, py], [px + 1, py], [px, py - 1], [px, py + 1]]) {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const n = ny * width + nx;
      if (!seen[n] && near(n)) {
        seen[n] = 1;
        queue.push(n);
      }
    }
  }
  // How many filled pixels lie on the box's four edges (a corner once per edge).
  let edge = 0;
  for (let px = minX; px <= maxX; px += 1) edge += seen[minY * width + px] + seen[maxY * width + px];
  for (let py = minY; py <= maxY; py += 1) edge += seen[py * width + minX] + seen[py * width + maxX];
  return { data, box: { x0: minX, y0: minY, w: maxX - minX + 1, h: maxY - minY + 1, n, edge } };
}

test("floodFill fills exactly the reference region, whatever its first window", () => {
  let seed = 99;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  // Transparent paper, faint near-transparent specks (inside the tolerance),
  // walls, and a coloured patch.
  const palette = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [12, 10, 9, 14], [0, 0, 0, 255], [200, 30, 30, 255]];
  for (let run = 0; run < 60; run += 1) {
    const width = 20 + Math.floor(rand() * 40);
    const height = 15 + Math.floor(rand() * 30);
    const wallChance = 0.15 + rand() * 0.35;
    const cells = Array.from({ length: width * height }, () => (rand() < wallChance ? palette[4 + Math.floor(rand() * 2)] : palette[Math.floor(rand() * 4)]));
    const source = new Uint8ClampedArray(width * height * 4);
    cells.forEach((rgba, i) => source.set(rgba, i * 4));
    const x = Math.floor(rand() * width);
    const y = Math.floor(rand() * height);
    const tolerance = [0, 0.05, 0.16, 0.6][run % 4];
    const opacity = [1, 0.5, 0.08][run % 3];
    const fillRgba = [51, 102, 204, Math.round(opacity * 255)];
    const expected = referenceFill(width, height, source, x, y, fillRgba, tolerance);
    for (const firstWindowHalf of [1, 2, 3, 7, Infinity]) {
      const canvas = fakeCanvas(width, height);
      canvas.data.set(source);
      const box = floodFill(canvas, x, y, "#3366cc", { tolerance, opacity, firstWindowHalf });
      assert.deepEqual(box, expected.box, `run ${run}, window ${firstWindowHalf}: box`);
      assert.deepEqual(canvas.data, expected.data, `run ${run}, window ${firstWindowHalf}: pixels`);
    }
  }
});

test("the paint bots count a fill as paint over its box only, without going blind", () => {
  const grid = createGrid();
  // A fill near a corner: only the cells of its box are paint.
  markOp(grid, { ...good, x: 3950, y: 2450, box: [3900, 2400, 100, 100], n: 9000, layerId: "L0", userId: "u1", opId: 4 });
  assert.equal(grid.blind, false, "a fill is paint the grid can place, not an op it cannot read");
  assert.equal(grid.cells.length, GRID_W * GRID_H);
  assert.equal(grid.cells[0], FREE, "the far corner stays free");
  assert.ok(grid.cells.filter((cell) => cell === FREE).length > GRID_W * GRID_H * 0.95, "almost the whole page stays free");
  assert.equal(grid.cells[GRID_W * GRID_H - 1], PAINT, "the fill's own corner is paint");
  // Its bounds (what a bot stroke yields to) are its box.
  assert.deepEqual(opBounds({ ...good, x: 3950, y: 2450, box: [3900, 2400, 100, 100] }), { x0: 3900, y0: 2400, x1: PAGE_W, y1: PAGE_H });
  // A fill without a readable box (the server never stores one) is still paint
  // over the whole page: it only ever marks more, never frees a cell.
  const other = createGrid();
  markOp(other, { kind: "fill", v: 9, x: "?", color: 3 });
  assert.equal(other.blind, false);
  assert.equal(other.cells.some((cell) => cell === FREE), false);
});

test("a fill replay never floods outside the op's box (its outline gone)", () => {
  // A 30 x 20 sheet, empty: the outline the painter filled inside is gone.
  const canvas = fakeCanvas(30, 20);
  const op = { ...good, x: 12, y: 8, box: [10, 5, 6, 7], n: 42, color: "#ff0000", opacity: 1 };
  const box = applyFillOp(canvas, op);
  assert.deepEqual({ x0: box.x0, y0: box.y0, w: box.w, h: box.h, n: box.n }, { x0: 10, y0: 5, w: 6, h: 7, n: 42 });
  let painted = 0;
  for (let i = 0; i < 30 * 20; i += 1) if (canvas.data[i * 4 + 3]) painted += 1;
  assert.equal(painted, 42, "only the box");
  assert.deepEqual(canvas.reads, [[10, 5, 6, 7]], "it reads only the box");
  // With the outline in place the clip changes nothing: same pixels as an unclipped fill.
  const wall = (x, y) => (x === 9 || x === 16) && y >= 4 && y <= 12 || (y === 4 || y === 12) && x >= 9 && x <= 16;
  const a = fakeCanvas(30, 20, (x, y) => (wall(x, y) ? [0, 0, 0, 255] : null));
  const b = fakeCanvas(30, 20, (x, y) => (wall(x, y) ? [0, 0, 0, 255] : null));
  const free = floodFill(a, 12, 8, "#ff0000", { tolerance: 0.16, opacity: 1 });
  applyFillOp(b, { ...op, box: [free.x0, free.y0, free.w, free.h], n: free.n });
  assert.deepEqual(a.data, b.data);
  // Scaled down (a half-size target): the box scales too.
  const half = fakeCanvas(15, 10);
  applyFillOp(half, op, 0.5, 0.5);
  assert.deepEqual(half.reads, [[5, 2, 3, 4]]);
  // force: fills even where the tapped pixel already has the fill colour.
  const same = fakeCanvas(4, 4, () => [255, 0, 0, 255]);
  assert.equal(applyFillOp(same, { ...good, x: 1, y: 1, box: [0, 0, 4, 4], n: 16, color: "#ff0000", opacity: 1 }), false);
  assert.equal(applyFillOp(same, { ...good, x: 1, y: 1, box: [0, 0, 4, 4], n: 16, color: "#ff0000", opacity: 1, force: true }).n, 16);
});

test("fillMaskCovers tells a recolour of exactly the same pixels", () => {
  const wall = (x, y) => x === 10 || y === 10;
  const canvas = fakeCanvas(20, 20, (x, y) => (wall(x, y) ? [0, 0, 0, 255] : null));
  const first = floodFill(canvas, 3, 3, "#ff0000", { tolerance: 0.16, opacity: 1, keepMask: true });
  const second = floodFill(canvas, 7, 2, "#00ff00", { tolerance: 0.16, opacity: 1, keepMask: true });
  assert.equal(second.n, first.n);
  assert.equal(fillMaskCovers(second, first), true);
  const elsewhere = floodFill(canvas, 15, 15, "#0000ff", { tolerance: 0.16, opacity: 1, keepMask: true });
  assert.equal(fillMaskCovers(elsewhere, first), false);
});

test("a run of recolours replays as one fill with the same pixels as the whole run", () => {
  // Outline, fill A, recolour B (chain), recolour C (chain): the plan fills A
  // once in C's colour and skips B and C, and the pixels match the full run.
  const wall = (x, y) => (x === 4 || x === 25) && y >= 3 && y <= 16 || (y === 3 || y === 16) && x >= 4 && x <= 25;
  const make = () => fakeCanvas(30, 20, (x, y) => (wall(x, y) ? [0, 0, 0, 255] : [250, 250, 250, 255]));
  const live = make();
  const a = floodFill(live, 10, 10, "#ff0000", { tolerance: 0.16, opacity: 1, keepMask: true });
  const b = floodFill(live, 12, 8, "#00ff00", { tolerance: 0.16, opacity: 0.5, keepMask: true });
  const c = floodFill(live, 20, 12, "#fafafa", { tolerance: 0.16, opacity: 1, keepMask: true });
  assert.equal(fillMaskCovers(b, a) && fillMaskCovers(c, b), true);
  const box = [a.x0, a.y0, a.w, a.h];
  const ops = [
    { ...good, x: 10, y: 10, color: "#ff0000", opacity: 1, box, n: a.n, layerId: "L0", opId: 1 },
    { ...good, x: 12, y: 8, color: "#00ff00", opacity: 0.5, box, n: b.n, chain: 1, layerId: "L0", opId: 2 },
    { ...good, x: 20, y: 12, color: "#fafafa", opacity: 1, box, n: c.n, chain: 1, layerId: "L0", opId: 3 },
  ];
  const plan = fillReplayPlan(ops, (op) => op.layerId);
  assert.deepEqual([...plan.skip].map((op) => op.opId), [2, 3]);
  const head = plan.substitute.get(ops[0]);
  assert.equal(head.color, "#fafafa");
  assert.equal(head.force, true, "the last colour is the paper's own: it must still be set");
  const replay = make();
  applyFillOp(replay, head);
  assert.deepEqual(replay.data, live.data, "one flood gives the run's pixels");
  // Anything else on that layer between two fills breaks the run; another layer does not.
  const between = [ops[0], { kind: "draw", strokeId: "s", layerId: "L0", points: [] }, ops[1]];
  assert.equal(fillReplayPlan(between, (op) => op.layerId).skip.size, 0);
  const otherLayer = [ops[0], { kind: "draw", strokeId: "s", layerId: "L1", points: [] }, ops[1]];
  assert.equal(fillReplayPlan(otherLayer, (op) => op.layerId).skip.size, 1);
  // A chain claim that does not match the fill before it (box or count) is an ordinary fill.
  assert.equal(fillReplayPlan([ops[0], { ...ops[1], n: a.n - 1 }], (op) => op.layerId).skip.size, 0);
  assert.equal(fillReplayPlan([ops[0], { ...ops[1], box: [a.x0, a.y0, a.w - 1, a.h] }], (op) => op.layerId).skip.size, 0);
  // A frame holds FILL_PAGES_PER_FRAME pages' worth of boxes.
  assert.equal(fillPageWeight({ box: [0, 0, PAGE_W, PAGE_H] }), 1);
  assert.ok(FILL_PAGES_PER_FRAME >= 4 && FILL_PAGES_PER_FRAME <= 16);
});

test("big fills use part of a frame's fill budget; small fills keep working after them (fix round 2, D3)", () => {
  const page = { box: [0, 0, PAGE_W, PAGE_H] };
  const petal = { box: [100, 100, 200, 200] }; // 0.004 pages
  const pages = (count, fill) => Array.from({ length: count }, () => fill);
  assert.ok(FILL_BIG_PAGES_PER_FRAME < FILL_PAGES_PER_FRAME, "room is kept for small fills");
  assert.ok(fillPageWeight({ box: [0, 0, 700, 700] }) <= SMALL_FILL_PAGES, "a 700 x 700 box is small");
  assert.deepEqual(fillFrameCost([page, petal]), { total: 1.004, big: 1 });
  // Big fills: up to FILL_BIG_PAGES_PER_FRAME.
  const bigFull = fillFrameCost(pages(FILL_BIG_PAGES_PER_FRAME, page));
  assert.equal(fillBudgetVerdict(fillFrameCost(pages(FILL_BIG_PAGES_PER_FRAME - 1, page)), [page]).ok, true);
  assert.deepEqual(fillBudgetVerdict(bigFull, [page]), { ok: false, reason: "fill_cap" }, "the next big fill is refused, saying small fills still work");
  // ...and small fills still fit then, up to FILL_PAGES_PER_FRAME in all.
  assert.equal(fillBudgetVerdict(bigFull, [petal]).ok, true);
  const smallRoom = (FILL_PAGES_PER_FRAME - FILL_BIG_PAGES_PER_FRAME) / fillPageWeight(petal);
  const full = fillFrameCost([...pages(FILL_BIG_PAGES_PER_FRAME, page), ...pages(Math.floor(smallRoom), petal)]);
  assert.deepEqual(fillBudgetVerdict(full, [petal]), { ok: false, reason: "fill_full" }, "when nothing fits, the reply says so");
  // Small fills alone may use the whole budget (800 boxes of 0.01 pages: under
  // FILL_OPS_PER_FRAME fill ops, which fix round 4 added).
  assert.equal(fillBudgetVerdict(fillFrameCost([]), pages(FILL_PAGES_PER_FRAME * 100, { box: [0, 0, 400, 250] })).ok, true);
  // Copies (a duplicated layer) are counted together.
  assert.equal(fillBudgetVerdict(fillFrameCost(pages(4, page)), pages(4, page)).ok, false);
});

test("the fills leaning on a gone op: same layer, after it, its box inside the op's box", () => {
  const outline = { kind: "shape", tool: "rect", start: { x: 100, y: 100 }, end: { x: 300, y: 300 }, opts: { size: 8 }, layerId: "L0", opId: 1, userId: "u" };
  const inside = { ...good, x: 200, y: 200, box: [105, 105, 191, 191], n: 191 * 191, layerId: "L0", opId: 2 };
  const far = { ...good, x: 3000, y: 2000, box: [2900, 1900, 50, 50], n: 2500, layerId: "L0", opId: 3 };
  const otherLayer = { ...good, x: 200, y: 200, box: [105, 105, 191, 191], n: 191 * 191, layerId: "L1", opId: 4 };
  const onTheFill = { ...good, x: 150, y: 150, box: [120, 120, 60, 60], n: 3600, layerId: "L0", opId: 5 };
  const before = { ...good, x: 200, y: 200, box: [105, 105, 191, 191], n: 191 * 191, layerId: "L0", opId: 0 };
  // A background fill around the outline: the outline lies inside ITS box.
  const background = { ...good, x: 10, y: 10, box: [0, 0, PAGE_W, PAGE_H], n: PAGE_W * PAGE_H - 200 * 200, layerId: "L0", opId: 6 };
  const history = [before, outline, inside, far, otherLayer, onTheFill, background];
  const key = (op) => op.layerId;
  const gone = fillDependents([history], (op) => op.opId === 1, key);
  assert.deepEqual([...gone.keys()].sort(), [2, 5], "the fills inside the outline go; the background fill around it stays");
  assert.deepEqual([...gone.get(5)], [1], "each names the op it leans on");
  // A gone fill takes no other fill with it (the background recoloured later stays).
  assert.equal(fillDependents([history], (op) => op.opId === 2, key).size, 0);
  // A stroke counts as a whole: a ring drawn as several ops encloses the fill
  // even though no single op of it does, and any one of its ops going takes it.
  const ring = Array.from({ length: 13 }, (_, i) => {
    const angle = (i / 12) * Math.PI * 2;
    return { x: 1000 + Math.cos(angle) * 200, y: 1000 + Math.sin(angle) * 200 };
  });
  const settings = { brush: "marker", size: 10, color: "#000" };
  const strokeOps = [0, 1, 2, 3].map((part) => ({
    kind: "draw", strokeId: "s", userId: "u", opId: 10 + part, layerId: "L0",
    points: ring.slice(part * 3, part * 3 + 4), ...(part === 0 ? { settings } : {}), ...(part === 3 ? { end: true } : {}),
  }));
  const inRing = { ...good, x: 1000, y: 1000, box: [810, 810, 381, 381], n: 100000, layerId: "L0", opId: 20 };
  const besideRing = { ...good, x: 1300, y: 1000, box: [1215, 700, 300, 600], n: 90000, layerId: "L0", opId: 21 };
  const pageAround = { ...good, x: 5, y: 5, box: [0, 0, PAGE_W, PAGE_H], n: 9000000, layerId: "L0", opId: 22 };
  const strokeHistory = [...strokeOps, inRing, besideRing, pageAround];
  for (const part of [10, 11, 12, 13]) {
    assert.deepEqual([...fillDependents([strokeHistory], (op) => op.opId === part, key).keys()], [20], `stroke op ${part}`);
  }
  // A fill made before any op of the stroke went is not taken by a later op going.
  const midStroke = [strokeOps[0], strokeOps[1], { ...inRing, opId: 30 }, strokeOps[2], strokeOps[3]];
  assert.equal(fillDependents([midStroke], (op) => op.opId === 13, key).size, 0);
  // Symmetry: each copy is an outline of its own; the space between two
  // mirrored doodles is not inside either.
  const mirrored = { kind: "shape", tool: "ellipse", start: { x: 400, y: 400 }, end: { x: 800, y: 800 }, opts: { size: 6, symmetry: "mirror" }, layerId: "L0", opId: 40, userId: "u" };
  const inCopy = { ...good, x: 3400, y: 600, box: [3210, 410, 380, 380], n: 100000, layerId: "L0", opId: 41 };
  const between = { ...good, x: 2000, y: 600, box: [1000, 500, 2000, 200], n: 300000, layerId: "L0", opId: 42 };
  assert.deepEqual([...fillDependents([[mirrored, inCopy, between]], (op) => op.opId === 40, key).keys()], [41]);
  // Several lists walk as one (a trim's cut-off ops, then the history that stays).
  assert.deepEqual([...fillDependents([[outline], [inside, far, background]], (op) => op === outline, key).keys()], [2]);
  // The quick look: how many fills, and whether one is on the layers asked about.
  assert.deepEqual(scanFills([outline, far, otherLayer], new Set(["L2"]), key), { fills: 2, onLayers: false });
  assert.deepEqual(scanFills([outline, far, otherLayer], new Set(["L1"]), key), { fills: 2, onLayers: true });
  assert.deepEqual(scanFills([outline], new Set(["L0"]), key), { fills: 0, onLayers: false });
});

// Trusted checkpoints: a stub worker, the same as test/checkpoint-prefix-guard.test.mjs.
const stubWorkerFactory = () => ({
  available: true,
  reason: null,
  submit: () => new Promise(() => {}),
  stats: () => ({ submitted: 0 }),
  close: async () => {},
});
const draw = (userId, strokeId, opId, points = 2) => ({
  kind: "draw", strokeId, userId, opId, end: true,
  points: Array.from({ length: points }, (_, i) => ({ x: i, y: i })),
  settings: { brush: "marker", color: "#112233", size: 24, opacity: 1, seed: 1 },
});
const fill = (userId, opId, extra = {}) => ({ ...good, userId, opId, layerId: "L0", ...extra });
function service(history, config = {}) {
  const room = {
    code: "TF", history, historyGen: 0, hiddenGen: 0, hiddenOpIds: new Set(), opSeq: history.length,
    frames: [{ id: "f0", sceneId: "s0", layers: [{ id: "L0", visible: true, opacity: 1 }] }],
    scenes: [{ id: "s0" }], animationEnabled: false,
  };
  const svc = createCheckpointService({
    rooms: new Map([["TF", room]]),
    config: {
      enabled: true, minOps: 3, rebuildTail: 400, tailMax: 800, maxEntries: 4, maxBytes: 64 * 1024 * 1024,
      jobMaxOps: 1000, jobMaxPoints: 100000, jobMaxBytes: 16 * 1024 * 1024,
      jobTimeoutMs: 5000, serveMaxBytes: 8 * 1024 * 1024, buildBudgetMs: 8,
      workerFactory: stubWorkerFactory, ...config,
    },
    visibleHistory: (r) => r.history,
    opIndexOf: (h, id) => h.findIndex((o) => (o.opId || 0) === id),
    catchup: {},
    sendReliable: () => {},
  });
  return { room, svc };
}

test("a trusted checkpoint may cut past a fill the renderer can read", async () => {
  const { room, svc } = service([draw("u1", "s1", 1), fill("u1", 2), draw("u1", "s2", 3), fill("u2", 4)]);
  const sel = await svc.selectPrefix(room);
  assert.ok(sel.ops, "a prefix exists");
  assert.equal(sel.throughOpId, 4, "both fills are inside it");
});

test("a fill no client can read ends the prefix, like any unknown op", async () => {
  const { room, svc } = service([draw("u1", "s1", 1), draw("u1", "s2", 2), fill("u1", 3, { v: 2 }), draw("u1", "s3", 4)]);
  const sel = await svc.selectPrefix(room);
  assert.equal(sel.throughOpId, 2);
});

test("each fill counts FILL_REPLAY_POINT_WEIGHT against the job's point budget", async () => {
  assert.ok(FILL_REPLAY_POINT_WEIGHT >= 1000);
  const budget = FILL_REPLAY_POINT_WEIGHT * 2 + 10;
  // Two fills and a short stroke fit; the third fill does not.
  const { room, svc } = service([fill("u1", 1), draw("u1", "s1", 2), fill("u1", 3), fill("u1", 4), draw("u1", "s2", 5)], { jobMaxPoints: budget });
  const sel = await svc.selectPrefix(room);
  assert.equal(sel.throughOpId, 3, "the cut is before the fill that goes over the budget");
});

test("the checkpoint renderer's pinned module list holds every module it imports", () => {
  assert.ok(CHECKPOINT_RENDERER_FILES.includes("src/utils/fill.js"));
  const listed = new Set(CHECKPOINT_RENDERER_FILES);
  for (const file of CHECKPOINT_RENDERER_FILES) {
    const source = readFileSync(join(ROOT, file), "utf8");
    for (const match of source.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+["'](\.{1,2}\/[^"']+)["']/gm)) {
      let target = normalize(join(dirname(file), match[1])).replaceAll("\\", "/");
      if (!target.endsWith(".js")) target += ".js";
      assert.ok(listed.has(target), `${file} imports ${match[1]}, which the renderer cannot load (add it to CHECKPOINT_RENDERER_FILES)`);
    }
  }
});
