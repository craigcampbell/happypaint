// The automatic reports with budgets (server/autoReports.js), moved unchanged from server/messages.js so room
// chat can share them (chat spec D17, 11 step 3). The friend-message cases of wip/gate, at the module level:
// one report per sender and place a day, an open report grows, budgets per kind with a reserve for strong
// reports, held reports wait and file later, refused lines, forget; plus the label and the fileArgs hook.
// test/messages-routes.test.mjs runs the same rules through the friend-message routes.
//   node --test test/auto-reports.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import * as autoReportsModule from '../server/autoReports.js';
import * as messagesModule from '../server/messages.js';

const { AUTO_REPORT_CAPS, STRONG_REPORT_RESERVE, HELD_REPORT_RETRY_MS, createAutoReports, friendMessageFileArgs } = autoReportsModule;
const DAY = 86_400_000;
const HOUR = 3_600_000;

function fixture({ update = true, ...options } = {}) {
  const clock = { t: 1_795_000_000_000 };
  const reports = [];
  const warnings = [];
  const fileReport = (args) => {
    const report = { id: `rep_${reports.length + 1}`, status: 'open', ts: clock.t, ...args };
    reports.unshift(report);
    return report;
  };
  // server.js updateReport: grow a report that is still open, or answer null.
  const updateReport = (id, mutate) => {
    const report = reports.find((r) => r.id === id);
    if (!report || report.status !== 'open') return null;
    mutate(report);
    return report;
  };
  const auto = createAutoReports({ now: () => clock.t, fileReport, updateReport: update ? updateReport : null, warn: (...args) => warnings.push(args), ...options });
  return { clock, reports, warnings, auto };
}

// A resolved friend thread, the shape server/messages.js resolve() builds.
function thread({ key = 'THREADAA', pid = 'p-alice', other = 'p-bob', name = 'Alice', otherName = 'Bob', stored = [] } = {}) {
  const order = [pid, other].sort();
  const mine = order.indexOf(pid);
  const names = order.map((id) => (id === pid ? name : otherName));
  const parties = order.map((id, i) => ({ key: `pb:${id}`, name: names[i] }));
  const contextLines = (limit) => stored.slice(-limit).map((line) => ({ ...line }));
  return { pid, key, mine, order, names, parties, contextLines };
}
const lines = (n, by = 1, t0 = 1_794_999_000_000) => Array.from({ length: n }, (_, i) => ({ name: by === 0 ? 'Alice' : 'Bob', message: `line ${i}`, ts: t0 + i, by }));

test('server/messages.js imports the moved budgets: the same objects, the same numbers', () => {
  assert.equal(messagesModule.AUTO_REPORT_CAPS, AUTO_REPORT_CAPS);
  assert.equal(messagesModule.STRONG_REPORT_RESERVE, STRONG_REPORT_RESERVE);
  assert.equal(messagesModule.HELD_REPORT_RETRY_MS, HELD_REPORT_RETRY_MS);
  assert.deepEqual(JSON.parse(JSON.stringify(AUTO_REPORT_CAPS)), { blocked: { sender: 4, site: 90 }, alert: { sender: 4, site: 60 }, signals: { sender: 4, site: 20 } });
  assert.deepEqual(JSON.parse(JSON.stringify(STRONG_REPORT_RESERVE)), { blocked: { sender: 4, site: 40 }, alert: { sender: 4, site: 40 } });
  assert.equal(HELD_REPORT_RETRY_MS, 5 * 60_000);
  assert.equal('createAutoReports' in messagesModule, false, 'one copy only');
});

