// Live view framing (bugfix spec step 9): the spectator crop counts symmetry
// copies and grows to take in art drawn after the view connected.
import assert from "node:assert/strict";
import test from "node:test";

import {
  FULL_PAGE,
  contentOf,
  createContentTracker,
  cropFor,
  cropHolds,
  extendContent,
  lerpCrop,
  nextCrop,
  sameCrop,
  unionCrop,
} from "../src/utils/liveCrop.js";

const draw = (points, settings = { size: 20 }, extra = {}) => ({ kind: "draw", strokeId: extra.strokeId || "s1", points, settings, ...extra });
const inside = (crop, x, y) => x >= crop.x && x <= crop.x + crop.w && y >= crop.y && y <= crop.y + crop.h;

test("a plain stroke's content box is its points padded by half the brush", () => {
  const box = contentOf([draw([{ x: 480, y: 450 }, { x: 880, y: 500 }], { size: 30 })]);
  assert.deepEqual(box, { x0: 465, y0: 435, x1: 895, y1: 515 });
  const crop = cropFor(box);
  assert.ok(inside(crop, 465, 435) && inside(crop, 895, 515));
  assert.ok(crop.x > 0 && crop.x + crop.w < 1200, "framed on the stroke, not the page");
});

test("symmetry copies are part of the content (mirror, quad, radial)", () => {
  const p = [{ x: 500, y: 400 }, { x: 900, y: 450 }];
  const quad = contentOf([draw(p, { size: 0, symmetry: { mode: "quad", copies: 4 } })]);
  // Quad mirrors across x = 2000 and y = 1250: the copies reach 3500 and 2100.
  assert.deepEqual(quad, { x0: 500, y0: 400, x1: 3500, y1: 2100 });
  const mirror = contentOf([draw(p, { size: 0, symmetry: "mirror" })]);
  assert.deepEqual(mirror, { x0: 500, y0: 400, x1: 3500, y1: 450 });
  const radial = contentOf([draw([{ x: 2000, y: 250 }], { size: 0, symmetry: { mode: "radial", copies: 8 } })]);
  // Rotations of a point 1000 px above the centre: 1000 px in every direction.
  assert.ok(Math.abs(radial.x0 - 1000) < 1e-6 && Math.abs(radial.x1 - 3000) < 1e-6);
  assert.ok(Math.abs(radial.y0 - 250) < 1e-6 && Math.abs(radial.y1 - 2250) < 1e-6);
  // An op the client already expanded is not expanded again.
  const expanded = contentOf([draw(p, { size: 0, symmetry: "quad" }, { symmetryExpanded: true })]);
  assert.deepEqual(expanded, { x0: 500, y0: 400, x1: 900, y1: 450 });
  // A copy rotated off the page is clamped by the crop.
  const off = cropFor(contentOf([draw([{ x: 200, y: 100 }], { size: 0, symmetry: { mode: "radial", copies: 3 } })]));
  assert.ok(off.x >= 0 && off.y >= 0 && off.x + off.w <= FULL_PAGE.w && off.y + off.h <= FULL_PAGE.h);
});

test("a stroke's later ops reuse its first op's settings (symmetry included)", () => {
  const tracker = createContentTracker();
  tracker.add(draw([{ x: 500, y: 400 }], { size: 0, symmetry: "mirror" }, { strokeId: "a" }));
  tracker.add({ kind: "draw", strokeId: "a", points: [{ x: 600, y: 420 }] });
  assert.deepEqual(tracker.box(), { x0: 500, y0: 400, x1: 3500, y1: 420 });
  tracker.add({ kind: "draw", strokeId: "a", points: [], end: true });
  // After the end, an unrelated settings-less op with that id is not mirrored.
  tracker.add({ kind: "draw", strokeId: "a", points: [{ x: 100, y: 100 }] });
  assert.deepEqual(tracker.box(), { x0: 100, y0: 100, x1: 3500, y1: 420 });
  tracker.reset();
  assert.equal(tracker.box(), null);
});

