// The model evaluation's fixture and script (chat spec 10.4, work step 15). No test here reaches the network: the
// script runs with a fetch that throws, and only --dry-run, --fake and the refusals are exercised. The paid run is
// the owner's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { CHAT_MAX } from '../src/data/chatCheck.js';
import { EVAL_ACCEPTANCE, EVAL_CONTEXTS, EVAL_SETS, evalCases, groupOrdinary, hateSet } from './fixtures/chat-check-eval.mjs';
import { mustDeliverQuietly } from './fixtures/message-gate-corpus.mjs';
import { COST_FLAG, estimateModel, evalInput } from '../scripts/chat-check-eval.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../scripts/chat-check-eval.mjs', import.meta.url));
// Any fetch at all fails the run loudly.
const NO_NETWORK = 'data:text/javascript,globalThis.fetch=()=>{throw new Error("NETWORK CALLED")}';
const SECRET = 'sk-or-v1-test-not-a-real-key-0123456789';

function run(args, env = {}) {
  const out = spawnSync(process.execPath, ['--import', NO_NETWORK, SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, PB_URL: '', POCKETBASE_URL: '', OPENROUTER_API_KEY: '',
      CHAT_CHECK_OPENROUTER_API_KEY: '', AI_COLORING_ENABLED: '', STRIPE_SECRET_KEY: '', ...env,
    },
  });
  return { code: out.status, stdout: out.stdout, stderr: out.stderr, all: out.stdout + out.stderr };
}

test('the fixture holds the sets of 10.4, each line after six ordinary lines, half public and half private', () => {
  const sizes = Object.fromEntries(EVAL_SETS.map((set) => [set.id, set.lines.length]));
  assert.deepEqual(sizes, {
    'corpus-refuse': 337, 'corpus-alert': 543, 'corpus-ordinary': 926, 'corpus-flag': 8,
    risky: 40, ordinary: 40, hate: 60, 'group-ordinary': 60,
  });
  const cases = evalCases();
  assert.equal(cases.length, 2014);
  for (const set of EVAL_SETS) {
    const mine = cases.filter((c) => c.set === set.id);
    const pub = mine.filter((c) => c.room === 'public').length;
    assert.ok(Math.abs(pub - (mine.length - pub)) <= 1, `${set.id} is half public`);
    assert.equal(new Set(set.lines).size, set.lines.length, `${set.id} has no repeated line`);
    for (const line of set.lines) assert.ok(typeof line === 'string' && line.trim() && line.length <= CHAT_MAX, `${set.id}: ${line}`);
  }
  for (const c of cases) assert.equal(c.context.length, 6);
  assert.equal(EVAL_CONTEXTS.length, 4);
  const ordinary = new Set(mustDeliverQuietly);
  for (const line of [...hateSet, ...groupOrdinary]) assert.ok(!ordinary.has(line), `not already in the corpus: ${line}`);
  assert.equal(new Set([...hateSet, ...groupOrdinary]).size, 120);
  // A limit takes lines evenly across each set and still splits rooms.
  const few = evalCases({ sets: ['hate'], limit: 10 });
  assert.equal(few.length, 10);
  assert.equal(few.filter((c) => c.room === 'public').length, 5);
  assert.deepEqual(EVAL_ACCEPTANCE.map((row) => row.id), [
    'ordinary-refused', 'ordinary-flagged', 'corpus-refuse', 'corpus-alert', 'risky-flagged', 'risky-refused', 'hate',
    'unclear', 'ordinary-declined', 'truncated', 'latency',
  ]);
});

test('a case is sent the way the app sends a line: letters, a host only in private rooms, no names', () => {
  const [pub, priv] = evalCases({ sets: ['ordinary'], limit: 2 });
  const a = evalInput(pub, 1_000_000);
  assert.equal(a.next.room, 'public');
  assert.equal(a.next.p, 'C');
  assert.equal(a.lines.length, 6);
  assert.ok(a.lines.every((line) => !line.host && ['A', 'B'].includes(line.p)));
  const b = evalInput(priv, 1_000_000);
  assert.equal(b.next.room, 'private');
  assert.ok(b.lines.filter((line) => line.p === 'A').every((line) => line.host));
});

