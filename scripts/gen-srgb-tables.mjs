// Writes src/utils/srgbTables.js ONCE, then that file is frozen data.
//
// The two tables (sRGB byte -> linear light, and the linear value at every
// byte midpoint k + 0.5) are what paintMix.js's "vivid" pigment mix reads
// instead of calling Math.pow: literal doubles round-trip exactly in every
// JS engine, while Math.pow does not (32 of the 256 sRGB-to-linear entries
// differ in the last bit between V8 12.4 / Node 22 and V8 14.x / Node 26).
// Every vivid stroke ever saved replays through these exact numbers, so:
//
//   NEVER regenerate src/utils/srgbTables.js after deploy A. A newer Node's
//   Math.pow writes different last bits and would repaint every vivid stroke.
//   A retune is a new mixModel value with its own tables, never an edit here.
//
//   node scripts/gen-srgb-tables.mjs                      # write, refuses if the file exists
//   node scripts/gen-srgb-tables.mjs --force-new-tables   # overwrite (allowed ONLY before deploy A)
//   node scripts/gen-srgb-tables.mjs --verify             # check the committed file, exit 1 on any problem
//
// --verify never compares bytes with a fresh generation (that differs between
// engine versions by design). It checks that the committed file holds 256 and
// 255 strictly increasing entries, each within 1e-15 relative of this
// engine's Math.pow formula, that every midpoint lies strictly between its
// two neighbors, and that the binary search paintMix uses maps every table
// entry back to its own byte. test/paint-mix.test.mjs also pins the file's
// SHA-256.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_FILE = path.join(ROOT, "src/utils/srgbTables.js");
const REL_TOL = 1e-15;

// The sRGB transfer curve (IEC 61966-2-1), in this engine's Math.pow.
const toLinear = (x) => (x > 0.04045 ? Math.pow((x + 0.055) / 1.055, 2.4) : x / 12.92);
const expectedLinear = () => Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
const expectedMidpoints = () => Array.from({ length: 255 }, (_, k) => toLinear((k + 0.5) / 255));

// 17 significant digits round-trip a double exactly; trailing zeros dropped.
// Every value here sits in [1e-4, 1], so toPrecision stays in fixed notation.
const fmt = (values) => values.map((v) => {
  if (v === 0) return "0";
  if (v === 1) return "1";
  const text = v.toPrecision(17);
  if (/e/i.test(text)) throw new Error(`unexpected exponent form for ${v}`);
  return text.replace(/0+$/, "").replace(/\.$/, "");
}).join(", ");

function render() {
  const lin = expectedLinear();
  const mid = expectedMidpoints();
  for (const values of [lin, mid]) {
    const back = JSON.parse(`[${fmt(values)}]`);
    if (!back.every((v, i) => v === values[i])) throw new Error("a literal does not round-trip");
  }
  return [
    `// FROZEN DATA, written once by scripts/gen-srgb-tables.mjs (Node ${process.version}).`,
    "// Never regenerate or edit: every \"vivid\" paint stroke ever saved replays",
    "// through these exact doubles (src/utils/paintMix.js). They are literals so",
    "// no engine's Math.pow is involved at load or at run time.",
    "//   SRGB_TO_LINEAR[i]   = linear light of sRGB byte i (0..255)",
    "//   LINEAR_MIDPOINTS[k] = linear light at sRGB k + 0.5 (0..254), the",
    "//                         rounding thresholds for linear -> byte",
    `export const SRGB_TO_LINEAR = new Float64Array([${fmt(lin)}]);`,
    `export const LINEAR_MIDPOINTS = new Float64Array([${fmt(mid)}]);`,
    "",
  ].join("\n");
}

// Reads the committed file as data (no import, no eval): two array literals.
function parseTables(source) {
  const grab = (name) => {
    const match = new RegExp(`export const ${name} = new Float64Array\\(\\[([^\\]]*)\\]\\);`).exec(source);
    if (!match) throw new Error(`${name} not found`);
    return match[1].split(",").map((s) => {
      const text = s.trim();
      if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error(`${name}: not a plain decimal literal: ${text}`);
      return Number(text);
    });
  };
  return { lin: grab("SRGB_TO_LINEAR"), mid: grab("LINEAR_MIDPOINTS") };
}

