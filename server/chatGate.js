// The room-chat gate pool (chat spec 5.3, D8): one worker thread running server/chatGateWorker.js, so the
// friend-message gate can read every room's chat without blocking the WebSocket thread.
//
//   const gate = createChatGate({ onHang, log });
//   const out = await gate.run({ text, forGate, forCount, keys });
//   // out: { verdict, masked, clean }  or  { resting: true, why }
//
// run() never rejects. `resting` means the gate could not answer and the message must be refused as `resting`
// (never delivered ungated): the queue is full, the worker is restarting, it hung on this message or crashed, or
// the pool is closed.
//
// The pool sends the worker one line at a time, so the per-item timeout (2 s) always names the line that hung. On a
// timeout it terminates the worker, refuses the lines queued behind it, starts a fresh worker at once, records the
// line's length and a hash (never the text) and calls onHang(keys) with that sender's keys, so the caller can keep
// that sender away from the worker (server/chatCoolOffs.js, from step 4). The line is never retried, and a timeout
// never moves the gate onto the main thread: the same input would block the whole server.
//
// A worker that crashes is restarted after 1, 5, then 30 s (lines arriving meanwhile are refused `resting`). One that
// fails to start three times in a row (which chat input cannot cause) is replaced by the inline gate for the rest of
// the process, with one log.warn; `mode: 'inline'` asks for that from the start.
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { gateChatLine } from './chatGateWorker.js';

export const CHAT_GATE_TIMEOUT_MS = 2_000;
export const CHAT_GATE_QUEUE_CAP = 500;
export const CHAT_GATE_BACKOFF_MS = Object.freeze([1_000, 5_000, 30_000]);
export const CHAT_GATE_START_TIMEOUT_MS = 10_000;
export const CHAT_GATE_MAX_START_FAILURES = 3;
const HANGS_KEPT = 20;
const WORKER_URL = new URL('./chatGateWorker.js', import.meta.url);

const resting = (why) => ({ resting: true, why });
const settle = (out) => (!out || !out.verdict || out.verdict.error === 'gate_failed'
  ? resting('gate_failed') : { verdict: out.verdict, masked: out.masked ?? null, clean: out.clean ?? '' });
// What the admin card may know about a line that hung: its length and a hash, never the text.
const hashOf = (text) => createHash('sha256').update(`chat-gate:${text}`).digest('hex').slice(0, 16);

