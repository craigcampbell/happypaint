// Pen path editing model: points, handles, hit testing and where the Done /
// Cancel chip goes. Pure: no DOM, no React, no app state. Every call that
// depends on the view takes `toScreen(x, y)`, which maps a page-space point to
// canvas CSS px. The view is a similarity transform (zoom, pan, rotation), so a
// Bezier in page space is the same Bezier on screen.
//
// A path is { nodes, closed }. Nodes are the explicit form of penPath.js nodes:
// { x, y, ix, iy, ox, oy, kind } with kind "smooth" (the two handles stay in
// one line) or "corner" (they move on their own; zero handles = a sharp point).
// In copy a node is a "point" and a corner is "sharp".

import { inHandleOf } from "./penPath.js";

export const PEN_MAX_ANCHORS = 300; // points one path can hold
export const PEN_MAX_SAMPLES = 12000; // brush points one ink may replay
export const PEN_DOUBLE_MS = 400; // double-click / double-tap time limit
export const PEN_GHOST_PX = 28; // where a sharp point's pull-out knob sits, on screen
export const PEN_MIN_HANDLE_PX = 6; // shorter handles are hidden and cannot be grabbed
export const PEN_PULL_PX = 5; // a new point dragged this little stays sharp
export const PEN_PAST_MAX = 100; // path edit history depth

const CHIP_MARGIN = 8; // the chip keeps this far inside the canvas box
const CHIP_STICKY_PX = 96; // a kept chip may sit at most this far from the path
const FOCUS_CLEAR_PX = 30; // room kept around the chosen (or newest) point
const LOOK_AHEAD_MIN_PX = 30;
// Where the next press is likely to land: around the focus point, at least
// this far (screen px) and at least NEXT_PRESS_STEPS x the last step. A
// person adding points rarely goes further than that between two presses,
// whichever way the drawing turns.
const NEXT_PRESS_PX = Object.freeze({ mouse: 150, pen: 110, touch: 110 });
const NEXT_PRESS_STEPS = 1.4;
// ... but never wider than this: a long step is aimed, and a ring over the
// whole canvas would only push the chip to the far side, which is where a
// zigzag goes next.
const NEXT_PRESS_MAX_PX = 260;
const CHIP_STAY_BONUS = 0.15; // a kept spot wins a near-tie in the fallbacks
// A kept spot stays while it is at least this share of the next-press ring's
// radius from its centre (a new spot must clear the whole ring), so the chip
// does not hop on every point.
const CHIP_KEEP_RING = 0.8;
// The phone dock (placeChip's `dock`) is refused only while a point's or a
// handle's centre lies within this far of it (a point the person put in the
// bottom row itself, or panned there): a press on that point must reach it.
const DOCK_CLEAR_PX = 8;
const TRAY_KEEP_GAP = 4;
// The phone dock's floor: the chip ends at least this far above the quick
// bar's top. (Centred on the reactions button, 12 px above the bar, the 56
// to 58 px chip already ends 5 or 6 px above it; this only binds where the
// box runs under the bar with no row in its bottom half: /draw in landscape.)
const DOCK_BAR_GAP = 4;

// Screen-px reach per pointer type (point, handle, line), the slop a press
// must travel before it becomes a drag, and the double-click distance. A
// finger gets a 44 px target for points.
export const PEN_REACH = Object.freeze({
  mouse: Object.freeze({ point: 8, handle: 7, line: 6, slop: 3, double: 6 }),
  pen: Object.freeze({ point: 11, handle: 10, line: 8, slop: 4, double: 10 }),
  touch: Object.freeze({ point: 22, handle: 20, line: 14, slop: 8, double: 24 }),
});

export const reachFor = (pointerType) => PEN_REACH[pointerType] || PEN_REACH.mouse;

const hyp = (x, y) => Math.hypot(x, y);
const isZero = (x, y) => x === 0 && y === 0;

// Any penPath node -> the explicit editor form. A node without its own
// incoming handle gets the mirror of its outgoing one, so it samples the same.
export function normalizeNode(node) {
  const inn = inHandleOf(node);
  const ox = node.ox || 0;
  const oy = node.oy || 0;
  const ix = inn.x || 0;
  const iy = inn.y || 0;
  let kind = node.kind;
  if (kind !== "smooth" && kind !== "corner") {
    kind = isZero(ox, oy) && isZero(ix, iy) ? "corner" : "smooth";
  }
  return { x: node.x, y: node.y, ix, iy, ox, oy, kind };
}

export function clonePath(path) {
  return { nodes: path.nodes.map((n) => ({ ...n })), closed: path.closed };
}

// One entry of the path's own edit history.
export function snapshot(pen) {
  return { nodes: pen.nodes.map((n) => ({ ...n })), closed: pen.closed, selected: pen.selected ?? null };
}

