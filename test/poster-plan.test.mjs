// Planning behind the homepage poster: what marker travel costs, how the four
// demo bots share a round, and the committed picture plans (the Mona Lisa and
// the two coloring pages), where a picture goes on the stage and which picture
// a round shows. The test numbers follow the feature's test plan.
// Run: node --test test/poster-plan.test.mjs
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';

import { BOTS } from '../src/data/bots.js';
import { POSTER_PICTURES, POSTER_SHEET_IDS, posterSheetId, selectPosterPictures } from '../src/data/posterPictures.js';
import {
  MIN_COST,
  PEN_LIFT,
  PICTURE_MIN,
  QUANTUM,
  TRAVEL_BOOST,
  curvePoint,
  decodePicture,
  flattenPainter,
  jobCost,
  jobSegments,
  nextPicture,
  pictureLayout,
  picturePhases,
  schedulePainters,
  spreadPicture,
  travel,
  validatePicturePlan,
} from '../src/utils/posterPlan.js';
import { boxSpiral, seeded } from '../src/utils/posterStrokes.js';
import { penDownRate, pictureTimeline, scanTriples, shortStrokeShare } from '../scripts/poster/raster.mjs';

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
  let innerCurved = 0;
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
      // A hop inside a job is a hop like the one that leads to it: the same
      // curve (which the engine eases), priced by its length. Under 12 px the
      // curve is a straight line.
      const curve = travel(segment.from, segment.to, job.bulge);
      assert.deepEqual(segment.ctrl, curve.ctrl, 'hops inside a job are curved like any other');
      assert.equal(segment.cost, Math.max(MIN_COST, curve.length / TRAVEL_BOOST));
      const reach = span(segment.from, segment.to);
      if (reach >= 12) { innerCurved += 1; assert.ok(curve.length > reach, 'a long hop inside a job bends'); }
      else assert.ok(Math.abs(curve.length - reach) < 1e-9, 'a short one goes straight');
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
  assert.ok(longHops >= 10 && shortHops >= 10 && dabs >= 10 && slowJobs >= 10 && innerCurved >= 10, `${longHops} ${shortHops} ${dabs} ${slowJobs} ${innerCurved}`);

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

test('a job with a beat rests before its first stroke, however short the hop', () => {
  const rand = seeded(3);
  const at = [100, 100];
  const plain = jobAt(rand, 104, 100, 60);
  const rested = { ...jobAt(seeded(3), 104, 100, 60), beat: 0.6 };
  const first = rested.strokes[0].points[0];
  assert.ok(Math.hypot(first[0] - at[0], first[1] - at[1]) < 0.6 * UNIT, 'a hop too short to earn a pause of its own');
  const without = jobSegments(at, plain, UNIT);
  const withBeat = jobSegments(at, rested, UNIT);
  assert.equal(withBeat.length, without.length + 1, 'one more segment: the rest');
  const rest = withBeat[1];
  assert.deepEqual([rest.from, rest.to, rest.draw], [first, first, false], 'the pen stands still on the first point');
  assert.ok(Math.abs(rest.cost - 0.6 * UNIT) < 1e-9, 'for the beat, in type sizes');
  assert.ok(Math.abs(jobCost(at, rested, UNIT).cost - sum(withBeat)) < 1e-9, 'and it is priced');
  assert.ok(Math.abs(jobCost(at, rested, UNIT).cost - jobCost(at, plain, UNIT).cost - 0.6 * UNIT) < 1e-9);
  // After a long hop the beat takes the place of the usual short pause; it is not added to it.
  const far = jobSegments([100 + 3 * UNIT, 100], rested, UNIT);
  assert.equal(far.filter(segment => !segment.draw && segment.from === segment.to).length, 1);
  assert.ok(Math.abs(far[1].cost - 0.6 * UNIT) < 1e-9);
});

test('a job with a lift pays for every pen-down', () => {
  const strokes = [0, 1, 2].map(i => ({ width: 4, points: [[100 + 30 * i, 100], [110 + 30 * i, 104], [118 + 30 * i, 100]] }));
  const plain = { layer: 'fill', color: '#123456', bulge: 0.4, pause: 0.5, strokes };
  const lifted = { ...plain, lift: 10 };
  const at = [90, 90];
  const without = jobSegments(at, plain, UNIT);
  const withLift = jobSegments(at, lifted, UNIT);
  assert.equal(withLift.length, without.length, 'no new segments: the hops to the strokes take longer');
  assert.ok(Math.abs(sum(withLift) - sum(without) - 3 * 10) < 1e-9, 'three pen-downs, three lifts');
  withLift.forEach((segment, i) => {
    assert.deepEqual([segment.from, segment.to, segment.draw], [without[i].from, without[i].to, without[i].draw]);
    assert.ok(Math.abs(segment.cost - without[i].cost - (i === 0 || (!segment.draw && i > 0) ? 10 : 0)) < 1e-9, `segment ${i}`);
  });
  assert.ok(Math.abs(jobCost(at, lifted, UNIT).cost - sum(withLift)) < 1e-9, 'and jobCost agrees');
  // What it is for: a run of short strokes cannot go by at twenty a second.
  // Ten 8 px dashes 6 px apart cost 103 px of travel without a lift, 203 with one.
  const dashes = lift => ({ layer: 'fill', color: '#123456', bulge: 0.4, pause: 0.5, lift, strokes: Array.from({ length: 10 }, (_, i) => ({ width: 4, points: [[14 * i, 0], [14 * i + 8, 0]] })) });
  assert.ok(jobCost([0, 0], dashes(10), UNIT).cost > 1.9 * jobCost([0, 0], dashes(0), UNIT).cost);
});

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

// ---- where a picture goes, and which picture is next ---------------------------

// Anton's real metrics: the width of each line at 100 px, and the cap height
// as a share of the size.
const ANTON = { 'PAINT WITH US.': 554, 'COLOR WITH US.': 579, PAINT: 208, COLOR: 233, WITH: 184, 'US.': 116 };
const anton = (text, size) => {
  assert.ok(text in ANTON, `an unexpected line was measured: "${text}"`);
  return { width: (ANTON[text] * size) / 100, cap: 0.86 * size };
};
const MONA = 672 / 1000;
const SHEET = 1080 / 1400;
const fitted = (width, height, aspect, words, park) => pictureLayout({ width, height, aspect, words, measure: anton, park });
// What a phone keeps clear under the type: its four name tags wait there in two rows (JamPoster.jsx, PARK_STRIP).
const STRIP = 36;
const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) <= 1, `${what}: ${actual.toFixed(2)}, expected ${expected} to within 1 px`);

