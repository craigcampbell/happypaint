// Emits scripts/lab/golden-ops.json, the FROZEN op fixture behind the golden
// pixel hash (`node scripts/brush-lab.mjs --golden`). Deterministic from
// FIXTURE_SEED, so `node scripts/lab/make-golden-ops.mjs --check` proves the
// committed JSON is byte-for-byte what this script emits.
//
// The JSON is the contract, not this script. Each group is replayed through
// opReplay.replayFrameOnto (the film-export / spectator consumer) onto a
// transparent 4000x2500 world canvas, and the per-group SHA-256 of the pixels
// (scripts/lab/golden.json) must not move while the engine changes underneath
//: "history is forever". The original v3 groups use the frozen authoring
// dabs captured in golden-stage2-dabs.json, just as saved rooms retain their
// inline dabs. New authoring presets belong in appended groups; they must
// never replace the ops and hashes that protect previously saved artwork.
//
// Ops mirror the wire exactly (App.jsx startStroke + flushStrokeNet):
//   - settings in startStroke's key order: brush, color, size, opacity,
//     variation, seed, [symmetry], [strength], [v], [smudgeMode], [dab], [wet];
//   - quarter-px points with 3-dp pressure, wire-level duplicate dedupe, a
//     stationary pressure-only update every 41 points (survives dedupe);
//   - ~7-point batches per op with the settings object on EVERY op (only
//     inline-stamp strokes send settings once), end:true on the last op, for
//     every 4th stroke as an empty end-only op, which a pen-up right after a
//     flush produces.
//
//   node scripts/lab/make-golden-ops.mjs            # (re)write golden-ops.json
//   node scripts/lab/make-golden-ops.mjs --check    # exit 1 if the file differs
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The engine's relative imports are extensionless (vite resolves them; Node
// doesn't), register the resolve hook BEFORE importing it.
register("./node-esm-hooks.mjs", import.meta.url);
const { brushCatalog, getAuthoringDab } = await import("../../src/utils/brushes.js");
const { normalizeSymmetry } = await import("../../src/utils/symmetry.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.join(HERE, "golden-ops.json");
const STAGE2_DABS = JSON.parse(fs.readFileSync(path.join(HERE, "golden-stage2-dabs.json"), "utf8"));
// The normalized authoring dabs of watercolor, Wet Wash, oil, knife, acrylic
// and gouache as they stood in November 2026 (main d2bcbcd), captured once and
// frozen: the september-paint and physics groups embed these, so a later
// preset change (brushmix moves the mixing presets to mixModel "vivid") can
// never rewrite those ops or move their hashes. Never refresh this file; a
// new preset gets a new appended group with its own frozen literal.
const NOV_DABS = JSON.parse(fs.readFileSync(path.join(HERE, "golden-2026-11-dabs.json"), "utf8"));
// brushmix: the seven mixing presets' normalized authoring dabs as they stood
// in November 2026 (all "km" then) with mixModel "vivid" written in place:
// frozen literals for the v3-vivid group, captured once before any preset
// wrote "vivid". Never refresh this file either.
const VIVID_DABS = JSON.parse(fs.readFileSync(path.join(HERE, "golden-2026-11-vivid-dabs.json"), "utf8"));
// wetfix: the Watercolor and Wet Wash authoring dabs as they stood at deploy B
// (mixModel "vivid") with wetBlend "over" added, normalized (the key lands
// after pickup): frozen literals for the v4-wetover group, captured before any
// preset wrote the field. Never refresh this file.
const WETOVER_DABS = JSON.parse(fs.readFileSync(path.join(HERE, "golden-wetover-dabs.json"), "utf8"));
// wclook: the Watercolor and Wet Wash dabs of the washSoft preset switch
// (sprite "washSoft", the retuned jitters / flow / spacing, and B2's wetBlend
// "over"), normalized: frozen literals for the v4-wclook group, captured
// before any preset wrote the sprite field. Re-frozen before the preset switch
// shipped: by the polish round, by wwedge's flow 0.11, and by wwedge round 4
// (Wet Wash edgePool 0.7). Never refresh it once the switch ships.
const WCLOOK_DABS = JSON.parse(fs.readFileSync(path.join(HERE, "golden-wclook-dabs.json"), "utf8"));

const FIXTURE_SEED = 0x5eed0001;
// The shared world canvas (layers.js CANVAS_WIDTH/HEIGHT). Hard-coded rather
// than imported: the fixture must not silently follow a future canvas resize.
const CANVAS = { width: 4000, height: 2500 };
const BATCH = 7; // points per draw op, the wire's ~40ms batches at pointer rate
const SIZES = [12, 40, 90];
const COLORS = { blue: "#2f6fd6", red: "#e04b2a", yellow: "#f9d423", mixBlue: "#1e88e5" };
// Legacy-path brushes: no `dab` (spray, eraser) plus the pre-Stage-2 history
// of the brushes that later grew one (no `v` → drawBrushSegment forever).
const LEGACY_BRUSHES = ["marker", "pencil", "crayon", "paint", "glow", "spray", "eraser"];

// Same mulberry32 as brushes.js, inlined so the fixture can never drift with
// the engine's copy.
function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(FIXTURE_SEED);
// startStroke: Math.floor(Math.random() * 2 ** 31), same range, fixed dice.
const nextSeed = () => Math.floor(rng() * 2 ** 31);

let strokeCounter = 0;
const nextStrokeId = (label) => `g${(strokeCounter += 1).toString(36).padStart(3, "0")}-${label}`;

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const q4 = (v) => Math.round(v * 4) / 4;
// The lab's pressure profile: 0.15 → 1 (at 55%) → 0.3.
const pressureAt = (t) => (t < 0.55 ? 0.15 + 0.85 * (t / 0.55) : 1 - 0.7 * ((t - 0.55) / 0.45));

// ---- Geometry -----------------------------------------------------------------
// Cell grid over the world canvas: cols x rows, `margin` px inset per cell.
const grid = (cols, rows, margin = 40) => {
  const cw = CANVAS.width / cols;
  const ch = CANVAS.height / rows;
  return (index) => ({
    x0: (index % cols) * cw + margin,
    y0: Math.floor(index / cols) * ch + margin,
    w: cw - margin * 2,
    h: ch - margin * 2,
  });
};

// S-curve across a cell (the lab's makeStroke): amplitude `amp` x cell height,
// `flip` mirrors it vertically so a second stroke crosses the first.
const sCurve = (box, { flip = false, count = 110, amp = 0.22, pressure = null } = {}) => {
  const points = [];
  const left = box.x0 + box.w * 0.06;
  const right = box.x0 + box.w * 0.94;
  const midY = box.y0 + box.h / 2;
  const a = box.h * amp;
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    points.push({
      x: left + (right - left) * t,
      y: midY + (flip ? -1 : 1) * a * Math.sin(t * Math.PI * 2),
      pressure: pressure == null ? pressureAt(t) : pressure,
    });
  }
  return points;
};

// Straight horizontal line at `y` across the cell (under-fields).
const flatLine = (box, y, { count = 40, pressure = 0.9 } = {}) => {
  const points = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    points.push({ x: box.x0 + box.w * (0.04 + 0.92 * t), y, pressure });
  }
  return points;
};

// The lab's mixPath: `along` = a gentle 3-lobe wave across the cell; otherwise
// a path that dives onto that wave, rides it for the middle 40%, then leaves -
// so wet pickup has a stretch of under-paint to drag.
const wavePath = (box, along, { count = 130, pressure = 0.75 } = {}) => {
  const points = [];
  const waveY = (t) => box.y0 + box.h * 0.5 + box.h * 0.08 * Math.sin(t * Math.PI * 3);
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const x = box.x0 + box.w * (0.08 + 0.84 * t);
    let y;
    if (along) {
      y = waveY(t);
    } else if (t < 0.3) {
      const u = t / 0.3;
      y = box.y0 + box.h * 0.86 + (waveY(0.3) - (box.y0 + box.h * 0.86)) * (u * u);
    } else if (t < 0.7) {
      y = waveY(t);
    } else {
      const u = (t - 0.7) / 0.3;
      y = waveY(0.7) + (box.y0 + box.h * 0.12 - waveY(0.7)) * (u * u);
    }
    points.push({ x, y, pressure });
  }
  return points;
};

