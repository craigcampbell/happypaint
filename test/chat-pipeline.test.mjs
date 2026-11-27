// The room chat pipeline (server/chatPipeline.js, server/chatCoolOffs.js; chat spec 5.2, 10.1): per-sender order,
// the in-flight caps, hand-backs, dropped senders, the strict-filter fallback, the cool-offs before the gate, and the
// Draw & Guess intercept that never waits behind a held line. No server, no network: a fake gate and a fake check.
//   node --test test/chat-pipeline.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatGate } from '../server/chatGate.js';
import { gateChatLine } from '../server/chatGateWorker.js';
import {
  CHAT_COOL_OFF_LONG_MS, CHAT_COOL_OFF_MS, CHAT_COOL_OFF_WINDOW_MS, createChatCoolOffs,
} from '../server/chatCoolOffs.js';
import {
  CHAT_PRE_GATE, chatAuthorKey, chatGateInput, chatMentionNames, chatRefusalCategory, createChatPipeline, createOrderedRelease,
  maskPrivateCodes, redactRoomChatAuthor,
} from '../server/chatPipeline.js';

const FIXTURE = new URL('./fixtures/chatGateTestWorker.mjs', import.meta.url);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(check, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(5);
  }
}
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

// A gate that answers with the real (inline) gate, after `delay(text)` ms, and counts its calls.
function fakeGate({ delay = () => 0, resting = () => null } = {}) {
  const gate = {
    calls: [],
    run({ text, forGate, forCount, keys }) {
      gate.calls.push({ text, forGate, keys });
      gate.counts = [...(gate.counts || []), forCount];
      const why = resting(text);
      if (why) return Promise.resolve({ resting: true, why });
      const out = gateChatLine({ text, forGate, forCount });
      return sleep(delay(text)).then(() => out);
    },
  };
  return gate;
}

// A pipeline over fake hooks: every settle, delivery and side effect is recorded.
function harness({ gate = fakeGate(), coolOffs = null, check = null, publicRoom = true, round = false, intercept = () => null, deliver = null, rateOk, maskPublic = (text) => text } = {}) {
  const log = { settled: [], delivered: [], refused: [], coolOffs: [], intercepts: [] };
  const hooks = {
    senderKeys: (user) => (user.profileId ? [`pb:${user.profileId}`] : user.deviceKey ? [`dev:${user.deviceKey}`] : [`ip:${user.ip}`]),
    roomNames: (room) => room.names || [],
    isPublic: () => publicRoom,
    maskPublic,
    liveRound: () => round,
    intercept: (msg, text) => { log.intercepts.push(text); return intercept(msg, text); },
    flood: () => true,
    check,
    deliver: deliver || ((msg, text, outcome) => {
      const entry = { id: log.delivered.length + 1, message: text, user: msg.user.name };
      log.delivered.push({ text, outcome, user: msg.user.name, clientId: msg.clientId });
      return { entry, sender: msg.user };
    }),
    settle: (msg, outcome, reason = null, msgId = null) => log.settled.push({ clientId: msg.clientId, outcome, reason, msgId }),
    refused: (msg, outcome) => log.refused.push({ clientId: msg.clientId, ...outcome }),
    coolOffStarted: (msg, started, reason) => log.coolOffs.push({ reason, ms: started.ms }),
  };
  const pipeline = createChatPipeline({ gate, coolOffs, hooks, rateOk, log: { error: () => {} } });
  return { pipeline, log, gate };
}
let ids = 0;
const user = (over = {}) => ({ id: `u${(ids += 1)}`, name: over.name || 'Sam', ip: '10.0.0.1', profileId: null, deviceKey: `dev${ids}`, ...over });
const room = (over = {}) => ({ code: 'ROOM', names: [], ...over });
const FILTERS = Object.freeze({ mode: 'filters', reason: 'not_configured' });
const CHECKED = Object.freeze({ mode: 'checked', reason: null });
const msgOf = (r, u, text, n, state = FILTERS, extra = {}) => ({ room: r, roomId: r.code, user: u, clientId: `${String(n).padStart(16, '0')}`, text, data: {}, state, cleanDoodle: null, ...extra });

