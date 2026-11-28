// Brush lab: headless, numbers-and-pixels evaluation of the brush engine.
//
// Spawns the vite dev server on its own port, opens scripts/lab/index.html in
// headless Chromium (Playwright, same launch style as brush-parity-test.mjs),
// runs every scenario through window.lab.runScenario, writes the PNGs + a
// lab-report.json, tears vite down, and exits non-zero on ANY failure
// (scenario throw, determinism mismatch, blank PNG, golden hash mismatch,
// static guard hit). The page drives only the engine's public exports, so
// this keeps working as the engine changes.
//
//   node scripts/brush-lab.mjs [--out <dir>] [--brushes a,b,c] [--port 5199]
//   node scripts/brush-lab.mjs --golden            # guard + fixture --check + mixPrefetch equivalence + golden replay vs golden.json
//   node scripts/brush-lab.mjs --golden-record     # first baseline only: refuses when golden.json exists (see below)
//   node scripts/brush-lab.mjs --golden-record --force-golden-record   # REWRITE every group of an existing golden.json (keeps appends[])
//   node scripts/brush-lab.mjs --golden-append     # like --golden, then ADD missing groups to golden.json (existing entries kept)
//   node scripts/brush-lab.mjs --golden --allow-baseline-drift a,b   # report named known mismatches as DRIFT, not FAIL
//   node scripts/brush-lab.mjs --guard             # static dab-path guard only (no browser)
//   node scripts/brush-lab.mjs --only strokes,timing   # a subset of the full run's scenarios
//   node scripts/brush-lab.mjs --gpu --only timing     # real-GPU canvas (see GPU_ARGS), timing only
//   BASE=http://127.0.0.1:5175 node scripts/brush-lab.mjs   # reuse a running dev server
//
// Renderer caveat: headless Chromium rasterises canvas 2D in SOFTWARE
// (SwiftShader), where a rotated bilinear drawImage costs 5-10x a flat arc
// fill per pixel, so the default timing table penalises the sprite dabs
// relative to what every real device (GPU-accelerated 2D canvas) pays.
// `--gpu` launches with the machine's GPU for a representative timing run;
// keep golden / determinism on the default (software) renderer, whose AA is
// what golden.json was recorded with.
//
// Golden (Stage 0 baseline): scripts/lab/golden-ops.json is a frozen op
// fixture (see scripts/lab/make-golden-ops.mjs); every group replays through
// opReplay.replayFrameOnto onto a transparent 4000x2500 canvas and the SHA-256
// of the pixels must equal scripts/lab/golden.json, proof that an engine
// change did not repaint persisted history. Groups flagged
// `deterministic: false` (legacy seedless ops roll Math.random) are hashed
// for information and never gate. The default run verifies too when a
// golden.json exists; `--groups a,b` narrows the replay. Every run that
// replays the fixture first proves the committed golden-ops.json is what
// make-golden-ops.mjs --check regenerates (fixture / engine drift fails).
//
// --golden-record refuses (exit 1, before any replay) when golden.json
// exists: it is for a first baseline. Re-recording every group on purpose
// takes --force-golden-record as well; it keeps the appends[] provenance and
// adds a record of the re-record to it.
//
// Recording is append-only in practice: --golden-record rewrites golden.json
// wholesale from whatever this machine paints, which would silently replace
// a baseline recorded elsewhere (golden.json was recorded 2026-09-08 on the
// owner's Windows machine; on Linux / Chromium 149 v2-catalog and
// v3-natural-wet already hash differently, and `text` is machine-bound).
// --golden-append keeps every existing entry byte for byte, adds the groups
// golden.json does not have yet, and updates the fixture hash, and it refuses
// (writes nothing) when any existing deterministic group's hash differs,
// unless that group is named in --allow-baseline-drift (meant only for the
// known machine mismatches, and only when they also mismatch at the base
// commit). The same flag lets --golden / a full run report those named
// groups as DRIFT instead of FAIL; it never changes a stored hash.
//
// Stage 3 gates (full run): the mixing scenario's checks (km brushes read
// green, not gray, dry and wet; carry recovery; sample-free brushes hash
// identical with and without a mix map), the km determinism pair, the
// mixPrefetch sample-sequence equivalence, and the km CPU budget (KM_BUDGET
// ms per 100 dabs of dab-walk CPU work with every dab sampling; the software
// renderer gets KM_BUDGET_SOFTWARE for its slower tint-ring re-tints). Under
// --gpu the golden rows are informational (recorded on the software
// renderer) and a <= 1-unit pixel wobble after a readback is tolerated in
// mixPrefetch when the sample sequences match.
//
// brushmix gates (full run): the vivid scenario (red over blue, scrub, many,
// vivid carry recovery, a hostile rgb() color, the pinned cross-engine digest
// of the vivid chain computed in the page), the vivid determinism pair (oil,
// paint; dry and wet) and the vivid CPU walk under the same KM budget, all on
// an explicit { mixModel: "vivid" } dab override (the km walks use an
// explicit { mixModel: "km" }, so both stay measured now that the seven
// presets write "vivid", deploy B 2026-11-28). The CPU walk also runs over a
// red / blue scrub (km and vivid, each over a scrub painted in its own
// model), which a solid fill hides: the tint churn of bucket changes. The
// vivid scrub gate is relative to km's scrub in the same run (VIVID_SCRUB_*
// below, spec section 8).
//
// wetfix gates (full run): the wetover scenario (wet Watercolor and Wet Wash
// with an explicit { mixModel: "vivid", wetBlend: "over" } override, so it
// runs before deploy B2 writes the field into the presets): pairs, scrubs,
// many colors in ten fixed layouts plus the median over 40 seeded random
// ones, lines and fine detail kept, thin under-paint, lighten (patch band
// and per pixel), pen-up pop and bytes outside the stroke, dry and no-field
// identity, carry recovery, determinism, and the pen-up cost with the field
// <= 1.2x without (the spec's pen-up fence, median of 21 paired rounds; in
// the scenario's checks). The two washes' vivid scrub
// timing rows also walk with the field (wetoverScrubCpuDeltaPer100Dabs),
// gated like the vivid scrub (VIVID_SCRUB_*, relative to km's scrub in the
// same run). The 4x CPU throttle pen-up check is
// scripts/lab/wetover-timing.mjs.
//
// Stage 4 gates (full run): the smudge scenario's checks, v3 drag / blend
// feathered vs the legacy square (no hard edge across the motion, no
// corner signature), the drag carry (color travels, then thins out; blend
// carries nothing), rerun + batching determinism per mode, and the smudge
// per-dab budget on the real 4000x2500 layer (SMUDGE_BUDGET ms per dab for
// drag and blend; the legacy column is the self-referential drawImage they
// replace, ~8 ms per dab there, reported for contrast).
//
// Outputs (in --out): strokes-<brush>.png, mixing-<brush>.png, smudge.png,
// contact-sheet.png, golden-<group>.png, lab-report.json.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAB_PATH = "/scripts/lab/index.html";
const GOLDEN_FILE = path.join(ROOT, "scripts/lab/golden.json");
const FIXTURE_FILE = path.join(ROOT, "scripts/lab/golden-ops.json");
// The files whose `// DAB-PATH-BEGIN` / `// DAB-PATH-END` regions the guard
// scans: the renderer's dab walk and the vivid pigment math it calls per
// sampled dab. BRUSH_LAB_GUARD_FILE: point the guard at scratch copies
// instead (self-test only; several paths joined with the platform's
// path.delimiter).
const DAB_PATH_FILES = process.env.BRUSH_LAB_GUARD_FILE
  ? process.env.BRUSH_LAB_GUARD_FILE.split(path.delimiter).filter(Boolean)
  : [path.join(ROOT, "src/utils/brushes.js"), path.join(ROOT, "src/utils/paintMix.js")];
const DEFAULT_PORT = 5199; // vite.config.js pins 5175 strictPort, stay off it
// Default output: this session's scratchpad (override with --out).
const DEFAULT_OUT = "C:/Users/CRAIGC~1/AppData/Local/Temp/claude/C--Users-Craig-Campbell-Projects-happypaint/66293c84-59a3-4ed7-ad44-97f3771b84dc/scratchpad/lab";

