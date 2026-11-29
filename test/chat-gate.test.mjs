// The room-chat gate off the main thread (server/chatGate.js, server/chatGateWorker.js; chat spec 5.3, D8):
// the worker gives the inline gate's verdicts, returns both texts, and the pool survives hangs, crashes, a full
// queue and a worker that cannot start, without ever delivering a line ungated.
//   node --test test/chat-gate.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createChatGate } from '../server/chatGate.js';
import { gateChatLine, maskMessage } from '../server/chatGateWorker.js';
import { gateMessage } from '../server/messageGate.js';
import { scan } from '../server/moderation/textFilter.js';
import { mustAlert, mustDeliverQuietly, mustFlag, mustRefuse } from './fixtures/message-gate-corpus.mjs';

const FIXTURE = new URL('./fixtures/chatGateTestWorker.mjs', import.meta.url);
const CORPUS = [...mustRefuse, ...mustAlert, ...mustDeliverQuietly, ...mustFlag];
// Must-refuse corpus lines whose only contact-like part is a bare @word (see the atOnly test below).
const AT_ONLY_IN_CORPUS = [];
const quietLog = () => {
  const lines = [];
  return { lines, warn: (line) => lines.push(line), log: (line) => lines.push(line) };
};
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(check, ms = 5_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(10);
  }
}
// The same mask as server.js and test/message-gate.test.mjs.
const serverMask = (message) => message.split(/(\s+)/).map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok)).join('');

test("the worker's copy of the room-chat mask is server.js's maskMessage", () => {
  const body = (source) => {
    const start = source.indexOf('function maskMessage(message) {');
    assert.ok(start >= 0, 'maskMessage not found');
    return source.slice(start, source.indexOf('\n}', start) + 2).replace(/\s+/g, ' ');
  };
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('../server/chatGateWorker.js', import.meta.url), 'utf8');
  assert.equal(body(worker), body(server));
  for (const line of ['damn this is hard', 'that is crap lol', 'a nice dragon', '']) assert.equal(maskMessage(line), serverMask(line));
});

test('the shipped settings run the gate: docker-compose.yml and .env.example default CHAT_GATE_ENABLED to true', () => {
  // Without the AI check's key, production then runs the strict filters, never the old word filter (focus round 1, D5).
  const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(compose, /^\s+- CHAT_GATE_ENABLED=\$\{CHAT_GATE_ENABLED:-true\}$/m);
  assert.match(example, /^CHAT_GATE_ENABLED=true$/m);
  const settings = (compose + example).split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  assert.doesNotMatch(settings, /CHAT_GATE_ENABLED(?:=|:-)false\b/);
});

test('worker and inline modes give identical answers on the whole corpus, and the verdicts are the gate\'s', async () => {
  const pool = createChatGate({ queueCap: 10_000, log: quietLog() });
  try {
    const answers = await Promise.all(CORPUS.map((text) => pool.run({ text })));
    let refused = 0;
    const atOnlyLines = [];
    CORPUS.forEach((text, i) => {
      const inline = gateChatLine({ text });
      assert.deepEqual(answers[i], { verdict: inline.verdict, masked: inline.masked, clean: inline.clean }, text);
      // The room-chat worker adds only `atOnly` (a bare @word refusal) to the gate's verdict.
      const { atOnly, ...gated } = answers[i].verdict;
      assert.deepEqual(gated, gateMessage(text, { maskMessage: serverMask }), text);
      if (atOnly !== undefined) atOnlyLines.push(text);
      if (!answers[i].verdict.ok) refused += 1;
    });
    assert.equal(refused, mustRefuse.length);
    // Every must-refuse line is still refused. The ones refused only for a bare @word (which count toward no
    // cool-off) are listed here, so a change in that set shows up in review.
    assert.deepEqual(atOnlyLines, AT_ONLY_IN_CORPUS);
    assert.equal(pool.stats().served, CORPUS.length);
    assert.equal(pool.stats().mode, 'worker');
  } finally {
    await pool.close();
  }
});