export const canClose = (path) => !path.closed && path.nodes.length > 2;

export function closePath(path) {
  if (canClose(path)) path.closed = true;
}

export function segmentCount(path) {
  const n = path.nodes.length;
  if (n < 2) return 0;
  return path.closed && n > 2 ? n : n - 1;
}

// Neighbour indexes, honouring a closed path's wrap-around (-1: none).
export function prevIndex(path, i) {
  if (i > 0) return i - 1;
  return path.closed && path.nodes.length > 2 ? path.nodes.length - 1 : -1;
}

export function nextIndex(path, i) {
  if (i < path.nodes.length - 1) return i + 1;
  return path.closed && path.nodes.length > 2 ? 0 : -1;
}

// A new sharp point at the end. Returns its index.
export function addAnchor(path, point) {
  path.nodes.push({ x: point.x, y: point.y, ix: 0, iy: 0, ox: 0, oy: 0, kind: "corner" });
  return path.nodes.length - 1;
}

// A new point being dragged out (or an Alt-drag from an existing point):
// mirrored handles, unless the link is broken (Alt) and only "out" moves.
export function pullHandles(node, offset, { breakLink = false } = {}) {
  node.ox = offset.x;
  node.oy = offset.y;
  if (breakLink) {
    node.kind = "corner";
    return;
  }
  node.ix = -offset.x;
  node.iy = -offset.y;
  node.kind = isZero(offset.x, offset.y) ? "corner" : "smooth";
}

export function moveAnchor(node, point) {
  node.x = point.x;
  node.y = point.y;
}

// Drag one handle to `offset` (relative to its point). A smooth point keeps the
// other handle in line at its own length; breaking the link makes it sharp and
// leaves the other handle where it was.
export function dragHandle(node, which, offset, { breakLink = false } = {}) {
  const [hx, hy, kx, ky] = which === "in" ? ["ix", "iy", "ox", "oy"] : ["ox", "oy", "ix", "iy"];
  node[hx] = offset.x;
  node[hy] = offset.y;
  if (breakLink) {
    node.kind = "corner";
    return;
  }
  if (node.kind !== "smooth") return;
  const len = hyp(offset.x, offset.y);
  if (len === 0) return;
  const other = hyp(node[kx], node[ky]);
  if (other === 0) {
    node[kx] = -offset.x;
    node[ky] = -offset.y;
  } else {
    node[kx] = (-offset.x / len) * other;
    node[ky] = (-offset.y / len) * other;
  }
}

// Gentle handles from the neighbours: a third of each neighbour's distance,
// along the line from the previous point to the next. Used when a sharp point
// turns smooth. Returns false when there is no direction to follow.
export function autoSmooth(path, i) {
  const node = path.nodes[i];
  if (!node) return false;
  const p = prevIndex(path, i);
  const q = nextIndex(path, i);
  const prev = p >= 0 ? path.nodes[p] : null;
  const next = q >= 0 ? path.nodes[q] : null;
  if (!prev && !next) return false;
  let tx;
  let ty;
  if (prev && next) {
    tx = next.x - prev.x;
    ty = next.y - prev.y;
  } else if (next) {
    tx = next.x - node.x;
    ty = next.y - node.y;
  } else {
    tx = node.x - prev.x;
    ty = node.y - prev.y;
  }
  const tl = hyp(tx, ty);
  if (tl === 0) return false;
  tx /= tl;
  ty /= tl;
  const dIn = prev ? hyp(node.x - prev.x, node.y - prev.y) / 3 : 0;
  const dOut = next ? hyp(next.x - node.x, next.y - node.y) / 3 : 0;
  const li = dIn || dOut;
  const lo = dOut || dIn;
  node.ix = -tx * li;
  node.iy = -ty * li;
  node.ox = tx * lo;
  node.oy = ty * lo;
  node.kind = "smooth";
  return true;
}

// Sharp <-> smooth. Smooth to sharp drops both handles (a visible corner at
// once); sharp to smooth lines up the handles it has, or grows gentle ones.
export function toggleKind(path, i) {
  const node = path.nodes[i];
  if (!node) return;
  if (node.kind === "smooth") {
    node.ix = 0;
    node.iy = 0;
    node.ox = 0;
    node.oy = 0;
    node.kind = "corner";
    return;
  }
  const lo = hyp(node.ox, node.oy);
  const li = hyp(node.ix, node.iy);
  if (lo === 0 && li === 0) {
    if (!autoSmooth(path, i)) node.kind = "smooth";
    return;
  }
  // Direction: the average of "out" and the reversed "in".
  let dx = (lo ? node.ox / lo : 0) - (li ? node.ix / li : 0);
  let dy = (lo ? node.oy / lo : 0) - (li ? node.iy / li : 0);
  let dl = hyp(dx, dy);
  if (dl === 0) {
    // The two handles point the same way: follow "out" (or the reversed "in").
    dx = node.ox || -node.ix;
    dy = node.oy || -node.iy;
    dl = hyp(dx, dy);
  }
  dx /= dl;
  dy /= dl;
  const a = lo || li;
  const b = li || lo;
  node.ox = dx * a;
  node.oy = dy * a;
  node.ix = -dx * b;
  node.iy = -dy * b;
  node.kind = "smooth";
}