test('ordered release: a fast later item waits for a slow earlier one, and the queue empties', async () => {
  const order = createOrderedRelease();
  const released = [];
  const gates = [deferred(), deferred(), deferred()];
  for (let i = 0; i < 3; i += 1) assert.equal(order.add('k', 3, () => gates[i].promise, (o) => released.push(o.n)), true);
  assert.equal(order.add('k', 3, () => ({}), () => {}), false, 'a fourth is busy');
  gates[2].resolve({ n: 2 });
  gates[1].resolve({ n: 1 });
  await sleep(5);
  assert.deepEqual(released, []);
  gates[0].resolve({ n: 0 });
  await until(() => released.length === 3);
  assert.deepEqual(released, [0, 1, 2]);
  assert.equal(order.senders(), 0);
});

test('per-sender order holds under random gate completion order, across many senders', async () => {
  const gate = fakeGate({ delay: () => Math.floor(Math.random() * 25) });
  const { pipeline, log } = harness({ gate, rateOk: () => true });
  const r = room();
  const senders = Array.from({ length: 6 }, () => user());
  let n = 0;
  for (let round = 0; round < 3; round += 1) {
    for (const u of senders) for (let i = 0; i < 3; i += 1) pipeline.submit(msgOf(r, u, `${u.id} line ${round}-${i}`, (n += 1)));
    await until(() => log.delivered.length === (round + 1) * 18);
  }
  for (const u of senders) {
    const mine = log.delivered.filter((d) => d.text.startsWith(`${u.id} `)).map((d) => d.text);
    assert.deepEqual(mine, [...mine].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), u.id);
    assert.equal(mine.length, 9);
  }
  assert.equal(log.settled.filter((s) => s.outcome === 'sent').length, 54);
});

test('three in flight per sender, four in a live Draw & Guess round; one more is handed back as busy', async () => {
  for (const round of [false, true]) {
    const hold = deferred();
    const gate = { calls: 0, run: ({ text }) => { gate.calls += 1; return hold.promise.then(() => gateChatLine({ text })); } };
    const { pipeline, log } = harness({ gate, round });
    const r = room();
    const u = user();
    const cap = round ? 4 : 3;
    for (let i = 1; i <= cap + 1; i += 1) pipeline.submit(msgOf(r, u, `hello ${i}`, i));
    assert.deepEqual(log.settled, [{ clientId: msgOf(r, u, '', cap + 1).clientId, outcome: 'given_back', reason: 'busy', msgId: null }]);
    assert.equal(gate.calls, cap);
    hold.resolve();
    await until(() => log.delivered.length === cap);
    // Another sender in the same room is not affected by this one's queue.
    pipeline.submit(msgOf(r, user(), 'me too', 99));
    await until(() => log.delivered.length === cap + 1);
  }
});

test('a handed-back item does not block the later ones, and is never delivered', async () => {
  const check = async (r, u, text) => (text === 'first' ? { givenBack: 'unchecked' } : { verdict: 'ok', category: 'none', model: 'test/model' });
  const { pipeline, log } = harness({ check });
  const r = room();
  const u = user();
  pipeline.submit(msgOf(r, u, 'first', 1, CHECKED));
  pipeline.submit(msgOf(r, u, 'second', 2, CHECKED));
  await until(() => log.settled.length === 2);
  assert.deepEqual(log.settled.map((s) => [s.outcome, s.reason]), [['given_back', 'unchecked'], ['sent', null]]);
  assert.deepEqual(log.delivered.map((d) => d.text), ['second']);
  assert.equal(log.delivered[0].outcome.check.verdict, 'ok');
});

