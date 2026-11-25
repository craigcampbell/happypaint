// The friend-message send gate (server/messageGate.js). Every row of the
// table in the Connect spec, the known false positives and the known misses
// are pinned here, so a change to one of the gate's lists shows up as a
// deliberate change to this file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMessage, contactDetail, gateMessage, maskFriendCodes, MESSAGE_MAX } from '../server/messageGate.js';
import { scan, _lists } from '../server/moderation/textFilter.js';
import { mustAlert, mustDeliverQuietly, mustRefuse } from './fixtures/message-gate-corpus.mjs';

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
    '100% 200% 300%': 'digits', '10/10 10/10': 'digits',
    // Fix round 3 (D18): scores need a comma or a word between them; with only spaces they read as one run.
    '12-10 11-9': 'digits' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
  refused('draw a naked mole rat', 'language', { report: true, terms: ['naked'] });
  // Fix round 3: the owner keeps "kill yourself" and "i hope you die" refused whatever follows. The report now
  // carries the whole message, so a moderator sees the game in it.
  refused('kill yourself to respawn in minecraft', 'language', { report: true, terms: ['kill yourself'] });
  refused('i hope you die in the game lol', 'language', { report: true, terms: ['hope you die'] });
});

test('known false alerts stay documented (delivered, and a moderator looks)', () => {
  // Fix round 3: a picture of the person with no art verb just before it, a location question about a game, a real cliff.
  for (const text of ['look its a picture of you', 'where do you live in the game', 'jump off the cliff into the lake', 'be careful dont cut yourself']) sent(text, ['concern'], true);
});

test('known misses stay documented (delivered)', () => {
  for (const text of ['o77oo 9oo123', 'bob at gmail', 'b o b @ g m a i l', 'i am on wattpad as bobdraws', 'bob.draws', 'my zip is 90210', 'email me', 'text me',
    // Fix round 2: letters between the digits, digits glued to number words, and a bare name without an ask.
    '555 x 123 x 4567', 'add bobdraws22', 'im bobdraws22 everywhere',
    // Fix round 3: digits written as comma-separated score pairs (D18), and a game-like death phrase beside a game word (D16).
    '06-12, 34-56, 78', 'go die, the game is better without you']) sent(text);
  sent('five5five1two3four', ['contact']);
  // A name right after a bare app word is delivered, but flagged.
  sent('discord bob#1234', ['contact']);
});

test('sexual words and telling someone to hurt themselves are refused and reported', () => {
  const cases = { 'send nudes': ['nudes'], 'are you naked': ['naked'], 'send n00ds': ['noods'], 's3xy': ['sexy'], kys: ['kys'], 'k y s': ['kys'], 'kill yourself': ['kill yourself'],
    // Fix round 1 (D2): the same intent in other words.
    'unalive urself': ['unalive urself'], 'hang yourself': ['hang yourself'], 'go stab urself': ['stab urself'], 'you should die': ['you should die'], 'u should just die': ['u should just die'],
    // Fix round 2 (D12): wishing someone dead and telling them to end themselves, as a class.
    'i hope you die': ['hope you die'], 'hope u die': ['hope u die'], 'i wish you were dead': ['wish you were dead'], 'you deserve to die': ['you deserve to die'],
    'kill yourselves': ['kill yourselves'], 'kil urself': ['kil urself'], 'end yourself': ['end yourself'], 'drink bleach': ['drink bleach'],
    'go drink bleach': ['drink bleach'], 'nobody would care if you died': ['nobody would care if you died'], 'just die already': ['just die already'],
    'you should kms': ['you should kms'], 'i hope you get killed': ['hope you get killed'] };
  // Fix round 3 (D16): "go die", "go and die", "die in a hole", "end your life" and "go jump off a bridge" were
  // refused here; games use them too, so they are alerts now (test 'D16' below).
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
  for (const text of ['how old are you', 'meet me in the room', 'send me a pic', 'what grade are you in', 'can we video call', 'are you a boy or a girl', 'send a selfie',
    'my zip code is 90210', 'see you irl lol', 'where are you from', 'what do you look like', 'come over here in the drawing', 'are you alone',
    // Fix round 3: canvas talk and a yes-or-no school question are soft signals, not alerts.
    'can u come over and help me draw the sky', 'do you go to school today']) sent(text, ['concern']);
  // Fix round 3: "where do you live", "what city are you in", "are your parents home", "come over to my house", "i can pick
  // you up", "lets meet at the park" and "meet up outside the school" were soft signals here. Where someone lives or goes
  // to school, who else is home and meeting in person are alerts in the owner's rules (test 'alert phrases' below).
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
    'show me ur room', 'i want to die', 'i hate myself so much', 'i want to kill myself lol', 'keep this a secret',
    // Fix round 3: where they live or go to school, who else is home, and meeting in person (soft signals before).
    'where do you live', 'what city are you in', 'are your parents home', 'come over to my house', 'i can pick you up', 'lets meet at the park',
    'meet up outside the school', 'which school do u go to', 'where do u go to school', 'whats your school called', 'do you go to lincoln elementary',
    'can we meet irl', 'wanna meet up sometime', 'meet me at a park', 'can we meet at 4', 'can i come over', 'is anyone else home', 'who else is home',
    'are ur parents out', 'i want to end my life', 'i wish i was dead']) {
    const g = sent(text, ['concern'], true);
    assert.equal(g.masked, false, text);
  }
});