test('the worker returns both the masked and the clean text', async () => {
  const pool = createChatGate({ log: quietLog() });
  try {
    const mild = await pool.run({ text: '  damn   this is hard ' });
    assert.equal(mild.verdict.ok, true);
    assert.equal(mild.clean, 'damn this is hard');
    assert.equal(mild.masked, '**** this is hard');
    assert.equal(mild.verdict.masked, true);

    const plain = await pool.run({ text: 'look at my dragon' });
    assert.equal(plain.masked, 'look at my dragon');
    assert.equal(plain.clean, 'look at my dragon');

    // A spaced-out mild word: refused by the gate (report: false), and the clean text is still there for the
    // pipeline's private-room rule while the AI check runs.
    const spaced = await pool.run({ text: 'd a m n' });
    assert.equal(spaced.verdict.ok, false);
    assert.equal(spaced.verdict.error, 'language');
    assert.equal(spaced.verdict.report, false);
    assert.equal(spaced.masked, null);
    assert.equal(spaced.clean, 'd a m n');

    const contact = await pool.run({ text: 'add me on snap bob22' });
    assert.equal(contact.verdict.ok, false);
    assert.equal(contact.verdict.error, 'contact_details');
    assert.equal(contact.masked, null);
  } finally {
    await pool.close();
  }
});

test('a mention-aware reading is gated, and the delivered texts keep the @', async () => {
  const pool = createChatGate({ log: quietLog() });
  try {
    // Unadapted, an @name is read as an @handle.
    assert.equal((await pool.run({ text: '@sam come look' })).verdict.error, 'contact_details');
    const mention = await pool.run({ text: '@sam come look', forGate: 'sam come look' });
    assert.equal(mention.verdict.ok, true);
    assert.equal(mention.masked, '@sam come look');
    assert.equal(mention.clean, '@sam come look');
    const masked = await pool.run({ text: '@sam damn  look', forGate: 'sam damn  look' });
    assert.equal(masked.masked, '@sam **** look');
    assert.equal(masked.clean, '@sam damn look');
    for (const [text, forGate] of [['@sam come look', 'sam come look'], ['@sam damn look', 'sam damn look'], ['@lilyxdraws hi', '@lilyxdraws hi']]) {
      assert.deepEqual(await pool.run({ text, forGate }), gateChatLine({ text, forGate }), text);
    }
    assert.equal((await pool.run({ text: '@lilyxdraws hi' })).verdict.error, 'contact_details');
  } finally {
    await pool.close();
  }
});

