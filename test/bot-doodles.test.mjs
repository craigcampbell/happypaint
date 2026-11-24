// What the paint bots draw (server/botDoodles.js): shapes, pacing, brushes.
//
//   node --test test/bot-doodles.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";

import { BOTS } from "../src/data/bots.js";
import { createSpots, paintRadius } from "../server/botCanvas.js";
import {
  BOT_DABS,
  DOODLES,
  DOODLE_BOX,
  DOODLE_MAX_ROT,
  DOODLE_SPACING,
  MESSES,
  MESS_BOX,
  MESS_INKS,
  MESS_SPACING,
  SPEEDS,
  WANDER_BOX,
  brushSettings,
  doodleBrush,
  isSkinLikeHex,
  messBrush,
  placeStrokes,
  seeded,
  strokeArea,
  timeStroke,
  wanderLine,
} from "../server/botDoodles.js";

// The brush engine's relative imports have no extension: register the lab's
// resolve hook before importing it (as scripts/lab/make-golden-ops.mjs does).
register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { getAuthoringDab, normalizeInlineDab } = await import("../src/utils/brushes.js");

const SEEDS = 50;
const LARGEST_DOODLE_BRUSH = 22;

function pathLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return length;
}

function properCross(a, b, c, d) {
  const side = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = side(c, d, a);
  const d2 = side(c, d, b);
  const d3 = side(a, b, c);
  const d4 = side(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

// How many pairs of segments that are not neighbours cross. A closed outline's
// first and last segments are neighbours: they meet at its start.
function selfCrossings(points, closed) {
  const segments = points.length - 1;
  let crossings = 0;
  for (let i = 0; i < segments; i += 1) {
    for (let j = i + 2; j < segments; j += 1) {
      if (closed && i === 0 && j === segments - 1) continue;
      if (properCross(points[i], points[i + 1], points[j], points[j + 1])) crossings += 1;
    }
  }
  return crossings;
}

function boundsOf(strokes) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      x0 = Math.min(x0, point.x);
      y0 = Math.min(y0, point.y);
      x1 = Math.max(x1, point.x);
      y1 = Math.max(y1, point.y);
    }
  }
  return { x0, y0, x1, y1, area: (x1 - x0) * (y1 - y0) };
}

function assertPointsOk(points, box, label) {
  for (const point of points) {
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `${label}: finite`);
    assert.ok(point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h,
      `${label}: (${point.x}, ${point.y}) is inside the box`);
    assert.equal(point.x * 4, Math.round(point.x * 4), `${label}: x on a quarter pixel`);
    assert.equal(point.y * 4, Math.round(point.y * 4), `${label}: y on a quarter pixel`);
    assert.ok(point.pressure >= 0.06 && point.pressure <= 1, `${label}: pressure ${point.pressure}`);
  }
}

// One doodle as the engine will place it: seeded shape, small random turn.
function placeDoodle(name, seed, box) {
  const rnd = seeded(seed);
  const shape = DOODLES[name](rnd);
  const rot = (rnd() * 2 - 1) * DOODLE_MAX_ROT;
  return { shape, placed: placeStrokes(shape, box, { spacing: DOODLE_SPACING, rot }) };
}

test("the bots' compact dabs are the brushes' own authoring dabs", () => {
  assert.deepEqual(Object.keys(BOT_DABS), ["marker", "crayon", "paint", "pencil"]);
  for (const brush of Object.keys(BOT_DABS)) {
    const authoring = getAuthoringDab(brush);
    assert.equal(authoring.version, 3, brush);
    assert.deepEqual(normalizeInlineDab(BOT_DABS[brush]), authoring.dab, brush);
  }
});

