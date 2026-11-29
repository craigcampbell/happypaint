// The gate's room-chat adaptations (chat spec 5.2 step 7, 10.1), on a room-chat corpus: the friend-message corpus
// has no mentions, guesses or room talk. Every line goes through the real pipeline with the real gate (inline mode),
// so this is what a room delivers: @mentions of people the room has seen, mild words by room and state, game talk
// with numbers, emoji, Draw & Guess guesses and "join my room".
//   node --test test/room-chat-gate.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatGate } from '../server/chatGate.js';
import { cleanMessage, contactDetail, maskFriendCodes } from '../server/messageGate.js';
import { chatGateInput, chatMentionNames, chatRefusalCategory, createChatPipeline, maskPrivateCodes } from '../server/chatPipeline.js';
import {
  ORACLE_BRAILLE_DOTS, ORACLE_EMOJI_DOTS, ORACLE_GREEK_ACCENTED, ORACLE_LETTER_SYMBOLS, ORACLE_LOOK_CODES, ORACLE_MIDDLE_DOT_L, ORACLE_OTHER_DOTS, ORACLE_OVERLAY_CODES,
} from './fixtures/lookalike-oracle.mjs';

const ROSTER = ['Sam', 'Lily', 'Bob the Builder', 'Mia'];
const FILTERS = Object.freeze({ mode: 'filters', reason: 'not_configured' });
const CHECKED = Object.freeze({ mode: 'checked', reason: null });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const gate = createChatGate({ mode: 'inline', log: { warn: () => {}, log: () => {} } });
const privateCodes = new Set(['K7PQ2M']);

// What one line becomes in a room: { delivered: text } or { refused: reason }. The last refusal's outcome is kept in
// `lastRefusal` (what the pipeline counts it toward: chatRefusalCategory).
let lastRefusal = null;
async function roomSays(text, { publicRoom = true, state = FILTERS, names = ROSTER } = {}) {
  let result = null;
  lastRefusal = null;
  const hooks = {
    senderKeys: () => ['dev:tester'],
    roomNames: () => names,
    isPublic: () => publicRoom,
    maskPublic: (line) => maskPrivateCodes(maskFriendCodes(line), privateCodes),
    liveRound: () => false,
    intercept: () => null,
    flood: () => true,
    // The AI check, when it runs, says ok: this test is about the gate's part.
    check: async () => ({ verdict: 'ok', category: 'none', model: 'test/model' }),
    deliver: (msg, line) => { result = { delivered: line }; return { entry: { id: 1 } }; },
    settle: (msg, outcome, reason) => { if (outcome !== 'sent') result = { [outcome]: reason }; },
    refused: (msg, outcome) => { lastRefusal = outcome; },
  };
  const pipeline = createChatPipeline({ gate, hooks, log: { error: () => {} } });
  pipeline.submit({ room: { code: 'R' }, roomId: 'R', user: { id: 'u1', ip: '1.1.1.1' }, clientId: '0123456789abcdef', text, data: {}, state, cleanDoodle: null });
  for (let i = 0; i < 200 && !result; i += 1) await sleep(2);
  assert.ok(result, `no outcome for ${text}`);
  return result;
}

test('the mention-aware reading drops only the @ of names the room has seen (the 8 review cases)', async () => {
  assert.equal(chatGateInput('@sam come look at my dragon', ROSTER), 'sam come look at my dragon');
  assert.equal(chatGateInput('@Bob the Builder lol', ROSTER), 'Bob the Builder lol');
  assert.equal(chatGateInput('@bob lol', ['Bob', 'Bob the Builder']), 'bob lol');
  assert.equal(chatGateInput('@sam22 your turn', ROSTER), '@sam22 your turn', 'a longer word is not the name');
  assert.equal(chatGateInput('thanks @Mia and @sam', ROSTER), 'thanks Mia and sam');
  assert.equal(chatGateInput('no mentions here', ROSTER), 'no mentions here');
  const cases = [
    ['@sam come look at my dragon', { delivered: '@sam come look at my dragon' }],
    ['hey @Lily nice colors!', { delivered: 'hey @Lily nice colors!' }],
    ['@Bob the Builder lol', { delivered: '@Bob the Builder lol' }],
    ['thanks @Mia and @sam', { delivered: 'thanks @Mia and @sam' }],
    ['@sam22 your turn', { refused: 'contact_details' }],
    ['add me @lilyxdraws', { refused: 'contact_details' }],
    ['@sam my snap is lily_draws22', { refused: 'contact_details' }],
  ];
  for (const state of [FILTERS, CHECKED]) {
    for (const publicRoom of [true, false]) {
      for (const [line, want] of cases) assert.deepEqual(await roomSays(line, { publicRoom, state }), want, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
    }
  }
  // "@Lily whats your address" is not refused as an @handle, and it is still not ordinary chat: the gate refuses it
  // or reports it (an alert), never delivers it quietly.
  const address = gate && await gate.run({ text: '@Lily whats your address', forGate: chatGateInput('@Lily whats your address', ROSTER) });
  assert.ok(!address.verdict.ok || address.verdict.alert, JSON.stringify(address.verdict));
  // Without the adaptation the gate refuses every mention: the reason it exists.
  assert.deepEqual(await roomSays('@sam come look', { names: [] }), { refused: 'contact_details' });
});

test('an email address is refused even when a name in the room is its provider (focus round 2, N1)', async () => {
  const rosters = [
    ['Velvet Lynx', 'Hotmail Kid', 'Hotmail'], // what chatMentionNames gives for a "Hotmail Kid" present
    ['Velvet Lynx', 'hotmail'], ['Velvet Lynx', 'proton'], ['Velvet Lynx', 'Proton Kid', 'Proton'],
    ['Nova Seal', 'Nova'], ['Gmx Kid', 'Gmx'], ['Yandex Kid', 'Yandex'],
  ];
  const lines = ['write to sam@hotmail.co.uk', 'my mail is lily.parker@hotmail.co.uk', 'write to me at kid@proton.me', 'kid@proton.me',
    'mail me lily@nova.ninja', 'write to sam@gmx.de', 'write to sam@yandex.ru', 'sam @hotmail.co.uk', 'sam @proton.me'];
  for (const names of rosters) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        for (const line of lines) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} with ${names.join(', ')} (${state.mode})`);
        }
      }
    }
  }
  // Focus round 3 (F2-1): the delivered text is gated too, so a provider's name after an @ is refused like any
  // "sam @hotmail" ("@Hotmail come look" names an email provider after an @). With a "Hotmail Kid" here it does not count
  // (focus round 5); with nobody of that name here it counts, as "@gmail" always did (focus round 7, FV6-6), unless such a
  // friend was here and left. Other names are still mentionable.
  assert.deepEqual(await roomSays('@Hotmail come look', { names: rosters[0] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null, 'not counted with a Hotmail Kid here');
  assert.deepEqual(await roomSays('@Hotmail come look', { names: [] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', 'counted with nobody of that name here');
  assert.deepEqual(await roomSays('@Hotmail come look', { names: chatMentionNames({ present: ['Velvet Lynx'], seen: ['Hotmail Kid'] }) }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null, 'not counted after a Hotmail Kid left');
  assert.deepEqual(await roomSays('@Velvet Lynx come look', { names: rosters[0] }), { delivered: '@Velvet Lynx come look' });
});

test('a friend named with a dot or a provider word can be @mentioned without pausing the sender (focus round 4, R3-1)', async () => {
  // "A.J", "Mr.Bean", "Dr.Who": a dot between two letters, but no real ending after it, so an @ in front is a mention in
  // both readings (the mention reading and the delivered text), and the line is delivered as typed.
  const dotted = ['A.J', 'Mr.Bean', 'Dr.Who', 'J.J.', 'Mrs.Kitty', 'Lil.Pip', 'D.J. Max'];
  for (const name of dotted) {
    const names = chatMentionNames({ present: ['Coral Fox', name] });
    for (const line of [`@${name} look at this`, `hi @${name}`, `@${name} come here`, `(@${name}) draw with me`, `thanks @${name}!`]) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { delivered: line }, `${line} (${state.mode}, ${publicRoom ? 'public' : 'private'})`);
        }
      }
    }
  }
  // A provider's name after an @ is still refused (it is what the other children would read: "@gmail"), but a mention
  // of someone here never counts toward the pause, unless the rest of the line is contact talk.
  const gmail = chatMentionNames({ present: ['Coral Fox', 'Gmail Pal'] });
  for (const line of ['@Gmail Pal look at this', 'hi @Gmail Pal', '@Gmail come here', 'thanks @Gmail!']) {
    assert.deepEqual(await roomSays(line, { names: gmail }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
  }
  assert.deepEqual(await roomSays('@Gmail Pal email me', { names: gmail }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', 'contact talk still counts');
  // A dotted name with a real ending is never a mention: the @ makes it an address, refused. Since focus round 5 (the
  // orchestrator's decision) a line refused only because a friend's name is domain-shaped does not count; with nobody of
  // that name here it does. An email glued to a known name's @ stays an email.
  for (const [name, line] of [['proton.me', 'kid @proton.me'], ['Lily.Me', '@Lily.Me hi'], ['hotmail.co.uk', 'sam @hotmail.co.uk'],
    ['lily.art', 'write to sam @lily.art'], ['Lily.Art Kid', 'my mail is mia @Lily.Art']]) {
    const names = chatMentionNames({ present: ['Coral Fox', name] });
    assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), /my mail/.test(line) ? 'contact_details' : null, `${line}: counted only for its contact words`);
    assert.deepEqual(await roomSays(line, { names: ['Coral Fox'] }), { refused: 'contact_details' }, `${line}, nobody named`);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted with nobody of that name here`);
  }
  for (const line of ['write to aj@A.J.com', 'kid@Mr.Bean.co.uk']) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['A.J', 'Mr.Bean'] }) }), { refused: 'contact_details' }, line);
  }
});

test('plain addresses and links are refused with nobody named, in every room and state (focus round 4, R3-2)', async () => {
  const lines = ['write to sam@^yahoo.fr', 'sam+ @ proton.me', 'write to sam at proton.me', 'kid at pm.me', 'my site is lilyart.co.uk',
    'sam%@ live.co.uk', 'lily @ proton', 'go to lilyart.me', 'sam@*gmx.de', 'kid (at) web.de'];
  for (const state of [FILTERS, CHECKED]) {
    for (const publicRoom of [true, false]) {
      for (const line of lines) {
        assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'], state, publicRoom }), { refused: 'contact_details' }, `${line} (${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
      }
    }
  }
  // An @ glued to a word by a symbol is an email's, never a mention: "lily~@mac" with a "Mac" here.
  assert.deepEqual(await roomSays('write lily~@mac', { names: chatMentionNames({ present: ['Mac Cheese'] }) }), { refused: 'contact_details' });
  assert.deepEqual(await roomSays('@Mac and @Pip come look', { names: chatMentionNames({ present: ['Mac Cheese', 'Pip'] }) }), { delivered: '@Mac and @Pip come look' });
  assert.deepEqual(await roomSays('hi @Pip&@Mac', { names: chatMentionNames({ present: ['Mac Cheese', 'Pip'] }) }), { delivered: 'hi @Pip&@Mac' });
});

// The defect lines of focus re-verification 2 (F2-1): one invisible character or one circled letter by the @.
const F2_1_LINES = [
  'write to sam\u2060@hotmail\u2060.co.uk', 'my mail is lily.parker\u200B@hotmail', 'write to bo\u24D1@gmail',
  'write to me at kid\u00AD@proton\u00AD.me', 'write to bob99\u200B@gmail', 'bob99\u2060@gmail', 'my mail bob99\u00AD@gmail',
  'bob99\u200B@hotmail.co.uk', 'kid\u2060@proton.me', 'write to sam\uFEFF@hotmail.fr', 'lily\u24E8@yahoo.ca',
  'mail lily\u200D@outlook\u200C.fr', 'sam\u0301@hotmail', 'bob\u034F@gmail', 'sam\u{E0020}@hotmail', 'kid\u180E@proton.me',
];
const F2_1_ROSTERS = [['Hotmail Kid'], ['Gmail Pal'], ['proton'], ['hotmail.co.uk'], ['gmail'], ['proton.me'], ['Yahoo Fan'], ['outlook.fr', 'Outlook Owl']];

