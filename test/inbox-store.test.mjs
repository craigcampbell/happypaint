/* eslint-env node */
// The inbox store (server/inbox.js, chat spec 4.7, 5.10, 10.1): the item cap and expiry, the away roster and its
// pruning, the mention rules (private rooms only, away members only, never the sender, a rate per recipient and room,
// the recipient's switch), and erasure of the account's own file, its away rows and its name in other people's items.
//
//   node --test test/inbox-store.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createInbox, inboxKey, INBOX_LIMITS } from '../server/inbox.js';

const DAY = 86_400_000;
const quiet = { info() {}, warn() {}, error() {} };

// server.js's whole-token @name test.
function nameMentioned(lower, name) {
  const target = `@${name}`;
  let from = 0;
  for (;;) {
    const idx = lower.indexOf(target, from);
    if (idx === -1) return false;
    const after = lower[idx + target.length];
    if (after === undefined || !/[a-z0-9_]/.test(after)) return true;
    from = idx + 1;
  }
}
function clock(start = Date.UTC(2026, 10, 26, 12)) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}
function manualTimers() {
  const pending = new Set();
  return {
    set(fn) { const handle = { fn }; pending.add(handle); return handle; },
    clear(handle) { pending.delete(handle); },
    run() { for (const handle of [...pending]) { pending.delete(handle); handle.fn(); } },
    get size() { return pending.size; },
  };
}
function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-inbox-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = options.now || clock();
  const timers = manualTimers();
  const hints = [];
  const counts = new Map();
  const rateOk = options.rateOk || ((key, max) => { const n = (counts.get(key) || 0) + 1; counts.set(key, n); return n <= max; });
  const inbox = createInbox(dir, { enabled: options.enabled ?? true, now, rateOk, nameMentioned, hint: (pid) => hints.push(pid), timers, flushMs: 5000, log: quiet });
  inbox.start();
  return { dir, now, timers, hints, inbox };
}
function room(code, audience, members = []) {
  return { code, audience, title: `Room ${code}`, users: new Map(members.map((m, i) => [i + 1, m])) };
}
const member = (profileId, name) => ({ profileId, name });
// Lets fire-and-forget mention writes land.
const settle = () => new Promise((done) => setTimeout(done, 30));

test('construction does no I/O, and a disabled inbox ignores the room hooks', async (t) => {
  const { dir, inbox, timers } = setup(t, { enabled: false });
  const r = room('PRIVA234', 'friends', [member('a', 'Ann')]);
  const bob = member('b', 'Bob');
  inbox.noteLeft(r, bob);
  inbox.noteMentions(r, { id: 1, message: '@bob hi' }, member('a', 'Ann'));
  assert.deepEqual(inbox.awayNames('PRIVA234'), []);
  assert.equal(timers.size, 0);
  inbox.stop();
  await inbox.scrub('b');
  assert.equal(existsSync(join(dir, '.inbox')), false, 'nothing created, not even by erasure');
});

test('the away roster: private rooms, signed-in members, the last socket only; debounced, 0600, pruned on load', async (t) => {
  const { dir, inbox, timers, now } = setup(t);
  const r = room('PRIVA234', 'friends');
  const bob = member('b', 'Bob');
  inbox.noteLeft(room('PUBLIC', 'kid_safe'), bob);
  inbox.noteLeft(r, member(null, 'Guest Otter'));
  assert.deepEqual(inbox.awayNames('PUBLIC'), []);
  // Another tab of the same account is still in the room: not away.
  r.users.set(9, member('b', 'Bob'));
  inbox.noteLeft(r, bob);
  assert.deepEqual(inbox.awayNames('PRIVA234'), []);
  r.users.clear();
  inbox.noteLeft(r, bob);
  assert.deepEqual(inbox.awayNames('PRIVA234'), ['bob']);
  assert.equal(existsSync(join(dir, '.inbox', 'away.json')), false, 'written later, not on the socket close');
  timers.run();
  const file = join(dir, '.inbox', 'away.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, '.inbox')).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).rooms.PRIVA234.map((row) => row.slice(0, 2)), [['bob', 'b']]);
  // Back in the room: no longer away.
  inbox.noteJoined(r, bob);
  assert.deepEqual(inbox.awayNames('PRIVA234'), []);
  inbox.stop();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).rooms.PRIVA234, undefined);
  // At most 30 rows a room, the newest kept.
  for (let i = 0; i < 35; i += 1) inbox.noteLeft(r, member(`p${i}`, `Painter ${i}`));
  assert.equal(inbox.awayNames('PRIVA234').length, INBOX_LIMITS.awayPerRoom);
  assert.ok(inbox.awayNames('PRIVA234').includes('painter 34') && !inbox.awayNames('PRIVA234').includes('painter 0'));
  inbox.stop();
  // Rows older than 14 days are dropped (on read, and on the next load).
  now.advance(INBOX_LIMITS.awayMs + 1);
  assert.deepEqual(inbox.awayNames('PRIVA234'), []);
  const again = createInbox(dir, { enabled: true, now, nameMentioned, log: quiet });
  again.start();
  assert.deepEqual(again.awayNames('PRIVA234'), []);
});

