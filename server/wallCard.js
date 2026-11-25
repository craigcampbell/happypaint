// Wall link previews: each published Wall post as a 1200 x 630 JPEG card, the
// size the page's static og:image:width / og:image:height tags already claim.
// The post's first frame is letterboxed on the paper colour, never cropped.
//
// Not account-gated on purpose: Wall posts and their link previews already work
// without accounts; this only changes which URL the og:image tag names.
// Publication is checked on EVERY request, so an unpublished post stops being
// served at once (other sites may keep their own copy of a preview).
import sharp from 'sharp';

export const WALL_CARD = Object.freeze({ width: 1200, height: 630, background: '#f7f3e8', quality: 86, cacheEntries: 64 });

const CARD_FILE = /^(wp_[a-z0-9]{1,40})\.jpg$/i;
const FALLBACK_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

// Buffer of a PNG, JPEG, GIF or WebP -> JPEG Buffer, exactly 1200 x 630. Throws on non-image input.
export async function renderWallCard(bytes) {
  return sharp(bytes, { limitInputPixels: 4_000_000, failOn: 'error' })
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: WALL_CARD.width, height: WALL_CARD.height, fit: 'contain', background: WALL_CARD.background, kernel: 'cubic' })
    .jpeg({ quality: WALL_CARD.quality, mozjpeg: true })
    .toBuffer();
}

// isPublished(id) -> boolean; readFrame(id) -> { mime, buffer } | null (mime from the
// server's own byte sniffing, never from the upload); rateOk / clientIp as in server.js.
export function registerWallCard(app, { isPublished, readFrame, rateOk, clientIp }) {
  const cache = new Map(); // id -> JPEG Buffer, oldest first (a small LRU)
  const inflight = new Map(); // id -> Promise<{ buffer, mime, cache } | null>

  const notFound = (res) => res.status(404).json({ error: 'not found' });
  const send = (res, mime, buffer) => {
    res.set('Content-Type', mime);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', 'no-store');
    res.send(buffer);
  };
  const published = (id) => { try { return Boolean(isPublished(id)); } catch { return false; } };

  async function build(id) {
    let frame = null;
    try { frame = readFrame(id); } catch { frame = null; }
    if (!frame || !Buffer.isBuffer(frame.buffer) || !frame.buffer.length) return null;
    try {
      return { buffer: await renderWallCard(frame.buffer), mime: 'image/jpeg', cache: true };
    } catch {
      // A valid frame sharp cannot turn into a card: send the frame itself, which is what
      // og:image pointed at before, so a preview is never worse than it was. Not cached.
      return FALLBACK_MIME.has(frame.mime) ? { buffer: frame.buffer, mime: frame.mime, cache: false } : null;
    }
  }

  app.get('/wall-card/:file', async (req, res) => {
    const m = CARD_FILE.exec(String(req.params.file || ''));
    if (!m) return notFound(res);
    if (!rateOk(`wallcard:${clientIp(req)}`, 120, 60_000)) return res.status(429).json({ error: 'slow_down' });
    const id = m[1];
    if (!published(id)) { cache.delete(id); return notFound(res); }
    const hit = cache.get(id);
    if (hit) {
      cache.delete(id);
      cache.set(id, hit);
      return send(res, 'image/jpeg', hit);
    }
    let pending = inflight.get(id);
    if (!pending) {
      pending = build(id).finally(() => inflight.delete(id));
      inflight.set(id, pending);
    }
    let card = null;
    try { card = await pending; } catch { card = null; }
    // Publication may have been withdrawn while the card was being made.
    if (!card || !published(id)) { cache.delete(id); return notFound(res); }
    if (card.cache) {
      cache.delete(id);
      cache.set(id, card.buffer);
      while (cache.size > WALL_CARD.cacheEntries) cache.delete(cache.keys().next().value);
    }
    return send(res, card.mime, card.buffer);
  });

  return { cacheSize: () => cache.size };
}
