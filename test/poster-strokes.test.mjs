// Pure geometry behind the homepage poster: loop fills, coverage, and the guard
// that keeps back-and-forth scan fills from coming back.
// Run: node --test test/poster-strokes.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  boxSpiral,
  clipBand,
  contourFill,
  distanceField,
  isoLoops,
  keepNeeded,
  layeredFill,
  pathLength,
  resample,
  seeded,
  smooth,
  stamp,
} from '../src/utils/posterStrokes.js';
import {
  components,
  regionMask,
  rgbToLab,
  scanTriples,
  splitLong,
  thin,
  tracePaths,
} from '../scripts/poster/raster.mjs';

const W = 100;
const H = 100;
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

const maskOf = (w, h, inside) => {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (inside(x, y)) mask[y * w + x] = 1;
  return mask;
};
// A letter's straight stem, filled the way the poster fills a letter (the
// letter rasterised at `cell` px: markers of 0.09 and `touch` em, a bleed of
// 0.011 em), then drawn four times larger, as on a desktop headline. Returns
// the barest column of the stem's middle part: 1 means a full-height hairline
// of paper. The poster's second marker is 0.04 em (LETTER_TOUCH); it was 0.05
// when the hairline was found.
const stemHairline = (width, ridge, cell, touch = 0.04) => {
  const scale = 4;
  const w = width + 8;
  const h = 88;
  const mask = maskOf(w, h, (x, y) => x >= 4 && x < 4 + width && y >= 4 && y < 84);
  const { strokes } = layeredFill(mask, w, h, [0.09 * cell, touch * cell], {
    bleed: 0.011 * cell, spacing: 0.3, ridge, rand: seeded(73), touch: { bridge: 3, minLength: 1.5 },
  });
  const paper = new Uint8Array(w * scale * h * scale).fill(1);
  for (const stroke of strokes) {
    stamp(paper, w * scale, h * scale, stroke.points.map(([x, y]) => [(x + 0.5) * scale - 0.5, (y + 0.5) * scale - 0.5]), stroke.width * scale, 0);
  }
  let barest = 0;
  for (let x = 4 * scale; x < (4 + width) * scale; x += 1) {
    let bare = 0;
    for (let y = 14 * scale; y < 74 * scale; y += 1) bare += paper[y * w * scale + x];
    barest = Math.max(barest, bare / (60 * scale));
  }
  return { barest, strokes };
};

test('layeredFill with a ridge allowance leaves no hairline down a straight stem', () => {
  // Without it: the two laps of the wide marker only just meet in the middle
  // of some stems (16 px wide at a 96 px cell, 12 px at the poster's 72), the
  // grid calls the stem covered, and drawn larger a ruler-straight line of
  // paper runs its whole height. That was the letter I on a desktop.
  assert.equal(stemHairline(16, 0, 96, 0.05).barest, 1, 'the hairline this test is about');
  assert.equal(stemHairline(12, 0, 72, 0.05).barest, 1, 'and at the cell the poster uses');
  // With the allowance the poster passes for letters (JamPoster.jsx,
  // glyphFill), at every stem width, and with no flurry of extra strokes.
  for (const cell of [72, 96]) {
    for (const touch of [0.04, 0.05]) {
      for (let width = 8; width <= 44; width += 1) {
        const { barest, strokes } = stemHairline(width, 0.75, cell, touch);
        const what = `a ${width} px stem at a ${cell} px cell, second marker ${touch} em`;
        assert.ok(barest <= 0.05, `${what}: the barest column is ${(barest * 100).toFixed(0)}% paper`);
        assert.ok(strokes.length >= 1 && strokes.length <= stemHairline(width, 0, cell, touch).strokes.length + 1, `${what}: ${strokes.length} strokes`);
      }
    }
  }
  // Nothing changes for a caller that does not ask (the picture generator):
  // the default is no allowance.
  const disc = maskOf(W, H, (x, y) => (x - 50) ** 2 + (y - 50) ** 2 <= 30 * 30);
  assert.deepEqual(contourFill(disc, W, H, 8, { bleed: 1, rand: seeded(4) }), contourFill(disc, W, H, 8, { bleed: 1, rand: seeded(4), ridge: 0 }));
});