// ---- CLI --------------------------------------------------------------------
const args = process.argv.slice(2);
const argValue = (flag) => {
  const index = args.indexOf(flag);
  if (index === -1) {
    return null;
  }
  const value = args[index + 1];
  if (value == null || value.startsWith("--")) {
    fail(`${flag} needs a value`);
  }
  return value;
};
const outDir = path.resolve(argValue("--out") || DEFAULT_OUT);
const brushFilter = (argValue("--brushes") || "").split(",").map((s) => s.trim()).filter(Boolean);
const groupFilter = (argValue("--groups") || "").split(",").map((s) => s.trim()).filter(Boolean);
const onlyFilter = (argValue("--only") || "").split(",").map((s) => s.trim()).filter(Boolean);
const port = Number(argValue("--port") || DEFAULT_PORT);
const externalBase = process.env.BASE ? process.env.BASE.replace(/\/$/, "") : null;
const useGpu = args.includes("--gpu");
// Known machine mismatches that may differ from golden.json without failing
// (reported as DRIFT; their stored entries are never rewritten).
const allowDrift = new Set((argValue("--allow-baseline-drift") || "").split(",").map((s) => s.trim()).filter(Boolean));
// A GPU-accelerated 2D canvas in headless Chromium (Windows: ANGLE on D3D11).
const GPU_ARGS = ["--use-angle=d3d11", "--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--enable-accelerated-2d-canvas"];
// Stage 3: max ms per 100 dabs of CPU work the pigment path may add when
// every dab samples (the representative, GPU-renderer number). The software
// renderer gets an allowance: a color that drifts across many 5-bit buckets
// (a dry oil stroke settling over a contrasting color) re-tints a 128² tint
// ring slot per transition, and SwiftShader rasterises that ~5x slower than
// a GPU, a bounded per-transition cost, not a per-dab one, but it lands in
// the same clock.
const KM_BUDGET = 0.3;
const KM_BUDGET_SOFTWARE = 0.5;
const kmBudget = useGpu ? KM_BUDGET : KM_BUDGET_SOFTWARE;
// brushmix deploy B: the vivid walk over a red / blue scrub (tint churn:
// ribbon strings and tint-ring re-tints on 5-bit bucket changes) is gated
// RELATIVE to the km walk over its own scrub, same brush, size and run, so
// machine load and the renderer's ring re-tints (which km pays too: the wet
// washes' km scrub alone is 0.42-0.64 here, over the solid-fill budget)
// cancel out. Fail when vivid's scrub delta exceeds km's by more than
// VIVID_SCRUB_MARGIN, or exceeds VIVID_SCRUB_CEILING outright (ms per 100
// estimated dabs). Chosen from six runs (five --only timing, one full) on
// the software renderer (2026-11-26, Ryzen 7 5850U, load average 3.4-6.1
// from other work), 14 brush / size rows each: worst vivid - km 0.223
// (watercolor 32), next 0.204 (paint 80, at load 6); worst vivid scrub
// 0.729 (watercolor 80); worst km scrub 0.639. The timer quantizes these to
// ~0.02-0.07 per tick. 0.30 over km is about 3 us per estimated dab.
// Proved in a scratch copy: ~4 us injected per vividize call failed all 14
// rows; ~4 us injected per chroma-keeping tint (tintLab), which the
// solid-fill gate above passed (0.26-0.29), failed all four oil / acrylic
// rows (0.50 over km, or over the ceiling) while paint passed. Sub-
// microsecond drift is below the timer's noise and does not fail. The
// owner accepted vivid's measured extra cost (spec section 8). Not measured
// on a GPU canvas, where the ring re-tints are cheaper: the same numbers
// are only looser there. The solid-fill KM budget above is unchanged and
// still gates both km and vivid.
const VIVID_SCRUB_MARGIN = 0.3;
const VIVID_SCRUB_CEILING = 1.0;
// wetfix: the brushes whose timing rows also walk with wetBlend "over".
const WETOVER_TIMING_BRUSHES = ["watercolor", "watercolor-wet"];
// Why a vivid scrub delta fails the gate, or "" when it passes. Fails closed:
// a missing or non-numeric measurement is a failure, not a pass.
function vividScrubOver(vs, ks) {
  if (typeof vs !== "number" || !Number.isFinite(vs) || typeof ks !== "number" || !Number.isFinite(ks)) {
    return "scrub delta not measured";
  }
  if (vs > VIVID_SCRUB_CEILING) return `over the ${VIVID_SCRUB_CEILING} ceiling`;
  if (vs - ks > VIVID_SCRUB_MARGIN) return `${+(vs - ks).toFixed(3)} over km, margin ${VIVID_SCRUB_MARGIN}`;
  return "";
}
// Stage 4: max ms per dab for the v3 smudge modes (drag / blend, size 40,
// pressure 0.7) on the real 4000x2500 layer, fenced, median of 3 runs.
// The GPU number is the representative gate (measured ~0.06 / ~0.10 ms per
// dab for drag / blend on an RTX 5090, against the legacy renderer's ~8 ms
// self-referential drawImage on the software rasteriser). SwiftShader's
// figure for the same code swings ±40% between runs (0.32-0.63 ms per dab
// for drag across isolated / loaded runs), so the software allowance is
// loose: it exists to catch a regression back to legacy-class cost, not to
// rank the modes.
const SMUDGE_BUDGET = 0.15;
const SMUDGE_BUDGET_SOFTWARE = 1;
const smudgeBudget = useGpu ? SMUDGE_BUDGET : SMUDGE_BUDGET_SOFTWARE;
const SMUDGE_BUDGET_SIZE = "4000x2500";
// Stage 6 goo: displacement (a smudge-drag carry) + a tinted soft-blob deposit,
// so its per-dab cost is roughly smudge drag + one drawImage + one mix read.
const GOO_BUDGET = 0.35;
const GOO_BUDGET_SOFTWARE = 2;
const gooBudget = useGpu ? GOO_BUDGET : GOO_BUDGET_SOFTWARE;
const GOO_BUDGET_SIZE = "4000x2500";
const mode = args.includes("--guard")
  ? "guard"
  : args.includes("--golden-record")
    ? "golden-record"
    : args.includes("--golden-append")
      ? "golden-append"
      : args.includes("--golden")
        ? "golden"
        : "full";
if (mode === "golden-append" && groupFilter.length) {
  fail("--golden-append replays every group (it re-verifies the existing ones against the new fixture); drop --groups");
}
if ((mode === "golden-append" || mode === "golden-record") && useGpu) {
  fail(`${mode} needs the software renderer (drop --gpu): golden.json is the software renderer's bytes`);
}
// tester D3: a re-record would drop the appends[] provenance and replace the
// baselines recorded on other machines with this one's bytes.
if (mode === "golden-record" && fs.existsSync(GOLDEN_FILE) && !args.includes("--force-golden-record")) {
  fail("--golden-record refuses: scripts/lab/golden.json exists (it holds baselines recorded on other machines and the appends[] provenance). Add new groups with --golden-append; re-record every group only on purpose, with --force-golden-record");
}
if (mode === "golden-append" && !fs.existsSync(GOLDEN_FILE)) {
  fail("--golden-append needs an existing scripts/lab/golden.json to append to (a first baseline is --golden-record)");
}

function fail(message) {
  console.error(`brush-lab: ${message}`);
  process.exit(1);
}

