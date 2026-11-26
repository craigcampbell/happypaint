import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { createFriends, isReservedName, registerFriends } from '../server/friends.js';

const unblocked = () => false;

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-friends-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createFriends(dir);
  store.profile('artist-a', 'Blue');
  store.profile('artist-b', 'Peach');
  const a = store.view('artist-a', unblocked).self;
  const b = store.view('artist-b', unblocked).self;
  return { dir, store, a, b };
}

test('both artists see the same room only after acceptance, including after a restart', t => {
  const { dir, store, a, b } = directory(t);
  let reservations = 0;
  const options = { isBlocked: unblocked, mintRoom() { reservations++; return 'FRND2345'; } };
  assert.deepEqual(store.view('guest', unblocked), { self: null, incoming: [], outgoing: [], friends: [] });
  store.contact('artist-a', b.code, 'request', options);
  assert.deepEqual(store.view('artist-b', unblocked).incoming, [a]);
  assert.deepEqual(store.view('artist-a', unblocked).friends, []);
  assert.throws(() => store.contact('artist-a', b.code, 'accept', options), /no_incoming_request/);
  store.contact('artist-b', a.code, 'accept', options);
  store.contact('artist-b', a.code, 'accept', options);
  assert.equal(reservations, 1);
  const restored = createFriends(dir);
  assert.deepEqual(restored.view('artist-a', unblocked).friends, [{ ...b, roomCode: 'FRND2345' }]);
  assert.deepEqual(restored.view('artist-b', unblocked).friends, [{ ...a, roomCode: 'FRND2345' }]);
  assert.equal(restored.memberName('FRND2345', 'artist-b'), b.name);
  assert.equal(restored.memberName('FRND2345', 'unrelated'), null);
});

