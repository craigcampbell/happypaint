// The friend-message store (server/messages.js createMessages): one file per
// pair under DATA_DIR/.messages, an in-memory index, retention and caps.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMessages, MessageError } from '../server/messages.js';

const DAY = 86_400_000;
const A = 'alice-id';
const B = 'bob-id';
const C = 'carol-id';
const KEY = 'FRND2345';

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-messages-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { t: 1_795_000_000_000 };
  const open = (more = {}) => createMessages(dir, { now: () => clock.t, ...options, ...more });
  return { dir, clock, open, store: open(), folder: join(dir, '.messages') };
}
const isCode = (code) => (err) => err instanceof MessageError && err.code === code;

test('append returns the wire message; a repeated clientId adds nothing', (t) => {
  const { store, clock } = fixture(t);
  const sent = store.append(KEY, [B, A], A, { text: 'want to draw?', clientId: '9f1c2e7a4b5d6e7f' });
  assert.deepEqual(sent, { message: { id: 1, mine: true, kind: 'text', text: 'want to draw?', ts: clock.t }, duplicate: false });
  clock.t += 1000;
  const again = store.append(KEY, [A, B], A, { text: 'want to draw?', clientId: '9f1c2e7a4b5d6e7f' });
  assert.deepEqual(again, { message: sent.message, duplicate: true });
  assert.equal(store.read(KEY, [A, B], B).messages.length, 1);
  // An invalid client id is ignored, so the send is a new message.
  assert.equal(store.append(KEY, [A, B], A, { text: 'hi', clientId: 'NOT-HEX' }).message.id, 2);
  assert.equal(store.append(KEY, [A, B], A, { text: 'hi', clientId: 'NOT-HEX' }).message.id, 3);
  const invite = store.append(KEY, [A, B], B, { kind: 'invite' });
  assert.deepEqual(invite.message, { id: 4, mine: true, kind: 'invite', text: '', ts: clock.t });
  assert.equal(store.read(KEY, [A, B], A).messages.at(-1).mine, false);
});

test('unread counts, read after an id, and the read marker', (t) => {
  const { store, folder } = fixture(t);
  store.append(KEY, [A, B], A, { text: 'one' });
  store.append(KEY, [A, B], B, { text: 'two' });
  store.append(KEY, [A, B], B, { text: 'three' });
  assert.equal(store.meta(KEY, A).unread, 2);
  assert.equal(store.meta(KEY, B).unread, 0, 'sending marks your own side read');
  assert.equal(store.meta(KEY, 'stranger'), null);
  assert.equal(store.meta('NONE2345', A), null);
  assert.equal(store.meta(KEY, A, [A, C]), null, 'a pair check refuses a thread of another pair');
  assert.deepEqual(store.meta(KEY, A), { unread: 2, lastTs: store.meta(KEY, B).lastTs, lastMine: false, lastKind: 'text', preview: 'three', seq: 3 });
  assert.equal(store.meta(KEY, B).lastMine, true);

  assert.deepEqual(store.read(KEY, [A, B], A, 1).messages.map((m) => m.text), ['two', 'three']);
  assert.deepEqual(store.read(KEY, [A, B], A, 3), { messages: [], last: 3 });
  assert.deepEqual(store.read(KEY, [A, B], A, 99), { messages: [], last: 3 });
  assert.deepEqual(store.read(KEY, [A, B], A, -4).messages.length, 3, 'a bad after reads from the start');

  assert.equal(store.markRead(KEY, [A, B], A, 2), 1);
  assert.equal(store.markRead(KEY, [A, B], A, 1), 1, 'the marker never moves back');
  assert.equal(store.markRead(KEY, [A, B], A, 500), 0, 'and never past the last id');
  assert.deepEqual(JSON.parse(readFileSync(join(folder, `${KEY}.json`), 'utf8')).read, [3, 3]);
  assert.equal(store.meta(KEY, A).unread, 0);
  assert.equal(store.markRead('NONE2345', [A, B], A, 3), 0);
});

