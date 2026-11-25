// The Jam Pass paint buddy ("Buddy the bot"): constants and the request
// normaliser shared by the server and the studio. Browser-safe: no Node globals.

export const AI_BUDDY_CONSENT_VERSION = 'paint-buddy-2026-11-23'; // letters, digits, hyphen only
export const MAX_BUDDY_PROMPT = 120;
export const BUDDY_NAME = 'Buddy'; // the engine appends " the bot"
export const BUDDY_LABEL = 'Buddy the bot';
export const BUDDY_IDEAS = ['a cat in a hat', 'a rocket ship', 'a friendly dinosaur',
  'a castle on a hill', 'a snail with a big shell', 'a birthday cake'];

export function getBuddyRequest(input) {
  if (!input || typeof input.prompt !== 'string' || input.prompt.length > 400) return null;
  // Format characters (zero-width, bidi marks, soft hyphen) are removed so they cannot split a word for the
  // word filter; control characters and every kind of white space become one space.
  const prompt = input.prompt.normalize('NFKC').replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (!prompt || prompt.length > MAX_BUDDY_PROMPT) return null;
  return { prompt };
}
