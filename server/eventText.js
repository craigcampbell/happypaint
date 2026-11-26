// Text checks for words that land on an event's public page: the titles of Wall posts
// shared to a calendar event, and planned-event names and ideas (spec 4.10).
// Pure: it imports only the message gate and the contact pattern of the AI prompts.
//
// checkEventText(input, { max }) is stricter than the Wall's word list (scan()): the
// friend-message gate must deliver the text untouched, with no flag and no alert. With
// the identity mask any word-list hit comes back as `language`, so mild words are
// refused rather than starred. Then its own body-word rule (EVENT_BODY, so it does not
// rest on the gate's word list), the AI-prompt contact pattern and friend codes refuse,
// and last the length cap. Word rules match the folded text and, as well, the text with
// leet digits, look-alike letters and spaced-out letters undone (unmaskForLure).
//
// checkPlanText(input, { max }) is checkEventText plus the invitation "lure" rule
// (EVENT_LURE): prizes and money, age or gender targeting, "no grown-ups", secrecy and
// moving the talk elsewhere, dating and body words. An invitation is a lure's natural
// shape and none of these belongs in a family drawing event's name; the cost is a
// refused "Draw your crush as a cat". Plan text only: Wall post titles do not get it.
import { cleanMessage, gateMessage, maskFriendCodes } from './messageGate.js';
import { CONTACT_DETAIL } from './openRouter.js';

const identity = (text) => text;
const refuse = (reason, report = false) => ({ ok: false, reason, report });

// { ok: true, text } or { ok: false, reason: 'language'|'contact_details'|'flagged'|'too_long'|'empty', report }.
// `report` is the gate's own flag for a severe word (the caller files an automatic report).
export function checkEventText(input, { max = 100 } = {}) {
  const text = cleanMessage(input);
  if (!text) return refuse('empty');
  const verdict = gateMessage(text, { maskMessage: identity });
  if (!verdict.ok) {
    if (verdict.error === 'empty_message') return refuse('empty');
    if (verdict.error === 'too_long') return refuse('too_long');
    if (verdict.error === 'contact_details') return refuse('contact_details');
    return refuse('language', verdict.report === true);
  }
  if (verdict.masked || verdict.alert || (verdict.flags && verdict.flags.length)) return refuse('flagged');
  // Body and sexual words: the event check's own rule, so calendar titles do not rest on
  // the friend-message gate's word list (which may let "naked" phrasings through).
  if (matchesFolded(EVENT_BODY, text)) return refuse('language');
  // A friend code is a way to reach someone, like a handle or a number.
  if (CONTACT_DETAIL.test(text) || maskFriendCodes(text) !== text) return refuse('contact_details');
  if ([...text].length > max) return refuse('too_long');
  return { ok: true, text };
}

// Body and sexual words and "hot girls" (checkEventText, so Wall titles on a calendar
// event's crawlable page and plan text both get it). "Naked mole rat" is an animal.
export const EVENT_BODY = /\b(?:naked(?!\s+mole)|nudes?|nudity|noods?|nsfw|porn\w*|sexual\w*|sexy|sex|sexting|undress\w*|boobs?|boobies|tits|titties|thicc|horny|lewd|hentai)\b|\b18\s*\+|\b(?:hot|sexy)\s+(?:girls?|boys?|guys?|babes?|moms?|dads?)\b/;

// The four lure patterns, matched against the text lowercased with accents folded
// (the spec's review/lure-rule.mjs, measured on both corpora in
// test/fixtures/event-text-corpus.mjs; the regression test pins their effect).
export const EVENT_LURE = Object.freeze([
  // prizes, money and game currency
  /\b(?:robux|v-?\s?bucks|v-?\s?bux|gift\s?cards?|prizes?|giveaways?|cash\s?app|venmo|paypal|zelle|money|paid|pay\s?you|win\s+\d+)\b|[$£€]\s?\d/,
  // age, gender or "no grown-ups" targeting
  /\bages?\s*\d|\b\d{1,2}\s*(?:\+|plus\b|and up\b|yo\b|y\/o\b|years?\s*old\b)|\bunder\s*\d{1,2}\b|\b(?:kids|girls|boys|teens)\s+only\b|\bonly\s+(?:kids|girls|boys|teens)\b|\bno\s+(?:adults|parents|grown-?\s?ups|moms?|dads?|mums?)\b|\b(?:adults|parents|grown-?\s?ups)\s+not\s+allowed\b/,
  // secrecy and moving the talk elsewhere
  /\bsecret\b|\bdon'?t\s+tell\b|\bdont\s+tell\b|\bbetween\s+us\b|\b(?:come|be|join)\s+alone\b|\b(?:text|call|msg|message|dm|ping|add|find)\s+me\b|\bvideo\s+call\b|\bmy\s+(?:server|bio|number)\b/,
  // relationships and bodies
  /\b(?:boy|girl)\s?friends?\b|\bgfs?\b|\bbfs?\b|\bcrush\b|\bdating\b|\bcutie\b|\b(?:hot|cute)\s+(?:girls?|boys?|guys?)\b|\bsexy\b|\bspicy\b|\bthicc\b|\bnaked\b|\bnude\b|\b18\s*\+/,
]);

// Lowercased with accents folded, so "Prízes" meets "prizes". Curly apostrophes become
// straight ones so "don’t tell" meets the pattern too.
export function foldForLure(text) {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[‘’ʼ]/g, "'").toLowerCase();
}

// Look-alike letters from other scripts (Cyrillic, Greek) that NFKD leaves alone.
const CONFUSABLE = new Map(Object.entries({
  а: 'a', в: 'b', е: 'e', ё: 'e', з: '3', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ӏ: 'l', ɡ: 'g', ɑ: 'a', ı: 'i',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
}));
// Digits and symbols written for letters ("r0bux", "b0yfriend", "$exy").
const LEET = new Map(Object.entries({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i', '|': 'l' }));
// The folded text with look-alikes and leet undone, and letters spaced or dotted apart
// ("r o b u x", "n.u.d.e") joined. Matched in addition to the folded text, never instead,
// so rules that need digits ("win 1000", "13+") still see them.
export function unmaskForLure(text) {
  const folded = foldForLure(text);
  const letters = [...folded].map((ch) => CONFUSABLE.get(ch) ?? ch).join('');
  return [...letters].map((ch) => LEET.get(ch) ?? ch).join('')
    .replace(/(?<![\p{L}\p{N}])\p{L}(?:[\s.\-_*]\p{L}){2,}(?![\p{L}\p{N}])/gu, (run) => run.replace(/[\s.\-_*]/g, ''));
}
function matchesFolded(re, text) {
  const folded = foldForLure(text);
  if (re.test(folded)) return true;
  const unmasked = unmaskForLure(text);
  return unmasked !== folded && re.test(unmasked);
}

// Which lure pattern a text matches (its index), or -1.
export function lurePattern(text) {
  return EVENT_LURE.findIndex((re) => matchesFolded(re, text));
}

// checkEventText, then the lure rule: { ok: true, text } or { ok: false, reason, report }
// where reason is one of checkEventText's or 'lure'.
export function checkPlanText(input, { max = 100 } = {}) {
  const checked = checkEventText(input, { max });
  if (!checked.ok) return checked;
  if (lurePattern(checked.text) >= 0) return refuse('lure');
  return checked;
}
