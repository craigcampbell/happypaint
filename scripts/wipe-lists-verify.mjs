// Runs the real wipeLocalData() (src/utils/accountDeletion.js) in Google Chrome
// against real localStorage + IndexedDB, and checks the per-room timelapse
// series (replay:v2:<ROOM>), the device key and the other listed stores go,
// while the deletion receipt and unrelated keys stay. The auth module is
// replaced by a signed-out stub (it needs Vite's env); nothing touches the app
// server, PocketBase or the network. A static server on an OS-assigned port
// serves src/utils only.
//
//   PATH=<node 22>:$PATH TMPDIR=/tmp/claude-1000/bugs-tmp node scripts/wipe-lists-verify.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
/* global localStorage */ // used inside page.evaluate (runs in Chrome)

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UTILS = join(ROOT, "src", "utils");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";

const AUTH_STUB = `export const isCloudConfigured = false;
export async function getSession() { return null; }
export async function getPocketBase() { return null; }
export async function signOut() { return { ok: true }; }`;

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>wipe</title>");
    return;
  }
  let name = normalize(url.pathname).replace(/^\/+/, "");
  if (!name.endsWith(".js")) name += ".js";
  if (name.includes("/") || name.includes("..")) { res.writeHead(404); res.end(); return; }
  const body = name === "auth.js" ? AUTH_STUB : existsSync(join(UTILS, name)) ? readFileSync(join(UTILS, name), "utf8") : null;
  if (body == null) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": "text/javascript" });
  res.end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
try {
  const page = await browser.newPage();
  await page.goto(`${base}/`);
  const result = await page.evaluate(async () => {
    const idb = await import("/idb.js");
    const lists = await import("/wipeLists.js");
    for (const key of lists.LOCAL_STORAGE_KEYS) localStorage.setItem(key, "x");
    localStorage.setItem("drawesome:userkey:v1", "dk_old");
    localStorage.setItem("happypaint:draft:v3:ROOM1", "x");
    localStorage.setItem("drawesome:art-migrated:dk_old", "1");
    localStorage.setItem("happypaint:account-deletion:v1", "{}");
    localStorage.setItem("other:keep", "1");
    for (const key of ["replay:v2:MAIN", "replay:v2:ABCD", "replay:v2:index", "replay:v1:current", "gallery:v2", "economy:v1", "replay:v3:future-keep", "keep:v1"]) {
      await idb.idbSetKV(key, { v: key });
    }
    await idb.idbSet("draft:v4:MAIN", { v: 1 });
    const { wipeLocalData } = await import("/accountDeletion.js");
    const cleared = await wipeLocalData();
    const kvLeft = [];
    for (const key of ["replay:v2:MAIN", "replay:v2:ABCD", "replay:v2:index", "replay:v1:current", "gallery:v2", "economy:v1", "replay:v3:future-keep", "keep:v1"]) {
      if (await idb.idbGetKV(key)) kvLeft.push(key);
    }
    const draftLeft = await idb.idbGet("draft:v4:MAIN");
    const lsLeft = Object.keys(localStorage).sort();
    const { getDeviceKey } = await import("/deviceIdentity.js");
    const fresh = getDeviceKey();
    return { cleared, kvLeft, draftLeft, lsLeft, fresh, stored: localStorage.getItem("drawesome:userkey:v1") };
  });
  assert.deepEqual(result.kvLeft, ["replay:v3:future-keep", "keep:v1"], "only unlisted kv keys survive");
  assert.equal(result.draftLeft, null, "drafts store cleared");
  assert.deepEqual(result.lsLeft, ["happypaint:account-deletion:v1", "other:keep"]);
  assert.ok(result.cleared.includes("idb:kv:replay:v2:*"));
  assert.match(result.fresh, /^dk_/);
  assert.notEqual(result.fresh, "dk_old");
  assert.equal(result.stored, result.fresh, "a fresh device key is stored for the next anonymous visit");
  console.log("wipe-lists-verify: OK", JSON.stringify({ kvLeft: result.kvLeft, lsLeft: result.lsLeft, fresh: result.fresh.slice(0, 6) + "…" }));
} finally {
  await browser.close();
  server.close();
}
