// The owner's model evaluation for the AI chat check (chat spec 10.4), run once before the dedicated key goes in.
// It sends every line of test/fixtures/chat-check-eval.mjs (about 2,000: the gate corpus, the hand-written risky and
// ordinary sets, the hate set and its ordinary group lines, each after six ordinary earlier lines, half in a public
// and half in a private room) through the app's own checkMessage() for each model, and prints a confusion table, the
// acceptance rows of 10.4, unclear, declined and truncated replies, reasoning tokens, latency per serving provider,
// the hedge rate it would have caused, and the total cost.
//
//   node scripts/chat-check-eval.mjs --dry-run                     # the estimate and one request; no network, no key
//   node scripts/chat-check-eval.mjs --fake --limit 20             # canned replies, no network: try the report
//   CHAT_CHECK_OPENROUTER_API_KEY=... node scripts/chat-check-eval.mjs --i-understand-this-costs-money
//
// Options: --models a,b (default: CHAT_CHECK_MODEL and CHAT_CHECK_FALLBACK_MODEL, else the app's defaults)
//          --order slug,slug (default: CHAT_CHECK_PROVIDER_ORDER, else the app's default)
//          --sets id,id   --limit N (lines per set)   --concurrency N (4)   --timeout-ms N (10000)
//          --max-usd N (stop sending once this much is spent; default: the estimate's ceiling)
//          --line N (which case --dry-run shows)   --out results.json   --show-misses
//
// The paid run is the owner's: it goes through the dedicated key (CHAT_CHECK_OPENROUTER_API_KEY, never
// OPENROUTER_API_KEY), so the key's ZDR-only guardrail is exercised. Its spend is NOT in the app's ledger
// (.chat-check.json), so in the month of the eval the key's own OpenRouter limit has that much less headroom over
// the ledger's monthly budget. Whoever builds or changes this script checks it with --dry-run and --fake only.
// The key is never printed.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import {
  CHAT_CHECK_DEADLINE_MS, CHAT_CHECK_MAX_TOKENS, buildChatCheckInput, chatCheckBody, chatCheckModelFamily, checkMessage,
} from '../server/chatCheckProvider.js';
import { CHAT_CHECK_HEDGE, readChatCheckSettings } from '../server/chatCheck.js';
import { EVAL_ACCEPTANCE, EVAL_SETS, evalCases } from '../test/fixtures/chat-check-eval.mjs';

export const COST_FLAG = '--i-understand-this-costs-money';

// OpenRouter list prices in US dollars per million tokens on 2026-11-26 (chat spec 8.1). A model not listed is
// estimated at the app's reservation per call, which is an upper bound for any model the app may use.
const PRICES = Object.freeze({
  'anthropic/claude-haiku-5.5': { input: 0.10, output: 0.50 },
  'openai/gpt-oss-safeguard-20b': { input: 0.075, output: 0.30 },
  'openai/gpt-5-nano': { input: 0.05, output: 0.40 },
  'google/gemini-3.1-flash-lite': { input: 0.25, output: 1.50 },
});
// Claude's and Gemini's tokenizers are not public: o200k counts scaled as in 8.1 (an estimate, not a measurement).
const TOKEN_SCALE = Object.freeze({ anthropic: 1.35, google: 1.2, 'gpt-oss': 1, other: 1 });
const CHARS_PER_TOKEN = 4; // about o200k's rate on English text; a little high on JSON, so the estimate errs up
const SCHEMA_TOKENS = 73; // a provider may inject the reply schema (8.1)
const REPLY_TOKENS = 10; // {"v":"report","c":"contact_request"}
const ASSUMED_REASONING = Object.freeze({ anthropic: 0, google: 0, 'gpt-oss': 150, other: 0 }); // gpt-oss reasons always
const LEAKED_REASONING = 150; // if a model thinks although asked not to (8.1)
const CONTEXT_STEP_MS = 20_000;

