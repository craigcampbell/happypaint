// wetfix (wet Watercolor and Wet Wash, part A2: the engine), spec 10.1.
//
// The inline-dab field `wetBlend: "over"`: normalization, which strokes it
// applies to (isWetOverStroke) and the commit composite it picks. The floor
// and the thin-only granulation need a canvas, so the brush lab covers them
// (scenario `wetover`). The engine's relative imports are extensionless, so
// the lab's resolve hook is registered before importing it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { register } from "node:module";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const {
  brushCatalog,
  normalizeInlineDab,
  getAuthoringDab,
  getStrokeDab,
  getStrokeComposite,
  isWetOverStroke,
} = await import("../src/utils/brushes.js");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DARK = "#1e88e5";
const NEAR_WHITE = "#fafafa";

const settingsFor = (brushId, { color = DARK, wet = false, dab = null } = {}) => {
  const authoring = getAuthoringDab(brushId);
  const settings = { brush: brushId, color, size: 40, opacity: 1, variation: 0, seed: 7, v: authoring.version };
  settings.dab = dab ? { ...authoring.dab, ...dab } : authoring.dab;
  if (wet) settings.wet = true;
  return settings;
};

// --- 1. normalization ----------------------------------------------------------

test("normalizeInlineDab keeps wetBlend \"over\" and drops every other value without a key", () => {
  for (const id of ["watercolor", "watercolor-wet", "paint", "oil"]) {
    // B2: the wash presets carry the field; test the dab without it.
    const base = { ...getAuthoringDab(id).dab };
    delete base.wetBlend;
    assert.equal(normalizeInlineDab({ ...base, wetBlend: "over" }).wetBlend, "over", id);
    for (const bad of ["OVER", "source-over", true, 1, "", null, 0, "over ", ["over"], { over: true }]) {
      const out = normalizeInlineDab({ ...base, wetBlend: bad });
      assert.equal("wetBlend" in out, false, `${id} wetBlend ${JSON.stringify(bad)}`);
    }
    assert.equal("wetBlend" in normalizeInlineDab({ ...base }), false, `${id} absent`);
  }
});

test("the field changes no other key of the normalized dab", () => {
  for (const id of ["watercolor", "watercolor-wet"]) {
    const base = { ...getAuthoringDab(id).dab };
    delete base.wetBlend;
    const without = normalizeInlineDab({ ...base });
    const withField = normalizeInlineDab({ ...base, wetBlend: "over" });
    const { wetBlend, ...rest } = withField;
    assert.equal(wetBlend, "over");
    assert.deepEqual(rest, without, id);
    // getStrokeDab goes through the same normalization (the op path).
    assert.equal(getStrokeDab(settingsFor(id, { dab: { wetBlend: "over" } })).wetBlend, "over", id);
    assert.equal("wetBlend" in getStrokeDab(settingsFor(id, { dab: { wetBlend: "OVER" } })), false, id);
  }
});

// --- 2. (B2) exactly the two washes write the field -----------------------------

test("deploy B2: exactly Watercolor and Wet Wash carry wetBlend \"over\" (step 6)", () => {
  const washes = new Set(["watercolor", "watercolor-wet"]);
  for (const { id } of brushCatalog) {
    const authoring = getAuthoringDab(id);
    if (!authoring || !authoring.dab) continue;
    if (washes.has(id)) {
      assert.equal(authoring.dab.wetBlend, "over", id);
      assert.equal(getStrokeDab(settingsFor(id, { wet: true })).wetBlend, "over", id);
    } else {
      assert.equal("wetBlend" in authoring.dab, false, id);
      assert.equal("wetBlend" in (getStrokeDab(settingsFor(id, { wet: true })) || {}), false, id);
    }
  }
});

