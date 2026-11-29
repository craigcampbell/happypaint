/* eslint-env node */
// My sketchbook: the server image pipeline (docs/specs/sketchbook.md 6.2, test plan 16.1).
// sharp in process; every input is built here, nothing is read from outside the test.
//   node --test test/my-sketchbook-images.test.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { crc32 } from 'node:zlib';

import sharp from 'sharp';

import { createSemaphore, evidenceJpeg, processSketchbookImage, sniffImageType } from '../server/mySketchbookImages.js';
import { jpegWithGps, solid } from './fixtures/sketchbookImages.mjs';

const noise = (width, height) => sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });

test('the test input really carries GPS EXIF, orientation 6 and XMP', async () => {
  const input = await jpegWithGps();
  const meta = await sharp(input).metadata();
  assert.equal(meta.orientation, 6);
  assert.ok(meta.exif && meta.exif.includes(Buffer.from('MM')));
  assert.ok(meta.xmp);
  assert.ok(input.includes(Buffer.from('Exif\0\0', 'latin1')));
  assert.ok(input.includes(Buffer.from('x:xmpmeta')));
});

test('every variant is metadata-free WebP and the orientation was applied', async () => {
  const out = await processSketchbookImage(await jpegWithGps(400, 200), { declaredType: 'image/jpeg' });
  for (const name of ['full', 'view', 'thumb']) {
    const { buffer } = out.variants[name];
    assert.equal(sniffImageType(buffer), 'image/webp', name);
    const meta = await sharp(buffer).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.exif, undefined, `${name} exif`);
    assert.equal(meta.xmp, undefined, `${name} xmp`);
    assert.equal(meta.iptc, undefined, `${name} iptc`);
    assert.equal(meta.icc, undefined, `${name} icc`);
    assert.equal(meta.orientation, undefined, `${name} orientation tag`);
    assert.equal(buffer.includes(Buffer.from('Exif\0\0', 'latin1')), false);
    assert.equal(buffer.includes(Buffer.from('GPS')), false);
    assert.equal(buffer.includes(Buffer.from('x:xmpmeta')), false);
    assert.equal(buffer.includes(Buffer.from('Kid Name')), false);
  }
  assert.deepEqual([out.variants.full.w, out.variants.full.h], [200, 400], 'tag 6 turned 400x200 upright');
  assert.match(out.sha256, /^[a-f0-9]{64}$/);
  assert.equal(out.bytes, out.variants.full.buffer.length + out.variants.view.buffer.length + out.variants.thumb.buffer.length);
});

test('sizes: three variants, never enlarged', async () => {
  const big = await processSketchbookImage(await solid(4000, 3000).jpeg().toBuffer(), { declaredType: 'image/jpeg' });
  assert.deepEqual([big.variants.full.w, big.variants.full.h], [2048, 1536]);
  assert.deepEqual([big.variants.view.w, big.variants.view.h], [1024, 768]);
  assert.deepEqual([big.variants.thumb.w, big.variants.thumb.h], [320, 240]);
  const small = await processSketchbookImage(await solid(300, 200).png().toBuffer(), { declaredType: 'image/png' });
  assert.deepEqual([small.variants.full.w, small.variants.full.h], [300, 200]);
  assert.deepEqual([small.variants.view.w, small.variants.view.h], [300, 200]);
  assert.deepEqual([small.variants.thumb.w, small.variants.thumb.h], [300, 200]);
  const webp = await processSketchbookImage(await solid(500, 500).webp().toBuffer(), { declaredType: 'image/webp' });
  assert.equal(webp.variants.full.w, 500);
});

function pngHeader(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const type = Buffer.from('IHDR');
  const len = Buffer.alloc(4); len.writeUInt32BE(13, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, ihdr])) >>> 0, 0);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), len, type, ihdr, crc]);
}

