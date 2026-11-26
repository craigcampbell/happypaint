// What a room's fills cost a replay, kept op by op instead of read off the
// whole history for every fill (fix round 3, D1).
//
// The fill budget (src/utils/fill.js fillBudgetVerdict) is checked for every
// fill a socket sends, accepted or refused. Reading the frame's history for
// each one cost ~6 ms in a 20,000-op room, so a few sockets sending fills at
// the op rate could hold the whole server. The ledger answers the same
// questions from running totals:
//   - what a frame's fills cost (box area of every fill a replay floods, a
//     run of recolours once: fillReplayPlan's rule) and how many fill ops it
//     holds (FILL_OPS_PER_FRAME), and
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
// It also finds the fills whose box lies inside a given box without reading
// the others (fix round 4, N1): the history cap's trim asks that for every
// stroke it cuts off (which fills were poured into it, server/fillDeps.js),
// and walking every fill on the layer each time let a room full of tiny fills
// stall the server. Each layer's fills sit in a coarse grid by the top-left
// corner of their box, so a query reads only the cells its box covers.
//
// Pure: `layerKeyOf(op)` names the layer an op paints on (frame and layer,
// routed as clients route it; null for an op that paints nothing) and
// `frameIdOf(op)` its frame. The caller feeds every op appended to the
// history (`append`, in order), every op the history cap trims off its front
// (`trim`, in order) and every fill taken out of the middle (`remove`), and
// builds a new ledger whenever the history is changed any other way.

import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../src/utils/layers.js';
import { SMALL_FILL_PAGES, normalizeFillOp } from '../src/utils/fill.js';

const PAGE_AREA = CANVAS_WIDTH * CANVAS_HEIGHT;

// The grid: 125 world px cells, 32 x 20 over the page. A fill lives in the cell
// of its box's top-left corner; a box inside a query box has that corner
// inside it too, so the cells the query box covers hold every answer.
const CELL = 125;
const COLS = Math.ceil(CANVAS_WIDTH / CELL);
const ROWS = Math.ceil(CANVAS_HEIGHT / CELL);
const cellCol = (x) => Math.min(COLS - 1, Math.max(0, Math.floor(x / CELL)));
const cellRow = (y) => Math.min(ROWS - 1, Math.max(0, Math.floor(y / CELL)));

// The layer's last op is a fill that was taken out of the middle of the
// history: what came before it on the layer is not known here, so the next
// fill is no recolour (its claim is dropped and it is weighed as a new fill;
// a fresh ledger may be kinder, never stricter).
const UNKNOWN_LAST = Object.freeze({ op: null, fill: null, run: null });

function samePixels(a, b) {
  return a.n === b.n && a.box[0] === b.box[0] && a.box[1] === b.box[1] && a.box[2] === b.box[2] && a.box[3] === b.box[3];
}

