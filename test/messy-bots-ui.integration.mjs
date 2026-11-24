/* eslint-env node */
// Messy Bots in the real studio: the few things only a browser can show.
//
//   npm run build
//   node --test test/messy-bots-ui.integration.mjs
//
// A real server (a port the OS hands out, a scratch DATA_DIR, no accounts,
// every paid or outside service off: test/harness/botsServer.mjs) serves the
// built studio from dist/, and headless Chromium (through Playwright) is one
// of the people in the room. Nothing leaves the machine.
//
// The tests are skipped where no browser can be launched, where dist/ has not
// been built, and where dist/ is older than the studio files these tests are
// about (a stale bundle would test yesterday's code).
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import test from "node:test";

import { freshCode, joinRoom, sleep, startServer } from "./harness/botsServer.mjs";

const ROOT = new URL("../", import.meta.url);
const BUNDLE = new URL("dist/index.html", ROOT);
const SOURCES = ["src/hooks/useRoomBots.js", "src/components/RoomBotsLayer.jsx", "src/components/room-bots.css", "src/App.jsx"];

function bundleProblem() {
  if (!existsSync(BUNDLE)) return "dist/ has not been built (npm run build)";
  const built = statSync(BUNDLE).mtimeMs;
  const newer = SOURCES.filter((path) => statSync(new URL(path, ROOT)).mtimeMs > built);
  return newer.length ? `dist/ is older than ${newer.join(", ")} (npm run build)` : null;
}

async function launchBrowser() {
  try {
    const { chromium } = await import("playwright");
    return await chromium.launch();
  } catch (error) {
    return { skip: String(error && error.message ? error.message : error).split("\n")[0] };
  }
}

// A browser, or null after telling the runner why this test is skipped.
async function browserOrSkip(t) {
  const problem = bundleProblem();
  if (problem) {
    t.skip(problem);
    return null;
  }
  const browser = await launchBrowser();
  if (browser.skip) {
    t.skip(`no browser to open the studio in: ${browser.skip}`);
    return null;
  }
  return browser;
}

