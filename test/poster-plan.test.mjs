// Planning behind the homepage poster: what marker travel costs and how the
// four demo bots share a round. The test numbers follow the feature's test
// plan; the ones missing here belong to the picture data and the layout.
// Run: node --test test/poster-plan.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MIN_COST,
  QUANTUM,
  TRAVEL_BOOST,
  curvePoint,
  flattenPainter,
  jobCost,
  jobSegments,
  schedulePainters,
  travel,
} from '../src/utils/posterPlan.js';
import { seeded } from '../src/utils/posterStrokes.js';

const UNIT = 60;
const STAGE = { w: 362, h: 416 };
const STARTS = [0, 1, 2, 3].map(i => [STAGE.w * (0.15 + i * 0.23), -30]);
const PARKS = [0, 1, 2, 3].map(i => [STAGE.w * (0.12 + i * 0.25), STAGE.h - 8]);

const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const sum = segments => segments.reduce((total, segment) => total + segment.cost, 0);
const lastPoint = (job) => {
  const stroke = job.strokes[job.strokes.length - 1];
  return stroke.points[stroke.points.length - 1];
};

// A wiggly stroke of `count` points starting at (x, y).
const wiggle = (rand, x, y, count, reach) => {
  const points = [[x, y]];
  for (let i = 1; i < count; i += 1) {
    const last = points[points.length - 1];
    points.push([last[0] + (rand() - 0.5) * reach, last[1] + (rand() - 0.5) * reach]);
  }
  return points;
};
// A job of roughly `length` px of drawing around (x, y).
const jobAt = (rand, x, y, length, extra = {}) => {
  const count = Math.max(2, Math.round(length / 10));
  return {
    layer: 'fill', color: '#123456', bulge: rand(), pause: rand(),
    strokes: [{ width: 6, points: Array.from({ length: count + 1 }, (_, i) => [x + Math.cos(i * 0.7) * 12, y + Math.sin(i * 0.7) * 12]) }],
    ...extra,
  };
};

// The engine's clock at the end of every item of one painter's list, read off
// the real flattened segments. times[k] is the running cost once items[0..k)
// are done; the closing step-aside move is not counted.
const itemTimes = (items, start, park) => {
  const full = flattenPainter(items, start, park, UNIT);
  const times = [];
  for (let k = 0; k <= items.length; k += 1) {
    const prefix = flattenPainter(items.slice(0, k), start, park, UNIT);
    const count = prefix.length - 1;
    assert.deepEqual(full.slice(0, count), prefix.slice(0, count), 'a longer list starts with the same segments');
    times.push(sum(full.slice(0, count)));
  }
  return { full, times };
};

test('constants the engine relies on', () => {
  assert.equal(QUANTUM, 12);
  assert.equal(TRAVEL_BOOST, 2.6);
  assert.equal(MIN_COST, 0.01);
});

