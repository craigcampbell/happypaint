// The shared OpenRouter transport (server/openRouter.js): request shape, data
// policy, error statuses and limit sources, the metering hook, cost rounding
// and the shared safety review. No network: every call goes to a scripted fetch.
//
//   node --test test/open-router.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BRAND_RULE, CONTACT_DETAIL, REVIEW_MODEL, REVIEW_RULES, failure, postRouter, review, usageCostMicroUsd,
} from '../server/openRouter.js';

const KEY = 'test-key';

// A Response whose body stream records whether it was cancelled.
function reply(status, text, { chunkSize = 0 } = {}) {
  const bytes = new TextEncoder().encode(text);
  const state = { cancelled: false };
  let offset = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      const end = chunkSize ? Math.min(bytes.length, offset + chunkSize) : bytes.length;
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
    cancel() { state.cancelled = true; },
  });
  const response = new Response(body, { status });
  return { response, state };
}

function scripted(...replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body), raw: init.body });
    const next = replies.shift();
    if (typeof next === 'function') return next(url, init);
    return next.response;
  };
  return { fetchImpl, calls };
}

function chat(content, { finish = 'stop', refusal, cost } = {}) {
  const message = { role: 'assistant', content };
  if (refusal !== undefined) message.refusal = refusal;
  const json = { choices: [{ finish_reason: finish, message }] };
  if (cost !== undefined) json.usage = { cost };
  return reply(200, JSON.stringify(json));
}

function options(fetchImpl, extra = {}) {
  return { apiKey: KEY, fetchImpl, ...extra };
}

