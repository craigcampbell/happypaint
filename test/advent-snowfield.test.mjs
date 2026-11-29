/* eslint-env node */
// The bots' snow day plan (src/utils/snowfieldPlan.js, docs/specs/advent-snow.md 8.1):
// replayable, every cursor and label inside the box, lobs over the big tree, the
// fight script, ornaments on the boughs, the still scene, the quiet end, sizes.
//
//   node --test test/advent-snowfield.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BOT_IDS, BUBBLE_WORDS, CLEAR_T, DEFAULT_SEED, FADE_T, LAYOUTS, LOOP_S, STILL_T,
  activeAt, ballAt, buildPlan, cursorAt, tagRects, treeTopAt,
} from '../src/utils/snowfieldPlan.js';

const NAMES = ['S', 'M', 'L'];
const ON_STAGE = [1.2, 52.4]; // gliding in before, gliding out after (spec 2.2)
const plans = new Map();
const planOf = (name, loop = 0) => {
  const key = `${name}:${loop}`;
  if (!plans.has(key)) plans.set(key, buildPlan(name, DEFAULT_SEED, loop));
  return plans.get(key);
};
const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const inside = (r, L) => r[0] >= 0 && r[1] >= 0 && r[0] + r[2] <= L.w && r[1] + r[3] <= L.h;
const times = (step = 0.01, from = 0, to = LOOP_S) => {
  const out = [];
  for (let k = Math.round(from / step); k * step < to; k += 1) out.push(k * step);
  return out;
};
const pointInPoly = (poly, x, y) => {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inn = !inn;
  }
  return inn;
};

test('1. a plan replays exactly; loops vary only the details', () => {
  const a = buildPlan('L', 1225, 0);
  const b = buildPlan('L', 1225, 0);
  assert.deepStrictEqual(a, b);
  for (const name of NAMES) {
    const p0 = planOf(name, 0);
    const p1 = planOf(name, 1);
    assert.deepEqual(p0.trees.map((t) => [t.cx, t.base, t.h, t.hw]), p1.trees.map((t) => [t.cx, t.base, t.h, t.hw]));
    assert.deepEqual(['pip', 'zed'].map((s) => [p0.forts[s].x0, p0.forts[s].x1, p0.forts[s].top]), ['pip', 'zed'].map((s) => [p1.forts[s].x0, p1.forts[s].x1, p1.forts[s].top]));
    assert.equal(p0.layout, p1.layout); // spots live in the frozen layout
    assert.equal(p0.strokes.length, p1.strokes.length, 'the number of things never varies');
    assert.equal(p0.ornaments.length, p1.ornaments.length);
    assert.deepEqual(p0.throws.map((t) => [t.n, t.t0, t.outcome === 'hit' || t.n === 5 || t.n === 6 ? 'varies' : t.outcome]),
      p1.throws.map((t) => [t.n, t.t0, t.outcome === 'hit' || t.n === 5 || t.n === 6 ? 'varies' : t.outcome]));
    assert.notDeepEqual(p0.ornaments.map((o) => o.color), p1.ornaments.map((o) => o.color), 'ornament colours vary');
    assert.notDeepEqual(p0.opT, p1.opT, 'jitter and width noise vary');
  }
  assert.notDeepEqual(buildPlan('S', 1225, 0).opT, buildPlan('S', 7, 0).opT, 'the seed matters');
});