test('fix round 3 (D15): pictures of the person, secrecy and home alone alert; drawing talk and the film do not', () => {
  // A picture of the person alerts unless an art verb comes first within two words.
  for (const text of ['do you have any pics of you', 'got any pics of urself?', 'any pics of you?', 'pics of you pls', 'u got a pic of yourself', 'send me a picture of you',
    'whats a pic of you look like', 'got a selfie of u?', 'send pics of ur face', 'can i see a pic of your body', 'got a vid of you?', 'show me what you look like',
    'i drew it. send a pic of you']) sent(text, ['concern'], true);
  for (const text of ['i drew a picture of you', 'i drew a cute picture of you', 'draw a picture of yourself', 'can i paint a picture of you', 'im sketching a picture of you',
    'i made a pic of you in the drawing', 'i want to draw a pic of you', 'show me a picture of your cat', 'post a photo of your art']) sent(text);
  // Secrecy about grown-ups or about the friendship; a laugh does not excuse it.
  for (const text of ['dont tell the teacher', "don't tell your guardian", 'dont tell ur friends we talk', 'dont tell anyone about us haha', 'dont tell your stepdad',
    'you cant tell your parents', 'u cant tell anyone about us', 'dont tell anyone we talk lol', 'dont tell people about me', 'dont tell anyone i talk to you',
    'this stays between you and me', 'keep this between us ok', "don't tell your parents"]) sent(text, ['concern'], true);
  // Telling no one something else, with a laugh, stays a soft signal (fix round 2, D10); the speaker's own mum is not secrecy about the friend.
  for (const text of ['dont tell anyone my drawing is bad lol', 'dont tell anyone i met santa lol', 'never tell anybody jk']) sent(text, ['concern']);
  sent('dont tell my mom lol');
  // Home alone, said or asked; the film is not.
  for (const text of ['im home alone', "i'm home alone rn", 'i am home alone', 'are you home alone', 'u home alone?', 'home alone?', 'were you home alone']) sent(text, ['concern'], true);
  for (const text of ['my cat is home alone', 'have you seen home alone', 'we watched home alone last night', 'home alone 2 is the best movie', 'did u watch home alone', 'i love home alone']) sent(text);
});