test('a bare @word refusal (the `at` rule, nothing else contact-like) is marked atOnly; other contact details are not', () => {
  // Refused all the same (the room does not know these names), but the pipeline counts them toward nothing.
  for (const text of ['@Pip can you draw a cat', '@zorblax look', 'hi @kittyqueen draw with me', '@Pip the bot hi', '@Crispy come look',
    '@zorblax look at this', '@Fernando hi', '@lilyxdraws', '@Fernando lets play tag', '@zorblax look at my dragon',
    // Focus round 3 (F2-3): the contact words of N2 in their ordinary sense count toward nothing.
    '@Sam follow the arrow to the castle', '@Ava ping pong?', '@Ivy look it up in the book', '@Leo thats me in the corner',
    '@Ruby its me lol', '@Zoe whos following', '@Leo i am following you', '@Ava my tag is purple', '@Ruby your tag',
    '@Noah lets play tag', '@Sam follow the path', '@Eli ping pong is fun', '@Mia look it up later',
    // Focus round 4 (R3-6): "the gram" in its ordinary sense, and a symbol after the @ of a bare @word.
    '@Mia the gram cracker', '@Mia my gram made cookies', '@~zorblax look']) {
    const { verdict } = gateChatLine({ text });
    assert.equal(verdict.error, 'contact_details', text);
    assert.equal(verdict.rule, 'at', text);
    assert.equal(verdict.atOnly, true, text);
  }
  // An @word with a contact detail or contact talk, an email shape, an account-shaped @word, an app name, an alert
  // phrase or a concern signal: not atOnly, so it counts as every contact refusal did.
  for (const text of ['@lilyxdraws add me', '@sam my snap is lily_draws22', 'email me bob@gmail.com', 'bob@gmail',
    '@bobdraws22', '@sam text me 555 123 4567', '@bob are you home alone', '@bob add me on insta', '@bob bit.ly/abc',
    '@lily_draws22 hi', '@sam22 your turn', '@bob.art hi', '@tiktokstar follow me', '@insta hi', '@lily dm me',
    '@lily how old are you',
    // Focus round 2 (N2): handle talk without "me" after the verb, and a hyphen in the @word.
    '@lilyxdraws dms open', '@lilyxdraws dm', '@lilyxdraws follow', 'my tag is @lilyxdraws', '@lilyxdraws on the gram',
    '@lilyxdraws ping me', '@lilyxdraws look it up', '@lilyxdraws chat me there', '@lilyxdraws is me', "@lilyxdraws that's me",
    'my at is @lilyxdraws', '@lilyxdraws tag me', '@lily-draws hi',
    // Focus round 3 (F2-3): the same words in a contact sense still count: right after the @word at the line's end,
    // followed by me, us or my, "dms", "on the gram", "is me" or "look it up" ending the line, a tag that names the @word.
    '@x follow me', '@x dms open', '@Noah follow', '@Mia ping', '@Mia is me', '@Max that is me', '@Ivy chat me',
    '@Max chat with me', '@Zoe tag me in next round', '@Sam the dms', '@lilyxdraws follow!!', '@lilyxdraws dm open',
    'your tag: @lilyxdraws', 'my tag = @lilyxdraws', '@lilyxdraws follow us', '@lilyxdraws ping my alt',
    // Focus round 4 (R3-6): follow, dm or ping with only pls, plz, ok or 4 after it, or "4" and a word, still count.
    '@lilyxdraws follow pls', '@lilyxdraws follow plz', '@lilyxdraws follow ok?', '@lilyxdraws dm 4 collab',
    '@lilyxdraws ping pls', '@lilyxdraws dm plz ok', '@lilyxdraws the gram', '@lilyxdraws on my gram',
    // and an email glued with a symbol: "lily~@mac" is an email, never a mention.
    'write lily~@mac', "lily'@proton"]) {
    const { verdict } = gateChatLine({ text });
    assert.equal(verdict.ok, false, text);
    assert.equal(verdict.atOnly, undefined, text);
  }
  // A mention the room knows (forGate without the @) and an ordinary line are delivered without it.
  assert.equal(gateChatLine({ text: '@Pip draw a cat', forGate: 'Pip draw a cat' }).verdict.atOnly, undefined);
  assert.equal(gateChatLine({ text: 'hi everyone' }).verdict.atOnly, undefined);
});