test("a sender who left while held is dropped silently; a sender muted while held is told 'muted'", async () => {
  for (const dropped of ['gone', 'muted']) {
    const { pipeline, log } = harness({ deliver: () => ({ dropped }) });
    pipeline.submit(msgOf(room(), user(), 'hello', 1));
    await sleep(20);
    assert.deepEqual(log.settled, dropped === 'muted' ? [{ clientId: '0000000000000001', outcome: 'refused', reason: 'muted', msgId: null }] : []);
  }
});

test('a fallback result delivers the strict text (mild words masked), even in a private room', async () => {
  const { pipeline, log } = harness({ publicRoom: false, check: async () => ({ fallback: 'budget' }) });
  pipeline.submit(msgOf(room(), user(), 'damn this is hard', 1, CHECKED));
  await until(() => log.delivered.length === 1);
  assert.equal(log.delivered[0].text, '**** this is hard');
  assert.equal(log.delivered[0].outcome.unchecked, 'budget');
  // A spaced-out mild word has no masked form: the strict filters refuse it.
  const second = harness({ publicRoom: false, check: async () => ({ fallback: 'provider' }) });
  second.pipeline.submit(msgOf(room(), user(), 'd a m n', 1, CHECKED));
  await until(() => second.log.settled.length === 1);
  assert.deepEqual(second.log.settled[0], { clientId: '0000000000000001', outcome: 'refused', reason: 'language', msgId: null });
  assert.equal(second.log.delivered.length, 0);
});

test('the strict filters: lines carry the reason the AI never saw them; a doodle with no text skips the gate', async () => {
  const gate = fakeGate();
  const { pipeline, log } = harness({ gate });
  pipeline.submit(msgOf(room(), user(), 'nice dragon', 1));
  pipeline.submit(msgOf(room(), user(), '', 2, FILTERS, { cleanDoodle: 'data:image/png;base64,AAAA' }));
  await until(() => log.delivered.length === 2);
  const typed = log.delivered.find((d) => d.text === 'nice dragon');
  const doodle = log.delivered.find((d) => d.text === '');
  assert.equal(typed.outcome.unchecked, 'not_configured');
  assert.equal(doodle.outcome.unchecked, null);
  assert.equal(gate.calls.length, 1, 'the doodle never reached the gate');
});

test('a gate that cannot answer refuses the line as resting; it is never delivered', async () => {
  const gate = fakeGate({ resting: (text) => (text === 'stuck' ? 'timeout' : null) });
  const { pipeline, log } = harness({ gate });
  const u = user();
  pipeline.submit(msgOf(room(), u, 'stuck', 1));
  pipeline.submit(msgOf(room(), u, 'fine', 2));
  await until(() => log.settled.length === 2);
  assert.deepEqual(log.settled.map((s) => [s.outcome, s.reason]), [['refused', 'resting'], ['sent', null]]);
  assert.deepEqual(log.delivered.map((d) => d.text), ['fine']);
});

test('a cooled-off sender is refused before the gate is called, in the checked and the filters states', async () => {
  for (const state of [FILTERS, CHECKED]) {
    const coolOffs = createChatCoolOffs();
    const gate = fakeGate();
    let checks = 0;
    const { pipeline, log } = harness({ gate, coolOffs, check: async () => { checks += 1; return { verdict: 'ok' }; } });
    const u = user({ profileId: 'acct1', deviceKey: 'devA' });
    coolOffs.start(['pb:acct1'], CHAT_COOL_OFF_LONG_MS, 'long');
    pipeline.submit(msgOf(room(), u, 'hello', 1, state));
    assert.deepEqual(log.settled, [{ clientId: '0000000000000001', outcome: 'refused', reason: 'cooling_off', msgId: null }]);
    await sleep(10);
    assert.equal(gate.calls.length, 0);
    assert.equal(checks, 0);
    // Site-wide: the same account in another room is paused too.
    pipeline.submit(msgOf(room({ code: 'OTHER' }), { ...u, id: 'u-other' }, 'hello again', 2, state));
    assert.equal(log.settled.at(-1).reason, 'cooling_off');
    assert.equal(gate.calls.length, 0);
  }
});

