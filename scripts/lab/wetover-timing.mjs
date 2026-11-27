// wetfix (spec 8 and 10.2): the pen-up cost of a wet Watercolor / Wet Wash
// stroke with wetBlend "over" against the same stroke without it, under a
// CPU throttle (a slow phone's stand-in).
//
//   node scripts/lab/wetover-timing.mjs [--rounds 9] [--rate 4] [--max 1.2] [--gpu]
//                                       [--size 40] [--length 1100]
//
// The current engine (src/utils/brushes.js, mixMap.js, strokeBuffer.js) is
// bundled in memory with vite's build API (no dev server, no port) and loaded
// into ONE headless Chromium page (Playwright). Per brush and round, the
// lab's pen-up geometry (scripts/lab/index.html, wetover "pen-up"): a
// 1200 x 300 canvas, six wet strokes of paint, then an 1100 px wet stroke in
// #e84393 at size 40, whose pen-up is timed. The two configs ({ mixModel:
// "vivid" } and { mixModel: "vivid", wetBlend: "over" }) run back to back in
// each round, the order alternating, so both see the same machine load; CDP
// Emulation.setCPUThrottlingRate slows the page `--rate` times. A port of the
// spec's rev/timing-rev.mjs, so no step depends on a scratch file. Software
// raster by default (the lab's renderer); `--gpu` launches with the lab's
// GPU_ARGS instead (Windows ANGLE / D3D11).
//
// Gate (tester D1, fix round 1, the same as the lab's pen-up row): the time
// is the spec's pen-up fence (section 8, where the budget and its measured
// 1.08 to 1.09 at 4x come from): from a drained target, so the buffer's
// pending dab raster is inside, through prepareStrokeCommit + buf.commit + a
// 1x1 fence. Exits 1 when, for any brush, the median of the per-round ratios
// (with the field / without) exceeds `--max`. The commit-only time (buffer
// drained first, the fence this script gated before) is printed next to it,
// not gated. The six under-strokes are painted once per brush and config
// (untimed) and copied into each round's canvas: the same pixels a repaint
// gives (fixed seeds), so more rounds fit in the same time.
//
// `--size` and `--length` (tester D3, fix round 1) scale the geometry: the
// brush size of every stroke and the timed stroke's length in px (the
// under-strokes stretch with it, the canvas grows to fit). The defaults are
// the lab's geometry above; the pen-up cost grows with the stroke's area, so
// a big phone stroke (for example --size 90 --length 1600) costs more than
// the default row in absolute ms. Real phones: spec 10.4, before B2.
/* global window, document */ // the page functions below run in Chromium, via page.evaluate
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { build } from "vite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const argNum = (flag, fallback) => {
  const i = args.indexOf(flag);
  if (i === -1) return fallback;
  const v = Number(args[i + 1]);
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`wetover-timing: ${flag} needs a positive number`);
    process.exit(1);
  }
  return v;
};
const rounds = Math.round(argNum("--rounds", 9));
const rate = argNum("--rate", 4);
const max = argNum("--max", 1.2);
const useGpu = args.includes("--gpu");
const size = argNum("--size", 40);
const length = Math.round(argNum("--length", 1100));
const GPU_ARGS = ["--use-angle=d3d11", "--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--enable-accelerated-2d-canvas"];
const BRUSHES = ["watercolor", "watercolor-wet"];

