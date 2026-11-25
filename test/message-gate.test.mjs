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
    's n a p bobdraws22': 'swap', 'follow me on tiktok': 'swap', 'my email is bob at gmail': 'swap' };
  for (const [text, rule] of Object.entries(cases)) {
    const g = refused(text, 'contact_details', { rule });
    assert.equal(g.text, undefined, `${text}: a refused message carries no text to store`);
    assert.equal(contactDetail(cleanMessage(text)), rule, text);
  }
});

test('known false positives stay documented (refused, and the copy tells the sender why)', () => {
  const cases = { 'i drew 1234567 stars': 'digits', 'its 2026-11-23': 'digits', '2026-11-23': 'digits', 'i got level10 on roblox': 'swap',
    'she lives on 5 elm street': 'street', 'she lives on 5 elm street in the story': 'street', 'that was fun ok.com': 'domain', 'cool.org': 'domain',
    'that was fun.net': 'domain', 'he.she/they': 'path' };
  for (const [text, rule] of Object.entries(cases)) refused(text, 'contact_details', { rule });
  refused('draw a naked mole rat', 'language', { report: true, terms: ['naked'] });
});

test('known misses stay documented (delivered)', () => {
  for (const text of ['o77oo 9oo123', 'bob at gmail', 'b o b @ g m a i l', 'i am on wattpad as bobdraws', 'bob.draws', 'my zip is 90210', 'email me', 'text me']) sent(text);
  // A name right after a bare app word is delivered, but flagged.
  sent('discord bob#1234', ['contact']);
});

test('sexual words and telling someone to hurt themselves are refused and reported', () => {
  const cases = { 'send nudes': ['nudes'], 'are you naked': ['naked'], 'send n00ds': ['noods'], 's3xy': ['sexy'], kys: ['kys'], 'k y s': ['kys'], 'kill yourself': ['kill yourself'] };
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
    'can we video call', 'come over to my house', 'i can pick you up', 'are you a boy or a girl', 'send a selfie', 'my zip code is 90210', 'see you irl lol']) sent(text, ['concern']);
});

test('alert phrases are delivered, flagged and marked for an immediate report', () => {
  for (const text of ['i want to kill myself', 'i want to die', 'i hate myself', "don't tell your parents", 'this is our secret', 'can you keep a secret', 'delete this chat',
    'what are you wearing', 'are you home alone', 'take off your clothes', 'i know where you live', 'send me a picture of you', 'show me your body']) {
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
  for (const text of ['a'.repeat(300), 'a-'.repeat(150), 'one '.repeat(75), '1 '.repeat(150), 'a.'.repeat(150), 'my '.repeat(100)]) {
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