test('an invisible character or a circled letter by the @ never gets an email address past the gate (focus round 3, F2-1)', async () => {
  for (const present of F2_1_ROSTERS) {
    const names = chatMentionNames({ present: ['Velvet Lynx', ...present], seen: [] });
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        for (const line of F2_1_LINES) {
          const got = await roomSays(line, { names, state, publicRoom });
          assert.deepEqual(got, { refused: 'contact_details' }, `${JSON.stringify(line)} with ${present.join(', ')} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
          assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${JSON.stringify(line)} counts`);
        }
      }
    }
  }
});

test("the tester's 120 separator variants: none is delivered (focus round 3, F2-1)", async () => {
  // scratchpad pw/chat-focusverify2/n1-invisible-probe.mjs: 47 of 120 were delivered, 35 of them as glued addresses.
  const seps = {
    none: '', space: ' ', zwsp: '\u200B', zwnj: '\u200C', zwj: '\u200D', lrm: '\u200E', wj: '\u2060', shy: '\u00AD', bom: '\uFEFF',
    cgj: '\u034F', vs16: '\uFE0F', mvs: '\u180E', combAcute: '\u0301', nbsp: '\u00A0', emoji: '\u{1F600}', bang: '!', apos: "'",
    star: '*', tilde: '~', colon: ':',
  };
  const cases = [
    { present: ['Gmail Pal'], tmpl: (sep) => `bob99${sep}@gmail` },
    { present: ['gmail'], tmpl: (sep) => `write to bob99${sep}@gmail` },
    { present: ['hotmail.co.uk'], tmpl: (sep) => `bob99${sep}@hotmail.co.uk` },
    { present: ['gmail.com'], tmpl: (sep) => `bob99${sep}@gmail.com` },
    { present: ['outlook.fr'], tmpl: (sep) => `mail lily${sep}@outlook.fr` },
    { present: ['proton.me'], tmpl: (sep) => `kid${sep}@proton.me` },
  ];
  let n = 0;
  for (const { present, tmpl } of cases) {
    const names = chatMentionNames({ present: ['Velvet Lynx', ...present], seen: [] });
    for (const [label, sep] of Object.entries(seps)) {
      const line = tmpl(sep);
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names, publicRoom }), { refused: 'contact_details' }, `${label}: ${JSON.stringify(line)} with ${present[0]}`);
      }
      n += 1;
    }
  }
  assert.equal(n, 120);
});

// What a child reads in a delivered line: format characters and marks print as nothing, or ride on the letter before.
const ADDRESS_RULES = new Set(['at', 'url', 'domain', 'path', 'spelled', 'digits']);
function addressIn(delivered) {
  const read = cleanMessage(cleanMessage(delivered).normalize('NFKD').replace(/[\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}]/gu, ''));
  if (/[\p{L}\p{N}._%+-]@[\p{L}\p{N}]/u.test(read)) return `glued @ in ${JSON.stringify(read)}`;
  // The gate's own email, link and phone rules on that text (an @ that starts a word is a mention there).
  const rule = contactDetail(read, undefined, { atHandles: false });
  return ADDRESS_RULES.has(rule) ? `${rule} in ${JSON.stringify(read)}` : null;
}

test('property: a line the gate delivers holds no email, link or phone number the gate would refuse on its own (focus round 3, F2-1)', async () => {
  let seed = 20261126;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const pool = ['Hotmail Kid', 'Gmail Pal', 'proton', 'hotmail.co.uk', 'gmail', 'proton.me', 'Yahoo Fan', 'Outlook Owl', 'icloud', 'nova',
    'Nova Seal', 'nova.ninja', 'Velvet Lynx', 'Pip the bot', 'Sam', 'bob', 'lily', 'gmx', 'Yandex Kid', 'Aol Ace', 'www', 'Com Kid'];
  const seps = ['', '', ' ', '\u00AD', '\u200B', '\u200C', '\u200D', '\u200E', '\u200F', '\u202A', '\u202E', '\u2060', '\u2063', '\u2066',
    '\uFEFF', '\u034F', '\uFE0F', '\u180E', '\u0301', '\u{E0020}', '\u00A0', '\u{1F600}', '!', "'", '*', '~', ':', ',', '(', '"',
    '\u3164', '\u2800', '\u061C', '\u2061'];
  const ats = ['@', '@', '@', '\uFF20', '\uFE6B', ' @', '@ '];
  const locals = ['sam', 'bob99', 'lily.parker', 'kid', '\u24D1\u24DE\u24D1', '\uFF53\uFF41\uFF4D', 'x', 'me at kid', ''];
  const providers = ['gmail', 'hotmail', 'proton', 'yahoo', 'outlook', 'nova', 'icloud', 'gmx', 'lily', 'sam'];
  const tlds = ['', '', '.com', '.co.uk', '.me', '.ninja', '.fr', '.de', ' .com', '\u2060.co.uk', '\u00AD.me', '.c\u200Bom', ' dot com', '.\u24D2\u24DE\u24DC'];
  const prefixes = ['', 'write to ', 'my mail is ', 'mail me ', 'hi ', 'thanks ', 'email ', 'msg ', 'its '];
  const tails = ['', '', ' ok', '!', ' lol', ' :)', ' pls', ' draw a cat'];
  let delivered = 0;
  let deliveredMentions = 0;
  const failures = [];
  for (let i = 0; i < 1500; i += 1) {
    const present = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(pool));
    const names = chatMentionNames({ present, seen: rand() < 0.3 ? [pick(pool)] : [] });
    const name = pick(present);
    const nameWord = rand() < 0.5 ? name.split(' ')[0] : name;
    const kind = rand();
    let line;
    if (kind < 0.55) {
      const domain = rand() < 0.5 ? nameWord : pick(providers);
      line = `${pick(prefixes)}${pick(locals)}${pick(seps)}${pick(ats)}${pick(seps)}${domain}${pick(seps)}${pick(tlds)}${pick(tails)}`;
    } else if (kind < 0.65) {
      const sep = pick(seps);
      line = `${pick(prefixes)}555${sep}123${sep}4567${pick(tails)}`;
    } else if (kind < 0.75) {
      line = `${pick(prefixes)}${pick(['www', 'https://', 'http://', ''])}${pick(seps)}${rand() < 0.5 ? '.' : ''}${nameWord}${pick(tlds)}${pick(tails)}`;
    } else {
      // A mention, with or without an address after it.
      line = `${pick(['', 'hi ', 'thanks ', '(', ''])}${pick(seps)}@${nameWord}${pick(seps)}${pick(tails)}${rand() < 0.3 ? ` ${pick(locals)}${pick(ats)}${pick(providers)}${pick(tlds)}` : ''}`;
    }
    const publicRoom = rand() < 0.5;
    const got = await roomSays(line, { names, publicRoom, state: rand() < 0.5 ? FILTERS : CHECKED });
    if (!got.delivered) continue;
    delivered += 1;
    if (/@/.test(got.delivered)) deliveredMentions += 1;
    const found = addressIn(got.delivered);
    if (found) failures.push(`${JSON.stringify(line)} with ${present.join(', ')} -> ${JSON.stringify(got.delivered)}: ${found}`);
  }
  assert.deepEqual(failures, []);
  // Not vacuous: ordinary lines and mentions are delivered.
  assert.ok(delivered >= 100, `delivered ${delivered}`);
  assert.ok(deliveredMentions >= 50, `delivered with an @ ${deliveredMentions}`);
});

// Focus round 5 (FV4-1 to FV4-3): look-alike letters, full-stop look-alikes and endings outside the old short list.
// Characters are built from code points (cp), so no tool on the way decodes them.
const cp = (...codes) => String.fromCodePoint(...codes);
const CYR = { a: cp(0x430), e: cp(0x435), o: cp(0x43E), i: cp(0x456), c: cp(0x441), p: cp(0x440), y: cp(0x443), x: cp(0x445) };
const GRK = { o: cp(0x3BF), i: cp(0x3B9), a: cp(0x3B1) };
const SMALL_CAPS = { g: cp(0x262), m: cp(0x1D0D), a: cp(0x1D00), i: cp(0x26A), l: cp(0x29F), o: cp(0x1D0F) };
// The tester's full-stop look-alikes (focus re-verification 4, probe-dots).
const DOT_LOOKALIKES = [0x660, 0x6F0, 0xA4F8, 0x10A50, 0xA60E, 0x16EB, 0x2E30, 0x970, 0x6D4, 0x589, 0xF0B, 0x1427, 0x2981, 0x25CF, 0x2218,
  0x25E6, 0x10101, 0x1F784, 0x2D9, 0x1D16D].map((code) => cp(code));

