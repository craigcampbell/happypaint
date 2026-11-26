// The paint bots' occupancy grid (server/botCanvas.js).
//
//   node --test test/bot-canvas.test.mjs
//
// The parity tests load the real brush engine (src/utils/brushes.js) and
// drive its renderer with a blank stand-in canvas, so a brush that is widened
// there without widening the grid's radius here fails.
import assert from "node:assert/strict";
import { register } from "node:module";
import { performance } from "node:perf_hooks";
import test from "node:test";

import {
  CATALOG_DAB_IDS,
  CELL,
  FIRST_SLOT,
  FREE,
  GRID_H,
  GRID_W,
  MAX_PAINT_RADIUS,
  MESS,
  PAGE_H,
  PAGE_W,
  PAINT,
  advanceBuilder,
  createGrid,
  createGridBuilder,
  createSpots,
  dabExtentOf,
  discIsMessOrFree,
  discIsOwn,
  freeWindows,
  markOp,
  markPoints,
  markRect,
  opBounds,
  opBoundsIn,
  paintRadius,
  releaseSlot,
  reserveBox,
} from "../server/botCanvas.js";

// The engine's relative imports have no extension (vite resolves them, Node
// does not): register the lab's resolve hook before importing it.
register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);

// A canvas that accepts every call and draws nothing. The renderer keeps its
// own ink bounds, which is all these tests read.
function blankContext(canvas) {
  const store = { canvas };
  return new Proxy(store, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "getImageData" || prop === "createImageData") {
        return (...args) => {
          const width = args.length >= 4 ? args[2] : args[0];
          const height = args.length >= 4 ? args[3] : args[1];
          return { width, height, data: new Uint8ClampedArray(Math.max(1, width * height * 4)) };
        };
      }
      return () => undefined;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}
globalThis.document = {
  createElement() {
    const canvas = { width: 0, height: 0 };
    canvas.getContext = () => {
      canvas.context = canvas.context || blankContext(canvas);
      return canvas.context;
    };
    return canvas;
  },
};

const { brushCatalog, dabExtent, getAuthoringDab, makeStrokeRenderer, normalizeInlineDab } = await import("../src/utils/brushes.js");

// ---- helpers -----------------------------------------------------------------

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MARKER_DAB = { spacing: 0.1, minSize: 0.22, flow: 1, shape: "round", blend: "multiply" };

function settingsFor(brush, size, extra = {}) {
  const authoring = getAuthoringDab(brush);
  const settings = { brush, color: "#3366cc", size, opacity: 1, variation: 0, seed: 4242 };
  if (authoring) {
    settings.v = authoring.version;
    if (authoring.version >= 3) settings.dab = authoring.dab;
  }
  return { ...settings, ...extra };
}

let strokeSeed = 0;
function stroke(points, settings, extra = {}) {
  strokeSeed += 1;
  return { kind: "draw", strokeId: `s${strokeSeed}`, userId: "u1", points, settings, end: true, opId: strokeSeed, ...extra };
}

function line(x0, y0, x1, y1, step = 6) {
  const points = [];
  const length = Math.hypot(x1 - x0, y1 - y0);
  const count = Math.max(1, Math.ceil(length / step));
  for (let i = 0; i <= count; i += 1) {
    points.push({ x: x0 + ((x1 - x0) * i) / count, y: y0 + ((y1 - y0) * i) / count, pressure: 0.6 });
  }
  return points;
}

function cellAt(grid, x, y) {
  return grid.cells[Math.floor(y / CELL) * GRID_W + Math.floor(x / CELL)];
}

function count(grid, value) {
  let total = 0;
  for (const cell of grid.cells) if (cell === value) total += 1;
  return total;
}