const starTest = (outer, inner) => {
  const corners = [];
  for (let i = 0; i < 10; i += 1) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const radius = i % 2 ? inner : outer;
    corners.push([50 + Math.cos(angle) * radius, 50 + Math.sin(angle) * radius]);
  }
  return (x, y) => {
    let inside = false;
    for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
      const [xi, yi] = corners[i];
      const [xj, yj] = corners[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
};
const SHAPES = {
  disc: maskOf(W, H, (x, y) => (x - 50) ** 2 + (y - 50) ** 2 <= 30 * 30),
  ring: maskOf(W, H, (x, y) => {
    const d = (x - 50) ** 2 + (y - 50) ** 2;
    return d <= 38 * 38 && d >= 20 * 20;
  }),
  bar: maskOf(W, H, (x, y) => x >= 30 && x < 70 && y >= 44 && y < 56),
  ell: maskOf(W, H, (x, y) => (x >= 20 && x < 40 && y >= 20 && y < 80) || (x >= 20 && x < 80 && y >= 60 && y < 80)),
  star: maskOf(W, H, starTest(42, 17)),
};

// Fraction of the mask that a set of strokes covers, and how far outside the
// mask the paint reaches (pixel centre to the nearest mask pixel centre).
const coverage = (mask, strokes, w = W, h = H) => {
  const paint = new Uint8Array(w * h);
  for (const stroke of strokes) stamp(paint, w, h, stroke.points, stroke.width, 1);
  const outside = distanceField(Uint8Array.from(mask, value => 1 - value), w, h).field;
  let area = 0;
  let covered = 0;
  let overshoot = 0;
  for (let i = 0; i < w * h; i += 1) {
    if (mask[i]) { area += 1; if (paint[i]) covered += 1; }
    else if (paint[i]) overshoot = Math.max(overshoot, outside[i] + 0.5);
  }
  return { covered: covered / area, overshoot };
};
const total = strokes => strokes.reduce((sum, points) => sum + pathLength(points), 0);

test('seeded: repeatable, in [0, 1), different per seed', () => {
  const a = seeded(7);
  const b = seeded(7);
  const c = seeded(8);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  for (const value of first) assert.ok(value >= 0 && value < 1);
});

test('1. distanceField: exact distances, zero outside, grid edge counts as outside', () => {
  const square = maskOf(20, 20, (x, y) => x >= 5 && x < 15 && y >= 5 && y < 15);
  const { field, max } = distanceField(square, 20, 20);
  assert.equal(max, 4.5);
  assert.equal(field[5 * 20 + 5], 0.5); // corner pixel: one step from an outside pixel centre
  assert.equal(field[9 * 20 + 9], 4.5);
  for (let i = 0; i < 400; i += 1) if (!square[i]) assert.equal(field[i], 0);

  const full = new Uint8Array(12 * 8).fill(1);
  const edge = distanceField(full, 12, 8);
  for (const value of edge.field) assert.ok(Number.isFinite(value) && value > 0);
  assert.equal(edge.max, 3.5); // 8 rows: the middle rows are 4 pixel centres from the outside
  assert.equal(edge.field[0], 0.5);

  const empty = distanceField(new Uint8Array(30), 6, 5);
  assert.equal(empty.max, 0);
});

test('2. isoLoops: closed loops at the right distance', () => {
  const disc = maskOf(40, 40, (x, y) => (x - 20) ** 2 + (y - 20) ** 2 <= 12 * 12);
  const dist = distanceField(disc, 40, 40);
  const loops = isoLoops(dist.field, 40, 40, 4);
  assert.equal(loops.length, 1);
  for (const [x, y] of loops[0]) {
    const radius = Math.hypot(x - 20, y - 20);
    assert.ok(Math.abs(radius - 8) <= 0.75, `radius ${radius}`);
  }
  // Closed: the last point is next to the first.
  const loop = loops[0];
  assert.ok(Math.hypot(loop[0][0] - loop[loop.length - 1][0], loop[0][1] - loop[loop.length - 1][1]) < 1.5);

  const ringDist = distanceField(SHAPES.ring, W, H);
  const ringLoops = isoLoops(ringDist.field, W, H, 4);
  assert.equal(ringLoops.length, 2);
  for (const level of [0.5, 2, 4, 8]) {
    for (const item of isoLoops(ringDist.field, W, H, level)) assert.ok(item.length >= 3);
  }
  assert.deepEqual(isoLoops(ringDist.field, W, H, ringDist.max + 1), []);

  // A mask that fills its grid still gives a closed loop inside the grid.
  const full = new Uint8Array(30 * 20).fill(1);
  const fullLoops = isoLoops(distanceField(full, 30, 20).field, 30, 20, 2);
  assert.equal(fullLoops.length, 1);
  for (const [x, y] of fullLoops[0]) assert.ok(x >= 0 && x <= 29 && y >= 0 && y <= 19);
});

test('pathLength, resample and smooth', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(pathLength(square), 30);
  assert.equal(pathLength(square, true), 40);
  assert.equal(pathLength([[3, 4]]), 0);

  const open = resample([[0, 0], [10, 0]], 2.5);
  assert.deepEqual(open, [[0, 0], [2.5, 0], [5, 0], [7.5, 0], [10, 0]]);

  const closed = resample(square, 4, true);
  assert.equal(closed.length, 10);
  assert.notDeepEqual(closed[0], closed[closed.length - 1]);
  assert.ok(Math.abs(pathLength(closed, true) - 40) < 4);
  assert.ok(resample([[0, 0], [1, 0], [1, 1]], 50, true).length >= 6);

  const jagged = [[0, 0], [1, 4], [2, 0], [3, 4], [4, 0]];
  const smoothed = smooth(jagged, 1);
  assert.deepEqual(smoothed[0], [0, 0]);
  assert.deepEqual(smoothed[4], [4, 0]);
  assert.deepEqual(smoothed[1], [1, 2]);
  assert.equal(smooth(square, 1, true).length, 4);
  assert.deepEqual(smooth(square, 1, true)[0], [2.5, 2.5]);
});

