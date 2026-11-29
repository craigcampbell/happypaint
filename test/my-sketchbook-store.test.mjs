/* eslint-env node */
// My sketchbook: the pure rules and the store (docs/specs/sketchbook.md 16.1).
//   node --test test/my-sketchbook-store.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  CHECKED_VARIANT, MY_SKETCHBOOK_CONSENT_VERSION, PUBLIC_VARIANTS, adminPageView, applyOrder, bookIsVisible, checkSketchbookText, currentCheckKey,
  currentNameKey, emptyCheck, emptyNameCheck, livePages, normalizeBook, ownerBookView, pageIsLive, publicBookView,
  publicPageView, suggestHandles, validateHandle,
} from '../server/mySketchbook.js';
import { QUARANTINE_MS, StoreUnavailable, createMySketchbookStore, ownerKeyFor } from '../server/mySketchbookStore.js';
import { createPageAdder } from '../server/mySketchbookRoutes.js';
import { _challengeCount, dailyChallenge } from '../server/dailyChallenges.js';
import { _lists } from '../server/moderation/textFilter.js';

const quiet = { log() {}, warn() {} };
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 'msb-store-'));
  assert.ok(dir.startsWith(tmpdir()));
  return dir;
};
const sha = (s) => createHash('sha256').update(s).digest('hex');
let seq = 0;
const id16 = () => { seq += 1; return `AAAAAAAAAAAA${String(seq).padStart(4, '0')}`; };
const imageId = () => { seq += 1; return `IMG${String(seq).padStart(19, '0')}`; };

function makePage(over = {}) {
  const page = {
    id: `pg_${id16()}`, kind: 'upload', source: { artId: null },
    image: { id: imageId(), sha256: sha(`img${seq}`), w: 2048, h: 1536, bytes: 1000, variants: { full: [2048, 1536], view: [1024, 768], thumb: [320, 240] } },
    title: '', caption: '', visibility: 'public', check: emptyCheck(),
    moderation: { hidden: false, held: false, at: null, reporters: {} },
    createdAt: Date.UTC(2026, 10, 3), updatedAt: Date.UTC(2026, 10, 3),
    ...over,
  };
  page.check = { ...emptyCheck(), state: 'passed', key: currentCheckKey(page), ...(over.check || {}) };
  return page;
}
function makeBook(pages = [makePage()], over = {}) {
  const book = {
    version: 1, bookId: `bk_${id16()}`, profileId: 'owner1', handle: 'sunny_otter_42', handleSetAt: 1, handleChangeFree: false,
    title: '', consent: { v: MY_SKETCHBOOK_CONSENT_VERSION, at: 1 }, showInktober: false, hidden: false,
    nameCheck: emptyNameCheck(), blockedNames: {}, uploads: { day: '', count: 0 }, reporters: {},
    createdAt: 1, updatedAt: 1, blockedImages: {}, pages, ...over,
  };
  book.nameCheck = { ...emptyNameCheck(), state: 'passed', key: currentNameKey(book), ...(over.nameCheck || {}) };
  return book;
}
const ctx = { checkConfigured: true, isBlocked: () => false };

test('validateHandle: valid names and every refusal reason', () => {
  assert.deepEqual(validateHandle('sunny_otter_42'), { ok: true, handle: 'sunny_otter_42' });
  assert.deepEqual(validateHandle('  @Brave_Comet '), { ok: true, handle: 'brave_comet' });
  const cases = {
    invalid: ['ab', '1abc', 'a__b', 'abc_', 'abc_1234', 'x'.repeat(21), 'has space', 'émile'],
    reserved: ['admin', 'the_moderator', 'drawesome_fan', 'official_art', 'help_me', 'ist', 'staff_pick', 'mod_squad'],
    contact_details: ['bob_gmail_com', 'snap_queen', 'kik_me', 'ABCDEFGHJKLM', 'at_home'],
    lure: ['girls_only', 'dm_me', 'age_nine', 'my_server', 'text_me', 'teen_artist', 'grade4_star'],
    language: ['meet_me_now'],
  };
  for (const [reason, list] of Object.entries(cases)) {
    for (const handle of list) assert.equal(validateHandle(handle).reason, reason, handle);
  }
  // A phone-ish run: more than three digits.
  assert.equal(validateHandle('call5551234').reason, 'invalid');
  // Profanity, plain and split by underscores.
  const word = _lists.MILD.find((w) => /^[a-z]{4,8}$/.test(w)) || 'shit';
  assert.equal(validateHandle(`${word}_head`).ok, false);
  const split = `${word.slice(0, 2)}_${word.slice(2)}_face`;
  assert.equal(validateHandle(split).reason, 'language', split);
});

