// wclook (wip/wclook-sprite): the rimless washSoft wash sprite.
//
// The inline-dab field `sprite: "washSoft"` (normalization: only on a wash
// dab, only that exact value), the appended atlas family (every earlier
// family keeps its index and bytes), and the new family's build being a pure,
// repeatable function of its seed. Pixels on canvas are the brush lab's
// (golden group v4-wclook).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";
import test from "node:test";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { normalizeInlineDab, getAuthoringDab } = await import("../src/utils/brushes.js");
const { FAMILIES, spriteFamilyIndex, buildFamilyImage, SPRITE_PX, SPRITE_UNIT } = await import("../src/utils/brushSprites.js");

test("normalizeInlineDab keeps sprite \"washSoft\" on a wash dab only, and nothing else", () => {
  const wash = { ...getAuthoringDab("watercolor").dab, sprite: "washSoft" };
  assert.equal(normalizeInlineDab(wash).sprite, "washSoft");
  for (const bad of ["wash", "WASHSOFT", "washSoft ", "graphite", true, 1, "", null, ["washSoft"]]) {
    assert.equal("sprite" in normalizeInlineDab({ ...wash, sprite: bad }), false, JSON.stringify(bad));
  }
  for (const shape of ["graphite", "wax", "softOval", "matte", "loaded", "halo", "round", "water"]) {
    assert.equal("sprite" in normalizeInlineDab({ ...wash, shape }), false, shape);
  }
  // The field changes no other key.
  const { sprite, ...rest } = normalizeInlineDab(wash);
  assert.equal(sprite, "washSoft");
  const plain = { ...wash };
  delete plain.sprite;
  assert.deepEqual(rest, normalizeInlineDab(plain));
});

test("washSoft is appended: every earlier family keeps its atlas index", () => {
  const ids = FAMILIES.map((f) => f.id);
  assert.deepEqual(ids, ["wash", "graphite", "wax", "softOval", "matte", "loaded", "halo", "softMask", "washSoft"]);
  assert.equal(spriteFamilyIndex("washSoft"), 8);
  assert.equal(FAMILIES[8].variants, 8); // the dry roll picks variants 4-7
});

test("washSoft builds deterministically, rimless, and inside the cell guard", () => {
  const a = buildFamilyImage("washSoft");
  const b = buildFamilyImage("washSoft");
  const hash = (img) => createHash("sha256").update(img.data).digest("hex");
  assert.equal(hash(a), hash(b));
  // Variant by variant == whole row (the idle prebuild's pieces).
  const pieces = new Uint8ClampedArray(a.data.length);
  for (let v = 0; v < 8; v += 1) buildFamilyImage("washSoft", pieces, v, v + 1);
  assert.equal(hash({ data: pieces }), hash(a));
  // Building it leaves the wash family's bytes alone (shared scratch).
  const washBefore = hash(buildFamilyImage("wash"));
  buildFamilyImage("washSoft");
  assert.equal(hash(buildFamilyImage("wash")), washBefore);
  // Rimless: in every variant the mean alpha of the outline band (0.75..0.95
  // radii) is below the core's (< 0.5 radii); the wash family's lateral rim
  // pools 1.14-1.89x its core. And the cell border is empty.
  const c = (SPRITE_PX - 1) / 2;
  for (let v = 0; v < 8; v += 1) {
    const alpha = (x, y) => a.data[(y * a.width + v * SPRITE_PX + x) * 4 + 3];
    let coreSum = 0;
    let coreN = 0;
    let rimSum = 0;
    let rimN = 0;
    for (let y = 0; y < SPRITE_PX; y += 1) {
      for (let x = 0; x < SPRITE_PX; x += 1) {
        const rho = Math.hypot(x - c, y - c) / SPRITE_UNIT;
        if (rho < 0.5) { coreSum += alpha(x, y); coreN += 1; }
        else if (rho >= 0.75 && rho <= 0.95) { rimSum += alpha(x, y); rimN += 1; }
      }
    }
    const ratio = rimSum / rimN / (coreSum / coreN);
    assert.ok(ratio < 0.95, `variant ${v}: outline band / core = ${ratio.toFixed(3)}`);
    for (let i = 0; i < SPRITE_PX; i += 1) {
      assert.equal(alpha(i, 0), 0);
      assert.equal(alpha(0, i), 0);
    }
  }
});