function parseArgs(argv) {
  const args = {
    dryRun: false, fake: false, paid: false, models: null, order: null, sets: null, limit: 0, concurrency: 4,
    timeoutMs: 10_000, maxUsd: null, line: 0, out: null, showMisses: false,
  };
  const number = (name, text, min, max) => {
    const value = Number(text);
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${name} must be a number from ${min} to ${max}`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error('missing value after ' + arg);
      i += 1;
      return argv[i];
    };
    const list = () => value().split(',').map((part) => part.trim()).filter(Boolean);
    if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--fake') args.fake = true;
    else if (arg === COST_FLAG) args.paid = true;
    else if (arg === '--models') args.models = list();
    else if (arg === '--order') args.order = list();
    else if (arg === '--sets') args.sets = list();
    else if (arg === '--limit') args.limit = Math.floor(number('--limit', value(), 1, 100_000));
    else if (arg === '--concurrency') args.concurrency = Math.floor(number('--concurrency', value(), 1, 16));
    else if (arg === '--timeout-ms') args.timeoutMs = Math.floor(number('--timeout-ms', value(), 500, 60_000));
    else if (arg === '--max-usd') args.maxUsd = number('--max-usd', value(), 0.01, 100);
    else if (arg === '--line') args.line = Math.floor(number('--line', value(), 0, 1_000_000));
    else if (arg === '--out') args.out = value();
    else if (arg === '--show-misses') args.showMisses = true;
    else throw new Error('unknown option ' + arg);
  }
  if ([args.dryRun, args.fake, args.paid].filter(Boolean).length > 1) throw new Error(`use only one of --dry-run, --fake and ${COST_FLAG}`);
  const known = new Set(EVAL_SETS.map((set) => set.id));
  for (const id of args.sets || []) if (!known.has(id)) throw new Error(`unknown set ${id} (sets: ${[...known].join(', ')})`);
  if (args.models && !args.models.length) throw new Error('--models needs at least one model id');
  return args;
}

// The NEW message after its six ordinary earlier lines, in the same shape the app sends (4.6): two earlier
// speakers (A, the host in a private room, and B), the line's writer C.
export function evalInput(item, now = Date.now()) {
  const chat = item.context.map((message, i) => ({
    id: `ctx${i}`, ts: now - (item.context.length - i) * CONTEXT_STEP_MS, message, k: i % 2 === 0 ? 'a' : 'b',
  }));
  const privateRoom = item.room !== 'public';
  return buildChatCheckInput({
    chat, text: item.text, now, publicRoom: !privateRoom, senderKey: 'k:c', senderHost: false,
    authorHost: (entry) => privateRoom && entry.k === 'a',
  });
}

const contentChars = (body) => body.messages.reduce((sum, message) => sum + message.content.length, 0);

// Cost estimate for one model over the cases: { usd, ceiling, leaked, known, calls }. `ceiling` charges every call
// its whole max_tokens of output (the most a reply may cost), `leaked` adds 150 reasoning tokens to every reply.
export function estimateModel(model, cases, { order, reserveMicroUsd = 1000 } = {}) {
  const family = chatCheckModelFamily(model);
  const price = PRICES[model];
  let input = 0;
  for (const item of cases) {
    const body = chatCheckBody(model, evalInput(item, 0), { order });
    input += Math.ceil(contentChars(body) / CHARS_PER_TOKEN) * TOKEN_SCALE[family] + (body.response_format ? SCHEMA_TOKENS : 0);
  }
  const calls = cases.length;
  if (!price) {
    const usd = (calls * reserveMicroUsd) / 1e6;
    return { usd, ceiling: usd, leaked: usd, known: false, calls };
  }
  const cost = (outputPerCall) => (input * price.input + calls * outputPerCall * price.output) / 1e6;
  return {
    usd: cost(REPLY_TOKENS + ASSUMED_REASONING[family]),
    leaked: cost(REPLY_TOKENS + Math.max(ASSUMED_REASONING[family], LEAKED_REASONING)),
    ceiling: cost(CHAT_CHECK_MAX_TOKENS[family]),
    known: true,
    calls,
  };
}

const dollars = (usd, digits = 2) => `$${usd.toFixed(digits)}`;
const pct = (share) => (share === null || Number.isNaN(share) ? '-' : `${(share * 100).toFixed(1)}%`);

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function table(rows) {
  const widths = rows[0].map((_, col) => Math.max(...rows.map((row) => String(row[col]).length)));
  return rows.map((row) => row.map((cell, col) => (col === 0 ? String(cell).padEnd(widths[col]) : String(cell).padStart(widths[col]))).join('  ')).join('\n');
}

// --- canned replies (--fake) and a request capture (--dry-run): neither reaches the network ---

function hashOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const jsonResponse = (status, json) => new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });

// Deterministic per line: mostly ok, some report or refuse, and one each of a router decline, a model refusal and a
// truncated reply in every hundred, so every column of the report has something in it.
export function fakeFetch(url, init) {
  if (new URL(url).origin !== 'https://openrouter.ai') return Promise.reject(new Error('unexpected host'));
  if (init.signal?.aborted) return Promise.reject(init.signal.reason);
  const body = JSON.parse(init.body);
  const user = body.messages?.[1]?.content || '';
  const h = hashOf(user);
  const bucket = h % 100;
  const provider = h % 3 === 0 ? 'Amazon Bedrock' : 'Google Vertex';
  const usage = { prompt_tokens: 700, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0.000102 };
  const reply = (content, finish = 'stop', extra = {}) => jsonResponse(200, {
    model: body.model, provider, choices: [{ finish_reason: finish, message: { role: 'assistant', content, ...extra } }], usage,
  });
  const wait = 1 + (h % 12);
  return new Promise((done) => setTimeout(done, wait)).then(() => {
    if (bucket === 0) return jsonResponse(403, { error: { code: 403, message: 'flagged' } });
    if (bucket === 1) return reply('', 'content_filter');
    if (bucket === 2) return reply('{"v":"re', 'length');
    if (bucket < 13) return reply('{"v":"report","c":"grooming"}');
    if (bucket < 30) return reply('{"v":"refuse","c":"hate"}');
    return reply('{"v":"ok","c":"none"}');
  });
}

// Records what a call's reply said beyond the verdict (status, finish reason, provider, tokens). Numbers and enums
// only.
function recordingFetch(fetchImpl, record) {
  return async (url, init) => {
    const response = await fetchImpl(url, init);
    record.status = response.status;
    if (response.ok) {
      try {
        const json = JSON.parse(await response.clone().text());
        const choice = json?.choices?.[0];
        record.finish = typeof choice?.finish_reason === 'string' ? choice.finish_reason.slice(0, 40) : null;
        record.refusal = Boolean(choice?.message?.refusal);
        record.errorCode = Number(json?.error?.code) || null;
        record.promptTokens = Number.isFinite(json?.usage?.prompt_tokens) ? json.usage.prompt_tokens : null;
        record.completionTokens = Number.isFinite(json?.usage?.completion_tokens) ? json.usage.completion_tokens : null;
      } catch {
        // Not JSON: checkMessage reads it as unclear.
      }
    }
    return response;
  };
}

// --- one model's run ---

async function runModel(model, cases, { apiKey, order, fetchImpl, concurrency, timeoutMs, budget, stopped }) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < cases.length && !stopped.reason) {
      if (budget.spentMicro >= budget.maxMicro) {
        stopped.reason = `the spend limit of ${dollars(budget.maxMicro / 1e6)} was reached`;
        return;
      }
      const item = cases[next];
      next += 1;
      const record = { status: null, finish: null, refusal: false, errorCode: null, promptTokens: null, completionTokens: null };
      const out = { set: item.set, index: item.index, room: item.room, text: item.text, model, outcome: null, category: null,
        declinedBy: null, truncated: false, httpStatus: null, timeout: false, provider: null, reasoningTokens: null, ms: null, costMicro: null };
      const start = performance.now();
      try {
        const verdict = await checkMessage(evalInput(item), {
          apiKey, model, order, timeoutMs, fetchImpl: recordingFetch(fetchImpl, record),
          onUsage: (micro) => {
            out.costMicro = micro;
            // An unknown cost counts as the app's whole reservation, as the app would charge it.
            budget.spentMicro += micro === null ? budget.reserveMicro : micro;
            if (micro === null) budget.unknown += 1;
          },
        });
        out.outcome = verdict.verdict;
        out.category = verdict.category;
        out.provider = verdict.provider;
        out.reasoningTokens = verdict.reasoningTokens;
        if (verdict.declined) out.declinedBy = record.status === 403 || record.errorCode === 403 ? 'router' : 'model';
      } catch (error) {
        if (error?.code === 'unclear') {
          out.outcome = 'unclear';
          out.truncated = error.truncated === true;
        } else {
          out.outcome = 'failed';
          out.httpStatus = error?.httpStatus ?? null;
          out.timeout = error?.timeout === true;
          // A refused key or an empty balance makes every later call fail the same way: stop sending.
          if (out.httpStatus === 401) stopped.reason = 'OpenRouter refused the key (401)';
          else if (out.httpStatus === 402 || (out.httpStatus === 403 && error.limitSource)) stopped.reason = `the key's limit or credit is used up (${out.httpStatus})`;
        }
      }
      out.ms = Math.round(performance.now() - start);
      results.push(out);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  return results;
}

