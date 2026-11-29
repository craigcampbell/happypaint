// wwedge (round 3): Wet Wash's edge pool, the inline dab field `edgePool`.
//
// Normalization (only a positive number on a wash dab, clamped to 1; absent
// everywhere else, so no stored op and no other brush changes shape), the
// renderer gate (only a wash dab with the field gets edge-pool state), the
// grids, the live preview's no-op for every other stroke, the stroke
// buffer's `extra` / dirtyBounds() (an overflowed stroke's band laid outside
// the last buffer, and the rect every commit site marks for the wet-mix
// mirror), and the seams that keep the pass out of every older stroke:
// outside the guarded dab path, first and gated in the commit passes, no
// filter / readback / per-pixel JS in it, never baked by an overflow chunk.
// The pixels (band shape, no rings, colouring in and circling, overflow
// strokes, pen-up pop with the live preview) are the brush lab's
// (scripts/lab/wwedge3.html, golden group v4-wclook).
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import test from "node:test";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { normalizeInlineDab, getAuthoringDab, makeStrokeRenderer, drawEdgePoolPreview, edgePoolGrid } = await import("../src/utils/brushes.js");
const { createStrokeBuffer } = await import("../src/utils/strokeBuffer.js");

const SRC = fs.readFileSync(new URL("../src/utils/brushes.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("normalizeInlineDab keeps edgePool only as a positive number on a wash dab", () => {
  const wash = { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 };
  assert.equal(normalizeInlineDab(wash).edgePool, 0.6);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: "0.3" }).edgePool, 0.3);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: 9 }).edgePool, 1); // clamped
  for (const bad of [0, -1, "", "x", null, undefined, NaN, [], {}, false]) {
    assert.equal("edgePool" in normalizeInlineDab({ ...wash, edgePool: bad }), false, String(bad));
  }
  for (const shape of ["graphite", "wax", "softOval", "matte", "loaded", "halo", "round", "water", "pencil", "crayon"]) {
    assert.equal("edgePool" in normalizeInlineDab({ ...wash, shape }), false, shape);
  }
  // The field changes no other key.
  const { edgePool, ...rest } = normalizeInlineDab(wash);
  assert.equal(edgePool, 0.6);
  const plain = { ...wash };
  delete plain.edgePool;
  assert.deepEqual(rest, normalizeInlineDab(plain));
});

test("the Wet Wash preset writes edgePool 0.9; Watercolor and every other preset none", () => {
  assert.equal(getAuthoringDab("watercolor-wet").dab.edgePool, 0.9);
  assert.equal(normalizeInlineDab(getAuthoringDab("watercolor-wet").dab).edgePool, 0.9);
  for (const id of ["watercolor", "marker", "crayon", "pencil", "paint", "oil", "gouache"]) {
    const a = getAuthoringDab(id);
    assert.equal(a && a.dab ? "edgePool" in a.dab : false, false, id);
  }
  // The frozen v4-wclook dabs carry it too (re-frozen before the switch ships).
  const frozen = JSON.parse(read("../scripts/lab/golden-wclook-dabs.json"));
  assert.equal(frozen["watercolor-wet"].edgePool, 0.9);
  assert.equal("edgePool" in frozen.watercolor, false);
});

test("only a wash renderer with the field gets edge-pool state", () => {
  const settings = (dab, size = 40, brush = "watercolor-wet") => ({ brush, color: "#3366cc", size, seed: 7, v: 3, dab });
  const wet = { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 };
  const without = { ...wet };
  delete without.edgePool;
  assert.equal(makeStrokeRenderer(settings(without)).edge, null);
  assert.equal(makeStrokeRenderer(settings(getAuthoringDab("watercolor").dab, 40, "watercolor")).edge ?? null, null);
  assert.equal(makeStrokeRenderer(settings({ ...getAuthoringDab("paint").dab, edgePool: 0.6 }, 40, "paint")).edge, null);
  const edge = makeStrokeRenderer(settings(wet)).edge;
  assert.ok(edge && edge.strength === 0.6);
});

test("the grids: fine cells round(size / 8) in 2..4 px, mask cells size / 8, reach covers the blur", () => {
  for (const [size, f] of [[1, 2], [12, 2], [20, 3], [24, 3], [32, 4], [44, 4], [90, 4], [160, 4]]) {
    const g = edgePoolGrid(size);
    assert.equal(g.f, f, `size ${size}`);
    assert.equal(g.m, Math.max(f, size / 8), `size ${size}`);
    assert.ok(Number.isInteger(g.n) && g.n >= 1);
    // a cell's band reads the wet area up to (n + 1) / 2 mask cells away, plus the two resamplings
    assert.ok(g.reach * g.f >= ((g.n + 1) / 2 + 2) * g.m, `size ${size}`);
  }
});

