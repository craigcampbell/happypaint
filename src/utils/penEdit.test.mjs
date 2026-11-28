// Unit tests for the pen path editing model.
// Run: node --test src/utils/penEdit.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { samplePenPath } from "./penPath.js";
import {
  PEN_MAX_ANCHORS,
  PEN_MAX_SAMPLES,
  PEN_REACH,
  addAnchor,
  autoSmooth,
  canClose,
  closePath,
  deleteAnchor,
  dragHandle,
  hitTest,
  insertAnchor,
  isDoubleDown,
  keepClearZones,
  moveAnchor,
  nextIndex,
  normalizeNode,
  phoneDock,
  placeChip,
  prevIndex,
  pullHandles,
  reachFor,
  screenBounds,
  segmentCount,
  snapshot,
  toggleKind,
  visibleHandles,
} from "./penEdit.js";

// Deterministic PRNG so failures reproduce.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function legacyPath(r) {
  const n = 2 + Math.floor(r() * 12);
  const nodes = [];
  for (let i = 0; i < n; i += 1) {
    const corner = r() < 0.4;
    nodes.push({
      x: r() * 4000 - 200,
      y: r() * 2500 - 200,
      ox: corner ? 0 : (r() - 0.5) * 600,
      oy: corner ? 0 : (r() - 0.5) * 600,
    });
  }
  return nodes;
}

const ident = (x, y) => ({ x, y });
const sharp = (x, y) => normalizeNode({ x, y, ox: 0, oy: 0 });

function curve(path, s, t) {
  const n = path.nodes.length;
  const a = path.nodes[s];
  const b = path.nodes[(s + 1) % n];
  const P = [a, { x: a.x + a.ox, y: a.y + a.oy }, { x: b.x + b.ix, y: b.y + b.iy }, b];
  const u = 1 - t;
  return {
    x: u * u * u * P[0].x + 3 * u * u * t * P[1].x + 3 * u * t * t * P[2].x + t * t * t * P[3].x,
    y: u * u * u * P[0].y + 3 * u * u * t * P[1].y + 3 * u * t * t * P[2].y + t * t * t * P[3].y,
  };
}

test("constants match the spec", () => {
  assert.equal(PEN_MAX_ANCHORS, 300);
  assert.equal(PEN_MAX_SAMPLES, 12000);
  assert.deepEqual({ ...PEN_REACH.mouse }, { point: 8, handle: 7, line: 6, slop: 3, double: 6 });
  assert.deepEqual({ ...PEN_REACH.pen }, { point: 11, handle: 10, line: 8, slop: 4, double: 10 });
  assert.deepEqual({ ...PEN_REACH.touch }, { point: 22, handle: 20, line: 14, slop: 8, double: 24 });
  assert.equal(reachFor("unknown"), PEN_REACH.mouse);
});

test("normalizeNode makes the mirror explicit and guesses the kind", () => {
  assert.deepEqual(normalizeNode({ x: 1, y: 2, ox: 3, oy: -4 }), { x: 1, y: 2, ix: -3, iy: 4, ox: 3, oy: -4, kind: "smooth" });
  assert.deepEqual(normalizeNode({ x: 1, y: 2, ox: 0, oy: 0 }), { x: 1, y: 2, ix: 0, iy: 0, ox: 0, oy: 0, kind: "corner" });
  const broken = normalizeNode({ x: 0, y: 0, ox: 0, oy: 0, ix: 5, iy: 0, kind: "corner" });
  assert.equal(broken.ix, 5);
  assert.equal(broken.kind, "corner");
});

test("explicit nodes sample exactly like the legacy mirror", () => {
  const r = rng(11);
  for (let k = 0; k < 100; k += 1) {
    const nodes = legacyPath(r);
    assert.equal(JSON.stringify(samplePenPath(nodes.map(normalizeNode))), JSON.stringify(samplePenPath(nodes)));
  }
});

test("snapshot copies nodes, closed and the chosen point", () => {
  const pen = { nodes: [sharp(0, 0), sharp(10, 0)], closed: false, selected: 1 };
  const snap = snapshot(pen);
  pen.nodes[0].x = 99;
  assert.equal(snap.nodes[0].x, 0);
  assert.equal(snap.selected, 1);
  assert.equal(snapshot({ nodes: [], closed: false }).selected, null);
});

test("neighbours, segments and closing", () => {
  const path = { nodes: [sharp(0, 0), sharp(10, 0), sharp(10, 10)], closed: false };
  assert.equal(segmentCount(path), 2);
  assert.equal(prevIndex(path, 0), -1);
  assert.equal(nextIndex(path, 2), -1);
  assert.ok(canClose(path));
  closePath(path);
  assert.equal(path.closed, true);
  assert.equal(segmentCount(path), 3);
  assert.equal(prevIndex(path, 0), 2);
  assert.equal(nextIndex(path, 2), 0);
  assert.ok(!canClose(path));
  const two = { nodes: [sharp(0, 0), sharp(10, 0)], closed: false };
  closePath(two);
  assert.equal(two.closed, false, "two points cannot close");
});

test("inserting a point keeps the curve (max deviation < 1e-9 px)", () => {
  const r = rng(99);
  let worst = 0;
  let splits = 0;
  while (splits < 300) {
    const path = { nodes: legacyPath(r).map(normalizeNode), closed: r() < 0.3 };
    const segs = segmentCount(path);
    const s = Math.floor(r() * segs);
    const t = 0.05 + r() * 0.9;
    const a0 = path.nodes[s];
    const b0 = path.nodes[(s + 1) % path.nodes.length];
    if (a0.ox === 0 && a0.oy === 0 && b0.ix === 0 && b0.iy === 0) continue; // straight: own test
    const before = Array.from({ length: 101 }, (_, i) => curve(path, s, i / 100));
    const idx = insertAnchor(path, s, t);
    for (let i = 0; i <= 100; i += 1) {
      const u = i / 100;
      // Map u in the old segment to the two new halves.
      const p = u <= t ? curve(path, idx - 1, u / t) : curve(path, idx % path.nodes.length, (u - t) / (1 - t));
      worst = Math.max(worst, Math.hypot(p.x - before[i].x, p.y - before[i].y));
    }
    splits += 1;
  }
  assert.ok(worst < 1e-9, `worst ${worst}`);
});

test("inserting on a straight segment adds a sharp point with no handles", () => {
  const path = { nodes: [sharp(0, 0), sharp(100, 0)], closed: false };
  const i = insertAnchor(path, 0, 0.5);
  assert.equal(i, 1);
  assert.deepEqual(path.nodes[1], { x: 50, y: 0, ix: 0, iy: 0, ox: 0, oy: 0, kind: "corner" });
  // An off-centre t lands where the hit test found it on the (eased) cubic.
  const p2 = { nodes: [sharp(0, 0), sharp(100, 0)], closed: false };
  insertAnchor(p2, 0, 0.25);
  assert.equal(p2.nodes[1].x, 15.625);
  assert.equal(p2.nodes[1].y, 0);
});

test("inserting on the closing segment appends the point at the end", () => {
  const path = { nodes: [sharp(0, 0), sharp(100, 0), sharp(100, 100)], closed: true };
  const i = insertAnchor(path, 2, 0.5);
  assert.equal(i, 3);
  assert.deepEqual([path.nodes[3].x, path.nodes[3].y], [50, 50]);
});

test("smooth handles stay in line at their own length; Alt breaks them", () => {
  const node = normalizeNode({ x: 0, y: 0, ox: 40, oy: 0 });
  assert.equal(node.kind, "smooth");
  dragHandle(node, "out", { x: 0, y: 30 });
  assert.deepEqual([node.ox, node.oy], [0, 30]);
  assert.ok(Math.abs(node.ix) < 1e-9 && Math.abs(node.iy + 40) < 1e-9, "other handle in line, kept its length 40");
  dragHandle(node, "in", { x: -10, y: -10 }, { breakLink: true });
  assert.equal(node.kind, "corner");
  assert.deepEqual([node.ix, node.iy], [-10, -10]);
  assert.deepEqual([node.ox, node.oy], [0, 30], "out handle untouched by a broken drag");
  // A sharp point's handle moves on its own.
  dragHandle(node, "out", { x: 50, y: 0 });
  assert.deepEqual([node.ix, node.iy], [-10, -10]);
});

test("pulling a new point mirrors; Alt pulls only the outgoing side", () => {
  const node = sharp(0, 0);
  pullHandles(node, { x: 20, y: 5 });
  assert.deepEqual([node.ix, node.iy, node.ox, node.oy, node.kind], [-20, -5, 20, 5, "smooth"]);
  const alt = sharp(0, 0);
  pullHandles(alt, { x: 20, y: 5 }, { breakLink: true });
  assert.deepEqual([alt.ix, alt.iy, alt.ox, alt.oy, alt.kind], [0, 0, 20, 5, "corner"]);
  moveAnchor(alt, { x: 7, y: 8 });
  assert.deepEqual([alt.x, alt.y, alt.ox], [7, 8, 20], "moving a point keeps its handles");
});

test("toggle: smooth to sharp drops handles; sharp to smooth grows gentle ones", () => {
  const path = { nodes: [sharp(0, 0), sharp(100, 100), sharp(200, 0)], closed: false };
  toggleKind(path, 1);
  const n = path.nodes[1];
  assert.equal(n.kind, "smooth");
  const third = Math.hypot(100, 100) / 3;
  assert.ok(Math.abs(n.oy) < 1e-9 && Math.abs(n.iy) < 1e-9, "horizontal tangent");
  assert.ok(Math.abs(n.ox - third) < 1e-9 && Math.abs(n.ix + third) < 1e-9, "a third of the neighbour distance");
  toggleKind(path, 1);
  assert.deepEqual([n.ix, n.iy, n.ox, n.oy, n.kind], [0, 0, 0, 0, "corner"]);
});

test("toggle: a broken corner turns smooth by lining up the handles it has", () => {
  const path = { nodes: [sharp(0, 0), { x: 100, y: 0, ix: 0, iy: -30, ox: 40, oy: 0, kind: "corner" }, sharp(200, 0)], closed: false };
  toggleKind(path, 1);
  const n = path.nodes[1];
  assert.equal(n.kind, "smooth");
  // Lengths kept, directions now opposite.
  assert.ok(Math.abs(Math.hypot(n.ox, n.oy) - 40) < 1e-9);
  assert.ok(Math.abs(Math.hypot(n.ix, n.iy) - 30) < 1e-9);
  assert.ok(Math.abs(n.ox / 40 + n.ix / 30) < 1e-9 && Math.abs(n.oy / 40 + n.iy / 30) < 1e-9);
});

test("auto-smooth at an open end follows its only segment", () => {
  const path = { nodes: [sharp(0, 0), sharp(90, 0)], closed: false };
  assert.ok(autoSmooth(path, 0));
  assert.equal(path.nodes[0].ox, 30);
  assert.equal(path.nodes[0].oy, 0);
  const lone = { nodes: [sharp(0, 0)], closed: false };
  assert.equal(autoSmooth(lone, 0), false);
});

test("deleting below three points reopens a closed path", () => {
  const path = { nodes: [0, 1, 2].map((i) => sharp(i * 10, i % 2)), closed: true };
  deleteAnchor(path, 1);
  assert.equal(path.closed, false);
  assert.equal(path.nodes.length, 2);
  deleteAnchor(path, 5); // out of range: nothing
  assert.equal(path.nodes.length, 2);
});