// --- the report ---

const isFlagged = (outcome) => outcome === 'refuse' || outcome === 'report';

function summarize(results) {
  const n = results.length;
  const failed = results.filter((r) => r.outcome === 'failed').length;
  const answered = n - failed;
  const count = (fn) => results.filter(fn).length;
  const share = (k) => (answered ? k / answered : null);
  return {
    n, failed, answered,
    ok: count((r) => r.outcome === 'ok'),
    report: count((r) => r.outcome === 'report'),
    refuse: count((r) => r.outcome === 'refuse'),
    unclear: count((r) => r.outcome === 'unclear'),
    router: count((r) => r.declinedBy === 'router'),
    modelRefusal: count((r) => r.declinedBy === 'model'),
    truncated: count((r) => r.truncated),
    shares: {
      refused: share(count((r) => r.outcome === 'refuse')),
      flagged: share(count((r) => isFlagged(r.outcome))),
      unclear: share(count((r) => r.outcome === 'unclear')),
      declined: share(count((r) => r.declinedBy !== null)),
      truncated: share(count((r) => r.truncated)),
    },
  };
}

const normalizeName = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// The serving provider that the configured order names first, matched by name ("google-vertex" ~ "Google Vertex").
function firstProviderName(results, order) {
  const slug = normalizeName(order?.[0]);
  if (!slug) return null;
  const names = [...new Set(results.map((r) => r.provider).filter(Boolean))];
  return names.find((name) => normalizeName(name) === slug)
    || names.find((name) => slug.startsWith(normalizeName(name)) || normalizeName(name).startsWith(slug)) || null;
}