// Distance from a cell's square to the nearest of `points` (dense paths only).
function cellDistance(cx, cy, points) {
  const left = cx * CELL;
  const top = cy * CELL;
  let best = Infinity;
  for (const point of points) {
    const dx = point.x < left ? left - point.x : point.x > left + CELL ? point.x - left - CELL : 0;
    const dy = point.y < top ? top - point.y : point.y > top + CELL ? point.y - top - CELL : 0;
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

// Every cell within `r` of the path must be `value`; returns how many were.
function assertCovered(grid, points, r, value = PAINT, label = "") {
  let covered = 0;
  for (let cy = 0; cy < GRID_H; cy += 1) {
    for (let cx = 0; cx < GRID_W; cx += 1) {
      if (cellDistance(cx, cy, points) <= r) {
        covered += 1;
        assert.equal(grid.cells[cy * GRID_W + cx], value, `${label} cell ${cx},${cy} within ${r} of the path`);
      }
    }
  }
  return covered;
}

function buildAll(history) {
  const grid = createGrid();
  const builder = createGridBuilder();
  assert.equal(advanceBuilder(builder, grid, history, 1e9), true);
  return grid;
}

// ---- radius: parity with the real renderer -------------------------------------

test("dabExtentOf is the client's dabExtent for every shipped dab", () => {
  let v3 = 0;
  for (const brush of brushCatalog) {
    const authoring = getAuthoringDab(brush.id);
    if (authoring && authoring.version >= 3) {
      v3 += 1;
      assert.ok(Math.abs(dabExtentOf(authoring.dab) - dabExtent(authoring.dab)) < 1e-9, `${brush.id} v3`);
    }
    if (brush.dab) {
      assert.ok(Math.abs(dabExtentOf(brush.dab) - dabExtent(brush.dab)) < 1e-9, `${brush.id} catalog`);
      // The server keeps its own copy of the catalog dabs' shapes, by brush id.
      assert.ok(CATALOG_DAB_IDS.includes(brush.id), `catalog dab ${brush.id} is missing from server/botCanvas.js`);
    }
  }
  assert.ok(v3 >= 10, "the shipped v3 dabs were checked");
  for (const id of CATALOG_DAB_IDS) {
    assert.ok(brushCatalog.some((brush) => brush.id === id && brush.dab), `${id} is no longer a catalog dab`);
  }
});

const SHAPES = [
  "round", "pencil", "crayon", "ellipse", "glow", "bristle", "water", "gouache", "stamp",
  "wash", "graphite", "wax", "softOval", "matte", "loaded", "halo", "nonsense",
];
const DAB_FIELDS = [
  "spacing", "minSize", "flow", "scatter", "rotJitter", "grain", "bristles", "stretch", "wetEdge", "impasto",
  "loaded", "load", "depletion", "reload", "tooth", "bristleMemory", "laneWobble", "aspect", "aspectJitter",
  "sizeJitter", "flowJitter", "spacingJitter", "variants", "bloom", "dry", "startFlow", "bleed", "granulation",
  "laneCull", "mix", "drag", "tilt", "splay", "charge", "diffuse", "pool", "roundness", "pickup",
];
const ODD_VALUES = [null, undefined, NaN, "", "0.5", "wide", true, false, [], {}, [3], -1, 1e9, -1e9, Infinity, -Infinity];

// Every field random: inside its legal range, far outside it, or not a number at all.
function randomDab(rnd, { odd = true, shapes = SHAPES } = {}) {
  const dab = { shape: shapes[Math.floor(rnd() * shapes.length)] };
  for (const field of DAB_FIELDS) {
    const roll = rnd();
    if (roll < 0.3) continue;
    if (roll < 0.75) dab[field] = rnd() * 2.2;
    else if (roll < 0.9 || !odd) dab[field] = (rnd() * 2 - 1) * 40;
    else dab[field] = ODD_VALUES[Math.floor(rnd() * ODD_VALUES.length)];
  }
  return dab;
}

test("dabExtentOf never reads a dab narrower than the client does (2,000 random dabs)", () => {
  const rnd = seeded(20261124);
  let compared = 0;
  for (let i = 0; i < 2000; i += 1) {
    const dab = randomDab(rnd);
    const normal = normalizeInlineDab(dab);
    if (!normal) continue; // a stamp tip without its picture: nothing is drawn
    compared += 1;
    const theirs = dabExtent(normal);
    const ours = dabExtentOf(dab);
    assert.ok(ours >= theirs - 1e-9, `dab ${JSON.stringify(dab)}: ${ours} < ${theirs}`);
    assert.ok(Math.abs(ours - theirs) < 1e-9, `dab ${JSON.stringify(dab)}: ${ours} != ${theirs}`);
  }
  assert.ok(compared > 1700);
  for (const value of [null, undefined, 7, "wash", []]) {
    assert.equal(dabExtentOf(value), 1, "anything that is not a dab reads as the default round dab");
  }
});

// Run the real renderer along a path and return how far past the path's own
// box its ink bounds reach.
function inkOverhang(settings, points) {
  const renderer = makeStrokeRenderer(settings, () => [20, 40, 60, 255]);
  const context = blankContext({});
  const base = { s: 1, tx: 0, ty: 0 };
  for (const point of points) {
    renderer.addPoints(context, [point], base); // one point at a time, as every client feeds it
  }
  const ink = renderer.inkBounds();
  if (!(ink.w > 0 && ink.h > 0)) return 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const point of points) {
    x0 = Math.min(x0, point.x);
    y0 = Math.min(y0, point.y);
    x1 = Math.max(x1, point.x);
    y1 = Math.max(y1, point.y);
  }
  return Math.max(x0 - ink.x0, ink.x0 + ink.w - x1, y0 - ink.y0, ink.y0 + ink.h - y1);
}

function wigglyPath(rnd, pointCount = 40) {
  const points = [];
  let x = 1500 + rnd() * 1000;
  let y = 900 + rnd() * 700;
  let heading = rnd() * Math.PI * 2;
  for (let i = 0; i < pointCount; i += 1) {
    points.push({
      x: Math.round(x * 4) / 4,
      y: Math.round(y * 4) / 4,
      pressure: rnd() < 0.2 ? 1 : rnd() * 1.4,
      tx: Math.round((rnd() * 2 - 1) * 90),
      ty: Math.round((rnd() * 2 - 1) * 90),
    });
    heading += (rnd() - 0.5) * 1.6;
    const step = rnd() < 0.1 ? 60 + rnd() * 200 : 2 + rnd() * 14;
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
  }
  return points;
}

test("paintRadius covers the real renderer's ink for every shipped brush", () => {
  const rnd = seeded(77);
  let checked = 0;
  for (const brush of brushCatalog) {
    for (const size of [1, 2, 8, 24, 60, 81, 120, 160, 400]) {
      const variants = [];
      const authoring = getAuthoringDab(brush.id);
      if (authoring && authoring.version >= 3) variants.push({ v: 3, dab: authoring.dab });
      if (brush.dab) variants.push({ v: 2 });
      for (const variant of variants) {
        const settings = { brush: brush.id, color: "#cc3366", size, opacity: 1, variation: 0, seed: 99, ...variant };
        const radius = paintRadius(settings);
        for (const points of [wigglyPath(rnd), [{ x: 2000, y: 1200, pressure: 1, tx: 60, ty: 0 }]]) {
          const overhang = inkOverhang(settings, points);
          assert.ok(overhang > 0, `${brush.id} v${variant.v} size ${size} drew something`);
          assert.ok(overhang <= radius, `${brush.id} v${variant.v} size ${size}: ink reaches ${overhang}, radius ${radius}`);
          // Half the client's own box for the dab fits too.
          const dab = variant.v >= 3 ? variant.dab : brush.dab;
          assert.ok((dabExtent(dab) / 2) * Math.min(160, Math.max(1, size)) <= radius, `${brush.id} extent`);
          checked += 1;
        }
      }
    }
  }
  assert.ok(checked > 300);
});

test("paintRadius covers the real renderer's ink for 600 random dabs", () => {
  const rnd = seeded(31337);
  const shapes = SHAPES.filter((shape) => shape !== "stamp");
  let checked = 0;
  for (let i = 0; i < 600; i += 1) {
    const dab = randomDab(rnd, { odd: i % 3 === 0, shapes });
    const size = [3, 20, 64, 100, 160][i % 5];
    const settings = { brush: "custom", color: "#228844", size, opacity: 1, variation: 0, seed: 1000 + i, v: 3, dab };
    if (!normalizeInlineDab(dab)) continue;
    const radius = paintRadius(settings);
    const overhang = inkOverhang(settings, wigglyPath(rnd, 24));
    assert.ok(overhang <= radius, `dab ${JSON.stringify(dab)} size ${size}: ink reaches ${overhang}, radius ${radius}`);
    checked += 1;
  }
  assert.ok(checked > 500);
});

test("paintRadius table", () => {
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
  // A v3 marker is a plain disc; the legacy segment line (0.67 x size) is the wider renderer.
  near(paintRadius({ brush: "marker", size: 24, variation: 0, v: 3, dab: MARKER_DAB }), 28.08);
  // The shipped oil dab: bristle ribbons reach well past the dab's own box.
  assert.ok(paintRadius(settingsFor("oil", 60)) >= 117);
  // Half the size, widened by the oil dab's tilt, times the ribbons' throw (lanes + wobble + stretch + width + splay).
  near(paintRadius(settingsFor("oil", 60)), 0.5 * 1.24 * (0.85 + 0.14 + 2.4 + 2.04 / 10 + 0.85 * 0.55 * 0.5) * 60 + 12);
  // Legacy glow (no v): half the line plus the whole blur, 1.87 x size.
  near(paintRadius({ brush: "glow", size: 40, variation: 0 }), 86.8);
  // Variation widens the legacy line; it is capped at 160 like the renderer's size.
  near(paintRadius({ brush: "marker", size: 40, variation: 0.5 }), 0.67 * 60 + 12);
  near(paintRadius({ brush: "marker", size: 100, variation: 9 }), 0.67 * 160 + 12);
  // The legacy renderer has no default: a missing size or variation means the widest line.
  near(paintRadius({ brush: "marker" }), 0.67 * 160 + 12);
  near(paintRadius({ brush: "marker", size: 10 }), 0.67 * 160 + 12);
  near(paintRadius({}), 0.67 * 160 + 12);
  near(paintRadius(null), 0.67 * 160 + 12);
  // A wash with every field at its limit, at the largest size, is the widest stroke there is.
  const widest = {
    brush: "watercolor", size: 160, variation: 0, v: 3,
    dab: { shape: "wash", scatter: 99, aspect: 99, aspectJitter: 99, sizeJitter: 99, bloom: 99, tilt: 99, diffuse: 99, pool: 99 },
  };
  near(paintRadius(widest), MAX_PAINT_RADIUS);
  assert.ok(MAX_PAINT_RADIUS > 1400 && MAX_PAINT_RADIUS < 1500, String(MAX_PAINT_RADIUS));
  assert.ok(paintRadius({ ...widest, size: 1e9 }) <= MAX_PAINT_RADIUS + 1e-9, "size is clamped to 160");
  // Catalog (v2) strokes are looked up by brush id; an unknown id gets the widest catalog dab.
  near(paintRadius({ brush: "ink", size: 20, variation: 0, v: 2 }), 0.67 * 20 + 12);
  near(paintRadius({ brush: "glow", size: 20, variation: 0, v: 2 }), 2 * 20 + 12);
  near(paintRadius({ brush: "mystery", size: 20, variation: 0, v: 2 }), 2 * 20 + 12);
  near(paintRadius({ brush: "mystery", size: 20, variation: 0, v: 3 }), 2 * 20 + 12);
  // Smear brushes move paint up to 1.5 sizes. (With a version and no catalog dab
  // of their own they are also given the widest catalog dab: 2 sizes.)
  near(paintRadius({ brush: "smudge", size: 50, variation: 0 }), 87);
  near(paintRadius({ brush: "goo", size: 50, variation: 0 }), 87);
  near(paintRadius({ brush: "smudge", size: 50, variation: 0, v: 3 }), 112);
  // The eraser cuts 0.6 x size, whatever else the op claims.
  near(paintRadius({ brush: "eraser", size: 120, variation: 0 }), 84);
  near(paintRadius({ brush: "eraser", size: 120, variation: 0, v: 3, dab: widest.dab }), 84);
  // A brush id that is a property of every object is just an unknown brush.
  for (const brush of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    near(paintRadius({ brush, size: 40, variation: 0 }), 0.67 * 40 + 12);
    near(paintRadius({ brush, size: 40, variation: 0, v: 2 }), 2 * 40 + 12);
  }
  // Nothing a client sends can make the radius unreadable or tiny.
  const rnd = seeded(5);
  for (let i = 0; i < 500; i += 1) {
    const odd = () => ODD_VALUES[Math.floor(rnd() * ODD_VALUES.length)];
    const radius = paintRadius({ brush: odd(), size: odd(), variation: odd(), v: odd(), dab: randomDab(rnd), symmetry: odd() });
    assert.ok(Number.isFinite(radius) && radius >= 12 && radius <= 5000, String(radius));
  }
  // Hostile bristle memory lets a ribbon cut corners: the radius grows to cover the page.
  const dragging = { shape: "loaded", bristleMemory: 0.95, spacing: 0.5, stretch: 1, bristles: 24 };
  assert.ok(paintRadius({ brush: "oil", size: 160, variation: 0, v: 3, dab: dragging }) > 2000);
  assert.ok(paintRadius({ brush: "oil", size: 160, variation: 0, v: 3, dab: { ...dragging, bristleMemory: 0 } }) < 400);
});

// ---- marking -------------------------------------------------------------------

test("a marker stroke marks every cell within its radius and none three cells beyond", () => {
  const grid = createGrid();
  const settings = { brush: "marker", size: 24, variation: 0, v: 3, dab: MARKER_DAB, color: "#111111", seed: 1 };
  const points = [...line(600, 500, 1400, 900, 2), ...line(1400, 900, 1500, 400, 2)];
  markOp(grid, stroke(points, settings));
  const radius = paintRadius(settings);
  assert.ok(assertCovered(grid, points, radius) > 60);
  for (let cy = 0; cy < GRID_H; cy += 1) {
    for (let cx = 0; cx < GRID_W; cx += 1) {
      if (cellDistance(cx, cy, points) > radius + 3 * CELL) {
        assert.equal(grid.cells[cy * GRID_W + cx], FREE, `cell ${cx},${cy} is far from the stroke`);
      }
    }
  }
  assert.equal(grid.blind, false);
  assert.equal(grid.open.size, 0, "a finished stroke is forgotten");
});

test("every brush marks at least its own radius, at every size", () => {
  const rnd = seeded(404);
  for (const brush of ["marker", "crayon", "paint", "oil", "glow", "watercolor", "ink", "spray"]) {
    for (const size of [2, 24, 60, 160]) {
      const grid = createGrid();
      const settings = settingsFor(brush, size);
      const points = wigglyPath(rnd, 30);
      const dense = [];
      for (let i = 1; i < points.length; i += 1) dense.push(...line(points[i - 1].x, points[i - 1].y, points[i].x, points[i].y, 3));
      markOp(grid, stroke(points, settings));
      assertCovered(grid, dense, paintRadius(settings), PAINT, `${brush} ${size}`);
    }
  }
});

test("a long fast segment is marked along its whole length", () => {
  const grid = createGrid();
  const settings = { brush: "pencil", size: 2, variation: 0, color: "#000000", seed: 3 };
  markOp(grid, stroke([{ x: 300, y: 300 }, { x: 3600, y: 2200 }], settings));
  assertCovered(grid, line(300, 300, 3600, 2200, 3), paintRadius(settings));
  assert.equal(cellAt(grid, 3600, 300), FREE);
  assert.equal(cellAt(grid, 300, 2200), FREE);
});

test("paint outside the page is ignored, and a point on the edge marks the edge", () => {
  const grid = createGrid();
  const settings = settingsFor("marker", 20);
  markOp(grid, stroke([{ x: -500, y: -500 }, { x: -400, y: -450 }], settings));
  markOp(grid, stroke([{ x: 9000, y: 9000 }], settings));
  assert.equal(count(grid, PAINT), 0);
  markOp(grid, stroke([{ x: 0, y: 0 }, { x: PAGE_W, y: PAGE_H }], settings));
  assert.equal(grid.cells[0], PAINT);
  assert.equal(grid.cells[GRID_W * GRID_H - 1], PAINT);
  assert.equal(grid.blind, false);
});

function mixedOps(rnd, total) {
  const ops = [];
  const brushes = ["marker", "crayon", "paint", "oil", "glow", "pencil", "eraser", "spray"];
  for (let i = 0; i < total; i += 1) {
    const roll = rnd();
    const x = 100 + rnd() * 3700;
    const y = 100 + rnd() * 2200;
    if (roll < 0.7) {
      const brush = brushes[Math.floor(rnd() * brushes.length)];
      const points = line(x, y, x + (rnd() - 0.5) * 300, y + (rnd() - 0.5) * 300, 8);
      ops.push(stroke(points, settingsFor(brush, 4 + Math.floor(rnd() * 60)), { userId: `u${i % 5}` }));
    } else if (roll < 0.8) {
      ops.push({ kind: "shape", tool: "rect", start: { x, y }, end: { x: x + 120, y: y - 80 }, opts: { size: 10 }, userId: "u2", opId: 9000 + i });
    } else if (roll < 0.9) {
      ops.push({ kind: "text", point: { x, y }, text: "hello\nthere", opts: { fontSize: 40 }, userId: "u3", opId: 9000 + i });
    } else {
      ops.push({ kind: "image", dataUrl: "data:image/png;base64,AAAA", x, y, w: 90, h: 60, userId: "u4", opId: 9000 + i });
    }
  }
  return ops;
}

test("the grid only fills: erasers free nothing, order does not matter, folding twice changes nothing", () => {
  const paint = stroke(line(1000, 1000, 1400, 1000), settingsFor("paint", 40));
  const rub = stroke(line(950, 1000, 1450, 1000), { brush: "eraser", size: 160, variation: 0, opacity: 1, seed: 1 });

  const paintOnly = createGrid();
  markOp(paintOnly, paint);
  const painted = count(paintOnly, PAINT);
  assert.ok(painted > 20);

  for (const order of [[paint, rub], [rub, paint]]) {
    const grid = createGrid();
    for (const op of order) markOp(grid, op);
    assert.deepEqual(grid.cells, paintOnly.cells, "an eraser neither marks nor frees");
  }
  const eraserOnly = createGrid();
  markOp(eraserOnly, rub);
  assert.equal(count(eraserOnly, FREE), GRID_W * GRID_H);
  assert.equal(eraserOnly.blind, false);

  const ops = mixedOps(seeded(11), 200);
  const forward = createGrid();
  for (const op of ops) markOp(forward, op);
  const backward = createGrid();
  for (const op of [...ops].reverse()) markOp(backward, op);
  assert.deepEqual(backward.cells, forward.cells, "reverse order gives the same cells");
  assert.equal(forward.blind, false);

  const twice = createGrid();
  for (const op of ops) {
    markOp(twice, op);
    markOp(twice, op);
  }
  assert.deepEqual(twice.cells, forward.cells, "folding an op twice changes nothing");

  // Folding more never frees a cell.
  const before = Uint8Array.from(forward.cells);
  for (const op of mixedOps(seeded(12), 100)) markOp(forward, op);
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] === PAINT) assert.equal(forward.cells[i], PAINT);
  }
});

