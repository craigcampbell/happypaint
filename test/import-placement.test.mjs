// Image import placement (bugfix spec step 11): the picture always lands on
// the visible part of the page, wholly on the page.
import assert from "node:assert/strict";
import test from "node:test";

import { clipToPage, placeImport, polygonCentroid } from "../src/utils/importPlacement.js";

const PAGE_W = 4000;
const PAGE_H = 2500;

// The studio's view maths (App.jsx worldToScreen / screenToWorld).
const s2w = (v, cx, cy) => {
  const c = Math.cos(v.rot || 0);
  const s = Math.sin(v.rot || 0);
  const dx = (cx - v.tx) / v.scale;
  const dy = (cy - v.ty) / v.scale;
  return { x: c * dx + s * dy, y: -s * dx + c * dy };
};
const w2s = (v, wx, wy) => {
  const c = Math.cos(v.rot || 0);
  const s = Math.sin(v.rot || 0);
  return { x: v.scale * (c * wx - s * wy) + v.tx, y: v.scale * (s * wx + c * wy) + v.ty };
};
const placeFor = (v, box, w, h) => placeImport({
  viewCorners: [[0, 0], [box.w, 0], [box.w, box.h], [0, box.h]].map(([x, y]) => s2w(v, x, y)),
  center: s2w(v, box.w / 2, box.h / 2),
  w, h, pageW: PAGE_W, pageH: PAGE_H,
});
const onPage = (p, w, h) => p.x >= 0 && p.y >= 0 && p.x + w <= PAGE_W && p.y + h <= PAGE_H;
// Is any part of the placed picture on screen? (test a grid of its points)
const visibleOnScreen = (v, box, p, w, h) => {
  for (let i = 0; i <= 20; i += 1) {
    for (let j = 0; j <= 20; j += 1) {
      const s = w2s(v, p.x + (w * i) / 20, p.y + (h * j) / 20);
      if (s.x >= 0 && s.x <= box.w && s.y >= 0 && s.y <= box.h) return true;
    }
  }
  return false;
};

test("the middle of the view on the page: centred there, as before", () => {
  const box = { w: 952, h: 695 };
  const v = { scale: 0.45, tx: -400, ty: -200, rot: 0 };
  const c = s2w(v, box.w / 2, box.h / 2);
  const p = placeFor(v, box, 600, 300);
  assert.deepEqual(p, { x: Math.round(c.x - 300), y: Math.round(c.y - 150) });
});

test("the tester's case: page in the bottom-right corner, middle of the view over the table", () => {
  // Page box on screen (634,567)-(952,800) at a zoomed-out view; canvas box 952 x 747 from y 53.
  const box = { w: 952, h: 747 };
  const scale = 0.0795;
  const v = { scale, tx: 634, ty: 567 - 53, rot: 0 };
  const center = s2w(v, box.w / 2, box.h / 2);
  assert.ok(center.x < 0 && center.y < 0, "the middle of the view is off the page");
  const p = placeFor(v, box, 600, 300);
  assert.ok(onPage(p, 600, 300), JSON.stringify(p));
  assert.ok(visibleOnScreen(v, box, p, 600, 300), "part of the picture is on screen");
});

test("every view the studio allows puts the picture on the page and on screen (random views, rotated too)", () => {
  let seed = 7;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let n = 0; n < 2000; n += 1) {
    const box = { w: 320 + rnd() * 1600, h: 400 + rnd() * 700 };
    const scale = 0.04 + rnd() * 1.2;
    const rot = rnd() < 0.5 ? 0 : (rnd() - 0.5) * Math.PI * 2;
    // Pick a page point and a screen point it must sit under; the view keeps
    // at least a corner of the page on screen (App.jsx clampPan), so choose
    // the page point among points that are on screen.
    const wx = rnd() * PAGE_W;
    const wy = rnd() * PAGE_H;
    const sx = rnd() * box.w;
    const sy = rnd() * box.h;
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const v = { scale, rot, tx: sx - scale * (c * wx - s * wy), ty: sy - scale * (s * wx + c * wy) };
    const w = Math.round(10 + rnd() * PAGE_W * 0.45);
    const h = Math.round(10 + rnd() * PAGE_H * 0.45);
    const p = placeFor(v, box, w, h);
    assert.ok(onPage(p, w, h), `view ${JSON.stringify(v)} -> ${JSON.stringify(p)}`);
    assert.ok(visibleOnScreen(v, box, p, w, h), `not on screen: view ${JSON.stringify(v)} box ${JSON.stringify(box)} -> ${JSON.stringify(p)} ${w}x${h}`);
  }
});

test("near a page edge the picture is pushed in, still covering the middle of the view", () => {
  const box = { w: 1000, h: 600 };
  // The middle of the view sits on the page, 10 px from its bottom-right corner.
  const v = { scale: 0.5, tx: 500 - 3990 * 0.5, ty: 300 - 2490 * 0.5, rot: 0 };
  const c = s2w(v, 500, 300);
  const p = placeFor(v, box, 1200, 800);
  assert.ok(onPage(p, 1200, 800));
  assert.ok(c.x >= p.x && c.x <= p.x + 1200 && c.y >= p.y && c.y <= p.y + 800);
});

test("helpers: page clipping and centroid", () => {
  const clipped = clipToPage([{ x: -100, y: -100 }, { x: 200, y: -100 }, { x: 200, y: 300 }, { x: -100, y: 300 }], PAGE_W, PAGE_H);
  const xs = clipped.map((p) => p.x);
  const ys = clipped.map((p) => p.y);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [0, 200, 0, 300]);
  assert.deepEqual(polygonCentroid(clipped), { x: 100, y: 150 });
  assert.deepEqual(clipToPage([{ x: -500, y: -500 }, { x: -100, y: -500 }, { x: -100, y: -100 }], PAGE_W, PAGE_H), []);
  // No page on screen at all: the middle of the page.
  assert.deepEqual(placeImport({ viewCorners: [{ x: -900, y: -900 }, { x: -800, y: -900 }, { x: -800, y: -800 }, { x: -900, y: -800 }], center: { x: -850, y: -850 }, w: 400, h: 200, pageW: PAGE_W, pageH: PAGE_H }), { x: 1800, y: 1150 });
});