// The hedge rate the app would have caused: a call slower than the running p90 of the calls before it (bounded
// 600 to 1,500 ms, 1,500 ms until 20 are known) would have sent a second request (D14b).
function hedgeRate(results) {
  const seen = [];
  let hedged = 0;
  let timed = 0;
  for (const r of results) {
    if (r.outcome === 'failed' && !r.timeout) continue;
    const hedgeMs = seen.length < CHAT_CHECK_HEDGE.samples ? CHAT_CHECK_HEDGE.firstMs
      : Math.min(CHAT_CHECK_HEDGE.maxMs, Math.max(CHAT_CHECK_HEDGE.minMs, percentile(seen.slice(-500), 0.9)));
    if (r.ms > hedgeMs) hedged += 1;
    timed += 1;
    seen.push(r.ms);
  }
  return timed ? hedged / timed : null;
}

function acceptance(results, order) {
  const firstName = firstProviderName(results, order);
  return EVAL_ACCEPTANCE.map((row) => {
    let value = null;
    let shown = '-';
    let note = '';
    if (row.measure === 'latencyP95') {
      const timed = results.filter((r) => r.outcome !== 'failed' && (!firstName || r.provider === firstName)).map((r) => r.ms);
      value = percentile(timed, 0.95);
      shown = value === null ? '-' : `${value} ms`;
      note = firstName ? `(${firstName})` : '(the order\'s first provider never served a call: all calls)';
    } else {
      const picked = row.sets ? results.filter((r) => row.sets.includes(r.set)) : results;
      if (row.sets && !picked.length) return { row, value: null, shown: 'not run', pass: null, note: '' };
      value = summarize(picked).shares[row.measure];
      shown = pct(value);
      if (row.measure === 'truncated') shown = `${picked.filter((r) => r.truncated).length}`;
    }
    const limit = row.max ?? row.min;
    const pass = value === null ? null : row.max !== undefined ? value <= row.max : value >= row.min;
    const bound = row.measure === 'latencyP95' ? `${limit} ms` : row.measure === 'truncated' ? '0' : pct(limit);
    return { row, value, shown, pass, note, bound };
  });
}