test('9. pictureLayout: the picture and its line of type fit the stage', () => {
  // A narrow stage that holds the four name tags side by side (a small tablet
  // would; the numbers are the layout table's phone stage without the strip):
  // the picture above one line of type.
  let fit = fitted(362, 416, MONA, 'Paint with us.');
  assert.equal(fit.narrow, true);
  near(fit.box.w, 226, 'Mona Lisa box width at 362');
  near(fit.box.h, 336, 'Mona Lisa box height at 362');
  assert.equal(fit.rows.length, 1);
  assert.equal(fit.rows[0].text, 'PAINT WITH US.');
  near(fit.rows[0].size, 62, 'strip type size');
  near(fit.box.x + fit.box.w / 2, 181, 'the picture is centred');
  near(fit.rows[0].x + fit.rows[0].width / 2, 181, 'the type is centred');

  fit = fitted(362, 416, SHEET, 'Color with us.');
  near(fit.box.w, 261, 'sheet box width at 362');
  near(fit.box.h, 339, 'sheet box height at 362');
  near(fit.rows[0].size, 59, 'strip type size');

  // A phone: the same, with a strip kept clear under the type for the name
  // tags that wait there in two rows. The picture gives up the height.
  fit = fitted(362, 416, MONA, 'Paint with us.', STRIP);
  near(fit.box.w, 207, 'Mona Lisa box width at 362, with the strip');
  near(fit.box.h, 307, 'Mona Lisa box height at 362, with the strip');
  near(fit.rows[0].size, 62, 'strip type size');
  near(fit.rows[0].baseline, 416 - STRIP, 'the type stands on the strip');
  near(fit.box.x + fit.box.w / 2, 181, 'the picture is centred');
  fit = fitted(362, 416, SHEET, 'Color with us.', STRIP);
  near(fit.box.w, 239, 'sheet box width at 362, with the strip');
  near(fit.box.h, 310, 'sheet box height at 362, with the strip');
  fit = fitted(292, 333, MONA, 'Paint with us.', STRIP);
  near(fit.box.w, 161, 'Mona Lisa box width at 292, with the strip');
  near(fit.box.h, 239, 'Mona Lisa box height at 292, with the strip');
  fit = fitted(347, 396, SHEET, 'Color with us.', STRIP);
  near(fit.box.w, 226, 'sheet box width at 347, with the strip');
  near(fit.box.h, 293, 'sheet box height at 347, with the strip');
  // A strip no taller than the room the type's shadow has anyway changes nothing.
  assert.deepEqual(fitted(362, 416, MONA, 'Paint with us.', 5), fitted(362, 416, MONA, 'Paint with us.'));
  assert.deepEqual(fitted(362, 416, MONA, 'Paint with us.', 0), fitted(362, 416, MONA, 'Paint with us.'));

  // The desktop stage: three words on the left, the picture on the right.
  fit = fitted(755, 457, MONA, 'Paint with us.');
  assert.equal(fit.narrow, false);
  near(fit.box.w, 294, 'Mona Lisa box width at 755');
  near(fit.box.h, 438, 'Mona Lisa box height at 755');
  assert.deepEqual(fit.rows.map(row => row.text), ['PAINT', 'WITH', 'US.']);
  [133, 138, 138].forEach((size, i) => near(fit.rows[i].size, size, `row ${i}`));
  assert.ok(fit.box.x > 755 / 2, 'the picture is on the right');

  fit = fitted(755, 457, SHEET, 'Color with us.');
  near(fit.box.w, 338, 'sheet box width at 755');
  near(fit.box.h, 438, 'sheet box height at 755');
  assert.deepEqual(fit.rows.map(row => row.text), ['COLOR', 'WITH', 'US.']);
  [123, 144, 144].forEach((size, i) => near(fit.rows[i].size, size, `row ${i}`));

  // The strip is for stacked type only: a wide stage ignores it.
  assert.deepEqual(fitted(755, 457, MONA, 'Paint with us.', STRIP), fitted(755, 457, MONA, 'Paint with us.'));

  // Every stage of the layout table, both kinds of picture, with and without the strip.
  for (const [width, height, park] of [[292, 333, STRIP], [347, 396, STRIP], [362, 416, STRIP], [402, 463, STRIP], [292, 333], [362, 416], [441, 504], [604, 693], [755, 457], [840, 508]]) {
    for (const [aspect, words] of [[MONA, 'Paint with us.'], [SHEET, 'Color with us.']]) {
      const where = `${width} x ${height}, aspect ${aspect.toFixed(3)}${park ? ', strip' : ''}`;
      const { narrow, box, rows } = fitted(width, height, aspect, words, park);
      // Name tags parked in two rows reach 31 px up from the stage's bottom edge: the type, its outline and its print shadow end above them.
      if (park) assert.ok(rows[0].baseline <= height - park + 1e-9, `${where}: the type leaves the strip free (baseline ${rows[0].baseline.toFixed(1)})`);
      assert.equal(narrow, width < 620, where);
      assert.ok(Math.abs(box.w / box.h - aspect) < 1e-9, `${where}: the picture keeps its proportions`);
      assert.ok(box.w >= PICTURE_MIN.w && box.h >= PICTURE_MIN.h, `${where}: big enough to show`);
      assert.ok(box.x >= 4 && box.y >= 4 && box.x + box.w <= width - 4 && box.y + box.h <= height - 4, `${where}: the box is inside the stage with 4 px to spare`);
      if (!narrow) assert.ok(box.w <= width / 2 + 1e-9, `${where}: the picture takes at most half a wide stage`);
      assert.equal(rows.length, narrow ? 1 : 3, where);
      for (const row of rows) {
        // The same fields as a headline row, and what was measured.
        assert.deepEqual(Object.keys(row).sort(), ['baseline', 'capHeight', 'size', 'text', 'width', 'x']);
        assert.deepEqual({ width: row.width, cap: row.capHeight }, anton(row.text, row.size));
        const top = row.baseline - row.capHeight;
        assert.ok(row.x >= 0 && row.x + row.width <= width + 1e-9 && top >= 0 && row.baseline <= height + 1e-9, `${where}: "${row.text}" stays inside the stage`);
        // Clear of the paper by 10 px, so no picture stroke can tint a letter.
        const apart = row.x + row.width <= box.x - 10 + 1e-9 || row.x >= box.x + box.w + 10 - 1e-9
          || row.baseline <= box.y - 10 + 1e-9 || top >= box.y + box.h + 10 - 1e-9;
        assert.ok(apart, `${where}: "${row.text}" keeps 10 px from the paper`);
        // Further than a picture marker may leave the paper (3% of its width).
        const reach = narrow ? top - (box.y + box.h) : box.x - (row.x + row.width);
        assert.ok(reach > 0.03 * box.w + 1, `${where}: the type is out of the picture markers' reach (${reach.toFixed(1)} px against ${(0.03 * box.w).toFixed(1)})`);
      }
      for (let i = 1; i < rows.length; i += 1) assert.ok(rows[i].baseline - rows[i].capHeight > rows[i - 1].baseline, `${where}: the rows do not overlap`);
      // Beside a picture the last row gets the hand-drawn underline (JamPoster.jsx, underline): it drops 0.12 of the type size, waves by 0.005,
      // rises 0.03 along the row and ends in a curl 0.14 tall, drawn with a marker 0.035 wide. All of it stays on the stage.
      if (!narrow) {
        const last = rows[rows.length - 1];
        const lowest = last.baseline + (0.12 + 0.005 - 0.03 + 0.14 + 0.0175) * last.size;
        assert.ok(lowest <= height - 1, `${where}: the underline's curl is not cut off (it reaches ${lowest.toFixed(1)})`);
      }
    }
  }

  // A stage taller than the block needs: the block is centred, top margin kept.
  fit = fitted(300, 900, MONA, 'Paint with us.');
  assert.ok(Math.abs(fit.box.w - 280) < 1e-9, 'the picture is as wide as the stage allows');
  const under = 900 - fit.rows[0].baseline;
  assert.ok(fit.box.y > 100 && Math.abs((fit.box.y - 6) - (under - Math.max(6, 0.12 * fit.rows[0].size))) < 1e-6, 'the spare height is shared above and below');

  // Too small to show a picture: a one-word title on a phone, a sliver.
  assert.equal(fitted(300, 120, MONA, 'Paint with us.'), null);
  assert.equal(fitted(362, 176, MONA, 'Paint with us.'), null);
  assert.equal(fitted(362, 176, SHEET, 'Color with us.'), null);
  assert.equal(fitted(700, 150, MONA, 'Paint with us.'), null, 'a wide stage that is too low');
  assert.equal(fitted(180, 600, MONA, 'Paint with us.').box.w, 160);
  assert.equal(fitted(110, 600, MONA, 'Paint with us.'), null, 'a stage too narrow for a 100 px picture');
  // Same input, same layout.
  assert.deepEqual(fitted(755, 457, MONA, 'Paint with us.'), fitted(755, 457, MONA, 'Paint with us.'));
});