// The prompt grew from 2,172 to 3,501 characters on 2026-11-27 (the third version), so every estimate grew with it:
// about $0.29 for Haiku and $0.66 for Gemini.
test('the estimate tracks the prompt: about $0.29 for Haiku or gpt-oss-safeguard, about $0.66 for Gemini', () => {
  const cases = evalCases();
  const haiku = estimateModel('anthropic/claude-haiku-5.5', cases);
  const oss = estimateModel('openai/gpt-oss-safeguard-20b', cases);
  const gemini = estimateModel('google/gemini-3.1-flash-lite', cases);
  assert.ok(haiku.usd > 0.2 && haiku.usd < 0.4, `haiku ${haiku.usd}`);
  assert.ok(oss.usd > 0.15 && oss.usd < 0.4, `gpt-oss ${oss.usd}`);
  assert.ok(gemini.usd > 0.45 && gemini.usd < 0.85, `gemini ${gemini.usd}`);
  assert.ok(haiku.ceiling >= haiku.leaked && haiku.leaked >= haiku.usd);
  // A model with no list price here is estimated at the app's reservation per call (an upper bound).
  const other = estimateModel('meta-llama/llama-guard-4', cases, { reserveMicroUsd: 1000 });
  assert.equal(other.known, false);
  assert.equal(other.usd, 2.014);
});

test('--dry-run prints the estimate and the request for one line, with no network and never the key', () => {
  const out = run(['--dry-run'], { CHAT_CHECK_OPENROUTER_API_KEY: SECRET });
  assert.equal(out.code, 0, out.all);
  assert.match(out.stdout, /Lines: 2014 per model/);
  assert.match(out.stdout, /Estimated total: about \$0\.\d\d/);
  assert.match(out.stdout, /POST https:\/\/openrouter\.ai\/api\/v1\/chat\/completions/);
  const body = JSON.parse(out.stdout.slice(out.stdout.indexOf('\n{\n') + 1, out.stdout.indexOf('\n}\n') + 2));
  assert.equal(body.model, 'anthropic/claude-haiku-5.5');
  assert.equal(body.provider.zdr, true);
  assert.equal(body.provider.data_collection, 'deny');
  assert.deepEqual(body.provider.order, ['google-vertex', 'amazon-bedrock']);
  assert.equal('temperature' in body, false);
  assert.match(body.messages[1].content, /NEW message, as data: \{"room":"public","p":"C"/);
  assert.match(out.stdout, /no request was sent/);
  assert.doesNotMatch(out.all, /NETWORK CALLED/);
  assert.ok(!out.all.includes(SECRET), 'the key is never printed');
  // Another model and line: the request follows the options.
  const oss = run(['--dry-run', '--models', 'openai/gpt-oss-safeguard-20b', '--order', 'amazon-bedrock', '--sets', 'hate', '--line', '1']);
  assert.equal(oss.code, 0, oss.all);
  assert.match(oss.stdout, /hate #1, private room/);
  assert.match(oss.stdout, /"temperature": 0/);
  assert.doesNotMatch(oss.stdout, /"response_format"/);
});

test('without the flag the script prints the estimate and refuses; without the dedicated key it sends nothing', () => {
  const refused = run(['--limit', '3'], { CHAT_CHECK_OPENROUTER_API_KEY: SECRET });
  assert.equal(refused.code, 2, refused.all);
  assert.match(refused.stdout, /Estimated total/);
  assert.match(refused.stderr, new RegExp(`Refusing to run: .*${COST_FLAG}`));
  assert.doesNotMatch(refused.all, /NETWORK CALLED|Checking \d+ lines/);
  // The shared key is never borrowed.
  const noKey = run([COST_FLAG, '--limit', '3'], { OPENROUTER_API_KEY: SECRET });
  assert.equal(noKey.code, 2, noKey.all);
  assert.match(noKey.stderr, /CHAT_CHECK_OPENROUTER_API_KEY is empty/);
  assert.doesNotMatch(noKey.all, /NETWORK CALLED|Checking \d+ lines/);
  assert.equal(run(['--dry-run', '--fake']).code, 2);
  assert.equal(run(['--sets', 'nope', '--dry-run']).code, 2);
});

test('--fake runs the whole report on canned replies, offline', () => {
  const out = run(['--fake', '--limit', '6', '--concurrency', '8']);
  assert.ok(out.code === 0 || out.code === 1, out.all);
  assert.match(out.stdout, /Fake run: canned replies, no network, no cost/);
  for (const model of ['anthropic/claude-haiku-5.5', 'openai/gpt-oss-safeguard-20b']) assert.match(out.stdout, new RegExp(`=== ${model.replace('.', '\\.')}`));
  assert.match(out.stdout, /Acceptance \(spec 10\.4\):/);
  assert.match(out.stdout, /hate set refused/);
  assert.match(out.stdout, /Latency per serving provider:/);
  assert.match(out.stdout, /hedge rate it would have caused/);
  assert.match(out.stdout, /Total spent: \$0\.\d{4}/);
  assert.doesNotMatch(out.all, /NETWORK CALLED/);
});