const lerp = (p, q, t) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });

// Split segment `seg` at `t` without changing the drawn curve (de Casteljau).
// Returns the new point's index.
export function insertAnchor(path, seg, t) {
  const n = path.nodes.length;
  const ia = seg;
  const ib = (seg + 1) % n;
  const a = path.nodes[ia];
  const b = path.nodes[ib];
  const at = ia + 1; // the closing segment (ib = 0) inserts at the end
  if (isZero(a.ox, a.oy) && isZero(b.ix, b.iy)) {
    // A straight segment: a sharp point exactly where t lands on it (a cubic
    // with no handles eases along the line, so t is not a plain lerp).
    const e = t * t * (3 - 2 * t);
    path.nodes.splice(at, 0, {
      x: a.x + (b.x - a.x) * e,
      y: a.y + (b.y - a.y) * e,
      ix: 0,
      iy: 0,
      ox: 0,
      oy: 0,
      kind: "corner",
    });
    return at;
  }
  const P0 = { x: a.x, y: a.y };
  const P1 = { x: a.x + a.ox, y: a.y + a.oy };
  const P2 = { x: b.x + b.ix, y: b.y + b.iy };
  const P3 = { x: b.x, y: b.y };
  const Q0 = lerp(P0, P1, t);
  const Q1 = lerp(P1, P2, t);
  const Q2 = lerp(P2, P3, t);
  const R0 = lerp(Q0, Q1, t);
  const R1 = lerp(Q1, Q2, t);
  const S = lerp(R0, R1, t);
  a.ox = Q0.x - a.x;
  a.oy = Q0.y - a.y;
  b.ix = Q2.x - b.x;
  b.iy = Q2.y - b.y;
  path.nodes.splice(at, 0, {
    x: S.x,
    y: S.y,
    ix: R0.x - S.x,
    iy: R0.y - S.y,
    ox: R1.x - S.x,
    oy: R1.y - S.y,
    kind: "smooth",
  });
  return at;
}

// Remove a point. A closed path left with fewer than three points reopens.
export function deleteAnchor(path, i) {
  if (i < 0 || i >= path.nodes.length) return;
  path.nodes.splice(i, 1);
  if (path.closed && path.nodes.length < 3) path.closed = false;
}

export function handlePoint(node, which) {
  return which === "in"
    ? { x: node.x + node.ix, y: node.y + node.iy }
    : { x: node.x + node.ox, y: node.y + node.oy };
}

// Which handles are drawn and can be grabbed, in screen px. With a point
// chosen: its two handles and the facing handle of each neighbour (every
// handle that shapes the two segments touching it). With nothing chosen on an
// open path: the newest point's handles. Handles shorter than
// PEN_MIN_HANDLE_PX are hidden. A chosen point whose handle on a side is
// hidden shows a hollow pull-out knob (`ghost`) PEN_GHOST_PX along that side's
// segment, if the segment is at least 1.5 x that long, so a finger can bend
// one side without a modifier key.
export function visibleHandles(path, selected, toScreen) {
  const out = [];
  const nodes = path.nodes;
  const push = (index, which, solidOnly = false) => {
    const node = nodes[index];
    if (!node) return;
    const a = toScreen(node.x, node.y);
    const hp = handlePoint(node, which);
    const h = toScreen(hp.x, hp.y);
    const len = hyp(h.x - a.x, h.y - a.y);
    if (len >= PEN_MIN_HANDLE_PX) {
      out.push({ index, which, ghost: false, at: h, from: a });
      return;
    }
    if (solidOnly) return;
    const nbIndex = which === "in" ? prevIndex(path, index) : nextIndex(path, index);
    if (nbIndex < 0) return;
    const nb = nodes[nbIndex];
    const b = toScreen(nb.x, nb.y);
    const dl = hyp(b.x - a.x, b.y - a.y);
    if (dl < PEN_GHOST_PX * 1.5) return; // too short a segment to fit a knob
    out.push({
      index,
      which,
      ghost: true,
      at: { x: a.x + ((b.x - a.x) / dl) * PEN_GHOST_PX, y: a.y + ((b.y - a.y) / dl) * PEN_GHOST_PX },
      from: a,
    });
  };
  if (selected != null && nodes[selected]) {
    push(selected, "in");
    push(selected, "out");
    const p = prevIndex(path, selected);
    const q = nextIndex(path, selected);
    if (p >= 0 && p !== selected) push(p, "out", true);
    if (q >= 0 && q !== selected) push(q, "in", true);
  } else if (!path.closed && nodes.length) {
    const last = nodes.length - 1;
    if (last > 0) push(last, "in", true);
    push(last, "out", true);
  }
  return out;
}