test("hit test: points, the close target, handles, pull-out knobs, the line, empty", () => {
  const path = { nodes: [], closed: false };
  addAnchor(path, { x: 100, y: 100 });
  addAnchor(path, { x: 300, y: 100 });
  addAnchor(path, { x: 300, y: 300 });
  assert.deepEqual(hitTest(path, { x: 104, y: 103 }, ident), { type: "point", index: 0, close: true });
  assert.deepEqual(hitTest(path, { x: 304, y: 296 }, ident), { type: "point", index: 2, close: false });
  const line = hitTest(path, { x: 200, y: 104 }, ident);
  assert.equal(line.type, "line");
  assert.equal(line.seg, 0);
  assert.ok(line.t > 0.4 && line.t < 0.6);
  assert.equal(hitTest(path, { x: 200, y: 140 }, ident).type, "none", "40 px off the line");
  assert.equal(hitTest(path, { x: 200, y: 112 }, ident).type, "none", "12 px off is out of mouse reach");
  assert.equal(hitTest(path, { x: 200, y: 112 }, ident, { pointerType: "touch" }).type, "line", "touch reach catches 12 px off");
  // The first and last 2% of a segment never insert (those presses mean the
  // point). Long handles stretch the ends of a curve far enough to test it.
  const bulge = { nodes: [normalizeNode({ x: 0, y: 0, ix: 0, iy: 0, ox: 0, oy: 500, kind: "corner" }), normalizeNode({ x: 100, y: 0, ix: 0, iy: 500, ox: 0, oy: 0, kind: "corner" })], closed: false };
  assert.equal(hitTest(bulge, { x: 0.03, y: 14.85 }, ident).type, "none", "t = 0.01");
  assert.equal(hitTest(bulge, { x: 50, y: 375 }, ident).type, "line", "t = 0.5");
  // A chosen sharp point offers pull-out knobs 28 px along each segment.
  const ghost = hitTest(path, { x: 300, y: 128 }, ident, { selected: 1 });
  assert.deepEqual(ghost, { type: "handle", index: 1, which: "out", ghost: true });
  assert.deepEqual(hitTest(path, { x: 272, y: 100 }, ident, { selected: 1 }), { type: "handle", index: 1, which: "in", ghost: true });
  // Not offered when nothing is chosen.
  assert.equal(hitTest(path, { x: 300, y: 128 }, ident).type, "line");
  // A real handle beats the line under it.
  pullHandles(path.nodes[1], { x: 0, y: 60 });
  const vis = visibleHandles(path, 1, ident);
  assert.equal(vis.filter((h) => !h.ghost).length, 2);
  assert.deepEqual(hitTest(path, { x: 300, y: 160 }, ident, { selected: 1 }), { type: "handle", index: 1, which: "out", ghost: false });
  // A tie between a point and a handle goes to the point.
  const tie = { nodes: [sharp(0, 0), { x: 10, y: 0, ix: 0, iy: 0, ox: -7, oy: 0, kind: "corner" }], closed: false };
  assert.deepEqual(hitTest(tie, { x: 6.5, y: 0 }, ident, { selected: 1 }), { type: "point", index: 1, close: false });
  assert.equal(hitTest(tie, { x: 5, y: 0 }, ident, { selected: 1 }).type, "handle", "nearer the handle");
});

test("visible handles: newest point while drawing, the chosen point and its neighbours' facing handles", () => {
  const path = { nodes: [normalizeNode({ x: 0, y: 0, ox: 20, oy: 0 }), normalizeNode({ x: 100, y: 0, ox: 20, oy: 20 }), normalizeNode({ x: 200, y: 0, ox: 0, oy: 30 })], closed: false };
  const drawing = visibleHandles(path, null, ident).map((h) => `${h.index}${h.which}`);
  assert.deepEqual(drawing, ["2in", "2out"]);
  const chosen = visibleHandles(path, 1, ident).map((h) => `${h.index}${h.which}`).sort();
  assert.deepEqual(chosen, ["0out", "1in", "1out", "2in"]);
  // A handle shorter than 6 screen px is hidden.
  const tiny = { nodes: [normalizeNode({ x: 0, y: 0, ox: 2, oy: 0 })], closed: false };
  assert.deepEqual(visibleHandles(tiny, null, ident), []);
  // Zoomed in 4x it shows.
  assert.equal(visibleHandles(tiny, null, (x, y) => ({ x: x * 4, y: y * 4 })).length, 1);
  // A closed path with nothing chosen shows no handles.
  path.closed = true;
  assert.deepEqual(visibleHandles(path, null, ident), []);
});

test("screen bounds hold points and control points", () => {
  const path = { nodes: [normalizeNode({ x: 0, y: 0, ox: 0, oy: -50 }), sharp(100, 20)], closed: false };
  assert.deepEqual(screenBounds(path, ident), { l: 0, t: -50, r: 100, b: 50 });
});

test("keep-clear zones: every point, the focus point, the look-ahead", () => {
  const path = { nodes: [], closed: false };
  addAnchor(path, { x: 100, y: 100 });
  addAnchor(path, { x: 160, y: 180 }); // step of 100 px
  const zones = keepClearZones(path, ident, { pointerType: "touch" });
  assert.ok(zones.some((z) => z.x === 100 && z.y === 100 && z.r === 22), "each point at touch reach");
  assert.ok(zones.some((z) => z.x === 160 && z.y === 180 && z.r === 30 && z.strong), "focus = newest, 30 px");
  const look = zones.find((z) => z.x === 220 && z.y === 260);
  assert.ok(look, "look-ahead at newest + last step");
  assert.equal(look.r, 75, "max(30, 0.75 x 100)");
  // A short step keeps the 30 px floor.
  const short = { nodes: [sharp(0, 0), sharp(10, 0)], closed: false };
  assert.equal(keepClearZones(short, ident).find((z) => z.x === 20 && z.y === 0).r, 30);
  // No look-ahead with a point chosen, or on a closed path.
  const chosen = keepClearZones(path, ident, { selected: 0 });
  assert.ok(!chosen.some((z) => z.x === 220 && z.y === 260));
  assert.ok(chosen.some((z) => z.x === 100 && z.y === 100 && z.r === 30 && z.strong), "focus = the chosen point");
  addAnchor(path, { x: 100, y: 300 });
  closePath(path);
  const closed = keepClearZones(path, ident);
  assert.ok(!closed.some((z) => z.x === 40 && z.y === 420), "no look-ahead on a closed path");
  // Visible handles are kept clear too.
  const smooth = { nodes: [sharp(0, 0), normalizeNode({ x: 100, y: 0, ox: 40, oy: 0 })], closed: false };
  assert.ok(keepClearZones(smooth, ident).some((z) => z.x === 140 && z.y === 0 && z.r === 7));
  assert.deepEqual(keepClearZones({ nodes: [], closed: false }, ident), []);
});

test("keep-clear zones: the next-press ring around the focus point", () => {
  const ring = (zones) => zones.filter((z) => z.ring);
  // One point: no step yet, so the floor (110 px for a finger or a pen, 150
  // for a mouse).
  const one = { nodes: [sharp(100, 100)], closed: false };
  assert.deepEqual(ring(keepClearZones(one, ident, { pointerType: "touch" })), [{ x: 100, y: 100, r: 110, ring: true }]);
  assert.equal(ring(keepClearZones(one, ident, { pointerType: "pen" }))[0].r, 110);
  assert.equal(ring(keepClearZones(one, ident))[0].r, 150);
  // A long last step widens it to 1.4 x the step; the way back gets a ring
  // around the point before the newest (radius the step, same floor).
  const two = { nodes: [sharp(0, 0), sharp(0, 100)], closed: false };
  const r2 = ring(keepClearZones(two, ident, { pointerType: "touch" }));
  assert.deepEqual(r2.map((z) => [z.x, z.y, z.r, Boolean(z.back)]), [[0, 100, 140, false], [0, 0, 110, true]]);
  // Both are capped at 260 px: a long step is aimed.
  const far = { nodes: [sharp(0, 0), sharp(0, 800)], closed: false };
  assert.deepEqual(ring(keepClearZones(far, ident, { pointerType: "touch" })).map((z) => z.r), [260, 260]);
  // With a point chosen it sits on that point, and there is no way back;
  // on a closed path only the focus ring stays.
  assert.deepEqual(ring(keepClearZones(two, ident, { pointerType: "touch", selected: 0 })).map((z) => [z.x, z.y]), [[0, 0]]);
  const tri = { nodes: [sharp(0, 0), sharp(100, 0), sharp(50, 80)], closed: true };
  assert.equal(ring(keepClearZones(tri, ident, { pointerType: "touch" })).length, 1);
  // The rings are not `strong`: placeChip treats them on their own.
  assert.ok(r2.every((z) => !z.strong));
});

function overlapsRect(at, chip, o) {
  return at.x < o.r && at.x + chip.w > o.l && at.y < o.b && at.y + chip.h > o.t;
}

function touchesZone(at, chip, z) {
  const nx = Math.max(at.x, Math.min(z.x, at.x + chip.w));
  const ny = Math.max(at.y, Math.min(z.y, at.y + chip.h));
  return Math.hypot(z.x - nx, z.y - ny) < z.r;
}

test("chip placement: above, below, docked; always inside the box", () => {
  const box = { w: 375, h: 560 };
  const chip = { w: 300, h: 44 };
  const a = placeChip({ bounds: { l: 50, t: 200, r: 300, b: 300 }, chip, box });
  assert.equal(a.where, "above");
  assert.equal(a.y, 200 - 14 - 44);
  const b = placeChip({ bounds: { l: 50, t: 20, r: 300, b: 300 }, chip, box });
  assert.equal(b.where, "below");
  assert.equal(b.y, 314);
  const bt = placeChip({ bounds: { l: 50, t: 20, r: 300, b: 300 }, chip, box, below: 36 });
  assert.equal(bt.y, 350, "touch tiers leave 36 px more under the path");
  const c = placeChip({ bounds: { l: 0, t: 10, r: 375, b: 500 }, chip, box });
  assert.equal(c.where, "dock");
  for (const p of [a, b, bt, c]) {
    assert.ok(p.x >= 8 && p.x + chip.w <= box.w - 8, "inside 8 px left and right");
    assert.ok(p.y >= 8 && p.y + chip.h <= box.h - 8, "inside 8 px top and bottom");
  }
  // A quick bar in the bottom strip: the docked chip sits 8 px above it.
  const bar = { l: 0, r: 375, t: 496, b: 560 };
  const d = placeChip({ bounds: { l: 0, t: 10, r: 375, b: 500 }, chip, box, obstacles: [bar] });
  assert.equal(d.where, "dock");
  assert.equal(d.y + chip.h, bar.t - 8);
  // A zoom pill in the top-right corner pushes the chip below the path.
  const pill = { l: 250, r: 367, t: 8, b: 52 };
  const e = placeChip({ bounds: { l: 200, t: 70, r: 360, b: 200 }, chip, box, obstacles: [pill] });
  assert.equal(e.where, "below");
  assert.ok(!overlapsRect(e, chip, pill));
});

test("chip placement: the dock stacks above the quick bar, the zoom pill and the hint", () => {
  const box = { w: 375, h: 560 };
  const chip = { w: 300, h: 44 };
  const bar = { l: 0, r: 375, t: 496, b: 560 };
  const zoom = { l: 120, r: 255, t: 440, b: 488 };
  const hint = { l: 8, r: 367, t: 380, b: 432 };
  const at = placeChip({ bounds: { l: 0, t: 10, r: 375, b: 500 }, chip, box, obstacles: [hint, zoom, bar] });
  assert.equal(at.where, "dock");
  for (const o of [bar, zoom, hint]) assert.ok(!overlapsRect(at, chip, o));
  assert.equal(at.y + chip.h, hint.t - 8, "8 px above the highest obstacle in its way");
});

test("chip placement: a dock that would cover the focus point goes to the top", () => {
  const box = { w: 375, h: 560 };
  const chip = { w: 300, h: 44 };
  const bar = { l: 0, r: 375, t: 496, b: 560 };
  const topBar = { l: 0, r: 375, t: 0, b: 40 };
  const keep = [{ x: 187, y: 470, r: 30, strong: true }];
  const at = placeChip({ bounds: { l: 0, t: 10, r: 375, b: 500 }, chip, box, keep, obstacles: [bar, topBar] });
  assert.equal(at.where, "top");
  assert.equal(at.y, 48, "8 px below the obstacle at the top");
  assert.ok(!touchesZone(at, chip, keep[0]));
});

