/* eslint-env node */
// The gate's time on hostile lines (chat focus round 7, FV6-1). Room chat has ONE gate worker for every room
// (server/chatGate.js), so one slow line slows chat everywhere: every pattern the gate runs must take time linear in the
// line. Round 6 shipped a pattern that took about 0.3 s on 300 "|" (a look-ahead inside a repeated look-behind), and a
// few sockets sending it pushed a child's wait in another room to seconds. This test sends the shapes that find such
// patterns through gateChatLine, exactly as the pipeline does:
//   - a 300-character run of every printable ASCII character and of the Unicode classes below (letters of several scripts,
//     marks, symbols and dots, emoji, braille, look-alike letters, letter symbols, digits of other scripts, spaces);
//   - the same 300 characters as every alternating pair of two of those characters ("|1|1|1...", "a.a.a...");
//   - the runs and the printable-ASCII pairs again as mention lines ("@Sakura " and the run, with a Sakura in the room).
// Every line, plain or mention, must take under LINE_BUDGET_MS (MENTION_BUDGET_MS is the same) on this machine. A line over
// budget is timed again up to four times and its fastest run counts; a line still over budget is timed again at the end,
// up to RETRIES more times with a short pause before each run, so a scheduling hiccup, a garbage collection or a busy
// machine (other test suites share it) is not mistaken for a slow pattern; with more than MAX_RETRIED lines over budget the
// gate itself is slow, and they are reported without retries. A slow pattern is slow every time.
//
//   node --test test/chat-gate-perf.test.mjs          (one to two minutes)
//
// test/chat-gate-flood.integration.mjs checks the same thing end to end: sockets flooding other rooms with the slowest
// lines found here must leave a child's line in a quiet room as fast as it is unloaded.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import { gateChatLine } from '../server/chatGateWorker.js';
import { chatGateInput, chatMentionNames, chatNamesRemoved } from '../server/chatPipeline.js';
import { cleanMessage } from '../server/messageGate.js';

const LINE_BUDGET_MS = 10;
// The gate reads a mention line up to three times (server/chatGateWorker.js): the mention-aware copy, the delivered text
// with every rule but the bare @handle one, and, for a contact refusal, the rest of the line without the room's names
// (whether the refusal counts). Round 7 gave it three plain budgets; every line must take under 10 ms, so since focus round
// 8 (FV7V-4) a mention line has the plain budget too: the address rules skip a text with no "." and a starred run longer
// than a glued phrase gets no vowel readings (server/messageGate.js), which took the slowest mention lines from 25-28 ms
// on a first run (12.8 ms at best) to under 10 ms.
const MENTION_BUDGET_MS = LINE_BUDGET_MS;
const LENGTH = 300;

const cp = (...codes) => String.fromCodePoint(...codes);
const PRINTABLE = Array.from({ length: 0x7f - 0x20 }, (_, i) => cp(0x20 + i));
// Unicode classes the gate reads specially or that a pattern might loop on.
const UNICODE_CLASSES = {
  latinLetters: [0xe9, 0xf1, 0xdf, 0xc5, 0x131],
  otherScripts: [0x430, 0x43e, 0x456, 0x3b1, 0x3bf, 0x627, 0x647, 0x5d5, 0x915, 0x4e2d, 0x3042, 0xac00, 0x10d0],
  marks: [0x301, 0x307, 0x323, 0x94d, 0x949],
  dotsAndSymbols: [0xb7, 0x2022, 0x25cf, 0x2219, 0x30fb, 0x3002, 0x16eb, 0xa9, 0x2122, 0x20ac],
  emoji: [0x1f600, 0x1f534, 0x1f44d, 0x1f3fd, 0x1f3f4, 0x1f1e6],
  braille: [0x2800, 0x2802, 0x2840, 0x283f],
  lookalikes: [0xa749, 0x1d75, 0x2c61, 0x20b2, 0x3b8, 0x1d6f, 0x1c0, 0x196, 0x1d83, 0x15e9],
  letterSymbols: [0x24b6, 0x1f150, 0x1f170, 0x1d5ee, 0x249c],
  otherDigits: [0x660, 0x6f0, 0x966, 0xff11, 0x2460, 0x278e],
  spaces: [0x3000, 0x2003, 0xa0],
};
const UNICODE = Object.values(UNICODE_CLASSES).flat().map((code) => cp(code));
const ALPHABET = [...PRINTABLE, ...UNICODE];

