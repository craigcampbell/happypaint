// The owner's real-key check for the paint buddy (spec 10.4). Runs the real
// planDrawing for one idea, prints what each call cost and how the drawing
// came out, and writes the strokes as an SVG to open in a browser.
//
//   OPENROUTER_API_KEY=... node scripts/buddy-try.mjs "a cat in a hat" [--model <id>] [--fallback <id>] [--effort none|low] [--out buddy.svg]
//   node scripts/buddy-try.mjs --fake "a cat in a hat" --out buddy.svg   # no network: canned replies
//
// The paid run is the owner's. Whoever builds or changes this script checks it
// with --fake only. The key is never printed, and neither is any reply text.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { estimateOps, planToStrokes } from '../server/aiBuddyPlan.js';
import { DEFAULT_BUDDY_FALLBACK, DEFAULT_BUDDY_MODEL, PLAN_TOKENS, planDrawing } from '../server/aiBuddyProvider.js';
import { isSkinLikeHex } from '../server/botDoodles.js';
import { SAMPLE_PLAN } from '../test/fixtures/buddy-plans.mjs';

const SIDE = 900;

function parseArgs(argv) {
  const args = { idea: null, model: DEFAULT_BUDDY_MODEL, fallback: DEFAULT_BUDDY_FALLBACK, effort: 'none', out: 'buddy.svg', fake: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error('missing value after ' + arg);
      i += 1;
      return argv[i];
    };
    if (arg === '--fake') args.fake = true;
    else if (arg === '--model') args.model = value();
    else if (arg === '--fallback') args.fallback = value();
    else if (arg === '--effort') args.effort = value();
    else if (arg === '--out') args.out = value();
    else if (arg.startsWith('--')) throw new Error('unknown option ' + arg);
    else if (args.idea === null) args.idea = arg;
    else throw new Error('one idea only (put it in quotes)');
  }
  if (!args.idea) throw new Error('give an idea, for example "a cat in a hat"');
  if (!Object.hasOwn(PLAN_TOKENS, args.effort)) throw new Error('--effort must be one of ' + Object.keys(PLAN_TOKENS).join(', '));
  return args;
}

// Canned replies for --fake: the review says ALLOW, the planner sends the sample cat.
function fakeFetch(url, init) {
  if (new URL(url).origin !== 'https://openrouter.ai') throw new Error('unexpected host');
  if (init.signal?.aborted) return Promise.reject(init.signal.reason);
  const body = JSON.parse(init.body);
  const isReview = body.messages?.[0]?.content?.startsWith('You are a safety reviewer');
  const reply = isReview
    ? { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ALLOW' } }],
      usage: { prompt_tokens: 290, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0.000061 } }
    : { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(SAMPLE_PLAN) } }],
      usage: { prompt_tokens: 730, completion_tokens: 900, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0.00057 } };
  return Promise.resolve(new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } }));
}

// Wraps fetch to read a copy of each reply. Only numbers and model ids are kept.
function recording(fetchImpl, calls) {
  return async (url, init) => {
    const entry = { asked: JSON.parse(init.body).model, status: null, model: null, finish: null, prompt: null, completion: null,
      reasoning: null, cost: null, strokes: null, done: null };
    calls.push(entry);
    const response = await fetchImpl(url, init);
    entry.status = response.status;
    const copy = response.clone();
    entry.done = copy.text().then((text) => {
      try {
        const json = JSON.parse(text);
        entry.model = typeof json.model === 'string' ? json.model.slice(0, 80) : null;
        entry.finish = json.choices?.[0]?.finish_reason ?? null;
        entry.prompt = json.usage?.prompt_tokens ?? null;
        entry.completion = json.usage?.completion_tokens ?? null;
        entry.reasoning = json.usage?.completion_tokens_details?.reasoning_tokens ?? null;
        entry.cost = typeof json.usage?.cost === 'number' ? json.usage.cost : null;
        const content = json.choices?.[0]?.message?.content;
        if (typeof content === 'string' && content.includes('{')) {
          const parsed = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
          if (Array.isArray(parsed?.strokes)) entry.strokes = parsed.strokes.length;
        }
      } catch {
        // Not JSON: nothing to report beyond the status.
      }
    }, () => {});
    return response;
  };
}