// ---- Static guard: the per-dab hot path ----------------------------------------
// Scans every file in DAB_PATH_FILES (src/utils/brushes.js, whose markers
// Stage 1 put around emitDab and friends, and src/utils/paintMix.js) between
// `// DAB-PATH-BEGIN` and `// DAB-PATH-END` for calls that must
// never run per dab: pixel readbacks, ctx.filter / shadowBlur, and any
// allocation (canvas, image, typed array). Comments are stripped first so a
// "never a getImageData here" note can't trip it; a trailing `// guard-ok`
// exempts one line (e.g. a `shadowBlur = 0` reset). save/restore are only
// warned about, the brief says "avoid when setTransform will do".
const GUARD_FORBIDDEN = [
  { id: "getImageData", re: /\bgetImageData\s*\(/ },
  { id: "putImageData", re: /\bputImageData\s*\(/ },
  { id: "createImageData", re: /\bcreateImageData\s*\(/ },
  { id: "ctx.filter", re: /\.filter\s*=/ },
  { id: "shadowBlur", re: /\bshadowBlur\b/ },
  { id: "createElement", re: /\bcreateElement\s*\(/ },
  { id: "getContext", re: /\bgetContext\s*\(/ },
  { id: "new Image", re: /\bnew\s+Image\s*\(/ },
  { id: "new ImageData", re: /\bnew\s+ImageData\s*\(/ },
  { id: "new OffscreenCanvas", re: /\bnew\s+OffscreenCanvas\s*\(/ },
  { id: "typed array", re: /\bnew\s+(?:Uint8(?:Clamped)?|Uint16|Uint32|Int8|Int16|Int32|Float32|Float64)Array\s*\(/ },
  { id: "new Array", re: /\bnew\s+Array\s*\(/ },
  { id: "toDataURL", re: /\btoDataURL\s*\(/ },
];
const GUARD_WARN = [
  { id: "save/restore", re: /\.(?:save|restore)\s*\(\s*\)/ },
  { id: "array literal", re: /=\s*\[[^\]]*\]/ },
];

// Blank out comments while keeping line numbers (block comments become the
// same number of newlines). Good enough for this file: no `//` inside strings.
function stripComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
    } else if (source.startsWith("//", i)) {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      out += " ".repeat(stop - i);
      i = stop;
    } else {
      out += source[i];
      i += 1;
    }
  }
  return out;
}

function runGuard() {
  const hits = [];
  const warnings = [];
  let regionCount = 0;
  let scanned = 0;
  for (const file of DAB_PATH_FILES) {
    const name = path.relative(ROOT, file) || file;
    const raw = fs.readFileSync(file, "utf8");
    const rawLines = raw.split("\n");
    const lines = stripComments(raw).split("\n");
    const regions = [];
    let open = null;
    rawLines.forEach((line, index) => {
      if (/^\s*\/\/\s*DAB-PATH-BEGIN\b/.test(line)) {
        if (open != null) {
          fail(`guard: nested DAB-PATH-BEGIN at ${name}:${index + 1}`);
        }
        open = index;
      } else if (/^\s*\/\/\s*DAB-PATH-END\b/.test(line)) {
        if (open == null) {
          fail(`guard: DAB-PATH-END without BEGIN at ${name}:${index + 1}`);
        }
        regions.push({ from: open, to: index });
        open = null;
      }
    });
    if (open != null) {
      fail(`guard: DAB-PATH-BEGIN at ${name}:${open + 1} never closed`);
    }
    if (!regions.length) {
      // A listed file without markers would silently scan nothing.
      fail(`guard: no // DAB-PATH-BEGIN / // DAB-PATH-END markers in ${name}; every guarded file must mark its dab path`);
    }
    for (const region of regions) {
      for (let i = region.from + 1; i < region.to; i += 1) {
        if (/\/\/\s*guard-ok\b/.test(rawLines[i])) {
          continue;
        }
        const code = lines[i];
        for (const rule of GUARD_FORBIDDEN) {
          if (rule.re.test(code)) {
            hits.push({ file: name, line: i + 1, id: rule.id, code: rawLines[i].trim() });
          }
        }
        for (const rule of GUARD_WARN) {
          if (rule.re.test(code)) {
            warnings.push({ file: name, line: i + 1, id: rule.id, code: rawLines[i].trim() });
          }
        }
      }
    }
    regionCount += regions.length;
    scanned += regions.reduce((n, r) => n + (r.to - r.from - 1), 0);
  }
  console.log(`brush-lab: guard, ${regionCount} DAB-PATH region(s) in ${DAB_PATH_FILES.length} file(s), ${scanned} lines: ${hits.length} forbidden, ${warnings.length} warning(s)`);
  for (const hit of hits) {
    console.error(`  FORBIDDEN ${hit.id.padEnd(16)} ${hit.file}:${hit.line}  ${hit.code}`);
  }
  for (const warning of warnings) {
    console.log(`  warn      ${warning.id.padEnd(16)} ${warning.file}:${warning.line}  ${warning.code}`);
  }
  return { ok: hits.length === 0, files: DAB_PATH_FILES.map((f) => path.relative(ROOT, f) || f), regions: regionCount, scanned, hits, warnings };
}

// ---- Vite dev server (child process) ----------------------------------------
const portFree = (p) => new Promise((resolve) => {
  const probe = net.createServer();
  probe.once("error", () => resolve(false));
  probe.once("listening", () => probe.close(() => resolve(true)));
  probe.listen(p, "127.0.0.1");
});

let vite = null;
const viteLog = [];
async function startVite() {
  if (!(await portFree(port))) {
    fail(`port ${port} is busy, stop whatever holds it, pass --port <n>, or BASE=<url> to reuse a running dev server`);
  }
  // Spawn node directly (not `npm run dev`) so kill() reaches the real process.
  const bin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  vite = spawn(process.execPath, [bin, "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FORCE_COLOR: "0" },
  });
  vite.stdout.on("data", (chunk) => viteLog.push(String(chunk)));
  vite.stderr.on("data", (chunk) => viteLog.push(String(chunk)));
  let exited = false;
  vite.on("exit", (code) => {
    exited = true;
    viteLog.push(`[vite exited with code ${code}]`);
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (exited) {
      fail(`vite exited before serving:\n${viteLog.join("")}`);
    }
    try {
      const res = await fetch(base + LAB_PATH);
      const text = await res.text();
      if (res.ok && text.includes("Brush lab")) {
        return base;
      }
      if (res.status === 404 || res.status === 403) {
        fail(`vite served ${res.status} for ${LAB_PATH}, is scripts/lab/index.html under the project root?`);
      }
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  fail(`vite did not come up on ${base} within 40s:\n${viteLog.join("")}`);
}

function stopVite() {
  if (!vite || vite.exitCode != null) {
    return;
  }
  if (process.platform === "win32") {
    // vite spawns esbuild etc.; take the whole tree down.
    spawn("taskkill", ["/pid", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    vite.kill("SIGTERM");
  }
}

// ---- Helpers ------------------------------------------------------------------
const sha1 = (file) => createHash("sha1").update(fs.readFileSync(file)).digest("hex").slice(0, 12);
// The fixture is hashed LF-normalized: a core.autocrlf checkout hands the
// same JSON back with CRLF line ends, and a byte hash would then fail
// --golden on a fixture that IS the recorded one. (The repo stores it LF, so
// the normalized hash equals the byte hash of a clean checkout.)
const sha1Text = (file) => createHash("sha1").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex").slice(0, 12);
// Everything a golden replay passes through, recorded for provenance.
const engineFiles = [
  "src/utils/brushes.js",
  "src/utils/pigment.js",
  "src/utils/paintMix.js",
  "src/utils/srgbTables.js",
  "src/utils/brushSprites.js",
  "src/utils/strokeBuffer.js",
  "src/utils/mixMap.js",
  "src/utils/layers.js",
  "src/utils/opReplay.js",
  "src/utils/symmetry.js",
  "src/utils/shapes.js",
];

const writeImage = (image) => {
  const match = /^data:image\/png;base64,(.+)$/.exec(image.dataUrl);
  if (!match) {
    throw new Error(`${image.name}: not a PNG data URL`);
  }
  const file = path.join(outDir, image.name);
  fs.writeFileSync(file, Buffer.from(match[1], "base64"));
  return file;
};

// Non-blank check: decode with sharp (a devDependency) and count pixels that
// are not paper-white, plus sample a handful of them. Falls back to a size
// check if sharp can't load on this machine.
let sharp = null;
try {
  sharp = (await import("sharp")).default;
} catch {
  sharp = null;
}
async function inspectPng(file) {
  const bytes = fs.statSync(file).size;
  if (!sharp) {
    return { bytes, nonWhite: null, samples: [], blank: bytes < 2_000 };
  }
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  let nonWhite = 0;
  const samples = [];
  const ch = info.channels;
  for (let i = 0; i < data.length; i += ch) {
    if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250) {
      nonWhite += 1;
      if (samples.length < 4 && nonWhite % 997 === 1) {
        const px = (i / ch) % info.width;
        const py = Math.floor(i / ch / info.width);
        samples.push({ x: px, y: py, rgb: [data[i], data[i + 1], data[i + 2]] });
      }
    }
  }
  const total = info.width * info.height;
  return { bytes, width: info.width, height: info.height, nonWhite, nonWhiteFraction: +(nonWhite / total).toFixed(4), samples, blank: nonWhite < total * 0.002 };
}

const pad = (value, width, right = false) => {
  const s = String(value);
  return right ? s.padStart(width) : s.padEnd(width);
};

// ---- Golden compare / record -------------------------------------------------------
// One row per group. Deterministic groups gate: an intra-run wobble
// (`stable: false`) or a hash that differs from golden.json fails the run; a
// fixture file that changed since the recording fails everything (the old
// hashes say nothing about new ops). Nondeterministic groups print INFO.
function readGolden() {
  if (!fs.existsSync(GOLDEN_FILE)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(GOLDEN_FILE, "utf8"));
}

// The stored form of one group's result (record and append write the same).
const goldenEntry = (g) => ({ hash: g.hash, deterministic: g.deterministic, machineBound: g.machineBound, painted: g.painted, ops: g.ops });

function verifyGolden(result, { mode: runMode, failures }) {
  const record = runMode === "golden-record";
  const append = runMode === "golden-append";
  if ((record || append) && useGpu) {
    fail(`${runMode} needs the software renderer (drop --gpu): golden.json is the software renderer's bytes`);
  }
  const fixtureSha = sha1Text(FIXTURE_FILE);
  const engine = Object.fromEntries(engineFiles.map((f) => [f, sha1Text(path.join(ROOT, f))]));
  // A forced re-record still reads the old file, to carry its appends[].
  const previous = record ? readGolden() : null;
  const golden = record ? null : readGolden();
  const rows = [];
  if (append && !golden) {
    fail("golden-append needs an existing scripts/lab/golden.json to append to (a first baseline is --golden-record)");
  }
  if (!record && !golden) {
    console.log("brush-lab: golden, no scripts/lab/golden.json yet; hashes below are unverified (run --golden-record to baseline)");
  }
  // Appending changes the fixture by definition (new groups at the end);
  // every existing group is re-verified against the new fixture below.
  if (golden && golden.fixture !== fixtureSha && !append) {
    failures.push({ scenario: "golden", error: `golden-ops.json (${fixtureSha}) is not the fixture golden.json was recorded from (${golden.fixture}), re-record deliberately` });
  }
  if (append) {
    // An existing group that vanished from the fixture is not an append.
    for (const name of Object.keys(golden.groups)) {
      if (!result.report[name]) {
        failures.push({ scenario: "golden", error: `${name}: in golden.json but not in golden-ops.json, golden-append only adds groups` });
      }
    }
  }
  const added = [];
  const drifted = {};
  for (const [name, g] of Object.entries(result.report)) {
    let status;
    let detail = "";
    const stored = golden?.groups[name];
    if (append && stored && stored.ops !== g.ops) {
      // Cheap op-list check that also covers the nondeterministic group,
      // whose pixels cannot vouch for its ops.
      failures.push({ scenario: "golden", error: `${name}: ${g.ops} ops ≠ ${stored.ops} in golden.json, an existing group's ops changed (golden-append only adds groups)` });
    }
    if (!g.deterministic) {
      status = "INFO";
      detail = g.stable ? "nondeterministic group came out stable this run" : "nondeterministic (as flagged)";
      if (append && !stored) {
        status = "ADD ";
        added.push(name);
        detail = `new nondeterministic group, stored for information; ${detail}`;
      }
    } else if (!g.stable) {
      status = "FAIL";
      detail = `unstable within one run: ${g.hashes.map((h) => h.slice(0, 12)).join(" ≠ ")}`;
      failures.push({ scenario: "golden", error: `${name}: ${detail}` });
    } else if (record || !golden) {
      status = record ? "REC " : "NEW ";
    } else if (!stored && append) {
      status = "ADD ";
      added.push(name);
      detail = "new group, appended to golden.json";
    } else if (!stored) {
      status = "FAIL";
      detail = "group missing from golden.json, append it with --golden-append";
      failures.push({ scenario: "golden", error: `${name}: ${detail}` });
    } else if (useGpu) {
      // golden.json is recorded on the software renderer (see the header):
      // the GPU's anti-aliasing lands different bytes, so a --gpu run only
      // reports the comparison. Stability within the run still gates above.
      status = "GPU ";
      detail = golden.groups[name].hash === g.hash ? "matches the software golden" : "GPU renderer AA differs from the software renderer golden.json was recorded with, informational";
    } else if (golden.groups[name].hash === g.hash) {
      status = "PASS";
    } else if (allowDrift.has(name)) {
      // A known machine mismatch, named on the command line: reported, not
      // gated, and its stored entry is never rewritten.
      status = "DRIFT";
      detail = `allowed baseline drift: stored ${golden.groups[name].hash.slice(0, 12)} (painted ${golden.groups[name].painted}) kept, this machine paints ${g.hash.slice(0, 12)} (painted ${g.painted})`;
      drifted[name] = { stored: golden.groups[name].hash, painted: g.hash };
    } else {
      status = "FAIL";
      detail = `expected ${golden.groups[name].hash.slice(0, 12)} (painted ${golden.groups[name].painted})${g.machineBound ? ", machine-bound group (system fonts)" : ""}`;
      failures.push({ scenario: "golden", error: `${name}: hash ${g.hash.slice(0, 12)} ≠ golden ${golden.groups[name].hash.slice(0, 12)}` });
    }
    rows.push({ status, name, g, detail });
  }
  if (record) {
    const out = {
      recordedAt: new Date().toISOString(),
      engine,
      fixture: fixtureSha,
      fixtureSeed: result.fixture?.seed,
      canvas: result.fixture?.canvas,
      groups: Object.fromEntries(
        Object.entries(result.report).map(([name, g]) => [name, goldenEntry(g)]),
      ),
    };
    if (previous) {
      // --force-golden-record over an existing file: keep the provenance
      // trail and say that every group was re-recorded here.
      const appends = Array.isArray(previous.appends) ? previous.appends.slice() : [];
      appends.push({ at: out.recordedAt, fixture: fixtureSha, previousFixture: previous.fixture, rerecorded: Object.keys(out.groups), previousRecordedAt: previous.recordedAt, engine });
      out.appends = appends;
    }
    fs.writeFileSync(GOLDEN_FILE, `${JSON.stringify(out, null, 2)}\n`);
  }
  // Append: every existing key and group entry kept as stored, new groups
  // after them in fixture order, the fixture hash moved to the new file, and
  // one provenance line per append. Written by the caller only when the
  // whole run passed (nothing is written on any failure).
  let appendOut = null;
  if (append) {
    const groups = { ...golden.groups };
    for (const name of added) {
      groups[name] = goldenEntry(result.report[name]);
    }
    const appends = Array.isArray(golden.appends) ? golden.appends.slice() : [];
    appends.push({ at: new Date().toISOString(), fixture: fixtureSha, previousFixture: golden.fixture, added, allowedDrift: drifted, engine });
    appendOut = { ...golden, fixture: fixtureSha, groups, appends };
  }
  return { rows, golden, engine, fixtureSha, appendOut, added };
}

function printGolden({ rows, golden, engine }) {
  console.log("\nGOLDEN (opReplay.replayFrameOnto of scripts/lab/golden-ops.json onto a transparent 4000x2500 canvas; SHA-256 of the RGBA readback, 2 replays per group)");
  console.log(`${pad("status", 6)} ${pad("group", 18)} ${pad("hash", 14)} ${pad("det", 4)} ${pad("stable", 6)} ${pad("ops", 5, true)} ${pad("painted", 9, true)} ${pad("ms/run", 7, true)}  note`);
  for (const row of rows) {
    const { g } = row;
    console.log(`${pad(row.status, 6)} ${pad(row.name, 18)} ${pad(g.hash.slice(0, 12), 14)} ${pad(g.deterministic ? "yes" : "NO", 4)} ${pad(g.stable ? "yes" : "NO", 6)} ${pad(g.ops, 5, true)} ${pad(g.painted, 9, true)} ${pad(g.replayMs, 7, true)}  ${row.detail || g.note}`);
  }
  if (golden) {
    const changed = engineFiles.filter((f) => golden.engine?.[f] && golden.engine[f] !== engine[f]);
    console.log(changed.length
      ? `  engine files changed since golden.json (${golden.recordedAt}): ${changed.join(", ")}`
      : `  engine files unchanged since golden.json (${golden.recordedAt})`);
  }
}

// ---- Fixture gate: the committed fixture must be what the generator emits ---------
// golden-ops.json embeds the v3 dabs from frozen snapshots
// (golden-stage2-dabs.json, golden-2026-11-dabs.json and literals), so a
// NATURAL_DABS edit never changes it; a generator edit without a regenerate
// (or a hand-edited fixture) would leave golden.json's hashes describing
// other ops.
// `make-golden-ops.mjs --check` diffs the file against a fresh generation -
// run it before any golden replay so that drift fails the lab instead of
// silently passing against stale ops.
function checkFixture() {
  const script = path.join(ROOT, "scripts/lab/make-golden-ops.mjs");
  const result = spawnSync(process.execPath, [script, "--check"], { cwd: ROOT, encoding: "utf8" });
  const output = `${result.stdout || ""}${result.stderr || ""}`.trim();
  if (result.status !== 0) {
    fail(`fixture check failed (make-golden-ops.mjs --check):\n${output}\n  regenerate deliberately (node scripts/lab/make-golden-ops.mjs), then --golden-record`);
  }
  console.log(`brush-lab: fixture, ${output.split("\n")[0]}`);
}

// ---- Main -----------------------------------------------------------------------
const failures = [];
const guard = runGuard();
if (!guard.ok) {
  failures.push({ scenario: "guard", error: `${guard.hits.length} forbidden call(s) on the dab path, see above` });
}
if (mode === "guard") {
  process.exit(guard.ok ? 0 : 1);
}
const goldenInRun = mode !== "full" || !onlyFilter.length || onlyFilter.includes("golden");
if (goldenInRun) {
  checkFixture();
}

fs.mkdirSync(outDir, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  mode,
  renderer: useGpu ? "gpu" : "software",
  engine: Object.fromEntries(engineFiles.map((f) => [f, sha1Text(path.join(ROOT, f))])),
  brushFilter,
  guard: { ok: guard.ok, files: guard.files, regions: guard.regions, hits: guard.hits, warnings: guard.warnings },
  scenarios: {},
  images: {},
  failures,
};

const base = externalBase || (await startVite());
console.log(`brush-lab: lab page at ${base}${LAB_PATH}`);
console.log(`brush-lab: output → ${outDir}`);

let goldenResult = null;
const browser = await chromium.launch(useGpu ? { args: GPU_ARGS } : {});
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("console", (msg) => {
    // The lab's own getImageData readbacks trigger Chrome's willReadFrequently
    // hint on every canvas, noise, not an engine problem.
    if (/willReadFrequently/.test(msg.text())) {
      return;
    }
    if (msg.type() === "error" || msg.type() === "warning") {
      console.log(`[page ${msg.type()}] ${msg.text()}`);
    }
  });
  await page.goto(base + LAB_PATH, { waitUntil: "load" });
  await page.waitForFunction(() => window.lab && (window.lab.ready || window.lab.error), null, { timeout: 30_000 });
  const labError = await page.evaluate(() => window.lab.error);
  if (labError) {
    fail(`lab page failed to load the engine:\n${labError}`);
  }
  const brushes = await page.evaluate((filter) => window.lab.listBrushes(filter), brushFilter);
  if (!brushes.length) {
    fail(`no brushes match --brushes ${brushFilter.join(",")}`);
  }
  console.log(`brush-lab: brushes = ${brushes.join(", ")}`);

  const goldenSpec = { kind: "golden", groups: groupFilter };
  const scenarios = (mode === "full"
    ? [
      { kind: "strokes" },
      { kind: "mixing" },
      { kind: "vivid" },
      { kind: "wetover" },
      { kind: "smudge" },
      { kind: "goo" },
      { kind: "determinism" },
      { kind: "timing" },
      { kind: "contact" },
      { kind: "mixPrefetch" },
      goldenSpec,
    ]
    : [{ kind: "mixPrefetch" }, goldenSpec]
  ).filter((spec) => mode !== "full" || !onlyFilter.length || onlyFilter.includes(spec.kind));
  if (useGpu) {
    const renderer = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl");
      const info = gl && gl.getExtension("WEBGL_debug_renderer_info");
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown";
    });
    report.gpuRenderer = renderer;
    console.log(`brush-lab: --gpu renderer = ${renderer}`);
  }
  for (const spec of scenarios) {
    const started = Date.now();
    let result;
    try {
      // (page.evaluate has no timeout, the golden replay, 2 x 11 groups on a
      // 40MB canvas, runs to completion.)
      result = await page.evaluate((s) => window.lab.runScenario(s), { ...spec, brushes: brushFilter, gpu: useGpu });
    } catch (error) {
      failures.push({ scenario: spec.kind, error: String(error?.message || error) });
      console.error(`brush-lab: scenario ${spec.kind} THREW: ${error?.message || error}`);
      continue;
    }
    const { images, ...rest } = result;
    report.scenarios[spec.kind] = rest;
    for (const image of images || []) {
      const file = writeImage(image);
      const info = await inspectPng(file);
      report.images[image.name] = { file, ...info };
      if (info.blank) {
        failures.push({ scenario: spec.kind, error: `${image.name} looks blank (${info.nonWhite} non-white px)` });
      }
    }
    if (spec.kind === "determinism" && result.ok === false) {
      failures.push({ scenario: spec.kind, error: "determinism mismatch, see report.scenarios.determinism" });
    }
    if ((spec.kind === "mixing" || spec.kind === "vivid" || spec.kind === "wetover") && result.ok === false) {
      for (const c of (result.checks || []).filter((c) => !c.pass)) {
        failures.push({ scenario: spec.kind, error: `${c.brush} ${c.name}: ${c.detail}` });
      }
    }
    if (spec.kind === "timing") {
      // Stage 3 budget: the km path may add <= KM_BUDGET ms per 100 dabs of
      // CPU work when every dab samples (the dab walk against a no-op ctx,
      // with vs without a sampling mix map, best-of-N); blank paper adds 0
      // by construction (no sample, no mix). The raster deltas (solid /
      // gradient under-paint) are reported for context, not gated: both
      // renderers swing several times this budget run to run.
      for (const [brush, sizes] of Object.entries(result.report || {})) {
        for (const [size, t] of Object.entries(sizes)) {
          if (t.km && t.km.cpuDeltaPer100Dabs != null && t.km.cpuDeltaPer100Dabs > kmBudget) {
            failures.push({ scenario: spec.kind, error: `${brush} ${size}: km path adds ${t.km.cpuDeltaPer100Dabs} ms/100 dabs of CPU work (budget ${kmBudget} on the ${report.renderer} renderer)` });
          }
          // brushmix: the vivid path (explicit override), same budget.
          if (t.km && t.km.vividCpuDeltaPer100Dabs != null && t.km.vividCpuDeltaPer100Dabs > kmBudget) {
            failures.push({ scenario: spec.kind, error: `${brush} ${size}: vivid path adds ${t.km.vividCpuDeltaPer100Dabs} ms/100 dabs of CPU work (budget ${kmBudget} on the ${report.renderer} renderer)` });
          }
          // brushmix (tester D1, deploy B): the same walk over a red / blue
          // scrub (tint churn), vivid gated relative to km's scrub in this
          // run, plus an absolute ceiling (VIVID_SCRUB_*, above). A missing
          // number fails too: the gate must not pass by not measuring.
          if (t.km) {
            const vs = t.km.vividScrubCpuDeltaPer100Dabs;
            const ks = t.km.scrubCpuDeltaPer100Dabs;
            const scrubOver = vividScrubOver(vs, ks);
            if (scrubOver) {
              failures.push({ scenario: spec.kind, error: `${brush} ${size}: vivid path over a scrub adds ${vs} ms/100 dabs of CPU work, km over its own scrub ${ks} (${scrubOver}, on the ${report.renderer} renderer)` });
            }
            // wetfix: the washes' scrub walk with wetBlend "over", same gate.
            // Missing on a wash row fails.
            if (WETOVER_TIMING_BRUSHES.includes(brush) && t.km.wet) {
              const ws = t.km.wetoverScrubCpuDeltaPer100Dabs;
              const wetoverOver = vividScrubOver(ws, ks);
              if (wetoverOver) {
                failures.push({ scenario: spec.kind, error: `${brush} ${size}: wetBlend "over" path over a scrub adds ${ws} ms/100 dabs of CPU work, km over its own scrub ${ks} (${wetoverOver}, on the ${report.renderer} renderer)` });
              }
            }
          }
        }
      }
    }
    if (spec.kind === "smudge") {
      if (result.ok === false) {
        for (const c of (result.report?.checks || []).filter((c) => !c.pass)) {
          failures.push({ scenario: spec.kind, error: `${c.name}: ${c.detail}` });
        }
      }
      // Stage 4 budget: drag / blend per-dab cost on the real layer size.
      const big = result.report?.timing?.[SMUDGE_BUDGET_SIZE] || {};
      for (const mode of ["drag", "blend"]) {
        const t = big[mode];
        if (t && t.msPerDab != null && t.msPerDab > smudgeBudget) {
          failures.push({ scenario: spec.kind, error: `${mode} costs ${t.msPerDab} ms/dab at ${SMUDGE_BUDGET_SIZE} (budget ${smudgeBudget} on the ${report.renderer} renderer)` });
        }
      }
    }
    if (spec.kind === "goo") {
      if (result.ok === false) {
        for (const c of (result.report?.checks || []).filter((c) => !c.pass)) {
          failures.push({ scenario: spec.kind, error: `${c.name}: ${c.detail}` });
        }
      }
      // Stage 6 budget: goo per-dab cost on the real layer size.
      const t = result.report?.timing || {};
      if (t.msPerDab != null && t.msPerDab > gooBudget) {
        failures.push({ scenario: spec.kind, error: `goo costs ${t.msPerDab} ms/dab at ${GOO_BUDGET_SIZE} (budget ${gooBudget} on the ${report.renderer} renderer)` });
      }
    }
    if (spec.kind === "mixPrefetch" && result.ok === false) {
      failures.push({ scenario: spec.kind, error: "wet-mix prefetch is not op-order-equivalent to the lazy flush (or the case lost its teeth), see report.scenarios.mixPrefetch" });
    }
    if (spec.kind === "golden") {
      goldenResult = verifyGolden(result, { mode, failures });
      report.golden = { file: GOLDEN_FILE, fixture: goldenResult.fixtureSha, recorded: mode === "golden-record", appended: mode === "golden-append" ? goldenResult.added : undefined, allowedDrift: [...allowDrift], rows: goldenResult.rows.map((r) => ({ status: r.status.trim(), group: r.name, hash: r.g.hash, detail: r.detail })) };
    }
    console.log(`brush-lab: ${spec.kind} done (${Date.now() - started} ms, ${(images || []).length} image(s))`);
  }
  if (pageErrors.length) {
    failures.push({ scenario: "page", error: pageErrors.join("\n") });
  }
} finally {
  await browser.close();
  stopVite();
}

fs.writeFileSync(path.join(outDir, "lab-report.json"), JSON.stringify(report, null, 2));

// ---- Console summary ---------------------------------------------------------
const timing = report.scenarios.timing?.report || {};
if (Object.keys(timing).length) {
  console.log("\nTIMING (600-point stroke; addPoints median of 5 on a plain ctx, clock stopped after a 1x1 getImageData fence on the buffer + target;");
  console.log("  commit = prepareStrokeCommit + buf.commit + fence; ops from ONE separate untimed Proxy-counted run)");
  console.log(`${pad("brush", 11)} ${pad("size", 4, true)} ${pad("add ms", 8, true)} ${pad("commit", 7, true)} ${pad("ops", 7, true)} ${pad("ops/dab", 7, true)} ${pad("~dabs", 6, true)} ${pad("ms/100dab", 9, true)} ${pad("us/op", 6, true)} ${pad("save", 5, true)} ${pad("gID", 4, true)}`);
  for (const [brush, sizes] of Object.entries(timing)) {
    for (const [size, t] of Object.entries(sizes)) {
      console.log(`${pad(brush, 11)} ${pad(size, 4, true)} ${pad(t.addMsMedian, 8, true)} ${pad(t.commitMsMedian, 7, true)} ${pad(t.ops, 7, true)} ${pad(t.opsPerDab, 7, true)} ${pad(t.dabsEst, 6, true)} ${pad(t.msPer100Dabs ?? "-", 9, true)} ${pad(t.usPerOp ?? "-", 6, true)} ${pad(t.saveCalls, 5, true)} ${pad(t.getImageDataOnDrawPath, 4, true)}`);
    }
  }
  const kmRows = Object.entries(timing).flatMap(([brush, sizes]) => Object.entries(sizes).filter(([, t]) => t.km).map(([size, t]) => [brush, size, t]));
  if (kmRows.length) {
    console.log("\nKM PATH (Stage 3; cpu = the dab walk against a no-op ctx, with vs without a sampling mix map, the pigment math + bucket bookkeeping alone, best-of-N;");
    console.log(`  Δcpu per 100 dabs is what the budget gates: ${KM_BUDGET} ms on the GPU renderer, ${KM_BUDGET_SOFTWARE} ms on the software one (its ring re-tints); this run: ${kmBudget}.`);
    console.log("  raster = the same stroke rasterised over blank paper / solid / gradient under-paint (best-of-N, prefetched map): context only)");
    console.log(`  Δscrub / Δvscrub = the same walk (green) over a red / blue scrub painted in its own model, km / vivid: the tint churn a solid fill hides (gate: Δvscrub <= Δscrub + ${VIVID_SCRUB_MARGIN} and <= ${VIVID_SCRUB_CEILING}).`);
    console.log("  Δwscrub = the washes' vivid scrub walk with wetBlend \"over\" on it (wetfix; same gate as Δvscrub)");
    console.log(`${pad("brush", 11)} ${pad("size", 4, true)} ${pad("path", 4)} ${pad("cpu", 7, true)} ${pad("cpu+km", 7, true)} ${pad("Δcpu/100", 9, true)} ${pad("Δvivid", 8, true)} ${pad("Δscrub", 8, true)} ${pad("Δvscrub", 8, true)} ${pad("Δwscrub", 8, true)} ${pad("blank", 7, true)} ${pad("solid", 7, true)} ${pad("grad", 7, true)} ${pad("Δsolid", 8, true)} ${pad("Δgrad", 8, true)}`);
    for (const [brush, size, t] of kmRows) {
      const k = t.km;
      const over = (v) => v != null && v > kmBudget;
      const wetoverFlag = WETOVER_TIMING_BRUSHES.includes(brush) && k.wet && vividScrubOver(k.wetoverScrubCpuDeltaPer100Dabs, k.scrubCpuDeltaPer100Dabs);
      const flag = over(k.cpuDeltaPer100Dabs) || over(k.vividCpuDeltaPer100Dabs) || vividScrubOver(k.vividScrubCpuDeltaPer100Dabs, k.scrubCpuDeltaPer100Dabs) || wetoverFlag ? "  OVER BUDGET" : "";
      console.log(`${pad(brush, 11)} ${pad(size, 4, true)} ${pad(k.wet ? "wet" : "dry", 4)} ${pad(k.cpuMsNoMix, 7, true)} ${pad(k.cpuMsMix, 7, true)} ${pad(k.cpuDeltaPer100Dabs ?? "-", 9, true)} ${pad(k.vividCpuDeltaPer100Dabs ?? "-", 8, true)} ${pad(k.scrubCpuDeltaPer100Dabs ?? "-", 8, true)} ${pad(k.vividScrubCpuDeltaPer100Dabs ?? "-", 8, true)} ${pad(k.wetoverScrubCpuDeltaPer100Dabs ?? "-", 8, true)} ${pad(k.addMsMinBlank, 7, true)} ${pad(k.addMsMinSolid, 7, true)} ${pad(k.addMsMinGradient, 7, true)} ${pad(k.deltaPer100DabsSolid ?? "-", 8, true)} ${pad(k.deltaPer100DabsGradient ?? "-", 8, true)}${flag}`);
    }
  }
}
const strokes = report.scenarios.strokes?.report || {};
if (Object.keys(strokes).length) {
  console.log("\nPEN-UP POP (preview = buffer over the paper at opacity, source-over; commit = prepareStrokeCommit passes + the same commit; on white over the buffer bbox;");
  console.log("  bbox = mean |Δ|/255 over the whole bbox, stroke = over pixels the stroke touched, max = largest channel Δ, moved = stroke px with Δ > 2; worst of the 2 strokes per tile)");
  console.log(`${pad("brush", 11)} ${pad("size", 4, true)} ${pad("bbox", 8, true)} ${pad("stroke", 8, true)} ${pad("max", 4, true)} ${pad("moved", 6, true)} ${pad("stroke px", 10, true)}`);
  for (const [brush, sizes] of Object.entries(strokes)) {
    for (const [size, s] of Object.entries(sizes)) {
      const p = s.penUpPop?.worst;
      if (!p) continue;
      console.log(`${pad(brush, 11)} ${pad(size, 4, true)} ${pad(p.meanDelta, 8, true)} ${pad(p.meanDeltaStroke, 8, true)} ${pad(p.maxDelta, 4, true)} ${pad(p.changedFraction, 6, true)} ${pad(p.strokePixels, 10, true)}`);
    }
  }
}
const determinism = report.scenarios.determinism?.report || {};
if (Object.keys(determinism).length) {
  console.log("\nDETERMINISM (size 32: rerun = two fresh renderers, same seed, per-point flow; batch = 1-point vs 7-point feeding into pre-sized buffers;");
  console.log("  growCopy = per-point-grow flow vs pre-sized buffer, informational: a buffer grow's drawImage copy is not pixel-lossless)");
  for (const [brush, d] of Object.entries(determinism)) {
    const kmOk = !d.km || (d.km.rerunIdentical && d.km.batchIdentical);
    const vividOk = !d.vivid || Object.values(d.vivid).every((v) => v.rerunIdentical && v.batchIdentical);
    const flag = d.rerunIdentical && d.batchIdentical && kmOk && vividOk ? "ok  " : "FAIL";
    const batchNote = d.batchIdentical ? "" : ` (diff ${d.batching.differingPixels}px, max delta ${d.batching.maxChannelDelta})`;
    const grow = d.growCopy.lossless ? "lossless" : `${d.growCopy.differingPixels}px raw<=${d.growCopy.maxChannelDelta} visible<=${d.growCopy.maxVisibleDelta}`;
    const km = d.km ? ` km(${d.km.wet ? "wet" : "dry"}): rerun=${d.km.rerunIdentical} batch=${d.km.batchIdentical}${d.km.batchIdentical ? "" : ` (diff ${d.km.batching.differingPixels}px)`}` : "";
    const vivid = d.vivid ? Object.entries(d.vivid).map(([w, v]) => ` vivid(${w}): rerun=${v.rerunIdentical} batch=${v.batchIdentical}${v.batchIdentical ? "" : ` (diff ${v.batching.differingPixels}px)`}`).join("") : "";
    console.log(`  ${flag} ${pad(brush, 11)} rerun=${d.rerunIdentical} batch=${d.batchIdentical}${batchNote} painted=${d.paintedPixels} growCopy=${grow}${km}${vivid}`);
  }
}
const mixing = report.scenarios.mixing?.report || {};
if (Object.keys(mixing).length) {
  console.log("\nMIXING overlap mean RGB on white (yellow #f9d423 × blue #1e88e5, size 40) with HSL hue° / saturation; gate = yellow over blue hue 70..170, sat >= 0.2 (watercolor, Wet Wash: dry only, sat >= 0.08)");
  console.log(`${pad("brush", 11)} ${pad("dry yellow/blue", 30)} ${pad("dry blue/yellow", 30)} ${pad("wet yellow/blue", 30)} ${pad("wet blue/yellow", 30)}`);
  const cellText = (v) => (v ? `[${v.overlapMeanRgb}] h${v.hue} s${v.sat}` : "-");
  for (const [brush, cells] of Object.entries(mixing)) {
    console.log(`${pad(brush, 11)} ${pad(cellText(cells.dry_yellowOverBlue), 30)} ${pad(cellText(cells.dry_blueOverYellow), 30)} ${pad(cellText(cells.wet_yellowOverBlue), 30)} ${pad(cellText(cells.wet_blueOverYellow), 30)}`);
  }
  const recoveries = Object.entries(mixing).filter(([, cells]) => cells.recovery);
  if (recoveries.length) {
    console.log("\nCARRY RECOVERY (wet yellow, size 40, across a 200px blue patch then 300px of paper: on patch → just after → last 20%; gate = last 20% closer to the brush color than to blue)");
    for (const [brush, cells] of recoveries) {
      const r = cells.recovery;
      console.log(`  ${r.recovered ? "ok  " : "FAIL"} ${pad(brush, 11)} patch [${r.onPatchMeanRgb}] h${r.onPatch.hue}  after [${r.justAfterMeanRgb}]  last20% [${r.lastFifthMeanRgb}] h${r.lastFifth.hue}  d(brush)=${r.distanceToBrush} d(blue)=${r.distanceToBlue}`);
    }
  }
  const sampleFree = report.scenarios.mixing?.sampleFree || {};
  if (Object.keys(sampleFree).length) {
    console.log("\nSAMPLE-FREE brushes (the stroke pair with a mix map, dry and wet, must hash identical to one without; overlap on white for reference)");
    for (const [brush, s] of Object.entries(sampleFree)) {
      console.log(`  ${s.dryIdentical && s.wetIdentical ? "ok  " : "FAIL"} ${pad(brush, 11)} overlap [${s.overlapMeanRgb}] h${s.hue} s${s.sat}  dryIdentical=${s.dryIdentical} wetIdentical=${s.wetIdentical}`);
    }
  }
  const failed = (report.scenarios.mixing?.checks || []).filter((c) => !c.pass);
  console.log(failed.length ? `  ${failed.length} mixing check(s) FAILED` : `  all ${(report.scenarios.mixing?.checks || []).length} mixing checks passed`);
}
const vividRun = report.scenarios.vivid;
if (vividRun) {
  const v = vividRun.report || {};
  console.log("\nVIVID (brushmix; mixModel \"vivid\" through an explicit dab override; OKLab on white: median pixel chroma C, gray = painted px with C < 0.04;");
  console.log("  gates: red over blue median C >= 0.08 and gray <= 5%; scrub gray <= 5% after strokes 2, 4, 10; oil many median C >= 0.08; km shown for contrast)");
  const cell = (st) => (st ? `C ${st.medianC} gray ${Math.round(st.gray * 100)}%` : "-");
  for (const [brush, cells] of Object.entries(v.redOverBlue || {})) {
    console.log(`  ${pad(brush, 15)} red/blue dry: km ${pad(cell(cells.dry_km), 18)} vivid ${pad(cell(cells.dry_vivid), 18)}  wet: km ${pad(cell(cells.wet_km), 18)} vivid ${cell(cells.wet_vivid)}`);
  }
  for (const [brush, sets] of Object.entries(v.scrub || {})) {
    const row = Object.entries(sets).map(([k, series]) => `${k} ${series.map((st) => `${st.strokes}:${Math.round(st.gray * 100)}%`).join(" ")}`).join("  ");
    console.log(`  ${pad(brush, 15)} scrub gray after 2/4/10: ${row}`);
  }
  for (const [k, st] of Object.entries(v.many || {})) console.log(`  ${pad(k, 15)} many: ${cell(st)}`);
  if (v.digest) console.log(`  digest ${v.digest.same ? "matches" : "DIFFERS from"} the pinned constants (${v.digest.userAgent})`);
  const failedV = (vividRun.checks || []).filter((c) => !c.pass);
  console.log(failedV.length ? `  ${failedV.length} vivid check(s) FAILED` : `  all ${(vividRun.checks || []).length} vivid checks passed`);
}
const wetoverRun = report.scenarios.wetover;
if (wetoverRun) {
  const w = wetoverRun.report || {};
  const p = (v) => `${Math.round(v * 1000) / 10}%`;
  console.log("\nWETOVER (wetfix; wet Watercolor / Wet Wash with { mixModel: \"vivid\", wetBlend: \"over\" } against vivid without the field; OKLab on white, gray = painted px with C < 0.04;");
  console.log("  gates: pairs and scrubs gray <= 5%, scrub L after 10 >= 0.30, many median <= 10% and worst <= 20% over the 10 fixed layouts, median <= 10% over 40 random ones (tail reported), line L rise <= 0.03, stripes / checker keep >= 25%,");
  console.log("  thin under-paint not darker (0.01) or grayer than vivid, lighten <= +0.04 and no pixel up > 7 levels, pop <= 0.024, 0 px changed outside, dry / no-field identical, pen-up <= 1.2x)");
  for (const [brush, sets] of Object.entries(w.scrub || {})) {
    const row = Object.entries(sets).filter(([k]) => k.endsWith("_over")).map(([k, series]) => `${k.replace("_over", "")} ${series.map((st) => `${st.strokes}:${p(st.gray)}`).join(" ")} L${series[series.length - 1].L.toFixed(2)}`).join("  ");
    console.log(`  ${pad(brush, 15)} scrub gray after 2/4/10: ${row}`);
  }
  for (const [brush, rows] of Object.entries(w.many || {})) {
    const cell = (k) => (rows[k] ? `median ${p(rows[k].median)} worst ${p(rows[k].worst)}` : "-");
    console.log(`  ${pad(brush, 15)} many (10 layouts) op 1: over ${cell("over_op1")} (vivid ${cell("vivid_op1")})  op 0.86: over ${cell("over_op0.86")} (vivid ${cell("vivid_op0.86")})`);
  }
  // Tester D2: 40 seeded random layouts; median gated, the tail reported.
  for (const [brush, rows] of Object.entries(w.manyRandom || {})) {
    const cell = (k) => {
      const r = rows[k];
      return r ? `median ${p(r.median)} p90 ${p(r.p90)} worst ${p(r.worst)} (vivid ${p(r.worstLayout.vividGray)}), ${r.aboveTail} of ${r.layouts} above 20%` : "-";
    };
    console.log(`  ${pad(brush, 15)} many (${rows.over_op1?.layouts ?? "?"} random layouts) op 1: ${cell("over_op1")}  op 0.86: ${cell("over_op0.86")}`);
  }
  for (const [brush, rows] of Object.entries(w.lines || {})) {
    const over = rows.filter((r) => r.model === "over").map((r) => r.rise);
    const vivid = rows.filter((r) => r.model === "vivid").map((r) => r.rise);
    console.log(`  ${pad(brush, 15)} line L rise: over ${Math.min(...over).toFixed(3)} .. ${Math.max(...over).toFixed(3)} (vivid ${Math.min(...vivid).toFixed(3)} .. ${Math.max(...vivid).toFixed(3)})`);
  }
  for (const [brush, rows] of Object.entries(w.texture || {})) {
    const fine = (m) => rows.filter((r) => r.model === m && (r.under === "stripes2" || r.under === "checker4")).map((r) => r.keep);
    console.log(`  ${pad(brush, 15)} stripes / checker kept after 3 passes: over ${p(Math.min(...fine("over")))} .. ${p(Math.max(...fine("over")))} (vivid ${p(Math.min(...fine("vivid")))} .. ${p(Math.max(...fine("vivid")))})`);
  }
  for (const [brush, cells] of Object.entries(w.thin || {})) {
    const dl = cells.map((c) => c.overL - c.vividL);
    console.log(`  ${pad(brush, 15)} thin under-paint: over - vivid L ${Math.min(...dl).toFixed(3)} .. ${Math.max(...dl).toFixed(3)}, grayer than vivid in ${cells.filter((c) => c.overGray > c.vividGray).length} of ${cells.length}`);
  }
  for (const [brush, rows] of Object.entries(w.lighten || {})) {
    const px = (k) => Math.max(...rows.map((r) => r[k] ?? NaN));
    console.log(`  ${pad(brush, 15)} lighten: patch L change over ${Math.min(...rows.map((r) => r.over)).toFixed(3)} .. ${Math.max(...rows.map((r) => r.over)).toFixed(3)} (vivid ${Math.min(...rows.map((r) => r.vivid)).toFixed(3)} .. ${Math.max(...rows.map((r) => r.vivid)).toFixed(3)}); largest pixel luminosity rise ${px("overMaxRise")} of 255, up to ${px("overLighter2")} px lighter by > 2 (vivid ${px("vividMaxRise")})`);
  }
  for (const [brush, cells] of Object.entries(w.pop || {})) {
    const vals = (m) => Object.entries(cells).filter(([k]) => k.endsWith(`_${m}`)).map(([, v]) => v);
    console.log(`  ${pad(brush, 15)} pen-up pop: over ${Math.min(...vals("over"))} .. ${Math.max(...vals("over"))} (vivid ${Math.min(...vals("vivid"))} .. ${Math.max(...vals("vivid"))})`);
  }
  for (const [brush, rows] of Object.entries(w.outside || {})) {
    console.log(`  ${pad(brush, 15)} outside: ${rows.reduce((n, r) => n + r.outsideChanged, 0)} of ${rows.reduce((n, r) => n + r.outsidePx, 0)} px changed`);
  }
  for (const [brush, t] of Object.entries(w.penUp || {})) {
    const second = t.sets > 1 ? `; first set ${t.firstSetRatio}x, so a second set ran` : "";
    const c = t.commitOnly || {};
    console.log(`  ${pad(brush, 15)} pen-up (${t.renderer}, spec fence, ${t.rounds} paired rounds): median ${t.overMs} ms with the field, ${t.vividMs} ms without; median per-round ratio ${t.ratio}x${second}; commit only ${c.overMs} / ${c.vividMs} ms, ${c.ratio}x (not gated)`);
  }
  const failedW = (wetoverRun.checks || []).filter((c) => !c.pass);
  console.log(failedW.length ? `  ${failedW.length} wetover check(s) FAILED` : `  all ${(wetoverRun.checks || []).length} wetover checks passed`);
}
const mixPrefetch = report.scenarios.mixPrefetch?.report || {};
if (Object.keys(mixPrefetch).length) {
  console.log("\nMIX PREFETCH (idle prefetch + invalidatePrefetch vs the lazy flush, same op script; A = commit → eraser → wet stroke, B = commit → wet → eraser → wet;");
  console.log("  equivalent = the dabs read the same sample bytes in the same order AND the pixels match (GPU renderer: a <= 1-unit wobble is tolerated), gates;");
  console.log("  teeth = the naive prefetch (no invalidate) reads different bytes than lazy on A, gates)");
  for (const [brush, scripts] of Object.entries(mixPrefetch)) {
    const a = scripts.A;
    const b = scripts.B;
    const flag = a.equivalent && a.teeth && b.equivalent ? "ok  " : "FAIL";
    const px = (s) => (s.pixelDiff && s.pixelDiff.differingPixels ? ` px≠${s.pixelDiff.differingPixels}(Δ${s.pixelDiff.maxVisibleDelta}${s.pixelDiff.toleratedGpuWobble ? ", gpu wobble" : ""})` : "");
    console.log(`  ${flag} ${pad(brush, 11)} A: equivalent=${a.equivalent} samples=${a.samplesEquivalent}(${a.samplesNonNull} read) teeth=${a.teeth}${px(a)} [lazy ${a.hashes.lazy} prefetch ${a.hashes.prefetch} naive ${a.hashes.naive}]  B: equivalent=${b.equivalent} samples=${b.samplesEquivalent}${px(b)} [lazy ${b.hashes.lazy} prefetch ${b.hashes.prefetch}]`);
  }
}
if (report.scenarios.smudge) {
  const s = report.scenarios.smudge.report;
  console.log("\nSMUDGE (legacy square vs v3 drag / blend over a red|blue field, size 40, strength 0.6, pressure 0.7; boundary band mean on white before=[" + s.boundaryMeanBefore + "];");
  console.log("  edge = max / p99 color step ACROSS the motion inside the passes' bands, corners = px with a strong step along AND across, v3 must be below legacy)");
  console.log(`${pad("mode", 8)} ${pad("after", 16)} ${pad("blended", 8, true)} ${pad("edge max", 9, true)} ${pad("p99", 5, true)} ${pad("corners", 8, true)} ${pad("points", 7, true)} ${pad("ms", 8, true)}`);
  for (const [mode, m] of Object.entries(s.modes || {})) {
    console.log(`${pad(mode, 8)} ${pad(`[${m.boundaryMeanAfter}]`, 16)} ${pad(m.blendedColumnsAtRow150, 8, true)} ${pad(m.edge.maxAcross, 9, true)} ${pad(m.edge.p99Across, 5, true)} ${pad(m.edge.corners, 8, true)} ${pad(m.pointsFed, 7, true)} ${pad(m.ms, 8, true)}`);
  }
  if (s.carry) {
    console.log("\nSMUDGE CARRY (a stroke from inside a red field onto 300px of paper: mean on white of the first 4 dabs past the field, and of the last 15% of the tail;");
    console.log("  gate: drag first band closer to red than paper, drag + blend last band closer to paper than red)");
    for (const [mode, c] of Object.entries(s.carry)) {
      console.log(`  ${pad(mode, 6)} first ${c.firstBandPx}px [${c.firstMeanRgb}] d(red)=${c.firstToRed} d(paper)=${c.firstToPaper}   last 15% [${c.lastMeanRgb}] d(red)=${c.lastToRed} d(paper)=${c.lastToPaper}`);
    }
  }
  if (s.timing) {
    console.log(`\nSMUDGE TIMING (700-px 600-point stroke through a red|blue band, size 40, pressure 0.7; median of 3 fenced runs; dabs from one Proxy-counted run; budget ${smudgeBudget} ms/dab for drag / blend at ${SMUDGE_BUDGET_SIZE} on the ${report.renderer} renderer)`);
    console.log(`${pad("canvas", 10)} ${pad("mode", 7)} ${pad("add ms", 9, true)} ${pad("commit", 7, true)} ${pad("dabs", 5, true)} ${pad("ms/dab", 8, true)} ${pad("draws", 6, true)} ${pad("save", 5, true)} ${pad("gID", 4, true)}  runs`);
    for (const [size, modes] of Object.entries(s.timing)) {
      for (const [mode, t] of Object.entries(modes)) {
        const over = size === SMUDGE_BUDGET_SIZE && mode !== "legacy" && t.msPerDab != null && t.msPerDab > smudgeBudget ? "  OVER BUDGET" : "";
        console.log(`${pad(size, 10)} ${pad(mode, 7)} ${pad(t.msMedian, 9, true)} ${pad(t.commitMsMedian ?? 0, 7, true)} ${pad(t.dabs, 5, true)} ${pad(t.msPerDab ?? "-", 8, true)} ${pad(t.targetDraws, 6, true)} ${pad(t.saveCalls, 5, true)} ${pad(t.getImageDataOnDrawPath, 4, true)}  [${t.msRuns.join(", ")}]${over}`);
      }
    }
  }
  if (s.determinism) {
    for (const [mode, d] of Object.entries(s.determinism)) {
      const flag = d.rerunIdentical && d.batchIdentical ? "ok  " : "FAIL";
      console.log(`  ${flag} smudge ${pad(mode, 6)} rerun=${d.rerunIdentical} batch=${d.batchIdentical}${d.batchIdentical ? "" : ` (diff ${d.batching.differingPixels}px, max delta ${d.batching.maxChannelDelta})`} painted=${d.paintedPixels}`);
    }
  }
  const failed = (s.checks || []).filter((c) => !c.pass);
  console.log(failed.length ? `  ${failed.length} smudge check(s) FAILED` : `  all ${(s.checks || []).length} smudge checks passed`);
}
if (goldenResult) {
  printGolden(goldenResult);
  if (mode === "golden-record") {
    console.log(`  recorded → ${GOLDEN_FILE}`);
  }
  if (mode === "golden-append") {
    if (failures.length) {
      console.error(`  golden-append: NOT written, ${failures.length} failure(s) below; golden.json is unchanged`);
    } else if (!goldenResult.added.length && goldenResult.appendOut.fixture === goldenResult.golden.fixture) {
      console.log("  golden-append: nothing to append, golden.json is unchanged");
    } else {
      fs.writeFileSync(GOLDEN_FILE, `${JSON.stringify(goldenResult.appendOut, null, 2)}\n`);
      console.log(`  golden-append: appended ${goldenResult.added.length ? goldenResult.added.join(", ") : "no group (fixture hash only)"} → ${GOLDEN_FILE}`);
    }
  }
}
console.log(`\nIMAGES: ${Object.keys(report.images).length} written to ${outDir}`);
for (const [name, info] of Object.entries(report.images)) {
  console.log(`  ${pad(name, 30)} ${info.width}x${info.height} non-white ${info.nonWhite} (${info.nonWhiteFraction}) ${info.blank ? "BLANK" : "ok"}`);
}
console.log(`report: ${path.join(outDir, "lab-report.json")}`);

if (failures.length) {
  console.error(`\nbrush-lab: ${failures.length} failure(s):`);
  for (const f of failures) {
    console.error(`  [${f.scenario}] ${f.error}`);
  }
  process.exit(1);
}
console.log("\nbrush-lab: all scenarios passed");
process.exit(0);