test('6. jobCost is the sum of jobSegments', () => {
  const rand = seeded(20261124);
  let longHops = 0;
  let shortHops = 0;
  let dabs = 0;
  let slowJobs = 0;
  for (let n = 0; n < 50; n += 1) {
    const strokes = [];
    const strokeCount = 1 + Math.floor(rand() * 4);
    for (let s = 0; s < strokeCount; s += 1) {
      const count = rand() < 0.3 ? 1 : 2 + Math.floor(rand() * 11);
      strokes.push({ width: 2 + rand() * 12, points: wiggle(rand, rand() * STAGE.w, rand() * STAGE.h, count, 30) });
    }
    const job = { layer: rand() < 0.5 ? 'fill' : 'top', color: '#e7472d', strokes, bulge: rand(), pause: rand() };
    if (rand() < 0.4) job.slow = 3;
    const first = strokes[0].points[0];
    // Half the painters stand close to the job, half far away.
    const at = n % 2 ? [first[0] + (rand() - 0.5) * 40, first[1] + (rand() - 0.5) * 40] : [rand() * STAGE.w, -30 - rand() * 200];

    const segments = jobSegments(at, job, UNIT);
    const { cost, end } = jobCost(at, job, UNIT);
    assert.ok(Math.abs(cost - sum(segments)) <= 1e-9, `job ${n}: ${cost} against ${sum(segments)}`);
    assert.deepEqual(end, lastPoint(job));
    // Asking again, or from somewhere else, does not disturb the answer.
    const elsewhere = [at[0] + 500, at[1] - 300];
    assert.ok(Math.abs(jobCost(elsewhere, job, UNIT).cost - sum(jobSegments(elsewhere, job, UNIT))) <= 1e-9);
    assert.equal(jobCost(at, job, UNIT).cost, cost);

    // The shape of the segments.
    const hop = segments[0];
    assert.equal(hop.draw, false);
    assert.deepEqual(hop.from, at);
    assert.deepEqual(hop.to, first);
    assert.ok(Array.isArray(hop.ctrl));
    assert.equal(hop.cost, Math.max(MIN_COST, travel(at, first, job.bulge).length / TRAVEL_BOOST));
    const far = span(at, first) > 0.6 * UNIT;
    if (far) longHops += 1; else shortHops += 1;
    const pause = segments[1];
    if (far) {
      assert.equal(pause.draw, false);
      assert.deepEqual(pause.from, first);
      assert.deepEqual(pause.to, first);
      assert.ok(Math.abs(pause.cost - UNIT * (0.06 + 0.12 * job.pause)) < 1e-12);
    }
    const rest = segments.slice(far ? 2 : 1);
    const drawn = rest.filter(segment => segment.draw);
    const lifted = rest.filter(segment => !segment.draw);
    assert.equal(drawn.length, strokes.reduce((total, stroke) => total + Math.max(1, stroke.points.length - 1), 0));
    assert.equal(lifted.length, strokes.length - 1);
    for (const segment of lifted) {
      assert.equal(segment.ctrl, undefined, 'hops inside a job are straight');
      assert.equal(segment.cost, Math.max(MIN_COST, span(segment.from, segment.to) / TRAVEL_BOOST));
    }
    for (const segment of drawn) {
      assert.equal(segment.layer, job.layer);
      assert.equal(segment.color, job.color);
      assert.ok(strokes.some(stroke => stroke.width === segment.width));
      const dab = strokes.some(stroke => stroke.points.length === 1 && stroke.points[0] === segment.from);
      assert.equal(segment.cost, Math.max(MIN_COST, (dab ? 0.1 : span(segment.from, segment.to)) * (job.slow || 1)));
    }
    for (const segment of segments) assert.ok(segment.cost >= MIN_COST);
    for (const stroke of strokes) {
      if (stroke.points.length !== 1) continue;
      dabs += 1;
      const dab = drawn.find(segment => segment.from === stroke.points[0]);
      assert.deepEqual(dab.to, [stroke.points[0][0] + 0.1, stroke.points[0][1]]);
    }
    if (job.slow) slowJobs += 1;
  }
  // The fifty jobs really covered every case.
  assert.ok(longHops >= 10 && shortHops >= 10 && dabs >= 10 && slowJobs >= 10, `${longHops} ${shortHops} ${dabs} ${slowJobs}`);

  // `slow` multiplies drawing, not travel.
  const plain = { layer: 'fill', color: '#000000', bulge: 0.2, pause: 0.5, strokes: [{ width: 4, points: [[0, 0], [30, 0]] }, { width: 4, points: [[30, 40], [0, 40]] }] };
  const slowed = { ...plain, slow: 3 };
  const from = [0, -200];
  assert.ok(Math.abs((jobCost(from, slowed, UNIT).cost - jobCost(from, plain, UNIT).cost) - 2 * 60) < 1e-9);
  // A job with nothing in it costs nothing and moves nobody.
  assert.deepEqual(jobSegments(from, { strokes: [] }, UNIT), []);
  assert.deepEqual(jobCost(from, { strokes: [{ width: 3, points: [] }] }, UNIT), { cost: 0, end: from });
});

