// After-deploy check of the paint bots: one solo practice room (unlisted, made by the
// "Play Messy Bots" endpoint), doodle bots on and home, a short Messy Bots round started and
// stopped, and the page put back. It never touches a community room.
// usage: node ops/checks/live-bots.mjs [BASE]      (default https://drawesome.art)
import { randomBytes } from 'node:crypto';
import { Client, sleep, isBot } from './lib.mjs';

const BASE = (process.argv[2] || 'https://drawesome.art').replace(/\/$/, '');
const userKey = 'smk' + randomBytes(12).toString('hex');
const out = (k, v) => console.log(k, typeof v === 'string' ? v : JSON.stringify(v));
let failed = 0;
const check = (ok, what, detail) => {
  if (!ok) failed += 1;
  out(ok ? 'PASS' : 'FAIL', `${what}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`);
};

const res = await fetch(`${BASE}/api/bots/messy-room`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userKey }) });
const body = await res.json().catch(() => null);
check(res.status === 200 && body && body.code, 'practice room created', { status: res.status });
if (!body || !body.code) process.exit(1);

const c = new Client(BASE, body.code, { userKey, name: 'smoke' });
const first = await c.connect({ timeoutMs: 10000 });
check(first && first.type === 'connected', 'joined the practice room', first && first.type);
await c.waitFor((m) => m.type === 'history', { timeoutMs: 10000, label: 'history' });
const st = await c.waitFor((m) => m.type === 'bots_state', { timeoutMs: 8000, label: 'bots_state' });
check(st.allowed && st.canPlay && !st.resting, 'bots allowed and the game playable', { allowed: st.allowed, canPlay: st.canPlay, resting: st.resting, why: st.why, playWhy: st.playWhy, solo: st.solo });

// Doodle bots on, wait for one bot op, then send them home.
let mark = c.messages.length;
c.bots('doodle_on');
const doodle = await c.waitFor((m) => m.type === 'op' && isBot((m.op && m.op.author) || m.author || m.op?.userId || m.userId), { timeoutMs: 45000, label: 'a doodle op', from: mark }).catch((e) => e);
const dop = doodle instanceof Error ? null : doodle;
check(Boolean(dop), 'a bot doodled', dop ? { author: dop.op?.author || dop.author || dop.op?.userId || dop.userId } : String(doodle));
const health = await (await fetch(`${BASE}/healthz`)).json().catch(() => null);
out('INFO', `/healthz online while the bots paint: ${JSON.stringify(health && health.online)} (bots are never counted as people)`);
const roster = c.last('userList') || c.last('users') || c.last('roster');
if (roster) check(!JSON.stringify(roster).includes('"bot:'), 'no bot in the people list', roster.type);
mark = c.messages.length;
c.bots('home');
const st2 = await c.waitFor((m) => m.type === 'bots_state' && m.doodle === false, { timeoutMs: 8000, label: 'bots sent home', from: mark }).catch((e) => e);
check(!(st2 instanceof Error), 'bots sent home', st2 instanceof Error ? String(st2) : { doodle: st2.doodle });
await sleep(1500);

// A Messy Bots round: start, see a mess op, stop, page put back.
mark = c.messages.length;
c.bots('messy_start');
const playing = await c.waitFor((m) => m.type === 'messy_state' && m.messy && m.messy.phase === 'playing', { timeoutMs: 15000, label: 'round playing', from: mark }).catch((e) => e);
check(!(playing instanceof Error), 'round counted down and started', playing instanceof Error ? String(playing) : playing.messy.phase);
const mess = await c.waitFor((m) => m.type === 'op' && JSON.stringify(m).includes(':messy'), { timeoutMs: 15000, label: 'a mess op', from: mark }).catch((e) => e);
check(!(mess instanceof Error), 'the bots scribbled a mess', mess instanceof Error ? String(mess) : 'ok');
await sleep(2500);
mark = c.messages.length;
c.bots('messy_stop');
const done = await c.waitFor((m) => m.type === 'messy_state' && m.messy && m.messy.phase === 'done', { timeoutMs: 20000, label: 'round done', from: mark }).catch((e) => e);
check(!(done instanceof Error), 'round stopped and finished', done instanceof Error ? String(done) : done.messy.result);
const hist = await c.waitFor((m) => m.type === 'history', { timeoutMs: 30000, label: 'reloaded history', from: mark }).catch((e) => e);
if (!(hist instanceof Error)) {
  const ops = hist.ops || hist.history || [];
  check(!JSON.stringify(ops).match(/:messy/g), 'after the round the stored page holds no mess', { ops: ops.length });
} else check(false, 'reloaded history after the round', String(hist));
await c.close();
console.log(failed ? `FAILED ${failed}` : 'ALL PASS');
process.exit(failed ? 1 : 0);