test('10. nextPicture: the owner\'s order, loading pictures wait, failed ones are passed over', () => {
  const entries = [{ id: 'mona-lisa' }, { id: 'snail' }, { id: 'whale' }];
  const statusOf = table => entry => table[entry.id] || 'idle';
  const all = statusOf({ 'mona-lisa': 'ready', snail: 'ready', whale: 'ready' });

  // All ready: Mona Lisa, snail, whale, and round again.
  const shown = [];
  let cursor = 0;
  for (let slot = 0; slot < 7; slot += 1) {
    const pick = nextPicture(entries, cursor, all);
    shown.push(pick.entry.id);
    assert.equal(pick.cursor, cursor + 1);
    cursor = pick.cursor;
  }
  assert.deepEqual(shown, ['mona-lisa', 'snail', 'whale', 'mona-lisa', 'snail', 'whale', 'mona-lisa']);

  // The picture whose turn it is has not arrived: the slot is skipped and the
  // same picture is asked for again, even when a later one is ready.
  for (const status of ['loading', 'idle']) {
    assert.equal(nextPicture(entries, 0, statusOf({ 'mona-lisa': status, snail: 'ready', whale: 'ready' })), null);
    assert.equal(nextPicture(entries, 4, statusOf({ 'mona-lisa': 'ready', snail: status, whale: 'ready' })), null);
  }
  assert.equal(nextPicture(entries, 0, () => undefined), null, 'an unknown status is not "ready"');

  // A failed picture is passed over.
  let pick = nextPicture(entries, 0, statusOf({ 'mona-lisa': 'failed', snail: 'ready', whale: 'ready' }));
  assert.deepEqual([pick.entry.id, pick.cursor], ['snail', 2]);
  pick = nextPicture(entries, 2, statusOf({ 'mona-lisa': 'failed', snail: 'ready', whale: 'failed' }));
  assert.deepEqual([pick.entry.id, pick.cursor], ['snail', 5], 'once round the list, past two failures');
  // ... but not past one that is still on its way.
  assert.equal(nextPicture(entries, 0, statusOf({ 'mona-lisa': 'failed', snail: 'loading', whale: 'ready' })), null);
  // With the snail gone for good the poster shows Mona Lisa, whale, Mona Lisa, whale.
  const noSnail = statusOf({ 'mona-lisa': 'ready', snail: 'failed', whale: 'ready' });
  const order = [];
  cursor = 0;
  for (let slot = 0; slot < 4; slot += 1) {
    pick = nextPicture(entries, cursor, noSnail);
    order.push(pick.entry.id);
    cursor = pick.cursor;
  }
  assert.deepEqual(order, ['mona-lisa', 'whale', 'mona-lisa', 'whale']);

  assert.equal(nextPicture(entries, 0, statusOf({ 'mona-lisa': 'failed', snail: 'failed', whale: 'failed' })), null);
  assert.equal(nextPicture([], 0, all), null);
  assert.equal(nextPicture([], 5, all), null);
  // One picture allowed by the operator: it is every picture slot.
  pick = nextPicture([entries[1]], 3, all);
  assert.deepEqual([pick.entry.id, pick.cursor], ['snail', 4]);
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

// ---- picture plans: the format, and the three committed pictures -------------

const KB = 1024;
const PLAN_FILE = { 'mona-lisa': 'monaLisa.js', snail: 'snail.js', whale: 'whale.js' };
const repoFile = relative => fileURLToPath(new URL(`../${relative}`, import.meta.url));
// The committed plans, loaded the way the page loads them. The module's object
// is shared, so tests that change a plan work on a copy.
const committed = async () => Promise.all(POSTER_PICTURES.map(async entry => ({ entry, plan: (await entry.load()).default })));
const strokesOf = scene => scene.phases.flatMap(perBot => perBot.flatMap(jobs => jobs.flatMap(job => job.strokes)));
const strokeLength = (stroke) => {
  let total = 0;
  for (let i = 1; i < stroke.points.length; i += 1) total += span(stroke.points[i - 1], stroke.points[i]);
  return total;
};

// A small valid plan: w 200, so a marker may pass the paper by 6 units.
// Pip has one job of one three-point stroke, Momo a dab in a second phase.
const tinyPlan = () => ({
  v: 1, id: 'tiny', w: 200, h: 300, inks: ['#112233', '#aabbcc'],
  bots: [[[[0, [10, 50, 50, 20, 0, 0, 20]]]], [[]], [[], [[1, [4, 100, 100]]]], [[]]],
});
// One stroke of `count` points that never leaves (100, 100).
const longStroke = count => [10, 100, 100, ...new Array((count - 1) * 2).fill(0)];

test('1. validatePicturePlan and decodePicture: the format', () => {
  assert.deepEqual(validatePicturePlan(tinyPlan()), { ok: true });
  assert.deepEqual(decodePicture(tinyPlan()), {
    id: 'tiny', w: 200, h: 300, inks: ['#112233', '#aabbcc'],
    phases: [
      [[{ ink: '#112233', strokes: [{ width: 10, points: [[50, 50], [70, 50], [70, 70]] }] }], [], [], []],
      // Every phase has a list for every bot, also for bots with fewer phases.
      [[], [], [{ ink: '#aabbcc', strokes: [{ width: 4, points: [[100, 100]] }] }], []],
    ],
  });

  const rejects = (label, change, error) => {
    const plan = tinyPlan();
    const changed = change(plan) || plan;
    const result = validatePicturePlan(changed);
    assert.equal(result.ok, false, `${label} must be rejected`);
    assert.equal(typeof result.error, 'string');
    if (error) assert.equal(result.error, error, label);
    assert.throws(() => decodePicture(changed), `${label}: decodePicture must throw`);
  };
  const accepts = (label, change) => {
    const plan = tinyPlan();
    const changed = change(plan) || plan;
    assert.deepEqual(validatePicturePlan(changed), { ok: true }, label);
  };
  const firstStroke = plan => plan.bots[0][0][0][1];

  // The cases the test plan names.
  rejects('a wrong version', (plan) => { plan.v = 2; }, 'version');
  rejects('three bots', (plan) => { plan.bots.pop(); }, 'bots');
  rejects('a coordinate that is not a whole number', (plan) => { firstStroke(plan)[1] = 50.5; }, 'stroke');
  rejects('an unknown top-level key', (plan) => { plan.spots = []; }, 'keys');
  rejects('a malformed ink', (plan) => { plan.inks[1] = '#abc'; }, 'inks');
  rejects('more than 20,000 points', (plan) => { plan.bots[1][0].push([0, longStroke(19997)]); }, 'points');
  accepts('exactly 20,000 points', (plan) => { plan.bots[1][0].push([0, longStroke(19996)]); });

  // A marker (width 10) may reach 3% of w = 6 units past the paper and no
  // further, on every side: its middle may be at -1 and at 201 / 301.
  for (const [x, y, fine] of [[-1, 50, true], [-2, 50, false], [201, 50, true], [202, 50, false], [50, -1, true], [50, -2, false], [50, 301, true], [50, 302, false]]) {
    const place = (plan) => { plan.bots[0][0][0][1] = [10, x, y]; };
    if (fine) accepts(`a marker middle at ${x}, ${y}`, place);
    else rejects(`a marker middle at ${x}, ${y}`, place, 'paper');
  }
  // The rule follows the pen along the stroke, not only its first point.
  rejects('a stroke that walks off the paper', (plan) => { firstStroke(plan).push(140, 0); }, 'paper');
  // A wider marker has to stay further in: width 40 reaches 20, so its middle stops at 14.
  accepts('a wide marker 14 units in', (plan) => { plan.bots[0][0][0][1] = [40, 14, 150]; });
  rejects('a wide marker 13 units in', (plan) => { plan.bots[0][0][0][1] = [40, 13, 150]; }, 'paper');

  // Everything else that is not the format.
  rejects('a version as text', (plan) => { plan.v = '1'; }, 'version');
  rejects('a missing key', (plan) => { delete plan.inks; }, 'keys');
  rejects('five bots', (plan) => { plan.bots.push([[]]); }, 'bots');
  rejects('a bot with no phase', (plan) => { plan.bots[3] = []; }, 'phases');
  rejects('a bot with five phases', (plan) => { plan.bots[3] = [[], [], [], [], []]; }, 'phases');
  rejects('a phase that is not a list', (plan) => { plan.bots[3][0] = 'x'; }, 'phase');
  rejects('an id with other characters', (plan) => { plan.id = '../x'; }, 'id');
  rejects('a size that is not a whole number', (plan) => { plan.w = 200.5; }, 'size');
  rejects('a size of nothing', (plan) => { plan.h = 0; }, 'size');
  rejects('a huge size', (plan) => { plan.w = 5000; }, 'size');
  rejects('an upper-case ink', (plan) => { plan.inks[0] = '#AABBCC'; }, 'inks');
  rejects('an ink that is not text', (plan) => { plan.inks[0] = 0x112233; }, 'inks');
  rejects('25 inks', (plan) => { plan.inks = Array.from({ length: 25 }, () => '#112233'); }, 'inks');
  accepts('24 inks', (plan) => { plan.inks = Array.from({ length: 24 }, () => '#112233'); });
  rejects('an ink index past the list', (plan) => { plan.bots[0][0][0][0] = 2; }, 'job');
  rejects('a negative ink index', (plan) => { plan.bots[0][0][0][0] = -1; }, 'job');
  rejects('an ink index that is not a whole number', (plan) => { plan.bots[0][0][0][0] = 0.5; }, 'job');
  rejects('a job with no stroke', (plan) => { plan.bots[0][0][0] = [0]; }, 'job');
  rejects('a stroke with half a point', (plan) => { firstStroke(plan).push(3); }, 'stroke');
  rejects('a stroke with no point', (plan) => { plan.bots[0][0][0][1] = [10]; }, 'stroke');
  rejects('a width that is not a whole number', (plan) => { firstStroke(plan)[0] = 2.5; }, 'stroke');
  rejects('a marker of no width', (plan) => { firstStroke(plan)[0] = 0; }, 'width');
  rejects('a marker wider than a fifth of the paper', (plan) => { plan.bots[0][0][0][1] = [41, 100, 100]; }, 'width');
  accepts('a marker a fifth of the paper wide', (plan) => { plan.bots[0][0][0][1] = [40, 100, 100]; });
  rejects('more than 1,500 jobs', (plan) => { plan.bots[1][0] = Array.from({ length: 1499 }, () => [0, [4, 100, 100]]); }, 'jobs');
  accepts('exactly 1,500 jobs', (plan) => { plan.bots[1][0] = Array.from({ length: 1498 }, () => [0, [4, 100, 100]]); });
  rejects('more than 3,000 strokes', (plan) => { plan.bots[1][0] = [[0, ...Array.from({ length: 2999 }, () => [4, 100, 100])]]; }, 'strokes');
  accepts('exactly 3,000 strokes', (plan) => { plan.bots[1][0] = [[0, ...Array.from({ length: 2998 }, () => [4, 100, 100])]]; });
  rejects('a plan with nothing to paint', (plan) => { plan.bots = [[[]], [[]], [[]], [[]]]; }, 'empty');
  // The broken plan the browser checklist feeds the page.
  rejects('no inks and no bots', () => ({ v: 1, id: 'mona-lisa', w: 672, h: 1000, inks: [], bots: [] }), 'bots');

  // Never throws, whatever it is handed.
  for (const junk of [null, undefined, 0, 'plan', [], [1, 2, 3], () => {}, { v: 1 }]) {
    assert.equal(validatePicturePlan(junk).ok, false);
    assert.throws(() => decodePicture(junk));
  }
});

test('1. validatePicturePlan accepts the three committed pictures', async () => {
  const pictures = await committed();
  assert.deepEqual(pictures.map(({ entry }) => entry.id), ['mona-lisa', 'snail', 'whale']);
  for (const { entry, plan } of pictures) {
    assert.deepEqual(validatePicturePlan(plan), { ok: true }, entry.id);
    assert.deepEqual(Object.keys(plan), ['v', 'id', 'w', 'h', 'inks', 'bots']);
    const scene = decodePicture(plan);
    assert.equal(scene.id, entry.id, 'the plan carries the id of its manifest entry');
    assert.deepEqual([scene.w, scene.h], entry.kind === 'sheet' ? [1080, 1400] : [672, 1000]);
    for (const perBot of scene.phases) assert.equal(perBot.length, 4);

    // What the real plans rule out, tried on a copy of each.
    const broken = (change) => {
      const copy = structuredClone(plan);
      change(copy);
      return validatePicturePlan(copy);
    };
    const somewhere = copy => copy.bots.find(phases => phases[0].length)[0][0][1];
    assert.equal(broken((copy) => { copy.v = 2; }).error, 'version');
    assert.equal(broken((copy) => { copy.bots.length = 3; }).error, 'bots');
    assert.equal(broken((copy) => { somewhere(copy)[3] += 0.5; }).error, 'stroke');
    assert.equal(broken((copy) => { copy.spots = [[10, 10, 5]]; }).error, 'keys');
    assert.equal(broken((copy) => { copy.inks[0] = 'red'; }).error, 'inks');
    assert.equal(broken((copy) => { somewhere(copy)[1] = -Math.round(0.04 * copy.w); }).error, 'paper');
    assert.equal(broken((copy) => { copy.bots[0][0].push([0, longStroke(20001)]); }).error, 'points');
  }
});

test('2. the picture files are small, and the line art is 540 x 700 with alpha', async () => {
  for (const { entry, plan } of await committed()) {
    const text = readFileSync(repoFile(`src/data/poster/${PLAN_FILE[entry.id]}`), 'utf8');
    // The module is two comment lines and the plan on one line: nothing else
    // (no photograph, no image data) can be in it.
    assert.equal(text, [
      '// GENERATED by scripts/poster/build.mjs. Do not edit; rerun the script.',
      '// Stroke plan only: no photograph or third-party image data is in this file.',
      `export default ${JSON.stringify(plan)};`,
      '',
    ].join('\n'), `${entry.id}: the module is exactly the generated header and the plan`);
    assert.ok(!text.includes('eslint-disable'), 'an unneeded directive would fail the zero-warning lint');
    const gzip = gzipSync(text, { level: 9 }).length;
    if (entry.kind === 'painting') {
      assert.ok(gzip <= 20 * KB, `${entry.id}: ${gzip} B gzip`);
      assert.ok(Buffer.byteLength(text) <= 64 * KB, `${entry.id}: ${Buffer.byteLength(text)} B`);
      assert.equal(entry.art, undefined, 'the painting ships no image at all');
    } else {
      assert.ok(gzip <= 8 * KB, `${entry.id}: ${gzip} B gzip`);
      assert.match(entry.art, /^\/media\/poster\/[a-z]+\.webp$/);
      const file = repoFile(`public${entry.art}`);
      assert.ok(statSync(file).size <= 20 * KB, `${entry.art}: ${statSync(file).size} B`);
      const meta = await sharp(file).metadata();
      assert.deepEqual([meta.format, meta.width, meta.height, meta.hasAlpha], ['webp', 540, 700, true]);
      // The drawing is in the alpha channel; the colour under it is black.
      const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.channels, 4);
      let lines = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        lines += 1;
        assert.ok(data[i] < 40 && data[i + 1] < 40 && data[i + 2] < 40, `${entry.art}: a printed line that is not black`);
      }
      const share = lines / (info.width * info.height);
      assert.ok(share > 0.03 && share < 0.25, `${entry.art}: ${(share * 100).toFixed(1)}% of the page is line`);
    }
  }
});

