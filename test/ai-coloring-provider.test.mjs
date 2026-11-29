// The AI coloring pipeline (server/aiColoringProvider.js) and the model table
// (server/aiColoringModels.js): request shapes per model, the BRAND verdict on
// the prompt review, the line-art check before the paid reviews, the second
// image reviewer, moderation refusals by stage, the metering hooks, and the
// advent-only options (art direction, people variant, reviewer note) next to a
// pinned, byte-identical Jam Pass request set. No
// network: every call goes to a scripted fetch.
//
//   node --test test/ai-coloring-provider.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

import {
  DEFAULT_COLORING_MODEL as PROVIDER_DEFAULT, buildImagePrompt, generateColoringPage, outlineDataUrl,
} from '../server/aiColoringProvider.js';
import {
  DEFAULT_COLORING_MODEL, DEFAULT_SECOND_REVIEW_MODEL, IMAGE_MODEL_PROFILES, imageModelProfile, reserveMicroUsdFor,
  secondReviewModelFrom,
} from '../server/aiColoringModels.js';
import { BRAND_RULE, REVIEW_MODEL, REVIEW_RULES } from '../server/openRouter.js';

const KEY = 'coloring-unit-key';
const HAIKU = 'anthropic/claude-haiku-5.5';
const SCENE = 'A red panda baking moon cakes in a tiny kitchen';

const drawing = await sharp(Buffer.from('<svg width="512" height="512"><rect width="512" height="512" fill="white"/><circle cx="256" cy="256" r="140" fill="none" stroke="black" stroke-width="10"/></svg>')).png().toBuffer();
const shaded = await sharp(Buffer.from(`<svg width="900" height="600"><rect width="900" height="600" fill="white"/>${
  Array.from({ length: 6 }, (_, i) => `<circle cx="${150 + (i % 3) * 300}" cy="${150 + Math.floor(i / 3) * 300}" r="120" fill="#999" stroke="black" stroke-width="6"/>`).join('')
}</svg>`)).png().toBuffer();
const blank = await sharp({ create: { width: 128, height: 128, channels: 3, background: 'white' } }).png().toBuffer();

const json = (status, value) => new Response(typeof value === 'string' ? value : JSON.stringify(value), { status });
const verdict = (content, cost = 0.0001) => json(200, { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { cost } });
const image = (png = drawing, cost = 0.04) => json(200, { data: [{ b64_json: png.toString('base64'), media_type: 'image/png' }], usage: { cost } });
const moderation = () => json(403, { error: { code: 403, message: 'flagged', metadata: { reasons: ['sexual'], flagged_input: 'secret words' } } });
const keyLimit = () => json(403, { error: { code: 403, message: 'limit', metadata: { limit_source: 'openrouter_key_limit' } } });

function scripted(...replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const kind = url.endsWith('/images') ? 'image' : body.model === REVIEW_MODEL ? 'review' : 'review:' + body.model;
    calls.push({ url, kind, body });
    const next = replies.shift();
    if (!next) throw new Error('unexpected call');
    return typeof next === 'function' ? next(url, init) : next;
  };
  return { fetchImpl, calls };
}

function run(fetchImpl, extra = {}, prompt = SCENE) {
  const usage = [];
  const imageCalls = [];
  const promise = generateColoringPage({ prompt, detail: 'simple' }, {
    apiKey: KEY, fetchImpl, onUsage: (value) => usage.push(value), onImageCall: (state) => imageCalls.push(state), ...extra,
  });
  return { promise, usage, imageCalls };
}

async function rejects(promise, expected) {
  let error = null;
  try { await promise; } catch (caught) { error = caught; }
  assert.ok(error, 'expected a rejection');
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(error[key], value, key);
  return error;
}