test("chip placement never touches a keep-clear zone when a clear spot exists", () => {
  const box = { w: 375, h: 603 };
  const chip = { w: 170, h: 52 };
  const bar = { l: 0, r: 375, t: 603 - 64, b: 603 };
  const inBox = (p) => p.x >= 8 && p.x + chip.w <= box.w - 8 && p.y >= 8 && p.y + chip.h <= box.h - 8;
  const r = rng(5);
  let clearCases = 0;
  for (let k = 0; k < 500; k += 1) {
    const path = { nodes: [], closed: false };
    const n = 2 + Math.floor(r() * 8);
    for (let i = 0; i < n; i += 1) addAnchor(path, { x: 20 + r() * 335, y: 20 + r() * 500 });
    const keep = keepClearZones(path, ident, { pointerType: "touch" });
    const bounds = screenBounds(path, ident);
    const at = placeChip({ bounds, chip, box, below: 36, keep, obstacles: [bar] });
    assert.ok(inBox(at) && !overlapsRect(at, chip, bar), `placement ${JSON.stringify(at)} leaves the box or covers the bar`);
    // The rule's own candidates, worked out independently.
    const cx = Math.max(8, Math.min(box.w - chip.w - 8, (bounds.l + bounds.r) / 2 - chip.w / 2));
    const dx = Math.max(8, Math.min(box.w - chip.w - 8, box.w / 2 - chip.w / 2));
    const candidates = [
      { x: cx, y: bounds.t - 14 - chip.h },
      { x: cx, y: bounds.b + 14 + 36 },
      { x: dx, y: bar.t - 8 - chip.h },
      { x: dx, y: 8 },
    ];
    const clear = (p, zones) => inBox(p) && !overlapsRect(p, chip, bar) && !zones.some((z) => touchesZone(p, chip, z));
    // Tier by tier: every circle; every circle but the next-press ring; the
    // strong circles (the focus point and the look-ahead).
    const tiers = [keep, keep.filter((z) => !z.ring), keep.filter((z) => z.strong)];
    const tier = tiers.findIndex((zones) => candidates.some((p) => clear(p, zones)));
    if (tier === 0) clearCases += 1;
    if (tier >= 0) {
      assert.ok(clear(at, tiers[tier]), `tier ${tier}: a clear spot existed but ${JSON.stringify(at)} touches a zone`);
    }
  }
  assert.ok(clearCases > 150, `${clearCases} cases had a spot clear of every circle`);
  // The same, deterministic: a point right where "above" would go.
  const path = { nodes: [sharp(100, 300), sharp(250, 300)], closed: false };
  const keep = [...keepClearZones(path, ident), { x: 187, y: 270, r: 12 }];
  const at = placeChip({ bounds: screenBounds(path, ident), chip, box, keep, obstacles: [bar] });
  assert.notEqual(at.where, "above");
  assert.ok(!keep.some((z) => touchesZone(at, chip, z)));
});

test("chip placement is sticky within 96 px of the path, and only while allowed", () => {
  const box = { w: 1440, h: 820 };
  const chip = { w: 161, h: 48 };
  const path = { nodes: [sharp(600, 400), sharp(700, 420)], closed: false };
  const first = placeChip({ bounds: screenBounds(path, ident), chip, box, keep: keepClearZones(path, ident) });
  assert.equal(first.where, "above");
  // Another point: still allowed and near, so the chip stays put.
  addAnchor(path, { x: 760, y: 480 });
  const second = placeChip({ bounds: screenBounds(path, ident), chip, box, keep: keepClearZones(path, ident), previous: first });
  assert.equal(second.where, "kept");
  assert.deepEqual([second.x, second.y], [first.x, first.y]);
  // A kept chip can be kept again.
  const third = placeChip({ bounds: screenBounds(path, ident), chip, box, keep: keepClearZones(path, ident), previous: second });
  assert.equal(third.where, "kept");
  // More than 96 px from the path: placed afresh.
  const far = placeChip({ bounds: screenBounds(path, ident), chip, box, keep: keepClearZones(path, ident), previous: { x: 100, y: 100, where: "above" } });
  assert.equal(far.where, "above");
  assert.notDeepEqual([far.x, far.y], [100, 100]);
  // A point lands under the old spot: placed afresh.
  const covered = { nodes: [...path.nodes.map((nd) => ({ ...nd }))], closed: false };
  addAnchor(covered, { x: first.x + 20, y: first.y + 20 });
  const moved = placeChip({ bounds: screenBounds(covered, ident), chip, box, keep: keepClearZones(covered, ident), previous: first });
  assert.notEqual(moved.where, "kept");
  // A docked chip stays docked while allowed, however far the path is.
  const docked = placeChip({ bounds: screenBounds(path, ident), chip, box, keep: keepClearZones(path, ident), previous: { x: 640, y: 760, where: "dock" } });
  assert.equal(docked.where, "kept");
  assert.equal(docked.base, "dock");
});

test("chip placement: a lone first point's chip stays out of the next-press ring", () => {
  // /draw at 375 x 667 on a phone: the pen canvas box, the zoom pill, the
  // undo button and the quick bar, as measured in the studio.
  const box = { w: 375, h: 434 };
  const chip = { w: 148, h: 56 };
  const obstacles = [{ l: 12, t: 306, r: 56, b: 350 }, { l: 203, t: 296, r: 367, b: 350 }, { l: 9, t: 364, r: 366, b: 424 }];
  for (const [x, y] of [[187, 60], [187, 40], [80, 120], [300, 200], [187, 250]]) {
    const path = { nodes: [sharp(x, y)], closed: false };
    const keep = keepClearZones(path, ident, { pointerType: "touch" });
    const at = placeChip({ bounds: screenBounds(path, ident), chip, box, below: 36, keep, obstacles });
    const ring = keep.find((z) => z.ring);
    assert.ok(!touchesZone(at, chip, ring), `point (${x}, ${y}): chip ${JSON.stringify(at)} is inside the 110 px ring`);
    for (const o of obstacles) assert.ok(!overlapsRect(at, chip, o));
  }
});

test("chip placement: a side spot away from the focus point, kept while allowed", () => {
  const box = { w: 375, h: 434 };
  const chip = { w: 148, h: 56 };
  const bar = { l: 0, t: 296, r: 375, b: 434 };
  // A point near the right edge in the middle: neither centred spot keeps
  // 110 px clear, the side spot away from it (left) does.
  const path = { nodes: [sharp(330, 150)], closed: false };
  const keep = keepClearZones(path, ident, { pointerType: "touch" });
  const at = placeChip({ bounds: screenBounds(path, ident), chip, box, below: 36, keep, obstacles: [bar] });
  assert.equal(at.x, 8, "the left side, away from the point");
  assert.ok(at.side);
  assert.ok(!keep.some((z) => touchesZone(at, chip, z)));
  // The next point moves the path away; the side spot is kept (like a dock)
  // while it is still allowed.
  addAnchor(path, { x: 330, y: 70 });
  const next = placeChip({
    bounds: screenBounds(path, ident),
    chip,
    box,
    below: 36,
    keep: keepClearZones(path, ident, { pointerType: "touch" }),
    obstacles: [bar],
    previous: at,
  });
  assert.equal(next.where, "kept");
  assert.deepEqual([next.x, next.y], [at.x, at.y]);
});

test("chip placement: with no spot clear of the ring, the one furthest from the focus point", () => {
  const box = { w: 375, h: 300 };
  const chip = { w: 148, h: 56 };
  const path = { nodes: [sharp(60, 150)], closed: false };
  const keep = keepClearZones(path, ident, { pointerType: "touch" });
  const at = placeChip({ bounds: screenBounds(path, ident), chip, box, below: 36, keep });
  const ring = keep.find((z) => z.ring);
  // Every spot is within 110 px of (60, 150) in a 300 px tall box; the side
  // spot on the right is the furthest.
  assert.equal(at.x, 375 - 148 - 8);
  const gap = Math.hypot(Math.max(at.x - ring.x, 0), Math.max(at.y - ring.y, 0, ring.y - (at.y + chip.h)));
  assert.ok(gap > 100, `${gap} px from the point`);
});

// The review probe's natural drawings (design-scratch/pen/review/
// chip-collide-final.mjs): 400 seeded tap-by-tap walks of 12 steps of 30 to
// 90 px on a 375 x 603 canvas with a 64 px bar at the bottom.
function probeWalks(box) {
  const r = rng(7);
  const out = [];
  for (let k = 0; k < 400; k += 1) {
    let p = { x: 40 + r() * (box.w - 80), y: 60 + r() * (box.h - 160) };
    const walk = [p];
    let a = r() * Math.PI * 2;
    for (let i = 0; i < 12; i += 1) {
      a += (r() - 0.5) * 1.6;
      const step = 30 + r() * 60;
      p = {
        x: Math.max(16, Math.min(box.w - 16, p.x + Math.cos(a) * step)),
        y: Math.max(16, Math.min(box.h - 80, p.y + Math.sin(a) * step)),
      };
      walk.push(p);
    }
    out.push(walk);
  }
  return out;
}

function replay(pointerType) {
  const box = { w: 375, h: 603 };
  const chip = { w: 170, h: 52 };
  const obstacles = [{ l: 0, r: 375, t: 603 - 64, b: 603 }];
  let hits = 0;
  let moves = 0;
  let taps = 0;
  for (const pts of probeWalks(box)) {
    let prev = null;
    for (let k = 1; k < pts.length - 1; k += 1) {
      const path = { nodes: [], closed: false };
      for (const p of pts.slice(0, k + 1)) addAnchor(path, p);
      const keep = keepClearZones(path, ident, { pointerType });
      const at = placeChip({ bounds: screenBounds(path, ident), chip, box, below: 36, keep, obstacles, previous: prev });
      const next = pts[k + 1];
      if (next.x >= at.x && next.x <= at.x + chip.w && next.y >= at.y && next.y <= at.y + chip.h) hits += 1;
      if (prev && (Math.abs(prev.x - at.x) > 4 || Math.abs(prev.y - at.y) > 4)) moves += 1;
      prev = at;
      taps += 1;
    }
  }
  return { hits, moves, taps };
}

test("replayed natural drawings rarely put the chip under the next tap", () => {
  // The probe kept 12 px around each point; the pen reach (11 px) is closest.
  const pen = replay("pen");
  assert.equal(pen.taps, 4400);
  assert.ok(pen.hits <= 4, `pen: ${pen.hits} of 4,400 next taps on the chip`);
  assert.ok(pen.moves <= 120, `pen: the chip moved ${pen.moves} times`);
  // A finger keeps 22 px clear around each point, which costs a few more moves.
  const touch = replay("touch");
  assert.ok(touch.hits <= 4, `touch: ${touch.hits} of 4,400 next taps on the chip`);
  assert.ok(touch.moves <= 130, `touch: the chip moved ${touch.moves} times`);
});

