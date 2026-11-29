// wwedge (round 2): Wet Wash's edge pool, the inline dab field `edgePool`.
//
// Normalization (only a positive number on a wash dab, clamped to 1; absent
// everywhere else, so no stored op and no other brush changes shape), the
// renderer gate (only a wash dab with the field gets edge-pool state), the
// live preview's no-op for every other stroke, the cell size, and the seams
// that keep the pass out of every older stroke: outside the guarded dab path,
// first and gated in the commit passes, no filter / readback in it. The pixels
// (band shape, no rings, scrub and circling, overflow seam, pen-up pop with
// the live preview) are the brush lab's (scripts/lab/wwedge2.html, golden
// group v4-wclook).
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import test from "node:test";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { normalizeInlineDab, getAuthoringDab, makeStrokeRenderer, drawEdgePoolPreview } = await import("../src/utils/brushes.js");

const SRC = fs.readFileSync(new URL("../src/utils/brushes.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("normalizeInlineDab keeps edgePool only as a positive number on a wash dab", () => {
  const wash = { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 };
  assert.equal(normalizeInlineDab(wash).edgePool, 0.6);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: "0.3" }).edgePool, 0.3);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: 9 }).edgePool, 1); // clamped
  for (const bad of [0, -1, "", "x", null, undefined, NaN, Infinity * 0, [], {}, false]) {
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

test("only a wash renderer with the field gets edge-pool state; its cell is round(size / 8), at least 2", () => {
  const settings = (dab, size = 40, brush = "watercolor-wet") => ({ brush, color: "#3366cc", size, seed: 7, v: 3, dab });
  const wet = { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 };
  const without = { ...wet };
  delete without.edgePool;
  assert.equal(makeStrokeRenderer(settings(without)).edge, null);
  assert.equal(makeStrokeRenderer(settings(getAuthoringDab("watercolor").dab, 40, "watercolor")).edge ?? null, null);
  assert.equal(makeStrokeRenderer(settings({ ...getAuthoringDab("paint").dab, edgePool: 0.6 }, 40, "paint")).edge, null);
  const edge = makeStrokeRenderer(settings(wet)).edge;
  assert.ok(edge && edge.strength === 0.6);
  for (const [size, q] of [[1, 2], [12, 2], [20, 3], [32, 4], [44, 6], [80, 10], [90, 11], [160, 20]]) {
    assert.equal(makeStrokeRenderer(settings(wet, size)).edge.q, q, `size ${size}`);
  }
  // No stroke yet: nothing to cut at an overflow.
  assert.equal(edge.cut(), null);
});

test("drawEdgePoolPreview is a no-op for every stroke without the field (no ctx call at all)", () => {
  const trap = new Proxy({}, { get: (_, key) => { throw new Error(`ctx.${String(key)} touched`); } });
  const buf = { has: () => true, bounds: () => ({ x0: 0, y0: 0, w: 512, h: 512 }) };
  const plainDab = { ...getAuthoringDab("watercolor-wet").dab };
  delete plainDab.edgePool; // a Wet Wash stroke saved before the field (every stored op)
  const plain = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: plainDab });
  drawEdgePoolPreview(trap, plain, buf);
  const water = makeStrokeRenderer({ brush: "watercolor", color: "#3366cc", size: 40, seed: 7, v: 3, dab: getAuthoringDab("watercolor").dab });
  drawEdgePoolPreview(trap, water, buf);
  drawEdgePoolPreview(trap, null, buf);
  drawEdgePoolPreview(trap, { edge: null }, buf);
  const wet = makeStrokeRenderer({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab: { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.6 } });
  drawEdgePoolPreview(trap, wet, { has: () => false }); // no buffer yet
});

test("the edge pool is outside the guarded dab path, first and gated in the commit passes, filter- and readback-free", () => {
  let open = false;
  for (const line of SRC.split("\n")) {
    if (/^\s*\/\/\s*DAB-PATH-BEGIN\b/.test(line)) open = true;
    else if (/^\s*\/\/\s*DAB-PATH-END\b/.test(line)) open = false;
    else if (open) assert.doesNotMatch(line, /edge(Pool|\.|Cell|Canvas|Box|Double)/, line);
  }
  // runCommitPasses: the edge pool (gated on fx.edgePool) runs first, then the
  // frozen bleed -> wet edge -> impasto -> granulation -> grain order.
  const body = SRC.slice(SRC.indexOf("function runCommitPasses("));
  const at = (s) => body.indexOf(s);
  assert.ok(at("fx.edgePool > 0") > 0);
  assert.ok(at("fx.edgePool > 0") < at("fx.bleed > 0"));
  assert.ok(at("fx.bleed > 0") < at("fx.wetEdge > 0"));
  assert.ok(at("fx.wetEdge > 0") < at("fx.impasto > 0"));
  assert.ok(at("fx.impasto > 0") < at("fx.granulation > 0"));
  assert.ok(at("fx.granulation > 0") < at("fx.grain > 0"));
  // The pass's own code: from its constants to the preview export.
  const pass = SRC.slice(SRC.indexOf("const EDGE_POOL_CELL_DIV"), SRC.indexOf("export function drawEdgePoolPreview"));
  assert.ok(pass.length > 2000);
  assert.doesNotMatch(pass, /getImageData|putImageData|\.filter\s*=|shadowBlur|Math\.random|toDataURL/);
});

test("every preview path draws the edge band before the live buffer", () => {
  const app = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  const sites = app.match(/drawEdgePoolPreview\(context, (stroke|part|entry)\.renderer, \1\.buf\);[^\n]*\n\s*context\.drawImage\(\1\.buf\.canvas/g) || [];
  assert.equal(sites.length, 3, "local stroke, symmetry copies, remote overlays");
  const lab = fs.readFileSync(new URL("../scripts/lab/index.html", import.meta.url), "utf8");
  assert.match(lab, /previewEdgePool\(sctx, buf, renderer, settings\.opacity\);[^\n]*\n\s*buf\.commit\(sctx, settings\.opacity\)/);
  assert.match(lab, /previewEdgePool\(sctx, buf, renderer, opacity\);/);
});

test("the presets: Wet Wash writes edgePool 0.6, Watercolor and every other brush none; v4-wclook freezes it", () => {
  assert.equal(getAuthoringDab("watercolor-wet").dab.edgePool, 0.6);
  for (const id of ["watercolor", "marker", "pencil", "crayon", "paint", "gouache", "oil", "knife", "acrylic", "glow"]) {
    const authoring = getAuthoringDab(id);
    assert.equal(!!authoring && "edgePool" in authoring.dab, false, id);
  }
  const frozen = JSON.parse(fs.readFileSync(new URL("../scripts/lab/golden-wclook-dabs.json", import.meta.url), "utf8"));
  assert.equal(frozen["watercolor-wet"].edgePool, 0.6);
  assert.equal("edgePool" in frozen.watercolor, false);
});