function screenSeg(path, seg, toScreen) {
  const n = path.nodes.length;
  const a = path.nodes[seg];
  const b = path.nodes[(seg + 1) % n];
  return [
    toScreen(a.x, a.y),
    toScreen(a.x + a.ox, a.y + a.oy),
    toScreen(b.x + b.ix, b.y + b.iy),
    toScreen(b.x, b.y),
  ];
}

function bez(P, t) {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * P[0].x + w1 * P[1].x + w2 * P[2].x + w3 * P[3].x,
    y: w0 * P[0].y + w1 * P[1].y + w2 * P[2].y + w3 * P[3].y,
  };
}

// Nearest point on one screen-space cubic P (four points): a coarse scan,
// then a golden-section search around the best sample.
export function nearestOnCubic(P, screenPoint, coarse = 32) {
  const sp = screenPoint;
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i <= coarse; i += 1) {
    const t = i / coarse;
    const q = bez(P, t);
    const d = hyp(q.x - sp.x, q.y - sp.y);
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let lo = Math.max(0, bestT - 1 / coarse);
  let hi = Math.min(1, bestT + 1 / coarse);
  const g = (Math.sqrt(5) - 1) / 2;
  const f = (t) => {
    const q = bez(P, t);
    return hyp(q.x - sp.x, q.y - sp.y);
  };
  for (let k = 0; k < 14; k += 1) {
    const m1 = hi - g * (hi - lo);
    const m2 = lo + g * (hi - lo);
    if (f(m1) < f(m2)) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  const d = f(t);
  return d < bestD ? { t, dist: d } : { t: bestT, dist: bestD };
}

function boxDist(P, sp) {
  let l = Infinity;
  let r = -Infinity;
  let t = Infinity;
  let b = -Infinity;
  for (const p of P) {
    if (p.x < l) l = p.x;
    if (p.x > r) r = p.x;
    if (p.y < t) t = p.y;
    if (p.y > b) b = p.y;
  }
  const dx = Math.max(l - sp.x, 0, sp.x - r);
  const dy = Math.max(t - sp.y, 0, sp.y - b);
  return hyp(dx, dy);
}

// What is under a screen point. Points and visible handles compete by screen
// distance (a tie goes to the point); the line counts only when neither is in
// reach, and never in the first or last 2% of a segment (those presses mean
// the point). The first point of a closable path is flagged `close`.
//   -> { type: "point", index, close }
//    | { type: "handle", index, which: "in" | "out", ghost }
//    | { type: "line", seg, t }
//    | { type: "none" }
export function hitTest(path, screenPoint, toScreen, { pointerType = "mouse", selected = null } = {}) {
  const sp = screenPoint;
  const reach = reachFor(pointerType);
  const nodes = path.nodes;
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const a = toScreen(nodes[i].x, nodes[i].y);
    const d = hyp(a.x - sp.x, a.y - sp.y);
    if (d <= reach.point && d < bestScore) {
      bestScore = d;
      best = { type: "point", index: i, close: i === 0 && canClose(path) };
    }
  }
  for (const h of visibleHandles(path, selected, toScreen)) {
    const d = hyp(h.at.x - sp.x, h.at.y - sp.y);
    if (d <= reach.handle && d < bestScore) {
      bestScore = d;
      best = { type: "handle", index: h.index, which: h.which, ghost: h.ghost };
    }
  }
  if (best) return best;
  const count = segmentCount(path);
  let line = null;
  for (let s = 0; s < count; s += 1) {
    const P = screenSeg(path, s, toScreen);
    if (boxDist(P, sp) > reach.line) continue; // the hull holds the curve
    const hit = nearestOnCubic(P, sp);
    if (hit.dist <= reach.line && (!line || hit.dist < line.dist)) {
      line = { seg: s, t: hit.t, dist: hit.dist };
    }
  }
  if (line && line.t > 0.02 && line.t < 0.98) return { type: "line", seg: line.seg, t: line.t };
  return { type: "none" };
}

// Screen box of every point and control point: the curve never leaves their
// hull, so a chip placed outside this box never covers the line.
export function screenBounds(path, toScreen) {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const n of path.nodes) {
    for (const p of [toScreen(n.x, n.y), toScreen(n.x + n.ix, n.y + n.iy), toScreen(n.x + n.ox, n.y + n.oy)]) {
      if (p.x < l) l = p.x;
      if (p.x > r) r = p.x;
      if (p.y < t) t = p.y;
      if (p.y > b) b = p.y;
    }
  }
  return { l, t, r, b };
}

