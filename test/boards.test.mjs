// The saved-board index and its rules (server/boards.js), with fakes: no
// server, no files. docs/specs/site.md 3.3, 4.1, 5.1 and 10.1.
//
//   node --test test/boards.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createBoards } from '../server/boards.js';
import { peopleOpCount } from '../server/roomBots.js';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function liveRoom(overrides = {}) {
  return {
    ownerProfileId: 'alice',
    audience: 'friends',
    sketchbook: null,
    productionId: null,
    botPrefs: { doodle: false, gameRoom: false, soloKey: null },
    history: [],
    users: new Map(),
    everJoined: true,
    fromDisk: false,
    createdAt: NOW - HOUR,
    ...overrides,
  };
}

function dormant(id, overrides = {}) {
  return {
    id,
    audience: 'friends',
    ownerProfileId: 'alice',
    sketchbook: null,
    productionId: null,
    solo: false,
    gameRoom: false,
    opCount: 3,
    createdAt: NOW - 10 * 24 * HOUR,
    ...overrides,
  };
}

// A board module over a live map and a dormant list the test can change.
function setup({ live = new Map(), files = [], pairs = new Set(), pairThrows = false, entitled = new Set(), enforced = true, freeLimit = 2, passLimit = 3, now = NOW } = {}) {
  const state = { live, files, now };
  const boards = createBoards({
    liveRooms: () => state.live,
    dormantMetas: () => state.files.filter((meta) => !state.live.has(meta.id)),
    dormantMeta: (code) => state.files.find((meta) => meta.id === code) || null,
    peopleOps: (room) => peopleOpCount(room),
    now: () => state.now,
    isPairRoom: (code) => {
      if (pairThrows) throw new Error('Friends directory unavailable');
      return pairs.has(code);
    },
    isEntitled: (pid) => entitled.has(pid),
    enforced: () => enforced,
    freeLimit,
    passLimit,
  });
  return { boards, state };
}

const op = (userId) => ({ kind: 'draw', strokeId: `s-${userId}`, userId, points: [{ x: 1, y: 1 }] });

test('isBoardFacts: an owned private room is a board; public rooms, studios, pages, films, game rooms and friend rooms are not', () => {
  const { boards } = setup({ pairs: new Set(['FRIEND01']) });
  const base = { ownerProfileId: 'alice', audience: 'friends', sketchbook: null, productionId: null, gameRoom: false, solo: false };
  assert.equal(boards.isBoardFacts('BOARD1', base), true);
  assert.equal(boards.isBoardFacts('BOARD1', { ...base, ownerProfileId: null }), false, 'no owner');
  assert.equal(boards.isBoardFacts('PUBLIC', { ...base, audience: 'kid_safe' }), false, 'public room');
  assert.equal(boards.isBoardFacts('STUDIO', { ...base, audience: 'artist_public' }), false, 'artist studio');
  assert.equal(boards.isBoardFacts('PAGE01', { ...base, sketchbook: { book: 'b1', day: 1 } }), false, 'sketchbook page');
  assert.equal(boards.isBoardFacts('FILM01', { ...base, productionId: 'prod_1' }), false, 'film segment');
  assert.equal(boards.isBoardFacts('SOLO01', { ...base, solo: true, gameRoom: true }), false, 'solo game room');
  assert.equal(boards.isBoardFacts('MESSY1', { ...base, gameRoom: true, solo: false }), false, 'Messy Bots room after its maker signed in (soloKey null)');
  assert.equal(boards.isBoardFacts('FRIEND01', base), false, 'friend-pair room');
  assert.equal(boards.isBoardFacts(null, null), false);
});

test('isBoardFacts: a friends directory that throws reads as a pair room (never counted)', () => {
  const { boards } = setup({ pairThrows: true });
  assert.equal(boards.isBoardFacts('BOARD1', { ownerProfileId: 'alice', audience: 'friends' }), false);
  assert.equal(boards.wouldBeBoard(liveRoom({ ownerProfileId: null }), 'BOARD1'), false);
});