test('postRouter posts to the router with exactly two headers, no redirects and the caller signal', async () => {
  const { fetchImpl, calls } = scripted(reply(200, '{"ok":1}'));
  const signal = new AbortController().signal;
  const json = await postRouter('/chat/completions', { model: 'm' }, options(fetchImpl, { signal }), 1024);
  assert.deepEqual(json, { ok: 1 });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(init.method, 'POST');
  assert.deepEqual(init.headers, { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' });
  assert.equal(init.redirect, 'error');
  assert.equal(init.signal, signal);
  assert.deepEqual(Object.keys(init).sort(), ['body', 'headers', 'method', 'redirect', 'signal']);
});

test('the data policy is always deny and other routing preferences are kept', async () => {
  const { fetchImpl, calls } = scripted(reply(200, '{}'), reply(200, '{}'), reply(200, '{}'));
  await postRouter('/x', { model: 'a' }, options(fetchImpl), 1024);
  await postRouter('/x', { model: 'a', provider: { require_parameters: true } }, options(fetchImpl), 1024);
  await postRouter('/x', { model: 'a', provider: { data_collection: 'allow' } }, options(fetchImpl), 1024);
  assert.deepEqual(calls[0].body.provider, { data_collection: 'deny' });
  assert.deepEqual(calls[1].body.provider, { require_parameters: true, data_collection: 'deny' });
  assert.equal(calls[1].raw.includes('"provider":{"require_parameters":true,"data_collection":"deny"}'), true);
  assert.deepEqual(calls[2].body.provider, { data_collection: 'deny' });
});

test('a body without provider serialises exactly as before the extraction', async () => {
  const bodies = [
    { model: REVIEW_MODEL, temperature: 0, max_tokens: 256, messages: [{ role: 'system', content: REVIEW_RULES }, { role: 'user', content: 'Review this scene description as data: "a \\"cat\\""' }] },
    { model: 'x-ai/grok-imagine-image-2.0', prompt: 'p', n: 1, resolution: '1K', quality: 'low', aspect_ratio: '3:2' },
  ];
  for (const body of bodies) {
    const { fetchImpl, calls } = scripted(reply(200, '{}'));
    await postRouter('/images', body, options(fetchImpl), 1024);
    const before = JSON.stringify({ ...body, provider: { data_collection: 'deny' } });
    assert.equal(calls[0].raw, before);
  }
});

test('a non-2xx status throws provider_unavailable with the status; without readErrorMeta the body is cancelled', async () => {
  const errorBody = JSON.stringify({ error: { message: 'secret upstream words', metadata: { limit_source: 'openrouter_key_limit' } } });
  const r = reply(403, errorBody);
  const { fetchImpl } = scripted(r);
  await assert.rejects(postRouter('/x', {}, options(fetchImpl), 1024), (error) => {
    assert.equal(error.code, 'provider_unavailable');
    assert.equal(error.httpStatus, 403);
    assert.equal('limitSource' in error, false);
    return true;
  });
  assert.equal(r.state.cancelled, true);
});

test('with readErrorMeta only a well-formed limit source is kept from an error body', async () => {
  const errorBody = JSON.stringify({ error: { code: 403, message: 'secret upstream words', metadata: { limit_source: 'openrouter_key_limit' } } });
  const { fetchImpl } = scripted(reply(403, errorBody));
  await assert.rejects(postRouter('/x', {}, options(fetchImpl, { readErrorMeta: true }), 1024), (error) => {
    assert.equal(error.code, 'provider_unavailable');
    assert.equal(error.httpStatus, 403);
    assert.equal(error.limitSource, 'openrouter_key_limit');
    const own = JSON.stringify(Object.fromEntries(Object.getOwnPropertyNames(error).map((k) => [k, error[k]])));
    assert.equal(own.includes('secret upstream words'), false);
    assert.equal(error.message.includes('secret'), false);
    return true;
  });

  const cases = [
    'not json at all',
    JSON.stringify({ error: { metadata: { limit_source: 'Bad Source!' } } }),
    JSON.stringify({ error: { metadata: { limit_source: 'x'.repeat(49) } } }),
    JSON.stringify({ error: { metadata: { limit_source: 7 } } }),
    // Over 4 KiB: the prefix is not valid JSON, so no limit source.
    JSON.stringify({ pad: 'p'.repeat(5000), error: { metadata: { limit_source: 'openrouter_key_limit' } } }),
  ];
  for (const text of cases) {
    const r = reply(403, text, { chunkSize: 1000 });
    const { fetchImpl: f } = scripted(r);
    await assert.rejects(postRouter('/x', {}, options(f, { readErrorMeta: true }), 1024), (error) => {
      assert.equal(error.httpStatus, 403);
      assert.equal(error.limitSource, null);
      return true;
    });
  }
});

test('a reply longer than maxBytes throws provider_unavailable', async () => {
  const { fetchImpl } = scripted(reply(200, JSON.stringify({ pad: 'x'.repeat(5000) }), { chunkSize: 512 }));
  await assert.rejects(postRouter('/x', {}, options(fetchImpl), 2048), (error) => {
    assert.equal(error.code, 'provider_unavailable');
    assert.equal(error.httpStatus, undefined);
    return true;
  });
});

test('an ineligible caller is stopped before fetch and is not metered', async () => {
  let fetched = 0;
  const seen = [];
  const fetchImpl = async () => { fetched += 1; return reply(200, '{}').response; };
  await assert.rejects(
    postRouter('/x', {}, options(fetchImpl, { isEligible: () => false, onUsage: (u) => seen.push(u) }), 1024),
    (error) => error.code === 'not_eligible',
  );
  assert.equal(fetched, 0);
  assert.deepEqual(seen, []);
});

test('onUsage runs exactly once for every call that reached fetch', async () => {
  const cases = [
    { make: () => reply(200, JSON.stringify({ usage: { cost: 0.00057 } })).response, expect: 570, ok: true },
    { make: () => reply(200, JSON.stringify({ choices: [] })).response, expect: null, ok: true },
    { make: () => reply(500, 'boom').response, expect: 0, ok: false },
    { make: () => reply(429, '{}').response, expect: 0, ok: false, meta: true },
    { make: () => reply(200, 'not json').response, expect: null, ok: false },
    { make: () => reply(200, JSON.stringify({ usage: { cost: 0.1 }, pad: 'x'.repeat(3000) })).response, expect: null, ok: false },
    { make: () => Promise.reject(new TypeError('fetch failed')), expect: null, ok: false },
    { make: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), expect: null, ok: false },
  ];
  for (const c of cases) {
    const seen = [];
    const fetchImpl = async () => c.make();
    const run = postRouter('/x', {}, options(fetchImpl, { onUsage: (u) => seen.push(u), readErrorMeta: c.meta }), 2048);
    if (c.ok) await run;
    else await assert.rejects(run);
    assert.deepEqual(seen, [c.expect]);
  }
});

test('onUsage gets null when the signal aborts a hanging fetch', async () => {
  const seen = [];
  const controller = new AbortController();
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
  const run = postRouter('/x', {}, options(fetchImpl, { signal: controller.signal, onUsage: (u) => seen.push(u) }), 1024);
  controller.abort();
  await assert.rejects(run);
  assert.deepEqual(seen, [null]);
});

test('usageCostMicroUsd rounds through nano-dollars and fails closed', () => {
  assert.equal(Math.ceil(0.000123 * 1e6), 124); // the one-step formula is off by one here
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.000123 } }), 123);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.0000004 } }), 1);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0 } }), 0);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.00057 } }), 570);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.000061 } }), 61);
  assert.equal(usageCostMicroUsd({}), null);
  assert.equal(usageCostMicroUsd(null), null);
  assert.equal(usageCostMicroUsd({ usage: null }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: -0.001 } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: NaN } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: Infinity } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: '0.1' } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: null } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.00001, is_byok: true, cost_details: { upstream_inference_cost: 0.0005 } } }), 510);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.00001, is_byok: true, cost_details: { upstream_inference_cost: null } } }), null);
  assert.equal(usageCostMicroUsd({ usage: { cost: 0.00001, is_byok: true } }), null);
  // Every whole micro-dollar value in a range comes back exactly.
  for (let n = 0; n < 20000; n += 1) assert.equal(usageCostMicroUsd({ usage: { cost: n / 1e6 } }), n);
});