test('a friend-message report is filed exactly as before the move', () => {
  const f = fixture();
  const ctx = thread({ stored: lines(3) });
  const refused = f.auto.refusedLine(ctx, 'send nudes');
  assert.deepEqual(refused, { name: 'Alice', message: 'send nudes', ts: f.clock.t, by: ctx.mine, refused: true });
  assert.equal(f.auto.report(ctx, 'blocked', ['nudes'], true, [refused], true), 'filed');
  assert.equal(f.reports.length, 1);
  const { id, status, ts, ...args } = f.reports[0];
  assert.deepEqual([id, status, ts], ['rep_1', 'open', f.clock.t]);
  assert.deepEqual(args, {
    kind: 'dm', source: 'auto', urgent: true, reporterName: 'auto-mod', reason: 'auto: friend messages, blocked words: nudes',
    chatContext: [...lines(3), refused], dm: { reporter: null, about: ctx.mine, parties: ctx.parties },
  });
  // The report holds copies: a later change to the context does not reach it.
  ctx.parties[0].name = 'changed';
  assert.notEqual(f.reports[0].dm.parties[0].name, 'changed');
  assert.deepEqual(friendMessageFileArgs(ctx, 'blocked', ['x'], false, [], 'r').dm.parties, ctx.parties);
});

test('one blocked-word report per sender and thread a day: the open one grows, a day later a new one files', () => {
  const f = fixture();
  const ctx = thread({ stored: lines(2) });
  assert.equal(f.auto.report(ctx, 'blocked', ['nudes'], true, [f.auto.refusedLine(ctx, 'send nudes')]), 'filed');
  f.clock.t += 60_000;
  assert.equal(f.auto.report(ctx, 'blocked', ['kill yourself', 'nudes'], true, [f.auto.refusedLine(ctx, 'kill yourself')]), 'updated');
  assert.equal(f.reports.length, 1);
  assert.equal(f.reports[0].reason, 'auto: friend messages, blocked words: nudes, kill yourself');
  assert.equal(f.reports[0].chatContext.at(-1).message, 'kill yourself');
  assert.equal(f.reports[0].updatedTs, f.clock.t);
  f.clock.t += DAY;
  assert.equal(f.auto.report(ctx, 'blocked', ['nudes'], true, []), 'filed');
  assert.equal(f.reports.length, 2);
});

test('without updateReport a second report the same day is skipped', () => {
  const f = fixture({ update: false });
  const ctx = thread();
  assert.equal(f.auto.report(ctx, 'alert', ['secrecy ("our secret")'], true), 'filed');
  assert.equal(f.auto.report(ctx, 'alert', ['secrecy ("delete this chat")'], true), 'skipped');
  assert.equal(f.reports.length, 1);
});

test('signals: one report a day that names the latest signal; a closed one is not reopened', () => {
  const f = fixture();
  const ctx = thread();
  assert.equal(f.auto.report(ctx, 'signals', ['rejected swap'], false), 'filed');
  assert.equal(f.reports[0].reason, 'auto: friend messages, repeated contact or concern signals (latest: rejected swap)');
  assert.equal(f.reports[0].urgent, false);
  assert.equal(f.auto.report(ctx, 'signals', ['flagged concern'], false), 'updated');
  assert.equal(f.reports[0].reason, 'auto: friend messages, repeated contact or concern signals (latest: flagged concern)');
  f.reports[0].status = 'resolved';
  assert.equal(f.auto.report(ctx, 'signals', ['flagged contact'], false), 'skipped');
  assert.equal(f.reports.length, 1);
});

test('an alert after its report was closed files a new one; the other member files their own', () => {
  const f = fixture();
  const alice = thread();
  const bob = thread({ pid: 'p-bob', other: 'p-alice', name: 'Bob', otherName: 'Alice' });
  assert.equal(f.auto.report(alice, 'alert', ['secrecy ("our secret")'], true), 'filed');
  assert.equal(f.auto.report(alice, 'alert', ['secrecy ("delete this chat")'], true), 'updated');
  assert.equal(f.reports[0].reason, 'auto: friend messages, safety concern: secrecy ("our secret"); secrecy ("delete this chat")');
  f.reports[0].status = 'resolved';
  assert.equal(f.auto.report(alice, 'alert', ['secrecy ("dont tell")'], true), 'filed');
  assert.equal(f.auto.report(bob, 'alert', ['self-harm (the sender may be at risk) ("want to die")'], true), 'filed');
  assert.equal(f.reports.length, 3);
  assert.equal(f.reports[0].dm.about, bob.mine);
});