// Long wave between two world points (overflow strokes).
const longWave = (from, to, { count = 400, amp = 120, lobes = 3 } = {}) => {
  const points = [];
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const off = amp * Math.sin(t * Math.PI * lobes);
    points.push({ x: from.x + dx * t + nx * off, y: from.y + dy * t + ny * off, pressure: pressureAt(t) });
  }
  return points;
};

// ---- Wire shaping ---------------------------------------------------------------
// What the studio actually puts on the wire (App.jsx drawBrushFromEvent):
// quarter-px coords, dedupe of a point that lands on the previous one with
// |Δpressure| < 0.01, a stationary pressure-only update every 41 points
// (Δp = 0.02 survives dedupe), and Stage 5 tilt: integer-degree tx/ty,
// attached only when nonzero, with a >= 10° lean change surviving the dedupe.
// (Tilt-less raw points produce byte-identical output to the pre-tilt rule,
// which is what keeps every pre-Stage-5 group frozen.)
const toWire = (raw) => {
  const out = [];
  let prev = null;
  raw.forEach((p, i) => {
    const nx = q4(p.x);
    const ny = q4(p.y);
    const pr = Math.round(clamp(p.pressure, 0, 1) * 1000) / 1000;
    const tx = Math.round(p.tx || 0);
    const ty = Math.round(p.ty || 0);
    if (!prev || prev.x !== nx || prev.y !== ny || Math.abs(prev.pressure - pr) >= 0.01 || Math.abs((prev.tx || 0) - tx) >= 10 || Math.abs((prev.ty || 0) - ty) >= 10) {
      prev = { x: nx, y: ny, pressure: pr };
      if (tx !== 0 || ty !== 0) {
        prev.tx = tx;
        prev.ty = ty;
      }
      out.push(prev);
    }
    if (i > 0 && i % 41 === 0) {
      const stationary = { x: prev.x, y: prev.y, pressure: Math.min(1, Math.round((prev.pressure + 0.02) * 1000) / 1000) };
      if (prev.tx != null || prev.ty != null) {
        // The app's stationary points carry whatever the pen reports.
        stationary.tx = prev.tx || 0;
        stationary.ty = prev.ty || 0;
      }
      prev = stationary;
      out.push(prev);
    }
  });
  return out;
};

// One stroke → its wire ops. Every 4th stroke ends with an empty end-only op.
const strokeOps = (label, settings, rawPoints) => {
  const points = toWire(rawPoints);
  const strokeId = nextStrokeId(label);
  const ops = [];
  for (let i = 0; i < points.length; i += BATCH) {
    ops.push({ kind: "draw", strokeId, points: points.slice(i, i + BATCH), settings });
  }
  if (strokeCounter % 4 === 0) {
    ops.push({ kind: "draw", strokeId, points: [], settings, end: true });
  } else {
    ops[ops.length - 1].end = true;
  }
  return ops;
};

// ---- Settings (startStroke's netSettings, key order preserved) --------------------
const legacySettings = (brush, { color, size, opacity = 1, variation = 0, seeded = true }) => {
  const settings = { brush, color, size, opacity, variation };
  if (seeded) settings.seed = nextSeed();
  return settings;
};

const v2Settings = (brush, { color, size, opacity = 1, symmetry = null }) => {
  const authoring = getAuthoringDab(brush);
  if (!authoring) throw new Error(`${brush} has no dab, not a v2 brush`);
  const settings = { brush, color, size, opacity, variation: 0, seed: nextSeed() };
  if (symmetry && symmetry.copies > 1) settings.symmetry = symmetry;
  settings.v = 2; // persisted v2 history resolves through the static catalog
  return settings;
};

// `frozen` = which frozen snapshot the inline dab comes from (Stage 2 by
// default). Never getAuthoringDab here: a group that follows the live presets
// changes the fixture the day a preset changes.
const v3Settings = (brush, { color, size, opacity = 1, wet = false, symmetry = null, frozen = STAGE2_DABS }) => {
  const authoring = { version: 3, dab: frozen[brush] };
  if (!authoring.dab) throw new Error(`${brush} has no frozen v3 dab in this snapshot`);
  const settings = { brush, color, size, opacity, variation: 0, seed: nextSeed() };
  if (symmetry && symmetry.copies > 1) settings.symmetry = symmetry;
  settings.v = 3;
  settings.dab = authoring.dab; // the normalized inline dab, as persisted
  if (wet) settings.wet = true;
  return settings;
};

// The inline dabs the studio embedded for v3 oil / acrylic when this fixture
// was first recorded (Stage 0), frozen LITERALS, byte-for-byte what those
// ops carry in golden-ops.json, NOT getAuthoringDab: Stage 2 replaced the
// oil / acrylic NATURAL_DABS entries (shape "loaded"), and the Stage-0 groups
// are exactly the persisted history that must keep replaying unchanged. Key
// order matters (the JSON is the contract).
const STAGE0_V3_DABS = {
  oil: { spacing: 0.065, minSize: 0.28, flow: 0.9, shape: "bristle", scatter: 0, rotJitter: 0, grain: 0, bristles: 12, stretch: 2.6, wetEdge: 0.12, impasto: 0.18, loaded: 1, load: 1.18, depletion: 0.018, reload: 0.004, tooth: 0.34, bristleMemory: 0.72, laneWobble: 0.14 },
  acrylic: { spacing: 0.075, minSize: 0.24, flow: 0.96, shape: "bristle", scatter: 0, rotJitter: 0, grain: 0, bristles: 9, stretch: 2, wetEdge: 0.04, impasto: 0.12, loaded: 1, load: 0.95, depletion: 0.03, reload: 0.002, tooth: 0.24, bristleMemory: 0.58, laneWobble: 0.09 },
};
const v3Stage0Settings = (brush, { color, size, opacity = 1, wet = false }) => {
  const dab = STAGE0_V3_DABS[brush];
  if (!dab) throw new Error(`${brush} has no frozen Stage-0 v3 dab`);
  const settings = { brush, color, size, opacity, variation: 0, seed: nextSeed() };
  settings.v = 3;
  settings.dab = dab;
  if (wet) settings.wet = true;
  return settings;
};

const smudgeSettings = ({ size, strength }) => ({
  brush: "smudge",
  color: "#000000",
  size,
  opacity: 1,
  variation: 0,
  seed: nextSeed(),
  strength,
});

// Goo ops exactly as startStroke puts them on the wire: v:3 + gooiness
// (opacity forced to 1, gooiness IS goo's strength).
const gooSettings = ({ size, gooiness }) => ({
  brush: "goo",
  color: COLORS.yellow,
  size,
  opacity: 1,
  variation: 0,
  seed: nextSeed(),
  gooiness,
  v: 3,
});
// ---- Groups ------------------------------------------------------------------------
// (a) Legacy draw ops (no `v`): the pre-Stage-2 history of every brush that
// went through drawBrushSegment. Unseeded = Math.random (never gates);
// seeded = pointRand (deterministic). Eraser rows first lay a marker field to
// cut through. NOTE the eraser branch never receives pointRand (opReplay /
// applyRemoteOp pass no `rand`), so a seeded eraser with variation > 0 still
// rolls Math.random, the seeded group pins eraser variation at 0.
const legacyGroup = (seeded) => {
  const ops = [];
  const cell = grid(SIZES.length, LEGACY_BRUSHES.length);
  LEGACY_BRUSHES.forEach((brush, row) => {
    SIZES.forEach((size, col) => {
      const box = cell(row * SIZES.length + col);
      if (brush === "eraser") {
        // Deterministic field either way (variation 0 → the one rand() roll
        // is multiplied by zero).
        const field = legacySettings("marker", { color: COLORS.blue, size: 160, variation: 0, seeded });
        ops.push(...strokeOps("field", field, flatLine(box, box.y0 + box.h / 2 - 70)));
        ops.push(...strokeOps("field", field, flatLine(box, box.y0 + box.h / 2 + 70)));
      }
      const variation = brush === "eraser" && seeded ? 0 : 0.3;
      const a = legacySettings(brush, { color: COLORS.blue, size, variation, seeded });
      const b = legacySettings(brush, { color: COLORS.red, size, opacity: 0.7, variation, seeded });
      ops.push(...strokeOps(`${brush}${size}a`, a, sCurve(box)));
      ops.push(...strokeOps(`${brush}${size}b`, b, sCurve(box, { flip: true })));
    });
  });
  return ops;
};

