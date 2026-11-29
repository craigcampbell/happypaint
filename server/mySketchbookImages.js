// My Sketchbook: the server image pipeline (docs/specs/sketchbook.md 6.2).
//
// Every uploaded photo (and every saved picture added from the gallery) is decoded
// ONCE and re-encoded into three metadata-free WebP variants: full 2048, view 1024,
// thumb 320 (longest edge, never enlarged). Nothing of the original survives: no
// EXIF, GPS, XMP, IPTC or ICC, and the original bytes are never written to disk.
// sharp's default output carries no metadata, and the intermediate is raw pixels,
// so there is nothing to strip by hand. Never add withMetadata()/keepMetadata()/
// keepExif()/keepIccProfile()/withExif() here (test/my-sketchbook-images.test.mjs).
import { createHash } from 'node:crypto';

import sharp from 'sharp';

export const IMAGE_ERRORS = Object.freeze(['unsupported_type', 'too_small', 'bad_shape', 'bad_image', 'busy']);
export const IMAGE_SIZES = Object.freeze({
  full: { edge: 2048, quality: 86 },
  view: { edge: 1024, quality: 82 },
  thumb: { edge: 320, quality: 76 },
});
export const PIXEL_LIMIT = 25_000_000;
export const MIN_EDGE = 64;
export const MAX_ASPECT = 8;
export const ACCEPTED_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

const fail = (code) => Object.assign(new Error(code), { code });

// The real type of the bytes (the declared type is never trusted alone): JPEG, PNG,
// WebP, or a name for a type we refuse, or null.
export function sniffImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
      && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return 'image/webp';
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return 'image/gif';
  return null;
}

// bytes: Buffer -> { variants: { full, view, thumb }: { buffer, w, h }, sha256, bytes }
// declaredType: the request's Content-Type (or the sniffed type for gallery art); it must agree.
// sharpImpl: injectable for the decode-once test.
export async function processSketchbookImage(bytes, { declaredType = null, maxEdge = IMAGE_SIZES.full.edge, sharpImpl = sharp } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw fail('bad_image');
  const sniffed = sniffImageType(bytes);
  if (!sniffed || !ACCEPTED_TYPES.includes(sniffed)) throw fail('unsupported_type');
  if (declaredType && declaredType !== sniffed) throw fail('unsupported_type');
  const options = { limitInputPixels: PIXEL_LIMIT, failOn: 'error', pages: 1, sequentialRead: true };
  let meta;
  try {
    meta = await sharpImpl(bytes, options).metadata();
  } catch {
    throw fail('bad_image');
  }
  const w = Number(meta?.width);
  const h = Number(meta?.height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) throw fail('bad_image');
  // The header alone decides the pixel limit: nothing is decoded for a giant.
  if (w * h > PIXEL_LIMIT) throw fail('bad_image');
  if (w < MIN_EDGE || h < MIN_EDGE) throw fail('too_small');
  if (Math.max(w, h) / Math.min(w, h) > MAX_ASPECT) throw fail('bad_shape');
  let decoded;
  try {
    decoded = await sharpImpl(bytes, options)
      .rotate() // EXIF orientation applied; the tag is gone with everything else
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw fail('bad_image');
  }
  const { data, info } = decoded;
  const raw = { width: info.width, height: info.height, channels: info.channels };
  const variants = {};
  for (const [name, { edge, quality }] of Object.entries(IMAGE_SIZES)) {
    const size = Math.min(edge, maxEdge);
    const out = await sharp(data, { raw })
      .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .webp({ quality, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });
    variants[name] = { buffer: out.data, w: out.info.width, h: out.info.height };
  }
  const total = variants.full.buffer.length + variants.view.buffer.length + variants.thumb.buffer.length;
  return {
    variants,
    sha256: createHash('sha256').update(variants.full.buffer).digest('hex'),
    bytes: total,
  };
}

// A small JPEG copy of a page for a moderation report (9.1 step 4): longest edge maxDim,
// quality 80, retried at 60 when it is over maxBytes. -> { buffer, w, h }
export async function evidenceJpeg(bytes, { maxDim = 256, maxBytes = 160 * 1024 } = {}) {
  const make = (quality) => sharp(bytes, { limitInputPixels: PIXEL_LIMIT, failOn: 'error' })
    .flatten({ background: '#ffffff' })
    .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer({ resolveWithObject: true });
  let out = await make(80);
  if (out.data.length > maxBytes) out = await make(60);
  return { buffer: out.data, w: out.info.width, h: out.info.height };
}

// The view variant as a JPEG, in memory only, for a checker model that refuses WebP.
export async function jpegCopy(bytes, quality = 85) {
  return sharp(bytes, { limitInputPixels: PIXEL_LIMIT, failOn: 'error' }).jpeg({ quality }).toBuffer();
}

// At most `slots` image jobs at once; a later job waits up to waitMs, then fails with `busy`.
// setTimer/clearTimer are injectable for a fake clock.
export function createSemaphore(slots = 2, { waitMs = 20_000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let active = 0;
  const waiting = [];
  function release() {
    active -= 1;
    const next = waiting.shift();
    if (next) {
      clearTimer(next.timer);
      active += 1;
      next.resolve();
    }
  }
  async function run(fn) {
    if (active >= slots) {
      await new Promise((resolve, reject) => {
        const entry = { resolve, timer: null };
        entry.timer = setTimer(() => {
          const at = waiting.indexOf(entry);
          if (at >= 0) waiting.splice(at, 1);
          reject(fail('busy'));
        }, waitMs);
        waiting.push(entry);
      });
    } else {
      active += 1;
    }
    try {
      return await fn();
    } finally {
      release();
    }
  }
  return { run, state: () => ({ active, waiting: waiting.length }) };
}
