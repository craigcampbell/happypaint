/* eslint-env node */
// brushmix (spec 10.3): vivid paint mixing lands the same pixels on every path
// in the real app: the painter's own screen, a live peer, and that peer after
// a reload (history replay).
//
// Spawns the REAL server.js on a free OS-assigned port (never 8787 / 8090 /
// 8931) against a throwaway DATA_DIR under the OS temp folder, with accounts,
// AI and payments explicitly unset (the anonymous path). Opens two headless
// Chrome pages in one random private room, then on page 1:
//   1. turns the wet canvas on,
//   2. paints a blue Oil stroke, then a red Oil stroke along it (wet mix),
//   3. turns the wet canvas off and paints a dry red Palette Knife stroke
//      across both (dry mix).
// The display canvas is SHA-256 hashed on page 1 (local), page 2 (live
// remote) and page 2 after a reload (history replay): all three must match.
// Every Oil / Palette Knife op page 2 receives must carry
// settings.dab.mixModel === "vivid" (the deploy-B presets), the Oil ops
// settings.wet === true and the knife ops no wet flag.
//
// Requires a built client: `npm run build` first (server.js serves dist/).
// Chrome needs a short TMPDIR (its socket path), for example:
//
//   TMPDIR=/tmp/hp-tmp node test/brushmix-parity.integration.mjs
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const ROOM = `ZZBM${Math.floor(Math.random() * 900 + 100)}`;
const FORBIDDEN_PORTS = new Set([8787, 8090, 8931]);

if (!fs.existsSync(path.join(ROOT, "dist", "index.html"))) {
  console.error("dist/index.html missing, run `npm run build` first (server.js serves dist/).");
  process.exit(2);
}

// A free port from the OS (listen(0), read it, close), as test/harness/run.mjs does.
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

let PORT = await freePort();
while (FORBIDDEN_PORTS.has(PORT)) PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "brushmix-parity-"));

const server = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR,
    NODE_ENV: "test",
    // Explicitly empty: a repo .env must not switch accounts, AI or payments on.
    PB_URL: "",
    POCKETBASE_URL: "",
    AI_COLORING_ENABLED: "",
    OPENROUTER_API_KEY: "",
    STRIPE_SECRET_KEY: "",
    STRIPE_CHECKOUT_ENABLED: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const serverLog = [];
server.stdout.on("data", (d) => serverLog.push(String(d)));
server.stderr.on("data", (d) => serverLog.push(String(d)));