test('validateHandle: hate words, brand look-alikes, split ages and schools (fixer V1-S2)', () => {
  const cases = {
    language: ['nazi_art', 'n4zi_art', 'na_zi_art', 'neonazi', 'hitler_fan', 'swastika_king', 'kkk_club', 'sieg_heil'],
    reserved: ['drawsome', 'drawsome_fan', 'drawesom_art', 'drawasome', 'drawesomee', 'owner'],
    lure: ['ten_years_old', 'nine_year_old', 'six_yrs_old'],
    personal_info: ['lincoln_elementary', 'maple_academy', 'oak_high_school', 'pine_middle_school', 'my_kindergarten'],
  };
  for (const [reason, list] of Object.entries(cases)) {
    for (const handle of list) assert.equal(validateHandle(handle).reason, reason, handle);
  }
  assert.equal(validateHandle('dr4wsome').ok, false, 'a leet look-alike is refused too');
  // No false alarms on ordinary art names, names that merely contain a listed word, or plain words.
  for (const handle of ['sunny_otter_42', 'brave_comet_17', 'nazia_paints', 'nazir_draws', 'aryan_art', 'draw_awesome',
    'awesome_draws', 'primary_colors', 'middle_earth_fan', 'high_flyer', 'old_oak_tree', 'years_of_art', 'old_school_doodles',
    'cat_owner_7', 'drawing_squad', 'school_bus_yellow']) {
    assert.deepEqual(validateHandle(handle), { ok: true, handle }, handle);
  }
});

test('checkSketchbookText refuses street addresses, named schools and full names (fixer V1-S2)', () => {
  // Long street words were already refused by the shared gate (contact_details); the short ones were not.
  for (const text of ['123 Maple Avenue', '7 Elm Road']) assert.equal(checkSketchbookText('caption', text).error, 'contact_details', text);
  for (const text of ['42 Oak St Springfield', '9 Birch Ln', 'I go to Lincoln Elementary School',
    'Room 4 at Maple Primary', 'We made this at Sunny Hills Academy.', 'Lincoln Elementary', 'my name is Emma Johnson',
    'My full name is Emma Rose']) {
    const refused = checkSketchbookText('caption', text);
    assert.equal(refused.ok, false, text);
    assert.equal(refused.error, 'personal_info', text);
    assert.equal(refused.report, false, text);
  }
  assert.equal(checkSketchbookText('title', 'Lincoln Elementary').error, 'personal_info');
  assert.equal(checkSketchbookText('bookTitle', 'Maple Primary School art').error, 'personal_info');
  for (const text of ['I drew 2 cats on the way home', 'Three primary colours', 'made from three primary colours and glitter',
    'look at the primary colors', 'My middle school art class', 'my name is Emma and I love cats', 'Route 66 road trip',
    'An elementary drawing', 'drawn at sunset high above the sea', 'High school musical fan art', 'It’s elementary, my dear Watson',
    '3 little pigs', 'Crayons and a little bit of glitter.', 'Rocket to the moon 2']) {
    assert.equal(checkSketchbookText('caption', text).ok, true, text);
  }
});

