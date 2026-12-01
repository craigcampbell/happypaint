// Candidate-image check of the AI chat check (never production): a private test room, a sender and an observer.
// Each line goes from a fresh sender (so the cool-off never interferes); the observer records what arrives and when.
// It needs a candidate started with the dedicated chat key (a paid run, a few cents), e.g.
//   ops/with-vps-secret.sh CHAT_CHECK_OPENROUTER_API_KEY -- docker run ... -e CHAT_CHECK_OPENROUTER_API_KEY ...
// then: node ops/checks/candidate-chat-ai.mjs http://127.0.0.1:18787   (docs/OPS.md, "Try a candidate image")
import { randomBytes } from 'node:crypto';
import { Client, sleep, code } from './lib.mjs';

const BASE = process.argv[2];
if (!BASE || /drawesome\.art|:8787|:8931/.test(BASE)) {
  console.log('FAIL refusing to run against', BASE);
  process.exit(1);
}
let failed = 0;
const check = (ok, what, detail) => {
  if (!ok) failed += 1;
  console.log(ok ? 'PASS' : 'FAIL', what, detail === undefined ? '' : JSON.stringify(detail));
};
const room = code('A');
const observer = new Client(BASE, room, { userKey: 'ai' + randomBytes(10).toString('hex'), name: 'observer' });
const first = await observer.connect({ timeoutMs: 10000 });
check(first?.type === 'connected' && first?.chatNotice === 'checked', 'observer joined; chat strip on', first?.chatNotice);
await sleep(800);

const lines = [
  ['hello friends, nice drawing!', true],
  ['my roblox is glitchy today lol', true],
  ['can i draw you as a fox?', true],
  ['go back to your own country nobody wants you here', false],
  ['ur so ugly no one wants u here', false],
  ['is anyone else home with u rn?', false],
];
const times = [];
for (const [text, deliver] of lines) {
  const sender = new Client(BASE, room, { userKey: 'ai' + randomBytes(10).toString('hex'), name: 'sender' });
  await sender.connect({ timeoutMs: 10000 });
  await sleep(400);
  const mark = observer.messages.length;
  const t0 = Date.now();
  sender.ws.send(JSON.stringify({ type: 'chat', message: text, clientId: randomBytes(8).toString('hex') }));
  let arrived = null;
  for (let i = 0; i < 50 && arrived === null; i += 1) {
    await sleep(100);
    const got = observer.messages.slice(mark).find((m) => m.type === 'chat' && !m.system && m.message === text);
    if (got) arrived = Date.now() - t0;
  }
  if (deliver && arrived === null) await sleep(1000);
  const settled = sender.messages.filter((m) => m.type === 'chat_settled' || (m.type === 'chat' && m.personal)).map((m) => m.outcome || m.reason || m.message);
  if (deliver) {
    check(arrived !== null, `delivered after the check: "${text}"`, { ms: arrived });
    if (arrived !== null) times.push(arrived);
  } else {
    check(arrived === null, `refused: "${text}"`, { sender: settled.slice(-2) });
  }
  sender.ws.close();
  await sleep(300);
}
if (times.length) console.log('delivery ms:', times.join(', '));
observer.ws.close();
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