// Bundle engine modules into an IIFE (global `name`) without touching the
// repo: the entry file lives in a fresh temp dir and is removed afterwards.
// Also used by wetover-oldclient.mjs.
export async function bundleEngine(utilsDir, modules, name = "ENGINE") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wetover-bundle-"));
  try {
    const entry = path.join(dir, "entry.js");
    fs.writeFileSync(entry, modules.map((m) => `export * from ${JSON.stringify(path.join(utilsDir, `${m}.js`))};`).join("\n"));
    const res = await build({
      configFile: false,
      logLevel: "silent",
      root: dir,
      publicDir: false,
      build: { write: false, minify: false, lib: { entry, formats: ["iife"], name, fileName: () => "engine.js" } },
    });
    const out = Array.isArray(res) ? res[0] : res;
    return out.output[0].code;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Runs inside the page: one timed pen-up per call.
function pageSetup(size, length) {
  const E = window.ENGINE;
  const q4 = (v) => Math.round(v * 4) / 4;
  const paint = (ctx, mix, brush, points, { color, seed, dab, time = false }) => {
    const authoring = E.getAuthoringDab(brush);
    const settings = { brush, color, size, opacity: 1, variation: 0, seed, v: authoring.version, dab: { ...authoring.dab, ...dab }, wet: true };
    const { buf, renderer, fx, pad, opacity } = E.makeStrokeEntryCore(settings, mix.sample);
    for (const p of points) {
      if (buf.ensure(p.x, p.y, pad).overflow) {
        E.prepareStrokeCommit(buf, renderer, fx, false);
        buf.commit(ctx, opacity);
        mix.markDirty(buf.bounds());
        buf.reset();
        buf.ensure(p.x, p.y, pad);
      }
      renderer.addPoints(buf.getCtx(), [p], buf.base());
    }
    let out = null;
    let tA = 0;
    let tB = 0;
    if (time) {
      ctx.getImageData(0, 0, 1, 1); // the target drained
      tA = performance.now(); // the spec's fence: the buffer's pending dab raster is inside
      buf.getCtx().getImageData(0, 0, 1, 1);
      tB = performance.now(); // commit only
    }
    E.prepareStrokeCommit(buf, renderer, fx);
    buf.commit(ctx, opacity);
    if (time) {
      ctx.getImageData(0, 0, 1, 1); // fence: the commit has landed
      const tC = performance.now();
      out = { penUpMs: tC - tA, commitMs: tC - tB };
    }
    mix.markDirty(buf.bounds());
    buf.dispose();
    return out;
  };
  const tw = Math.max(1200, length + 100);
  const th = Math.max(300, 220 + 2 * size);
  const step = 3.7 * (length / 1100); // the under-strokes span the timed one
  const under = new Map();
  const underOf = (brush, dab) => {
    const key = `${brush}|${JSON.stringify(dab)}`;
    if (!under.has(key)) {
      const work = document.createElement("canvas");
      work.width = tw;
      work.height = th;
      const ctx = work.getContext("2d");
      const mix = E.createMixMap(() => work, tw, th);
      const cols = ["#e53935", "#fbd400", "#1e88e5", "#2ecc71", "#8e44ad", "#e67e22"];
      for (let k = 0; k < 6; k += 1) {
        const pts = [];
        for (let i = 0; i < 300; i += 1) pts.push({ x: q4(40 + i * step), y: q4(150 + 60 * Math.sin(i / 40 + k)), pressure: 0.8 });
        paint(ctx, mix, brush, pts, { color: cols[k], seed: 77 + k, dab });
      }
      under.set(key, work);
    }
    return under.get(key);
  };
  window.penUp = (brush, dab, run) => {
    const work = document.createElement("canvas");
    work.width = tw;
    work.height = th;
    const ctx = work.getContext("2d");
    ctx.drawImage(underOf(brush, dab), 0, 0);
    const mix = E.createMixMap(() => work, tw, th);
    const pts = [];
    for (let i = 0; i < length; i += 1) pts.push({ x: q4(50 + i), y: q4(150 + 40 * Math.sin(i / 60)), pressure: 0.8 });
    const t = paint(ctx, mix, brush, pts, { color: "#e84393", seed: 991 + run, dab, time: true });
    work.width = 0;
    return t;
  };
  window.ready = true;
}

async function main() {
  const code = await bundleEngine(path.join(ROOT, "src/utils"), ["brushes", "mixMap", "strokeBuffer"]);
  const browser = await chromium.launch(useGpu ? { args: GPU_ARGS } : {});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: code });
    await page.addScriptTag({ content: `(${pageSetup.toString()})(${JSON.stringify(size)}, ${JSON.stringify(length)});` });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    const configs = { vivid: { mixModel: "vivid" }, over: { mixModel: "vivid", wetBlend: "over" } };
    const names = Object.keys(configs);
    const acc = Object.fromEntries(BRUSHES.map((b) => [b, { vivid: [], over: [] }]));
    // One untimed warm-up per brush and config (the under-paint, sprite atlases, JIT).
    for (const brush of BRUSHES) for (const n of names) await page.evaluate(([b, d]) => window.penUp(b, d, 0), [brush, configs[n]]);
    for (let r = 0; r < rounds; r += 1) {
      const order = r % 2 ? [...names].reverse() : names;
      for (const brush of BRUSHES) {
        for (const n of order) {
          acc[brush][n].push(await page.evaluate(([b, d, run]) => window.penUp(b, d, run), [brush, configs[n], r + 1]));
        }
      }
    }
    if (errors.length) throw new Error(`page errors:\n${errors.join("\n")}`);
    const med = (v) => {
      const s = [...v].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    };
    const paired = (over, vivid) => med(over.map((o, i) => (vivid[i] > 0 ? o / vivid[i] : Infinity)));
    const list = (v) => v.map((t) => t.toFixed(1)).join(", ");
    let failed = 0;
    console.log(`wetover-timing: pen-up of the ${length} px wash at size ${size} over six strokes, CPU throttle ${rate}x, ${rounds} paired rounds, ${useGpu ? "--gpu" : "software raster"}, load average ${os.loadavg().map((l) => l.toFixed(2)).join(" ")}`);
    for (const brush of BRUSHES) {
      const fence = (n, k) => acc[brush][n].map((t) => t[k]);
      const o = fence("over", "penUpMs");
      const v = fence("vivid", "penUpMs");
      const ratio = paired(o, v);
      const co = fence("over", "commitMs");
      const cv = fence("vivid", "commitMs");
      const ok = Number.isFinite(ratio) && ratio <= max;
      if (!ok) failed += 1;
      console.log(`  ${ok ? "ok  " : "FAIL"} ${brush.padEnd(15)} spec fence: median ${med(o).toFixed(1)} ms with the field, ${med(v).toFixed(1)} ms without (+${(med(o) - med(v)).toFixed(1)} ms), median per-round ratio ${ratio.toFixed(3)}x (max ${max}x)`);
      console.log(`       ${"".padEnd(15)} commit only (not gated): ${med(co).toFixed(1)} / ${med(cv).toFixed(1)} ms (+${(med(co) - med(cv)).toFixed(1)} ms), ${paired(co, cv).toFixed(3)}x`);
      console.log(`       ${"".padEnd(15)} spec fence runs with [${list(o)}] without [${list(v)}]`);
    }
    if (failed) {
      console.error(`wetover-timing: ${failed} brush(es) over ${max}x`);
      process.exitCode = 1;
    } else {
      console.log("wetover-timing: ok");
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`wetover-timing: ${error?.stack || error}`);
    process.exit(1);
  });
}