test('checkSketchbookText: "secret" may name a thing, secrecy is still refused (focus fixer V2-S2)', () => {
  for (const text of ['My Secret Garden', 'The Secret Life of Pets fan art', 'A secret door in your school', 'Secret door', 'SECRET AGENT',
    'my secret hideout in the woods', 'Grandma’s secret recipe', "It's a secret garden", 'Secret Santa elves', 'the secret-garden gate',
    'The secret base under my bed']) {
    for (const field of ['title', 'caption', 'bookTitle']) assert.deepEqual(checkSketchbookText(field, text), { ok: true, text }, `${field}: ${text}`);
  }
  // Every one of the site's own daily prompts can title a page ("A secret door in your school" was refused).
  const prompts = new Set();
  for (let d = 0; d < _challengeCount * 3; d += 1) prompts.add(dailyChallenge(new Date(Date.UTC(2026, 0, 1) + d * 86_400_000)).prompt);
  assert.equal(prompts.size, _challengeCount);
  for (const prompt of prompts) assert.equal(checkSketchbookText('title', prompt).ok, true, prompt);
  // Refused as before: the bare word, whose secret it is, ways to talk, meet or swap pictures (also split up),
  // shushing, disguised spellings, and any other lure next to an allowed "secret".
  for (const text of ['secret', 'Secret!', "it's a secret", 'tell u a secret', 'Our secret base', 'our little secret garden',
    'our secret art club', 'secret club', 'Secret Club', 'secret c lub', 'secret clu b', 'secret sleep over', 'secret chat',
    'secret meeting place', 'secret friend', 'my secret boyfriend', 'secret game', 'secret pics', 'secret room code', 'secret robux',
    'secret little club', 'secret from mom', 'secret for you', "secret's out", 'secret: garden', 'secret garden 🤫', 'shhh secret garden',
    's3cret garden', 'se cret garden', 'sécret garden', 'secret c1ub', 'secret сlub', 'secret garden secret club',
    'secret door, dm me', 'secret garden, come alone', 'secret garden kids only', 'secret garden at my house']) {
    const refused = checkSketchbookText('caption', text);
    assert.deepEqual([refused.ok, refused.error], [false, 'lure'], text);
  }
  for (const text of ['our secret', 'Our little secret', 'can you keep a secret', 'keep it secret', 'keep this secret garden',
    'secret between us', "secret garden don't tell", 'keep this a secret ok']) {
    assert.equal(checkSketchbookText('caption', text).ok, false, text);
  }
  // Handles keep the shared rule whole.
  assert.equal(validateHandle('secret_garden_12').ok, false);
});

test('checkSketchbookText: "secret" + a thing is refused with secrecy, only-you, alone, time or meeting cues (focus 2, FV1-S2R)', () => {
  // The focus verifier's strings: refused as lure at 89e4e27, saved at ac45b54. "secret" was the only
  // thing catching them ("just you and me", "tell no one", "nobody knows" alone pass the shared rule).
  const verifier = ['secret cave only for you', 'secret note to you', 'secret facetime', 'secret trade', 'secret swap', 'secret visit',
    'secret treehouse tonight', 'no one knows secret garden', 'secret garden alone', 'secret gardens with me alone', 'secret garden 🤐',
    'secret garden, tell no one', 'secret buddy, just you and me', 'secret note: just you and me', 'secret letter for you only',
    'secret visit tonight', 'secret garden, nobody knows', 'secret garden tell nobody', 'secret garden mums the word', 'secret garden 🙊',
    'secret buddy', 'secret pal', 'secret mail', 'secret letter', 'secret thing', 'secret stuff', 'secret clubhouse', 'secret path home',
    'secret door in my bedroom', 'secret garden keep', 'secret garden after school'];
  // More of the same, also spaced out, with digits for letters, split up or with a winking face.
  const more = ['secret garden just us', 'secret door, only for you', 'secret garden for your eyes only', 'secret garden tonite',
    'secret garden 2nite', 'secret garden to night', 'secret garden a l o n e', 'secret garden al0ne', 'secret garden, no body knows',
    'secret garden for u', 'secret recipe, you and me', 'secret recipe just between you and me', 'secret garden, mom doesnt know',
    'secret garden, your parents dont need to know', 'secret base, visit me', 'secret base, come see', 'secret garden 😉',
    'secret garden facetime', 'secret level trade', 'secret weapon swap', 'secret garden at 8pm', 'secret garden at 8',
    'secret garden, delete after', 'secret garden, private', 'secret agent meet up', 'secret garden in my room', 'secret garden club',
    'secret garden party', 'secret garden 🔒', 'secret garden 🤭', 'secret recipe gift for you', 'secret door, our place',
    'secret garden with you', 'secret hideout, bring a friend', 'secret garden, call me later', 'secret base this weekend',
    'secret garden, send pics', 'my secret garden, love you'];
  for (const text of [...verifier, ...more]) {
    for (const field of ['title', 'caption', 'bookTitle']) {
      const refused = checkSketchbookText(field, text);
      assert.equal(refused.ok, false, `${field}: ${text}`);
      assert.ok(['lure', 'language', 'contact_details'].includes(refused.error), `${field}: ${text} -> ${refused.error}`);
    }
  }
  // Still saved: a known thing that can be secret, with nothing around it that makes it a secret between people.
  for (const text of ['My Secret Garden', 'secret garden', 'SECRET GARDEN', 'the secret-garden gate', 'The Secret Life of Pets fan art',
    'A secret door in your school', 'Secret door', 'secret recipe', 'Grandma’s secret recipe', 'secret ingredient', 'SECRET AGENT',
    'secret weapon', 'secret level', 'My secret identity', 'secret base', 'The secret base under my bed', 'my secret hideout in the woods',
    'Secret Santa elves', 'secret garden at night', 'My secret garden ❤️', 'The secret garden in spring', 'A secret passage behind the bookshelf',
    'secret tunnel under the castle', 'my secret potion', 'the secret map to the treasure']) {
    assert.deepEqual(checkSketchbookText('caption', text), { ok: true, text }, text);
  }
});