test("after the gate worker hangs on a line, that sender's next message never reaches the gate", async () => {
  const coolOffs = createChatCoolOffs();
  const hangs = [];
  const quiet = { warn: () => {}, log: () => {} };
  const gate = createChatGate({
    workerUrl: FIXTURE, workerData: {}, timeoutMs: 300, log: quiet,
    onHang: (keys, info) => { hangs.push({ keys, info }); coolOffs.start(keys, CHAT_COOL_OFF_MS, 'hang'); },
  });
  const counted = { calls: 0, run(input) { counted.calls += 1; return gate.run(input); } };
  try {
    const { pipeline, log } = harness({ gate: counted, coolOffs });
    const u = user({ deviceKey: 'hanger' });
    pipeline.submit(msgOf(room(), u, '__hang__', 1));
    await until(() => log.settled.length === 1, 10_000);
    assert.deepEqual(log.settled[0], { clientId: '0000000000000001', outcome: 'refused', reason: 'resting', msgId: null });
    assert.deepEqual(hangs.map((h) => h.keys), [['dev:hanger']]);
    assert.equal(hangs[0].info.length, 8);
    assert.equal(counted.calls, 1);
    pipeline.submit(msgOf(room(), u, 'hello', 2));
    assert.equal(log.settled.at(-1).reason, 'cooling_off');
    assert.equal(counted.calls, 1, 'the paused sender never reached the gate again');
    // Someone else is served by the fresh worker.
    pipeline.submit(msgOf(room(), user(), 'hi everyone', 3));
    await until(() => log.delivered.length === 1, 10_000);
    assert.equal(counted.calls, 2);
  } finally {
    await gate.close();
  }
});

test('three gate refusals within 10 minutes start a 10-minute cool-off; the model\'s hate starts 30 minutes', async () => {
  let clock = 1_000_000;
  const now = () => clock;
  const coolOffs = createChatCoolOffs({ now });
  const gate = fakeGate();
  const { pipeline, log } = harness({ gate, coolOffs, rateOk: () => true });
  const u = user({ deviceKey: 'kid' });
  const send = async (text, n, state = FILTERS) => { pipeline.submit(msgOf(room(), u, text, n, state)); await until(() => log.settled.length >= n); };
  await send('add me on snap bob22', 1);
  clock += 4 * 60_000;
  await send('i hope you die', 2);
  assert.equal(coolOffs.coolingOff(['dev:kid']), 0, 'two refusals pause nothing');
  clock += 5 * 60_000; // the third inside ten minutes of the first
  await send('my insta is lily_draws22', 3);
  assert.equal(log.coolOffs.length, 1);
  assert.equal(log.coolOffs[0].ms, CHAT_COOL_OFF_MS);
  assert.equal(coolOffs.coolingOff(['dev:kid']), clock + CHAT_COOL_OFF_MS);
  await send('hello', 4);
  assert.equal(log.settled.at(-1).reason, 'cooling_off');
  assert.equal(gate.calls.length, 3, 'the fourth never reached the gate');
  clock += CHAT_COOL_OFF_MS + 1;
  await send('hello', 5);
  assert.equal(log.settled.at(-1).outcome, 'sent');
  // Spread out over more than ten minutes, three refusals pause nothing.
  const spread = createChatCoolOffs({ now });
  for (let i = 0; i < 3; i += 1) { assert.equal(spread.noteRefusal(['dev:b'], 'language'), null); clock += CHAT_COOL_OFF_WINDOW_MS / 2 + 1; }
  // A refusal by the model for hate pauses for 30 minutes at once; a sender's own limits never count.
  const hateful = harness({ coolOffs, check: async () => ({ verdict: 'refuse', category: 'hate', model: 'test/model' }) });
  const v = user({ deviceKey: 'hater' });
  hateful.pipeline.submit(msgOf(room(), v, 'some words', 1, CHECKED));
  await until(() => hateful.log.settled.length === 1);
  assert.deepEqual(hateful.log.settled[0], { clientId: '0000000000000001', outcome: 'refused', reason: 'hate', msgId: null });
  assert.equal(coolOffs.coolingOff(['dev:hater']), clock + CHAT_COOL_OFF_LONG_MS);
  assert.deepEqual(hateful.log.coolOffs, [{ reason: 'hate', ms: CHAT_COOL_OFF_LONG_MS }]);
  const limits = harness({ coolOffs, check: async () => ({ refused: 'daily_limit' }) });
  const w = user({ deviceKey: 'busy' });
  for (let i = 1; i <= 3; i += 1) limits.pipeline.submit(msgOf(room(), w, `line ${i}`, i, CHECKED));
  await until(() => limits.log.settled.length === 3);
  assert.equal(coolOffs.coolingOff(['dev:busy']), 0);
  assert.ok(limits.log.settled.every((s) => s.reason === 'daily_limit'));
  assert.equal(coolOffs.lift('dev:hater'), true);
  assert.equal(coolOffs.coolingOff(['dev:hater']), 0);
});