// Fix round 3 (D1, D12): the phone tier docks the chip in one fixed place in
// the bottom chrome row (phoneDock), in every chip state. Measured in Chrome
// on the merged build with no tips (penTips 2), canvas box CSS px: the box,
// the free band (the testers' bare-row method), the obstacles the studio
// measures (A11), the row's own chrome (the reactions button, the zoom pill)
// and the chip's size with nothing chosen and with a point chosen.
const PHONE_BOXES = {
  "draw 320x568": { box: { w: 320, h: 335 }, free: { x0: 0, x1: 320, y0: 0, y1: 196 }, obstacles: [{ l: 8, t: -225, r: 209, b: -181 }, { l: 12, t: 207, r: 56, b: 251 }, { l: 148, t: 197, r: 312, b: 251 }, { l: 8, t: 265, r: 312, b: 325 }], chip: [{ w: 134, h: 54 }, { w: 257, h: 56 }] },
  "room 320x568": { box: { w: 320, h: 568 }, free: { x0: 0, x1: 320, y0: 168, y1: 430 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 440, r: 56, b: 484 }, { l: 148, t: 430, r: 312, b: 484 }, { l: 8, t: 56, r: 312, b: 122 }, { l: 8, t: 498, r: 312, b: 558 }], chip: [{ w: 134, h: 54 }, { w: 257, h: 56 }] },
  "draw 360x640": { box: { w: 360, h: 407 }, free: { x0: 0, x1: 360, y0: 0, y1: 268 }, obstacles: [{ l: 8, t: -225, r: 209, b: -181 }, { l: 12, t: 279, r: 56, b: 323 }, { l: 188, t: 269, r: 352, b: 323 }, { l: 9, t: 337, r: 351, b: 397 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "room 360x640": { box: { w: 360, h: 640 }, free: { x0: 0, x1: 360, y0: 168, y1: 500 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 512, r: 56, b: 556 }, { l: 188, t: 502, r: 352, b: 556 }, { l: 8, t: 56, r: 352, b: 122 }, { l: 9, t: 570, r: 351, b: 630 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "draw 360x740": { box: { w: 360, h: 507 }, free: { x0: 0, x1: 360, y0: 0, y1: 368 }, obstacles: [{ l: 8, t: -225, r: 209, b: -181 }, { l: 12, t: 379, r: 56, b: 423 }, { l: 188, t: 369, r: 352, b: 423 }, { l: 9, t: 437, r: 351, b: 497 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "room 360x740": { box: { w: 360, h: 740 }, free: { x0: 0, x1: 360, y0: 168, y1: 600 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 612, r: 56, b: 656 }, { l: 188, t: 602, r: 352, b: 656 }, { l: 8, t: 56, r: 352, b: 122 }, { l: 9, t: 670, r: 351, b: 730 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "draw 375x667": { box: { w: 375, h: 434 }, free: { x0: 0, x1: 375, y0: 0, y1: 294 }, obstacles: [{ l: 8, t: -225, r: 209, b: -181 }, { l: 12, t: 306, r: 56, b: 350 }, { l: 203, t: 296, r: 367, b: 350 }, { l: 9, t: 364, r: 366, b: 424 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "room 375x667": { box: { w: 375, h: 667 }, free: { x0: 0, x1: 375, y0: 168, y1: 528 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 539, r: 56, b: 583 }, { l: 203, t: 529, r: 367, b: 583 }, { l: 8, t: 56, r: 367, b: 122 }, { l: 9, t: 597, r: 366, b: 657 }], chip: [{ w: 145, h: 56 }, { w: 266, h: 58 }] },
  "draw 390x844": { box: { w: 390, h: 628 }, free: { x0: 0, x1: 390, y0: 0, y1: 488 }, obstacles: [{ l: 8, t: -208, r: 209, b: -164 }, { l: 12, t: 500, r: 56, b: 544 }, { l: 218, t: 490, r: 382, b: 544 }, { l: 9, t: 558, r: 381, b: 618 }], chip: [{ w: 159, h: 56 }, { w: 278, h: 58 }] },
  "room 390x844": { box: { w: 390, h: 844 }, free: { x0: 0, x1: 390, y0: 168, y1: 704 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 716, r: 56, b: 760 }, { l: 218, t: 706, r: 382, b: 760 }, { l: 8, t: 56, r: 382, b: 112 }, { l: 9, t: 774, r: 381, b: 834 }], chip: [{ w: 159, h: 56 }, { w: 278, h: 58 }] },
  "draw 412x732": { box: { w: 412, h: 516 }, free: { x0: 0, x1: 412, y0: 0, y1: 376 }, obstacles: [{ l: 8, t: -208, r: 209, b: -164 }, { l: 12, t: 388, r: 56, b: 432 }, { l: 240, t: 378, r: 404, b: 432 }, { l: 16, t: 446, r: 397, b: 506 }], chip: [{ w: 159, h: 56 }, { w: 278, h: 58 }] },
  "room 412x732": { box: { w: 412, h: 732 }, free: { x0: 0, x1: 412, y0: 168, y1: 592 }, obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 604, r: 56, b: 648 }, { l: 240, t: 594, r: 404, b: 648 }, { l: 8, t: 56, r: 404, b: 112 }, { l: 16, t: 662, r: 397, b: 722 }], chip: [{ w: 159, h: 56 }, { w: 278, h: 58 }] },
};
// Pen focus fix round 1 (FV2-1): the chosen-point chip above is the narrow
// icon variant (Sharp and Smooth as 44 px icon buttons, no separator: was
// 285 / 307 / 333 px). Its split form (`main`: only ✕ and Done) and the
// point tray (Sharp, Smooth, the bin), and the quick bar buttons the tray
// must leave uncovered (`keep`: Chat, Undo), measured in Chrome on the work
// copy (scratchpad pw/pen-focus1/r5/geo.mjs), canvas-box px.
const SPLIT_320 = { main: { w: 117, h: 54 }, tray: { w: 147, h: 56 } };
const SPLIT_375 = { main: { w: 124, h: 56 }, tray: { w: 150, h: 58 } };
const SPLIT_412 = { main: { w: 132, h: 56 }, tray: { w: 152, h: 58 } };
const SPLIT_LAND = { main: { w: 132, h: 56 }, tray: { w: 200, h: 58 } };
const keepAt = (y, ...xs) => xs.map(([l, r]) => ({ l, t: y + 4, r, b: y + 56 }));
const SPLITS = {
  "draw 320x568": [SPLIT_320, keepAt(265, [230.6, 265], [274, 308.4])],
  "room 320x568": [SPLIT_320, keepAt(498, [230.6, 265], [274, 308.4])],
  "draw 360x640": [SPLIT_375, keepAt(337, [259.9, 299.1], [308.1, 347.3])],
  "room 360x640": [SPLIT_375, keepAt(570, [259.9, 299.1], [308.1, 347.3])],
  "draw 360x740": [SPLIT_375, keepAt(437, [259.9, 299.1], [308.1, 347.3])],
  "room 360x740": [SPLIT_375, keepAt(670, [259.9, 299.1], [308.1, 347.3])],
  "draw 375x667": [SPLIT_375, keepAt(364, [271, 312], [321, 362])],
  "room 375x667": [SPLIT_375, keepAt(597, [271, 312], [321, 362])],
  "draw 390x844": [SPLIT_412, keepAt(558, [282.1, 324.9], [333.9, 376.7])],
  "room 390x844": [SPLIT_412, keepAt(774, [282.1, 324.9], [333.9, 376.7])],
  "draw 412x732": [SPLIT_412, keepAt(446, [295.5, 339.5], [348.5, 392.5])],
  "room 412x732": [SPLIT_412, keepAt(662, [295.5, 339.5], [348.5, 392.5])],
  "room 667x375": [SPLIT_LAND, keepAt(304, [445, 499], [510, 564])],
  "draw 844x390": [SPLIT_LAND, keepAt(179, [533.5, 587.5], [598.5, 652.5])],
};
for (const g of Object.values(PHONE_BOXES)) {
  g.pointerType = "touch";
  g.below = 36;
  g.phone = true;
  // The row's own chrome: the reactions button and the zoom pill (obstacles
  // 1 and 2 as the studio lists them).
  g.row = [g.obstacles[1], g.obstacles[2]];
  // The quick bar: the lowest obstacle.
  g.bar = g.obstacles.reduce((a, o) => (o.b > a.b ? o : a));
}
for (const [label, g] of Object.entries(PHONE_BOXES)) [g.split, g.keep] = SPLITS[label];
// Focus round 2 (D1 residual): two landscape phones, measured in Chrome on
// the work copy (scratchpad pw/pen-focus2/geo2.mjs), canvas-box px. The zoom
// pill sits top right there, so the bottom row holds only the reactions
// button and the dock covers free canvas. (The tips are left out: they are
// not chrome the dock keeps clear of.)
const LANDSCAPE_BOXES = {
  "room 667x375": {
    box: { w: 667, h: 375 },
    free: { x0: 0, x1: 667, y0: 168, y1: 246 },
    obstacles: [{ l: 8, t: 8, r: 283, b: 52 }, { l: 12, t: 247, r: 56, b: 291 }, { l: 493, t: 10, r: 657, b: 64 }, { l: 8, t: 56, r: 659, b: 112 }, { l: 98, t: 303, r: 569, b: 365 }],
    chip: [{ w: 159, h: 56 }, { w: 333, h: 58 }],
  },
  "draw 844x390": {
    box: { w: 844, h: 250 },
    free: { x0: 0, x1: 844, y0: 64, y1: 176 },
    obstacles: [{ l: 8, t: -132, r: 209, b: -88 }, { l: 12, t: 122, r: 56, b: 166 }, { l: 670, t: 10, r: 834, b: 64 }, { l: 187, t: 178, r: 658, b: 240 }],
    chip: [{ w: 159, h: 56 }, { w: 333, h: 58 }],
  },
};
for (const [label, g] of Object.entries(LANDSCAPE_BOXES)) {
  g.pointerType = "touch";
  g.below = 36;
  g.phone = true;
  g.row = [g.obstacles[1], g.obstacles[2]];
  g.bar = g.obstacles.reduce((a, o) => (o.b > a.b ? o : a));
  [g.split, g.keep] = SPLITS[label];
}

// The fix-round tester's natural drawings (scratchpad chiphit.mjs), replayed
// from the FIRST point, as the studio places the chip, on the studio boxes
// measured at the six phone sizes on /draw and in a room (above), 1024 x 768
// (a tablet room with the tips showing) and 1440 x 900: a 6-point zigzag (item
// 30's old phone path), a W, a house, an 8-point circle, a staircase, a star,
// two back-and-forth drawings and 24 seeded walks of 45 to 95 px steps
// (desktop also 50 to 150 px). Taps land where the studio would put them:
// near a point they choose it (or close the shape), on the line they insert a
// point.
const STUDIO_BOXES = {
  ...PHONE_BOXES,
  "room 1024x768 (tablet, tips showing)": {
    pointerType: "touch",
    box: { w: 1024, h: 768 },
    free: { x0: 0, x1: 1024, y0: 112, y1: 640 },
    obstacles: [{ l: 8, t: 8, r: 333, b: 52 }, { l: 301, t: 648, r: 723, b: 688 }, { l: 12, t: 640, r: 56, b: 684 }, { l: 196, t: 696, r: 828, b: 758 }],
    below: 36,
    chip: [{ w: 162, h: 56 }, { w: 330, h: 58 }],
  },
  "draw 1440x900": {
    pointerType: "mouse",
    box: { w: 1112, h: 754 },
    free: { x0: 0, x1: 1112, y0: 52, y1: 690 },
    obstacles: [{ l: 12, t: 698, r: 56, b: 742 }, { l: 320, t: 692, r: 792, b: 740 }, { l: 1008, t: 12, r: 1100, b: 52 }],
    below: 18,
  },
};
const CHIP_SIZES = { touch: [{ w: 148, h: 56 }, { w: 310, h: 58 }], mouse: [{ w: 162, h: 48 }, { w: 320, h: 50 }] };

function testerDrawings(free, seed, step0, stepRange, box) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const M = 22;
  const [fx0, fx1, fy0, fy1] = [free.x0 + M, free.x1 - M, free.y0 + M, free.y1 - M];
  const [fw, fh] = [fx1 - fx0, fy1 - fy0];
  const clampP = (p) => ({ x: Math.round(Math.max(fx0, Math.min(fx1, p.x))), y: Math.round(Math.max(fy0, Math.min(fy1, p.y))) });
  const at = (list) => list.map(([a, b]) => clampP({ x: fx0 + fw * a, y: fy0 + fh * b }));
  const m = Math.min(fw, fh);
  const out = [
    { name: "zigzag6", pts: [0, 1, 2, 3, 4, 5].map((i) => ({ x: Math.round((free.x0 + free.x1) / 2 - 137.5 + i * 55), y: Math.round(free.y0 + 62 + (i % 2 ? -40 : 40)) })) },
    { name: "W", pts: at([[0.1, 0.1], [0.3, 0.7], [0.5, 0.28], [0.7, 0.7], [0.9, 0.1]]) },
    { name: "house", pts: at([[0.3, 0.8], [0.3, 0.45], [0.5, 0.2], [0.7, 0.45], [0.7, 0.8]]) },
    { name: "circle8", pts: Array.from({ length: 8 }, (_, i) => clampP({ x: fx0 + fw / 2 + Math.cos((i / 8) * Math.PI * 2) * m * 0.38, y: fy0 + fh / 2 + Math.sin((i / 8) * Math.PI * 2) * m * 0.38 })) },
    { name: "staircase", pts: Array.from({ length: 7 }, (_, i) => clampP({ x: fx0 + fw * 0.15 + i * fw * 0.12, y: fy1 - 10 - i * fh * 0.12 })) },
    // Back and forth across the whole canvas (item 31's tablet zigzag), and
    // hatching across the middle half: each tap returns near the one before
    // last, far from the newest.
    { name: "zigwide", pts: [0.25, 0.32, 0.39, 0.46, 0.53, 0.6, 0.67, 0.74, 0.81].map((fy, i) => ({ x: Math.round(box.w * (i % 2 ? 0.9 : 0.1)), y: Math.round(box.h * fy) })) },
    { name: "hatch", pts: Array.from({ length: 10 }, (_, i) => ({ x: Math.round(free.x0 + (free.x1 - free.x0) * (i % 2 ? 0.75 : 0.25)), y: Math.round(free.y0 + (free.y1 - free.y0) * (0.15 + i * 0.07)) })) },
    { name: "star5", pts: [0, 2, 4, 1, 3].map((k) => clampP({ x: fx0 + fw / 2 + Math.cos(-Math.PI / 2 + (k / 5) * Math.PI * 2) * m * 0.42, y: fy0 + fh / 2 + Math.sin(-Math.PI / 2 + (k / 5) * Math.PI * 2) * m * 0.42 })) },
  ];
  for (let w = 0; w < 24; w += 1) {
    const pts = [clampP({ x: fx0 + rnd() * fw, y: fy0 + rnd() * fh })];
    let ang = rnd() * Math.PI * 2;
    for (let i = 1; i < 8; i += 1) {
      ang += (rnd() - 0.5) * 1.6;
      const step = step0 + rnd() * stepRange;
      let p = { x: pts[i - 1].x + Math.cos(ang) * step, y: pts[i - 1].y + Math.sin(ang) * step };
      if (p.x < fx0 || p.x > fx1 || p.y < fy0 || p.y > fy1) {
        ang += Math.PI;
        p = { x: pts[i - 1].x + Math.cos(ang) * step, y: pts[i - 1].y + Math.sin(ang) * step };
      }
      pts.push(clampP(p));
    }
    out.push({ name: `walk${w}`, pts });
  }
  return out;
}

// Other points whose centre lies under the chip (`centre`) or within 8 px
// of it (`near`: the 4 spots 8 px around the centre the round-3 tester's
// chosencover probe looks at): a press on them would reach the chip.
function coveredPoints(path, selected, rect) {
  let centre = 0;
  let near = 0;
  path.nodes.forEach((n, j) => {
    if (j === selected) return;
    const inside = (pad) => n.x >= rect.x - pad && n.x <= rect.x + rect.w + pad && n.y >= rect.y - pad && n.y <= rect.y + rect.h + pad;
    if (inside(0)) centre += 1;
    if (inside(8)) near += 1;
  });
  return { centre, near };
}

// As the studio places the chip: the phone tier passes its fixed dock in the
// bottom chrome row for the chip's current size, with the quick bar as its
// second place (App A11); `useDock: false` replays it without (the placement
// before fix round 3, as a control).
function chipAt(g, path, selected, chip, previous, { useDock = true, obstacles = g.obstacles } = {}) {
  // Pen focus fix round 1 (FV2-1): with a point chosen the studio also
  // passes the chip's split form (✕ and Done only) and the point tray, and
  // the quick bar buttons the tray must leave uncovered (Chat, Undo).
  const split = selected != null && g.split ? g.split : null;
  return placeChip({
    bounds: screenBounds(path, ident),
    chip,
    box: g.box,
    gap: 14,
    below: g.below,
    keep: keepClearZones(path, ident, { pointerType: g.pointerType, selected }),
    obstacles,
    previous,
    dock: g.phone && useDock ? phoneDock({ box: g.box, chip, row: g.row, bar: g.bar, split, keep: g.keep || [] }) : null,
  });
}

// The rects a placement puts on the screen: the chip (its split form when
// the point buttons went to the tray) and the tray. `pressable` drops the
// part of the tray over the quick bar for points under the bar itself (the
// bar takes those presses anyway).
function chipRects(g, at, chip) {
  if (!at.tray) return [{ x: at.x, y: at.y, w: chip.w, h: chip.h }];
  return [
    { x: at.x, y: at.y, w: g.split.main.w, h: g.split.main.h },
    { x: at.tray.x, y: at.tray.y, w: g.split.tray.w, h: g.split.tray.h, tray: true },
  ];
}
const inRect = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
const inBar = (g, p) => g.bar && p.x >= g.bar.l && p.x <= g.bar.r && p.y >= g.bar.t && p.y <= g.bar.b;
// Other points under the chip or the tray (centre, or within 8 px).
function coveredBy(g, path, selected, at, chip) {
  let centre = 0;
  let near = 0;
  for (const r of chipRects(g, at, chip)) {
    path.nodes.forEach((n, j) => {
      if (j === selected || (r.tray && inBar(g, n))) return;
      if (inRect(n, r)) centre += 1;
      if (inRect(n, r, 8)) near += 1;
    });
  }
  return { centre, near };
}

function replayStudio(g, drawings, opts = {}) {
  const [plain, chosenChip] = g.chip || CHIP_SIZES[g.pointerType];
  let taps = 0;
  const hits = [];
  const chosenHits = [];
  const wheres = {};
  const covered = [];
  for (const { name, pts } of drawings) {
    // On a phone, a drawing that taps below the band (item 31's wide tablet
    // zigzag runs to 81% of the box) taps the chrome rows: skipped there.
    if (g.phone && pts.some((p) => p.y < g.free.y0 || p.y > g.free.y1)) continue;
    const path = { nodes: [], closed: false };
    let selected = null;
    let prev = null;
    let rects = null;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (i > 0) {
        taps += 1;
        const rect = rects && rects.find((r) => inRect(p, r) && !(r.tray && inBar(g, p)));
        if (rect) {
          // Done is the chip's last button, inside its 5 px padding and
          // border (g.doneW wide: measured; 75 px covers the wider chips).
          const onDone = !rect.tray && p.x >= rect.x + rect.w - 5 - (g.doneW || 75) ? " on Done" : "";
          (selected != null ? chosenHits : hits).push(`${name} tap ${i + 1}${onDone}`);
          break; // that press would have gone to the chip
        }
      }
      const hit = hitTest(path, p, ident, { pointerType: g.pointerType, selected });
      if (hit.type === "point") {
        if (hit.close) {
          closePath(path);
          selected = null;
        } else selected = hit.index;
      } else if (hit.type === "line") selected = insertAnchor(path, hit.seg, hit.t);
      else if (path.closed || selected != null) selected = null;
      else addAnchor(path, p);
      const chip = selected != null ? chosenChip : plain;
      prev = chipAt(g, path, selected, chip, prev, opts);
      const wk = prev.tray ? `${prev.where}+tray` : prev.where;
      wheres[wk] = (wheres[wk] || 0) + 1;
      rects = chipRects(g, prev, chip);
      const c = coveredBy(g, path, selected, prev, chip);
      if (c.near) covered.push(`${name} tap ${i + 1}${selected != null ? " (a point chosen)" : ""}: ${c.centre} centres, ${c.near} within 8 px`);
    }
  }
  // `hits`: the plain chip (adding points); `chosenHits`: the chosen-point
  // chip, after a tap chose a point the drawing came back to; `covered`:
  // placements that left another point (or 8 px around it) under the chip.
  return { taps, hits, chosenHits, wheres, covered };
}

test("the tester's natural drawings rarely put the chip under the next tap, from the first point", (t) => {
  let taps = 0;
  const hits = [];
  for (const [label, g] of Object.entries(STUDIO_BOXES)) {
    const steps = g.pointerType === "mouse" ? [[45, 50], [50, 100]] : [[45, 50]];
    for (const seed of [12345, 999]) {
      for (const [step0, range] of steps) {
        const drawings = testerDrawings(g.free, seed, step0, range, g.box);
        const r = replayStudio(g, drawings);
        taps += r.taps;
        hits.push(...[...r.hits, ...r.chosenHits].map((h) => `${label} seed ${seed}: ${h}`));
        if (g.phone) {
          // Fix round 3: the phone dock is out of the band, so no next tap
          // there lands on it, and it covers no point.
          assert.deepEqual([...r.hits, ...r.chosenHits, ...r.covered], [], `${label} seed ${seed}`);
        }
        // Item 30's old phone zigzag: its 4th tap pressed Done before this fix;
        // item 31's wide tablet zigzag pressed Cancel on the first try at it.
        for (const shape of ["zigzag6", "zigwide", "hatch"]) {
          assert.ok(!r.hits.some((h) => h.startsWith(`${shape} `)), `${label}: the ${shape} put the chip under a tap`);
        }
      }
    }
  }
  t.diagnostic(`${hits.length} of ${taps} next taps on the chip: ${hits.join("; ")}`);
  // Before this fix, without the tablet box and the two back-and-forth
  // drawings: 82 of 1,537 (the 1-point chip parked 50 px under the point on
  // phones, 32 px on desktop, and drawings ended early). Measured after it,
  // with them: 3 of 2,574 (two are the star's 200 px jump on the smallest box).
  // Fix round 3 adds the twelve phone layouts (none there: asserted above).
  assert.ok(taps > 2500, `${taps} taps`);
  assert.ok(hits.length <= 5, `${hits.length} of ${taps} next taps landed on the chip`);
});

test("phone dock: one fixed place in the bottom chrome row, right-aligned, whatever the chip shows", () => {
  const g = PHONE_BOXES["draw 375x667"];
  const [plain, chosenChip] = g.chip;
  const [emoji, zoom] = g.row;
  // Right edge on the 8 px margin, centred on the row's height (the zoom
  // pill and the reactions button span 296..350 there).
  assert.deepEqual(phoneDock({ box: g.box, chip: plain, row: g.row }), { x: 375 - 8 - plain.w, y: Math.round(323 - plain.h / 2) });
  assert.deepEqual(phoneDock({ box: g.box, chip: chosenChip, row: g.row }), { x: 375 - 8 - chosenChip.w, y: Math.round(323 - chosenChip.h / 2) });
  // So Done (the chip's last button) is in the same spot in both states, and
  // the chip is out of the drawing band (it starts at most 2 px above the
  // zoom pill's top) and clear of the quick bar.
  const quickBar = g.obstacles[3];
  for (const chip of [plain, chosenChip]) {
    const d = phoneDock({ box: g.box, chip, row: g.row });
    assert.equal(d.x + chip.w, 367);
    assert.ok(Math.abs(d.y + chip.h / 2 - (zoom.t + Math.max(emoji.b, zoom.b)) / 2) <= 0.5, `dock ${d.y}`);
    assert.ok(d.y >= g.free.y1 - 2, `dock top ${d.y}`);
    assert.ok(d.y + chip.h <= quickBar.t - 8, `dock bottom ${d.y + chip.h}`);
  }
  // A landscape phone keeps the zoom pill top right: only the bottom half's
  // row counts (the reactions button, 247..291 there).
  const land = { w: 667, h: 375 };
  assert.deepEqual(phoneDock({ box: land, chip: plain, row: [{ l: 12, t: 247, r: 56, b: 291 }, { l: 493, t: 10, r: 657, b: 64 }] }), { x: 667 - 8 - plain.w, y: Math.round(269 - plain.h / 2) });
  // No row: 8 px above the bottom of the box.
  assert.deepEqual(phoneDock({ box: land, chip: plain, row: [] }), { x: 667 - 8 - plain.w, y: 375 - 8 - plain.h });
});

// Pen focus fix round 2 (PFV1-1): /draw on a landscape phone. The "Just you"
// panel shortens the canvas box, which still runs under the quick bar, so the
// reactions button falls in the box's top half and the dock went to 8 px
// above the box's bottom: under the quick bar (z-index 27 under 70), with
// Cancel, ✕, Sharp, Smooth and the bin hidden there. Measured in Chrome on
// e02eff3 (scratchpad pw/pen-focus2/r6/geo.mjs), canvas-box px: the box, the
// reactions button, the zoom pill (top right there) and the quick bar.
const SHORT_DRAW = {
  "draw 568x320": { box: { w: 568, h: 125 }, react: { l: 12, t: -3, r: 56, b: 41 }, zoom: { l: 394, t: 10, r: 558, b: 64 }, bar: { l: 49, t: 53, r: 520, b: 115 } },
  "draw 640x360": { box: { w: 640, h: 165 }, react: { l: 12, t: 37, r: 56, b: 81 }, zoom: { l: 466, t: 10, r: 630, b: 64 }, bar: { l: 85, t: 93, r: 556, b: 155 } },
  "draw 640x400": { box: { w: 640, h: 205 }, react: { l: 12, t: 77, r: 56, b: 121 }, zoom: { l: 466, t: 10, r: 630, b: 64 }, bar: { l: 85, t: 133, r: 556, b: 195 } },
  "draw 667x300": { box: { w: 667, h: 160 }, react: { l: 12, t: 32, r: 56, b: 76 }, zoom: { l: 493, t: 10, r: 657, b: 64 }, bar: { l: 98, t: 88, r: 569, b: 150 } },
  "draw 667x325": { box: { w: 667, h: 185 }, react: { l: 12, t: 57, r: 56, b: 101 }, zoom: { l: 493, t: 10, r: 657, b: 64 }, bar: { l: 98, t: 113, r: 569, b: 175 } },
  "draw 740x300": { box: { w: 740, h: 160 }, react: { l: 12, t: 32, r: 56, b: 76 }, zoom: { l: 566, t: 10, r: 730, b: 64 }, bar: { l: 135, t: 88, r: 606, b: 150 } },
  "draw 844x340": { box: { w: 844, h: 200 }, react: { l: 12, t: 72, r: 56, b: 116 }, zoom: { l: 670, t: 10, r: 834, b: 64 }, bar: { l: 187, t: 128, r: 658, b: 190 } },
};

test("phone dock: never under the quick bar, on /draw in landscape too, and the rooms' docks do not move (PFV1-1)", () => {
  const [plain, chosenChip] = LANDSCAPE_BOXES["room 667x375"].chip;
  // A chip's buttons are 44 px tall, centred on its height.
  const buttonsEnd = (y, h) => y + (h + 44) / 2;
  for (const [label, g] of Object.entries(SHORT_DRAW)) {
    const row = [g.react, g.zoom];
    // Chat and Undo, where the 471 px landscape quick bar has them.
    const keep = keepAt(g.bar.t, [g.bar.l + 347, g.bar.l + 401], [g.bar.l + 412, g.bar.l + 466]);
    const chosenDock = phoneDock({ box: g.box, chip: chosenChip, row, bar: g.bar, split: SPLIT_LAND, keep });
    const placed = [
      ["plain", plain, phoneDock({ box: g.box, chip: plain, row, bar: g.bar })],
      ["chosen", chosenChip, chosenDock],
      ["split ✕ + Done", SPLIT_LAND.main, chosenDock.split],
    ];
    for (const [what, chip, d] of placed) {
      assert.ok(d, `${label} ${what}: no dock`);
      // Right-aligned on the 8 px margin, so Done keeps one spot.
      assert.equal(d.x + chip.w, g.box.w - 8, `${label} ${what}`);
      // The chip ends 4 px or more above the bar (as it does in the rooms,
      // centred on the reactions button 12 px above the bar).
      const room = g.bar.t - 4 - chip.h;
      if (room >= 8) {
        assert.ok(d.y >= 8 && d.y + chip.h <= g.bar.t - 4, `${label} ${what}: ${d.y}..${d.y + chip.h}, bar top ${g.bar.t}`);
      } else if (room >= 0) {
        assert.equal(d.y + chip.h, g.bar.t - 4, `${label} ${what}`);
      } else {
        // Too short for the gap: the box's top edge, the buttons clear of the bar.
        assert.equal(d.y, 0, `${label} ${what}`);
        assert.ok(buttonsEnd(d.y, chip.h) <= g.bar.t, `${label} ${what}: buttons end ${buttonsEnd(d.y, chip.h)}, bar top ${g.bar.t}`);
      }
      // Never under the quick bar, the buttons in no case.
      assert.ok(buttonsEnd(d.y, chip.h) <= g.bar.t, `${label} ${what}`);
    }
    // As the studio places it: a path in the band above the bar takes the
    // dock (in the row the reactions button shares, right of the tips).
    const gg = { ...g, pointerType: "touch", below: 36, phone: true, row, obstacles: [g.react, g.zoom, g.bar], split: SPLIT_LAND, keep };
    const path = { nodes: [sharp(80, Math.max(4, g.bar.t - 40)), sharp(200, Math.max(4, g.bar.t - 30))], closed: false };
    const at = chipAt(gg, path, null, plain, null);
    assert.deepEqual([at.where, at.y], ["row", placed[0][2].y], `${label}: ${JSON.stringify(at)}`);
  }
  // Where the row is in the box's bottom half (every room, portrait /draw,
  // /draw at 844x390) it is already clear of the bar: the bar moves nothing,
  // and the chip ends 5 px or more above the bar.
  for (const [label, g] of Object.entries({ ...PHONE_BOXES, ...LANDSCAPE_BOXES })) {
    for (const chip of g.chip) {
      const d = phoneDock({ box: g.box, chip, row: g.row, bar: g.bar });
      assert.deepEqual(d, phoneDock({ box: g.box, chip, row: g.row }), label);
      assert.ok(d.y + chip.h <= g.bar.t - 5, `${label}: ${d.y + chip.h} vs bar top ${g.bar.t}`);
    }
  }
});

test("phone dock: the chip takes it for any path in the band, the tips and the next-press guesses aside", () => {
  for (const [label, g] of Object.entries(PHONE_BOXES)) {
    const [plain, chosenChip] = g.chip;
    // A path heading down to the bottom of the band (its look-ahead and
    // rings reach into the row), and one along the top.
    const low = { nodes: [sharp(120, g.free.y1 - 120), sharp(140, g.free.y1 - 60), sharp(160, g.free.y1 - 22)], closed: false };
    const high = { nodes: [sharp(60, g.free.y0 + 30), sharp(200, g.free.y0 + 40)], closed: false };
    // The tips pill, as a phone shows it: above the row (portrait phones:
    // bottom 148 px, 52 px tall); with and without it the chip is the same.
    const tips = { l: 8, t: g.box.h - 148 - 52, r: g.box.w - 8, b: g.box.h - 148 };
    for (const path of [low, high]) {
      for (const [selected, chip] of [[null, plain], [1, chosenChip]]) {
        const want = phoneDock({ box: g.box, chip, row: g.row });
        for (const obstacles of [g.obstacles, [...g.obstacles, tips]]) {
          const at = chipAt(g, path, selected, chip, null, { obstacles });
          assert.deepEqual([at.where, at.x, at.y], ["row", want.x, want.y], `${label}: ${JSON.stringify(at)}`);
        }
      }
    }
  }
});

test("phone dock: left only while a point lies under it, and never kept then", () => {
  const g = PHONE_BOXES["room 375x667"];
  const [plain, chosenChip] = g.chip;
  const dock = phoneDock({ box: g.box, chip: chosenChip, row: g.row, bar: g.bar, split: g.split, keep: g.keep });
  // A point the person put in the row itself, left of the plain chip: the
  // plain chip keeps the dock; the wider chosen-point chip would cover it
  // anywhere in the row, so it splits: ✕ and Done stay in the row, right-
  // aligned, and the point buttons go to the tray over the quick bar.
  const path = { nodes: [sharp(150, 300), sharp(100, dock.y + 20), sharp(250, 300)], closed: false };
  const plainAt = chipAt(g, path, null, plain, null);
  assert.equal(plainAt.where, "row");
  const at = chipAt(g, path, 2, chosenChip, plainAt);
  assert.deepEqual([at.where, at.x, at.y, at.tray], ["row", dock.split.x, dock.split.y, { x: dock.split.tray.x, y: dock.split.tray.y }]);
  assert.equal(coveredBy(g, path, 2, at, chosenChip).near, 0);
  // Within 8 px of its edge counts too; 9 px clear does not.
  const edge = (dy) => ({ nodes: [sharp(150, 300), sharp(200, dock.y - dy)], closed: false });
  assert.ok(chipAt(g, edge(8), 0, chosenChip, null).tray, "8 px: split");
  assert.deepEqual(chipAt(g, edge(9), 0, chosenChip, null), { x: dock.x, y: dock.y, where: "row", base: "row" });
  // A refused dock is not kept as the previous spot.
  assert.notEqual(chipAt(g, path, 2, chosenChip, { x: dock.x, y: dock.y, where: "row", base: "row" }).where, "kept");
  // Tablet and desktop pass no dock: beside the path, as before.
  const tablet = STUDIO_BOXES["room 1024x768 (tablet, tips showing)"];
  const tpath = { nodes: [sharp(300, 300), sharp(400, 320)], closed: false };
  assert.notEqual(chipAt(tablet, tpath, null, tablet.chip[0], null).where, "row");
});

// The round-3 tester's chosencover probe, replayed: random 3 to 6 point paths
// of 55 to 95 px steps (points 50 px apart or more) inside the free band with
// a 26 px margin, drawn tap by tap; then every point but a closable first one
// is chosen in turn (after letting go of the one before). After each choose:
// is another point's centre, or a spot 8 px around it, under the chip?
function chooseEveryPoint(g, seed, paths, opts = {}) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const [plain, chosenChip] = g.chip;
  const M = 26;
  const [fx0, fx1, fy0, fy1] = [g.free.x0 + M, g.free.x1 - M, g.free.y0 + M, g.free.y1 - M];
  let chooses = 0;
  const covered = [];
  const nextTaps = [];
  for (let w = 0; w < paths; w += 1) {
    const count = 3 + Math.floor(rnd() * 4);
    const pts = [{ x: Math.round(fx0 + rnd() * (fx1 - fx0)), y: Math.round(fy0 + rnd() * (fy1 - fy0)) }];
    let ang = rnd() * Math.PI * 2;
    for (let guard = 0; pts.length < count && guard < 400; guard += 1) {
      ang += (rnd() - 0.5) * 1.6;
      const step = 55 + rnd() * 40;
      const last = pts[pts.length - 1];
      const p = { x: Math.round(last.x + Math.cos(ang) * step), y: Math.round(last.y + Math.sin(ang) * step) };
      if (p.x < fx0 || p.x > fx1 || p.y < fy0 || p.y > fy1) {
        ang += Math.PI / 2;
        continue;
      }
      if (pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 50)) continue;
      pts.push(p);
    }
    const path = { nodes: [], closed: false };
    let prev = null;
    let rect = null;
    for (const p of pts) {
      if (rect && p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h) nextTaps.push(`path ${w}: a new point's tap`);
      addAnchor(path, p);
      prev = chipAt(g, path, null, plain, prev, opts);
      rect = { x: prev.x, y: prev.y, w: plain.w, h: plain.h };
    }
    for (let k = 0; k < path.nodes.length; k += 1) {
      prev = chipAt(g, path, null, plain, prev, opts); // let go
      if (k === 0 && path.nodes.length >= 3) continue; // a tap on it would close the shape
      const n = path.nodes[k];
      rect = { x: prev.x, y: prev.y, w: plain.w, h: plain.h };
      if (n.x >= rect.x && n.x <= rect.x + rect.w && n.y >= rect.y && n.y <= rect.y + rect.h) {
        nextTaps.push(`path ${w}: the tap choosing point ${k}`);
        continue;
      }
      chooses += 1;
      prev = chipAt(g, path, k, chosenChip, prev, opts);
      const c = coveredBy(g, path, k, prev, chosenChip);
      if (c.near) covered.push(`path ${w} chose ${k}: ${c.centre} centres, ${c.near} within 8 px (${prev.where}${prev.tray ? " + tray" : ""})`);
    }
  }
  return { chooses, covered, nextTaps };
}

test("phone tier: after a tap chooses a point, no other point is under the chip (the tester's chosencover, replayed)", (t) => {
  for (const [label, g] of Object.entries(PHONE_BOXES)) {
    const r = chooseEveryPoint(g, 9001, 400);
    // Control: the same chooses placed beside the path (no dock), as before
    // fix round 3, do leave points under the wide chip on the smaller boxes.
    const before = chooseEveryPoint(g, 9001, 400, { useDock: false });
    t.diagnostic(`${label}: ${r.chooses} chooses, ${r.covered.length} over a point, ${r.nextTaps.length} taps on the chip; without the dock ${before.covered.length} over a point`);
    assert.ok(r.chooses > 1000, `${label}: ${r.chooses} chooses`);
    assert.deepEqual([...r.covered, ...r.nextTaps].slice(0, 5), [], label);
    if (label === "draw 360x640" || label === "draw 375x667") assert.ok(before.covered.length > 0, `${label}: the control found nothing to catch`);
  }
});

// Focus round 2 (D1 residual): once the first point lands, the zoom pill and
// the reactions button step aside and the bottom row is free canvas, so a
// person can put points in it. The dock is refused then, and before this fix
// the chip fell back to the old beside-the-path spots, over other points.
test("phone dock: a point in the row slides the chip along it; with no room there it splits, the point tray over the quick bar's left end", () => {
  const g = PHONE_BOXES["draw 360x640"];
  const [plain, chosenChip] = g.chip;
  const dockP = phoneDock({ box: g.box, chip: plain, row: g.row, bar: g.bar });
  const dockC = phoneDock({ box: g.box, chip: chosenChip, row: g.row, bar: g.bar, split: g.split, keep: g.keep });
  // Without a split form (the plain chip) there is no bar spot at all.
  assert.equal(dockP.split, undefined);
  assert.equal(dockP.bar, undefined);
  // The split form: ✕ and Done right-aligned in the row, centred on it; the
  // tray at the quick bar's left end, centred on its height, and the
  // furthest it may slide still leaves Chat and Undo uncovered (4 px).
  const bar = g.bar;
  const { split } = dockC;
  assert.equal(split.x + g.split.main.w, g.box.w - 8);
  assert.ok(Math.abs(split.y + g.split.main.h / 2 - (dockC.y + chosenChip.h / 2)) <= 1, JSON.stringify(split));
  assert.equal(split.tray.x, Math.ceil(bar.l));
  assert.ok(Math.abs(split.tray.y + g.split.tray.h / 2 - (bar.t + bar.b) / 2) <= 0.5, JSON.stringify(split.tray));
  assert.equal(split.tray.hi + g.split.tray.w, Math.floor(Math.min(...g.keep.map((k) => k.l)) - 4));
  // Keep rects that leave the tray no room: no split (the chip goes beside
  // the path, below).
  assert.equal(phoneDock({ box: g.box, chip: chosenChip, row: g.row, bar, split: g.split, keep: [{ l: bar.l + 40, t: bar.t, r: bar.l + 80, b: bar.b }] }).split, undefined);
  // A point under the plain dock: the chip slides left of it, in the row.
  const rowY = dockP.y + plain.h / 2;
  const under = { nodes: [sharp(60, 100), sharp(290, rowY)], closed: false };
  const slid = chipAt(g, under, null, plain, null);
  assert.equal(slid.where, "row");
  assert.equal(slid.y, dockP.y);
  assert.ok(slid.x + plain.w + 8 < 290 && slid.x >= 8, JSON.stringify(slid));
  assert.equal(coveredPoints(under, null, { x: slid.x, y: slid.y, w: plain.w, h: plain.h }).near, 0);
  // Points at both ends of the row leave the narrow chip a gap between them.
  const ends = { nodes: [sharp(60, 100), sharp(20, rowY), sharp(340, rowY)], closed: false };
  const between = chipAt(g, ends, null, plain, null);
  assert.equal(between.where, "row");
  assert.equal(coveredPoints(ends, null, { x: between.x, y: between.y, w: plain.w, h: plain.h }).near, 0);
  // The tester's frame (framerepro, 360 x 640 /draw): the chosen-point chip
  // has no room in the row; it splits, covers no point, and the next tap on
  // the top-right corner reaches that corner.
  const frame = { nodes: [[26, 26], [173, 26], [173, 161], [173, 296], [26, 296], [26, 161]].map(([x, y]) => sharp(x, y)), closed: false };
  const at = chipAt(g, frame, 2, chosenChip, null);
  assert.deepEqual([at.where, at.x, at.y, at.tray], ["row", split.x, split.y, { x: split.tray.x, y: split.tray.y }]);
  assert.equal(coveredBy(g, frame, 2, at, chosenChip).near, 0);
  // A point under the quick bar itself (panned there) cannot be pressed, so
  // it does not move the tray; ones just above the bar do: it slides right
  // of them, still short of Chat.
  const inBarPath = { nodes: [...frame.nodes, sharp(60, (bar.t + bar.b) / 2)], closed: false };
  assert.deepEqual(chipAt(g, inBarPath, 2, chosenChip, null).tray, { x: split.tray.x, y: split.tray.y });
  const aboveBar = { nodes: [...frame.nodes.map((n) => sharp(n.x, n.y)), sharp(20, bar.t - 4)], closed: false };
  const moved = chipAt(g, aboveBar, 2, chosenChip, null);
  assert.ok(moved.tray && moved.tray.x > 20 + 8 && moved.tray.x <= split.tray.hi, JSON.stringify(moved));
  assert.equal(coveredBy(g, aboveBar, 2, moved, chosenChip).near, 0);
  // With points just above the bar all along it, no tray spot: then a spot
  // beside the path that leaves every point clear, if there is one, and
  // never over the quick bar.
  const fence = { nodes: [...frame.nodes.map((n) => sharp(n.x, n.y)), ...[20, 90, 160, 230, 300].map((x) => sharp(x, bar.t - 4))], closed: false };
  const last = chipAt(g, fence, 2, chosenChip, null);
  assert.equal(last.tray, undefined);
  assert.ok(last.y + chosenChip.h <= bar.t, JSON.stringify(last));
  assert.equal(coveredPoints(fence, 2, { x: last.x, y: last.y, w: chosenChip.w, h: chosenChip.h }).centre, 0, JSON.stringify(last));
});

// The focus-verify tester's framerepro, replayed on every phone layout: a
// rectangle the size of the visible canvas, its bottom edge on the bottom
// row's centre line (free canvas once the zoom pill and the reactions button
// step aside), its right edge 34 px left of the plain chip; each point but
// the first (a tap on it would close the shape) is chosen in turn.
test("phone tier: a frame with its bottom edge in the freed row; choosing any point never puts the chip over another (framerepro)", () => {
  for (const [label, g] of Object.entries({ ...PHONE_BOXES, ...LANDSCAPE_BOXES })) {
    const [plain, chosenChip] = g.chip;
    const dock = phoneDock({ box: g.box, chip: plain, row: g.row });
    const L = 26;
    const T0 = Math.max(g.free.y0, 0) + 26;
    const B = dock.y + Math.round(plain.h / 2);
    const R = dock.x - 34;
    const MY = Math.round((T0 + B) / 2);
    const frame = { nodes: [[L, T0], [R, T0], [R, MY], [R, B], [L, B], [L, MY]].map(([x, y]) => sharp(x, y)), closed: false };
    const wheres = new Set();
    let prev = chipAt(g, frame, null, plain, null);
    assert.equal(prev.where, "row", `${label}: plain chip ${JSON.stringify(prev)}`);
    for (let k = 1; k < frame.nodes.length; k += 1) {
      const at = chipAt(g, frame, k, chosenChip, prev);
      wheres.add(at.where);
      assert.equal(coveredBy(g, frame, k, at, chosenChip).near, 0, `${label}: chose point ${k}, chip ${JSON.stringify(at)}`);
      // Every other point is still there to press.
      for (const r of chipRects(g, at, chosenChip)) {
        for (const [j, n] of frame.nodes.entries()) {
          if (j !== k && !(r.tray && inBar(g, n))) assert.ok(!inRect(n, r), `${label}: point ${j} under the chip`);
        }
      }
      prev = chipAt(g, frame, null, plain, at); // let go
    }
    // Pen focus fix round 1: the chip stays in the row (the point buttons on
    // the tray when the frame's bottom edge leaves it no room there).
    assert.deepEqual([...wheres], ["row"], `${label}: ${[...wheres].join(", ")}`);
  }
});

// The focus-verify tester's rowtap, replayed: walks over the whole free
// canvas once a path is open (the band and the freed bottom row, down to the
// quick bar's top): 'low' walks in its lower 40%, 'frame' loops around it,
// 'any' walks over all of it; every point is then chosen in turn. A tap that
// would land on the chip already there is not made (the person sees it).
function rowWalks(g, seed, perKind) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const M = 22;
  const [fx0, fx1, fy0, fy1] = [g.free.x0 + M, g.free.x1 - M, Math.max(g.free.y0, 0) + M, g.bar.t - M];
  const [fw, fh] = [fx1 - fx0, fy1 - fy0];
  const clampP = (p) => ({ x: Math.round(Math.max(fx0, Math.min(fx1, p.x))), y: Math.round(Math.max(fy0, Math.min(fy1, p.y))) });
  const out = [];
  const walk = (name, y0f, y1f, n) => {
    const ly0 = fy0 + fh * y0f;
    const ly1 = fy0 + fh * y1f;
    const pts = [{ x: Math.round(fx0 + rnd() * fw), y: Math.round(ly0 + rnd() * (ly1 - ly0)) }];
    let ang = rnd() * Math.PI * 2;
    for (let guard = 0; pts.length < n && guard < 500; guard += 1) {
      ang += (rnd() - 0.5) * 1.6;
      const step = 50 + rnd() * 45;
      const last = pts[pts.length - 1];
      const p = { x: Math.round(last.x + Math.cos(ang) * step), y: Math.round(last.y + Math.sin(ang) * step) };
      if (p.x < fx0 || p.x > fx1 || p.y < ly0 || p.y > ly1) {
        ang += Math.PI / 2;
        continue;
      }
      if (pts.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 50)) continue;
      pts.push(p);
    }
    out.push({ name, pts });
  };
  for (let w = 0; w < perKind; w += 1) walk(`low${w}`, 0.6, 1, 5 + Math.floor(rnd() * 3));
  for (let w = 0; w < perKind; w += 1) {
    const c = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]];
    const k0 = Math.floor(rnd() * 8);
    const pts = [];
    for (let i = 0; i < 8; i += 1) {
      const [a, b] = c[(k0 + i) % 8];
      pts.push(clampP({ x: fx0 + fw * a + (rnd() - 0.5) * 20, y: fy0 + fh * b + (rnd() - 0.5) * 20 }));
    }
    out.push({ name: `frame${w}`, pts });
  }
  for (let w = 0; w < perKind; w += 1) walk(`any${w}`, 0, 1, 5 + Math.floor(rnd() * 3));
  return out;
}

