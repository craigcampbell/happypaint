// Text checks for words that land on an event's public page: the titles of Wall posts
// shared to a calendar event, and planned-event names and ideas (spec 4.10).
// Pure: it imports only the message gate and the contact pattern of the AI prompts.
//
// checkEventText(input, { max }) is stricter than the Wall's word list (scan()): the
// friend-message gate must deliver the text untouched, with no flag and no alert. With
// the identity mask any word-list hit comes back as `language`, so mild words are
// refused rather than starred. Then the AI-prompt contact pattern and friend codes
// refuse, and last the length cap.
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
  // A friend code is a way to reach someone, like a handle or a number.
  if (CONTACT_DETAIL.test(text) || maskFriendCodes(text) !== text) return refuse('contact_details');
  if ([...text].length > max) return refuse('too_long');
  return { ok: true, text };
}

// The four lure patterns, matched against the text lowercased with accents folded
// (the spec's review/lure-rule.mjs, measured on both corpora in
// test/fixtures/event-text-corpus.mjs; the regression test pins their effect).
export const EVENT_LURE = Object.freeze([
  // prizes, money and game currency
  /\b(?:robux|v-?\s?bucks|gift\s?cards?|prizes?|giveaways?|cash\s?app|venmo|paypal|zelle|money|paid|pay\s?you|win\s+\d+)\b|[$£€]\s?\d/,
  // age, gender or "no grown-ups" targeting
  /\bages?\s*\d|\b\d{1,2}\s*(?:\+|plus\b|and up\b|yo\b|y\/o\b|years?\s*old\b)|\bunder\s*\d{1,2}\b|\b(?:kids|girls|boys|teens)\s+only\b|\bonly\s+(?:kids|girls|boys|teens)\b|\bno\s+(?:adults|parents|grown-?\s?ups|moms?|dads?|mums?)\b|\b(?:adults|parents|grown-?\s?ups)\s+not\s+allowed\b/,
  // secrecy and moving the talk elsewhere
  /\bsecret\b|\bdon'?t\s+tell\b|\bdont\s+tell\b|\bbetween\s+us\b|\b(?:text|call|msg|message|dm|ping|add|find)\s+me\b|\bvideo\s+call\b|\bmy\s+(?:server|bio|number)\b/,
  // relationships and bodies
  /\b(?:boy|girl)\s?friends?\b|\bgfs?\b|\bbfs?\b|\bcrush\b|\bdating\b|\bcutie\b|\bsexy\b|\bspicy\b|\bthicc\b|\bnaked\b|\bnude\b|\b18\s*\+/,
]);

// Lowercased with accents folded, so "Prízes" meets "prizes". Curly apostrophes become
// straight ones so "don’t tell" meets the pattern too.
export function foldForLure(text) {
  return String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[‘’ʼ]/g, "'").toLowerCase();
}

// Which lure pattern a text matches (its index), or -1.
export function lurePattern(text) {
  const folded = foldForLure(text);
  return EVENT_LURE.findIndex((re) => re.test(folded));
}

// checkEventText, then the lure rule: { ok: true, text } or { ok: false, reason, report }
// where reason is one of checkEventText's or 'lure'.
export function checkPlanText(input, { max = 100 } = {}) {
  const checked = checkEventText(input, { max });
  if (!checked.ok) return checked;
  if (lurePattern(checked.text) >= 0) return refuse('lure');
  return checked;
}