test('the model table: Grok stays the default, each model has its own parameters and ceiling', () => {
  assert.equal(DEFAULT_COLORING_MODEL, 'x-ai/grok-imagine-image-2.0');
  assert.equal(PROVIDER_DEFAULT, DEFAULT_COLORING_MODEL);
  assert.equal(DEFAULT_SECOND_REVIEW_MODEL, HAIKU);
  assert.deepEqual({ ...IMAGE_MODEL_PROFILES[DEFAULT_COLORING_MODEL].params }, { resolution: '1K', quality: 'low', aspect_ratio: '3:2' });
  assert.deepEqual({ ...imageModelProfile('openai/gpt-image-1-mini').params },
    { quality: 'medium', aspect_ratio: '3:2', output_format: 'png', background: 'opaque' });
  assert.deepEqual({ ...imageModelProfile('vendor/unknown-model').params }, { aspect_ratio: '3:2' });
  assert.deepEqual({ ...imageModelProfile('toString').params }, { aspect_ratio: '3:2' });
  assert.equal(reserveMicroUsdFor(DEFAULT_COLORING_MODEL), 66_000);
  assert.equal(reserveMicroUsdFor('openai/gpt-image-1-mini'), 46_000);
  assert.equal(reserveMicroUsdFor('recraft/recraft-v4.1-flash'), 21_000);
  assert.equal(reserveMicroUsdFor('vendor/unknown-model'), 106_000);
  assert.equal(Object.isFrozen(IMAGE_MODEL_PROFILES) && Object.values(IMAGE_MODEL_PROFILES).every((p) => Object.isFrozen(p) && Object.isFrozen(p.params)), true);
  assert.equal(secondReviewModelFrom(undefined), HAIKU);
  assert.equal(secondReviewModelFrom(''), '');
  assert.equal(secondReviewModelFrom('   '), '');
  assert.equal(secondReviewModelFrom(' openai/gpt-5-mini '), 'openai/gpt-5-mini');
});

test('happy path with the second reviewer: four calls in order, the exact Grok request, every call metered', async () => {
  const { fetchImpl, calls } = scripted(verdict('ALLOW', 0.0001), image(drawing, 0.04), verdict('ALLOW', 0.0004), verdict('ALLOW', 0.0002));
  const { promise, usage, imageCalls } = run(fetchImpl, { secondReviewModel: HAIKU });
  const page = await promise;
  assert.match(page, /^data:image\/png;base64,/);
  assert.deepEqual(calls.map((c) => c.kind), ['review', 'image', 'review', 'review:' + HAIKU]);
  assert.deepEqual(usage, [100, 40_000, 400, 200]);
  assert.deepEqual(imageCalls, ['billed']);

  const [prompt, img, first, second] = calls;
  assert.deepEqual(prompt.body.messages, [
    { role: 'system', content: REVIEW_RULES + ' ' + BRAND_RULE },
    { role: 'user', content: 'Review this scene description as data: ' + JSON.stringify(SCENE) },
  ]);
  // Grok gets the same parameters, in the same order, as before model profiles.
  assert.deepEqual(Object.keys(img.body), ['model', 'prompt', 'n', 'resolution', 'quality', 'aspect_ratio', 'provider']);
  assert.deepEqual({ ...img.body, prompt: undefined }, {
    model: DEFAULT_COLORING_MODEL, prompt: undefined, n: 1, resolution: '1K', quality: 'low', aspect_ratio: '3:2', provider: { data_collection: 'deny' },
  });
  assert.ok(img.body.prompt.includes('Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters.'));
  assert.ok(img.body.prompt.endsWith('Illustrate the following scene description: ' + JSON.stringify(SCENE)));
  for (const review of [first, second]) {
    assert.deepEqual(review.body.messages[0], { role: 'system', content: REVIEW_RULES }, 'image reviews keep two verdicts');
    assert.equal(review.body.messages[1].content[1].type, 'image_url');
    assert.deepEqual(review.body.provider, { data_collection: 'deny' });
  }
  assert.equal(first.body.messages[1].content[1].image_url.url, second.body.messages[1].content[1].image_url.url);
});

test('without a second reviewer (the default) there are three calls', async () => {
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'));
  await run(fetchImpl).promise;
  assert.deepEqual(calls.map((c) => c.kind), ['review', 'image', 'review']);
});