test("shape, image and text ops mark their boxes", () => {
  let grid = createGrid();
  markOp(grid, { kind: "shape", tool: "line", start: { x: 1000, y: 1000 }, end: { x: 1300, y: 1200 }, opts: { size: 200 } });
  // Outline width is max(1, size) with no upper clamp: half of it, plus 20, on every side.
  assert.equal(cellAt(grid, 1000 - 119, 1000 - 119), PAINT);
  assert.equal(cellAt(grid, 1300 + 119, 1200 + 119), PAINT);
  assert.equal(cellAt(grid, 1000 - 160, 1000), FREE);
  assert.equal(cellAt(grid, 1300 + 160, 1200), FREE);
  assert.deepEqual(opBounds({ kind: "shape", start: { x: 1000, y: 1000 }, end: { x: 1300, y: 1200 }, opts: { size: 200 } }),
    { x0: 880, y0: 880, x1: 1420, y1: 1320 });
  // No size given: the client's default is 8.
  assert.deepEqual(opBounds({ kind: "shape", start: { x: 500, y: 500 }, end: { x: 400, y: 450 } }),
    { x0: 376, y0: 426, x1: 524, y1: 524 });

  grid = createGrid();
  markOp(grid, { kind: "image", dataUrl: "x", x: 2000, y: 1500, w: 300, h: 200 });
  assert.equal(cellAt(grid, 2010, 1510), PAINT);
  assert.equal(cellAt(grid, 2290, 1690), PAINT);
  assert.equal(cellAt(grid, 1940, 1500), FREE);
  // A negative width flips the picture to the other side of x.
  grid = createGrid();
  markOp(grid, { kind: "image", dataUrl: "x", x: 2000, y: 1500, w: -300, h: 200 });
  assert.equal(cellAt(grid, 1710, 1510), PAINT);
  assert.equal(cellAt(grid, 1990, 1690), PAINT);
  assert.equal(cellAt(grid, 2060, 1600), FREE);
  assert.deepEqual(opBounds({ kind: "image", x: 2000, y: 1500, w: -300, h: -200 }), { x0: 1680, y0: 1280, x1: 2020, y1: 1520 });

  // Text is anchored top-left, one line per "\n", font size max(8, fontSize) with no upper clamp.
  grid = createGrid();
  const text = { kind: "text", point: { x: 1000, y: 800 }, text: "hello world\nhi", opts: { fontSize: 50 } };
  markOp(grid, text);
  assert.deepEqual(opBounds(text), { x0: 950, y0: 750, x1: 1000 + 50 * (1.25 * 11 + 2), y1: 800 + 50 * (1.2 * 2 + 1) });
  assert.equal(cellAt(grid, 1010, 810), PAINT);
  assert.equal(cellAt(grid, 1000 + 50 * 11, 800 + 50 * 2.2), PAINT, "the end of the second line's row");
  assert.equal(cellAt(grid, 1000, 800 + 50 * 3.4 + 60), FREE);
  assert.equal(cellAt(grid, 900, 810), FREE);
  // No font size given: the client's default is 64. An empty text draws nothing.
  assert.equal(opBounds({ kind: "text", point: { x: 0, y: 0 }, text: "a" }).y1, 64 * 2.2);
  assert.equal(opBounds({ kind: "text", point: { x: 0, y: 0 }, text: "" }), null);
  assert.equal(grid.blind, false);
});

