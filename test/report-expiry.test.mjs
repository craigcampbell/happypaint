// Room chat report snapshots (server/chatPipeline.js expireChatReports, scrubChatReports; chat spec 4.7, 5.8, 10.1):
// `kind: 'chat'` and legacy room reports lose their snapshot 90 days after the report and keep their row; friend-message
// reports are left to expireMessageReports; account deletion renames every line the account wrote (by its author key).
//   node --test test/report-expiry.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { expireMessageReports } from '../server/messages.js';
import { chatAuthorKey, expireChatReports, scrubChatReports } from '../server/chatPipeline.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 26);
const line = (name, message, extra = {}) => ({ name, message, ts: NOW - 100 * DAY, ...extra });
function reports() {
  return [
    { id: 'rep_chat_old', kind: 'chat', room: 'ABCDEF', reason: 'auto: room chat, blocked words: x', status: 'open', ts: NOW - 91 * DAY,
      chatContext: [line('Sam', 'hi'), line('Bob', 'bad words', { refused: true })], chat: { mode: 'filters', verdict: 'refuse', category: 'language', model: null, sender: { key: 'dev:abc', name: 'Bob' } } },
    { id: 'rep_chat_new', kind: 'chat', room: 'ABCDEF', reason: 'auto: room chat', status: 'open', ts: NOW - 10 * DAY, chatContext: [line('Sam', 'hi')], chat: null },
    { id: 'rep_room_old', room: 'MAIN', reason: 'drawing', status: 'resolved', ts: NOW - 120 * DAY, chatContext: [line('Sam', 'look', { doodle: 'cd_1', doodleImage: 'data:image/png;base64,AA' })] },
    { id: 'rep_room_new', room: 'MAIN', reason: 'drawing', status: 'open', ts: NOW - 89 * DAY, chatContext: [line('Sam', 'look')] },
    { id: 'rep_dm_old', kind: 'dm', room: '@MESSAGES', reason: 'dm', status: 'open', ts: NOW - 120 * DAY, chatContext: [line('Sam', 'hi', { by: 0 })], dm: { reporter: null, about: 0, parties: [] } },
  ];
}

test('kind chat and legacy room reports older than 90 days lose their snapshot and keep their row', () => {
  const list = reports();
  assert.equal(expireChatReports(list, NOW - 90 * DAY), 2);
  const byId = Object.fromEntries(list.map((r) => [r.id, r]));
  for (const id of ['rep_chat_old', 'rep_room_old']) {
    assert.deepEqual(byId[id].chatContext, []);
    assert.equal(byId[id].snapshotExpired, true);
    assert.ok(byId[id].reason && byId[id].status, 'the row, its reason and status stay');
  }
  assert.equal(byId.rep_chat_old.chat.category, 'language');
  for (const id of ['rep_chat_new', 'rep_room_new']) {
    assert.equal(byId[id].chatContext.length, 1);
    assert.equal(byId[id].snapshotExpired, undefined);
  }
  assert.equal(byId.rep_dm_old.chatContext.length, 1, 'friend-message reports are not this sweep\'s');
  assert.equal(expireChatReports(list, NOW - 90 * DAY), 0, 'idempotent');
  assert.equal(expireMessageReports(list, NOW - 90 * DAY), 1, 'and still expire with their own sweep');
});

test('account deletion renames every line the account wrote and the sender key; the text stays until expiry', () => {
  const k = chatAuthorKey('acct1');
  assert.match(k, /^[0-9a-f]{16}$/);
  assert.notEqual(k, chatAuthorKey('acct2'));
  assert.equal(chatAuthorKey(null), null);
  const list = [
    { id: 'r1', kind: 'chat', ts: NOW, chatContext: [line('Sam', 'hi', { k }), line('Bob', 'hey', { k: chatAuthorKey('acct2') }), line('Sam', 'refused words', { k, refused: true })],
      chat: { mode: 'filters', verdict: 'refuse', category: 'language', model: null, sender: { key: 'pb:acct1', name: 'Sam' } } },
    { id: 'r2', kind: 'chat', ts: NOW, chatContext: [line('Sam', 'context only', { k })], chat: { mode: 'filters', verdict: 'report', category: 'concern', model: null, sender: { key: 'dev:xyz', name: 'Ann' } } },
    { id: 'r3', kind: 'chat', ts: NOW, chatContext: [line('Bob', 'unrelated')], chat: { sender: { key: 'pb:acct2', name: 'Bob' } } },
    { id: 'r4', room: 'MAIN', ts: NOW, chatContext: [line('Sam', 'legacy lines carry no key')] },
  ];
  assert.equal(scrubChatReports(list, 'acct1'), 2);
  assert.deepEqual(list[0].chat.sender, { key: null, name: '[deleted account]' });
  assert.deepEqual(list[0].chatContext.map((c) => c.name), ['[deleted account]', 'Bob', '[deleted account]']);
  assert.deepEqual(list[0].chatContext.map((c) => c.message), ['hi', 'hey', 'refused words'], 'the reported text stays');
  assert.equal(list[0].chatContext[0].k, undefined, 'the author key goes with the name');
  assert.equal(list[0].chatContext[1].k, chatAuthorKey('acct2'));
  assert.equal(list[1].chatContext[0].name, '[deleted account]');
  assert.equal(list[1].chat.sender.key, 'dev:xyz');
  assert.equal(list[2].chat.sender.name, 'Bob');
  assert.equal(list[3].chatContext[0].name, 'Sam');
  assert.equal(scrubChatReports(list, 'acct1'), 0, 'idempotent');
  assert.equal(scrubChatReports(list, ''), 0);
  // The sanitized key server.js writes matches too.
  const sanitized = [{ id: 'r5', kind: 'chat', chatContext: [], chat: { sender: { key: 'pb:acct3', name: 'C' } } }];
  assert.equal(scrubChatReports(sanitized, 'acct3', 'pb:acct3'), 1);
});
