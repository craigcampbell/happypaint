/* eslint-env node */
// The October sketchbooks after the event was taken down (2026-11-29,
// docs/specs/october-event-retired.md), against a real server.js. New books, guest
// starts and new pages are closed (410); every book already on disk keeps working
// for its owner and team: the reader, page rooms, visibility, invitations, the
// artist list and the guest save. The October ink room's mural stays on disk but
// never opens, and nothing the server says about any of it names the event.
//
//   node --test test/october-sketchbooks.integration.mjs
//
// Replaces scripts/sketchbook-server-verify.mjs, whose setup created books through
// the routes that are now closed. Each server runs on an OS-assigned port with a
// scratch DATA_DIR holding the books (as October left them), the mock PocketBase
// harness for accounts (tokens tok_<id>), and no paid service.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

import { scratchDataDir, sleep, startServer } from './harness/botsServer.mjs';
import { SimClient } from './harness/client.mjs';
import { startMockPocketbase } from './harness/mockPocketbase.mjs';

const OWNER = 'oct_owner';
const PUBLIC_BOOK = 'sb_1111111111111111';
const PRIVATE_BOOK = 'sb_2222222222222222';
const GUEST_BOOK = 'sb_3333333333333333';
const GUEST_TOKEN = 'sbkc_guest-save-token-abcdefghij';
const GUEST_DEVICE = 'dk_guest-device-000001';
const at = new Date(Date.now() - 86_400_000).toISOString();
const gallery = { listed: false, description: '', tags: [], event: null, publishedAt: null, moderationHidden: false };
const tok = (id) => `tok_${id}`;

let accounts;
let server;
const clients = [];

function seed(dataDir) {
  const put = (dir, name, value) => { mkdirSync(join(dataDir, dir), { recursive: true }); writeFileSync(join(dataDir, dir, name), JSON.stringify(value)); };
  const book = (id, extra, pages) => put('.sketchbooks', `${id}.json`, {
    id, event: 'inktober-2026', ownerProfileId: OWNER, title: null, public: true, moderationHidden: false, guest: null,
    artists: [OWNER], invites: [], createdAt: at, pages: pages.map(([room, day, prompt]) => ({ room, day, prompt, date: `2026-10-0${day}`, createdAt: at })), ...extra,
  });
  const page = (room, bookId, day, prompt, extra = {}) => put('.rooms', `${room}.json`, {
    audience: 'artist_public', listed: false, title: `Inktober sketchbook, Day ${day}`, ownerProfileId: OWNER, painters: [], history: [],
    createdAt: Date.now() - 86_400_000, inktober: true, gallery, sketchbook: { book: bookId, day, prompt, date: `2026-10-0${day}` }, ...extra,
  });
  book(PUBLIC_BOOK, {}, [['OCTPUB01', 1, 'Swirl'], ['OCTPUB02', 2, 'Mustache']]);
  page('OCTPUB01', PUBLIC_BOOK, 1, 'Swirl');
  page('OCTPUB02', PUBLIC_BOOK, 2, 'Mustache');
  book(PRIVATE_BOOK, { ownerProfileId: 'oct_private', artists: ['oct_private'], public: false, title: 'Our secret pages' }, [['OCTPRIV1', 3, 'Bait']]);
  page('OCTPRIV1', PRIVATE_BOOK, 3, 'Bait', { ownerProfileId: 'oct_private', title: 'Our secret pages, Day 3' });
  book(GUEST_BOOK, {
    ownerProfileId: null, artists: [],
    guest: { device: GUEST_DEVICE, claimHash: createHash('sha256').update(GUEST_TOKEN).digest('hex'), createdAt: at },
  }, [['OCTGST07', 7, 'Vessel']]);
  page('OCTGST07', GUEST_BOOK, 7, 'Vessel', { audience: 'kid_safe', ownerProfileId: null });
  // The October ink room's shared mural, as the event left it.
  put('.rooms', 'INKTOBER.json', { audience: 'kid_safe', listed: true, title: null, ownerProfileId: null, history: [], createdAt: Date.now() - 40 * 86_400_000 });
}

async function call(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(server.base + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, text };
}
async function enter(room, token = null, opts = {}) {
  const client = new SimClient(server.wsBase, { room, token, name: `${room}-${token || 'guest'}`, ...opts });
  clients.push(client);
  await client.connect({ timeoutMs: 6000 });
  return client;
}

before(async () => {
  accounts = await startMockPocketbase();
  const dataDir = scratchDataDir();
  seed(dataDir);
  server = await startServer({ PB_URL: accounts.url, SKETCHBOOK_GUEST_SWEEP_MS: '0', ROOM_BOTS: 'off' }, { dataDir });
});
after(async () => {
  for (const client of clients) await client.close().catch(() => {});
  await server?.stop();
  await accounts?.close();
});