async function waitForHealth() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/healthz`, { cache: "no-store" });
      if (res.ok) return;
    } catch { /* still booting */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not become healthy:\n${serverLog.join("")}`);
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${name}${ok ? "" : `, ${detail}`}`);
};

// Every op settings object inside a received WebSocket frame.
function opSettingsIn(payload) {
  let msg;
  try { msg = JSON.parse(payload); } catch { return []; }
  const out = [];
  const visit = (v, depth) => {
    if (!v || typeof v !== "object" || depth > 6) return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    if (v.kind === "draw" && v.settings && typeof v.settings === "object") out.push(v.settings);
    for (const x of Object.values(v)) visit(x, depth + 1);
  };
  if (msg && msg.type === "op") visit(msg.op, 0);
  return out;
}

let browser;
try {
  await waitForHealth();
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--disable-accelerated-2d-canvas"],
  });
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 850 } });
  const p2 = await ctx.newPage();
  const received = [];
  p2.on("websocket", (ws) => {
    ws.on("framereceived", (frame) => {
      if (typeof frame.payload === "string") received.push(...opSettingsIn(frame.payload));
    });
  });
  await p2.goto(`${BASE}/join/${ROOM}`, { waitUntil: "networkidle" });
  await p2.waitForSelector(".overlay-canvas");
  await p2.waitForTimeout(2000);
  const p1 = await ctx.newPage();
  await p1.goto(`${BASE}/join/${ROOM}`, { waitUntil: "networkidle" });
  await p1.waitForSelector(".overlay-canvas");
  await p1.waitForTimeout(2000);

  // Identical geometry is a precondition for byte-comparing the display canvas.
  const geometry = (page) => page.evaluate(() => {
    const d = document.querySelector(".display-canvas");
    const rr = d.getBoundingClientRect();
    return [Math.round(rr.x), Math.round(rr.y), Math.round(rr.width), Math.round(rr.height), d.width, d.height, window.devicePixelRatio];
  });
  const layout = { local: await geometry(p1), live: await geometry(p2) };
  layout.identical = layout.local.join(",") === layout.live.join(",");
  check("precondition: identical display-canvas geometry on both clients", layout.identical, JSON.stringify(layout));

  // .mp-wet-toggle is shared by the room's toggle row (animation, Draw
  // Phone, brush mode, wet): the wet one is the button whose title starts
  // with "Wet canvas".
  const wetButton = () => {
    const b = [...document.querySelectorAll("button.mp-wet-toggle")].find((x) => /^Wet canvas/.test(x.title || ""));
    return b ? b.getAttribute("aria-pressed") : null;
  };
  const wetState = (page) => page.evaluate(wetButton);
  const setWet = async (want) => {
    if ((await wetState(p1)) !== String(want)) {
      await p1.evaluate(() => {
        [...document.querySelectorAll("button.mp-wet-toggle")].find((x) => /^Wet canvas/.test(x.title || ""))?.click();
      });
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if ((await wetState(p1)) === String(want) && (await wetState(p2)) === String(want)) return true;
      await p1.waitForTimeout(100);
    }
    return false;
  };
  const pickBrush = (name) => p1.evaluate((n) => {
    const chip = [...document.querySelectorAll(".brush-chip")].find((c) => c.textContent.trim() === n);
    if (chip) chip.click();
    return !!chip;
  }, name);
  const pickColor = (hex) => p1.evaluate((h) => {
    const sw = document.querySelector(`button.color-swatch[aria-label="Use ${h}"]`);
    if (sw) sw.click();
    return !!sw;
  }, hex);

  const r = await p1.evaluate(() => {
    const e = document.querySelector(".overlay-canvas").getBoundingClientRect();
    return { x: e.x, y: e.y, w: e.width, h: e.height };
  });
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const stroke = async (x0, y0, x1, y1) => {
    await p1.mouse.move(x0, y0);
    await p1.mouse.down();
    for (let t = 0; t <= 1.001; t += 0.04) {
      await p1.mouse.move(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + Math.sin(t * Math.PI * 2) * 18, { steps: 2 });
      await p1.waitForTimeout(9);
    }
    await p1.mouse.up();
    await p1.waitForTimeout(1200);
  };

  check("precondition: wet canvas turned on, both clients see it", await setWet(true));
  check("precondition: Oil chip found", await pickBrush("Oil"));
  check("precondition: blue swatch found", await pickColor("#1e88e5"));
  await stroke(cx - 320, cy, cx + 220, cy);
  check("precondition: red swatch found", await pickColor("#e53935"));
  await stroke(cx - 300, cy + 6, cx + 240, cy + 6);
  check("precondition: wet canvas turned off, both clients see it", await setWet(false));
  check("precondition: Palette Knife chip found", await pickBrush("Palette Knife"));
  await stroke(cx - 40, cy - 160, cx + 40, cy + 160);
  await p1.waitForTimeout(800);

  const hashCanvas = (page) => page.evaluate(() => {
    const el = document.querySelector(".display-canvas");
    const data = el.getContext("2d").getImageData(0, 0, el.width, el.height).data;
    let painted = 0;
    let colorful = 0;
    for (let i = 0; i < data.length; i += 4) {
      const R = data[i]; const G = data[i + 1]; const B = data[i + 2];
      if (R < 250 || G < 250 || B < 250) {
        painted += 1;
        if (Math.max(R, G, B) - Math.min(R, G, B) > 40) colorful += 1;
      }
    }
    return { bytes: Array.from(data), painted, colorful };
  });
  const sha = (bytes) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");

  const local = await hashCanvas(p1);
  const live = await hashCanvas(p2);
  const hashes = { local: sha(local.bytes), live: sha(live.bytes) };
  check("the strokes actually painted", local.painted > 5000, `painted ${local.painted}`);
  check("vivid parity: local render == live remote render", hashes.local === hashes.live, `local ${hashes.local} live ${hashes.live}`);

  const oil = received.filter((s) => s.brush === "oil");
  const knife = received.filter((s) => s.brush === "knife");
  check("page 2 received Oil and Palette Knife ops", oil.length > 0 && knife.length > 0, `oil ${oil.length} knife ${knife.length}`);
  check("every Oil op carries settings.dab.mixModel \"vivid\"", oil.length > 0 && oil.every((s) => s.dab && s.dab.mixModel === "vivid"), JSON.stringify([...new Set(oil.map((s) => s.dab?.mixModel))]));
  check("every Palette Knife op carries settings.dab.mixModel \"vivid\"", knife.length > 0 && knife.every((s) => s.dab && s.dab.mixModel === "vivid"), JSON.stringify([...new Set(knife.map((s) => s.dab?.mixModel))]));
  check("the Oil ops are wet and the Palette Knife ops dry", oil.length > 0 && oil.every((s) => s.wet === true) && knife.length > 0 && knife.every((s) => !s.wet), JSON.stringify({ oilWet: [...new Set(oil.map((s) => s.wet))], knifeWet: [...new Set(knife.map((s) => s.wet))] }));

  await p2.reload({ waitUntil: "networkidle" });
  await p2.waitForSelector(".overlay-canvas");
  await p2.waitForTimeout(3500);
  const history = await hashCanvas(p2);
  hashes.history = sha(history.bytes);
  check("vivid parity: local render == history replay after reload", hashes.local === hashes.history, `local ${hashes.local} history ${hashes.history}`);

  console.log(JSON.stringify({ ROOM, PORT, layout, painted: local.painted, colorful: local.colorful, opsSeen: { oil: oil.length, knife: knife.length }, hashes }, null, 2));
} finally {
  await browser?.close();
  if (server.exitCode == null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => {
      server.once("exit", resolve);
      setTimeout(resolve, 2500);
    });
  }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}

const failed = results.filter((x) => !x.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed, ${results.length} total`);
if (failed.length) {
  console.log(`server log tail:\n${serverLog.slice(-15).join("")}`);
  process.exit(1);
}
console.log("brushmix parity integration: vivid mixing is identical on all three paths.");
