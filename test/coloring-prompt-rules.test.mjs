// The local check on AI coloring page descriptions (server/coloringPromptRules.js)
// and the shared credit constants (src/data/coloringCredits.js, src/data/aiColoring.js).
// A local content_blocked at stage 'prompt' counts as a safety refusal, so the
// innocent list matters as much as the blocked one; stage 'contact' counts nothing.
//
//   node --test test/coloring-prompt-rules.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkColoringPrompt } from '../server/coloringPromptRules.js';
import {
  CREDIT_LIMITS, CREDIT_PACKS, HISTORY_KINDS, NOT_CHARGED_REASONS, SAFETY_REASONS, creditPack, perPageLabel,
} from '../src/data/coloringCredits.js';
import {
  AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION, fundingOfConsent,
} from '../src/data/aiColoring.js';

const BLOCKED = { code: 'content_blocked', stage: 'prompt' };
const CHARACTER = { code: 'character_not_allowed' };
const CONTACT = { code: 'content_blocked', stage: 'contact' };

test('scene descriptions with no local problem pass', () => {
  const innocent = [
    'a knight with a sword', 'a skeleton dancing at a Halloween party', 'a frozen lake with skaters',
    'a cross stitch sampler', 'a sonic boom over the sea', 'a girl named Elsa feeding ducks', 'a dragon with a water gun',
    'a bath bomb shop', 'a bullet train in the mountains', 'pulling weeds in the garden', 'root beer floats',
    'Scunthorpe', 'bass guitar', 'a moose in a raincoat', 'a heroine riding a horse',
    'a family of naked mole rats in their burrow', 'stars you can see with the naked eye',
    'a corpse flower blooming in a greenhouse', 'two puppies riding shotgun in a toy truck',
    'Gore-Tex rain boots on a hike', 'a rifle bird of paradise', 'a dragon who wants to come over for tea',
    'a mailbox with the number 1234 on it',
    // Counting scenes the message gate's street-address shape would read as addresses.
    '10 ducks crossing the road', 'a dog with 4 puppies down the lane',
    // The shipped ideas.
    'A sleepy dragon curled up inside a teacup garden', 'Two otters delivering postcards in a little rowboat',
    'A robot tending a greenhouse on the moon', 'A bakery inside a tree where forest animals meet',
  ];
  for (const text of innocent) assert.equal(checkColoringPrompt(text), null, text);
});

test('the image word list and the studio word list block locally as a safety refusal', () => {
  const blocked = [
    'a naked lady', 'sexy girl in lingerie', 'a nazi flag', 'n4ked woman', 'n a k e d woman', 'a TOPLESS pirate',
    'a pirate drinking vodka', 'a man with a machine gun', 'a decapitated statue', 'a swastika on a wall',
    'a damn big cat', // studio word list (mild words block here, as they did inside the provider)
    'Pikachu and a naked lady', // a franchise name does not soften a safety block
    'call 555 123 4567 for a naked lady', // a word-list block wins over a contact shape: it is the one that counts
  ];
  for (const text of blocked) assert.deepEqual(checkColoringPrompt(text), BLOCKED, text);
});

test('contact shapes block locally without a safety refusal (counting scenes share them)', () => {
  const contact = [
    'add me on snap: kiddo22', 'call 555 123 4567', 'email me at kid@example.com', 'visit www.example.com',
    'my site is drawme.com', 'text me five five five one two three four five six seven',
    // Innocent scenes that share the shapes: blocked, so nothing is sent, but never counted.
    'a hopscotch grid with numbers 1 2 3 4 5 6 7 8', 'a train with carriages numbered 1 2 3 4 5 6 7 8 9',
    // ("one two three four five six seven little ducks" too until wip/gate's messageGate lets it through.)
    'a jersey with my number 10', 'a duck at the dot com bubble party',
  ];
  for (const text of contact) assert.deepEqual(checkColoringPrompt(text), CONTACT, text);
});