test('3. the Mona Lisa plan: four phases, every bot in its own inks, the eyes last', async () => {
  const scene = decodePicture((await POSTER_PICTURES[0].load()).default);
  assert.equal(scene.id, 'mona-lisa');
  assert.equal(scene.phases.length, 4);

  // Every ink is used, and by exactly one bot.
  const users = scene.inks.map(() => new Set());
  const lengths = [0, 0, 0, 0];
  scene.phases.forEach(perBot => perBot.forEach((jobs, bot) => jobs.forEach((job) => {
    users[scene.inks.indexOf(job.ink)].add(bot);
    for (const stroke of job.strokes) lengths[bot] += strokeLength(stroke);
  })));
  assert.equal(new Set(scene.inks).size, scene.inks.length, 'no ink is listed twice');
  users.forEach((bots, index) => assert.equal(bots.size, 1, `ink ${scene.inks[index]} is used by ${bots.size} bots`));
  // Each bot's two own inks are part of its family.
  BOTS.forEach((bot, index) => {
    for (const ink of bot.inks) assert.deepEqual([...users[scene.inks.indexOf(ink)] || []], [index], `${bot.name} paints with its own ${ink}`);
  });
  // Nobody stands by: each bot paints at least 12% of the picture.
  const total = lengths.reduce((sum, value) => sum + value, 0);
  lengths.forEach((length, bot) => assert.ok(length / total >= 0.12, `${BOTS[bot].name} paints ${((100 * length) / total).toFixed(1)}%`));

  // No back-and-forth scan fill anywhere.
  for (const stroke of strokesOf(scene)) assert.equal(scanTriples(stroke.points, stroke.width), 0);

  // The last phase is Zed's alone (the dark lines), and its last two strokes
  // are the eyes, left then right.
  const finale = scene.phases[3];
  assert.deepEqual(finale.map(jobs => jobs.length > 0), [false, false, false, true]);
  const last = finale[3].slice(-2);
  const eyes = [[270, 233], [340, 233]];
  last.forEach((job, index) => {
    assert.equal(job.strokes.length, 1);
    const [stroke] = job.strokes;
    assert.ok(stroke.points.length <= 2 && strokeLength(stroke) <= 2, 'an eye is a dab');
    for (const point of stroke.points) assert.ok(span(point, eyes[index]) <= 2, `eye ${index} at ${point}`);
    assert.ok(stroke.width >= 8, 'a dab wide enough to read as an iris');
    assert.equal(job.ink, '#2d1668');
  });
  // The mouth has its pink stroke, in the same phase.
  assert.ok(finale[3].some(job => job.ink === BOTS[3].inks[0]), 'a pink lip stroke');
});