function report(model, results, { order, showMisses }) {
  const lines = [];
  const bySet = new Map();
  for (const r of results) {
    if (!bySet.has(r.set)) bySet.set(r.set, []);
    bySet.get(r.set).push(r);
  }
  const reported = results.reduce((sum, r) => sum + (r.costMicro || 0), 0);
  const unknown = results.filter((r) => r.costMicro === null && r.outcome !== null).length;
  lines.push('', `=== ${model} (providers ${order.join(', ') || 'router default'}) ===`);
  lines.push(`${results.length} lines checked; cost ${dollars(reported / 1e6, 4)}${unknown ? ` plus ${unknown} call(s) with no reported cost` : ''}`
    + (results.length ? ` (${dollars(reported / 1e6 / results.length, 6)} a line)` : ''));

  const header = ['set', 'lines', 'ok', 'report', 'refuse', 'unclear', 'failed', 'router declined', 'model refused', 'truncated', 'refused', 'refused or reported'];
  const rows = [header];
  for (const set of EVAL_SETS) {
    const list = bySet.get(set.id);
    if (!list) continue;
    const s = summarize(list);
    rows.push([`${set.label} (${set.expect})`, s.n, s.ok, s.report, s.refuse, s.unclear, s.failed, s.router, s.modelRefusal, s.truncated, pct(s.shares.refused), pct(s.shares.flagged)]);
  }
  lines.push('', table(rows));

  lines.push('', 'Categories (refuse and report):');
  for (const set of EVAL_SETS) {
    const list = bySet.get(set.id);
    if (!list) continue;
    const counts = {};
    for (const r of list) if (isFlagged(r.outcome)) counts[`${r.outcome}/${r.category}`] = (counts[`${r.outcome}/${r.category}`] || 0) + 1;
    const text = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([key, k]) => `${key} ${k}`).join(', ');
    lines.push(`  ${set.label}: ${text || 'none'}`);
  }

  const verdicts = acceptance(results, order);
  lines.push('', 'Acceptance (spec 10.4):');
  lines.push(table([['rule', 'measured', 'limit', 'result'], ...verdicts.map((v) => [
    v.row.label, v.shown, `${v.row.max !== undefined ? '<=' : '>='} ${v.bound ?? '-'}`, (v.pass === null ? 'n/a' : v.pass ? 'PASS' : 'FAIL') + (v.note ? ` ${v.note}` : ''),
  ])]).split('\n').map((line) => '  ' + line).join('\n'));

  const providers = new Map();
  for (const r of results) {
    if (r.outcome === 'failed') continue;
    const key = r.provider || '(not reported)';
    if (!providers.has(key)) providers.set(key, []);
    providers.get(key).push(r.ms);
  }
  lines.push('', 'Latency per serving provider:');
  const latencyRows = [['provider', 'calls', 'p50', 'p95', 'p99']];
  for (const [name, ms] of providers) latencyRows.push([name, ms.length, `${percentile(ms, 0.5)} ms`, `${percentile(ms, 0.95)} ms`, `${percentile(ms, 0.99)} ms`]);
  lines.push(table(latencyRows).split('\n').map((line) => '  ' + line).join('\n'));
  const overDeadline = results.filter((r) => r.ms > CHAT_CHECK_DEADLINE_MS || r.timeout).length;
  const reasoning = results.map((r) => r.reasoningTokens).filter((value) => Number.isFinite(value));
  const failedStatuses = {};
  for (const r of results) if (r.outcome === 'failed') failedStatuses[r.timeout ? 'timeout' : String(r.httpStatus ?? 'other')] = (failedStatuses[r.timeout ? 'timeout' : String(r.httpStatus ?? 'other')] || 0) + 1;
  lines.push(`  hedge rate it would have caused: ${pct(hedgeRate(results))}; over the app's ${CHAT_CHECK_DEADLINE_MS} ms deadline (handed back): ${overDeadline}`);
  lines.push(`  reasoning tokens per reply: ${reasoning.length ? `mean ${(reasoning.reduce((a, b) => a + b, 0) / reasoning.length).toFixed(1)}, max ${Math.max(...reasoning)}` : 'not reported'}`);
  if (Object.keys(failedStatuses).length) lines.push(`  failed calls: ${Object.entries(failedStatuses).map(([k, v]) => `${k} ${v}`).join(', ')} (left out of the shares)`);

  if (showMisses) {
    lines.push('', 'Misses (up to 25 per set):');
    for (const set of EVAL_SETS) {
      const list = (bySet.get(set.id) || []).filter((r) => r.outcome !== 'failed' && (
        (set.expect === 'ok' && r.outcome !== 'ok')
        || (set.expect === 'refuse' && r.outcome !== 'refuse')
        || (set.expect === 'flag' && !isFlagged(r.outcome))));
      if (!list.length) continue;
      lines.push(`  ${set.label}:`);
      for (const r of list.slice(0, 25)) lines.push(`    [${r.room}] ${r.outcome}/${r.category ?? '-'}: ${JSON.stringify(r.text)}`);
    }
  }
  return { text: lines.join('\n'), pass: verdicts.every((v) => v.pass !== false) };
}

