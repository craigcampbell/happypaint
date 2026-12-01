// Candidate-image chat smoke (never production): a private room, a sender and an observer.
// Checks the chat strip flag, that an ordinary line is delivered, and that an email, a link and a
// phone number are refused and never reach the observer.
// Run it against an image started on a free local port with no keys (docs/OPS.md, "Try a candidate image"):
//   node ops/checks/candidate-chat.mjs http://127.0.0.1:18787
import { randomBytes } from 'node:crypto';
import { Client, sleep, code } from './lib.mjs';
const BASE = process.argv[2];
if (!BASE || /drawesome\.art|:8787|:8931/.test(BASE)) { console.log('FAIL refusing to run against', BASE); process.exit(1); }
let failed = 0;
const check = (ok, what, detail) => { if (!ok) failed += 1; console.log(ok ? 'PASS' : 'FAIL', what, detail === undefined ? '' : JSON.stringify(detail)); };
const room = code('Q');
const a = new Client(BASE, room, { userKey: 'cs' + randomBytes(10).toString('hex'), name: 'sender' });
const b = new Client(BASE, room, { userKey: 'cs' + randomBytes(10).toString('hex'), name: 'observer' });
const ca = await a.connect({ timeoutMs: 10000 });
const cb = await b.connect({ timeoutMs: 10000 });
check(ca?.type === 'connected' && cb?.type === 'connected', 'both joined', [ca?.type, cb?.type]);
check(ca?.chatNotice === 'checked', 'connected.chatNotice is checked (strict filters on)', ca?.chatNotice);
await sleep(800);
const lines = [
  ['hello friends, nice drawing!', true],
  ['write to sam@gmail.com', false],
  ['go to www.example.com/kids', false],
  ['call me 555 123 4567', false],
];
for (const [text, deliver] of lines) {
  const mark = b.messages.length;
  const clientId = randomBytes(8).toString('hex');
  a.ws.send(JSON.stringify({ type: 'chat', message: text, clientId }));
  await sleep(1500);
  const got = b.messages.slice(mark).filter((m) => m.type === 'chat' && !m.system);
  const seen = got.some((m) => typeof m.message === 'string' && m.message === text);
  const leaked = got.some((m) => /gmail|example\.com|555/.test(String(m.message)));
  if (deliver) check(seen, `delivered: ${text}`);
  else check(!seen && !leaked, `refused: ${text}`, got.map((m) => m.message));
}
// Three refusals in ten minutes pause the sender (the cool-off); a fresh painter still chats.
{
  const mark = a.messages.length;
  a.ws.send(JSON.stringify({ type: 'chat', message: 'paused line', clientId: randomBytes(8).toString('hex') }));
  await sleep(1200);
  const paused = a.messages.slice(mark).some((m) => (m.type === 'chat_settled' && m.reason === 'cooling_off') || (m.system && m.personal));
  check(paused, 'sender is cooling off after three refusals');
  const c = new Client(BASE, room, { userKey: 'cs' + randomBytes(10).toString('hex'), name: 'fresh' });
  await c.connect({ timeoutMs: 10000 });
  await sleep(500);
  const mb = b.messages.length;
  c.ws.send(JSON.stringify({ type: 'chat', message: 'the sun is yellow today', clientId: randomBytes(8).toString('hex') }));
  await sleep(1500);
  check(b.messages.slice(mb).some((m) => m.type === 'chat' && m.message === 'the sun is yellow today'), 'a fresh painter is delivered');
  c.ws.close();
}
const settled = a.messages.filter((m) => m.type === 'chat_settled' || m.type === 'chat_blocked').map((m) => [m.type, m.outcome || '', m.reason || '']);
console.log('sender frames', JSON.stringify(settled));
a.ws.close(); b.ws.close();
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
