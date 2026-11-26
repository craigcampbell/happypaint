// The free local check on an AI coloring page description. The route runs it
// before any page entry, credit hold or model call exists. Pure, synchronous,
// no I/O, and it keeps nothing.
//
//   null                                          nothing found here
//   { code: 'content_blocked', stage: 'prompt' }  the studio word list, or a
//       short list of words with no innocent reading in a child's scene. The
//       route records it as an attempt and a safety refusal but never calls a
//       model.
//   { code: 'content_blocked', stage: 'contact' } something shaped like a
//       phone number, an email, a web address or a handle swap. Blocked here
//       so it never reaches the provider, but recorded as nothing: counting
//       scenes ("a hopscotch grid with numbers 1 2 3 4 5 6 7 8", "a jersey with
//       my number 10") share these shapes, and a refusal they earned would
//       count toward cooling off and a review hold.
//   { code: 'character_not_allowed' }             a well-known franchise
//       character or brand: a kind refusal that records nothing.
//
// It is a shortcut, never the decision: the model review sees everything this
// lets through, and its rules block weapons, trademarked characters, real
// people and addresses. A local block costs the person a refusal, so every
// word here must have no common innocent use ("water gun", "bath bomb",
// "naked mole rats", "Gore-Tex" and "Bikini Bottom" all pass).
import { cleanMessage, contactDetail } from './messageGate.js';
import { normalize, scan } from './moderation/textFilter.js';
import { CONTACT_DETAIL } from './openRouter.js';

// Matched as whole words and phrases. "naked" only in these person phrases.
const IMAGE_WORDS = [
  'nude', 'nudity', 'topless', 'lingerie', 'sexy', 'sexual', 'gory', 'decapitated', 'grenade', 'machine gun',
  'swastika', 'nazi', 'cigarette', 'cocaine', 'heroin', 'vodka', 'whiskey', 'drunk',
  'naked woman', 'naked man', 'naked lady', 'naked girl', 'naked boy', 'naked people', 'naked person', 'naked body',
];

// Only names that are not ordinary words or first names on their own: frozen,
// stitch, sonic, mario, elsa, marvel, lego, olaf, iron man and the like are left
// to the model review, which refuses the characters with the BRAND verdict.
const FRANCHISES = [
  'pikachu', 'pokemon', 'super mario', 'sonic the hedgehog', 'princess elsa', 'elsa and anna', 'anna and elsa',
  'moana', 'bluey', 'peppa pig', 'paw patrol', 'spongebob', 'mickey mouse', 'minnie mouse', 'disney', 'pixar',
  'spider-man', 'spiderman', 'spider man', 'batman', 'superman', 'captain america', 'darth vader', 'star wars',
  'baby yoda', 'grogu', 'barbie', 'hello kitty', 'minecraft', 'fortnite', 'roblox', 'shrek', 'lilo and stitch',
  'totoro', 'harry potter', 'hogwarts', 'cocomelon', 'sesame street', 'my little pony',
  'elsa from frozen', 'frozen elsa', 'olaf from frozen', 'mario and luigi', 'super mario bros', 'sonic and tails',
  'lightning mcqueen', 'buzz lightyear', 'woody and buzz', 'iron man suit', 'among us crewmate',
];

// The message gate's street-address shape reads ordinary counting scenes as
// addresses ("10 ducks crossing the road", "4 puppies down the lane"), and a
// local block would cost a family a refusal. Addresses are left to the model
// review, whose rules block them.
const NOT_LOCAL = new Set(['street']);

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// On the filter's own normalize(): "p1kachu" is pikachu, "Pokémon" is pokemon,
// "n a k e d woman" is naked woman, and "heroine" is not heroin.
function phrases(list) {
  const alternatives = [...new Set(list.map((phrase) => normalize(phrase)))].map(escape).join('|');
  return new RegExp(`(?<![a-z0-9])(?:${alternatives})(?![a-z0-9])`);
}
const IMAGE_RE = phrases(IMAGE_WORDS);
const FRANCHISE_RE = phrases(FRANCHISES);

export function checkColoringPrompt(text) {
  if (typeof text !== 'string') return { code: 'content_blocked', stage: 'prompt' };
  const clean = cleanMessage(text);
  if (!clean) return { code: 'content_blocked', stage: 'prompt' };
  const shape = normalize(clean).replace(/\s+/g, ' ');
  // A word-list block wins over a contact shape: it is the one that counts.
  if (scan(clean).hit || IMAGE_RE.test(shape)) return { code: 'content_blocked', stage: 'prompt' };
  const contact = contactDetail(clean);
  if (CONTACT_DETAIL.test(clean) || (contact && !NOT_LOCAL.has(contact))) return { code: 'content_blocked', stage: 'contact' };
  if (FRANCHISE_RE.test(shape)) return { code: 'character_not_allowed' };
  return null;
}