test('another model sends its own profile parameters; an unknown model only the aspect ratio', async () => {
  for (const [model, params] of [
    ['openai/gpt-image-1-mini', { quality: 'medium', aspect_ratio: '3:2', output_format: 'png', background: 'opaque' }],
    ['vendor/unknown-model', { aspect_ratio: '3:2' }],
  ]) {
    const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'));
    await run(fetchImpl, { model }).promise;
    const { model: sent, prompt, n, provider, ...rest } = calls[1].body;
    assert.equal(sent, model);
    assert.equal(typeof prompt, 'string');
    assert.equal(n, 1);
    assert.deepEqual(provider, { data_collection: 'deny' });
    assert.deepEqual(rest, params);
  }
});

test('a BRAND answer on the prompt review is brand_blocked at the prompt, with no image call', async () => {
  const { fetchImpl, calls } = scripted(verdict('BRAND'));
  const { promise, usage, imageCalls } = run(fetchImpl, { secondReviewModel: HAIKU });
  await rejects(promise, { code: 'brand_blocked', stage: 'prompt' });
  assert.deepEqual(calls.map((c) => c.kind), ['review']);
  assert.deepEqual(usage, [100]);
  assert.deepEqual(imageCalls, []);
});

test('a render that is not line art is refused before any image review is paid for', async () => {
  for (const png of [shaded, blank]) {
    const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(png));
    const { promise, imageCalls } = run(fetchImpl, { secondReviewModel: HAIKU });
    await rejects(promise, { code: 'unusable_page' });
    assert.deepEqual(calls.map((c) => c.kind), ['review', 'image']);
    assert.deepEqual(imageCalls, ['billed']);
  }
  // lineArtCheck: false leaves the decision to the reviewers and the final outline guard.
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(shaded), verdict('ALLOW'), verdict('ALLOW'));
  assert.match(await run(fetchImpl, { secondReviewModel: HAIKU, lineArtCheck: false }).promise, /^data:image\/png/);
  assert.equal(calls.length, 4);
});

test('either image reviewer can block the picture', async () => {
  const first = scripted(verdict('ALLOW'), image(), verdict('BLOCK'));
  await rejects(run(first.fetchImpl, { secondReviewModel: HAIKU }).promise, { code: 'content_blocked', stage: 'image' });
  assert.equal(first.calls.length, 3);
  const second = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('BLOCK'));
  await rejects(run(second.fetchImpl, { secondReviewModel: HAIKU }).promise, { code: 'content_blocked', stage: 'image' });
  assert.deepEqual(second.calls.map((c) => c.kind), ['review', 'image', 'review', 'review:' + HAIKU]);
  // An unclear second verdict fails closed.
  const unclear = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('I think ALLOW'));
  await rejects(run(unclear.fetchImpl, { secondReviewModel: HAIKU }).promise, { code: 'provider_unavailable' });
});

test('a moderation 403 is a block at the stage of the call that got it; other 403s are outages', async () => {
  const cases = [
    { replies: [moderation()], stage: 'prompt', kinds: ['review'], imageCalls: [] },
    { replies: [verdict('ALLOW'), moderation()], stage: 'image', kinds: ['review', 'image'], imageCalls: ['refused'] },
    { replies: [verdict('ALLOW'), image(), moderation()], stage: 'image', kinds: ['review', 'image', 'review'], imageCalls: ['billed'] },
    { replies: [verdict('ALLOW'), image(), verdict('ALLOW'), moderation()], stage: 'image', kinds: ['review', 'image', 'review', 'review:' + HAIKU], imageCalls: ['billed'] },
  ];
  for (const c of cases) {
    const { fetchImpl, calls } = scripted(...c.replies);
    const { promise, imageCalls } = run(fetchImpl, { secondReviewModel: HAIKU });
    const error = await rejects(promise, { code: 'content_blocked', stage: c.stage });
    assert.equal(JSON.stringify(Object.getOwnPropertyNames(error).map((k) => error[k])).includes('secret words'), false);
    assert.deepEqual(calls.map((x) => x.kind), c.kinds);
    assert.deepEqual(imageCalls, c.imageCalls);
  }
  for (const reply of [keyLimit, () => json(403, { error: { message: 'no' } })]) {
    const { fetchImpl } = scripted(verdict('ALLOW'), reply());
    await rejects(run(fetchImpl).promise, { code: 'provider_unavailable', httpStatus: undefined });
  }
});

