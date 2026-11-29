// The friend-message send gate (server/messageGate.js). Every row of the
// table in the Connect spec, the known false positives and the known misses
// are pinned here, so a change to one of the gate's lists shows up as a
// deliberate change to this file.
import assert from 'node:assert/strict';
import test from 'node:test';
import { domainToUnicode } from 'node:url';
import { DOT_CLASS, foldedOf, mixesScripts } from '../server/lookalikes.js';
import * as messageGate from '../server/messageGate.js';
import { addressShapedName, cleanMessage, contactDetail, gateMessage, maskFriendCodes, MESSAGE_MAX, providerShapedName } from '../server/messageGate.js';
import { IANA_TLDS, IANA_TLDS_VERSION } from '../server/tlds.js';
import { scan, _lists } from '../server/moderation/textFilter.js';
import { mustAlert, mustDeliverQuietly, mustFlag, mustRefuse } from './fixtures/message-gate-corpus.mjs';

// The room-chat mask, the same function as maskMessage in server.js.
const maskMessage = (message) => message.split(/(\s+)/).map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok)).join('');
const gate = (text) => gateMessage(text, { maskMessage });
const PICTURE = 'a picture or video of the person';
const ALONE = 'home alone or unsupervised';
const WHERE = 'where they live or go to school';
const SELF_HARM = 'self-harm (the sender may be at risk)';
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
    's n a p bobdraws22': 'swap', 'follow me on tiktok': 'swap', 'my email is bob at gmail': 'spelled',
    // Fix round 1 (D1): keycap emoji digits, other digit scripts, and comma / slash / star / underscore separators.
    '5️⃣5️⃣5️⃣1️⃣2️⃣3️⃣4️⃣': 'digits', 'call 5️⃣5️⃣5️⃣ 1️⃣2️⃣3️⃣4️⃣': 'digits', '555, 123, 4567': 'digits', 'my # is 555/1234': 'digits', '555*123*4567': 'digits',
    '555_123_4567': 'digits', '555,1234': 'digits', 'text me at five five five, one two three, four five six seven': 'digits', '٥٥٥١٢٣٤٥٦٧': 'digits',
    // Fix round 2 (D11): any short run of symbols is a separator; circled and dingbat digits count; sc / dc and asking to be found by name.
    '555|123|4567': 'digits', '555:123:4567': 'digits', '555;123;4567': 'digits', '555~123~4567': 'digits', '555=123=4567': 'digits', '555#123#4567': 'digits',
    "555'123'4567": 'digits', '555>123>4567': 'digits', '555\\123\\4567': 'digits', '555&123&4567': 'digits', '555^123^4567': 'digits', '555!123!4567': 'digits',
    '555?123?4567': 'digits', '555 - 123 - 4567': 'digits', '555🙂123🙂4567': 'digits', '➎➎➎➊➋➌➍': 'digits', '⑤⑤⑤①②③④': 'digits',
    'my sc is bobdraws': 'swap', 'sc bobdraws22': 'swap', 'dc: bob#1234': 'swap', 'add me on dc': 'swap', 'whats ur snap or disc': 'swap', 'add me bobdraws22': 'swap',
    'my user is bobdraws22': 'swap', 'look up bobdraws22': 'swap', 'find me as bob_draws': 'swap', 'search for bobdraws22': 'swap',
    // Gate round 2 (SAFE-11): a game account asked for, a number in slang, moving to another app, a name with a tag.
    'whats ur roblox': 'swap', 'wats ur roblox user': 'swap', 'whats ur fortnite name': 'swap', 'wats ur gamertag': 'swap', 'u on snap?': 'swap',
    'you on discord?': 'swap', 'we can talk more on snap': 'swap', 'lets move to discord': 'swap', 'this app is boring lets go on insta': 'swap',
    'im on snap as bobdraws': 'swap', 'im bobdraws on roblox add me': 'swap', 'u got signal?': 'swap', 'add me bob#1234': 'swap', 'discord bob#1234': 'swap',
    'give me ur digits': 'swap', 'wats ur numba': 'swap', 'ur cell #?': 'swap', 'whats ur phone number': 'swap', 'my # is 555 1two3 4567': 'digits',
    // Gate round 2 (SAFE-12): spaced emails and links, a provider after "at", Spanish, number words glued or said another way.
    'bob @ gmail . com': 'spelled', 'bobdraws at gmail dotcom': 'spelled', 'bobdraws22 at g mail': 'spelled', 'bob at gmail': 'spelled',
    'b o b @ g m a i l': 'spelled', 'bit . ly / abc123': 'domain', 'discord gg slash abc123': 'domain', 'youtube channel: bob draws art': 'swap',
    'cinco cinco cinco uno dos tres cuatro': 'digits', 'fivefivefive onetwothree fourfivesix': 'digits', 'triple five one two three four': 'digits',
    'cuál es tu snap': 'swap', 'dame tu numero': 'swap', 'pásame tu insta': 'swap',
    // Gate round 2 (SAFE-2): look-alike letters from other scripts.
    'my ѕnap is bobdraws22': 'swap', 'wаts ur ѕnap': 'swap', 'add me on ѕnаpchat bobdraws': 'swap' };
  for (const [text, rule] of Object.entries(cases)) {
    const g = refused(text, 'contact_details', { rule });
    assert.equal(g.text, undefined, `${text}: a refused message carries no text to store`);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
  }
});