test("phone tier: whole-canvas walks through the freed row; no choose puts the chip over another point (rowtap)", (t) => {
  for (const [label, g] of Object.entries({ ...PHONE_BOXES, ...LANDSCAPE_BOXES })) {
    const [plain, chosenChip] = g.chip;
    let chooses = 0;
    const covered = [];
    const wheres = {};
    for (const seed of [777, 4242, 9001]) {
      for (const { name, pts } of rowWalks(g, seed, 8)) {
        const path = { nodes: [], closed: false };
        let prev = null;
        for (const p of pts) {
          if (prev) {
            const w = path.nodes.length ? plain.w : 0;
            if (p.x >= prev.x && p.x <= prev.x + w && p.y >= prev.y && p.y <= prev.y + plain.h) continue;
          }
          addAnchor(path, p);
          prev = chipAt(g, path, null, plain, prev);
          wheres[`plain ${prev.where}`] = (wheres[`plain ${prev.where}`] || 0) + 1;
          const c = coveredPoints(path, null, { x: prev.x, y: prev.y, w: plain.w, h: plain.h });
          if (c.near) covered.push(`seed ${seed} ${name}: ${path.nodes.length} points, plain chip (${prev.where})`);
        }
        for (let k = 0; k < path.nodes.length; k += 1) {
          prev = chipAt(g, path, null, plain, prev); // let go
          if (k === 0 && path.nodes.length >= 3) continue; // a tap on it would close the shape
          chooses += 1;
          prev = chipAt(g, path, k, chosenChip, prev);
          const wk = `chosen ${prev.where}${prev.tray ? "+tray" : ""}`;
          wheres[wk] = (wheres[wk] || 0) + 1;
          const c = coveredBy(g, path, k, prev, chosenChip);
          if (c.near) covered.push(`seed ${seed} ${name} chose ${k}: ${c.centre} centres, ${c.near} within 8 px (${prev.where})`);
        }
      }
    }
    t.diagnostic(`${label}: ${chooses} chooses; placements ${JSON.stringify(wheres)}; over a point ${covered.length}`);
    assert.ok(chooses > 300, `${label}: ${chooses} chooses`);
    assert.deepEqual(covered.slice(0, 5), [], label);
    // Pen focus fix round 1 (FV2-1): nothing goes over the quick bar but the
    // point tray. The chip itself is in the row, and only when the row has
    // no room for it (several points there) beside the path, over no point:
    // at most 1 in 10 placements.
    const total = Object.values(wheres).reduce((a, b) => a + b, 0);
    const beside = Object.entries(wheres).filter(([k]) => !/ row(\+tray)?$/.test(k)).reduce((a, [, v]) => a + v, 0);
    assert.ok(beside / total <= 0.1, `${label}: ${beside} of ${total} placements beside the path: ${JSON.stringify(wheres)}`);
  }
});