// (b) v2 for every catalog brush with a dab (oil/acrylic included, their
// pre-NATURAL_DABS history is v2 and resolves through brushCatalog).
const v2Group = () => {
  const brushes = brushCatalog.filter((b) => b.dab).map((b) => b.id);
  const ops = [];
  const cell = grid(SIZES.length, brushes.length);
  brushes.forEach((brush, row) => {
    SIZES.forEach((size, col) => {
      const box = cell(row * SIZES.length + col);
      ops.push(...strokeOps(`${brush}${size}a`, v2Settings(brush, { color: COLORS.blue, size }), sCurve(box)));
      ops.push(...strokeOps(`${brush}${size}b`, v2Settings(brush, { color: COLORS.red, size, opacity: 0.7 }), sCurve(box, { flip: true })));
    });
  });
  return ops;
};

// (c) Stage-0 v3 oil / acrylic with the inline dab embedded, dry, then wet
// over a v2 gouache under-layer (so pickup has paint to sample and drag).
const V3_BRUSHES = ["oil", "acrylic"];
const v3DryGroup = () => {
  const ops = [];
  const cell = grid(SIZES.length, V3_BRUSHES.length);
  V3_BRUSHES.forEach((brush, row) => {
    SIZES.forEach((size, col) => {
      const box = cell(row * SIZES.length + col);
      ops.push(...strokeOps(`${brush}${size}a`, v3Stage0Settings(brush, { color: COLORS.blue, size }), sCurve(box)));
      ops.push(...strokeOps(`${brush}${size}b`, v3Stage0Settings(brush, { color: COLORS.red, size, opacity: 0.7 }), sCurve(box, { flip: true })));
    });
  });
  return ops;
};
const v3WetGroup = () => {
  const ops = [];
  const cell = grid(SIZES.length, V3_BRUSHES.length);
  V3_BRUSHES.forEach((brush, row) => {
    SIZES.forEach((size, col) => {
      const box = cell(row * SIZES.length + col);
      const under = v2Settings("gouache", { color: COLORS.yellow, size: Math.max(48, size) });
      ops.push(...strokeOps(`under${size}`, under, wavePath(box, true)));
      ops.push(...strokeOps(`${brush}${size}wet`, v3Stage0Settings(brush, { color: COLORS.mixBlue, size, wet: true }), wavePath(box, false)));
    });
  });
  return ops;
};

// (d) Smudge over a hard red|blue field laid by fill-rect shape ops: the
// lab's back-and-forth passes at size 40 / strength 0.6, one diagonal with
// varying pressure, then a soft size-90 / strength-0.3 pass.
const smudgeGroup = () => {
  const boundary = 2000;
  const ops = [
    { kind: "shape", tool: "rect", start: { x: 600, y: 400 }, end: { x: boundary, y: 2100 }, opts: { color: COLORS.red, size: 8, opacity: 1, fillShape: true } },
    { kind: "shape", tool: "rect", start: { x: boundary, y: 400 }, end: { x: 3400, y: 2100 }, opts: { color: COLORS.mixBlue, size: 8, opacity: 1, fillShape: true } },
  ];
  const pass = (y, from, to, count = 120) => {
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      points.push({ x: from + (to - from) * t, y: y + 6 * Math.sin(t * Math.PI * 4), pressure: 0.7 });
    }
    return points;
  };
  const strong = smudgeSettings({ size: 40, strength: 0.6 });
  ops.push(...strokeOps("smudge1", strong, pass(700, boundary - 260, boundary + 260)));
  ops.push(...strokeOps("smudge2", strong, pass(900, boundary + 260, boundary - 260)));
  ops.push(...strokeOps("smudge3", strong, pass(1100, boundary - 260, boundary + 260)));
  ops.push(...strokeOps("smudge4", strong, pass(1300, boundary + 260, boundary - 260)));
  const diagonal = [];
  for (let i = 0; i < 200; i += 1) {
    const t = i / 199;
    diagonal.push({ x: boundary - 500 + 1000 * t, y: 1950 - 1400 * t, pressure: pressureAt(t) });
  }
  ops.push(...strokeOps("smudge5", strong, diagonal));
  ops.push(...strokeOps("smudge6", smudgeSettings({ size: 90, strength: 0.3 }), pass(1700, boundary - 400, boundary + 400, 200)));
  return ops;
};

// (e) Symmetry: quad (4 copies) marker + watercolor (commit passes per copy).
const symmetryQuadGroup = () => {
  const quad = normalizeSymmetry("quad");
  return [
    ...strokeOps("quadMarker", v2Settings("marker", { color: COLORS.blue, size: 40, symmetry: quad }), sCurve({ x0: 300, y0: 300, w: 1400, h: 700 })),
    ...strokeOps("quadWater", v2Settings("watercolor", { color: COLORS.red, size: 60, symmetry: quad }), sCurve({ x0: 500, y0: 900, w: 900, h: 260 }, { flip: true })),
  ];
};
// Radial 8 pins a consumer quirk: opReplay / applyRemoteOp cap concurrent
// buffers at 4 (MAX_STROKE_BUFFERS / REMOTE_BUFFER_CAP), and all 8 copies of
// one stroke are open at once, copies 5-8 fall to the legacy direct-segment
// path (no dabs, no commit passes) while the local studio buffers every copy.
const symmetryRadialGroup = () => {
  const radial = normalizeSymmetry({ mode: "radial", copies: 8 });
  return strokeOps("radialPaint", v2Settings("paint", { color: COLORS.blue, size: 32, symmetry: radial }), sCurve({ x0: 2200, y0: 400, w: 1000, h: 400 }));
};

// (f) Strokes spanning > 2200 px: the 2048² buffer cap overflows mid-stroke,
// banking a chunk (commit passes + opacity commit) and restarting the buffer
// with the renderer's walk state intact.
const overflowGroup = () => [
  ...strokeOps("overflowWater", v2Settings("watercolor", { color: COLORS.mixBlue, size: 40, opacity: 0.85 }), longWave({ x: 300, y: 400 }, { x: 3700, y: 1900 })),
  ...strokeOps("overflowOil", v3Stage0Settings("oil", { color: COLORS.red, size: 60 }), longWave({ x: 300, y: 2250 }, { x: 3700, y: 2250 }, { amp: 60, lobes: 5 })),
];

// (g) Shape ops (drawShape) and a text op (drawText): App.jsx shapeOpts /
// textOp field-for-field.
const shapesGroup = () => [
  { kind: "shape", tool: "line", start: { x: 300, y: 300 }, end: { x: 1500, y: 900 }, opts: { color: COLORS.blue, size: 14, opacity: 1, fillShape: false } },
  { kind: "shape", tool: "rect", start: { x: 1700, y: 300 }, end: { x: 2600, y: 900 }, opts: { color: COLORS.red, size: 10, opacity: 0.8, fillShape: false } },
  { kind: "shape", tool: "rect", start: { x: 2800, y: 300 }, end: { x: 3700, y: 900 }, opts: { color: COLORS.yellow, size: 10, opacity: 0.6, fillShape: true } },
  { kind: "shape", tool: "ellipse", start: { x: 300, y: 1200 }, end: { x: 1500, y: 2100 }, opts: { color: COLORS.mixBlue, size: 18, opacity: 1, fillShape: false } },
  { kind: "shape", tool: "ellipse", start: { x: 1700, y: 1200 }, end: { x: 2600, y: 2100 }, opts: { color: COLORS.red, size: 8, opacity: 0.9, fillShape: true } },
  { kind: "shape", tool: "line", start: { x: 2800, y: 2100 }, end: { x: 3700, y: 1200 }, opts: { color: "#111827", size: 1, opacity: 0.5, fillShape: false } },
];
const textGroup = () => [
  { kind: "text", point: { x: 400, y: 900 }, text: "Golden 0\nhistory is forever", opts: { color: "#111827", opacity: 0.9, fontSize: 220 } },
];