const lineOf = (pattern, prefix = '') => {
  const units = [...pattern];
  const out = [...prefix];
  for (let i = 0; out.length < LENGTH; i += 1) out.push(units[i % units.length]);
  return out.join('');
};
// Plain lines: every run, and every alternating pair of two characters of the alphabet. Mention lines: every run and every
// alternating pair of two printable ASCII characters (the symbols the mention reading and the @ rules look at).
const runs = ALPHABET;
const pairs = [];
for (const a of ALPHABET) for (const b of ALPHABET) if (a !== b) pairs.push(a + b);
const asciiPairs = pairs.filter((pair) => /^[\x20-\x7e]{2}$/.test(pair));

const NAMES = chatMentionNames({ present: ['Sakura', 'Velvet Lynx', 'lily.art', 'Gmail Pal'], seen: [] });
const plain = (line) => gateChatLine({ text: line });
const mention = (line) => {
  const said = cleanMessage(line);
  return gateChatLine({ text: said, forGate: chatGateInput(said, NAMES), forCount: chatNamesRemoved(said, NAMES) });
};
// The fastest of up to five runs, timed only as far as it needs to be.
function fastest(fn, line, budget) {
  let best = Infinity;
  for (let run = 0; run < 5 && best >= budget; run += 1) {
    const started = performance.now();
    fn(line);
    best = Math.min(best, performance.now() - started);
  }
  return best;
}
// A line still over budget: up to RETRIES more runs, each after a short pause (a busy machine hands the time slice back),
// stopping at the first run under budget.
const RETRIES = 20;
const MAX_RETRIED = 200;
const pause = new Int32Array(new SharedArrayBuffer(4));
function fastestSpread(fn, line, budget, best) {
  for (let run = 0; run < RETRIES && best >= budget; run += 1) {
    Atomics.wait(pause, 0, 0, 15);
    const started = performance.now();
    fn(line);
    best = Math.min(best, performance.now() - started);
  }
  return best;
}
const show = (text) => JSON.stringify(text.slice(0, 24)).replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

test(`every run and alternating pair of ${ALPHABET.length} characters takes under ${LINE_BUDGET_MS} ms through gateChatLine (${MENTION_BUDGET_MS} ms as a mention line)`, () => {
  // A fresh gate compiles its patterns on its first lines (the worker does this before it says it is ready).
  for (const warm of ['hello! look at my dragon', 'add me on snap bob22 or 555 123 4567', '@Sakura w h e r e d o u l i v e']) { plain(warm); mention(warm); }
  const slow = [];
  const worst = { plain: { ms: 0, line: '' }, mention: { ms: 0, line: '' } };
  const cases = [
    ...[...runs, ...pairs].map((pattern) => ['plain', plain, LINE_BUDGET_MS, lineOf(pattern)]),
    ...[...runs, ...asciiPairs].map((pattern) => ['mention', mention, MENTION_BUDGET_MS, lineOf(pattern, '@Sakura ')]),
  ];
  const again = [];
  for (const [kind, fn, budget, line] of cases) {
    const ms = fastest(fn, line, budget);
    if (ms >= budget) again.push([kind, fn, budget, line, ms]);
    else if (ms > worst[kind].ms) worst[kind] = { ms, line };
  }
  // Retries are for a few lines a busy moment slowed; hundreds of lines over budget are a slow gate, reported as they are.
  for (const [kind, fn, budget, line, first] of again) {
    const ms = again.length > MAX_RETRIED ? first : fastestSpread(fn, line, budget, first);
    if (ms > worst[kind].ms) worst[kind] = { ms, line };
    if (ms >= budget) slow.push(`${kind} ${show(line)}: ${ms.toFixed(1)} ms`);
  }
  console.log(`# ${cases.length} lines (${again.length} timed again); slowest plain ${worst.plain.ms.toFixed(1)} ms (${show(worst.plain.line)}), slowest mention ${worst.mention.ms.toFixed(1)} ms (${show(worst.mention.line)})`);
  assert.deepEqual(slow, [], `lines over budget:\n${slow.slice(0, 40).join('\n')}`);
});

