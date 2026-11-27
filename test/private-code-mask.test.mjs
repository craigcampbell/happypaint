// The private-room code mask in public chat (server/chatPipeline.js maskPrivateCodes; chat spec 5.9, D9, 10.1).
// Codes of private rooms are masked in any case (rule a); an ALL-CAPS 6- or 8-symbol token from the room-code alphabet
// with at least one digit (2 to 9) is masked as the studio shows codes (rule b, focus round 1: shouted words such as
// PLEASE or HAHAHA are not codes); ordinary words are left alone. The set itself is kept by server.js (getRoom,
// persistRoom, room deletion, a boot scan): test/chat-gate.integration.mjs item 2 covers it end to end.
//   node --test test/private-code-mask.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CHAT_CODE_TOKEN, maskPrivateCodes } from '../server/chatPipeline.js';
import { mustDeliverQuietly } from './fixtures/message-gate-corpus.mjs';

const live = new Set(['K7PQ2M', 'FAXHUNTS', 'ABCDEF']);

test('codes of private rooms are masked in any case', () => {
  assert.equal(maskPrivateCodes('come to k7pq2m', live), 'come to ******');
  assert.equal(maskPrivateCodes('come to K7pQ2m now', live), 'come to ****** now');
  assert.equal(maskPrivateCodes('faxhunts is my room', live), '******** is my room');
  assert.equal(maskPrivateCodes('abcdef!', live), '******!');
});

test('ALL-CAPS code-shaped words with a digit are masked whether or not the room exists', () => {
  assert.equal(maskPrivateCodes('meet me in GUJDJ6', new Set()), 'meet me in ******');
  assert.equal(maskPrivateCodes('meet me in FAXH2N', new Set()), 'meet me in ******');
  assert.equal(maskPrivateCodes('code: ZX7Q2PRT.', new Set()), 'code: ********.');
  assert.equal(maskPrivateCodes('HJKMN3 and QRSTU9', new Set()), '****** and ******');
  // The spec's own example, FOXHUN, has an O, which no studio code has (the alphabet leaves out I, O, 0 and 1), so
  // the pattern the spec gives does not match it: a known limit, recorded in the handoff notes.
  assert.equal(maskPrivateCodes('meet me in FOXHUN', new Set()), 'meet me in FOXHUN');
});

test('shouted words are not codes: letters-only ALL CAPS is masked only when it is a private room code (rule a)', () => {
  const none = new Set();
  for (const line of ['PLEASE help me', 'THANKS everyone', 'HAHAHA so funny', 'YAYYYY i won', 'PURPLE is best', 'GOOD JOB',
    'meet me in FAXHUN', 'HJKMNP and QRSTUV', 'WHEEEEEE', 'BANANAS!']) {
    assert.equal(maskPrivateCodes(line, none), line, line);
  }
  // An existing letters-only private code is still masked, in any case, by rule (a).
  const lettersOnly = new Set(['FAXHUN', 'HJKMNPQR']);
  assert.equal(maskPrivateCodes('meet me in FAXHUN', lettersOnly), 'meet me in ******');
  assert.equal(maskPrivateCodes('meet me in faxhun', lettersOnly), 'meet me in ******');
  assert.equal(maskPrivateCodes('try HJKMNPQR now', lettersOnly), 'try ******** now');
  assert.equal(maskPrivateCodes('PLEASE come to FAXHUN', lettersOnly), 'PLEASE come to ******');
});

test('ordinary words and numbers are left alone', () => {
  const none = new Set();
  for (const line of ['meet me in faxhun', 'that dragon looks great', 'pretty purple flower', 'i got 234567 points',
    'call it SORRY', 'HELLO', 'AMAZING!', 'level 42', 'K7PQ2M1', 'xK7PQ2M', 'a.b.c.d.e.f', 'I0O1I0']) {
    assert.equal(maskPrivateCodes(line, none), line, line);
  }
  // Code-shaped but not live and not in capitals: kept (most lower-case 6-letter words are code-shaped).
  assert.equal(maskPrivateCodes('banana garden purple', live), 'banana garden purple');
});

test('the ordinary chat corpus has no ALL-CAPS code-shaped word (the review measured 0 of 966)', () => {
  const changed = mustDeliverQuietly.filter((line) => maskPrivateCodes(line, new Set()) !== line);
  assert.deepEqual(changed, []);
  assert.ok(mustDeliverQuietly.some((line) => new RegExp(CHAT_CODE_TOKEN.source).test(line)), 'lower-case code-shaped words exist and are kept');
});

test('the mask reads only the in-memory set: the pipeline module never touches a file', () => {
  const source = readFileSync(new URL('../server/chatPipeline.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from ['"](?:node:)?fs(?:\/promises)?['"]/);
  let asked = 0;
  const spy = { has: (code) => { asked += 1; return code === 'K7PQ2M'; } };
  assert.equal(maskPrivateCodes('k7pq2m and banana', spy), '****** and banana');
  assert.equal(asked, 2);
});