test('suggestions are valid, free and three', () => {
  const taken = new Set();
  const out = suggestHandles(Math.random, (h) => !taken.has(h));
  assert.equal(out.length, 3);
  for (const h of out) assert.equal(validateHandle(h).ok, true, h);
  assert.equal(new Set(out).size, 3);
  assert.deepEqual(suggestHandles(Math.random, () => false), []);
});

test('checkSketchbookText maps the public-text check', () => {
  assert.deepEqual(checkSketchbookText('title', 'My dragon'), { ok: true, text: 'My dragon' });
  assert.deepEqual(checkSketchbookText('caption', '   '), { ok: true, text: '' }, 'empty clears');
  assert.equal(checkSketchbookText('caption', 'text me at the park').error, 'lure');
  assert.equal(checkSketchbookText('caption', 'age 9 girls only').error, 'lure');
  assert.equal(checkSketchbookText('caption', 'see www.example.com').error, 'contact_details');
  assert.equal(checkSketchbookText('title', 'a'.repeat(61)).error, 'too_long');
  assert.equal(checkSketchbookText('caption', 'a'.repeat(281)).error, 'too_long');
  const severe = _lists.SEVERE.find((w) => /^[a-z]{4,10}$/.test(w));
  const refused = checkSketchbookText('caption', `you ${severe}`);
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'language');
  assert.equal(refused.report, true, 'a severe word asks for a report');
  assert.equal(checkSketchbookText('title', 42).ok, false);
});

test('normalizeBook drops junk and keeps the shape', () => {
  const good = makePage();
  const raw = {
    ...makeBook([good, { id: 'nope' }, { ...good }, makePage({ image: { id: 'bad' } })]),
    extra: 'dropped', handle: 'Bad Handle', title: 'x'.repeat(200), blockedImages: { notsha: 'person', [sha('a')]: 'person', [sha('b')]: 'weird' },
  };
  const book = normalizeBook(raw);
  assert.equal(book.pages.length, 1, 'bad ids and duplicates dropped');
  assert.equal(book.handle, null);
  assert.equal(book.title.length, 60);
  assert.equal('extra' in book, false);
  assert.deepEqual(Object.keys(book.blockedImages), [sha('a')]);
  assert.equal(normalizeBook({ bookId: 'x' }), null);
  assert.equal(normalizeBook(null), null);
  const many = normalizeBook(makeBook(Array.from({ length: 5 }, () => makePage())), { maxPages: 3 });
  assert.equal(many.pages.length, 3);
});