// ---- Stage 2 groups (appended AFTER the Stage-0 groups so their seeds and
// stroke ids are untouched) ----------------------------------------------------------
// (h) One v3 stroke pair per Stage-2 shape, the marker's multiply disc and
// every sprite family, with the inline dabs originally persisted at Stage 2.
const V3_STAGE2_BRUSHES = ["marker", "pencil", "crayon", "paint", "gouache", "watercolor", "oil", "acrylic", "glow"];
const v3SpritesGroup = () => {
  const ops = [];
  const cell = grid(SIZES.length, V3_STAGE2_BRUSHES.length);
  V3_STAGE2_BRUSHES.forEach((brush, row) => {
    SIZES.forEach((size, col) => {
      const box = cell(row * SIZES.length + col);
      ops.push(...strokeOps(`${brush}${size}a`, v3Settings(brush, { color: COLORS.blue, size }), sCurve(box)));
      ops.push(...strokeOps(`${brush}${size}b`, v3Settings(brush, { color: COLORS.red, size, opacity: 0.7 }), sCurve(box, { flip: true })));
    });
  });
  return ops;
};

// (i) Marker multiply: blue / yellow crossing (yellow over blue glazes dark
// green), a red one at 0.8 opacity through both, and a WHITE marker, the
// luma guard commits that one source-over (white multiplied would vanish).
const v3MarkerMultiplyGroup = () => {
  const box = { x0: 400, y0: 400, w: 3200, h: 1700 };
  return [
    ...strokeOps("mkBlue", v3Settings("marker", { color: COLORS.mixBlue, size: 70 }), sCurve(box)),
    ...strokeOps("mkYellow", v3Settings("marker", { color: COLORS.yellow, size: 70 }), sCurve(box, { flip: true })),
    ...strokeOps("mkRed", v3Settings("marker", { color: COLORS.red, size: 50, opacity: 0.8 }), flatLine(box, box.y0 + box.h / 2)),
    ...strokeOps("mkWhite", v3Settings("marker", { color: "#ffffff", size: 50 }), flatLine(box, box.y0 + box.h / 2 + 300)),
  ];
};

// (j) Watercolor glaze: dry yellow over blue (the multiply commit is the
// mixing), then wet blue over a v3 gouache under-layer (recorded in Stage 2
// with the legacy pickup lerp; Stage 3 moved it to the pigment mixer before
// anything shipped, the dab's own pickup 0.35 either way).
const v3WaterGlazeGroup = () => {
  const cell = grid(2, 1, 80);
  const dry = cell(0);
  const wet = cell(1);
  return [
    ...strokeOps("glazeBlue", v3Settings("watercolor", { color: COLORS.mixBlue, size: 70 }), wavePath(dry, true)),
    ...strokeOps("glazeYellow", v3Settings("watercolor", { color: COLORS.yellow, size: 70 }), wavePath(dry, false)),
    ...strokeOps("glazeUnder", v3Settings("gouache", { color: COLORS.yellow, size: 70 }), wavePath(wet, true)),
    ...strokeOps("glazeWet", v3Settings("watercolor", { color: COLORS.mixBlue, size: 70, wet: true }), wavePath(wet, false)),
  ];
};

// (k) Symmetry quad copy of a wash stroke: four buffers, each with its own
// bleed / wet-edge / granulation passes and multiply commit.
const v3SymmetryWashGroup = () => {
  const quad = normalizeSymmetry("quad");
  return strokeOps("quadWash", v3Settings("watercolor", { color: COLORS.red, size: 60, symmetry: quad }), sCurve({ x0: 500, y0: 900, w: 900, h: 260 }, { flip: true }));
};

// (l) Overflow-sized wash stroke (> 2048 px span): the buffer cap banks
// mid-stroke chunks, the passes run per chunk and the renderer's walked
// distance (startFlow) survives the restarts.
const v3OverflowWashGroup = () =>
  strokeOps("overflowWash", v3Settings("watercolor", { color: COLORS.mixBlue, size: 60, opacity: 0.9 }), longWave({ x: 300, y: 400 }, { x: 3700, y: 1900 }));

// ---- Stage 3 group ------------------------------------------------------------------
// (m) Pigment mixing: for each km brush (oil / acrylic / paint / gouache),
// a DRY blue stroke crossing a v3 gouache yellow under-layer (the dry `mix`
// samples the mix map), the same WET (pickup + drag), and CARRY RECOVERY -
// a wet stroke through a fill-rect blue patch that runs on over blank paper
// (the carried color must fade back to the brush color). Dabs embedded
// from the frozen golden-stage2-dabs.json, like every Stage-2 group.
const V3_KM_BRUSHES = ["oil", "acrylic", "paint", "gouache"];
const v3PigmentGroup = () => {
  const ops = [];
  const cell = grid(3, V3_KM_BRUSHES.length, 30);
  V3_KM_BRUSHES.forEach((brush, row) => {
    const dry = cell(row * 3);
    const wet = cell(row * 3 + 1);
    const recover = cell(row * 3 + 2);
    ops.push(...strokeOps(`km${brush}Under`, v3Settings("gouache", { color: COLORS.yellow, size: 56 }), wavePath(dry, true)));
    ops.push(...strokeOps(`km${brush}Dry`, v3Settings(brush, { color: COLORS.mixBlue, size: 40 }), wavePath(dry, false)));
    ops.push(...strokeOps(`km${brush}WetUnder`, v3Settings("gouache", { color: COLORS.yellow, size: 56 }), wavePath(wet, true)));
    ops.push(...strokeOps(`km${brush}Wet`, v3Settings(brush, { color: COLORS.mixBlue, size: 40, wet: true }), wavePath(wet, false)));
    // Recovery: patch over the left third of the cell, the stroke starts
    // just inside it and leaves ~700 px of paper to relax over.
    const patch = { x0: recover.x0 + recover.w * 0.05, x1: recover.x0 + recover.w * 0.33 };
    const y = recover.y0 + recover.h / 2;
    ops.push({ kind: "shape", tool: "rect", start: { x: Math.round(patch.x0), y: Math.round(y - 120) }, end: { x: Math.round(patch.x1), y: Math.round(y + 120) }, opts: { color: COLORS.mixBlue, size: 8, opacity: 1, fillShape: true } });
    ops.push(...strokeOps(`km${brush}Recover`, v3Settings(brush, { color: COLORS.yellow, size: 40, wet: true }), flatLine(recover, y, { count: 160, pressure: 0.75 })));
  });
  return ops;
};