test('with mentions, the gate also judges the delivered text itself, with every rule but the @handle one (focus round 3, F2-1)', () => {
  // A mention reading that dropped an @ it should not have (here, the @ of an email) cannot get the line through: the
  // delivered text is read too, and its glued @ is an email.
  for (const [text, forGate] of [['write to sam@hotmail.co.uk', 'write to samhotmail.co.uk'], ['kid@proton.me', 'kidproton.me'],
    ['lily @nova.ninja', 'lily nova.ninja'], ['kid @proton.me', 'kid proton.me'], ['sam @hotmail', 'sam hotmail']]) {
    const out = gateChatLine({ text, forGate });
    assert.equal(out.verdict.ok, false, text);
    assert.equal(out.verdict.error, 'contact_details', text);
    assert.equal(out.masked, null, text);
  }
  // A refusal that only the delivered text's @ signs cause is still refused, and is not counted (atOnly) when the rest of
  // the line, without the mentions, is no contact talk (focus round 4, R3-1): "@Hotmail come look" and "sam @hotmail" as
  // a mention of someone here. With nobody of that name here an email provider after an @ counts, as "@gmail" always did
  // (focus round 7, FV6-6). "my mail is lily @hotmail" asks to be mailed; an @ dropped before an address-shaped word ("kid
  // @proton.me": chatGateInput never does that) counts as without it.
  const alone = (text) => gateChatLine({ text }).verdict.atOnly;
  for (const [text, forGate] of [['@Hotmail come look', 'Hotmail come look'], ['sam @hotmail', 'sam hotmail']]) {
    assert.equal(gateChatLine({ text, forGate }).verdict.atOnly, true, text);
    assert.equal(alone(text), undefined, text);
  }
  for (const [text, forGate] of [['my mail is lily @hotmail', 'my mail is lily hotmail'], ['kid @proton.me', 'kid proton.me']]) {
    assert.equal(gateChatLine({ text, forGate }).verdict.atOnly, alone(text), text);
  }
  assert.equal(alone('my mail is lily @hotmail'), undefined);
  // R3-1: a friend here named "Gmail Pal" can be @mentioned without pausing the sender. "gmail" is a handle-talk word,
  // so with nobody of that name here the line counts; as a mention it is refused (an email provider after an @, which
  // is what the other children would read) but not counted, unless the rest of the line asks to be mailed or added.
  for (const [text, forGate] of [['@Gmail come look', 'Gmail come look'], ['hi @Gmail Pal :)', 'hi Gmail Pal :)'],
    ['thanks @Gmail!', 'thanks Gmail!'], ['(@Gmail) draw with me', '(Gmail) draw with me']]) {
    const out = gateChatLine({ text, forGate });
    assert.equal(out.verdict.error, 'contact_details', text);
    assert.equal(out.verdict.atOnly, true, text);
    assert.equal(alone(text), undefined, text);
  }
  for (const [text, forGate] of [['@Gmail Pal email me', 'Gmail Pal email me'], ['@Gmail Pal add me on snap', 'Gmail Pal add me on snap'],
    ['my tag is @Gmail', 'my tag is Gmail'], ['lily@Gmail come look', 'lily@Gmail come look']]) {
    assert.equal(gateChatLine({ text, forGate }).verdict.ok, false, text);
    assert.equal(gateChatLine({ text, forGate }).verdict.atOnly, undefined, text);
  }
  // Delivered: the delivered text (with its @), masked, with the signals of both readings.
  const ok = gateChatLine({ text: '@Pip this is damn hard', forGate: 'Pip this is damn hard' });
  assert.equal(ok.verdict.ok, true);
  assert.equal(ok.masked, '@Pip this is **** hard');
  assert.equal(ok.verdict.text, ok.masked);
  const signal = gateChatLine({ text: '@Pip how old are you', forGate: 'Pip how old are you' });
  assert.ok(!signal.verdict.ok || signal.verdict.alert || signal.verdict.flags.includes('concern'), JSON.stringify(signal.verdict));
  // Words are judged on the delivered text: an @ read as an "a" is what the other children see ("@ss" for a "Ss" here).
  assert.equal(gateChatLine({ text: '@ss lol', forGate: 'ss lol' }).masked, '*** lol');
  assert.equal(gateChatLine({ text: 'send nudes @Pip', forGate: 'send nudes Pip' }).verdict.error, 'language');
});

test('a hung line times out as resting, terminates the worker, calls onHang with its keys, and a fresh worker serves the next line within 1 s', async () => {
  const hung = [];
  const log = quietLog();
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: {}, timeoutMs: 300, log, onHang: (keys, info) => hung.push({ keys, info }) });
  try {
    assert.equal((await pool.run({ text: 'warm up' })).verdict.ok, true);
    const hang = pool.run({ text: '__hang__', keys: ['pb:abc123', 'ip:10.0.0.9'] });
    const behind = [pool.run({ text: 'queued one', keys: ['dev:other'] }), pool.run({ text: 'queued two' })];
    assert.deepEqual(await hang, { resting: true, why: 'timeout' });
    assert.deepEqual(await Promise.all(behind), [{ resting: true, why: 'restarting' }, { resting: true, why: 'restarting' }]);
    assert.equal(hung.length, 1);
    assert.deepEqual(hung[0].keys, ['pb:abc123', 'ip:10.0.0.9']);
    assert.equal(hung[0].info.reason, 'timeout');
    assert.equal(hung[0].info.length, 8);
    assert.match(hung[0].info.hash, /^[0-9a-f]{16}$/);

    const t0 = Date.now();
    const next = await pool.run({ text: 'is the new worker up?' });
    assert.equal(next.verdict.ok, true);
    console.log(`# a fresh worker served the next line ${Date.now() - t0} ms after the hang`);
    assert.ok(Date.now() - t0 < 1_000, `served after ${Date.now() - t0} ms`);

    const stats = pool.stats();
    assert.equal(stats.hangs, 1);
    assert.equal(stats.restarts, 1);
    assert.equal(stats.mode, 'worker');
    assert.equal(stats.recentHangs.length, 1);
    assert.deepEqual(Object.keys(stats.recentHangs[0]).sort(), ['hash', 'length', 'ts']);
    assert.ok(!JSON.stringify(stats).includes('__hang__'), 'the text of a hung line is never kept');
    assert.ok(log.lines.some((line) => line.includes('[chat-gate]') && !line.includes('__hang__')));
  } finally {
    await pool.close();
  }
});