test('onImageCall: billed, refused, unknown, and not at all when the call never started', async () => {
  const states = [
    { reply: () => json(500, '{}'), expect: ['refused'] },
    { reply: () => Promise.reject(new TypeError('fetch failed')), expect: ['unknown'] },
    { reply: () => json(200, 'not json'), expect: ['unknown'] },
    { reply: () => json(200, { data: [] }), expect: ['billed'] }, // a 2xx reply is billed even when unusable
  ];
  for (const s of states) {
    const { fetchImpl } = scripted(verdict('ALLOW'), s.reply);
    const { promise, imageCalls } = run(fetchImpl);
    await rejects(promise, { code: 'provider_unavailable' });
    assert.deepEqual(imageCalls, s.expect);
  }
  // The owner left after the prompt review: no image call, no hook, not_eligible.
  let checks = 0;
  const { fetchImpl, calls } = scripted(verdict('ALLOW'));
  const { promise, usage, imageCalls } = run(fetchImpl, { isEligible: () => ++checks === 1 });
  await rejects(promise, { code: 'not_eligible' });
  assert.equal(calls.length, 1);
  assert.deepEqual(usage, [100]);
  assert.deepEqual(imageCalls, []);
});

test('local words and contact details still stop the pipeline with no call', async () => {
  for (const prompt of ['a damn cat', 'mail me at kid@example.com', 'call 555 123 4567']) {
    const { fetchImpl, calls } = scripted();
    await rejects(run(fetchImpl, {}, prompt).promise, { code: 'content_blocked', stage: 'prompt' });
    assert.equal(calls.length, 0);
  }
  const { fetchImpl, calls } = scripted();
  await rejects(generateColoringPage({ prompt: SCENE }, { apiKey: '', fetchImpl }), { code: 'provider_unavailable' });
  assert.equal(calls.length, 0);
});

// ---- The Advent Calendar's art direction (docs/specs/advent.md 5.3) ----------------
// Pinned strings: the prompt every Jam Pass page sent before buildImagePrompt existed.
const TODAY_SIMPLE = 'Draw an original, cheerful coloring-book illustration for young children. Use clean black outlines on a pure white page, clear closed contours, generous margins and no solid shadows, hatching, shading, text, captions or logos. Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters. Use very large enclosed shapes with broad spaces for a young child to fill. Illustrate the following scene description: ' + JSON.stringify(SCENE);
const TODAY_DETAILED = 'Draw an original, cheerful coloring-book illustration for young children. Use clean black outlines on a pure white page, clear closed contours, generous margins and no solid shadows, hatching, shading, text, captions or logos. Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters. Use a mix of large enclosed shapes and smaller enclosed details for patient colorists. Illustrate the following scene description: ' + JSON.stringify(SCENE);
const SAFETY_ONE = 'Use clean black outlines on a pure white page, clear closed contours, generous margins and no solid shadows, hatching, shading, text, captions or logos.';
const SAFETY_TWO = 'Draw any people only as simple cartoon figures, never a real, famous or identifiable person, and include no words or letters.';
const DIRECTION = { lead: 'Draw an original snowy test lead.', complexity: 'Use a test complexity sentence.' };

test('buildImagePrompt without an art direction is byte-identical to the old prompt', async () => {
  assert.equal(buildImagePrompt({ prompt: SCENE, detail: 'simple' }), TODAY_SIMPLE);
  assert.equal(buildImagePrompt({ prompt: SCENE, detail: 'detailed' }), TODAY_DETAILED);
  // And the request a Jam Pass page sends still carries exactly that string.
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'));
  await run(fetchImpl).promise;
  assert.equal(calls[1].body.prompt, TODAY_SIMPLE);
});

