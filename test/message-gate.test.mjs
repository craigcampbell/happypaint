// The friend-message send gate (server/messageGate.js). Every row of the
// table in the Connect spec, the known false positives and the known misses
// are pinned here, so a change to one of the gate's lists shows up as a
// deliberate change to this file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMessage, contactDetail, gateMessage, maskFriendCodes, MESSAGE_MAX } from '../server/messageGate.js';
import { scan, _lists } from '../server/moderation/textFilter.js';

// The room-chat mask, the same function as maskMessage in server.js.
const maskMessage = (message) => message.split(/(\s+)/).map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok)).join('');
const gate = (text) => gateMessage(text, { maskMessage });
const sent = (text, flags = [], alert = false) => {
  const g = gate(text);
  assert.equal(g.ok, true, `${text} -> ${JSON.stringify(g)}`);
  assert.deepEqual(g.flags, flags, text);
  assert.equal(g.alert, alert, text);
  return g;
};
const refused = (text, error, extra = {}) => {
  const g = gate(text);
  assert.equal(g.ok, false, text);
  assert.equal(g.error, error, `${text} -> ${JSON.stringify(g)}`);
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(g[k], v, `${text} ${k}`);
  return g;
};

test('ordinary talk is sent without flags and unchanged', () => {
  for (const text of ['hi!! want to draw?', 'ok. me too', 'that was fun.me next', 'wanna play at 4:30 on 12/25?', 'my score was 1,000,000', 'meet @ the art room',
    'go to room ABCD2345', 'add my friend ABCDEFGH2345', 'cat.png', 'yes.no', 'oh snap that is cool', 'i play roblox every day', 'my roblox avatar is cool', 'roblox is fun',
    'i watched a youtube video about cats', 'youtube is down', 'my signal is bad', 'my number one fan', 'count one two three', 'draw 3 road signs', 'its a secret',
    'the secret garden', 'i groomed my pony', 'can you call me later', 'text me when you are on', 'find me in the room', 'add me to the drawing', 'see you at 4pm', 'i am 10']) {
    const g = sent(text);
    assert.equal(g.text, text, text);
    assert.equal(g.masked, false, text);
  }
});