test('2. cursors stay on the stage, nothing is NaN, every lob clears the top and the big tree', () => {
  for (const name of NAMES) {
    const L = LAYOUTS[name];
    for (const loop of [0, 1, 2]) {
      const p = planOf(name, loop);
      const big = p.trees[0];
      for (const t of times()) {
        for (const id of BOT_IDS) {
          const [x, y] = cursorAt(p, id, t);
          assert.ok(Number.isFinite(x) && Number.isFinite(y), `${name} ${id} NaN at ${t}`);
          if (t >= ON_STAGE[0] && t < ON_STAGE[1]) assert.ok(x >= 0 && x <= L.w && y >= 0 && y <= L.h, `${name}/${loop} ${id} off stage at ${t.toFixed(2)}: ${x},${y}`);
        }
        for (const b of activeAt(p, t).balls) {
          assert.ok(b.at[1] - b.r >= 6 - 1e-9, `${name} ball ${b.n} within 6 of the top at ${t}`);
        }
      }
      for (const b of p.throws) {
        assert.ok(b.clears, `${name}/${loop} throw ${b.n} cannot clear the big tree`);
        for (let s = 0; s <= 1; s += 0.002) {
          const [x, y] = ballAt(b, b.t0 + s * (b.t1 - b.t0));
          assert.ok(y - b.r >= 6 - 1e-9);
          if (b.crosses && x >= big.cx - big.hw - 4 && x <= big.cx + big.hw + 4) {
            assert.ok(y + b.r <= treeTopAt(big, x, L.star) - 8 + 1e-6, `${name}/${loop} throw ${b.n} too low over the tree at x ${x.toFixed(1)}`);
          }
        }
      }
    }
  }
});

test('3. labels stay inside the box and never sit on each other at rest', () => {
  for (const name of NAMES) {
    const L = LAYOUTS[name];
    for (const loop of [0, 1, 2]) {
      const p = planOf(name, loop);
      const ts = times(0.05, ON_STAGE[0], ON_STAGE[1]);
      const at = ts.map((t) => BOT_IDS.map((id) => cursorAt(p, id, t)));
      at.forEach((row, k) => row.forEach(([x, y], i) => {
        const r = tagRects(L, BOT_IDS[i], x, y);
        assert.ok(inside(r.arrow, L) && inside(r.pill, L), `${name}/${loop} ${BOT_IDS[i]} label outside the box at ${ts[k].toFixed(2)}: ${x.toFixed(1)},${y.toFixed(1)}`);
      }));
      // At rest: on a hold segment of its track (not drawing, not travelling; a drift,
      // a hop or a wind-up still counts as resting). Two bots both at rest for 400 ms
      // or more must not have their labels touching at any moment of it.
      const resting = (id, t) => {
        const seg = [...p.tracks[id]].reverse().find((s) => s.t0 <= t);
        return Boolean(seg) && seg.k === 'hold' && t < seg.t1;
      };
      const rest = ts.map((t) => BOT_IDS.map((id) => resting(id, t)));
      const win = 8; // samples of 50 ms
      for (let k = 0; k + win < ts.length; k += 1) {
        for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) {
          let both = true;
          for (let m = k; m <= k + win; m += 1) if (!rest[m][i] || !rest[m][j]) { both = false; break; }
          if (!both) continue;
          for (let m = k; m <= k + win; m += 1) {
            const a = tagRects(L, BOT_IDS[i], ...at[m][i]);
            const b = tagRects(L, BOT_IDS[j], ...at[m][j]);
            const hit = overlap(a.pill, b.pill) || overlap(a.pill, b.arrow) || overlap(a.arrow, b.pill) || overlap(a.arrow, b.arrow);
            assert.ok(!hit, `${name}/${loop} ${BOT_IDS[i]} and ${BOT_IDS[j]} labels touch at rest at ${ts[m].toFixed(2)}`);
          }
        }
      }
    }
    const g = L.gather;
    for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) {
      const a = tagRects(L, BOT_IDS[i], ...g[BOT_IDS[i]]);
      const b = tagRects(L, BOT_IDS[j], ...g[BOT_IDS[j]]);
      assert.ok(!(overlap(a.pill, b.pill) || overlap(a.pill, b.arrow) || overlap(a.arrow, b.pill)), `${name} gathered ${BOT_IDS[i]}/${BOT_IDS[j]}`);
    }
  }
});