test('a bare @word refusal is refused but counts toward no cool-off; real contact details still pause the sender', async () => {
  const coolOffs = createChatCoolOffs({ now: () => 5_000_000 });
  const { pipeline, log } = harness({ coolOffs, rateOk: () => true });
  const u = user({ deviceKey: 'mentioner' });
  let n = 0;
  const send = async (text) => { n += 1; pipeline.submit(msgOf(room(), u, text, n)); await until(() => log.settled.length >= n); return log.settled.at(-1); };
  for (const text of ['@Pip draw a cat', '@zorblax look', '@kittyqueen hi', '@Pip can you draw a dog']) {
    const s = await send(text);
    assert.equal(s.outcome, 'refused', text);
    assert.equal(s.reason, 'contact_details', text);
  }
  assert.equal(log.refused.length, 4, 'the refusal side effects (audit) still run');
  assert.ok(log.refused.every((r) => r.gate?.atOnly === true));
  assert.equal(log.coolOffs.length, 0);
  assert.equal(coolOffs.coolingOff(['dev:mentioner']), 0);
  assert.equal((await send('ok i will draw the sky')).outcome, 'sent');
  for (const text of ['add me on snap bob22', '@lilyxdraws add me', 'text me 555 123 4567']) assert.equal((await send(text)).reason, 'contact_details', text);
  assert.equal(log.coolOffs.length, 1, 'three real contact details pause the sender');
  assert.equal((await send('sorry')).reason, 'cooling_off');
  // The shared rule (Draw Phone guesses and storybook captions use it too).
  assert.equal(chatRefusalCategory({ refused: 'contact_details', by: 'gate', gate: { atOnly: true } }), null);
  assert.equal(chatRefusalCategory({ refused: 'contact_details', by: 'gate', gate: { rule: 'at' } }), 'contact_details');
  assert.equal(chatRefusalCategory({ refused: 'language', by: 'gate', gate: {} }), 'language');
  assert.equal(chatRefusalCategory({ refused: 'resting', by: 'gate' }), null);
  assert.equal(chatRefusalCategory({ refused: 'hate', by: 'check' }), 'hate');
  assert.equal(chatRefusalCategory({ refused: 'daily_limit' }), null);
});

test('mention names: every name the room has seen, and the first word of a multi-word name present now', () => {
  const names = chatMentionNames({ present: ['Crispy Lynx', 'Pip the bot', 'Sam', ' ', null], seen: ['Old Friend', 'Sam', 'Crispy Lynx'] });
  assert.deepEqual([...names].sort(), ['Crispy', 'Crispy Lynx', 'Old Friend', 'Pip', 'Pip the bot', 'Sam']);
  assert.equal(chatGateInput('@Crispy come look', names), 'Crispy come look');
  assert.equal(chatGateInput('@Pip draw a cat', names), 'Pip draw a cat');
  assert.equal(chatGateInput('@Pip the bot hi', names), 'Pip the bot hi');
  assert.equal(chatGateInput('@Old come back', names), '@Old come back', 'someone who left: the whole name only');
  assert.equal(chatGateInput('@Old Friend come back', names), 'Old Friend come back');
  assert.equal(chatGateInput('@Crispy22 hi', names), '@Crispy22 hi', 'a longer word is not the name');
});

