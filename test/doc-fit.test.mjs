// Pictures of the 8:5 document keep their true shape (bugfix spec step 8):
// replay snapshots, the timelapse GIF/MP4, quick-save previews and Paint Space
// thumbnails were composed at 4:3 and stretched the page about 20% taller.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DOC_ASPECT, docHeightFor, drawDocImage, fitDocBox } from "../src/utils/docFit.js";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../src/utils/layers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test("the document aspect is 8:5", () => {
  assert.equal(DOC_ASPECT, CANVAS_WIDTH / CANVAS_HEIGHT);
  assert.equal(DOC_ASPECT, 1.6);
  assert.equal(docHeightFor(480), 300);
  assert.equal(docHeightFor(400), 250);
  assert.equal(docHeightFor(200), 125);
});

test("fitDocBox fills an 8:5 frame and letterboxes any other shape", () => {
  assert.deepEqual(fitDocBox(480, 300), { x: 0, y: 0, w: 480, h: 300 });
  // An old 4:3 frame: full width, bands above and below.
  assert.deepEqual(fitDocBox(480, 360), { x: 0, y: 30, w: 480, h: 300 });
  // A tall frame (phone portrait).
  const tall = fitDocBox(300, 600);
  assert.ok(close(tall.w, 300) && close(tall.h, 187.5) && close(tall.y, 206.25) && tall.x === 0);
  // A wide frame with an offset (the Inktober art box at 480x300).
  const wide = fitDocBox(452, 248, 14, 14);
  assert.ok(close(wide.h, 248) && close(wide.w, 396.8) && close(wide.x, 14 + 27.6) && wide.y === 14);
  for (const [w, h] of [[480, 360], [452, 248], [97, 13], [13, 97], [1, 1]]) {
    const box = fitDocBox(w, h);
    assert.ok(close(box.w / box.h, DOC_ASPECT, 1e-9), `${w}x${h}`);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= w + 1e-9 && box.y + box.h <= h + 1e-9, `${w}x${h} inside`);
  }
  assert.deepEqual(fitDocBox(0, 300), { x: 0, y: 0, w: 0, h: 0 });
  assert.deepEqual(fitDocBox(NaN, 300), { x: 0, y: 0, w: 0, h: 0 });
});

test("drawDocImage draws the whole picture into the 8:5 box, whatever the image's own size", () => {
  const calls = [];
  const context = { drawImage: (...args) => calls.push(args) };
  // A legacy 480x360 snapshot (the page stretched to 4:3) drawn into 480x300:
  // the full image goes into the full frame, which undoes the stretch.
  const legacy = { width: 480, height: 360 };
  drawDocImage(context, legacy, 480, 300);
  assert.deepEqual(calls.pop(), [legacy, 0, 0, 480, 300]);
  // Into a 4:3 frame: letterboxed, not stretched.
  drawDocImage(context, legacy, 480, 360);
  assert.deepEqual(calls.pop(), [legacy, 0, 30, 480, 300]);
  // No image or an empty frame: nothing drawn.
  drawDocImage(context, null, 480, 300);
  drawDocImage(context, legacy, 0, 0);
  assert.equal(calls.length, 0);
});

test("snapshot, share and thumbnail sizes are 8:5", async () => {
  const replay = read("src/utils/replay.js");
  const share = read("src/utils/replayShare.js");
  const num = (src, name) => Number(new RegExp(`export const ${name} = (\\d+);`).exec(src)?.[1]);
  assert.equal(num(replay, "SNAPSHOT_WIDTH") / num(replay, "SNAPSHOT_HEIGHT"), DOC_ASPECT);
  assert.equal(num(share, "REPLAY_SHARE_WIDTH") / num(share, "REPLAY_SHARE_HEIGHT"), DOC_ASPECT);

  const app = read("src/App.jsx");
  const constNum = (name) => Number(new RegExp(`const ${name} = (\\d+);`).exec(app)?.[1]);
  for (const prefix of ["GIF_EXPORT", "WALL_POST", "FRAME_THUMB", "QUICK_SAVE_PREVIEW", "SPACE_THUMB"]) {
    const w = constNum(`${prefix}_WIDTH`);
    const h = constNum(`${prefix}_HEIGHT`);
    assert.ok(w > 0 && h > 0, `${prefix} defined`);
    assert.equal(w / h, DOC_ASPECT, `${prefix} is ${w}x${h}`);
  }
  // Every downscaled composeCanvas call names an 8:5 size (or a constant pair).
  const sized = [...app.matchAll(/composeCanvas\(\{ width: ([A-Z_\d]+), height: ([A-Z_\d]+)/g)];
  assert.ok(sized.length >= 8, `found ${sized.length} sized composeCanvas calls`);
  for (const [, ws, hs] of sized) {
    const w = /^\d+$/.test(ws) ? Number(ws) : constNum(ws);
    const h = /^\d+$/.test(hs) ? Number(hs) : constNum(hs);
    assert.equal(w / h, DOC_ASPECT, `composeCanvas ${ws} x ${hs}`);
  }
  // No snapshot or thumbnail is drawn by stretching to a fixed size any more.
  assert.doesNotMatch(app, /drawImage\(image, 0, 0, SNAPSHOT_WIDTH, SNAPSHOT_HEIGHT\)/);
  assert.doesNotMatch(app, /\b200, 150\b|width: 400, height: 300/);
  const player = read("src/components/ReplayPlayer.jsx");
  assert.doesNotMatch(player, /width=\{480\} height=\{360\}/);
  assert.match(player, /drawDocImage\(/);
  assert.match(share, /drawDocImage\(context, image, width, height\)/);
});

test("the cards that show those pictures use 8:5 boxes", () => {
  const css = read("src/App.css");
  for (const selector of [".gallery-item img", ".myart-quick-item img"]) {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, selector);
    const block = css.slice(at, css.indexOf("}", at));
    assert.match(block, /aspect-ratio: 8 \/ 5;/, selector);
    assert.match(block, /object-fit: fill;/, selector);
  }
  const ps = css.slice(css.indexOf(".ps-asset img,"), css.indexOf("}", css.indexOf(".ps-asset img,")));
  assert.match(ps, /aspect-ratio: 8 \/ 5;/);
});