test("drawEdgePoolPreview is a no-op for every stroke without the field (no ctx call at all)", () => {
  const trap = new Proxy({}, { get: (_, key) => { throw new Error(`ctx.${String(key)} touched`); } });
  const buf = { has: () => true, bounds: () => ({ x0: 0, y0: 0, w: 512, h: 512 }) };
  const bare = { ...getAuthoringDab("watercolor-wet").dab };
  delete bare.edgePool;
  const plain = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: bare });
  drawEdgePoolPreview(trap, plain, buf);
  drawEdgePoolPreview(trap, null, buf);
  drawEdgePoolPreview(trap, { edge: null }, buf);
  const wet = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 } });
  drawEdgePoolPreview(trap, wet, { has: () => false }); // no buffer yet
});

test("strokeBuffer: dirtyBounds() is bounds() unless an extra was laid, then their union; reset() drops it", () => {
  const buf = createStrokeBuffer();
  Object.assign(buf, { x0: 100, y0: 50, w: 512, h: 256 });
  assert.deepEqual(buf.dirtyBounds(), buf.bounds());
  buf.extra = { rect: { x0: -20, y0: 60, w: 100, h: 400 }, draw: null };
  assert.deepEqual(buf.dirtyBounds(), { x0: -20, y0: 50, w: 632, h: 410 });
  buf.reset();
  assert.equal(buf.extra, null);
  // commit() lays the extra once, before the buffer, then keeps its rect.
  const src = read("../src/utils/strokeBuffer.js");
  const commit = src.slice(src.indexOf("    commit(targetCtx"), src.indexOf("    // Drop the pixels"));
  assert.ok(commit.indexOf("floorTiles(") < commit.indexOf("this.extra.draw"));
  assert.ok(commit.indexOf("this.extra.draw = null") < commit.indexOf("targetCtx.drawImage(this.canvas"));
});

test("the edge pool is outside the guarded dab path, first and gated in the commit passes, filter- and readback-free", () => {
  let open = false;
  for (const line of SRC.split("\n")) {
    if (/^\s*\/\/\s*DAB-PATH-BEGIN\b/.test(line)) open = true;
    else if (/^\s*\/\/\s*DAB-PATH-END\b/.test(line)) open = false;
    else if (open) assert.doesNotMatch(line, /edge(Pool|\.|Cell|Canvas|Draw|Double|Tile)/, line);
  }
  // runCommitPasses: the edge pool (gated on fx.edgePool) runs first, on the
  // raw paint, then the frozen bleed -> wet edge -> impasto -> granulation -> grain.
  const body = SRC.slice(SRC.indexOf("function runCommitPasses("));
  const at = (s) => body.indexOf(s);
  assert.ok(at("fx.edgePool > 0") > 0);
  assert.ok(at("fx.edgePool > 0") < at("fx.bleed > 0"));
  assert.ok(at("fx.bleed > 0") < at("fx.wetEdge > 0"));
  assert.ok(at("fx.wetEdge > 0") < at("fx.impasto > 0"));
  assert.ok(at("fx.impasto > 0") < at("fx.granulation > 0"));
  assert.ok(at("fx.granulation > 0") < at("fx.grain > 0"));
  // The pass's own code: from its constants to the preview export.
  const pass = SRC.slice(SRC.indexOf("const EDGE_POOL_FINE_DIV"), SRC.indexOf("export function drawEdgePoolPreview"));
  assert.ok(pass.length > 4000);
  assert.doesNotMatch(pass, /getImageData|putImageData|createImageData|\.filter\s*=|shadowBlur|Math\.random|toDataURL|globalThis/);
  // An overflow chunk keeps its paint and returns before any band is drawn.
  const chunk = pass.slice(pass.indexOf("if (!final) {"), pass.indexOf("dropPreview(false);"));
  assert.match(chunk, /chunks\.push\(chunk\)/);
  assert.doesNotMatch(chunk, /edgePoolBuild|edgeDrawBand|destination-over|multiply/);
});

test("every preview path draws the band before the live buffer; every final commit marks dirtyBounds()", () => {
  const app = read("../src/App.jsx");
  const sites = app.match(/drawEdgePoolPreview\(context, (stroke|part|entry)\.renderer, \1\.buf\);[^\n]*\n\s*context\.drawImage\(\1\.buf\.canvas/g) || [];
  assert.equal(sites.length, 3, "local stroke, symmetry copies, remote overlays");
  const lab = read("../scripts/lab/index.html");
  assert.match(lab, /previewEdgePool\(sctx, buf, renderer, settings\.opacity\);[^\n]*\n\s*buf\.commit\(sctx, settings\.opacity\)/);
  assert.match(lab, /previewEdgePool\(sctx, buf, renderer, opacity\);/);
  // The final commits that mark the wet-mix mirror mark the band laid outside the buffer too.
  assert.equal((app.match(/markMixDirty\([^\n]*buf\.dirtyBounds\(\)\)/g) || []).length, 3, "local copies, local stroke, remote");
  assert.match(read("../src/utils/opReplay.js"), /prepareStrokeCommit\(entry\.buf, entry\.renderer, entry\.fx\);\n\s*entry\.buf\.commit\(dest, entry\.opacity\);\n\s*mix\.markDirty\(entry\.buf\.dirtyBounds\(\)\)/);
  assert.equal((read("../src/components/LiveRoomCanvas.jsx").match(/mix\.markDirty\(entry\.buf\.dirtyBounds\(\)\)/g) || []).length, 2);
});
