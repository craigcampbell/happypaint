// wetfix (spec 10.5): what a client that predates deploy A2 paints for a
// wet wash stroke that carries wetBlend "over".
//
//   node scripts/lab/wetover-oldclient.mjs <git ref> [--group v4-wetover]
//
// <git ref> is the engine the old client runs (the deploy-B commit, or any
// commit before A2). Its src/utils is extracted with `git show` into a fresh
// directory under os.tmpdir() (removed afterwards), bundled in memory with
// vite's build API, and loaded next to the current engine in ONE headless
// Chromium page (no dev server, no port). The golden group's ops
// (scripts/lab/golden-ops.json) replay through opReplay.replayFrameOnto onto
// a transparent 4000 x 2500 canvas, the golden lab's consumer, and the RGBA
// readback is hashed (SHA-256):
//   old      the old engine, the ops as stored (it drops the unknown key);
//   stripped the current engine, the same ops with wetBlend removed;
//   current  the current engine, the ops as stored.
// Passes (exit 0) when old === stripped, i.e. an old tab draws a B2 stroke
// exactly as today's vivid look, byte for byte, and current !== stripped
// (proof that the group's field reaches the new path). Exit 1 otherwise.
/* global window, document */ // the page functions below run in Chromium, via page.evaluate
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { bundleEngine } from "./wetover-timing.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const ref = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--group");
const groupIndex = args.indexOf("--group");
const groupName = groupIndex === -1 ? "v4-wetover" : args[groupIndex + 1];
if (!ref || !groupName) {
  console.error("usage: node scripts/lab/wetover-oldclient.mjs <git ref> [--group v4-wetover]");
  process.exit(1);
}
const MODULES = ["opReplay", "layers"];

const git = (...a) => {
  const r = spawnSync("git", a, { cwd: ROOT, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${String(r.stderr || "").trim()}`);
  return r.stdout;
};

// The ref's src/utils, file by file (git show), into dir/src/utils.
function extractUtils(dir) {
  const sha = String(git("rev-parse", "--verify", `${ref}^{commit}`)).trim();
  const files = String(git("ls-tree", "-r", "--name-only", sha, "src/utils")).split("\n").filter((f) => f.endsWith(".js"));
  if (!files.length) throw new Error(`${ref} has no src/utils/*.js`);
  for (const file of files) {
    const out = path.join(dir, file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, git("show", `${sha}:${file}`));
  }
  return { sha, files: files.length };
}

const stripField = (ops) => ops.map((op) => {
  if (!op.settings || !op.settings.dab || !("wetBlend" in op.settings.dab)) return op;
  const dab = { ...op.settings.dab };
  delete dab.wetBlend;
  return { ...op, settings: { ...op.settings, dab } };
});

async function main() {
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/lab/golden-ops.json"), "utf8"));
  const group = fixture.groups.find((g) => g.name === groupName);
  if (!group) throw new Error(`no group ${groupName} in scripts/lab/golden-ops.json`);
  const withField = group.ops.filter((op) => op.settings?.dab?.wetBlend === "over").length;
  if (!withField) throw new Error(`group ${groupName} has no op with wetBlend "over"`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wetover-oldclient-"));
  let oldCode;
  let info;
  try {
    info = extractUtils(tmp);
    oldCode = await bundleEngine(path.join(tmp, "src/utils"), MODULES, "ENGINE_OLD");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const newCode = await bundleEngine(path.join(ROOT, "src/utils"), MODULES, "ENGINE_NEW");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    // crypto.subtle needs a secure context, which a setContent page is not:
    // serve the blank page from an https URL that Playwright answers itself
    // (the .invalid name never resolves; no request leaves the machine).
    const PAGE_URL = "https://wetover-oldclient.invalid/";
    await page.route("**/*", (route) => (route.request().url() === PAGE_URL
      ? route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><html><body></body></html>" })
      : route.abort()));
    await page.goto(PAGE_URL);
    await page.addScriptTag({ content: oldCode });
    await page.addScriptTag({ content: newCode });
    const run = async (engine, ops) => page.evaluate(async ([name, list]) => {
      const E = window[name];
      const world = document.createElement("canvas");
      world.width = E.CANVAS_WIDTH;
      world.height = E.CANVAS_HEIGHT;
      await E.replayFrameOnto(world, list);
      const data = world.getContext("2d").getImageData(0, 0, world.width, world.height).data;
      let painted = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) painted += 1;
      const digest = await crypto.subtle.digest("SHA-256", data);
      world.width = 0;
      return { hash: Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""), painted };
    }, [engine, ops]);
    const old = await run("ENGINE_OLD", group.ops);
    const stripped = await run("ENGINE_NEW", stripField(group.ops));
    const current = await run("ENGINE_NEW", group.ops);
    if (errors.length) throw new Error(`page errors:\n${errors.join("\n")}`);
    console.log(`wetover-oldclient: ${groupName} (${group.ops.length} ops, ${withField} with wetBlend "over"), old engine ${ref} = ${info.sha.slice(0, 12)} (${info.files} files)`);
    console.log(`  old      ${old.hash}  painted ${old.painted}   (old engine, ops as stored)`);
    console.log(`  stripped ${stripped.hash}  painted ${stripped.painted}   (current engine, wetBlend removed)`);
    console.log(`  current  ${current.hash}  painted ${current.painted}   (current engine, ops as stored)`);
    let failed = 0;
    if (old.hash !== stripped.hash) {
      failed += 1;
      console.error("  FAIL an old client does not paint today's look for these ops (old !== stripped)");
    } else {
      console.log("  ok   an old client paints exactly the no-field look (old === stripped)");
    }
    if (current.hash === stripped.hash) {
      failed += 1;
      console.error("  FAIL the field changes nothing in the current engine (current === stripped): the check has no teeth");
    } else {
      console.log("  ok   the current engine takes the wet-over path for these ops (current !== stripped)");
    }
    if (failed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`wetover-oldclient: ${error?.stack || error}`);
  process.exit(1);
});
