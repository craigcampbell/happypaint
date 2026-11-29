// wwedge (round 4): Wet Wash's edge pool, the inline dab field `edgePool`.
//
// Normalization (only a positive number on a wash dab, clamped to 1; absent
// everywhere else, so no stored op and no other brush changes shape), the
// renderer gate (only a wash dab with the field gets edge-pool state), the
// grids, the dab weight ramp, the live preview's no-op for every other
// stroke, the stroke buffer's `extra` / dirtyBounds() (the band laid on the
// target before the buffer, and the rect every commit site marks for the
// wet-mix mirror), and the seams that keep the pass out of every older
// stroke: outside the guarded dab path, first and gated in the commit
// passes, no filter / readback / per-pixel JS in it, never baked by an
// overflow chunk, dropped past EDGE_POOL_MAX_CHUNKS chunks, nothing at all
// for a stroke with no heavy dab. The pixels (band shape, no rings, taps,
// light strokes, colouring in and circling, overflow strokes, pen-up pop
// with the live preview) are the brush lab's (scripts/lab/wwedge4.html,
// golden group v4-wclook).
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import test from "node:test";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { normalizeInlineDab, getAuthoringDab, makeStrokeRenderer, drawEdgePoolPreview, edgePoolGrid } = await import("../src/utils/brushes.js");
const { createStrokeBuffer } = await import("../src/utils/strokeBuffer.js");