test('1. new October books, guest starts and new pages are closed (410), changing nothing', async () => {
  for (const [path, token, body] of [
    ['/api/sketchbooks', tok('someone_new'), { event: 'inktober-2026', public: true }],
    ['/api/sketchbooks', tok(OWNER), {}],
    ['/api/sketchbooks/guest', null, { device: 'dk_brand-new-device-1', day: 4 }],
    ['/api/sketchbooks/guest', null, { device: GUEST_DEVICE, day: 8 }],
    [`/api/sketchbooks/${PUBLIC_BOOK}/pages`, tok(OWNER), { day: 4 }],
  ]) {
    const res = await call(path, { token, method: 'POST', body });
    assert.equal(res.status, 410, `${path}: ${res.text}`);
    assert.equal(res.json.error, 'sketchbooks_closed');
    assert.doesNotMatch(res.text, /inktober/i);
  }
  assert.equal((await call(`/api/sketchbooks/${PUBLIC_BOOK}`)).json.book.pages.length, 2, 'no page was added');
  assert.equal((await call('/api/sketchbooks/mine', { token: tok('someone_new') })).status, 404, 'no book was made');
  assert.equal((await call('/api/inktober')).status, 404, 'the event state endpoint is gone');
});

test('2. the owner finds their book (My studio reads /mine) and anyone reads a public book', async () => {
  const mine = await call('/api/sketchbooks/mine', { token: tok(OWNER) });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.json.book.id, PUBLIC_BOOK);
  assert.equal(mine.json.book.owner, true);
  const reader = await call(`/api/sketchbooks/${PUBLIC_BOOK}`);
  assert.equal(reader.status, 200);
  assert.deepEqual(reader.json.book.pages.map((p) => [p.day, p.prompt]), [[1, 'Swirl'], [2, 'Mustache']]);
  assert.equal(JSON.stringify(reader.json).includes(OWNER), false, 'no account ids in the public view');
  const byRoom = await call('/api/sketchbooks/by-room/OCTPUB02');
  assert.equal(byRoom.status, 200);
  assert.equal(byRoom.json.prevRoom, 'OCTPUB01');
});

test('3. a page room reads as an October sketchbook, carries no event state, and only its owner draws', async () => {
  const owner = await enter('OCTPUB01', tok(OWNER));
  assert.equal(owner.connected.roomTitle, 'October sketchbook, Day 1');
  assert.equal(owner.connected.prompt, 'Swirl', 'the page keeps its pinned prompt');
  assert.equal(Object.hasOwn(owner.connected, 'event'), false);
  assert.equal(owner.connected.inkOnly, false, 'the October ink rule ended with the event');
  assert.equal(owner.connected.canPaint, true);
  assert.doesNotMatch(JSON.stringify(owner.connected), /inktober/i);
  const visitor = await enter('OCTPUB01', tok('oct_visitor'));
  assert.equal(visitor.connected.canPaint, false);
  // A watercolor stroke is an ordinary stroke again on a page (no ink-only rule).
  owner.sendOp({ kind: 'draw', strokeId: 'wash-1', end: true, points: [{ x: 10, y: 10, pressure: 0.5 }, { x: 60, y: 40, pressure: 0.5 }], settings: { brush: 'watercolor', color: '#3366aa', size: 20, opacity: 1, variation: 0, seed: 1 } });
  await visitor.waitFor((m) => m.type === 'op' && m.op.strokeId === 'wash-1', { timeoutMs: 4000, label: 'the owner\'s stroke' });
});

