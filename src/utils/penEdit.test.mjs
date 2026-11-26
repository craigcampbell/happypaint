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
    if (candidates.some((p) => clear(p, keep))) {
      clearCases += 1;
      assert.ok(clear(at, keep), `a clear spot existed but ${JSON.stringify(at)} touches a zone`);
    } else if (candidates.some((p) => clear(p, keep.filter((z) => z.strong)))) {
      assert.ok(clear(at, keep.filter((z) => z.strong)), `${JSON.stringify(at)} covers the focus point or the look-ahead`);
    } else {
      assert.equal(at.where, "dock");
    }
  }
  assert.ok(clearCases > 300, `${clearCases} cases had a clear spot`);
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
