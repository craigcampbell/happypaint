// src/utils/paintMix.js: the "vivid" pigment mix (brushmix spec 10.1).
//
// The module is pure math (no DOM), so it runs here in plain Node. Its
// relative imports are extensionless, so the lab's resolve hook is registered
// before importing it (as test/bot-doodles.test.mjs does).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { register } from "node:module";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const pm = await import("../src/utils/paintMix.js");
const km = await import("../src/utils/pigment.js");
const { SRGB_TO_LINEAR, LINEAR_MIDPOINTS } = await import("../src/utils/srgbTables.js");
const { brushCatalog, paletteCatalog, normalizeInlineDab, getAuthoringDab, getStrokeDab } = await import("../src/utils/brushes.js");
const { paintMixProbe, PAINT_MIX_PROBE_DIGEST, PAINT_MIX_PROBE_N } = await import("../scripts/lab/paint-mix-probe.mjs");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// The frozen pre-switch dabs (captured at d2bcbcd, all "km") and the frozen
// vivid literals of the v3-vivid golden group. Read-only here; never refresh.
const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), "utf8"));
const NOV_DABS = readJson("../scripts/lab/golden-2026-11-dabs.json");
const VIVID_DABS = readJson("../scripts/lab/golden-2026-11-vivid-dabs.json");
// wclook: the washSoft Watercolor / Wet Wash presets (frozen with B2's wetBlend "over").
const WCLOOK_DABS = readJson("../scripts/lab/golden-wclook-dabs.json");
const WCLOOK_PRESETS = ["watercolor", "watercolor-wet"];
const TABLES_FILE = fileURLToPath(new URL("../src/utils/srgbTables.js", import.meta.url));
// SHA-256 of src/utils/srgbTables.js (LF line ends), pinned when the file was
// written (Node 22.17). The file is FROZEN data: if this fails, the tables
// changed and every saved vivid stroke would repaint. Restore the file; never
// update this constant.
const TABLES_SHA256 = "125430b8fdf851d5ac5b7ffdf238cecbae7ba0dd0f5b97b708f98bf60da10989";

// --- helpers ------------------------------------------------------------------