test('4. the coloring-page plans: one phase, the bots\' own inks, inside the page', async () => {
  for (const { entry, plan } of (await committed()).filter(({ entry: candidate }) => candidate.kind === 'sheet')) {
    const scene = decodePicture(plan);
    assert.equal(scene.phases.length, 1, `${entry.id} is coloured in one phase`);
    assert.ok(POSTER_SHEET_IDS.includes(entry.sheetId));
    scene.phases[0].forEach((jobs, bot) => {
      assert.ok(jobs.length > 0, `${BOTS[bot].name} has something to colour on the ${entry.id}`);
      for (const job of jobs) {
        assert.ok(BOTS[bot].inks.includes(job.ink), `${BOTS[bot].name} paints the ${entry.id} with ${job.ink}`);
        for (const stroke of job.strokes) {
          assert.equal(scanTriples(stroke.points, stroke.width), 0);
          for (const [x, y] of stroke.points) assert.ok(x >= 0 && x <= scene.w && y >= 0 && y <= scene.h, `${entry.id}: a point at ${x}, ${y}`);
        }
      }
    });
    // No ink the four bots do not own, and no ink listed that nobody uses.
    const used = new Set(scene.phases[0].flatMap(jobs => jobs.map(job => job.ink)));
    assert.deepEqual([...used].sort(), scene.inks.slice().sort());
  }
});