test('files are private, and a new store over the directory rebuilds the same view', (t) => {
  const { store, open, folder } = fixture(t);
  store.append(KEY, [A, B], A, { text: 'hello' });
  store.append(KEY, [A, B], B, { text: 'where do you live', flags: ['concern', 'bogus'] });
  store.append(KEY, [A, B], B, { kind: 'invite' });
  assert.equal(statSync(join(folder, `${KEY}.json`)).mode & 0o777, 0o600);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  const saved = JSON.parse(readFileSync(join(folder, `${KEY}.json`), 'utf8'));
  assert.deepEqual(saved.members, [A, B]);
  assert.deepEqual(saved.read, [1, 3]);
  assert.deepEqual(saved.messages[1].flags, ['concern']);
  assert.equal('text' in saved.messages[2], false);

  const again = open();
  assert.deepEqual(again.meta(KEY, A), store.meta(KEY, A));
  assert.deepEqual(again.meta(KEY, B), store.meta(KEY, B));
  assert.equal(again.meta(KEY, A).lastKind, 'invite');
  assert.equal(again.meta(KEY, A).preview, '');
  assert.equal(again.meta(KEY, B).lastMine, true);
  assert.deepEqual(again.context(KEY, [B, A]), store.context(KEY, [A, B]));
  assert.deepEqual(again.context(KEY, [A, B]).map((m) => m.flags), [[], ['concern'], []]);
  assert.deepEqual(again.context(KEY, [A, B]).map((m) => [m.from, m.kind, m.text]), [[0, 'text', 'hello'], [1, 'text', 'where do you live'], [1, 'invite', '']]);
});

test('a different pair never reads a thread, and replaces a stale one on write', (t) => {
  const { store, open } = fixture(t);
  store.append(KEY, [A, B], A, { text: 'for bob only' });
  assert.deepEqual(store.read(KEY, [A, C], C), { messages: [], last: 0 });
  assert.deepEqual(store.context(KEY, [A, C], 100), []);
  assert.equal(store.append(KEY, [A, C], C, { text: 'new pair' }).message.id, 1);
  assert.deepEqual(store.read(KEY, [A, C], A).messages.map((m) => m.text), ['new pair']);
  assert.deepEqual(open().read(KEY, [A, B], A), { messages: [], last: 0 });
  assert.throws(() => store.append(KEY, [A, B], C, { text: 'not a member' }), isCode('thread_unavailable'));
  assert.throws(() => store.append('../x2345', [A, B], A, { text: 'path' }), isCode('thread_unavailable'));
  assert.throws(() => store.append(KEY, [A, A], A, { text: 'self' }), isCode('thread_unavailable'));
});