test('a request link records when it was sent; the view shows it only when asked (the inbox)', t => {
  const { dir, store, a, b } = directory(t);
  const before = Date.now();
  store.contact('artist-a', b.code, 'request', { isBlocked: unblocked, mintRoom: () => 'FRND2345' });
  // The default view is unchanged.
  assert.deepEqual(store.view('artist-b', unblocked).incoming, [a]);
  const [incoming] = store.view('artist-b', unblocked, { at: true }).incoming;
  assert.equal(incoming.code, a.code);
  assert.ok(incoming.at >= before && incoming.at <= Date.now());
  assert.equal(store.view('artist-a', unblocked, { at: true }).outgoing[0].at, incoming.at);
  // A link written before the field existed sorts as 0.
  const file = join(dir, '.friends.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  for (const [, row] of data.profiles) for (const link of Object.values(row.links)) delete link.at;
  writeFileSync(file, JSON.stringify(data));
  assert.equal(createFriends(dir).view('artist-b', unblocked, { at: true }).incoming[0].at, 0);
});

test('declines suppress repeat requests and erasure cleans both sides', t => {
  const { dir, store, a, b } = directory(t);
  const options = { isBlocked: unblocked, mintRoom: () => 'FRND2345' };
  store.contact('artist-a', b.code, 'request', options);
  store.contact('artist-b', a.code, 'remove', options);
  assert.throws(() => store.contact('artist-a', b.code, 'request', options), /contact_unavailable/);
  store.contact('artist-b', a.code, 'request', options);
  store.contact('artist-a', b.code, 'accept', options);
  store.scrub('artist-b');
  const restored = createFriends(dir);
  assert.equal(restored.view('artist-b', unblocked).self, null);
  assert.deepEqual(restored.view('artist-a', unblocked).friends, []);
  assert.equal(restored.reserved('FRND2345'), false);
  assert.equal(readFileSync(join(dir, '.friends.json'), 'utf8').includes(b.code), false);
});

// ---- Connect: handles, the messages switch, friend lookups and routes ----

function friends(t) {
  const fixture = directory(t);
  const options = { isBlocked: unblocked, mintRoom: () => 'FRND2345' };
  fixture.store.contact('artist-a', fixture.b.code, 'request', options);
  fixture.store.contact('artist-b', fixture.a.code, 'accept', options);
  return { ...fixture, options };
}

function friendError(fn, message, detail) {
  let caught;
  try { fn(); } catch (err) { caught = err; }
  assert.ok(caught, `expected ${message}`);
  assert.equal(caught.message, message);
  if (detail !== undefined) assert.deepEqual(caught.detail, detail);
  return caught;
}

test('setHandles stores normalised names, drops empty ones and refuses links and filtered words', t => {
  const { store } = friends(t);
  store.setHandles('artist-a', { handles: { instagram: '@Blue.Paints', x: 'BluePaints', tiktok: '', youtube: null }, showOnStudios: true });
  assert.deepEqual(store.view('artist-a', unblocked, { handles: true }).self.handles, { instagram: 'blue.paints', x: 'BluePaints' });
  assert.equal(store.view('artist-a', unblocked, { handles: true }).self.showOnStudios, true);
  friendError(() => store.setHandles('artist-a', { handles: { instagram: 'https://instagram.com/blue' } }), 'invalid_handle', { platform: 'instagram' });
  friendError(() => store.setHandles('artist-a', { handles: { x: 'fuck_you' } }), 'invalid_handle', { platform: 'x' });
  friendError(() => store.setHandles('artist-a', { handles: { youtube: 42 } }), 'invalid_handle', { platform: 'youtube' });
  friendError(() => store.setHandles('artist-a', { handles: 'blue' }), 'invalid_handle');
  friendError(() => store.setHandles('artist-a', {}), 'invalid_handle');
  friendError(() => store.setHandles('artist-a', { handles: [] }), 'invalid_handle');
  // A refused save changes nothing.
  assert.deepEqual(store.view('artist-a', unblocked, { handles: true }).self.handles, { instagram: 'blue.paints', x: 'BluePaints' });
  friendError(() => store.setHandles('nobody', { handles: {} }), 'profile_required');
  // The body is the complete set: what is missing is removed, and the studio
  // opt-in is dropped when no handle is left to show.
  store.setHandles('artist-a', { handles: {}, showOnStudios: true });
  const self = store.view('artist-a', unblocked, { handles: true }).self;
  assert.equal('handles' in self, false);
  assert.equal('showOnStudios' in self, false);
  assert.equal(store.studioHandlesFor('artist-a'), null);
  // The opt-in is stored only when it is exactly true.
  store.setHandles('artist-a', { handles: { x: 'BluePaints' }, showOnStudios: 'yes' });
  assert.equal('showOnStudios' in store.view('artist-a', unblocked, { handles: true }).self, false);
  assert.equal(store.studioHandlesFor('artist-a'), null);
});

test('handles reach accepted friends only, and only when the option is on', t => {
  const { store, a, b, options } = friends(t);
  store.profile('artist-c', 'Mint');
  const c = store.view('artist-c', unblocked).self;
  store.contact('artist-c', a.code, 'request', options);
  store.setHandles('artist-a', { handles: { instagram: 'blue.paints' } });
  store.setHandles('artist-c', { handles: { x: 'MintDraws' } });
  // Without the option every view is exactly today's shape.
  assert.deepEqual(store.view('artist-b', unblocked).friends, [{ ...a, roomCode: 'FRND2345' }]);
  assert.deepEqual(store.view('artist-a', unblocked).self, a);
  const bView = store.view('artist-b', unblocked, { handles: true });
  assert.deepEqual(bView.friends, [{ ...a, roomCode: 'FRND2345', handles: { instagram: 'blue.paints' } }]);
  const aView = store.view('artist-a', unblocked, { handles: true });
  assert.deepEqual(aView.incoming, [c]);
  assert.deepEqual(aView.friends, [{ ...b, roomCode: 'FRND2345' }]);
  const cView = store.view('artist-c', unblocked, { handles: true });
  assert.deepEqual(cView.outgoing, [a]);
  assert.equal(JSON.stringify(cView).includes('blue.paints'), false);
  // A blocked friend is left out, handles and all.
  assert.deepEqual(store.view('artist-b', (id) => id === 'artist-a', { handles: true }).friends, []);
});

test('setPrefs round trip, and the lookups the message store relies on', t => {
  const { dir, store, a, b } = friends(t);
  friendError(() => store.setPrefs('artist-a', { messagesOff: 'yes' }), 'invalid_prefs');
  friendError(() => store.setPrefs('artist-a', null), 'invalid_prefs');
  friendError(() => store.setPrefs('nobody', { messagesOff: true }), 'profile_required');
  store.setPrefs('artist-a', { messagesOff: true });
  assert.equal(store.view('artist-a', unblocked).self.messagesOff, true);
  assert.deepEqual(store.profileOf('artist-a'), { code: a.code, name: 'Blue', messagesOff: true });
  assert.deepEqual(store.profileOf('artist-b'), { code: b.code, name: 'Peach', messagesOff: false });
  assert.equal(store.profileOf('nobody'), null);
  assert.deepEqual(store.friendsOf('artist-b', unblocked), [{ id: 'artist-a', code: a.code, name: 'Blue', roomCode: 'FRND2345', handles: null, messagesOff: true }]);
  assert.deepEqual(store.friend('artist-b', a.code.toLowerCase(), unblocked), store.friendsOf('artist-b', unblocked)[0]);
  store.setPrefs('artist-a', { messagesOff: false });
  assert.equal('messagesOff' in store.view('artist-a', unblocked).self, false);
  assert.equal(JSON.parse(readFileSync(join(dir, '.friends.json'), 'utf8')).profiles.some(([, row]) => 'messagesOff' in row), false);
  assert.equal(store.friend('artist-b', a.code, unblocked).messagesOff, false);
  // friend(): null for malformed, unknown, pending and blocked.
  store.profile('artist-c', 'Mint');
  const c = store.view('artist-c', unblocked).self;
  store.contact('artist-c', a.code, 'request', { isBlocked: unblocked, mintRoom: () => 'FRND6789' });
  assert.equal(store.friend('artist-b', 'not-a-code', unblocked), null);
  assert.equal(store.friend('artist-b', 42, unblocked), null);
  assert.equal(store.friend('artist-b', 'ABCDEFGH2345', unblocked), null);
  assert.equal(store.friend('artist-a', c.code, unblocked), null);
  assert.equal(store.friend('artist-c', a.code, unblocked), null);
  assert.equal(store.friend('artist-b', a.code, (id) => id === 'artist-a'), null);
  assert.equal(store.friend('nobody', a.code, unblocked), null);
  assert.deepEqual(store.friendsOf('nobody', unblocked), []);
  assert.deepEqual(store.roomPair('FRND2345').sort(), ['artist-a', 'artist-b']);
  assert.equal(store.roomPair('FRND6789'), null);
  assert.equal(store.profileCount(), 3);
});

test('removing a friend reports the closed room; a pending request closes none', t => {
  const { store, a, b, options } = friends(t);
  store.profile('artist-c', 'Mint');
  const c = store.view('artist-c', unblocked).self;
  store.contact('artist-c', a.code, 'request', options);
  assert.deepEqual(store.contact('artist-a', c.code, 'remove', options), { closedRoom: null });
  assert.deepEqual(store.contact('artist-a', b.code, 'remove', options), { closedRoom: 'FRND2345' });
  assert.equal(store.roomPair('FRND2345'), null);
  // Removing again, or something that is not there, is a no-op.
  assert.equal(store.contact('artist-a', b.code, 'remove', options), undefined);
  assert.equal(store.contact('artist-a', b.code, 'request', options), undefined);
});

test('a rename keeps handles, the studio opt-in and the messages switch', t => {
  const { dir, store, a } = friends(t);
  store.setHandles('artist-a', { handles: { youtube: 'Blue-Paints' }, showOnStudios: true });
  store.setPrefs('artist-a', { messagesOff: true });
  store.profile('artist-a', 'Cobalt');
  const restored = createFriends(dir);
  assert.deepEqual(restored.view('artist-a', unblocked, { handles: true }).self,
    { code: a.code, name: 'Cobalt', handles: { youtube: 'Blue-Paints' }, showOnStudios: true, messagesOff: true });
  assert.deepEqual(restored.studioHandlesFor('artist-a'), { youtube: 'Blue-Paints' });
  assert.equal(restored.studioHandlesFor('artist-b'), null);
  assert.equal(restored.studioHandlesFor('nobody'), null);
});

test('profileCount, and lookups on a directory that failed to load', t => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-friends-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createFriends(dir);
  assert.equal(store.profileCount(), 0);
  store.profile('artist-a', 'Blue');
  store.profile('artist-b', 'Peach');
  assert.equal(store.profileCount(), 2);
  writeFileSync(join(dir, '.friends.json'), '{ broken');
  const original = console.error;
  console.error = () => {};
  let broken;
  try { broken = createFriends(dir); } finally { console.error = original; }
  assert.throws(() => broken.profileCount(), /unavailable/);
  assert.throws(() => broken.roomPair('FRND2345'), /unavailable/);
  assert.equal(broken.studioHandlesFor('artist-a'), null);
});