test("there are at least twelve doodles, and each is plain line work", () => {
  const names = Object.keys(DOODLES);
  assert.ok(names.length >= 12, `${names.length} doodles`);
  for (const name of names) {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const shape = DOODLES[name](seeded(seed * 7919));
      assert.ok(shape.length >= 1, `${name}: at least one stroke`);
      for (const stroke of shape) {
        assert.ok(stroke.nodes.length >= 2 && stroke.nodes.length <= 40, `${name}: ${stroke.nodes.length} nodes`);
        assert.ok(stroke.ink === 0 || stroke.ink === 1, `${name}: ink is one of the bot's two`);
        assert.equal(typeof stroke.closed, "boolean");
        assert.equal(typeof stroke.taper, "boolean");
        for (const node of stroke.nodes) {
          for (const key of ["x", "y", "ox", "oy"]) assert.ok(Number.isFinite(node[key]), `${name}: node ${key}`);
          assert.ok(node.x >= 0 && node.x <= 1 && node.y >= 0 && node.y <= 1, `${name}: node inside the unit box`);
        }
      }
      // The same seed always draws the same doodle.
      assert.deepEqual(DOODLES[name](seeded(seed * 7919)), shape);
    }
  }
});

test("doodle strokes stay in the box, never touch each other, never cross themselves", () => {
  // The smallest box with the largest brush is the tightest case there is.
  const smallest = { x: 1000.3, y: 700.7, w: DOODLE_BOX.min, h: DOODLE_BOX.min };
  const largest = { x: 2000, y: 1100, w: DOODLE_BOX.max, h: DOODLE_BOX.max };
  const clearance = 1.6 * LARGEST_DOODLE_BRUSH;
  for (const name of Object.keys(DOODLES)) {
    let closest = Infinity;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      for (const box of [smallest, largest]) {
        const { shape, placed } = placeDoodle(name, seed * 7919, box);
        const label = `${name} seed ${seed} box ${box.w}`;
        assert.equal(placed.length, shape.length, `${label}: every stroke was placed`);
        for (const stroke of placed) {
          assert.ok(stroke.points.length >= 2, `${label}: a stroke has points`);
          assertPointsOk(stroke.points, box, label);
          assert.equal(selfCrossings(stroke.points, stroke.closed), 0, `${label}: a stroke crosses itself`);
          if (stroke.closed) {
            const first = stroke.points[0];
            const last = stroke.points[stroke.points.length - 1];
            assert.ok(Math.hypot(first.x - last.x, first.y - last.y) < 0.01, `${label}: a closed outline ends where it began`);
          }
        }
        if (box !== smallest) continue;
        // No point of one stroke within 1.6 brush widths of any point of
        // another: no exemption at endpoints, joints or anywhere else.
        for (let a = 0; a < placed.length; a += 1) {
          for (let b = a + 1; b < placed.length; b += 1) {
            for (const p of placed[a].points) {
              for (const q of placed[b].points) {
                closest = Math.min(closest, Math.hypot(p.x - q.x, p.y - q.y));
              }
            }
          }
        }
        assert.ok(closest >= clearance, `${label}: strokes come within ${closest.toFixed(1)} px (need ${clearance})`);
      }
    }
  }
});

test("a doodle's line covers at most 45% of its own bounding box (no fills, no hatching)", () => {
  // doodleBrush never hands a small box a fat line: find the widest it gives each end of the range.
  const widestAt = (boxSize) => {
    let widest = 0;
    for (let seed = 1; seed <= 400; seed += 1) widest = Math.max(widest, doodleBrush(seeded(seed), boxSize).size);
    return widest;
  };
  const cases = [
    [DOODLE_BOX.min, widestAt(DOODLE_BOX.min)],
    [DOODLE_BOX.max, widestAt(DOODLE_BOX.max)],
  ];
  assert.deepEqual(cases, [[220, 17], [420, 22]]);
  for (const name of Object.keys(DOODLES)) {
    for (const [boxSize, brush] of cases) {
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const { placed } = placeDoodle(name, seed * 7919, { x: 500, y: 500, w: boxSize, h: boxSize });
        let length = 0;
        for (const stroke of placed) length += pathLength(stroke.points);
        const share = (length * brush) / boundsOf(placed).area;
        assert.ok(share <= 0.45, `${name} seed ${seed} in a ${boxSize} box with a ${brush} brush: ${Math.round(share * 100)}%`);
        // strokeArea is that same length-times-width estimate.
        const summed = placed.reduce((total, stroke) => total + strokeArea(stroke.points, brush), 0);
        assert.ok(Math.abs(summed - length * brush) < 1e-6);
      }
    }
  }
});

