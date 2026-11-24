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

// Where a picture and its line of poster type go on a stage of width x height.
//   aspect   the picture's width / height
//   words    the message, e.g. 'Paint with us.' (printed in capitals)
//   measure  (text, size) -> { width, cap } for the poster face at that size
// A narrow stage stacks the picture above one line of type; a wide one puts
// the picture on the right, under half the width, beside one word per row.
// Returns { narrow, box: { x, y, w, h }, rows } with rows shaped like the
// headline's ({ text, size, x, baseline, width, capHeight }), or null when the
// picture would come out smaller than PICTURE_MIN.
export function pictureLayout({ width, height, aspect, words, measure }) {
  const narrow = width < 620;
  const pad = Math.max(10, 0.025 * width);
  const text = words.toUpperCase().trim();
  let box;
  let rows;
  if (narrow) {
    const size = Math.min(0.24 * width, ((width - 2 * pad) / measure(text, 100).width) * 100);
    const type = measure(text, size);
    const bottom = Math.max(6, 0.12 * size); // room for the print shadow under the type
    const gap = Math.max(10, 0.2 * size);
    const top = Math.max(6, 0.02 * width);
    let ph = height - top - gap - type.cap - bottom;
    let pw = ph * aspect;
    if (pw > width - 2 * pad) { pw = width - 2 * pad; ph = pw / aspect; }
    // A stage taller than the block needs gets the block centred.
    const y = top + Math.max(0, (height - top - (ph + gap + type.cap + bottom)) / 2);
    box = { x: (width - pw) / 2, y, w: pw, h: ph };
    rows = [{ text, size, x: (width - type.width) / 2, baseline: y + ph + gap + type.cap, width: type.width, capHeight: type.cap }];
  } else {
    const top = Math.max(8, 0.02 * height);
    const shadow = 10;
    let ph = height - top - shadow;
    let pw = ph * aspect;
    if (pw > 0.5 * width) { pw = 0.5 * width; ph = pw / aspect; }
    box = { x: width - pad - pw - 4, y: top + (height - top - shadow - ph) / 2, w: pw, h: ph };
    const column = box.x - Math.max(24, 0.04 * width) - pad;
    // One word per row, in the headline's own rhythm; `tall` is the stack's
    // height, the last row's descent and print shadow included.
    const build = (shrink) => {
      const placed = [];
      let y = 0;
      let tall = 0;
      for (const word of text.split(/\s+/)) {
        const size = Math.min(0.5 * column, (column / measure(word, 100).width) * 100) * shrink;
        const type = measure(word, size);
        if (!placed.length) y = 0.16 * size;
        const baseline = y + type.cap;
        placed.push({ text: word, size, x: pad, baseline, width: type.width, capHeight: type.cap });
        y = baseline + 0.17 * size;
        tall = y + 0.06 * size;
      }
      return { placed, tall };
    };
    let stack = build(1);
    if (stack.tall > height) stack = build(height / stack.tall);
    rows = stack.placed;
  }
  if (!(box.h >= PICTURE_MIN.h && box.w >= PICTURE_MIN.w)) return null;
  return { narrow, box, rows };
}

// Which picture a picture slot shows, keeping the manifest's order. statusOf
// (entry) is 'idle', 'loading', 'ready' or 'failed'. From `cursor` on, once
// round the list: the first ready picture is returned with the cursor for the
// next slot; a failed one is passed over; one that is not loaded yet means
// "skip this slot and ask again" (null, and the cursor stays where it is).
export function nextPicture(entries, cursor, statusOf) {
  for (let i = cursor; i < cursor + entries.length; i += 1) {
    const entry = entries[i % entries.length];
    const status = statusOf(entry);
    if (status === 'ready') return { entry, cursor: i + 1 };
    if (status !== 'failed') return null;
  }
  return null;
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