test('4. the snowball fight follows the script', () => {
  for (const name of NAMES) {
    for (const loop of [0, 1, 2]) {
      const p = planOf(name, loop);
      const rows = p.throws.map((b) => b.n);
      assert.deepEqual(rows, [0, 1, 2, 3, 4, 5, 6, 7, 8, 8, 9, 10], `${name} rows`);
      const lands = p.events.filter((e) => e.type === 'land');
      const marks = p.bakes.filter((b) => b.k !== 'bauble');
      for (const b of p.throws) {
        assert.equal(lands.filter((e) => Math.abs(e.t - b.t1) < 1e-9 && e.n === b.n).length, 1, `${name} throw ${b.n} lands once`);
        assert.equal(p.fx.filter((f) => f.k === 'puff' && Math.abs(f.t0 - b.t1) < 1e-9 && Math.abs(f.x - b.x1) < 1e-9).length, 1, `${name} throw ${b.n} puffs once`);
        const m = marks.filter((k) => Math.abs(k.t - b.t1) < 1e-9 && Math.abs(k.x - b.x1) < 1e-9).length;
        assert.equal(m, b.outcome === 'hit' || b.outcome === 'bough' ? 0 : 1, `${name} throw ${b.n} (${b.outcome}) marks`);
      }
      const out = Object.fromEntries(p.throws.map((b) => [b.n, b.outcome]));
      assert.equal(out[0], 'hit');
      assert.equal(out[1], 'wall');
      assert.equal(out[2], 'wall');
      assert.equal(out[4], 'snow');
      assert.equal(out[7], 'bough');
      assert.deepEqual(p.throws.filter((b) => b.n === 8).map((b) => b.outcome), ['wall', 'wall']);
      const eight = p.throws.filter((b) => b.n === 8);
      assert.ok(Math.abs(eight[1].t1 - eight[0].t1 - 0.15) < 1e-6, 'two splats 150 ms apart');
      const nine = p.throws.find((b) => b.n === 9);
      assert.ok(nine.big && out[9] === 'snow');
      assert.ok(p.throws[0].t1 <= 7.2, `throw 0 lands by 7.2 (${p.throws[0].t1})`);
      assert.ok(['hit', 'snow'].includes(out[5]) && ['hit', 'wall'].includes(out[6]) && out[3] === 'hit');
      if (name === 'S') {
        for (const t of times(0.01)) assert.ok(activeAt(p, t).bubbles.length <= 2, `S shows ${activeAt(p, t).bubbles.length} bubbles at ${t}`);
      } else {
        for (const t of times(0.01)) {
          const n = activeAt(p, t).bubbles.length;
          if (n > 2) assert.ok(activeAt(p, t).bubbles.every((b) => b.word === 'Whoa!'), `${name} ${n} bubbles at ${t}`);
        }
      }
    }
  }
});

test('5. ornaments hang from boughs, apart, in the right numbers', () => {
  for (const name of NAMES) {
    const L = LAYOUTS[name];
    for (const loop of [0, 1, 2]) {
      const p = planOf(name, loop);
      const counts = p.trees.map(() => 0);
      for (const o of p.ornaments) {
        const ti = p.trees.findIndex((t) => t.tiers.some((tier) => pointInPoly(tier.poly, o.x, o.y)));
        assert.ok(ti >= 0, `${name} ornament at ${o.x.toFixed(1)},${o.y.toFixed(1)} is not on a tree`);
        counts[ti] += 1;
      }
      assert.deepEqual(counts, L.ornaments.map((n, i) => n + (i === 0 ? 3 : 0)), `${name} counts`);
      for (let i = 0; i < p.ornaments.length; i += 1) for (let j = i + 1; j < p.ornaments.length; j += 1) {
        const a = p.ornaments[i];
        const b = p.ornaments[j];
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 10, `${name} ornaments ${i}/${j} too close`);
      }
      // Never on a tier still being snowed: every ornament comes after the last snow.
      const lastSnow = Math.max(...p.strokes.filter((s) => s.bot === 'momo' && s.shadow).map((s) => s.t1));
      assert.ok(p.ornaments.every((o) => o.t > lastSnow));
      for (const t of times(0.02)) assert.ok(activeAt(p, t).swings.length <= 3, `${name} more than 3 baubles swing at ${t}`);
    }
  }
});