test("mess is one scribble inside its box with plenty to rub out", () => {
  assert.deepEqual(Object.keys(MESSES), ["coil", "tangle", "swirl", "splat"]);
  const smallest = { x: 1200.5, y: 800.25, w: MESS_BOX.minW, h: MESS_BOX.minH };
  const largest = { x: 300, y: 300, w: MESS_BOX.maxW, h: MESS_BOX.maxH };
  for (const name of Object.keys(MESSES)) {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      for (const box of [smallest, largest]) {
        const shape = MESSES[name](seeded(seed * 104729));
        assert.equal(shape.length, 1, `${name}: one stroke`);
        assert.equal(shape[0].closed, false);
        assert.equal(shape[0].taper, false);
        const placed = placeStrokes(shape, box, { spacing: MESS_SPACING });
        assert.equal(placed.length, 1);
        assertPointsOk(placed[0].points, box, `${name} seed ${seed}`);
        const spots = createSpots();
        spots.add(placed[0].points, 30);
        assert.ok(spots.total >= 60, `${name} seed ${seed} in ${box.w} x ${box.h}: ${spots.total} spots`);
        assert.ok(placed[0].points.length <= 2000);
        // A scribble fills its box. The play area is 1600 px and a 375 px
        // phone shows it at about 0.196 screen px per world px, so a scribble
        // must be at least 357 px across (70 px on that screen) before its
        // line width is even counted.
        let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
        for (const point of placed[0].points) {
          x0 = Math.min(x0, point.x); x1 = Math.max(x1, point.x);
          y0 = Math.min(y0, point.y); y1 = Math.max(y1, point.y);
        }
        assert.ok(x1 - x0 >= 0.92 * box.w, `${name} seed ${seed}: ${x1 - x0} px wide in a ${box.w} px box`);
        assert.ok(y1 - y0 >= 0.92 * box.h, `${name} seed ${seed}: ${y1 - y0} px tall in a ${box.h} px box`);
        assert.ok((Math.max(x1 - x0, y1 - y0) + 26) * 0.196 >= 70, `${name} seed ${seed}: under 70 px on a phone`);
        // ...and stays a size the round's budgets were made for (5.5): no
        // more than 16 ops to draw at 240 ms an op.
        assert.ok(timeStroke(placed[0].points, SPEEDS.mess).durationMs <= 3400, `${name} seed ${seed}: ${timeStroke(placed[0].points, SPEEDS.mess).durationMs} ms`);
      }
    }
  }
  assert.deepEqual(MESS_BOX, { minW: 400, maxW: 480, minH: 300, maxH: 360 });
});