// Same deterministic generator as the digest probe (no Math.random).
const makeRng = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return s;
  };
};
const hexToRgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const rgbToHex = (rgb) => "#" + Array.from(rgb, (v) => v.toString(16).padStart(2, "0")).join("");
const parseRgbString = (str) => {
  const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(str);
  assert.ok(m, `not an rgb() string: ${str}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};
const isByte = (v) => Number.isInteger(v) && v >= 0 && v <= 255;
const toLinearPow = (x) => (x > 0.04045 ? Math.pow((x + 0.055) / 1.055, 2.4) : x / 12.92);
// The renderer's share -> K-M weight map (brushes.js kmShareToT, sqrt only).
const kmShareToT = (share) => {
  if (!(share > 0)) return 0;
  if (share >= 1) return 1;
  const a = Math.sqrt(share);
  return a / (a + Math.sqrt(1 - share));
};
const LAB_A = new Float64Array(3);
const LAB_B = new Float64Array(3);
const lch = (rgb) => {
  pm.byteToOklab(rgb[0], rgb[1], rgb[2], LAB_A);
  const C = Math.sqrt(LAB_A[1] * LAB_A[1] + LAB_A[2] * LAB_A[2]);
  let h = (Math.atan2(LAB_A[2], LAB_A[1]) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L: LAB_A[0], C, h };
};
const deltaE = (p, q) => {
  pm.byteToOklab(p[0], p[1], p[2], LAB_A);
  pm.byteToOklab(q[0], q[1], q[2], LAB_B);
  const dl = LAB_A[0] - LAB_B[0];
  const da = LAB_A[1] - LAB_B[1];
  const db = LAB_A[2] - LAB_B[2];
  return Math.sqrt(dl * dl + da * da + db * db);
};
const mixer = pm.makePairMixer(km);
// K-M alone through the same literal-table path (no vivid lift).
const KL_A = new Float64Array(km.LATENT_SIZE);
const KL_B = new Float64Array(km.LATENT_SIZE);
const KL_O = new Float64Array(km.LATENT_SIZE);
const KLIN = new Float64Array(3);
const kmTableMix = (a, b, t, out) => {
  pm.bytesToLatent(a[0], a[1], a[2], KL_A);
  pm.bytesToLatent(b[0], b[1], b[2], KL_B);
  km.mixLatent(KL_A, KL_B, t, KL_O);
  km.latentToLinear(KL_O, KLIN);
  out[0] = pm.linearToByte(KLIN[0]);
  out[1] = pm.linearToByte(KLIN[1]);
  out[2] = pm.linearToByte(KLIN[2]);
  return out;
};
// 20,000 deterministic pairs + shares, shared by items 4 and 5.
const PAIRS = (() => {
  const rnd = makeRng(12345);
  const pairs = [];
  for (let i = 0; i < 20000; i++) {
    const a = [rnd() & 255, rnd() & 255, rnd() & 255];
    const b = [rnd() & 255, rnd() & 255, rnd() & 255];
    pairs.push({ a, b, s: (rnd() % 1000) / 1000 });
  }
  return pairs;
})();

// --- 1. tables ----------------------------------------------------------------------

test("srgbTables.js is the frozen file (pinned SHA-256) and gen-srgb-tables --verify passes", () => {
  const text = fs.readFileSync(TABLES_FILE, "utf8").replace(/\r\n/g, "\n");
  assert.equal(createHash("sha256").update(text).digest("hex"), TABLES_SHA256, "src/utils/srgbTables.js changed: it is frozen data, restore it (never regenerate)");
  const verify = spawnSync(process.execPath, ["scripts/gen-srgb-tables.mjs", "--verify"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(verify.status, 0, `gen-srgb-tables --verify failed:\n${verify.stdout}${verify.stderr}`);
});

test("SRGB_TO_LINEAR: 256 strictly increasing entries within 1e-15 of the Math.pow curve", () => {
  assert.equal(SRGB_TO_LINEAR.length, 256);
  assert.equal(SRGB_TO_LINEAR[0], 0);
  assert.equal(SRGB_TO_LINEAR[255], 1);
  for (let i = 0; i < 256; i++) {
    if (i > 0) assert.ok(SRGB_TO_LINEAR[i] > SRGB_TO_LINEAR[i - 1], `entry ${i} not increasing`);
    const e = toLinearPow(i / 255);
    const rel = e === 0 ? Math.abs(SRGB_TO_LINEAR[i]) : Math.abs(SRGB_TO_LINEAR[i] - e) / e;
    assert.ok(rel <= 1e-15, `entry ${i} is ${rel} relative from Math.pow`);
  }
});

test("LINEAR_MIDPOINTS sit strictly between neighbors and linearToByte inverts the table", () => {
  assert.equal(LINEAR_MIDPOINTS.length, 255);
  for (let k = 0; k < 255; k++) {
    assert.ok(LINEAR_MIDPOINTS[k] > SRGB_TO_LINEAR[k] && LINEAR_MIDPOINTS[k] < SRGB_TO_LINEAR[k + 1], `midpoint ${k}`);
    const e = toLinearPow((k + 0.5) / 255);
    assert.ok(Math.abs(LINEAR_MIDPOINTS[k] - e) / e <= 1e-15, `midpoint ${k} vs Math.pow`);
  }
  for (let i = 0; i < 256; i++) assert.equal(pm.linearToByte(SRGB_TO_LINEAR[i]), i, `byte ${i}`);
  assert.equal(pm.linearToByte(-1), 0);
  assert.equal(pm.linearToByte(2), 255);
  assert.equal(pm.linearToByte(NaN), 0);
});

// The reviewed binary search linearToByte shipped as at first (e18653c). The
// bucketed start index must give the same byte for every input, or every
// vivid stroke would repaint.
function linearToByteBinary(x) {
  const MID = LINEAR_MIDPOINTS;
  if (!(x > MID[0])) return 0;
  if (x >= MID[254]) return 255;
  let lo = 0;
  let hi = 254;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (MID[m] <= x) lo = m;
    else hi = m;
  }
  return lo + 1;
}
function nextFloat(x, dir) {
  // the adjacent double toward +Infinity (dir 1) or -Infinity (dir -1); x finite, > 0
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, x);
  dv.setBigUint64(0, dv.getBigUint64(0) + BigInt(dir));
  return dv.getFloat64(0);
}

test("linearToByte equals the reviewed binary search everywhere (thresholds, bucket edges, their neighbors, 2M randoms)", () => {
  const xs = [0, -0, 5e-324, -5e-324, 1, -1, Infinity, -Infinity, NaN, 0.5, 1 - 2 ** -53];
  for (const m of LINEAR_MIDPOINTS) xs.push(m, nextFloat(m, 1), nextFloat(m, -1));
  for (const v of SRGB_TO_LINEAR) if (v > 0) xs.push(v, nextFloat(v, 1), nextFloat(v, -1));
  for (let j = 1; j <= 4096; j++) {
    const e = j / 4096;
    xs.push(e, nextFloat(e, 1), nextFloat(e, -1));
  }
  let s = 0x9e3779b9;
  for (let i = 0; i < 2000000; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    xs.push((s / 4294967296) * 1.02 - 0.01);
  }
  let bad = 0;
  let first = null;
  for (const x of xs) {
    const got = pm.linearToByte(x);
    const want = linearToByteBinary(x);
    if (got !== want) {
      bad += 1;
      if (first === null) first = `${x}: ${got} vs ${want}`;
    }
  }
  assert.equal(bad, 0, `first mismatch ${first}`);
});

// --- 2. cbrtD -------------------------------------------------------------------------

test("cbrtD matches Math.cbrt within 4.5e-16 and is exact where it must be", () => {
  const rnd = makeRng(777);
  let worst = 0;
  for (let i = 0; i < 100000; i++) {
    const x = ((rnd() / 4294967296) * 4 - 2) * (i % 7 === 0 ? 1e-3 : 1);
    const got = pm.cbrtD(x);
    const ref = Math.cbrt(x);
    const err = Math.abs(got - ref) / Math.max(1, Math.abs(ref));
    if (err > worst) worst = err;
    assert.equal(pm.cbrtD(-x), -got, `odd symmetry at ${x}`);
  }
  assert.ok(worst <= 4.5e-16, `worst scaled error ${worst}`);
  assert.equal(pm.cbrtD(0), 0);
  assert.equal(pm.cbrtD(8), 2);
  assert.equal(pm.cbrtD(0.125), 0.5);
  assert.equal(pm.cbrtD(-27), -3);
});

test("cbrtD returns 0 for Infinity, -Infinity, NaN and 1e300, and returns at all (worker, 1 s)", async () => {
  // The prototype looped forever on Infinity: run the calls in a worker and
  // time only the calls (the worker imports first, then waits for "go").
  const hooks = new URL("../scripts/lab/node-esm-hooks.mjs", import.meta.url).href;
  const mod = new URL("../src/utils/paintMix.js", import.meta.url).href;
  const source = `
    const { parentPort } = require("node:worker_threads");
    const { register } = require("node:module");
    register(${JSON.stringify(hooks)});
    import(${JSON.stringify(mod)}).then((pm) => {
      parentPort.once("message", () => {
        parentPort.postMessage([pm.cbrtD(Infinity), pm.cbrtD(-Infinity), pm.cbrtD(NaN), pm.cbrtD(1e300), pm.cbrtD(-1e300), pm.cbrtD(5e-324)]);
      });
      parentPort.postMessage("ready");
    });
  `;
  const worker = new Worker(source, { eval: true });
  try {
    const result = await new Promise((resolve, reject) => {
      let timer = null;
      worker.on("error", reject);
      worker.on("message", (msg) => {
        if (msg === "ready") {
          timer = setTimeout(() => reject(new Error("cbrtD did not return within 1 s")), 1000);
          worker.postMessage("go");
          return;
        }
        clearTimeout(timer);
        resolve(msg);
      });
    });
    assert.deepEqual(result, [0, 0, 0, 0, 0, 0]);
  } finally {
    await worker.terminate();
  }
});

// --- 3. identity ------------------------------------------------------------------------

test("a color mixed with its own statistics comes back exactly (5-step grid)", () => {
  const lat = new Float64Array(km.LATENT_SIZE);
  const lin = new Float64Array(3);
  const lab = new Float64Array(3);
  const out = [0, 0, 0];
  let worst = 0;
  for (let r = 0; r <= 255; r += 5) {
    for (let g = 0; g <= 255; g += 5) {
      for (let b = 0; b <= 255; b += 5) {
        pm.bytesToLatent(r, g, b, lat);
        km.latentToLinear(lat, lin);
        pm.byteToOklab(r, g, b, lab);
        pm.vividize(lin[0], lin[1], lin[2], lab[1], lab[2], Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]), out);
        worst = Math.max(worst, Math.abs(out[0] - r), Math.abs(out[1] - g), Math.abs(out[2] - b));
      }
    }
  }
  assert.equal(worst, 0);
});

// --- 4. pair mixer ----------------------------------------------------------------------

test("pair mixer: exact at share 0, share 1 and a === b; always integer bytes", () => {
  const out = [0, 0, 0];
  for (const { a, b, s } of PAIRS) {
    mixer(...a, ...b, 0, 0, out);
    assert.deepEqual(out, a);
    mixer(...a, ...b, 1, 1, out);
    assert.deepEqual(out, b);
    mixer(...a, ...a, 0.5, 0.5, out);
    assert.deepEqual(out, a);
    mixer(...a, ...b, s, kmShareToT(s), out);
    assert.ok(out.every(isByte), `bytes ${out} for ${a} + ${b} at ${s}`);
    mixer(...a, ...b, s, s, out);
    assert.ok(out.every(isByte), `bytes ${out} for ${a} + ${b} at ${s} (t = s)`);
  }
});

// --- 5. never grayer than K-M ----------------------------------------------------------------

test("vivid is never grayer than K-M, and an unlifted mix is exactly the K-M bytes", () => {
  const out = [0, 0, 0];
  const kmOut = [0, 0, 0];
  const la = new Float64Array(km.LATENT_SIZE);
  const lb = new Float64Array(km.LATENT_SIZE);
  const lo = new Float64Array(km.LATENT_SIZE);
  const lin = new Float64Array(3);
  const A = new Float64Array(3);
  const B = new Float64Array(3);
  let grayer = 0;
  let lifted = 0;
  let unliftedMismatch = 0;
  for (const { a, b, s } of PAIRS) {
    mixer(...a, ...b, s, s, out);
    km.mixRgbFloat(...a, ...b, s, kmOut);
    if (lch(out).C < lch(kmOut).C - 0.002) grayer += 1;
    // The same chain by hand, so the unlifted bytes can be compared with
    // latentToRgb of the very latent vividize saw.
    if (s > 0 && s < 1 && !(a[0] === b[0] && a[1] === b[1] && a[2] === b[2])) {
      pm.bytesToLatent(...a, la);
      pm.bytesToLatent(...b, lb);
      km.mixLatent(la, lb, s, lo);
      km.latentToLinear(lo, lin);
      pm.byteToOklab(...a, A);
      pm.byteToOklab(...b, B);
      const ca = Math.sqrt(A[1] * A[1] + A[2] * A[2]);
      const cb = Math.sqrt(B[1] * B[1] + B[2] * B[2]);
      const wasLifted = pm.vividize(lin[0], lin[1], lin[2], A[1] + (B[1] - A[1]) * s, A[2] + (B[2] - A[2]) * s, ca + (cb - ca) * s, out);
      lifted += wasLifted;
      if (!wasLifted) {
        const ref = km.latentToRgb(lo, [0, 0, 0]);
        if (ref[0] !== out[0] || ref[1] !== out[1] || ref[2] !== out[2]) unliftedMismatch += 1;
      }
    }
  }
  assert.equal(grayer, 0, `${grayer} vivid mixes lost more than 0.002 chroma against K-M`);
  assert.equal(unliftedMismatch, 0, `${unliftedMismatch} unlifted mixes differ from latentToRgb`);
  assert.ok(lifted > 2000 && lifted < 10000, `lifted ${lifted} of ${PAIRS.length}: the lift lost its teeth or runs everywhere`);
});

// --- 6. named pairs ---------------------------------------------------------------------------

test("named pairs at 50/50: blue + yellow stays K-M green, complementary pairs keep color", () => {
  const t = kmShareToT(0.5);
  const mix = (x, y) => {
    const out = [0, 0, 0];
    const lifted = mixer(...hexToRgb(x), ...hexToRgb(y), 0.5, t, out);
    return { out, lifted, hex: rgbToHex(out), ...lch(out) };
  };
  const kmHex = (x, y) => rgbToHex(kmTableMix(hexToRgb(x), hexToRgb(y), t, [0, 0, 0]));

  const by = mix("#1e88e5", "#fbd400");
  assert.equal(by.lifted, 0, "blue + yellow must not be lifted");
  assert.equal(by.hex, "#54b73e");
  assert.equal(kmHex("#1e88e5", "#fbd400"), "#54b73e");
  assert.equal(rgbToHex(km.mixRgbFloat(...hexToRgb("#1e88e5"), ...hexToRgb("#fbd400"), t, [0, 0, 0])), "#54b73e");

  const rb = mix("#e53935", "#1e88e5");
  assert.ok(rb.h >= 300 && rb.h <= 350 && rb.C >= 0.1, `red + blue ${rb.hex} h ${rb.h.toFixed(1)} C ${rb.C.toFixed(3)}`);
  const rg = mix("#e53935", "#2ecc71");
  assert.ok(rg.h >= 60 && rg.h <= 100 && rg.C >= 0.09, `red + green ${rg.hex} h ${rg.h.toFixed(1)} C ${rg.C.toFixed(3)}`);
  const pt = mix("#e84393", "#0e9c7c");
  assert.ok(pt.h >= 280 && pt.h <= 320 && pt.C >= 0.085, `pink + teal ${pt.hex} h ${pt.h.toFixed(1)} C ${pt.C.toFixed(3)}`);

  const rw = mix("#e53935", "#ffffff");
  assert.equal(rw.hex, kmHex("#e53935", "#ffffff"));
  assert.equal(rw.hex, "#fc7d79");
  // The spec's measured bytes (A1), as a tripwire for an accidental retune.
  assert.equal(rb.hex, "#7e3972");
  assert.equal(rg.hex, "#866400");
  assert.equal(pt.hex, "#6b5795");
});

// --- 7. pinned digest -------------------------------------------------------------------------

test("the vivid chain hashes to the pinned cross-engine digest", () => {
  const got = paintMixProbe({ km, pm }, PAINT_MIX_PROBE_N);
  assert.deepEqual(got, { ...PAINT_MIX_PROBE_DIGEST }, "a JS engine computes different vivid bits: report it, never update the constants");
});

// --- 8. tintKeepChroma ------------------------------------------------------------------------

test("tintKeepChroma keeps chroma, moves lightness by the sign, and is exact at 0", () => {
  assert.equal(pm.tintKeepChroma(229, 57, 53, 0), "rgb(229,57,53)");
  assert.equal(pm.tintKeepChroma(0, 0, 0, 0), "rgb(0,0,0)");
  const rnd = makeRng(4242);
  let kept = 0;
  let n = 0;
  let wrongWay = 0;
  for (let i = 0; i < 3000; i++) {
    const c = [rnd() & 255, rnd() & 255, rnd() & 255];
    const amount = ((rnd() % 1000) / 1000 - 0.5) * 0.56; // [-0.28, 0.28)
    const tinted = parseRgbString(pm.tintKeepChroma(c[0], c[1], c[2], amount));
    assert.ok(tinted.every(isByte));
    const base = lch(c);
    const after = lch(tinted);
    kept += after.C / Math.max(1e-6, base.C);
    n += 1;
    // Byte rounding can move L by a hair against a tiny amount.
    if ((after.L - base.L) * Math.sign(amount) < -0.004) wrongWay += 1;
    // The hoisted pair gives the same bits.
    pm.labOf(c[0], c[1], c[2]);
    assert.equal(pm.tintLab(amount), pm.tintKeepChroma(c[0], c[1], c[2], amount));
    assert.equal(pm.tintLab(0), pm.tintKeepChroma(c[0], c[1], c[2], 0));
  }
  assert.equal(wrongWay, 0, `${wrongWay} tints moved lightness against the amount`);
  const mean = kept / n;
  assert.ok(mean >= 0.95, `mean chroma kept ${mean.toFixed(3)} (expected >= 0.95)`);
});

// --- 11. hostile channels ---------------------------------------------------------------------

test("hostile channels clamp like K-M: 999 reads as 255, negatives and NaN as 0", () => {
  const a = pm.bytesToLatent(999, 0, 0, new Float64Array(km.LATENT_SIZE));
  const b = pm.bytesToLatent(255, 0, 0, new Float64Array(km.LATENT_SIZE));
  assert.deepEqual(Array.from(a), Array.from(b));
  const c = pm.byteToOklab(-5, NaN, 300.7, new Float64Array(3));
  const d = pm.byteToOklab(0, 0, 255, new Float64Array(3));
  assert.deepEqual(Array.from(c), Array.from(d));
  assert.equal(pm.tintKeepChroma(999, 0, 0, 0.2), pm.tintKeepChroma(255, 0, 0, 0.2));
  // A K-M latent built from a hostile color equals the shipped path's clamp.
  const ref = km.rgbToLatent(999, 0, 0, new Float64Array(km.LATENT_SIZE));
  for (let i = 0; i < km.LATENT_SIZE; i++) assert.ok(Math.abs(a[i] - ref[i]) <= 1e-12 * Math.max(1, Math.abs(ref[i])), `band ${i}`);
});

// --- 9. normalization (the one wire change) -----------------------------------------------------

test("normalizeInlineDab keeps \"vivid\" and \"km\", and blanks anything else", () => {
  const base = getAuthoringDab("oil").dab;
  assert.equal(normalizeInlineDab({ ...base, mixModel: "vivid" }).mixModel, "vivid");
  assert.equal(normalizeInlineDab({ ...base, mixModel: "km" }).mixModel, "km");
  for (const bad of ["VIVID", "km2", 42, "", null, undefined, ["vivid"], { toString: () => "vivid" }]) {
    assert.equal(normalizeInlineDab({ ...base, mixModel: bad }).mixModel, "", `mixModel ${String(bad)}`);
  }
  // A v3 op carries its own dab: a vivid op stays vivid on replay, a km op km.
  assert.equal(getStrokeDab({ v: 3, brush: "oil", dab: { ...base, mixModel: "vivid" } }).mixModel, "vivid");
  assert.equal(getStrokeDab({ v: 3, brush: "oil", dab: { ...base, mixModel: "km" } }).mixModel, "km");
  // Only mixModel differs: the rest of the dab normalizes the same.
  const a = normalizeInlineDab({ ...base, mixModel: "vivid" });
  const b = normalizeInlineDab({ ...base, mixModel: "km" });
  assert.deepEqual({ ...a, mixModel: "" }, { ...b, mixModel: "" });
});

// --- 10. presets (deploy B) --------------------------------------------------------------------

// Deploy B (brushmix spec 11, step 6): the seven mixing presets write "vivid";
// every other preset is exactly as it was (no mixModel at all). Old strokes
// keep their own "km" dab (getStrokeDab reads a v3 dab only from the op).
const VIVID_PRESETS = ["paint", "gouache", "watercolor", "watercolor-wet", "oil", "knife", "acrylic"];

test("presets: the seven mixing presets write \"vivid\", every other preset no mixModel", () => {
  for (const id of VIVID_PRESETS) {
    assert.equal(getAuthoringDab(id).dab.mixModel, "vivid", id);
  }
  // Every other catalog brush: a v3 preset has an empty mixModel, a v2 dab none.
  const others = brushCatalog.map((b) => b.id).filter((id) => !VIVID_PRESETS.includes(id));
  let v3Others = 0;
  for (const id of others) {
    const authoring = getAuthoringDab(id);
    if (!authoring || !authoring.dab) continue;
    if (authoring.version === 3) v3Others += 1;
    assert.ok(!authoring.dab.mixModel, `${id} must not mix (mixModel ${JSON.stringify(authoring.dab.mixModel)})`);
  }
  assert.ok(v3Others >= 4, `expected marker, pencil, crayon, glow among the v3 presets (got ${v3Others})`);
  // The only change against the frozen pre-switch dabs is mixModel (the two
  // washes moved on again with wclook: their own frozen literal below).
  for (const id of VIVID_PRESETS) {
    const frozen = NOV_DABS[id];
    if (!frozen || WCLOOK_PRESETS.includes(id)) continue; // NOV_DABS has no paint (it was never a "current" fixture brush)
    assert.deepEqual({ ...getAuthoringDab(id).dab, mixModel: "km" }, frozen, `${id}: only mixModel changed`);
  }
  // Every frozen vivid literal of the v3-vivid golden group equals the live preset.
  for (const id of VIVID_PRESETS) {
    if (WCLOOK_PRESETS.includes(id)) continue;
    assert.deepEqual(getAuthoringDab(id).dab, VIVID_DABS[id], `${id}: live preset vs golden-2026-11-vivid-dabs.json`);
  }
  // wclook: the washes are the v4-wclook literals, which carry B2's wetBlend
  // "over" (adding it to a live preset that already has it changes nothing).
  for (const id of WCLOOK_PRESETS) {
    assert.equal(getAuthoringDab(id).dab.mixModel, "vivid", id);
    assert.deepEqual(normalizeInlineDab({ ...getAuthoringDab(id).dab, wetBlend: "over" }), WCLOOK_DABS[id], `${id}: live preset vs golden-wclook-dabs.json`);
  }
});

test("presets: a fresh oil stroke's settings carry \"vivid\", an old km op stays km", () => {
  const live = getAuthoringDab("oil").dab;
  assert.equal(getStrokeDab({ v: 3, brush: "oil", dab: live }).mixModel, "vivid");
  assert.equal(getStrokeDab({ v: 3, brush: "oil", dab: NOV_DABS.oil }).mixModel, "km");
});

// --- 12. palette continuity --------------------------------------------------------------------

// Interior shares 1/500 .. 499/500, as the spec's review measured it
// (scratch review/palette-sweep.cjs: worst 0.067 on black pairs, where K-M
// gives the same). The endpoints are the exact inputs (test 4); the first
// step out of an exact black is K-M's own tinting-strength jump (black +
// white 0.129 in both), not the lift direction turning, which is what this
// gate is for (spec 6.3: the near-complement flip must not reach the palette).
test("palette continuity: no palette pair turns faster than K-M (or 0.05) between 1/500 shares", () => {
  const colors = [...new Set(paletteCatalog.flatMap((p) => p.colors).map((c) => c.toLowerCase()))];
  assert.equal(colors.length, 39, "paletteCatalog changed: re-check this gate's palette");
  const vOut = [0, 0, 0];
  const kOut = [0, 0, 0];
  let pairs = 0;
  let worstVivid = 0;
  let worstPair = "";
  const failures = [];
  for (let i = 0; i < colors.length; i++) {
    for (let j = i + 1; j < colors.length; j++) {
      const A = hexToRgb(colors[i]);
      const B = hexToRgb(colors[j]);
      let prevV = null;
      let prevK = null;
      let maxV = 0;
      let maxK = 0;
      for (let step = 1; step <= 499; step++) {
        const s = step / 500;
        const t = kmShareToT(s);
        mixer(...A, ...B, s, t, vOut);
        kmTableMix(A, B, t, kOut);
        if (prevV) {
          maxV = Math.max(maxV, deltaE(prevV, vOut));
          maxK = Math.max(maxK, deltaE(prevK, kOut));
        }
        prevV = [...vOut];
        prevK = [...kOut];
      }
      pairs += 1;
      if (maxV > worstVivid) {
        worstVivid = maxV;
        worstPair = `${colors[i]} + ${colors[j]}`;
      }
      if (maxV > Math.max(maxK, 0.05)) failures.push(`${colors[i]} + ${colors[j]}: vivid step ${maxV.toFixed(3)}, K-M ${maxK.toFixed(3)}`);
    }
  }
  assert.equal(pairs, 741);
  assert.deepEqual(failures, [], `worst vivid step ${worstVivid.toFixed(3)} (${worstPair})`);
});
