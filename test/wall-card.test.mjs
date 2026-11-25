// The Wall link-preview card route (server/wallCard.js), on its own Express app.
//
//   node --test test/wall-card.test.mjs
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { registerWallCard, renderWallCard, WALL_CARD } from '../server/wallCard.js';
import { makePngBytes } from './harness/syntheticPng.mjs';

const ID = 'wp_abc123';

async function fixture(t, { frames = {}, published = new Set([ID]), rateOk = () => true } = {}) {
  const reads = [];
  const app = express();
  registerWallCard(app, {
    rateOk,
    clientIp: () => 'test',
    isPublished: (id) => published.has(id),
    readFrame: (id) => { reads.push(id); return Object.hasOwn(frames, id) ? frames[id] : null; },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path) => {
    const res = await fetch(base + path);
    return { res, body: Buffer.from(await res.arrayBuffer()) };
  };
  return { get, reads, published };
}

const pngFrame = (w = 384, h = 240) => ({ mime: 'image/png', buffer: makePngBytes(w, h, (x, y) => [(x * 3) % 256, (y * 5) % 256, 120]) });

test('a published post answers a 1200 x 630 JPEG with the locked-down headers', async (t) => {
  const { get } = await fixture(t, { frames: { [ID]: pngFrame() } });
  const { res, body } = await get(`/wall-card/${ID}.jpg`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  const meta = await sharp(body).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', 1200, 630]);
});

test('renderWallCard letterboxes portrait, tiny and very wide sources to exactly 1200 x 630', async () => {
  for (const [w, h] of [[240, 384], [1, 1], [2000, 20]]) {
    const meta = await sharp(await renderWallCard(makePngBytes(w, h, [200, 40, 40]))).metadata();
    assert.deepEqual([meta.width, meta.height], [WALL_CARD.width, WALL_CARD.height], `${w} x ${h}`);
  }
  // The letterbox is the paper colour, not black and not the picture.
  const card = await renderWallCard(makePngBytes(240, 384, [200, 40, 40]));
  const { data, info } = await sharp(card).raw().toBuffer({ resolveWithObject: true });
  const corner = [data[0], data[1], data[2]];
  for (const [i, want] of [[0, 0xf7], [1, 0xf3], [2, 0xe8]]) assert.ok(Math.abs(corner[i] - want) <= 4, `corner ${corner} vs #f7f3e8`);
  assert.equal(info.channels, 3);
  await assert.rejects(renderWallCard(Buffer.from('not an image at all')));
});

test('the card is cached, and unpublishing stops it at once (a republish renders again)', async (t) => {
  const { get, reads, published } = await fixture(t, { frames: { [ID]: pngFrame() } });
  assert.equal((await get(`/wall-card/${ID}.jpg`)).res.status, 200);
  assert.equal((await get(`/wall-card/${ID}.jpg`)).res.status, 200);
  assert.deepEqual(reads, [ID], 'readFrame is called once for two requests');
  published.delete(ID);
  const gone = await get(`/wall-card/${ID}.jpg`);
  assert.equal(gone.res.status, 404);
  assert.deepEqual(JSON.parse(gone.body.toString()), { error: 'not found' });
  assert.deepEqual(reads, [ID], 'an unpublished post never reads its frame');
  published.add(ID);
  assert.equal((await get(`/wall-card/${ID}.jpg`)).res.status, 200);
  assert.deepEqual(reads, [ID, ID], 'the cached card was dropped when the post was unpublished');
});

test('two requests at the same time share one render', async (t) => {
  const { get, reads } = await fixture(t, { frames: { [ID]: pngFrame(800, 500) } });
  const [a, b] = await Promise.all([get(`/wall-card/${ID}.jpg`), get(`/wall-card/${ID}.jpg`)]);
  assert.deepEqual([a.res.status, b.res.status], [200, 200]);
  assert.deepEqual(reads, [ID]);
  assert.equal(Buffer.compare(a.body, b.body), 0);
});

test('404 for a wrong extension, a traversal, an unknown id and a missing frame; 429 when the limiter refuses', async (t) => {
  const { get, reads } = await fixture(t, { frames: { [ID]: pngFrame() }, published: new Set([ID, 'wp_noframe']) });
  for (const path of ['/wall-card/wp_x.png', '/wall-card/..%2Fx.jpg', '/wall-card/../x.jpg', '/wall-card/wp_unknown.jpg', '/wall-card/wp_noframe.jpg', '/wall-card/wp_.jpg', `/wall-card/${ID}.jpg.jpg`]) {
    assert.equal((await get(path)).res.status, 404, path);
  }
  assert.deepEqual(reads, ['wp_noframe'], 'readFrame only ever sees a published, well-formed id');
  const limited = await fixture(t, { frames: { [ID]: pngFrame() }, rateOk: () => false });
  const refused = await limited.get(`/wall-card/${ID}.jpg`);
  assert.equal(refused.res.status, 429);
  assert.deepEqual(JSON.parse(refused.body.toString()), { error: 'slow_down' });
  assert.deepEqual(limited.reads, []);
});

test('a frame sharp cannot render is sent as it is, with its own type, and not cached', async (t) => {
  // A PNG signature and header with no image data: sniffs as PNG, sharp refuses it.
  const broken = makePngBytes(4, 4, [1, 2, 3]).subarray(0, 33);
  await assert.rejects(renderWallCard(broken));
  const { get, reads } = await fixture(t, { frames: { [ID]: { mime: 'image/png', buffer: broken } } });
  const first = await get(`/wall-card/${ID}.jpg`);
  assert.equal(first.res.status, 200);
  assert.equal(first.res.headers.get('content-type'), 'image/png');
  assert.equal(first.res.headers.get('cache-control'), 'no-store');
  assert.equal(first.res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(Buffer.compare(first.body, broken), 0, 'the same bytes');
  await get(`/wall-card/${ID}.jpg`);
  assert.deepEqual(reads, [ID, ID], 'the fallback is not cached');
});

test('the cache keeps at most 64 cards', async (t) => {
  const frames = {};
  const published = new Set();
  for (let i = 0; i < 66; i += 1) { frames[`wp_n${i}`] = pngFrame(8, 5); published.add(`wp_n${i}`); }
  const { get, reads } = await fixture(t, { frames, published });
  for (let i = 0; i < 66; i += 1) assert.equal((await get(`/wall-card/wp_n${i}.jpg`)).res.status, 200);
  assert.equal(reads.length, 66);
  await get('/wall-card/wp_n65.jpg'); // newest: still cached
  assert.equal(reads.length, 66);
  await get('/wall-card/wp_n0.jpg'); // oldest: evicted
  assert.equal(reads.length, 67);
});
