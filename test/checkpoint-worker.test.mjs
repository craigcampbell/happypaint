/* eslint-env node */
// Phase-3 trusted checkpoint WORKER tests, real Chromium, real renders.
//
// Covers (contract stage gate 1 + security cases):
//  - real worker roundtrip: per-layer full-res transparent PNGs (magic +
//    sha256 verified here AGAIN outside the worker), hidden-layer pixels
//    retained, RGBA readback hash, mix state wire shape + dimensions;
//  - multi-layer routing + wet-mix (v2 oil) + seeded eraser + inline image op;
//  - job rejection: renderer-version mismatch, malformed job, budget exceeded;
//  - missing executable: manager inert, submit rejects 'disabled';
//  - job timeout: SIGKILL + respawn, the NEXT job succeeds on a fresh child.
//
//   node --test test/checkpoint-worker.test.mjs
//
// Requires a Chromium/Chrome executable (CHECKPOINT_CHROME_PATH, else
// /usr/bin/google-chrome); the whole file skips cleanly without one.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCheckpointWorker } from '../server/checkpointWorker.js';
import { checkpointRendererVersion } from '../server/checkpointVersion.js';
import { checkpointLayersKey } from '../src/utils/checkpointFormat.js';

const CHROME_CANDIDATES = [
  process.env.CHECKPOINT_CHROME_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => existsSync(p));
const VERSION = checkpointRendererVersion();
const PNG_MAGIC = '89504e47';
// 2x2 opaque red PNG (inline raster for the image op).
const RED_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP8z8DwnwEKmBgQAAA9+AED0yx0AAAAAABJRU5ErkJggg==';

const stroke = (id, seed, color, pts, extra = {}) => ({
  kind: 'draw', strokeId: id,
  settings: { brush: 'marker', color, size: 24, opacity: 1, seed, ...(extra.settings || {}) },
  points: pts.map(([x, y]) => ({ x, y })),
  end: true,
  ...(extra.op || {}),
});

// brushmix: the frozen November 2026 oil / gouache dabs with mixModel "vivid"
// (the v3-vivid golden group's literals), so this test never follows a preset.
const VIVID_DABS = JSON.parse(readFileSync(new URL('../scripts/lab/golden-2026-11-vivid-dabs.json', import.meta.url), 'utf8'));
const wavePts = (y0, n = 90) => Array.from({ length: n }, (_, i) => [200 + i * 10, y0 + Math.round(30 * Math.sin(i / 9))]);
// A blue gouache under-stroke, then a wet red oil stroke along it whose dabs
// sample the layer-0 mix map and mix (vivid: K-M hue with the chroma kept).
function vividJob(oilColor, mixModel = 'vivid') {
  const v3 = (brush, dab, extra = {}) => ({ settings: { v: 3, brush, size: 40, dab, ...extra } });
  return makeJob({
    throughOpId: 2,
    layers: [{ id: 'L0', visible: true, opacity: 1 }],
    ops: [
      stroke('u1', 101, '#1e88e5', wavePts(600), v3('gouache', VIVID_DABS.gouache)),
      stroke('v1', 202, oilColor, wavePts(610), v3('oil', { ...VIVID_DABS.oil, mixModel }, { wet: true })),
    ],
  });
}

// wetfix: a black marker line, then a red/blue Watercolor scrub across it
// (the frozen vivid watercolor literal, so it never follows a preset), wet or
// dry, with or without wetBlend "over". The worker renders through the same
// makeStrokeEntryCore + prepareStrokeCommit + buf.commit as the app.
function wetOverJob(wetBlend, wet = true) {
  const dab = wetBlend ? { ...VIVID_DABS.watercolor, wetBlend } : VIVID_DABS.watercolor;
  const wash = (id, seed, color, y0) => stroke(id, seed, color, wavePts(y0), { settings: { v: 3, brush: 'watercolor', size: 40, dab, ...(wet ? { wet: true } : {}) } });
  return makeJob({
    throughOpId: 5,
    layers: [{ id: 'L0', visible: true, opacity: 1 }],
    ops: [
      stroke('line', 7, '#111111', [[600, 450], [600, 800]], { settings: { size: 6 } }),
      wash('w1', 301, '#e53935', 600),
      wash('w2', 302, '#1e88e5', 606),
      wash('w3', 303, '#e53935', 612),
      wash('w4', 304, '#1e88e5', 618),
    ],
  });
}

