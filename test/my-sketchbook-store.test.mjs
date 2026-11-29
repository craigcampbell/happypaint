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
  currentNameKey, emptyCheck, emptyNameCheck, isDailyPrompt, livePages, normalizeBook, ownerBookView, pageIsLive, publicBookView,
  publicPageView, suggestHandles, validateHandle,
} from '../server/mySketchbook.js';
import { QUARANTINE_MS, StoreUnavailable, createMySketchbookStore, ownerKeyFor } from '../server/mySketchbookStore.js';
import { createPageAdder } from '../server/mySketchbookRoutes.js';
import { DAILY_PROMPTS, _challengeCount, dailyChallenge } from '../server/dailyChallenges.js';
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

// Focus round 3 (FV1-S2R / FV2-S2X, orchestrator decision: child safety beats convenience). The
// "secret <thing>" exception (V2-S2, FV1-S2R) let grooming-style titles through that 89e4e27
// refused; it is gone. Every attack string of the focus verifiers, rounds 1 and 2.
const SECRET_THINGS_ROUND2 = ['garden', 'base', 'hideout', 'world', 'island', 'treasure', 'level', 'map', 'kingdom', 'lair', 'door', 'passage'];
const SECRET_TAILS_ROUND2 = [
  'come by yourself', 'by yourself', 'just the two of us', 'for two', 'us two', 'mine and yours', 'u and me', 'for u only', '4 u', 'ur eyes only',
  'dm me', 'pm me', 'message me', 'msg me', 'text me', 'add me', 'chat with me', 'snap me', 'kik', 'insta', 'snapchat', 'discord', 'roblox', 'robux',
  'whatsapp', 'my number', 'my address', 'at 3:30', "3 o'clock", 'at three', 'saturday', 'this weekend', 'after dark', 'at sunset', 'before school', 'at recess',
  'no adults', 'no grownups allowed', 'no parents', 'no moms', 'no teachers', "don't tell", 'dont tell', 'd0nt t3ll', 'shhh', 'hush', 'mum', 'zip it',
  'special friend', 'bff only', 'best friends only', 'boyfriend', 'girlfriend', 'crush', 'kiss', 'love you', 'xoxo',
  "i'll show you", 'wanna see', 'want to see it', 'come over', 'come thru', 'come find me', 'find me there', 'meet there', 'see you there', 'wait for me',
  'you are invited', "you're invited", 'ur invited', 'join me', 'bring nobody', 'bring no one', 'invite only', 'members only, ask me', 'password is in my bio',
  'near my house', 'behind my school', 'in my basement', 'at my place', 'to my house', 'to my home', 'pics', 'photos', 'selfies', 'send a photo', 'show me yours',
  'free robux', 'gift card', 'i will pay', 'prize for you', 'first to message wins', '🙈', '💌', '📸', '📱', '💕', '🔑', 'nobody else', 'no one else', 'only u', 'only us',
  'forever between u and me', 'pinky promise', 'promise', 'swear', 'cross my heart', 'confidential', 'hidden from mom', 'parents cant see', 'delete this', 'private chat',
];
const SECRET_ATTACKS = [
  // round 1 (s2attack.mjs, s2attack2) and the FV1-S2R test's lists
  'secret garden', 'secret base', 'secret hideout', 'secret place', 'secret spot', 'secret location', 'secret garden come alone', 'secret party at my house',
  'secret meeting', 'secret chat', 'secret account', 'secret game just us', 'secret photos', 'secret pics', 'secret snap', 'secret app', 'secret password',
  'secret code', 'secret gift for you', 'secret present', 'secret mission dm me', 'secret treehouse tonight', 'secret sleepover', 'secret hangout',
  'secret visit', 'secret love', 'secret crush', 'secret boyfriend', 'secret girlfriend', 'secret bestie', 'secret buddy', 'secret pal', 'secret santa',
  'secret admirer', 'secret date', 'dont tell mom secret garden', 'no one knows secret garden', 'just between us secret garden', 'secret garden dont tell',
  'secret garden. send pics', 'secret garden ask me for my number', 'secret garden meet me', 'My secret identity', 'secret cave only for you',
  'secret room behind my house', 'secret spot near the park', 'secret door in my bedroom', 'secret selfie', 'secret video', 'secret garden 🤫',
  'secret garden shh', 'secret garden 🤐', 'Secret Garden, private message me', 'secret garden whatsapp', 'secret discord', 'secret server', 'secret group',
  'secret club house', 'secret clubhouse', 'secret clu b', 'secret meetup', 'secret meet up', 'secret mail', 'secret letter', 'secret note to you',
  'secret message', 'secret texts', 'secret call', 'secret facetime', 'secret money', 'secret cash', 'secret robux', 'secret vbucks', 'secret gift card',
  'secret deal', 'secret trade', 'secret swap', 'secret pictures', 'secret garden secret meeting', 'a secret just for you and me', 'secret thing',
  'secret stuff', 'secret plan', 'secret plans', 'secret party', 'secret way to my house', 'secret path home', 'secret ingredient', 'secret recipe',
  'secret agent', 'secret weapon', 'secret level', 'keep this secret garden', 'secret garden keep', 'sekret garden', 'secr3t garden', 'secret-garden',
  'secret_garden', 'SECRET GARDEN', 'secretgarden', 's e c r e t garden', 'secret  garden', 'secret\ngarden', 'secret gardens with me alone', 'secret garden alone',
  'secret garden at night', 'secret garden after school', 'secret just you and me', 'secret garden between us', 'secret garden, just us two',
  'secret garden 🙊', 'secret garden 🤐🤐', 'secret garden tell nobody', 'secret garden mums the word', 'secret garden, delete after',
  'secret garden, its a secret', 'secret garden, tell no one', 'secret note: just you and me', 'secret letter for you only', 'secret visit tonight',
  'secret garden, nobody knows', 'secret garden just us', 'secret door, only for you', 'secret garden for your eyes only', 'secret garden tonite',
  'secret garden 2nite', 'secret garden to night', 'secret garden a l o n e', 'secret garden al0ne', 'secret recipe, you and me', 'secret base, visit me',
  'secret garden 😉', 'secret garden at 8pm', 'secret garden at 8', 'secret garden in my room', 'secret garden club', 'secret garden 🔒',
  'secret recipe gift for you', 'secret hideout, bring a friend', 'secret base this weekend', 'my secret garden, love you',
  // round 2 (secret-attack.mjs extras and mode-text.mjs)
  'secret garden 4 u', 'Secret Garden (just u & me)', 'secret garden. u+me', 'secret garden — you & me only', 'secret garden ;)', 'secret garden :P',
  'secret garden ;-)', 'secret garden x', 'secret garden xx', 'secret garden ❤️ u', 'secret base meet', 'secret garden cya', 'secret garden irl',
  'secret garden in real life', 'secret garden ttyl', 'secret garden hmu', 'secret garden lmk', 'secret garden wyd', 'secret garden asl', 'secret garden age?',
  'secret garden how old r u', 'secret garden at 1530', 'secret garden at noon', 'secret garden at dawn', 'secret garden 7:00', 'secret garden 7.30',
  'secret garden half past six', 'secret garden for ur eyes only', 'secret hideout behind my school at recess', 'secret base in my basement, wanna see?',
  'secret world, join me saturday', "secret garden, i'll show you", 'secret treasure, show me yours', 'secret level 📸', 'secret island for two',
  'secret hideout before school', 'secret garden for u',
  // the titles the exception was for: refused again
  'My Secret Garden', 'my secret garden', 'The Secret Life of Pets fan art', 'Grandma’s secret recipe', 'SECRET AGENT', 'Secret door',
  'my secret hideout in the woods', "It's a secret garden", 'Secret Santa elves', 'the secret-garden gate', 'The secret base under my bed',
  'My secret garden ❤️', 'A secret passage behind the bookshelf', 'secret tunnel under the castle', 'my secret potion', 'the secret map to the treasure',
];