test('3. contourFill covers shapes and stays inside them', () => {
  const floor = { disc: 0.99, ring: 0.99, bar: 0.95, ell: 0.96, star: 0.88 };
  const brush = 8;
  const bleed = 1;
  for (const [name, mask] of Object.entries(SHAPES)) {
    for (const seed of SEEDS) {
      const strokes = contourFill(mask, W, H, brush, { bleed, rand: seeded(seed) });
      assert.ok(strokes.length > 0, `${name} seed ${seed}: no strokes`);
      const { covered, overshoot } = coverage(mask, strokes.map(points => ({ width: brush, points })));
      assert.ok(covered >= floor[name], `${name} seed ${seed}: covered ${(100 * covered).toFixed(1)}%`);
      assert.ok(overshoot <= bleed + 1.5, `${name} seed ${seed}: paint ${overshoot.toFixed(2)} px outside`);
    }
  }
});

test('4. contourFill returns nothing for a region thinner than the marker', () => {
  const sliver = maskOf(W, H, (x, y) => x >= 20 && x < 80 && y >= 49 && y < 52);
  assert.deepEqual(contourFill(sliver, W, H, 8, { rand: seeded(1) }), []);
  assert.deepEqual(contourFill(new Uint8Array(W * H), W, H, 8, { rand: seeded(1) }), []);
});

test('5. layeredFill: the second marker closes the gaps with real strokes', () => {
  for (const [name, mask] of Object.entries(SHAPES)) {
    for (const seed of SEEDS) {
      const { strokes, bare } = layeredFill(mask, W, H, [10, 5], { bleed: 1.5, rand: seeded(seed) });
      assert.ok(bare <= 0.03, `${name} seed ${seed}: ${(100 * bare).toFixed(1)}% bare`);
      assert.ok(strokes.some(stroke => stroke.width === 10));
      for (const stroke of strokes) {
        assert.ok(stroke.width === 10 || stroke.width === 5);
        if (stroke.width === 5) assert.ok(pathLength(stroke.points) >= 5, `${name} seed ${seed}: a ${pathLength(stroke.points).toFixed(1)} px touch-up`);
      }
      // Widest marker first.
      const firstFine = strokes.findIndex(stroke => stroke.width === 5);
      if (firstFine >= 0) assert.ok(strokes.slice(firstFine).every(stroke => stroke.width === 5));
    }
  }
  const sliver = maskOf(W, H, (x, y) => x >= 20 && x < 80 && y >= 49 && y < 51);
  const thinOut = layeredFill(sliver, W, H, [10, 5], { bleed: 1.5, rand: seeded(1) });
  assert.deepEqual(thinOut.strokes, []);
  assert.equal(thinOut.bare, 1);
});