// Circles { x, y, r } in screen px the chip must keep clear of: every point
// and every visible handle (that pointer's reach), the focus point (the chosen
// point, else the newest) with FOCUS_CLEAR_PX around it, and, on an open path
// with nothing chosen, the look-ahead: where the next point is likely to go
// (the newest point plus the last step), radius max(30, 0.75 x the step).
// The focus and the look-ahead are `strong`. Last, the next-press ring
// (`ring: true`): the focus point again, radius max(NEXT_PRESS_PX for that
// pointer, NEXT_PRESS_STEPS x the last step, at most NEXT_PRESS_MAX_PX),
// where the next press most likely lands whichever way the drawing turns,
// and on an open path with nothing chosen a second one (`back: true`) around
// the point before the newest, radius the last step (same floor and cap),
// where a zigzag or hatching comes back to. placeChip keeps clear of the
// rings when it can and otherwise gets as far out of them as it can.
export function keepClearZones(path, toScreen, { pointerType = "mouse", selected = null } = {}) {
  const reach = reachFor(pointerType);
  const nodes = path.nodes;
  const zones = [];
  const screen = nodes.map((n) => toScreen(n.x, n.y));
  for (const p of screen) zones.push({ x: p.x, y: p.y, r: reach.point });
  for (const h of visibleHandles(path, selected, toScreen)) zones.push({ x: h.at.x, y: h.at.y, r: reach.handle });
  const chosen = selected != null && nodes[selected] ? selected : null;
  const focus = chosen != null ? chosen : nodes.length - 1;
  if (focus < 0) return zones;
  zones.push({ x: screen[focus].x, y: screen[focus].y, r: Math.max(FOCUS_CLEAR_PX, reach.point), strong: true });
  let step = 0;
  if (nodes.length >= 2) {
    const a = screen[nodes.length - 2];
    const b = screen[nodes.length - 1];
    step = hyp(b.x - a.x, b.y - a.y);
    if (chosen == null && !path.closed) {
      zones.push({ x: b.x + (b.x - a.x), y: b.y + (b.y - a.y), r: Math.max(LOOK_AHEAD_MIN_PX, step * 0.75), strong: true, ahead: true });
    }
  }
  const floor = NEXT_PRESS_PX[pointerType] || NEXT_PRESS_PX.mouse;
  const ringR = (r) => Math.min(NEXT_PRESS_MAX_PX, Math.max(floor, r));
  zones.push({ x: screen[focus].x, y: screen[focus].y, r: ringR(step * NEXT_PRESS_STEPS), ring: true });
  // The way back: a zigzag or hatching returns towards the point before the
  // newest, so on an open path with nothing chosen that gets a ring too.
  if (chosen == null && !path.closed && nodes.length >= 2) {
    const a = screen[nodes.length - 2];
    zones.push({ x: a.x, y: a.y, r: ringR(step), ring: true, back: true });
  }
  return zones;
}

