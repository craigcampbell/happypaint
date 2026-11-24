// Planning for the homepage poster: what a marker's travel costs, and which of
// the four demo bots paints what, when. Pure functions: no DOM, no Node
// globals, and no randomness of its own (every seeded number arrives on the
// jobs), so the same input always gives the same plan.
//
// Vocabulary
//   job      one thing a bot paints without stopping: a letter, a doodle, one
//            region of a picture.
//            { layer: 'fill' | 'top', color, strokes: [{ width, points }],
//              bulge, pause, slow?, picture? }
//            `bulge` and `pause` are two numbers in 0..1 drawn by the caller
//            from the round's seeded generator; `slow` (default 1) multiplies
//            the cost of drawing. A job's strokes and `slow` must not change
//            once it has been priced; its colour may.
//   cost     marker travel in pixels. Drawing costs its length; moving with
//            the pen up is TRAVEL_BOOST times cheaper. The engine turns cost
//            into time by spending so many pixels per second.
//   segment  what the engine animates: { from, to, draw, cost } and, for a
//            curved hop, `ctrl`; for a drawn one, `layer`, `color`, `width`.

export const QUANTUM = 12;       // px of marker travel per interleave step
export const TRAVEL_BOOST = 2.6; // a lifted pen moves this many times faster
export const MIN_COST = 0.01;    // every segment costs something: the engine divides by it
export const PICTURE_MIN = { w: 100, h: 150 }; // a picture box smaller than this is not shown

const SHORT_HOP = 12;      // px: shorter hops go straight
const CURVE_STEPS = 8;
const DAB = 0.1;           // px: a one-point stroke is drawn as a segment this long
const FALLBACK_BULGE = 0.3;

const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// ---- picture plans ----------------------------------------------------------
// A picture (the Mona Lisa, a coloring page) arrives as a generated data module:
//   { v: 1, id, w, h, inks: ['#rrggbb', ...], bots: [pip, fern, momo, zed] }
// Each bot is a list of 1 to 4 phases, each phase a list of jobs in painting
// order, each job [inkIndex, stroke, ...] and each stroke
// [width, x0, y0, dx1, dy1, ...], all whole numbers in plan units (w x h).
// It is checked like any other input before a round is built on it. A marker
// may pass the paper's edge by at most 3% of the paper's width, half the
// marker's own width included: picture strokes land on every opaque pixel of
// the fill canvas, and the letters of the message line are opaque pixels a
// little further out.