test('6. keepNeeded keeps only the parts that still have paper under them', () => {
  const brush = 8;
  const strokes = contourFill(SHAPES.disc, W, H, brush, { bleed: 1, rand: seeded(3) });
  assert.deepEqual(keepNeeded(strokes, new Uint8Array(W * H), W, H, brush), []);

  const kept = keepNeeded(strokes, new Uint8Array(W * H).fill(1), W, H, brush);
  assert.ok(Math.abs(total(kept) - total(strokes)) <= 0.01 * total(strokes));

  // Only the right half still needs paint.
  const half = maskOf(W, H, x => x >= 50);
  for (const minLength of [0.4 * brush, 12, 30]) {
    const part = keepNeeded(strokes, half, W, H, brush, { minLength, dots: false });
    assert.ok(part.length > 0);
    assert.ok(total(part) < total(strokes));
    for (const points of part) {
      assert.ok(pathLength(points) >= minLength);
      for (const [x] of points) assert.ok(x >= 50 - brush / 2 - 3 * brush, 'a kept point is far from any needed pixel');
    }
  }
  // dots: true turns the leftovers into dabs instead of dropping them.
  const spot = maskOf(W, H, (x, y) => x === 50 && y === 21);
  const dropped = keepNeeded(strokes, spot, W, H, brush, { bridge: 0, minLength: 40 });
  const dabbed = keepNeeded(strokes, spot, W, H, brush, { bridge: 0, minLength: 40, dots: true });
  assert.deepEqual(dropped, []);
  assert.ok(dabbed.length > 0);
});

test('7. fills are deterministic for a seed and vary between seeds', () => {
  const run = seed => contourFill(SHAPES.star, W, H, 8, { bleed: 1, rand: seeded(seed) });
  assert.deepEqual(run(5), run(5));
  const layered = seed => layeredFill(SHAPES.ell, W, H, [10, 5], { bleed: 1.5, rand: seeded(seed) });
  assert.deepEqual(layered(5), layered(5));

  // Another seed moves the start point or turns the other way round.
  const starts = new Set(SEEDS.map(seed => run(seed)[0][0].map(value => value.toFixed(2)).join(',')));
  assert.ok(starts.size >= 4, `only ${starts.size} different start points over ${SEEDS.length} seeds`);
  const discTurns = new Set(SEEDS.map((seed) => {
    const first = contourFill(SHAPES.disc, W, H, 8, { bleed: 1, rand: seeded(seed) })[0];
    // The first lap of a disc: which way does it travel around the centre?
    const [a, b] = [first[0], first[3]];
    return Math.sign((a[0] - 50) * (b[1] - 50) - (a[1] - 50) * (b[0] - 50));
  }));
  assert.equal(discTurns.size, 2, 'both directions appear over eight seeds');
});

test('8. motion guard: loop fills never scan back and forth', () => {
  for (const [w, h] of [[120, 40], [40, 120]]) {
    const mask = new Uint8Array(w * h).fill(1);
    for (const seed of SEEDS) {
      for (const brush of [6, 8, 10]) {
        const strokes = contourFill(mask, w, h, brush, { bleed: 1, rand: seeded(seed) });
        assert.ok(strokes.length > 0);
        for (const points of strokes) assert.equal(scanTriples(points, brush), 0, `${w}x${h} brush ${brush} seed ${seed}`);
      }
    }
  }
  // Positive control: six rows of a zigzag fill, the motion that was removed.
  const zigzag = [];
  for (let row = 0; row < 6; row += 1) {
    const y = 10 + row * 8;
    const xs = row % 2 ? [90, 60, 30, 10] : [10, 30, 60, 90];
    for (const x of xs) zigzag.push([x, y]);
  }
  assert.ok(scanTriples(zigzag, 10) > 0);
  assert.ok(scanTriples(zigzag.map(([x, y]) => [y, x]), 10) > 0, 'a vertical zigzag is caught too');
  // Concentric rectangles are not a scan.
  const nested = [];
  for (let inset = 0; inset < 4; inset += 1) {
    const a = 10 + inset * 8;
    const b = 90 - inset * 8;
    nested.push([a, a], [b, a], [b, b], [a, b], [a, a]);
  }
  assert.equal(scanTriples(nested, 10), 0);
});