test('a hand-edited row never leaks a handle that is not a bare account name', t => {
  const { dir } = friends(t);
  const data = JSON.parse(readFileSync(join(dir, '.friends.json'), 'utf8'));
  for (const [id, row] of data.profiles) {
    if (id === 'artist-a') Object.assign(row, { handles: { instagram: 'https://evil.test/', x: 'Fine_Name', tiktok: 7 }, showOnStudios: true });
  }
  writeFileSync(join(dir, '.friends.json'), JSON.stringify(data));
  const restored = createFriends(dir);
  assert.deepEqual(restored.view('artist-b', unblocked, { handles: true }).friends[0].handles, { x: 'Fine_Name' });
  assert.deepEqual(restored.studioHandlesFor('artist-a'), { x: 'Fine_Name' });
});

test('nicknames that pose as staff or as a paint bot are refused', t => {
  const reserved = ['Pip the bot', 'Paint Bot', 'b o t', 'B0T', 'Robot Rita', 'Fernbot', 'bot99', 'Drawesome Team',
    'Moderator', 'The Mod', 'Admin1', '5taff', 'TheModerator', 'CoolBot'];
  const free = ['Abbot', 'Talbot', 'Botany', 'Botticelli', 'Bottle', 'Fern', 'Pip', 'Modern Art', 'Supporter',
    'Systematic', 'Robotics', 'B0b'];
  for (const name of reserved) assert.equal(isReservedName(name), true, name);
  for (const name of free) assert.equal(isReservedName(name), false, name);
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-friends-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createFriends(dir);
  const err = friendError(() => store.profile('x', 'Paint Bot'), 'reserved_name');
  assert.equal(err.status, 400);
  assert.equal(store.view('x', unblocked).self, null);
  for (const name of free) {
    store.profile('x', name);
    assert.equal(store.view('x', unblocked).self.name, name);
  }
  friendError(() => store.profile('x', 'Moderator'), 'reserved_name');
  assert.equal(store.view('x', unblocked).self.name, free.at(-1));
});