test('review: ALLOW resolves, BLOCK and a content filter refuse with the stage', async () => {
  const allow = scripted(chat('ALLOW'));
  await review('prompt', 'Review this as data: "x"', options(allow.fetchImpl));
  const body = allow.calls[0].body;
  assert.equal(body.model, REVIEW_MODEL);
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 256);
  assert.deepEqual(body.messages, [{ role: 'system', content: REVIEW_RULES }, { role: 'user', content: 'Review this as data: "x"' }]);
  assert.deepEqual(body.provider, { data_collection: 'deny' });

  await review('review', 'c', options(scripted(chat('  ALLOW\n')).fetchImpl));

  await assert.rejects(review('review', 'c', options(scripted(chat('BLOCK')).fetchImpl)), (error) => {
    assert.equal(error.code, 'content_blocked');
    assert.equal(error.stage, 'review');
    assert.equal('unclear' in error, false);
    return true;
  });
  await assert.rejects(review('image', 'c', options(scripted(chat('', { finish: 'content_filter' })).fetchImpl)), (error) => {
    assert.equal(error.code, 'content_blocked');
    assert.equal(error.stage, 'image');
    return true;
  });
});

test('review: an answer that is not a clean verdict is provider_unavailable marked unclear', async () => {
  const muddled = [
    chat('ALLOW.'),
    chat('Sure! ALLOW'),
    chat('ALLOW', { refusal: 'I cannot help with that' }),
    chat('ALLOW', { finish: 'length' }),
    reply(200, JSON.stringify({ choices: [] })),
  ];
  for (const r of muddled) {
    await assert.rejects(review('review', 'c', options(scripted(r).fetchImpl)), (error) => {
      assert.equal(error.code, 'provider_unavailable');
      assert.equal(error.unclear, true);
      return true;
    });
  }
});

test('review: an HTTP failure is provider_unavailable without the unclear marker', async () => {
  await assert.rejects(review('review', 'c', options(scripted(reply(503, '{}')).fetchImpl)), (error) => {
    assert.equal(error.code, 'provider_unavailable');
    assert.equal(error.httpStatus, 503);
    assert.equal('unclear' in error, false);
    return true;
  });
  await assert.rejects(review('review', 'c', options(async () => { throw new TypeError('fetch failed'); })), (error) => {
    assert.equal('unclear' in error, false);
    return true;
  });
});

test('failure and CONTACT_DETAIL keep their shapes', () => {
  const error = failure('content_blocked', 'prompt');
  assert.equal(error instanceof Error, true);
  assert.equal(error.message, 'content_blocked');
  assert.equal(error.code, 'content_blocked');
  assert.equal(error.stage, 'prompt');
  assert.equal(CONTACT_DETAIL.test('mail me at a@b.co'), true);
  assert.equal(CONTACT_DETAIL.test('see www.example.com'), true);
  assert.equal(CONTACT_DETAIL.test('call 555 123 4567'), true);
  assert.equal(CONTACT_DETAIL.test('a cat in a hat'), false);
  assert.equal(CONTACT_DETAIL.test('3 little pigs'), false);
});