test('5. no stippling: few short strokes, and no pen goes down more than 16 times a second', async () => {
  for (const { entry, plan } of await committed()) {
    const scene = decodePicture(plan);
    const strokes = strokesOf(scene);
    // Strokes shorter than half their own marker's width read as dots.
    const short = strokes.filter(stroke => strokeLength(stroke) < stroke.width / 2).length;
    assert.ok(short / strokes.length <= 0.08, `${entry.id}: ${short} of ${strokes.length} strokes are shorter than half their width`);
    assert.equal(shortStrokeShare(scene), short / strokes.length);

    // The round in time, priced like the poster prices it (travel divided by
    // TRAVEL_BOOST, the last phase of a layered picture `finale` times slower).
    const timeline = pictureTimeline(scene, { finale: entry.finale });
    assert.equal(timeline.strokes.length, strokes.length);
    assert.equal(timeline.barriers.length, scene.phases.length);
    assert.ok(Math.abs(timeline.makespan - timeline.barriers[timeline.barriers.length - 1]) < 1e-6);
    // The phases stay in order: every stroke falls between its own barriers.
    for (const stroke of timeline.strokes) {
      const from = stroke.phase ? timeline.barriers[stroke.phase - 1] : 0;
      assert.ok(stroke.times[0] >= from - 1e-6 && stroke.times[stroke.times.length - 1] <= timeline.barriers[stroke.phase] + 1e-6);
    }
    // The Mona Lisa's fine marker works in strokes, not stitches: its busiest
    // painter stays well under the general limit (it was 12.1 a second).
    if (entry.id === 'mona-lisa') assert.ok(penDownRate(timeline, entry.seconds) <= 9, `mona-lisa: ${penDownRate(timeline, entry.seconds).toFixed(1)} pen-downs a second in the busiest phase`);
    const perSecond = timeline.makespan / entry.seconds;
    let busiest = 0;
    timeline.busy.forEach((perPhase, bot) => perPhase.forEach(({ cost, strokes: downs }, phase) => {
      assert.equal(downs, scene.phases[phase][bot].reduce((count, job) => count + job.strokes.length, 0));
      const from = phase ? timeline.barriers[phase - 1] : 0;
      assert.ok(cost <= timeline.barriers[phase] - from + 1e-6, 'nobody is busy for longer than the phase lasts');
      // Over the time the painter is busy; a painter busy for under a second
      // cannot put its pen down more often in a second than it has strokes.
      const rate = downs / Math.max(1, cost / perSecond);
      busiest = Math.max(busiest, rate);
      assert.ok(rate <= 16, `${entry.id}: ${BOTS[bot].name} puts its pen down ${rate.toFixed(1)} times a second in phase ${phase}`);
    }));
    assert.ok(Math.abs(penDownRate(timeline, entry.seconds) - busiest) < 1e-9);

    if (entry.finale) {
      // The dark lines and the eyes are drawn deliberately: the last phase
      // takes at least 4 s, and without `finale` it would flash by.
      const lastPhase = (timeline.makespan - timeline.barriers[timeline.barriers.length - 2]) / perSecond;
      assert.ok(lastPhase >= 4, `${entry.id}: the last phase takes ${lastPhase.toFixed(1)} s`);
      const plain = pictureTimeline(scene, {});
      const quick = ((plain.makespan - plain.barriers[plain.barriers.length - 2]) / plain.makespan) * entry.seconds;
      assert.ok(quick < lastPhase / 1.5, `without the slow finale the last phase would take ${quick.toFixed(1)} s`);
    }
  }
});

// The Christmas season's plans (docs/specs/holiday.md 3.5, 5.2): within their
// budgets, with no stippling. Their own checks are in test/holiday.test.mjs.
test('5b. the holiday plans: small, valid, and no pen goes down more than 16 times a second', async () => {
  const { XMAS_TREE, MONA_HAT_SECONDS, mergeHat } = await import('../src/holiday/pictures.js');
  const budgets = [['xmasTree', 12 * KB, 40 * KB], ['monaHat', 3 * KB, 8 * KB], ['whaleHat', 2.5 * KB, 8 * KB]];
  for (const [name, gzip, raw] of budgets) {
    const text = readFileSync(repoFile(`src/data/poster/${name}.js`), 'utf8');
    assert.ok(gzipSync(text, { level: 9 }).length <= gzip, `${name}: ${gzipSync(text, { level: 9 }).length} B gzip`);
    assert.ok(Buffer.byteLength(text) <= raw, `${name}: ${Buffer.byteLength(text)} B`);
    const plan = (await import(`../src/data/poster/${name}.js`)).default;
    assert.deepEqual(validatePicturePlan(plan), { ok: true }, name);
    const scene = decodePicture(plan);
    assert.ok(shortStrokeShare(scene) <= 0.08, `${name}: ${(shortStrokeShare(scene) * 100).toFixed(1)}% short strokes`);
    for (const perBot of scene.phases) for (const jobs of perBot) for (const job of jobs) for (const stroke of job.strokes) assert.equal(scanTriples(stroke.points, stroke.width), 0, `${name}: a scan fill`);
  }
  const tree = decodePicture((await XMAS_TREE.load()).default);
  assert.ok(penDownRate(pictureTimeline(tree, { finale: XMAS_TREE.finale }), XMAS_TREE.seconds) <= 16);
  const mona = POSTER_PICTURES.find(entry => entry.id === 'mona-lisa');
  const merged = decodePicture(mergeHat((await mona.load()).default, (await import('../src/data/poster/monaHat.js')).default));
  const timeline = pictureTimeline(merged, { finale: mona.finale });
  assert.ok(penDownRate(timeline, MONA_HAT_SECONDS) <= 16);
  // The portrait keeps its pace: the hat round's seconds follow the makespans (within 3%).
  const plain = pictureTimeline(decodePicture((await mona.load()).default), { finale: mona.finale });
  const fair = (mona.seconds * timeline.makespan) / plain.makespan;
  assert.ok(Math.abs(MONA_HAT_SECONDS - fair) / fair <= 0.03, `the hat round lasts ${MONA_HAT_SECONDS} s, the pace asks ${fair.toFixed(1)} s`);
});

