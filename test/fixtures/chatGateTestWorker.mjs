// A chat-gate worker for test/chat-gate.test.mjs: the real gate (server/chatGateWorker.js), plus three inputs
// that misbehave on purpose, and a start-up failure when workerData.failStart is set.
//   '__hang__'   spins until the pool terminates the worker
//   '__crash__'  ends the worker thread before answering (exit code 3)
//   '__slow__'   answers after workerData.slowMs (default 50 ms) of busy work
import { parentPort, workerData } from 'node:worker_threads';
import { gateChatLine, serve } from '../../server/chatGateWorker.js';

if (workerData?.failStart) throw new Error('fixture: this worker fails to start');

serve(parentPort, (msg) => {
  if (msg.text === '__hang__') for (;;) { /* a slow regular expression, as far as the pool can tell */ }
  if (msg.text === '__crash__') process.exit(3); // in a worker this ends the thread, not the process
  if (msg.text === '__slow__') {
    const until = Date.now() + (workerData?.slowMs ?? 50);
    while (Date.now() < until) { /* busy */ }
  }
  return gateChatLine(msg);
});
