// Which fills lean on an op that is leaving a room's replay.
//
// A fill op (src/utils/fill.js) floods whatever its layer held when it was
// made. When an op leaves the replay (a moderator hides or removes it, the
// history cap trims it), every consumer still clips the fill to its own box,
// so the fill can never flood the page; what changes depends on where the op
// was:
//   - The op ENCLOSED the fill (an outline the fill was poured into: the
//     fill's box lies inside the op's box). Without it the fill escapes to
//     the whole of its box: a square of colour nobody drew. Such a fill goes
//     with the op: it is hidden with it (and comes back with it), or removed
//     with it.
//   - The op lay INSIDE the fill's box, or beside it (a doodle the
//     background fill flowed around, a stroke next to a small fill). Without
//     it the fill covers the doodle's spot too, which is what the picture
//     looks like with that doodle gone. Such a fill stays: a background fill
//     never goes because one small doodle on the page did.
// An outline drawn as one stroke counts as a whole: a stroke reaches the room
// as many ops, and the fill is tested against the box of all of them (one box
// per symmetry copy). An outline made of several separate strokes (four lines
// for a house) is not caught; the box clip bounds what the fill does then.
// A fill that goes takes no other fill with it (a later fill inside the same
// outline is inside the outline's box too, and goes for that reason).
//
// Pure: works on plain op lists. `layerKeyOf(op)` names the layer an op paints
// on (frame and layer, routed as clients route it).

import { opCopyBoxes } from './botCanvas.js';

const strokeKey = (op) => `${op.userId}:${op.strokeId}`;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// The fill's box as { x0, y0, x1, y1 }; null for a fill without a readable box.
function fillRect(op) {
  const box = op.box;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null;
  return { x0: box[0], y0: box[1], x1: box[0] + box[2], y1: box[1] + box[3] };
}

const holds = (outer, inner) => outer.x0 <= inner.x0 && outer.y0 <= inner.y0 && inner.x1 <= outer.x1 && inner.y1 <= outer.y1;

// Grow `boxes` (one per copy) by `more`, in place; returns the array.
function unite(boxes, more) {
  if (!more) return boxes;
  for (let i = 0; i < more.length; i += 1) {
    const b = more[i];
    const a = boxes[i];
    if (!a) boxes[i] = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    else {
      a.x0 = Math.min(a.x0, b.x0);
      a.y0 = Math.min(a.y0, b.y0);
      a.x1 = Math.max(a.x1, b.x1);
      a.y1 = Math.max(a.y1, b.y1);
    }
  }
  return boxes;
}

/**
 * A cheap look at `history` before fillDependents' walk: how many fills it
 * holds, and whether one is on a layer in `layers` (a Set of layer keys).
 * Stops at the first fill on such a layer.
 */
export function scanFills(history, layers, layerKeyOf) {
  let fills = 0;
  for (const op of history) {
    if (!op || op.kind !== 'fill') continue;
    fills += 1;
    if (layers.has(layerKeyOf(op))) return { fills, onLayers: true };
  }
  return { fills, onLayers: false };
}

/**
 * The fills in `opLists` (walked in order as one list: e.g. the ops a trim
 * cut off, then the history that stays) that lean on an op in `gone`: a fill
 * after a gone op (any kind but a fill) on the same layer whose box lies
 * inside that op's box, a stroke's ops taken together. Gone ops themselves are
 * never listed.
 *
 * `gone(op)` answers whether an op is going.
 * Returns Map<fill opId, Set<opId of the gone op(s) it leans on>>.
 */
export function fillDependents(opLists, gone, layerKeyOf) {
  return walkDependents(opLists, gone, layerKeyOf).dependents;
}

/**
 * fillDependents for lists followed by fills that are not listed (fix round
 * 4, N1): the history cap's trim walks the ops it cut off and the rest of
 * their strokes, and then asks `fillsInside(layerKey, boxes)` (the room's fill
 * ledger, server/fillLedger.js) for the later fills on that layer whose box
 * lies inside one of `boxes`, instead of walking every fill on the layer.
 * Those fills come after every listed op, so the answer is fillDependents'
 * for [...opLists, every such fill]. A fill the lists hold is judged there
 * (where it stands in the walk), never again here.
 */