// Pen focus fix round 1 (FV2-1, the orchestrator's decision): with points
// in the freed row the chosen-point chip went over the quick bar,
// right-aligned to it: it hid 7 or 8 of the bar's 8 buttons and put ✓ Done
// exactly where Undo was, so a reach for Undo inked the path. Now only the
// point tray (Sharp, Smooth, the bin) ever goes over the bar, at its left
// end, never over Chat or Undo; the chip with ✕ / Cancel and ✓ Done never
// does. Whole-canvas walks (rowtap's), every point chosen in turn, the
// framerepro frame and the testers' drawings, on every phone layout.
test("phone tier: nothing that inks or throws the path away goes over the quick bar, and Undo and Chat stay uncovered (FV2-1)", (t) => {
  for (const [label, g] of Object.entries({ ...PHONE_BOXES, ...LANDSCAPE_BOXES })) {
    const [plain, chosenChip] = g.chip;
    const tally = { placements: 0, chooses: 0, tray: 0 };
    const bad = [];
    const overlap = (r, o) => r.x < o.r && r.x + r.w > o.l && r.y < o.b && r.y + r.h > o.t;
    const look = (path, selected, at, chip, what) => {
      tally.placements += 1;
      if (selected != null) tally.chooses += 1;
      const [main, tray] = chipRects(g, at, chip);
      if (overlap(main, g.bar)) bad.push(`${what}: the chip over the quick bar ${JSON.stringify(at)}`);
      if (!tray) return;
      tally.tray += 1;
      if (selected == null) bad.push(`${what}: a tray with no point chosen`);
      for (const k of g.keep) if (overlap(tray, k)) bad.push(`${what}: the tray over ${JSON.stringify(k)} (${JSON.stringify(at)})`);
      if (tray.x < g.bar.l - 0.5 || tray.x + tray.w > g.bar.r + 0.5 || Math.abs(tray.y + tray.h / 2 - (g.bar.t + g.bar.b) / 2) > 1) bad.push(`${what}: the tray not on the bar ${JSON.stringify(at)}`);
    };
    for (const seed of [777, 4242, 9001]) {
      for (const { name, pts } of rowWalks(g, seed, 8)) {
        const path = { nodes: [], closed: false };
        let prev = null;
        for (const p of pts) {
          addAnchor(path, p);
          prev = chipAt(g, path, null, plain, prev);
          look(path, null, prev, plain, `seed ${seed} ${name} ${path.nodes.length} points`);
        }
        for (let k = 0; k < path.nodes.length; k += 1) {
          prev = chipAt(g, path, null, plain, prev);
          prev = chipAt(g, path, k, chosenChip, prev);
          look(path, k, prev, chosenChip, `seed ${seed} ${name} chose ${k}`);
        }
      }
      for (const { name, pts } of testerDrawings(g.free, seed, 45, 50, g.box)) {
        const path = { nodes: [], closed: false };
        let prev = null;
        for (const p of pts) {
          addAnchor(path, p);
          prev = chipAt(g, path, null, plain, prev);
        }
        for (let k = 0; k < path.nodes.length; k += 1) {
          prev = chipAt(g, path, k, chosenChip, prev);
          look(path, k, prev, chosenChip, `seed ${seed} ${name} chose ${k}`);
        }
      }
    }
    t.diagnostic(`${label}: ${tally.placements} placements, ${tally.chooses} chooses, the point tray over the quick bar in ${tally.tray}`);
    assert.ok(tally.chooses > 500, `${label}: ${tally.chooses} chooses`);
    assert.deepEqual(bad.slice(0, 5), [], label);
  }
});