test('mention names never take the @ out of an email address or a domain (focus round 2, N1)', () => {
  const names = chatMentionNames({ present: ['Hotmail Kid', 'proton', 'Nova Seal', 'Pip the bot'], seen: [] });
  for (const text of ['write to sam@hotmail.co.uk', 'my mail is lily.parker@hotmail.co.uk', 'write to me at kid@proton.me',
    'mail me lily@nova.ninja', 'sam @hotmail.co.uk', 'sam @proton.me', 'x@Pip', 'a.@Pip', 'sam+@proton']) {
    assert.equal(chatGateInput(text, names), text, text);
  }
  // A mention is still a mention at the start of a word and before punctuation or a space.
  assert.equal(chatGateInput('thanks @Pip.', names), 'thanks Pip.');
  assert.equal(chatGateInput('(@Pip) hi', names), '(Pip) hi');
  assert.equal(chatGateInput("@Pip's cat", names), "Pip's cat");
  assert.equal(chatGateInput('hi @Nova, look', names), 'hi Nova, look');
  // Focus round 5 (orchestrator decision): a name that is an email provider is never a mention; its @ reaches the gate.
  assert.equal(chatGateInput('@Hotmail come look', names), '@Hotmail come look');
  assert.equal(chatGateInput('hi @proton, look', names), 'hi @proton, look');
});

test('mentions are read on the clean text, and a mark, a format character or a domain-shaped name never makes one (focus round 3, F2-1)', async () => {
  const names = chatMentionNames({ present: ['Hotmail Kid', 'Gmail Pal', 'proton', 'hotmail.co.uk', 'proton.me', 'nova.ninja', 'Pip the bot'], seen: [] });
  // An @ glued on its left by a mark, a format character cleaning keeps, or "%" is never a mention.
  for (const text of ['sam\u0301@hotmail', 'bob\u034F@gmail', 'sam\u{E0020}@hotmail', 'kid\u180E@proton', 'kid%@proton', 'sam\u061C@hotmail']) {
    assert.equal(chatGateInput(text, names), text, JSON.stringify(text));
  }
  // A name shaped like a domain is never a mention, whatever is around it.
  for (const text of ['kid @proton.me', 'sam @hotmail.co.uk', 'lily @nova.ninja', '@proton.me hi', 'hi @hotmail.co.uk!']) {
    assert.equal(chatGateInput(text, names), text, text);
  }
  // Focus round 5: a provider's name is never a mention either (an @ in front of it is what the other children read).
  assert.equal(chatGateInput('@Gmail come look', names), '@Gmail come look', 'a provider-shaped name is no mention');
  assert.equal(chatGateInput('@Pip come look', names), 'Pip come look', 'an ordinary name still is');
  // The pipeline cleans first: the gate gets the clean line and a mention reading of that same clean line, so an
  // invisible character or a letter symbol that cleaning removes or folds cannot hide a glued @.
  const gate = fakeGate();
  const { pipeline, log } = harness({ gate });
  const r = room({ names });
  const lines = [
    ['write to sam\u2060@hotmail\u2060.co.uk', 'write to sam@hotmail.co.uk'],
    ['my mail is lily.parker\u200B@hotmail', 'my mail is lily.parker@hotmail'],
    ['write to bo\u24D1@gmail', 'write to bob@gmail'],
    ['write to me at kid\u00AD@proton\u00AD.me', 'write to me at kid@proton.me'],
  ];
  lines.forEach(([text], i) => pipeline.submit(msgOf(r, user(), text, i + 1)));
  await until(() => log.settled.length === lines.length);
  lines.forEach(([, clean], i) => {
    assert.deepEqual({ text: gate.calls[i].text, forGate: gate.calls[i].forGate }, { text: clean, forGate: clean }, clean);
    assert.equal(log.settled[i].reason, 'contact_details', clean);
  });
  assert.equal(log.delivered.length, 0);
  // And a real mention still goes out with its @, judged on the text that is delivered.
  pipeline.submit(msgOf(r, user(), '@Pip\u200B draw a cat', 9));
  await until(() => log.settled.length === lines.length + 1);
  assert.deepEqual(gate.calls.at(-1), { text: '@Pip draw a cat', forGate: 'Pip draw a cat', keys: gate.calls.at(-1).keys });
  assert.equal(log.delivered[0]?.text, '@Pip draw a cat');
});