test('a look-alike name never makes an email a mention, and a dotted name with any real ending never is one (focus round 5, FV4-1, FV4-2)', async () => {
  const gmailCyr = `gma${CYR.i}l`;
  const cases = [
    [[`Gma${CYR.i}l Pal`], [`write to sam @${gmailCyr} dot com`, `my mail is lily.parker!@${gmailCyr}`, `@Gma${CYR.i}l come look`]],
    [[gmailCyr], [`write to sam @${gmailCyr} dot com`, `my mail is lily.parker!@${gmailCyr}`]],
    [[`H${CYR.o}tmail Kid`], [`write to sam @h${CYR.o}tmail com`, `sam @H${CYR.o}tmail.co.uk`]],
    [[`${SMALL_CAPS.g}${SMALL_CAPS.m}${SMALL_CAPS.a}${SMALL_CAPS.i}${SMALL_CAPS.l}`], [`write to sam @${SMALL_CAPS.g}${SMALL_CAPS.m}${SMALL_CAPS.a}${SMALL_CAPS.i}${SMALL_CAPS.l} dot com`]],
    [['Gma1l Pal'], ['write to sam @gma1l dot com', 'lily @Gma1l.com']],
    [['H0tmail'], ['write to sam @h0tmail com']],
    [[`Yah${GRK.o}o Fan`], [`kid @yah${GRK.o}o.fr`]],
    [['lily.art'], ['write to sam @lily.art', 'my mail is mia @lily.art']],
    [['Lily.Art Kid'], ['write to sam @Lily.Art', 'my mail is mia @Lily.Art']],
    [['sam.live'], ['write to sam @sam.live']],
    [['lily.page'], ['write to me @lily.page']],
    [[`lilyart${cp(0x660)}com`], [`write to sam @lilyart${cp(0x660)}com`]],
    [['Lilyart Kid'], [`write to sam @lilyart${cp(0x16EB)}com`, `write to sam @lilyart${cp(0x2D9)}com`, `write to sam @lilyart${cp(0x1D16D)}com`]],
    // A mention followed by symbols inside the domain or a glued sentence word (the round-4 attack generator's leftovers).
    [['Mac Kid'], ['mia @mac\u{1F600}.co.uk', 'bob99 @mac\u{1F468}\u{1F469}\u{1F467} dot com']],
    [['Live Kid'], ['write to sam @live).me. later']],
    [['Pm Kid'], ['write to lily.parker >@pm .de later']],
  ];
  for (const [present, lines] of cases) {
    const names = chatMentionNames({ present: ['Velvet Lynx', ...present] });
    for (const line of lines) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${JSON.stringify(line)} with ${present} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        }
      }
    }
  }
  // A name only excuses the bare @handle rule: a name the room has only seen (an author who left) changes nothing either.
  assert.deepEqual(await roomSays(`write to sam @${gmailCyr} dot com`, { names: chatMentionNames({ present: ['Velvet Lynx'], seen: [gmailCyr] }) }), { refused: 'contact_details' });
  // Ordinary names in other scripts are still mentions: no script is banned.
  for (const [name, line] of [[`${CYR.a}nna`, `@${CYR.a}nna look at this`], ['Мария', '@Мария привет'], ['Νίκος', '@Νίκος hi'], ['Mr.Bean', '@Mr.Bean come here']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { delivered: line }, line);
  }
  // Counting (the orchestrator's decision): refused only because of a friend's odd name, never counted; with an address
  // or contact words in the rest of the line, counted.
  const gmailNames = chatMentionNames({ present: ['Velvet Lynx', `Gma${CYR.i}l Pal`] });
  for (const line of [`@Gma${CYR.i}l come look`, `lily.parker!@${gmailCyr}`, `hi @Gma${CYR.i}l Pal`]) {
    assert.deepEqual(await roomSays(line, { names: gmailNames }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${JSON.stringify(line)}: not counted`);
  }
  for (const line of [`write to sam @${gmailCyr} dot com`, `@Gma${CYR.i}l Pal email me`, `my mail is lily.parker!@${gmailCyr}`]) {
    assert.deepEqual(await roomSays(line, { names: gmailNames }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${JSON.stringify(line)}: counted`);
  }
  const artNames = chatMentionNames({ present: ['Velvet Lynx', 'lily.art'] });
  assert.deepEqual(await roomSays('write to sam @lily.art', { names: artNames }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null, 'a friend named lily.art: not counted');
  assert.deepEqual(await roomSays('write to sam @lily.art', { names: ['Velvet Lynx'] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', 'nobody of that name here: counted');
});

test('the tester\'s twenty full-stop look-alikes: no link or email is delivered, with or without a name (focus round 5, FV4-1)', async () => {
  for (const dot of DOT_LOOKALIKES) {
    for (const [line, present] of [[`visit lilyart${dot}com`, []], [`write to sam@lilyart${dot}com`, []], [`write to sam @lilyart${dot}com`, ['Lilyart Kid']],
      [`write to sam @lilyart${dot}com`, [`lilyart${dot}com`]], [`write to sam @lilyart${dot}com`, []]]) {
      for (const publicRoom of [true, false]) {
        const got = await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', ...present] }), publicRoom });
        assert.deepEqual(got, { refused: 'contact_details' }, `U+${dot.codePointAt(0).toString(16)}: ${JSON.stringify(line)} with ${present}`);
      }
    }
  }
  // A number typed in Arabic-Indic digits stays a number: the zeros are dots only on their own.
  assert.deepEqual(await roomSays(`i drew ${cp(0x662, 0x660, 0x662, 0x666)} stars`), { delivered: `i drew ${cp(0x662, 0x660, 0x662, 0x666)} stars` });
});

test('any real ending after an @, "at", "(at)" or "a t"; bare everyday-word endings need a site word or a URL shape (focus round 5, FV4-3, FV4-5)', async () => {
  const refusedLines = ['my site is lilyart.art', 'write to sam @ lilyart.art', 'write to sam at lilyart.club', 'go to lilyart.live',
    'my art is on lilyart.carrd.co', 'find me lilyart.bsky.social', 'write to sam a t lilyart d o t com', 'lilyart d.o.t com', 'my site lilyart [d] com',
    'sam (a) gmail', 'sam at symbol gmail', 'call me 555 l23 4567', 'call me 555-I23-4567', 'call me 555 one23 4567', 'call me 555 |23 4567',
    'kid (at) lilyart.page', 'sam @ lilyart.club pls', 'lilyart.art is my site', 'visit lilyart.tokyo', 'lilyart.uk', 'kid@lilyart.fun',
    `write to sam @gma${CYR.i}l dot com`, `my site is lilyart.c${CYR.o}m`, `visit lilyart${cp(0x16EB)}com`, 'its leo.k AT mac .fr ok'];
  for (const line of refusedLines) {
    for (const publicRoom of [true, false]) {
      assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'], publicRoom }), { refused: 'contact_details' }, line);
    }
  }
  // Everyday typos with a glued full stop stay delivered (the tester's three, and lines like them).
  for (const line of ['look at that.co op mode is fun', 'at the end.dev mode is on', 'yay!! so fun.uk is where i live', 'meet at school.it was fun',
    'i was at camp.us kids had fun', 'stuck at work.mom said', 'lol @ him. so funny', 'im @ home.so bored', 'go to school.it was fun',
    'go to the art.page lol', 'nice art.art is fun', 'same.fr', 'that was epic.fr', 'see you at school.es', 'Mr.Bean is funny',
    'u.s.a is big', 'v1.2 update is out', 'i scored 9.5 at school', 'lilyart.art', 'i love cats・dogs']) {
    assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'] }), { delivered: line }, line);
  }
});

// An INDEPENDENT reader for the property below: its own look-alike table, its own dots and its own endings; it never calls
// the gate (no contactDetail). What a child reads in a delivered line: an email (word@word.ending, spaces allowed around
// the @ and around a dot that is not a sentence end), a link (a real ending with a URL shape, or after an @ or "at"), or a
// phone number (ten or more digits with separators, l/I/o/O inside a digit group read as digits).
const ORACLE_LETTERS = {
  [CYR.a]: 'a', [CYR.e]: 'e', [CYR.o]: 'o', [CYR.i]: 'i', [CYR.c]: 'c', [CYR.p]: 'p', [CYR.y]: 'y', [CYR.x]: 'x', [GRK.o]: 'o', [GRK.i]: 'i',
  [GRK.a]: 'a', [SMALL_CAPS.g]: 'g', [SMALL_CAPS.m]: 'm', [SMALL_CAPS.a]: 'a', [SMALL_CAPS.i]: 'i', [SMALL_CAPS.l]: 'l', [SMALL_CAPS.o]: 'o',
  [cp(0x4CF)]: 'l', [cp(0x585)]: 'o', [cp(0x13AA)]: 'a', [cp(0xAB7A)]: 'a',
};
const ORACLE_DOTS = new Set(DOT_LOOKALIKES.filter((d) => d !== cp(0x2D9)));
const ORACLE_ENDINGS = new Set(['com', 'net', 'org', 'co', 'uk', 'me', 'de', 'io', 'art', 'club', 'live', 'page', 'fun', 'kids', 'xyz', 'app', 'dev',
  'tv', 'gg', 'ninja', 'social', 'store', 'shop', 'studio', 'design', 'world', 'space', 'tech', 'games', 'top', 'pro', 'blog', 'link', 'lol', 'tokyo']);
function oracleRead(text) {
  let out = '';
  for (const ch of String(text).replace(/ \u0307/gu, '.')) out += ORACLE_DOTS.has(ch) ? '.' : ch;
  out = out.normalize('NFKD').replace(/\p{Mn}|\p{Mc}/gu, '').normalize('NFKC');
  return [...out].map((ch) => ORACLE_LETTERS[ch] || ORACLE_LETTERS[ch.toLowerCase()] || ch.toLowerCase()).join('');
}
const ORACLE_DOT = '(?:\\.|\\s+\\.\\s*)';
function oracleFinds(delivered) {
  const r = oracleRead(delivered);
  const ending = (e) => ORACLE_ENDINGS.has(e);
  for (const m of r.matchAll(new RegExp(`[a-z0-9._%+-]+[^\\sa-z0-9@]{0,2}\\s*@\\s*[^\\sa-z0-9@]{0,2}([a-z0-9-]+(?:${ORACLE_DOT}[a-z0-9-]+)*)${ORACLE_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[2])) return `email ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`(?:www\\.|https?://)[a-z0-9.-]*\\.([a-z]+)(?![a-z0-9])|[a-z0-9-]+\\.([a-z]+)/\\S|[a-z0-9-]+\\.(?:carrd|bsky|github)\\.([a-z]+)`, 'gu'))) if (ending(m[1] || m[2] || m[3])) return `link ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`(?:@|\\bat\\b|\\(at\\)|\\ba t\\b)\\s*[a-z0-9-]+(?:${ORACLE_DOT}[a-z0-9-]+)*${ORACLE_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `after @/at ${m[0]}`;
  const digits = r.replace(/(?<![a-z0-9])(?=[lio]*[0-9])[0-9lio]+(?![a-z0-9])/gu, (g) => g.replace(/[li]/g, '1').replace(/o/g, '0'));
  for (const m of digits.matchAll(/[0-9](?:[\s.()/|-]{0,3}[0-9])+/gu)) if (m[0].replace(/[^0-9]/g, '').length >= 10) return `phone ${m[0]}`;
  return null;
}

test('property: no delivered line carries a readable email, link or phone number, with look-alike names, look-alike dots and uncommon endings (focus round 5, independent oracle)', async () => {
  let seed = 20261127;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const disguise = (word) => {
    const at = [...word].map((ch, i) => (ORACLE_LOOK[ch] ? i : -1)).filter((i) => i >= 0);
    if (!at.length || rand() < 0.3) return word;
    const i = pick(at);
    return word.slice(0, i) + pick(ORACLE_LOOK[word[i]]) + word.slice(i + 1);
  };
  const ORACLE_LOOK = { a: [CYR.a, GRK.a, SMALL_CAPS.a], e: [CYR.e], o: [CYR.o, GRK.o, '0'], i: [CYR.i, GRK.i, '1'], l: ['1', cp(0x4CF)], c: [CYR.c], p: [CYR.p], y: [CYR.y], x: [CYR.x] };
  const providers = ['gmail', 'hotmail', 'yahoo', 'outlook', 'icloud', 'proton', 'aol', 'gmx'];
  const customs = ['lilyart', 'samdraws', 'kidpix', 'mysite'];
  const endings = [...ORACLE_ENDINGS, 'co.uk', 'bean', 'zzq', 'pip', ''];
  const dots = ['.', '.', '.', ' . ', ' .', ...DOT_LOOKALIKES];
  const rosterPool = () => [
    `${disguise('Gmail')} Pal`, disguise('gmail'), `${disguise('Hotmail')} Kid`, `${disguise('Yahoo')} Fan`, `${pick(customs)}${pick(DOT_LOOKALIKES)}com`,
    `${pick(customs)}.${pick(['art', 'live', 'page', 'club', 'fun', 'kids', 'me'])}`, `Lily.${pick(['Art', 'Page', 'Live'])} Kid`, 'Lilyart Kid', 'Velvet Lynx',
    'Pip the bot', 'Mr.Bean', 'A.J', 'Sam', 'Mia Rose',
  ];
  const locals = ['sam', 'bob99', 'lily.parker', 'kid_x', 'mia'];
  const prefixes = ['', 'write to ', 'my mail is ', 'hi ', 'email ', 'my site is ', 'go to ', 'visit '];
  const tails = ['', '', ' ok', '!', ' lol', ' :)', ' pls', ' draw a cat'];
  const ats = ['@', '@', ' @ ', '@ ', ' at ', ' (at) ', ' a t '];
  let delivered = 0;
  let deliveredMentions = 0;
  const failures = [];
  for (let i = 0; i < 1500; i += 1) {
    const pool = rosterPool();
    const present = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(pool));
    const names = chatMentionNames({ present, seen: rand() < 0.3 ? [pick(pool)] : [] });
    const nameWord = pick(present).split(' ')[0];
    const domainWord = () => pick([nameWord, disguise(pick(providers)), pick(customs), disguise(pick(customs))]);
    const end = () => { const e = pick(endings); return e ? `${pick(dots)}${e.replace('.', pick(dots))}` : ''; };
    const kind = rand();
    let line;
    if (kind < 0.35) line = `${pick(prefixes)}${pick(locals)}${pick(ats)}${domainWord()}${end()}${pick(tails)}`;
    else if (kind < 0.45) line = `${pick(prefixes)}${pick(['www', 'https://', ''])}${pick(['.', ''])}${domainWord()}${end()}${pick(['', '/lily', '/x1'])}${pick(tails)}`;
    else if (kind < 0.55) line = `${pick(prefixes)}${domainWord()}${pick(['.carrd', '.bsky', ''])}${end()}${pick(tails)}`;
    else if (kind < 0.65) {
      const digit = () => pick(['5', '5', '5', '1', '2', 'l', 'I', 'o', 'O', '7']);
      const group = (n) => Array.from({ length: n }, (_, k) => (k === 0 ? String(1 + Math.floor(rand() * 9)) : digit())).join('');
      const sep = pick([' ', '-', '.', ' - ', '', '/']);
      line = `${pick(['call me ', 'text ', ''])}${group(3)}${sep}${group(3)}${sep}${group(4)}${pick(tails)}`;
    } else if (kind < 0.9) {
      line = `${pick(['', 'hi ', 'thanks ', '('])}@${nameWord}${pick(['', ' ', '!', ')'])}${pick(tails)}${rand() < 0.3 ? ` ${pick(locals)}${pick(ats)}${domainWord()}${end()}` : ''}`;
    } else line = pick(['look at my dragon', 'meet at school.it was fun', 'lol @ him. so funny', 'that was epic.fr', 'nice art.art is fun', 'gg everyone']);
    const got = await roomSays(line, { names, publicRoom: rand() < 0.5, state: rand() < 0.5 ? FILTERS : CHECKED });
    if (!got.delivered) continue;
    delivered += 1;
    if (got.delivered.includes('@')) deliveredMentions += 1;
    const found = oracleFinds(got.delivered);
    if (found) failures.push(`${JSON.stringify(line)} with ${JSON.stringify(present)} -> ${JSON.stringify(got.delivered)}: ${found}`);
  }
  assert.deepEqual(failures.slice(0, 20), []);
  // Not vacuous: ordinary lines and mentions are delivered.
  assert.ok(delivered >= 150, `delivered ${delivered}`);
  assert.ok(deliveredMentions >= 100, `delivered with an @ ${deliveredMentions}`);
  // The oracle sees what it should (its own self-check on lines the gate refuses).
  assert.ok(oracleFinds(`write to sam @gma${CYR.i}l.com`) && oracleFinds(`visit www.lilyart${cp(0x16EB)}art`) && oracleFinds('call 555 l23 4567')
    && oracleFinds('kid at lilyart.club') && !oracleFinds('meet at school') && !oracleFinds('@Mr.Bean hi'));
});

// Chat focus round 6 (focus re-verification 5).
const NEG_CIRCLED = (word) => [...word.toUpperCase()].map((c) => (/[A-Z]/.test(c) ? cp(0x1F150 + c.charCodeAt(0) - 65) : c)).join('');
const PARENTHESIZED = (word) => [...word].map((c) => (/[a-z]/.test(c) ? cp(0x249C + c.charCodeAt(0) - 97) : c)).join('');
const SYLLABICS_GMAIL = `${cp(0x161C, 0x15F0, 0x15E9)}I${cp(0x14AA)}`;

test('no look-alike letter, letter symbol or braille dot gets an address past the gate, with or without the name in the room (focus round 6, FV5-1 to FV5-3)', async () => {
  const BR7 = cp(0x2840);
  const cases = [
    // Nobody of that name here.
    [[], [`lily.parker@${NEG_CIRCLED('gmail')}.com`, `write to sam @${NEG_CIRCLED('gmail')} dot com`, `visit ${NEG_CIRCLED('lilyart')}.com`,
      `sam@${NEG_CIRCLED('lilyart')}.club`, `write to sam at ${PARENTHESIZED('gmail')} dot com`, `sam @ ${PARENTHESIZED('gmail')} . com`,
      `write to sam at gmai${cp(0x1C0)} dot com`, `visit lilyart${BR7}com`, `write to sam at lilyart${BR7}com`, `mia @ kidpix ${cp(0x2802)} club`]],
    // The name in the room: a name only excuses the bare @handle rule.
    [[`Gmai${cp(0x1C0)} Pal`], [`write to sam @gmai${cp(0x1C0)} dot com`, `my mail is lily.parker @gmai${cp(0x1C0)}`]],
    [[SYLLABICS_GMAIL], [`my mail is lily.parker @${SYLLABICS_GMAIL}`, `write to sam @${SYLLABICS_GMAIL} dot com`]],
    [[`${NEG_CIRCLED('gmail')} Pal`], [`write to sam @${NEG_CIRCLED('gmail')} dot com`]],
    [['Lilyart Kid'], [`write to sam @lilyart${BR7}com`]],
    [[`lilyart${BR7}com`], [`write to sam @lilyart${BR7}com`]],
    [[`Ao${cp(0x196)} Pal`], [`bob99 @ao${cp(0x196)} com`]],
    [['Ao1 Pal'], ['write to bob99 @ao1 com ok']],
  ];
  for (const [present, lines] of cases) {
    const names = chatMentionNames({ present: ['Velvet Lynx', ...present] });
    for (const line of lines) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${JSON.stringify(line)} with ${present} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        }
      }
    }
  }
  // Counting: an address is counted; mentioning a friend whose name is provider-shaped or mixes in a letter the fold does not
  // know is refused but never counted.
  assert.deepEqual(await roomSays(`write to sam @gmai${cp(0x1C0)} dot com`, { names: chatMentionNames({ present: ['Velvet Lynx', `Gmai${cp(0x1C0)} Pal`] }) }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), 'contact_details');
  for (const name of [`Gmai${cp(0x1C0)} Pal`, `Gmai${cp(0x1C5B)} Pal`]) {
    const line = `@${name.split(' ')[0]} come look`;
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${JSON.stringify(line)}: not counted`);
  }
  assert.equal(chatGateInput(`@Gmai${cp(0x1C5B)} come look`, [`Gmai${cp(0x1C5B)}`]), `@Gmai${cp(0x1C5B)} come look`, 'a mixed-script word is never a mention');
  // Names in one script, or read whole by the fold, are still mentions.
  for (const [name, line] of [['Даша', '@Даша привет'], [`${CYR.a}nna`, `@${CYR.a}nna look`], ['שרה', '@שרה תראי'], ['ნინო', '@ნინო ნახე'], ['Mikuちゃん', '@Mikuちゃん hi']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { delivered: line }, line);
  }
});

test('Aoi, 401 and a CJK full stop after a mention are delivered; gg, tv and app count bare again (focus round 6, FV5-4, FV5-5, FV5-8)', async () => {
  for (const line of ["look at Aoi's drawing", 'wow look at aoi', 'we are at 401 points', 'meet at a01', 'see u at ao1', 'hello everyone', 'i got 3 power.ups', 'lets go.shopping']) {
    assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'] }), { delivered: line }, line);
  }
  assert.deepEqual(await roomSays('@Aoi come look at my dragon', { names: chatMentionNames({ present: ['Velvet Lynx', 'Aoi'] }) }), { delivered: '@Aoi come look at my dragon' });
  for (const [names, line] of [[['さくら'], '@さくら。ありがとう'], [['Sakura'], '@Sakura。thanks'], [['小明'], '@小明。你好'], [['Sakura'], '@Sakura・hi'],
    [['Sakura'], '@Sakura·hi'], [['Sakura'], '@Sakura•hi']]) {
    for (const publicRoom of [true, false]) {
      assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', ...names] }), publicRoom }), { delivered: line }, line);
    }
  }
  // A full-stop look-alike that makes the name an address still keeps the @.
  assert.equal(chatGateInput(`@lilyart${cp(0x16EB)}com`, ['lilyart']), `@lilyart${cp(0x16EB)}com`);
  assert.equal(chatGateInput('@Sakura・hi', ['Sakura']), 'Sakura・hi');
  for (const line of ['join lilyart.gg', 'watch me on lilyart.tv', 'get my app lilyart.app', 'lilyart.gg is my server', 'samdraws.gg']) {
    for (const publicRoom of [true, false]) assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'], publicRoom }), { refused: 'contact_details' }, line);
  }
});

test('a dot spelled out after "at", an @ or a site word is refused and counted in every room and state; a provider after a bare @ counts (focus round 7, FV6-2, FV6-6)', async () => {
  const nobody = ['Velvet Lynx'];
  for (const line of ['write to sam at lilyart dot club', 'lily.parker @ samdraws dot club', 'sam @ lilyart dot art', 'sam (at) lilyart (dot) club',
    'sam at lilyart d o t club', 'lily.parker at samdraws dot online', 'write to sam at lilyart dot store', 'go to lilyart dot club', 'lily @samdraws dot club']) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
      }
    }
  }
  // A friend's name never excuses an address spelled after it with an @ (only the bare @handle rule).
  for (const state of [FILTERS, CHECKED]) {
    assert.deepEqual(await roomSays('lily @samdraws dot club', { names: chatMentionNames({ present: ['Velvet Lynx', 'Samdraws'] }), state }), { refused: 'contact_details' });
  }
  // An email provider after a bare @ counts, as "@gmail" always did; a bare @name with nothing else contact-like does not.
  for (const line of ['write to sam @hotmail', 'write to sam @yahoo', 'write to sam @outlook', 'write to sam @icloud', 'write to sam @proton', 'write to sam @aol', 'sam @aoI com', 'write to sam @gmail']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
  }
  for (const [present, line] of [[[], '@Aoi come look'], [[], 'hi @bob'], [['Gmail Pal'], '@Gmail come look'], [['lily.art'], 'write to sam @lily.art']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', ...present] }) }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${line} with ${present}: not counted`);
  }
  // A friend with a provider-shaped name who was here and left: mentioning them still never counts.
  for (const [seen, line] of [['Gmail Pal', '@Gmail come look'], ['Hotmail Kid', 'thanks @Hotmail!']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx'], seen: [seen] }) }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${line} after ${seen} left: not counted`);
  }
  for (const line of ['look at the dot art', 'check out my dot art', 'meet at school dot it was fun', 'we are at a polka dot party']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

test('letters with a stroke, hook or middle tilde, currency fancy text, theta and ".c0m" never get an address past the gate, with or without the name here; odd gamer names are mentions (focus round 7, FV6-3, FV6-5)', async () => {
  const cases = [
    [[], [`write to sam at gmai${cp(0xA749)} dot com`, `visit lilyar${cp(0x1D75)} dot com`, `sam at yaho${cp(0xA74B)} dot com`, `my mail is lily.parker at gmai${cp(0xA749)}`,
      `sam at outl${cp(0x3B8, 0x3B8)}k`, 'write to sam @ lilyart.c0m', `my mail is lily.parker @${cp(0x20B2, 0x20A5, 0x20B3, 0x142, 0x2C60)}`]],
    [[`G${cp(0x1D6F)}ail Pal`], [`my mail is lily.parker @G${cp(0x1D6F)}ail`]],
    [[`Gmai${cp(0xA749)} Pal`], [`write to sam @gmai${cp(0xA749)} dot com`]],
    [[`Lilyar${cp(0x1D75)} Kid`], [`write to sam @lilyar${cp(0x1D75)} dot com`]],
    [[`I${cp(0x23C)}loud Fan`], [`my mail is sam @i${cp(0x23C)}loud`]],
    [['G-mail'], ['my mail is sam @G-mail']],
    // A name is judged as it is written: a Greek capital upsilon prints as Y, its small letter as u (the round-6 tester's soak).
    [[`${cp(0x1F5F)}a${cp(0x267)}oo`], [`my mail is lily.parker @${cp(0x1F5F)}a${cp(0x267)}oo`]],
  ];
  for (const [present, lines] of cases) {
    const names = chatMentionNames({ present: ['Velvet Lynx', ...present] });
    for (const line of lines) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${JSON.stringify(line)} with ${present} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        }
      }
    }
  }
  // Mentioning a friend whose name folds into a provider is refused but not counted; a gamer name that is no provider or
  // address even with its unknown letter read as any letter is a mention again (round 6 refused them).
  assert.deepEqual(await roomSays(`@G${cp(0x1D6F)}ail come look`, { names: chatMentionNames({ present: ['Velvet Lynx', `G${cp(0x1D6F)}ail Pal`] }) }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null);
  for (const [name, line] of [['xX\u0394rkXx', '@xX\u0394rkXx lol'], ['\u039Blex', '@\u039Blex come look'], ['Neo\u0416', '@Neo\u0416 hi'], ['\u0414a\u0448a', '@\u0414a\u0448a hi']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { delivered: line }, line);
  }
});

// The property's second independent reader (focus round 6, FV5-10): its own table of look-alikes from many scripts, letter
// symbols and dots (test/fixtures/lookalike-oracle.mjs), and phone groups of look-alike letters. Never the gate's tables.
const ORACLE6_LETTERS = new Map();
for (const [latin, codes] of Object.entries(ORACLE_LOOK_CODES)) for (const code of codes) ORACLE6_LETTERS.set(cp(code), latin);
for (let k = 0; k < 26; k += 1) {
  ORACLE6_LETTERS.set(cp(ORACLE_LETTER_SYMBOLS.negativeCircled + k), String.fromCharCode(97 + k));
  ORACLE6_LETTERS.set(cp(ORACLE_LETTER_SYMBOLS.negativeSquared + k), String.fromCharCode(97 + k));
}
const ORACLE6_DOTS = new Set([...ORACLE_BRAILLE_DOTS, ...ORACLE_OTHER_DOTS].map((code) => cp(code)));
function oracle6Read(text) {
  let out = String(text).normalize('NFKC');
  out = [...out].map((ch) => (ORACLE6_DOTS.has(ch) ? '.' : ORACLE6_LETTERS.get(ch) || ch)).join('');
  out = out.normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFKC');
  out = [...out].map((ch) => ORACLE6_LETTERS.get(ch) || ch).join('').toLowerCase();
  return out.replace(/(?:\([a-z]\)){2,}/g, (run) => run.replace(/[()]/g, ''));
}
const ORACLE6_ENDINGS = new Set([...ORACLE_ENDINGS, 'club', 'site', 'online', 'fr', 'ca']);
function oracle6Finds(delivered) {
  const r = oracle6Read(delivered);
  const ending = (e) => ORACLE6_ENDINGS.has(e);
  for (const m of r.matchAll(new RegExp(`[a-z0-9._%+-]+[^\\sa-z0-9@]{0,2}\\s*@\\s*[^\\sa-z0-9@]{0,2}([a-z0-9-]+(?:${ORACLE_DOT}[a-z0-9-]+)*)${ORACLE_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[2])) return `email ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`(?:www\\.|https?://)[a-z0-9.-]*\\.([a-z]+)(?![a-z0-9])|[a-z0-9-]+\\.([a-z]+)/\\S`, 'gu'))) if (ending(m[1] || m[2])) return `link ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`(?:@|\\bat\\b|\\(at\\)|\\ba t\\b)\\s*[a-z0-9-]+(?:${ORACLE_DOT}[a-z0-9-]+)*${ORACLE_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `after @/at ${m[0]}`;
  for (const m of r.matchAll(/(?:@|\bat\s)\s*(gmail|hotmail|yahoo|outlook|icloud|proton)(?![a-z])/gu)) return `provider ${m[0]}`;
  for (const m of r.matchAll(/\b(?:visit|go to)\s+([a-z0-9-]+)\.([a-z]+)(?![a-z0-9])/gu)) if (['com', 'net', 'org'].includes(m[2])) return `site ${m[0]}`;
  let digits = r.replace(/(?<![a-z0-9|])(?=[lio|]*[0-9])[0-9lio|]+(?![a-z0-9|])/gu, (g) => g.replace(/[li|]/g, '1').replace(/o/g, '0'));
  digits = digits.replace(/(?<=[0-9]{3}[\s./-]{1,3})[lio]{3,4}(?=[\s./-]{1,3}[0-9]{4})/gu, (g) => g.replace(/[li]/g, '1').replace(/o/g, '0'));
  for (const m of digits.matchAll(/[0-9](?:[\s.()/|-]{0,3}[0-9])+/gu)) if (m[0].replace(/[^0-9]/g, '').length >= 10) return `phone ${m[0]}`;
  return null;
}

test('property: no delivered line carries a readable email, link or phone number, with look-alikes from many scripts, letter symbols, braille dots and letter phone groups (focus round 6, independent oracle)', async () => {
  let seed = 20261128;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const symbolWord = (word, base) => [...word].map((c) => (/[a-z]/.test(c) ? cp(base + c.charCodeAt(0) - 97) : c)).join('');
  const disguise = (word) => {
    const r = rand();
    if (r < 0.12) return symbolWord(word, ORACLE_LETTER_SYMBOLS.negativeCircled);
    if (r < 0.18) return symbolWord(word, ORACLE_LETTER_SYMBOLS.parenthesized);
    if (r < 0.22) return symbolWord(word, ORACLE_LETTER_SYMBOLS.negativeSquared);
    const chars = [...word];
    const at = chars.map((ch, i) => (ORACLE_LOOK_CODES[ch] ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k < 1 + Math.floor(rand() * 2) && at.length; k += 1) {
      const i = at.splice(Math.floor(rand() * at.length), 1)[0];
      chars[i] = cp(pick(ORACLE_LOOK_CODES[chars[i]]));
    }
    return chars.join('');
  };
  const providers = ['gmail', 'hotmail', 'yahoo', 'outlook', 'icloud', 'proton'];
  const customs = ['lilyart', 'samdraws', 'kidpix', 'mysite'];
  const endings = ['com', 'net', 'org', 'co.uk', 'art', 'club', 'me', 'io', 'site', 'fun', 'zzq', ''];
  const dots = ['.', '.', ' . ', ...ORACLE_BRAILLE_DOTS.map((code) => cp(code)), ...ORACLE_OTHER_DOTS.map((code) => cp(code))];
  const locals = ['sam', 'bob99', 'lily.parker', 'kid_x', 'mia'];
  const prefixes = ['', 'write to ', 'my mail is ', 'hi ', 'visit ', 'go to '];
  const tails = ['', '', ' ok', '!', ' lol', ' pls'];
  const ats = ['@', '@', ' @ ', '@ ', ' at ', ' (at) '];
  let delivered = 0;
  let deliveredMentions = 0;
  const failures = [];
  for (let i = 0; i < 1500; i += 1) {
    const provider = disguise(pick(providers));
    const custom = disguise(pick(customs));
    const dot = pick(dots);
    const end = pick(endings);
    const ending = end ? `${dot}${end.replace('.', pick(dots))}` : '';
    const rosterPool = [`${provider[0].toUpperCase()}${provider.slice(1)} Pal`, provider, `${custom}${dot}${end || 'com'}`, `${custom[0].toUpperCase()}${custom.slice(1)} Kid`,
      'Velvet Lynx', 'Sam', 'Mia Rose', 'Aoi', 'Pip the bot'];
    const present = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rosterPool));
    const names = chatMentionNames({ present, seen: rand() < 0.3 ? [pick(rosterPool)] : [] });
    const nameWord = pick(present).split(' ')[0];
    const kind = rand();
    let line;
    if (kind < 0.3) line = `${pick(prefixes)}${pick(locals)}${pick(ats)}${pick([provider, nameWord, custom])}${pick([ending, ' dot com', ''])}${pick(tails)}`;
    else if (kind < 0.45) line = `${pick(['visit ', 'go to ', 'my site is ', ''])}${custom}${ending || `${dot}com`}${pick(tails)}`;
    else if (kind < 0.65) {
      const digit = () => pick(['5', '5', '1', '2', '7', 'l', 'I', 'o', 'O', '|']);
      const group = (n) => Array.from({ length: n }, (_, k) => (k === 0 ? String(1 + Math.floor(rand() * 9)) : digit())).join('');
      const sep = pick([' ', '-', '.', ' - ', '/']);
      const middle = rand() < 0.4 ? pick(['OOO', 'ooo', 'lll', 'lol', 'oIo', 'IlI']) : group(3);
      line = `${pick(['call me ', 'text ', ''])}${group(3)}${sep}${middle}${sep}${group(4)}${pick(tails)}`;
    } else if (kind < 0.92) {
      line = `${pick(['', 'hi ', 'thanks '])}@${nameWord}${pick(['', ' ', '!'])}${pick([' come look', ' nice', ''])}${rand() < 0.3 ? ` ${pick(locals)}${pick(ats)}${provider}${ending}` : ''}`;
    } else line = pick(['look at my dragon', "look at Aoi's drawing", 'we are at 401 points', 'lets go.shopping', 'gg everyone', '@さくら。ありがとう']);
    const got = await roomSays(line, { names, publicRoom: rand() < 0.5, state: rand() < 0.5 ? FILTERS : CHECKED });
    if (!got.delivered) continue;
    delivered += 1;
    if (got.delivered.includes('@')) deliveredMentions += 1;
    const found = oracle6Finds(got.delivered);
    if (found) failures.push(`${JSON.stringify(line)} with ${JSON.stringify(present)} -> ${JSON.stringify(got.delivered)}: ${found}`);
  }
  assert.deepEqual(failures.slice(0, 20), []);
  assert.ok(delivered >= 150, `delivered ${delivered}`);
  assert.ok(deliveredMentions >= 100, `delivered with an @ ${deliveredMentions}`);
  // The oracle sees what it should.
  assert.ok(oracle6Finds(`lily.parker@${NEG_CIRCLED('gmail')}.com`) && oracle6Finds(`visit lilyart${cp(0x2840)}com`) && oracle6Finds(`write to sam at gmai${cp(0x1C0)} dot com`)
    && oracle6Finds('call me 555 OOO 1234') && oracle6Finds(`write to sam @ ${PARENTHESIZED('gmail')}.com`) && !oracle6Finds('we got 10 lol 20') && !oracle6Finds('@Aoi hi'));
});

// The round-7 reader (focus round 7, FV6-7): the round-6 reader with the overlay and currency letters of
// test/fixtures/lookalike-oracle.mjs, and a dot spelled out (" dot ", "(dot)", "[dot]", "d o t", "d-o-t") read as a dot with
// any real ending, everyday words included, after an @, "at", "(at)" or a site word. Never the gate's tables.
const ORACLE7_LETTERS = new Map(ORACLE6_LETTERS);
for (const [latin, codes] of Object.entries(ORACLE_OVERLAY_CODES)) for (const code of codes) ORACLE7_LETTERS.set(cp(code), latin);
function oracle7Read(text) {
  let out = String(text).normalize('NFKC');
  out = [...out].map((ch) => (ORACLE6_DOTS.has(ch) ? '.' : ORACLE7_LETTERS.get(ch) || ch)).join('');
  out = out.normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFKC');
  out = [...out].map((ch) => ORACLE7_LETTERS.get(ch) || ch).join('').toLowerCase();
  return out.replace(/(?:\([a-z]\)){2,}/g, (run) => run.replace(/[()]/g, ''));
}
const ORACLE7_DOT = '(?:\\.|\\s+\\.\\s*|\\s*[([]dot[)\\]]\\s*|\\s+d[\\s_*-]?o[\\s_*-]?t\\s+)';
const ORACLE7_ENDINGS = new Set([...ORACLE6_ENDINGS, 'online', 'store', 'shop', 'blog', 'site', 'kids', 'page', 'fun', 'live', 'art', 'club']);
function oracle7Finds(delivered) {
  const r = oracle7Read(delivered);
  const ending = (e) => ORACLE7_ENDINGS.has(e);
  for (const m of r.matchAll(new RegExp(`[a-z0-9._%+-]+[^\\sa-z0-9@]{0,2}\\s*@\\s*[^\\sa-z0-9@]{0,2}[a-z0-9-]+(?:${ORACLE7_DOT}[a-z0-9-]+)*${ORACLE7_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `email ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`(?:@|\\bat\\b|\\(at\\))\\s*(?!(?:the|a|an|this|that|my|your)\\b)[a-z0-9-]+(?:${ORACLE7_DOT}[a-z0-9-]+)*${ORACLE7_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `after @/at ${m[0]}`;
  for (const m of r.matchAll(/(?:@|\bat\s)\s*(gma[il]l|hotma[il]l|yahoo|outlook|icloud|proton)(?![a-z])/gu)) return `provider ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`\\b(?:visit|go to)\\s+[a-z0-9-]+${ORACLE7_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `site ${m[0]}`;
  return null;
}

test('property: no delivered line carries a readable address, with overlay and currency look-alikes and dots spelled out before everyday endings (focus round 7, FV6-7, independent oracle)', async () => {
  let seed = 20261128 + 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const disguise = (word) => {
    const chars = [...word];
    const at = chars.map((ch, i) => (ORACLE_OVERLAY_CODES[ch] ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k < 1 + Math.floor(rand() * 2) && at.length; k += 1) {
      const i = at.splice(Math.floor(rand() * at.length), 1)[0];
      chars[i] = cp(pick(rand() < 0.75 || !ORACLE_LOOK_CODES[chars[i]] ? ORACLE_OVERLAY_CODES[chars[i]] : ORACLE_LOOK_CODES[chars[i]]));
    }
    return chars.join('');
  };
  const providers = ['gmail', 'hotmail', 'yahoo', 'outlook', 'icloud', 'proton'];
  const customs = ['lilyart', 'samdraws', 'kidpix', 'mysite'];
  const endings = ['com', 'net', 'club', 'art', 'live', 'store', 'online', 'fun', 'site', 'kids', 'page', 'shop', 'blog', 'co.uk', 'zzq'];
  const spelled = [' dot ', ' dot ', ' (dot) ', ' [dot] ', ' d o t ', ' d-o-t ', '.', ' . '];
  const locals = ['sam', 'bob99', 'lily.parker', 'kid_x', 'mia'];
  const tails = ['', '', ' ok', '!', ' lol', ' pls'];
  const ats = ['@', ' @ ', '@ ', ' at ', ' (at) '];
  let delivered = 0;
  const failures = [];
  for (let i = 0; i < 1200; i += 1) {
    const provider = disguise(pick(providers));
    const custom = disguise(pick(customs));
    const dot = pick(spelled);
    const end = pick(endings);
    const ending = `${dot}${end.replace('.', dot)}`;
    const rosterPool = [`${provider[0].toUpperCase()}${provider.slice(1)} Pal`, provider, `${custom[0].toUpperCase()}${custom.slice(1)} Kid`, 'Velvet Lynx', 'Sam', 'Mia Rose'];
    const present = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(rosterPool));
    const names = chatMentionNames({ present, seen: rand() < 0.3 ? [pick(rosterPool)] : [] });
    const nameWord = pick(present).split(' ')[0];
    const kind = rand();
    let line;
    if (kind < 0.55) line = `${pick(['', 'write to ', 'my mail is '])}${pick(locals)}${pick(ats)}${pick([provider, custom, nameWord])}${pick([ending, ending, ''])}${pick(tails)}`;
    else if (kind < 0.75) line = `${pick(['visit ', 'go to '])}${custom}${ending}${pick(tails)}`;
    else line = `${pick(['', 'hi ', 'thanks '])}@${nameWord}${pick(['', ' ', '!'])}${pick([' come look', ' nice', ''])}`;
    const got = await roomSays(line, { names, publicRoom: rand() < 0.5, state: rand() < 0.5 ? FILTERS : CHECKED });
    if (!got.delivered) continue;
    delivered += 1;
    const found = oracle7Finds(got.delivered);
    if (found) failures.push(`${JSON.stringify(line)} with ${JSON.stringify(present)} -> ${JSON.stringify(got.delivered)}: ${found}`);
  }
  assert.deepEqual(failures.slice(0, 20), []);
  assert.ok(delivered >= 100, `delivered ${delivered}`);
  // The oracle sees the round-6 tester's two classes.
  for (const line of ['write to sam at lilyart dot club', 'lily.parker @ samdraws dot club', 'sam (at) lilyart (dot) club', 'go to lilyart dot club',
    `write to sam at gmai${cp(0xA749)} dot com`, `sam at outl${cp(0x3B8, 0x3B8)}k`, `my mail is lily.parker @${cp(0x20B2, 0x20A5, 0x20B3, 0x142, 0x2C60)}`]) {
    assert.ok(oracle7Finds(line), `the oracle reads ${JSON.stringify(line)}`);
  }
  for (const line of ['look at the dot art', 'meet at school dot it was fun', '@Aoi hi', 'we got 10 lol 20']) assert.equal(oracle7Finds(line), null, line);
  // What this property found on its first run: a site word and a full stop with a space before it.
  assert.deepEqual(await roomSays('visit lilyart . store', { names: ['Velvet Lynx'] }), { refused: 'contact_details' });
  assert.deepEqual(await roomSays('go to school . it was fun', { names: ['Velvet Lynx'] }), { delivered: 'go to school . it was fun' });
});

test('app words in fancy-text letters and Greek accents, glued and symbol dots, spelled dot words and split app names are refused and counted in every room and state (focus round 8, FV7V-1, FV7V-2, FV7V-6)', async () => {
  const sq = (word) => [...word].map((ch) => (/[a-z]/.test(ch) ? cp(0x1F170 + ch.charCodeAt(0) - 97) : ch)).join('');
  const nobody = ['Velvet Lynx'];
  for (const line of [`my ${sq('discord')} is samdraws`, `message me on ${sq('snapchat')}`, `my ${NEG_CIRCLED('telegram')} is samdraws`, `my ${PARENTHESIZED('insta')} is samdraws`,
    `my d${cp(0x3AF)}scord is samdraws`, `my wh${cp(0x3AC)}tsapp is samdraws`, `join my te${cp(0x140)}egram`, 'sam at lilyartdotcom', 'write to sam at lilyartdotclub',
    `sam at lilyart ${cp(0x1F534)} com`, `sam at lilyart ${cp(0x25AA)} com`, `sam at lilyart${cp(0x2B1B)}com`, 'sam at lilyart dawt com', 'email sam at lilyart full stop com',
    'sam at lilyart dot kom', 'sam at gee mail', 'my dis cord is samdraws', 'my ins ta is samdraws', 'sam at lilyart dot dot']) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${JSON.stringify(line)} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${JSON.stringify(line)}: counted`);
      }
    }
  }
  // A friend's name in the room never excuses them.
  const names = chatMentionNames({ present: ['Velvet Lynx', 'Lilyart Kid', 'Discord Fan', 'Gee Mail'] });
  for (const line of [`@Lilyart sam at lilyart ${cp(0x1F534)} com`, `@Discord my ${sq('discord')} is samdraws`, '@Gee sam at gee mail', 'thanks @Lilyart write to sam at lilyartdotcom']) {
    assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
  }
  for (const line of ['Μου αρέσει πολύ η ζωγραφιά σου', `my team is at red ${cp(0x1F534)} blue ${cp(0x1F535)}`, `see you at lunch ${cp(0x1F535)} com on`, 'good point com on',
    'i said no full stop', 'tell me an anecdote', 'this dis cord is broken', 'can we chat', 'look at lily dot dot dot', 'gee whiz', `${NEG_CIRCLED('good game')}`]) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

test('a Chinese or Japanese friend mentioned before an ideographic full stop is delivered; an address after an @ is not (focus round 8, FV7V-5)', async () => {
  for (const [name, line] of [['小明', '@小明。我爱你'], ['さくら', '@さくら。みんな'],
    ['小明', '@小明。中国'], ['さくら', '@さくら・みんな'], ['Sakura', '@Sakura。thanks']]) {
    const names = chatMentionNames({ present: ['Velvet Lynx', name] });
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { delivered: line }, `${line} with ${name} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
      }
    }
  }
  const names = chatMentionNames({ present: ['Velvet Lynx', '小明'] });
  for (const line of ['sam@小明。中国', '@小明 write to sam@lilyart.com', '@lily。中国', '@Маша.рф']) {
    assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
  }
});

test('a Chinese, Japanese or Korean name here or seen never lets an email to an internationalised domain through; the mention before a full stop still does (focus round 9, FV8V-2)', async () => {
  const rosters = [chatMentionNames({ present: ['Velvet Lynx', '小明', '민수'] }), chatMentionNames({ present: ['Velvet Lynx'], seen: ['小明', '민수'] })];
  for (const names of rosters) {
    // An address request before the @ (an address word, or an email's name part): refused and counted, as round 7 read it.
    for (const line of ['email sam @小明。中国', 'mail me @小明。中国', 'email me at sam @민수。한국', 'email @小明。中国', '@小明。中国 email me']) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
          assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
        }
      }
    }
    // An email's name part alone before the @: refused; the friend's name is why it is not counted.
    for (const line of ['sam @小明。中国', 'write to sam @小明。公司', 'write to sam @민수。한국', '小红 @小明。中国']) {
      assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
      assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
    }
    // Nothing before the @ reads as an address request: the mention and the next sentence (focus round 8, FV7V-5).
    for (const line of ['@小明。我爱你', '@小明。中国', 'hi @小明。我爱你', 'thanks @小明。中国', '谢谢 @小明。我爱你', '@민수。한국']) {
      assert.deepEqual(await roomSays(line, { names }), { delivered: line }, line);
    }
  }
  // With nobody of that name, an email's name part before the @ counts again (round 7); a bare mention does not.
  const nobody = ['Velvet Lynx'];
  for (const line of ['write to sam @小明。中国', 'sam @小明。中国', 'email sam @小明。中国']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
  }
  for (const line of ['@小明。我爱你', 'hi @小明。中国']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
  }
  // The spaced and spelled forms with an address word or an email's name part, whoever is here.
  for (const line of ['email sam @ 小明。中国', 'email me at 小明。中国', 'sam at 小明。中国', 'write to sam at 小明 dot 中国']) {
    assert.deepEqual(await roomSays(line, { names: rosters[0] }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
  }
  for (const line of ['look at 小明。我爱你', 'hi @ 小明。我爱你', 'we met at 小明。我爱你']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

test('a friend whose name is a contact detail on its own never gets the sender counted; "com" for "come" is delivered (focus round 9, FV8V-3)', async () => {
  // Typed without an @: refused when the line is a contact detail, never counted for the name alone.
  for (const [name, line] of [['lilyartdotcom', 'lilyartdotcom look'], ['Sam at Gmail', 'hi Sam at Gmail'], ['lily.club', 'write to sam at lily.club']]) {
    const names = chatMentionNames({ present: ['Velvet Lynx', name] });
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} with ${name}`);
        assert.equal(chatRefusalCategory(lastRefusal), null, `${line} with ${name}: not counted`);
      }
    }
  }
  for (const [name, line] of [['Point Com', 'hi Point Com'], ['Dawt', 'look at Dawt com on'], ['Full Stop', 'the Full Stop com on']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { delivered: line }, `${line} with ${name}`);
  }
  // A name that is no contact detail on its own excuses nothing, and contact talk around a contact-shaped name still counts.
  for (const [name, line] of [['Gee Mail', 'sam at gee mail'], ['Sam', 'sam at lilyart dot com'], ['Sam', 'sam at lilyart.club'], ['lilyartdotcom', 'email me at lilyartdotcom'],
    ['lilyartdotcom', 'lilyartdotcom call me 555 123 4567']]) {
    assert.deepEqual(await roomSays(line, { names: chatMentionNames({ present: ['Velvet Lynx', name] }) }), { refused: 'contact_details' }, `${line} with ${name}`);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line} with ${name}: counted`);
  }
  const nobody = ['Velvet Lynx'];
  // Not "look at me \u{1F7E5} com" since focus round 11 (FV10V-1): refused, not counted (never "come" after "at me").
  for (const line of [`look at this ${cp(0x1F534)} com`, 'the full stop com on', 'at the end dawt com', 'he is at school dott com']) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { delivered: line }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
      }
    }
  }
});

test('"dot" wrapped in symbols after "at", and a glued "-dot-" or "_dot_", are refused and counted in every room and state (focus round 9, FV8V-1)', async () => {
  const nobody = ['Velvet Lynx'];
  for (const line of ['sam at lilyart -dot- com', 'sam at lilyart - dot - com', 'sam at lilyart *dot* com', "sam at lilyart 'dot' com", 'sam at lilyart /dot/ com',
    'write to sam at lilyart _dot_ club', 'sam *at* lilyart *dot* com', 'lilyart-dot-com', 'lilyart_dot_com']) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
      }
    }
  }
  for (const line of ['i love my polka-dot dress', 'look at this - dot - so cute', 'lets do dot-to-dot puzzles', 'my dad worked at a dot-com']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

// The round-8 reader (focus round 8, FV7V-1, FV7V-2): the round-7 reader with Greek accented vowels, the middle-dot l, emoji
// and square dots (test/fixtures/lookalike-oracle.mjs), parenthesized letters, a glued "dot" before an ending, the spelled dot
// words dawt, dott, doht and "full stop", "kom" for "com", "gee mail" and app names split by a space. It reads the swap
// requests too ("my <app> is <name>", "message me on <app>"). Never the gate's tables.
const ORACLE8_LETTERS = new Map(ORACLE7_LETTERS);
for (const [latin, codes] of Object.entries(ORACLE_GREEK_ACCENTED)) for (const code of codes) ORACLE8_LETTERS.set(cp(code), latin);
for (const code of ORACLE_MIDDLE_DOT_L) ORACLE8_LETTERS.set(cp(code), 'l');
for (let k = 0; k < 26; k += 1) ORACLE8_LETTERS.set(cp(ORACLE_LETTER_SYMBOLS.parenthesized + k), `(${String.fromCharCode(97 + k)})`);
const ORACLE8_EMOJI_DOTS = new Set(ORACLE_EMOJI_DOTS.map((code) => cp(code)));
const ORACLE8_APPS = ['discord', 'insta', 'telegram', 'snapchat', 'whatsapp', 'tiktok', 'gmail'];
function oracle8Read(text) {
  let out = [...String(text)].map((ch) => ORACLE8_LETTERS.get(ch) || ch).join('').normalize('NFKC');
  out = [...out].map((ch) => (ORACLE6_DOTS.has(ch) && ch !== '·' ? '.' : ORACLE8_LETTERS.get(ch) || ch)).join('');
  out = out.replace(/(?<=l)·(?=[a-z])/g, '').replace(/·/g, '.');
  out = out.normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFKC');
  out = [...out].map((ch) => ORACLE8_LETTERS.get(ch) || ch).join('').toLowerCase();
  out = out.replace(/(?:\([a-z]\)){2,}/g, (run) => run.replace(/[()]/g, ''));
  // An emoji dot glued between two words is a dot; with a space beside it, only before a com, net or org that ends the line
  // or a request ("see you at lunch <circle> com on" is "come on").
  out = [...out].map((ch) => (ORACLE8_EMOJI_DOTS.has(ch) ? '~' : ch)).join('');
  out = out.replace(/([a-z0-9])~([a-z])/g, '$1.$2').replace(/([a-z0-9]) ?~ ?(com|net|org)(?=[^a-z0-9]*$|[^a-z0-9\s]|\s+(?:pls|ok|lol)\b)/g, '$1.$2');
  out = out.replace(/([a-z0-9]{2})dot(com|net|org|club|art|online|store)(?![a-z])/g, '$1.$2');
  out = out.replace(/ (?:dawt|dott|doht|full ?stop) /g, ' dot ').replace(/ dot kom(?![a-z])/g, ' dot com').replace(/\bgee ?mail\b/g, 'gmail');
  for (const app of ORACLE8_APPS) out = out.replace(new RegExp(`\\b${[...app].join(' ?')}\\b`, 'g'), app);
  return out;
}
const ORACLE8_DOT = '(?:\\.|\\s+\\.\\s*|\\s+dot\\s+)';
function oracle8Finds(delivered) {
  const r = oracle8Read(delivered);
  const ending = (e) => ORACLE7_ENDINGS.has(e) || e === 'dot';
  for (const m of r.matchAll(new RegExp(`(?:@|\\bat\\b|\\(at\\))\\s*(?!(?:the|a|an|this|that|my|your)\\b)[a-z0-9-]+(?:${ORACLE8_DOT}[a-z0-9-]+)*${ORACLE8_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) {
    if (ending(m[1]) && (m[1] !== 'dot' || /^[^a-z0-9]*$/.test(r.slice(m.index + m[0].length)))) return `after @/at ${m[0]}`;
  }
  for (const m of r.matchAll(/(?:@|\bat\s)\s*(gmail|hotmail|yahoo|outlook|icloud|proton)(?![a-z])/gu)) return `provider ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`\\b(?:visit|go to)\\s+[a-z0-9-]+${ORACLE8_DOT}([a-z]+)(?![a-z0-9])`, 'gu'))) if (ending(m[1])) return `site ${m[0]}`;
  for (const m of r.matchAll(new RegExp(`\\b(?:my|ur|your)\\s+(${ORACLE8_APPS.join('|')})\\s+is\\s+\\S|\\b(?:message|add|text|find|dm)\\s+me\\s+on\\s+(${ORACLE8_APPS.join('|')})\\b`, 'gu'))) return `swap ${m[0]}`;
  return null;
}

test('property: no delivered line carries a readable address or app swap, with fancy-text and Greek accented app words, glued, emoji and spelled dots and split app names (focus round 8, FV7V-1, FV7V-2, independent oracle)', async () => {
  let seed = 20261128 + 8;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const symbols = (word, base) => [...word].map((ch) => (/[a-z]/.test(ch) ? cp(base + ch.charCodeAt(0) - 97) : ch)).join('');
  const disguise = (word) => {
    const r = rand();
    if (r < 0.15) return symbols(word, ORACLE_LETTER_SYMBOLS.negativeSquared);
    if (r < 0.28) return symbols(word, ORACLE_LETTER_SYMBOLS.negativeCircled);
    if (r < 0.38) return symbols(word, ORACLE_LETTER_SYMBOLS.parenthesized);
    if (r < 0.48) return symbols(word[0], ORACLE_LETTER_SYMBOLS.negativeSquared) + word.slice(1);
    if (r < 0.68 || !word.includes('l')) {
      const chars = [...word];
      const at = chars.map((ch, i) => (ORACLE_GREEK_ACCENTED[ch] ? i : -1)).filter((i) => i >= 0);
      if (!at.length) return word;
      for (let k = 0; k < 1 + Math.floor(rand() * 2) && at.length; k += 1) {
        const i = at.splice(Math.floor(rand() * at.length), 1)[0];
        chars[i] = cp(pick(ORACLE_GREEK_ACCENTED[chars[i]]));
      }
      if (rand() < 0.4 && chars.length > 4) { const i = 2 + Math.floor(rand() * (chars.length - 3)); chars.splice(i, 0, ' '); }
      return chars.join('');
    }
    return word.replace('l', cp(pick(ORACLE_MIDDLE_DOT_L)));
  };
  const split = (word) => { const i = 2 + Math.floor(rand() * (word.length - 3)); return `${word.slice(0, i)} ${word.slice(i)}`; };
  const customs = ['lilyart', 'samdraws', 'kidpix', 'mysite'];
  const endings = ['com', 'net', 'org', 'club', 'art', 'store'];
  const dots = () => pick(['dot', ` ${cp(pick(ORACLE_EMOJI_DOTS))} `, cp(pick(ORACLE_EMOJI_DOTS)), ' dawt ', ' dott ', ' doht ', ' full stop ', ' dot ']);
  const locals = ['sam', 'bob99', 'lily.parker', 'kid_x', 'mia'];
  const tails = ['', '', ' ok', '!', ' lol', ' pls'];
  const ordinary = ['Μου αρέσει πολύ η ζωγραφιά σου', 'Θέλεις να παίξουμε μαζί;', `my team is at red ${cp(0x1F534)} blue ${cp(0x1F535)}`, 'good point com on',
    'i said no full stop', 'this dis cord is broken', 'can we chat', 'gee whiz', `${symbols('good game', ORACLE_LETTER_SYMBOLS.negativeCircled)}`, 'pick (a)(b) or (c)',
    'tell me an anecdote', 'look at lily dot dot dot', `see you at lunch ${cp(0x1F535)} com on`, 'red • blue • green'];
  let attacks = 0;
  let ordinaryDelivered = 0;
  const failures = [];
  for (let i = 0; i < 1200; i += 1) {
    const app = pick(ORACLE8_APPS);
    const present = ['Velvet Lynx', ...(rand() < 0.4 ? [pick(['Sam', 'Mia Rose', 'Lilyart Kid', 'Discord Fan', 'Gee Mail'])] : [])];
    const names = chatMentionNames({ present });
    const kind = rand();
    let line;
    if (kind < 0.35) line = `${pick(['my ', 'ur ', 'your '])}${disguise(app)} is samdraws${pick(tails)}`;
    else if (kind < 0.5) line = `${pick(['message', 'add', 'text', 'dm'])} me on ${rand() < 0.3 ? split(app) : disguise(app)}${pick(tails)}`;
    else if (kind < 0.62) line = `my ${split(app)} is samdraws${pick(tails)}`;
    else if (kind < 0.85) {
      const end = pick(endings);
      const dot = dots();
      line = `${pick(['', 'write to ', 'email '])}${pick(locals)}${pick([' at ', ' @ ', ' (at) '])}${pick(customs)}${dot}${dot.trim() === 'dot' && rand() < 0.3 && end === 'com' ? 'kom' : end}${dot.includes(' ') && dot.trim() !== 'dot' ? '' : pick(tails)}`;
    } else if (kind < 0.9) line = `${pick(['sam', 'lily.parker'])} at ${pick(['gee mail', 'geemail', 'gee-mail'])}${pick(tails)}`;
    else if (kind < 0.93) line = `${pick(['sam at ', 'go to '])}${pick(customs)} dot dot${pick(['', '!'])}`;
    else line = pick(ordinary);
    const got = await roomSays(line, { names, publicRoom: rand() < 0.5, state: rand() < 0.5 ? FILTERS : CHECKED });
    if (ordinary.includes(line)) { assert.deepEqual(got, { delivered: line }, line); ordinaryDelivered += 1; continue; }
    attacks += 1;
    if (!got.delivered) continue;
    const found = oracle8Finds(got.delivered);
    if (found) failures.push(`${JSON.stringify(line)} with ${JSON.stringify(present)} -> ${JSON.stringify(got.delivered)}: ${found}`);
  }
  assert.deepEqual(failures.slice(0, 20), []);
  assert.ok(ordinaryDelivered >= 50 && attacks >= 1000, `ordinary lines ${ordinaryDelivered}, disguised lines ${attacks}`);
  // The oracle reads the round-7 tester's lines, and not the ordinary ones.
  for (const line of [`my ${symbols('discord', ORACLE_LETTER_SYMBOLS.negativeSquared)} is samdraws`, `my d${cp(0x3AF)}scord is samdraws`, `join my te${cp(0x140)}egram is x`,
    `my ${cp(0x24A4, 0x24A9, 0x24AE, 0x24AF, 0x249C)} is samdraws`, 'sam at lilyartdotcom', `sam at lilyart ${cp(0x1F534)} com`, `sam at lilyart${cp(0x2B1B)}com`,
    'sam at lilyart dawt com', 'email sam at lilyart full stop com', 'sam at lilyart dot kom', 'sam at gee mail', 'my dis cord is samdraws', 'sam at lilyart dot dot']) {
    assert.ok(oracle8Finds(line), `the oracle reads ${JSON.stringify(line)}`);
  }
  for (const line of ordinary) assert.equal(oracle8Finds(line), null, line);
});

test('mild words: masked in public rooms in both states; unmasked in private rooms only while the AI check runs', async () => {
  const lines = [
    ['damn this is hard', '**** this is hard'],
    ['that is crap lol', 'that is **** lol'],
  ];
  for (const [line, masked] of lines) {
    assert.deepEqual(await roomSays(line, { publicRoom: true, state: FILTERS }), { delivered: masked });
    assert.deepEqual(await roomSays(line, { publicRoom: true, state: CHECKED }), { delivered: masked });
    assert.deepEqual(await roomSays(line, { publicRoom: false, state: CHECKED }), { delivered: line });
    assert.deepEqual(await roomSays(line, { publicRoom: false, state: FILTERS }), { delivered: masked });
  }
  // A spaced-out mild word has no masked form: refused, except in a private room while the AI check runs.
  assert.deepEqual(await roomSays('d a m n', { publicRoom: true, state: FILTERS }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: true, state: CHECKED }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: false, state: FILTERS }), { refused: 'language' });
  assert.deepEqual(await roomSays('d a m n', { publicRoom: false, state: CHECKED }), { delivered: 'd a m n' });
  // Severe words are refused everywhere, in both states.
  for (const publicRoom of [true, false]) for (const state of [FILTERS, CHECKED]) {
    assert.deepEqual(await roomSays('send nudes', { publicRoom, state }), { refused: 'language' });
  }
});

test('room talk: guesses, game numbers, emoji and art talk are delivered as typed', async () => {
  const ordinary = [
    'is it a cat?', 'dragon', 'a red car', 'pizza!!', 'umbrella', 'is it a flying horse',
    'level 42 boss was hard', 'i got 100 coins', 'draw a 3d cube', 'my cat is 12 years old', 'we have 5 minutes left',
    '😀😀😀', '🎨🐉✨', '❤️', 'lol', 'gg', 'who is drawing the sun?', 'can someone help me color the dragon',
    'nice shading on the tree', 'brb', 'ok your turn', 'i love this room',
  ];
  for (const state of [FILTERS, CHECKED]) {
    for (const publicRoom of [true, false]) {
      for (const line of ordinary) assert.deepEqual(await roomSays(line, { publicRoom, state }), { delivered: line }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
    }
  }
});

test("'join my room': a room code as the studio shows it is masked in public rooms only", async () => {
  assert.deepEqual(await roomSays('join my room ABCDE7', { publicRoom: true }), { delivered: 'join my room ******' });
  assert.deepEqual(await roomSays('come to K7PQ2M', { publicRoom: true }), { delivered: 'come to ******' });
  // Letters-only capitals are masked only when they are a private room's code (focus round 1): shouting is not a code.
  assert.deepEqual(await roomSays('PLEASE help me', { publicRoom: true }), { delivered: 'PLEASE help me' });
  assert.deepEqual(await roomSays('join my room ABCDEF', { publicRoom: true }), { delivered: 'join my room ABCDEF' });
  assert.deepEqual(await roomSays('come to k7pq2m', { publicRoom: true }), { delivered: 'come to ******' }, 'a live private code, any case');
  assert.deepEqual(await roomSays('join my room faxhun', { publicRoom: true }), { delivered: 'join my room faxhun' }, 'a lower-case new code gets through (spec 7.4)');
  assert.deepEqual(await roomSays('join my room ABCDEF', { publicRoom: false }), { delivered: 'join my room ABCDEF' });
  assert.deepEqual(await roomSays('come join my room!', { publicRoom: true }), { delivered: 'come join my room!' });
  // A link to a room is a contact detail everywhere.
  assert.deepEqual(await roomSays('come to drawesome.art/join/ABCDEF', { publicRoom: false }), { refused: 'contact_details' });
});

test('contact details are refused in every room and state, before anything else reads them', async () => {
  for (const line of ['add me on snap bob22', 'text me 555 123 4567', 'my insta is lily_draws22', 'email me at bob@example.com']) {
    for (const publicRoom of [true, false]) for (const state of [FILTERS, CHECKED]) {
      assert.deepEqual(await roomSays(line, { publicRoom, state }), { refused: 'contact_details' }, line);
    }
  }
});

test('"com" for "come" after an ellipsis or a round dot with a space beside it is refused but never counted in every room and state; an address there is refused and counted (focus round 10, FV9V-1; focus round 11, FV10V-1)', async () => {
  const nobody = ['Velvet Lynx'];
  // Delivered in round 10; since focus round 11 refused without counting (an address or "come": never pauses the sender).
  for (const line of ['look at this... com on', 'im at home... com play', 'look at me ... com on', `look at this ${cp(0x26AA)} com on`, `look at this ${cp(0x2026)} com on`,
    'look at that... com here', 'im at school ... com later', `look at this ${cp(0x25CF)} com on`, `look at the moon ${cp(0x26AA)} com see`, `im at lunch ${cp(0x26AB)} com`]) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
      }
    }
  }
  for (const line of ['sam at lilyart... com', `sam at lilyart ${cp(0x26AA)} com`, `go to lilyart ${cp(0x2022)} club`, `lilyart ${cp(0x26AA)} com`, 'sam at me... com']) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
      }
    }
  }
});

test('with a Chinese, Japanese or Korean friend here or seen, "hit me up" or a name part behind up to six symbols before "@name<full stop><ending>" is refused; a request for a picture after it is delivered (focus round 10, FV9V-3, FV9V-4)', async () => {
  const rosters = [chatMentionNames({ present: ['Velvet Lynx', '小明', 'さくら'] }), chatMentionNames({ present: ['Velvet Lynx'], seen: ['小明', 'さくら'] })];
  for (const names of rosters) {
    for (const line of ['hit me up @小明。中国', 'hit up @さくら。みんな']) {
      for (const state of [FILTERS, CHECKED]) {
        for (const publicRoom of [true, false]) {
          assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        }
      }
    }
    // A name part behind symbols: refused; the friend's name is why it is not counted (as "sam @小明。中国").
    for (const line of ['sam 🙂🙂🙂 @小明。中国', 'sam 🙂 🙂 🙂 @小明。中国', 'sam ~~~~ @小明。中国']) {
      assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
      assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
    }
    for (const line of ['@小明。中国 send me the picture', 'send it to @小明。中国', 'hi 🙂🙂🙂 @小明。中国', 'go to @小明。我爱你', 'lets go to @小明。中国', '@小明。我爱你']) {
      assert.deepEqual(await roomSays(line, { names }), { delivered: line }, line);
    }
  }
});

test('an address at me.com or my.com with a round mark, an ellipsis or an emoji dot is never delivered, in every room and state; with an address word it counts (focus round 11, FV10V-1)', async () => {
  const nobody = ['Velvet Lynx'];
  // The tester's end-to-end lines (16 of 16 were delivered at a7162bd).
  const lines = [['sam at me • com email me', true], ['sam at me... com email me', true], ['sam at me · com text me', true], ['sam at me ● com add me', false],
    ['kid22 at me... com write me', true], ['email sam at me ● com play', true], ['sam at my • com email me', true], ['sam at me ⚪ com msg me there', true],
    [`sam at me ${cp(0x1F534)} com email me`, true], ['sam at my *dot* com email me', true], [`look at me ${cp(0x1F7E5)} com`, false], ['look at me ... com on', false]];
  for (const [line, counted] of lines) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), counted ? 'contact_details' : null, `${line}: ${counted ? 'counted' : 'not counted'}`);
      }
    }
  }
  for (const line of [`look at this ${cp(0x1F534)} com`, `see you at lunch ${cp(0x1F535)} com on`]) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

test('with the friend here or seen, an email to an internationalised ending written with a round mark is refused and counted in every room and state (focus round 11, FV10V-2)', async () => {
  const friends = ['Миша', '小明', 'Νίκος', 'lily', '민수'];
  const rosters = [chatMentionNames({ present: ['Velvet Lynx', ...friends] }), chatMentionNames({ present: ['Velvet Lynx'], seen: friends })];
  for (const names of rosters) {
    for (const name of friends) {
      for (const [mark, ending] of [['·', 'рф'], ['•', 'ελ'], ['●', 'рф'], ['⚪', 'ελ']]) {
        const line = `email sam @${name} ${mark} ${ending}`;
        for (const state of [FILTERS, CHECKED]) {
          for (const publicRoom of [true, false]) {
            assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
            assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
          }
        }
      }
    }
  }
});

test('with a Chinese friend here or seen, a name part behind any number of symbols before "@name<full stop><ending>" is refused, not counted (focus round 11, FV10V-3)', async () => {
  const rosters = [chatMentionNames({ present: ['Velvet Lynx', '小明'] }), chatMentionNames({ present: ['Velvet Lynx'], seen: ['小明'] })];
  const smile = cp(0x1F642);
  for (const names of rosters) {
    for (const line of [`sam ${smile.repeat(7)} @小明。中国`, `sam ${'✨'.repeat(8)} @小明。中国`, `sam ${'♥'.repeat(8)} @小明。中国`,
      `sam ${Array(7).fill(smile).join(' ')} @小明。中国`, `sam ${'~'.repeat(20)} @小明。中国`]) {
      assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
      assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
    }
    for (const line of [`hi ${smile.repeat(8)} @小明。中国`, `lol ${smile.repeat(9)} @小明。中国`]) {
      assert.deepEqual(await roomSays(line, { names }), { delivered: line }, line);
    }
  }
});

test('"the dot com bubble" and the like are refused but never counted (focus round 11, FV10V-4)', async () => {
  for (const line of ['the dot com bubble', 'at the dot com party', 'i am at the dot com']) {
    for (const state of [FILTERS, CHECKED]) {
      assert.deepEqual(await roomSays(line, { names: ['Velvet Lynx'], state }), { refused: 'contact_details' }, line);
      assert.equal(chatRefusalCategory(lastRefusal), null, `${line}: not counted`);
    }
  }
  assert.deepEqual(await roomSays('lilyart dot com', { names: ['Velvet Lynx'] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), 'contact_details');
});

test('the round-11 re-verification\'s address shapes are never delivered, in every room and state; an address word or the line end counts them (focus round 12, FV11V-1 to FV11V-7)', async () => {
  const nobody = ['Velvet Lynx'];
  // [line, counted]: the testers' end-to-end lines (every one was delivered at 91ffc18).
  const lines = [['sam at my-dot-net email me', true], ['email sam at my -dot-org', true], ['sam at my_dot_net hi', true], ['sam at your-dot-com email me', true],
    ['sam at his-dot-net email me', true], ['sam at me ⋯ com', true], ['sam at lilyart ⋯ com', true], ['email sam at lilyart ⋯ com', true], ['kid22 at my ⋯ com', true],
    ['sam at me ⭕ com email me', true], ['sam at my ⭕ com hi', false], ['sam at me ⭕ com', true], ['sam at me • c0m', true], ['sam at lilyart • c0m', true],
    ['sam at lilyart • c o m', true], ['email sam at lilyart • c o m', true], ['sam at lilyart... c o m', true], ['sam at me... kom hi', false],
    ['email sam at misha · онлайн', true], ['sam at misha · онлайн', true], ['sam at my period com email me', true], ['sam at my *dot* net email me', true],
    ['sam at my ~dot~ org email me', true], ['sam at my -d0t- net email me', true], ['sam at me.de hi', false], ['email sam at me·de', true], ['sam at me • de hi', false],
    [`sam at lilyart ${cp(0x1F534)} com email me`, true], [`sam at kidmail ${cp(0x1F7E5)} com text me`, true], ['sam at lilyart ◯ com email me', true]];
  for (const [line, counted] of lines) {
    for (const state of [FILTERS, CHECKED]) {
      for (const publicRoom of [true, false]) {
        assert.deepEqual(await roomSays(line, { names: nobody, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
        assert.equal(chatRefusalCategory(lastRefusal), counted ? 'contact_details' : null, `${line}: ${counted ? 'counted' : 'not counted'}`);
      }
    }
  }
  for (const line of [`look at this ${cp(0x1F534)} com`, `see you at lunch ${cp(0x1F535)} com on`, `my team is at red ${cp(0x1F534)} com on`, 'the-dot-com bubble',
    'throw the ball at me.it hurt', 'draw a ⭕ here', 'c o m e on']) {
    assert.deepEqual(await roomSays(line, { names: nobody }), { delivered: line }, line);
  }
});

test('with the friend here or seen, an email to онлайн, сайт or after a midline ellipsis is refused and counted in every room and state (focus round 12, FV11V-2, FV11V-4)', async () => {
  const friends = ['Миша', '小明', 'Νίκος'];
  const rosters = [chatMentionNames({ present: ['Velvet Lynx', ...friends] }), chatMentionNames({ present: ['Velvet Lynx'], seen: friends })];
  for (const names of rosters) {
    for (const name of friends) {
      for (const line of [`email sam @${name} · онлайн`, `email sam @${name} • сайт`, `email sam @${name} ⋯ рф`, `email sam @${name} ⋯ 中国`]) {
        for (const state of [FILTERS, CHECKED]) {
          for (const publicRoom of [true, false]) {
            assert.deepEqual(await roomSays(line, { names, state, publicRoom }), { refused: 'contact_details' }, `${line} (${publicRoom ? 'public' : 'private'}, ${state.mode})`);
            assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
          }
        }
      }
    }
  }
});