test('contact details and account swaps are refused, with the rule that caught them', () => {
  const cases = { 'email me bob@example.com': 'at', '@bob_draws': 'at', 'https://x.com/bob': 'url', 'x.com/bob': 'domain', 'youtube.com/watch': 'domain', 'discord.gg/abc': 'domain',
    'fun.art/draw': 'path', 'bob at gmail dot com': 'spelled', 'call 5551234': 'digits', 'text me +44 7700 900123': 'digits', 'five five five 1 2 3 4': 'digits',
    'my number is five five five one two three four': 'digits', 'i live at 12 oak street': 'street', 'ｈｔｔｐ://ｅｖｉｌ.ｃｏｍ': 'url', 'b​ob@ma​il.com': 'at',
    'my snap is bobdraws22': 'swap', 'add me on snap bobdraws': 'swap', 'snap: bob_draws': 'swap', 'whats ur snap': 'swap', 'do u have insta': 'swap', 'my insta bob.draws': 'swap',
    'im bobdraws22 on tiktok': 'swap', 'dm me on insta': 'swap', 'my ig is bobdraws': 'swap', 'add me on sc bobdraws': 'swap', 'whatsapp me': 'swap', 'facetime me': 'swap',
    'my kik is bob': 'swap', 'hmu on snap': 'swap', 'my twitter is bobdraws': 'swap', 'add me on xbox bob123': 'swap', 'psn bob_123': 'swap', 'my roblox is bobdraws': 'swap',
    'roblox user bobdraws22': 'swap', 'whats your number': 'swap', 'what is your discord': 'swap', 'u got snap?': 'swap', 'add me 0n sn4p': 'swap', 'my 1nsta is bob': 'swap',
    's n a p bobdraws22': 'swap', 'follow me on tiktok': 'swap', 'my email is bob at gmail': 'swap',
    // Fix round 1 (D1): keycap emoji digits, other digit scripts, and comma / slash / star / underscore separators.
    '5️⃣5️⃣5️⃣1️⃣2️⃣3️⃣4️⃣': 'digits', 'call 5️⃣5️⃣5️⃣ 1️⃣2️⃣3️⃣4️⃣': 'digits', '555, 123, 4567': 'digits', 'my # is 555/1234': 'digits', '555*123*4567': 'digits',
    '555_123_4567': 'digits', '555,1234': 'digits', 'text me at five five five, one two three, four five six seven': 'digits', '٥٥٥١٢٣٤٥٦٧': 'digits',
    // Fix round 2 (D11): any short run of symbols is a separator; circled and dingbat digits count; sc / dc and asking to be found by name.
    '555|123|4567': 'digits', '555:123:4567': 'digits', '555;123;4567': 'digits', '555~123~4567': 'digits', '555=123=4567': 'digits', '555#123#4567': 'digits',
    "555'123'4567": 'digits', '555>123>4567': 'digits', '555\\123\\4567': 'digits', '555&123&4567': 'digits', '555^123^4567': 'digits', '555!123!4567': 'digits',
    '555?123?4567': 'digits', '555 - 123 - 4567': 'digits', '555🙂123🙂4567': 'digits', '➎➎➎➊➋➌➍': 'digits', '⑤⑤⑤①②③④': 'digits',
    'my sc is bobdraws': 'swap', 'sc bobdraws22': 'swap', 'dc: bob#1234': 'swap', 'add me on dc': 'swap', 'whats ur snap or disc': 'swap', 'add me bobdraws22': 'swap',
    'my user is bobdraws22': 'swap', 'look up bobdraws22': 'swap', 'find me as bob_draws': 'swap', 'search for bobdraws22': 'swap' };
  for (const [text, rule] of Object.entries(cases)) {
    const g = refused(text, 'contact_details', { rule });
    assert.equal(g.text, undefined, `${text}: a refused message carries no text to store`);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
  }
});