test('a directory written by the code before Connect loads and behaves as before', t => {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-friends-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, '.friends.json'), JSON.stringify({ version: 1, profiles: [
    ['artist-a', { code: 'AAAAAAAA2345', name: 'Blue', links: { BBBBBBBB2345: { kind: 'friend', roomCode: 'FRND2345' } } }],
    ['artist-b', { code: 'BBBBBBBB2345', name: 'Peach', links: { AAAAAAAA2345: { kind: 'friend', roomCode: 'FRND2345' } } }],
  ] }));
  const store = createFriends(dir);
  const expected = { self: { code: 'AAAAAAAA2345', name: 'Blue' }, incoming: [], outgoing: [], friends: [{ code: 'BBBBBBBB2345', name: 'Peach', roomCode: 'FRND2345' }] };
  assert.deepEqual(store.view('artist-a', unblocked), expected);
  assert.deepEqual(store.view('artist-a', unblocked, { handles: true }), expected);
  assert.equal(store.studioHandlesFor('artist-a'), null);
  assert.equal(store.profileOf('artist-a').messagesOff, false);
  store.profile('artist-a', 'Cobalt');
  const row = new Map(JSON.parse(readFileSync(join(dir, '.friends.json'), 'utf8')).profiles).get('artist-a');
  assert.deepEqual(row, { code: 'AAAAAAAA2345', name: 'Cobalt', links: { BBBBBBBB2345: { kind: 'friend', roomCode: 'FRND2345' } } });
});