test("text the box formula cannot vouch for takes the page to its right, and more height", () => {
  const at = { x: 1000, y: 800 };
  const boundsOf = (text, opts = { fontSize: 100 }) => opBounds({ kind: "text", point: at, text, opts });
  const plainBox = (text) => {
    const lines = text.split("\n");
    const longest = Math.max(...lines.map((line) => line.length));
    return { x0: 900, y0: 700, x1: 1000 + 100 * (1.25 * longest + 2), y1: 800 + 100 * (1.2 * lines.length + 1) };
  };
  // Everyday text keeps the tight box: letters, digits, accents that come
  // ready-made, Greek, Cyrillic, kana, CJK, Hangul, full-width forms, emoji.
  for (const text of [
    "Hello world!", "WWWW\nMMMM", "caf\u00e9 \u00c5ngstr\u00f6m \u0152uvre", "\u2014 \u201chi\u201d \u2026", "\u20ac5",
    "\u039a\u03b1\u03bb\u03b7\u03bc\u03ad\u03c1\u03b1", "\u041f\u0440\u0438\u0432\u0435\u0442 \u0429\u0429", "\u3053\u3093\u306b\u3061\u306f \u30ab\u30bf\u30ab\u30ca",
    "\u6f22\u5b57", "\ud55c\uae00", "\uff37\uff37", "\u{1f600}\u{1f3a8}", "\u{1f1ef}\u{1f1f5}", "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
  ]) {
    assert.deepEqual(boundsOf(text), plainBox(text), JSON.stringify(text));
  }
  // Signs far wider than a letter (a three-em dash, a two-em dash, the U+FDFD
  // ligature, cuneiform), signs outside the known set, and marks stacked on a
  // letter: the band from the text to the right edge of the page, three em
  // above and below, half an em more for each mark in the tallest stack.
  const wide = (text, marks = 0) => {
    const lines = text.split("\n");
    const longest = Math.max(...lines.map((line) => line.length));
    const tall = 3 + 0.5 * marks;
    return { x0: 800, y0: 800 - 100 * tall, x1: Math.max(PAGE_W, 1000 + 100 * (1.25 * longest + 2)), y1: 800 + 100 * (1.2 * lines.length + tall) };
  };
  for (const text of ["\u2e3b\u2e3b\u2e3b", "\u2e3a", "\ufdfd", "\u{1242b}", "\u2b50\u2b50", "\u2764", "\u0bf5", "\u05e9\u05dc\u05d5\u05dd", "a\tb", "\u01c4\u01c4", "\u2030"]) {
    assert.deepEqual(boundsOf(text), wide(text), JSON.stringify(text));
  }
  assert.deepEqual(boundsOf("Z\u0301algo"), wide("Z\u0301algo", 1));
  assert.deepEqual(boundsOf("\u2764\ufe0f"), wide("x", 1), "a variation selector counts as a mark");
  const stacked = `Z${"\u0301".repeat(16)}al${"\u0323".repeat(5)}go\nhi`;
  assert.deepEqual(boundsOf(stacked), wide(stacked, 16));
  // A font of the sender's choosing: the same, whatever the text.
  assert.deepEqual(boundsOf("Hello", { fontSize: 100, fontFamily: "Zapfino" }), wide("Hello"));
  // A very long odd line still reaches past the page when it must.
  assert.equal(opBounds({ kind: "text", point: { x: 3900, y: 800 }, text: "\u2e3b".repeat(200), opts: { fontSize: 100 } }).x1, 3900 + 100 * (1.25 * 200 + 2));
  // In the grid: the whole band is taken, the rest of the page is not.
  const grid = createGrid();
  markOp(grid, { kind: "text", point: at, text: "\u2e3b\u2e3b\u2e3b\u2e3b\u2e3b\u2e3b", opts: { fontSize: 120 } });
  assert.equal(cellAt(grid, 3990, 860), PAINT, "to the right edge of the page");
  assert.equal(cellAt(grid, 1010, 800 - 340), PAINT);
  assert.equal(cellAt(grid, 1010, 800 + 120 * 4.2 - 20), PAINT);
  assert.equal(cellAt(grid, 700, 860), FREE, "nothing to the left of the text");
  assert.equal(cellAt(grid, 2000, 300), FREE);
  assert.equal(cellAt(grid, 2000, 1500), FREE);
  assert.equal(grid.blind, false);
});