// Three phases of a picture in the middle of the stage and ten letters under
// it. Painter 3 has very little picture work, so it waits a long time.
const scenario = () => {
  const rand = seeded(99);
  const loads = [
    [[300, 260], [240], [60, 60], [20]],
    [[420, 180, 90], [500], [45], []],
    [[150], [140, 130, 120], [400, 30], []],
    [[900], [80], [250], [15]],
  ];
  const phases = [0, 1, 2].map(p => loads.map((perPhase, bot) => (perPhase[p] || []).map((length, i) => (
    jobAt(rand, 90 + bot * 55 + i * 12, 60 + p * 70 + i * 20, length, { picture: true, slow: p === 2 ? 3 : undefined })
  ))));
  const fillers = Array.from({ length: 10 }, (_, i) => jobAt(rand, 25 + i * 34, 385, 70 + (i % 4) * 45, { paint: i % 2 }));
  return { phases, fillers, starts: STARTS, parks: PARKS, unit: UNIT };
};

test('7. schedulePainters and flattenPainter keep the phases in order', () => {
  const input = scenario();
  const { lists, barriers, makespan } = schedulePainters(input);
  assert.equal(lists.length, 4);
  assert.equal(barriers.length, 3);
  assert.ok(barriers[0] > 0 && barriers[0] < barriers[1] && barriers[1] < barriers[2]);
  assert.ok(makespan >= barriers[2]);

  const phaseOf = new Map();
  input.phases.forEach((perBot, p) => perBot.forEach((jobs, bot) => jobs.forEach(job => phaseOf.set(job, { p, bot }))));
  const placed = new Map();
  let parked = 0;
  let fillersBeforeFirstBarrier = 0;
  let ends = 0;

  lists.forEach((items, bot) => {
    const { full, times } = itemTimes(items, STARTS[bot], PARKS[bot]);
    for (const segment of full) assert.ok(segment.cost > 0);
    assert.deepEqual(full[full.length - 1].to, PARKS[bot], 'the painter steps aside at the end');
    ends = Math.max(ends, times[items.length]);

    // Exactly one wait per phase, and it ends on the barrier.
    for (let p = 0; p < 3; p += 1) {
      const waits = items.map((item, k) => ({ item, k })).filter(({ item }) => item.wait !== undefined && item.phase === p);
      assert.equal(waits.length, 1, `painter ${bot} phase ${p}`);
      const { k } = waits[0];
      assert.ok(Math.abs(times[k + 1] - barriers[p]) <= 1e-6, `painter ${bot} phase ${p}: ${times[k + 1]} against ${barriers[p]}`);

      // A long wait is spent at the parking spot.
      const before = items[k - 1];
      const idleFrom = before && before.park ? k - 1 : k;
      const idle = barriers[p] - times[idleFrom];
      if (before && before.park) {
        parked += 1;
        assert.ok(idle > 3 * UNIT, 'only a long wait sends a painter to its parking spot');
        assert.deepEqual(before.park, PARKS[bot]);
        const waitSegment = flattenPainter(items.slice(0, k + 1), STARTS[bot], PARKS[bot], UNIT).slice(-2)[0];
        assert.deepEqual(waitSegment.from, PARKS[bot]);
        assert.deepEqual(waitSegment.to, PARKS[bot]);
        assert.equal(waitSegment.draw, false);
      } else if (idle > 3 * UNIT) {
        // Not parked although the wait is long: only allowed when getting there takes longer than the wait.
        const done = items.slice(0, k).filter(item => item.job).pop();
        const at = done ? lastPoint(done.job) : STARTS[bot];
        assert.ok(span(at, PARKS[bot]) / TRAVEL_BOOST >= idle, `painter ${bot} phase ${p} waits ${idle.toFixed(0)} px on the picture`);
      }
    }

    // Picture jobs: the right painter, the given order, inside their phase.
    const mine = items.filter(item => item.job && phaseOf.has(item.job)).map(item => item.job);
    assert.deepEqual(mine, input.phases.flatMap(perBot => perBot[bot]));
    items.forEach((item, k) => {
      if (!item.job) return;
      assert.ok(!placed.has(item.job), 'a job is placed once');
      placed.set(item.job, bot);
      const where = phaseOf.get(item.job);
      if (!where) {
        if (times[k + 1] <= barriers[0] + 1e-6) fillersBeforeFirstBarrier += 1;
        return;
      }
      assert.equal(where.bot, bot);
      if (where.p > 0) assert.ok(times[k] >= barriers[where.p - 1] - 1e-6, `a phase ${where.p} job starts at ${times[k]}, before ${barriers[where.p - 1]}`);
      assert.ok(times[k + 1] <= barriers[where.p] + 1e-6, `a phase ${where.p} job ends at ${times[k + 1]}, after ${barriers[where.p]}`);
      // Its first drawn segment cannot be earlier than the job itself.
      const segments = jobSegments([0, 0], item.job, UNIT);
      assert.ok(segments.some(segment => segment.draw));
    });
  });

  // Every filler and every picture job is placed exactly once.
  for (const job of input.fillers) assert.ok(placed.has(job));
  assert.equal(placed.size, input.fillers.length + phaseOf.size);
  assert.ok(Math.abs(ends - makespan) <= 1e-6);
  assert.ok(parked >= 1, 'the scenario makes at least one painter wait at its parking spot');
  assert.ok(fillersBeforeFirstBarrier >= 1, 'spare time before the first barrier is used for type');

  // No drawing of phase p + 1 before barriers[p], on the flattened timelines.
  lists.forEach((items, bot) => {
    const full = flattenPainter(items, STARTS[bot], PARKS[bot], UNIT);
    const { times } = itemTimes(items, STARTS[bot], PARKS[bot]);
    let clock = 0;
    let index = 0;
    items.forEach((item, k) => {
      const count = flattenPainter(items.slice(0, k + 1), STARTS[bot], PARKS[bot], UNIT).length - 1;
      for (; index < count; index += 1) {
        const where = item.job && phaseOf.get(item.job);
        if (where && where.p > 0 && full[index].draw) assert.ok(clock >= barriers[where.p - 1] - 1e-6);
        clock += full[index].cost;
      }
      assert.ok(Math.abs(clock - times[k + 1]) <= 1e-6);
    });
  });

  // Same input, same output.
  assert.deepEqual(schedulePainters(input), { lists, barriers, makespan });
  const again = schedulePainters(scenario());
  assert.deepEqual(again.barriers, barriers);
  assert.equal(again.makespan, makespan);
  assert.deepEqual(again.lists.map(items => items.length), lists.map(items => items.length));
});