test('per-thread cap, retention and the sweep', (t) => {
  const { store, clock, open } = fixture(t, { perThread: 3, retentionMs: DAY });
  for (const text of ['1', '2', '3', '4', '5']) store.append(KEY, [A, B], A, { text });
  assert.deepEqual(store.read(KEY, [A, B], B).messages.map((m) => m.text), ['3', '4', '5']);
  assert.equal(store.meta(KEY, B).seq, 5, 'ids are never reused after trimming');

  // Retention: two old messages, one new one.
  const OLD = 'FRND3456';
  const GONE = 'FRND4567';
  store.append(OLD, [A, C], A, { text: 'old one' });
  store.append(GONE, [B, C], B, { text: 'all old' });
  clock.t += DAY / 2;
  store.append(OLD, [A, C], C, { text: 'newer' });
  clock.t += DAY / 2 + 1;
  // Past retention a message is no longer shown, even before the sweep runs.
  assert.deepEqual(store.read(OLD, [A, C], A).messages.map((m) => m.text), ['newer']);
  const live = open({ perThread: 3, retentionMs: DAY });
  assert.deepEqual(live.sweep(null), { removed: 2, trimmed: 1 }, 'retention only: trims OLD, removes GONE and KEY (all their messages expired)');
  assert.equal(live.meta(GONE, B), null);
  assert.equal(live.meta(KEY, B), null, 'every message in KEY expired too');
  assert.deepEqual(live.read(OLD, [A, C], A).messages.map((m) => m.text), ['newer']);
  assert.deepEqual(live.context(OLD, [A, C], 100).map((m) => m.text), ['newer']);

  // sweep(() => true) keeps live threads, sweep(() => false) deletes them.
  live.append(GONE, [B, C], B, { text: 'again' });
  assert.deepEqual(live.sweep(() => true), { removed: 0, trimmed: 0 });
  const seen = [];
  assert.deepEqual(live.sweep((key, members) => { seen.push([key, members]); return key !== GONE; }), { removed: 1, trimmed: 0 });
  assert.deepEqual(seen.find(([key]) => key === GONE)[1], [B, C]);
  assert.equal(live.meta(GONE, C), null);
  assert.deepEqual(live.sweep(() => { throw new Error('directory gone'); }), { removed: 0, trimmed: 0 }, 'a failing check deletes nothing');
  assert.notEqual(live.meta(OLD, A), null);
  assert.equal(live.stats().threads, 1);
});

test('the site-wide thread cap refuses a new pair only', (t) => {
  const { store } = fixture(t, { maxThreads: 2 });
  store.append('FRND2345', [A, B], A, { text: 'one' });
  store.append('FRND3456', [A, C], A, { text: 'two' });
  assert.throws(() => store.append('FRND4567', [B, C], B, { text: 'three' }), (err) => isCode('messages_full')(err) && err.status === 507);
  assert.equal(store.append('FRND2345', [A, B], B, { text: 'still fine' }).message.id, 2);
});

test('close and scrub delete files, and scrub is idempotent', (t) => {
  const { store, folder } = fixture(t);
  store.append('FRND2345', [A, B], A, { text: 'ab' });
  store.append('FRND3456', [A, C], C, { text: 'ac' });
  store.append('FRND4567', [B, C], B, { text: 'bc' });
  store.close('FRND4567');
  assert.equal(existsSync(join(folder, 'FRND4567.json')), false);
  assert.equal(store.meta('FRND4567', B), null);
  store.close('FRND4567');
  store.close('../../etc');
  assert.equal(store.scrub(A), 2);
  assert.deepEqual(readdirSync(folder), []);
  assert.equal(store.scrub(A), 0);
  assert.equal(store.stats().threads, 0);
});

test('boot deletes invalid files and leaves a newer release\'s file alone', (t) => {
  const { store, open, folder } = fixture(t);
  store.append(KEY, [A, B], A, { text: 'keep me' });
  writeFileSync(join(folder, 'FRND3456.json'), '{not json');
  writeFileSync(join(folder, 'notakey.json'), '{}');
  writeFileSync(join(folder, 'FRND4567.json.tmp'), '{}');
  writeFileSync(join(folder, 'FRND5678.json'), JSON.stringify({ v: 1, key: 'WRONG234', members: [A, C] }));
  const newer = JSON.stringify({ v: 2, key: 'FRND6789', members: [A, C], anything: true });
  writeFileSync(join(folder, 'FRND6789.json'), newer);
  const again = open();
  assert.deepEqual(readdirSync(folder).sort(), [`${KEY}.json`, 'FRND6789.json']);
  assert.equal(again.stats().threads, 1);
  assert.deepEqual(again.read('FRND6789', [A, C], A), { messages: [], last: 0 }, 'not served');
  assert.equal(again.meta('FRND6789', A), null);
  assert.throws(() => again.append('FRND6789', [A, C], A, { text: 'overwrite?' }), isCode('messages_unavailable'));
  again.close('FRND6789');
  again.sweep(() => false);
  assert.equal(readFileSync(join(folder, 'FRND6789.json'), 'utf8'), newer, 'never overwritten, closed or swept');
  // Account deletion of a person named in it is the one thing that removes it.
  assert.equal(again.scrub(B), 0, 'KEY was already swept');
  assert.equal(again.scrub(C), 1);
  assert.deepEqual(readdirSync(folder), []);
});

