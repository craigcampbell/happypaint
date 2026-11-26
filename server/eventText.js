// Text checks for words that land on an event's public page: the titles of Wall posts
// shared to a calendar event now, and planned-event names and ideas later (spec 4.10).
// Pure: it imports only the message gate and the contact pattern of the AI prompts.
//
// checkEventText(input, { max }) is stricter than the Wall's word list (scan()): the
// friend-message gate must deliver the text untouched, with no flag and no alert. With
// the identity mask any word-list hit comes back as `language`, so mild words are
// refused rather than starred. Then the AI-prompt contact pattern and friend codes
// refuse, and last the length cap.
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