// The chip's one fixed place on the phone layout tier (fix round 3, the
// orchestrator's decision after three rounds of chip collisions on phones):
// the bottom chrome row, right above the quick bar, out of the drawing band,
// whatever the path and whatever the tips. `row` holds the rects (canvas box
// CSS px) of the row's own chrome, the reactions button and, on a portrait
// phone, the zoom pill (the studio hides both while the chip is docked; they
// come back when the path ends). Items in the top half of the box (the zoom
// pill sits top right on a landscape phone) do not count. The chip is
// right-aligned at the box's 8 px margin, so Done sits in the same spot in
// every chip state, and centred on the row's height (the chip is 56 to 58 px
// tall, the zoom pill 54 and the reactions button 44, so it reaches 2 to 7 px
// above them); with no row in the bottom half it sits 8 px above the bottom
// of the box.
// The quick bar (`bar`, when its centre is in the box's bottom half) is the
// row's floor: the chip never comes within DOCK_BAR_GAP (4 px) of its top
// (pen focus fix round 2, PFV1-1). On /draw in landscape the "Just you" panel shortens the
// box, which still runs under the bar, so the reactions button falls in the
// box's top half and the dock went to 8 px above the box's bottom: under the
// bar (z-index 27 under 70), hiding Cancel, ✕, Sharp, Smooth and the bin. In
// a box too short for that gap (about 53 px above the bar at 568 to 640 by
// 320) the chip sits at the box's top edge instead (y 0, not the 8 px
// margin), so its buttons stay clear of the bar and only its bottom padding
// may tuck under the bar's top edge.
// `split` (optional, with a point chosen) is the chip's split form: `main`,
// the size of the chip with only ✕ (or ↩) and Done, and `tray`, the size of
// the point tray (Sharp, Smooth, the bin). Pen focus fix round 1 (FV2-1, the
// orchestrator's decision): while points in the row leave the chosen-point
// chip no room there (placeChip), nothing that inks or throws the path away
// may go over the quick bar (`bar`, its rect): only the tray does, at the
// bar's left end, centred on its height, and never over the bar buttons in
// `keep` (Chat and Undo, TRAY_KEEP_GAP px clear); `hi` is the furthest right
// it may slide. The main part keeps the row, right-aligned. No split when
// the tray does not fit there.
//   -> { x, y, split?: { x, y, w, h, tray: { x, y, hi, w, h, l, t, r, b } } }
export function phoneDock({ box, chip, row = [], bar = null, split = null, keep = [] }) {
  const M = CHIP_MARGIN;
  const lower = row.filter((o) => (o.t + o.b) / 2 > box.h / 2);
  const floor = bar && (bar.t + bar.b) / 2 > box.h / 2 ? Math.floor(bar.t) : null;
  const rowY = (h) => {
    let y = box.h - M - h;
    if (lower.length) {
      const top = Math.min(...lower.map((o) => o.t));
      const bottom = Math.max(...lower.map((o) => o.b));
      y = Math.min(y, Math.round((top + bottom - h) / 2));
    }
    if (floor == null) return Math.max(M, y);
    const cap = floor - DOCK_BAR_GAP - h;
    return Math.max(Math.min(M, Math.max(0, cap)), Math.min(y, cap));
  };
  const out = { x: Math.max(M, box.w - M - chip.w), y: rowY(chip.h) };
  const tray = split && bar && (bar.t + bar.b) / 2 > box.h / 2 ? traySpot(box, split.tray, bar, keep) : null;
  if (tray) out.split = { x: Math.max(M, box.w - M - split.main.w), y: rowY(split.main.h), w: split.main.w, h: split.main.h, tray };
  return out;
}

function traySpot(box, tray, bar, keep) {
  const M = CHIP_MARGIN;
  const lo = Math.max(M, Math.ceil(bar.l));
  let hi = Math.min(box.w - M - tray.w, Math.floor(bar.r - tray.w));
  for (const k of keep) if (k.r > lo) hi = Math.min(hi, Math.floor(k.l - TRAY_KEEP_GAP - tray.w));
  if (hi < lo) return null;
  const y = Math.max(M, Math.min(box.h - tray.h, Math.round((bar.t + bar.b - tray.h) / 2)));
  return { x: lo, y, hi, w: tray.w, h: tray.h, l: bar.l, t: bar.t, r: bar.r, b: bar.b };
}