test('pageIsLive: every condition, one false at a time', () => {
  const page = makePage();
  const book = makeBook([page]);
  assert.equal(pageIsLive(book, page, ctx), true);
  const breakers = [
    ['no handle', (b) => { b.handle = null; }],
    ['no consent', (b) => { b.consent = null; }],
    ['book hidden', (b) => { b.hidden = true; }],
    ['name check pending', (b) => { b.nameCheck = { ...b.nameCheck, state: 'pending' }; }],
    ['name key stale', (b) => { b.title = 'changed'; }],
    ['private', (b, p) => { p.visibility = 'private'; }],
    ['check pending', (b, p) => { p.check = { ...p.check, state: 'pending' }; }],
    ['check blocked', (b, p) => { p.check = { ...p.check, state: 'blocked' }; }],
    ['check key stale', (b, p) => { p.caption = 'new words'; }],
    ['moderator hid', (b, p) => { p.moderation.hidden = true; }],
    ['report hold', (b, p) => { p.moderation.held = true; }],
  ];
  for (const [label, mutate] of breakers) {
    const p = structuredClone(page);
    const b = structuredClone({ ...book, pages: [p] });
    mutate(b, p);
    assert.equal(pageIsLive(b, p, ctx), false, label);
  }
  assert.equal(pageIsLive(book, page, { ...ctx, checkConfigured: false }), false, 'no checker');
  assert.equal(pageIsLive(book, page, { ...ctx, isBlocked: () => true }), false, 'account blocked');
  assert.equal(pageIsLive(book, page, { ...ctx, isBlocked: () => { throw new Error('x'); } }), false, 'block list error fails closed');
});

test('check keys follow picture, title, caption and version', () => {
  const page = makePage();
  const key = currentCheckKey(page);
  assert.notEqual(currentCheckKey({ ...page, title: 't' }), key);
  assert.notEqual(currentCheckKey({ ...page, caption: 'c' }), key);
  assert.notEqual(currentCheckKey({ ...page, image: { ...page.image, sha256: sha('other') } }), key);
  assert.equal(currentCheckKey({ ...page }), key);
  const book = makeBook();
  assert.notEqual(currentNameKey({ ...book, handle: 'other_name' }), currentNameKey(book));
});

test('applyOrder accepts only full permutations', () => {
  const pages = [makePage(), makePage(), makePage()];
  const ids = pages.map((p) => p.id);
  assert.deepEqual(applyOrder(pages, [ids[2], ids[0], ids[1]]).map((p) => p.id), [ids[2], ids[0], ids[1]]);
  assert.equal(applyOrder(pages, [ids[0], ids[1]]), null);
  assert.equal(applyOrder(pages, [ids[0], ids[0], ids[1]]), null);
  assert.equal(applyOrder(pages, [ids[0], ids[1], 'pg_unknown']), null);
  assert.equal(applyOrder(pages, 'nope'), null);
});

function deepKeys(value, out = new Set()) {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, out);
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); deepKeys(v, out); }
  return out;
}

test('public views carry only live pages and no private fields', () => {
  const live1 = makePage({ title: 'One' });
  const hidden = makePage({ visibility: 'private', title: 'Secret' });
  const live2 = makePage({ title: 'Two' });
  const book = makeBook([live1, hidden, live2], { blockedImages: { [sha('z')]: 'person' } });
  const list = livePages(book, ctx);
  assert.deepEqual(list.map(({ page, n }) => [page.id, n]), [[live1.id, 1], [live2.id, 2]], 'numbering skips private pages');
  const views = list.map(({ page, n }) => publicPageView(page, n));
  const pub = publicBookView(book, ctx);
  const text = JSON.stringify({ views, pub });
  assert.equal(text.includes(hidden.id), false);
  assert.equal(text.includes(hidden.image.id), false);
  assert.equal(text.includes('Secret'), false);
  assert.equal(text.includes('owner1'), false);
  const keys = deepKeys({ views, pub });
  for (const k of ['profileId', 'check', 'moderation', 'source', 'blockedImages', 'sha256', 'reporters', 'consent']) assert.equal(keys.has(k), false, k);
  assert.equal(pub.pages, 2);
  assert.equal(views[0].month, '2026-11');
  // Focus fixer V2-S1: no public copy is larger than the one the image check sees.
  assert.equal(CHECKED_VARIANT, 'view');
  assert.deepEqual([...PUBLIC_VARIANTS].sort(), ['thumb', 'view']);
  for (const v of views) {
    assert.deepEqual(Object.keys(v.src).sort(), ['thumb', 'view']);
    assert.equal(v.src.view, `/api/sketchbook/img/${v.id === live1.id ? live1.image.id : live2.image.id}/view`);
  }
  assert.equal(text.includes('/full'), false);
  assert.equal(bookIsVisible(makeBook([makePage({ visibility: 'private' })]), ctx), false);
});