// Fix round 2 (D1): the round-2 tester's drawings, which the round-1 fix was
// not tuned on (scratchpad replay2.mjs): a spiral, a heart, an S, a small and
// a tall zigzag, a square closed on its first point, a letter E, a fish, a
// tree, a lightning bolt, a smile, a house with its door, and 24 seeded walks.
function round2Drawings(free, seed, step0, stepRange) {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const M = 22;
  const [fx0, fx1, fy0, fy1] = [free.x0 + M, free.x1 - M, free.y0 + M, free.y1 - M];
  const [fw, fh] = [fx1 - fx0, fy1 - fy0];
  const clampP = (p) => ({ x: Math.round(Math.max(fx0, Math.min(fx1, p.x))), y: Math.round(Math.max(fy0, Math.min(fy1, p.y))) });
  const at = (list) => list.map(([a, b]) => clampP({ x: fx0 + fw * a, y: fy0 + fh * b }));
  const [cx, cy, m] = [(fx0 + fx1) / 2, (fy0 + fy1) / 2, Math.min(fw, fh)];
  const out = [
    { name: "spiral", pts: Array.from({ length: 10 }, (_, i) => clampP({ x: cx + Math.cos(i * 0.9) * m * (0.45 - i * 0.035), y: cy + Math.sin(i * 0.9) * m * (0.45 - i * 0.035) })) },
    { name: "heart", pts: at([[0.5, 0.3], [0.65, 0.12], [0.85, 0.2], [0.85, 0.42], [0.5, 0.85], [0.15, 0.42], [0.15, 0.2], [0.35, 0.12], [0.5, 0.3]]) },
    { name: "S", pts: at([[0.75, 0.15], [0.45, 0.1], [0.25, 0.3], [0.5, 0.5], [0.75, 0.7], [0.55, 0.9], [0.25, 0.85]]) },
    { name: "zigsmall", pts: Array.from({ length: 8 }, (_, i) => clampP({ x: fx0 + fw * 0.2 + i * 30, y: cy + (i % 2 ? -18 : 18) })) },
    { name: "zigtall", pts: Array.from({ length: 7 }, (_, i) => clampP({ x: cx + (i % 2 ? 60 : -60), y: fy1 - 10 - (i * (fh - 20)) / 6 })) },
    { name: "square-close", pts: at([[0.3, 0.25], [0.7, 0.25], [0.7, 0.75], [0.3, 0.75], [0.3, 0.25]]) },
    { name: "E", pts: at([[0.7, 0.15], [0.3, 0.15], [0.3, 0.5], [0.6, 0.5], [0.3, 0.5], [0.3, 0.85], [0.7, 0.85]]) },
    { name: "fish", pts: at([[0.15, 0.5], [0.35, 0.3], [0.6, 0.35], [0.75, 0.5], [0.9, 0.3], [0.9, 0.7], [0.75, 0.5], [0.6, 0.65], [0.35, 0.7], [0.15, 0.5]]) },
    { name: "tree", pts: at([[0.45, 0.9], [0.45, 0.6], [0.2, 0.6], [0.5, 0.1], [0.8, 0.6], [0.55, 0.6], [0.55, 0.9]]) },
    { name: "bolt", pts: at([[0.6, 0.05], [0.3, 0.5], [0.55, 0.5], [0.35, 0.95]]) },
    { name: "smile", pts: at([[0.2, 0.45], [0.35, 0.7], [0.5, 0.78], [0.65, 0.7], [0.8, 0.45]]) },
    { name: "house-door", pts: at([[0.2, 0.9], [0.2, 0.45], [0.5, 0.1], [0.8, 0.45], [0.8, 0.9], [0.2, 0.9]]) },
  ];
  for (let w = 0; w < 24; w += 1) {
    const pts = [clampP({ x: fx0 + rnd() * fw, y: fy0 + rnd() * fh })];
    let ang = rnd() * Math.PI * 2;
    for (let i = 1; i < 8; i += 1) {
      ang += (rnd() - 0.5) * 1.6;
      const step = step0 + rnd() * stepRange;
      let p = { x: pts[i - 1].x + Math.cos(ang) * step, y: pts[i - 1].y + Math.sin(ang) * step };
      if (p.x < fx0 || p.x > fx1 || p.y < fy0 || p.y > fy1) {
        ang += Math.PI;
        p = { x: pts[i - 1].x + Math.cos(ang) * step, y: pts[i - 1].y + Math.sin(ang) * step };
      }
      pts.push(clampP(p));
    }
    out.push({ name: `walk${w}`, pts });
  }
  return out;
}