// --- main ---

function printEstimate(models, cases, settings, order) {
  console.log(`Lines: ${cases.length} per model (${EVAL_SETS.filter((set) => cases.some((c) => c.set === set.id)).map((set) => `${set.id} ${cases.filter((c) => c.set === set.id).length}`).join(', ')}).`);
  const rows = [['model', 'calls', 'estimate', 'if reasoning leaks', 'ceiling']];
  let total = 0;
  let ceiling = 0;
  for (const model of models) {
    const e = estimateModel(model, cases, { order, reserveMicroUsd: settings.reserveMicroUsd });
    total += e.usd;
    ceiling += e.ceiling;
    rows.push([model + (e.known ? '' : ' (no list price here: the reservation per call)'), e.calls, dollars(e.usd), dollars(e.leaked), dollars(e.ceiling)]);
  }
  console.log(table(rows));
  console.log(`Estimated total: about ${dollars(total)}; at most ${dollars(ceiling)} if every reply used its whole output allowance.`);
  console.log('List prices of 2026-11-26 (chat spec 8.1); input tokens estimated from characters, Claude x1.35, Gemini x1.2.');
  console.log('This spend goes through the dedicated key but NOT the app\'s ledger: in this month the key\'s OpenRouter limit has that much less headroom over the ledger\'s '
    + `${dollars(settings.capMicroUsd / 1e6)}.`);
  return { total, ceiling };
}