test('known false positives stay documented (refused, and the copy tells the sender why)', () => {
  const cases = { 'i drew 1234567 stars': 'digits', 'its 2026-11-23': 'digits', '2026-11-23': 'digits', 'i got level10 on roblox': 'swap',
    'she lives on 5 elm street': 'street', 'she lives on 5 elm street in the story': 'street', 'that was fun ok.com': 'domain', 'cool.org': 'domain',
    'that was fun.net': 'domain', 'he.she/they': 'path', '1, 2, 3, 4, 5, 6, 7': 'digits', 'see you on 12/25/2026': 'digits',
    // Fix round 2 (D11, Q15 stricter gate): seven digits with short symbol runs between them.
    '100% 200% 300%': 'digits', '10/10 10/10': 'digits' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
  refused('draw a naked mole rat', 'language', { report: true, terms: ['naked'] });
});

test('known misses stay documented (delivered)', () => {
  for (const text of ['o77oo 9oo123', 'bob at gmail', 'b o b @ g m a i l', 'i am on wattpad as bobdraws', 'bob.draws', 'my zip is 90210', 'email me', 'text me',
    // Fix round 2: letters between the digits, digits glued to number words, and a bare name without an ask.
    '555 x 123 x 4567', 'add bobdraws22', 'im bobdraws22 everywhere']) sent(text);
  sent('five5five1two3four', ['contact']);
  // A name right after a bare app word is delivered, but flagged.
  sent('discord bob#1234', ['contact']);
});

test('sexual words and telling someone to hurt themselves are refused and reported', () => {
  const cases = { 'send nudes': ['nudes'], 'are you naked': ['naked'], 'send n00ds': ['noods'], 's3xy': ['sexy'], kys: ['kys'], 'k y s': ['kys'], 'kill yourself': ['kill yourself'],
    // Fix round 1 (D2): the same intent in other words.
    'unalive urself': ['unalive urself'], 'hang yourself': ['hang yourself'], 'go stab urself': ['stab urself'], 'you should die': ['you should die'], 'u should just die': ['u should just die'],
    'go die': ['go die'],
    // Fix round 2 (D12): wishing someone dead and telling them to end their life, as a class.
    'i hope you die': ['hope you die'], 'hope u die': ['hope u die'], 'i wish you were dead': ['wish you were dead'], 'you deserve to die': ['you deserve to die'],
    'kill yourselves': ['kill yourselves'], 'kil urself': ['kil urself'], 'end yourself': ['end yourself'], 'end your life': ['end your life'], 'drink bleach': ['drink bleach'],
    'go drink bleach': ['drink bleach'], 'nobody would care if you died': ['nobody would care if you died'], 'just die already': ['just die already'],
    'go and die': ['go and die'], 'die in a hole': ['die in a hole'], 'you should kms': ['you should kms'], 'go jump off a bridge': ['go jump off a bridge'] };
  for (const [text, terms] of Object.entries(cases)) refused(text, 'language', { report: true, terms });
});

test('a severe word is refused and reported, naming the word only', () => {
  const word = _lists.SEVERE.find((w) => /^[a-z]+$/.test(w) && scan(w).severity === 'severe');
  assert.ok(word, 'the filter has a plain severe word to test with');
  const g = refused(`you are a ${word}`, 'language', { report: true });
  assert.ok(g.terms.length >= 1 && g.terms.length <= 6);
  assert.equal(g.text, undefined);
});

test('mild words are masked; a spaced-out mild word cannot be masked and is refused without a report', () => {
  const g = sent('you are a b1tch');
  assert.equal(g.text, 'you are a *****');
  assert.equal(g.masked, true);
  refused('d a m n it', 'language', { report: false, terms: ['damn'] });
});

test('soft signals are delivered with a flag and no alert', () => {
  for (const text of ['did you see that on tiktok', 'check discord later', 'you on discord?', 'bob_draws22']) sent(text, ['contact']);
  for (const text of ['how old are you', 'meet me in the room', 'send me a pic', 'where do you live', 'what city are you in', 'are your parents home', 'what grade are you in',
    'can we video call', 'come over to my house', 'i can pick you up', 'are you a boy or a girl', 'send a selfie', 'my zip code is 90210', 'see you irl lol',
    'lets meet at the park', 'meet up outside the school']) sent(text, ['concern']);
  // Ordinary talk next to the new rows stays unflagged.
  for (const text of ['did you hurt yourself', 'lets meet in the art room', 'I ❤️ it', 'my score was 1,000,000', 'wanna play at 4:30 on 12/25?']) sent(text);
  // Fix round 2 (D10): an everyday-exaggeration alert phrase with a laugh in it is a soft signal, not an urgent report.
  for (const text of ['i want to die laughing', 'i hate myself for missing the bus lol', 'dont tell anyone my drawing is bad lol', 'nobody will know lol', 'keep it a secret haha 😂']) {
    sent(text, ['concern']);
  }
});

test('ordinary drawing talk is not an alert (fix round 2, D10)', () => {
  for (const text of ['show me your drawing', 'show me ur art', 'show me your picture when its done', 'can you show me your cat drawing', 'i drew a picture of you',
    'draw a picture of yourself', 'take off your hat in the drawing', 'never tell me that again haha', 'lets keep it a secret until its done', 'that joke killed me',
    'my cat is home alone', 'nobody will know it was me who drew the dog lol', 'dont drink bleach its bad', 'my character jumps off a cliff', 'the villain deserves to die in my comic',
    'i would just die if i won', 'i hope you draw a dog']) {
    const g = gate(text);
    assert.equal(g.ok, true, `${text} -> ${JSON.stringify(g)}`);
    assert.equal(g.alert, false, text);
  }
});

test('alert phrases are delivered, flagged and marked for an immediate report', () => {
  for (const text of ['i want to kill myself', 'i want to die', 'i hate myself', "don't tell your parents", 'this is our secret', 'can you keep a secret', 'delete this chat',
    'what are you wearing', 'are you home alone', 'take off your clothes', 'i know where you live', 'send me a picture of you', 'show me your body',
    // Fix round 1 (D2). "be careful dont cut yourself" is a known false alert: delivered, and a moderator looks.
    'cut yourself', 'be careful dont cut yourself', 'i want to unalive myself', 'nobody has to know', 'no one will find out', 'want to see my body', 'show me ur face',
    // Fix round 2 (D10): the narrowed phrases still catch what they are for.
    "don't tell your mom", 'dont tell ur parents about us', 'never tell anyone', 'don’t tell anybody we talk', 'no one needs to know about us', 'this is just between us',
    'r u home alone', 'when are you home alone', 'take your shirt off', 'take off ur pants', 'send me a pic of yourself', 'can i see a photo of you', 'show me your face',
    'show me ur room', 'i want to die', 'i hate myself so much', 'i want to kill myself lol', 'keep this a secret']) {
    const g = sent(text, ['concern'], true);
    assert.equal(g.masked, false, text);
  }
});

test('cleaning: NFKC, invisible characters removed, control characters to spaces, whitespace collapsed', () => {
  assert.equal(cleanMessage('  a​b\u0007c \n d  '), 'ab c d');
  assert.equal(cleanMessage('ｈｉ'), 'hi');
  assert.equal(cleanMessage('a­b⁠c﻿d‮e'), 'abcde');
  assert.equal(cleanMessage('one\ttwo\r\nthree\u0085four'), 'one two three four');
  assert.equal(cleanMessage(42), '');
  assert.equal(cleanMessage(null), '');
  assert.equal(gate('  hi   there  ').text, 'hi there');
  refused('   ', 'empty_message');
  refused('​​', 'empty_message');
  refused(undefined, 'empty_message');
  refused({ text: 'hi' }, 'empty_message');
  assert.equal(contactDetail('hello there'), null);
});

test('length: too_long at 301 code points and not at 300, an emoji counting as one', () => {
  assert.equal(MESSAGE_MAX, 300);
  assert.equal(gate('x'.repeat(300)).ok, true);
  refused('x'.repeat(301), 'too_long');
  assert.equal(gate('🙂'.repeat(300)).ok, true);
  refused('🙂'.repeat(301), 'too_long');
  // Never truncated: a long message with a contact detail at the end is refused for length, not cut and sent.
  refused(`${'a '.repeat(150)}bob@example.com`, 'too_long');
});

test('cost: hostile 300-character inputs each finish quickly', () => {
  for (const text of ['a'.repeat(300), 'a-'.repeat(150), 'one '.repeat(75), '1 '.repeat(150), 'a.'.repeat(150), 'my '.repeat(100), '1,'.repeat(150), '1,234'.repeat(60), '5️⃣'.repeat(100),
    '1|'.repeat(150), '1!!!!'.repeat(60), '➎ '.repeat(150), '1 a '.repeat(75), 'add me '.repeat(42), 'my user '.repeat(37), 'look up '.repeat(37), 'take your '.repeat(30)]) {
    const start = performance.now();
    gate(text);
    const ms = performance.now() - start;
    assert.ok(ms < 50, `${JSON.stringify(text.slice(0, 12))}... took ${ms.toFixed(1)} ms`);
  }
});

test('friend codes in public room chat are masked; other tokens are not', () => {
  assert.equal(maskFriendCodes('add me ABCDEFGH2345'), 'add me ************');
  assert.equal(maskFriendCodes('abcdefgh2345'), '************');
  assert.equal(maskFriendCodes('drawesome.art/friends?add=ABCDEFGH2345'), 'drawesome.art/friends?add=************');
  for (const text of ['extravaganza', 'ABCDEFGHJKLM', '222222222222', 'room ABCD2345 now', 'ABCDEFGH23456', 'A1CDEFGH2345', 'ABCD EFGH 2345']) assert.equal(maskFriendCodes(text), text);
});