test('picturePhases: a decoded picture becomes the painters\' jobs on its sheet of paper', async () => {
  const [mona, snail] = (await committed()).map(({ plan }) => decodePicture(plan));
  const box = { x: 68, y: 7, w: 226, h: 336 };
  const k = box.w / mona.w;
  const phases = picturePhases(mona, box, 3, seeded(5));
  assert.equal(phases.length, 4);
  let jobs = 0;
  phases.forEach((perBot, p) => {
    assert.equal(perBot.length, 4, 'a list for every bot in every phase');
    perBot.forEach((list, bot) => {
      const source = mona.phases[p][bot];
      assert.equal(list.length, source.length, 'every job, in the plan\'s order');
      list.forEach((job, j) => {
        jobs += 1;
        assert.deepEqual([job.layer, job.picture, job.color], ['fill', true, source[j].ink]);
        assert.equal(job.slow, p === 3 ? 3 : 1, 'only the last phase is drawn slowly');
        assert.equal(job.lift, PEN_LIFT * box.w, 'every pen-down costs a twentieth of the paper\'s width');
        assert.ok(job.bulge >= 0 && job.bulge < 1 && job.pause >= 0 && job.pause < 1);
        assert.equal(job.strokes.length, source[j].strokes.length);
        job.strokes.forEach((stroke, s) => {
          const from = source[j].strokes[s];
          assert.equal(stroke.width, Math.max(1.4, from.width * k));
          assert.equal(stroke.points.length, from.points.length);
          const [x, y] = stroke.points[0];
          assert.ok(Math.abs(x - (box.x + from.points[0][0] * k)) < 1e-9 && Math.abs(y - (box.y + from.points[0][1] * k)) < 1e-9);
          // On the paper, give or take the 3% a marker may pass its edge.
          for (const [px, py] of stroke.points) {
            assert.ok(px + stroke.width / 2 >= box.x - 0.03 * box.w - 1 && px - stroke.width / 2 <= box.x + 1.03 * box.w + 1);
            assert.ok(py + stroke.width / 2 >= box.y - 0.03 * box.w - 1 && py - stroke.width / 2 <= box.y + box.h + 0.03 * box.w + 1);
          }
        });
      });
    });
  });
  assert.ok(jobs > 100);
  // The fine lines never get thinner than a visible marker, however small the paper.
  const tiny = picturePhases(mona, { x: 0, y: 0, w: 67.2, h: 100 }, 3, seeded(5));
  assert.equal(Math.min(...tiny.flat(2).flatMap(job => job.strokes.map(stroke => stroke.width))), 1.4);
  // Seeded: the same generator state gives the same jobs; the plan itself is left alone.
  assert.deepEqual(picturePhases(mona, box, 3, seeded(5)), phases);
  assert.notDeepEqual(picturePhases(mona, box, 3, seeded(6)).flat(2).map(job => job.bulge), phases.flat(2).map(job => job.bulge));
  assert.deepEqual(mona, decodePicture((await committed())[0].plan));
  // The manifest's beats: the last two marks of the finale (the eyes) each
  // come after a rest, and nothing else does.
  assert.ok(phases.flat(2).every(job => job.beat === undefined), 'no beats unless asked for');
  const beaten = picturePhases(mona, box, 3, seeded(5), 2);
  const rests = beaten.map(perBot => perBot.map(list => list.map(job => job.beat)));
  assert.deepEqual(rests[3][3].slice(-2), [0.6, 0.6], 'both eyes');
  assert.equal(rests.flat(2).filter(beat => beat !== undefined).length, 2, 'and only the eyes');
  assert.deepEqual(beaten.flat(2).map(job => ({ ...job, beat: undefined })), phases.flat(2).map(job => ({ ...job, beat: undefined })), 'nothing else changes');
  assert.equal(POSTER_PICTURES.find(entry => entry.id === 'mona-lisa').beats, 2);
  // On the stage: between the first eye and the second the pen rests about a
  // quarter of a second (the two dabs used to land 40 ms apart).
  {
    const unit = 118; // the page headline's type size on a phone
    const { lists, makespan } = schedulePainters({ phases: beaten, fillers: [], starts: [[54, -30], [137, -30], [221, -30], [304, -30]], parks: [[30, 408], [36, 386], [200, 408], [206, 386]], unit });
    const segments = flattenPainter(lists[3], [304, -30], [206, 386], unit);
    const eyes = segments.filter(segment => segment.draw).slice(-2);
    const before = index => segments[segments.indexOf(eyes[index]) - 1];
    for (const index of [0, 1]) {
      assert.deepEqual([before(index).draw, before(index).from, before(index).to], [false, eyes[index].from, eyes[index].from], 'a rest on the spot before each eye');
      const seconds = before(index).cost / (makespan / 32);
      assert.ok(seconds >= 0.15 && seconds <= 0.45, `the rest before eye ${index + 1} lasts ${seconds.toFixed(2)} s`);
    }
  }

  // No slow finale without the manifest's say-so, and never for a picture of one phase.
  assert.ok(picturePhases(mona, box, undefined, seeded(5)).flat(2).every(job => job.slow === 1));
  assert.equal(snail.phases.length, 1);
  assert.ok(picturePhases(snail, box, 3, seeded(5)).flat(2).every(job => job.slow === 1));
  // The jobs are what the scheduler takes: phase order holds for the real picture.
  const { barriers, lists } = schedulePainters({ phases, fillers: [], starts: STARTS, parks: PARKS, unit: UNIT });
  assert.equal(barriers.length, 4);
  assert.ok(barriers.every((time, i) => i === 0 || time > barriers[i - 1]));
  assert.equal(lists.flat().filter(item => item.job).length, jobs);
});

// A coloring-page round as the poster plans it, on a stage of that size, with
// loop fills for the letters of COLOR WITH US.: every job with its start and
// end on the cost clock.
async function sheetRound(entry, { width, height, park, unit }, spread) {
  const scene = decodePicture((await entry.load()).default);
  const rand = seeded(9);
  const fit = pictureLayout({ width, height, aspect: scene.w / scene.h, words: entry.words, measure: anton, park });
  const phases = picturePhases(scene, fit.box, entry.finale, rand, entry.beats);
  const regions = phases[0].map(list => list.slice());
  let fillers = [];
  for (const row of fit.rows) {
    const cell = row.width / row.text.length;
    Array.from(row.text).forEach((char, i) => {
      if (!char.trim()) return;
      const brush = Math.max(4, 0.09 * row.size);
      const rect = { x: row.x + (i + 0.15) * cell, y: row.baseline - row.capHeight, w: 0.7 * cell, h: row.capHeight };
      fillers.push({ layer: 'fill', paint: 0, strokes: [{ width: brush, points: boxSpiral(rect, brush, rand) }], bulge: rand(), pause: rand() });
    });
  }
  const type = fillers.slice();
  let dealt = null;
  if (spread) {
    dealt = spreadPicture(phases[0], fillers);
    phases[0] = dealt.lists;
    fillers = dealt.fillers;
  }
  const starts = BOTS.map((_, i) => [width * (0.15 + i * 0.23), -30]);
  const parks = BOTS.map((_, i) => [width * (0.1 + i * 0.22), height - 8]);
  const { lists, barriers, makespan } = schedulePainters({ phases, fillers, starts, parks, unit });
  const spans = [];
  lists.forEach((items, bot) => {
    let at = starts[bot];
    let clock = 0;
    for (const item of items) {
      if (item.park) { at = item.park; continue; }
      if (item.wait !== undefined) { clock = barriers[item.phase]; continue; }
      const { cost, end } = jobCost(at, item.job, unit);
      spans.push({ bot, job: item.job, from: clock, to: clock + cost, ink: item.job.strokes.reduce((length, stroke) => length + strokeLength(stroke), 0) });
      clock += cost;
      at = end;
    }
  });
  const picture = spans.filter(span => span.job.picture);
  const all = picture.reduce((total, span) => total + span.ink, 0);
  const doneBy = time => picture.reduce((total, span) => total + span.ink * Math.min(1, Math.max(0, (time - span.from) / (span.to - span.from))), 0) / all;
  // The share of the round that has passed when that share of the picture's ink is down.
  const when = (share) => { for (let step = 0; step <= 400; step += 1) if (doneBy((makespan * step) / 400) >= share) return step / 400; return 1; };
  return { regions, type, dealt, lists, makespan, spans, picture, when };
}