// Where the Done / Cancel chip goes, in the canvas box's CSS px.
//   bounds     screenBounds of the path { l, t, r, b }
//   chip       its size { w, h }; box: the canvas box { w, h }
//   safeTop    the lowest y the chip may start at (default 8)
//   gap        space between the path and the chip, above or below it
//   below      extra space under the path, to clear the finger (36 on the
//              touch tiers, 0 on desktop)
//   keep       keepClearZones circles; obstacles: rects { l, t, r, b } of the
//              studio chrome (quick bar, zoom pill, hint, ...)
//   previous   the last placement, to keep it still while it is allowed
//   dock       the phone tier's fixed place { x, y, split? } (phoneDock):
//              the chip goes there, in every state, whatever the path, the
//              tips or the next-press guesses (the row is chrome, out of the
//              band), unless a point's or a handle's centre lies under it or
//              within DOCK_CLEAR_PX of it (a point the person put in the row
//              itself, or panned there). Then it slides along the row to the
//              rightmost x that leaves every point clear (where: "row"). If
//              the row has no such x and the dock has a split (a point
//              chosen), the chip splits: the point tray goes over the quick
//              bar's left end, sliding right past points just above the bar
//              (a point under the bar itself does not count: the bar takes
//              that press anyway) but never past `tray.hi`, and the main part
//              (✕ and Done) slides along the row the same way, or, with no
//              room there either, takes the spots below at its own size:
//              { where, tray: { x, y } }. Nothing else ever goes over the
//              quick bar. Otherwise the whole chip takes the spots below, a
//              spot that leaves every point clear first. The row's chrome is
//              not an obstacle to it: the studio hides the zoom pill and the
//              reactions button there.
// A spot is out when it leaves the box (8 px margin) or overlaps an obstacle.
// Spots, in order: the previous one (unless it was docked or at the side,
// only while within 96 px of the path); centred above the path; centred
// below; docked at the bottom, stacked above every obstacle it would overlap;
// docked at the top. Each of the last four is also tried at the side of the
// box away from the focus point (right after its centred form), when a
// next-press ring says where that is. The first spot clear of every circle
// wins (the previous spot may sit up to a fifth of the way into the
// next-press ring, so the chip does not hop on every point). Otherwise, of the spots
// clear of every circle but the next-press ring, the one furthest out of the
// ring (relative to its size); then the same among spots clear of the
// focus point and the look-ahead (the `strong` circles); then the spot that
// touches its worst circle least. A kept spot wins near-ties, so the chip
// does not hop. Only if every spot leaves the box or covers chrome: the
// bottom dock.
//   -> { x, y, where: "row" | "kept" | "above" | "below" | "dock" | "top", base, side?, tray? }
// `base` is the fresh placement a kept chip came from and `side` marks a spot
// at the side of the box, so a kept dock or side spot stays one on the next
// call.
export function placeChip({
  bounds,
  chip,
  box,
  safeTop = CHIP_MARGIN,
  gap = 14,
  below = 0,
  keep = [],
  obstacles = [],
  previous = null,
  dock = null,
}) {
  const M = CHIP_MARGIN;
  const C = DOCK_CLEAR_PX;
  // Points and handles are the circles with no flag (the focus circle is
  // centred on a point too); the rings and the look-ahead are guesses about
  // the band, and the row and the bar are not in the band.
  const points = keep.filter((k) => !k.ring && !k.ahead && !k.strong);
  const leavesClear = (x, y, size, list = points) => !list.some((k) => k.x >= x - C && k.x <= x + size.w + C && k.y >= y - C && k.y <= y + size.h + C);
  const phone = Boolean(dock && Number.isFinite(dock.x) && Number.isFinite(dock.y));
  const args = { bounds, box, safeTop, gap, below, keep, obstacles, previous, pointClear: phone ? leavesClear : null };
  if (!phone) return besidePath({ ...args, chip });
  // The rightmost x in lo..hi at height y with every point clear: hi
  // itself, or just left of a point in the way (or lo).
  const slide = (y, lo, hi, size) => {
    if (leavesClear(hi, y, size)) return hi;
    let pick = null;
    for (const x of [lo, ...points.map((k) => Math.floor(k.x - C - size.w) - 1)]) {
      if (x >= lo && x <= hi && (pick == null || x > pick) && leavesClear(x, y, size)) pick = x;
    }
    return pick;
  };
  const inRow = slide(dock.y, Math.min(M, dock.x), dock.x, chip);
  if (inRow != null) return { x: inRow, y: dock.y, where: "row", base: "row" };
  const s = dock.split;
  if (s && s.tray) {
    // The point buttons go to the tray over the quick bar's left end, as far
    // left as the points around it allow and never over the bar buttons it
    // must leave uncovered (tray.hi). A point under the bar itself cannot be
    // pressed (the bar takes the press), so only points around it count.
    const t = s.tray;
    const around = points.filter((k) => !(k.x >= t.l && k.x <= t.r && k.y >= t.t && k.y <= t.b));
    let tx = null;
    for (const x of [t.x, ...around.map((k) => Math.ceil(k.x + C) + 1)]) {
      if (x >= t.x && x <= t.hi && (tx == null || x < tx) && leavesClear(x, t.y, t, around)) tx = x;
    }
    if (tx != null) {
      // ✕ and ✓ Done stay together: in the row, else beside the path.
      const size = { w: s.w, h: s.h };
      const mx = slide(s.y, Math.min(M, s.x), s.x, size);
      const tray = { x: tx, y: t.y };
      if (mx != null) return { x: mx, y: s.y, where: "row", base: "row", tray };
      return { ...besidePath({ ...args, chip: size }), tray };
    }
  }
  return besidePath({ ...args, chip });
}