test('usesSlot: a person\'s op counts; an empty board counts for its first day only; paint bot ops never count', () => {
  const { boards } = setup();
  assert.equal(boards.usesSlot({ peopleOps: 1, createdAt: NOW - 400 * 24 * HOUR }, NOW), true, 'one person\'s op');
  assert.equal(boards.usesSlot({ peopleOps: 0, createdAt: NOW - 23 * HOUR }, NOW), true, 'empty, 23 h old');
  assert.equal(boards.usesSlot({ peopleOps: 0, createdAt: NOW - 25 * HOUR }, NOW), false, 'empty, 25 h old');
  assert.equal(boards.usesSlot({ peopleOps: 0, createdAt: 0 }, NOW), false, 'empty, no creation time (older than any limit)');
  assert.equal(boards.usesSlot(null, NOW), false);

  // Through the live facts: bot ops only, 25 h old -> not a slot; one person's op -> a slot.
  const botsOnly = liveRoom({ history: [op('bot:pip'), op('bot:fern:messy')], createdAt: NOW - 25 * HOUR });
  const live = new Map([['BOTS01', botsOnly]]);
  const { boards: withRooms } = setup({ live });
  withRooms.rebuild();
  assert.deepEqual(withRooms.owned('alice'), [{ code: 'BOTS01', usesSlot: false }]);
  botsOnly.history.push(op('u1')); // a plain object without historyGen: bot ops are counted afresh
  assert.deepEqual(withRooms.owned('alice'), [{ code: 'BOTS01', usesSlot: true }]);
});

test('isBrandNewBoard: only an unowned, never-joined, empty private room nobody is in', () => {
  const { boards } = setup({ pairs: new Set(['FRIEND01']) });
  const fresh = () => liveRoom({ ownerProfileId: null, everJoined: false, fromDisk: false, history: [], users: new Map() });
  assert.equal(boards.isBrandNewBoard(fresh(), 'NEW001'), true);
  const cases = {
    owner: { ownerProfileId: 'bob' },
    everJoined: { everJoined: true },
    fromDisk: { fromDisk: true },
    history: { history: [op('u1')] },
    people: { users: new Map([[1, { id: 1 }]]) },
    sketchbook: { sketchbook: { book: 'b1', day: 2 } },
    production: { productionId: 'prod_1' },
    solo: { botPrefs: { doodle: false, gameRoom: true, soloKey: 'a'.repeat(32) } },
    gameRoom: { botPrefs: { doodle: false, gameRoom: true, soloKey: null } },
    public: { audience: 'kid_safe' },
  };
  for (const [name, patch] of Object.entries(cases)) {
    assert.equal(boards.isBrandNewBoard({ ...fresh(), ...patch }, 'NEW001'), false, name);
  }
  assert.equal(boards.isBrandNewBoard(fresh(), 'FRIEND01'), false, 'pair room');
  assert.equal(boards.isBrandNewBoard(null, 'NEW001'), false);
});

test('wouldBeBoard: the board tests without the owner', () => {
  const { boards } = setup({ pairs: new Set(['FRIEND01']) });
  assert.equal(boards.wouldBeBoard(liveRoom({ ownerProfileId: null }), 'NEW001'), true);
  assert.equal(boards.wouldBeBoard(liveRoom({ ownerProfileId: null, botPrefs: { gameRoom: true } }), 'NEW001'), false);
  assert.equal(boards.wouldBeBoard(liveRoom({ ownerProfileId: null }), 'FRIEND01'), false);
  assert.equal(boards.wouldBeBoard(liveRoom({ ownerProfileId: null, audience: 'kid_safe' }), 'NEW001'), false);
});

test('rebuild counts live and dormant rooms once each; a live room shadows its file', () => {
  const live = new Map([
    ['LIVE01', liveRoom()],
    ['BOTH01', liveRoom({ ownerProfileId: 'bob' })], // its file still says alice
    ['PUBLIC', liveRoom({ audience: 'kid_safe' })],
  ]);
  const files = [
    dormant('FILE01'),
    dormant('BOTH01'),
    dormant('GAME01', { gameRoom: true }),
    dormant('STUDIO', { audience: 'artist_public' }),
    dormant('NOBODY', { ownerProfileId: null }),
  ];
  const { boards } = setup({ live, files });
  const ms = boards.rebuild();
  assert.equal(typeof ms, 'number');
  assert.equal(boards.size(), 3);
  assert.deepEqual(boards.owned('alice').map((entry) => entry.code).sort(), ['FILE01', 'LIVE01']);
  assert.deepEqual(boards.owned('bob').map((entry) => entry.code), ['BOTH01']);
  // rebuildFrom with parsed facts (the idle sweep's path) gives the same index.
  assert.equal(boards.rebuildFrom(live, files.filter((meta) => !live.has(meta.id))) >= 0, true);
  assert.equal(boards.size(), 3);
});