test('a bad file that cannot be deleted makes scrub fail until it is gone', (t) => {
  const { dir, open, folder } = fixture(t);
  mkdirSync(join(folder, 'FRND3456.json'), { recursive: true });
  writeFileSync(join(folder, 'FRND3456.json', 'inside'), 'x');
  const errors = t.mock.method(console, 'error', () => {});
  const store = open();
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments[0], /1 unreadable message file\(s\) could not be deleted; account deletion will fail/);
  assert.deepEqual(store.stats(), { threads: 0, available: true, degraded: true, retentionMs: 90 * DAY });
  store.append(KEY, [A, B], A, { text: 'still works' });
  assert.throws(() => store.scrub(A), isCode('messages_unavailable'));
  assert.equal(store.meta(KEY, B), null, 'the threads it could delete are gone already');
  rmSync(join(folder, 'FRND3456.json'), { recursive: true, force: true });
  assert.equal(store.scrub(A), 0);
  assert.equal(store.stats().degraded, false);
  assert.ok(dir);
});

test('an unreadable directory makes the store unavailable', (t) => {
  const { dir, open } = fixture(t);
  writeFileSync(join(dir, '.messages'), 'not a directory');
  t.mock.method(console, 'error', () => {});
  const store = open();
  assert.equal(store.available(), false);
  assert.equal(store.stats().available, false);
  assert.throws(() => store.append(KEY, [A, B], A, { text: 'hi' }), (err) => isCode('messages_unavailable')(err) && err.status === 503);
  assert.throws(() => store.scrub(A), isCode('messages_unavailable'));
  assert.throws(() => store.meta(KEY, A), isCode('messages_unavailable'));
  assert.throws(() => store.sweep(null), isCode('messages_unavailable'));
});

test('nothing is created until the first message is stored', (t) => {
  const { dir, store } = fixture(t);
  assert.deepEqual(readdirSync(dir), []);
  assert.deepEqual(store.read(KEY, [A, B], A), { messages: [], last: 0 });
  assert.equal(store.meta(KEY, A), null);
  store.sweep(null);
  store.scrub(A);
  store.close(KEY);
  assert.deepEqual(readdirSync(dir), []);
  store.append(KEY, [A, B], A, { text: 'first' });
  assert.deepEqual(readdirSync(dir), ['.messages']);
});

test('report context: the last N messages, oldest first, at most 24,000 characters', (t) => {
  const { store } = fixture(t);
  for (let i = 1; i <= 100; i += 1) store.append(KEY, [A, B], i % 2 ? A : B, { text: `${String(i).padStart(3, '0')}${'x'.repeat(297)}` });
  const all = store.context(KEY, [A, B], 100);
  const total = all.reduce((n, m) => n + m.text.length, 0);
  assert.ok(total <= 24_000, `${total} characters`);
  assert.equal(all.length, 80);
  assert.equal(all.at(-1).text.slice(0, 3), '100', 'dropped from the old end');
  assert.equal(all[0].text.slice(0, 3), '021');
  const last20 = store.context(KEY, [A, B], 20);
  assert.equal(last20.length, 20);
  assert.equal(last20[0].text.slice(0, 3), '081');
  assert.deepEqual(store.context(KEY, [A, B]).length, 20, 'twenty by default');

  const SHORT = 'FRND3456';
  for (let i = 1; i <= 41; i += 1) store.append(SHORT, [A, C], A, { text: `line ${i}` });
  const lines = store.context(SHORT, [A, C], 100);
  assert.equal(lines.length, 41);
  assert.equal(lines[0].text, 'line 1');
});