test('the first snapshot keeps the newest 20 lines, refused ones included; an open report grows to 100', () => {
  const f = fixture();
  const stored = lines(30);
  const ctx = thread({ stored });
  f.clock.t = 1_795_000_000_000;
  assert.equal(f.auto.report(ctx, 'alert', ['a'], true, [f.auto.refusedLine(ctx, 'refused one')]), 'filed');
  const [report] = f.reports;
  assert.equal(report.chatContext.length, 20);
  assert.deepEqual(report.chatContext.slice(0, 19).map((l) => l.message), stored.slice(-19).map((l) => l.message));
  assert.equal(report.chatContext.at(-1).message, 'refused one');
  // 150 newer lines arrive; the next alert grows the report to its 100-line ceiling.
  stored.push(...lines(150, 0, f.clock.t + 1));
  f.clock.t += 1_000_000;
  assert.equal(f.auto.report(ctx, 'alert', ['b'], true), 'updated');
  assert.equal(report.chatContext.length, 100);
  assert.equal(report.chatContext.at(-1).message, 'line 149');
});

test('budgets: each sender has four reports of a kind an hour; the fifth is held, not dropped, and files later', () => {
  const f = fixture();
  const pid = 'p-groomer';
  for (let i = 0; i < 4; i += 1) assert.equal(f.auto.report(thread({ key: `THREAD0${i}`, pid }), 'alert', [`a${i}`], true), 'filed');
  const fifth = thread({ key: 'THREAD09', pid, stored: lines(2) });
  assert.equal(f.auto.report(fifth, 'alert', ['where they live or go to school ("where do you live")'], true, [], false), 'held');
  assert.deepEqual(f.warnings.at(-1), ['alert', 'sender', 'held']);
  assert.equal(f.auto.held(), 1);
  // Other kinds and other senders are not touched.
  assert.equal(f.auto.report(thread({ key: 'THREAD09', pid }), 'blocked', ['nudes'], true), 'filed');
  assert.equal(f.auto.report(thread({ key: 'THREAD08', pid: 'p-other' }), 'alert', ['x'], true), 'filed');
  assert.equal(f.auto.retry(), 0, 'still within the hour');
  f.clock.t += HOUR;
  assert.equal(f.auto.retry(), 1);
  assert.equal(f.auto.held(), 0);
  assert.equal(f.reports[0].reason, 'auto: friend messages, safety concern: where they live or go to school ("where do you live")');
});

test('budgets: the site-wide valve per kind (signals 20 an hour)', () => {
  const f = fixture();
  for (let i = 0; i < 20; i += 1) assert.equal(f.auto.report(thread({ key: `SIG${i}`, pid: `p-${i}` }), 'signals', ['flagged contact'], false), 'filed');
  assert.equal(f.auto.report(thread({ key: 'SIG99', pid: 'p-99' }), 'signals', ['flagged contact'], false), 'held');
  assert.deepEqual(f.warnings.at(-1), ['signals', 'site', 'held']);
  // Signals never use the room for alerts or blocked words.
  assert.equal(f.auto.report(thread({ key: 'SIG98', pid: 'p-98' }), 'alert', ['x'], true), 'filed');
  assert.equal(f.auto.report(thread({ key: 'SIG97', pid: 'p-97' }), 'blocked', ['y'], true), 'filed');
});