// Rules 4 to 7 of spec 2.4 (beside the path), for the chip at its size.
// `pointClear(x, y, size)` (phone tier only): never a spot over a point (or
// 8 px around one) while one that leaves them all clear exists.
function besidePath({ bounds, chip, box, safeTop, gap, below, keep, obstacles, previous, pointClear }) {
  const M = CHIP_MARGIN;
  const clampX = (x) => Math.max(M, Math.min(box.w - chip.w - M, x));
  const overlaps = (x, y, o) => x < o.r && x + chip.w > o.l && y < o.b && y + chip.h > o.t;
  const out = (p) =>
    p.x < M || p.x + chip.w > box.w - M || p.y < safeTop || p.y + chip.h > box.h - M || obstacles.some((o) => overlaps(p.x, p.y, o));
  // How far the chip is out of circle k, in units of its radius (>= 1: clear).
  const clearance = (p, k) => {
    const nx = Math.max(p.x, Math.min(k.x, p.x + chip.w));
    const ny = Math.max(p.y, Math.min(k.y, p.y + chip.h));
    return hyp(k.x - nx, k.y - ny) / k.r;
  };
  const worst = (p, which) => {
    let s = Infinity;
    for (const k of keep) if (which(k)) s = Math.min(s, clearance(p, k));
    return s;
  };
  const nearPath = (p) => {
    const dx = Math.max(bounds.l - (p.x + chip.w), 0, p.x - bounds.r);
    const dy = Math.max(bounds.t - (p.y + chip.h), 0, p.y - bounds.b);
    return hyp(dx, dy) <= CHIP_STICKY_PX;
  };
  const spots = [];
  if (previous && Number.isFinite(previous.x) && Number.isFinite(previous.y)) {
    const base = previous.base || previous.where;
    // A refused phone dock is never kept: it was refused for covering a point.
    if (base !== "row" && (base === "dock" || base === "top" || previous.side || nearPath(previous))) {
      spots.push({ x: previous.x, y: previous.y, where: "kept", base, kept: true, side: previous.side });
    }
  }
  // The side of the box away from the focus point (the next-press ring).
  const ring = keep.find((k) => k.ring && !k.back);
  const awayX = ring ? (ring.x > box.w / 2 ? M : box.w - chip.w - M) : null;
  const add = (x, y, where) => {
    spots.push({ x, y, where, base: where });
    if (awayX != null && Math.abs(awayX - x) > 0.5) spots.push({ x: awayX, y, where, base: where, side: true });
  };
  const cx = clampX((bounds.l + bounds.r) / 2 - chip.w / 2);
  add(cx, bounds.t - gap - chip.h, "above");
  add(cx, bounds.b + gap + below, "below");
  const dx = clampX(box.w / 2 - chip.w / 2);
  // Bottom dock: start at the bottom and climb above whatever it overlaps
  // (the quick bar, then the zoom pill, then the hint ...).
  let dy = box.h - M - chip.h;
  for (let guard = 0; guard <= obstacles.length; guard += 1) {
    const hit = obstacles.filter((o) => overlaps(dx, dy, o));
    if (!hit.length) break;
    dy = Math.min(...hit.map((o) => o.t)) - M - chip.h;
  }
  const bottomDock = { x: dx, y: dy, where: "dock", base: "dock" };
  add(dx, dy, "dock");
  // Top dock: start at the top and drop below whatever it overlaps there.
  let ty = safeTop;
  for (let guard = 0; guard <= obstacles.length; guard += 1) {
    const hit = obstacles.filter((o) => overlaps(dx, ty, o));
    if (!hit.length) break;
    ty = Math.max(...hit.map((o) => o.b)) + M;
  }
  add(dx, ty, "top");
  let open = spots.filter((p) => !out(p));
  if (pointClear) {
    // The phone dock had no room: never a spot over a point (or 8 px around
    // one) while one that leaves them all clear exists.
    const clear = open.filter((p) => pointClear(p.x, p.y, chip));
    if (clear.length) open = clear;
  }
  const result = (p) => ({ x: p.x, y: p.y, where: p.kept ? "kept" : p.where, base: p.base, ...(p.side ? { side: true } : {}) });
  const all = () => true;
  for (const p of open) {
    const clear = p.kept ? worst(p, (k) => !k.ring) >= 1 && worst(p, (k) => k.ring) >= CHIP_KEEP_RING : worst(p, all) >= 1;
    if (clear) return result(p);
  }
  // Nothing keeps clear of every circle: the best spot of those that still
  // keep clear of the points (then of the strong circles only), by how far it
  // gets out of the next-press ring; last, the least bad spot overall.
  const best = (pool, score) => {
    let pick = null;
    let top = -Infinity;
    for (const p of pool) {
      const s = score(p) + (p.kept ? CHIP_STAY_BONUS : 0);
      if (s > top + 1e-9) {
        top = s;
        pick = p;
      }
    }
    return pick;
  };
  const ringScore = (p) => worst(p, (k) => k.ring);
  for (const strictness of [(k) => !k.ring, (k) => k.strong]) {
    const pick = best(open.filter((p) => worst(p, strictness) >= 1), ringScore);
    if (pick) return result(pick);
  }
  const pick = best(open, (p) => worst(p, all));
  return pick ? result(pick) : bottomDock;
}

// Is `now` the second press of a double-click / double-tap after `last`?
// Same pointer type, within PEN_DOUBLE_MS and that pointer's double distance.
// (Whether the first press may finish the path is the controller's call.)
export function isDoubleDown(last, now) {
  if (!last || !now || last.pointerType !== now.pointerType) return false;
  const reach = reachFor(now.pointerType);
  const dt = now.t - last.t;
  return dt >= 0 && dt <= PEN_DOUBLE_MS && hyp(now.x - last.x, now.y - last.y) <= reach.double;
}