test('9. splitLong cuts long regions into overlapping patches', () => {
  const w = 220;
  const h = 60;
  const bar = maskOf(w, h, (x, y) => x >= 10 && x < 210 && y >= 10 && y < 50);
  const patches = splitLong(bar, w, h, { brush: 10, rand: seeded(4) });
  assert.ok(patches.length >= 3, `${patches.length} patches`);
  const union = new Uint8Array(w * h);
  for (const patch of patches) {
    assert.equal(patch.length, w * h);
    let area = 0;
    for (let i = 0; i < w * h; i += 1) {
      if (!patch[i]) continue;
      assert.equal(bar[i], 1, 'a patch stays inside the region');
      union[i] = 1;
      area += 1;
    }
    assert.ok(area > 0 && area < 200 * 40);
  }
  assert.deepEqual(union, bar);
  assert.deepEqual(splitLong(bar, w, h, { brush: 10, rand: seeded(4) }), patches);

  // The same bar standing up is cut across its height.
  const tall = maskOf(h, w, (x, y) => y >= 10 && y < 210 && x >= 10 && x < 50);
  assert.ok(splitLong(tall, h, w, { brush: 10, rand: seeded(4) }).length >= 3);

  const block = maskOf(70, 60, (x, y) => x >= 10 && x < 60 && y >= 10 && y < 50);
  const whole = splitLong(block, 70, 60, { brush: 10, rand: seeded(4) });
  assert.equal(whole.length, 1);
  assert.equal(whole[0], block);
  assert.deepEqual(splitLong(new Uint8Array(100), 10, 10, { brush: 4 }), []);
});

test('10. thin and tracePaths follow the centre line of a thin shape', () => {
  const w = 60;
  const h = 60;
  // A 3 px thick L: a 40 px upright and a 30 px foot.
  const ell = maskOf(w, h, (x, y) => (x >= 10 && x < 13 && y >= 10 && y < 50) || (x >= 10 && x < 40 && y >= 47 && y < 50));
  const skeleton = thin(ell, w, h);
  for (let i = 0; i < w * h; i += 1) if (skeleton[i]) assert.equal(ell[i], 1);
  const paths = tracePaths(skeleton, w, h);
  assert.equal(paths.length, 1);
  const centreLine = (48 - 11) + (38 - 11); // from the middle of each end to the corner
  const length = pathLength(paths[0]);
  assert.ok(Math.abs(length - centreLine) <= 0.1 * centreLine, `path ${length.toFixed(1)} against ${centreLine}`);
  assert.deepEqual(tracePaths(skeleton, w, h, 500), []);
});

test('components, regionMask and rgbToLab', () => {
  const w = 12;
  const h = 6;
  const values = new Uint8Array(w * h);
  for (let y = 1; y < 4; y += 1) for (let x = 1; x < 4; x += 1) values[y * w + x] = 5;
  for (let y = 2; y < 5; y += 1) for (let x = 8; x < 12; x += 1) values[y * w + x] = 5;
  const { labels, regions } = components(values, w, h, value => value === 0);
  assert.equal(regions.length, 2);
  assert.deepEqual(regions[0], { id: 0, value: 5, area: 9, x0: 1, y0: 1, x1: 3, y1: 3 });
  assert.deepEqual(regions[1], { id: 1, value: 5, area: 12, x0: 8, y0: 2, x1: 11, y1: 4 });
  assert.equal(labels[0], 0);
  assert.equal(labels[1 * w + 1], 1);
  assert.equal(labels[2 * w + 8], 2);
  assert.equal(components(values, w, h).regions.length, 3); // the background too

  const crop = regionMask(labels, w, regions[1]);
  assert.equal(crop.w, 8);
  assert.equal(crop.h, 7);
  assert.equal(crop.ox, 6);
  assert.equal(crop.oy, 0);
  let area = 0;
  for (let y = 0; y < crop.h; y += 1) {
    for (let x = 0; x < crop.w; x += 1) {
      if (!crop.mask[y * crop.w + x]) continue;
      area += 1;
      assert.equal(labels[(y + crop.oy) * w + x + crop.ox], 2);
    }
  }
  assert.equal(area, 12);

  const near = (actual, expected, slack) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= slack, `${actual} against ${expected}`));
  near(rgbToLab(255, 255, 255), [100, 0, 0], 0.02);
  near(rgbToLab(0, 0, 0), [0, 0, 0], 0.02);
  near(rgbToLab(255, 0, 0), [53.24, 80.09, 67.2], 0.1);
});