test("timeStroke paces a stroke like a hand", () => {
  const check = (points, speed, label, capMs = 6000) => {
    const timed = timeStroke(points, speed);
    assert.equal(timed.points.length, points.length);
    assert.equal(timed.points[0].t, 0);
    assert.ok(Math.abs(timed.length - pathLength(points)) < 1e-6);
    for (let i = 1; i < timed.points.length; i += 1) {
      const gap = timed.points[i].t - timed.points[i - 1].t;
      assert.ok(gap > 0, `${label}: times strictly increase`);
      assert.ok(gap <= 400, `${label}: a ${gap} ms gap`);
      assert.equal(timed.points[i].x, points[i].x);
      assert.equal(timed.points[i].y, points[i].y);
      assert.equal(timed.points[i].pressure, points[i].pressure);
    }
    assert.equal(timed.durationMs, timed.points[timed.points.length - 1].t);
    assert.ok(timed.durationMs <= capMs, `${label}: ${timed.durationMs} ms`);
    return timed;
  };
  let longestDoodle = 0;
  for (const name of Object.keys(DOODLES)) {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const { placed } = placeDoodle(name, seed * 7919, { x: 900, y: 600, w: DOODLE_BOX.max, h: DOODLE_BOX.max });
      for (const stroke of placed) longestDoodle = Math.max(longestDoodle, check(stroke.points, SPEEDS.doodle, name).durationMs);
    }
  }
  let longestMess = 0;
  for (const name of Object.keys(MESSES)) {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const placed = placeStrokes(MESSES[name](seeded(seed * 104729)), { x: 900, y: 600, w: MESS_BOX.maxW, h: MESS_BOX.maxH }, { spacing: MESS_SPACING });
      const timed = check(placed[0].points, SPEEDS.mess, name);
      longestMess = Math.max(longestMess, timed.durationMs);
      // The sweep and the helper retrace the same path with an eraser. The
      // helper is slower than the bot that drew it, so retracing a whole
      // scribble can run past 6 s: an eraser cuts as it goes (no client holds
      // it in a buffer), and the engine may split it wherever it likes.
      check(placed[0].points, SPEEDS.sweep, `${name} sweep`);
      check(placed[0].points, SPEEDS.helper, `${name} helper`, 8000);
    }
  }
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const wander = wanderLine(seeded(seed * 31), () => true, { x: 700, y: 500, ...WANDER_BOX });
    assert.equal(wander.length, 1);
    check(wander[0].points, SPEEDS.doodle, "wander");
  }
  console.log(`longest doodle stroke ${Math.round(longestDoodle)} ms, longest scribble ${Math.round(longestMess)} ms`);

  // A straight line: slow at both ends, full speed in the middle.
  const straight = [];
  for (let x = 0; x <= 700; x += 7) straight.push({ x, y: 100, pressure: 0.7 });
  const timed = timeStroke(straight, 1.3);
  const stepAt = (i) => timed.points[i].t - timed.points[i - 1].t;
  assert.ok(stepAt(1) > stepAt(50) * 1.8, "eases in");
  assert.ok(stepAt(100) > stepAt(50) * 1.8, "eases out");
  assert.ok(Math.abs(stepAt(50) - 7 / 1.3) < 0.11, "full speed is the speed asked for");
  assert.ok(timed.durationMs > 700 / 1.3 && timed.durationMs < (700 / 1.3) * 1.4);
  // A sharp corner slows the pen.
  const corner = [...straight.slice(0, 51), ...straight.slice(0, 50).reverse().map((p) => ({ ...p, y: 100 + (350 - p.x) }))];
  const bent = timeStroke(corner, 1.3);
  assert.ok(bent.points[51].t - bent.points[50].t > stepAt(50) * 2, "slows in a tight bend");
  // Twice the speed, about half the time.
  assert.ok(Math.abs(timeStroke(straight, 2.6).durationMs * 2 - timed.durationMs) < 12);
  // Two points on the same spot still get different times; odd inputs are safe.
  const stuck = timeStroke([{ x: 5, y: 5, pressure: 0.5 }, { x: 5, y: 5, pressure: 0.5 }], 1.3);
  assert.ok(stuck.points[1].t > stuck.points[0].t);
  assert.deepEqual(timeStroke([], 1.3), { points: [], durationMs: 0, length: 0 });
  assert.deepEqual(timeStroke([{ x: 1, y: 2, pressure: 0.5 }], 1.3), { points: [{ x: 1, y: 2, pressure: 0.5, t: 0 }], durationMs: 0, length: 0 });
  assert.ok(timeStroke(straight, 0).durationMs > 0, "a bad speed falls back to the doodle speed");
});

test("brushSettings builds the settings a bot op carries", () => {
  for (const brush of ["marker", "crayon", "paint", "pencil"]) {
    const settings = brushSettings(brush, "#22B07A", 18, 123456);
    assert.deepEqual(Object.keys(settings), ["brush", "color", "size", "opacity", "variation", "seed", "v", "dab"]);
    assert.equal(settings.brush, brush);
    assert.equal(settings.color, "#22b07a");
    assert.equal(settings.size, 18);
    assert.equal(settings.opacity, 1);
    assert.equal(settings.variation, 0);
    assert.equal(settings.v, 3);
    assert.equal(settings.dab, BOT_DABS[brush]);
    assert.ok(Number.isInteger(settings.seed) && settings.seed === 123456);
    assert.ok(JSON.stringify(settings).length < 400, "small on the wire");
    assert.ok(paintRadius(settings) < 40, "and its own reach is known to the grid");
  }
  const eraser = brushSettings("eraser", "#ffffff", 82, 7);
  assert.deepEqual(eraser, { brush: "eraser", color: "#000000", size: 82, opacity: 1, variation: 0, seed: 7 });
  assert.equal("v" in eraser, false);
  assert.equal("dab" in eraser, false);
  // The seed is always an integer in the range the client uses.
  for (const seed of [0, 1.7, -5, 2 ** 31 + 9, 2 ** 40, NaN, undefined, "12"]) {
    const { seed: used } = brushSettings("marker", "#112233", 18, seed);
    assert.ok(Number.isInteger(used) && used >= 0 && used < 2 ** 31, String(seed));
  }
  assert.equal(brushSettings("marker", "#112233", 9999, 1).size, 160);
  assert.equal(brushSettings("marker", "#112233", -3, 1).size, 1);
  // Bots paint with four brushes and plain hex colours only.
  for (const brush of ["oil", "glow", "smudge", "spray", "constructor", "", undefined]) {
    assert.throws(() => brushSettings(brush, "#112233", 18, 1), RangeError);
  }
  for (const color of ["red", "#123", "rgb(1,2,3)", "#11223344", null, 5]) {
    assert.throws(() => brushSettings("marker", color, 18, 1), RangeError);
  }
});