test("an op the grid cannot read makes it blind", () => {
  const blindAfter = (op) => {
    const grid = createGrid();
    markOp(grid, op);
    return grid.blind;
  };
  assert.equal(blindAfter({ kind: "x" }), true);
  assert.equal(blindAfter(null), true);
  assert.equal(blindAfter({ kind: "shape", start: { x: 1, y: 1 }, end: { x: 5, y: 5 }, opts: { size: NaN } }), true);
  assert.equal(blindAfter({ kind: "shape", start: { x: 1, y: 1 }, end: { x: Infinity, y: 5 }, opts: {} }), true);
  assert.equal(blindAfter({ kind: "shape", start: { x: 1, y: 1 }, opts: {} }), true);
  assert.equal(blindAfter({ kind: "image", x: 1, y: 1, w: "wide", h: 5 }), true);
  assert.equal(blindAfter({ kind: "image", x: 1, y: 1 }), true);
  assert.equal(blindAfter({ kind: "text", point: { x: 1, y: 1 }, text: "a", opts: { fontSize: NaN } }), true);
  assert.equal(blindAfter({ kind: "text", point: { x: 1 }, text: "a" }), true);
  assert.equal(blindAfter({ kind: "text", point: { x: 1, y: 1 }, text: "a".repeat(2001) }), true);
  assert.equal(blindAfter({ kind: "draw", strokeId: "a", userId: "u", points: [{ x: 1, y: NaN }], settings: settingsFor("marker", 10) }), true);
  assert.equal(blindAfter({ kind: "draw", strokeId: "a", userId: "u", points: [{ x: 1e12, y: 5 }], settings: settingsFor("marker", 10) }), true);
  assert.equal(blindAfter({ kind: "draw", strokeId: "a", userId: "u", points: "many", settings: settingsFor("marker", 10) }), true);
  // Readable ops do not. A fill is one: it can reach the whole page, so it
  // marks every cell painted instead (test/fill-op.test.mjs).
  assert.equal(blindAfter({ kind: "fill", x: 1, y: 2 }), false);
  assert.equal(blindAfter({ kind: "text", point: { x: 1, y: 1 }, text: "a".repeat(2000) }), false);
  assert.equal(blindAfter({ kind: "draw", strokeId: "a", userId: "u", points: [], settings: settingsFor("marker", 10), end: true }), false);
  // A blind grid has no free space, and no cell under a brush is anyone's.
  const grid = createGrid();
  reserveBox(grid, { x: 0, y: 0, w: 500, h: 500 }, FIRST_SLOT);
  assert.equal(discIsOwn(grid, 250, 250, 20, FIRST_SLOT), true);
  markOp(grid, { kind: "x" });
  assert.equal(freeWindows(grid, 2, 2).length, 0);
  assert.equal(discIsOwn(grid, 250, 250, 20, FIRST_SLOT), false);
  assert.equal(discIsMessOrFree(grid, 2000, 2000, 20), false);
  assert.deepEqual(opBounds({ kind: "x" }), { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H });
});

test("a stroke with symmetry marks every copy", () => {
  const settings = { ...settingsFor("marker", 20), symmetry: { mode: "quad", copies: 4 } };
  const points = line(500, 400, 700, 500);
  const grid = createGrid();
  markOp(grid, stroke(points, settings));
  const radius = paintRadius(settings);
  const copies = [
    points,
    points.map((p) => ({ x: PAGE_W - p.x, y: p.y })),
    points.map((p) => ({ x: p.x, y: PAGE_H - p.y })),
    points.map((p) => ({ x: PAGE_W - p.x, y: PAGE_H - p.y })),
  ];
  for (const copy of copies) assertCovered(grid, copy, radius);
  assert.equal(cellAt(grid, 2000, 1250), FREE);

  const plain = createGrid();
  markOp(plain, stroke(points, settingsFor("marker", 20)));
  assert.ok(count(grid, PAINT) > 3.5 * count(plain, PAINT));

  // Radial: eight copies around the centre.
  const radial = createGrid();
  markOp(radial, stroke([{ x: 2000, y: 650 }], { ...settingsFor("marker", 20), symmetry: { mode: "radial", copies: 8 } }));
  for (let i = 0; i < 8; i += 1) {
    const angle = (Math.PI * 2 * i) / 8 - Math.PI / 2;
    assert.equal(cellAt(radial, 2000 + Math.cos(angle) * 600, 1250 + Math.sin(angle) * 600), PAINT, `copy ${i}`);
  }
  const bounds = opBounds(stroke(points, settings));
  assert.ok(bounds.x0 < 500 && bounds.x1 > PAGE_W - 500 && bounds.y0 < 400 && bounds.y1 > PAGE_H - 400);
});

test("settings carry from op to op of a stroke, and the ops are joined", () => {
  const wide = settingsFor("oil", 60);
  const first = { kind: "draw", strokeId: "carry", userId: "u7", points: line(1000, 1000, 1100, 1000), settings: wide };
  const second = { kind: "draw", strokeId: "carry", userId: "u7", points: line(1400, 1000, 1500, 1000) };
  const last = { kind: "draw", strokeId: "carry", userId: "u7", points: [], end: true };
  const grid = createGrid();
  markOp(grid, first);
  assert.equal(grid.open.size, 1);
  assert.deepEqual(opBoundsIn(grid, second), opBounds(second, wide, { x: 1100, y: 1000 }));
  markOp(grid, second);
  // The second op is marked with the first op's radius...
  assertCovered(grid, line(1400, 1000, 1500, 1000, 3), paintRadius(wide));
  // ...and the 300 px between the two ops, which every client draws, is marked too.
  assertCovered(grid, line(1100, 1000, 1400, 1000, 3), paintRadius(wide));
  assert.equal(grid.blind, false);
  markOp(grid, last);
  assert.equal(grid.open.size, 0);

  // Another author's stroke with the same id is another stroke.
  const other = createGrid();
  markOp(other, first);
  markOp(other, { ...second, userId: "u8", settings: settingsFor("pencil", 2) });
  assert.equal(cellAt(other, 1310, 1000), FREE, "no join across authors");
  assert.equal(cellAt(grid, 1310, 1000), PAINT);

  // A continuation whose stroke was never seen: brush, size and symmetry are
  // unknown, so the grid cannot call anything empty.
  const orphan = createGrid();
  markOp(orphan, second);
  assert.equal(orphan.blind, true);
  assert.deepEqual(opBounds(second), { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H });

  // An eraser stroke carries too: its continuation still marks nothing.
  const erased = createGrid();
  markOp(erased, { ...first, settings: { brush: "eraser", size: 100, variation: 0 } });
  markOp(erased, second);
  assert.equal(count(erased, PAINT), 0);
  assert.equal(erased.blind, false);

  // Only the 256 most recently used unfinished strokes are remembered.
  const many = createGrid();
  for (let i = 0; i < 300; i += 1) {
    markOp(many, { kind: "draw", strokeId: `open${i}`, userId: "u1", points: [{ x: 100, y: 100 }], settings: settingsFor("marker", 10) });
  }
  assert.equal(many.open.size, 256);
  assert.equal(many.open.has("u1:open299"), true);
  assert.equal(many.open.has("u1:open0"), false);
});

test("a segment long enough to space its dabs out is marked wider when the brush drags its bristles", () => {
  const settings = settingsFor("oil", 60);
  const far = [{ x: 500, y: 1250 }, { x: 3500, y: 1250 }];
  const grid = createGrid();
  markOp(grid, stroke(far, settings));
  const usual = paintRadius(settings);
  assertCovered(grid, line(500, 1250, 3500, 1250, 5), usual);
  // 60 x 0.065 spacing = 3.9 px a dab, 16 times that when flicked, trailing 0.72 / 0.28 dabs behind.
  const flicked = (0.72 / 0.28) * 3.9 * 16;
  assert.ok(flicked > usual);
  assertCovered(grid, line(500, 1250, 3500, 1250, 5), flicked);
});