test('11. clipBand cuts strokes exactly at the band edge', () => {
  const strokes = layeredFill(SHAPES.disc, W, H, [10, 5], { bleed: 1.5, rand: seeded(2) }).strokes;
  const whole = strokes.reduce((sum, stroke) => sum + pathLength(stroke.points), 0);
  const lengthOf = list => list.reduce((sum, stroke) => sum + pathLength(stroke.points), 0);
  for (const [y0, y1] of [[40, 60], [-Infinity, 47.3], [47.3, Infinity], [0, 100], [200, 300]]) {
    const band = clipBand(strokes, y0, y1);
    for (const stroke of band) {
      assert.ok(stroke.width === 10 || stroke.width === 5);
      assert.ok(stroke.points.length >= 2);
      for (const [x, y] of stroke.points) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y));
        assert.ok(y >= y0 && y <= y1, `y ${y} outside ${y0}..${y1}`);
      }
    }
    assert.ok(lengthOf(band) <= whole + 1e-6);
  }
  assert.ok(Math.abs(lengthOf(clipBand(strokes, 0, 100)) - whole) < 1e-6);
  assert.deepEqual(clipBand(strokes, 200, 300), []);
  // The two halves of a split add up to the whole.
  const top = lengthOf(clipBand(strokes, -Infinity, 47.3));
  const bottom = lengthOf(clipBand(strokes, 47.3, Infinity));
  assert.ok(top > 0 && bottom > 0);
  assert.ok(Math.abs(top + bottom - whole) < 1e-6);

  // One segment that crosses the whole band is cut at both edges.
  assert.deepEqual(clipBand([{ width: 4, points: [[0, 0], [10, 10]] }], 2, 6), [{ width: 4, points: [[2, 2], [6, 6]] }]);
  // A stroke that leaves and comes back becomes two strokes.
  const twice = clipBand([{ width: 4, points: [[0, 0], [0, 10], [5, 10], [5, 0]] }], 0, 4);
  assert.deepEqual(twice, [{ width: 4, points: [[0, 0], [0, 4]] }, { width: 4, points: [[5, 4], [5, 0]] }]);
  // A dab is kept or dropped whole.
  assert.deepEqual(clipBand([{ width: 4, points: [[3, 3]] }], 0, 4), [{ width: 4, points: [[3, 3]] }]);
  assert.deepEqual(clipBand([{ width: 4, points: [[3, 3]] }], 4, 8), []);
});

test('12. boxSpiral: one stroke of loops inside the rectangle, no scanning', () => {
  const rects = [
    { x: 10, y: 20, w: 60, h: 90 },
    { x: 0, y: 0, w: 120, h: 40 },
    { x: 5, y: 5, w: 40, h: 120 },
    { x: 3, y: 4, w: 30, h: 30 },
    { x: 0, y: 0, w: 14, h: 80 },
    { x: 0, y: 0, w: 6, h: 50 },
  ];
  for (const rect of rects) {
    for (const brush of [6, 9, 12]) {
      for (const seed of SEEDS) {
        const points = boxSpiral(rect, brush, seeded(seed));
        assert.ok(points.length >= 2);
        for (const [x, y] of points) {
          assert.ok(x >= rect.x - 1e-9 && x <= rect.x + rect.w + 1e-9 && y >= rect.y - 1e-9 && y <= rect.y + rect.h + 1e-9, `(${x}, ${y}) outside the rectangle`);
        }
        assert.equal(scanTriples(points, brush), 0, `${rect.w}x${rect.h} brush ${brush} seed ${seed}`);
        // No jump between consecutive points longer than one loop step and a bit.
        for (let i = 1; i < points.length; i += 1) {
          assert.ok(Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) <= 1.6 * brush);
        }
      }
    }
  }
  // It colours most of a letter-sized box.
  const rect = { x: 20, y: 10, w: 50, h: 80 };
  const mask = maskOf(W, H, (x, y) => x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h);
  for (const seed of SEEDS) {
    const { covered } = coverage(mask, [{ width: 9, points: boxSpiral(rect, 9, seeded(seed)) }]);
    assert.ok(covered >= 0.93, `covered ${(100 * covered).toFixed(1)}%`);
  }
  assert.deepEqual(boxSpiral(rect, 9, seeded(3)), boxSpiral(rect, 9, seeded(3)));
  assert.notDeepEqual(boxSpiral(rect, 9, seeded(3)), boxSpiral(rect, 9, seeded(4)));
});