test('the AI check reads the clean text the room would receive (focus round 3, F2-1)', async () => {
  const seen = [];
  const check = async (r, u, text) => { seen.push(text); return { verdict: 'ok', category: 'none' }; };
  const { pipeline, log } = harness({ check, publicRoom: false });
  pipeline.submit(msgOf(room(), user(), 'look\u200B at  my\u2060 dra\u24D6on', 1, CHECKED));
  await until(() => log.settled.length === 1);
  assert.deepEqual(seen, ['look at my dragon']);
  assert.equal(log.delivered[0]?.text, 'look at my dragon');
});

test("a correct Draw & Guess guess is scored while the sender's earlier wrong guess is still being checked", async () => {
  const held = deferred();
  const scored = [];
  const check = (r, u, text) => (text === 'is it a horse' ? held.promise : Promise.resolve({ verdict: 'ok', category: 'none' }));
  const intercept = (msg, text) => {
    if (text === 'dragon') { scored.push(Date.now()); return 'correct'; }
    return null;
  };
  const { pipeline, log } = harness({ check, intercept, round: true });
  const u = user();
  pipeline.submit(msgOf(room(), u, 'is it a horse', 1, CHECKED));
  pipeline.submit(msgOf(room(), u, 'dragon', 2, CHECKED));
  await until(() => scored.length === 1);
  assert.deepEqual(log.settled, [], 'both still settle in order');
  held.resolve({ verdict: 'ok', category: 'none' });
  await until(() => log.settled.length === 2);
  assert.deepEqual(log.settled.map((s) => s.outcome), ['sent', 'sent']);
  assert.equal(log.settled[1].msgId, null, 'the guess is never shown');
  assert.deepEqual(log.delivered.map((d) => d.text), ['is it a horse']);
});

test('the pre-gate limiter refuses as slow_down before anything async', () => {
  const calls = [];
  const rateOk = (key, max, windowMs) => { calls.push([key.split(':')[0], max, windowMs]); return !key.startsWith('chatpre-ip:'); };
  const gate = fakeGate();
  const { pipeline, log } = harness({ gate, rateOk });
  pipeline.submit(msgOf(room(), user(), 'hello', 1));
  assert.deepEqual(log.settled, [{ clientId: '0000000000000001', outcome: 'refused', reason: 'slow_down', msgId: null }]);
  assert.deepEqual(calls, [['chatpre', CHAT_PRE_GATE.sender.max, 10_000], ['chatpre-ip', CHAT_PRE_GATE.ip.max, 10_000]]);
  assert.equal(gate.calls.length, 0);
  assert.equal(CHAT_PRE_GATE.sender.max, 30);
  assert.equal(CHAT_PRE_GATE.ip.max, 150);
});