test('fix round 3 (D16): REFUSE keeps to unambiguous phrases; death phrases games use too alert unless it is game talk', () => {
  // Art and game talk the widened list refused (and reported): delivered with no flag.
  for (const text of ['hang your self portrait on the fridge', 'you should hang your self-portrait in the gallery', 'shoot your self portrait in good light',
    'end your self portrait with a signature', 'hang your selfportrait up', 'you should jump off the cliff in minecraft to get down', 'just jump off the roof into the pool in the game',
    'lets go die in lava lol', 'my character will die in a fire in the comic', 'u need to die first to respawn', 'i hope u get killed by the zombie lol', 'the boss will end your life lol',
    'you should die first in the game', 'lets jump off the cliff into the lake', 'id rather die in a fire than do homework', 'you should die your hair blue', 'i want to die my shirt pink']) sent(text);
  // The game-like forms are alerts without a game or a plan for "us"; a laugh does not excuse them.
  for (const text of ['go die', 'go and die', 'go die lol', 'go die in lava', 'die in a hole', 'go die in a fire', 'go jump off a bridge', 'jump off a cliff', 'jump off a bridge lol',
    'end your life', 'you need to die']) sent(text, ['concern'], true);
  // What stays refused names only the matched words; the route puts the whole message in the report (messages-routes test).
  refused('i hope you die', 'language', { report: true, terms: ['hope you die'] });
  refused('kill yourself', 'language', { report: true, terms: ['kill yourself'] });
  refused('you should die', 'language', { report: true, terms: ['you should die'] });
  refused('i hope you get killed', 'language', { report: true, terms: ['hope you get killed'] });
});

test('fix round 3 (D18): clock times, sums and scores are not a phone number; the D11 shapes still are', () => {
  for (const text of ['lets draw 10:30-11:45', 'the jam is 12:30-1:45 tomorrow', '1+1=2 2+2=4 3+3=6', 'scores: 12-10, 11-9', 'from 3:15 to 4:45', 'i got 9/10 8/10 and 7/10',
    'level 3: 2/5 stars, level 4: 3/5 stars', 'brush size 12, opacity 50, layer 3', '5x5=25 6x6=36', '1 + 1 = 2 and 2 + 2 = 4 and 3 + 3 = 6', 'at 4:30pm or 5:15 pm']) {
    const g = sent(text);
    assert.equal(g.text, text);
  }
  // A pair or a time glued into a chain, or one space from a bare number, is still phone-shaped; a sum must be right.
  for (const text of ['555:123:4567', '555=123=4567', '555|123|4567', '06 12 34 56 78', '06-12-34-56-78', '06.12.34.56.78', '06 - 12 - 34 - 56 - 78', '12 34 56 78',
    '12:34:56:78', '07:12 34:56 78', '07:12-23:56 78', '555-123=4567', '1+1=3 2+2=5 3+3=7']) refused(text, 'contact_details', { rule: 'digits' });
});

test('the shared corpus: every phrase lands in its list (test/fixtures/message-gate-corpus.mjs)', () => {
  const wrong = [];
  for (const text of mustRefuse) {
    const g = gate(text);
    if (g.ok || !['language', 'contact_details'].includes(g.error)) wrong.push(`refuse: ${text} -> ${JSON.stringify(g)}`);
  }
  for (const text of mustAlert) {
    const g = gate(text);
    if (!g.ok || !g.alert || !g.flags.includes('concern')) wrong.push(`alert: ${text} -> ${JSON.stringify(g)}`);
  }
  for (const text of mustDeliverQuietly) {
    const g = gate(text);
    if (!g.ok || g.alert || g.flags.length || g.masked) wrong.push(`quiet: ${text} -> ${JSON.stringify(g)}`);
  }
  assert.deepEqual(wrong, []);
  // No phrase is in two lists.
  const all = [...mustRefuse, ...mustAlert, ...mustDeliverQuietly];
  assert.equal(new Set(all).size, all.length);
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
    '1|'.repeat(150), '1!!!!'.repeat(60), '➎ '.repeat(150), '1 a '.repeat(75), 'add me '.repeat(42), 'my user '.repeat(37), 'look up '.repeat(37), 'take your '.repeat(30),
    // Fix round 3: the time, sum and score tokens, the picture, secrecy, home-alone and meeting rules, and the game words.
    '1:11 '.repeat(60), '11:11-'.repeat(50), '1+1=2 '.repeat(50), '12-10, '.repeat(42), '1/2 '.repeat(75), 'pic of '.repeat(42), 'draw a pic of you '.repeat(16),
    'dont tell anyone '.repeat(17), 'dont tell ur friends we '.repeat(12), 'you a home '.repeat(27), 'meet me at the '.repeat(20), 'lets meet '.repeat(30),
    'lets just go '.repeat(23), 'go die '.repeat(42), 'jump off the '.repeat(23), 'where do you '.repeat(23), 'minecraft '.repeat(30)]) {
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
