// The line-art-only check on AI coloring renders (server/aiColoringProvider.js
// assertLineArt / lineArtStats). Every picture goes through reviewRaster(), the
// exact preparation the provider gives an image before its reviews.
//
//   node --test test/coloring-lineart.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';

import { assertLineArt, lineArtStats, reviewRaster } from '../server/aiColoringProvider.js';

const root = new URL('..', import.meta.url);
const W = 1536;
const H = 1024;
const svg = (body) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="white"/>${body}</svg>`)).png().toBuffer();

const synthetic = {
  cleanLines: () => svg('<circle cx="500" cy="500" r="300" fill="none" stroke="black" stroke-width="7"/><path d="M900 800 Q1100 200 1400 800 Z" fill="none" stroke="black" stroke-width="7"/><rect x="200" y="100" width="300" height="160" rx="30" fill="none" stroke="black" stroke-width="5"/>'),
  shadedShapes: () => svg(Array.from({ length: 9 }, (_, i) => `<circle cx="${180 + (i % 3) * 560}" cy="${180 + Math.floor(i / 3) * 330}" r="140" fill="#${['999', 'bbb', '777'][i % 3]}" stroke="black" stroke-width="6"/>`).join('')),
  silhouette: () => svg(`<rect x="0" y="600" width="${W}" height="424" fill="black"/><circle cx="768" cy="300" r="200" fill="none" stroke="black" stroke-width="8"/>`),
  photoGradient: () => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><defs><radialGradient id="g"><stop offset="0" stop-color="#eee"/><stop offset="1" stop-color="#333"/></radialGradient><filter id="n"><feTurbulence baseFrequency="0.9" numOctaves="2"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope="0.25"/></feComponentTransfer></filter></defs><rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" filter="url(#n)"/></svg>`)).png().toBuffer(),
  blank: () => sharp({ create: { width: 128, height: 128, channels: 3, background: 'white' } }).png().toBuffer(),
  // The circle scripts/test-ai-coloring.mjs serves as its generated drawing.
  fixtureCircle: () => sharp(Buffer.from('<svg width="512" height="512"><rect width="512" height="512" fill="white"/><circle cx="256" cy="256" r="140" fill="none" stroke="black" stroke-width="10"/></svg>')).png().toBuffer(),
};

async function verdict(input) {
  const png = await reviewRaster(input);
  try {
    await assertLineArt(png);
    return 'pass';
  } catch (error) {
    assert.equal(error.code, 'unusable_page');
    return 'reject';
  }
}

test('clean outlines pass; shading, a photo, a painting, a silhouette and a blank page are refused', async () => {
  assert.equal(await verdict(await synthetic.cleanLines()), 'pass');
  assert.equal(await verdict(await synthetic.fixtureCircle()), 'pass');
  for (const name of ['shadedShapes', 'silhouette', 'photoGradient', 'blank']) {
    assert.equal(await verdict(await synthetic[name]()), 'reject', name);
  }
  const painted = readFileSync(new URL('public/media/family-postcard.webp', root));
  assert.equal(await verdict(painted), 'reject', 'painted postcard');
});

test('ten real flag outlines from the site all pass', async () => {
  const dir = new URL('public/flags-lineart/', root);
  const files = readdirSync(dir).filter((name) => name.endsWith('.png')).sort();
  assert.ok(files.length >= 10);
  const step = Math.floor(files.length / 10);
  const picked = Array.from({ length: 10 }, (_, i) => files[i * step]);
  for (const name of picked) assert.equal(await verdict(readFileSync(new URL(name, dir))), 'pass', name);
});

test('the counts come from sharp\'s dilate and equal a slow 5 x 5 reference', async () => {
  const png = await reviewRaster(await synthetic.shadedShapes());
  const fast = await lineArtStats(png);
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  let paper = 0;
  let ink = 0;
  let midFar = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = data[y * w + x];
      if (l >= 240) { paper++; continue; }
      if (l <= 100) { ink++; continue; }
      let near = false;
      for (let dy = -2; dy <= 2 && !near; dy++) {
        for (let dx = -2; dx <= 2 && !near; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < h && xx >= 0 && xx < w && data[yy * w + xx] <= 100) near = true;
        }
      }
      if (!near) midFar++;
    }
  }
  assert.deepEqual(fast, { pixels: w * h, paper, ink, midFar });
  assert.ok(midFar > 0.03 * w * h, 'the shaded fixture really has far mid-tones');
});

test('the thresholds sit exactly at 3 % far mid-tones and 35 % ink', async () => {
  // A 100 x 100 page: paper, one ink row band, and a grey block far from any ink.
  const page = (inkRows, greyPixels) => {
    const raw = Buffer.alloc(100 * 100, 255);
    raw.fill(0, 0, inkRows * 100);
    for (let i = 0; i < greyPixels; i++) raw[99 * 100 - 1 - i] = 180; // bottom rows, far from the ink band
    return sharp(raw, { raw: { width: 100, height: 100, channels: 1 } }).png().toBuffer();
  };
  assert.equal(await verdict(await page(5, 300)), 'pass'); // 3.00 % far grey
  assert.equal(await verdict(await page(5, 301)), 'reject');
  assert.equal(await verdict(await page(35, 0)), 'pass'); // 35 % ink
  assert.equal(await verdict(await page(36, 0)), 'reject');
});