test('cool-off keys: a pause on any key pauses the sender; lift and scrub; the store stays bounded', () => {
  let clock = 0;
  const offs = createChatCoolOffs({ now: () => clock, max: 3 });
  assert.equal(offs.start(['pb:a', 'dev:x'], 1000), 1000);
  assert.equal(offs.coolingOff(['dev:x']), 1000);
  assert.equal(offs.coolingOff(['pb:a', 'ip:1.2.3.4']), 1000);
  assert.equal(offs.coolingOff(['nonsense', '']), 0);
  assert.equal(offs.start(['dev:x'], 10), 1000, 'never shortens a longer pause');
  assert.equal(offs.scrub(['pb:a']), 1);
  assert.equal(offs.coolingOff(['pb:a']), 0);
  for (const key of ['dev:1', 'dev:2', 'dev:3', 'dev:4']) offs.start([key], 50);
  assert.ok(offs.stats().active <= 3);
  clock = 2000;
  assert.equal(offs.coolingOff(['dev:x']), 0, 'time lifts it');
});

test('account deletion redacts every line with the author key, live socket or not, its doodle, k and reply quotes', () => {
  const k = chatAuthorKey('kid1');
  const chat = [
    { id: 1, user: { id: 's9', name: 'Kid' }, message: 'hello', ts: 1, k, doodle: 'd1' },
    { id: 2, user: { id: 's2', name: 'Pal' }, message: 'hi kid', ts: 2, k: chatAuthorKey('pal2'), replyTo: { id: 1, name: 'Kid', snippet: 'hello' } },
    { id: 3, user: { id: 's7', name: 'Kid' }, message: 'a guest line from the live socket', ts: 3 },
    { id: 4, user: { id: 's3', name: 'Guest' }, message: 'not mine', ts: 4 },
  ];
  const doodles = [];
  const changed = redactRoomChatAuthor(chat, 'kid1', { sessionIds: new Set(['s7']), onDoodle: (id) => doodles.push(id) });
  assert.equal(changed, 3);
  assert.deepEqual(chat[0], { id: 1, user: { id: 's9', name: '[deleted]' }, message: '[deleted]', ts: 1 });
  assert.deepEqual(chat[1].replyTo, { id: 1, name: '[deleted]', snippet: '[deleted]' });
  assert.equal(chat[1].k, chatAuthorKey('pal2'));
  assert.equal(chat[1].message, 'hi kid');
  assert.equal(chat[2].message, '[deleted]');
  assert.equal(chat[3].message, 'not mine');
  assert.deepEqual(doodles, ['d1']);
  assert.equal(JSON.stringify(chat).includes(k), false);
  // Idempotent; a missing buffer or profile id changes nothing.
  assert.equal(redactRoomChatAuthor(chat, 'kid1', { sessionIds: new Set(['s7']) }), 0);
  assert.equal(redactRoomChatAuthor(undefined, 'kid1'), 0);
  assert.equal(redactRoomChatAuthor([{ id: 9, user: { id: 'x', name: 'A' }, message: 'm' }], null), 0);
});

test('a correct guess typed in capitals is scored in a public room before the code mask, in both states', async () => {
  for (const state of [FILTERS, CHECKED]) {
    const checked = [];
    const check = (r, u, text) => { checked.push(text); return Promise.resolve({ verdict: 'ok', category: 'none' }); };
    const intercept = (msg, text) => (text.toLowerCase() === 'banana' ? 'correct' : null);
    const { pipeline, log } = harness({ check, intercept, round: true, maskPublic: (text) => maskPrivateCodes(text, new Set(['KTZ7QP'])) });
    const u = user();
    pipeline.submit(msgOf(room(), u, 'BANANA', 1, state));
    pipeline.submit(msgOf(room(), u, 'come to ktz7qp', 2, state));
    await until(() => log.settled.length === 2);
    assert.deepEqual(log.intercepts, ['BANANA', 'come to ktz7qp'], state.mode);
    assert.equal(log.settled[0].msgId, null, 'the guess is swallowed, never shown');
    assert.deepEqual(checked, state === CHECKED ? ['come to ktz7qp'] : [], 'no check is spent on a correct guess');
    // What is delivered still goes through the public masks.
    assert.equal(log.delivered.length, 1);
    assert.equal(log.delivered[0].text, 'come to ******');
  }
});