async function friendsApp(t, { features, configured = true, onUnfriend, onHandlesChanged } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'drawesome-friends-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createFriends(dir);
  const app = express();
  app.use(express.json());
  let rooms = 0;
  registerFriends(app, {
    store, configured, ip: () => 'test', rateOk: () => true,
    identity: async (req) => {
      const token = (req.get('authorization') || '').replace(/^Bearer /, '');
      return token ? { profileId: token } : null;
    },
    isBlocked: (id) => id === 'blocked',
    mintRoom: () => `FRND${2345 + rooms++}`,
    ...(features ? { features } : {}), onUnfriend, onHandlesChanged,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  async function call(who, path, { method = 'GET', body } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/friends${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${who}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  }
  return { store, call };
}

test('routes: features default off, and the handles and prefs routes answer disabled', async t => {
  const { call } = await friendsApp(t);
  const view = await call('artist-a', '');
  assert.equal(view.status, 200);
  assert.deepEqual(view.body, { self: null, incoming: [], outgoing: [], friends: [], features: { handles: false, messages: false } });
  assert.equal((await call('artist-a', '/profile', { method: 'POST', body: { name: 'Blue' } })).status, 200);
  assert.deepEqual(await call('artist-a', '/handles', { method: 'POST', body: { handles: { x: 'Blue' } } }), { status: 503, body: { error: 'handles_disabled' } });
  assert.deepEqual(await call('artist-a', '/prefs', { method: 'POST', body: { messagesOff: true } }), { status: 503, body: { error: 'messages_disabled' } });
  assert.deepEqual((await call('artist-a', '/profile', { method: 'POST', body: { name: 'Paint Bot' } })), { status: 400, body: { error: 'reserved_name' } });
  assert.equal((await call(null, '/handles', { method: 'POST', body: { handles: {} } })).status, 401);
  assert.equal((await call('blocked', '/handles', { method: 'POST', body: { handles: {} } })).status, 403);
});

test('routes: accounts unconfigured answer before any feature check', async t => {
  const { call } = await friendsApp(t, { configured: false, features: { handles: true, messages: true } });
  assert.deepEqual(await call('artist-a', '/handles', { method: 'POST', body: { handles: {} } }), { status: 503, body: { error: 'accounts_unconfigured' } });
  assert.deepEqual(await call('artist-a', '/prefs', { method: 'POST', body: { messagesOff: true } }), { status: 503, body: { error: 'accounts_unconfigured' } });
});

test('routes: handles, prefs, error detail and the unfriend and handles hooks', async t => {
  const closed = [];
  const changed = [];
  const { call } = await friendsApp(t, {
    features: { handles: true, messages: true },
    onUnfriend: (room) => { closed.push(room); throw new Error('hook failure never fails the request'); },
    onHandlesChanged: (id) => { changed.push(id); throw new Error('hook failure never fails the request'); },
  });
  assert.deepEqual((await call('artist-a', '/handles', { method: 'POST', body: { handles: { x: 'Blue' } } })), { status: 409, body: { error: 'profile_required' } });
  const a = (await call('artist-a', '/profile', { method: 'POST', body: { name: 'Blue' } })).body.self;
  const b = (await call('artist-b', '/profile', { method: 'POST', body: { name: 'Peach' } })).body.self;
  await call('artist-a', '/request', { method: 'POST', body: { code: b.code } });
  const accepted = await call('artist-b', '/accept', { method: 'POST', body: { code: a.code } });
  assert.deepEqual(accepted.body.features, { handles: true, messages: true });
  const bad = await call('artist-a', '/handles', { method: 'POST', body: { handles: { instagram: 'instagram.com/blue' } } });
  assert.deepEqual(bad, { status: 400, body: { error: 'invalid_handle', platform: 'instagram' } });
  const saved = await call('artist-a', '/handles', { method: 'POST', body: { handles: { instagram: '@Blue.Paints' }, showOnStudios: true } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.self, { ...a, handles: { instagram: 'blue.paints' }, showOnStudios: true });
  assert.deepEqual(changed, ['artist-a']);
  const seen = await call('artist-b', '');
  assert.deepEqual(seen.body.friends, [{ ...a, roomCode: 'FRND2345', handles: { instagram: 'blue.paints' } }]);
  assert.deepEqual((await call('artist-b', '/prefs', { method: 'POST', body: { messagesOff: 1 } })), { status: 400, body: { error: 'invalid_prefs' } });
  assert.equal((await call('artist-b', '/prefs', { method: 'POST', body: { messagesOff: true } })).body.self.messagesOff, true);
  const removed = await call('artist-b', `/contact/${a.code}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.friends, []);
  assert.deepEqual(closed, ['FRND2345']);
  // Removing again closes nothing more.
  await call('artist-b', `/contact/${a.code}`, { method: 'DELETE' });
  assert.deepEqual(closed, ['FRND2345']);
});
