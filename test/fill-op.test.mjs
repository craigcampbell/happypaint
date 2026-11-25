/* eslint-env node */
// The fill op (bugfix spec step 7): a fill is shared with the room as one op
// in document space, { kind: "fill", v: 1, x, y, color, opacity, tolerance },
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
  FILL_OP_VERSION,
  FILL_RATE_SERVER,
  FILL_RATE_STUDIO,
  FILL_REPLAY_POINT_WEIGHT,
  FILL_TOLERANCE,
  createFillBudget,
  floodFill,
  normalizeFillOp,
} from "../src/utils/fill.js";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../src/utils/layers.js";
import { FREE, GRID_H, GRID_W, PAGE_H, PAGE_W, PAINT, createGrid, markOp, opBounds } from "../server/botCanvas.js";
import { createCheckpointService } from "../server/checkpoints.js";
import { CHECKPOINT_RENDERER_FILES } from "../server/checkpointVersion.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const good = { kind: "fill", v: 1, x: 120, y: 340, color: "#12ab9f", opacity: 0.86, tolerance: 0.16 };

test("normalizeFillOp keeps exactly the drawing fields, canonicalised", () => {
  assert.equal(FILL_OP_VERSION, 1);
  assert.deepEqual(normalizeFillOp(good), good);
  // Rounded point, lower-case six-digit colour, 3-decimal numbers.
  assert.deepEqual(
    normalizeFillOp({ ...good, x: 12.4, y: 99.6, color: "#ABC", opacity: 0.861234, tolerance: 0.1666 }),
    { kind: "fill", v: 1, x: 12, y: 100, color: "#aabbcc", opacity: 0.861, tolerance: 0.167 },
  );
  // Everything that is not a drawing field goes (the server adds back the
  // layerId and frameId it has checked itself).
  const stripped = normalizeFillOp({
    ...good, strokeId: "s1", points: [{ x: 1, y: 1 }], settings: { brush: "marker" }, dataUrl: "data:image/png;base64,AAAA",
    userId: "u1", opId: 9, layerId: "L1", frameId: "f1", end: true,
  });
  assert.deepEqual(Object.keys(stripped).sort(), ["color", "kind", "opacity", "tolerance", "v", "x", "y"]);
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
  ];
  for (const op of bad) assert.equal(normalizeFillOp(op), null, JSON.stringify(op));
  // The last pixel of the page is still the page.
  assert.deepEqual(normalizeFillOp({ ...good, x: CANVAS_WIDTH - 0.6, y: CANVAS_HEIGHT - 1 }), { ...good, x: CANVAS_WIDTH - 1, y: CANVAS_HEIGHT - 1 });
  assert.deepEqual(normalizeFillOp({ ...good, x: -0.4, y: 0 }), { ...good, x: 0, y: 0 });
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
  assert.deepEqual(box, { x0: 0, y0: 0, w: 10, h: 10 });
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
  assert.deepEqual(floodFill(canvas, 1500, 1000, "#3366cc", { tolerance: 0.16, opacity: 1 }), { x0: 1481, y0: 981, w: 39, h: 39 });
  assert.deepEqual(canvas.reads, [[988, 488, 1025, 1025]], "one 1025 x 1025 window");
  assert.deepEqual(canvas.puts, [[1481, 981, 39, 39]]);
  // Outside the box the region reaches the window's edge: the fill starts
  // again on the whole canvas, and fills all of it but the box.
  const box = floodFill(canvas, 100, 100, "#cc6633", { tolerance: 0.16, opacity: 1 });
  assert.deepEqual(box, { x0: 0, y0: 0, w: 3000, h: 2000 });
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
  while (queue.length) {
    const i = queue.shift();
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
  return { data, box: { x0: minX, y0: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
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

test("the paint bots count a fill as paint over the whole page, without going blind", () => {
  const grid = createGrid();
  markOp(grid, { ...good, layerId: "L0", userId: "u1", opId: 4 });
  assert.equal(grid.blind, false, "a fill is paint the grid can place, not an op it cannot read");
  assert.equal(grid.cells.length, GRID_W * GRID_H);
  assert.equal(grid.cells.every((cell) => cell === PAINT), true, "no cell is left free");
  // Its bounds (what a bot stroke yields to) are the whole page, wherever it was tapped.
  assert.deepEqual(opBounds({ ...good, x: 3990, y: 5 }), { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H });
  // Even a fill whose numbers are nonsense (it draws nothing anywhere) only
  // ever marks more; it never frees a cell.
  const other = createGrid();
  markOp(other, { kind: "fill", v: 9, x: "?", color: 3 });
  assert.equal(other.blind, false);
  assert.equal(other.cells.some((cell) => cell === FREE), false);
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