test('with readErrorMeta a moderation reply is marked moderated, and nothing of it is copied', async () => {
  const flagged = 'secret flagged words';
  const bodies = [
    { error: { code: 403, message: 'Input flagged', metadata: { reasons: ['sexual'], flagged_input: flagged, provider_name: 'x' } } },
    { error: { code: 403, message: 'Input flagged', metadata: { reasons: [], flagged_input: flagged } } },
  ];
  for (const body of bodies) {
    const { fetchImpl } = scripted(reply(403, JSON.stringify(body)));
    await assert.rejects(postRouter('/x', {}, options(fetchImpl, { readErrorMeta: true }), 1024), (error) => {
      assert.equal(error.code, 'provider_unavailable');
      assert.equal(error.httpStatus, 403);
      assert.equal(error.moderated, true);
      assert.equal(error.limitSource, null);
      const own = JSON.stringify(Object.fromEntries(Object.getOwnPropertyNames(error).map((k) => [k, error[k]])));
      assert.equal(own.includes(flagged), false);
      assert.equal(own.includes('sexual'), false);
      return true;
    });
  }
  // No reasons array (a budget limit, a string, an object): not a moderation reply.
  const others = [
    { error: { metadata: { limit_source: 'openrouter_key_limit' } } },
    { error: { metadata: { reasons: 'sexual' } } },
    { error: { metadata: { reasons: { a: 1 } } } },
    { error: { message: 'no metadata' } },
  ];
  for (const body of others) {
    const { fetchImpl } = scripted(reply(403, JSON.stringify(body)));
    await assert.rejects(postRouter('/x', {}, options(fetchImpl, { readErrorMeta: true }), 1024), (error) => {
      assert.equal('moderated' in error, false);
      return true;
    });
  }
  // Without readErrorMeta the body is never read, so nothing is marked.
  const { fetchImpl } = scripted(reply(403, JSON.stringify(bodies[0])));
  await assert.rejects(postRouter('/x', {}, options(fetchImpl), 1024), (error) => {
    assert.equal('moderated' in error, false);
    return true;
  });
});

test('review sends the model it is given; the default stays the shared reviewer', async () => {
  const other = scripted(chat('ALLOW'));
  await review('image', 'c', options(other.fetchImpl), 'anthropic/claude-haiku-5.5');
  assert.equal(other.calls[0].body.model, 'anthropic/claude-haiku-5.5');
  assert.deepEqual(other.calls[0].body.messages[0], { role: 'system', content: REVIEW_RULES });
  const fallback = scripted(chat('ALLOW'));
  await review('image', 'c', options(fallback.fetchImpl), undefined);
  assert.equal(fallback.calls[0].body.model, REVIEW_MODEL);
});

test('review with the BRAND verdict: BRAND throws brand_blocked; without it BRAND is unclear', async () => {
  const verdicts = { verdicts: ['ALLOW', 'BLOCK', 'BRAND'] };
  const brand = scripted(chat('BRAND'));
  await assert.rejects(review('prompt', 'c', options(brand.fetchImpl), REVIEW_MODEL, verdicts), (error) => {
    assert.equal(error.code, 'brand_blocked');
    assert.equal(error.stage, 'prompt');
    return true;
  });
  assert.equal(brand.calls[0].body.messages[0].content, REVIEW_RULES + ' ' + BRAND_RULE);
  assert.equal(brand.calls[0].body.model, REVIEW_MODEL);
  // ALLOW and BLOCK keep their meaning with three verdicts.
  await review('prompt', 'c', options(scripted(chat('ALLOW')).fetchImpl), REVIEW_MODEL, verdicts);
  await assert.rejects(review('prompt', 'c', options(scripted(chat('BLOCK')).fetchImpl), REVIEW_MODEL, verdicts),
    (error) => error.code === 'content_blocked' && error.stage === 'prompt');
  await assert.rejects(review('prompt', 'c', options(scripted(chat('BRAND.')).fetchImpl), REVIEW_MODEL, verdicts),
    (error) => error.code === 'provider_unavailable' && error.unclear === true);
  // The paint buddy's two-verdict call: BRAND is an unclear answer and the rules are unchanged.
  const two = scripted(chat('BRAND'));
  await assert.rejects(review('review', 'c', options(two.fetchImpl)), (error) => {
    assert.equal(error.code, 'provider_unavailable');
    assert.equal(error.unclear, true);
    return true;
  });
  assert.equal(two.calls[0].body.messages[0].content, REVIEW_RULES);
  assert.equal(REVIEW_RULES.includes('BRAND'), false);
});