test('7b. waits: one per painter and phase, zero for the painter that sets the barrier', () => {
  const rand = seeded(5);
  const phases = [[[jobAt(rand, 100, 100, 400, { picture: true })], [jobAt(rand, 200, 100, 100, { picture: true })], [], []]];
  const { lists, barriers } = schedulePainters({ phases, fillers: [], starts: STARTS, parks: PARKS, unit: UNIT });
  assert.equal(barriers.length, 1);
  const waits = lists.map(items => items.filter(item => item.wait !== undefined));
  for (const list of waits) assert.equal(list.length, 1);
  assert.equal(waits[0][0].wait, 0);
  assert.ok(waits[1][0].wait > 0);
  // The slowest painter gets no wait segment at all (the engine divides by a segment's cost).
  const slowest = flattenPainter(lists[0], STARTS[0], PARKS[0], UNIT);
  assert.ok(slowest.every(segment => segment.cost > 0));
  assert.equal(slowest[slowest.length - 2].draw, true, 'its last stroke is followed directly by the step-aside move');
  // Painters with nothing to paint wait at their parking spots.
  for (const bot of [2, 3]) {
    assert.deepEqual(lists[bot].map(item => Object.keys(item)[0]), ['park', 'wait']);
    const segments = flattenPainter(lists[bot], STARTS[bot], PARKS[bot], UNIT);
    assert.ok(Math.abs(sum(segments.slice(0, 2)) - barriers[0]) <= 1e-6);
  }
  // A short wait is spent where the painter is.
  const short = [[[jobAt(rand, 100, 100, 400, { picture: true })], [jobAt(rand, 200, 100, 380, { picture: true })], [jobAt(rand, 150, 200, 390, { picture: true })], [jobAt(rand, 250, 200, 395, { picture: true })]]];
  const near = schedulePainters({ phases: short, fillers: [], starts: STARTS, parks: PARKS, unit: UNIT });
  assert.ok(near.lists.every(items => items.every(item => !item.park)));
});

