/* eslint-env node */
// Pixel parity for text: does the paint bots' map of the page (server/botCanvas.js)
// cover every pixel a text op really inks?
//
//   node --test test/bot-canvas-text.integration.mjs
//
// The server cannot measure text: the font is the visitor's own. So this test
// draws each sample in a real browser (headless Chromium, through Playwright)
// with the studio's own drawText (src/utils/shapes.js), finds every inked
// pixel, and asks the grid whether a bot could ever have been given that
// spot. It is the text counterpart of the brush parity test in
// test/bot-canvas.test.mjs.
//
// No server is started and nothing leaves the machine (the page is
// about:blank). The test is skipped where no browser can be launched.
import assert from "node:assert/strict";
import test from "node:test";

import { CELL, FREE, GRID_W, PAGE_H, PAGE_W, createGrid, markOp } from "../server/botCanvas.js";
import { drawText } from "../src/utils/shapes.js";

const SCALE = 0.25; // the page is drawn at a quarter size: 1000 x 625 px to scan per sample

const stack = (mark, count) => mark.repeat(count);

// [label, text, font size, point]
const SAMPLES = [
  ["plain words", "Hello world!\nA second line", 64, { x: 400, y: 300 }],
  ["wide capitals", "WWWWWWWW\nMMMMMMMM", 110, { x: 300, y: 500 }],
  ["at signs and percent", "@@@@@@@@%%%%%%%%", 90, { x: 200, y: 900 }],
  ["Latin with accents", "ÅÅÅŰŰŰ ÆÆŒŒ ĲĲ", 100, { x: 500, y: 1200 }],
  ["Cyrillic", "ЩЩЩЩЮЮЮЮЉЉЊЊ", 100, { x: 300, y: 700 }],
  ["Greek", "ΩΩΩΨΨΨΜΜΏΏ", 100, { x: 300, y: 700 }],
  ["dashes and dots", "————…………", 100, { x: 300, y: 700 }],
  ["CJK, kana, Hangul, full-width", "漢字あいカキ한글ＷＷ", 100, { x: 300, y: 1500 }],
  ["emoji", "\u{1f600}\u{1f600}\u{1f3a8}\u{1f1ef}\u{1f1f5}\u{1f468}‍\u{1f469}‍\u{1f467}", 120, { x: 600, y: 1000 }],
  ["descenders on three lines", "gjpqy\ngjpqy\ngjpqy", 120, { x: 2000, y: 1200 }],
  // What the tester's browser showed bots painting over.
  ["six three-em dashes", "⸻⸻⸻⸻⸻⸻", 120, { x: 900, y: 700 }],
  ["three U+FDFD ligatures", "﷽﷽﷽", 120, { x: 900, y: 1250 }],
  ["sixteen marks on every letter", [..."Zalgo"].map((letter) => letter + stack("́", 8) + stack("̂", 8)).join(""), 64, { x: 900, y: 1750 }],
  // More of the same kind.
  ["two-em dashes", "⸺⸺⸺⸺", 100, { x: 300, y: 700 }],
  ["forty marks above", `Z${stack("́", 40)}algo`, 64, { x: 1500, y: 1900 }],
  ["thirty marks below", `Z${stack("̣", 30)}algo`, 64, { x: 1500, y: 300 }],
  ["cuneiform", "\u{1242b}\u{1242b}\u{1242b}\u{12219}", 100, { x: 300, y: 1000 }],
  ["Tamil and Javanese wide signs", "௵௵௵ ꧅꧅꧅", 100, { x: 300, y: 1000 }],
  ["Tibetan stacks", "ཧཱུྃཀྵྨླྺྼྻྂ", 100, { x: 300, y: 1000 }],
  ["Thai, Devanagari, Arabic, Hebrew", "กี้ก็ क्ष بسم שלום", 100, { x: 300, y: 1000 }],
  ["stars and hearts", "⭐⭐⭐⭐ ❤️❤️ ☀☀", 100, { x: 300, y: 1000 }],
  ["wide Latin digraphs and per mille", "ǄǄǄǄ ‰‰‰‰", 100, { x: 300, y: 1000 }],
  ["a large size near the corner", "⸻ W", 400, { x: 100, y: 100 }],
];

async function launchBrowser() {
  try {
    const { chromium } = await import("playwright");
    return await chromium.launch();
  } catch (error) {
    return { skip: String(error && error.message ? error.message : error).split("\n")[0] };
  }
}

test("every pixel a text op inks is taken in the paint bots' map of the page", async (t) => {
  const browser = await launchBrowser();
  if (browser.skip) {
    t.skip(`no browser to draw text with: ${browser.skip}`);
    return;
  }
  try {
    const page = await browser.newPage();
    // Inked pixels per sample, as [x, y] in quarter-size px, drawn with the studio's own drawText.
    const inked = await page.evaluate(({ source, samples, scale, pageW, pageH }) => {
      // eslint-disable-next-line no-new-func
      const draw = new Function(`return (${source});`)();
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(pageW * scale);
      canvas.height = Math.round(pageH * scale);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      return samples.map(([, text, fontSize, point]) => {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.setTransform(scale, 0, 0, scale, 0, 0);
        draw(context, point, text, { color: "#000000", opacity: 1, fontSize });
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
        const pixels = [];
        for (let y = 0; y < canvas.height; y += 1) {
          for (let x = 0; x < canvas.width; x += 1) {
            if (data[(y * canvas.width + x) * 4 + 3] > 8) pixels.push(x, y);
          }
        }
        return pixels;
      });
    }, { source: drawText.toString(), samples: SAMPLES, scale: SCALE, pageW: PAGE_W, pageH: PAGE_H });

    let drawn = 0;
    SAMPLES.forEach(([label, text, fontSize, point], index) => {
      const pixels = inked[index];
      if (pixels.length === 0) {
        return; // this machine has no font for the sample: nothing to check
      }
      drawn += 1;
      const grid = createGrid();
      markOp(grid, { kind: "text", point, text, opts: { color: "#000000", opacity: 1, fontSize }, userId: "u1", opId: 1 });
      assert.equal(grid.blind, false, label);
      let free = 0;
      let example = null;
      for (let i = 0; i < pixels.length; i += 2) {
        // A quarter-size pixel covers four world px each way: all of its cells must be taken.
        const cx0 = Math.floor((pixels[i] / SCALE) / CELL);
        const cx1 = Math.floor(((pixels[i] + 1) / SCALE - 0.001) / CELL);
        const cy0 = Math.floor((pixels[i + 1] / SCALE) / CELL);
        const cy1 = Math.floor(((pixels[i + 1] + 1) / SCALE - 0.001) / CELL);
        if (grid.cells[cy0 * GRID_W + cx0] === FREE || grid.cells[cy1 * GRID_W + cx1] === FREE) {
          free += 1;
          example = example || { x: pixels[i] / SCALE, y: pixels[i + 1] / SCALE };
        }
      }
      assert.equal(free, 0, `${label}: ${free} of ${pixels.length / 2} inked pixels lie on cells a bot may use, for example ${JSON.stringify(example)}`);
    });
    assert.ok(drawn >= 10, `${drawn} samples drew ink`);
  } finally {
    await browser.close();
  }
});