// The same binary search as paintMix.js linearToByte.
function linearToByte(mid, x) {
  if (!(x > mid[0])) return 0;
  if (x >= mid[254]) return 255;
  let lo = 0;
  let hi = 254;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (mid[m] <= x) lo = m;
    else hi = m;
  }
  return lo + 1;
}

function verify() {
  const problems = [];
  let tables;
  try {
    tables = parseTables(fs.readFileSync(OUT_FILE, "utf8"));
  } catch (error) {
    console.error(`gen-srgb-tables: --verify cannot read ${path.relative(ROOT, OUT_FILE)}: ${error.message}`);
    process.exit(1);
  }
  const { lin, mid } = tables;
  if (lin.length !== 256) problems.push(`SRGB_TO_LINEAR has ${lin.length} entries, expected 256`);
  if (mid.length !== 255) problems.push(`LINEAR_MIDPOINTS has ${mid.length} entries, expected 255`);
  if (lin[0] !== 0) problems.push(`SRGB_TO_LINEAR[0] is ${lin[0]}, expected 0`);
  if (lin[255] !== 1) problems.push(`SRGB_TO_LINEAR[255] is ${lin[255]}, expected 1`);
  let worst = 0;
  const check = (name, values, expected) => {
    for (let i = 0; i < values.length; i += 1) {
      if (i > 0 && !(values[i] > values[i - 1])) problems.push(`${name}[${i}] is not above [${i - 1}]`);
      const e = expected[i];
      const rel = e === 0 ? Math.abs(values[i]) : Math.abs(values[i] - e) / e;
      if (rel > worst) worst = rel;
      if (!(rel <= REL_TOL)) problems.push(`${name}[${i}] = ${values[i]} is ${rel} relative from this engine's Math.pow (${e})`);
    }
  };
  check("SRGB_TO_LINEAR", lin, expectedLinear());
  check("LINEAR_MIDPOINTS", mid, expectedMidpoints());
  if (lin.length === 256 && mid.length === 255) {
    for (let k = 0; k < 255; k += 1) {
      if (!(mid[k] > lin[k] && mid[k] < lin[k + 1])) problems.push(`LINEAR_MIDPOINTS[${k}] is not strictly between SRGB_TO_LINEAR[${k}] and [${k + 1}]`);
    }
    for (let i = 0; i < 256; i += 1) {
      const back = linearToByte(mid, lin[i]);
      if (back !== i) problems.push(`linearToByte(SRGB_TO_LINEAR[${i}]) is ${back}`);
    }
  }
  if (problems.length) {
    console.error(`gen-srgb-tables: --verify FAILED (${problems.length} problem(s)) under Node ${process.version}:`);
    for (const p of problems.slice(0, 40)) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`gen-srgb-tables: ${path.relative(ROOT, OUT_FILE)} verified under Node ${process.version} (V8 ${process.versions.v8}): 256 + 255 strictly increasing entries, worst relative distance from this engine's Math.pow ${worst.toExponential(2)} (tolerance ${REL_TOL}), every byte round-trips`);
}

const args = process.argv.slice(2);
if (args.includes("--verify")) {
  verify();
  process.exit(0);
}
if (fs.existsSync(OUT_FILE) && !args.includes("--force-new-tables")) {
  console.error(`gen-srgb-tables: ${path.relative(ROOT, OUT_FILE)} exists and is FROZEN data; refusing to overwrite.`);
  console.error("  Regenerating it after deploy A repaints every saved vivid stroke. Use --verify to check it.");
  console.error("  (--force-new-tables exists only for the first write, before deploy A.)");
  process.exit(1);
}
const text = render();
fs.writeFileSync(OUT_FILE, text);
console.log(`gen-srgb-tables: wrote ${path.relative(ROOT, OUT_FILE)} (${text.length} chars) under Node ${process.version}`);