test("shapes, text, images and fills extend the content; junk is ignored", () => {
  assert.deepEqual(contentOf([{ kind: "shape", tool: "rect", start: { x: 100, y: 200 }, end: { x: 300, y: 400 }, opts: { size: 10 } }]), { x0: 95, y0: 195, x1: 305, y1: 405 });
  const text = contentOf([{ kind: "text", point: { x: 1000, y: 1000 }, text: "Hello\nhi", opts: { fontSize: 50 } }]);
  assert.equal(text.x0, 1000);
  assert.equal(text.y0, 1000);
  assert.ok(Math.abs(text.x1 - (1000 + 5 * 50 * 0.62)) < 1e-9 && Math.abs(text.y1 - (1000 + 2 * 50 * 1.2)) < 1e-9);
  assert.deepEqual(contentOf([{ kind: "image", x: 10, y: 20, w: 100, h: 50 }]), { x0: 10, y0: 20, x1: 110, y1: 70 });
  assert.deepEqual(contentOf([{ kind: "fill", v: 1, x: 70, y: 80 }]), { x0: 70, y0: 80, x1: 70, y1: 80 });
  assert.equal(contentOf([null, 7, { kind: "draw", points: [{ x: NaN, y: 1 }, null, { x: 1 }] }, { kind: "image", x: 1, y: 1 }, { kind: "mystery", x: 1, y: 2 }]), null);
  assert.equal(extendContent(null, { kind: "draw", points: [{ x: Infinity, y: 0 }], settings: { symmetry: "quad" } }), null);
});

test("the crop only grows, and only when new art falls outside it", () => {
  const first = contentOf([draw([{ x: 480, y: 450 }, { x: 880, y: 500 }])]);
  const crop1 = nextCrop(null, first);
  assert.deepEqual(crop1, cropFor(first));
  // More art inside the crop: unchanged (same object, no move).
  const tracker = createContentTracker();
  tracker.add(draw([{ x: 480, y: 450 }, { x: 880, y: 500 }]));
  tracker.add(draw([{ x: 600, y: 470 }], { size: 10 }, { strokeId: "s2" }));
  assert.equal(nextCrop(crop1, tracker.box()), crop1);
  // Art in the far corner: the crop grows to take in both.
  tracker.add(draw([{ x: 3120, y: 2000 }, { x: 3600, y: 2100 }], { size: 20 }, { strokeId: "s3" }));
  const crop2 = nextCrop(crop1, tracker.box());
  assert.notEqual(crop2, crop1);
  assert.ok(inside(crop2, 470, 440) && inside(crop2, 3610, 2110));
  assert.ok(crop2.x <= crop1.x && crop2.y <= crop1.y && crop2.x + crop2.w >= crop1.x + crop1.w && crop2.y + crop2.h >= crop1.y + crop1.h, "never shrinks");
  assert.ok(cropHolds(crop2, tracker.box()));
  // Stable: asking again changes nothing.
  assert.equal(nextCrop(crop2, tracker.box()), crop2);
  // Art at the page edge, crop already at that edge: no endless regrowth.
  const edge = cropFor({ x0: 0, y0: 0, x1: 300, y1: 300 });
  assert.equal(edge.x, 0);
  assert.equal(nextCrop(edge, { x0: 0, y0: 0, x1: 300, y1: 300 }), edge);
  // No content: unchanged.
  assert.equal(nextCrop(crop2, null), crop2);
});

test("helpers: union, lerp, sameCrop", () => {
  const a = { x: 0, y: 0, w: 100, h: 100 };
  const b = { x: 50, y: 60, w: 200, h: 10 };
  assert.deepEqual(unionCrop(a, b), { x: 0, y: 0, w: 250, h: 100 });
  assert.equal(unionCrop(null, b), b);
  assert.deepEqual(lerpCrop(a, b, 0.5), { x: 25, y: 30, w: 150, h: 55 });
  assert.deepEqual(lerpCrop(a, b, 2), b);
  assert.ok(sameCrop(a, { x: 0.2, y: 0, w: 100.3, h: 100 }));
  assert.ok(!sameCrop(a, b));
  assert.ok(sameCrop(null, null) && !sameCrop(a, null));
});