test('owned verifies on read: a vanished file and a changed live owner drop out', () => {
  const live = new Map([['LIVE01', liveRoom()]]);
  const files = [dormant('FILE01'), dormant('FILE02')];
  const { boards, state } = setup({ live, files });
  boards.rebuild();
  assert.equal(boards.owned('alice').length, 3);
  state.files = files.filter((meta) => meta.id !== 'FILE02'); // the sweep deleted it without telling us
  live.get('LIVE01').ownerProfileId = 'carol';
  assert.deepEqual(boards.owned('alice').map((entry) => entry.code), ['FILE01']);
  assert.equal(boards.size(), 1, 'the stale codes are gone from the index too');
  assert.deepEqual(boards.owned('carol'), [], 'a changed owner is not silently re-filed');
});

test('add indexes only a board owned by that account; drop forgets it', () => {
  const live = new Map();
  const { boards } = setup({ live });
  const room = liveRoom({ ownerProfileId: 'alice' });
  live.set('ADD001', room);
  assert.equal(boards.add('bob', 'ADD001', room), false, 'not bob\'s room');
  assert.equal(boards.add('alice', 'ADD001', room), true);
  const game = liveRoom({ botPrefs: { doodle: false, gameRoom: true, soloKey: 'b'.repeat(32) } });
  live.set('GAME01', game);
  assert.equal(boards.add('alice', 'GAME01', game), false, 'a Messy Bots room claimed at the door is not a board');
  assert.deepEqual(boards.owned('alice').map((entry) => entry.code), ['ADD001']);
  assert.equal(boards.drop('ADD001'), true);
  assert.deepEqual(boards.owned('alice'), []);
  assert.equal(boards.drop('ADD001'), false);
});

test('ownedRooms lists every room an account owns, any kind, verified on read; boards stay boards only', () => {
  const live = new Map([['LIVEPUB', liveRoom({ audience: 'kid_safe' })]]);
  const files = [
    dormant('BOARD01'),
    dormant('STUDIO1', { audience: 'artist_public' }), // an unlisted artist studio
    dormant('PUBLIC1', { audience: 'kid_safe' }), // a public room it made
    dormant('GAME001', { gameRoom: true }),
    dormant('BOBS001', { ownerProfileId: 'bob' }),
    dormant('NOBODY1', { ownerProfileId: null }),
  ];
  const { boards, state } = setup({ live, files });
  boards.rebuild();
  assert.deepEqual(boards.ownedRooms('alice').sort(), ['BOARD01', 'GAME001', 'LIVEPUB', 'PUBLIC1', 'STUDIO1']);
  assert.deepEqual(boards.owned('alice').map((entry) => entry.code), ['BOARD01'], 'only the board is a board');
  assert.deepEqual(boards.ownedRooms('bob'), ['BOBS001']);
  assert.deepEqual(boards.ownedRooms(''), []);
  // add() files a non-board owned room too (and still answers false for it).
  const studio = liveRoom({ audience: 'artist_public' });
  live.set('STUDIO2', studio);
  assert.equal(boards.add('alice', 'STUDIO2', studio), false);
  assert.ok(boards.ownedRooms('alice').includes('STUDIO2'));
  // drop() and a vanished file both forget the code.
  boards.drop('STUDIO2');
  live.delete('STUDIO2');
  state.files = files.filter((meta) => meta.id !== 'PUBLIC1');
  assert.deepEqual(boards.ownedRooms('alice').sort(), ['BOARD01', 'GAME001', 'LIVEPUB', 'STUDIO1']);
  // A changed owner is not re-filed under the old one.
  live.get('LIVEPUB').ownerProfileId = 'carol';
  assert.deepEqual(boards.ownedRooms('alice').sort(), ['BOARD01', 'GAME001', 'STUDIO1']);
});