test('4. a private book stays the team\'s: 404 to strangers, refused joins, no wall post', async () => {
  assert.equal((await call(`/api/sketchbooks/${PRIVATE_BOOK}`)).status, 404);
  assert.equal((await call(`/api/sketchbooks/${PRIVATE_BOOK}`, { token: tok('oct_visitor') })).status, 404);
  const own = await call(`/api/sketchbooks/${PRIVATE_BOOK}`, { token: tok('oct_private') });
  assert.equal(own.status, 200);
  assert.equal(own.json.book.title, 'Our secret pages');
  const stranger = new SimClient(server.wsBase, { room: 'OCTPRIV1', token: tok('oct_visitor') });
  clients.push(stranger);
  await assert.rejects(stranger.connect({ timeoutMs: 4000 }));
  assert.ok(stranger.messages.some((m) => m.type === 'room_blocked' && m.reason === 'book_private'), JSON.stringify(stranger.messages));
  const post = await call('/api/wall', { token: tok('oct_private'), method: 'POST', body: { room: 'OCTPRIV1', title: 'Probe', frames: ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XnR+AAAAAElFTkSuQmCC'], durationMs: 400, userKey: 'dk_probe-device-001' } });
  assert.equal(post.status, 403);
  assert.equal(post.json.error, 'book_private');
});

test('5. the owner still manages the book: invitations, the artist list and visibility', async () => {
  const minted = await call(`/api/sketchbooks/${PUBLIC_BOOK}/invites`, { token: tok(OWNER), method: 'POST' });
  assert.equal(minted.status, 200, minted.text);
  assert.match(minted.json.url, /^\/sketchbook\/invite\/sbk_/);
  const accepted = await call('/api/sketchbooks/accept', { token: tok('oct_artist'), method: 'POST', body: { token: minted.json.token } });
  assert.equal(accepted.status, 200, accepted.text);
  const artist = await enter('OCTPUB02', tok('oct_artist'));
  assert.equal(artist.connected.canPaint, true, 'an invited artist draws on every page');
  const revoked = await call(`/api/sketchbooks/${PUBLIC_BOOK}/artists/revoke`, { token: tok(OWNER), method: 'POST', body: { profileId: 'oct_artist' } });
  assert.equal(revoked.status, 200, revoked.text);
  await artist.waitFor((m) => m.type === 'role_changed' && m.canPaint === false, { timeoutMs: 4000, label: 'the revoked artist loses drawing' });
  const watcher = await enter('OCTPUB02', tok('oct_watcher'));
  const priv = await call(`/api/sketchbooks/${PUBLIC_BOOK}/visibility`, { token: tok(OWNER), method: 'POST', body: { public: false } });
  assert.equal(priv.status, 200, priv.text);
  await watcher.waitFor((m) => m.type === 'room_blocked' && m.reason === 'book_private', { timeoutMs: 4000, label: 'a stranger is shown out when the book goes private' });
  assert.equal((await call(`/api/sketchbooks/${PUBLIC_BOOK}`)).status, 404);
  assert.equal((await call(`/api/sketchbooks/${PUBLIC_BOOK}/visibility`, { token: tok(OWNER), method: 'POST', body: { public: true } })).status, 200);
  assert.equal((await call(`/api/sketchbooks/${PUBLIC_BOOK}`)).status, 200);
});

test('6. a guest book is still saved to the account that signs in on its device', async () => {
  const before = await call(`/api/sketchbooks/by-room/OCTGST07?dk=${GUEST_DEVICE}`);
  assert.equal(before.json.unsaved, true);
  assert.equal(before.json.isGuestOwner, true);
  const saved = await call('/api/sketchbooks/claim', { token: tok('oct_saver'), method: 'POST', body: { token: GUEST_TOKEN } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.bookId, GUEST_BOOK);
  const mine = await call('/api/sketchbooks/mine', { token: tok('oct_saver') });
  assert.equal(mine.json.book.id, GUEST_BOOK);
  assert.equal(mine.json.book.pages[0].room, 'OCTGST07');
  const saver = await enter('OCTGST07', tok('oct_saver'));
  assert.equal(saver.connected.canPaint, true);
  assert.equal(saver.connected.audience, 'artist_public', 'the page is now the account\'s studio page');
  assert.equal((await call('/api/sketchbooks/claim', { token: tok('oct_other'), method: 'POST', body: { token: GUEST_TOKEN } })).status, 404, 'a spent token saves nothing twice');
});

test('7. the October ink room never opens, its mural stays on disk, and it is gone from the lobby', async () => {
  const outcome = new SimClient(server.wsBase, { room: 'INKTOBER' });
  clients.push(outcome);
  await assert.rejects(outcome.connect({ timeoutMs: 4000 }));
  assert.ok(outcome.messages.some((m) => m.type === 'room_blocked' && m.reason === 'room_closed'), JSON.stringify(outcome.messages));
  const spectator = new SimClient(server.wsBase, { room: 'INKTOBER', spectate: true });
  clients.push(spectator);
  await spectator.connect({ timeoutMs: 4000 }).catch(() => {});
  await sleep(300);
  assert.equal(spectator.messages.some((m) => m.type === 'history' || m.type === 'connected'), false, 'no one watches it either');
  assert.equal(existsSync(join(server.dataDir, '.rooms', 'INKTOBER.json')), true, 'the mural is kept');
  assert.equal(JSON.parse(readFileSync(join(server.dataDir, '.rooms', 'INKTOBER.json'), 'utf8')).createdAt > 0, true);
  const lobby = await call('/api/rooms/public');
  assert.equal(JSON.stringify(lobby.json).includes('INKTOBER'), false);
  for (const path of ['/join/INKTOBER', '/live/INKTOBER']) {
    const res = await fetch(server.base + path, { redirect: 'manual' });
    assert.equal(res.status, 301, path);
    assert.equal(new URL(res.headers.get('location'), server.base).pathname, '/rooms', path);
  }
});