// Reads a plan in one pass: throws on the first thing that is wrong (the
// message names it), otherwise returns the plan decoded.
function readPlan(plan) {
  const whole = Number.isInteger;
  const isList = Array.isArray;
  const fail = (what) => { throw new Error(what); };
  if (!plan || typeof plan !== 'object' || Object.keys(plan).sort().join() !== 'bots,h,id,inks,v,w') fail('keys');
  const { v, id, w, h, inks, bots } = plan;
  if (v !== 1) fail('version');
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) fail('id');
  if (!whole(w) || !whole(h) || w < 16 || h < 16 || w > 4096 || h > 4096) fail('size');
  if (!isList(inks) || inks.length > 24 || !inks.every(ink => typeof ink === 'string' && /^#[0-9a-f]{6}$/.test(ink))) fail('inks');
  if (!isList(bots) || bots.length !== 4) fail('bots');
  const edge = 0.03 * w;
  const phases = [];
  let jobs = 0;
  let strokes = 0;
  let points = 0;
  bots.forEach((list, bot) => {
    if (!isList(list) || !list.length || list.length > 4) fail('phases');
    list.forEach((phase, p) => {
      if (!isList(phase)) fail('phase');
      while (phases.length <= p) phases.push([[], [], [], []]);
      for (const job of phase) {
        if (!isList(job) || job.length < 2 || !whole(job[0]) || !inks[job[0]]) fail('job');
        if ((jobs += 1) > 1500) fail('jobs');
        const decoded = { ink: inks[job[0]], strokes: [] };
        for (let s = 1; s < job.length; s += 1) {
          const stroke = job[s];
          if (!isList(stroke) || stroke.length < 3 || stroke.length % 2 !== 1 || !stroke.every(whole)) fail('stroke');
          if ((strokes += 1) > 3000) fail('strokes');
          if ((points += (stroke.length - 1) / 2) > 20000) fail('points');
          const width = stroke[0];
          if (width < 1 || width > 0.2 * w) fail('width');
          // How close to an edge the middle of the marker may come.
          const reach = width / 2 - edge;
          const path = [];
          let x = 0;
          let y = 0;
          for (let i = 1; i < stroke.length; i += 2) {
            x += stroke[i];
            y += stroke[i + 1];
            if (x < reach || x > w - reach || y < reach || y > h - reach) fail('paper');
            path.push([x, y]);
          }
          decoded.strokes.push({ width, points: path });
        }
        phases[p][bot].push(decoded);
      }
    });
  });
  if (!jobs) fail('empty');
  return { id, w, h, inks, phases };
}

// { ok: true } or { ok: false, error }, where error names what is wrong:
// keys, version, id, size, inks, bots, phases, phase, job, stroke, width,
// paper (a marker leaves the paper), jobs, strokes or points (too many), empty.
// Never throws.
export function validatePicturePlan(plan) {
  try {
    readPlan(plan);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

// { id, w, h, inks, phases } with phases[p][bot] = [{ ink: '#rrggbb',
// strokes: [{ width, points }] }] in plan units; every phase has an entry for
// every bot. Throws when the plan is not valid.
export function decodePicture(plan) {
  return readPlan(plan);
}

// A hop with the pen up follows a quadratic curve that leans to one side.
// `bulge` (0..1) picks the side and how far. Returns the control point and the
// length of the curve.
export function travel(from, to, bulge) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const span = Math.hypot(dx, dy);
  let ctrl = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  if (span >= SHORT_HOP) {
    const b = 2 * bulge - 1;
    const lean = (0.12 + 0.2 * Math.abs(b)) * Math.sign(b);
    ctrl = [ctrl[0] - dy * lean, ctrl[1] + dx * lean];
  }
  let length = 0;
  let previous = from;
  for (let i = 1; i <= CURVE_STEPS; i += 1) {
    const t = i / CURVE_STEPS;
    const u = 1 - t;
    const point = [u * u * from[0] + 2 * u * t * ctrl[0] + t * t * to[0], u * u * from[1] + 2 * u * t * ctrl[1] + t * t * to[1]];
    length += distance(previous, point);
    previous = point;
  }
  return { ctrl, length };
}

// Where the pen is at fraction t of a curved hop: slow out, slow in.
export function curvePoint(from, ctrl, to, t) {
  const e = t * t * (3 - 2 * t);
  const u = 1 - e;
  return [u * u * from[0] + 2 * u * e * ctrl[0] + e * e * to[0], u * u * from[1] + 2 * u * e * ctrl[1] + e * e * to[1]];
}

// ---- one cost model ---------------------------------------------------------
// hopSegment, approach and body are the only code that prices marker travel.
// jobSegments, jobCost, schedulePainters and flattenPainter all go through
// them, so the scheduler's clocks and the engine's segments cannot disagree.

const hopSegment = (from, to, bulge) => {
  const hop = travel(from, to, bulge);
  return { from, to, ctrl: hop.ctrl, draw: false, cost: Math.max(MIN_COST, hop.length / TRAVEL_BOOST) };
};

// Getting to a job: a curved hop and, after a long one, a short pause before
// the first stroke.
const approach = (at, first, job, unit) => {
  const segments = [hopSegment(at, first, job.bulge ?? 0.5)];
  if (distance(at, first) > 0.6 * unit) {
    segments.push({ from: first, to: first, draw: false, cost: Math.max(MIN_COST, unit * (0.06 + 0.12 * (job.pause ?? 0.5))) });
  }
  return segments;
};

// The job itself, from its first point on: every stroke, and a straight hop
// between one stroke and the next.
const body = (job) => {
  const slow = job.slow || 1;
  const segments = [];
  let pen = null;
  for (const stroke of job.strokes) {
    const { points } = stroke;
    if (!points.length) continue;
    if (pen) segments.push({ from: pen, to: points[0], draw: false, cost: Math.max(MIN_COST, distance(pen, points[0]) / TRAVEL_BOOST) });
    const { layer, color } = job;
    const { width } = stroke;
    if (points.length === 1) {
      segments.push({ from: points[0], to: [points[0][0] + DAB, points[0][1]], draw: true, layer, color, width, cost: Math.max(MIN_COST, DAB * slow) });
    }
    for (let i = 1; i < points.length; i += 1) {
      segments.push({ from: points[i - 1], to: points[i], draw: true, layer, color, width, cost: Math.max(MIN_COST, distance(points[i - 1], points[i]) * slow) });
    }
    pen = points[points.length - 1];
  }
  return segments;
};

const firstPoint = (job) => {
  for (const stroke of job.strokes) if (stroke.points.length) return stroke.points[0];
  return null;
};

// The part of a job that does not depend on where the painter comes from,
// worked out once per job: its segments, what they cost together, and where
// they leave the pen. (A job's colour may be set after it was priced, so the
// kept segments are given the colour again when a painter's list is flattened.)
const priced = new WeakMap();
const bodyCost = (job) => {
  let known = priced.get(job);
  if (!known) {
    const segments = body(job);
    let cost = 0;
    for (const segment of segments) cost += segment.cost;
    let end = null;
    for (const stroke of job.strokes) if (stroke.points.length) end = stroke.points[stroke.points.length - 1];
    known = { cost, end, segments };
    priced.set(job, known);
  }
  return known;
};

// The segments of one job for a painter standing at `at`. `unit` is the mean
// type size of the page headline, so pauses feel the same in every round.
export function jobSegments(at, job, unit) {
  const first = firstPoint(job);
  if (!first) return [];
  return [...approach(at, first, job, unit), ...body(job)];
}

// { cost, end }: the summed cost of jobSegments(at, job, unit) and the point
// where the job leaves the pen.
export function jobCost(at, job, unit) {
  const first = firstPoint(job);
  if (!first) return { cost: 0, end: at };
  let cost = 0;
  for (const segment of approach(at, first, job, unit)) cost += segment.cost;
  const known = bodyCost(job);
  return { cost: cost + known.cost, end: known.end };
}

// ---- who paints what, when --------------------------------------------------

// Builds the painters' lists so that a picture is painted in phase order and
// nobody stands idle while there is type to colour.
//   phases[p][bot]  picture jobs of phase p for that painter, in painting order
//   fillers         everything else (letters, doodles, the underline), in the
//                   order they should be offered
//   starts[bot]     where each painter enters
//   parks[bot]      where each painter steps aside
// Returns { lists, barriers, makespan }. lists[bot] holds items in order:
//   { job }                    paint it
//   { park: point, bulge }     step aside to wait
//   { wait: cost, phase: p }   stand still; exactly one per painter and phase,
//                              and its end is barriers[p] (the cost can be 0)
// All picture strokes of phase p end by barriers[p], and none of phase p + 1
// starts before it. With no phases this is "give each filler to the least busy
// painter".
export function schedulePainters({ phases = [], fillers = [], starts, parks, unit }) {
  const painters = starts.map((start, index) => ({ index, at: start, clock: 0, list: [], bulge: FALLBACK_BULGE }));
  const queue = fillers.slice();
  const barriers = [];
  const give = (painter, job) => {
    const { cost, end } = jobCost(painter.at, job, unit);
    painter.list.push({ job });
    painter.clock += cost;
    painter.at = end;
    if (job.bulge !== undefined) painter.bulge = job.bulge;
  };

  phases.forEach((perPainter, phase) => {
    for (const painter of painters) {
      for (const job of perPainter[painter.index] || []) give(painter, job);
    }
    const barrier = Math.max(...painters.map(painter => painter.clock));

    // Fill the slack with type: the painter with the most time to spare goes
    // first and takes the first queued filler it can finish before the barrier.
    for (let placed = true; placed && queue.length;) {
      placed = false;
      const bySlack = painters.slice().sort((a, b) => (a.clock - b.clock) || (a.index - b.index));
      for (const painter of bySlack) {
        const slack = barrier - painter.clock;
        const pick = queue.findIndex(job => jobCost(painter.at, job, unit).cost <= slack);
        if (pick < 0) continue;
        give(painter, queue.splice(pick, 1)[0]);
        placed = true;
        break;
      }
    }

    // Everybody waits for the barrier. A long wait is spent at the parking
    // spot, so an idle name tag does not sit on the picture.
    for (const painter of painters) {
      let wait = barrier - painter.clock;
      const park = parks[painter.index];
      if (wait > 3 * unit) {
        const hop = hopSegment(painter.at, park, painter.bulge);
        if (hop.cost < wait) {
          painter.list.push({ park, bulge: painter.bulge });
          painter.at = park;
          wait -= hop.cost;
        }
      }
      painter.list.push({ wait: Math.max(0, wait), phase });
      painter.clock = barrier;
    }
    barriers.push(barrier);
  });

  // What is left goes, one by one, to whoever is free first.
  while (queue.length) {
    let next = painters[0];
    for (const painter of painters) if (painter.clock < next.clock) next = painter;
    give(next, queue.shift());
  }

  return {
    lists: painters.map(painter => painter.list),
    barriers,
    makespan: Math.max(0, ...painters.map(painter => painter.clock)),
  };
}

// Turns one painter's list into the engine's segments, then steps the painter
// aside to `park` so its name tag does not cover the poster. Every segment has
// a positive cost. The costs up to and including the wait that ends phase p
// add up to barriers[p].
export function flattenPainter(items, start, park, unit) {
  const segments = [];
  let at = start;
  let bulge = FALLBACK_BULGE;
  for (const item of items) {
    if (item.job) {
      const first = firstPoint(item.job);
      if (!first) continue;
      const known = bodyCost(item.job);
      for (const segment of approach(at, first, item.job, unit)) segments.push(segment);
      for (const segment of known.segments) {
        if (segment.draw) segment.color = item.job.color;
        segments.push(segment);
      }
      at = known.end;
      if (item.job.bulge !== undefined) bulge = item.job.bulge;
    } else if (item.park) {
      segments.push(hopSegment(at, item.park, item.bulge ?? bulge));
      at = item.park;
    } else if (item.wait >= 1e-9) {
      segments.push({ from: at, to: at, draw: false, cost: item.wait });
    }
  }
  segments.push(hopSegment(at, park, bulge));
  return segments;
}
