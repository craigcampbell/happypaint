// wwedge: Wet Wash's edge pool (the dab field `edgePool`).
//
// Normalization (only a positive number on a wash dab, clamped; absent
// everywhere else, so no stored op and no other brush changes shape), and the
// engine seams that keep it out of every older stroke. The pixels, the live trail and the
// overflow seam are the brush lab's (golden group v4-wclook, its wcWashSeam
// stroke) and scripts/lab/wwedge.html.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import test from "node:test";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { normalizeInlineDab, getAuthoringDab, makeStrokeRenderer } = await import("../src/utils/brushes.js");

test("normalizeInlineDab keeps edgePool only as a positive number on a wash dab", () => {
  const wash = { ...getAuthoringDab("watercolor").dab, edgePool: 0.5 };
  assert.equal(normalizeInlineDab(wash).edgePool, 0.5);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: "0.3" }).edgePool, 0.3);
  assert.equal(normalizeInlineDab({ ...wash, edgePool: 9 }).edgePool, 0.8); // clamped
  for (const bad of [0, -1, "", "x", null, undefined, NaN, Infinity * 0, [], {}]) {
    assert.equal("edgePool" in normalizeInlineDab({ ...wash, edgePool: bad }), false, String(bad));
  }
  for (const shape of ["graphite", "wax", "softOval", "matte", "loaded", "halo", "round", "water"]) {
    assert.equal("edgePool" in normalizeInlineDab({ ...wash, shape }), false, shape);
  }
  // The field changes no other key.
  const { edgePool, ...rest } = normalizeInlineDab(wash);
  assert.equal(edgePool, 0.5);
  const plain = { ...wash };
  delete plain.edgePool;
  assert.deepEqual(rest, normalizeInlineDab(plain));
});

test("presets: Wet Wash pools at its edge, Watercolor and every other brush do not", () => {
  assert.equal(getAuthoringDab("watercolor-wet").dab.edgePool, 0.5);
  assert.equal(getAuthoringDab("watercolor-wet").dab.flow, 0.1);
  for (const id of ["watercolor", "marker", "pencil", "crayon", "paint", "gouache", "oil", "knife", "acrylic", "glow"]) {
    const authoring = getAuthoringDab(id);
    assert.equal("edgePool" in (authoring.dab || {}), false, id);
  }
});

test("a renderer without the field exposes no edge pool; with it, the commit's share", () => {
  const settings = (dab) => ({ brush: "watercolor-wet", color: "#3366cc", size: 40, seed: 7, v: 3, dab });
  const wet = { ...getAuthoringDab("watercolor-wet").dab, edgePool: 0.5 };
  const without = { ...wet };
  delete without.edgePool;
  assert.equal(makeStrokeRenderer(settings(without)).edgePoolRest, null);
  assert.equal(typeof makeStrokeRenderer(settings(wet)).edgePoolRest, "function");
  assert.equal(makeStrokeRenderer({ brush: "watercolor", color: "#3366cc", size: 40, seed: 7, v: 3, dab: getAuthoringDab("watercolor").dab }).edgePoolRest, null);
});

test("the edge pool is outside the guarded dab path, and the old passes keep their order", () => {
  const src = fs.readFileSync(new URL("../src/utils/brushes.js", import.meta.url), "utf8");
  let open = false;
  for (const line of src.split("\n")) {
    if (/^\s*\/\/\s*DAB-PATH-BEGIN\b/.test(line)) open = true;
    else if (/^\s*\/\/\s*DAB-PATH-END\b/.test(line)) open = false;
    else if (open) assert.doesNotMatch(line, /edge(Pool|K|Trail|Seen|Done)/, line);
  }
  // runCommitPasses: the edge pool (gated on fx.edgePool) runs first, then the
  // frozen bleed -> wet edge -> impasto -> granulation -> grain order.
  const body = src.slice(src.indexOf("function runCommitPasses("));
  const at = (s) => body.indexOf(s);
  assert.ok(at("fx.edgePool > 0") > 0);
  assert.ok(at("fx.edgePool > 0") < at("fx.bleed > 0"));
  assert.ok(at("fx.bleed > 0") < at("fx.wetEdge > 0"));
  assert.ok(at("fx.wetEdge > 0") < at("fx.impasto > 0"));
  assert.ok(at("fx.impasto > 0") < at("fx.granulation > 0"));
  assert.ok(at("fx.granulation > 0") < at("fx.grain > 0"));
});
