// Which fills lean on an op that is leaving a room's replay.
//
// A fill op (src/utils/fill.js) floods whatever its layer held when it was
// made: the outline it was poured into is part of what it means. When an op
// leaves the replay (a moderator hides or removes it, the history cap trims
// it), a later fill on the same layer whose box meets that op would flood a
// different shape on the next rebuild (inside its own box only, every
// consumer clips to it, but still a box of colour nobody drew). So such a
// fill goes with the op: it is hidden with it (and comes back with it), or
// removed with it. A fill that went counts in turn for the fills after it.
//
// Pure: works on plain op lists. `layerKeyOf(op)` names the layer an op paints
// on (frame and layer, routed as clients route it).

import { opBounds } from './botCanvas.js';

const strokeKey = (op) => `${op.userId}:${op.strokeId}`;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// The fill's box as { x0, y0, x1, y1 } grown by the one-pixel ring a flood
// reads at its edge; null for a fill without a readable box.
function fillZone(op) {
  const box = op.box;
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null;
  return { x0: box[0] - 1, y0: box[1] - 1, x1: box[0] + box[2] + 1, y1: box[1] + box[3] + 1 };
}

const meets = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
const EVERYWHERE = Object.freeze({ x0: -Infinity, y0: -Infinity, x1: Infinity, y1: Infinity });

/**
 * A quick look before fillDependents' full walk: could any fill in `history`
 * lean on one of `ops`? Each op is read on its own (a draw op without its
 * settings counts as painting everywhere), so a false is certain and a true
 * only means "walk it".
 */
export function mayHaveDependents(ops, history, layerKeyOf) {
  const zones = [];
  for (const op of ops) {
    if (!isObject(op)) continue;
    const layer = layerKeyOf(op);
    if (layer == null) continue;
    let zone;
    if (op.kind === 'fill') zone = fillZone(op) || EVERYWHERE;
    else if (op.kind === 'draw') zone = isObject(op.settings) ? opBounds(op, op.settings, null) : EVERYWHERE;
    else zone = opBounds(op);
    if (!zone) continue;
    // A draw op's join to its stroke's previous point is not in its own
    // points: grow by a generous margin rather than look it up.
    if (op.kind === 'draw' && zone !== EVERYWHERE) zone = { x0: zone.x0 - 400, y0: zone.y0 - 400, x1: zone.x1 + 400, y1: zone.y1 + 400 };
    zones.push({ layer, zone });
  }
  if (!zones.length) return false;
  for (const op of history) {
    if (!isObject(op) || op.kind !== 'fill') continue;
    const mine = fillZone(op) || EVERYWHERE;
    const layer = layerKeyOf(op);
    if (zones.some((entry) => entry.layer === layer && meets(entry.zone, mine))) return true;
  }
  return false;
}

/**
 * The fills in `ops` (in op order) that lean on an op in `gone`: a fill after
 * a gone op on the same layer whose box meets where that op paints, and,
 * in turn, a fill after such a fill whose box meets it. Gone ops themselves
 * are never listed.
 *
 * `ops` may be several arrays (e.g. the ops a trim cut off, then the history
 * that stays), walked as one list. `gone(op)` answers whether an op is going.
 * Returns Map<fill opId, Set<opId of the gone op(s) it leans on>>.
 */
export function fillDependents(opLists, gone, layerKeyOf) {
  const dependents = new Map();
  const zones = new Map(); // layer key -> [{ zone, roots }]
  const open = new Map(); // a stroke's settings and last point, for its settings-less ops
  const lists = Array.isArray(opLists[0]) || opLists.length === 0 ? opLists : [opLists];
  for (const list of lists) {
    for (const op of list) {
      if (!isObject(op)) continue;
      const going = gone(op);
      let zone = null;
      if (op.kind === 'draw' && typeof op.strokeId === 'string') {
        const key = strokeKey(op);
        const known = open.get(key);
        const settings = isObject(op.settings) ? op.settings : known ? known.settings : null;
        if (going) {
          const bounds = opBounds(op, settings, known ? known.last : null);
          if (bounds) zone = bounds;
        }
        const points = Array.isArray(op.points) ? op.points : [];
        const lastPoint = points.length ? points[points.length - 1] : null;
        if (op.end) open.delete(key);
        else open.set(key, { settings, last: lastPoint && Number.isFinite(lastPoint.x) && Number.isFinite(lastPoint.y) ? lastPoint : known ? known.last : null });
      } else if (going) {
        zone = op.kind === 'fill' ? fillZone(op) || EVERYWHERE : opBounds(op);
      }
      const layer = layerKeyOf(op);
      if (layer == null) continue;
      if (going) {
        if (zone) {
          if (!zones.has(layer)) zones.set(layer, []);
          zones.get(layer).push({ zone, roots: new Set([op.opId]) });
        }
        continue;
      }
      if (op.kind !== 'fill') continue;
      const mine = fillZone(op);
      const here = zones.get(layer);
      if (!here || !here.length) continue;
      let roots = null;
      for (const entry of here) {
        if (mine && !meets(mine, entry.zone)) continue;
        if (!roots) roots = new Set();
        for (const root of entry.roots) roots.add(root);
      }
      if (!roots) continue;
      dependents.set(op.opId, roots);
      here.push({ zone: mine || EVERYWHERE, roots });
    }
  }
  return dependents;
}
