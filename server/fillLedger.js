// What a room's fills cost a replay, kept op by op instead of read off the
// whole history for every fill (fix round 3, D1).
//
// The fill budget (src/utils/fill.js fillBudgetVerdict) is checked for every
// fill a socket sends, accepted or refused. Reading the frame's history for
// each one cost ~6 ms in a 20,000-op room, so a few sockets sending fills at
// the op rate could hold the whole server. The ledger answers the same
// questions from running totals:
//   - what a frame's fills cost (box area of every fill a replay floods, a
//     run of recolours once: fillReplayPlan's rule), and
//   - whether a fill's recolour claim (`chain`) holds: the op just before it
//     on its layer is a fill with the same box and pixel count.
// It reads ALL the ops of the history, hidden ones too (fix round 3, D3): a
// hidden fill still counts against its frame's budget, so hiding fills,
// filling again and restoring can never take a frame past it (a host can
// remove hidden fills for good to make room). That is never less than a
// replay of the visible ops floods: hiding ops only takes fills out of runs or
// joins runs up. And a chain claim checked against all the ops is one the
// visible replay agrees with or simply floods as an ordinary fill.
//
// Pure: `layerKeyOf(op)` names the layer an op paints on (frame and layer,
// routed as clients route it; null for an op that paints nothing) and
// `frameIdOf(op)` its frame. The caller feeds every op appended to the
// history (`append`, in order) and every op the history cap trims off its
// front (`trim`, in order), and builds a new ledger whenever the history is
// changed any other way.

import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../src/utils/layers.js';
import { SMALL_FILL_PAGES, normalizeFillOp } from '../src/utils/fill.js';

const PAGE_AREA = CANVAS_WIDTH * CANVAS_HEIGHT;

function samePixels(a, b) {
  return a.n === b.n && a.box[0] === b.box[0] && a.box[1] === b.box[1] && a.box[2] === b.box[2] && a.box[3] === b.box[3];
}

export function createFillLedger(layerKeyOf, frameIdOf) {
  const last = new Map(); // layer key -> { op, fill, run } (fill and run null for any other op)
  const frames = new Map(); // frame id -> { total, big }: box area (px) of the fills a replay floods
  const runOf = new WeakMap(); // fill op -> its run { frameId, area, big, alive }
  const byLayer = new Map(); // layer key -> { ops: [fill ops in order], head }
  let fillCount = 0;

  // How `op` lands after the ops `peek` knows: null for an op that paints
  // nothing, { key, fill: null } for any op but a fill, { key, fill, run }
  // for a fill (`run` set when it is a true recolour of the fill before it).
  function read(op, peek) {
    if (!op || typeof op !== 'object') return null;
    const key = layerKeyOf(op);
    if (key == null) return null;
    if (op.kind !== 'fill') return { key, fill: null, run: null };
    const fill = normalizeFillOp(op);
    if (!fill) return null; // every consumer skips it: it paints nothing
    const prev = peek(key);
    const run = fill.chain && prev && prev.fill && samePixels(prev.fill, fill) ? prev.run : null;
    return { key, fill, run };
  }

  function costOf(frameId) {
    let cost = frames.get(frameId);
    if (!cost) frames.set(frameId, (cost = { total: 0, big: 0 }));
    return cost;
  }

  function append(op) {
    const r = read(op, (key) => last.get(key));
    if (!r) return;
    if (!r.fill) {
      last.set(r.key, { op, fill: null, run: null });
      return;
    }
    let run = r.run;
    if (run) {
      run.alive += 1;
    } else {
      const area = r.fill.box[2] * r.fill.box[3];
      run = { frameId: frameIdOf(op), area, big: area / PAGE_AREA > SMALL_FILL_PAGES, alive: 1 };
      const cost = costOf(run.frameId);
      cost.total += area;
      if (run.big) cost.big += area;
    }
    runOf.set(op, run);
    last.set(r.key, { op, fill: r.fill, run });
    let queue = byLayer.get(r.key);
    if (!queue) byLayer.set(r.key, (queue = { ops: [], head: 0 }));
    queue.ops.push(op);
    fillCount += 1;
  }

  // Ops cut off the FRONT of the history, oldest first. A run whose first
  // fills went keeps its cost while any of its fills stay (the first one left
  // is then the run's head, with the same box).
  function trim(removed) {
    for (const op of removed) {
      if (!op || typeof op !== 'object') continue;
      const key = layerKeyOf(op);
      const run = op.kind === 'fill' ? runOf.get(op) : undefined;
      if (run) {
        runOf.delete(op);
        run.alive -= 1;
        if (run.alive === 0) {
          const cost = costOf(run.frameId);
          cost.total -= run.area;
          if (run.big) cost.big -= run.area;
        }
        fillCount -= 1;
        const queue = byLayer.get(key);
        if (queue) {
          if (queue.ops[queue.head] === op) queue.head += 1;
          else {
            const at = queue.ops.indexOf(op, queue.head);
            if (at >= 0) queue.ops.splice(at, 1);
          }
          if (queue.head >= queue.ops.length) byLayer.delete(key);
          else if (queue.head > 64 && queue.head * 2 > queue.ops.length) {
            queue.ops = queue.ops.slice(queue.head);
            queue.head = 0;
          }
        }
      }
      // The layer's last op went: every op on that layer went (a front trim).
      if (key != null && last.get(key)?.op === op) last.delete(key);
    }
  }

  // The canonical fills of `ops` (appended in order after the history) that a
  // replay would flood, i.e. that cost budget; a true recolour costs nothing.
  // Changes nothing.
  function plan(ops) {
    const over = new Map();
    const peek = (key) => (over.has(key) ? over.get(key) : last.get(key));
    const counted = [];
    let chained = 0;
    for (const op of ops) {
      const r = read(op, peek);
      if (!r) continue;
      if (r.fill && !r.run) counted.push(r.fill);
      if (r.fill && r.run) chained += 1;
      over.set(r.key, { op, fill: r.fill, run: r.fill ? (r.run || {}) : null });
    }
    return { counted, chained };
  }

  return {
    append,
    trim,
    plan,
    /** Whether one more fill is a true recolour of the fill before it on its layer. */
    isChain(op) {
      return plan([op]).chained === 1;
    },
    /** What a frame's fills cost, in pages ({ total, big }, as fillFrameCost). */
    cost(frameId) {
      const cost = frames.get(frameId);
      return cost ? { total: cost.total / PAGE_AREA, big: cost.big / PAGE_AREA } : { total: 0, big: 0 };
    },
    /** The fill ops on the given layers (a Set of layer keys), oldest first per layer. */
    fillsOn(keys) {
      const out = [];
      for (const key of keys) {
        const queue = byLayer.get(key);
        if (!queue) continue;
        for (let i = queue.head; i < queue.ops.length; i += 1) out.push(queue.ops[i]);
      }
      return out;
    },
    /** Every fill op of a frame, hidden ones too. */
    fillsOfFrame(frameId) {
      const out = [];
      for (const queue of byLayer.values()) {
        for (let i = queue.head; i < queue.ops.length; i += 1) {
          if (frameIdOf(queue.ops[i]) === frameId) out.push(queue.ops[i]);
        }
      }
      return out;
    },
    get fillCount() {
      return fillCount;
    },
  };
}