// The engine's interleave as the poster runs it: the budget is spent in steps
// of at most QUANTUM px, never across a barrier, each painter taking the same
// step in turn. Returns the picture phases in the order their paint lands.
const runEngine = (plan, phaseOfPoint, frame) => {
  const bots = plan.lists.map((items, bot) => ({ segments: flattenPainter(items, STARTS[bot], PARKS[bot], UNIT), index: 0, used: 0 }));
  const landed = [];
  let clock = 0;
  const advance = (budget) => {
    let left = budget;
    let busy = true;
    while (left > 0 && busy) {
      let step = Math.min(left, QUANTUM);
      const barrier = plan.barriers.find(time => time > clock + 1e-6);
      if (barrier !== undefined) step = Math.min(step, barrier - clock);
      busy = false;
      for (const bot of bots) {
        let room = step;
        while (room > 0 && bot.index < bot.segments.length) {
          const segment = bot.segments[bot.index];
          const take = Math.min(room, segment.cost - bot.used);
          if (segment.draw && phaseOfPoint.has(segment.from)) landed.push(phaseOfPoint.get(segment.from));
          bot.used += take;
          room -= take;
          if (bot.used >= segment.cost - 1e-6) { bot.index += 1; bot.used = 0; }
        }
        if (bot.index < bot.segments.length) busy = true;
      }
      clock += step;
      left -= step;
    }
    return busy;
  };
  let frames = 0;
  while (advance(frame)) {
    frames += 1;
    assert.ok(frames < 1e6, 'the engine finishes');
  }
  return { landed, clock, bots };
};

test('7c. run through the engine, no paint of a later phase lands before an earlier one', () => {
  const input = scenario();
  const plan = schedulePainters(input);
  const phaseOfPoint = new Map();
  input.phases.forEach((perBot, p) => perBot.forEach(jobs => jobs.forEach(job => job.strokes.forEach(stroke => stroke.points.forEach(point => phaseOfPoint.set(point, p))))));
  // Live frames at a few speeds, and one fast-forward (a resize replay or reduced motion).
  for (const frame of [3.5, 7.3, 50, 1234.5, Infinity]) {
    const { landed, bots } = runEngine(plan, phaseOfPoint, frame);
    assert.ok(landed.includes(0) && landed.includes(1) && landed.includes(2));
    for (let i = 1; i < landed.length; i += 1) {
      assert.ok(landed[i] >= landed[i - 1], `frame ${frame}: phase ${landed[i]} paint after phase ${landed[i - 1]} paint`);
    }
    for (const bot of bots) assert.equal(bot.index, bot.segments.length, 'every painter finishes');
  }
});