test('budgets: a strong report uses the reserve once the usual budget is full; the reserve has its own valve', () => {
  const f = fixture();
  // Weak alerts from 15 senders fill the site-wide alert budget (60).
  for (let i = 0; i < 60; i += 1) assert.equal(f.auto.report(thread({ key: `W${i}`, pid: `p-weak-${Math.floor(i / 4)}` }), 'alert', ['weak'], true, [], false), 'filed');
  assert.equal(f.auto.report(thread({ key: 'W99', pid: 'p-weak-99' }), 'alert', ['weak'], true, [], false), 'held');
  // A clear one files from the reserve.
  assert.equal(f.auto.report(thread({ key: 'G1', pid: 'p-groomer' }), 'alert', ['home alone or unsupervised ("u home alone")'], true, [], true), 'filed');
  assert.deepEqual(f.warnings.slice(-1)[0], ['alert', 'site', 'reserve']);
  // The reserve itself: 40 site-wide, 4 per sender.
  for (let i = 1; i < 40; i += 1) assert.equal(f.auto.report(thread({ key: `S${i}`, pid: `p-strong-${Math.floor(i / 4)}` }), 'alert', ['strong'], true, [], true), 'filed');
  assert.equal(f.auto.report(thread({ key: 'S99', pid: 'p-strong-99' }), 'alert', ['strong'], true, [], true), 'held');
  assert.deepEqual(f.warnings.at(-1), ['alert', 'reserve site', 'held']);
  assert.equal(f.auto.held(), 2, 'held, never dropped');
});

test('budgets: a child whose own weak alerts used up their four still files a strong one from the reserve', () => {
  const f = fixture();
  const pid = 'p-child';
  for (let i = 0; i < 4; i += 1) assert.equal(f.auto.report(thread({ key: `K${i}`, pid }), 'alert', ['weak'], true, [], false), 'filed');
  assert.equal(f.auto.report(thread({ key: 'K9', pid }), 'alert', ['self-harm (the sender may be at risk) ("i want to hang myself")'], true, [], true), 'filed');
  assert.deepEqual(f.warnings.at(-1), ['alert', 'sender', 'reserve']);
});

test('a held report keeps its refused lines, merges with the next one of its kind, and the thread\'s next report files it', () => {
  const f = fixture();
  const pid = 'p-sender';
  for (let i = 0; i < 4; i += 1) f.auto.report(thread({ key: `B${i}`, pid }), 'blocked', ['w'], true);
  const ctx = thread({ key: 'B9', pid, stored: lines(2) });
  assert.equal(f.auto.report(ctx, 'blocked', ['nudes'], true, [f.auto.refusedLine(ctx, 'send nudes')]), 'held');
  f.clock.t += 30 * 60_000;
  assert.equal(f.auto.report(ctx, 'blocked', ['kill yourself'], true, [f.auto.refusedLine(ctx, 'kill yourself')]), 'held');
  assert.equal(f.auto.held(), 1, 'one held report, merged');
  f.clock.t += 31 * 60_000;
  assert.equal(f.auto.retry('OTHERKEY'), 0, 'retry(key) only files that thread');
  assert.equal(f.auto.retry('B9'), 1);
  const [late] = f.reports;
  assert.equal(late.reason, 'auto: friend messages, blocked words: nudes, kill yourself');
  assert.deepEqual(late.chatContext.filter((l) => l.refused).map((l) => l.message), ['send nudes', 'kill yourself']);
});

test('refused lines: the last three a sender and thread, for a day', () => {
  const f = fixture();
  const ctx = thread();
  for (const text of ['one', 'two', 'three', 'four']) { f.auto.remember(ctx, text); f.clock.t += 1_000; }
  assert.deepEqual(f.auto.refusedLines(ctx).map((l) => [l.message, l.refused, l.name]), [['two', true, 'Alice'], ['three', true, 'Alice'], ['four', true, 'Alice']]);
  assert.deepEqual(f.auto.refusedLines(thread({ key: 'ELSEWHERE' })), []);
  f.clock.t += DAY;
  assert.deepEqual(f.auto.refusedLines(ctx), []);
});