export function createChatGate({
  mode = 'worker',
  timeoutMs = CHAT_GATE_TIMEOUT_MS,
  queueCap = CHAT_GATE_QUEUE_CAP,
  backoffMs = CHAT_GATE_BACKOFF_MS,
  startTimeoutMs = CHAT_GATE_START_TIMEOUT_MS,
  maxStartFailures = CHAT_GATE_MAX_START_FAILURES,
  onHang = null,
  log = console,
  now = Date.now,
  workerUrl = WORKER_URL, // tests pass a fixture worker
  workerData = null, // and its workerData; the real worker gets { chatGateWorker: true }
} = {}) {
  // 'starting' | 'ready' | 'waiting' (a restart is scheduled) | 'inline' | 'closed'
  let state = mode === 'inline' ? 'inline' : 'starting';
  let inlineReason = mode === 'inline' ? 'configured' : null;
  let current = null; // { worker, ready, stopped, error }
  let inFlight = null; // { item, timer }
  const queue = []; // { id, text, forGate, forCount, keys, resolve }
  let nextId = 0;
  let startTimer = null;
  let restartTimer = null;
  const counts = { served: 0, restarts: 0, hangs: 0, crashes: 0, queueFull: 0 };
  let crashesInARow = 0; // since the last line a worker answered: picks the backoff
  let startFailures = 0; // in a row, since a worker last became ready
  let lastError = null;
  const hangs = []; // the last HANGS_KEPT: { ts, length, hash }

  const warn = (line) => { try { (log.warn || log.log || console.warn).call(log, line); } catch { /* logging never breaks chat */ } };
  const inline = (item) => {
    try { return settle(gateChatLine({ text: item.text, forGate: item.forGate, forCount: item.forCount })); } catch { return resting('gate_failed'); }
  };
  const refuseQueued = (why) => { for (const item of queue.splice(0)) item.resolve(resting(why)); };

  function spawn() {
    restartTimer = null;
    if (state === 'closed' || state === 'inline') return;
    state = 'starting';
    let worker;
    try {
      worker = new Worker(workerUrl, { workerData: workerData ?? { chatGateWorker: true } });
    } catch (err) {
      startFailed(err);
      return;
    }
    const gen = { worker, ready: false, stopped: false, error: null };
    current = gen;
    worker.unref(); // the pool never keeps the process alive on its own
    worker.on('message', (msg) => onMessage(gen, msg));
    worker.on('error', (err) => { gen.error = err; });
    worker.on('exit', (code) => onExit(gen, code));
    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
      if (current !== gen || gen.ready) return;
      stop(gen);
      startFailed(new Error(`not ready after ${startTimeoutMs} ms`));
    }, startTimeoutMs);
  }

  function stop(gen) {
    gen.stopped = true;
    if (current === gen) current = null;
    gen.worker.terminate().catch(() => {});
  }

  function onMessage(gen, msg) {
    if (gen !== current || gen.stopped || !msg) return;
    if (msg.ready === true) {
      if (gen.ready) return;
      gen.ready = true;
      clearTimeout(startTimer);
      startFailures = 0;
      state = 'ready';
      pump();
      return;
    }
    if (!inFlight || msg.id !== inFlight.item.id) return; // a late answer to a line already settled
    const { item, timer } = inFlight;
    inFlight = null;
    clearTimeout(timer);
    counts.served += 1;
    crashesInARow = 0;
    item.resolve(settle(msg));
    pump();
  }

  function pump() {
    if (state !== 'ready' || inFlight || !queue.length || !current) return;
    const item = queue.shift();
    const timer = setTimeout(() => hung(item), timeoutMs);
    inFlight = { item, timer };
    try {
      current.worker.postMessage({ id: item.id, text: item.text, forGate: item.forGate, forCount: item.forCount });
    } catch {
      clearTimeout(timer);
      inFlight = null;
      item.resolve(resting('post_failed'));
      pump();
    }
  }

  // The worker spent the whole timeout on one line: most likely a slow regular expression on a crafted input.
  function hung(item) {
    if (!inFlight || inFlight.item !== item) return;
    inFlight = null;
    counts.hangs += 1;
    const record = { ts: now(), length: [...item.text].length, hash: hashOf(item.text) };
    hangs.push(record);
    if (hangs.length > HANGS_KEPT) hangs.shift();
    warn(`[chat-gate] a ${record.length}-character message (${record.hash}) took over ${timeoutMs} ms; the worker was restarted and the message refused`);
    if (current) stop(current);
    if (onHang && item.keys.length) {
      try { onHang(item.keys.slice(), { reason: 'timeout', ...record }); } catch { /* the caller's problem, never the gate's */ }
    }
    item.resolve(resting('timeout'));
    refuseQueued('restarting');
    counts.restarts += 1;
    spawn(); // at once: a timeout is not a start-up crash, and never leads to inline mode
  }

  function onExit(gen, code) {
    if (gen.stopped || gen !== current) return; // terminated on purpose
    current = null;
    clearTimeout(startTimer);
    lastError = gen.error ? String(gen.error.message || gen.error).slice(0, 200) : `exit code ${code}`;
    if (inFlight) {
      const { item, timer } = inFlight;
      inFlight = null;
      clearTimeout(timer);
      item.resolve(resting('crashed'));
    }
    if (!gen.ready) {
      startFailed(gen.error || new Error(lastError));
      return;
    }
    counts.crashes += 1;
    refuseQueued('crashed');
    scheduleRestart();
  }

  function startFailed(err) {
    current = null;
    clearTimeout(startTimer);
    lastError = String(err?.message || err).slice(0, 200);
    startFailures += 1;
    counts.crashes += 1;
    if (startFailures >= maxStartFailures) {
      state = 'inline';
      inlineReason = 'worker_failed';
      warn(`[chat-gate] the gate worker failed to start ${startFailures} times (${lastError}); the gate runs inline for the rest of this process`);
      for (const item of queue.splice(0)) item.resolve(inline(item));
      return;
    }
    refuseQueued('restarting');
    scheduleRestart();
  }

  function scheduleRestart() {
    if (state === 'closed') return;
    state = 'waiting';
    crashesInARow += 1;
    const delay = backoffMs[Math.min(crashesInARow, backoffMs.length) - 1];
    warn(`[chat-gate] the gate worker stopped (${lastError}); chat is refused as resting until it restarts in ${Math.round(delay / 100) / 10} s`);
    counts.restarts += 1;
    restartTimer = setTimeout(spawn, delay);
    restartTimer.unref?.();
  }

  function run({ text, forGate, forCount, keys } = {}) {
    const item = {
      id: 0,
      text: typeof text === 'string' ? text : String(text ?? ''),
      forGate: typeof forGate === 'string' ? forGate : undefined,
      forCount: typeof forCount === 'string' ? forCount : undefined,
      keys: Array.isArray(keys) ? keys.filter((key) => typeof key === 'string' && key).slice(0, 4) : [],
      resolve: null,
    };
    if (state === 'closed') return Promise.resolve(resting('closed'));
    if (state === 'inline') return Promise.resolve(inline(item));
    if (state === 'waiting') return Promise.resolve(resting('restarting'));
    if (queue.length >= queueCap) {
      counts.queueFull += 1;
      return Promise.resolve(resting('queue_full'));
    }
    return new Promise((resolve) => {
      item.id = ++nextId;
      item.resolve = resolve;
      queue.push(item);
      pump();
    });
  }

  function stats() {
    return {
      mode: state === 'closed' ? 'off' : state === 'inline' ? 'inline' : 'worker',
      state,
      inlineReason,
      queue: queue.length + (inFlight ? 1 : 0),
      ...counts,
      startFailures,
      lastError,
      recentHangs: hangs.map((h) => ({ ...h })),
    };
  }

  // Stops the worker and refuses everything waiting (`closed`); later lines are refused too.
  async function close() {
    if (state === 'closed') return;
    state = 'closed';
    clearTimeout(startTimer);
    clearTimeout(restartTimer);
    if (inFlight) {
      clearTimeout(inFlight.timer);
      inFlight.item.resolve(resting('closed'));
      inFlight = null;
    }
    refuseQueued('closed');
    const gen = current;
    current = null;
    if (gen) {
      gen.stopped = true;
      await gen.worker.terminate().catch(() => {});
    }
  }

  if (state === 'starting') spawn();
  return { run, stats, close };
}
