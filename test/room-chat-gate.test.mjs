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
  // "sam @hotmail" ("@Hotmail come look" names an email provider after an @). It counts as the same line counts with
  // nobody of that name here: a bare @word, so not toward the pause. Other names are still mentionable.
  assert.deepEqual(await roomSays('@Hotmail come look', { names: rosters[0] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null, 'counted as with nobody named Hotmail here');
  assert.deepEqual(await roomSays('@Hotmail come look', { names: [] }), { refused: 'contact_details' });
  assert.equal(chatRefusalCategory(lastRefusal), null);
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
  // A dotted name with a real ending is never a mention: the @ makes it an address, refused and counted as with
  // nobody of that name here. An email glued to a known name's @ stays an email.
  for (const [name, line] of [['proton.me', 'kid @proton.me'], ['Lily.Me', '@Lily.Me hi'], ['hotmail.co.uk', 'sam @hotmail.co.uk']]) {
    const names = chatMentionNames({ present: ['Coral Fox', name] });
    assert.deepEqual(await roomSays(line, { names }), { refused: 'contact_details' }, line);
    assert.equal(chatRefusalCategory(lastRefusal), 'contact_details', `${line}: counted`);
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