test('at most 5,000 rooms on the roster; the least recently used go first', (t) => {
  const { inbox } = setup(t);
  for (let i = 0; i <= INBOX_LIMITS.awayRooms; i += 1) inbox.noteLeft(room(`R${i}`, 'friends'), member('b', 'Bob'));
  assert.deepEqual(inbox.awayNames('R0'), []);
  assert.deepEqual(inbox.awayNames('R1'), ['bob']);
  assert.deepEqual(inbox.awayNames(`R${INBOX_LIMITS.awayRooms}`), ['bob']);
});

test('mentions: private rooms only, away members only, never the sender, a rate per recipient and room, the switch', async (t) => {
  const { inbox, hints, now } = setup(t);
  const r = room('PRIVA234', 'friends', [member('a', 'Ann')]);
  const ann = member('a', 'Ann');
  inbox.noteLeft(r, member('b', 'Bob'));
  inbox.noteLeft(r, member('a2', 'Ann'));
  inbox.noteLeft(r, member('c', 'Cleo'));
  // A public room never fills an inbox.
  inbox.noteMentions(room('PUBLIC', 'kid_safe'), { id: 1, message: '@bob hi' }, ann);
  // "@bobby" is not "@bob"; the sender's own away row (another account with the same name is still a person).
  inbox.noteMentions(r, { id: 2, message: '@bobby where' }, ann);
  await settle();
  assert.equal((await inbox.readBox('b')).items.length, 0);
  // A present member is not away.
  r.users.set(5, member('c', 'Cleo'));
  inbox.noteMentions(r, { id: 3, message: 'hi @Bob and @Cleo' }, ann);
  await settle();
  const box = await inbox.readBox('b');
  assert.equal(box.items.length, 1);
  const [item] = box.items;
  assert.equal(item.kind, 'mention');
  assert.equal(item.room, 'PRIVA234');
  assert.equal(item.msgId, 3);
  assert.equal(item.fromName, 'Ann');
  assert.equal(item.fromKey, inboxKey('a'));
  assert.equal('message' in item || 'line' in item, false, 'the line itself is never stored');
  assert.equal((await inbox.readBox('c')).items.length, 0, 'present now');
  assert.deepEqual(hints, ['b']);
  // The sender's own account is skipped even when away under the same name elsewhere in the roster.
  inbox.noteMentions(r, { id: 4, message: '@ann look' }, member('a2', 'Ann'));
  await settle();
  assert.equal((await inbox.readBox('a2')).items.length, 0);
  // Six an hour per recipient and room.
  for (let i = 0; i < 8; i += 1) inbox.noteMentions(r, { id: 10 + i, message: `@bob ${i}` }, ann);
  await settle();
  assert.equal((await inbox.readBox('b')).items.length, INBOX_LIMITS.mentionsPerHour);
  // The recipient's switch.
  await inbox.setPrefs('c', { mentions: false });
  r.users.delete(5);
  inbox.noteMentions(r, { id: 30, message: '@cleo hi' }, ann);
  await settle();
  assert.equal((await inbox.readBox('c')).items.length, 0);
  // A row older than 14 days is not a mention.
  now.advance(INBOX_LIMITS.awayMs + 1);
  inbox.noteMentions(r, { id: 31, message: '@ann hello' }, member('z', 'Zed'));
  await settle();
  assert.equal((await inbox.readBox('a2')).items.length, 0);
});