test('refusals', async () => {
  const code = async (bytes, declaredType) => {
    try { await processSketchbookImage(bytes, { declaredType }); return 'accepted'; } catch (e) { return e.code; }
  };
  assert.equal(await code(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>'), 'image/png'), 'unsupported_type');
  assert.equal(await code(await solid(100, 100).gif().toBuffer(), 'image/png'), 'unsupported_type');
  assert.equal(await code(Buffer.concat([Buffer.from('BM'), Buffer.alloc(200)]), 'image/png'), 'unsupported_type');
  assert.equal(await code(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(100)]), 'image/jpeg'), 'unsupported_type');
  assert.equal(await code(Buffer.from('hello, this is just text and not a picture'), 'image/jpeg'), 'unsupported_type');
  assert.equal(await code(await solid(200, 200).jpeg().toBuffer(), 'image/png'), 'unsupported_type', 'declared png, bytes jpeg');
  assert.equal(await code(await solid(60, 60).png().toBuffer(), 'image/png'), 'too_small');
  assert.equal(await code(await solid(2000, 100).png().toBuffer(), 'image/png'), 'bad_shape');
  const full = await noise(400, 300).jpeg({ quality: 95 }).toBuffer();
  assert.equal(await code(full.subarray(0, Math.floor(full.length / 2)), 'image/jpeg'), 'bad_image', 'truncated');
  assert.equal(await code(pngHeader(30000, 30000), 'image/png'), 'bad_image', 'over the pixel limit');
  assert.equal(await code(Buffer.alloc(0), 'image/png'), 'bad_image');
});

test('transparency flattens to white', async () => {
  const clear = await solid(100, 100, 4, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer();
  const out = await processSketchbookImage(clear, { declaredType: 'image/png' });
  const { data, info } = await sharp(out.variants.full.buffer).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 3);
  assert.ok(data[0] > 245 && data[1] > 245 && data[2] > 245, `white, got ${data[0]},${data[1]},${data[2]}`);
});

test('the input is decoded once for three variants', async () => {
  let decodes = 0;
  const spy = (input, options) => {
    const instance = sharp(input, options);
    const toBuffer = instance.toBuffer.bind(instance);
    instance.toBuffer = (...args) => { decodes += 1; return toBuffer(...args); };
    return instance;
  };
  await processSketchbookImage(await solid(1200, 900).jpeg().toBuffer(), { declaredType: 'image/jpeg', sharpImpl: spy });
  assert.equal(decodes, 1);
});

test('the semaphore runs two at once and refuses a third after the wait (fake clock)', async () => {
  const timers = [];
  const sem = createSemaphore(2, { waitMs: 20_000, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { t.cleared = true; } });
  const releases = [];
  const job = () => new Promise((r) => releases.push(r));
  const a = sem.run(job);
  const b = sem.run(job);
  const c = sem.run(job);
  const d = sem.run(job);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sem.state(), { active: 2, waiting: 2 });
  assert.equal(timers.length, 2);
  assert.equal(timers[0].ms, 20_000);
  // The first finishes: the third starts and its timer is cleared.
  releases[0]('a');
  assert.equal(await a, 'a');
  await new Promise((r) => setImmediate(r));
  assert.equal(timers[0].cleared, true);
  assert.deepEqual(sem.state(), { active: 2, waiting: 1 });
  // The fourth waits out its 20 s: busy.
  timers[1].fn();
  await assert.rejects(d, (e) => e.code === 'busy');
  releases[1]('b');
  releases[2]('c');
  assert.equal(await b, 'b');
  assert.equal(await c, 'c');
  assert.deepEqual(sem.state(), { active: 0, waiting: 0 });
});

test('the evidence copy is a small JPEG', async () => {
  const out = await evidenceJpeg(await solid(1024, 768).webp().toBuffer(), { maxDim: 256, maxBytes: 160 * 1024 });
  assert.equal(sniffImageType(out.buffer), 'image/jpeg');
  assert.deepEqual([out.w, out.h], [256, 192]);
});