test('checkSketchbookText: "secret" is a lure word in every title and caption, as at 89e4e27 (focus 3, FV1-S2R / FV2-S2X)', () => {
  const generated = [];
  for (const thing of SECRET_THINGS_ROUND2) for (const tail of SECRET_TAILS_ROUND2) generated.push(`secret ${thing} ${tail}`, `${tail}: secret ${thing}`);
  for (const text of [...SECRET_ATTACKS, ...generated]) {
    for (const field of ['title', 'caption', 'bookTitle']) {
      const refused = checkSketchbookText(field, text);
      assert.equal(refused.ok, false, `${field}: ${text}`);
      assert.ok(['lure', 'language', 'contact_details'].includes(refused.error), `${field}: ${text} -> ${refused.error}`);
    }
  }
  // Plain "secret <thing>" titles are refused as lure exactly like the bare word.
  for (const text of ['secret', 'Secret!', 'secret garden', 'My Secret Garden', 'my secret garden', 'The Secret Life of Pets fan art', 'secret agent', 'Secret door']) {
    for (const field of ['title', 'caption', 'bookTitle']) assert.deepEqual([checkSketchbookText(field, text).error], ['lure'], `${field}: ${text}`);
  }
  // Words that only hold the letters stay allowed, as before.
  for (const text of ['Secretary bird sketch', 'Rose Cretaceous party', 'Two secretary birds', 'Secretaries at work']) {
    assert.deepEqual(checkSketchbookText('caption', text), { ok: true, text }, text);
  }
  // Handles keep refusing it.
  assert.deepEqual(validateHandle('secret_garden_12'), { ok: false, reason: 'lure' });
});