test('8. with no phases the fillers are shared out evenly', () => {
  const rand = seeded(31);
  const fillers = Array.from({ length: 14 }, (_, i) => jobAt(rand, 20 + (i % 7) * 48, 120 + Math.floor(i / 7) * 150, 60 + rand() * 500, { paint: 0 }));
  const { lists, barriers, makespan } = schedulePainters({ phases: [], fillers, starts: STARTS, parks: PARKS, unit: UNIT });
  assert.deepEqual(barriers, []);
  const totals = [];
  let largest = 0;
  const seen = new Set();
  lists.forEach((items, bot) => {
    let at = STARTS[bot];
    let clock = 0;
    for (const item of items) {
      assert.deepEqual(Object.keys(item), ['job'], 'a headline round has no waits or parking');
      assert.ok(!seen.has(item.job));
      seen.add(item.job);
      const { cost, end } = jobCost(at, item.job, UNIT);
      largest = Math.max(largest, cost);
      clock += cost;
      at = end;
    }
    totals.push(clock);
    const segments = flattenPainter(items, STARTS[bot], PARKS[bot], UNIT);
    assert.ok(Math.abs(sum(segments.slice(0, -1)) - clock) <= 1e-6);
  });
  assert.equal(seen.size, fillers.length);
  assert.ok(Math.max(...totals) - Math.min(...totals) <= largest + 1e-9, `spread ${Math.max(...totals) - Math.min(...totals)} against ${largest}`);
  assert.ok(Math.abs(makespan - Math.max(...totals)) <= 1e-9);
  assert.ok(lists.every(items => items.length >= 2), 'every painter gets work');
  // The first four fillers go to the four painters in order.
  assert.deepEqual(lists.map(items => items[0].job), fillers.slice(0, 4));

  // Nothing to do: empty lists, and flattening still gives the step-aside move.
  const idle = schedulePainters({ phases: [], fillers: [], starts: STARTS, parks: PARKS, unit: UNIT });
  assert.deepEqual(idle, { lists: [[], [], [], []], barriers: [], makespan: 0 });
  const aside = flattenPainter([], STARTS[1], PARKS[1], UNIT);
  assert.equal(aside.length, 1);
  assert.deepEqual([aside[0].from, aside[0].to, aside[0].draw], [STARTS[1], PARKS[1], false]);
});

test('11. travel and curvePoint: curved, eased, exact at both ends', () => {
  const rand = seeded(11);
  for (let n = 0; n < 40; n += 1) {
    const from = [rand() * 400, rand() * 400];
    const to = [rand() * 400, rand() * 400];
    const bulge = rand();
    const hop = span(from, to);
    const { ctrl, length } = travel(from, to, bulge);
    assert.deepEqual(curvePoint(from, ctrl, to, 0), from);
    assert.deepEqual(curvePoint(from, ctrl, to, 1), to);

    // Distance from the control point to the chord.
    const off = Math.abs((to[0] - from[0]) * (ctrl[1] - from[1]) - (to[1] - from[1]) * (ctrl[0] - from[0])) / hop;
    assert.ok(off <= 0.35 * hop + 1e-9);
    if (hop >= 12) {
      assert.ok(off >= 0.12 * hop - 1e-9, 'a long hop is never straight');
      assert.ok(length > hop && length < 1.25 * hop, `length ${length} for a hop of ${hop}`);
    }
    // The pen moves fastest in the middle.
    const step = (a, b) => span(curvePoint(from, ctrl, to, a), curvePoint(from, ctrl, to, b));
    assert.ok(step(0.45, 0.55) > step(0, 0.1));
    assert.ok(step(0.45, 0.55) > step(0.9, 1));
  }
  // `bulge` picks the side: below a half leans one way, above it the other.
  const left = travel([0, 0], [100, 0], 0.1).ctrl;
  const right = travel([0, 0], [100, 0], 0.9).ctrl;
  assert.ok(Math.sign(left[1]) === -Math.sign(right[1]) && left[1] !== 0);
  assert.deepEqual(travel([0, 0], [100, 0], 0.1), travel([0, 0], [100, 0], 0.1));
  // Hops under 12 px go straight.
  const short = travel([10, 10], [16, 18], 0.9);
  assert.deepEqual(short.ctrl, [13, 14]);
  assert.ok(Math.abs(short.length - 10) < 1e-9);
  const still = travel([5, 5], [5, 5], 0.7);
  assert.deepEqual(still, { ctrl: [5, 5], length: 0 });
});