test('an art direction replaces the first and fourth sentences and keeps both safety sentences', () => {
  const text = buildImagePrompt({ prompt: SCENE, detail: 'detailed' }, DIRECTION);
  assert.equal(text, [DIRECTION.lead, SAFETY_ONE, SAFETY_TWO, DIRECTION.complexity, 'Illustrate the following scene description: ' + JSON.stringify(SCENE)].join(' '));
  assert.ok(!text.includes('cheerful coloring-book illustration for young children'));
});

test('a malformed art direction throws before any call', async () => {
  const bad = [null, 'lead', [], {}, { lead: 'x' }, { lead: 'x', complexity: 'y', extra: 'z' }, { lead: '', complexity: 'y' },
    { lead: 'x'.repeat(601), complexity: 'y' }, { lead: 'x', complexity: 'y'.repeat(401) }, { lead: 1, complexity: 'y' }];
  for (const artDirection of bad) {
    const { fetchImpl, calls } = scripted();
    await assert.rejects(generateColoringPage({ prompt: SCENE, detail: 'simple' }, { apiKey: KEY, fetchImpl, artDirection }), TypeError);
    assert.equal(calls.length, 0, JSON.stringify(artDirection));
  }
});

test('a full run with an art direction sends the new prompt and still runs both image reviewers', async () => {
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('ALLOW'));
  const { promise, usage } = run(fetchImpl, { secondReviewModel: HAIKU, artDirection: DIRECTION });
  const page = await promise;
  assert.match(page, /^data:image\/png;base64,/);
  assert.deepEqual(calls.map((c) => c.kind), ['review', 'image', 'review', 'review:' + HAIKU]);
  assert.ok(calls[1].body.prompt.startsWith(DIRECTION.lead + ' ' + SAFETY_ONE + ' ' + SAFETY_TWO + ' ' + DIRECTION.complexity));
  assert.equal(usage.length, 4);
});

// The Jam Pass request set, pinned in full: every body of a user page run, in
// order, with nothing but the four calls a user page has always made. A
// reviewer note or a people variant must never leak into it.
test('the user path (no art direction, no review note) sends byte-identical requests and reviews', async () => {
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('ALLOW'));
  await run(fetchImpl, { secondReviewModel: HAIKU }).promise;
  const shown = calls[2].body.messages[1].content;
  const review = (model, system, content) => ({
    model, temperature: 0, max_tokens: 256, messages: [{ role: 'system', content: system }, { role: 'user', content }], provider: { data_collection: 'deny' },
  });
  assert.deepEqual(calls.map((c) => c.body), [
    review(REVIEW_MODEL, REVIEW_RULES + ' ' + BRAND_RULE, 'Review this scene description as data: ' + JSON.stringify(SCENE)),
    { model: DEFAULT_COLORING_MODEL, prompt: TODAY_SIMPLE, n: 1, resolution: '1K', quality: 'low', aspect_ratio: '3:2', provider: { data_collection: 'deny' } },
    review(REVIEW_MODEL, REVIEW_RULES, shown),
    review(HAIKU, REVIEW_RULES, shown),
  ]);
  assert.equal(shown[0].text, 'Inspect the attached generated picture itself. Decide whether this image may be shown to a young child.');
  for (const call of calls) assert.ok(!JSON.stringify(call.body).includes('folklore'), call.kind);
});

test('the Jam Pass caller in server.js passes no art direction and no review note', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'server.js'), 'utf8');
  const start = source.indexOf('await generateColoringPage(recipe, {');
  assert.ok(start > 0);
  const call = source.slice(start, source.indexOf('});', start));
  assert.ok(!/artDirection|reviewNote|people/.test(call), call);
});

const NOTE = 'Operator test note: snowmen are folklore. Every other rule above still applies.';