// ---- Stage 4 group ------------------------------------------------------------------
// (n) v3 smudge (settings.v 3 + settings.smudgeMode, opacity 1 as startStroke
// forces it): "drag" and "blend" strokes across the fill-rect red|blue field
// with the lab's pressure ramp, a hard drag, blend circling on the boundary,
// a soft size-90 pass of each mode, a drag that starts inside the red field
// and runs onto blank paper (the carry fades), and one op with an UNKNOWN
// mode, which must render as drag. All replay through opReplay's buffered
// smudge path (makeStrokeEntryCore with the canvas as smudgeSource).
const v3SmudgeSettings = ({ size, strength, mode }) => ({
  brush: "smudge",
  color: "#000000",
  size,
  opacity: 1,
  variation: 0,
  seed: nextSeed(),
  strength,
  v: 3,
  smudgeMode: mode,
});
const v3SmudgeGroup = () => {
  const boundary = 2000;
  const ops = [
    { kind: "shape", tool: "rect", start: { x: 600, y: 400 }, end: { x: boundary, y: 2100 }, opts: { color: COLORS.red, size: 8, opacity: 1, fillShape: true } },
    { kind: "shape", tool: "rect", start: { x: boundary, y: 400 }, end: { x: 3400, y: 2100 }, opts: { color: COLORS.mixBlue, size: 8, opacity: 1, fillShape: true } },
  ];
  // A wobbling pass with the pressure ramp (the lab's 0.15 → 1 → 0.3).
  const pass = (y, from, to, count = 120) => {
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      points.push({ x: from + (to - from) * t, y: y + 6 * Math.sin(t * Math.PI * 4), pressure: pressureAt(t) });
    }
    return points;
  };
  const drag = v3SmudgeSettings({ size: 40, strength: 0.6, mode: "drag" });
  ops.push(...strokeOps("dragA", drag, pass(600, boundary - 260, boundary + 260)));
  ops.push(...strokeOps("dragB", drag, pass(800, boundary + 260, boundary - 260)));
  ops.push(...strokeOps("dragHard", v3SmudgeSettings({ size: 40, strength: 0.9, mode: "drag" }), pass(1000, boundary - 260, boundary + 260)));
  const diagonal = [];
  for (let i = 0; i < 200; i += 1) {
    const t = i / 199;
    diagonal.push({ x: boundary - 500 + 1000 * t, y: 1950 - 1400 * t, pressure: pressureAt(t) });
  }
  ops.push(...strokeOps("dragDiagonal", drag, diagonal));
  const blend = v3SmudgeSettings({ size: 40, strength: 0.6, mode: "blend" });
  ops.push(...strokeOps("blendA", blend, pass(1200, boundary - 260, boundary + 260)));
  ops.push(...strokeOps("blendB", blend, pass(1400, boundary + 260, boundary - 260)));
  // Three loops around a point on the boundary: repeated circling converges.
  const circle = [];
  for (let i = 0; i < 240; i += 1) {
    const a = (i / 240) * Math.PI * 6;
    circle.push({ x: boundary + 90 * Math.cos(a), y: 1650 + 90 * Math.sin(a), pressure: 0.75 });
  }
  ops.push(...strokeOps("blendCircle", v3SmudgeSettings({ size: 60, strength: 0.5, mode: "blend" }), circle));
  ops.push(...strokeOps("dragSoft", v3SmudgeSettings({ size: 90, strength: 0.3, mode: "drag" }), pass(1850, boundary - 400, boundary + 400, 200)));
  ops.push(...strokeOps("blendSoft", v3SmudgeSettings({ size: 90, strength: 0.3, mode: "blend" }), pass(2000, boundary + 400, boundary - 400, 200)));
  // Carry: from inside the red field (x 1000) out past its left edge (x 600)
  // and 500 px on over blank paper, the load fades to nothing.
  ops.push(...strokeOps("dragCarry", drag, pass(1300, 1000, 100, 160)));
  // Unknown mode: normalizeSmudgeSettings must read it as "drag" forever.
  ops.push(...strokeOps("dragUnknownMode", v3SmudgeSettings({ size: 40, strength: 0.6, mode: "wobble" }), pass(470, boundary - 260, boundary + 260)));
  return ops;
};

// New authoring presets are separate from persisted-history coverage. Append
// after every old group so their deterministic seeds and stroke ids stay put.
// (Recorded with the live presets; since November 2026 they read the frozen
// NOV_DABS snapshot, byte-identical to what was recorded.)
const v3SeptemberPaintGroup = () => {
  const brushes = ["watercolor", "watercolor-wet", "oil", "knife"];
  const cell = grid(SIZES.length, brushes.length);
  return brushes.flatMap((brush, row) => SIZES.flatMap((size, col) => {
    const box = cell(row * SIZES.length + col);
    return [
      ...strokeOps(`${brush}${size}newDry`, v3Settings(brush, { color: COLORS.blue, size, frozen: NOV_DABS }), sCurve(box)),
      ...strokeOps(`${brush}${size}newWet`, v3Settings(brush, { color: COLORS.yellow, size, wet: true, frozen: NOV_DABS }), sCurve(box, { flip: true })),
    ];
  }));
};

// ---- Stage 5 group --------------------------------------------------------------
// Brush physics (all dabs embed the November 2026 authoring presets, frozen
// in NOV_DABS, like the september group):
// - tilt: pen lean rides the wire as integer tx/ty, a lean ramp at a fixed
//   azimuth (oil, dry then wet over gouache) and a full twist (acrylic);
// - splay: the lab's pressure ramp works the bristle fan on the same strokes;
// - charge: a long watercolor stroke drains the reservoir mid-way (and spans
//   > 2048 px, so the buffer banks a chunk with the reservoir half-empty);
// - diffuse: wet-into-wet, dry watercolor swells and blooms over a gouache
//   under-layer, and a wet Wet Wash crosses a paint patch onto blank paper.
const v3PhysicsGroup = () => {
  const ops = [];
  const boxL0 = { x0: 160, y0: 140, w: 1700, h: 480 };
  const boxR0 = { x0: 2140, y0: 140, w: 1700, h: 480 };
  const boxL1 = { x0: 160, y0: 760, w: 1700, h: 480 };
  const boxR1 = { x0: 2140, y0: 760, w: 1700, h: 480 };
  // A lean ramp 0 -> leanTo degrees along the stroke at a fixed azimuth...
  const leanStroke = (points, leanTo = 50, azimuth = Math.PI / 3) =>
    points.map((p, i) => {
      const lean = (i / (points.length - 1)) * leanTo;
      return { ...p, tx: Math.round(lean * Math.cos(azimuth)), ty: Math.round(lean * Math.sin(azimuth)) };
    });
  // ...and a twist: constant lean, the azimuth sweeping azFrom -> azTo.
  const twistStroke = (points, lean = 45, azFrom = -Math.PI / 3, azTo = Math.PI / 3) =>
    points.map((p, i) => {
      const az = azFrom + (azTo - azFrom) * (i / (points.length - 1));
      return { ...p, tx: Math.round(lean * Math.cos(az)), ty: Math.round(lean * Math.sin(az)) };
    });
  // Oil: leaned flat brush, dry; then wet over a gouache wave (tilt + pickup).
  ops.push(...strokeOps("oilLeanDry", v3Settings("oil", { color: COLORS.blue, size: 40, frozen: NOV_DABS }), leanStroke(sCurve(boxL0))));
  ops.push(...strokeOps("oilLeanUnder", v3Settings("gouache", { color: COLORS.yellow, size: 56, frozen: NOV_DABS }), wavePath(boxR0, true)));
  ops.push(...strokeOps("oilLeanWet", v3Settings("oil", { color: COLORS.mixBlue, size: 40, wet: true, frozen: NOV_DABS }), leanStroke(wavePath(boxR0, false))));
  // Acrylic: the twist, constant lean, rotating azimuth (the splay follows
  // the pressure ramp of the S-curve too).
  ops.push(...strokeOps("acrylicTwist", v3Settings("acrylic", { color: COLORS.red, size: 48, frozen: NOV_DABS }), twistStroke(sCurve(boxL1))));
  // Watercolor, dry over a gouache wave: diffuse swells and blooms the dabs
  // that land on paint; off the wave the stroke stays tight. It is ALSO
  // leaned (a tilt ramp), so the wash pools downhill (Stage 6 `pool`).
  ops.push(...strokeOps("washDiffuseUnder", v3Settings("gouache", { color: COLORS.yellow, size: 56, frozen: NOV_DABS }), wavePath(boxR1, true)));
  ops.push(...strokeOps("washDiffuse", v3Settings("watercolor", { color: COLORS.mixBlue, size: 44, frozen: NOV_DABS }), leanStroke(wavePath(boxR1, false))));
  // A long watercolor stroke (past the 2048^2 buffer cap): the reservoir
  // drains to dry mid-stroke, and the banked chunks bleed by what was left.
  ops.push(...strokeOps("washCharge", v3Settings("watercolor", { color: COLORS.mixBlue, size: 44, opacity: 0.9, frozen: NOV_DABS }), longWave({ x: 240, y: 1500 }, { x: 3760, y: 1980 }, { count: 280, amp: 110, lobes: 3 })));
  // Wet Wash through a paint patch onto blank paper: km pickup + diffuse +
  // the bigger reservoir all at once.
  ops.push({ kind: "shape", tool: "rect", start: { x: 1000, y: 2080 }, end: { x: 2000, y: 2400 }, opts: { color: COLORS.blue, size: 8, opacity: 1, fillShape: true } });
  ops.push(...strokeOps("wetWashPatch", v3Settings("watercolor-wet", { color: COLORS.yellow, size: 56, wet: true, frozen: NOV_DABS }), flatLine({ x0: 300, y0: 2040, w: 3400, h: 420 }, 2240, { count: 200, pressure: 0.75 })));
  return ops;
};