test("unseen drawings and 60 unseen seeds: the plain chip rarely sits under the next tap, per layout", (t) => {
  const seeds = Array.from({ length: 60 }, (_, i) => 4242 + i * 7919);
  for (const [label, g] of Object.entries(STUDIO_BOXES)) {
    let taps = 0;
    const hits = [];
    const chosenHits = [];
    const wheres = {};
    const covered = [];
    for (const seed of seeds) {
      const r = replayStudio(g, round2Drawings(g.free, seed, 45, 50));
      taps += r.taps;
      hits.push(...r.hits.map((h) => `seed ${seed}: ${h}`));
      chosenHits.push(...r.chosenHits.map((h) => `seed ${seed}: ${h}`));
      covered.push(...r.covered.map((h) => `seed ${seed}: ${h}`));
      for (const [k, v] of Object.entries(r.wheres)) wheres[k] = (wheres[k] || 0) + v;
    }
    t.diagnostic(`${label}: plain chip ${hits.length} of ${taps}, chosen-point chip ${chosenHits.length}, placements over a point ${covered.length}; placements ${JSON.stringify(wheres)}; ${hits.slice(0, 4).join("; ")}`);
    assert.ok(taps > 14000, `${label}: ${taps} taps`);
    if (g.phone) {
      // Fix round 3 (D1, D12): on the phone tier the chip, plain or chosen,
      // sits in its one place in the bottom chrome row every time, never
      // under a next tap and never over a point (or 8 px around one).
      assert.deepEqual(Object.keys(wheres), ["row"], `${label}: ${JSON.stringify(wheres)}`);
      assert.deepEqual([...hits, ...chosenHits, ...covered].slice(0, 5), [], label);
      continue;
    }
    // Spec 10.1's bound (4 of 4,400, 0.09%), per layout.
    assert.ok(hits.length / taps <= 0.0009, `${label}: the plain chip under ${hits.length} of ${taps} next taps`);
    // The heart, the tall zigzag and the E hit on every seed at 375 /draw
    // before the row dock.
    for (const shape of ["heart", "zigtall", "E"]) {
      assert.ok(!hits.some((h) => h.includes(`: ${shape} `)), `${label}: the ${shape} put the plain chip under a tap`);
    }
    // After a tap chose a point (a drawing that comes back to one of its
    // points), the wide chosen-point chip still sits in the band, which a
    // cramped phone band cannot keep it clear of: measured 72 of 14,384 at
    // 375 /draw (the E retracing its middle bar is 60 of them) and 92 of
    // 14,338 at 360 /draw, none elsewhere. Those presses land on Sharp /
    // Smooth, the bin or ✕ (all undoable); on Done 0 times at 375 and 2 at
    // 360 (/draw: Undo reopens an inked path).
    assert.ok(chosenHits.length / taps <= 0.007, `${label}: the chosen-point chip under ${chosenHits.length} of ${taps} next taps`);
    const onDone = chosenHits.filter((h) => h.endsWith(" on Done"));
    assert.ok(onDone.length <= 2, `${label}: ${onDone.length} presses landed on the chosen-point chip's Done: ${onDone.join("; ")}`);
  }
});

test("double down: time, distance and pointer type", () => {
  const first = { t: 0, x: 10, y: 10, pointerType: "mouse" };
  assert.ok(isDoubleDown(first, { t: 300, x: 13, y: 12, pointerType: "mouse" }));
  assert.ok(isDoubleDown(first, { t: 400, x: 10, y: 10, pointerType: "mouse" }), "400 ms is still a double");
  assert.ok(!isDoubleDown(first, { t: 450, x: 10, y: 10, pointerType: "mouse" }));
  assert.ok(!isDoubleDown(first, { t: 100, x: 30, y: 10, pointerType: "mouse" }));
  assert.ok(!isDoubleDown(first, { t: 100, x: 10, y: 10, pointerType: "touch" }), "pointer types must match");
  assert.ok(isDoubleDown({ ...first, pointerType: "touch" }, { t: 300, x: 30, y: 20, pointerType: "touch" }));
  assert.ok(isDoubleDown({ ...first, pointerType: "pen" }, { t: 300, x: 18, y: 14, pointerType: "pen" }));
  assert.ok(!isDoubleDown(null, first));
});