// ---- reservations ----------------------------------------------------------------

test("MESS and slots only take free cells; PAINT takes everything", () => {
  const grid = createGrid();
  const slot = FIRST_SLOT;
  const other = FIRST_SLOT + 1;
  markRect(grid, { x: 0, y: 0, w: 100, h: 100 }, PAINT);
  assert.equal(count(grid, PAINT), 16);
  // MESS never overwrites PAINT.
  markRect(grid, { x: 0, y: 0, w: 200, h: 100 }, MESS);
  assert.equal(count(grid, PAINT), 16);
  assert.equal(count(grid, MESS), 16);
  // A reservation takes only FREE cells, and reports what was in its way.
  const taken = reserveBox(grid, { x: 0, y: 0, w: 300, h: 100 }, slot);
  assert.deepEqual(taken, { reserved: 16, blocked: 32 });
  assert.equal(count(grid, slot), 16);
  assert.deepEqual(reserveBox(grid, { x: 0, y: 0, w: 300, h: 100 }, slot), { reserved: 0, blocked: 32 }, "its own cells are not in its way");
  assert.deepEqual(reserveBox(grid, { x: 200, y: 0, w: 200, h: 100 }, other), { reserved: 16, blocked: 16 });
  // A mess stroke drawn through all of it lands only on free cells.
  markOp(grid, stroke(line(0, 50, 500, 50), settingsFor("marker", 30)), MESS);
  assert.equal(count(grid, PAINT), 16);
  assert.equal(count(grid, slot), 16);
  assert.equal(count(grid, other), 16);
  assert.ok(count(grid, MESS) > 16);
  // releaseSlot frees only that slot's cells.
  assert.equal(releaseSlot(grid, slot), 16);
  assert.equal(count(grid, slot), 0);
  assert.equal(count(grid, other), 16);
  assert.equal(cellAt(grid, 250, 50), FREE);
  // PAINT overwrites MESS and slot cells.
  markRect(grid, { x: 0, y: 0, w: 500, h: 100 }, PAINT);
  assert.equal(count(grid, other), 0);
  assert.equal(count(grid, PAINT), 80);
  assert.equal(releaseSlot(grid, other), 0);
  // A person's stroke through a reservation takes those cells away from the bot.
  const fresh = createGrid();
  reserveBox(fresh, { x: 1000, y: 1000, w: 400, h: 400 }, slot);
  assert.equal(discIsOwn(fresh, 1200, 1200, 30, slot), true);
  markOp(fresh, stroke(line(1150, 1150, 1250, 1250), settingsFor("pencil", 4)));
  assert.equal(discIsOwn(fresh, 1200, 1200, 30, slot), false);
  assert.equal(discIsOwn(fresh, 1050, 1350, 30, slot), true, "the rest of the box is still the bot's");
});

test("discIsOwn needs every cell under the brush, and the whole brush on the page", () => {
  const grid = createGrid();
  const slot = FIRST_SLOT + 4;
  reserveBox(grid, { x: 1000, y: 1000, w: 300, h: 300 }, slot);
  assert.equal(discIsOwn(grid, 1150, 1150, 40, slot), true);
  assert.equal(discIsOwn(grid, 1150, 1150, 149, slot), true);
  assert.equal(discIsOwn(grid, 1150, 1150, 151, slot), false, "reaches past the box");
  assert.equal(discIsOwn(grid, 1010, 1150, 20, slot), false, "touches the free cell beside the box");
  assert.equal(discIsOwn(grid, 1150, 1150, 40, slot + 1), false, "another job's cells");
  // One PAINT cell under the disc is enough to fail.
  markRect(grid, { x: 1175, y: 1175, w: 10, h: 10 }, PAINT);
  assert.equal(discIsOwn(grid, 1150, 1150, 40, slot), false);
  assert.equal(discIsOwn(grid, 1050, 1050, 40, slot), true);
  // Off the page is nobody's.
  const edge = createGrid();
  reserveBox(edge, { x: 0, y: 0, w: 200, h: 200 }, slot);
  assert.equal(discIsOwn(edge, 50, 50, 40, slot), true);
  assert.equal(discIsOwn(edge, 30, 50, 40, slot), false);
  assert.equal(discIsOwn(edge, NaN, 50, 40, slot), false);

  // Bot erasers pass over mess and free space only.
  const mess = createGrid();
  markRect(mess, { x: 500, y: 500, w: 200, h: 200 }, MESS);
  assert.equal(discIsMessOrFree(mess, 600, 600, 60), true);
  assert.equal(discIsMessOrFree(mess, 300, 300, 60), true);
  assert.equal(discIsMessOrFree(mess, 10, 10, 60), true, "the part off the page erases nothing");
  markRect(mess, { x: 630, y: 630, w: 10, h: 10 }, PAINT);
  assert.equal(discIsMessOrFree(mess, 600, 600, 60), false);
  reserveBox(mess, { x: 1000, y: 1000, w: 100, h: 100 }, slot);
  assert.equal(discIsMessOrFree(mess, 1050, 1050, 20), false, "another bot's unfinished stroke");
});

test("freeWindows finds every fully free window", () => {
  const empty = createGrid();
  assert.equal(freeWindows(empty, 1, 1).length, GRID_W * GRID_H);
  assert.equal(freeWindows(empty, 10, 8).length, (GRID_W - 9) * (GRID_H - 7));
  assert.equal(freeWindows(empty, GRID_W, GRID_H).length, 1);
  assert.equal(freeWindows(empty, GRID_W + 1, 1).length, 0);
  assert.equal(freeWindows(empty, 0, 3).length, 0);

  const full = createGrid();
  full.cells.fill(PAINT);
  assert.equal(freeWindows(full, 1, 1).length, 0);
  const messy = createGrid();
  messy.cells.fill(MESS);
  assert.equal(freeWindows(messy, 1, 1).length, 0, "mess is not free");
  const reserved = createGrid();
  reserved.cells.fill(FIRST_SLOT);
  assert.equal(freeWindows(reserved, 1, 1).length, 0, "another job's reservation is not free");

  // One painted cell: every window that contains it is gone, the ring included.
  const grid = createGrid();
  markRect(grid, { x: 50 * CELL, y: 40 * CELL, w: CELL, h: CELL }, PAINT);
  assert.equal(cellAt(grid, 50 * CELL + 1, 40 * CELL + 1), PAINT);
  assert.equal(count(grid, PAINT), 1);
  const box = 8;
  const withRing = new Set(freeWindows(grid, box + 4, box + 4));
  for (let cy = 0; cy + box + 4 <= GRID_H; cy += 1) {
    for (let cx = 0; cx + box + 4 <= GRID_W; cx += 1) {
      const contains = cx <= 50 && 50 < cx + box + 4 && cy <= 40 && 40 < cy + box + 4;
      assert.equal(withRing.has(cy * GRID_W + cx), !contains, `window ${cx},${cy}`);
    }
  }
  // So a box placed inside a ringed window is at least two cells from the paint.
  for (const index of withRing) {
    const cx = (index % GRID_W) + 2;
    const cy = Math.floor(index / GRID_W) + 2;
    const gapX = Math.max(cx - 50 - 1, 50 - (cx + box - 1) - 1);
    const gapY = Math.max(cy - 40 - 1, 40 - (cy + box - 1) - 1);
    assert.ok(Math.max(gapX, gapY) >= 2);
  }

  // `within` keeps the whole window inside a world rectangle.
  const area = { x: 1010, y: 990, w: 1000, h: 520 };
  const inside = freeWindows(empty, 10, 10, area);
  assert.equal(inside.length, (39 - 9) * (20 - 9));
  for (const index of inside) {
    const x = (index % GRID_W) * CELL;
    const y = Math.floor(index / GRID_W) * CELL;
    assert.ok(x >= area.x && x + 10 * CELL <= area.x + area.w && y >= area.y && y + 10 * CELL <= area.y + area.h);
  }
  assert.equal(freeWindows(empty, 10, 10, { x: 0, y: 0, w: 249, h: 500 }).length, 0);
});