// ---- Stage 6 group: gooey finger paint ------------------------------------------
// A red|blue field, thick + runny goo passes across the boundary (displacement
// smears it, the yellow pigment lays on top), and a goo stroke that leaves the
// field onto blank paper (the carried paint thins out). Deterministic: goo has
// no dice, it is a pure function of the points + the sampled layer 0.
const v3GooGroup = () => {
  const boundary = 2000;
  const ops = [
    { kind: "shape", tool: "rect", start: { x: 600, y: 400 }, end: { x: boundary, y: 2100 }, opts: { color: COLORS.red, size: 8, opacity: 1, fillShape: true } },
    { kind: "shape", tool: "rect", start: { x: boundary, y: 400 }, end: { x: 3400, y: 2100 }, opts: { color: COLORS.mixBlue, size: 8, opacity: 1, fillShape: true } },
  ];
  const pass = (y, from, to, count = 120) => {
    const points = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      points.push({ x: from + (to - from) * t, y: y + 6 * Math.sin(t * Math.PI * 4), pressure: 0.7 });
    }
    return points;
  };
  ops.push(...strokeOps("gooThick", gooSettings({ size: 48, gooiness: 0.85 }), pass(700, boundary - 260, boundary + 260)));
  ops.push(...strokeOps("gooRunny", gooSettings({ size: 48, gooiness: 0.15 }), pass(1100, boundary + 260, boundary - 260)));
  // Carry: from inside the red field out past its left edge onto blank paper.
  ops.push(...strokeOps("gooCarry", gooSettings({ size: 48, gooiness: 0.5 }), pass(1500, 1000, 100, 160)));
  return ops;
};

// ---- brushmix group -------------------------------------------------------------
// (v) Vivid pigment mixing (mixModel "vivid", paintMix.js), every dab from the
// frozen VIVID_DABS literals. For each of the seven mixing presets: a DRY red
// stroke over a blue v3 gouache under-layer, the same WET, and a wet CARRY
// RECOVERY, red through a fill-rect blue patch onto blank paper (the lift
// and the relax-and-snap back to the exact brush color). Plus an oil SCRUB:
// six alternating red and blue strokes back and forth over one band, the
// owner's case (km went 100% gray there after two strokes).
const VIVID_BRUSHES = ["paint", "gouache", "watercolor", "watercolor-wet", "oil", "knife", "acrylic"];
const VIVID_RED = "#e53935";
const VIVID_BLUE = "#1e88e5";
const v3VividGroup = () => {
  const ops = [];
  const cell = grid(4, VIVID_BRUSHES.length, 24);
  VIVID_BRUSHES.forEach((brush, row) => {
    const dry = cell(row * 4);
    const wet = cell(row * 4 + 1);
    const recover = cell(row * 4 + 2);
    ops.push(...strokeOps(`vv${brush}Under`, v3Settings("gouache", { color: VIVID_BLUE, size: 56, frozen: VIVID_DABS }), wavePath(dry, true)));
    ops.push(...strokeOps(`vv${brush}Dry`, v3Settings(brush, { color: VIVID_RED, size: 40, frozen: VIVID_DABS }), wavePath(dry, false)));
    ops.push(...strokeOps(`vv${brush}WetUnder`, v3Settings("gouache", { color: VIVID_BLUE, size: 56, frozen: VIVID_DABS }), wavePath(wet, true)));
    ops.push(...strokeOps(`vv${brush}Wet`, v3Settings(brush, { color: VIVID_RED, size: 40, wet: true, frozen: VIVID_DABS }), wavePath(wet, false)));
    const patch = { x0: recover.x0 + recover.w * 0.05, x1: recover.x0 + recover.w * 0.4 };
    const y = recover.y0 + recover.h / 2;
    ops.push({ kind: "shape", tool: "rect", start: { x: Math.round(patch.x0), y: Math.round(y - 90) }, end: { x: Math.round(patch.x1), y: Math.round(y + 90) }, opts: { color: VIVID_BLUE, size: 8, opacity: 1, fillShape: true } });
    ops.push(...strokeOps(`vv${brush}Recover`, v3Settings(brush, { color: VIVID_RED, size: 40, wet: true, frozen: VIVID_DABS }), flatLine(recover, y, { count: 160, pressure: 0.75 })));
  });
  // Oil scrub in the oil row's fourth cell.
  const scrub = cell(VIVID_BRUSHES.indexOf("oil") * 4 + 3);
  for (let k = 0; k < 6; k += 1) {
    const points = [];
    for (let i = 0; i < 150; i += 1) {
      const t = i / 149;
      const u = (t * 3) % 2;
      const xx = u < 1 ? u : 2 - u;
      points.push({
        x: scrub.x0 + scrub.w * (0.1 + 0.8 * (k % 2 ? 1 - xx : xx)),
        y: scrub.y0 + scrub.h * 0.5 + 8 * Math.sin(t * 17 + k),
        pressure: 0.8,
      });
    }
    ops.push(...strokeOps(`vvScrub${k}`, v3Settings("oil", { color: k % 2 ? VIVID_BLUE : VIVID_RED, size: 40, frozen: VIVID_DABS }), points));
  }
  return ops;
};

// ---- wetfix group --------------------------------------------------------------
// (w) wetBlend "over" (wet Watercolor and Wet Wash commit source-over with
// thin-only granulation and the lightness floor), every dab from the frozen
// WETOVER_DABS literals. For each wash, WET: (a) 16 strokes cycling eight
// colors over one region, (b) a 10-stroke red/blue scrub, (c) a yellow stroke
// over a fill-rect navy patch, (d) a 3 px black fill-rect line under two
// yellow passes, (e) a navy under-wash of the same brush at opacity 0.3 (dry)
// under a yellow wash at 0.86; and (f) (a) and (b) DRY, where the field must
// change nothing.
const WETOVER_BRUSHES = ["watercolor", "watercolor-wet"];
const WETOVER_MANY = ["#e53935", "#fbd400", "#1e88e5", "#2ecc71", "#8e44ad", "#e67e22", "#e84393", "#0e9c7c"];
const WETOVER_RED = "#e53935";
const WETOVER_BLUE = "#1e88e5";
const WETOVER_YELLOW = "#fbd400";
const WETOVER_NAVY = "#1b2a49";
const v4WetoverGroup = () => {
  const ops = [];
  const cell = grid(4, 4, 24);
  const wash = (brush, extra) => v3Settings(brush, { size: 40, frozen: WETOVER_DABS, ...extra });
  const many = (brush, box, wet, tag) => {
    for (let k = 0; k < 16; k += 1) {
      const points = [];
      const dir = k % 2 ? -1 : 1;
      const off = (((k * 37) % 9) - 4) * (box.h * 0.025);
      for (let i = 0; i < 70; i += 1) {
        const t = i / 69;
        points.push({
          x: box.x0 + box.w * (dir > 0 ? 0.06 + 0.88 * t : 0.94 - 0.88 * t),
          y: box.y0 + box.h * 0.5 + off + box.h * 0.12 * Math.sin(t * Math.PI * (2 + (k % 3)) + k * 0.9),
          pressure: 0.8,
        });
      }
      ops.push(...strokeOps(`wo${tag}Many${k}`, wash(brush, { color: WETOVER_MANY[k % WETOVER_MANY.length], wet }), points));
    }
  };
  const scrub = (brush, box, wet, tag) => {
    for (let k = 0; k < 10; k += 1) {
      const points = [];
      for (let i = 0; i < 90; i += 1) {
        const t = i / 89;
        const u = (t * 3) % 2;
        const xx = u < 1 ? u : 2 - u;
        points.push({ x: box.x0 + box.w * (0.12 + 0.76 * (k % 2 ? 1 - xx : xx)), y: box.y0 + box.h * 0.5 + 7 * Math.sin(t * 17 + k), pressure: 0.8 });
      }
      ops.push(...strokeOps(`wo${tag}Scrub${k}`, wash(brush, { color: k % 2 ? WETOVER_BLUE : WETOVER_RED, wet }), points));
    }
  };
  const rect = (x0, y0, x1, y1, color) => ({ kind: "shape", tool: "rect", start: { x: Math.round(x0), y: Math.round(y0) }, end: { x: Math.round(x1), y: Math.round(y1) }, opts: { color, size: 8, opacity: 1, fillShape: true } });
  WETOVER_BRUSHES.forEach((brush, b) => {
    const at = (i) => cell(b * 8 + i);
    const tag = b ? "Wash" : "Water";
    many(brush, at(0), true, `${tag}Wet`);
    scrub(brush, at(1), true, `${tag}Wet`);
    // (c) yellow over a navy patch.
    const patch = at(2);
    const py = patch.y0 + patch.h / 2;
    ops.push(rect(patch.x0 + patch.w * 0.25, py - 80, patch.x0 + patch.w * 0.75, py + 80, WETOVER_NAVY));
    ops.push(...strokeOps(`wo${tag}Patch`, wash(brush, { color: WETOVER_YELLOW, wet: true }), flatLine(patch, py, { count: 70, pressure: 0.8 })));
    // (d) a 3 px black line under two yellow passes, back and forth.
    const line = at(3);
    const ly = line.y0 + line.h / 2;
    const lx = Math.round(line.x0 + line.w / 2);
    ops.push(rect(lx, line.y0 + 20, lx + 3, line.y0 + line.h - 20, "#111111"));
    for (let p = 0; p < 2; p += 1) {
      const pass = flatLine(line, ly, { count: 70, pressure: 0.8 });
      ops.push(...strokeOps(`wo${tag}Line${p}`, wash(brush, { color: WETOVER_YELLOW, wet: true }), p % 2 ? pass.reverse() : pass));
    }
    // (e) a thin (0.3) dry navy under-wash, then a yellow wet wash at 0.86.
    const thin = at(4);
    const ty = thin.y0 + thin.h / 2;
    ops.push(...strokeOps(`wo${tag}Thin`, wash(brush, { color: WETOVER_NAVY, opacity: 0.3 }), flatLine(thin, ty, { count: 70, pressure: 0.8 })));
    ops.push(...strokeOps(`wo${tag}OverThin`, wash(brush, { color: WETOVER_YELLOW, opacity: 0.86, wet: true }), flatLine(thin, ty + 4, { count: 70, pressure: 0.8 })));
    // (f) the same many and scrub, dry.
    many(brush, at(5), false, `${tag}Dry`);
    scrub(brush, at(6), false, `${tag}Dry`);
  });
  return ops;
};