function svgFor(strokes, side) {
  const lines = strokes.map((stroke) => {
    const points = stroke.points.map((p) => p.x.toFixed(2) + ',' + p.y.toFixed(2)).join(' ');
    return `  <polyline points="${points}" fill="none" stroke="${stroke.color}" stroke-width="${stroke.size}" stroke-linecap="round" stroke-linejoin="round"/>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">`,
    `  <rect width="${side}" height="${side}" fill="#ffffff"/>`,
    ...lines,
    '</svg>',
    '',
  ].join('\n');
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('buddy-try: ' + error.message);
    process.exitCode = 2;
    return;
  }
  const apiKey = args.fake ? 'fake-key' : process.env.OPENROUTER_API_KEY?.trim();
  if (args.fake) console.log('Fake run: canned replies, no network, no cost.');
  else {
    console.log('This calls OpenRouter with your key and costs about a tenth of a cent.');
    if (!apiKey) {
      console.error('OPENROUTER_API_KEY is empty. Nothing was sent.');
      process.exitCode = 2;
      return;
    }
  }
  console.log(`Planner ${args.model}, fallback ${args.fallback || '(none)'}, reasoning ${args.effort}.`);

  const calls = [];
  let reported = 0;
  let unknown = false;
  let result = null;
  let failed = null;
  try {
    result = await planDrawing({ prompt: args.idea }, {
      apiKey,
      model: args.model,
      fallbackModel: args.fallback,
      reasoningEffort: args.effort,
      fetchImpl: recording(args.fake ? fakeFetch : fetch, calls),
      onUsage: (value) => {
        if (value === null) unknown = true;
        else reported += value;
      },
    });
  } catch (error) {
    failed = error;
  }
  await Promise.all(calls.map((call) => call.done));

  calls.forEach((call, index) => {
    const tokens = `tokens in ${call.prompt ?? '?'}, out ${call.completion ?? '?'}, reasoning ${call.reasoning ?? '?'}`;
    console.log(`Call ${index + 1}: asked ${call.asked}, answered by ${call.model ?? '?'}, HTTP ${call.status}, `
      + `finish ${call.finish ?? '?'}, ${tokens}, cost ${call.cost === null ? 'NOT REPORTED' : '$' + call.cost}`);
  });
  console.log(`Total cost: $${(reported / 1e6).toFixed(6)}${unknown ? ' (at least one call reported no cost: Buddy would charge the whole reservation)' : ''}`);

  if (failed) {
    const extra = [failed.stage && 'stage ' + failed.stage, failed.httpStatus && 'HTTP ' + failed.httpStatus,
      failed.limitSource && 'limit ' + failed.limitSource].filter(Boolean).join(', ');
    console.log(`No drawing: ${failed.code || 'error'}${extra ? ' (' + extra + ')' : ''}`);
    process.exitCode = 1;
    return;
  }

  const area = { x: 0, y: 0, w: SIDE, h: SIDE };
  const strokes = planToStrokes(result.plan, area, { isWarm: isSkinLikeHex });
  const replied = calls.at(-1)?.strokes;
  const kept = result.plan.strokes.length;
  const length = strokes.reduce((sum, stroke) => sum + stroke.length, 0);
  const points = strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
  console.log(`Strokes: ${replied ?? '?'} in the reply, ${kept} kept by the validator, ${strokes.length} drawn `
    + `(${replied === undefined || replied === null ? '?' : replied - strokes.length} dropped).`);
  console.log(`Line: ${Math.round(length)} px in ${points} points on a ${SIDE} px square; about ${estimateOps(strokes)} ops.`);
  const out = resolve(args.out);
  writeFileSync(out, svgFor(strokes, SIDE));
  console.log('Wrote ' + out);
}

await main();
