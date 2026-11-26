// The pen path sampler must give byte-identical output for every node shape
// built before the editing change (mirror-only nodes { x, y, ox, oy }): the
// bots, the AI buddy and the studio's wire output all depend on it. The live
// sampler is compared with a frozen copy of the old one, not with a hash, so a
// different Node version cannot fail this test.
//
// Run: node --test test/pen-path-parity.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import * as frozen from "./fixtures/penPath-2026-11.js";
import * as live from "../src/utils/penPath.js";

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

// 2 to 13 points, 40% sharp, handles up to +-300 px.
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

const OPTION_SETS = [{}, { taper: false }, { closed: true }, { closed: true, taper: false, spacing: 5 }];

test("legacy nodes sample to identical bytes (600 random paths x 4 option sets)", () => {
  const r = rng(20261125);
  let compared = 0;
  for (let k = 0; k < 600; k += 1) {
    const nodes = legacyPath(r);
    for (const opts of OPTION_SETS) {
      const want = JSON.stringify(frozen.samplePenPath(nodes, opts));
      const got = JSON.stringify(live.samplePenPath(nodes, opts));
      assert.equal(got, want, `path ${k}, options ${JSON.stringify(opts)}`);
      compared += 1;
    }
  }
  assert.equal(compared, 2400);
});

// What the editor stores: an explicit incoming handle that mirrors the
// outgoing one. It must sample exactly like the implicit mirror.
function explicitMirror(node) {
  return { x: node.x, y: node.y, ix: -node.ox, iy: -node.oy, ox: node.ox, oy: node.oy, kind: node.ox || node.oy ? "smooth" : "corner" };
}

test("explicit mirrored incoming handles sample identically too", () => {
  const r = rng(7);
  for (let k = 0; k < 500; k += 1) {
    const nodes = legacyPath(r);
    const explicit = nodes.map(explicitMirror);
    const opts = OPTION_SETS[k % OPTION_SETS.length];
    assert.equal(
      JSON.stringify(live.samplePenPath(explicit, opts)),
      JSON.stringify(frozen.samplePenPath(nodes, opts)),
      `path ${k}, options ${JSON.stringify(opts)}`,
    );
  }
});

test("the AI buddy's oval node shape samples identically", () => {
  // server/aiBuddyPlan.js builds closed four-node ovals with mirrored handles.
  const k = 0.5523;
  const cx = 600;
  const cy = 400;
  const rx = 180;
  const ry = 120;
  const nodes = [
    { x: cx + rx, y: cy, ox: 0, oy: ry * k },
    { x: cx, y: cy + ry, ox: -rx * k, oy: 0 },
    { x: cx - rx, y: cy, ox: 0, oy: -ry * k },
    { x: cx, y: cy - ry, ox: rx * k, oy: 0 },
  ];
  for (const opts of OPTION_SETS) {
    assert.equal(JSON.stringify(live.samplePenPath(nodes, { ...opts, closed: true })), JSON.stringify(frozen.samplePenPath(nodes, { ...opts, closed: true })));
  }
});

test("pressure and angle helpers are unchanged", () => {
  for (const [d, total, opts] of [[0, 100, {}], [50, 100, {}], [10, 400, { taper: true }], [10, 400, { closed: true }], [5, 0, {}]]) {
    assert.equal(live.penPressureAt(d, total, opts), frozen.penPressureAt(d, total, opts));
  }
  const r = rng(3);
  for (let i = 0; i < 200; i += 1) {
    const o = { x: r() * 100, y: r() * 100 };
    const p = { x: r() * 100, y: r() * 100 };
    assert.deepEqual(live.constrainAngle(o, p), frozen.constrainAngle(o, p));
  }
  assert.equal(live.PEN_SAMPLE_SPACING, frozen.PEN_SAMPLE_SPACING);
});