test('6. the still scene: everything painted, nothing moving, all four bots on stage', () => {
  for (const name of NAMES) {
    const L = LAYOUTS[name];
    const p = planOf(name, 0);
    const a = activeAt(p, STILL_T);
    assert.deepEqual([a.balls.length, a.puffs.length, a.swings.length, a.sparkles.length, a.held.length, a.bubbles.length], [0, 0, 0, 0, 0, 0]);
    for (const s of p.strokes) if (s.t0 < 46.5) assert.ok(s.t1 <= STILL_T, `stroke ${s.id} unfinished at the still time`);
    assert.ok(p.strokes.some((s) => s.bot === 'zed' && s.color === '#e3b23c' && s.t1 <= STILL_T), 'the star');
    for (const id of BOT_IDS) {
      const [x, y] = cursorAt(p, id, STILL_T);
      const r = tagRects(L, id, x, y);
      assert.ok(inside(r.arrow, L) && inside(r.pill, L), `${name} ${id} at the still time`);
    }
  }
});

test('7. the quiet end: nothing drawn after the fade, only listed words', () => {
  for (const name of NAMES) {
    const p = planOf(name, 0);
    assert.ok(p.strokes.every((s) => s.t1 <= FADE_T), 'no stroke after 54.5');
    assert.ok(p.bakes.every((b) => b.t < FADE_T), 'no mark after 54.5');
    assert.ok(p.opT.every((t) => t < FADE_T));
    assert.ok(p.events.some((e) => e.type === 'fade' && e.t === FADE_T));
    assert.ok(CLEAR_T > FADE_T);
    assert.ok(p.bubbles.every((b) => BUBBLE_WORDS.includes(b.word)));
    assert.ok(p.fx.every((f) => f.t1 <= FADE_T));
    assert.ok(p.merged, 'paint ops merged from sorted lanes (the fast path)');
    for (let k = 1; k < p.opT.length; k += 1) assert.ok(p.opT[k] >= p.opT[k - 1], 'ops in time order');
  }
});

test('8. sizes and build time', () => {
  const caps = { S: 2500, M: 3500, L: 4500 };
  for (const name of NAMES) assert.ok(planOf(name).points <= caps[name], `${name} has ${planOf(name).points} points`);
  for (let k = 0; k < 30; k += 1) buildPlan('L', 1225, k % 7); // warm up (the page builds its first plan in slices)
  const ms = [];
  for (let k = 0; k < 9; k += 1) { const t = performance.now(); buildPlan('L', 1225, k); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b);
  assert.ok(ms[4] < 5, `buildPlan L median ${ms[4].toFixed(2)} ms (of 9)`);
});

test('9. the painting order: trees, snow and forts on time', () => {
  for (const name of NAMES) {
    for (const loop of [0, 1]) {
      const p = planOf(name, loop);
      const trees = p.strokes.filter((s) => s.bot === 'fern' && s.t1 < 20);
      const end = Math.max(...trees.map((s) => s.t1));
      assert.ok(end >= 7 && end <= 12.6, `${name} trees end at ${end.toFixed(2)}`);
      const fort = Math.max(...p.strokes.filter((s) => (s.bot === 'pip' || s.bot === 'zed') && s.t1 < 14.5).map((s) => s.t1));
      assert.ok(fort <= 14.0 + 1e-9, `${name} forts end at ${fort}`);
      // Both build tracks are idle from 6.0 to 7.2 (throw 0).
      for (const side of ['pip', 'zed']) assert.ok(!p.strokes.some((s) => s.bot === side && s.t0 < 7.2 && s.t1 > 6.0), `${name} ${side} builds during throw 0`);
      // Momo's snow on a tier lands before Fern paints the tier above it.
      p.trees.forEach((tree, ti) => {
        tree.tiers.forEach((tier, k) => {
          const snow = p.strokes.filter((s) => s.part === `snow:${ti}:${k}`);
          assert.ok(snow.length >= 4, `${name} tree ${ti} tier ${k} has snow`);
          const above = p.strokes.find((s) => s.part === `tier:${ti}:${k + 1}`);
          if (above) assert.ok(Math.max(...snow.map((s) => s.t1)) <= above.t0, `${name} tree ${ti}: tier ${k + 1} painted before tier ${k} was snowed`);
        });
      });
    }
  }
});