const SRC = fs.readFileSync(new URL("../src/utils/brushes.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const PASS = SRC.slice(SRC.indexOf("const EDGE_POOL_FINE_DIV"), SRC.indexOf("export function drawEdgePoolPreview"));
const constant = (name) => Number(PASS.match(new RegExp(`const ${name} = ([0-9.]+);`))[1]);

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

test("the grids: fine cells round(size / 8) in 2..4 px, mask cells size / 8, coarse cells 4 mask cells, reach covers the passes", () => {
  const passes = constant("EDGE_POOL_PASSES");
  const wide = constant("EDGE_POOL_WIDE_PASSES");
  for (const [size, f] of [[1, 2], [12, 2], [20, 3], [24, 3], [32, 4], [44, 4], [90, 4], [160, 4]]) {
    const g = edgePoolGrid(size);
    assert.equal(g.f, f, `size ${size}`);
    assert.equal(g.m, Math.max(1, size / 8), `size ${size}`);
    assert.equal(g.c, 4 * g.m, `size ${size}`);
    // E at a cell reads the wet area up to passes / 2 mask cells away, plus the upscale to the fine grid
    assert.ok(g.reach * g.f >= (passes / 2 + 1) * g.m, `size ${size}`);
    // W reads the coarse grid up to its passes / 2 cells away, plus its upscale
    assert.ok(g.reachW >= wide / 2 + 1, `size ${size}`);
  }
});

test("the dab weight: none at or under dab width / size 0.62, all at or over 0.8, a smoothstep between", () => {
  assert.equal(constant("EDGE_POOL_WD_LO"), 0.62);
  assert.equal(constant("EDGE_POOL_WD_HI"), 0.8);
  // Wet Wash's dab width at pressure p is minSize + (1 - minSize) p^1.35 of the size
  const { minSize } = getAuthoringDab("watercolor-wet").dab;
  const width = (p) => minSize + (1 - minSize) * p ** 1.35;
  assert.ok(width(0.5) < 0.62, "a pressure-0.5 stroke gets no band");
  assert.ok(width(0.3) < 0.62);
  assert.ok(width(0.8) > 0.8, "a pressure-0.8 stroke gets the whole band");
  const weight = PASS.slice(PASS.indexOf("function edgeWeight("));
  assert.match(weight.slice(0, 300), /t \* t \* \(3 - 2 \* t\)/);
});

test("drawEdgePoolPreview is a no-op for every stroke without the field (no ctx call at all)", () => {
  const trap = new Proxy({}, { get: (_, key) => { throw new Error(`ctx.${String(key)} touched`); } });
  const buf = { has: () => true, bounds: () => ({ x0: 0, y0: 0, w: 512, h: 512 }) };
  const plain = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: getAuthoringDab("watercolor-wet").dab });
  drawEdgePoolPreview(trap, plain, buf);
  drawEdgePoolPreview(trap, null, buf);
  drawEdgePoolPreview(trap, { edge: null }, buf);
  const wet = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 } });
  drawEdgePoolPreview(trap, wet, { has: () => false }); // no buffer yet
  drawEdgePoolPreview(trap, wet, buf); // no dab yet: nothing heavy, nothing drawn
  // A light dab (dab width / size ~0.5) does not make the stroke heavy: still nothing drawn.
  wet.edge.dirty(100, 100, 100 + 2 * 10 * 1.2, 100 + 2 * 10 * 1.2); // a radius-10 dab's sprite reach at size 40
  drawEdgePoolPreview(trap, wet, buf);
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
    else if (open) assert.doesNotMatch(line, /edge(Pool|\.|Cell|Canvas|Draw|Double|Tile|Sweep|Weight)/, line);
  }
  // runCommitPasses: the edge pool (gated on fx.edgePool) runs first, on the
  // raw paint, then the frozen bleed -> wet edge -> impasto -> granulation -> grain.
  const body = SRC.slice(SRC.indexOf("function runCommitPasses("));
  const at = (s) => body.indexOf(s);
  assert.ok(at("fx.edgePool > 0") > 0);
  assert.ok(at("renderer.edge.commit(buf, PASS_RECT, final)") < at("fx.bleed > 0"));
  assert.ok(at("fx.bleed > 0") < at("fx.wetEdge > 0"));
  assert.ok(at("fx.wetEdge > 0") < at("fx.impasto > 0"));
  assert.ok(at("fx.impasto > 0") < at("fx.granulation > 0"));
  assert.ok(at("fx.granulation > 0") < at("fx.grain > 0"));
  // An overflowed stroke whose last buffer holds no paint still lays its chunks' band.
  const early = body.slice(0, at("const ctx = buf.getCtx();"));
  assert.match(early, /renderer\.edge\.commit\(buf, null, true\)/);
  // The pass's own code: from its constants to the preview export.
  assert.ok(PASS.length > 8000);
  assert.doesNotMatch(PASS, /getImageData|putImageData|createImageData|\.filter\s*=|shadowBlur|Math\.random|toDataURL|globalThis/);
  // An overflow chunk keeps its paint and returns before any band is drawn;
  // past EDGE_POOL_MAX_CHUNKS chunks the stroke drops its band for good.
  assert.equal(constant("EDGE_POOL_MAX_CHUNKS"), 2);
  const chunk = PASS.slice(PASS.indexOf("if (!final) {"), PASS.indexOf("chunks.push({ sheet, cells });"));
  assert.match(chunk, /chunks\.length >= EDGE_POOL_MAX_CHUNKS[\s\S]*off = true/);
  assert.doesNotMatch(chunk, /edgePoolBuild|edgeDrawBand|destination-over|multiply/);
  // No heavy dab: no band, no passes.
  const fin = PASS.slice(PASS.indexOf("chunks.push({ sheet, cells });"));
  assert.ok(fin.indexOf("if (!anyHeavy)") < fin.indexOf("build(win, buf, cells)"));
  assert.match(PASS, /preview\(ctx, buf\) \{\n\s*if \(off \|\| !anyHeavy\) \{\n\s*return;/);
  // A multiply stroke's band goes on the target (extra), the same way over the buffer and the chunks.
  assert.match(fin, /const onTarget = buf\.composite === "multiply";/);
});

test("the preset: Wet Wash writes edgePool 0.7, Watercolor does not, and the frozen v4-wclook dabs match", () => {
  assert.equal(getAuthoringDab("watercolor-wet").dab.edgePool, 0.7);
  assert.equal(normalizeInlineDab(getAuthoringDab("watercolor-wet").dab).edgePool, 0.7);
  assert.equal("edgePool" in getAuthoringDab("watercolor").dab, false);
  const frozen = JSON.parse(read("../scripts/lab/golden-wclook-dabs.json"));
  assert.equal(frozen["watercolor-wet"].edgePool, 0.7);
  assert.equal("edgePool" in frozen.watercolor, false);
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