test('the lines that found round 6\'s slow pattern stay fast: 300 "|", "@Sakura" and 292 "|", "1|1|...", "@lily.art" and 290 "|"', () => {
  const lines = ['|'.repeat(300), `@Sakura ${'|'.repeat(292)}`, '1|'.repeat(150), `@lily.art ${'|'.repeat(290)}`, `@Gmail ${'|'.repeat(292)}`,
    `${'|'.repeat(149)}.${'|'.repeat(150)}`, `555 ${'|'.repeat(296)}`, `${'|'.repeat(296)} lol`, `1 ${'|lo'.repeat(99)}`];
  for (const line of lines) {
    for (const [kind, fn, budget] of [['plain', plain, LINE_BUDGET_MS], ['mention', mention, MENTION_BUDGET_MS]]) {
      const ms = fastestSpread(fn, line, budget, fastest(fn, line, budget));
      assert.ok(ms < budget, `${kind} ${show(line)} took ${ms.toFixed(1)} ms`);
    }
  }
});

// Address shapes whose domain part may hold symbols ("sam at lilyart~.com") once read a chain of "." and "-" in
// exponentially many ways: 79 characters took 8 s and 89 did not finish (focus round 7, FV6-1). Run in a worker with a
// deadline, so a pattern that never finishes fails this test instead of hanging it.
test('dot and hyphen chains after "at", "@" or "(at)" finish in linear time', { timeout: 60_000 }, async () => {
  const chains = [];
  for (const n of [20, 40, 80, 145]) {
    chains.push(`sam at a${'.-'.repeat(n)}!`, `sam @ a${'-.'.repeat(n)}!`, `sam@a${'.-'.repeat(n)}!`, `sam (at) a${'.-'.repeat(n)}!`,
      `write to lily at a${'.~-'.repeat(Math.floor(n / 1.5))}!`, `sam at a${'..-'.repeat(Math.floor(n / 1.5))}`, `@Sakura sam at a${'.-'.repeat(n - 4)}!`);
  }
  const { Worker } = await import('node:worker_threads');
  const code = `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { gateChatLine } = await import(workerData.url);
      // A first pass under the deadline (it compiles the patterns on the way), then a timed one.
      for (const line of workerData.lines) { gateChatLine({ text: line.slice(0, ${LENGTH}) }); parentPort.postMessage({ pass: 1 }); }
      for (const line of workerData.lines) {
        let best = Infinity;
        for (let run = 0; run < 5 && best >= ${LINE_BUDGET_MS}; run += 1) {
          const started = performance.now();
          gateChatLine({ text: line.slice(0, ${LENGTH}) });
          best = Math.min(best, performance.now() - started);
        }
        parentPort.postMessage({ line, ms: best });
      }
      parentPort.postMessage({ done: true });
    })();`;
  const worker = new Worker(code, { eval: true, workerData: { url: new URL('../server/chatGateWorker.js', import.meta.url).href, lines: chains } });
  const timings = [];
  let firstPass = 0;
  const finished = await new Promise((resolve) => {
    const deadline = setTimeout(() => resolve(false), 20_000);
    worker.on('message', (msg) => { if (msg.done) { clearTimeout(deadline); resolve(true); } else if (msg.pass) firstPass += 1; else timings.push(msg); });
    worker.on('error', () => { clearTimeout(deadline); resolve(false); });
  });
  await worker.terminate();
  const stuck = chains[firstPass < chains.length ? firstPass : timings.length];
  assert.ok(finished, `the gate did not finish ${show(stuck ?? '')} (${[...(stuck ?? '')].length} characters) within 20 s`);
  const slow = timings.filter(({ ms }) => ms >= LINE_BUDGET_MS).map(({ line, ms }) => `${show(line)}: ${ms.toFixed(1)} ms`);
  assert.deepEqual(slow, []);
});