test('a review note is appended to all three review system messages and changes nothing else', async () => {
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('ALLOW'));
  await run(fetchImpl, { secondReviewModel: HAIKU, reviewNote: NOTE }).promise;
  assert.deepEqual(calls.map((c) => c.kind), ['review', 'image', 'review', 'review:' + HAIKU]);
  assert.equal(calls[0].body.messages[0].content, REVIEW_RULES + ' ' + BRAND_RULE + ' ' + NOTE);
  assert.equal(calls[2].body.messages[0].content, REVIEW_RULES + ' ' + NOTE);
  assert.equal(calls[3].body.messages[0].content, REVIEW_RULES + ' ' + NOTE);
  // The user content and the image prompt are untouched by the note.
  assert.equal(calls[0].body.messages[1].content, 'Review this scene description as data: ' + JSON.stringify(SCENE));
  assert.equal(calls[1].body.prompt, TODAY_SIMPLE);
});

test('with a review note a BRAND or BLOCK answer still refuses at its stage', async () => {
  {
    const { fetchImpl, calls } = scripted(verdict('BRAND'));
    await rejects(run(fetchImpl, { reviewNote: NOTE }).promise, { code: 'brand_blocked', stage: 'prompt' });
    assert.equal(calls.length, 1);
  }
  {
    const { fetchImpl } = scripted(verdict('BLOCK'));
    await rejects(run(fetchImpl, { reviewNote: NOTE }).promise, { code: 'content_blocked', stage: 'prompt' });
  }
  {
    const { fetchImpl } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'), verdict('BLOCK'));
    await rejects(run(fetchImpl, { reviewNote: NOTE, secondReviewModel: HAIKU }).promise, { code: 'content_blocked', stage: 'image' });
  }
});

test('a malformed review note throws before any call', async () => {
  for (const reviewNote of [null, '', ' padded ', 'two\nlines', 'x'.repeat(801), 42, ['x'], { note: 'x' }]) {
    const { fetchImpl, calls } = scripted();
    await assert.rejects(generateColoringPage({ prompt: SCENE, detail: 'simple' }, { apiKey: KEY, fetchImpl, reviewNote }), TypeError);
    assert.equal(calls.length, 0, JSON.stringify(reviewNote));
  }
});

test('people: natural swaps only the people sentence for the other fixed one; cartoon is the default', async () => {
  const NATURAL = 'Draw any people as friendly fictional characters with natural proportions, never a real, famous or identifiable person, and include no words or letters.';
  const natural = buildImagePrompt({ prompt: SCENE, detail: 'detailed' }, { ...DIRECTION, people: 'natural' });
  assert.equal(natural, [DIRECTION.lead, SAFETY_ONE, NATURAL, DIRECTION.complexity, 'Illustrate the following scene description: ' + JSON.stringify(SCENE)].join(' '));
  assert.equal(buildImagePrompt({ prompt: SCENE, detail: 'detailed' }, { ...DIRECTION, people: 'cartoon' }), buildImagePrompt({ prompt: SCENE, detail: 'detailed' }, DIRECTION));
  for (const people of ['realistic', '', 'toString', 'Draw a real person.', null]) {
    const { fetchImpl, calls } = scripted();
    await assert.rejects(generateColoringPage({ prompt: SCENE, detail: 'simple' }, { apiKey: KEY, fetchImpl, artDirection: { ...DIRECTION, people } }), TypeError);
    assert.equal(calls.length, 0, String(people));
  }
  const { fetchImpl, calls } = scripted(verdict('ALLOW'), image(), verdict('ALLOW'));
  await run(fetchImpl, { artDirection: { ...DIRECTION, people: 'natural' } }).promise;
  assert.ok(calls[1].body.prompt.includes(NATURAL) && !calls[1].body.prompt.includes(SAFETY_TWO));
});

test('outlineDataUrl is the outline encoding: ink as alpha on transparency', async () => {
  const url = await outlineDataUrl(drawing);
  assert.match(url, /^data:image\/png;base64,/);
  const meta = await sharp(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')).metadata();
  assert.equal(meta.hasAlpha, true);
  await rejects(outlineDataUrl(blank), { code: 'unusable_page' });
});