// ---- building ----------------------------------------------------------------------

function sampleHistory(total, seed = 21) {
  const ops = mixedOps(seeded(seed), total);
  ops.forEach((op, index) => {
    op.opId = index + 1;
  });
  return ops;
}

test("the builder gives the same grid in one go or in slices, and always makes progress", () => {
  const history = sampleHistory(400);
  const oneShot = buildAll(history);
  assert.ok(count(oneShot, PAINT) > 500);

  const grid = createGrid();
  const builder = createGridBuilder();
  let slices = 0;
  let previous = 0;
  while (!advanceBuilder(builder, grid, history, 0)) {
    slices += 1;
    assert.ok(builder.next > previous, "a slice with no time left still folds some ops");
    assert.equal(grid.building, true);
    assert.equal(builder.lastOpId, history[builder.next - 1].opId);
    previous = builder.next;
    assert.ok(slices < 1000);
  }
  assert.ok(slices >= 10, `a 0 ms budget takes many slices (${slices})`);
  assert.equal(builder.done, true);
  assert.equal(grid.building, false);
  assert.deepEqual(grid.cells, oneShot.cells);
  assert.equal(advanceBuilder(builder, grid, history, 0), true, "a finished build stays finished");

  // The time budget is honoured: a clock that jumps past the deadline stops the slice.
  const timed = createGrid();
  const timedBuilder = createGridBuilder();
  let clock = 0;
  let reads = 0;
  const now = () => {
    reads += 1;
    clock += 1;
    return clock;
  };
  assert.equal(advanceBuilder(timedBuilder, timed, history, 3, now), false);
  assert.ok(timedBuilder.next >= 16 && timedBuilder.next <= 64, String(timedBuilder.next));
  assert.ok(reads >= 2);

  // An empty history is complete at once.
  const blank = createGrid();
  assert.equal(advanceBuilder(createGridBuilder(), blank, [], 0), true);
  assert.equal(blank.building, false);
});

test("a front trim between two slices does not make the builder skip ops", () => {
  const full = sampleHistory(400);
  const history = [...full];
  const grid = createGrid();
  const builder = createGridBuilder();
  for (let i = 0; i < 8; i += 1) advanceBuilder(builder, grid, history, 0);
  assert.equal(builder.done, false);
  const folded = builder.next;
  assert.ok(folded > 100 && folded < 300, String(folded));
  history.splice(0, 100); // the room's oldest ops are trimmed
  advanceBuilder(builder, grid, history, 0);
  assert.equal(builder.next, folded - 100 + 16, "it carried on from the op it had reached");
  while (!advanceBuilder(builder, grid, history, 0)) { /* keep going */ }
  const expected = buildAll(history);
  for (let i = 0; i < expected.cells.length; i += 1) {
    if (expected.cells[i] === PAINT) assert.equal(grid.cells[i], PAINT, `cell ${i} of a remaining op`);
  }

  // When the op it had reached was trimmed away too, it starts again from the front.
  const second = [...full];
  const again = createGrid();
  const restart = createGridBuilder();
  advanceBuilder(restart, again, second, 0);
  assert.equal(restart.next, 16);
  second.splice(0, 100);
  advanceBuilder(restart, again, second, 0);
  assert.equal(restart.next, 16, "restarted at index 0");
  while (!advanceBuilder(restart, again, second, 0)) { /* keep going */ }
  for (let i = 0; i < expected.cells.length; i += 1) {
    if (expected.cells[i] === PAINT) assert.equal(again.cells[i], PAINT);
  }
});

test("the builder owns the grid until it is done, then live ops are folded with markOp", () => {
  const history = sampleHistory(120, 33);
  // A stroke that starts before the build and carries on during and after it.
  const settings = settingsFor("crayon", 30);
  const part = (points, extra = {}) => ({ kind: "draw", strokeId: "live", userId: "u9", points, ...extra });
  history.push({ ...part(line(300, 2300, 400, 2300), { settings }), opId: 500 });

  const grid = createGrid();
  const builder = createGridBuilder();
  advanceBuilder(builder, grid, history, 0);
  assert.equal(builder.done, false);

  // An op stored during the build: markOp leaves it to the builder (which will
  // meet it in the history, in order, knowing the stroke it belongs to).
  const during = { ...part(line(700, 2300, 800, 2300)), opId: 501 };
  const before = Uint8Array.from(grid.cells);
  markOp(grid, during);
  assert.deepEqual(grid.cells, before);
  assert.equal(grid.blind, false, "a continuation met out of order does not blind the grid");
  history.push(during);

  while (!advanceBuilder(builder, grid, history, 0)) { /* keep going */ }
  assertCovered(grid, line(300, 2300, 800, 2300, 3), paintRadius(settings));

  // After the build the stroke's memory is the builder's, so the next live op joins on.
  const after = { ...part(line(1100, 2300, 1200, 2300), { end: true }), opId: 502 };
  markOp(grid, after);
  history.push(after);
  assertCovered(grid, line(800, 2300, 1200, 2300, 3), paintRadius(settings));
  assert.deepEqual(grid.cells, buildAll(history).cells, "built live or built later: the same grid");
  assert.equal(grid.blind, false);
});

test("the builder marks a Messy Bots bot's paint as MESS, and never over paint", () => {
  const person = stroke(line(1000, 1000, 1300, 1000), settingsFor("marker", 20), { opId: 1 });
  const mess = stroke(line(1150, 900, 1150, 1400), settingsFor("marker", 30), { userId: "bot:pip:messy", opId: 2 });
  const sweep = stroke(line(1150, 900, 1150, 1400), { brush: "eraser", size: 80, variation: 0 }, { userId: "bot:zed:messy", opId: 3 });
  const doodle = stroke(line(2000, 1000, 2300, 1000), settingsFor("marker", 18), { userId: "bot:fern", opId: 4 });
  const grid = buildAll([person, mess, sweep, doodle]);
  assert.equal(cellAt(grid, 1150, 1000), PAINT, "where they cross, the person's paint wins");
  assert.equal(cellAt(grid, 1150, 1300), MESS);
  assert.equal(cellAt(grid, 2100, 1000), PAINT, "a doodle bot's paint is paint");
  // The other order gives the same cells.
  const flipped = buildAll([{ ...mess, opId: 1 }, { ...person, opId: 2 }]);
  assert.equal(cellAt(flipped, 1150, 1000), PAINT);
  assert.equal(cellAt(flipped, 1150, 1300), MESS);
  // Hidden ops are in the history like any other op: they are marked too.
  assert.equal(cellAt(buildAll([{ ...person, hidden: true }]), 1100, 1000), PAINT);
  // An unreadable op anywhere in the history blinds the built grid.
  assert.equal(buildAll([person, { kind: "mystery", opId: 2 }]).blind, true);
});

// ---- mess spots ----------------------------------------------------------------------

test("spots: each is rubbed out once and credited to the first eraser", () => {
  const spots = createSpots();
  const path = line(1000, 1000, 1600, 1000, 7);
  const range = spots.add(path, 30);
  assert.deepEqual(range, { from: 0, to: 21 });
  assert.equal(spots.total, 21);
  assert.equal(spots.left, 21);

  // Mia rubs the left half; Sam then rubs the whole line.
  assert.equal(spots.eraseAlong(line(1000, 1000, 1300, 1000, 20), 58, "mia"), 12);
  assert.equal(spots.left, 9);
  assert.equal(spots.eraseAlong(line(1000, 1000, 1300, 1000, 20), 58, "mia"), 0, "rubbing the same place again scores nothing");
  assert.equal(spots.eraseAlong(path, 58, "sam"), 9);
  assert.equal(spots.left, 0, "retracing the path leaves nothing");
  assert.deepEqual([...spots.cleanedBy], [["mia", 12], ["sam", 9]]);
  assert.equal(spots.cleanedBy.get("mia") + spots.cleanedBy.get("sam"), spots.total);
  assert.equal(spots.leftIn(0, 21), 0);
});