test('quota: free, Jam Pass, Jam Pass with no cap, and not enforced', () => {
  const files = [
    dormant('A1'), dormant('A2'), dormant('A3'),
    dormant('EMPTY1', { opCount: 0, createdAt: NOW - 30 * HOUR }), // listed, but no longer uses a slot
    dormant('P1', { ownerProfileId: 'pass' }), dormant('P2', { ownerProfileId: 'pass' }), dormant('P3', { ownerProfileId: 'pass' }),
  ];
  const entitled = new Set(['pass']);

  const free = setup({ files, entitled });
  free.boards.rebuild();
  assert.deepEqual(free.boards.quota('alice'), { owned: 3, limit: 2, enforced: true, full: true, plan: 'free' }, 'over the limit: every board kept, full');
  assert.deepEqual(free.boards.owned('alice').find((entry) => entry.code === 'EMPTY1'), { code: 'EMPTY1', usesSlot: false });
  assert.deepEqual(free.boards.quota('pass'), { owned: 3, limit: 3, enforced: true, full: true, plan: 'jam_pass' });
  assert.deepEqual(free.boards.quota('nobody'), { owned: 0, limit: 2, enforced: true, full: false, plan: 'free' });
  assert.equal(free.boards.limitFor('alice'), 2);
  assert.equal(free.boards.limitFor('pass'), 3);

  const noCap = setup({ files, entitled, passLimit: 0 });
  noCap.boards.rebuild();
  assert.deepEqual(noCap.boards.quota('pass'), { owned: 3, limit: null, enforced: true, full: false, plan: 'jam_pass' });

  const off = setup({ files, entitled, enforced: false });
  off.boards.rebuild();
  assert.deepEqual(off.boards.quota('alice'), { owned: 3, limit: null, enforced: false, full: false, plan: 'free' });
  assert.equal(off.boards.enforced(), false);
  assert.equal(off.boards.limitFor('alice'), null);

  const throwing = createBoards({
    liveRooms: () => new Map(), dormantMetas: () => [], dormantMeta: () => null, peopleOps: () => 0,
    isEntitled: () => { throw new Error('billing down'); }, enforced: () => true, freeLimit: 2, passLimit: 3,
  });
  assert.deepEqual(throwing.quota('alice'), { owned: 0, limit: 2, enforced: true, full: false, plan: 'free' });
  assert.deepEqual(throwing.quota(''), { owned: 0, limit: null, enforced: true, full: false, plan: 'free' });
});

// ---- Ownership guard (docs/specs/site.md 3.3, reviewer) ------------------------------
// A missed ADD is not self-healing: an account would be under-counted. So every
// place server.js gives a room (or book) an owner is listed here, and each one
// that can make a board must be followed by boards.add. A new assignment fails
// this test until it is classified.
const OWNER_ASSIGNMENTS = new Map([
  // statement (trimmed line)                                                  -> [kind, where]
  ['room.ownerProfileId = user.profileId;', ['board', 'the join claim (first signed-in person in an unowned private room)']],
  ['if (user.profileId) fork.ownerProfileId = user.profileId;', ['board', "fork_private (a private copy of a public room)"]],
  ['if (identity) room.ownerProfileId = identity.profileId;', ['board', 'POST /api/rooms']],
  ['if (partOwner) segmentRoom.ownerProfileId = partOwner;', ['board', 'production_add_segment (a film part: one board per film)']],
  ['room.ownerProfileId = null;', ['never', 'stampSketchbookPageRoom']],
  ['room.ownerProfileId = book.ownerProfileId;', ['never', 'stampSketchbookPageRoom (sketchbook pages)']],
  ['data.ownerProfileId = book.ownerProfileId;', ['never', 'flipPageRoomToStudio (sketchbook pages)']],
  ['live.ownerProfileId = book.ownerProfileId;', ['never', 'flipPageRoomToStudio (sketchbook pages)']],
  ['book.ownerProfileId = String(pid);', ['never', 'adoptGuestBook (a book, not a room)']],
]);