test('a hung line from a sender without keys refuses quietly and calls no onHang', async () => {
  const hung = [];
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: {}, timeoutMs: 200, log: quietLog(), onHang: (keys) => hung.push(keys) });
  try {
    assert.deepEqual(await pool.run({ text: '__hang__' }), { resting: true, why: 'timeout' });
    assert.equal(hung.length, 0);
    assert.equal((await pool.run({ text: 'hello again' })).verdict.ok, true);
  } finally {
    await pool.close();
  }
});

test('timeouts never move the gate inline, however many', async () => {
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: {}, timeoutMs: 150, log: quietLog(), onHang: () => {} });
  try {
    for (let i = 0; i < 4; i += 1) {
      assert.deepEqual(await pool.run({ text: '__hang__', keys: [`dev:${i}`] }), { resting: true, why: 'timeout' });
      assert.equal(pool.stats().mode, 'worker');
    }
    assert.equal((await pool.run({ text: 'still a worker' })).verdict.ok, true);
    assert.equal(pool.stats().hangs, 4);
    assert.equal(pool.stats().inlineReason, null);
  } finally {
    await pool.close();
  }
});

test('a crash refuses the line in flight, refuses lines as resting until the restart, then serves again', async () => {
  const log = quietLog();
  const hung = [];
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: {}, backoffMs: [300, 400, 500], log, onHang: (keys) => hung.push(keys) });
  try {
    assert.equal((await pool.run({ text: 'warm up' })).verdict.ok, true);
    assert.deepEqual(await pool.run({ text: '__crash__', keys: ['dev:x'] }), { resting: true, why: 'crashed' });
    assert.deepEqual(await pool.run({ text: 'during the restart' }), { resting: true, why: 'restarting' });
    assert.equal(pool.stats().state, 'waiting');
    await until(() => pool.stats().state === 'ready');
    assert.equal((await pool.run({ text: 'after the restart' })).verdict.ok, true);
    const stats = pool.stats();
    assert.equal(stats.crashes, 1);
    assert.equal(stats.mode, 'worker');
    assert.match(stats.lastError, /exit code 3/);
    assert.equal(hung.length, 0, 'a crash is not a hang');
    assert.ok(log.lines.some((line) => line.includes('restarts in 0.3 s')));
  } finally {
    await pool.close();
  }
});

test('the backoff grows with crashes in a row and resets once a line is served', async () => {
  const log = quietLog();
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: {}, backoffMs: [100, 200, 300], log });
  try {
    await pool.run({ text: 'warm up' });
    await pool.run({ text: '__crash__' });
    await until(() => pool.stats().state === 'ready');
    await pool.run({ text: '__crash__' }); // nothing served in between: the second delay
    await until(() => pool.stats().state === 'ready');
    assert.equal((await pool.run({ text: 'served' })).verdict.ok, true);
    await pool.run({ text: '__crash__' }); // served in between: back to the first delay
    await until(() => pool.stats().state === 'ready');
    const delays = log.lines.filter((line) => line.includes('restarts in')).map((line) => line.match(/restarts in ([\d.]+) s/)[1]);
    assert.deepEqual(delays, ['0.1', '0.2', '0.1']);
  } finally {
    await pool.close();
  }
});