// The v4-wetover golden group's frozen literals are exactly what a B2 stroke
// will carry: today's normalized Watercolor / Wet Wash authoring dabs with the
// field added (normalizeInlineDab puts it after pickup). If a wash preset
// changes before B2, this fails: the literal stays frozen (never refresh it),
// so a new preset then needs its own appended golden group.
// wclook moved the wash presets on (the washSoft sprite, golden group
// v4-wclook, its own frozen literal), so the v4-wetover literal is now pinned
// to the deploy-B vivid literal it was captured from, and the live presets to
// golden-wclook-dabs.json (which already carries the field).
test("golden-wetover-dabs.json = the deploy-B wash dabs + wetBlend \"over\"; the live washes = golden-wclook-dabs.json", () => {
  const frozen = JSON.parse(fs.readFileSync(new URL("../scripts/lab/golden-wetover-dabs.json", import.meta.url), "utf8"));
  const vivid = JSON.parse(fs.readFileSync(new URL("../scripts/lab/golden-2026-11-vivid-dabs.json", import.meta.url), "utf8"));
  const wclook = JSON.parse(fs.readFileSync(new URL("../scripts/lab/golden-wclook-dabs.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(frozen), ["watercolor", "watercolor-wet"]);
  for (const id of Object.keys(frozen)) {
    const live = normalizeInlineDab({ ...getAuthoringDab(id).dab, wetBlend: "over" });
    assert.equal(JSON.stringify(live), JSON.stringify(wclook[id]), `${id}: live vs wclook`);
    const expected = normalizeInlineDab({ ...vivid[id], wetBlend: "over" });
    assert.equal(JSON.stringify(frozen[id]), JSON.stringify(expected), id);
    assert.equal(frozen[id].mixModel, "vivid", id);
    assert.equal(frozen[id].blend, "multiply", id);
  }
});

// --- 3. isWetOverStroke and the composite truth table ---------------------------

test("only a wet, dark stroke of a multiply dab with the field is wet-over, and only it changes the composite", () => {
  const rows = [];
  for (const brushId of ["watercolor", "watercolor-wet", "paint"]) {
    for (const color of [DARK, NEAR_WHITE]) {
      for (const wet of [false, true]) {
        for (const field of [false, true]) {
          const settings = settingsFor(brushId, { color, wet, dab: field ? { wetBlend: "over" } : null });
          const dab = getStrokeDab(settings);
          const multiplyDab = dab.blend === "multiply";
          // B2: the two wash presets carry the field themselves.
          const hasField = field || brushId === "watercolor" || brushId === "watercolor-wet";
          const expectOver = multiplyDab && color === DARK && wet && hasField;
          assert.equal(isWetOverStroke(settings, dab), expectOver, `${brushId} ${color} wet=${wet} field=${field}`);
          // Without the field the composite is today's: multiply for a dark
          // color on a multiply dab, source-over otherwise.
          const today = multiplyDab && color === DARK ? "multiply" : "source-over";
          const want = expectOver ? "source-over" : today;
          assert.equal(getStrokeComposite(settings, dab), want, `${brushId} ${color} wet=${wet} field=${field}`);
          // The default-argument path normalizes the same dab.
          assert.equal(getStrokeComposite(settings), want, `${brushId} ${color} wet=${wet} field=${field} (default dab)`);
          rows.push(expectOver);
        }
      }
    }
  }
  // B2: the two wash brushes' (dark, wet) rows flip, with or without an explicit field (2 x 2).
  assert.equal(rows.filter(Boolean).length, 4);
  assert.notEqual(getAuthoringDab("paint").dab.blend, "multiply"); // Paint: no multiply blend
});

test("isWetOverStroke fails closed on missing or odd input", () => {
  const dab = normalizeInlineDab({ ...getAuthoringDab("watercolor").dab, wetBlend: "over" });
  assert.equal(isWetOverStroke(null, dab), false);
  assert.equal(isWetOverStroke(undefined, dab), false);
  assert.equal(isWetOverStroke({ color: DARK, wet: true }, null), false);
  assert.equal(isWetOverStroke({ color: DARK, wet: true }, { ...dab, blend: "source-over" }), false);
  assert.equal(isWetOverStroke({ color: DARK, wet: true }, { ...dab, wetBlend: "OVER" }), false);
  assert.equal(isWetOverStroke({ color: DARK, wet: 0 }, dab), false);
  assert.equal(isWetOverStroke({ color: DARK, wet: true }, dab), true);
  // The luma guard is the composite's own (< 0.92); a hostile color string
  // parses the way getStrokeComposite parses it.
  assert.equal(isWetOverStroke({ color: "#ffffff", wet: true }, dab), false);
  assert.equal(isWetOverStroke({ color: "rgb(999,0,0)", wet: true }, dab), isWetOverStroke({ color: "#ff0000", wet: true }, dab));
});

// --- 5. guard: the dab path is not edited ---------------------------------------

// The guarded DAB-PATH regions of brushes.js and paintMix.js, joined, as they
// were at the base of wip/wetfix (cae8635, wip/brushmix-b = deploy B; equal to
// main's regions since deploy A). wetfix changes the pen-up only, so these
// bytes must not move. A later feature that edits the dab path on purpose
// re-pins this.
// Re-pinned by wclook (wip/wclook-sprite): tintedSlot stamps `spriteId` (the
// washSoft atlas for a wash dab carrying sprite "washSoft", the shape's own
// family otherwise) instead of `shape`; every other byte is unchanged.
// Was dc361870505c4d8b9fc2a7b52a6943d31e25f06fe039787a8b1e4c6f9197b9b6.
const DAB_PATH_SHA256 = "3e93e94f194cea8942b9dad5c1afd6854e955242dcb84c1bf920121acfa338c1";
const dabPathText = () => {
  let text = "";
  for (const rel of ["src/utils/brushes.js", "src/utils/paintMix.js"]) {
    const lines = fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8").replace(/\r\n/g, "\n").split("\n");
    let open = false;
    for (const line of lines) {
      if (/^\s*\/\/\s*DAB-PATH-BEGIN\b/.test(line)) open = true;
      else if (/^\s*\/\/\s*DAB-PATH-END\b/.test(line)) open = false;
      else if (open) text += `${line}\n`;
    }
    text += `--- ${rel}\n`;
  }
  return text;
};

test("brush-lab --guard: 0 forbidden, 0 warnings", () => {
  const r = spawnSync(process.execPath, ["scripts/brush-lab.mjs", "--guard"], { cwd: ROOT, encoding: "utf8" });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  assert.equal(r.status, 0, out);
  assert.match(out, /: 0 forbidden, 0 warning\(s\)/, out);
});

test("the guarded dab-path regions are byte-identical to the base", () => {
  const sha = createHash("sha256").update(dabPathText()).digest("hex");
  assert.equal(sha, DAB_PATH_SHA256);
});