export function fillDependentsAfter(opLists, gone, layerKeyOf, fillsInside) {
  const { dependents, roots, walkedFills } = walkDependents(opLists, gone, layerKeyOf);
  for (const [layer, entries] of roots) {
    for (const entry of entries) {
      if (!entry.roots.size || !entry.boxes.length) continue;
      for (const op of fillsInside(layer, entry.boxes)) {
        if (!isObject(op) || op.kind !== 'fill' || walkedFills.has(op) || gone(op)) continue;
        let leansOn = dependents.get(op.opId);
        if (!leansOn) dependents.set(op.opId, (leansOn = new Set()));
        for (const root of entry.roots) leansOn.add(root);
      }
    }
  }
  return dependents;
}

function walkDependents(opLists, gone, layerKeyOf) {
  const dependents = new Map();
  const walkedFills = new Set();
  const roots = new Map(); // layer key -> [{ boxes, roots: Set }]
  const lists = Array.isArray(opLists[0]) || opLists.length === 0 ? opLists : [opLists];
  // First: which strokes have a gone op (only their ops need reading).
  const goneStrokeIds = new Set();
  const goneStrokes = new Set();
  let anyGone = false;
  for (const list of lists) {
    for (const op of list) {
      if (!isObject(op) || op.kind === 'fill' || !gone(op)) continue;
      anyGone = true;
      if (op.kind === 'draw' && typeof op.strokeId === 'string') {
        goneStrokeIds.add(op.strokeId);
        goneStrokes.add(strokeKey(op));
      }
    }
  }
  if (!anyGone) return { dependents, roots, walkedFills };
  const strokes = new Map(); // stroke key -> { entry, settings, last }
  const addEntry = (layer, entry) => {
    if (!roots.has(layer)) roots.set(layer, []);
    roots.get(layer).push(entry);
  };
  for (const list of lists) {
    for (const op of list) {
      if (!isObject(op)) continue;
      if (op.kind === 'draw' && typeof op.strokeId === 'string') {
        if (!goneStrokeIds.has(op.strokeId)) continue;
        const key = strokeKey(op);
        if (!goneStrokes.has(key)) continue;
        let stroke = strokes.get(key);
        const layer = layerKeyOf(op);
        if (!stroke) {
          stroke = { entry: { boxes: [], roots: new Set() }, settings: null, last: null };
          strokes.set(key, stroke);
          if (layer != null) addEntry(layer, stroke.entry);
        }
        const settings = isObject(op.settings) ? op.settings : stroke.settings;
        unite(stroke.entry.boxes, opCopyBoxes(op, settings, stroke.last));
        if (gone(op)) stroke.entry.roots.add(op.opId);
        stroke.settings = settings;
        const points = Array.isArray(op.points) ? op.points : [];
        const lastPoint = points.length ? points[points.length - 1] : null;
        if (lastPoint && Number.isFinite(lastPoint.x) && Number.isFinite(lastPoint.y)) stroke.last = lastPoint;
        if (op.end) strokes.delete(key); // a later op under this id is a new stroke
        continue;
      }
      if (op.kind !== 'fill') {
        if (!gone(op)) continue;
        const layer = layerKeyOf(op);
        const boxes = opCopyBoxes(op);
        if (layer != null && boxes) addEntry(layer, { boxes, roots: new Set([op.opId]) });
        continue;
      }
      walkedFills.add(op);
      if (gone(op)) continue;
      const here = roots.get(layerKeyOf(op));
      if (!here) continue;
      const rect = fillRect(op);
      let leansOn = null;
      for (const entry of here) {
        if (!entry.roots.size) continue; // no op of that stroke had gone yet when this fill was made
        if (rect && !entry.boxes.some((box) => holds(box, rect))) continue;
        if (!leansOn) leansOn = new Set();
        for (const root of entry.roots) leansOn.add(root);
      }
      if (leansOn) dependents.set(op.opId, leansOn);
    }
  }
  return { dependents, roots, walkedFills };
}
