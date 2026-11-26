// The room-chat gate, run off the WebSocket thread (chat spec 5.3, D8). The friend-message gate
// (server/messageGate.js) costs about half a millisecond a line on the main thread, and several on a long one,
// so server/chatGate.js runs it here, in one worker thread, and only falls back to calling gateChatLine inline
// when a worker cannot be started at all.
//
// gateChatLine is pure. It gates `forGate` (the line with the `@` dropped from every @name of someone the room
// has seen, so a mention is not read as an @handle; it defaults to the line itself) and returns both texts the
// pipeline may deliver: `masked`, with the room-chat mask on mild words, and `clean`, the line only cleaned.
// Which one goes out is the pipeline's choice, because it depends on the room and on whether the AI check runs.
//
// As a worker (spawned by server/chatGate.js with workerData.chatGateWorker === true) it answers
//   { id, text, forGate? }  with  { id, verdict, masked, clean }
// after first posting { ready: true }. A gate error answers verdict { ok: false, error: 'gate_failed' }.
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { cleanMessage, gateMessage } from './messageGate.js';
import { scan } from './moderation/textFilter.js';

// The room-chat mask: a copy of maskMessage in server.js, which a worker cannot import (test/chat-gate.test.mjs
// keeps the two the same).
export function maskMessage(message) {
  return message
    .split(/(\s+)/)
    .map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok))
    .join('');
}
// The gate's own word-by-word mask (maskWords in server/messageGate.js), for when the gated reading differs from
// the line that is delivered: never on a token of digits.
const maskWords = (clean) => clean.split(/(\s+)/).map((tok) => (/^\s*$/.test(tok) || /^\p{N}+[.,!?]*$/u.test(tok) ? tok : maskMessage(tok))).join('');

const GATE_FAILED = Object.freeze({ ok: false, error: 'gate_failed' });

// One chat line through the gate. `verdict` is gateMessage's answer for `forGate`. `masked` is the text to deliver
// with mild words masked (null when the gate refused the line); `clean` is cleanMessage(text), which the pipeline
// delivers instead in a private room while the AI check runs.
export function gateChatLine({ text, forGate } = {}) {
  const line = typeof text === 'string' ? text : '';
  const gated = typeof forGate === 'string' ? forGate : line;
  let verdict;
  try { verdict = gateMessage(gated, { maskMessage }); } catch { return { verdict: GATE_FAILED, masked: null, clean: '' }; }
  const clean = cleanMessage(line);
  let masked = null;
  if (verdict.ok) masked = gated === line ? verdict.text : verdict.masked ? maskWords(clean) : clean;
  return { verdict, masked, clean };
}

// A fresh gate spends about 0.4 s on its first line and 0.08 s on its second (the pattern engine compiles its
// paths lazily), which the pool's per-line timeout would blame on whoever chatted first after a restart. These
// lines take that cost (about 0.5 s) before the worker says it is ready: afterwards no corpus line took more than
// ~70 ms on its first pass.
const WARM_UP = [
  'hello! look at my dragon, do u like it?? 😀',
  'add me on snap bob22 or 555 123 4567',
  'w h e r e d o u l i v e',
];

// Answers gate requests on `port` with `handle` (gateChatLine; tests wrap it), after warming the gate up and
// posting { ready: true }.
export function serve(port, handle = gateChatLine) {
  for (const text of WARM_UP) gateChatLine({ text });
  port.on('message', (msg) => {
    if (!msg || !Number.isSafeInteger(msg.id)) return;
    let out;
    try {
      out = handle({ text: typeof msg.text === 'string' ? msg.text : '', forGate: typeof msg.forGate === 'string' ? msg.forGate : undefined });
    } catch {
      out = { verdict: GATE_FAILED, masked: null, clean: '' };
    }
    port.postMessage({ id: msg.id, verdict: out.verdict, masked: out.masked, clean: out.clean });
  });
  port.postMessage({ ready: true });
}

if (!isMainThread && parentPort && workerData?.chatGateWorker === true) serve(parentPort);