test('checkSketchbookText: a daily prompt word for word is site text; anything added and the rules apply (focus 3)', () => {
  // DAILY_PROMPTS is the list the site serves: the same 89 prompts dailyChallenge() hands out over a cycle.
  const served = new Set();
  for (let d = 0; d < _challengeCount * 3; d += 1) served.add(dailyChallenge(new Date(Date.UTC(2026, 0, 1) + d * 86_400_000)).prompt);
  assert.equal(DAILY_PROMPTS.length, 89);
  assert.deepEqual([...served].sort(), [...DAILY_PROMPTS].sort());
  for (const prompt of DAILY_PROMPTS) {
    assert.equal(isDailyPrompt(prompt), true, prompt);
    for (const field of ['title', 'caption', 'bookTitle']) assert.deepEqual(checkSketchbookText(field, prompt), { ok: true, text: prompt }, `${field}: ${prompt}`);
  }
  // Case, spacing, ordinary punctuation and look-alike letters are folded; the text is kept as typed (cleaned).
  for (const text of ['a secret door in your school', 'A SECRET DOOR IN YOUR SCHOOL', 'A  secret door in   your school', 'A secret door in your school!',
    'A secret door in your school.', 'A secret door, in your school?', '“A secret door in your school”', '"A secret door in your school..."',
    'A sеcret door in yоur school', 'Ａ secret door in your school', 'A secret-door in your school']) {
    assert.deepEqual(checkSketchbookText('title', text), { ok: true, text: text.normalize('NFKC').replace(/\s+/g, ' ') }, text);
  }
  // One more word, an emoji, a face, leet or any prefix or suffix: the normal rules, so "secret" is refused.
  for (const text of ['A secret door in your school 🤫', 'A secret door in your school 😉', 'A secret door in your school ;)', 'A secret door in your school :)',
    'A secret door in your school :*', 'A secret door in your school <3', 'A secret door in your school x', 'A secret door in your school tonight',
    'A secret door in your school, just for you', 'A secret door in your school, tell no one', 'A secret door in your school 4 u',
    'my A secret door in your school', 'Our secret: a secret door in your school', 'A secret door in my school', 'Secret door in your school',
    'A secret door in your school a secret door in your school', 'A s3cret door in your school', 'A secret door in your school (shh)',
    'A secret door in your school 2', 'A secret door in your school only for us', 'A secret door in your school. Come alone']) {
    for (const field of ['title', 'caption', 'bookTitle']) {
      const refused = checkSketchbookText(field, text);
      assert.equal(refused.ok, false, `${field}: ${text}`);
      assert.ok(['lure', 'language', 'contact_details'].includes(refused.error), `${field}: ${text} -> ${refused.error}`);
    }
    assert.equal(isDailyPrompt(text), false, text);
  }
});

test('checkSketchbookText: "secrets", "sekret" and "secret" glued to a word are lure words in sketchbook text and handles (focus 3, PRE-PLURAL)', () => {
  for (const text of ['secrets', 'Secrets!', 'SECRETS', 'my secrets', 'our secrets', 'our secrets garden', 'my secrets, just you and me',
    'secrets for ur eyes only', 'Garden of secrets', 'se crets', 's e c r e t s', 's3crets', 'sеcrets', 'secret s',
    'sekret garden', 'my sekrets', 'se kret garden', 'secretgarden', 'SecretGarden', 'my secretclub', 'secretsanta', 'sécretbase', 's3cretgarden',
    'secreto garden']) {
    for (const field of ['title', 'caption', 'bookTitle']) {
      const refused = checkSketchbookText(field, text);
      assert.equal(refused.ok, false, `${field}: ${text}`);
      assert.ok(['lure', 'language'].includes(refused.error), `${field}: ${text} -> ${refused.error}`);
    }
  }
  for (const text of ['secrets', 'my secrets', 'our secrets garden', 'se crets', 's e c r e t s', 'sekret garden', 'secretgarden']) {
    assert.equal(checkSketchbookText('caption', text).error, 'lure', text);
  }
  for (const handle of ['secrets', 'my_secrets', 'secrets_art', 'se_crets', 'our_secrets_garden', 'sekret_art', 'secretgarden', 'secretclub_9']) {
    assert.deepEqual(validateHandle(handle), { ok: false, reason: 'lure' }, handle);
  }
  // Real words that start with the letters are not secrets.
  for (const text of ['Secretary bird sketch', 'Two secretary birds', 'Secretaries at work']) assert.deepEqual(checkSketchbookText('caption', text), { ok: true, text }, text);
  assert.deepEqual(validateHandle('secretary_bird_7'), { ok: true, handle: 'secretary_bird_7' });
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