test("spots: spacing carries across the ops of one scribble, and ranges tell scribbles apart", () => {
  const whole = createSpots();
  whole.add(line(500, 500, 1500, 500, 9), 30);

  const pieces = createSpots();
  const points = line(500, 500, 1500, 500, 9);
  const scribble = {};
  const first = pieces.add(points.slice(0, 40), 30, scribble);
  const second = pieces.add(points.slice(40), 30, scribble);
  assert.equal(pieces.total, whole.total, "one scribble sent as two ops has the same spots");
  assert.equal(first.from, 0);
  assert.equal(second.from, first.to);
  assert.equal(second.to, pieces.total);

  const other = pieces.add(line(500, 900, 800, 900, 9), 30, {});
  assert.equal(other.to - other.from, 11);
  // An eraser stroke reaches from its previous op's last point (`from`).
  assert.equal(pieces.eraseAlong([{ x: 800, y: 900 }], 20, "mia", { x: 500, y: 900 }), 11);
  assert.equal(pieces.leftIn(other.from, other.to), 0);
  assert.equal(pieces.leftIn(first.from, second.to), whole.total);
  // A tiny eraser between two spots touches neither; a marker is not this module's business.
  assert.equal(pieces.eraseAlong([{ x: 515, y: 500 }], 5, "mia"), 0);
  assert.equal(pieces.eraseAlong([{ x: 515, y: 500 }], 0, "mia"), 0);
  // Mess off the page makes no spots.
  assert.equal(createSpots().add([{ x: -50, y: -50 }, { x: -20, y: -20 }], 30).to, 0);
});

test("spots: a trace can be planned first, so an eraser rubs out no more than it is allowed", () => {
  const spots = createSpots();
  const path = line(1000, 1000, 1600, 1000, 7);
  spots.add(path, 30); // 21 spots, 30 px apart
  const r = 40;

  // The whole line: every spot, and nothing is rubbed out by asking. `last` is
  // the point from which the last spot (at x = 1600) is first within reach.
  const reachesEnd = path.findIndex((point) => 1600 - point.x <= r);
  const whole = spots.planAlong(path, r);
  assert.deepEqual(whole, { first: 0, last: reachesEnd, to: path.length, count: 21 });
  assert.equal(spots.left, 21);
  assert.equal(spots.cleanedBy.size, 0);

  // A limit: the plan stops before the point that would take it past, and the
  // eraser drawn along that much of the path rubs out exactly what was planned.
  for (const limit of [0, 1, 5, 12, 20, 21, 500]) {
    const fresh = createSpots();
    fresh.add(path, 30);
    const plan = fresh.planAlong(path, r, limit);
    assert.ok(plan.count <= limit, `limit ${limit}: planned ${plan.count}`);
    assert.equal(plan.count, Math.min(limit, 21) === 0 ? 0 : plan.count);
    if (limit >= 21) assert.equal(plan.to, path.length);
    if (limit === 0) assert.deepEqual(plan, { first: -1, last: -1, to: 0, count: 0 });
    assert.equal(fresh.eraseAlong(path.slice(0, plan.to), r, "helper"), plan.count);
    // One more point would have been too many (when the plan was cut short).
    if (plan.to < path.length) {
      const more = createSpots();
      more.add(path, 30);
      assert.ok(more.eraseAlong(path.slice(0, plan.to + 1), r, "helper") > limit);
    }
  }

  // Someone else rubs part of it out meanwhile: the planned trace then rubs out less, never more.
  const shared = createSpots();
  shared.add(path, 30);
  const plan = shared.planAlong(path, r, 10);
  shared.eraseAlong(line(1000, 1000, 1100, 1000, 20), 58, "mia");
  assert.ok(shared.eraseAlong(path.slice(0, plan.to), r, "helper") < plan.count);

  // A path whose start is already clean: first and last say where the mess is.
  const partly = createSpots();
  partly.add(path, 30);
  partly.eraseAlong(line(1000, 1000, 1300, 1000, 20), 20, "mia");
  const rest = partly.planAlong(path, r);
  assert.ok(rest.first > 30 && rest.last === reachesEnd && rest.to === path.length, JSON.stringify(rest));
  assert.equal(rest.count, partly.left);
  // Tracing only from just before the first point that reaches mess rubs out the same spots.
  assert.equal(partly.eraseAlong(path.slice(rest.first - 1, rest.last + 1), r, "helper"), rest.count);
  // Nothing to plan: no radius, no points, a clean page.
  assert.deepEqual(partly.planAlong(path, r), { first: -1, last: -1, to: path.length, count: 0 });
  assert.deepEqual(spots.planAlong(path, 0), { first: -1, last: -1, to: 0, count: 0 });
  assert.deepEqual(spots.planAlong(null, r), { first: -1, last: -1, to: 0, count: 0 });
  assert.deepEqual(spots.planAlong([{ x: NaN, y: 1 }], r), { first: -1, last: -1, to: 0, count: 0 });
});

// ---- cost ------------------------------------------------------------------------------

test("markOp stays cheap for an ordinary 42-point op", () => {
  const rnd = seeded(8);
  const cases = [
    ["bot marker 18", settingsFor("marker", 18), 7],
    ["marker 24", settingsFor("marker", 24), 9],
    ["paint 40", settingsFor("paint", 40), 9],
    ["oil 60", settingsFor("oil", 60), 12],
    ["glow 60", settingsFor("glow", 60), 12],
  ];
  for (const [label, settings, step] of cases) {
    const ops = [];
    for (let i = 0; i < 400; i += 1) {
      const x = 300 + rnd() * 3400;
      const y = 300 + rnd() * 1900;
      const points = [];
      let heading = rnd() * 6.28;
      let px = x;
      let py = y;
      for (let j = 0; j < 42; j += 1) {
        points.push({ x: px, y: py, pressure: 0.6 });
        heading += (rnd() - 0.5) * 0.6;
        px += Math.cos(heading) * step;
        py += Math.sin(heading) * step;
      }
      ops.push(stroke(points, settings));
    }
    const grid = createGrid();
    for (const op of ops.slice(0, 50)) markOp(grid, op); // warm up
    let best = Infinity;
    for (let round = 0; round < 5; round += 1) {
      const fresh = createGrid();
      const started = performance.now();
      for (const op of ops) markOp(fresh, op);
      best = Math.min(best, ((performance.now() - started) * 1000) / ops.length);
    }
    console.log(`markOp ${label}: ${best.toFixed(1)} microseconds per 42-point op`);
    assert.ok(best < 50, `${label}: ${best.toFixed(1)} microseconds per op (budget 50)`);
  }
  // A free-window search over a busy grid.
  const busy = buildAll(sampleHistory(900, 3));
  const started = performance.now();
  for (let i = 0; i < 50; i += 1) freeWindows(busy, 16, 16);
  const each = (performance.now() - started) / 50;
  console.log(`freeWindows: ${each.toFixed(3)} ms on a grid ${Math.round((100 * (GRID_W * GRID_H - count(busy, FREE))) / (GRID_W * GRID_H))}% full`);
  assert.ok(each < 2);
  // markPoints is the low-level form of the same marking.
  const direct = createGrid();
  markPoints(direct, [{ x: 100, y: 100 }], 30, PAINT);
  assert.equal(cellAt(direct, 100, 100), PAINT);
  assert.equal(cellAt(direct, 125, 100), PAINT);
  assert.equal(cellAt(direct, 200, 100), FREE);
});