test('the queue cap refuses as resting once it is full', async () => {
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: { slowMs: 300 }, queueCap: 3, log: quietLog() });
  try {
    await pool.run({ text: 'warm up' });
    const slow = pool.run({ text: '__slow__' }); // in the worker
    const queued = [pool.run({ text: 'one' }), pool.run({ text: 'two' }), pool.run({ text: 'three' })];
    assert.deepEqual(await pool.run({ text: 'four' }), { resting: true, why: 'queue_full' });
    assert.equal(pool.stats().queue, 4);
    assert.equal(pool.stats().queueFull, 1);
    assert.equal((await slow).verdict.ok, true);
    for (const answer of await Promise.all(queued)) assert.equal(answer.verdict.ok, true);
  } finally {
    await pool.close();
  }
});

test('three failed starts switch the pool to inline mode for good, with one warning', async () => {
  const log = quietLog();
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: { failStart: true }, backoffMs: [30, 30, 30], log });
  try {
    const early = await pool.run({ text: 'before inline' });
    assert.ok(early.resting || early.verdict, 'answered either way');
    if (early.resting) assert.ok(['restarting'].includes(early.why), early.why);
    await until(() => pool.stats().mode === 'inline');
    const stats = pool.stats();
    assert.equal(stats.inlineReason, 'worker_failed');
    assert.equal(stats.startFailures, 3);
    assert.match(stats.lastError, /fails to start/);
    const answer = await pool.run({ text: 'add me on snap bob22' });
    assert.deepEqual(answer, gateChatLine({ text: 'add me on snap bob22' }));
    assert.equal((await pool.run({ text: 'damn this is hard' })).masked, '**** this is hard');
    assert.equal(log.lines.filter((line) => line.includes('runs inline')).length, 1);
    await sleep(100);
    assert.equal(pool.stats().mode, 'inline', 'no further restarts');
  } finally {
    await pool.close();
  }
});

test("mode 'inline' never starts a worker and gives the inline gate's answers", async () => {
  const pool = createChatGate({ mode: 'inline', workerUrl: new URL('file:///nonexistent/chat-gate-worker.mjs'), log: quietLog() });
  try {
    for (const text of ['hello there', 'damn this is hard', 'add me on snap bob22', '']) {
      assert.deepEqual(await pool.run({ text }), gateChatLine({ text }), text);
    }
    assert.equal(pool.stats().mode, 'inline');
    assert.equal(pool.stats().inlineReason, 'configured');
    assert.equal(pool.stats().crashes, 0);
  } finally {
    await pool.close();
  }
});

test('close refuses what is waiting and everything after', async () => {
  const pool = createChatGate({ workerUrl: FIXTURE, workerData: { slowMs: 300 }, log: quietLog() });
  await pool.run({ text: 'warm up' });
  const inFlight = pool.run({ text: '__slow__' });
  const queued = pool.run({ text: 'queued' });
  await pool.close();
  assert.deepEqual(await inFlight, { resting: true, why: 'closed' });
  assert.deepEqual(await queued, { resting: true, why: 'closed' });
  assert.deepEqual(await pool.run({ text: 'after close' }), { resting: true, why: 'closed' });
  assert.equal(pool.stats().mode, 'off');
  await pool.close(); // twice is fine
});

test('odd input never throws and never reaches delivery ungated', async () => {
  const pool = createChatGate({ log: quietLog() });
  try {
    assert.equal((await pool.run({ text: 42 })).verdict.ok, true, 'a number is read as its text');
    // 300 @ signs pass the merged gate (no handle in them), so the AI check is what reads them.
    assert.ok((await pool.run({ text: '@@@@'.repeat(75) })).verdict, 'answered');
    for (const text of [undefined, null, '', '   ', 'x'.repeat(301)]) {
      const answer = await pool.run({ text });
      assert.ok(answer.verdict, String(text));
      assert.equal(answer.verdict.ok, false, String(text));
      assert.equal(answer.masked, null);
    }
    assert.deepEqual(await pool.run(), { verdict: { ok: false, error: 'empty_message' }, masked: null, clean: '' });
  } finally {
    await pool.close();
  }
});