test("doodle and mess brushes stay in their ranges", () => {
  const seen = { marker: 0, crayon: 0 };
  for (let seed = 1; seed <= 2000; seed += 1) {
    const rnd = seeded(seed);
    const boxSize = DOODLE_BOX.min + rnd() * (DOODLE_BOX.max - DOODLE_BOX.min);
    const { brush, size } = doodleBrush(rnd, boxSize);
    seen[brush] += 1;
    if (brush === "marker") assert.ok(size >= 14 && size <= 20, `marker ${size}`);
    else assert.ok(brush === "crayon" && size >= 16 && size <= 22, `crayon ${size}`);
    assert.ok(Number.isInteger(size));
  }
  assert.ok(seen.marker > 1250 && seen.marker < 1550, "about seven doodles in ten are marker");
  const mess = new Set();
  for (let seed = 1; seed <= 2000; seed += 1) {
    const { brush, size, color } = messBrush(seeded(seed));
    mess.add(color);
    assert.ok(MESS_INKS.includes(color));
    if (brush === "marker") assert.ok(size >= 26 && size <= 32, `marker ${size}`);
    else assert.ok(brush === "crayon" && size >= 28 && size <= 34, `crayon ${size}`);
    // A scribble's reach fits inside the two-cell ring kept round its box.
    assert.ok(paintRadius(brushSettings(brush, color, size, seed)) <= 50);
  }
  assert.equal(mess.size, 3);
  // A doodle's reach fits inside its two-cell ring too.
  assert.ok(paintRadius(brushSettings("crayon", "#22b07a", 22, 1)) <= 50);
  assert.ok(paintRadius(brushSettings("marker", "#22b07a", 20, 1)) <= 50);
});