// ---- wclook group --------------------------------------------------------------
// The rimless washSoft wash sprite, every dab from the frozen WCLOOK_DABS
// literals. For each wash: dry blue S-curves with a red @0.7 crossing at sizes
// 12 / 40 / 90; a straight pink line (the owner's ring case); a light-touch
// line at pressure 0.35 (drybrush tooth variants); a long line that runs the
// reservoir dry; and wet: yellow over a fill-rect navy patch (wet-over commit,
// diffuse blooms of the washSoft cell) and a red / blue wet crossing.
const v4WclookGroup = () => {
  const ops = [];
  const cell = grid(4, 4, 24);
  const wash = (brush, extra) => v3Settings(brush, { frozen: WCLOOK_DABS, ...extra });
  const rect = (x0, y0, x1, y1, color) => ({ kind: "shape", tool: "rect", start: { x: Math.round(x0), y: Math.round(y0) }, end: { x: Math.round(x1), y: Math.round(y1) }, opts: { color, size: 8, opacity: 1, fillShape: true } });
  ["watercolor", "watercolor-wet"].forEach((brush, b) => {
    const at = (i) => cell(b * 8 + i);
    const tag = b ? "Wash" : "Water";
    SIZES.forEach((size, k) => {
      const box = at(k);
      ops.push(...strokeOps(`wc${tag}Blue${size}`, wash(brush, { color: COLORS.blue, size }), sCurve(box)));
      ops.push(...strokeOps(`wc${tag}Red${size}`, wash(brush, { color: COLORS.red, size, opacity: 0.7 }), sCurve(box, { flip: true })));
    });
    const lines = at(3);
    ops.push(...strokeOps(`wc${tag}Pink`, wash(brush, { color: "#e8a0a8", size: 30 }), flatLine(lines, lines.y0 + lines.h * 0.3, { count: 90, pressure: 0.75 })));
    ops.push(...strokeOps(`wc${tag}Light`, wash(brush, { color: "#d4901c", size: 40 }), flatLine(lines, lines.y0 + lines.h * 0.7, { count: 90, pressure: 0.35 })));
    const long = at(4);
    const longLine = [];
    for (let i = 0; i < 160; i += 1) {
      const t = i / 159;
      const u = (t * 4) % 2;
      longLine.push({ x: long.x0 + long.w * (0.06 + 0.88 * (u < 1 ? u : 2 - u)), y: long.y0 + long.h * (0.15 + 0.7 * t), pressure: 0.8 });
    }
    ops.push(...strokeOps(`wc${tag}Long`, wash(brush, { color: "#d9b98c", size: 24 }), longLine));
    const patch = at(5);
    const py = patch.y0 + patch.h / 2;
    ops.push(rect(patch.x0 + patch.w * 0.25, py - 80, patch.x0 + patch.w * 0.75, py + 80, "#1b2a49"));
    ops.push(...strokeOps(`wc${tag}Patch`, wash(brush, { color: COLORS.yellow, size: 40, wet: true }), flatLine(patch, py, { count: 70, pressure: 0.8 })));
    const wet = at(6);
    ops.push(...strokeOps(`wc${tag}WetRed`, wash(brush, { color: COLORS.red, size: 40, wet: true }), sCurve(wet)));
    ops.push(...strokeOps(`wc${tag}WetBlue`, wash(brush, { color: COLORS.mixBlue, size: 40, wet: true }), sCurve(wet, { flip: true })));
  });
  // wwedge: two Wet Wash strokes down the free right-hand column (cells 7 to
  // 15), each taller than a 2048 px buffer with its pad, so they bank overflow
  // chunks: a size-90 meander (its edge pool's band of the whole stroke, laid
  // across the chunks at the final commit), and a size-70 stroke colouring in
  // back and forth, rows 50 px apart (past two chunks: no band at all).
  const top = cell(7);
  const bottom = cell(15);
  const seam = [];
  for (let i = 0; i < 240; i += 1) {
    const t = i / 239;
    seam.push({ x: top.x0 + top.w * (0.75 + 0.18 * Math.sin(t * Math.PI * 3)), y: top.y0 + (bottom.y0 + bottom.h - top.y0) * t, pressure: 0.85 });
  }
  ops.push(...strokeOps("wcWashSeam", wash("watercolor-wet", { color: "#3f8f6a", size: 90 }), seam));
  const scrub = [];
  for (let row = 0, y = top.y0 + 40; y <= bottom.y0 + bottom.h - 40; row += 1, y += 50) {
    for (let i = 0; i <= 38; i += 1) {
      const u = row % 2 ? 1 - i / 38 : i / 38;
      scrub.push({ x: top.x0 + top.w * (0.06 + 0.38 * u), y, pressure: 0.75 });
    }
  }
  ops.push(...strokeOps("wcWashScrub", wash("watercolor-wet", { color: COLORS.mixBlue, size: 70 }), scrub));
  return ops;
};