function makeJob(overrides = {}) {
  return {
    rendererVersion: VERSION,
    frameId: 'f0',
    throughOpId: 6,
    layers: [
      { id: 'L0', visible: true, opacity: 1 },
      { id: 'L1', visible: false, opacity: 0.5 }, // hidden: pixels must STILL be rendered
    ],
    ops: [
      stroke('s1', 11, '#ff0000', [[100, 100], [500, 400], [900, 200]]),
      stroke('s2', 22, '#00aa00', [[200, 900], [600, 1200]], { op: { layerId: 'L1' } }),
      // Wet mixing: a seeded v2 oil stroke samples the layer-0 mix map.
      stroke('s3', 33, '#2244cc', [[300, 300], [700, 700], [1100, 500]], { settings: { v: 2, brush: 'oil' } }),
      // Seeded eraser cuts deterministic holes.
      stroke('s4', 44, '#000000', [[450, 350], [550, 450]], { settings: { brush: 'eraser', size: 60 } }),
      { kind: 'shape', tool: 'rect', start: { x: 1200, y: 800 }, end: { x: 1500, y: 1100 }, opts: { color: '#880088', fillShape: true } },
      { kind: 'image', dataUrl: `data:image/png;base64,${RED_PNG_B64}`, x: 1600, y: 1200, w: 200, h: 200 },
    ],
    budgets: { maxOps: 100, maxPoints: 100000, maxBytes: 16 * 1024 * 1024, maxLayerB64: 16 * 1024 * 1024 },
    ...overrides,
  };
}