test("mess inks never read as skin; the skin rule is the image check's own", () => {
  assert.deepEqual(MESS_INKS, ["#7ed957", "#8f5bf0", "#6b7c93"]);
  for (const ink of MESS_INKS) {
    assert.equal(isSkinLikeHex(ink), false, ink);
  }
  // The mess purple is also Zed's second ink (src/data/bots.js); the green and
  // the blue-grey are nobody's. Doodle bots step aside for a whole round, so
  // the two never meet on a page.
  const shared = MESS_INKS.filter((ink) => BOTS.some((bot) => bot.inks.includes(ink)));
  assert.deepEqual(shared, ["#8f5bf0"]);
  // The bots' own inks: the warm ones pass the per-pixel rule, the cool ones do not.
  const warm = BOTS.flatMap((bot) => bot.inks).filter((ink) => isSkinLikeHex(ink));
  assert.deepEqual(warm, ["#e7472d", "#ff9f1c", "#ff5fa2"]);
  // Anything that is not a colour is never waved through.
  for (const value of ["", "red", "#12", null, undefined, 7]) assert.equal(isSkinLikeHex(value), true);
  assert.equal(isSkinLikeHex("#E7472D"), true);

  // Same answers as isSkin in the worker, for 5,000 random colours.
  const source = readFileSync(new URL("../src/workers/nsfwWatcher.worker.js", import.meta.url), "utf8");
  const start = source.indexOf("function isSkin(r, g, b) {");
  const end = source.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start, "isSkin found in the worker");
  const isSkin = new Function(`${source.slice(start, end + 2)}; return isSkin;`)();
  const rnd = seeded(2026);
  let skin = 0;
  for (let i = 0; i < 5000; i += 1) {
    const r = Math.floor(rnd() * 256);
    const g = Math.floor(rnd() * 256);
    const b = Math.floor(rnd() * 256);
    const hex = `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
    const expected = isSkin(r, g, b);
    if (expected) skin += 1;
    assert.equal(isSkinLikeHex(hex), expected, hex);
  }
  assert.ok(skin > 200, "the sample had skin tones in it");
});

test("strokeArea is length times width", () => {
  assert.equal(strokeArea([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 30, y: 140 }], 20), 3000);
  assert.equal(strokeArea([{ x: 0, y: 0 }], 20), 0);
  assert.equal(strokeArea([], 20), 0);
  assert.equal(strokeArea([{ x: 0, y: 0 }, { x: 10, y: 0 }], "wide"), 0);
});

test("wanderLine meanders through free space without crossing itself", () => {
  const box = { x: 800, y: 600, ...WANDER_BOX };
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const strokes = wanderLine(seeded(seed * 31), () => true, box);
    assert.equal(strokes.length, 1, `seed ${seed}: an empty box always has room`);
    const [stroke] = strokes;
    assert.equal(stroke.closed, false);
    assert.equal(stroke.taper, true);
    assert.ok(stroke.ink === 0 || stroke.ink === 1);
    assertPointsOk(stroke.points, box, `wander seed ${seed}`);
    assert.equal(selfCrossings(stroke.points, false), 0, `wander seed ${seed} crosses itself`);
    assert.ok(pathLength(stroke.points) >= 150, `wander seed ${seed} is a real line`);
    assert.deepEqual(wanderLine(seeded(seed * 31), () => true, box), strokes, "seeded");
  }
  // No free space: no line.
  assert.deepEqual(wanderLine(seeded(1), () => false, box), []);
  // It keeps out of a taken patch in the middle of the box.
  const taken = { x: box.x + 300, y: box.y + 175, r: 80 };
  let drawn = 0;
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const strokes = wanderLine(seeded(seed * 77), (x, y) => Math.hypot(x - taken.x, y - taken.y) > taken.r, box);
    for (const stroke of strokes) {
      drawn += 1;
      for (const point of stroke.points) {
        assert.ok(Math.hypot(point.x - taken.x, point.y - taken.y) > taken.r - 12, `seed ${seed}: the line went through the taken patch`);
      }
    }
  }
  assert.ok(drawn >= SEEDS * 0.8, `${drawn} lines found room round the patch`);
});

test("seeded is a repeatable stream of numbers from 0 up to 1", () => {
  const a = seeded(42);
  const b = seeded(42);
  const c = seeded(43);
  let differs = false;
  for (let i = 0; i < 1000; i += 1) {
    const value = a();
    assert.equal(value, b());
    if (value !== c()) differs = true;
    assert.ok(value >= 0 && value < 1);
  }
  assert.equal(differs, true);
  // The same generator the homepage bots use. It has lived in the poster
  // component and, since the homepage work, in the poster's shared stroke
  // maths: whichever of the two this tree has.
  const HOMES = ["../src/utils/posterStrokes.js", "../src/components/JamPoster.jsx"];
  const sources = HOMES.map((path) => new URL(path, import.meta.url)).filter((url) => existsSync(url)).map((url) => readFileSync(url, "utf8"));
  const poster = sources.find((text) => text.includes("function seeded(seed) {"));
  assert.ok(poster, `seeded found in one of ${HOMES.join(", ")}`);
  const start = poster.indexOf("function seeded(seed) {");
  const end = poster.indexOf("\n}\n", start);
  assert.ok(end > start, "the end of seeded found");
  const theirs = new Function(`${poster.slice(start, end + 2)}; return seeded;`)();
  const mine = seeded(987654321);
  const posterStream = theirs(987654321);
  for (let i = 0; i < 100; i += 1) assert.equal(mine(), posterStream());
});