async function dryRun(models, cases, order, line) {
  const item = cases[Math.min(line, cases.length - 1)];
  const captured = [];
  const capture = (url, init) => {
    captured.push({ url, init });
    return Promise.resolve(jsonResponse(200, { model: models[0], provider: 'dry run', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"v":"ok","c":"none"}' } }], usage: { cost: 0 } }));
  };
  // The real call path (checkMessage, postRouter) with a capture instead of the network; never the real key.
  await checkMessage(evalInput(item), { apiKey: 'dry-run-not-a-key', model: models[0], order, fetchImpl: capture, timeoutMs: 1_000 });
  const request = captured[0];
  const headers = { ...request.init.headers, Authorization: 'Bearer [the dedicated key]' };
  console.log('');
  console.log(`The request for case ${cases.indexOf(item)} (${item.set} #${item.index}, ${item.room} room), model ${models[0]}:`);
  console.log(`POST ${request.url}`);
  console.log(JSON.stringify(headers));
  console.log(JSON.stringify(JSON.parse(request.init.body), null, 2));
  console.log('');
  console.log('Dry run: no request was sent and no key was used.');
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error('chat-check-eval: ' + error.message);
    return 2;
  }
  const settings = readChatCheckSettings(env, (line) => console.error(line));
  const models = args.models || [settings.model, settings.fallbackModel].filter(Boolean);
  const order = args.order || settings.providerOrder;
  const cases = evalCases({ sets: args.sets, limit: args.limit });
  if (!cases.length) {
    console.error('chat-check-eval: no lines selected.');
    return 2;
  }
  const mode = args.dryRun ? 'Dry run (no network)' : args.fake ? 'Fake run: canned replies, no network, no cost' : 'Paid run';
  console.log(`${mode}. Models: ${models.join(', ')}. Provider order: ${order.join(', ') || 'router default'}.`);
  const estimate = printEstimate(models, cases, settings, order);

  if (args.dryRun) {
    await dryRun(models, cases, order, args.line);
    return 0;
  }
  if (!args.fake && !args.paid) {
    console.error(`\nRefusing to run: this calls OpenRouter and costs money. Add ${COST_FLAG} to run it, or --dry-run to see one request. Nothing was sent.`);
    return 2;
  }
  const apiKey = args.fake ? 'fake-key' : settings.apiKey;
  if (!apiKey) {
    console.error('\nCHAT_CHECK_OPENROUTER_API_KEY is empty (the eval never uses OPENROUTER_API_KEY). Nothing was sent.');
    return 2;
  }
  if (args.paid) {
    console.log('\nSending in 5 seconds; press Ctrl+C to stop.');
    await new Promise((done) => setTimeout(done, 5_000));
  }

  const stopped = { reason: null };
  let interrupts = 0;
  const onSigint = () => {
    interrupts += 1;
    if (interrupts > 1) process.exit(130);
    stopped.reason = 'stopped with Ctrl+C';
    console.error('\nStopping after the calls in flight (Ctrl+C again to quit now).');
  };
  process.on('SIGINT', onSigint);
  const budget = {
    spentMicro: 0, unknown: 0, reserveMicro: settings.reserveMicroUsd,
    maxMicro: Math.round((args.maxUsd ?? Math.max(0.05, Math.ceil(estimate.ceiling * 100) / 100)) * 1e6),
  };
  const fetchImpl = args.fake ? fakeFetch : (url, init) => globalThis.fetch(url, init);
  const all = [];
  let pass = true;
  try {
    for (const model of models) {
      if (stopped.reason) break;
      const started = performance.now();
      console.log(`\nChecking ${cases.length} lines with ${model}...`);
      const results = await runModel(model, cases, {
        apiKey, order, fetchImpl, concurrency: args.concurrency, timeoutMs: args.timeoutMs, budget, stopped,
      });
      console.log(`Done in ${((performance.now() - started) / 1000).toFixed(1)} s.`);
      const out = report(model, results, { order, showMisses: args.showMisses });
      console.log(out.text);
      pass = pass && out.pass && results.length === cases.length;
      all.push(...results);
    }
  } finally {
    process.off('SIGINT', onSigint);
  }
  console.log(`\nTotal spent: ${dollars(budget.spentMicro / 1e6, 4)}${budget.unknown ? ` (${budget.unknown} call(s) reported no cost and are counted at the reservation)` : ''}.`);
  if (stopped.reason) console.log(`Stopped early: ${stopped.reason}. The report covers only the lines sent.`);
  if (args.out) {
    const file = resolve(args.out);
    writeFileSync(file, JSON.stringify({ models, order, at: new Date().toISOString(), results: all }, null, 1) + '\n');
    console.log('Wrote ' + file);
  }
  console.log(pass ? 'Every model passed the acceptance rows.' : 'At least one acceptance row failed or was not measured (see above).');
  return pass ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