test('trusted checkpoint worker (real chromium)', { skip: !CHROME && 'no chrome executable found' }, async (t) => {
  await t.test('renders a real job: PNG roundtrip assets + mix state, hashes verify', async () => {
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 60000 });
    assert.equal(worker.available, true);
    const job = makeJob();
    const frame = await worker.submit(job);
    await worker.close();

    assert.equal(frame.frameId, 'f0');
    assert.equal(frame.throughOpId, 6);
    assert.equal(frame.layersKey, checkpointLayersKey(job.layers));
    assert.equal(frame.layers.length, 2);
    assert.deepEqual(frame.layers.map((l) => l.id), ['L0', 'L1']);
    for (const layer of frame.layers) {
      const png = Buffer.from(layer.pngBase64, 'base64');
      assert.equal(png.subarray(0, 4).toString('hex'), PNG_MAGIC, 'layer asset is a PNG');
      assert.equal(createHash('sha256').update(png).digest('hex'), layer.pngSha256, 'pngSha256 honest');
      assert.match(layer.rgbaSha256, /^[a-f0-9]{64}$/);
      // PNG IHDR dimensions: full document resolution.
      assert.equal(png.readUInt32BE(16), 4000, 'png width 4000');
      assert.equal(png.readUInt32BE(20), 2500, 'png height 2500');
    }
    // Hidden layer retained real pixels (visibility is a composite-time
    // concern, never baked out of the editable layer asset): both PNGs must
    // differ and the hidden layer's asset must be non-trivial.
    assert.notEqual(frame.layers[0].pngSha256, frame.layers[1].pngSha256);
    assert.ok(Buffer.from(frame.layers[1].pngBase64, 'base64').length > 5000, 'hidden layer kept its ink');
    // Mix state: mirror dims (4000/8 x 2500/8) + exact pixel payload length.
    const ms = frame.mixState;
    assert.equal(ms.version, 1);
    assert.equal(ms.width, 500);
    assert.equal(ms.height, 313);
    assert.equal(Buffer.from(ms.pixelsBase64, 'base64').length, 500 * 313 * 4);
    assert.ok(ms.dirty === null || [ms.dirty.x0, ms.dirty.y0, ms.dirty.w, ms.dirty.h].every(Number.isFinite));
    const stats = worker.stats();
    assert.equal(stats.completed, 1);
    assert.equal(stats.failed, 0);
  });

  await t.test('renders a vivid wet oil op (paintMix.js + srgbTables.js served to the page)', async () => {
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 60000 });
    const vivid = await worker.submit(vividJob('#ff0000'));
    // A hostile rgb() channel reads as 255 on the vivid path (spec 10.1 item 11).
    const hostile = await worker.submit(vividJob('rgb(999,0,0)'));
    const km = await worker.submit(vividJob('#ff0000', 'km'));
    // What a renderer that does not know "vivid" paints (normalized to "").
    const plain = await worker.submit(vividJob('#ff0000', ''));
    const stats = worker.stats();
    await worker.close();
    assert.equal(vivid.throughOpId, 2);
    assert.equal(vivid.layers.length, 1);
    assert.match(vivid.layers[0].rgbaSha256, /^[a-f0-9]{64}$/);
    assert.equal(hostile.layers[0].rgbaSha256, vivid.layers[0].rgbaSha256, 'rgb(999,0,0) paints the same pixels as #ff0000');
    assert.notEqual(km.layers[0].rgbaSha256, vivid.layers[0].rgbaSha256, 'the vivid op took the vivid path (mix and chroma-keeping tints), not km');
    assert.notEqual(plain.layers[0].rgbaSha256, vivid.layers[0].rgbaSha256, 'the vivid op was not dropped to the legacy path');
    assert.notEqual(plain.layers[0].rgbaSha256, km.layers[0].rgbaSha256, 'the under-stroke is really sampled');
    assert.equal(stats.completed, 4);
    assert.equal(stats.failed, 0);
  });

  await t.test('renders a wet Watercolor op with wetBlend "over" (wetfix: source-over commit, thin grain, floor)', async () => {
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 60000 });
    const over = await worker.submit(wetOverJob('over'));
    const again = await worker.submit(wetOverJob('over'));
    const plain = await worker.submit(wetOverJob(null));
    // What a renderer that does not know the value paints: the key is dropped.
    const unknown = await worker.submit(wetOverJob('OVER'));
    const dryOver = await worker.submit(wetOverJob('over', false));
    const dryPlain = await worker.submit(wetOverJob(null, false));
    const stats = worker.stats();
    await worker.close();
    assert.equal(over.throughOpId, 5);
    assert.equal(over.layers.length, 1);
    assert.match(over.layers[0].rgbaSha256, /^[a-f0-9]{64}$/);
    assert.equal(again.layers[0].rgbaSha256, over.layers[0].rgbaSha256, 'the floor is deterministic in the worker');
    assert.notEqual(over.layers[0].rgbaSha256, plain.layers[0].rgbaSha256, 'the wet wash with the field took the wet-over path');
    assert.equal(unknown.layers[0].rgbaSha256, plain.layers[0].rgbaSha256, 'an unknown wetBlend value paints exactly today\'s wash');
    assert.equal(dryOver.layers[0].rgbaSha256, dryPlain.layers[0].rgbaSha256, 'a dry stroke with the field is untouched (multiply glaze)');
    assert.notEqual(dryPlain.layers[0].rgbaSha256, plain.layers[0].rgbaSha256, 'the wet strokes really are wet');
    assert.equal(stats.completed, 6);
    assert.equal(stats.failed, 0);
  });

  await t.test('rejects a renderer-version mismatch (stale bundle fence)', async () => {
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 30000 });
    await assert.rejects(
      worker.submit(makeJob({ rendererVersion: '0'.repeat(64) })),
      (err) => /version mismatch/.test(err.message),
    );
    await worker.close();
  });

  await t.test('rejects malformed jobs and budget overruns before rendering', async () => {
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 30000 });
    await assert.rejects(worker.submit(makeJob({ ops: 'nope' })), /job rejected/);
    await assert.rejects(worker.submit(makeJob({ throughOpId: -1 })), /job rejected/);
    await assert.rejects(worker.submit(makeJob({ layers: [] })), /job rejected/);
    await assert.rejects(
      worker.submit(makeJob({ budgets: { maxOps: 2, maxPoints: 100, maxBytes: 1024 } })),
      /budget/,
    );
    await assert.rejects(
      worker.submit(makeJob({ budgets: { maxOps: 100, maxPoints: 2, maxBytes: 16 * 1024 * 1024 } })),
      /point budget/,
    );
    const stats = worker.stats();
    assert.ok(stats.failed >= 5, `rejections counted (got ${JSON.stringify(stats)})`);
    await worker.close();
  });

  await t.test('job timeout kills the child; a later job succeeds on the respawn', async () => {
    // 900ms is far under a cold Chromium launch + 4000x2500 render, so the
    // first job must time out; the manager SIGKILLs and respawns lazily.
    const worker = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 900 });
    await assert.rejects(worker.submit(makeJob()), (err) => err.code === 'timeout');
    assert.ok(worker.stats().timeouts >= 1);
    await worker.close();

    const patient = createCheckpointWorker({ chromePath: CHROME, timeoutMs: 60000 });
    const frame = await patient.submit(makeJob());
    assert.equal(frame.throughOpId, 6);
    await patient.close();
  });
});

test('worker with a missing executable is inert (never blocks startup/join)', async () => {
  const worker = createCheckpointWorker({ chromePath: '/nonexistent/no-such-chrome' });
  assert.equal(worker.available, false);
  assert.equal(worker.reason, 'chrome_missing');
  await assert.rejects(worker.submit(makeJob()), (err) => err.code === 'disabled');
  assert.equal(worker.stats().spawns, 0, 'nothing ever spawned');
});