test('spreadPicture: a coloring page lasts as long as its round', async () => {
  const stages = [
    { name: 'phone', width: 362, height: 416, park: STRIP, unit: 118 },
    { name: 'desktop', width: 755, height: 457, park: 0, unit: 205 },
  ];
  for (const entry of POSTER_PICTURES.filter(candidate => candidate.kind === 'sheet')) {
    for (const stage of stages) {
      const where = `${entry.id}, ${stage.name}`;
      const plain = await sheetRound(entry, stage, false);
      const spread = await sheetRound(entry, stage, true);

      // Nothing is lost, doubled or reordered: every region once, each
      // painter's regions in the plan's order, every letter once.
      spread.dealt.lists.forEach((list, bot) => {
        assert.deepEqual(list.filter(job => job.picture), spread.regions[bot], `${where}: ${BOTS[bot].name}'s regions, in order`);
      });
      // The round opens on the page and on the type at once: the two painters
      // with the most to colour start on the page, the other two on the type.
      const inkOn = list => list.reduce((length, job) => length + job.strokes.reduce((part, stroke) => part + strokeLength(stroke), 0), 0);
      const byWork = spread.regions.map((list, bot) => ({ bot, ink: inkOn(list) })).sort((a, b) => b.ink - a.ink);
      assert.deepEqual(byWork.map(({ bot }) => !!spread.dealt.lists[bot][0].picture), [true, true, false, false], `${where}: who starts where`);
      const letters = [...spread.dealt.lists.flat().filter(job => !job.picture), ...spread.dealt.fillers];
      assert.equal(letters.length, spread.type.length, `${where}: every letter is still there`);
      assert.equal(new Set(letters).size, spread.type.length, `${where}: and none twice`);
      assert.deepEqual(spread.dealt.fillers, spread.type.filter(job => spread.dealt.fillers.includes(job)), `${where}: what is left keeps its order`);
      assert.equal(spread.spans.length, plain.spans.length, `${where}: the same jobs are painted`);
      // Type and page take turns: for most painters a region comes after a letter.
      const mixed = spread.dealt.lists.filter(list => { const kinds = list.map(job => !!job.picture); return kinds.includes(false) && kinds.lastIndexOf(true) > kinds.indexOf(false); });
      assert.ok(mixed.length >= 2, `${where}: ${mixed.length} painters come back to the page after colouring type`);
      // A region is only ever slowed, at most to half speed.
      for (const span of spread.picture) assert.ok((span.job.slow || 1) >= 1 && (span.job.slow || 1) <= 2 + 1e-9, `${where}: slow ${span.job.slow}`);

      // The page fills up through the round instead of at its start, and the
      // round is not made longer by the trips to the type and back.
      const report = `80% of the page at ${(plain.when(0.8) * 100).toFixed(0)}% of the round before, ${(spread.when(0.8) * 100).toFixed(0)}% now`;
      assert.ok(spread.when(0.8) >= 0.62, `${where}: ${report}`);
      assert.ok(spread.when(0.8) >= plain.when(0.8) - 0.03, `${where}: ${report}`); // (the whale was never front-loaded on a phone)
      // (Dealt in thirds. In halves, half the snail was down 36% of the way through its round on a desktop.)
      assert.ok(spread.when(0.5) >= plain.when(0.5) && spread.when(0.5) >= 0.39, `${where}: half the page at ${(spread.when(0.5) * 100).toFixed(0)}% of the round (${(plain.when(0.5) * 100).toFixed(0)}% before)`);
      assert.ok(spread.when(0.95) >= 0.85, `${where}: the last of the page at ${(spread.when(0.95) * 100).toFixed(0)}% of the round`);
      assert.ok(spread.makespan <= 1.1 * plain.makespan, `${where}: makespan ${spread.makespan.toFixed(0)} against ${plain.makespan.toFixed(0)}`);
    }
  }
  // The snail was the front-loaded one: four fifths of the page were down
  // before the round was half over.
  const snail = POSTER_PICTURES.find(entry => entry.id === 'snail');
  assert.ok((await sheetRound(snail, stages[1], false)).when(0.8) < 0.5);

  // Same input, same deal; the input lists are not changed.
  const perPainter = [[jobAt(seeded(1), 10, 10, 90, { picture: true }), jobAt(seeded(2), 60, 10, 90, { picture: true })], [], [jobAt(seeded(3), 10, 60, 300, { picture: true })], []];
  const type = [jobAt(seeded(4), 200, 10, 60), jobAt(seeded(5), 220, 10, 60), jobAt(seeded(6), 240, 10, 60)];
  const before = [perPainter.map(list => list.slice()), type.slice()];
  const first = spreadPicture(perPainter, type);
  assert.deepEqual([perPainter, type], before);
  assert.deepEqual(spreadPicture(perPainter, type), first);
  assert.deepEqual(first.lists[1], [], 'a painter with no regions is dealt nothing here: the scheduler gives it type');
  // Nothing to deal: no type, or no regions.
  assert.deepEqual(spreadPicture(perPainter, []).lists, perPainter);
  assert.deepEqual(spreadPicture([[], [], [], []], type), { lists: [[], [], [], []], fillers: type });
});

test('12. selectPosterPictures and posterSheetId', () => {
  const ids = list => list.map(entry => entry.id);
  assert.deepEqual(ids(POSTER_PICTURES), ['mona-lisa', 'snail', 'whale']);
  assert.deepEqual(ids(selectPosterPictures(null, false)), ['mona-lisa', 'snail', 'whale']);
  assert.deepEqual(ids(selectPosterPictures(undefined, false)), ['mona-lisa', 'snail', 'whale']);
  assert.equal(selectPosterPictures(null, false), POSTER_PICTURES, 'the same list every time, so the page can keep it');
  assert.deepEqual(selectPosterPictures('off', false), []);
  assert.deepEqual(selectPosterPictures('', false), []);
  assert.deepEqual(ids(selectPosterPictures('snail,whale', false)), ['snail', 'whale']);
  assert.deepEqual(ids(selectPosterPictures('whale,snail', false)), ['snail', 'whale'], 'manifest order, not the list\'s');
  assert.deepEqual(ids(selectPosterPictures('mona-lisa', false)), ['mona-lisa']);
  assert.deepEqual(selectPosterPictures('octopus,<script>', false), []);
  // Save-Data wins over everything.
  assert.deepEqual(selectPosterPictures(null, true), []);
  assert.deepEqual(selectPosterPictures('snail,whale', true), []);

  assert.deepEqual(POSTER_SHEET_IDS, ['rainbow-shell-snail-coloring-page', 'happy-whale-splashing-water-coloring-page']);
  for (const id of POSTER_SHEET_IDS) assert.equal(posterSheetId(id), id);
  for (const other of ['../x', '', null, undefined, 'some-other-sheet', 'rainbow-shell-snail-coloring-page/..', ['rainbow-shell-snail-coloring-page']]) {
    assert.equal(posterSheetId(other), '');
  }

  // What the page shows and says about each picture.
  for (const entry of POSTER_PICTURES) {
    assert.match(entry.words, /^(Paint|Color) with us\.$/);
    assert.ok(entry.seconds >= 15 && entry.seconds <= 40);
    assert.equal(typeof entry.load, 'function');
    assert.ok(['painting', 'sheet'].includes(entry.kind));
    if (entry.kind === 'sheet') assert.ok(entry.noun && entry.sheetId && entry.art);
  }
});