test('forget: an erased account loses its stamps and refused lines, and its name leaves held reports', () => {
  const f = fixture();
  const pid = 'p-erased';
  for (let i = 0; i < 4; i += 1) f.auto.report(thread({ key: `E${i}`, pid }), 'alert', ['a'], true);
  const ctx = thread({ key: 'E9', pid, name: 'Erin' });
  f.auto.remember(ctx, 'refused text');
  assert.equal(f.auto.report(ctx, 'alert', ['b'], true, [f.auto.refusedLine(ctx, 'held line')]), 'held');
  f.auto.forget(pid);
  assert.deepEqual(f.auto.refusedLines(ctx), []);
  f.clock.t += HOUR;
  assert.equal(f.auto.retry(), 1, 'the held report still files');
  const [filed] = f.reports;
  assert.equal(filed.dm.parties[ctx.mine].name, '[deleted account]');
  assert.equal(filed.dm.parties[ctx.mine].key, null);
  assert.equal(filed.chatContext.find((l) => l.message === 'held line').name, '[deleted account]');
  // Its stamps are gone, so the next alert in a thread it already reported files a new report.
  assert.equal(f.auto.report(thread({ key: 'E0', pid }), 'alert', ['c'], true), 'filed');
});

test('the label names the source in reasons and logs; fileArgs builds the report for another caller', (t) => {
  const calls = [];
  const fileArgs = (ctx, kind, parts, urgent, snapshot, reason) => {
    calls.push({ ctx, kind, parts, urgent, snapshot, reason });
    return { kind: 'chat', source: 'auto', urgent, reporterName: 'auto-mod', reason, chatContext: snapshot, room: ctx.key, chat: { sender: { key: ctx.parties[ctx.mine].key, name: ctx.names[ctx.mine] } } };
  };
  const f = fixture({ label: 'room chat', fileArgs });
  const room = { pid: 'dev:abc', key: 'ROOMAA', mine: 0, order: ['dev:abc'], names: ['Sam'], parties: [{ key: 'dev:abc', name: 'Sam' }], contextLines: (limit) => lines(5).slice(-limit) };
  assert.equal(f.auto.report(room, 'blocked', ['slur'], true, [f.auto.refusedLine(room, 'the refused line')], true), 'filed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reason, 'auto: room chat, blocked words: slur');
  assert.equal(calls[0].snapshot.length, 6);
  assert.equal(calls[0].snapshot.at(-1).message, 'the refused line');
  assert.deepEqual(f.reports[0].chat, { sender: { key: 'dev:abc', name: 'Sam' } });
  assert.equal(f.reports[0].kind, 'chat');
  assert.equal(f.reports[0].room, 'ROOMAA');
  assert.equal(f.auto.report(room, 'blocked', ['other'], true), 'updated');
  assert.equal(f.reports[0].reason, 'auto: room chat, blocked words: slur, other');
  // A refusal by the AI check is named as such, not as blocked words, alone or next to the filter's words.
  const other = { ...room, pid: 'dev:xyz', parties: [{ key: 'dev:xyz', name: 'Ola' }], names: ['Ola'], order: ['dev:xyz'] };
  assert.equal(f.auto.report(other, 'blocked', ['AI check: hate'], true), 'filed');
  assert.equal(calls.at(-1).reason, 'auto: room chat, AI check: hate');
  assert.equal(f.auto.report(other, 'blocked', ['slur'], true), 'updated');
  assert.equal(f.reports.find((r) => r.chat.sender.key === 'dev:xyz').reason, 'auto: room chat, blocked words: slur; AI check: hate');
  // A fileReport that throws: 'failed', and the log names the caller, never the text.
  const errors = t.mock.method(console, 'error', () => {});
  const broken = createAutoReports({ now: Date.now, fileReport: () => { throw new Error('disk full'); }, updateReport: null, warn: () => {}, label: 'room chat', fileArgs });
  assert.equal(broken.report(room, 'alert', ['x'], true, [broken.refusedLine(room, 'secret words')]), 'failed');
  assert.equal(errors.mock.calls.length, 1);
  assert.match(String(errors.mock.calls[0].arguments[0]), /\(room chat\)/);
  assert.doesNotMatch(String(errors.mock.calls[0].arguments[0]), /secret words/);
});