// ---- Assemble ------------------------------------------------------------------------
// Group notes are fixture text: golden-ops.json embeds them and golden.json
// pins that file's hash, so a note is frozen once its group is recorded. Two
// notes keep the dash the committed fixture carries (written as \u2014),
// because the 2026-10-02 dash pass edited them here without regenerating
// the fixture, which left --check failing.
const groups = [
  {
    name: "legacy-unseeded",
    deterministic: false,
    note: "no `v`, no seed → drawBrushSegment rolls Math.random; hashed for information only, never gates",
    ops: legacyGroup(false),
  },
  { name: "legacy-seeded", deterministic: true, note: "no `v`, seeded → pointRand; eraser variation 0 (its branch never gets a rand)", ops: legacyGroup(true) },
  { name: "v2-catalog", deterministic: true, note: "v:2 for every brush with a catalog dab, sizes 12/40/90, blue @1 + red @0.7 crossing", ops: v2Group() },
  { name: "v3-natural-dry", deterministic: true, note: "v:3 oil/acrylic with the inline dab embedded, dry", ops: v3DryGroup() },
  { name: "v3-natural-wet", deterministic: true, note: "v:3 oil/acrylic wet:true riding a v2 gouache under-layer (mix-map pickup)", ops: v3WetGroup() },
  { name: "smudge-legacy", deterministic: true, note: "brush smudge (no `v`, strength 0.6 / 0.3) over a fill-rect red|blue field", ops: smudgeGroup() },
  { name: "symmetry-quad", deterministic: true, note: "settings.symmetry quad (4 copies): marker + watercolor", ops: symmetryQuadGroup() },
  { name: "symmetry-radial8", deterministic: true, note: "radial 8 copies: pins the 4-buffer cap quirk (copies 5-8 replay on the legacy segment path)", ops: symmetryRadialGroup() },
  { name: "overflow", deterministic: true, note: "strokes spanning > 2200 px so the 2048² buffer cap banks mid-stroke chunks", ops: overflowGroup() },
  { name: "shapes", deterministic: true, note: "drawShape line / rect / ellipse, stroked and filled", ops: shapesGroup() },
  { name: "text", deterministic: true, machineBound: true, note: "drawText with system-ui \u2014 stable per machine, differs across OS font stacks", ops: textGroup() },
  // Stage 2 (appended; Stage-0 groups above are untouched).
  { name: "v3-sprites", deterministic: true, note: "Stage 2: v:3 marker/pencil/crayon/paint/gouache/watercolor/oil/acrylic/glow with the inline dab embedded, sizes 12/40/90, blue @1 + red @0.7 crossing", ops: v3SpritesGroup() },
  { name: "v3-marker-multiply", deterministic: true, note: "v:3 marker (blend multiply): blue x yellow crossing, red @0.8 through both, white (luma guard → source-over)", ops: v3MarkerMultiplyGroup() },
  { name: "v3-water-glaze", deterministic: true, note: "v:3 watercolor: dry yellow over blue (multiply glaze) + wet blue over a v3 gouache under-layer (pickup 0.35)", ops: v3WaterGlazeGroup() },
  { name: "v3-symmetry-wash", deterministic: true, note: "settings.symmetry quad (4 copies) of a v:3 watercolor stroke", ops: v3SymmetryWashGroup() },
  { name: "v3-overflow-wash", deterministic: true, note: "v:3 watercolor spanning > 2200 px so the 2048² buffer cap banks mid-stroke chunks", ops: v3OverflowWashGroup() },
  // Stage 3 (appended).
  { name: "v3-pigment", deterministic: true, note: "Stage 3: v:3 oil/acrylic/paint/gouache (mixModel km) dry + wet across a v3 gouache under-layer, and a wet carry-recovery stroke through a fill-rect patch onto blank paper", ops: v3PigmentGroup() },
  // Stage 4 (appended).
  { name: "v3-smudge", deterministic: true, note: "Stage 4: v:3 smudge drag / blend (pressure ramp, hard, soft size 90, blend circling, an unknown mode → drag) over a fill-rect red|blue field, and a drag that leaves the field onto blank paper", ops: v3SmudgeGroup() },
  { name: "v3-september-paint", deterministic: true, note: "September 2026 authoring presets: updated watercolor/oil plus Wet Wash/Palette Knife, dry blue and wet yellow crossing at sizes 12/40/90; all earlier groups remain frozen", ops: v3SeptemberPaintGroup() },
  // Stage 5 (appended).
  { name: "v3-physics", deterministic: true, note: "Stage 5/6: pen tilt (lean ramp + twist) on oil/acrylic, splay under pressure, the wash reservoir draining over a long stroke (charge), wet-into-wet spread over under-paint (diffuse), and the leaned-mop pools-downhill shift (pool)", ops: v3PhysicsGroup() },
  // Stage 6 goo (appended).
  { name: "v3-goo", deterministic: true, note: "Stage 6: gooey finger paint (displacement + pigment) \u2014 thick and runny passes over a red|blue field plus a carry stroke that leaves the field", ops: v3GooGroup() },
  // brushmix (appended).
  { name: "v3-vivid", deterministic: true, note: "brushmix: mixModel vivid (frozen November 2026 dabs of paint/gouache/watercolor/Wet Wash/oil/knife/acrylic): dry and wet red over a v3 gouache blue under-layer, a wet red carry-recovery through a fill-rect blue patch onto blank paper, and an oil scrub of six alternating red and blue strokes", ops: v3VividGroup() },
  // wetfix (appended).
  { name: "v4-wetover", deterministic: true, note: "wetfix: wetBlend over (frozen deploy-B Watercolor and Wet Wash dabs with the field): wet 16 strokes of 8 colors, a 10-stroke red/blue scrub, yellow over a fill-rect navy patch, a 3 px fill-rect black line under two yellow passes, a 0.3 navy under-wash under a yellow wash at 0.86; and the many and scrub cases dry", ops: v4WetoverGroup() },
  // wclook (appended).
  { name: "v4-wclook", deterministic: true, note: "wclook: the washSoft wash sprite (frozen Watercolor and Wet Wash dabs of the preset switch, with wetBlend over): dry blue + red @0.7 S-curves at 12/40/90, a straight pink line, a light-touch line, a long stroke running dry, wet yellow over a fill-rect navy patch and a wet red / blue crossing, and two Wet Wash strokes with the edge pool that bank overflow chunks (a meander and a colouring-in scrub)", ops: v4WclookGroup() },
];

const fixture = {
  schema: 1,
  generator: "scripts/lab/make-golden-ops.mjs",
  seed: `0x${FIXTURE_SEED.toString(16)}`,
  canvas: CANVAS,
  groups,
};

// Pretty at the top, one op per line: diffable without being 30k lines.
const serialize = (data) => {
  const lines = ["{"];
  lines.push(`  "schema": ${data.schema},`);
  lines.push(`  "generator": ${JSON.stringify(data.generator)},`);
  lines.push(`  "seed": ${JSON.stringify(data.seed)},`);
  lines.push(`  "canvas": ${JSON.stringify(data.canvas)},`);
  lines.push('  "groups": [');
  data.groups.forEach((group, gi) => {
    lines.push("    {");
    lines.push(`      "name": ${JSON.stringify(group.name)},`);
    lines.push(`      "deterministic": ${group.deterministic},`);
    if (group.machineBound) lines.push('      "machineBound": true,');
    lines.push(`      "note": ${JSON.stringify(group.note)},`);
    lines.push('      "ops": [');
    group.ops.forEach((op, oi) => lines.push(`        ${JSON.stringify(op)}${oi < group.ops.length - 1 ? "," : ""}`));
    lines.push("      ]");
    lines.push(`    }${gi < data.groups.length - 1 ? "," : ""}`);
  });
  lines.push("  ]", "}", "");
  return lines.join("\n");
};

const text = serialize(fixture);
const summary = groups.map((g) => `  ${g.name.padEnd(18)} ${String(g.ops.length).padStart(5)} ops${g.deterministic ? "" : "  (nondeterministic)"}`).join("\n");
if (process.argv.includes("--check")) {
  // LF-normalized like brush-lab's fixture hash: a core.autocrlf checkout
  // hands the committed (LF) fixture back with CRLF line ends.
  const existing = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, "utf8").replace(/\r\n/g, "\n") : null;
  if (existing === text) {
    console.log(`make-golden-ops: ${path.relative(process.cwd(), OUT_FILE)} matches the generator\n${summary}`);
    process.exit(0);
  }
  console.error(`make-golden-ops: ${path.relative(process.cwd(), OUT_FILE)} ${existing == null ? "is missing" : "DIFFERS from the generator"}, regenerate deliberately (see the header comment)`);
  process.exit(1);
}
fs.writeFileSync(OUT_FILE, text);
console.log(`make-golden-ops: wrote ${path.relative(process.cwd(), OUT_FILE)} (${(text.length / 1024).toFixed(0)} KB)\n${summary}`);