test('ownership guard: every ownerProfileId assignment in server.js is classified, and board-making ones call boards.add', () => {
  const lines = readFileSync(new URL('../server.js', import.meta.url), 'utf8').split('\n');
  const found = [];
  lines.forEach((line, index) => {
    if (/\.ownerProfileId\s*=(?!=)/.test(line)) found.push({ statement: line.trim(), index });
  });
  const unknown = found.filter((entry) => !OWNER_ASSIGNMENTS.has(entry.statement));
  assert.deepEqual(
    unknown.map((entry) => `server.js:${entry.index + 1} ${entry.statement}`),
    [],
    'a new ownerProfileId assignment: classify it here, and if it can make a board, call boards.add right after it',
  );
  const counts = new Map();
  for (const entry of found) counts.set(entry.statement, (counts.get(entry.statement) || 0) + 1);
  for (const [statement, [, where]] of OWNER_ASSIGNMENTS) {
    assert.equal(counts.get(statement), 1, `exactly one "${statement}" (${where}) in server.js`);
  }
  for (const entry of found) {
    const [kind, where] = OWNER_ASSIGNMENTS.get(entry.statement);
    if (kind !== 'board') continue;
    const next = lines.slice(entry.index, entry.index + 3).join('\n');
    assert.match(next, /boards\.add\(/, `${where} (server.js:${entry.index + 1}) must call boards.add right after giving the room an owner`);
  }
});

test('rebuild reports the whole build, reading the room files included; quota can reuse an owned() answer', () => {
  const files = [dormant('FILE01'), dormant('FILE02', { opCount: 0 })];
  const slow = createBoards({
    liveRooms: () => new Map(),
    dormantMetas: () => {
      const until = performance.now() + 30; // stands in for reading thousands of room files
      while (performance.now() < until) { /* busy */ }
      return files;
    },
    dormantMeta: (code) => files.find((meta) => meta.id === code) || null,
    peopleOps: (room) => peopleOpCount(room),
    now: () => NOW,
    isPairRoom: () => false,
    isEntitled: () => false,
    enforced: () => true,
    freeLimit: 2,
    passLimit: 3,
  });
  assert.ok(slow.rebuild() >= 30, 'the file reads are in the reported time');
  const owned = slow.owned('alice');
  assert.deepEqual(slow.quota('alice', owned), slow.quota('alice'));
  assert.deepEqual(slow.quota('alice', []), { owned: 0, limit: 2, enforced: true, full: false, plan: 'free' }, 'the list given is the one counted');
});

// ---- Films count as one board (owner decision, 2026-11-26) ------------------------------

test('films: a board turned into a film still counts once, its parts never add a slot, two films count two', () => {
  const board = liveRoom({ history: [op('alice')], createdAt: NOW - 30 * 24 * HOUR });
  const other = liveRoom({ history: [op('alice')], createdAt: NOW - 20 * 24 * HOUR });
  const live = new Map([['BOARD1', board], ['BOARD2', other]]);
  const { boards } = setup({ live, freeLimit: 2 });
  boards.rebuild();
  assert.deepEqual(boards.quota('alice'), { owned: 2, limit: 2, enforced: true, full: true, plan: 'free' });
  // set_animation + production_create: the board becomes Part 1 of a film.
  board.productionId = 'film1';
  assert.equal(boards.add('alice', 'BOARD1', board), false, 'no longer a board');
  assert.deepEqual(boards.owned('alice').map((entry) => entry.code), ['BOARD2']);
  assert.deepEqual(boards.films('alice'), [{ film: 'film1', code: 'BOARD1', parts: ['BOARD1'], usesSlot: true }]);
  assert.equal(boards.quota('alice').owned, 2, 'turning a board into a film frees no slot');
  assert.equal(boards.quota('alice').full, true);
  // Three new parts, empty, made now: still one film.
  for (const code of ['PART2', 'PART3', 'PART4']) {
    const part = liveRoom({ productionId: 'film1', createdAt: NOW - 1000, everJoined: false });
    live.set(code, part);
    boards.add('alice', code, part);
  }
  assert.equal(boards.quota('alice').owned, 2, 'parts of the same film take no second slot');
  assert.deepEqual(boards.films('alice')[0].parts, ['BOARD1', 'PART2', 'PART3', 'PART4'], 'oldest part first');
  assert.equal(boards.films('alice')[0].code, 'BOARD1', 'the board it was made from stands for the film');
  assert.equal(boards.ownsFilm('alice', 'film1'), true);
  assert.equal(boards.ownsFilm('bob', 'film1'), false);
  // A second film.
  other.productionId = 'film2';
  boards.add('alice', 'BOARD2', other);
  assert.equal(boards.quota('alice').owned, 2, 'two films count two');
  assert.equal(boards.owned('alice').length, 0);
  // The same counts after a rebuild from the room files (dormant metas carry productionId).
  const files = [...live].map(([id, room]) => dormant(id, { productionId: room.productionId, opCount: room.history.length, createdAt: room.createdAt }));
  const fromFiles = setup({ files, freeLimit: 2 }).boards;
  fromFiles.rebuild();
  assert.deepEqual(fromFiles.films('alice').map((entry) => [entry.film, entry.parts.length, entry.usesSlot]).sort(), [['film1', 4, true], ['film2', 1, true]]);
  assert.equal(fromFiles.quota('alice').owned, 2);
});

test('films: an empty film stops using its slot after a day like a board; a part that leaves the film or the account is healed on read', () => {
  const live = new Map([
    ['EMPTY1', liveRoom({ productionId: 'quiet', createdAt: NOW - 3 * 24 * HOUR })],
    ['EMPTY2', liveRoom({ productionId: 'quiet', createdAt: NOW - 2 * 24 * HOUR })],
    ['DRAWN1', liveRoom({ productionId: 'busy', createdAt: NOW - 3 * 24 * HOUR })],
    ['DRAWN2', liveRoom({ productionId: 'busy', history: [op('alice')], createdAt: NOW - 2 * 24 * HOUR })],
  ]);
  const { boards } = setup({ live, freeLimit: 5 });
  boards.rebuild();
  const byFilm = Object.fromEntries(boards.films('alice').map((entry) => [entry.film, entry.usesSlot]));
  assert.deepEqual(byFilm, { quiet: false, busy: true }, 'a film uses a slot when any part does');
  assert.equal(boards.quota('alice').owned, 1);
  live.get('DRAWN2').ownerProfileId = 'carol'; // someone else's now
  assert.deepEqual(boards.films('alice').find((entry) => entry.film === 'busy').parts, ['DRAWN1']);
  assert.equal(boards.ownsFilm('carol', 'busy'), false, 'only filed for carol once carol claims it (boards.add)');
  live.delete('EMPTY2');
  assert.deepEqual(boards.films('alice').find((entry) => entry.film === 'quiet').parts, ['EMPTY1'], 'a part that is gone drops out');
  boards.drop('EMPTY1');
  assert.equal(boards.films('alice').some((entry) => entry.film === 'quiet'), false);
});

test('films: wouldCount at the door: a board, or a part of a film the account has no part of yet', () => {
  const live = new Map([['MINE01', liveRoom({ productionId: 'mine', history: [op('alice')] })]]);
  const { boards } = setup({ live, pairs: new Set(['FRIEND01']) });
  boards.rebuild();
  const unowned = (overrides) => liveRoom({ ownerProfileId: null, ...overrides });
  assert.equal(boards.wouldCount(unowned({}), 'NEW001', 'alice'), true, 'a would-be board');
  assert.equal(boards.wouldCount(unowned({ productionId: 'mine' }), 'PART09', 'alice'), false, 'a part of a film alice has a part of');
  assert.equal(boards.wouldCount(unowned({ productionId: 'theirs' }), 'PART10', 'alice'), true, 'a part of a film alice has no part of');
  assert.equal(boards.wouldCount(unowned({ productionId: 'theirs', botPrefs: { gameRoom: true } }), 'PART11', 'alice'), false, 'game rooms never count');
  assert.equal(boards.wouldCount(unowned({ productionId: 'theirs', audience: 'kid_safe' }), 'PART12', 'alice'), false);
  assert.equal(boards.wouldCount(unowned({}), 'FRIEND01', 'alice'), false, 'friend-pair rooms never count');
  assert.equal(boards.isFilmPartFacts('PART13', { ownerProfileId: 'alice', audience: 'friends', productionId: 'f' }), true);
  assert.equal(boards.isFilmPartFacts('PART14', { ownerProfileId: null, audience: 'friends', productionId: 'f' }), false);
});