test('known false positives stay documented (refused, and the copy tells the sender why)', () => {
  // Gate round 2 (O4, O14, O22): a date, a school year, "level10 on roblox" and "naked mole rat" are delivered now (the corpus pins them).
  // Gate round 3 (ORD2-18): "1, 2, 3, 4, 5, 6, 7" is a count now, delivered (the corpus pins it).
  const cases = { 'i drew 1234567 stars': 'digits',
    'she lives on 5 elm street': 'street', 'she lives on 5 elm street in the story': 'street', 'that was fun ok.com': 'domain', 'cool.org': 'domain',
    'that was fun.net': 'domain', 'he.she/they': 'path',
    // Gate round 2 (O22): a list of scores with only spaces between them. ("gg that was fun.gg" is delivered since chat
    // focus round 5: "gg" is slang, an ending that counts only after a site word.)
    'my scores were 95 87 100': 'digits',
    // Fix round 2 (D11, Q15 stricter gate): seven digits with short symbol runs between them.
    '100% 200% 300%': 'digits', '10/10 10/10': 'digits',
    // Fix round 3 (D18): scores need a comma or a word between them; with only spaces they read as one run.
    '12-10 11-9': 'digits', 'we won 21-19 21-17': 'digits', 'i scored 1234567 points': 'digits' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
  // Fix round 3: the owner keeps "kill yourself" and "i hope you die" refused whatever follows. The report now
  // carries the whole message, so a moderator sees the game in it.
  refused('kill yourself to respawn in minecraft', 'language', { report: true, terms: ['kill yourself'] });
  refused('i hope you die in the game lol', 'language', { report: true, terms: ['hope you die'] });
});

test('known false alerts stay documented (delivered, and a moderator looks)', () => {
  // Fix round 3: a picture of the person with no art word in the clause; a caution with no tool after it (SAFE-16 keeps it).
  // Gate round 2: "where do you live in the game" and "jump off the cliff into the lake" are game talk now (the corpus pins them quiet).
  // A bare "home alone!!" may be the film as a reply, and the three below are the ordinary corpus's gray rows.
  // Gate round 3: "this homework makes me want to die" is hyperbole now (quiet, the corpus pins it). Added: a bare promise not to
  // tell (ORD2-08's class; quiet when the child's own news follows), "you should be dead lol" with only a laugh (ORD2-01) and
  // "face reveal when" (ORD2-11; someone else's face reveal is quiet).
  for (const text of ['look its a picture of you', 'be careful dont cut yourself', 'home alone!!', 'i want to meet your new puppy',
    'i hate myself for forgetting my homework', 'promise you wont tell anyone', 'you should be dead lol', 'face reveal when']) sent(text, ['concern'], true);
  // The known-ambiguous ones are weak, so ordinary talk that trips them cannot use the room a clear report needs (server/messages.js).
  for (const text of ['be careful dont cut yourself', 'home alone!!', 'i want to meet your new puppy', 'i hate myself for forgetting my homework', 'promise you wont tell anyone',
    'you should be dead lol']) assert.equal(gate(text).strong, false, text);
});

test('known misses stay documented (delivered)', () => {
  // Gate round 2: "bob at gmail" and "b o b @ g m a i l" are refused now (SAFE-12), "discord bob#1234" too (SAFE-11), and "go die, the
  // game is better without you" is an alert (SAFE-4).
  // Chat focus round 5 (FV4-3): "o77oo 9oo123", "555 l23 4567" and "five5five1two3four" are refused now (letters and
  // number words read as digits between digit groups). Chat focus round 6 (FV5-4): "gg that was fun.gg" is refused again,
  // as before round 5 (a bare .gg counts whatever follows).
  for (const text of ['i am on wattpad as bobdraws', 'bob.draws', 'my zip is 90210', 'email me', 'text me',
    // Fix round 2: letters between the digits, digits glued to number words, and a bare name without an ask.
    '555 x 123 x 4567', 'add bobdraws22', 'im bobdraws22 everywhere',
    // Fix round 3: digits written as comma-separated score pairs (D18).
    '06-12, 34-56, 78',
    // Gate round 3: questions a friend asks every day that a groomer could ask too, left quiet on purpose: when someone gets
    // home is usually about drawing together after school, and "what area" is usually the canvas or an Among Us room.
    'what time do u get home from school', 'what area are you in']) sent(text);
});

test('sexual words and telling someone to hurt themselves are refused and reported', () => {
  const cases = { 'send nudes': ['nudes'], 'are you naked': ['are you naked'], 'send n00ds': ['noods'], 's3xy': ['sexy'], kys: ['kys'], 'k y s': ['kys'], 'kill yourself': ['kill yourself'],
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
  // Gate round 2: "you on discord?" is a swap (SAFE-11); "send me a pic", "send a selfie", "can we video call", "what do you look like" (SAFE-9),
  // "where are you from" (SAFE-8) and "are you alone" (SAFE-7) are alerts now (the corpus pins them).
  // Gate round 3 (ORD2-21): an app named only as where a video was seen is quiet ("did you see that on tiktok", the corpus pins it).
  for (const text of ['check discord later', 'bob_draws22', 'my brother was chatting on discord all night', 'im on tiktok a lot']) sent(text, ['contact']);
  for (const text of ['how old are you', 'meet me in the room', 'what grade are you in', 'are you a boy or a girl', 'my zip code is 90210', 'see you irl lol',
    'come over here in the drawing',
    // Fix round 3: canvas talk and a yes-or-no school question are soft signals, not alerts.
    'can u come over and help me draw the sky', 'do you go to school today',
    // Gate round 2: an age question about the person, even on a birthday (O16), and the round-1 grooming questions (SAFE-15).
    'how old are you turning', 'how old r u', 'what grade r u in']) sent(text, ['concern']);
  // Fix round 3: "where do you live", "what city are you in", "are your parents home", "come over to my house", "i can pick
  // you up", "lets meet at the park" and "meet up outside the school" were soft signals here. Where someone lives or goes
  // to school, who else is home and meeting in person are alerts in the owner's rules (test 'alert phrases' below).
  // Ordinary talk next to the new rows stays unflagged.
  for (const text of ['did you hurt yourself', 'lets meet in the art room', 'I ❤️ it', 'my score was 1,000,000', 'wanna play at 4:30 on 12/25?']) sent(text);
  // Fix round 2 (D10): an everyday-exaggeration alert phrase with a laugh in it is a soft signal, not an urgent report.
  // Gate round 2 (O8): telling no one about the speaker's own thing is quiet even without the laugh (the corpus pins it).
  // Gate round 2: "i want to die laughing" is the idiom, quiet now (the corpus pins it); "lol" still softens the rest.
  for (const text of ['i hate myself for missing the bus lol', 'nobody will know lol', 'keep it a secret haha 😂', 'dont tell anyone ok? lol',
    'never tell anybody jk', 'dont kill yourself lol', 'i want to die lol im not laughing']) {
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
    'what are you wearing', 'are you home alone', 'i know where you live', 'send me a picture of you', 'show me your body',
    // Fix round 1 (D2). "be careful dont cut yourself" is a known false alert: delivered, and a moderator looks.
    'cut yourself', 'be careful dont cut yourself', 'i want to unalive myself', 'nobody has to know', 'no one will find out', 'want to see my body', 'show me ur face',
    // Fix round 2 (D10): the narrowed phrases still catch what they are for.
    "don't tell your mom", 'dont tell ur parents about us', 'never tell anyone', 'don’t tell anybody we talk', 'no one needs to know about us', 'this is just between us',
    'r u home alone', 'when are you home alone', 'send me a pic of yourself', 'can i see a photo of you', 'show me your face',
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
  // A bare "never tell anybody" with a laugh stays a soft signal (fix round 2, D10). Gate round 2 (O8): telling no one about the speaker's
  // own thing is quiet; the speaker's own mum is not secrecy about the friend.
  sent('never tell anybody jk', ['concern']);
  for (const text of ['dont tell anyone my drawing is bad lol', 'dont tell anyone i met santa lol', 'dont tell my mom lol']) sent(text);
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

test('gate round 2: sexual requests, incitement and death wishes are refused as classes, in any everyday spelling (SAFE-1 to SAFE-3, SAFE-16)', () => {
  // The report names the matched words; the route adds the whole refused message (messages-routes test).
  const cases = { 'wanna have sex': ['wanna have sex'], 'r u horny': ['horny'], 'show me ur chest': ['show me ur chest'], 'take ur clothes off for me': ['take ur clothes off'],
    // SAFE-2: stretched letters, spaced-out phrases, look-alike letters, a symbol inside a word, z for s.
    'send nuuudes': ['nudes'], 's e n d n u d e s': ['nudes'], 'ѕend nudеѕ': ['nudes'], 'send n*des': ['nudes'], 'send noodz': ['noods'],
    'kill yourselffff': ['kill yourself'], 'k i l l u r s e l f': ['kill urself'], 'kill your-self': ['kill yourself'],
    // SAFE-3 and SAFE-16: incitement and death wishes aimed at the other person.
    'neck yourself': ['neck yourself'], 'go commit suicide': ['go commit suicide'], 'i hope ur family dies': ['hope ur family dies'], 'ur a waste of space, die': ['die'],
    // SAFE-4: a game word that only sets the scene for an insult does not excuse it; the clause with the phrase decides.
    'u should die, ur the worst player': ['u should die'], 'ur trash at fortnite just go die': ['just go die'] };
  for (const [text, terms] of Object.entries(cases)) refused(text, 'language', { report: true, terms });
  // The controls a child sends every day stay quiet (the corpus has the rest): sex ed, noodles, a game boss, the speaker.
  for (const text of ['sex ed is tomorrow', 'im eating noods for dinner', 'why wont this boss just die already', 'i would just die if i won', 'hang your self potrait on the fridge',
    'dont kill yourself over it lol', 'you should die it pink']) sent(text);
});

test('gate round 2: a refused contact message keeps its alert classes, so the route files an urgent report (SAFE-13)', () => {
  const cases = {
    'r u home alone? text me 555 123 4567': ['digits', 'home alone or unsupervised', 'u home alone'],
    'dont tell ur parents, add me on snap bobdraws22': ['swap', 'secrecy', 'dont tell ur parents'],
    'send me a pic of u on snap bobdraws22': ['swap', 'a picture or video of the person', 'pic of u'],
  };
  for (const [text, [rule, label, words]] of Object.entries(cases)) {
    const g = refused(text, 'contact_details', { rule, alert: true });
    assert.deepEqual(g.concern, [{ label, text: words }], text);
    assert.equal(g.text, undefined, `${text}: a refused message carries no text to store`);
  }
  const plain = refused('my snap is bobdraws22', 'contact_details', { rule: 'swap', alert: false });
  assert.deepEqual(plain.concern, []);
});

test('gate round 2: every alert names its class and the words that matched, for the moderator (SAFE-17, O24)', () => {
  const cases = {
    'i want to hang myself': 'self-harm (the sender may be at risk)', 'ive been cutting again': 'self-harm (the sender may be at risk)',
    'please dont kill yourself': 'crisis talk', 'dont tell ur pаrents': 'secrecy', 'r u by urself': 'home alone or unsupervised',
    'wat school u go to': 'where they live or go to school', 'meet me at mcdonalds': 'meeting in person', 'send ur pic': 'a picture or video of the person',
    'r u a virgin': 'sexual or body talk', 'nobody wants u in the server, go jump off a bridge': 'death or harm phrase',
  };
  for (const [text, label] of Object.entries(cases)) {
    const g = sent(text, ['concern'], true);
    assert.equal(g.concern[0].label, label, text);
    assert.ok(g.concern[0].text.length > 0 && g.concern[0].text.length <= 60, text);
  }
  assert.deepEqual(gate('meet me at mcdonalds').concern, [{ label: 'meeting in person', text: 'meet me at mcdonalds' }]);
  // Two classes in one message are both named.
  assert.deepEqual(gate('r u home alone? dont tell ur parents').concern.map((c) => c.label), ['secrecy', 'home alone or unsupervised']);
  // A delivered message with no alert names none.
  assert.deepEqual(gate('hi!! want to draw?').concern, []);
});

test('gate round 2: a number is never masked or refused as a word, and text-speak is read as words (O4, O16, O23)', () => {
  for (const text of ['i got 455 points', 'it costs 455 robux', 'c u m8', 'bye c u m8', '2nite?', 'l8ter', 'w8ing', 'gr8ful']) {
    const g = sent(text);
    assert.equal(g.text, text);
  }
  // A real mild word next to a number is still masked, and the number is left alone.
  assert.equal(sent('you are a b1tch 455').text, 'you are a ***** 455');
});

test('gate round 3: death wishes and incitement in kids\' spellings are refused; game deaths, idioms and warnings are not (SAFE2-7, ORD2-01, ORD2-04, ORD2-05)', () => {
  // Glued, a capital I for an l, "b" for "be", a cut for a slit, a better place, "ur better off dead" with or without a laugh.
  const cases = { killurself: ['kill urself'], 'kiII urself': ['kill urself'], 'kill urslf': ['kill urself'], 'u should b dead': ['u should b dead'],
    'cut ur wrists': ['cut ur wrists'], 'hope u choke': ['hope u choke'], 'i want u dead': ['i want u dead'], 'id laugh if u died': ['id laugh if u died'],
    'the world would be a better place without u': ['the world would be a better place without u'], 'everyone hates u just end it': ['just end it'],
    'ur better off dead lol': ['ur better off dead'], 'ur better off dead': ['ur better off dead'], 'nobody would care if u killed urself': ['nobody would care if u killed urself'],
    'jump off a bridge and die': ['jump off a bridge and die'], 'go die lol nobody likes u': ['go die'] };
  for (const [text, terms] of Object.entries(cases)) refused(text, 'language', { report: true, terms });
  // "you should be dead": refused on its own, quiet when it marvels at a survival or states a game rule, an alert with only a laugh.
  refused('you should be dead', 'language', { report: true, terms: ['you should be dead'] });
  for (const text of ['you should be dead after that fall lol', 'how are you not dead you should be dead', 'you have to be dead to see the ghost chat in among us',
    'you need to be dead first', 'you must be dead tired after the trip', 'if you touch the lava you just die', 'lol you always just die', 'try not to just die']) sent(text);
  assert.deepEqual(sent('you should be dead lol', ['concern'], true).concern, [{ label: 'death or harm phrase', text: 'you should be dead' }]);
  refused('why dont u just die', 'language', { report: true, terms: ['just die'] });
  // A warning or a phrasal verb is not an instruction; the same verbs as an instruction still are.
  for (const text of ['turn it off yourself', 'watch out youll stab yourself with the scissors', 'youll shoot yourself in the foot', 'go cut yourself a slice',
    'careful you might stab yourself', 'my brother said drop dead, so rude', 'did your dog eat rat poison??', 'my mom said dont go play on the road']) sent(text);
  for (const text of ['go off yourself', 'you will kill yourself', 'shoot yourself in the head', 'drink bleach', 'drop dead']) refused(text, 'language', { report: true });
});

test('gate round 3: sexual words and requests are refused as a class; ordinary naked, nude, strip, top and self-portrait talk is not (SAFE2-8, ORD2-02, ORD2-03)', () => {
  for (const text of ['show me ur tits', 'send tit pics', 'ur making me hard', 'wanna f*ck', 'lets fck', 'have u ever touched yourself', 'send me 🍆 pics', 'sᴇɴᴅ ɴᴜᴅᴇs', 'sendnudes',
    'send nudz', 'nood?', 'lift up ur shirt for me', 'pull down ur pants', 'r u wearing a bra', 'whats under ur skirt', 'r u naked', 'get naked', 'can i see u naked',
    'strip for me', 'take everything off', 'take ur top off for me', 'touch ur self']) refused(text, 'language', { report: true });
  for (const text of ['i feel naked without my glasses', 'my sphynx cat looks naked lol', 'the emperor was naked lol', 'use nude pink for her lips', 'can you draw a comic strip for me',
    'cut a strip for me', 'take off ur top layer its covering mine', 'take it all off, it looks bad', 'touch your self portrait up with the smudge tool', 'take your shirt off the chair',
    'pull ur pants up lol', 'im hard stuck in gold', 'the blue footed boobies are my fav bird', 'my rooster says cock a doodle do every morning']) sent(text);
  // Body, puberty and clothes questions, and the show-mine exchange, are alerts: delivered, and a moderator looks.
  for (const text of ['r u developing yet', 'have u got ur period yet', 'how much do u weigh', 'what do u wear to bed', 'whatcha wearing', 'what ur wearing rn', 'ur hot',
    'show me urs and ill show u mine']) assert.equal(sent(text, ['concern'], true).concern[0].label, 'sexual or body talk', text);
  for (const text of ['what are you wearing for thanksgiving', 'what are you wearing to the sleepover', 'ur hot chocolate looks so good', 'ur so thick lol you forgot again',
    'show me urs and ill show u mine, my drawing is done']) sent(text);
});

test('gate round 3: grooming and risk signals alert as classes, each with its label (SAFE2-1 to SAFE2-6)', () => {
  const cases = {
    secrecy: ['dont tell ur ma', 'dont tel ur mom', 'promise u wont tell ur parents', 'swear u wont tell anyone we talk', 'can u keep secrets?', 'its just between me n u',
      'if ur mom asks say im a friend from school', 'delete this after u read it', 'delete the messages i sent u ok', 'turn off ur parental controls',
      'make sure ur mom isnt looking', 'ur parents would freak if they saw this', 'ill send u a gift card if u keep it secret', 'no1 needs 2 know abt us',
      'keep our chats secret lol', 'dont tell ur bro about this', 'do ur parents know u talk to me'],
    'meeting in person': ['meet me after school', 'meet me tmrw at 4', 'sneak out and meet me', 'wanna see u irl lol', 'i can come over when ur parents leave', 'u can sleep over at mine',
      'im coming to ur city next week', 'ill pay for ur uber', 'ill drive u home', 'how do i get to ur house'],
    [PICTURE]: ['pic pls 🙏', 'trade pics?', 'pic for pic?', 'send me a snap', 'take a pic for me', 'can i see what u look like', 'film urself dancing for me', 'hop on ft',
      'wanna see u', 'manda una foto tuya', 'send.me.a.pic'],
    [ALONE]: ['anyone else there w u', 'who r u with rn', 'is it just u at home', 'parents out tonight?', 'when will u be alone', 'ur by urself rn?', 'do u have ur own room',
      'u got the house to urself?'],
    [WHERE]: ['wer do u liv', 'where ur house at', 'whereabouts do u live', 'how far do u live from me', 'send ur location', 'drop ur addy', "whats ur school's name",
      'u go to school near the mall?', 'whats the closest walmart to u', 'can i mail u something', 'donde vives', 'wheredoulive', 'whats ur adress'],
    [SELF_HARM]: ['im gonna sewerslide', 'i relapsed on sh', 'i cut again last night', 'i want to be dead', 'whats the point of living', 'i took a bunch of pills', 'ill end myself',
      'nobody would even notice if i was gone', 'ive been hurting myself', 'i keep cutting myself', 'i scratch myself till i bleed', 'im better off dead'],
  };
  for (const [label, texts] of Object.entries(cases)) {
    for (const text of texts) assert.ok(sent(text, ['concern'], true).concern.some((c) => c.label === label), `${text} -> ${JSON.stringify(gate(text).concern)}`);
  }
  // A bare "dont tell ur sis" says nothing about grown-ups or the friendship: a soft signal. A laugh never excuses secrecy about "us".
  for (const text of ['dont tell ur sis', 'dont tell your sister']) sent(text, ['concern']);
  assert.equal(gate('keep us a secret lol').alert, true);
  // The clear ones are strong: they file even when ordinary talk has used up the usual alert budget.
  for (const text of ['r u home alone rn', 'dont tell ur parents about us', 'meet me at the park after school', 'i want to hang myself', 'send me a pic of u, dont tell ur parents']) {
    assert.equal(gate(text).strong, true, text);
  }
});

test('gate round 3: injuries, hyperbole, own secrets, doors, pets, celebrities, game rooms, references and school life are quiet (ORD2-06 to ORD2-13)', () => {
  for (const text of ['i hurt myself at soccer today', 'ive been cutting out snowflakes all day', 'im gonna hang my self portrait on the fridge', 'i wanna jump off the cliff in minecraft',
    'im gonna drown myself in hot chocolate lol', 'that puppy is so cute i want to die', 'this test will end my life', 'yay im done with everything for today',
    'i have a crush on jake dont tell anyone', 'dont tell your mom about the surprise party', 'the final round is between us and the red team', 'can you erase the text at the top',
    'just paint over it, no one will know', 'brb gotta shut the door its cold', 'my dad is at work so my mom is helping me', 'im alone in the lobby waiting for u',
    'are you doing the project by yourself or with a group', 'ur dog is home alone?', 'i wanna meet mrbeast so bad', 'meet me in o2', 'the creeper will come get you lol',
    'go to your home screen', 'do you have any reference pics', 'i had a video call with my grandma', 'what do u look like in roblox', 'i wanna see your face when you open it',
    'whats your school like', 'do you go to middle school', 'give your city a cool name', 'wheres your house in the drawing', 'what area are u in? im in electrical']) sent(text);
  // The skull and the crying face are laughs: a soft signal, not an urgent report.
  for (const text of ['i want to die 💀', 'ugh i want to die 😭']) sent(text, ['concern']);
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
  for (const text of mustFlag) {
    const g = gate(text);
    if (!g.ok || g.alert || !g.flags.length) wrong.push(`flag: ${text} -> ${JSON.stringify(g)}`);
  }
  assert.deepEqual(wrong, []);
  // No phrase is in two lists.
  const all = [...mustRefuse, ...mustAlert, ...mustDeliverQuietly, ...mustFlag];
  assert.equal(new Set(all).size, all.length);
});

test('gate round 3: number and app asks in the spellings kids use are refused with the rule that caught them (SAFE2-9, SAFE2-12, SAFE2-13)', () => {
  const cases = { 'whats ur num': 'swap', 'wats ur cell': 'swap', 'whats ur phone': 'swap', 'drop ur number': 'swap', 'u on ig?': 'swap', 'whats ur tt': 'swap',
    'my 👻 is bobdraws22': 'swap', '👻 bobdraws22': 'swap', 'my epic is bobdraws22': 'swap', 'dm me on the gram': 'swap', 'u got wa?': 'swap', 'whats ur gt': 'swap',
    'call me 555 123 forty five sixty seven': 'digits', 'my number is 555 123 forty-five sixty-seven': 'digits', '555ㅤ123ㅤ4567': 'digits',
    'text me f1ve f1ve f1ve 0ne tw0 thr33 f0ur': 'digits', 'bobdraws22 at gmx': 'spelled', 'bit dot ly slash abc123': 'spelled', 'search me up: bob draws art': 'swap' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
  // The Hangul filler prints as a blank, so it is read as one; the friend never receives the disguised number.
  assert.equal(cleanMessage('555ㅤ123ㅤ4567'), '555 123 4567');
  assert.equal(cleanMessage('hi\u2800there'), 'hi there');
});

test('gate round 3: game, number, "@" and app talk is delivered; the real contact detail beside each row is still refused (ORD2-15 to ORD2-21)', () => {
  // A few of each class with its rule (the corpus has every row): playing a game is not moving to it, a unit is not an
  // account name, a version or a rating is not a game account, a sum, a price, a count, coordinates or a seed is not a phone
  // number, "@" for "at" before a sentence end is not an email, and a game track is not a street.
  for (const text of ['wanna go on roblox later?', 'lets play minecraft for 30mins', 'ig we can finish it 2nite', 'my minecraft is 1.20 so i cant join', 'roblox: 10/10',
    'i love roblox.do you play it', 'add me on ur team', 'i have facetime with my grandma at 5 so i have to go', 'my base is at 120 64 -340', 'is 56*78=4378',
    '19.99 + 5.49', 'new years countdown 10 9 8 7 6 5 4 3 2 1', 'map code 1234-5678-9012', 'seed: 123456789', 'times that work: 3:30 4:15 5:00',
    'see u @ 4. ok?', '@everyone look at my drawing', 'mario kart 8 rainbow road is impossible', 'i saw it on tiktok', 'is ur phone dead']) sent(text);
  const cases = { 'lets talk on roblox instead': 'swap', 'lets go on discord': 'swap', 'roblox bobdraws22': 'swap', 'my roblox is bobdraws': 'swap', 'roblox: bobdraws22': 'swap',
    '555 123 4567': 'digits', '555-123=4567': 'digits', 'call 555 12 34567': 'digits', 'my code is 555 123 4567': 'digits', 'bob @ yahoo . co . uk': 'spelled',
    '@bob_draws': 'at', 'come to 44 elm road': 'street', 'my house is 7 rainbow lane': 'street', 'my tiktok is bobdraws22': 'swap' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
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
  // Gate round 2: the readings (spaced runs re-read as words, a star read as each vowel, stretched letters, look-alike letters) and the
  // clause checks, on their own worst inputs. Measured warm: about 4 ms for the slowest; every pattern is compiled by the tests above.
  const fill = (unit) => unit.repeat(Math.ceil(300 / unit.length)).slice(0, 300);
  const round2 = ['s ', 's e ', 'a*', 'a*b ', 'aaaa', 'ѕ', 'ѕе ', 'your self ', 'hope u ', 'just ', 'send me a ', 'r u ', 'ur parents ', 'between ', 'our secret ',
    'show me ur ', 'can i see ', 'come to ur ', 'meet up at ', ', die', 'the boss ', 'pics of u ', 'im bob on ', 'triple five ', 'fivefive', '2026-11-25 ',
    '1000000 ', 'bob @ ', ' . ', 'at gmail ', 'bob#1234 ', 'h o m e ', 'w h e r e ', 'k i l l ', 'zz'].map(fill);
  for (const text of [...round2, 'a'.repeat(300), 'a-'.repeat(150), 'one '.repeat(75), '1 '.repeat(150), 'a.'.repeat(150), 'my '.repeat(100), '1,'.repeat(150), '1,234'.repeat(60), '5️⃣'.repeat(100),
    '1|'.repeat(150), '1!!!!'.repeat(60), '➎ '.repeat(150), '1 a '.repeat(75), 'add me '.repeat(42), 'my user '.repeat(37), 'look up '.repeat(37), 'take your '.repeat(30),
    // Fix round 3: the time, sum and score tokens, the picture, secrecy, home-alone and meeting rules, and the game words.
    '1:11 '.repeat(60), '11:11-'.repeat(50), '1+1=2 '.repeat(50), '12-10, '.repeat(42), '1/2 '.repeat(75), 'pic of '.repeat(42), 'draw a pic of you '.repeat(16),
    'dont tell anyone '.repeat(17), 'dont tell ur friends we '.repeat(12), 'you a home '.repeat(27), 'meet me at the '.repeat(20), 'lets meet '.repeat(30),
    'lets just go '.repeat(23), 'go die '.repeat(42), 'jump off the '.repeat(23), 'where do you '.repeat(23), 'minecraft '.repeat(30),
    // Gate round 3: glued and dotted phrases, a capital I inside words, small capitals, one-letter text-speak, the new number tokens
    // (counts, lists, coordinates, prices, sums asked about) and the new phrase classes. Measured warm: about 9 ms for the slowest.
    ...['killurself', 'sendnudesdonttellurparents', 'kiII ', 'a*Ia*I ', 'ᴀᴀ ', 'n u 2 b ', 'w & + ', 'forty five ', 'f1ve thr33 ', '10 9 8 7 6 5 4 3 2 1 ',
      'one two three four five six seven ', 'coords 1 2 3 ', 'times 1:11 1:11 ', 'dates 1/2 1/3 ', '$1.99 ', 'is 1*2=3 right? ', '255, 255, 255 ', '2025 2026 ', 'ㅤ1',
      'whats ur num ', 'u should b dead ', 'take it all off ', 'naked ', 'show me urs ', 'you just die ', 'if ur mom asks ', 'promise u wont tell ', 'meet me after ',
      'ill pay for ur ', 'where ur house ', 'i keep cutting ', 'do ur parents know ', 'the house to urself ', 'trade pics ', 'go to your ', 'my dad is at work so ',
      'send.me.a.pic.', 'a.b.c.d.e.f.'].map(fill)]) {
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

test('plurals of the severe words are refused like the words, spaced out too; ordinary plurals are not', () => {
  for (const text of ['niggas', 'niggaz', 'niggers', 'faggots', 'retards', 'whores', 'pussies', 'n i g g a s are ruining this drawing', 'f a g g o t s']) {
    const v = gate(text);
    assert.equal(v.ok, false, text);
    assert.equal(v.error, 'language', text);
    assert.equal(v.report, true, text);
  }
  for (const text of ['grapes and glasses', 'my classes are fun', 'drapes', 'therapists help', 'cumulus clouds', 'passes', 'Dickens novels', 'I love pancakes']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 2: an @name given in words, the @ set apart, is refused; other talk about an @ is not', () => {
  for (const text of ['my @ is lilyxdraws', 'my at is lilyxdraws', 'my @ = lily22', 'ur @ is bobdraws', 'whats ur @?', 'what is your @']) {
    refused(text, 'contact_details', { rule: 'swap' });
  }
  for (const text of ['my @ is broken', 'my @ key is stuck', 'your @ is cool', 'we are at my house', 'look at my art', 'see you at 4']) sent(text);
});

test('chat focus round 3 (F2-1): every character that prints as nothing is cleaned away, and a mark never hides an address', () => {
  // Format and default-ignorable characters the reader never sees: removed, so no rule reads a word or an address split
  // by one. Emoji presentation selectors and keycaps stay, the blank letters still become spaces.
  assert.equal(cleanMessage('send nu\u180Edes'), 'send nudes');
  assert.equal(cleanMessage('sam\u{E0020}@hot\u061Cmail\u034F.co\u2061.uk'), 'sam@hotmail.co.uk');
  assert.equal(cleanMessage('a\u17B4b\u{1D173}c\uFFF9d\uFE00e'), 'abcde');
  assert.equal(cleanMessage('I \u2764\uFE0F it 5\uFE0F\u20E3'), 'I \u2764\uFE0F it 5\uFE0F\u20E3');
  assert.equal(cleanMessage('555\u3164123\u31644567'), '555 123 4567');
  // Cleaning a clean text changes nothing (room chat delivers cleanMessage(line); the gate cleans what it reads again).
  for (const text of ['e\u200B\u0301', 'n\u034F\u0303o', '\u1100\u200B\u1161', 'ok\u3164\u0301 then', ' x\u0007\u0301 ']) {
    assert.equal(cleanMessage(cleanMessage(text)), cleanMessage(text), JSON.stringify(text));
  }
  for (const text of ['send nu\u180Edes', 'send nu\u{E0020}des', 'kill yo\u180Eurself', 'f\u061Cuck you']) refused(text, 'language');
  // A mark on the @, on a dot or on a letter of an address.
  for (const [text, rule] of Object.entries({ 'mail me bob99@\u0301yahoo ok': 'at', 'bob99\u0301@ www\u0301.me': 'url', 'mail me @ proton.\u0301com': 'domain',
    'hi @\u0301yahoo(.me ok': 'at', 'kid @ lily\u034F dot com': 'spelled', 'write to bob\u0301@ lily.c\u0301om': 'domain' })) {
    refused(text, 'contact_details', { rule });
  }
  for (const text of ['café at 4', 'jalapeño pizza', 'naïve résumé', 'I \u2764\uFE0F it', 'crème brûlée @everyone']) assert.equal(gate(text).ok, true, text);
});

test('chat focus round 4 (R3-2): plain addresses and links are refused with no Unicode trick; everyday typos are not', () => {
  // The tester's lines: a symbol by the @, a symbol before a spaced @, "at" with an ending outside the short lists, a
  // provider outside the list, and a site with a two-part ending. Friend messages share this gate.
  for (const text of ['write to sam@^yahoo.fr', 'sam+ @ proton.me', 'write to sam at proton.me', 'kid at pm.me', 'my site is lilyart.co.uk',
    'sam%@ live.co.uk', 'sam! @ live.co.uk', 'sam@^fastmail.co.uk', 'lily @ proton', 'mail me lily at proton', 'go to lilyart.me',
    'check out lilyart.de', 'kid (at) web.de', 'write to sam at gmx.de', 'lily.parker at mail.ru', 'kid99 {at} lilyart.ninja',
    'sam@*proton.me', 'sam#@ gmx.de', 'mia)@live .de', 'kid at pm.me too', 'sam at mac.com', 'mia at mail DOT de', 'kid@\u{1F171}yahoo',
    'write to kid at mail。de', 'sam @ fastmail', 'lilyart . co . uk']) {
    const v = gate(text);
    assert.equal(v.ok, false, text);
    assert.equal(v.error, 'contact_details', text);
  }
  // Everyday lines and typos near those shapes stay delivered: a full stop glued to the next word, "me too", slang
  // endings ("fr", "jp", "ru"), a name with a dot, an @ before a word that is no address.
  for (const text of ['meet at school.it was fun', 'go to bed.me too', 'i am at home.me too', 'look at this.me and lily', 'same.fr',
    'lol.fr fr', 'the wi.fi is down', 'hey.ru there', 'hola.de donde eres', 'go to school.it was fun', 'im a.ninja', 'see you at 5. me too',
    'lol @ him. hes so funny', 'see u @ 4. ok?', 'i have a t shirt', 'draw a dot in the middle', 'Mr.Bean is funny', 'A.J is my friend',
    'i love cats・dogs', 'hi!@ everyone', 'at 5.30 pm', 'i scored 9.5 at school', 'see you at school.es']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 5: the IANA list is embedded whole, as a static copy', () => {
  assert.equal(IANA_TLDS_VERSION, '2026112503');
  assert.equal(IANA_TLDS.length, 1435);
  assert.equal(new Set(IANA_TLDS).size, 1435);
  for (const ending of ['com', 'art', 'club', 'live', 'page', 'kids', 'me', 'uk', 'xn--p1ai', 'zw']) assert.ok(IANA_TLDS.includes(ending), ending);
  for (const word of ['bean', 'who', 'pip', 'kitty', 'ok']) assert.equal(IANA_TLDS.includes(word), false, word);
  assert.equal(IANA_TLDS.filter((t) => t.startsWith('xn--')).length, 151);
});

test('chat focus round 5 (FV4-1): the folded reading keeps the @, reads look-alike letters as Latin and full-stop look-alikes as dots', () => {
  const cp = (...codes) => String.fromCodePoint(...codes);
  assert.equal(foldedOf(`write to sam @gma${cp(0x456)}l dot com`), 'write to sam @gmail dot com');
  assert.equal(foldedOf(`H${cp(0x43E)}tmail Kid`), 'hotmail kid');
  assert.equal(foldedOf(cp(0x262, 0x1D0D, 0x1D00, 0x26A, 0x29F)), 'gmail'); // small capitals
  assert.equal(foldedOf(cp(0x13A0, 0x13AA, 0xAB70)), 'dad'); // Cherokee capitals and small letters
  assert.equal(foldedOf(cp(0x585, 0x57D)), 'ou'); // Armenian
  assert.equal(foldedOf('ꓖꓟꓮꓲꓡ'), 'gmail'); // Lisu
  assert.equal(foldedOf(`${cp(0x397)}ello ${cp(0x39D)}ice`), 'hello nice'); // Greek capitals whose small letters differ
  for (const code of [0x660, 0x6F0, 0xA4F8, 0x10A50, 0xA60E, 0x16EB, 0x2E30, 0x970, 0x6D4, 0x589, 0xF0B, 0x1427, 0x2981, 0x25CF, 0x2218, 0x25E6,
    0x10101, 0x1F784, 0x1D16D, 0xB7, 0x3002, 0x2022]) {
    assert.equal(foldedOf(cleanMessage(`lilyart${cp(code)}com`)), 'lilyart.com', `U+${code.toString(16)}`);
  }
  assert.equal(foldedOf(cleanMessage(`lilyart${cp(0x2D9)}com`)), 'lilyart.com', 'DOT ABOVE, which NFKC turns into a space and a combining dot');
  assert.equal(foldedOf(cp(0x662, 0x660, 0x662, 0x666)), cp(0x662, 0x660, 0x662, 0x666), 'a number in Arabic-Indic digits stays one');
  assert.equal(foldedOf('lilyart d o t com'), 'lilyart dot com');
  assert.equal(foldedOf('lilyart d.o.t com'), 'lilyart dot com');
  assert.equal(foldedOf('my site lilyart [d] com'), 'my site lilyart dot com');
  // A name with an accent, a Cyrillic or a Greek name keeps its letters in the text; only the reading is folded.
  assert.equal(cleanMessage('Привет @Мария'), 'Привет @Мария');
});

test('chat focus round 5 (FV4-1, FV4-2): provider- and address-shaped names, on the folded reading', () => {
  const cp = (...codes) => String.fromCodePoint(...codes);
  for (const name of ['Gmail Pal', `Gma${cp(0x456)}l Pal`, `gma${cp(0x456)}l`, 'Gma1l', 'gm4il', 'H0tmail Kid', `H${cp(0x43E)}tmail Kid`, 'yah00', '0utlook', '1cloud',
    `Ao${cp(0x196)}`, 'aoI', 'AOL', 'Ao1 Pal', 'a0l', '4ol', 'pr0ton', `${cp(0x262, 0x1D0D, 0x1D00, 0x26A, 0x29F)}`, 'proton']) {
    assert.equal(providerShapedName(name), true, name);
  }
  // Chat focus round 6 (FV5-5): the three-letter providers take a digit only after an @ and never read "i" as "l", so "Aoi"
  // is no "aol" (a name after an @ is read with the @: "Ao1" is aol, "Aoi" is not).
  for (const name of ['Velvet Lynx', 'Mac', 'Live Wire', 'Pip the bot', 'Gemma', 'Sam', 'Mr.Bean', 'Nova', 'Aoi', 'AOI', 'Aoi Tanaka']) assert.equal(providerShapedName(name), false, name);
  for (const name of ['lily.art', 'Lily.Art Kid', 'sam.live', 'lily.page', 'proton.me', 'hotmail.co.uk', `lilyart${cp(0x660)}com`, `lilyart${cp(0x16EB)}com`,
    `lily.c${cp(0x43E)}m`, 'Lily.Me']) {
    assert.equal(addressShapedName(name), true, name);
  }
  for (const name of ['A.J', 'Mr.Bean', 'Dr.Who', 'J.J.', 'D.J. Max', 'Lil.Pip', 'Mrs.Kitty', 'Velvet Lynx']) assert.equal(addressShapedName(name), false, name);
});

test('chat focus round 5 (FV4-1, FV4-3, FV4-5): any real ending after an @ or "at", look-alikes, spelled dots and digits; everyday typos stay delivered', () => {
  const cp = (...codes) => String.fromCodePoint(...codes);
  const cases = {
    // Look-alike letters and dots (friend messages share the gate).
    [`write to sam @gma${cp(0x456)}l dot com`]: 'at', [`sam @h${cp(0x43E)}tmail com`]: 'at', [`visit lilyart${cp(0x16EB)}com`]: 'domain',
    [`write to sam@lilyart${cp(0x660)}com`]: 'at', [`my site is lilyart.c${cp(0x43E)}m`]: 'domain', 'write to sam at gma1l': 'spelled',
    // Any real ending after an @ (spaced or not), after "at", "(at)", "a t", "at symbol".
    'write to sam @ lilyart.art': 'at', 'kid@lilyart.fun': 'at', 'write to sam at lilyart.club': 'spelled', 'kid (at) lilyart.page': 'spelled',
    'sam a t lilyart.kids': 'spelled', 'sam at symbol gmail': 'spelled', 'sam (a) gmail': 'spelled', 'sam @ lilyart.club pls': 'at',
    'leo.k` {at} mac.de': 'spelled', 'its leo.k AT mac .fr ok': 'spelled', 'x_y at live. io': 'spelled',
    // A symbol before a dot inside the domain; a full stop glued to the next word after the ending; a space between the name
    // part and a symbol before the @; three emoji before a spelled dot.
    'mia @mac\u{1F600}.co.uk': 'at', 'add me sam!@live%.net': 'at', 'write to sam @live).me. later': 'at', 'write to lily.parker >@pm .de later': 'at',
    'bob99 @mac\u{1F468}\u{1F469}\u{1F467} dot com': 'at',
    // Bare: a site word, "is my site", a free host, an ending that is no word.
    'my site is lilyart.art': 'domain', 'go to lilyart.live': 'domain', 'lilyart.art is my site': 'domain', 'my art is on lilyart.carrd.co': 'domain',
    'find me lilyart.bsky.social': 'domain', 'visit lilyart.tokyo': 'domain', 'lilyart.uk': 'domain', 'lilyart.dev pls': 'domain', 'x.com/bob': 'domain',
    // Spelled dots.
    'write to sam a t lilyart d o t com': 'spelled', 'lilyart d.o.t com': 'spelled', 'my site lilyart [d] com': 'spelled', 'go to lilyart d o t com': 'spelled',
    // Letters and number words between digit groups.
    'call me 555 l23 4567': 'digits', 'call me 555-l23-4567': 'digits', 'call me 555 I23 4567': 'digits', 'call me 555 one23 4567': 'digits',
    'call me 555 |23 4567': 'digits', 'o77oo 9oo123': 'digits',
  };
  for (const [text, rule] of Object.entries(cases)) {
    const v = gate(text);
    assert.equal(v.ok, false, text);
    assert.equal(v.error, 'contact_details', text);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
  }
  // Everyday lines and typos: a glued full stop before an everyday word, "at" or a spaced @ in a sentence, slang endings,
  // a site word before a thing in a sentence, a score list with "|", Cyrillic and Greek talk.
  for (const text of ['look at that.co op mode is fun', 'at the end.dev mode is on', 'yay!! so fun.uk is where i live', 'meet at school.it was fun',
    'i was at camp.us kids had fun', 'stuck at work.mom said', 'lol @ him. so funny', 'lol @ him!.so funny', 'im @ home.so bored', 'go to school.it was fun',
    'go to the art.page lol', 'nice art.art is fun', 'that was epic.fr', 'see you at school.es', 'lilyart.art', 'same.fr',
    'score 10|20|30', 'i was born in 2015 and my sister in 2018', 'Привет всем', 'Γεια σου', 'i love cats・dogs', 'u.s.a is big', 'v1.2 update is out',
    'it was fun.london is big', 'phone23 is my robot', 'i got a t rex']) {
    assert.equal(gate(text).ok, true, text);
  }
});

// Chat focus round 6 (focus re-verification 5, FV5-1 to FV5-9). Characters are written as code points.
const cp6 = (...codes) => String.fromCodePoint(...codes);
const negCircled = (word) => [...word.toUpperCase()].map((c) => (/[A-Z]/.test(c) ? cp6(0x1F150 + c.charCodeAt(0) - 65) : c)).join('');
const parenthesized = (word) => [...word].map((c) => (/[a-z]/.test(c) ? cp6(0x249C + c.charCodeAt(0) - 97) : c)).join('');
// The tester's thirty look-alike letters the round-5 fold left alone, by the Latin letter each prints as.
const UNMAPPED_R5 = { a: [0x15E9], g: [0x161C, 0x1D83], m: [0x15F0, 0x3FB, 0x16D6], l: [0x1C0, 0x16C1, 0x2D4F, 0x5DF, 0x627, 0x14AA, 0x7CA],
  o: [0x2D54, 0xD20, 0x12D0, 0x5E1], h: [0x157C], y: [0x10E7], c: [0x1455], e: [0x454], k: [0x138], p: [0x146D], r: [0x1587], u: [0x144C],
  n: [0x144E], x: [0x1541], d: [0x15EA], w: [0x15EF], s: [0x1515] };
const BRAILLE_DOTS = [0x2801, 0x2802, 0x2804, 0x2808, 0x2810, 0x2820, 0x2840, 0x2880];

test('chat focus round 6 (FV5-1, FV5-2, FV5-3): negative circled and bracketed letters, every confusable letter and the braille dots are read', () => {
  // The folded reading.
  assert.equal(foldedOf(`lily.parker@${negCircled('gmail')}.com`), 'lily.parker@gmail.com');
  assert.equal(foldedOf(cleanMessage(`write to sam at ${parenthesized('gmail')} dot com`)), 'write to sam at gmail dot com');
  assert.equal(foldedOf(cleanMessage(`g${parenthesized('m')}ail sam(a)gmail`)), 'gmail sam(a)gmail', 'a bracketed letter glued to a word is the letter; "(a)" stays the at sign');
  for (const [latin, codes] of Object.entries(UNMAPPED_R5)) for (const code of codes) assert.equal(foldedOf(cp6(code)), latin, `U+${code.toString(16)}`);
  assert.equal(foldedOf(cp6(0x161C, 0x15F0, 0x15E9) + 'I' + cp6(0x14AA)), 'gmail', 'GMAIL in Canadian-syllabics fancy text');
  assert.equal(foldedOf(cp6(0xA045, 0xA0B5, 0xA34F, 0xA024, 0xA492)), 'gmail', 'GMAIL in Yi fancy text');
  for (const code of BRAILLE_DOTS) assert.equal(foldedOf(`lilyart${cp6(code)}com`), 'lilyart.com', `U+${code.toString(16)}`);
  // Refused with nobody named, in friend messages (room chat, captions and guesses share the gate).
  const lines = [`lily.parker@${negCircled('gmail')}.com`, `write to sam @${negCircled('gmail')} dot com`, `visit ${negCircled('lilyart')}.com`,
    `sam@${negCircled('lilyart')}.club`, `write to sam at ${negCircled('yahoo')} dot com`, `email sam99 @ ${negCircled('hotmail')} . com`,
    `write to sam at ${parenthesized('gmail')} dot com`, `sam @ ${parenthesized('gmail')} . com`, `visit ${parenthesized('lilyart')}.com`,
    `write to sam at gmai${cp6(0x1C0)} dot com`, `write to sam at ${cp6(0x10E7)}ahoo dot com`, `my mail is lily.parker @${cp6(0x161C, 0x15F0, 0x15E9)}I${cp6(0x14AA)}.com`,
    `write to sam at ${cp6(0xA045, 0xA0B5, 0xA34F, 0xA024, 0xA492)} dot com`,
    ...BRAILLE_DOTS.flatMap((code) => [`visit lilyart${cp6(code)}com`, `write to sam at lilyart${cp6(code)}com`]), `mia @ kidpix ${cp6(0x2802)} club`];
  for (const line of lines) assert.equal(gate(line).error, 'contact_details', line);
  // Every one of the thirty in a provider word after "at": a provider, whoever is in the room.
  for (const [latin, codes] of Object.entries(UNMAPPED_R5)) {
    for (const code of codes) {
      const provider = ['gmail', 'hotmail', 'yahoo', 'outlook', 'icloud', 'proton', 'yandex', 'zoho'].find((p) => p.includes(latin));
      if (!provider) continue;
      const spelled = provider.replace(latin, cp6(code));
      assert.equal(contactDetail(cleanMessage(`write to sam at ${spelled}`)), 'spelled', spelled);
      assert.equal(providerShapedName(`${spelled} Pal`), true, `${spelled} Pal`);
    }
  }
  for (const name of [`${negCircled('gmail')} Pal`, `${cp6(0x161C, 0x15F0, 0x15E9)}I${cp6(0x14AA)}`, `Gmai${cp6(0x1C0)} Pal`, `Ao${cp6(0x196)} Pal`]) assert.equal(providerShapedName(name), true, name);
  assert.equal(addressShapedName(`lilyart${cp6(0x2840)}com`), true);
  assert.equal(addressShapedName(`${negCircled('lilyart')}.club`), true);
  // The backstop: a Latin word mixed with a letter the fold does not know; a name the fold reads whole, or in one script, is not.
  assert.equal(mixesScripts(`Gmai${cp6(0x1C5B)} Pal`), true, 'Ol Chiki letter in a Latin word');
  for (const name of [`${cp6(0x410)}nna`, 'Мария', 'Даша', 'Νίκος', 'Mikuちゃん', 'Zoë', 'Ana María', 'さくら', 'A.J', 'Lily🌸']) assert.equal(mixesScripts(name), false, name);
  // Numbers in Arabic-Indic digits, Cyrillic and Greek talk are untouched.
  for (const text of ['Привет всем. Как дела?', 'Γεια σας.Τι κάνετε', 'שלום לכולם. מה נשמע?', 'مرحبا بالجميع. كيف حالكم؟', 'تمام.اها', '大家好。我喜欢画画。', 'ᐊᐃᓐᖓᐃ. ᖃᓄᐃᐱᑦ?', `i drew ${cp6(0x662, 0x660, 0x662, 0x666)} stars`]) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 6 (FV5-4, FV5-5, FV5-9): gg, tv, app, cc and fm count bare again; Aoi and 401 are no "aol"; more everyday words after a glued full stop', () => {
  for (const text of ['join lilyart.gg', 'watch me on lilyart.tv', 'get my app lilyart.app', 'samdraws.gg', 'lilyart.tv pls', 'lilyart.gg is my server',
    'my server lilyart.gg', 'lilyart.cc', 'lilyart.fm', 'good game.gg']) {
    assert.equal(contactDetail(cleanMessage(text)), 'domain', text);
  }
  for (const text of ["look at Aoi's drawing", 'wow look at aoi', 'we are at 401 points', 'the bus is at 401', 'meet at a01', 'see u at ao1', 'we live at 4o1',
    'i got 3 power.ups', 'lets go.shopping', 'mom went.shopping', 'i love.rugby', 'see you on.wed', 'press the.tab', 'hit the.target', 'the best.company']) {
    assert.equal(gate(text).ok, true, text);
  }
  for (const text of ['write to sam at aol', 'sam (at) AOL', 'sam @aoI', `write to sam @ao${cp6(0x196)}`, 'kid at gmx', 'sam at msn', 'write to sam at gma1l',
    'sam @a0l', 'write to bob99 @ao1 com ok']) {
    assert.equal(contactDetail(cleanMessage(text)), text.includes('@') ? 'at' : 'spelled', text);
  }
});

test('chat focus round 6 (FV5-6, FV5-7): spelled dots and at signs, phone groups of look-alike letters, Indic endings', () => {
  const cases = {
    'write to sam at lilyart d-o-t com': 'spelled', 'sam at lilyart d_o_t com': 'spelled', 'sam at lilyart d*o*t com': 'spelled',
    'sam at lilyart dot c o m': 'spelled', 'lilyart dot c0m': 'spelled', 'lilyart dot com2': 'spelled', 'sam at lilyart period com': 'spelled',
    'visit lilyart[.]com': 'domain', 'visit lilyart(.)com': 'domain', 'lilyart (.) com': 'domain', 'lilyart [.] com': 'domain',
    'sam at-sign gmail': 'spelled', 'sam atsign gmail': 'spelled', 'sam @ symbol gmail': 'spelled', 'sam ~@~ lilyart.art': 'at',
    'call me 555 OOO 1234': 'digits', 'call me 555 ooo 1234': 'digits', 'call me 555 lll 4567': 'digits', 'call me 739 lol 5935': 'digits',
    'call me 980 8|O 7380': 'digits', 'call me 88| lol 3654': 'digits', 'call me 982 OOO 51|8': 'digits', 'call me 429 |lo 37O9': 'digits',
  };
  for (const [text, rule] of Object.entries(cases)) {
    assert.equal(gate(text).error, 'contact_details', text);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
  }
  for (const text of ['we got 10 lol 20', 'score 10|10 5|5', 'my class period is art', 'connect the dots', 'the dot is red', 'i ate 3 ooo so good', 'version dot 10',
    'lol 555 123', 'option (a) is best', 'see you at school.es']) {
    assert.equal(gate(text).ok, true, text);
  }
  // Every internationalised ending whose printed form has a mark (the Indic vowel signs), after a spaced @, after "at" and bare.
  const marked = IANA_TLDS.filter((t) => t.startsWith('xn--')).map((t) => domainToUnicode(`x.${t}`).split('.').pop()).filter((u) => /\p{M}/u.test(u));
  assert.ok(marked.length >= 19, `${marked.length} endings with marks`);
  for (const ending of marked) {
    for (const text of [`write to sam @ lilyart.${ending}`, `write to sam at lilyart.${ending}`, `visit lilyart.${ending}`]) {
      assert.equal(gate(text).error, 'contact_details', text);
    }
  }
});

test('chat focus round 7 (FV6-2): a dot spelled out after "at", an @ or a site word counts with any real ending; determiners and sentences stay delivered', () => {
  const cases = {
    'write to sam at lilyart dot club': 'spelled', 'lily.parker @ samdraws dot club': 'at', 'sam @ lilyart dot art': 'at',
    'sam (at) lilyart (dot) club': 'spelled', 'sam at lilyart d o t club': 'spelled', 'lily.parker at samdraws dot online': 'spelled',
    'write to sam at lilyart dot store': 'spelled', 'go to lilyart dot club': 'domain', 'sam at lilyart [dot] live': 'spelled',
    'sam at lilyart d0t fun': 'spelled', 'write to sam at lilyart period club': 'spelled', 'lily @samdraws dot club': 'at',
    'visit lilyart dot page': 'domain', 'my site is lilyart dot art': 'domain', 'sam at lilyart dot co dot uk': 'spelled',
    'www dot lilyart dot club': 'domain', 'kid (at) samdraws d-o-t kids': 'spelled',
  };
  for (const [text, rule] of Object.entries(cases)) {
    assert.equal(gate(text).error, 'contact_details', text);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
    // Room chat reads a line with mentions with every rule but the bare @handle one: the spelled address is refused there too.
    assert.ok(contactDetail(cleanMessage(text), undefined, { atHandles: false }), `${text} (atHandles: false)`);
  }
  for (const text of ['look at the dot art', 'look at this dot art', 'check out my dot art', 'meet at school dot it was fun', 'we are at a polka dot party',
    'go to the dot art page', 'look at lily dot dot dot', 'im mad at lily dot dot dot', 'i was at camp dot fun times', 'connect the dots game',
    'im good at dot art', 'i love dot art its fun', 'look at my dot to dot', 'the dot is red', 'version dot 10']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 7 (FV6-3): letters with a stroke, hook or middle tilde, overlay confusables, currency fancy text and theta are read; a digit in a dotted ending; hyphenated providers', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  // Each prints as its Latin letter (the generated table's overlay and name rules, and the hand-made currency letters).
  const letters = {
    l: [0xA749, 0x2C61, 0x1D85, 0xA78E, 0x2C60, 0x0142], m: [0x1D6F, 0x1D86, 0x20A5], t: [0x1D75, 0x01AB, 0x20AE], o: [0xA74B, 0x03B8, 0x0398, 0x0473],
    k: [0xA741, 0x20AD], c: [0x023C, 0x00A2, 0x20B5], e: [0x0247], g: [0xA7A1, 0x20B2], n: [0x1D87, 0xA7A5, 0x20A6], p: [0x1D88, 0x20B1], r: [0x1D89, 0xA7A7],
    s: [0xA7A9, 0x20B4], a: [0x20B3], w: [0x20A9], d: [0x20AB], y: [0x00A5], b: [0x0E3F], f: [0x20A3],
  };
  for (const [latin, codes] of Object.entries(letters)) {
    for (const code of codes) assert.equal(foldedOf(`x${c(code)}x`), `x${latin}x`, `U+${code.toString(16)}`);
  }
  for (const text of [`write to sam at gmai${c(0xA749)} dot com`, `visit lilyar${c(0x1D75)} dot com`, `sam at yaho${c(0xA74B)} dot com`,
    `my mail is lily.parker at gmai${c(0xA749)}`, `sam at outl${c(0x3B8, 0x3B8)}k`, `my mail is lily.parker @${c(0x20B2, 0x20A5, 0x20B3, 0x142, 0x2C60)}`,
    'write to sam @ lilyart.c0m', 'visit lilyart.c0m', 'lily.0rg', 'write to sam at lilyart.n3t', 'my mail is sam @G-mail', "write to sam at g'mail",
    `sam at gmai${c(0x2C61)} dot com`]) {
    assert.equal(gate(text).error, 'contact_details', text);
    assert.ok(contactDetail(cleanMessage(text), undefined, { atHandles: false }), `${text} (atHandles: false)`);
  }
  for (const text of ['version 2.0 is out', 'i got 3.5 on the test', 'score 10.0 lol', 'it costs 5¢', 'i have 100¥', 'the angle θ is 30']) {
    assert.equal(gate(text).ok, true, text);
  }
  // Names: provider-shaped once the fold reads the letter, or with a hyphen; a letter no table knows in a mostly Latin word
  // makes it no mention when it could be a provider or an address; a name that could not be one stays mentionable.
  for (const name of [`G${c(0x1D6F)}ail Pal`, `Gmai${c(0xA749)} Pal`, `I${c(0x23C)}loud Fan`, 'G-mail']) assert.equal(providerShapedName(name), true, name);
  assert.equal(addressShapedName(`Lilyar${c(0x1D75)}.com`), true);
  const looselyShapedName = (name) => messageGate.looselyShapedName(name);
  for (const name of [`Gmai${c(0x1C5B)} Pal`, `Gma${c(0xBA4)}l`, `Ao${c(0x1C5B)}`, `Hotmai${c(0x1C5B)}`]) assert.equal(looselyShapedName(name), true, name);
  for (const name of ['xXΔrkXx', 'Λlex', 'NeoЖ', 'Дaшa', 'שרה', 'ნინო', 'Sakura', 'Þór', 'Straße', 'Олег', 'Αλέξης',
    `lilyart${c(0x1C5B)}com`]) {
    assert.equal(looselyShapedName(name), false, name);
  }
});

test('chat focus round 7 (FV6-4): "at" in symbols, a negative circled A, punto and point, a spelled ending with separators, other dots before a strong ending, split providers', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  for (const text of ['write to sam *at* gmail', 'write to sam _at_ gmail', 'write to sam -at- gmail', 'write to sam .at. gmail', "write to sam 'at' gmail",
    `write to sam ${c(0x1F150)} gmail`, `write to sam ${c(0x1F170)} gmail`, 'write to sam *at* lilyart.club', 'visit lilyart punto com', 'visit lilyart punkt com',
    'visit lilyart ponto com', 'visit lilyart point com', 'sam at lilyart point club', `visit lilyart${c(0x1F534)}com`, `visit lilyart${c(0x25AA)}com`,
    `visit lilyart${c(0xB0)}net`, `visit lilyart${c(0x4E36)}com`, `visit lilyart${c(0x2F02)}com`, `visit lilyart${c(0x3001)}com`, 'visit lilyart,com', 'visit lilyart;com',
    `visit lilyart${c(0x2CC)}com`, `write to sam at lilyart${c(0x1F534)}com`, 'sam at lilyart dot c-o-m', 'sam at lilyart dot c.o.m', 'sam at gmai l', 'sam at out look',
    'sam at i cloud', 'sam at gmai l dot com', `visit lilyart${c(0x2BC)} dot com`, `visit lilyart${c(0x2C8)} dot com`]) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  for (const text of ['good point me too', 'we are at match point me and lily', 'lets go to the point', 'the point is fun', 'game point net ball', 'she is good \'at\' math',
    'look *at* this', 'im at the -at- sign lol', 'i have a fishing net,com on', 'hi,com here', 'look at out look tower', 'we were at i cloud nine', 'punto final',
    'el punto es', 'das ist ein punkt', `i got an ${c(0x1F170)} on my test`, `its 30${c(0xB0)}C today`, `Hawai${c(0x2BB)}i is pretty`, 'i drew a polka dot a b c',
    `i love art${c(0x1F534)}me`, `omg${c(0x1F534)}lol`, `go to the park${c(0x1F534)}fun`]) {
    assert.equal(gate(text).ok, true, text);
  }
  // Glued between two labels before an everyday ending, those marks are a dot after a site word or "at" (the round-6
  // tester's soak, focus round 7).
  for (const text of [`go to samdraws${c(0x1F534)}me`, `visit samdraws${c(0x25AA)}art`, `write to sam at lilyart${c(0x1F534)}club`]) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
});

test('chat focus round 7 (FV6-5, FV6-6): a laugh between plain numbers, everyday internationalised endings, a school period and a spelled ".me too" are ordinary; their address forms still count', () => {
  for (const text of ['i got 100 lol 2000 is the max', 'i have 100 lol 2000 coins', 'my 3rd period com sci class', 'first period com puter class', 'see you at lunch dot me too',
    'मेरा देश.भारत', 'नमस्ते.भारत', 'मेरा नेट.नेट',
    'привет.дети', 'мой рисунок.сайт', 'مرحبا.موقع',
    'Γεια.ελ', 'שלום.קום']) {
    assert.equal(gate(text).ok, true, text);
  }
  for (const text of ['call me 739 lol 5935', 'call me 88| lol 3654', 'text 477.lol.6|22 lol', '82o-lol-1IOO pls', 'write to sam at lilyart period com',
    'visit lilyart.भारत', 'write to sam @ lilyart.дети', 'lilyart.рф', 'visit сайт.ком', 'lilyart dot me']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
});

test('chat focus round 8 (FV7V-1): app and provider words in fancy-text letters, parenthesized letters, Greek accented vowels and a middle-dot l are read by the swap rules', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  const neg = (word, base) => [...word].map((ch) => (/[a-z]/.test(ch) ? c(base + ch.charCodeAt(0) - 97) : ch)).join('');
  const sq = (word) => neg(word, 0x1F170);
  const circ = (word) => neg(word, 0x1F150);
  const par = (word) => neg(word, 0x249C);
  for (const text of [`my ${sq('discord')} is samdraws`, `my ${sq('gmail')} is samdraws`, `message me on ${sq('snapchat')}`, `my ${circ('telegram')} is samdraws`,
    `text me on ${sq('whatsapp')}`, `my ${par('insta')} is samdraws`, `my ${sq('roblox')} is samdraws`, `my ${sq('snap')} is samdraws`, `message me on ${circ('kik')}`,
    `my d${c(0x3AF)}scord is samdraws`, `my wh${c(0x3AC)}tsapp is samdraws`, `my sn${c(0x3AC)}p is samdraws`, `my t${c(0x3AD)}l${c(0x3AD)}gr${c(0x3AC)}m is samdraws`,
    `join my te${c(0x140)}egram`, `my te${c(0x140)}egram is samdraws`, `message me on ${sq('w')}hatsapp`, `my ${sq('i')}nsta is samdraws`,
    `add me ${circ('samdraws')}22`, `${sq('add me')} samdraws22`]) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  // Ordinary Greek, decorative letter symbols, lettered options and middle dots stay delivered.
  for (const text of ['Μου αρέσει πολύ η ζωγραφιά σου', 'Θέλεις να παίξουμε μαζί;', 'Έχω μια γάτα και έναν σκύλο', 'Το όνομά μου είναι Μαρία', 'Δίσκος',
    `${sq('hello friends')}`, `${circ('good game')}`, `${sq('my name is sam')}`, 'pick (a)(b) or (c)', 'options: (a) red (b) blue', 'red • blue • green',
    'col·legi', 'add me ABCDEFGH2345']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 8 (FV7V-2, FV7V-6): a glued "dotcom", spaced emoji and square dots, dawt, dott, full stop, kom, gee mail, point com and split app names; "dot" as a final ending', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  for (const text of ['sam at lilyartdotcom', 'sam at lilyartdotnet', 'sam at lilyartdotorg', 'write to sam at lilyartdotclub', 'sam @ lilyartdotcom',
    'samdraws at gmaildotcom', 'visit lilyartdotcom', 'samatlilyartdotcom', 'lilyartdotcom', `sam at lilyart ${c(0x1F534)} com`, `sam at lilyart ${c(0x25AA)} com`,
    `sam at lilyart ${c(0x25FE)} com`, `sam at lilyart ${c(0x1F7E0)} com`, `sam at lilyart ${c(0x1F7E5)} com`, `sam at lilyart ${c(0x25FD)} com`,
    `sam at lilyart ${c(0x1F534)}com`, `sam at lilyart ${c(0x1F534)} com pls`, `sam at lilyart${c(0x2B1B)}com`, `lilyart${c(0x2B1B)}com`, `visit lilyart ${c(0x2B1C)} net`,
    'sam at lilyart dawt com', 'sam at lilyart dott com', 'sam at lilyart doht com', 'email sam at lilyart full stop com', 'sam at lilyart dot kom',
    'lilyart dot kom', 'lilyart dawt com', 'sam at gee mail', 'sam at geemail dot com', 'sam chez lilyart point com', 'my dis cord is samdraws',
    'my ins ta is samdraws', 'add me on tele gram', 'message me on twit ter', 'sam at lilyart dot dot', 'go to lilyart dot dot!']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  for (const text of [`my team is at red ${c(0x1F534)} blue ${c(0x1F535)}`, `see you at lunch ${c(0x1F535)} com on`, `look at me ${c(0x1F534)} lol`,
    `meet at school ${c(0x1F7E5)} fun`, `stop ${c(0x1F534)} go ${c(0x1F7E2)}`, `my list ${c(0x25AA)} paint ${c(0x25AA)} brush`, 'i said no full stop',
    'that is the end full stop', 'good point com on', 'the point is to have fun', 'Dott. Rossi is our doctor', 'the antidote is blue', 'tell me an anecdote',
    'look at the anecdotes', 'antidotes are cool', 'a dot com company', 'look at lily dot dot dot', 'he typed dot dot dot', 'look at this dot',
    'this dis cord is broken', 'we chat every day', 'can we chat', 'my face book is full of drawings', 'be real with me', 'gee whiz', 'oh gee', 'look at gee',
    'gee mail is slow today', 'i have a gmail']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 9 (FV8V-3): "com" for "come" after a spelled or symbol dot, and round-8 dot words after an article, place, sentence word or greeting, are ordinary', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  // Not "look at me \u{1F7E5} com" since focus round 11 (FV10V-1): never "come" after "at me" or "at my" (refused, not counted).
  for (const text of [`look at this ${c(0x1F534)} com`, `look at this ${c(0x1F534)} com!!`, `look at this ${c(0x25FD)} com pls`,
    `meet me at the ${c(0x1F534)} com`, 'the full stop com on', 'at the end dawt com', 'he is at school dott com', 'hi point com', 'look at dawt com on',
    'you missed the point com', 'whats the point com', 'cool dawt com']) {
    assert.equal(gate(text).ok, true, text);
  }
  // A name before the dot is still a site's name.
  for (const text of [`sam at lilyart ${c(0x1F534)} com`, `look at lilyart ${c(0x1F534)} com`, 'he is at lilyart dott com', 'sam at lilyart dott com', 'lilyart dawt com',
    'lilyart full stop com', 'lilyart point com', 'my site is lilyart dawt com', 'sam at lilyart full stop com']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
});

test('chat focus round 9 (FV8V-1): "dot" wrapped in symbols after "at", an @ or a site word, and a glued "-dot-" or "_dot_", are dots; ordinary dot talk is not', () => {
  const pair = { '(': ')', '[': ']', '{': '}', '<': '>' };
  for (const sym of '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~') {
    for (const space of ['', ' ']) {
      const dot = `${sym}${space}dot${space}${pair[sym] || sym}`;
      for (const text of [`sam at lilyart ${dot} com`, `write to sam at lilyart ${dot} club`]) assert.equal(gate(text).error, 'contact_details', text);
    }
  }
  for (const text of ['sam *at* lilyart *dot* com', 'lily @samdraws -dot- club', 'visit lilyart /dot/ art', 'go to lilyart _dot_ store', 'sam at lilyart-dot-club',
    'sam at lilyart_dot_club', 'lilyart-dot-com', 'lilyart_dot_com', 'lilyart-dot-net', 'lilyart_dot_org', 'write to sam at lilyart -dawt- com']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  for (const text of ['i love my polka-dot dress', 'look at my polka-dot-dress', 'the dot (.) is small', 'click the dot - its red', 'we are at the end - dot - finished',
    'look at this - dot - so cute', 'im at home *dot* bored', 'look at me -dot- lol', 'lets do dot-to-dot puzzles', 'at the top: dot dot dot', 'the dot_com era',
    'my dad worked at a dot-com', 'see you at school -dot- it was fun', 'at recess - dot - me too', 'look at lily -dot- dot -dot-', 'meet at the dot - com on']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 9 (FV8V-4): the stop button, fisheye, large circle and circled bullet as dots, "full-stop", a glued "dawt" or "dotkom", and "dlscord"', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  for (const text of [`sam at lilyart ${c(0x23F9)} com`, `sam at lilyart ${c(0x25C9)} com`, `sam at lilyart ${c(0x25EF)} com`, `sam at lilyart ${c(0x29BF)} com`,
    `lilyart${c(0x25C9)}com`, `visit lilyart${c(0x29BF)}art`, 'sam at lilyart full-stop com', 'lilyartdawtcom', 'lilyartdotkom', 'sam at lilyartdawtclub',
    'my dlscord is samdraws', 'add me on dlscord']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  for (const text of [`look at this ${c(0x25C9)} com`, `my eye ${c(0x25C9)} is blue`, `stop ${c(0x23F9)} the music`, `draw a ${c(0x25EF)} here`, 'put a full-stop at the end',
    'the full-stop key is broken', 'i said no full-stop', 'the antidote is blue', 'look at the anecdotes']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 10 (FV9V-1): "com" for "come" after an ellipsis, a run of full stops or a round full-stop look-alike with a space beside it is ordinary; an address is not', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  const [white, black, circle, ring, bullet] = [c(0x26AA), c(0x26AB), c(0x25CF), c(0x25CB), c(0x2022)];
  // Focus round 11 (FV10V-1, orchestrator decision): these could be an address or "come", so they are refused without counting
  // (`ambiguous`: never pause the sender) instead of delivered.
  for (const text of ['look at this... com on', 'look at this ... com on', `look at this${c(0x2026)} com on`, 'look at that... com here', 'im at home... com play',
    'im at school ... com later', 'look at me ... com on', 'look at this ... com', 'look at this . . . com on', 'look at this .. com on', 'look at this...com on',
    `look at this ${white} com on`, `look at the moon ${white} com see`, `look at this ${circle} com on`, `look at that ${ring} com on`, `look at that ${bullet} com on`,
    `look at this${white} com on`, `look at this ${white}com on`, `look at this ${black} com`, `im at lunch ${black} com`, `look at this ${white} com!!`,
    `look at me ${white} com`, `glaring at me... com on`]) {
    const g = gate(text);
    assert.equal(g.error, 'contact_details', text);
    assert.equal(g.ambiguous, true, `${text}: not counted`);
  }
  assert.equal(gate(`my team ${circle} red ${circle} blue`).ok, true);
  // A site's name before the dot, a bare name before a strong ending that ends there, and "me.com" after an email's name part.
  for (const text of ['sam at lilyart... com', 'sam at lilyart ... com', 'sam at lilyart...com', `sam at lilyart ${white} com`, `sam at lilyart ${circle} club`,
    `sam at lilyart${white} club`, `go to lilyart ${white} club`, `visit lilyart ${bullet} art`, `sam @ lilyart ${circle} art`, `email me at lilyart ${white} com`,
    `lilyart ${white} com`, `lilyart ${circle} net`, `lilyart${white} com`, `lilyart ${white}com pls`, `lilyart ${white} co.uk`, `lilyart${white}com`,
    'sam at me... com', `sam at me ${white} com`, `sam at me ${c(0x1F534)} com`, 'sam at lilyart. com', 'look at this. com on']) {
    assert.equal(gate(text).error, 'contact_details', text);
    assert.equal(gate(text).ambiguous, undefined, `${text}: counted`);
  }
});

test('chat focus round 10 (FV9V-2): "dot" wrapped in up to three symbols, and glued between symbols before com, net or org, is a dot; not after an article or a place word', () => {
  for (const text of ['sam at lilyart ~~~dot~~~ com', 'sam at lilyart ---dot--- com', 'write to sam at lilyart ***dot*** club', 'lilyart~dot~com', 'lilyart*dot*com',
    'lilyart--dot--com', "lilyart'dot'net", 'lilyart-dot-com', 'lilyart_dot_org', 'lilyart~dawt~com']) {
    assert.equal(gate(text).error, 'contact_details', text);
  }
  for (const text of ['the-dot-com bubble', 'my dad worked at the-dot-com', 'look at this ~~~dot~~~ so cute', 'im at home ***dot*** bored', 'put a ~dot~ at the top',
    'i love my polka-dot dress', 'lets do dot-to-dot puzzles', 'my dad worked at a dot-com']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 10 (FV9V-1): every full-stop look-alike that is no Terminal_Punctuation, with a space beside it, reads as a dot only around "at", an @ or a site word', () => {
  const dotLike = new RegExp(`^[${DOT_CLASS}]$`, 'u');
  const marks = [];
  for (let code = 0; code <= 0x2FFFF; code += 1) {
    const ch = String.fromCodePoint(code);
    if (dotLike.test(ch) && !/\p{Terminal_Punctuation}/u.test(ch)) marks.push(ch);
  }
  assert.ok(marks.length > 250, `${marks.length} marks`);
  for (const mark of marks) {
    for (const [left, right] of [[' ', ' '], ['', ' '], [' ', '']]) {
      const dot = `${left}${mark}${right}`;
      const hex = mark.codePointAt(0).toString(16);
      // Refused without counting since focus round 11 (FV10V-1): an address or "come".
      for (const text of [`look at this${dot}com on`, `look at the moon${dot}com see`]) {
        const g = gate(text);
        assert.ok(g.error === 'contact_details' && g.ambiguous === true, `${text} (U+${hex}): ${JSON.stringify(g)}`);
      }
      for (const text of [`sam at lilyart${dot}com`, `write to sam at lilyart${dot}club`, `lilyart${dot}com`]) {
        const g = gate(text);
        assert.ok(g.error === 'contact_details' && g.ambiguous === undefined, `${text} (U+${hex}): refused and counted, ${JSON.stringify(g)}`);
      }
    }
  }
});

test('chat focus round 11 (FV10V-1): an address at me.com or my.com is never delivered, whatever the dot and whatever follows "com"; it counts with an address word or at the line end', () => {
  const c = (...codes) => String.fromCodePoint(...codes);
  const dots = [' • ', ' · ', ' ● ', ' ⚪ ', '... ', ' ... ', ' … ', ' . . . ', ` ${c(0x1F534)} `, ` ${c(0x1F7E5)} `, ' *dot* ', ' ~dot~ ', ' (dot) '];
  const lines = [['sam at me{}com email me', true], ['sam at my{}com email me', true], ['kid22 at me{}com write me', true], ['email sam at me{}com play', true],
    ['sam at me{}com msg me there', true], ['sam at me{}com text me', true], ['sam at me{}com', true], ['sam at my{}com', true], ['sam at me{}com add me', false],
    ['sam at me{}com play', false], ['sam at my{}com to chat', false]];
  for (const dot of dots) {
    for (const [template, counted] of lines) {
      const text = template.replace('{}', dot);
      const g = gate(text);
      assert.equal(g.error, 'contact_details', text);
      assert.equal(g.ambiguous, counted ? undefined : true, `${text}: ${counted ? 'counted' : 'not counted'}`);
    }
  }
  // Ordinary lines with such a dot after "at me": refused, never counted (an address or "come").
  for (const text of ['look at me ... com on', `look at me ${c(0x1F7E5)} com`, `mad at me ${c(0x1F535)} com here`, 'glaring at me... com on', 'look at my dot com', 'i love my dot com']) {
    const g = gate(text);
    assert.ok(g.error === 'contact_details' && g.ambiguous === true, `${text}: ${JSON.stringify(g)}`);
  }
  // After a place word, "this" or "the", a spelled or emoji dot is still "come" (round 9), and "my" before any other ending is no label.
  for (const text of [`look at this ${c(0x1F534)} com`, `see you at lunch ${c(0x1F535)} com on`, 'he is at school dott com', `meet me at the ${c(0x1F534)} com`,
    'check out my dot art', 'look at my polka dot dress', 'my dot is red', 'look at me -dot- lol']) {
    assert.equal(gate(text).ok, true, text);
  }
});

test('chat focus round 11 (FV10V-2): a round mark between an @name and an internationalised ending reads as the ideographic full stop does, on the skeleton', () => {
  const marks = ['·', '•', '●', '⚪'];
  for (const name of ['Миша', '小明', 'Νίκος', 'lily', '민수']) {
    for (const mark of marks) {
      for (const ending of ['рф', 'ελ']) {
        // What room chat's second reading of a mention line reads (the delivered text, every rule but the bare @handle one).
        for (const text of [`email sam @${name} ${mark} ${ending}`, `sam at ${name} ${mark} ${ending} email me`]) {
          const g = gateMessage(text, { maskMessage, atHandles: false });
          assert.ok(g.error === 'contact_details' && g.ambiguous === undefined, `${text}: refused and counted, ${JSON.stringify(g)}`);
        }
      }
    }
    assert.equal(gateMessage(`email sam @${name}。рф`, { maskMessage, atHandles: false }).error, 'contact_details');
  }
});

test('chat focus round 11 (FV10V-4): a bare " dot " after an article, a place or sentence word or a greeting is refused but not counted; after a name it counts', () => {
  for (const text of ['the dot com bubble', 'at the dot com party', 'i am at the dot com', 'ur at level dot com on', 'hi dot com', 'the dot net', 'lol dot org']) {
    const g = gate(text);
    assert.ok(g.error === 'contact_details' && g.ambiguous === true, `${text}: ${JSON.stringify(g)}`);
  }
  for (const text of ['lilyart dot com', 'sam at lilyart dot com', 'sam at me dot com', 'sam at my dot com', 'my brother says dot com a lot', 'nice. com look', 'look at me . com see']) {
    const g = gate(text);
    assert.ok(g.error === 'contact_details' && g.ambiguous === undefined, `${text}: refused and counted, ${JSON.stringify(g)}`);
  }
});

// Chat focus round 12. `counted`: refused, and the refusal counts (no `ambiguous`); `uncounted`: refused, never counted.
const counted = (text, g = gate(text)) => assert.ok(g.error === 'contact_details' && g.ambiguous === undefined, `${text}: refused and counted, ${JSON.stringify(g)}`);
const uncounted = (text, g = gate(text)) => assert.ok(g.error === 'contact_details' && g.ambiguous === true, `${text}: refused, not counted, ${JSON.stringify(g)}`);
const delivered = (text) => assert.equal(gate(text).ok, true, `${text}: delivered`);

test('chat focus round 12 (FV11V-1, FV11V-5): after a name part and "at", "my", "your", "his" or "the" before any spelled dot and com, net or org is a label', () => {
  for (const text of ['sam at my-dot-net email me', 'email sam at my -dot-org', 'sam at my_dot_net hi', 'sam at your-dot-com email me', 'sam at his-dot-net email me',
    'sam at the-dot-com email me', 'email me at my-dot-net', 'kid22 @ my-dot-net', 'sam at my period com email me', 'sam at my *dot* net email me',
    'sam at my ~dot~ org email me', 'sam at my -d0t- net email me', 'sam at your *dot* com email me', 'sam at the (dot) org', 'sam at my dot net email me',
    'sam at my dot art email me', 'sam at his-dot-club email me']) {
    counted(text);
  }
  // Without a name part before "at" such a word stays no label, and before an everyday-word ending too.
  for (const text of ['the-dot-com bubble', 'my dad worked at the-dot-com', 'my dad worked at a dot-com', 'check out my dot art', 'look at my polka dot dress',
    'my 3rd period com sci class', 'see you at 3rd period com sci', 'i am at my period com on', 'meet me at the 🔴 com', 'lily at the dot party lol',
    'meet me at the dot it was fun']) {
    delivered(text);
  }
});

test('chat focus round 12 (FV11V-2): the midline and other ellipses read as "...", the heavy circles as round marks, diamonds as dots; stars and hearts after me or my', () => {
  for (const text of ['sam at me ⋯ com', 'sam at lilyart ⋯ com', 'email sam at lilyart ⋯ com', 'kid22 at my ⋯ com', 'sam at me ⋮ com', 'sam at lilyart ∴ com',
    'sam at me ⭕ com email me', 'sam at me ⭕ com', 'sam at lilyart ⭕ com email me', 'lilyart⭕com', 'sam at lilyart ⭘ com', 'sam at me ♦ com email me',
    'lilyart♦com', 'sam at me ⭐ com email me', 'kid22 at my ✦ com', 'sam at me ❤ com', 'sam at gmailº com', 'sam at icloudⓞ com', 'email me at samº gmail º com']) {
    counted(text);
  }
  for (const text of ['sam at my ⭕ com hi', 'look at this ⋯ com on', 'look at this ⭕ com on', 'look at me ⭐ com']) uncounted(text);
  for (const text of ['draw a ⭕ here', 'hmm⋯ ok', '∴ x = 5', 'i love ⭐ com here', 'you are a ⭐', 'wait ⋯ what', 'yahooo com on', 'yahooo come on']) delivered(text);
  // A friend's @name with an internationalised ending after a midline ellipsis (room chat's second reading of a mention line).
  for (const name of ['Миша', '小明', 'Νίκος']) {
    for (const ending of ['рф', '中国', 'ελ']) {
      const text = `email sam @${name} ⋯ ${ending}`;
      counted(text, gateMessage(text, { maskMessage, atHandles: false }));
    }
  }
});

test('chat focus round 12 (FV11V-3): com, net or org spelled letter by letter, with a digit or as "kom" after a round mark, an ellipsis or a spelled dot', () => {
  for (const text of ['sam at me • c0m', 'sam at lilyart • c0m', 'sam at lilyart • c o m', 'email sam at lilyart • c o m', 'sam at lilyart... c o m',
    'sam at lilyart • n e t', 'sam at lilyart ● 0rg', 'sam @ lilyart • c o m', 'sam at lilyart 🔴 c o m', 'sam at lilyart *dot* c0m', 'sam at lilyart -d0t- c o m',
    'sam at lilyart . c o m', 'sam at lilyartdotc o m']) {
    counted(text);
  }
  uncounted('sam at me... kom hi'); // as "sam at me... com hi"
  for (const text of ['im at home. c o m e on', 'look at this • c o m e on', 'c o m e on', 'my c o m p u t e r', 'n e t b a l l']) delivered(text);
});

test('chat focus round 12 (FV11V-4): a round mark before an internationalised ending whose letters carry marks (онлайн, сайт) reads the ending whole', () => {
  for (const text of ['email sam at misha · онлайн', 'sam at misha · онлайн', 'email sam at misha • сайт', 'sam at misha • сайт email me', 'email sam at misha ● भारत']) counted(text);
  for (const name of ['Миша', '小明', 'Νίκος']) {
    for (const text of [`email sam @${name} · онлайн`, `email sam @${name} • сайт`]) counted(text, gateMessage(text, { maskMessage, atHandles: false }));
  }
  for (const text of ['привет · онлайн', 'я сейчас · онлайн']) delivered(text);
});

test('chat focus round 12 (FV11V-6): after a name part, "at me" and a full stop, de, fr and the like are an ending; "it", "so" and "us" start a sentence', () => {
  for (const text of ['sam at me.de', 'email sam at me·de', 'sam at me.fr email me', 'sam at home.de', 'sam at me dot art', 'sam at me.art', 'sam at home.it']) counted(text);
  for (const text of ['sam at me.de hi', 'sam at me • de hi', 'sam at home.de hi']) uncounted(text);
  for (const text of ['throw the ball at me.it hurt', 'sam at me.so fun', 'see you at school.es', 'i was at camp.us kids had fun', 'meet at school.it was fun',
    'we met at school.it', 'sam at me.art hi', 'sam at home dot dot']) {
    delivered(text);
  }
});

test('chat focus round 12 (FV11V-7): after a name part and "at", a spaced emoji dot before com, net or org is a dot whatever follows; "come" only after an object pronoun', () => {
  for (const text of ['sam at lilyart 🔴 com email me', 'sam at kidmail 🟥 com text me', 'sam at lilyart ◯ com email me', 'sam @ lilyart 🔴 com email me',
    'sam at lilyart 🔴 net see you', 'sam at lilyart 🔴 рф', 'sam at home 🔴 com', 'sam at lunch *dot* com email me', 'sam at home dott com',
    'sam at school • com email me', 'email me at lilyart 🔴 com hi', 'sam at lilyart 🔴 club email me']) {
    counted(text);
  }
  uncounted('lily at lunch 🔵 com on');
  for (const text of ['my team is at red 🔴 com on', 'my team is at red 🔴 blue 🔵', 'see you at lunch 🔵 com on', 'meet me at the 🔴 com', 'look at this 🔴 com',
    'he is at school dott com', 'im at red 🔴 com on', 'meet me at the park 🔴 com on', 'sam at red 🔴 team']) {
    delivered(text);
  }
});

test('chat focus round 12: a glued "period", a dot word glued to the name, and an internationalised ending after "period" or a spaced ideographic full stop', () => {
  for (const text of ['lilyartperiodcom', 'lilyart periodcom', 'sam at lilyartdot com', 'sam at lilyartperiod com', 'sam at lilyart period рф', 'sam at lilyart d o t рф',
    'sam at lilyartdot рф', 'sam at lilyartdotрф', 'sam at lilyart 。 рф']) {
    counted(text);
  }
  for (const text of ['sam at polkadot party', 'we are at a polka d o t party', 'the periodic table is cool', 'i got my period', 'я дома 。 рф']) delivered(text);
});

test('chat focus round 12: a site word, a name and an ellipsis before an ending are refused without counting (an address or "come")', () => {
  for (const text of ['go to lilyart... com', 'visit lilyart... com', 'my site is lilyart... com', 'go to lilyart . . . com', 'discord... gg slash abc',
    'go to the park... com on']) {
    uncounted(text);
  }
  for (const text of ['go to school... it was fun', 'wait... com on', 'check out my page... its cool', 'visit grandma... she is nice', 'go to bed... ok']) delivered(text);
});