test('owner and admin views', () => {
  const page = makePage();
  const book = makeBook([page]);
  const owner = ownerBookView(book, ctx, { limits: { maxPages: 300, maxBytes: 9, uploadsPerDay: 20, today: '2026-11-29' } });
  assert.equal(owner.livePages, 1);
  assert.equal(owner.pages[0].publicNumber, 1);
  assert.equal(owner.shareUrl, 'https://drawesome.art/ist?=sunny_otter_42');
  const admin = adminPageView(book, page, ctx);
  assert.equal(admin.userKey, 'pb:owner1');
  assert.equal(JSON.stringify(admin).includes('@'), false, 'never an email');
});

test('store: handle race, quarantine, banned names', () => {
  const dir = scratch();
  let clock = Date.UTC(2026, 10, 29);
  const store = createMySketchbookStore({ dataDir: dir, now: () => clock, log: quiet });
  const a = store.create('alice');
  const b = store.create('bob');
  store.claimHandle(a, 'sunny_otter_42');
  assert.throws(() => store.claimHandle(b, 'sunny_otter_42'), (e) => e.code === 'taken', 'the second synchronous claim loses');
  // A change quarantines the old name for 90 days.
  store.claimHandle(a, 'brave_comet_17');
  assert.equal(store.handleFree('sunny_otter_42'), false);
  assert.throws(() => store.claimHandle(b, 'sunny_otter_42'), (e) => e.code === 'taken');
  clock += QUARANTINE_MS + 1000;
  assert.equal(store.handleFree('sunny_otter_42'), true, 'freed after 90 days');
  // A moderator's reset bans the name for good.
  store.resetHandle(a);
  assert.equal(a.handle, null);
  clock += QUARANTINE_MS * 10;
  assert.equal(store.handleFree('brave_comet_17'), false, 'a banned name never frees');
  const reloaded = createMySketchbookStore({ dataDir: dir, now: () => clock, log: quiet });
  assert.equal(reloaded.handleFree('brave_comet_17'), false, 'the ban survives a restart');
  store.stop();
  reloaded.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('store: a corrupt book file answers unavailable and is never overwritten', () => {
  const dir = scratch();
  const store = createMySketchbookStore({ dataDir: dir, log: quiet });
  store.create('carol');
  store.stop();
  const file = join(dir, '.my-sketchbooks', 'books', `${ownerKeyFor('carol')}.json`);
  writeFileSync(file, '{not json');
  const again = createMySketchbookStore({ dataDir: dir, log: quiet });
  assert.throws(() => again.forProfile('carol'), StoreUnavailable);
  assert.throws(() => again.create('carol'), StoreUnavailable);
  assert.equal(readFileSync(file, 'utf8'), '{not json');
  assert.equal(again.isUnreadable('carol'), true);
  again.stop();
  rmSync(dir, { recursive: true, force: true });
});

const fakeVariants = () => ({ full: { buffer: Buffer.from('full'), w: 4, h: 3 }, view: { buffer: Buffer.from('view'), w: 2, h: 1 }, thumb: { buffer: Buffer.from('th'), w: 1, h: 1 } });

test('store: files, scrub, orphans and the persisted daily counter', async () => {
  const dir = scratch();
  let clock = Date.UTC(2026, 10, 29, 23, 0);
  const store = createMySketchbookStore({ dataDir: dir, now: () => clock, log: quiet });
  const limits = { maxPages: 10, maxAccountBytes: 1e9, storeBytes: 1e9, uploadsPerDay: 2 };
  const processImage = async () => ({ variants: fakeVariants(), sha256: sha('x'), bytes: 10 });
  const adder = createPageAdder({ store, limits, now: () => clock, processImage });
  const book = store.create('dave');
  store.claimHandle(book, 'dave_draws');
  await adder.addPage('dave', Buffer.from('a'), 'image/jpeg', { kind: 'upload' });
  await adder.addPage('dave', Buffer.from('b'), 'image/jpeg', { kind: 'upload' });
  await assert.rejects(adder.addPage('dave', Buffer.from('c'), 'image/jpeg', { kind: 'upload' }), (e) => e.code === 'daily_limit');
  assert.equal(store.countImageFiles(), 6, 'the refused upload left no files');
  // The counter is in the book file: a reload keeps it, and it rolls over at UTC midnight.
  const reloaded = createMySketchbookStore({ dataDir: dir, now: () => clock, log: quiet });
  assert.deepEqual(reloaded.forProfile('dave').uploads, { day: '2026-11-29', count: 2 });
  clock = Date.UTC(2026, 10, 30, 0, 1);
  const adder2 = createPageAdder({ store: reloaded, limits, now: () => clock, processImage });
  await adder2.addPage('dave', Buffer.from('d'), 'image/jpeg', { kind: 'upload' });
  assert.deepEqual(reloaded.forProfile('dave').uploads, { day: '2026-11-30', count: 1 });
  // An orphan image file (a crash between the files and the book write) goes at load.
  mkdirSync(join(reloaded.root, 'img', 'ZZ'), { recursive: true });
  const orphan = join(reloaded.root, 'img', 'ZZ', `ZZ${'q'.repeat(20)}.full.webp`);
  writeFileSync(orphan, 'x');
  const third = createMySketchbookStore({ dataDir: dir, now: () => clock, log: quiet });
  assert.equal(existsSync(orphan), false);
  assert.equal(third.countImageFiles(), 9);
  // Scrub: every file, the book file and the index entries; the handle is quarantined.
  const pages = third.forProfile('dave').pages.map((p) => p.id);
  const result = third.scrub('dave');
  assert.equal(result.files, 9);
  assert.deepEqual(result.pageIds, pages);
  assert.equal(third.countImageFiles(), 0);
  assert.equal(third.forProfile('dave'), null);
  assert.equal(third.lookupHandle('dave_draws'), null);
  assert.equal(third.lookupPage(pages[0]), null);
  assert.equal(existsSync(join(third.root, 'books', `${ownerKeyFor('dave')}.json`)), false);
  assert.equal(third.handleFree('dave_draws'), false, 'quarantined after erasure');
  assert.deepEqual(third.scrub('dave'), { pageIds: [], files: 0, handle: null }, 'idempotent');
  for (const s of [store, reloaded, third]) s.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('the quota re-check after a slow processing step refuses and unlinks', async () => {
  const dir = scratch();
  const store = createMySketchbookStore({ dataDir: dir, log: quiet });
  const book = store.create('erin');
  store.claimHandle(book, 'erin_paints');
  let release;
  const gate = new Promise((r) => { release = r; });
  const processImage = async () => { await gate; return { variants: fakeVariants(), sha256: sha('y'), bytes: 10 }; };
  const adder = createPageAdder({ store, limits: { maxPages: 1, maxAccountBytes: 1e9, storeBytes: 1e9, uploadsPerDay: 20 }, processImage });
  const first = adder.addPage('erin', Buffer.from('a'), 'image/jpeg', { kind: 'upload' });
  const second = adder.addPage('erin', Buffer.from('b'), 'image/jpeg', { kind: 'upload' });
  release();
  const results = await Promise.allSettled([first, second]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'book_full');
  assert.equal(store.forProfile('erin').pages.length, 1);
  assert.equal(store.countImageFiles(), 3, 'the loser\'s files were unlinked');
  store.stop();
  rmSync(dir, { recursive: true, force: true });
});

test('reporter hashes are keyed HMACs', () => {
  const dir1 = scratch();
  const dir2 = scratch();
  const s1 = createMySketchbookStore({ dataDir: dir1, log: quiet });
  const s2 = createMySketchbookStore({ dataDir: dir2, log: quiet });
  const h = s1.reporterHash('msb-report', '203.0.113.9', 'pg_x');
  assert.equal(s1.reporterHash('msb-report', '203.0.113.9', 'pg_x'), h, 'stable with one secret');
  assert.notEqual(s2.reporterHash('msb-report', '203.0.113.9', 'pg_x'), h, 'different with another');
  assert.notEqual(h, sha('msb-report:203.0.113.9:pg_x').slice(0, 32), 'not a plain sha256');
  const s1b = createMySketchbookStore({ dataDir: dir1, log: quiet });
  assert.equal(s1b.reporterHash('msb-report', '203.0.113.9', 'pg_x'), h, 'the secret persists');
  for (const s of [s1, s2, s1b]) s.stop();
  rmSync(dir1, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
});