export function createFillLedger(layerKeyOf, frameIdOf) {
  const last = new Map(); // layer key -> { op, fill, run } (fill and run null for any other op)
  const frames = new Map(); // frame id -> { total, big, fills }: box area (px) of the fills a replay floods, fill ops held
  const placed = new WeakMap(); // fill op -> { run, frameId, key, cell, x0, y0, x1, y1 }
  const byLayer = new Map(); // layer key -> { ops: [fill ops in order], head, cells: [cell -> [fill ops]] }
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
    if (!cost) frames.set(frameId, (cost = { total: 0, big: 0, fills: 0 }));
    return cost;
  }

  function append(op) {
    const r = read(op, (key) => last.get(key));
    if (!r) return;
    if (!r.fill) {
      last.set(r.key, { op, fill: null, run: null });
      return;
    }
    const frameId = frameIdOf(op);
    const cost = costOf(frameId);
    let run = r.run;
    if (run) {
      run.alive += 1;
    } else {
      const area = r.fill.box[2] * r.fill.box[3];
      run = { frameId, area, big: area / PAGE_AREA > SMALL_FILL_PAGES, alive: 1 };
      cost.total += area;
      if (run.big) cost.big += area;
    }
    cost.fills += 1;
    last.set(r.key, { op, fill: r.fill, run });
    let layer = byLayer.get(r.key);
    if (!layer) byLayer.set(r.key, (layer = { ops: [], head: 0, cells: new Array(COLS * ROWS) }));
    layer.ops.push(op);
    const [x0, y0, w, h] = r.fill.box;
    const cell = cellRow(y0) * COLS + cellCol(x0);
    (layer.cells[cell] || (layer.cells[cell] = [])).push(op);
    placed.set(op, { run, frameId, key: r.key, cell, x0, y0, x1: x0 + w, y1: y0 + h });
    fillCount += 1;
  }

  // Take one stored fill out of the books. `front`: it is the oldest op left
  // (a front trim), so it heads its layer's queue and its cell's list.
  function drop(op, front) {
    const at = placed.get(op);
    if (!at) return;
    placed.delete(op);
    const { run } = at;
    run.alive -= 1;
    const cost = costOf(at.frameId);
    if (run.alive === 0) {
      cost.total -= run.area;
      if (run.big) cost.big -= run.area;
    }
    cost.fills -= 1;
    fillCount -= 1;
    const layer = byLayer.get(at.key);
    if (!layer) return;
    if (front && layer.ops[layer.head] === op) layer.head += 1;
    else {
      const i = layer.ops.indexOf(op, layer.head);
      if (i >= 0) layer.ops.splice(i, 1);
    }
    const list = layer.cells[at.cell];
    if (list) {
      if (list[0] === op) list.shift();
      else {
        const i = list.indexOf(op);
        if (i >= 0) list.splice(i, 1);
      }
      if (!list.length) layer.cells[at.cell] = undefined;
    }
    if (layer.head >= layer.ops.length) byLayer.delete(at.key);
    else if (layer.head > 64 && layer.head * 2 > layer.ops.length) {
      layer.ops = layer.ops.slice(layer.head);
      layer.head = 0;
    }
  }

  // Ops cut off the FRONT of the history, oldest first. A run whose first
  // fills went keeps its cost while any of its fills stay (the first one left
  // is then the run's head, with the same box).
  function trim(removed) {
    for (const op of removed) {
      if (!op || typeof op !== 'object') continue;
      const key = layerKeyOf(op);
      if (op.kind === 'fill') drop(op, true);
      // The layer's last op went: every op on that layer went (a front trim).
      if (key != null && last.get(key)?.op === op) last.delete(key);
    }
  }

  // Fills taken out of the MIDDLE of the history (the history cap dropping
  // the fills poured into an outline it cut off). A run keeps its cost while
  // any of its fills stay, as for a trim: a replay floods the first one left
  // in that box. A layer whose last op went forgets what its last op is.
  function remove(ops) {
    for (const op of ops) {
      if (!op || typeof op !== 'object' || op.kind !== 'fill') continue;
      const key = placed.get(op)?.key;
      drop(op, false);
      if (key != null && last.get(key)?.op === op) last.set(key, UNKNOWN_LAST);
    }
  }

  // The canonical fills of `ops` (appended in order after the history) that a
  // replay would flood, i.e. that cost budget; a true recolour costs nothing.
  // `fills` counts every fill op that would be stored (recolours too).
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
    return { counted, chained, fills: counted.length + chained };
  }

  return {
    append,
    trim,
    remove,
    plan,
    /** Whether one more fill is a true recolour of the fill before it on its layer. */
    isChain(op) {
      return plan([op]).chained === 1;
    },
    /**
     * What a frame's fills cost, in pages ({ total, big }, as fillFrameCost),
     * and how many fill ops it holds (`fills`: recolours and hidden ones too).
     */
    cost(frameId) {
      const cost = frames.get(frameId);
      return cost ? { total: cost.total / PAGE_AREA, big: cost.big / PAGE_AREA, fills: cost.fills } : { total: 0, big: 0, fills: 0 };
    },
    /** Whether any fill op is stored on one of the given layers (a Set of layer keys). */
    hasFillsOn(keys) {
      for (const key of keys) if (byLayer.has(key)) return true;
      return false;
    },
    /** The fill ops on the given layers (a Set of layer keys), oldest first per layer. */
    fillsOn(keys) {
      const out = [];
      for (const key of keys) {
        const layer = byLayer.get(key);
        if (!layer) continue;
        for (let i = layer.head; i < layer.ops.length; i += 1) out.push(layer.ops[i]);
      }
      return out;
    },
    /**
     * The fill ops on layer `key` whose box lies inside one of `boxes`
     * ({ x0, y0, x1, y1 } each, edges included: server/fillDeps.js's rule),
     * each once, in no set order. Reads only the grid cells the boxes cover.
     */
    fillsInside(key, boxes) {
      const layer = byLayer.get(key);
      const out = [];
      if (!layer || !boxes) return out;
      let seen = null;
      let found = 0;
      for (const box of boxes) {
        if (!box || Number.isNaN(box.x0) || Number.isNaN(box.y0) || Number.isNaN(box.x1) || Number.isNaN(box.y1)) continue;
        if (box.x1 < box.x0 || box.y1 < box.y0) continue; // holds nothing
        if (found && !seen) seen = new Set(out); // a fill inside two copies' boxes is listed once
        const c0 = cellCol(box.x0);
        const c1 = cellCol(box.x1);
        const r1 = cellRow(box.y1);
        for (let row = cellRow(box.y0); row <= r1; row += 1) {
          for (let col = c0; col <= c1; col += 1) {
            const list = layer.cells[row * COLS + col];
            if (!list) continue;
            for (let i = 0; i < list.length; i += 1) {
              const op = list[i];
              const at = placed.get(op);
              if (at.x0 < box.x0 || at.y0 < box.y0 || at.x1 > box.x1 || at.y1 > box.y1) continue;
              if (seen) {
                if (seen.has(op)) continue;
                seen.add(op);
              }
              out.push(op);
              found += 1;
            }
          }
        }
      }
      return out;
    },
    /** Every fill op of a frame, hidden ones too. */
    fillsOfFrame(frameId) {
      const out = [];
      for (const layer of byLayer.values()) {
        for (let i = layer.head; i < layer.ops.length; i += 1) {
          if (placed.get(layer.ops[i])?.frameId === frameId) out.push(layer.ops[i]);
        }
      }
      return out;
    },
    get fillCount() {
      return fillCount;
    },
  };
}