async function until(check, label, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out after ${timeoutMs} ms waiting for ${label}`);
    await sleep(60);
  }
}

// Open a room in the studio and wait until its canvas takes strokes.
async function openStudio(browser, server, code, viewport = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${server.base}/join/${code}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".display-canvas", { timeout: 30_000 });
  await until(() => page.evaluate(() => !document.querySelector(".load-curtain")), "the join curtain to go", 30_000);
  await sleep(900); // the curtain still covers the canvas for a moment after it reports ready
  return { context, page, errors };
}

const canvasCentre = (page) => page.evaluate(() => {
  const box = document.querySelector(".display-canvas").getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
});

const phaseOf = (client, phase) => client.all("messy_state").find((message) => message.messy && message.messy.phase === phase);

test("A member in the middle of a stroke when a round starts keeps a small stroke: it does not leap to the play area", async (t) => {
  const browser = await browserOrSkip(t);
  if (!browser) return;
  const server = await startServer({ MESSY_COUNTDOWN_MS: "1500", MESSY_ROUND_MS: "4000" });
  const clients = [];
  try {
    const host = await joinRoom(server, clients, freshCode("UI"), { name: "host" });
    // Paint in the middle of the page, where the member is about to draw:
    // the play area is a free square, so it lies well away from there.
    host.sendOp({
      kind: "draw", strokeId: "host-art", end: true, layerId: "L0",
      points: [{ x: 1850, y: 1250, pressure: 0.6 }, { x: 2150, y: 1250, pressure: 0.6 }],
      settings: { brush: "marker", color: "#225577", size: 18, opacity: 1, variation: 0, seed: 1 },
    });
    const { page, errors } = await openStudio(browser, server, host.room);
    const centre = await canvasCentre(page);

    // Pointer down, then round and round in a small circle (30 px on screen).
    await page.mouse.move(centre.x + 30, centre.y);
    await page.mouse.down();
    let turning = true;
    const hand = (async () => {
      for (let angle = 0; turning; angle += 0.25) {
        await page.mouse.move(centre.x + Math.cos(angle) * 30, centre.y + Math.sin(angle) * 30);
        await sleep(40);
      }
    })();
    await sleep(900);
    host.sendBots("messy_start");
    await host.waitFor(() => phaseOf(host, "playing"), { timeoutMs: 20_000, label: "the round to start" });
    await sleep(700);
    turning = false;
    await hand;
    await page.mouse.up();
    await host.waitFor(() => phaseOf(host, "done"), { timeoutMs: 20_000, label: "the round to end" });
    await sleep(300);

    const area = (phaseOf(host, "playing") || phaseOf(host, "countdown")).messy.area;
    assert.ok(area && area.w > 0, "the round had a play area");
    const hostId = host.connected.userId;
    const strokes = new Map();
    for (const { op } of host.all("op")) {
      if (op.kind !== "draw" || op.userId === hostId || String(op.userId).startsWith("bot:")) continue;
      const stroke = strokes.get(op.strokeId) || { points: [], end: false, brush: op.settings?.brush };
      stroke.points.push(...op.points);
      stroke.end = stroke.end || op.end === true;
      strokes.set(op.strokeId, stroke);
    }
    const first = [...strokes.values()][0];
    assert.ok(first && first.points.length >= 8, "the member's stroke reached the room");
    assert.equal(first.end, true, "and was closed");
    // The view did move a long way: the place on the screen where the
    // pointer is now lies far from where the stroke began, and that is the
    // distance the stroke used to be dragged across.
    const began = first.points[0];
    const away = Math.hypot(area.x + area.w / 2 - began.x, area.y + area.h / 2 - began.y);
    assert.ok(away > 400, `the play area's middle is ${Math.round(away)} px from where the stroke began`);
    let longest = 0;
    for (let index = 1; index < first.points.length; index += 1) {
      longest = Math.max(longest, Math.hypot(first.points[index].x - first.points[index - 1].x, first.points[index].y - first.points[index - 1].y));
    }
    assert.ok(longest < 150, `no leap inside the stroke (its longest step is ${Math.round(longest)} px)`);
    const xs = first.points.map((point) => point.x);
    const ys = first.points.map((point) => point.y);
    assert.ok(Math.max(...xs) - Math.min(...xs) < 300 && Math.max(...ys) - Math.min(...ys) < 300, "the stroke is still the small circle");
    assert.deepEqual(errors, [], "no page error");
  } finally {
    await browser.close();
    await Promise.all(clients.map((client) => client.close()));
    await server.stop();
  }
});

test("Keyboard: Tab reaches the HUD's Stop button; the end card says when the picture is back", async (t) => {
  const browser = await browserOrSkip(t);
  if (!browser) return;
  const server = await startServer({ MESSY_COUNTDOWN_MS: "300", MESSY_ROUND_MS: "30000", MESSY_RESULT_MS: "20000" });
  try {
    const made = await fetch(`${server.base}/api/bots/messy-room`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(made.status, 200);
    const { code } = await made.json();
    const { page, errors } = await openStudio(browser, server, code);
    await page.locator(".rb-start").getByRole("button", { name: "Start the round" }).click();
    await page.waitForSelector(".rb-hud-stop", { timeout: 15_000 });
    await sleep(300);
    const before = await page.evaluate(() => document.activeElement?.tagName);
    assert.equal(before, "BODY", "when play begins the focus is on the page itself");
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("rb-hud-stop")), true, "one Tab lands on Stop");
    assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== "none"), true, "with a visible focus ring");
    // Tab walks on from there as it does from any button (the studio's own
    // Tab shortcut only acts while the focus is on no control at all).
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => /^(BUTTON|A)$/.test(document.activeElement?.tagName || "") && !document.activeElement.classList.contains("rb-hud-stop")), true, "a second Tab moves on to the next control");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("rb-hud-stop")), true, "and Shift+Tab comes back");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".rb-end", { timeout: 10_000 });
    assert.match(await page.locator(".rb-end").innerText(), /The host stopped the round\./);
    // The picture is being put back, or is back: one of the two lines, and
    // in a room this small the second one within moments.
    const line = page.locator(".rb-end .rb-fine[aria-live]");
    assert.match(await line.innerText(), /^(Putting your picture back\. You can paint again in a moment\.|Your picture is back the way it was\.)$/);
    await until(async () => (await line.innerText()) === "Your picture is back the way it was.", "the picture to be back", 8000);
    assert.deepEqual(errors, [], "no page error");
  } finally {
    await browser.close();
    await server.stop();
  }
});