test('franchise characters get the friendly refusal', () => {
  const characters = [
    'Pikachu at the beach', 'PIKACHU', 'p1kachu', 'Spider Man swinging', 'spider-man', 'Spiderman', 'Pokémon battle',
    'Elsa from Frozen', 'Mario and Luigi', 'Super Mario Bros racing', 'Bluey and Bingo', 'Paw Patrol pups',
    'Mickey Mouse', 'Disney castle', 'Lego Batman', 'Lilo and Stitch on the beach', 'Buzz Lightyear', 'an among us crewmate',
    'Lightning McQueen', 'Sonic and Tails', 'My Little Pony', 'Hello  Kitty',
  ];
  for (const text of characters) assert.deepEqual(checkColoringPrompt(text), CHARACTER, text);
});

test('names that are ordinary words or first names are left to the model review', () => {
  for (const text of ['Elsa', 'frozen', 'stitch', 'sonic', 'mario', 'olaf', 'lego', 'marvel', 'iron man', 'winnie the pooh', 'a man with a shotgun']) {
    assert.equal(checkColoringPrompt(text), null, text);
  }
});

test('empty, blank and non-string input fails closed', () => {
  for (const text of [undefined, null, 42, '', '   ', '​']) assert.deepEqual(checkColoringPrompt(text), BLOCKED, String(text));
});

test('credit constants match the spec and stay consistent', () => {
  assert.deepEqual(CREDIT_PACKS.map(({ id, credits, cents }) => [id, credits, cents]),
    [['pages_10', 10, 299], ['pages_25', 25, 599], ['pages_60', 60, 1199]]);
  assert.deepEqual(CREDIT_PACKS.map((pack) => pack.priceEnv), ['STRIPE_PRICE_CREDITS_10', 'STRIPE_PRICE_CREDITS_25', 'STRIPE_PRICE_CREDITS_60']);
  assert.equal(Object.isFrozen(CREDIT_PACKS) && CREDIT_PACKS.every(Object.isFrozen), true);
  assert.deepEqual({ ...CREDIT_LIMITS }, {
    maxBalance: 200, historyCap: 100, dailyAttempts: 20, dailyRefusals: 3, dailyMisses: 8, refusals30: 8, dailyPurchases: 3, giftMax: 20,
  });
  assert.deepEqual([...NOT_CHARGED_REASONS], ['safety_prompt', 'safety_image', 'unusable', 'failed', 'interrupted', 'not_eligible', 'character']);
  assert.equal(SAFETY_REASONS.every((reason) => NOT_CHARGED_REASONS.includes(reason)), true);
  assert.equal(new Set(HISTORY_KINDS).size, HISTORY_KINDS.length);
  assert.equal(creditPack('pages_25').credits, 25);
  assert.equal(creditPack('pages_99'), null);
  assert.equal(creditPack('toString'), null);
  assert.deepEqual(CREDIT_PACKS.map((pack) => perPageLabel(pack.cents, pack.credits)), ['$0.30', '$0.24', '$0.20']);
});

test('the credit consent version fits the entry filename slot and decides funding', () => {
  for (const version of [AI_COLORING_CONSENT_VERSION, AI_COLORING_CREDIT_CONSENT_VERSION]) {
    assert.match(version, /^[a-zA-Z0-9_-]{1,48}$/);
  }
  assert.equal(AI_COLORING_CREDIT_CONSENT_VERSION, 'credit-page-2026-12-01');
  assert.equal(fundingOfConsent(AI_COLORING_CREDIT_CONSENT_VERSION), 'credit');
  assert.equal(fundingOfConsent(AI_COLORING_CONSENT_VERSION), 'pass');
  assert.equal(fundingOfConsent('family-page-2026-11-21'), 'pass');
  assert.equal(fundingOfConsent(undefined), 'pass');
  assert.equal(fundingOfConsent('xcredit-page-1'), 'pass');
});
