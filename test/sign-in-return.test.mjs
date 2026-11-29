import test from 'node:test';
import assert from 'node:assert/strict';
import { safeSignInReturn } from '../src/utils/signInReturn.js';
test('studio signin preserves curated event and create context', () => {
  assert.equal(safeSignInReturn('/studios?event=little-joys&create=1'),'/studios?event=little-joys&create=1');
  assert.equal(safeSignInReturn('/studios'),'/studios');
  assert.equal(safeSignInReturn('/sketchbook'),'/sketchbook');
  assert.equal(safeSignInReturn('/join/MAIN'),'/join/MAIN');
});
test('return allowlist rejects external, unknown and duplicate destinations', () => {
  for (const value of ['https://evil.test','//evil.test','/studios?event=unknown','/studios?next=https://evil.test','/studios?event=little-joys&event=draw-for-rhoam','/studios#x','/studios/../admin','/studios?create=2']) assert.equal(safeSignInReturn(value),'',value);
});

test('private drawing sign-in preserves a selected idea or bounded legacy text', () => {
  for (const id of ['ink-cat', 'record-monster', 'sky-fish', 'idea-1', 'idea-8']) {
    const url = '/draw?idea=' + id;
    assert.equal(safeSignInReturn(url), url);
  }
  const prompt = 'Bird & cloud? Draw #2 + 🐟';
  assert.equal(safeSignInReturn('/draw?' + new URLSearchParams({ prompt })), '/draw?prompt=' + encodeURIComponent(prompt));
  assert.equal(safeSignInReturn('/draw?prompt=' + 'A'.repeat(180)), '/draw?prompt=' + 'A'.repeat(180));
});

test('private drawing returns reject unknown ids, extra fields, controls and overlong text', () => {
  for (const value of ['/draw?idea=nope', '/draw?idea=idea-9', '/draw?idea=ink-cat#x',
    '/draw?idea=ink-cat&idea=idea-1', '/draw?idea=ink-cat&prompt=wrong', '/draw?prompt=%0A',
    '/draw?prompt=%20', '/draw?prompt=a&next=https://example.test', '/draw?prompt=' + 'a'.repeat(181)]) {
    assert.equal(safeSignInReturn(value), '', value);
  }
});

test('friends signup returns to the friends page', () => {
  assert.equal(safeSignInReturn('/friends'), '/friends');
  assert.equal(safeSignInReturn('/friends?redirect=elsewhere'), '');
  assert.equal(safeSignInReturn('/join/AB23?color=1'), '/join/AB23?color=1');
  assert.equal(safeSignInReturn('/join/AB23?color=1&extra=1'), '');
});

test('messages sign-in returns to the messages page and nowhere under it', () => {
  assert.equal(safeSignInReturn('/messages'), '/messages');
  for (const value of ['/messages?x=1', '/messages/ABC', '/messages#x', '/messages/', '/messagesx']) assert.equal(safeSignInReturn(value), '', value);
});

test('events sign-in returns to the calendar or to one planned event, and nowhere else under them', () => {
  assert.equal(safeSignInReturn('/events'), '/events');
  const plan = '/plan/' + 'Qm9vQmFyQmF6UXV4eXp6eQ';
  assert.equal(safeSignInReturn(plan), plan);
  assert.equal(safeSignInReturn('/plan/AbC-_0123456789abcdefgh'.slice(0, 28)), '/plan/AbC-_0123456789abcdefgh'.slice(0, 28));
  for (const value of ['/plan/short', plan + '?x=1', plan + 'A', plan + '#x', '/plan/', '/plan', '/plans/' + 'A'.repeat(22),
    '/plan/' + 'A'.repeat(21) + '!', '/events?view=month', '/events/valentines-day', '/eventsx']) {
    assert.equal(safeSignInReturn(value), '', value);
  }
});

test('page credits sign-in returns to the credits page with a known pack only', () => {
  for (const value of ['/credits', '/credits?pack=pages_10', '/credits?pack=pages_25', '/credits?pack=pages_60']) {
    assert.equal(safeSignInReturn(value), value, value);
  }
  for (const value of ['/credits?pack=pages_5', '/credits?pack=pages_25&x=1', '/credits?checkout=success', '/credits?pack=',
    '/credits#history', '/credits/', '/credits/x', '/creditsx', '/credits?pack=pages_25#x', '/credits?next=https://evil.test']) {
    assert.equal(safeSignInReturn(value), '', value);
  }
});

test('my sketchbook sign-in returns to /me/sketchbook and nowhere under it', () => {
  assert.equal(safeSignInReturn('/me/sketchbook'), '/me/sketchbook');
  for (const value of ['/me/sketchbook/x', '/me/sketchbook?x=1', '/me/sketchbook#x', '/me/sketchbookx', '/me/', '/ist?=sunny_fox']) assert.equal(safeSignInReturn(value), '', value);
});

test('gift sign-in returns to the unwrap page, the buy page with a plan, or a buyer card, and never carries a code', () => {
  for (const path of ['/gift', '/gift/buy', '/gift/buy?plan=month', '/gift/buy?plan=year', '/gifts/gft_0123456789abcdef0123']) {
    assert.equal(safeSignInReturn(path), path, path);
  }
  for (const path of ['/gift#89BB-HKMD-VDQ8-829T-97Q2', '/gift?code=89BBHKMDVDQ8829T97Q2', '/gift/89BBHKMDVDQ8829T97Q2', '/gift/buy?plan=life',
    '/gift/buy?plan=year&x=1', '/gifts/gft_xyz', '/gifts/gft_0123456789ABCDEF0123', '/gift/thanks', '/gifts', '/gift/', '//gift']) {
    assert.equal(safeSignInReturn(path), '', path);
  }
});