test('items: at most 100, older than 30 days dropped on write, invitations expire after 7 days', async (t) => {
  const { inbox, now } = setup(t, { rateOk: () => true });
  for (let i = 0; i < 105; i += 1) await inbox.invite('b', { room: `ROOM${i}`, roomTitle: null, fromId: 'a', fromName: 'Ann' });
  let box = await inbox.readBox('b');
  assert.equal(box.items.length, INBOX_LIMITS.items);
  assert.equal(box.items[0].room, 'ROOM5', 'the oldest went first');
  // Inviting again to the same room replaces the earlier invitation.
  await inbox.invite('b', { room: 'ROOM104', roomTitle: 'Dragons', fromId: 'a', fromName: 'Ann' });
  box = await inbox.readBox('b');
  assert.equal(box.items.filter((i) => i.room === 'ROOM104').length, 1);
  assert.equal(box.items.at(-1).expires, now() + INBOX_LIMITS.inviteMs);
  now.advance(INBOX_LIMITS.inviteMs + 1);
  await inbox.markRead('b', now());
  assert.equal((await inbox.readBox('b')).items.length, 0, 'expired invitations are dropped on the next write');
  // A mention older than 30 days goes on the next write.
  const r = room('PRIVA234', 'friends');
  inbox.noteLeft(r, member('b', 'Bob'));
  inbox.noteMentions(r, { id: 1, message: '@bob hi' }, member('a', 'Ann'));
  await settle();
  now.advance(INBOX_LIMITS.itemMs + 1);
  await inbox.setPrefs('b', { mentions: false });
  assert.equal((await inbox.readBox('b')).items.length, 0);
  // Dismiss and read.
  await inbox.invite('b', { room: 'ROOMX', roomTitle: null, fromId: 'a', fromName: 'Ann' });
  const id = (await inbox.readBox('b')).items[0].id;
  assert.equal(await inbox.dismiss('b', 'i000000000000'), null);
  assert.equal((await inbox.dismiss('b', id)).item.id, id);
  assert.equal((await inbox.readBox('b')).items.length, 0);
});

test('erasure: the own file, the away rows and the name in other people\'s items; fails closed on an unreadable file', async (t) => {
  const { dir, inbox, timers } = setup(t, { rateOk: () => true });
  const r = room('PRIVA234', 'friends');
  inbox.noteLeft(r, member('gone', 'Goner'));
  inbox.noteLeft(r, member('b', 'Bob'));
  timers.run();
  await inbox.invite('gone', { room: 'ROOMA', roomTitle: null, fromId: 'b', fromName: 'Bob' });
  await inbox.invite('b', { room: 'ROOMB', roomTitle: null, fromId: 'gone', fromName: 'Goner' });
  inbox.noteMentions(r, { id: 7, message: '@bob hey' }, member('gone', 'Goner'));
  await settle();
  const files = () => readdirSync(join(dir, '.inbox')).filter((n) => n !== 'away.json').length;
  assert.equal(files(), 2);
  await inbox.scrub('gone');
  assert.equal(files(), 1, 'the own file is gone');
  assert.deepEqual(inbox.awayNames('PRIVA234'), ['bob']);
  assert.equal(readFileSync(join(dir, '.inbox', 'away.json'), 'utf8').includes('gone'), false, 'the away rows are written at once');
  const items = (await inbox.readBox('b')).items;
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.fromName === '[deleted account]' && i.fromKey === null));
  assert.equal(JSON.stringify(readdirSync(join(dir, '.inbox')).map((n) => readFileSync(join(dir, '.inbox', n), 'utf8'))).includes('Goner'), false);
  // An unreadable file could hold the name: erasure fails closed (and succeeds once it is gone).
  writeFileSync(join(dir, '.inbox', `${'f'.repeat(32)}.json`), '{broken', { mode: 0o600 });
  await assert.rejects(inbox.scrub('b'), { status: 503, code: 'inbox_erasure_failed' });
  rmSync(join(dir, '.inbox', `${'f'.repeat(32)}.json`));
  await inbox.scrub('b');
  assert.equal(files(), 0);
});
